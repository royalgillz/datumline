// DATA's date helpers in the shared domain module (data-platform design,
// Shared Domain Module, "Date helpers", and Module Map (slice 2), Shared
// domain module files: dates.js).
//
// Every function here is total: invalid input returns null (`isIsoInstant`
// returns false), and no function throws, returns an invalid `Date` or `NaN`,
// or rolls an impossible date such as 2026-02-30 forward into a real one.
// Callers decide what a null means for them.
//
// Calendar arithmetic is done on day numbers (days since 1970-01-01 in the
// proleptic Gregorian calendar) rather than through `Date.UTC`, which shifts
// years below 100 by 1900 and rolls impossible dates forward. Zone offsets
// come from one cached `Intl.DateTimeFormat` per zone (`formatterFor`), so
// the host's own time zone never enters a result.
//
// Pure module: no ambient clock, no randomness, no I/O, no imports.
// @spec DATA-DOMAIN-013, DATA-DOMAIN-020

const MS_SECOND = 1000;
const MS_MINUTE = 60 * MS_SECOND;
const MS_HOUR = 60 * MS_MINUTE;
const MS_DAY = 24 * MS_HOUR;

/** 0000-01-01T00:00:00.000Z and 9999-12-31T23:59:59.999Z: the four-digit-year range of `toIso`. */
const MIN_ISO_MS = -62167219200000;
const MAX_ISO_MS = 253402300799999;

/** Wall-clock years `parseLocalWallTime` accepts (P-13). */
const MIN_WALL_YEAR = 1900;
const MAX_WALL_YEAR = 2200;

const ISO_INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const WALL_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Intl options of the offset formatter: the zone's UTC offset as `GMT+HH:MM[:SS]`. */
const OFFSET_OPTIONS = Object.freeze({ timeZoneName: 'longOffset' });
const OFFSET_RE = /GMT(?:([+-])(\d{1,2})(?::?(\d{2}))?(?::?(\d{2}))?)?\s*$/;
/** Fallback Intl options when the host has no `longOffset` (wall-clock fields read back). */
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

/** One formatter per key: the zone plus the options with their keys sorted. */
const FORMATTERS = new Map();

// ---------------------------------------------------------------------------
// Exports

/**
 * True for a string `YYYY-MM-DDTHH:mm:ss`, with an optional fraction of one to
 * three digits and a final `Z`, that names a real UTC date and time.
 * @spec DATA-DOMAIN-021
 * @param {unknown} value
 * @returns {boolean}
 */
export function isIsoInstant(value) {
  return parseIso(value) !== null;
}

/**
 * The epoch milliseconds of a value `isIsoInstant` accepts, else null.
 * @spec DATA-DOMAIN-022
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseIso(value) {
  if (typeof value !== 'string') return null;
  const match = ISO_INSTANT_RE.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  if (!isRealDate(year, month, day) || hour > 23 || minute > 59 || second > 59) return null;
  const fraction = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'));
  return daysFromCivil(year, month, day) * MS_DAY + hour * MS_HOUR + minute * MS_MINUTE + second * MS_SECOND + fraction;
}

/**
 * The `YYYY-MM-DDTHH:mm:ss.sssZ` form of a finite epoch-ms number or of a
 * `Date` holding a valid time; null for anything else, including an instant
 * outside the years 0000 to 9999.
 * @spec DATA-DOMAIN-022
 * @param {unknown} value
 * @returns {string | null}
 */
export function toIso(value) {
  let ms;
  if (typeof value === 'number') ms = value;
  else if (value instanceof Date) ms = value.getTime();
  else return null;
  if (!Number.isFinite(ms) || ms < MIN_ISO_MS || ms > MAX_ISO_MS) return null;
  ms = Math.floor(ms);
  const days = Math.floor(ms / MS_DAY);
  let rest = ms - days * MS_DAY;
  const { year, month, day } = civilFromDays(days);
  const hour = Math.floor(rest / MS_HOUR);
  rest -= hour * MS_HOUR;
  const minute = Math.floor(rest / MS_MINUTE);
  rest -= minute * MS_MINUTE;
  const second = Math.floor(rest / MS_SECOND);
  const milli = rest - second * MS_SECOND;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}.${pad(milli, 3)}Z`;
}

/**
 * The instant a wall-clock `YYYY-MM-DDTHH:mm` value names in an IANA zone, in
 * the `toIso` form. Null when `local` is not that form, names an impossible
 * date or time, has a year outside 1900 to 2200 (P-13: `0026-10-08T10:00` is
 * refused, never read as another century), or `Intl` refuses `timezone`.
 * The result for a local time skipped or repeated by a DST change is the
 * two-pass offset estimate below; the design leaves that case open.
 * @spec DATA-DOMAIN-023, DATA-DOMAIN-024
 * @param {unknown} local
 * @param {unknown} timezone
 * @returns {string | null}
 */
export function parseLocalWallTime(local, timezone) {
  if (typeof local !== 'string') return null;
  const match = WALL_TIME_RE.exec(local);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number);
  if (year < MIN_WALL_YEAR || year > MAX_WALL_YEAR) return null;
  if (!isRealDate(year, month, day) || hour > 23 || minute > 59) return null;
  const offsetOf = offsetReader(timezone);
  if (!offsetOf) return null;
  const wall = daysFromCivil(year, month, day) * MS_DAY + hour * MS_HOUR + minute * MS_MINUTE;
  const firstOffset = offsetOf(wall);
  if (firstOffset === null) return null;
  const secondOffset = offsetOf(wall - firstOffset);
  if (secondOffset === null) return null;
  return toIso(wall - secondOffset);
}

/**
 * The calendar date `YYYY-MM-DD` of an instant in a zone; null when `iso`
 * fails `isIsoInstant` or `Intl` refuses `timezone`.
 * @spec DATA-DOMAIN-025
 * @param {unknown} iso
 * @param {unknown} timezone
 * @returns {string | null}
 */
export function localDateOf(iso, timezone) {
  const ms = parseIso(iso);
  if (ms === null) return null;
  const offsetOf = offsetReader(timezone);
  if (!offsetOf) return null;
  const offset = offsetOf(ms);
  if (offset === null) return null;
  const { year, month, day } = civilFromDays(Math.floor((ms + offset) / MS_DAY));
  if (year < 0 || year > 9999) return null;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/**
 * An `en-US` `Intl.DateTimeFormat` for the zone with the given `Intl` options
 * other than `timeZone`. One formatter is created per key (the zone plus the
 * options with their keys sorted) and returned on every later call with the
 * same key. Null, with nothing cached, when `Intl` refuses the zone or the
 * options. The zone must be a non-empty string: an absent zone would mean the
 * host's own zone, which differs between browser and server.
 * @spec DATA-DOMAIN-026, SLA-HOURS-012
 * @param {unknown} timezone
 * @param {Record<string, unknown>} [options]
 * @returns {Intl.DateTimeFormat | null}
 */
export function formatterFor(timezone, options = {}) {
  if (typeof timezone !== 'string' || timezone === '') return null;
  if (options === null || typeof options !== 'object' || Array.isArray(options)) return null;
  let entries;
  let key;
  try {
    entries = Object.keys(options)
      .filter((name) => name !== 'timeZone')
      .sort()
      .map((name) => [name, options[name]]);
    key = JSON.stringify([timezone, entries]);
  } catch {
    return null;
  }
  const cached = FORMATTERS.get(key);
  if (cached) return cached;
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', { ...Object.fromEntries(entries), timeZone: timezone });
  } catch {
    return null;
  }
  FORMATTERS.set(key, formatter);
  return formatter;
}

// ---------------------------------------------------------------------------
// Internals

function pad(value, width) {
  return String(value).padStart(width, '0');
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isRealDate(year, month, day) {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** Days since 1970-01-01 of a proleptic Gregorian date (H. Hinnant's days_from_civil). */
function daysFromCivil(year, month, day) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The proleptic Gregorian date of a day number (H. Hinnant's civil_from_days). */
function civilFromDays(days) {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
}

/**
 * A function returning a zone's UTC offset (local minus UTC, in ms) at an
 * epoch-ms instant, or null when `Intl` refuses the zone. It reads the
 * `longOffset` zone name and falls back to reading the wall-clock fields back
 * on a host without that option.
 */
function offsetReader(timezone) {
  const offsetFormatter = formatterFor(timezone, OFFSET_OPTIONS);
  if (offsetFormatter) {
    return (ms) => {
      try {
        const match = OFFSET_RE.exec(offsetFormatter.format(ms));
        if (!match) return null;
        if (!match[1]) return 0;
        const magnitude = Number(match[2]) * MS_HOUR + Number(match[3] ?? 0) * MS_MINUTE + Number(match[4] ?? 0) * MS_SECOND;
        return match[1] === '-' ? -magnitude : magnitude;
      } catch {
        return null;
      }
    };
  }
  const partsFormatter = formatterFor(timezone, PARTS_OPTIONS);
  if (!partsFormatter) return null;
  return (ms) => {
    try {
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
      return Number.isFinite(wall) ? wall - whole : null;
    } catch {
      return null;
    }
  };
}
