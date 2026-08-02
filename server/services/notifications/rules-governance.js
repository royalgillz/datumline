// NOTIF recipient rules of the governance family (notifications design:
// Notification Matrix, Governance): one rule set for SLA configuration
// requests and breach-category change sets, resolved within the record's
// program.

import { pendingApprovalWorkKey, recipientRules } from '../../../src/domain/notificationRules.js';
import { entityRecord, resolveByRules } from './recipients.js';

/**
 * Resolves `sla_configuration_request_<status>` and `breach_category_change_set_<status>`.
 * @spec NOTIF-GOV-001, NOTIF-GOV-002, NOTIF-GOV-003, NOTIF-GOV-004, NOTIF-GOV-005, NOTIF-GOV-006, NOTIF-GOV-007, NOTIF-GOV-008, NOTIF-GOV-009, NOTIF-GOV-010, NOTIF-GOV-011, NOTIF-GOV-012, NOTIF-GOV-013, NOTIF-RULE-014, NOTIF-DEDUP-018
 */
export function resolveGovernance(tx, request, nctx) {
  const record = entityRecord(tx, request.entity);
  const usersFor = (entry) => (entry.rule === 'requester' ? { userIds: record?.requestedByUserId ? [record.requestedByUserId] : [], roleKey: null } : undefined);
  const workKeyFor = () => pendingApprovalWorkKey(request.entity.entityType, request.entity.entityId);
  return resolveByRules(tx, request, nctx, { rules: recipientRules(request.type), usersFor, workKeyFor });
}
