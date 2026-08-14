// The delta line of a duration KPI tile (reporting design, Tile wording): an
// hours metric's delta reads as a business duration, a minutes metric's
// with "min", so no duration delta is a bare number. Test data only.
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { HashRouterProvider } from '@/shell/router.jsx';
import { MetricTile } from '@/insights/overview/MetricTile.jsx';

const figure = (key, unit, value, delta) => ({
  key,
  params: {},
  unit,
  value,
  n: 20,
  display: `${value} (n = 20)`,
  smallSample: false,
  comparison: { previousValue: value - delta, delta, previousN: 20, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed: null },
  basis: { fromDate: '2026-09-09', toDate: '2026-10-08', periodBasis: 'encounter_date' },
  asOfIso: '2026-10-08T16:00:00.000Z',
});

function textOfTile(f, period) {
  const { container, unmount } = render(
    <HashRouterProvider>
      <MetricTile figure={f} name="Duration" period={period} />
    </HashRouterProvider>,
  );
  const text = container.textContent.replace(/\s+/g, ' ');
  unmount();
  return text;
}

describe('duration deltas on a KPI tile', () => {
  // @spec RPT-CHART-035
  it('writes an hours delta as a business duration and a minutes delta with "min"', () => {
    expect(textOfTile(figure('sla.median_duration', 'hours', 3.95, -0.7))).toContain('down 42m from the previous 30 days');
    expect(textOfTile(figure('submission.time_to_submit', 'hours', 25, 5.1))).toContain('up 5h 6m from the previous 30 days');
    expect(textOfTile(figure('activity.active_minutes', 'minutes', 12.5, -2.25))).toContain('down 2.3 min from the previous 30 days');
  });
});

// Walkthrough S13, critique C6: a score tile's delta reads in points, as a rate tile's does.
describe('score and rate deltas on a KPI tile', () => {
  // @spec RPT-VALUE-031
  it('writes a score delta and a rate delta followed by "points"', () => {
    expect(textOfTile(figure('quality.avg_score', 'score', 77.6, -4.2))).toContain('down 4.2 points from the previous 30 days');
    expect(textOfTile(figure('quality.meets_rate', 'rate', 70, 10))).toContain('up 10 points from the previous 30 days');
  });
});

// Critique C6: one decimal rule for point deltas, one name for the comparison span.
describe('the number and span of a KPI tile delta', () => {
  // @spec RPT-VALUE-033
  it('writes a point delta with one decimal and drops a trailing ".0"', () => {
    expect(textOfTile(figure('quality.meets_rate', 'rate', 70, 10))).toContain('up 10 points');
    expect(textOfTile(figure('quality.meets_rate', 'rate', 70, 10))).not.toContain('10.0');
    expect(textOfTile(figure('quality.avg_score', 'score', 77.6, -4.25))).toContain('down 4.3 points');
  });

  // @spec RPT-VALUE-036
  it('writes a count delta as a whole number, as the report summary sentence does', () => {
    const text = textOfTile(figure('quality.evaluations', 'count', 120, -44));
    expect(text).toContain('down 44 from the previous 30 days');
    expect(text).not.toContain('44.0');
  });

  // @spec RPT-VALUE-034
  it('names the span as the chart headlines do: the preset word, else the days of the comparison window', () => {
    const scoreFigure = figure('quality.avg_score', 'score', 77.6, -4.2);
    expect(textOfTile(scoreFigure, { preset: 'previous_month' })).toContain('down 4.2 points from the previous month');
    expect(textOfTile(scoreFigure, { preset: 'last_30_days' })).toContain('down 4.2 points from the previous 30 days');
    const undated = { ...scoreFigure, comparison: { ...scoreFigure.comparison, fromDate: null, toDate: null } };
    expect(textOfTile(undated)).toContain('down 4.2 points from the previous period');
    expect(textOfTile({ ...scoreFigure, comparison: { ...scoreFigure.comparison, delta: 0 } })).toContain('No change from the previous 30 days');
  });
});
