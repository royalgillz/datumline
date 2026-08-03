// The quality, rubric, review and coaching metric family (reporting design:
// Metric Catalog, Quality and Review and coaching). Every quality figure
// reads the counted version's snapshot (EVAL's `countedVersion`); work in
// flight is the work family's.
import { CLASSIFICATION_KEYS } from '../../constants.js';
import { localDateOf } from '../../dates.js';
import { isNumericRating, NA_RATING } from '../../scoring.js';
import { countedVersion } from '../../workflow.js';

import { closureDateKey, coachingReturnDateKey, decisionDateKey, encounterDateKey, evaluationDateKey, shiftDateKey } from '../periods.js';
import { occurrencesOf } from '../populations.js';
import { closureRow, coachingReturnRow, decisionRow, evaluationRow, evaluatorOf, occurrenceRow, rubricResultRow, splitOf } from '../rows.js';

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

/** A counted version whose fields reporting reads fail their shape (`invalid_record`). */
function invalidVersion(version) {
  return (
    !version ||
    typeof version.content !== 'object' ||
    version.content === null ||
    typeof version.programCode !== 'string' ||
    !CLASSIFICATION_KEYS.includes(version.scoreClassification) ||
    !(version.score === null || version.score === undefined || Number.isFinite(version.score))
  );
}

// ---------------------------------------------------------------------------
// Shared selections

/** Submitted evaluations dated in the period (counted version, else latest version). */
function submittedInPeriod(ctx) {
  return memo(ctx, 'submitted', () => ctx.inPeriod(ctx.population('submitted_evaluations'), evaluationDateKey));
}

/** Counted evaluations dated in the period with a valid counted version, and the exclusions. */
function countedInPeriod(ctx) {
  return memo(ctx, 'counted', () => {
    const { included, excluded } = ctx.inPeriod(ctx.population('counted_evaluations'), evaluationDateKey);
    const valid = [];
    let invalid = 0;
    for (const evaluation of included) {
      const version = countedVersion(evaluation);
      if (invalidVersion(version)) invalid += 1;
      else valid.push({ evaluation, version });
    }
    return { valid, excluded: { missing_encounter_date: excluded.missing_encounter_date.length, invalid_record: invalid } };
  });
}

const countedRow = (ctx) => ({ evaluation }) => evaluationRow(evaluation, ctx, { counted: true });

function countFigure(rows, excluded = {}) {
  return { value: rows.length, n: rows.length, excluded: counts(excluded), drillRows: { population: rows } };
}

function rateFigure(numeratorRows, denominatorRows, excluded = {}, extra = {}) {
  return {
    numerator: numeratorRows.length,
    denominator: denominatorRows.length,
    n: denominatorRows.length,
    excluded: counts(excluded),
    drillRows: { numerator: numeratorRows, denominator: denominatorRows },
    ...extra,
  };
}

const mean = (values) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const hasFlagOfKind = (version, kind) => Object.values(version.content.flags ?? {}).some((flag) => flag?.kind === kind);

// ---------------------------------------------------------------------------
// Evaluations and quality

// @spec RPT-QUAL-001
function submitted(ctx) {
  const { included, excluded } = submittedInPeriod(ctx);
  return countFigure(
    included.map((e) => evaluationRow(e, ctx)),
    { missing_encounter_date: excluded.missing_encounter_date.length },
  );
}

// @spec RPT-QUAL-003, RPT-QUAL-004, RPT-QUAL-014, RPT-COUNT-002, RPT-COUNT-003, RPT-COUNT-005, RPT-COUNT-008
function awaitingValidation(ctx) {
  const { included, excluded } = submittedInPeriod(ctx);
  const groups = { awaiting_first_validation: [], awaiting_revalidation: [] };
  for (const e of included) {
    if (countedVersion(e) !== null) continue;
    const group = e.validation?.validatedVersionNumber == null ? 'awaiting_first_validation' : 'awaiting_revalidation';
    groups[group].push(evaluationRow(e, ctx));
  }
  const rows = [...groups.awaiting_first_validation, ...groups.awaiting_revalidation];
  return { ...countFigure(rows, { missing_encounter_date: excluded.missing_encounter_date.length }), groups, split: splitOf(groups) };
}

// @spec RPT-QUAL-002, RPT-COUNT-004, RPT-COUNT-006, RPT-COUNT-007, RPT-COUNT-009, RPT-COUNT-011, RPT-VALUE-023
function countedEvaluations(ctx) {
  const { valid, excluded } = countedInPeriod(ctx);
  return countFigure(valid.map(countedRow(ctx)), excluded);
}

// @spec RPT-QUAL-005, RPT-QUAL-006, RPT-VALUE-023
function avgScore(ctx) {
  const { valid, excluded } = countedInPeriod(ctx);
  const scored = valid.filter(({ version }) => Number.isFinite(version.score));
  const rows = scored.map(countedRow(ctx));
  return {
    value: mean(scored.map(({ version }) => version.score)),
    n: scored.length,
    excluded: counts({ ...excluded, no_score: valid.length - scored.length }),
    drillRows: { population: rows },
  };
}

// @spec RPT-QUAL-007, RPT-QUAL-008
function classificationRate(classification) {
  return (ctx) => {
    const { valid, excluded } = countedInPeriod(ctx);
    const toRow = countedRow(ctx);
    return rateFigure(valid.filter(({ version }) => version.scoreClassification === classification).map(toRow), valid.map(toRow), excluded);
  };
}

// @spec RPT-QUAL-009, RPT-QUAL-011
function flagRate(kind) {
  return (ctx) => {
    const { valid, excluded } = countedInPeriod(ctx);
    const toRow = countedRow(ctx);
    return rateFigure(valid.filter(({ version }) => hasFlagOfKind(version, kind)).map(toRow), valid.map(toRow), excluded);
  };
}

function periodOccurrences(ctx) {
  return memo(ctx, 'occurrences', () => occurrencesOf(countedInPeriod(ctx).valid.map(({ evaluation }) => evaluation)));
}

/** The most recent recorded name in the period and the other names. */
function namesOf(entries, fallback) {
  const named = entries.filter((e) => e.name != null).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  const label = named.at(-1)?.name ?? fallback;
  return { label, alsoRecordedAs: [...new Set(named.map((e) => e.name))].filter((name) => name !== label).sort() };
}

// @spec RPT-QUAL-010, RPT-QUAL-012, RPT-QUAL-013, RPT-COUNT-010, RPT-COUNT-013, RPT-COUNT-014
function occurrenceCount(select, { named = false } = {}) {
  return (ctx, params) => {
    const { occurrences, unplaceable } = periodOccurrences(ctx);
    const chosen = occurrences.filter((o) => select(o, params));
    const { excluded } = countedInPeriod(ctx);
    const figure = countFigure(chosen.map(occurrenceRow), { ...excluded, invalid_record: excluded.invalid_record + unplaceable });
    if (!named) return figure;
    const entries = chosen.flatMap((o) => o.evaluations.map((e) => ({ name: countedVersion(e)?.content?.flags?.[o.flagCode]?.nameSnapshot ?? null, at: o.encounterAtIso ?? '', id: e.id })));
    return { ...figure, ...namesOf(entries, null) };
  };
}

// ---------------------------------------------------------------------------
// Rubrics

function rubricEntries(ctx, params) {
  const code = params.rubricCode;
  return countedInPeriod(ctx).valid.flatMap(({ evaluation, version }) => {
    const result = version.content.results?.[code];
    if (!result) return [];
    if (params.careNavigatorId !== undefined && version.content.careNavigatorId !== params.careNavigatorId) return [];
    return [{ evaluation, version, result }];
  });
}

/** The rubric row's label, other recorded names and weight range; the library label only when no snapshot names it. */
// @spec RPT-RUBRIC-008, RPT-RUBRIC-009, RPT-RUBRIC-010, RPT-RUBRIC-011, RPT-RUBRIC-012
function rubricIdentity(ctx, entries, code) {
  const library = (ctx.snapshot.rubrics ?? []).find((r) => r.code === code && r.deleted == null)?.name ?? code;
  const names = namesOf(
    entries.map(({ evaluation, version, result }) => ({ name: result.nameSnapshot ?? null, at: version.content.encounterLocal ?? '', id: evaluation.id })),
    library,
  );
  const weights = entries.map(({ result }) => result.weightSnapshot).filter((w) => Number.isFinite(w));
  return { ...names, weightRange: weights.length > 0 ? { min: Math.min(...weights), max: Math.max(...weights) } : null };
}

const isNa = (rating) => rating === NA_RATING;

// @spec RPT-RUBRIC-001, RPT-RUBRIC-002, RPT-RUBRIC-003, RPT-RUBRIC-006, RPT-RUBRIC-007
function rubricAverage(ctx, params) {
  const entries = rubricEntries(ctx, params);
  const numeric = entries.filter(({ result }) => isNumericRating(result.rating));
  const { excluded } = countedInPeriod(ctx);
  return {
    value: mean(numeric.map(({ result }) => result.rating)),
    n: numeric.length,
    excluded: counts(excluded),
    drillRows: { population: numeric.map(({ evaluation, version }) => rubricResultRow(evaluation, version, params.rubricCode)) },
    ...rubricIdentity(ctx, entries, params.rubricCode),
  };
}

// @spec RPT-RUBRIC-004, RPT-RUBRIC-005, RPT-RUBRIC-007
function rubricCount(test) {
  return (ctx, params) => {
    const entries = rubricEntries(ctx, params);
    const rows = entries.filter(({ result }) => test(result.rating)).map(({ evaluation, version }) => rubricResultRow(evaluation, version, params.rubricCode));
    return { ...countFigure(rows, countedInPeriod(ctx).excluded), ...rubricIdentity(ctx, entries, params.rubricCode) };
  };
}

// ---------------------------------------------------------------------------
// Review decisions, closures and returns

function decisionsInPeriod(ctx) {
  return memo(ctx, 'decisions', () => ctx.inPeriod(ctx.population('review_decisions'), (d) => decisionDateKey(d, ctx.calendarFor(d.evaluation.programCode))).included);
}

const toDecisionRow = (d) => decisionRow(d, d.evaluation);

// @spec RPT-REVIEW-001, RPT-REVIEW-005, RPT-REVIEW-007
function decisions(ctx) {
  return countFigure(decisionsInPeriod(ctx).map(toDecisionRow));
}

const DISPOSITIONS = new Set(['assigned_to_operations', 'not_escalated']);

// @spec RPT-REVIEW-002, RPT-REVIEW-003, RPT-REVIEW-004, RPT-REVIEW-005, RPT-REVIEW-007
function escalationRate(ctx) {
  const dispositions = decisionsInPeriod(ctx).filter((d) => DISPOSITIONS.has(d.decision));
  return rateFigure(dispositions.filter((d) => d.decision === 'assigned_to_operations').map(toDecisionRow), dispositions.map(toDecisionRow), {}, { denominatorLabel: 'dispositions' });
}

// @spec RPT-REVIEW-006, RPT-REVIEW-007
function returnRate(ctx) {
  const all = decisionsInPeriod(ctx);
  return rateFigure(all.filter((d) => d.decision === 'returned_for_rework').map(toDecisionRow), all.map(toDecisionRow));
}

const ms = (iso) => Date.parse(iso);

/** Coaching returns between the latest Assign to Operations decision before the closure and the closure. */
export function returnCountOf(closure, evaluation) {
  const at = ms(closure.atIso);
  const assigned = (evaluation.reviewDecisions ?? []).filter((d) => d.decision === 'assigned_to_operations' && ms(d.decidedAtIso) <= at).map((d) => ms(d.decidedAtIso));
  const since = assigned.length > 0 ? Math.max(...assigned) : -Infinity;
  return (evaluation.coachingHistory ?? []).filter((h) => h.endedKind === 'returned_to_operations' && ms(h.endedAtIso) >= since && ms(h.endedAtIso) <= at).length;
}

/** Coaching closures dated in the period, each with its closure row. */
export function closuresInPeriod(ctx) {
  return memo(ctx, 'closures', () =>
    ctx
      .inPeriod(ctx.population('coaching_closures'), (c) => closureDateKey(c, ctx.calendarFor(c.evaluation.programCode)))
      .included.map((closure) => ({ closure, row: closureRow(closure, closure.evaluation, { returnCount: returnCountOf(closure, closure.evaluation) }) })),
  );
}

// @spec RPT-REVIEW-008, RPT-REVIEW-009
function firstPassAcceptance(ctx) {
  const rows = closuresInPeriod(ctx).map(({ row }) => row);
  return rateFigure(rows.filter((row) => row.returnCount === 0), rows);
}

/** Coaching returns dated in the period. */
export function returnsInPeriod(ctx) {
  return memo(ctx, 'returns', () => ctx.inPeriod(ctx.population('coaching_returns'), (h) => coachingReturnDateKey(h, ctx.calendarFor(h.evaluation.programCode))).included);
}

// @spec RPT-REVIEW-010
function coachingReturns(ctx) {
  return countFigure(returnsInPeriod(ctx).map((h) => coachingReturnRow(h, h.evaluation)));
}

const careNavigatorOf = (evaluation) => (countedVersion(evaluation) ?? evaluation).content?.careNavigatorId ?? null;

/**
 * The mean counted score in the 30 days after the latest accepted coaching
 * closure of the Care Navigator dated in the period (its date key in the
 * program's zone, as every closure is dated), minus the 30 days before; the
 * windows compare encounter date keys with the closure's date key in the
 * evaluation's frozen zone; null unless both sides hold 3 or more evaluations.
 */
// @spec RPT-REVIEW-011, RPT-REVIEW-012, RPT-PERIOD-006
function scoreChangeAfter(ctx, params) {
  const cn = params.careNavigatorId;
  const closureKey = (c) => localDateOf(c.atIso, (countedVersion(c.evaluation) ?? c.evaluation).content?.timezone);
  const closures = ctx.inPeriod(
    ctx.population('coaching_closures').filter((c) => careNavigatorOf(c.evaluation) === cn),
    (c) => closureDateKey(c, ctx.calendarFor(c.evaluation.programCode)),
  ).included;
  const groups = { before: [], after: [] };
  const latest = closures.sort((a, b) => ms(a.atIso) - ms(b.atIso)).at(-1);
  const sides = { before: [], after: [] };
  if (latest) {
    const key = closureKey(latest);
    const windows = { before: [shiftDateKey(key, -30), shiftDateKey(key, -1)], after: [shiftDateKey(key, 1), shiftDateKey(key, 30)] };
    for (const evaluation of ctx.population('counted_evaluations')) {
      const version = countedVersion(evaluation);
      if (version?.content?.careNavigatorId !== cn || !Number.isFinite(version.score)) continue;
      const date = encounterDateKey(version.content);
      for (const side of ['before', 'after']) {
        if (date && date >= windows[side][0] && date <= windows[side][1]) {
          sides[side].push(version.score);
          groups[side].push(evaluationRow(evaluation, ctx, { counted: true }));
        }
      }
    }
  }
  const enough = sides.before.length >= 3 && sides.after.length >= 3;
  const rows = [...groups.before, ...groups.after];
  return { value: enough ? mean(sides.after) - mean(sides.before) : null, n: rows.length, excluded: {}, drillRows: { population: rows }, groups };
}

/** Median or mean of `timeToSubmitBusinessHours` over submitted evaluations dated in the period. */
// @spec RPT-REVIEW-013, RPT-REVIEW-014, RPT-REVIEW-015, RPT-REVIEW-016
function timeToSubmit(ctx, params) {
  const { included, excluded } = submittedInPeriod(ctx);
  const measured = included.filter((e) => Number.isFinite(e.timeToSubmitBusinessHours));
  const hours = measured.map((e) => e.timeToSubmitBusinessHours);
  return {
    value: params.statistic === 'mean' ? mean(hours) : median(hours),
    n: measured.length,
    excluded: counts({ missing_encounter_date: excluded.missing_encounter_date.length, not_measured: included.length - measured.length }),
    drillRows: { population: measured.map((e) => ({ ...evaluationRow(e, ctx), encounterDate: evaluationDateKey(e), timeToSubmitBusinessHours: e.timeToSubmitBusinessHours })) },
  };
}

/** The quality, rubric, review and coaching evaluators. */
export const QUALITY_EVALUATORS = Object.freeze({
  'evaluations.submitted': evaluatorOf(submitted),
  'quality.evaluations': evaluatorOf(countedEvaluations),
  'quality.awaiting_validation': evaluatorOf(awaitingValidation),
  'quality.avg_score': evaluatorOf(avgScore),
  'quality.classification_mix': evaluatorOf((ctx, params) => classificationRate(params.classification)(ctx)),
  'quality.meets_rate': evaluatorOf(classificationRate('meets_standard')),
  'quality.red_flag_rate': evaluatorOf(flagRate('red_flag')),
  'quality.critical_failure_rate': evaluatorOf(flagRate('critical_failure')),
  'quality.red_flag_occurrences': evaluatorOf(occurrenceCount((o) => o.flagKind === 'red_flag')),
  'quality.critical_failure_occurrences': evaluatorOf(occurrenceCount((o) => o.flagKind === 'critical_failure')),
  'quality.flags_by_code': evaluatorOf(occurrenceCount((o, params) => o.flagCode === params.flagCode, { named: true })),
  'rubric.avg_rating': evaluatorOf(rubricAverage),
  'rubric.rated_count': evaluatorOf(rubricCount(isNumericRating)),
  'rubric.na_count': evaluatorOf(rubricCount(isNa)),
  'rubric.care_navigator_avg_rating': evaluatorOf(rubricAverage),
  'review.decisions': evaluatorOf(decisions),
  'review.escalation_rate': evaluatorOf(escalationRate),
  'review.return_rate': evaluatorOf(returnRate),
  'coaching.first_pass_acceptance': evaluatorOf(firstPassAcceptance),
  'coaching.returns': evaluatorOf(coachingReturns),
  'coaching.score_change_after': evaluatorOf(scoreChangeAfter),
  'submission.time_to_submit': evaluatorOf(timeToSubmit),
});
