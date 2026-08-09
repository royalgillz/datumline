// NOTIF notification params (notifications design: Data Model, the closed
// `params` key set and the per-type table; Message Content Rules). Values
// are keys, IDs, the integer count, the ISO due time, the IANA timezone and
// two name snapshots read from `tx` at creation; never a reason, an MRN or
// any other free text, and no missing-owner reason.

import { paramKeysFor } from '../../../src/domain/notificationRules.js';
import { attemptLiveState } from '../../../src/domain/sla.js';
import { currentEntryOf } from './recipients.js';
import { attemptOf } from './rules-sla.js';
import { submittedVersionOf } from './rules-workflow.js';

const GOVERNANCE_TYPE = /^(?:sla_configuration_request|breach_category_change_set)_(.+)$/;

/** The values an evaluation request can carry, by params key. */
function evaluationValues(tx, request, priority) {
  const { type, context = {} } = request;
  const evaluation = tx.get('evaluations', request.entity.entityId);
  const values = { evaluationId: request.entity.entityId };
  if (type === 'evaluation_submitted' || type === 'evaluation_resubmitted') values.severity = submittedVersionOf(evaluation, request.occurrenceRef)?.effectiveSeverity;
  if (type === 'evaluation_reopened') values.destination = context.destination;
  const attempt = attemptOf(evaluation, context.attemptId);
  if (!attempt) return values;
  values.stageType = attempt.stageType;
  // The deadline for every threshold type, so the bell and the page name one due time (Decisions: Due time in sla_due_soon).
  values.dueAtIso = attempt.deadlineIso;
  values.timezone = attempt.calendarSnapshot?.timezone;
  if (priority === 'escalation') {
    const entry = currentEntryOf(attempt);
    const pool = entry?.ownerKind === 'role_pool';
    Object.assign(values, { ownerUserId: pool ? null : (entry?.ownerUserId ?? null), ownerRole: entry?.ownerRole, ownerNameSnapshot: pool ? null : (entry?.ownerNameSnapshot ?? null) });
  }
  if (type === 'sla_owner_reassigned') {
    const entry = (attempt.ownershipHistory ?? []).find((e) => e?.id === context.ownershipEntryId);
    values.liveState = attemptLiveState(attempt, entry?.assignedAtIso ?? attempt.startedAtIso);
    // The new entry's owner, so the title tells a named owner from a pool (Decisions: Reassignment to a role pool).
    // @spec NOTIF-SLA-023
    values.ownerUserId = entry?.ownerKind === 'role_pool' ? null : (entry?.ownerUserId ?? null);
    values.ownerRole = entry?.ownerRole;
  }
  return values;
}

/** The values a recurrence request can carry, by params key. */
function recurrenceValues(tx, request, nctx) {
  const caseRecord = tx.get('recurrenceCases', request.entity.entityId);
  return {
    careNavigatorId: caseRecord.careNavigatorId,
    careNavigatorNameSnapshot: nctx.mdata.careNavigatorById(tx, caseRecord.careNavigatorId)?.name,
    flagCode: caseRecord.flagCode,
    requiredActionKey: caseRecord.requiredActionKey,
    count: caseRecord.count,
  };
}

/**
 * The params of one notification: exactly `paramKeysFor(type, priority)`, read from `tx`.
 * @spec NOTIF-MODEL-034, NOTIF-MODEL-017, NOTIF-MODEL-018, NOTIF-MODEL-019, NOTIF-MODEL-020, NOTIF-MODEL-021, NOTIF-MODEL-022, NOTIF-MODEL-033, NOTIF-SLA-012, NOTIF-SLA-015, NOTIF-SLA-020, NOTIF-TEXT-009, IAM-MRN-008
 */
export function paramsFor(tx, request, priority, nctx) {
  const { type, entity } = request;
  let values;
  if (entity.entityType === 'evaluation') values = evaluationValues(tx, request, priority);
  else if (entity.entityType === 'recurrence_case') values = recurrenceValues(tx, request, nctx);
  else if (entity.entityType === 'system') values = { jobName: entity.entityId };
  else values = { status: GOVERNANCE_TYPE.exec(type)?.[1], subject: entity.entityType === 'breach_category_change_set' ? 'breach_categories' : tx.get('slaConfigurationRequests', entity.entityId)?.subject };
  return Object.fromEntries(paramKeysFor(type, priority).map((key) => [key, values[key]]));
}
