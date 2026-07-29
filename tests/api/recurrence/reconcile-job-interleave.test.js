// @vitest-environment node
//
// API tests for how a `recurrence.reconcile` run shares the writer queue
// (sub-slice 2f, area A6): per-key transactions whose stored times come from
// the transaction clock, re-derivation of each key from the state its own
// transaction reads, and the runner's overlap guard while a run is in
// progress.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Server wrapper and triggers, item 2: one transaction per key through the
// writer queue, so evaluation actions interleave with the run; stored times
// from the transaction clock read when that transaction starts in the
// writer, never from `ctx.now` or a time read before queueing; each key's
// transaction re-derives that key's occurrences from the state it reads; the
// overlap guard keeps one run at a time: a scheduled tick or on-demand
// request during a run is not started, while a `recurrencePolicies` commit
// trigger during a run makes the runner run the job once more afterwards;
// a run whose trigger is a policy commit uses `cause: "policy_change"`) and
// its specs RECUR-JOB-006, 008 and 009, and from
// docs/intent/data-platform/data-platform-design.md (Background Job Runner:
// Overlap guard, Triggers, Clock; the runner's `run(name, trigger)`, which
// counts a skipped non-commit run in `skippedOverlaps` and keeps a commit
// trigger that arrives mid-run for a rerun, DATA-JOB-003 and DATA-JOB-036).
//
// Store: built once through the real actions on a server with the real
// RECUR component (recur-job-helpers.js), so inline reconciliation leaves it
// consistent:
//   - EV-1 (2026-10-01 10:00) and EV-2 (2026-10-02 10:00), Avery Haven,
//     flags RF-02 and RF-03: cases HAVEN|<avery>|RF-02 and
//     HAVEN|<avery>|RF-03, each open with count 2;
//   - EV-3 (Blake Both, RF-03) and EV-4 (Blake Both, no flag): one
//     occurrence of HAVEN|<blake>|RF-03, no case.
// Tests that need a case to open edit the store before their server starts:
// RF-03 (copied from EV-3) is added to EV-4's counted version, so the job
// opens HAVEN|<blake>|RF-03 as drift.
//
// Holding the writer: blockWriter runs an empty test transaction that waits
// on a gate (it commits nothing). The server's writer wait limit is 10 s
// (RECUR_TIMINGS), so transactions queued behind it are not dropped. A run
// started while the writer is held reads `ctx.now` at once but cannot start
// a key transaction until the gate opens; the queue is first in, first out,
// and the job queues its next key only after the previous key's transaction
// has finished.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addCountedFlag,
  blockWriter,
  buildRecurDocument,
  driveCounted,
  identityKeyOf,
  MINUTE_MS,
  prepareRecurStore,
  realDelay,
  startRecurServer,
} from '../../helpers/server/recur-job-helpers.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

/** Real time given to a queued request or job transaction to reach the writer queue. */
const QUEUE_MS = 150;

let fixture;
let built;
let keys;

beforeAll(async () => {
  const prepared = await prepareRecurStore();
  fixture = prepared.fixture;
  built = await buildRecurDocument({
    document: prepared.document,
    build: async (h) => {
      const e1 = await driveCounted(h, fixture, { careNavigator: 'avery', flags: ['RF-02', 'RF-03'], encounterLocal: '2026-10-01T10:00' });
      const e2 = await driveCounted(h, fixture, { careNavigator: 'avery', flags: ['RF-02', 'RF-03'], encounterLocal: '2026-10-02T10:00' });
      const e3 = await driveCounted(h, fixture, { careNavigator: 'blake', flags: ['RF-03'], encounterLocal: '2026-10-01T11:00' });
      const e4 = await driveCounted(h, fixture, { careNavigator: 'blake', flags: [], encounterLocal: '2026-10-02T11:00' });
      return { e1: e1.id, e2: e2.id, e3: e3.id, e4: e4.id };
    },
  });
  keys = {
    avery02: identityKeyOf('HAVEN', fixture.careNavigators.avery.id, 'RF-02'),
    avery03: identityKeyOf('HAVEN', fixture.careNavigators.avery.id, 'RF-03'),
    blake03: identityKeyOf('HAVEN', fixture.careNavigators.blake.id, 'RF-03'),
  };
}, 180000);

afterAll(async () => {
  await closeAllTestServers();
});

function startOnBuilt({ withDrift = false } = {}) {
  return startRecurServer({
    document: built.document,
    clockIso: built.nextIso,
    editAtIso: built.editIso,
    ...(withDrift ? { edit: (document, opts) => addCountedFlag(document, built.built.e4, 'RF-03', built.built.e3, opts) } : {}),
  });
}

describe('per-key transactions and the transaction clock', () => {
  // @spec RECUR-JOB-008
  it('stamps a case opened behind a held writer with the clock read when its transaction starts, not with ctx.now', async () => {
    const h = await startOnBuilt({ withDrift: true });
    try {
      const startIso = built.nextIso;
      const laterIso = new Date(Date.parse(startIso) + 5 * MINUTE_MS).toISOString();
      const blocker = blockWriter(h);
      await blocker.held;

      const runPromise = h.runJob({ kind: 'manual' });
      await realDelay(QUEUE_MS);
      // The run has read ctx.now; its key transaction waits for the writer.
      expect(h.caseFor(keys.blake03)).toBeUndefined();
      h.advance(5 * MINUTE_MS);
      await blocker.release();
      const status = await runPromise;

      expect(status.lastOutcome).toBe('changed');
      const { runId, result } = h.lastReconcileRun();
      expect(result.startedAtIso).toBe(startIso);

      const opened = h.caseFor(keys.blake03);
      expect(opened).toBeDefined();
      expect(opened.createdCause).toEqual({ kind: 'reconcile_job', jobRunId: runId });
      expect(opened.createdAtIso).toBe(laterIso);
      expect(opened.updatedAtIso).toBe(laterIso);
      expect(opened.requiredActionSetAtIso).toBe(laterIso);
      expect(opened.statusHistory[0].atIso).toBe(laterIso);
      expect(opened.tierChanges[0].atIso).toBe(laterIso);
      expect(opened.actionLog[0].atIso).toBe(laterIso);
      const [audit] = h.auditEventsFor(opened.id);
      expect(audit.action).toBe('recurrence_case.opened');
      expect(audit.atIso).toBe(laterIso);
      expect(opened.createdAtIso).not.toBe(result.startedAtIso);
    } finally {
      await h.close();
    }
  }, 60000);

  // @spec RECUR-JOB-009, RECUR-JOB-008
  it('lets an evaluation action commit between keys and re-derives the later keys from it, so the run writes no stale case', async () => {
    const h = await startOnBuilt();
    try {
      const caseIds = [h.caseFor(keys.avery02).id, h.caseFor(keys.avery03).id];
      const e2 = built.built.e2;
      const blocker = blockWriter(h);
      await blocker.held;

      // The run derives its keys now and queues its first key behind the held writer.
      const runPromise = h.runJob({ kind: 'manual' });
      await realDelay(QUEUE_MS);
      // The QA Lead's encounter correction of EV-2 queues behind it, ahead of every later key.
      const correction = h.act('qaLead', e2, 'correctEncounter', {
        encounterLocal: '2026-10-02T13:00',
        reason: 'The call log shows the call started at 13:00.',
      });
      await realDelay(QUEUE_MS * 2);
      await blocker.release();
      const [status, res] = await Promise.all([runPromise, correction]);

      expect(res.status).toBe(200);
      // Inline reconciliation in the correction re-dated EV-2's occurrence in both of Avery's cases.
      for (const caseId of caseIds) {
        const record = h.repo.get('recurrenceCases', caseId);
        expect(record.count).toBe(2);
        expect(record.status).toBe('open');
        const occurrence = record.occurrences.find((o) => o.evaluationId === e2);
        expect(occurrence.encounterAtIso).toBe('2026-10-02T17:00:00.000Z');
        expect(occurrence.encounterLocalDate).toBe('2026-10-02');
        // The job wrote nothing to the case: no key was reconciled against data older than its transaction.
        expect(h.auditEventsFor(caseId).filter((event) => event.source === 'job')).toEqual([]);
      }

      const { result } = h.lastReconcileRun();
      expect(result.keysScanned).toBe(3);
      expect(result.drift).toEqual([]);
      expect(result.casesOpened).toBe(0);
      expect(result.casesChanged).toBe(0);
      expect(result.errors).toEqual([]);
      expect(status.lastOutcome).toBe('ok');
    } finally {
      await h.close();
    }
  }, 60000);
});

describe('overlap guard', () => {
  // @spec RECUR-JOB-006
  it('skips a manual run requested during a run, and runs once more after the run when a recurrencePolicies commit trigger arrives during it', async () => {
    const h = await startOnBuilt({ withDrift: true });
    try {
      const policy = h.defaultPolicy();
      const blocker = blockWriter(h);
      await blocker.held;

      const firstRun = h.runJob({ kind: 'manual' });
      await realDelay(QUEUE_MS);

      const skipped = await h.runJob({ kind: 'manual' });
      expect(skipped.skippedOverlaps).toBe(1);
      expect(skipped.runs).toBe(0);

      const kept = await h.runJob({ kind: 'commit', changes: [{ collection: 'recurrencePolicies', id: policy.id, version: policy.version }] });
      expect(kept.skippedOverlaps).toBe(1);
      expect(kept.runs).toBe(0);

      await blocker.release();
      const first = await firstRun;
      expect(first.lastOutcome).toBe('changed');

      const status = await h.waitForRuns(2);
      expect(status.runs).toBe(2);
      expect(status.skippedOverlaps).toBe(1);
      await realDelay(500);
      expect(h.jobStatus().runs).toBe(2);

      const runs = h.reconcileRuns();
      expect(runs).toHaveLength(2);
      expect(runs[0].result.cause).toBe('reconcile_job');
      expect(runs[1].result.cause).toBe('policy_change');
      expect(runs[1].result.policies).toEqual([{ policyId: policy.id, programCode: null, revisionNumber: 1 }]);
      // The rerun found the case the first run opened already current.
      expect(runs[1].result.casesOpened).toBe(0);
      expect(h.casesFor(keys.blake03)).toHaveLength(1);
      expect(h.jobStatus().lastOutcome).toBe('ok');
    } finally {
      await h.close();
    }
  }, 60000);
});
