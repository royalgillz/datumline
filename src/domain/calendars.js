// SLA program calendar values in the shared domain module (SLA design,
// Program Business Calendar, and Code modules: `src/domain/calendars.js`,
// sub-slice 2c): the calendar defaults, `validateCalendar` and
// `usFederalHolidays`.
//
// `validateCalendar(value)` checks a calendar value
// `{ timezone, businessStartLocal, businessEndLocal, workingDays, holidays,
// holidaysCoveredThroughDate }` and returns the shared validation shape
// `{ ok, value, fields }` of DATA's `validate` wrapper (data-platform design,
// Schema validation): `fields` maps every failing path, dotted with numeric
// array indexes, to a display message, and an unknown key is a failing path
// of its own. The governance forms and the server call this one function
// (SLA-GOV-053), so both report the same paths and messages.
//
// Pure module: no clock, no randomness, no I/O.
// @spec SLA-CAL-004, SLA-CAL-005, SLA-CAL-006, SLA-CAL-007, SLA-CAL-008, SLA-CAL-009, SLA-CAL-010, SLA-CAL-014, SLA-CAL-017, SLA-CAL-018
import { CALENDAR_TIMEZONES, DEFAULT_TIMEZONE, WEEKDAY_KEYS } from './constants.js';

/**
 * The defaults of a new program calendar (SLA-CAL-010): America/New_York
 * unless a timezone is given, 09:00 to 18:00, Monday to Friday. Holidays and
 * `holidaysCoveredThroughDate` depend on the creation time
 * (`initializeProgramSla`, SLA design, Holidays).
 */
export const DEFAULT_CALENDAR = Object.freeze({
  timezone: DEFAULT_TIMEZONE,
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']),
});

/** The keys of a calendar value, in field-table order. */
export const CALENDAR_VALUE_KEYS = Object.freeze([
  'timezone',
  'businessStartLocal',
  'businessEndLocal',
  'workingDays',
  'holidays',
  'holidaysCoveredThroughDate',
]);

const HOLIDAY_KEYS = Object.freeze(['holidayDate', 'label']);
const LABEL_MIN = 2;
const LABEL_MAX = 60;

const QUARTER_HOUR_RE = /^([01]\d|2[0-3]):(00|15|30|45)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const MESSAGES = Object.freeze({
  object: 'Must be an object.',
  list: 'Must be a list.',
  required: 'This field is required.',
  unknownKey: 'This field is not allowed.',
  timezone: `Must be one of ${CALENDAR_TIMEZONES.join(', ')}.`,
  clock: 'Must be a time from 00:00 to 23:45 in quarter-hour steps.',
  endAfterStart: 'Must be later than the start of the business day.',
  workingDaysEmpty: 'Choose at least one working day.',
  workingDay: `Must be one of ${WEEKDAY_KEYS.join(', ')}.`,
  workingDayRepeated: 'This day is already listed.',
  date: 'Must be a date in the form YYYY-MM-DD.',
  holidayRepeated: 'This date is already a holiday.',
  label: `Must be ${LABEL_MIN} to ${LABEL_MAX} characters.`,
});

/**
 * Validates a calendar value against the Program Business Calendar field
 * table. Never throws.
 * @spec SLA-CAL-004, SLA-CAL-005, SLA-CAL-006, SLA-CAL-007, SLA-CAL-008, SLA-CAL-009, SLA-CAL-017, SLA-GOV-053
 * @param {unknown} value
 * @returns {{ ok: boolean, value: object | undefined, fields: Record<string, string> }}
 */
export function validateCalendar(value) {
  const fields = {};
  const fail = (path, message) => {
    if (!Object.hasOwn(fields, path)) {
      Object.defineProperty(fields, path, { value: message, enumerable: true, writable: true, configurable: true });
    }
  };
  if (!isPlainObject(value)) {
    fail('', MESSAGES.object);
    return { ok: false, value: undefined, fields };
  }

  for (const key of Object.keys(value)) {
    if (!CALENDAR_VALUE_KEYS.includes(key)) fail(key, MESSAGES.unknownKey);
  }

  // timezone (SLA-CAL-004)
  if (value.timezone === undefined) fail('timezone', MESSAGES.required);
  else if (!CALENDAR_TIMEZONES.includes(value.timezone)) fail('timezone', MESSAGES.timezone);

  // business window (SLA-CAL-005, SLA-CAL-006)
  const start = clockMinutes(value.businessStartLocal);
  const end = clockMinutes(value.businessEndLocal);
  if (value.businessStartLocal === undefined) fail('businessStartLocal', MESSAGES.required);
  else if (start === null) fail('businessStartLocal', MESSAGES.clock);
  if (value.businessEndLocal === undefined) fail('businessEndLocal', MESSAGES.required);
  else if (end === null) fail('businessEndLocal', MESSAGES.clock);
  if (start !== null && end !== null && end <= start) fail('businessEndLocal', MESSAGES.endAfterStart);

  // working days (SLA-CAL-007)
  if (value.workingDays === undefined) fail('workingDays', MESSAGES.required);
  else if (!Array.isArray(value.workingDays)) fail('workingDays', MESSAGES.list);
  else if (value.workingDays.length === 0) fail('workingDays', MESSAGES.workingDaysEmpty);
  else {
    const seen = new Set();
    value.workingDays.forEach((day, index) => {
      if (!WEEKDAY_KEYS.includes(day)) fail(`workingDays.${index}`, MESSAGES.workingDay);
      else if (seen.has(day)) fail(`workingDays.${index}`, MESSAGES.workingDayRepeated);
      else seen.add(day);
    });
  }

  // holidays (SLA-CAL-008, SLA-CAL-009)
  if (value.holidays === undefined) fail('holidays', MESSAGES.required);
  else if (!Array.isArray(value.holidays)) fail('holidays', MESSAGES.list);
  else {
    const seen = new Set();
    value.holidays.forEach((holiday, index) => {
      const path = `holidays.${index}`;
      if (!isPlainObject(holiday)) {
        fail(path, MESSAGES.object);
        return;
      }
      for (const key of Object.keys(holiday)) {
        if (!HOLIDAY_KEYS.includes(key)) fail(`${path}.${key}`, MESSAGES.unknownKey);
      }
      if (holiday.holidayDate === undefined) fail(`${path}.holidayDate`, MESSAGES.required);
      else if (!isCalendarDate(holiday.holidayDate)) fail(`${path}.holidayDate`, MESSAGES.date);
      else if (seen.has(holiday.holidayDate)) fail(`${path}.holidayDate`, MESSAGES.holidayRepeated);
      else seen.add(holiday.holidayDate);
      if (holiday.label === undefined) fail(`${path}.label`, MESSAGES.required);
      else if (!isLabel(holiday.label)) fail(`${path}.label`, MESSAGES.label);
    });
  }

  // holidaysCoveredThroughDate (SLA-CAL-017)
  if (value.holidaysCoveredThroughDate === undefined) fail('holidaysCoveredThroughDate', MESSAGES.required);
  else if (!isCalendarDate(value.holidaysCoveredThroughDate)) fail('holidaysCoveredThroughDate', MESSAGES.date);

  if (Object.keys(fields).length > 0) return { ok: false, value: undefined, fields };
  return {
    ok: true,
    value: {
      timezone: value.timezone,
      businessStartLocal: value.businessStartLocal,
      businessEndLocal: value.businessEndLocal,
      workingDays: [...value.workingDays],
      holidays: value.holidays.map((holiday) => ({ holidayDate: holiday.holidayDate, label: holiday.label })),
      holidaysCoveredThroughDate: value.holidaysCoveredThroughDate,
    },
    fields,
  };
}

/**
 * The US federal holidays (5 U.S.C. 6103(a)) observed in `year`, as calendar
 * holidays `[{ holidayDate, label }]` in date order. A holiday on a Saturday is
 * observed on the Friday before and one on a Sunday on the Monday after. An
 * observed date belongs to the list of the year in which it falls: when
 * January 1 of `year + 1` is a Saturday, this list holds its observed day,
 * December 31 of `year`, and the list of `year + 1` has no New Year's Day
 * entry. Every returned `holidayDate` therefore lies inside `year`.
 *
 * The Birthday of Martin Luther King, Jr. is listed from 1986 and Juneteenth
 * National Independence Day from 2021, the years they were first observed.
 * Inauguration Day, a holiday only in the Washington, DC area, is not listed.
 * @spec SLA-CAL-014, SLA-CAL-018
 * @param {number} year a whole year from 1 to 9999
 * @returns {{ holidayDate: string, label: string }[]}
 */
export function usFederalHolidays(year) {
  if (!Number.isInteger(year) || year < 1 || year > 9999) {
    throw new RangeError('usFederalHolidays needs a whole year from 1 to 9999.');
  }
  const holidays = [];
  const add = (month, day, label) => holidays.push({ holidayDate: dateString(year, month, day), label });
  const addFixed = (month, day, label) => {
    const weekday = weekdayOf(year, month, day);
    if (weekday === 6) {
      // Saturday: observed on the Friday before, which stays inside the year
      // except for January 1, whose Friday belongs to the year before.
      if (month === 1 && day === 1) return;
      add(month, day - 1, `${label} (observed)`);
    } else if (weekday === 0) {
      add(month, day + 1, `${label} (observed)`);
    } else {
      add(month, day, label);
    }
  };

  addFixed(1, 1, "New Year's Day");
  if (year >= 1986) add(1, nthWeekday(year, 1, 1, 3), 'Birthday of Martin Luther King, Jr.');
  add(2, nthWeekday(year, 2, 1, 3), "Washington's Birthday");
  add(5, lastWeekday(year, 5, 1), 'Memorial Day');
  if (year >= 2021) addFixed(6, 19, 'Juneteenth National Independence Day');
  addFixed(7, 4, 'Independence Day');
  add(9, nthWeekday(year, 9, 1, 1), 'Labor Day');
  add(10, nthWeekday(year, 10, 1, 2), 'Columbus Day');
  addFixed(11, 11, 'Veterans Day');
  add(11, nthWeekday(year, 11, 4, 4), 'Thanksgiving Day');
  addFixed(12, 25, 'Christmas Day');
  // January 1 of the next year on a Saturday is observed on December 31 of this year.
  if (year < 9999 && weekdayOf(year + 1, 1, 1) === 6) add(12, 31, "New Year's Day (observed)");

  return holidays.sort((a, b) => (a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Internals

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function clockMinutes(clock) {
  const match = typeof clock === 'string' ? QUARTER_HOUR_RE.exec(clock) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function isCalendarDate(value) {
  const match = typeof value === 'string' ? DATE_RE.exec(value) : null;
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

function isLabel(label) {
  return typeof label === 'string' && label.trim().length >= LABEL_MIN && label.length <= LABEL_MAX;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Weekday of a proleptic Gregorian date, 0 Sunday to 6 Saturday (Sakamoto's method). */
function weekdayOf(year, month, day) {
  const offsets = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
  const y = month < 3 ? year - 1 : year;
  return (y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + offsets[month - 1] + day) % 7;
}

/** Day of the month of the `n`th `weekday` (0 Sunday) of a month. */
function nthWeekday(year, month, weekday, n) {
  const first = weekdayOf(year, month, 1);
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
}

/** Day of the month of the last `weekday` (0 Sunday) of a month. */
function lastWeekday(year, month, weekday) {
  const last = daysInMonth(year, month);
  return last - ((weekdayOf(year, month, last) - weekday + 7) % 7);
}

function dateString(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
