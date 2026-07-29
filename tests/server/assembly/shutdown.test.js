// @vitest-environment node
// Server shutdown (sub-slice 2a; data-platform design: Module Map
// `server/server.js` and `server/main.js`, Test seams "Shutdown").
//
// close() stops scheduling jobs, waits for the running transaction to finish,
// sends the `system` event with state `shutting_down`, closes every live
// stream and HTTP connection and removes the lockfile, so a test's temporary
// directory can be deleted at once on Windows. server/main.js calls close on
// SIGINT and SIGTERM.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - runner.run(name, { kind: 'manual' }) resolves to the run record, whose
//     lastOutcome is 'changed' after a run that committed a transaction;
//   - a job transaction holds the writer for as long as its callback runs;
//   - GET /api/health answers { status, appVersion, reason } without a session;
//   - the startTestServer handle's close() calls the server's close() once
//     and, with keepDir, leaves the temporary directory in place.
// Test data only: no record holds PHI.

import { existsSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApiClient } from '../../helpers/server/api-client.js';
import { buildDocument, resetBuilderIds, TEST_STORE_EPOCH, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreFile, removeWithRetry } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { TEST_TIMINGS } from '../../helpers/server/timings.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const CLOSE_LIMIT_MS = 3000;

// ---------------------------------------------------------------------------
// Local helpers (the module contracts are read here)

const keptDirs = [];

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
  for (const dir of keptDirs.splice(0)) await removeWithRetry(dir);
});

/** A test server whose temporary directory the test removes itself. */
async function startKept(opts = {}) {
  const server = await startTestServer({ ...opts, keepDir: true });
  keptDirs.push(server.dir);
  return server;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resolves with the promise's value, or rejects after ms. */
function within(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms} ms.`)), ms);
    }),
  ]);
}

/** Tracks whether a promise has settled. */
function track(promise) {
  const state = { settled: false, value: undefined, error: undefined };
  state.done = promise.then(
    (value) => {
      state.settled = true;
      state.value = value;
      return value;
    },
    (error) => {
      state.settled = true;
      state.error = error;
      throw error;
    },
  );
  return state;
}

/** A job body that inserts a gadget and then waits inside its transaction. */
function heldTransaction(fixture) {
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let entered;
  const inside = new Promise((r) => {
    entered = r;
  });
  const result = { gadgetId: null };
  fixture.job.setMode(async (ctx) => {
    await ctx.transact(async (tx) => {
      const id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id, name: 'Committed during shutdown', widgetId: null });
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
      result.gadgetId = id;
      entered();
      await gate;
    });
  });
  return { release, inside, result };
}

/** One GET over a keep-alive connection; resolves with the response and the socket. */
function keepAliveGet(url) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  return new Promise((resolvePromise, reject) => {
    const req = http.get(url, { agent }, (res) => {
      res.resume();
      res.on('end', () => resolvePromise({ status: res.statusCode, socket: req.socket, agent }));
    });
    req.on('error', reject);
  });
}

function socketClosed(socket) {
  if (socket.destroyed) return Promise.resolve();
  return new Promise((r) => socket.once('close', r));
}

async function requestError(url) {
  try {
    await createApiClient(url).get('/api/health');
  } catch (error) {
    return error;
  }
  throw new Error('Expected the closed server to refuse the connection.');
}

// ---------------------------------------------------------------------------

describe('close()', () => {
  // @spec DATA-SEAM-008
  it('waits for the running transaction to finish and keeps the lock until then', async () => {
    const server = await startKept({ timings: { ...TEST_TIMINGS, writerWaitLimitMs: 5000 } });
    const revBefore = await server.repo.storeRev();
    const held = heldTransaction(server.fixture);
    const run = track(server.runner.run('fixture.tick', { kind: 'manual' }));
    await held.inside;

    const closing = track(server.close());
    await sleep(150);
    expect(closing.settled).toBe(false);
    expect(existsSync(server.lockPath)).toBe(true);

    held.release();
    await within(closing.done, CLOSE_LIMIT_MS, 'close()');
    const record = await run.done;
    expect(record.lastOutcome).toBe('changed');

    const onDisk = await readStoreFile(server.dataPath);
    expect(onDisk.gadgets.map((g) => g.id)).toContain(held.result.gadgetId);
    expect(onDisk.storeRev).toBe(revBefore + 1);
    expect(existsSync(server.lockPath)).toBe(false);
  });

  // @spec DATA-SEAM-008
  it('stops scheduling jobs', async () => {
    const server = await startTestServer({ config: { jobsEnabled: true }, fixtureOptions: { jobEveryMs: 40 } });
    await server.fixture.job.waitForRuns(3, 3000);

    await within(server.close(), CLOSE_LIMIT_MS, 'close()');
    const runsAtClose = server.fixture.job.runs.length;
    await sleep(300);
    expect(server.fixture.job.runs.length).toBe(runsAtClose);
    expect(server.fixture.job.runs.every((r) => r.finished)).toBe(true);
  });

  // @spec DATA-SEAM-008
  it('sends system shutting_down to every live stream and then ends each stream', async () => {
    const server = await startTestServer({ store: buildDocument() });
    const appVersion = (await createApiClient(server.url).get('/api/health')).body.appVersion;
    const streams = [await server.events(ADMIN.id), await server.events(QAS.id)];
    for (const stream of streams) expect(stream.response.status).toBe(200);

    await within(server.close(), CLOSE_LIMIT_MS, 'close()');

    for (const stream of streams) {
      const event = await stream.waitFor((e) => e.event === 'system' && e.data?.state === 'shutting_down', 1000);
      expect(event.data).toEqual({ state: 'shutting_down', appVersion, storeEpoch: TEST_STORE_EPOCH });
      // Nothing commits in this test, so a change event can only mean the stream stayed open.
      await expect(stream.next('change', 1000)).rejects.toThrow(/closed/);
    }
  });

  // @spec DATA-SEAM-008
  it('closes idle keep-alive HTTP connections and stops accepting new ones', async () => {
    const server = await startTestServer();
    const url = server.url;
    const { status, socket, agent } = await keepAliveGet(`${url}/api/health`);
    expect(status).toBe(200);
    expect(socket.destroyed).toBe(false);

    await within(server.close(), CLOSE_LIMIT_MS, 'close() with an idle keep-alive connection');
    await within(socketClosed(socket), 1000, 'the keep-alive socket close');
    agent.destroy();

    const error = await requestError(url);
    expect(error.code).toBe('ECONNREFUSED');
  }, 10000);

  // @spec DATA-SEAM-008
  it('removes its lockfile', async () => {
    const server = await startKept();
    expect(existsSync(server.lockPath)).toBe(true);
    await within(server.close(), CLOSE_LIMIT_MS, 'close()');
    expect(existsSync(server.lockPath)).toBe(false);
  });

  // @spec DATA-SEAM-008
  it('leaves a temporary directory that can be deleted at once, with no retry, after writes and live streams', async () => {
    const server = await startKept();
    const created = await server.api.create('widgets', { code: 'GONE1', name: 'Written before shutdown' });
    expect(created.status).toBe(201);
    const stream = await server.events(ADMIN.id);
    expect(stream.response.status).toBe(200);
    const keepAlive = await keepAliveGet(`${server.url}/api/health`);

    await within(server.close(), CLOSE_LIMIT_MS, 'close()');
    stream.close();
    keepAlive.agent.destroy();
    // No maxRetries: on Windows a handle still open makes this throw EBUSY or EPERM.
    rmSync(server.dir, { recursive: true, force: false });
    expect(existsSync(server.dir)).toBe(false);
  });
});

describe('signals', () => {
  // @spec DATA-SEAM-008
  it('server/main.js closes the server on SIGINT and on SIGTERM', async () => {
    const source = await readFile(resolve(REPO_ROOT, 'server', 'main.js'), 'utf8');
    expect(source).toMatch(/process\.(?:on|once)\(\s*['"]SIGINT['"]/);
    expect(source).toMatch(/process\.(?:on|once)\(\s*['"]SIGTERM['"]/);
    expect(source).toMatch(/\.close\s*\(/);
  });
});
