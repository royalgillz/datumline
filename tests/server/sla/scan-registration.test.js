// @vitest-environment node
//
// Server tests for the registration and scheduling of the `sla.scan` job
// (sub-slice 2d): the job entry the SLA component registers, its run when
// the store becomes available, its runs after commits touching
// `evaluations` or `users`, the absence of any SLA-owned alert ledger, and
// the absence of scan or activation code in the browser bundle.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Live State, Detection, and Alerts, SLA scan job: `sla.scan` runs on the
//     server every 60 seconds, once when the store becomes available, and 2
//     seconds after commits touching `evaluations` or `users` (DATA job
//     runner); it never runs in a browser; NOTIF's ledger, not SLA,
//     deduplicates alerts (Store Collections: the only scan bookkeeping is
//     `slaOwnerEpisodes`);
//   - Interfaces, Code modules: the job body lives in
//     server/services/sla/scan.js and the activations in activation.js;
//     Registration: `sla.scan` (`everyMs` 60 000, triggers `evaluations` and
//     `users`);
// and docs/intent/data-platform/data-platform-design.md: Module Map
// (`registry.jobs()` returns registration entries with their options at the
// top level; the runner's `status(name)` run record), Background Job Runner
// (Catch-up: every job runs once when the store becomes available;
// Triggers: a commit touching a trigger collection schedules the job after
// the debounce), Test seams (the trigger debounce is shortened under
// NODE_ENV=test through `options.timings`, 50 ms in TEST_TIMINGS).
//
// The startup and trigger tests start the in-process server with scheduling
// on (`config.jobsEnabled: true`), the real IAM, MDATA and SLA components, a
// stub NOTIF and a stub EVAL sibling, and one draft evaluation whose
// qas_submission attempt (opened by the real openAttempt at
// 2026-10-05T14:00Z, Monday 10:00 in New York, 9 business hours) is Due Soon
// at 2026-10-05T18:30Z, so each run of the job body is visible as an
// `sla_due_soon` request to the stub NOTIF.
//
// Test data only. Vitest project 'server' (node environment).

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { register as registerSla } from '../../../server/components/sla.js';
import { createRegistry } from '../../../server/registry.js';

import { createStubEval, createStubMdata } from '../../helpers/server/iam-test-server.js';
import {
  prepareSlaScanStore,
  requestsFor,
  SCAN_ACCOUNTS,
  SCAN_OPEN_ISO,
  startSlaScanServer,
  thresholdRequest,
} from '../../helpers/server/sla-scan-store.js';
import { closeAllTestServers, dataComponent } from '../../helpers/server/test-server.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SRC_DIR = join(REPO_ROOT, 'src');

const slaComponent = Object.freeze({ key: 'sla', register: registerSla });

/** A stub IAM sibling that only accepts permission declarations. */
const stubIamPermissions = Object.freeze({
  key: 'iam',
  register(platform) {
    platform.provide('iam.declarePermissions', () => {});
  },
});

const DUE_SOON_ISO = '2026-10-05T18:30:00.000Z';
const ACCOUNTS = [SCAN_ACCOUNTS.admin, SCAN_ACCOUNTS.qas, SCAN_ACCOUNTS.qaLead];
const ADMIN_ACTOR = Object.freeze({
  userId: SCAN_ACCOUNTS.admin.id,
  name: SCAN_ACCOUNTS.admin.name,
  role: 'administrator',
  programCodes: [],
  isAdministrator: true,
  capabilities: [],
  sessionId: null,
  provider: 'seed',
});

function slaRegistry() {
  const registry = createRegistry();
  for (const component of [dataComponent, stubIamPermissions, createStubMdata(), slaComponent, createStubEval()]) {
    component.register(registry);
  }
  return registry;
}

async function sourceFiles(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /\.(m?js|jsx|ts|tsx)$/.test(e.name))
    .map((e) => join(e.parentPath ?? e.path, e.name));
}

/** Updates a stored record in a user transaction, so the runner sees a commit touching its collection. */
function touchRecord(server, collection, id, change) {
  return server.repo.transact(
    async (tx) => {
      const record = tx.get(collection, id);
      await tx.update(collection, id, { ...structuredClone(record), ...change }, { baseVersion: record.version });
      return null;
    },
    { actor: ADMIN_ACTOR, source: 'user', requestId: `req-scan-trigger-${collection}` },
  );
}

let prepared;

beforeAll(async () => {
  prepared = await prepareSlaScanStore({
    programs: [{ code: 'HAVEN', name: 'Haven' }],
    accounts: ACCOUNTS,
    build(ctx) {
      const draft = ctx.add(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.qas.id, atIso: SCAN_OPEN_ISO }));
      return { draft, attempt: ctx.openAttemptOf(draft) };
    },
  });
}, 60000);

afterAll(async () => {
  await closeAllTestServers();
});

describe('sla.scan registration', () => {
  // @spec SLA-SCAN-001, SLA-SCAN-003, DATA-JOB-019
  it('registers sla.scan owned by SLA, every 60 000 ms, with triggers on evaluations and users', () => {
    const registry = slaRegistry();
    const jobs = registry.jobs().filter((job) => job.name === 'sla.scan');

    expect(jobs).toHaveLength(1);
    const [job] = jobs;
    expect(job.owner).toBe('SLA');
    expect(job.everyMs).toBe(60000);
    expect([...job.triggers].sort()).toEqual(['evaluations', 'users']);
    expect(typeof job.run).toBe('function');
  });

  // @spec SLA-SCAN-014
  it('registers no SLA-owned alert ledger or sent-alert collection: the only scan bookkeeping is slaOwnerEpisodes', () => {
    const registry = slaRegistry();
    const slaCollections = registry
      .collections()
      .filter((entry) => entry.owner === 'SLA')
      .map((entry) => entry.name);

    expect(slaCollections).toContain('slaOwnerEpisodes');
    for (const name of slaCollections) expect(name).not.toMatch(/alert|ledger|sent|notif/i);
  });
});

describe('sla.scan scheduling', () => {
  // @spec SLA-SCAN-002
  it('runs sla.scan once when the store becomes available, at the clock instant of startup', async () => {
    const server = await startSlaScanServer({ document: prepared.document, accounts: ACCOUNTS, clockIso: DUE_SOON_ISO, jobsEnabled: true });
    try {
      await vi.waitFor(() => expect(server.runner.status('sla.scan').runs).toBe(1), { timeout: 5000, interval: 20 });
      await vi.waitFor(() => expect(server.runner.status('sla.scan').ranSinceStartup).toBe(true), { timeout: 5000, interval: 20 });

      const status = server.runner.status('sla.scan');
      expect(status.lastStartedAtIso).toBe(DUE_SOON_ISO);
      expect(status.lastOutcome).not.toBe('failed');
      // The body ran: the draft's Due Soon alert went to NOTIF from the startup run.
      expect(requestsFor(server.scanCalls().flatMap((c) => c.requests), prepared.built.draft)).toEqual([
        thresholdRequest('sla_due_soon', prepared.built.draft, prepared.built.attempt),
      ]);

      // No second run follows on its own (the next scheduled run is 60 s away).
      await new Promise((r) => setTimeout(r, 300));
      expect(server.runner.status('sla.scan').runs).toBe(1);
    } finally {
      await server.close();
    }
  }, 30000);

  // @spec SLA-SCAN-003, DATA-JOB-019
  it('runs sla.scan again after the trigger debounce when a commit touches evaluations, and again when one touches users', async () => {
    const server = await startSlaScanServer({ document: prepared.document, accounts: ACCOUNTS, clockIso: DUE_SOON_ISO, jobsEnabled: true });
    try {
      await vi.waitFor(() => expect(server.runner.status('sla.scan').runs).toBe(1), { timeout: 5000, interval: 20 });
      const callsAfterStartup = server.scanCalls().length;

      await touchRecord(server, 'evaluations', prepared.built.draft.id, { touchCount: 1 });
      await vi.waitFor(() => expect(server.runner.status('sla.scan').runs).toBe(2), { timeout: 5000, interval: 20 });
      // The commit-triggered run sent the alert again (the scan keeps no ledger).
      expect(requestsFor(server.scanCalls(callsAfterStartup).flatMap((c) => c.requests), prepared.built.draft)).toEqual([
        thresholdRequest('sla_due_soon', prepared.built.draft, prepared.built.attempt),
      ]);

      await touchRecord(server, 'users', SCAN_ACCOUNTS.qaLead.id, { name: 'Test QA Lead Renamed' });
      await vi.waitFor(() => expect(server.runner.status('sla.scan').runs).toBe(3), { timeout: 5000, interval: 20 });

      // The scan's own runs commit nothing to evaluations or users, so they never re-trigger it.
      await new Promise((r) => setTimeout(r, 300));
      expect(server.runner.status('sla.scan').runs).toBe(3);
    } finally {
      await server.close();
    }
  }, 30000);
});

describe('sla.scan never runs in a browser', () => {
  // @spec SLA-SCAN-004
  it('no file under src/ imports the scan, activation or owner-episode bodies, or any server module', async () => {
    const files = await sourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const offenders = [];
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      const importsServer = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\bserver\//.test(text);
      const namesBodies = /services\/sla\/(?:scan|activation|owner-episodes)(?:\.js)?['"]/.test(text);
      if (importsServer || namesBodies) offenders.push(relative(REPO_ROOT, file).split(sep).join('/'));
    }
    expect(offenders).toEqual([]);
  });
});
