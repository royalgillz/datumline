// The reporting MetricValue contract and its display formatting (sub-slice
// 3c, area C3): `metricValue`, `METRIC_UNITS`, `SMALL_SAMPLE_THRESHOLDS`,
// `describeMetricValue` and `drillFingerprint` in the shared reporting module
// (src/domain/metrics.js), and the per-metric failure guard
// `computeMetricValues` of the reporting service
// (server/services/reports/metrics.js).
//
// Expected values come from docs/intent/reporting/reporting-design.md, "The
// MetricValue contract": the MetricValue and MetricError shapes, the
// formatting paragraph, Small samples, Fingerprints and Failures; and from
// the Metric Catalog tables for the keys used below
// (`review.escalation_rate` a rate, `quality.avg_score` a score,
// `rubric.avg_rating[rubricCode]` a rating, `sla.median_duration[stageType]`
// in business hours, `quality.evaluations` a count).
//
// Contract assumptions, each read in one place:
//   - metricValue(input) builds one MetricValue from
//     { key, params, unit, value, numerator, denominator, n, excluded, basis,
//       previous, asOfIso, drillRows, businessDayMinutes }:
//       - `value` is the computed figure for averages, hours and counts; for
//         a rate the module computes it from `numerator` and `denominator`;
//       - `basis` carries { fromDate, toDate, programCodes, timezoneRule } and
//         the module adds `population` and `periodBasis` from METRICS[key];
//       - `previous` is the same metric's MetricValue over the comparison
//         period (its `basis` holds that period's keys), or absent;
//       - `drillRows` maps each drill part to its rows `{ id, version }`;
//       - `businessDayMinutes` is the program calendar's business-day length,
//         used to format a business-hours value (decision G21).
//   - describeMetricValue(metricValue) returns the accessible description
//     text a tile or table cell carries.
//   - drillFingerprint(rows) returns the hex FNV-1a hash of rows `{ id, version }`.
//   - SMALL_SAMPLE_THRESHOLDS is { average: 3, rate: 5 }.
//   - computeMetricValues(slots, { requestId, logger }) takes slots
//     `{ key, params, compute }`, calls each `compute()`, and returns the
//     results in slot order, a MetricError in place of any slot that threw;
//     the logger has the server logger's shape (message, { requestId, details }).
//   - The rate `value` scale (fraction or percentage) is not fixed by the
//     design, so rate tests assert `display`, never the raw rate value.
//
// RPT-VALUE-026's HTTP 200 half is asserted over HTTP by
// tests/api/reports/query-endpoints.test.js ("a metric that fails").
//
// Test data only: every ID below is made up.

import { describe, expect, it } from 'vitest';

import {
  METRICS,
  METRIC_UNITS,
  SMALL_SAMPLE_THRESHOLDS,
  describeMetricValue,
  drillFingerprint,
  metricValue,
} from '../../src/domain/metrics.js';
import { formatBusinessDuration } from '../../src/domain/format.js';
import { computeMetricValues } from '../../server/services/reports/metrics.js';

const AS_OF_ISO = '2026-10-05T14:00:00.000Z';
const BASIS = Object.freeze({
  fromDate: '2026-09-01',
  toDate: '2026-09-30',
  programCodes: ['HAVEN'],
  timezoneRule: 'record_timezone',
});
const PREVIOUS_BASIS = Object.freeze({ ...BASIS, fromDate: '2026-08-02', toDate: '2026-08-31' });
const NINE_HOUR_DAY = 540;

const RATE_KEY = 'review.escalation_rate';
const SCORE_KEY = 'quality.avg_score';
const RATING_KEY = 'rubric.avg_rating';
const RATING_PARAMS = Object.freeze({ rubricCode: 'L1' });
const HOURS_KEY = 'sla.median_duration';
const HOURS_PARAMS = Object.freeze({ stageType: 'qa_lead_review' });
const COUNT_KEY = 'quality.evaluations';

const MIN_AVERAGE_N = 3;
const MIN_RATE_DENOMINATOR = 5;

/** `count` synthetic drill rows `{ id, version }`. */
function rows(prefix, count, version = 1) {
  return Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${1000 + i}`, version }));
}

/** A rate MetricValue for `numerator` of `denominator` decisions. */
function rateValue(numerator, denominator, extra = {}) {
  return metricValue({
    key: RATE_KEY,
    params: {},
    unit: 'rate',
    numerator,
    denominator,
    n: denominator,
    excluded: {},
    basis: { ...BASIS },
    asOfIso: AS_OF_ISO,
    drillRows: { numerator: rows('DEC', numerator), denominator: rows('DEC', denominator) },
    ...extra,
  });
}

/** An average-style MetricValue (score, rating, hours, minutes or count) over `n` records. */
function averageValue({ key, params = {}, unit, value, n, ...extra }) {
  return metricValue({
    key,
    params,
    unit,
    value,
    n,
    excluded: {},
    basis: { ...BASIS },
    asOfIso: AS_OF_ISO,
    drillRows: { population: rows('EV', n) },
    ...extra,
  });
}

function scoreValue(value, n, extra = {}) {
  return averageValue({ key: SCORE_KEY, unit: 'score', value, n, ...extra });
}

/** Reference 64-bit FNV-1a over the UTF-8 bytes of `text`, as a BigInt. */
function fnv1a64(text) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

const METRIC_VALUE_FIELDS = [
  'key',
  'params',
  'unit',
  'value',
  'numerator',
  'denominator',
  'n',
  'display',
  'smallSample',
  'excluded',
  'comparison',
  'basis',
  'timeDependent',
  'asOfIso',
  'definitionVersion',
  'drill',
];

describe('MetricValue shape', () => {
  // @spec RPT-VALUE-001
  it('returns every figure with exactly the sixteen MetricValue fields', () => {
    const values = [
      rateValue(7, 8),
      scoreValue(82.4, 12),
      averageValue({ key: RATING_KEY, params: RATING_PARAMS, unit: 'rating', value: 3.7, n: 6 }),
      averageValue({ key: HOURS_KEY, params: HOURS_PARAMS, unit: 'hours', value: 3.5, n: 4, businessDayMinutes: NINE_HOUR_DAY }),
      averageValue({ key: COUNT_KEY, unit: 'count', value: 12, n: 12 }),
    ];
    for (const value of values) {
      expect(Object.keys(value).sort()).toEqual([...METRIC_VALUE_FIELDS].sort());
    }
    const rate = values[0];
    expect(rate.key).toBe(RATE_KEY);
    expect(rate.params).toEqual({});
    expect(rate.asOfIso).toBe(AS_OF_ISO);
    expect(values[2].params).toEqual(RATING_PARAMS);
  });

  // @spec RPT-VALUE-002
  it('holds exactly the seven units, and every catalog metric uses one of them', () => {
    expect([...METRIC_UNITS].sort()).toEqual(['coefficient', 'count', 'hours', 'minutes', 'rate', 'rating', 'score']);
    expect(Object.isFrozen(METRIC_UNITS)).toBe(true);
    for (const [key, entry] of Object.entries(METRICS)) {
      expect(METRIC_UNITS, key).toContain(entry.unit);
    }
    expect(rateValue(7, 8).unit).toBe('rate');
    expect(scoreValue(82.4, 12).unit).toBe('score');
  });

  // @spec RPT-VALUE-003
  it('sets value to null when there is nothing to measure, whatever value the caller computed', () => {
    expect(scoreValue(0, 0).value).toBeNull();
    expect(scoreValue(null, 0).value).toBeNull();
    expect(
      averageValue({ key: RATING_KEY, params: RATING_PARAMS, unit: 'rating', value: Number.NaN, n: 0 }).value,
    ).toBeNull();
    expect(rateValue(0, 0).value).toBeNull();
    expect(scoreValue(82.4, 12).value).toBeCloseTo(82.4, 10);
  });

  // @spec RPT-VALUE-004
  it('sets integer numerator and denominator on every rate', () => {
    for (const [numerator, denominator] of [
      [7, 8],
      [0, 6],
      [0, 0],
      [29, 36],
    ]) {
      const value = rateValue(numerator, denominator);
      expect(Number.isInteger(value.numerator)).toBe(true);
      expect(Number.isInteger(value.denominator)).toBe(true);
      expect(value.numerator).toBe(numerator);
      expect(value.denominator).toBe(denominator);
    }
  });

  // @spec RPT-VALUE-005
  it('sets n to the number of records the value is computed over', () => {
    expect(scoreValue(82.4, 12).n).toBe(12);
    expect(rateValue(7, 8).n).toBe(8);
    expect(scoreValue(null, 0).n).toBe(0);
  });

  // @spec RPT-VALUE-006
  it('sets excluded to a { reason: count } map of the records left out of the figure', () => {
    const excluded = { missing_encounter_date: 2, no_score: 1, invalid_record: 1 };
    const value = scoreValue(82.4, 12, { excluded: { ...excluded } });
    expect(value.excluded).toEqual(excluded);
    for (const count of Object.values(value.excluded)) expect(Number.isInteger(count)).toBe(true);
    expect(scoreValue(82.4, 12, { excluded: undefined }).excluded).toEqual({});
  });

  // @spec RPT-VALUE-008
  it('sets basis to population, periodBasis, fromDate, toDate, programCodes and timezoneRule', () => {
    const value = scoreValue(82.4, 12);
    expect(Object.keys(value.basis).sort()).toEqual(
      ['fromDate', 'periodBasis', 'population', 'programCodes', 'timezoneRule', 'toDate'].sort(),
    );
    expect(value.basis).toEqual({
      population: METRICS[SCORE_KEY].population,
      periodBasis: METRICS[SCORE_KEY].periodBasis,
      fromDate: BASIS.fromDate,
      toDate: BASIS.toDate,
      programCodes: BASIS.programCodes,
      timezoneRule: BASIS.timezoneRule,
    });
    const rate = rateValue(7, 8);
    expect(rate.basis.population).toBe(METRICS[RATE_KEY].population);
    expect(rate.basis.periodBasis).toBe(METRICS[RATE_KEY].periodBasis);
  });

  // @spec RPT-VALUE-009
  it('copies timeDependent and definitionVersion from the catalog entry', () => {
    for (const value of [
      rateValue(7, 8),
      scoreValue(82.4, 12),
      averageValue({ key: HOURS_KEY, params: HOURS_PARAMS, unit: 'hours', value: 3.5, n: 4, businessDayMinutes: NINE_HOUR_DAY }),
    ]) {
      expect(value.timeDependent).toBe(METRICS[value.key].timeDependent);
      expect(value.definitionVersion).toBe(METRICS[value.key].definitionVersion);
    }
  });
});

describe('comparison', () => {
  const SUPPRESSED = [null, 'open_period', 'small_sample', 'no_previous_data'];
  const COMPARISON_FIELDS = ['previousValue', 'delta', 'previousN', 'fromDate', 'toDate', 'suppressed'].sort();

  // @spec RPT-VALUE-007
  it('is null when the figure has no comparison', () => {
    expect(scoreValue(82.4, 12).comparison).toBeNull();
    expect(scoreValue(82.4, 12, { previous: null }).comparison).toBeNull();
  });

  // @spec RPT-VALUE-007
  it('carries previousValue, delta, previousN and the comparison period keys', () => {
    const previous = scoreValue(80.1, 10, { basis: { ...PREVIOUS_BASIS } });
    const value = scoreValue(82.4, 12, { previous });
    expect(Object.keys(value.comparison).sort()).toEqual(COMPARISON_FIELDS);
    expect(value.comparison).toEqual({
      previousValue: 80.1,
      delta: expect.closeTo(2.3, 6),
      previousN: 10,
      fromDate: PREVIOUS_BASIS.fromDate,
      toDate: PREVIOUS_BASIS.toDate,
      suppressed: null,
    });
  });

  // @spec RPT-VALUE-007
  it('names a suppressed comparison with one of the three reasons', () => {
    const cases = [
      [
        scoreValue(82.4, 12, {
          basis: { ...BASIS, toDate: null },
          previous: scoreValue(80.1, 10, { basis: { ...PREVIOUS_BASIS } }),
        }),
        'open_period',
      ],
      [scoreValue(82.4, 12, { previous: scoreValue(80.1, 2, { basis: { ...PREVIOUS_BASIS } }) }), 'small_sample'],
      [scoreValue(82.4, 12, { previous: scoreValue(null, 0, { basis: { ...PREVIOUS_BASIS } }) }), 'no_previous_data'],
    ];
    for (const [value, reason] of cases) {
      expect(Object.keys(value.comparison).sort()).toEqual(COMPARISON_FIELDS);
      expect(SUPPRESSED).toContain(value.comparison.suppressed);
      expect(value.comparison.suppressed).toBe(reason);
    }
  });
});

describe('drill and fingerprints', () => {
  // @spec RPT-VALUE-010
  it('sets drill to key, params, parts and fingerprints, with numerator and denominator parts for rates', () => {
    const numeratorRows = rows('DEC', 7);
    const denominatorRows = rows('DEC', 8);
    const rate = rateValue(7, 8, { drillRows: { numerator: numeratorRows, denominator: denominatorRows } });
    expect(Object.keys(rate.drill).sort()).toEqual(['fingerprints', 'key', 'params', 'parts']);
    expect(rate.drill.key).toBe(RATE_KEY);
    expect(rate.drill.params).toEqual({});
    expect(rate.drill.parts).toEqual(['numerator', 'denominator']);
    expect(rate.drill.fingerprints).toEqual({
      numerator: drillFingerprint(numeratorRows),
      denominator: drillFingerprint(denominatorRows),
    });
  });

  // @spec RPT-VALUE-010
  it('uses the single population part for every other unit', () => {
    const populationRows = rows('EV', 4);
    const hours = averageValue({
      key: HOURS_KEY,
      params: HOURS_PARAMS,
      unit: 'hours',
      value: 3.5,
      n: 4,
      businessDayMinutes: NINE_HOUR_DAY,
      drillRows: { population: populationRows },
    });
    expect(hours.drill.key).toBe(HOURS_KEY);
    expect(hours.drill.params).toEqual(HOURS_PARAMS);
    expect(hours.drill.parts).toEqual(['population']);
    expect(hours.drill.fingerprints).toEqual({ population: drillFingerprint(populationRows) });
    expect(scoreValue(82.4, 12).drill.parts).toEqual(['population']);
    expect(averageValue({ key: COUNT_KEY, unit: 'count', value: 12, n: 12 }).drill.parts).toEqual(['population']);
  });

  // @spec RPT-VALUE-022
  it('hashes one row as 64-bit FNV-1a of "<row id>:<record version>", in hex', () => {
    const fingerprint = drillFingerprint([{ id: 'EV-1042', version: 9 }]);
    expect(fingerprint).toMatch(/^[0-9a-f]{1,16}$/);
    expect(BigInt(`0x${fingerprint}`)).toBe(fnv1a64('EV-1042:9'));
    const other = drillFingerprint([{ id: 'EV-1043', version: 2 }]);
    expect(BigInt(`0x${other}`)).toBe(fnv1a64('EV-1043:2'));
  });

  // @spec RPT-VALUE-022
  it('hashes the sorted pairs, so row order never changes the fingerprint and any version change does', () => {
    const forward = [
      { id: 'EV-1042', version: 9 },
      { id: 'EV-0007', version: 3 },
      { id: 'EV-1099', version: 1 },
    ];
    const reversed = [...forward].reverse();
    const fingerprint = drillFingerprint(forward);
    expect(fingerprint).toMatch(/^[0-9a-f]{1,16}$/);
    expect(drillFingerprint(reversed)).toBe(fingerprint);
    const bumped = forward.map((row) => (row.id === 'EV-0007' ? { ...row, version: 4 } : row));
    expect(drillFingerprint(bumped)).not.toBe(fingerprint);
    expect(drillFingerprint([...forward, { id: 'EV-1100', version: 1 }])).not.toBe(fingerprint);
    expect(drillFingerprint(forward.slice(1))).not.toBe(fingerprint);
  });
});

describe('display formatting', () => {
  // @spec RPT-VALUE-011
  it('produces the display string of every slice-3 unit in the shared module', () => {
    const values = [
      rateValue(7, 8),
      scoreValue(82.4, 12),
      averageValue({ key: RATING_KEY, params: RATING_PARAMS, unit: 'rating', value: 3.7, n: 6 }),
      averageValue({ key: HOURS_KEY, params: HOURS_PARAMS, unit: 'hours', value: 3.5, n: 4, businessDayMinutes: NINE_HOUR_DAY }),
      averageValue({ key: COUNT_KEY, unit: 'count', value: 12, n: 12 }),
      scoreValue(null, 0),
    ];
    for (const value of values) {
      expect(typeof value.display, value.unit).toBe('string');
      expect(value.display.length, value.unit).toBeGreaterThan(0);
    }
    expect(averageValue({ key: COUNT_KEY, unit: 'count', value: 12, n: 12 }).display).toContain('12');
  });

  // @spec RPT-VALUE-012
  it('formats a rate as a one-decimal percentage without a trailing ".0", followed by "(x of y)"', () => {
    expect(rateValue(7, 8).display).toBe('87.5% (7 of 8)');
    expect(rateValue(4, 5).display).toBe('80% (4 of 5)');
    expect(rateValue(5, 5).display).toBe('100% (5 of 5)');
    expect(rateValue(2, 3).display).toBe('66.7% (2 of 3)');
    expect(rateValue(1, 6).display).toBe('16.7% (1 of 6)');
    expect(rateValue(29, 36).display).toBe('80.6% (29 of 36)');
    expect(rateValue(0, 6).display).toBe('0% (0 of 6)');
  });

  // @spec RPT-VALUE-013
  it('formats a score on 0 to 100 as a percentage with one decimal followed by "(n = <n>)"', () => {
    expect(scoreValue(82.4, 12).display).toBe('82.4% (n = 12)');
    expect(scoreValue(82.44, 12).display).toBe('82.4% (n = 12)');
    expect(scoreValue(80, 5).display).toBe('80.0% (n = 5)');
    expect(scoreValue(100, 3).display).toBe('100.0% (n = 3)');
  });

  // @spec RPT-VALUE-014
  it('formats a rubric rating with one decimal on 1 to 5', () => {
    const rating = (value) =>
      averageValue({ key: RATING_KEY, params: RATING_PARAMS, unit: 'rating', value, n: 6 }).display;
    expect(rating(11 / 3)).toMatch(/^3\.7(?!\d)/);
    expect(rating(4)).toMatch(/^4\.0(?!\d)/);
    expect(rating(1.04)).toMatch(/^1\.0(?!\d)/);
    expect(rating(11 / 3)).not.toContain('%');
  });

  // @spec RPT-VALUE-015
  it('formats business hours through formatBusinessDuration, in minutes, with the program business-day length', () => {
    const hours = (value) =>
      averageValue({
        key: HOURS_KEY,
        params: HOURS_PARAMS,
        unit: 'hours',
        value,
        n: 4,
        businessDayMinutes: NINE_HOUR_DAY,
      }).display;
    expect(hours(3.5)).toContain(formatBusinessDuration(210, { businessDayMinutes: NINE_HOUR_DAY }));
    expect(hours(3.5)).toContain('3h 30m');
    // 12 business hours on a nine-hour day: one day and three hours.
    expect(hours(12)).toContain(formatBusinessDuration(720, { businessDayMinutes: NINE_HOUR_DAY }));
    expect(hours(12)).toContain('1d 3h');
    expect(hours(0.75)).toContain('45m');
  });

  // @spec RPT-VALUE-016
  it('displays "No data" for a null value and states the reason in the accessible description', () => {
    const noRecords = scoreValue(null, 0);
    expect(noRecords.value).toBeNull();
    expect(noRecords.display).toBe('No data');
    expect(describeMetricValue(noRecords)).toMatch(/no data/i);
    expect(describeMetricValue(noRecords)).toMatch(/no records/i);

    const zeroDenominator = rateValue(0, 0);
    expect(zeroDenominator.display).toBe('No data');
    expect(describeMetricValue(zeroDenominator)).toMatch(/zero denominator/i);
  });

  // @spec RPT-VALUE-017
  it('returns a null value displayed "No data" for a rate with a zero denominator, never 0%', () => {
    const value = rateValue(0, 0);
    expect(value.value).toBeNull();
    expect(value.display).toBe('No data');
    expect(value.display).not.toMatch(/0%/);
    expect(value.numerator).toBe(0);
    expect(value.denominator).toBe(0);
  });
});

describe('small samples', () => {
  // @spec RPT-VALUE-018
  // The `minutes` unit has no catalog metric before slice 4, so it rides on a
  // score key here; only smallSample is asserted (its display is RPT-VALUE-027).
  it('marks score, rating, hours and minutes values with n of 1 or 2 as small samples, and n = 0 as the no-data state, not a small sample', () => {
    const cases = [
      { key: SCORE_KEY, unit: 'score', value: 82.4 },
      { key: RATING_KEY, params: RATING_PARAMS, unit: 'rating', value: 3.7 },
      { key: HOURS_KEY, params: HOURS_PARAMS, unit: 'hours', value: 3.5, businessDayMinutes: NINE_HOUR_DAY },
      { key: SCORE_KEY, unit: 'minutes', value: 12.5 },
    ];
    for (const fields of cases) {
      expect(averageValue({ ...fields, n: 1 }).smallSample, `${fields.unit} n=1`).toBe(true);
      expect(averageValue({ ...fields, n: 2 }).smallSample, `${fields.unit} n=2`).toBe(true);
      expect(averageValue({ ...fields, n: 3 }).smallSample, `${fields.unit} n=3`).toBe(false);
      expect(averageValue({ ...fields, n: 12 }).smallSample, `${fields.unit} n=12`).toBe(false);
      const none = averageValue({ ...fields, n: 0 });
      expect(none.value, `${fields.unit} n=0`).toBeNull();
      expect(none.display, `${fields.unit} n=0`).toBe('No data');
      expect(none.smallSample, `${fields.unit} n=0`).toBe(false);
    }
  });

  // @spec RPT-VALUE-019
  it('marks rates with a denominator from 1 to 4 as small samples, and a zero denominator as the no-data state, not a small sample', () => {
    expect(rateValue(0, 0).value).toBeNull();
    expect(rateValue(0, 0).smallSample).toBe(false);
    expect(rateValue(1, 1).smallSample).toBe(true);
    expect(rateValue(3, 4).smallSample).toBe(true);
    expect(rateValue(4, 5).smallSample).toBe(false);
    expect(rateValue(7, 8).smallSample).toBe(false);
  });

  // @spec RPT-VALUE-020
  it('keeps a small-sample figure visible, with its value and display, and states "Small sample" in its description', () => {
    const score = scoreValue(91.2, 2);
    expect(score.smallSample).toBe(true);
    expect(score.value).toBeCloseTo(91.2, 10);
    expect(score.display).toBe('91.2% (n = 2)');
    expect(describeMetricValue(score)).toMatch(/small sample/i);

    const rate = rateValue(3, 4);
    expect(rate.smallSample).toBe(true);
    expect(rate.value).not.toBeNull();
    expect(rate.display).toBe('75% (3 of 4)');
    expect(describeMetricValue(rate)).toMatch(/small sample/i);

    expect(describeMetricValue(scoreValue(82.4, 12))).not.toMatch(/small sample/i);
  });

  // @spec RPT-VALUE-021
  it('holds the thresholds as module constants: 3 for averages, 5 for rates', () => {
    expect(SMALL_SAMPLE_THRESHOLDS).toEqual({ average: MIN_AVERAGE_N, rate: MIN_RATE_DENOMINATOR });
    expect(Object.isFrozen(SMALL_SAMPLE_THRESHOLDS)).toBe(true);
  });
});

describe('per-metric failures in the reporting service', () => {
  const REQUEST_ID = 'req-rpt-0001';

  function slots() {
    return [
      { key: SCORE_KEY, params: {}, compute: () => scoreValue(82.4, 12) },
      {
        key: HOURS_KEY,
        params: { ...HOURS_PARAMS },
        compute: () => {
          throw new TypeError('Cannot read properties of undefined (reading "closedAtIso")');
        },
      },
      { key: RATE_KEY, params: {}, compute: () => rateValue(7, 8) },
    ];
  }

  function recordingLogger() {
    const lines = [];
    const at = (level) => (message, fields = {}) => lines.push({ level, message, ...fields });
    return { lines, logger: { info: at('info'), warn: at('warn'), error: at('error') } };
  }

  // @spec RPT-VALUE-024
  it('replaces a metric that throws with a MetricError METRIC_FAILED carrying the request ID', async () => {
    const { logger } = recordingLogger();
    const results = await computeMetricValues(slots(), { requestId: REQUEST_ID, logger });
    expect(results[1]).toEqual({
      key: HOURS_KEY,
      params: HOURS_PARAMS,
      error: { code: 'METRIC_FAILED', message: expect.any(String), details: { requestId: REQUEST_ID } },
    });
    expect(results[1].error.message.length).toBeGreaterThan(0);
    expect(results[1]).not.toHaveProperty('value');
    expect(results[1]).not.toHaveProperty('display');
  });

  // @spec RPT-VALUE-025
  it('logs the failure with the request ID', async () => {
    const { lines, logger } = recordingLogger();
    await computeMetricValues(slots(), { requestId: REQUEST_ID, logger });
    const failureLines = lines.filter((line) => line.requestId === REQUEST_ID);
    expect(failureLines.length).toBeGreaterThanOrEqual(1);
    expect(failureLines.some((line) => line.level === 'error' || line.level === 'warn')).toBe(true);
  });

  // @spec RPT-VALUE-026
  it('still returns every other metric of the response, in order and unchanged', async () => {
    const { logger } = recordingLogger();
    const results = await computeMetricValues(slots(), { requestId: REQUEST_ID, logger });
    expect(results).toHaveLength(3);
    expect(results[0]).toEqual(scoreValue(82.4, 12));
    expect(results[2]).toEqual(rateValue(7, 8));
    expect(results[0].display).toBe('82.4% (n = 12)');
    expect(results[2].display).toBe('87.5% (7 of 8)');
  });
});

// Walkthrough S14: "77.6%" against "81.9%" read "down 4.2 points"; the stated change is the one between the figures shown.
describe('a comparison against the figures as displayed', () => {
  // @spec RPT-VALUE-035
  it('takes a score delta from both sides rounded to their one displayed decimal', () => {
    const value = scoreValue(77.64, 12, { previous: scoreValue(81.86, 10, { basis: { ...PREVIOUS_BASIS } }) });
    expect(value.display).toBe('77.6% (n = 12)');
    expect(value.comparison.previousValue).toBe(81.9);
    expect(value.comparison.delta).toBeCloseTo(-4.3, 9);
  });

  // @spec RPT-VALUE-035
  it('rounds a rate, a rating and a minutes figure the same way, and leaves an hours figure unrounded', () => {
    const minutes = averageValue({ key: 'activity.active_minutes', unit: 'minutes', value: 12.46, n: 8, previous: averageValue({ key: 'activity.active_minutes', unit: 'minutes', value: 10.24, n: 8, basis: { ...PREVIOUS_BASIS } }) });
    expect(minutes.comparison.delta).toBeCloseTo(2.3, 9);
    const rating = averageValue({ key: 'rubric.avg_rating', params: { rubricCode: 'L1' }, unit: 'rating', value: 3.66, n: 8, previous: averageValue({ key: 'rubric.avg_rating', params: { rubricCode: 'L1' }, unit: 'rating', value: 3.74, n: 8, basis: { ...PREVIOUS_BASIS } }) });
    expect(rating.comparison.delta).toBeCloseTo(-0.0, 9);
    const rate = rateValue(7, 9, { previous: rateValue(13, 15, { basis: { ...PREVIOUS_BASIS } }) });
    // 77.8% (7 of 9) against 86.7% (13 of 15): down 8.9 points, not the unrounded 8.89.
    expect(rate.comparison.previousValue).toBe(86.7);
    expect(rate.comparison.delta).toBeCloseTo(-8.9, 9);
    const hours = averageValue({ key: 'sla.median_duration', unit: 'hours', value: 3.954, n: 8, previous: averageValue({ key: 'sla.median_duration', unit: 'hours', value: 3.2, n: 8, basis: { ...PREVIOUS_BASIS } }) });
    expect(hours.comparison.delta).toBeCloseTo(0.754, 9);
  });
});
