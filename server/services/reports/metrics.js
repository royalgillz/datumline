// The reporting metrics query and the checks every reporting query shares
// (reporting design: API Summary, Query contracts, Computation and Delivery;
// The MetricValue contract, Failures).
//
// - `computeMetricValues(slots, { requestId, logger })`: the per-metric
//   failure guard. A slot that throws becomes a MetricError `METRIC_FAILED`
//   carrying the request ID and is logged; every other slot is unchanged.
// - `catalogFields(input)`: the checks that need the catalog (an unknown
//   metric key, the params of a metric, an unknown filter key, the `target`
//   grouping of a metric that does not group by target, a person grouping
//   or filter of an active-time or rating-agreement figure), as dotted
//   failing paths beside the schema's own.
// - `metricsQuery(context)`: `POST /api/reports/queries/metrics`.
// Test data only: this module holds no record and no PHI.
import { CLASSIFICATION_KEYS, EVALUATION_STATUSES, SLA_OUTCOMES, SLA_STAGE_TYPES } from '../../../src/domain/constants.js';
import { decodeEvaluationFilter } from '../../../src/domain/evaluationFilter.js';
import { computeMetrics, METRICS, resolvePeriod } from '../../../src/domain/metrics.js';
import { TIER_KEYS } from '../../../src/domain/recurrence.js';
import { metricsQueryRequest } from '../../../src/domain/schemas/reports.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { AppError } from '../../http/errors.js';

const MINUTE_MS = 60 * 1000;

/** The open statuses `flow.status_now` takes (reporting design, Workflow status and transitions). */
const OPEN_STATUSES = Object.freeze(EVALUATION_STATUSES.filter((status) => status !== 'closed'));

/** The values each catalog parameter takes; a parameter missing here takes any non-empty text (an ID or a code). */
const PARAM_VALUES = Object.freeze({
  classification: CLASSIFICATION_KEYS,
  tierKey: TIER_KEYS,
  stageType: SLA_STAGE_TYPES,
  rate: Object.freeze(['finalized', 'including_open']),
  outcome: SLA_OUTCOMES,
  status: OPEN_STATUSES,
  from: EVALUATION_STATUSES,
  to: EVALUATION_STATUSES,
  statistic: Object.freeze(['median', 'mean']),
});

/** `iso` truncated down to the whole minute: the evaluation instant. */
export function minuteOf(iso) {
  const ms = Date.parse(iso);
  return new Date(ms - (ms % MINUTE_MS)).toISOString();
}

/**
 * Calls each slot's `compute()` in order. A slot that throws becomes
 * `{ key, params, error: { code: 'METRIC_FAILED', message, details: { requestId } } }`
 * and is logged with the request ID; every other result is returned unchanged.
 * @param {Array<{ key: string, params: object, compute: () => unknown }>} slots
 * @param {{ requestId?: string | null, logger?: object }} options
 */
// @spec RPT-VALUE-024, RPT-VALUE-025, RPT-VALUE-026
export async function computeMetricValues(slots, { requestId = null, logger } = {}) {
  const results = [];
  for (const slot of slots) {
    try {
      results.push(await slot.compute());
    } catch (error) {
      const message = `The metric ${slot.key} could not be computed.`;
      logger?.error?.(message, { requestId, details: { key: slot.key, params: slot.params, error: String(error?.message ?? error) } });
      results.push({ key: slot.key, params: slot.params, error: { code: 'METRIC_FAILED', message, details: { requestId } } });
    }
  }
  return results;
}

/** The failing paths of one metric's params, under `prefix` (for example `metrics.2.params`). */
export function paramFields(key, params, prefix) {
  const fields = {};
  const allowed = METRICS[key].params;
  const given = params ?? {};
  for (const name of Object.keys(given)) {
    if (!allowed.includes(name)) fields[`${prefix}.${name}`] = `${key} takes ${allowed.length > 0 ? `only ${allowed.join(', ')}` : 'no parameters'}.`;
  }
  for (const name of allowed) {
    const value = given[name];
    if (value === undefined || value === '') fields[`${prefix}.${name}`] = `${key} needs ${name}.`;
    else if (PARAM_VALUES[name] && !PARAM_VALUES[name].includes(value)) fields[`${prefix}.${name}`] = `Use one of: ${PARAM_VALUES[name].join(', ')}.`;
  }
  return fields;
}

/** The failing paths of a filter: each parameter the EvaluationFilter refuses, at `filter.<name>`. */
export function filterFields(filter) {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return {};
  const { errors } = decodeEvaluationFilter(filter);
  return Object.fromEntries(Object.entries(errors).map(([name, message]) => [`filter.${name}`, message]));
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The catalog checks of a metrics body, read defensively: the schema reports shape errors itself. */
// @spec RPT-API-013
export function catalogFields(input) {
  const fields = {};
  const metrics = Array.isArray(input?.metrics) ? input.metrics : [];
  metrics.forEach((metric, i) => {
    if (!isPlainObject(metric) || typeof metric.key !== 'string' || metric.key === '') return;
    if (!Object.hasOwn(METRICS, metric.key)) {
      fields[`metrics.${i}.key`] = 'Use a metric key of the catalog.';
      return;
    }
    if (metric.params === undefined || isPlainObject(metric.params)) Object.assign(fields, paramFields(metric.key, metric.params, `metrics.${i}.params`));
  });
  const keys = metrics.map((metric) => metric?.key);
  return { ...fields, ...filterFields(input?.filter), ...targetFields(keys, input?.groupBy), ...personFields(keys, input ?? {}) };
}

/**
 * The `groupBy` failure of a `target` grouping naming any metric whose
 * catalog drill does not group by target (every metric but
 * `review.return_reasons`).
 */
// @spec RPT-REVIEW-023
export function targetFields(keys, groupBy) {
  if (groupBy !== 'target') return {};
  const other = keys.find((key) => METRICS[key]?.drill?.groups !== 'target');
  return other === undefined ? {} : { groupBy: 'Only review.return_reasons groups by target.' };
}

/** Validates a reporting body against its schema and the catalog, throwing one 422 listing every failing path. */
export function checkBody(schema, input, catalogCheck) {
  const checked = validate(schema, input);
  const fields = { ...catalogCheck(input), ...checked.fields };
  if (Object.keys(fields).length > 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });
  }
  return checked.value;
}

/**
 * Whether the actor may request a metric with `params`: the entry's
 * `allow(actor, params)` first, where it defines one, then a role the entry
 * lists, or `reports.read`.
 */
// @spec RPT-CAT-007, RPT-EFFORT-006, RPT-EFFORT-007
export function mayRequest(actor, key, params = {}) {
  const entry = METRICS[key];
  if (entry.allow && !entry.allow(actor, params ?? {})) return false;
  return entry.roles.includes(actor?.role) || Boolean(actor?.capabilities?.has?.('reports.read'));
}

/** The groupings and filters that name a person: no active-time figure is ever grouped or filtered by them. */
const PERSON_GROUPS = Object.freeze(['qas']);
const PERSON_FILTERS = Object.freeze(['qasUserId', 'assignedQasUserId', 'opsAssigneeUserId']);

/** The rating-agreement figures, and the groupings and filters naming the QAS they are never read by. */
const AGREEMENT_KEYS = Object.freeze(['review.ratings_changed', 'review.rating_within_one', 'review.rating_kappa']);
const QAS_FILTERS = Object.freeze(['qasUserId', 'assignedQasUserId']);

/**
 * The failing paths of a request that groups or filters an active-time
 * figure (`effort.*`) by person, or a rating-agreement figure by QAS, given
 * its metric keys.
 */
// @spec RPT-EFFORT-009, RPT-AGREE-010
export function personFields(keys, { groupBy, filter } = {}) {
  const fields = {};
  const refuse = (groups, filters, message) => {
    if (groups.includes(groupBy)) fields.groupBy ??= message;
    for (const name of filters) if (isPlainObject(filter) && filter[name] !== undefined) fields[`filter.${name}`] ??= message;
  };
  if (keys.some((key) => typeof key === 'string' && key.startsWith('effort.'))) refuse(PERSON_GROUPS, PERSON_FILTERS, 'Active time is never grouped or filtered by person.');
  if (keys.some((key) => AGREEMENT_KEYS.includes(key))) refuse(PERSON_GROUPS, QAS_FILTERS, 'Rating agreement is never grouped or filtered by QAS.');
  return fields;
}

/** The 403 of a reporting query, naming the action `reports.<query>` and the offending paths. */
export function forbidden(query, fields) {
  return new AppError({
    code: 'FORBIDDEN',
    status: 403,
    message: 'Your role does not allow one or more of the requested figures.',
    fields,
    details: { action: `reports.${query}` },
  });
}

/** The period, program and filter inputs of a request, without its metrics. */
const scopeOf = ({ preset, fromDate, toDate, programCodes, filter }) =>
  Object.fromEntries(Object.entries({ preset, fromDate, toDate, programCodes, filter }).filter(([, value]) => value !== undefined));

/** The grouped rows of every slot merged by group key: each group's `metrics[i]` is slot i's figure, or its MetricError. */
function mergedRows(results) {
  const groups = new Map();
  results.forEach((result) => {
    for (const row of result.error ? [] : (result.rows ?? [])) {
      if (!groups.has(row.groupKey)) groups.set(row.groupKey, { groupKey: row.groupKey, groupLabel: row.groupLabel });
    }
  });
  return [...groups.values()].map((group) => ({
    ...group,
    metrics: results.map((result) => {
      if (result.error) return result;
      return result.rows.find((row) => row.groupKey === group.groupKey)?.metrics[0] ?? null;
    }),
  }));
}

/**
 * `POST /api/reports/queries/metrics`: every requested figure at one
 * evaluation instant, each computed in its own guarded slot.
 * @param {{ view, input, actor, meta, snapshot: () => object, timezone: string, cache, requestId?, logger? }} context
 * @returns {Promise<{ asOfIso, period, values, rows? }>}
 */
// @spec RPT-API-002, RPT-API-011, RPT-API-012, RPT-API-013, RPT-CALC-001, RPT-CALC-003, RPT-CALC-004, RPT-AUDIT-005, RPT-WORK-030
// @spec RPT-INSTANT-001, RPT-INSTANT-002, RPT-INSTANT-003, RPT-INSTANT-006, RPT-INSTANT-007, RPT-INSTANT-008, RPT-VALUE-026
// @spec RPT-CAT-007, RPT-EFFORT-006, RPT-EFFORT-007, RPT-EFFORT-009, RPT-EFFORT-010, RPT-REVIEW-020, RPT-REVIEW-023, RPT-AGREE-010
export async function metricsQuery({ view, input, actor, meta, snapshot, timezone, cache, storeEpoch, storeRev, requestId = null, logger }) {
  const body = checkBody(metricsQueryRequest, input, catalogFields);
  const metrics = body.metrics.map(({ key, params }) => ({ key, params: params ?? {} }));
  const denied = Object.fromEntries(
    metrics.flatMap((metric, i) => (mayRequest(actor, metric.key, metric.params) ? [] : [[`metrics.${i}.key`, `Your role cannot request ${metric.key} with these parameters.`]])),
  );
  if (Object.keys(denied).length > 0) throw forbidden('metrics', denied);

  const asOfIso = minuteOf(view.now);
  const request = { ...scopeOf(body), metrics, ...(body.groupBy ? { groupBy: body.groupBy } : {}) };
  const result = await cache.getOrCompute({ storeEpoch, storeRev, asOfIso, actorUserId: actor.userId, request }, async () => {
    const shared = snapshot();
    const slots = metrics.map((metric) => ({
      key: metric.key,
      params: metric.params,
      compute: () => computeMetrics({ ...request, metrics: [metric] }, shared, actor, { now: view.now, timezone }),
    }));
    const results = await computeMetricValues(slots, { requestId, logger });
    const changes = results.map((r) => r.nextChangeAtIso).filter((iso) => typeof iso === 'string');
    const data = {
      asOfIso,
      period: resolvePeriod({ preset: body.preset, fromDate: body.fromDate, toDate: body.toDate }, { asOfIso, timezone }),
      values: results.map((r) => (r.error ? r : r.values[0])),
    };
    if (body.groupBy && body.groupBy !== 'none') data.rows = mergedRows(results);
    return { data, nextChangeAtIso: changes.length > 0 ? changes.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : null };
  });
  meta.nextChangeAtIso = result.nextChangeAtIso;
  return result.data;
}
