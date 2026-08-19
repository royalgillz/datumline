// Shared pieces of the Insights charts (reporting design, Charts; UI-DS
// Charts: chart chrome): a mark's drill target, the click that opens it, the
// quiet axis props, a drillable SVG mark, a data-table cell that links to the
// same drill, and the failed-chart card. Colours are chart tokens only.
// Every Insights chart draws with Recharts 3.11.3, pinned exactly with react-is 19.3.0.
// @spec RPT-CHART-001, RPT-CHART-009
import { Text } from 'recharts';

import { encodeDrillTarget } from '../../domain/metrics/drillTarget.js';
import { partialBucket } from '../../domain/metrics/periods.js';
import { useRouter } from '../../shell/router.jsx';
import { Button } from '../../ui/Button.jsx';
import { categoryTicks, ClassMarker, useTextWidths, useWidth } from '../../ui/charts/ChartFrame.jsx';
import { Card, CardTitle } from '../../ui/Card.jsx';
import { RequestId } from '../../ui/EmptyState.jsx';
import { formatLocalDate, formatMonth } from '../../ui/format.js';
import { CELL_LINK } from '../../ui/layout.js';

/**
 * Axis chrome: muted caption ticks, a 1 px control-border axis line, no tick
 * marks, every tick shown (the category axes carry the direct labels). The
 * category axis line sits at the value axis's zero, so it is the zero baseline.
 * @spec UI-DS-VIZ-009, UI-DS-CHART-004
 */
export const AXIS = Object.freeze({
  stroke: 'var(--border-control)',
  tickLine: false,
  interval: 0,
  tick: Object.freeze({ fill: 'var(--text-muted)', fontSize: 12 }),
});

/**
 * A category tick written on one line (Recharts' own tick wraps a label to
 * the axis width, splitting a stage or a name into pieces).
 */
export function PlainTick({ x = 0, y = 0, payload, textAnchor = 'middle', orientation }) {
  const dy = orientation === 'bottom' ? '0.71em' : '0.32em';
  return (
    <text x={x} y={y} dy={dy} textAnchor={textAnchor} fontSize={12} fill="var(--text-muted)" className="recharts-cartesian-axis-tick-value">
      {payload?.value}
    </text>
  );
}

/** A category tick wrapped to its group's width (Recharts hands a tick the whole axis width). */
export function WrappedTick({ x = 0, y = 0, payload, width, visibleTicksCount }) {
  const groupWidth = width && visibleTicksCount ? width / visibleTicksCount - 8 : 120;
  return (
    <Text x={x} y={y + 4} width={groupWidth} textAnchor="middle" verticalAnchor="start" fontSize={12} fill="var(--text-muted)" className="recharts-cartesian-axis-tick-value">
      {payload?.value}
    </Text>
  );
}

/**
 * The fitted axes of a Recharts chart over category `keys` (UI-DS Charts: Label fitting): `ref` for the
 * chart's wrapper and `probe` to render inside it; `yWidth`, a value axis as wide as its widest label
 * plus 10 px (at least `yMin`); `right`, a margin holding the widest of `rightLabels` plus `rightPad`
 * (at least `rightMin`) and half the last category tick plus 2 px; and `ticks`, the category keys to
 * label (undefined: every one). `words` measures a wrapped label by its widest word. Fixed sizes until
 * the texts are measured.
 * @spec UI-DS-CHART-043, UI-DS-CHART-044
 */
export function useAxisFit({ keys = [], tickOf = (key) => String(key), yLabels = [], yMin = 0, rightLabels = [], rightMin = 0, rightPad = 8, from = 'end', words = false, edgeTick = true }) {
  const [ref, width] = useWidth();
  const tickTexts = keys.map(tickOf);
  const pieces = words ? tickTexts.flatMap((text) => String(text).split(' ')) : tickTexts;
  const { probe, widthOf } = useTextWidths([...yLabels, ...rightLabels, ...pieces]);
  const widest = (list) => Math.max(0, ...list.map(widthOf));
  const yWidth = Math.max(yMin, yLabels.length ? Math.ceil(widest(yLabels)) + 10 : 0);
  // A centred last tick needs half its width past the plot; a chart with its own right axis (edgeTick false) has that room.
  const lastTick = edgeTick && tickTexts.length ? widthOf(tickTexts.at(-1)) : 0;
  const right = Math.max(rightMin, rightLabels.length ? Math.ceil(widest(rightLabels)) + rightPad : 0, lastTick ? Math.ceil(lastTick / 2) + 2 : 0);
  const ticks = categoryTicks(keys, { widest: widest(pieces), plotWidth: width - yWidth - right, from });
  return { ref, probe, yWidth, right, ticks, widthOf, width };
}

/** Recharts' hover cursor, drawn from tokens. */
export const CURSOR = Object.freeze({ stroke: 'var(--border-control)', fill: 'var(--viz-band)' });

export { figureText, plural, trendEmptyText } from './figureText.js';

/** "Sep 14": a bucket's date key as a short axis label (formatted by format.js, year dropped). */
export function shortDate(dateKey) {
  return formatLocalDate(dateKey).replace(/, \d{4}$/, '');
}

/**
 * How a time chart names its buckets (reporting design, Charts: names each time bucket by its
 * grain): a week by its Monday ("Week of Sep 14, 2026", tick "Sep 14", column "Week of"), a month
 * by `formatMonth` ("Sep 2026" everywhere, column "Month").
 * @spec RPT-CHART-070, RPT-CHART-071
 */
export function bucketNames(bucket) {
  const month = bucket === 'month';
  return {
    unit: month ? 'month' : 'week',
    column: month ? 'Month' : 'Week of',
    cell: (key) => (month ? formatMonth(key) : formatLocalDate(key)),
    title: (key) => (month ? formatMonth(key) : `Week of ${formatLocalDate(key)}`),
    phrase: (key) => (month ? formatMonth(key) : `week of ${formatLocalDate(key)}`),
    tick: (key) => (month ? formatMonth(key) : shortDate(key)),
  };
}

/**
 * The partial buckets of a time series (reporting design, Partial buckets), read from each
 * point's own figure basis through the shared `partialBucket`: `tick(key, text)` adds the
 * asterisk to an axis label, `cell(key, text)` adds the counted days to a data-table group cell,
 * and `caption` names every partial bucket once (null when none is partial).
 * @spec RPT-CHART-048
 */
export function partialMarks(points, bucket) {
  const partial = new Map();
  for (const point of points ?? []) {
    const clipped = point?.key ? partialBucket(point.key, point.basis, bucket) : null;
    if (clipped) partial.set(point.key, clipped);
  }
  const days = (c) => `${shortDate(c.fromDate)} to ${shortDate(c.toDate)}`;
  const name = (key) => (bucket === 'month' ? formatMonth(key) : shortDate(key));
  const unit = bucket === 'month' ? 'month' : 'week';
  return {
    tick: (key, text) => (partial.has(key) ? `${text}*` : text),
    cell: (key, text) => (partial.has(key) ? `${text} (partial: ${days(partial.get(key))})` : text),
    caption:
      partial.size === 0
        ? null
        : `* Partial ${partial.size === 1 ? unit : `${unit}s`}: ${[...partial].map(([key, c]) => `${name(key)} counts ${days(c)}`).join('; ')}.`,
  };
}

/**
 * The one small-sample statement of a chart (reporting design, Charts): `small` of `total` drawn
 * marks are small samples; "Most {noun} rest on fewer than {threshold} ({how})." when more than
 * half are, "{marked} rest on fewer than {threshold}." otherwise, and null when none is.
 * @spec RPT-CHART-050
 */
export function smallSampleText({ small, total, noun, marked, how, threshold }) {
  if (!(small > 0)) return null;
  return small > total / 2 ? `Most ${noun} rest on fewer than ${threshold} (${how}).` : `${marked} rest on fewer than ${threshold}.`;
}

/**
 * The caption under a plot naming its partial buckets, or nothing. `placeholder` keeps its height
 * but hides it (small-multiple panels stay one height while the caption is read once).
 */
export function PartialCaption({ text, placeholder = false }) {
  if (text && placeholder) {
    return (
      <p className="invisible text-caption" aria-hidden="true">
        {text}
      </p>
    );
  }
  return text ? (
    <p data-slot="partial-buckets" className="text-caption text-muted">
      {text}
    </p>
  ) : null;
}

/** True when the value at `index` has a value and no neighbour does (a lone point, reporting design, Charts). */
export function isLonePoint(values, index) {
  const has = (v) => typeof v === 'number' && Number.isFinite(v);
  return has(values[index]) && !has(values[index - 1]) && !has(values[index + 1]);
}

/**
 * A lone point's marker: 4 px radius in the series colour with a 2 px --surface ring.
 * @spec RPT-CHART-049
 */
export function LoneMarker({ cx, cy, fill }) {
  return (
    <g data-lone-point="">
      <circle cx={cx} cy={cy} r={4} fill={fill} stroke="var(--surface)" strokeWidth={2} />
    </g>
  );
}

/**
 * The drill target of one figure behind a mark: the figure's metric, part,
 * resolved dates and instant, with the chart's programs, filter and store
 * epoch, and the page (`me`) when the figure is a My performance figure.
 * Explicit dates win over the preset (reporting design, Drill-down).
 * Null when the figure cannot be drilled (an error, no fingerprint).
 * @spec RPT-DRILL-029
 */
export function drillTargetOf(figure, scope = {}, { part, group } = {}) {
  if (!figure || figure.error || !figure.drill || !figure.asOfIso || !scope.storeEpoch) return null;
  const chosen = part ?? figure.drill.parts?.[0];
  const fp = figure.drill.fingerprints?.[chosen];
  if (!chosen || !fp) return null;
  const fromDate = figure.basis?.fromDate ?? undefined;
  const toDate = figure.basis?.toDate ?? undefined;
  return {
    key: figure.key,
    params: figure.params ?? {},
    part: chosen,
    group,
    fromDate,
    toDate,
    preset: fromDate || toDate ? 'custom' : undefined,
    programCodes: scope.programCodes,
    filter: scope.filter,
    page: scope.page,
    asOfIso: figure.asOfIso,
    storeEpoch: scope.storeEpoch,
    fp,
  };
}

/** The encoded drill query of a figure, or null. */
export function drillQuery(figure, scope, options) {
  const target = drillTargetOf(figure, scope, options);
  return target ? encodeDrillTarget(target) : null;
}

/** Navigates to the drill route of a query. */
export function useDrill() {
  const { navigate } = useRouter();
  return (query) => {
    if (query) navigate(`#/insights/drill?${query}`);
  };
}

/**
 * A drillable SVG mark: a group carrying `data-drill-target` that opens the
 * drill route on click. The data table holds the same drill as a link, so
 * the mark itself takes no tab stop.
 */
export function DrillMark({ query, onDrill, title, children }) {
  if (!query) return <g>{children}</g>;
  return (
    <g data-drill-target={query} onClick={() => onDrill(query)} style={{ cursor: 'pointer' }}>
      {title ? <title>{title}</title> : null}
      {children}
    </g>
  );
}

/**
 * A Recharts bar `shape` that draws the bar as a drillable mark. `queryOf(row,
 * index)` names the drill; `titleOf` its native tooltip.
 */
export function drillBar({ queryOf, titleOf, onDrill, fill, gap = 0, glyph }) {
  return function DrillBarShape(props) {
    const { x, y, width, height, payload, index } = props;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return <g />;
    // A stacked segment gives up `gap` px of its height, half at each end, so neighbours are parted by the surface (UI-DS-CHART-036).
    const h = Math.max(0, height);
    const cut = h > gap ? gap : 0;
    const w = Math.max(0, width);
    // A classification segment carries its class's shape in surface ink: 10 px, or its smaller side less 4 px, never under 8 px (UI-DS-CHART-041).
    const size = Math.min(10, w - 4, h - cut - 4);
    return (
      <DrillMark query={queryOf(payload, index)} onDrill={onDrill} title={titleOf?.(payload, index)}>
        <rect x={x} y={y + cut / 2} width={w} height={h - cut} fill={fill} />
        {glyph && size >= 8 ? <ClassMarker classification={glyph} cx={x + w / 2} cy={y + h / 2} size={size} ink="var(--surface)" slot="segment-glyph" /> : null}
      </DrillMark>
    );
  };
}

/** A data-table cell: the text, linked to its drill when it has one. */
export function drillCell(text, query) {
  if (!query) return text;
  return (
    <a href={`#/insights/drill?${query}`} className={CELL_LINK}>
      {text}
    </a>
  );
}

/** The plain name of a chart object: the server's, else the shared module's. */
export function nameOf(chart, fallback) {
  return chart?.name ?? fallback;
}

/**
 * A chart whose computation failed (a MetricError in the bundle): its name,
 * the error message and request ID, and Retry, inside its own card only.
 */
export function ChartError({ name, error, onRetry }) {
  return (
    <Card className="flex flex-col gap-2 p-5">
      <CardTitle as="h2" className="text-h2">
        {name}
      </CardTitle>
      <p className="text-small text-status-danger-fg">{error?.message ?? 'This chart could not be computed.'}</p>
      {error?.details?.requestId ? <RequestId requestId={error.details.requestId} className="justify-start" /> : null}
      {onRetry ? (
        <div>
          <Button variant="secondary" size={32} onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
