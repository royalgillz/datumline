// The showcase charts and Insights polish in the shared reporting module:
// one score format (RPT-VALUE-013, RPT-VALUE-031, RPT-BRIEF-019) and partial
// buckets (RPT-PERIOD-048). The report chart headlines are written by the run
// service (tests/server/reports/report-chart-text.test.js).
//
// Expected values come from docs/intent/reporting/reporting-design.md: The
// MetricValue contract (scores as percentages), Tile wording and Headline
// templates (score and rate deltas in points), Bullet wording, Period basis
// and time zones (Partial buckets), Charts (Report chart headlines) and
// Report result (`charts`).
//
// Figures are built with the shared `metricValue`, so every display string
// below is the module's own. Test data only: every name and key is made up.
import { describe, expect, it } from 'vitest';

import { metricValue } from '../../src/domain/metrics.js';
import { partialBucket } from '../../src/domain/metrics/periods.js';
import { comparisonSpan, deltaSentence, summaryBottomLine, summaryBullets } from '../../src/domain/metrics/summary.js';

const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08' });

/** A score figure over `n` records, with a previous period when given. */
const score = (value, n, previous) =>
  metricValue({ key: 'quality.avg_score', unit: 'score', value, n, basis: { fromDate: PERIOD.fromDate, toDate: PERIOD.toDate }, previous });

describe('one score format', () => {
  // @spec RPT-VALUE-013
  it('writes a score figure as a percentage with one decimal and its n', () => {
    expect(score(78.66, 16).display).toBe('78.7% (n = 16)');
    expect(score(80, 3).display).toBe('80.0% (n = 3)');
  });

  // @spec RPT-VALUE-031
  it('writes a score delta in points in the takeaway and the bottom line', () => {
    const figure = score(78.7, 16, { value: 81.9, n: 20, basis: { fromDate: '2026-08-10', toDate: '2026-09-08' } });
    expect(deltaSentence('Average score', figure, PERIOD)).toBe('Average score 78.7%, down 3.2 points from the previous 30 days');
    const line = summaryBottomLine({ avgScore: figure, meetsRate: null, finalized: null, inclOpen: null, criticalOpen: null }, PERIOD);
    expect(line).toContain('average score 78.7% (down 3.2 points)');
  });

  // @spec RPT-VALUE-033
  it('drops a trailing ".0" from a point delta in the takeaway and the bottom line, as rates do', () => {
    const figure = score(80, 16, { value: 70, n: 20, basis: { fromDate: '2026-08-10', toDate: '2026-09-08' } });
    expect(deltaSentence('Average score', figure, PERIOD)).toBe('Average score 80.0%, up 10 points from the previous 30 days');
    const line = summaryBottomLine({ avgScore: figure, meetsRate: null, finalized: null, inclOpen: null, criticalOpen: null }, PERIOD);
    expect(line).toContain('average score 80.0% (up 10 points)');
  });

  // @spec RPT-VALUE-034
  it('names the comparison span from the preset, else from the comparison window, else "period"', () => {
    const window = { fromDate: '2026-08-10', toDate: '2026-09-08' };
    expect(comparisonSpan({ preset: 'previous_week' }, window)).toBe('previous week');
    expect(comparisonSpan({ preset: 'previous_month' }, window)).toBe('previous month');
    expect(comparisonSpan({ preset: 'previous_quarter' }, window)).toBe('previous quarter');
    expect(comparisonSpan(PERIOD, window)).toBe('previous 30 days');
    expect(comparisonSpan(null, window)).toBe('previous 30 days');
    expect(comparisonSpan(null, { fromDate: '2026-09-08', toDate: '2026-09-08' })).toBe('previous 1 day');
    expect(comparisonSpan(null, null)).toBe('previous period');
  });

  // @spec RPT-BRIEF-019
  it('labels the average score bullet tick with "%"', () => {
    const figure = score(78.7, 16, { value: 81.94, n: 20, basis: { fromDate: '2026-08-10', toDate: '2026-09-08' } });
    const [avg] = summaryBullets({ avgScore: figure, meetsRate: null, finalized: null, inclOpen: null, criticalOpen: null });
    expect(avg.tick.label).toBe('Previous period 81.9%');
  });
});

describe('partial buckets', () => {
  // @spec RPT-PERIOD-048
  it('returns the clipped days of a week or month the period cuts, and null for a whole bucket', () => {
    expect(partialBucket('2026-06-29', { fromDate: '2026-07-01', toDate: '2026-07-05' })).toEqual({ fromDate: '2026-07-01', toDate: '2026-07-05' });
    expect(partialBucket('2026-09-28', { fromDate: '2026-09-28', toDate: '2026-09-30' })).toEqual({ fromDate: '2026-09-28', toDate: '2026-09-30' });
    expect(partialBucket('2026-07-06', { fromDate: '2026-07-06', toDate: '2026-07-12' })).toBeNull();
    expect(partialBucket('2026-09', { fromDate: '2026-09-09', toDate: '2026-09-30' })).toEqual({ fromDate: '2026-09-09', toDate: '2026-09-30' });
    expect(partialBucket('2026-08', { fromDate: '2026-08-01', toDate: '2026-08-31' })).toBeNull();
    // A day bucket is never partial; a figure with no basis dates is read as whole.
    expect(partialBucket('2026-09-09', { fromDate: '2026-09-09', toDate: '2026-09-09' }, 'day')).toBeNull();
    expect(partialBucket('2026-09-07', {})).toBeNull();
  });
});

