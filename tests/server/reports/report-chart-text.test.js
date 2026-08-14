// Report chart headlines and subtitles, which the report run service writes
// for every bar and line report chart (RPT-RESULT-017, RPT-CHART-056 to 058):
// server/services/reports/reportCharts.js through the run's computeFor.
//
// Expected values come from docs/intent/reporting/reporting-design.md, Charts
// (Report chart headlines), Partial buckets and Report result (`charts`).
// Figures are built with the shared `metricValue`, so every display string is
// the module's own. Test data only: every name and key is made up.
import { describe, expect, it } from 'vitest';

import { metricValue } from '../../../src/domain/metrics.js';
import { reportChartText } from '../../../server/services/reports/reportCharts.js';
import { computeFor } from '../../../server/services/reports/run.js';

import { actorOf, AS_OF_ISO, rptEvaluation, snapshotOf, TIMEZONE } from '../../helpers/server/rpt-domain-fixtures.js';

const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08' });
const score = (value, n, previous) =>
  metricValue({ key: 'quality.avg_score', unit: 'score', value, n, basis: { fromDate: PERIOD.fromDate, toDate: PERIOD.toDate }, previous });
const rate = (numerator, denominator, basis = {}) => metricValue({ key: 'quality.meets_rate', unit: 'rate', numerator, denominator, basis });
const count = (value, basis = {}) => metricValue({ key: 'quality.evaluations', unit: 'count', value, n: value, basis });

// ---------------------------------------------------------------------------
// Report chart headlines

const content = (groupBy, key = 'quality.evaluations', params = {}) => ({
  name: 'Showcase report',
  description: '',
  audience: 'qa_lead',
  filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: { kind: 'fixed', fromDate: '2026-07-01', toDate: '2026-09-30' } },
  groupBy,
  metrics: [{ key, params }],
  chartType: groupBy === 'week' || groupBy === 'month' ? 'line' : 'bar',
});
const withBasis = (figure, periodBasis = 'encounter_date') => ({ ...figure, basis: { ...figure.basis, periodBasis } });
const resultOf = (groupBy, rows, total) => ({
  groupBy,
  period: { preset: 'custom', fromDate: '2026-07-01', toDate: '2026-09-30', timezone: TIMEZONE },
  rows: rows.map(([groupKey, figure, groupLabel]) => ({ groupKey, groupLabel: groupLabel ?? groupKey, metrics: [figure] })),
  totals: [total],
});

describe('report chart headlines and subtitles', () => {
  // @spec RPT-CHART-056
  it('compares the latest whole week with the qualifying week just before it, not with the first', () => {
    const rows = [
      ['2026-07-06', withBasis(count(4, { fromDate: '2026-07-06', toDate: '2026-07-12' }))],
      ['2026-08-03', withBasis(count(15, { fromDate: '2026-08-03', toDate: '2026-08-09' }))],
      ['2026-09-14', withBasis(count(9, { fromDate: '2026-09-14', toDate: '2026-09-20' }))],
      ['2026-09-21', withBasis(count(6, { fromDate: '2026-09-21', toDate: '2026-09-27' }))],
    ];
    const [text] = reportChartText(content('week'), resultOf('week', rows, withBasis(count(34))));
    expect(text.headline).toBe('Validated evaluations 6 in the week of Sep 21, down 3 from the week of Sep 14');
  });

  // @spec RPT-CHART-056
  it('writes a week grouping as the latest whole group against the one before it, leaving out partial weeks', () => {
    const rows = [
      // Cut by the period start (Jul 1) and end (Sep 30): partial, never compared.
      ['2026-06-29', withBasis(count(0, { fromDate: '2026-07-01', toDate: '2026-07-05' }))],
      ['2026-07-06', withBasis(count(4, { fromDate: '2026-07-06', toDate: '2026-07-12' }))],
      ['2026-09-21', withBasis(count(6, { fromDate: '2026-09-21', toDate: '2026-09-27' }))],
      ['2026-09-28', withBasis(count(1, { fromDate: '2026-09-28', toDate: '2026-09-30' }))],
    ];
    const [text] = reportChartText(content('week'), resultOf('week', rows, withBasis(count(11))));
    expect(text.headline).toBe('Validated evaluations 6 in the week of Sep 21, up 2 from the week of Jul 6');
  });

  // @spec RPT-CHART-056
  it('writes a score delta in points and a month group as "Mon YYYY", and leaves out small samples', () => {
    // Each month's figure carries its own whole month as its basis.
    const inMonth = (figure, fromDate, toDate) => ({ ...withBasis(figure), basis: { ...withBasis(figure).basis, fromDate, toDate } });
    const rows = [
      ['2026-07', inMonth(score(81.9, 2), '2026-07-01', '2026-07-31')],
      ['2026-08', inMonth(score(81.9, 9), '2026-08-01', '2026-08-31')],
      ['2026-09', inMonth(score(78.7, 12), '2026-09-01', '2026-09-30')],
    ];
    const [text] = reportChartText(content('month', 'quality.avg_score'), resultOf('month', rows, withBasis(score(80, 23))));
    expect(text.headline).toBe('Average score 78.7% in Sep 2026, down 3.2 points from Aug 2026');
  });

  // @spec RPT-VALUE-037
  it('writes a whole-point score change with no trailing ".0", as the tile beside it does', () => {
    const inMonth = (figure, fromDate, toDate) => ({ ...withBasis(figure), basis: { ...withBasis(figure).basis, fromDate, toDate } });
    const rows = [
      ['2026-08', inMonth(score(70, 9), '2026-08-01', '2026-08-31')],
      ['2026-09', inMonth(score(80, 12), '2026-09-01', '2026-09-30')],
    ];
    const [text] = reportChartText(content('month', 'quality.avg_score'), resultOf('month', rows, withBasis(score(75, 21))));
    expect(text.headline).toBe('Average score 80.0% in Sep 2026, up 10 points from Aug 2026');
  });

  // @spec RPT-CHART-056
  it('says "unchanged" for no change and is null with fewer than two groups to compare', () => {
    const same = [
      ['2026-07', withBasis(count(5))],
      ['2026-08', withBasis(count(5))],
    ];
    expect(reportChartText(content('month'), resultOf('month', same, withBasis(count(10))))[0].headline).toBe('Validated evaluations 5 in Aug 2026, unchanged from Jul 2026');
    const one = [['2026-07', withBasis(score(80, 9))], ['2026-08', withBasis(score(70, 1))]];
    expect(reportChartText(content('month', 'quality.avg_score'), resultOf('month', one, withBasis(score(79, 10))))[0].headline).toBeNull();
  });

  // @spec RPT-CHART-057
  it('names the top group of any other grouping, every group of a shared top value, and skips small samples', () => {
    const rows = [
      ['HAVEN', withBasis(rate(7, 8)), 'Haven Health'],
      ['NORTH', withBasis(rate(4, 4)), 'North Clinic'],
      ['SOUTH', withBasis(rate(5, 10)), 'South Clinic'],
    ];
    const [text] = reportChartText(content('program', 'quality.meets_rate'), resultOf('program', rows, withBasis(rate(16, 22))));
    expect(text.headline).toBe('Haven Health had the highest meets standard: 87.5% (7 of 8)');
    const tie = [
      ['A', withBasis(count(6)), 'Avery Test'],
      ['B', withBasis(count(6)), 'Blake Test'],
      ['C', withBasis(count(2)), 'Casey Test'],
    ];
    expect(reportChartText(content('care_navigator'), resultOf('care_navigator', tie, withBasis(count(14))))[0].headline).toBe('Avery Test and Blake Test had the highest validated evaluations: 6 each');
    // Status groups read through the status label map, never the raw key.
    const status = [['submitted', withBasis(count(3))], ['closed', withBasis(count(9))]];
    expect(reportChartText(content('status'), resultOf('status', status, withBasis(count(12))))[0].headline).toBe('Closed had the highest validated evaluations: 9');
    expect(reportChartText(content('program', 'quality.meets_rate'), resultOf('program', [['NORTH', withBasis(rate(4, 4)), 'North Clinic']], withBasis(rate(4, 4))))[0].headline).toBeNull();
  });

  // @spec RPT-CHART-058
  it('writes the subtitle as metric by grouping, basis, period and the total n', () => {
    const rows = [['2026-07-06', withBasis(count(4))], ['2026-07-13', withBasis(count(6))]];
    expect(reportChartText(content('week'), resultOf('week', rows, withBasis(count(10))))[0].subtitle).toBe('Validated evaluations by week, by encounter date, Jul 1 to Sep 30, 2026, n = 10');
    const cn = [['A', withBasis(count(4)), 'Avery Test']];
    expect(reportChartText(content('care_navigator'), resultOf('care_navigator', cn, withBasis(count(4))))[0].subtitle).toBe('Validated evaluations by Care Navigator, by encounter date, Jul 1 to Sep 30, 2026, n = 4');
    const failed = { ...resultOf('week', rows, null), totals: [{ key: 'quality.evaluations', params: {}, error: { code: 'METRIC_FAILED', message: 'x' } }] };
    expect(reportChartText(content('week'), failed)[0].subtitle).toBe('Validated evaluations by week, Jul 1 to Sep 30, 2026');
  });

  // @spec RPT-RESULT-017
  it('returns one chart text per content metric with every report run', () => {
    const evaluation = rptEvaluation({ id: 'EV-7001', status: 'closed' });
    const snapshot = snapshotOf({ evaluations: [evaluation] });
    const two = { ...content('week'), metrics: [{ key: 'quality.evaluations', params: {} }, { key: 'evaluations.submitted', params: {} }] };
    const result = computeFor({ view: { now: AS_OF_ISO }, snapshot: () => snapshot, timezone: TIMEZONE }, two, actorOf('admin'));
    expect(result.charts).toHaveLength(2);
    for (const chart of result.charts) {
      expect(Object.keys(chart).sort()).toEqual(['headline', 'subtitle']);
      expect(chart.subtitle).toMatch(/ by week, /);
    }
  });
});
