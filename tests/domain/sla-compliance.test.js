// SLA compliance counting, attempt duration, and the rule that active time is
// never an SLA input, in the shared domain module (src/domain/sla.js,
// sub-slice 2d): `isCountedForCompliance(attempt, attempts, now)`,
// `attemptElapsedBusinessHours(attempt, now)`, and the active-time boundary
// across `slaAttemptOutcome`, `attemptLiveState`, `attemptView`,
// `allowanceUsage`, `isCountedForCompliance` and
// `attemptElapsedBusinessHours`.
//
// Expected values come from docs/intent/sla/sla-design.md:
//   - "Compliance Rates", counting rules: `pending` and `not_applicable`
//     attempts are excluded; a restore chain counts once, by its latest
//     attempt, so a withdrawn attempt that has a continuation is excluded.
//   - "Interfaces", shared domain functions: `isCountedForCompliance` is true
//     unless the attempt's outcome at `now` is `pending` or `not_applicable`,
//     or it is a withdrawn attempt that has a continuation in `attempts`; an
//     open attempt is `pending` at or before its deadline and `noncompliant`
//     after it (Outcome rules);
//     `attemptElapsedBusinessHours` is the business hours from `startedAtIso`
//     to `closedAtIso` (or `now` while open) under the attempt's
//     `calendarSnapshot`.
//   - "Restore continuation": a continuation copies `startedAtIso`,
//     `deadlineIso`, `chainRootAttemptId` and the other timing fields from the
//     withdrawn attempt and names it in `continuesAttemptId`; a continuation of
//     a `noncompliant` predecessor closes `noncompliant` with
//     `documented_on_predecessor`.
//   - "Allowance usage", last paragraph: active-time measurements are
//     workforce measurements, not SLA inputs; deadlines, outcomes, live
//     states, alerts, usage and compliance come only from attempt records,
//     their calendar snapshots and server time. The evaluation-workflow
//     design, "Active-Time Measurement", gives the stored shape
//     (`activeTime[]` elements `{ attemptId, stageType, userId,
//     activeSeconds, reportCount, firstReportedAtIso, lastReportedAtIso,
//     methodKey, source }`); SLA-OUTCOME-012 names `activeTime[]` and any
//     `activeSeconds` an action reports, so the fixture also carries an
//     `activeSeconds` field on versions, review decisions and the coaching
//     response.
// Module contract: SLA design, Code modules (`src/domain/sla.js`, sub-slice
// 2d) and data-platform design, Module Map (slice 2), Shared domain module
// files.
//
// The anchor attempt (area A1) is a `qas_submission` attempt under the
// default HAVEN calendar (America/New_York, 09:00 to 18:00, mon to fri; EDT
// is UTC-4 in October 2026), opened Monday 2026-10-05 10:00 local (14:00Z)
// with a 9-hour allowance: Due Soon 2026-10-05T18:30Z, deadline
// 2026-10-06T14:00Z, follow-up 2026-10-07T14:00Z. Hand-computed business
// hours from the start: to 18:30Z Monday 4.5; to 20:00Z Monday 6; to
// 2026-10-06T16:00Z (Tuesday 12:00 local) 8 + 3 = 11; to 2026-10-06T17:00Z
// (Tuesday 13:00 local) 8 + 4 = 12.
//
// Whether an open attempt is `pending` or `noncompliant` depends on the
// current time (SLA-OUTCOME-002, 003), so `isCountedForCompliance` takes it
// as its third argument (SLA design, Compliance Rates); the "including open
// breaches" rate (SLA-RATE-002) counts open `noncompliant` attempts.
//
// Contract choices this file makes where the designs name no detail:
//   - `now` is an ISO UTC string with milliseconds.
//   - `attempts` is the evaluation's `slaAttempts` array.
//   - `attemptView`'s directory is an array of `{ id, name, role, status,
//     programCodes }` records.
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import * as sla from '../../src/domain/sla.js';

const {
  isCountedForCompliance,
  attemptElapsedBusinessHours,
  allowanceUsage,
  attemptLiveState,
  slaAttemptOutcome,
  attemptView,
} = sla;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A ULID-shaped suffix (26 Crockford base-32 characters) ending in `n`. */
const ulid = (n) => `01JZ8Q0A1B2C3D4E5F6G7H${String(n).padStart(4, '0')}`;

const PROGRAM = 'HAVEN';
const QAS_USER_ID = `USR-${ulid(11)}`;
const QA_LEAD_USER_ID = `USR-${ulid(13)}`;
const ADMIN_USER_ID = `USR-${ulid(14)}`;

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
const LATER = '2026-10-09T12:00:00.000Z';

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
  const id = overrides.id ?? `ATT-${ulid(31)}`;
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

/** Breach documentation as stored at close. */
function documentedBreach(atIso, byUserId) {
  return {
    breachCategoryId: `BRC-${ulid(41)}`,
    categoryLabelSnapshot: 'Workload',
    explanation: 'Test data: queue backlog delayed this audit.',
    otherReason: '',
    documentedByUserId: byUserId,
    documentedAtIso: atIso,
  };
}

/** The anchor attempt closed with the given kind, reason and stored outcome at `closedAtIso`. */
function closedAttempt({ id, closedAtIso, closureKind, closureReason, outcome, closedByUserId = QAS_USER_ID, ...rest }) {
  const noncompliant = outcome === 'noncompliant';
  return anchorAttempt({
    id,
    ownershipHistory: [ownerEntry({ releasedAtIso: closedAtIso })],
    closedAtIso,
    closureKind,
    closureReason,
    closedByUserId,
    outcome,
    breachedAtIso: noncompliant ? DEADLINE : null,
    breach: noncompliant ? documentedBreach(closedAtIso, closedByUserId) : null,
    breachDocumentationStatus: noncompliant ? 'documented' : 'not_required',
    ...rest,
  });
}

/** Closed compliant: submitted Monday 16:00 local, 6 business hours in. */
const COMPLIANT = closedAttempt({
  id: `ATT-${ulid(61)}`,
  closedAtIso: '2026-10-05T20:00:00.000Z',
  closureKind: 'completed',
  closureReason: 'submitted',
  outcome: 'compliant',
});

/** Closed noncompliant: submitted Tuesday 12:00 local, 11 business hours in, breach documented. */
const NONCOMPLIANT = closedAttempt({
  id: `ATT-${ulid(62)}`,
  closedAtIso: '2026-10-06T16:00:00.000Z',
  closureKind: 'completed',
  closureReason: 'submitted',
  outcome: 'noncompliant',
});

/** Withdrawn before the deadline (draft deleted Monday 12:00 local): not_applicable. */
const NOT_APPLICABLE = closedAttempt({
  id: `ATT-${ulid(63)}`,
  closedAtIso: '2026-10-05T16:00:00.000Z',
  closureKind: 'withdrawn',
  closureReason: 'draft_deleted',
  outcome: 'not_applicable',
  closedByUserId: ADMIN_USER_ID,
});

/** A restore continuation of `predecessor`, with the copied timing fields, open or closed by `overrides`. */
function continuationOf(predecessor, id, overrides = {}) {
  return anchorAttempt({
    id,
    attemptNumber: predecessor.attemptNumber,
    chainRootAttemptId: predecessor.chainRootAttemptId,
    continuesAttemptId: predecessor.id,
    startBasis: 'restore_continuation',
    ownershipHistory: [ownerEntry({ id: `OWN-${ulid(Number(id.slice(-4)))}`, assignedAtIso: '2026-10-06T15:30:00.000Z' })],
    ...overrides,
  });
}

/** Chain 1: draft deleted after the deadline (noncompliant, documented), then restored and submitted. */
const WITHDRAWN_NONCOMPLIANT = closedAttempt({
  id: `ATT-${ulid(71)}`,
  closedAtIso: '2026-10-06T15:00:00.000Z',
  closureKind: 'withdrawn',
  closureReason: 'draft_deleted',
  outcome: 'noncompliant',
  closedByUserId: ADMIN_USER_ID,
});
const CONTINUATION_CLOSED = continuationOf(WITHDRAWN_NONCOMPLIANT, `ATT-${ulid(72)}`, {
  ownershipHistory: [
    ownerEntry({ id: `OWN-${ulid(72)}`, assignedAtIso: '2026-10-06T15:30:00.000Z', releasedAtIso: '2026-10-06T17:00:00.000Z' }),
  ],
  closedAtIso: '2026-10-06T17:00:00.000Z',
  closureKind: 'completed',
  closureReason: 'submitted',
  closedByUserId: QAS_USER_ID,
  outcome: 'noncompliant',
  breachedAtIso: DEADLINE,
  breach: null,
  breachDocumentationStatus: 'documented_on_predecessor',
});
const CONTINUATION_OPEN = continuationOf(WITHDRAWN_NONCOMPLIANT, `ATT-${ulid(73)}`);

/** Chain 2: draft deleted before the deadline (not_applicable), then restored and submitted in time (compliant). */
const WITHDRAWN_NOT_APPLICABLE = closedAttempt({
  id: `ATT-${ulid(81)}`,
  closedAtIso: '2026-10-05T16:00:00.000Z',
  closureKind: 'withdrawn',
  closureReason: 'draft_deleted',
  outcome: 'not_applicable',
  closedByUserId: ADMIN_USER_ID,
});
const CONTINUATION_COMPLIANT = continuationOf(WITHDRAWN_NOT_APPLICABLE, `ATT-${ulid(82)}`, {
  ownershipHistory: [
    ownerEntry({ id: `OWN-${ulid(82)}`, assignedAtIso: '2026-10-05T17:00:00.000Z', releasedAtIso: '2026-10-05T19:00:00.000Z' }),
  ],
  closedAtIso: '2026-10-05T19:00:00.000Z',
  closureKind: 'completed',
  closureReason: 'submitted',
  closedByUserId: QAS_USER_ID,
  outcome: 'compliant',
  breachDocumentationStatus: 'not_required',
});

// ---------------------------------------------------------------------------
// isCountedForCompliance
// ---------------------------------------------------------------------------

describe('isCountedForCompliance', () => {
  // @spec SLA-RATE-009
  it('counts a closed compliant attempt', () => {
    expect(isCountedForCompliance(COMPLIANT, [COMPLIANT])).toBe(true);
  });

  // @spec SLA-RATE-009
  it('counts a closed noncompliant attempt', () => {
    expect(isCountedForCompliance(NONCOMPLIANT, [NONCOMPLIANT])).toBe(true);
  });

  // @spec SLA-RATE-005, SLA-RATE-009
  it('excludes a not_applicable attempt (withdrawn before its deadline, never restored)', () => {
    expect(isCountedForCompliance(NOT_APPLICABLE, [NOT_APPLICABLE])).toBe(false);
  });

  // @spec SLA-RATE-006, SLA-RATE-009
  it('excludes a withdrawn noncompliant attempt that has a closed continuation, and counts the continuation', () => {
    const attempts = deepFreeze([WITHDRAWN_NONCOMPLIANT, CONTINUATION_CLOSED]);
    expect(isCountedForCompliance(WITHDRAWN_NONCOMPLIANT, attempts)).toBe(false);
    expect(isCountedForCompliance(CONTINUATION_CLOSED, attempts)).toBe(true);
  });

  // @spec SLA-RATE-006, SLA-RATE-009
  it('excludes a withdrawn attempt whose continuation is still open', () => {
    const attempts = deepFreeze([WITHDRAWN_NONCOMPLIANT, CONTINUATION_OPEN]);
    expect(isCountedForCompliance(WITHDRAWN_NONCOMPLIANT, attempts)).toBe(false);
  });

  // @spec SLA-RATE-006, SLA-RATE-009
  it('counts the same withdrawn noncompliant attempt when the list holds no continuation of it', () => {
    expect(isCountedForCompliance(WITHDRAWN_NONCOMPLIANT, [WITHDRAWN_NONCOMPLIANT])).toBe(true);
    // A continuation of another attempt does not exclude it.
    const attempts = deepFreeze([WITHDRAWN_NONCOMPLIANT, WITHDRAWN_NOT_APPLICABLE, CONTINUATION_COMPLIANT]);
    expect(isCountedForCompliance(WITHDRAWN_NONCOMPLIANT, attempts)).toBe(true);
  });

  // @spec SLA-RATE-005, SLA-RATE-006, SLA-RATE-009
  it('counts a restore chain once by its latest attempt: not_applicable predecessor out, compliant continuation in', () => {
    const attempts = deepFreeze([WITHDRAWN_NOT_APPLICABLE, CONTINUATION_COMPLIANT]);
    expect(attempts.filter((a) => isCountedForCompliance(a, attempts)).map((a) => a.id)).toEqual([
      CONTINUATION_COMPLIANT.id,
    ]);
  });

  // @spec SLA-RATE-005, SLA-RATE-006, SLA-RATE-009
  it('keeps exactly the counted attempts of a mixed list', () => {
    const attempts = deepFreeze([
      COMPLIANT,
      NONCOMPLIANT,
      NOT_APPLICABLE,
      WITHDRAWN_NONCOMPLIANT,
      CONTINUATION_CLOSED,
      WITHDRAWN_NOT_APPLICABLE,
      CONTINUATION_COMPLIANT,
    ]);
    expect(attempts.filter((a) => isCountedForCompliance(a, attempts)).map((a) => a.id)).toEqual([
      COMPLIANT.id,
      NONCOMPLIANT.id,
      CONTINUATION_CLOSED.id,
      CONTINUATION_COMPLIANT.id,
    ]);
  });

  // @spec SLA-RATE-005, SLA-RATE-009
  it('excludes an open attempt that is pending (now at or before its deadline)', () => {
    const open = anchorAttempt({ id: `ATT-${ulid(91)}` });
    expect(isCountedForCompliance(open, [open], '2026-10-05T18:30:00.000Z')).toBe(false);
    expect(isCountedForCompliance(open, [open], DEADLINE)).toBe(false);
  });

  // @spec SLA-RATE-005, SLA-RATE-009
  it('counts an open attempt that is noncompliant (now after its deadline)', () => {
    const open = anchorAttempt({ id: `ATT-${ulid(91)}` });
    expect(isCountedForCompliance(open, [open], '2026-10-06T14:00:00.001Z')).toBe(true);
    // An open continuation past the chain's deadline counts once; its withdrawn predecessor stays out.
    const chain = deepFreeze([WITHDRAWN_NONCOMPLIANT, CONTINUATION_OPEN]);
    expect(isCountedForCompliance(CONTINUATION_OPEN, chain, '2026-10-06T16:00:00.000Z')).toBe(true);
    expect(isCountedForCompliance(WITHDRAWN_NONCOMPLIANT, chain, '2026-10-06T16:00:00.000Z')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// attemptElapsedBusinessHours
// ---------------------------------------------------------------------------

describe('attemptElapsedBusinessHours', () => {
  // @spec SLA-RATE-010
  it('measures an open attempt from startedAtIso to now: 0 at the start, 4.5 at 18:30Z, 11 at Tuesday 12:00 local', () => {
    const open = anchorAttempt();
    expect(attemptElapsedBusinessHours(open, START)).toBe(0);
    expect(attemptElapsedBusinessHours(open, '2026-10-05T18:30:00.000Z')).toBe(4.5);
    expect(attemptElapsedBusinessHours(open, '2026-10-06T16:00:00.000Z')).toBe(11);
  });

  // @spec SLA-RATE-010
  it('is negative, as businessHoursBetween gives, when now is before startedAtIso', () => {
    expect(attemptElapsedBusinessHours(anchorAttempt(), '2026-10-05T13:00:00.000Z')).toBe(-1);
  });

  // @spec SLA-RATE-010
  it('counts only business hours of the calendar snapshot (nothing overnight)', () => {
    const open = anchorAttempt();
    expect(attemptElapsedBusinessHours(open, '2026-10-05T22:00:00.000Z')).toBe(8);
    expect(attemptElapsedBusinessHours(open, '2026-10-06T13:00:00.000Z')).toBe(8);
  });

  // @spec SLA-RATE-010
  it('measures a closed attempt from startedAtIso to closedAtIso, whatever now is', () => {
    expect(attemptElapsedBusinessHours(COMPLIANT, '2026-10-05T20:00:00.000Z')).toBe(6);
    expect(attemptElapsedBusinessHours(COMPLIANT, LATER)).toBe(6);
    expect(attemptElapsedBusinessHours(NONCOMPLIANT, LATER)).toBe(11);
    expect(attemptElapsedBusinessHours(NOT_APPLICABLE, LATER)).toBe(2);
  });

  // @spec SLA-RATE-010
  it('measures a restore continuation from the shared startedAtIso of its chain', () => {
    // Closed Tuesday 13:00 local: Monday 8 hours plus Tuesday 4.
    expect(attemptElapsedBusinessHours(CONTINUATION_CLOSED, LATER)).toBe(12);
  });

  // @spec SLA-RATE-010, SLA-LIVE-010
  it('equals allowanceUsage elapsedBusinessHours for open and closed attempts', () => {
    const open = anchorAttempt();
    for (const now of ['2026-10-05T18:30:00.000Z', '2026-10-06T16:00:00.000Z']) {
      expect(attemptElapsedBusinessHours(open, now)).toBe(allowanceUsage(open, now).elapsedBusinessHours);
    }
    expect(attemptElapsedBusinessHours(COMPLIANT, LATER)).toBe(allowanceUsage(COMPLIANT, LATER).elapsedBusinessHours);
  });
});

// ---------------------------------------------------------------------------
// Active time is never an SLA input
// ---------------------------------------------------------------------------

/**
 * An evaluation in `submitted` with a closed compliant `qas_submission`
 * attempt and an open `qa_lead_review` attempt, whose versions, review
 * decisions, coaching response and `activeTime[]` all carry active-time
 * measurements. The seconds are deliberately large (whole business days),
 * so any function that read them would change its result.
 */
function evaluationWithActiveTime() {
  const submission = closedAttempt({
    id: `ATT-${ulid(101)}`,
    closedAtIso: '2026-10-05T20:00:00.000Z',
    closureKind: 'completed',
    closureReason: 'submitted',
    outcome: 'compliant',
  });
  const reviewId = `ATT-${ulid(102)}`;
  const review = anchorAttempt({
    id: reviewId,
    chainRootAttemptId: reviewId,
    stageType: 'qa_lead_review',
    startBasis: 'transition',
    startedAtIso: '2026-10-05T20:00:00.000Z',
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: 'high',
    // Monday 16:00 local plus 4.5 business hours is Tuesday 11:30 local; plus 9 is Tuesday 16:00 local; plus 9 more is Wednesday 16:00 local.
    dueSoonAtIso: '2026-10-06T15:30:00.000Z',
    deadlineIso: '2026-10-06T20:00:00.000Z',
    followUpAtIso: '2026-10-07T20:00:00.000Z',
    ownershipHistory: [
      ownerEntry({
        id: `OWN-${ulid(103)}`,
        ownerKind: 'role_pool',
        ownerUserId: null,
        ownerRole: 'qa_lead',
        ownerNameSnapshot: 'qa_lead',
        assignedAtIso: '2026-10-05T20:00:00.000Z',
      }),
    ],
  });
  return {
    id: 'EV-1061',
    programCode: PROGRAM,
    status: 'submitted',
    versions: [
      {
        id: `VER-${ulid(104)}`,
        versionNumber: 1,
        reasonKey: 'submitted',
        createdAtIso: '2026-10-05T20:00:00.000Z',
        createdByUserId: QAS_USER_ID,
        createdByRole: 'qas',
        programCode: PROGRAM,
        activeSeconds: 32400,
      },
    ],
    reviewDecisions: [{ decidedByUserId: QA_LEAD_USER_ID, activeSeconds: 64800 }],
    coachingResponse: { submittedByUserId: null, activeSeconds: 97200 },
    activeTime: [
      {
        attemptId: submission.id,
        stageType: 'qas_submission',
        userId: QAS_USER_ID,
        activeSeconds: 32400,
        reportCount: 3,
        firstReportedAtIso: '2026-10-05T15:00:00.000Z',
        lastReportedAtIso: '2026-10-05T20:00:00.000Z',
        methodKey: 'visible_focused_input_60s',
        source: 'client',
      },
      {
        attemptId: review.id,
        stageType: 'qa_lead_review',
        userId: QA_LEAD_USER_ID,
        activeSeconds: 64800,
        reportCount: 1,
        firstReportedAtIso: '2026-10-06T14:00:00.000Z',
        lastReportedAtIso: '2026-10-06T14:00:00.000Z',
        methodKey: 'visible_focused_input_60s',
        source: 'client',
      },
    ],
    slaAttempts: [submission, review],
  };
}

/** The same evaluation with every active-time field removed. */
function withoutActiveTime(evaluation) {
  const copy = structuredClone(evaluation);
  delete copy.activeTime;
  for (const version of copy.versions) delete version.activeSeconds;
  for (const decision of copy.reviewDecisions) delete decision.activeSeconds;
  delete copy.coachingResponse.activeSeconds;
  return copy;
}

/** Every SLA output for every attempt of `evaluation` at `now`. */
function slaOutputs(evaluation, now, directory) {
  const attempts = evaluation.slaAttempts;
  return attempts.map((attempt) => ({
    outcome: slaAttemptOutcome(attempt, now),
    liveState: attemptLiveState(attempt, now),
    usage: allowanceUsage(attempt, now),
    elapsed: attemptElapsedBusinessHours(attempt, now),
    counted: isCountedForCompliance(attempt, attempts, now),
    view: attempt.closedAtIso === null ? attemptView(attempt, now, directory) : null,
  }));
}

describe('active time is never an SLA input', () => {
  const directory = deepFreeze([
    { id: QAS_USER_ID, name: 'Avery Quill', role: 'qas', status: 'active', programCodes: [PROGRAM] },
    { id: QA_LEAD_USER_ID, name: 'Jordan Vale', role: 'qa_lead', status: 'active', programCodes: [PROGRAM] },
  ]);
  const instants = [
    '2026-10-05T20:00:00.000Z',
    '2026-10-06T15:30:00.000Z',
    '2026-10-06T20:00:00.001Z',
    '2026-10-07T20:00:00.000Z',
  ];

  // @spec SLA-OUTCOME-012
  it('gives identical outcomes, live states, usage, durations, counting and views with the active-time fields removed', () => {
    const measured = deepFreeze(evaluationWithActiveTime());
    const stripped = deepFreeze(withoutActiveTime(measured));
    expect(stripped.activeTime).toBeUndefined();
    for (const now of instants) {
      expect(slaOutputs(measured, now, directory)).toEqual(slaOutputs(stripped, now, directory));
    }
  });

  // @spec SLA-OUTCOME-012
  it('computes the open review from its attempt record only: due_soon and 4.5 of 9 hours at Tuesday 11:30 local', () => {
    const measured = deepFreeze(evaluationWithActiveTime());
    const [submission, review] = slaOutputs(measured, '2026-10-06T15:30:00.000Z', directory);
    expect(submission).toEqual({
      outcome: 'compliant',
      liveState: 'closed',
      usage: { elapsedBusinessHours: 6, allowanceBusinessHours: 9, usedFraction: 6 / 9, dueSoonFraction: 0.5 },
      elapsed: 6,
      counted: true,
      view: null,
    });
    expect(review.outcome).toBe('pending');
    expect(review.liveState).toBe('due_soon');
    expect(review.usage).toEqual({
      elapsedBusinessHours: 4.5,
      allowanceBusinessHours: 9,
      usedFraction: 0.5,
      dueSoonFraction: 0.5,
    });
    expect(review.elapsed).toBe(4.5);
    expect(review.view.liveState).toBe('due_soon');
    expect(review.view.missingOwnerReason).toBeNull();
  });

  // @spec SLA-OUTCOME-012
  it('reports the open review noncompliant and overdue 1 ms after its deadline, whatever active time says', () => {
    const measured = deepFreeze(evaluationWithActiveTime());
    const [, review] = slaOutputs(measured, '2026-10-06T20:00:00.001Z', directory);
    expect(review.outcome).toBe('noncompliant');
    expect(review.liveState).toBe('overdue');
  });
});
