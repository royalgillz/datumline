// Time to audit (reporting design, Active time (Time to audit); Charts: the
// chart table row "Time to audit"): weekly effort.active_minutes as small
// multiples, one line panel per stage in stage order, every panel on the
// chart's one minutes yDomain (ChartFrame layout 'small_multiples'). The
// tooltip states the week's figure, n and the measured share; a week with
// seed-generated active time is labelled "synthetic" (the pilot badge's word)
// under its panel, in the tooltip and in the data table. Every point drills to
// its week's figure. A panel under 300 px labels only its first and last week.
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import { roundTicks } from '../../domain/metrics/axis.js';
import { ChartArea, ChartFrame } from '../../ui/charts/ChartFrame.jsx';
import { formatLocalDate } from '../../ui/format.js';
import { label, STAGE_LABELS } from '../../ui/labels.js';
import { AXIS, ChartError, CURSOR, DrillMark, drillCell, drillQuery, figureText, isLonePoint, LoneMarker, nameOf, PartialCaption, partialMarks, plural, shortDate, useAxisFit, useDrill } from '../overview/chartKit.jsx';

const MIN_POINTS = 3;
const STROKE = 'var(--viz-cat-1)';
const hasValue = (v) => typeof v === 'number' && Number.isFinite(v);
const NARROW_PANEL = 300;

/**
 * The time-axis ticks of a panel `width` px wide: only the first and last week below 300 px,
 * so no two labels touch; undefined (every label Recharts fits) otherwise.
 * @spec RPT-CHART-054
 */
export function timeTicks(keys, width) {
  if (!(width > 0) || width >= NARROW_PANEL || keys.length < 3) return undefined;
  return [keys[0], keys.at(-1)];
}

/** Recharts tooltip content of one stage panel: the week, its figure, n and the measured share. */
// @spec RPT-EFFORT-011, RPT-EFFORT-005
export function TimeToAuditTooltip({ active, label: bucketKey, payload, stageType }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload ?? {};
  const counts = row.counts?.[stageType] ?? { measured: 0, total: 0 };
  return (
    <div className="rounded-md border border-border-control bg-surface px-3 py-2 text-small">
      <p className="font-medium">{`Week of ${formatLocalDate(row.key ?? bucketKey)}`}</p>
      <p className="tabular-nums">{figureText(row[stageType])}</p>
      <p className="tabular-nums">{`n = ${counts.measured}`}</p>
      <p className="tabular-nums">{`measured ${counts.measured} of ${counts.total} attempts`}</p>
      {row.seeded?.[stageType] ? <p className="text-muted">Synthetic data</p> : null}
    </div>
  );
}

/** The caption under a panel naming its seed-generated ("synthetic") weeks, or null when none is. */
// @spec RPT-EFFORT-005
function seededText(rows, stageType) {
  const weeks = rows.filter((row) => row.seeded?.[stageType]).map((row) => shortDate(row.key));
  if (weeks.length === 0) return null;
  if (weeks.length <= 3) return `Synthetic ${plural(weeks.length, 'week', 'weeks')}: ${weeks.join(', ')}`;
  return `${weeks.length} synthetic weeks, ${weeks[0]} to ${weeks.at(-1)}`;
}

/** One stage's point: a drillable dot for a week with a value. */
function pointDot(stageType, scope, onDrill, rows) {
  const values = rows.map((row) => row[stageType]?.value ?? null);
  return function TimeToAuditPoint({ cx, cy, payload, index }) {
    const figure = payload?.[stageType];
    if (!hasValue(cx) || !hasValue(cy) || !hasValue(figure?.value)) return <g key={`gap-${index}`} />;
    return (
      <DrillMark key={`${stageType}-${payload.key}`} query={drillQuery(figure, scope)} onDrill={onDrill} title={`Week of ${formatLocalDate(payload.key)}: ${figure.display ?? ''}`}>
        {isLonePoint(values, index) ? <LoneMarker cx={cx} cy={cy} fill={STROKE} /> : <circle cx={cx} cy={cy} r={3} fill={STROKE} stroke={STROKE} strokeWidth={1.5} />}
      </DrillMark>
    );
  };
}

// One panel; its width decides the tick density. The partial-week caption is stated once, under the first panel.
// Its axes are sized from the live widths of their labels (UI-DS Label fitting): the last week's label fits the right margin.
function Panel({ shown, yDomain, first, rows, marks, scope, onDrill }) {
  const keys = rows.map((row) => row.key);
  const yTicks = roundTicks(yDomain[1]);
  const fit = useAxisFit({ keys, tickOf: (key) => marks.tick(key, shortDate(key)), yLabels: yTicks.map(String), yMin: 32, rightMin: 16 });
  const width = fit.width;
  const seeded = seededText(rows, shown.key);
  const ticks = timeTicks(keys, width) ?? fit.ticks;
  return (
    <div ref={fit.ref} className="relative flex flex-col gap-1">
      {fit.probe}
      <ChartArea height={180}>
        <LineChart data={rows} margin={{ top: 12, right: fit.right, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis dataKey="key" {...AXIS} ticks={ticks} tickFormatter={(key) => marks.tick(key, shortDate(key))} interval={ticks ? 0 : 'preserveStartEnd'} />
          <YAxis domain={yDomain} ticks={yTicks} {...AXIS} width={fit.yWidth} />
          <Tooltip content={<TimeToAuditTooltip stageType={shown.key} />} cursor={CURSOR} isAnimationActive={false} />
          <Line
            dataKey={(row) => row[shown.key]?.value ?? null}
            name={shown.label}
            type="linear"
            stroke={STROKE}
            strokeWidth={2}
            dot={pointDot(shown.key, scope, onDrill, rows)}
            activeDot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ChartArea>
      {seeded ? <p className="text-caption text-muted">{seeded}</p> : null}
      <PartialCaption text={marks.caption} placeholder={!first} />
    </div>
  );
}


/**
 * `chart` is the time_to_audit object of chartFor (or a MetricError entry).
 * @spec RPT-EFFORT-011, RPT-EFFORT-005, UI-DS-CHART-030, DATA-BUILD-022, UI-DS-VIZ-011, RPT-CHART-048, RPT-CHART-049, RPT-CHART-054, UI-DS-CHART-043, UI-DS-CHART-044
 */
export function TimeToAudit({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const name = nameOf(chart, 'Time to audit');
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const rows = chart?.rows ?? [];
  const stages = chart?.stages ?? [];
  const scope = chart?.drillScope ?? {};
  const pointCount = chart?.pointCount ?? 0;
  const series = stages.map((stageType) => ({ key: stageType, label: label(STAGE_LABELS, stageType) }));
  const marks = partialMarks(rows.map((row) => ({ key: row.key, basis: stages.map((s) => row[s]?.basis).find(Boolean) })), 'week');

  const table = {
    caption: `${name}: median active minutes per week`,
    columns: [{ key: 'week', label: 'Week of' }, ...series.map((s) => ({ key: s.key, label: s.label }))],
    rows: rows.map((row) => ({
      key: row.key,
      week: marks.cell(row.key, formatLocalDate(row.key)),
      ...Object.fromEntries(
        stages.map((stageType) => {
          const text = `${figureText(row[stageType])}${row.seeded?.[stageType] ? ' (synthetic)' : ''}`;
          return [stageType, drillCell(text, drillQuery(row[stageType], scope))];
        }),
      ),
    })),
  };

  const renderChart = ({ series: [shown], yDomain, panel }) => (
    <Panel key={shown.key} shown={shown} yDomain={yDomain} first={!panel || panel.index === 0} rows={rows} marks={marks} scope={scope} onDrill={onDrill} />
  );
  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={series}
      yDomain={chart?.yDomain}
      layout="small_multiples"
      renderChart={renderChart}
      table={table}
      pointCount={pointCount}
      minPoints={MIN_POINTS}
      emptyText={`Not enough data for a trend: ${pointCount} ${plural(pointCount, 'point', 'points')} in this period`}
      headingLevel={headingLevel}
    />
  );
}
