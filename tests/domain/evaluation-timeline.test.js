// EVAL's evaluation timeline in the shared domain module
// (src/domain/timeline.js): `buildEvaluationTimeline(evaluation, auditEvents)`
// and `TIMELINE_KINDS` (sub-slice 3a, area A3).
//
// Expected behavior comes from:
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md,
//     Evaluation Timeline Data (the TimelineEntry shape, the source and kind
//     table, the sort rule, no patient identifiers, labels left to UI), The
//     Evaluation Record (the history element shapes), Coaching Loop and
//     Administrator reopening;
//   - the SLA attempt element as src/domain/schemas/sla.js declares it
//     (ownershipHistory, closedAtIso, outcome, breachedAtIso, breach);
//   - the stored audit event as server/audit/audit-store.js builds it
//     (atIso, actorUserId, actorRole, actorNameSnapshot, action, entityType,
//     entityId, reason, changes, details);
//   - docs/research/slice3/decisions-3.md G43 (the module and its
//     `TIMELINE_KINDS` export) and G16 (UI-DS keys TIMELINE_KIND_LABELS by it).
//
// Contract choices where no design fixes the detail:
//   - The audit events passed in are the stored events of the one evaluation,
//     as queryAudit(repo, { entityType: 'evaluation', entityId }) returns
//     them; each action's event carries the same instant as the element the
//     action wrote, because both take the transaction's `now`.
//   - A key's middle segment is the ID of the element the entry comes from:
//     the evaluation ID for record-field entries, the AUD ID for audit-derived
//     entries, the attempt (or ownership entry) ID for SLA entries, and for a
//     joined entry the ID of either joined element.
//   - Entries from user actions carry the actor's name and role as the
//     action's audit event recorded them.
//   - A correction's version and its correction history entry are one entry,
//     of the correction's kind (`encounter_corrected`,
//     `care_navigator_corrected`): EVAL-TIMELINE-005 forbids a duplicate and
//     EVAL-TIMELINE-010 names those kinds.
//   - An unrepresented audit event is one `audit_event` entry keyed
//     `audit:<audit event ID>:recorded` with its `auditAction` (Evaluation
//     Timeline Data, Details of the derivation).
//   - A reopened entry carries the reopening's `destination` and the status
//     it set (the TimelineEntry shape lists `destination`).
//   - A rework entry stores `changedPaths` as diffEvaluationVersions entries
//     `{ path, from, to }`; the resubmitted timeline entry carries the paths
//     (as strings or `{ path }` objects) and never the values, which may hold
//     an MRN.
//
// Not asserted, because no design fixes it: the source names in keys, the
// relative order of `sla_closed` and a decision at the same instant, the
// actor of SLA entries that no user action wrote.
//
// Final location: tests/domain/evaluation-timeline.test.js (imports are
// relative to that location).
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { buildEvaluationTimeline, TIMELINE_KINDS } from '../../src/domain/timeline.js';

import {
  buildEvaluation,
  buildVersion,
  CN_ID,
  CN_OTHER_ID,
  deepFreeze,
  QA_LEAD_USER_ID,
  QAS_USER_ID,
  validContent,
} from '../helpers/server/eval-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';
import { buildAttempt, documentedBreach, poolOwner, userOwner } from '../helpers/server/sla-owner-fixtures.js';

// ---------------------------------------------------------------------------
// Actors, instants and texts

const ADMIN_USER_ID = `USR-${testUlid(603)}`;
const OPS_USER_ID = `USR-${testUlid(604)}`;
const OPS2_USER_ID = `USR-${testUlid(605)}`;

const ACTORS = Object.freeze({
  qas: { userId: QAS_USER_ID, role: 'qas', name: 'Test QAS One' },
  qaLead: { userId: QA_LEAD_USER_ID, role: 'qa_lead', name: 'Test QA Lead One' },
  admin: { userId: ADMIN_USER_ID, role: 'administrator', name: 'Test Admin One' },
  ops: { userId: OPS_USER_ID, role: 'ops_personnel', name: 'Test Ops One' },
  ops2: { userId: OPS2_USER_ID, role: 'ops_personnel', name: 'Test Ops Two' },
});
const SYSTEM = null;

const accountOf = (actor) => ({ id: actor.userId, name: actor.name });

/** An instant in October 2026 (UTC); 14:00Z is 10:00 in New York. */
function at(day, hour = 14, minute = 0) {
  return `2026-10-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
}
const plusHours = (iso, hours) => new Date(Date.parse(iso) + hours * 3_600_000).toISOString();

const RETURN_REASON = 'Add the evidence timestamp for the closing summary.';
const COACH_RETURN_REASON = 'Add the expected improvement before resubmitting.';
const REASSIGN_REASON = 'Coverage while the assignee is on leave.';
const DUPLICATE_REASON = 'Second call from the same caller on a different topic.';
const ACCEPT_COMMENT = 'Coaching covered the missed summary step.';
const REOPEN_REASON = 'Score disputed after the calibration review.';
const CLOSE_COMMENT = 'Meets the standard; no escalation needed.';
const ENCOUNTER_REASON = 'Encounter time was entered in the wrong hour.';
const NAVIGATOR_REASON = 'The call was handled by a different navigator.';
const DELETE_REASON = 'Deleted by the assigned QAS.';

/** The MRN strings the records below carry (eval-domain-fixtures content). */
const MRNS = ['TST-0042-7781', 'TST-0042-7718', 'TST-WORKING-COPY'];

/**
 * The resubmission's changed paths as the rework entry stores them
 * (diffEvaluationVersions entries): the rework corrected a mistyped MRN, so
 * the stored entry holds MRN values the timeline must not repeat.
 */
const REWORK_CHANGES = Object.freeze([
  { path: 'content.mrn', from: 'TST-0042-7781', to: 'TST-0042-7718' },
  { path: 'content.results.L3.evidenceTimestamp', from: null, to: '04:35' },
]);
const REWORK_PATHS = REWORK_CHANGES.map((change) => change.path);

/** Every kind the design's source table names. */
const DESIGN_KINDS = [
  'created',
  'sla_started',
  'submitted',
  'resubmitted',
  'corrected',
  'reopened',
  'closed_not_escalated',
  'returned_for_rework',
  'assigned_to_operations',
  'coaching_draft_saved',
  'coaching_submitted',
  'coaching_returned',
  'coaching_withdrawn',
  'coaching_accepted',
  'encounter_corrected',
  'care_navigator_corrected',
  'duplicate_acknowledged',
  'sla_opened',
  'sla_closed',
  'sla_reassigned',
  'sla_breached',
  'deleted',
  'restored',
];

const attId = (n) => `ATT-${testUlid(n)}`;
const hisId = (n) => `HIS-${testUlid(n)}`;
const verId = (n) => `VER-${testUlid(n)}`;
const audId = (n) => `AUD-${testUlid(n)}`;

// ---------------------------------------------------------------------------
// Builders

/**
 * An SLA attempt started at `startedAtIso` with a deadline 24 hours later.
 * `closed` is buildAttempt's closure ({ atIso, kind, reason, byUserId,
 * outcome, breach, breachDocumentationStatus }); a noncompliant one gets
 * `breachedAtIso` at the deadline.
 */
function attempt(n, stageType, startedAtIso, ownership, closed = null, extra = {}) {
  return buildAttempt({
    id: attId(n),
    stageType,
    ownership,
    startBasis: extra.startBasis ?? (stageType === 'qas_submission' ? 'first_save' : 'transition'),
    continuesAttemptId: extra.continuesAttemptId ?? null,
    chainRootAttemptId: extra.chainRootAttemptId ?? null,
    severity: 'meets_standard',
    timing: {
      startedAtIso,
      dueSoonAtIso: plusHours(startedAtIso, 12),
      deadlineIso: plusHours(startedAtIso, 24),
      followUpAtIso: plusHours(startedAtIso, 48),
    },
    closed,
  });
}

const completed = (atIso, reason, actor, outcome = 'compliant') => ({ atIso, kind: 'completed', reason, byUserId: actor.userId, outcome });
const owned = (actor, assignedAtIso, releasedAtIso = null) => [userOwner(accountOf(actor), { assignedAtIso, releasedAtIso })];
const pooled = (assignedAtIso, releasedAtIso = null) => [poolOwner({ assignedAtIso, releasedAtIso })];

function version(n, versionNumber, reasonKey, createdAtIso, actor) {
  return buildVersion(versionNumber, { id: verId(n), reasonKey, createdAtIso, createdByUserId: actor.userId, createdByRole: actor.role });
}

/** A stored audit event of the evaluation, as appendAuditEvent stores it. */
function auditEvent(n, evaluationId, action, atIso, actor, { reason = null, details = {}, changes } = {}) {
  const event = {
    id: audId(n),
    atIso,
    actorUserId: actor ? actor.userId : null,
    actorRole: actor ? actor.role : null,
    actorNameSnapshot: actor ? actor.name : 'System',
    source: actor ? 'api' : 'job',
    jobName: actor ? null : 'sla.scan',
    requestId: actor ? `req-${n}` : null,
    action: `evaluation.${action}`,
    entityType: 'evaluation',
    entityId: evaluationId,
    programCode: 'HAVEN',
    reason,
  };
  if (changes) event.changes = changes;
  event.details = details;
  return event;
}

const coachingFields = (deliveredDate) => ({
  notes: 'Reviewed the closing summary step with the navigator.',
  correctiveAction: 'Use the closing checklist on every call.',
  expectedImprovement: 'A summary before ending each call.',
  coachingDeliveredDate: deliveredDate,
  supportingNotes: null,
  careNavigatorResponse: { kind: 'acknowledged', comment: null },
});

/** The record fields every scenario shares, over eval-domain-fixtures' buildEvaluation. */
function baseRecord(id, fields) {
  return buildEvaluation({
    versionCount: 0,
    id,
    createdAtIso: at(5, 13),
    createdByUserId: QAS_USER_ID,
    qasUserId: QAS_USER_ID,
    qasNameSnapshot: ACTORS.qas.name,
    assignedQasUserId: QAS_USER_ID,
    assignedOpsUserId: null,
    opsAssigneeUserIds: [],
    encounterFirstEnteredAtIso: at(5, 13),
    submittedAtIso: null,
    closedAtIso: null,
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
    activeTime: [],
    ...fields,
  });
}

// ---------------------------------------------------------------------------
// Scenario A: a full cycle. Submitted with a duplicate acknowledgement,
// returned for rework, saved and resubmitted, assigned to Operations,
// coaching submitted and returned, the next coaching attempt reassigned,
// saved twice and submitted late (breached), then accepted.

const A_ID = 'EV-2001';
const A = Object.freeze({
  att: [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008].map(attId),
  v1: verId(1101),
  v2: verId(1102),
  d1: hisId(1201),
  d2: hisId(1202),
  rw1: hisId(1301),
  rw2: hisId(1302),
  c1: hisId(1401),
  c2: hisId(1402),
  closure: hisId(1501),
  dup: hisId(1601),
  reassignOwn: `OWN-${testUlid(1801)}`,
  aud: Object.fromEntries(
    [
      'created',
      'firstSave',
      'submitted',
      'returned',
      'reworkSave',
      'resubmitted',
      'assigned',
      'coachingSubmitted1',
      'coachingReturned',
      'reassigned',
      'coachingSave1',
      'coachingSave2',
      'breached',
      'coachingSubmitted2',
      'accepted',
    ].map((name, i) => [name, audId(1701 + i)]),
  ),
});

function fullCycle({ accepted = true } = {}) {
  const { qas, qaLead, admin, ops, ops2 } = ACTORS;
  const reassignedAt = at(12, 16);
  const att7Owners = [
    userOwner(accountOf(ops), { assignedAtIso: at(12), releasedAtIso: reassignedAt }),
    { ...userOwner(accountOf(ops2), { assignedAtIso: reassignedAt, releasedAtIso: at(14), reason: REASSIGN_REASON, assignedByUserId: admin.userId }), id: A.reassignOwn },
  ];
  const slaAttempts = [
    attempt(1001, 'qas_submission', at(5, 13, 5), owned(qas, at(5, 13, 5), at(5, 15)), completed(at(5, 15), 'submitted', qas)),
    attempt(1002, 'qa_lead_review', at(5, 15), pooled(at(5, 15), at(6)), completed(at(6), 'returned_for_rework', qaLead)),
    attempt(1003, 'qas_rework', at(6), owned(qas, at(6), at(7)), completed(at(7), 'resubmitted', qas)),
    attempt(1004, 'qa_lead_review', at(7), pooled(at(7), at(8)), completed(at(8), 'assigned_to_operations', qaLead)),
    attempt(1005, 'ops_coaching', at(8), owned(ops, at(8), at(9)), completed(at(9), 'coaching_submitted', ops)),
    attempt(1006, 'qa_lead_verification', at(9), pooled(at(9), at(12)), completed(at(12), 'coaching_returned', qaLead)),
    attempt(1007, 'ops_coaching', at(12), att7Owners, {
      ...completed(at(14), 'coaching_submitted', ops2, 'noncompliant'),
      breach: documentedBreach(ops2.userId, at(14)),
      breachDocumentationStatus: 'documented',
    }),
    attempt(1008, 'qa_lead_verification', at(14), pooled(at(14), accepted ? at(15) : null), accepted ? completed(at(15), 'coaching_accepted', qaLead) : null),
  ];

  const evaluation = baseRecord(A_ID, {
    encounterFirstEnteredAtIso: at(5, 13, 5),
    status: accepted ? 'closed' : 'coaching_delivered',
    submittedAtIso: at(5, 15),
    closedAtIso: accepted ? at(15) : null,
    assignedOpsUserId: accepted ? null : ops2.userId,
    opsAssigneeUserIds: [ops.userId, ops2.userId],
    currentVersionNumber: 2,
    versions: [version(1101, 1, 'submitted', at(5, 15), qas), { ...version(1102, 2, 'rework_resubmitted', at(7), qas), content: validContent({ mrn: 'TST-0042-7718' }) }],
    duplicateAcknowledgements: [
      { id: A.dup, matchedEvaluationIds: ['EV-1990'], reason: DUPLICATE_REASON, actorUserId: qas.userId, atIso: at(5, 15), versionNumber: 1 },
    ],
    reviewDecisions: [
      {
        id: A.d1,
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: at(6),
        decidedByUserId: qaLead.userId,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: A.att[1],
        returnReasonCodes: [{ code: 'RR-01', labelSnapshot: 'Scoring evidence missing', target: 'qas' }],
      },
      {
        id: A.d2,
        decision: 'assigned_to_operations',
        versionNumber: 2,
        decidedAtIso: at(8),
        decidedByUserId: qaLead.userId,
        comment: null,
        instructions: 'Review the closing summary step with the navigator.',
        assignedOpsUserId: ops.userId,
        completedAttemptId: A.att[3],
        returnReasonCodes: [],
      },
    ],
    reworkHistory: [
      {
        id: A.rw1,
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: RETURN_REASON,
        reworkTargets: ['content.results.L3'],
        returnedByUserId: qaLead.userId,
        returnedAtIso: at(6),
        returnedVersionNumber: 1,
        qasReworkAttemptId: A.att[2],
      },
      {
        id: A.rw2,
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: at(7),
        resubmittedByUserId: qas.userId,
        resubmittedVersionNumber: 2,
        scoreBefore: 94,
        scoreAfter: 94,
        classificationBefore: 'meets_standard',
        classificationAfter: 'meets_standard',
        effectiveSeverityBefore: 'meets_standard',
        effectiveSeverityAfter: 'meets_standard',
        changedPaths: REWORK_CHANGES.map((change) => ({ ...change })),
      },
    ],
    coachingHistory: [
      {
        id: A.c1,
        attemptNumber: 1,
        status: 'submitted',
        ...coachingFields('2026-10-09'),
        savedAtIso: null,
        submittedAtIso: at(9),
        submittedByUserId: ops.userId,
        endedKind: 'returned_to_operations',
        endedReason: COACH_RETURN_REASON,
        endedByUserId: qaLead.userId,
        endedAtIso: at(12),
      },
    ],
    coachingResponse: {
      id: A.c2,
      attemptNumber: 2,
      status: 'submitted',
      ...coachingFields('2026-10-13'),
      savedAtIso: at(13, 19),
      submittedAtIso: at(14),
      submittedByUserId: ops2.userId,
    },
    closure: accepted ? { id: A.closure, kind: 'coaching_accepted', atIso: at(15), byUserId: qaLead.userId, comment: ACCEPT_COMMENT } : null,
    slaAttempts,
  });

  const n = (name) => Object.keys(A.aud).indexOf(name) + 1701;
  const auditEvents = [
    auditEvent(n('created'), A_ID, 'created', at(5, 13), qas, { details: { openedAttemptId: null } }),
    auditEvent(n('firstSave'), A_ID, 'draft_saved', at(5, 13, 5), qas, { details: { openedAttemptId: A.att[0] } }),
    auditEvent(n('submitted'), A_ID, 'submitted', at(5, 15), qas, {
      details: {
        closedAttemptId: A.att[0],
        outcome: 'compliant',
        openedAttemptId: A.att[1],
        versionNumber: 1,
        duplicateAcknowledgement: { matchedEvaluationIds: ['EV-1990'], reason: DUPLICATE_REASON },
      },
    }),
    auditEvent(n('returned'), A_ID, 'returned_for_rework', at(6), qaLead, {
      reason: RETURN_REASON,
      changes: [{ field: 'status', from: 'submitted', to: 'returned' }],
      details: { closedAttemptId: A.att[1], outcome: 'compliant', openedAttemptId: A.att[2] },
    }),
    // A rework save that changed the MRN: the stored change keeps the field with null values.
    auditEvent(n('reworkSave'), A_ID, 'draft_saved', at(6, 20), qas, {
      changes: [{ field: 'content.mrn', from: null, to: null }],
      details: { closedAttemptId: null, outcome: null, openedAttemptId: null },
    }),
    auditEvent(n('resubmitted'), A_ID, 'resubmitted', at(7), qas, {
      details: { closedAttemptId: A.att[2], outcome: 'compliant', openedAttemptId: A.att[3], versionNumber: 2, changedPaths: [...REWORK_PATHS] },
    }),
    auditEvent(n('assigned'), A_ID, 'assigned_to_operations', at(8), qaLead, {
      changes: [{ field: 'status', from: 'submitted', to: 'assigned_ops' }],
      details: { closedAttemptId: A.att[3], outcome: 'compliant', openedAttemptId: A.att[4] },
    }),
    auditEvent(n('coachingSubmitted1'), A_ID, 'coaching_submitted', at(9), ops, {
      details: { closedAttemptId: A.att[4], outcome: 'compliant', openedAttemptId: A.att[5] },
    }),
    auditEvent(n('coachingReturned'), A_ID, 'coaching_returned', at(12), qaLead, {
      reason: COACH_RETURN_REASON,
      details: { closedAttemptId: A.att[5], outcome: 'compliant', openedAttemptId: A.att[6] },
    }),
    auditEvent(n('reassigned'), A_ID, 'sla_owner_reassigned', reassignedAt, admin, {
      reason: REASSIGN_REASON,
      changes: [{ field: 'ownerUserId', from: ops.userId, to: ops2.userId }],
      details: { attemptId: A.att[6], stageType: 'ops_coaching', ownershipEntryId: A.reassignOwn },
    }),
    auditEvent(n('coachingSave1'), A_ID, 'coaching_draft_saved', at(13, 15), ops2, { details: { closedAttemptId: null, outcome: null, openedAttemptId: null } }),
    auditEvent(n('coachingSave2'), A_ID, 'coaching_draft_saved', at(13, 19), ops2, { details: { closedAttemptId: null, outcome: null, openedAttemptId: null } }),
    auditEvent(n('breached'), A_ID, 'sla_breached', at(14), SYSTEM, {
      details: { attemptId: A.att[6], chainRootAttemptId: A.att[6], stageType: 'ops_coaching', deadlineIso: at(13), breachedAtIso: at(13) },
    }),
    auditEvent(n('coachingSubmitted2'), A_ID, 'coaching_submitted', at(14), ops2, {
      details: { closedAttemptId: A.att[6], outcome: 'noncompliant', openedAttemptId: A.att[7] },
    }),
  ];
  if (accepted) {
    auditEvents.push(
      auditEvent(n('accepted'), A_ID, 'coaching_accepted', at(15), qaLead, {
        changes: [{ field: 'status', from: 'coaching_delivered', to: 'closed' }],
        details: { closedAttemptId: A.att[7], outcome: 'compliant', openedAttemptId: null },
      }),
    );
  }
  return { evaluation, auditEvents };
}

// ---------------------------------------------------------------------------
// Scenario B: assigned to Operations, coaching submitted, then reopened by an
// Administrator to QAS Rework (the coaching attempt is withdrawn).

const B_ID = 'EV-2002';
const B = Object.freeze({
  att: [2001, 2002, 2003, 2004, 2005].map(attId),
  c1: hisId(2401),
  reopening: hisId(2501),
  rw1: hisId(2301),
  d1: hisId(2201),
  v2: verId(2102),
});

function reopenedToRework() {
  const { qas, qaLead, admin, ops } = ACTORS;
  const evaluation = baseRecord(B_ID, {
    status: 'returned',
    submittedAtIso: at(5, 15),
    assignedOpsUserId: null,
    opsAssigneeUserIds: [ops.userId],
    currentVersionNumber: 2,
    versions: [version(2101, 1, 'submitted', at(5, 15), qas), version(2102, 2, 'admin_reopened', at(8), admin)],
    reviewDecisions: [
      {
        id: B.d1,
        decision: 'assigned_to_operations',
        versionNumber: 1,
        decidedAtIso: at(6),
        decidedByUserId: qaLead.userId,
        comment: null,
        instructions: 'Coach the verification step.',
        assignedOpsUserId: ops.userId,
        completedAttemptId: B.att[1],
        returnReasonCodes: [],
      },
    ],
    coachingHistory: [
      {
        id: B.c1,
        attemptNumber: 1,
        status: 'submitted',
        ...coachingFields('2026-10-07'),
        savedAtIso: null,
        submittedAtIso: at(7),
        submittedByUserId: ops.userId,
        endedKind: 'administrative_reopening',
        endedReason: REOPEN_REASON,
        endedByUserId: admin.userId,
        endedAtIso: at(8),
      },
    ],
    administrativeReopenings: [
      {
        id: B.reopening,
        sequence: 1,
        reason: REOPEN_REASON,
        destination: 'qas_rework',
        actorUserId: admin.userId,
        reopenedAtIso: at(8),
        priorStatus: 'coaching_delivered',
        priorClosure: null,
        withdrawnAttemptId: B.att[3],
        openedAttemptId: B.att[4],
        createdVersionNumber: 2,
        withdrawnOpsUserId: ops.userId,
      },
    ],
    reworkHistory: [
      {
        id: B.rw1,
        kind: 'returned',
        round: 1,
        source: 'administrator_reopening',
        returnReason: REOPEN_REASON,
        reworkTargets: [],
        returnedByUserId: admin.userId,
        returnedAtIso: at(8),
        returnedVersionNumber: 2,
        qasReworkAttemptId: B.att[4],
      },
    ],
    slaAttempts: [
      attempt(2001, 'qas_submission', at(5, 13), owned(qas, at(5, 13), at(5, 15)), completed(at(5, 15), 'submitted', qas)),
      attempt(2002, 'qa_lead_review', at(5, 15), pooled(at(5, 15), at(6)), completed(at(6), 'assigned_to_operations', qaLead)),
      attempt(2003, 'ops_coaching', at(6), owned(ops, at(6), at(7)), completed(at(7), 'coaching_submitted', ops)),
      attempt(2004, 'qa_lead_verification', at(7), pooled(at(7), at(8)), {
        atIso: at(8),
        kind: 'withdrawn',
        reason: 'reopened_by_admin',
        byUserId: admin.userId,
        outcome: 'not_applicable',
      }),
      attempt(2005, 'qas_rework', at(8), owned(qas, at(8))),
    ],
  });
  const auditEvents = [
    auditEvent(2701, B_ID, 'created', at(5, 13), qas, { details: { openedAttemptId: B.att[0] } }),
    auditEvent(2702, B_ID, 'submitted', at(5, 15), qas, { details: { closedAttemptId: B.att[0], outcome: 'compliant', openedAttemptId: B.att[1], versionNumber: 1 } }),
    auditEvent(2703, B_ID, 'assigned_to_operations', at(6), qaLead, { details: { closedAttemptId: B.att[1], outcome: 'compliant', openedAttemptId: B.att[2] } }),
    auditEvent(2704, B_ID, 'coaching_submitted', at(7), ops, { details: { closedAttemptId: B.att[2], outcome: 'compliant', openedAttemptId: B.att[3] } }),
    auditEvent(2705, B_ID, 'reopened', at(8), admin, {
      reason: REOPEN_REASON,
      changes: [{ field: 'status', from: 'coaching_delivered', to: 'returned' }],
      details: { closedAttemptId: B.att[3], outcome: 'not_applicable', openedAttemptId: B.att[4], destination: 'qas_rework' },
    }),
  ];
  return { evaluation, auditEvents };
}

// ---------------------------------------------------------------------------
// Scenario C: closed not escalated, then an encounter date-time correction
// by a QA Lead and a Care Navigator correction by an Administrator.

const C_ID = 'EV-2003';
const C = Object.freeze({
  att: [3001, 3002].map(attId),
  d1: hisId(3201),
  closure: hisId(3501),
  enc: hisId(3601),
  nav: hisId(3602),
  v2: verId(3102),
  v3: verId(3103),
});

function closedThenCorrected() {
  const { qas, qaLead, admin } = ACTORS;
  const evaluation = baseRecord(C_ID, {
    status: 'closed',
    submittedAtIso: at(5, 15),
    closedAtIso: at(6),
    currentVersionNumber: 3,
    versions: [
      version(3101, 1, 'submitted', at(5, 15), qas),
      version(3102, 2, 'encounter_corrected', at(7), qaLead),
      version(3103, 3, 'care_navigator_corrected', at(8), admin),
    ],
    reviewDecisions: [
      {
        id: C.d1,
        decision: 'not_escalated',
        versionNumber: 1,
        decidedAtIso: at(6),
        decidedByUserId: qaLead.userId,
        comment: CLOSE_COMMENT,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: C.att[1],
        returnReasonCodes: [],
      },
    ],
    closure: { id: C.closure, kind: 'not_escalated', atIso: at(6), byUserId: qaLead.userId, comment: CLOSE_COMMENT },
    encounterCorrectionHistory: [
      {
        id: C.enc,
        priorLocal: '2026-10-02T09:30',
        correctedLocal: '2026-10-02T10:30',
        reason: ENCOUNTER_REASON,
        actorUserId: qaLead.userId,
        actorRole: 'qa_lead',
        correctedAtIso: at(7),
        workflowContext: 'correction',
        relatedVersionNumber: 2,
        priorTimeToSubmitBusinessHours: 10.7,
        recalculatedTimeToSubmitBusinessHours: 9.7,
      },
    ],
    careNavigatorCorrectionHistory: [
      {
        id: C.nav,
        fromCareNavigatorId: CN_ID,
        fromNameSnapshot: 'Test Navigator One',
        toCareNavigatorId: CN_OTHER_ID,
        toNameSnapshot: 'Test Navigator Two',
        reason: NAVIGATOR_REASON,
        actorUserId: admin.userId,
        actorRole: 'administrator',
        workflowContext: 'correction',
        atIso: at(8),
        relatedVersionNumber: 3,
      },
    ],
    slaAttempts: [
      attempt(3001, 'qas_submission', at(5, 13), owned(qas, at(5, 13), at(5, 15)), completed(at(5, 15), 'submitted', qas)),
      attempt(3002, 'qa_lead_review', at(5, 15), pooled(at(5, 15), at(6)), completed(at(6), 'closed_not_escalated', qaLead)),
    ],
  });
  const auditEvents = [
    auditEvent(3701, C_ID, 'created', at(5, 13), qas, { details: { openedAttemptId: C.att[0] } }),
    auditEvent(3702, C_ID, 'submitted', at(5, 15), qas, { details: { closedAttemptId: C.att[0], outcome: 'compliant', openedAttemptId: C.att[1], versionNumber: 1 } }),
    auditEvent(3703, C_ID, 'closed_not_escalated', at(6), qaLead, {
      changes: [{ field: 'status', from: 'submitted', to: 'closed' }],
      details: { closedAttemptId: C.att[1], outcome: 'compliant', openedAttemptId: null },
    }),
    auditEvent(3704, C_ID, 'encounter_corrected', at(7), qaLead, {
      reason: ENCOUNTER_REASON,
      changes: [{ field: 'content.encounterLocal', from: '2026-10-02T09:30', to: '2026-10-02T10:30' }],
      details: { versionNumber: 2 },
    }),
    auditEvent(3705, C_ID, 'care_navigator_corrected', at(8), admin, {
      reason: NAVIGATOR_REASON,
      changes: [{ field: 'content.careNavigatorId', from: CN_ID, to: CN_OTHER_ID }],
      details: { versionNumber: 3 },
    }),
  ];
  return { evaluation, auditEvents };
}

// ---------------------------------------------------------------------------
// Scenario D: a draft deleted by its QAS and restored the next day (the
// withdrawn qas_submission attempt continues).

const D_ID = 'EV-2004';
const D = Object.freeze({
  att: [4001, 4002].map(attId),
  aud: { created: audId(4701), firstSave: audId(4702), deleted: audId(4703), restored: audId(4704) },
});

function deletedAndRestored() {
  const { qas } = ACTORS;
  const evaluation = baseRecord(D_ID, {
    status: 'draft',
    encounterFirstEnteredAtIso: at(5, 13, 5),
    currentVersionNumber: 0,
    versions: [],
    validation: { counted: false, validatedVersionNumber: null, validatedAtIso: null, validatedByUserId: null, basis: null },
    deleted: null,
    slaAttempts: [
      attempt(4001, 'qas_submission', at(5, 13, 5), owned(qas, at(5, 13, 5), at(5, 17)), {
        atIso: at(5, 17),
        kind: 'withdrawn',
        reason: 'draft_deleted',
        byUserId: qas.userId,
        outcome: 'not_applicable',
      }),
      attempt(4002, 'qas_submission', at(6), owned(qas, at(6)), null, {
        startBasis: 'restore_continuation',
        continuesAttemptId: attId(4001),
        chainRootAttemptId: attId(4001),
      }),
    ],
  });
  const auditEvents = [
    auditEvent(4701, D_ID, 'created', at(5, 13), qas, { details: { openedAttemptId: null } }),
    auditEvent(4702, D_ID, 'draft_saved', at(5, 13, 5), qas, { details: { openedAttemptId: D.att[0] } }),
    auditEvent(4703, D_ID, 'deleted', at(5, 17), qas, { reason: DELETE_REASON, details: { closedAttemptId: D.att[0], outcome: 'not_applicable', openedAttemptId: null } }),
    auditEvent(4704, D_ID, 'restored', at(6), qas, {
      changes: [{ field: 'assignedQasUserId', from: qas.userId, to: qas.userId }],
      details: { closedAttemptId: null, outcome: null, openedAttemptId: D.att[1] },
    }),
  ];
  return { evaluation, auditEvents };
}

// ---------------------------------------------------------------------------
// Reading helpers

const SCENARIOS = Object.freeze({ fullCycle, reopenedToRework, closedThenCorrected, deletedAndRestored });

/** The scenario's timeline; every scenario has entries, so no loop below passes vacuously. */
function timelineOf(scenario) {
  const { evaluation, auditEvents } = scenario;
  const entries = buildEvaluationTimeline(evaluation, auditEvents);
  expect(entries.length).toBeGreaterThan(0);
  return entries;
}

const ofKind = (entries, kind) => entries.filter((e) => e.kind === kind);
const segmentsOf = (key) => key.split(':');
const elementIdOf = (entry) => segmentsOf(entry.key)[1];
const keysWith = (entries, id) => entries.filter((e) => elementIdOf(e) === id);

function only(entries, kind, predicate = () => true) {
  const found = ofKind(entries, kind).filter(predicate);
  expect(found, `exactly one ${kind} entry`).toHaveLength(1);
  return found[0];
}

function countByKind(entries) {
  const counts = {};
  for (const e of entries) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  return counts;
}

function indexOf(entries, predicate) {
  const i = entries.findIndex(predicate);
  expect(i).toBeGreaterThanOrEqual(0);
  return i;
}

/** Every object key at any depth of a value. */
function keysDeep(value, out = []) {
  if (Array.isArray(value)) value.forEach((item) => keysDeep(item, out));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.push(key);
      keysDeep(child, out);
    }
  }
  return out;
}

function expectActor(entry, actor) {
  expect(entry.actorUserId).toBe(actor.userId);
  expect(entry.actorNameSnapshot).toBe(actor.name);
  expect(entry.actorRole).toBe(actor.role);
}

// ---------------------------------------------------------------------------

describe('buildEvaluationTimeline: a read-only derivation', () => {
  // @spec EVAL-TIMELINE-001
  it('returns an array of entries without changing the evaluation or the audit events it reads', () => {
    for (const build of Object.values(SCENARIOS)) {
      const plain = timelineOf(build());
      const frozen = build();
      deepFreeze(frozen.evaluation);
      deepFreeze(frozen.auditEvents);
      const before = structuredClone(frozen);
      let fromFrozen;
      expect(() => {
        fromFrozen = buildEvaluationTimeline(frozen.evaluation, frozen.auditEvents);
      }).not.toThrow();
      expect(Array.isArray(fromFrozen)).toBe(true);
      expect(fromFrozen.length).toBeGreaterThan(0);
      expect(fromFrozen).toEqual(plain);
      expect(frozen).toEqual(before);
    }
  });

  // @spec EVAL-TIMELINE-001, EVAL-TIMELINE-013
  it('gives the same entries in the same order whatever the order of the audit events passed in', () => {
    for (const build of Object.values(SCENARIOS)) {
      const scenario = build();
      const forward = timelineOf(scenario);
      const reversed = buildEvaluationTimeline(scenario.evaluation, [...scenario.auditEvents].reverse());
      expect(reversed).toEqual(forward);
    }
  });
});

describe('entry keys', () => {
  // @spec EVAL-TIMELINE-002
  it('gives every entry a unique key of the form <source>:<element id>:<phase>', () => {
    for (const build of Object.values(SCENARIOS)) {
      const entries = timelineOf(build());
      for (const entry of entries) {
        expect(entry.key).toMatch(/^[^:\s]+:[^:\s]+:[^:\s]+$/);
      }
      expect(new Set(entries.map((e) => e.key)).size).toBe(entries.length);
    }
  });

  // @spec EVAL-TIMELINE-002
  it('names the element each entry comes from in the middle segment', () => {
    const entries = timelineOf(fullCycle());
    expect(elementIdOf(only(entries, 'created'))).toBe(A_ID);
    expect(elementIdOf(only(entries, 'sla_started'))).toBe(A_ID);
    expect(elementIdOf(only(entries, 'submitted'))).toBe(A.v1);
    expect([A.v2, A.rw2]).toContain(elementIdOf(only(entries, 'resubmitted')));
    expect([A.d1, A.rw1]).toContain(elementIdOf(only(entries, 'returned_for_rework')));
    expect(elementIdOf(only(entries, 'assigned_to_operations'))).toBe(A.d2);
    expect(elementIdOf(only(entries, 'duplicate_acknowledged'))).toBe(A.dup);
    expect(ofKind(entries, 'coaching_submitted').map(elementIdOf).sort()).toEqual([A.c1, A.c2].sort());
    expect(elementIdOf(only(entries, 'coaching_returned'))).toBe(A.c1);
    expect(elementIdOf(only(entries, 'coaching_draft_saved'))).toBe(A.c2);
    expect([A.closure, A.c2]).toContain(elementIdOf(only(entries, 'coaching_accepted')));
    expect([A.att[6], A.reassignOwn]).toContain(elementIdOf(only(entries, 'sla_reassigned')));
    expect(elementIdOf(only(entries, 'sla_breached'))).toBe(A.att[6]);
    for (const id of A.att) {
      expect(elementIdOf(only(entries, 'sla_opened', (e) => e.attemptId === id))).toBe(id);
      expect(elementIdOf(only(entries, 'sla_closed', (e) => e.attemptId === id))).toBe(id);
    }
    const restored = timelineOf(deletedAndRestored());
    expect(elementIdOf(only(restored, 'deleted'))).toBe(D.aud.deleted);
    expect(elementIdOf(only(restored, 'restored'))).toBe(D.aud.restored);
  });

  // @spec EVAL-TIMELINE-002
  it('separates the phases of one element: an attempt opened and closed has two keys', () => {
    const entries = timelineOf(fullCycle());
    const opened = only(entries, 'sla_opened', (e) => e.attemptId === A.att[0]);
    const closed = only(entries, 'sla_closed', (e) => e.attemptId === A.att[0]);
    expect(segmentsOf(opened.key)[1]).toBe(segmentsOf(closed.key)[1]);
    expect(segmentsOf(opened.key)[2]).not.toBe(segmentsOf(closed.key)[2]);
  });

  // @spec EVAL-TIMELINE-002
  it('keeps every key stable when the record moves on: the keys before the acceptance are all still there after it', () => {
    const before = timelineOf(fullCycle({ accepted: false }));
    const after = timelineOf(fullCycle({ accepted: true }));
    const afterByKey = new Map(after.map((e) => [e.key, e]));
    for (const entry of before) {
      expect(afterByKey.has(entry.key), entry.key).toBe(true);
      expect(afterByKey.get(entry.key).kind).toBe(entry.kind);
      expect(afterByKey.get(entry.key).atIso).toBe(entry.atIso);
    }
    expect(after.length).toBeGreaterThan(before.length);
  });
});

describe('entry fields', () => {
  // @spec EVAL-TIMELINE-003
  it('gives every entry atIso, kind, actorUserId, actorNameSnapshot and actorRole', () => {
    for (const build of Object.values(SCENARIOS)) {
      for (const entry of timelineOf(build())) {
        expect(entry.atIso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        expect(typeof entry.kind).toBe('string');
        expect(entry).toHaveProperty('actorUserId');
        expect(entry).toHaveProperty('actorNameSnapshot');
        expect(entry).toHaveProperty('actorRole');
      }
    }
  });

  // @spec EVAL-TIMELINE-003
  it('names the acting user of each user action with the name and role its audit event recorded', () => {
    const { qas, qaLead, admin, ops, ops2 } = ACTORS;
    const entries = timelineOf(fullCycle());
    expectActor(only(entries, 'created'), qas);
    expectActor(only(entries, 'submitted'), qas);
    expectActor(only(entries, 'returned_for_rework'), qaLead);
    expectActor(only(entries, 'resubmitted'), qas);
    expectActor(only(entries, 'assigned_to_operations'), qaLead);
    expectActor(only(entries, 'coaching_submitted', (e) => e.atIso === at(9)), ops);
    expectActor(only(entries, 'coaching_submitted', (e) => e.atIso === at(14)), ops2);
    expectActor(only(entries, 'coaching_returned'), qaLead);
    expectActor(only(entries, 'coaching_draft_saved'), ops2);
    expectActor(only(entries, 'sla_reassigned'), admin);
    expectActor(only(entries, 'coaching_accepted'), qaLead);
    expectActor(only(entries, 'duplicate_acknowledged'), qas);
    expectActor(only(timelineOf(reopenedToRework()), 'reopened'), admin);
    const corrected = timelineOf(closedThenCorrected());
    expectActor(only(corrected, 'closed_not_escalated'), qaLead);
    expectActor(only(corrected, 'encounter_corrected'), qaLead);
    expectActor(only(corrected, 'care_navigator_corrected'), admin);
  });

  // @spec EVAL-TIMELINE-003
  it('carries the version number and the status after on version and decision entries', () => {
    const entries = timelineOf(fullCycle());
    expect(only(entries, 'submitted')).toMatchObject({ versionNumber: 1, statusAfter: 'submitted' });
    expect(only(entries, 'returned_for_rework')).toMatchObject({ versionNumber: 1, statusAfter: 'returned' });
    expect(only(entries, 'resubmitted')).toMatchObject({ versionNumber: 2, statusAfter: 'submitted' });
    expect(only(entries, 'assigned_to_operations')).toMatchObject({ versionNumber: 2, statusAfter: 'assigned_ops' });
    expect(only(entries, 'coaching_submitted', (e) => e.atIso === at(9))).toMatchObject({ statusAfter: 'coaching_delivered' });
    expect(only(entries, 'coaching_returned')).toMatchObject({ statusAfter: 'assigned_ops' });
    expect(only(entries, 'coaching_accepted')).toMatchObject({ statusAfter: 'closed' });
    expect(only(timelineOf(closedThenCorrected()), 'closed_not_escalated')).toMatchObject({ versionNumber: 1, statusAfter: 'closed' });
  });

  // @spec EVAL-TIMELINE-003
  it('carries the reason of returns, coaching returns, duplicates, reopenings, corrections and closure comments', () => {
    const entries = timelineOf(fullCycle());
    expect(only(entries, 'returned_for_rework').reason).toBe(RETURN_REASON);
    expect(only(entries, 'coaching_returned').reason).toBe(COACH_RETURN_REASON);
    expect(only(entries, 'duplicate_acknowledged').reason).toBe(DUPLICATE_REASON);
    expect(only(entries, 'coaching_accepted').reason).toBe(ACCEPT_COMMENT);
    expect(only(timelineOf(reopenedToRework()), 'reopened').reason).toBe(REOPEN_REASON);
    const corrected = timelineOf(closedThenCorrected());
    expect(only(corrected, 'closed_not_escalated').reason).toBe(CLOSE_COMMENT);
    expect(only(corrected, 'encounter_corrected').reason).toBe(ENCOUNTER_REASON);
    expect(only(corrected, 'care_navigator_corrected').reason).toBe(NAVIGATOR_REASON);
  });

  // @spec EVAL-TIMELINE-003
  it('carries the stage and attempt on SLA entries, and the outcome and breach category on a closed attempt', () => {
    const entries = timelineOf(fullCycle());
    const evaluation = fullCycle().evaluation;
    for (const attemptRecord of evaluation.slaAttempts) {
      expect(only(entries, 'sla_opened', (e) => e.attemptId === attemptRecord.id)).toMatchObject({
        atIso: attemptRecord.startedAtIso,
        stageType: attemptRecord.stageType,
      });
    }
    expect(only(entries, 'sla_closed', (e) => e.attemptId === A.att[0])).toMatchObject({
      atIso: at(5, 15),
      stageType: 'qas_submission',
      outcome: 'compliant',
    });
    expect(only(entries, 'sla_closed', (e) => e.attemptId === A.att[6])).toMatchObject({
      atIso: at(14),
      stageType: 'ops_coaching',
      outcome: 'noncompliant',
      breachCategoryLabelSnapshot: 'Workload',
    });
  });
});

describe('sources of the entries', () => {
  // @spec EVAL-TIMELINE-004
  it('derives created from the record creation and sla_started from the first encounter save', () => {
    const entries = timelineOf(fullCycle());
    const created = only(entries, 'created');
    expect(created.atIso).toBe(at(5, 13));
    expect(created.actorUserId).toBe(QAS_USER_ID);
    expect(only(entries, 'sla_started').atIso).toBe(at(5, 13, 5));
  });

  // @spec EVAL-TIMELINE-005
  it('derives one entry per submission and resubmission version, joined with its history and not duplicated', () => {
    const entries = timelineOf(fullCycle());
    expect(only(entries, 'submitted')).toMatchObject({ atIso: at(5, 15), versionNumber: 1 });
    expect(only(entries, 'resubmitted')).toMatchObject({ atIso: at(7), versionNumber: 2 });
    expect(entries.filter((e) => e.versionNumber === 2 && e.atIso === at(7))).toHaveLength(1);
    expect(ofKind(entries, 'corrected')).toHaveLength(0);
  });

  // @spec EVAL-TIMELINE-005, EVAL-TIMELINE-010
  it('joins each correction version with its correction history entry into one entry of the correction kind', () => {
    const entries = timelineOf(closedThenCorrected());
    expect(only(entries, 'encounter_corrected')).toMatchObject({ atIso: at(7), versionNumber: 2, reason: ENCOUNTER_REASON });
    expect(only(entries, 'care_navigator_corrected')).toMatchObject({ atIso: at(8), versionNumber: 3, reason: NAVIGATOR_REASON });
    expect(entries.filter((e) => e.versionNumber === 2 && e.atIso === at(7))).toHaveLength(1);
    expect(entries.filter((e) => e.versionNumber === 3 && e.atIso === at(8))).toHaveLength(1);
    expect(ofKind(entries, 'corrected')).toHaveLength(0);
  });

  // @spec EVAL-TIMELINE-005
  it('derives corrected from a correction version that no correction history entry joins', () => {
    const scenario = closedThenCorrected();
    const evaluation = { ...scenario.evaluation, careNavigatorCorrectionHistory: [] };
    const entries = timelineOf({ ...scenario, evaluation });
    const v3 = evaluation.versions.find((v) => v.versionNumber === 3);
    expect(only(entries, 'corrected')).toMatchObject({ key: `version:${v3.id}:corrected`, versionNumber: 3, atIso: at(8) });
    expect(ofKind(entries, 'care_navigator_corrected')).toHaveLength(0);
    expect(only(entries, 'encounter_corrected')).toMatchObject({ versionNumber: 2, atIso: at(7) });
  });

  // @spec EVAL-TIMELINE-010
  it('derives encounter_corrected and care_navigator_corrected from qas_rework correction entries a resubmission wrote, next to the one resubmitted entry', () => {
    const scenario = fullCycle();
    const encId = hisId(1901);
    const navId = hisId(1902);
    const evaluation = {
      ...scenario.evaluation,
      encounterCorrectionHistory: [
        {
          id: encId,
          priorLocal: '2026-10-02T09:30',
          correctedLocal: '2026-10-02T10:30',
          reason: RETURN_REASON,
          actorUserId: QAS_USER_ID,
          actorRole: 'qas',
          correctedAtIso: at(7),
          workflowContext: 'qas_rework',
          relatedVersionNumber: 2,
          priorTimeToSubmitBusinessHours: 10.7,
          recalculatedTimeToSubmitBusinessHours: 9.7,
        },
      ],
      careNavigatorCorrectionHistory: [
        {
          id: navId,
          fromCareNavigatorId: CN_ID,
          fromNameSnapshot: 'Test Navigator One',
          toCareNavigatorId: CN_OTHER_ID,
          toNameSnapshot: 'Test Navigator Two',
          reason: RETURN_REASON,
          actorUserId: QAS_USER_ID,
          actorRole: 'qas',
          workflowContext: 'qas_rework',
          atIso: at(7),
          relatedVersionNumber: 2,
        },
      ],
    };
    const entries = timelineOf({ ...scenario, evaluation });
    expect(only(entries, 'encounter_corrected')).toMatchObject({ key: `correction:${encId}:corrected`, atIso: at(7), reason: RETURN_REASON, versionNumber: 2 });
    expect(only(entries, 'care_navigator_corrected')).toMatchObject({ key: `correction:${navId}:corrected`, atIso: at(7), reason: RETURN_REASON, versionNumber: 2 });
    expect(only(entries, 'resubmitted')).toMatchObject({ atIso: at(7), versionNumber: 2 });
    expect(ofKind(entries, 'corrected')).toHaveLength(0);
  });

  // @spec EVAL-TIMELINE-005, EVAL-TIMELINE-009
  it('derives one reopened entry from the reopening version and its reopening, with the reason and the destination', () => {
    const entries = timelineOf(reopenedToRework());
    const reopened = only(entries, 'reopened');
    expect(reopened).toMatchObject({ atIso: at(8), versionNumber: 2, reason: REOPEN_REASON });
    expect(reopened).toMatchObject({ destination: 'qas_rework', statusAfter: 'returned' });
    expect([B.v2, B.reopening]).toContain(elementIdOf(reopened));
    expect(entries.filter((e) => e.versionNumber === 2 && e.atIso === at(8))).toHaveLength(1);
  });

  // @spec EVAL-TIMELINE-006
  it('derives closed_not_escalated, returned_for_rework and assigned_to_operations from the review decisions', () => {
    const full = timelineOf(fullCycle());
    expect(only(full, 'returned_for_rework').atIso).toBe(at(6));
    expect(only(full, 'assigned_to_operations').atIso).toBe(at(8));
    const corrected = timelineOf(closedThenCorrected());
    // The decision and the closure it set are one entry.
    expect(only(corrected, 'closed_not_escalated').atIso).toBe(at(6));
    expect(only(timelineOf(reopenedToRework()), 'assigned_to_operations').atIso).toBe(at(6));
  });

  // @spec EVAL-TIMELINE-007
  it('joins the returned rework entry to its return decision and the resubmitted rework entry, with its changedPaths, to its resubmission', () => {
    const entries = timelineOf(fullCycle());
    expect(ofKind(entries, 'returned_for_rework')).toHaveLength(1);
    expect(ofKind(entries, 'resubmitted')).toHaveLength(1);
    expect(entries.filter((e) => e.atIso === at(6) && !e.kind.startsWith('sla_'))).toHaveLength(1);
    // The paths are joined; whether as strings or as { path } objects is not fixed, and no MRN value travels (EVAL-TIMELINE-014).
    const joined = only(entries, 'resubmitted').changedPaths;
    expect(joined.map((p) => (typeof p === 'string' ? p : p.path))).toEqual(REWORK_PATHS);
    expect(keysWith(entries, A.rw1).length + keysWith(entries, A.d1).length).toBe(1);
    expect(keysWith(entries, A.rw2).length + keysWith(entries, A.v2).length).toBe(1);
  });

  // @spec EVAL-TIMELINE-007
  it('joins a returned rework entry written by an Administrator reopening to the reopened entry', () => {
    const entries = timelineOf(reopenedToRework());
    expect(ofKind(entries, 'returned_for_rework')).toHaveLength(0);
    expect(entries.filter((e) => e.atIso === at(8) && !e.kind.startsWith('sla_') && e.kind !== 'coaching_withdrawn')).toHaveLength(1);
    expect(keysWith(entries, B.rw1).length + keysWith(entries, B.v2).length + keysWith(entries, B.reopening).length).toBe(1);
  });

  // @spec EVAL-TIMELINE-008
  it('derives coaching_submitted per coaching attempt, coaching_returned from the history and coaching_accepted from the closure', () => {
    const entries = timelineOf(fullCycle());
    expect(ofKind(entries, 'coaching_submitted').map((e) => e.atIso).sort()).toEqual([at(9), at(14)]);
    expect(only(entries, 'coaching_returned')).toMatchObject({ atIso: at(12), reason: COACH_RETURN_REASON });
    expect(only(entries, 'coaching_accepted')).toMatchObject({ atIso: at(15), reason: ACCEPT_COMMENT });
  });

  // @spec EVAL-TIMELINE-008, EVAL-TIMELINE-012
  it('shows only the latest coaching draft save, at the current response savedAtIso, even with an audit event per save', () => {
    const entries = timelineOf(fullCycle());
    expect(only(entries, 'coaching_draft_saved').atIso).toBe(at(13, 19));
    expect(entries.some((e) => e.atIso === at(13, 15))).toBe(false);
    expect(entries.some((e) => elementIdOf(e) === A.aud.coachingSave1)).toBe(false);
  });

  // @spec EVAL-TIMELINE-008
  it('derives coaching_withdrawn for a coaching attempt an Administrator reopening ended', () => {
    const entries = timelineOf(reopenedToRework());
    const withdrawn = only(entries, 'coaching_withdrawn');
    expect(withdrawn.atIso).toBe(at(8));
    expect(elementIdOf(withdrawn)).toBe(B.c1);
    expect(only(entries, 'coaching_submitted').atIso).toBe(at(7));
    expect(ofKind(entries, 'coaching_returned')).toHaveLength(0);
  });

  // @spec EVAL-TIMELINE-010
  it('derives duplicate_acknowledged from the duplicate acknowledgements', () => {
    const entries = timelineOf(fullCycle());
    expect(only(entries, 'duplicate_acknowledged')).toMatchObject({ atIso: at(5, 15), versionNumber: 1, reason: DUPLICATE_REASON });
  });

  // @spec EVAL-TIMELINE-011
  it('derives sla_opened and sla_closed for every attempt and no sla_closed for the open one', () => {
    const entries = timelineOf(reopenedToRework());
    for (const id of B.att) expect(ofKind(entries, 'sla_opened').filter((e) => e.attemptId === id)).toHaveLength(1);
    for (const id of B.att.slice(0, 4)) expect(ofKind(entries, 'sla_closed').filter((e) => e.attemptId === id)).toHaveLength(1);
    expect(ofKind(entries, 'sla_closed').filter((e) => e.attemptId === B.att[4])).toHaveLength(0);
    expect(only(entries, 'sla_closed', (e) => e.attemptId === B.att[3])).toMatchObject({ atIso: at(8), outcome: 'not_applicable' });
  });

  // @spec EVAL-TIMELINE-011
  it('derives sla_reassigned from the ownership history with the reassigning user and reason', () => {
    const entries = timelineOf(fullCycle());
    expect(only(entries, 'sla_reassigned')).toMatchObject({
      atIso: at(12, 16),
      attemptId: A.att[6],
      stageType: 'ops_coaching',
      actorUserId: ADMIN_USER_ID,
      reason: REASSIGN_REASON,
    });
  });

  // @spec EVAL-TIMELINE-017
  it('gives sla_reassigned the new owner of its ownership entry: kind, user ID, role and name snapshot', () => {
    const scenario = fullCycle();
    const owner = scenario.evaluation.slaAttempts.flatMap((a) => a.ownershipHistory).find((o) => o.id === A.reassignOwn);
    expect(only(timelineOf(scenario), 'sla_reassigned').newOwner).toEqual({
      ownerKind: owner.ownerKind,
      ownerUserId: owner.ownerUserId,
      ownerRole: owner.ownerRole,
      ownerNameSnapshot: owner.ownerNameSnapshot,
    });
    expect(owner.ownerUserId).toBe(ACTORS.ops2.userId);
  });

  // @spec EVAL-TIMELINE-011, EVAL-TIMELINE-012
  it('derives sla_breached at the attempt breachedAtIso, not at the time the breach audit event was written', () => {
    const entries = timelineOf(fullCycle());
    expect(only(entries, 'sla_breached')).toMatchObject({ atIso: at(13), attemptId: A.att[6], stageType: 'ops_coaching' });
    expect(entries.some((e) => elementIdOf(e) === A.aud.breached)).toBe(false);
  });

  // @spec EVAL-TIMELINE-012
  it('derives deleted and restored from the audit events of the evaluation', () => {
    const entries = timelineOf(deletedAndRestored());
    expect(only(entries, 'deleted')).toMatchObject({ atIso: at(5, 17), actorUserId: QAS_USER_ID });
    expect(only(entries, 'restored')).toMatchObject({ atIso: at(6), actorUserId: QAS_USER_ID });
  });

  // @spec EVAL-TIMELINE-012
  it('adds one entry for each audit event no other source represents, and none for an event another source represents', () => {
    const scenario = fullCycle();
    const entries = timelineOf(scenario);
    const unrepresented = [A.aud.firstSave, A.aud.reworkSave];
    for (const id of unrepresented) {
      const event = scenario.auditEvents.find((e) => e.id === id);
      const fromEvent = keysWith(entries, id);
      expect(fromEvent).toHaveLength(1);
      expect(fromEvent[0]).toMatchObject({ atIso: event.atIso, actorUserId: QAS_USER_ID, actorRole: 'qas', actorNameSnapshot: ACTORS.qas.name });
      expect(fromEvent[0]).toMatchObject({ key: `audit:${id}:recorded`, kind: 'audit_event', auditAction: event.action });
    }
    for (const event of scenario.auditEvents) {
      if (unrepresented.includes(event.id)) continue;
      expect(keysWith(entries, event.id), event.action).toHaveLength(0);
    }
  });

  // @spec EVAL-TIMELINE-012
  it('makes an evaluation.sla_breached event on an attempt without breachedAtIso an audit_event entry, not an sla_breached entry', () => {
    const scenario = fullCycle({ accepted: false });
    const open = scenario.evaluation.slaAttempts.find((a) => a.id === A.att[7]);
    expect(open.breachedAtIso ?? null).toBeNull();
    const event = auditEvent(1799, A_ID, 'sla_breached', at(16), SYSTEM, {
      details: { attemptId: A.att[7], chainRootAttemptId: A.att[7], stageType: 'qa_lead_verification', deadlineIso: plusHours(at(14), 24) },
    });
    const entries = timelineOf({ ...scenario, auditEvents: [...scenario.auditEvents, event] });
    expect(only(entries, 'audit_event', (e) => elementIdOf(e) === event.id)).toMatchObject({
      key: `audit:${event.id}:recorded`,
      atIso: at(16),
      auditAction: 'evaluation.sla_breached',
    });
    expect(ofKind(entries, 'sla_breached').filter((e) => e.attemptId === A.att[7])).toHaveLength(0);
    expect(only(entries, 'sla_breached')).toMatchObject({ attemptId: A.att[6] });
  });

  // @spec EVAL-TIMELINE-004, EVAL-TIMELINE-005, EVAL-TIMELINE-006, EVAL-TIMELINE-008, EVAL-TIMELINE-010, EVAL-TIMELINE-011, EVAL-TIMELINE-012
  it('produces each event exactly once across all sources', () => {
    const full = countByKind(timelineOf(fullCycle()));
    expect(full).toMatchObject({
      created: 1,
      sla_started: 1,
      submitted: 1,
      duplicate_acknowledged: 1,
      returned_for_rework: 1,
      resubmitted: 1,
      assigned_to_operations: 1,
      coaching_submitted: 2,
      coaching_returned: 1,
      coaching_draft_saved: 1,
      coaching_accepted: 1,
      sla_reassigned: 1,
      sla_breached: 1,
      sla_opened: 8,
      sla_closed: 8,
    });
    // 30 entries from the record plus the two draft saves only the audit trail holds.
    expect(timelineOf(fullCycle())).toHaveLength(32);
    for (const kind of ['closed_not_escalated', 'reopened', 'coaching_withdrawn', 'corrected', 'deleted', 'restored']) {
      expect(full[kind] ?? 0, kind).toBe(0);
    }
    expect(timelineOf(reopenedToRework())).toHaveLength(16);
    expect(timelineOf(closedThenCorrected())).toHaveLength(10);
    expect(timelineOf(deletedAndRestored())).toHaveLength(8);
  });
});

describe('order', () => {
  // @spec EVAL-TIMELINE-013
  it('sorts entries by atIso', () => {
    for (const build of Object.values(SCENARIOS)) {
      const times = timelineOf(build()).map((e) => Date.parse(e.atIso));
      expect(times).toEqual([...times].sort((x, y) => x - y));
    }
  });

  // @spec EVAL-TIMELINE-013, EVAL-TIMELINE-015
  it('breaks a tie on atIso by the TIMELINE_KINDS order, then by key', () => {
    for (const build of Object.values(SCENARIOS)) {
      const entries = timelineOf(build());
      for (let i = 1; i < entries.length; i += 1) {
        const [prev, next] = [entries[i - 1], entries[i]];
        if (prev.atIso !== next.atIso) continue;
        const [rp, rn] = [TIMELINE_KINDS.indexOf(prev.kind), TIMELINE_KINDS.indexOf(next.kind)];
        expect(rp, `${prev.key} before ${next.key}`).toBeLessThanOrEqual(rn);
        if (rp === rn) expect(prev.key < next.key, `${prev.key} before ${next.key}`).toBe(true);
      }
    }
  });

  // @spec EVAL-TIMELINE-013
  it('puts a decision before the SLA attempt it opens at the same instant', () => {
    const entries = timelineOf(fullCycle());
    const opened = (id) => indexOf(entries, (e) => e.kind === 'sla_opened' && e.attemptId === id);
    expect(indexOf(entries, (e) => e.kind === 'submitted')).toBeLessThan(opened(A.att[1]));
    expect(indexOf(entries, (e) => e.kind === 'returned_for_rework')).toBeLessThan(opened(A.att[2]));
    expect(indexOf(entries, (e) => e.kind === 'resubmitted')).toBeLessThan(opened(A.att[3]));
    expect(indexOf(entries, (e) => e.kind === 'assigned_to_operations')).toBeLessThan(opened(A.att[4]));
    expect(indexOf(entries, (e) => e.kind === 'coaching_returned')).toBeLessThan(opened(A.att[6]));
    const reopened = timelineOf(reopenedToRework());
    expect(indexOf(reopened, (e) => e.kind === 'reopened')).toBeLessThan(
      indexOf(reopened, (e) => e.kind === 'sla_opened' && e.attemptId === B.att[4]),
    );
  });
});

describe('content rules', () => {
  // @spec EVAL-TIMELINE-014
  it('never includes a patient identifier in any entry', () => {
    for (const build of Object.values(SCENARIOS)) {
      const entries = timelineOf(build());
      const text = JSON.stringify(entries);
      for (const mrn of MRNS) expect(text).not.toContain(mrn);
      expect(keysDeep(entries).filter((key) => /mrn|patient|medical[\s_.-]*record/i.test(key))).toEqual([]);
      expect(keysDeep(entries)).not.toContain('content');
    }
  });

  // @spec EVAL-TIMELINE-015
  it('exports TIMELINE_KINDS: one snake_case key per kind, covering every kind of the design', () => {
    expect(Array.isArray(TIMELINE_KINDS)).toBe(true);
    expect(new Set(TIMELINE_KINDS).size).toBe(TIMELINE_KINDS.length);
    for (const kind of TIMELINE_KINDS) expect(kind).toMatch(/^[a-z]+(_[a-z]+)*$/);
    for (const kind of DESIGN_KINDS) expect(TIMELINE_KINDS).toContain(kind);
    expect(Object.isFrozen(TIMELINE_KINDS)).toBe(true);
    // The design's kinds plus audit_event, in the fixed tie-break order (Evaluation Timeline Data).
    expect(TIMELINE_KINDS).toEqual([
      'created',
      'audit_event',
      'sla_started',
      'submitted',
      'resubmitted',
      'corrected',
      'encounter_corrected',
      'care_navigator_corrected',
      'reopened',
      'duplicate_acknowledged',
      'closed_not_escalated',
      'returned_for_rework',
      'assigned_to_operations',
      'coaching_draft_saved',
      'coaching_submitted',
      'coaching_returned',
      'coaching_withdrawn',
      'coaching_accepted',
      'deleted',
      'restored',
      'sla_breached',
      'sla_closed',
      'sla_reassigned',
      'sla_opened',
    ]);
  });

  // @spec EVAL-TIMELINE-015
  it('carries kind keys only and no display label on any entry', () => {
    for (const build of Object.values(SCENARIOS)) {
      for (const entry of timelineOf(build())) {
        expect(TIMELINE_KINDS).toContain(entry.kind);
        for (const labelKey of ['label', 'kindLabel', 'title', 'text', 'description', 'message', 'statusLabel', 'roleLabel']) {
          expect(entry, `${entry.key} ${labelKey}`).not.toHaveProperty(labelKey);
        }
      }
    }
  });
});

describe('the reopening reason in its timeline entry', () => {
  // @spec EVAL-REOPEN-013
  it('shows the Administrator reopening reason in the reopening entry (timeline half; the comparison label, rework banner, audit history and print view land in later slices)', () => {
    const reopened = only(timelineOf(reopenedToRework()), 'reopened');
    expect(reopened.reason).toBe(REOPEN_REASON);
    expect(reopened.actorUserId).toBe(ADMIN_USER_ID);
    expect(reopened.actorRole).toBe('administrator');
  });
});
