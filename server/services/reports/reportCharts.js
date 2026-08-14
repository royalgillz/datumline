// Report chart headlines and subtitles (reporting design, Charts: Report chart
// headlines; Report result `charts`): one `{ headline, subtitle }` per content
// metric of a report run, written on the server from the run's own rows and
// totals, so the report page, the builder preview and the tests read the same
// words and the browser computes no sentence from figures (RPT-CALC-002).
// Group and metric words come from UI-DS's label maps through `label()`, as
// the CSV writer's do; dates through UI-DS's formatters.
// Test data only: this module holds no record.
import { METRICS } from '../../../src/domain/metrics/catalog.js';
import { partialBucket, periodBasisLabel } from '../../../src/domain/metrics/periods.js';
import { periodPhrase, withoutN } from '../../../src/domain/metrics/summary.js';
import { formatOneDecimal } from '../../../src/domain/format.js';
import { formatBusinessDuration, formatLocalDate, formatMonth, formatPeriod } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, label, REPORT_GROUP_BY_LABELS, STAGE_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';

const TIME_GROUPINGS = new Set(['week', 'month']);

/** A report metric's name: its catalog label with its parameters in words. */
function reportMetricName(metric) {
  const base = METRICS[metric?.key]?.label ?? metric?.key ?? 'Metric';
  const params = metric?.params ?? {};
  const parts = [];
  if (params.classification && Object.hasOwn(CLASSIFICATION_LABELS, params.classification)) parts.push(label(CLASSIFICATION_LABELS, params.classification));
  if (params.stageType && Object.hasOwn(STAGE_LABELS, params.stageType)) parts.push(label(STAGE_LABELS, params.stageType));
  if (params.statistic) parts.push(params.statistic === 'mean' ? 'Mean' : 'Median');
  return parts.length > 0 ? `${base} (${parts.join(', ')})` : base;
}

/** A group in a sentence: "the week of Sep 28", "Sep 2026", a status or classification label, else the row's label. */
function groupPhrase(groupBy, row) {
  const key = row.groupKey;
  if (groupBy === 'week') return `the week of ${formatLocalDate(key).replace(/, \d{4}$/, '')}`;
  if (groupBy === 'month' && formatMonth(key)) return formatMonth(key);
  if (groupBy === 'status' && Object.hasOwn(STATUS_LABELS, key)) return label(STATUS_LABELS, key);
  if (groupBy === 'classification' && Object.hasOwn(CLASSIFICATION_LABELS, key)) return label(CLASSIFICATION_LABELS, key);
  return row.groupLabel ?? key;
}

/** The size of a change in its figure's unit: points for a rate or score, a business duration, "min", or the count. */
function changeSize(figure, size) {
  if (figure.unit === 'rate' || figure.unit === 'score') return `${formatOneDecimal(size)} points`;
  if (figure.unit === 'hours') return formatBusinessDuration(size * 60);
  if (figure.unit === 'minutes') return `${size.toFixed(1)} min`;
  return Number.isInteger(size) ? String(size) : String(Math.round(size * 10) / 10);
}

const stated = (figure) => Boolean(figure) && !figure.error && typeof figure.value === 'number' && Number.isFinite(figure.value) && !figure.smallSample;
const joinNames = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** The takeaway of one report chart, or null when none can be stated (RPT-CHART-005). */
function reportHeadline(groupBy, rows, index, name) {
  if (TIME_GROUPINGS.has(groupBy)) {
    // Whole buckets only: a partial first or last week is never the base of a change.
    const usable = rows.filter((row) => stated(row.metrics?.[index]) && !partialBucket(row.groupKey, row.metrics[index].basis, groupBy));
    if (usable.length < 2) return null;
    // The latest qualifying group against the qualifying group just before it, the change at the chart's right end.
    const previous = usable.at(-2);
    const latest = usable.at(-1);
    const change = latest.metrics[index].value - previous.metrics[index].value;
    const size = Math.abs(change);
    const moved = size < 1e-9 ? 'unchanged' : `${change > 0 ? 'up' : 'down'} ${changeSize(latest.metrics[index], size)}`;
    return `${name} ${withoutN(latest.metrics[index].display)} in ${groupPhrase(groupBy, latest)}, ${moved} from ${groupPhrase(groupBy, previous)}`;
  }
  if (groupBy === 'none') return null;
  const usable = rows.filter((row) => stated(row.metrics?.[index]));
  if (usable.length === 0) return null;
  const top = Math.max(...usable.map((row) => row.metrics[index].value));
  const leaders = usable.filter((row) => row.metrics[index].value === top);
  const figure = leaders[0].metrics[index];
  const names = joinNames(leaders.map((row) => groupPhrase(groupBy, row)));
  return leaders.length > 1
    ? `${names} had the highest ${name.toLowerCase()}: ${withoutN(figure.display)} each`
    : `${names} had the highest ${name.toLowerCase()}: ${figure.display}`;
}

/** "{metric} by {grouping}, {period basis}, {period}, n = {n}", each part left out when it is not known. */
function reportSubtitle(groupBy, period, total, name) {
  const grouping = groupBy && groupBy !== 'none' && Object.hasOwn(REPORT_GROUP_BY_LABELS, groupBy) ? label(REPORT_GROUP_BY_LABELS, groupBy) : null;
  const by = grouping ? ` by ${grouping === 'Care Navigator' || grouping === 'QAS' ? grouping : grouping.toLowerCase()}` : '';
  const figure = total && !total.error ? total : null;
  const parts = [
    `${name}${by}`,
    figure ? periodBasisLabel(figure.basis?.periodBasis) : null,
    formatPeriod({ fromDate: period?.fromDate ?? null, toDate: period?.toDate ?? null }),
    figure && Number.isFinite(figure.n) ? `n = ${figure.n}` : null,
  ];
  return parts.filter(Boolean).join(', ');
}

/**
 * The summary sentence of a `metric_cards` run, null for any other chart type: "{Period phrase}:
 * {metric} {display without n}{, change}; ...", each change from the total's own stated comparison,
 * as the Overview summary strip states its tiles (Report summary sentence).
 * @spec RPT-RESULT-019
 */
export function reportSummaryText(content, result) {
  if (content?.chartType !== 'metric_cards') return null;
  const parts = (content.metrics ?? []).map((metric, index) => {
    const figure = result?.totals?.[index];
    const name = reportMetricName(metric);
    if (!figure || figure.error || typeof figure.value !== 'number' || !Number.isFinite(figure.value)) return `${name} no data`;
    const delta = figure.comparison && !figure.comparison.suppressed ? figure.comparison.delta : null;
    let change = '';
    // A score or rate change reads as the tile beside it does, with no trailing ".0" (RPT-VALUE-033).
    const size = Math.abs(delta ?? 0);
    const words = figure.unit === 'rate' || figure.unit === 'score' ? `${formatOneDecimal(size)} points` : changeSize(figure, size);
    if (typeof delta === 'number' && Number.isFinite(delta)) change = size < 1e-9 ? ', unchanged' : `, ${delta > 0 ? 'up' : 'down'} ${words}`;
    return `${name} ${withoutN(figure.display)}${figure.smallSample ? ' (small sample)' : ''}${change}`;
  });
  const phrase = periodPhrase(result?.period);
  return `${phrase ? phrase[0].toUpperCase() + phrase.slice(1) : ''}: ${parts.join('; ')}.`;
}

/**
 * One `{ headline, subtitle }` per content metric of a report run: the latest
 * whole group against the whole group just before it on a week or month
 * grouping, the top group on any other.
 * @spec RPT-RESULT-017, RPT-CHART-056, RPT-CHART-057, RPT-CHART-058, RPT-VALUE-037
 */
export function reportChartText(content, result) {
  const groupBy = result?.groupBy ?? content?.groupBy;
  const rows = (result?.rows ?? []).filter((row) => !row.total);
  return (content?.metrics ?? []).map((metric, index) => {
    const name = reportMetricName(metric);
    return { headline: reportHeadline(groupBy, rows, index, name), subtitle: reportSubtitle(groupBy, result?.period, result?.totals?.[index], name) };
  });
}
