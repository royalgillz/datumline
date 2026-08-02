// @vitest-environment node
//
// API tests for the `recurrence.reconcile` job (sub-slice 2f, area A6): the
// on-demand run through DATA's job route, the run result written through
// `ctx.log`, and a run in which one key's transaction fails.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Human Actions and API: `POST /api/jobs/recurrence.reconcile/actions/run`,
// Administrator only, audited by DATA as `job.run_requested`; Server wrapper
// and triggers, item 2: keys derived first from the committed snapshot,
// keys with occurrences plus keys of existing cases, one transaction per key,
// a failed key recorded in `errors[]` while the run continues, cause
// `reconcile_job` with `jobRunId` for every routine run; the job result
// shape; run outcomes `failed`, `changed` and `ok` from the runner's own
// signals, a run with errors attempting every key and then throwing one
// error naming the failed keys; Invariants, checked by the job for the keys
// it reconciles) and its specs RECUR-API-012, RECUR-JOB-005, 007, 010, 012,
// 015, 016 and RECUR-INV-002, and from
// docs/intent/data-platform/data-platform-design.md (Platform route bodies:
// the run route needs `system.health`, answers `200 { data: { jobName },
// effects: { created: [], changed: [] }, meta }`, commits `job.run_requested`
// with `entityType: "job"`, `entityId` the job name, `programCode` null,
// `details: { jobName }`, and starts the run with trigger `{ kind: "manual" }`
// without waiting; any other signed-in caller gets `403 FORBIDDEN` with
// `details.action: "jobs.run"`; run records) and DATA-JOB-020.
//
// The store (recur-job-helpers.js) is built once through the real actions on
// a server with the real RECUR component, so inline reconciliation leaves it
// consistent: EV-A1 and EV-A2 (Avery Haven, RF-02) open case A
// (HAVEN|<avery>|RF-02, count 2, targeted_coaching); EV-B1 (Blake Both,
// RF-03) is a group of one with no case; EV-A3 (Avery) and EV-B2 (Blake)
// carry no flag. Every test starts its own server on that store one hour
// after the build, with scheduling off.
//
// Readings where no design fixes the detail:
//   - the job result is the `details` of the run's `ctx.log` line; a run that
//     throws because of `errors[]` still writes its result first, since
//     RECUR-JOB-015 asks for the result of every run;
//   - a key whose case breaks invariant 1 (a second case with the same
//     identity key, made by a store edit) fails either at the job's own
//     invariant check (RECUR-INV-002, `details.invariant`
//     `recurrence_inv_1`) or at the commit's natural-key check
//     (`INTEGRITY_VIOLATION`); the `errors[]` entry's `code` is one of the
//     two;
//   - `startedAtIso` and `finishedAtIso` read the server clock, which the
//     manual clock holds still during a run.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  addCountedFlag,
  buildRecurDocument,
  driveCounted,
  duplicateCase,
  identityKeyOf,
  prepareRecurStore,
  realDelay,
  RECUR_JOB,
  startRecurServer,
} from '../../helpers/server/recur-job-helpers.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const RUN_PATH = `/api/jobs/${RECUR_JOB}/actions/run`;

let fixture;
let built;
let keyA;
let keyB;

beforeAll(async () => {
  const prepared = await prepareRecurStore();
  fixture = prepared.fixture;
  built = await buildRecurDocument({
    document: prepared.document,
    build: async (h) => {
      const a1 = await driveCounted(h, fixture, { careNavigator: 'avery', flags: ['RF-02'], encounterLocal: '2026-10-01T10:00' });
      const a2 = await driveCounted(h, fixture, { careNavigator: 'avery', flags: ['RF-02'], encounterLocal: '2026-10-02T10:00' });
      const b1 = await driveCounted(h, fixture, { careNavigator: 'blake', flags: ['RF-03'], encounterLocal: '2026-10-01T11:00' });
      const a3 = await driveCounted(h, fixture, { careNavigator: 'avery', flags: [], encounterLocal: '2026-10-02T11:00' });
      const b2 = await driveCounted(h, fixture, { careNavigator: 'blake', flags: [], encounterLocal: '2026-10-02T12:00' });
      const caseA = h.caseFor(identityKeyOf('HAVEN', fixture.careNavigators.avery.id, 'RF-02'));
      if (!caseA || caseA.count !== 2) throw new Error('Inline reconciliation did not open case A with count 2.');
      return { a1: a1.id, a2: a2.id, b1: b1.id, a3: a3.id, b2: b2.id, caseA: caseA.id };
    },
  });
  keyA = identityKeyOf('HAVEN', fixture.careNavigators.avery.id, 'RF-02');
  keyB = identityKeyOf('HAVEN', fixture.careNavigators.blake.id, 'RF-03');
}, 180000);

afterAll(async () => {
  await closeAllTestServers();
});

function startOnBuilt(opts = {}) {
  return startRecurServer({ document: built.document, clockIso: built.nextIso, editAtIso: built.editIso, ...opts });
}

describe('POST /api/jobs/recurrence.reconcile/actions/run', () => {
  // @spec RECUR-API-012, RECUR-JOB-005, DATA-JOB-020
  it('answers 200 to an Administrator, audits job.run_requested and runs the job once as a routine run', async () => {
    const h = await startOnBuilt();
    try {
      expect(h.jobStatus().runs).toBe(0);

      const res = await (await h.as('admin')).post(RUN_PATH, {});

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ jobName: RECUR_JOB });
      expect(res.body.effects).toEqual({ created: [], changed: [] });
      const requested = h.auditEvents().filter((event) => event.action === 'job.run_requested');
      expect(requested).toHaveLength(1);
      expect(requested[0]).toMatchObject({
        entityType: 'job',
        entityId: RECUR_JOB,
        programCode: null,
        details: { jobName: RECUR_JOB },
        actorUserId: h.accounts.admin.id,
        source: 'user',
      });

      const status = await h.waitForRuns(1);
      expect(status.runs).toBe(1);
      expect(status.lastOutcome).toBe('ok');
      const runs = h.reconcileRuns();
      expect(runs).toHaveLength(1);
      expect(runs[0].result.cause).toBe('reconcile_job');
      expect(runs[0].result.runId).toBe(runs[0].runId);
    } finally {
      await h.close();
    }
  }, 60000);

  // @spec RECUR-API-012
  it('refuses a QA Lead with 403 FORBIDDEN naming jobs.run, audits nothing and runs nothing', async () => {
    const h = await startOnBuilt();
    try {
      const auditBefore = h.auditEvents().length;

      const res = await (await h.as('qaLead')).post(RUN_PATH, {});

      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'jobs.run' } });
      expect(h.auditEvents()).toHaveLength(auditBefore);
      expect(h.auditEvents().filter((event) => event.action === 'job.run_requested')).toEqual([]);
      await realDelay(300);
      expect(h.jobStatus().runs).toBe(0);
      expect(h.reconcileRuns()).toEqual([]);
    } finally {
      await h.close();
    }
  }, 60000);
});

describe('run result on consistent data', () => {
  // @spec RECUR-JOB-015, RECUR-JOB-007, RECUR-JOB-012, RECUR-JOB-016
  it('logs the full result through ctx.log, scans the keys with occurrences and the keys of cases, commits nothing and ends ok', async () => {
    const h = await startOnBuilt();
    try {
      const revBefore = h.storeRev();
      const caseBefore = h.caseFor(keyA);

      const status = await h.runJob({ kind: 'manual' });

      expect(status.lastOutcome).toBe('ok');
      expect(status.runs).toBe(1);
      const runs = h.reconcileRuns();
      expect(runs).toHaveLength(1);
      const { runId, result } = runs[0];
      expect(Object.keys(result).sort()).toEqual(
        ['runId', 'startedAtIso', 'finishedAtIso', 'cause', 'policies', 'keysScanned', 'casesOpened', 'casesChanged', 'drift', 'unplaceable', 'errors'].sort(),
      );
      expect(result.runId).toBe(runId);
      expect(result.startedAtIso).toBe(built.nextIso);
      expect(result.finishedAtIso).toBe(built.nextIso);
      expect(result.cause).toBe('reconcile_job');
      // A routine run reports policies [] (recurrence design, Server wrapper and triggers, item 2).
      expect(result.policies).toEqual([]);
      // Keys: HAVEN|<avery>|RF-02 (two occurrences and case A) and HAVEN|<blake>|RF-03 (one occurrence, no case).
      expect(result.keysScanned).toBe(2);
      expect(result.casesOpened).toBe(0);
      expect(result.casesChanged).toBe(0);
      expect(result.drift).toEqual([]);
      expect(result.unplaceable).toEqual([]);
      expect(result.errors).toEqual([]);

      expect(h.storeRev()).toBe(revBefore);
      expect(h.caseFor(keyA)).toEqual(caseBefore);
      expect(h.caseFor(keyB)).toBeUndefined();
      expect(h.jobStatus().warnings).toEqual([]);
    } finally {
      await h.close();
    }
  }, 60000);
});

describe('a key whose transaction fails', () => {
  // @spec RECUR-JOB-010, RECUR-INV-002, RECUR-JOB-016, RECUR-JOB-015
  it('records the failed key in errors[], still reconciles the other key, and the run ends failed naming that key', async () => {
    let duplicateId;
    const h = await startOnBuilt({
      edit: (document, { atIso }) => {
        // Case A breaks invariant 1, and its group gains a third occurrence (EV-A3 now carries RF-02).
        duplicateId = duplicateCase(document, built.built.caseA, { atIso });
        addCountedFlag(document, built.built.a3, 'RF-02', built.built.a1, { atIso });
        // Key B gains a second occurrence (EV-B2 now carries RF-03): a case to open.
        addCountedFlag(document, built.built.b2, 'RF-03', built.built.b1, { atIso });
      },
    });
    try {
      const casesABefore = h.casesFor(keyA);
      expect(casesABefore.map((c) => c.id).sort()).toEqual([built.built.caseA, duplicateId].sort());

      const status = await h.runJob({ kind: 'manual' });

      // The run failed and names the failed key.
      expect(status.lastOutcome).toBe('failed');
      expect(status.failures).toBe(1);
      expect(status.lastError.message).toContain(keyA);

      const { runId, result } = h.lastReconcileRun();
      // The result was logged by the run that then threw: the only run, whose failure line names the same runId.
      expect(h.reconcileRuns()).toHaveLength(1);
      expect(status.runs).toBe(1);
      expect(result.runId).toBe(runId);
      expect(h.logs.filter((line) => line.level === 'error' && String(line.message).startsWith(`Job ${RECUR_JOB} run ${runId} failed`))).toHaveLength(1);
      expect(result.keysScanned).toBe(2);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].identityKey).toBe(keyA);
      expect(['INTEGRITY_VIOLATION', 'recurrence_inv_1']).toContain(result.errors[0].code);
      expect(typeof result.errors[0].message).toBe('string');
      expect(result.errors[0].message.length).toBeGreaterThan(0);

      // Key A's cases are untouched.
      expect(h.casesFor(keyA)).toEqual(casesABefore);

      // Key B was still reconciled: its case opened in its own transaction.
      const caseB = h.caseFor(keyB);
      expect(caseB).toBeDefined();
      expect(caseB.status).toBe('open');
      expect(caseB.count).toBe(2);
      expect(caseB.occurrences.map((o) => o.evaluationId)).toEqual([built.built.b1, built.built.b2]);
      expect(caseB.computedActionKey).toBe('targeted_coaching');
      expect(caseB.createdCause).toEqual({ kind: 'reconcile_job', jobRunId: runId });
      expect(result.casesOpened).toBe(1);
      expect(result.drift).toHaveLength(1);
      expect(result.drift[0]).toMatchObject({ caseId: caseB.id, identityKey: keyB });
    } finally {
      await h.close();
    }
  }, 60000);

  // @spec RECUR-INV-002, RECUR-JOB-010
  it('fails the key of a stored case that breaks a per-record invariant reconciliation leaves unwritten, and still reconciles the other key', async () => {
    const h = await startOnBuilt({
      edit: (document, { atIso }) => {
        // Case A gains a routing on targeted_coaching, not a routing tier (invariant 5); its group is unchanged.
        const caseA = document.recurrenceCases.find((c) => c.id === built.built.caseA);
        caseA.routings.push({
          id: `RCE-${testUlid(962, Date.parse(atIso))}`,
          routedAtIso: atIso,
          routedByUserId: null,
          toRoles: ['ops_lead', 'program_director'],
          tierKey: 'targeted_coaching',
          note: null,
          episode: 1,
        });
        addCountedFlag(document, built.built.b2, 'RF-03', built.built.b1, { atIso });
      },
    });
    try {
      const caseABefore = h.caseFor(keyA);
      expect(caseABefore.routings).toHaveLength(1);

      const status = await h.runJob({ kind: 'manual' });

      expect(status.lastOutcome).toBe('failed');
      const { result } = h.lastReconcileRun();
      expect(result.errors).toEqual([{ identityKey: keyA, code: 'INTEGRITY_VIOLATION', message: expect.any(String) }]);
      expect(result.errors[0].message.length).toBeGreaterThan(0);
      expect(h.caseFor(keyA)).toEqual(caseABefore);
      expect(result.casesOpened).toBe(1);
      expect(h.caseFor(keyB)).toMatchObject({ status: 'open', count: 2 });
    } finally {
      await h.close();
    }
  }, 60000);
});
