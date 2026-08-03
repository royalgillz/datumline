// EVAL's read projection (evaluation-workflow design: Endpoints, Visibility,
// Allowed Actions and Deadlines in the UI, Evaluation Timeline Data, Code
// modules; decision G44). Every evaluation response body is built here: the
// record read and each list row (server/routes/evaluations.js), the
// create, action and bulk item `data` (DATA's response decorator), and the
// read models that show evaluations (My Work, records search).
//
//   ReadContext = { view, now, iam: { canSee, canPerform, project, directory }, mdata? }
//
// `view` is the committed store read view (the repository or a transaction),
// `now` the ISO instant the read is evaluated at, `iam` IAM's provided
// functions, `mdata.activeReturnReasons` MDATA's provided function, read
// only for `returnReasonOptions`, and `mdata.draftConfigFor`, read only for
// a never-submitted draft's `configDrift`. Both functions return null when
// the reader cannot see the evaluation. No active time.
// Test data only: this module holds no record and no PHI.
import { actionRequirements, attemptView, breachRequirement, canReassign, openAttemptOf } from '../../../src/domain/sla.js';
import { buildEvaluationTimeline } from '../../../src/domain/timeline.js';
import { TRANSITIONS } from '../../../src/domain/workflow.js';
import { queryAudit } from '../../audit/audit-store.js';
import { draftConfigDrift, duplicateMatches } from './drafting.js';

/** The record actions of `POST /api/evaluations/:id/actions/<name>`, in the order allowedActions lists them. */
const READ_ACTIONS = Object.freeze([
  'update',
  'submit',
  'closeNotEscalated',
  'returnForRework',
  'assignToOperations',
  'saveCoachingDraft',
  'submitCoaching',
  'returnCoaching',
  'acceptCoaching',
  'adminReopen',
  'correctEncounter',
  'correctCareNavigator',
  'deleteDraft',
  'restoreDraft',
  'reassignSlaOwner',
]);

/** Actions whose request always carries a reason of at least 10 characters (Transition table; SLA reassignment). */
const REASON_ACTIONS = new Set(['returnForRework', 'returnCoaching', 'adminReopen', 'correctEncounter', 'correctCareNavigator', 'reassignSlaOwner']);

/** IAM's user directory for the read, built once per ReadContext (a list reads it for every row). */
const directories = new WeakMap();
function directoryOf(ctx) {
  if (!directories.has(ctx)) directories.set(ctx, ctx.iam.directory(ctx.view));
  return directories.get(ctx);
}

/**
 * Whether the action passes the visibility-free checks the action entry and
 * the handler run before business validation: permission and responsibility
 * (IAM `canPerform`), the soft-deleted rule, the status precondition and,
 * for `reassignSlaOwner`, SLA's `canReassign`.
 */
function passesChecks(evaluation, actor, action, iam) {
  if (iam.canPerform(actor, `evaluations.${action}`, evaluation) !== null) return false;
  if (evaluation.deleted && action !== 'restoreDraft') return false;
  if (action === 'reassignSlaOwner') return canReassign(evaluation, actor);
  if (!TRANSITIONS[action].from.includes(evaluation.status)) return false;
  return action !== 'restoreDraft' || Boolean(evaluation.deleted);
}

/**
 * `allowedActions` for the reader: `[{ action, requires, minLength }]`.
 * `requires.breach`, `comment` and `nextStageOwner` and `minLength` come
 * from SLA's `actionRequirements` at `now` (adminReopen without a destination).
 */
// @spec EVAL-ACTIONS-001, EVAL-ACTIONS-002, EVAL-ACTIONS-010, EVAL-ACTIONS-011, EVAL-ACTIONS-015, EVAL-ACTIONS-016, SLA-CLOCK-008, SLA-REASSIGN-023, UI-WORK-TABLE-029, EVAL-REVIEW-021
function allowedActionsFor(evaluation, actor, ctx) {
  const out = [];
  for (const action of READ_ACTIONS) {
    if (!passesChecks(evaluation, actor, action, ctx.iam)) continue;
    const sla = actionRequirements(evaluation, action, actor, ctx.now, directoryOf(ctx));
    out.push({
      action,
      requires: {
        reason: REASON_ACTIONS.has(action) || (action === 'deleteDraft' && actor.userId !== evaluation.assignedQasUserId),
        comment: sla.comment,
        instructions: action === 'assignToOperations' && ['high', 'critical'].includes(evaluation.effectiveSeverity),
        breach: sla.breach,
        duplicateAcknowledgement: action === 'submit' && duplicateMatches(ctx.view, { iam: ctx.iam }, evaluation, evaluation.content, actor).length > 0,
        nextStageOwner: sla.nextStageOwner,
        returnReasonCodes: action === 'returnForRework',
      },
      minLength: sla.minLength,
    });
  }
  return out;
}

/** The open attempt in the shared shape (SLA's `attemptView`), or null. */
// @spec EVAL-ACTIONS-003, SLA-READ-007
function activeAttemptOf(evaluation, ctx) {
  const open = openAttemptOf(evaluation);
  return open ? attemptView(open, ctx.now, directoryOf(ctx)) : null;
}

/** `{ attemptId, stageType, deadlineIso, categories }` while breach documentation is required now, else null. */
// @spec EVAL-API-008, EVAL-ACTIONS-004, SLA-READ-008
export function breachRequirementOf(evaluation, ctx) {
  const required = breachRequirement(evaluation, ctx.now);
  if (!required) return null;
  const categories = (ctx.view.list('breachCategories', { programCode: evaluation.programCode }) ?? [])
    .filter((category) => category.active)
    .map(({ id, label, order, kind }) => ({ id, label, order, kind }))
    .sort((a, b) => a.order - b.order);
  return { attemptId: required.attemptId, stageType: required.stageType, deadlineIso: required.deadlineIso, categories };
}

/** `configDrift` of a never-submitted draft against MDATA's active draft configuration; null on every other record. */
// @spec EVAL-API-009, EVAL-DRIFT-001
function configDriftOf(evaluation, projected, ctx) {
  if (evaluation.status !== 'draft' || (evaluation.versions ?? []).length > 0) return null;
  const config = ctx.mdata?.draftConfigFor?.(ctx.view, evaluation.programCode);
  return config ? draftConfigDrift(evaluation.draftConfigBasis ?? null, config, projected.content) : null;
}

/**
 * The single-record projection for the reader, or null when not visible:
 * IAM's projection plus `allowedActions`, `activeAttempt`,
 * `breachRequirement`, `timeline`, `configDrift` and, when `returnForRework`
 * is allowed, `returnReasonOptions`.
 * @param {object} evaluation the stored evaluation
 * @param {object} actor IAM Actor
 * @param {{ view: object, now: string, iam: object, mdata?: object }} ctx
 * @returns {object | null}
 */
// @spec EVAL-API-007, EVAL-VIS-002, EVAL-VIS-017, EVAL-VIS-027, EVAL-ACTIVE-010, EVAL-TIMELINE-001, EVAL-API-009, EVAL-REVIEW-021
export function evaluationProjection(evaluation, actor, ctx) {
  if (!evaluation || ctx.iam.canSee(actor, 'evaluations', evaluation, ctx.view) !== true) return null;
  const projected = ctx.iam.project('evaluations', evaluation, actor, {});
  if (projected == null) return null;
  const allowedActions = allowedActionsFor(evaluation, actor, ctx);
  const out = {
    ...projected,
    allowedActions,
    activeAttempt: activeAttemptOf(evaluation, ctx),
    breachRequirement: breachRequirementOf(evaluation, ctx),
    timeline: buildEvaluationTimeline(evaluation, queryAudit(ctx.view, { entityType: 'evaluation', entityId: evaluation.id })),
    configDrift: configDriftOf(evaluation, projected, ctx),
  };
  if (allowedActions.some((entry) => entry.action === 'returnForRework')) {
    out.returnReasonOptions = ctx.mdata?.activeReturnReasons?.(ctx.view, evaluation.programCode) ?? [];
  }
  return out;
}

/**
 * The `EvaluationSummary` list row for the reader, or null when not visible,
 * every cell from the reader's projection. A summary-projection draft (QA
 * Lead) carries only ID, version, status, program, assigned QAS, created and
 * updated times, `allowedActions` and `activeAttempt`, and no MRN. Every
 * row carries `deleted`: `{ atIso, byUserId, reason }` on a deleted draft
 * (visible only to readers allowed to see deleted drafts), else null.
 * @param {object} evaluation the stored evaluation
 * @param {object} actor IAM Actor
 * @param {{ view: object, now: string, iam: object }} ctx
 * @returns {object | null}
 */
// @spec EVAL-API-010, EVAL-VIS-023, EVAL-ACTIVE-010, IAM-MRN-004, IAM-IFACE-008, RPT-LIST-031, EVAL-API-014, EVAL-COACH-006, EVAL-API-015
export function evaluationSummary(evaluation, actor, ctx) {
  if (!evaluation || ctx.iam.canSee(actor, 'evaluations', evaluation, ctx.view) !== true) return null;
  const p = ctx.iam.project('evaluations', evaluation, actor, {});
  if (p == null) return null;
  const computed = {
    allowedActions: allowedActionsFor(evaluation, actor, ctx).map((entry) => entry.action),
    activeAttempt: activeAttemptOf(evaluation, ctx),
  };
  // Only the assigned QAS and Administrators see a deleted draft (canSee), so a visible deletion is theirs to read.
  const deleted = evaluation.deleted ? { atIso: evaluation.deleted.atIso, byUserId: evaluation.deleted.byUserId, reason: evaluation.deleted.reason } : null;
  const base = { id: p.id, version: p.version, status: p.status, programCode: p.programCode, deleted };
  if (p.content === undefined) {
    return { ...base, assignedQasUserId: p.assignedQasUserId, createdAtIso: p.createdAtIso, updatedAtIso: p.updatedAtIso, ...computed };
  }
  const c = p.content ?? {};
  return {
    ...base,
    careNavigatorId: c.careNavigatorId ?? null,
    careNavigatorNameSnapshot: c.careNavigatorNameSnapshot ?? null,
    qasUserId: p.qasUserId,
    assignedQasUserId: p.assignedQasUserId,
    assignedOpsUserId: p.assignedOpsUserId ?? null,
    score: p.score ?? null,
    scoreClassification: p.scoreClassification ?? null,
    effectiveSeverity: p.effectiveSeverity ?? null,
    flags: Object.entries(c.flags ?? {}).map(([code, flag]) => ({ code, kind: flag.kind })),
    mrnMasked: c.mrnMasked ?? null,
    encounterTypeId: c.encounterTypeId ?? null,
    encounterLocal: c.encounterLocal ?? null,
    encounterAtIso: c.encounterAtIso ?? null,
    timezone: c.timezone ?? null,
    createdAtIso: p.createdAtIso,
    updatedAtIso: p.updatedAtIso,
    // "Draft in progress" on the oversight views (EVAL-COACH-006); the response text stays on the record read.
    coachingDraftSavedAtIso: p.coachingResponse?.status === 'draft' ? (p.coachingResponse.savedAtIso ?? null) : null,
    ...computed,
  };
}
