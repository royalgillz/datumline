// The review family (reporting design: Why work is returned; Ratings changed
// in review). `review.return_reasons` reads the QA Lead returns of the
// Review decisions population by decision date; the three agreement figures
// read the rating pairs of the Review cycles population, dated by the
// validating decision, through the statistics functions. No figure or row
// here names a QAS (RPT-AGREE-010).
import { isNumericRating } from '../../scoring.js';
import { exactAgreement, weightedKappa, withinOneAgreement } from '../../statistics.js';

import { decisionDateKey, reviewCycleDateKey } from '../periods.js';
import { evaluatorOf, ratingPairRow, returnDecisionRow, versionOf } from '../rows.js';

const MEMO = new WeakMap();

/** One computation per request context and name. */
function memo(ctx, name, compute) {
  if (!MEMO.has(ctx)) MEMO.set(ctx, new Map());
  const cache = MEMO.get(ctx);
  if (!cache.has(name)) cache.set(name, compute());
  return cache.get(name);
}

/** `{ reason: count }` without the zero counts. */
function counts(map) {
  return Object.fromEntries(Object.entries(map).filter(([, n]) => n > 0));
}

// ---------------------------------------------------------------------------
// Why work is returned

/** The grouping key of a cited target: the rubric code or header path, `whole_evaluation` for none. */
const WHOLE_EVALUATION = 'whole_evaluation';
const targetKeyOf = (target) => (typeof target === 'string' && target !== '' ? target : WHOLE_EVALUATION);

/** The QA Lead returns dated in the period by decision date in the program zone. */
function returnsInPeriod(ctx) {
  return memo(ctx, 'returns', () =>
    ctx
      .inPeriod(ctx.population('review_decisions'), (d) => decisionDateKey(d, ctx.calendarFor(d.evaluation.programCode)))
      .included.filter((d) => d.decision === 'returned_for_rework'),
  );
}

const citationsOf = (decision, code) => (decision.returnReasonCodes ?? []).filter((entry) => entry?.code === code);

/** The latest `labelSnapshot` of the code in the period, and the other labels sorted. */
function labelsOf(returns, code) {
  const entries = returns
    .flatMap((d) => citationsOf(d, code).map((entry) => ({ label: entry.labelSnapshot, at: d.decidedAtIso ?? '', id: d.id })))
    .filter((entry) => typeof entry.label === 'string')
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  const label = entries.at(-1)?.label ?? null;
  return { label, alsoRecordedAs: [...new Set(entries.map((e) => e.label))].filter((l) => l !== label).sort() };
}

/**
 * `review.return_reasons[reasonCode]`: each return citing the code counted
 * once, `groups` its decision rows by cited target (a decision in every
 * target row it cites the code for), and the returns with no code excluded
 * as `no_reason_code` with their rows. `ctx.targetGroup` narrows the figure
 * to one target row of the `target` grouping.
 */
// @spec RPT-REVIEW-017, RPT-REVIEW-018, RPT-REVIEW-019, RPT-REVIEW-020, RPT-VALUE-023
function returnReasons(ctx, params) {
  const code = params.reasonCode;
  const returns = returnsInPeriod(ctx);
  const groups = {};
  const citing = [];
  for (const decision of returns) {
    const cited = citationsOf(decision, code);
    if (cited.length === 0) continue;
    const row = returnDecisionRow(decision, decision.evaluation);
    const targets = [...new Set(cited.map((entry) => targetKeyOf(entry.target)))];
    for (const key of targets) (groups[key] ??= []).push(row);
    if (ctx.targetGroup === undefined || ctx.targetGroup === null || targets.includes(ctx.targetGroup)) citing.push(row);
  }
  const uncoded = returns.filter((d) => (d.returnReasonCodes ?? []).length === 0).map((d) => returnDecisionRow(d, d.evaluation));
  return {
    value: citing.length,
    n: citing.length,
    excluded: counts({ no_reason_code: uncoded.length }),
    excludedRows: { no_reason_code: uncoded },
    drillRows: { population: citing },
    groups,
    ...labelsOf(returns, code),
  };
}

// ---------------------------------------------------------------------------
// Ratings changed in review

const KAPPA_OPTIONS = Object.freeze({ categories: Object.freeze([1, 2, 3, 4, 5]), weights: 'quadratic' });

/** The reworked review cycles whose validating decision is dated in the period. */
function cyclesInPeriod(ctx) {
  return memo(ctx, 'cycles', () => ctx.inPeriod(ctx.population('review_cycles'), (c) => reviewCycleDateKey(c, ctx.calendarFor(c.evaluation.programCode))).included);
}

const resultOf = (evaluation, versionNumber, code) => {
  const results = versionOf(evaluation, versionNumber)?.content?.results;
  return results && Object.hasOwn(results, code) ? results[code] : null;
};

/**
 * The rating pairs of one rubric code over the cycles in the period: one per
 * cycle whose submitted and validated versions both hold the code; a code in
 * only one of them is excluded as `rubric_not_in_both`.
 */
// @spec RPT-AGREE-001, RPT-AGREE-002, RPT-AGREE-003
function ratingPairs(ctx, code) {
  return memo(ctx, `pairs:${code}`, () => {
    const pairs = [];
    let notInBoth = 0;
    for (const cycle of cyclesInPeriod(ctx)) {
      const submitted = resultOf(cycle.evaluation, cycle.submittedVersionNumber, code);
      const validated = resultOf(cycle.evaluation, cycle.validatedVersionNumber, code);
      if (submitted && validated) pairs.push({ submitted: submitted.rating, validated: validated.rating, row: ratingPairRow(cycle, code, submitted, validated) });
      else if (submitted || validated) notInBoth += 1;
    }
    return { pairs, excluded: counts({ rubric_not_in_both: notInBoth }) };
  });
}

const isNumericPair = (pair) => isNumericRating(pair.submitted) && isNumericRating(pair.validated);
const rowsOf = (pairs) => pairs.map((pair) => pair.row);

function rate(numerator, denominator, excluded) {
  return { numerator: numerator.length, denominator: denominator.length, n: denominator.length, excluded, drillRows: { numerator: rowsOf(numerator), denominator: rowsOf(denominator) } };
}

/**
 * Pairs whose ratings differ, `na` its own value, over every pair: the counts
 * are the complement of exactAgreement; the drill lists hold the same pairs.
 */
// @spec RPT-AGREE-004
function ratingsChanged(ctx, params) {
  const { pairs, excluded } = ratingPairs(ctx, params.rubricCode);
  const exact = exactAgreement(pairs.map((pair) => [pair.submitted, pair.validated]));
  return {
    ...rate(pairs.filter((pair) => pair.submitted !== pair.validated), pairs, excluded),
    numerator: exact.denominator - exact.numerator,
    denominator: exact.denominator,
    n: exact.denominator,
  };
}

/**
 * Numeric pairs within one point over numeric pairs: the counts come from
 * withinOneAgreement over the numeric pairs, the same set the drill lists hold.
 */
// @spec RPT-AGREE-005
function ratingWithinOne(ctx, params) {
  const { pairs, excluded } = ratingPairs(ctx, params.rubricCode);
  const numeric = pairs.filter(isNumericPair);
  const within = withinOneAgreement(numeric.map((pair) => [pair.submitted, pair.validated]));
  return {
    ...rate(numeric.filter((pair) => Math.abs(pair.submitted - pair.validated) <= 1), numeric, excluded),
    numerator: within.numerator,
    denominator: within.denominator,
    n: within.denominator,
  };
}

/** Quadratic weighted kappa over the numeric pairs on 1 to 5; null below 20 pairs or with no variation. */
// @spec RPT-AGREE-006, RPT-AGREE-007, RPT-AGREE-008
function ratingKappa(ctx, params) {
  const { pairs, excluded } = ratingPairs(ctx, params.rubricCode);
  const numeric = pairs.filter(isNumericPair);
  const kappa = weightedKappa(
    numeric.map((pair) => [pair.submitted, pair.validated]),
    KAPPA_OPTIONS,
  );
  return { value: kappa.value, n: numeric.length, excluded, drillRows: { population: rowsOf(numeric) } };
}

/** Frozen evaluators of the review family. */
export const REVIEW_EVALUATORS = Object.freeze({
  'review.return_reasons': evaluatorOf(returnReasons),
  'review.ratings_changed': evaluatorOf(ratingsChanged),
  'review.rating_within_one': evaluatorOf(ratingWithinOne),
  'review.rating_kappa': evaluatorOf(ratingKappa),
});
