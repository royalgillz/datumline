// EVAL's QA Lead review decision handlers (evaluation-workflow design: QA
// Lead Review Decisions, Return reason codes, Bulk actions, Transition table,
// Counting Rule, Pipeline and check order) and the helpers the other B5
// handler modules share (coaching.js, corrections.js, lifecycle.js).
//
// Every handler is `(tx, { input, record, targetId, item, actor })`, runs
// after DATA's steps 1 to 12.1 (schema, visibility, `baseVersion`,
// permission, responsibility, soft-deleted record), checks the status
// precondition, then business validation in DATA's sub-order
// (`BULK_ITEM_NOT_ELIGIBLE`, `BREACH_DOCUMENTATION_REQUIRED`,
// `DEFAULT_OWNER_INELIGIBLE`, `VALIDATION_FAILED`, one response listing every
// failing path), then applies the SLA effects through B1's kit, updates the
// record, calls RECUR where the counting rule requires it, appends the one
// lifecycle audit event and queues the NOTIF request. Time is `tx.now`.
// Test data only: this module holds no record and no PHI.

import {
  actionRequirements,
  breachRequirement,
  defaultOwnerFor,
  missingOwnerReason,
  openAttemptOf,
  validateBreachDocumentation,
} from '../../../src/domain/sla.js';
import { isHighOrCritical } from '../../../src/domain/classification.js';
import { TRANSITIONS } from '../../../src/domain/workflow.js';
import { AppError, invalidTransition, pickWinningError } from '../../http/errors.js';
import { afterChange, createEvalDeps, endStage, lifecycleAudit, notifyRequest, openStage, programContext, toAppError, withActiveTime } from './kit.js';

const MIN_TEXT = 10;

// ---------------------------------------------------------------------------
// Shared helpers (B5 handler modules)

/**
 * Wraps a handler so an SLA rule failure becomes its `AppError` and an
 * `SlaTimeRangeError` (a defect in an attempt handler) becomes
 * `500 INTEGRITY_VIOLATION`.
 * @spec SLA-HOURS-008
 */
export function handler(fn) {
  return async (tx, ctx, deps) => {
    try {
      return await fn(tx, { ...ctx, deps: deps ?? createEvalDeps(tx) });
    } catch (error) {
      throw toAppError(error);
    }
  };
}

/** `409 INVALID_TRANSITION` unless the transition table lists the record's status for `action`. */
// @spec EVAL-ERR-008
export function requireStatus(record, action) {
  const { from } = TRANSITIONS[action];
  if (!from.includes(record.status)) throw invalidTransition(record, from);
}

/** True when trimmed text is shorter than the 10-character minimum (absent counts as empty). */
// @spec EVAL-REC-023
export const tooShort = (value) => typeof value !== 'string' || value.trim().length < MIN_TEXT;

/** The 10-character message for a field. */
export const atLeastTen = (what) => `Enter ${what} of at least 10 characters.`;

/**
 * Business validation in DATA's sub-order. `fields` are the action's own
 * failing paths (`VALIDATION_FAILED`); `breach` checks the open attempt's
 * breach documentation when `closes` is true; `owner` checks the user who
 * will own a stage the action opens (`{ stageType, userId, chosen, field }`;
 * a chosen owner fails on `field`, a default one with
 * `DEFAULT_OWNER_INELIGIBLE`); `bulkReason` fails a bulk item first.
 * Throws the winning error carrying every failing path and details block.
 * @spec SLA-OWNER-017, SLA-OWNER-019, SLA-BREACH-004, EVAL-BULK-008, EVAL-BULK-009
 */
// @spec EVAL-ERR-010, EVAL-ERR-003, EVAL-ERR-004, EVAL-ERR-006, SLA-BREACH-027
export async function checkBusiness(tx, deps, record, { fields = {}, closes = false, breach, owner = null, directory = [], bulkReason = null }) {
  const failures = [];
  if (bulkReason) {
    failures.push(
      new AppError({ code: 'BULK_ITEM_NOT_ELIGIBLE', status: 422, message: 'This evaluation needs its own decision panel.', details: { reason: bulkReason } }),
    );
  }
  const required = closes ? breachRequirement(record, tx.now) : null;
  if (required) {
    const { activeCategories } = await programContext(tx, deps, record.programCode);
    const result = validateBreachDocumentation(breach, activeCategories);
    if (!result.ok) {
      failures.push(
        new AppError({
          code: 'BREACH_DOCUMENTATION_REQUIRED',
          status: 422,
          message: 'This stage is overdue. Document the breach to continue.',
          fields: result.fields,
          details: { ...required, categories: activeCategories },
        }),
      );
    }
  }
  if (owner) {
    const user = directory.find((u) => u.id === owner.userId) ?? null;
    const reason = missingOwnerReason(
      { programCode: record.programCode, stageType: owner.stageType, ownershipHistory: [{ ownerKind: 'user', ownerUserId: owner.userId, releasedAtIso: null }] },
      directory,
    );
    if (reason !== null && owner.chosen) {
      fields = { ...fields, [owner.field]: 'Choose an active user assigned to this program who can take this stage.' };
    } else if (reason !== null) {
      const text = `${user?.name ?? 'The previous owner'} can no longer take this stage. Choose another owner.`;
      failures.push(
        new AppError({
          code: 'DEFAULT_OWNER_INELIGIBLE',
          status: 422,
          message: text,
          fields: { nextStageOwnerUserId: text },
          details: { stageType: owner.stageType, defaultOwnerUserId: owner.userId ?? null, reason },
        }),
      );
    }
  }
  if (Object.keys(fields).length > 0) failures.push(new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields }));
  if (failures.length > 0) throw pickWinningError(failures);
}

/** The owner of a user stage the action opens: the named next owner, or the stage's default owner. */
// @spec EVAL-IFACE-017
export function nextOwner(record, stageType, nextStageOwnerUserId, directory, field = 'nextStageOwnerUserId') {
  const named = typeof nextStageOwnerUserId === 'string';
  const userId = named ? nextStageOwnerUserId : defaultOwnerFor(record, stageType, directory).ownerUserId;
  return { stageType, userId, chosen: named, field };
}

/** The kit's owner argument for `openStage` and `continueStage`. */
export const ownerArg = ({ userId, chosen }) => ({ ownerKind: 'user', ownerUserId: userId, chosen });

/** The open attempt's audit details after an action closed `closed` and opened `openedAttemptId`. */
export const attemptDetails = (closed, openedAttemptId = null) => ({
  closedAttemptId: closed?.attemptId ?? null,
  outcome: closed?.outcome ?? null,
  openedAttemptId,
});

/** Directory name of a user, or null. */
export const nameOf = (directory, userId) => directory.find((u) => u.id === userId)?.name ?? null;

/**
 * Writes the action's result: the record update, RECUR's call where the
 * counting rule requires it, the lifecycle audit event and the NOTIF request.
 * `evaluationAction` is the single action name (a bulk item reports its
 * single action).
 */
export async function commitAction(tx, deps, before, after, { evaluationAction, actor, audit, notify }) {
  await tx.update('evaluations', before.id, after);
  await afterChange(tx, deps, before, after, { action: evaluationAction, actorUserId: actor.userId });
  await lifecycleAudit(tx, { evaluation: after, ...audit });
  if (notify) tx.requestNotifications([notify]);
  return { primary: { collection: 'evaluations', id: before.id } };
}

/** The validation state a QA Lead decision sets (Counting Rule). */
const validatedBy = (record, actor, now) => ({
  counted: true,
  validatedVersionNumber: record.currentVersionNumber,
  validatedAtIso: now,
  validatedByUserId: actor.userId,
  basis: 'qa_lead_decision',
});

function decisionEntry(tx, record, actor, closed, extra) {
  return {
    id: tx.allocateId('HIS'),
    decision: extra.decision,
    versionNumber: record.currentVersionNumber,
    decidedAtIso: tx.now,
    decidedByUserId: actor.userId,
    comment: extra.comment ?? null,
    instructions: extra.instructions ?? null,
    assignedOpsUserId: extra.assignedOpsUserId ?? null,
    completedAttemptId: closed.attemptId,
    returnReasonCodes: extra.returnReasonCodes ?? [],
  };
}

/** Completes the open review attempt after recording the decision's active time. */
async function completeReview(tx, deps, record, { input, actor, closureReason }) {
  const open = openAttemptOf(record);
  const timed = withActiveTime(record, { input, attemptId: open.id, actor, tx });
  return endStage(tx, deps, timed, { kind: 'complete', closureReason, actorUserId: actor.userId, breach: input.breach ?? null });
}

// ---------------------------------------------------------------------------
// Decisions

/**
 * `closeNotEscalated`: closes a submitted evaluation, validating its current
 * version. A comment of 10 characters is required when the open review's
 * severity snapshot is High or Critical or the review is overdue.
 * @spec EVAL-STATE-005, EVAL-REVIEW-002, EVAL-REVIEW-003, EVAL-REVIEW-004, EVAL-REVIEW-005, EVAL-REVIEW-006, EVAL-REC-012, EVAL-COUNT-004
 * @spec SLA-STAGE-007, SLA-OUTCOME-007, SLA-ATTEMPT-017
 */
// @spec EVAL-REC-044, EVAL-COUNT-001, EVAL-VERSION-002
export const closeNotEscalated = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'closeNotEscalated');
  const directory = await deps.iam.directory(tx);
  const fields = {};
  if (actionRequirements(record, 'closeNotEscalated', actor, tx.now, directory).comment && tooShort(input.comment)) fields.comment = atLeastTen('a comment');
  await checkBusiness(tx, deps, record, { fields, closes: true, breach: input.breach });

  const { evaluation, closed } = await completeReview(tx, deps, record, { input, actor, closureReason: 'closed_not_escalated' });
  const comment = input.comment || null;
  const closure = { id: tx.allocateId('HIS'), kind: 'not_escalated', atIso: tx.now, byUserId: actor.userId, comment };
  const after = {
    ...evaluation,
    status: 'closed',
    closedAtIso: tx.now,
    closure,
    reviewDecisions: [...record.reviewDecisions, decisionEntry(tx, record, actor, closed, { decision: 'not_escalated', comment })],
    validation: validatedBy(record, actor, tx.now),
  };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'closeNotEscalated',
    actor,
    audit: { action: 'closed_not_escalated', changes: [{ field: 'status', from: record.status, to: 'closed' }], details: attemptDetails(closed) },
    notify: notifyRequest(after, { type: 'evaluation_closed_not_escalated', occurrenceRef: closure.id, actorUserId: actor.userId }),
  });
});

/**
 * `returnForRework`: returns a submitted evaluation to the QAS with frozen
 * return reason codes, opening `qas_rework` for `assignedQasUserId` or the
 * eligible next owner, and takes it out of counts.
 * @spec EVAL-STATE-006, EVAL-REVIEW-007, EVAL-REVIEW-008, EVAL-REVIEW-009, EVAL-REVIEW-016, EVAL-REVIEW-017, EVAL-REVIEW-018, EVAL-REVIEW-019, EVAL-COUNT-005, EVAL-REWORK-010, EVAL-REC-008
 * @spec SLA-STAGE-008, SLA-OWNER-018
 */
// @spec EVAL-CHECK-020, EVAL-COUNT-001, EVAL-VERSION-002
export const returnForRework = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'returnForRework');
  const directory = await deps.iam.directory(tx);
  const fields = {};
  const frozenCodes = input.returnReasonCodes.map((entry, index) => {
    const eligible = deps.mdata.isEligibleReturnReason(tx, record.programCode, entry.code);
    if (!eligible) fields[`returnReasonCodes.${index}.code`] = 'Choose an active return reason of this program.';
    return { code: entry.code, labelSnapshot: eligible?.label ?? null, target: entry.target ?? null };
  });
  const owner = nextOwner(record, 'qas_rework', input.nextStageOwnerUserId, directory);
  await checkBusiness(tx, deps, record, { fields, closes: true, breach: input.breach, owner, directory });

  const completed = await completeReview(tx, deps, record, { input, actor, closureReason: 'returned_for_rework' });
  const opened = await openStage(tx, deps, completed.evaluation, { stageType: 'qas_rework', owner: ownerArg(owner), startBasis: 'transition', directory });
  const entry = {
    id: tx.allocateId('HIS'),
    kind: 'returned',
    round: record.reworkHistory.filter((r) => r.kind === 'returned').length + 1,
    source: 'qa_lead_return',
    returnReason: input.reason,
    reworkTargets: input.reworkTargets ?? [],
    returnedByUserId: actor.userId,
    returnedAtIso: tx.now,
    returnedVersionNumber: record.currentVersionNumber,
    qasReworkAttemptId: opened.attemptId,
  };
  const after = {
    ...opened.evaluation,
    status: 'returned',
    assignedQasUserId: owner.userId,
    reviewDecisions: [
      ...record.reviewDecisions,
      decisionEntry(tx, record, actor, completed.closed, { decision: 'returned_for_rework', returnReasonCodes: frozenCodes }),
    ],
    reworkHistory: [...record.reworkHistory, entry],
    validation: { ...record.validation, counted: false },
  };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'returnForRework',
    actor,
    audit: {
      action: 'returned_for_rework',
      changes: [
        { field: 'status', from: record.status, to: 'returned' },
        { field: 'assignedQasUserId', from: record.assignedQasUserId, to: owner.userId },
      ],
      reason: input.reason,
      details: attemptDetails(completed.closed, opened.attemptId),
    },
    notify: notifyRequest(after, { type: 'evaluation_returned_for_rework', occurrenceRef: entry.id, actorUserId: actor.userId }),
  });
});

/**
 * The shared body of `assignToOperations` and its bulk item: the assignee is
 * an active Operational Personnel user of the program, passed to SLA as a
 * chosen owner; instructions of 10 characters for High or Critical.
 * @spec EVAL-STATE-007, EVAL-REVIEW-010, EVAL-REVIEW-011, EVAL-REVIEW-012, EVAL-REVIEW-013, EVAL-COUNT-004, EVAL-REC-009, EVAL-COACH-002, EVAL-COACH-003
 * @spec SLA-STAGE-009, SLA-OWNER-010
 */
// @spec EVAL-IFACE-006, EVAL-COUNT-001, EVAL-VERSION-002, EVAL-CHECK-023
async function assign(tx, { input, record, actor, deps }, { bulk }) {
  requireStatus(record, bulk ? 'bulkAssignToOperations' : 'assignToOperations');
  const directory = await deps.iam.directory(tx);
  const fields = {};
  const highOrCritical = isHighOrCritical(record.effectiveSeverity);
  if (highOrCritical && tooShort(input.instructions)) fields.instructions = atLeastTen('instructions');
  const owner = { stageType: 'ops_coaching', userId: input.assignedOpsUserId, chosen: true, field: 'assignedOpsUserId' };
  await checkBusiness(tx, deps, record, {
    fields,
    closes: true,
    breach: input.breach,
    owner,
    directory,
    bulkReason: bulk && highOrCritical ? 'high_or_critical' : null,
  });

  const completed = await completeReview(tx, deps, record, { input, actor, closureReason: 'assigned_to_operations' });
  const opened = await openStage(tx, deps, completed.evaluation, { stageType: 'ops_coaching', owner: ownerArg(owner), startBasis: 'transition', directory });
  const instructions = input.instructions || null;
  const decision = decisionEntry(tx, record, actor, completed.closed, { decision: 'assigned_to_operations', instructions, assignedOpsUserId: owner.userId });
  const after = {
    ...opened.evaluation,
    status: 'assigned_ops',
    assignedOpsUserId: owner.userId,
    assignedOpsNameSnapshot: nameOf(directory, owner.userId),
    opsAssigneeUserIds: record.opsAssigneeUserIds.includes(owner.userId) ? record.opsAssigneeUserIds : [...record.opsAssigneeUserIds, owner.userId],
    reviewDecisions: [...record.reviewDecisions, decision],
    coachingResponse: newCoachingResponse(tx, record.coachingHistory.length + 1),
    validation: validatedBy(record, actor, tx.now),
  };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'assignToOperations',
    actor,
    audit: {
      action: 'assigned_to_operations',
      changes: [
        { field: 'status', from: record.status, to: 'assigned_ops' },
        { field: 'assignedOpsUserId', from: record.assignedOpsUserId, to: owner.userId },
      ],
      details: attemptDetails(completed.closed, opened.attemptId),
    },
    notify: notifyRequest(after, { type: 'evaluation_assigned_to_operations', occurrenceRef: decision.id, actorUserId: actor.userId }),
  });
}

/** A coaching response allocated when an `ops_coaching` attempt starts. */
export function newCoachingResponse(tx, attemptNumber, fields = {}) {
  return {
    id: tx.allocateId('HIS'),
    attemptNumber,
    status: 'draft',
    notes: null,
    correctiveAction: null,
    expectedImprovement: null,
    coachingDeliveredDate: null,
    supportingNotes: null,
    careNavigatorResponse: null,
    ...fields,
    savedAtIso: null,
    submittedAtIso: null,
    submittedByUserId: null,
  };
}

/** `assignToOperations`. */
export const assignToOperations = handler((tx, ctx) => assign(tx, ctx, { bulk: false }));

/**
 * One `bulkAssignToOperations` item under the single-action rules, with
 * `BULK_ITEM_NOT_ELIGIBLE` (`high_or_critical`) first; bulk requests carry no
 * breach documentation, so an overdue item fails.
 * @spec EVAL-API-005, EVAL-BULK-001, EVAL-BULK-004, EVAL-BULK-008, EVAL-BULK-009, SLA-BREACH-020, SLA-BREACH-021
 */
// @spec EVAL-ERR-010
export const bulkAssignToOperations = handler((tx, ctx) => assign(tx, ctx, { bulk: true }));
