// Pure fixtures for the SLA ownership, eligibility and action requirement
// tests of the shared domain module (src/domain/sla.js, sub-slice 2d):
// a user directory built from the IAM test accounts, actors, program
// calendar and SLA configuration records, ownership entries, attempts and
// evaluations. No server is started; every value is a plain, deeply frozen
// object, so a domain function that changed its input would throw.
//
// Shapes follow docs/intent/sla/sla-design.md (SLA Attempt Model, Owner
// model, Program Business Calendar, Allowances and Alert Thresholds),
// docs/intent/identity-access/identity-access-design.md (the user directory
// `{ id, name, role, status }` plus `programCodes`; `Actor` from `buildActor`)
// and docs/intent/evaluation-workflow/evaluation-workflow-design.md (the
// evaluation record's assignee fields).
//
// Contract choice where no design fixes it: the `directory` argument is an
// array of directory entries `{ id, name, role, status, programCodes }`, the
// projection DATA's bootstrap carries (data-platform design, Bootstrap).
//
// Timing: every open attempt starts at START_ISO (Monday 2026-10-05 10:00 in
// America/New_York, UTC-4) under the default calendar (09:00 to 18:00, Monday
// to Friday, no holidays) and the default alert policy (Due Soon at half the
// allowance remaining, follow-up one business day after the deadline). The
// instants below are computed by hand:
//   9 h stage:  dueSoon Mon 14:30, deadline Tue 10:00, follow-up Wed 10:00
//   18 h stage: dueSoon Tue 10:00, deadline Wed 10:00, follow-up Thu 10:00
// Earlier, closed attempts are the same instants shifted back by whole weeks
// (no holiday or DST change in between, so the business arithmetic holds).
//
// Test data only: every name below is fictional.

import { capabilitiesFor } from '../../../src/domain/capabilities.js';

import { IAM_TEST_ACCOUNTS } from './iam-test-server.js';
import { testUlid } from './seeded-random.js';
import { START_ISO } from './timings.js';

export { IAM_TEST_ACCOUNTS };

/** The evaluation program of these fixtures and a second program. */
export const PROGRAM = 'HAVEN';
export const OTHER_PROGRAM = 'OTHER';

/** Server time while every open fixture attempt is on track (Mon 12:00 New York). */
export const NOW_ON_TIME = '2026-10-05T16:00:00.000Z';
/** Server time after every open fixture attempt's deadline (Wed 12:00 New York). */
export const NOW_OVERDUE = '2026-10-07T16:00:00.000Z';
/** A reassignment instant inside the first business day (Mon 11:00 New York). */
export const REASSIGNED_AT_ISO = '2026-10-05T15:00:00.000Z';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EXTRA_USERS_MS = Date.parse('2026-02-01T00:00:00.000Z');

/** Deep-freezes a plain value in place and returns it. */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function extraUser(n, key, name, role, programCodes, status = 'active') {
  return deepFreeze({ key, id: `USR-${testUlid(n, EXTRA_USERS_MS)}`, name, role, programCodes: [...programCodes], status });
}

/**
 * Accounts added to IAM_TEST_ACCOUNTS for the ownership rules. `havenNamed`
 * is a QAS literally named "Haven" in another program, and
 * `programNameHolder` holds the program NAME "Haven" instead of its code: in
 * V1.103 eligibility matched program names (WF-22), so both catch a
 * name-based check (SLA-OWNER-016).
 */
export const EXTRA_ACCOUNTS = deepFreeze({
  qasTwo: extraUser(1, 'qasTwo', 'Test Second QAS', 'qas', [PROGRAM]),
  opsTwo: extraUser(2, 'opsTwo', 'Test Second Ops Personnel', 'ops_personnel', [PROGRAM]),
  inactiveQaLead: extraUser(3, 'inactiveQaLead', 'Test Inactive QA Lead', 'qa_lead', [PROGRAM], 'inactive'),
  outsiderQaLead: extraUser(4, 'outsiderQaLead', 'Test Outside QA Lead', 'qa_lead', [OTHER_PROGRAM]),
  inactiveOps: extraUser(5, 'inactiveOps', 'Test Inactive Ops Personnel', 'ops_personnel', [PROGRAM], 'inactive'),
  havenNamed: extraUser(6, 'havenNamed', 'Haven', 'qas', [OTHER_PROGRAM]),
  programNameHolder: extraUser(7, 'programNameHolder', 'Test Program-Name QAS', 'qas', ['Haven']),
  nameTwin: extraUser(8, 'nameTwin', 'Test QAS', 'qas', [PROGRAM]),
});

/** IAM_TEST_ACCOUNTS plus EXTRA_ACCOUNTS, keyed by account key. */
export const ACCOUNTS = deepFreeze({ ...IAM_TEST_ACCOUNTS, ...EXTRA_ACCOUNTS });

/** A copy of an account with some fields changed (same `id`). */
export function changedAccount(account, changes) {
  return deepFreeze({ ...account, ...changes, programCodes: [...(changes.programCodes ?? account.programCodes)] });
}

/**
 * The user directory for the given accounts: an array of
 * `{ id, name, role, status, programCodes }` entries. `accounts` is an array
 * or an object keyed by account key (for example IAM_TEST_ACCOUNTS). An
 * account in `replace` (matched by `id`) is used instead of the original; an
 * id in `omit` is left out.
 */
export function directoryFrom(accounts, { replace = [], omit = [] } = {}) {
  const list = Array.isArray(accounts) ? accounts : Object.values(accounts);
  const byId = new Map(replace.map((a) => [a.id, a]));
  return deepFreeze(
    list
      .filter((a) => !omit.includes(a.id))
      .map((a) => byId.get(a.id) ?? a)
      .map((a) => ({ id: a.id, name: a.name, role: a.role, status: a.status, programCodes: [...a.programCodes] })),
  );
}

/** The directory of every fixture account. */
export const DIRECTORY = directoryFrom(ACCOUNTS);

/** An IAM Actor for an account, as buildActor returns it for a session-less user. */
export function actorFor(account) {
  return Object.freeze({
    userId: account.id,
    role: account.role,
    programCodes: new Set(account.programCodes),
    isAdministrator: account.role === 'administrator',
    capabilities: new Set(capabilitiesFor(account.role)),
    sessionId: null,
    provider: 'seed',
  });
}

let idSeq = 0;

/** A deterministic `<PREFIX>-<ULID>` ID for these fixtures. */
export function fixtureId(prefix) {
  idSeq += 1;
  return `${prefix}-${testUlid(5000 + idSeq)}`;
}

/** Restarts the fixture ID sequence (call in beforeEach for stable IDs). */
export function resetFixtureIds() {
  idSeq = 0;
}

const CALENDAR_ID = `CAL-${testUlid(4001)}`;
const SLA_CONFIG_ID = `SLC-${testUlid(4002)}`;

/** The default programCalendars record (revision 1, no holidays listed). */
export function programCalendar(programCode = PROGRAM) {
  return deepFreeze({
    id: CALENDAR_ID,
    version: 1,
    createdAtIso: '2026-09-01T12:00:00.000Z',
    createdByUserId: IAM_TEST_ACCOUNTS.admin.id,
    updatedAtIso: '2026-09-01T12:00:00.000Z',
    updatedByUserId: IAM_TEST_ACCOUNTS.admin.id,
    programCode,
    revision: 1,
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    holidays: [],
    holidaysCoveredThroughDate: '2027-12-31',
    effectiveFromIso: '2026-09-01T12:00:00.000Z',
    activatedByRequestId: null,
  });
}

/** The default programSlaConfigs record (revision 1, default allowances and alert policy). */
export function programSlaConfig(programCode = PROGRAM) {
  return deepFreeze({
    id: SLA_CONFIG_ID,
    version: 1,
    createdAtIso: '2026-09-01T12:00:00.000Z',
    createdByUserId: IAM_TEST_ACCOUNTS.admin.id,
    updatedAtIso: '2026-09-01T12:00:00.000Z',
    updatedByUserId: IAM_TEST_ACCOUNTS.admin.id,
    programCode,
    revision: 1,
    allowancesBusinessHours: {
      qas_submission: 9,
      qas_rework: 9,
      qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
      ops_coaching: 9,
      qa_lead_verification: 9,
    },
    alertPolicy: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    breachCategoriesRevision: 1,
    effectiveFromIso: '2026-09-01T12:00:00.000Z',
    activatedByRequestId: null,
  });
}

function calendarSnapshot() {
  const c = programCalendar();
  return {
    calendarId: c.id,
    revision: c.revision,
    timezone: c.timezone,
    businessStartLocal: c.businessStartLocal,
    businessEndLocal: c.businessEndLocal,
    workingDays: [...c.workingDays],
    holidays: [],
  };
}

const TIMING = Object.freeze({
  9: Object.freeze({
    startedAtIso: START_ISO,
    dueSoonAtIso: '2026-10-05T18:30:00.000Z',
    deadlineIso: '2026-10-06T14:00:00.000Z',
    followUpAtIso: '2026-10-07T14:00:00.000Z',
  }),
  18: Object.freeze({
    startedAtIso: START_ISO,
    dueSoonAtIso: '2026-10-06T14:00:00.000Z',
    deadlineIso: '2026-10-07T14:00:00.000Z',
    followUpAtIso: '2026-10-08T14:00:00.000Z',
  }),
});

/** The instant `weeks` whole weeks before `iso`. */
export function shiftIso(iso, weeks) {
  return new Date(Date.parse(iso) - weeks * WEEK_MS).toISOString();
}

/** Attempt instants for an allowance of 9 or 18 business hours, `weeksBefore` weeks before START_ISO. */
export function attemptTiming(allowanceBusinessHours, weeksBefore = 0) {
  const t = TIMING[allowanceBusinessHours];
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, shiftIso(v, weeksBefore)]));
}

/**
 * A user-owned ownership entry. `releasedAtIso` null makes it the current owner.
 */
export function userOwner(account, { assignedAtIso = START_ISO, releasedAtIso = null, reason = 'attempt_opened', assignedByUserId = null, nameSnapshot = account.name } = {}) {
  return {
    id: fixtureId('OWN'),
    ownerKind: 'user',
    ownerUserId: account.id,
    ownerRole: null,
    ownerNameSnapshot: nameSnapshot,
    assignedAtIso,
    releasedAtIso,
    reason,
    assignedByUserId,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

/** The `qa_lead` role pool ownership entry. */
export function poolOwner({ assignedAtIso = START_ISO, releasedAtIso = null } = {}) {
  return {
    id: fixtureId('OWN'),
    ownerKind: 'role_pool',
    ownerUserId: null,
    ownerRole: 'qa_lead',
    ownerNameSnapshot: 'qa_lead',
    assignedAtIso,
    releasedAtIso,
    reason: 'attempt_opened',
    assignedByUserId: null,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

const STAGE_ALLOWANCE = Object.freeze({ qas_submission: 9, qas_rework: 9, ops_coaching: 9, qa_lead_verification: 9, qa_lead_review: 18 });

/**
 * An SLA attempt. Open by default (on track at NOW_ON_TIME, overdue at
 * NOW_OVERDUE). Pass `closed: { atIso, kind, reason, byUserId, outcome,
 * breach, breachDocumentationStatus }` for a closed one.
 */
export function buildAttempt({
  stageType,
  ownership,
  programCode = PROGRAM,
  attemptNumber = 1,
  weeksBefore = 0,
  startBasis = 'transition',
  severity = null,
  id = fixtureId('ATT'),
  continuesAttemptId = null,
  chainRootAttemptId = null,
  timing = null,
  closed = null,
}) {
  const allowance = STAGE_ALLOWANCE[stageType];
  const t = timing ?? attemptTiming(allowance, weeksBefore);
  const outcome = closed ? closed.outcome : null;
  return {
    id,
    programCode,
    stageType,
    attemptNumber,
    startedAtIso: t.startedAtIso,
    startBasis,
    allowanceBusinessHours: allowance,
    effectiveSeveritySnapshot: stageType === 'qa_lead_review' || stageType === 'qa_lead_verification' ? severity ?? 'meets_standard' : null,
    deadlineIso: t.deadlineIso,
    dueSoonAtIso: t.dueSoonAtIso,
    followUpAtIso: t.followUpAtIso,
    calendarSnapshot: calendarSnapshot(),
    slaConfigRevisionSnapshot: 1,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    ownershipHistory: ownership,
    closedAtIso: closed ? closed.atIso : null,
    closureKind: closed ? closed.kind ?? 'completed' : null,
    closureReason: closed ? closed.reason : null,
    closedByUserId: closed ? closed.byUserId : null,
    outcome,
    breachedAtIso: outcome === 'noncompliant' ? t.deadlineIso : null,
    breach: closed ? closed.breach ?? null : null,
    breachDocumentationStatus: closed ? closed.breachDocumentationStatus ?? 'not_required' : null,
    continuesAttemptId,
    chainRootAttemptId: chainRootAttemptId ?? id,
  };
}

/** A closure that completed on time, `weeksBefore` weeks before START_ISO (Mon 12:00 New York). */
export function onTimeClosure(reason, byUserId, weeksBefore = 0) {
  return { atIso: shiftIso(NOW_ON_TIME, weeksBefore), kind: 'completed', reason, byUserId, outcome: 'compliant' };
}

/** A documented breach (breach category values are fictional). */
export function documentedBreach(byUserId, atIso) {
  return {
    breachCategoryId: `BRC-${testUlid(4101)}`,
    categoryLabelSnapshot: 'Workload',
    explanation: 'Queue volume exceeded staffing on that day.',
    otherReason: null,
    documentedByUserId: byUserId,
    documentedAtIso: atIso,
  };
}

/** A submitted content version with the given effective severity (meets_standard by default). */
export function buildVersion(versionNumber = 1, severity = 'meets_standard') {
  return {
    id: fixtureId('VER'),
    versionNumber,
    reasonKey: versionNumber === 1 ? 'submitted' : 'resubmitted',
    createdAtIso: START_ISO,
    createdByUserId: IAM_TEST_ACCOUNTS.qas.id,
    createdByRole: 'qas',
    programCode: PROGRAM,
    content: { careNavigatorId: null, encounterLocal: '2026-10-01T09:30', timezone: 'America/New_York', results: {}, flags: {}, overallComment: '' },
    score: 92,
    scoreClassification: 'meets_standard',
    effectiveSeverity: severity,
    configSnapshot: null,
    snippetUses: [],
  };
}

/**
 * An evaluation record (deeply frozen). Defaults: a live draft in HAVEN
 * authored by and assigned to the `qas` account, no Operations assignment,
 * no SLA attempts.
 */
export function buildSlaEvaluation(overrides = {}) {
  return deepFreeze({
    id: fixtureId('EV'),
    version: 3,
    createdAtIso: START_ISO,
    createdByUserId: IAM_TEST_ACCOUNTS.qas.id,
    updatedAtIso: START_ISO,
    updatedByUserId: IAM_TEST_ACCOUNTS.qas.id,
    deleted: null,
    programCode: PROGRAM,
    programNameSnapshot: 'Haven',
    qasUserId: IAM_TEST_ACCOUNTS.qas.id,
    qasNameSnapshot: IAM_TEST_ACCOUNTS.qas.name,
    assignedQasUserId: IAM_TEST_ACCOUNTS.qas.id,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    status: 'draft',
    currentVersionNumber: 0,
    submittedAtIso: null,
    closedAtIso: null,
    content: { careNavigatorId: null, encounterLocal: '2026-10-01T09:30', timezone: 'America/New_York', results: {}, flags: {}, overallComment: '' },
    versions: [],
    reviewDecisions: [],
    reworkHistory: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    administrativeReopenings: [],
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
    slaAttempts: [],
    ...overrides,
  });
}

/** The current ownership entry of an attempt (the one with `releasedAtIso` null). */
export function currentEntry(attempt) {
  const open = attempt.ownershipHistory.filter((e) => e.releasedAtIso === null);
  return open.length === 1 ? open[0] : undefined;
}

/**
 * A comparable key for an `eligibleOwnersFor` element: `pool:<role>` for a
 * role pool, otherwise the user ID (read from `ownerUserId`, `userId` or `id`,
 * since the designs fix the members but not the element shape).
 */
export function ownerKey(element) {
  if (element && element.ownerKind === 'role_pool') return `pool:${element.ownerRole}`;
  return element.ownerUserId ?? element.userId ?? element.id;
}

/** Calls `fn` and returns the thrown value (undefined when nothing was thrown). */
export function thrownBy(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Evaluation scenarios. Each returns a deeply frozen evaluation whose
// assignee fields agree with its attempts' current owners, as EVAL keeps
// them (evaluation-workflow design: `assignedQasUserId` always equals the
// owner of the latest QAS-stage attempt).

const QAS = IAM_TEST_ACCOUNTS.qas;
const QA_LEAD = IAM_TEST_ACCOUNTS.qaLead;
const OPS = IAM_TEST_ACCOUNTS.opsPersonnel;
const ADMIN = IAM_TEST_ACCOUNTS.admin;

function ownerIdOf(ownership) {
  const cur = ownership.find((e) => e.releasedAtIso === null);
  return cur ? cur.ownerUserId : null;
}

/** A live draft with an open `qas_submission` (first save at START_ISO) owned by `owner`. */
export function draftEvaluation(owner = QAS) {
  return buildSlaEvaluation({
    qasUserId: owner.id,
    qasNameSnapshot: owner.name,
    assignedQasUserId: owner.id,
    slaAttempts: [buildAttempt({ stageType: 'qas_submission', startBasis: 'first_save', ownership: [userOwner(owner)] })],
  });
}

/**
 * A `submitted` evaluation: a closed `qas_submission` (one week earlier) with
 * `qasOwnership`, and a `qa_lead_review` pool attempt opened at START_ISO,
 * open unless `reviewClosure` is given.
 */
export function inReviewEvaluation({ qasOwnership = null, reviewClosure = null, programCode = PROGRAM, severity = 'meets_standard' } = {}) {
  const ownership = qasOwnership ?? [userOwner(QAS, { assignedAtIso: shiftIso(START_ISO, 1) })];
  const qasId = ownerIdOf(ownership);
  return buildSlaEvaluation({
    programCode,
    status: 'submitted',
    qasUserId: ownership[0].ownerUserId,
    assignedQasUserId: qasId,
    currentVersionNumber: 1,
    submittedAtIso: shiftIso(NOW_ON_TIME, 1),
    versions: [buildVersion(1, severity)],
    slaAttempts: [
      buildAttempt({ stageType: 'qas_submission', programCode, weeksBefore: 1, startBasis: 'first_save', ownership, closed: onTimeClosure('submitted', qasId, 1) }),
      buildAttempt({ stageType: 'qa_lead_review', programCode, severity, ownership: [poolOwner()], closed: reviewClosure }),
    ],
  });
}

/**
 * A `submitted` evaluation in its second review round: `qas_submission` by
 * `qas` (three weeks earlier), a review returned for rework (two weeks), a
 * `qas_rework` opened for `qas` and reassigned to `qasTwo` before it was
 * resubmitted (one week), and an open `qa_lead_review`.
 */
export function secondRoundEvaluation() {
  const qasTwo = EXTRA_ACCOUNTS.qasTwo;
  const reworkOwnership = [
    userOwner(QAS, { assignedAtIso: shiftIso(START_ISO, 1), releasedAtIso: shiftIso(REASSIGNED_AT_ISO, 1) }),
    userOwner(qasTwo, { assignedAtIso: shiftIso(REASSIGNED_AT_ISO, 1), reason: 'reassigned', assignedByUserId: QA_LEAD.id }),
  ];
  return buildSlaEvaluation({
    status: 'submitted',
    assignedQasUserId: qasTwo.id,
    currentVersionNumber: 2,
    submittedAtIso: shiftIso(NOW_ON_TIME, 3),
    versions: [buildVersion(1), buildVersion(2)],
    slaAttempts: [
      buildAttempt({ stageType: 'qas_submission', weeksBefore: 3, startBasis: 'first_save', ownership: [userOwner(QAS, { assignedAtIso: shiftIso(START_ISO, 3) })], closed: onTimeClosure('submitted', QAS.id, 3) }),
      buildAttempt({ stageType: 'qa_lead_review', weeksBefore: 2, ownership: [poolOwner({ assignedAtIso: shiftIso(START_ISO, 2) })], closed: onTimeClosure('returned_for_rework', QA_LEAD.id, 2) }),
      buildAttempt({ stageType: 'qas_rework', weeksBefore: 1, ownership: reworkOwnership, closed: onTimeClosure('resubmitted', qasTwo.id, 1) }),
      buildAttempt({ stageType: 'qa_lead_review', attemptNumber: 2, ownership: [poolOwner()] }),
    ],
  });
}

/** An `assigned_ops` evaluation whose `ops_coaching` attempt, opened at START_ISO, is owned by `ops`. */
export function assignedOpsEvaluation(ops = OPS) {
  return buildSlaEvaluation({
    status: 'assigned_ops',
    assignedOpsUserId: ops.id,
    assignedOpsNameSnapshot: ops.name,
    opsAssigneeUserIds: [ops.id],
    currentVersionNumber: 1,
    submittedAtIso: shiftIso(NOW_ON_TIME, 2),
    versions: [buildVersion(1)],
    slaAttempts: [
      buildAttempt({ stageType: 'qas_submission', weeksBefore: 2, startBasis: 'first_save', ownership: [userOwner(QAS, { assignedAtIso: shiftIso(START_ISO, 2) })], closed: onTimeClosure('submitted', QAS.id, 2) }),
      buildAttempt({ stageType: 'qa_lead_review', weeksBefore: 1, ownership: [poolOwner({ assignedAtIso: shiftIso(START_ISO, 1) })], closed: onTimeClosure('assigned_to_operations', QA_LEAD.id, 1) }),
      buildAttempt({ stageType: 'ops_coaching', ownership: [userOwner(ops, { assignedByUserId: QA_LEAD.id })] }),
    ],
  });
}

/**
 * A `coaching_delivered` evaluation: `ops_coaching` (one week earlier) with
 * `opsOwnership`, then a `qa_lead_verification` pool attempt opened at
 * START_ISO, open unless `verificationClosure` is given.
 */
export function coachingDeliveredEvaluation({ opsOwnership = null, verificationClosure = null } = {}) {
  const ownership = opsOwnership ?? [userOwner(OPS, { assignedAtIso: shiftIso(START_ISO, 1), assignedByUserId: QA_LEAD.id })];
  const opsId = ownerIdOf(ownership);
  return buildSlaEvaluation({
    status: 'coaching_delivered',
    assignedOpsUserId: opsId,
    opsAssigneeUserIds: [...new Set(ownership.map((e) => e.ownerUserId))],
    currentVersionNumber: 1,
    submittedAtIso: shiftIso(NOW_ON_TIME, 3),
    versions: [buildVersion(1)],
    slaAttempts: [
      buildAttempt({ stageType: 'qas_submission', weeksBefore: 3, startBasis: 'first_save', ownership: [userOwner(QAS, { assignedAtIso: shiftIso(START_ISO, 3) })], closed: onTimeClosure('submitted', QAS.id, 3) }),
      buildAttempt({ stageType: 'qa_lead_review', weeksBefore: 2, ownership: [poolOwner({ assignedAtIso: shiftIso(START_ISO, 2) })], closed: onTimeClosure('assigned_to_operations', QA_LEAD.id, 2) }),
      buildAttempt({ stageType: 'ops_coaching', weeksBefore: 1, ownership, closed: onTimeClosure('coaching_submitted', opsId, 1) }),
      buildAttempt({ stageType: 'qa_lead_verification', ownership: [poolOwner()], closed: verificationClosure }),
    ],
  });
}

/** A `closed` evaluation (not escalated): every attempt closed, none open. */
export function closedEvaluation() {
  return buildSlaEvaluation({
    status: 'closed',
    currentVersionNumber: 1,
    submittedAtIso: shiftIso(NOW_ON_TIME, 1),
    closedAtIso: NOW_ON_TIME,
    versions: [buildVersion(1)],
    closure: { id: fixtureId('HIS'), kind: 'not_escalated', atIso: NOW_ON_TIME, byUserId: QA_LEAD.id, comment: null },
    slaAttempts: [
      buildAttempt({ stageType: 'qas_submission', weeksBefore: 1, startBasis: 'first_save', ownership: [userOwner(QAS, { assignedAtIso: shiftIso(START_ISO, 1) })], closed: onTimeClosure('submitted', QAS.id, 1) }),
      buildAttempt({ stageType: 'qa_lead_review', ownership: [poolOwner()], closed: onTimeClosure('closed_not_escalated', QA_LEAD.id) }),
    ],
  });
}

/**
 * The `qas_submission` withdrawn when a draft owned by `owner` was deleted.
 * `outcome` `noncompliant`: deleted after its deadline with documented
 * breach; `not_applicable`: deleted on time.
 */
export function withdrawnSubmission(outcome, owner = QAS) {
  const late = outcome === 'noncompliant';
  const atIso = late ? '2026-10-06T15:00:00.000Z' : NOW_ON_TIME;
  return buildAttempt({
    stageType: 'qas_submission',
    startBasis: 'first_save',
    ownership: [userOwner(owner)],
    closed: {
      atIso,
      kind: 'withdrawn',
      reason: 'draft_deleted',
      byUserId: ADMIN.id,
      outcome,
      breach: late ? documentedBreach(ADMIN.id, atIso) : null,
      breachDocumentationStatus: late ? 'documented' : 'not_required',
    },
  });
}

/** A soft-deleted draft whose `qas_submission` was withdrawn with the given outcome. */
export function deletedDraftEvaluation(outcome, owner = QAS) {
  const withdrawn = withdrawnSubmission(outcome, owner);
  return buildSlaEvaluation({
    qasUserId: owner.id,
    assignedQasUserId: owner.id,
    deleted: { atIso: withdrawn.closedAtIso, byUserId: ADMIN.id, reason: 'Duplicate draft entered by mistake.' },
    slaAttempts: [withdrawn],
  });
}

/**
 * A restored draft: the withdrawn `qas_submission` (with the given outcome)
 * and its open restore continuation, which keeps the predecessor's start,
 * deadline, number and chain root.
 */
export function restoredDraftEvaluation(predecessorOutcome) {
  const withdrawn = withdrawnSubmission(predecessorOutcome);
  const continuation = buildAttempt({
    stageType: 'qas_submission',
    startBasis: 'restore_continuation',
    ownership: [userOwner(QAS, { assignedAtIso: '2026-10-06T16:00:00.000Z', assignedByUserId: ADMIN.id })],
    continuesAttemptId: withdrawn.id,
    chainRootAttemptId: withdrawn.chainRootAttemptId,
  });
  return buildSlaEvaluation({ slaAttempts: [withdrawn, continuation] });
}
