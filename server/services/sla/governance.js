// SLA configuration and breach category governance (SLA design: SLA
// Configuration Governance; Breach Category Governance; Code modules,
// Registration and Permission declarations; Code modules
// `server/services/sla/governance.js`).
//
// registerSlaGovernance(platform), called by the `sla` component, registers:
//   - the collections `slaConfigurationRequests` (SCR), `breachCategoryChangeSets`
//     (BCS) and `slaConfigurationHistory` (SCH, append-only), owner SLA, with
//     the platform's standard reads (filtered by IAM `canSee`);
//   - the creates and record actions of both governance collections and the
//     `preview` query on `slaConfigurationRequests`;
//   - SLA's own read routes (server/routes/sla.js).
// The prefixes, codes, jobs and permission declarations are the component's.
//
// Each handler runs inside the action's writer transaction after DATA's
// action entry checked visibility, baseVersion and the declared capability.
// It then checks the strict body (every unknown key and failing field at
// once; zod stays inside src/domain/schemas, so the body rules are checked
// here field by field through DATA's `validate`), the program scope (one 422
// on `programCode` for an unknown or out-of-scope program), the actor rule
// of every record action (`governanceActorPermits`: role, requester or
// owner, program scope, orphaned draft; 403 naming the action), the
// status precondition (409 INVALID_TRANSITION), the state conflicts
// (GOVERNANCE_ITEM_OPEN before BASE_REVISION_CHANGED) and the business
// validation of the value or operations, then writes, audits and queues the
// one governance event of the transition.
// Test data only: this module holds no record and no PHI.

import { AppError, invalidTransition } from '../../http/errors.js';
import { parseLocalWallTime } from '../../../src/domain/dates.js';
import {
  breachCategoryChangeSetRecordSchema,
  createChangeSetRequestSchema,
  createConfigurationRequestSchema,
  DIRECT_CHANGE_SET_FIELDS,
  governanceActionSchemas,
  previewConfigurationRequestSchema,
  slaConfigurationHistoryRecordSchema,
  slaConfigurationRequestRecordSchema,
} from '../../../src/domain/schemas/sla.js';
import { applyCategoryOperations, diffValues, governanceActorPermits } from '../../../src/domain/sla.js';
import { slaRoutes } from '../../routes/sla.js';

import {
  activateNow,
  auditItem,
  CHANGE_SETS,
  checkProposal,
  deadlinesUnder,
  governanceEvent,
  liveCategories,
  REQUESTS,
  subjectRecord,
  valueOf,
} from './activation.js';

const OPEN_STATUSES = new Set(['pending_approval', 'scheduled']);
const PROPOSE = 'governance.propose';
const APPROVE = 'governance.approve';
const NOTHING_TO_CHANGE = 'Nothing to change.';

// ---------------------------------------------------------------------------
// Errors

function validationFailure(fields) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields: { ...fields } });
}

function forbidden(action) {
  return new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role or program access does not allow this action.', details: { action } });
}

function governanceItemOpen(collection, id) {
  return new AppError({
    code: 'GOVERNANCE_ITEM_OPEN',
    status: 409,
    message: 'Another change for this program is waiting for approval or activation. Decide or cancel it first.',
    details: { collection, id },
  });
}

function baseRevisionChanged(baseRevision, currentRevision, current) {
  return new AppError({
    code: 'BASE_REVISION_CHANGED',
    status: 409,
    message: 'This was built on an earlier revision. Review the current values and try again.',
    details: { baseRevision, currentRevision, current },
  });
}

// ---------------------------------------------------------------------------
// Body checks

/**
 * The body of a change set create by the actor's capability: an
 * Administrator's direct set needs every field, a Program Director's draft
 * only `programCode` (the registered schema has already checked each field).
 */
// @spec SLA-API-007
function checkChangeSetCreateBody(input, direct) {
  const fields = {};
  for (const name of DIRECT_CHANGE_SET_FIELDS) {
    if (direct && input[name] === undefined) fields[name] = 'This field is required.';
    if (!direct && input[name] !== undefined) fields[name] = 'This field is not allowed.';
  }
  if (Object.keys(fields).length > 0) throw validationFailure(fields);
  return input;
}

// ---------------------------------------------------------------------------
// Shared rules

/** One 422 on `programCode` for an unknown program and one outside the actor's scope (SLA-GOV-024). */
// @spec SLA-GOV-019, SLA-GOV-020, SLA-GOV-024
function assertProgram(view, actor, programCode) {
  const program = view.get('programs', programCode);
  if (program && (actor.isAdministrator || actor.programCodes?.has(programCode))) return;
  throw validationFailure({ programCode: 'Choose a program you are assigned to.' });
}

/** The open (`pending_approval` or `scheduled`) item of a program in a collection, or null. */
// @spec SLA-GOV-025, SLA-CHANGESET-009, SLA-CHANGESET-014
function assertNoOpenItem(view, collection, programCode, subject = null) {
  const open = view.list(collection, {}).find((item) => item.programCode === programCode && OPEN_STATUSES.has(item.status) && (subject === null || item.subject === subject));
  if (open) throw governanceItemOpen(collection, open.id);
}

/**
 * Resolves `activationLocal` in the program calendar's current timezone:
 * all three activation fields null for "on approval", otherwise an instant
 * after `now` and no more than one year ahead.
 */
// @spec SLA-GOV-007, SLA-GOV-027, SLA-CHANGESET-030
function resolveActivation(view, programCode, activationLocal, now) {
  if (activationLocal === null) return { activationLocal: null, timezone: null, activationAtIso: null };
  const { timezone } = subjectRecord(view, 'calendar', programCode);
  const activationAtIso = parseLocalWallTime(activationLocal, timezone);
  const limit = new Date(now);
  limit.setUTCFullYear(limit.getUTCFullYear() + 1);
  if (!activationAtIso || Date.parse(activationAtIso) <= Date.parse(now) || Date.parse(activationAtIso) > limit.getTime()) {
    return { error: 'Choose a date and time after now and no more than one year ahead.' };
  }
  return { activationLocal, timezone, activationAtIso };
}

function prefixed(fields, prefix) {
  return Object.fromEntries(Object.entries(fields).map(([path, message]) => [path ? `${prefix}.${path}` : prefix, message]));
}

function primary(collection, id) {
  return { primary: { collection, id } };
}

// ---------------------------------------------------------------------------
// Configuration requests

/**
 * POST /api/sla-configuration-requests: a Program Director's proposal
 * (`pending_approval`) or an Administrator's direct change (`scheduled`, or
 * activated in this transaction).
 */
// @spec SLA-GOV-002, SLA-GOV-003, SLA-GOV-004, SLA-GOV-005, SLA-GOV-006, SLA-GOV-007, SLA-GOV-008, SLA-GOV-009, SLA-GOV-010, SLA-GOV-011, SLA-GOV-024, SLA-GOV-025, SLA-GOV-026, SLA-GOV-027, SLA-GOV-028, SLA-GOV-042, SLA-GOV-043, SLA-GOV-044, SLA-GOV-058, SLA-API-006
export async function createConfigurationRequest(tx, { input: body, actor }) {
  const { programCode, subject } = body;
  assertProgram(tx, actor, programCode);
  assertNoOpenItem(tx, REQUESTS, programCode, subject);
  const live = subjectRecord(tx, subject, programCode);
  const priorValue = valueOf(live, subject);
  if (live.revision !== body.baseRevision) throw baseRevisionChanged(body.baseRevision, live.revision, priorValue);

  const direct = actor.capabilities.has(APPROVE);
  const activation = resolveActivation(tx, programCode, body.activationLocal, tx.now);
  const check = checkProposal(tx, { programCode, subject, proposedValue: body.proposedValue, startIso: activation.activationAtIso ?? tx.now });
  const fields = prefixed(check.fields, 'proposedValue');
  const changedFields = check.ok ? diffValues(priorValue, check.value) : [];
  if (check.ok && direct && changedFields.length === 0) fields.proposedValue = NOTHING_TO_CHANGE;
  if (activation.error) fields.activationLocal = activation.error;
  if (Object.keys(fields).length > 0) throw validationFailure(fields);

  const request = {
    id: await tx.allocateId('SCR'),
    programCode,
    subject,
    direct,
    baseRevision: body.baseRevision,
    priorValue,
    proposedValue: check.value,
    changedFields,
    requestReason: body.requestReason,
    requestedByUserId: actor.userId,
    requestedAtIso: tx.now,
    status: direct ? 'scheduled' : 'pending_approval',
    activationLocal: activation.activationLocal,
    timezone: activation.timezone,
    activationAtIso: activation.activationAtIso,
    decision: null,
    activatedAtIso: null,
    effectiveFromIso: null,
    activationError: null,
  };
  await tx.insert(REQUESTS, request);
  await auditItem(tx, REQUESTS, request, 'submitted', { changes: changedFields });
  if (direct && request.activationAtIso === null) {
    await activateNow(tx, REQUESTS, request, { now: tx.now, actorUserId: actor.userId });
  } else {
    tx.requestNotifications([governanceEvent(REQUESTS, request, request.status, { actorUserId: actor.userId })]);
  }
  return primary(REQUESTS, request.id);
}

// ---------------------------------------------------------------------------
// Decisions and withdrawal (both collections)

/**
 * approve, reject, cancel and withdraw of a configuration request or change
 * set: the status (the actor rule ran first, `permitted`), then the
 * transition, its audit event and its one governance event. An approval with
 * no activation time activates in this transaction and emits only the
 * activation's event.
 */
// @spec SLA-GOV-012, SLA-GOV-013, SLA-GOV-014, SLA-GOV-015, SLA-GOV-016, SLA-GOV-017, SLA-GOV-029, SLA-GOV-030, SLA-GOV-031, SLA-GOV-032, SLA-GOV-041, SLA-GOV-042, SLA-GOV-043, SLA-GOV-044, SLA-CHANGESET-015, SLA-CHANGESET-016, SLA-CHANGESET-017, SLA-CHANGESET-018, SLA-CHANGESET-019, SLA-CHANGESET-027, NOTIF-GOV-010
function decisionHandler(collection, name) {
  const plan = {
    approve: { from: 'pending_approval', audit: 'approved' },
    reject: { from: 'pending_approval', to: 'rejected', audit: 'rejected' },
    cancel: { from: 'scheduled', to: 'canceled', audit: 'canceled' },
    withdraw: { from: 'pending_approval', to: 'withdrawn', audit: 'withdrawn' },
  }[name];
  return async function decide(tx, { input: body, record, actor }) {
    if (record.status !== plan.from) throw invalidTransition(record, [plan.from]);

    const decision = name === 'withdraw' ? null : { byUserId: actor.userId, atIso: tx.now, reason: body.reason };
    const immediate = name === 'approve' && record.activationAtIso === null;
    const next = { ...record, status: plan.to ?? 'scheduled', decision };
    await tx.update(collection, record.id, next);
    await auditItem(tx, collection, next, plan.audit, decision ? { reason: decision.reason } : {});
    if (immediate) await activateNow(tx, collection, next, { now: tx.now, actorUserId: actor.userId });
    else tx.requestNotifications([governanceEvent(collection, next, next.status, { actorUserId: actor.userId })]);
    return primary(collection, record.id);
  };
}

// ---------------------------------------------------------------------------
// Breach category change sets

/** The change summary of a list of operations: one entry per operation, in order. */
// @spec SLA-CHANGESET-032
function changeSummaryOf(prior, operations) {
  let list = prior;
  return operations.map((operation) => {
    const next = applyCategoryOperations(list, [operation]).value;
    const before = list.find((category) => category.id === operation.breachCategoryId);
    const after = next.find((category) => category.id === operation.breachCategoryId);
    list = next;
    if (operation.op === 'create') return { op: 'create', breachCategoryId: null, labelBefore: null, labelAfter: next[next.length - 1].label };
    if (operation.op === 'reorder') return { op: 'reorder', breachCategoryId: null, labelBefore: null, labelAfter: null };
    return { op: operation.op, breachCategoryId: operation.breachCategoryId, labelBefore: before.label, labelAfter: after.label };
  });
}

/** The proposed list and summary of operations on a list, or every failing `operations.<n>` path (422). */
// @spec SLA-CHANGESET-002, SLA-GOV-053, SLA-CATEGORY-004, SLA-CATEGORY-005, SLA-CATEGORY-006, SLA-CATEGORY-007, SLA-CATEGORY-008
function proposalOf(prior, operations) {
  const result = applyCategoryOperations(prior, operations);
  if (!result.ok) return { fields: result.fields };
  return { priorCategories: prior, proposedCategories: result.value, changeSummary: changeSummaryOf(prior, operations) };
}

/**
 * POST /api/breach-category-change-sets: a Program Director's empty draft on
 * the live revision (one per user and program), or an Administrator's direct
 * set (scheduled, or activated in this transaction).
 */
// @spec SLA-CHANGESET-001, SLA-CHANGESET-003, SLA-CHANGESET-004, SLA-CHANGESET-014, SLA-CHANGESET-020, SLA-CHANGESET-028, SLA-CHANGESET-029, SLA-CHANGESET-030, SLA-CHANGESET-031, SLA-CHANGESET-033, SLA-GOV-024, SLA-API-007, SLA-CHANGESET-008
export async function createChangeSet(tx, { input, actor }) {
  const direct = actor.capabilities.has(APPROVE);
  const body = checkChangeSetCreateBody(input, direct);
  const { programCode } = body;
  assertProgram(tx, actor, programCode);
  const config = subjectRecord(tx, 'sla_config', programCode);
  const prior = liveCategories(tx, programCode);
  const empty = { activationLocal: null, timezone: null, activationAtIso: null, decision: null, activatedAtIso: null, effectiveFromIso: null, activationError: null };

  if (!direct) {
    if (tx.list(CHANGE_SETS, {}).some((set) => set.status === 'draft' && set.programCode === programCode && set.requestedByUserId === actor.userId)) {
      const message = 'You already have a draft change set for this program. Continue that draft.';
      throw new AppError({ code: 'DUPLICATE_KEY', status: 409, message, fields: { programCode: message }, details: { collection: CHANGE_SETS, key: 'programCode' } });
    }
    const draft = {
      id: await tx.allocateId('BCS'),
      programCode,
      status: 'draft',
      direct: false,
      baseCategoriesRevision: config.breachCategoriesRevision,
      operations: [],
      priorCategories: prior,
      proposedCategories: prior,
      changeSummary: [],
      requestReason: null,
      requestedByUserId: actor.userId,
      ...empty,
    };
    await tx.insert(CHANGE_SETS, draft);
    await auditItem(tx, CHANGE_SETS, draft, 'created');
    return primary(CHANGE_SETS, draft.id);
  }

  assertNoOpenItem(tx, CHANGE_SETS, programCode);
  if (config.breachCategoriesRevision !== body.baseCategoriesRevision) throw baseRevisionChanged(body.baseCategoriesRevision, config.breachCategoriesRevision, prior);
  const proposal = proposalOf(prior, body.operations);
  const activation = resolveActivation(tx, programCode, body.activationLocal, tx.now);
  const fields = { ...(proposal.fields ?? {}) };
  if (!proposal.fields && diffValues(prior, proposal.proposedCategories).length === 0) fields.operations = NOTHING_TO_CHANGE;
  if (activation.error) fields.activationLocal = activation.error;
  if (Object.keys(fields).length > 0) throw validationFailure(fields);

  const set = {
    id: await tx.allocateId('BCS'),
    programCode,
    status: 'scheduled',
    direct: true,
    baseCategoriesRevision: body.baseCategoriesRevision,
    operations: body.operations,
    priorCategories: proposal.priorCategories,
    proposedCategories: proposal.proposedCategories,
    changeSummary: proposal.changeSummary,
    requestReason: body.requestReason,
    requestedByUserId: actor.userId,
    ...empty,
    activationLocal: activation.activationLocal,
    timezone: activation.timezone,
    activationAtIso: activation.activationAtIso,
  };
  await tx.insert(CHANGE_SETS, set);
  await auditItem(tx, CHANGE_SETS, set, 'created');
  if (set.activationAtIso === null) await activateNow(tx, CHANGE_SETS, set, { now: tx.now, actorUserId: actor.userId });
  else tx.requestNotifications([governanceEvent(CHANGE_SETS, set, 'scheduled', { actorUserId: actor.userId })]);
  return primary(CHANGE_SETS, set.id);
}

/**
 * actions/update: replaces a draft's operations. The draft keeps its base, or
 * moves to the live revision when the client rebased it.
 */
// @spec SLA-CHANGESET-006, SLA-CHANGESET-007, SLA-CHANGESET-025, SLA-CHANGESET-027
async function updateDraft(tx, { input: body, record }) {
  if (record.status !== 'draft') throw invalidTransition(record, ['draft']);
  const config = subjectRecord(tx, 'sla_config', record.programCode);
  let prior;
  if (body.baseCategoriesRevision === record.baseCategoriesRevision) prior = record.priorCategories;
  else if (body.baseCategoriesRevision === config.breachCategoriesRevision) prior = liveCategories(tx, record.programCode);
  else throw baseRevisionChanged(body.baseCategoriesRevision, config.breachCategoriesRevision, liveCategories(tx, record.programCode));
  const proposal = proposalOf(prior, body.operations);
  if (proposal.fields) throw validationFailure(proposal.fields);
  const next = { ...record, baseCategoriesRevision: body.baseCategoriesRevision, operations: body.operations, ...proposal };
  await tx.update(CHANGE_SETS, record.id, next);
  await auditItem(tx, CHANGE_SETS, next, 'updated');
  return primary(CHANGE_SETS, record.id);
}

/** actions/submit: a draft on the live list becomes `pending_approval`. */
// @spec SLA-CHANGESET-011, SLA-CHANGESET-012, SLA-CHANGESET-014, SLA-CHANGESET-025, SLA-CHANGESET-027, SLA-CHANGESET-028, SLA-CHANGESET-030, SLA-GOV-027
async function submitDraft(tx, { input: body, record, actor }) {
  if (record.status !== 'draft') throw invalidTransition(record, ['draft']);
  assertNoOpenItem(tx, CHANGE_SETS, record.programCode);
  const config = subjectRecord(tx, 'sla_config', record.programCode);
  const prior = liveCategories(tx, record.programCode);
  if (config.breachCategoriesRevision !== record.baseCategoriesRevision) throw baseRevisionChanged(record.baseCategoriesRevision, config.breachCategoriesRevision, prior);
  const proposal = proposalOf(prior, record.operations);
  const activation = resolveActivation(tx, record.programCode, body.activationLocal, tx.now);
  const fields = { ...(proposal.fields ?? {}) };
  if (activation.error) fields.activationLocal = activation.error;
  if (Object.keys(fields).length > 0) throw validationFailure(fields);
  const { activationLocal, timezone, activationAtIso } = activation;
  const next = { ...record, ...proposal, activationLocal, timezone, activationAtIso, status: 'pending_approval', requestReason: body.requestReason };
  await tx.update(CHANGE_SETS, record.id, next);
  await auditItem(tx, CHANGE_SETS, next, 'submitted');
  tx.requestNotifications([governanceEvent(CHANGE_SETS, next, 'pending_approval', { actorUserId: actor.userId })]);
  return primary(CHANGE_SETS, record.id);
}

/** actions/discard: the owner or an Administrator discards a draft (the actor rule ran first, `permitted`); no event. */
// @spec SLA-CHANGESET-010, SLA-CHANGESET-025, SLA-CHANGESET-027
async function discardDraft(tx, { record }) {
  if (record.status !== 'draft') throw invalidTransition(record, ['draft']);
  const next = { ...record, status: 'discarded' };
  await tx.update(CHANGE_SETS, record.id, next);
  await auditItem(tx, CHANGE_SETS, next, 'discarded');
  return primary(CHANGE_SETS, record.id);
}

// ---------------------------------------------------------------------------
// The actor rule of every record action

/**
 * Wraps a record action's handler: `403 FORBIDDEN` naming the action when
 * the actor fails `governanceActorPermits` (role, requester or owner,
 * program scope, orphaned draft), before the handler's status precondition
 * (`409 INVALID_TRANSITION`), so the offer and the check are one rule.
 * @param {(tx: object) => Array<object>} directoryOf IAM's `iam.directory`
 */
// @spec SLA-API-011, SLA-GOV-015, SLA-GOV-016, SLA-CHANGESET-010, SLA-CHANGESET-025
function permitted(collection, name, handler, directoryOf) {
  return function checkedAction(tx, context) {
    if (!governanceActorPermits(context.actor, context.record, name, directoryOf(tx))) throw forbidden(`${collection}.${name}`);
    return handler(tx, context);
  };
}

// ---------------------------------------------------------------------------
// Preview

/**
 * POST /api/sla-configuration-requests/queries/preview: the diff and one
 * example deadline per allowance under the live and the proposed values,
 * validated like a create; writes nothing.
 */
// @spec SLA-GOV-052, SLA-GOV-055, SLA-GOV-056, SLA-GOV-024, SLA-READ-009
export function previewConfigurationRequest(view, { input: body, actor }) {
  if (!actor?.capabilities?.has(PROPOSE) && !actor?.capabilities?.has(APPROVE)) throw forbidden(`${REQUESTS}.preview`);
  const { programCode, subject } = body;
  assertProgram(view, actor, programCode);
  const activation = resolveActivation(view, programCode, body.activationLocal, view.now);
  const startedAtIso = activation.activationAtIso ?? view.now;
  const check = checkProposal(view, { programCode, subject, proposedValue: body.proposedValue, startIso: startedAtIso });
  const fields = prefixed(check.fields, 'proposedValue');
  if (activation.error) fields.activationLocal = activation.error;
  if (Object.keys(fields).length > 0) throw validationFailure(fields);

  const calendar = subjectRecord(view, 'calendar', programCode);
  const slaConfig = subjectRecord(view, 'sla_config', programCode);
  const current = deadlinesUnder(calendar, slaConfig, startedAtIso);
  const proposed = subject === 'calendar' ? deadlinesUnder(check.value, slaConfig, startedAtIso) : deadlinesUnder(calendar, check.value, startedAtIso);
  return {
    changedFields: diffValues(valueOf(subject === 'calendar' ? calendar : slaConfig, subject), check.value),
    exampleDeadlines: current.map((row, i) => ({
      stageType: row.stageType,
      severity: row.severity,
      startedAtIso,
      currentDeadlineIso: row.deadlineIso,
      proposedDeadlineIso: proposed[i].deadlineIso,
    })),
  };
}

// ---------------------------------------------------------------------------
// Registration

const GOVERNANCE_COLLECTION_BASE = Object.freeze({
  owner: 'SLA',
  softDelete: false,
  appendOnly: false,
  appendOnlyArrays: [],
  immutableElements: {},
  embeddedArrays: [],
  naturalKeys: [],
  references: {},
  reads: true,
});

/**
 * Registers SLA's governance collections, creates, actions, the preview query
 * and SLA's read routes. Each body is checked at the pipeline's body schema
 * step by its strict schema from src/domain/schemas/sla.js; each record
 * action checks the actor rule first (`permitted`). `decorate` (the `sla`
 * component's) sets `allowedActions` on both governance collections.
 * @param {object} platform the sla component's platform object
 * @param {{ decorate?: Function }} [options]
 */
// @spec SLA-GOV-036, SLA-GOV-051, SLA-API-006, SLA-API-007, SLA-API-009, SLA-READ-002, SLA-READ-003, SLA-READ-005, SLA-API-004, SLA-GOV-021, SLA-GOV-022, SLA-API-011, SLA-API-012
export function registerSlaGovernance(platform, { decorate } = {}) {
  const directoryOf = platform.use('iam.directory');
  platform.collection(REQUESTS, { ...GOVERNANCE_COLLECTION_BASE, schema: slaConfigurationRequestRecordSchema, idKind: 'SCR', decorate });
  platform.collection(CHANGE_SETS, { ...GOVERNANCE_COLLECTION_BASE, schema: breachCategoryChangeSetRecordSchema, idKind: 'BCS', decorate });
  platform.collection('slaConfigurationHistory', { ...GOVERNANCE_COLLECTION_BASE, schema: slaConfigurationHistoryRecordSchema, idKind: 'SCH', appendOnly: true });

  const decisions = ['approve', 'reject', 'withdraw', 'cancel'];
  const actions = [
    [REQUESTS, 'create', 'create', createConfigurationRequestSchema, createConfigurationRequest],
    ...decisions.map((name) => [REQUESTS, name, 'record', governanceActionSchemas[name], decisionHandler(REQUESTS, name)]),
    [CHANGE_SETS, 'create', 'create', createChangeSetRequestSchema, createChangeSet],
    [CHANGE_SETS, 'update', 'record', governanceActionSchemas.update, updateDraft],
    [CHANGE_SETS, 'submit', 'record', governanceActionSchemas.submit, submitDraft],
    ...decisions.map((name) => [CHANGE_SETS, name, 'record', governanceActionSchemas[name], decisionHandler(CHANGE_SETS, name)]),
    [CHANGE_SETS, 'discard', 'record', governanceActionSchemas.discard, discardDraft],
  ];
  for (const [collection, name, kind, schema, handler] of actions) {
    platform.action({ collection, name, kind, schema, handler: kind === 'record' ? permitted(collection, name, handler, directoryOf) : handler });
  }
  platform.query({ collection: REQUESTS, name: 'preview', schema: previewConfigurationRequestSchema, handler: previewConfigurationRequest });
  platform.routes(slaRoutes);
}
