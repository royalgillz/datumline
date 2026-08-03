// Figure text shared by the Insights charts and tables without loading
// Recharts (UI-DS Decisions row "Chart primitive imports"): a table cell's
// text with its "No data" reason, and a sparkline trend's empty state.
import { describeMetricValue } from '../../domain/metrics/values.js';

export const plural = (count, one, many) => (count === 1 ? one : many);

/**
 * A figure's text for a table cell: its display, and for a figure with no
 * data its reason as well ("No data (no records)").
 * @spec RPT-VIEW-009
 */
export function figureText(figure) {
  if (!figure) return 'No data';
  if (figure.error || figure.value !== null) return figure.display ?? 'No data';
  const reason = /No data \((.+)\)\.$/.exec(describeMetricValue(figure))?.[1];
  return reason ? `No data (${reason})` : (figure.display ?? 'No data');
}

/**
 * The empty state of a sparkline trend with fewer than 3 filled weeks ("Not
 * enough data for a trend: 2 points"), or null when the trend can be drawn.
 * @spec RPT-CHART-012
 */
export function trendEmptyText(points) {
  const filled = (points ?? []).filter((point) => typeof point?.value === 'number' && Number.isFinite(point.value)).length;
  return filled < 3 ? `Not enough data for a trend: ${filled} ${plural(filled, 'point', 'points')}` : null;
}
