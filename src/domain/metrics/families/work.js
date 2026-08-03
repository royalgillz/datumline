// The work counts behind My Work and the Insights pages (reporting design:
// Work counts (as of the evaluation instant)). Every count reads the
// reader's current record as of `asOfIso`, carries no comparison, and drills
// to exactly the records it counted. A count whose live states can change
// with time alone lists the instants at which its inclusion would change.
import { isActiveCase, TIER_KEYS } from '../../recurrence.js';
import { attemptLiveState } from '../../sla.js';

import { caseRow, evaluationRow, evaluatorOf, LIVE_STATE_BUCKETS, splitOf } from '../rows.js';

const QAS_STAGES = new Set(['qas_submission', 'qas_rework']);
const QA_LEAD_STAGES = new Set(['qa_lead_review', 'qa_lead_verification']);

const openAttempts = (evaluation) => (evaluation.slaAttempts ?? []).filter((a) => a.closedAtIso == null);
const after = (ctx, instants) => instants.filter((iso) => typeof iso === 'string' && iso > ctx.asOfIso);

function figureOf(rows, extra = {}) {
  return { value: rows.length, n: rows.length, excluded: {}, drillRows: { population: rows }, ...extra };
}

function live(ctx, test) {
  return ctx.population('live_evaluations').filter(test);
}

// @spec RPT-WORK-003
function myDrafts(ctx) {
  return figureOf(live(ctx, (e) => e.status === 'draft' && e.assignedQasUserId === ctx.actor.userId).map((e) => evaluationRow(e, ctx)));
}

// @spec RPT-WORK-004
function myReturned(ctx) {
  return figureOf(live(ctx, (e) => e.status === 'returned' && e.assignedQasUserId === ctx.actor.userId).map((e) => evaluationRow(e, ctx)));
}

/** The live-state bucket of an evaluation: its one open attempt's state, or a Data issue bucket. */
function bucketOf(evaluation, asOfIso) {
  const open = openAttempts(evaluation);
  if (open.length === 0) return 'no_open_attempt';
  if (open.length > 1) return 'multiple_open_attempts';
  return attemptLiveState(open[0], asOfIso);
}

/** A status count split by the live state of the open attempt, every bucket present. */
// @spec RPT-WORK-005, RPT-WORK-006, RPT-WORK-021, RPT-WORK-022, RPT-WORK-023, RPT-WORK-024, RPT-WORK-025, RPT-WORK-026
function liveStateSplit(status) {
  return (ctx) => {
    const groups = Object.fromEntries(LIVE_STATE_BUCKETS.map((bucket) => [bucket, []]));
    const candidates = [];
    for (const evaluation of live(ctx, (e) => e.status === status)) {
      groups[bucketOf(evaluation, ctx.asOfIso)].push(evaluationRow(evaluation, ctx));
      const open = openAttempts(evaluation);
      if (open.length === 1) candidates.push(...after(ctx, [open[0].dueSoonAtIso, open[0].deadlineIso, open[0].followUpAtIso]));
    }
    return figureOf(Object.values(groups).flat(), { groups, split: splitOf(groups), nextChangeCandidates: candidates });
  };
}

/** The latest Assign to Operations decision's instant, or null. */
function latestAssignmentMs(evaluation) {
  const instants = (evaluation.reviewDecisions ?? []).filter((d) => d.decision === 'assigned_to_operations').map((d) => Date.parse(d.decidedAtIso));
  return instants.length > 0 ? Math.max(...instants) : -Infinity;
}

// @spec RPT-WORK-007, RPT-WORK-008
function myCoaching(ctx) {
  const groups = { new: [], returned_to_me: [] };
  for (const evaluation of live(ctx, (e) => e.status === 'assigned_ops' && e.assignedOpsUserId === ctx.actor.userId)) {
    const since = latestAssignmentMs(evaluation);
    const returned = (evaluation.coachingHistory ?? []).some((h) => h.endedKind === 'returned_to_operations' && Date.parse(h.endedAtIso) >= since);
    groups[returned ? 'returned_to_me' : 'new'].push(evaluationRow(evaluation, ctx));
  }
  return figureOf([...groups.new, ...groups.returned_to_me], { groups, split: splitOf(groups) });
}

// @spec RPT-WORK-009
function openOperations(ctx) {
  // Coaching delivered waits on the QA Lead's verification, not on Operations.
  return figureOf(live(ctx, (e) => e.status === 'assigned_ops').map((e) => evaluationRow(e, ctx)));
}

/** Whether an open attempt is one the actor's role counts for Due Soon and Overdue (the stage table). */
function countsForRole(actor, attempt) {
  const ownerId = attempt.ownershipHistory?.at(-1)?.ownerUserId ?? null;
  switch (actor.role) {
    case 'qas':
      return QAS_STAGES.has(attempt.stageType) && ownerId === actor.userId;
    case 'qa_lead':
      return QA_LEAD_STAGES.has(attempt.stageType) && (ownerId === null || ownerId === actor.userId);
    case 'ops_personnel':
      return attempt.stageType === 'ops_coaching' && ownerId === actor.userId;
    case 'ops_lead':
      return attempt.stageType === 'ops_coaching';
    case 'program_director':
      return QA_LEAD_STAGES.has(attempt.stageType);
    case 'administrator':
      return true;
    default:
      return false;
  }
}

/**
 * Evaluations whose counted open attempt is in one of `states`, and the
 * instants at which an attempt would enter or leave the count. A Program
 * Director counts only `overdue_follow_up` (the escalation route), so Due
 * Soon is always zero for that role.
 */
// @spec RPT-WORK-010, RPT-WORK-011, RPT-WORK-012, RPT-WORK-013, RPT-WORK-014, RPT-WORK-015, RPT-WORK-016, RPT-WORK-017, RPT-WORK-030
function stageCount(kind) {
  return (ctx) => {
    const director = ctx.actor.role === 'program_director';
    let states;
    if (kind === 'due_soon') states = director ? [] : ['due_soon'];
    else states = director ? ['overdue_follow_up'] : ['overdue', 'overdue_follow_up'];
    const rows = [];
    const candidates = [];
    for (const evaluation of ctx.population('live_evaluations')) {
      const attempts = openAttempts(evaluation).filter((a) => countsForRole(ctx.actor, a));
      if (attempts.some((a) => states.includes(attemptLiveState(a, ctx.asOfIso)))) rows.push(evaluationRow(evaluation, ctx));
      if (states.length === 0) continue;
      for (const a of attempts) {
        if (kind === 'due_soon') candidates.push(...after(ctx, [a.dueSoonAtIso, a.deadlineIso]));
        else candidates.push(...after(ctx, [director ? a.followUpAtIso : a.deadlineIso]));
      }
    }
    return figureOf(rows, { nextChangeCandidates: candidates });
  };
}

// @spec RPT-WORK-018, RPT-COUNT-012
function criticalOpen(ctx) {
  return figureOf(live(ctx, (e) => e.status !== 'draft' && e.status !== 'closed' && ctx.current(e)?.effectiveSeverity === 'critical').map((e) => evaluationRow(e, ctx)));
}

// @spec RPT-WORK-019
function recurrenceActive(ctx) {
  const groups = Object.fromEntries(TIER_KEYS.map((key) => [key, []]));
  for (const recurrenceCase of ctx.population('recurrence_cases').filter((c) => isActiveCase(c.status))) {
    const key = recurrenceCase.requiredActionKey;
    if (!groups[key]) groups[key] = [];
    groups[key].push(caseRow(recurrenceCase));
  }
  return figureOf(Object.values(groups).flat(), { groups, split: splitOf(groups) });
}

// @spec RPT-WORK-020
function recurrenceRouted(ctx) {
  return figureOf(
    ctx
      .population('recurrence_cases')
      .filter((c) => c.status === 'routed')
      .map((c) => caseRow(c)),
  );
}

/** The work-count evaluators. */
export const WORK_EVALUATORS = Object.freeze({
  'queue.my_drafts': evaluatorOf(myDrafts),
  'queue.my_returned': evaluatorOf(myReturned),
  'queue.awaiting_review': evaluatorOf(liveStateSplit('submitted')),
  'queue.awaiting_verification': evaluatorOf(liveStateSplit('coaching_delivered')),
  'queue.my_coaching': evaluatorOf(myCoaching),
  'queue.open_operations': evaluatorOf(openOperations),
  'queue.due_soon': evaluatorOf(stageCount('due_soon')),
  'queue.overdue': evaluatorOf(stageCount('overdue')),
  'queue.critical_open': evaluatorOf(criticalOpen),
  'queue.recurrence_active': evaluatorOf(recurrenceActive),
  'queue.recurrence_routed': evaluatorOf(recurrenceRouted),
});
