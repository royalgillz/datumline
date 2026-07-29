// Fixtures for the SLA attempt closing, outcome and breach documentation tests
// of sub-slice 2d (tests/domain/sla-attempt-close.test.js,
// sla-outcomes.test.js, sla-breach-documentation.test.js,
// sla-phase1-ports.test.js and tests/server/sla/error-ranking.test.js).
//
// Record shapes follow docs/intent/sla/sla-design.md: SLA Attempt Model (the
// attempt field table), Owner model (the ownership entry), Restore
// continuation (the copied fields of a continuation), Breach Category
// Governance (`{ id, programCode, label, active, order, kind }`) and Program
// Business Calendar / Allowances and Alert Thresholds (the calendar and SLA
// configuration records `openAttempt` takes).
//
// The anchor attempt is a `qas_submission` attempt of the `HAVEN` program
// opened by the QAS's first save on Monday 2026-10-05 at 10:00 New York time
// (14:00Z, the server tests' START_ISO) with the default 9-hour allowance
// under the 09:00 to 18:00, Monday to Friday calendar:
//   - deadlineIso   2026-10-06T14:00:00.000Z (8 h on Monday, 1 h on Tuesday)
//   - dueSoonAtIso  2026-10-05T18:30:00.000Z (4.5 h, the 0.5 fraction)
//   - followUpAtIso 2026-10-07T14:00:00.000Z (one business day after the deadline)
//
// Contract choices where no design fixes the detail (each test file repeats
// the ones it relies on):
//   - The user `directory` passed to `openAttempt` and
//     `continueWithdrawnAttempt` is IAM's directory projection as an array of
//     `{ id, name, role, status, programCodes }` (identity-access design,
//     User Directory; data-platform design, Bootstrap row).
//   - The initial ownership entry's `reason` is null.
//
// Test data only: no record holds PHI.

import { TEST_USER } from './record-builders.js';
import { testUlid } from './seeded-random.js';

export const PROGRAM_CODE = 'HAVEN';
export const FOREIGN_PROGRAM_CODE = 'NOVA';

const ID_MS = Date.parse('2026-10-05T14:00:00.000Z');

/** A deterministic `ATT-<ULID>`. */
export function attemptIdOf(n) {
  return `ATT-${testUlid(n, ID_MS)}`;
}

/** A deterministic `OWN-<ULID>`. */
export function ownershipEntryIdOf(n) {
  return `OWN-${testUlid(n, ID_MS)}`;
}

/** A deterministic `BRC-<ULID>`. */
export function breachCategoryIdOf(n) {
  return `BRC-${testUlid(n, Date.parse('2026-01-01T00:00:00.000Z'))}`;
}

/** The instants of the anchor attempt. */
export const ANCHOR = Object.freeze({
  startIso: '2026-10-05T14:00:00.000Z',
  dueSoonAtIso: '2026-10-05T18:30:00.000Z',
  deadlineIso: '2026-10-06T14:00:00.000Z',
  justLateIso: '2026-10-06T14:00:00.001Z',
  followUpAtIso: '2026-10-07T14:00:00.000Z',
  /** Monday 17:00 local, two business hours before the deadline. */
  onTimeIso: '2026-10-05T21:00:00.000Z',
  /** One hour after the deadline (Tuesday 11:00 local). */
  lateIso: '2026-10-06T15:00:00.000Z',
  /** Two days after the deadline (Thursday 11:00 local). */
  muchLaterIso: '2026-10-08T15:00:00.000Z',
});

export const USERS = Object.freeze({
  admin: TEST_USER.admin,
  qas: TEST_USER.qas,
  qaLead: TEST_USER.qaLead,
  opsPersonnel: TEST_USER.opsPersonnel,
  opsLead: TEST_USER.opsLead,
  director: TEST_USER.director,
  inactive: TEST_USER.inactive,
});

/** IAM's directory projection of the test users (see the contract note above). */
export const DIRECTORY = Object.freeze(
  Object.values(TEST_USER).map((u) =>
    Object.freeze({ id: u.id, name: u.name, role: u.role, status: u.status, programCodes: Object.freeze([...u.programCodes]) }),
  ),
);

const WORKING_DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']);

/** US federal holidays (observed) from 2026-10-05 through 366 days later. */
const SNAPSHOT_HOLIDAYS = Object.freeze(
  [
    ['2026-10-12', 'Columbus Day'],
    ['2026-11-11', 'Veterans Day'],
    ['2026-11-26', 'Thanksgiving Day'],
    ['2026-12-25', 'Christmas Day'],
    ['2027-01-01', 'New Year Day'],
    ['2027-01-18', 'Martin Luther King Jr. Day'],
    ['2027-02-15', 'Washington Birthday'],
    ['2027-05-31', 'Memorial Day'],
    ['2027-06-18', 'Juneteenth'],
    ['2027-07-05', 'Independence Day'],
    ['2027-09-06', 'Labor Day'],
  ].map(([holidayDate, label]) => Object.freeze({ holidayDate, label })),
);

export const CALENDAR_ID = `CAL-${testUlid(1, Date.parse('2026-01-01T00:00:00.000Z'))}`;
export const SLA_CONFIG_ID = `SLC-${testUlid(1, Date.parse('2026-01-01T00:00:00.000Z'))}`;

/** The frozen calendar snapshot of the anchor attempt (SLA-ATTEMPT-007). */
export const CALENDAR_SNAPSHOT = Object.freeze({
  calendarId: CALENDAR_ID,
  revision: 1,
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: WORKING_DAYS,
  holidays: SNAPSHOT_HOLIDAYS,
});

/** The HAVEN `programCalendars` record (revision 1, defaults, federal holidays 2026 and 2027). */
export const PROGRAM_CALENDAR = Object.freeze({
  id: CALENDAR_ID,
  version: 1,
  createdAtIso: '2026-01-02T14:00:00.000Z',
  createdByUserId: TEST_USER.admin.id,
  updatedAtIso: '2026-01-02T14:00:00.000Z',
  updatedByUserId: TEST_USER.admin.id,
  programCode: PROGRAM_CODE,
  revision: 1,
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: WORKING_DAYS,
  holidays: Object.freeze([
    Object.freeze({ holidayDate: '2026-01-01', label: 'New Year Day' }),
    Object.freeze({ holidayDate: '2026-01-19', label: 'Martin Luther King Jr. Day' }),
    Object.freeze({ holidayDate: '2026-02-16', label: 'Washington Birthday' }),
    Object.freeze({ holidayDate: '2026-05-25', label: 'Memorial Day' }),
    Object.freeze({ holidayDate: '2026-06-19', label: 'Juneteenth' }),
    Object.freeze({ holidayDate: '2026-07-03', label: 'Independence Day' }),
    Object.freeze({ holidayDate: '2026-09-07', label: 'Labor Day' }),
    ...SNAPSHOT_HOLIDAYS,
    Object.freeze({ holidayDate: '2027-10-11', label: 'Columbus Day' }),
    Object.freeze({ holidayDate: '2027-11-11', label: 'Veterans Day' }),
    Object.freeze({ holidayDate: '2027-11-25', label: 'Thanksgiving Day' }),
    Object.freeze({ holidayDate: '2027-12-24', label: 'Christmas Day' }),
    Object.freeze({ holidayDate: '2027-12-31', label: 'New Year Day' }),
  ]),
  holidaysCoveredThroughDate: '2027-12-31',
  effectiveFromIso: '2026-01-02T14:00:00.000Z',
  activatedByRequestId: null,
});

/** The HAVEN `programSlaConfigs` record with the design's defaults. */
export const PROGRAM_SLA_CONFIG = Object.freeze({
  id: SLA_CONFIG_ID,
  version: 1,
  createdAtIso: '2026-01-02T14:00:00.000Z',
  createdByUserId: TEST_USER.admin.id,
  updatedAtIso: '2026-01-02T14:00:00.000Z',
  updatedByUserId: TEST_USER.admin.id,
  programCode: PROGRAM_CODE,
  revision: 1,
  allowancesBusinessHours: Object.freeze({
    qas_submission: 9,
    qas_rework: 9,
    qa_lead_review: Object.freeze({ critical: 2, high: 9, medium: 18, meets_standard: 18 }),
    ops_coaching: 9,
    qa_lead_verification: 9,
  }),
  alertPolicy: Object.freeze({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null }),
  breachCategoriesRevision: 1,
  effectiveFromIso: '2026-01-02T14:00:00.000Z',
  activatedByRequestId: null,
});

function category(n, programCode, label, order, kind, active) {
  return Object.freeze({ id: breachCategoryIdOf(n), programCode, label, active, order, kind });
}

/** HAVEN breach categories: three active (one of them Other) and one inactive. */
export const CATEGORY = Object.freeze({
  workload: category(1, PROGRAM_CODE, 'Workload', 1, 'standard', true),
  awaitingInformation: category(2, PROGRAM_CODE, 'Awaiting information', 2, 'standard', true),
  systemIssueInactive: category(3, PROGRAM_CODE, 'System issue', 3, 'standard', false),
  other: category(4, PROGRAM_CODE, 'Other', 4, 'other', true),
  foreignWorkload: category(5, FOREIGN_PROGRAM_CODE, 'Workload', 1, 'standard', true),
});

/** The program's active categories at action time, in `order` (what EVAL passes as `activeCategories`). */
export const ACTIVE_CATEGORIES = Object.freeze([CATEGORY.workload, CATEGORY.awaitingInformation, CATEGORY.other]);

/** `details.categories` of a BREACH_DOCUMENTATION_REQUIRED error for ACTIVE_CATEGORIES (SLA-BREACH-013). */
export const ACTIVE_CATEGORY_DETAILS = Object.freeze(
  ACTIVE_CATEGORIES.map(({ id, label, order, kind }) => Object.freeze({ id, label, order, kind })),
);

/** The breach category fixed in the design's error example message. */
export const BREACH_REQUIRED_MESSAGE = 'This stage passed its deadline. Choose a breach category and explain the delay to continue.';
export const SHORT_EXPLANATION_MESSAGE = 'Explain the delay in at least 10 characters.';

/** A valid breach input for a standard category (SLA-BREACH-003). */
export function validBreach(overrides = {}) {
  return {
    breachCategoryId: CATEGORY.workload.id,
    explanation: 'Queue volume exceeded capacity for the day.',
    otherReason: '',
    ...overrides,
  };
}

/** A valid breach input for the Other category. */
export function validOtherBreach(overrides = {}) {
  return {
    breachCategoryId: CATEGORY.other.id,
    explanation: 'Recording access was blocked all morning.',
    otherReason: 'Vendor outage blocked recording access.',
    ...overrides,
  };
}

/** The stage each closure reason ends (SLA design, Stage transitions driven by EVAL actions). */
export const COMPLETION_REASON_STAGE = Object.freeze({
  submitted: 'qas_submission',
  resubmitted: 'qas_rework',
  closed_not_escalated: 'qa_lead_review',
  returned_for_rework: 'qa_lead_review',
  assigned_to_operations: 'qa_lead_review',
  coaching_submitted: 'ops_coaching',
  coaching_returned: 'qa_lead_verification',
  coaching_accepted: 'qa_lead_verification',
});

export const WITHDRAWAL_REASON_STAGE = Object.freeze({
  reopened_by_admin: 'ops_coaching',
  draft_deleted: 'qas_submission',
});

/** The ten closure reason keys (SLA-ATTEMPT-011). */
export const CLOSURE_REASONS = Object.freeze([...Object.keys(COMPLETION_REASON_STAGE), ...Object.keys(WITHDRAWAL_REASON_STAGE)]);

const OWNER_FOR_STAGE = Object.freeze({
  qas_submission: { ownerKind: 'user', user: TEST_USER.qas, ownerRole: 'qas' },
  qas_rework: { ownerKind: 'user', user: TEST_USER.qas, ownerRole: 'qas' },
  qa_lead_review: { ownerKind: 'role_pool', user: null, ownerRole: 'qa_lead' },
  ops_coaching: { ownerKind: 'user', user: TEST_USER.opsPersonnel, ownerRole: 'ops_personnel' },
  qa_lead_verification: { ownerKind: 'role_pool', user: null, ownerRole: 'qa_lead' },
});

/** The ownership entry created when an attempt of `stageType` opens. */
export function ownershipEntry({ n = 1, stageType = 'qas_submission', assignedAtIso = ANCHOR.startIso, releasedAtIso = null } = {}) {
  const owner = OWNER_FOR_STAGE[stageType];
  return {
    id: ownershipEntryIdOf(n),
    ownerKind: owner.ownerKind,
    ownerUserId: owner.user ? owner.user.id : null,
    ownerRole: owner.ownerRole,
    ownerNameSnapshot: owner.user ? owner.user.name : owner.ownerRole,
    assignedAtIso,
    releasedAtIso,
    reason: null,
    assignedByUserId: owner.user ? owner.user.id : TEST_USER.qas.id,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

/**
 * An open attempt with the anchor timing. `stageType` changes only the stage
 * key, owner and severity snapshot; the frozen instants stay the anchor's.
 */
export function buildOpenAttempt(overrides = {}) {
  const n = overrides.n ?? 1;
  const stageType = overrides.stageType ?? 'qas_submission';
  const id = overrides.id ?? attemptIdOf(n);
  const severity = stageType === 'qa_lead_review' || stageType === 'qa_lead_verification' ? 'high' : null;
  const { n: _n, ...rest } = overrides;
  return {
    id,
    programCode: PROGRAM_CODE,
    stageType,
    attemptNumber: 1,
    startedAtIso: ANCHOR.startIso,
    startBasis: stageType === 'qas_submission' ? 'first_save' : 'transition',
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: severity,
    deadlineIso: ANCHOR.deadlineIso,
    dueSoonAtIso: ANCHOR.dueSoonAtIso,
    followUpAtIso: ANCHOR.followUpAtIso,
    calendarSnapshot: CALENDAR_SNAPSHOT,
    slaConfigRevisionSnapshot: 1,
    alertPolicySnapshot: PROGRAM_SLA_CONFIG.alertPolicy,
    ownershipHistory: [ownershipEntry({ n, stageType })],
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
    ...rest,
  };
}

/** The breach as stored on a closed attempt (SLA design, SLA Attempt Model). */
export function storedBreach(overrides = {}) {
  return {
    breachCategoryId: CATEGORY.workload.id,
    categoryLabelSnapshot: 'Workload',
    explanation: 'Queue volume exceeded capacity for the day.',
    otherReason: null,
    documentedByUserId: TEST_USER.qas.id,
    documentedAtIso: ANCHOR.lateIso,
    ...overrides,
  };
}

/** An evaluation holding the given attempts (only the fields SLA reads, plus the envelope). */
export function buildEvaluation({ attempts = [buildOpenAttempt()], status = 'draft', ...rest } = {}) {
  return {
    id: 'EV-1061',
    version: 4,
    createdAtIso: ANCHOR.startIso,
    createdByUserId: TEST_USER.qas.id,
    updatedAtIso: ANCHOR.startIso,
    updatedByUserId: TEST_USER.qas.id,
    programCode: PROGRAM_CODE,
    status,
    deleted: false,
    assignedQasUserId: TEST_USER.qas.id,
    assignedOpsUserId: null,
    opsAssigneeUserIds: [],
    slaAttempts: attempts,
    ...rest,
  };
}

/** The evaluation with the one open anchor `qas_submission` attempt. */
export function anchorEvaluation() {
  return buildEvaluation({ attempts: [buildOpenAttempt()] });
}

/** A status that holds an open attempt of the stage (SLA design, INV-3). */
export const STATUS_FOR_STAGE = Object.freeze({
  qas_submission: 'draft',
  qas_rework: 'returned',
  qa_lead_review: 'submitted',
  ops_coaching: 'assigned_ops',
  qa_lead_verification: 'coaching_delivered',
});

/** An evaluation with one open anchor-timed attempt of `stageType`. */
export function evaluationWithOpenStage(stageType) {
  return buildEvaluation({ status: STATUS_FOR_STAGE[stageType], attempts: [buildOpenAttempt({ stageType })] });
}

/**
 * A deleted-and-restored draft: the withdrawn predecessor and its open
 * restore continuation (SLA design, Restore continuation).
 * `predecessorOutcome` is `noncompliant` (withdrawn late, documented) or
 * `not_applicable` (withdrawn on time).
 */
export function continuationChain({ predecessorOutcome = 'noncompliant' } = {}) {
  const late = predecessorOutcome === 'noncompliant';
  const withdrawnAtIso = late ? ANCHOR.lateIso : ANCHOR.onTimeIso;
  const predecessor = buildOpenAttempt({
    n: 1,
    ownershipHistory: [ownershipEntry({ n: 1, releasedAtIso: withdrawnAtIso })],
    closedAtIso: withdrawnAtIso,
    closureKind: 'withdrawn',
    closureReason: 'draft_deleted',
    closedByUserId: TEST_USER.admin.id,
    outcome: predecessorOutcome,
    breachedAtIso: late ? ANCHOR.deadlineIso : null,
    breach: late ? storedBreach({ documentedByUserId: TEST_USER.admin.id, documentedAtIso: withdrawnAtIso }) : null,
    breachDocumentationStatus: late ? 'documented' : 'not_required',
  });
  const restoredAtIso = '2026-10-06T16:00:00.000Z';
  const continuation = buildOpenAttempt({
    n: 2,
    startBasis: 'restore_continuation',
    continuesAttemptId: predecessor.id,
    chainRootAttemptId: predecessor.id,
    ownershipHistory: [{ ...ownershipEntry({ n: 2, assignedAtIso: restoredAtIso }), assignedByUserId: TEST_USER.admin.id }],
  });
  return { evaluation: buildEvaluation({ attempts: [predecessor, continuation] }), predecessor, continuation, restoredAtIso };
}

/** The attempt with `id` in an evaluation's `slaAttempts`. */
export function attemptById(evaluation, id) {
  return (evaluation?.slaAttempts ?? []).find((a) => a.id === id) ?? null;
}

/** Freezes a value and everything reachable from it; returns the value. */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/** A deep copy of a JSON-shaped value (for comparing an input before and after a call). */
export function snapshotOf(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Runs fn and returns what it throws; fails when it does not throw. */
export function thrownBy(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the call to throw, but it returned normally.');
}
