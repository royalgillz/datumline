// @vitest-environment node
//
// API tests for GET /api/health and GET /api/admin/health (sub-slice 2a,
// data-platform design: System Health; Module Map `server/routes/health.js`),
// against the in-process server assembled from the `data` component, the
// fixture component, a stub IAM and a stub NOTIF (tests/helpers/server).
//
// The Administrator is the stub IAM's `admin` user (the API client's default
// user). Role enforcement on GET /api/admin/health (DATA-ROUTE-003) is real
// IAM behavior and is tested in sub-slice 2b.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - GET /api/admin/health answers the panel object as the body itself
//     (DATA-ROUTE-007, asserted exactly below; panelOf also reads `data`); GET /api/health answers the
//     three-key object as the body itself, as DATA-HEALTH-001 states;
//   - adminView's `jobs` is a list of entries with `name` (or an object keyed
//     by job name, see jobEntries); `conditions` is a list;
//   - the owner of a condition registered by the fixture is the fixture's
//     owner key (`FIXTURE`) or its component key (`fixture`);
//   - the JSON store writes its temporary file as `data.json.tmp-<pid>` and
//     renames it over data.json through the injected fs adapter.
// Test data only: no record holds PHI.

import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CURRENT_SCHEMA_VERSION } from '../../../server/repo/migrations/index.js';

import { sendRequest } from '../../helpers/server/api-client.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { resetBuilderIds, TEST_STORE_EPOCH, TEST_USER } from '../../helpers/server/record-builders.js';
import { listBackups, readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const TICK = 'fixture.tick';
const MANUAL = Object.freeze({ kind: 'manual' });
const STORE_KEYS = [
  'kind',
  'schemaVersion',
  'storeEpoch',
  'storeRev',
  'sizeBytes',
  'origin',
  'lastCommitAtIso',
  'lastWriteDurationMs',
  'lastWriteError',
  'lastBackupAtIso',
  'backupCount',
  'validation',
  'integrityViolations',
  'migrations',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, { timeoutMs = 3000, label = 'the condition' } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > until) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}.`);
    await sleep(5);
  }
}

/** GET /api/health with no session, no expected-user header and no Origin. */
async function publicHealth(server) {
  const res = await sendRequest(server.url, 'GET', '/api/health');
  return res;
}

async function publicStatus(server) {
  return (await publicHealth(server)).body.status;
}

function panelOf(res) {
  const body = res.body;
  if (body && typeof body === 'object' && 'server' in body) return body;
  return body?.data;
}

async function adminPanel(server) {
  const res = await server.api.get('/api/admin/health');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const panel = panelOf(res);
  expect(panel && typeof panel === 'object').toBe(true);
  return panel;
}

function jobEntries(jobs) {
  if (Array.isArray(jobs)) return jobs;
  return Object.entries(jobs ?? {}).map(([name, entry]) => ({ name, ...entry }));
}

async function restart(server, opts = {}) {
  const document = await readStoreFile(server.dataPath);
  await server.close();
  return startTestServer({ ...opts, store: document });
}

/** Holds the writer queue until release() is called. */
async function holdWriter(server) {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  let started = false;
  const done = server.repo.transact(
    async () => {
      started = true;
      await gate;
    },
    { actor: { system: true, jobName: 'test.hold' }, source: 'system', requestId: null },
  );
  await waitUntil(() => started, { label: 'the writer' });
  return {
    async release() {
      open();
      await done;
    },
  };
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('GET /api/health', () => {
  // @spec DATA-ROUTE-004, DATA-HEALTH-001, DATA-HEALTH-012
  it('answers without a session with only { status, appVersion, reason }, status ok for a healthy store', async () => {
    const server = await startTestServer();
    const res = await publicHealth(server);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['appVersion', 'reason', 'status']);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.appVersion).toBe('string');
    expect(res.body.appVersion.length).toBeGreaterThan(0);
  });

  // @spec DATA-ROUTE-004
  it('answers the same for a signed-in caller and for a caller without the expected-user header', async () => {
    const server = await startTestServer();
    const signedIn = await server.api.get('/api/health');
    const noExpected = await sendRequest(server.url, 'GET', '/api/health', { headers: { 'X-Test-User': ADMIN.id } });
    expect(signedIn.status).toBe(200);
    expect(noExpected.status).toBe(200);
    expect(signedIn.body).toEqual((await publicHealth(server)).body);
    expect(noExpected.body.status).toBe('ok');
  });

  // @spec DATA-HEALTH-011, DATA-HEALTH-001, DATA-ROUTE-004
  it('reports unavailable with the reason in unavailable mode (missing store), while other endpoints answer 503', async () => {
    const server = await startTestServer({ store: 'missing' });
    const res = await publicHealth(server);
    expect(Object.keys(res.body).sort()).toEqual(['appVersion', 'reason', 'status']);
    expect(res.body.status).toBe('unavailable');
    expect(res.body.reason).toContain('No data store at');
    expect(res.body.reason).toContain('npm run seed');

    const other = await server.api.get('/api/admin/health');
    expectErrorEnvelope(other, { status: 503, code: 'STORE_UNAVAILABLE' });
  });

  // @spec DATA-HEALTH-011
  it('reports unavailable for a store file that does not parse', async () => {
    const server = await startTestServer({ store: 'corrupt' });
    const res = await publicHealth(server);
    expect(res.body.status).toBe('unavailable');
    expect(typeof res.body.reason).toBe('string');
    expect(res.body.reason.length).toBeGreaterThan(0);
  });

  // @spec DATA-HEALTH-007
  it('reports degraded while a job has three consecutive failures, and ok again after it succeeds', async () => {
    const server = await startTestServer();
    server.fixture.job.setMode('throw');
    await server.runner.run(TICK, MANUAL);
    await server.runner.run(TICK, MANUAL);
    expect(await publicStatus(server)).toBe('ok');
    await server.runner.run(TICK, MANUAL);
    expect(await publicStatus(server)).toBe('degraded');

    server.fixture.job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    expect(await publicStatus(server)).toBe('ok');
  });

  // @spec DATA-HEALTH-008
  it('reports degraded while the last store write failed, and ok after the next write succeeds', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: (path) => /data\.json\.tmp-/.test(String(path)) });

    const failed = await server.api.create('widgets', { code: 'WRF1', name: 'Write fails' });
    expectErrorEnvelope(failed, { status: 503, code: 'STORE_WRITE_FAILED' });
    expect(await publicStatus(server)).toBe('degraded');
    expect((await adminPanel(server)).store.lastWriteError).toBeTruthy();

    const ok = await server.api.create('widgets', { code: 'WRF2', name: 'Write succeeds' });
    expect(ok.status).toBe(201);
    expect(await publicStatus(server)).toBe('ok');
    expect((await adminPanel(server)).store.lastWriteError ?? null).toBeNull();
  });

  // @spec DATA-HEALTH-009
  it('reports degraded while store validation has warnings', async () => {
    const server = await startTestServer({ siblingFiles: { 'fixture.json': { ok: false } } });
    expect(await publicStatus(server)).toBe('degraded');
    const panel = await adminPanel(server);
    expect(panel.store.validation.warnings.length).toBeGreaterThanOrEqual(1);
  });

  // @spec DATA-HEALTH-010
  it('reports degraded after an INTEGRITY_VIOLATION until the server restarts', async () => {
    let server = await startTestServer();
    const created = await server.api.create('widgets', { code: 'INT1', name: 'Widget' });
    expect(created.status).toBe(201);
    const broken = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 1, defect: 'schema' });
    expectErrorEnvelope(broken, { status: 500, code: 'INTEGRITY_VIOLATION' });
    expect(await publicStatus(server)).toBe('degraded');

    const later = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 1, name: 'Renamed' });
    expect(later.status).toBe(200);
    expect(await publicStatus(server)).toBe('degraded');

    server = await restart(server);
    expect(await publicStatus(server)).toBe('ok');
  });
});

describe('GET /api/admin/health', () => {
  // @spec DATA-HEALTH-002
  it('returns the server section: appVersion, nodeVersion, startedAtIso, uptimeSec, pid and host', async () => {
    const server = await startTestServer();
    server.clock.advance(120_000);
    const panel = await adminPanel(server);
    expect(panel.server).toMatchObject({
      appVersion: (await publicHealth(server)).body.appVersion,
      nodeVersion: process.version,
      startedAtIso: START_ISO,
      uptimeSec: 120,
      pid: process.pid,
      host: '127.0.0.1',
    });
  });

  // @spec DATA-HEALTH-003
  it('returns the store section with every listed field', async () => {
    const server = await startTestServer();
    server.clock.advance(60_000);
    const created = await server.api.create('widgets', { code: 'STO1', name: 'Store section' });
    expect(created.status).toBe(201);

    const { store } = await adminPanel(server);
    for (const key of STORE_KEYS) expect(store, `store.${key}`).toHaveProperty(key);
    const backups = await listBackups(server.dir);
    expect(store).toMatchObject({
      kind: 'json',
      schemaVersion: CURRENT_SCHEMA_VERSION,
      storeEpoch: TEST_STORE_EPOCH,
      storeRev: 1,
      sizeBytes: (await stat(server.dataPath)).size,
      lastCommitAtIso: '2026-10-05T14:01:00.000Z',
      lastWriteError: null,
      lastBackupAtIso: START_ISO,
      backupCount: backups.length,
      validation: { status: 'ok', warnings: [] },
      integrityViolations: [],
    });
    expect(store.origin ?? null).toEqual((await server.repo.storeOrigin()) ?? null);
    expect(typeof store.lastWriteDurationMs).toBe('number');
    expect(store.lastWriteDurationMs).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(store.migrations)).toBe(true);
  });

  // @spec DATA-HEALTH-004
  it('returns the jobs section with name, lastOutcome, lastFinishedAtIso, failures and ranSinceStartup per job', async () => {
    const server = await startTestServer();
    server.fixture.job.setMode('throw');
    server.clock.advance(5_000);
    await server.runner.run(TICK, MANUAL);

    const jobs = jobEntries((await adminPanel(server)).jobs);
    expect(jobs.map((j) => j.name)).toEqual(expect.arrayContaining([TICK, 'store.backup', 'idempotency.prune']));
    for (const job of jobs) {
      for (const field of ['name', 'lastOutcome', 'lastFinishedAtIso', 'failures', 'ranSinceStartup']) {
        expect(job, `${job.name}.${field}`).toHaveProperty(field);
      }
    }
    expect(jobs.find((j) => j.name === TICK)).toMatchObject({
      lastOutcome: 'failed',
      lastFinishedAtIso: '2026-10-05T14:00:05.000Z',
      failures: 1,
      ranSinceStartup: true,
    });
    expect(jobs.find((j) => j.name === 'idempotency.prune').ranSinceStartup).toBe(false);
  });

  // @spec DATA-HEALTH-005
  it('returns the live section: sseConnections, changeLogSize and oldestBufferedRev', async () => {
    const server = await startTestServer();
    let live = (await adminPanel(server)).live;
    expect(live.sseConnections).toBe(0);
    expect(live.changeLogSize).toBe(0);
    expect(live).toHaveProperty('oldestBufferedRev');

    const created = await server.api.create('widgets', { code: 'LIV1', name: 'Live section' });
    expect(created.status).toBe(201);
    const stream = await server.events(ADMIN.id);
    try {
      expect(stream.response.status).toBe(200);
      live = await waitUntil(async () => {
        const current = (await adminPanel(server)).live;
        return current.sseConnections === 1 ? current : null;
      }, { label: 'one SSE connection' });
      expect(live.changeLogSize).toBe(1);
      expect(live.oldestBufferedRev).toBe(1);
    } finally {
      stream.close();
    }
    await waitUntil(async () => (await adminPanel(server)).live.sseConnections === 0, { label: 'the closed SSE connection' });
  });

  // @spec DATA-HEALTH-006
  it('returns the requests section: last5xxAtIso, count5xxLastHour, conflictsLastHour, storeBusyLastHour, idempotentReplaysLastHour', async () => {
    const server = await startTestServer();
    expect((await adminPanel(server)).requests).toEqual({
      last5xxAtIso: null,
      count5xxLastHour: 0,
      conflictsLastHour: 0,
      storeBusyLastHour: 0,
      idempotentReplaysLastHour: 0,
    });

    const created = await server.api.create('widgets', { code: 'REQ1', name: 'Requests section' });
    expect(created.status).toBe(201);

    // One conflict.
    const stale = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 5, name: 'Stale' });
    expectErrorEnvelope(stale, { status: 409, code: 'STALE_VERSION' });

    // One idempotent replay.
    const key = randomUUID();
    const original = await server.api.create('widgets', { code: 'REQ2', name: 'Replayed' }, { idempotencyKey: key });
    expect(original.status).toBe(201);
    const replay = await server.api.create('widgets', { code: 'REQ2', name: 'Replayed' }, { idempotencyKey: key });
    expect(replay.body.meta.idempotentReplay).toBe(true);

    // One STORE_BUSY, which is also the one 5xx.
    server.clock.set('2026-10-05T14:30:00.000Z');
    const hold = await holdWriter(server);
    try {
      const busy = await server.api.create('widgets', { code: 'REQ3', name: 'Busy' });
      expectErrorEnvelope(busy, { status: 503, code: 'STORE_BUSY' });
    } finally {
      await hold.release();
    }

    expect((await adminPanel(server)).requests).toEqual({
      last5xxAtIso: '2026-10-05T14:30:00.000Z',
      count5xxLastHour: 1,
      conflictsLastHour: 1,
      storeBusyLastHour: 1,
      idempotentReplaysLastHour: 1,
    });

    // An hour later the counters are empty; the last 5xx time stays.
    server.clock.advance(61 * 60_000);
    expect((await adminPanel(server)).requests).toEqual({
      last5xxAtIso: '2026-10-05T14:30:00.000Z',
      count5xxLastHour: 0,
      conflictsLastHour: 0,
      storeBusyLastHour: 0,
      idempotentReplaysLastHour: 0,
    });
  });

  // @spec DATA-HEALTH-013
  it('returns jobWarnings and keeps the status ok while jobs only warn', async () => {
    const server = await startTestServer();
    server.fixture.job.setMode('warn');
    await server.runner.run(TICK, MANUAL);
    expect((await adminPanel(server)).jobWarnings).toEqual([
      { jobName: TICK, code: 'FIXTURE_JOB_WARNING', message: 'The fixture job raised a warning.', atIso: START_ISO },
    ]);
    expect(await publicStatus(server)).toBe('ok');
  });

  // @spec DATA-HEALTH-014
  it('includes a component section under its name and never lets it change the status', async () => {
    const server = await startTestServer();
    expect((await adminPanel(server)).fixture).toEqual({ ok: true, note: 'fixture section' });

    server.fixture.health.setSection({ degraded: true, failing: 4 });
    expect((await adminPanel(server)).fixture).toEqual({ degraded: true, failing: 4 });
    expect(await publicStatus(server)).toBe('ok');
  });

  // @spec DATA-HEALTH-015
  it('lists component conditions with name, owner, degraded, message and details, and reports degraded while one is degraded', async () => {
    const server = await startTestServer();
    let entry = (await adminPanel(server)).conditions.find((c) => c.name === 'fixture.condition');
    expect(entry).toMatchObject({ name: 'fixture.condition', degraded: false, message: null, details: {} });
    expect(['FIXTURE', 'fixture']).toContain(entry.owner);

    server.fixture.health.setCondition({
      degraded: true,
      message: 'The fixture sessions file was reset at startup.',
      details: { droppedRecords: 2 },
    });
    entry = (await adminPanel(server)).conditions.find((c) => c.name === 'fixture.condition');
    expect(entry).toMatchObject({
      name: 'fixture.condition',
      degraded: true,
      message: 'The fixture sessions file was reset at startup.',
      details: { droppedRecords: 2 },
    });
    expect(await publicStatus(server)).toBe('degraded');

    server.fixture.health.setCondition({ degraded: false, message: null, details: {} });
    expect(await publicStatus(server)).toBe('ok');
  });

  // @spec DATA-HEALTH-016
  it('lists integrity violations a component records under store.integrityViolations and reports degraded', async () => {
    const server = await startTestServer();
    server.clock.advance(30_000);
    const violation = { owner: 'SLA', code: 'ATTEMPT_OPEN_ON_CLOSED', entityType: 'evaluation', entityId: 'EV-1002', source: 'job' };
    server.health.recordIntegrityViolation({ ...violation });

    expect((await adminPanel(server)).store.integrityViolations).toEqual([{ ...violation, atIso: '2026-10-05T14:00:30.000Z' }]);
    expect(await publicStatus(server)).toBe('degraded');
  });

  // @spec DATA-HEALTH-017
  it('lists a condition with the registering component key in upper case as its owner', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    const gauge = {
      key: 'gauge',
      register(platform) {
        platform.healthCondition('gauge.pressure', () => ({ degraded: false, message: null, details: {} }));
      },
    };
    const server = await startTestServer({ iam, notify, fixture, components: [dataComponent, iam.component, notify.component, fixture, gauge] });

    const conditions = (await adminPanel(server)).conditions;
    expect(conditions.find((c) => c.name === 'gauge.pressure')).toMatchObject({ name: 'gauge.pressure', owner: 'GAUGE', degraded: false });
    expect(conditions.find((c) => c.name === 'fixture.condition').owner).toBe('FIXTURE');
  });
});

describe('GET /api/admin/health body', () => {
  // @spec DATA-ROUTE-007
  it('answers with the panel object itself as the body, not wrapped in data', async () => {
    const server = await startTestServer();
    const res = await server.api.get('/api/admin/health');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).not.toHaveProperty('data');
    expect(res.body).toHaveProperty('server');
    expect(res.body).toHaveProperty('store');
    expect(Object.keys(res.body).sort()).toEqual(Object.keys(server.health.adminView()).sort());
  });
});
