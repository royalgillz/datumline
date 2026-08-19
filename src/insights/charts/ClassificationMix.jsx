// The classification mix over time (reporting design, Charts: the chart table
// row "Classification mix over time"): a 100% stacked bar per bucket,
// Critical at the bottom to Meets Standard at the top, each segment filled
// from CLASSIFICATION_VIZ and labelled by class, with its marker, beside the latest bar, counts
// in the tooltip. Every segment drills to its class in its bucket.
import { Fragment } from 'react';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis, usePlotArea, useXAxisScale, useYAxisScale } from 'recharts';

import { ChartArea, ChartFrame, CLASSIFICATION_VIZ, LineEndLabel } from '../../ui/charts/ChartFrame.jsx';
import { CLASSIFICATION_LABELS, label } from '../../ui/labels.js';
import { AXIS, bucketNames, ChartError, CURSOR, drillBar, useAxisFit, drillCell, drillQuery, figureText, nameOf, PartialCaption, partialMarks, plural, useDrill } from '../overview/chartKit.jsx';

/** Bottom to top of the stack. */
const STACK_ORDER = Object.freeze(['critical', 'high', 'medium', 'meets_standard']);
const Y_TICKS = Object.freeze([0, 25, 50, 75, 100]);
const MIN_POINTS = 3;

const hasValue = (v) => typeof v === 'number' && Number.isFinite(v);

/** Recharts tooltip content: the bucket's name (week or month), then each class's count of the bucket's total, top of the stack first. */
// @spec RPT-CHART-017, RPT-CHART-070, RPT-CHART-071
export function ClassificationMixTooltip({ active, label: bucketKey, payload, bucket }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload ?? {};
  return (
    <div className="rounded-md border border-border-control bg-surface px-3 py-2 text-small">
      <p className="font-medium">{bucketNames(bucket).title(row.key ?? bucketKey)}</p>
      {[...STACK_ORDER].reverse().map((classification) => {
        const figure = row.figures?.[classification];
        const text = figure && hasValue(figure.numerator) && figure.denominator > 0 ? `${figure.numerator} of ${figure.denominator}` : 'No data';
        return <p key={classification} className="tabular-nums">{`${label(CLASSIFICATION_LABELS, classification)}: ${text}`}</p>;
      })}
    </div>
  );
}

/** Each class's marker and label beside the middle of its segment in the latest bar with data. */
// @spec UI-DS-VIZ-001, UI-DS-VIZ-002, UI-DS-VIZ-003, UI-DS-VIZ-004
function SegmentLabels({ rows }) {
  const y = useYAxisScale();
  const x = useXAxisScale();
  const plot = usePlotArea();
  const last = [...rows].reverse().find((row) => STACK_ORDER.some((c) => hasValue(row[c])));
  if (!y || !x || !plot || !last) return null;
  let base = 0;
  const series = STACK_ORDER.map((classification) => {
    const share = hasValue(last[classification]) ? last[classification] : 0;
    const mid = base + share / 2;
    base += share;
    return { key: classification, classification, label: label(CLASSIFICATION_LABELS, classification), ys: [y(mid)] };
  });
  if (!series.every((entry) => hasValue(entry.ys[0]))) return null;
  return <LineEndLabel series={series} x={plot.x + plot.width} bottom={plot.y + plot.height} />;
}

/**
 * `chart` is the classification_mix object of chartFor (or a MetricError entry).
 * @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-006, RPT-CHART-007, RPT-CHART-008, RPT-CHART-011, RPT-CHART-012, RPT-CHART-013, RPT-CHART-017, RPT-CHART-028, RPT-CHART-030
 * @spec UI-DS-CHART-036, UI-DS-CHART-041, UI-DS-CHART-043, UI-DS-CHART-044, RPT-CHART-070, RPT-CHART-071
 */
export function ClassificationMix({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const name = nameOf(chart, 'Classification mix');
  const rows = chart?.rows ?? [];
  const bucket = chart?.bucket ?? 'week';
  const names = bucketNames(bucket);
  // Partial first and last buckets (RPT-CHART-048), read from each bucket's figure basis.
  const marks = partialMarks(rows.map((row) => ({ key: row.key, basis: STACK_ORDER.map((c) => row.figures?.[c]?.basis).find(Boolean) })), bucket);
  // Axes sized from the live widths of their labels; the class labels beside the latest bar follow a 10 px marker (UI-DS Label fitting).
  const fit = useAxisFit({
    keys: rows.map((row) => row.key),
    tickOf: (key) => marks.tick(key, names.tick(key)),
    yLabels: Y_TICKS.map((v) => `${v}%`),
    yMin: 40,
    rightLabels: STACK_ORDER.map((c) => label(CLASSIFICATION_LABELS, c)),
    rightMin: 124,
    rightPad: 8 + 10 + 8,
  });
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const pointCount = chart?.pointCount ?? 0;
  const table = {
    caption: `${name}: share and count of each classification per ${names.unit}`,
    columns: [{ key: 'week', label: names.column }, ...STACK_ORDER.map((c) => ({ key: `class-${c}`, label: label(CLASSIFICATION_LABELS, c) }))],
    rows: rows.map((row) => ({
      week: marks.cell(row.key, names.cell(row.key)),
      ...Object.fromEntries(STACK_ORDER.map((c) => [`class-${c}`, drillCell(figureText(row.figures?.[c]), drillQuery(row.figures?.[c], scope))])),
    })),
  };

  const renderChart = () => (
    <div ref={fit.ref} className="relative flex flex-col gap-2">
    {fit.probe}
    <ChartArea height={260}>
      {/* Room above the 100% tick keeps the top labels' line boxes whole under text-spacing overrides (UI-DS-A11Y-006). */}
      <BarChart data={rows} margin={{ top: 20, right: fit.right, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
        <XAxis dataKey="key" {...AXIS} tickFormatter={(key) => marks.tick(key, names.tick(key))} {...(fit.ticks ? { ticks: fit.ticks, interval: 0 } : { interval: 'preserveStartEnd' })} />
        <YAxis domain={[0, 100]} ticks={Y_TICKS} {...AXIS} tickFormatter={(v) => `${v}%`} width={fit.yWidth} />
        <Tooltip content={<ClassificationMixTooltip bucket={bucket} />} cursor={CURSOR} isAnimationActive={false} />
        {STACK_ORDER.map((classification) => (
          <Bar
            key={classification}
            dataKey={classification}
            stackId="mix"
            fill={CLASSIFICATION_VIZ[classification].fill}
            isAnimationActive={false}
            shape={drillBar({
              fill: CLASSIFICATION_VIZ[classification].fill,
              // A 2 px surface gap between neighbouring segments (UI-DS-CHART-036).
              gap: 2,
              // Its class shape in surface ink, so a segment is named by shape as well as colour (UI-DS-CHART-041).
              glyph: classification,
              onDrill,
              // An empty bucket is a gap: no segment to drill (RPT-CHART-013).
              queryOf: (row) => (hasValue(row?.[classification]) ? drillQuery(row?.figures?.[classification], scope) : null),
              titleOf: (row) => `${label(CLASSIFICATION_LABELS, classification)}, ${names.phrase(row?.key)}: ${row?.figures?.[classification]?.display ?? ''}`,
            })}
          />
        ))}
        <SegmentLabels rows={rows} />
      </BarChart>
    </ChartArea>
    <PartialCaption text={marks.caption} />
    </div>
  );

  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={[{ key: 'mix', label: name }]}
      renderChart={renderChart}
      table={table}
      pointCount={pointCount}
      minPoints={MIN_POINTS}
      emptyText={`Not enough data for a trend: ${pointCount} ${plural(pointCount, 'point', 'points')} in this period`}
      headingLevel={headingLevel}
    />
  );
}

/**
 * The classification mix as rows (a report's `classification_bar`): one row
 * per group, a bar of the class shares in the classification fills, and
 * each class named with its figure, so no class is told apart by colour
 * alone. `rows` are `{ key, name, query?, counts: [{ key, value, display, query? }] }`;
 * a `query` links the row name or class count to its drill.
 * @spec RPT-SCREEN-011, UI-DS-VIZ-001
 */
export function ClassificationMixRows({ rows }) {
  return (
    <ul data-slot="classification-rows" className="flex flex-col gap-4">
      {rows.map((row) => {
        const total = row.counts.reduce((sum, c) => sum + c.value, 0);
        return (
          <li key={row.key} className="flex flex-col gap-1">
            <span className="text-sm font-medium">{row.query ? drillCell(row.name, row.query) : row.name}</span>
            {total > 0 ? (
              <span aria-hidden="true" className="flex h-4 w-full overflow-hidden rounded-sm">
                {row.counts.map((c) => (
                  <span key={c.key} style={{ width: `${(c.value / total) * 100}%`, background: CLASSIFICATION_VIZ[c.key]?.fill }} />
                ))}
              </span>
            ) : null}
            <span className="text-small text-muted tabular-nums">
              {total > 0
                ? row.counts.map((c, i) => (
                    <Fragment key={c.key}>
                      {i > 0 ? ' · ' : null}
                      {c.query ? drillCell(`${label(CLASSIFICATION_LABELS, c.key)} ${c.display}`, c.query) : `${label(CLASSIFICATION_LABELS, c.key)} ${c.display}`}
                    </Fragment>
                  ))
                : 'No data (no records)'}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
