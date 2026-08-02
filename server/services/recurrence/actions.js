// RECUR's human case actions (recurrence design: Case Lifecycle, Transition
// table, Tier changes; Human Actions and API, check table; Notification
// Requests; Audit Events). DATA's action entry has already checked the body
// schema, visibility through `iam.canSee`, `baseVersion` and the declared
// `recurrence.act` permission. Each handler then runs, in DATA's check order:
// the role, status and case-state rule shared with `allowedCaseActions`
// (`caseActionRefusal`), the business validation of the note or reason, and
// the write: one appended history entry, the status change, one audit event
// by the session user and the notify or recheck request.
// Test data only: no record and no PHI here; audit details and requests never
// carry note or reason text.

import { caseActionRefusal, deriveOccurrences } from '../../../src/domain/recurrence.js';
import { normalizeMultilineText } from '../../../src/domain/schemas/validate.js';
import { AppError, invalidTransition } from '../../http/errors.js';
import { caseAuditEvent, caseSummary, recurNotifyRequest, recurRecheckRequest } from './kit.js';

const COLLECTION = 'recurrenceCases';
const MIN_TEXT = 10;
const MAX_TEXT = 4000;

const STATE_MESSAGES = Object.freeze({
  ROUTING_NOT_REQUIRED: 'This required action does not need routing to Operations leadership.',
  ROUTING_REQUIRED: 'This required action needs routing to Operations leadership before it can be resolved.',
  COMPLETION_EVIDENCE_REQUIRED: 'Waiting for completion evidence from an Operational Lead.',
  REQUIRED_ACTION_NOT_HELD: 'The required action is not above what the current count supports.',
});

/** The refusal of `caseActionRefusal` as an AppError; INVALID_TRANSITION gains `version`. */
function refusalError(record, refusal) {
  if (refusal.code === 'INVALID_TRANSITION') return invalidTransition(record, refusal.details.allowedFrom);
  return new AppError({ code: refusal.code, status: refusal.status, message: STATE_MESSAGES[refusal.code], details: refusal.details });
}

/**
 * The normalized free text of `field`, or a 422 at `fields.<field>` when it is
 * missing (unless optional), under 10 characters after trimming or over 4,000.
 */
function freeText(input, field, { optional = false } = {}) {
  const raw = input[field];
  if (raw === undefined && optional) return null;
  const text = typeof raw === 'string' ? normalizeMultilineText(raw) : '';
  if (text.length < MIN_TEXT || text.length > MAX_TEXT) {
    throw new AppError({
      code: 'VALIDATION_FAILED',
      status: 422,
      message: 'Some fields need attention.',
      fields: { [field]: `Enter ${field === 'reason' ? 'a reason' : 'a note'} of 10 to 4,000 characters.` },
    });
  }
  return text;
}

/**
 * A statusHistory entry for a human transition, or none when the status stays.
 * @spec RECUR-STATE-021, RECUR-CASE-017, RECUR-CASE-015
 */
function statusEntries(tx, record, toStatus, actor) {
  if (toStatus === record.status) return record.statusHistory;
  const entry = { id: tx.allocateId('RCE'), fromStatus: record.status, toStatus, atIso: tx.now, byUserId: actor.userId, cause: null, episode: record.episode };
  return [...record.statusHistory, entry];
}

/** Writes the case, its one audit event and its request, and names the primary record. */
async function commit(tx, record, next, { action, request }) {
  await tx.update(COLLECTION, record.id, next);
  await tx.appendAudit(caseAuditEvent(next, action, { before: caseSummary(record), after: caseSummary(next) }));
  if (request) tx.requestNotifications([request]);
  return { primary: { collection: COLLECTION, id: record.id } };
}

/** Runs the shared role, status and case-state rule, then the action body. */
function handler(name, body) {
  return async (tx, ctx) => {
    const { record, actor } = ctx;
    const refusal = caseActionRefusal(actor, record, name);
    if (refusal) throw refusalError(record, refusal);
    return body(tx, ctx);
  };
}

/**
 * `logAction`: a QA Lead note (`action`) from open, action_logged or routed,
 * or an Operational Lead's `completion_evidence` on a routed case.
 * @spec RECUR-STATE-003, RECUR-STATE-004, RECUR-STATE-005, RECUR-STATE-006, RECUR-CASE-018, RECUR-CASE-038, RECUR-API-004, RECUR-API-009, RECUR-API-020, RECUR-CASE-019, RECUR-CASE-015
 * @spec RECUR-NOTIF-001, RECUR-NOTIF-013, RECUR-NOTIF-014, RECUR-NOTIF-017, RECUR-NOTIF-020, RECUR-AUDIT-010, RECUR-AUDIT-011
 */
const logAction = handler('logAction', async (tx, { record, input, actor }) => {
  const note = freeText(input, 'note');
  const evidence = actor.role === 'ops_lead';
  const entry = { id: tx.allocateId('RCE'), type: evidence ? 'completion_evidence' : 'action', note, byUserId: actor.userId, byRole: actor.role, atIso: tx.now, episode: record.episode };
  const status = record.status === 'open' ? 'action_logged' : record.status;
  const next = { ...record, status, statusHistory: statusEntries(tx, record, status, actor), actionLog: [...record.actionLog, entry] };
  let request = null;
  if (record.status === 'open') request = recurRecheckRequest(next);
  else if (record.status === 'routed') {
    request = recurNotifyRequest(next, evidence ? 'recurrence_evidence_logged' : 'recurrence_action_logged', entry.id, { actorUserId: actor.userId });
  }
  return commit(tx, record, next, { action: evidence ? 'recurrence_case.completion_evidence_logged' : 'recurrence_case.action_logged', request });
});

/**
 * `route`: an action_logged case on a routing tier goes to routed with a
 * routing to the program's Operational Leads and Program Directors.
 * @spec RECUR-STATE-007, RECUR-STATE-022, RECUR-CASE-021, RECUR-CASE-042, RECUR-API-005, RECUR-ERR-016, RECUR-NOTIF-015, RECUR-AUDIT-012, RECUR-CASE-015
 */
const route = handler('route', async (tx, { record, input, actor }) => {
  const note = freeText(input, 'note', { optional: true });
  const routing = {
    id: tx.allocateId('RCE'),
    routedAtIso: tx.now,
    routedByUserId: actor.userId,
    toRoles: ['ops_lead', 'program_director'],
    tierKey: record.requiredActionKey,
    note,
    episode: record.episode,
  };
  const next = { ...record, status: 'routed', statusHistory: statusEntries(tx, record, 'routed', actor), routings: [...record.routings, routing] };
  return commit(tx, record, next, {
    action: 'recurrence_case.routed',
    request: recurNotifyRequest(next, 'recurrence_case_routed', routing.id, { actorUserId: actor.userId }),
  });
});

/** Every evaluation ID of the case's whole group (representatives and duplicates, any window). */
async function groupEvaluationIds(tx, record) {
  const evaluations = await tx.list('evaluations', { programCode: record.programCode, includeDeleted: true });
  const group = deriveOccurrences(evaluations).groups.get(record.identityKey) ?? [];
  return group.flatMap((occurrence) => [occurrence.evaluationId, ...occurrence.duplicateEvaluationIds]);
}

/**
 * `resolve`: a QA Lead resolves an action_logged case on a non-routing tier,
 * or a routed case (with completion evidence after the cutoff on a routing tier).
 * @spec RECUR-STATE-008, RECUR-STATE-009, RECUR-STATE-010, RECUR-STATE-023, RECUR-CASE-022, RECUR-CASE-023, RECUR-CASE-024, RECUR-CASE-042, RECUR-API-006
 * @spec RECUR-NOTIF-016, RECUR-AUDIT-013, RECUR-CASE-015, RECUR-WINDOW-013, RECUR-INV-011
 */
const resolve = handler('resolve', async (tx, { record, input, actor }) => {
  const note = freeText(input, 'note');
  const resolution = {
    id: tx.allocateId('RCE'),
    resolvedAtIso: tx.now,
    resolvedByUserId: actor.userId,
    note,
    countAtResolution: record.count,
    evaluationIdsAtResolution: await groupEvaluationIds(tx, record),
    tierKey: record.requiredActionKey,
    episode: record.episode,
  };
  // A resting case holds no window (invariant 7); the next reconciliation of the key re-anchors its display set.
  const next = { ...record, status: 'resolved', windowStartDate: null, statusHistory: statusEntries(tx, record, 'resolved', actor), resolutions: [...record.resolutions, resolution] };
  return commit(tx, record, next, {
    action: 'recurrence_case.resolved',
    request: recurNotifyRequest(next, 'recurrence_case_resolved', resolution.id, { actorUserId: actor.userId }),
  });
});

/**
 * `confirmLowerTier`: a QA Lead lowers a held requirement to the computed
 * tier; the status, the routing history and the evidence cutoff stay.
 * @spec RECUR-STATE-011, RECUR-STATE-019, RECUR-RETIER-006, RECUR-RETIER-012, RECUR-API-007, RECUR-ERR-017, RECUR-NOTIF-010, RECUR-AUDIT-015, RECUR-CASE-011, RECUR-CASE-015, RECUR-CASE-031, RECUR-CASE-032
 */
const confirmLowerTier = handler('confirmLowerTier', async (tx, { record, input, actor }) => {
  const reason = freeText(input, 'reason');
  const change = {
    id: tx.allocateId('RCE'),
    atIso: tx.now,
    fromKey: record.requiredActionKey,
    toKey: record.computedActionKey,
    direction: 'down_confirmed',
    count: record.count,
    byUserId: actor.userId,
    reason,
    cause: null,
    policyId: record.policyId,
    policyRevisionNumber: record.policyRevisionNumber,
    episode: record.episode,
  };
  const next = { ...record, requiredActionKey: record.computedActionKey, requiredActionSetAtIso: tx.now, tierChanges: [...record.tierChanges, change] };
  return commit(tx, record, next, {
    action: 'recurrence_case.required_action_lowered',
    request: recurNotifyRequest(next, 'recurrence_tier_lowered', change.id, { actorUserId: actor.userId }),
  });
});

/**
 * The four case action handlers, `(tx, ctx) => { primary }` as DATA's record
 * actions take them; each refuses through `caseActionRefusal` first, so the
 * handlers and every read's `allowedActions` apply one rule.
 * @spec RECUR-CORE-021, RECUR-ERR-001, RECUR-ERR-007, RECUR-ERR-008, RECUR-ERR-009, RECUR-ERR-010, RECUR-ERR-011, RECUR-ERR-012, RECUR-ERR-013, RECUR-ERR-014, RECUR-ERR-015
 * @spec RECUR-STATE-018, RECUR-STATE-024, RECUR-RETIER-002, RECUR-NOTIF-002, RECUR-NOTIF-003, RECUR-NOTIF-004, RECUR-AUDIT-001, RECUR-AUDIT-002, RECUR-AUDIT-004, RECUR-AUDIT-008, RECUR-CASE-036, RECUR-API-022
 */
export const CASE_ACTION_HANDLERS = Object.freeze({ logAction, route, resolve, confirmLowerTier });
