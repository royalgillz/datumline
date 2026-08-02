// Record visibility (identity-access design: Visibility and Program Scope,
// Visibility by collection, How scope is applied; Interfaces > Provided
// `canSee`, `scopeFilter`; evaluation-workflow design: Visibility).
//
// `canSee(actor, collection, record, view)` is the single visibility function
// every component uses. Program scope is applied before any per-collection
// row: for a program-scoped actor, a record whose program is not in the
// actor's `programCodes` is invisible regardless of authorship or assignment.
// The optional `view` is a store view offering `get(collection, id)` and
// `list(collection, query)` (the repository or a transaction); the Care
// Navigator and audit-event rules read other records through it, and without
// it they answer only what the record alone allows. A collection this table
// does not know is invisible to everyone (fail closed).
//
// `canSee`, `scopeFilter` and the evaluation view never read the Actor's
// `sessionId` or `provider`, so a session-less Actor gets the same answers as
// the same user signed in (IAM-ACTOR-002). Neither function is evaluated for
// DATA's job actor; given one, both refuse.
//
// `scopeFilter(actor, collection)` returns repository query constraints (the
// `repo.list` query object) that keep every record `canSee` admits: program
// scope and the recipient rule run in the query, before counts and
// pagination, and the platform then keeps the records `canSee` admits.

import { canSeeRecurrenceCase } from '../../src/domain/recurrence.js';

import { isUserActor } from './actor.js';

const ADMINISTRATOR = 'administrator';
const QAS = 'qas';
const QA_LEAD = 'qa_lead';
const OPS_PERSONNEL = 'ops_personnel';
const OPS_LEAD = 'ops_lead';
const PROGRAM_DIRECTOR = 'program_director';

/** Roles that see every non-draft evaluation of their programs in full (EVAL Visibility). */
const PROGRAM_READER_ROLES = new Set([QA_LEAD, OPS_LEAD, PROGRAM_DIRECTOR]);

/** The front-line roles from which SLA withholds configuration (SLA-READ-004). */
const FRONT_LINE_ROLES = new Set([QAS, OPS_PERSONNEL]);

/** Roles that read SLA governance records in their programs. */
const GOVERNANCE_READER_ROLES = new Set([QA_LEAD, OPS_LEAD, PROGRAM_DIRECTOR]);

/** Roles that read recurrence policies (default and their programs'). */
const POLICY_READER_ROLES = new Set([QA_LEAD, PROGRAM_DIRECTOR]);

/** Reference collections trimmed to program scope (MDATA and SLA define the trimming). */
const REFERENCE_COLLECTIONS = new Set(['programs', 'rubrics', 'flags', 'encounterTypes', 'settings', 'programSlaConfigs', 'programCalendars', 'breachCategories']);

const GOVERNANCE_COLLECTIONS = new Set(['slaConfigurationRequests', 'breachCategoryChangeSets', 'slaConfigurationHistory']);

/** Audit entity keys whose collection is not the plain plural (DATA: entity key is the singular of the collection). */
const ENTITY_COLLECTION_EXCEPTIONS = Object.freeze({
  breach_category: 'breachCategories',
  recurrence_policy: 'recurrencePolicies',
  sla_configuration_history: 'slaConfigurationHistory',
  settings: 'settings',
  setting: 'settings',
  system: 'system',
});

/** A query that matches no record (repository `ids` constraint with no IDs). */
const NOTHING = Object.freeze({ ids: Object.freeze([]) });

// ---------------------------------------------------------------------------
// Program scope

/**
 * Whether the record's single program is in the actor's scope. An
 * Administrator has every program in scope, inactive programs included.
 * @spec IAM-SCOPE-002, IAM-SCOPE-004, IAM-SCOPE-011
 */
export function inProgramScope(actor, programCode) {
  if (actor.isAdministrator) return true;
  return typeof programCode === 'string' && actor.programCodes.has(programCode);
}

/**
 * Whether a multi-program list intersects the actor's scope (every list for an Administrator).
 * @spec IAM-SCOPE-002, IAM-SCOPE-005
 */
export function intersectsScope(actor, programCodes) {
  if (actor.isAdministrator) return true;
  return Array.isArray(programCodes) && programCodes.some((code) => actor.programCodes.has(code));
}

function isSoftDeleted(record) {
  return record?.deleted != null;
}

// ---------------------------------------------------------------------------
// Evaluations (EVAL's Visibility matrix)

/**
 * The view of an evaluation a reader receives under EVAL's Visibility matrix:
 * `full` (the full record, or the working copy for the assigned QAS of a
 * returned evaluation), `latest` (the latest version view), `summary` (the QA
 * Lead's summary of a live draft) or `none` (not visible). Program scope is
 * applied first. `project` and `canSee` both read this one function.
 * @spec IAM-VIS-005, IAM-VIS-006, IAM-VIS-034, IAM-VIS-036, IAM-VIS-037, IAM-VIS-038, IAM-VIS-031, IAM-VIS-032
 * @returns {'full' | 'latest' | 'summary' | 'none'}
 */
// @spec EVAL-VIS-001, EVAL-VIS-004, EVAL-VIS-005, EVAL-VIS-006, EVAL-VIS-008, EVAL-VIS-009, EVAL-VIS-010, EVAL-VIS-011, EVAL-VIS-012, EVAL-VIS-013, EVAL-VIS-014, EVAL-VIS-019, EVAL-VIS-022, EVAL-VIS-025, EVAL-VIS-027, EVAL-VIS-028, EVAL-VIS-029
// @spec UI-WORK-TABLE-027, UI-WORK-TABLE-028, UI-WORK-TABLE-030, UI-WORK-TABLE-031, UI-WORK-TABLE-032
export function evaluationViewFor(actor, record) {
  if (!isUserActor(actor) || record == null) return 'none';
  if (!inProgramScope(actor, record.programCode)) return 'none';

  const role = actor.role;
  const admin = actor.isAdministrator;
  const assignedQas = role === QAS && record.assignedQasUserId === actor.userId;
  const authoringQas = role === QAS && record.qasUserId === actor.userId;

  if (record.status === 'draft') {
    if (admin || assignedQas) return 'full';
    // A soft-deleted draft: Administrators and, by EVAL's extension, its assigned QAS only.
    if (isSoftDeleted(record)) return 'none';
    return role === QA_LEAD ? 'summary' : 'none';
  }
  if (isSoftDeleted(record)) return admin ? 'full' : 'none';

  if (record.status === 'returned') {
    if (assignedQas) return 'full';
    if (authoringQas || admin || PROGRAM_READER_ROLES.has(role)) return 'latest';
    return 'none';
  }

  if (!['submitted', 'assigned_ops', 'coaching_delivered', 'closed'].includes(record.status)) {
    return admin ? 'full' : 'none';
  }
  if (admin || assignedQas || authoringQas || PROGRAM_READER_ROLES.has(role)) return 'full';
  if (role === OPS_PERSONNEL) {
    // Current assignment; opsAssigneeUserIds never grants visibility (IAM-VIS-036).
    if (record.assignedOpsUserId != null && record.assignedOpsUserId === actor.userId) return 'full';
    // Completed coaching, read-only (IAM-VIS-038).
    if (
      record.status === 'closed' &&
      record.closure?.kind === 'coaching_accepted' &&
      record.coachingResponse?.submittedByUserId != null &&
      record.coachingResponse.submittedByUserId === actor.userId
    ) {
      return 'full';
    }
  }
  return 'none';
}

// ---------------------------------------------------------------------------
// Care Navigators

function careNavigatorOfContent(content) {
  return content?.careNavigatorId ?? null;
}

/** Care Navigator IDs in an evaluation's versions and correction history. */
function historyCareNavigatorIds(evaluation) {
  const ids = [];
  for (const version of evaluation.versions ?? []) ids.push(careNavigatorOfContent(version?.content));
  for (const entry of evaluation.careNavigatorCorrectionHistory ?? []) ids.push(entry?.fromCareNavigatorId ?? null, entry?.toCareNavigatorId ?? null);
  return ids;
}

/** The Care Navigators that appear on an evaluation for the scoped-role rule (MDATA-VIS-009). */
function careNavigatorsOnEvaluation(evaluation) {
  return [careNavigatorOfContent(evaluation.content), ...historyCareNavigatorIds(evaluation)].filter((id) => id != null);
}

/**
 * The Care Navigators named on an evaluation for the Operational Personnel
 * rule: the view an assigned Operational Personnel reader receives (the
 * latest version view for a returned evaluation, current content otherwise),
 * plus versions and correction history (IAM-VIS-009).
 */
function careNavigatorsForOps(evaluation) {
  const viewContent = evaluation.status === 'returned' ? evaluation.versions?.at(-1)?.content : evaluation.content;
  return [careNavigatorOfContent(viewContent), ...historyCareNavigatorIds(evaluation)].filter((id) => id != null);
}

function scopedEvaluations(actor, view) {
  if (typeof view?.list !== 'function') return [];
  return view.list('evaluations', { programCode: [...actor.programCodes], includeDeleted: true }) ?? [];
}

function scopedRecurrenceCases(actor, view) {
  if (typeof view?.list !== 'function') return [];
  return view.list('recurrenceCases', { programCode: [...actor.programCodes], includeDeleted: true }) ?? [];
}

/** @spec IAM-VIS-007, IAM-VIS-008, IAM-VIS-009, IAM-VIS-031, IAM-VIS-032, IAM-ROLE-023 */
function canSeeCareNavigator(actor, record, view) {
  if (actor.isAdministrator) return true;
  if (isSoftDeleted(record)) return false;
  if (actor.programCodes.size === 0) return false;

  if (actor.role === OPS_PERSONNEL) {
    return scopedEvaluations(actor, view).some(
      (evaluation) => Array.isArray(evaluation.opsAssigneeUserIds) && evaluation.opsAssigneeUserIds.includes(actor.userId) && careNavigatorsForOps(evaluation).includes(record.id),
    );
  }

  if (intersectsScope(actor, record.programCodes)) return true;
  if (scopedEvaluations(actor, view).some((evaluation) => careNavigatorsOnEvaluation(evaluation).includes(record.id))) return true;
  return scopedRecurrenceCases(actor, view).some((recurrenceCase) => recurrenceCase.careNavigatorId === record.id);
}

// ---------------------------------------------------------------------------
// Derived Care Navigator refs

function namedCareNavigators(evaluation) {
  return evaluation ? new Set([...careNavigatorsOnEvaluation(evaluation), ...careNavigatorsForOps(evaluation)]) : new Set();
}

function sameIds(a, b) {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** A view that reads `base` with this commit's evaluations and recurrence cases pinned to one side (`pick(change)`; null drops the record). */
function pinnedView(base, pinnedChanges, pick) {
  const pinned = new Map(pinnedChanges.map((change) => [`${change.collection}:${change.id}`, pick(change)]));
  const key = (collection, id) => `${collection}:${id}`;
  return Object.freeze({
    get: (collection, id) => (pinned.has(key(collection, id)) ? pinned.get(key(collection, id)) : base.get(collection, id)),
    list: (collection, query) => {
      const listed = base.list(collection, query) ?? [];
      return listed.map((record) => (pinned.has(key(collection, record?.id)) ? pinned.get(key(collection, record.id)) : record)).filter((record) => record != null);
    },
  });
}

/**
 * The `careNavigators` refs one committed change log entry implies for one
 * subscriber beyond the records it touched: when the commit changes the Care
 * Navigators an evaluation names (current content, versions, correction
 * history) or its `opsAssigneeUserIds`, or creates a recurrence case or
 * changes its `careNavigatorId`, `canSee` is evaluated on each affected Care
 * Navigator with the commit's evaluations and recurrence cases as they were
 * before and as they are after it, against `view` (the store) for everything
 * else.
 * Newly visible gives `{ op: 'updated', version }`, no longer visible gives
 * `{ op: 'revoked' }`; an Administrator, who sees every Care Navigator, gets
 * none. Care Navigators the commit itself touched already have their own ref.
 * @spec IAM-VIS-035, IAM-VIS-043, MDATA-VIS-006, MDATA-VIS-007, MDATA-VIS-008, MDATA-VIS-009, MDATA-VIS-011
 * @param {object} actor IAM Actor of the subscriber
 * @param {{ changes?: object[] }} entry change log entry whose changes carry `before` and `after`
 * @param {{ get: Function, list: Function }} view
 * @returns {Array<{ collection: 'careNavigators', id: string, version?: number, op: 'updated' | 'revoked' }>}
 */
// @spec EVAL-VIS-024
export function derivedCareNavigatorRefs(actor, entry, view) {
  if (!isUserActor(actor) || actor.isAdministrator || typeof view?.get !== 'function' || typeof view?.list !== 'function') return [];
  const changes = Array.isArray(entry?.changes) ? entry.changes : [];
  const evaluationChanges = changes.filter((change) => change?.collection === 'evaluations' && 'after' in change);
  const caseChanges = changes.filter((change) => change?.collection === 'recurrenceCases' && 'after' in change);
  const touched = new Set(changes.filter((change) => change?.collection === 'careNavigators').map((change) => change.id));
  const affected = new Set();
  for (const { before, after } of evaluationChanges) {
    const namedBefore = namedCareNavigators(before);
    const namedAfter = namedCareNavigators(after);
    const assigneesBefore = new Set(before?.opsAssigneeUserIds ?? []);
    const assigneesAfter = new Set(after?.opsAssigneeUserIds ?? []);
    if (sameIds(namedBefore, namedAfter) && sameIds(assigneesBefore, assigneesAfter)) continue;
    for (const id of [...namedBefore, ...namedAfter]) if (!touched.has(id)) affected.add(id);
  }
  // A case counts deleted or not (scopedRecurrenceCases), so only a new case or a changed careNavigatorId matters.
  for (const { before, after } of caseChanges) {
    if (before?.careNavigatorId === after?.careNavigatorId) continue;
    for (const id of [before?.careNavigatorId, after?.careNavigatorId]) if (id != null && !touched.has(id)) affected.add(id);
  }
  if (affected.size === 0) return [];

  // shortcut: records other than this commit's evaluations and cases are read as they are now, so a replay
  // (Last-Event-ID, GET /api/changes) of an old commit judges it against later state; keep per-commit snapshots if that ever matters.
  const pinnedChanges = [...evaluationChanges, ...caseChanges];
  const beforeView = pinnedView(view, pinnedChanges, (change) => change.before ?? null);
  const afterView = pinnedView(view, pinnedChanges, (change) => change.after ?? null);
  const refs = [];
  for (const id of affected) {
    const careNavigator = view.get('careNavigators', id);
    if (!careNavigator) continue;
    const seenBefore = canSee(actor, 'careNavigators', careNavigator, beforeView);
    const seenAfter = canSee(actor, 'careNavigators', careNavigator, afterView);
    if (!seenBefore && seenAfter) refs.push({ collection: 'careNavigators', id, version: careNavigator.version, op: 'updated' });
    else if (seenBefore && !seenAfter) refs.push({ collection: 'careNavigators', id, op: 'revoked' });
  }
  return refs;
}

// ---------------------------------------------------------------------------
// Reference data, SLA, recurrence, reports

/** @spec IAM-VIS-010, IAM-VIS-011, IAM-VIS-048, IAM-VIS-049, IAM-VIS-050, IAM-SCOPE-005, IAM-SCOPE-011 */
function canSeeReference(actor, collection, record) {
  if (actor.isAdministrator) return true;
  if (isSoftDeleted(record)) return false;
  if (FRONT_LINE_ROLES.has(actor.role)) {
    if (collection === 'programSlaConfigs') return false;
    if (collection === 'breachCategories' && record.active === false) return false;
  }
  if (collection === 'settings') return true;
  if (collection === 'programs') return actor.programCodes.has(record.id);
  if (Object.hasOwn(record, 'programCode')) return inProgramScope(actor, record.programCode);
  if (Array.isArray(record.programCodes)) return intersectsScope(actor, record.programCodes);
  // Organization-wide reference records (the rubric library) carry no program.
  return true;
}

/** @spec IAM-VIS-016, IAM-VIS-017, IAM-VIS-018 */
function canSeeRecurrencePolicy(actor, record) {
  if (actor.isAdministrator) return true;
  if (isSoftDeleted(record) || !POLICY_READER_ROLES.has(actor.role)) return false;
  return record.programCode == null || inProgramScope(actor, record.programCode);
}

/**
 * The role gate and program scope come first; the draft-owner rule only
 * narrows what they admit, so a draft owner whose role or programs changed no
 * longer sees the draft.
 * @spec IAM-VIS-019, IAM-VIS-020, IAM-VIS-021, IAM-VIS-022
 */
function canSeeGovernance(actor, collection, record) {
  if (actor.isAdministrator) return true;
  if (isSoftDeleted(record) || !GOVERNANCE_READER_ROLES.has(actor.role)) return false;
  if (!inProgramScope(actor, record.programCode)) return false;
  if (collection === 'breachCategoryChangeSets' && record.status === 'draft') {
    return record.requestedByUserId != null && record.requestedByUserId === actor.userId;
  }
  return true;
}

/**
 * RPT's rule for `reports.read` holders: a definition with a published
 * version whose audience is the viewer's role (RPT-RUN-003 to RPT-RUN-006).
 * @spec IAM-VIS-024, IAM-VIS-025, IAM-VIS-026
 */
function canSeeReportDefinition(actor, record) {
  if (actor.isAdministrator) return true;
  if (isSoftDeleted(record) || !actor.capabilities.has('reports.read')) return false;
  return (record.publishedVersions ?? []).some((version) => version?.content?.audience === actor.role);
}

// ---------------------------------------------------------------------------
// Audit events

/** The collection an audit entity key names (DATA: the lower_snake_case singular of the collection). */
export function collectionForEntityType(entityType) {
  if (typeof entityType !== 'string' || entityType === '') return null;
  if (Object.hasOwn(ENTITY_COLLECTION_EXCEPTIONS, entityType)) return ENTITY_COLLECTION_EXCEPTIONS[entityType];
  const camel = entityType.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  return `${camel}s`;
}

/** @spec IAM-VIS-029, IAM-VIS-030 */
function canSeeAuditEvent(actor, record, view) {
  if (actor.isAdministrator) return true;
  if (typeof record.action !== 'string' || record.action.startsWith('user.')) return false;
  const collection = collectionForEntityType(record.entityType);
  if (collection === null) return false;
  if (collection === 'system') return canSee(actor, 'system', { entityType: 'system' }, view);
  if (record.entityId == null || typeof view?.get !== 'function') return false;
  const entity = view.get(collection, record.entityId);
  if (!entity) return false;
  return canSee(actor, collection, entity, view);
}

// ---------------------------------------------------------------------------
// canSee

/**
 * Whether the actor may see the record. One function for every collection.
 * @spec IAM-VIS-001, IAM-VIS-002, IAM-VIS-005, IAM-VIS-023, IAM-VIS-027, IAM-VIS-028, IAM-VIS-044, IAM-VIS-045, IAM-VIS-046, IAM-VIS-047, IAM-ACTOR-002, IAM-ACTOR-003, IAM-SCOPE-007
 * @param {object} actor IAM Actor
 * @param {string} collection
 * @param {object} record
 * @param {{ get: Function, list: Function }} [view]
 * @returns {boolean}
 */
export function canSee(actor, collection, record, view) {
  if (!isUserActor(actor) || record == null || typeof record !== 'object') return false;

  switch (collection) {
    case 'evaluations':
      return evaluationViewFor(actor, record) !== 'none';
    case 'careNavigators':
      return canSeeCareNavigator(actor, record, view);
    case 'snippets':
      if (actor.isAdministrator) return true;
      return !isSoftDeleted(record) && inProgramScope(actor, record.programCode);
    case 'recurrenceCases':
      // RECUR's shared role rule (cases are never soft-deleted).
      // @spec IAM-VIS-012, IAM-VIS-013, IAM-VIS-014, IAM-VIS-015
      return canSeeRecurrenceCase(actor, record);
    case 'recurrencePolicies':
      return canSeeRecurrencePolicy(actor, record);
    // @spec NOTIF-MODEL-025
    case 'notifications':
      return record.recipientUserId != null && record.recipientUserId === actor.userId;
    case 'reportDefinitions':
      return canSeeReportDefinition(actor, record);
    case 'users':
      // Every signed-in user receives the whole directory; `project` decides the projection.
      return true;
    case 'auditEvents':
      return canSeeAuditEvent(actor, record, view);
    case 'slaOwnerEpisodes':
      return false;
    // @spec NOTIF-MODEL-026
    case 'system':
      return actor.isAdministrator === true;
    default:
      if (REFERENCE_COLLECTIONS.has(collection)) return canSeeReference(actor, collection, record);
      if (GOVERNANCE_COLLECTIONS.has(collection)) return canSeeGovernance(actor, collection, record);
      return false;
  }
}

// ---------------------------------------------------------------------------
// scopeFilter

function programList(actor) {
  return [...actor.programCodes].sort();
}

/**
 * Repository query constraints equivalent to canSee for lists: every record
 * canSee admits matches, and program scope and the recipient rule are applied
 * in the query itself. Null means no constraint.
 * @spec IAM-IFACE-001, IAM-APPLY-001, IAM-APPLY-002, IAM-SCOPE-004, IAM-SCOPE-007, IAM-VIS-003, IAM-VIS-023, IAM-VIS-044
 * @param {object} actor IAM Actor
 * @param {string} collection
 * @returns {object | null}
 */
export function scopeFilter(actor, collection) {
  if (!isUserActor(actor)) return { ...NOTHING };
  if (collection === 'notifications') return { recipientUserId: actor.userId };
  if (collection === 'slaOwnerEpisodes') return { ...NOTHING };
  // @spec IAM-SCOPE-002: an Administrator's lists are not narrowed by program, inactive programs included.
  if (actor.isAdministrator) return null;

  const programs = programList(actor);
  const role = actor.role;
  switch (collection) {
    case 'evaluations':
    case 'snippets':
    case 'programCalendars':
      return { programCode: programs };
    case 'programSlaConfigs':
      return FRONT_LINE_ROLES.has(role) ? { ...NOTHING } : { programCode: programs };
    case 'breachCategories':
      return FRONT_LINE_ROLES.has(role) ? { programCode: programs, active: true } : { programCode: programs };
    case 'flags':
      return { programCodes: programs };
    case 'programs':
      return { ids: programs };
    case 'recurrenceCases':
      return role === QA_LEAD || role === OPS_LEAD || role === PROGRAM_DIRECTOR ? { programCode: programs } : { ...NOTHING };
    case 'recurrencePolicies':
      return POLICY_READER_ROLES.has(role) ? { programCode: [...programs, null] } : { ...NOTHING };
    case 'slaConfigurationRequests':
    case 'breachCategoryChangeSets':
    case 'slaConfigurationHistory':
      return GOVERNANCE_READER_ROLES.has(role) ? { programCode: programs } : { ...NOTHING };
    case 'reportDefinitions':
      return role === OPS_PERSONNEL ? { ...NOTHING } : null;
    case 'careNavigators':
    case 'auditEvents':
    case 'users':
    case 'rubrics':
    case 'settings':
    case 'encounterTypes':
      // Visibility here depends on references or is organization-wide; canSee decides per record.
      return null;
    default:
      return { ...NOTHING };
  }
}
