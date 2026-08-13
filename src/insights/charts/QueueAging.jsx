// Queue aging (reporting design, Charts: the chart table row "Queue aging"):
// sla.queue_aging as a histogram over its buckets in order, from Overdue to
// the most business hours left, each bar labelled with its count and, when
// it holds attempts, drilling to the attempts of its bucket. The axis takes
// the short bucket names under one "Business hours left" caption; the data
// table keeps the long names.
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from 'recharts';

import { BarValueLabel, ChartArea, ChartFrame } from '../../ui/charts/ChartFrame.jsx';
import { label, QUEUE_AGING_AXIS_LABELS, QUEUE_AGING_BUCKET_LABELS } from '../../ui/labels.js';
import { AXIS, ChartError, PlainTick, drillBar, drillCell, drillQuery, nameOf, useAxisFit, useDrill } from '../overview/chartKit.jsx';

const FILL = 'var(--viz-cat-1)';
const OVERDUE_FILL = 'var(--status-danger-fg)';

/**
 * `chart` is the queue_aging object of chartFor (or a MetricError entry).
 * @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-006, RPT-CHART-008, RPT-CHART-011, RPT-CHART-025, RPT-CHART-034, RPT-CHART-028, RPT-CHART-030, RPT-CHART-053, UI-DS-CHART-044
 */
export function QueueAging({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const name = nameOf(chart, 'Queue aging');
  const rows = (chart?.rows ?? []).map((row) => ({ ...row, bucketName: label(QUEUE_AGING_BUCKET_LABELS, row.bucket), axisName: label(QUEUE_AGING_AXIS_LABELS, row.bucket) }));
  // Bucket names that do not fit their bands show every k-th one from Overdue (UI-DS Label fitting); every bar keeps its count.
  const fit = useAxisFit({ keys: rows.map((row) => row.axisName), yMin: 32, rightMin: 16 });
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const queryOf = (row) => (row?.count > 0 ? drillQuery(chart?.figure, scope, { group: row.bucket }) : null);

  const table = {
    caption: `${name}: open SLA attempts by business hours left`,
    columns: [
      { key: 'bucket', label: 'Business hours left' },
      { key: 'count', label: 'Open attempts' },
    ],
    rows: rows.map((row) => ({ bucket: row.bucketName, count: drillCell(String(row.count), queryOf(row)) })),
  };

  const renderChart = () => (
    <div ref={fit.ref} className="relative">
    {fit.probe}
    <ChartArea height={240}>
      {/* 4 px under the axis caption keeps its descenders inside the chart. */}
      <BarChart data={rows} margin={{ top: 20, right: fit.right, bottom: 4, left: 0 }} barCategoryGap={4}>
        <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
        <XAxis
          dataKey="axisName"
          {...AXIS}
          tick={<PlainTick />}
          {...(fit.ticks ? { ticks: fit.ticks } : {})}
          height={40}
          label={{ value: 'Business hours left', position: 'insideBottom', offset: 0, fontSize: 12, fill: 'var(--text-muted)' }}
        />
        <YAxis allowDecimals={false} {...AXIS} width={32} />
        <Bar
          dataKey="count"
          fill={FILL}
          isAnimationActive={false}
          shape={(props) => drillBar({ fill: props.payload?.bucket === 'overdue' ? OVERDUE_FILL : FILL, onDrill, queryOf, titleOf: (row) => `${row?.bucketName}: ${row?.count}` })(props)}
        >
          <LabelList dataKey="count" content={<BarValueLabel />} />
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
      series={[{ key: 'count', label: 'Open attempts' }]}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No open SLA attempts"
      headingLevel={headingLevel}
    />
  );
}
