// Why work is returned (reporting design, Why work is returned; Charts: the
// chart table row "Why work is returned"): review.return_reasons as a Pareto,
// one bar per cited code in the order chartFor gives (descending count, ties
// by code), each labelled with its count and drilling to its code's figure,
// and a cumulative share line whose values are read in the tooltip and the
// data table. The data table adds the rubric_ambiguous split by cited target.
import { Bar, CartesianGrid, ComposedChart, LabelList, Line, Tooltip, XAxis, YAxis } from 'recharts';

import { roundTicks } from '../../domain/metrics/axis.js';
import { BarValueLabel, ChartArea, ChartFrame } from '../../ui/charts/ChartFrame.jsx';
import { AXIS, ChartError, CURSOR, WrappedTick, drillBar, drillCell, drillQuery, figureText, nameOf, useAxisFit, useDrill } from '../overview/chartKit.jsx';

const FILL = 'var(--viz-cat-1)';
const LINE = 'var(--viz-cat-2)';
const SHARE_TICKS = Object.freeze([0, 25, 50, 75, 100]);

/** A share from 0 to 1 as a rate: one decimal, a trailing ".0" dropped ("42.9%", "100%"). */
function shareText(share) {
  return `${Math.round(share * 1000) / 10}%`;
}

/** Recharts tooltip content: the reason, its count and the cumulative share. */
// @spec RPT-REVIEW-021
export function WhyWorkIsReturnedTooltip({ active, label, payload }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload ?? {};
  return (
    <div className="rounded-md border border-border-control bg-surface px-3 py-2 text-small">
      <p className="font-medium">{row.label ?? label}</p>
      <p className="tabular-nums">{`Returns citing it: ${figureText(row.figure)}`}</p>
      {typeof row.cumulativeShare === 'number' ? <p className="tabular-nums">{`Cumulative share: ${shareText(row.cumulativeShare)}`}</p> : null}
    </div>
  );
}

/**
 * `chart` is the return_reasons object of chartFor (or a MetricError entry).
 * @spec RPT-REVIEW-021, RPT-REVIEW-022, RPT-CHART-011, UI-DS-VIZ-009, DATA-BUILD-023, UI-DS-CHART-044
 */
export function WhyWorkIsReturned({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const name = nameOf(chart, 'Why work is returned');
  const rows = (chart?.rows ?? []).map((row) => ({ ...row, count: row.figure?.value ?? 0, sharePercent: (row.cumulativeShare ?? 0) * 100 }));
  // A reason whose widest word does not fit its band shows every k-th label from the most common one (UI-DS Label fitting).
  const fit = useAxisFit({ keys: rows.map((row) => row.label), yMin: 32 + 44, rightMin: 8, from: 'start', words: true, edgeTick: false });
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const queryOf = (row) => drillQuery(row?.figure, scope);
  const ambiguous = rows.find((row) => row.reasonCode === 'rubric_ambiguous');
  const split = ambiguous ? (chart?.targetSplit ?? []) : [];

  // The split rows follow the reason they split, so the one table reads top to bottom.
  const table = {
    caption: `${name}: returns citing each reason, with the cumulative share of citations`,
    columns: [
      { key: 'reason', label: 'Return reason' },
      { key: 'count', label: 'Returns citing it' },
      { key: 'share', label: 'Cumulative share' },
    ],
    rows: rows.flatMap((row) => [
      { key: row.reasonCode, reason: row.label, count: drillCell(figureText(row.figure), queryOf(row)), share: shareText(row.cumulativeShare) },
      ...(row === ambiguous
        ? split.map((target) => ({
            key: `${row.reasonCode}-${target.groupKey}`,
            reason: `${row.label}, cited for ${target.groupLabel}`,
            count: drillCell(figureText(target.figure), drillQuery(target.figure, scope, { group: target.groupKey })),
            share: '',
          }))
        : []),
    ]),
  };

  // Counts take whole ticks only: a top of 2 reads 0, 1, 2, not 0, 0.5, ... 2.
  const countTicks = roundTicks(Math.max(1, ...rows.map((row) => row.count))).filter(Number.isInteger);

  const renderChart = () => (
    <div ref={fit.ref} className="relative">
    {fit.probe}
    <ChartArea height={280}>
      <ComposedChart data={rows} margin={{ top: 20, right: 8, bottom: 0, left: 0 }} barCategoryGap="20%">
        <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
        <XAxis dataKey="label" {...AXIS} tick={<WrappedTick />} height={48} {...(fit.ticks ? { ticks: fit.ticks } : {})} />
        <YAxis yAxisId="count" domain={[0, countTicks.at(-1)]} ticks={countTicks} allowDecimals={false} {...AXIS} width={32} />
        <YAxis yAxisId="share" orientation="right" domain={[0, 100]} ticks={[...SHARE_TICKS]} tickFormatter={(v) => `${v}%`} {...AXIS} width={44} />
        <Tooltip content={<WhyWorkIsReturnedTooltip />} cursor={CURSOR} isAnimationActive={false} />
        <Bar yAxisId="count" dataKey="count" fill={FILL} isAnimationActive={false} shape={drillBar({ fill: FILL, onDrill, queryOf, titleOf: (row) => `${row?.label}: ${row?.count}` })}>
          <LabelList dataKey="count" content={<BarValueLabel />} />
        </Bar>
        <Line yAxisId="share" dataKey="sharePercent" type="linear" stroke={LINE} strokeWidth={2} dot={{ r: 3, fill: LINE, stroke: LINE }} activeDot={false} isAnimationActive={false} />
      </ComposedChart>
    </ChartArea>
    </div>
  );

  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={[
        { key: 'count', label: 'Returns citing the reason' },
        { key: 'share', label: 'Cumulative share' },
      ]}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No return cited a reason in this period"
      headingLevel={headingLevel}
    />
  );
}
