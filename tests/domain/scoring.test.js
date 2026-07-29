// EVAL's weighted scoring in the shared domain module (src/domain/scoring.js):
// `computeWeightedScore(rubrics, results)`.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Scoring form:
// "N/A removes a rubric's weight from both numerator and denominator; the
// score is rounded to one decimal. When no weight applies (no rubric rated 1
// to 5), `computeWeightedScore` returns a null score, never 0") and from the
// record shape there (`results` keyed by rubric code; `rating` is an integer
// 1 to 5, `"na"`, or null for unrated). Module contract: data-platform design,
// Module Map (slice 2), shared domain module files (`scoring.js`:
// `computeWeightedScore`, owner EVAL, sub-slice 2c).
//
// Characterization port (data-platform design, Shared Domain Module, P-35) of
// the 8 Phase-1 tests in docs/reference/phase1-libs/tests/scoring.test.js
// (describe "computeWeightedScore"). The port adapts inputs to the contract
// (integer ratings instead of digit strings, "na" instead of "NA", null or a
// missing result instead of "" for unrated) and keeps every expected value
// and the `{ score, scoredCount, applicable }` result shape, except where the
// EVAL design deliberately changes the behavior: the cases in which no weight
// applies return a null score instead of 0 (Phase-1 "returns zero when
// nothing is rated", "returns zero when every rated rubric is N/A" and the
// zero half of "treats a missing weight as zero"). Each such test names the
// EVAL design.
//
// Not asserted, because no design or spec fixes it: the rounding of an exact
// half (x.x5), the result for ratings outside 1 to 5 or of a non-integer type,
// and the result when a rubric has a weight outside MDATA's 1 to 100.
//
// Test data only: rubric codes and weights are made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { classifyScore } from '../../src/domain/classification.js';
import { computeWeightedScore } from '../../src/domain/scoring.js';

const RUBRICS = Object.freeze([
  Object.freeze({ code: 'L1', weight: 50 }),
  Object.freeze({ code: 'L2', weight: 30 }),
  Object.freeze({ code: 'L3', weight: 20 }),
]);

describe('computeWeightedScore (Phase-1 port)', () => {
  // @spec EVAL-FORM-014, DATA-DOMAIN-011
  it('returns a null score when nothing is rated (EVAL design: null, never 0; Phase-1 expected 0)', () => {
    expect(computeWeightedScore(RUBRICS, {})).toEqual({ score: null, scoredCount: 0, applicable: 0 });
  });

  // @spec EVAL-FORM-009, DATA-DOMAIN-011
  it('scores a fully rated set of 5s as 100', () => {
    const results = { L1: { rating: 5 }, L2: { rating: 5 }, L3: { rating: 5 } };
    expect(computeWeightedScore(RUBRICS, results).score).toBe(100);
  });

  // @spec EVAL-FORM-009, DATA-DOMAIN-011
  it('applies rubric weights rather than a flat average', () => {
    // L1 (50) at 5/5, L2 and L3 at 1/5: 50 + 6 + 4 = 60.
    const results = { L1: { rating: 5 }, L2: { rating: 1 }, L3: { rating: 1 } };
    expect(computeWeightedScore(RUBRICS, results).score).toBe(60);
  });

  // @spec EVAL-FORM-009, DATA-DOMAIN-011
  it('excludes N/A rubrics from the denominator', () => {
    // L1 N/A; the remaining 50 of weight applies, both at 5/5: 100.
    const results = { L1: { rating: 'na' }, L2: { rating: 5 }, L3: { rating: 5 } };
    const result = computeWeightedScore(RUBRICS, results);
    expect(result.score).toBe(100);
    expect(result.applicable).toBe(50);
    expect(result.scoredCount).toBe(3);
  });

  // @spec EVAL-FORM-009, DATA-DOMAIN-011
  it('does not count unrated rubrics as scored', () => {
    const results = { L1: { rating: 5 }, L2: { rating: null } };
    const result = computeWeightedScore(RUBRICS, results);
    expect(result.scoredCount).toBe(1);
    expect(result.applicable).toBe(50);
    expect(result.score).toBe(100);
  });

  // @spec EVAL-FORM-014, DATA-DOMAIN-011
  it('returns a null score when every rated rubric is N/A (EVAL design: null, never 0; Phase-1 expected 0)', () => {
    const results = { L1: { rating: 'na' }, L2: { rating: 'na' }, L3: { rating: 'na' } };
    const result = computeWeightedScore(RUBRICS, results);
    expect(result.score).toBeNull();
    expect(result.score).not.toBe(0);
    expect(result.applicable).toBe(0);
    expect(result.scoredCount).toBe(3);
  });

  // @spec EVAL-FORM-009, DATA-DOMAIN-011
  it('rounds to one decimal place', () => {
    // A single rubric at 4/5 of weight 7: 80.
    expect(computeWeightedScore([{ code: 'L1', weight: 7 }], { L1: { rating: 4 } }).score).toBe(80);
    // (13 * 4/5 + 7 * 3/5) / 20 = 0.73: 73.
    const mixed = computeWeightedScore(
      [{ code: 'L1', weight: 13 }, { code: 'L2', weight: 7 }],
      { L1: { rating: 4 }, L2: { rating: 3 } },
    );
    expect(mixed.score).toBe(73);
  });

  // @spec EVAL-FORM-014, DATA-DOMAIN-011
  it('treats a missing weight as zero and returns a null score when no weight applies (EVAL design; Phase-1 expected 0)', () => {
    const result = computeWeightedScore([{ code: 'L1' }], { L1: { rating: 5 } });
    expect(result.applicable).toBe(0);
    expect(result.score).toBeNull();
  });
});

describe('computeWeightedScore (EVAL design)', () => {
  // @spec EVAL-FORM-009
  it('removes an N/A weight from numerator and denominator: 50/30/20 rated 5, 3, N/A gives 85.0', () => {
    // (50 * 5/5 + 30 * 3/5) / (50 + 30) = 68 / 80 = 0.85.
    const results = { L1: { rating: 5 }, L2: { rating: 3 }, L3: { rating: 'na' } };
    expect(computeWeightedScore(RUBRICS, results)).toEqual({ score: 85, scoredCount: 3, applicable: 80 });
  });

  // @spec EVAL-FORM-009
  it('scores 50/30/20 rated 5, 3 and 1 as 72 when nothing is N/A', () => {
    // 50 + 18 + 4 = 72 over the full 100: the N/A case above differs only by L3.
    const results = { L1: { rating: 5 }, L2: { rating: 3 }, L3: { rating: 1 } };
    expect(computeWeightedScore(RUBRICS, results).score).toBe(72);
  });

  // @spec EVAL-FORM-009
  it('rounds a score with N/A removed to one decimal: 30/30/40 rated 5, N/A, 4 gives 88.6', () => {
    // (30 * 5/5 + 40 * 4/5) / (30 + 40) = 62 / 70 = 0.885714...
    const rubrics = [{ code: 'L1', weight: 30 }, { code: 'L2', weight: 30 }, { code: 'L3', weight: 40 }];
    const results = { L1: { rating: 5 }, L2: { rating: 'na' }, L3: { rating: 4 } };
    const result = computeWeightedScore(rubrics, results);
    expect(result.score).toBe(88.6);
    expect(result.applicable).toBe(70);
  });

  // @spec EVAL-FORM-009
  it('rounds 33/33/34 rated 5, 4, 4 to 86.6', () => {
    // 33 + 26.4 + 27.2 = 86.6.
    const rubrics = [{ code: 'L1', weight: 33 }, { code: 'L2', weight: 33 }, { code: 'L3', weight: 34 }];
    const results = { L1: { rating: 5 }, L2: { rating: 4 }, L3: { rating: 4 } };
    expect(computeWeightedScore(rubrics, results).score).toBe(86.6);
  });

  // @spec EVAL-FORM-014
  it('returns a null score when no rubric is passed', () => {
    expect(computeWeightedScore([], {})).toEqual({ score: null, scoredCount: 0, applicable: 0 });
  });

  // @spec EVAL-FORM-014
  it('returns a null score when the rubrics are a mix of N/A and unrated, none rated 1 to 5', () => {
    const results = { L1: { rating: 'na' }, L2: { rating: null } };
    const result = computeWeightedScore(RUBRICS, results);
    expect(result.score).toBeNull();
    expect(result.scoredCount).toBe(1);
    expect(result.applicable).toBe(0);
  });

  // @spec EVAL-FORM-009, EVAL-FORM-014
  it('does not modify its inputs', () => {
    const results = Object.freeze({
      L1: Object.freeze({ rating: 5 }),
      L2: Object.freeze({ rating: 3 }),
      L3: Object.freeze({ rating: 'na' }),
    });
    expect(computeWeightedScore(RUBRICS, results).score).toBe(85);
    expect(RUBRICS.map((r) => r.code)).toEqual(['L1', 'L2', 'L3']);
    expect(Object.keys(results)).toEqual(['L1', 'L2', 'L3']);
  });
});

describe('score to classification (EVAL-FORM-016)', () => {
  const BANDS = Object.freeze([
    Object.freeze({ key: 'meets_standard', minScore: 85 }),
    Object.freeze({ key: 'medium', minScore: 75 }),
    Object.freeze({ key: 'high', minScore: 65 }),
    Object.freeze({ key: 'critical', minScore: 0 }),
  ]);

  // The null score of an all-N/A form reaches MDATA's classifyScore unchanged
  // and gives no classification ("Not classified"), never critical (EVAL
  // design, Scoring form; MDATA design, Program).
  // @spec EVAL-FORM-016, EVAL-FORM-014, MDATA-BAND-010
  it('passes a null score to classifyScore unchanged and gets no classification', () => {
    const allNa = computeWeightedScore(RUBRICS, { L1: { rating: 'na' }, L2: { rating: 'na' }, L3: { rating: 'na' } });
    expect(allNa.score).toBeNull();
    expect(classifyScore(BANDS, allNa.score)).toBeNull();
    const none = computeWeightedScore(RUBRICS, {});
    expect(classifyScore(BANDS, none.score)).toBeNull();
  });

  // @spec EVAL-FORM-016
  it('classifies a real score from the same functions by its band', () => {
    const result = computeWeightedScore(RUBRICS, { L1: { rating: 5 }, L2: { rating: 3 }, L3: { rating: 'na' } });
    expect(result.score).toBe(85);
    expect(classifyScore(BANDS, result.score)).toBe('meets_standard');
    const low = computeWeightedScore(RUBRICS, { L1: { rating: 1 }, L2: { rating: 1 }, L3: { rating: 1 } });
    expect(low.score).toBe(20);
    expect(classifyScore(BANDS, low.score)).toBe('critical');
  });
});
