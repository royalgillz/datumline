// NOTIF's pure rule module in the shared domain module (notifications design:
// Notification request, Data Model, Work Items, Notification Type Catalog and
// Deduplication Keys, Notification Matrix, Deep Links, Code Modules).
//
// - The type catalog with its categories, the priorities, the closed params
//   key set, the ledger outcomes and reasons, the work-closed reasons and the
//   evaluation focus values.
// - Per type: the context keys, the params keys (by priority), the required
//   flag, the severity gate and the recipient rules in matrix precedence order.
// - The key and reference forms: deduplication keys, the system and
//   missing-owner occurrence references, the five work keys and their parser.
// - The link, group key and entity-type collection of a notification.
//
// Pure module: no zod (only files under `schemas/` import it), no clock, no
// I/O. Every exported constant and every returned list is frozen.
// @spec NOTIF-MODEL-004, NOTIF-MODEL-005, NOTIF-MODEL-006, NOTIF-MODEL-018, NOTIF-MODEL-019, NOTIF-MODEL-028
import { isPrefixedId } from './ids.js';
import { isIsoInstant } from './dates.js';

const freeze = (list) => Object.freeze([...list]);

const WORKFLOW_FOCUS = Object.freeze({
  evaluation_submitted: 'decision',
  evaluation_resubmitted: 'decision',
  evaluation_returned_for_rework: 'rework_reason',
  evaluation_closed_not_escalated: 'summary',
  evaluation_assigned_to_operations: 'coaching',
  coaching_submitted: 'verification',
  coaching_returned: 'coaching',
  coaching_accepted: 'coaching',
  evaluation_reopened: 'reopening',
  evaluation_encounter_corrected: 'timeline',
  evaluation_care_navigator_corrected: 'timeline',
  evaluation_draft_deleted: 'summary',
  evaluation_restored: 'summary',
});

const WORKFLOW_TYPES = Object.keys(WORKFLOW_FOCUS);
const THRESHOLD_TYPES = ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up'];
const SLA_TYPES = [...THRESHOLD_TYPES, 'sla_missing_owner', 'sla_owner_reassigned'];
const GOVERNANCE_STATUSES = ['pending_approval', 'scheduled', 'activated', 'rejected', 'withdrawn', 'canceled', 'activation_failed'];
const GOVERNANCE_FAMILIES = ['sla_configuration_request', 'breach_category_change_set'];
const GOVERNANCE_TYPES = GOVERNANCE_FAMILIES.flatMap((family) => GOVERNANCE_STATUSES.map((status) => `${family}_${status}`));
const RECURRENCE_TYPES = [
  'recurrence_case_opened',
  'recurrence_case_reopened',
  'recurrence_case_requalified',
  'recurrence_tier_escalated',
  'recurrence_tier_lowered',
  'recurrence_count_reduced',
  'recurrence_case_adjusted',
  'recurrence_action_logged',
  'recurrence_evidence_logged',
  'recurrence_case_routed',
  'recurrence_case_resolved',
];
const SYSTEM_TYPES = ['system_job_failing', 'system_outbox_dead'];

/** Every catalog type key: the 43 non-system matrix types and the two system types. */
export const NOTIFICATION_TYPES = freeze([...WORKFLOW_TYPES, ...SLA_TYPES, ...GOVERNANCE_TYPES, ...RECURRENCE_TYPES, ...SYSTEM_TYPES]);

export const NOTIFICATION_CATEGORIES = freeze(['workflow', 'sla', 'recurrence', 'governance', 'system']);

export const NOTIFICATION_PRIORITIES = freeze(['action', 'escalation', 'info']);

/** The closed params key set, in the design's order. No key can hold free text. */
export const PARAM_KEYS = freeze([
  'evaluationId',
  'stageType',
  'severity',
  'classification',
  'destination',
  'careNavigatorId',
  'careNavigatorNameSnapshot',
  'flagCode',
  'requiredActionKey',
  'count',
  'dueAtIso',
  'timezone',
  'ownerUserId',
  'ownerRole',
  'ownerNameSnapshot',
  'liveState',
  'requestKind',
  'status',
  'subject',
  'jobName',
]);

export const LEDGER_OUTCOMES = freeze(['delivered', 'no_recipient', 'stale_event']);

/** The ledger `reason` keys of each suppressed outcome; stale keys in stale-guard check order. */
export const LEDGER_REASONS = Object.freeze({
  no_recipient: freeze(['no_eligible_recipient']),
  stale_event: freeze(['evaluation_deleted', 'attempt_not_open', 'ownership_entry_not_current', 'episode_ended']),
});

export const WORK_CLOSED_REASONS = freeze(['completed', 'no_longer_assigned', 'withdrawn']);

export const EVALUATION_FOCUS_VALUES = freeze(['summary', 'decision', 'rework_reason', 'coaching', 'verification', 'sla', 'reopening', 'timeline']);

export const RULE_KEYS = freeze([
  'assigned_qas',
  'authoring_qas',
  'returning_qa_lead',
  'review_owner',
  'ops_assignee',
  'stage_owner',
  'new_owner',
  'previous_owner',
  'program_qa_leads',
  'program_ops_leads',
  'program_directors',
  'admins',
  'requester',
]);

const TYPE_SET = new Set(NOTIFICATION_TYPES);

/**
 * True for a catalog type key; false for anything else, labels and non-strings included.
 * @spec NOTIF-MODEL-004, NOTIF-VAL-001
 */
export function isNotificationType(type) {
  return typeof type === 'string' && TYPE_SET.has(type);
}

/**
 * The category of a catalog type, null for an unknown type.
 * @spec NOTIF-MODEL-028, NOTIF-MODEL-005
 */
export function categoryOf(type) {
  if (!isNotificationType(type)) return null;
  if (Object.hasOwn(WORKFLOW_FOCUS, type)) return 'workflow';
  if (SLA_TYPES.includes(type)) return 'sla';
  if (type.startsWith('recurrence_')) return 'recurrence';
  if (type.startsWith('system_')) return 'system';
  return 'governance';
}

const NO_KEYS = freeze([]);
const CONTEXT_KEYS = Object.freeze({
  evaluation_reopened: freeze(['destination']),
  ...Object.fromEntries(THRESHOLD_TYPES.map((type) => [type, freeze(['attemptId'])])),
  sla_missing_owner: freeze(['attemptId', 'ownershipEntryId']),
  sla_owner_reassigned: freeze(['attemptId', 'ownershipEntryId']),
});

/**
 * The context keys a type's context schema declares; `[]` for every other type and for an unknown type.
 * @spec NOTIF-VAL-010
 */
export function contextKeysOf(type) {
  return (isNotificationType(type) && CONTEXT_KEYS[type]) || NO_KEYS;
}

/** `{ base, action?, escalation?, info? }`: the keys every item of the type carries, plus the keys one priority adds. */
function paramTable(type) {
  if (type === 'evaluation_submitted' || type === 'evaluation_resubmitted') return { base: ['evaluationId', 'severity'] };
  if (type === 'evaluation_reopened') return { base: ['evaluationId', 'destination'] };
  if (Object.hasOwn(WORKFLOW_FOCUS, type)) return { base: ['evaluationId'] };
  if (THRESHOLD_TYPES.includes(type)) {
    return { base: ['evaluationId', 'stageType', 'dueAtIso', 'timezone'], escalation: ['ownerUserId', 'ownerRole', 'ownerNameSnapshot'] };
  }
  if (type === 'sla_missing_owner') return { base: ['evaluationId', 'stageType'] };
  if (type === 'sla_owner_reassigned') return { base: ['evaluationId', 'stageType'], action: ['liveState', 'ownerUserId', 'ownerRole'] };
  if (type.startsWith('recurrence_')) {
    const base = ['careNavigatorId', 'careNavigatorNameSnapshot', 'flagCode'];
    if (['recurrence_case_opened', 'recurrence_tier_escalated', 'recurrence_tier_lowered'].includes(type)) base.push('requiredActionKey');
    if (type === 'recurrence_count_reduced') base.push('count');
    return { base };
  }
  if (type === 'system_job_failing') return { base: ['jobName'] };
  if (type === 'system_outbox_dead') return { base: [] };
  return { base: ['status', 'subject'] };
}

/**
 * Every params key the type declares (the union over its priorities); `[]` for an unknown type.
 * @spec NOTIF-MODEL-019
 */
export function paramKeysOf(type) {
  if (!isNotificationType(type)) return NO_KEYS;
  const { base, ...byPriority } = paramTable(type);
  return freeze([...base, ...Object.values(byPriority).flat()]);
}

/**
 * The exact params keys a notification of that type and priority carries; `[]` for an unknown type or priority.
 * @spec NOTIF-MODEL-019
 */
export function paramKeysFor(type, priority) {
  if (!isNotificationType(type) || !NOTIFICATION_PRIORITIES.includes(priority)) return NO_KEYS;
  const table = paramTable(type);
  return freeze([...table.base, ...(table[priority] ?? [])]);
}

const NOT_REQUIRED = new Set([
  'evaluation_closed_not_escalated',
  'coaching_accepted',
  'evaluation_encounter_corrected',
  'evaluation_care_navigator_corrected',
  'evaluation_draft_deleted',
  'evaluation_restored',
  ...GOVERNANCE_FAMILIES.flatMap((family) => ['scheduled', 'activated', 'withdrawn', 'canceled'].map((status) => `${family}_${status}`)),
  'recurrence_tier_lowered',
  'recurrence_count_reduced',
  'recurrence_case_adjusted',
  'recurrence_case_resolved',
  'system_outbox_dead',
]);

/**
 * The matrix "Req" column: an empty recipient set writes a `no_recipient` row.
 * `evaluation_submitted` and `evaluation_resubmitted` are required; their severity gate is `isSeverityGated`.
 */
export function isRequiredType(type) {
  return isNotificationType(type) && !NOT_REQUIRED.has(type);
}

const QA_LEAD_STAGES = ['qa_lead_review', 'qa_lead_verification'];

/**
 * True when the request creates nothing (no notification, no ledger row) unless the severity is `high` or
 * `critical`: the two submission types, and `sla_due_soon` on a QA Lead stage.
 */
export function isSeverityGated(type, situation = {}) {
  if (type === 'evaluation_submitted' || type === 'evaluation_resubmitted') return true;
  return type === 'sla_due_soon' && QA_LEAD_STAGES.includes(situation?.stageType);
}

/** One recipient rule entry. */
const rule = (ruleKey, priority, workKey = null, condition = null) => Object.freeze({ rule: ruleKey, priority, workKey, condition });
const rules = (...entries) => Object.freeze(entries);

const WORKFLOW_RULES = Object.freeze({
  evaluation_submitted: rules(rule('review_owner', 'action', 'attempt')),
  evaluation_resubmitted: rules(rule('returning_qa_lead', 'action', 'attempt')),
  evaluation_returned_for_rework: rules(rule('assigned_qas', 'action', 'attempt')),
  evaluation_closed_not_escalated: rules(rule('authoring_qas', 'info')),
  evaluation_assigned_to_operations: rules(
    rule('ops_assignee', 'action', 'attempt'),
    rule('program_ops_leads', 'info'),
    rule('authoring_qas', 'info'),
  ),
  coaching_submitted: rules(rule('review_owner', 'action', 'attempt')),
  coaching_returned: rules(rule('ops_assignee', 'action', 'attempt'), rule('program_ops_leads', 'info')),
  coaching_accepted: rules(rule('ops_assignee', 'info'), rule('authoring_qas', 'info'), rule('program_ops_leads', 'info')),
  evaluation_encounter_corrected: rules(rule('authoring_qas', 'info')),
  evaluation_care_navigator_corrected: rules(rule('authoring_qas', 'info'), rule('ops_assignee', 'info', null, 'ops_assignee_set')),
  evaluation_draft_deleted: rules(rule('assigned_qas', 'info')),
  evaluation_restored: rules(rule('assigned_qas', 'info')),
});

const REOPEN_RULES = Object.freeze({
  qas_rework: rules(rule('assigned_qas', 'action', 'attempt')),
  qa_lead_review: rules(rule('review_owner', 'action', 'attempt')),
});

const OWNER = rule('stage_owner', 'action', 'attempt');
const escalate = (ruleKey) => rule(ruleKey, 'escalation', 'attempt');
const QAS_STAGE_RULES = { sla_due_soon: rules(OWNER), sla_overdue: rules(OWNER, escalate('program_qa_leads')), sla_overdue_follow_up: rules(OWNER, escalate('program_qa_leads')) };
const QA_LEAD_STAGE_RULES = { sla_due_soon: rules(OWNER), sla_overdue: rules(OWNER), sla_overdue_follow_up: rules(OWNER, escalate('program_directors')) };
const OPS_STAGE_RULES = { sla_due_soon: rules(OWNER), sla_overdue: rules(OWNER, escalate('program_ops_leads')), sla_overdue_follow_up: rules(OWNER, escalate('program_ops_leads')) };
const THRESHOLD_RULES = Object.freeze({
  qas_submission: QAS_STAGE_RULES,
  qas_rework: QAS_STAGE_RULES,
  qa_lead_review: QA_LEAD_STAGE_RULES,
  qa_lead_verification: QA_LEAD_STAGE_RULES,
  ops_coaching: OPS_STAGE_RULES,
});

const MISSING_OWNER_RULES = rules(rule('program_qa_leads', 'action', 'missing_owner'), rule('admins', 'action', 'missing_owner'));
const MISSING_OWNER_OPS_RULES = rules(...MISSING_OWNER_RULES, rule('program_ops_leads', 'action', 'missing_owner'));
const REASSIGNED_RULES = rules(rule('new_owner', 'action', 'attempt'), rule('previous_owner', 'info'));

const GOVERNANCE_RULES = Object.freeze({
  pending_approval: rules(rule('admins', 'action', 'pending_approval')),
  scheduled: rules(rule('requester', 'info')),
  activated: rules(
    rule('program_qa_leads', 'info'),
    rule('program_ops_leads', 'info'),
    rule('program_directors', 'info'),
    rule('admins', 'info'),
    rule('requester', 'info'),
  ),
  rejected: rules(rule('requester', 'info')),
  withdrawn: rules(rule('admins', 'info')),
  canceled: rules(rule('requester', 'info')),
  activation_failed: rules(rule('admins', 'action'), rule('requester', 'info')),
});

const QA_ACTION = rule('program_qa_leads', 'action', 'recurrence_case');
const QA_INFO = rule('program_qa_leads', 'info');
const leadership = (condition) => [rule('program_ops_leads', 'info', null, condition), rule('program_directors', 'info', null, condition)];
const RECURRENCE_RULES = Object.freeze({
  recurrence_case_opened: rules(QA_ACTION),
  recurrence_case_reopened: rules(QA_ACTION, ...leadership('routed_in_earlier_episode')),
  recurrence_case_requalified: rules(QA_ACTION, ...leadership('routed_in_any_episode')),
  recurrence_tier_escalated: rules(QA_ACTION, ...leadership('routed_in_current_episode')),
  recurrence_tier_lowered: rules(QA_INFO, ...leadership('routed_in_current_episode')),
  recurrence_count_reduced: rules(QA_INFO),
  recurrence_case_adjusted: rules(QA_INFO, ...leadership('routed_in_current_episode')),
  recurrence_action_logged: rules(rule('program_ops_leads', 'action', 'recurrence_case')),
  recurrence_evidence_logged: rules(QA_ACTION),
  recurrence_case_routed: rules(rule('program_ops_leads', 'action', 'recurrence_case'), rule('program_directors', 'info')),
  recurrence_case_resolved: rules(QA_INFO, ...leadership('routed_in_current_episode')),
});

const SYSTEM_RULES = Object.freeze({
  system_job_failing: rules(rule('admins', 'action', 'job')),
  system_outbox_dead: rules(rule('admins', 'info')),
});

/**
 * The type's recipient rules in matrix precedence order, each `{ rule, priority, workKey, condition }`.
 * `situation` is `{ stageType }` for the `sla_*` types and `{ destination }` for `evaluation_reopened`.
 * Unknown type, or a stage or destination the matrix has no row for: `[]`.
 * @spec NOTIF-RESOLVE-001
 */
export function recipientRules(type, situation = {}) {
  if (!isNotificationType(type)) return NO_KEYS;
  const { stageType, destination } = situation ?? {};
  if (type === 'evaluation_reopened') return REOPEN_RULES[destination] ?? NO_KEYS;
  if (Object.hasOwn(WORKFLOW_RULES, type)) return WORKFLOW_RULES[type];
  if (THRESHOLD_TYPES.includes(type)) return THRESHOLD_RULES[stageType]?.[type] ?? NO_KEYS;
  if (type === 'sla_missing_owner') {
    if (!Object.hasOwn(THRESHOLD_RULES, stageType)) return NO_KEYS;
    return stageType === 'ops_coaching' ? MISSING_OWNER_OPS_RULES : MISSING_OWNER_RULES;
  }
  if (type === 'sla_owner_reassigned') return REASSIGNED_RULES;
  if (Object.hasOwn(RECURRENCE_RULES, type)) return RECURRENCE_RULES[type];
  if (Object.hasOwn(SYSTEM_RULES, type)) return SYSTEM_RULES[type];
  return GOVERNANCE_RULES[type.replace(/^(?:sla_configuration_request|breach_category_change_set)_/, '')];
}

// ---------------------------------------------------------------------------
// Keys and references

/**
 * `${type}|${entityId}|${occurrenceRef}|${recipientUserId}`.
 * @spec NOTIF-DEDUP-001
 */
export function deliveredDeduplicationKey({ type, entityId, occurrenceRef, recipientUserId }) {
  return `${type}|${entityId}|${occurrenceRef}|${recipientUserId}`;
}

/**
 * `${type}|${entityId}|${occurrenceRef}|#${outcome}` for a `no_recipient` or `stale_event` row.
 * @spec NOTIF-DEDUP-002
 */
export function suppressedDeduplicationKey({ type, entityId, occurrenceRef, outcome }) {
  return `${type}|${entityId}|${occurrenceRef}|#${outcome}`;
}

/**
 * `${jobName}:${utcDate}`, the `YYYY-MM-DD` of the stored UTC commit instant.
 * @spec NOTIF-DEDUP-019
 */
export function systemOccurrenceRef(jobName, commitIso) {
  return `${jobName}:${commitIso.slice(0, 10)}`;
}

/**
 * `${attemptId}#${ownershipEntryId}#${missingOwnerSinceIso}`.
 * @spec NOTIF-DEDUP-015
 */
export function missingOwnerOccurrenceRef(attemptId, ownershipEntryId, missingOwnerSinceIso) {
  return `${attemptId}#${ownershipEntryId}#${missingOwnerSinceIso}`;
}

/** The parts of a missing-owner occurrence reference, or null when `ref` does not have that form. */
export function parseMissingOwnerOccurrenceRef(ref) {
  if (typeof ref !== 'string') return null;
  const parts = ref.split('#');
  if (parts.length !== 3) return null;
  const [attemptId, ownershipEntryId, missingOwnerSinceIso] = parts;
  if (!isPrefixedId(attemptId, 'ATT') || !isPrefixedId(ownershipEntryId, 'OWN') || !isIsoInstant(missingOwnerSinceIso)) return null;
  return { attemptId, ownershipEntryId, missingOwnerSinceIso };
}

export const attemptWorkKey = (chainRootAttemptId) => `attempt:${chainRootAttemptId}`;
export const missingOwnerWorkKey = (attemptId, ownershipEntryId) => `attempt:${attemptId}#${ownershipEntryId}`;
export const recurrenceWorkKey = (caseId, episode) => `recurrence_case:${caseId}:${episode}`;
export const pendingApprovalWorkKey = (entityType, entityId) => `${entityType}:${entityId}:pending_approval`;
export const jobWorkKey = (jobName) => `job:${jobName}`;

const PENDING_APPROVAL_SUFFIX = ':pending_approval';

/** The inverse of the five work key builders (episode as a number); null for anything else. */
export function parseWorkKey(workKey) {
  if (typeof workKey !== 'string') return null;
  const [head, ...rest] = workKey.split(':');
  if (head === 'attempt' && rest.length === 1) {
    const parts = rest[0].split('#');
    if (parts.some((part) => part === '')) return null;
    if (parts.length === 1) return { kind: 'attempt', chainRootAttemptId: parts[0] };
    if (parts.length === 2) return { kind: 'missing_owner', attemptId: parts[0], ownershipEntryId: parts[1] };
    return null;
  }
  if (head === 'recurrence_case' && rest.length === 2 && rest[0] !== '' && /^[1-9][0-9]*$/.test(rest[1])) {
    return { kind: 'recurrence_case', caseId: rest[0], episode: Number(rest[1]) };
  }
  if (head === 'job' && rest.length === 1 && rest[0] !== '') return { kind: 'job', jobName: rest[0] };
  if (GOVERNANCE_FAMILIES.includes(head) && workKey.endsWith(PENDING_APPROVAL_SUFFIX) && rest.length === 2 && rest[0] !== '') {
    return { kind: 'pending_approval', entityType: head, entityId: rest[0] };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Links

/**
 * The entity reference a notification stores as `link`: focus from the matrix Focus column for workflow types,
 * `sla` for the `sla_*` types, the job name for `system`, null for every other entity type.
 * @spec NOTIF-LINK-001, NOTIF-LINK-014, NOTIF-SYS-004
 */
export function linkFor(type, entity) {
  const { entityType, entityId } = entity;
  let focus = null;
  if (Object.hasOwn(WORKFLOW_FOCUS, type)) focus = WORKFLOW_FOCUS[type];
  else if (SLA_TYPES.includes(type)) focus = 'sla';
  else if (entityType === 'system') focus = entityId;
  return { entityType, entityId, focus };
}

/** `${entityType}:${entityId}`, the key the center collapses repeats by. */
export function groupKeyFor(entity) {
  return `${entity.entityType}:${entity.entityId}`;
}

const ENTITY_COLLECTIONS = Object.freeze({
  evaluation: 'evaluations',
  recurrence_case: 'recurrenceCases',
  sla_configuration_request: 'slaConfigurationRequests',
  breach_category_change_set: 'breachCategoryChangeSets',
  system: 'system',
});

/** The entity types a notification link can name, the keys of the deep-link entity table. */
export const LINK_ENTITY_TYPES = freeze(Object.keys(ENTITY_COLLECTIONS));

/** The collection holding a link's entity (`system` has no stored record); null for an unknown entity type. */
export function collectionForEntityType(entityType) {
  return (typeof entityType === 'string' && Object.hasOwn(ENTITY_COLLECTIONS, entityType) && ENTITY_COLLECTIONS[entityType]) || null;
}
