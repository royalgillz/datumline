// One Insights tile (reporting design, Insights Pages and Work Counts; Period
// basis and time zones: Comparison; View states): a MetricCard named from the
// catalog, linking to its drill, with the line under its value that states
// the comparison (or why it is suppressed, the comparison period's keys in
// its tooltip), the split of a work count, the as-of window of a work count,
// the reason of a "No data" figure, the "Small sample" marker and the period
// basis of a period-filtered figure. A failed figure shows its error and
// Retry inside the card.
import { METRICS } from '../../domain/metrics/catalog.js';
import { periodBasisLabel } from '../../domain/metrics/periods.js';
import { comparisonSpanText, formatOneDecimal } from '../../domain/format.js';
import { describeMetricValue } from '../../domain/metrics/values.js';
import { MetricCard, MetricDelta } from '../../ui/charts/MetricCard.jsx';
import { formatBusinessDuration, formatDateTime, formatPeriod } from '../../ui/format.js';
import { label, LIVE_STATE_BUCKET_LABELS, METRIC_SPLIT_LABELS, REQUIRED_ACTION_LABELS, STAGE_LABELS } from '../../ui/labels.js';
import { drillTargetOf } from './chartKit.jsx';

const hasValue = (v) => typeof v === 'number' && Number.isFinite(v);

const SPLIT_MAPS = [LIVE_STATE_BUCKET_LABELS, REQUIRED_ACTION_LABELS, METRIC_SPLIT_LABELS];

const SUPPRESSED_TEXT = Object.freeze({
  small: 'No comparison: small sample',
  empty: 'No comparison: no previous data',
  open: 'No comparison: open-ended period',
});

/** The tile's name: the catalog label, with its stage and rate when the figure has them. */
export function tileName(figure) {
  const base = METRICS[figure?.key]?.label ?? figure?.key ?? 'Metric';
  const params = figure?.params ?? {};
  const stage = params.stageType ? `: ${label(STAGE_LABELS, params.stageType)}` : '';
  let rate = '';
  if (params.rate) rate = params.rate === 'including_open' ? ' (including open breaches)' : ' (finalized)';
  return `${base}${stage}${rate}`;
}

/** "New 30, Returned to me 7": the non-zero parts of a figure's split, when a label map names them. */
function splitText(split) {
  const keys = Object.keys(split ?? {});
  const map = keys.length > 0 ? SPLIT_MAPS.find((m) => keys.every((key) => Object.hasOwn(m, key))) : null;
  if (!map) return null;
  const parts = keys.filter((key) => split[key] > 0).map((key) => `${label(map, key)} ${split[key]}`);
  // One kind of the figure alone restates its value; a live state or required action names the state (RPT-PAGE-033).
  if (map === METRIC_SPLIT_LABELS && parts.length < 2) return null;
  return parts.length > 0 ? parts.join(', ') : null;
}

/** The words of a suppressed comparison, shared by every reporting view that shows one (RPT-PERIOD-032). */
export function suppressedText(reason) {
  if (reason === 'small_sample') return SUPPRESSED_TEXT.small;
  if (reason === 'no_previous_data') return SUPPRESSED_TEXT.empty;
  return SUPPRESSED_TEXT.open;
}

/** The size of a delta in its figure's unit: "2.1", "2.1 points", "42m" (hours) or "2.3 min". */
function deltaSize(figure, delta) {
  const size = Math.abs(delta);
  if (figure.unit === 'hours') return formatBusinessDuration(size * 60);
  if (figure.unit === 'minutes') return `${size.toFixed(1)} min`;
  if (figure.unit === 'rate' || figure.unit === 'score') return `${formatOneDecimal(size)} points`;
  if (figure.unit === 'count') return String(Math.round(size));
  return size.toFixed(1);
}

/** The delta sentence of a figure's comparison: "down 2.1 points from the previous 30 days". */
// @spec RPT-CHART-035, RPT-VALUE-031, RPT-VALUE-033, RPT-VALUE-034, RPT-VALUE-036
function deltaText(figure, period) {
  const { delta } = figure.comparison;
  const span = comparisonSpanText(period?.preset, figure.comparison);
  if (delta === 0) return `No change from the ${span}`;
  return `${delta > 0 ? 'up' : 'down'} ${deltaSize(figure, delta)} from the ${span}`;
}

/** The comparison line, with the comparison period in words in its tooltip, opening below the line. */
// @spec UI-DS-CHART-032, UI-DS-OVERLAY-009
function Comparison({ figure, period }) {
  const comparison = figure.comparison;
  if (!comparison) return null;
  let text = null;
  if (comparison.suppressed) text = suppressedText(comparison.suppressed);
  else if (hasValue(comparison.delta)) text = deltaText(figure, period);
  if (!text) return null;
  const window = comparison.fromDate && comparison.toDate ? `Compared with ${formatPeriod(comparison)}` : null;
  return <MetricDelta tooltip={window ? `${window}, n = ${comparison.previousN ?? 0}` : null}>{text}</MetricDelta>;
}

/** The "No data" reason of a figure: "No records", "Zero denominator". */
function noDataReason(figure) {
  const reason = /No data \((.+)\)\.$/.exec(describeMetricValue(figure))?.[1];
  return reason ? `${reason[0].toUpperCase()}${reason.slice(1)}` : null;
}

/**
 * `figure` a MetricValue or MetricError; `scope` `{ programCodes, filter,
 * storeEpoch }` for its drill target; `timeZone` the viewer's zone for the
 * as-of line of a work count (omitted: no as-of line); `period` the view's resolved period, which names
 * the comparison span (omitted: the span is read from the comparison window).
 * @spec RPT-PAGE-003, RPT-PAGE-004, RPT-VIEW-004, RPT-VIEW-009, RPT-PERIOD-028, RPT-PERIOD-032, RPT-CHART-026, RPT-PERIOD-002, RPT-VALUE-020
 * @spec RPT-PERIOD-049, RPT-PAGE-033
 */
// `drillTarget` overrides the Insights drill: a report tile links to its report cell (RPT-SCREEN-033).
export function MetricTile({ figure, name, scope, timeZone, period, onRetry, sparkline, extra, className, drillTarget }) {
  const lines = [];
  if (figure && !figure.error) {
    if (figure.value === null) {
      const reason = noDataReason(figure);
      if (reason) lines.push(<span key="reason">{reason}</span>);
    }
    if (figure.smallSample) lines.push(<span key="small">Small sample</span>);
    const basis = periodBasisLabel(figure.basis?.periodBasis);
    if (basis) lines.push(<span key="basis">{basis}</span>);
    const comparison = <Comparison key="comparison" figure={figure} period={period} />;
    // "Small sample" already says why a small figure is not compared (RPT-PERIOD-049).
    const saidBySmallSample = figure.smallSample && figure.comparison?.suppressed === 'small_sample';
    if (figure.comparison && !saidBySmallSample) lines.push(comparison);
    const split = splitText(figure.split);
    if (split) lines.push(<span key="split">{split}</span>);
    if (figure.basis?.periodBasis == null && !figure.key?.startsWith('groundtruth.') && timeZone && figure.asOfIso) {
      lines.push(<span key="asof">{`As of ${formatDateTime(figure.asOfIso, { timeZone, variant: 'time' })}`}</span>);
    }
  }
  if (extra) lines.push(<span key="extra">{extra}</span>);
  const delta = lines.length > 0 ? <span className="flex flex-col gap-1">{lines}</span> : null;
  return (
    <div data-metric-key={figure?.key} className={className}>
      <MetricCard name={name ?? tileName(figure)} metric={figure} drillTarget={drillTarget === undefined ? drillTargetOf(figure, scope) : drillTarget} delta={delta} sparkline={sparkline} onRetry={onRetry} className="h-full" />
    </div>
  );
}
