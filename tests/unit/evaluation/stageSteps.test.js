// @vitest-environment node
//
// buildStageSteps(evaluation, now), the pure UI function behind the
// evaluation page's stage stepper (sub-slice 3d, area D7): its return shape,
// the five fixed steps and their SLA stages, the current cycle after
// administrator reopenings, attempt binding (latest by startedAtIso, earlier
// cycle fallback), step states, badges, the three data error kinds, and a
// sweep over every record of DATA's seeded store (UI-PAGE-STEP-048).
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it
// unchanged to tests/unit/evaluation/, so the relative imports below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Stage
// Stepper: the return shape, the step table, Selection rules 1 to 5) and the
// UI-PAGE-STEP specs beside it, the SLA design (stage keys, attempt fields)
// and the EVAL record shape (src/domain/schemas/evaluation.js:
// administrativeReopenings, closure, reworkHistory, coachingHistory; a
// soft-deleted record carries a truthy `deleted`).
//
// Contract choices where the designs leave the detail open:
//   - Module: src/evaluation/stageSteps.js exports buildStageSteps (decision
//     G15 in docs/research/slice3/decisions-3.md). `now` is an ISO instant.
//   - Step keys are not named by the design, so steps are identified by their
//     position in the fixed order (UI-PAGE-STEP-004): 0 QAS scoring, 1 QA Lead
//     review, 2 Ops coaching, 3 QA Lead verification, 4 Closed.
//   - Cycles are numbered from 1 (the SLA attempts section's "Cycle {n}"): the
//     current cycle's number is the count of reopenings plus 1, and
//     earlierCycleCount is the count of reopenings.
//   - The Closed step of a closed record is drawn with a check icon
//     (UI-PAGE-STEP-037), so its state is `complete` or `current`; the design
//     does not name which.
//   - Attempts that share a startedAtIso (a restore continuation and its
//     withdrawn predecessor) are ordered by their stored position.
//
// Vitest project 'ui' in the node environment: no DOM is needed, and the
// seeded store is generated through the shared seed runner. Test data only.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildStageSteps } from '@/evaluation/stageSteps.js';
import { openAttemptOf } from '@/domain/sla.js';
import {
  attemptIdOf,
  buildEvaluation,
  buildOpenAttempt,
  deepFreeze,
} from '../../helpers/server/sla-close-fixtures.js';
import { ANCHOR_ISO, SEED_HOOK_TIMEOUT_MS, fullSeed } from '../../helpers/server/seed-runner.js';
import { evaluationsByStatus } from '../../helpers/server/seed-history-queries.js';

// ---------------------------------------------------------------------------
// Fixtures

const NOW = '2026-10-09T15:00:00.000Z';
const HOUR_MS = 60 * 60 * 1000;
const BASE_MS = Date.parse('2026-10-02T00:00:00.000Z');

/** An instant `h` hours after 2026-10-02T00:00Z. */
function at(h) {
  return new Date(BASE_MS + h * HOUR_MS).toISOString();
}

function plus(iso, hours) {
  return new Date(Date.parse(iso) + hours * HOUR_MS).toISOString();
}

const REASON_FOR_STAGE = Object.freeze({
  qas_submission: 'submitted',
  qas_rework: 'resubmitted',
  qa_lead_review: 'assigned_to_operations',
  ops_coaching: 'coaching_submitted',
  qa_lead_verification: 'coaching_accepted',
});

/**
 * A stored attempt of `stageType` started at `startedAtIso`; open when
 * `closedAtIso` is null, otherwise completed on time with `closureReason`.
 */
function attempt(n, stageType, startedAtIso, closedAtIso = null, extra = {}) {
  const closed = closedAtIso !== null;
  return buildOpenAttempt({
    n,
    stageType,
    startedAtIso,
    dueSoonAtIso: plus(startedAtIso, 24),
    deadlineIso: plus(startedAtIso, 48),
    followUpAtIso: plus(startedAtIso, 72),
    closedAtIso,
    closureKind: closed ? 'completed' : null,
    closureReason: closed ? REASON_FOR_STAGE[stageType] : null,
    outcome: closed ? 'compliant' : null,
    breachDocumentationStatus: closed ? 'not_required' : null,
    ...extra,
  });
}

function closure(kind, atIso) {
  return { id: 'HIS-01JA4M3Z8K00000000000000C1', kind, atIso, byUserId: 'USR-01JA4M3Z8K0000000000000001', comment: null };
}

function reopening(sequence, destination, reopenedAtIso, openedAttemptId) {
  return {
    id: `HIS-01JA4M3Z8K00000000000000R${sequence}`,
    sequence,
    reason: 'Reopened to correct the review decision.',
    destination,
    actorUserId: 'USR-01JA4M3Z8K0000000000000001',
    reopenedAtIso,
    priorStatus: 'closed',
    priorClosure: closure('not_escalated', at(20)),
    withdrawnAttemptId: null,
    openedAttemptId,
    createdVersionNumber: 2,
    withdrawnOpsUserId: null,
  };
}

function record({ status, attempts, closure: closed = null, administrativeReopenings = [], deleted = false }) {
  return buildEvaluation({ status, attempts, closure: closed, administrativeReopenings, deleted });
}

// The happy path: QAS submits Friday, the QA Lead assigns to Operations,
// Operations coaches, the QA Lead accepts.
const QAS = () => attempt(1, 'qas_submission', at(14), at(16));
const REVIEW = () => attempt(2, 'qa_lead_review', at(16), at(19));
const OPS = () => attempt(3, 'ops_coaching', at(19), at(40));
const VERIFY = () => attempt(4, 'qa_lead_verification', at(40), at(42));
const open = (a) => ({ ...a, closedAtIso: null, closureKind: null, closureReason: null, outcome: null, breachDocumentationStatus: null });

/** A never-reopened record in `status` with the attempts that status implies. */
function pathRecord(status) {
  switch (status) {
    case 'draft':
      return record({ status, attempts: [open(QAS())] });
    case 'submitted':
      return record({ status, attempts: [QAS(), open(REVIEW())] });
    case 'returned':
      return record({
        status,
        attempts: [QAS(), attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'returned_for_rework' }), attempt(5, 'qas_rework', at(19))],
      });
    case 'assigned_ops':
      return record({ status, attempts: [QAS(), REVIEW(), open(OPS())] });
    case 'coaching_delivered':
      return record({ status, attempts: [QAS(), REVIEW(), OPS(), open(VERIFY())] });
    case 'closed':
      return record({ status, attempts: [QAS(), REVIEW(), OPS(), VERIFY()], closure: closure('coaching_accepted', at(42)) });
    default:
      throw new Error(`no path record for ${status}`);
  }
}

/** Closed without escalation: QAS submitted, the QA Lead closed at review. */
function notEscalatedRecord() {
  return record({
    status: 'closed',
    attempts: [QAS(), attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'closed_not_escalated' })],
    closure: closure('not_escalated', at(19)),
  });
}

const STEP_COUNT = 5;
const QAS_STEP = 0;
const REVIEW_STEP = 1;
const OPS_STEP = 2;
const VERIFY_STEP = 3;
const CLOSED_STEP = 4;

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

// ---------------------------------------------------------------------------
// Signature, purity and shape

describe('buildStageSteps: signature and shape', () => {
  // @spec UI-PAGE-STEP-001
  it('reads only status, closure, deleted, slaAttempts and administrativeReopenings of the evaluation', () => {
    const allowed = ['status', 'closure', 'deleted', 'slaAttempts', 'administrativeReopenings'];
    for (const status of ['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed']) {
      const read = new Set();
      const proxy = new Proxy(structuredClone(pathRecord(status)), {
        get(target, key, receiver) {
          if (typeof key === 'string') read.add(key);
          return Reflect.get(target, key, receiver);
        },
      });
      buildStageSteps(proxy, NOW);
      expect([...read].filter((key) => !allowed.includes(key)), status).toEqual([]);
    }
  });

  // @spec UI-PAGE-STEP-001
  it('is pure: it leaves a frozen evaluation untouched and returns equal results for equal input', () => {
    const evaluation = deepFreeze(pathRecord('assigned_ops'));
    const before = structuredClone(evaluation);
    const first = buildStageSteps(evaluation, NOW);
    const second = buildStageSteps(evaluation, NOW);
    expect(second).toEqual(first);
    expect(evaluation).toEqual(before);
  });

  // @spec UI-PAGE-STEP-002
  it('returns { steps, cycle: { number, startedAtIso, reopeningId }, earlierCycleCount, error } with reopeningId and error null when not applicable', () => {
    const result = buildStageSteps(pathRecord('submitted'), NOW);
    expect(Object.keys(result).sort()).toEqual(['cycle', 'earlierCycleCount', 'error', 'steps']);
    expect(Object.keys(result.cycle).sort()).toEqual(['number', 'reopeningId', 'startedAtIso']);
    expect(result.cycle.reopeningId).toBeNull();
    expect(result.error).toBeNull();
    expect(Array.isArray(result.steps)).toBe(true);
  });

  // @spec UI-PAGE-STEP-003
  it('returns each step as { key, state, attemptId, fromEarlierCycle, badges: { reworkRounds, coachingReturns } }, attemptId null without an attempt', () => {
    const { steps } = buildStageSteps(pathRecord('submitted'), NOW);
    for (const step of steps) {
      expect(Object.keys(step).sort()).toEqual(['attemptId', 'badges', 'fromEarlierCycle', 'key', 'state']);
      expect(Object.keys(step.badges).sort()).toEqual(['coachingReturns', 'reworkRounds']);
      expect(typeof step.key).toBe('string');
      expect(typeof step.state).toBe('string');
      expect(typeof step.fromEarlierCycle).toBe('boolean');
    }
    // Ops coaching, verification and Closed have no attempt on a submitted record.
    expect(steps[OPS_STEP].attemptId).toBeNull();
    expect(steps[VERIFY_STEP].attemptId).toBeNull();
    expect(steps[CLOSED_STEP].attemptId).toBeNull();
  });

  // @spec UI-PAGE-STEP-004
  it('returns exactly five steps with distinct keys in the fixed order, whatever the status', () => {
    let keys = null;
    for (const status of ['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed']) {
      const { steps } = buildStageSteps(pathRecord(status), NOW);
      expect(steps).toHaveLength(STEP_COUNT);
      const these = steps.map((s) => s.key);
      expect(new Set(these).size).toBe(STEP_COUNT);
      if (keys === null) keys = these;
      expect(these, status).toEqual(keys);
    }
    // The order: each step binds the attempt of its own stage.
    const { steps } = buildStageSteps(pathRecord('closed'), NOW);
    expect(steps.map((s) => s.attemptId)).toEqual([attemptIdOf(1), attemptIdOf(2), attemptIdOf(3), attemptIdOf(4), null]);
  });
});

// ---------------------------------------------------------------------------
// Steps and their SLA stages

describe('buildStageSteps: SLA stages per step', () => {
  // @spec UI-PAGE-STEP-005
  it('binds both qas_submission and qas_rework attempts to the QAS scoring step', () => {
    const first = buildStageSteps(pathRecord('submitted'), NOW).steps[QAS_STEP];
    expect(first.attemptId).toBe(attemptIdOf(1));
    // After a return, the open qas_rework attempt is the QAS scoring step's.
    const returned = buildStageSteps(pathRecord('returned'), NOW).steps[QAS_STEP];
    expect(returned.attemptId).toBe(attemptIdOf(5));
    expect(returned.state).toBe('current');
  });

  // @spec UI-PAGE-STEP-006
  it('binds the qa_lead_review attempt to the QA Lead review step', () => {
    expect(buildStageSteps(pathRecord('submitted'), NOW).steps[REVIEW_STEP].attemptId).toBe(attemptIdOf(2));
  });

  // @spec UI-PAGE-STEP-007
  it('binds the ops_coaching attempt to the Ops coaching step', () => {
    expect(buildStageSteps(pathRecord('assigned_ops'), NOW).steps[OPS_STEP].attemptId).toBe(attemptIdOf(3));
  });

  // @spec UI-PAGE-STEP-008
  it('binds the qa_lead_verification attempt to the QA Lead verification step', () => {
    expect(buildStageSteps(pathRecord('coaching_delivered'), NOW).steps[VERIFY_STEP].attemptId).toBe(attemptIdOf(4));
  });

  // @spec UI-PAGE-STEP-009
  it('binds no SLA attempt to the Closed step, whatever the closure kind', () => {
    for (const evaluation of [pathRecord('closed'), notEscalatedRecord()]) {
      const closed = buildStageSteps(evaluation, NOW).steps[CLOSED_STEP];
      expect(closed.attemptId).toBeNull();
      expect(closed.fromEarlierCycle).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Badges

describe('buildStageSteps: badges', () => {
  // @spec UI-PAGE-STEP-010
  it('counts the rework rounds of the current cycle on the QAS scoring step', () => {
    const twice = record({
      status: 'returned',
      attempts: [
        QAS(),
        attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'returned_for_rework' }),
        attempt(5, 'qas_rework', at(19), at(21)),
        attempt(6, 'qa_lead_review', at(21), at(23), { closureReason: 'returned_for_rework' }),
        attempt(7, 'qas_rework', at(23)),
      ],
    });
    expect(buildStageSteps(twice, NOW).steps[QAS_STEP].badges.reworkRounds).toBe(2);
    expect(buildStageSteps(pathRecord('returned'), NOW).steps[QAS_STEP].badges.reworkRounds).toBe(1);
    expect(buildStageSteps(pathRecord('closed'), NOW).steps[QAS_STEP].badges.reworkRounds).toBe(0);
  });

  // @spec UI-PAGE-STEP-010, UI-PAGE-STEP-012
  it('leaves rework rounds of an earlier cycle out of the badge', () => {
    const reopenedAtIso = at(60);
    const evaluation = record({
      status: 'submitted',
      attempts: [
        QAS(),
        attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'returned_for_rework' }),
        attempt(5, 'qas_rework', at(19), at(21)),
        attempt(6, 'qa_lead_review', at(21), at(23), { closureReason: 'closed_not_escalated' }),
        attempt(8, 'qa_lead_review', reopenedAtIso),
      ],
      administrativeReopenings: [reopening(1, 'qa_lead_review', reopenedAtIso, attemptIdOf(8))],
    });
    expect(buildStageSteps(evaluation, NOW).steps[QAS_STEP].badges.reworkRounds).toBe(0);
  });

  // @spec UI-PAGE-STEP-011
  it('counts the coaching returns of the current cycle on the Ops coaching step', () => {
    const returnedOnce = record({
      status: 'assigned_ops',
      attempts: [
        QAS(),
        REVIEW(),
        OPS(),
        attempt(4, 'qa_lead_verification', at(40), at(42), { closureReason: 'coaching_returned' }),
        attempt(9, 'ops_coaching', at(42)),
      ],
    });
    const { steps } = buildStageSteps(returnedOnce, NOW);
    expect(steps[OPS_STEP].badges.coachingReturns).toBe(1);
    expect(steps[OPS_STEP].attemptId).toBe(attemptIdOf(9));
    expect(buildStageSteps(pathRecord('closed'), NOW).steps[OPS_STEP].badges.coachingReturns).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Cycles and attempt binding

/** Closed at review, then reopened to `destination` at each of `times`. */
function reopenedRecord(destination, times, status) {
  const attempts = [QAS(), attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'closed_not_escalated' })];
  const reopenings = [];
  times.forEach((reopenedAtIso, i) => {
    const n = 20 + i;
    const last = i === times.length - 1;
    const stage = destination === 'qas_rework' ? 'qas_rework' : 'qa_lead_review';
    attempts.push(last ? attempt(n, stage, reopenedAtIso) : attempt(n, stage, reopenedAtIso, plus(reopenedAtIso, 2), { closureReason: stage === 'qas_rework' ? 'resubmitted' : 'closed_not_escalated' }));
    reopenings.push(reopening(i + 1, destination, reopenedAtIso, attemptIdOf(n)));
  });
  return record({ status, attempts, administrativeReopenings: reopenings });
}

describe('buildStageSteps: cycles', () => {
  // @spec UI-PAGE-STEP-012
  it('takes the current cycle from the latest administrativeReopenings[].reopenedAtIso', () => {
    const evaluation = reopenedRecord('qa_lead_review', [at(60), at(90)], 'submitted');
    const result = buildStageSteps(evaluation, NOW);
    expect(result.cycle.startedAtIso).toBe(at(90));
    expect(result.cycle.reopeningId).toBe(evaluation.administrativeReopenings[1].id);
    expect(result.cycle.number).toBe(3);
    expect(result.earlierCycleCount).toBe(2);
    // The review step binds the open attempt opened by the latest reopening.
    expect(result.steps[REVIEW_STEP].attemptId).toBe(attemptIdOf(21));
  });

  // @spec UI-PAGE-STEP-012
  it('includes an attempt started exactly at the reopening instant in the current cycle', () => {
    const evaluation = reopenedRecord('qas_rework', [at(60)], 'returned');
    const { steps } = buildStageSteps(evaluation, NOW);
    expect(steps[QAS_STEP].attemptId).toBe(attemptIdOf(20));
    expect(steps[QAS_STEP].fromEarlierCycle).toBe(false);
    expect(steps[QAS_STEP].badges.reworkRounds).toBe(1);
  });

  // @spec UI-PAGE-STEP-013
  it('takes every attempt as the current cycle when the evaluation was never reopened', () => {
    const result = buildStageSteps(pathRecord('coaching_delivered'), NOW);
    expect(result.cycle.number).toBe(1);
    expect(result.cycle.reopeningId).toBeNull();
    expect(result.earlierCycleCount).toBe(0);
    expect(result.steps.slice(0, 4).map((s) => s.fromEarlierCycle)).toEqual([false, false, false, false]);
    expect(result.steps.slice(0, 4).map((s) => s.attemptId)).toEqual([attemptIdOf(1), attemptIdOf(2), attemptIdOf(3), attemptIdOf(4)]);
  });

  // @spec UI-PAGE-STEP-014
  it('draws no earlier cycle as steps and binds steps after the current one to no earlier-cycle attempt', () => {
    // A coaching-accepted record reopened back to QAS rework: review, coaching
    // and verification attempts exist only in the earlier cycle.
    const reopenedAtIso = at(60);
    const evaluation = record({
      status: 'returned',
      attempts: [QAS(), REVIEW(), OPS(), VERIFY(), attempt(20, 'qas_rework', reopenedAtIso)],
      administrativeReopenings: [reopening(1, 'qas_rework', reopenedAtIso, attemptIdOf(20))],
    });
    const { steps } = buildStageSteps(evaluation, NOW);
    expect(steps).toHaveLength(STEP_COUNT);
    for (const index of [REVIEW_STEP, OPS_STEP, VERIFY_STEP, CLOSED_STEP]) {
      expect(steps[index].attemptId, `step ${index}`).toBeNull();
      expect(steps[index].fromEarlierCycle, `step ${index}`).toBe(false);
      expect(steps[index].state, `step ${index}`).toBe('upcoming');
    }
  });

  // @spec UI-PAGE-STEP-016
  it('binds each step to the latest attempt of its stages by startedAtIso, not by stored order', () => {
    const earlier = attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'returned_for_rework' });
    const later = attempt(6, 'qa_lead_review', at(21), at(23), { closureReason: 'assigned_to_operations' });
    const rework = attempt(5, 'qas_rework', at(19), at(21));
    const evaluation = record({ status: 'assigned_ops', attempts: [later, rework, QAS(), earlier, open(attempt(3, 'ops_coaching', at(23)))] });
    const { steps } = buildStageSteps(evaluation, NOW);
    expect(steps[REVIEW_STEP].attemptId).toBe(attemptIdOf(6));
    expect(steps[QAS_STEP].attemptId).toBe(attemptIdOf(5));
  });

  // @spec UI-PAGE-STEP-017
  it('binds a step before the current one with no attempt in the cycle to the latest earlier-cycle attempt, fromEarlierCycle true', () => {
    // Earlier cycle: QAS submitted, returned once, resubmitted, closed at
    // review. Reopened to QA Lead review: no QAS attempt in this cycle.
    const reopenedAtIso = at(60);
    const evaluation = record({
      status: 'submitted',
      attempts: [
        QAS(),
        attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'returned_for_rework' }),
        attempt(5, 'qas_rework', at(19), at(21)),
        attempt(6, 'qa_lead_review', at(21), at(23), { closureReason: 'closed_not_escalated' }),
        attempt(20, 'qa_lead_review', reopenedAtIso),
      ],
      administrativeReopenings: [reopening(1, 'qa_lead_review', reopenedAtIso, attemptIdOf(20))],
    });
    const { steps } = buildStageSteps(evaluation, NOW);
    expect(steps[QAS_STEP].attemptId).toBe(attemptIdOf(5));
    expect(steps[QAS_STEP].fromEarlierCycle).toBe(true);
    expect(steps[QAS_STEP].state).toBe('complete');
    expect(steps[REVIEW_STEP].attemptId).toBe(attemptIdOf(20));
    expect(steps[REVIEW_STEP].fromEarlierCycle).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Current step and states

describe('buildStageSteps: current step from status', () => {
  const CASES = [
    { status: 'draft', index: QAS_STEP, attemptId: attemptIdOf(1) },
    { status: 'returned', index: QAS_STEP, attemptId: attemptIdOf(5) },
    { status: 'submitted', index: REVIEW_STEP, attemptId: attemptIdOf(2) },
    { status: 'assigned_ops', index: OPS_STEP, attemptId: attemptIdOf(3) },
    { status: 'coaching_delivered', index: VERIFY_STEP, attemptId: attemptIdOf(4) },
  ];
  for (const c of CASES) {
    // @spec UI-PAGE-STEP-019, UI-PAGE-STEP-020, UI-PAGE-STEP-021, UI-PAGE-STEP-022, UI-PAGE-STEP-027
    it(`takes step ${c.index} as current, with its open attempt, for status ${c.status}`, () => {
      const { steps, error } = buildStageSteps(pathRecord(c.status), NOW);
      expect(error).toBeNull();
      expect(steps.map((s) => s.state).filter((s) => s === 'current')).toHaveLength(1);
      expect(steps[c.index].state).toBe('current');
      expect(steps[c.index].attemptId).toBe(c.attemptId);
    });
  }

  // @spec UI-PAGE-STEP-023
  it('takes Closed as the current step of a closed record, every earlier step behind it', () => {
    const { steps, error } = buildStageSteps(pathRecord('closed'), NOW);
    expect(error).toBeNull();
    expect(['complete', 'current']).toContain(steps[CLOSED_STEP].state);
    expect(steps.slice(0, 4).map((s) => s.state)).toEqual(['complete', 'complete', 'complete', 'complete']);
    expect(steps.some((s) => s.state === 'upcoming')).toBe(false);
  });
});

describe('buildStageSteps: states', () => {
  // @spec UI-PAGE-STEP-024
  it('gives complete to each step before the current one that has a closed attempt', () => {
    const { steps } = buildStageSteps(pathRecord('coaching_delivered'), NOW);
    expect(steps.slice(0, 3).map((s) => s.state)).toEqual(['complete', 'complete', 'complete']);
    expect(steps.slice(0, 3).map((s) => s.attemptId)).toEqual([attemptIdOf(1), attemptIdOf(2), attemptIdOf(3)]);
  });

  // @spec UI-PAGE-STEP-027
  it('gives current to the status step bound to the open attempt, not to an older closed attempt of the same stage', () => {
    const { steps } = buildStageSteps(pathRecord('returned'), NOW);
    expect(steps[QAS_STEP].state).toBe('current');
    expect(steps[QAS_STEP].attemptId).toBe(openAttemptOf(pathRecord('returned')).id);
  });

  // @spec UI-PAGE-STEP-029
  it('gives not_started to the QAS scoring step of a draft with no SLA attempt, with no error', () => {
    const { steps, error } = buildStageSteps(record({ status: 'draft', attempts: [] }), NOW);
    expect(error).toBeNull();
    expect(steps[QAS_STEP].state).toBe('not_started');
    expect(steps[QAS_STEP].attemptId).toBeNull();
    expect(steps.slice(1).map((s) => s.state)).toEqual(['upcoming', 'upcoming', 'upcoming', 'upcoming']);
  });

  // @spec UI-PAGE-STEP-031
  it('gives withdrawn to the QAS scoring step of a soft-deleted draft, with no error', () => {
    const withdrawn = attempt(1, 'qas_submission', at(14), at(16), { closureKind: 'withdrawn', closureReason: 'draft_deleted', outcome: 'not_applicable' });
    const deleted = { atIso: at(16), byUserId: 'USR-01JA4M3Z8K0000000000000002', reason: 'Deleted by the assigned QAS.' };
    const { steps, error } = buildStageSteps(record({ status: 'draft', attempts: [withdrawn], deleted }), NOW);
    expect(error).toBeNull();
    expect(steps[QAS_STEP].state).toBe('withdrawn');
    expect(steps.slice(1).map((s) => s.state)).toEqual(['upcoming', 'upcoming', 'upcoming', 'upcoming']);
  });

  // @spec UI-PAGE-STEP-031
  it('gives withdrawn to a soft-deleted draft that never had an SLA attempt', () => {
    const deleted = { atIso: at(16), byUserId: 'USR-01JA4M3Z8K0000000000000002', reason: 'Deleted by the assigned QAS.' };
    const { steps, error } = buildStageSteps(record({ status: 'draft', attempts: [], deleted }), NOW);
    expect(error).toBeNull();
    expect(steps[QAS_STEP].state).toBe('withdrawn');
  });

  // @spec UI-PAGE-STEP-033
  it('gives upcoming, with no attempt, to every step after the current one', () => {
    const expected = {
      draft: [1, 2, 3, 4],
      submitted: [2, 3, 4],
      assigned_ops: [3, 4],
      coaching_delivered: [4],
    };
    for (const [status, after] of Object.entries(expected)) {
      const { steps } = buildStageSteps(pathRecord(status), NOW);
      for (const index of after) {
        expect(steps[index].state, `${status} step ${index}`).toBe('upcoming');
        expect(steps[index].attemptId, `${status} step ${index}`).toBeNull();
      }
    }
  });

  // @spec UI-PAGE-STEP-035
  it('gives skipped to Ops coaching and QA Lead verification of a record closed not escalated', () => {
    const { steps, error } = buildStageSteps(notEscalatedRecord(), NOW);
    expect(error).toBeNull();
    expect(steps[OPS_STEP].state).toBe('skipped');
    expect(steps[VERIFY_STEP].state).toBe('skipped');
    expect(steps[QAS_STEP].state).toBe('complete');
    expect(steps[REVIEW_STEP].state).toBe('complete');
  });

  // @spec UI-PAGE-STEP-035, UI-PAGE-STEP-024
  it('keeps coaching and verification complete on a record closed with coaching accepted', () => {
    const { steps } = buildStageSteps(pathRecord('closed'), NOW);
    expect(steps[OPS_STEP].state).toBe('complete');
    expect(steps[VERIFY_STEP].state).toBe('complete');
  });
});

// ---------------------------------------------------------------------------
// Data errors

describe('buildStageSteps: data errors', () => {
  // @spec UI-PAGE-STEP-038
  it('returns multiple_open_attempts with the open attempts\' IDs when more than one attempt is open', () => {
    const evaluation = record({ status: 'submitted', attempts: [QAS(), open(REVIEW()), open(attempt(3, 'ops_coaching', at(19)))] });
    const { error } = buildStageSteps(evaluation, NOW);
    expect(error).not.toBeNull();
    expect(error.kind).toBe('multiple_open_attempts');
    expect([...error.attemptIds].sort()).toEqual([attemptIdOf(2), attemptIdOf(3)].sort());
  });

  // @spec UI-PAGE-STEP-039
  it('returns missing_attempt with empty attemptIds when the status stage has no open attempt', () => {
    const cases = [
      record({ status: 'submitted', attempts: [QAS()] }),
      record({ status: 'assigned_ops', attempts: [QAS(), REVIEW()] }),
      record({ status: 'coaching_delivered', attempts: [QAS(), REVIEW(), OPS()] }),
      record({ status: 'returned', attempts: [QAS(), attempt(2, 'qa_lead_review', at(16), at(19), { closureReason: 'returned_for_rework' })] }),
      // A draft whose SLA started (it has an attempt) but none is open.
      record({ status: 'draft', attempts: [QAS()] }),
    ];
    for (const evaluation of cases) {
      const { error } = buildStageSteps(evaluation, NOW);
      expect(error, evaluation.status).not.toBeNull();
      expect(error.kind, evaluation.status).toBe('missing_attempt');
      expect(error.attemptIds, evaluation.status).toEqual([]);
    }
  });

  // @spec UI-PAGE-STEP-039
  it('returns missing_attempt when the open attempt belongs to another step\'s stage', () => {
    const { error } = buildStageSteps(record({ status: 'assigned_ops', attempts: [QAS(), open(REVIEW())] }), NOW);
    expect(error?.kind).toBe('missing_attempt');
    expect(error.attemptIds).toEqual([]);
  });

  // @spec UI-PAGE-STEP-039
  it('returns no error for a draft without an encounter date-time or a soft-deleted draft', () => {
    const deleted = { atIso: at(16), byUserId: 'USR-01JA4M3Z8K0000000000000002', reason: 'Deleted by the assigned QAS.' };
    const withdrawn = attempt(1, 'qas_submission', at(14), at(16), { closureKind: 'withdrawn', closureReason: 'draft_deleted', outcome: 'not_applicable' });
    expect(buildStageSteps(record({ status: 'draft', attempts: [] }), NOW).error).toBeNull();
    expect(buildStageSteps(record({ status: 'draft', attempts: [withdrawn], deleted }), NOW).error).toBeNull();
  });

  // @spec UI-PAGE-STEP-040
  it('returns missing_closure for a closed record without closure', () => {
    const evaluation = { ...pathRecord('closed'), closure: null };
    const { error } = buildStageSteps(evaluation, NOW);
    expect(error).not.toBeNull();
    expect(error.kind).toBe('missing_closure');
    expect(Array.isArray(error.attemptIds)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
/** @spec UI-PAGE-STEP-048 DATA's seed scenarios: the sweep below covers every seeded record shape. */

const CURRENT_INDEX = Object.freeze({ draft: 0, returned: 0, submitted: 1, assigned_ops: 2, coaching_delivered: 3, closed: 4 });
const STEP_STAGES = Object.freeze([['qas_submission', 'qas_rework'], ['qa_lead_review'], ['ops_coaching'], ['qa_lead_verification'], []]);

const ms = (iso) => Date.parse(iso);

function latestReopeningOf(evaluation) {
  const list = [...(evaluation.administrativeReopenings ?? [])];
  list.sort((a, b) => ms(a.reopenedAtIso) - ms(b.reopenedAtIso));
  return list.at(-1) ?? null;
}

/** The latest of `attempts` by startedAtIso; a tie goes to the later stored attempt. */
function latestOf(attempts) {
  let best = null;
  for (const a of attempts) if (best === null || ms(a.startedAtIso) >= ms(best.startedAtIso)) best = a;
  return best;
}

/**
 * The stepper a seeded record should produce, from the design's selection
 * rules applied to the stored record. Fields the design leaves open are left
 * out (undefined).
 */
function expectedSteps(evaluation) {
  const reopening = latestReopeningOf(evaluation);
  const cycleStart = reopening ? ms(reopening.reopenedAtIso) : -Infinity;
  const attempts = evaluation.slaAttempts ?? [];
  const inCycle = (a) => ms(a.startedAtIso) >= cycleStart;
  const current = CURRENT_INDEX[evaluation.status];
  const openAttempt = openAttemptOf(evaluation);
  const notEscalated = evaluation.status === 'closed' && evaluation.closure?.kind === 'not_escalated';
  const reworkRounds = (evaluation.reworkHistory ?? []).filter((r) => r.kind === 'returned' && ms(r.returnedAtIso) >= cycleStart).length;
  const coachingReturns = (evaluation.coachingHistory ?? []).filter((c) => c.endedKind === 'returned_to_operations' && ms(c.endedAtIso) >= cycleStart).length;

  return STEP_STAGES.map((stages, index) => {
    const own = attempts.filter((a) => stages.includes(a.stageType));
    const cycleAttempt = latestOf(own.filter(inCycle));
    const earlierAttempt = latestOf(own.filter((a) => !inCycle(a)));
    const step = { index };
    if (index === QAS_STEP) step.reworkRounds = reworkRounds;
    if (index === OPS_STEP) step.coachingReturns = coachingReturns;
    if (index === CLOSED_STEP) {
      step.attemptId = null;
      if (evaluation.status === 'closed') step.states = ['complete', 'current'];
      else step.states = ['upcoming'];
      return step;
    }
    if (index === QAS_STEP && evaluation.deleted) {
      step.states = ['withdrawn'];
      return step;
    }
    if (index === QAS_STEP && evaluation.status === 'draft' && attempts.length === 0) {
      step.states = ['not_started'];
      step.attemptId = null;
      return step;
    }
    if (index < current) {
      if (notEscalated && (index === OPS_STEP || index === VERIFY_STEP)) {
        step.states = ['skipped'];
        return step;
      }
      step.states = ['complete'];
      if (cycleAttempt) {
        step.attemptId = cycleAttempt.id;
        step.fromEarlierCycle = false;
      } else {
        step.attemptId = earlierAttempt?.id ?? null;
        step.fromEarlierCycle = Boolean(earlierAttempt);
      }
      return step;
    }
    if (index === current) {
      step.states = ['current'];
      step.attemptId = openAttempt?.id ?? null;
      step.fromEarlierCycle = false;
      return step;
    }
    step.states = ['upcoming'];
    step.attemptId = null;
    step.fromEarlierCycle = false;
    return step;
  });
}

function checkAgainstSeed(evaluation, result) {
  const label = `${evaluation.id} (${evaluation.status}${evaluation.deleted ? ', deleted' : ''})`;
  expect(result.error, label).toBeNull();
  expect(result.steps, label).toHaveLength(STEP_COUNT);
  const reopenings = evaluation.administrativeReopenings ?? [];
  const latest = latestReopeningOf(evaluation);
  expect(result.earlierCycleCount, label).toBe(reopenings.length);
  expect(result.cycle.number, label).toBe(reopenings.length + 1);
  expect(result.cycle.reopeningId, label).toBe(latest ? latest.id : null);
  if (latest) expect(result.cycle.startedAtIso, label).toBe(latest.reopenedAtIso);
  for (const want of expectedSteps(evaluation)) {
    const got = result.steps[want.index];
    const where = `${label} step ${want.index}`;
    expect(want.states, `${where} state ${got.state}`).toContain(got.state);
    if ('attemptId' in want) expect(got.attemptId, where).toBe(want.attemptId);
    if ('fromEarlierCycle' in want) expect(got.fromEarlierCycle, where).toBe(want.fromEarlierCycle);
    if ('reworkRounds' in want) expect(got.badges.reworkRounds, where).toBe(want.reworkRounds);
    if ('coachingReturns' in want) expect(got.badges.coachingReturns, where).toBe(want.coachingReturns);
  }
}

describe('buildStageSteps over DATA\'s seed scenarios', () => {
  let doc;
  let evaluations;

  beforeAll(async () => {
    doc = (await fullSeed()).document;
    evaluations = evaluationsByStatus(doc);
  }, SEED_HOOK_TIMEOUT_MS);

  const returnedRounds = (e) => (e.reworkHistory ?? []).filter((r) => r.kind === 'returned' && r.source === 'qa_lead_return').length;

  /** The seeded records of each scenario the spec names; each must exist. */
  function scenarios() {
    const live = evaluations.filter((e) => !e.deleted);
    return {
      draft: live.filter((e) => e.status === 'draft'),
      returned: live.filter((e) => e.status === 'returned'),
      submitted: live.filter((e) => e.status === 'submitted'),
      assigned_ops: live.filter((e) => e.status === 'assigned_ops'),
      coaching_delivered: live.filter((e) => e.status === 'coaching_delivered'),
      closed: live.filter((e) => e.status === 'closed'),
      'one rework round': evaluations.filter((e) => returnedRounds(e) === 1),
      'two rework rounds': evaluations.filter((e) => returnedRounds(e) === 2),
      'coaching returns': evaluations.filter((e) => (e.coachingHistory ?? []).some((c) => c.endedKind === 'returned_to_operations')),
      'reopened to QA Lead review': evaluations.filter((e) => (e.administrativeReopenings ?? []).some((r) => r.destination === 'qa_lead_review')),
      'reopened to QAS rework': evaluations.filter((e) => (e.administrativeReopenings ?? []).some((r) => r.destination === 'qas_rework')),
      'deleted draft': evaluations.filter((e) => e.deleted),
      'restored draft': evaluations.filter((e) => (e.slaAttempts ?? []).some((a) => a.startBasis === 'restore_continuation')),
      'encounter correction': evaluations.filter((e) => (e.encounterCorrectionHistory ?? []).length > 0),
      'Care Navigator correction': evaluations.filter((e) => (e.careNavigatorCorrectionHistory ?? []).length > 0),
    };
  }

  // @spec UI-PAGE-STEP-048
  it('finds every scenario the spec names in the seeded store', () => {
    for (const [name, records] of Object.entries(scenarios())) {
      expect(records.length, name).toBeGreaterThan(0);
    }
  });

  // @spec UI-PAGE-STEP-048
  it('builds each scenario\'s steps by the selection rules, with no error', () => {
    for (const [name, records] of Object.entries(scenarios())) {
      for (const evaluation of records) {
        const result = buildStageSteps(evaluation, ANCHOR_ISO);
        expect(result, name).toBeTruthy();
        checkAgainstSeed(evaluation, result);
      }
    }
  });

  // @spec UI-PAGE-STEP-048
  it('builds every seeded evaluation without an error and without console.error', () => {
    for (const evaluation of evaluations) checkAgainstSeed(evaluation, buildStageSteps(evaluation, ANCHOR_ISO));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-PAGE-STEP-048, UI-PAGE-STEP-017, UI-PAGE-STEP-012
  it('binds QAS scoring to the earlier cycle after a reopening to QA Lead review, and to the new rework after a reopening to QAS rework', () => {
    const toReview = scenarios()['reopened to QA Lead review'];
    for (const evaluation of toReview) {
      const { steps } = buildStageSteps(evaluation, ANCHOR_ISO);
      expect(steps[QAS_STEP].fromEarlierCycle, evaluation.id).toBe(true);
      expect(steps[QAS_STEP].state, evaluation.id).toBe('complete');
    }
    const toRework = scenarios()['reopened to QAS rework'];
    for (const evaluation of toRework) {
      const { steps } = buildStageSteps(evaluation, ANCHOR_ISO);
      expect(steps[QAS_STEP].fromEarlierCycle, evaluation.id).toBe(false);
      expect(steps[QAS_STEP].badges.reworkRounds, evaluation.id).toBeGreaterThanOrEqual(1);
    }
  });

  // @spec UI-PAGE-STEP-048, UI-PAGE-STEP-010, UI-PAGE-STEP-011
  it('counts two rework rounds and the coaching returns on the seeded records that have them', () => {
    for (const evaluation of scenarios()['two rework rounds'].filter((e) => (e.administrativeReopenings ?? []).length === 0)) {
      expect(buildStageSteps(evaluation, ANCHOR_ISO).steps[QAS_STEP].badges.reworkRounds, evaluation.id).toBe(2);
    }
    for (const evaluation of scenarios()['coaching returns'].filter((e) => (e.administrativeReopenings ?? []).length === 0)) {
      expect(buildStageSteps(evaluation, ANCHOR_ISO).steps[OPS_STEP].badges.coachingReturns, evaluation.id).toBeGreaterThanOrEqual(1);
    }
  });

  // @spec UI-PAGE-STEP-048, UI-PAGE-STEP-027
  it('binds a restored draft\'s QAS scoring step to the open restore continuation', () => {
    for (const evaluation of scenarios()['restored draft']) {
      const { steps } = buildStageSteps(evaluation, ANCHOR_ISO);
      expect(steps[QAS_STEP].state, evaluation.id).toBe('current');
      expect(steps[QAS_STEP].attemptId, evaluation.id).toBe(openAttemptOf(evaluation).id);
    }
  });

  // @spec UI-PAGE-STEP-048, UI-PAGE-STEP-031
  it('gives the seeded deleted draft a withdrawn QAS scoring step', () => {
    for (const evaluation of scenarios()['deleted draft']) {
      expect(buildStageSteps(evaluation, ANCHOR_ISO).steps[QAS_STEP].state, evaluation.id).toBe('withdrawn');
    }
  });
});
