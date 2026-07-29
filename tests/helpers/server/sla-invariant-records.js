// Evaluation and SLA attempt records for the SLA invariant tests (sub-slice
// 2d, area A5). Pure builders: no server module is imported, so the domain
// test tests/domain/sla-invariants.test.js can use them as well as the server
// and API tests.
//
// Shapes follow docs/intent/sla/sla-design.md (SLA Attempt Model, Owner
// model, Restore continuation, Outcome rules) and the evaluation record of
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (status,
// deleted, submittedAtIso, closedAtIso, encounterFirstEnteredAtIso,
// content.encounterLocal, slaAttempts[]).
//
// Timing. Every attempt runs on the HAVEN calendar (America/New_York, 09:00
// to 18:00, Monday to Friday, US federal holidays) with a 9-hour allowance
// (`qa_lead_review` and `qa_lead_verification` carry severity `high`, whose
// allowance is 9) and the default alert policy (Due Soon at half the
// allowance remaining, follow-up one business day after the deadline). Two
// slots give hand-checked instants (all dates in October 2026, EDT = UTC-4):
//   - 'am': opens 10:00 local (14:00Z) on business day d; Due Soon 14:30
//     local (18:30Z) the same day; deadline 10:00 local on day d+1; follow-up
//     10:00 local on day d+2; completes at 12:00 local (16:00Z) on day d.
//   - 'pm': opens 12:00 local (16:00Z) on day d (the 'am' completion
//     instant, so the next stage starts when the previous one closes); Due
//     Soon 16:30 local (20:30Z) on day d; deadline 12:00 local on day d+1;
//     follow-up 12:00 local on day d+2; completes at 10:00 local (14:00Z) on
//     day d+1, when the next 'am' stage opens.
// Business days skip the weekend of 10 and 11 October and the observed
// Columbus Day holiday on 12 October.
//
// Test data only: every user is a fictional stub account and no record holds
// PHI.

import { TEST_PROGRAM_CODE, TEST_USER } from './record-builders.js';
import { testUlid } from './seeded-random.js';

/** Business days of the HAVEN calendar used by the slots (index = day). */
export const BUSINESS_DAYS = Object.freeze([
  '2026-10-05',
  '2026-10-06',
  '2026-10-07',
  '2026-10-08',
  '2026-10-09',
  '2026-10-13',
  '2026-10-14',
  '2026-10-15',
  '2026-10-16',
]);

/** The invariant codes checkSlaInvariants names (sla-design.md, Code modules, Registration). */
export const SLA_INVARIANT_CODES = Object.freeze(
  Array.from({ length: 10 }, (_, i) => `sla_inv_${i + 1}`),
);

/** The four attempt outcomes the system may report (SLA-INV-029), plus null for an open attempt's stored field. */
export const SLA_OUTCOMES = Object.freeze(['pending', 'compliant', 'noncompliant', 'not_applicable']);

/** Stub users who own, close and document stages (fictional accounts from record-builders.js). */
export const SLA_USERS = Object.freeze({
  admin: TEST_USER.admin,
  qas: TEST_USER.qas,
  qaLead: TEST_USER.qaLead,
  ops: TEST_USER.opsPersonnel,
});

const CALENDAR_ID = `CAL-${testUlid(7001)}`;
const BREACH_CATEGORY_ID = `BRC-${testUlid(7002)}`;

/** The US federal holidays dated from 2026-10-05 to 366 days after it (the snapshot window). */
const SNAPSHOT_HOLIDAYS = Object.freeze([
  { holidayDate: '2026-10-12', label: 'Columbus Day' },
  { holidayDate: '2026-11-11', label: 'Veterans Day' },
  { holidayDate: '2026-11-26', label: 'Thanksgiving Day' },
  { holidayDate: '2026-12-25', label: 'Christmas Day' },
  { holidayDate: '2027-01-01', label: 'New Year Day' },
  { holidayDate: '2027-01-18', label: 'Birthday of Martin Luther King, Jr.' },
  { holidayDate: '2027-02-15', label: 'Washington Birthday' },
  { holidayDate: '2027-05-31', label: 'Memorial Day' },
  { holidayDate: '2027-06-18', label: 'Juneteenth National Independence Day' },
  { holidayDate: '2027-07-05', label: 'Independence Day' },
  { holidayDate: '2027-09-06', label: 'Labor Day' },
]);

/** The keys of a complete calendarSnapshot (SLA Attempt Model). */
export const CALENDAR_SNAPSHOT_KEYS = Object.freeze([
  'calendarId',
  'revision',
  'timezone',
  'businessStartLocal',
  'businessEndLocal',
  'workingDays',
  'holidays',
]);

let seq = 0;

/** Restarts the attempt and ownership-entry ID sequence (call in beforeEach). */
export function resetSlaRecordIds() {
  seq = 0;
}

function nextId(prefix) {
  seq += 1;
  return `${prefix}-${testUlid(7100 + seq)}`;
}

function at(day, time) {
  const date = BUSINESS_DAYS[day];
  if (!date) throw new RangeError(`No business day ${day} in BUSINESS_DAYS.`);
  return `${date}T${time}.000Z`;
}

/**
 * The frozen instants of an attempt opened in a slot, and the instant at
 * which it completes on time.
 * @param {number} day index into BUSINESS_DAYS
 * @param {'am' | 'pm'} slot
 */
export function slotTimes(day, slot) {
  if (slot === 'am') {
    return {
      startedAtIso: at(day, '14:00:00'),
      dueSoonAtIso: at(day, '18:30:00'),
      deadlineIso: at(day + 1, '14:00:00'),
      followUpAtIso: at(day + 2, '14:00:00'),
      onTimeCloseIso: at(day, '16:00:00'),
    };
  }
  if (slot === 'pm') {
    return {
      startedAtIso: at(day, '16:00:00'),
      dueSoonAtIso: at(day, '20:30:00'),
      deadlineIso: at(day + 1, '16:00:00'),
      followUpAtIso: at(day + 2, '16:00:00'),
      onTimeCloseIso: at(day + 1, '14:00:00'),
    };
  }
  throw new RangeError(`Unknown slot ${slot}.`);
}

/** A complete calendarSnapshot of the HAVEN calendar, revision 1. */
export function calendarSnapshot() {
  return {
    calendarId: CALENDAR_ID,
    revision: 1,
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    holidays: SNAPSHOT_HOLIDAYS.map((h) => ({ ...h })),
  };
}

/**
 * An ownership entry (Owner model). `owner` is `{ ownerKind: 'user', user }`
 * or `{ ownerKind: 'role_pool', ownerRole }`.
 */
export function ownershipEntry({ owner, assignedAtIso, releasedAtIso = null, reason = null, assignedByUserId = null, alreadyDueSoon = false, alreadyOverdue = false }) {
  const isUser = owner.ownerKind === 'user';
  return {
    id: nextId('OWN'),
    ownerKind: owner.ownerKind,
    ownerUserId: isUser ? owner.user.id : null,
    ownerRole: isUser ? owner.user.role : owner.ownerRole,
    ownerNameSnapshot: isUser ? owner.user.name : owner.ownerRole,
    assignedAtIso,
    releasedAtIso,
    reason,
    assignedByUserId,
    alreadyDueSoonAtAssignment: alreadyDueSoon,
    alreadyOverdueAtAssignment: alreadyOverdue,
  };
}

const DEFAULT_OWNER = Object.freeze({
  qas_submission: { ownerKind: 'user', user: SLA_USERS.qas },
  qas_rework: { ownerKind: 'user', user: SLA_USERS.qas },
  qa_lead_review: { ownerKind: 'role_pool', ownerRole: 'qa_lead' },
  ops_coaching: { ownerKind: 'user', user: SLA_USERS.ops },
  qa_lead_verification: { ownerKind: 'role_pool', ownerRole: 'qa_lead' },
});

const SEVERITY = Object.freeze({ qa_lead_review: 'high', qa_lead_verification: 'high' });

/**
 * An open attempt. Times come from `slot` on `day` unless given explicitly.
 * @param {{ stageType: string, day?: number, slot?: 'am' | 'pm', attemptNumber?: number, startBasis?: string, times?: object, owner?: object }} spec
 */
export function openAttempt({ stageType, day = 0, slot = 'am', attemptNumber = 1, startBasis, times, owner }) {
  const t = times ?? slotTimes(day, slot);
  const id = nextId('ATT');
  return {
    id,
    programCode: TEST_PROGRAM_CODE,
    stageType,
    attemptNumber,
    startedAtIso: t.startedAtIso,
    startBasis: startBasis ?? (stageType === 'qas_submission' ? 'first_save' : 'transition'),
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: SEVERITY[stageType] ?? null,
    deadlineIso: t.deadlineIso,
    dueSoonAtIso: t.dueSoonAtIso,
    followUpAtIso: t.followUpAtIso,
    calendarSnapshot: calendarSnapshot(),
    slaConfigRevisionSnapshot: 1,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    ownershipHistory: [ownershipEntry({ owner: owner ?? DEFAULT_OWNER[stageType], assignedAtIso: t.startedAtIso })],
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
  };
}

/** The outcome stored at close (Outcome rules): on time completed is compliant, on time withdrawn not_applicable, late noncompliant. */
export function outcomeAtClose(kind, closedAtIso, deadlineIso) {
  if (Date.parse(closedAtIso) > Date.parse(deadlineIso)) return 'noncompliant';
  return kind === 'completed' ? 'compliant' : 'not_applicable';
}

/**
 * The attempt closed as the design stores it. A late close carries breach
 * documentation by `byUserId` unless `documentedOnPredecessor` is set.
 * @param {object} attempt an open attempt
 * @param {{ kind?: 'completed' | 'withdrawn', reason: string, atIso?: string, byUserId: string, documentedOnPredecessor?: boolean }} close
 */
export function closeAttempt(attempt, { kind = 'completed', reason, atIso, byUserId, documentedOnPredecessor = false }) {
  const closedAtIso = atIso ?? null;
  if (!closedAtIso) throw new TypeError('closeAttempt needs atIso.');
  const outcome = outcomeAtClose(kind, closedAtIso, attempt.deadlineIso);
  const late = outcome === 'noncompliant';
  return {
    ...structuredClone(attempt),
    closedAtIso,
    closureKind: kind,
    closureReason: reason,
    closedByUserId: byUserId,
    outcome,
    breachedAtIso: late ? attempt.deadlineIso : null,
    breach:
      late && !documentedOnPredecessor
        ? {
            breachCategoryId: BREACH_CATEGORY_ID,
            categoryLabelSnapshot: 'Workload',
            explanation: 'The review queue was unusually long this week.',
            otherReason: null,
            documentedByUserId: byUserId,
            documentedAtIso: closedAtIso,
          }
        : null,
    breachDocumentationStatus: late ? (documentedOnPredecessor ? 'documented_on_predecessor' : 'documented') : 'not_required',
  };
}

/** Closes an attempt on time at its slot's completion instant. */
function closedOnTime(stageType, day, slot, reason, byUserId, extra = {}) {
  const attempt = openAttempt({ stageType, day, slot, ...extra });
  return closeAttempt(attempt, { reason, atIso: slotTimes(day, slot).onTimeCloseIso, byUserId });
}

/**
 * The restore continuation of a withdrawn attempt (Restore continuation): a
 * new ID, the predecessor's stage, number, chain root and frozen timing, and
 * one ownership entry for `owner` (default the predecessor's last owner).
 * @param {object} withdrawn the withdrawn attempt
 * @param {{ atIso: string, owner?: object }} spec
 */
export function continuationOf(withdrawn, { atIso, owner }) {
  const id = nextId('ATT');
  const last = withdrawn.ownershipHistory[withdrawn.ownershipHistory.length - 1];
  const entryOwner = owner ?? (last.ownerKind === 'user' ? { ownerKind: 'user', user: userById(last.ownerUserId) } : { ownerKind: 'role_pool', ownerRole: last.ownerRole });
  return {
    id,
    programCode: withdrawn.programCode,
    stageType: withdrawn.stageType,
    attemptNumber: withdrawn.attemptNumber,
    startedAtIso: withdrawn.startedAtIso,
    startBasis: 'restore_continuation',
    allowanceBusinessHours: withdrawn.allowanceBusinessHours,
    effectiveSeveritySnapshot: withdrawn.effectiveSeveritySnapshot,
    deadlineIso: withdrawn.deadlineIso,
    dueSoonAtIso: withdrawn.dueSoonAtIso,
    followUpAtIso: withdrawn.followUpAtIso,
    calendarSnapshot: structuredClone(withdrawn.calendarSnapshot),
    slaConfigRevisionSnapshot: withdrawn.slaConfigRevisionSnapshot,
    alertPolicySnapshot: structuredClone(withdrawn.alertPolicySnapshot),
    ownershipHistory: [ownershipEntry({ owner: entryOwner, assignedAtIso: atIso })],
    closedAtIso: null,
    closureKind: null,
    closureReason: null,
    closedByUserId: null,
    outcome: null,
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: null,
    continuesAttemptId: withdrawn.id,
    chainRootAttemptId: withdrawn.chainRootAttemptId,
  };
}

function userById(id) {
  const user = Object.values(SLA_USERS).find((u) => u.id === id);
  if (!user) throw new Error(`No SLA test user ${id}.`);
  return user;
}

/** A soft-delete marker (data-platform design, Record envelope). */
export function deletedMarker(atIso = slotTimes(0, 'am').onTimeCloseIso) {
  return { atIso, byUserId: SLA_USERS.admin.id, reason: 'Removed while testing SLA invariants.' };
}

/**
 * An evaluation record carrying the fields the SLA invariants read, plus the
 * envelope (version 1, stored before the test) and the identity fields IAM's
 * projection reads. `id` defaults to EV-1001.
 * @param {object} fields status, slaAttempts and any other field to set
 */
export function evaluationRecord(fields = {}) {
  const createdAtIso = '2026-10-05T13:00:00.000Z';
  return {
    id: 'EV-1001',
    version: 1,
    createdAtIso,
    createdByUserId: SLA_USERS.qas.id,
    updatedAtIso: createdAtIso,
    updatedByUserId: SLA_USERS.qas.id,
    deleted: null,
    programCode: TEST_PROGRAM_CODE,
    programNameSnapshot: 'Haven',
    qasUserId: SLA_USERS.qas.id,
    qasNameSnapshot: SLA_USERS.qas.name,
    assignedQasUserId: SLA_USERS.qas.id,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    status: 'draft',
    currentVersionNumber: 0,
    encounterFirstEnteredAtIso: null,
    submittedAtIso: null,
    closedAtIso: null,
    content: { careNavigatorId: null, encounterLocal: '2026-10-02T09:30', timezone: 'America/New_York', results: {}, flags: {}, overallComment: '' },
    versions: [],
    slaAttempts: [],
    ...fields,
  };
}

// ---------------------------------------------------------------------------
// Evaluations that satisfy every invariant, one per status

/** A live draft saved without an encounter date-time: no attempt ("SLA not started"). */
export function draftWithoutAttempt(fields = {}) {
  return evaluationRecord({ status: 'draft', content: { ...evaluationRecord().content, encounterLocal: null }, ...fields });
}

/** A live draft whose first save opened `qas_submission` (still open). */
export function draftWithOpenSubmission(fields = {}) {
  const submission = openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' });
  return evaluationRecord({ status: 'draft', encounterFirstEnteredAtIso: submission.startedAtIso, slaAttempts: [submission], ...fields });
}

function submittedBase() {
  const submission = closedOnTime('qas_submission', 0, 'am', 'submitted', SLA_USERS.qas.id);
  return {
    submission,
    fields: {
      encounterFirstEnteredAtIso: submission.startedAtIso,
      submittedAtIso: submission.closedAtIso,
      currentVersionNumber: 1,
    },
  };
}

/** `submitted`: qas_submission completed, qa_lead_review open. */
export function submittedEvaluation(fields = {}) {
  const { submission, fields: base } = submittedBase();
  const review = openAttempt({ stageType: 'qa_lead_review', day: 0, slot: 'pm' });
  return evaluationRecord({ status: 'submitted', ...base, slaAttempts: [submission, review], ...fields });
}

/** `returned`: review completed with `returned_for_rework`, qas_rework open. */
export function returnedEvaluation(fields = {}) {
  const { submission, fields: base } = submittedBase();
  const review = closedOnTime('qa_lead_review', 0, 'pm', 'returned_for_rework', SLA_USERS.qaLead.id);
  const rework = openAttempt({ stageType: 'qas_rework', day: 1, slot: 'am' });
  return evaluationRecord({ status: 'returned', ...base, slaAttempts: [submission, review, rework], ...fields });
}

/** `assigned_ops`: review completed with `assigned_to_operations`, ops_coaching open. */
export function assignedOpsEvaluation(fields = {}) {
  const { submission, fields: base } = submittedBase();
  const review = closedOnTime('qa_lead_review', 0, 'pm', 'assigned_to_operations', SLA_USERS.qaLead.id);
  const coaching = openAttempt({ stageType: 'ops_coaching', day: 1, slot: 'am' });
  return evaluationRecord({
    status: 'assigned_ops',
    ...base,
    assignedOpsUserId: SLA_USERS.ops.id,
    assignedOpsNameSnapshot: SLA_USERS.ops.name,
    opsAssigneeUserIds: [SLA_USERS.ops.id],
    slaAttempts: [submission, review, coaching],
    ...fields,
  });
}

/** `coaching_delivered`: coaching completed with `coaching_submitted`, qa_lead_verification open. */
export function coachingDeliveredEvaluation(fields = {}) {
  const { submission, fields: base } = submittedBase();
  const review = closedOnTime('qa_lead_review', 0, 'pm', 'assigned_to_operations', SLA_USERS.qaLead.id);
  const coaching = closedOnTime('ops_coaching', 1, 'am', 'coaching_submitted', SLA_USERS.ops.id);
  const verification = openAttempt({ stageType: 'qa_lead_verification', day: 1, slot: 'pm' });
  return evaluationRecord({
    status: 'coaching_delivered',
    ...base,
    assignedOpsUserId: SLA_USERS.ops.id,
    assignedOpsNameSnapshot: SLA_USERS.ops.name,
    opsAssigneeUserIds: [SLA_USERS.ops.id],
    slaAttempts: [submission, review, coaching, verification],
    ...fields,
  });
}

/** `closed` (closed not escalated): every attempt closed. */
export function closedEvaluation(fields = {}) {
  const { submission, fields: base } = submittedBase();
  const review = closedOnTime('qa_lead_review', 0, 'pm', 'closed_not_escalated', SLA_USERS.qaLead.id);
  return evaluationRecord({ status: 'closed', ...base, closedAtIso: review.closedAtIso, slaAttempts: [submission, review], ...fields });
}

/** A soft-deleted draft whose open qas_submission was withdrawn on time (`draft_deleted`). */
export function deletedDraftEvaluation(fields = {}) {
  const open = openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' });
  const withdrawn = closeAttempt(open, { kind: 'withdrawn', reason: 'draft_deleted', atIso: slotTimes(0, 'am').onTimeCloseIso, byUserId: SLA_USERS.admin.id });
  return evaluationRecord({
    status: 'draft',
    encounterFirstEnteredAtIso: open.startedAtIso,
    deleted: deletedMarker(withdrawn.closedAtIso),
    slaAttempts: [withdrawn],
    ...fields,
  });
}

/** A restored draft: the withdrawn qas_submission and its open restore continuation. */
export function restoredDraftEvaluation(fields = {}) {
  const deleted = deletedDraftEvaluation();
  const [withdrawn] = deleted.slaAttempts;
  const continuation = continuationOf(withdrawn, { atIso: '2026-10-05T17:00:00.000Z' });
  return evaluationRecord({
    status: 'draft',
    encounterFirstEnteredAtIso: withdrawn.startedAtIso,
    deleted: null,
    slaAttempts: [withdrawn, continuation],
    ...fields,
  });
}

/**
 * `submitted`, with the qas_submission completed late (noncompliant,
 * documented) and qa_lead_review opened at that close: 11:00 local on day 1;
 * Due Soon 15:30 local the same day; deadline 11:00 local on day 2; follow-up
 * 11:00 local on day 3.
 */
export function submittedLateEvaluation(fields = {}) {
  const open = openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' });
  const lateAt = '2026-10-06T15:00:00.000Z';
  const submission = closeAttempt(open, { reason: 'submitted', atIso: lateAt, byUserId: SLA_USERS.qas.id });
  const review = openAttempt({
    stageType: 'qa_lead_review',
    times: {
      startedAtIso: lateAt,
      dueSoonAtIso: '2026-10-06T19:30:00.000Z',
      deadlineIso: '2026-10-07T15:00:00.000Z',
      followUpAtIso: '2026-10-08T15:00:00.000Z',
    },
  });
  return evaluationRecord({
    status: 'submitted',
    encounterFirstEnteredAtIso: open.startedAtIso,
    submittedAtIso: lateAt,
    currentVersionNumber: 1,
    slaAttempts: [submission, review],
    ...fields,
  });
}

// ---------------------------------------------------------------------------
// Editing helpers

/** A deep copy of `evaluation` with `edit(copy)` applied. */
export function edited(evaluation, edit) {
  const copy = structuredClone(evaluation);
  edit(copy);
  return copy;
}

/** The evaluation's open attempts (closedAtIso null). */
export function openAttemptsOf(evaluation) {
  return evaluation.slaAttempts.filter((a) => a.closedAtIso === null);
}

/**
 * The sorted, distinct invariant codes named by checkSlaInvariants findings.
 * Each finding names its code in `invariant` (the same key as the
 * INTEGRITY_VIOLATION `details.invariant`).
 * @param {Array<{ invariant: string }>} findings
 */
export function invariantsOf(findings) {
  if (!Array.isArray(findings)) throw new TypeError(`checkSlaInvariants must return an array, got ${JSON.stringify(findings)}.`);
  return [...new Set(findings.map((f) => f.invariant))].sort();
}

/**
 * Reassigns the open attempt the way INV-5 allows: releases the current
 * entry at `atIso` and appends a new current entry for `owner`.
 */
export function reassignOpenAttempt(evaluation, { owner, atIso, byUserId = SLA_USERS.admin.id }) {
  return edited(evaluation, (copy) => {
    const attempt = openAttemptsOf(copy)[0];
    const current = attempt.ownershipHistory.find((e) => e.releasedAtIso === null);
    current.releasedAtIso = atIso;
    attempt.ownershipHistory.push(
      ownershipEntry({ owner, assignedAtIso: atIso, reason: 'Rebalancing the review workload this week.', assignedByUserId: byUserId }),
    );
  });
}
