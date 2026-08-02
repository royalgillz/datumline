// NOTIF's work items (notifications design: Work Items; Processing contract
// step 9). An `action` or `escalation` notification with a work key points at
// work; when that work ends or moves to someone else, NOTIF sets
// `workClosedAtIso` and `workClosedReason` once, as a system effect, which
// bumps the version and sends the recipient a change ref. Read state is never
// touched.
//
// - openWorkItems(view, { entity } | { recipientUserId }): the open items on an
//   entity (by `groupKey`) or addressed to a user;
// - workItemState(tx, notification, nctx): open, or closed with a reason, per
//   work-key kind;
// - closeWorkItem(tx, notification, reason, nowIso);
// - recheckWork(tx, { entities, recipientUserIds }, nctx): the recheck inside
//   `notify` (step 9), returning the IDs it closed.
// Used by the reconcile job (B4) through the same three functions.
// Test data only: no record and no PHI here.

import { collectionForEntityType, groupKeyFor, parseWorkKey, recipientRules } from '../../../src/domain/notificationRules.js';
import { allowedCaseActions } from '../../../src/domain/recurrence.js';
import { missingOwnerReason, openAttemptOf } from '../../../src/domain/sla.js';
import { isEligibleRecipient, stageOwnerUserIds } from './recipients.js';
import { currentOwnershipEntry } from './stale.js';

const COLLECTION = 'notifications';

/** The role a program-wide rule addresses (escalation and recurrence items). */
const RULE_ROLES = Object.freeze({
  program_qa_leads: 'qa_lead',
  program_ops_leads: 'ops_lead',
  program_directors: 'program_director',
  admins: 'administrator',
});

const OPEN = Object.freeze({ open: true });
const closed = (reason) => Object.freeze({ open: false, reason });

/**
 * The open work items on an entity or addressed to a user: priority `action`
 * or `escalation`, a work key, and `workClosedAtIso` null.
 * An `action` item without a work key (`activation_failed`) is never a work item: it stays open until read.
 * @spec NOTIF-WORK-012
 * @param {{ list: (collection: string, query?: object) => object[] }} view a transaction or the repository
 */
export function openWorkItems(view, target) {
  const query = target?.entity ? { groupKey: groupKeyFor(target.entity), workClosedAtIso: null } : { recipientUserId: target?.recipientUserId, workClosedAtIso: null };
  return (view.list(COLLECTION, query) ?? []).filter((n) => n.priority !== 'info' && n.workKey !== null);
}

/** `withdrawn` when the last attempt of the chain was withdrawn, `completed` otherwise. */
function endedReason(evaluation, chainRootAttemptId) {
  const attempts = Array.isArray(evaluation?.slaAttempts) ? evaluation.slaAttempts : [];
  const last = attempts.filter((a) => a.chainRootAttemptId === chainRootAttemptId).at(-1);
  return last?.closureKind === 'withdrawn' ? 'withdrawn' : 'completed';
}

/** The role of the type's first rule with `priority` (the escalation or recurrence action rule). */
function roleOfRule(type, priority, situation) {
  const entry = recipientRules(type, situation).find((r) => r.priority === priority);
  return RULE_ROLES[entry?.rule] ?? null;
}

async function attemptState(tx, notification, key, nctx) {
  const evaluation = tx.get('evaluations', notification.link.entityId);
  const open = evaluation && !evaluation.deleted ? openAttemptOf(evaluation) : null;
  if (!open || open.chainRootAttemptId !== key.chainRootAttemptId) return closed(endedReason(evaluation, key.chainRootAttemptId));
  const recipient = notification.recipientUserId;
  if (notification.priority === 'escalation') {
    const roleKey = roleOfRule(notification.type, 'escalation', { stageType: open.stageType });
    const entity = { entityType: 'evaluation', entityId: evaluation.id };
    const eligible = roleKey !== null && (await isEligibleRecipient(tx, recipient, { entity, programCode: evaluation.programCode, roleKey }, nctx));
    return eligible ? OPEN : closed('no_longer_assigned');
  }
  const owners = await stageOwnerUserIds(tx, evaluation, open, nctx);
  return owners.includes(recipient) ? OPEN : closed('no_longer_assigned');
}

function missingOwnerState(tx, notification, key, nctx) {
  const evaluation = tx.get('evaluations', notification.link.entityId);
  const attempt = evaluation && !evaluation.deleted ? openAttemptOf(evaluation) : null;
  if (attempt?.id !== key.attemptId) {
    // The named attempt closed: withdrawn work (a draft deletion, a reopening) closes as withdrawn.
    const named = (evaluation?.slaAttempts ?? []).find((a) => a.id === key.attemptId);
    return closed(named?.closureKind === 'withdrawn' ? 'withdrawn' : 'completed');
  }
  const stillMissing = currentOwnershipEntry(attempt)?.id === key.ownershipEntryId && missingOwnerReason(attempt, nctx.iam.directory(tx)) !== null;
  return stillMissing ? OPEN : closed('completed');
}

function recurrenceState(tx, notification, key, nctx) {
  const caseRecord = tx.get('recurrenceCases', key.caseId);
  if (!caseRecord || caseRecord.episode !== key.episode) return closed('completed');
  const user = nctx.iam.userById(tx, notification.recipientUserId);
  const roleKey = roleOfRule(notification.type, 'action');
  const qualifies = user?.status === 'active' && user.role === roleKey && (user.programCodes ?? []).includes(caseRecord.programCode);
  if (!qualifies) return closed('no_longer_assigned');
  const actor = nctx.iam.buildActor(user, { sessionId: null, provider: null });
  return allowedCaseActions(actor, caseRecord).length > 0 ? OPEN : closed('completed');
}

function pendingApprovalState(tx, key) {
  const record = tx.get(collectionForEntityType(key.entityType), key.entityId);
  return record?.status === 'pending_approval' ? OPEN : closed('completed');
}

function jobState(key, nctx) {
  const status = nctx.jobStatus(key.jobName);
  const recovered = status !== null && status.ranSinceStartup === true && (status.lastOutcome === 'ok' || status.lastOutcome === 'changed');
  return recovered ? closed('completed') : OPEN;
}

/**
 * Whether the work an item points at is still open for its recipient, per
 * work-key kind, or the reason it ended or moved.
 * @spec NOTIF-WORK-003, NOTIF-WORK-004, NOTIF-WORK-005, NOTIF-WORK-006, NOTIF-WORK-007, NOTIF-WORK-008, NOTIF-WORK-009, NOTIF-WORK-010, NOTIF-WORK-011
 * @returns {Promise<{ open: true } | { open: false, reason: 'completed' | 'no_longer_assigned' | 'withdrawn' }>}
 */
export async function workItemState(tx, notification, nctx) {
  const key = parseWorkKey(notification.workKey);
  switch (key?.kind) {
    case 'attempt':
      return attemptState(tx, notification, key, nctx);
    case 'missing_owner':
      return missingOwnerState(tx, notification, key, nctx);
    case 'recurrence_case':
      return recurrenceState(tx, notification, key, nctx);
    case 'pending_approval':
      return pendingApprovalState(tx, key);
    case 'job':
      return jobState(key, nctx);
    default:
      return OPEN;
  }
}

/**
 * Sets `workClosedAtIso` and `workClosedReason` once, leaving read state as it is.
 * @spec NOTIF-WORK-001, NOTIF-WORK-002, NOTIF-LIVE-004
 */
export function closeWorkItem(tx, notification, reason, nowIso) {
  const current = tx.get(COLLECTION, notification.id) ?? notification;
  return tx.update(COLLECTION, current.id, { ...current, workClosedAtIso: nowIso, workClosedReason: reason }, { systemEffect: true });
}

/**
 * Rechecks the open items on every named entity and every item addressed to
 * every named user; closes the ended or moved ones. Resolves to the closed IDs.
 * @spec NOTIF-RESOLVE-013, NOTIF-WORK-014, NOTIF-WORK-015, NOTIF-WORK-017, NOTIF-MODEL-027
 */
export async function recheckWork(tx, { entities = [], recipientUserIds = [] } = {}, nctx) {
  const items = new Map();
  for (const entity of entities) for (const n of openWorkItems(tx, { entity })) items.set(n.id, n);
  for (const recipientUserId of recipientUserIds) for (const n of openWorkItems(tx, { recipientUserId })) items.set(n.id, n);
  const closedIds = [];
  for (const notification of items.values()) {
    const state = await workItemState(tx, notification, nctx);
    if (state.open) continue;
    await closeWorkItem(tx, notification, state.reason, nctx.nowIso);
    closedIds.push(notification.id);
  }
  return closedIds;
}
