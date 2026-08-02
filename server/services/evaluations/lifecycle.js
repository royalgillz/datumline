// EVAL's soft delete and restore handlers (evaluation-workflow design: Soft
// Delete and Restore, Transition table, Interfaces with Other Components,
// Provides to NOTIF; SLA design: Restore continuation, Owner model). Each
// handler is `(tx, { input, record, targetId, item, actor })` and follows
// the order described in review.js. DATA's action entry lets only
// `restoreDraft` reach a soft-deleted record.
// Test data only: this module holds no record and no PHI.

import { QAS_DELETE_REASON } from '../../../src/domain/workflow.js';
import { invalidTransition } from '../../http/errors.js';
import { continueStage, endStage, notifyRequest, recheckRequest } from './kit.js';
import { attemptDetails, checkBusiness, commitAction, handler, ownerArg, requireStatus, tooShort } from './review.js';

const isAdministrator = (actor) => actor.role === 'administrator';

/** The stored `deleted.reason` when the assigned QAS deletes their own draft without giving one. */

/** The assigned QAS acting on their own draft queues a recheck; anyone else notifies the QAS. */
// @spec NOTIF-REQ-012
function lifecycleRequest(after, actor, type, occurrenceRef) {
  if (actor.userId === after.assignedQasUserId) return recheckRequest(after);
  return notifyRequest(after, { type, occurrenceRef, actorUserId: actor.userId });
}

/**
 * `deleteDraft`: sets `deleted` in place on a never-submitted draft and
 * withdraws its open `qas_submission` (`draft_deleted`, breach documentation
 * when overdue). An actor other than the assigned QAS gives a reason.
 * @spec EVAL-STATE-014, EVAL-DELETE-001, EVAL-DELETE-002, EVAL-DELETE-003, EVAL-DELETE-005, EVAL-DELETE-006, EVAL-DELETE-017, EVAL-IFACE-011
 * @spec SLA-STAGE-019, SLA-STAGE-020, SLA-OUTCOME-008, SLA-OWNER-026
 */
// @spec EVAL-IFACE-010, EVAL-COUNT-002
export const deleteDraft = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'deleteDraft');
  const fields = {};
  if (actor.userId !== record.assignedQasUserId && tooShort(input.reason)) fields.reason = 'Explain the deletion in at least 10 characters.';
  await checkBusiness(tx, deps, record, { fields, closes: true, breach: input.breach });

  const { evaluation, closed } = await endStage(tx, deps, record, {
    kind: 'withdraw',
    closureReason: 'draft_deleted',
    actorUserId: actor.userId,
    breach: input.breach ?? null,
  });
  // DATA's `deleted.reason` is non-empty text; the assigned QAS may delete without one, so a fixed reason stands in.
  const deleted = { atIso: tx.now, byUserId: actor.userId, reason: input.reason ?? QAS_DELETE_REASON };
  const after = { ...evaluation, deleted };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'deleteDraft',
    actor,
    audit: { action: 'deleted', reason: input.reason, details: attemptDetails(closed) },
    notify: lifecycleRequest(after, actor, 'evaluation_draft_deleted', `deleted@${deleted.atIso}`),
  });
});

/**
 * `restoreDraft`: clears `deleted` and, when the draft had an attempt,
 * continues it through SLA (`restore_continuation`, original start and
 * deadline, never breach documentation). The assignee must be eligible
 * whether or not a stage opens; only an Administrator may name
 * `nextStageOwnerUserId`, which becomes `assignedQasUserId`.
 * @spec EVAL-STATE-015, EVAL-STATE-020, EVAL-DELETE-007, EVAL-DELETE-008, EVAL-DELETE-009, EVAL-DELETE-010, EVAL-DELETE-011, EVAL-DELETE-012, EVAL-DELETE-013, EVAL-DELETE-014, EVAL-DELETE-015, EVAL-DELETE-016, EVAL-DELETE-018
 * @spec EVAL-IFACE-011, EVAL-REC-008, SLA-RESTORE-001, SLA-RESTORE-006, SLA-RESTORE-007, SLA-RESTORE-009, SLA-OWNER-017, SLA-OWNER-019, SLA-OWNER-033, SLA-EVENT-012
 */
// @spec SLA-RESTORE-005, EVAL-CHECK-020, EVAL-IFACE-010, EVAL-COUNT-002, EVAL-ERR-006, EVAL-IFACE-017
export const restoreDraft = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'restoreDraft');
  if (!record.deleted) throw invalidTransition(record, ['draft']);
  const directory = await deps.iam.directory(tx);
  const named = typeof input.nextStageOwnerUserId === 'string';
  const fields = {};
  if (named && !isAdministrator(actor)) fields.nextStageOwnerUserId = 'Only an Administrator can choose another QAS when restoring a draft.';
  const owner = {
    stageType: 'qas_submission',
    userId: named && isAdministrator(actor) ? input.nextStageOwnerUserId : record.assignedQasUserId,
    chosen: named && isAdministrator(actor),
    field: 'nextStageOwnerUserId',
  };
  await checkBusiness(tx, deps, record, { fields, owner, directory });

  const continued = record.encounterFirstEnteredAtIso ? await continueStage(tx, deps, record, { owner: ownerArg(owner), directory }) : null;
  const after = { ...(continued?.evaluation ?? record), deleted: null, assignedQasUserId: owner.userId };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'restoreDraft',
    actor,
    audit: {
      action: 'restored',
      changes: [{ field: 'assignedQasUserId', from: record.assignedQasUserId, to: owner.userId }],
      details: attemptDetails(null, continued?.attemptId ?? null),
    },
    notify: lifecycleRequest(after, actor, 'evaluation_restored', `restore@${record.deleted.atIso}`),
  });
});
