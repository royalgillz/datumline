// SLA business-hour arithmetic in the shared domain module
// (src/domain/businessHours.js): `addBusinessHours`, `businessHoursBetween`,
// `nextOpening`, `isWorkday` and `localToUtc`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Program Business
// Calendar, "Business-hour arithmetic" (rules 1 to 4), the calendar field table
// (one contiguous window per day, `holidaysCoveredThroughDate`), and from the
// Code modules table (`src/domain/businessHours.js`, sub-slice 2c). The module
// contract is the data-platform design, Module Map (slice 2), Shared domain
// module files.
//
// Ported Phase-1 tests. The 25 Phase-1 tests of isWorkday, nextOpening,
// addBusinessHours and businessHoursBetween
// (docs/reference/phase1-libs/tests/businessHours.test.js) are ported under
// DATA-DOMAIN-011 into the "Phase-1 port" describe blocks below. They keep
// every expected instant and number. The adaptations, all named by the SLA
// design: the calendar is the `programCalendars` value shape (`timezone`,
// `businessStartLocal`, `businessEndLocal`, `workingDays` as lower-case day
// keys, `holidays`, `holidaysCoveredThroughDate`) instead of
// `businessStart`/`businessEnd`/weekday numbers; the calendar, and for
// addBusinessHours and businessHoursBetween the caller's `now`, are explicit
// arguments (SLA design, Business-hour arithmetic and its Decisions row
// "Business-hour function arguments"; SLA-HOURS-016, DATA-DOMAIN-004); instants are
// written as UTC ISO strings computed by hand from the Phase-1 wall-clock
// inputs (America/New_York is UTC-4 until 2026-11-01 and UTC-5 after). The
// Phase-1 test "has no holiday calendar" becomes "a public holiday not listed
// in the calendar is a working day": the SLA design adds per-program holiday
// lists, and with none listed the expected value is unchanged. The 5 Phase-1
// `formatBusinessDuration` tests are not ported here: the function is not in
// the SLA design's shared domain function list (duration display belongs to
// the UI formatter).
//
// Signatures (SLA design, Business-hour arithmetic; SLA-HOURS-016):
// addBusinessHours(startIso, hours, calendar, now),
// businessHoursBetween(fromIso, toIso, calendar, now), nextOpening(atIso,
// calendar) and isWorkday(dateIso, calendar). Every call below goes through
// the adapters in the "Call adapters" block. The design does not fix the
// return type of the instant functions, so returned instants may be a Date,
// an ISO string or epoch ms: `iso()` reads all three.
//
// Not asserted, because no design or spec fixes it: the return type of the
// instant functions, the exact error type for an unparseable instant other than
// the Phase-1 null result of businessHoursBetween.
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as businessHoursModule from '../../src/domain/businessHours.js';
import {
  addBusinessHours,
  businessHoursBetween,
  nextOpening,
  isWorkday,
  localToUtc,
} from '../../src/domain/businessHours.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Caller-supplied current time for every call (Friday 2026-10-09, 08:00 local). */
const NOW = '2026-10-09T12:00:00.000Z';

const WEEKDAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']);

/** The default program calendar (SLA-CAL-010): America/New_York, 09:00 to 18:00, mon to fri, no holidays listed. */
const ET = Object.freeze({
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: WEEKDAYS,
  holidays: Object.freeze([]),
  holidaysCoveredThroughDate: '2027-12-31',
});

/** The same calendar in Asia/Karachi (UTC+5, no DST). */
const PKT = Object.freeze({ ...ET, timezone: 'Asia/Karachi' });

const withHolidays = (calendar, ...dates) => ({
  ...calendar,
  holidays: dates.map((holidayDate) => ({ holidayDate, label: `Test holiday ${holidayDate}` })),
});

// ---- Call adapters (SLA-HOURS-016 signatures) ----
const add = (start, hours, calendar = ET, now = NOW) => addBusinessHours(start, hours, calendar, now);
const between = (from, to, calendar = ET, now = NOW) => businessHoursBetween(from, to, calendar, now);
const opening = (at, calendar = ET) => nextOpening(at, calendar);
const businessDay = (at, calendar = ET) => isWorkday(at, calendar);
/** Normalizes a returned instant (Date, ISO string or epoch ms) to an ISO string. */
const iso = (value) => new Date(value instanceof Date ? value.getTime() : value).toISOString();

describe('shared domain module', () => {
  // @spec SLA-HOURS-001
  it('exports the five arithmetic functions from src/domain/businessHours.js', () => {
    for (const name of ['addBusinessHours', 'businessHoursBetween', 'nextOpening', 'isWorkday', 'localToUtc']) {
      expect(typeof businessHoursModule[name], name).toBe('function');
    }
  });

  // @spec SLA-HOURS-016
  it('declares the calendar, and the current time where the function bounds its input, as explicit positional arguments', () => {
    // addBusinessHours(startIso, hours, calendar, now), businessHoursBetween(fromIso, toIso, calendar, now),
    // nextOpening(atIso, calendar), isWorkday(dateIso, calendar).
    expect(addBusinessHours.length).toBe(4);
    expect(businessHoursBetween.length).toBe(4);
    expect(nextOpening.length).toBe(2);
    expect(isWorkday.length).toBe(2);
  });

  // @spec SLA-HOURS-016
  it('reads the window and working days only from the calendar argument', () => {
    // The same instant and hours under two calendars give two answers.
    const late = { ...ET, businessStartLocal: '10:00', businessEndLocal: '19:00' };
    expect(iso(add('2026-09-28T11:00:00.000Z', 1, ET))).toBe('2026-09-28T14:00:00.000Z');
    expect(iso(add('2026-09-28T11:00:00.000Z', 1, late))).toBe('2026-09-28T15:00:00.000Z');
    expect(iso(opening('2026-09-28T11:00:00.000Z', late))).toBe('2026-09-28T14:00:00.000Z');
    const weekend = { ...ET, workingDays: ['sat', 'sun'] };
    expect(businessDay('2026-10-03T14:00:00.000Z', weekend)).toBe(true);
    expect(businessDay('2026-10-03T14:00:00.000Z', ET)).toBe(false);
  });

  // @spec SLA-HOURS-001
  it('keeps the arithmetic pure: no ambient clock, randomness, file system or environment access', () => {
    const source = readFileSync(path.join(repoRoot, 'src', 'domain', 'businessHours.js'), 'utf8');
    expect(source).not.toMatch(/Date\.now\s*\(/);
    expect(source).not.toMatch(/new Date\(\s*\)/);
    expect(source).not.toMatch(/Math\.random\s*\(/);
    expect(source).not.toMatch(/process\.env/);
    expect(source).not.toMatch(/from\s+['"](node:|fs|react)/);
  });
});

// ---------------------------------------------------------------------------
// Phase-1 port (25 tests)
// ---------------------------------------------------------------------------

describe('Phase-1 port: isWorkday', () => {
  // @spec SLA-HOURS-003, DATA-DOMAIN-011
  it('treats Monday through Friday as working days', () => {
    expect(businessDay('2026-09-28T14:00:00.000Z')).toBe(true); // Monday 10:00 local
    expect(businessDay('2026-10-02T14:00:00.000Z')).toBe(true); // Friday 10:00 local
  });

  // @spec SLA-HOURS-003, DATA-DOMAIN-011
  it('excludes Saturday and Sunday', () => {
    expect(businessDay('2026-10-03T14:00:00.000Z')).toBe(false); // Saturday 10:00 local
    expect(businessDay('2026-10-04T14:00:00.000Z')).toBe(false); // Sunday 10:00 local
  });

  // Rewritten from the Phase-1 test titled
  // "has no holiday calendar - a public holiday is a normal working day":
  // the SLA design (Program Business Calendar, Holidays) makes holidays
  // per-program calendar data, so the kept expected value holds for a
  // calendar that lists no holidays (the listed-holiday half is under rule 2).
  // @spec SLA-HOURS-003, DATA-DOMAIN-011
  it('treats a public holiday that the calendar does not list as a normal working day', () => {
    expect(businessDay('2026-12-25T15:00:00.000Z')).toBe(true); // Christmas, a Friday, 10:00 local
  });
});

describe('Phase-1 port: nextOpening', () => {
  // @spec SLA-HOURS-004, SLA-HOURS-018, DATA-DOMAIN-011
  it('returns the instant unchanged when already inside the window', () => {
    expect(iso(opening('2026-09-28T15:30:00.000Z'))).toBe('2026-09-28T15:30:00.000Z'); // Monday 11:30 local
  });

  // @spec SLA-HOURS-004, SLA-HOURS-018, DATA-DOMAIN-011
  it('advances a before-hours instant to the same-day open', () => {
    // Monday 06:15 local to Monday 09:00 local.
    expect(iso(opening('2026-09-28T10:15:00.000Z'))).toBe('2026-09-28T13:00:00.000Z');
  });

  // @spec SLA-HOURS-004, SLA-HOURS-018, DATA-DOMAIN-011
  it('rolls an after-hours instant to the next working day open', () => {
    // Monday 19:30 local to Tuesday 09:00 local.
    expect(iso(opening('2026-09-28T23:30:00.000Z'))).toBe('2026-09-29T13:00:00.000Z');
  });

  // @spec SLA-HOURS-004, SLA-HOURS-018, DATA-DOMAIN-011
  it('skips the weekend from a Friday evening', () => {
    // Friday 2026-10-02 20:00 local to Monday 2026-10-05 09:00 local.
    expect(iso(opening('2026-10-03T00:00:00.000Z'))).toBe('2026-10-05T13:00:00.000Z');
  });

  // @spec SLA-HOURS-004, SLA-HOURS-005, SLA-HOURS-018, DATA-DOMAIN-011
  it('treats the closing instant as outside the window', () => {
    // Monday 18:00 local to Tuesday 09:00 local.
    expect(iso(opening('2026-09-28T22:00:00.000Z'))).toBe('2026-09-29T13:00:00.000Z');
  });
});

describe('Phase-1 port: addBusinessHours', () => {
  // @spec SLA-HOURS-001, DATA-DOMAIN-011
  it('adds within a single day', () => {
    // Monday 10:00 local + 3 h = 13:00 local.
    expect(iso(add('2026-09-28T14:00:00.000Z', 3))).toBe('2026-09-28T17:00:00.000Z');
  });

  // @spec SLA-HOURS-004, DATA-DOMAIN-011
  it('spills across the close into the following morning', () => {
    // Monday 16:00 local + 4 h: 2 h to 18:00, then 09:00 to 11:00 Tuesday.
    expect(iso(add('2026-09-28T20:00:00.000Z', 4))).toBe('2026-09-29T15:00:00.000Z');
  });

  // @spec SLA-HOURS-005, DATA-DOMAIN-011
  it('consumes a full 9-hour business day exactly', () => {
    // Monday 09:00 local + 9 h = Monday 18:00 local.
    expect(iso(add('2026-09-28T13:00:00.000Z', 9))).toBe('2026-09-28T22:00:00.000Z');
  });

  // @spec SLA-HOURS-003, SLA-HOURS-004, DATA-DOMAIN-011
  it('skips the weekend', () => {
    // Friday 2026-10-02 16:00 local + 4 h: 2 h Friday, 2 h Monday morning (11:00 local).
    expect(iso(add('2026-10-02T20:00:00.000Z', 4))).toBe('2026-10-05T15:00:00.000Z');
  });

  // @spec SLA-HOURS-004, DATA-DOMAIN-011
  it('normalises a start outside business hours before adding', () => {
    // Sunday 2026-10-04 03:00 local behaves as Monday 09:00 local + 2 h.
    expect(iso(add('2026-10-04T07:00:00.000Z', 2))).toBe('2026-10-05T15:00:00.000Z');
  });

  // @spec SLA-HOURS-004, DATA-DOMAIN-011
  it('returns the next opening when adding zero hours', () => {
    // Monday 07:00 local to Monday 09:00 local.
    expect(iso(add('2026-09-28T11:00:00.000Z', 0))).toBe('2026-09-28T13:00:00.000Z');
  });

  // @spec SLA-HOURS-001, DATA-DOMAIN-011
  it('treats negative allowances as zero', () => {
    expect(iso(add('2026-09-28T14:00:00.000Z', -5))).toBe('2026-09-28T14:00:00.000Z');
  });

  // @spec SLA-HOURS-002, DATA-DOMAIN-011
  it('holds the 09:00-18:00 local window across a DST transition', () => {
    // US DST ends Sunday 2026-11-01. Friday 2026-10-30 16:00 EDT + 4 h is
    // Monday 2026-11-02 11:00 EST (16:00Z), not 10:00 local.
    expect(iso(add('2026-10-30T20:00:00.000Z', 4))).toBe('2026-11-02T16:00:00.000Z');
  });

  // @spec SLA-HOURS-002, DATA-DOMAIN-011
  it('applies the same rules in a non-US timezone', () => {
    // Asia/Karachi Monday 16:00 local (11:00Z) + 4 h = Tuesday 11:00 local (06:00Z).
    expect(iso(add('2026-09-28T11:00:00.000Z', 4, PKT))).toBe('2026-09-29T06:00:00.000Z');
  });
});

describe('Phase-1 port: businessHoursBetween', () => {
  // @spec SLA-HOURS-001, DATA-DOMAIN-011
  it('measures a simple intra-day span', () => {
    // Monday 10:00 to 14:00 local.
    expect(between('2026-09-28T14:00:00.000Z', '2026-09-28T18:00:00.000Z')).toBe(4);
  });

  // @spec SLA-HOURS-001, DATA-DOMAIN-011
  it('counts only in-window time across an overnight span', () => {
    // Monday 16:00 local to Tuesday 11:00 local = 2 h + 2 h.
    expect(between('2026-09-28T20:00:00.000Z', '2026-09-29T15:00:00.000Z')).toBe(4);
  });

  // @spec SLA-HOURS-003, DATA-DOMAIN-011
  it('excludes weekend time entirely', () => {
    // Friday 17:00 local to Monday 10:00 local = 1 h + 1 h.
    expect(between('2026-10-02T21:00:00.000Z', '2026-10-05T14:00:00.000Z')).toBe(2);
  });

  // @spec SLA-HOURS-003, DATA-DOMAIN-011
  it('returns zero for a span wholly outside business hours', () => {
    // Saturday 09:00 local to Sunday 17:00 local.
    expect(between('2026-10-03T13:00:00.000Z', '2026-10-04T21:00:00.000Z')).toBe(0);
  });

  // @spec SLA-HOURS-001, DATA-DOMAIN-011
  it('returns a negative value when the range is reversed', () => {
    expect(between('2026-09-28T18:00:00.000Z', '2026-09-28T14:00:00.000Z')).toBe(-4);
  });

  // @spec SLA-HOURS-001, DATA-DOMAIN-011
  it('returns zero for identical instants', () => {
    expect(between('2026-09-28T14:00:00.000Z', '2026-09-28T14:00:00.000Z')).toBe(0);
  });

  // @spec SLA-HOURS-010, DATA-DOMAIN-011
  it('returns null when either bound is unparseable', () => {
    expect(between('not-a-date', '2026-09-28T14:00:00.000Z')).toBeNull();
    expect(between('2026-09-28T14:00:00.000Z', undefined)).toBeNull();
  });

  // @spec SLA-HOURS-001, DATA-DOMAIN-011
  it('is the inverse of addBusinessHours', () => {
    const start = '2026-09-28T18:30:00.000Z'; // Monday 14:30 local
    const end = add(start, 12);
    expect(Math.round(between(start, end) * 100) / 100).toBe(12);
  });
});

// ---------------------------------------------------------------------------
// SLA design rules
// ---------------------------------------------------------------------------

describe('rule 1: wall-clock window across DST (SLA-HOURS-002)', () => {
  // @spec SLA-HOURS-002
  it('opens at 09:00 local on 2026-03-09 (EDT, 13:00Z), the Monday after DST starts', () => {
    // Monday 2026-03-09 01:00 local.
    expect(iso(opening('2026-03-09T05:00:00.000Z'))).toBe('2026-03-09T13:00:00.000Z');
  });

  // @spec SLA-HOURS-002
  it('opens at 09:00 local on 2026-11-02 (EST, 14:00Z), the Monday after DST ends', () => {
    // Monday 2026-11-02 01:00 local.
    expect(iso(opening('2026-11-02T06:00:00.000Z'))).toBe('2026-11-02T14:00:00.000Z');
  });

  // @spec SLA-HOURS-002
  it('carries hours over the spring-forward weekend into 09:00 local EDT', () => {
    // Friday 2026-03-06 17:00 EST (22:00Z) + 2 h: 1 h Friday, then 09:00 to 10:00 EDT Monday.
    expect(iso(add('2026-03-06T22:00:00.000Z', 2))).toBe('2026-03-09T14:00:00.000Z');
  });

  // @spec SLA-HOURS-002
  it('counts exactly 18 business hours from Friday 09:00 EDT to Monday 18:00 EST across fall-back', () => {
    expect(between('2026-10-30T13:00:00.000Z', '2026-11-02T23:00:00.000Z')).toBe(18);
  });

  // @spec SLA-HOURS-002
  it('measures a full business day as 9 hours on both sides of each DST change', () => {
    expect(between('2026-03-06T14:00:00.000Z', '2026-03-06T23:00:00.000Z')).toBe(9); // Friday, EST
    expect(between('2026-03-09T13:00:00.000Z', '2026-03-09T22:00:00.000Z')).toBe(9); // Monday, EDT
    expect(between('2026-10-30T13:00:00.000Z', '2026-10-30T22:00:00.000Z')).toBe(9); // Friday, EDT
    expect(between('2026-11-02T14:00:00.000Z', '2026-11-02T23:00:00.000Z')).toBe(9); // Monday, EST
  });
});

describe('rule 2: business day (SLA-HOURS-003)', () => {
  const THANKSGIVING = withHolidays(ET, '2026-11-26');

  // @spec SLA-HOURS-003
  it('treats a weekday listed in holidays as not a business day', () => {
    expect(businessDay('2026-11-26T15:00:00.000Z', THANKSGIVING)).toBe(false); // Thursday 10:00 local
    expect(businessDay('2026-11-26T15:00:00.000Z', ET)).toBe(true);
  });

  // @spec SLA-HOURS-003
  it('reads the holiday date in the calendar timezone, not in UTC', () => {
    // 2026-11-27T02:00Z is Thursday 2026-11-26 21:00 local: the holiday.
    expect(businessDay('2026-11-27T02:00:00.000Z', THANKSGIVING)).toBe(false);
    // 2026-11-26T04:00Z is Wednesday 2026-11-25 23:00 local: not the holiday.
    expect(businessDay('2026-11-26T04:00:00.000Z', THANKSGIVING)).toBe(true);
  });

  // @spec SLA-HOURS-003
  it('treats a day outside workingDays as not a business day even with no holiday', () => {
    const tueToSat = { ...ET, workingDays: ['tue', 'wed', 'thu', 'fri', 'sat'] };
    expect(businessDay('2026-09-28T14:00:00.000Z', tueToSat)).toBe(false); // Monday
    expect(businessDay('2026-10-03T14:00:00.000Z', tueToSat)).toBe(true); // Saturday
  });

  // @spec SLA-HOURS-003
  it('skips a listed holiday when adding and when measuring business hours', () => {
    // Wednesday 2026-11-25 17:00 local + 2 h: 1 h Wednesday, Thursday is the holiday, 09:00 to 10:00 Friday.
    expect(iso(add('2026-11-25T22:00:00.000Z', 2, THANKSGIVING))).toBe('2026-11-27T15:00:00.000Z');
    // Wednesday 09:00 local to Friday 18:00 local: 27 h without the holiday, 18 h with it.
    expect(between('2026-11-25T14:00:00.000Z', '2026-11-27T23:00:00.000Z', ET)).toBe(27);
    expect(between('2026-11-25T14:00:00.000Z', '2026-11-27T23:00:00.000Z', THANKSGIVING)).toBe(18);
  });
});

describe('rule 3: start outside the window (SLA-HOURS-004)', () => {
  // @spec SLA-HOURS-004
  it('counts a stage opened Friday 2026-10-09 20:00 local from Monday 09:00 local', () => {
    // Friday 20:00 EDT is 2026-10-10T00:00Z; + 1 h is Monday 2026-10-12 10:00 local.
    expect(iso(add('2026-10-10T00:00:00.000Z', 1))).toBe('2026-10-12T14:00:00.000Z');
  });

  // @spec SLA-HOURS-004, SLA-HOURS-003
  it('starts at 09:00 local Tuesday when Monday 2026-10-12 is a holiday', () => {
    const columbusDay = withHolidays(ET, '2026-10-12');
    expect(iso(add('2026-10-10T00:00:00.000Z', 1, columbusDay))).toBe('2026-10-13T14:00:00.000Z');
  });
});

describe('rule 4: deadline on the close (SLA-HOURS-005)', () => {
  // @spec SLA-HOURS-005
  it('returns Monday 18:00 local for Monday 09:00 plus 9 hours, not Tuesday 09:00', () => {
    const deadline = iso(add('2026-09-28T13:00:00.000Z', 9));
    expect(deadline).toBe('2026-09-28T22:00:00.000Z');
    expect(deadline).not.toBe('2026-09-29T13:00:00.000Z');
  });

  // @spec SLA-HOURS-005
  it('lands on the close when the hours consume the rest of a later day', () => {
    // Monday 16:00 local + 11 h: 2 h Monday, 9 h Tuesday, ending Tuesday 18:00 local.
    expect(iso(add('2026-09-28T20:00:00.000Z', 11))).toBe('2026-09-29T22:00:00.000Z');
  });

  // @spec SLA-HOURS-005
  it('lands on Friday 18:00 local, not Monday 09:00, when the hours end on Friday', () => {
    // Friday 2026-10-02 14:00 local + 4 h.
    expect(iso(add('2026-10-02T18:00:00.000Z', 4))).toBe('2026-10-02T22:00:00.000Z');
  });
});

describe('one contiguous window per business day (SLA-CAL-012)', () => {
  // @spec SLA-CAL-012
  it('counts the whole window of a day, midday included, with no split', () => {
    // Monday 00:00 local to Tuesday 00:00 local.
    expect(between('2026-09-28T04:00:00.000Z', '2026-09-29T04:00:00.000Z')).toBe(9);
    // Monday 12:00 to 14:00 local: no lunch break is excluded.
    expect(between('2026-09-28T16:00:00.000Z', '2026-09-28T18:00:00.000Z')).toBe(2);
  });

  // @spec SLA-CAL-012
  it('derives the day from the window ends for a non-default window (08:00 to 17:30 is 9.5 hours)', () => {
    const longDay = { ...ET, businessStartLocal: '08:00', businessEndLocal: '17:30' };
    expect(between('2026-09-28T04:00:00.000Z', '2026-09-29T04:00:00.000Z', longDay)).toBe(9.5);
    // Monday 08:00 local + 9.5 h ends at that day's close, 17:30 local.
    expect(iso(add('2026-09-28T12:00:00.000Z', 9.5, longDay))).toBe('2026-09-28T21:30:00.000Z');
  });

  // @spec SLA-CAL-012
  it('has no half-day closures: a holiday removes a whole day and nothing else', () => {
    const cal = withHolidays(ET, '2026-09-29');
    // Monday 00:00 local to Thursday 00:00 local: 3 working days, 1 a holiday.
    expect(between('2026-09-28T04:00:00.000Z', '2026-10-01T04:00:00.000Z', cal)).toBe(18);
  });
});

describe('holiday coverage end (SLA-CAL-015)', () => {
  const covered = {
    ...withHolidays(ET, '2026-12-25'),
    holidaysCoveredThroughDate: '2026-12-31',
  };

  // @spec SLA-CAL-015
  it('treats an unlisted working day after holidaysCoveredThroughDate as a business day', () => {
    // Friday 2027-01-01 (a federal holiday, but not listed) 10:00 local.
    expect(businessDay('2027-01-01T15:00:00.000Z', covered)).toBe(true);
  });

  // @spec SLA-CAL-015
  it('counts hours on that day when adding past the coverage date', () => {
    // Thursday 2026-12-31 17:00 local + 2 h: 1 h Thursday, then 09:00 to 10:00 Friday 2027-01-01.
    expect(iso(add('2026-12-31T22:00:00.000Z', 2, covered))).toBe('2027-01-01T15:00:00.000Z');
  });

  // @spec SLA-CAL-015
  it('still excludes a non-working day after the coverage date', () => {
    expect(businessDay('2027-01-02T15:00:00.000Z', covered)).toBe(false); // Saturday
  });
});

describe('localToUtc', () => {
  // @spec SLA-HOURS-001, SLA-HOURS-002
  it('converts wall-clock parts to the UTC instant on both sides of a DST change', () => {
    expect(iso(localToUtc({ year: 2026, month: 3, day: 9, hour: 9, minute: 0, second: 0 }, 'America/New_York')))
      .toBe('2026-03-09T13:00:00.000Z');
    expect(iso(localToUtc({ year: 2026, month: 11, day: 2, hour: 9, minute: 0, second: 0 }, 'America/New_York')))
      .toBe('2026-11-02T14:00:00.000Z');
    expect(iso(localToUtc({ year: 2026, month: 9, day: 28, hour: 16, minute: 0, second: 0 }, 'Asia/Karachi')))
      .toBe('2026-09-28T11:00:00.000Z');
  });
});
