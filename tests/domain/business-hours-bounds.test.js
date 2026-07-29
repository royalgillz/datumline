// Bounds, guards and cost of the SLA business-hour arithmetic in the shared
// domain module (src/domain/businessHours.js, with `formatterFor` from DATA's
// src/domain/dates.js).
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Program Business
// Calendar, "Business-hour arithmetic" rules 5 to 7 and the F-01 note:
//   - every instant passed to addBusinessHours or businessHoursBetween lies
//     between 2000-01-01T00:00:00Z and two years after that call's `now`;
//     anything else raises `SlaTimeRangeError` (exported from businessHours.js,
//     Code modules). nextOpening and isWorkday take no current time, so they
//     raise it only below the lower bound and their callers bound the upper
//     end (rule 5 and the Decisions row "Input bounds without a current time");
//   - `validDate` rejects null, undefined and "" before calling `new Date`;
//   - `localToUtc` builds instants with `setUTCFullYear` (years below 100);
//   - one `Intl.DateTimeFormat` is cached per timezone; the data-platform
//     design's Module Map (slice 2) puts `formatterFor(timezone, options = {})`
//     in dates.js;
//   - `businessHoursBetween` counts whole weeks arithmetically and iterates only
//     the partial weeks; in steady state any call over the bounded range is
//     fast (SLA-HOURS-014: under 10 ms after one warm-up call in the process,
//     measured as the median of repeated warm calls; the first call also pays
//     one-time setup that the bound does not cover).
//
// Signatures (SLA-HOURS-016): addBusinessHours(startIso, hours, calendar, now),
// businessHoursBetween(fromIso, toIso, calendar, now), nextOpening(atIso,
// calendar), isWorkday(dateIso, calendar). Every call goes through the "Call
// adapters" block.
//
// Reference implementation: SLA-HOURS-013 is checked against a day-by-day
// reference written in this file with Intl only (refBusinessHours), so the
// expected numbers do not come from the module under test.
//
// Not asserted, because no design or spec fixes it: whether "two years" is two
// calendar years or 730 days (the tests use an instant beyond both, and accept
// one inside both); whether `validDate` returns null or throws for rejected
// input beyond the Phase-1 null result; whether `localToUtc` applies bounds
// (it must not reject year 26, since SLA-HOURS-011 requires a year 26 instant).
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import {
  addBusinessHours,
  businessHoursBetween,
  nextOpening,
  isWorkday,
  localToUtc,
  validDate,
  SlaTimeRangeError,
} from '../../src/domain/businessHours.js';
import { formatterFor } from '../../src/domain/dates.js';

/** Caller-supplied current time. */
const NOW = '2026-10-09T12:00:00.000Z';
/** Two calendar years after NOW plus 1 ms: beyond two years under any reading. */
const PAST_UPPER_BOUND = '2028-10-09T12:00:00.001Z';
/** 730 days after NOW: inside two years under any reading. */
const INSIDE_UPPER_BOUND = '2028-10-08T12:00:00.000Z';
const BEFORE_LOWER_BOUND = '1999-12-31T23:59:59.000Z';
const LOWER_BOUND = '2000-01-01T00:00:00.000Z';

const WEEKDAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']);

const ET = Object.freeze({
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: WEEKDAYS,
  holidays: Object.freeze([]),
  holidaysCoveredThroughDate: '2027-12-31',
});

const UTC_CAL = Object.freeze({ ...ET, timezone: 'UTC' });

const holidayList = (dates) => dates.map((holidayDate) => ({ holidayDate, label: `Test holiday ${holidayDate}` }));

// ---- Call adapters (SLA-HOURS-016 signatures) ----
const add = (start, hours, calendar = ET, now = NOW) => addBusinessHours(start, hours, calendar, now);
const between = (from, to, calendar = ET, now = NOW) => businessHoursBetween(from, to, calendar, now);
const opening = (at, calendar = ET) => nextOpening(at, calendar);
const businessDay = (at, calendar = ET) => isWorkday(at, calendar);
const iso = (value) => new Date(value instanceof Date ? value.getTime() : value).toISOString();

// ---- Day-by-day reference (Intl only) ----
const partsCache = new Map();
function zonedParts(ms, timeZone) {
  let fmt = partsCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    partsCache.set(timeZone, fmt);
  }
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second };
}
function offsetMs(ms, timeZone) {
  const whole = Math.floor(ms / 1000) * 1000;
  const p = zonedParts(whole, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole;
}
function wallToUtcMs(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetMs(guess, timeZone);
  return guess - offsetMs(first, timeZone);
}
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const clock = (hhmm) => hhmm.split(':').map(Number);
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
/** Business hours between two instants, one local calendar day at a time. */
function refBusinessHours(fromIso, toIso, calendar) {
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  const [lo, hi, sign] = b >= a ? [a, b, 1] : [b, a, -1];
  const holidays = new Set(calendar.holidays.map((h) => h.holidayDate));
  const [sh, sm] = clock(calendar.businessStartLocal);
  const [eh, em] = clock(calendar.businessEndLocal);
  const first = zonedParts(lo, calendar.timezone);
  const last = zonedParts(hi, calendar.timezone);
  let dayMs = Date.UTC(first.year, first.month - 1, first.day);
  const lastDayMs = Date.UTC(last.year, last.month - 1, last.day);
  let total = 0;
  for (; dayMs <= lastDayMs; dayMs += 86400000) {
    const d = new Date(dayMs);
    const [y, m, dd] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
    if (!calendar.workingDays.includes(DAY_KEYS[d.getUTCDay()])) continue;
    if (holidays.has(ymd(y, m, dd))) continue;
    const open = wallToUtcMs(y, m, dd, sh, sm, calendar.timezone);
    const close = wallToUtcMs(y, m, dd, eh, em, calendar.timezone);
    const start = Math.max(open, lo);
    const end = Math.min(close, hi);
    if (end > start) total += end - start;
  }
  return (sign * total) / 3600000;
}

describe('input bounds (SLA-HOURS-006)', () => {
  // @spec SLA-HOURS-006
  it('raises SlaTimeRangeError for an instant one second before 2000-01-01T00:00:00Z', () => {
    expect(() => add(BEFORE_LOWER_BOUND, 1)).toThrow(SlaTimeRangeError);
    expect(() => between(BEFORE_LOWER_BOUND, '2026-09-28T14:00:00.000Z')).toThrow(SlaTimeRangeError);
    expect(() => between('2026-09-28T14:00:00.000Z', BEFORE_LOWER_BOUND)).toThrow(SlaTimeRangeError);
  });

  // @spec SLA-HOURS-017
  it('raises SlaTimeRangeError from nextOpening and isWorkday for an instant before 2000-01-01T00:00:00Z', () => {
    expect(() => opening(BEFORE_LOWER_BOUND)).toThrow(SlaTimeRangeError);
    expect(() => businessDay(BEFORE_LOWER_BOUND)).toThrow(SlaTimeRangeError);
    expect(() => opening('1926-10-08T14:00:00.000Z')).toThrow(SlaTimeRangeError);
    expect(() => businessDay('0026-10-08T14:00:00.000Z')).toThrow(SlaTimeRangeError);
  });

  // @spec SLA-HOURS-006
  it('raises SlaTimeRangeError for an instant two years plus 1 ms after the caller-supplied now', () => {
    expect(() => add(PAST_UPPER_BOUND, 1)).toThrow(SlaTimeRangeError);
    expect(() => between('2026-09-28T14:00:00.000Z', PAST_UPPER_BOUND)).toThrow(SlaTimeRangeError);
    expect(() => between(PAST_UPPER_BOUND, '2026-09-28T14:00:00.000Z')).toThrow(SlaTimeRangeError);
  });

  // Changed from the staged expectation (nextOpening also raising past the
  // upper bound): the SLA design, Business-hour arithmetic rule 5 and the
  // Decisions row "Input bounds without a current time", gives nextOpening and
  // isWorkday no current time, so they check only the lower bound.
  // @spec SLA-HOURS-017, SLA-HOURS-018
  it('applies no upper bound in nextOpening and isWorkday, which take no current time', () => {
    // Monday 2028-10-09 08:00:00.001 local opens at 09:00 local (13:00Z).
    expect(iso(opening(PAST_UPPER_BOUND))).toBe('2028-10-09T13:00:00.000Z');
    expect(businessDay(PAST_UPPER_BOUND)).toBe(true);
    // Saturday 2031-01-04 opens Monday 2031-01-06 09:00 EST (14:00Z).
    expect(iso(opening('2031-01-04T15:00:00.000Z'))).toBe('2031-01-06T14:00:00.000Z');
  });

  // @spec SLA-HOURS-017
  it('accepts the lower bound itself in nextOpening and isWorkday', () => {
    expect(businessDay(LOWER_BOUND, UTC_CAL)).toBe(false); // Saturday 2000-01-01
    expect(businessDay('2000-01-03T00:00:00.000Z', UTC_CAL)).toBe(true); // Monday
  });

  // @spec SLA-HOURS-006
  it('makes SlaTimeRangeError an Error subclass', () => {
    let caught = null;
    try {
      add(BEFORE_LOWER_BOUND, 1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SlaTimeRangeError);
    expect(caught).toBeInstanceOf(Error);
  });

  // @spec SLA-HOURS-006
  it('accepts the lower bound itself', () => {
    // Saturday 2000-01-01 00:00 UTC opens Monday 2000-01-03 09:00 UTC.
    expect(iso(opening(LOWER_BOUND, UTC_CAL))).toBe('2000-01-03T09:00:00.000Z');
    expect(iso(add(LOWER_BOUND, 1, UTC_CAL))).toBe('2000-01-03T10:00:00.000Z');
  });

  // @spec SLA-HOURS-006
  it('accepts an instant 730 days after now', () => {
    // Sunday 2028-10-08 08:00 local opens Monday 2028-10-09 09:00 EDT; + 1 h is 10:00 EDT.
    expect(iso(opening(INSIDE_UPPER_BOUND))).toBe('2028-10-09T13:00:00.000Z');
    expect(iso(add(INSIDE_UPPER_BOUND, 1))).toBe('2028-10-09T14:00:00.000Z');
    expect(between('2028-10-06T13:00:00.000Z', INSIDE_UPPER_BOUND)).toBe(9); // Friday 09:00 local to Sunday
  });

  // @spec SLA-HOURS-006, SLA-HOURS-016
  it('measures the upper bound from the caller-supplied now, not from a clock', () => {
    const laterNow = '2027-06-01T00:00:00.000Z';
    // Monday 2028-10-09 08:00 local (12:00Z) + 1 h, under a now that puts it inside the bounds.
    expect(iso(add(PAST_UPPER_BOUND, 1, ET, laterNow))).toBe('2028-10-09T14:00:00.000Z');
    expect(() => add(PAST_UPPER_BOUND, 1, ET, NOW)).toThrow(SlaTimeRangeError);
    // businessHoursBetween reads its fourth argument as the current time the same way.
    const from = '2028-10-06T13:00:00.000Z';
    expect(between(from, PAST_UPPER_BOUND, ET, laterNow)).toBeCloseTo(refBusinessHours(from, PAST_UPPER_BOUND, ET), 9);
    expect(() => between(from, PAST_UPPER_BOUND, ET, NOW)).toThrow(SlaTimeRangeError);
  });
});

describe('validDate (SLA-HOURS-010)', () => {
  // @spec SLA-HOURS-010
  it('rejects null, undefined and the empty string instead of parsing them as 1970', () => {
    expect(validDate(null)).toBeNull();
    expect(validDate(undefined)).toBeNull();
    expect(validDate('')).toBeNull();
  });

  // @spec SLA-HOURS-010
  it('rejects an unparseable string and accepts an ISO instant', () => {
    expect(validDate('not-a-date')).toBeNull();
    const parsed = validDate('2026-10-09T12:00:00.000Z');
    expect(parsed).not.toBeNull();
    expect(iso(parsed)).toBe('2026-10-09T12:00:00.000Z');
  });
});

describe('two-digit years (SLA-HOURS-011)', () => {
  // @spec SLA-HOURS-011
  it('builds year 0026 for year 26, not 1926', () => {
    const result = localToUtc({ year: 26, month: 3, day: 9, hour: 9, minute: 0, second: 0 }, 'UTC');
    const ms = result instanceof Date ? result.getTime() : new Date(result).getTime();
    expect(new Date(ms).getUTCFullYear()).toBe(26);
    expect(iso(result)).toBe('0026-03-09T09:00:00.000Z');
  });

  // @spec SLA-HOURS-011
  it('keeps year 99 as 0099 in a zone with an offset', () => {
    const result = localToUtc({ year: 99, month: 6, day: 15, hour: 12, minute: 0, second: 0 }, 'Asia/Karachi');
    const ms = result instanceof Date ? result.getTime() : new Date(result).getTime();
    expect(new Date(ms).getUTCFullYear()).toBe(99);
    expect(new Date(ms).getUTCMonth()).toBe(5);
    expect(new Date(ms).getUTCDate()).toBe(15);
  });
});

describe('cached formatter (SLA-HOURS-012)', () => {
  // @spec SLA-HOURS-012
  it('returns the same Intl.DateTimeFormat instance for repeated calls with one timezone', () => {
    const first = formatterFor('America/New_York');
    expect(first).toBeInstanceOf(Intl.DateTimeFormat);
    expect(formatterFor('America/New_York')).toBe(first);
    expect(first.resolvedOptions().timeZone).toBe('America/New_York');
  });

  // @spec SLA-HOURS-012
  it('keeps one formatter per timezone', () => {
    const karachi = formatterFor('Asia/Karachi');
    expect(karachi).not.toBe(formatterFor('America/New_York'));
    expect(karachi.resolvedOptions().timeZone).toBe('Asia/Karachi');
    expect(formatterFor('Asia/Karachi')).toBe(karachi);
  });
});

describe('long ranges (SLA-HOURS-013)', () => {
  // Monday 2025-01-06 00:00 local to Monday 2027-01-04 00:00 local: exactly 104 weeks.
  const FROM = '2025-01-06T05:00:00.000Z';
  const TO = '2027-01-04T05:00:00.000Z';
  // Five weekday holidays in range, one Saturday holiday (no effect), and one
  // weekday holiday on each side outside the range (no effect).
  const HOLIDAYS = holidayList([
    '2025-01-01', // Wednesday, before the range
    '2025-07-04', // Friday
    '2025-11-22', // Saturday
    '2025-12-25', // Thursday
    '2026-07-03', // Friday
    '2026-11-26', // Thursday
    '2026-12-25', // Friday
    '2027-01-05', // Tuesday, after the range
  ]);
  const CAL = { ...ET, holidays: HOLIDAYS };

  // @spec SLA-HOURS-013
  it('equals weekly hours times 104 weeks minus the holiday hours, and the day-by-day reference', () => {
    const expected = 104 * 45 - 5 * 9; // 4635
    expect(refBusinessHours(FROM, TO, CAL)).toBe(expected);
    expect(between(FROM, TO, CAL)).toBe(expected);
  });

  // @spec SLA-HOURS-013
  it('gives the same 104-week total with no holidays', () => {
    expect(between(FROM, TO, ET)).toBe(104 * 45);
  });

  // @spec SLA-HOURS-013
  it('matches the reference when both ends fall in partial weeks', () => {
    // Wednesday 2025-01-08 10:30 local to Tuesday 2026-12-29 15:15 local.
    const from = '2025-01-08T15:30:00.000Z';
    const to = '2026-12-29T20:15:00.000Z';
    const expected = refBusinessHours(from, to, CAL);
    // 104 weeks less the 5 holidays, less Monday, Tuesday and 09:00 to 10:30 Wednesday at the start,
    // less 15:15 to 18:00 Tuesday and the Wednesday, Thursday and Friday after it at the end.
    expect(expected).toBe(104 * 45 - 5 * 9 - (9 + 9 + 1.5) - (2.75 + 9 + 9 + 9)); // 4585.75
    expect(between(from, to, CAL)).toBeCloseTo(expected, 9);
    expect(between(to, from, CAL)).toBeCloseTo(-expected, 9);
  });

  // @spec SLA-HOURS-013
  it('matches the reference when the ends fall on a weekend and on a holiday', () => {
    const from = '2025-07-04T16:00:00.000Z'; // Friday holiday, 12:00 local
    const to = '2026-11-28T15:00:00.000Z'; // Saturday 10:00 local
    expect(between(from, to, CAL)).toBeCloseTo(refBusinessHours(from, to, CAL), 9);
  });

  // @spec SLA-HOURS-013
  it('matches the reference for a non-default calendar (Asia/Karachi, sun to thu, 08:00 to 16:30)', () => {
    const karachi = {
      timezone: 'Asia/Karachi',
      businessStartLocal: '08:00',
      businessEndLocal: '16:30',
      workingDays: ['sun', 'mon', 'tue', 'wed', 'thu'],
      holidays: holidayList(['2025-03-31', '2025-08-14', '2026-02-05', '2026-03-23', '2026-08-14']),
      holidaysCoveredThroughDate: '2026-12-31',
    };
    const from = '2025-01-07T06:45:00.000Z'; // Tuesday 11:45 local
    const to = '2026-12-31T09:20:00.000Z'; // Thursday 14:20 local
    const expected = refBusinessHours(from, to, karachi);
    expect(expected).toBeCloseTo(4363.083333, 5);
    expect(between(from, to, karachi)).toBeCloseTo(expected, 9);
  });
});

describe('cost (SLA-HOURS-014)', () => {
  // A holiday list across the whole bounded range: three dates a year, some on weekends.
  const LONG_HOLIDAYS = [];
  for (let year = 2000; year <= 2028; year += 1) {
    LONG_HOLIDAYS.push(`${year}-01-02`, `${year}-07-03`, `${year}-11-26`);
  }
  const CAL = { ...ET, holidays: holidayList(LONG_HOLIDAYS) };

  const median = (values) => {
    const sorted = [...values].sort((x, y) => x - y);
    return (sorted[24] + sorted[25]) / 2;
  };
  const time50 = (fn) => {
    fn(); // one warm-up call (SLA-HOURS-014: steady state after one warm-up call)
    const samples = [];
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now();
      fn();
      samples.push(performance.now() - t0);
    }
    return median(samples);
  };

  // @spec SLA-HOURS-014
  it('runs businessHoursBetween over the whole bounded range in a median under 10 ms (50 calls)', () => {
    const from = '2000-01-03T14:00:00.000Z'; // Monday 09:00 local
    const result = between(from, INSIDE_UPPER_BOUND, CAL);
    expect(refBusinessHours(from, INSIDE_UPPER_BOUND, CAL)).toBe(66996);
    expect(result).toBeCloseTo(66996, 6);
    expect(time50(() => between(from, INSIDE_UPPER_BOUND, CAL))).toBeLessThan(10);
  });

  // @spec SLA-HOURS-014
  it('runs addBusinessHours for 50,000 business hours (about 21 years) in a median under 10 ms (50 calls)', () => {
    const start = '2000-01-03T14:00:00.000Z';
    const end = add(start, 50000, CAL);
    expect(between(start, end, CAL)).toBeCloseTo(50000, 6);
    expect(time50(() => add(start, 50000, CAL))).toBeLessThan(10);
  });
});
