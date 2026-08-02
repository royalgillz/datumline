// NOTIF recipient resolution (notifications design: Processing contract steps
// 3 and 4, Notification Matrix: recipient rules; 2g build contract, seams S1
// and S2).
//
// `resolveRecipients` dispatches a `notify` request to its family resolver by
// `categoryOf(type)`. Every family resolver runs the shared engine below over
// the matrix row `recipientRules(type, situation)`: each rule yields user IDs
// read from the records in `tx`, a user is kept once under the first rule that
// matched (that rule supplies priority, work key and params), and the
// eligibility filter then drops inactive users, users who lost a role rule's
// role in the program, and users IAM's `canSee` refuses. Actor exclusion,
// deduplication and every write belong to the pipeline (B2); this module
// writes nothing and never reads `opsAssigneeUserIds`.

import { isProgramScoped } from '../../../src/domain/capabilities.js';
import { categoryOf, collectionForEntityType, isRequiredType } from '../../../src/domain/notificationRules.js';
import { paramsFor } from './params.js';
import { resolveGovernance } from './rules-governance.js';
import { resolveRecurrence } from './rules-recurrence.js';
import { resolveSla } from './rules-sla.js';
import { resolveSystem } from './rules-system.js';
import { resolveWorkflow } from './rules-workflow.js';

const FAMILY = { workflow: resolveWorkflow, sla: resolveSla, governance: resolveGovernance, recurrence: resolveRecurrence, system: resolveSystem };

/** The role each program-wide role rule resolves through `activeUsersWithRole`. */
const ROLE_RULES = Object.freeze({
  program_qa_leads: 'qa_lead',
  program_ops_leads: 'ops_lead',
  program_directors: 'program_director',
  admins: 'administrator',
});

export const SILENT = Object.freeze({ kind: 'silent' });

/**
 * The resolved recipients of one `notify` request, in precedence order, after
 * the eligibility filter and before actor exclusion; `{ kind: 'silent' }`
 * when a severity gate stops the request (no notification, no ledger row).
 * @spec NOTIF-RESOLVE-001, NOTIF-RESOLVE-002, NOTIF-RESOLVE-003, NOTIF-RESOLVE-004, NOTIF-RESOLVE-014
 * @returns {{ kind: 'silent' } | { kind: 'resolved', required: boolean, reassignmentSkipOnly: boolean, recipients: Array<{ userId: string, priority: string, workKey: string | null, params: object }> }}
 */
export function resolveRecipients(tx, request, nctx) {
  const family = FAMILY[categoryOf(request.type)];
  if (!family) throw new Error(`NOTIF has no recipient rules for type ${JSON.stringify(request.type)}.`);
  return family(tx, request, nctx);
}

/** The entity's record as it stands in `tx` (`{ entityType: 'system' }` for the system entity), or null. */
export function entityRecord(tx, entity) {
  const collection = collectionForEntityType(entity?.entityType);
  if (collection === 'system') return { entityType: 'system', entityId: entity.entityId };
  if (!collection) return null;
  return tx.get(collection, entity.entityId) ?? null;
}

/** True when the user holds `roleKey`, in `programCode` for a program-scoped role. */
export function holdsRole(user, roleKey, programCode) {
  if (user?.role !== roleKey) return false;
  return !isProgramScoped(roleKey) || (Array.isArray(user.programCodes) && user.programCodes.includes(programCode));
}

/**
 * The eligibility filter for one candidate: an active user, holding `roleKey`
 * in the program when the rule is a role rule, whom IAM's `canSee` admits to
 * the entity record in `tx` through the session-less actor.
 * @spec NOTIF-RESOLVE-005, NOTIF-RESOLVE-006, NOTIF-RESOLVE-007, NOTIF-RESOLVE-008, NOTIF-SLA-016, IAM-MRN-008
 */
export function isEligibleRecipient(tx, userId, { entity, programCode = null, roleKey = null, record } = {}, nctx) {
  const user = nctx.iam.userById(tx, userId);
  if (!user || user.status !== 'active') return false;
  if (roleKey && !holdsRole(user, roleKey, programCode)) return false;
  const target = record ?? entityRecord(tx, entity);
  if (!target) return false;
  const actor = nctx.iam.buildActor(user, { sessionId: null, provider: null });
  return nctx.iam.canSee(actor, collectionForEntityType(entity.entityType), target, tx) === true;
}

/** The current ownership entry of an attempt (`releasedAtIso` null), or null. */
export function currentEntryOf(attempt) {
  return (attempt?.ownershipHistory ?? []).find((entry) => entry?.releasedAtIso === null) ?? null;
}

/** The users an ownership entry names: its user, or every active member of its role pool in the program. */
export function ownersOf(tx, entry, programCode, nctx) {
  if (!entry) return { userIds: [], roleKey: null };
  if (entry.ownerKind === 'role_pool') {
    return { userIds: nctx.iam.activeUsersWithRole(tx, entry.ownerRole, programCode).map((u) => u.id), roleKey: entry.ownerRole };
  }
  return { userIds: entry.ownerUserId ? [entry.ownerUserId] : [], roleKey: null };
}

/**
 * S2: the stage owners of an attempt for work items: the current user owner,
 * or every eligible member of the current role pool.
 * @spec NOTIF-RULE-010, NOTIF-RULE-011
 */
export function stageOwnerUserIds(tx, evaluation, attempt, nctx) {
  const entity = { entityType: 'evaluation', entityId: evaluation.id };
  const { userIds, roleKey } = ownersOf(tx, currentEntryOf(attempt), evaluation.programCode, nctx);
  if (!roleKey) return userIds;
  return userIds.filter((id) => isEligibleRecipient(tx, id, { entity, programCode: evaluation.programCode, roleKey, record: evaluation }, nctx));
}

/**
 * The shared engine: evaluates `rules` in precedence order. `usersFor(entry)`
 * returns `{ userIds, roleKey, skippedUserIds? }` for a family rule, or
 * undefined for a program-wide role rule, which resolves here. `workKeyFor`
 * maps an entry with a work-key kind to its key. `skippedUserIds` are owners
 * NOTIF-DEDUP-020 removed; when they alone leave the list empty,
 * `reassignmentSkipOnly` is true (NOTIF-DEDUP-021).
 * @spec NOTIF-RESOLVE-001, NOTIF-RESOLVE-002, NOTIF-RESOLVE-003, NOTIF-RULE-012, NOTIF-RULE-013, NOTIF-GOV-002
 */
export function resolveByRules(tx, request, nctx, { rules, usersFor = () => undefined, workKeyFor = () => null }) {
  const { entity, programCode } = request;
  const record = entityRecord(tx, entity);
  const eligible = (userId, roleKey) => isEligibleRecipient(tx, userId, { entity, programCode, roleKey, record }, nctx);
  const seen = new Set();
  const candidates = [];
  let skippedEligible = false;
  for (const entry of rules) {
    const roleKey = ROLE_RULES[entry.rule];
    const resolved =
      usersFor(entry) ?? (roleKey ? { userIds: nctx.iam.activeUsersWithRole(tx, roleKey, programCode).map((u) => u.id), roleKey } : { userIds: [], roleKey: null });
    if ((resolved.skippedUserIds ?? []).some((id) => !seen.has(id) && eligible(id, resolved.roleKey))) skippedEligible = true;
    for (const userId of resolved.userIds) {
      if (seen.has(userId)) continue;
      seen.add(userId);
      candidates.push({ userId, entry, roleKey: resolved.roleKey });
    }
  }
  const recipients = candidates
    .filter(({ userId, roleKey }) => eligible(userId, roleKey))
    .map(({ userId, entry }) => ({
      userId,
      priority: entry.priority,
      workKey: entry.workKey ? workKeyFor(entry) : null,
      params: paramsFor(tx, request, entry.priority, nctx),
    }));
  return { kind: 'resolved', required: isRequiredType(request.type), reassignmentSkipOnly: recipients.length === 0 && skippedEligible, recipients };
}
