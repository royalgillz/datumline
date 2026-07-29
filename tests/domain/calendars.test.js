// Program calendar validation and US federal holidays in the shared domain
// module (src/domain/calendars.js): `validateCalendar` and `usFederalHolidays`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Program Business
// Calendar (the field table and Holidays) and the Code modules table
// (`src/domain/calendars.js`: `usFederalHolidays`, `validateCalendar` and the
// calendar defaults, sub-slice 2c):
//   - `timezone` is one of America/New_York, America/Chicago, America/Denver,
//     America/Los_Angeles, Asia/Karachi, UTC;
//   - `businessStartLocal` and `businessEndLocal` are 24-hour "HH:MM" in
//     quarter-hour steps, end later than start on the same day;
//   - `workingDays` is non-empty, unique, from mon to sun;
//   - each holiday is `{ holidayDate, label }`: `holidayDate` YYYY-MM-DD and
//     unique, `label` 2 to 60 characters;
//   - `holidaysCoveredThroughDate` is YYYY-MM-DD;
//   - `usFederalHolidays(year)` gives the observed dates: a Saturday holiday on
//     the Friday before, a Sunday holiday on the Monday after;
//   - an observed date belongs to the list of the year in which it falls: when
//     January 1 of year + 1 is a Saturday, usFederalHolidays(year) lists
//     December 31 of year, and usFederalHolidays(year + 1) has no New Year's
//     Day entry (Holidays, and the Decisions row "Observed New Year's Day
//     across a year boundary"; SLA-CAL-018).
//
// Result shape: the design does not fix what `validateCalendar` returns. The
// `outcome` helper reads the shared validation shape `{ ok, value, fields }`
// (data-platform design, Shared Domain Module, Schema validation) and also
// accepts a thrown error carrying `fields`; failing paths are dotted with
// numeric array indexes (Error envelope). `usFederalHolidays` entries are read
// as the holiday value `{ holidayDate, label }` or as a bare date string.
//
// Not asserted, because no design or spec fixes it: the display messages; the
// index reported for a duplicate holiday date or working day (either occurrence,
// or the list path itself, is accepted); the order of the returned list; the
// holiday labels.
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { usFederalHolidays, validateCalendar } from '../../src/domain/calendars.js';

/** A valid calendar value: the default calendar with two holidays. */
const VALID = Object.freeze({
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']),
  holidays: Object.freeze([
    Object.freeze({ holidayDate: '2026-11-26', label: 'Thanksgiving Day' }),
    Object.freeze({ holidayDate: '2026-12-25', label: 'Christmas Day' }),
  ]),
  holidaysCoveredThroughDate: '2027-12-31',
});

const withChange = (change) => ({ ...VALID, ...change });

/** Runs validateCalendar and returns { ok, paths }. */
function outcome(value) {
  let result;
  try {
    result = validateCalendar(value);
  } catch (error) {
    return { ok: false, paths: Object.keys(error?.fields ?? {}) };
  }
  return { ok: result.ok === true, paths: Object.keys(result.fields ?? {}) };
}

const expectAccepted = (value) => {
  const result = outcome(value);
  expect(result.paths).toEqual([]);
  expect(result.ok).toBe(true);
};

const expectRejectedAt = (value, path) => {
  const result = outcome(value);
  expect(result.ok).toBe(false);
  expect(result.paths).toContain(path);
};

const expectRejectedAtOneOf = (value, paths) => {
  const result = outcome(value);
  expect(result.ok).toBe(false);
  expect(result.paths.some((p) => paths.includes(p)), `paths ${JSON.stringify(result.paths)}`).toBe(true);
};

const dateOf = (holiday) => (typeof holiday === 'string' ? holiday : holiday.holidayDate);

describe('validateCalendar: baseline', () => {
  // @spec SLA-CAL-004, SLA-CAL-005, SLA-CAL-006, SLA-CAL-007, SLA-CAL-008, SLA-CAL-009, SLA-CAL-017
  it('accepts the default calendar with two holidays', () => {
    expectAccepted(VALID);
  });
});

describe('validateCalendar: timezone (SLA-CAL-004)', () => {
  const ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Asia/Karachi', 'UTC'];

  for (const timezone of ZONES) {
    // @spec SLA-CAL-004
    it(`accepts ${timezone}`, () => {
      expectAccepted(withChange({ timezone }));
    });
  }

  // @spec SLA-CAL-004
  it('rejects Europe/London, a valid IANA zone outside the list, at timezone', () => {
    expectRejectedAt(withChange({ timezone: 'Europe/London' }), 'timezone');
  });

  // @spec SLA-CAL-004
  it('rejects a lower-case variant and an empty zone at timezone', () => {
    expectRejectedAt(withChange({ timezone: 'utc' }), 'timezone');
    expectRejectedAt(withChange({ timezone: '' }), 'timezone');
  });
});

describe('validateCalendar: business window (SLA-CAL-005, SLA-CAL-006)', () => {
  // @spec SLA-CAL-005
  it("rejects '9:00', '09:10' and '24:00' as businessStartLocal", () => {
    for (const value of ['9:00', '09:10', '24:00']) {
      expectRejectedAt(withChange({ businessStartLocal: value, businessEndLocal: '23:45' }), 'businessStartLocal');
    }
  });

  // @spec SLA-CAL-005
  it("rejects '9:00', '09:10' and '24:00' as businessEndLocal", () => {
    for (const value of ['9:00', '09:10', '24:00']) {
      expectRejectedAt(withChange({ businessStartLocal: '00:00', businessEndLocal: value }), 'businessEndLocal');
    }
  });

  // @spec SLA-CAL-005
  it('accepts quarter-hour values from 00:00 to 23:45', () => {
    expectAccepted(withChange({ businessStartLocal: '00:00', businessEndLocal: '23:45' }));
    expectAccepted(withChange({ businessStartLocal: '08:15', businessEndLocal: '17:30' }));
    expectAccepted(withChange({ businessStartLocal: '07:45', businessEndLocal: '16:00' }));
  });

  // @spec SLA-CAL-006
  it('rejects an end equal to the start', () => {
    const result = outcome(withChange({ businessStartLocal: '09:00', businessEndLocal: '09:00' }));
    expect(result.ok).toBe(false);
    expect(result.paths.some((p) => p === 'businessEndLocal' || p === 'businessStartLocal')).toBe(true);
  });

  // @spec SLA-CAL-006
  it('rejects an end before the start (no window over midnight)', () => {
    const result = outcome(withChange({ businessStartLocal: '18:00', businessEndLocal: '09:00' }));
    expect(result.ok).toBe(false);
    expect(result.paths.some((p) => p === 'businessEndLocal' || p === 'businessStartLocal')).toBe(true);
  });

  // @spec SLA-CAL-006
  it('accepts an end one quarter-hour after the start', () => {
    expectAccepted(withChange({ businessStartLocal: '09:00', businessEndLocal: '09:15' }));
  });
});

describe('validateCalendar: working days (SLA-CAL-007)', () => {
  // @spec SLA-CAL-007
  it('rejects an empty list', () => {
    expectRejectedAtOneOf(withChange({ workingDays: [] }), ['workingDays']);
  });

  // @spec SLA-CAL-007
  it('rejects a duplicate day', () => {
    expectRejectedAtOneOf(withChange({ workingDays: ['mon', 'mon'] }), ['workingDays', 'workingDays.0', 'workingDays.1']);
  });

  // @spec SLA-CAL-007
  it("rejects the unknown key 'mon2'", () => {
    expectRejectedAtOneOf(withChange({ workingDays: ['mon', 'mon2'] }), ['workingDays', 'workingDays.1']);
  });

  // @spec SLA-CAL-007
  it("rejects a display label ('Mon') in place of a key", () => {
    expectRejectedAtOneOf(withChange({ workingDays: ['Mon'] }), ['workingDays', 'workingDays.0']);
  });

  // @spec SLA-CAL-007
  it('accepts a single day and all seven days', () => {
    expectAccepted(withChange({ workingDays: ['sun'] }));
    expectAccepted(withChange({ workingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }));
  });
});

describe('validateCalendar: holidays (SLA-CAL-008, SLA-CAL-009)', () => {
  // @spec SLA-CAL-008
  it("rejects '2026-13-01' at holidays.0.holidayDate", () => {
    expectRejectedAt(withChange({ holidays: [{ holidayDate: '2026-13-01', label: 'Bad month' }] }), 'holidays.0.holidayDate');
  });

  // @spec SLA-CAL-008
  it('rejects a date that is not YYYY-MM-DD', () => {
    expectRejectedAt(withChange({ holidays: [{ holidayDate: '2026-7-3', label: 'Short form' }] }), 'holidays.0.holidayDate');
    expectRejectedAt(withChange({ holidays: [{ holidayDate: '2026-07-03T00:00:00Z', label: 'Instant' }] }), 'holidays.0.holidayDate');
  });

  // @spec SLA-CAL-008
  it('rejects a duplicate holidayDate', () => {
    const holidays = [
      { holidayDate: '2026-12-25', label: 'Christmas Day' },
      { holidayDate: '2026-12-25', label: 'Christmas again' },
    ];
    expectRejectedAtOneOf(withChange({ holidays }), ['holidays', 'holidays.0.holidayDate', 'holidays.1.holidayDate']);
  });

  // @spec SLA-CAL-008
  it('accepts an empty holiday list', () => {
    expectAccepted(withChange({ holidays: [] }));
  });

  // @spec SLA-CAL-009
  it('rejects a 1-character label at holidays.0.label', () => {
    expectRejectedAt(withChange({ holidays: [{ holidayDate: '2026-12-25', label: 'X' }] }), 'holidays.0.label');
  });

  // @spec SLA-CAL-009
  it('rejects a 61-character label at holidays.1.label', () => {
    const holidays = [
      { holidayDate: '2026-11-26', label: 'Thanksgiving Day' },
      { holidayDate: '2026-12-25', label: 'L'.repeat(61) },
    ];
    expectRejectedAt(withChange({ holidays }), 'holidays.1.label');
  });

  // @spec SLA-CAL-009
  it('accepts labels of 2 and of 60 characters', () => {
    const holidays = [
      { holidayDate: '2026-11-26', label: 'TD' },
      { holidayDate: '2026-12-25', label: 'L'.repeat(60) },
    ];
    expectAccepted(withChange({ holidays }));
  });
});

describe('validateCalendar: holidaysCoveredThroughDate (SLA-CAL-017)', () => {
  // @spec SLA-CAL-017
  it("rejects '2027-12-32'", () => {
    expectRejectedAt(withChange({ holidaysCoveredThroughDate: '2027-12-32' }), 'holidaysCoveredThroughDate');
  });

  // @spec SLA-CAL-017
  it('rejects a value that is not YYYY-MM-DD', () => {
    expectRejectedAt(withChange({ holidaysCoveredThroughDate: '12/31/2027' }), 'holidaysCoveredThroughDate');
  });

  // @spec SLA-CAL-017
  it("accepts '2027-12-31'", () => {
    expectAccepted(withChange({ holidaysCoveredThroughDate: '2027-12-31' }));
  });
});

describe('usFederalHolidays (SLA-CAL-014)', () => {
  // @spec SLA-CAL-014
  it('returns the eleven 2026 holidays at their observed dates', () => {
    const dates = usFederalHolidays(2026).map(dateOf).sort();
    expect(dates).toEqual([
      '2026-01-01', // New Year's Day (Thursday)
      '2026-01-19', // Birthday of Martin Luther King, Jr. (third Monday of January)
      '2026-02-16', // Washington's Birthday (third Monday of February)
      '2026-05-25', // Memorial Day (last Monday of May)
      '2026-06-19', // Juneteenth (Friday)
      '2026-07-03', // Independence Day: Saturday July 4 observed on Friday July 3
      '2026-09-07', // Labor Day (first Monday of September)
      '2026-10-12', // Columbus Day (second Monday of October)
      '2026-11-11', // Veterans Day (Wednesday)
      '2026-11-26', // Thanksgiving Day (fourth Thursday of November)
      '2026-12-25', // Christmas Day (Friday)
    ]);
  });

  // @spec SLA-CAL-014
  it('moves 2027 Saturday holidays to the Friday before and Sunday holidays to the Monday after', () => {
    const dates = usFederalHolidays(2027).map(dateOf);
    expect(dates).toContain('2027-06-18'); // Juneteenth, Saturday June 19
    expect(dates).toContain('2027-07-05'); // Independence Day, Sunday July 4
    expect(dates).toContain('2027-12-24'); // Christmas Day, Saturday December 25
    expect(dates).not.toContain('2027-06-19');
    expect(dates).not.toContain('2027-07-04');
    expect(dates).not.toContain('2027-12-25');
  });

  // @spec SLA-CAL-014
  it('lists the moving 2027 holidays on their rule dates', () => {
    const dates = usFederalHolidays(2027).map(dateOf);
    for (const date of ['2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25']) {
      expect(dates).toContain(date);
    }
  });

  // @spec SLA-CAL-018
  it('lists 2027-12-31, the Friday observance of Saturday 2028-01-01, in the 2027 list', () => {
    const dates = usFederalHolidays(2027).map(dateOf);
    expect(dates).toContain('2027-12-31');
    expect(dates.filter((date) => date === '2027-12-31')).toHaveLength(1);
    // Twelve entries: the eleven holidays of 2027 itself plus the observed New Year's Day of 2028.
    expect(dates).toHaveLength(12);
  });

  // @spec SLA-CAL-018
  it("gives the 2028 list no New Year's Day entry and only dates inside 2028", () => {
    const dates = usFederalHolidays(2028).map(dateOf);
    expect(dates).not.toContain('2027-12-31');
    expect(dates).not.toContain('2028-01-01');
    expect(dates).not.toContain('2028-01-03');
    expect(dates).toHaveLength(10);
    for (const date of dates) expect(date.startsWith('2028-'), date).toBe(true);
  });

  // @spec SLA-CAL-018, SLA-CAL-014
  it('returns only dates inside the requested year for every year from 2000 to 2060', () => {
    for (let year = 2000; year <= 2060; year += 1) {
      const dates = usFederalHolidays(year).map(dateOf);
      for (const date of dates) expect(date.startsWith(`${year}-`), `${year}: ${date}`).toBe(true);
      expect(new Set(dates).size, String(year)).toBe(dates.length);
    }
  });

  // @spec SLA-CAL-014, SLA-CAL-008, SLA-CAL-009
  it('returns holidays that validateCalendar accepts as a calendar holiday list', () => {
    const holidays = usFederalHolidays(2026);
    if (typeof holidays[0] === 'string') {
      expectAccepted(withChange({ holidays: holidays.map((holidayDate) => ({ holidayDate, label: 'Federal holiday' })) }));
    } else {
      expectAccepted(withChange({ holidays: [...holidays, ...usFederalHolidays(2027)] }));
    }
  });
});
