// @vitest-environment node
//
// Background job runner tests (sub-slice 2a, data-platform design: Background
// Job Runner; Module Map `server/jobs/runner.js`; Test seams "Jobs").
//
// The runner is exercised inside the in-process server (startTestServer), so
// it is wired to the real repository, writer queue, health and the stub NOTIF
// exactly as createServer wires it. The fixture component registers the job
// `fixture.tick` (owner FIXTURE, triggers ['widgets']); its behavior per run is
// set through `server.fixture.job` (modes, one-shot modes, custom functions,
// slow runs released by the test). With `config.jobsEnabled: false` nothing is
// scheduled and tests call `server.runner.run(name, trigger)`; tests that need
// scheduling start the server with `config.jobsEnabled: true`.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - runner.run(name, trigger) takes the trigger object `{ kind }` (here
//     `{ kind: "manual" }`) and resolves after the run, or after the overlap
//     guard skipped it; runner.status(name) may be sync or async and is
//     awaited.
//   - runner.register({ name, owner, everyMs, run }) may be called on the
//     started server's runner to add a job without triggers.
//   - interval scheduling uses real timers (everyMs is real milliseconds);
//     the fixture job's everyMs is set short through fixtureOptions.jobEveryMs.
//   - health.status() returns the state key or an object holding it in
//     `status`; health.adminView() may be async.
//   - the stub NOTIF records every notif.notify(tx, requests) call with the
//     transaction's source; the runner's own requests reach it through the
//     repository's notify hook. A `system_job_failing` request is matched by
//     its `type` and by naming the job somewhere in the request.
//   - logger lines may be strings or objects; a line "carries" a value when
//     its JSON text contains it.
// Covered in tests/api/platform/platform-rules.test.js: the `seed` source of
// DATA-JOB-007, the pre-action half of DATA-JOB-015 and the `pre_action`
// trigger kind of DATA-JOB-035. Not covered here: NOTIF's own per-day
// deduplication of `system_job_failing` (NOTIF, 2g); the runner's per-job,
// per-day key for it is.
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../server/config.js';
import { createRunner } from '../../../server/jobs/runner.js';

import { createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { ulidTimeOf } from '../../helpers/server/seeded-random.js';
import { readStoreFile, readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { DESIGN_TIMINGS, START_ISO, START_MS, TEST_TIMINGS } from '../../helpers/server/timings.js';

const TICK = 'fixture.tick';
const MANUAL = Object.freeze({ kind: 'manual' });
const ADMIN = TEST_USER.admin;
const RUN_RECORD_FIELDS = [
  'name',
  'lastStartedAtIso',
  'lastFinishedAtIso',
  'lastOutcome',
  'lastError',
  'runs',
  'failures',
  'skippedOverlaps',
  'ranSinceStartup',
  'warnings',
];

// ---------------------------------------------------------------------------
// Local helpers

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

function isoOf(now) {
  if (now instanceof Date) return now.toISOString();
  return new Date(now).toISOString();
}

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

async function statusOf(server, name = TICK) {
  return server.runner.status(name);
}

async function healthStatus(server) {
  const status = await server.health.status();
  return typeof status === 'string' ? status : status?.status;
}

async function adminView(server) {
  return server.health.adminView();
}

async function listOf(server, collection) {
  return toArray(await server.repo.list(collection, {}));
}

/** Starts a server; `jobs: true` turns scheduling on. */
function startJobServer({ jobs = false, config = {}, ...rest } = {}) {
  return startTestServer({ ...rest, config: { jobsEnabled: jobs, ...config } });
}

/** Waits until the startup catch-up run of fixture.tick has finished. */
async function waitForStartupRun(server) {
  await waitUntil(async () => (await statusOf(server))?.ranSinceStartup === true, { label: 'the startup run of fixture.tick' });
}

/** Restarts on the same store content: a new process state over the committed document. */
async function restart(server, opts = {}) {
  const document = await readStoreFile(server.dataPath);
  await server.close();
  return startJobServer({ ...opts, store: document });
}

/** Holds the writer queue with a transaction until release() is called. */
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

function insertGadget(name) {
  return async (tx) => {
    const id = await tx.allocateId('GAD');
    await tx.insert('gadgets', { id, name, widgetId: null });
    await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
    return id;
  };
}

function rechecksFor(notify, jobName) {
  return notify
    .requests()
    .filter((r) => r.kind === 'recheck' && r.entity?.entityType === 'system' && r.entity?.entityId === jobName);
}

/** notify calls that carry a system_job_failing request for jobName. */
function jobFailingCalls(notify, jobName) {
  return notify.calls.filter((call) =>
    call.requests.some((r) => r.type === 'system_job_failing' && JSON.stringify(r).includes(jobName)),
  );
}

function logsCarry(server, ...values) {
  return server.logs.some((line) => {
    const text = typeof line === 'string' ? line : JSON.stringify(line);
    return values.every((v) => text.includes(v));
  });
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('in-process scheduling', () => {
  // @spec DATA-JOB-001, DATA-JOB-035
  it('runs scheduled jobs in the server process with no browser connected, once per schedule and not once per open tab', async () => {
    const starts = [];
    const server = await startJobServer({ jobs: true, fixtureOptions: { jobEveryMs: 100 } });
    server.fixture.job.setMode(async () => {
      starts.push(Date.now());
    });

    // No HTTP client or event stream is open: the runner still runs the job.
    await server.fixture.job.waitForRuns(3, 3000);
    const kinds = server.fixture.job.runs.map((r) => r.trigger?.kind);
    expect(kinds[0]).toBe('startup');
    expect(kinds.slice(1, 3)).toEqual(['schedule', 'schedule']);

    // Three open tabs (event streams) do not multiply the runs.
    const tabs = await Promise.all([server.events(ADMIN.id), server.events(ADMIN.id), server.events(ADMIN.id)]);
    try {
      const windowStart = Date.now();
      await sleep(800);
      const inWindow = starts.filter((t) => t >= windowStart).length;
      expect(inWindow).toBeGreaterThanOrEqual(3);
      expect(inWindow).toBeLessThanOrEqual(Math.ceil(800 / 100) + 2);
    } finally {
      for (const tab of tabs) tab.close();
    }
  });

  // @spec DATA-JOB-004, DATA-JOB-035
  it('runs every registered job once when startup leaves the store available (catch-up), with trigger kind startup', async () => {
    const server = await startJobServer({ jobs: true });
    await server.fixture.job.waitForRuns(1);
    expect(server.fixture.job.runs[0].trigger.kind).toBe('startup');
    expect(server.fixture.job.runs[0].trigger.changes).toBeUndefined();

    for (const name of [TICK, 'store.backup', 'idempotency.prune']) {
      const record = await waitUntil(async () => {
        const r = await statusOf(server, name);
        return r?.ranSinceStartup === true ? r : null;
      }, { label: `the catch-up run of ${name}` });
      expect(record.runs).toBe(1);
    }
    await sleep(150);
    expect(server.fixture.job.runs).toHaveLength(1);
  });

  // @spec DATA-JOB-015
  it('maps GL_JOBS=off to jobsEnabled false and leaves scheduling on otherwise', () => {
    expect(loadConfig({ GL_DATA_PATH: 'groundline-test-store/data.json', GL_JOBS: 'off' }).jobsEnabled).toBe(false);
    expect(loadConfig({ GL_DATA_PATH: 'groundline-test-store/data.json' }).jobsEnabled).toBe(true);
  });

  // @spec DATA-JOB-015
  it('schedules nothing with GL_JOBS=off: no startup run, no interval run and no commit-triggered run, while runner.run still works', async () => {
    const server = await startJobServer({ jobs: false, fixtureOptions: { jobEveryMs: 50 } });
    await sleep(300);
    expect(server.fixture.job.runs).toHaveLength(0);

    const created = await server.api.create('widgets', { code: 'OFF1', name: 'Jobs off widget' });
    expect(created.status).toBe(201);
    await sleep(300);
    expect(server.fixture.job.runs).toHaveLength(0);
    expect((await statusOf(server))?.runs ?? 0).toBe(0);

    await server.runner.run(TICK, MANUAL);
    expect(server.fixture.job.runs).toHaveLength(1);
    expect(server.fixture.job.runs[0].trigger.kind).toBe('manual');
  });
});

describe('runner.run and the job context', () => {
  // @spec DATA-SEAM-009, DATA-JOB-035
  it('runs one registered job at once with the given trigger and resolves to its run record', async () => {
    const server = await startJobServer();
    const result = await server.runner.run(TICK, MANUAL);

    expect(server.fixture.job.runs).toHaveLength(1);
    expect(server.fixture.job.runs[0].finished).toBe(true);
    expect(server.fixture.job.runs[0].trigger.kind).toBe('manual');
    expect(server.fixture.job.runs[0].trigger.changes).toBeUndefined();
    expect(result).toMatchObject({ name: TICK, runs: 1, lastOutcome: 'ok', ranSinceStartup: true });
    expect(result).toEqual(await statusOf(server));
  });

  // @spec DATA-JOB-002, DATA-JOB-013
  it('calls run(ctx) with now, repo, transact, domain, notify, warn, log, runId and trigger', async () => {
    const server = await startJobServer();
    let seen = null;
    server.fixture.job.setMode(async (ctx) => {
      seen = ctx;
    });
    await server.runner.run(TICK, MANUAL);

    expect(seen).not.toBeNull();
    for (const key of ['now', 'repo', 'transact', 'domain', 'notify', 'warn', 'log', 'runId', 'trigger']) {
      expect(seen, `ctx.${key}`).toHaveProperty(key);
    }
    expect(isoOf(seen.now)).toBe(START_ISO);
    expect(typeof seen.repo.get).toBe('function');
    expect(typeof seen.repo.list).toBe('function');
    expect(typeof seen.transact).toBe('function');
    expect(seen.domain).toBeDefined();
    expect(typeof seen.notify).toBe('function');
    expect(typeof seen.warn).toBe('function');
    expect(typeof seen.log).toBe('function');
    expect(typeof seen.runId).toBe('string');
    expect(seen.runId.length).toBeGreaterThan(0);
    expect(seen.trigger.kind).toBe('manual');
  });

  // @spec DATA-SEAM-017
  it('takes each runId from newRunId when createRunner is given one, and a random UUID otherwise', async () => {
    const server = await startJobServer();
    const seen = [];
    const probe = { name: 'test.runIds', owner: 'FIXTURE', everyMs: 60_000, run: async (ctx) => seen.push(ctx.runId) };
    const given = ['run-from-seam-1', 'run-from-seam-2'];
    const seeded = createRunner({ repo: server.repo, clock: server.clock, enabled: false, newRunId: () => given.shift() });
    seeded.register(probe);
    await seeded.run(probe.name, MANUAL);
    await seeded.run(probe.name, MANUAL);
    expect(seen).toEqual(['run-from-seam-1', 'run-from-seam-2']);

    const plain = createRunner({ repo: server.repo, clock: server.clock, enabled: false });
    plain.register(probe);
    await plain.run(probe.name, MANUAL);
    await plain.run(probe.name, MANUAL);
    const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(seen.slice(2).every((id) => UUID_V4.test(id))).toBe(true);
    expect(seen[2]).not.toBe(seen[3]);
  });

  // @spec DATA-JOB-002
  it('accepts a registration of the form { name, owner, everyMs, run } with no triggers and gives each run its own runId', async () => {
    const server = await startJobServer();
    const contexts = [];
    server.runner.register({ name: 'test.noTriggers', owner: 'FIXTURE', everyMs: 60_000, run: async (ctx) => contexts.push(ctx) });

    await server.runner.run('test.noTriggers', MANUAL);
    await server.runner.run('test.noTriggers', MANUAL);

    expect(contexts).toHaveLength(2);
    expect(contexts[0].trigger.kind).toBe('manual');
    expect(contexts[0].runId).not.toBe(contexts[1].runId);
    expect(await statusOf(server, 'test.noTriggers')).toMatchObject({ name: 'test.noTriggers', runs: 2, lastOutcome: 'ok' });
  });

  // @spec DATA-JOB-003, DATA-SEAM-009, DATA-JOB-028
  it('skips a run requested while the job is running and counts it in skippedOverlaps without counting a run', async () => {
    const server = await startJobServer();
    const job = server.fixture.job;
    job.slowMs = null;
    job.setMode('slow');
    const first = server.runner.run(TICK, MANUAL);
    try {
      await job.waitForRuns(1);
      await server.runner.run(TICK, MANUAL);
      await server.runner.run(TICK, MANUAL);
      expect(job.runs).toHaveLength(1);
      const during = await statusOf(server);
      expect(during.skippedOverlaps).toBe(2);
    } finally {
      job.release();
    }
    await first;
    const after = await statusOf(server);
    expect(after.runs).toBe(1);
    expect(after.skippedOverlaps).toBe(2);
    expect(after.lastOutcome).toBe('ok');
  });

  // @spec DATA-JOB-003
  it('skips scheduled ticks that arrive while the job is still running', async () => {
    const server = await startJobServer({ jobs: true, fixtureOptions: { jobEveryMs: 50 } });
    const job = server.fixture.job;
    await waitForStartupRun(server);
    job.slowMs = null;
    job.once('slow');
    try {
      await waitUntil(() => job.runs.some((r) => r.mode === 'slow'), { label: 'the slow run' });
      const runsAtSlowStart = job.runs.length;
      const skippedAtSlowStart = (await statusOf(server)).skippedOverlaps;
      await sleep(400);
      expect(job.runs).toHaveLength(runsAtSlowStart);
      expect((await statusOf(server)).skippedOverlaps - skippedAtSlowStart).toBeGreaterThanOrEqual(2);
    } finally {
      job.release();
    }
  });
});

describe('commit triggers', () => {
  // @spec DATA-JOB-005, DATA-JOB-035
  it('runs the job once after a 2 s debounce for commits touching a trigger collection, listing the refs of every gathered commit', async () => {
    const starts = [];
    const server = await startJobServer({ jobs: true, timings: DESIGN_TIMINGS });
    const job = server.fixture.job;
    await waitForStartupRun(server);
    job.setMode(async () => {
      starts.push(Date.now());
    });

    const t0 = Date.now();
    const a = await server.api.create('widgets', { code: 'TRG1', name: 'Trigger one' });
    await sleep(300);
    const b = await server.api.create('widgets', { code: 'TRG2', name: 'Trigger two' });
    expect([a.status, b.status]).toEqual([201, 201]);

    await sleep(Math.max(0, t0 + 1500 - Date.now()));
    expect(job.runs).toHaveLength(1);

    await job.waitForRuns(2, 5000);
    expect(starts[0] - t0).toBeGreaterThanOrEqual(1900);
    const run = job.runs[1];
    expect(run.trigger.kind).toBe('commit');
    expect(run.trigger.changes).toEqual(
      expect.arrayContaining([
        { collection: 'widgets', id: a.body.data.id, version: 1 },
        { collection: 'widgets', id: b.body.data.id, version: 1 },
      ]),
    );
    expect(run.trigger.changes.every((ref) => ref.collection === 'widgets')).toBe(true);
    await sleep(300);
    expect(job.runs).toHaveLength(2);
  });

  // @spec DATA-JOB-005
  it('does not schedule the job for commits touching only collections outside its triggers', async () => {
    const server = await startJobServer({ jobs: true });
    await waitForStartupRun(server);
    const created = await server.api.create('gadgets', { name: 'Not a trigger' });
    expect(created.status).toBe(201);
    await sleep(TEST_TIMINGS.triggerDebounceMs + 300);
    expect(server.fixture.job.runs).toHaveLength(1);
  });

  // @spec DATA-JOB-006
  it('does not retrigger a job from its own commit to one of its trigger collections', async () => {
    const widget = buildWidget();
    const server = await startJobServer({ jobs: true, store: buildDocument({ widgets: [widget] }) });
    const job = server.fixture.job;
    await waitForStartupRun(server);
    job.setMode('touchWidget');

    await server.runner.run(TICK, MANUAL);
    const touched = await server.repo.get('widgets', widget.id);
    expect(touched.version).toBe(2);
    expect(touched.tags).toContain('tick-2');

    await sleep(TEST_TIMINGS.triggerDebounceMs + 400);
    expect(job.runs).toHaveLength(2);
    expect(job.runs.map((r) => r.trigger.kind)).toEqual(['startup', 'manual']);
  });

  // @spec DATA-JOB-036, DATA-JOB-035
  it('keeps a commit trigger that arrives during a run and runs the job once more afterwards with its changes', async () => {
    const server = await startJobServer({ jobs: true });
    const job = server.fixture.job;
    await waitForStartupRun(server);
    job.slowMs = null;
    job.once('slow');
    const running = server.runner.run(TICK, MANUAL);
    let created;
    try {
      await job.waitForRuns(2);
      created = await server.api.create('widgets', { code: 'MID1', name: 'Arrived mid-run' });
      expect(created.status).toBe(201);
      await sleep(TEST_TIMINGS.triggerDebounceMs + 250);
      expect(job.runs).toHaveLength(2);
    } finally {
      job.release();
    }
    await running;
    const rerun = await job.waitForRuns(3);
    expect(rerun.trigger.kind).toBe('commit');
    expect(rerun.trigger.changes).toEqual(expect.arrayContaining([{ collection: 'widgets', id: created.body.data.id, version: 1 }]));
    await sleep(TEST_TIMINGS.triggerDebounceMs + 250);
    expect(job.runs).toHaveLength(3);
  });
});

describe('job writes', () => {
  // @spec DATA-JOB-007
  it('writes through transact with the job actor and source job', async () => {
    const server = await startJobServer();
    server.fixture.job.setMode('change');
    await server.runner.run(TICK, MANUAL);

    const gadgets = await listOf(server, 'gadgets');
    expect(gadgets).toHaveLength(1);
    expect(gadgets[0].createdByUserId).toBeNull();
    expect(gadgets[0].updatedByUserId).toBeNull();

    const stored = await readStoreFile(server.dataPath);
    const event = stored.auditEvents.find((e) => e.action === 'gadget.created' && e.entityId === gadgets[0].id);
    expect(event).toMatchObject({ source: 'job', jobName: TICK, actorUserId: null, actorRole: null, actorNameSnapshot: 'System' });

    server.fixture.job.setMode('notify');
    await server.runner.run(TICK, MANUAL);
    const jobCalls = server.notify.calls.filter((c) => c.requests.some((r) => r.kind === 'recheck' && r.entity?.entityType === 'gadget'));
    expect(jobCalls).toHaveLength(1);
    expect(jobCalls[0].source).toBe('job');
    expect(jobCalls[0].actor).toEqual({ system: true, jobName: TICK });
    expect(jobCalls[0].jobName).toBe(TICK);
  });

  // @spec DATA-JOB-007
  it('queues job transactions in the same writer queue as requests', async () => {
    const server = await startJobServer({ timings: { ...TEST_TIMINGS, writerWaitLimitMs: 5000 } });
    const job = server.fixture.job;
    job.setMode('change');
    const hold = await holdWriter(server);
    let running;
    try {
      running = server.runner.run(TICK, MANUAL);
      await job.waitForRuns(1);
      await sleep(100);
      expect(job.runs[0].finished).toBe(false);
      expect(await listOf(server, 'gadgets')).toHaveLength(0);
    } finally {
      await hold.release();
    }
    await running;
    expect(await listOf(server, 'gadgets')).toHaveLength(1);
    expect((await statusOf(server)).lastOutcome).toBe('changed');
  });

  // @spec DATA-JOB-008, DATA-JOB-028
  it('commits nothing when a run finds nothing to do, including a run that opens a transaction and writes nothing', async () => {
    const server = await startJobServer();
    const revBefore = await server.repo.storeRev();
    const textBefore = await readStoreText(server.dataPath);

    server.fixture.job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    expect((await statusOf(server)).lastOutcome).toBe('ok');

    server.fixture.job.setMode('readAll');
    await server.runner.run(TICK, MANUAL);
    expect(server.fixture.job.reads).toHaveLength(1);
    expect((await statusOf(server)).lastOutcome).toBe('ok');

    expect(await server.repo.storeRev()).toBe(revBefore);
    expect(await readStoreText(server.dataPath)).toBe(textBefore);
  });

  // @spec DATA-JOB-013
  it('takes ctx.now from the server clock at run start while each transaction stamps commit time and IDs from the clock at writer start', async () => {
    const server = await startJobServer();
    const seen = {};
    server.fixture.job.setMode(async (ctx) => {
      seen.now = ctx.now;
      server.clock.advance(300_000);
      await ctx.transact(async (tx) => {
        seen.txNow = tx.now;
        seen.id = await insertGadget('Clock check')(tx);
      });
      seen.nowAfter = ctx.now;
    });
    await server.runner.run(TICK, MANUAL);

    expect(isoOf(seen.now)).toBe(START_ISO);
    expect(isoOf(seen.nowAfter)).toBe(START_ISO);
    expect(isoOf(seen.txNow)).toBe('2026-10-05T14:05:00.000Z');
    const gadget = await server.repo.get('gadgets', seen.id);
    expect(gadget.createdAtIso).toBe('2026-10-05T14:05:00.000Z');
    expect(ulidTimeOf(seen.id)).toBe(START_MS + 300_000);
  });
});

describe('job failures', () => {
  // @spec DATA-JOB-010, DATA-JOB-028
  it('catches a throwing run, logs it with the runId, records it and keeps the server running', async () => {
    const server = await startJobServer();
    server.fixture.job.setMode('throw');
    await expect(server.runner.run(TICK, MANUAL)).resolves.toBeDefined();

    const runId = server.fixture.job.runs[0].runId;
    expect(typeof runId).toBe('string');
    expect(logsCarry(server, runId)).toBe(true);
    expect(logsCarry(server, runId, 'The fixture job failed on purpose.')).toBe(true);

    const record = await statusOf(server);
    expect(record.lastOutcome).toBe('failed');
    expect(record.lastError).toBeTruthy();
    expect(JSON.stringify(record.lastError)).toContain('The fixture job failed on purpose.');
    expect(record.failures).toBe(1);
    expect(record.runs).toBe(1);

    const health = await server.api.get('/api/health');
    expect(health.status).toBe(200);
    server.fixture.job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    expect((await statusOf(server)).lastOutcome).toBe('ok');
  });

  // @spec DATA-JOB-011
  it('marks health degraded on the third consecutive failure of a job, and not before', async () => {
    const server = await startJobServer();
    server.fixture.job.setMode('throw');
    await server.runner.run(TICK, MANUAL);
    await server.runner.run(TICK, MANUAL);
    expect(await healthStatus(server)).toBe('ok');
    await server.runner.run(TICK, MANUAL);
    expect(await healthStatus(server)).toBe('degraded');
  });

  // @spec DATA-JOB-011
  it('does not count failures separated by a success as consecutive', async () => {
    const server = await startJobServer();
    const job = server.fixture.job;
    job.once('throw', 'throw', 'ok', 'throw', 'throw');
    for (let i = 0; i < 5; i += 1) await server.runner.run(TICK, MANUAL);
    expect(await healthStatus(server)).toBe('ok');
  });

  // @spec DATA-JOB-012
  it('requests system_job_failing after the third consecutive failure, in a transaction of its own with source system', async () => {
    const server = await startJobServer();
    server.fixture.job.setMode('throw');
    await server.runner.run(TICK, MANUAL);
    await server.runner.run(TICK, MANUAL);
    expect(jobFailingCalls(server.notify, TICK)).toHaveLength(0);

    await server.runner.run(TICK, MANUAL);
    const calls = await waitUntil(() => {
      const found = jobFailingCalls(server.notify, TICK);
      return found.length > 0 ? found : null;
    }, { label: 'the system_job_failing request' });
    expect(calls).toHaveLength(1);
    expect(calls[0].source).toBe('system');
    const request = calls[0].requests.find((r) => r.type === 'system_job_failing');
    expect(request.kind).toBe('notify');
    expect(request.programCode ?? null).toBeNull();
    expect(server.notify.calls.filter((c) => c.source === 'job')).toHaveLength(0);
    // Deduplicated per job per day: the runner keys the request on the job and the day.
    expect(request.entity).toEqual({ entityType: 'system', entityId: TICK });
    expect(request.occurrenceRef).toBe(`${TICK}:2026-10-05`);
    expect(request.actorUserId).toBeNull();

    // A success, then three more failures on the same day: the same key.
    server.fixture.job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    server.fixture.job.setMode('throw');
    server.clock.advance(60 * 60 * 1000);
    for (let i = 0; i < 3; i += 1) await server.runner.run(TICK, MANUAL);
    const sameDay = await waitUntil(() => {
      const found = jobFailingCalls(server.notify, TICK);
      return found.length > 1 ? found : null;
    }, { label: 'the second system_job_failing request' });
    expect(sameDay).toHaveLength(2);
    expect(sameDay[1].requests.find((r) => r.type === 'system_job_failing').occurrenceRef).toBe(`${TICK}:2026-10-05`);

    // Three failures on a later day: a different key.
    server.fixture.job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    server.fixture.job.setMode('throw');
    server.clock.advance(24 * 60 * 60 * 1000);
    for (let i = 0; i < 3; i += 1) await server.runner.run(TICK, MANUAL);
    const nextDay = await waitUntil(() => {
      const found = jobFailingCalls(server.notify, TICK);
      return found.length > 2 ? found : null;
    }, { label: 'the next-day system_job_failing request' });
    expect(nextDay[2].requests.find((r) => r.type === 'system_job_failing').occurrenceRef).toBe(`${TICK}:2026-10-06`);
  });

  // @spec DATA-JOB-012
  it('requests system_job_failing again after the next failure when the first request could not be written', async () => {
    const notify = createStubNotify();
    const server = await startJobServer({ notify });
    server.fixture.job.setMode('throw');
    await server.runner.run(TICK, MANUAL);
    await server.runner.run(TICK, MANUAL);

    notify.failNext(1);
    await server.runner.run(TICK, MANUAL);
    await sleep(100);
    expect(jobFailingCalls(notify, TICK)).toHaveLength(0);
    expect((await statusOf(server)).lastOutcome).toBe('failed');

    await server.runner.run(TICK, MANUAL);
    const calls = await waitUntil(() => {
      const found = jobFailingCalls(notify, TICK);
      return found.length > 0 ? found : null;
    }, { label: 'the repeated system_job_failing request' });
    expect(calls).toHaveLength(1);
    expect(calls[0].source).toBe('system');
  });

  // @spec DATA-JOB-031
  it('records a job transaction that fails commit validation in the run record and in store.integrityViolations', async () => {
    const server = await startJobServer();
    const textBefore = await readStoreText(server.dataPath);
    server.fixture.job.setMode(async (ctx) => {
      await ctx.transact(async (tx) => {
        await tx.insert('gadgets', { id: 'GAD-not-a-ulid', name: 'Bad ID', widgetId: null });
      });
    });
    await server.runner.run(TICK, MANUAL);

    const record = await statusOf(server);
    expect(record.lastOutcome).toBe('failed');
    expect(record.lastError).toBeTruthy();
    const view = await adminView(server);
    expect(view.store.integrityViolations.length).toBeGreaterThanOrEqual(1);
    expect(await healthStatus(server)).toBe('degraded');
    expect(await readStoreText(server.dataPath)).toBe(textBefore);
    expect(await listOf(server, 'gadgets')).toHaveLength(0);
  });

  // @spec DATA-JOB-037, DATA-JOB-009
  it.each([
    ['inserts', 'writeEvaluation', []],
    ['updates', 'updateEvaluation', [{ id: 'EV-1001', version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, status: 'draft', programCode: 'HAVEN' }]],
  ])('records a job that %s an evaluation as a failed run with job_wrote_evaluation, in the run record and in store.integrityViolations', async (_label, mode, evaluations) => {
    const server = await startJobServer({
      fixtureOptions: { evaluationsStub: true },
      store: buildDocument({ evaluations }, { evaluations: true }),
    });
    const textBefore = await readStoreText(server.dataPath);
    const revBefore = server.repo.storeRev();
    server.fixture.job.setMode(mode);
    await server.runner.run(TICK, MANUAL);

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(await readStoreText(server.dataPath)).toBe(textBefore);
    const record = await statusOf(server);
    expect(record.lastOutcome).toBe('failed');
    expect(record.lastError).toMatchObject({ code: 'INTEGRITY_VIOLATION', invariant: 'job_wrote_evaluation' });
    const view = await adminView(server);
    expect(view.store.integrityViolations).toContainEqual(
      expect.objectContaining({ code: 'INTEGRITY_VIOLATION', invariant: 'job_wrote_evaluation', entityType: 'evaluations' }),
    );
  });

  // @spec DATA-JOB-037, DATA-JOB-009
  it('refuses an evaluation write under a job actor whatever the transaction source', async () => {
    const server = await startJobServer({ fixtureOptions: { evaluationsStub: true }, store: buildDocument({}, { evaluations: true }) });
    const revBefore = server.repo.storeRev();
    for (const source of ['job', 'seed', 'system']) {
      const error = await server.repo
        .transact(
          async (tx) => {
            const id = await tx.allocateId('evaluation');
            await tx.insert('evaluations', { id, status: 'draft', programCode: 'HAVEN' });
          },
          { actor: { system: true, jobName: TICK }, source },
        )
        .then(() => null, (e) => e);
      expect(error, source).toMatchObject({ code: 'INTEGRITY_VIOLATION', details: { invariant: 'job_wrote_evaluation', collection: 'evaluations' } });
    }
    expect(server.repo.storeRev()).toBe(revBefore);
  });
});

describe('run records', () => {
  // @spec DATA-JOB-028
  it('keeps { name, lastStartedAtIso, lastFinishedAtIso, lastOutcome, lastError, runs, failures, skippedOverlaps, ranSinceStartup, warnings } per job', async () => {
    const server = await startJobServer();
    server.fixture.job.setMode(async (ctx) => {
      server.clock.advance(30_000);
      await ctx.transact(insertGadget('Run record'));
    });
    await server.runner.run(TICK, MANUAL);

    const changed = await statusOf(server);
    for (const field of RUN_RECORD_FIELDS) expect(changed, field).toHaveProperty(field);
    expect(changed).toMatchObject({
      name: TICK,
      lastStartedAtIso: START_ISO,
      lastFinishedAtIso: '2026-10-05T14:00:30.000Z',
      lastOutcome: 'changed',
      runs: 1,
      failures: 0,
      skippedOverlaps: 0,
      ranSinceStartup: true,
      warnings: [],
    });
    expect(changed.lastError ?? null).toBeNull();

    server.fixture.job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    expect(await statusOf(server)).toMatchObject({ lastOutcome: 'ok', runs: 2, lastStartedAtIso: '2026-10-05T14:00:30.000Z' });

    server.fixture.job.setMode('throw');
    await server.runner.run(TICK, MANUAL);
    const failed = await statusOf(server);
    expect(failed).toMatchObject({ lastOutcome: 'failed', runs: 3, failures: 1 });
    expect(failed.lastError).toBeTruthy();
  });

  // @spec DATA-JOB-028
  it('ignores the value a job run returns', async () => {
    const server = await startJobServer();
    server.fixture.job.setMode(async () => ({ outcome: 'failed', changed: true }));
    await server.runner.run(TICK, MANUAL);
    expect((await statusOf(server)).lastOutcome).toBe('ok');
  });

  // @spec DATA-JOB-032
  it('exposes ranSinceStartup false from startup until the first run after startup finishes, and false again after a restart', async () => {
    let server = await startJobServer();
    const before = await statusOf(server);
    expect(before?.ranSinceStartup ?? false).toBe(false);

    const job = server.fixture.job;
    job.slowMs = null;
    job.setMode('slow');
    const running = server.runner.run(TICK, MANUAL);
    try {
      await job.waitForRuns(1);
      expect((await statusOf(server))?.ranSinceStartup ?? false).toBe(false);
    } finally {
      job.release();
    }
    await running;
    expect((await statusOf(server)).ranSinceStartup).toBe(true);

    server = await restart(server);
    const afterRestart = await statusOf(server);
    expect(afterRestart?.ranSinceStartup ?? false).toBe(false);
    expect(afterRestart?.runs ?? 0).toBe(0);
    await server.runner.run(TICK, MANUAL);
    expect((await statusOf(server)).ranSinceStartup).toBe(true);
  });

  // @spec DATA-JOB-033
  it('records ctx.warn warnings in the run record and replaces them with the next run\'s warnings', async () => {
    const server = await startJobServer();
    const job = server.fixture.job;

    job.setMode('warn');
    await server.runner.run(TICK, MANUAL);
    const first = await statusOf(server);
    expect(first.warnings).toHaveLength(1);
    expect(first.warnings[0]).toMatchObject({ code: 'FIXTURE_JOB_WARNING', message: 'The fixture job raised a warning.' });

    job.setMode(async (ctx) => {
      ctx.warn('FIXTURE_FIRST', 'The first fixture warning.');
      ctx.warn('FIXTURE_SECOND', 'The second fixture warning.');
    });
    await server.runner.run(TICK, MANUAL);
    const second = await statusOf(server);
    expect(second.warnings.map((w) => w.code)).toEqual(['FIXTURE_FIRST', 'FIXTURE_SECOND']);

    job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    expect((await statusOf(server)).warnings).toEqual([]);
  });

  // @spec DATA-JOB-034
  it('sends NOTIF a recheck for { entityType: "system", entityId: jobName } on the first success after startup and after a failure', async () => {
    let server = await startJobServer();
    const job = server.fixture.job;

    await server.runner.run(TICK, MANUAL);
    await waitUntil(() => rechecksFor(server.notify, TICK).length === 1, { label: 'the first recheck' });
    await server.runner.run(TICK, MANUAL);
    await sleep(50);
    expect(rechecksFor(server.notify, TICK)).toHaveLength(1);

    job.setMode('throw');
    await server.runner.run(TICK, MANUAL);
    await sleep(50);
    expect(rechecksFor(server.notify, TICK)).toHaveLength(1);

    job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    await waitUntil(() => rechecksFor(server.notify, TICK).length === 2, { label: 'the recheck after recovery' });
    expect(rechecksFor(server.notify, TICK)[1]).toEqual({ kind: 'recheck', entity: { entityType: 'system', entityId: TICK } });

    server = await restart(server);
    expect(rechecksFor(server.notify, TICK)).toHaveLength(0);
    await server.runner.run(TICK, MANUAL);
    await waitUntil(() => rechecksFor(server.notify, TICK).length === 1, { label: 'the recheck after restart' });
  });
});

describe('unavailable mode', () => {
  // @spec DATA-JOB-030, DATA-SEAM-009
  it('runs no job while the store is unavailable, neither scheduled nor on demand', async () => {
    const server = await startJobServer({ jobs: true, store: 'missing', fixtureOptions: { jobEveryMs: 50 } });
    await sleep(300);
    expect(server.fixture.job.runs).toHaveLength(0);

    await server.runner.run(TICK, MANUAL);
    await sleep(100);
    expect(server.fixture.job.runs).toHaveLength(0);
    for (const name of [TICK, 'store.backup', 'idempotency.prune']) {
      expect((await statusOf(server, name))?.runs ?? 0).toBe(0);
    }
  });
});
