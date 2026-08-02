// Closing and withdrawing SLA attempts in the shared domain module
// (src/domain/sla.js, sub-slice 2d): `closeOpenAttempt(evaluation, { atIso,
// closureReason, actorUserId, breach, activeCategories })` and
// `withdrawOpenAttempt(evaluation, { ... })`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Attempt Model: `closedAtIso`, `closureKind`, `closureReason` and
//     `closedByUserId` set once at close; the ten `closureReason` keys;
//     `outcome` stored at close and null while open; `breachedAtIso` the
//     deadline when noncompliant, otherwise null; `breach` and
//     `breachDocumentationStatus` set at close;
//   - Closing an attempt: `completed` when the stage's work is done,
//     `withdrawn` when an action ends the stage without completing it;
//   - Interfaces, Shared domain functions: the lifecycle functions return a
//     new evaluation object and never change their input; IDs and time
//     arrive from the caller.
//
// The anchor attempt (tests/helpers/server/sla-close-fixtures.js) has
// deadlineIso 2026-10-06T14:00:00.000Z.
//
// Contract choices where no design fixes the detail:
//   - Each closure reason is exercised on an attempt of the stage that reason
//     ends (COMPLETION_REASON_STAGE, WITHDRAWAL_REASON_STAGE), so no test
//     depends on whether a reason is checked against the stage.
//   - An unknown closure reason, or a close when no attempt is open, throws
//     (the error type is not fixed by any design).
//
// The action-level halves (EVAL actions choosing the closure kind and reason)
// belong to sub-slice 2e and re-cite SLA-OUTCOME-007 and 008.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { CLOSURE_REASONS as PRODUCTION_CLOSURE_REASONS, closeOpenAttempt, withdrawOpenAttempt } from '../../src/domain/sla.js';
import { slaAttemptSchema } from '../../src/domain/schemas/sla.js';

import {
  ACTIVE_CATEGORIES,
  ANCHOR,
  CATEGORY,
  CLOSURE_REASONS,
  COMPLETION_REASON_STAGE,
  USERS,
  WITHDRAWAL_REASON_STAGE,
  anchorEvaluation,
  attemptById,
  buildOpenAttempt,
  attemptIdOf,
  deepFreeze,
  evaluationWithOpenStage,
  snapshotOf,
  thrownBy,
  validBreach,
} from '../helpers/server/sla-close-fixtures.js';

const ANCHOR_ID = attemptIdOf(1);

/** The ten closureReason keys of the SLA Attempt Model, sorted. */
const DESIGN_CLOSURE_REASONS = [
  'submitted',
  'resubmitted',
  'closed_not_escalated',
  'returned_for_rework',
  'assigned_to_operations',
  'coaching_submitted',
  'coaching_returned',
  'coaching_accepted',
  'reopened_by_admin',
  'draft_deleted',
].sort();

function close(evaluation, options = {}) {
  return closeOpenAttempt(evaluation, {
    atIso: ANCHOR.onTimeIso,
    closureReason: 'submitted',
    actorUserId: USERS.qas.id,
    breach: null,
    activeCategories: ACTIVE_CATEGORIES,
    ...options,
  });
}

function withdraw(evaluation, options = {}) {
  return withdrawOpenAttempt(evaluation, {
    atIso: ANCHOR.onTimeIso,
    closureReason: 'draft_deleted',
    actorUserId: USERS.admin.id,
    breach: null,
    activeCategories: ACTIVE_CATEGORIES,
    ...options,
  });
}

describe('closeOpenAttempt and withdrawOpenAttempt: closure fields', () => {
  // @spec SLA-ATTEMPT-010, SLA-OUTCOME-007
  it('closeOpenAttempt sets closedAtIso, closureKind completed, closureReason and closedByUserId', () => {
    const next = close(anchorEvaluation(), { atIso: ANCHOR.onTimeIso, closureReason: 'submitted', actorUserId: USERS.qas.id });
    const closed = attemptById(next, ANCHOR_ID);
    expect(closed.closedAtIso).toBe('2026-10-05T21:00:00.000Z');
    expect(closed.closureKind).toBe('completed');
    expect(closed.closureReason).toBe('submitted');
    expect(closed.closedByUserId).toBe(USERS.qas.id);
  });

  // @spec SLA-ATTEMPT-010, SLA-OUTCOME-008
  it('withdrawOpenAttempt sets closedAtIso, closureKind withdrawn, closureReason and closedByUserId', () => {
    const next = withdraw(anchorEvaluation(), { atIso: ANCHOR.onTimeIso, closureReason: 'draft_deleted', actorUserId: USERS.admin.id });
    const closed = attemptById(next, ANCHOR_ID);
    expect(closed.closedAtIso).toBe('2026-10-05T21:00:00.000Z');
    expect(closed.closureKind).toBe('withdrawn');
    expect(closed.closureReason).toBe('draft_deleted');
    expect(closed.closedByUserId).toBe(USERS.admin.id);
  });

  // @spec SLA-ATTEMPT-010
  it('returns a new evaluation and leaves the input evaluation unchanged', () => {
    const input = deepFreeze(anchorEvaluation());
    const before = snapshotOf(input);
    const next = close(input);
    expect(next).not.toBe(input);
    expect(snapshotOf(input)).toEqual(before);
    expect(attemptById(input, ANCHOR_ID).closedAtIso).toBeNull();
    expect(attemptById(next, ANCHOR_ID).closedAtIso).toBe(ANCHOR.onTimeIso);
  });

  // @spec SLA-ATTEMPT-010
  it('sets the closure fields once: a closed attempt cannot be closed or withdrawn again', () => {
    const closedOnce = deepFreeze(close(anchorEvaluation(), { atIso: ANCHOR.onTimeIso, closureReason: 'submitted' }));
    expect(() => close(closedOnce, { atIso: ANCHOR.lateIso, closureReason: 'resubmitted', breach: validBreach() })).toThrow();
    expect(() => withdraw(closedOnce, { atIso: ANCHOR.lateIso, breach: validBreach() })).toThrow();
    const attempt = attemptById(closedOnce, ANCHOR_ID);
    expect(attempt.closedAtIso).toBe(ANCHOR.onTimeIso);
    expect(attempt.closureKind).toBe('completed');
    expect(attempt.closureReason).toBe('submitted');
    expect(attempt.closedByUserId).toBe(USERS.qas.id);
  });

  // @spec SLA-ATTEMPT-010
  it('closes the one open attempt and leaves the closed attempts of the evaluation unchanged', () => {
    const first = close(anchorEvaluation(), { closureReason: 'submitted' });
    const closedFirst = snapshotOf(attemptById(first, ANCHOR_ID));
    const open = buildOpenAttempt({ n: 2, stageType: 'qa_lead_review' });
    const evaluation = deepFreeze({ ...first, status: 'submitted', slaAttempts: [attemptById(first, ANCHOR_ID), open] });
    const next = close(evaluation, { atIso: ANCHOR.onTimeIso, closureReason: 'closed_not_escalated', actorUserId: USERS.qaLead.id });
    expect(snapshotOf(attemptById(next, ANCHOR_ID))).toEqual(closedFirst);
    expect(attemptById(next, attemptIdOf(2)).closureReason).toBe('closed_not_escalated');
    expect(next.slaAttempts).toHaveLength(2);
  });
});

describe('closure reasons', () => {
  // @spec SLA-ATTEMPT-011
  it('has exactly the ten closure reason keys in the fixtures', () => {
    expect([...CLOSURE_REASONS].sort()).toEqual(DESIGN_CLOSURE_REASONS);
  });

  // @spec SLA-ATTEMPT-011
  it('the production closure reason list and the attempt schema enum are exactly the ten keys', () => {
    expect([...PRODUCTION_CLOSURE_REASONS].sort()).toEqual(DESIGN_CLOSURE_REASONS);
    expect(PRODUCTION_CLOSURE_REASONS).toHaveLength(10);
    expect([...slaAttemptSchema.shape.closureReason.unwrap().options].sort()).toEqual(DESIGN_CLOSURE_REASONS);
  });

  for (const [reason, stageType] of Object.entries(COMPLETION_REASON_STAGE)) {
    // @spec SLA-ATTEMPT-011, SLA-OUTCOME-007
    it(`closeOpenAttempt stores closureReason ${reason} on a ${stageType} attempt with closureKind completed`, () => {
      const next = close(evaluationWithOpenStage(stageType), { closureReason: reason, actorUserId: USERS.qaLead.id });
      const closed = attemptById(next, ANCHOR_ID);
      expect(closed.closureReason).toBe(reason);
      expect(closed.closureKind).toBe('completed');
    });
  }

  for (const [reason, stageType] of Object.entries(WITHDRAWAL_REASON_STAGE)) {
    // @spec SLA-ATTEMPT-011, SLA-OUTCOME-008
    it(`withdrawOpenAttempt stores closureReason ${reason} on a ${stageType} attempt with closureKind withdrawn`, () => {
      const next = withdraw(evaluationWithOpenStage(stageType), { closureReason: reason, actorUserId: USERS.admin.id });
      const closed = attemptById(next, ANCHOR_ID);
      expect(closed.closureReason).toBe(reason);
      expect(closed.closureKind).toBe('withdrawn');
    });
  }

  // @spec SLA-ATTEMPT-011
  it('rejects a closure reason outside the ten keys and leaves the attempt open', () => {
    const input = deepFreeze(anchorEvaluation());
    expect(() => close(input, { closureReason: 'reviewed' })).toThrow();
    expect(() => close(input, { closureReason: 'Submitted' })).toThrow();
    expect(() => withdraw(input, { closureReason: 'deleted' })).toThrow();
    expect(attemptById(input, ANCHOR_ID).closedAtIso).toBeNull();
  });
});

describe('stored outcome, breach instant and documentation status', () => {
  // @spec SLA-ATTEMPT-012
  it('keeps the stored outcome null while the attempt is open and stores it at close', () => {
    const open = anchorEvaluation();
    expect(attemptById(open, ANCHOR_ID).outcome).toBeNull();
    expect(attemptById(close(open, { atIso: ANCHOR.onTimeIso }), ANCHOR_ID).outcome).toBe('compliant');
    expect(attemptById(withdraw(open, { atIso: ANCHOR.onTimeIso }), ANCHOR_ID).outcome).toBe('not_applicable');
    expect(attemptById(close(open, { atIso: ANCHOR.lateIso, breach: validBreach() }), ANCHOR_ID).outcome).toBe('noncompliant');
  });

  // @spec SLA-ATTEMPT-014, SLA-ATTEMPT-019, SLA-ATTEMPT-015
  it('a completion at the deadline closes compliant with breachedAtIso null, breach null and not_required', () => {
    const closed = attemptById(close(anchorEvaluation(), { atIso: ANCHOR.deadlineIso }), ANCHOR_ID);
    expect(closed.outcome).toBe('compliant');
    expect(closed.breachedAtIso).toBeNull();
    expect(closed.breach).toBeNull();
    expect(closed.breachDocumentationStatus).toBe('not_required');
  });

  // @spec SLA-ATTEMPT-014, SLA-ATTEMPT-019, SLA-ATTEMPT-015
  it('a withdrawal before the deadline closes not_applicable with breachedAtIso null, breach null and not_required', () => {
    const closed = attemptById(withdraw(anchorEvaluation(), { atIso: ANCHOR.onTimeIso }), ANCHOR_ID);
    expect(closed.outcome).toBe('not_applicable');
    expect(closed.breachedAtIso).toBeNull();
    expect(closed.breach).toBeNull();
    expect(closed.breachDocumentationStatus).toBe('not_required');
  });

  // @spec SLA-ATTEMPT-013, SLA-ATTEMPT-015
  it('a late completion closes noncompliant with breachedAtIso equal to deadlineIso and documented', () => {
    const closed = attemptById(
      close(anchorEvaluation(), { atIso: ANCHOR.muchLaterIso, closureReason: 'submitted', breach: validBreach() }),
      ANCHOR_ID,
    );
    expect(closed.outcome).toBe('noncompliant');
    expect(closed.breachedAtIso).toBe('2026-10-06T14:00:00.000Z');
    expect(closed.breachDocumentationStatus).toBe('documented');
    expect(closed.breach.breachCategoryId).toBe(CATEGORY.workload.id);
  });

  // @spec SLA-ATTEMPT-013, SLA-ATTEMPT-015
  it('a late withdrawal closes noncompliant with breachedAtIso equal to deadlineIso and documented', () => {
    const closed = attemptById(
      withdraw(anchorEvaluation(), { atIso: ANCHOR.lateIso, closureReason: 'draft_deleted', breach: validBreach() }),
      ANCHOR_ID,
    );
    expect(closed.outcome).toBe('noncompliant');
    expect(closed.closureKind).toBe('withdrawn');
    expect(closed.breachedAtIso).toBe(ANCHOR.deadlineIso);
    expect(closed.breachDocumentationStatus).toBe('documented');
  });

  // @spec SLA-ATTEMPT-015
  it('stores breachDocumentationStatus from the three keys only', () => {
    const statuses = [
      attemptById(close(anchorEvaluation(), { atIso: ANCHOR.deadlineIso }), ANCHOR_ID),
      attemptById(withdraw(anchorEvaluation(), { atIso: ANCHOR.onTimeIso }), ANCHOR_ID),
      attemptById(close(anchorEvaluation(), { atIso: ANCHOR.justLateIso, breach: validBreach() }), ANCHOR_ID),
    ].map((a) => a.breachDocumentationStatus);
    expect(statuses).toEqual(['not_required', 'not_required', 'documented']);
  });

  // @spec SLA-ATTEMPT-010, SLA-ATTEMPT-012
  it('leaves the frozen timing of the attempt unchanged when it closes', () => {
    const open = attemptById(anchorEvaluation(), ANCHOR_ID);
    const closed = attemptById(close(anchorEvaluation(), { atIso: ANCHOR.lateIso, breach: validBreach() }), ANCHOR_ID);
    for (const key of [
      'id',
      'programCode',
      'stageType',
      'attemptNumber',
      'startedAtIso',
      'startBasis',
      'allowanceBusinessHours',
      'deadlineIso',
      'dueSoonAtIso',
      'followUpAtIso',
      'calendarSnapshot',
      'slaConfigRevisionSnapshot',
      'alertPolicySnapshot',
      'continuesAttemptId',
      'chainRootAttemptId',
    ]) {
      expect(closed[key]).toEqual(open[key]);
    }
  });
});
