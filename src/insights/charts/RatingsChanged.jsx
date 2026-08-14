// Ratings changed in review, by rubric (reporting design, Ratings changed in
// review; Charts: the chart table row "Ratings changed in review, by
// rubric"): review.ratings_changed as one horizontal bar per rubric code in
// the order chartFor gives (descending share changed, ties by code), each
// labelled with its display ("18.2% (4 of 22)") and drilling to its figure;
// the within-one agreement and the weighted kappa with its band are read in
// the tooltip and the data table.
import { useId } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, Tooltip, XAxis, YAxis } from 'recharts';

import { roundTicks } from '../../domain/metrics/axis.js';
import { BarValueLabel, ChartArea, ChartFrame, useTextWidths, useWidth, valueAxisIntervals } from '../../ui/charts/ChartFrame.jsx';
import { AXIS, ChartError, CURSOR, DrillMark, PlainTick, drillCell, drillQuery, figureText, nameOf, smallSampleText, useDrill } from '../overview/chartKit.jsx';

const ROW_HEIGHT = 36;
const FILL = 'var(--viz-cat-1)';
/** The light tint of every bar while every drawn bar is a small sample (RPT-CHART-061). */
const TINT_OPACITY = 0.45;

/** A share figure's text with the small-sample marker when its denominator is 1 to 4 (reporting Small samples). */
const changedText = (figure) => `${figureText(figure)}${figure?.smallSample ? ', Small sample' : ''}`;

/** A drillable bar, hatched over its fill while its share is a small sample (as `drillBar`, plus the hatch); `tint` draws every bar in a light tint with no hatch. */
function hatchedBar({ hatchId, queryOf, titleOf, onDrill, fill, tint = false }) {
  return function RatingsBar({ x, y, width, height, payload, index }) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return <g />;
    const box = { x, y, width: Math.max(0, width), height: Math.max(0, height) };
    return (
      <DrillMark query={queryOf(payload, index)} onDrill={onDrill} title={titleOf?.(payload, index)}>
        <rect data-slot="ratings-bar" {...box} fill={fill} fillOpacity={tint ? TINT_OPACITY : undefined} />
        {payload?.changed?.smallSample && !tint ? <rect data-slot="small-sample-hatch" {...box} fill={`url(#${hatchId})`} /> : null}
      </DrillMark>
    );
  };
}

/** Recharts tooltip content: the rubric code, the share changed, the within-one agreement and the kappa. */
// @spec RPT-AGREE-011
export function RatingsChangedTooltip({ active, label, payload }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload ?? {};
  return (
    <div className="rounded-md border border-border-control bg-surface px-3 py-2 text-small">
      <p className="font-medium">{row.rubricCode ?? label}</p>
      <p className="tabular-nums">{`Changed: ${changedText(row.changed)}`}</p>
      <p className="tabular-nums">{`Within one point: ${figureText(row.withinOne)}`}</p>
      <p className="tabular-nums">{`Weighted kappa: ${figureText(row.kappa)}`}</p>
    </div>
  );
}

/**
 * `chart` is the ratings_changed object of chartFor (or a MetricError entry).
 * @spec RPT-AGREE-011, RPT-AGREE-012, RPT-CHART-011, UI-DS-VIZ-009, DATA-BUILD-023, RPT-CHART-061, UI-DS-CHART-045
 */
export function RatingsChanged({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const hatchId = `hatch-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`;
  const name = nameOf(chart, 'Ratings changed in review, by rubric');
  // The value axis holds only as many round ticks as its widest label fits (UI-DS-CHART-045).
  const [fitRef, fitWidth] = useWidth();
  const { probe, widthOf } = useTextWidths(['100%']);
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const rows = (chart?.rows ?? []).map((row) => ({ ...row, share: row.changed?.value ?? 0, shareLabel: row.changed?.value === null ? '' : row.changed?.display }));
  const queryOf = (row) => drillQuery(row?.changed, scope);
  const ticks = roundTicks(Math.max(5, ...rows.map((row) => row.share)), valueAxisIntervals(fitWidth - 56 - 112, widthOf('100%')));

  const table = {
    caption: `${name}: share of rating pairs changed, within-one agreement and weighted kappa`,
    columns: [
      { key: 'rubric', label: 'Rubric' },
      { key: 'changed', label: 'Ratings changed' },
      { key: 'withinOne', label: 'Within one point' },
      { key: 'kappa', label: 'Weighted kappa' },
    ],
    rows: rows.map((row) => ({
      key: row.rubricCode,
      rubric: row.rubricCode,
      changed: drillCell(changedText(row.changed), queryOf(row)),
      withinOne: drillCell(figureText(row.withinOne), drillQuery(row.withinOne, scope)),
      kappa: drillCell(figureText(row.kappa), drillQuery(row.kappa, scope)),
    })),
  };

  // The hatch is stated once, above the plot, in the chart grammar's one pattern (RPT-CHART-050); when every drawn bar
  // is a small sample the hatch would mark nothing, so the bars take a light tint and the caption says so (RPT-CHART-061).
  const drawn = rows.filter((row) => row.changed?.value !== null && row.changed?.value !== undefined);
  const allSmall = drawn.length > 0 && drawn.every((row) => row.changed?.smallSample);
  const note = allSmall
    ? 'Every bar rests on fewer than 5 rating pairs.'
    : smallSampleText({ small: rows.filter((row) => row.changed?.smallSample).length, total: rows.length, noun: 'bars', marked: 'Hatched bars', how: 'hatched', threshold: '5 rating pairs' });
  const renderChart = () => (
    <div ref={fitRef} className="relative flex flex-col gap-2">
      {probe}
      {note ? (
        <p data-slot="small-sample-note" className="text-caption text-muted">
          {note}
        </p>
      ) : null}
      <ChartArea height={rows.length * ROW_HEIGHT + 32}>
        <BarChart data={rows} layout="vertical" margin={{ top: 8, right: 112, bottom: 0, left: 0 }} barSize={18}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis type="number" domain={[0, ticks.at(-1)]} ticks={ticks} tickFormatter={(v) => `${v}%`} {...AXIS} />
          <YAxis type="category" dataKey="rubricCode" {...AXIS} tick={<PlainTick />} width={56} />
          <Tooltip content={<RatingsChangedTooltip />} cursor={CURSOR} isAnimationActive={false} />
          <defs>
            <pattern id={hatchId} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1={0} y1={0} x2={0} y2={6} stroke="var(--surface)" strokeWidth={2} />
            </pattern>
          </defs>
          <Bar dataKey="share" fill={FILL} isAnimationActive={false} shape={hatchedBar({ hatchId, fill: FILL, tint: allSmall, onDrill, queryOf, titleOf: (row) => `${row?.rubricCode}: ${changedText(row?.changed)}` })}>
            <LabelList dataKey="shareLabel" content={<BarValueLabel layout="vertical" />} />
          </Bar>
        </BarChart>
      </ChartArea>
    </div>
  );

  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={[{ key: 'changed', label: 'Ratings changed' }]}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No reworked review cycle was validated in this period"
      headingLevel={headingLevel}
    />
  );
}
