// @vitest-environment node
// createServer(options) as the whole server, and the timing overrides it
// accepts only under NODE_ENV=test (sub-slice 2a; data-platform design:
// Module Map `server/server.js` and `server/main.js`, Test seams).
//
// createServer opens the store at options.config.dataPath, assembles
// options.components, listens on options.config.host and options.config.port
// (0 picks an ephemeral port) and resolves to
// { url, port, repo, runner, health, clock, close }. server/main.js only builds
// those options from the environment and calls it. Under NODE_ENV=test,
// options.timings shortens the writer wait limit (10 s), the job trigger
// debounce (2 s), the heartbeat interval (25 s) and the rename retry delays
// (20 to 320 ms); in every other environment the server ignores it.
//
// The servers here are started with createServer directly (startDirect below)
// so a test controls NODE_ENV; the stub IAM, the stub NOTIF and the fixture
// component stand in for the business components.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - createServer decides the environment from options.config.nodeEnv;
//     startDirect also sets process.env.NODE_ENV to the same value for the
//     server's life, so reading either one gives the same answer;
//   - DL_JOBS left unset means scheduling on (jobsEnabled true);
//   - a job transaction holds the writer for as long as its callback runs
//     (holdWriter), and runner.run(name, { kind: 'manual' }) runs a job while
//     scheduling is off;
//   - the JSON store calls fs.rename(tempPath, dataPath) on the adapter it was
//     given, looked up at call time, and retries a rename that fails with
//     EPERM after each delay in turn (five retries);
//   - GET /api/health answers { status, appVersion, reason } without a session;
//   - repo.storeEpoch() and repo.storeRev() may be sync or async (awaited).
// Test data only: no record holds PHI.

import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { loadConfig } from '../../../server/config.js';
import { createLogger } from '../../../server/logger.js';
import { createServer } from '../../../server/server.js';

import { createApiClient } from '../../helpers/server/api-client.js';
import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, resetBuilderIds, TEST_STORE_EPOCH, TEST_USER } from '../../helpers/server/record-builders.js';
import { seededUlidRandom } from '../../helpers/server/seeded-random.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { makeTempStoreDir, readStoreFile, writeSiblingFile, writeStoreFile } from '../../helpers/server/temp-store.js';
import { dataComponent, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { DESIGN_TIMINGS, START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ADMIN = TEST_USER.admin;
const OTHER_EPOCH = '01JA4M2Q7X9K3T5V8B0C6D1E2G';
const RESULT_KEYS = ['url', 'port', 'repo', 'runner', 'health', 'clock', 'close'];

// ---------------------------------------------------------------------------
// Local helpers (the module contracts are read here)

const running = [];
const temps = [];
let savedNodeEnv;

beforeEach(() => {
  resetBuilderIds();
  savedNodeEnv = process.env.NODE_ENV;
});

afterEach(async () => {
  await Promise.allSettled(running.splice(0).map((s) => s.close()));
  for (const temp of temps.splice(0)) await temp.cleanup();
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedNodeEnv;
});

/**
 * Starts createServer on a fresh temporary store with the stub siblings and
 * the fixture component.
 */
async function startDirect({
  nodeEnv = 'test',
  timings = TEST_TIMINGS,
  fs,
  jobsEnabled = false,
  store,
  fixtureOptions,
  clock = createManualClock(START_ISO),
} = {}) {
  process.env.NODE_ENV = nodeEnv;
  const temp = await makeTempStoreDir();
  temps.push(temp);
  await writeStoreFile(temp.dataPath, store ?? buildDocument());
  await writeSiblingFile(temp.dataPath, 'fixture.json', { ok: true });
  const env = {
    NODE_ENV: nodeEnv,
    DL_DATA_PATH: temp.dataPath,
    DL_HOST: '127.0.0.1',
    DL_PORT: '0',
    DL_ALLOWED_ORIGINS: TEST_ORIGIN,
    ...(jobsEnabled ? {} : { DL_JOBS: 'off' }),
  };
  const base = loadConfig(env);
  const config = Object.freeze({
    ...base,
    dataPath: temp.dataPath,
    storeDir: temp.dir,
    host: '127.0.0.1',
    port: 0,
    jobsEnabled,
    nodeEnv,
    allowedOrigins: Object.freeze([TEST_ORIGIN]),
  });
  const iam = createStubIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent(fixtureOptions);
  const options = {
    config,
    components: [dataComponent, iam.component, notify.component, fixture],
    clock,
    timings,
    fs,
    ulidRandom: seededUlidRandom(1),
    logger: createLogger({ sink: () => {} }),
  };
  const server = await createServer(options);
  running.push(server);
  return { server, temp, fixture, clock, config, options, api: createApiClient(server.url, { userId: ADMIN.id, origin: TEST_ORIGIN }) };
}

function openEvents(server, userId = ADMIN.id) {
  return openEventStream(`${server.url}/api/events?expectedUserId=${encodeURIComponent(userId)}`, {
    headers: { 'X-Test-User': userId },
  });
}

/** Holds the writer with a job transaction until release() is called. */
async function holdWriter(server, fixture) {
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let entered;
  const inside = new Promise((r) => {
    entered = r;
  });
  fixture.job.setMode(async (ctx) => {
    await ctx.transact(async () => {
      entered();
      await gate;
    });
  });
  const run = server.runner.run('fixture.tick', { kind: 'manual' });
  await inside;
  return { release, run };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred, timeoutMs, label) {
  const until = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > until) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}.`);
    await sleep(5);
  }
}

function commitRuns(fixture) {
  return fixture.job.runs.filter((r) => r.trigger?.kind === 'commit');
}

function isStoreTemp(path) {
  return typeof path === 'string' && basename(path).startsWith('data.json.tmp');
}

/**
 * A faulty fs that timestamps every rename into the store file once armed.
 * arm(dataPath) makes the next five renames of the store temp file fail with
 * EPERM, so the sixth attempt (after the fifth retry) succeeds.
 */
function renameProbe() {
  const faulty = createFaultyFs();
  const stamps = [];
  let target = null;
  const fs = {
    ...faulty,
    async rename(...args) {
      if (target && typeof args[1] === 'string' && resolve(args[1]) === resolve(target)) stamps.push(performance.now());
      return faulty.rename(...args);
    },
  };
  return {
    fs,
    stamps,
    arm(dataPath) {
      target = dataPath;
      stamps.length = 0;
      faulty.setFail('rename', { code: 'EPERM', times: 5, match: isStoreTemp });
    },
  };
}

function gapsOf(stamps) {
  return stamps.slice(1).map((t, i) => t - stamps[i]);
}

// ---------------------------------------------------------------------------

describe('createServer(options)', () => {
  // @spec DATA-SEAM-001
  it('resolves to { url, port, repo, runner, health, clock, close } listening on 127.0.0.1 on an ephemeral port', async () => {
    const { server } = await startDirect();
    for (const key of RESULT_KEYS) expect(server, key).toHaveProperty(key);
    expect(typeof server.close).toBe('function');
    expect(Number.isInteger(server.port)).toBe(true);
    expect(server.port).toBeGreaterThan(0);
    expect(server.port).not.toBe(3101);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);

    const res = await createApiClient(server.url).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  // @spec DATA-SEAM-001, DATA-SEAM-002
  it('returns the clock it was given', async () => {
    const clock = createManualClock('2026-11-02T09:15:00.000Z');
    const { server } = await startDirect({ clock });
    expect(server.clock).toBe(clock);
    expect(server.clock.nowIso()).toBe('2026-11-02T09:15:00.000Z');
  });

  // @spec DATA-SEAM-001
  it('opens the store at options.config.dataPath and serves its records', async () => {
    const widget = buildWidget({ code: 'OPEN1', name: 'Opened from the configured path' });
    const { server, api } = await startDirect({ store: buildDocument({ widgets: [widget] }) });

    expect(await server.repo.storeEpoch()).toBe(TEST_STORE_EPOCH);
    const read = await api.get(`/api/widgets/${widget.id}`);
    expectReadEnvelope(read);
    expect(read.body.data.code).toBe('OPEN1');
    expect(read.body.meta.storeEpoch).toBe(TEST_STORE_EPOCH);
  });

  // @spec DATA-SEAM-001
  it('writes commits to options.config.dataPath', async () => {
    const { server, temp, api } = await startDirect();
    const revBefore = await server.repo.storeRev();
    const created = await api.create('widgets', { code: 'WRITE1', name: 'Written to the configured path' });
    expect(created.status).toBe(201);

    const onDisk = await readStoreFile(temp.dataPath);
    expect(onDisk.widgets.map((w) => w.code)).toContain('WRITE1');
    expect(onDisk.storeRev).toBe(revBefore + 1);
  });

  // @spec DATA-SEAM-001
  it('runs two servers side by side, each on its own port and its own store', async () => {
    const first = await startDirect({ store: buildDocument({ widgets: [buildWidget({ code: 'FIRST' })] }) });
    const second = await startDirect({
      store: buildDocument({ meta: { storeEpoch: OTHER_EPOCH }, widgets: [buildWidget({ code: 'SECOND' })] }),
    });
    expect(first.server.port).not.toBe(second.server.port);
    expect(await first.server.repo.storeEpoch()).toBe(TEST_STORE_EPOCH);
    expect(await second.server.repo.storeEpoch()).toBe(OTHER_EPOCH);

    const firstList = await first.api.get('/api/widgets');
    const secondList = await second.api.get('/api/widgets');
    expect(firstList.body.data.map((w) => w.code)).toEqual(['FIRST']);
    expect(secondList.body.data.map((w) => w.code)).toEqual(['SECOND']);
  });
});

describe('server/main.js', () => {
  // @spec DATA-SEAM-001
  it('only builds the options from the environment and calls createServer', async () => {
    const source = await readFile(resolve(REPO_ROOT, 'server', 'main.js'), 'utf8');
    expect(source).toMatch(/import\s*\{[^}]*\bcreateServer\b[^}]*\}\s*from\s*['"]\.\/server\.js['"]/);
    expect(source).toMatch(/import\s*\{[^}]*\bloadConfig\b[^}]*\}\s*from\s*['"]\.\/config\.js['"]/);
    expect(source).toMatch(/\bPRODUCTION_COMPONENTS\b/);
    expect(source).toMatch(/\bprocess\.env\b/);
    expect(source.match(/\bcreateServer\s*\(/g) ?? []).toHaveLength(1);
    // The server itself (Express, the store, the listener) lives behind createServer.
    expect(source).not.toMatch(/from\s*['"]express['"]|require\(\s*['"]express['"]\s*\)/);
    expect(source).not.toMatch(/from\s*['"]\.\/(?:app|repo\/|http\/|jobs\/|live\/)/);
    expect(source).not.toMatch(/\.listen\s*\(/);
    expect(source).not.toMatch(/\b3101\b|127\.0\.0\.1/);
  });
});

describe('timings under NODE_ENV=test', () => {
  // @spec DATA-SEAM-005
  it('applies the writer wait limit override: a queued request is removed with 503 STORE_BUSY', async () => {
    const { server, fixture, api } = await startDirect({ nodeEnv: 'test' });
    const hold = await holdWriter(server, fixture);
    const startedAt = Date.now();
    let res;
    try {
      res = await api.create('widgets', { code: 'BUSY1', name: 'Waited too long' });
    } finally {
      hold.release();
      await hold.run;
    }
    const waited = Date.now() - startedAt;
    expectErrorEnvelope(res, { status: 503, code: 'STORE_BUSY' });
    expect(res.headers['retry-after']).toBe('2');
    expect(waited).toBeGreaterThanOrEqual(TEST_TIMINGS.writerWaitLimitMs - 20);
    expect(waited).toBeLessThan(2000);

    const list = await api.get('/api/widgets');
    expect(list.body.data.map((w) => w.code)).not.toContain('BUSY1');
  });

  // @spec DATA-SEAM-005
  it('applies the heartbeat interval override', async () => {
    const { server } = await startDirect({ nodeEnv: 'test' });
    const stream = await openEvents(server);
    try {
      expect(stream.response.status).toBe(200);
      await sleep(700);
      const beats = stream.events.filter((e) => e.event === 'heartbeat');
      expect(beats.length).toBeGreaterThanOrEqual(3);
      expect(beats[0].data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev: await server.repo.storeRev(), atIso: START_ISO });
    } finally {
      stream.close();
    }
  });

  // @spec DATA-SEAM-005
  it('applies the trigger debounce override: a commit triggers its job after about 50 ms', async () => {
    const { fixture, api } = await startDirect({ nodeEnv: 'test', jobsEnabled: true });
    await fixture.job.waitForRuns(1);
    const committedAt = Date.now();
    const created = await api.create('widgets', { code: 'TRIG1', name: 'Triggers the fixture job' });
    expect(created.status).toBe(201);

    await waitUntil(() => commitRuns(fixture).length > 0, 1500, 'a commit-triggered run');
    const elapsed = Date.now() - committedAt;
    expect(elapsed).toBeLessThan(1500);
    const run = commitRuns(fixture)[0];
    expect(run.trigger.changes).toEqual(expect.arrayContaining([expect.objectContaining({ collection: 'widgets', id: created.body.data.id })]));
  });

  // @spec DATA-SEAM-005
  // Renames are retried on Windows only (DATA-WRITE-012).
  it.runIf(process.platform === 'win32')('applies the rename retry delay override', async () => {
    const probe = renameProbe();
    const { temp, api } = await startDirect({ nodeEnv: 'test', fs: probe.fs });
    probe.arm(temp.dataPath);

    const created = await api.create('widgets', { code: 'RETRY1', name: 'Written after five retries' });
    expect(created.status).toBe(201);
    expect(probe.stamps).toHaveLength(6);
    const gaps = gapsOf(probe.stamps);
    TEST_TIMINGS.renameRetryDelaysMs.forEach((delay, i) => expect(gaps[i]).toBeGreaterThanOrEqual(delay - 2));
    const total = gaps.reduce((sum, gap) => sum + gap, 0);
    const designTotal = DESIGN_TIMINGS.renameRetryDelaysMs.reduce((sum, delay) => sum + delay, 0);
    expect(total).toBeLessThan(designTotal / 2);
  });
});

describe('timings outside NODE_ENV=test', () => {
  // @spec DATA-SEAM-005
  it('ignores the writer wait limit override in development: a request waits past it and commits', async () => {
    const { server, fixture, api } = await startDirect({ nodeEnv: 'development' });
    const hold = await holdWriter(server, fixture);
    const startedAt = Date.now();
    const pending = api.create('widgets', { code: 'WAIT1', name: 'Waited for the writer' });
    await sleep(500);
    hold.release();
    await hold.run;
    const res = await pending;
    expect(res.status).toBe(201);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(480);
  });

  // @spec DATA-SEAM-005
  it('ignores the heartbeat override in development', async () => {
    const { server } = await startDirect({ nodeEnv: 'development' });
    const stream = await openEvents(server);
    try {
      expect(stream.response.status).toBe(200);
      await sleep(700);
      expect(stream.events.filter((e) => e.event === 'heartbeat').length).toBeLessThanOrEqual(1);
    } finally {
      stream.close();
    }
  });

  // @spec DATA-SEAM-005
  it('ignores the trigger debounce override in development: no commit-triggered run within 700 ms', async () => {
    const { fixture, api } = await startDirect({ nodeEnv: 'development', jobsEnabled: true });
    await fixture.job.waitForRuns(1);
    const created = await api.create('widgets', { code: 'TRIG2', name: 'Debounced for two seconds' });
    expect(created.status).toBe(201);
    await sleep(700);
    expect(commitRuns(fixture)).toHaveLength(0);
  });

  // @spec DATA-SEAM-005
  // Renames are retried on Windows only (DATA-WRITE-012).
  it.runIf(process.platform === 'win32')('ignores the rename retry delay override in development', async () => {
    const probe = renameProbe();
    const { temp, api } = await startDirect({ nodeEnv: 'development', fs: probe.fs });
    probe.arm(temp.dataPath);

    const created = await api.create('widgets', { code: 'RETRY2', name: 'Written after designed retries' });
    expect(created.status).toBe(201);
    expect(probe.stamps).toHaveLength(6);
    const gaps = gapsOf(probe.stamps);
    DESIGN_TIMINGS.renameRetryDelaysMs.forEach((delay, i) => expect(gaps[i]).toBeGreaterThanOrEqual(delay - 2));
  }, 10000);
});
