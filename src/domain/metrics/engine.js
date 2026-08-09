// The reporting engine (reporting design: Evaluation instant, The MetricValue
// contract, Drill-down and Reproducibility; Decisions: Pure module entry
// points). `computeMetrics` computes every figure of one request at one
// `asOfIso`; `drillRows` returns every row behind one part of a figure,
// recomputed with the same evaluator at the figure's instant. Families
// implement `{ figure(ctx, params), rows(ctx, params, part, group) }`.
// `computeReport` is the same computation for a report definition's content:
// its evaluation filters select records through the counted (or latest)
// version, which an EvaluationFilter cannot express (Custom Report Builder).
import { localDateOf, parseLocalWallTime } from '../dates.js';
import { CLASSIFICATION_KEYS, EVALUATION_STATUSES } from '../constants.js';
import { decodeEvaluationFilter } from '../evaluationFilter.js';
import { normalizeMrn } from '../masking.js';
import { deriveOccurrences } from '../recurrence.js';
import { countedVersion } from '../workflow.js';

import { METRICS } from './catalog.js';
import { EVALUATORS } from './families/index.js';
import { bucketPeriod, bucketsFor, comparisonPeriod, encounterDateKey, evaluationDateKey, resolvePeriod, selectInPeriod } from './periods.js';
import { calendarOf, populationRows } from './populations.js';
import { evaluationRow, liveStateOf } from './rows.js';
import { drillFingerprint, metricValue } from './values.js';

export { LIVE_STATE_BUCKETS } from './rows.js';

const MINUTE_MS = 60 * 1000;

/** `now` truncated down to the whole minute. */
// @spec DATA-DOMAIN-004
function asOfOf(now) {
  const ms = typeof now === 'number' ? now : Date.parse(now);
  if (!Number.isFinite(ms)) throw new Error(`computeMetrics needs an ISO instant or epoch ms as now, got ${now}`);
  return new Date(ms - (((ms % MINUTE_MS) + MINUTE_MS) % MINUTE_MS)).toISOString();
}

const TIMEZONE_RULE = Object.freeze({
  encounter_date: 'evaluation_timezone',
  attempt_date: 'attempt_timezone',
});

// ---------------------------------------------------------------------------
// Filter matching (EvaluationFilter on the record a figure reads)

const inList = (wanted, value) => wanted === undefined || (value !== undefined && value !== null && wanted.includes(value));

function flagMatches(content, kind, wanted) {
  if (!content) return false;
  const codes = Object.entries(content.flags ?? {})
    .filter(([, flag]) => flag?.kind === kind)
    .map(([code]) => code);
  if (wanted === 'any') return codes.length > 0;
  if (wanted === 'none') return codes.length === 0;
  return codes.some((code) => wanted.includes(code));
}

/**
 * Whether a record's view `p` (the counted version for quality figures, the
 * reader's current record otherwise) matches the filter, with the same rules
 * as the All Evaluations list.
 */
function matchesFilter(f, p, evaluation, asOfIso) {
  const c = p.content;
  if (!inList(f.status, p.status) || !inList(f.programCode, p.programCode)) return false;
  if (!inList(f.careNavigatorId, c?.careNavigatorId) || !inList(f.encounterTypeId, c?.encounterTypeId)) return false;
  if (!inList(f.qasUserId, p.qasUserId) || !inList(f.assignedQasUserId, p.assignedQasUserId)) return false;
  if (f.opsAssigneeUserId && !(p.opsAssigneeUserIds ?? []).some((id) => f.opsAssigneeUserId.includes(id))) return false;
  if (f.scoreClassification && (!('scoreClassification' in p) || !f.scoreClassification.includes(p.scoreClassification ?? 'unclassified'))) return false;
  if (!inList(f.effectiveSeverity, p.effectiveSeverity)) return false;
  if (f.closedFromIso && !(p.status === 'closed' && p.closure?.atIso && Date.parse(p.closure.atIso) >= Date.parse(f.closedFromIso))) return false;
  if (f.counted !== undefined && (countedVersion(evaluation) !== null) !== f.counted) return false;
  if (f.redFlag && !flagMatches(c, 'red_flag', f.redFlag)) return false;
  if (f.criticalFailure && !flagMatches(c, 'critical_failure', f.criticalFailure)) return false;
  if (f.slaLiveState && !f.slaLiveState.includes(liveStateOf(evaluation, asOfIso))) return false;
  if (f.encounterFromDate || f.encounterToDate) {
    const date = encounterDateKey(c);
    if (date === null || (f.encounterFromDate && date < f.encounterFromDate) || (f.encounterToDate && date > f.encounterToDate)) return false;
  }
  if (f.q !== undefined) {
    const byMrn = typeof c?.mrn === 'string' && normalizeMrn(c.mrn) !== '' && normalizeMrn(c.mrn) === normalizeMrn(f.q);
    if (p.id !== f.q.trim() && !byMrn) return false;
  }
  return true;
}

function countedView(evaluation) {
  const v = countedVersion(evaluation);
  if (!v) return evaluation;
  return { ...evaluation, programCode: v.programCode ?? evaluation.programCode, content: v.content, score: v.score, scoreClassification: v.scoreClassification, effectiveSeverity: v.effectiveSeverity };
}

/** The version a report filter reads: the counted version, else the latest submitted version; never the working content. */
function reportVersionOf(evaluation) {
  return countedVersion(evaluation) ?? evaluation.versions?.at(-1) ?? null;
}

/** The group value of an evaluation for each value grouping of a report, read from the same view as the report filters. */
const REPORT_GROUP_VALUE = Object.freeze({
  care_navigator: (e) => reportVersionOf(e)?.content?.careNavigatorId,
  qas: (e) => e.qasUserId,
  status: (e) => e.status,
  classification: (e) => countedVersion(e)?.scoreClassification,
  encounter_type: (e) => reportVersionOf(e)?.content?.encounterTypeId,
});

/**
 * The evaluations a report definition's filters select: `statuses` on the
 * current status, `classifications` on the counted version (an evaluation
 * with none never matches), `encounterTypeIds` on the counted or latest
 * version. An empty list does not filter; `encounterTypeIds` null does not
 * filter and an empty list matches nothing (every listed type removed).
 */
// @spec RPT-DEF-008, RPT-DEF-009, RPT-DEF-010, RPT-BUILD-011
function reportSelection({ statuses = [], classifications = [], encounterTypeIds = null } = {}) {
  return (e) =>
    (statuses.length === 0 || statuses.includes(e.status)) &&
    (classifications.length === 0 || classifications.includes(countedVersion(e)?.scoreClassification)) &&
    (encounterTypeIds === null || encounterTypeIds.includes(REPORT_GROUP_VALUE.encounter_type(e)));
}

// ---------------------------------------------------------------------------
// The request context

// @spec RPT-LIST-048
function decodeFilter(filter, actor) {
  if (!filter || typeof filter !== 'object') return null;
  const { filter: decoded } = decodeEvaluationFilter(filter, { meUserId: actor?.userId });
  return Object.keys(decoded).length > 0 ? decoded : null;
}

function businessDayMinutesOf(calendar) {
  const toMinutes = (hhmm) => (typeof hhmm === 'string' && /^\d{2}:\d{2}$/.test(hhmm) ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) : null);
  const start = toMinutes(calendar?.businessStartLocal);
  const end = toMinutes(calendar?.businessEndLocal);
  return start === null || end === null || end <= start ? undefined : end - start;
}

/**
 * The context one request computes in: `{ snapshot, actor, asOfIso,
 * timezone, period, programCodes, filter, page, targetGroup (one row of the
 * `target` grouping), population(name),
 * current(evaluation), calendarFor(programCode), inPeriod(records, keyOf) }`.
 * `population(name)` is narrowed to the programs and the filter.
 */
function createContext({ snapshot, actor, asOfIso, timezone, period, programCodes, filter, page, targetGroup, select = null, shared, onKeys }) {
  const cache = shared ?? { populations: new Map(), current: new Map() };
  const ctx = {
    snapshot,
    actor,
    asOfIso,
    timezone,
    period,
    programCodes,
    filter,
    page,
    targetGroup,
    select,
    current(evaluation) {
      if (typeof snapshot.project !== 'function') return evaluation;
      if (!cache.current.has(evaluation)) cache.current.set(evaluation, snapshot.project(actor, 'evaluations', evaluation));
      return cache.current.get(evaluation) ?? evaluation;
    },
    // @spec RPT-PERIOD-010
    calendarFor: (programCode) => calendarOf(snapshot, programCode),
    inPeriod(records, keyOf) {
      const selected = selectInPeriod(records, period, keyOf);
      if (onKeys) for (const record of selected.included) onKeys(keyOf(record));
      return selected;
    },
    population(name) {
      if (cache.populations.has(name)) return cache.populations.get(name);
      const rows = visibleRows(name, snapshot, actor, page).filter((row) => keepRow(ctx, name, row));
      cache.populations.set(name, rows);
      return rows;
    },
    /** The same request over another period, sharing the population cache. */
    withPeriod(other) {
      return createContext({ snapshot, actor, asOfIso, timezone, period: other, programCodes, filter, page, targetGroup, select, shared: cache });
    },
    businessDayMinutes() {
      const codes = programCodes ?? [...new Set((snapshot.programCalendars ?? []).map((c) => c.programCode))];
      const lengths = [...new Set(codes.map((code) => businessDayMinutesOf(calendarOf(snapshot, code))))];
      return lengths.length === 1 ? lengths[0] : undefined;
    },
  };
  return ctx;
}

const VISIBLE_ROWS = new WeakMap();

/** A population after visibility, kept per snapshot and reader: it depends on neither the instant nor the period. */
function visibleRows(name, snapshot, actor, page) {
  if (!VISIBLE_ROWS.has(snapshot)) VISIBLE_ROWS.set(snapshot, new Map());
  const cache = VISIBLE_ROWS.get(snapshot);
  const key = [name, actor.userId, actor.role, [...(actor.programCodes ?? [])].sort().join(','), page ?? ''].join('|');
  if (!cache.has(key)) cache.set(key, populationRows(name, snapshot, actor, { page }));
  return cache.get(key);
}

function keepRow(ctx, name, row) {
  if (name === 'recurrence_cases') {
    if (ctx.programCodes && !ctx.programCodes.includes(row.programCode)) return false;
    const f = ctx.filter;
    return !f || (inList(f.programCode, row.programCode) && inList(f.careNavigatorId, row.careNavigatorId));
  }
  const evaluation = row.evaluation ?? row;
  if (ctx.select && !ctx.select(evaluation)) return false;
  const view = name === 'counted_evaluations' ? countedView(evaluation) : (ctx.current(evaluation) ?? evaluation);
  if (ctx.programCodes && !ctx.programCodes.includes(view.programCode ?? evaluation.programCode)) return false;
  return !ctx.filter || matchesFilter(ctx.filter, view, evaluation, ctx.asOfIso);
}

function contextFor(request, snapshot, actor, { now, timezone }, { datesWin = false } = {}) {
  const asOfIso = asOfOf(now);
  let period;
  if (datesWin && (request.fromDate || request.toDate)) {
    period = { ...resolvePeriod({ preset: 'custom', fromDate: request.fromDate, toDate: request.toDate }, { asOfIso, timezone }), preset: request.preset ?? 'custom' };
  } else {
    period = resolvePeriod({ preset: request.preset, fromDate: request.fromDate, toDate: request.toDate }, { asOfIso, timezone });
  }
  const programCodes = Array.isArray(request.programCodes) && request.programCodes.length > 0 ? [...request.programCodes] : null;
  return createContext({ snapshot, actor, asOfIso, timezone, period, programCodes, filter: decodeFilter(request.filter, actor), page: request.page ?? null });
}

function evaluatorFor(key) {
  if (!METRICS[key]) throw new Error(`Unknown metric key ${key}`);
  const evaluator = EVALUATORS[key];
  if (!evaluator) throw new Error(`No evaluator for metric ${key}`);
  return evaluator;
}

// ---------------------------------------------------------------------------
// Figures

const EXTENSIONS = ['split', 'label', 'alsoRecordedAs', 'weightRange', 'markers'];

// @spec RPT-VALUE-015
function valueFrom(ctx, key, params, fig, previous) {
  const entry = METRICS[key];
  const bounded = entry.periodBasis !== null;
  return metricValue({
    key,
    params,
    unit: entry.unit,
    value: fig.value,
    numerator: fig.numerator,
    denominator: fig.denominator,
    n: fig.n,
    excluded: fig.excluded,
    basis: {
      fromDate: bounded ? ctx.period.fromDate : null,
      toDate: bounded ? ctx.period.toDate : null,
      programCodes: ctx.programCodes,
      timezoneRule: bounded ? (TIMEZONE_RULE[entry.periodBasis] ?? 'program_timezone') : null,
    },
    previous,
    asOfIso: ctx.asOfIso,
    drillRows: fig.drillRows ?? {},
    businessDayMinutes: fig.businessDayMinutes ?? ctx.businessDayMinutes(),
    denominatorLabel: fig.denominatorLabel,
  });
}

/** The exclusion reasons a drill-down lists (part `excluded`, the reason as `group`). */
// @spec RPT-VALUE-023, RPT-DRILL-027
export const EXCLUSION_DRILL_REASONS = Object.freeze(['missing_encounter_date', 'no_score', 'invalid_record', 'no_reason_code']);

/**
 * The evaluation rows a figure dated by encounter date leaves out as
 * `missing_encounter_date` while a period bound is set: the evaluations of
 * its population, after programs and filter, with no encounter date key.
 */
// @spec RPT-PERIOD-038
function missingEncounterRows(ctx, key) {
  const entry = METRICS[key];
  if (entry.periodBasis !== 'encounter_date') return [];
  const { excluded } = ctx.inPeriod(ctx.population(entry.population), evaluationDateKey);
  return (excluded.missing_encounter_date ?? []).map((e) => evaluationRow(e, ctx, { counted: entry.population === 'counted_evaluations' }));
}

/**
 * The counted evaluations a quality figure leaves out as `invalid_record` (a
 * counted version failing its shape, plus, for an occurrence figure, each
 * flag entry RECUR cannot place) or `no_score`. The valid and the scored sets
 * are read from the quality family's own figures, so the shape rule lives
 * once; a figure with no period basis reads all time.
 */
// @spec RPT-VALUE-023, RPT-DRILL-027
function countedDefectRows(ctx, key, reason) {
  const entry = METRICS[key];
  if (entry.population !== 'counted_evaluations') return [];
  const scope = entry.periodBasis === null ? ctx.withPeriod({ preset: 'custom', fromDate: null, toDate: null, timezone: ctx.timezone }) : ctx;
  const { included } = scope.inPeriod(scope.population('counted_evaluations'), evaluationDateKey);
  const idsOf = (metricKey) => new Set(EVALUATORS[metricKey].figure(scope, {}).drillRows.population.map((row) => row.id));
  const valid = idsOf('quality.evaluations');
  const toRow = (e) => evaluationRow(e, ctx, { counted: true });
  if (reason === 'no_score') {
    const scored = idsOf('quality.avg_score');
    return included.filter((e) => valid.has(e.id) && !scored.has(e.id)).map(toRow);
  }
  const rows = included.filter((e) => !valid.has(e.id)).map(toRow);
  if (entry.drill.rowType === 'occurrence') {
    const byId = new Map(included.map((e) => [e.id, e]));
    rows.push(...deriveOccurrences(included.filter((e) => valid.has(e.id))).unplaceable.map((u) => toRow(byId.get(u.evaluationId))));
  }
  return rows;
}

/** The rows a figure excludes for one reason: the family's own when it lists them, else the engine's. */
function exclusionRows(ctx, key, fig, reason) {
  if (fig.excludedRows?.[reason]) return fig.excludedRows[reason];
  if (reason === 'missing_encounter_date') return missingEncounterRows(ctx, key);
  if (reason === 'no_score' || reason === 'invalid_record') return countedDefectRows(ctx, key, reason);
  return [];
}

/** The drill-down reasons a figure carries (a non-zero count). */
const drillReasonsOf = (excluded) => EXCLUSION_DRILL_REASONS.filter((reason) => (excluded?.[reason] ?? 0) > 0);

/**
 * Period figures that carry no comparison: a backlog read today, whose earlier-period backlog read today is no trend
 * (RPT-QUAL-015).
 */
const NO_COMPARISON = new Set(['quality.awaiting_validation']);

/** One metric's MetricValue with its comparison and figure extensions, and its next-change candidates. */
// @spec RPT-PERIOD-025, RPT-DRILL-028, RPT-VALUE-023, RPT-QUAL-015
function computeOne(ctx, { key, params = {} }) {
  const evaluator = evaluatorFor(key);
  const entry = METRICS[key];
  const fig = evaluator.figure(ctx, params);
  let previous = null;
  if (entry.periodBasis !== null && !NO_COMPARISON.has(key)) {
    const keys = comparisonPeriod(ctx.period);
    if (keys) {
      const before = ctx.withPeriod({ preset: 'custom', fromDate: keys.fromDate, toDate: keys.toDate, timezone: ctx.timezone });
      previous = valueFrom(before, key, params, evaluator.figure(before, params), null);
    } else {
      previous = { value: null, n: 0, smallSample: false, basis: null };
    }
  }
  const value = valueFrom(ctx, key, params, fig, previous);
  for (const extension of EXTENSIONS) if (fig[extension] !== undefined) value[extension] = fig[extension];
  const reasons = drillReasonsOf(value.excluded);
  if (reasons.length > 0) value.drill.fingerprints.excluded = drillFingerprint(reasons.flatMap((reason) => exclusionRows(ctx, key, fig, reason)));
  const candidates = (fig.nextChangeCandidates ?? []).filter((iso) => typeof iso === 'string' && iso > ctx.asOfIso);
  return { value, candidates };
}

function nextMidnight(asOfIso, timezone) {
  const today = localDateOf(asOfIso, timezone);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 24 * 60 * MINUTE_MS).toISOString().slice(0, 10);
  return parseLocalWallTime(`${tomorrow}T00:00`, timezone);
}

const earliest = (instants) => (instants.length === 0 ? null : instants.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)));

const GROUP_FILTER = Object.freeze({
  care_navigator: 'careNavigatorId',
  qas: 'qasUserId',
  status: 'status',
  classification: 'scoreClassification',
  encounter_type: 'encounterTypeId',
});

/**
 * The date keys a request's period-based metrics read, each on its own basis
 * and population: every key its figure passes through the period selection.
 * An open-ended time series is bounded by them.
 */
function requestDateKeys(ctx, metrics) {
  const dateKeys = [];
  const recorder = createContext({ ...ctx, shared: undefined, onKeys: (key) => dateKeys.push(key) });
  for (const { key, params = {} } of metrics) if (METRICS[key].periodBasis !== null) evaluatorFor(key).figure(recorder, params);
  return dateKeys;
}


/**
 * The `target` grouping: one row per target the metrics' codes are cited for
 * in the period (rubric code, header path or `whole_evaluation`), each figure
 * narrowed to the decisions citing its code for that target. Only a metric
 * whose catalog drill groups by target takes it; the reporting service
 * refuses any other with 422 before the engine runs.
 */
// @spec RPT-REVIEW-020
function targetRows(ctx, metrics, narrowed) {
  const keys = new Set();
  for (const { key, params = {} } of metrics) {
    if (METRICS[key].drill.groups !== 'target') throw new Error(`groupBy target does not apply to ${key}`);
    for (const groupKey of Object.keys(evaluatorFor(key).figure(ctx, params).groups ?? {})) keys.add(groupKey);
  }
  return [...keys].sort().map((groupKey) => ({
    groupKey,
    // A rubric code or header path is its own label; a citation with no target reads as the whole evaluation.
    groupLabel: groupKey === 'whole_evaluation' ? 'Whole evaluation' : groupKey,
    metrics: metrics.map((m) => computeOne(narrowed({ targetGroup: groupKey }), m).value),
  }));
}

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const naturalOrder = (a, b) => a.localeCompare(b, 'en', { numeric: true }) || byText(a, b);
const listOrder = (list) => (a, b) => {
  const rank = (key) => (list.includes(key) ? list.indexOf(key) : list.length);
  return rank(a) - rank(b) || byText(a, b);
};

/** How the rows of each grouping compare, given the current names (Row order). */
const ROW_ORDER = Object.freeze({
  program: () => byText,
  care_navigator: (nameOf) => (a, b) => byText(nameOf(a), nameOf(b)) || byText(a, b),
  qas: (nameOf) => (a, b) => byText(nameOf(a), nameOf(b)) || byText(a, b),
  status: () => listOrder(EVALUATION_STATUSES),
  classification: () => listOrder(CLASSIFICATION_KEYS),
  encounter_type: (nameOf) => (a, b) => byText(nameOf(a), nameOf(b)) || byText(a, b),
  rubric: () => naturalOrder,
  week: () => byText,
  month: () => byText,
});

/**
 * Report rows in the fixed order of their grouping: `program` by code;
 * `care_navigator` and `qas` by current name, then ID; `status` in workflow
 * order; `classification` from Meets Standard to Critical; `encounter_type`
 * by label, then ID; `rubric` by code in natural order; `week` and `month`
 * chronologically. `names` maps a group key to its current name or label.
 * Any other grouping keeps the order given.
 */
// @spec RPT-ROWS-001, RPT-ROWS-002, RPT-ROWS-003, RPT-ROWS-004, RPT-ROWS-005, RPT-ROWS-006, RPT-ROWS-007, RPT-ROWS-008
export function orderReportRows(groupBy, rows, names = {}) {
  const order = ROW_ORDER[groupBy];
  if (!order) return [...rows];
  const compare = order((key) => String(names[key] ?? key));
  return [...rows].sort((a, b) => compare(String(a.groupKey), String(b.groupKey)));
}

/** The group keys of a report's rubric grouping: the codes rated on counted versions in the period. */
function reportRubricCodes(ctx) {
  const { included } = ctx.inPeriod(ctx.population('counted_evaluations'), evaluationDateKey);
  return included.flatMap((e) => Object.keys(countedVersion(e)?.content?.results ?? {}));
}

/**
 * The rows of a grouped result: one entry per group, each computing the
 * request's metrics over that group alone, in the fixed row order. A report
 * (a context with `select`) takes the keys of a value grouping from the
 * report view and narrows each group through the same view.
 */
// @spec RPT-PERIOD-039, RPT-PERIOD-042, MDATA-READ-028, RPT-BUILD-011, RPT-BUILD-012, RPT-ROWS-002, RPT-ROWS-006
function groupedRows(ctx, request, metrics) {
  const { groupBy } = request;
  const evaluations = ctx.population('live_evaluations');
  if (groupBy === 'week' || groupBy === 'month') {
    const open = !ctx.period.fromDate || !ctx.period.toDate;
    const { keys } = bucketsFor(ctx.period, { bucket: groupBy, dateKeys: open ? requestDateKeys(ctx, metrics) : [] });
    return keys.map((groupKey) => {
      const sub = ctx.withPeriod({ ...ctx.period, ...bucketPeriod(groupKey, ctx.period) });
      return { groupKey, groupLabel: groupBy === 'week' ? `Week of ${groupKey}` : groupKey, metrics: metrics.map((m) => computeOne(sub, m).value) };
    });
  }
  const narrowed = (overrides) => createContext({ ...ctx, ...overrides });
  if (groupBy === 'target') return targetRows(ctx, metrics, narrowed);
  const ordered = (rows) => orderReportRows(groupBy, rows, Object.fromEntries(rows.map((row) => [row.groupKey, row.groupLabel])));
  if (groupBy === 'program') {
    const codes = [...new Set(evaluations.map((e) => countedView(e).programCode ?? e.programCode))];
    return ordered(
      codes.map((code) => ({
        groupKey: code,
        groupLabel: (ctx.snapshot.programs ?? []).find((p) => p.code === code || p.programCode === code)?.name ?? code,
        metrics: metrics.map((m) => computeOne(narrowed({ programCodes: [code] }), m).value),
      })),
    );
  }
  if (groupBy === 'rubric') {
    const codes = ctx.select ? reportRubricCodes(ctx) : ctx.population('counted_evaluations').flatMap((e) => Object.keys(countedVersion(e)?.content?.results ?? {}));
    return ordered(
      [...new Set(codes)].map((code) => ({
        groupKey: code,
        groupLabel: code,
        metrics: metrics.map((m) => computeOne(ctx, METRICS[m.key].params.includes('rubricCode') ? { ...m, params: { ...m.params, rubricCode: code } } : m).value),
      })),
    );
  }
  if (ctx.select && REPORT_GROUP_VALUE[groupBy]) {
    const valueOf = REPORT_GROUP_VALUE[groupBy];
    const keys = [...new Set(evaluations.map(valueOf).filter((v) => v != null))];
    return ordered(
      keys.map((groupKey) => ({
        groupKey,
        groupLabel: String(groupKey),
        metrics: metrics.map((m) => computeOne(narrowed({ select: (e) => ctx.select(e) && valueOf(e) === groupKey }), m).value),
      })),
    );
  }
  const field = GROUP_FILTER[groupBy];
  if (!field) throw new Error(`Unknown groupBy ${groupBy}`);
  const valueOf = (e) => {
    const view = countedVersion(e) ? countedView(e) : (ctx.current(e) ?? e);
    return field === 'careNavigatorId' || field === 'encounterTypeId' ? view.content?.[field] : view[field];
  };
  const keys = [...new Set(evaluations.map(valueOf).filter((v) => v != null))];
  const labelOf = (key) => {
    if (field === 'careNavigatorId') return (ctx.snapshot.careNavigators ?? []).find((c) => c.id === key)?.name ?? key;
    if (field === 'qasUserId') return (ctx.snapshot.users ?? []).find((u) => u.id === key)?.name ?? key;
    return key;
  };
  return ordered(
    keys.map((groupKey) => ({
      groupKey,
      groupLabel: labelOf(groupKey),
      metrics: metrics.map((m) => computeOne(narrowed({ filter: { ...(ctx.filter ?? {}), [field]: [groupKey] }, shared: undefined }), m).value),
    })),
  );
}

/** Every figure of a request in one context, with the next-change instant and the grouped rows. */
function figuresIn(ctx, request, snapshot, timezone) {
  const metrics = request.metrics ?? [];
  const candidates = [];
  const values = metrics.map((metric) => {
    const { value, candidates: c } = computeOne(ctx, metric);
    candidates.push(...c);
    return value;
  });
  if (request.preset && request.preset !== 'custom') {
    const midnight = nextMidnight(ctx.asOfIso, timezone);
    if (midnight) candidates.push(midnight);
  }
  const result = {
    asOfIso: ctx.asOfIso,
    storeEpoch: snapshot.storeEpoch,
    storeRev: snapshot.storeRev,
    nextChangeAtIso: earliest(candidates),
    period: ctx.period,
    values,
  };
  if (request.groupBy && request.groupBy !== 'none') result.rows = groupedRows(ctx, request, metrics);
  return result;
}

/**
 * Every figure of one request at one evaluation instant.
 * @returns {{ asOfIso, storeEpoch, storeRev, nextChangeAtIso, period, values, rows? }}
 */
// @spec RPT-INSTANT-001, RPT-INSTANT-002, RPT-INSTANT-003, RPT-INSTANT-005, RPT-INSTANT-006, RPT-INSTANT-007, RPT-INSTANT-008, RPT-POP-002, RPT-WORK-001, RPT-WORK-029, RPT-WORK-030, RPT-CALC-012
export function computeMetrics(request, snapshot, actor, { now, timezone }) {
  return figuresIn(contextFor(request, snapshot, actor, { now, timezone }), request, snapshot, timezone);
}

/**
 * The figures of a report definition's content at one evaluation instant:
 * `request` is `{ metrics, preset, fromDate, toDate, programCodes, groupBy,
 * selection }`, `programCodes` null for the reader's whole visibility or a
 * list (empty: no program contributes), `selection` the definition's
 * `{ statuses, classifications, encounterTypeIds }` (see reportSelection).
 * Same result shape as computeMetrics.
 */
// @spec RPT-BUILD-009, RPT-BUILD-011, RPT-DEF-007, IAM-APPLY-002
export function computeReport(request, snapshot, actor, { now, timezone }) {
  const asOfIso = asOfOf(now);
  const period = resolvePeriod({ preset: request.preset, fromDate: request.fromDate, toDate: request.toDate }, { asOfIso, timezone });
  const programCodes = Array.isArray(request.programCodes) ? [...request.programCodes] : null;
  const ctx = createContext({ snapshot, actor, asOfIso, timezone, period, programCodes, filter: null, page: null, select: reportSelection(request.selection) });
  return figuresIn(ctx, request, snapshot, timezone);
}

const BUCKET_KEY_RE = /^\d{4}-\d{2}(-\d{2})?$/;

/** Every row behind one part of a figure in a context; `group` narrows to a split bucket, a week or a month. */
function rowsIn(ctx, target) {
  const params = target.params ?? {};
  const evaluator = evaluatorFor(target.key);
  if (target.part === 'excluded') {
    const fig = evaluator.figure(ctx, params);
    const reasons = target.group === undefined || target.group === null ? drillReasonsOf(fig.excluded) : EXCLUSION_DRILL_REASONS.filter((reason) => reason === target.group);
    return reasons.flatMap((reason) => exclusionRows(ctx, target.key, fig, reason));
  }
  let group = target.group ?? undefined;
  if (group !== undefined && BUCKET_KEY_RE.test(group)) {
    const split = evaluator.figure(ctx, params).split;
    if (!split || !Object.hasOwn(split, group)) {
      ctx = ctx.withPeriod({ ...ctx.period, ...bucketPeriod(group, ctx.period) });
      group = undefined;
    }
  }
  return evaluator.rows(ctx, params, target.part, group);
}

/**
 * Every row behind one part of a figure (no paging), recomputed at `now`
 * (the figure's `asOfIso`); `group` narrows to one bucket of a split, or to
 * one week or month of a grouped result.
 */
// @spec RPT-CAT-006, RPT-DRILL-026, RPT-WORK-024, RPT-WORK-027, RPT-PERIOD-038, RPT-DRILL-027, RPT-REVIEW-019, RPT-REVIEW-020
export function drillRows(target, snapshot, actor, { now, timezone }) {
  return rowsIn(contextFor(target, snapshot, actor, { now, timezone }, { datesWin: true }), target);
}

/**
 * Every row behind one part of a report cell: `request` is the computeReport
 * request of the report's content, `target` `{ key, params, part, group?,
 * groupKey? }`, `groupKey` the cell's row (absent for a totals cell), so the
 * rows are those the cell counted.
 */
// @spec RPT-DRILL-038, RPT-RESULT-015
export function drillReportRows(request, target, snapshot, actor, { now, timezone }) {
  const asOfIso = asOfOf(now);
  const period = resolvePeriod({ preset: request.preset, fromDate: request.fromDate, toDate: request.toDate }, { asOfIso, timezone });
  const programCodes = Array.isArray(request.programCodes) ? [...request.programCodes] : null;
  const select = reportSelection(request.selection);
  let ctx = createContext({ snapshot, actor, asOfIso, timezone, period, programCodes, filter: null, page: null, select });
  let params = target.params ?? {};
  const { groupKey } = target;
  if (groupKey !== undefined && groupKey !== null) {
    const { groupBy } = request;
    if (groupBy === 'week' || groupBy === 'month') ctx = ctx.withPeriod({ ...period, ...bucketPeriod(groupKey, period) });
    else if (groupBy === 'program') ctx = createContext({ ...ctx, programCodes: programCodes === null || programCodes.includes(groupKey) ? [groupKey] : [] });
    else if (groupBy === 'rubric') params = METRICS[target.key]?.params.includes('rubricCode') ? { ...params, rubricCode: groupKey } : params;
    else if (REPORT_GROUP_VALUE[groupBy]) ctx = createContext({ ...ctx, select: (e) => select(e) && REPORT_GROUP_VALUE[groupBy](e) === groupKey });
    else throw new Error(`groupBy ${groupBy} has no rows to drill`);
  }
  return rowsIn(ctx, { ...target, params });
}
