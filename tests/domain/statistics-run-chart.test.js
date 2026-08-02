// Run-chart signals in the shared domain module (src/domain/statistics.js):
// runChartSignals(points, { minPoints, shiftLength }) with the median, the
// shift rule, the crossings rule and its critical-value table.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Charts: Run-chart signals; Statistics functions; Decisions & Alternatives:
// Run-chart rules, Crossings critical values) and
// docs/intent/data-platform/data-platform-design.md (Module Map: statistics.js
// is RPT's file in the shared domain module).
//
// Source of the crossings table: Anhoej J, Olesen AV. Run charts revisited: a
// simulation study of run chart rules for detection of non-random variation
// in health care processes. PLoS ONE 2014;9(11):e113825, Table 1 "Prediction
// limits for longest run and number of crossings", column "lower prediction
// limit for number of crossings", n = 10 to 100 useful observations
// (https://pmc.ncbi.nlm.nih.gov/articles/PMC4244133/). The paper defines the
// limit as qbinom(0.05, n - 1, 0.5); SOURCE_TABLE below is the transcription
// and a second test recomputes each row from that definition.
//
// Contract the tests fix where the design leaves the shape open:
//   - statistics.js exports the table as CROSSINGS_CRITICAL_VALUES, a plain
//     object keyed by the number of useful observations (10 to 100) whose
//     value is the minimum expected number of crossings;
//   - `status` is "ok" when signals are computed (design: Run-chart
//     signals, Status);
//   - with insufficient points, "no signal" means `shifts: []` and
//     `crossingsSignal: false`, while `median` and `usefulCount` are still
//     computed (the chart still draws the median line).
//
// Vitest project 'server' (node environment).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as statistics from '../../src/domain/statistics.js';
import { CROSSINGS_CRITICAL_VALUES, runChartSignals } from '../../src/domain/statistics.js';

const OPTIONS = Object.freeze({ minPoints: 10, shiftLength: 6 });

/** Lower prediction limit for the number of crossings, n = 10 to 100 (Anhoej and Olesen 2014, Table 1). */
const SOURCE_TABLE = Object.freeze({
  10: 2, 11: 2, 12: 3, 13: 3, 14: 4, 15: 4, 16: 4, 17: 5, 18: 5, 19: 6,
  20: 6, 21: 6, 22: 7, 23: 7, 24: 8, 25: 8, 26: 8, 27: 9, 28: 9, 29: 10,
  30: 10, 31: 11, 32: 11, 33: 11, 34: 12, 35: 12, 36: 13, 37: 13, 38: 14, 39: 14,
  40: 14, 41: 15, 42: 15, 43: 16, 44: 16, 45: 17, 46: 17, 47: 17, 48: 18, 49: 18,
  50: 19, 51: 19, 52: 20, 53: 20, 54: 21, 55: 21, 56: 21, 57: 22, 58: 22, 59: 23,
  60: 23, 61: 24, 62: 24, 63: 25, 64: 25, 65: 25, 66: 26, 67: 26, 68: 27, 69: 27,
  70: 28, 71: 28, 72: 29, 73: 29, 74: 29, 75: 30, 76: 30, 77: 31, 78: 31, 79: 32,
  80: 32, 81: 33, 82: 33, 83: 34, 84: 34, 85: 34, 86: 35, 87: 35, 88: 36, 89: 36,
  90: 37, 91: 37, 92: 38, 93: 38, 94: 39, 95: 39, 96: 39, 97: 40, 98: 40, 99: 41,
  100: 41,
});

/** Ordered `{ key, value }` points keyed w01, w02, ... (null for an empty bucket). */
function series(values) {
  return values.map((value, i) => ({ key: `w${String(i + 1).padStart(2, '0')}`, value }));
}

/** R's qbinom(p, size, 0.5): the smallest x with P(X <= x) >= p, computed exactly. */
function qbinomHalf(p, size) {
  const total = 2n ** BigInt(size);
  let choose = 1n;
  let cumulative = 0n;
  for (let x = 0; x <= size; x += 1) {
    if (x > 0) choose = (choose * BigInt(size - x + 1)) / BigInt(x);
    cumulative += choose;
    // cumulative / total >= p, compared in integers (p has at most two decimals here).
    if (cumulative * 100n >= BigInt(Math.round(p * 100)) * total) return x;
  }
  return size;
}

/**
 * A series with exactly `n` useful observations: n/2 below and n/2 above the
 * median for even n; for odd n, (n - 1)/2 below, two points equal to the
 * median and (n + 1)/2 above, so the median is one of the two middle points.
 */
function seriesWithUseful(n) {
  const low = Math.floor(n / 2);
  const high = n - low;
  const lows = Array.from({ length: low }, (_, i) => i + 1);
  const highs = Array.from({ length: high }, (_, i) => 1000 + i);
  const middle = n % 2 === 0 ? [] : [500, 500];
  const values = [];
  // Interleave so that no run is long; the order does not matter for minCrossings.
  const maxLength = Math.max(lows.length, highs.length);
  for (let i = 0; i < maxLength; i += 1) {
    if (i < lows.length) values.push(lows[i]);
    if (i === 0) values.push(...middle);
    if (i < highs.length) values.push(highs[i]);
  }
  return series(values);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// 1..12: median 6.5, six below then six above.
const ASCENDING_12 = series([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
// Median 50 at w04, inside the run below the median.
const MEDIAN_IN_RUN = series([10, 20, 30, 50, 40, 10, 20, 60, 70, 80, 90, 60, 70]);

describe('the statistics module', () => {
  // @spec DATA-DOMAIN-019
  it('holds runChartSignals in src/domain/statistics.js and imports no package', () => {
    expect(typeof statistics.runChartSignals).toBe('function');
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/domain/statistics.js');
    const source = readFileSync(file, 'utf8');
    const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const specifier of specifiers) expect(specifier.startsWith('./'), specifier).toBe(true);
  });
});

describe('runChartSignals result', () => {
  // @spec RPT-SIGNAL-001
  it('returns exactly median, usefulCount, shifts, crossings, minCrossings, crossingsSignal and status', () => {
    const result = runChartSignals(series([1, 9, 2, 8, 3, 7, 4, 6, 1, 9, 2, 8]), OPTIONS);
    expect(Object.keys(result).sort()).toEqual(['crossings', 'crossingsSignal', 'median', 'minCrossings', 'shifts', 'status', 'usefulCount']);
    expect(result).toEqual(
      expect.objectContaining({ median: 5, usefulCount: 12, shifts: [], crossings: 11, minCrossings: 3, crossingsSignal: false }),
    );
    expect(result.status).toBe('ok');
  });

  // @spec RPT-SIGNAL-001
  it('returns each shift as { fromKey, toKey, side, length }', () => {
    const { shifts } = runChartSignals(ASCENDING_12, OPTIONS);
    for (const shift of shifts) expect(Object.keys(shift).sort()).toEqual(['fromKey', 'length', 'side', 'toKey']);
  });

  // @spec RPT-SIGNAL-001
  it('leaves its input unchanged', () => {
    const points = deepFreeze(series([1, 2, null, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    expect(() => runChartSignals(points, OPTIONS)).not.toThrow();
  });
});

describe('median and useful observations', () => {
  // @spec RPT-SIGNAL-002
  it('takes the median over the non-empty points, the mean of the two middle values for an even count', () => {
    expect(runChartSignals(ASCENDING_12, OPTIONS).median).toBe(6.5);
    expect(runChartSignals(series([3, 1, 2, 5, 4, 9, 8, 7, 6, 11, 10]), OPTIONS).median).toBe(6);
  });

  // @spec RPT-SIGNAL-002
  it('skips empty points: they change neither the median, nor the useful count, nor the runs', () => {
    const withGaps = series([1, 2, null, 3, 4, 5, 6, null, 7, 8, 9, 10, 11, 12, null]);
    const result = runChartSignals(withGaps, OPTIONS);
    expect(result.median).toBe(6.5);
    expect(result.usefulCount).toBe(12);
    expect(result.crossings).toBe(1);
    expect(result.shifts).toEqual([
      { fromKey: 'w01', toKey: 'w07', side: 'below', length: 6 },
      { fromKey: 'w09', toKey: 'w14', side: 'above', length: 6 },
    ]);
  });

  // @spec RPT-SIGNAL-002
  it('treats a point equal to the median as not useful: it neither extends nor breaks a run', () => {
    const result = runChartSignals(MEDIAN_IN_RUN, OPTIONS);
    expect(result.median).toBe(50);
    expect(result.usefulCount).toBe(12);
    expect(result.shifts).toEqual([
      { fromKey: 'w01', toKey: 'w07', side: 'below', length: 6 },
      { fromKey: 'w08', toKey: 'w13', side: 'above', length: 6 },
    ]);
  });

  // @spec RPT-SIGNAL-002
  it('does not count a point equal to the median as a crossing', () => {
    // Sides: below, (median), below, above, below, above, below, above, below, above, above.
    const result = runChartSignals(series([10, 50, 20, 60, 30, 70, 40, 80, 45, 90, 95]), OPTIONS);
    expect(result.median).toBe(50);
    expect(result.usefulCount).toBe(10);
    expect(result.crossings).toBe(7);
  });
});

describe('shift rule', () => {
  // @spec RPT-SIGNAL-003
  it('reports every run of six or more useful points on one side, with first and last keys, side and length', () => {
    expect(runChartSignals(ASCENDING_12, OPTIONS).shifts).toEqual([
      { fromKey: 'w01', toKey: 'w06', side: 'below', length: 6 },
      { fromKey: 'w07', toKey: 'w12', side: 'above', length: 6 },
    ]);
    const seven = runChartSignals(series([1, 2, 3, 4, 5, 6, 7, 20, 21, 22, 23, 24, 25, 26]), OPTIONS);
    expect(seven.median).toBe(13.5);
    expect(seven.shifts).toEqual([
      { fromKey: 'w01', toKey: 'w07', side: 'below', length: 7 },
      { fromKey: 'w08', toKey: 'w14', side: 'above', length: 7 },
    ]);
  });

  // @spec RPT-SIGNAL-003
  it('reports no shift for runs of five', () => {
    const result = runChartSignals(series([1, 2, 3, 4, 5, 10, 9, 8, 7, 6]), OPTIONS);
    expect(result.median).toBe(5.5);
    expect(result.shifts).toEqual([]);
  });

  // @spec RPT-SIGNAL-003
  it('reports a shift that ends at the latest useful point', () => {
    // Sides: below x2, above, below x5, above x6.
    const result = runChartSignals(series([1, 2, 10, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16]), OPTIONS);
    expect(result.median).toBe(8.5);
    expect(result.shifts).toEqual([{ fromKey: 'w09', toKey: 'w14', side: 'above', length: 6 }]);
  });
});

describe('crossings rule', () => {
  // @spec RPT-SIGNAL-004
  it('counts the changes of side between consecutive useful points', () => {
    expect(runChartSignals(ASCENDING_12, OPTIONS).crossings).toBe(1);
    expect(runChartSignals(series([1, 9, 2, 8, 3, 7, 4, 6, 1, 9, 2, 8]), OPTIONS).crossings).toBe(11);
    expect(runChartSignals(series([1, 1, 9, 9, 1, 1, 9, 9, 1, 1, 9, 9]), OPTIONS).crossings).toBe(5);
  });

  // @spec RPT-SIGNAL-004
  it('sets crossingsSignal only when the crossings are below the critical value for the useful count', () => {
    // Ten useful points: the critical value is 2.
    const atLimit = runChartSignals(series([1, 2, 3, 11, 12, 13, 14, 15, 4, 5]), OPTIONS);
    expect(atLimit).toEqual(expect.objectContaining({ median: 8, usefulCount: 10, crossings: 2, minCrossings: 2, crossingsSignal: false }));
    const below = runChartSignals(series([1, 2, 3, 4, 5, 11, 12, 13, 14, 15]), OPTIONS);
    expect(below).toEqual(expect.objectContaining({ usefulCount: 10, crossings: 1, minCrossings: 2, crossingsSignal: true }));
  });

  // @spec RPT-SIGNAL-004
  it('reads the critical value by the number of useful points, not of points', () => {
    // Thirteen points, one equal to the median: twelve useful, critical value 3, one crossing.
    const result = runChartSignals(MEDIAN_IN_RUN, OPTIONS);
    expect(result).toEqual(expect.objectContaining({ usefulCount: 12, minCrossings: 3, crossings: 1, crossingsSignal: true }));
  });
});

describe('the crossings critical-value table', () => {
  // @spec RPT-SIGNAL-005, RPT-SIGNAL-004
  it('holds every row of the published table, n = 10 to 100', () => {
    for (let n = 10; n <= 100; n += 1) {
      expect(CROSSINGS_CRITICAL_VALUES[n], `n = ${n}`).toBe(SOURCE_TABLE[n]);
    }
    expect(Object.keys(CROSSINGS_CRITICAL_VALUES).map(Number).sort((a, b) => a - b)).toEqual(Object.keys(SOURCE_TABLE).map(Number));
  });

  // @spec RPT-SIGNAL-005
  it('matches the definition the source gives, qbinom(0.05, n - 1, 0.5), on every row', () => {
    for (let n = 10; n <= 100; n += 1) expect(qbinomHalf(0.05, n - 1), `n = ${n}`).toBe(SOURCE_TABLE[n]);
  });

  // @spec RPT-SIGNAL-005, RPT-SIGNAL-004
  it('is the table runChartSignals reads its minCrossings from, for every useful count from 10 to 100', () => {
    for (let n = 10; n <= 100; n += 1) {
      const result = runChartSignals(seriesWithUseful(n), OPTIONS);
      expect(result.usefulCount, `n = ${n}`).toBe(n);
      expect(result.minCrossings, `n = ${n}`).toBe(SOURCE_TABLE[n]);
      expect(result.crossingsSignal, `n = ${n}`).toBe(result.crossings < SOURCE_TABLE[n]);
    }
  });
});

describe('not enough points', () => {
  // @spec RPT-SIGNAL-006
  it('returns insufficient_points with no signal below 10 non-empty buckets, still giving the median', () => {
    // Nine non-empty points among twelve buckets, with a single crossing that would signal at 10.
    const result = runChartSignals(series([1, 2, null, 3, 4, 10, null, 11, 12, 13, null, 14]), OPTIONS);
    expect(result.status).toBe('insufficient_points');
    expect(result.shifts).toEqual([]);
    expect(result.crossingsSignal).toBe(false);
    expect(result.median).toBe(10);
    expect(result.usefulCount).toBe(8);
  });

  // @spec RPT-SIGNAL-006
  it('computes the signals from exactly 10 non-empty buckets', () => {
    const result = runChartSignals(series([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, null]), OPTIONS);
    expect(result.status).toBe('ok');
    expect(result).toEqual(expect.objectContaining({ usefulCount: 10, crossings: 1, minCrossings: 2, crossingsSignal: true }));
  });
});

describe('outside the published table', () => {
  // @spec RPT-SIGNAL-004, RPT-SIGNAL-006
  it('treats fewer than 10 useful points as insufficient even with 10 or more non-empty buckets', () => {
    // Eleven non-empty points, three equal to the median 5: eight useful.
    const result = runChartSignals(series([1, 2, 3, 4, 5, 5, 5, 6, 7, 8, 9]), OPTIONS);
    expect(result).toEqual(expect.objectContaining({ median: 5, usefulCount: 8, shifts: [], crossingsSignal: false, status: 'insufficient_points' }));
  });

  // @spec RPT-SIGNAL-004
  it('reads minCrossings past 100 useful points from the source definition, qbinom(0.05, n - 1, 0.5)', () => {
    for (const n of [101, 120, 156]) {
      const result = runChartSignals(seriesWithUseful(n), OPTIONS);
      expect(result.usefulCount, `n = ${n}`).toBe(n);
      expect(result.minCrossings, `n = ${n}`).toBe(qbinomHalf(0.05, n - 1));
    }
  });
});
