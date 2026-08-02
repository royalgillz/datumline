// RECUR's shared server kit (recurrence design: Policy record > Resolution and
// Fail loud, Audit Events, Notification Requests; Code modules): the policy
// resolution, audit event and notification request builders that the
// reconciliation (reconcile.js, inline.js, job.js) and the case actions
// (actions.js) share. Test data only: no record and no PHI here; audit
// details and requests never carry note or reason text.

import { policyRevisionSchema } from '../../../src/domain/schemas/recurrence.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { IntegrityViolation } from '../../repo/errors.js';

/** The active revision of a policy record: its last revision. */
// @spec RECUR-POLICY-006
export function activeRevision(policy) {
  return policy.revisions.at(-1);
}

/**
 * The governing policy record of a program: its own policy, otherwise the
 * organization default (`programCode: null`). Throws `500 INTEGRITY_VIOLATION`
 * (`recurrence_policy`) when none resolves or its active revision is invalid.
 */
// @spec RECUR-POLICY-016, RECUR-POLICY-017
export function resolvePolicy(tx, programCode) {
  const policies = tx.list('recurrencePolicies', {});
  const policy =
    (programCode != null ? policies.find((p) => p.programCode === programCode) : null) ?? policies.find((p) => p.programCode === null) ?? null;
  if (!policy || !policy.revisions?.length || !validate(policyRevisionSchema, activeRevision(policy)).ok) {
    throw new IntegrityViolation({ invariant: 'recurrence_policy', collection: 'recurrencePolicies', id: null });
  }
  return policy;
}

/** The four fields every case event's `before` and `after` carry. */
export function caseSummary(caseRecord) {
  return {
    count: caseRecord?.count ?? null,
    computedActionKey: caseRecord?.computedActionKey ?? null,
    requiredActionKey: caseRecord?.requiredActionKey ?? null,
    status: caseRecord?.status ?? null,
  };
}

/**
 * The `tx.appendAudit` argument of one case change. `action` is the full
 * code (`recurrence_case.opened`); a bare event name gets the prefix.
 */
export function caseAuditEvent(caseRecord, action, { before, after, cause, drift, extra } = {}) {
  return {
    entityType: 'recurrence_case',
    entityId: caseRecord.id,
    programCode: caseRecord.programCode,
    action: action.includes('.') ? action : `recurrence_case.${action}`,
    details: { before, after, ...(cause ? { cause } : {}), ...(drift ? { drift: true } : {}), ...extra },
  };
}

/** A recurrence `notify` request (no context keys). */
// @spec NOTIF-ACTOR-005
export function recurNotifyRequest(caseRecord, type, occurrenceRef, { actorUserId = null } = {}) {
  return {
    kind: 'notify',
    type,
    entity: { entityType: 'recurrence_case', entityId: caseRecord.id },
    programCode: caseRecord.programCode,
    occurrenceRef,
    actorUserId,
    causedByUserId: null,
  };
}

/** A `recheck` request for the case's work key. */
// @spec NOTIF-REQ-012
export function recurRecheckRequest(caseRecord) {
  return { kind: 'recheck', entity: { entityType: 'recurrence_case', entityId: caseRecord.id } };
}
