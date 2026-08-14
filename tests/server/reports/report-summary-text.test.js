// The report summary sentence a `metric_cards` run carries (RPT-RESULT-019): server/services/reports/
// reportCharts.js `reportSummaryText`, applied by the run's computeFor.
//
// Expected values come from docs/intent/reporting/reporting-design.md, Charts (Report summary sentence)
// and Report result (`summary`). Figures are built with the shared `metricValue`, so every display and
// comparison is the module's own. Test data only: every name and key is made up.
import { describe, expect, it } from 'vitest';

import { metricValue } from '../../../src/domain/metrics.js';
import { reportSummaryText } from '../../../server/services/reports/reportCharts.js';
import { computeFor } from '../../../server/services/reports/run.js';

import { actorOf, AS_OF_ISO, rptEvaluation, snapshotOf, TIMEZONE } from '../../helpers/server/rpt-domain-fixtures.js';

const BASIS = Object.freeze({ fromDate: '2026-09-09', toDate: '2026-10-08' });
const PREVIOUS_BASIS = Object.freeze({ fromDate: '2026-08-10', toDate: '2026-09-08' });
const previousOf = (value, n) => ({ value, n, smallSample: false, basis: PREVIOUS_BASIS });

const count = (value, previous) => metricValue({ key: 'quality.evaluations', unit: 'count', value, n: value, basis: BASIS, previous });
const rate = (numerator, denominator, previous) => metricValue({ key: 'quality.meets_rate', unit: 'rate', numerator, denominator, basis: BASIS, previous });
const score = (value, n, previous) => metricValue({ key: 'quality.avg_score', unit: 'score', value, n, basis: BASIS, previous });

const content = (keys, chartType = 'metric_cards') => ({
  name: 'Program summary',
  description: '',
  audience: 'program_director',
  filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: { kind: 'relative', preset: 'last_30_days' } },
  groupBy: 'none',
  metrics: keys.map((key) => ({ key, params: {} })),
  chartType,
});
const resultOf = (totals, preset = 'last_30_days') => ({ groupBy: 'none', period: { preset, ...BASIS, timezone: TIMEZONE }, rows: [{ groupKey: null, groupLabel: 'All programs', metrics: totals }], totals });

describe('the report summary sentence', () => {
  // @spec RPT-RESULT-019
  it('states every total in metric order with its change from the previous period, as the summary strip does', () => {
    const totals = [count(16, previousOf(19, 19)), rate(5, 16, previousOf(43.75, 32)), score(78.7, 16, previousOf(78.7, 20))];
    const text = reportSummaryText(content(['quality.evaluations', 'quality.meets_rate', 'quality.avg_score']), resultOf(totals));
    expect(text).toBe('Last 30 days: Validated evaluations 16, down 3; Meets Standard 31.3% (5 of 16), down 12.5 points; Average score 78.7%, unchanged.');
  });

  // @spec RPT-RESULT-019
  it('leaves out a suppressed change, marks a small sample and writes a figure with no value as no data', () => {
    const totals = [count(16), score(91.5, 2, previousOf(80, 12)), rate(0, 0)];
    const text = reportSummaryText(content(['quality.evaluations', 'quality.avg_score', 'quality.meets_rate']), resultOf(totals, 'custom'));
    expect(text).toBe('Sep 9 to Oct 8, 2026: Validated evaluations 16; Average score 91.5% (small sample); Meets Standard no data.');
  });

  // @spec RPT-RESULT-019
  it('writes a whole-point score or rate change without a trailing ".0", as the tile beside it reads', () => {
    const text = reportSummaryText(content(['quality.meets_rate']), resultOf([rate(5, 16, previousOf(43.25, 32))]));
    expect(text).toBe('Last 30 days: Meets Standard 31.3% (5 of 16), down 12 points.');
  });

  // @spec RPT-RESULT-019
  it('is null for every chart type other than metric cards', () => {
    expect(reportSummaryText(content(['quality.evaluations'], 'table'), resultOf([count(16)]))).toBeNull();
    expect(reportSummaryText(content(['quality.evaluations'], 'bar'), resultOf([count(16)]))).toBeNull();
  });

  // @spec RPT-RESULT-019
  it('comes back on every run as `summary` beside `charts`', () => {
    const snapshot = snapshotOf({ evaluations: [rptEvaluation({ id: 'EV-7101', status: 'closed' })] });
    const ctx = { view: { now: AS_OF_ISO }, snapshot: () => snapshot, timezone: TIMEZONE };
    const cards = computeFor(ctx, content(['quality.evaluations']), actorOf('admin'));
    expect(cards.summary).toMatch(/^Last 30 days: Validated evaluations \d+/);
    expect(computeFor(ctx, content(['quality.evaluations'], 'table'), actorOf('admin')).summary).toBeNull();
  });
});
