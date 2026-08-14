// Pure formatting shared by the reporting module and the UI (reporting design,
// Code modules; design-system design, Formatting). `src/ui/format.js`
// re-exports `formatBusinessDuration` and `formatPeriod`, so a tile and an SLA
// chip print one duration, and every chart subtitle and page one period, the
// same way. Dates go through DATA's cached `formatterFor` (src/domain/dates.js),
// the one place outside src/ui/format.js that builds an Intl.DateTimeFormat.

import { formatterFor } from './dates.js';

/**
 * Formats business minutes as "3h 20m", "45m" or "2d 4h", a day being the
 * program calendar's business-day length (`businessDayMinutes`); without
 * that length, hours and minutes only ("29h"). With `suffix`, appends
 * "business".
 */
// @spec UI-DS-FMT-015, UI-DS-FMT-016, UI-DS-FMT-027, RPT-VALUE-015
export function formatBusinessDuration(minutes, { businessDayMinutes, suffix = false } = {}) {
  if (minutes === null || minutes === undefined || !Number.isFinite(Number(minutes))) return '';
  let remaining = Math.max(0, Math.round(Number(minutes)));
  const dayLength = Number(businessDayMinutes);
  let text;
  if (Number.isFinite(dayLength) && dayLength > 0 && remaining >= dayLength) {
    const days = Math.floor(remaining / dayLength);
    const hours = Math.floor((remaining - days * dayLength) / 60);
    text = hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  } else if (remaining >= 60) {
    const hours = Math.floor(remaining / 60);
    remaining -= hours * 60;
    text = remaining > 0 ? `${hours}h ${remaining}m` : `${hours}h`;
  } else {
    text = `${remaining}m`;
  }
  return suffix ? `${text} business` : text;
}

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY = formatterFor('UTC', { month: 'short', day: 'numeric', year: 'numeric' });

/** "Oct 5, 2026" for a YYYY-MM-DD key, read at UTC midnight so no zone moves the day; "" otherwise. */
function dayText(dateKey) {
  const match = typeof dateKey === 'string' ? DATE_KEY.exec(dateKey) : null;
  return match ? DAY.format(Date.UTC(+match[1], +match[2] - 1, +match[3])) : '';
}

/** A zone's generic name ("Eastern Time"), "UTC" for UTC, the zone ID when the platform knows no name. */
function zoneName(timeZone) {
  if (/^(Etc\/)?(UTC|GMT)$/.test(timeZone)) return 'UTC';
  const name = formatterFor(timeZone, { timeZoneName: 'longGeneric' })
    ?.formatToParts(0)
    .find((p) => p.type === 'timeZoneName')?.value;
  // A zone with no generic name falls back to an offset ("GMT+05:30"), which names no place.
  return name && !/^GMT[+-]/.test(name) ? name : timeZone;
}

/**
 * A period of YYYY-MM-DD keys in words: "Jul 1 to Sep 30, 2026 (Eastern Time)",
 * "Dec 1, 2025 to Jan 31, 2026", "from Jul 1, 2026", "to Oct 8, 2026" or
 * "all time"; the zone only when `timezone` is given. A null period returns "".
 */
// @spec UI-DS-FMT-031, UI-DS-FMT-032, RPT-PERIOD-017, RPT-CHART-004
export function formatPeriod(period) {
  if (!period) return '';
  const from = dayText(period.fromDate);
  const to = dayText(period.toDate);
  let range = 'all time';
  if (from && to) range = `${period.fromDate.slice(0, 4) === period.toDate.slice(0, 4) ? from.replace(/, \d{4}$/, '') : from} to ${to}`;
  else if (from) range = `from ${from}`;
  else if (to) range = `to ${to}`;
  return period.timezone ? `${range} (${zoneName(period.timezone)})` : range;
}

/** One decimal, a trailing ".0" dropped ("10", "2.1"): rates and point deltas (RPT-VALUE-012, RPT-VALUE-033). */
// @spec RPT-VALUE-033
export function formatOneDecimal(value) {
  return String(Math.round(value * 10) / 10);
}

const SPAN_PRESETS = Object.freeze({ previous_week: 'previous week', previous_month: 'previous month', previous_quarter: 'previous quarter' });

/**
 * A comparison's span in words, one name for headlines, KPI tiles and the profile header: the preset's word
 * ("previous month"), else the window's days ("previous 30 days"), else "previous period".
 */
// @spec RPT-VALUE-034
export function comparisonSpanText(preset, keys) {
  if (Object.hasOwn(SPAN_PRESETS, preset ?? '')) return SPAN_PRESETS[preset];
  if (!keys?.fromDate || !keys?.toDate) return 'previous period';
  const days = Math.round((Date.parse(`${keys.toDate}T00:00:00Z`) - Date.parse(`${keys.fromDate}T00:00:00Z`)) / 86400000) + 1;
  return `previous ${days} ${days === 1 ? 'day' : 'days'}`;
}
