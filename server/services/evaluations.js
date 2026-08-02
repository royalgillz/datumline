// EVAL's service layer (evaluation-workflow design: Code modules
// `server/services/evaluations.js`; Action Processing, Permission
// declarations; Programs Deactivated with Open Work).
//
// - `EVALUATION_HANDLERS`: every handler of the transition table keyed by
//   the 17 EVAL action names (create, update and submit from drafting.js;
//   the review, coaching, correction and lifecycle handlers from their own
//   modules). server/components/eval.js registers them.
// - `permissionDeclarations()`: the Permission declarations table, handed to
//   IAM's `iam.declarePermissions` at register time.
// - `programOpenWork(tx, programCode)`: the open-work list MDATA's
//   deactivation preview and guard read.
// - `snippetUseCount(tx, snippetId)` and `returnDecisionCount(tx,
//   programCode, code)`: the counts MDATA's `referencesTo` reads, across
//   live and soft-deleted evaluations.
// Test data only: this module holds no record and no PHI.
import { canActOnStage, openAttemptOf } from '../../src/domain/sla.js';
import { acceptCoaching, bulkAcceptCoaching, returnCoaching, saveCoachingDraft, submitCoaching } from './evaluations/coaching.js';
import { adminReopen, correctCareNavigator, correctEncounter } from './evaluations/corrections.js';
import { create, submit, update } from './evaluations/drafting.js';
import { deleteDraft, restoreDraft } from './evaluations/lifecycle.js';
import { assignToOperations, bulkAssignToOperations, closeNotEscalated, returnForRework } from './evaluations/review.js';

/** The handler of each EVAL create and action, keyed by action name (EVAL design, Transition table). */
// @spec EVAL-CHECK-013, EVAL-STATE-021, EVAL-SEED-001
export const EVALUATION_HANDLERS = Object.freeze({
  create,
  update,
  submit,
  closeNotEscalated,
  returnForRework,
  assignToOperations,
  bulkAssignToOperations,
  saveCoachingDraft,
  submitCoaching,
  returnCoaching,
  acceptCoaching,
  bulkAcceptCoaching,
  adminReopen,
  correctEncounter,
  correctCareNavigator,
  deleteDraft,
  restoreDraft,
});

/**
 * The directory `canActOnStage` reads, holding only the acting user's entry
 * built from the Actor: the writer rebuilt the Actor from an active user
 * record, and the check reads no other user.
 */
function actorDirectory(actor) {
  return [{ id: actor.userId, name: null, role: actor.role, status: 'active', programCodes: [...(actor.programCodes ?? [])] }];
}

/**
 * A predicate that consults `canActOnStage` only while an attempt of one of
 * `stages` is open; `whenNone(actor, record)` answers when no attempt is
 * open, and any other open stage passes (the status step decides).
 */
// @spec SLA-OWNER-028
function stageOwner(stages, whenNone = () => true) {
  return (actor, record) => {
    if (!record) return true;
    const open = openAttemptOf(record);
    if (!open) return whenNone(actor, record);
    return stages.includes(open.stageType) ? canActOnStage(open, actor, actorDirectory(actor)) : true;
  };
}

const assignedQas = (actor, record) => actor.userId === record?.assignedQasUserId;
const qasStage = stageOwner(['qas_submission', 'qas_rework'], assignedQas);
const reviewStage = stageOwner(['qa_lead_review']);
const verificationStage = stageOwner(['qa_lead_verification']);
const draftKeeper = (actor, record) => actor.isAdministrator === true || assignedQas(actor, record);
const assignedOps = (actor, record) => actor.userId === record?.assignedOpsUserId;

const AUTHOR = 'evaluation.author';
const REVIEW = 'evaluation.review';
const COACH = 'evaluation.coach';
const CORRECT = 'evaluation.correct';
const ADMINISTER = 'evaluation.administer';

/**
 * The 17 permission declarations `{ action, capability, responsibility }`
 * (EVAL design, Permission declarations). `evaluations.reassignSlaOwner` is
 * SLA's declaration, never EVAL's.
 */
// @spec EVAL-CHECK-026, EVAL-CHECK-004, EVAL-CHECK-011, SLA-OWNER-025, SLA-OWNER-026, SLA-OWNER-027, SLA-OWNER-031, SLA-OWNER-032
// @spec EVAL-REC-013, EVAL-CHECK-005, EVAL-CHECK-006, EVAL-CHECK-007, EVAL-CHECK-008, EVAL-CHECK-010, EVAL-CHECK-012, EVAL-CORR-003, SLA-OWNER-030
export function permissionDeclarations() {
  return [
    ['create', AUTHOR, null],
    ['update', AUTHOR, qasStage],
    ['submit', AUTHOR, qasStage],
    ['deleteDraft', [AUTHOR, ADMINISTER], draftKeeper],
    ['restoreDraft', [AUTHOR, ADMINISTER], draftKeeper],
    ['saveCoachingDraft', COACH, assignedOps],
    ['submitCoaching', COACH, assignedOps],
    ['closeNotEscalated', REVIEW, reviewStage],
    ['returnForRework', REVIEW, reviewStage],
    ['assignToOperations', REVIEW, reviewStage],
    ['bulkAssignToOperations', REVIEW, reviewStage],
    ['returnCoaching', REVIEW, verificationStage],
    ['acceptCoaching', REVIEW, verificationStage],
    ['bulkAcceptCoaching', REVIEW, verificationStage],
    ['correctEncounter', CORRECT, null],
    ['correctCareNavigator', CORRECT, null],
    ['adminReopen', ADMINISTER, null],
  ].map(([name, capability, responsibility]) => ({ action: `evaluations.${name}`, capability, responsibility }));
}

/** The stages of the open-work list, in EVAL's workflow order: live drafts first. */
const OPEN_WORK_STAGES = Object.freeze(['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered']);

/**
 * The program's open work `[{ stage, count, evaluationIds }]`: live drafts,
 * then the in-flight statuses; soft-deleted drafts, closed evaluations and
 * other programs are left out, and so is every stage with no evaluation.
 * @param {{ list: Function }} tx
 * @param {string} programCode
 */
// @spec EVAL-IFACE-012
export function programOpenWork(tx, programCode) {
  const open = tx.list('evaluations', { programCode }).filter((e) => !e.deleted);
  return OPEN_WORK_STAGES.map((stage) => {
    const evaluationIds = open.filter((e) => e.status === stage).map((e) => e.id);
    return { stage, count: evaluationIds.length, evaluationIds };
  }).filter((entry) => entry.count > 0);
}

/**
 * The number of version `snippetUses` entries naming the snippet, over every
 * version of every evaluation, soft-deleted included. Reads only.
 * @param {{ list: Function }} tx
 * @param {string} snippetId
 */
// @spec EVAL-SNIP-004
export function snippetUseCount(tx, snippetId) {
  let count = 0;
  for (const e of tx.list('evaluations', { includeDeleted: true })) {
    for (const version of e.versions ?? []) count += (version.snippetUses ?? []).filter((use) => use.snippetId === snippetId).length;
  }
  return count;
}

/**
 * The number of `returned_for_rework` review decisions of the program's
 * evaluations, soft-deleted included, whose `returnReasonCodes` hold the
 * code, once per decision. Reads only.
 * @param {{ list: Function }} tx
 * @param {string} programCode
 * @param {string} code
 */
// @spec EVAL-SNIP-004
export function returnDecisionCount(tx, programCode, code) {
  let count = 0;
  for (const e of tx.list('evaluations', { programCode, includeDeleted: true })) {
    for (const d of e.reviewDecisions ?? []) {
      if (d.decision === 'returned_for_rework' && (d.returnReasonCodes ?? []).some((entry) => entry.code === code)) count += 1;
    }
  }
  return count;
}
