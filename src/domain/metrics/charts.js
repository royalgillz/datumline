// The Insights chart objects of the reporting module (reporting design:
// Charts, chart grammar and chart table; Run-chart signals; Insights Pages
// and Work Counts). `chartFor` computes one chart at one `asOfIso` through
// `computeMetrics` and `drillRows`, so every number a chart draws is a
// MetricValue the drill-down reproduces; `kpiTileFor` computes a KPI tile and
// its 8-week trend.
//
// Every chart object is `{ key, name, headline, subtitle, drillScope, rows,
// ... }`: `headline` the takeaway sentence or null (RPT-CHART-005),
// `subtitle` the statistical subtitle, `drillScope` the request part of a
// drill target (`preset`, `programCodes`, `filter` where set, and
// `storeEpoch`), to which the client adds a mark's MetricValue (key, params,
// basis dates, asOfIso, fingerprint) to encode its drill target, and `rows`
// the chart's marks in drawing order:
//   - score_trend: `rows` one per bucket `{ key, [seriesKey]: value | null,
//     figures: { [seriesKey]: MetricValue }, thresholds }`, `series` `[{ key,
//     label }]` (one `value` series, or one per program in code order),
//     `bucket`, `figure` (the period figure), `pointCount`, `signals` (the
//     runChartSignals result, or null) and `signalNote`;
//   - classification_mix: `rows` one per bucket `{ key, critical, high,
//     medium, meets_standard (shares), figures: { [classification]:
//     MetricValue } }`, `classes` (the stack order, bottom first), `bucket`,
//     `figure` (the period Meets share), `pointCount`;
//   - rubric_heatmap: `rows` `[{ careNavigatorId, name, cells: { [rubricCode]:
//     MetricValue }, average: { value, n, display } }]` in name order,
//     `columns` `[{ rubricCode, label, average: MetricValue }]` in code order;
//   - sla_by_stage: `rows` `[{ stageType, finalized, includingOpen,
//     closedCompliant, closedNoncompliant, openNoncompliant, pending }]` in
//     stage order;
//   - breach_reasons: `rows` `[{ breachCategoryId, label, figure }]` by
//     descending count;
//   - recurrence_tiers: `rows` `[{ tierKey, active, resolved, criticalOverride
//     }]` in tier order, `active` a MetricValue, `resolved` the count of the
//     period's resolutions at that tier, and `resolvedFigure` the period's
//     `recur.resolved` MetricValue;
//   - ops_team_load: `rows` `[{ userId, name, openCoaching, overdue }]` in name
//     order;
//   - queue_aging: `rows` `[{ bucket, count }]` in bucket order and `figure`
//     the `sla.queue_aging` MetricValue (a bar drills with `group: bucket`).
//   - time_to_audit: `rows` one per week `{ key, [stageType]: MetricValue,
//     seeded: { [stageType]: boolean }, counts: { [stageType]: { measured,
//     total } } }`, `stages` in stage order, `bucket` (`week`), `pointCount`
//     and `yDomain`, the shared minutes axis `[0, max]`, `max` the round tick
//     `roundTicks` reaches at or above the largest weekly median (at least 5);
//   - return_reasons: `rows` `[{ reasonCode, label, alsoRecordedAs, figure,
//     cumulativeShare }]`, one per code cited in the period in descending
//     count, ties by code, `figure` the code's `review.return_reasons`
//     MetricValue and `cumulativeShare` the running count over
//     `citationCount` (0 to 1), plus `returnCount` (returns with a code),
//     `citationCount` (the sum of the row counts), `excluded` (`{
//     no_reason_code }`) and `targetSplit` `[{ groupKey, groupLabel, figure
//     }]` (`rubric_ambiguous` through the `target` grouping);
//   - ratings_changed: `rows` `[{ rubricCode, label, changed, withinOne,
//     kappa }]`, one per rubric code with a rating pair in the period, the
//     code's `review.ratings_changed`, `review.rating_within_one` and
//     `review.rating_kappa` MetricValues, in descending share changed, ties
//     by code; `label` is the latest validated `nameSnapshot` and no row
//     carries a QAS field.
// Pure: no clock, no I/O. Test data only: this module holds no record.
import { SLA_STAGE_TYPES } from '../constants.js';
import { TIER_KEYS } from '../recurrence.js';
import { runChartSignals } from '../statistics.js';
import { countedVersion } from '../workflow.js';

import { roundTicks } from './axis.js';
import { METRICS } from './catalog.js';
import { computeMetrics, drillRows } from './engine.js';
import { operationsTeam, SLA_QUEUE_AGING_BUCKETS } from './families/sla.js';
import { bucketKey, bucketsFor, shiftDateKey, trendWindow } from './periods.js';
import { bandThresholds, deltaSentence, hasValue, latestBands, periodText, stagePhrase, withoutN } from './summary.js';

/** The Insights chart keys. */
// No key charts or ranks individual Care Navigators.
// @spec RPT-CHART-032, RPT-CHART-027, RPT-CHART-036
// @spec RPT-CHART-040
export const CHART_KEYS = Object.freeze([
  'score_trend',
  'classification_mix',
  'rubric_heatmap',
  'sla_by_stage',
  'breach_reasons',
  'recurrence_tiers',
  'ops_team_load',
  'queue_aging',
  'time_to_audit',
  'return_reasons',
  'ratings_changed',
]);

/** The smallest top of the shared minutes axis. */
const MINUTES_AXIS_FLOOR = 5;


/** The run-chart options of the score trend (reporting design, Run-chart signals). */
const SIGNAL_OPTIONS = Object.freeze({ minPoints: 10, shiftLength: 6 });

/** The classification mix stack, bottom first. */
const STACK_ORDER = Object.freeze(['critical', 'high', 'medium', 'meets_standard']);

/** A rate or average below these is a small sample: the headline names no such ranking. */
const MIN_RATE_DENOMINATOR = 5;
const MIN_AVERAGE_N = 3;

/** The chart's plain name: its title when no takeaway can be stated. */
export function chartName(chartKey) {
  switch (chartKey) {
    case 'score_trend':
      return 'Score trend';
    case 'classification_mix':
      return 'Classification mix';
    case 'rubric_heatmap':
      return 'Where coaching can help';
    case 'sla_by_stage':
      return 'SLA by stage';
    case 'breach_reasons':
      return 'Breach reasons';
    case 'recurrence_tiers':
      return 'Recurrence tiers';
    case 'ops_team_load':
      return 'Operations team load';
    case 'queue_aging':
      return 'Queue aging';
    case 'time_to_audit':
      return 'Time to audit';
    case 'return_reasons':
      return 'Why work is returned';
    case 'ratings_changed':
      return 'Ratings changed in review, by rubric';
    default:
      throw new Error(`Unknown chart key ${chartKey}`);
  }
}

const plural = (count, one, many) => (count === 1 ? one : many);

// ---------------------------------------------------------------------------
// Requests

const SCOPE_NAMES = Object.freeze(['page', 'preset', 'fromDate', 'toDate', 'programCodes', 'filter']);

/** The computeMetrics inputs of a chart request; a Care Navigator trend filters on its Care Navigator. */
function scopeOf(request) {
  const scope = Object.fromEntries(SCOPE_NAMES.filter((name) => request?.[name] !== undefined).map((name) => [name, request[name]]));
  if (request?.page === 'care_navigator' && request.careNavigatorId) scope.filter = { ...(scope.filter ?? {}), careNavigatorId: request.careNavigatorId };
  return scope;
}

/** The request without its period: for figures over another window (trend weeks). */
function unbounded(request) {
  const { preset, fromDate, toDate, ...rest } = scopeOf(request);
  return rest;
}

function compute(request, metrics, snapshot, actor, at, extra = {}) {
  return computeMetrics({ ...scopeOf(request), ...extra, metrics }, snapshot, actor, at);
}

/** The drill target part a chart shares with every one of its marks. */
function drillScopeOf(request, snapshot) {
  const scope = scopeOf(request);
  const out = {};
  if (scope.preset) out.preset = scope.preset;
  if (scope.programCodes?.length) out.programCodes = [...scope.programCodes];
  if (scope.filter && Object.keys(scope.filter).length > 0) out.filter = { ...scope.filter };
  out.storeEpoch = snapshot.storeEpoch ?? null;
  return out;
}

/** The time bucket of a period: the default of `bucketsFor` for a bounded period, weeks for an open one. */
function bucketOf(period) {
  return period.fromDate && period.toDate ? bucketsFor(period).bucket : 'week';
}

/** The period figures and one row of figures per time bucket. */
function timeSeries(request, metrics, snapshot, actor, at) {
  const { period } = compute(request, [], snapshot, actor, at);
  const bucket = bucketOf(period);
  const result = compute(request, metrics, snapshot, actor, at, { groupBy: bucket });
  return { bucket, period: result.period, values: result.values, rows: result.rows ?? [] };
}

/**
 * The program codes a chart draws as series: the request's, else the
 * viewer's scope (every program for an Administrator), in code order.
 */
export function programsInView(request, snapshot, actor) {
  if (Array.isArray(request?.programCodes) && request.programCodes.length > 0) return [...new Set(request.programCodes)].sort();
  if (actor?.isAdministrator) return [...new Set((snapshot.programs ?? []).map((p) => p.code ?? p.id).filter(Boolean))].sort();
  return [...(actor?.programCodes ?? [])].sort();
}

/**
 * The classification bands of the latest counted version in the request's
 * period while at most one program is in view, else null (reporting design,
 * Leadership summary strip).
 */
// @spec RPT-BRIEF-004, RPT-BRIEF-005
export function periodBands(request, snapshot, actor, at) {
  if (programsInView(request, snapshot, actor).length > 1) return null;
  const rows = drillRows({ ...scopeOf(request), key: 'quality.avg_score', params: {}, part: 'population' }, snapshot, actor, at);
  return latestBands(rows, snapshot);
}

/**
 * The 8 weekly figures of one metric over the trend window of the request's
 * period (the 8 ISO weeks ending with the week of `toDate`, or of today).
 * @returns {{ window: { fromWeek, toWeek }, label: string, figures: object[] }}
 */
// @spec RPT-PERIOD-033, RPT-CNAV-007, RPT-PROFILE-003
export function trendFigures(request, metric, snapshot, actor, at) {
  const { period, asOfIso } = compute(request, [], snapshot, actor, at);
  const { weekKeys, label } = trendWindow(period, { asOfIso, timezone: at.timezone });
  const fromWeek = weekKeys[0];
  const toWeek = weekKeys.at(-1);
  const result = computeMetrics(
    { ...unbounded(request), preset: 'custom', fromDate: fromWeek, toDate: shiftDateKey(toWeek, 6), groupBy: 'week', metrics: [{ key: metric.key, params: metric.params ?? {} }] },
    snapshot,
    actor,
    at,
  );
  const byWeek = new Map((result.rows ?? []).map((row) => [row.groupKey, row.metrics[0]]));
  return { window: { fromWeek, toWeek }, label, figures: weekKeys.map((week) => byWeek.get(week)) };
}

/** Whether every non-empty bucket figure is a small sample (no takeaway can be stated). */
function everyPointSmall(figures) {
  const filled = figures.filter(hasValue);
  return filled.length > 0 && filled.every((figure) => figure.smallSample);
}

// ---------------------------------------------------------------------------
// Score trend

/** The band thresholds of each bucket: the latest counted version's bands, carried over empty buckets. */
function thresholdsByBucket(request, series, snapshot, actor, at) {
  const rows = drillRows({ ...scopeOf(request), key: 'quality.avg_score', params: {}, part: 'population' }, snapshot, actor, at);
  const inBucket = new Map();
  for (const row of rows) {
    if (!row.encounterDate) continue;
    const key = bucketKey(row.encounterDate, series.bucket);
    if (!inBucket.has(key)) inBucket.set(key, []);
    inBucket.get(key).push(row);
  }
  const out = new Map();
  let carried = null;
  for (const { groupKey } of series.rows) {
    const bands = inBucket.has(groupKey) ? latestBands(inBucket.get(groupKey), snapshot) : null;
    if (bands) carried = bandThresholds(bands);
    out.set(groupKey, carried);
  }
  return out;
}

/** The shift that ends at the latest useful point, which the headline reports instead of the delta. */
function shiftAtEnd(signals, rows) {
  if (signals?.status !== 'ok' || signals.shifts.length === 0) return null;
  const latest = [...rows].reverse().find((row) => row.value !== null && row.value !== undefined && row.value !== signals.median);
  const last = signals.shifts.at(-1);
  return latest && last.toKey === latest.key ? last : null;
}

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-014, RPT-CHART-015, RPT-CHART-016, RPT-CHART-029
// @spec RPT-SIGNAL-007, RPT-SIGNAL-008, RPT-SIGNAL-009, RPT-SIGNAL-010, RPT-SIGNAL-011, RPT-SIGNAL-006
function scoreTrend(request, snapshot, actor, at) {
  const metric = [{ key: 'quality.avg_score', params: {} }];
  const codes = programsInView(request, snapshot, actor);
  const base = timeSeries(request, metric, snapshot, actor, at);
  const figure = base.values[0];
  let series;
  let rows;
  if (codes.length <= 1) {
    series = [{ key: 'value', label: METRICS['quality.avg_score'].label }];
    const thresholds = thresholdsByBucket(request, base, snapshot, actor, at);
    rows = base.rows.map((row) => ({ key: row.groupKey, value: row.metrics[0].value, figures: { value: row.metrics[0] }, thresholds: thresholds.get(row.groupKey) ?? null }));
  } else {
    series = codes.map((code) => ({ key: code, label: code }));
    const byProgram = new Map(
      codes.map((code) => [code, new Map(timeSeries({ ...request, programCodes: [code] }, metric, snapshot, actor, at).rows.map((row) => [row.groupKey, row.metrics[0]]))]),
    );
    rows = base.rows.map((row) => {
      const out = { key: row.groupKey, figures: {} };
      for (const code of codes) {
        const point = byProgram.get(code).get(row.groupKey) ?? null;
        out[code] = point?.value ?? null;
        out.figures[code] = point;
      }
      return out;
    });
  }
  const oneSeries = series.length === 1;
  const signals = request?.page === 'overview' && oneSeries ? runChartSignals(rows.map((row) => ({ key: row.key, value: row.value })), SIGNAL_OPTIONS) : null;
  let signalNote = null;
  if (request?.page === 'overview' && !oneSeries) signalNote = 'Select one program to see run-chart signals';
  else if (signals?.status === 'insufficient_points') signalNote = `Signals need ${SIGNAL_OPTIONS.minPoints} or more ${base.bucket}s of data`;

  const points = rows.flatMap((row) => series.map((s) => row.figures[s.key]));
  // No takeaway while the comparison is suppressed, the figure is null or every point is a small sample (RPT-CHART-005).
  const delta = everyPointSmall(points) ? null : deltaSentence('Average score', figure, base.period);
  const shift = delta === null ? null : shiftAtEnd(signals, rows);
  const headline = shift ? `Average score ${withoutN(figure.display)}, ${shift.length} ${plural(shift.length, base.bucket, `${base.bucket}s`)} ${shift.side} median` : delta;
  let subtitle = `Average score by ${base.bucket}, by encounter date, ${periodText(base.period)}, n = ${figure.n}`;
  if (signals?.status === 'ok' && signals.crossingsSignal) {
    subtitle += `. Fewer median crossings than expected: ${signals.crossings}, expected at least ${signals.minCrossings}`;
  }
  return {
    headline,
    subtitle,
    bucket: base.bucket,
    series,
    figure,
    rows,
    pointCount: rows.filter((row) => series.some((s) => row[s.key] !== null && row[s.key] !== undefined)).length,
    signals,
    signalNote,
  };
}

// ---------------------------------------------------------------------------
// The other charts

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-017
function classificationMix(request, snapshot, actor, at) {
  const metrics = STACK_ORDER.map((classification) => ({ key: 'quality.classification_mix', params: { classification } }));
  const base = timeSeries(request, metrics, snapshot, actor, at);
  const rows = base.rows.map((row) => {
    const out = { key: row.groupKey, figures: {} };
    STACK_ORDER.forEach((classification, i) => {
      out[classification] = row.metrics[i].value;
      out.figures[classification] = row.metrics[i];
    });
    return out;
  });
  const meets = base.values[STACK_ORDER.indexOf('meets_standard')];
  const small = everyPointSmall(rows.map((row) => row.figures.meets_standard));
  return {
    headline: small ? null : deltaSentence('Meets Standard', meets, base.period),
    subtitle: `Classification mix by ${base.bucket}, by encounter date, ${periodText(base.period)}, n = ${meets.n}`,
    bucket: base.bucket,
    classes: [...STACK_ORDER],
    figure: meets,
    rows,
    pointCount: rows.filter((row) => STACK_ORDER.some((c) => row[c] !== null)).length,
  };
}

/** The rubric codes and their latest names on the counted versions behind drill rows. */
// @spec RPT-CHART-039
function rubricColumns(rows, snapshot) {
  const byId = new Map((snapshot.evaluations ?? []).map((e) => [e.id, e]));
  const names = new Map();
  for (const row of rows) {
    const results = countedVersion(byId.get(row.evaluationId ?? row.id))?.content?.results ?? {};
    for (const [code, result] of Object.entries(results)) if (!names.has(code) || result?.nameSnapshot) names.set(code, result?.nameSnapshot ?? names.get(code) ?? code);
  }
  // Codes in natural order, so L2 comes before L10 (RPT-CHART-039).
  return [...names.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((rubricCode) => ({ rubricCode, label: names.get(rubricCode) }));
}

/** The mean rating of a heatmap row over every rated entry of its cells. */
function rowAverage(cells) {
  let total = 0;
  let n = 0;
  for (const cell of cells) {
    if (!hasValue(cell)) continue;
    total += cell.value * cell.n;
    n += cell.n;
  }
  const value = n > 0 ? total / n : null;
  return { value, n, display: value === null ? 'No data' : value.toFixed(1) };
}

/**
 * The rubric heatmap headline over columns `{ rubricCode, average }` in column order: the lowest
 * average among columns with n of at least 3, naming every code that ties it at the displayed one
 * decimal ("Lowest average rating: L1, L5 and L10, 3.8"), or null when no column qualifies.
 * @spec RPT-CHART-066
 */
export function lowestRatingHeadline(columns) {
  const qualifying = columns.filter((column) => hasValue(column.average) && column.average.n >= MIN_AVERAGE_N);
  if (qualifying.length === 0) return null;
  const lowest = qualifying.reduce((low, column) => (column.average.value < low.average.value ? column : low));
  const shown = withoutN(lowest.average.display);
  const tied = qualifying.filter((column) => withoutN(column.average.display) === shown).map((column) => column.rubricCode);
  const codes = tied.length === 1 ? tied[0] : `${tied.slice(0, -1).join(', ')} and ${tied.at(-1)}`;
  return `Lowest average rating: ${codes}, ${shown}`;
}

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-018, RPT-CHART-019, RPT-CHART-020
function rubricHeatmap(request, snapshot, actor, at) {
  const counted = compute(request, [{ key: 'quality.evaluations', params: {} }], snapshot, actor, at);
  const evaluationRows = drillRows({ ...scopeOf(request), key: 'quality.evaluations', params: {}, part: 'population' }, snapshot, actor, at);
  const columns = rubricColumns(evaluationRows, snapshot);
  const people = new Map();
  for (const row of evaluationRows) {
    if (!row.careNavigatorId || people.has(row.careNavigatorId)) continue;
    people.set(row.careNavigatorId, row.careNavigatorName ?? row.careNavigatorRecordedAs ?? row.careNavigatorId);
  }
  const navigators = [...people.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  const cellMetrics = navigators.flatMap(({ id }) => columns.map(({ rubricCode }) => ({ key: 'rubric.care_navigator_avg_rating', params: { careNavigatorId: id, rubricCode } })));
  const columnMetrics = columns.map(({ rubricCode }) => ({ key: 'rubric.avg_rating', params: { rubricCode } }));
  const { values } = compute(request, [...cellMetrics, ...columnMetrics], snapshot, actor, at);
  const rows = navigators.map(({ id, name }, i) => {
    const cells = Object.fromEntries(columns.map(({ rubricCode }, c) => [rubricCode, values[i * columns.length + c]]));
    return { careNavigatorId: id, name, cells, average: rowAverage(Object.values(cells)) };
  });
  const averaged = columns.map((column, c) => ({ ...column, average: values[cellMetrics.length + c] }));
  return {
    headline: lowestRatingHeadline(averaged),
    subtitle: `Average rating by Care Navigator and rubric, by encounter date, ${periodText(counted.period)}, n = ${counted.values[0].n}`,
    columns: averaged,
    rows,
  };
}

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-021
function slaByStage(request, snapshot, actor, at) {
  const stages = Array.isArray(request?.stageTypes) ? SLA_STAGE_TYPES.filter((stage) => request.stageTypes.includes(stage)) : [...SLA_STAGE_TYPES];
  const rates = stages.flatMap((stageType) => ['finalized', 'including_open'].map((rate) => ({ key: 'sla.stage_compliance', params: { stageType, rate } })));
  const result = compute(request, [...rates, { key: 'sla.attempts', params: {} }], snapshot, actor, at);
  const pending = drillRows({ ...scopeOf(request), key: 'sla.outcome', params: { outcome: 'pending' }, part: 'population' }, snapshot, actor, at);
  const rows = stages.map((stageType, i) => {
    const finalized = result.values[2 * i];
    const includingOpen = result.values[2 * i + 1];
    return {
      stageType,
      finalized,
      includingOpen,
      closedCompliant: finalized.numerator,
      closedNoncompliant: finalized.denominator - finalized.numerator,
      openNoncompliant: includingOpen.denominator - finalized.denominator,
      pending: pending.filter((row) => row.stageType === stageType).length,
    };
  });
  const lowest = rows
    .filter((row) => hasValue(row.finalized) && row.finalized.denominator >= MIN_RATE_DENOMINATOR)
    .sort((a, b) => a.finalized.value - b.finalized.value || stages.indexOf(a.stageType) - stages.indexOf(b.stageType))[0];
  return {
    headline: lowest ? `Lowest finalized compliance: ${stagePhrase(lowest.stageType)}, ${lowest.finalized.display}` : null,
    subtitle: `Closed and open attempts by stage, by attempt date, ${periodText(result.period)}, n = ${result.values.at(-1).value}`,
    rows,
  };
}

/**
 * "{label} was the most common {one} (x of {of})", or, when the top count is shared, every row holding it:
 * "{A} and {B} were the most common {many} (x each of {of})". `rows` are sorted by descending count.
 * @spec RPT-CHART-046
 */
export function mostCommonHeadline(rows, { one, many, of, total = null }) {
  const top = rows.filter((row) => row.figure.value === rows[0].figure.value);
  if (top.length === 1) return `${top[0].label} was the most common ${one} (${top[0].figure.value} of ${of})`;
  const names = top.map((row) => row.label);
  const count = top[0].figure.value;
  // A shared count equal to every return says so, never "1 each of 1 returns".
  const share = count === total ? (total === 1 ? `on the ${of}` : `each on all ${of}`) : `${count} each of ${of}`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)} were the most common ${many} (${share})`;
}

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-022
function breachReasons(request, snapshot, actor, at) {
  const attempts = drillRows({ ...scopeOf(request), key: 'sla.attempts', params: {}, part: 'population' }, snapshot, actor, at);
  const categories = [...new Set(attempts.filter((row) => row.closedAtIso && row.outcome === 'noncompliant' && row.breachCategoryId).map((row) => row.breachCategoryId))].sort();
  const result = compute(request, categories.map((breachCategoryId) => ({ key: 'sla.breaches_by_category', params: { breachCategoryId } })), snapshot, actor, at);
  const rows = categories
    .map((breachCategoryId, i) => ({ breachCategoryId, label: result.values[i].label ?? breachCategoryId, figure: result.values[i] }))
    .filter((row) => row.figure.value > 0)
    .sort((a, b) => b.figure.value - a.figure.value || a.label.localeCompare(b.label) || (a.breachCategoryId < b.breachCategoryId ? -1 : 1));
  const total = rows.reduce((sum, row) => sum + row.figure.value, 0);
  return {
    headline: total > 0 ? mostCommonHeadline(rows, { one: 'breach reason', many: 'breach reasons', of: total }) : null,
    subtitle: `Closed Noncompliant attempts by breach category, by attempt date, ${periodText(result.period)}, n = ${total}`,
    rows,
  };
}

/** The tier of each resolution behind the period's `recur.resolved` rows. */
function resolvedTiers(rows, snapshot) {
  const cases = new Map((snapshot.recurrenceCases ?? []).map((c) => [c.id, c]));
  return rows.map((row) => {
    const resolution = (cases.get(row.id)?.resolutions ?? []).find((r) => (r.episode ?? 1) === (row.episode ?? 1));
    return resolution?.tierKey ?? row.requiredActionKey;
  });
}

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-023, RPT-CHART-059
function recurrenceTiers(request, snapshot, actor, at) {
  const metrics = [...TIER_KEYS.map((tierKey) => ({ key: 'recur.active_by_tier', params: { tierKey } })), { key: 'recur.resolved', params: {} }];
  const result = compute(request, metrics, snapshot, actor, at);
  const resolvedFigure = result.values.at(-1);
  const tiers = resolvedTiers(drillRows({ ...scopeOf(request), key: 'recur.resolved', params: {}, part: 'population' }, snapshot, actor, at), snapshot);
  const rows = TIER_KEYS.map((tierKey, i) => ({
    tierKey,
    active: result.values[i],
    resolved: tiers.filter((tier) => tier === tierKey).length,
    criticalOverride: result.values[i].markers?.critical_override ?? 0,
  }));
  const active = rows.reduce((sum, row) => sum + (row.active.value ?? 0), 0);
  const resolved = resolvedFigure.value ?? 0;
  // These roles see only cases routed to leadership (IAM-VIS-014), so the words name that scope (RPT-CHART-059).
  const routed = actor?.role === 'ops_lead' || actor?.role === 'program_director';
  return {
    headline: `${active} active recurrence ${plural(active, 'case', 'cases')}${routed ? ' routed to leadership' : ''}; ${resolved} resolved in the period`,
    subtitle: routed
      ? `Active routed cases now by tier, and routed cases resolved by case resolution date, ${periodText(result.period)}, n = ${active + resolved}`
      : `Active cases now by tier, and cases resolved by case resolution date, ${periodText(result.period)}, n = ${active + resolved}`,
    resolvedFigure,
    rows,
  };
}

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-024
function opsTeamLoad(request, snapshot, actor, at) {
  const team = operationsTeam({ snapshot, actor });
  const names = new Map((snapshot.users ?? []).map((user) => [user.id, user.name ?? user.id]));
  const metrics = team.flatMap((opsUserId) => [
    { key: 'ops.open_coaching', params: { opsUserId } },
    { key: 'ops.overdue', params: { opsUserId } },
  ]);
  const { values } = compute(request, metrics, snapshot, actor, at);
  const rows = team.map((userId, i) => ({ userId, name: names.get(userId) ?? userId, openCoaching: values[2 * i], overdue: values[2 * i + 1] }));
  const open = rows.reduce((sum, row) => sum + (row.openCoaching.value ?? 0), 0);
  const overdue = rows.reduce((sum, row) => sum + (row.overdue.value ?? 0), 0);
  return {
    headline: rows.length > 0 ? `${open} open coaching ${plural(open, 'assignment', 'assignments')}, ${overdue} overdue, across ${rows.length} ${plural(rows.length, 'person', 'people')}` : null,
    subtitle: `Open and overdue coaching by Operational Personnel, now, n = ${open}`,
    rows,
  };
}

// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-025
function queueAging(request, snapshot, actor, at) {
  const figure = compute(request, [{ key: 'sla.queue_aging', params: {} }], snapshot, actor, at).values[0];
  const counts = figure.split ?? {};
  const rows = SLA_QUEUE_AGING_BUCKETS.map((bucket) => ({ bucket, count: counts[bucket] ?? 0 }));
  const total = figure.value ?? 0;
  return {
    headline: total > 0 ? `${counts.overdue ?? 0} of ${total} open ${plural(total, 'attempt is', 'attempts are')} past the deadline` : 'No open attempts',
    subtitle: `Open SLA attempts by business hours left to the deadline, now, n = ${total}`,
    figure,
    rows,
  };
}

/** The attempts of a figure: `measured` (its n) and `total` (n plus the not measured and other-method attempts). */
function attemptCounts(figure) {
  const measured = figure?.n ?? 0;
  return { measured, total: measured + (figure?.excluded?.not_measured ?? 0) + (figure?.excluded?.other_method ?? 0) };
}

/**
 * Time to audit: weekly `effort.active_minutes` per stage in stage order on
 * one shared minutes axis. Each row is `{ key (week), [stageType]:
 * MetricValue, seeded: { [stageType]: boolean }, counts: { [stageType]: {
 * measured, total } } }`. The headline takes the first stage, in stage
 * order, whose comparison states a change; it names no person.
 */
// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-036, RPT-CHART-037, RPT-CHART-038, RPT-EFFORT-001, RPT-EFFORT-003, RPT-EFFORT-005, RPT-EFFORT-009, RPT-EFFORT-010, RPT-EFFORT-011
function timeToAudit(request, snapshot, actor, at) {
  // Every SLA stage reports active time; `stageTypes` narrows (the Operational Lead's ops_coaching view).
  const stages = Array.isArray(request?.stageTypes) ? SLA_STAGE_TYPES.filter((stage) => request.stageTypes.includes(stage)) : [...SLA_STAGE_TYPES];
  const metrics = stages.map((stageType) => ({ key: 'effort.active_minutes', params: { stageType } }));
  const result = compute(request, metrics, snapshot, actor, at, { groupBy: 'week' });
  const rows = (result.rows ?? []).map((row) => {
    const out = { key: row.groupKey, seeded: {}, counts: {} };
    stages.forEach((stageType, i) => {
      const figure = row.metrics[i];
      out[stageType] = figure;
      out.seeded[stageType] = (figure.markers?.seeded ?? 0) > 0;
      out.counts[stageType] = attemptCounts(figure);
    });
    return out;
  });
  const values = rows.flatMap((row) => stages.map((stageType) => row[stageType]?.value)).filter((value) => typeof value === 'number');
  const top = values.length > 0 ? Math.max(...values) : 0;
  const totals = result.values.map(attemptCounts);
  const headline =
    stages
      .map((stageType, i) => {
        const points = rows.map((row) => row[stageType]);
        return everyPointSmall(points) ? null : deltaSentence(`Median time to audit for ${stagePhrase(stageType)}`, result.values[i], result.period, 'min');
      })
      .find((sentence) => sentence !== null) ?? null;
  return {
    headline,
    subtitle: `Median active minutes by week, by attempt date, ${periodText(result.period)}, measured ${totals.reduce((sum, c) => sum + c.measured, 0)} of ${totals.reduce((sum, c) => sum + c.total, 0)} attempts`,
    stages,
    bucket: 'week',
    pointCount: rows.filter((row) => stages.some((stageType) => hasValue(row[stageType]))).length,
    yDomain: [0, roundTicks(Math.max(MINUTES_AXIS_FLOOR, top)).at(-1)],
    rows,
  };
}

/** Codes in natural order, so L2 comes before L10. */
const byCode = (a, b) => a.localeCompare(b, 'en', { numeric: true });

/** The return reason code whose split by target the Why work is returned data table carries. */
const TARGET_SPLIT_CODE = 'rubric_ambiguous';

/**
 * Why work is returned: one `review.return_reasons` figure per code cited on
 * the QA Lead returns of the period, a Pareto in descending count with the
 * running citation share, and the rubric_ambiguous split by target.
 */
// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-041, RPT-CHART-043, RPT-REVIEW-017, RPT-REVIEW-018, RPT-REVIEW-019, RPT-REVIEW-020
function returnReasons(request, snapshot, actor, at) {
  const returnRows = drillRows({ ...scopeOf(request), key: 'review.return_rate', params: {}, part: 'numerator' }, snapshot, actor, at);
  const decisions = new Map((snapshot.evaluations ?? []).flatMap((e) => (e.reviewDecisions ?? []).map((d) => [`${e.id}:${d.id}`, d])));
  const codesOf = (row) => (decisions.get(`${row.evaluationId}:${row.id}`)?.returnReasonCodes ?? []).map((entry) => entry?.code).filter((code) => typeof code === 'string');
  const returnCount = returnRows.filter((row) => codesOf(row).length > 0).length;
  const codes = [...new Set(returnRows.flatMap(codesOf))].sort(byCode);
  const result = compute(request, codes.map((reasonCode) => ({ key: 'review.return_reasons', params: { reasonCode } })), snapshot, actor, at);
  const rows = codes
    .map((reasonCode, i) => ({ reasonCode, label: result.values[i].label ?? reasonCode, alsoRecordedAs: result.values[i].alsoRecordedAs ?? [], figure: result.values[i] }))
    .filter((row) => row.figure.value > 0)
    .sort((a, b) => b.figure.value - a.figure.value || byCode(a.reasonCode, b.reasonCode));
  const citationCount = rows.reduce((sum, row) => sum + row.figure.value, 0);
  let running = 0;
  for (const row of rows) {
    running += row.figure.value;
    row.cumulativeShare = running / citationCount;
  }
  const targetSplit = codes.includes(TARGET_SPLIT_CODE)
    ? (compute(request, [{ key: 'review.return_reasons', params: { reasonCode: TARGET_SPLIT_CODE } }], snapshot, actor, at, { groupBy: 'target' }).rows ?? []).map((row) => ({
        groupKey: row.groupKey,
        groupLabel: row.groupLabel,
        figure: row.metrics[0],
      }))
    : [];
  return {
    headline: rows.length > 0 ? mostCommonHeadline(rows, { one: 'return reason', many: 'return reasons', of: `${returnCount} ${plural(returnCount, 'return', 'returns')}`, total: returnCount }) : null,
    subtitle: `Return reasons cited on QA Lead returns, by decision date, ${periodText(result.period)}; one return can cite several reasons: ${returnCount} ${plural(returnCount, 'return', 'returns')}, ${citationCount} ${plural(citationCount, 'citation', 'citations')}`,
    returnCount,
    citationCount,
    excluded: { no_reason_code: returnRows.length - returnCount },
    targetSplit,
    rows,
  };
}

/** The latest validated `nameSnapshot` among rating pair rows, else the code. */
function pairLabel(rows, rubricCode) {
  const named = rows.filter((row) => row.nameSnapshot).sort((a, b) => (a.decidedAtIso < b.decidedAtIso ? -1 : a.decidedAtIso > b.decidedAtIso ? 1 : 0));
  return named.at(-1)?.nameSnapshot ?? rubricCode;
}

/**
 * Ratings changed in review, by rubric: per rubric code with a rating pair in
 * the period, the share changed, the within-one share and the weighted kappa,
 * in descending share changed. The headline names the rubric code only.
 */
// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-042, RPT-CHART-044, RPT-AGREE-004, RPT-AGREE-010
function ratingsChanged(request, snapshot, actor, at) {
  const candidates = [...new Set((snapshot.evaluations ?? []).flatMap((e) => (e.versions ?? []).flatMap((v) => Object.keys(v.content?.results ?? {}))))].sort(byCode);
  const metrics = candidates.flatMap((rubricCode) => ['review.ratings_changed', 'review.rating_within_one', 'review.rating_kappa'].map((key) => ({ key, params: { rubricCode } })));
  const result = compute(request, metrics, snapshot, actor, at);
  const rows = candidates
    .map((rubricCode, i) => ({ rubricCode, changed: result.values[3 * i], withinOne: result.values[3 * i + 1], kappa: result.values[3 * i + 2] }))
    .filter((row) => row.changed.denominator > 0)
    .sort((a, b) => b.changed.numerator / b.changed.denominator - a.changed.numerator / a.changed.denominator || byCode(a.rubricCode, b.rubricCode))
    .map(({ rubricCode, changed, withinOne, kappa }) => {
      const pairs = drillRows({ ...scopeOf(request), key: 'review.ratings_changed', params: { rubricCode }, part: 'denominator' }, snapshot, actor, at);
      return { rubricCode, label: pairLabel(pairs, rubricCode), changed, withinOne, kappa };
    });
  const stated = rows.find((row) => hasValue(row.changed) && !row.changed.smallSample);
  const pairs = rows.reduce((sum, row) => sum + row.changed.denominator, 0);
  return {
    headline: stated ? `Ratings changed most often for ${stated.rubricCode}: ${stated.changed.display}` : null,
    subtitle: `Share of rating pairs changed between submission and validation, by rubric, by decision date, ${periodText(result.period)}, n = ${pairs}`,
    rows,
  };
}

const BUILDERS = Object.freeze({
  score_trend: scoreTrend,
  classification_mix: classificationMix,
  rubric_heatmap: rubricHeatmap,
  sla_by_stage: slaByStage,
  breach_reasons: breachReasons,
  recurrence_tiers: recurrenceTiers,
  ops_team_load: opsTeamLoad,
  queue_aging: queueAging,
  time_to_audit: timeToAudit,
  return_reasons: returnReasons,
  ratings_changed: ratingsChanged,
});

/**
 * One Insights chart object at one evaluation instant. `request` is the page
 * filter `{ page, preset?, fromDate?, toDate?, programCodes? }`; a Care
 * Navigator trend adds `careNavigatorId` with `page: 'care_navigator'`, and
 * the SLA compliance view adds `stageTypes`.
 */
// @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-016, RPT-CHART-028, RPT-CHART-029, RPT-CHART-030, RPT-CHART-031, RPT-CHART-032
export function chartFor(chartKey, request, snapshot, actor, { now, timezone }) {
  const build = BUILDERS[chartKey];
  if (!build) throw new Error(`Unknown chart key ${chartKey}`);
  const at = { now, timezone };
  const { headline, subtitle, ...figures } = build(request ?? {}, snapshot, actor, at);
  return { key: chartKey, name: chartName(chartKey), headline, subtitle, drillScope: drillScopeOf(request ?? {}, snapshot), ...figures };
}

/**
 * A KPI tile: the metric's MetricValue for the request and its 8-week trend
 * over `trendWindow`'s week keys. A work count (no period basis) has no
 * trend.
 * @returns {{ value: object, trend: { label: string, points: Array<{ key, value, smallSample }> } | null }}
 */
// @spec RPT-CHART-026, RPT-CHART-012
export function kpiTileFor({ key, params = {} }, request, snapshot, actor, { now, timezone }) {
  const at = { now, timezone };
  const value = compute(request ?? {}, [{ key, params }], snapshot, actor, at).values[0];
  if (METRICS[key]?.periodBasis === null) return { value, trend: null };
  const { window: trendWindow, label, figures } = trendFigures(request ?? {}, { key, params }, snapshot, actor, at);
  const weeks = Array.from({ length: figures.length }, (_, i) => shiftDateKey(trendWindow.fromWeek, 7 * i));
  return { value, trend: { label, points: figures.map((figure, i) => ({ key: weeks[i], value: figure?.value ?? null, smallSample: figure?.smallSample ?? false })) } };
}
