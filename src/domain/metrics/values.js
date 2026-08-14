// The MetricValue contract of the reporting module (reporting design: The
// MetricValue contract, Small samples, Fingerprints). `metricValue` builds
// the sixteen fields and the one display string; figure extensions (`split`,
// `label`, `alsoRecordedAs`, `weightRange`, `markers`) are the engine's.
import { formatBusinessDuration, formatOneDecimal } from '../format.js';
import { KAPPA_MIN_PAIRS, kappaBand } from '../statistics.js';

import { METRICS } from './catalog.js';
import { buildComparison } from './periods.js';

/** The seven MetricValue units. */
// @spec RPT-VALUE-002
export const METRIC_UNITS = Object.freeze(['count', 'rate', 'score', 'rating', 'hours', 'minutes', 'coefficient']);

/** Averages below 3 records and rates below a denominator of 5 are small samples. */
// @spec RPT-VALUE-021
export const SMALL_SAMPLE_THRESHOLDS = Object.freeze({ average: 3, rate: 5 });

const AVERAGE_UNITS = new Set(['score', 'rating', 'hours', 'minutes']);
/** The units displayed with one decimal, whose comparison is taken at that decimal (RPT-VALUE-035). */
const ONE_DECIMAL_UNITS = new Set(['score', 'rate', 'rating', 'minutes']);

/** One decimal, kept: a score reads "80.0%". */
const oneDecimal = (value) => value.toFixed(1);

/** A whole count with a comma thousands separator (RPT-VALUE-032). */
const COUNT_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });
const grouped = (count) => (typeof count === 'number' && Number.isFinite(count) ? COUNT_FORMAT.format(count) : String(count));

/** One decimal, a trailing ".0" dropped. */
const percentText = formatOneDecimal;

// @spec RPT-VALUE-027, RPT-VALUE-028, RPT-AGREE-007, RPT-VALUE-013, RPT-VALUE-032
function displayOf({ unit, value, numerator, denominator, n, businessDayMinutes, denominatorLabel }) {
  if (value === null && unit === 'coefficient' && n < KAPPA_MIN_PAIRS) return `No data (needs ${KAPPA_MIN_PAIRS} rating pairs; ${n} so far)`;
  if (value === null) return 'No data';
  switch (unit) {
    case 'rate':
      return `${percentText(value)}% (${grouped(numerator)} of ${grouped(denominator)}${denominatorLabel ? ` ${denominatorLabel}` : ''})`;
    case 'score':
      // A score reads as an evaluation's own score does (UI-DS formatScore): a percentage.
      return `${oneDecimal(value)}% (n = ${grouped(n)})`;
    case 'rating':
      return `${value.toFixed(1)} (n = ${grouped(n)})`;
    case 'hours':
      return `${formatBusinessDuration(value * 60, { businessDayMinutes })} (n = ${grouped(n)})`;
    case 'minutes':
      return `${value.toFixed(1)} min (n = ${grouped(n)})`;
    case 'coefficient':
      return `${value.toFixed(2)} (${kappaBand(value)})`;
    default:
      return grouped(value);
  }
}

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * One MetricValue with exactly the sixteen contract fields.
 * `basis` carries `{ fromDate, toDate, programCodes, timezoneRule }`; the
 * catalog adds `population` and `periodBasis`. `previous` is the same
 * metric's MetricValue over the comparison period, or absent.
 * `denominatorLabel` names the denominator inside "(x of y ...)" where the
 * catalog asks for it (escalation rate: "dispositions").
 */
// @spec RPT-VALUE-001, RPT-VALUE-003, RPT-VALUE-004, RPT-VALUE-005, RPT-VALUE-006, RPT-VALUE-007, RPT-VALUE-008, RPT-VALUE-009, RPT-VALUE-010, RPT-VALUE-011, RPT-VALUE-012, RPT-VALUE-013, RPT-VALUE-014, RPT-VALUE-015, RPT-VALUE-016, RPT-VALUE-017, RPT-VALUE-018, RPT-VALUE-019, RPT-VALUE-020
// @spec RPT-VALUE-035
export function metricValue({ key, params = {}, unit, value, numerator, denominator, n, excluded, basis = {}, previous, asOfIso, drillRows = {}, businessDayMinutes, denominatorLabel }) {
  const entry = METRICS[key] ?? {};
  const isRate = unit === 'rate';
  const num = isRate ? Math.trunc(numerator ?? 0) : null;
  const den = isRate ? Math.trunc(denominator ?? 0) : null;
  const count = Math.trunc(n ?? (isRate ? den : 0));
  let figure;
  if (isRate) figure = den > 0 ? (num / den) * 100 : null;
  else if (unit === 'count') figure = finite(value) ?? count;
  else figure = count > 0 ? finite(value) : null;

  let smallSample = false;
  if (figure !== null && isRate) smallSample = den < SMALL_SAMPLE_THRESHOLDS.rate;
  else if (figure !== null && AVERAGE_UNITS.has(unit)) smallSample = count < SMALL_SAMPLE_THRESHOLDS.average;

  const parts = isRate ? ['numerator', 'denominator'] : ['population'];
  const fingerprints = Object.fromEntries(parts.map((part) => [part, drillFingerprint(drillRows[part] ?? [])]));

  let comparison = null;
  if (previous) {
    // Both sides at the one decimal they display, so the stated change is the difference of the figures shown (RPT-VALUE-035).
    const shown = ONE_DECIMAL_UNITS.has(unit) ? (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : v) : (v) => v;
    comparison = buildComparison({
      period: { preset: 'custom', fromDate: basis.fromDate, toDate: basis.toDate },
      current: { value: shown(figure), n: count, smallSample },
      previous: { value: shown(previous.value), n: previous.n, smallSample: previous.smallSample },
    });
    if (ONE_DECIMAL_UNITS.has(unit) && typeof comparison.delta === 'number') comparison.delta = Math.round(comparison.delta * 10) / 10;
    if (comparison.suppressed !== 'open_period' && previous.basis) {
      comparison.fromDate = previous.basis.fromDate ?? comparison.fromDate;
      comparison.toDate = previous.basis.toDate ?? comparison.toDate;
    }
  }

  return {
    key,
    params,
    unit,
    value: figure,
    numerator: num,
    denominator: den,
    n: count,
    display: displayOf({ unit, value: figure, numerator: num, denominator: den, n: count, businessDayMinutes, denominatorLabel }),
    smallSample,
    excluded: { ...(excluded ?? {}) },
    comparison,
    basis: {
      population: entry.population ?? null,
      periodBasis: entry.periodBasis ?? null,
      fromDate: basis.fromDate ?? null,
      toDate: basis.toDate ?? null,
      programCodes: basis.programCodes ?? null,
      timezoneRule: basis.timezoneRule ?? null,
    },
    timeDependent: entry.timeDependent ?? false,
    asOfIso,
    definitionVersion: entry.definitionVersion ?? null,
    drill: { key, params, parts, fingerprints },
  };
}

/** The accessible description of a MetricValue or MetricError, "No data" reasons and the small-sample marker included. */
// @spec RPT-VALUE-016, RPT-VALUE-020, RPT-AGREE-007, RPT-AGREE-008
export function describeMetricValue(value) {
  const label = METRICS[value?.key]?.label ?? value?.key ?? 'Metric';
  if (value?.error) return `${label}: could not be computed (${value.error.code}).`;
  if (value.value === null) {
    let reason = 'no records';
    if (value.unit === 'rate' && value.n > 0) reason = 'zero denominator';
    else if (value.unit === 'rate') reason = 'no records, zero denominator';
    else if (value.unit === 'coefficient' && value.n > 0) reason = value.n < KAPPA_MIN_PAIRS ? 'too few pairs' : 'no variation';
    else if (value.n > 0) reason = 'too few records';
    return `${label}: No data (${reason}).`;
  }
  return `${label}: ${value.display}${value.smallSample ? '. Small sample' : ''}.`;
}

/**
 * 64-bit FNV-1a, 16 hex digits, over the sorted `<id>:<version>` pairs of
 * the rows joined by line feeds. Computed on two 32-bit halves.
 */
// @spec RPT-VALUE-022
export function drillFingerprint(rows) {
  const text = (rows ?? []).map((row) => `${row.id}:${row.version}`).sort().join('\n');
  const bytes = new TextEncoder().encode(text);
  let lo = 0x84222325;
  let hi = 0xcbf29ce4;
  for (const byte of bytes) {
    lo = (lo ^ byte) >>> 0;
    // (hi:lo) * 0x100000001b3 mod 2^64: the prime is 2^40 + 0x1b3.
    const low = lo * 0x1b3;
    const carry = Math.floor(low / 0x100000000);
    hi = (hi * 0x1b3 + lo * 0x100 + carry) % 0x100000000;
    lo = low % 0x100000000;
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}
