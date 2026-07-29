// @vitest-environment node
//
// API tests for the job routes (sub-slice 2a, data-platform design:
// Background Job Runner "Control"; Module Map `server/routes/jobs.js`):
// `GET /api/jobs` and `POST /api/jobs/:jobName/actions/run`, against the
// in-process server assembled from the `data` component, the fixture
// component (job `fixture.tick`), a stub IAM and a stub NOTIF.
//
// The caller is the stub IAM's `admin` user (the API client's default user).
// Role enforcement on these routes (DATA-ROUTE-003) is real IAM behavior and
// is tested in sub-slice 2b.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - POST /api/jobs/:jobName/actions/run follows the action endpoint style:
//     a JSON body `{}` with an Idempotency-Key header, answered with 200;
//   - the `job.run_requested` audit event names the job somewhere in the
//     event (entityId or details), with entityType `job` and programCode null
//     (DATA-AUDIT-009: jobs are not scoped to one program);
//   - GET /api/jobs answers { data: [run records] } sorted by job name
//     (DATA-ROUTE-007, asserted exactly below; jobEntries also reads an
//     object keyed by job name).
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const TICK = 'fixture.tick';
const RUN_PATH = `/api/jobs/${TICK}/actions/run`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jobEntries(data) {
  if (Array.isArray(data)) return data;
  return Object.entries(data ?? {}).map(([name, entry]) => ({ name, ...entry }));
}

async function runRequestedEvents(server) {
  const stored = await readStoreFile(server.dataPath);
  return (stored.auditEvents ?? []).filter((e) => e.action === 'job.run_requested');
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('POST /api/jobs/:jobName/actions/run', () => {
  // @spec DATA-JOB-016, DATA-JOB-035
  it('runs the job immediately with trigger kind manual, with scheduling off', async () => {
    const server = await startTestServer();
    expect(server.fixture.job.runs).toHaveLength(0);

    const res = await server.api.post(RUN_PATH, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const run = await server.fixture.job.waitForRuns(1, 1000);
    expect(run.trigger.kind).toBe('manual');
    const record = await server.runner.status(TICK);
    expect(record).toMatchObject({ name: TICK, runs: 1, ranSinceStartup: true });
  });

  // @spec DATA-JOB-016
  it('runs the job again on each new request', async () => {
    const server = await startTestServer();
    expect((await server.api.post(RUN_PATH, {})).status).toBe(200);
    await server.fixture.job.waitForRuns(1, 1000);
    expect((await server.api.post(RUN_PATH, {})).status).toBe(200);
    await server.fixture.job.waitForRuns(2, 1000);
    expect(server.fixture.job.runs.map((r) => r.trigger.kind)).toEqual(['manual', 'manual']);
  });

  // @spec DATA-JOB-017
  it('writes a job.run_requested audit event attributed to the Administrator', async () => {
    const server = await startTestServer();
    const res = await server.api.post(RUN_PATH, {});
    expect(res.status).toBe(200);

    const events = await runRequestedEvents(server);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'job.run_requested',
      entityType: 'job',
      programCode: null,
      actorUserId: ADMIN.id,
      actorRole: ADMIN.role,
      source: 'user',
      requestId: res.headers['x-request-id'],
      atIso: START_ISO,
    });
    expect(events[0].id).toMatch(/^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(JSON.stringify(events[0])).toContain(TICK);
  });

  // @spec DATA-JOB-017
  it('writes one job.run_requested event per request, also when the run itself commits nothing', async () => {
    const server = await startTestServer();
    server.fixture.job.setMode('ok');
    expect((await server.api.post(RUN_PATH, {})).status).toBe(200);
    server.clock.advance(1_000);
    expect((await server.api.post(RUN_PATH, {})).status).toBe(200);
    const events = await runRequestedEvents(server);
    expect(events.map((e) => e.atIso)).toEqual([START_ISO, '2026-10-05T14:00:01.000Z']);
  });

  // @spec DATA-JOB-030
  it('runs nothing and answers 503 STORE_UNAVAILABLE in unavailable mode', async () => {
    const server = await startTestServer({ store: 'missing', config: { jobsEnabled: true } });
    const res = await server.api.post(RUN_PATH, {});
    expectErrorEnvelope(res, { status: 503, code: 'STORE_UNAVAILABLE' });
    await sleep(200);
    expect(server.fixture.job.runs).toHaveLength(0);
  });
});

describe('GET /api/jobs', () => {
  // @spec DATA-JOB-028, DATA-JOB-032
  it('lists the run record of every registered job', async () => {
    const server = await startTestServer();
    await server.runner.run(TICK, { kind: 'manual' });

    const res = await server.api.get('/api/jobs');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const jobs = jobEntries(res.body.data);
    expect(jobs.map((j) => j.name)).toEqual(expect.arrayContaining([TICK, 'store.backup', 'idempotency.prune']));
    expect(jobs.find((j) => j.name === TICK)).toMatchObject({
      name: TICK,
      lastOutcome: 'ok',
      runs: 1,
      failures: 0,
      skippedOverlaps: 0,
      ranSinceStartup: true,
      warnings: [],
    });
    expect(jobs.find((j) => j.name === 'store.backup').ranSinceStartup).toBe(false);
  });

  // @spec DATA-ROUTE-007
  it('answers { data: [run records] } as an array sorted by job name', async () => {
    const server = await startTestServer();
    const res = await server.api.get('/api/jobs');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Object.keys(res.body)).toEqual(['data']);
    expect(Array.isArray(res.body.data)).toBe(true);
    const names = res.body.data.map((j) => j.name);
    expect(names).toEqual([...names].sort());
    expect(names).toEqual(expect.arrayContaining([TICK, 'idempotency.prune', 'store.backup']));
  });
});

describe('POST /api/jobs/:jobName/actions/run: request, response and replay', () => {
  // @spec DATA-ROUTE-006
  it('writes job.run_requested naming the job in entityId and details.jobName and answers 200 with data: { jobName }', async () => {
    const server = await startTestServer();
    const res = await server.api.post(RUN_PATH, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ jobName: TICK });

    const events = await runRequestedEvents(server);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'job', entityId: TICK, programCode: null });
    expect(events[0].details.jobName).toBe(TICK);
    const run = await server.fixture.job.waitForRuns(1, 1000);
    expect(run.trigger).toEqual({ kind: 'manual' });
  });

  // @spec DATA-ROUTE-006
  it('answers before the run finishes', async () => {
    const server = await startTestServer();
    server.fixture.job.slowMs = null;
    server.fixture.job.setMode('slow');
    try {
      const timeout = sleep(3000).then(() => 'timed out');
      const outcome = await Promise.race([server.api.post(RUN_PATH, {}), timeout]);
      expect(outcome).not.toBe('timed out');
      expect(outcome.status, JSON.stringify(outcome.body)).toBe(200);
      const run = await server.fixture.job.waitForRuns(1, 1000);
      expect(run.finished).toBe(false);
    } finally {
      server.fixture.job.release();
    }
  });

  // @spec DATA-ROUTE-006
  it('starts no run when the request is replayed with the same Idempotency-Key', async () => {
    const server = await startTestServer();
    const first = await server.api.post(RUN_PATH, {});
    expect(first.status).toBe(200);
    await server.fixture.job.waitForRuns(1, 1000);

    const replay = await server.api.post(RUN_PATH, {}, { idempotencyKey: first.idempotencyKey });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.data).toEqual({ jobName: TICK });
    await sleep(200);
    expect(server.fixture.job.runs).toHaveLength(1);
    expect(await runRequestedEvents(server)).toHaveLength(1);
  });

  // @spec DATA-ROUTE-006
  it('answers 404 NOT_FOUND for an unknown job name and writes nothing', async () => {
    const server = await startTestServer();
    const res = await server.api.post('/api/jobs/no.such.job/actions/run', {});
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect(await runRequestedEvents(server)).toEqual([]);
    expect(server.fixture.job.runs).toHaveLength(0);
  });
});
