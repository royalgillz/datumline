// Evaluation read projections and the evaluation page app harness for the
// client tests of the evaluation page (sub-slice 3d, area D6):
// tests/unit/evaluation/EvaluationPage.test.jsx and PageBanners.test.jsx.
//
//   PEOPLE                       the signed-in test user of each role key
//                                (authMeFor of work-item-fixtures.js), as
//                                `{ id, name, role }`.
//   DIRECTORY                    IAM's user directory projection of those
//                                users plus an inactive former QAS.
//   TEXT                         every free text the projections carry, so a
//                                test can look for it on the page.
//   storedAttempt(options)       an SLA attempt as stored in `slaAttempts[]`.
//   activeAttemptOf(stored, o)   EVAL's shared open-attempt shape for that
//                                stored attempt (openAttempt of
//                                work-item-fixtures.js, same attemptId and
//                                ownershipEntryId).
//   evaluationProjection(o)      a GET /api/evaluations/:id `data` body: the
//                                reader's full record projection plus the
//                                computed read fields.
//   submittedForReview(), withOperations(), closedRecord(),
//   fullClosedRecord(), ownDraft(), draftSummary(), deletedDraft(),
//   reopenedRecord(), reopenedAndClosedAgain(), reworkInProgress(),
//   reopenedToRework()           projections per status and reader, below.
//   careNavigatorRecord(name)    the MDATA Care Navigator of the fixtures.
//   openEvaluationPage(options)  renders the real App signed in as `role` at
//                                `#/evaluations/{id}` under fake timers at
//                                START_ISO, the record read answering from a
//                                mutable `server`, the live stream opened.
//   closeEvaluationPage()        undoes openEvaluationPage's globals.
//   squash, mainRegion, pageH1, stageStepper, recordColumn, sideColumn,
//   pageHeader, pageBanners, bannerContaining, politeTexts
//                                DOM readers shared by the page tests.
//
// Shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Record fields; Workflow and history collections; Endpoints: the GET row,
// the computed read fields and the open-attempt shape; Visibility: the QA
// Lead draft summary and the latest version view with `reworkInProgress`),
// docs/intent/identity-access/identity-access-design.md (QA Lead draft
// summary: no content and no MRN; the evaluation page gets `content.mrn` plus
// `content.mrnMasked` where the projection includes content), the
// data-platform design (`deleted: { atIso, byUserId, reason }`, DATA's read
// envelope, change refs) and the SLA design (stored attempt fields).
//
// Every instant shown as a date is 17:00Z, so the displayed date is the same
// in every US zone and in UTC. START_ISO (2026-10-08T16:00:00.000Z) is
// Thursday 12:00 EDT; the open attempts started at 09:00 EDT that day with a
// 9-hour allowance, so they are on track at START_ISO.
//
// Final location: tests/helpers/ui/evaluation-projections.js (imports below
// are relative to that location).
//
// Test data only: every name, MRN and ID is fictional.

import { act } from '@testing-library/react';
import { vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { createFakeApi, reply, replyError, START_ISO, STORE_EPOCH, useBootClock } from '../server/boot-fake-api.js';
import { buildVersion, CN_ID, result, selectedFlag, validContent } from '../server/eval-domain-fixtures.js';
import { buildOpenAttempt, CALENDAR_SNAPSHOT } from '../server/sla-close-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../server/signin-app-harness.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  scriptLiveRoutes,
} from './fake-event-source.js';
import {
  authMeFor,
  bootstrapWithDirectory,
  DIRECTORY_USERS,
  openAttempt,
  poolAttemptOwner,
  ulidId,
  userAttemptOwner,
} from './work-item-fixtures.js';

export { CN_ID, START_ISO, STORE_EPOCH };

export const EVAL_ID = 'EV-1034';
export const GUARD_MESSAGE = 'This record is not available to you';
export const MY_WORK_PATH = '/api/work-items/queries/myWork';

export const ROLE_KEYS = Object.freeze(['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator']);

/** The signed-in test user of each role key. */
export const PEOPLE = Object.freeze(
  Object.fromEntries(
    ROLE_KEYS.map((role) => {
      const user = authMeFor(role).data.user;
      return [role, Object.freeze({ id: user.id, name: user.name, role: user.role, programCodes: [...user.programCodes] })];
    }),
  ),
);

/** IAM's directory projection: the six role users plus an inactive former QAS. */
export const DIRECTORY = Object.freeze([
  ...Object.values(PEOPLE).map((u) => Object.freeze({ id: u.id, name: u.name, role: u.role, status: 'active', programCodes: [...u.programCodes] })),
  DIRECTORY_USERS.inactiveQas,
]);

export const TEXT = Object.freeze({
  overallComment: 'Navigator confirmed the appointment and gave a clear closing summary.',
  l2Comment: 'Did not ask about the missed appointment.',
  reviewComment: 'Scores match the call; coaching on the follow-up question.',
  instructions: 'Coach on asking about missed appointments before closing the call.',
  firstReturnReason: 'First round: the L2 rating needs the evidence timestamp from the call.',
  secondReturnReason: 'Second round: the L2 comment does not match the call at 03:10.',
  coachingNotes: 'Walked through the missed appointment question with the navigator.',
  coachingCorrective: 'Ask about missed appointments on every follow-up call.',
  priorCoachingNotes: 'Discussed the call opening with the navigator.',
  priorCoachingReturnReason: 'The coaching notes do not cover the missed appointment question.',
  careNavigatorResponse: 'Agreed to add the question to the call checklist.',
  closureComment: 'Coaching verified against the next two calls.',
  notEscalatedComment: 'Minor gaps only; no coaching needed.',
  encounterCorrectionReason: 'The encounter time was entered in the wrong timezone.',
  reopenReason: 'Reopened to recheck the L2 rating after a call audio review.',
  deleteReason: 'Duplicate draft created by mistake for the same call.',
});

// ---------------------------------------------------------------------------
// SLA attempts

/** The open attempt's instants: 09:00 EDT Thursday, 9-hour allowance. */
export const OPEN_TIMES = Object.freeze({
  startedAtIso: '2026-10-08T13:00:00.000Z',
  dueSoonAtIso: '2026-10-08T17:30:00.000Z',
  deadlineIso: '2026-10-08T22:00:00.000Z',
  followUpAtIso: '2026-10-09T22:00:00.000Z',
});

function ownerEntry(n, stageType, owner, assignedAtIso, releasedAtIso) {
  const pool = owner === null || owner === undefined;
  const role = stageType.startsWith('qa_lead') ? 'qa_lead' : stageType === 'ops_coaching' ? 'ops_personnel' : 'qas';
  return {
    id: ulidId('OWN', n),
    ownerKind: pool ? 'role_pool' : 'user',
    ownerUserId: pool ? null : owner.id,
    ownerRole: pool ? role : owner.role,
    ownerNameSnapshot: pool ? role : owner.name,
    assignedAtIso,
    releasedAtIso,
    reason: null,
    assignedByUserId: PEOPLE.qas.id,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

/**
 * A stored SLA attempt. Open unless `closedAtIso` is given; `owner` null
 * means the role pool of the stage. A closed attempt is completed and
 * compliant unless `closureKind` or `outcome` say otherwise.
 */
export function storedAttempt({
  n,
  stageType,
  owner = null,
  startedAtIso = OPEN_TIMES.startedAtIso,
  dueSoonAtIso = OPEN_TIMES.dueSoonAtIso,
  deadlineIso = OPEN_TIMES.deadlineIso,
  followUpAtIso = OPEN_TIMES.followUpAtIso,
  closedAtIso = null,
  closureKind,
  outcome,
  closedByUserId,
}) {
  const id = ulidId('ATT', n);
  const closed = closedAtIso !== null;
  return buildOpenAttempt({
    id,
    stageType,
    startedAtIso,
    dueSoonAtIso,
    deadlineIso,
    followUpAtIso,
    allowanceBusinessHours: 9,
    calendarSnapshot: CALENDAR_SNAPSHOT,
    ownershipHistory: [ownerEntry(n, stageType, owner, startedAtIso, closedAtIso)],
    closedAtIso,
    closureKind: closed ? (closureKind ?? 'completed') : null,
    closedByUserId: closed ? (closedByUserId ?? owner?.id ?? PEOPLE.qa_lead.id) : null,
    outcome: closed ? (outcome ?? (closureKind === 'withdrawn' ? 'not_applicable' : 'compliant')) : null,
    chainRootAttemptId: id,
  });
}

/** A closed attempt `days` business days before the open one, started at 09:00 EDT and closed at 13:00 EDT. */
function closedAttempt(n, stageType, owner, dayIso, extra = {}) {
  return storedAttempt({
    n,
    stageType,
    owner,
    startedAtIso: `${dayIso}T13:00:00.000Z`,
    dueSoonAtIso: `${dayIso}T17:30:00.000Z`,
    deadlineIso: `${dayIso}T22:00:00.000Z`,
    followUpAtIso: `${dayIso}T23:00:00.000Z`,
    closedAtIso: `${dayIso}T17:00:00.000Z`,
    ...extra,
  });
}

/**
 * EVAL's open-attempt shape for a stored open attempt: the same attemptId
 * and ownershipEntryId, liveState stamped at START_ISO.
 */
export function activeAttemptOf(stored, { missingOwnerReason = null } = {}) {
  const n = Number(stored.id.slice(-16));
  const entry = stored.ownershipHistory.at(-1);
  const currentOwner =
    entry.ownerKind === 'role_pool'
      ? poolAttemptOwner(entry.ownerRole, n)
      : userAttemptOwner({ id: entry.ownerUserId, name: entry.ownerNameSnapshot, role: entry.ownerRole }, n);
  return openAttempt({
    n,
    stageType: stored.stageType,
    startedAtIso: stored.startedAtIso,
    dueSoonAtIso: stored.dueSoonAtIso,
    deadlineIso: stored.deadlineIso,
    followUpAtIso: stored.followUpAtIso,
    allowanceBusinessHours: stored.allowanceBusinessHours,
    calendar: stored.calendarSnapshot,
    currentOwner,
    missingOwnerReason,
  });
}

// ---------------------------------------------------------------------------
// Records

/** Scored content: L1 5, L2 2, L3 4 (76.0, Medium), RF-04 raising the effective severity to High. */
export function scoredContent(overrides = {}) {
  return validContent({
    results: { L1: result(5), L2: result(2, { comment: TEXT.l2Comment }), L3: result(4) },
    flags: { 'RF-04': selectedFlag('RF-04') },
    overallComment: TEXT.overallComment,
    ...overrides,
  });
}

const SCORED = Object.freeze({ score: 76, scoreClassification: 'medium', effectiveSeverity: 'high' });

function withMasked(content) {
  if (!content) return content;
  return typeof content.mrn === 'string' ? { ...content, mrnMasked: maskMrn(content.mrn) } : content;
}

function versionsOf(count, content) {
  return Array.from({ length: count }, (_, i) =>
    buildVersion(i + 1, { reasonKey: i === 0 ? 'submitted' : 'resubmitted', content, createdByUserId: PEOPLE.qas.id, ...SCORED }),
  );
}

/**
 * A GET /api/evaluations/:id `data` body: the reader's full projection plus
 * the computed read fields (`allowedActions`, `activeAttempt`,
 * `breachRequirement`, `returnReasonOptions`, `timeline`, `configDrift` and,
 * only when true, `reworkInProgress`).
 */
export function evaluationProjection({
  id = EVAL_ID,
  version = 7,
  status = 'submitted',
  versionCount = 1,
  content = scoredContent(),
  score = SCORED.score,
  scoreClassification = SCORED.scoreClassification,
  effectiveSeverity = SCORED.effectiveSeverity,
  deleted = null,
  assignedQasUserId = PEOPLE.qas.id,
  assignedOpsUserId = null,
  opsAssigneeUserIds = [],
  submittedAtIso = '2026-10-02T17:00:00.000Z',
  closedAtIso = null,
  closure = null,
  reviewDecisions = [],
  reworkHistory = [],
  coachingResponse = null,
  coachingHistory = [],
  administrativeReopenings = [],
  encounterCorrectionHistory = [],
  careNavigatorCorrectionHistory = [],
  duplicateAcknowledgements = [],
  slaAttempts = [],
  activeAttempt = null,
  allowedActions = [],
  timeline = [],
  validation = { counted: false, validatedVersionNumber: null, validatedAtIso: null, validatedByUserId: null, basis: null },
  reworkInProgress = false,
  ...extra
} = {}) {
  const shown = withMasked(content);
  return {
    id,
    version,
    createdAtIso: '2026-10-01T17:00:00.000Z',
    createdByUserId: PEOPLE.qas.id,
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    updatedByUserId: PEOPLE.qa_lead.id,
    deleted,
    programCode: 'HAVEN',
    programNameSnapshot: 'Haven',
    qasUserId: PEOPLE.qas.id,
    qasNameSnapshot: PEOPLE.qas.name,
    assignedQasUserId,
    assignedOpsUserId,
    opsAssigneeUserIds,
    status,
    currentVersionNumber: versionCount,
    content: shown,
    versions: versionsOf(versionCount, shown),
    score,
    scoreClassification,
    effectiveSeverity,
    submittedAtIso,
    closedAtIso,
    closure,
    validation,
    reviewDecisions,
    reworkHistory,
    coachingResponse,
    coachingHistory,
    administrativeReopenings,
    encounterCorrectionHistory,
    careNavigatorCorrectionHistory,
    duplicateAcknowledgements,
    slaAttempts,
    allowedActions,
    activeAttempt,
    breachRequirement: null,
    returnReasonOptions: [],
    timeline,
    configDrift: null,
    ...(reworkInProgress ? { reworkInProgress: true } : {}),
    ...extra,
  };
}

const QAS_SUBMISSION_DONE = () => closedAttempt(1, 'qas_submission', PEOPLE.qas, '2026-10-02');

/** Submitted, awaiting QA Lead review in the QA Lead pool. `allowedActions` is the reader's. */
export function submittedForReview({ allowedActions = [], ...overrides } = {}) {
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null });
  return evaluationProjection({
    status: 'submitted',
    slaAttempts: [QAS_SUBMISSION_DONE(), review],
    activeAttempt: activeAttemptOf(review),
    allowedActions,
    ...overrides,
  });
}

function assignDecision(versionNumber = 1) {
  return {
    id: ulidId('HIS', 11),
    decision: 'assigned_to_operations',
    versionNumber,
    decidedAtIso: '2026-10-05T17:00:00.000Z',
    decidedByUserId: PEOPLE.qa_lead.id,
    comment: TEXT.reviewComment,
    instructions: TEXT.instructions,
    assignedOpsUserId: PEOPLE.ops_personnel.id,
    completedAttemptId: ulidId('ATT', 2),
    returnReasonCodes: [],
  };
}

/** With Operations: the Ops coaching attempt is owned by the Operational Personnel user. */
export function withOperations({ allowedActions = [], ...overrides } = {}) {
  const coaching = storedAttempt({ n: 3, stageType: 'ops_coaching', owner: PEOPLE.ops_personnel });
  return evaluationProjection({
    status: 'assigned_ops',
    assignedOpsUserId: PEOPLE.ops_personnel.id,
    opsAssigneeUserIds: [PEOPLE.ops_personnel.id],
    reviewDecisions: [assignDecision()],
    slaAttempts: [QAS_SUBMISSION_DONE(), closedAttempt(2, 'qa_lead_review', null, '2026-10-05'), coaching],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions,
    ...overrides,
  });
}

/** Closed on Oct 6, 2026 (17:00Z) with closure `kind`; no open attempt. */
export function closedRecord({ kind = 'not_escalated', allowedActions = [], ...overrides } = {}) {
  return evaluationProjection({
    status: 'closed',
    closedAtIso: '2026-10-06T17:00:00.000Z',
    closure: {
      id: ulidId('HIS', 90),
      kind,
      atIso: '2026-10-06T17:00:00.000Z',
      byUserId: PEOPLE.qa_lead.id,
      comment: kind === 'not_escalated' ? TEXT.notEscalatedComment : TEXT.closureComment,
    },
    validation: { counted: true, validatedVersionNumber: 1, validatedAtIso: '2026-10-05T17:00:00.000Z', validatedByUserId: PEOPLE.qa_lead.id, basis: 'qa_lead_decision' },
    reviewDecisions:
      kind === 'not_escalated'
        ? [{ ...assignDecision(), decision: 'not_escalated', instructions: null, assignedOpsUserId: null, comment: TEXT.notEscalatedComment }]
        : [assignDecision()],
    slaAttempts: [QAS_SUBMISSION_DONE(), closedAttempt(2, 'qa_lead_review', null, '2026-10-05')],
    activeAttempt: null,
    allowedActions,
    ...overrides,
  });
}

function coachingAttempt(attemptNumber, notes, extra = {}) {
  return {
    id: ulidId('HIS', 40 + attemptNumber),
    attemptNumber,
    status: 'submitted',
    notes,
    correctiveAction: TEXT.coachingCorrective,
    expectedImprovement: null,
    coachingDeliveredDate: '2026-10-05',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: TEXT.careNavigatorResponse },
    savedAtIso: '2026-10-05T19:00:00.000Z',
    submittedAtIso: '2026-10-05T19:00:00.000Z',
    submittedByUserId: PEOPLE.ops_personnel.id,
    ...extra,
  };
}

/**
 * The whole history on one closed record: a rework round, a QA Lead
 * assignment with instructions, a returned coaching attempt, the accepted
 * coaching response, an encounter correction and the closure comment.
 */
export function fullClosedRecord(overrides = {}) {
  return closedRecord({
    kind: 'coaching_accepted',
    versionCount: 2,
    reviewDecisions: [
      {
        id: ulidId('HIS', 10),
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: '2026-10-02T19:00:00.000Z',
        decidedByUserId: PEOPLE.qa_lead.id,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: ulidId('ATT', 2),
        returnReasonCodes: [],
      },
      assignDecision(2),
    ],
    reworkHistory: [
      {
        id: ulidId('HIS', 20),
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: TEXT.firstReturnReason,
        reworkTargets: ['content.results.L2'],
        returnedByUserId: PEOPLE.qa_lead.id,
        returnedAtIso: '2026-10-02T19:00:00.000Z',
        returnedVersionNumber: 1,
        qasReworkAttemptId: ulidId('ATT', 4),
      },
      {
        id: ulidId('HIS', 21),
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-05T14:00:00.000Z',
        resubmittedByUserId: PEOPLE.qas.id,
        resubmittedVersionNumber: 2,
        scoreBefore: 76,
        scoreAfter: 76,
        classificationBefore: 'medium',
        classificationAfter: 'medium',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'high',
        changedPaths: ['content.results.L2.evidenceTimestamp'],
      },
    ],
    coachingResponse: coachingAttempt(2, TEXT.coachingNotes),
    coachingHistory: [
      {
        ...coachingAttempt(1, TEXT.priorCoachingNotes, { submittedAtIso: '2026-10-05T18:00:00.000Z' }),
        endedKind: 'returned_to_operations',
        endedReason: TEXT.priorCoachingReturnReason,
        endedByUserId: PEOPLE.qa_lead.id,
        endedAtIso: '2026-10-05T18:30:00.000Z',
      },
    ],
    encounterCorrectionHistory: [
      {
        id: ulidId('HIS', 30),
        priorLocal: '2026-10-02T08:30',
        correctedLocal: '2026-10-02T09:30',
        reason: TEXT.encounterCorrectionReason,
        actorUserId: PEOPLE.qa_lead.id,
        actorRole: 'qa_lead',
        correctedAtIso: '2026-10-06T15:00:00.000Z',
        workflowContext: 'correction',
        relatedVersionNumber: 2,
        priorTimeToSubmitBusinessHours: 9,
        recalculatedTimeToSubmitBusinessHours: 8,
      },
    ],
    slaAttempts: [
      QAS_SUBMISSION_DONE(),
      closedAttempt(2, 'qa_lead_review', null, '2026-10-02'),
      closedAttempt(4, 'qas_rework', PEOPLE.qas, '2026-10-05'),
      closedAttempt(5, 'qa_lead_review', null, '2026-10-05'),
      closedAttempt(6, 'ops_coaching', PEOPLE.ops_personnel, '2026-10-05'),
      closedAttempt(7, 'qa_lead_verification', null, '2026-10-06'),
    ],
    ...overrides,
  });
}

/** The QAS's own unscored draft, full projection. */
export function ownDraft({ allowedActions = ['update', 'submit', 'deleteDraft'], ...overrides } = {}) {
  const submission = storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qas });
  return evaluationProjection({
    status: 'draft',
    versionCount: 0,
    content: validContent({ results: {}, flags: {}, overallComment: null }),
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    submittedAtIso: null,
    slaAttempts: [submission],
    activeAttempt: activeAttemptOf(submission),
    allowedActions,
    ...overrides,
  });
}

/** EVAL's QA Lead draft summary projection: summary fields, envelope fields, no content and no MRN. */
export function draftSummary({ allowedActions = ['reassignSlaOwner'], ...overrides } = {}) {
  const submission = storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qas });
  return {
    id: EVAL_ID,
    version: 3,
    programCode: 'HAVEN',
    deleted: null,
    status: 'draft',
    assignedQasUserId: PEOPLE.qas.id,
    slaAttempts: [submission],
    createdAtIso: '2026-10-01T17:00:00.000Z',
    allowedActions,
    activeAttempt: activeAttemptOf(submission),
    breachRequirement: null,
    returnReasonOptions: [],
    timeline: [],
    configDrift: null,
    ...overrides,
  };
}

/** A never-submitted draft an Administrator deleted on Oct 6, 2026, read by an Administrator. */
export function deletedDraft({ allowedActions = ['restoreDraft'], ...overrides } = {}) {
  return ownDraft({
    deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.administrator.id, reason: TEXT.deleteReason },
    slaAttempts: [storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qas, startedAtIso: '2026-10-06T13:00:00.000Z', closedAtIso: '2026-10-06T17:00:00.000Z', closureKind: 'withdrawn' })],
    activeAttempt: null,
    allowedActions,
    ...overrides,
  });
}

function reopening({ destination = 'qa_lead_review', openedAttemptN = 8 } = {}) {
  return {
    id: ulidId('HIS', 60),
    sequence: 1,
    reason: TEXT.reopenReason,
    destination,
    actorUserId: PEOPLE.administrator.id,
    reopenedAtIso: '2026-10-07T17:00:00.000Z',
    priorStatus: 'closed',
    priorClosure: {
      id: ulidId('HIS', 90),
      kind: 'not_escalated',
      atIso: '2026-10-06T17:00:00.000Z',
      byUserId: PEOPLE.qa_lead.id,
      comment: TEXT.notEscalatedComment,
    },
    withdrawnAttemptId: null,
    openedAttemptId: ulidId('ATT', openedAttemptN),
    createdVersionNumber: 2,
    withdrawnOpsUserId: null,
  };
}

/** Reopened by an Administrator on Oct 7, 2026 to QA Lead Review; the reopened cycle is open. */
export function reopenedRecord({ allowedActions = [], ...overrides } = {}) {
  const review = storedAttempt({ n: 8, stageType: 'qa_lead_review', owner: null, startedAtIso: OPEN_TIMES.startedAtIso });
  return evaluationProjection({
    status: 'submitted',
    versionCount: 2,
    validation: { counted: true, validatedVersionNumber: 2, validatedAtIso: '2026-10-07T17:00:00.000Z', validatedByUserId: PEOPLE.administrator.id, basis: 'administrator_reopening' },
    reviewDecisions: [{ ...assignDecision(), decision: 'not_escalated', instructions: null, assignedOpsUserId: null, comment: TEXT.notEscalatedComment }],
    administrativeReopenings: [reopening()],
    slaAttempts: [QAS_SUBMISSION_DONE(), closedAttempt(2, 'qa_lead_review', null, '2026-10-05'), review],
    activeAttempt: activeAttemptOf(review),
    allowedActions,
    ...overrides,
  });
}

/** Reopened on Oct 7, then closed again on Oct 8 (15:00Z): the reopened cycle is no longer open. */
export function reopenedAndClosedAgain(overrides = {}) {
  return closedRecord({
    versionCount: 2,
    closedAtIso: '2026-10-08T15:00:00.000Z',
    closure: { id: ulidId('HIS', 91), kind: 'not_escalated', atIso: '2026-10-08T15:00:00.000Z', byUserId: PEOPLE.qa_lead.id, comment: TEXT.notEscalatedComment },
    administrativeReopenings: [reopening()],
    slaAttempts: [
      QAS_SUBMISSION_DONE(),
      closedAttempt(2, 'qa_lead_review', null, '2026-10-05'),
      closedAttempt(8, 'qa_lead_review', null, '2026-10-08', { closedAtIso: '2026-10-08T15:00:00.000Z' }),
    ],
    ...overrides,
  });
}

function returnedEntry(round, returnReason, returnedVersionNumber, attemptN, source = 'qa_lead_return') {
  return {
    id: ulidId('HIS', 20 + round * 2),
    kind: 'returned',
    round,
    source,
    returnReason,
    reworkTargets: source === 'qa_lead_return' ? ['content.results.L2'] : [],
    returnedByUserId: source === 'qa_lead_return' ? PEOPLE.qa_lead.id : PEOPLE.administrator.id,
    returnedAtIso: round === 1 ? '2026-10-02T19:00:00.000Z' : '2026-10-07T17:00:00.000Z',
    returnedVersionNumber,
    qasReworkAttemptId: ulidId('ATT', attemptN),
  };
}

/**
 * Returned for rework twice, read in EVAL's latest version view (every
 * reader but the assigned QAS): version 2 as submitted, `reworkInProgress`.
 */
export function reworkInProgress({ allowedActions = [], ...overrides } = {}) {
  const rework = storedAttempt({ n: 6, stageType: 'qas_rework', owner: PEOPLE.qas });
  return evaluationProjection({
    status: 'returned',
    versionCount: 2,
    reworkInProgress: true,
    reworkHistory: [
      returnedEntry(1, TEXT.firstReturnReason, 1, 4),
      {
        id: ulidId('HIS', 23),
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-05T14:00:00.000Z',
        resubmittedByUserId: PEOPLE.qas.id,
        resubmittedVersionNumber: 2,
        scoreBefore: 76,
        scoreAfter: 76,
        classificationBefore: 'medium',
        classificationAfter: 'medium',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'high',
        changedPaths: ['content.results.L2.evidenceTimestamp'],
      },
      returnedEntry(2, TEXT.secondReturnReason, 2, 6),
    ],
    slaAttempts: [
      QAS_SUBMISSION_DONE(),
      closedAttempt(2, 'qa_lead_review', null, '2026-10-02'),
      closedAttempt(4, 'qas_rework', PEOPLE.qas, '2026-10-05'),
      closedAttempt(5, 'qa_lead_review', null, '2026-10-07'),
      rework,
    ],
    activeAttempt: activeAttemptOf(rework),
    allowedActions,
    ...overrides,
  });
}

/**
 * Reopened by an Administrator on Oct 7, 2026 to QAS Rework, read by a QA
 * Lead in the latest version view: the reopened cycle is open and rework is
 * in progress on version 2.
 */
export function reopenedToRework(overrides = {}) {
  const rework = storedAttempt({ n: 8, stageType: 'qas_rework', owner: PEOPLE.qas });
  return evaluationProjection({
    status: 'returned',
    versionCount: 2,
    reworkInProgress: true,
    reviewDecisions: [{ ...assignDecision(), decision: 'not_escalated', instructions: null, assignedOpsUserId: null, comment: TEXT.notEscalatedComment }],
    reworkHistory: [returnedEntry(1, TEXT.reopenReason, 2, 8, 'administrator_reopening')],
    administrativeReopenings: [reopening({ destination: 'qas_rework', openedAttemptN: 8 })],
    slaAttempts: [QAS_SUBMISSION_DONE(), closedAttempt(2, 'qa_lead_review', null, '2026-10-05'), rework],
    activeAttempt: activeAttemptOf(rework),
    ...overrides,
  });
}

/** The MDATA Care Navigator record of the fixtures' `content.careNavigatorId`, with its current `name`. */
export function careNavigatorRecord(name = 'Test Navigator One') {
  return {
    id: CN_ID,
    version: 2,
    createdAtIso: '2026-09-01T17:00:00.000Z',
    createdByUserId: PEOPLE.administrator.id,
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    updatedByUserId: PEOPLE.administrator.id,
    deleted: null,
    name,
    employeeId: null,
    programCodes: ['HAVEN'],
    status: 'active',
  };
}

// ---------------------------------------------------------------------------
// The App at #/evaluations/{id}

let current = null;

function meta(server) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev };
}

function answerRecord(server, id) {
  const queue = server.queues.get(id);
  if (queue && queue.length > 0) return queue.shift();
  const record = server.records.get(id);
  if (!record) return replyError(404, 'NOT_FOUND', 'Evaluation not found.');
  return reply(200, { data: record, meta: meta(server) });
}

/**
 * Render the App signed in as `role`, under fake timers at START_ISO.
 *   records       projections answered by GET /api/evaluations/:id (200);
 *   responders    { [id]: responder | responder[] } answered first, in order
 *                 (reply, replyError, deferred); an ID with neither a record
 *                 nor a queued responder answers 404 NOT_FOUND;
 *   careNavigators MDATA records in the bootstrap and at
 *                 GET /api/care-navigators/:id;
 *   hash          the load hash (default the first record's page).
 * Returns the controls the tests use.
 */
export async function openEvaluationPage({ role = 'qa_lead', records = [], responders = {}, careNavigators = [], hash, stream = true } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const server = { records: new Map(records.map((r) => [r.id, r])), queues: new Map(), storeRev: 42 };
  for (const [id, responder] of Object.entries(responders)) server.queues.set(id, [].concat(responder));

  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.careNavigators = careNavigators.map((cn) => ({ ...cn }));
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });

  const ids = new Set([...server.records.keys(), ...server.queues.keys()]);
  for (const id of ids) fake.on('GET', `/api/evaluations/${id}`, () => answerRecord(server, id));
  for (const cn of careNavigators) fake.on('GET', `/api/care-navigators/${cn.id}`, () => reply(200, { data: cn, meta: meta(server) }));

  const emptyList = () => reply(200, { data: [], meta: { ...meta(server), nextCursor: null } });
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta(server), nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta(server) }),
  );
  scriptLiveRoutes(fake);

  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: hash ?? `#/evaluations/${records[0]?.id ?? Object.keys(responders)[0] ?? EVAL_ID}` });
  await settle(40);

  let source = null;
  if (stream) {
    source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
    if (source) {
      await act(async () => {
        source.open();
        source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
      });
      await settle(20);
    }
  }

  async function emitRefs(refs) {
    if (!source) throw new Error('The live stream is not open');
    server.storeRev += 1;
    const { payload, id } = changeEvent(server.storeRev, refs);
    await act(async () => {
      source.emit('change', payload, { id });
    });
    await settle(40);
  }

  return {
    view,
    fake,
    server,
    authMe,
    /** GET requests sent for the record `id` so far. */
    recordRequests: (id = EVAL_ID) => fake.requestsTo('GET', `/api/evaluations/${id}`),
    /** A heartbeat whose server time runs `offsetMs` ahead of the browser clock (liveStatus.serverOffsetMs). */
    async emitHeartbeat(offsetMs = 0) {
      if (!source) throw new Error('The live stream is not open');
      await act(async () => {
        source.emit('heartbeat', heartbeatEvent(new Date(Date.now() + offsetMs).toISOString()));
      });
      await settle(20);
    },
    /** Store `record` as the server's current version and send its `updated` change ref. */
    async replaceRecord(record) {
      server.records.set(record.id, record);
      await emitRefs([{ collection: 'evaluations', id: record.id, version: record.version, op: 'updated' }]);
    },
    /** The reader lost visibility of `id`: the read answers 404 and a `revoked` ref arrives. */
    async revoke(id = EVAL_ID) {
      server.records.delete(id);
      await emitRefs([{ collection: 'evaluations', id, op: 'revoked' }]);
    },
    /** An in-app move to `hash` (pushState plus hashchange, as a link click does). */
    async navigateTo(hash) {
      const oldURL = window.location.href;
      await act(async () => {
        window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
      });
      await settle(40);
    },
  };
}

/** Undo openEvaluationPage: live globals, App globals and fake timers. */
export function closeEvaluationPage() {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

/** Stub navigator.clipboard.writeText; returns the mock and a restore function. */
export function stubClipboard() {
  const previous = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
  return {
    writeText,
    restore() {
      if (previous) Object.defineProperty(window.navigator, 'clipboard', previous);
      else delete window.navigator.clipboard;
    },
  };
}

// ---------------------------------------------------------------------------
// Reading the page

/** Text with every whitespace character removed, for layout-independent matching. */
export function squash(value) {
  return String(value ?? '').replace(/[\s  ]+/g, '');
}

/** The routed page's main element. */
export function mainRegion() {
  return document.getElementById('main-content');
}

/** The page's h1 elements (the whole document). */
export function pageH1s() {
  return [...document.querySelectorAll('h1')];
}

/** The one h1 of the page, or null. */
export function pageH1() {
  return pageH1s()[0] ?? null;
}

/** The stage stepper: the ordered list in main with five items, the first "QAS scoring". */
export function stageStepper(root = mainRegion()) {
  return [...(root?.querySelectorAll('ol') ?? [])].find((ol) => ol.children.length === 5 && /QAS scoring/i.test(ol.textContent ?? '')) ?? null;
}

function lowestCommonAncestor(a, b) {
  let node = a?.parentElement ?? null;
  while (node && !node.contains(b)) node = node.parentElement;
  return node;
}

function childOfContaining(ancestor, node) {
  return [...(ancestor?.children ?? [])].find((child) => child.contains(node)) ?? null;
}

/**
 * The two page columns: the children of the lowest common ancestor of the
 * record's summary section (#summary) and the timeline section (#timeline)
 * that hold each. Null members when a section is missing.
 */
export function pageColumns(root = document) {
  const summary = root.querySelector('#summary');
  const timeline = root.querySelector('#timeline');
  if (!summary || !timeline) return { record: null, side: null, parent: null };
  const parent = lowestCommonAncestor(summary, timeline);
  return { record: childOfContaining(parent, summary), side: childOfContaining(parent, timeline), parent };
}

export function recordColumn() {
  return pageColumns().record;
}

export function sideColumn() {
  return pageColumns().side;
}

/**
 * The evaluation page header: the largest ancestor of the h1 inside main
 * that holds neither the stage stepper, a record or timeline section, nor a
 * page banner.
 */
export function pageHeader() {
  const main = mainRegion();
  const h1 = main?.querySelector('h1');
  if (!h1) return null;
  const stepper = stageStepper(main);
  const blockers = [stepper, main.querySelector('#summary'), main.querySelector('#timeline'), ...pageBanners()].filter(Boolean);
  let node = h1;
  while (node.parentElement && node.parentElement !== main && !blockers.some((b) => node.parentElement.contains(b))) node = node.parentElement;
  return node;
}

/** The page banners: role alert or status elements in main that hold text and are not a SlaChip. */
export function pageBanners() {
  const main = mainRegion();
  return [...(main?.querySelectorAll('[role="alert"], [role="status"]') ?? [])].filter(
    (el) => squash(el.textContent) !== '' && !el.closest('[data-slot="sla-chip"]') && !el.closest('[data-slot="skeleton"]'),
  );
}

/** The innermost page banner whose text holds `text` (whitespace ignored), or null. */
export function bannerContaining(text) {
  const wanted = squash(text);
  const hits = pageBanners().filter((el) => squash(el.textContent).includes(wanted));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The text of every polite live region on the page (aria-live="polite" or role="status"). */
export function politeTexts() {
  return [...document.querySelectorAll('[aria-live="polite"], [role="status"]')].map((el) => el.textContent ?? '');
}

/** True when `a` comes before `b` in document order. */
export function precedes(a, b) {
  return Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}
