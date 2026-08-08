// @vitest-environment node
//
// Open-ended time series bounded on each metric's own period basis
// (sub-slice 11b, area B12; decision G257 of
// docs/research/slice11/decisions-11.md). RPT-PERIOD-042 reads: "When a time
// series is requested over an open-ended period, the reporting module shall
// bound its buckets by the earliest and latest date keys present in the
// populations of the requested metrics, each read on its own period basis."
//
// tests/domain/metrics-periods.test.js asserts bucketsFor alone and
// tests/domain/metrics-periods-engine.test.js asserts one two-basis series
// that falls in a single month. These tests strengthen that: a monthly series
// whose lower bound comes from one basis (encounter date) and whose upper
// bound comes from the other (attempt date), the same records read through
// each metric alone, a metric with no period basis adding no bucket, and a
// period with one open bound.
//
// Period bases (docs/intent/reporting/reporting-design.md, Period basis and
// time zones): quality.evaluations by encounter date (RPT-PERIOD-003),
// sla.attempts by attempt date, closedAtIso for a closed attempt
// (RPT-PERIOD-007), flow.status_now with no basis (RPT-PERIOD-009).
//
// Final location: tests/domain/series-open-period.test.js (Vitest project
// 'server', node). Test data only: every ID and MRN below is made up.
import { describe, expect, it } from 'vitest';

import { METRICS } from '../../src/domain/metrics.js';
import { actorOf, computeAt, rptAttempt, rptContent, rptEvaluation, snapshotOf } from '../helpers/server/rpt-domain-fixtures.js';

const admin = () => actorOf('admin');

/**
 * One counted evaluation encountered 2026-07-28. Its submission attempt
 * starts that day and closes 2026-08-03; its review attempt closes
 * 2026-10-02. By encounter date the evaluation sits in July; by attempt date
 * its attempts sit in August and October, none in July although the first
 * one started there.
 */
function twoBasisSnapshot() {
  const evaluation = rptEvaluation({
    id: 'EV-1781',
    versions: [rptContent({ mrn: 'TST-1781-0001', encounterLocal: '2026-07-28T10:30' })],
    slaAttempts: [
      rptAttempt({ n: 17811, stageType: 'qas_submission', startedAtIso: '2026-07-28T15:00:00.000Z', closedAtIso: '2026-08-03T15:00:00.000Z' }),
      rptAttempt({ n: 17812, stageType: 'qa_lead_review', startedAtIso: '2026-08-03T15:00:00.000Z', closedAtIso: '2026-10-02T15:00:00.000Z' }),
    ],
  });
  return snapshotOf({ evaluations: [evaluation] });
}

const QUALITY = { key: 'quality.evaluations', params: {} };
const ATTEMPTS = { key: 'sla.attempts', params: {} };
const STATUS_NOW = { key: 'flow.status_now', params: {} };

/** The monthly rows of an open-ended request: bucket keys and each metric's values. */
function monthly(metrics, period = {}) {
  const result = computeAt({ metrics, groupBy: 'month', ...period }, twoBasisSnapshot(), admin());
  return {
    keys: result.rows.map((row) => row.groupKey),
    values: metrics.map((_, i) => result.rows.map((row) => row.metrics[i].value)),
    totals: result.values.map((value) => value.value),
  };
}

describe('open-ended series over two period bases', () => {
  // @spec RPT-PERIOD-042
  it('takes the lower bound from the encounter-dated metric and the upper bound from the attempt-dated one', () => {
    const series = monthly([QUALITY, ATTEMPTS]);
    expect(series.keys).toEqual(['2026-07', '2026-08', '2026-09', '2026-10']);
    expect(series.values[0]).toEqual([1, 0, 0, 0]);
    expect(series.values[1]).toEqual([0, 1, 0, 1]);
    series.values.forEach((row, i) => expect(row.reduce((a, b) => a + b, 0)).toBe(series.totals[i]));
  });

  // @spec RPT-PERIOD-042
  it('bounds a single metric by its own basis alone, not by the dates of metrics left out of the request', () => {
    // By encounter date only: the attempts closed in August and October add no bucket.
    expect(monthly([QUALITY]).keys).toEqual(['2026-07']);
    // By attempt date only: the July encounter and the July attempt start add no bucket.
    const attempts = monthly([ATTEMPTS]);
    expect(attempts.keys).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(attempts.values[0]).toEqual([1, 0, 1]);
  });

  // @spec RPT-PERIOD-042
  it('reads no date key from a metric with no period basis', () => {
    expect(METRICS['flow.status_now'].periodBasis).toBeNull();
    expect(monthly([STATUS_NOW, ATTEMPTS]).keys).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(monthly([STATUS_NOW, QUALITY]).keys).toEqual(['2026-07']);
  });

  // @spec RPT-PERIOD-042
  it('bounds only the open end of a half-open period, by the latest key across the requested bases', () => {
    const series = monthly([QUALITY, ATTEMPTS], { fromDate: '2026-09-01' });
    expect(series.keys).toEqual(['2026-09', '2026-10']);
    expect(series.values[0]).toEqual([0, 0]);
    expect(series.values[1]).toEqual([0, 1]);

    const fromOpen = monthly([QUALITY, ATTEMPTS], { toDate: '2026-08-31' });
    expect(fromOpen.keys).toEqual(['2026-07', '2026-08']);
    expect(fromOpen.values[0]).toEqual([1, 0]);
    expect(fromOpen.values[1]).toEqual([0, 1]);
  });
});
