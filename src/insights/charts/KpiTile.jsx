// The KPI tile (reporting design, Charts: the chart table row "KPI tile"):
// the figure's value, its delta (none for a work count) and an 8-week
// sparkline of its weekly values over the trend window, or the empty-state
// count while fewer than 3 weeks of the window hold data.
import { MetricTile, tileName } from '../overview/MetricTile.jsx';
import { trendEmptyText } from '../overview/chartKit.jsx';

/**
 * `tile` is kpiTileFor's `{ value, trend }`; `scope` `{ programCodes,
 * storeEpoch }` for the drill link.
 * @spec RPT-CHART-012, RPT-CHART-026
 */
export function KpiTile({ tile, scope, timeZone, onRetry }) {
  const figure = tile?.value;
  const trend = tile?.trend ?? null;
  const points = trend?.points ?? [];
  const name = tileName(figure);
  const empty = trend ? trendEmptyText(points) : null;
  const sparkline = trend && !empty ? { points, label: `${name} by week, ${trend.label}, latest ${figure?.display ?? 'No data'}` } : undefined;
  const extra = empty;
  return <MetricTile figure={figure} name={name} scope={scope} timeZone={timeZone} onRetry={onRetry} sparkline={sparkline} extra={extra} />;
}
