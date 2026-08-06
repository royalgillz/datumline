// Rating agreement functions in the shared domain module
// (src/domain/statistics.js): exactAgreement(pairs), withinOneAgreement(pairs),
// weightedKappa(pairs, { categories, weights: "quadratic" }), kappaBand(value)
// and the frozen KAPPA_BANDS.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Statistics functions; The MetricValue contract: kappa interpretation
// bands; Decisions & Alternatives: Agreement statistics) and decision G115 of
// docs/research/slice5/decisions-5.md (statistics.js owns KAPPA_BANDS and
// kappaBand; a band is judged on the value rounded to two decimals, the
// shown value, so 0.00 is "slight" and only negative values are "poor";
// values.js imports kappaBand and keeps no copy of its own).
//
// Contract the tests fix where the design leaves the shape open:
//   - a pair is a two-element array [submitted, validated]; a rating is an
//     integer 1 to 5 or "na";
//   - exactAgreement and withinOneAgreement return exactly
//     { value, numerator, denominator, n }, with `value` the fraction
//     numerator / denominator (0 to 1, the MetricValue turns it into a
//     percentage), `n` equal to the denominator, and `value` null with zero
//     counts when there is nothing to compare;
//   - withinOneAgreement counts only numeric pairs (both ratings 1 to 5), so
//     a pair with "na" on either side is in neither count;
//   - weightedKappa returns exactly { value, n, reason }, `reason` null when
//     a value is computed;
//   - kappaBand returns the band label ("poor", "slight", "fair",
//     "moderate", "substantial", "almost perfect").
//
// Hand computations. Quadratic weighted kappa is 1 - Do / De, with Do the
// mean squared difference over the pairs and De the mean squared difference
// over every (submitted_i, validated_j) combination (the (k - 1)^2 weight
// normalisation cancels). Equivalently 2 cov(a, b) / (var a + var b +
// (mean a - mean b)^2) with population moments.
//
// STAIRS (20 pairs): (1,1) x2, (1,2) x2, (2,2) x2, (2,3) x2, (3,3) x2,
// (3,4) x2, (4,4) x2, (4,5) x2, (5,5) x2, (5,4) x2.
//   submitted: 1..5 four times each, mean 3, var 2;
//   validated: 1 x2, 2 x4, 3 x4, 4 x6, 5 x4, mean 66/20 = 3.3,
//     E[b^2] = 250/20 = 12.5, var 12.5 - 10.89 = 1.61;
//   E[ab] = 2 (1+2+4+6+9+12+16+20+25+20) / 20 = 11.5, cov 11.5 - 9.9 = 1.6;
//   kappa = 3.2 / (2 + 1.61 + 0.09) = 3.2 / 3.7 = 32/37 = 0.8649 ("0.86").
//   Exact agreement 10 of 20; within one 20 of 20. Unweighted kappa would
//   be (0.5 - 0.2) / 0.8 = 0.375, so the value also proves the weights.
// SWAPPED (20 pairs): (1,2) x10, (2,1) x10. Means 1.5 and 1.5, variances
//   0.25 and 0.25, cov 2 - 2.25 = -0.25: kappa = -0.5 / 0.5 = -1.
// FLAT (20 pairs): (3,3) x20. Every combination agrees, so the expected
//   disagreement is zero: no_variation.
//
// Vitest project 'server' (node environment).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as statistics from '../../src/domain/statistics.js';
import { exactAgreement, KAPPA_BANDS, kappaBand, weightedKappa, withinOneAgreement } from '../../src/domain/statistics.js';

const CATEGORIES = Object.freeze([1, 2, 3, 4, 5]);
const QUADRATIC = Object.freeze({ categories: CATEGORIES, weights: 'quadratic' });

const repeat = (pair, times) => Array.from({ length: times }, () => [...pair]);

function frozenPairs(pairs) {
  return Object.freeze(pairs.map((pair) => Object.freeze(pair)));
}

const STAIRS = frozenPairs([
  ...repeat([1, 1], 2),
  ...repeat([1, 2], 2),
  ...repeat([2, 2], 2),
  ...repeat([2, 3], 2),
  ...repeat([3, 3], 2),
  ...repeat([3, 4], 2),
  ...repeat([4, 4], 2),
  ...repeat([4, 5], 2),
  ...repeat([5, 5], 2),
  ...repeat([5, 4], 2),
]);
const SWAPPED = frozenPairs([...repeat([1, 2], 10), ...repeat([2, 1], 10)]);
const FLAT = frozenPairs(repeat([3, 3], 20));

const sourceOf = (rel) => readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..', rel), 'utf8');

describe('the statistics module holds the agreement functions', () => {
  // @spec DATA-DOMAIN-019, RPT-AGREE-009
  it('exports exactAgreement, withinOneAgreement, weightedKappa and kappaBand beside runChartSignals, importing no package', () => {
    for (const name of ['exactAgreement', 'withinOneAgreement', 'weightedKappa', 'kappaBand', 'runChartSignals']) {
      expect(typeof statistics[name], name).toBe('function');
    }
    const source = sourceOf('src/domain/statistics.js');
    const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const specifier of specifiers) expect(specifier.startsWith('./'), specifier).toBe(true);
  });

  // @spec DATA-DOMAIN-019
  it('leaves the snippet placeholder expansion and the MRN-like digit-run check in snippets.js', async () => {
    const snippets = await import('../../src/domain/snippets.js');
    expect(typeof snippets.renderSnippet).toBe('function');
    expect(typeof snippets.findMrnLikeText).toBe('function');
    expect(statistics.renderSnippet).toBeUndefined();
    expect(statistics.findMrnLikeText).toBeUndefined();
  });

  // @spec RPT-AGREE-009
  it('is pure: the same pairs give the same result and are never changed', () => {
    expect(exactAgreement(STAIRS)).toEqual(exactAgreement(STAIRS));
    expect(withinOneAgreement(STAIRS)).toEqual(withinOneAgreement(STAIRS));
    expect(weightedKappa(STAIRS, QUADRATIC)).toEqual(weightedKappa(STAIRS, QUADRATIC));
    expect(STAIRS).toHaveLength(20);
    expect(STAIRS[2]).toEqual([1, 2]);
  });
});

describe('exactAgreement', () => {
  // @spec RPT-AGREE-009
  it('returns exactly value, numerator, denominator and n: equal pairs over pairs', () => {
    const result = exactAgreement(STAIRS);
    expect(Object.keys(result).sort()).toEqual(['denominator', 'n', 'numerator', 'value']);
    expect(result).toEqual({ value: 0.5, numerator: 10, denominator: 20, n: 20 });
  });

  // @spec RPT-AGREE-009
  it('counts "na" as its own value: na against na agrees, na against a number differs', () => {
    const pairs = frozenPairs([['na', 'na'], ['na', 3], [4, 'na'], [2, 2]]);
    expect(exactAgreement(pairs)).toEqual({ value: 0.5, numerator: 2, denominator: 4, n: 4 });
  });

  // @spec RPT-AGREE-009
  it('returns a null value for no pairs', () => {
    expect(exactAgreement([])).toEqual({ value: null, numerator: 0, denominator: 0, n: 0 });
  });
});

describe('withinOneAgreement', () => {
  // @spec RPT-AGREE-009
  it('returns numeric pairs differing by at most 1 over numeric pairs', () => {
    expect(withinOneAgreement(STAIRS)).toEqual({ value: 1, numerator: 20, denominator: 20, n: 20 });
    // (1,3) and (5,1) differ by 2 and 4; (2,3), (4,4) and (5,4) are within one.
    const pairs = frozenPairs([[1, 3], [5, 1], [2, 3], [4, 4], [5, 4]]);
    expect(withinOneAgreement(pairs)).toEqual({ value: 0.6, numerator: 3, denominator: 5, n: 5 });
  });

  // @spec RPT-AGREE-009
  it('leaves out pairs with "na" on either side', () => {
    const pairs = frozenPairs([['na', 'na'], ['na', 1], [5, 'na'], [3, 4], [1, 3]]);
    expect(withinOneAgreement(pairs)).toEqual({ value: 0.5, numerator: 1, denominator: 2, n: 2 });
  });

  // @spec RPT-AGREE-009
  it('returns a null value when no pair is numeric', () => {
    expect(withinOneAgreement([])).toEqual({ value: null, numerator: 0, denominator: 0, n: 0 });
    expect(withinOneAgreement(frozenPairs([['na', 'na'], ['na', 2]]))).toEqual({ value: null, numerator: 0, denominator: 0, n: 0 });
  });
});

describe('weightedKappa', () => {
  // @spec RPT-AGREE-009
  it('returns exactly value, n and reason: the quadratic weighted kappa of the hand-computed STAIRS set is 32/37', () => {
    const result = weightedKappa(STAIRS, QUADRATIC);
    expect(Object.keys(result).sort()).toEqual(['n', 'reason', 'value']);
    expect(result.value).toBeCloseTo(32 / 37, 12);
    expect(result.n).toBe(20);
    expect(result.reason).toBeNull();
  });

  // @spec RPT-AGREE-009
  it('is -1 for systematic disagreement on the SWAPPED set', () => {
    const result = weightedKappa(SWAPPED, QUADRATIC);
    expect(result.value).toBeCloseTo(-1, 12);
    expect(result).toMatchObject({ n: 20, reason: null });
  });

  // @spec RPT-AGREE-009
  it('is 1 for perfect agreement that varies across the categories', () => {
    const pairs = frozenPairs(CATEGORIES.flatMap((r) => repeat([r, r], 4)));
    const result = weightedKappa(pairs, QUADRATIC);
    expect(result.value).toBeCloseTo(1, 12);
    expect(result).toMatchObject({ n: 20, reason: null });
  });

  // @spec RPT-AGREE-009
  it('penalises a distant disagreement more than a near one (quadratic weights)', () => {
    // Same as STAIRS except one (5,5) becomes (5,1) or (5,4): the farther
    // miss must lower kappa more.
    const near = frozenPairs([...STAIRS.slice(0, 16), [5, 5], [5, 4], [5, 4], [5, 4]]);
    const far = frozenPairs([...STAIRS.slice(0, 16), [5, 5], [5, 1], [5, 4], [5, 4]]);
    expect(weightedKappa(far, QUADRATIC).value).toBeLessThan(weightedKappa(near, QUADRATIC).value);
  });

  // @spec RPT-AGREE-009
  it('returns a null value with reason small_sample below 20 pairs', () => {
    expect(weightedKappa(STAIRS.slice(0, 19), QUADRATIC)).toEqual({ value: null, n: 19, reason: 'small_sample' });
    expect(weightedKappa([], QUADRATIC)).toEqual({ value: null, n: 0, reason: 'small_sample' });
  });

  // @spec RPT-AGREE-009
  it('returns a null value with reason no_variation when the expected disagreement is zero', () => {
    expect(weightedKappa(FLAT, QUADRATIC)).toEqual({ value: null, n: 20, reason: 'no_variation' });
  });
});

describe('kappaBand and KAPPA_BANDS', () => {
  // @spec RPT-VALUE-029
  it('holds the six Landis and Koch bands as frozen constants', () => {
    expect(Object.isFrozen(KAPPA_BANDS)).toBe(true);
    const text = JSON.stringify(KAPPA_BANDS);
    for (const label of ['poor', 'slight', 'fair', 'moderate', 'substantial', 'almost perfect']) expect(text).toContain(`"${label}"`);
  });

  // @spec RPT-VALUE-029, RPT-AGREE-009
  it.each([
    [-1, 'poor'],
    [-0.01, 'poor'],
    [0, 'slight'],
    [0.2, 'slight'],
    [0.21, 'fair'],
    [0.4, 'fair'],
    [0.41, 'moderate'],
    [0.6, 'moderate'],
    [0.61, 'substantial'],
    [0.8, 'substantial'],
    [0.81, 'almost perfect'],
    [1, 'almost perfect'],
  ])('puts %s in the band "%s"', (value, band) => {
    expect(kappaBand(value)).toBe(band);
  });

  // 0.205 is stored as 0.20499999... in binary, so it shows as "0.20" and
  // must take the band of the shown value.
  // @spec RPT-VALUE-029
  it('judges a value between two edges by its two-decimal shown value', () => {
    expect((0.205).toFixed(2)).toBe('0.20');
    expect(kappaBand(0.205)).toBe('slight');
    expect(kappaBand(0.206)).toBe('fair');
    expect(kappaBand(0.8049)).toBe('substantial');
    expect(kappaBand(0.806)).toBe('almost perfect');
    expect(kappaBand(32 / 37)).toBe('almost perfect');
  });

  // @spec RPT-VALUE-029
  it('is the only copy: values.js imports kappaBand from statistics.js and defines no bands of its own', () => {
    const source = sourceOf('src/domain/metrics/values.js');
    expect(source).toMatch(/import\s*\{[^}]*\bkappaBand\b[^}]*\}\s*from\s*['"]\.\.\/statistics\.js['"]/);
    expect(source).not.toMatch(/function\s+kappaBand\b/);
    expect(source).not.toMatch(/\bKAPPA_BANDS\s*=/);
  });
});
