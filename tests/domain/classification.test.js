// MDATA's score classification in the shared domain module
// (src/domain/classification.js): `classifyScore(bands, score)` and
// `isHighOrCritical(key)`.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Data Model, Program: `classificationBands` is `[{ key, minScore }]`, four
// bands `meets_standard`, `medium`, `high`, `critical`, default 85, 75, 65, 0;
// "The score maps to the highest band whose `minScore` is at or below it";
// labels, colors and tones are UI's, keyed by `key`, and never stored.
// classifyScore checks the bands first and throws an Error naming the problem
// for bands the band rules reject (missing or empty, not the four keys in
// order, a minScore that is not an integer, out of range or not strictly
// descending, or critical not 0), whatever the score; for valid bands a null,
// missing or non-finite score returns null ("Not classified"), never treated
// as 0 (Program, and the Decisions row "classifyScore input contract"). EVAL
// stores `scoreClassification` as a band key (evaluation-workflow design,
// record fields). Module contract: data-platform design, Module Map (slice 2),
// shared domain module files (`classification.js`: `classifyScore`, owner
// MDATA, sub-slice 2c).
//
// Characterization port (data-platform design, Shared Domain Module, P-35) of
// the 7 Phase-1 tests in docs/reference/phase1-libs/tests/scoring.test.js
// (describe "classifyScore"). MDATA replaces the Phase-1 contract: bands are
// `{ key, minScore }` instead of `{ key, label, min }`, the top key is
// `meets_standard` instead of `meets`, and the function returns the band key
// instead of the threshold object. Four tests are rewritten against that
// contract with every expected tier kept. Three are changed, naming the MDATA
// design (Program, "classifyScore input contract" Decisions row):
//   - "falls back to the default set for empty or invalid thresholds": empty
//     or invalid bands now throw an Error (MDATA-BAND-009); there is no
//     default-band fallback.
//   - "coerces non-numeric scores to zero": a null, missing or non-numeric
//     score now returns null (MDATA-BAND-010), never critical.
//   - the unordered-bands case ("picks the highest band whatever the order"):
//     bands out of the stored order now throw (MDATA-BAND-009) instead of
//     being sorted.
//
// isHighOrCritical (Phase-1 describe "isHighOrCritical") is ported against the
// MDATA design's key argument (MDATA-BAND-011, "isHighOrCritical location"
// Decisions row), with every expected value kept for the matching keys.
//
// A finite score below 0 or above 100 with valid bands throws (MDATA-BAND-012;
// Program, and the "classifyScore input contract" Decisions row).
//
// Not asserted, because no design or spec fixes it: the text of the Error.
//
// Test data only.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import * as classification from '../../src/domain/classification.js';

const { classifyScore } = classification;

/** MDATA's default bands (MDATA-BAND-004), in stored order. */
const DEFAULT_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 85 }),
  Object.freeze({ key: 'medium', minScore: 75 }),
  Object.freeze({ key: 'high', minScore: 65 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);

const band = (key, minScore) => ({ key, minScore });

describe('classifyScore (Phase-1 port)', () => {
  // @spec MDATA-BAND-005, MDATA-BAND-006, DATA-DOMAIN-011
  it('classifies against the default bands', () => {
    expect(classifyScore(DEFAULT_BANDS, 94.2)).toBe('meets_standard');
    expect(classifyScore(DEFAULT_BANDS, 78.6)).toBe('medium');
    expect(classifyScore(DEFAULT_BANDS, 70)).toBe('high');
    expect(classifyScore(DEFAULT_BANDS, 40)).toBe('critical');
  });

  // @spec MDATA-BAND-005, MDATA-BAND-006, DATA-DOMAIN-011
  it('treats each minScore as inclusive', () => {
    expect(classifyScore(DEFAULT_BANDS, 85)).toBe('meets_standard');
    expect(classifyScore(DEFAULT_BANDS, 75)).toBe('medium');
    expect(classifyScore(DEFAULT_BANDS, 65)).toBe('high');
    expect(classifyScore(DEFAULT_BANDS, 0)).toBe('critical');
  });

  // @spec MDATA-BAND-005, MDATA-BAND-006, DATA-DOMAIN-011
  it('classifies just below a minScore into the band beneath', () => {
    expect(classifyScore(DEFAULT_BANDS, 84.9)).toBe('medium');
    expect(classifyScore(DEFAULT_BANDS, 74.9)).toBe('high');
    expect(classifyScore(DEFAULT_BANDS, 64.9)).toBe('critical');
  });

  // @spec MDATA-BAND-005, DATA-DOMAIN-011
  it('honours program-specific bands', () => {
    const custom = [
      { key: 'meets_standard', minScore: 95 },
      { key: 'medium', minScore: 90 },
      { key: 'high', minScore: 80 },
      { key: 'critical', minScore: 0 },
    ];
    expect(classifyScore(custom, 92)).toBe('medium');
    expect(classifyScore(custom, 96)).toBe('meets_standard');
  });

  // Changed from Phase-1 (sorted the bands): the MDATA design rejects bands
  // out of the stored order instead of reordering them.
  // @spec MDATA-BAND-009, DATA-DOMAIN-011
  it('throws for bands in any order other than meets_standard, medium, high, critical', () => {
    const reversed = [...DEFAULT_BANDS].reverse();
    expect(() => classifyScore(reversed, 90)).toThrow(Error);
    expect(() => classifyScore(reversed, 70)).toThrow(Error);
    expect(() => classifyScore(reversed, 64.9)).toThrow(Error);
  });

  // Changed from Phase-1 "falls back to the default set for empty or invalid
  // thresholds": the MDATA design throws instead of falling back.
  // @spec MDATA-BAND-009, DATA-DOMAIN-011
  it('throws for missing or empty bands instead of falling back to the default set', () => {
    expect(() => classifyScore([], 90)).toThrow(Error);
    expect(() => classifyScore(null, 90)).toThrow(Error);
    expect(() => classifyScore(undefined, 90)).toThrow(Error);
  });

  // Changed from Phase-1 "coerces non-numeric scores to zero": the MDATA
  // design returns no classification instead of classifying the score as 0.
  // @spec MDATA-BAND-010, DATA-DOMAIN-011
  it('returns null for a non-numeric score instead of coercing it to zero', () => {
    expect(classifyScore(DEFAULT_BANDS, null)).toBeNull();
    expect(classifyScore(DEFAULT_BANDS, undefined)).toBeNull();
    expect(classifyScore(DEFAULT_BANDS, 'abc')).toBeNull();
  });
});

describe('classifyScore (MDATA design)', () => {
  // @spec MDATA-BAND-006
  it('returns the default band for each MDATA-BAND-006 boundary', () => {
    const cases = [
      [100, 'meets_standard'],
      [85.0, 'meets_standard'],
      [84.9, 'medium'],
      [75.0, 'medium'],
      [74.9, 'high'],
      [65.0, 'high'],
      [64.9, 'critical'],
      [0, 'critical'],
    ];
    const actual = cases.map(([score]) => [score, classifyScore(DEFAULT_BANDS, score)]);
    expect(actual).toEqual(cases);
  });

  // @spec MDATA-BAND-005
  it('classifies 89.9 as medium under program bands 90, 80, 70, 0', () => {
    const bands = [
      { key: 'meets_standard', minScore: 90 },
      { key: 'medium', minScore: 80 },
      { key: 'high', minScore: 70 },
      { key: 'critical', minScore: 0 },
    ];
    expect(classifyScore(bands, 89.9)).toBe('medium');
    expect(classifyScore(bands, 90)).toBe('meets_standard');
    expect(classifyScore(bands, 79.9)).toBe('high');
    expect(classifyScore(bands, 69.9)).toBe('critical');
    // The same score under the default bands is meets_standard: the program's
    // bands decide, not the defaults.
    expect(classifyScore(DEFAULT_BANDS, 89.9)).toBe('meets_standard');
  });

  // @spec MDATA-BAND-008
  it('returns only the band key, never a label, colour or tone', () => {
    const result = classifyScore(DEFAULT_BANDS, 72.5);
    expect(typeof result).toBe('string');
    expect(result).toBe('high');
  });

  // Changed from the staged expectation (unordered frozen bands classified):
  // the MDATA design throws for bands out of the stored order, so the
  // no-modification check runs on valid frozen bands, and the unordered list
  // is checked to throw without being reordered.
  // @spec MDATA-BAND-005, MDATA-BAND-009
  it('does not modify the bands it is given', () => {
    expect(classifyScore(DEFAULT_BANDS, 80)).toBe('medium');
    expect(DEFAULT_BANDS.map((b) => [b.key, b.minScore])).toEqual([
      ['meets_standard', 85],
      ['medium', 75],
      ['high', 65],
      ['critical', 0],
    ]);
    const unordered = Object.freeze([
      Object.freeze({ key: 'critical', minScore: 0 }),
      Object.freeze({ key: 'meets_standard', minScore: 85 }),
      Object.freeze({ key: 'high', minScore: 65 }),
      Object.freeze({ key: 'medium', minScore: 75 }),
    ]);
    const mutable = unordered.map((b) => ({ ...b }));
    expect(() => classifyScore(unordered, 80)).toThrow(Error);
    expect(() => classifyScore(mutable, 80)).toThrow(Error);
    expect(mutable.map((b) => b.key)).toEqual(['critical', 'meets_standard', 'high', 'medium']);
  });
});

describe('classifyScore band checks (MDATA-BAND-009)', () => {
  const INVALID = [
    ['three bands', [band('meets_standard', 85), band('medium', 75), band('critical', 0)], /exactly four bands/],
    ['five bands', [band('meets_standard', 85), band('medium', 75), band('high', 65), band('low', 50), band('critical', 0)], /exactly four bands/],
    ['an unknown key', [band('meets', 85), band('medium', 75), band('high', 65), band('critical', 0)], /order/],
    ['medium and high swapped', [band('meets_standard', 85), band('high', 75), band('medium', 65), band('critical', 0)], /order/],
    ['a non-integer minScore', [band('meets_standard', 85.5), band('medium', 75), band('high', 65), band('critical', 0)], /whole number/],
    ['a string minScore', [band('meets_standard', '85'), band('medium', 75), band('high', 65), band('critical', 0)], /whole number/],
    ['a minScore above 100', [band('meets_standard', 101), band('medium', 75), band('high', 65), band('critical', 0)], /from 0 to 100/],
    ['a negative minScore', [band('meets_standard', 85), band('medium', 75), band('high', -1), band('critical', 0)], /from 0 to 100/],
    ['equal minScores', [band('meets_standard', 85), band('medium', 85), band('high', 65), band('critical', 0)], /strictly descending/],
    ['ascending minScores', [band('meets_standard', 65), band('medium', 75), band('high', 85), band('critical', 0)], /strictly descending/],
    ['high at 0', [band('meets_standard', 85), band('medium', 75), band('high', 0), band('critical', 0)], /strictly descending/],
    ['critical not 0', [band('meets_standard', 85), band('medium', 75), band('high', 65), band('critical', 10)], /critical must be 0/],
    ['a non-array', { meets_standard: 85, medium: 75, high: 65, critical: 0 }, /list of four bands/],
  ];

  // @spec MDATA-BAND-009
  it.each(INVALID)('throws an Error naming the problem for %s, whatever the score', (_label, bands, problem) => {
    for (const score of [100, 80, 50, 0, null]) {
      let caught = null;
      try {
        classifyScore(bands, score);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(typeof caught.message).toBe('string');
      expect(caught.message.length).toBeGreaterThan(0);
      expect(caught.message).toMatch(problem);
    }
  });

  // @spec MDATA-BAND-009
  it('checks the bands before the score: invalid bands throw even for a null score', () => {
    expect(() => classifyScore([], null)).toThrow(Error);
    expect(() => classifyScore([band('critical', 0)], undefined)).toThrow(Error);
  });

  // @spec MDATA-BAND-005, MDATA-BAND-009
  it('accepts the extreme valid bands 100, 99, 98, 0 and 3, 2, 1, 0', () => {
    const top = [band('meets_standard', 100), band('medium', 99), band('high', 98), band('critical', 0)];
    expect(classifyScore(top, 100)).toBe('meets_standard');
    expect(classifyScore(top, 99.9)).toBe('medium');
    expect(classifyScore(top, 97.9)).toBe('critical');
    const low = [band('meets_standard', 3), band('medium', 2), band('high', 1), band('critical', 0)];
    expect(classifyScore(low, 2.5)).toBe('medium');
    expect(classifyScore(low, 0.5)).toBe('critical');
  });
});

describe('classifyScore with no score (MDATA-BAND-010, EVAL-FORM-016)', () => {
  // @spec MDATA-BAND-010, EVAL-FORM-016
  it('returns null, never critical, for a null, missing or non-finite score', () => {
    for (const score of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '85', '', {}, []]) {
      expect(classifyScore(DEFAULT_BANDS, score), String(score)).toBeNull();
    }
    expect(classifyScore(DEFAULT_BANDS)).toBeNull();
  });

  // @spec MDATA-BAND-010
  it('still classifies a real score of 0 as critical', () => {
    expect(classifyScore(DEFAULT_BANDS, 0)).toBe('critical');
    expect(classifyScore(DEFAULT_BANDS, -0)).toBe('critical');
  });
});

describe('classifyScore with a score out of range (MDATA-BAND-012)', () => {
  // @spec MDATA-BAND-012
  it('throws for a finite score below 0 or above 100 with valid bands, and still classifies 0 and 100', () => {
    for (const score of [-0.1, -1, -100, 100.1, 101, 1000, -Number.MAX_VALUE, Number.MAX_VALUE]) {
      expect(() => classifyScore(DEFAULT_BANDS, score), String(score)).toThrow(Error);
    }
    expect(classifyScore(DEFAULT_BANDS, 0)).toBe('critical');
    expect(classifyScore(DEFAULT_BANDS, 100)).toBe('meets_standard');
  });
});

describe('isHighOrCritical (Phase-1 port)', () => {
  // Rewritten from Phase-1 "is true only for high and critical", which passed
  // a classification object, for the MDATA design's contract, where a stored
  // classification or severity is a key (MDATA-BAND-008, MDATA-BAND-011).
  // @spec MDATA-BAND-011, DATA-DOMAIN-011
  it('is true only for the high and critical band keys', () => {
    const { isHighOrCritical } = classification;
    expect(typeof isHighOrCritical).toBe('function');
    expect(isHighOrCritical('high')).toBe(true);
    expect(isHighOrCritical('critical')).toBe(true);
    expect(isHighOrCritical('medium')).toBe(false);
    expect(isHighOrCritical('meets_standard')).toBe(false);
    expect(isHighOrCritical(null)).toBe(false);
  });

  // @spec MDATA-BAND-011
  it('is false for undefined, display labels, objects and other values', () => {
    const { isHighOrCritical } = classification;
    for (const value of [undefined, 'High', 'Critical', 'HIGH', ' high', { key: 'high' }, 1, true, '']) {
      expect(isHighOrCritical(value), String(JSON.stringify(value))).toBe(false);
    }
    expect(isHighOrCritical()).toBe(false);
  });
});
