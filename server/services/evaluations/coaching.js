// EVAL's coaching loop handlers (evaluation-workflow design: Coaching Loop,
// Transition table, Counting Rule; SLA design: Stage transitions driven by
// EVAL actions). Each handler is `(tx, { input, record, targetId, item,
// actor })` and follows the order described in review.js. Coaching actions
// leave `validation` unchanged; breach documentation of a coaching stage is
// stored on the SLA attempt, never in `coachingResponse`.
// Test data only: this module holds no record and no PHI.

import { localDateOf } from '../../../src/domain/dates.js';
import { actionRequirements, openAttemptOf } from '../../../src/domain/sla.js';
import { endStage, notifyRequest, openStage, withActiveTime } from './kit.js';
import {
  atLeastTen,
  attemptDetails,
  checkBusiness,
  commitAction,
  handler,
  nameOf,
  newCoachingResponse,
  nextOwner,
  ownerArg,
  requireStatus,
  tooShort,
} from './review.js';

const COACHING_FIELDS = ['notes', 'correctiveAction', 'expectedImprovement', 'coachingDeliveredDate', 'supportingNotes', 'careNavigatorResponse'];

/** The coaching fields the request carries (present keys only; null clears). */
function coachingPatch(input) {
  return Object.fromEntries(
    COACHING_FIELDS.filter((key) => Object.hasOwn(input, key)).map((key) => {
      const value = input[key];
      if (key === 'careNavigatorResponse' && value) return [key, { kind: value.kind, comment: value.comment || null }];
      return [key, value === '' ? null : value];
    }),
  );
}

/** The six coaching fields of a response, copied. */
function coachingFieldsOf(response) {
  const fields = Object.fromEntries(COACHING_FIELDS.map((key) => [key, response?.[key] ?? null]));
  if (fields.careNavigatorResponse) fields.careNavigatorResponse = { ...fields.careNavigatorResponse };
  return fields;
}

/** Completes the open attempt of the stage after recording the request's active time. */
async function completeOpen(tx, deps, record, { input, actor, closureReason }) {
  const open = openAttemptOf(record);
  const timed = withActiveTime(record, { input, attemptId: open.id, actor, tx });
  return endStage(tx, deps, timed, { kind: 'complete', closureReason, actorUserId: actor.userId, breach: input.breach ?? null });
}

/**
 * `saveCoachingDraft`: stores the coaching fields on the current response as
 * a draft and sets `savedAtIso`; no SLA effect, no notification.
 * @spec EVAL-STATE-008, EVAL-COACH-005, EVAL-COACH-011, EVAL-COUNT-006, SLA-STAGE-010
 */
// @spec EVAL-REC-044, EVAL-VERSION-002
export const saveCoachingDraft = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'saveCoachingDraft');
  const open = openAttemptOf(record);
  const timed = withActiveTime(record, { input, attemptId: open?.stageType === 'ops_coaching' ? open.id : null, actor, tx });
  const after = { ...timed, coachingResponse: { ...record.coachingResponse, ...coachingPatch(input), status: 'draft', savedAtIso: tx.now } };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'saveCoachingDraft',
    actor,
    audit: { action: 'coaching_draft_saved', details: attemptDetails(null) },
  });
});

/**
 * `submitCoaching`: freezes the response as submitted, completes
 * `ops_coaching` and opens `qa_lead_verification` for the QA Lead pool. The
 * delivered date is not in the future in the evaluation timezone and not
 * before the date of the `assignToOperations` decision of the current cycle.
 * @spec EVAL-STATE-009, EVAL-COACH-004, EVAL-COACH-008, EVAL-COACH-009, EVAL-COACH-010, EVAL-COACH-019, EVAL-COUNT-006
 * @spec SLA-STAGE-011, SLA-OUTCOME-007
 */
// @spec EVAL-COACH-007, EVAL-CHECK-009, SLA-ALLOW-020, EVAL-VERSION-002
export const submitCoaching = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'submitCoaching');
  const timezone = record.content.timezone;
  const fields = {};
  const assignedAt = record.reviewDecisions.filter((d) => d.decision === 'assigned_to_operations').at(-1)?.decidedAtIso;
  if (input.coachingDeliveredDate > localDateOf(tx.now, timezone)) {
    fields.coachingDeliveredDate = 'The coaching date cannot be in the future.';
  } else if (assignedAt && input.coachingDeliveredDate < localDateOf(assignedAt, timezone)) {
    fields.coachingDeliveredDate = 'The coaching date cannot be before the evaluation was assigned to Operations.';
  }
  await checkBusiness(tx, deps, record, { fields, closes: true, breach: input.breach });

  const directory = await deps.iam.directory(tx);
  const completed = await completeOpen(tx, deps, record, { input, actor, closureReason: 'coaching_submitted' });
  const opened = await openStage(tx, deps, completed.evaluation, {
    stageType: 'qa_lead_verification',
    owner: { ownerKind: 'role_pool', ownerRole: 'qa_lead' },
    startBasis: 'transition',
    effectiveSeverity: record.effectiveSeverity,
    directory,
  });
  const coachingResponse = {
    ...record.coachingResponse,
    ...coachingPatch(input),
    status: 'submitted',
    submittedAtIso: tx.now,
    submittedByUserId: actor.userId,
  };
  const after = { ...opened.evaluation, status: 'coaching_delivered', coachingResponse };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'submitCoaching',
    actor,
    audit: { action: 'coaching_submitted', changes: [{ field: 'status', from: record.status, to: 'coaching_delivered' }], details: attemptDetails(completed.closed, opened.attemptId) },
    notify: notifyRequest(after, { type: 'coaching_submitted', occurrenceRef: coachingResponse.id, actorUserId: actor.userId }),
  });
});

/**
 * `returnCoaching`: ends the current response into `coachingHistory[]`,
 * completes `qa_lead_verification`, opens `ops_coaching` for the last coach
 * or the eligible next owner, and starts the next response pre-filled with a
 * new `id`.
 * @spec EVAL-STATE-010, EVAL-COACH-002, EVAL-COACH-003, EVAL-COACH-012, EVAL-COACH-013, EVAL-COACH-014, EVAL-COACH-015, EVAL-COUNT-006, EVAL-REC-009
 * @spec SLA-STAGE-012, SLA-OWNER-018
 */
// @spec EVAL-REC-036, EVAL-CHECK-020, EVAL-VERSION-002
export const returnCoaching = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'returnCoaching');
  const directory = await deps.iam.directory(tx);
  const owner = nextOwner(record, 'ops_coaching', input.nextStageOwnerUserId, directory);
  await checkBusiness(tx, deps, record, { closes: true, breach: input.breach, owner, directory });

  const completed = await completeOpen(tx, deps, record, { input, actor, closureReason: 'coaching_returned' });
  const opened = await openStage(tx, deps, completed.evaluation, { stageType: 'ops_coaching', owner: ownerArg(owner), startBasis: 'transition', directory });
  const ended = { ...record.coachingResponse, endedKind: 'returned_to_operations', endedReason: input.reason, endedByUserId: actor.userId, endedAtIso: tx.now };
  const coachingHistory = [...record.coachingHistory, ended];
  const after = {
    ...opened.evaluation,
    status: 'assigned_ops',
    assignedOpsUserId: owner.userId,
    assignedOpsNameSnapshot: nameOf(directory, owner.userId),
    opsAssigneeUserIds: record.opsAssigneeUserIds.includes(owner.userId) ? record.opsAssigneeUserIds : [...record.opsAssigneeUserIds, owner.userId],
    coachingHistory,
    coachingResponse: newCoachingResponse(tx, coachingHistory.length + 1, coachingFieldsOf(record.coachingResponse)),
  };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'returnCoaching',
    actor,
    audit: {
      action: 'coaching_returned',
      changes: [
        { field: 'status', from: record.status, to: 'assigned_ops' },
        { field: 'assignedOpsUserId', from: record.assignedOpsUserId, to: owner.userId },
      ],
      reason: input.reason,
      details: attemptDetails(completed.closed, opened.attemptId),
    },
    notify: notifyRequest(after, { type: 'coaching_returned', occurrenceRef: ended.id, actorUserId: actor.userId }),
  });
});

/**
 * The shared body of `acceptCoaching` and its bulk item: completes
 * `qa_lead_verification`, closes with `coaching_accepted` and clears
 * `assignedOpsUserId` in the same commit. A 10-character comment is required
 * when the verification is overdue.
 * @spec EVAL-STATE-011, EVAL-COACH-017, EVAL-COACH-018, EVAL-COUNT-006, SLA-STAGE-013, SLA-OUTCOME-007
 */
// @spec EVAL-REC-012, EVAL-VIS-028, EVAL-VERSION-002
async function accept(tx, { input, record, actor, deps }, action) {
  requireStatus(record, action);
  const directory = await deps.iam.directory(tx);
  const fields = {};
  if (actionRequirements(record, 'acceptCoaching', actor, tx.now, directory).comment && tooShort(input.comment)) fields.comment = atLeastTen('a comment');
  await checkBusiness(tx, deps, record, { fields, closes: true, breach: input.breach });

  const completed = await completeOpen(tx, deps, record, { input, actor, closureReason: 'coaching_accepted' });
  const closure = { id: tx.allocateId('HIS'), kind: 'coaching_accepted', atIso: tx.now, byUserId: actor.userId, comment: input.comment || null };
  const after = { ...completed.evaluation, status: 'closed', closedAtIso: tx.now, closure, assignedOpsUserId: null, assignedOpsNameSnapshot: null };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'acceptCoaching',
    actor,
    audit: {
      action: 'coaching_accepted',
      changes: [
        { field: 'status', from: record.status, to: 'closed' },
        { field: 'assignedOpsUserId', from: record.assignedOpsUserId, to: null },
      ],
      details: attemptDetails(completed.closed),
    },
    notify: notifyRequest(after, { type: 'coaching_accepted', occurrenceRef: closure.id, actorUserId: actor.userId }),
  });
}

/** `acceptCoaching`. */
export const acceptCoaching = handler((tx, ctx) => accept(tx, ctx, 'acceptCoaching'));

/**
 * One `bulkAcceptCoaching` item under the single-action rules; an overdue
 * item fails with `BREACH_DOCUMENTATION_REQUIRED` (bulk requests carry none).
 * @spec EVAL-API-005, EVAL-BULK-002, SLA-BREACH-020, SLA-BREACH-021
 */
export const bulkAcceptCoaching = handler((tx, ctx) => accept(tx, ctx, 'bulkAcceptCoaching'));
