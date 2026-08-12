// The Insights page bundle (reporting design: Insights Pages and Work Counts
// with its page table, Leadership summary strip, Live Workflow Map, Weekly
// brief, Ground-truth readiness panel; API Summary, Query contracts and the
// InsightsBundle shapes): `POST /api/reports/queries/insights`.
//
// One request computes one page for one viewer at one `asOfIso`, so the
// tiles, charts, Care Navigator rows, strip and panel of a page never
// disagree. `overview`, `flow` and `brief` need `reports.read`; `me` needs
// `insights.own` (QAS and Operational Personnel). Each tile is computed in
// its own guarded slot and each chart in its own guard, so one failing
// figure becomes a MetricError and the rest of the page renders. The
// Operational Lead's Time to audit is narrowed to `ops_coaching` here, on the
// Overview and in the brief (RPT-EFFORT-006).
// The query writes nothing.
// Test data only: this module holds no record and no PHI.
import { PRODUCT_NAME } from '../../../src/domain/constants.js';
import {
  chartFor,
  chartName,
  computeMetrics,
  flowHeadline,
  groundTruthTitle,
  needsAttention,
  operationsTeam,
  periodBands,
  programsInView,
  summaryBottomLine,
  summaryBullets,
} from '../../../src/domain/metrics.js';
import { insightsQueryRequest } from '../../../src/domain/schemas/reports.js';

import { careNavigatorOverview } from './careNavigators.js';
import { checkBody, computeMetricValues, forbidden, minuteOf } from './metrics.js';

const SCOPE_NAMES = Object.freeze(['preset', 'fromDate', 'toDate', 'programCodes']);

const m = (key, params = {}) => Object.freeze({ key, params: Object.freeze(params) });
const bothRates = (key, params) => [m(key, { ...params, rate: 'finalized' }), m(key, { ...params, rate: 'including_open' })];

/** The tiles of each page and role, in page order (reporting design, Insights page table). */
const QAS_TILES = Object.freeze([
  m('queue.my_drafts'),
  m('queue.my_returned'),
  m('queue.due_soon'),
  m('queue.overdue'),
  m('sla.finalized_compliance'),
  m('sla.compliance_incl_open'),
  m('review.return_rate'),
  m('submission.time_to_submit', { statistic: 'median' }),
  // My time to audit for the two QAS stages; the Operational Personnel page carries ops_coaching (opsPersonnelTiles).
  m('effort.my_active_minutes', { stageType: 'qas_submission' }),
  m('effort.my_active_minutes', { stageType: 'qas_rework' }),
]);
const opsPersonnelTiles = (opsUserId) => [
  m('queue.my_coaching'),
  m('queue.due_soon'),
  m('queue.overdue'),
  m('ops.awaiting_verification', { opsUserId }),
  m('ops.first_pass_acceptance', { opsUserId }),
  m('ops.returns', { opsUserId }),
  ...bothRates('ops.coaching_compliance', { opsUserId }),
  // @spec RPT-PAGE-023, RPT-EFFORT-007
  m('effort.my_active_minutes', { stageType: 'ops_coaching' }),
];
const QA_LEAD_TILES = Object.freeze([
  m('queue.awaiting_review'),
  m('queue.awaiting_verification'),
  m('queue.critical_open'),
  m('queue.recurrence_active'),
  m('quality.avg_score'),
  m('quality.meets_rate'),
  m('review.escalation_rate'),
  m('coaching.first_pass_acceptance'),
  m('quality.awaiting_validation'),
  // Row 6: the KPI tile shown beside the Time to audit chart, always the last entry.
  m('review.return_rate'),
]);
const OPS_LEAD_TILES = Object.freeze([...bothRates('sla.stage_compliance', { stageType: 'ops_coaching' }), m('queue.recurrence_routed')]);
const DIRECTOR_TILES = Object.freeze([
  m('quality.avg_score'),
  m('quality.meets_rate'),
  m('sla.finalized_compliance'),
  m('sla.compliance_incl_open'),
  m('queue.critical_open'),
  m('quality.awaiting_validation'),
  m('queue.recurrence_routed'),
  // Row 5: the KPI tile shown beside the Time to audit chart.
  m('review.return_rate'),
]);
const STRIP_TILES = Object.freeze([m('quality.avg_score'), m('quality.meets_rate'), m('sla.finalized_compliance'), m('sla.compliance_incl_open'), m('queue.critical_open')]);
const GROUND_TRUTH = Object.freeze(['groundtruth.evaluations', 'groundtruth.evidence_coverage', 'groundtruth.rated_share', 'groundtruth.critical_failure_examples'].map((key) => m(key)));
const TEAM_FIGURES = (opsUserId) => [
  m('ops.open_coaching', { opsUserId }),
  m('ops.overdue', { opsUserId }),
  m('ops.awaiting_verification', { opsUserId }),
  m('ops.first_pass_acceptance', { opsUserId }),
  m('ops.returns', { opsUserId }),
  ...bothRates('ops.coaching_compliance', { opsUserId }),
];

/** The Overview charts of each role, in page order. */
const OVERVIEW_CHARTS = Object.freeze({
  qa_lead: Object.freeze(['queue_aging', 'sla_by_stage', 'score_trend', 'recurrence_tiers', 'return_reasons', 'ratings_changed', 'time_to_audit']),
  ops_lead: Object.freeze(['ops_team_load', 'time_to_audit']),
  director: Object.freeze(['score_trend', 'classification_mix', 'rubric_heatmap', 'recurrence_tiers', 'return_reasons', 'ratings_changed', 'time_to_audit']),
});

/** The workflow map nodes in lifecycle order, each open status with the SLA stage its median duration reads. */
const FLOW_NODES = Object.freeze([
  ['draft', 'qas_submission'],
  ['submitted', 'qa_lead_review'],
  ['returned', 'qas_rework'],
  ['assigned_ops', 'ops_coaching'],
  ['coaching_delivered', 'qa_lead_verification'],
  ['closed', null],
]);
/** The fourteen lifecycle edges of the HLD (reporting design, Workflow status and transitions). */
const FLOW_EDGES = Object.freeze([
  ['draft', 'submitted'],
  ['submitted', 'closed'],
  ['submitted', 'returned'],
  ['submitted', 'assigned_ops'],
  ['returned', 'submitted'],
  ['assigned_ops', 'coaching_delivered'],
  ['coaching_delivered', 'assigned_ops'],
  ['coaching_delivered', 'closed'],
  ['closed', 'submitted'],
  ['closed', 'returned'],
  ['assigned_ops', 'submitted'],
  ['assigned_ops', 'returned'],
  ['coaching_delivered', 'submitted'],
  ['coaching_delivered', 'returned'],
]);
/** The roles that see drafts (IAM: the QA Lead through the summary projection, and the Administrator). */
const DRAFT_READERS = Object.freeze(['qa_lead', 'administrator']);

const roleGroup = (actor) => (actor.role === 'qa_lead' || actor.role === 'ops_lead' ? actor.role : 'director');

/** Whether the actor may open the page (RPT-API-001). */
function mayOpen(actor, page) {
  return Boolean(actor?.capabilities?.has?.(page === 'me' ? 'insights.own' : 'reports.read'));
}

/** The tiles of a page for an actor; each Overview with quality figures carries quality.awaiting_validation. */
// @spec RPT-QUAL-014, RPT-VIEW-001
export function tilesFor(page, actor) {
  if (page === 'me') return actor.role === 'ops_personnel' ? opsPersonnelTiles(actor.userId) : QAS_TILES;
  return { qa_lead: QA_LEAD_TILES, ops_lead: OPS_LEAD_TILES, director: DIRECTOR_TILES }[roleGroup(actor)];
}

const sortedEntries = (params) => JSON.stringify(Object.entries(params ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * Whether the actor may open My performance and that page shows the figure
 * `key` with `params`: the drill-down rule for a target with `page` `me`.
 * @spec RPT-DRILL-030, RPT-DRILL-031
 */
export function myPerformanceShows(actor, key, params) {
  if (!mayOpen(actor, 'me')) return false;
  return tilesFor('me', actor).some((tile) => tile.key === key && sortedEntries(tile.params) === sortedEntries(params));
}

const earliest = (instants) => instants.filter((iso) => typeof iso === 'string').reduce((a, b) => (a === null || Date.parse(b) < Date.parse(a) ? b : a), null);

/**
 * The computation of one page: guarded figure slots, guarded charts and the
 * next-change instants they report.
 */
function pageComputation({ request, snapshot, actor, at, requestId, logger }) {
  const changes = [];
  const figures = async (specs) => {
    const metrics = specs.map(({ key, params }) => ({ key, params: { ...params } }));
    // One computation shares its populations; only when it throws does each figure run in its own guarded slot.
    try {
      const all = computeMetrics({ ...request, metrics }, snapshot, actor, at);
      changes.push(all.nextChangeAtIso);
      return all.values;
    } catch {
      // Fall through to the per-figure guard, which names the failing figure.
    }
    const slots = metrics.map((metric) => ({ ...metric, compute: () => computeMetrics({ ...request, metrics: [metric] }, snapshot, actor, at) }));
    const results = await computeMetricValues(slots, { requestId, logger });
    return results.map((result) => {
      if (result.error) return result;
      changes.push(result.nextChangeAtIso);
      return result.values[0];
    });
  };
  const chart = (chartKey, chartRequest = request) => {
    try {
      return chartFor(chartKey, chartRequest, snapshot, actor, at);
    } catch (error) {
      const message = `The chart ${chartKey} could not be computed.`;
      logger?.error?.(message, { requestId, details: { chartKey, error: String(error?.message ?? error) } });
      return { key: chartKey, name: chartName(chartKey), headline: null, subtitle: '', error: { code: 'METRIC_FAILED', message, details: { requestId } } };
    }
  };
  return { figures, chart, changes };
}

/**
 * The Overview charts of the actor's role group, each over `chartRequest`;
 * the Operational Lead's Time to audit is narrowed to `ops_coaching` (G143).
 */
// @spec RPT-PAGE-025
function overviewCharts(compute, group, chartRequest) {
  const requestFor = (key) => (group === 'ops_lead' && key === 'time_to_audit' ? { ...chartRequest, stageTypes: ['ops_coaching'] } : chartRequest);
  return Object.fromEntries(OVERVIEW_CHARTS[group].map((key) => [key, compute.chart(key, requestFor(key))]));
}

/** The leadership summary strip from the five strip figures (reporting design, Leadership summary strip). */
// @spec RPT-BRIEF-001, RPT-BRIEF-002, RPT-BRIEF-003, RPT-BRIEF-004, RPT-BRIEF-005, RPT-BRIEF-006, RPT-BRIEF-007, RPT-BRIEF-008, RPT-BRIEF-009, RPT-BRIEF-010
function summaryStrip(stripFigures, { request, snapshot, actor, at, period, requestId }) {
  const [avgScore, meetsRate, finalized, inclOpen, criticalOpen] = stripFigures;
  const tiles = { avgScore, meetsRate, finalized, inclOpen, criticalOpen };
  const severalPrograms = programsInView(request, snapshot, actor).length > 1;
  return {
    bottomLine: summaryBottomLine(tiles, period),
    bullets: summaryBullets(tiles, { bands: severalPrograms ? null : periodBands(request, snapshot, actor, at), severalPrograms }),
    needsAttention: withRecordLinks(needsAttention(request, snapshot, actor, { ...at, requestId })),
  };
}

/**
 * Each Needs attention item with its record link, as the UI route table
 * writes it (`#/evaluations/:id`, `#/recurrence/:id`); the server imports no
 * client code, so the two record routes are written here.
 */
function withRecordLinks(attention) {
  const hrefOf = (item) => (item.entityType === 'recurrenceCase' ? `#/recurrence/${encodeURIComponent(item.id)}` : `#/evaluations/${encodeURIComponent(item.id)}`);
  return { ...attention, items: attention.items.map((item) => ({ ...item, href: hrefOf(item) })) };
}

/** The strip's five figures, taken from the page's tiles where it shows them. */
function stripFiguresFrom(tiles) {
  return STRIP_TILES.map((spec) => tiles.find((tile) => tile.key === spec.key && JSON.stringify(tile.params ?? {}) === JSON.stringify(spec.params)));
}

// @spec RPT-PAGE-004, RPT-PAGE-005, RPT-PAGE-006, RPT-PAGE-007, RPT-PAGE-008, RPT-PAGE-009, RPT-PAGE-010, RPT-PAGE-011, RPT-PAGE-012, RPT-PAGE-013, RPT-PAGE-014
// @spec RPT-PAGE-015, RPT-PAGE-016, RPT-PAGE-017, RPT-PAGE-018, RPT-PAGE-019, RPT-PAGE-020, RPT-PAGE-021, RPT-PAGE-026, RPT-TRUTH-005
// @spec RPT-EFFORT-001, RPT-EFFORT-007, RPT-EFFORT-009, RPT-PAGE-022, RPT-PAGE-023, RPT-PAGE-024, RPT-PAGE-025, RPT-EFFORT-011
async function overviewOrMe(page, context) {
  const { request, snapshot, actor, at, compute } = context;
  const metrics = await compute.figures(tilesFor(page, actor));
  if (page === 'me') return { metrics, charts: {} };
  const group = roleGroup(actor);
  const data = { metrics, charts: overviewCharts(compute, group, request) };
  if (group !== 'ops_lead') {
    const overview = careNavigatorOverview(snapshot, actor, request, at);
    data.careNavigatorOverview = { trendWindow: overview.trendWindow, rows: overview.rows };
  }
  if (group === 'ops_lead') {
    const names = new Map((snapshot.users ?? []).map((user) => [user.id, user.name ?? user.id]));
    const rows = [];
    for (const userId of operationsTeam({ snapshot, actor })) rows.push({ userId, name: names.get(userId) ?? userId, metrics: await compute.figures(TEAM_FIGURES(userId)) });
    data.teamBoard = { rows };
  }
  if (group === 'director') {
    data.summaryStrip = summaryStrip(stripFiguresFrom(metrics), context);
    const truth = await compute.figures(GROUND_TRUTH);
    data.groundTruth = { title: groundTruthTitle(truth[0]), metrics: truth };
  }
  return data;
}

/** The live workflow map: six nodes, fourteen edges and the headline. */
// @spec RPT-FLOW-008, RPT-FLOW-009, RPT-FLOW-010, RPT-FLOW-011, RPT-FLOW-013, RPT-FLOW-014
async function workflowMap({ actor, compute }) {
  const visibleDraft = DRAFT_READERS.includes(actor.role);
  const nodeSpecs = FLOW_NODES.filter(([, stageType]) => stageType).flatMap(([status, stageType]) => [
    status === 'draft' && !visibleDraft ? null : m('flow.status_now', { status }),
    m('sla.median_duration', { stageType }),
  ]);
  const edgeSpecs = FLOW_EDGES.map(([from, to]) => m('flow.transitions', { from, to }));
  const computed = await compute.figures([...nodeSpecs.filter(Boolean), ...edgeSpecs]);
  const nodeFigures = computed.slice(0, computed.length - edgeSpecs.length);
  const edges = FLOW_EDGES.map(([from, to], i) => ({ from, to, figure: computed[nodeFigures.length + i] }));
  const take = (key, name, value) => nodeFigures.find((f) => f.key === key && f.params?.[name] === value) ?? null;
  const nodes = FLOW_NODES.map(([status, stageType]) => {
    if (!stageType) {
      const closures = edges.filter((edge) => edge.to === 'closed').reduce((sum, edge) => sum + (edge.figure.value ?? 0), 0);
      return { status, visible: true, statusNow: null, medianDuration: null, closures };
    }
    const visible = status !== 'draft' || visibleDraft;
    return { status, visible, statusNow: visible ? take('flow.status_now', 'status', status) : null, medianDuration: take('sla.median_duration', 'stageType', stageType), closures: null };
  });
  return { metrics: [], charts: {}, nodes, edges, headline: flowHeadline(nodes, edges) };
}

/**
 * The brief's case items with the flag code, program code and routing time
 * the brief names a case by ("{flag code} case, {program name}, routed
 * {date}"); no Care Navigator, and the case ID stays only for the link and
 * the copied text.
 */
// @spec RPT-BRIEF-013
function withBriefCases(strip, snapshot) {
  const cases = new Map((snapshot.recurrenceCases ?? []).map((c) => [c.id, c]));
  const items = strip.needsAttention.items.map((item) => {
    if (item.entityType !== 'recurrenceCase') return item;
    const found = cases.get(item.id);
    return { ...item, flagCode: found?.flagCode ?? null, programCode: found?.programCode ?? null, routedAtIso: item.deadlineIso ?? null };
  });
  return { ...strip, needsAttention: { ...strip.needsAttention, items } };
}

/** The weekly brief: header, strip, chart headlines, top breach reasons, recurrence and queue aging. */
// @spec RPT-BRIEF-012, RPT-BRIEF-013, RPT-BRIEF-003
async function weeklyBrief(context) {
  const { request, snapshot, actor, compute, period, asOfIso } = context;
  const overview = { ...request, page: 'overview' };
  const inView = new Set(programsInView(request, snapshot, actor));
  const header = {
    productName: PRODUCT_NAME,
    organizationName: snapshot.settings?.organization?.name ?? null,
    period,
    programs: (snapshot.programs ?? []).filter((p) => actor.isAdministrator && !request.programCodes ? true : inView.has(p.code ?? p.id)).map((p) => ({ code: p.code ?? p.id, name: p.name })),
    asOfIso,
    storeEpoch: snapshot.storeEpoch ?? null,
    storeRev: snapshot.storeRev ?? null,
  };
  const charts = overviewCharts(compute, roleGroup(actor), overview);
  const chartHeadlines = Object.entries(charts)
    .filter(([, chart]) => typeof chart.headline === 'string')
    .map(([chartKey, chart]) => ({ chartKey, headline: chart.headline }));
  const reasons = compute.chart('breach_reasons', overview);
  const [opened, resolved, queueAging] = await compute.figures([m('recur.opened'), m('recur.resolved'), m('sla.queue_aging')]);
  return {
    metrics: [],
    charts: {},
    header,
    summaryStrip: withBriefCases(summaryStrip(await compute.figures(STRIP_TILES), context), snapshot),
    chartHeadlines,
    breachReasons: (reasons.rows ?? []).slice(0, 3).map((row) => ({ label: row.label, figure: row.figure })),
    recurrence: { opened, resolved },
    queueAging,
  };
}

/**
 * `POST /api/reports/queries/insights`: one page bundle `{ page, asOfIso,
 * period, metrics, charts, ... }` for the viewer.
 * @param {{ view, input, actor, meta, snapshot: () => object, timezone: string, cache, storeEpoch, storeRev, requestId?, logger? }} context
 */
// @spec RPT-API-001, RPT-API-011, RPT-API-012, RPT-PAGE-002, RPT-PAGE-003, RPT-PERIOD-018, RPT-SEED-005, RPT-FLOW-015, RPT-BRIEF-015, RPT-CALC-001, IAM-MRN-004
export async function insightsQuery({ view, input, actor, meta, snapshot, timezone, cache, storeEpoch, storeRev, requestId = null, logger }) {
  const body = checkBody(insightsQueryRequest, input, () => ({}));
  if (!mayOpen(actor, body.page)) throw forbidden('insights', { page: `Your role cannot open the ${body.page} page.` });

  const asOfIso = minuteOf(view.now);
  const request = { page: body.page, ...Object.fromEntries(SCOPE_NAMES.filter((name) => body[name] !== undefined).map((name) => [name, body[name]])) };
  const result = await cache.getOrCompute({ storeEpoch, storeRev, asOfIso, actorUserId: actor.userId, request: { insights: request } }, async () => {
    const shared = snapshot();
    const at = { now: view.now, timezone };
    const base = computeMetrics({ ...request, metrics: [m('sla.queue_aging')] }, shared, actor, at);
    const context = { request, snapshot: shared, actor, at, requestId, logger, period: base.period, asOfIso: base.asOfIso };
    context.compute = pageComputation(context);
    let content;
    if (body.page === 'flow') content = await workflowMap(context);
    else if (body.page === 'brief') content = await weeklyBrief(context);
    else content = await overviewOrMe(body.page, context);
    return {
      data: { page: body.page, asOfIso: base.asOfIso, period: base.period, ...content },
      nextChangeAtIso: earliest([base.nextChangeAtIso, ...context.compute.changes]),
    };
  });
  meta.nextChangeAtIso = result.nextChangeAtIso;
  return result.data;
}
