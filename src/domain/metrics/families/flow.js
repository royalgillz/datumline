// The workflow and ground-truth metric family (reporting design: Metric
// Catalog, Workflow status and transitions, Ground-truth readiness).
// `flow.status_now` reads the live record as of `asOfIso`; `flow.transitions`
// reads the record's own history by transition date; the ground-truth
// figures read counted versions over all time, program filter applied.
import { isNumericRating, NA_RATING } from '../../scoring.js';
import { attemptLiveState } from '../../sla.js';
import { countedVersion } from '../../workflow.js';

import { encounterDateKey } from '../periods.js';
import { evaluationRow, evaluatorOf, LIVE_STATE_BUCKETS, rubricResultRow, splitOf, transitionRow } from '../rows.js';

import { QUALITY_EVALUATORS } from './quality.js';

const openAttempts = (evaluation) => (evaluation.slaAttempts ?? []).filter((a) => a.closedAtIso == null);
const counts = (map) => Object.fromEntries(Object.entries(map).filter(([, n]) => n > 0));

/**
 * The bucket of a live evaluation: its one open attempt's live state, a Data
 * issue bucket, or `not_timed` for a draft with no open attempt because it has
 * no encounter date-time yet.
 */
function statusBucket(evaluation, asOfIso) {
  const open = openAttempts(evaluation);
  if (open.length > 1) return 'multiple_open_attempts';
  if (open.length === 1) return attemptLiveState(open[0], asOfIso);
  return evaluation.status === 'draft' && encounterDateKey(evaluation.content) === null ? 'not_timed' : 'no_open_attempt';
}

// @spec RPT-FLOW-001
function statusNow(ctx, params) {
  const groups = Object.fromEntries([...LIVE_STATE_BUCKETS, 'not_timed'].map((bucket) => [bucket, []]));
  const candidates = [];
  for (const evaluation of ctx.population('live_evaluations').filter((e) => e.status === params.status)) {
    groups[statusBucket(evaluation, ctx.asOfIso)].push(evaluationRow(evaluation, ctx));
    const open = openAttempts(evaluation);
    if (open.length === 1) candidates.push(...[open[0].dueSoonAtIso, open[0].deadlineIso, open[0].followUpAtIso].filter((iso) => typeof iso === 'string' && iso > ctx.asOfIso));
  }
  const rows = Object.values(groups).flat();
  return { value: rows.length, n: rows.length, excluded: {}, drillRows: { population: rows }, groups, split: splitOf(groups), nextChangeCandidates: candidates };
}

// @spec RPT-FLOW-002, RPT-FLOW-003, RPT-FLOW-004, RPT-FLOW-005, RPT-FLOW-006, RPT-FLOW-007
function transitions(ctx, params) {
  const matching = ctx.population('workflow_transitions').filter((t) => t.from === params.from && t.to === params.to);
  const { included, excluded } = ctx.inPeriod(matching, (t) => t.dateKey);
  const rows = included.map((t) => transitionRow(t, t.evaluation));
  return { value: rows.length, n: rows.length, excluded: counts({ missing_encounter_date: excluded.missing_encounter_date.length }), drillRows: { population: rows } };
}

// ---------------------------------------------------------------------------
// Ground-truth readiness: the quality family's counting rule over all time

/** The request context with the page period lifted (all time); programs and filter stay. */
function allTime(ctx) {
  return ctx.withPeriod({ preset: 'custom', fromDate: null, toDate: null, timezone: ctx.timezone });
}

// @spec RPT-TRUTH-001
function groundTruthEvaluations(ctx) {
  return QUALITY_EVALUATORS['quality.evaluations'].figure(allTime(ctx), {});
}

// @spec RPT-TRUTH-004
function criticalFailureExamples(ctx) {
  return QUALITY_EVALUATORS['quality.critical_failure_occurrences'].figure(allTime(ctx), {});
}

/** Every rubric result of the counted versions `groundtruth.evaluations` counts, with its exclusions. */
function countedResults(ctx) {
  const all = allTime(ctx);
  const counted = QUALITY_EVALUATORS['quality.evaluations'].figure(all, {});
  const ids = new Set(counted.drillRows.population.map((row) => row.id));
  const results = all
    .population('counted_evaluations')
    .filter((e) => ids.has(e.id))
    .flatMap((evaluation) => {
      const version = countedVersion(evaluation);
      return Object.entries(version.content.results ?? {}).map(([code, result]) => ({ rating: result?.rating, row: rubricResultRow(evaluation, version, code) }));
    });
  return { results, excluded: counted.excluded };
}

function resultRate(numeratorTest, denominatorTest) {
  return (ctx) => {
    const { results, excluded } = countedResults(ctx);
    const denominator = results.filter(denominatorTest);
    const numerator = denominator.filter(numeratorTest);
    return {
      numerator: numerator.length,
      denominator: denominator.length,
      n: denominator.length,
      excluded,
      drillRows: { numerator: numerator.map((r) => r.row), denominator: denominator.map((r) => r.row) },
    };
  };
}

const isLowRating = ({ rating }) => rating === 1 || rating === 2;

/** The workflow and ground-truth evaluators. */
export const FLOW_EVALUATORS = Object.freeze({
  'flow.status_now': evaluatorOf(statusNow),
  'flow.transitions': evaluatorOf(transitions),
  'groundtruth.evaluations': evaluatorOf(groundTruthEvaluations),
  // @spec RPT-TRUTH-002
  'groundtruth.evidence_coverage': evaluatorOf(resultRate(({ row }) => row.evidenceTimestampPresent, isLowRating)),
  // @spec RPT-TRUTH-003
  'groundtruth.rated_share': evaluatorOf(resultRate(({ rating }) => isNumericRating(rating), ({ rating }) => isNumericRating(rating) || rating === NA_RATING)),
  'groundtruth.critical_failure_examples': evaluatorOf(criticalFailureExamples),
});
