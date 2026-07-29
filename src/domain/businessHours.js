// SLA business-hour arithmetic in the shared domain module (SLA design,
// Program Business Calendar, "Business-hour arithmetic", and Code modules:
// `src/domain/businessHours.js`, sub-slice 2c).
//
// Exports: `addBusinessHours(startIso, hours, calendar, now)`,
// `businessHoursBetween(fromIso, toIso, calendar, now)`,
// `nextOpening(atIso, calendar)`, `isWorkday(dateIso, calendar)`,
// `localToUtc(parts, timeZone)`, the `validDate` guard and
// `SlaTimeRangeError`.
//
// Origin: docs/reference/phase1-libs/lib/businessHours.js. Kept: the rules
// (wall-clock window per local day, start outside the window advances to the
// next opening, a deadline that uses up a day lands on that day's close,
// negative hours count as zero, an unparseable bound gives null), the F-01
// `validDate` fix and the two-pass wall-clock-to-UTC conversion. Changed by
// the SLA design: the calendar is the `programCalendars` value shape
// (`timezone`, `businessStartLocal`, `businessEndLocal`, `workingDays` keys,
// `holidays`), holidays close whole days, the calendar and the caller's `now`
// are explicit arguments, inputs are bounded (rule 5), instants are returned
// as ISO strings, and `businessHoursBetween` counts whole weeks arithmetically
// (rule 7).
//
// Time model. A local day is a day number (days since 1970-01-01) in the
// calendar's zone. A zone's UTC offset at an instant comes from one cached
// `Intl.DateTimeFormat` per zone (`formatterFor` in dates.js), read once per
// sample into a per-zone table of offset segments (one table bucket per 364
// days, sampled every 14 days, each change located to the second), so the
// arithmetic itself makes no Intl call per day. The sampling finds every
// offset change of the six calendar zones, whose changes are months apart.
//
// Pure module: no ambient clock, no randomness, no I/O.
// @spec SLA-HOURS-001, SLA-HOURS-016
import { WEEKDAY_KEYS } from './constants.js';
import { formatterFor, parseIso, toIso } from './dates.js';

const MS_SECOND = 1000;
const MS_MINUTE = 60 * MS_SECOND;
const MS_HOUR = 60 * MS_MINUTE;
const MS_DAY = 24 * MS_HOUR;

/** 2000-01-01T00:00:00.000Z, the lower bound of every instant the arithmetic accepts (rule 5). */
const LOWER_BOUND_MS = 946684800000;
/** Instants passed to addBusinessHours and businessHoursBetween lie at most this many years after `now` (rule 5). */
const UPPER_BOUND_YEARS = 2;

/** Days searched for a business day before the calendar is declared to have none. */
const SEARCH_DAYS = 400;
/** A span of local days at most this long is counted day by day; longer spans count whole weeks. */
const DAY_BY_DAY_LIMIT = 14;

/** Offset table geometry: bucket length and sampling step. */
const BUCKET_MS = 364 * MS_DAY;
const STEP_MS = 14 * MS_DAY;
const STEPS_PER_BUCKET = BUCKET_MS / STEP_MS;

/** Intl options shared with dates.js, so each zone has one cached formatter. */
const OFFSET_OPTIONS = Object.freeze({ timeZoneName: 'longOffset' });
const OFFSET_RE = /GMT(?:([+-])(\d{1,2})(?::?(\d{2}))?(?::?(\d{2}))?)?\s*$/;
const PARTS_OPTIONS = Object.freeze({
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hourCycle: 'h23',
  era: 'short',
});

/** Day keys by `Date` weekday index (0 is Sunday). */
const DAY_KEYS_BY_INDEX = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
const DAY_INDEX_BY_KEY = Object.freeze(Object.fromEntries(DAY_KEYS_BY_INDEX.map((key, index) => [key, index])));

const CLOCK_RE = /^(\d{2}):(\d{2})$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Zone models by IANA name: the offset reader and its segment table. */
const ZONES = new Map();

// ---------------------------------------------------------------------------
// Errors and guards

/**
 * Raised when an instant lies outside the arithmetic's input bounds: before
 * 2000-01-01T00:00:00Z, or (for addBusinessHours and businessHoursBetween)
 * more than two years after the call's `now` (rule 5). Governance handlers
 * map it to 422 VALIDATION_FAILED; in attempt handlers it is a defect.
 * @spec SLA-HOURS-006, SLA-HOURS-017
 */
export class SlaTimeRangeError extends Error {
  /**
   * @param {string} message
   * @param {{ instant?: string | null, bound?: 'lower' | 'upper' }} [details]
   */
  constructor(message, { instant = null, bound = 'lower' } = {}) {
    super(message);
    this.name = 'SlaTimeRangeError';
    this.instant = instant;
    this.bound = bound;
  }
}

/**
 * Parses an instant to a `Date`, or null when it is unusable. Null, undefined
 * and "" are rejected before any `Date` is built (F-01: an open attempt's
 * `closedAtIso: null` never parses as 1970). Accepted: a valid `Date`, a
 * finite epoch-ms number, or a string `isIsoInstant` accepts; other strings
 * are refused so that no host-dependent parsing (an offset-less string read in
 * the host's zone) enters a result.
 * @spec SLA-HOURS-010
 * @param {unknown} value
 * @returns {Date | null}
 */
export function validDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const ms = instantMs(value);
  if (ms === null) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

// ---------------------------------------------------------------------------
// Arithmetic

/**
 * The instant `hours` business hours after `startIso`, as an ISO string. A
 * start outside the window first advances to the next opening (rule 3); hours
 * that use up the rest of a day end on that day's close (rule 4); zero or
 * negative hours return the next opening. Null when `startIso` is unparseable.
 * @spec SLA-HOURS-002, SLA-HOURS-003, SLA-HOURS-004, SLA-HOURS-005, SLA-HOURS-006, SLA-HOURS-014, SLA-HOURS-016
 * @param {string | number | Date} startIso
 * @param {number} hours
 * @param {object} calendar a program calendar value or an attempt's calendarSnapshot
 * @param {string | number | Date} now the caller's current time
 * @returns {string | null}
 */
export function addBusinessHours(startIso, hours, calendar, now) {
  const startMs = instantMs(startIso);
  if (startMs === null) return null;
  checkBounds(startMs, upperBoundMs(now));
  const cal = compileCalendar(calendar);
  let remaining = hoursToMs(hours);
  let cursor = nextOpeningMs(cal, startMs);
  let day = localDayOf(cal.zone, cursor);
  for (;;) {
    const available = Math.max(0, closeOf(cal, day) - cursor);
    if (remaining <= available) return toIso(cursor + remaining);
    remaining -= available;
    day = nextBusinessDay(cal, day + 1);
    cursor = openOf(cal, day);
  }
}

/**
 * The business hours from `fromIso` to `toIso`, negative when `toIso`
 * precedes `fromIso`; null when either bound is unparseable. Whole weeks are
 * counted arithmetically (weeks times weekly business hours, minus the
 * holiday hours inside them, corrected for any DST change inside a window);
 * only the partial weeks at either end are walked day by day (rule 7).
 * @spec SLA-HOURS-002, SLA-HOURS-003, SLA-HOURS-006, SLA-HOURS-010, SLA-HOURS-013, SLA-HOURS-014, SLA-HOURS-016, SLA-CAL-012, SLA-CAL-015
 * @param {string | number | Date} fromIso
 * @param {string | number | Date} toIso
 * @param {object} calendar
 * @param {string | number | Date} now
 * @returns {number | null}
 */
export function businessHoursBetween(fromIso, toIso, calendar, now) {
  const a = instantMs(fromIso);
  const b = instantMs(toIso);
  if (a === null || b === null) return null;
  const upper = upperBoundMs(now);
  checkBounds(a, upper);
  checkBounds(b, upper);
  const cal = compileCalendar(calendar);
  if (a === b) return 0;
  const [lo, hi, sign] = b > a ? [a, b, 1] : [b, a, -1];
  const firstDay = localDayOf(cal.zone, lo);
  const lastDay = localDayOf(cal.zone, hi);
  let total = 0;
  if (lastDay - firstDay <= DAY_BY_DAY_LIMIT) {
    for (let day = firstDay; day <= lastDay; day += 1) total += overlap(cal, day, lo, hi);
  } else {
    total += overlap(cal, firstDay, lo, hi) + overlap(cal, lastDay, lo, hi);
    // Every day strictly between the two end days lies wholly inside [lo, hi].
    const middleStart = firstDay + 1;
    const middleDays = lastDay - 1 - middleStart + 1;
    const weeks = Math.floor(middleDays / 7);
    total += wholeWeeks(cal, middleStart, weeks);
    for (let day = middleStart + weeks * 7; day <= lastDay - 1; day += 1) total += fullDay(cal, day);
  }
  return (sign * total) / MS_HOUR;
}

/**
 * `atIso` itself, as an ISO string, when it lies inside a business window,
 * otherwise the next window's opening instant; null when `atIso` is
 * unparseable. The closing instant is outside the window. No upper bound: the
 * function takes no current time, and its callers bound the upper end.
 * @spec SLA-HOURS-004, SLA-HOURS-017, SLA-HOURS-018
 * @param {string | number | Date} atIso
 * @param {object} calendar
 * @returns {string | null}
 */
export function nextOpening(atIso, calendar) {
  const ms = instantMs(atIso);
  if (ms === null) return null;
  checkBounds(ms, Number.POSITIVE_INFINITY);
  return toIso(nextOpeningMs(compileCalendar(calendar), ms));
}

/**
 * Whether the instant `dateIso` falls on a business day: its local weekday in
 * `calendar.timezone` is in `workingDays` and its local date is not a listed
 * holiday (rule 2). Null when `dateIso` is unparseable. A day after
 * `holidaysCoveredThroughDate` that is not listed is a business day when it is
 * a working day.
 * @spec SLA-HOURS-003, SLA-HOURS-017, SLA-CAL-015
 * @param {string | number | Date} dateIso
 * @param {object} calendar
 * @returns {boolean | null}
 */
export function isWorkday(dateIso, calendar) {
  const ms = instantMs(dateIso);
  if (ms === null) return null;
  checkBounds(ms, Number.POSITIVE_INFINITY);
  const cal = compileCalendar(calendar);
  return isBusinessDay(cal, localDayOf(cal.zone, ms));
}

/**
 * The UTC instant, as an ISO string, of wall-clock parts
 * `{ year, month, day, hour, minute, second }` in an IANA zone, converted in
 * two passes so it converges across DST changes. The wall-clock value is
 * built with `setUTCFullYear`, so years below 100 are not shifted by 1900.
 * Null when the parts or the zone are unusable or the result falls outside
 * the years 0000 to 9999.
 * @spec SLA-HOURS-001, SLA-HOURS-002, SLA-HOURS-011
 * @param {{ year: number, month: number, day: number, hour?: number, minute?: number, second?: number }} parts
 * @param {string} timeZone
 * @returns {string | null}
 */
export function localToUtc(parts, timeZone) {
  if (parts === null || typeof parts !== 'object') return null;
  const zone = zoneModel(timeZone);
  if (!zone) return null;
  const wall = new Date(0);
  wall.setUTCFullYear(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  wall.setUTCHours(Number(parts.hour || 0), Number(parts.minute || 0), Number(parts.second || 0), 0);
  const wallMs = wall.getTime();
  if (!Number.isFinite(wallMs)) return null;
  try {
    return toIso(wallToUtc(zone, wallMs));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Bounds and inputs

/** Epoch ms of a valid Date, a finite number or an isIsoInstant string; else null. */
function instantMs(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return parseIso(value);
  return null;
}

/** Two calendar years after the caller's `now` (UTC), the inclusive upper bound of rule 5. */
function upperBoundMs(now) {
  const nowMs = instantMs(now);
  if (nowMs === null) {
    throw new TypeError('The current time (now) must be an ISO instant, epoch milliseconds or a valid Date.');
  }
  const bound = new Date(nowMs);
  bound.setUTCFullYear(bound.getUTCFullYear() + UPPER_BOUND_YEARS);
  return bound.getTime();
}

function checkBounds(ms, upperMs) {
  if (ms < LOWER_BOUND_MS) {
    throw new SlaTimeRangeError(`${toIso(ms) ?? String(ms)} is before 2000-01-01T00:00:00Z.`, {
      instant: toIso(ms),
      bound: 'lower',
    });
  }
  if (ms > upperMs) {
    throw new SlaTimeRangeError(`${toIso(ms) ?? String(ms)} is more than two years after the current time.`, {
      instant: toIso(ms),
      bound: 'upper',
    });
  }
}

function hoursToMs(hours) {
  const value = typeof hours === 'number' ? hours : Number(hours);
  if (Number.isNaN(value) || value <= 0) return 0;
  if (!Number.isFinite(value)) throw new RangeError('Business hours must be a finite number.');
  return Math.round(value * MS_HOUR);
}

// ---------------------------------------------------------------------------
// Calendar

/**
 * The arithmetic's view of a calendar value: zone model, window offsets from
 * local midnight, working weekdays and holiday day numbers. A calendar the
 * arithmetic cannot read is a defect (TypeError); value validation with field
 * paths is `validateCalendar` in calendars.js.
 */
function compileCalendar(calendar) {
  if (calendar === null || typeof calendar !== 'object') throw new TypeError('A calendar value is required.');
  const zone = zoneModel(calendar.timezone);
  if (!zone) throw new TypeError(`The calendar timezone ${String(calendar.timezone)} is not a zone Intl accepts.`);
  const startMs = clockMs(calendar.businessStartLocal);
  const endMs = clockMs(calendar.businessEndLocal);
  if (startMs === null || endMs === null || endMs <= startMs) {
    throw new TypeError('The calendar window needs HH:MM start and end times with the end later than the start.');
  }
  const workdays = [false, false, false, false, false, false, false];
  for (const key of Array.isArray(calendar.workingDays) ? calendar.workingDays : []) {
    const index = DAY_INDEX_BY_KEY[key];
    if (index === undefined) throw new TypeError(`The calendar working day ${String(key)} is not one of ${WEEKDAY_KEYS.join(', ')}.`);
    workdays[index] = true;
  }
  const workdaysPerWeek = workdays.filter(Boolean).length;
  if (workdaysPerWeek === 0) throw new TypeError('The calendar has no working days.');
  const holidays = new Set();
  for (const holiday of Array.isArray(calendar.holidays) ? calendar.holidays : []) {
    const day = dateDay(typeof holiday === 'string' ? holiday : holiday?.holidayDate);
    if (day === null) throw new TypeError('A calendar holiday has no YYYY-MM-DD holidayDate.');
    holidays.add(day);
  }
  return { zone, startMs, endMs, windowMs: endMs - startMs, workdays, workdaysPerWeek, holidays };
}

function clockMs(clock) {
  const match = typeof clock === 'string' ? CLOCK_RE.exec(clock) : null;
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * MS_HOUR + minute * MS_MINUTE;
}

function dateDay(value) {
  const match = typeof value === 'string' ? DATE_RE.exec(value) : null;
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return daysFromCivil(year, month, day);
}

function weekdayOf(day) {
  return (((day + 4) % 7) + 7) % 7;
}

function isBusinessDay(cal, day) {
  return cal.workdays[weekdayOf(day)] && !cal.holidays.has(day);
}

function openOf(cal, day) {
  return wallToUtc(cal.zone, day * MS_DAY + cal.startMs);
}

function closeOf(cal, day) {
  return wallToUtc(cal.zone, day * MS_DAY + cal.endMs);
}

function nextBusinessDay(cal, fromDay) {
  for (let day = fromDay; day < fromDay + SEARCH_DAYS; day += 1) {
    if (isBusinessDay(cal, day)) return day;
  }
  throw new Error(`No business day found within ${SEARCH_DAYS} days.`);
}

function nextOpeningMs(cal, ms) {
  const firstDay = localDayOf(cal.zone, ms);
  for (let day = firstDay; day < firstDay + SEARCH_DAYS; day += 1) {
    if (!isBusinessDay(cal, day)) continue;
    const open = openOf(cal, day);
    if (ms < open) return open;
    if (ms < closeOf(cal, day)) return ms;
  }
  throw new Error(`No business opening found within ${SEARCH_DAYS} days.`);
}

/** Business milliseconds of local day `day` inside [lo, hi]. */
function overlap(cal, day, lo, hi) {
  if (!isBusinessDay(cal, day)) return 0;
  const start = Math.max(openOf(cal, day), lo);
  const end = Math.min(closeOf(cal, day), hi);
  return end > start ? end - start : 0;
}

/** Business milliseconds of the whole window of local day `day`. */
function fullDay(cal, day) {
  return isBusinessDay(cal, day) ? closeOf(cal, day) - openOf(cal, day) : 0;
}

/**
 * Business milliseconds of `weeks` whole weeks starting on local day
 * `firstDay`: weeks times the weekly business time, minus one window per
 * listed holiday on a working weekday inside them, plus the difference a DST
 * change makes to any business day whose window it falls in.
 */
function wholeWeeks(cal, firstDay, weeks) {
  if (weeks <= 0) return 0;
  const lastDay = firstDay + weeks * 7 - 1;
  let total = weeks * cal.workdaysPerWeek * cal.windowMs;
  for (const day of cal.holidays) {
    if (day >= firstDay && day <= lastDay && cal.workdays[weekdayOf(day)]) total -= cal.windowMs;
  }
  const corrected = new Set();
  const from = wallToUtc(cal.zone, firstDay * MS_DAY);
  const to = wallToUtc(cal.zone, (lastDay + 1) * MS_DAY);
  for (const change of offsetChanges(cal.zone, from, to)) {
    for (const day of [localDayOf(cal.zone, change - 1), localDayOf(cal.zone, change)]) {
      if (day < firstDay || day > lastDay || corrected.has(day) || !isBusinessDay(cal, day)) continue;
      corrected.add(day);
      total += closeOf(cal, day) - openOf(cal, day) - cal.windowMs;
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// Zones

/** The zone model for an IANA name, or null when Intl refuses it. */
function zoneModel(timezone) {
  if (typeof timezone !== 'string' || timezone === '') return null;
  const known = ZONES.get(timezone);
  if (known) return known;
  const read = directOffsetReader(timezone);
  if (!read) return null;
  const zone = { read, buckets: new Map() };
  ZONES.set(timezone, zone);
  return zone;
}

/** Reads a zone's offset (local minus UTC, ms) at an instant straight from Intl. */
function directOffsetReader(timezone) {
  const offsetFormatter = formatterFor(timezone, OFFSET_OPTIONS);
  if (offsetFormatter) {
    return (ms) => {
      const match = OFFSET_RE.exec(offsetFormatter.format(ms));
      if (!match) throw new TypeError(`Unreadable UTC offset for ${timezone}.`);
      if (!match[1]) return 0;
      const magnitude = Number(match[2]) * MS_HOUR + Number(match[3] ?? 0) * MS_MINUTE + Number(match[4] ?? 0) * MS_SECOND;
      return match[1] === '-' ? -magnitude : magnitude;
    };
  }
  // A host without the longOffset option: read the wall-clock fields back.
  const partsFormatter = formatterFor(timezone, PARTS_OPTIONS);
  if (!partsFormatter) return null;
  return (ms) => {
    const whole = Math.floor(ms / MS_SECOND) * MS_SECOND;
    const parts = {};
    for (const part of partsFormatter.formatToParts(whole)) parts[part.type] = part.value;
    const yearOfEra = Number(parts.year);
    const year = /^b/i.test(parts.era ?? '') ? 1 - yearOfEra : yearOfEra;
    const wall =
      daysFromCivil(year, Number(parts.month), Number(parts.day)) * MS_DAY +
      Number(parts.hour) * MS_HOUR +
      Number(parts.minute) * MS_MINUTE +
      Number(parts.second) * MS_SECOND;
    return wall - whole;
  };
}

/**
 * The offset segments of one table bucket: `[{ from, offset }]` in time order,
 * the first starting at -Infinity. Built once per zone and bucket.
 */
function bucketSegments(zone, bucket) {
  const known = zone.buckets.get(bucket);
  if (known) return known;
  const start = bucket * BUCKET_MS;
  const segments = [{ from: Number.NEGATIVE_INFINITY, offset: zone.read(start) }];
  let previousAt = start;
  let previousOffset = segments[0].offset;
  for (let step = 1; step <= STEPS_PER_BUCKET; step += 1) {
    const at = start + step * STEP_MS;
    const offset = zone.read(at);
    if (offset !== previousOffset) {
      // Locate the change to the second: the first second whose offset differs.
      let lowSecond = previousAt / MS_SECOND;
      let highSecond = at / MS_SECOND;
      while (highSecond - lowSecond > 1) {
        const middle = Math.floor((lowSecond + highSecond) / 2);
        if (zone.read(middle * MS_SECOND) === previousOffset) lowSecond = middle;
        else highSecond = middle;
      }
      const from = highSecond * MS_SECOND;
      segments.push({ from, offset: zone.read(from) });
    }
    previousAt = at;
    previousOffset = offset;
  }
  zone.buckets.set(bucket, segments);
  return segments;
}

/** The zone's offset (local minus UTC, ms) at an epoch-ms instant. */
function offsetAt(zone, ms) {
  const segments = bucketSegments(zone, Math.floor(ms / BUCKET_MS));
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index].from <= ms) return segments[index].offset;
  }
  return segments[0].offset;
}

/** Instants in [from, to] at which the zone's offset changes. */
function offsetChanges(zone, from, to) {
  const changes = [];
  for (let bucket = Math.floor(from / BUCKET_MS); bucket <= Math.floor(to / BUCKET_MS); bucket += 1) {
    for (const segment of bucketSegments(zone, bucket)) {
      if (segment.from >= from && segment.from <= to) changes.push(segment.from);
    }
  }
  return changes;
}

/** The local day number of an instant in the zone. */
function localDayOf(zone, ms) {
  return Math.floor((ms + offsetAt(zone, ms)) / MS_DAY);
}

/**
 * The UTC instant of a wall-clock time written as epoch ms (the wall clock
 * read as if it were UTC), in two passes as in Phase 1: the offset at the
 * first estimate corrects the estimate across a DST change.
 */
function wallToUtc(zone, wallMs) {
  const first = wallMs - offsetAt(zone, wallMs);
  return wallMs - offsetAt(zone, first);
}

// ---------------------------------------------------------------------------
// Proleptic Gregorian day numbers

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Days since 1970-01-01 (H. Hinnant's days_from_civil). */
function daysFromCivil(year, month, day) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
