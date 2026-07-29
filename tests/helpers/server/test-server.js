// In-process Groundline server for API tests, and a repository without HTTP
// for tests under tests/server/repo. The server runs on 127.0.0.1 on an
// ephemeral port with a store inside a fresh temporary directory, the manual
// clock, seeded ULID randomness, shortened timings and scheduling off.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003, DATA-SEAM-005, DATA-SEAM-006, DATA-SEAM-008

import { createServer } from '../../../server/server.js';
import { createManualClock } from '../../../server/clock.js';
import { loadConfig } from '../../../server/config.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { register as registerDataComponent } from '../../../server/components/data.js';
import { createMemoryStore } from '../../../server/repo/memory-store.js';
import { createRepository } from '../../../server/repo/repository.js';
import { createUlid } from '../../../server/repo/ulid.js';
import { createWriterQueue } from '../../../server/repo/writer-queue.js';

import { createApiClient } from './api-client.js';
import { createFixtureComponent, createStubIam, createStubNotify } from './fixture-component.js';
import { buildDocument, TEST_USER } from './record-builders.js';
import { seededUlidRandom } from './seeded-random.js';
import { openEventStream } from './sse-client.js';
import { makeTempStoreDir, writeSiblingFile, writeStoreFile } from './temp-store.js';
import { START_ISO, TEST_TIMINGS } from './timings.js';

/** The `data` component as an assembly entry. */
export const dataComponent = Object.freeze({ key: 'data', register: registerDataComponent });

/**
 * The Origin the test clients send. It is the Groundline Vite origin, which
 * is in the default allowlist, and startTestServer also lists it explicitly.
 */
export const TEST_ORIGIN = 'http://localhost:5174';

/** A corrupt store file: not parseable JSON. */
export const CORRUPT_STORE_TEXT = '{ "schemaVersion": 1, "storeRev": ';

const openServers = new Set();

/** Closes every test server still open (for an afterEach or afterAll hook). */
export async function closeAllTestServers() {
  const pending = [...openServers];
  await Promise.allSettled(pending.map((s) => s.close()));
}

/** A logger whose lines are kept in memory, stamped by the given clock (the server clock). */
function createCapturingLogger(clock) {
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line), ...(clock ? { clock } : {}) });
  return { logger, lines };
}

async function prepareStore({ dataPath, store, fixture }) {
  if (store === 'missing') return;
  if (store === 'corrupt') {
    await writeStoreFile(dataPath, CORRUPT_STORE_TEXT);
    return;
  }
  if (store === 'empty') {
    await writeStoreFile(dataPath, buildDocument({}, { evaluations: Boolean(fixture?.evaluationsStub) }));
    return;
  }
  if (typeof store === 'string') throw new TypeError(`Unknown store option: ${store}. Use empty, missing, corrupt or a document.`);
  await writeStoreFile(dataPath, store);
}

function buildTestConfig({ dataPath, dir, overrides }) {
  const base = loadConfig({
    NODE_ENV: 'test',
    GL_DATA_PATH: dataPath,
    GL_HOST: '127.0.0.1',
    GL_PORT: '0',
    GL_JOBS: 'off',
    GL_ALLOWED_ORIGINS: TEST_ORIGIN,
  });
  return Object.freeze({
    ...base,
    dataPath,
    storeDir: dir,
    host: '127.0.0.1',
    port: 0,
    jobsEnabled: false,
    nodeEnv: 'test',
    allowedOrigins: [TEST_ORIGIN],
    ...overrides,
  });
}

/**
 * Starts an in-process server.
 * @param {{
 *   components?: object[],
 *   iam?: ReturnType<typeof createStubIam>,
 *   notify?: ReturnType<typeof createStubNotify>,
 *   fixture?: ReturnType<typeof createFixtureComponent>,
 *   fixtureOptions?: object,
 *   clock?: object,
 *   store?: 'empty' | 'missing' | 'corrupt' | object,
 *   siblingFiles?: Record<string, object | string | null>,
 *   fs?: object,
 *   timings?: object,
 *   ulidRandom?: Function,
 *   config?: object,
 *   defaultUserId?: string,
 *   keepDir?: boolean,
 *   onCleanup?: (close: () => Promise<void>) => void,
 *   serverLogger?: 'capture' | 'default',
 * }} [opts]
 *   serverLogger 'default' passes no logger, so createServer builds its own (standard output);
 *   otherwise log lines are captured in handle.logs.
 */
export async function startTestServer(opts = {}) {
  process.env.NODE_ENV = 'test';
  const iam = opts.iam ?? createStubIam();
  const notify = opts.notify ?? createStubNotify();
  const fixture = opts.fixture ?? createFixtureComponent(opts.fixtureOptions);
  const components = opts.components ?? [dataComponent, iam.component, notify.component, fixture];
  const clock = opts.clock ?? createManualClock(START_ISO);
  const store = opts.store ?? 'empty';
  const siblingFiles = opts.siblingFiles ?? { 'fixture.json': { ok: true } };
  const timings = opts.timings ?? TEST_TIMINGS;
  const ulidRandom = opts.ulidRandom ?? seededUlidRandom(1);

  const temp = await makeTempStoreDir();
  const { dir, dataPath, lockPath, backupsDir } = temp;
  const { logger, lines: logs } = createCapturingLogger(clock);
  let server = null;
  try {
    await prepareStore({ dataPath, store, fixture: components.includes(fixture) ? fixture : null });
    for (const [name, content] of Object.entries(siblingFiles)) {
      if (content !== null && content !== undefined) await writeSiblingFile(dataPath, name, content);
    }
    const config = buildTestConfig({ dataPath, dir, overrides: opts.config ?? {} });
    const serverLogger = opts.serverLogger === 'default' ? undefined : logger;
    server = await createServer({ config, components, clock, timings, fs: opts.fs, ulidRandom, logger: serverLogger });
  } catch (error) {
    if (!opts.keepDir) await temp.cleanup().catch(() => {});
    throw error;
  }

  const origin = (opts.config?.allowedOrigins ?? [TEST_ORIGIN])[0];
  const defaultUserId = opts.defaultUserId ?? TEST_USER.admin.id;
  let closed = false;

  const handle = {
    url: server.url,
    port: server.port,
    repo: server.repo,
    runner: server.runner,
    health: server.health,
    clock: server.clock ?? clock,
    server,
    dir,
    dataPath,
    lockPath,
    backupsDir,
    logs,
    iam,
    notify,
    fixture,
    api: createApiClient(server.url, { userId: defaultUserId, origin }),
    /** An API client acting as another stub user. */
    as(userId, clientOpts = {}) {
      return createApiClient(server.url, { userId, origin, ...clientOpts });
    },
    /** Opens GET /api/events as a stub user. */
    events(userId = defaultUserId, { lastEventId, lastEventIdQuery, expectedUserId = userId, headers = {} } = {}) {
      const params = new URLSearchParams();
      if (expectedUserId) params.set('expectedUserId', expectedUserId);
      if (lastEventIdQuery) params.set('lastEventId', lastEventIdQuery);
      const query = params.size > 0 ? `?${params}` : '';
      return openEventStream(`${server.url}/api/events${query}`, {
        headers: { ...(userId ? { 'X-Test-User': userId } : {}), ...headers },
        lastEventId,
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      openServers.delete(handle);
      try {
        await server.close();
      } finally {
        if (!opts.keepDir) await temp.cleanup();
      }
    },
  };
  openServers.add(handle);
  opts.onCleanup?.(handle.close);
  return handle;
}

/**
 * Runs fn with a started server and always closes it.
 * @template T
 * @param {Parameters<typeof startTestServer>[0]} opts
 * @param {(server: Awaited<ReturnType<typeof startTestServer>>) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTestServer(opts, fn) {
  const server = await startTestServer(opts);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

/**
 * A repository on the memory store, for repository and unit-of-work tests
 * without HTTP.
 * @param {{ document?: object, registryComponents?: object[], clock?: object, ulidRandom?: Function, notifyHook?: Function, writerWaitLimitMs?: number }} [opts]
 */
export async function buildRepoOnly(opts = {}) {
  const fixture = createFixtureComponent({ evaluationsStub: true });
  const notify = createStubNotify();
  const registryComponents = opts.registryComponents ?? [dataComponent, fixture];
  const registry = createRegistry();
  for (const component of registryComponents) component.register(registry);
  const document = opts.document ?? buildDocument({}, { evaluations: registryComponents.includes(fixture) });
  const clock = opts.clock ?? createManualClock(START_ISO);
  const ulid = createUlid({ random: opts.ulidRandom ?? seededUlidRandom(1) });
  const writer = createWriterQueue({ waitLimitMs: opts.writerWaitLimitMs ?? TEST_TIMINGS.writerWaitLimitMs });
  const { logger, lines: logs } = createCapturingLogger(clock);
  const store = createMemoryStore(document);
  const repo = await createRepository({ store, registry, clock, ulid, writer, notifyHook: opts.notifyHook ?? notify.notify, logger });
  return { repo, registry, store, clock, ulid, writer, logs, notify, fixture };
}
