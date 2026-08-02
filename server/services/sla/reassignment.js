// SLA's active attempt reassignment handler (SLA design: Active Attempt
// Reassignment, Where the action lives; Code modules
// `server/services/sla/reassignment.js`; Events emitted to NOTIF).
//
// `reassignSlaOwner` is provided to siblings as `sla.reassignSlaOwner`; EVAL
// registers it as the `reassignSlaOwner` record action of `evaluations`, so
// DATA's action entry has already checked, before it runs, the strict body,
// visibility (404), `baseVersion` (409 STALE_VERSION), the `sla.reassign`
// capability (403) and a soft-deleted evaluation (409 INVALID_TRANSITION,
// `details.deleted: true`). The handler then checks, in order:
//   - while an attempt is open, `canReassign` for its stage (403 FORBIDDEN,
//     `details.action: "evaluations.reassignSlaOwner"`); with no attempt open
//     the capability alone has decided;
//   - `attemptId` is the open attempt (409 ATTEMPT_NOT_ACTIVE);
//   - one 422 VALIDATION_FAILED over `newOwner.ownerUserId`,
//     `newOwner.ownerKind`, `newOwner` and `reason`;
// then applies `reassignOwner`, updates the evaluation (version + 1, status
// unchanged), appends `evaluation.sla_owner_reassigned` and queues the
// `sla_owner_reassigned` request.
// Test data only: this module holds no record and no PHI.

import { AppError } from '../../http/errors.js';
import { canReassign, eligibleOwnersFor, openAttemptOf, reassignOwner } from '../../../src/domain/sla.js';
import { normalizeMultilineText } from '../../../src/domain/schemas/validate.js';

const ACTION = 'evaluations.reassignSlaOwner';
const MIN_REASON_LENGTH = 10;

function forbidden() {
  return new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role or program access does not allow this action.', details: { action: ACTION } });
}

function attemptNotActive(attemptId, open) {
  return new AppError({
    code: 'ATTEMPT_NOT_ACTIVE',
    status: 409,
    message: 'This stage is no longer active. Reload to see the current stage.',
    details: { attemptId, activeAttemptId: open?.id ?? null },
  });
}

/**
 * The business validation of the requested owner and reason: the eligible
 * owner element to assign, or one 422 listing every failing path.
 */
// @spec SLA-REASSIGN-002, SLA-REASSIGN-010, SLA-REASSIGN-011, SLA-REASSIGN-012, SLA-REASSIGN-013
function checkedOwner(record, open, { newOwner, reason }, directory) {
  const fields = {};
  const eligible = eligibleOwnersFor(record, open.stageType, directory);
  let target = null;
  if (newOwner.ownerKind === 'role_pool') {
    target = eligible.find((owner) => owner.ownerKind === 'role_pool') ?? null;
    if (!target) fields['newOwner.ownerKind'] = 'Only a QA Lead stage can be given to the QA Lead pool.';
    else if (newOwner.ownerUserId !== null) fields['newOwner.ownerUserId'] = 'Leave the user empty when giving the stage to the pool.';
  } else {
    target = eligible.find((owner) => owner.ownerKind === 'user' && owner.ownerUserId === newOwner.ownerUserId) ?? null;
    if (!target) fields['newOwner.ownerUserId'] = 'Choose an active user assigned to this program who can take this stage.';
  }
  const current = open.ownershipHistory.find((entry) => entry.releasedAtIso === null);
  if (current && current.ownerKind === newOwner.ownerKind && (current.ownerUserId ?? null) === (newOwner.ownerUserId ?? null)) {
    fields.newOwner = 'Choose an owner other than the current one.';
  }
  if (normalizeMultilineText(reason).length < MIN_REASON_LENGTH) fields.reason = 'Explain the reassignment in at least 10 characters.';
  if (Object.keys(fields).length > 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });
  }
  return { target, current };
}

/**
 * The `reassignSlaOwner` action handler, run inside the action transaction.
 * @spec SLA-REASSIGN-002, SLA-REASSIGN-008, SLA-REASSIGN-009, SLA-REASSIGN-014, SLA-REASSIGN-017, SLA-REASSIGN-018, SLA-REASSIGN-019, SLA-REASSIGN-020, SLA-REASSIGN-021, SLA-REASSIGN-022
 * @spec SLA-REASSIGN-024, SLA-REASSIGN-026, SLA-REASSIGN-027, SLA-REASSIGN-029, SLA-EVENT-005
 * @param {object} tx the action transaction
 * @param {{ input: object, record: object, targetId: string, actor: object }} args
 * @returns {Promise<{ primary: { collection: string, id: string } }>}
 */
// @spec EVAL-STATE-017, EVAL-IFACE-001, EVAL-IFACE-002, EVAL-IFACE-008, SLA-EVENT-010
export async function reassignSlaOwner(tx, { input, record, actor }) {
  const open = openAttemptOf(record);
  if (open && !canReassign(record, actor)) throw forbidden();
  if (!open || open.id !== input.attemptId) throw attemptNotActive(input.attemptId, open);

  const directory = tx.use('iam.directory')(tx);
  const { target, current } = checkedOwner(record, open, input, directory);
  const reason = normalizeMultilineText(input.reason);
  const ownershipEntryId = await tx.allocateId('OWN');
  const next = reassignOwner(record, { attemptId: open.id, newOwner: target, reason, actorUserId: actor.userId, atIso: tx.now, ids: { ownershipEntryId } });
  await tx.update('evaluations', record.id, next);

  await tx.appendAudit({
    action: 'evaluation.sla_owner_reassigned',
    entityType: 'evaluation',
    entityId: record.id,
    programCode: record.programCode,
    reason,
    changes: [
      { field: 'ownerKind', from: current.ownerKind, to: target.ownerKind },
      { field: 'ownerUserId', from: current.ownerUserId ?? null, to: target.ownerUserId },
    ],
    details: { attemptId: open.id, stageType: open.stageType, priorOwnershipEntryId: current.id, ownershipEntryId },
  });
  // The one notify request for the evaluation; it also closes the previous owner's items, so no recheck is sent.
  // @spec NOTIF-ACTOR-005, SLA-EVENT-011
  tx.requestNotifications([
    {
      kind: 'notify',
      type: 'sla_owner_reassigned',
      entity: { entityType: 'evaluation', entityId: record.id },
      programCode: record.programCode,
      occurrenceRef: `${open.id}#${ownershipEntryId}`,
      actorUserId: actor.userId,
      causedByUserId: null,
      context: { attemptId: open.id, ownershipEntryId },
    },
  ]);
  return { primary: { collection: 'evaluations', id: record.id } };
}
