// NOTIF recipient rules of the SLA family (notifications design: SLA timing
// and overdue escalation; Type Catalog, the no-replay rule after a
// reassignment). The attempt is the one `context.attemptId` names; the stale
// guard has already confirmed it is the evaluation's open attempt.

import { attemptWorkKey, isSeverityGated, missingOwnerWorkKey, recipientRules } from '../../../src/domain/notificationRules.js';
import { currentEntryOf, ownersOf, resolveByRules, SILENT } from './recipients.js';

const GATE_SEVERITIES = ['high', 'critical'];

/** The attempt a request's context names, or null. */
export function attemptOf(evaluation, attemptId) {
  return (evaluation?.slaAttempts ?? []).find((a) => a?.id === attemptId) ?? null;
}

const at = (iso) => Date.parse(iso);

/**
 * True when the attempt's current owner was assigned by a reassignment after
 * the attempt had passed the threshold `type`, so the Stage owner rule yields
 * nobody for it. The opening entry (index 0) is never a reassignment.
 * @spec NOTIF-DEDUP-020
 */
export function thresholdPassedAtAssignment(attempt, entry, type) {
  if (!entry || attempt.ownershipHistory.indexOf(entry) <= 0) return false;
  if (type === 'sla_due_soon') return entry.alreadyDueSoonAtAssignment === true || entry.alreadyOverdueAtAssignment === true;
  if (type === 'sla_overdue') return entry.alreadyOverdueAtAssignment === true;
  if (type === 'sla_overdue_follow_up') return at(attempt.followUpAtIso) <= at(entry.assignedAtIso);
  return false;
}

/**
 * Resolves `sla_due_soon`, `sla_overdue`, `sla_overdue_follow_up`, `sla_missing_owner` and `sla_owner_reassigned`.
 * @spec NOTIF-SLA-001, NOTIF-SLA-002, NOTIF-SLA-003, NOTIF-SLA-004, NOTIF-SLA-005, NOTIF-SLA-006, NOTIF-SLA-007, NOTIF-SLA-008, NOTIF-SLA-009, NOTIF-SLA-010, NOTIF-SLA-011, NOTIF-SLA-013, NOTIF-SLA-014, NOTIF-SLA-015, NOTIF-SLA-016, NOTIF-SLA-017, NOTIF-SLA-019, NOTIF-SLA-021, NOTIF-SLA-022
 * @spec NOTIF-RULE-010, NOTIF-RULE-011, NOTIF-DEDUP-012, NOTIF-DEDUP-013, NOTIF-DEDUP-014, NOTIF-DEDUP-015, NOTIF-DEDUP-016, NOTIF-DEDUP-020, NOTIF-DEDUP-021, NOTIF-ACTOR-008
 */
export function resolveSla(tx, request, nctx) {
  const { type, context } = request;
  const evaluation = tx.get('evaluations', request.entity.entityId);
  const attempt = attemptOf(evaluation, context.attemptId);
  if (!attempt) return resolveByRules(tx, request, nctx, { rules: [] });
  const situation = { stageType: attempt.stageType };
  if (isSeverityGated(type, situation) && !GATE_SEVERITIES.includes(attempt.effectiveSeveritySnapshot)) return SILENT;

  const programCode = evaluation.programCode;
  const current = currentEntryOf(attempt);
  const history = attempt.ownershipHistory ?? [];
  const newIndex = history.findIndex((e) => e?.id === context.ownershipEntryId);
  const usersFor = (entry) => {
    switch (entry.rule) {
      case 'stage_owner': {
        const owners = ownersOf(tx, current, programCode, nctx);
        return thresholdPassedAtAssignment(attempt, current, type) ? { userIds: [], roleKey: owners.roleKey, skippedUserIds: owners.userIds } : owners;
      }
      case 'new_owner':
        return ownersOf(tx, history[newIndex], programCode, nctx);
      case 'previous_owner':
        return ownersOf(tx, newIndex > 0 ? history[newIndex - 1] : null, programCode, nctx);
      default:
        return undefined;
    }
  };
  const workKeyFor = (entry) =>
    entry.workKey === 'missing_owner' ? missingOwnerWorkKey(attempt.id, context.ownershipEntryId) : attemptWorkKey(attempt.chainRootAttemptId ?? attempt.id);
  return resolveByRules(tx, request, nctx, { rules: recipientRules(type, situation), usersFor, workKeyFor });
}
