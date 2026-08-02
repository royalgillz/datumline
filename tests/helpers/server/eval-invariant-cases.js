// Valid evaluation fixtures, one per lifecycle state, and the violating
// records derived from them, for the EVAL registration and commit invariant
// tests of sub-slice 2e (tests/server/eval/registration.test.js and
// tests/server/eval/invariants.test.js). Pure builders: no server module is
// imported here beyond what record-builders.js already loads, so a domain
// test may use them too.
//
// Record shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (The Evaluation Record: identity, content, scoring and counting state,
// activeTime[], the workflow and history collections; Record invariants 1
// to 11; Coaching response; Counting Rule). SLA attempts come from the 2d
// builders in sla-invariant-records.js (SLA Attempt Model), and content,
// versions and the configuration snapshot from eval-domain-fixtures.js.
//
// Timeline (all instants in October 2026, HAVEN calendar, America/New_York,
// EDT = UTC-4; SLA slots of sla-invariant-records.js):
//   - 2026-10-05T14:00Z first save: qas_submission opens (start save);
//   - 2026-10-05T16:00Z submission: qas_submission completes on time,
//     qa_lead_review opens (pool owner, effective severity high);
//   - 2026-10-06T14:00Z QA Lead decision: qa_lead_review completes, the next
//     stage opens (qas_rework, or ops_coaching for the assignee);
//   - 2026-10-06T16:00Z coaching submitted: ops_coaching completes,
//     qa_lead_verification opens (pool owner);
//   - 2026-10-07T14:00Z coaching accepted: qa_lead_verification completes.
// The submitted content rates L1 4, L2 3, L3 3 under the fixture rubrics
// (weights 40, 30, 30): (32 + 18 + 18) = 68.0, classification and effective
// severity `high`, matching the attempts' effectiveSeveritySnapshot.
// timeToSubmitBusinessHours: the call on Friday 2026-10-02 09:30 local to
// Monday 12:00 local is 8.5 + 3 = 11.5 business hours.
//
// Invariant codes. No design fixes the `details.invariant` string EVAL
// reports, so this file assumes `eval_inv_<n>`, numbered as the design's
// Record invariants list (1 to 11), the form SLA uses for its own list
// (`sla_inv_<n>`, sla-design.md Registration). DATA's own append-only check
// reports `append_only` (DATA-STORE-021), which EVAL-REC-042 relies on for
// the history arrays and versions[]. Where a violation of an EVAL invariant
// is also a violation of an SLA invariant (EVAL invariant 4 restates SLA
// INV-1 to INV-3), each case lists the SLA codes as accepted alternatives,
// because EVAL also calls checkSlaInvariants (EVAL-INV-019) and the design
// does not fix which check reports first.
//
// Test data only: every user, MRN and identifier is fictional; no PHI.

import {
  closeAttempt,
  deletedMarker,
  openAttempt,
  reassignOpenAttempt,
  resetSlaRecordIds,
  slotTimes,
} from './sla-invariant-records.js';
import { CN_ID, CN_OTHER_ID, configSnapshot, DRAFT_CONFIG_REVISION, formConfig, result, validContent } from './eval-domain-fixtures.js';
import { TEST_PROGRAM_CODE, TEST_USER } from './record-builders.js';
import { testUlid } from './seeded-random.js';
import { START_ISO } from './timings.js';

// ---------------------------------------------------------------------------
// Codes

/** EVAL's record invariant codes, keyed by the design's invariant number (assumed form, see header). */
export const EVAL_INVARIANT_CODES = Object.freeze(
  Object.fromEntries(Array.from({ length: 11 }, (_, i) => [i + 1, `eval_inv_${i + 1}`])),
);

const INV = EVAL_INVARIANT_CODES;

/** DATA's append-only invariant code (DATA-STORE-020, DATA-STORE-021). */
export const APPEND_ONLY = 'append_only';

/** The history arrays the design's history table lists, each with HIS- element IDs. */
export const EVAL_HISTORY_ARRAYS = Object.freeze([
  'reviewDecisions',
  'reworkHistory',
  'coachingHistory',
  'administrativeReopenings',
  'encounterCorrectionHistory',
  'careNavigatorCorrectionHistory',
  'duplicateAcknowledgements',
]);

/** Every array EVAL declares append-only (EVAL-REC-042): the history arrays, versions and opsAssigneeUserIds. */
export const EVAL_APPEND_ONLY_ARRAYS = Object.freeze([...EVAL_HISTORY_ARRAYS, 'versions', 'opsAssigneeUserIds']);

// ---------------------------------------------------------------------------
// People, programs and Care Navigators

const EXTRA_USERS_MS = Date.parse('2026-02-01T00:00:00.000Z');

function extraUser(n, key, name, role) {
  return Object.freeze({ key, id: `USR-${testUlid(n, EXTRA_USERS_MS)}`, name, role, programCodes: Object.freeze([TEST_PROGRAM_CODE]), status: 'active' });
}

/**
 * The users the fixtures name: the stub accounts of record-builders.js (whose
 * IDs the SLA attempt builders use as owners) plus a second QAS, QA Lead and
 * Operational Personnel user in HAVEN.
 */
export const EVAL_USERS = Object.freeze({
  admin: TEST_USER.admin,
  qas: TEST_USER.qas,
  qaLead: TEST_USER.qaLead,
  ops: TEST_USER.opsPersonnel,
  opsLead: TEST_USER.opsLead,
  director: TEST_USER.director,
  qasOther: extraUser(1, 'qasOther', 'Test Second QAS', 'qas'),
  qaLeadOther: extraUser(2, 'qaLeadOther', 'Test Second QA Lead', 'qa_lead'),
  opsOther: extraUser(3, 'opsOther', 'Test Second Ops Personnel', 'ops_personnel'),
});

/** A stored `users` record for a fixture user (identity-access design, users record). */
export function userRecordFor(user) {
  return {
    id: user.id,
    version: 1,
    createdAtIso: '2026-01-01T00:00:00.000Z',
    createdByUserId: null,
    updatedAtIso: '2026-01-01T00:00:00.000Z',
    updatedByUserId: null,
    name: user.name,
    email: `${user.key}@test.local`,
    role: user.role,
    programCodes: [...user.programCodes],
    status: user.status,
    deactivation: null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
  };
}

function storedRecord(id, fields) {
  return {
    id,
    version: 1,
    createdAtIso: '2026-01-01T00:00:00.000Z',
    createdByUserId: null,
    updatedAtIso: '2026-01-01T00:00:00.000Z',
    updatedByUserId: null,
    ...fields,
  };
}

/**
 * Records every reference a fixture or a violating edit names, so that a
 * commit never fails DATA's reference check (DATA-STORE-025) before an EVAL
 * invariant is checked: users, the programs HAVEN and OTHER, and the two
 * fixture Care Navigators. Collection arrays for a store document.
 */
export function referenceCollections() {
  return {
    users: Object.values(EVAL_USERS).map(userRecordFor),
    programs: [
      storedRecord('HAVEN', { name: 'Haven Navigation Pilot', status: 'active' }),
      storedRecord('OTHER', { name: 'Other Program', status: 'active' }),
    ],
    careNavigators: [
      storedRecord(CN_ID, { name: 'Test Navigator One', programCodes: ['HAVEN'], status: 'active' }),
      storedRecord(CN_OTHER_ID, { name: 'Test Navigator Two', programCodes: ['HAVEN'], status: 'active' }),
    ],
  };
}

// ---------------------------------------------------------------------------
// Element IDs and instants

let seq = 0;

/** Restarts the HIS-/VER- and SLA attempt ID sequences (call in beforeEach). */
export function resetEvalRecordIds() {
  seq = 0;
  resetSlaRecordIds();
}

function elementId(prefix) {
  seq += 1;
  return `${prefix}-${testUlid(9000 + seq)}`;
}

export const T_FIRST_SAVE = slotTimes(0, 'am').startedAtIso; // 2026-10-05T14:00:00.000Z
export const T_SUBMITTED = slotTimes(0, 'am').onTimeCloseIso; // 2026-10-05T16:00:00.000Z
export const T_DECIDED = slotTimes(0, 'pm').onTimeCloseIso; // 2026-10-06T14:00:00.000Z
export const T_COACHED = slotTimes(1, 'am').onTimeCloseIso; // 2026-10-06T16:00:00.000Z
export const T_ACCEPTED = slotTimes(1, 'pm').onTimeCloseIso; // 2026-10-07T14:00:00.000Z

const METHOD_KEY = 'visible_focused_input_60s';
const PROGRAM_NAME = 'Haven Navigation Pilot';

// ---------------------------------------------------------------------------
// Content, versions and counting state

function rubricNames() {
  return Object.fromEntries(formConfig().rubrics.map((r) => [r.code, { name: r.name, weight: r.weight }]));
}

/** Draft working-copy content: L1 4, L2 3, L3 unrated; snapshots of names only. */
function draftContent({ encounter }) {
  const names = rubricNames();
  return validContent({
    encounterLocal: encounter ? '2026-10-02T09:30' : null,
    encounterAtIso: encounter ? '2026-10-02T13:30:00.000Z' : null,
    results: {
      L1: result(4, { nameSnapshot: names.L1.name, weightSnapshot: null }),
      L2: result(3, { nameSnapshot: names.L2.name, weightSnapshot: null }),
      L3: result(null, { nameSnapshot: names.L3.name, weightSnapshot: null }),
    },
  });
}

/** Submitted content: L1 4, L2 3, L3 3 (68.0, high), name and weight snapshots filled. */
function submittedContent() {
  const names = rubricNames();
  const scored = (code, rating) => result(rating, { nameSnapshot: names[code].name, weightSnapshot: names[code].weight });
  return validContent({
    results: { L1: scored('L1', 4), L2: scored('L2', 3), L3: scored('L3', 3) },
    overallComment: 'Verification was complete; the closing summary was brief.',
  });
}

function draftConfigBasis() {
  const config = formConfig();
  return {
    rubrics: config.rubrics.map(({ code, weight }) => ({ code, weight })),
    classificationBands: config.classificationBands.map((b) => ({ ...b })),
    offeredFlags: config.offeredFlags.map(({ code, kind, severity }) => ({ code, kind, severity })),
  };
}

/** A version snapshot (versions[]) of `content`, by the QAS unless `fields` say otherwise. */
export function versionOf(versionNumber, content, fields = {}) {
  return {
    id: elementId('VER'),
    versionNumber,
    reasonKey: versionNumber === 1 ? 'submitted' : 'rework_resubmitted',
    createdAtIso: T_SUBMITTED,
    createdByUserId: EVAL_USERS.qas.id,
    createdByRole: 'qas',
    programCode: TEST_PROGRAM_CODE,
    content: structuredClone(content),
    score: 68,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    configSnapshot: configSnapshot(),
    snippetUses: [],
    ...fields,
  };
}

function notCounted() {
  return { counted: false, validatedVersionNumber: null, validatedAtIso: null, validatedByUserId: null, basis: null };
}

function countedAtDecision() {
  return { counted: true, validatedVersionNumber: 1, validatedAtIso: T_DECIDED, validatedByUserId: EVAL_USERS.qaLead.id, basis: 'qa_lead_decision' };
}

function activeTimeFor(attempt, user, activeSeconds, { first, last }) {
  return {
    attemptId: attempt.id,
    stageType: attempt.stageType,
    userId: user.id,
    activeSeconds,
    reportCount: 2,
    firstReportedAtIso: first,
    lastReportedAtIso: last,
    methodKey: METHOD_KEY,
    source: 'client',
  };
}

// ---------------------------------------------------------------------------
// SLA attempts along the timeline

function submissionClosed() {
  return closeAttempt(openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' }), {
    reason: 'submitted',
    atIso: T_SUBMITTED,
    byUserId: EVAL_USERS.qas.id,
  });
}

function reviewOpen() {
  return openAttempt({ stageType: 'qa_lead_review', day: 0, slot: 'pm' });
}

function reviewClosed(reason) {
  return closeAttempt(reviewOpen(), { reason, atIso: T_DECIDED, byUserId: EVAL_USERS.qaLead.id });
}

function coachingOpen() {
  return openAttempt({ stageType: 'ops_coaching', day: 1, slot: 'am' });
}

function verificationOpen() {
  return openAttempt({ stageType: 'qa_lead_verification', day: 1, slot: 'pm' });
}

// ---------------------------------------------------------------------------
// The record skeleton

function baseRecord({ id, status, ...fields }) {
  return {
    id,
    version: 1,
    createdAtIso: T_FIRST_SAVE,
    createdByUserId: EVAL_USERS.qas.id,
    updatedAtIso: T_FIRST_SAVE,
    updatedByUserId: EVAL_USERS.qas.id,
    deleted: null,
    programCode: TEST_PROGRAM_CODE,
    programNameSnapshot: PROGRAM_NAME,
    qasUserId: EVAL_USERS.qas.id,
    qasNameSnapshot: EVAL_USERS.qas.name,
    assignedQasUserId: EVAL_USERS.qas.id,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    status,
    currentVersionNumber: 0,
    submittedAtIso: null,
    closedAtIso: null,
    content: draftContent({ encounter: false }),
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    configSnapshot: null,
    draftConfigRevision: DRAFT_CONFIG_REVISION,
    draftConfigBasis: draftConfigBasis(),
    encounterFirstEnteredAtIso: null,
    timeToSubmitBusinessHours: null,
    timeToSubmitHistory: [],
    validation: notCounted(),
    activeTime: [],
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
    ...fields,
  };
}

/** The fields every submitted record shares: one version equal to its content, scores, snapshot. */
function submittedFields() {
  const content = submittedContent();
  const v1 = versionOf(1, content);
  return {
    content: structuredClone(content),
    versions: [v1],
    currentVersionNumber: 1,
    submittedAtIso: T_SUBMITTED,
    encounterFirstEnteredAtIso: T_FIRST_SAVE,
    score: 68,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    configSnapshot: configSnapshot(),
    timeToSubmitBusinessHours: 11.5,
  };
}

function assignmentDecision(review) {
  return {
    id: elementId('HIS'),
    decision: 'assigned_to_operations',
    versionNumber: 1,
    decidedAtIso: T_DECIDED,
    decidedByUserId: EVAL_USERS.qaLead.id,
    comment: null,
    instructions: 'Review the verification script with the navigator this week.',
    assignedOpsUserId: EVAL_USERS.ops.id,
    completedAttemptId: review.id,
    returnReasonCodes: [],
  };
}

function submittedCoachingResponse() {
  return {
    id: elementId('HIS'),
    attemptNumber: 1,
    status: 'submitted',
    notes: 'Walked through the verification script and practiced the closing summary.',
    correctiveAction: 'Use the two-identifier check on every inbound call.',
    expectedImprovement: 'A closing summary on every call within two weeks.',
    coachingDeliveredDate: '2026-10-06',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: null },
    savedAtIso: null,
    submittedAtIso: T_COACHED,
    submittedByUserId: EVAL_USERS.ops.id,
  };
}

// ---------------------------------------------------------------------------
// Valid fixtures, one per lifecycle state. Each keeps every EVAL record
// invariant and every SLA invariant. `id` defaults to EV-1001.

/** A live draft saved without an encounter date-time: no attempt ("SLA not started"). */
export function draftNoAttemptRecord({ id = 'EV-1001' } = {}) {
  return baseRecord({ id, status: 'draft' });
}

/** A live draft whose start save opened qas_submission (open), with the QAS's active time on it. */
export function draftWithSubmissionRecord({ id = 'EV-1001' } = {}) {
  const submission = openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' });
  return baseRecord({
    id,
    status: 'draft',
    updatedAtIso: '2026-10-05T14:30:00.000Z',
    content: draftContent({ encounter: true }),
    encounterFirstEnteredAtIso: T_FIRST_SAVE,
    slaAttempts: [submission],
    activeTime: [activeTimeFor(submission, EVAL_USERS.qas, 240, { first: T_FIRST_SAVE, last: '2026-10-05T14:30:00.000Z' })],
  });
}

/** `submitted`: qas_submission completed, qa_lead_review open (pool), not yet counted. */
export function submittedRecord({ id = 'EV-1001' } = {}) {
  const submission = submissionClosed();
  return baseRecord({
    id,
    status: 'submitted',
    updatedAtIso: T_SUBMITTED,
    ...submittedFields(),
    slaAttempts: [submission, reviewOpen()],
    activeTime: [activeTimeFor(submission, EVAL_USERS.qas, 900, { first: T_FIRST_SAVE, last: T_SUBMITTED })],
  });
}

/**
 * `returned`: returned for rework by the QA Lead, qas_rework open, the
 * working copy edited (L2 raised to 4) after the return. activeTime holds
 * the closed qas_submission (index 0), the closed qa_lead_review (index 1)
 * and the open qas_rework (index 2).
 */
export function returnedRecord({ id = 'EV-1001' } = {}) {
  const fields = submittedFields();
  const submission = submissionClosed();
  const review = reviewClosed('returned_for_rework');
  const rework = openAttempt({ stageType: 'qas_rework', day: 1, slot: 'am' });
  const reason = 'Add the evidence timestamp behind the L2 rating.';
  const workingCopy = structuredClone(fields.content);
  workingCopy.results.L2.rating = 4;
  workingCopy.results.L2.evidenceTimestamp = '03:10';
  return baseRecord({
    id,
    status: 'returned',
    updatedAtIso: '2026-10-06T15:00:00.000Z',
    ...fields,
    content: workingCopy,
    reviewDecisions: [
      {
        id: elementId('HIS'),
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: T_DECIDED,
        decidedByUserId: EVAL_USERS.qaLead.id,
        comment: reason,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: review.id,
        returnReasonCodes: [{ code: 'evidence_missing', labelSnapshot: 'Evidence missing', target: 'L2' }],
      },
    ],
    reworkHistory: [
      {
        id: elementId('HIS'),
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: reason,
        reworkTargets: ['L2'],
        returnedByUserId: EVAL_USERS.qaLead.id,
        returnedAtIso: T_DECIDED,
        returnedVersionNumber: 1,
        qasReworkAttemptId: rework.id,
      },
    ],
    slaAttempts: [submission, review, rework],
    activeTime: [
      activeTimeFor(submission, EVAL_USERS.qas, 900, { first: T_FIRST_SAVE, last: T_SUBMITTED }),
      activeTimeFor(review, EVAL_USERS.qaLead, 300, { first: '2026-10-06T13:00:00.000Z', last: T_DECIDED }),
      activeTimeFor(rework, EVAL_USERS.qas, 120, { first: '2026-10-06T14:30:00.000Z', last: '2026-10-06T15:00:00.000Z' }),
    ],
  });
}

/** `assigned_ops`: assigned to the Operational Personnel user, ops_coaching open, counted. */
export function assignedOpsRecord({ id = 'EV-1001' } = {}) {
  const review = reviewClosed('assigned_to_operations');
  return baseRecord({
    id,
    status: 'assigned_ops',
    updatedAtIso: T_DECIDED,
    updatedByUserId: EVAL_USERS.qaLead.id,
    ...submittedFields(),
    assignedOpsUserId: EVAL_USERS.ops.id,
    assignedOpsNameSnapshot: EVAL_USERS.ops.name,
    opsAssigneeUserIds: [EVAL_USERS.ops.id],
    validation: countedAtDecision(),
    reviewDecisions: [assignmentDecision(review)],
    coachingResponse: {
      id: elementId('HIS'),
      attemptNumber: 1,
      status: 'draft',
      notes: null,
      correctiveAction: null,
      expectedImprovement: null,
      coachingDeliveredDate: null,
      supportingNotes: null,
      careNavigatorResponse: null,
      savedAtIso: null,
      submittedAtIso: null,
      submittedByUserId: null,
    },
    slaAttempts: [submissionClosed(), review, coachingOpen()],
  });
}

/** `coaching_delivered`: coaching submitted, qa_lead_verification open (pool), counted. */
export function coachingDeliveredRecord({ id = 'EV-1001' } = {}) {
  const review = reviewClosed('assigned_to_operations');
  const coaching = closeAttempt(coachingOpen(), { reason: 'coaching_submitted', atIso: T_COACHED, byUserId: EVAL_USERS.ops.id });
  return baseRecord({
    id,
    status: 'coaching_delivered',
    updatedAtIso: T_COACHED,
    updatedByUserId: EVAL_USERS.ops.id,
    ...submittedFields(),
    assignedOpsUserId: EVAL_USERS.ops.id,
    assignedOpsNameSnapshot: EVAL_USERS.ops.name,
    opsAssigneeUserIds: [EVAL_USERS.ops.id],
    validation: countedAtDecision(),
    reviewDecisions: [assignmentDecision(review)],
    coachingResponse: submittedCoachingResponse(),
    slaAttempts: [submissionClosed(), review, coaching, verificationOpen()],
  });
}

/** `closed` by acceptance of the coaching: every attempt closed, assignee cleared, counted. */
export function closedAcceptedRecord({ id = 'EV-1001' } = {}) {
  const review = reviewClosed('assigned_to_operations');
  const coaching = closeAttempt(coachingOpen(), { reason: 'coaching_submitted', atIso: T_COACHED, byUserId: EVAL_USERS.ops.id });
  const verification = closeAttempt(verificationOpen(), { reason: 'coaching_accepted', atIso: T_ACCEPTED, byUserId: EVAL_USERS.qaLead.id });
  return baseRecord({
    id,
    status: 'closed',
    updatedAtIso: T_ACCEPTED,
    updatedByUserId: EVAL_USERS.qaLead.id,
    ...submittedFields(),
    closedAtIso: T_ACCEPTED,
    opsAssigneeUserIds: [EVAL_USERS.ops.id],
    validation: countedAtDecision(),
    reviewDecisions: [assignmentDecision(review)],
    coachingResponse: submittedCoachingResponse(),
    closure: { id: elementId('HIS'), kind: 'coaching_accepted', atIso: T_ACCEPTED, byUserId: EVAL_USERS.qaLead.id, comment: null },
    slaAttempts: [submissionClosed(), review, coaching, verification],
  });
}

/** A soft-deleted never-submitted draft that never held an encounter date-time: no attempt. */
export function deletedDraftRecord({ id = 'EV-1001' } = {}) {
  const deleted = deletedMarker('2026-10-05T15:00:00.000Z');
  return baseRecord({ id, status: 'draft', deleted, updatedAtIso: deleted.atIso, updatedByUserId: deleted.byUserId });
}

/**
 * A soft-deleted never-submitted draft whose start save opened qas_submission:
 * the deletion withdrew that attempt (`draft_deleted`), which keeps the QAS's
 * active-time element (invariant 5's second clause; invariant 11 on a
 * withdrawn attempt).
 */
export function deletedDraftWithdrawnRecord({ id = 'EV-1001' } = {}) {
  const deleted = deletedMarker('2026-10-05T15:00:00.000Z');
  const submission = closeAttempt(openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' }), {
    kind: 'withdrawn',
    reason: 'draft_deleted',
    atIso: deleted.atIso,
    byUserId: deleted.byUserId,
  });
  return baseRecord({
    id,
    status: 'draft',
    deleted,
    updatedAtIso: deleted.atIso,
    updatedByUserId: deleted.byUserId,
    content: draftContent({ encounter: true }),
    encounterFirstEnteredAtIso: T_FIRST_SAVE,
    slaAttempts: [submission],
    activeTime: [activeTimeFor(submission, EVAL_USERS.qas, 240, { first: T_FIRST_SAVE, last: '2026-10-05T14:30:00.000Z' })],
  });
}

/** The valid fixtures by name. */
export const VALID_FIXTURES = Object.freeze({
  draftNoAttempt: draftNoAttemptRecord,
  draftWithSubmission: draftWithSubmissionRecord,
  submitted: submittedRecord,
  returned: returnedRecord,
  assignedOps: assignedOpsRecord,
  coachingDelivered: coachingDeliveredRecord,
  closedAccepted: closedAcceptedRecord,
  deletedDraft: deletedDraftRecord,
  deletedDraftWithdrawn: deletedDraftWithdrawnRecord,
});

/** The open attempt of a record (closedAtIso null), or undefined. */
export function openAttemptOf(record) {
  return record.slaAttempts.find((a) => a.closedAtIso === null);
}

/** A deep copy of `record` with `edit(copy)` applied. */
export function edited(record, edit) {
  const copy = structuredClone(record);
  edit(copy);
  return copy;
}

/** Reassigns the record's open attempt to the given user, the way SLA's reassignSlaOwner does (attempt-only change). */
export function reassignedTo(record, user, atIso = '2026-10-06T17:00:00.000Z') {
  return reassignOpenAttempt(record, { owner: { ownerKind: 'user', user }, atIso, byUserId: EVAL_USERS.admin.id });
}

// ---------------------------------------------------------------------------
// Violating cases
//
// Each case names the spec(s) it exercises, the valid fixture it starts
// from, how the violation reaches the store (`update`: the fixture is stored
// first and the edited record replaces it; `insert`: the edited record is
// inserted as a new evaluation), the edit, and the accepted
// `details.invariant` codes (the first is EVAL's own; any others are the
// overlapping SLA or DATA codes explained in the header).

const extraOpenAttempt = (stageType, attemptNumber = 2) => openAttempt({ stageType, day: 1, slot: 'pm', attemptNumber });

/** @type {ReadonlyArray<{ key: string, specs: string[], base: keyof typeof VALID_FIXTURES, mode: 'update' | 'insert', edit: (e: object) => void, invariants: string[] }>} */
export const INVARIANT_CASES = Object.freeze([
  // Invariant 1: programCode, qasUserId and content.timezone never change.
  { key: 'programCode changed on a submitted evaluation', specs: ['EVAL-INV-003'], base: 'submitted', mode: 'update', edit: (e) => (e.programCode = 'OTHER'), invariants: [INV[1]] },
  {
    key: 'qasUserId changed on a submitted evaluation',
    specs: ['EVAL-INV-003'],
    base: 'submitted',
    mode: 'update',
    edit: (e) => {
      e.qasUserId = EVAL_USERS.qasOther.id;
      e.qasNameSnapshot = EVAL_USERS.qasOther.name;
    },
    invariants: [INV[1]],
  },
  { key: 'content.timezone changed on a draft', specs: ['EVAL-INV-003'], base: 'draftNoAttempt', mode: 'update', edit: (e) => (e.content.timezone = 'America/Chicago'), invariants: [INV[1]] },
  { key: 'content.timezone changed in the rework working copy', specs: ['EVAL-INV-003'], base: 'returned', mode: 'update', edit: (e) => (e.content.timezone = 'America/Chicago'), invariants: [INV[1]] },

  // Invariant 2: currentVersionNumber === versions.length; numbers run 1..n.
  { key: 'currentVersionNumber 2 with one version', specs: ['EVAL-INV-004', 'EVAL-REC-010'], base: 'submitted', mode: 'update', edit: (e) => (e.currentVersionNumber = 2), invariants: [INV[2]] },
  { key: 'currentVersionNumber 1 on a never-submitted draft', specs: ['EVAL-INV-004', 'EVAL-REC-010'], base: 'draftNoAttempt', mode: 'update', edit: (e) => (e.currentVersionNumber = 1), invariants: [INV[2]] },
  {
    key: 'a second version appended without raising currentVersionNumber',
    specs: ['EVAL-INV-004', 'EVAL-REC-010'],
    base: 'returned',
    mode: 'update',
    edit: (e) => e.versions.push(versionOf(2, e.content, { createdAtIso: '2026-10-06T15:00:00.000Z' })),
    invariants: [INV[2]],
  },
  {
    key: 'version numbers 1 and 3 (a gap)',
    specs: ['EVAL-INV-004'],
    base: 'returned',
    mode: 'update',
    edit: (e) => {
      e.versions.push(versionOf(3, e.content, { createdAtIso: '2026-10-06T15:00:00.000Z' }));
      e.currentVersionNumber = 2;
    },
    invariants: [INV[2]],
  },

  // Invariant 3: content equals the latest version's content after submission; returned has a version.
  { key: 'submitted content differs from the latest version', specs: ['EVAL-INV-005'], base: 'submitted', mode: 'update', edit: (e) => (e.content.sourceReference = 'REC-2026-0042'), invariants: [INV[3]] },
  { key: 'assigned_ops content differs from the latest version', specs: ['EVAL-INV-005'], base: 'assignedOps', mode: 'update', edit: (e) => (e.content.mrn = 'TST-0042-9999'), invariants: [INV[3]] },
  { key: 'coaching_delivered content differs from the latest version', specs: ['EVAL-INV-005'], base: 'coachingDelivered', mode: 'update', edit: (e) => (e.content.overallComment = 'Edited after submission.'), invariants: [INV[3]] },
  { key: 'closed content differs from the latest version', specs: ['EVAL-INV-005'], base: 'closedAccepted', mode: 'update', edit: (e) => (e.content.results.L1.rating = 5), invariants: [INV[3]] },
  {
    key: 'a returned evaluation with no version',
    specs: ['EVAL-INV-006'],
    base: 'returned',
    mode: 'insert',
    edit: (e) => {
      e.versions = [];
      e.currentVersionNumber = 0;
    },
    invariants: [INV[3]],
  },

  // Invariant 4: the open attempt matches the status.
  { key: 'two open qas_submission attempts on a draft', specs: ['EVAL-INV-007'], base: 'draftWithSubmission', mode: 'update', edit: (e) => e.slaAttempts.push(extraOpenAttempt('qas_submission')), invariants: [INV[4], 'sla_inv_1', 'sla_inv_3'] },
  { key: 'an open attempt on a closed evaluation', specs: ['EVAL-INV-008'], base: 'closedAccepted', mode: 'update', edit: (e) => e.slaAttempts.push(extraOpenAttempt('qa_lead_verification')), invariants: [INV[4], 'sla_inv_2', 'sla_inv_3'] },
  { key: 'an open attempt on a soft-deleted draft', specs: ['EVAL-INV-008'], base: 'deletedDraft', mode: 'update', edit: (e) => e.slaAttempts.push(extraOpenAttempt('qas_submission', 1)), invariants: [INV[4], 'sla_inv_2'] },
  {
    key: 'a draft with encounterFirstEnteredAtIso and no qas_submission',
    specs: ['EVAL-INV-009'],
    base: 'draftNoAttempt',
    mode: 'update',
    edit: (e) => {
      e.encounterFirstEnteredAtIso = T_FIRST_SAVE;
      e.content.encounterLocal = '2026-10-02T09:30';
      e.content.encounterAtIso = '2026-10-02T13:30:00.000Z';
    },
    invariants: [INV[4]],
  },
  { key: 'submitted with qas_rework open instead of qa_lead_review', specs: ['EVAL-INV-009'], base: 'returned', mode: 'update', edit: (e) => { e.status = 'submitted'; e.content = structuredClone(e.versions[0].content); }, invariants: [INV[4], 'sla_inv_3'] },
  { key: 'returned with qa_lead_review open instead of qas_rework', specs: ['EVAL-INV-009'], base: 'submitted', mode: 'update', edit: (e) => (e.status = 'returned'), invariants: [INV[4], 'sla_inv_3'] },
  { key: 'assigned_ops with qa_lead_verification open instead of ops_coaching', specs: ['EVAL-INV-009'], base: 'coachingDelivered', mode: 'update', edit: (e) => (e.status = 'assigned_ops'), invariants: [INV[4], 'sla_inv_3'] },
  { key: 'coaching_delivered with ops_coaching open instead of qa_lead_verification', specs: ['EVAL-INV-009'], base: 'assignedOps', mode: 'update', edit: (e) => (e.status = 'coaching_delivered'), invariants: [INV[4], 'sla_inv_3'] },
  { key: 'a draft without encounterFirstEnteredAtIso holding an attempt', specs: ['EVAL-INV-010'], base: 'draftWithSubmission', mode: 'update', edit: (e) => (e.encounterFirstEnteredAtIso = null), invariants: [INV[4]] },

  // Invariant 5: a soft-deleted record is a never-submitted draft.
  { key: 'a soft-deleted draft with submittedAtIso set', specs: ['EVAL-INV-011'], base: 'deletedDraft', mode: 'update', edit: (e) => (e.submittedAtIso = T_SUBMITTED), invariants: [INV[5], 'sla_inv_4'] },
  {
    key: 'a soft-deleted draft holding a version',
    specs: ['EVAL-INV-011'],
    base: 'deletedDraft',
    mode: 'update',
    edit: (e) => {
      e.versions.push(versionOf(1, submittedContent()));
      e.currentVersionNumber = 1;
    },
    invariants: [INV[5], 'sla_inv_4'],
  },
  {
    key: 'a soft-deleted record in status returned',
    specs: ['EVAL-INV-011'],
    base: 'deletedDraft',
    mode: 'update',
    edit: (e) => {
      e.status = 'returned';
      e.versions.push(versionOf(1, submittedContent()));
      e.currentVersionNumber = 1;
    },
    invariants: [INV[5], 'sla_inv_4'],
  },
  {
    key: 'a soft-deleted draft with encounterFirstEnteredAtIso and no withdrawn qas_submission',
    specs: ['EVAL-INV-012'],
    base: 'deletedDraft',
    mode: 'update',
    edit: (e) => {
      e.encounterFirstEnteredAtIso = T_FIRST_SAVE;
      e.content.encounterLocal = '2026-10-02T09:30';
      e.content.encounterAtIso = '2026-10-02T13:30:00.000Z';
    },
    invariants: [INV[5]],
  },

  // Invariant 6: encounterFirstEnteredAtIso set implies a non-null encounterLocal.
  {
    key: 'a draft whose encounter date-time was cleared after the start save',
    specs: ['EVAL-INV-013'],
    base: 'draftWithSubmission',
    mode: 'update',
    edit: (e) => {
      e.content.encounterLocal = null;
      e.content.encounterAtIso = null;
    },
    invariants: [INV[6]],
  },
  {
    key: 'a rework working copy whose encounter date-time was cleared',
    specs: ['EVAL-INV-013'],
    base: 'returned',
    mode: 'update',
    edit: (e) => {
      e.content.encounterLocal = null;
      e.content.encounterAtIso = null;
    },
    invariants: [INV[6]],
  },

  // Invariant 7: closure non-null if and only if closed.
  {
    key: 'a closure on a submitted evaluation',
    specs: ['EVAL-INV-014'],
    base: 'submitted',
    mode: 'update',
    edit: (e) => (e.closure = { id: elementId('HIS'), kind: 'not_escalated', atIso: T_DECIDED, byUserId: EVAL_USERS.qaLead.id, comment: null }),
    invariants: [INV[7]],
  },
  {
    key: 'a closure on an assigned_ops evaluation',
    specs: ['EVAL-INV-014'],
    base: 'assignedOps',
    mode: 'update',
    edit: (e) => (e.closure = { id: elementId('HIS'), kind: 'coaching_accepted', atIso: T_ACCEPTED, byUserId: EVAL_USERS.qaLead.id, comment: null }),
    invariants: [INV[7]],
  },
  { key: 'a closed evaluation without a closure', specs: ['EVAL-INV-014'], base: 'closedAccepted', mode: 'update', edit: (e) => (e.closure = null), invariants: [INV[7]] },

  // Invariant 8: assignedOpsUserId in assigned_ops and coaching_delivered only, and a member of opsAssigneeUserIds.
  {
    key: 'assignedOpsUserId set on a submitted evaluation',
    specs: ['EVAL-INV-015'],
    base: 'submitted',
    mode: 'update',
    edit: (e) => {
      e.assignedOpsUserId = EVAL_USERS.ops.id;
      e.assignedOpsNameSnapshot = EVAL_USERS.ops.name;
      e.opsAssigneeUserIds.push(EVAL_USERS.ops.id);
    },
    invariants: [INV[8]],
  },
  {
    key: 'assignedOpsUserId set on a closed evaluation',
    specs: ['EVAL-INV-015'],
    base: 'closedAccepted',
    mode: 'update',
    edit: (e) => {
      e.assignedOpsUserId = EVAL_USERS.ops.id;
      e.assignedOpsNameSnapshot = EVAL_USERS.ops.name;
    },
    invariants: [INV[8]],
  },
  {
    key: 'assignedOpsUserId null in assigned_ops',
    specs: ['EVAL-INV-015'],
    base: 'assignedOps',
    mode: 'update',
    edit: (e) => {
      e.assignedOpsUserId = null;
      e.assignedOpsNameSnapshot = null;
    },
    invariants: [INV[8]],
  },
  {
    key: 'assignedOpsUserId null in coaching_delivered',
    specs: ['EVAL-INV-015'],
    base: 'coachingDelivered',
    mode: 'update',
    edit: (e) => {
      e.assignedOpsUserId = null;
      e.assignedOpsNameSnapshot = null;
    },
    invariants: [INV[8]],
  },
  {
    key: 'assignedOpsUserId not a member of opsAssigneeUserIds',
    specs: ['EVAL-INV-015'],
    base: 'assignedOps',
    mode: 'update',
    edit: (e) => {
      e.assignedOpsUserId = EVAL_USERS.opsOther.id;
      e.assignedOpsNameSnapshot = EVAL_USERS.opsOther.name;
    },
    invariants: [INV[8]],
  },

  // Invariant 9: the counting state.
  { key: 'counted with a null validatedVersionNumber', specs: ['EVAL-INV-016'], base: 'submitted', mode: 'update', edit: (e) => (e.validation = { ...countedAtDecision(), validatedVersionNumber: null }), invariants: [INV[9]] },
  { key: 'counted while returned', specs: ['EVAL-INV-016'], base: 'returned', mode: 'update', edit: (e) => (e.validation = countedAtDecision()), invariants: [INV[9]] },
  { key: 'counted while a draft', specs: ['EVAL-INV-016'], base: 'draftWithSubmission', mode: 'update', edit: (e) => (e.validation = countedAtDecision()), invariants: [INV[9]] },
  { key: 'counted while soft-deleted', specs: ['EVAL-INV-016'], base: 'deletedDraft', mode: 'update', edit: (e) => (e.validation = countedAtDecision()), invariants: [INV[9]] },
  { key: 'not counted in assigned_ops', specs: ['EVAL-INV-017'], base: 'assignedOps', mode: 'update', edit: (e) => (e.validation.counted = false), invariants: [INV[9]] },
  { key: 'not counted in coaching_delivered', specs: ['EVAL-INV-017'], base: 'coachingDelivered', mode: 'update', edit: (e) => (e.validation.counted = false), invariants: [INV[9]] },
  { key: 'not counted in closed', specs: ['EVAL-INV-017'], base: 'closedAccepted', mode: 'update', edit: (e) => (e.validation.counted = false), invariants: [INV[9]] },

  // Invariant 10: history arrays, versions[] and opsAssigneeUserIds only grow.
  { key: 'an existing version changed', specs: ['EVAL-INV-018', 'EVAL-REC-042'], base: 'returned', mode: 'update', edit: (e) => (e.versions[0].createdByRole = 'administrator'), invariants: [APPEND_ONLY] },
  { key: 'an existing review decision changed', specs: ['EVAL-INV-018', 'EVAL-REC-042'], base: 'returned', mode: 'update', edit: (e) => (e.reviewDecisions[0].comment = 'Rewritten after the fact.'), invariants: [APPEND_ONLY] },
  { key: 'an existing review decision removed', specs: ['EVAL-INV-018', 'EVAL-REC-042'], base: 'returned', mode: 'update', edit: (e) => e.reviewDecisions.splice(0, 1), invariants: [APPEND_ONLY] },
  { key: 'an existing rework entry changed', specs: ['EVAL-INV-018', 'EVAL-REC-042'], base: 'returned', mode: 'update', edit: (e) => (e.reworkHistory[0].returnReason = 'A different reason.'), invariants: [APPEND_ONLY] },
  { key: 'an Ops assignee removed from opsAssigneeUserIds', specs: ['EVAL-INV-018', 'EVAL-REC-042'], base: 'closedAccepted', mode: 'update', edit: (e) => (e.opsAssigneeUserIds = []), invariants: [APPEND_ONLY, INV[10]] },
  { key: 'an Ops assignee replaced in opsAssigneeUserIds', specs: ['EVAL-INV-018', 'EVAL-REC-042'], base: 'closedAccepted', mode: 'update', edit: (e) => (e.opsAssigneeUserIds = [EVAL_USERS.opsOther.id]), invariants: [APPEND_ONLY, INV[10]] },

  // Invariant 11: activeTime[] (returned fixture: index 0 closed qas_submission, 1 closed qa_lead_review, 2 open qas_rework).
  { key: 'an activeTime element removed', specs: ['EVAL-INV-021'], base: 'returned', mode: 'update', edit: (e) => e.activeTime.splice(2, 1), invariants: [INV[11]] },
  { key: 'the activeTime element of a closed attempt changed', specs: ['EVAL-INV-021'], base: 'returned', mode: 'update', edit: (e) => (e.activeTime[0].activeSeconds = 960), invariants: [INV[11]] },
  { key: 'two activeTime elements for one attempt and user', specs: ['EVAL-INV-021'], base: 'returned', mode: 'update', edit: (e) => e.activeTime.push(structuredClone(e.activeTime[2])), invariants: [INV[11]] },
  {
    key: 'an activeTime element naming no attempt',
    specs: ['EVAL-INV-021'],
    base: 'returned',
    mode: 'update',
    edit: (e) => e.activeTime.push({ ...structuredClone(e.activeTime[2]), attemptId: `ATT-${testUlid(9999)}`, userId: EVAL_USERS.qaLead.id }),
    invariants: [INV[11]],
  },
  { key: 'the activeTime element of a withdrawn attempt changed', specs: ['EVAL-INV-021'], base: 'deletedDraftWithdrawn', mode: 'update', edit: (e) => (e.activeTime[0].activeSeconds += 60), invariants: [INV[11]] },
  { key: 'an activeTime stageType differing from its attempt', specs: ['EVAL-INV-021'], base: 'returned', mode: 'update', edit: (e) => (e.activeTime[2].stageType = 'qas_submission'), invariants: [INV[11]] },
  { key: 'a negative activeSeconds', specs: ['EVAL-INV-021'], base: 'returned', mode: 'update', edit: (e) => (e.activeTime[2].activeSeconds = -5), invariants: [INV[11]] },
  { key: 'a non-integer activeSeconds', specs: ['EVAL-INV-021'], base: 'returned', mode: 'update', edit: (e) => (e.activeTime[2].activeSeconds = 12.5), invariants: [INV[11]] },
]);

/** The specs the case table exercises, sorted. */
export function specsCoveredByCases() {
  return [...new Set(INVARIANT_CASES.flatMap((c) => c.specs))].sort();
}

/** The violating record of a case, built from a fresh valid fixture with ID `id`. */
export function violatingRecord(testCase, { id = 'EV-1001' } = {}) {
  return edited(VALID_FIXTURES[testCase.base]({ id }), testCase.edit);
}

/**
 * The record a test sends to a writer: the envelope fields the server stamps
 * are removed (DATA-ENV-002), and `id` too when `insert` is true.
 */
export function payloadOf(record, { insert = false } = {}) {
  const payload = structuredClone(record);
  for (const key of ['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']) delete payload[key];
  if (insert) delete payload.id;
  return payload;
}

/** START_ISO, re-exported for the tests' manual clocks (2026-10-05T14:00:00.000Z). */
export const EVAL_CLOCK_ISO = START_ISO;
