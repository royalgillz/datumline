// @vitest-environment node
//
// System health module tests (sub-slice 2a, data-platform design: System
// Health; Module Map `server/health/health.js`).
//
// createHealth({ repo, runner, live, clock, config }) returns registerSection,
// registerCondition, recordRequest, recordIntegrityViolation, status(),
// publicView() and adminView(). These tests reach the module through the
// in-process server (`server.health`), so it is wired to the real repository,
// runner and live hub exactly as createServer wires it; the fixture component
// registers the `fixture` section and the `fixture.condition` condition.
// The HTTP routes over this module are tested in tests/api/platform/health.test.js.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - status() returns the state key or an object holding it in `status`;
//     publicView() and adminView() may be async;
//   - adminView().jobs is a list of entries with `name`, or an object keyed
//     by job name (see jobEntries);
//   - registerCondition(name, read) called directly, without an owner, is
//     accepted (the owner of the fixture's condition is checked in the API
//     test).
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildDocument, corruptDocument, resetBuilderIds } from '../../helpers/server/record-builders.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const TICK = 'fixture.tick';
const MANUAL = Object.freeze({ kind: 'manual' });

async function statusOf(server) {
  const status = await server.health.status();
  return typeof status === 'string' ? status : status?.status;
}

async function adminView(server) {
  return server.health.adminView();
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

const VIOLATION = Object.freeze({
  owner: 'SLA',
  code: 'ATTEMPT_OPEN_ON_CLOSED',
  entityType: 'evaluation',
  entityId: 'EV-1001',
  source: 'job',
});

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('status and public view', () => {
  // @spec DATA-HEALTH-012, DATA-HEALTH-001
  it('reports ok for a loaded store with no degraded condition, and the public view holds only status, appVersion and reason', async () => {
    const server = await startTestServer();
    expect(await statusOf(server)).toBe('ok');
    const view = await server.health.publicView();
    expect(Object.keys(view).sort()).toEqual(['appVersion', 'reason', 'status']);
    expect(view.status).toBe('ok');
    expect(typeof view.appVersion).toBe('string');
    expect(view.appVersion.length).toBeGreaterThan(0);
  });

  // @spec DATA-HEALTH-011, DATA-HEALTH-001
  it('reports unavailable in unavailable mode, with the reason in the public view', async () => {
    const server = await startTestServer({ store: 'missing' });
    expect(await statusOf(server)).toBe('unavailable');
    const view = await server.health.publicView();
    expect(Object.keys(view).sort()).toEqual(['appVersion', 'reason', 'status']);
    expect(view.status).toBe('unavailable');
    expect(view.reason).toContain('No data store at');
    expect(view.reason).toContain('npm run seed');
  });

  // @spec DATA-HEALTH-009
  it('reports degraded while startup validation has warnings and lists them', async () => {
    const server = await startTestServer({ siblingFiles: { 'fixture.json': { ok: false } } });
    expect(await statusOf(server)).toBe('degraded');
    const view = await adminView(server);
    expect(view.store.validation.warnings.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(view.store.validation.warnings)).toContain('fixture.json');
  });

  // @spec DATA-HEALTH-009
  it('reports degraded for a store whose only finding is a dangling reference (a warning)', async () => {
    const server = await startTestServer({ store: corruptDocument('danglingRef') });
    expect(await statusOf(server)).toBe('degraded');
    expect((await adminView(server)).store.validation.warnings.length).toBeGreaterThanOrEqual(1);
  });
});

describe('jobs and job warnings', () => {
  // @spec DATA-HEALTH-004
  it('lists every registered job with name, lastOutcome, lastFinishedAtIso, failures and ranSinceStartup', async () => {
    const server = await startTestServer();
    await server.runner.run(TICK, MANUAL);
    const jobs = jobEntries((await adminView(server)).jobs);
    const names = jobs.map((j) => j.name);
    expect(names).toEqual(expect.arrayContaining([TICK, 'store.backup', 'idempotency.prune']));
    for (const job of jobs) {
      for (const field of ['name', 'lastOutcome', 'lastFinishedAtIso', 'failures', 'ranSinceStartup']) {
        expect(job, `${job.name}.${field}`).toHaveProperty(field);
      }
    }
    const tick = jobs.find((j) => j.name === TICK);
    expect(tick).toMatchObject({ lastOutcome: 'ok', lastFinishedAtIso: START_ISO, failures: 0, ranSinceStartup: true });
    expect(jobs.find((j) => j.name === 'store.backup').ranSinceStartup).toBe(false);
  });

  // @spec DATA-HEALTH-013
  it('lists the warnings jobs raise through ctx.warn as jobWarnings without changing the status', async () => {
    const server = await startTestServer();
    server.fixture.job.setMode('warn');
    await server.runner.run(TICK, MANUAL);

    const view = await adminView(server);
    expect(view.jobWarnings).toEqual([
      { jobName: TICK, code: 'FIXTURE_JOB_WARNING', message: 'The fixture job raised a warning.', atIso: START_ISO },
    ]);
    expect(await statusOf(server)).toBe('ok');

    server.fixture.job.setMode('ok');
    await server.runner.run(TICK, MANUAL);
    expect((await adminView(server)).jobWarnings).toEqual([]);
  });
});

describe('component sections and conditions', () => {
  // @spec DATA-HEALTH-014
  it('includes a registered section under its name, read at view time, and never lets it change the status', async () => {
    const server = await startTestServer();
    const counters = { openItems: 2 };
    server.health.registerSection('test.section', () => ({ ...counters }));

    expect((await adminView(server))['test.section']).toEqual({ openItems: 2 });
    counters.openItems = 5;
    expect((await adminView(server))['test.section']).toEqual({ openItems: 5 });
    expect((await adminView(server)).fixture).toEqual({ ok: true, note: 'fixture section' });

    server.fixture.health.setSection({ degraded: true, status: 'degraded', note: 'Section data only.' });
    expect((await adminView(server)).fixture).toEqual({ degraded: true, status: 'degraded', note: 'Section data only.' });
    expect(await statusOf(server)).toBe('ok');
  });

  // @spec DATA-HEALTH-015
  it('lists each registered condition and reports degraded while any condition reports degraded', async () => {
    const server = await startTestServer();
    let current = { degraded: false, message: null, details: {} };
    server.health.registerCondition('test.condition', () => current);

    let entry = (await adminView(server)).conditions.find((c) => c.name === 'test.condition');
    expect(entry).toMatchObject({ name: 'test.condition', degraded: false, message: null, details: {} });
    expect(await statusOf(server)).toBe('ok');

    current = { degraded: true, message: 'The test sessions file could not be written.', details: { droppedRecords: 3 } };
    entry = (await adminView(server)).conditions.find((c) => c.name === 'test.condition');
    expect(entry).toMatchObject({
      name: 'test.condition',
      degraded: true,
      message: 'The test sessions file could not be written.',
      details: { droppedRecords: 3 },
    });
    expect(await statusOf(server)).toBe('degraded');

    current = { degraded: false, message: null };
    entry = (await adminView(server)).conditions.find((c) => c.name === 'test.condition');
    expect(entry).toMatchObject({ name: 'test.condition', degraded: false, message: null });
    expect(await statusOf(server)).toBe('ok');
  });

  // @spec DATA-HEALTH-016
  it('appends each recorded integrity violation with its atIso and reports degraded until restart', async () => {
    let server = await startTestServer();
    server.health.recordIntegrityViolation({ ...VIOLATION });
    server.clock.advance(10_000);
    server.health.recordIntegrityViolation({ ...VIOLATION });

    const violations = (await adminView(server)).store.integrityViolations;
    expect(violations).toEqual([
      { ...VIOLATION, atIso: START_ISO },
      { ...VIOLATION, atIso: '2026-10-05T14:00:10.000Z' },
    ]);
    expect(await statusOf(server)).toBe('degraded');

    // A later successful commit does not clear it.
    const created = await server.api.create('widgets', { code: 'HLT1', name: 'After a violation' });
    expect(created.status).toBe(201);
    expect(await statusOf(server)).toBe('degraded');

    server = await restart(server);
    expect(await statusOf(server)).toBe('ok');
    expect((await adminView(server)).store.integrityViolations).toEqual([]);
  });
});

describe('integrity violations from commits', () => {
  // @spec DATA-HEALTH-010
  it('reports degraded after an INTEGRITY_VIOLATION response until restart', async () => {
    let server = await startTestServer({ store: buildDocument() });
    const created = await server.api.create('widgets', { code: 'HLT2', name: 'Widget' });
    expect(created.status).toBe(201);

    const broken = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 1, defect: 'schema' });
    expect(broken.status).toBe(500);
    expect(broken.body.error.code).toBe('INTEGRITY_VIOLATION');
    expect(await statusOf(server)).toBe('degraded');
    expect((await adminView(server)).store.integrityViolations.length).toBeGreaterThanOrEqual(1);

    const fine = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 1, name: 'Renamed' });
    expect(fine.status).toBe(200);
    expect(await statusOf(server)).toBe('degraded');

    server = await restart(server);
    expect(await statusOf(server)).toBe('ok');
  });
});
