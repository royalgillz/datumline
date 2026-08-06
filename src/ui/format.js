// The one place that formats values for display (UI-DS, Formatting and Labels).
// Pure: no React, no storage, no browser globals. The locale is fixed to en-US
// and the machine timezone is never used: every instant is formatted in an
// explicit zone, or in UTC with the "(timezone missing)" marker.

const LOCALE = 'en-US';
const TIMEZONE_MISSING = '(timezone missing)';
export const NOT_RECORDED = 'Not recorded';

const VARIANT_OPTIONS = {
  datetime: { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
  date: { month: 'short', day: 'numeric', year: 'numeric' },
  time: { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
  compact: { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
};

// Wall-clock date and time with no zone name, for values already in local time.
const WALL_CLOCK_OPTIONS = { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' };

function dateTimeFormat(timeZone, options) {
  return new Intl.DateTimeFormat(LOCALE, { ...options, timeZone });
}

function isUsableZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone === '') return false;
  try {
    dateTimeFormat(timeZone, {});
    return true;
  } catch {
    return false;
  }
}

function toEpochMs(value) {
  if (value === undefined || value === null) return Date.now();
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

function yearIn(epochMs, timeZone) {
  const part = dateTimeFormat(timeZone, { year: 'numeric' })
    .formatToParts(epochMs)
    .find((p) => p.type === 'year');
  return part ? part.value : '';
}

function zoneAbbreviation(epochMs, timeZone) {
  const part = dateTimeFormat(timeZone, { hour: 'numeric', timeZoneName: 'short' })
    .formatToParts(epochMs)
    .find((p) => p.type === 'timeZoneName');
  return part ? part.value : '';
}

// Reports a broken timezone contract once per record, or, without a
// recordKey, once per distinct instant: `instantKey` is the epoch
// milliseconds, so every spelling of one instant shares one report, and
// `shownAs` is the text the message names.
const reportedMissingZones = new Set();

function reportMissingZone(recordKey, instantKey, shownAs = instantKey) {
  const key = recordKey ? `record:${recordKey}` : `instant:${instantKey}`;
  if (reportedMissingZones.has(key)) return;
  reportedMissingZones.add(key);
  console.error(
    `Groundline: no display timezone for ${recordKey ?? shownAs}; rendered in UTC with "${TIMEZONE_MISSING}".`,
  );
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 30.44 * DAY_MS;
const YEAR_MS = 365.25 * DAY_MS;

// Every threshold and every amount is measured on the exact interval in
// milliseconds, each rounded once: an instant 44.999 s away is still
// "just now", and 89.999 s is "1 min", never a second rounding's "2 min".
function relativeText(epochMs, nowMs) {
  const diff = nowMs - epochMs;
  const interval = Math.abs(diff);
  let amount;
  if (interval < 45_000) return 'just now';
  const minutes = Math.round(interval / MINUTE_MS);
  const hours = Math.round(interval / HOUR_MS);
  const days = Math.round(interval / DAY_MS);
  const months = Math.round(interval / MONTH_MS);
  const years = Math.round(interval / YEAR_MS);
  if (minutes < 60) amount = `${minutes} min`;
  else if (hours < 24) amount = `${hours} hr`;
  else if (days < 30) amount = days === 1 ? '1 day' : `${days} days`;
  else if (months < 12) amount = `${months} mo`;
  else amount = `${years} yr`;
  return diff >= 0 ? `${amount} ago` : `in ${amount}`;
}

/**
 * Formats an ISO instant for display.
 * Variants: datetime "Oct 5, 2026, 12:29 PM EDT", date "Oct 5, 2026",
 * time "12:29 PM EDT", compact "Oct 5, 12:29 PM EDT" (same calendar year as
 * `now`, otherwise the datetime form), relative "3 min ago" ("just now"
 * under 45 seconds, "in 3 min" for a future instant).
 * A null iso returns "" (rendered as "Not recorded").
 */
// @spec UI-DS-FMT-003, UI-DS-FMT-004, UI-DS-FMT-005, UI-DS-FMT-006, UI-DS-FMT-007, UI-DS-FMT-009, UI-DS-FMT-010, UI-DS-FMT-011, UI-DS-FMT-024, UI-DS-FMT-028, UI-DS-FMT-029, UI-DS-FMT-030, UI-DS-TZ-001, UI-DS-TZ-006, UI-DS-TZ-007, UI-DS-TZ-008
export function formatDateTime(iso, { timeZone, variant = 'datetime', recordKey, now } = {}) {
  if (iso === null || iso === undefined || iso === '') return '';
  const epochMs = toEpochMs(iso);
  if (Number.isNaN(epochMs)) return '';

  // The relative form depends on no zone and names none, so a missing zone
  // neither marks nor reports it; the absolute value in its tooltip (the
  // datetime variant) carries the marker and the report.
  if (variant === 'relative') return relativeText(epochMs, toEpochMs(now));

  const zoneMissing = !isUsableZone(timeZone);
  if (zoneMissing) reportMissingZone(recordKey, epochMs, String(iso));
  const zone = zoneMissing ? 'UTC' : timeZone;

  let options = VARIANT_OPTIONS[variant] ?? VARIANT_OPTIONS.datetime;
  if (variant === 'compact' && yearIn(epochMs, zone) !== yearIn(toEpochMs(now), zone)) {
    options = VARIANT_OPTIONS.datetime;
  }
  const text = dateTimeFormat(zone, options).format(epochMs);
  return zoneMissing ? `${text} ${TIMEZONE_MISSING}` : text;
}

/**
 * Formats a YYYY-MM-DD calendar date as "Oct 5, 2026" ("Mon, Oct 5, 2026"
 * with `weekday`), applying no timezone.
 */
// @spec UI-DS-FMT-012
export function formatLocalDate(dateKey, { weekday = false } = {}) {
  const match = typeof dateKey === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey) : null;
  if (!match) return '';
  const [, year, month, day] = match.map(Number);
  // The calendar date is placed at UTC midnight and read back in UTC, so the
  // day shown is exactly the day stored, whatever the machine zone.
  const options = weekday ? { ...VARIANT_OPTIONS.date, weekday: 'short' } : VARIANT_OPTIONS.date;
  return dateTimeFormat('UTC', options).format(Date.UTC(year, month - 1, day));
}

/** Formats a YYYY-MM month key as "Jul 2026", applying no timezone; '' for anything else. */
// @spec UI-DS-FMT-036
export function formatMonth(monthKey) {
  const match = typeof monthKey === 'string' ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(monthKey) : null;
  if (!match) return '';
  return dateTimeFormat('UTC', { month: 'short', year: 'numeric' }).format(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
}

// Offset (local minus UTC, in ms) of a zone at an instant.
function zoneOffsetMs(epochMs, timeZone) {
  const parts = Object.fromEntries(
    dateTimeFormat(timeZone, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    })
      .formatToParts(epochMs)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/**
 * Formats an evaluation's encounter: the wall-clock `encounterLocal` with the
 * abbreviation of `timezone` in effect at `encounterAtIso`, for example
 * "Oct 2, 2026, 2:10 PM EDT". "Not recorded" when encounterLocal is absent.
 */
// @spec UI-DS-FMT-013, UI-DS-FMT-014, UI-DS-TZ-001
export function formatEncounter(content, { recordKey } = {}) {
  const local = content?.encounterLocal;
  const match = typeof local === 'string' ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local) : null;
  if (!match) return NOT_RECORDED;
  const [, year, month, day, hour, minute] = match.map(Number);
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute);
  const atIso = content.encounterAtIso;
  const timeZone = content.timezone;

  if (!isUsableZone(timeZone)) {
    if (atIso) return formatDateTime(atIso, { variant: 'datetime', recordKey });
    // No zone and no instant: the wall clock belongs to an unknown zone, so the
    // time of day is left out rather than shown in an assumed one.
    reportMissingZone(recordKey, `encounter:${local}`);
    return `${formatLocalDate(local.slice(0, 10))} ${TIMEZONE_MISSING}`;
  }

  let instant = atIso ? Date.parse(atIso) : Number.NaN;
  if (Number.isNaN(instant)) instant = wallUtc - zoneOffsetMs(wallUtc - zoneOffsetMs(wallUtc, timeZone), timeZone);
  const wall = dateTimeFormat('UTC', WALL_CLOCK_OPTIONS).format(wallUtc);
  return `${wall} ${zoneAbbreviation(instant, timeZone)}`;
}

const zoneOrNull = (zone) => (typeof zone === 'string' && zone !== '' ? zone : null);

/**
 * The display timezone rule (UI-DS, Formatting and Labels): the zone for an
 * instant of `source`, checked in order: `attempt` (its
 * calendarSnapshot.timezone), `evaluation` (content.timezone),
 * `notification` (params.timezone, else the organization zone),
 * `governanceItem` with `field` (the item's stored timezone for
 * `activationAtIso` when set, else its program's calendar), `programCode`
 * (that program's calendar in bootstrap), and otherwise the
 * organization zone. `bootstrap` is the bootstrap `data`. Null when the
 * selected zone is absent: there is no further fallback, never the browser
 * zone.
 */
// @spec UI-DS-TZ-002, UI-DS-TZ-003, UI-DS-TZ-004, UI-DS-TZ-005, UI-DS-TZ-006, UI-DS-TZ-009, UI-DS-TZ-010, UI-DS-TZ-011, MDATA-ORG-014
export function displayTimeZone(source, bootstrap) {
  const organizationZone = zoneOrNull(bootstrap?.settings?.organization?.timezone);
  if (source?.attempt) return zoneOrNull(source.attempt.calendarSnapshot?.timezone);
  if (source?.evaluation) return zoneOrNull(source.evaluation.content?.timezone);
  if (source?.notification) return zoneOrNull(source.notification.params?.timezone) ?? organizationZone;
  const item = source?.governanceItem;
  // An activation shows in the zone it was entered in, as an attempt shows in its frozen zone.
  if (item && source.field === 'activationAtIso' && zoneOrNull(item.timezone)) return item.timezone;
  const programCode = item ? item.programCode : source?.programCode;
  if (item || programCode) {
    const calendar = (bootstrap?.programCalendars ?? []).find((c) => c.programCode === programCode);
    return zoneOrNull(calendar?.timezone);
  }
  return organizationZone;
}

/**
 * The display zone of an instant that belongs to an evaluation (step 2): its
 * `content.timezone` on a record read, the flat `timezone` of an
 * `EvaluationSummary` row, and for a summary-projection draft row, which
 * carries no content, its program's calendar zone (step 3), the zone its
 * `content.timezone` was taken from when it was created. Null when absent.
 * @spec UI-DS-TZ-003, UI-DS-TZ-006
 */
export function evaluationZone(evaluation, bootstrap) {
  if (evaluation?.content) return displayTimeZone({ evaluation }, bootstrap);
  if (evaluation && Object.hasOwn(evaluation, 'timezone')) return displayTimeZone({ evaluation: { content: { timezone: evaluation.timezone } } }, bootstrap);
  return displayTimeZone({ programCode: evaluation?.programCode }, bootstrap);
}

// The business-duration and period formatters live in the shared domain module (RPT and UI-DS share them).
// @spec UI-DS-FMT-015, UI-DS-FMT-016, UI-DS-FMT-027
export { formatBusinessDuration, formatPeriod } from '../domain/format.js';

/** Formats a percentage score to one decimal ("77.4%"), or "Not scored". */
// @spec UI-DS-FMT-017, UI-DS-FMT-018
export function formatScore(value) {
  if (value === null || value === undefined || value === '') return 'Not scored';
  const number = Number(value);
  if (!Number.isFinite(number)) return 'Not scored';
  return `${number.toFixed(1)}%`;
}

const MASK_CHARACTERS = /[•\s]/g;
const MRN_HIDDEN = 'MRN hidden';

/**
 * Formats a patient identifier from the server's view: "MRN {mrn}" only when
 * the server sent the full `mrn`, otherwise "MRN ending 1034" from
 * `mrnMasked` ("•••• 1034"), or "MRN hidden" when nothing is visible: a
 * fully masked value, or a projection that carries neither field (IAM: a
 * summary projection withholds the MRN, it does not lack one). Never masks
 * or unmasks by itself, and never says an MRN is not recorded.
 */
// @spec UI-DS-FMT-019, UI-DS-FMT-020, UI-DS-FMT-021, UI-DS-FMT-025, UI-DS-FMT-026
export function formatMrn(view) {
  const full = view?.mrn;
  if (typeof full === 'string' && full !== '') return `MRN ${full}`;
  const masked = view?.mrnMasked;
  if (typeof masked !== 'string') return MRN_HIDDEN;
  const visible = masked.replace(MASK_CHARACTERS, '');
  return visible === '' ? MRN_HIDDEN : `MRN ending ${visible}`;
}

/**
 * A user's display name from the bootstrap user directory, "(inactive)"
 * appended for an inactive user. A user ID the directory lacks falls back to
 * the record's name snapshot, then "Unknown user" (IAM, User directory).
 */
// @spec IAM-DIR-005, IAM-DIR-006
export function formatUserName(users, userId, nameSnapshot = null) {
  const user = userId ? (users ?? []).find((u) => u.id === userId) : undefined;
  if (!user) return nameSnapshot ?? 'Unknown user';
  return user.status === 'inactive' ? `${user.name} (inactive)` : user.name;
}

/**
 * A program's name from the bootstrap `programs` list, matched by `code`, else
 * by `id`; the code itself when no program matches or the match has no name;
 * "Not recorded" for a missing code.
 */
// @spec UI-DS-FMT-033
export function programLabel(code, programs) {
  if (code === null || code === undefined || code === '') return NOT_RECORDED;
  const list = Array.isArray(programs) ? programs : [];
  const program = list.find((p) => p?.code === code) ?? list.find((p) => p?.id === code);
  return typeof program?.name === 'string' && program.name !== '' ? program.name : String(code);
}

const COUNT_FORMAT = new Intl.NumberFormat('en-US');

/** A count with thousands separators ("5,000"). */
// @spec UI-DS-FMT-001
export function formatCount(n) {
  return COUNT_FORMAT.format(n);
}

/** A stored time of day ("09:00", "18:30") in the 12-hour form ("9:00 AM", "6:30 PM"); any other value unchanged. */
// @spec UI-DS-FMT-034
export function formatTimeOfDay(hhmm) {
  const match = typeof hhmm === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(hhmm) : null;
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return hhmm ?? '';
  const hour = Number(match[1]);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

// A fixed instant, so a zone's generic name never depends on the clock.
const ZONE_NAME_INSTANT = Date.UTC(2026, 0, 15);

/**
 * A time zone as its generic name followed by the IANA ID in parentheses
 * ("Eastern Time (America/New_York)"), or the ID alone when the platform
 * knows no name (it answers with an offset such as "GMT+00:00").
 */
// @spec UI-DS-FMT-035
export function formatZoneName(zoneId) {
  if (!isUsableZone(zoneId)) return zoneId ?? '';
  const name = dateTimeFormat(zoneId, { timeZoneName: 'longGeneric' })
    .formatToParts(ZONE_NAME_INSTANT)
    .find((part) => part.type === 'timeZoneName')?.value;
  return name && !/^GMT([+-]|$)/.test(name) ? `${name} (${zoneId})` : zoneId;
}
