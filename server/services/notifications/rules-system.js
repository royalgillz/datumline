// NOTIF recipient rules of the system family (notifications design:
// Notification Matrix, System; 2g build contract seam S6).

import { jobWorkKey, recipientRules } from '../../../src/domain/notificationRules.js';
import { resolveByRules } from './recipients.js';

/**
 * Resolves `system_job_failing` (Admins, action, `job:<jobName>`) and `system_outbox_dead` (Admins, info).
 * @spec NOTIF-SYS-007
 */
export function resolveSystem(tx, request, nctx) {
  return resolveByRules(tx, request, nctx, { rules: recipientRules(request.type), workKeyFor: () => jobWorkKey(request.entity.entityId) });
}
