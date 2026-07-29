// The golden values of the shared domain module's determinism test
// (data-platform design, Shared Domain Module, purity rule 5: "the same inputs
// give the same outputs in browser and server"; DATA-DOMAIN-008).
//
// One definition serves both halves: tests/domain/determinism.test.js runs
// computeGoldens in Node processes under different host time zones, and
// tests/e2e/domain-browser.spec.js runs the same function in Chromium on the
// modules the Vite dev server serves. Both compare against GOLDEN.
//
// Contract assumptions, each read in one place (computeGoldens):
//   - computeWeightedScore(rubrics, results).score, with ratings 1 to 5 or
//     "na" (evaluation-workflow design, content.results);
//   - classifyScore(bands, score) returns the band key (MDATA-BAND-005);
//   - addBusinessHours(startIso, hours, calendarSnapshot, now), the result an
//     ISO string, a Date or epoch ms (normalized to an ISO string);
//   - usFederalHolidays(year) returns [{ holidayDate, label }] like a calendar's
//     `holidays` (SLA design, Program Business Calendar).
//
// Test data only: no record holds PHI.

/** The domain files the goldens read, by the name computeGoldens uses. */
export const MODULE_FILES = Object.freeze({
  scoring: 'scoring.js',
  classification: 'classification.js',
  businessHours: 'businessHours.js',
  calendars: 'calendars.js',
});

/**
 * Computes every golden value from the given modules. Self-contained: it is
 * also sent as source text to the child processes and to the browser page, so
 * it references nothing outside its own body. Without an argument it reads
 * the modules a page stored on `globalThis.__groundlineDomain` (the
 * Playwright test imports them through the Vite dev server first). Each value
 * is { ok: true, value } or { ok: false, error }.
 */
export async function computeGoldens(m = globalThis.__groundlineDomain) {
  const safe = (fn) => {
    try {
      return { ok: true, value: fn() };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  };
  const asIso = (value) => (typeof value === 'string' ? value : new Date(value).toISOString());
  const NOW = '2026-10-09T12:00:00.000Z';
  const NY = {
    calendarId: 'CAL-01JA4M2Q7X9K3T5V8B0C6D1E40',
    revision: 1,
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    holidays: [],
  };
  const PKT = { ...NY, calendarId: 'CAL-01JA4M2Q7X9K3T5V8B0C6D1E41', timezone: 'Asia/Karachi' };
  const RUBRICS = [
    { code: 'L1', weight: 50 },
    { code: 'L2', weight: 30 },
    { code: 'L3', weight: 20 },
  ];
  const BANDS = [
    { key: 'meets_standard', minScore: 85 },
    { key: 'medium', minScore: 75 },
    { key: 'high', minScore: 65 },
    { key: 'critical', minScore: 0 },
  ];
  const score = (rubrics, results) => safe(() => m.scoring.computeWeightedScore(rubrics, results).score);
  const add = (startIso, hours, calendar) => safe(() => asIso(m.businessHours.addBusinessHours(startIso, hours, calendar, NOW)));
  return {
    hostOffsetMinutes: new Date(Date.UTC(2026, 0, 15)).getTimezoneOffset(),
    hostTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    scores: {
      weighted: score(RUBRICS, { L1: { rating: 5 }, L2: { rating: 1 }, L3: { rating: 1 } }),
      mixed: score(RUBRICS, { L1: { rating: 4 }, L2: { rating: 3 }, L3: { rating: 5 } }),
      naExcluded: score(RUBRICS, { L1: { rating: 'na' }, L2: { rating: 5 }, L3: { rating: 5 } }),
      oneDecimal: score(
        [
          { code: 'L1', weight: 33 },
          { code: 'L2', weight: 33 },
          { code: 'L3', weight: 34 },
        ],
        { L1: { rating: 4 }, L2: { rating: 4 }, L3: { rating: 3 } },
      ),
      allNa: score(RUBRICS, { L1: { rating: 'na' }, L2: { rating: 'na' }, L3: { rating: 'na' } }),
    },
    classes: safe(() => [94.2, 85, 84.9, 75, 74.9, 65, 64.9, 0].map((s) => m.classification.classifyScore(BANDS, s))),
    deadlines: {
      // Friday 2026-03-06 16:00 EST (21:00Z) + 4 business hours: 2 h Friday, 2 h Monday after the spring-forward Sunday.
      springForward: add('2026-03-06T21:00:00.000Z', 4, NY),
      // Friday 2026-03-06 09:00 EST (14:00Z) + 18 business hours: ends exactly at Monday's 18:00 EDT close.
      springForwardClose: add('2026-03-06T14:00:00.000Z', 18, NY),
      // Friday 2026-10-30 16:00 EDT (20:00Z) + 4 business hours: 2 h Friday, 2 h Monday after the fall-back Sunday.
      fallBack: add('2026-10-30T20:00:00.000Z', 4, NY),
      // Saturday 2026-10-31 20:00 EDT (2026-11-01T00:00Z) + 9 business hours: one full Monday in EST.
      fallBackFullDay: add('2026-11-01T00:00:00.000Z', 9, NY),
      // Monday 2026-09-28 16:00 PKT (11:00Z) + 4 business hours in a zone without DST.
      karachi: add('2026-09-28T11:00:00.000Z', 4, PKT),
    },
    holidays2026: safe(() => m.calendars.usFederalHolidays(2026).map((h) => h.holidayDate).sort()),
  };
}

export const GOLDEN = Object.freeze({
  scores: {
    weighted: { ok: true, value: 60 },
    mixed: { ok: true, value: 78 },
    naExcluded: { ok: true, value: 100 },
    oneDecimal: { ok: true, value: 73.2 },
    allNa: { ok: true, value: null },
  },
  classes: { ok: true, value: ['meets_standard', 'meets_standard', 'medium', 'medium', 'high', 'high', 'critical', 'critical'] },
  deadlines: {
    springForward: { ok: true, value: '2026-03-09T15:00:00.000Z' },
    springForwardClose: { ok: true, value: '2026-03-09T22:00:00.000Z' },
    fallBack: { ok: true, value: '2026-11-02T16:00:00.000Z' },
    fallBackFullDay: { ok: true, value: '2026-11-02T23:00:00.000Z' },
    karachi: { ok: true, value: '2026-09-29T06:00:00.000Z' },
  },
  holidays2026: {
    ok: true,
    value: [
      '2026-01-01',
      '2026-01-19',
      '2026-02-16',
      '2026-05-25',
      '2026-06-19',
      '2026-07-03',
      '2026-09-07',
      '2026-10-12',
      '2026-11-11',
      '2026-11-26',
      '2026-12-25',
    ],
  },
});
