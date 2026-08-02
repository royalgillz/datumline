// Per-key recurrence reconciliation shared by the inline path (inline.js) and
// the `recurrence.reconcile` job (job.js): recurrence design, Server wrapper
// and triggers; Notification Requests; Audit Events.

import { IntegrityViolation } from '../../repo/errors.js';
import { countedVersion } from '../../../src/domain/workflow.js';
import { deriveOccurrences, reconcileCase, removalReasonFor } from '../../../src/domain/recurrence.js';
import { caseAuditEvent, recurNotifyRequest, recurRecheckRequest, resolvePolicy } from './kit.js';

const CASES = 'recurrenceCases';

/**
 * Per event type: the audit action, and the notify type with the history
 * array whose last entry is its `occurrenceRef` (null: no notify).
 */
const EVENT_EFFECTS = Object.freeze({
  opened: { action: 'recurrence_case.opened', notify: ['recurrence_case_opened', 'statusHistory'] },
  reopened: { action: 'recurrence_case.reopened', notify: ['recurrence_case_reopened', 'statusHistory'] },
  requalified: { action: 'recurrence_case.requalified', notify: ['recurrence_case_requalified', 'statusHistory'] },
  tier_escalated: { action: 'recurrence_case.required_action_raised', notify: ['recurrence_tier_escalated', 'tierChanges'] },
  count_reduced: { action: 'recurrence_case.count_reduced', notify: ['recurrence_count_reduced', 'adjustments'] },
  adjusted: { action: 'recurrence_case.adjusted_below_threshold', notify: ['recurrence_case_adjusted', 'adjustments'] },
  occurrences_changed: { action: 'recurrence_case.occurrences_changed', notify: null },
  policy_recomputed: { action: 'recurrence_case.policy_recomputed', notify: null },
});

/**
 * Unplaceable counted versions in the key's program that could belong to the
 * key: the same flag code, and the key's Care Navigator or none.
 */
function unplaceableFor(evaluations, unplaceable, identityKey) {
  const parts = identityKey.split('|');
  const careNavigatorId = parts.slice(1, -1).join('|');
  const flagCode = parts.at(-1);
  const byId = new Map(evaluations.map((e) => [e.id, e]));
  return unplaceable.filter((entry) => {
    if (entry.flagCode !== flagCode) return false;
    const cn = countedVersion(byId.get(entry.evaluationId))?.content?.careNavigatorId;
    return cn == null || cn === '' || cn === careNavigatorId;
  });
}

/**
 * Reconciles one identity key inside `tx`: re-derives the key's group from the
 * program's evaluations as the transaction holds them, resolves the governing
 * policy, runs `reconcileCase`, and writes the case (as a system effect), one
 * audit event and the event's notify or recheck request.
 * `policyCauseFor(policy, existing)` may return a `policy_change` cause that
 * replaces `cause` for this key; `drift` marks the audit event when the key's
 * cause is `reconcile_job`. `programEvaluations` (the job's reuse) is the
 * program's evaluations and their `deriveOccurrences` result when the caller
 * derived them from the same snapshot `tx` reads; otherwise they are derived here.
 * @spec RECUR-INLINE-004, RECUR-INLINE-005, RECUR-JOB-009, RECUR-POLICY-016, RECUR-POLICY-017, RECUR-POLICY-020, RECUR-POLICY-021, RECUR-API-021
 * @spec RECUR-CASE-026, RECUR-CASE-027, RECUR-CASE-028, RECUR-CASE-030, RECUR-CASE-034, RECUR-CASE-035, RECUR-CASE-041, RECUR-RETIER-009, RECUR-CORE-019, RECUR-CORE-022, RECUR-CORE-023
 * @spec RECUR-AUDIT-005, RECUR-AUDIT-006, RECUR-AUDIT-007, RECUR-AUDIT-009, RECUR-AUDIT-014, RECUR-AUDIT-016, RECUR-AUDIT-017, RECUR-AUDIT-018, RECUR-AUDIT-019, RECUR-AUDIT-020, RECUR-AUDIT-022, RECUR-AUDIT-024
 * @spec RECUR-NOTIF-005, RECUR-NOTIF-006, RECUR-NOTIF-007, RECUR-NOTIF-008, RECUR-NOTIF-009, RECUR-NOTIF-011, RECUR-NOTIF-012, RECUR-NOTIF-018, RECUR-NOTIF-021
 * @spec RECUR-CORE-027, RECUR-CASE-005, RECUR-API-022, RECUR-AUDIT-001, RECUR-AUDIT-002, RECUR-AUDIT-003, RECUR-NOTIF-002, RECUR-ERR-018
 * @returns {Promise<{ written: boolean, created: boolean, events: object[], caseId: string | null, cause: object, unplaceable: object[] }>}
 */
export async function reconcileKey(tx, identityKey, cause, { drift = false, policyCauseFor, programEvaluations = null } = {}) {
  const programCode = identityKey.split('|')[0];
  const evaluations = programEvaluations?.evaluations ?? tx.list('evaluations', { programCode, includeDeleted: true });
  const derived = programEvaluations?.derived ?? deriveOccurrences(evaluations);
  const group = derived.groups.get(identityKey) ?? [];
  const unplaceable = unplaceableFor(evaluations, derived.unplaceable, identityKey);

  const cases = tx.list(CASES, { identityKey });
  if (cases.length > 1) {
    throw new IntegrityViolation({ invariant: 'recurrence_inv_1', collection: CASES, id: cases[1].id, message: `More than one recurrence case has the identity key ${identityKey}.` });
  }
  const existing = cases[0] ?? null;
  const policy = resolvePolicy(tx, programCode);
  const keyCause = policyCauseFor?.(policy, existing) ?? cause;

  const { next, events } = reconcileCase(existing, group, policy, tx.now, keyCause, {
    newId: (prefix) => tx.allocateId(prefix),
    identityKey,
    removalReasonFor: (evaluationId) => removalReasonFor(tx.get('evaluations', evaluationId), identityKey),
  });
  if (!next) return { written: false, created: false, events: [], caseId: existing?.id ?? null, cause: keyCause, unplaceable };

  if (existing) await tx.update(CASES, next.id, next, { baseVersion: existing.version, systemEffect: true });
  else await tx.insert(CASES, next, { systemEffect: true });

  const [event] = events;
  const effects = EVENT_EFFECTS[event.type];
  const markDrift = drift && keyCause.kind === 'reconcile_job';
  await tx.appendAudit(caseAuditEvent(next, effects.action, { before: event.before, after: event.after, cause: keyCause, drift: markDrift }), { systemEffect: true });
  // @spec NOTIF-ACTOR-003
  if (effects.notify) {
    const [type, historyArray] = effects.notify;
    tx.requestNotifications([recurNotifyRequest(next, type, next[historyArray].at(-1).id, { actorUserId: null })]);
  } else if (event.type !== 'policy_recomputed' && event.before.status !== event.after.status) {
    tx.requestNotifications([recurRecheckRequest(next)]);
  }
  return { written: true, created: !existing, events, caseId: next.id, cause: keyCause, unplaceable };
}
