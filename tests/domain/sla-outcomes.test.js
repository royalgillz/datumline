// SLA attempt outcomes in the shared domain module (src/domain/sla.js,
// sub-slice 2d): the pure `slaAttemptOutcome(attempt, now)`, the outcome
// `closeOpenAttempt` and `withdrawOpenAttempt` store, the breach instant, and
// `breachRequirement(evaluation, now)` deciding from the time it is given.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Attempt
// Lifecycle and Outcomes ("Outcome rules": closed returns the stored
// outcome; open is `noncompliant` when `now > deadlineIso`, else `pending`;
// at close, `completed` at or before the deadline gives `compliant`,
// `withdrawn` at or before it gives `not_applicable`, anything after it
// gives `noncompliant`; the breach instant is `deadlineIso`, independent of
// when a scan or a page noticed it), Breach Documentation ("required when an
// action closes an attempt whose outcome at the server's action time is
// `noncompliant`") and the data-platform design's purity rules (no ambient
// clock: time arrives as an explicit `now`).
//
// The anchor attempt (tests/helpers/server/sla-close-fixtures.js) has
// deadlineIso 2026-10-06T14:00:00.000Z.
//
// Contract choices where no design fixes the detail:
//   - `now` is passed as an ISO instant string.
//   - `breachRequirement(evaluation, now)` is asserted only for truthiness
//     (required) and falsiness (not required); its exact return shape (a
//     boolean or a details object) is not fixed by the SLA design.
//
// Test data only. Vitest project 'server' (node environment).

import { afterEach, describe, expect, it, vi } from 'vitest';

import { breachRequirement, closeOpenAttempt, slaAttemptOutcome, withdrawOpenAttempt } from '../../src/domain/sla.js';

import {
  ACTIVE_CATEGORIES,
  ANCHOR,
  USERS,
  anchorEvaluation,
  attemptById,
  attemptIdOf,
  buildOpenAttempt,
  deepFreeze,
  snapshotOf,
  storedBreach,
  validBreach,
} from '../helpers/server/sla-close-fixtures.js';

const ANCHOR_ID = attemptIdOf(1);

afterEach(() => {
  vi.useRealTimers();
});

function closeAt(atIso, extra = {}) {
  return attemptById(
    closeOpenAttempt(anchorEvaluation(), {
      atIso,
      closureReason: 'submitted',
      actorUserId: USERS.qas.id,
      breach: null,
      activeCategories: ACTIVE_CATEGORIES,
      ...extra,
    }),
    ANCHOR_ID,
  );
}

function withdrawAt(atIso, extra = {}) {
  return attemptById(
    withdrawOpenAttempt(anchorEvaluation(), {
      atIso,
      closureReason: 'draft_deleted',
      actorUserId: USERS.admin.id,
      breach: null,
      activeCategories: ACTIVE_CATEGORIES,
      ...extra,
    }),
    ANCHOR_ID,
  );
}

/** A closed attempt record as stored. */
function closedAttempt(overrides) {
  return buildOpenAttempt({
    closedAtIso: ANCHOR.onTimeIso,
    closureKind: 'completed',
    closureReason: 'submitted',
    closedByUserId: USERS.qas.id,
    outcome: 'compliant',
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: 'not_required',
    ...overrides,
  });
}

describe('slaAttemptOutcome(attempt, now) on an open attempt', () => {
  // @spec SLA-OUTCOME-003
  it('returns pending at the start, at the Due Soon instant and exactly at deadlineIso', () => {
    const open = buildOpenAttempt();
    expect(slaAttemptOutcome(open, ANCHOR.startIso)).toBe('pending');
    expect(slaAttemptOutcome(open, ANCHOR.dueSoonAtIso)).toBe('pending');
    expect(slaAttemptOutcome(open, '2026-10-06T14:00:00.000Z')).toBe('pending');
  });

  // @spec SLA-OUTCOME-002
  it('returns noncompliant 1 ms after deadlineIso and later', () => {
    const open = buildOpenAttempt();
    expect(slaAttemptOutcome(open, '2026-10-06T14:00:00.001Z')).toBe('noncompliant');
    expect(slaAttemptOutcome(open, ANCHOR.followUpAtIso)).toBe('noncompliant');
    expect(slaAttemptOutcome(open, '2027-01-04T15:00:00.000Z')).toBe('noncompliant');
  });

  // @spec SLA-OUTCOME-002, SLA-OUTCOME-003
  it('compares instants, not clock time on the business calendar: outside business hours after the deadline is still noncompliant', () => {
    const open = buildOpenAttempt();
    // Tuesday 2026-10-06 20:00 New York time: after the deadline, outside the window.
    expect(slaAttemptOutcome(open, '2026-10-07T00:00:00.000Z')).toBe('noncompliant');
    // Monday 2026-10-05 22:00 New York time: before the deadline, outside the window.
    expect(slaAttemptOutcome(open, '2026-10-06T02:00:00.000Z')).toBe('pending');
  });
});

describe('slaAttemptOutcome(attempt, now) on a closed attempt', () => {
  // @spec SLA-OUTCOME-011
  it('returns the stored outcome of a closed attempt whatever now is', () => {
    const compliant = closedAttempt({});
    const notApplicable = closedAttempt({ closureKind: 'withdrawn', closureReason: 'draft_deleted', outcome: 'not_applicable' });
    const noncompliant = closedAttempt({
      closedAtIso: ANCHOR.lateIso,
      outcome: 'noncompliant',
      breachedAtIso: ANCHOR.deadlineIso,
      breach: storedBreach(),
      breachDocumentationStatus: 'documented',
    });
    for (const now of [ANCHOR.startIso, ANCHOR.deadlineIso, ANCHOR.muchLaterIso]) {
      expect(slaAttemptOutcome(compliant, now)).toBe('compliant');
      expect(slaAttemptOutcome(notApplicable, now)).toBe('not_applicable');
      expect(slaAttemptOutcome(noncompliant, now)).toBe('noncompliant');
    }
  });

  // @spec SLA-OUTCOME-011
  it('returns a stored noncompliant outcome even for an attempt closed early on paper', () => {
    const breached = closedAttempt({
      closedAtIso: '2026-10-05T15:00:00.000Z',
      outcome: 'noncompliant',
      breachedAtIso: ANCHOR.deadlineIso,
      breach: storedBreach(),
      breachDocumentationStatus: 'documented',
    });
    expect(slaAttemptOutcome(breached, '2026-10-05T16:00:00.000Z')).toBe('noncompliant');
  });

  // @spec SLA-OUTCOME-011
  it('returns the stored compliant outcome of an attempt read long after its deadline', () => {
    expect(slaAttemptOutcome(closedAttempt({ closedAtIso: ANCHOR.deadlineIso }), ANCHOR.muchLaterIso)).toBe('compliant');
  });
});

describe('slaAttemptOutcome purity', () => {
  // @spec SLA-OUTCOME-001
  it('gives the same output under two different system times', () => {
    const open = buildOpenAttempt();
    const closed = closedAttempt({});
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T12:00:00.000Z'));
    const firstOpen = slaAttemptOutcome(open, ANCHOR.lateIso);
    const firstOpenOnTime = slaAttemptOutcome(open, ANCHOR.onTimeIso);
    const firstClosed = slaAttemptOutcome(closed, ANCHOR.lateIso);
    vi.setSystemTime(new Date('2030-06-01T12:00:00.000Z'));
    expect(slaAttemptOutcome(open, ANCHOR.lateIso)).toBe(firstOpen);
    expect(slaAttemptOutcome(open, ANCHOR.onTimeIso)).toBe(firstOpenOnTime);
    expect(slaAttemptOutcome(closed, ANCHOR.lateIso)).toBe(firstClosed);
    expect([firstOpen, firstOpenOnTime, firstClosed]).toEqual(['noncompliant', 'pending', 'compliant']);
  });

  // @spec SLA-OUTCOME-001
  it('does not change its input', () => {
    const open = deepFreeze(buildOpenAttempt());
    const before = snapshotOf(open);
    expect(slaAttemptOutcome(open, ANCHOR.lateIso)).toBe('noncompliant');
    expect(slaAttemptOutcome(open, ANCHOR.onTimeIso)).toBe('pending');
    expect(snapshotOf(open)).toEqual(before);
    expect(open.outcome).toBeNull();
    expect(open.breachedAtIso).toBeNull();
  });

  // @spec SLA-OUTCOME-001
  it('returns the same output for repeated calls with the same arguments', () => {
    const open = buildOpenAttempt();
    const results = Array.from({ length: 5 }, () => slaAttemptOutcome(open, ANCHOR.justLateIso));
    expect(results).toEqual(['noncompliant', 'noncompliant', 'noncompliant', 'noncompliant', 'noncompliant']);
  });
});

describe('the outcome stored at close', () => {
  // @spec SLA-OUTCOME-004
  it('stores compliant for a completion before or exactly at deadlineIso', () => {
    expect(closeAt(ANCHOR.onTimeIso).outcome).toBe('compliant');
    expect(closeAt('2026-10-06T14:00:00.000Z').outcome).toBe('compliant');
  });

  // @spec SLA-OUTCOME-005
  it('stores not_applicable for a withdrawal before or exactly at deadlineIso', () => {
    expect(withdrawAt(ANCHOR.onTimeIso).outcome).toBe('not_applicable');
    expect(withdrawAt('2026-10-06T14:00:00.000Z').outcome).toBe('not_applicable');
  });

  // @spec SLA-OUTCOME-006
  it('stores noncompliant for a completion 1 ms after deadlineIso', () => {
    const closed = closeAt('2026-10-06T14:00:00.001Z', { breach: validBreach() });
    expect(closed.outcome).toBe('noncompliant');
    expect(closed.closureKind).toBe('completed');
  });

  // @spec SLA-OUTCOME-006
  it('stores noncompliant for a withdrawal 1 ms after deadlineIso', () => {
    const closed = withdrawAt('2026-10-06T14:00:00.001Z', { breach: validBreach() });
    expect(closed.outcome).toBe('noncompliant');
    expect(closed.closureKind).toBe('withdrawn');
  });

  // @spec SLA-OUTCOME-011, SLA-OUTCOME-004, SLA-OUTCOME-006
  it('slaAttemptOutcome reads back the outcome each close stored', () => {
    const compliant = closeAt(ANCHOR.deadlineIso);
    const late = closeAt(ANCHOR.lateIso, { breach: validBreach() });
    expect(slaAttemptOutcome(compliant, ANCHOR.muchLaterIso)).toBe('compliant');
    expect(slaAttemptOutcome(late, ANCHOR.muchLaterIso)).toBe('noncompliant');
  });
});

describe('the breach instant', () => {
  // @spec SLA-OUTCOME-010
  it('takes breachedAtIso from the frozen deadlineIso however late the close is', () => {
    for (const atIso of [ANCHOR.justLateIso, ANCHOR.lateIso, ANCHOR.muchLaterIso, '2027-02-01T15:00:00.000Z']) {
      expect(closeAt(atIso, { breach: validBreach() }).breachedAtIso).toBe('2026-10-06T14:00:00.000Z');
      expect(withdrawAt(atIso, { breach: validBreach() }).breachedAtIso).toBe('2026-10-06T14:00:00.000Z');
    }
  });

  // @spec SLA-OUTCOME-010
  it('does not depend on the system time at which the close runs', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T23:00:00.000Z'));
    const closed = closeAt(ANCHOR.lateIso, { breach: validBreach() });
    expect(closed.breachedAtIso).toBe(ANCHOR.deadlineIso);
    expect(closed.closedAtIso).toBe(ANCHOR.lateIso);
  });
});

describe('breachRequirement(evaluation, now) decides from the time it is given', () => {
  // @spec SLA-CLOCK-005
  it('is not required at deadlineIso and required 1 ms after it', () => {
    const evaluation = anchorEvaluation();
    expect(Boolean(breachRequirement(evaluation, '2026-10-06T14:00:00.000Z'))).toBe(false);
    expect(Boolean(breachRequirement(evaluation, '2026-10-06T14:00:00.001Z'))).toBe(true);
  });

  // @spec SLA-CLOCK-005
  it('uses the now it is given, not the system time', () => {
    const evaluation = anchorEvaluation();
    vi.useFakeTimers();
    // The system clock says the deadline has long passed; the given now is on time.
    vi.setSystemTime(new Date('2026-10-20T15:00:00.000Z'));
    expect(Boolean(breachRequirement(evaluation, ANCHOR.onTimeIso))).toBe(false);
    // The system clock says the stage has just started; the given now is late.
    vi.setSystemTime(new Date('2026-10-05T14:30:00.000Z'));
    expect(Boolean(breachRequirement(evaluation, ANCHOR.lateIso))).toBe(true);
  });

  // @spec SLA-CLOCK-005
  it('closeOpenAttempt decides the requirement from atIso, not the system time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-20T15:00:00.000Z'));
    const onTime = closeAt(ANCHOR.deadlineIso);
    expect(onTime.outcome).toBe('compliant');
    expect(onTime.breachDocumentationStatus).toBe('not_required');
    vi.setSystemTime(new Date('2026-10-05T14:30:00.000Z'));
    expect(() => closeAt(ANCHOR.justLateIso)).toThrow();
  });

  // @spec SLA-CLOCK-005
  it('is not required for an evaluation with no open attempt', () => {
    const closed = closeOpenAttempt(anchorEvaluation(), {
      atIso: ANCHOR.onTimeIso,
      closureReason: 'submitted',
      actorUserId: USERS.qas.id,
      breach: null,
      activeCategories: ACTIVE_CATEGORIES,
    });
    expect(Boolean(breachRequirement(closed, ANCHOR.muchLaterIso))).toBe(false);
  });
});
