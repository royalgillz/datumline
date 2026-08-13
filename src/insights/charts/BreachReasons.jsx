// Breach reasons (reporting design, Charts: the chart table row "Breach
// reasons"): sla.breaches_by_category as horizontal bars in descending count
// order (the order chartFor gives), each bar labelled with its count at its
// end and drilling to the attempts of its category.
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from 'recharts';

import { BarValueLabel, ChartArea, ChartFrame } from '../../ui/charts/ChartFrame.jsx';
import { AXIS, ChartError, PlainTick, drillBar, drillCell, drillQuery, nameOf, useAxisFit, useDrill } from '../overview/chartKit.jsx';

const ROW_HEIGHT = 36;
const FILL = 'var(--viz-cat-1)';

/**
 * `chart` is the breach_reasons object of chartFor (or a MetricError entry).
 * @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-006, RPT-CHART-011, RPT-CHART-022, RPT-CHART-028, RPT-CHART-030, RPT-COMPLY-005, RPT-CHART-053, UI-DS-CHART-043
 */
export function BreachReasons({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const name = nameOf(chart, 'Breach reasons');
  const rows = (chart?.rows ?? []).map((row) => ({ ...row, count: row.figure?.value ?? 0 }));
  // The category axis is as wide as its widest name in the live font (UI-DS Label fitting).
  const fit = useAxisFit({ yLabels: rows.map((row) => row.label), yMin: 168, rightMin: 40 });
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const queryOf = (row) => drillQuery(row?.figure, scope);

  const table = {
    caption: `${name}: closed Noncompliant attempts by breach category`,
    columns: [
      { key: 'category', label: 'Breach category' },
      { key: 'count', label: 'Breaches' },
    ],
    rows: rows.map((row) => ({ category: row.label, count: drillCell(String(row.count), queryOf(row)) })),
  };

  const renderChart = () => (
    <div ref={fit.ref} className="relative">
    {fit.probe}
    <ChartArea height={rows.length * ROW_HEIGHT + 32}>
      <BarChart data={rows} layout="vertical" margin={{ top: 8, right: 40, bottom: 0, left: 0 }} barSize={18}>
        <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
        <XAxis type="number" allowDecimals={false} {...AXIS} />
        <YAxis type="category" dataKey="label" {...AXIS} tick={<PlainTick />} width={fit.yWidth} />
        <Bar dataKey="count" fill={FILL} isAnimationActive={false} shape={drillBar({ fill: FILL, onDrill, queryOf, titleOf: (row) => `${row?.label}: ${row?.count}` })}>
          <LabelList dataKey="count" content={<BarValueLabel layout="vertical" />} />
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
      series={[{ key: 'breaches', label: name }]}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No documented breaches in this period"
      headingLevel={headingLevel}
    />
  );
}
