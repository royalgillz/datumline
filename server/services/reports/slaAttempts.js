// The SLA compliance query (reporting design: SLA Compliance Reporting; API
// Summary, Query contracts and the shapes table):
// `POST /api/reports/queries/slaAttempts`.
//
// The view covers the stages the viewer's role sees (all five for the
// Administrator, Program Director and QA Lead; `ops_coaching` for the
// Operational Lead), narrowed by `stageTypes`. The headline, outcome tiles
// and charts are computed over the attempts of those stages in the period
// and programs; the rows follow every filter (outcome and live state too),
// sorted by `deadlineIso` then attempt ID and paged with DATA's cursor.
// Each row carries the stored attempt with every field SLA defines, its
// outcome and live state at `asOfIso`, and its effective breach.
// The query writes nothing.
// Test data only: this module holds no record and no PHI.
import { createHash } from 'node:crypto';

import { SLA_OUTCOMES, SLA_STAGE_TYPES } from '../../../src/domain/constants.js';
import { chartFor, chartName, computeMetrics, drillRows } from '../../../src/domain/metrics.js';
import { slaAttemptsQueryRequest } from '../../../src/domain/schemas/reports.js';
import { attemptLiveState, effectiveBreach, slaAttemptOutcome } from '../../../src/domain/sla.js';
import { AppError } from '../../http/errors.js';

import { checkBody, computeMetricValues, forbidden, minuteOf } from './metrics.js';

const DEFAULT_LIMIT = 50;
// DATA's cursor prefix (server/app.js), so a client pages every list alike.
const CURSOR_PREFIX = 'c1.';
const SCOPE_NAMES = Object.freeze(['preset', 'fromDate', 'toDate', 'programCodes']);

/** The stages a role sees in the SLA compliance view (RPT-COMPLY-002, RPT-COMPLY-003). */
// @spec RPT-COMPLY-002, RPT-COMPLY-003
function roleStages(actor) {
  return actor.role === 'ops_lead' ? ['ops_coaching'] : [...SLA_STAGE_TYPES];
}

/**
 * The stage whose median duration heads the view: the one stage in view,
 * else the QA Lead review stage every evaluation passes when it is in view,
 * else the first stage in view.
 */
// @spec RPT-COMPLY-013
function medianStage(stages) {
  if (stages.length === 1) return stages[0];
  return stages.includes('qa_lead_review') ? 'qa_lead_review' : (stages[0] ?? 'qa_lead_review');
}

/** The snapshot with each evaluation keeping only the attempts of the stages in view. */
function withStages(snapshot, stages) {
  if (stages.length === SLA_STAGE_TYPES.length) return snapshot;
  const keep = new Set(stages);
  return {
    ...snapshot,
    evaluations: (snapshot.evaluations ?? []).map((e) => (e.slaAttempts?.length ? { ...e, slaAttempts: e.slaAttempts.filter((a) => keep.has(a.stageType)) } : e)),
  };
}

function requestHash(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('base64url').slice(0, 16);
}

function encodeCursor(offset, storeEpoch, hash) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ o: offset, e: storeEpoch, h: hash }), 'utf8').toString('base64url');
}

/** The offset of a cursor this server issued for the same request and store epoch, else null. */
function decodeCursor(text, storeEpoch, hash) {
  if (typeof text !== 'string' || !text.startsWith(CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(text.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (parsed && Number.isSafeInteger(parsed.o) && parsed.o >= 0 && parsed.e === storeEpoch && parsed.h === hash) return parsed.o;
  } catch {
    // Not a cursor this server issued.
  }
  return null;
}

const byDeadline = (a, b) =>
  a.attempt.deadlineIso < b.attempt.deadlineIso ? -1 : a.attempt.deadlineIso > b.attempt.deadlineIso ? 1 : a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0;

/** Every attempt row of the view, filtered by outcome and live state, in deadline order. */
// @spec RPT-COMPLY-006, RPT-COMPLY-008, RPT-COMPLY-009, RPT-COMPLY-010, RPT-COMPLY-011
function attemptRows(request, filters, full, narrowed, actor, at, asOfIso) {
  const evaluations = new Map((full.evaluations ?? []).map((e) => [e.id, e]));
  const rows = [];
  for (const row of drillRows({ ...request, key: 'sla.attempts', params: {}, part: 'population' }, narrowed, actor, at)) {
    const evaluation = evaluations.get(row.evaluationId);
    const attempt = evaluation?.slaAttempts?.find((a) => a.id === row.id);
    if (!attempt) continue;
    const outcome = slaAttemptOutcome(attempt, asOfIso);
    const liveState = attemptLiveState(attempt, asOfIso);
    if (filters.outcomes && !filters.outcomes.includes(outcome)) continue;
    if (filters.liveStates && !filters.liveStates.includes(liveState)) continue;
    rows.push({ attemptId: attempt.id, evaluationId: evaluation.id, outcome, liveState, breach: effectiveBreach(attempt, evaluation.slaAttempts) ?? null, attempt });
  }
  return rows.sort(byDeadline);
}

function guardedChart(chartKey, request, snapshot, actor, at, { requestId, logger }) {
  try {
    return chartFor(chartKey, request, snapshot, actor, at);
  } catch (error) {
    const message = `The chart ${chartKey} could not be computed.`;
    logger?.error?.(message, { requestId, details: { chartKey, error: String(error?.message ?? error) } });
    return { key: chartKey, name: chartName(chartKey), headline: null, subtitle: '', error: { code: 'METRIC_FAILED', message, details: { requestId } } };
  }
}

/** The scope inputs and the outcome and live-state filters of a body, and the stages in view for the actor. */
function viewOf(body, actor) {
  const stageTypes = roleStages(actor);
  return {
    stageTypes,
    inView: body.stageTypes ? stageTypes.filter((stage) => body.stageTypes.includes(stage)) : stageTypes,
    request: Object.fromEntries(SCOPE_NAMES.filter((name) => body[name] !== undefined).map((name) => [name, body[name]])),
    filters: { outcomes: body.outcomes, liveStates: body.liveStates },
  };
}

/**
 * The full filtered attempt set of the SLA compliance view, under the role's
 * stage narrowing, at the current minute: the rows the query pages and the
 * SLA attempts export writes (reporting design, CSV Export, Routes and the
 * audit-only commit). Each row also carries its `evaluation` record.
 * @param {{ view, actor, timezone, snapshot: () => object }} ctx the reporting handler context
 * @param {{ preset?, fromDate?, toDate?, programCodes?, stageTypes?, outcomes?, liveStates? }} filters the checked body
 * @returns {{ rows: object[], stageTypes: string[], asOfIso: string, snapshot: object }}
 */
// @spec RPT-COMPLY-012, RPT-EXPORT-005, RPT-EXPORT-021
export function slaAttemptRowsFor(ctx, filters) {
  const { actor, view, timezone } = ctx;
  const { inView, request, filters: rowFilters } = viewOf(filters, actor);
  const asOfIso = minuteOf(view.now);
  const full = ctx.snapshot();
  const rows = attemptRows(request, rowFilters, full, withStages(full, inView), actor, { now: view.now, timezone }, asOfIso);
  const evaluations = new Map((full.evaluations ?? []).map((e) => [e.id, e]));
  return { rows: rows.map((row) => ({ ...row, evaluation: evaluations.get(row.evaluationId) })), stageTypes: inView, asOfIso, snapshot: full };
}

/**
 * `POST /api/reports/queries/slaAttempts`.
 * @returns {Promise<{ asOfIso, period, stageTypes, headline, outcomes, charts, rows }>}
 */
// @spec RPT-API-004, RPT-API-011, RPT-COMPLY-001, RPT-COMPLY-002, RPT-COMPLY-003, RPT-COMPLY-004, RPT-COMPLY-005, RPT-COMPLY-006, RPT-COMPLY-007, RPT-COMPLY-008, RPT-COMPLY-009, RPT-COMPLY-010, RPT-COMPLY-011, RPT-PERIOD-018
export async function slaAttemptsQuery({ view, input, actor, meta, snapshot, timezone, cache, storeEpoch, storeRev, requestId = null, logger }) {
  const body = checkBody(slaAttemptsQueryRequest, input, () => ({}));
  if (!actor?.capabilities?.has?.('reports.read')) throw forbidden('slaAttempts', {});

  const { stageTypes, inView, request, filters } = viewOf(body, actor);
  const asOfIso = minuteOf(view.now);
  const key = { ...request, stageTypes: inView, ...filters };
  const hash = requestHash(key);
  let offset = 0;
  if (body.cursor !== undefined) {
    offset = decodeCursor(body.cursor, storeEpoch, hash);
    if (offset === null) throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields: { cursor: 'Use the nextCursor value from the previous page.' } });
  }

  const computed = await cache.getOrCompute({ storeEpoch, storeRev, asOfIso, actorUserId: actor.userId, request: { slaAttempts: key } }, async () => {
    const full = snapshot();
    const narrowed = withStages(full, inView);
    const at = { now: view.now, timezone };
    const specs = [
      { key: 'sla.finalized_compliance', params: {} },
      { key: 'sla.compliance_incl_open', params: {} },
      { key: 'sla.outcome', params: { outcome: 'noncompliant' } },
      { key: 'sla.median_duration', params: { stageType: medianStage(inView) } },
      ...SLA_OUTCOMES.map((outcome) => ({ key: 'sla.outcome', params: { outcome } })),
    ];
    const slots = specs.map((spec) => ({ ...spec, compute: () => computeMetrics({ ...request, metrics: [spec] }, narrowed, actor, at) }));
    const results = await computeMetricValues(slots, { requestId, logger });
    const values = results.map((result) => (result.error ? result : result.values[0]));
    const base = computeMetrics({ ...request, metrics: [] }, narrowed, actor, at);
    const changes = [base.nextChangeAtIso, ...results.map((result) => result.nextChangeAtIso)].filter((iso) => typeof iso === 'string');
    const chartRequest = { ...request, page: 'sla_compliance', stageTypes: inView };
    return {
      data: {
        asOfIso: base.asOfIso,
        period: base.period,
        stageTypes,
        headline: values.slice(0, 4),
        outcomes: values.slice(4),
        charts: {
          sla_by_stage: guardedChart('sla_by_stage', chartRequest, narrowed, actor, at, { requestId, logger }),
          breach_reasons: guardedChart('breach_reasons', chartRequest, narrowed, actor, at, { requestId, logger }),
        },
      },
      rows: attemptRows(request, filters, full, narrowed, actor, at, base.asOfIso),
      nextChangeAtIso: changes.length > 0 ? changes.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : null,
    };
  });

  const limit = body.limit ?? DEFAULT_LIMIT;
  const page = computed.rows.slice(offset, offset + limit);
  const next = offset + page.length;
  meta.nextChangeAtIso = computed.nextChangeAtIso;
  meta.total = computed.rows.length;
  meta.nextCursor = next < computed.rows.length ? encodeCursor(next, storeEpoch, hash) : null;
  return { ...computed.data, rows: page };
}
