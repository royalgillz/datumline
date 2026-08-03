// SLA by stage (reporting design, Charts: the chart table row "SLA by stage";
// SLA Compliance Reporting): one horizontal stacked bar per stage, in stage
// order, of closed Compliant, closed Noncompliant and open Noncompliant
// attempts. Each segment writes its count, open Noncompliant is hatched, and
// the two lines above each bar state both compliance rates and the Pending
// count, then name each drawn segment with its count in stack order.
// A segment drills to the attempts of its rate part.
import { useId } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from 'recharts';

import { ChartArea, ChartFrame, labelPieces, useTextWidths, useWidth, wrapLabel } from '../../ui/charts/ChartFrame.jsx';
import { label, STAGE_LABELS } from '../../ui/labels.js';
import { AXIS, ChartError, PlainTick, drillBar, drillCell, drillQuery, figureText, nameOf, useDrill } from '../overview/chartKit.jsx';

const SEGMENTS = Object.freeze([
  Object.freeze({ key: 'closedCompliant', name: 'Closed Compliant', fill: 'var(--viz-cat-1)', figure: 'finalized', part: 'numerator' }),
  Object.freeze({ key: 'closedNoncompliant', name: 'Closed Noncompliant', fill: 'var(--status-danger-fg)', figure: 'finalized', part: 'denominator' }),
  Object.freeze({ key: 'openNoncompliant', name: 'Open Noncompliant', fill: 'var(--status-warning-fg)', figure: 'includingOpen', part: 'denominator', hatched: true }),
]);
const ROW_HEIGHT = 76;

/**
 * The two lines above a stage's bar, from the chart's left edge: both rates
 * and the Pending count, then each drawn segment named with its count in
 * stack order, so no segment is told apart by colour alone.
 */
// @spec RPT-CHART-008, RPT-CHART-021, RPT-CHART-028, UI-DS-CHART-005, RPT-VIEW-009, SLA-RATE-003, SLA-RATE-004, RPT-SLA-014
// An 8 px --surface halo closes the glyph and word gaps, so the axis line never shows through the text.
// @spec RPT-CHART-033
function RatesLabel({ y = 0, index, rows, linesOf }) {
  const row = rows[index];
  if (!row) return null;
  // Wrapped lines stack upwards from just above the bar (RPT-CHART-068).
  const lines = linesOf(row);
  return (
    <g data-slot="stage-labels">
      {lines.map((line, i) => (
        <text key={i} x={4} y={y - 6 - 16 * (lines.length - 1 - i)} fontSize={12} fill="var(--text)" stroke="var(--surface)" strokeWidth={8} paintOrder="stroke" className="tabular-nums">
          {line}
        </text>
      ))}
    </g>
  );
}

/** A stage's two label texts: both rates and the Pending count, then each drawn segment with its count ('' when none is drawn). */
const ratesText = (row) => `Finalized ${figureText(row.finalized)} · with open ${figureText(row.includingOpen)} · Pending ${row.pending ?? 0}`;
const segmentsText = (row) =>
  SEGMENTS.filter((segment) => row[segment.key] > 0)
    .map((segment) => `${segment.name} ${row[segment.key]}`)
    .join(' · ');

/**
 * A segment's count inside the segment when it fits, in --surface ink, a
 * declared text pair on every segment fill; on the hatched segment the count
 * sits on a halo in the segment's solid colour, so no stripe cuts it.
 */
// @spec RPT-CHART-033, UI-DS-TOKEN-054
function CountLabel({ x = 0, y = 0, width = 0, height = 0, value, segment }) {
  if (!value || width < 20) return null;
  const halo = segment.hatched ? { stroke: segment.fill, strokeWidth: 4, paintOrder: 'stroke' } : {};
  return (
    <text x={x + width / 2} y={y + height / 2} textAnchor="middle" dominantBaseline="central" fontSize={12} fill="var(--surface)" className="tabular-nums" data-slot="segment-count" data-segment={segment.key} {...halo}>
      {value}
    </text>
  );
}

/**
 * `chart` is the sla_by_stage object of chartFor (or a MetricError entry).
 * @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-006, RPT-CHART-007, RPT-CHART-008, RPT-CHART-011, RPT-CHART-021, RPT-CHART-028, RPT-CHART-030, RPT-COMPLY-005, RPT-CHART-068
 */
export function SlaByStage({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const hatchId = `hatch-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`;
  const name = nameOf(chart, 'SLA by stage');
  const rows = (chart?.rows ?? []).map((row) => ({ ...row, stageLabel: label(STAGE_LABELS, row.stageType) }));
  // Label lines wrap to the chart's width in the live font, the rows grow to hold them and the stage axis fits its widest name (RPT-CHART-068).
  const [ref, width] = useWidth();
  const texts = rows.flatMap((row) => [ratesText(row), segmentsText(row)]).filter(Boolean);
  const { probe, widthOf } = useTextWidths([...rows.map((row) => row.stageLabel), ...texts.flatMap(labelPieces)]);
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const linesOf = (row) => [ratesText(row), segmentsText(row)].filter(Boolean).flatMap((text) => wrapLabel(text, width - 8, widthOf));
  const lineCount = Math.max(2, ...rows.map((row) => linesOf(row).length));
  const rowHeight = Math.max(ROW_HEIGHT, lineCount * 16 + 44);
  const top = Math.max(16, Math.ceil(lineCount * 16 + 10 - (rowHeight - 18) / 2));
  const stageAxis = Math.max(152, Math.ceil(Math.max(0, ...rows.map((row) => widthOf(row.stageLabel)))) + 10);
  const scope = chart?.drillScope ?? {};
  const queryOf = (segment) => (row) => (row?.[segment.key] > 0 ? drillQuery(row?.[segment.figure], scope, { part: segment.part }) : null);

  const table = {
    caption: `${name}: attempts per stage by outcome`,
    columns: [
      { key: 'stage', label: 'Stage' },
      ...SEGMENTS.map((segment) => ({ key: segment.key, label: segment.name })),
      { key: 'pending', label: 'Pending' },
      { key: 'finalizedRate', label: 'Finalized compliance' },
      { key: 'openRate', label: 'Compliance including open' },
    ],
    rows: rows.map((row) => ({
      stage: row.stageLabel,
      ...Object.fromEntries(SEGMENTS.map((segment) => [segment.key, drillCell(String(row[segment.key] ?? 0), queryOf(segment)(row))])),
      pending: String(row.pending ?? 0),
      finalizedRate: drillCell(figureText(row.finalized), drillQuery(row.finalized, scope)),
      openRate: drillCell(figureText(row.includingOpen), drillQuery(row.includingOpen, scope)),
    })),
  };

  const renderChart = () => (
    <div ref={ref} className="relative">
    {probe}
    <ChartArea height={rows.length * rowHeight + 16 + top}>
      <BarChart data={rows} layout="vertical" margin={{ top, right: 16, bottom: 0, left: 0 }} barSize={18}>
        <defs>
          <pattern id={hatchId} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width={6} height={6} fill="var(--status-warning-fg)" />
            <line x1={0} y1={0} x2={0} y2={6} stroke="var(--surface)" strokeWidth={2} />
          </pattern>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
        <XAxis type="number" allowDecimals={false} {...AXIS} />
        <YAxis type="category" dataKey="stageLabel" {...AXIS} tick={<PlainTick />} width={stageAxis} />
        {SEGMENTS.map((segment, i) => {
          const fill = segment.hatched ? `url(#${hatchId})` : segment.fill;
          return (
            <Bar
              key={segment.key}
              dataKey={segment.key}
              stackId="stage"
              fill={fill}
              isAnimationActive={false}
              shape={drillBar({ fill, onDrill, queryOf: queryOf(segment), titleOf: (row) => `${row?.stageLabel}, ${segment.name}: ${row?.[segment.key] ?? 0}` })}
            >
              <LabelList dataKey={segment.key} content={<CountLabel segment={segment} />} />
              {i === 0 ? <LabelList dataKey={segment.key} zIndex={2000} content={<RatesLabel rows={rows} linesOf={linesOf} />} /> : null}
            </Bar>
          );
        })}
      </BarChart>
    </ChartArea>
    </div>
  );

  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={[{ key: 'stages', label: name }]}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No SLA attempts in this period"
      headingLevel={headingLevel}
    />
  );
}
