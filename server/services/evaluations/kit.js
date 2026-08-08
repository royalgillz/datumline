// EVAL's transaction kit, shared by the action handlers (sub-slice 2e build
// contract, B1; evaluation-workflow design: Action Processing, Interfaces
// with Other Components, Counting Rule, Active-Time Measurement).
//
// - `createEvalDeps(platform)`: every sibling function EVAL reaches, through
//   `platform.use`, resolved once at register time.
// - `toAppError(error)`: an SLA rule failure as DATA's `AppError`.
// - `programContext`, `openStage`, `continueStage`, `endStage`: SLA attempt
//   effects inside the action transaction, with the program's calendar,
//   configuration and active breach categories, `tx.now` and IDs from `tx`.
// - `lifecycleAudit`, `notifyRequest`, `recheckRequest`, `afterChange`,
//   `withActiveTime`: the audit event, NOTIF requests, RECUR call and
//   active-time recording of an action.
// No function here reads the ambient clock.
import {
  closeOpenAttempt,
  continueWithdrawnAttempt,
  openAttempt,
  openAttemptOf,
  SlaError,
  withdrawOpenAttempt,
} from '../../../src/domain/sla.js';
import { SlaTimeRangeError } from '../../../src/domain/businessHours.js';
import { recordActiveTime } from '../../../src/domain/workflow.js';
import { AppError, statusOf } from '../../http/errors.js';

/** The sibling functions EVAL uses, by component (build contract, Shared conventions, Siblings). */
const SIBLINGS = Object.freeze({
  iam: ['directory'],
  mdata: [
    'programByCode',
    'careNavigatorById',
    'draftConfigFor',
    'isEligibleCareNavigator',
    'isEligibleEncounterType',
    'organizationSettings',
    'snippetById',
    'isEligibleReturnReason',
    'activeReturnReasons',
  ],
  sla: ['onAttemptOpened', 'recordBreach'],
  recur: ['onEvaluationChanged'],
});

/** SLA's error statuses (SLA design, component error code table), for an assembly that has not registered them. */
const SLA_STATUS = Object.freeze({
  BREACH_DOCUMENTATION_REQUIRED: 422,
  DEFAULT_OWNER_INELIGIBLE: 422,
  ATTEMPT_NOT_ACTIVE: 409,
  VALIDATION_FAILED: 422,
  INTEGRITY_VIOLATION: 500,
});

/**
 * `{ iam: { directory }, mdata: {...}, sla: { onAttemptOpened, recordBreach },
 * recur: { onEvaluationChanged } }`, each a `platform.use` handle.
 * @param {{ use: (name: string) => Function }} platform
 */
export function createEvalDeps(platform) {
  return Object.fromEntries(
    Object.entries(SIBLINGS).map(([component, names]) => [component, Object.fromEntries(names.map((name) => [name, platform.use(`${component}.${name}`)]))]),
  );
}

/**
 * An `SlaError` as an `AppError` with the same code, message, fields and
 * details and the status of SLA's code table; any other value unchanged.
 * @param {unknown} error
 */
// @spec EVAL-API-012
export function toAppError(error) {
  // A business-hour range failure inside an attempt handler is a defect, never a user error (SLA-HOURS-008).
  if (error instanceof SlaTimeRangeError) return new AppError({ code: 'INTEGRITY_VIOLATION', status: 500, details: {} });
  if (!(error instanceof SlaError)) return error;
  const status = statusOf(error.code) ?? SLA_STATUS[error.code] ?? 500;
  return new AppError({ code: error.code, status, message: error.message, fields: error.fields, details: error.details });
}

/** Runs `fn`, rethrowing an `SlaError` as its `AppError`. */
async function slaCall(fn) {
  try {
    return await fn();
  } catch (error) {
    throw toAppError(error);
  }
}

/**
 * The program, its business calendar and SLA configuration records, and its
 * active breach categories `[{ id, label, order, kind }]` in order.
 * @param {object} tx
 * @param {ReturnType<typeof createEvalDeps>} deps
 * @param {string} programCode
 */
export async function programContext(tx, deps, programCode) {
  const [program, calendars, configs, categories] = await Promise.all([
    deps.mdata.programByCode(tx, programCode),
    tx.list('programCalendars', { programCode }),
    tx.list('programSlaConfigs', { programCode }),
    tx.list('breachCategories', { programCode }),
  ]);
  return {
    program,
    calendar: calendars[0] ?? null,
    slaConfig: configs[0] ?? null,
    activeCategories: categories
      .filter((category) => category.active)
      .map(({ id, label, order, kind }) => ({ id, label, order, kind }))
      .sort((a, b) => a.order - b.order),
  };
}

function attemptIds(tx) {
  return { attemptId: tx.allocateId('ATT'), ownershipEntryId: tx.allocateId('OWN') };
}

/**
 * Opens a stage through SLA's `openAttempt` at `tx.now` under the program's
 * calendar and SLA configuration, then lets SLA start a missing-owner
 * episode (`sla.onAttemptOpened`). `directory` defaults to IAM's directory
 * read in `tx`.
 * @spec SLA-CAL-002, SLA-ATTEMPT-002, SLA-ATTEMPT-004
 * @returns {Promise<{ evaluation: object, attemptId: string }>}
 */
// @spec EVAL-IFACE-015, EVAL-CHECK-023, SLA-STAGE-028
export async function openStage(tx, deps, evaluation, { stageType, owner, startBasis, effectiveSeverity = null, directory }) {
  const dir = directory ?? (await deps.iam.directory(tx));
  const { calendar, slaConfig } = await programContext(tx, deps, evaluation.programCode);
  const ids = attemptIds(tx);
  const next = await slaCall(() =>
    openAttempt(evaluation, { stageType, owner, atIso: tx.now, startBasis, effectiveSeverity, calendar, slaConfig, directory: dir, ids }),
  );
  await deps.sla.onAttemptOpened(tx, { evaluation: next, attemptId: ids.attemptId, directory: dir, now: tx.now });
  return { evaluation: next, attemptId: ids.attemptId };
}

/**
 * Continues the latest withdrawn attempt through SLA's
 * `continueWithdrawnAttempt` (restore), then `sla.onAttemptOpened`.
 * @returns {Promise<{ evaluation: object, attemptId: string }>}
 */
// @spec EVAL-IFACE-015
export async function continueStage(tx, deps, evaluation, { owner, directory }) {
  const dir = directory ?? (await deps.iam.directory(tx));
  const ids = attemptIds(tx);
  const next = await slaCall(() => continueWithdrawnAttempt(evaluation, { atIso: tx.now, owner, directory: dir, ids }));
  await deps.sla.onAttemptOpened(tx, { evaluation: next, attemptId: ids.attemptId, directory: dir, now: tx.now });
  return { evaluation: next, attemptId: ids.attemptId };
}

/**
 * Completes (`kind: 'complete'`) or withdraws (`kind: 'withdraw'`) the open
 * attempt at `tx.now` with the program's active breach categories; a
 * `noncompliant` close records the breach through `sla.recordBreach` as a
 * system effect. With no open attempt nothing changes and `closed` is null.
 * @spec SLA-RECORD-002, EVAL-IFACE-016, SLA-BREACH-019
 * @returns {Promise<{ evaluation: object, closed: { attemptId: string, outcome: string } | null, breachAuditEventId: string | null }>}
 */
export async function endStage(tx, deps, evaluation, { kind, closureReason, actorUserId = tx.actor?.userId ?? null, breach = null }) {
  const open = openAttemptOf(evaluation);
  if (!open) return { evaluation, closed: null, breachAuditEventId: null };
  const { activeCategories } = await programContext(tx, deps, evaluation.programCode);
  const end = kind === 'withdraw' ? withdrawOpenAttempt : closeOpenAttempt;
  const next = await slaCall(() => end(evaluation, { atIso: tx.now, closureReason, actorUserId, breach, activeCategories }));
  const attempt = next.slaAttempts.find((a) => a.id === open.id);
  const breachAuditEventId =
    attempt.outcome === 'noncompliant' ? ((await deps.sla.recordBreach(tx, { evaluation: next, attempt, systemEffect: true })) ?? null) : null;
  return { evaluation: next, closed: { attemptId: attempt.id, outcome: attempt.outcome }, breachAuditEventId };
}

/** True for a change whose field names the MRN, whose values never enter an audit event. */
const isMrnField = (field) => /(^|\.)mrn$/.test(String(field ?? ''));

/**
 * Appends the action's one `evaluation.<event>` audit event, `details`
 * carrying `closedAttemptId`, `outcome` and `openedAttemptId` (null when
 * none). An MRN change keeps its field with null values. Returns the event ID.
 * @param {object} tx
 * @param {{ action: string, evaluation: object, changes?: Array<{ field: string, from: unknown, to: unknown }>, details?: object, reason?: string | null }} event
 * @returns {Promise<string>}
 */
// @spec EVAL-CHECK-013, EVAL-CHECK-017, IAM-MRN-013
export async function lifecycleAudit(tx, { action, evaluation, changes, details = {}, reason }) {
  const event = {
    action: action.startsWith('evaluation.') ? action : `evaluation.${action}`,
    entityType: 'evaluation',
    entityId: evaluation.id,
    programCode: evaluation.programCode,
    details: { closedAttemptId: null, outcome: null, openedAttemptId: null, ...details },
  };
  if (changes) event.changes = changes.map((c) => (isMrnField(c.field) ? { field: c.field, from: null, to: null } : c));
  if (reason !== undefined) event.reason = reason;
  const stored = await tx.appendAudit(event);
  return stored.id;
}

/**
 * A NOTIF `notify` request for the evaluation: no recipients, MRN or free
 * text; `context` only the keys NOTIF declares for the type.
 * @spec NOTIF-ACTOR-005
 */
export function notifyRequest(evaluation, { type, occurrenceRef, actorUserId = null, causedByUserId = null, context = {} }) {
  return {
    kind: 'notify',
    type,
    entity: { entityType: 'evaluation', entityId: evaluation.id },
    programCode: evaluation.programCode,
    occurrenceRef,
    actorUserId,
    causedByUserId,
    context,
  };
}

/** A NOTIF `recheck` request naming the evaluation, for an action that moves work without a notify request. */
// @spec EVAL-IFACE-010, NOTIF-REQ-012
export function recheckRequest(evaluation) {
  return { kind: 'recheck', entity: { entityType: 'evaluation', entityId: evaluation.id } };
}

function sameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Calls RECUR's `onEvaluationChanged` when the counting rule requires it:
 * the action changed `validation`, created a version, or deleted or
 * restored a draft (`before` null for a create).
 * @spec EVAL-COUNT-011, RECUR-CASE-033
 */
export async function afterChange(tx, deps, before, after, { action, actorUserId }) {
  const changed =
    (before?.versions?.length ?? 0) !== (after.versions?.length ?? 0) ||
    (before !== null && before !== undefined && (!sameJson(before.validation, after.validation) || Boolean(before.deleted) !== Boolean(after.deleted)));
  if (!changed) return;
  await deps.recur.onEvaluationChanged(tx, before ?? null, after, { kind: 'evaluation_action', evaluationId: after.id, evaluationAction: action, actorUserId });
}

/**
 * Records the request's `activeSeconds` for the acting user against
 * `attemptId` (null: nothing), `source` `seed` for a seed transaction and
 * `client` otherwise. Call it before the action closes that attempt.
 * @spec EVAL-ACTIVE-003, EVAL-ACTIVE-004, EVAL-ACTIVE-005, EVAL-ACTIVE-007
 */
// @spec EVAL-ACTIVE-008, EVAL-SEED-001
export function withActiveTime(evaluation, { input, attemptId, actor, tx }) {
  return recordActiveTime(evaluation, {
    attemptId,
    userId: actor.userId,
    activeSeconds: input?.activeSeconds,
    atIso: tx.now,
    source: tx.source === 'seed' ? 'seed' : 'client',
  });
}
