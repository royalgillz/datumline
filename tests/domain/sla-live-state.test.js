// SLA live state and the open-attempt view in the shared domain module
// (src/domain/sla.js, sub-slice 2d): `attemptLiveState(attempt, now)`,
// `slaAttemptOutcome(attempt, now)` for the open-and-overdue report, and
// `attemptView(attempt, now, directory)`.
//
// Expected values come from docs/intent/sla/sla-design.md:
//   - "Live state": the five keys and their conditions (`closed` when
//     `closedAtIso` is set; `on_track` when `now < dueSoonAtIso`; `due_soon`
//     when `dueSoonAtIso <= now <= deadlineIso`; `overdue` when
//     `deadlineIso < now < followUpAtIso`; `overdue_follow_up` when
//     `now >= followUpAtIso`).
//   - "Alert thresholds": thresholds are converted into instants stored on
//     the attempt at open, and "Detection, badges, and ordering then compare
//     instants only".
//   - "Attempt Lifecycle and Outcomes": `OpenNoncompliant` is reported with
//     outcome `noncompliant` and live state `overdue` or `overdue_follow_up`;
//     "Outcome rules" (open: `noncompliant` when `now > deadlineIso`, else
//     `pending`; closed: the stored `outcome`).
//   - "Read Access": the one open-attempt shape built by `attemptView`, with
//     `currentOwner` the current ownership entry's `{ ownershipEntryId,
//     ownerKind, ownerUserId, ownerRole, ownerNameSnapshot }`.
//   - "Owner model", "Missing-owner reasons": `missingOwnerReason` keys
//     `user_missing`, `user_inactive`, `user_unassigned`,
//     `user_role_changed`, `pool_empty`, null while the owner is valid.
// Module contract: SLA design, Code modules (`src/domain/sla.js`, sub-slice
// 2d) and data-platform design, Module Map (slice 2), Shared domain module
// files, and Shared Domain Module purity rules (time arrives as an explicit
// `now`; no input is changed).
//
// The anchor attempt (area A1) is a `qas_submission` attempt under the
// default HAVEN calendar (America/New_York, 09:00 to 18:00, mon to fri; EDT
// is UTC-4 in October 2026), opened Monday 2026-10-05 10:00 local
// (14:00Z) with the default 9-hour allowance and the default alert policy:
// Due Soon after 4.5 business hours (2026-10-05T18:30Z), deadline after 9
// (2026-10-06T14:00Z), follow-up one business-day length (9 hours) after the
// deadline (2026-10-07T14:00Z).
//
// `attemptLiveState` returns the live state key as a string. For a closed
// attempt that key is `closed`, and the final outcome is read with
// `slaAttemptOutcome(attempt, now)` (the attempt's stored `outcome`), as the
// Live state table and SLA-LIVE-001 state; the tests assert both.
//
// Contract choices this file makes where the designs name no detail:
//   - `now` is passed as an ISO UTC string with milliseconds, the same form
//     the stored instants use.
//   - The `directory` argument is an array of user directory records
//     `{ id, name, role, status, programCodes }` (identity-access design,
//     User Directory). Every call builds it through directoryOf() below, so a
//     different container (a Map or an object keyed by ID) is a change there
//     only.
//
// Not asserted, because no design or spec fixes it: the `reason` key of an
// ownership entry created at open, the order of keys in the view object, and
// whether the view's `calendarSnapshot` is the same object or a copy (only
// that it deep-equals the stored snapshot).
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import * as sla from '../../src/domain/sla.js';

const { attemptLiveState, slaAttemptOutcome, attemptView } = sla;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A ULID-shaped suffix (26 Crockford base-32 characters) ending in `n`. */
const ulid = (n) => `01JZ8Q0A1B2C3D4E5F6G7H${String(n).padStart(4, '0')}`;

const PROGRAM = 'HAVEN';

const QAS_USER_ID = `USR-${ulid(11)}`;
const QAS_PREVIOUS_USER_ID = `USR-${ulid(12)}`;
const QA_LEAD_USER_ID = `USR-${ulid(13)}`;
const ADMIN_USER_ID = `USR-${ulid(14)}`;

/** Deep-freezes a fixture so a function that changes its input throws. */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/** The anchor attempt's calendar snapshot (SLA-ATTEMPT-007 shape; holidays from the start date on). */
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

const DEFAULT_ALERT_POLICY = deepFreeze({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null });

const START = '2026-10-05T14:00:00.000Z';
const DUE_SOON = '2026-10-05T18:30:00.000Z';
const DEADLINE = '2026-10-06T14:00:00.000Z';
const FOLLOW_UP = '2026-10-07T14:00:00.000Z';

/** The current (and only) ownership entry of the anchor attempt: the saving QAS. */
function qasOwnerEntry(overrides = {}) {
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
    alertPolicySnapshot: DEFAULT_ALERT_POLICY,
    ownershipHistory: [qasOwnerEntry()],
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

/** The anchor attempt closed `completed` at `closedAtIso` with the given stored outcome. */
function closedAnchor(closedAtIso, outcome) {
  const noncompliant = outcome === 'noncompliant';
  return anchorAttempt({
    ownershipHistory: [qasOwnerEntry({ releasedAtIso: closedAtIso })],
    closedAtIso,
    closureKind: 'completed',
    closureReason: 'submitted',
    closedByUserId: QAS_USER_ID,
    outcome,
    breachedAtIso: noncompliant ? DEADLINE : null,
    breach: noncompliant
      ? {
          breachCategoryId: `BRC-${ulid(41)}`,
          categoryLabelSnapshot: 'Workload',
          explanation: 'Test data: queue backlog delayed this audit.',
          otherReason: '',
          documentedByUserId: QAS_USER_ID,
          documentedAtIso: closedAtIso,
        }
      : null,
    breachDocumentationStatus: noncompliant ? 'documented' : 'not_required',
  });
}

/**
 * A 2-hour `critical` QA Lead review owned by the `qa_lead` pool, opened at
 * the anchor start: Due Soon after 1 business hour (15:00Z), deadline after
 * 2 (16:00Z, Monday 12:00 local), follow-up 9 business hours later (Tuesday
 * 12:00 local, 2026-10-06T16:00Z).
 */
function criticalReview(overrides = {}) {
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
      qasOwnerEntry({
        id: `OWN-${ulid(22)}`,
        ownerKind: 'role_pool',
        ownerUserId: null,
        ownerRole: 'qa_lead',
        ownerNameSnapshot: 'qa_lead',
        assignedByUserId: QAS_USER_ID,
      }),
    ],
    ...overrides,
  });
}

/** One user directory record (identity-access design, User Directory). */
function directoryUser(id, name, role, status = 'active', programCodes = [PROGRAM]) {
  return { id, name, role, status, programCodes };
}

/** The `directory` argument; see the contract choices in the header. */
function directoryOf(users) {
  return deepFreeze(users);
}

/** A directory in which the anchor QAS and a HAVEN QA Lead are both valid owners. */
const VALID_DIRECTORY = directoryOf([
  directoryUser(QAS_USER_ID, 'Avery Quill', 'qas'),
  directoryUser(QAS_PREVIOUS_USER_ID, 'Rowan Marsh', 'qas'),
  directoryUser(QA_LEAD_USER_ID, 'Jordan Vale', 'qa_lead'),
  directoryUser(ADMIN_USER_ID, 'Sam Admin', 'administrator', 'active', []),
]);

const VIEW_KEYS = Object.freeze([
  'attemptId',
  'stageType',
  'liveState',
  'startedAtIso',
  'deadlineIso',
  'dueSoonAtIso',
  'followUpAtIso',
  'allowanceBusinessHours',
  'calendarSnapshot',
  'currentOwner',
  'missingOwnerReason',
]);

// ---------------------------------------------------------------------------
// attemptLiveState
// ---------------------------------------------------------------------------

describe('attemptLiveState on the anchor attempt', () => {
  const attempt = anchorAttempt();

  // @spec SLA-LIVE-002
  it('is on_track from the start until 1 ms before dueSoonAtIso', () => {
    expect(attemptLiveState(attempt, START)).toBe('on_track');
    expect(attemptLiveState(attempt, '2026-10-05T16:00:00.000Z')).toBe('on_track');
    expect(attemptLiveState(attempt, '2026-10-05T18:29:59.999Z')).toBe('on_track');
  });

  // @spec SLA-LIVE-002
  it('is on_track when now is before startedAtIso, since now < dueSoonAtIso', () => {
    expect(attemptLiveState(attempt, '2026-10-05T13:00:00.000Z')).toBe('on_track');
  });

  // @spec SLA-LIVE-003
  it('is due_soon at exactly dueSoonAtIso', () => {
    expect(attemptLiveState(attempt, '2026-10-05T18:30:00.000Z')).toBe('due_soon');
  });

  // @spec SLA-LIVE-003
  it('stays due_soon overnight and up to and including exactly deadlineIso', () => {
    expect(attemptLiveState(attempt, '2026-10-06T03:00:00.000Z')).toBe('due_soon');
    expect(attemptLiveState(attempt, '2026-10-06T13:59:59.999Z')).toBe('due_soon');
    expect(attemptLiveState(attempt, '2026-10-06T14:00:00.000Z')).toBe('due_soon');
  });

  // @spec SLA-LIVE-004
  it('is overdue from 1 ms after deadlineIso until 1 ms before followUpAtIso', () => {
    expect(attemptLiveState(attempt, '2026-10-06T14:00:00.001Z')).toBe('overdue');
    expect(attemptLiveState(attempt, '2026-10-06T16:00:00.000Z')).toBe('overdue');
    expect(attemptLiveState(attempt, '2026-10-07T13:59:59.999Z')).toBe('overdue');
  });

  // @spec SLA-LIVE-005
  it('is overdue_follow_up at exactly followUpAtIso and after it', () => {
    expect(attemptLiveState(attempt, '2026-10-07T14:00:00.000Z')).toBe('overdue_follow_up');
    expect(attemptLiveState(attempt, '2026-10-09T12:00:00.000Z')).toBe('overdue_follow_up');
  });
});

describe('attemptLiveState on a closed attempt', () => {
  const instantsAcrossTheClock = [
    START,
    '2026-10-05T18:30:00.000Z',
    '2026-10-06T14:00:00.001Z',
    '2026-10-07T14:00:00.000Z',
    '2026-10-09T12:00:00.000Z',
  ];

  // @spec SLA-LIVE-001
  it('is closed at every instant once closedAtIso is set, and carries the stored compliant outcome', () => {
    const attempt = closedAnchor('2026-10-05T20:00:00.000Z', 'compliant');
    for (const now of instantsAcrossTheClock) {
      expect(attemptLiveState(attempt, now)).toBe('closed');
      expect(slaAttemptOutcome(attempt, now)).toBe('compliant');
    }
  });

  // @spec SLA-LIVE-001
  it('is closed and carries the stored noncompliant outcome for an attempt closed after its deadline', () => {
    const attempt = closedAnchor('2026-10-06T16:00:00.000Z', 'noncompliant');
    for (const now of instantsAcrossTheClock) {
      expect(attemptLiveState(attempt, now)).toBe('closed');
      expect(slaAttemptOutcome(attempt, now)).toBe('noncompliant');
    }
  });

  // @spec SLA-LIVE-001
  it('is closed and carries not_applicable for an attempt withdrawn before its deadline', () => {
    const attempt = anchorAttempt({
      ownershipHistory: [qasOwnerEntry({ releasedAtIso: '2026-10-05T16:00:00.000Z' })],
      closedAtIso: '2026-10-05T16:00:00.000Z',
      closureKind: 'withdrawn',
      closureReason: 'draft_deleted',
      closedByUserId: ADMIN_USER_ID,
      outcome: 'not_applicable',
      breachDocumentationStatus: 'not_required',
    });
    expect(attemptLiveState(attempt, '2026-10-09T12:00:00.000Z')).toBe('closed');
    expect(slaAttemptOutcome(attempt, '2026-10-09T12:00:00.000Z')).toBe('not_applicable');
  });
});

describe('open attempt past its deadline', () => {
  const attempt = anchorAttempt();

  // @spec SLA-OUTCOME-009
  it('reports noncompliant with live state overdue from 1 ms after the deadline', () => {
    for (const now of ['2026-10-06T14:00:00.001Z', '2026-10-06T16:00:00.000Z', '2026-10-07T13:59:59.999Z']) {
      expect(slaAttemptOutcome(attempt, now)).toBe('noncompliant');
      expect(attemptLiveState(attempt, now)).toBe('overdue');
    }
  });

  // @spec SLA-OUTCOME-009
  it('reports noncompliant with live state overdue_follow_up from followUpAtIso on', () => {
    for (const now of ['2026-10-07T14:00:00.000Z', '2026-10-09T12:00:00.000Z']) {
      expect(slaAttemptOutcome(attempt, now)).toBe('noncompliant');
      expect(attemptLiveState(attempt, now)).toBe('overdue_follow_up');
    }
  });

  // @spec SLA-OUTCOME-009
  it('reports pending with live state due_soon at exactly the deadline, not yet past it', () => {
    expect(slaAttemptOutcome(attempt, DEADLINE)).toBe('pending');
    expect(attemptLiveState(attempt, DEADLINE)).toBe('due_soon');
  });
});

describe('live state reads only the stored instants', () => {
  // @spec SLA-ALLOW-018
  it('follows a stored dueSoonAtIso that disagrees with the frozen alert policy', () => {
    // Policy 0.5 of 9 hours would put Due Soon at 18:30Z; the stored instant is 16:00Z (2 business hours in).
    const attempt = anchorAttempt({ dueSoonAtIso: '2026-10-05T16:00:00.000Z' });
    expect(attemptLiveState(attempt, '2026-10-05T15:59:59.999Z')).toBe('on_track');
    expect(attemptLiveState(attempt, '2026-10-05T16:00:00.000Z')).toBe('due_soon');
    expect(attemptLiveState(attempt, '2026-10-05T17:00:00.000Z')).toBe('due_soon');
  });

  // @spec SLA-ALLOW-018
  it('follows a stored followUpAtIso that disagrees with the frozen alert policy', () => {
    // A null follow-up offset would mean one business day (2026-10-07T14:00Z); the stored instant is 2 hours after the deadline.
    const attempt = anchorAttempt({ followUpAtIso: '2026-10-06T16:00:00.000Z' });
    expect(attemptLiveState(attempt, '2026-10-06T15:59:59.999Z')).toBe('overdue');
    expect(attemptLiveState(attempt, '2026-10-06T16:00:00.000Z')).toBe('overdue_follow_up');
  });

  // @spec SLA-ALLOW-018
  it('gives the same live states after the program configuration changed, since only the stored instants count', () => {
    const original = anchorAttempt();
    // What a later configuration revision would differ in, had the attempt re-read it: another revision and alert policy.
    const reconfigured = anchorAttempt({
      slaConfigRevisionSnapshot: 2,
      alertPolicySnapshot: { dueSoonRemainingFraction: 0.25, followUpAfterOverdueBusinessHours: 2 },
    });
    const instants = [
      '2026-10-05T18:29:59.999Z',
      '2026-10-05T18:30:00.000Z',
      '2026-10-06T14:00:00.000Z',
      '2026-10-06T14:00:00.001Z',
      '2026-10-07T13:59:59.999Z',
      '2026-10-07T14:00:00.000Z',
    ];
    const expected = ['on_track', 'due_soon', 'due_soon', 'overdue', 'overdue', 'overdue_follow_up'];
    expect(instants.map((now) => attemptLiveState(original, now))).toEqual(expected);
    expect(instants.map((now) => attemptLiveState(reconfigured, now))).toEqual(expected);
  });

  // @spec SLA-ALLOW-018
  it('leaves the attempt unchanged (frozen input, no write)', () => {
    const attempt = anchorAttempt();
    const before = JSON.stringify(attempt);
    attemptLiveState(attempt, '2026-10-06T16:00:00.000Z');
    slaAttemptOutcome(attempt, '2026-10-06T16:00:00.000Z');
    attemptView(attempt, '2026-10-06T16:00:00.000Z', VALID_DIRECTORY);
    expect(JSON.stringify(attempt)).toBe(before);
  });
});

describe('attemptLiveState on a critical 2-hour review', () => {
  // @spec SLA-LIVE-002, SLA-LIVE-003, SLA-LIVE-004, SLA-LIVE-005
  it('passes on_track, due_soon, overdue and overdue_follow_up at its own stored instants', () => {
    const attempt = criticalReview();
    expect(attemptLiveState(attempt, '2026-10-05T14:59:59.999Z')).toBe('on_track');
    expect(attemptLiveState(attempt, '2026-10-05T15:00:00.000Z')).toBe('due_soon');
    expect(attemptLiveState(attempt, '2026-10-05T16:00:00.000Z')).toBe('due_soon');
    expect(attemptLiveState(attempt, '2026-10-05T16:00:00.001Z')).toBe('overdue');
    expect(attemptLiveState(attempt, '2026-10-06T16:00:00.000Z')).toBe('overdue_follow_up');
  });
});

// ---------------------------------------------------------------------------
// attemptView
// ---------------------------------------------------------------------------

describe('attemptView', () => {
  // @spec SLA-LIVE-009
  it('returns exactly the 11 keys of the open-attempt shape', () => {
    const view = attemptView(anchorAttempt(), '2026-10-05T18:30:00.000Z', VALID_DIRECTORY);
    expect(Object.keys(view).sort()).toEqual([...VIEW_KEYS].sort());
  });

  // @spec SLA-LIVE-009
  it('copies the stored timing fields and computes liveState at now', () => {
    const attempt = anchorAttempt();
    const view = attemptView(attempt, '2026-10-05T18:30:00.000Z', VALID_DIRECTORY);
    expect(view.attemptId).toBe(attempt.id);
    expect(view.stageType).toBe('qas_submission');
    expect(view.liveState).toBe('due_soon');
    expect(view.startedAtIso).toBe('2026-10-05T14:00:00.000Z');
    expect(view.deadlineIso).toBe('2026-10-06T14:00:00.000Z');
    expect(view.dueSoonAtIso).toBe('2026-10-05T18:30:00.000Z');
    expect(view.followUpAtIso).toBe('2026-10-07T14:00:00.000Z');
    expect(view.allowanceBusinessHours).toBe(9);
    expect(view.calendarSnapshot).toEqual(CALENDAR_SNAPSHOT);
    expect(view.missingOwnerReason).toBeNull();
  });

  // @spec SLA-LIVE-009
  it('gives the same liveState as attemptLiveState at each threshold', () => {
    const attempt = anchorAttempt();
    const cases = [
      ['2026-10-05T18:29:59.999Z', 'on_track'],
      ['2026-10-06T14:00:00.000Z', 'due_soon'],
      ['2026-10-06T14:00:00.001Z', 'overdue'],
      ['2026-10-07T14:00:00.000Z', 'overdue_follow_up'],
    ];
    for (const [now, liveState] of cases) {
      expect(attemptView(attempt, now, VALID_DIRECTORY).liveState).toBe(liveState);
    }
  });

  // @spec SLA-LIVE-013
  it('returns currentOwner as the current ownership entry, mapped to ownershipEntryId', () => {
    const view = attemptView(anchorAttempt(), START, VALID_DIRECTORY);
    expect(view.currentOwner).toEqual({
      ownershipEntryId: `OWN-${ulid(21)}`,
      ownerKind: 'user',
      ownerUserId: QAS_USER_ID,
      ownerRole: 'qas',
      ownerNameSnapshot: 'Avery Quill',
    });
  });

  // @spec SLA-LIVE-013
  it('picks the entry with releasedAtIso null after a reassignment, not the first or a released one', () => {
    const attempt = anchorAttempt({
      ownershipHistory: [
        qasOwnerEntry({
          id: `OWN-${ulid(23)}`,
          ownerUserId: QAS_PREVIOUS_USER_ID,
          ownerNameSnapshot: 'Rowan Marsh',
          assignedByUserId: QAS_PREVIOUS_USER_ID,
          releasedAtIso: '2026-10-05T16:00:00.000Z',
        }),
        qasOwnerEntry({
          assignedAtIso: '2026-10-05T16:00:00.000Z',
          reason: 'Test data: Rowan is out today, Avery takes this audit.',
          assignedByUserId: QA_LEAD_USER_ID,
        }),
      ],
    });
    const view = attemptView(attempt, '2026-10-05T17:00:00.000Z', VALID_DIRECTORY);
    expect(view.currentOwner).toEqual({
      ownershipEntryId: `OWN-${ulid(21)}`,
      ownerKind: 'user',
      ownerUserId: QAS_USER_ID,
      ownerRole: 'qas',
      ownerNameSnapshot: 'Avery Quill',
    });
  });

  // @spec SLA-LIVE-013
  it('returns a role pool owner with ownerUserId null and the pool role', () => {
    const view = attemptView(criticalReview(), START, VALID_DIRECTORY);
    expect(view.currentOwner).toEqual({
      ownershipEntryId: `OWN-${ulid(22)}`,
      ownerKind: 'role_pool',
      ownerUserId: null,
      ownerRole: 'qa_lead',
      ownerNameSnapshot: 'qa_lead',
    });
    expect(view.missingOwnerReason).toBeNull();
  });

  // @spec SLA-LIVE-009
  it('takes missingOwnerReason user_inactive from the directory when the owner was deactivated', () => {
    const directory = directoryOf([
      directoryUser(QAS_USER_ID, 'Avery Quill', 'qas', 'inactive'),
      directoryUser(QA_LEAD_USER_ID, 'Jordan Vale', 'qa_lead'),
    ]);
    const view = attemptView(anchorAttempt(), START, directory);
    expect(view.missingOwnerReason).toBe('user_inactive');
    expect(view.currentOwner.ownerUserId).toBe(QAS_USER_ID);
  });

  // @spec SLA-LIVE-009
  it('takes missingOwnerReason pool_empty when no active QA Lead is assigned to the program', () => {
    const directory = directoryOf([
      directoryUser(QAS_USER_ID, 'Avery Quill', 'qas'),
      directoryUser(QA_LEAD_USER_ID, 'Jordan Vale', 'qa_lead', 'inactive'),
      directoryUser(`USR-${ulid(15)}`, 'Casey Other', 'qa_lead', 'active', ['OTHER']),
    ]);
    const view = attemptView(criticalReview(), START, directory);
    expect(view.missingOwnerReason).toBe('pool_empty');
  });
});
