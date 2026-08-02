// NOTIF recipient rules of the recurrence family (notifications design:
// Notification Matrix, Recurrence). The leadership rows apply only while the
// case's routing condition holds; routing in the current episode is RECUR's
// shared `routedInCurrentEpisode`.

import { recipientRules, recurrenceWorkKey } from '../../../src/domain/notificationRules.js';
import { routedInCurrentEpisode } from '../../../src/domain/recurrence.js';
import { resolveByRules } from './recipients.js';

/** Whether a recurrence rule's routing condition holds for the case as it stands in `tx`. */
export function routingConditionHolds(condition, caseRecord) {
  const routings = caseRecord?.routings ?? [];
  if (condition === 'routed_in_current_episode') return routedInCurrentEpisode(caseRecord);
  if (condition === 'routed_in_earlier_episode') return routings.some((r) => r.episode < caseRecord.episode);
  if (condition === 'routed_in_any_episode') return routings.length > 0;
  return true;
}

/**
 * Resolves a `recurrence_*` request.
 * @spec NOTIF-RECUR-001, NOTIF-RECUR-002, NOTIF-RECUR-003, NOTIF-RECUR-004, NOTIF-RECUR-005, NOTIF-RECUR-006, NOTIF-RECUR-007, NOTIF-RECUR-008, NOTIF-RECUR-009, NOTIF-RECUR-010, NOTIF-RECUR-011, NOTIF-RECUR-012, NOTIF-RECUR-013, NOTIF-RECUR-014, NOTIF-RECUR-015, NOTIF-RECUR-016, NOTIF-RECUR-017, NOTIF-RECUR-018, NOTIF-RECUR-019, NOTIF-RECUR-020, NOTIF-DEDUP-017, NOTIF-ACTOR-010
 */
export function resolveRecurrence(tx, request, nctx) {
  const caseRecord = tx.get('recurrenceCases', request.entity.entityId);
  const rules = recipientRules(request.type).filter((entry) => routingConditionHolds(entry.condition, caseRecord));
  return resolveByRules(tx, request, nctx, { rules, workKeyFor: () => recurrenceWorkKey(caseRecord.id, caseRecord.episode) });
}
