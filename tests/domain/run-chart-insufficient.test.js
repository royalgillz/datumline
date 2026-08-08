// @vitest-environment node
//
// Run-chart signals with too few points (sub-slice 11b, area B12; decision
// G257 of docs/research/slice11/decisions-11.md). RPT-SIGNAL-006 reads:
// "While a score trend has fewer than 10 non-empty buckets or fewer than 10
// useful points, runChartSignals shall return status "insufficient_points"
// with minCrossings null and no signal, and the chart shall show the line and
// the median with the text "Signals need 10 or more weeks of data"."
//
// tests/domain/statistics-run-chart.test.js asserts the status, the empty
// shifts and the false crossings signal but never minCrossings. These tests
// add that half for every count of non-empty buckets below 10, for a series
// with 10 or more non-empty buckets but fewer than 10 useful points (whose
// raw points hold a run of six below the median that would otherwise be a
// shift), and the chart object the Insights Overview draws from: the bucket
// line, the median and the signal note, with no shift headline and no
// crossings sentence.
//
// Contract read from the designs and neighbouring tests:
//   - src/domain/statistics.js exports runChartSignals(points, { minPoints,
//     shiftLength }) over ordered { key, value } points (value null for an
//     empty bucket) (RPT-SIGNAL-001);
//   - src/domain/metrics.js exports chartFor('score_trend', request, snapshot,
//     actor, { now, timezone }); the score trend object carries `rows` (one
//     per bucket, `value` its average score), `signals` (the runChartSignals
//     result on the Overview while one program is in view) and `signalNote`
//     (the text the chart shows under the plot), as
//     tests/unit/insights/run-chart-display.test.jsx fixes. That unit file
//     owns the rendered half (the note and the median label drawn by
//     src/insights/charts/ScoreTrend.jsx).
//
// Fixtures: the evaluation instant is AS_OF_ISO (Monday 2026-10-05 10:00 in
// New York). The custom period 2026-07-01 to 2026-09-30 holds fourteen ISO
// weeks keyed 2026-06-29 to 2026-09-28. A scored week holds three counted
// evaluations encountered on its Wednesday with the same score, so the
// week's average is that score and no bucket is a small sample.
//
// Final location: tests/domain/run-chart-insufficient.test.js (Vitest project
// 'server', node). Test data only: every ID and MRN below is made up.
import { describe, expect, it } from 'vitest';

import { chartFor } from '../../src/domain/metrics.js';
import { runChartSignals } from '../../src/domain/statistics.js';
import {
  AS_OF_ISO,
  PROGRAM_CODE,
  TIMEZONE,
  actorOf,
  rptConfigSnapshot,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const OPTIONS = Object.freeze({ minPoints: 10, shiftLength: 6 });
const NOTE = 'Signals need 10 or more weeks of data';
const PERIOD = Object.freeze({ preset: 'custom', fromDate: '2026-07-01', toDate: '2026-09-30' });
const MONDAYS = Object.freeze([
  '2026-06-29', '2026-07-06', '2026-07-13', '2026-07-20', '2026-07-27', '2026-08-03', '2026-08-10',
  '2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28',
]);
const BANDS = rptConfigSnapshot().classificationBands;

/** Ordered `{ key, value }` points keyed w01, w02, ... (null for an empty bucket). */
function series(values) {
  return values.map((value, i) => ({ key: `w${String(i + 1).padStart(2, '0')}`, value }));
}

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function classify(score) {
  return [...BANDS].sort((a, b) => b.minScore - a.minScore).find((band) => score >= band.minScore).key;
}

let sequence = 0;

/** Three counted evaluations encountered on the Wednesday of each Monday with a score (null leaves the week empty). */
function weeklySnapshot(scores) {
  const evaluations = scores.flatMap((score, i) =>
    score == null
      ? []
      : Array.from({ length: 3 }, () => {
          sequence += 1;
          const n = 7600 + sequence;
          const content = rptContent({ mrn: `TST-${n}-0001`, encounterLocal: `${addDays(MONDAYS[i], 2)}T10:30` });
          const classification = classify(score);
          const version = rptVersion(1, {
            content,
            score,
            scoreClassification: classification,
            effectiveSeverity: classification,
            createdAtIso: `${addDays(MONDAYS[i], 3)}T15:00:00.000Z`,
          });
          return rptEvaluation({ id: `EV-${n}`, status: 'closed', versions: [version] });
        }),
  );
  return snapshotOf({ evaluations });
}

function overviewTrend(snapshot) {
  return chartFor('score_trend', { page: 'overview', ...PERIOD, programCodes: [PROGRAM_CODE] }, snapshot, actorOf('admin'), { now: AS_OF_ISO, timezone: TIMEZONE });
}

/** Nine scored weeks among the fourteen: fewer than 10 non-empty buckets. */
const NINE_WEEKS = Object.freeze([70, null, 74, 88, 80, 72, 90, null, 76, 86, null, 78, null, null]);
/**
 * Thirteen scored weeks whose median is 80: six weeks below it in a row, six
 * weeks equal to it and one above. Only seven points are useful.
 */
const SEVEN_USEFUL = Object.freeze([70, 71, 72, 73, 74, 75, 80, 80, 80, 80, 80, 80, 90, null]);

describe('runChartSignals below the minimum', () => {
  // @spec RPT-SIGNAL-006
  it('returns minCrossings null and no signal for every count of non-empty buckets below 10', () => {
    for (let filled = 0; filled < 10; filled += 1) {
      // Values interleaved with empty buckets, so the bucket count reaches 10 or more.
      const values = Array.from({ length: filled }, (_, i) => i + 1).flatMap((value) => [value, null]);
      const result = runChartSignals(series([...values, null, null]), OPTIONS);
      expect(result, `${filled} non-empty`).toEqual(
        expect.objectContaining({ status: 'insufficient_points', minCrossings: null, crossingsSignal: false, shifts: [] }),
      );
    }
  });

  // @spec RPT-SIGNAL-006
  it('returns minCrossings null and drops a six-point run with 10 or more non-empty buckets but fewer than 10 useful points', () => {
    const result = runChartSignals(series(SEVEN_USEFUL), OPTIONS);
    expect(result).toEqual({
      median: 80,
      usefulCount: 7,
      shifts: [],
      crossings: 1,
      minCrossings: null,
      crossingsSignal: false,
      status: 'insufficient_points',
    });
  });

  // @spec RPT-SIGNAL-006
  it('gives minCrossings a value from exactly 10 non-empty buckets and 10 useful points', () => {
    const result = runChartSignals(series([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), OPTIONS);
    expect(result.status).toBe('ok');
    expect(result.minCrossings).not.toBeNull();
  });
});

describe('the Overview score trend with too few points', () => {
  // @spec RPT-SIGNAL-006
  it('keeps the line and the median and carries the note with fewer than 10 non-empty weeks', () => {
    const chart = overviewTrend(weeklySnapshot(NINE_WEEKS));
    expect(chart.rows.map((row) => row.key)).toEqual(MONDAYS);
    expect(chart.rows.map((row) => row.value)).toEqual(NINE_WEEKS);

    expect(chart.signals).toEqual(runChartSignals(chart.rows.map(({ key, value }) => ({ key, value })), OPTIONS));
    expect(chart.signals).toEqual(expect.objectContaining({ status: 'insufficient_points', minCrossings: null, crossingsSignal: false, shifts: [] }));
    expect(chart.signals.median).toBe(78);
    expect(chart.signalNote).toBe(NOTE);
    expect(chart.subtitle).not.toMatch(/median crossings/i);
  });

  // @spec RPT-SIGNAL-006
  it('keeps the line and the median, carries the note and reports no shift with fewer than 10 useful weeks', () => {
    const chart = overviewTrend(weeklySnapshot(SEVEN_USEFUL));
    expect(chart.rows.map((row) => row.value)).toEqual(SEVEN_USEFUL);

    expect(chart.signals).toEqual(expect.objectContaining({ status: 'insufficient_points', median: 80, usefulCount: 7, minCrossings: null, crossingsSignal: false, shifts: [] }));
    expect(chart.signalNote).toBe(NOTE);
    // The six weeks below the median are no shift: neither the headline nor the subtitle reports one.
    expect(chart.headline ?? '').not.toMatch(/median/);
    expect(chart.subtitle).not.toMatch(/median crossings/i);
  });

  // @spec RPT-SIGNAL-006
  it('carries no note once the trend has 10 useful weeks', () => {
    const chart = overviewTrend(weeklySnapshot([70, 88, 71, 86, 90, 72, 89, 73, 87, 74, null, null, null, null]));
    expect(chart.signals.status).toBe('ok');
    expect(chart.signals.minCrossings).not.toBeNull();
    expect(chart.signalNote).not.toBe(NOTE);
  });
});
