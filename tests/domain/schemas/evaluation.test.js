// EVAL's record and request schemas in the shared domain module
// (src/domain/schemas/evaluation.js, sub-slice 2e), checked through DATA's
// `validate(schema, value) -> { ok, value, fields }` wrapper.
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - The Evaluation Record: Content (the `results` and `flags` element shapes,
//     the multiline rule "normalized by the server (line endings to `\n`,
//     trimmed) and limited to 4,000 characters. Minimum lengths count the
//     trimmed text", MRN 40, source reference 200, evidence timestamp 20);
//     Scoring (classification and severity keys `meets_standard`, `medium`,
//     `high`, `critical`); Measurement (`activeTime[]`); Workflow and history
//     collections (every history element shape, `HIS-<ULID>` IDs, versions
//     `VER-<ULID>`), Record invariants;
//   - Transition table ("Reason" fields require at least 10 characters after
//     trimming; the required inputs of each action) and the activeSeconds
//     paragraph under it;
//   - Endpoints (create body; action body `{ baseVersion, ...inputs }`;
//     computed read fields "appear only in responses and are rejected in
//     requests"; `activeTime[]` "rejected in requests like every other
//     server-written collection");
//   - Saving content: the patch (allowed paths; "Any other path, including
//     ... `versions` ... is `422 VALIDATION_FAILED` on that path");
//   - Save-time validation (text limits on the text field's path);
//   - Return reason codes (request `returnReasonCodes: [{ code, target }]`;
//     stored `[{ code, labelSnapshot, target }]`); Bulk actions (bodies);
//     Coaching response (shape); Active-Time Measurement, The request input
//     ("A non-integer, negative or larger value is `422 VALIDATION_FAILED` on
//     `activeSeconds` at the body schema step. Every other action, the bulk
//     actions and `submitPreview` reject the key as an unknown path");
// the data-platform design: Shared conventions, Naming (`...AtIso` fields are
// ISO 8601 UTC strings with `Z`; enumerated values are lower_snake_case keys,
// never display labels; multiline normalization), ID formats (`VER`, `HIS`),
// Shared Domain Module "Schema validation" (strict schemas: an unknown key is
// a failing path; `fields` keys are dotted paths with numeric indexes); and
// MDATA's return reason code format (lower-case letters, digits and `_`).
//
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`schemas/evaluation.js`, owner EVAL); EVAL design, Code
// modules ("zod record and request schemas behind DATA's `validate` wrapper,
// with the append-only history arrays and the record invariants"); the
// evaluation-page design (the action panel validates "against the action's
// request schema in `src/domain/schemas/evaluation.js`"). No design names the
// exports; these tests fix them as:
//   - `evaluationRecordSchema`: the stored `evaluations` record;
//   - `evaluationRequestSchemas`: an object keyed by the endpoint action name
//     (`create` for `POST /api/evaluations`, each single action name such as
//     `update` or `returnForRework`, `bulkAssignToOperations`,
//     `bulkAcceptCoaching`, and `submitPreview` for the query), each value the
//     body schema of that request.
//
// Fixtures. The stored record is one coherent closed evaluation that holds at
// least one element of every history kind and satisfies every record
// invariant, so it is valid whether or not the record schema also checks the
// invariants: submitted, closed as not escalated, reopened to QAS Rework by
// an Administrator, resubmitted, returned for rework with a reason code,
// resubmitted with an encounter change, assigned to Operations, coaching
// returned once, coaching accepted, then a Care Navigator correction. Its
// `configSnapshot` is MDATA's `buildConfigSnapshot` result and its one SLA
// attempt is the closed `qas_submission` SLA's `openAttempt` builds (the
// same construction as tests/domain/schemas/sla-attempt-schema.test.js), so
// the embedded shapes owned by MDATA and SLA are what those modules produce.
// Every element field the specs list is present (null where no value
// applies), so each is treated as required.
//
// Not asserted, because no design or spec fixes it: the display messages;
// whether the record schema checks cross-field invariants (rejections are
// checked with `toContain` on the failing path, so an extra invariant path
// does not break a test); the element shape of `timeToSubmitHistory[]` and of
// `changedPaths[]` (both left empty); which minimum lengths beyond the "reason"
// fields and the duplicate acknowledgement reason are schema rules (the
// conditional comment and instruction minima depend on effective severity
// and overdue state, so they are business validation); whether MRN or source
// reference values come back trimmed; the error path of a missing or unknown
// `reworkHistory[].kind` (it depends on how the two entry kinds are united,
// so only the element prefix is asserted).
//
// Test data only: every name, MRN-like value and identifier below is
// fictional.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { buildConfigSnapshot } from '../../../src/domain/configSnapshot.js';
import { openAttempt } from '../../../src/domain/sla.js';
import { evaluationRecordSchema, evaluationRequestSchemas } from '../../../src/domain/schemas/evaluation.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

// ---------------------------------------------------------------------------
// Actors, master data and SLA fixtures
// ---------------------------------------------------------------------------

/** Monday 2026-10-05 10:00 EDT: the first save that opened the QAS Submission SLA. */
const MON_10_EDT = '2026-10-05T14:00:00.000Z';

const QAS = Object.freeze({ id: `USR-${testUlid(11)}`, name: 'Avery Stone', role: 'qas', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const QA_LEAD = Object.freeze({ id: `USR-${testUlid(12)}`, name: 'Rowan Hale', role: 'qa_lead', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const OPS = Object.freeze({ id: `USR-${testUlid(13)}`, name: 'Jordan Pike', role: 'ops_personnel', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const ADMIN = Object.freeze({ id: `USR-${testUlid(14)}`, name: 'Morgan Reyes', role: 'administrator', status: 'active', programCodes: Object.freeze([]) });
const DIRECTORY = Object.freeze([QAS, QA_LEAD, OPS, ADMIN]);

const CN_FROM = `CN-${testUlid(401)}`;
const CN_TO = `CN-${testUlid(402)}`;
const ENCOUNTER_TYPE_ID = `ENT-${testUlid(501)}`;
const CONFIG_REVISION = 'cfg-3f9a1c0b7d2e5a48';

const SUBMISSION_ATTEMPT_ID = `ATT-${testUlid(101)}`;
const OWNERSHIP_ENTRY_ID = `OWN-${testUlid(201)}`;
const REVIEW_1_ATTEMPT_ID = `ATT-${testUlid(102)}`;
const REWORK_1_ATTEMPT_ID = `ATT-${testUlid(103)}`;
const REVIEW_2_ATTEMPT_ID = `ATT-${testUlid(104)}`;
const REWORK_2_ATTEMPT_ID = `ATT-${testUlid(105)}`;
const REVIEW_3_ATTEMPT_ID = `ATT-${testUlid(106)}`;
const VERIFICATION_ATTEMPT_ID = `ATT-${testUlid(107)}`;

const WEEKDAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']);

/** The HAVEN calendar initializeProgramSla creates in 2026, with the holidays near the anchor. */
const FIXTURE_CALENDAR = Object.freeze({
  id: `CAL-${testUlid(1)}`,
  programCode: 'HAVEN',
  revision: 1,
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: WEEKDAYS,
  holidays: Object.freeze([
    Object.freeze({ holidayDate: '2026-09-07', label: 'Labor Day' }),
    Object.freeze({ holidayDate: '2026-10-12', label: 'Columbus Day' }),
    Object.freeze({ holidayDate: '2026-11-11', label: 'Veterans Day' }),
    Object.freeze({ holidayDate: '2026-11-26', label: 'Thanksgiving Day' }),
    Object.freeze({ holidayDate: '2026-12-25', label: 'Christmas Day' }),
  ]),
  holidaysCoveredThroughDate: '2027-12-31',
  effectiveFromIso: '2026-01-05T14:00:00.000Z',
  activatedByRequestId: null,
});

/** The default HAVEN SLA configuration. */
const FIXTURE_SLA_CONFIG = Object.freeze({
  id: `SLC-${testUlid(2)}`,
  programCode: 'HAVEN',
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
  effectiveFromIso: '2026-01-05T14:00:00.000Z',
  activatedByRequestId: null,
});

/** The first qas_submission, opened Monday 10:00 EDT and completed compliantly at 16:00 EDT. */
function closedSubmissionAttempt() {
  const evaluation = openAttempt(
    { id: 'EV-1001', programCode: 'HAVEN', status: 'draft', version: 1, slaAttempts: [] },
    {
      stageType: 'qas_submission',
      owner: { ownerKind: 'user', ownerUserId: QAS.id, chosen: false },
      atIso: MON_10_EDT,
      startBasis: 'first_save',
      effectiveSeverity: null,
      calendar: FIXTURE_CALENDAR,
      slaConfig: FIXTURE_SLA_CONFIG,
      directory: DIRECTORY,
      ids: { attemptId: SUBMISSION_ATTEMPT_ID, ownershipEntryId: OWNERSHIP_ENTRY_ID },
    },
  );
  const attempt = structuredClone(evaluation.slaAttempts.find((a) => a.id === SUBMISSION_ATTEMPT_ID));
  return {
    ...attempt,
    closedAtIso: '2026-10-05T20:00:00.000Z',
    closureKind: 'completed',
    closureReason: 'submitted',
    closedByUserId: QAS.id,
    outcome: 'compliant',
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: 'not_required',
  };
}

function guidance(subject) {
  return {
    1: `${subject}: not done.`,
    2: `${subject}: attempted with major gaps.`,
    3: `${subject}: done with minor gaps.`,
    4: `${subject}: done well.`,
    5: `${subject}: done well and confirmed with the caller.`,
  };
}

const CLASSIFICATION_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 85 }),
  Object.freeze({ key: 'medium', minScore: 75 }),
  Object.freeze({ key: 'high', minScore: 65 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);

/** The HAVEN draft configuration at first submission: rubrics L2, L1, L7 (50, 30, 20); flags CF-01, RF-04. */
function draftConfig() {
  return {
    programCode: 'HAVEN',
    programName: 'Haven Navigation Pilot',
    programStatus: 'active',
    programRevision: 4,
    complete: true,
    configRevision: CONFIG_REVISION,
    rubrics: [
      { rubricId: `RUB-${testUlid(301)}`, code: 'L2', name: 'Greeting and verification', description: 'Opens the call and verifies the caller.', category: 'Communication', weight: 50, ratingGuidance: guidance('Verification'), naCriteria: 'Caller disconnected before the greeting finished.', revision: 2 },
      { rubricId: `RUB-${testUlid(302)}`, code: 'L1', name: 'Needs assessment', description: 'Identifies the reason for the call and the next step.', category: 'Navigation', weight: 30, ratingGuidance: guidance('Assessment'), naCriteria: 'Call was a transfer with the need already recorded.', revision: 1 },
      { rubricId: `RUB-${testUlid(303)}`, code: 'L7', name: 'Closing summary', description: 'Summarizes the agreed actions before ending the call.', category: 'Communication', weight: 20, ratingGuidance: guidance('Summary'), naCriteria: 'Caller ended the call before the summary.', revision: 3 },
    ],
    classificationBands: structuredClone(CLASSIFICATION_BANDS),
    offeredFlags: [
      { flagId: `FLG-${testUlid(311)}`, code: 'CF-01', kind: 'critical_failure', name: 'Unsafe advice given', description: 'Advice outside the approved scripts.', severity: 'critical', relatedRubricCode: null, revision: 1 },
      { flagId: `FLG-${testUlid(312)}`, code: 'RF-04', kind: 'red_flag', name: 'Missed follow-up booking', description: 'A needed follow-up was identified but not booked.', severity: 'high', relatedRubricCode: 'L1', revision: 3 },
    ],
    careNavigators: [{ careNavigatorId: CN_FROM, name: 'Test Navigator One' }, { careNavigatorId: CN_TO, name: 'Test Navigator Two' }],
    encounterTypes: [{ encounterTypeId: ENCOUNTER_TYPE_ID, label: 'Outbound follow-up' }],
  };
}

const SUBMITTED_AT_ISO = '2026-10-05T20:00:00.000Z';

// ---------------------------------------------------------------------------
// The stored record
// ---------------------------------------------------------------------------

const his = (n) => `HIS-${testUlid(600 + n)}`;
const ver = (n) => `VER-${testUlid(700 + n)}`;

/** The working copy, equal to the latest version's content (invariant 3). */
function storedContent() {
  return {
    careNavigatorId: CN_TO,
    careNavigatorNameSnapshot: 'Test Navigator Two',
    mrn: 'TEST-MRN-0001',
    encounterTypeId: ENCOUNTER_TYPE_ID,
    encounterTypeNameSnapshot: 'Outbound follow-up',
    encounterLocal: '2026-10-02T11:15',
    timezone: 'America/New_York',
    encounterAtIso: '2026-10-02T15:15:00.000Z',
    sourceReference: 'REC-TEST-0001',
    results: {
      L2: { rating: 4, comment: null, commentSnippet: null, evidenceTimestamp: null, naJustification: null, nameSnapshot: 'Greeting and verification', weightSnapshot: 50 },
      L1: { rating: 2, comment: 'Did not confirm the follow-up booking with the caller.', commentSnippet: null, evidenceTimestamp: '04:35', naJustification: null, nameSnapshot: 'Needs assessment', weightSnapshot: 30 },
      L7: { rating: 'na', comment: null, commentSnippet: null, evidenceTimestamp: null, naJustification: 'Caller ended the call before the summary.', nameSnapshot: 'Closing summary', weightSnapshot: 20 },
    },
    flags: {
      'RF-04': { evidenceTimestamp: '03:12', comment: 'Follow-up was discussed but never booked.', commentSnippet: null, kind: 'red_flag', severity: 'high', nameSnapshot: 'Missed follow-up booking' },
    },
    overallComment: 'Solid opening; the follow-up booking was missed.',
  };
}

function version(n, reasonKey, createdAtIso, actor, configSnapshot) {
  return {
    id: ver(n),
    versionNumber: n,
    reasonKey,
    createdAtIso,
    createdByUserId: actor.id,
    createdByRole: actor.role,
    programCode: 'HAVEN',
    content: storedContent(),
    score: 70,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    configSnapshot: structuredClone(configSnapshot),
    snippetUses: [],
  };
}

/** The first, not-escalated closure, later kept as the reopening's priorClosure. */
function firstClosure() {
  return { id: his(1), kind: 'not_escalated', atIso: '2026-10-06T14:00:00.000Z', byUserId: QA_LEAD.id, comment: 'Scored correctly; no escalation needed.' };
}

function coachingFields() {
  return {
    notes: 'Walked through booking the follow-up before ending the call.',
    correctiveAction: 'Book every agreed follow-up while the caller is on the line.',
    expectedImprovement: 'No missed follow-up bookings in the next ten audited calls.',
    coachingDeliveredDate: '2026-10-08',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: 'Agreed to book follow-ups during the call.' },
  };
}

/** A valid closed evaluation holding one element of every history kind. */
function closedRecord() {
  const configSnapshot = buildConfigSnapshot(draftConfig(), 'CARE NETWORK', SUBMITTED_AT_ISO);
  return {
    id: 'EV-1001',
    version: 14,
    createdAtIso: MON_10_EDT,
    createdByUserId: QAS.id,
    updatedAtIso: '2026-10-09T16:00:00.000Z',
    updatedByUserId: QA_LEAD.id,
    deleted: null,

    programCode: 'HAVEN',
    programNameSnapshot: 'Haven Navigation Pilot',
    qasUserId: QAS.id,
    qasNameSnapshot: QAS.name,
    assignedQasUserId: QAS.id,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [OPS.id],
    status: 'closed',
    currentVersionNumber: 5,
    submittedAtIso: SUBMITTED_AT_ISO,
    closedAtIso: '2026-10-09T15:00:00.000Z',

    content: storedContent(),

    score: 70,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    configSnapshot,
    draftConfigRevision: CONFIG_REVISION,
    draftConfigBasis: {
      rubrics: [{ code: 'L2', weight: 50 }, { code: 'L1', weight: 30 }, { code: 'L7', weight: 20 }],
      classificationBands: structuredClone(CLASSIFICATION_BANDS),
      offeredFlags: [{ code: 'CF-01', kind: 'critical_failure', severity: 'critical' }, { code: 'RF-04', kind: 'red_flag', severity: 'high' }],
    },
    encounterFirstEnteredAtIso: MON_10_EDT,
    timeToSubmitBusinessHours: 21.75,
    timeToSubmitHistory: [],
    validation: { counted: true, validatedVersionNumber: 5, validatedAtIso: '2026-10-09T16:00:00.000Z', validatedByUserId: QA_LEAD.id, basis: 'correction' },

    activeTime: [
      {
        attemptId: SUBMISSION_ATTEMPT_ID,
        stageType: 'qas_submission',
        userId: QAS.id,
        activeSeconds: 1260,
        reportCount: 3,
        firstReportedAtIso: MON_10_EDT,
        lastReportedAtIso: SUBMITTED_AT_ISO,
        methodKey: 'visible_focused_input_60s',
        source: 'client',
      },
    ],

    versions: [
      version(1, 'submitted', SUBMITTED_AT_ISO, QAS, configSnapshot),
      version(2, 'admin_reopened', '2026-10-06T16:00:00.000Z', ADMIN, configSnapshot),
      version(3, 'rework_resubmitted', '2026-10-07T14:00:00.000Z', QAS, configSnapshot),
      version(4, 'rework_resubmitted', '2026-10-08T14:00:00.000Z', QAS, configSnapshot),
      version(5, 'care_navigator_corrected', '2026-10-09T16:00:00.000Z', QA_LEAD, configSnapshot),
    ],

    reviewDecisions: [
      {
        id: his(2),
        decision: 'not_escalated',
        versionNumber: 1,
        decidedAtIso: '2026-10-06T14:00:00.000Z',
        decidedByUserId: QA_LEAD.id,
        comment: 'Scored correctly; no escalation needed.',
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: REVIEW_1_ATTEMPT_ID,
        returnReasonCodes: [],
      },
      {
        id: his(6),
        decision: 'returned_for_rework',
        versionNumber: 3,
        decidedAtIso: '2026-10-07T16:00:00.000Z',
        decidedByUserId: QA_LEAD.id,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: REVIEW_2_ATTEMPT_ID,
        returnReasonCodes: [{ code: 'evidence_missing', labelSnapshot: 'Evidence missing', target: 'L1' }],
      },
      {
        id: his(9),
        decision: 'assigned_to_operations',
        versionNumber: 4,
        decidedAtIso: '2026-10-08T15:00:00.000Z',
        decidedByUserId: QA_LEAD.id,
        comment: null,
        instructions: 'Coach on booking follow-ups during the call.',
        assignedOpsUserId: OPS.id,
        completedAttemptId: REVIEW_3_ATTEMPT_ID,
        returnReasonCodes: [],
      },
    ],

    reworkHistory: [
      {
        id: his(4),
        kind: 'returned',
        round: 1,
        source: 'administrator_reopening',
        returnReason: 'Reopened to re-check the follow-up flag after a caller complaint.',
        reworkTargets: [],
        returnedByUserId: ADMIN.id,
        returnedAtIso: '2026-10-06T16:00:00.000Z',
        returnedVersionNumber: 2,
        qasReworkAttemptId: REWORK_1_ATTEMPT_ID,
      },
      {
        id: his(5),
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-07T14:00:00.000Z',
        resubmittedByUserId: QAS.id,
        resubmittedVersionNumber: 3,
        scoreBefore: 70,
        scoreAfter: 70,
        classificationBefore: 'high',
        classificationAfter: 'high',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'high',
        changedPaths: [],
      },
      {
        id: his(7),
        kind: 'returned',
        round: 2,
        source: 'qa_lead_return',
        returnReason: 'Add the evidence timestamp for the L1 comment.',
        reworkTargets: ['L1'],
        returnedByUserId: QA_LEAD.id,
        returnedAtIso: '2026-10-07T16:00:00.000Z',
        returnedVersionNumber: 3,
        qasReworkAttemptId: REWORK_2_ATTEMPT_ID,
      },
      {
        id: his(8),
        kind: 'resubmitted',
        round: 2,
        resubmittedAtIso: '2026-10-08T14:00:00.000Z',
        resubmittedByUserId: QAS.id,
        resubmittedVersionNumber: 4,
        scoreBefore: 70,
        scoreAfter: 70,
        classificationBefore: 'high',
        classificationAfter: 'high',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'high',
        changedPaths: [],
      },
    ],

    coachingResponse: {
      id: his(11),
      attemptNumber: 2,
      status: 'submitted',
      ...coachingFields(),
      savedAtIso: '2026-10-09T13:30:00.000Z',
      submittedAtIso: '2026-10-09T14:00:00.000Z',
      submittedByUserId: OPS.id,
    },

    coachingHistory: [
      {
        id: his(10),
        attemptNumber: 1,
        status: 'submitted',
        ...coachingFields(),
        savedAtIso: null,
        submittedAtIso: '2026-10-08T18:00:00.000Z',
        submittedByUserId: OPS.id,
        endedKind: 'returned_to_operations',
        endedReason: 'Add the expected improvement and a measurable target.',
        endedByUserId: QA_LEAD.id,
        endedAtIso: '2026-10-08T19:00:00.000Z',
      },
    ],

    closure: { id: his(12), kind: 'coaching_accepted', atIso: '2026-10-09T15:00:00.000Z', byUserId: QA_LEAD.id, comment: 'Coaching covers the missed booking.' },

    administrativeReopenings: [
      {
        id: his(3),
        sequence: 1,
        reason: 'Reopened to re-check the follow-up flag after a caller complaint.',
        destination: 'qas_rework',
        actorUserId: ADMIN.id,
        reopenedAtIso: '2026-10-06T16:00:00.000Z',
        priorStatus: 'closed',
        priorClosure: firstClosure(),
        withdrawnAttemptId: null,
        openedAttemptId: REWORK_1_ATTEMPT_ID,
        createdVersionNumber: 2,
        withdrawnOpsUserId: null,
      },
    ],

    encounterCorrectionHistory: [
      {
        id: his(13),
        priorLocal: '2026-10-02T11:00',
        correctedLocal: '2026-10-02T11:15',
        reason: 'Recording shows the call started at 11:15.',
        actorUserId: QAS.id,
        actorRole: 'qas',
        correctedAtIso: '2026-10-08T14:00:00.000Z',
        workflowContext: 'qas_rework',
        relatedVersionNumber: 4,
        priorTimeToSubmitBusinessHours: 22,
        recalculatedTimeToSubmitBusinessHours: 21.75,
      },
    ],

    careNavigatorCorrectionHistory: [
      {
        id: his(14),
        fromCareNavigatorId: CN_FROM,
        fromNameSnapshot: 'Test Navigator One',
        toCareNavigatorId: CN_TO,
        toNameSnapshot: 'Test Navigator Two',
        reason: 'The call was handled by the second navigator.',
        actorUserId: QA_LEAD.id,
        actorRole: 'qa_lead',
        workflowContext: 'correction',
        atIso: '2026-10-09T16:00:00.000Z',
        relatedVersionNumber: 5,
      },
    ],

    duplicateAcknowledgements: [
      {
        id: his(15),
        matchedEvaluationIds: ['EV-1002'],
        reason: 'Second call with the same caller on the same day.',
        actorUserId: QAS.id,
        atIso: SUBMITTED_AT_ISO,
        versionNumber: 1,
      },
    ],

    slaAttempts: [closedSubmissionAttempt()],
  };
}

// ---------------------------------------------------------------------------
// Request bodies: a minimal valid body per request schema
// ---------------------------------------------------------------------------

const BASE_VERSION = 7;
const REASON = 'Recording shows a different start time.';

const REQUEST_BODIES = {
  create: () => ({ programCode: 'HAVEN', content: { sourceReference: 'REC-TEST-0002' } }),
  update: () => ({ baseVersion: BASE_VERSION, content: { overallComment: 'Draft summary for the test call.' } }),
  submit: () => ({ baseVersion: BASE_VERSION }),
  closeNotEscalated: () => ({ baseVersion: BASE_VERSION, comment: 'Scored correctly; no escalation needed.' }),
  returnForRework: () => ({
    baseVersion: BASE_VERSION,
    reason: 'Add the evidence timestamp for the L1 comment.',
    returnReasonCodes: [{ code: 'evidence_missing', target: 'L1' }],
    reworkTargets: ['L1'],
  }),
  assignToOperations: () => ({ baseVersion: BASE_VERSION, assignedOpsUserId: OPS.id, instructions: 'Coach on booking follow-ups during the call.' }),
  saveCoachingDraft: () => ({ baseVersion: BASE_VERSION, ...coachingFields() }),
  submitCoaching: () => ({ baseVersion: BASE_VERSION, ...coachingFields() }),
  returnCoaching: () => ({ baseVersion: BASE_VERSION, reason: 'Add the expected improvement and a measurable target.' }),
  acceptCoaching: () => ({ baseVersion: BASE_VERSION }),
  adminReopen: () => ({ baseVersion: BASE_VERSION, destination: 'qa_lead_review', reason: 'Reopened to re-check the follow-up flag.' }),
  correctEncounter: () => ({ baseVersion: BASE_VERSION, encounterLocal: '2026-10-02T11:15', reason: REASON }),
  correctCareNavigator: () => ({ baseVersion: BASE_VERSION, careNavigatorId: CN_TO, reason: 'The call was handled by the second navigator.' }),
  deleteDraft: () => ({ baseVersion: BASE_VERSION }),
  restoreDraft: () => ({ baseVersion: BASE_VERSION }),
  bulkAssignToOperations: () => ({ items: [{ id: 'EV-1001', baseVersion: 7 }, { id: 'EV-1002', baseVersion: 3 }], assignedOpsUserId: OPS.id }),
  bulkAcceptCoaching: () => ({ items: [{ id: 'EV-1001', baseVersion: 7 }, { id: 'EV-1002', baseVersion: 3 }] }),
  submitPreview: () => ({ evaluationId: 'EV-1001', contentPatch: { overallComment: 'Draft summary for the test call.' } }),
};

const ACTIVE_SECONDS_ACTIONS = [
  'create', 'update', 'submit', 'closeNotEscalated', 'returnForRework', 'assignToOperations',
  'saveCoachingDraft', 'submitCoaching', 'returnCoaching', 'acceptCoaching',
];
const NO_ACTIVE_SECONDS_ACTIONS = [
  'adminReopen', 'correctEncounter', 'correctCareNavigator', 'deleteDraft', 'restoreDraft',
  'bulkAssignToOperations', 'bulkAcceptCoaching', 'submitPreview',
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requestSchema(action) {
  const schema = evaluationRequestSchemas[action];
  if (!schema) throw new Error(`evaluationRequestSchemas has no '${action}' schema`);
  return schema;
}

/** Walks a dotted path (numeric segments index arrays) and returns [parent, lastKey]. */
function parentOf(root, dotted) {
  const segments = dotted.split('.');
  let node = root;
  for (const segment of segments.slice(0, -1)) {
    if (node == null || !(segment in Object(node))) throw new Error(`fixture has no path '${dotted}'`);
    node = node[segment];
  }
  const last = segments[segments.length - 1];
  if (node == null || !(last in Object(node))) throw new Error(`fixture has no path '${dotted}'`);
  return [node, last];
}

function withValueAt(root, dotted, value) {
  const copy = structuredClone(root);
  const [parent, key] = parentOf(copy, dotted);
  parent[key] = value;
  return copy;
}

function withoutPath(root, dotted) {
  const copy = structuredClone(root);
  const [parent, key] = parentOf(copy, dotted);
  delete parent[key];
  return copy;
}

function getAt(root, dotted) {
  const [parent, key] = parentOf(root, dotted);
  return parent[key];
}

function expectValid(schema, value) {
  const result = validate(schema, value);
  expect(result.fields).toEqual({});
  expect(result.ok).toBe(true);
  return result;
}

function expectInvalidAt(schema, value, path) {
  const result = validate(schema, value);
  expect(result.ok).toBe(false);
  expect(result.value).toBeUndefined();
  expect(Object.keys(result.fields)).toContain(path);
  expect(typeof result.fields[path]).toBe('string');
  expect(result.fields[path].length).toBeGreaterThan(0);
  return result;
}

/** `n` visible characters with no surrounding whitespace. */
const text = (n) => 'x'.repeat(n);

// ---------------------------------------------------------------------------
// Record schema
// ---------------------------------------------------------------------------

describe('evaluationRecordSchema: one valid element of every history kind', () => {
  // @spec EVAL-REC-019, EVAL-REC-020, EVAL-REC-025, EVAL-REC-031, EVAL-REC-033, EVAL-REC-034, EVAL-REC-035, EVAL-REC-036, EVAL-REC-037, EVAL-REC-038, EVAL-REC-039, EVAL-REC-040, EVAL-REC-041, EVAL-REC-047, EVAL-REC-051, EVAL-COACH-001
  it('accepts the closed record and returns its history elements unchanged', () => {
    const record = closedRecord();
    const { value } = expectValid(evaluationRecordSchema, record);
    expect(value.status).toBe('closed');
    expect(value.versions.map((v) => v.id)).toEqual([ver(1), ver(2), ver(3), ver(4), ver(5)]);
    expect(value.reviewDecisions.map((d) => d.decision)).toEqual(['not_escalated', 'returned_for_rework', 'assigned_to_operations']);
    expect(value.reviewDecisions[1].returnReasonCodes).toEqual([{ code: 'evidence_missing', labelSnapshot: 'Evidence missing', target: 'L1' }]);
    expect(value.reworkHistory.map((e) => [e.kind, e.round])).toEqual([['returned', 1], ['resubmitted', 1], ['returned', 2], ['resubmitted', 2]]);
    expect(value.coachingResponse).toEqual(record.coachingResponse);
    expect(value.coachingHistory).toEqual(record.coachingHistory);
    expect(value.closure).toEqual({ id: his(12), kind: 'coaching_accepted', atIso: '2026-10-09T15:00:00.000Z', byUserId: QA_LEAD.id, comment: 'Coaching covers the missed booking.' });
    expect(value.administrativeReopenings[0].priorClosure).toEqual(firstClosure());
    expect(value.encounterCorrectionHistory).toEqual(record.encounterCorrectionHistory);
    expect(value.careNavigatorCorrectionHistory).toEqual(record.careNavigatorCorrectionHistory);
    expect(value.duplicateAcknowledgements).toEqual(record.duplicateAcknowledgements);
    expect(value.activeTime).toEqual(record.activeTime);
    expect(value.content.results.L7.rating).toBe('na');
    expect(value.content.flags['RF-04'].kind).toBe('red_flag');
  });

  // @spec EVAL-REC-034
  it.each(['qa_lead_return', 'administrator_reopening'])('accepts a returned rework entry with source %s', (source) => {
    const record = withValueAt(closedRecord(), 'reworkHistory.0.source', source);
    const { value } = expectValid(evaluationRecordSchema, record);
    expect(value.reworkHistory[0].source).toBe(source);
  });

  // @spec EVAL-REC-036
  it.each(['returned_to_operations', 'administrative_reopening'])('accepts a coaching history entry ended as %s', (endedKind) => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), 'coachingHistory.0.endedKind', endedKind));
    expect(value.coachingHistory[0].endedKind).toBe(endedKind);
  });

  // @spec EVAL-REC-037
  it('accepts a not_escalated closure', () => {
    const record = closedRecord();
    record.closure = { ...record.closure, kind: 'not_escalated' };
    const { value } = expectValid(evaluationRecordSchema, record);
    expect(value.closure.kind).toBe('not_escalated');
  });

  // @spec EVAL-REC-038
  it.each(['qa_lead_review', 'qas_rework'])('accepts an administrative reopening to %s', (destination) => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), 'administrativeReopenings.0.destination', destination));
    expect(value.administrativeReopenings[0].destination).toBe(destination);
  });

  // @spec EVAL-REC-039, EVAL-REC-040
  it.each([
    ['encounterCorrectionHistory.0.workflowContext', 'correction'],
    ['encounterCorrectionHistory.0.workflowContext', 'qas_rework'],
    ['careNavigatorCorrectionHistory.0.workflowContext', 'correction'],
    ['careNavigatorCorrectionHistory.0.workflowContext', 'qas_rework'],
  ])('accepts %s = %s', (path, workflowContext) => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), path, workflowContext));
    expect(getAt(value, path)).toBe(workflowContext);
  });

  // @spec EVAL-COACH-001
  it.each([
    ['coachingResponse.status', 'draft'],
    ['coachingResponse.status', 'submitted'],
    ['coachingResponse.careNavigatorResponse.kind', 'acknowledged'],
    ['coachingResponse.careNavigatorResponse.kind', 'disagreed'],
    ['coachingResponse.careNavigatorResponse.kind', 'not_captured'],
  ])('accepts %s = %s', (path, key) => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), path, key));
    expect(getAt(value, path)).toBe(key);
  });

  // @spec EVAL-REC-051
  it.each(['client', 'seed'])('accepts an activeTime element with source %s', (source) => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), 'activeTime.0.source', source));
    expect(value.activeTime[0].source).toBe(source);
  });

  // @spec EVAL-REC-019
  it.each([1, 2, 3, 4, 5, 'na', null])('accepts a stored rubric rating of %s', (rating) => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), 'content.results.L2.rating', rating));
    expect(value.content.results.L2.rating).toBe(rating);
  });
});

/** Every element field the specs list, as dotted paths into closedRecord(). */
const REQUIRED_ELEMENT_FIELDS = [
  ...['rating', 'comment', 'commentSnippet', 'evidenceTimestamp', 'naJustification', 'nameSnapshot', 'weightSnapshot'].map((f) => ['EVAL-REC-019', `content.results.L1.${f}`]),
  ...['evidenceTimestamp', 'comment', 'commentSnippet', 'kind', 'severity', 'nameSnapshot'].map((f) => ['EVAL-REC-020', `content.flags.RF-04.${f}`]),
  ...['id', 'decision', 'versionNumber', 'decidedAtIso', 'decidedByUserId', 'comment', 'instructions', 'assignedOpsUserId', 'completedAttemptId', 'returnReasonCodes'].map((f) => ['EVAL-REC-033', `reviewDecisions.1.${f}`]),
  ...['code', 'labelSnapshot', 'target'].map((f) => ['EVAL-REC-033', `reviewDecisions.1.returnReasonCodes.0.${f}`]),
  ...['id', 'round', 'source', 'returnReason', 'reworkTargets', 'returnedByUserId', 'returnedAtIso', 'returnedVersionNumber', 'qasReworkAttemptId'].map((f) => ['EVAL-REC-034', `reworkHistory.2.${f}`]),
  ...['id', 'round', 'resubmittedAtIso', 'resubmittedByUserId', 'resubmittedVersionNumber', 'scoreBefore', 'scoreAfter', 'classificationBefore', 'classificationAfter', 'effectiveSeverityBefore', 'effectiveSeverityAfter', 'changedPaths'].map((f) => ['EVAL-REC-035', `reworkHistory.3.${f}`]),
  ...['id', 'attemptNumber', 'status', 'notes', 'correctiveAction', 'expectedImprovement', 'coachingDeliveredDate', 'supportingNotes', 'careNavigatorResponse', 'savedAtIso', 'submittedAtIso', 'submittedByUserId'].map((f) => ['EVAL-COACH-001', `coachingResponse.${f}`]),
  ...['kind', 'comment'].map((f) => ['EVAL-COACH-001', `coachingResponse.careNavigatorResponse.${f}`]),
  ...['id', 'attemptNumber', 'status', 'notes', 'correctiveAction', 'careNavigatorResponse', 'submittedByUserId', 'endedKind', 'endedReason', 'endedByUserId', 'endedAtIso'].map((f) => ['EVAL-REC-036', `coachingHistory.0.${f}`]),
  ...['id', 'kind', 'atIso', 'byUserId', 'comment'].map((f) => ['EVAL-REC-037', `closure.${f}`]),
  ...['id', 'sequence', 'reason', 'destination', 'actorUserId', 'reopenedAtIso', 'priorStatus', 'priorClosure', 'withdrawnAttemptId', 'openedAttemptId', 'createdVersionNumber', 'withdrawnOpsUserId'].map((f) => ['EVAL-REC-038', `administrativeReopenings.0.${f}`]),
  ...['id', 'priorLocal', 'correctedLocal', 'reason', 'actorUserId', 'actorRole', 'correctedAtIso', 'workflowContext', 'relatedVersionNumber', 'priorTimeToSubmitBusinessHours', 'recalculatedTimeToSubmitBusinessHours'].map((f) => ['EVAL-REC-039', `encounterCorrectionHistory.0.${f}`]),
  ...['id', 'fromCareNavigatorId', 'fromNameSnapshot', 'toCareNavigatorId', 'toNameSnapshot', 'reason', 'actorUserId', 'actorRole', 'workflowContext', 'atIso', 'relatedVersionNumber'].map((f) => ['EVAL-REC-040', `careNavigatorCorrectionHistory.0.${f}`]),
  ...['id', 'matchedEvaluationIds', 'reason', 'actorUserId', 'atIso', 'versionNumber'].map((f) => ['EVAL-REC-041', `duplicateAcknowledgements.0.${f}`]),
  ...['attemptId', 'stageType', 'userId', 'activeSeconds', 'reportCount', 'firstReportedAtIso', 'lastReportedAtIso', 'methodKey', 'source'].map((f) => ['EVAL-REC-051', `activeTime.0.${f}`]),
];

describe('evaluationRecordSchema: an element missing a field is rejected on its dotted path', () => {
  // @spec EVAL-REC-019, EVAL-REC-020, EVAL-REC-033, EVAL-REC-034, EVAL-REC-035, EVAL-REC-036, EVAL-REC-037, EVAL-REC-038, EVAL-REC-039, EVAL-REC-040, EVAL-REC-041, EVAL-REC-051, EVAL-COACH-001
  it.each(REQUIRED_ELEMENT_FIELDS)('%s: rejects a record without %s', (_spec, path) => {
    expectInvalidAt(evaluationRecordSchema, withoutPath(closedRecord(), path), path);
  });

  // @spec EVAL-REC-033, EVAL-REC-036, EVAL-REC-041, EVAL-REC-051
  it.each([
    'reviewDecisions.0.note',
    'coachingHistory.0.extra',
    'duplicateAcknowledgements.0.matchedMrn',
    'activeTime.0.durationMs',
  ])('rejects an unknown key at %s', (path) => {
    const [parentPath, key] = [path.split('.').slice(0, -1).join('.'), path.split('.').at(-1)];
    const record = closedRecord();
    getAt(record, parentPath)[key] = 'unexpected';
    expectInvalidAt(evaluationRecordSchema, record, path);
  });
});

describe('evaluationRecordSchema: enumerated keys', () => {
  // @spec EVAL-REC-019, EVAL-REC-020, EVAL-REC-033, EVAL-REC-034, EVAL-REC-036, EVAL-REC-037, EVAL-REC-038, EVAL-REC-039, EVAL-REC-040, EVAL-REC-051, EVAL-COACH-001
  it.each([
    ['content.results.L1.rating', 0],
    ['content.results.L1.rating', 6],
    ['content.results.L1.rating', 2.5],
    ['content.results.L1.rating', 'NA'],
    ['content.results.L1.rating', '2'],
    ['content.flags.RF-04.kind', 'Red Flag'],
    ['content.flags.RF-04.severity', 'High'],
    ['reviewDecisions.0.decision', 'escalated'],
    ['reviewDecisions.2.decision', 'Assigned to Operations'],
    ['reworkHistory.0.source', 'admin_reopen'],
    ['reworkHistory.2.source', 'QA Lead return'],
    ['coachingHistory.0.endedKind', 'returned'],
    ['coachingResponse.status', 'delivered'],
    ['coachingResponse.careNavigatorResponse.kind', 'agreed'],
    ['closure.kind', 'accepted'],
    ['closure.kind', 'returned_for_rework'],
    ['administrativeReopenings.0.destination', 'submitted'],
    ['administrativeReopenings.0.destination', 'QAS Rework'],
    ['encounterCorrectionHistory.0.workflowContext', 'rework'],
    ['careNavigatorCorrectionHistory.0.workflowContext', 'admin_reopen'],
    ['activeTime.0.source', 'browser'],
    ['activeTime.0.source', 'Client'],
  ])('rejects %s = %j on that path', (path, bad) => {
    expectInvalidAt(evaluationRecordSchema, withValueAt(closedRecord(), path, bad), path);
  });

  // @spec EVAL-REC-043
  it.each(['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed'])('accepts the lifecycle key %s as the stored status', (key) => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), 'status', key));
    expect(value.status).toBe(key);
  });

  // @spec EVAL-REC-043
  it.each(['Submitted for QA Lead Review', 'Open / Draft', 'Closed', 'SUBMITTED'])('rejects the display label %j as the stored status on the status path', (label) => {
    expectInvalidAt(evaluationRecordSchema, withValueAt(closedRecord(), 'status', label), 'status');
  });

  // @spec EVAL-REC-020
  it('rejects a null flag entry on its path: a code present in content.flags is a selected flag', () => {
    expectInvalidAt(evaluationRecordSchema, withValueAt(closedRecord(), 'content.flags.RF-04', null), 'content.flags.RF-04');
  });

  // @spec EVAL-REC-020
  it('rejects a selection key on a stored flag: presence alone means selected', () => {
    const record = closedRecord();
    record.content.flags['RF-04'].selected = true;
    expectInvalidAt(evaluationRecordSchema, record, 'content.flags.RF-04.selected');
  });

  // @spec EVAL-REC-034, EVAL-REC-035
  it('rejects a rework entry with an unknown kind on that element', () => {
    const result = validate(evaluationRecordSchema, withValueAt(closedRecord(), 'reworkHistory.1.kind', 'reopened'));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).some((k) => k === 'reworkHistory.1' || k.startsWith('reworkHistory.1.'))).toBe(true);
  });

  // @spec EVAL-REC-033
  it('rejects return reason codes on a decision other than returned_for_rework', () => {
    const record = withValueAt(closedRecord(), 'reviewDecisions.0.returnReasonCodes', [{ code: 'evidence_missing', labelSnapshot: 'Evidence missing', target: null }]);
    const result = validate(evaluationRecordSchema, record);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).some((k) => k.startsWith('reviewDecisions.0'))).toBe(true);
  });

  // @spec EVAL-REC-025
  it.each(['meets_standard', 'medium', 'high', 'critical'])('accepts %s as scoreClassification and effectiveSeverity', (key) => {
    const record = closedRecord();
    record.scoreClassification = key;
    record.effectiveSeverity = key;
    record.versions[4].scoreClassification = key;
    record.versions[4].effectiveSeverity = key;
    const { value } = expectValid(evaluationRecordSchema, record);
    expect([value.scoreClassification, value.effectiveSeverity]).toEqual([key, key]);
  });

  // @spec EVAL-REC-025
  it.each([
    ['scoreClassification', 'Critical'],
    ['scoreClassification', 'meets standard'],
    ['effectiveSeverity', 'low'],
    ['effectiveSeverity', 'High'],
    ['versions.0.scoreClassification', 'Medium'],
    ['versions.4.effectiveSeverity', 'severe'],
    ['reworkHistory.1.classificationAfter', 'Meets Standard'],
    ['reworkHistory.3.effectiveSeverityBefore', 'urgent'],
  ])('rejects %s = %j on that path', (path, bad) => {
    expectInvalidAt(evaluationRecordSchema, withValueAt(closedRecord(), path, bad), path);
  });

  // The store keeps a score classification only as a band key, never a label, color or tone object.
  // @spec MDATA-BAND-008
  it.each([
    ['scoreClassification', 'High'],
    ['scoreClassification', 'Meets Standard'],
    ['scoreClassification', { key: 'high', label: 'High' }],
    ['versions.4.scoreClassification', 'High'],
    ['versions.4.scoreClassification', { key: 'high', tone: 'warning' }],
  ])('stores %s only as a band key: rejects %j', (path, bad) => {
    expectInvalidAt(evaluationRecordSchema, withValueAt(closedRecord(), path, bad), path);
    const { value } = expectValid(evaluationRecordSchema, withValueAt(withValueAt(closedRecord(), 'scoreClassification', 'high'), 'versions.4.scoreClassification', 'high'));
    expect(value.scoreClassification).toBe('high');
  });
});

describe('evaluationRecordSchema: VER- and HIS- element IDs', () => {
  // @spec EVAL-REC-031
  it.each([
    ['versions.0.id', his(90)],
    ['versions.4.id', 'VER-1'],
    ['versions.1.id', `ATT-${testUlid(790)}`],
    ['reviewDecisions.0.id', ver(90)],
    ['reworkHistory.0.id', ver(91)],
    ['reworkHistory.1.id', 'HIS-01'],
    ['coachingHistory.0.id', `ATT-${testUlid(791)}`],
    ['coachingResponse.id', ver(92)],
    ['closure.id', ver(93)],
    ['administrativeReopenings.0.id', ver(94)],
    ['encounterCorrectionHistory.0.id', `his-${testUlid(792)}`],
    ['careNavigatorCorrectionHistory.0.id', ver(95)],
    ['duplicateAcknowledgements.0.id', 'EV-1002'],
  ])('rejects %s = %s on that path', (path, bad) => {
    expectInvalidAt(evaluationRecordSchema, withValueAt(closedRecord(), path, bad), path);
  });

  // @spec EVAL-REC-031
  it('accepts VER-<ULID> version IDs and HIS-<ULID> IDs on history entries, the coaching response and the closure', () => {
    const { value } = expectValid(evaluationRecordSchema, closedRecord());
    const ulid = /^[0-9A-HJKMNP-TV-Z]{26}$/;
    for (const v of value.versions) expect(v.id).toMatch(/^VER-/);
    const historyIds = [
      ...value.reviewDecisions, ...value.reworkHistory, ...value.coachingHistory, ...value.administrativeReopenings,
      ...value.encounterCorrectionHistory, ...value.careNavigatorCorrectionHistory, ...value.duplicateAcknowledgements,
      value.coachingResponse, value.closure, value.administrativeReopenings[0].priorClosure,
    ].map((e) => e.id);
    expect(historyIds).toHaveLength(15);
    for (const id of historyIds) {
      expect(id.slice(0, 4)).toBe('HIS-');
      expect(id.slice(4)).toMatch(ulid);
    }
  });
});

describe('evaluationRecordSchema: AtIso fields are ISO 8601 UTC instants', () => {
  const AT_ISO_PATHS = [
    'submittedAtIso',
    'closedAtIso',
    'encounterFirstEnteredAtIso',
    'content.encounterAtIso',
    'validation.validatedAtIso',
    'versions.0.createdAtIso',
    'reviewDecisions.1.decidedAtIso',
    'reworkHistory.0.returnedAtIso',
    'reworkHistory.1.resubmittedAtIso',
    'coachingResponse.savedAtIso',
    'coachingResponse.submittedAtIso',
    'coachingHistory.0.endedAtIso',
    'closure.atIso',
    'administrativeReopenings.0.reopenedAtIso',
    'administrativeReopenings.0.priorClosure.atIso',
    'encounterCorrectionHistory.0.correctedAtIso',
    'careNavigatorCorrectionHistory.0.atIso',
    'duplicateAcknowledgements.0.atIso',
    'activeTime.0.firstReportedAtIso',
    'activeTime.0.lastReportedAtIso',
  ];
  const NOT_UTC_INSTANTS = [
    ['a locale string', '10/6/2026, 10:00:00 AM'],
    ['an offset instead of Z', '2026-10-06T10:00:00.000-04:00'],
    ['no zone', '2026-10-06T14:00:00.000'],
    ['a date only', '2026-10-06'],
  ];
  const cases = AT_ISO_PATHS.flatMap((path) => NOT_UTC_INSTANTS.map(([label, bad]) => [path, label, bad]));

  // @spec EVAL-REC-047
  it.each(cases)('rejects %s holding %s', (path, _label, bad) => {
    expectInvalidAt(evaluationRecordSchema, withValueAt(closedRecord(), path, bad), path);
  });

  // @spec EVAL-REC-047
  it('accepts a whole-second UTC instant ending in Z', () => {
    const { value } = expectValid(evaluationRecordSchema, withValueAt(closedRecord(), 'closure.atIso', '2026-10-09T15:00:00Z'));
    expect(value.closure.atIso).toBe('2026-10-09T15:00:00Z');
  });
});

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

describe('evaluationRequestSchemas: multiline text is normalized', () => {
  // @spec EVAL-REC-022
  it('normalizes \\r\\n to \\n and trims every multiline field of an update content patch', () => {
    const body = {
      baseVersion: BASE_VERSION,
      content: {
        overallComment: '  Solid opening.\r\nFollow-up was missed.\r\n  ',
        results: {
          L1: { rating: 2, comment: '\r\n Did not confirm\r\nthe booking. ', evidenceTimestamp: '04:35' },
          L7: { rating: 'na', naJustification: '\tCaller hung up\r\nbefore the summary.\r\n' },
        },
        flags: { 'RF-04': { evidenceTimestamp: '03:12', comment: '  Follow-up discussed\r\nbut never booked.  ' } },
      },
    };
    const { value } = expectValid(requestSchema('update'), body);
    expect(value.content.overallComment).toBe('Solid opening.\nFollow-up was missed.');
    expect(value.content.results.L1.comment).toBe('Did not confirm\nthe booking.');
    expect(value.content.results.L7.naJustification).toBe('Caller hung up\nbefore the summary.');
    expect(value.content.flags['RF-04'].comment).toBe('Follow-up discussed\nbut never booked.');
  });

  // @spec EVAL-REC-022
  it.each([
    ['closeNotEscalated', 'comment'],
    ['returnForRework', 'reason'],
    ['assignToOperations', 'instructions'],
    ['saveCoachingDraft', 'notes'],
    ['saveCoachingDraft', 'correctiveAction'],
    ['submitCoaching', 'expectedImprovement'],
    ['returnCoaching', 'reason'],
    ['adminReopen', 'reason'],
    ['correctEncounter', 'reason'],
    ['correctCareNavigator', 'reason'],
  ])('%s normalizes %s', (action, path) => {
    const body = withValueAt(REQUEST_BODIES[action](), path, '  First line of the note.\r\nSecond line.\r\n\r\n ');
    const { value } = expectValid(requestSchema(action), body);
    expect(getAt(value, path)).toBe('First line of the note.\nSecond line.');
  });

  // @spec EVAL-REC-022
  it('normalizes the duplicate acknowledgement reason on submit', () => {
    const body = { baseVersion: BASE_VERSION, duplicateAcknowledgement: { matchedEvaluationIds: ['EV-1002'], reason: ' Second call\r\nsame day. ' } };
    const { value } = expectValid(requestSchema('submit'), body);
    expect(value.duplicateAcknowledgement.reason).toBe('Second call\nsame day.');
  });
});

describe('evaluationRequestSchemas: minimum lengths count the trimmed text', () => {
  const REASON_PATHS = [
    ['returnForRework', 'reason'],
    ['returnCoaching', 'reason'],
    ['adminReopen', 'reason'],
    ['correctEncounter', 'reason'],
    ['correctCareNavigator', 'reason'],
    ['submit', 'duplicateAcknowledgement.reason'],
  ];
  const bodyFor = (action) => (action === 'submit'
    ? { baseVersion: BASE_VERSION, duplicateAcknowledgement: { matchedEvaluationIds: ['EV-1002'], reason: 'Second call on the same day.' } }
    : REQUEST_BODIES[action]());

  // @spec EVAL-REC-023
  it.each(REASON_PATHS)('%s rejects %s with 9 characters once trimmed, though 14 are sent', (action, path) => {
    const sent = '  Too short\r\n ';
    expect(sent.length).toBe(14);
    expectInvalidAt(requestSchema(action), withValueAt(bodyFor(action), path, sent), path);
  });

  // @spec EVAL-REC-023
  it.each(REASON_PATHS)('%s rejects %s whose \\r\\n leaves 9 characters after normalization', (action, path) => {
    const sent = 'Line\r\nTwo!';
    expect(sent.length).toBe(10);
    expectInvalidAt(requestSchema(action), withValueAt(bodyFor(action), path, sent), path);
  });

  // @spec EVAL-REC-023
  it.each(REASON_PATHS)('%s accepts %s with exactly 10 characters once trimmed', (action, path) => {
    const { value } = expectValid(requestSchema(action), withValueAt(bodyFor(action), path, ' \r\nTen chars!   '));
    expect(getAt(value, path)).toBe('Ten chars!');
  });

  // @spec EVAL-REC-023
  it('rejects a whitespace-only reason as too short', () => {
    expectInvalidAt(requestSchema('returnForRework'), withValueAt(REQUEST_BODIES.returnForRework(), 'reason', ' \r\n'.repeat(8)), 'reason');
  });
});

describe('evaluationRequestSchemas: text limits on concrete paths', () => {
  const MULTILINE_PATHS = [
    ['update', 'content.overallComment'],
    ['update', 'content.results.L1.comment'],
    ['update', 'content.results.L7.naJustification'],
    ['update', 'content.flags.RF-04.comment'],
    ['create', 'content.overallComment'],
    ['closeNotEscalated', 'comment'],
    ['returnForRework', 'reason'],
    ['assignToOperations', 'instructions'],
    ['saveCoachingDraft', 'notes'],
    ['submitCoaching', 'correctiveAction'],
    ['returnCoaching', 'reason'],
    ['adminReopen', 'reason'],
    ['correctEncounter', 'reason'],
  ];
  /** The base body with every intermediate object of `path` present. */
  function bodyFor(action) {
    const body = REQUEST_BODIES[action]();
    if (action === 'update' || action === 'create') {
      body.content = { ...body.content, results: { L1: { rating: 2 }, L7: { rating: 'na' } }, flags: { 'RF-04': { evidenceTimestamp: '03:12' } }, overallComment: null };
      body.content.results.L1.comment = null;
      body.content.results.L7.naJustification = null;
      body.content.flags['RF-04'].comment = null;
    }
    return body;
  }

  // @spec EVAL-SAVE-004
  it.each(MULTILINE_PATHS)('%s accepts 4,000 characters at %s', (action, path) => {
    const { value } = expectValid(requestSchema(action), withValueAt(bodyFor(action), path, text(4000)));
    expect(getAt(value, path)).toHaveLength(4000);
  });

  // @spec EVAL-SAVE-004
  it.each(MULTILINE_PATHS)('%s rejects 4,001 characters at %s', (action, path) => {
    expectInvalidAt(requestSchema(action), withValueAt(bodyFor(action), path, text(4001)), path);
  });

  // @spec EVAL-SAVE-004
  it.each(MULTILINE_PATHS)('%s measures %s after normalization (4,003 sent, 4,000 stored)', (action, path) => {
    const sent = ` ${text(2000)}\r\n${text(1999)} `;
    expect(sent.length).toBe(4003);
    const { value } = expectValid(requestSchema(action), withValueAt(bodyFor(action), path, sent));
    expect(getAt(value, path)).toBe(`${text(2000)}\n${text(1999)}`);
  });

  // @spec EVAL-SAVE-005
  it('accepts a 40-character MRN and one that is 40 characters after trimming', () => {
    expectValid(requestSchema('update'), { baseVersion: BASE_VERSION, content: { mrn: 'T'.repeat(40) } });
    expectValid(requestSchema('update'), { baseVersion: BASE_VERSION, content: { mrn: `  ${'T'.repeat(40)}  ` } });
  });

  // @spec EVAL-SAVE-005
  it.each(['update', 'create'])('%s rejects a 41-character MRN on content.mrn', (action) => {
    const body = REQUEST_BODIES[action]();
    body.content = { ...body.content, mrn: `TEST-${'0'.repeat(36)}` };
    expect(body.content.mrn).toHaveLength(41);
    expectInvalidAt(requestSchema(action), body, 'content.mrn');
  });

  // @spec EVAL-SAVE-006
  it('accepts a 200-character source reference and rejects 201 on content.sourceReference', () => {
    expectValid(requestSchema('update'), { baseVersion: BASE_VERSION, content: { sourceReference: 'R'.repeat(200) } });
    expectInvalidAt(requestSchema('update'), { baseVersion: BASE_VERSION, content: { sourceReference: 'R'.repeat(201) } }, 'content.sourceReference');
    expectInvalidAt(requestSchema('create'), { programCode: 'HAVEN', content: { sourceReference: 'R'.repeat(201) } }, 'content.sourceReference');
  });

  // @spec EVAL-SAVE-007
  it.each([
    ['content.results.L1.evidenceTimestamp', { results: { L1: { evidenceTimestamp: null } } }],
    ['content.flags.RF-04.evidenceTimestamp', { flags: { 'RF-04': { evidenceTimestamp: null } } }],
  ])('accepts 20 characters and rejects 21 at %s', (path, content) => {
    const body = { baseVersion: BASE_VERSION, content };
    const { value } = expectValid(requestSchema('update'), withValueAt(body, path, '0'.repeat(20)));
    expect(getAt(value, path)).toBe('0'.repeat(20));
    expectInvalidAt(requestSchema('update'), withValueAt(body, path, '0'.repeat(21)), path);
  });
});

describe('evaluationRequestSchemas: content patch values', () => {
  // @spec EVAL-REC-019
  it.each([1, 2, 3, 4, 5, 'na', null])('update accepts rating %j', (rating) => {
    const { value } = expectValid(requestSchema('update'), { baseVersion: BASE_VERSION, content: { results: { L1: { rating } } } });
    expect(value.content.results.L1.rating).toBe(rating);
  });

  // @spec EVAL-REC-019
  it.each([0, 6, 2.5, 'NA', 'N/A', '3', true])('update rejects rating %j on content.results.L1.rating', (rating) => {
    expectInvalidAt(requestSchema('update'), { baseVersion: BASE_VERSION, content: { results: { L1: { rating } } } }, 'content.results.L1.rating');
  });

  // @spec EVAL-REC-020
  it('update accepts selecting a flag with its fields and deselecting another with null', () => {
    const body = { baseVersion: BASE_VERSION, content: { flags: { 'RF-04': { evidenceTimestamp: '03:12', comment: 'Follow-up never booked.' }, 'CF-01': null } } };
    const { value } = expectValid(requestSchema('update'), body);
    expect(value.content.flags['CF-01']).toBeNull();
    expect(value.content.flags['RF-04']).toEqual({ evidenceTimestamp: '03:12', comment: 'Follow-up never booked.' });
  });

  // @spec EVAL-COACH-001
  it.each(['acknowledged', 'disagreed', 'not_captured'])('saveCoachingDraft accepts careNavigatorResponse.kind %s', (kind) => {
    const body = withValueAt(REQUEST_BODIES.saveCoachingDraft(), 'careNavigatorResponse.kind', kind);
    const { value } = expectValid(requestSchema('saveCoachingDraft'), body);
    expect(value.careNavigatorResponse.kind).toBe(kind);
  });

  // @spec EVAL-COACH-001
  it.each(['agreed', 'Acknowledged', 'not captured'])('saveCoachingDraft rejects careNavigatorResponse.kind %j on that path', (kind) => {
    const body = withValueAt(REQUEST_BODIES.saveCoachingDraft(), 'careNavigatorResponse.kind', kind);
    expectInvalidAt(requestSchema('saveCoachingDraft'), body, 'careNavigatorResponse.kind');
  });

  // @spec EVAL-REC-033
  it('returnForRework takes { code, target } and rejects a client-sent labelSnapshot on its path', () => {
    const { value } = expectValid(requestSchema('returnForRework'), REQUEST_BODIES.returnForRework());
    expect(value.returnReasonCodes).toEqual([{ code: 'evidence_missing', target: 'L1' }]);
    const body = REQUEST_BODIES.returnForRework();
    body.returnReasonCodes[0].labelSnapshot = 'Evidence missing';
    expectInvalidAt(requestSchema('returnForRework'), body, 'returnReasonCodes.0.labelSnapshot');
  });
});

describe('evaluationRequestSchemas: activeSeconds', () => {
  // @spec EVAL-ACTIVE-002
  it.each(ACTIVE_SECONDS_ACTIONS.flatMap((action) => [[action, 0], [action, 28800]]))('%s accepts activeSeconds %d', (action, seconds) => {
    const { value } = expectValid(requestSchema(action), { ...REQUEST_BODIES[action](), activeSeconds: seconds });
    expect(value.activeSeconds).toBe(seconds);
  });

  // @spec EVAL-ACTIVE-002
  it.each(ACTIVE_SECONDS_ACTIONS)('%s accepts a body without activeSeconds', (action) => {
    const { value } = expectValid(requestSchema(action), REQUEST_BODIES[action]());
    expect(value.activeSeconds).toBeUndefined();
  });

  // @spec EVAL-ACTIVE-002
  it.each(ACTIVE_SECONDS_ACTIONS.flatMap((action) => [[action, -1], [action, 28801], [action, 1.5], [action, '60'], [action, null]]))(
    '%s rejects activeSeconds %j on activeSeconds',
    (action, seconds) => {
      expectInvalidAt(requestSchema(action), { ...REQUEST_BODIES[action](), activeSeconds: seconds }, 'activeSeconds');
    },
  );

  // @spec EVAL-ACTIVE-002
  it.each(NO_ACTIVE_SECONDS_ACTIONS)('%s accepts its body without activeSeconds and rejects activeSeconds 0 as an unknown path', (action) => {
    expectValid(requestSchema(action), REQUEST_BODIES[action]());
    const result = expectInvalidAt(requestSchema(action), { ...REQUEST_BODIES[action](), activeSeconds: 0 }, 'activeSeconds');
    expect(Object.keys(result.fields)).toEqual(['activeSeconds']);
  });
});

describe('evaluationRequestSchemas: computed read fields are rejected on their own paths', () => {
  const COMPUTED_READ_FIELDS = {
    allowedActions: [{ name: 'submit', requires: {} }],
    activeAttempt: { attemptId: SUBMISSION_ATTEMPT_ID, stageType: 'qas_submission' },
    breachRequirement: null,
    returnReasonOptions: [{ code: 'evidence_missing', label: 'Evidence missing' }],
    timeline: [],
    configDrift: null,
    reworkInProgress: false,
  };
  const cases = ['create', 'update', 'submit', 'returnForRework', 'saveCoachingDraft', 'correctEncounter']
    .flatMap((action) => Object.keys(COMPUTED_READ_FIELDS).map((field) => [action, field]));

  // @spec EVAL-API-011
  it.each(cases)('%s rejects %s', (action, field) => {
    const body = { ...REQUEST_BODIES[action](), [field]: COMPUTED_READ_FIELDS[field] };
    const result = expectInvalidAt(requestSchema(action), body, field);
    expect(Object.keys(result.fields)).toEqual([field]);
  });
});

describe('evaluationRequestSchemas: server-written values are rejected on their own paths', () => {
  const SERVER_WRITTEN = {
    versions: [],
    slaAttempts: [],
    activeTime: [{ attemptId: SUBMISSION_ATTEMPT_ID, activeSeconds: 60 }],
    closure: { kind: 'not_escalated', comment: 'Closed by the client.' },
    coachingResponse: { notes: 'Written by the client.' },
    reviewDecisions: [],
    reworkHistory: [],
    coachingHistory: [],
    administrativeReopenings: [],
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
  };
  const cases = ['create', 'update', 'closeNotEscalated', 'saveCoachingDraft', 'submitCoaching', 'acceptCoaching', 'adminReopen', 'bulkAcceptCoaching']
    .flatMap((action) => Object.keys(SERVER_WRITTEN).map((field) => [action, field]));

  // @spec EVAL-REC-044
  it.each(cases)('%s rejects %s', (action, field) => {
    const body = { ...REQUEST_BODIES[action](), [field]: SERVER_WRITTEN[field] };
    const result = expectInvalidAt(requestSchema(action), body, field);
    expect(Object.keys(result.fields)).toEqual([field]);
  });

  // @spec EVAL-REC-044
  it.each(['versions', 'activeTime', 'closure', 'coachingResponse', 'reworkHistory', 'slaAttempts'])(
    'update rejects content.%s inside the content patch on that path',
    (field) => {
      const body = { baseVersion: BASE_VERSION, content: { overallComment: 'Draft summary.', [field]: SERVER_WRITTEN[field] } };
      expectInvalidAt(requestSchema('update'), body, `content.${field}`);
    },
  );

  // @spec EVAL-REC-044
  it('submitPreview rejects a server-written array inside contentPatch on that path', () => {
    const body = { evaluationId: 'EV-1001', contentPatch: { overallComment: 'Draft summary.', versions: [] } };
    expectInvalidAt(requestSchema('submitPreview'), body, 'contentPatch.versions');
  });
});
