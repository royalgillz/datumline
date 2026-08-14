// Operations team load (reporting design, Charts: the chart table row
// "Operations team load"): one horizontal open coaching bar per Operational
// Personnel user, in name order (the order chartFor gives), at most 20 px
// thick, with the overdue count drawn over it from its baseline in
// --status-danger-fg (overdue work is part of the open work, never a second
// bar beside it). Both counts are labelled past the bar end, or under the bar
// when there is no room past it; each bar drills
// to its evaluations; the bars share one integer axis (roundTicks of the
// largest open count, floor 5).
import { roundTicks } from '../../domain/metrics/axis.js';
import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { ChartFrame } from '../../ui/charts/ChartFrame.jsx';
import { formatUserName } from '../../ui/format.js';
import { ChartError, DrillMark, drillCell, drillQuery, nameOf, useDrill } from '../overview/chartKit.jsx';

const SERIES = Object.freeze([
  Object.freeze({ key: 'openCoaching', name: 'Open coaching', fill: 'var(--viz-cat-1)' }),
  Object.freeze({ key: 'overdue', name: 'Overdue', fill: 'var(--status-danger-fg)' }),
]);
const BAR_HEIGHT = 20;
const AXIS_FLOOR = 5;
// The share of the row the bars may take, leaving room for the end labels.
const TRACK = 70;

/**
 * `chart` is the ops_team_load object of chartFor (or a MetricError entry).
 * Each person is named through the client directory by user ID, so an
 * inactive user still holding work reads "Name (inactive)".
 * @spec RPT-CHART-003, RPT-CHART-004, RPT-CHART-006, RPT-CHART-011, RPT-CHART-024, RPT-CHART-028, RPT-CHART-030
 * @spec IAM-DIR-005, IAM-DIR-006, RPT-CHART-052, RPT-CHART-053, RPT-CHART-069
 */
export function OpsTeamLoad({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const { snapshot } = useShellBoot();
  const users = snapshot?.bootstrap?.users;
  const name = nameOf(chart, 'Operations team load');
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const scope = chart?.drillScope ?? {};
  const rows = (chart?.rows ?? []).map((row) => ({ ...row, name: users ? formatUserName(users, row.userId, row.name) : row.name, openCount: row.openCoaching?.value ?? 0, overdueCount: row.overdue?.value ?? 0 }));
  const countKey = (series) => (series.key === 'openCoaching' ? 'openCount' : 'overdueCount');
  const queryOf = (series) => (row) => (row?.[countKey(series)] > 0 ? drillQuery(row[series.key], scope) : null);

  const table = {
    caption: `${name}: open and overdue coaching per person`,
    columns: [{ key: 'person', label: 'Operational Personnel' }, ...SERIES.map((series) => ({ key: series.key, label: series.name }))],
    rows: rows.map((row) => ({
      person: row.name,
      ...Object.fromEntries(SERIES.map((series) => [series.key, drillCell(String(row[countKey(series)]), queryOf(series)(row))])),
    })),
  };

  const top = roundTicks(Math.max(AXIS_FLOOR, ...rows.map((row) => Math.max(row.openCount, row.overdueCount)))).at(-1);
  const at = (count) => (Math.min(count, top) / top) * TRACK;
  const renderChart = () => (
    <div className="flex flex-col gap-3">
      {rows.map((row) => (
        <div key={row.userId} data-person={row.userId} className="flex flex-col gap-1">
          <p className="text-small text-text">{row.name}</p>
          {/* The label follows a spacer as wide as the bar end and wraps under the bar when it has no room beside it (RPT-CHART-069). */}
          <div className="relative flex flex-wrap items-center">
            <svg width="100%" height={BAR_HEIGHT} className="absolute inset-x-0 top-0 block overflow-visible" aria-hidden="true">
              {row.openCount > 0 ? (
                <DrillMark query={queryOf(SERIES[0])(row)} onDrill={onDrill} title={`${row.name}, Open coaching: ${row.openCount}`}>
                  <rect data-slot="team-load-open" x="0" y="0" width={`${at(row.openCount)}%`} height={BAR_HEIGHT} fill={SERIES[0].fill} />
                </DrillMark>
              ) : null}
              {row.overdueCount > 0 ? (
                <DrillMark query={queryOf(SERIES[1])(row)} onDrill={onDrill} title={`${row.name}, Overdue: ${row.overdueCount}`}>
                  <rect data-slot="team-load-overdue" x="0" y="0" width={`${at(row.overdueCount)}%`} height={BAR_HEIGHT} fill={SERIES[1].fill} />
                </DrillMark>
              ) : null}
            </svg>
            <span aria-hidden="true" className="shrink-0" style={{ width: `calc(${at(row.openCount)}% + 6px)`, height: BAR_HEIGHT }} />
            <span className="whitespace-nowrap text-caption tabular-nums text-text">
              {`Open ${row.openCount} · Overdue ${row.overdueCount}`}
            </span>
          </div>
        </div>
      ))}
      <div className="relative border-t border-border-control pt-1 text-caption tabular-nums text-muted" style={{ width: `${TRACK}%` }} aria-hidden="true">
        {/* An in-flow placeholder gives the axis the height of one line of tick text at any text spacing (UI-DS-A11Y-006). */}
        <span className="invisible">0</span>
        {roundTicks(top).map((tick, i) => (
          <span key={tick} className="absolute top-0.5" style={{ left: `${(tick / top) * 100}%`, transform: i === 0 ? 'none' : 'translateX(-50%)' }}>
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
      series={SERIES.map((series) => ({ key: series.key, label: series.name }))}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No Operational Personnel in scope"
      headingLevel={headingLevel}
    />
  );
}
