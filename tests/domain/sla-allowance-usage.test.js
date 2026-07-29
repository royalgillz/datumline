// SLA allowance usage in the shared domain module (src/domain/sla.js,
// sub-slice 2d): `allowanceUsage(attemptOrView, now)` returning
// `{ elapsedBusinessHours, allowanceBusinessHours, usedFraction,
// dueSoonFraction }`.
//
// Expected values come from docs/intent/sla/sla-design.md, "Allowance usage":
// `elapsedBusinessHours` is `businessHoursBetween(startedAtIso, end,
// calendarSnapshot)` with `end` the `closedAtIso` of a closed attempt and
// `now` otherwise; `usedFraction` is `elapsedBusinessHours /
// allowanceBusinessHours`, at least 0 and not capped; `dueSoonFraction` is
// `businessHoursBetween(startedAtIso, dueSoonAtIso, calendarSnapshot) /
// allowanceBusinessHours`, read from the stored instants and never from the
// current alert policy; values are not rounded; the function accepts a stored
// attempt or the `attemptView` shape. "Alert thresholds": a 2-hour Critical
// review is Due Soon after 1 business hour, a 9-hour stage after 4.5.
// Module contract: SLA design, Code modules (`src/domain/sla.js`, sub-slice
// 2d) and data-platform design, Module Map (slice 2), Shared domain module
// files; slice2-decisions-2b-2c C1 (the business-hour functions take the
// calendar and the caller's time explicitly, so `allowanceUsage` passes its
// `now` on).
//
// The anchor attempt (area A1) is a `qas_submission` attempt under the
// default HAVEN calendar (America/New_York, 09:00 to 18:00, mon to fri; EDT
// is UTC-4 in October 2026), opened Monday 2026-10-05 10:00 local (14:00Z)
// with a 9-hour allowance: Due Soon 2026-10-05T18:30Z, deadline
// 2026-10-06T14:00Z, follow-up 2026-10-07T14:00Z. Hand-computed business
// hours: 14:00Z to 18:30Z Monday is 4.5; to 20:00Z Monday (16:00 local) is
// 6; to 2026-10-06T16:00Z (Tuesday 12:00 local) is 8 + 3 = 11.
//
// Contract choices this file makes where the designs name no detail:
//   - `now` is an ISO UTC string with milliseconds.
//   - The `attemptView` shape used below is written out by hand with the 11
//     keys of SLA-LIVE-009, so these tests do not depend on `attemptView`;
//     one test also feeds the real `attemptView` output, built with a
//     directory array of `{ id, name, role, status, programCodes }` records.
//   - Fractions are compared with toBe against the same division (for
//     example `11 / 9`), since the values are not rounded.
//
// When `now` is before `startedAtIso`, `elapsedBusinessHours` is the negative
// value businessHoursBetween gives (Business-hour arithmetic) and only
// `usedFraction` is held at 0 (Allowance usage).
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import * as sla from '../../src/domain/sla.js';

const { allowanceUsage, attemptView } = sla;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A ULID-shaped suffix (26 Crockford base-32 characters) ending in `n`. */
const ulid = (n) => `01JZ8Q0A1B2C3D4E5F6G7H${String(n).padStart(4, '0')}`;

const PROGRAM = 'HAVEN';
const QAS_USER_ID = `USR-${ulid(11)}`;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

const CALENDAR_SNAPSHOT = deepFreeze({
  calendarId: `CAL-${ulid(1)}`,
  revision: 1,
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [
    { holidayDate: '2026-10-12', label: 'Columbus Day' },
    { holidayDate: '2026-11-11', label: 'Veterans Day' },
    { holidayDate: '2026-11-26', label: 'Thanksgiving Day' },
    { holidayDate: '2026-12-25', label: 'Christmas Day' },
  ],
});

const START = '2026-10-05T14:00:00.000Z';
const DUE_SOON = '2026-10-05T18:30:00.000Z';
const DEADLINE = '2026-10-06T14:00:00.000Z';
const FOLLOW_UP = '2026-10-07T14:00:00.000Z';

function ownerEntry(overrides = {}) {
  return {
    id: `OWN-${ulid(21)}`,
    ownerKind: 'user',
    ownerUserId: QAS_USER_ID,
    ownerRole: 'qas',
    ownerNameSnapshot: 'Avery Quill',
    assignedAtIso: START,
    releasedAtIso: null,
    reason: null,
    assignedByUserId: QAS_USER_ID,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
    ...overrides,
  };
}

/** The A1 anchor attempt, open, with any field overridden. */
function anchorAttempt(overrides = {}) {
  const id = `ATT-${ulid(31)}`;
  return deepFreeze({
    id,
    programCode: PROGRAM,
    stageType: 'qas_submission',
    attemptNumber: 1,
    startedAtIso: START,
    startBasis: 'first_save',
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: null,
    deadlineIso: DEADLINE,
    dueSoonAtIso: DUE_SOON,
    followUpAtIso: FOLLOW_UP,
    calendarSnapshot: CALENDAR_SNAPSHOT,
    slaConfigRevisionSnapshot: 1,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    ownershipHistory: [ownerEntry()],
    closedAtIso: null,
    closureKind: null,
    closureReason: null,
    closedByUserId: null,
    outcome: null,
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: null,
    continuesAttemptId: null,
    chainRootAttemptId: id,
    ...overrides,
  });
}

/** The anchor attempt closed `completed` and `compliant` at Monday 16:00 local (6 business hours in). */
function closedAnchor() {
  return anchorAttempt({
    ownershipHistory: [ownerEntry({ releasedAtIso: '2026-10-05T20:00:00.000Z' })],
    closedAtIso: '2026-10-05T20:00:00.000Z',
    closureKind: 'completed',
    closureReason: 'submitted',
    closedByUserId: QAS_USER_ID,
    outcome: 'compliant',
    breachDocumentationStatus: 'not_required',
  });
}

/** A 2-hour critical QA Lead review opened at the anchor start: Due Soon 15:00Z, deadline 16:00Z. */
function criticalReview() {
  const id = `ATT-${ulid(32)}`;
  return anchorAttempt({
    id,
    chainRootAttemptId: id,
    stageType: 'qa_lead_review',
    startBasis: 'transition',
    allowanceBusinessHours: 2,
    effectiveSeveritySnapshot: 'critical',
    dueSoonAtIso: '2026-10-05T15:00:00.000Z',
    deadlineIso: '2026-10-05T16:00:00.000Z',
    followUpAtIso: '2026-10-06T16:00:00.000Z',
    ownershipHistory: [
      ownerEntry({
        id: `OWN-${ulid(22)}`,
        ownerKind: 'role_pool',
        ownerUserId: null,
        ownerRole: 'qa_lead',
        ownerNameSnapshot: 'qa_lead',
      }),
    ],
  });
}

/** The anchor attempt in the attemptView shape (SLA-LIVE-009), written out by hand. */
function anchorView(liveState) {
  return deepFreeze({
    attemptId: `ATT-${ulid(31)}`,
    stageType: 'qas_submission',
    liveState,
    startedAtIso: START,
    deadlineIso: DEADLINE,
    dueSoonAtIso: DUE_SOON,
    followUpAtIso: FOLLOW_UP,
    allowanceBusinessHours: 9,
    calendarSnapshot: CALENDAR_SNAPSHOT,
    currentOwner: {
      ownershipEntryId: `OWN-${ulid(21)}`,
      ownerKind: 'user',
      ownerUserId: QAS_USER_ID,
      ownerRole: 'qas',
      ownerNameSnapshot: 'Avery Quill',
    },
    missingOwnerReason: null,
  });
}

const DIRECTORY = deepFreeze([{ id: QAS_USER_ID, name: 'Avery Quill', role: 'qas', status: 'active', programCodes: [PROGRAM] }]);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('allowanceUsage on an open attempt', () => {
  // @spec SLA-LIVE-010
  it('returns exactly the four fields', () => {
    const usage = allowanceUsage(anchorAttempt(), '2026-10-05T18:30:00.000Z');
    expect(Object.keys(usage).sort()).toEqual(
      ['allowanceBusinessHours', 'dueSoonFraction', 'elapsedBusinessHours', 'usedFraction'].sort(),
    );
  });

  // @spec SLA-LIVE-010, SLA-LIVE-011, SLA-LIVE-012
  it('at the Due Soon instant reads 4.5 of 9 hours used, with the Due Soon tick at 0.5', () => {
    expect(allowanceUsage(anchorAttempt(), '2026-10-05T18:30:00.000Z')).toEqual({
      elapsedBusinessHours: 4.5,
      allowanceBusinessHours: 9,
      usedFraction: 0.5,
      dueSoonFraction: 0.5,
    });
  });

  // @spec SLA-LIVE-010, SLA-LIVE-011
  it('reads 0 used at the start instant', () => {
    const usage = allowanceUsage(anchorAttempt(), START);
    expect(usage.elapsedBusinessHours).toBe(0);
    expect(usage.usedFraction).toBe(0);
  });

  // @spec SLA-LIVE-010
  it('counts only business hours: overnight after Monday close adds nothing', () => {
    // Monday 18:00 local is 22:00Z (8 hours); Tuesday 08:00 local is 12:00Z, still before the opening.
    expect(allowanceUsage(anchorAttempt(), '2026-10-05T22:00:00.000Z').elapsedBusinessHours).toBe(8);
    expect(allowanceUsage(anchorAttempt(), '2026-10-06T12:00:00.000Z').elapsedBusinessHours).toBe(8);
  });

  // @spec SLA-LIVE-011
  it('reads above 1, uncapped and unrounded, once overdue: 11 of 9 hours at Tuesday 12:00 local', () => {
    expect(allowanceUsage(anchorAttempt(), '2026-10-06T16:00:00.000Z')).toEqual({
      elapsedBusinessHours: 11,
      allowanceBusinessHours: 9,
      usedFraction: 11 / 9,
      dueSoonFraction: 0.5,
    });
  });

  // @spec SLA-LIVE-011
  it('reads 1 at exactly the deadline', () => {
    const usage = allowanceUsage(anchorAttempt(), DEADLINE);
    expect(usage.elapsedBusinessHours).toBe(9);
    expect(usage.usedFraction).toBe(1);
  });

  // @spec SLA-LIVE-011
  it('never reads below 0 when now is before startedAtIso (a client clock behind server time)', () => {
    // Monday 09:00 local, one business hour before the start.
    const usage = allowanceUsage(anchorAttempt(), '2026-10-05T13:00:00.000Z');
    expect(usage.usedFraction).toBe(0);
  });

  // @spec SLA-LIVE-010
  it('gives elapsedBusinessHours as businessHoursBetween does when now is before startedAtIso: -1 one business hour early', () => {
    expect(allowanceUsage(anchorAttempt(), '2026-10-05T13:00:00.000Z').elapsedBusinessHours).toBe(-1);
  });
});

describe('allowanceUsage accepts the attemptView shape', () => {
  // @spec SLA-LIVE-010
  it('gives the same result for the view as for the stored attempt at the Due Soon instant', () => {
    const now = '2026-10-05T18:30:00.000Z';
    expect(allowanceUsage(anchorView('due_soon'), now)).toEqual(allowanceUsage(anchorAttempt(), now));
    expect(allowanceUsage(anchorView('due_soon'), now)).toEqual({
      elapsedBusinessHours: 4.5,
      allowanceBusinessHours: 9,
      usedFraction: 0.5,
      dueSoonFraction: 0.5,
    });
  });

  // @spec SLA-LIVE-010, SLA-LIVE-011
  it('gives 11 of 9 for the view while overdue', () => {
    expect(allowanceUsage(anchorView('overdue'), '2026-10-06T16:00:00.000Z')).toEqual({
      elapsedBusinessHours: 11,
      allowanceBusinessHours: 9,
      usedFraction: 11 / 9,
      dueSoonFraction: 0.5,
    });
  });

  // @spec SLA-LIVE-010
  it('gives the same result for the output of attemptView as for the stored attempt', () => {
    const now = '2026-10-06T16:00:00.000Z';
    const view = attemptView(anchorAttempt(), now, DIRECTORY);
    expect(allowanceUsage(view, now)).toEqual(allowanceUsage(anchorAttempt(), now));
  });
});

describe('allowanceUsage on a closed attempt', () => {
  // @spec SLA-LIVE-010
  it('measures to closedAtIso, not to now: 6 of 9 hours whatever now is', () => {
    const attempt = closedAnchor();
    const expected = { elapsedBusinessHours: 6, allowanceBusinessHours: 9, usedFraction: 6 / 9, dueSoonFraction: 0.5 };
    expect(allowanceUsage(attempt, '2026-10-05T20:00:00.000Z')).toEqual(expected);
    expect(allowanceUsage(attempt, '2026-10-06T16:00:00.000Z')).toEqual(expected);
    expect(allowanceUsage(attempt, '2026-10-09T12:00:00.000Z')).toEqual(expected);
  });
});

describe('dueSoonFraction', () => {
  // @spec SLA-LIVE-012
  it('is 0.5 for a critical 2-hour review (Due Soon after 1 business hour)', () => {
    const usage = allowanceUsage(criticalReview(), '2026-10-05T15:00:00.000Z');
    expect(usage).toEqual({
      elapsedBusinessHours: 1,
      allowanceBusinessHours: 2,
      usedFraction: 0.5,
      dueSoonFraction: 0.5,
    });
  });

  // @spec SLA-LIVE-012, SLA-ALLOW-018
  it('reads the stored dueSoonAtIso, not the frozen or current alert policy', () => {
    // The policy fraction 0.5 would put the tick at 0.5; the stored instant is 2 business hours in, so 2 / 9.
    const attempt = anchorAttempt({ dueSoonAtIso: '2026-10-05T16:00:00.000Z' });
    expect(allowanceUsage(attempt, '2026-10-05T17:00:00.000Z')).toEqual({
      elapsedBusinessHours: 3,
      allowanceBusinessHours: 9,
      usedFraction: 3 / 9,
      dueSoonFraction: 2 / 9,
    });
  });

  // @spec SLA-LIVE-012, SLA-ALLOW-018
  it('is unchanged when the alert policy snapshot says otherwise (a later configuration change)', () => {
    const attempt = anchorAttempt({
      slaConfigRevisionSnapshot: 2,
      alertPolicySnapshot: { dueSoonRemainingFraction: 0.25, followUpAfterOverdueBusinessHours: 2 },
    });
    expect(allowanceUsage(attempt, '2026-10-05T18:30:00.000Z')).toEqual({
      elapsedBusinessHours: 4.5,
      allowanceBusinessHours: 9,
      usedFraction: 0.5,
      dueSoonFraction: 0.5,
    });
  });
});
