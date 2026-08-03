// Periods of the reporting module (reporting design: Period basis and time
// zones, Workflow status and transitions). Date keys come only from DATA's
// `localDateOf(iso, timezone)` (RPT-CALC-012); calendar-date arithmetic on
// `YYYY-MM-DD` keys and the ISO-week helpers stay private to this file.
//
// Pure: no clock. Every function that needs "today" takes `asOfIso` and the
// viewer's zone.
import { localDateOf } from '../dates.js';
import { countedVersion } from '../workflow.js';

/** The period preset keys (reporting design, Presets table). */
// @spec RPT-PERIOD-023
export const PERIOD_PRESETS = Object.freeze([
  'last_7_days',
  'last_30_days',
  'current_week',
  'current_month',
  'current_quarter',
  'current_year',
  'previous_week',
  'previous_month',
  'previous_quarter',
  'custom',
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// ---------------------------------------------------------------------------
// Calendar-date arithmetic on date keys (private)

function dayNumber(dateKey) {
  const [, y, m, d] = DATE_KEY_RE.exec(dateKey);
  return Math.floor(Date.UTC(Number(y), Number(m) - 1, Number(d)) / DAY_MS);
}

function keyOfDay(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function addDays(dateKey, days) {
  return keyOfDay(dayNumber(dateKey) + days);
}

/** A date key moved by whole calendar days (for the families' day windows). */
export function shiftDateKey(dateKey, days) {
  return addDays(dateKey, days);
}

/** Inclusive number of days from one key to another. */
function daysBetween(fromKey, toKey) {
  return dayNumber(toKey) - dayNumber(fromKey) + 1;
}

/** The Monday of the ISO week holding the key. */
function weekStart(dateKey) {
  const day = dayNumber(dateKey);
  const weekday = (new Date(day * DAY_MS).getUTCDay() + 6) % 7; // Monday 0
  return keyOfDay(day - weekday);
}

function monthStart(dateKey) {
  return `${dateKey.slice(0, 7)}-01`;
}

function monthEnd(dateKey) {
  const [y, m] = [Number(dateKey.slice(0, 4)), Number(dateKey.slice(5, 7))];
  return keyOfDay(Math.floor(Date.UTC(y, m, 0) / DAY_MS));
}

function quarterStart(dateKey) {
  const month = Number(dateKey.slice(5, 7));
  const first = month - ((month - 1) % 3);
  return `${dateKey.slice(0, 4)}-${String(first).padStart(2, '0')}-01`;
}

const isEmpty = (value) => value === null || value === undefined || value === '';
const boundOf = (value) => (isEmpty(value) ? null : value);

// ---------------------------------------------------------------------------
// Presets, comparison and trend window

/**
 * The resolved period of a preset (or `{ preset, fromDate, toDate }`) on
 * today's date in the viewer's zone at `asOfIso`.
 * @returns {{ preset: string | null, fromDate: string | null, toDate: string | null, timezone: string }}
 */
// @spec RPT-PERIOD-015, RPT-PERIOD-016, RPT-PERIOD-019, RPT-PERIOD-020, RPT-PERIOD-021, RPT-PERIOD-022, RPT-PERIOD-023, RPT-PERIOD-024
export function resolvePeriod(input, { asOfIso, timezone }) {
  const request = typeof input === 'string' ? { preset: input } : (input ?? {});
  const preset = request.preset ?? (isEmpty(request.fromDate) && isEmpty(request.toDate) ? null : 'custom');
  if (preset === null || preset === 'custom') {
    return { preset, fromDate: boundOf(request.fromDate), toDate: boundOf(request.toDate), timezone };
  }
  const today = localDateOf(asOfIso, timezone);
  const span = (fromDate, toDate = today) => ({ preset, fromDate, toDate, timezone });
  switch (preset) {
    case 'last_7_days':
      return span(addDays(today, -6));
    case 'last_30_days':
      return span(addDays(today, -29));
    case 'current_week':
      return span(weekStart(today));
    case 'current_month':
      return span(monthStart(today));
    case 'current_quarter':
      return span(quarterStart(today));
    case 'current_year':
      return span(`${today.slice(0, 4)}-01-01`);
    case 'previous_week': {
      const from = addDays(weekStart(today), -7);
      return span(from, addDays(from, 6));
    }
    case 'previous_month': {
      const from = monthStart(addDays(monthStart(today), -1));
      return span(from, monthEnd(from));
    }
    case 'previous_quarter': {
      const end = addDays(quarterStart(today), -1);
      return span(quarterStart(end), end);
    }
    default:
      throw new Error(`Unknown period preset ${preset}`);
  }
}

/**
 * The comparison period: the whole unit before a `previous_*` period, else
 * the same number of days ending the day before `fromDate`; null when a
 * bound is empty.
 */
// @spec RPT-PERIOD-025, RPT-PERIOD-026, RPT-PERIOD-027, RPT-PERIOD-029
export function comparisonPeriod(period) {
  const fromDate = boundOf(period?.fromDate);
  const toDate = boundOf(period?.toDate);
  if (!fromDate || !toDate) return null;
  switch (period.preset) {
    case 'previous_week':
      return { fromDate: addDays(fromDate, -7), toDate: addDays(fromDate, -1) };
    case 'previous_month': {
      const from = monthStart(addDays(fromDate, -1));
      return { fromDate: from, toDate: monthEnd(from) };
    }
    case 'previous_quarter': {
      const from = quarterStart(addDays(fromDate, -1));
      return { fromDate: from, toDate: addDays(fromDate, -1) };
    }
    default: {
      const days = daysBetween(fromDate, toDate);
      const to = addDays(fromDate, -1);
      return { fromDate: addDays(to, -(days - 1)), toDate: to };
    }
  }
}

/**
 * The MetricValue `comparison` of a period from the current and previous
 * sides `{ value, n, smallSample }`. Suppressed `open_period` when a bound is
 * empty, `no_previous_data` when the previous side has no records, and
 * `small_sample` when either side is a small sample.
 */
// @spec RPT-PERIOD-025, RPT-PERIOD-029, RPT-PERIOD-030, RPT-PERIOD-031
export function buildComparison({ period, current, previous }) {
  const keys = comparisonPeriod(period);
  if (!keys) return { previousValue: null, delta: null, previousN: null, fromDate: null, toDate: null, suppressed: 'open_period' };
  const previousValue = previous?.value ?? null;
  const previousN = previous?.n ?? 0;
  let suppressed = null;
  if (previousN === 0 || previousValue === null) suppressed = 'no_previous_data';
  else if (current?.smallSample || previous?.smallSample) suppressed = 'small_sample';
  const currentValue = current?.value ?? null;
  const delta = suppressed === null && currentValue !== null ? currentValue - previousValue : null;
  return { previousValue, delta, previousN, fromDate: keys.fromDate, toDate: keys.toDate, suppressed };
}

/** The 8 ISO weeks ending with the week holding `toDate`, or today in the viewer's zone. */
// @spec RPT-PERIOD-033, RPT-PERIOD-034, RPT-PERIOD-035
export function trendWindow(period, { asOfIso, timezone }) {
  const anchor = boundOf(period?.toDate) ?? localDateOf(asOfIso, timezone);
  const last = weekStart(anchor);
  const weekKeys = Array.from({ length: 8 }, (_, i) => addDays(last, (i - 7) * 7));
  return { weekKeys, label: `8 weeks to the week of ${last}` };
}

// ---------------------------------------------------------------------------
// Buckets

/** The bucket key of a date key: the key itself, its week's Monday, or `YYYY-MM`. */
// @spec RPT-PERIOD-039
export function bucketKey(dateKey, bucket) {
  if (bucket === 'week') return weekStart(dateKey);
  if (bucket === 'month') return dateKey.slice(0, 7);
  return dateKey;
}

/**
 * The time buckets of a period; an open bound takes the earliest or latest
 * of `dateKeys`. Day buckets only up to 31 days; week by default up to 26
 * weeks (182 days), month beyond.
 */
// @spec RPT-PERIOD-039, RPT-PERIOD-040, RPT-PERIOD-041, RPT-PERIOD-042
export function bucketsFor(period, { bucket, dateKeys = [] } = {}) {
  const known = dateKeys.filter((key) => typeof key === 'string' && DATE_KEY_RE.test(key)).sort();
  const fromDate = boundOf(period?.fromDate) ?? known[0] ?? null;
  const toDate = boundOf(period?.toDate) ?? known.at(-1) ?? null;
  if (!fromDate || !toDate || fromDate > toDate) return { bucket: bucket ?? 'week', keys: [], fromDate, toDate, offered: ['week', 'month'] };
  const days = daysBetween(fromDate, toDate);
  const offered = days <= 31 ? ['day', 'week', 'month'] : ['week', 'month'];
  const chosen = bucket ?? (days <= 182 ? 'week' : 'month');
  if (!offered.includes(chosen)) throw new Error(`Bucket ${chosen} is not offered for ${days} days.`);
  const keys = [];
  for (let key = fromDate; key <= toDate; key = addDays(key, 1)) {
    const k = bucketKey(key, chosen);
    if (keys.at(-1) !== k) keys.push(k);
  }
  return { bucket: chosen, keys, fromDate, toDate, offered };
}

/**
 * The clipped `{ fromDate, toDate }` of a week or month bucket whose figure basis covers fewer
 * days than the whole bucket (the period cuts it), or null for a whole bucket, a day bucket
 * (`bucket` 'day') or a basis with no dates. Reads the figure's own basis; computes no figure.
 */
// @spec RPT-PERIOD-048
export function partialBucket(key, basis, bucket) {
  if (bucket === 'day' || typeof key !== 'string' || !boundOf(basis?.fromDate) || !boundOf(basis?.toDate)) return null;
  const whole = bucketPeriod(key, null);
  const clipped = bucketPeriod(key, basis);
  return clipped.fromDate !== whole.fromDate || clipped.toDate !== whole.toDate ? clipped : null;
}

/** The `[fromDate, toDate]` of one bucket key, clipped to the period. */
export function bucketPeriod(key, period) {
  let fromDate;
  let toDate;
  if (/^\d{4}-\d{2}$/.test(key)) {
    fromDate = `${key}-01`;
    toDate = monthEnd(fromDate);
  } else {
    fromDate = key;
    toDate = addDays(key, 6);
  }
  const from = boundOf(period?.fromDate);
  const to = boundOf(period?.toDate);
  return { fromDate: from && from > fromDate ? from : fromDate, toDate: to && to < toDate ? to : toDate };
}

// ---------------------------------------------------------------------------
// Membership

/**
 * The records whose date key is in the period. While a bound is set, a
 * record with no date key is excluded as `missing_encounter_date`; an open
 * period keeps it.
 */
// @spec RPT-PERIOD-012, RPT-PERIOD-013, RPT-PERIOD-014, RPT-PERIOD-037, RPT-PERIOD-038
export function selectInPeriod(records, period, keyOf) {
  const fromDate = boundOf(period?.fromDate);
  const toDate = boundOf(period?.toDate);
  const included = [];
  const missing = [];
  for (const record of records) {
    if (!fromDate && !toDate) {
      included.push(record);
      continue;
    }
    const key = keyOf(record);
    if (key === null || key === undefined) missing.push(record);
    else if ((!fromDate || key >= fromDate) && (!toDate || key <= toDate)) included.push(record);
  }
  return { included, excluded: { missing_encounter_date: missing } };
}

const PERIOD_BASIS_TEXT = Object.freeze({
  encounter_date: 'by encounter date',
  decision_date: 'by decision date',
  attempt_date: 'by attempt date',
  closure_date: 'by closure date',
  return_date: 'by return date',
  transition_date: 'by transition date',
  case_opening_date: 'by case opening date',
  case_resolution_date: 'by case resolution date',
});

/** The view label of a period basis ("by encounter date"). */
// @spec RPT-PERIOD-002
export function periodBasisLabel(periodBasis) {
  return PERIOD_BASIS_TEXT[periodBasis] ?? null;
}

// ---------------------------------------------------------------------------
// Date keys

/** The date key of an encounter wall-clock value, or null when it is missing or invalid. */
export function encounterDateKey(content) {
  const local = content?.encounterLocal;
  if (typeof local !== 'string') return null;
  const match = WALL_TIME_RE.exec(local);
  if (!match) return null;
  const [year, , , hour, minute] = match.slice(1).map(Number);
  // DATA's wall-time bounds (parseLocalWallTime): years 1900 to 2200, a real date and time.
  if (year < 1900 || year > 2200 || hour > 23 || minute > 59) return null;
  const dateKey = local.slice(0, 10);
  return keyOfDay(dayNumber(dateKey)) === dateKey ? dateKey : null;
}

/** The encounter date key of the counted version, else of the latest version (the record content for a never-submitted draft). */
// @spec RPT-PERIOD-003, RPT-PERIOD-004, RPT-PERIOD-011, RPT-PERIOD-037
export function evaluationDateKey(evaluation) {
  const version = countedVersion(evaluation) ?? evaluation?.versions?.at(-1) ?? null;
  return encounterDateKey(version ? version.content : evaluation?.content);
}

const zoneOf = (calendar) => calendar?.timezone;

/** A review decision's `decidedAtIso` in the program zone. */
// @spec RPT-PERIOD-005, RPT-PERIOD-010
export function decisionDateKey(decision, programCalendar) {
  return localDateOf(decision?.decidedAtIso, zoneOf(programCalendar));
}

/** A review cycle's date key: its validating decision's `decidedAtIso` in the program zone. */
// @spec RPT-PERIOD-044, RPT-PERIOD-010
export function reviewCycleDateKey(cycle, programCalendar) {
  return localDateOf(cycle?.decidedAtIso, zoneOf(programCalendar));
}

/** A closure's own `atIso` in the program zone. */
// @spec RPT-PERIOD-006, RPT-PERIOD-010
export function closureDateKey(closure, programCalendar) {
  return localDateOf(closure?.atIso, zoneOf(programCalendar));
}

/** A coaching return's `endedAtIso` in the program zone. */
// @spec RPT-PERIOD-006
export function coachingReturnDateKey(entry, programCalendar) {
  return localDateOf(entry?.endedAtIso, zoneOf(programCalendar));
}

/**
 * An attempt's `closedAtIso` when closed, else `startedAtIso`, in its
 * calendar snapshot zone. A measured attempt is always completed, so it is
 * dated by its `closedAtIso` (RPT-PERIOD-045).
 */
// @spec RPT-PERIOD-007, RPT-PERIOD-010, RPT-PERIOD-011, RPT-PERIOD-045
export function attemptDateKey(attempt) {
  return localDateOf(attempt?.closedAtIso ?? attempt?.startedAtIso, attempt?.calendarSnapshot?.timezone);
}

const RESTING = new Set(['resolved', 'adjusted_below_threshold']);

/** A case's openings: its creation and every reopening from a resting status, in the program zone. */
// @spec RPT-PERIOD-008
export function caseOpeningDateKeys(recurrenceCase, programCalendar) {
  const instants = [recurrenceCase?.createdAtIso, ...(recurrenceCase?.statusHistory ?? []).filter((h) => h.toStatus === 'open' && RESTING.has(h.fromStatus)).map((h) => h.atIso)];
  return instants.map((iso) => localDateOf(iso, zoneOf(programCalendar)));
}

/** A case's resolutions by `resolvedAtIso`, in the program zone. */
// @spec RPT-PERIOD-008
export function caseResolutionDateKeys(recurrenceCase, programCalendar) {
  return (recurrenceCase?.resolutions ?? []).map((r) => localDateOf(r.resolvedAtIso, zoneOf(programCalendar)));
}

const REOPEN_TO = Object.freeze({ qa_lead_review: 'submitted', qas_rework: 'returned' });

/**
 * The lifecycle transitions of an evaluation read from its own history
 * (reporting design, Workflow transitions), each dated by its own instant in
 * the program zone.
 * @returns {Array<{ evaluationId, from, to, atIso, dateKey, byUserId, historyEntryId }>}
 */
// @spec RPT-POP-020, RPT-PERIOD-043
export function workflowTransitions(evaluation, programCalendar) {
  const out = [];
  const add = (from, to, atIso, byUserId, historyEntryId) => {
    if (!atIso) return;
    out.push({ evaluationId: evaluation.id, from, to, atIso, dateKey: localDateOf(atIso, zoneOf(programCalendar)), byUserId: byUserId ?? null, historyEntryId });
  };
  for (const version of evaluation.versions ?? []) {
    if (version.reasonKey === 'submitted') add('draft', 'submitted', version.createdAtIso, version.createdByUserId, version.id);
    if (version.reasonKey === 'rework_resubmitted') add('returned', 'submitted', version.createdAtIso, version.createdByUserId, version.id);
  }
  const DECISION_TO = { not_escalated: 'closed', returned_for_rework: 'returned', assigned_to_operations: 'assigned_ops' };
  for (const d of evaluation.reviewDecisions ?? []) {
    if (DECISION_TO[d.decision]) add('submitted', DECISION_TO[d.decision], d.decidedAtIso, d.decidedByUserId, d.id);
  }
  for (const entry of evaluation.coachingHistory ?? []) {
    if (entry.submittedAtIso) add('assigned_ops', 'coaching_delivered', entry.submittedAtIso, entry.submittedByUserId, entry.id);
    if (entry.endedKind === 'returned_to_operations') add('coaching_delivered', 'assigned_ops', entry.endedAtIso, entry.endedByUserId, entry.id);
  }
  const response = evaluation.coachingResponse;
  if (response?.submittedAtIso) add('assigned_ops', 'coaching_delivered', response.submittedAtIso, response.submittedByUserId, response.id);
  const closures = [evaluation.closure, ...(evaluation.administrativeReopenings ?? []).map((r) => r.priorClosure)];
  for (const closure of closures) {
    if (closure?.kind === 'coaching_accepted') add('coaching_delivered', 'closed', closure.atIso, closure.byUserId, closure.id);
  }
  for (const r of evaluation.administrativeReopenings ?? []) {
    if (REOPEN_TO[r.destination]) add(r.priorStatus, REOPEN_TO[r.destination], r.reopenedAtIso, r.actorUserId, r.id);
  }
  return out;
}
