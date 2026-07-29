// @vitest-environment node
//
// Server tests for the registration and triggers of the `recurrence.reconcile`
// job (sub-slice 2f, area A6): the job entry the RECUR component registers,
// its run when the store becomes available, its run after a commit to
// `recurrencePolicies`, and the absence of any run after evaluation,
// flag or Care Navigator commits.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Server wrapper and triggers, item 2 Reconciliation job; Registration:
// "the job `recurrence.reconcile` (`everyMs` 900 000, triggers
// `recurrencePolicies`)"; Decisions & Alternatives, Job triggers: never after
// evaluation or flag commits) and its specs RECUR-JOB-001 to 004 and
// RECUR-JOB-018, and from docs/intent/data-platform/data-platform-design.md
// (Module Map: `registry.jobs()` returns registration entries with their
// options at the top level; Background Job Runner: Catch-up, Triggers with
// the debounce, run records with `runs` and `ranSinceStartup`; the job table
// row "recurrence.reconcile: startup, 15 min, trigger on recurrencePolicies;
// also on demand; never triggered by evaluation or flag commits"; Test
// seams: the debounce is 50 ms under TEST_TIMINGS) and its specs
// DATA-JOB-020 and DATA-JOB-021.
//
// The scheduling tests start the in-process server with scheduling on
// (`config.jobsEnabled: true`) and the real IAM, MDATA, SLA, EVAL and RECUR
// components (recur-job-helpers.js). A commit to `recurrencePolicies` is a
// store transaction that appends revision 2 (same values) to the
// organization default policy, since the policy editor is deferred.
//
// Test data only. Vitest project 'server' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createRegistry } from '../../../server/registry.js';

import { createStubEval, createStubMdata } from '../../helpers/server/iam-test-server.js';
import { createFlag } from '../../helpers/server/mdata-store-setup.js';
import {
  driveCounted,
  prepareRecurStore,
  realDelay,
  RECUR_JOB,
  RECUR_START_ISO,
  recurComponent,
  startRecurServer,
} from '../../helpers/server/recur-job-helpers.js';
import { closeAllTestServers, dataComponent } from '../../helpers/server/test-server.js';

/** A stub IAM sibling that only accepts permission declarations. */
const stubIamPermissions = Object.freeze({
  key: 'iam',
  register(platform) {
    platform.provide('iam.declarePermissions', () => {});
  },
});

/** Longer than the 50 ms test debounce plus a run, so a triggered run would have started and finished. */
const SETTLE_MS = 500;

function recurRegistry() {
  const registry = createRegistry();
  for (const component of [dataComponent, stubIamPermissions, createStubMdata(), createStubEval(), recurComponent]) {
    component.register(registry);
  }
  return registry;
}

let prepared;

beforeAll(async () => {
  prepared = await prepareRecurStore();
}, 120000);

afterAll(async () => {
  await closeAllTestServers();
});

describe('recurrence.reconcile registration', () => {
  // @spec RECUR-JOB-001, RECUR-JOB-003, RECUR-JOB-004, DATA-JOB-020
  it('registers recurrence.reconcile owned by RECUR, every 900 000 ms, with the one trigger collection recurrencePolicies', () => {
    const jobs = recurRegistry()
      .jobs()
      .filter((job) => job.name === RECUR_JOB);

    expect(jobs).toHaveLength(1);
    const [job] = jobs;
    expect(job.owner).toBe('RECUR');
    expect(job.everyMs).toBe(900000);
    expect([...job.triggers]).toEqual(['recurrencePolicies']);
    expect(typeof job.run).toBe('function');
  });

  // @spec RECUR-JOB-018, DATA-JOB-021
  it('lists no evaluation or master-data collection among the job triggers, and RECUR registers no other job', () => {
    const registry = recurRegistry();
    const recurJobs = registry.jobs().filter((job) => job.owner === 'RECUR');

    expect(recurJobs.map((job) => job.name)).toEqual([RECUR_JOB]);
    const triggers = [...recurJobs[0].triggers];
    for (const collection of ['evaluations', 'flags', 'careNavigators', 'programs', 'rubrics', 'recurrenceCases']) {
      expect(triggers).not.toContain(collection);
    }
  });
});

describe('recurrence.reconcile scheduling', () => {
  // @spec RECUR-JOB-002, DATA-JOB-020
  it('runs once when the store becomes available, as a routine reconcile_job run at the startup instant', async () => {
    const h = await startRecurServer({ document: prepared.document, jobsEnabled: true });
    try {
      const status = await h.waitForRuns(1);
      expect(status.runs).toBe(1);
      expect(status.ranSinceStartup).toBe(true);
      expect(status.lastStartedAtIso).toBe(RECUR_START_ISO);
      // No evaluation counts yet: the run scanned no key and committed nothing.
      expect(status.lastOutcome).toBe('ok');

      const runs = h.reconcileRuns();
      expect(runs).toHaveLength(1);
      expect(runs[0].result).toMatchObject({
        runId: runs[0].runId,
        cause: 'reconcile_job',
        keysScanned: 0,
        casesOpened: 0,
        casesChanged: 0,
        drift: [],
        unplaceable: [],
        errors: [],
      });

      // No second run follows on its own: the next scheduled run is 15 minutes away.
      await realDelay(SETTLE_MS);
      expect(h.jobStatus().runs).toBe(1);
    } finally {
      await h.close();
    }
  }, 60000);

  // @spec RECUR-JOB-004, DATA-JOB-020
  it('runs once more after a commit to recurrencePolicies, as a policy_change run, and only once', async () => {
    const h = await startRecurServer({ document: prepared.document, jobsEnabled: true });
    try {
      await h.waitForRuns(1);

      const committed = await h.commitPolicyRevision();
      expect(committed.revisionNumber).toBe(2);

      const status = await h.waitForRuns(2);
      expect(status.runs).toBe(2);
      const runs = h.reconcileRuns();
      expect(runs).toHaveLength(2);
      expect(runs[1].result.cause).toBe('policy_change');
      expect(runs[1].result.policies).toEqual([{ policyId: committed.policyId, programCode: null, revisionNumber: 2 }]);

      await realDelay(SETTLE_MS);
      expect(h.jobStatus().runs).toBe(2);
    } finally {
      await h.close();
    }
  }, 60000);

  // @spec RECUR-JOB-018, DATA-JOB-021
  it('runs no further after commits to evaluations, flags or careNavigators once the trigger debounce has passed', async () => {
    const h = await startRecurServer({ document: prepared.document, jobsEnabled: true });
    try {
      await h.waitForRuns(1);
      await realDelay(SETTLE_MS);
      expect(h.jobStatus().runs).toBe(1);
      const revBefore = h.storeRev();

      // Evaluation commits: a create with submit and a QA Lead decision on a flagged evaluation.
      const evaluation = await driveCounted(h, prepared.fixture, { careNavigator: 'avery', flags: ['RF-02'] });
      expect(evaluation.validation.counted).toBe(true);
      await realDelay(SETTLE_MS);
      expect(h.jobStatus().runs).toBe(1);

      // A flag create.
      const admin = await h.as('admin');
      const flag = await createFlag(admin, {
        code: 'RF-12',
        kind: 'red_flag',
        name: 'Unclear next steps',
        description: 'Test flag RF-12: the caller was not told the next steps.',
        severity: 'medium',
        programCodes: ['HAVEN'],
      });
      expect(flag.code).toBe('RF-12');
      await realDelay(SETTLE_MS);
      expect(h.jobStatus().runs).toBe(1);

      // A Care Navigator deactivation.
      const jordan = h.repo.get('careNavigators', prepared.fixture.careNavigators.jordanA.id);
      const res = await admin.action('careNavigators', jordan.id, 'deactivate', {
        baseVersion: jordan.version,
        reason: 'Left the contact center team.',
      });
      expect(res.status).toBe(200);
      expect(h.repo.get('careNavigators', jordan.id).status).toBe('inactive');
      await realDelay(SETTLE_MS);

      expect(h.storeRev()).toBeGreaterThan(revBefore);
      expect(h.jobStatus().runs).toBe(1);
      expect(h.reconcileRuns()).toHaveLength(1);
    } finally {
      await h.close();
    }
  }, 90000);
});
