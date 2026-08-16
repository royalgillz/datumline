// createServer(options): the whole Groundline server (data-platform design:
// Module Map `server/server.js`; Component registration; Test seams;
// Startup validation and unavailable mode; Single-writer guarantee;
// Live Updates; Background Job Runner; System Health).
//
// It refuses a V1.103 or archive store path before opening any file,
// assembles the given components, takes the store lockfile, opens and
// validates the store (entering unavailable mode when it cannot be served),
// wires the repository, change log, live hub, job runner, health and the
// Express app, listens, and starts scheduling. close() stops scheduling,
// waits for the running transaction, sends `system` shutting_down, closes
// every stream and connection and removes the lockfile.
//
// assemble(components, config, fs) is exported for the offline tools that
// need the registry without a server: the seed generator
// (scripts/seed/generate.mjs), which runs the assembly over a memory store
// with the repository, the action entry and a runner on its simulated clock
// (IAM started offline through `iam.startOffline`), and store:restore, which
// validates a backup with it. Neither listens, builds a route or changes
// createServer.

import { promises as nodeFs } from 'node:fs';
import http from 'node:http';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { ID_PREFIXES } from '../src/domain/ids.js';
import { createApp } from './app.js';
import { createClock } from './clock.js';
import { assertStorePathAllowed } from './config.js';
import { createHealth } from './health/health.js';
import { createIdempotency } from './http/idempotency.js';
import { createCommitBackups } from './jobs/platform-jobs.js';
import { createRunner } from './jobs/runner.js';
import { createChangeLog } from './live/change-log.js';
import { createEventBus } from './live/event-bus.js';
import { createLiveHub } from './live/sse.js';
import { createLogger } from './logger.js';
import { createRegistry } from './registry.js';
import { newestParsableBackup, pruneRolling, writeBackup } from './repo/backups.js';
import { createJsonStore } from './repo/json-store.js';
import { acquireLock, releaseLock } from './repo/lockfile.js';
import { CURRENT_SCHEMA_VERSION } from './repo/migrations/index.js';
import { createRepository } from './repo/repository.js';
import { createUlid } from './repo/ulid.js';
import { MISSING_STORE_DISPLAY_MESSAGE, olderSchemaCommand, runValidation } from './repo/validate-store.js';
import { createWriterQueue } from './repo/writer-queue.js';
import { createActionEntry } from './services/action-entry.js';

/** The designed timings (Test seams "Timings"). */
export const DESIGN_TIMINGS = Object.freeze({
  writerWaitLimitMs: 10_000,
  triggerDebounceMs: 2_000,
  heartbeatMs: 25_000,
  renameRetryDelaysMs: Object.freeze([20, 40, 80, 160, 320]),
});

/** Production component keys in registration order; any other key follows in the order given. */
export const PRODUCTION_ORDER = Object.freeze(['data', 'iam', 'mdata', 'sla', 'eval', 'recur', 'notif', 'rpt', 'work']);

const CHANGE_LOG_MAX_COMMITS = 5000;
const CHANGE_LOG_MIN_MINUTES = 60;
const MAX_LISTED_PROBLEMS = 20;

// ---------------------------------------------------------------------------
// Options

/**
 * The timings in force: the designed values, with options.timings applied
 * only under NODE_ENV=test (DATA-SEAM-005).
 */
// @spec DATA-SEAM-005
export function effectiveTimings(nodeEnv, overrides) {
  if (nodeEnv !== 'test' || !overrides || typeof overrides !== 'object') return DESIGN_TIMINGS;
  const pick = (key, valid) => (valid(overrides[key]) ? overrides[key] : DESIGN_TIMINGS[key]);
  const positive = (v) => Number.isFinite(v) && v >= 0;
  return Object.freeze({
    writerWaitLimitMs: pick('writerWaitLimitMs', positive),
    triggerDebounceMs: pick('triggerDebounceMs', positive),
    heartbeatMs: pick('heartbeatMs', (v) => Number.isInteger(v) && v > 0),
    renameRetryDelaysMs: Object.freeze([...pick('renameRetryDelaysMs', (v) => Array.isArray(v) && v.every(positive))]),
  });
}

/** Sorts the components: production keys in their order, then the rest as given. */
// @spec DATA-SEAM-011
export function orderComponents(components) {
  const list = [...(components ?? [])];
  const production = PRODUCTION_ORDER.flatMap((key) => list.filter((c) => c?.key === key));
  const others = list.filter((c) => !PRODUCTION_ORDER.includes(c?.key));
  return [...production, ...others];
}

/**
 * Registers every component through its own register(platform), then
 * resolves every platform.use name.
 */
// @spec DATA-SEAM-007, DATA-SEAM-010, DATA-SEAM-011, DATA-SEAM-012
export function assemble(components, config, fs) {
  const registry = createRegistry({ config, fs });
  const ordered = orderComponents(components);
  const seen = new Set();
  for (const component of ordered) {
    if (!component || typeof component.register !== 'function' || typeof component.key !== 'string') {
      throw new Error('Every component passed to createServer needs a key and a register function.');
    }
    if (seen.has(component.key)) throw new Error(`The ${component.key} component was passed to createServer twice.`);
    seen.add(component.key);
    component.register(registry.forComponent(component.key));
  }
  registry.resolveUses(ordered.map((c) => c.key));

  // The production assembly accepts only the prefixes of src/domain/ids.js.
  if (ordered.every((c) => PRODUCTION_ORDER.includes(c.key))) {
    for (const { prefix, component } of registry.prefixes()) {
      if (!Object.hasOwn(ID_PREFIXES, prefix)) {
        throw new Error(`The ${component ?? 'unknown'} component registers the ID prefix ${prefix}, which src/domain/ids.js does not list.`);
      }
    }
  }
  return registry;
}

// ---------------------------------------------------------------------------
// Store opening and startup validation

function isMissingFile(error) {
  return error?.code === 'ENOENT' || error?.cause?.code === 'ENOENT';
}

function backupName(found) {
  if (!found) return null;
  if (typeof found === 'string') return basename(found);
  return found.name ?? (found.path ? basename(found.path) : found.file ? basename(found.file) : null);
}

function backupPath(found, storeDir) {
  if (!found) return null;
  if (typeof found === 'string') return found;
  return found.path ?? (found.name ? join(storeDir, 'backups', found.name) : null);
}

function describeFinding(finding) {
  const message = String(finding?.message ?? 'A store problem was found.').trim();
  const parts = [];
  if (finding?.collection && !message.includes(finding.collection)) parts.push(finding.collection);
  if (finding?.id && !message.includes(finding.id)) parts.push(finding.id);
  if (finding?.key && !message.includes(finding.key)) parts.push(`key ${finding.key}`);
  const located = parts.length > 0 ? `${message.replace(/[.!?]$/, '')} (${parts.join(' ')}).` : message;
  return /[.!?]$/.test(located) ? located : `${located}.`;
}

function dedupeFindings(findings) {
  const seen = new Set();
  const out = [];
  for (const finding of findings ?? []) {
    const key = JSON.stringify([finding?.code ?? null, finding?.message ?? null, finding?.collection ?? null, finding?.id ?? null, finding?.key ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(finding);
  }
  return out;
}

function makeSiblingReader(storeDir, fs) {
  return async function readSiblingFile(name) {
    let text;
    try {
      text = await fs.readFile(join(storeDir, name), 'utf8');
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
    return JSON.parse(text);
  };
}

/**
 * Loads and validates the store. Resolves to { document, warnings } when the
 * store can be served, or to { unavailable: { reason, message, reasonKey } }
 * when it cannot. `reason` is the operator message for GET /api/health and
 * the log, naming the store path; `message` is the same message with every
 * file path left out, for the 503 STORE_UNAVAILABLE error responses
 * (DATA-START-012, DATA-API-030). The file is never created or changed here.
 */
// @spec DATA-START-002, DATA-START-003, DATA-START-004, DATA-START-005, DATA-START-006, DATA-START-007, DATA-START-009, DATA-START-014, DATA-START-016, DATA-START-017, DATA-START-019
async function openStore({ jsonStore, dataPath, storeDir, registry, fs }) {
  let document;
  try {
    document = await jsonStore.load();
  } catch (error) {
    if (isMissingFile(error)) {
      return {
        unavailable: {
          reasonKey: 'store_missing',
          reason: `No data store at ${dataPath}. Stop the server, then run \`npm run seed\` to create the pilot store.`,
          message: MISSING_STORE_DISPLAY_MESSAGE,
        },
      };
    }
    let found = null;
    try {
      found = await newestParsableBackup({ storeDir, fs });
    } catch {
      found = null;
    }
    const name = backupName(found);
    const path = backupPath(found, storeDir);
    const reason = name
      ? `The data store at ${dataPath} could not be read as JSON. The newest backup that parses is ${name}. Stop the server, then run \`npm run store:restore -- ${path ?? name}\` to restore it.`
      : `The data store at ${dataPath} could not be read as JSON, and no backup in ${join(storeDir, 'backups')} parses.`;
    const message = name
      ? `The data store could not be read as JSON. The newest backup that parses is ${name}. Stop the server, then run \`npm run store:restore -- ${name}\` to restore it.`
      : 'The data store could not be read as JSON, and no backup parses.';
    return { unavailable: { reasonKey: 'store_unparseable', reason, message } };
  }

  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    return {
      unavailable: {
        reasonKey: 'store_unparseable',
        reason: `The data store at ${dataPath} does not hold a store document.`,
        message: 'The data store does not hold a store document.',
      },
    };
  }

  const version = document.schemaVersion;
  // An older store is never migrated at startup; the reason names the command
  // (store:migrate, or the re-seed below the baseline).
  if (Number.isInteger(version) && version < CURRENT_SCHEMA_VERSION) {
    return {
      unavailable: {
        reasonKey: 'schema_outdated',
        reason: `The data store at ${dataPath} uses schemaVersion ${version}, and this Groundline needs ${CURRENT_SCHEMA_VERSION}. Stop the server, then run ${olderSchemaCommand(version)}.`,
        message: `The data store uses schemaVersion ${version}, and this Groundline needs ${CURRENT_SCHEMA_VERSION}. Stop the server, then run ${olderSchemaCommand(version)}.`,
      },
    };
  }
  if (Number.isInteger(version) && version > CURRENT_SCHEMA_VERSION) {
    return {
      unavailable: {
        reasonKey: 'schema_newer',
        reason: `Data was written by a newer Groundline: the store uses schemaVersion ${version}, and this server supports ${CURRENT_SCHEMA_VERSION}.`,
        message: `Data was written by a newer Groundline: the store uses schemaVersion ${version}, and this server supports ${CURRENT_SCHEMA_VERSION}.`,
      },
    };
  }

  const result = await runValidation(document, registry, { mode: 'startup', readSiblingFile: makeSiblingReader(storeDir, fs) });
  const blocking = dedupeFindings(result?.blocking);
  const warnings = dedupeFindings(result?.warnings);
  if (!Number.isInteger(version) && blocking.length === 0) {
    blocking.push({ code: 'DATA_SCHEMA_VERSION', message: 'The store has no schemaVersion.', key: 'schemaVersion' });
  }
  if (blocking.length > 0) {
    const listed = blocking.slice(0, MAX_LISTED_PROBLEMS).map(describeFinding);
    const more = blocking.length > MAX_LISTED_PROBLEMS ? ` ${blocking.length - MAX_LISTED_PROBLEMS} more problems are not listed.` : '';
    return {
      unavailable: {
        reasonKey: 'validation_failed',
        reason: `The data store at ${dataPath} cannot be served. Problems found: ${listed.join(' ')}${more}`,
        message: `The data store cannot be served. Problems found: ${listed.join(' ')}${more}`,
      },
    };
  }
  return { document, warnings };
}

// ---------------------------------------------------------------------------
// Listening and closing

/**
 * How long the server keeps an idle keep-alive connection: well past the development proxy
 * agent's 4 s idle timeout, so the client always closes first, even while its process runs late.
 * @spec DATA-BUILD-027
 */
export const KEEP_ALIVE_TIMEOUT_MS = 30000;

function listen(app, { host, port }) {
  const server = http.createServer(app);
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function closeHttp(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  });
}

async function drainWriter(writer) {
  for (;;) {
    try {
      await writer.enqueue(() => undefined);
      return;
    } catch (error) {
      if (error?.code !== 'STORE_BUSY') throw error;
    }
  }
}

function urlFor(host, port) {
  const shown = host.includes(':') ? `[${host}]` : host;
  return `http://${shown}:${port}`;
}

// ---------------------------------------------------------------------------

/**
 * Starts the server.
 * @param {{
 *   config: object,
 *   components: { key: string, register: Function }[],
 *   clock?: { nowMs(): number, nowIso(): string },
 *   timings?: { writerWaitLimitMs?: number, triggerDebounceMs?: number, heartbeatMs?: number, renameRetryDelaysMs?: number[] },
 *   fs?: object,
 *   ulidRandom?: Function,
 *   logger?: object,
 * }} options
 * @returns {Promise<{ url: string, port: number, repo: object, runner: object, health: object, clock: object, close: () => Promise<void> }>}
 */
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003, DATA-SEAM-004, DATA-SEAM-005, DATA-SEAM-006, DATA-SEAM-007, DATA-SEAM-008, DATA-SEAM-009, DATA-SEAM-011, DATA-START-001, DATA-START-010, DATA-LOCK-001, DATA-LOCK-002, DATA-JOB-015, DATA-BACKUP-001, DATA-BACKUP-003, DATA-WRITE-017, DATA-REPO-013
export async function createServer(options = {}) {
  const { config, components = [], timings: timingOverrides, ulidRandom } = options;
  if (!config || typeof config !== 'object') throw new TypeError('createServer needs options.config.');
  const fs = options.fs ?? nodeFs;
  // DATA-SEAM-002: every time read, log lines included, goes through the server clock.
  const clock = options.clock ?? createClock({ offsetMs: config.clockOffsetMs ?? 0, frozenIso: config.clockFrozenIso ?? null });
  const logger = options.logger ?? createLogger({ clock });

  // DATA-START-001: refuse before any file is opened.
  const dataPath = assertStorePathAllowed(config.dataPath);
  const storeDir = dirname(dataPath);
  const lockPath = join(storeDir, `${basename(dataPath)}.lock`);

  const nodeEnv = config.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const timings = effectiveTimings(nodeEnv, timingOverrides);

  const registry = assemble(components, config, options.fs ?? null);
  const data = registry.provided('data.platform')?.();
  if (!data) throw new Error('The data component is missing from the components passed to createServer.');
  const { iam, notify } = data;

  // DATA-LOCK-001: the lock is held for the server's life, unavailable mode included.
  const lock = await acquireLock({ lockPath, pid: process.pid, host: hostname(), nowIso: clock.nowIso(), fs });
  if (lock?.takenOverFrom) {
    const from = lock.takenOverFrom;
    logger.warn(`Took over the store lock of process ${from.pid}, which is no longer running (started ${from.startedAtIso}).`, {
      details: { pid: from.pid, host: from.host ?? null, startedAtIso: from.startedAtIso ?? null },
    });
  }

  const cleanup = [];
  try {
    return await startOnLock({ config, registry, iam, notify, clock, timings, fs, logger, ulidRandom, dataPath, storeDir, lockPath, cleanup });
  } catch (error) {
    for (const step of cleanup.reverse()) {
      try {
        await step();
      } catch {
        // Best effort while giving up the start.
      }
    }
    await releaseLock(lockPath, { fs }).catch(() => {});
    throw error;
  }
}

async function startOnLock({ config, registry, iam, notify, clock, timings, fs, logger, ulidRandom, dataPath, storeDir, lockPath, cleanup }) {
  const appVersion = config.appVersion;
  const jsonStore = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: timings.renameRetryDelaysMs });
  const opened = await openStore({ jsonStore, dataPath, storeDir, registry, fs });

  if (opened.unavailable) {
    logger.error(opened.unavailable.reason, { details: { reason: opened.unavailable.reasonKey } });
    return startUnavailable({ config, registry, clock, logger, timings, fs, lockPath, cleanup, appVersion, unavailable: opened.unavailable });
  }

  // --- the store is available ----------------------------------------------
  const ulid = createUlid(ulidRandom ? { random: ulidRandom } : {});
  const writer = createWriterQueue({ waitLimitMs: timings.writerWaitLimitMs });
  const repo = await createRepository({ store: jsonStore, registry, clock, ulid, writer, notifyHook: notify, logger });

  // DATA-BACKUP-001: a startup backup after successful validation, then rolling retention.
  let startupBackup = null;
  try {
    startupBackup = await writeBackup({ storeDir, kind: 'startup', nowIso: clock.nowIso(), fs });
    await pruneRolling({ storeDir, keep: config.backupKeep, fs });
  } catch (error) {
    logger.warn('The startup backup could not be written.', { details: { message: String(error?.message ?? error) } });
  }

  // Live updates: every durable commit is appended to the change log; the hub delivers it.
  const changeLog = createChangeLog({
    maxCommits: CHANGE_LOG_MAX_COMMITS,
    minMinutes: CHANGE_LOG_MIN_MINUTES,
    clock,
    storeEpoch: repo.storeEpoch(),
    storeRev: repo.storeRev(),
  });
  const bus = createEventBus({
    onListenerError: (error) => logger.warn('A live update listener failed.', { details: { message: String(error?.message ?? error) } }),
  });
  const live = createLiveHub({ changeLog, bus, canSee: iam.canSee, clock, timings: { heartbeatMs: timings.heartbeatMs }, appVersion, logger });
  cleanup.push(() => live.closeAll('shutting_down'));
  // Commit step 7 (DATA-WRITE-017): the change log append happens while the
  // writer is held; change events go out once the writer is released.
  const stopAppend = repo.onDurableCommit((commit) => changeLog.append(commit));
  const stopDelivery = repo.onCommit(() => live.deliver());
  const stopCommits = () => {
    stopAppend();
    stopDelivery();
  };

  // DATA-BACKUP-003: an interval backup after a commit, whatever GL_JOBS says.
  const intervalBackups = createCommitBackups({ repo, storeDir, config, fs, logger });
  if (startupBackup?.stampIso) intervalBackups.knowBackup(startupBackup.stampIso);
  const stopBackups = repo.onCommit((commit) => intervalBackups.afterCommit(commit));

  // Jobs, health and the action entry. createHealth links itself to the runner.
  const runner = createRunner({ repo, clock, health: null, notifyHook: notify, logger, timings, enabled: config.jobsEnabled });
  for (const job of registry.jobs()) {
    runner.register({ name: job.name, owner: job.owner, everyMs: job.everyMs, triggers: [...job.triggers], run: job.run });
  }

  const health = createHealth({ repo, runner, live, clock, config, validation: { warnings: opened.warnings }, changeLog });
  for (const { name, read } of registry.healthSections()) health.registerSection(name, read);
  for (const { name, read, owner } of registry.healthConditions()) health.registerCondition(name, read, owner);
  live.watchStatus(() => health.status());

  const idempotency = createIdempotency({ repo });
  const actionEntry = createActionEntry({ registry, repo, runner, iam, idempotency, clock, logger });

  // DATA-REPO-013: routes reach sibling functions through use(), never NOTIF's notify.
  const use = (name) => {
    if (name === 'notif.notify') {
      throw new Error('Routes and handlers queue notification requests with tx.requestNotifications; notif.notify is not reachable through use.');
    }
    return registry.provided(name);
  };
  const services = { repo, actionEntry, runner, health, live, config, clock, logger, idempotency, use };
  const app = createApp({
    config,
    registry,
    repo,
    actionEntry,
    health,
    live,
    logger,
    iam,
    services,
    clock,
    onRequestFinished: ({ req, res, error }) => {
      health.recordRequest({
        status: res.statusCode,
        code: error?.code ?? null,
        idempotentReplay: Boolean(res.locals.idempotentReplay),
        details: error?.details ?? null,
        requestId: req.requestId,
      });
      const state = health.status();
      if (state === 'ok' || state === 'degraded') live.publishSystem(state);
    },
  });

  const httpServer = await listen(app, { host: config.host, port: config.port });
  cleanup.push(() => closeHttp(httpServer));
  const port = httpServer.address().port;

  // DATA-JOB-015: scheduling only when jobs are enabled.
  if (config.jobsEnabled) runner.start();

  let closing = null;
  // @spec DATA-SEAM-008
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      runner.stop();
      stopBackups();
      await runner.idle();
      await intervalBackups.idle();
      await drainWriter(writer);
      await live.closeAll('shutting_down');
      stopCommits?.();
      await closeHttp(httpServer);
      await releaseLock(lockPath, { fs });
    })();
    return closing;
  }

  logger.info(`Groundline server listening on ${urlFor(config.host, port)}.`, { details: { port, storeEpoch: repo.storeEpoch() } });
  return { url: urlFor(config.host, port), port, repo, runner, health, clock, close };
}

async function startUnavailable({ config, registry, clock, logger, timings, fs, lockPath, cleanup, appVersion, unavailable }) {
  // No repository: the runner runs nothing, scheduled or on demand (DATA-JOB-030).
  const runner = createRunner({ repo: null, clock, health: null, logger, timings, enabled: config.jobsEnabled, available: false });
  for (const job of registry.jobs()) {
    runner.register({ name: job.name, owner: job.owner, everyMs: job.everyMs, triggers: [...job.triggers], run: job.run });
  }
  const health = createHealth({ repo: null, runner, live: null, clock, config, unavailableReason: unavailable.reason });
  for (const { name, read } of registry.healthSections()) health.registerSection(name, read);
  for (const { name, read, owner } of registry.healthConditions()) health.registerCondition(name, read, owner);

  const app = createApp({ config, registry, repo: null, actionEntry: null, health, live: null, logger, clock, unavailable });
  const httpServer = await listen(app, { host: config.host, port: config.port });
  cleanup.push(() => closeHttp(httpServer));
  const port = httpServer.address().port;

  let closing = null;
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      await closeHttp(httpServer);
      await releaseLock(lockPath, { fs });
    })();
    return closing;
  }
  return { url: urlFor(config.host, port), port, repo: null, runner, health, clock, close };
}
