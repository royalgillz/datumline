// Recurrence tiers (reporting design, Charts: the chart table row "Recurrence
// tiers"): per tier, its name (with a "Critical override: n" marker when the
// tier holds an active case the Critical override raised) on its own line at
// the full chart width, then two horizontal bars, active cases now
// (--viz-cat-1) and cases resolved in the period (--viz-cat-2), each labelled
// at its end with its series and count; a zero bar draws no mark and keeps its
// label at the baseline. The bars share one integer axis ending at roundTicks
// of the largest count with a floor of 5. An active bar drills to its tier's
// active cases; a resolved bar drills to the period's resolved cases, whose
// rows carry their tier.
import { roundTicks } from '../../domain/metrics/axis.js';
import { ChartFrame } from '../../ui/charts/ChartFrame.jsx';
import { label, REQUIRED_ACTION_LABELS } from '../../ui/labels.js';
import { ChartError, DrillMark, drillCell, drillQuery, nameOf, useDrill } from '../overview/chartKit.jsx';

const ACTIVE_FILL = 'var(--viz-cat-1)';
const RESOLVED_FILL = 'var(--viz-cat-2)';
const AXIS_FLOOR = 5;
const BAR_HEIGHT = 14;
// The share of the row the bars may take, leaving room for the end label of the longest bar.
const TRACK = 80;

/** One bar: the mark (none at zero) and its series label and count past its end. */
function TierBar({ series, name, count, top, fill, query, onDrill, title }) {
  const width = (Math.min(count, top) / top) * TRACK;
  return (
    <div data-slot="tier-bar" data-series={series} className="relative h-[18px]">
      <svg width="100%" height={18} className="block overflow-visible" aria-hidden="true">
        {count > 0 ? (
          <DrillMark query={query} onDrill={onDrill} title={title}>
            <rect x="0" y={2} width={`${width}%`} height={BAR_HEIGHT} fill={fill} />
          </DrillMark>
        ) : null}
      </svg>
      <span className="absolute top-0 whitespace-nowrap text-caption tabular-nums text-text" style={{ left: `calc(${width}% + 4px)` }}>
        {`${name} ${count}`}
      </span>
    </div>
  );
}

/**
 * `chart` is the recurrence_tiers object of chartFor (or a MetricError entry).
 * @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-006, RPT-CHART-008, RPT-CHART-011, RPT-CHART-023, RPT-CHART-028, RPT-CHART-030
 * @spec RPT-CHART-051, RPT-CHART-053
 */
export function RecurrenceTiers({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const name = nameOf(chart, 'Recurrence tiers');
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const rows = (chart?.rows ?? []).map((row) => ({ ...row, tierLabel: label(REQUIRED_ACTION_LABELS, row.tierKey), activeCount: row.active?.value ?? 0, resolvedCount: row.resolved ?? 0 }));
  const activeQuery = (row) => (row?.activeCount > 0 ? drillQuery(row.active, scope) : null);
  const resolvedQuery = (row) => (row?.resolvedCount > 0 ? drillQuery(chart?.resolvedFigure, scope) : null);

  const table = {
    caption: `${name}: active cases now and cases resolved in the period, by tier`,
    columns: [
      { key: 'tier', label: 'Tier' },
      { key: 'active', label: 'Active now' },
      { key: 'resolved', label: 'Resolved in the period' },
      { key: 'override', label: 'Raised by the Critical override' },
    ],
    rows: rows.map((row) => ({
      tier: row.tierLabel,
      active: drillCell(String(row.activeCount), activeQuery(row)),
      resolved: drillCell(String(row.resolvedCount), resolvedQuery(row)),
      override: String(row.criticalOverride ?? 0),
    })),
  };

  const top = roundTicks(Math.max(AXIS_FLOOR, ...rows.map((row) => Math.max(row.activeCount, row.resolvedCount)))).at(-1);
  const ticks = roundTicks(top);
  const renderChart = () => (
    <div className="flex flex-col gap-3">
      {rows.map((row) => (
        <div key={row.tierKey} data-tier={row.tierKey} className="flex flex-col gap-1">
          <p data-slot="tier-name" className="text-small text-text">
            {row.tierLabel}
            {row.criticalOverride > 0 ? ' ' : null}
            {row.criticalOverride > 0 ? <span className="ml-1 text-caption font-medium">{`Critical override: ${row.criticalOverride}`}</span> : null}
          </p>
          <TierBar series="active" name="Active" count={row.activeCount} top={top} fill={ACTIVE_FILL} query={activeQuery(row)} onDrill={onDrill} title={`${row.tierLabel}, active now: ${row.activeCount}`} />
          <TierBar series="resolved" name="Resolved" count={row.resolvedCount} top={top} fill={RESOLVED_FILL} query={resolvedQuery(row)} onDrill={onDrill} title={`${row.tierLabel}, resolved in the period: ${row.resolvedCount}`} />
        </div>
      ))}
      {/* The shared integer axis under every tier, on the same track as the bars. */}
      <div className="relative border-t border-border-control pt-1 text-caption tabular-nums text-muted" style={{ width: `${TRACK}%` }} aria-hidden="true">
        {/* An in-flow placeholder gives the axis the height of one line of tick text at any text spacing (UI-DS-A11Y-006). */}
        <span className="invisible">0</span>
        {ticks.map((tick, i) => (
          <span key={tick} data-slot="tier-axis-tick" className="absolute top-0.5" style={{ left: `${(tick / top) * 100}%`, transform: i === 0 ? 'none' : 'translateX(-50%)' }}>
            {tick}
          </span>
        ))}
      </div>
    </div>
  );

  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={[
        { key: 'active', label: 'Active now' },
        { key: 'resolved', label: 'Resolved in the period' },
      ]}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No recurrence cases in this period"
      headingLevel={headingLevel}
    />
  );
}
