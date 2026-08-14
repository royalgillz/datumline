// One report run on screen (reporting design, Report screens): the report
// page and the builder preview both render a ReportResult by its chart type,
// each figure as RPT formats it (its display, "Small sample", the "No data"
// reason), each column labelled with its catalog name and period basis, each
// figure linking to its report-cell drill target. The client computes no
// figure: it orders rows on screen only when the reader re-sorts a table.
// @spec RPT-CALC-002
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, XAxis, YAxis, usePlotArea, useXAxisScale, useYAxisScale } from 'recharts';

import { roundTicks } from '../domain/metrics/axis.js';

import { METRICS } from '../domain/metrics/catalog.js';
import { encodeDrillTarget } from '../domain/metrics/drillTarget.js';
import { periodBasisLabel } from '../domain/metrics/periods.js';
import { describeMetricValue } from '../domain/metrics/values.js';
import { Card } from '../ui/Card.jsx';
import { BarValueLabel, ChartArea, ChartFrame, END_LABEL_PAD, LineEndLabel } from '../ui/charts/ChartFrame.jsx';
import { MetricCard } from '../ui/charts/MetricCard.jsx';
import { formatMonth, formatPeriod, programLabel } from '../ui/format.js';
import { CLASSIFICATION_LABELS, label, PERIOD_PRESET_LABELS, REPORT_GROUP_BY_LABELS, STAGE_LABELS, STATUS_LABELS } from '../ui/labels.js';
import { Skeleton } from '../ui/Skeleton.jsx';
import { DataTable, TableCard } from '../work/DataTable.jsx';
import { ClassificationMixRows } from './charts/ClassificationMix.jsx';
import { MetricTile } from './overview/MetricTile.jsx';
import { AXIS, DrillMark, drillBar, drillCell, isLonePoint, LoneMarker, PartialCaption, partialMarks, PlainTick, shortDate, useAxisFit, useDrill } from './overview/chartKit.jsx';

// Tiles fill the row: auto-fit gives the columns of the tiles drawn the whole width (RPT-SCREEN-033).
const TILE_GRID = 'grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4';
const STACK = Object.freeze(['meets_standard', 'medium', 'high', 'critical']);
const NONE = Object.freeze([]);

const hasValue = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * The result's resolved period `{ preset, fromDate, toDate, timezone }`: the
 * standard `period`, else the one `filtersApplied.period` resolves.
 */
export function resultPeriod(result) {
  if (result?.period) return result.period;
  const applied = result?.filtersApplied?.period;
  if (!applied) return null;
  return {
    preset: applied.kind === 'fixed' ? 'custom' : applied.preset,
    fromDate: applied.resolvedFromDate ?? applied.fromDate ?? null,
    toDate: applied.resolvedToDate ?? applied.toDate ?? null,
    timezone: applied.timezone ?? null,
  };
}

/** "Last 30 days, Sep 9 to Oct 8, 2026 (Eastern Time)": the preset name beside its resolved dates and zone. */
// @spec RPT-PERIOD-017
export function periodWords(period) {
  if (!period) return '';
  const preset = period.preset && Object.hasOwn(PERIOD_PRESET_LABELS, period.preset) ? label(PERIOD_PRESET_LABELS, period.preset) : null;
  const words = formatPeriod(period);
  return preset ? `${preset}, ${words}` : words;
}

/** A report metric's name: its catalog label with its parameters in words. */
export function metricName(metric) {
  const base = METRICS[metric?.key]?.label ?? metric?.key ?? 'Metric';
  const params = metric?.params ?? {};
  const parts = [];
  if (params.classification && Object.hasOwn(CLASSIFICATION_LABELS, params.classification)) parts.push(label(CLASSIFICATION_LABELS, params.classification));
  if (params.stageType && Object.hasOwn(STAGE_LABELS, params.stageType)) parts.push(label(STAGE_LABELS, params.stageType));
  if (params.statistic) parts.push(params.statistic === 'mean' ? 'Mean' : 'Median');
  return parts.length > 0 ? `${base} (${parts.join(', ')})` : base;
}

/** The period basis label of column `index`, from its figures, else the catalog. */
function basisOf(result, metric, index) {
  const figure = result.totals?.[index] ?? result.rows?.[0]?.metrics?.[index];
  return periodBasisLabel(figure?.basis?.periodBasis ?? METRICS[metric.key]?.periodBasis);
}

/**
 * The drill target of one report cell (Drill-target encoding, Report cells):
 * the definition, the published version and the row's group key, or null
 * when the figure cannot be drilled (a preview, an error, no fingerprint).
 * @spec RPT-DRILL-024
 */
export function reportCellTarget(figure, run, groupKey) {
  if (!run?.definitionId || !run.storeEpoch || !figure || figure.error || !figure.drill || !figure.asOfIso) return null;
  const part = figure.drill.parts?.[0];
  const fp = part ? figure.drill.fingerprints?.[part] : null;
  if (!fp) return null;
  return {
    key: figure.key,
    params: figure.params ?? {},
    part,
    definitionId: run.definitionId,
    publishedVersion: run.publishedVersion ?? undefined,
    groupKey: groupKey ?? undefined,
    asOfIso: figure.asOfIso,
    storeEpoch: run.storeEpoch,
    fp,
  };
}

const drillHref = (figure, run, groupKey) => {
  const target = reportCellTarget(figure, run, groupKey);
  return target ? encodeDrillTarget(target) : null;
};

/** The reason of a figure with no data: "no records", "zero denominator". */
function noDataReason(figure) {
  return /No data \((.+)\)\.$/.exec(describeMetricValue(figure))?.[1] ?? null;
}

/**
 * One figure as RPT formats it: the display (a rate with its "x of y"), a
 * "Small sample" marker, "No data" with its reason, or the error message.
 * @spec RPT-VALUE-020, RPT-VIEW-009, SLA-RATE-003
 */
function FigureText({ figure, query }) {
  if (!figure) return <span className="text-muted">No data</span>;
  if (figure.error) return <span className="text-status-danger-fg">{figure.error.message}</span>;
  if (figure.value === null) {
    const reason = noDataReason(figure);
    return (
      <span className="text-muted">
        No data{reason ? <span> ({reason})</span> : null}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col tabular-nums">
      {drillCell(figure.display, query)}
      {figure.smallSample ? <span className="text-caption text-muted">Small sample</span> : null}
    </span>
  );
}

// @spec UI-DS-FMT-036
/** A row's group in words: label maps for statuses and classifications, the program's name, else the server's label. */
function groupName(groupBy, row, programs) {
  if (row.total) return 'Total';
  if (groupBy === 'status' && Object.hasOwn(STATUS_LABELS, row.groupKey)) return label(STATUS_LABELS, row.groupKey);
  if (groupBy === 'classification' && Object.hasOwn(CLASSIFICATION_LABELS, row.groupKey)) return label(CLASSIFICATION_LABELS, row.groupKey);
  if (groupBy === 'month' && formatMonth(row.groupKey)) return formatMonth(row.groupKey);
  if (groupBy === 'program' && row.groupKey) {
    const named = programLabel(row.groupKey, programs);
    return named === row.groupKey ? (row.groupLabel ?? named) : named;
  }
  return row.groupLabel ?? row.groupKey ?? '';
}

/** The comparator of an on-screen sort: `group` by name, `m{i}` by the figure's value, no data last. */
function rowComparator(sort, groupBy, programs) {
  const descending = sort.startsWith('-');
  const key = sort.replace(/^-/, '');
  const sign = descending ? -1 : 1;
  if (key === 'group') return (a, b) => sign * groupName(groupBy, a, programs).localeCompare(groupName(groupBy, b, programs));
  const index = Number(key.slice(1));
  return (a, b) => {
    const x = a.metrics?.[index]?.value;
    const y = b.metrics?.[index]?.value;
    if (!hasValue(x) || !hasValue(y)) return (hasValue(x) ? 0 : 1) - (hasValue(y) ? 0 : 1);
    return sign * (x - y);
  };
}

/**
 * `table`: one row per group in the result's fixed order, a totals row, each
 * metric column headed by its name and period basis. A re-sort on screen
 * sets aria-sort and never changes the export's order.
 * @spec RPT-PERIOD-002, RPT-BUILD-013, RPT-ROWS-008, RPT-ROWS-009, UI-DS-A11Y-003
 */
function ReportTable({ result, metrics, run, programs, label: tableLabel }) {
  const [sort, setSort] = useState(null);
  const groupBy = result.groupBy;
  const groups = (result.rows ?? NONE).map((row, i) => ({ ...row, rowKey: `row-${i}` }));
  const ordered = sort ? [...groups].sort(rowComparator(sort, groupBy, programs)) : groups;
  const rows = groupBy === 'none' ? ordered : [...ordered, { rowKey: 'total', total: true, groupKey: null, metrics: result.totals ?? NONE }];
  const columns = [
    {
      key: 'group',
      header: groupBy === 'none' ? 'Group' : label(REPORT_GROUP_BY_LABELS, groupBy),
      sortKey: 'group',
      cell: (row) => <span className={row.total ? 'font-medium' : undefined}>{groupName(groupBy, row, programs)}</span>,
    },
    ...metrics.map((metric, i) => ({
      key: `m${i}`,
      sortKey: `m${i}`,
      header: (
        <span className="inline-flex flex-col items-start">
          <span>{metricName(metric)}</span>
          <span className="normal-case">{basisOf(result, metric, i)}</span>
        </span>
      ),
      cell: (row) => <FigureText figure={row.metrics?.[i]} query={drillHref(row.metrics?.[i], run, row.total ? null : row.groupKey)} />,
    })),
  ];
  return (
    <DataTable
      label={tableLabel}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.rowKey}
      sort={sort}
      onSortChange={(next) => setSort(next)}
      renderCard={(row) => (
        <TableCard
          primary={groupName(groupBy, row, programs)}
          meta={[
            // One metric per line, each with its period basis as the desktop header shows it.
            <span key="metrics" className="flex flex-col gap-1">
              {metrics.map((metric, i) => (
                <span key={i} data-metric-line="">
                  {`${metricName(metric)} ${basisOf(result, metric, i)}`.trim()}: <FigureText figure={row.metrics?.[i]} query={drillHref(row.metrics?.[i], run, row.total ? null : row.groupKey)} />
                </span>
              ))}
            </span>,
          ]}
        />
      )}
    />
  );
}

/**
 * `metric_cards`: the run's summary sentence, then one Insights tile per total, filling the row: the
 * Overview tile's lines (No-data reason, "Small sample", period basis, the comparison line of the
 * total's own `comparison`), linked to the total's report-cell drill.
 * @spec RPT-SCREEN-011, RPT-SCREEN-033, RPT-REVIEW-004
 */
function ReportCards({ result, metrics, run }) {
  return (
    <div className="flex flex-col gap-4">
      {result.summary ? (
        <p data-slot="report-summary" className="text-body">
          {result.summary}
        </p>
      ) : null}
      <div className={TILE_GRID}>
        {metrics.map((metric, i) => (
          <MetricTile
            key={`${metric.key}-${i}`}
            figure={result.totals?.[i] ?? { key: metric.key, display: 'No data' }}
            name={metricName(metric)}
            period={resultPeriod(result)}
            drillTarget={reportCellTarget(result.totals?.[i], run, null)}
          />
        ))}
      </div>
    </div>
  );
}

/** The class counts of one row: its classification mix split, else one figure per classification parameter. */
function classCounts(row, metrics, queryOf) {
  const mix = metrics.map((metric, i) => ({ metric, figure: row.metrics?.[i] })).filter(({ metric }) => metric.key === 'quality.classification_mix');
  const split = mix.find(({ figure }) => figure?.split)?.figure.split;
  if (split) return STACK.map((key) => ({ key, value: hasValue(split[key]) ? split[key] : 0, display: String(split[key] ?? 0) }));
  return mix
    .filter(({ metric, figure }) => metric.params?.classification && hasValue(figure?.value))
    .map(({ metric, figure }) => ({ key: metric.params.classification, value: figure.value, display: figure.display, query: queryOf(figure) }));
}

/**
 * `classification_bar`: the ClassificationMix rows, one per group. A row of a
 * classification mix split links its name to that figure's drill; a row of
 * one figure per classification links each class count to its own.
 * @spec RPT-DRILL-024
 */
function ClassificationRows({ result, metrics, run, programs }) {
  const rows = (result.rows ?? NONE).map((row, i) => {
    const groupKey = row.total ? null : row.groupKey;
    const queryOf = (figure) => drillHref(figure, run, groupKey);
    const splitFigure = metrics.map((metric, m) => (metric.key === 'quality.classification_mix' ? row.metrics?.[m] : null)).find((figure) => figure?.split);
    return { key: `${row.groupKey ?? 'all'}-${i}`, name: groupName(result.groupBy, row, programs), query: splitFigure ? queryOf(splitFigure) : null, counts: classCounts(row, metrics, queryOf) };
  });
  return (
    <div className="rounded-lg border border-border bg-surface p-5">
      <ClassificationMixRows rows={rows} />
    </div>
  );
}

/** The chart data of metric `index`: one point per group, with its figure. */
function seriesOf(result, index, programs) {
  return (result.rows ?? NONE).map((row, i) => {
    const figure = row.metrics?.[index];
    const label = groupName(result.groupBy, row, programs);
    // A week reads as a short date on the time axis ("Jun 29"); the full group name stays in the data table.
    const axis = result.groupBy === 'week' && row.groupKey && !row.total ? shortDate(row.groupKey) : label;
    return { key: `${row.groupKey ?? 'all'}-${i}`, groupKey: row.groupKey, label, axis, value: hasValue(figure?.value) ? figure.value : null, display: figure ? (figure.error ? figure.error.message : figure.display) : 'No data', figure, basis: figure?.basis };
  });
}

/** The data table a chart keeps: each group with its figure, linked to its drill; a partial bucket's group names its days. */
function chartTable(name, data, run, marks) {
  return {
    caption: name,
    columns: [
      { key: 'group', label: 'Group' },
      { key: 'figure', label: name },
    ],
    rows: data.map((point) => ({ key: point.key, group: marks ? marks.cell(point.groupKey, point.label) : point.label, figure: <FigureText figure={point.figure} query={drillHref(point.figure, run, point.groupKey)} /> })),
  };
}

/** Each line's label beside its last point, joined to it by a leader when the point is left of the margin. */
function EndLabel({ data, name }) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  const plot = usePlotArea();
  const lastIndex = data.findLastIndex((point) => hasValue(point.value));
  const last = data[lastIndex];
  if (!y || !plot || !last) return null;
  // The x of the last point: from the axis scale, else from the line's even point spacing across the plot.
  const byValue = x ? x(last.axis) : undefined;
  const lastX = Number.isFinite(byValue) ? byValue : plot.x + (data.length > 1 ? (lastIndex * plot.width) / (data.length - 1) : plot.width / 2);
  return <LineEndLabel series={[{ key: 'value', label: name, ys: [y(last.value)], lastX: Number.isFinite(lastX) ? lastX : undefined }]} x={plot.x + plot.width} bottom={plot.y + plot.height} />;
}

/** A unit's tick text: "%" after a rate or a score (one score format, reporting Decisions). */
const unitTick = (metric) => (METRICS[metric?.key]?.unit === 'rate' || METRICS[metric?.key]?.unit === 'score' ? (v) => `${v}%` : (v) => String(v));

/**
 * The visible value axis of a report bar chart: 0, 25, 50, 75 and 100 for a rate, else
 * `roundTicks` of the largest value.
 * @spec RPT-SCREEN-027
 */
function barTicks(metric, data) {
  if (METRICS[metric?.key]?.unit === 'rate') return [0, 25, 50, 75, 100];
  return roundTicks(Math.max(0, ...data.map((point) => point.value ?? 0)));
}

/**
 * The value axis domain of a report chart: a rate is drawn on a fixed 0 to 100% axis, so
 * bars and lines of rates compare across charts; every other unit starts at zero and fits its data.
 * @spec RPT-SCREEN-025
 */
export function valueDomain(metric) {
  return METRICS[metric?.key]?.unit === 'rate' ? [0, 100] : [0, 'auto'];
}

/** The plot height of a report bar chart of `rows` bars, and of a report line chart. */
const barChartHeight = (rows) => Math.max(120, rows * 36 + 24);
const LINE_CHART_HEIGHT = 240;

/** A report line point drawn as a drillable mark: a click opens its report cell's drill; a lone point is the larger ringed marker. */
function linePoint(run, onDrill, values) {
  return function ReportLinePoint({ cx, cy, payload, index }) {
    if (!hasValue(cx) || !hasValue(cy) || !hasValue(payload?.value)) return <g key={`gap-${index}`} />;
    return (
      <DrillMark key={payload.key} query={drillHref(payload.figure, run, payload.groupKey)} onDrill={onDrill} title={`${payload.label}: ${payload.display}`}>
        {isLonePoint(values, index) ? <LoneMarker cx={cx} cy={cy} fill="var(--viz-cat-1)" /> : <circle cx={cx} cy={cy} r={3} fill="var(--viz-cat-1)" />}
      </DrillMark>
    );
  };
}

/**
 * A report line chart: its value axis, end-label margin and week labels sized from the live widths of
 * their labels (UI-DS Label fitting), the latest week always labelled.
 * @spec UI-DS-CHART-043, UI-DS-CHART-044, UI-DS-CHART-046
 */
function ReportLine({ shown, name, metric, run, onDrill, caption }) {
  const values = shown.map((point) => point.value);
  const top = METRICS[metric?.key]?.unit === 'rate' ? 100 : roundTicks(Math.max(0, ...values.filter(hasValue))).at(-1);
  const fit = useAxisFit({ keys: shown.map((point) => point.axis), yLabels: [unitTick(metric)(top)], yMin: 48, rightLabels: [name], rightMin: 160, rightPad: END_LABEL_PAD });
  return (
    <div ref={fit.ref} className="relative flex flex-col gap-2">
      {fit.probe}
      <ChartArea height={LINE_CHART_HEIGHT}>
        <LineChart data={shown} margin={{ top: 8, right: fit.right, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis dataKey="axis" {...AXIS} tick={<PlainTick />} {...(fit.ticks ? { ticks: fit.ticks, interval: 0 } : { interval: 'preserveStartEnd' })} />
          <YAxis {...AXIS} width={fit.yWidth} domain={valueDomain(metric)} tickFormatter={unitTick(metric)} />
          <Line dataKey="value" stroke="var(--viz-cat-1)" strokeWidth={2} dot={linePoint(run, onDrill, values)} activeDot={false} connectNulls={false} isAnimationActive={false} />
          <EndLabel data={shown} name={name} />
        </LineChart>
      </ChartArea>
      <PartialCaption text={caption} />
    </div>
  );
}

/**
 * `bar`: horizontal bars with their values written by BarValueLabel;
 * `line`: a ChartFrame line with its LineEndLabel. One chart per metric,
 * each keeping its data table. Each bar and point drills to its report cell,
 * as its data-table cell does.
 * Each chart takes its title and subtitle from the run's `charts[i]` (the metric name when the
 * headline is null); a week or month chart marks its partial buckets.
 * @spec RPT-SCREEN-011, UI-DS-CHART-015, RPT-DRILL-024, RPT-SCREEN-026, RPT-CHART-048, RPT-CHART-049
 */
function ReportCharts({ result, metrics, run, programs, chartType, subtitle }) {
  const onDrill = useDrill();
  const timeGrouping = result.groupBy === 'week' || result.groupBy === 'month';
  return (
    <div className="flex flex-col gap-4">
      {metrics.map((metric, i) => {
        const name = metricName(metric);
        const data = seriesOf(result, i, programs);
        const basis = basisOf(result, metric, i);
        const text = result.charts?.[i] ?? null;
        const marks = timeGrouping ? partialMarks(data.map((point) => ({ key: point.groupKey, basis: point.basis })), result.groupBy) : null;
        const shown = marks ? data.map((point) => ({ ...point, axis: marks.tick(point.groupKey, point.axis) })) : data;
        const renderChart =
          chartType === 'bar'
            ? () => (
                <div className="flex flex-col gap-2">
                <ChartArea height={barChartHeight(data.length) + 24}>
                  <BarChart data={marks ? shown.map((point) => ({ ...point, label: marks.tick(point.groupKey, point.label) })) : shown} layout="vertical" margin={{ top: 0, right: 160, bottom: 0, left: 0 }}>
                    <XAxis type="number" domain={[0, barTicks(metric, data).at(-1)]} ticks={barTicks(metric, data)} tickFormatter={unitTick(metric)} {...AXIS} />
                    <YAxis type="category" dataKey="label" width={160} {...AXIS} tick={<PlainTick textAnchor="end" />} />
                    <Bar dataKey="value" fill="var(--viz-cat-1)" isAnimationActive={false} shape={drillBar({ queryOf: (point) => drillHref(point.figure, run, point.groupKey), titleOf: (point) => `${point.label}: ${point.display}`, onDrill, fill: 'var(--viz-cat-1)' })}>
                      <LabelList dataKey="display" content={(props) => <BarValueLabel {...props} layout="vertical" />} />
                    </Bar>
                  </BarChart>
                </ChartArea>
                <PartialCaption text={marks?.caption} />
                </div>
              )
            : () => <ReportLine shown={shown} name={name} metric={metric} run={run} onDrill={onDrill} caption={marks?.caption} />;
        return (
          <div key={`${metric.key}-${i}`} data-metric-key={metric.key}>
            <ChartFrame
              name={name}
              headline={text?.headline ?? null}
              subtitle={text?.subtitle ?? [basis, subtitle].filter(Boolean).join(', ')}
              series={[{ key: 'value', label: name }]}
              renderChart={renderChart}
              table={chartTable(name, data, run, marks)}
            />
          </div>
        );
      })}
    </div>
  );
}

/**
 * A report run rendered by `chartType`. `metrics` are the run's content
 * metrics (else read from its totals); `run` names the definition, version
 * and store epoch of its drill links (a preview has none).
 * @spec RPT-SCREEN-011, RPT-VALUE-020, RPT-REVIEW-014
 */
export function ReportFigures({ result, metrics: given, chartType, run, programs, label: viewLabel }) {
  const metrics = given ?? (result.totals ?? NONE).map((figure) => ({ key: figure?.key, params: figure?.params ?? {} }));
  if (chartType === 'metric_cards') return <ReportCards result={result} metrics={metrics} run={run} />;
  if (chartType === 'classification_bar') return <ClassificationRows result={result} metrics={metrics} run={run} programs={programs} />;
  if (chartType === 'bar' || chartType === 'line')
    return <ReportCharts result={result} metrics={metrics} run={run} programs={programs} chartType={chartType} subtitle={formatPeriod(resultPeriod(result))} />;
  return <ReportTable result={result} metrics={metrics} run={run} programs={programs} label={viewLabel} />;
}

/**
 * First load: skeletons at the final dimensions of the chart type, one per
 * metric card or chart, and no figure.
 * @spec RPT-VIEW-001
 */
export function ReportSkeleton({ content }) {
  const count = Math.max(1, content?.metrics?.length ?? 1);
  if (content?.chartType === 'metric_cards') {
    return (
      <div className={TILE_GRID} aria-busy="true">
        {Array.from({ length: count }, (_, i) => (
          <MetricCard key={i} name={metricName(content.metrics[i])} metric={undefined} />
        ))}
      </div>
    );
  }
  if (content?.chartType === 'bar' || content?.chartType === 'line') {
    // Each chart's frame at its drawn size: the card, the metric name, the subtitle line, the plot and the
    // data table control. A bar chart's row count is known only after the run, so its plot is one bar high.
    const plotHeight = content.chartType === 'line' ? LINE_CHART_HEIGHT : barChartHeight(1) + 24;
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        {Array.from({ length: count }, (_, i) => (
          <Card key={i} className="p-5" data-slot="chart-skeleton">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <p className="text-h2">{metricName(content.metrics?.[i])}</p>
                <Skeleton className="h-5 w-64 rounded" />
              </div>
              <Skeleton className="w-full rounded-lg" style={{ height: plotHeight }} />
              <Skeleton className="h-8 w-36 rounded-md" />
            </div>
          </Card>
        ))}
      </div>
    );
  }
  return (
    <div aria-busy="true">
      <Skeleton className="h-64 w-full rounded-lg" />
    </div>
  );
}
