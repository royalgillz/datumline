// App-level tests for the evaluation page's record column,
// src/evaluation/RecordColumn.jsx, rendered by src/evaluation/EvaluationPage.jsx
// on `#/evaluations/{id}` in read mode (sub-slice 3d, area D8): the twelve
// record sections in order with their stable h2 region IDs, the Score and
// classification section with its band diagram and counting state, flags,
// rubric results with the low-rating tint and the rework tag, the overall
// comment, review decisions with the frozen return reason labels (decision
// G51), rework rounds, coaching, verification, closure, corrections and
// reopenings, duplicate acknowledgements, and the SLA attempts table by
// cycle with "Unassigned" plus the missing-owner reason and the documented
// breaches (decision G48).
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from the evaluation-page design (Record Column,
// Counting state, Return reason codes), the evaluation workflow design (The
// Evaluation Record: history collections, `validation`, the Counting Rule;
// GET /api/evaluations/:id), the SLA design (attempt shape, `attemptView`
// with `missingOwnerReason`, breach documentation statuses, attempt times in
// the attempt's `calendarSnapshot.timezone`), the master-data design
// (configuration snapshots) and decisions G11, G17, G48 and G51 in
// docs/research/slice3/decisions-3.md.
//
// DOM contract the tests rely on (contract choices where the designs leave
// the detail open):
//   - Every record section is a `section` region named by its `h2`; the
//     sections with a stable ID carry it on the region element.
//   - A section whose history is empty may be left out, except Score and
//     classification, Overall comment and SLA attempts.
//   - Each rubric result is one `tr` or `li` row; its rating pips are one
//     element with role "img" named "{n} of 5"; its weighted contribution bar
//     is a role "meter" whose aria-valuenow is the contribution in score
//     points (rating / 5 x weight); the danger tint is the token class
//     `bg-status-danger-bg` on the row.
//   - The band diagram is one element with role "img" in the summary whose
//     accessible name states the score and each snapshot threshold.
//   - Each rework round is an `li` of the Rework rounds section that is not
//     nested in another `li`; each SLA attempt is one `tbody tr` row.
//   - Each earlier coaching attempt is collapsed in a `details` element, or
//     behind a control with aria-expanded="false".
//   - Line breaks are kept by a `whitespace-pre-line`, `whitespace-pre-wrap`
//     or `whitespace-pre` class (or style) on the text's element or an
//     ancestor, or by `br` elements.
//   - Names of people come from the bootstrap user directory
//     (`bootstrap.data.users`); the Care Navigator response kinds read
//     Acknowledged, Disagreed and Not captured (evaluation-page design,
//     Coaching panel).
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import {
  CLASSIFICATION_LABELS,
  CLOSURE_KIND_LABELS,
  COACHING_ENDED_KIND_LABELS,
  CONTENT_FIELD_LABELS,
  COUNTING_BASIS_LABELS,
  MISSING_OWNER_REASON_LABELS,
  OUTCOME_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
  label,
} from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  QA_LEAD_ID,
  QAS_ID,
  SESSION_INFO,
  STORE_EPOCH,
  createFakeApi,
  reply,
  userId,
} from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID, CN_OTHER_ID, buildVersion, configSnapshot, result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { CALENDAR_SNAPSHOT, CATEGORY, attemptIdOf, buildOpenAttempt, ownershipEntryIdOf } from '../../helpers/server/sla-close-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';

const OPS_ID = userId(31);
const ADMIN_ID = userId(30);

const DIRECTORY_USERS = Object.freeze([
  {
    id: QA_LEAD_ID,
    name: 'Test QA Lead',
    role: 'qa_lead',
    status: 'active',
    programCodes: ['HAVEN'],
  },
  {
    id: QAS_ID,
    name: 'Test QAS',
    role: 'qas',
    status: 'active',
    programCodes: ['HAVEN'],
  },
  {
    id: ADMIN_ID,
    name: 'Test Administrator',
    role: 'administrator',
    status: 'active',
    programCodes: [],
  },
  {
    id: OPS_ID,
    name: 'Test Operations',
    role: 'ops_personnel',
    status: 'active',
    programCodes: ['HAVEN'],
  },
]);

const AUTH_ME_ADMIN = Object.freeze({
  data: {
    user: {
      id: ADMIN_ID,
      name: 'Test Administrator',
      email: 'admin@test.local',
      role: 'administrator',
      programCodes: [],
      capabilities: [...capabilitiesFor('administrator')],
    },
    session: { ...SESSION_INFO },
  },
});

// ---------------------------------------------------------------------------
// Texts

const OVERALL_COMMENT = 'Strong opening and verification.\nThe follow-up booking was missed.';
const RETURN_REASON = 'The L3 rating needs evidence.\nSee 04:35 in the recording.';
const OPS_INSTRUCTIONS = 'Coach on booking the follow-up before ending the call.\nConfirm the booking with the caller.';
const DECISION_COMMENT = 'Assigning for coaching on the missed follow-up.';
const COACH_RETURN_REASON = 'Add the date the corrective action starts.';
const CLOSURE_COMMENT = 'Coaching covers the missed booking.\nNo further action.';
const ENCOUNTER_REASON = 'The recording shows the call started at 09:45.';
const CN_REASON = 'The call was handled by Navigator One, not Navigator Two.';
const DUPLICATE_REASON = 'Same caller, a different call later that day.';
const BREACH_EXPLANATION = 'Queue backlog after the scheduler outage.';
const REOPEN_REASON = 'Reopened: the encounter type was wrong.\nCheck the recording again.';
const ROUND_ONE_REASON = 'Round one: the L2 comment does not match the rating.';
const LIVE_LABEL = 'Renamed live reason label';

const CURRENT_COACHING = Object.freeze({
  notes: 'Walked through the booking steps again.',
  correctiveAction: 'Book every follow-up before the call ends, starting Oct 9.',
  expectedImprovement: 'All needed follow-ups booked on the call.',
  supportingNotes: 'The navigator asked for a booking checklist.',
  responseComment: 'The scheduler was down that day.',
});
const EARLIER_NOTES = 'First coaching session on follow-up booking.';

// ---------------------------------------------------------------------------
// Records

/** The configuration snapshot frozen with the versions of EV-1034: bands 88 / 78 / 68, unlike the default 85 / 75 / 65. */
function shiftedSnapshot() {
  const snapshot = configSnapshot();
  snapshot.classificationBands = [
    { key: 'meets_standard', minScore: 88 },
    { key: 'medium', minScore: 78 },
    { key: 'high', minScore: 68 },
    { key: 'critical', minScore: 0 },
  ];
  return snapshot;
}

function plusHours(iso, hours) {
  return new Date(Date.parse(iso) + hours * 3_600_000).toISOString();
}

const DEFAULT_OWNER = Object.freeze({
  qas_submission: {
    ownerKind: 'user',
    ownerUserId: QAS_ID,
    ownerRole: 'qas',
    ownerNameSnapshot: 'Test QAS',
  },
  qas_rework: {
    ownerKind: 'user',
    ownerUserId: QAS_ID,
    ownerRole: 'qas',
    ownerNameSnapshot: 'Test QAS',
  },
  qa_lead_review: {
    ownerKind: 'role_pool',
    ownerUserId: null,
    ownerRole: 'qa_lead',
    ownerNameSnapshot: 'QA Lead pool',
  },
  ops_coaching: {
    ownerKind: 'user',
    ownerUserId: OPS_ID,
    ownerRole: 'ops_personnel',
    ownerNameSnapshot: 'Test Operations',
  },
  qa_lead_verification: {
    ownerKind: 'role_pool',
    ownerUserId: null,
    ownerRole: 'qa_lead',
    ownerNameSnapshot: 'QA Lead pool',
  },
});

function ownerEntry(n, owner, assignedAtIso, releasedAtIso = null, reason = null) {
  return {
    id: ownershipEntryIdOf(n),
    ...owner,
    assignedAtIso,
    releasedAtIso,
    reason,
    assignedByUserId: owner.ownerUserId ?? QAS_ID,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

const WITHDRAWAL_REASONS = new Set(['reopened_by_admin', 'draft_deleted']);

/**
 * An SLA attempt (SLA design, attempt shape) numbered `n`, open unless
 * `closedAtIso` is given; deadline 24 hours after the start.
 */
function slaAttempt(n, stageType, attemptNumber, startedAtIso, options = {}) {
  const {
    closedAtIso = null,
    closureReason = null,
    outcome = null,
    breach = null,
    breachDocumentationStatus = closedAtIso ? 'not_required' : null,
    owners,
    timezone,
    continuesAttemptId = null,
  } = options;
  const id = attemptIdOf(n);
  return buildOpenAttempt({
    id,
    stageType,
    attemptNumber,
    startedAtIso,
    deadlineIso: plusHours(startedAtIso, 24),
    dueSoonAtIso: plusHours(startedAtIso, 20),
    followUpAtIso: plusHours(startedAtIso, 48),
    calendarSnapshot: timezone ? { ...CALENDAR_SNAPSHOT, timezone } : CALENDAR_SNAPSHOT,
    ownershipHistory: owners ?? [ownerEntry(n * 10, DEFAULT_OWNER[stageType], startedAtIso, closedAtIso)],
    closedAtIso,
    closureKind: closedAtIso ? (WITHDRAWAL_REASONS.has(closureReason) ? 'withdrawn' : 'completed') : null,
    closureReason,
    closedByUserId: closedAtIso ? QA_LEAD_ID : null,
    outcome,
    breachedAtIso: outcome === 'noncompliant' ? plusHours(startedAtIso, 24) : null,
    breach,
    breachDocumentationStatus,
    continuesAttemptId,
    chainRootAttemptId: continuesAttemptId ?? id,
  });
}

/** The content of EV-1034: L1 5, L2 2, L3 4 under weights 40 / 30 / 30 (76.0), with CF-01 and RF-04. */
function coachedContent(overrides = {}) {
  return validContent({
    encounterLocal: '2026-10-02T09:45',
    encounterAtIso: '2026-10-02T13:45:00.000Z',
    results: {
      L1: result(5, {
        comment: 'Verified the caller with two identifiers.',
        evidenceTimestamp: '00:40',
      }),
      L2: result(2, {
        comment: 'Did not ask about the missed appointment.',
        evidenceTimestamp: '02:40',
      }),
      L3: result(4, {
        comment: 'Clear closing summary with next steps.',
        evidenceTimestamp: '04:35',
      }),
    },
    flags: {
      'CF-01': selectedFlag('CF-01', {
        evidenceTimestamp: '03:10',
        comment: 'Gave dosage advice outside the script.',
      }),
      'RF-04': selectedFlag('RF-04', {
        evidenceTimestamp: '02:45',
        comment: 'The follow-up was identified but not booked.',
      }),
    },
    overallComment: OVERALL_COMMENT,
    ...overrides,
  });
}

/**
 * EV-1034, closed with accepted coaching and read by the QA Lead with no
 * allowed action (read mode): every record section has content. Its history:
 * a deleted and restored draft, a QA Lead return with two return reason
 * codes, a resubmission, assignment to Operations, a returned and a
 * resubmitted coaching attempt, acceptance, an encounter correction (the
 * counted version 3) and a Care Navigator correction made during rework.
 */
function coachedRecord(overrides = {}) {
  const snapshot = shiftedSnapshot();
  const v1Content = coachedContent({
    results: {
      ...coachedContent().results,
      L3: result(2, { comment: 'No closing summary.' }),
    },
  });
  const versions = [
    buildVersion(1, {
      reasonKey: 'submitted',
      createdAtIso: '2026-10-02T15:12:00.000Z',
      content: v1Content,
      score: 64,
      scoreClassification: 'critical',
      effectiveSeverity: 'critical',
      configSnapshot: snapshot,
    }),
    buildVersion(2, {
      reasonKey: 'rework_resubmitted',
      createdAtIso: '2026-10-04T15:00:00.000Z',
      content: coachedContent(),
      score: 76,
      scoreClassification: 'high',
      effectiveSeverity: 'critical',
      configSnapshot: snapshot,
    }),
    buildVersion(3, {
      reasonKey: 'encounter_corrected',
      createdAtIso: '2026-10-12T15:00:00.000Z',
      createdByUserId: QA_LEAD_ID,
      createdByRole: 'qa_lead',
      content: coachedContent(),
      score: 76,
      scoreClassification: 'high',
      effectiveSeverity: 'critical',
      configSnapshot: snapshot,
    }),
  ];
  return {
    id: 'EV-1034',
    version: 21,
    createdAtIso: '2026-10-01T14:00:00.000Z',
    createdByUserId: QAS_ID,
    updatedAtIso: '2026-10-12T15:00:00.000Z',
    updatedByUserId: QA_LEAD_ID,
    deleted: null,
    programCode: 'HAVEN',
    programNameSnapshot: 'Haven',
    qasUserId: QAS_ID,
    qasNameSnapshot: 'Test QAS',
    assignedQasUserId: QAS_ID,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [OPS_ID],
    status: 'closed',
    currentVersionNumber: 3,
    submittedAtIso: '2026-10-02T15:12:00.000Z',
    closedAtIso: '2026-10-09T14:00:00.000Z',
    content: coachedContent(),
    score: 76,
    scoreClassification: 'high',
    effectiveSeverity: 'critical',
    configSnapshot: snapshot,
    encounterFirstEnteredAtIso: '2026-10-01T14:00:00.000Z',
    timeToSubmitBusinessHours: 6.5,
    timeToSubmitHistory: [],
    validation: {
      counted: true,
      validatedVersionNumber: 3,
      validatedAtIso: '2026-10-12T15:00:00.000Z',
      validatedByUserId: QA_LEAD_ID,
      basis: 'correction',
    },
    versions,
    reviewDecisions: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000101',
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: '2026-10-03T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: attemptIdOf(13),
        returnReasonCodes: [
          { code: 'RRC-01', labelSnapshot: 'Rating too high', target: 'L3' },
          { code: 'RRC-02', labelSnapshot: 'Evidence missing', target: null },
        ],
      },
      {
        id: 'HIS-01JA4M3Z8K0000000000000102',
        decision: 'assigned_to_operations',
        versionNumber: 2,
        decidedAtIso: '2026-10-05T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: DECISION_COMMENT,
        instructions: OPS_INSTRUCTIONS,
        assignedOpsUserId: OPS_ID,
        completedAttemptId: attemptIdOf(15),
        returnReasonCodes: [],
      },
    ],
    reworkHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000111',
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: RETURN_REASON,
        reworkTargets: ['L3'],
        returnedByUserId: QA_LEAD_ID,
        returnedAtIso: '2026-10-03T14:00:00.000Z',
        returnedVersionNumber: 1,
        qasReworkAttemptId: attemptIdOf(14),
      },
      {
        id: 'HIS-01JA4M3Z8K0000000000000112',
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-04T15:00:00.000Z',
        resubmittedByUserId: QAS_ID,
        resubmittedVersionNumber: 2,
        scoreBefore: 64,
        scoreAfter: 76,
        classificationBefore: 'critical',
        classificationAfter: 'high',
        effectiveSeverityBefore: 'critical',
        effectiveSeverityAfter: 'critical',
        changedPaths: [
          { path: 'content.results.L3.rating', from: 2, to: 4 },
          {
            path: 'content.overallComment',
            from: 'Strong opening and verification.',
            to: OVERALL_COMMENT,
          },
        ],
      },
    ],
    coachingResponse: {
      id: 'HIS-01JA4M3Z8K0000000000000122',
      attemptNumber: 2,
      status: 'submitted',
      notes: CURRENT_COACHING.notes,
      correctiveAction: CURRENT_COACHING.correctiveAction,
      expectedImprovement: CURRENT_COACHING.expectedImprovement,
      coachingDeliveredDate: '2026-10-08',
      supportingNotes: CURRENT_COACHING.supportingNotes,
      careNavigatorResponse: {
        kind: 'disagreed',
        comment: CURRENT_COACHING.responseComment,
      },
      savedAtIso: null,
      submittedAtIso: '2026-10-08T15:00:00.000Z',
      submittedByUserId: OPS_ID,
    },
    coachingHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000121',
        attemptNumber: 1,
        status: 'submitted',
        notes: EARLIER_NOTES,
        correctiveAction: 'Book follow-ups before ending calls.',
        expectedImprovement: 'Fewer missed bookings.',
        coachingDeliveredDate: '2026-10-06',
        supportingNotes: null,
        careNavigatorResponse: { kind: 'acknowledged', comment: null },
        savedAtIso: null,
        submittedAtIso: '2026-10-06T15:00:00.000Z',
        submittedByUserId: OPS_ID,
        endedKind: 'returned_to_operations',
        endedReason: COACH_RETURN_REASON,
        endedByUserId: QA_LEAD_ID,
        endedAtIso: '2026-10-07T14:00:00.000Z',
      },
    ],
    closure: {
      id: 'HIS-01JA4M3Z8K0000000000000131',
      kind: 'coaching_accepted',
      atIso: '2026-10-09T14:00:00.000Z',
      byUserId: QA_LEAD_ID,
      comment: CLOSURE_COMMENT,
    },
    administrativeReopenings: [],
    encounterCorrectionHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000141',
        priorLocal: '2026-10-02T09:30',
        correctedLocal: '2026-10-02T09:45',
        reason: ENCOUNTER_REASON,
        actorUserId: QA_LEAD_ID,
        actorRole: 'qa_lead',
        correctedAtIso: '2026-10-12T15:00:00.000Z',
        workflowContext: 'correction',
        relatedVersionNumber: 3,
        priorTimeToSubmitBusinessHours: 6.75,
        recalculatedTimeToSubmitBusinessHours: 6.5,
      },
    ],
    careNavigatorCorrectionHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000142',
        fromCareNavigatorId: CN_OTHER_ID,
        fromNameSnapshot: 'Test Navigator Two',
        toCareNavigatorId: CN_ID,
        toNameSnapshot: 'Test Navigator One',
        reason: CN_REASON,
        actorUserId: QAS_ID,
        actorRole: 'qas',
        workflowContext: 'qas_rework',
        atIso: '2026-10-04T15:00:00.000Z',
        relatedVersionNumber: 2,
      },
    ],
    duplicateAcknowledgements: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000151',
        matchedEvaluationIds: ['EV-1029'],
        reason: DUPLICATE_REASON,
        actorUserId: QAS_ID,
        atIso: '2026-10-02T15:12:00.000Z',
        versionNumber: 1,
      },
    ],
    slaAttempts: [
      // The deleted draft's attempt, overdue and documented, then its restore continuation.
      slaAttempt(11, 'qas_submission', 1, '2026-10-01T14:00:00.000Z', {
        closedAtIso: '2026-10-02T15:00:00.000Z',
        closureReason: 'draft_deleted',
        outcome: 'noncompliant',
        breach: {
          breachCategoryId: CATEGORY.workload.id,
          categoryLabelSnapshot: 'Workload',
          explanation: BREACH_EXPLANATION,
          otherReason: null,
          documentedByUserId: QAS_ID,
          documentedAtIso: '2026-10-02T15:00:00.000Z',
        },
        breachDocumentationStatus: 'documented',
      }),
      slaAttempt(12, 'qas_submission', 2, '2026-10-01T14:00:00.000Z', {
        closedAtIso: '2026-10-02T15:12:00.000Z',
        closureReason: 'submitted',
        outcome: 'noncompliant',
        breachDocumentationStatus: 'documented_on_predecessor',
        continuesAttemptId: attemptIdOf(11),
      }),
      // Pool owner, then reassigned to the QA Lead: two owner history entries.
      slaAttempt(13, 'qa_lead_review', 1, '2026-10-02T15:12:00.000Z', {
        closedAtIso: '2026-10-03T14:00:00.000Z',
        closureReason: 'returned_for_rework',
        outcome: 'compliant',
        owners: [
          ownerEntry(131, DEFAULT_OWNER.qa_lead_review, '2026-10-02T15:12:00.000Z', '2026-10-03T13:00:00.000Z'),
          ownerEntry(
            132,
            {
              ownerKind: 'user',
              ownerUserId: QA_LEAD_ID,
              ownerRole: 'qa_lead',
              ownerNameSnapshot: 'Test QA Lead',
            },
            '2026-10-03T13:00:00.000Z',
            '2026-10-03T14:00:00.000Z',
            'Taking this one.',
          ),
        ],
      }),
      slaAttempt(14, 'qas_rework', 1, '2026-10-03T14:00:00.000Z', {
        closedAtIso: '2026-10-04T15:00:00.000Z',
        closureReason: 'resubmitted',
        outcome: 'compliant',
      }),
      // Opened under a Chicago calendar snapshot.
      slaAttempt(15, 'qa_lead_review', 2, '2026-10-04T15:00:00.000Z', {
        closedAtIso: '2026-10-05T14:00:00.000Z',
        closureReason: 'assigned_to_operations',
        outcome: 'compliant',
        timezone: 'America/Chicago',
      }),
      slaAttempt(16, 'ops_coaching', 1, '2026-10-05T14:00:00.000Z', {
        closedAtIso: '2026-10-06T15:00:00.000Z',
        closureReason: 'coaching_submitted',
        outcome: 'compliant',
      }),
      slaAttempt(17, 'qa_lead_verification', 1, '2026-10-06T15:00:00.000Z', {
        closedAtIso: '2026-10-07T14:00:00.000Z',
        closureReason: 'coaching_returned',
        outcome: 'compliant',
      }),
      slaAttempt(18, 'ops_coaching', 2, '2026-10-07T14:00:00.000Z', {
        closedAtIso: '2026-10-08T15:00:00.000Z',
        closureReason: 'coaching_submitted',
        outcome: 'compliant',
      }),
      slaAttempt(19, 'qa_lead_verification', 2, '2026-10-08T15:00:00.000Z', {
        closedAtIso: '2026-10-09T14:00:00.000Z',
        closureReason: 'coaching_accepted',
        outcome: 'compliant',
      }),
    ],
    allowedActions: [],
    activeAttempt: null,
    breachRequirement: null,
    // A live return reason list a read-mode projection does not need; the record column must not read it.
    returnReasonOptions: [{ code: 'RRC-01', label: LIVE_LABEL }],
    timeline: [],
    ...overrides,
  };
}

/** A version-1 record shell for the short scenarios, default snapshot bands (85 / 75 / 65). */
function plainRecord(id, overrides = {}) {
  const content = validContent({
    results: {
      L1: result(5),
      L2: result(2),
      L3: result('na', {
        naJustification: 'Caller ended the call before the summary.',
      }),
    },
  });
  return {
    ...coachedRecord(),
    id,
    status: 'submitted',
    currentVersionNumber: 1,
    closedAtIso: null,
    content,
    score: 74.3,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    configSnapshot: configSnapshot(),
    versions: [
      buildVersion(1, {
        content,
        score: 74.3,
        scoreClassification: 'high',
        effectiveSeverity: 'high',
      }),
    ],
    validation: {
      counted: false,
      validatedVersionNumber: null,
      validatedAtIso: null,
      validatedByUserId: null,
      basis: null,
    },
    reviewDecisions: [],
    reworkHistory: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
    slaAttempts: [
      slaAttempt(31, 'qas_submission', 1, '2026-10-02T13:50:00.000Z', {
        closedAtIso: '2026-10-02T15:12:00.000Z',
        closureReason: 'submitted',
        outcome: 'compliant',
      }),
      slaAttempt(32, 'qa_lead_review', 1, '2026-10-02T15:12:00.000Z'),
    ],
    activeAttempt: null,
    returnReasonOptions: undefined,
    ...overrides,
  };
}

/** EV-1045: returned for rework by the QA Lead with rework target L2, the round still open. */
function returnedRecord() {
  return plainRecord('EV-1045', {
    status: 'returned',
    content: validContent({
      results: {
        L1: result(5),
        L2: result(1, { comment: 'Skipped the needs questions.' }),
        L3: result(4),
      },
    }),
    reviewDecisions: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000201',
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: '2026-10-03T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: attemptIdOf(32),
        returnReasonCodes: [{ code: 'RRC-03', labelSnapshot: 'Rating too low', target: 'L2' }],
      },
    ],
    reworkHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000211',
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: 'L2 deserves a second look.',
        reworkTargets: ['L2'],
        returnedByUserId: QA_LEAD_ID,
        returnedAtIso: '2026-10-03T14:00:00.000Z',
        returnedVersionNumber: 1,
        qasReworkAttemptId: attemptIdOf(33),
      },
    ],
    slaAttempts: [
      slaAttempt(31, 'qas_submission', 1, '2026-10-02T13:50:00.000Z', {
        closedAtIso: '2026-10-02T15:12:00.000Z',
        closureReason: 'submitted',
        outcome: 'compliant',
      }),
      slaAttempt(32, 'qa_lead_review', 1, '2026-10-02T15:12:00.000Z', {
        closedAtIso: '2026-10-03T14:00:00.000Z',
        closureReason: 'returned_for_rework',
        outcome: 'compliant',
      }),
      slaAttempt(33, 'qas_rework', 1, '2026-10-03T14:00:00.000Z'),
    ],
    reworkInProgress: true,
  });
}

/**
 * EV-1040: a QA Lead return (round 1, one return reason code on L2), a
 * resubmission, assignment to Operations, then an Administrator reopening to
 * QAS Rework (round 2) that withdrew the Operations assignee. The open QAS
 * Rework attempt's owner is inactive.
 */
function reopenedRecord() {
  const reopenedAt = '2026-10-06T15:00:00.000Z';
  const open = slaAttempt(46, 'qas_rework', 2, reopenedAt);
  return plainRecord('EV-1040', {
    status: 'returned',
    currentVersionNumber: 3,
    validation: {
      counted: false,
      validatedVersionNumber: 2,
      validatedAtIso: '2026-10-05T14:00:00.000Z',
      validatedByUserId: QA_LEAD_ID,
      basis: 'qa_lead_decision',
    },
    reviewDecisions: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000301',
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: '2026-10-03T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: attemptIdOf(42),
        returnReasonCodes: [
          {
            code: 'RRC-04',
            labelSnapshot: 'Comment does not match the rating',
            target: 'L2',
          },
        ],
      },
      {
        id: 'HIS-01JA4M3Z8K0000000000000302',
        decision: 'assigned_to_operations',
        versionNumber: 2,
        decidedAtIso: '2026-10-05T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: null,
        instructions: 'Coach on the needs questions.',
        assignedOpsUserId: OPS_ID,
        completedAttemptId: attemptIdOf(44),
        returnReasonCodes: [],
      },
    ],
    reworkHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000311',
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: ROUND_ONE_REASON,
        reworkTargets: ['L2'],
        returnedByUserId: QA_LEAD_ID,
        returnedAtIso: '2026-10-03T14:00:00.000Z',
        returnedVersionNumber: 1,
        qasReworkAttemptId: attemptIdOf(43),
      },
      {
        id: 'HIS-01JA4M3Z8K0000000000000312',
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-04T15:00:00.000Z',
        resubmittedByUserId: QAS_ID,
        resubmittedVersionNumber: 2,
        scoreBefore: 70,
        scoreAfter: 74.3,
        classificationBefore: 'high',
        classificationAfter: 'high',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'high',
        changedPaths: [
          {
            path: 'content.results.L2.comment',
            from: null,
            to: 'Asked about needs late in the call.',
          },
        ],
      },
      {
        id: 'HIS-01JA4M3Z8K0000000000000313',
        kind: 'returned',
        round: 2,
        source: 'administrator_reopening',
        returnReason: REOPEN_REASON,
        reworkTargets: [],
        returnedByUserId: ADMIN_ID,
        returnedAtIso: reopenedAt,
        returnedVersionNumber: 3,
        qasReworkAttemptId: open.id,
      },
    ],
    coachingHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000321',
        attemptNumber: 1,
        status: 'draft',
        notes: 'Started notes.',
        correctiveAction: null,
        expectedImprovement: null,
        coachingDeliveredDate: null,
        supportingNotes: null,
        careNavigatorResponse: null,
        savedAtIso: '2026-10-06T13:00:00.000Z',
        submittedAtIso: null,
        submittedByUserId: null,
        endedKind: 'administrative_reopening',
        endedReason: REOPEN_REASON,
        endedByUserId: ADMIN_ID,
        endedAtIso: reopenedAt,
      },
    ],
    administrativeReopenings: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000331',
        sequence: 1,
        reason: REOPEN_REASON,
        destination: 'qas_rework',
        actorUserId: ADMIN_ID,
        reopenedAtIso: reopenedAt,
        priorStatus: 'assigned_ops',
        priorClosure: null,
        withdrawnAttemptId: attemptIdOf(45),
        openedAttemptId: open.id,
        createdVersionNumber: 3,
        withdrawnOpsUserId: OPS_ID,
      },
    ],
    slaAttempts: [
      slaAttempt(41, 'qas_submission', 1, '2026-10-02T13:50:00.000Z', {
        closedAtIso: '2026-10-02T15:12:00.000Z',
        closureReason: 'submitted',
        outcome: 'compliant',
      }),
      slaAttempt(42, 'qa_lead_review', 1, '2026-10-02T15:12:00.000Z', {
        closedAtIso: '2026-10-03T14:00:00.000Z',
        closureReason: 'returned_for_rework',
        outcome: 'compliant',
      }),
      slaAttempt(43, 'qas_rework', 1, '2026-10-03T14:00:00.000Z', {
        closedAtIso: '2026-10-04T15:00:00.000Z',
        closureReason: 'resubmitted',
        outcome: 'compliant',
      }),
      slaAttempt(44, 'qa_lead_review', 2, '2026-10-04T15:00:00.000Z', {
        closedAtIso: '2026-10-05T14:00:00.000Z',
        closureReason: 'assigned_to_operations',
        outcome: 'compliant',
      }),
      slaAttempt(45, 'ops_coaching', 1, '2026-10-05T14:00:00.000Z', {
        closedAtIso: reopenedAt,
        closureReason: 'reopened_by_admin',
        outcome: 'not_applicable',
      }),
      open,
    ],
    activeAttempt: {
      attemptId: open.id,
      stageType: 'qas_rework',
      liveState: 'on_track',
      startedAtIso: open.startedAtIso,
      deadlineIso: open.deadlineIso,
      dueSoonAtIso: open.dueSoonAtIso,
      followUpAtIso: open.followUpAtIso,
      allowanceBusinessHours: open.allowanceBusinessHours,
      calendarSnapshot: open.calendarSnapshot,
      currentOwner: {
        ownershipEntryId: open.ownershipHistory[0].id,
        ownerKind: 'user',
        ownerUserId: QAS_ID,
        ownerRole: 'qas',
        ownerNameSnapshot: 'Test QAS',
      },
      missingOwnerReason: 'user_inactive',
    },
  });
}

/** A never-submitted draft: no version, no score, no attempt yet. */
function draftRecord(id, overrides = {}) {
  return plainRecord(id, {
    status: 'draft',
    currentVersionNumber: 0,
    submittedAtIso: null,
    content: validContent({
      results: { L1: result(4), L2: result(null), L3: result(null) },
    }),
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    configSnapshot: null,
    versions: [],
    encounterFirstEnteredAtIso: null,
    slaAttempts: [],
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// The scripted server

let live;

/** Sign in as `authMe`, render the App at `#/evaluations/{id}`, confirm the live stream and wait for the record column. */
async function openRecord(record, { authMe = AUTH_ME_QA_LEAD, users = DIRECTORY_USERS } = {}) {
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.users = users.map((u) => ({
    ...u,
    programCodes: [...u.programCodes],
  }));
  const fake = scriptSignedInFlow(createFakeApi(), {
    authMe,
    bootstrap: reply(200, bootstrap),
  });
  fake.on(
    'POST',
    MY_WORK_PATH,
    reply(200, {
      data: { items: [] },
      meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
    }),
  );
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, {
      data: {
        recipientUserId: authMe.data.user.id,
        unreadCount: 0,
        unreadActionCount: 0,
        latest: [],
      },
      meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
    }),
  );
  fake.on(
    'GET',
    `/api/evaluations/${record.id}`,
    reply(200, {
      data: record,
      meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
    }),
  );
  scriptLiveRoutes(fake);
  live = installLiveGlobals({
    sources: createFakeEventSources(),
    locks: undefined,
  });
  await renderApp({ fake, hash: `#/evaluations/${record.id}` });
  await screen.findByRole('heading', { level: 1, name: new RegExp(record.id) }, FIND);
  await waitFor(() => expect(document.getElementById('summary')).not.toBeNull(), FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return { fake };
}

// ---------------------------------------------------------------------------
// DOM helpers

function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`No element with ID ${id}`);
  return element;
}

function region(name) {
  return screen.getByRole('region', { name });
}

function text(element) {
  return (element.textContent ?? '').replace(/\s+/g, ' ');
}

/** The deepest element under `root` whose text holds every one of `texts`. */
function smallestContaining(root, ...texts) {
  const holds = (el) => texts.every((t) => (el.textContent ?? '').includes(t));
  if (!holds(root)) return null;
  let current = root;
  for (;;) {
    const child = [...current.children].find(holds);
    if (!child) return current;
    current = child;
  }
}

/** The `tr` or `li` row of a rubric in the Rubric results section. */
function rubricRow(code, name) {
  const cell = smallestContaining(region('Rubric results'), code, name);
  const row = cell?.closest('tr, li');
  if (!row) throw new Error(`No rubric row for ${code}`);
  return row;
}

/** The rounds of the Rework rounds section: its `li` elements not nested in another `li` of the section. */
function reworkRounds() {
  const section = byId('rework-reason');
  return [...section.querySelectorAll('li')].filter((li) => !li.parentElement.closest('li') || !section.contains(li.parentElement.closest('li')));
}

const STAGE_TEXTS = Object.keys(STAGE_LABELS).map((key) => label(STAGE_LABELS, key));

/** The attempt rows of the SLA attempts section: `tbody tr` rows naming a stage (a cycle heading row is not one). */
function attemptRows() {
  return [...byId('sla').querySelectorAll('tbody tr')].filter((row) => STAGE_TEXTS.some((stage) => (row.textContent ?? '').includes(stage)));
}

/** The row right after an attempt row that holds its breach documentation, or null (UI-PAGE-RECORD-038). */
function breachRowOf(row) {
  const next = row.nextElementSibling;
  return next?.querySelector('[data-slot="attempt-breach"]') ? next : null;
}

/** An attempt's text: its row, then its breach row. */
function attemptText(row) {
  const breach = breachRowOf(row);
  return breach ? `${text(row)} ${text(breach)}` : text(row);
}

const PRE_CLASS = /\bwhitespace-pre(-line|-wrap)?\b/;

/** Whether `container` renders `value` with its line breaks (a pre-line class or style, or `br` elements). */
function keepsLineBreaks(container, value) {
  const brText = (el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    return copy.textContent;
  };
  return [...container.querySelectorAll('*')].some((el) => {
    if (el.textContent === value) {
      for (let node = el; node && node !== container.parentElement; node = node.parentElement) {
        if (PRE_CLASS.test(node.getAttribute('class') ?? '') || /white-space:\s*pre/.test(node.getAttribute('style') ?? '')) return true;
      }
      return false;
    }
    return el.querySelector('br') !== null && brText(el) === value;
  });
}

/** Text nodes under `root` whose whole trimmed text is one of `keys`. */
function rawKeyTexts(root, keys) {
  const found = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent.trim();
    if (keys.has(value)) found.push(value);
  }
  return found;
}

/** The record column: the common ancestor of the summary and the SLA attempts sections. */
function recordColumn() {
  let node = byId('summary');
  const sla = byId('sla');
  while (node && !node.contains(sla)) node = node.parentElement;
  return node;
}

const ON_DATE = (month, day) => new RegExp(`${month} ${day}(, 2026)?`);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('record sections', () => {
  const SECTIONS = [
    ['Score and classification', 'summary'],
    ['Flags', 'flags'],
    ['Rubric results', 'rubric-results'],
    ['Overall comment', 'overall-comment'],
    ['Review decisions', 'decision'],
    ['Rework rounds', 'rework-reason'],
    ['Coaching', 'coaching'],
    ['Verification', 'verification'],
    ['Closure', 'closure'],
    ['Corrections and reopenings', 'reopening'],
    ['Duplicate acknowledgements', 'duplicates'],
    ['SLA attempts', 'sla'],
  ];

  // @spec UI-PAGE-RECORD-026
  it('renders each record section as a region named by its h2, with the stable element IDs', async () => {
    await openRecord(coachedRecord());
    for (const [name, id] of SECTIONS) {
      const section = region(name);
      const heading = within(section).getAllByRole('heading', { name })[0];
      expect(heading.tagName, name).toBe('H2');
      expect(section.id, name).toBe(id);
      expect(heading.id, name).toBe(`${id}-heading`);
      expect(section.getAttribute('aria-labelledby'), name).toBe(heading.id);
    }
  });

  // @spec UI-PAGE-RECORD-028
  it('renders the sections in the order of the design', async () => {
    await openRecord(coachedRecord());
    const regions = SECTIONS.map(([name]) => region(name));
    for (let i = 1; i < regions.length; i += 1) {
      const order = regions[i - 1].compareDocumentPosition(regions[i]);
      expect(order & Node.DOCUMENT_POSITION_FOLLOWING, `${SECTIONS[i - 1][0]} before ${SECTIONS[i][0]}`).toBeTruthy();
    }
  });
});

describe('Score and classification', () => {
  // @spec UI-PAGE-RECORD-001
  it('shows the score, the classification and the effective severity with its explanation', async () => {
    await openRecord(coachedRecord());
    const summary = byId('summary');
    expect(text(summary)).toContain('76.0%');
    expect(within(summary).getAllByText(label(CLASSIFICATION_LABELS, 'high')).length).toBeGreaterThan(0);
    expect(text(summary)).toMatch(/Critical because CF-01 is a Critical Failure/);
  });

  // @spec UI-PAGE-RECORD-002, MDATA-SNAP-007
  it('draws a band diagram of the snapshot thresholds with a marker at the score', async () => {
    await openRecord(coachedRecord());
    const diagrams = within(byId('summary'))
      .getAllByRole('img')
      .filter((img) => accessibleName(img).includes('76.0%'));
    expect(diagrams).toHaveLength(1);
    const name = accessibleName(diagrams[0]);
    // The snapshot's thresholds (88 / 78 / 68), not the default configuration's (85 / 75 / 65).
    for (const threshold of ['88', '78', '68']) expect(name).toContain(threshold);
    for (const threshold of ['85', '75', '65']) expect(name).not.toContain(threshold);
  });

  // @spec UI-PAGE-RECORD-003
  it('states that the classification used the thresholds in force at submission', async () => {
    await openRecord(coachedRecord());
    expect(text(byId('summary'))).toContain('Classified with thresholds in force at submission');
  });

  // @spec MDATA-SNAP-020
  it('shows the stored classification, never one derived from other thresholds', async () => {
    // 76.0 is Medium under the default bands and High under the frozen snapshot; the record stores High.
    await openRecord(coachedRecord());
    const summary = byId('summary');
    const outsideDiagram = (el) => !el.closest('[role="img"]');
    expect(within(summary).getAllByText(label(CLASSIFICATION_LABELS, 'high')).filter(outsideDiagram).length).toBeGreaterThan(0);
    expect(within(summary).queryAllByText(label(CLASSIFICATION_LABELS, 'medium')).filter(outsideDiagram)).toEqual([]);
  });
});

/** The accessible name of an element: aria-label, the text of aria-labelledby, or its title. */
function accessibleName(element) {
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy)
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
  return element.getAttribute('aria-label') ?? element.querySelector('title')?.textContent ?? '';
}

describe('counting state', () => {
  // @spec UI-PAGE-COUNT-001, UI-PAGE-COUNT-002
  it('shows one counted line under the score with the validated version, the validator, the date and the basis', async () => {
    await openRecord(coachedRecord());
    const line = smallestContaining(byId('summary'), 'Counts in quality reporting and recurrence', 'validated by');
    expect(line).not.toBeNull();
    expect(text(line)).toMatch(/Counts in quality reporting and recurrence: version 3, validated by Test QA Lead on Oct 12(, 2026)? \(correction\)/);
    const score = smallestContaining(byId('summary'), '76.0%');
    expect(score.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-PAGE-COUNT-003
  it.each([
    ['qa_lead_decision', 'QA Lead decision'],
    ['correction', 'correction'],
    ['admin_reopen', 'administrator reopening'],
  ])('renders the %s basis through COUNTING_BASIS_LABELS as "%s"', async (basis, expected) => {
    expect(label(COUNTING_BASIS_LABELS, basis)).toBe(expected);
    await openRecord(coachedRecord({ validation: { ...coachedRecord().validation, basis } }));
    expect(text(byId('summary'))).toContain(`(${expected})`);
  });

  // @spec UI-PAGE-COUNT-004
  it('says a never-validated submitted evaluation is not counted yet', async () => {
    await openRecord(plainRecord('EV-1042'));
    expect(text(byId('summary'))).toContain('Not counted yet: awaiting QA Lead validation');
  });

  // @spec UI-PAGE-COUNT-005
  it('says a resubmission after the return of a validated version is not counted, naming the version counted before', async () => {
    await openRecord(
      plainRecord('EV-1041', {
        currentVersionNumber: 3,
        validation: {
          counted: false,
          validatedVersionNumber: 1,
          validatedAtIso: '2026-10-03T14:00:00.000Z',
          validatedByUserId: QA_LEAD_ID,
          basis: 'qa_lead_decision',
        },
      }),
    );
    expect(text(byId('summary'))).toContain('Not counted: resubmitted after rework, awaiting QA Lead validation. Version 1 counted before the return.');
  });

  // @spec UI-PAGE-COUNT-006
  it('says a returned evaluation is not counted while returned', async () => {
    await openRecord(returnedRecord());
    expect(text(byId('summary'))).toContain('Not counted while returned for rework');
  });

  // @spec UI-PAGE-COUNT-007
  it.each([
    ['a draft', () => draftRecord('EV-1043'), AUTH_ME_QA_LEAD],
    [
      'a deleted draft',
      () =>
        draftRecord('EV-1044', {
          deleted: {
            atIso: '2026-10-03T12:00:00.000Z',
            byUserId: QAS_ID,
            reason: 'Created by mistake.',
          },
        }),
      AUTH_ME_ADMIN,
    ],
  ])('says %s is not counted', async (_name, build, authMe) => {
    await openRecord(build(), { authMe });
    expect(text(byId('summary'))).toContain('Not counted (draft)');
  });
});

describe('Flags and Rubric results', () => {
  // @spec UI-PAGE-RECORD-004, MDATA-SNAP-007
  it('shows each flag with its kind, severity, linked rubric, evidence timestamp and comment', async () => {
    await openRecord(coachedRecord());
    const flags = region('Flags');
    const cf = smallestContaining(flags, 'CF-01', 'Gave dosage advice outside the script.');
    expect(text(cf)).toContain('Critical Failure');
    expect(text(cf)).toContain('Critical');
    expect(text(cf)).toContain('03:10');
    const rf = smallestContaining(flags, 'RF-04', 'The follow-up was identified but not booked.');
    expect(text(rf)).toContain('Red Flag');
    expect(text(rf)).toContain('High');
    expect(text(rf)).toContain('L2');
    expect(text(rf)).toContain('02:45');
    expect(text(rf)).not.toContain('CF-01');
  });

  // The rating reads as visible text "{n} of 5" beside decorative pips, and no contribution bar is drawn (G292).
  // @spec UI-PAGE-RECORD-005, MDATA-SNAP-007
  it('shows one row per snapshot rubric with code, name, weight, pips with "{n} of 5", evidence chip and comment, and no contribution bar', async () => {
    const { fake } = await openRecord(coachedRecord());
    const rows = [
      ['L1', 'Greeting and verification', '40', 5, '00:40', 'Verified the caller with two identifiers.'],
      ['L2', 'Needs assessment', '30', 2, '02:40', 'Did not ask about the missed appointment.'],
      ['L3', 'Closing summary', '30', 4, '04:35', 'Clear closing summary with next steps.'],
    ];
    for (const [code, name, weight, rating, evidence, comment] of rows) {
      const row = rubricRow(code, name);
      expect(text(row), code).toMatch(new RegExp(`\\b${weight}\\b`));
      expect(within(row).getByText(`${rating} of 5`, { exact: true }), code).toBeVisible();
      expect(within(row).queryByRole('meter'), `${code}: no contribution bar`).toBeNull();
      expect(text(row)).toContain(evidence);
      expect(text(row)).toContain(comment);
    }
    // Names and weights come from the version's snapshot: no master-data read.
    expect(fake.requests.filter((r) => /^\/api\/(programs|master-data|rubrics|flags|config)/.test(r.path))).toEqual([]);
  });

  // The weight reads as the scoring form shows it (UI-SCORE RubricRow "Weight {n}%").
  // @spec UI-PAGE-RECORD-037
  it('shows each rubric weight as "Weight {n}%"', async () => {
    await openRecord(coachedRecord());
    for (const [code, name, weight] of [
      ['L1', 'Greeting and verification', 40],
      ['L2', 'Needs assessment', 30],
      ['L3', 'Closing summary', 30],
    ]) {
      expect(text(rubricRow(code, name)), code).toContain(`Weight ${weight}%`);
    }
  });

  // @spec UI-PAGE-RECORD-005
  it('shows "N/A" with the N/A justification for a rubric rated N/A, with no pips', async () => {
    await openRecord(plainRecord('EV-1042'));
    const row = rubricRow('L3', 'Closing summary');
    expect(text(row)).toContain('N/A');
    expect(text(row)).toContain('Caller ended the call before the summary.');
    expect(within(row).queryByRole('img', { name: /of 5/ })).toBeNull();
  });

  // @spec UI-PAGE-RECORD-006
  it('tints the rows rated 1 or 2 with the danger tint, and no other row', async () => {
    await openRecord(coachedRecord());
    expect(rubricRow('L2', 'Needs assessment').className).toContain('bg-status-danger-bg');
    expect(rubricRow('L1', 'Greeting and verification').className).not.toContain('bg-status-danger-bg');
    expect(rubricRow('L3', 'Closing summary').className).not.toContain('bg-status-danger-bg');
  });

  // @spec UI-PAGE-RECORD-006, UI-PAGE-RECORD-007
  it('tags each rework target "Flagged for rework" and tints a rating of 1', async () => {
    await openRecord(returnedRecord());
    const target = rubricRow('L2', 'Needs assessment');
    expect(text(target)).toContain('Flagged for rework');
    expect(target.className).toContain('bg-status-danger-bg');
    expect(text(rubricRow('L1', 'Greeting and verification'))).not.toContain('Flagged for rework');
    expect(text(rubricRow('L3', 'Closing summary'))).not.toContain('Flagged for rework');
  });
});

describe('Overall comment', () => {
  // @spec UI-PAGE-RECORD-008
  it('shows the overall comment with its line breaks kept', async () => {
    await openRecord(coachedRecord());
    expect(keepsLineBreaks(region('Overall comment'), OVERALL_COMMENT)).toBe(true);
  });

  // @spec UI-PAGE-RECORD-009
  it('shows "No overall comment" when there is none', async () => {
    await openRecord(plainRecord('EV-1042'));
    expect(text(region('Overall comment'))).toContain('No overall comment');
  });
});

describe('Review decisions', () => {
  // @spec UI-PAGE-RECORD-010
  it('shows each decision with actor, time, comment, Operations instructions, assignee and the version decided on', async () => {
    await openRecord(coachedRecord());
    const decisions = byId('decision');
    const assign = smallestContaining(decisions, DECISION_COMMENT, 'Test Operations');
    expect(assign).not.toBeNull();
    expect(text(assign)).toContain('Test QA Lead');
    expect(text(assign)).toMatch(ON_DATE('Oct', 5));
    expect(text(assign)).toMatch(/Version 2\b/);
    expect(keepsLineBreaks(decisions, OPS_INSTRUCTIONS)).toBe(true);
    const returned = smallestContaining(decisions, 'Rating too high', 'Evidence missing');
    expect(text(returned)).toMatch(/Version 1\b/);
  });

  // @spec UI-PAGE-RECORD-031
  it('lists each return reason code as its frozen label beside its target, "Whole evaluation" for none, never the live label', async () => {
    await openRecord(coachedRecord());
    const decisions = byId('decision');
    const onTarget = smallestContaining(decisions, 'Rating too high', 'L3');
    expect(text(onTarget)).not.toContain('Evidence missing');
    const whole = smallestContaining(decisions, 'Evidence missing', 'Whole evaluation');
    expect(whole).not.toBeNull();
    expect(text(whole)).not.toContain('Rating too high');
    expect(text(recordColumn())).not.toContain(LIVE_LABEL);
  });

  // @spec IAM-DIR-006, IAM-DIR-005
  it('marks the deciding user "(inactive)" on the "by {name}" lines once the directory lists them as inactive', async () => {
    const users = DIRECTORY_USERS.map((u) => (u.id === QA_LEAD_ID ? { ...u, status: 'inactive' } : u));
    await openRecord(coachedRecord(), { authMe: AUTH_ME_ADMIN, users });
    const decisions = byId('decision');
    expect(text(decisions)).toContain('by Test QA Lead (inactive),');
    expect(text(decisions)).not.toMatch(/by Test QA Lead,/);
    expect(text(recordColumn())).toContain('Assigned to Test Operations');
    expect(text(recordColumn())).not.toContain('Test Operations (inactive)');
  });
});

describe('Rework rounds', () => {
  // @spec UI-PAGE-RECORD-011
  it('shows the return reason, targets, who returned it and when, and the resubmission time', async () => {
    await openRecord(coachedRecord());
    const [round] = reworkRounds();
    expect(keepsLineBreaks(round, RETURN_REASON)).toBe(true);
    expect(text(round)).toContain('L3');
    expect(text(round)).toContain('Test QA Lead');
    expect(text(round)).toMatch(ON_DATE('Oct', 3));
    expect(text(round)).toMatch(ON_DATE('Oct', 4));
  });

  // @spec UI-PAGE-RECORD-012
  it('shows the score, classification and severity before and after the round', async () => {
    await openRecord(coachedRecord());
    const [round] = reworkRounds();
    expect(text(round)).toContain('64.0%');
    expect(text(round)).toContain('76.0%');
    expect(text(round)).toContain(label(CLASSIFICATION_LABELS, 'critical'));
    expect(text(round)).toContain(label(CLASSIFICATION_LABELS, 'high'));
  });

  // @spec UI-PAGE-RECORD-012
  it('shows the severity before and after apart from the classification pair', async () => {
    const record = coachedRecord();
    const resubmitted = record.reworkHistory.find((entry) => entry.kind === 'resubmitted');
    Object.assign(resubmitted, {
      classificationBefore: 'medium',
      classificationAfter: 'high',
      effectiveSeverityBefore: 'critical',
      effectiveSeverityAfter: 'high',
    });
    await openRecord(record);
    const [round] = reworkRounds();
    const L = (key) => label(CLASSIFICATION_LABELS, key);
    expect(text(round)).toContain(`classification ${L('medium')} to ${L('high')}`);
    expect(text(round)).toContain(`severity ${L('critical')} to ${L('high')}`);
  });

  // @spec UI-PAGE-RECORD-013
  it('lists the changed fields of changedPaths by field name, not by path', async () => {
    await openRecord(coachedRecord());
    const [round] = reworkRounds();
    expect(text(round)).toContain('L3');
    expect(text(round)).toContain('Overall comment');
    expect(text(round)).not.toContain('content.');
  });

  // @spec UI-PAGE-RECORD-032
  it('shows the frozen return reason labels of the opening decision for a QA Lead round, and none for an Administrator reopening round', async () => {
    await openRecord(reopenedRecord());
    const rounds = reworkRounds();
    const qaLead = rounds.find((li) => (li.textContent ?? '').includes(ROUND_ONE_REASON));
    const reopening = rounds.find((li) => (li.textContent ?? '').includes('Reopened: the encounter type was wrong.'));
    expect(qaLead).toBeTruthy();
    expect(reopening).toBeTruthy();
    expect(qaLead).not.toBe(reopening);
    const code = smallestContaining(qaLead, 'Comment does not match the rating', 'L2');
    expect(code).not.toBeNull();
    expect(text(reopening)).not.toContain('Comment does not match the rating');
    expect(keepsLineBreaks(reopening, REOPEN_REASON)).toBe(true);
  });
});

describe('Coaching and Verification', () => {
  // @spec UI-PAGE-RECORD-015
  it('shows the current response as "Attempt {n}" with every field and the Care Navigator response', async () => {
    await openRecord(coachedRecord());
    const coaching = byId('coaching');
    expect(text(coaching)).toMatch(/Attempt 2\b/);
    for (const value of Object.values(CURRENT_COACHING)) expect(text(coaching)).toContain(value);
    expect(text(coaching)).toMatch(ON_DATE('Oct', 8));
    expect(text(coaching)).toContain('Disagreed');
  });

  // @spec UI-PAGE-RECORD-015, UI-PAGE-RECORD-016
  it('after a return shows only the earlier attempt while the new draft response is neither saved nor submitted (no "Attempt 2 (draft)")', async () => {
    const record = coachedRecord();
    const unsaved = {
      ...record.coachingResponse,
      status: 'draft',
      // EVAL copies the returned attempt's fields into the new draft (returnCoaching).
      notes: EARLIER_NOTES,
      savedAtIso: null,
      submittedAtIso: null,
      submittedByUserId: null,
    };
    await openRecord(
      coachedRecord({
        status: 'assigned_ops',
        closure: null,
        coachingResponse: unsaved,
      }),
    );
    const coaching = byId('coaching');
    expect(text(coaching)).toMatch(/Attempt 1\b/);
    expect(text(coaching)).toContain(COACH_RETURN_REASON);
    expect(text(coaching)).not.toMatch(/Attempt 2\b/);
    expect(within(coaching).queryAllByRole('heading', { level: 3 }), 'no current-attempt heading').toEqual([]);
  });

  // @spec UI-PAGE-RECORD-015
  it('shows a saved draft of the current attempt as "Attempt {n} (draft)"', async () => {
    const record = coachedRecord();
    const saved = {
      ...record.coachingResponse,
      status: 'draft',
      savedAtIso: '2026-10-08T14:00:00.000Z',
      submittedAtIso: null,
      submittedByUserId: null,
    };
    await openRecord(
      coachedRecord({
        status: 'assigned_ops',
        closure: null,
        coachingResponse: saved,
      }),
    );
    const coaching = byId('coaching');
    expect(
      within(coaching).getByRole('heading', {
        level: 3,
        name: 'Attempt 2 (draft)',
      }),
    ).toBeTruthy();
    expect(text(coaching)).toContain(CURRENT_COACHING.notes);
  });

  // @spec UI-PAGE-RECORD-016
  it('shows each earlier attempt collapsed, with its return reason', async () => {
    const user = userEvent.setup();
    await openRecord(coachedRecord());
    const coaching = byId('coaching');
    expect(text(coaching)).toMatch(/Attempt 1\b/);
    expect(text(coaching)).toContain(COACH_RETURN_REASON);
    const details = [...coaching.querySelectorAll('details')].find((d) => (d.textContent ?? '').includes(EARLIER_NOTES));
    if (details) {
      expect(details.open).toBe(false);
      expect(within(details).getByText(EARLIER_NOTES, { exact: false })).not.toBeVisible();
      await user.click(details.querySelector('summary'));
      expect(details.open).toBe(true);
    } else {
      const toggle = within(coaching).getByRole('button', {
        name: /Attempt 1/,
        expanded: false,
      });
      const collapsed = within(coaching).queryByText(EARLIER_NOTES, {
        exact: false,
      });
      if (collapsed) expect(collapsed).not.toBeVisible();
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(within(coaching).getByText(EARLIER_NOTES, { exact: false })).toBeVisible();
    }
  });

  // @spec UI-PAGE-RECORD-016
  it('shows an earlier attempt withdrawn by an administrator reopening collapsed, with its withdrawal reason', async () => {
    await openRecord(reopenedRecord());
    const coaching = byId('coaching');
    const details = [...coaching.querySelectorAll('details')].find((d) => text(d.querySelector('summary')).includes('Attempt 1'));
    expect(details, 'the Attempt 1 details').toBeTruthy();
    expect(details.open).toBe(false);
    expect(text(details.querySelector('summary'))).toBe(`Attempt 1: ${label(COACHING_ENDED_KIND_LABELS, 'administrative_reopening')}`);
    expect(keepsLineBreaks(details, REOPEN_REASON)).toBe(true);
  });

  // @spec UI-PAGE-RECORD-017
  it('shows the Coaching section to the QAS who authored the evaluation when the projection includes coaching', async () => {
    await openRecord(coachedRecord(), { authMe: AUTH_ME_QAS });
    const coaching = byId('coaching');
    expect(within(coaching).getAllByRole('heading', { level: 2, name: 'Coaching' }).length).toBe(1);
    expect(text(coaching)).toContain(CURRENT_COACHING.notes);
  });

  // @spec UI-PAGE-RECORD-030
  it('shows each verification decision: returned to Operations with its reason, and accepted with its comment, each with actor and time', async () => {
    await openRecord(coachedRecord());
    const verification = byId('verification');
    const returnedEntry = smallestContaining(verification, COACH_RETURN_REASON, 'Test QA Lead');
    expect(returnedEntry).not.toBeNull();
    expect(text(returnedEntry)).toMatch(/returned to Operations/i);
    expect(text(returnedEntry)).toMatch(ON_DATE('Oct', 7));
    expect(text(returnedEntry)).not.toContain('Coaching covers the missed booking.');
    expect(text(verification)).toMatch(/accepted/i);
    expect(keepsLineBreaks(verification, CLOSURE_COMMENT)).toBe(true);
    expect(text(verification)).toMatch(ON_DATE('Oct', 9));
  });
});

describe('Closure, corrections and duplicates', () => {
  // The closing verification decision is shown under Verification with its comment, so the Closure section names
  // that decision instead of repeating the comment (UI-PAGE-RECORD-046).
  // @spec UI-PAGE-RECORD-018, UI-PAGE-RECORD-046
  it('shows the closure kind, actor and time, and names the closing decision shown above instead of repeating its comment', async () => {
    await openRecord(coachedRecord());
    const closure = region('Closure');
    expect(text(closure)).toContain(label(CLOSURE_KIND_LABELS, 'coaching_accepted'));
    expect(text(closure)).toContain('Test QA Lead');
    expect(text(closure)).toMatch(ON_DATE('Oct', 9));
    expect(text(closure)).toContain(`See the ${label(CLOSURE_KIND_LABELS, 'coaching_accepted', { short: true })} decision under Verification.`);
    expect(text(closure)).not.toContain('Coaching covers the missed booking.');
    expect(keepsLineBreaks(byId('verification'), CLOSURE_COMMENT)).toBe(true);
  });

  // @spec UI-PAGE-RECORD-019, UI-PAGE-RECORD-020
  it('shows each encounter and Care Navigator correction with its reason, the recalculated time-to-submit and "SLA deadlines unchanged"', async () => {
    await openRecord(coachedRecord());
    const corrections = byId('reopening');
    const encounterEntry = smallestContaining(corrections, ENCOUNTER_REASON, 'SLA deadlines unchanged');
    expect(encounterEntry).not.toBeNull();
    expect(text(encounterEntry)).toContain('6h 30m');
    expect(text(encounterEntry)).not.toContain(CN_REASON);
    const careNavigatorEntry = smallestContaining(corrections, CN_REASON, 'Test Navigator Two', 'Test Navigator One');
    expect(careNavigatorEntry).not.toBeNull();
    expect(text(careNavigatorEntry)).not.toContain(ENCOUNTER_REASON);
  });

  // @spec UI-PAGE-RECORD-021
  it('shows each administrator reopening with its reason, destination and withdrawn assignee', async () => {
    await openRecord(reopenedRecord());
    const reopening = byId('reopening');
    expect(keepsLineBreaks(reopening, REOPEN_REASON)).toBe(true);
    const entry = smallestContaining(reopening, 'Reopened: the encounter type was wrong.', 'Test Operations');
    expect(entry).not.toBeNull();
    expect(text(entry)).toContain(label(STAGE_LABELS, 'qas_rework'));
    expect(text(entry)).toContain('Test Administrator');
  });

  // @spec UI-PAGE-RECORD-022
  it('shows the matched evaluation IDs as links with the reason, actor and time', async () => {
    await openRecord(coachedRecord());
    const duplicates = region('Duplicate acknowledgements');
    expect(within(duplicates).getByRole('link', { name: 'EV-1029' })).toHaveAttribute('href', '#/evaluations/EV-1029');
    expect(text(duplicates)).toContain(DUPLICATE_REASON);
    expect(text(duplicates)).toContain('Test QAS');
    expect(text(duplicates)).toMatch(ON_DATE('Oct', 2));
  });
});

describe('SLA attempts', () => {
  // IAM-DIR-005, 006 on the owner history (design-system Decisions row "User names by ID").
  // @spec IAM-DIR-005, IAM-DIR-006
  it('names each owner in the owner history through the directory, marking an inactive owner "(inactive)"', async () => {
    const users = DIRECTORY_USERS.map((u) => (u.id === QA_LEAD_ID ? { ...u, status: 'inactive' } : u));
    await openRecord(coachedRecord(), { authMe: AUTH_ME_ADMIN, users });
    const reassigned = attemptRows().find((r) => text(r).includes('QA Lead pool') && text(r).includes('Test QA Lead'));
    expect(reassigned, 'the reassigned review attempt').toBeTruthy();
    expect(text(reassigned)).toContain('Test QA Lead (inactive)');
  });

  // @spec UI-PAGE-RECORD-023, SLA-UI-016, EVAL-ACTIONS-014
  it('shows one row per attempt with stage label, number, owner history, opened, deadline, completion and outcome, in the attempt timezone', async () => {
    await openRecord(coachedRecord());
    const rows = attemptRows();
    expect(rows).toHaveLength(9);
    // The second QA Lead review was opened under a Chicago snapshot: Oct 4 10:00 AM CDT, due Oct 5 10:00 AM CDT, done Oct 5 9:00 AM CDT.
    const chicago = rows.filter((row) => text(row).includes('CDT'));
    expect(chicago).toHaveLength(1);
    const row = text(chicago[0]);
    expect(row).toContain(label(STAGE_LABELS, 'qa_lead_review'));
    expect(row).toMatch(/\b2\b/);
    expect(row).toMatch(/Oct 4,?\s.*10:00\sAM CDT/);
    expect(row).toMatch(/Oct 5,?\s.*10:00\sAM CDT/);
    expect(row).toMatch(/9:00\sAM CDT/);
    // A closed attempt reads as the stepper's closed text with the "business" suffix (G164, UI-DS-SLA-013).
    expect(row).toMatch(/Met: \S+( \S+)? of \S+ business/);
    expect(row).not.toContain(label(OUTCOME_LABELS, 'compliant'));
    // The other attempts show New York times with an explicit zone.
    for (const other of rows.filter((r) => r !== chicago[0])) expect(text(other)).toMatch(/\bE[DS]T\b/);
    // Owner history: the pool, then the reassigned QA Lead.
    const reassigned = rows.find((r) => text(r).includes('QA Lead pool') && text(r).includes('Test QA Lead'));
    expect(reassigned).toBeTruthy();
    // Keys only through label maps.
    const keys = new Set([
      'qa_lead_review',
      'qas_submission',
      'qas_rework',
      'ops_coaching',
      'qa_lead_verification',
      'compliant',
      'noncompliant',
      'high',
      'critical',
    ]);
    expect(rawKeyTexts(byId('sla'), keys)).toEqual([]);
  });

  // @spec UI-PAGE-RECORD-023, SLA-UI-008
  it('shows the breach category and explanation of a documented breach', async () => {
    await openRecord(coachedRecord());
    const row = attemptRows().find((r) => attemptText(r).includes(BREACH_EXPLANATION));
    expect(row).toBeTruthy();
    expect(attemptText(row)).toContain('Workload');
    expect(attemptText(row)).toMatch(/Missed: \S+( \S+)? over \(business hours\)/);
  });

  // Typed parts end in their own punctuation; joined on one line they read "reason.: explanation".
  // @spec UI-PAGE-RECORD-036
  it('shows the breach category, other reason and explanation each on its own line, as stored', async () => {
    const record = coachedRecord();
    const OTHER = 'Vendor outage.';
    record.slaAttempts = record.slaAttempts.map((a) =>
      a.breach
        ? {
            ...a,
            breach: {
              ...a.breach,
              categoryLabelSnapshot: 'Other',
              otherReason: OTHER,
            },
          }
        : a,
    );
    await openRecord(record);
    const row = breachRowOf(attemptRows().find((r) => attemptText(r).includes(BREACH_EXPLANATION)));
    const lines = [...row.querySelectorAll('*')].filter((el) => el.children.length === 0).map((el) => el.textContent.trim());
    for (const part of ['Other', OTHER, BREACH_EXPLANATION]) expect(lines, part).toContain(part);
    expect(row.textContent).not.toContain('.:');
  });

  // Each datetime wrapped to four or five lines and the breach text was squeezed into a last column (critique C2).
  // @spec UI-PAGE-RECORD-038
  it("writes each attempt time as an unwrapped date line and an unwrapped time line, and the breach in a row under the attempt's", async () => {
    await openRecord(coachedRecord());
    const sla = byId('sla');
    const headers = [...sla.querySelectorAll('thead th')].map((th) => text(th).trim());
    expect(headers).toEqual(['Stage', 'Attempt', 'Owner', 'Opened', 'Deadline', 'Completed', 'Outcome']);
    let times = 0;
    for (const row of attemptRows()) {
      for (const time of row.querySelectorAll('time')) {
        times += 1;
        const lines = [...time.children];
        expect(lines, text(time)).toHaveLength(2);
        for (const line of lines) expect(line.className).toMatch(/\bwhitespace-nowrap\b/);
        expect(text(lines[0])).toMatch(/\d{4},$/);
      }
    }
    expect(times, 'attempt times are <time> elements').toBeGreaterThanOrEqual(attemptRows().length * 2);
    const row = attemptRows().find((r) => attemptText(r).includes(BREACH_EXPLANATION));
    // The Outcome column is the last of the seven; the closed reading carries no badge since G164.
    const outcomeCell = row.querySelectorAll('td')[headers.indexOf('Outcome')];
    expect(text(outcomeCell)).toMatch(/Missed: \S+( \S+)? over \(business hours\)|Withdrawn/);
    // The breach documentation is the row right under the attempt's, not squeezed into the Outcome cell.
    expect(text(outcomeCell)).not.toContain(BREACH_EXPLANATION);
    const breach = breachRowOf(row);
    expect(text(breach)).toContain(BREACH_EXPLANATION);
    expect(text(breach)).toContain('Workload');
  });

  // @spec UI-PAGE-RECORD-023
  it('shows a withdrawn attempt as "Withdrawn" with its closing time in the attempt zone, and a completed one without the word', async () => {
    await openRecord(coachedRecord());
    const withdrawn = attemptRows().find((r) => attemptText(r).includes(BREACH_EXPLANATION));
    expect(text(withdrawn)).toMatch(/Withdrawn Oct 2, 2026, 11:00\sAM EDT/);
    const completed = attemptRows().filter((r) => !attemptText(r).includes(BREACH_EXPLANATION) && /Oct \d+, 2026, .*Oct \d+, 2026, .*Oct \d+, 2026/.test(text(r)));
    expect(completed.length).toBeGreaterThan(0);
    for (const row of completed) expect(text(row)).not.toContain('Withdrawn');
  });

  // The table writes a closed attempt as the stepper's closed reading, not as the outcome badge, which stays the
  // timeline's (evaluation-page Record Column, SLA attempts; Decisions row "Closed-attempt outcome in the SLA attempts
  // table"; SLA-UI-007 in Timeline.test.jsx); the open attempt shows SlaChip compact.
  // @spec UI-PAGE-RECORD-023, UI-DS-SLA-013
  it('shows each closed attempt as its closed reading with no badge, and the open attempt as SlaChip compact', async () => {
    await openRecord(reopenedRecord());
    const rows = attemptRows();
    const closed = rows.filter((r) => !text(r).includes('Open'));
    expect(closed.length).toBeGreaterThan(0);
    for (const row of closed) {
      expect(row.querySelector('[data-slot="outcome-badge"]'), text(row)).toBeNull();
      expect(text(row)).toMatch(/Met: \S+( \S+)? of \S+ business|Missed: \S+( \S+)? over \(business hours\)|Withdrawn/);
    }
    const open = rows.find((r) => text(r).includes('Open'));
    expect(open.querySelector('[data-slot="outcome-badge"]')).toBeNull();
    expect(open.querySelectorAll('[data-slot="sla-chip"]')).toHaveLength(1);
  });

  // Slice-6 finding C24: a bare category beside the outcome read as part of the outcome.
  // @spec UI-PAGE-RECORD-041
  it('leads the breach category with "Breach category:", the category staying its own element', async () => {
    await openRecord(coachedRecord());
    const breaches = [...byId('sla').querySelectorAll('[data-slot="attempt-breach"]')];
    const breach = breaches.find((b) => text(b).includes(BREACH_EXPLANATION) && text(b).includes('Workload'));
    expect(breach).toBeTruthy();
    expect(text(breach)).toMatch(/Breach category: Workload\b/);
    const leaf = [...breach.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent.trim() === 'Workload');
    expect(leaf, 'the category label is its own element').toBeTruthy();
    expect(text(leaf.parentElement)).toMatch(/^\s*Breach category: Workload\s*$/);
    // "Documented on the deleted draft's attempt" and "Not documented" name no category, so no label leads them.
    const predecessor = breaches.find((b) => text(b).includes("Documented on the deleted draft's attempt"));
    expect(predecessor).toBeTruthy();
    expect(text(predecessor)).not.toContain('Breach category:');
  });

  // On a phone each attempt is one stacked block of label and value pairs (slice-5 finding C2). The switch is a
  // container query on the table's region (narrower than 42rem), so the record column beside an action panel at
  // 1024 px stacks too instead of scrolling (UI-PAGE-RECORD-040); the same DOM serves the table, so each cell names
  // its column for the stacked reading.
  // @spec UI-PAGE-RECORD-042, UI-PAGE-RECORD-040
  it('gives each attempt cell its column label in header order and stacks rows in a narrow region, the breach block last', async () => {
    await openRecord(coachedRecord());
    const sla = byId('sla');
    const table = sla.querySelector('table');
    expect(table.closest('[role="region"]').className).toMatch(/(^|\s)@container(\s|$)/);
    const headers = [...table.querySelectorAll('thead th')].map((th) => text(th).trim());
    expect(table.className).toContain('@max-[42rem]:block');
    expect(table.querySelector('thead').className).toContain('@max-[42rem]:sr-only');
    for (const row of attemptRows()) {
      expect(row.className).toContain('@max-[42rem]:block');
      const cells = [...row.querySelectorAll('td')];
      expect(cells.map((td) => td.getAttribute('data-label'))).toEqual(headers);
      for (const td of cells) expect(td.className).toContain('@max-[42rem]:before:content-[attr(data-label)]');
      // The breach documentation is the row right after the attempt's, so it reads last in the attempt's block (UI-PAGE-RECORD-038).
      expect(row.querySelector('[data-slot="attempt-breach"]'), 'no breach block inside the attempt row').toBeNull();
      const next = row.nextElementSibling;
      if (next?.querySelector('[data-slot="attempt-breach"]')) expect(next.className).toContain('@max-[42rem]:block');
    }
  });

  // @spec UI-PAGE-RECORD-025, SLA-UI-009
  it('shows "Documented on the deleted draft\'s attempt" for a breach documented on the predecessor', async () => {
    await openRecord(coachedRecord());
    const rows = attemptRows().filter((r) => attemptText(r).includes("Documented on the deleted draft's attempt"));
    expect(rows).toHaveLength(1);
    expect(attemptText(rows[0])).not.toContain(BREACH_EXPLANATION);
  });

  // @spec UI-PAGE-RECORD-024
  it('labels each cycle before the latest reopening "Cycle {n} (before the reopening on {date})"', async () => {
    await openRecord(reopenedRecord());
    const sla = byId('sla');
    expect(text(sla)).toMatch(/Cycle 1 \(before the reopening on Oct 6(, 2026)?\)/);
    expect(attemptRows()).toHaveLength(6);
  });

  // @spec SLA-UI-004
  it('shows "Unassigned" with the missing-owner reason while the open attempt\'s owner is invalid', async () => {
    await openRecord(reopenedRecord());
    const open = attemptRows().find((r) => text(r).includes(label(STAGE_LABELS, 'qas_rework')) && text(r).includes('Unassigned'));
    expect(open).toBeTruthy();
    expect(text(open)).toContain(label(MISSING_OWNER_REASON_LABELS, 'user_inactive'));
  });
});

describe('verbatim text and label maps', () => {
  // @spec UI-PAGE-RECORD-029, UI-DS-LABEL-031
  it('labels changed fields and decisions only through the label maps, an unknown key reading "Unknown ({key})" and reported', async () => {
    const errors = [];
    const original = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try {
      const record = coachedRecord();
      const resubmitted = record.reworkHistory.find((entry) => entry.kind === 'resubmitted');
      resubmitted.changedPaths = [
        ...resubmitted.changedPaths,
        {
          path: 'content.timezone',
          from: 'America/Chicago',
          to: 'America/New_York',
        },
        { path: 'content.mysteryField', from: 1, to: 2 },
        { path: 'content.results.L2.mysteryPart', from: 1, to: 2 },
      ];
      record.reviewDecisions = [
        ...record.reviewDecisions,
        {
          ...record.reviewDecisions[0],
          id: 'HIS-01JA4M3Z8K0000000000000199',
          decision: 'escalated_elsewhere',
        },
      ];
      await openRecord(record);
      const [round] = reworkRounds();
      expect(text(round)).toContain(label(CONTENT_FIELD_LABELS, 'timezone'));
      expect(text(round)).toContain('Unknown (mysteryField)');
      expect(text(round)).toContain('L2 Unknown (mysteryPart)');
      expect(text(round)).not.toMatch(/(^|[^(])\btimezone\b/);
      expect(text(round)).not.toMatch(/(^|[^(])mysteryField/);
      expect(text(byId('decision'))).toContain('Unknown (escalated_elsewhere)');
      expect(text(byId('decision'))).not.toMatch(/(^|[^(])escalated_elsewhere/);
      for (const key of ['mysteryField', 'mysteryPart', 'escalated_elsewhere'])
        expect(
          errors.some((e) => e.includes(`"${key}"`)),
          key,
        ).toBe(true);
    } finally {
      console.error = original;
    }
  });

  // @spec UI-PAGE-RECORD-029
  it('renders every reason, comment and instruction verbatim with line breaks, and no raw key', async () => {
    await openRecord(coachedRecord());
    const column = recordColumn();
    for (const value of [OVERALL_COMMENT, RETURN_REASON, OPS_INSTRUCTIONS, CLOSURE_COMMENT]) expect(keepsLineBreaks(column, value), value).toBe(true);
    for (const value of [DECISION_COMMENT, COACH_RETURN_REASON, ENCOUNTER_REASON, CN_REASON, DUPLICATE_REASON, BREACH_EXPLANATION]) {
      expect(text(column)).toContain(value);
    }
    const labelTexts = new Set(
      [STATUS_LABELS, STAGE_LABELS, CLASSIFICATION_LABELS, OUTCOME_LABELS, COUNTING_BASIS_LABELS, CLOSURE_KIND_LABELS].flatMap((map) =>
        Object.keys(map).map((key) => label(map, key)),
      ),
    );
    const keys = new Set(
      [
        ...Object.keys(STATUS_LABELS),
        ...Object.keys(STAGE_LABELS),
        ...Object.keys(CLASSIFICATION_LABELS),
        ...Object.keys(OUTCOME_LABELS),
        ...Object.keys(COUNTING_BASIS_LABELS),
        ...Object.keys(CLOSURE_KIND_LABELS),
        'returned_for_rework',
        'assigned_to_operations',
        'not_escalated',
        'returned_to_operations',
        'administrative_reopening',
        'qa_lead_return',
        'administrator_reopening',
        'documented',
        'documented_on_predecessor',
        'not_required',
        'acknowledged',
        'disagreed',
        'not_captured',
        'critical_failure',
        'red_flag',
      ].filter((key) => !labelTexts.has(key)),
    );
    expect(rawKeyTexts(column, keys)).toEqual([]);
  });
});
