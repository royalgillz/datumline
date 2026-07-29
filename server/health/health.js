// System health (data-platform design: System Health; Module Map
// `server/health/health.js`).
//
// createHealth({ repo, runner, live, clock, config }) keeps the state the
// health status and the Administrator panel are computed from. status(),
// publicView() and adminView() are synchronous; refresh() re-reads the store
// file size and the backups directory, and GET /api/admin/health awaits it
// before answering.
//
// Inputs beyond the Module Map signature (all optional), for createServer:
//   createHealth options
//     unavailableReason (or unavailable: string | { reason | message })
//                       the unavailable-mode message; with no repo and no
//                       reason the status is still `unavailable`
//     validation        { warnings } from runValidation at startup (also
//                       accepted: warnings, validationWarnings)
//     changeLog         the change log, when `live` does not expose it
//     migrations        the store's applied migrations list
//   methods
//     setUnavailable(reason), setValidation({ warnings } | warnings[])
//     recordWrite({ ok, error, durationMs, atIso, sizeBytes })
//                       a commit write outcome (a successful commit is also
//                       seen through repo.onCommit)
//     recordCommitViolation(event)
//                       a commit-time INTEGRITY_VIOLATION of a job transaction
//     recordBackup()    re-reads the backups directory
//     refresh()         async: store file size and backups
//     attachRunner(runner), attachLive(live, changeLog), attachRepo(repo)
//   repository hooks, used when the repository offers them: storeStats()
//     (schemaVersion, lastCommitAtIso, lastWriteDurationMs, lastWriteError,
//     migrations), onIntegrityViolation(listener) and onWriteError(listener);
//     without them health derives the same facts from recordRequest,
//     recordCommitViolation and recordWrite.
//   recordRequest(entry) takes one finished response:
//     { status, code, idempotentReplay, details, requestId }, an AppError,
//     or (status, code | { code, idempotentReplay, details, requestId }).
// @spec DATA-HEALTH-001, DATA-HEALTH-002, DATA-HEALTH-003, DATA-HEALTH-004, DATA-HEALTH-005, DATA-HEALTH-006, DATA-HEALTH-007, DATA-HEALTH-008, DATA-HEALTH-009, DATA-HEALTH-010, DATA-HEALTH-011, DATA-HEALTH-012, DATA-HEALTH-013, DATA-HEALTH-014, DATA-HEALTH-015, DATA-HEALTH-016

import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { CURRENT_SCHEMA_VERSION } from '../repo/migrations/index.js';

const HOUR_MS = 3_600_000;
const FAILURE_THRESHOLD = 3;
const BACKUP_NAME_RE = /^data-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-([a-z]+)\.json$/;
const RESERVED_SECTIONS = new Set(['server', 'store', 'jobs', 'jobWarnings', 'live', 'requests', 'conditions']);
const DEFAULT_UNAVAILABLE_REASON = 'The data store is not loaded. Stop the server, check the store, then start it again.';

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

function callOr(fn, fallback) {
  try {
    const value = fn();
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function numberFrom(source, ...names) {
  for (const name of names) {
    const value = source?.[name];
    if (typeof value === 'function') {
      const result = callOr(() => value.call(source), null);
      if (typeof result === 'number') return result;
    } else if (typeof value === 'number') {
      return value;
    }
  }
  return null;
}

function reasonText(value) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object') {
    const text = value.reason ?? value.message;
    if (typeof text === 'string' && text.length > 0) return text;
  }
  return null;
}

function warningsFrom(value) {
  if (Array.isArray(value)) return [...value];
  if (value && Array.isArray(value.warnings)) return [...value.warnings];
  return [];
}

function describeWriteError(error, atIso) {
  if (!error) return null;
  const cause = error.cause?.code ?? error.details?.cause ?? null;
  return {
    code: typeof error.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(error.code) ? error.code : 'STORE_WRITE_FAILED',
    message: String(error.message ?? 'The store file could not be written.'),
    cause: typeof cause === 'string' ? cause : null,
    atIso,
  };
}

/** Normalizes the arguments of recordRequest into { status, code, replay, details, requestId }. */
function requestEntry(first, second) {
  if (typeof first === 'number') {
    const extra = typeof second === 'string' ? { code: second } : (second ?? {});
    return {
      status: first,
      code: extra.code ?? extra.error?.code ?? null,
      replay: Boolean(extra.idempotentReplay ?? extra.replay ?? extra.meta?.idempotentReplay),
      details: extra.details ?? extra.error?.details ?? {},
      requestId: extra.requestId ?? null,
    };
  }
  const entry = first ?? {};
  const error = entry.error ?? entry.body?.error ?? null;
  return {
    status: entry.status ?? entry.statusCode ?? entry.httpStatus ?? null,
    code: entry.code ?? error?.code ?? null,
    replay: Boolean(entry.idempotentReplay ?? entry.replay ?? entry.meta?.idempotentReplay ?? entry.body?.meta?.idempotentReplay),
    details: entry.details ?? error?.details ?? {},
    requestId: entry.requestId ?? null,
  };
}

/**
 * @param {{ repo?: object | null, runner?: object | null, live?: object | null, clock: object, config?: object }} options
 */
// @spec DATA-HEALTH-001, DATA-HEALTH-012
export function createHealth({ repo = null, runner = null, live = null, clock, config = {}, ...extras } = {}) {
  if (!clock || typeof clock.nowIso !== 'function') throw new TypeError('createHealth needs the server clock.');

  let repoRef = null;
  let runnerRef = null;
  let liveRef = live ?? null;
  let changeLogRef = extras.changeLog ?? null;

  const startedAtIso = clock.nowIso();
  const startedMs = clock.nowMs();
  let unavailableReason = reasonText(extras.unavailableReason) ?? reasonText(extras.unavailable) ?? null;
  let validationWarnings = warningsFrom(extras.validation ?? extras.validationWarnings ?? extras.warnings);
  const migrationsGiven = Array.isArray(extras.migrations) ? [...extras.migrations] : null;

  const write = { lastCommitAtIso: null, lastWriteDurationMs: 0, lastWriteError: null };
  const files = { sizeBytes: null, lastBackupAtIso: null, backupCount: 0 };
  const integrityViolations = [];
  const requests = { last5xxAtIso: null, fives: [], conflicts: [], busy: [], replays: [] };
  const sections = new Map();
  const conditions = new Map();

  const dataPath = config.dataPath ?? null;
  const storeDir = config.storeDir ?? (dataPath ? dirname(dataPath) : null);

  // -------------------------------------------------------------------------
  // Store file facts (read asynchronously, served from memory)

  let refreshChain = Promise.resolve();
  async function readFileFacts() {
    if (dataPath) {
      try {
        files.sizeBytes = (await stat(dataPath)).size;
      } catch {
        files.sizeBytes = null;
      }
    }
    if (storeDir) {
      let names = [];
      try {
        names = await readdir(join(storeDir, 'backups'));
      } catch {
        names = [];
      }
      let count = 0;
      let newestMs = null;
      for (const name of names) {
        const m = BACKUP_NAME_RE.exec(String(name));
        if (!m) continue;
        count += 1;
        const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
        if (newestMs === null || ms > newestMs) newestMs = ms;
      }
      files.backupCount = count;
      files.lastBackupAtIso = newestMs === null ? null : new Date(newestMs).toISOString();
    }
  }

  /** Re-reads the store file size and the backups directory; refreshes run one after another. */
  function refresh() {
    const next = refreshChain.then(readFileFacts, readFileFacts);
    refreshChain = next.catch(() => {});
    return next.then(() => undefined);
  }

  // -------------------------------------------------------------------------
  // Wiring

  // @spec DATA-HEALTH-008
  function onCommit(event) {
    write.lastCommitAtIso = typeof event?.atIso === 'string' ? event.atIso : clock.nowIso();
    write.lastWriteError = null;
    refresh().catch(() => {});
  }

  /** Appends a commit-time INTEGRITY_VIOLATION once (a request ID seen before is not added again). */
  // @spec DATA-HEALTH-010
  function addCommitViolation(event) {
    const requestId = event?.requestId ?? null;
    if (requestId !== null && integrityViolations.some((v) => v.requestId === requestId)) return;
    integrityViolations.push({
      owner: event?.owner ?? 'DATA',
      code: event?.code ?? 'INTEGRITY_VIOLATION',
      invariant: event?.invariant ?? null,
      entityType: event?.entityType ?? event?.collection ?? null,
      entityId: event?.entityId ?? event?.id ?? null,
      source: event?.source ?? null,
      atIso: typeof event?.atIso === 'string' ? event.atIso : clock.nowIso(),
      requestId,
    });
  }

  // @spec DATA-HEALTH-008
  function onWriteError(error) {
    write.lastWriteError = describeWriteError(error, typeof error?.atIso === 'string' ? error.atIso : clock.nowIso());
  }

  // Subscriptions to the repository: commits, and, where the repository
  // reports them itself, integrity violations and failed writes.
  const subscriptions = [];
  let observesViolations = false;
  let observesWrites = false;

  function attachRepo(next) {
    for (const off of subscriptions.splice(0)) callOr(off, null);
    repoRef = next ?? null;
    observesViolations = false;
    observesWrites = false;
    if (!repoRef) return;
    const subscribe = (method, listener) => {
      if (typeof repoRef[method] !== 'function') return false;
      const off = repoRef[method](listener);
      if (typeof off === 'function') subscriptions.push(off);
      return true;
    };
    subscribe('onCommit', onCommit);
    observesViolations = subscribe('onIntegrityViolation', addCommitViolation);
    observesWrites = subscribe('onWriteError', onWriteError);
  }

  /** The repository's own store facts (storeStats), when it offers them. */
  function repoStats() {
    if (!repoRef || typeof repoRef.storeStats !== 'function') return null;
    return callOr(() => repoRef.storeStats(), null);
  }

  function lastWriteError() {
    const stats = repoStats();
    if (stats && 'lastWriteError' in stats) return stats.lastWriteError ?? null;
    return write.lastWriteError;
  }

  function attachRunner(next) {
    if (runnerRef === next) return;
    runnerRef = next ?? null;
    if (runnerRef && typeof runnerRef.attachHealth === 'function') runnerRef.attachHealth(api);
  }

  function attachLive(next, changeLog) {
    liveRef = next ?? null;
    if (changeLog) changeLogRef = changeLog;
  }

  // -------------------------------------------------------------------------
  // Recorders

  function pruneWindow(list, nowMs) {
    while (list.length > 0 && list[0] <= nowMs - HOUR_MS) list.shift();
  }

  // @spec DATA-HEALTH-006, DATA-HEALTH-008, DATA-HEALTH-010
  function recordRequest(first, second) {
    const entry = requestEntry(first, second);
    const nowMs = clock.nowMs();
    const nowIso = clock.nowIso();
    const status = Number(entry.status);
    if (status >= 500) {
      requests.fives.push(nowMs);
      requests.last5xxAtIso = nowIso;
    }
    if (entry.code === 'STALE_VERSION') requests.conflicts.push(nowMs);
    if (entry.code === 'STORE_BUSY') requests.busy.push(nowMs);
    if (entry.replay) requests.replays.push(nowMs);
    if (entry.code === 'STORE_WRITE_FAILED' && !observesWrites) {
      write.lastWriteError = describeWriteError({ code: 'STORE_WRITE_FAILED', message: 'The last store write failed. Nothing was committed.' }, nowIso);
    }
    if (entry.code === 'INTEGRITY_VIOLATION' && !observesViolations) {
      const details = entry.details ?? {};
      addCommitViolation({
        code: 'INTEGRITY_VIOLATION',
        invariant: details.invariant ?? null,
        entityType: details.collection ?? null,
        entityId: details.id ?? null,
        source: 'user',
        atIso: nowIso,
        requestId: entry.requestId ?? details.requestId ?? null,
      });
    }
  }

  /**
   * A commit-time INTEGRITY_VIOLATION seen outside a request (a job
   * transaction). Ignored when the repository reports violations itself.
   */
  // @spec DATA-HEALTH-010, DATA-JOB-031
  function recordCommitViolation(event) {
    if (!observesViolations) addCommitViolation(event);
  }

  // @spec DATA-HEALTH-016
  function recordIntegrityViolation({ owner = null, code = null, entityType = null, entityId = null, source = null } = {}) {
    integrityViolations.push({ owner, code, entityType, entityId, source, atIso: clock.nowIso() });
  }

  // @spec DATA-HEALTH-008
  function recordWrite({ ok = true, error = null, durationMs = null, atIso = null, sizeBytes = null } = {}) {
    const at = atIso ?? clock.nowIso();
    if (Number.isFinite(durationMs) && durationMs >= 0) write.lastWriteDurationMs = durationMs;
    if (Number.isFinite(sizeBytes) && sizeBytes >= 0) files.sizeBytes = sizeBytes;
    if (ok) {
      write.lastCommitAtIso = at;
      write.lastWriteError = null;
    } else {
      write.lastWriteError = describeWriteError(error ?? { code: 'STORE_WRITE_FAILED' }, at);
    }
  }

  function setUnavailable(reason) {
    unavailableReason = reasonText(reason) ?? DEFAULT_UNAVAILABLE_REASON;
  }

  // @spec DATA-HEALTH-009
  function setValidation(result) {
    validationWarnings = warningsFrom(result);
  }

  // @spec DATA-HEALTH-014
  function registerSection(name, read) {
    if (typeof name !== 'string' || name.length === 0) throw new TypeError('A health section needs a name.');
    if (typeof read !== 'function') throw new TypeError(`Health section ${name} needs a read function.`);
    if (RESERVED_SECTIONS.has(name)) throw new Error(`Health section name ${name} is reserved for the platform panel.`);
    if (sections.has(name)) throw new Error(`Health section ${name} is already registered.`);
    sections.set(name, read);
  }

  // @spec DATA-HEALTH-015, DATA-HEALTH-017
  function registerCondition(name, read, owner = null) {
    if (typeof name !== 'string' || name.length === 0) throw new TypeError('A health condition needs a name.');
    if (typeof read !== 'function') throw new TypeError(`Health condition ${name} needs a read function.`);
    if (conditions.has(name)) throw new Error(`Health condition ${name} is already registered.`);
    conditions.set(name, { read, owner: owner ?? null });
  }

  // -------------------------------------------------------------------------
  // Views

  function conditionEntries() {
    return [...conditions.entries()].map(([name, { read, owner }]) => {
      let result;
      try {
        result = read() ?? {};
      } catch {
        result = { degraded: true, message: `The health condition ${name} could not be read.`, details: {} };
      }
      return {
        name,
        owner,
        degraded: result.degraded === true,
        message: typeof result.message === 'string' ? result.message : null,
        details: result.details && typeof result.details === 'object' ? { ...result.details } : {},
      };
    });
  }

  function jobRecords() {
    if (!runnerRef || typeof runnerRef.statuses !== 'function') return [];
    return toArray(callOr(() => runnerRef.statuses(), []));
  }

  function consecutiveFailuresOf(name) {
    if (runnerRef && typeof runnerRef.consecutiveFailures === 'function') return runnerRef.consecutiveFailures(name);
    return 0;
  }

  /** The causes of a degraded status, in the order System Health lists them. */
  // @spec DATA-HEALTH-007, DATA-HEALTH-008, DATA-HEALTH-009, DATA-HEALTH-010, DATA-HEALTH-015, DATA-HEALTH-016
  function degradedCauses(conditionList) {
    const causes = [];
    if (jobRecords().some((r) => consecutiveFailuresOf(r.name) >= FAILURE_THRESHOLD)) {
      causes.push('A background job failed three times in a row.');
    }
    if (lastWriteError()) causes.push('The last store write failed.');
    if (validationWarnings.length > 0) causes.push('Store validation found problems.');
    if (integrityViolations.length > 0) causes.push('A data integrity problem was recorded since the server started.');
    for (const condition of conditionList) {
      if (condition.degraded) causes.push(condition.message ?? `The health condition ${condition.name} reports a problem.`);
    }
    return causes;
  }

  function isUnavailable() {
    return unavailableReason !== null || repoRef === null;
  }

  // @spec DATA-HEALTH-011, DATA-HEALTH-012
  function status() {
    if (isUnavailable()) return 'unavailable';
    return degradedCauses(conditionEntries()).length > 0 ? 'degraded' : 'ok';
  }

  // @spec DATA-HEALTH-001
  function publicView() {
    const appVersion = String(config.appVersion ?? 'unknown');
    if (isUnavailable()) return { status: 'unavailable', appVersion, reason: unavailableReason ?? DEFAULT_UNAVAILABLE_REASON };
    const causes = degradedCauses(conditionEntries());
    return causes.length > 0 ? { status: 'degraded', appVersion, reason: causes.join(' ') } : { status: 'ok', appVersion, reason: null };
  }

  function migrationsList() {
    if (migrationsGiven) return [...migrationsGiven];
    if (!repoRef) return [];
    return toArray(callOr(() => repoRef.list('migrations', {}), [])).map((m) => ({ ...m }));
  }

  function liveSection() {
    const changeLog = changeLogRef ?? liveRef?.changeLog ?? null;
    return {
      sseConnections: numberFrom(liveRef, 'connectionCount', 'sseConnections') ?? 0,
      changeLogSize: numberFrom(changeLog, 'size') ?? numberFrom(liveRef, 'changeLogSize') ?? 0,
      oldestBufferedRev: numberFrom(changeLog, 'oldestRev') ?? numberFrom(liveRef, 'oldestBufferedRev', 'oldestRev') ?? null,
    };
  }

  function requestsSection() {
    const nowMs = clock.nowMs();
    for (const list of [requests.fives, requests.conflicts, requests.busy, requests.replays]) pruneWindow(list, nowMs);
    return {
      last5xxAtIso: requests.last5xxAtIso,
      count5xxLastHour: requests.fives.length,
      conflictsLastHour: requests.conflicts.length,
      storeBusyLastHour: requests.busy.length,
      idempotentReplaysLastHour: requests.replays.length,
    };
  }

  // @spec DATA-HEALTH-002, DATA-HEALTH-003, DATA-HEALTH-004, DATA-HEALTH-005, DATA-HEALTH-006, DATA-HEALTH-013, DATA-HEALTH-014, DATA-HEALTH-015
  function adminView() {
    const records = jobRecords();
    const stats = repoStats();
    const writeError = lastWriteError();
    const view = {
      server: {
        appVersion: String(config.appVersion ?? 'unknown'),
        nodeVersion: process.version,
        startedAtIso,
        uptimeSec: Math.max(0, Math.floor((clock.nowMs() - startedMs) / 1000)),
        pid: process.pid,
        host: config.host ?? null,
      },
      store: {
        kind: 'json',
        schemaVersion: stats?.schemaVersion ?? CURRENT_SCHEMA_VERSION,
        storeEpoch: repoRef ? callOr(() => repoRef.storeEpoch(), null) : null,
        storeRev: repoRef ? callOr(() => repoRef.storeRev(), null) : null,
        sizeBytes: files.sizeBytes,
        origin: repoRef && typeof repoRef.storeOrigin === 'function' ? callOr(() => repoRef.storeOrigin(), null) : null,
        lastCommitAtIso: stats && 'lastCommitAtIso' in stats ? stats.lastCommitAtIso ?? null : write.lastCommitAtIso,
        lastWriteDurationMs: Number.isFinite(stats?.lastWriteDurationMs) ? stats.lastWriteDurationMs : write.lastWriteDurationMs,
        lastWriteError: writeError ? { ...writeError } : null,
        lastBackupAtIso: files.lastBackupAtIso,
        backupCount: files.backupCount,
        validation: { status: validationWarnings.length > 0 ? 'warnings' : 'ok', warnings: validationWarnings.map((w) => (w && typeof w === 'object' ? { ...w } : w)) },
        integrityViolations: integrityViolations.map((v) => ({ ...v })),
        migrations: Array.isArray(stats?.migrations) ? stats.migrations.map((m) => (m && typeof m === 'object' ? { ...m } : m)) : migrationsList(),
      },
      jobs: records.map((r) => ({
        name: r.name,
        lastOutcome: r.lastOutcome ?? null,
        lastFinishedAtIso: r.lastFinishedAtIso ?? null,
        failures: r.failures ?? 0,
        ranSinceStartup: r.ranSinceStartup === true,
      })),
      jobWarnings: records.flatMap((r) =>
        (r.warnings ?? []).map((w) => ({ jobName: r.name, code: w.code, message: w.message, atIso: w.atIso ?? null })),
      ),
      live: liveSection(),
      requests: requestsSection(),
      conditions: conditionEntries(),
    };
    for (const [name, read] of sections) {
      view[name] = callOr(() => read(), { error: `The health section ${name} could not be read.` });
    }
    return view;
  }

  const api = {
    registerSection,
    registerCondition,
    recordRequest,
    recordIntegrityViolation,
    status,
    publicView,
    adminView,
    refresh,
    recordWrite,
    recordCommitViolation,
    recordBackup: () => refresh(),
    setUnavailable,
    setValidation,
    attachRepo,
    attachRunner,
    attachLive,
  };

  attachRepo(repo);
  if (runner) attachRunner(runner);
  refresh().catch(() => {});
  return api;
}
