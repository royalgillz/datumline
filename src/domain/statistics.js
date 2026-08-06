// The pure statistics reporting uses (reporting design: Statistics functions;
// Charts, Run-chart signals). Each function takes plain values, never records.
// The rating agreement functions and the kappa bands serve the review
// family (Ratings changed in review) and, later, calibration and AI agreement.

/**
 * Lower prediction limit for the number of median crossings by the number of
 * useful observations, n = 10 to 100: Anhoej J, Olesen AV, Run charts
 * revisited, PLoS ONE 2014;9(11):e113825, Table 1 (qbinom(0.05, n - 1, 0.5)).
 */
// @spec RPT-SIGNAL-004, RPT-SIGNAL-005
export const CROSSINGS_CRITICAL_VALUES = Object.freeze({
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

/** The source's definition, qbinom(0.05, n - 1, 0.5), computed exactly: used only past the table's last row. */
function crossingsLimitBeyondTable(n) {
  const trials = n - 1;
  const total = 2n ** BigInt(trials);
  let choose = 1n;
  let cumulative = 0n;
  for (let x = 0; x <= trials; x += 1) {
    if (x > 0) choose = (choose * BigInt(trials - x + 1)) / BigInt(x);
    cumulative += choose;
    if (cumulative * 20n >= total) return x;
  }
  return trials;
}

function medianOf(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The median line and the shift and crossings rules over ordered `{ key,
 * value }` points (`value` null for an empty bucket). Below `minPoints`
 * non-empty points, or `minPoints` useful ones (the crossings table starts
 * there), `status` is `insufficient_points` and no signal is computed.
 */
// @spec RPT-SIGNAL-001, RPT-SIGNAL-002, RPT-SIGNAL-003, RPT-SIGNAL-004, RPT-SIGNAL-006, DATA-DOMAIN-019
export function runChartSignals(points, { minPoints = 10, shiftLength = 6 } = {}) {
  const filled = points.filter((p) => p.value !== null && p.value !== undefined && Number.isFinite(p.value));
  const median = medianOf(filled.map((p) => p.value));
  const useful = filled.filter((p) => p.value !== median).map((p) => ({ key: p.key, side: p.value > median ? 'above' : 'below' }));

  const shifts = [];
  let crossings = 0;
  let runStart = 0;
  for (let i = 1; i <= useful.length; i += 1) {
    if (i < useful.length && useful[i].side === useful[i - 1].side) continue;
    if (i < useful.length) crossings += 1;
    const length = i - runStart;
    if (length >= shiftLength) shifts.push({ fromKey: useful[runStart].key, toKey: useful[i - 1].key, side: useful[runStart].side, length });
    runStart = i;
  }

  const usefulCount = useful.length;
  if (filled.length < minPoints || usefulCount < minPoints) {
    return { median, usefulCount, shifts: [], crossings, minCrossings: null, crossingsSignal: false, status: 'insufficient_points' };
  }
  const minCrossings = CROSSINGS_CRITICAL_VALUES[usefulCount] ?? crossingsLimitBeyondTable(usefulCount);
  return { median, usefulCount, shifts, crossings, minCrossings, crossingsSignal: crossings < minCrossings, status: 'ok' };
}

/**
 * Exact agreement over `[submitted, validated]` pairs: equal pairs over pairs,
 * `"na"` counting as its own value. `value` is a fraction from 0 to 1.
 */
// @spec RPT-AGREE-009, DATA-DOMAIN-019
export function exactAgreement(pairs) {
  return agreementOf(pairs, () => true, ([a, b]) => a === b);
}

const isRating = (value) => typeof value === 'number' && Number.isFinite(value);

/** Within-1 agreement over the numeric pairs only: a pair with `"na"` is in neither count. */
// @spec RPT-AGREE-009
export function withinOneAgreement(pairs) {
  return agreementOf(pairs, ([a, b]) => isRating(a) && isRating(b), ([a, b]) => Math.abs(a - b) <= 1);
}

function agreementOf(pairs, counts, agrees) {
  let numerator = 0;
  let denominator = 0;
  for (const pair of pairs ?? []) {
    if (!counts(pair)) continue;
    denominator += 1;
    if (agrees(pair)) numerator += 1;
  }
  return { value: denominator > 0 ? numerator / denominator : null, numerator, denominator, n: denominator };
}

/** Kappa is unstable on few pairs: below this many its value is null. */
export const KAPPA_MIN_PAIRS = 20;

/**
 * Cohen's kappa with quadratic disagreement weights over the ordered
 * `categories`: 1 minus observed over expected disagreement. Pairs with a
 * value outside the categories are left out.
 */
// @spec RPT-AGREE-009
export function weightedKappa(pairs, { categories, weights = 'quadratic' } = {}) {
  if (weights !== 'quadratic') throw new Error(`Unsupported kappa weights: ${weights}`);
  const index = new Map(categories.map((c, i) => [c, i]));
  const coded = (pairs ?? []).filter(([a, b]) => index.has(a) && index.has(b)).map(([a, b]) => [index.get(a), index.get(b)]);
  const n = coded.length;
  if (n < KAPPA_MIN_PAIRS) return { value: null, n, reason: 'small_sample' };
  const k = categories.length;
  const weight = (i, j) => ((i - j) ** 2) / ((k - 1) ** 2 || 1);
  const rowTotals = new Array(k).fill(0);
  const colTotals = new Array(k).fill(0);
  let observed = 0;
  for (const [i, j] of coded) {
    rowTotals[i] += 1;
    colTotals[j] += 1;
    observed += weight(i, j);
  }
  observed /= n;
  let expected = 0;
  for (let i = 0; i < k; i += 1) {
    for (let j = 0; j < k; j += 1) expected += weight(i, j) * rowTotals[i] * colTotals[j];
  }
  expected /= n * n;
  if (expected === 0) return { value: null, n, reason: 'no_variation' };
  return { value: 1 - observed / expected, n, reason: null };
}

/** Landis and Koch kappa bands: each label with its inclusive upper bound on the two-decimal shown value. */
// @spec RPT-VALUE-029
export const KAPPA_BANDS = Object.freeze([
  Object.freeze({ upTo: -0.01, label: 'poor' }),
  Object.freeze({ upTo: 0.2, label: 'slight' }),
  Object.freeze({ upTo: 0.4, label: 'fair' }),
  Object.freeze({ upTo: 0.6, label: 'moderate' }),
  Object.freeze({ upTo: 0.8, label: 'substantial' }),
  Object.freeze({ upTo: 1, label: 'almost perfect' }),
]);

/** The band label of a kappa value, judged on the value as shown (`toFixed(2)`), so 0.00 is slight and 0.205 (shown 0.20) is slight. */
// @spec RPT-VALUE-029, RPT-AGREE-009
export function kappaBand(value) {
  const shown = Number(value.toFixed(2));
  return KAPPA_BANDS.find(({ upTo }) => shown <= upTo)?.label ?? 'almost perfect';
}
