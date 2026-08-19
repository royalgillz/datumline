// The score trend (reporting design, Charts: the chart table row "Score
// trend"; Run-chart signals): quality.avg_score per week or month bucket on
// a 0 to 100 axis, each bucket named by its grain (bucketNames), empty
// buckets as gaps, n in the tooltip. One program adds the dashed band
// thresholds of each bucket's counted versions, stepped where they change,
// and on the Overview the median line, shift brackets and the signal note;
// two to four programs draw one directly labelled line each; more than four
// become small multiples (ChartFrame). Every point drills to its bucket.
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis, usePlotArea, useXAxisScale, useYAxisScale } from 'recharts';

import { ChartArea, ChartFrame, END_LABEL_PAD, LineEndLabel } from '../../ui/charts/ChartFrame.jsx';
import { CLASSIFICATION_LABELS, label } from '../../ui/labels.js';
import { AXIS, bucketNames, ChartError, CURSOR, drillCell, DrillMark, drillQuery, figureText, isLonePoint, LoneMarker, nameOf, PartialCaption, partialMarks, plural, useAxisFit, useDrill } from '../overview/chartKit.jsx';

const Y_DOMAIN = Object.freeze([0, 100]);
const Y_TICKS = Object.freeze([0, 25, 50, 75, 100]);
const MIN_POINTS = 3;
/** The band labels' right margin, wide enough for "Meets Standard". */
const BAND_LABEL_MARGIN = 104;
/** A surface-coloured outline under label text, so a line or point behind it never strikes it through. */
const HALO = Object.freeze({ stroke: 'var(--surface)', strokeWidth: 3, paintOrder: 'stroke' });
/** Band threshold lines, highest first; Critical starts at 0 and draws no line. */
const THRESHOLD_CLASSES = Object.freeze(['meets_standard', 'medium', 'high']);
/** Program series take the categorical palette in series order, never a classification fill. */
// @spec UI-DS-VIZ-006, UI-DS-CHART-004, RPT-CHART-007
const SERIES_FILLS = Object.freeze(['var(--viz-cat-1)', 'var(--viz-cat-2)', 'var(--viz-cat-3)', 'var(--viz-cat-4)']);

const hasValue = (v) => typeof v === 'number' && Number.isFinite(v);
const seriesLabel = (series, key) => series?.find((s) => s.key === key)?.label ?? (key === 'value' ? 'Average score' : key);

/** Recharts tooltip content: the bucket's name (week or month), then each series' figure with its n. */
// @spec RPT-CHART-014, RPT-CHART-070, RPT-CHART-071
export function ScoreTrendTooltip({ active, label: bucketKey, payload, series, bucket }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload ?? {};
  return (
    <div className="rounded-md border border-border-control bg-surface px-3 py-2 text-small">
      <p className="font-medium">{bucketNames(bucket).title(row.key ?? bucketKey)}</p>
      {payload.map((item) => {
        const figure = row.figures?.[item.dataKey];
        return <p key={item.dataKey} className="tabular-nums">{`${seriesLabel(series, item.dataKey)}: ${figure?.display ?? 'No data'}`}</p>;
      })}
    </div>
  );
}

/** The dashed band thresholds, one stepped line per class across the buckets. */
function BandSteps({ rows, classes }) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  const plot = usePlotArea();
  if (!x || !y || !plot || rows.length === 0) return null;
  const xs = rows.map((row) => x(row.key));
  // Right after the buckets change, the scale may not know every new key yet: draw nothing until it does.
  if (!xs.every(hasValue)) return null;
  const half = rows.length > 1 ? (xs[1] - xs[0]) / 2 : 12;
  return (
    <g data-slot="band-thresholds">
      {classes.map((classification) => {
        let d = '';
        let last = null;
        rows.forEach((row, i) => {
          const value = row.thresholds?.[classification];
          if (!hasValue(value)) return;
          const py = y(value);
          d += `${d ? 'L' : 'M'}${Math.max(xs[i] - half, plot.x)},${py}H${Math.min(xs[i] + half, plot.x + plot.width)}`;
          last = py;
        });
        if (last === null) return null;
        // The label sits in the right margin beside the line's last step, so no line, point or median crosses it.
        return (
          <g key={classification}>
            <path d={d} fill="none" stroke="var(--text-muted)" strokeWidth={1} strokeDasharray="4 4" />
            <text x={plot.x + plot.width + 4} y={last} dominantBaseline="central" fontSize={12} fill="var(--text-muted)" {...HALO}>
              {label(CLASSIFICATION_LABELS, classification)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** The median line and a bracket over each shift, labelled at the marks (Run-chart signals). */
function Signals({ signals, bucket }) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  const plot = usePlotArea();
  if (!x || !y || !plot || !hasValue(signals?.median)) return null;
  const my = y(signals.median);
  if (!hasValue(my)) return null;
  const right = plot.x + plot.width;
  const top = plot.y + 16;
  return (
    <g data-slot="run-chart-signals">
      <line x1={plot.x} x2={right} y1={my} y2={my} stroke="var(--text)" strokeWidth={1} />
      <text x={right - 4} y={my - 4} textAnchor="end" fontSize={12} fill="var(--text)" {...HALO}>
        {`Median ${signals.median.toFixed(1)}`}
      </text>
      {(signals.shifts ?? []).map((shift) => {
        const x1 = x(shift.fromKey);
        const x2 = x(shift.toKey);
        if (!hasValue(x1) || !hasValue(x2)) return null;
        return (
          <g key={`${shift.fromKey}-${shift.toKey}`} data-slot="shift-bracket">
            <path d={`M${x1},${top + 6}V${top}H${x2}V${top + 6}`} fill="none" stroke="var(--text)" strokeWidth={1} />
            <text x={(x1 + x2) / 2} y={top - 4} textAnchor="middle" fontSize={12} fill="var(--text)">
              {`Shift: ${shift.length} ${plural(shift.length, bucket, `${bucket}s`)} ${shift.side} median`}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** Each program's label beside its last non-null point. */
function EndLabels({ rows, series }) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  const plot = usePlotArea();
  if (!y || !plot) return null;
  const labelled = series.map((s) => {
    const last = [...rows].reverse().find((row) => hasValue(row[s.key]));
    const lastX = last && x ? x(last.key) : undefined;
    return { key: s.key, label: s.label, ys: last ? [y(last[s.key])] : [], lastX: Number.isFinite(lastX) ? lastX : undefined };
  });
  return <LineEndLabel series={labelled} x={plot.x + plot.width} bottom={plot.y + plot.height} />;
}

/** One series' point: a drillable dot, hollow for a small sample. */
/** A bucket's point as a drillable mark: a click opens that week's or month's figure. */
// @spec RPT-PERIOD-036
// A lone point (no neighbour with a value) is the larger ringed marker (RPT-CHART-049).
function pointDot(seriesKey, stroke, scope, onDrill, rows, names) {
  const values = (rows ?? []).map((row) => row[seriesKey]);
  return function ScorePoint({ cx, cy, payload, index }) {
    if (!hasValue(cx) || !hasValue(cy) || !hasValue(payload?.[seriesKey])) return <g key={`gap-${index}`} />;
    const figure = payload.figures?.[seriesKey];
    return (
      <DrillMark key={`${seriesKey}-${payload.key}`} query={drillQuery(figure, scope)} onDrill={onDrill} title={`${names.title(payload.key)}: ${figure?.display ?? ''}`}>
        {isLonePoint(values, index) && !figure?.smallSample ? <LoneMarker cx={cx} cy={cy} fill={stroke} /> : <circle cx={cx} cy={cy} r={figure?.smallSample ? 3.5 : 3} fill={figure?.smallSample ? 'var(--surface)' : stroke} stroke={stroke} strokeWidth={1.5} />}
      </DrillMark>
    );
  };
}

/**
 * `chart` is the score_trend object of chartFor (or a MetricError entry).
 * @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-006, RPT-CHART-011, RPT-CHART-012, RPT-CHART-013, RPT-CHART-014, RPT-CHART-015, RPT-CHART-016
 * @spec RPT-CHART-028, RPT-CHART-029, RPT-CHART-030, RPT-CHART-045
 * @spec RPT-SIGNAL-007, RPT-SIGNAL-008, RPT-SIGNAL-009, RPT-SIGNAL-010, RPT-SIGNAL-011, RPT-SIGNAL-006, DATA-BUILD-021
 * @spec RPT-CHART-047, RPT-CHART-048, RPT-CHART-049, UI-DS-CHART-043, UI-DS-CHART-044, RPT-CHART-070, RPT-CHART-071
 */
export function ScoreTrend({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const name = nameOf(chart, 'Score trend');
  const rows = chart?.rows ?? [];
  const series = chart?.series ?? [{ key: 'value', label: 'Average score' }];
  const bucket = chart?.bucket ?? 'week';
  const names = bucketNames(bucket);
  const single = series.length === 1;
  const classes = single ? THRESHOLD_CLASSES.filter((c) => rows.some((row) => hasValue(row.thresholds?.[c]))) : [];
  // Partial first and last weeks, read from each week's first drawn figure basis.
  const marks = partialMarks(rows.map((row) => ({ key: row.key, basis: series.map((s) => row.figures?.[s.key]?.basis).find(Boolean) })), bucket);
  // Axes and the right margin sized from the live widths of their labels (UI-DS Label fitting): end labels sit 14 px out beside a point at the edge.
  const fit = useAxisFit({
    keys: rows.map((row) => row.key),
    tickOf: (key) => marks.tick(key, names.tick(key)),
    yLabels: Y_TICKS.map((v) => `${v}%`),
    yMin: 40,
    rightLabels: series.length > 1 ? series.map((s) => s.label) : classes.map((c) => label(CLASSIFICATION_LABELS, c)),
    rightMin: series.length > 1 ? 72 : classes.length > 0 ? BAND_LABEL_MARGIN : 16,
    rightPad: series.length > 1 ? END_LABEL_PAD : 8,
  });
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const pointCount = chart?.pointCount ?? 0;
  const fillOf = (key) => SERIES_FILLS[Math.max(0, series.findIndex((s) => s.key === key)) % SERIES_FILLS.length];
  // A small-multiple panel keeps 16 px on the right, or half its last time label.
  const panelRight = Math.max(16, rows.length ? Math.ceil(fit.widthOf(marks.tick(rows.at(-1).key, names.tick(rows.at(-1).key))) / 2) + 2 : 0);

  const table = {
    caption: `${name}: average score per ${names.unit}`,
    columns: [
      { key: 'week', label: names.column },
      ...series.map((s) => ({ key: `series-${s.key}`, label: s.label })),
      ...classes.map((c) => ({ key: `band-${c}`, label: `${label(CLASSIFICATION_LABELS, c)} from` })),
    ],
    rows: rows.map((row) => ({
      week: marks.cell(row.key, names.cell(row.key)),
      ...Object.fromEntries(series.map((s) => [`series-${s.key}`, drillCell(figureText(row.figures?.[s.key]), drillQuery(row.figures?.[s.key], scope))])),
      ...Object.fromEntries(classes.map((c) => [`band-${c}`, hasValue(row.thresholds?.[c]) ? String(row.thresholds[c]) : ''])),
    })),
  };

  const renderChart = ({ series: shown, panel }) => (
    <div ref={panel ? undefined : fit.ref} className="relative flex flex-col gap-2">
      {panel ? null : fit.probe}
      <ChartArea height={panel ? 160 : 260}>
        <LineChart data={rows} margin={{ top: 28, right: panel ? panelRight : fit.right, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis dataKey="key" {...AXIS} tickFormatter={(key) => marks.tick(key, names.tick(key))} {...(!panel && fit.ticks ? { ticks: fit.ticks, interval: 0 } : { interval: 'preserveStartEnd' })} />
          <YAxis domain={Y_DOMAIN} ticks={Y_TICKS} tickFormatter={(v) => `${v}%`} {...AXIS} width={fit.yWidth} />
          <Tooltip content={<ScoreTrendTooltip series={series} bucket={bucket} />} cursor={CURSOR} isAnimationActive={false} />
          {!panel && classes.length > 0 ? <BandSteps rows={rows} classes={classes} /> : null}
          {!panel && chart?.signals ? <Signals signals={chart.signals} bucket={bucket} /> : null}
          {shown.map((s) => (
            <Line
              key={s.key}
              dataKey={s.key}
              type="linear"
              stroke={fillOf(s.key)}
              strokeWidth={2}
              dot={pointDot(s.key, fillOf(s.key), scope, onDrill, rows, names)}
              activeDot={false}
              isAnimationActive={false}
            />
          ))}
          {!panel && shown.length > 1 ? <EndLabels rows={rows} series={shown} /> : null}
        </LineChart>
      </ChartArea>
      {panel ? null : <PartialCaption text={marks.caption} />}
      {!panel && chart?.signalNote ? <p className="text-small text-muted">{chart.signalNote}</p> : null}
    </div>
  );

  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={series}
      yDomain={Y_DOMAIN}
      renderChart={renderChart}
      table={table}
      pointCount={pointCount}
      minPoints={MIN_POINTS}
      emptyText={`Not enough data for a trend: ${pointCount} ${plural(pointCount, 'point', 'points')} in this period`}
      headingLevel={headingLevel}
    />
  );
}
