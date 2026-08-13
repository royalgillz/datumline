// @vitest-environment node
//
// API tests for the Insights pages of area E7 (sub-slice 3e): the live
// workflow map bundle (page "flow"), the weekly brief bundle (page "brief"),
// the leadership summary strip and the ground-truth readiness panel on the
// Program Director and Administrator Overview bundles, all through
// POST /api/reports/queries/insights.
//
// Staged under tests/_pending/api/reports/; the 3e pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Leadership summary strip, Live Workflow Map, Weekly brief, Ground-truth
// readiness panel; Workflow status and transitions; the MetricValue
// contract) and decisions G23 (strict bodies with the drill-target names),
// G26 (the frozen clock), G27 (the organization name in the brief header)
// and G28 (BulletGraph ranges: rates on one range from 0 to 100, Critical open
// from 0 to max(value, 1)) of docs/research/slice3/decisions-3.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (Thursday 2026-10-08, 12:00 in New York). The seeded
// store holds one program (HAVEN) and one account per role.
//
// Contract the tests fix where the reporting design leaves the shape open
// (the bundle envelope is the one tests/api/reports/insights-bundle.test.js
// fixes: `{ data: { page, asOfIso, period, ... }, meta: { storeEpoch,
// storeRev, nextChangeAtIso } }`, `period` being `{ preset, fromDate, toDate,
// timezone }`):
//   - flow page `data`:
//       nodes: six `{ status, visible, statusNow, medianDuration, closures }`
//         in the order draft, submitted, returned, assigned_ops,
//         coaching_delivered, closed. `statusNow` is the flow.status_now
//         MetricValue of an open status (params { status }, live-state
//         `split`), null on the Closed node and on a Draft node the viewer
//         may not see (`visible: false`); `medianDuration` is the
//         sla.median_duration MetricValue of the node's stage (params
//         { stageType }), null on the Closed node; `closures` is a number on
//         the Closed node only;
//       edges: fourteen `{ from, to, figure }`, `figure` the flow.transitions
//         MetricValue with params { from, to };
//       headline: `{ text, slowestStageType, returnsForRework }`,
//         `returnsForRework` the count of the submitted to returned edge (QA
//         Lead returns in the period);
//   - brief page `data`:
//       header: `{ productName, organizationName, period, programs:
//         [{ code, name }], asOfIso, storeEpoch, storeRev }`;
//       summaryStrip: the strip of the Overview (below);
//       chartHeadlines: `[{ chartKey, headline }]` for the viewer's Overview
//         charts whose headline is not null, in the Overview's chart order;
//       breachReasons: at most three `{ label, figure }`, `figure` the
//         sla.breaches_by_category MetricValue (params { breachCategoryId }),
//         highest count first;
//       recurrence: `{ opened, resolved }` MetricValues of recur.opened and
//         recur.resolved;
//       queueAging: the sla.queue_aging MetricValue with its bucket `split`;
//   - Overview `data.summaryStrip` (Program Director and Administrator only):
//       bottomLine: the sentence;
//       bullets: four `{ metricKey, value, display, ranges, tick,
//         tickSuppressedReason, note }` in the order quality.avg_score,
//         quality.meets_rate, sla.finalized_compliance, queue.critical_open,
//         `ranges`, `tick` and `tickSuppressedReason` being the BulletGraph
//         props; rates are on the 0 to 100 scale of their range (decision
//         G28), which is the tile's own scale (the reporting design's Rate
//         scale row), so a rate bullet's value equals the tile's value;
//       needsAttention: `{ items, more, moreHref, errors }`, `items` at most
//         five `{ priority, entityType, id, reason, deadlineIso, href }`
//         (`priority` 1 to 5 in the design's order, `entityType` evaluation
//         or recurrenceCase, `deadlineIso` the open attempt's deadline or the
//         case's routing time), `more` the count not shown, `moreHref` the
//         #/insights/drill link of the first priority cut (null when `more`
//         is 0), `errors` `[{ source, error }]` for failed source figures;
//   - Overview `data.groundTruth` (Program Director and Administrator only):
//       `{ title, metrics }`, `metrics` the four groundtruth.* MetricValues.
//   "Overdue" in Needs attention priority 3 is the open attempt's live state
//   `overdue` or `overdue_follow_up`, as My Work's Overdue group reads it.
//
// Not covered here: the flow.status_now, flow.transitions and groundtruth.*
// formulas (tests/domain/metrics-flow-groundtruth.test.js), the screens
// (tests/unit/insights/WorkflowMapPage.test.jsx,
// tests/unit/insights/WeeklyBriefPage.test.jsx), painted pages
// (tests/e2e/workflow-map-and-brief.spec.js). RPT-BRIEF-005 (several
// programs selected) is a screen test: the seeded store holds one program.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodeDrillTarget, METRICS } from '../../../src/domain/metrics.js';
import { formatPeriod } from '../../../src/domain/format.js';
import { attemptLiveState } from '../../../src/domain/sla.js';
import { countedVersion } from '../../../src/domain/workflow.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { drillBodyFor, minuteOf, REPORT_READER_ROLE_KEYS, SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const OPEN_STATUSES = ['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered'];
const NODE_ORDER = [...OPEN_STATUSES, 'closed'];
const STAGE_OF_NODE = Object.freeze({
  draft: 'qas_submission',
  submitted: 'qa_lead_review',
  returned: 'qas_rework',
  assigned_ops: 'ops_coaching',
  coaching_delivered: 'qa_lead_verification',
});
/** The fourteen lifecycle edges of the HLD (reporting design, Workflow transitions). */
const LIFECYCLE_EDGES = Object.freeze([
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
const BUCKET_KEYS = ['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts', 'not_timed'];
const STRIP_KEYS = ['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'queue.critical_open'];
const SENTENCE_KEYS = ['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'sla.compliance_incl_open', 'queue.critical_open'];
const GROUND_TRUTH_KEYS = ['groundtruth.evaluations', 'groundtruth.evidence_coverage', 'groundtruth.rated_share', 'groundtruth.critical_failure_examples'];
const LEADERSHIP_ROLE_KEYS = ['program_director', 'administrator'];
/** A week before the seeded history (the seed starts in July 2026): no events, no closed attempts. */
const EMPTY_WEEK = Object.freeze({ fromDate: '2026-01-05', toDate: '2026-01-11' });
/** The first month of seeded history, whose comparison month holds no data. */
const FIRST_MONTH = Object.freeze({ fromDate: '2026-07-01', toDate: '2026-07-31' });
/** previous_week at the anchor (Thursday 2026-10-08): Monday to Sunday of the week before. */
const PREVIOUS_WEEK = Object.freeze({ fromDate: '2026-09-28', toDate: '2026-10-04' });

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers

function insightsAs(roleKey, body) {
  return server.queryAs(roleKey, 'insights', body);
}

async function bundleAs(roleKey, body) {
  const res = await insightsAs(roleKey, body);
  if (res.status !== 200) throw new Error(`insights ${body.page} as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

const isFigure = (o) => o && typeof o === 'object' && !Array.isArray(o) && typeof o.key === 'string' && Object.hasOwn(METRICS, o.key) && ('drill' in o || 'error' in o);

/** Every MetricValue and MetricError anywhere inside `node`. */
function metricsIn(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) metricsIn(item, out);
  } else if (node && typeof node === 'object') {
    if (isFigure(node)) out.push(node);
    else for (const value of Object.values(node)) metricsIn(value, out);
  }
  return out;
}

/** The one page tile of `key`; fails when absent. */
function tileOf(data, key) {
  const found = (data.metrics ?? []).filter((figure) => figure.key === key);
  expect(found.length, `tile ${key} on ${data.page}`).toBe(1);
  return found[0];
}

const nodeOf = (data, status) => {
  const node = data.nodes.find((n) => n.status === status);
  expect(node, `node ${status}`).toBeDefined();
  return node;
};
const edgeOf = (data, from, to) => {
  const edge = data.edges.find((e) => e.from === from && e.to === to);
  expect(edge, `edge ${from} to ${to}`).toBeDefined();
  return edge;
};

/** Whether the figure is a MetricValue that holds a number. */
const hasValue = (figure) => figure && !figure.error && figure.value !== null && figure.value !== undefined;

const sumOf = (split) => Object.values(split ?? {}).reduce((total, count) => total + count, 0);

/** The same figure through the metrics query, for the same period. */
async function standaloneFigure(roleKey, figure, period) {
  const body = await server.figuresAs(roleKey, { metrics: [{ key: figure.key, params: figure.params ?? {} }], ...period });
  return body.data.values[0];
}

// --- sentence tokens -------------------------------------------------------

const NUMBER_RE = /\d+(?:\.\d+)?/g;
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The number tokens of a text. */
const numbersIn = (text) => String(text ?? '').match(NUMBER_RE) ?? [];

/** The tokens of a tile's display that a sentence quoting it must carry, in order. */
function quotedTokens(figure) {
  if (!hasValue(figure)) return [];
  const rate = /^(\d+(?:\.\d+)?%)\s*(\(\d+ of \d+\))/.exec(figure.display);
  if (rate) return [rate[1], rate[2]];
  return [numbersIn(figure.display)[0]];
}

/** `abs(delta)` with one decimal, a trailing ".0" dropped. */
function deltaText(figure) {
  const delta = figure?.comparison?.delta;
  if (typeof delta !== 'number' || figure.comparison.suppressed) return [];
  const fixed = Math.abs(delta).toFixed(1);
  return [fixed, fixed.replace(/\.0$/, '')];
}

/** Fails unless every number in `sentence` is shown by the figures, the deltas or the period. */
function expectOnlyShownNumbers(sentence, figures, period) {
  const allowed = new Set([
    ...figures.flatMap((figure) => (hasValue(figure) ? numbersIn(figure.display) : [])),
    ...figures.flatMap(deltaText),
    ...numbersIn(period.fromDate),
    ...numbersIn(period.toDate),
    ...numbersIn(period.preset),
    // The period in words the sentence opens with (RPT-PERIOD-017, RPT-CHART-004).
    ...numbersIn(formatPeriod({ fromDate: period.fromDate ?? null, toDate: period.toDate ?? null })),
  ]);
  for (const token of numbersIn(sentence)) expect(allowed.has(token), `"${token}" in "${sentence}" is not shown by a tile`).toBe(true);
}

/** Fails unless `sentence` holds `tokens` in order, each as a whole number token. */
function expectInOrder(sentence, tokens) {
  let from = 0;
  for (const token of tokens) {
    const re = new RegExp(`(?<![\\d.])${escapeRe(token)}(?![\\d])`, 'g');
    re.lastIndex = from;
    const match = re.exec(sentence);
    expect(match, `"${token}" after position ${from} in "${sentence}"`).not.toBeNull();
    from = match.index + token.length;
  }
}

const occurrences = (text, phrase) => String(text).toLowerCase().split(phrase.toLowerCase()).length - 1;

// --- store readers ---------------------------------------------------------

/** The open attempts of an evaluation. */
const openAttemptsOf = (evaluation) => (evaluation.slaAttempts ?? []).filter((attempt) => !attempt.closedAtIso);

/** The routing time of a case's current episode. */
function routedAtOf(caseRecord) {
  const times = (caseRecord.routings ?? []).filter((r) => r.episode === caseRecord.episode).map((r) => r.routedAtIso);
  return times.sort().at(-1) ?? null;
}

/**
 * Needs attention now for a Program Director at `asOfIso`, from the stored
 * records (a Program Director sees every non-draft evaluation and every case
 * of the one seeded program): every candidate in priority order, deduplicated.
 */
function expectedNeedsAttention(asOfIso) {
  const candidates = [];
  for (const evaluation of server.records('evaluations')) {
    if (evaluation.deleted || !OPEN_STATUSES.includes(evaluation.status) || evaluation.status === 'draft') continue;
    const open = openAttemptsOf(evaluation);
    const critical = evaluation.effectiveSeverity === 'critical';
    if (open.length !== 1) {
      candidates.push({ priority: 1, entityType: 'evaluation', id: evaluation.id, sortIso: open[0]?.deadlineIso ?? null });
      continue;
    }
    const attempt = open[0];
    const state = attemptLiveState(attempt, asOfIso);
    if (attempt.stageType.startsWith('qa_lead') && state === 'overdue_follow_up') candidates.push({ priority: 2, entityType: 'evaluation', id: evaluation.id, sortIso: attempt.deadlineIso });
    if (critical && (state === 'overdue' || state === 'overdue_follow_up')) candidates.push({ priority: 3, entityType: 'evaluation', id: evaluation.id, sortIso: attempt.deadlineIso });
    if (critical) candidates.push({ priority: 5, entityType: 'evaluation', id: evaluation.id, sortIso: attempt.deadlineIso });
  }
  for (const caseRecord of server.records('recurrenceCases')) {
    if (caseRecord.deleted || caseRecord.status !== 'routed') continue;
    candidates.push({ priority: 4, entityType: 'recurrenceCase', id: caseRecord.id, sortIso: routedAtOf(caseRecord) });
  }
  const best = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.entityType}:${candidate.id}`;
    if (!best.has(key) || best.get(key).priority > candidate.priority) best.set(key, candidate);
  }
  const byOrder = (a, b) =>
    a.priority - b.priority ||
    (a.sortIso === b.sortIso ? 0 : a.sortIso === null ? 1 : b.sortIso === null ? -1 : a.sortIso < b.sortIso ? -1 : 1) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [...best.values()].sort(byOrder);
}

/** Free text written into evaluations: comments, notes, instructions, explanations. */
function evaluationFreeText() {
  const texts = new Set();
  const walk = (value, key) => {
    if (Array.isArray(value)) value.forEach((item) => walk(item, key));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
    else if (typeof value === 'string' && /\s/.test(value) && value.length >= 16 && !/Snapshot$|^label|Iso$|Id$/i.test(key ?? '')) texts.add(value);
  };
  for (const evaluation of server.records('evaluations')) walk(evaluation, null);
  return [...texts];
}

// ---------------------------------------------------------------------------

describe('who may read the flow and brief pages', () => {
  // @spec RPT-FLOW-015, RPT-BRIEF-015
  it('serves page flow and page brief to QA Lead, Operational Lead, Program Director and Administrator only', async () => {
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      for (const page of ['flow', 'brief']) {
        const res = await insightsAs(roleKey, { page, preset: 'last_30_days' });
        expect(res.status, `${roleKey} ${page}: ${res.text}`).toBe(200);
        expect(res.body.data.page).toBe(page);
      }
    }
    for (const roleKey of ['qas', 'ops_personnel']) {
      for (const page of ['flow', 'brief']) {
        expectErrorEnvelope(await insightsAs(roleKey, { page, preset: 'last_30_days' }), { status: 403, code: 'FORBIDDEN', details: { action: 'reports.insights' } });
      }
    }
  });
});

describe('the workflow map bundle', () => {
  // @spec RPT-FLOW-008
  it('holds six status nodes in lifecycle order and exactly the fourteen lifecycle edges, each with its transition count', async () => {
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const { data } = await bundleAs(roleKey, { page: 'flow', ...SEEDED_PERIOD });
      expect(data.nodes.map((n) => n.status), roleKey).toEqual(NODE_ORDER);
      expect(data.edges.map((e) => [e.from, e.to]).sort(), roleKey).toEqual(LIFECYCLE_EDGES.map((pair) => [...pair]).sort());
      for (const edge of data.edges) {
        expect(edge.figure.key).toBe('flow.transitions');
        expect(edge.figure.params).toEqual({ from: edge.from, to: edge.to });
        expect(edge.figure.error, `${edge.from} to ${edge.to}`).toBeUndefined();
        expect(Number.isInteger(edge.figure.value), `${edge.from} to ${edge.to}`).toBe(true);
      }
      if (roleKey === 'qa_lead') {
        const sample = edgeOf(data, 'submitted', 'assigned_ops').figure;
        expect(sample.value).toBeGreaterThan(0);
        expect((await standaloneFigure(roleKey, sample, SEEDED_PERIOD)).value).toBe(sample.value);
      }
    }
  });

  // @spec RPT-FLOW-008
  it('keeps every edge, with a zero count, in a period with no transitions', async () => {
    const { data } = await bundleAs('qa_lead', { page: 'flow', ...EMPTY_WEEK });
    expect(data.edges).toHaveLength(LIFECYCLE_EDGES.length);
    for (const edge of data.edges) expect(edge.figure.value, `${edge.from} to ${edge.to}`).toBe(0);
  });

  // @spec RPT-FLOW-009
  it('gives each open-status node its live count split by live state and the median duration of its stage over the page period', async () => {
    for (const roleKey of ['qa_lead', 'administrator']) {
      const { data } = await bundleAs(roleKey, { page: 'flow', ...SEEDED_PERIOD });
      for (const status of OPEN_STATUSES) {
        const node = nodeOf(data, status);
        expect(node.visible, `${roleKey} ${status}`).toBe(true);
        expect(node.statusNow.key).toBe('flow.status_now');
        expect(node.statusNow.params).toEqual({ status });
        expect(node.statusNow.error).toBeUndefined();
        expect(Object.keys(node.statusNow.split ?? {}).every((bucket) => BUCKET_KEYS.includes(bucket)), `${status} buckets`).toBe(true);
        expect(sumOf(node.statusNow.split), `${roleKey} ${status}: buckets sum to the total`).toBe(node.statusNow.value);
        expect(node.statusNow.basis?.fromDate ?? null, 'live status is as of asOfIso').toBeNull();
        expect(node.statusNow.asOfIso).toBe(data.asOfIso);

        expect(node.medianDuration.key).toBe('sla.median_duration');
        expect(node.medianDuration.params).toEqual({ stageType: STAGE_OF_NODE[status] });
        expect(node.medianDuration.basis).toMatchObject({ fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate });
      }
      const assigned = nodeOf(data, 'assigned_ops').statusNow;
      expect((await standaloneFigure(roleKey, assigned, SEEDED_PERIOD)).value).toBe(assigned.value);
    }
  });

  // @spec RPT-FLOW-010
  it('shows on the Closed node the closures in the period, the sum of its incoming edges, and no live count', async () => {
    for (const period of [SEEDED_PERIOD, PREVIOUS_WEEK, EMPTY_WEEK]) {
      const { data } = await bundleAs('qa_lead', { page: 'flow', ...period });
      const closed = nodeOf(data, 'closed');
      const incoming = data.edges.filter((e) => e.to === 'closed').reduce((total, e) => total + e.figure.value, 0);
      expect(closed.closures, JSON.stringify(period)).toBe(incoming);
      expect(closed.statusNow).toBeNull();
    }
    const whole = (await bundleAs('qa_lead', { page: 'flow', ...SEEDED_PERIOD })).data;
    expect(nodeOf(whole, 'closed').closures).toBeGreaterThan(0);
  });

  // @spec RPT-FLOW-011
  it('gives an Operational Lead and a Program Director a Draft node with no count, and a QA Lead and an Administrator the Draft count', async () => {
    for (const roleKey of ['ops_lead', 'program_director']) {
      const { data } = await bundleAs(roleKey, { page: 'flow', ...SEEDED_PERIOD });
      const draft = nodeOf(data, 'draft');
      expect(draft.visible, roleKey).toBe(false);
      expect(draft.statusNow, roleKey).toBeNull();
      expect(metricsIn(data).some((f) => f.key === 'flow.status_now' && f.params?.status === 'draft'), roleKey).toBe(false);
    }
    for (const roleKey of ['qa_lead', 'administrator']) {
      const { data } = await bundleAs(roleKey, { page: 'flow', ...SEEDED_PERIOD });
      expect(nodeOf(data, 'draft').visible, roleKey).toBe(true);
      expect(Number.isInteger(nodeOf(data, 'draft').statusNow.value), roleKey).toBe(true);
    }
  });

  // @spec RPT-FLOW-013
  it('states the slowest stage by median among stages with n of at least 3 and the returns for rework, deterministically', async () => {
    const first = (await bundleAs('qa_lead', { page: 'flow', ...SEEDED_PERIOD })).data;
    const eligible = OPEN_STATUSES.map((status) => nodeOf(first, status).medianDuration).filter((f) => hasValue(f) && f.n >= 3);
    expect(eligible.length).toBeGreaterThan(0);
    const slowest = Math.max(...eligible.map((f) => f.value));
    const slowestStages = eligible.filter((f) => f.value === slowest).map((f) => f.params.stageType);
    expect(slowestStages).toContain(first.headline.slowestStageType);
    // The headline names that stage in words (the stage names of the SLA chart and Time to audit).
    const STAGE_NAMES = {
      qas_submission: 'QAS Submission',
      qas_rework: 'QAS Rework',
      qa_lead_review: 'QA Lead Review',
      ops_coaching: 'Ops Coaching',
      qa_lead_verification: 'QA Lead Verification',
    };
    expect(first.headline.text.toLowerCase()).toContain(STAGE_NAMES[first.headline.slowestStageType].toLowerCase());
    expect(first.headline.text).toMatch(/was the slowest stage/);
    const returns = edgeOf(first, 'submitted', 'returned').figure.value;
    expect(first.headline.returnsForRework).toBe(returns);
    expect(numbersIn(first.headline.text)).toContain(String(returns));
    expect(typeof first.headline.text).toBe('string');

    const again = (await bundleAs('qa_lead', { page: 'flow', ...SEEDED_PERIOD })).data;
    expect(again.headline).toEqual(first.headline);
  });

  // @spec RPT-FLOW-013
  it('says no stage has enough completed attempts when none reaches n of 3', async () => {
    const { data } = await bundleAs('qa_lead', { page: 'flow', ...EMPTY_WEEK });
    expect(data.headline.slowestStageType).toBeNull();
    expect(data.headline.text).toMatch(/enough completed attempts/i);
  });

  // @spec RPT-FLOW-014
  it('makes every node, bucket and edge figure drillable, the drill reproducing the figure', async () => {
    const body = await bundleAs('qa_lead', { page: 'flow', ...SEEDED_PERIOD });
    const { data } = body;
    for (const figure of [...data.nodes.flatMap((n) => [n.statusNow, n.medianDuration]), ...data.edges.map((e) => e.figure)].filter(Boolean)) {
      expect(figure.drill?.fingerprints, `${figure.key} ${JSON.stringify(figure.params)}`).toBeTruthy();
    }
    const edge = edgeOf(data, 'submitted', 'returned').figure;
    const edgeRows = await server.drillAllAs('qa_lead', drillBodyFor(body, edge, 'population', { request: SEEDED_PERIOD }));
    expect(edgeRows.total).toBe(edge.value);
    expect(edgeRows.rows.every((row) => row.from === 'submitted' && row.to === 'returned')).toBe(true);

    const node = nodeOf(data, 'assigned_ops').statusNow;
    const nodeRows = await server.drillAllAs('qa_lead', drillBodyFor(body, node, 'population', { request: SEEDED_PERIOD }));
    expect(nodeRows.total).toBe(node.value);
    const [bucket, count] = Object.entries(node.split).find(([, n]) => n > 0);
    const bucketRows = await server.drillAllAs('qa_lead', drillBodyFor(body, node, 'population', { request: SEEDED_PERIOD, group: bucket }));
    expect(bucketRows.total).toBe(count);
  });
});

describe('the leadership summary strip', () => {
  let director;
  let admin;
  beforeAll(async () => {
    director = (await bundleAs('program_director', { page: 'overview', preset: 'last_30_days' })).data;
    admin = (await bundleAs('administrator', { page: 'overview', preset: 'last_30_days' })).data;
  });

  // @spec RPT-BRIEF-001
  it('is in the Program Director and Administrator Overview bundles, built from the tiles of the same bundle, and in no other Overview', async () => {
    for (const data of [director, admin]) {
      expect(data.summaryStrip.bullets.map((b) => b.metricKey)).toEqual(STRIP_KEYS);
      for (const bullet of data.summaryStrip.bullets) {
        const tile = tileOf(data, bullet.metricKey);
        expect(bullet.display, bullet.metricKey).toBe(tile.display);
      }
    }
    for (const roleKey of ['qa_lead', 'ops_lead']) {
      const { data } = await bundleAs(roleKey, { page: 'overview', preset: 'last_30_days' });
      expect(data.summaryStrip ?? null, roleKey).toBeNull();
      expect(data.groundTruth ?? null, roleKey).toBeNull();
    }
  });

  // @spec RPT-BRIEF-002
  it('builds the bottom line from the average score with its delta, the Meets rate, both SLA rates and Critical open, in that order', () => {
    for (const data of [director, admin]) {
      const sentence = data.summaryStrip.bottomLine;
      expect(typeof sentence).toBe('string');
      const figures = SENTENCE_KEYS.map((key) => tileOf(data, key));
      expectInOrder(sentence, figures.flatMap(quotedTokens));
      const avg = figures[0];
      if (hasValue(avg) && avg.comparison && !avg.comparison.suppressed) {
        expect(deltaText(avg).some((text) => numbersIn(sentence).includes(text)), `delta of ${avg.display} in "${sentence}"`).toBe(true);
      }
      expectOnlyShownNumbers(sentence, figures, data.period);
    }
  });

  // @spec RPT-BRIEF-003
  it('says "no data" for each null figure and states no number the tiles do not show', async () => {
    const { data } = await bundleAs('program_director', { page: 'overview', ...EMPTY_WEEK });
    const figures = SENTENCE_KEYS.map((key) => tileOf(data, key));
    const nulls = figures.filter((figure) => !hasValue(figure)).length;
    expect(nulls).toBeGreaterThanOrEqual(3);
    expect(occurrences(data.summaryStrip.bottomLine, 'no data')).toBe(nulls);
    expectOnlyShownNumbers(data.summaryStrip.bottomLine, figures, data.period);
  });

  // @spec RPT-BRIEF-003
  it('appends "(small sample)" for each small-sample figure', async () => {
    let day = null;
    for (let d = 1; d <= 30 && !day; d += 1) {
      const key = `2026-09-${String(d).padStart(2, '0')}`;
      const avg = await standaloneFigure('program_director', { key: 'quality.avg_score', params: {} }, { fromDate: key, toDate: key });
      if (hasValue(avg) && avg.smallSample) day = key;
    }
    expect(day, 'a September day whose average score is a small sample').not.toBeNull();
    const { data } = await bundleAs('program_director', { page: 'overview', fromDate: day, toDate: day });
    const figures = SENTENCE_KEYS.map((key) => tileOf(data, key));
    const small = figures.filter((figure) => hasValue(figure) && figure.smallSample).length;
    expect(small).toBeGreaterThan(0);
    expect(occurrences(data.summaryStrip.bottomLine, '(small sample)')).toBe(small);
    expectOnlyShownNumbers(data.summaryStrip.bottomLine, figures, data.period);
  });

  // @spec RPT-BRIEF-004, RPT-BRIEF-016
  it('shows three bullet graphs and a count: score on the classification bands with the previous score, Meets rate with the previous rate, finalized SLA with the including-open tick, Critical open as text with no ranges and no tick', () => {
    for (const data of [director, admin]) {
      const [score, meets, finalized, critical] = data.summaryStrip.bullets;

      // Average score: one program in scope, so the bands of the counted versions' configSnapshot.
      const avg = tileOf(data, 'quality.avg_score');
      expect(score.value).toBe(avg.value);
      const bandSets = new Set(
        server
          .records('evaluations')
          .map((evaluation) => countedVersion(evaluation))
          .filter(Boolean)
          .map((version) => JSON.stringify(version.configSnapshot.classificationBands)),
      );
      const expectedRanges = [...bandSets].map((json) => {
        const bands = JSON.parse(json);
        const min = Object.fromEntries(bands.map((b) => [b.key, b.minScore]));
        return [
          [0, min.high],
          [min.high, min.medium],
          [min.medium, min.meets_standard],
          [min.meets_standard, 100],
        ];
      });
      expect(expectedRanges.map((r) => JSON.stringify(r))).toContain(JSON.stringify(score.ranges.map((r) => [r.from, r.to])));
      for (const range of score.ranges) expect(typeof range.label).toBe('string');
      if (avg.comparison && !avg.comparison.suppressed) {
        expect(score.tick.value).toBe(avg.comparison.previousValue);
        expect(score.tick.label).toBe(`Previous period ${avg.comparison.previousValue.toFixed(1)}%`);
      }

      // Meets rate on 0 to 100 with the previous period's rate.
      const meetsTile = tileOf(data, 'quality.meets_rate');
      expect(meets.ranges).toEqual([{ from: 0, to: 100, label: null }]);
      expect(meets.value).toBeCloseTo(meetsTile.value, 6);
      if (meetsTile.comparison && !meetsTile.comparison.suppressed) expect(meets.tick.value).toBeCloseTo(meetsTile.comparison.previousValue, 6);

      // SLA finalized with the including-open rate as the tick.
      const finalizedTile = tileOf(data, 'sla.finalized_compliance');
      const inclOpenTile = tileOf(data, 'sla.compliance_incl_open');
      expect(finalized.ranges).toEqual([{ from: 0, to: 100, label: null }]);
      expect(finalized.value).toBeCloseTo(finalizedTile.value, 6);
      expect(finalized.tick.value).toBeCloseTo(inclOpenTile.value, 6);
      // The tick label carries the including-open rate and its counts as its tile writes them ("79% (64 of 81)").
      expect(inclOpenTile.display).toMatch(/^\S+ \(\d[\d,]* of \d[\d,]*\)$/);
      expect(finalized.tick.label).toBe(`Including open breaches ${inclOpenTile.display}`);

      // Critical open: a count with no tick.
      const criticalTile = tileOf(data, 'queue.critical_open');
      expect(critical.value).toBe(criticalTile.value);
      expect(critical.tick).toBeNull();
      expect(critical.tickSuppressedReason ?? null).toBeNull();
      expect(critical.ranges).toBeNull();
      expect(critical.display).toBe(criticalTile.display);
    }
  });

  // @spec RPT-BRIEF-006
  it('draws no tick and states the reason when a comparison is suppressed', async () => {
    const { data } = await bundleAs('program_director', { page: 'overview', ...FIRST_MONTH });
    let suppressed = 0;
    for (const [i, key] of [[0, 'quality.avg_score'], [1, 'quality.meets_rate']]) {
      const tile = tileOf(data, key);
      const bullet = data.summaryStrip.bullets[i];
      if (tile.comparison?.suppressed) {
        suppressed += 1;
        expect(bullet.tick, key).toBeNull();
        expect(typeof bullet.tickSuppressedReason, key).toBe('string');
        expect(bullet.tickSuppressedReason.length, key).toBeGreaterThan(0);
      }
    }
    expect(suppressed, 'July 2026 compares with a month before the seeded history').toBeGreaterThan(0);
  });

  // @spec RPT-BRIEF-007
  it('carries no compliance target anywhere in the strip', () => {
    for (const data of [director, admin]) {
      const keys = [];
      const walk = (value) => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) (keys.push(k), walk(v));
      };
      walk(data.summaryStrip.bullets);
      expect(keys.filter((k) => /target/i.test(k))).toEqual([]);
      expect(JSON.stringify(data.summaryStrip.bullets)).not.toMatch(/target/i);
    }
  });

  // @spec RPT-BRIEF-008, RPT-BRIEF-009
  it('lists at most five records in the fixed priority order, each once at its highest priority, ordered by deadline then ID, with the rest counted and linked', () => {
    const expected = expectedNeedsAttention(director.asOfIso);
    const { items, more, moreHref, errors } = director.summaryStrip.needsAttention;
    expect(errors).toEqual([]);
    expect(items.length).toBe(Math.min(5, expected.length));
    expect(items.map((i) => [i.priority, i.entityType, i.id])).toEqual(expected.slice(0, 5).map((c) => [c.priority, c.entityType, c.id]));
    expect(new Set(items.map((i) => `${i.entityType}:${i.id}`)).size).toBe(items.length);
    for (const item of items) {
      expect(typeof item.reason, item.id).toBe('string');
      expect(item.reason.length, item.id).toBeGreaterThan(0);
      expect(item.href, item.id).toBe(item.entityType === 'recurrenceCase' ? `#/recurrence/${item.id}` : `#/evaluations/${item.id}`);
    }
    expect(more).toBe(Math.max(0, expected.length - 5));
    if (more > 0) expect(moreHref).toMatch(/^#\/insights\/drill\?key=/);
    else expect(moreHref).toBeNull();
    // The seeded store at the anchor has more than five candidates (escalated
    // QA Lead stages, overdue Critical evaluations and routed cases), so the
    // cut and its link are exercised.
    expect(expected.length).toBeGreaterThan(5);
  });

  // @spec RPT-BRIEF-009
  it('links "and <n> more" to the drill view of the source of the first record cut, whose rows hold that record', async () => {
    const expected = expectedNeedsAttention(director.asOfIso);
    const cut = expected[5];
    expect(cut, 'the seeded store cuts at least one record').toBeDefined();
    const { moreHref } = director.summaryStrip.needsAttention;
    const { target, errors } = decodeDrillTarget(moreHref.replace(/^#\/insights\/drill\?/, ''));
    expect(errors).toEqual({});
    expect(target.part).toBe('population');
    const record = cut.entityType === 'evaluation' ? server.records('evaluations').find((e) => e.id === cut.id) : null;
    // The Needs attention sources rule (reporting design, Leadership summary strip).
    if (cut.priority === 1) {
      expect(target.key).toBe('flow.status_now');
      expect(target.params).toEqual({ status: record.status });
      expect(target.group).toBe(openAttemptsOf(record).length === 0 ? 'no_open_attempt' : 'multiple_open_attempts');
    } else if (cut.priority === 2) {
      expect(target.key).toBe(record.status === 'submitted' ? 'queue.awaiting_review' : 'queue.awaiting_verification');
      expect(target.group).toBe('overdue_follow_up');
    } else if (cut.priority === 3 || cut.priority === 5) {
      expect(target.key).toBe('queue.critical_open');
      expect(target.group ?? null).toBeNull();
    } else {
      expect(target.key).toBe('queue.recurrence_routed');
    }
    const { rows } = await server.drillAllAs('program_director', target);
    expect(rows.map((row) => row.id)).toContain(cut.id);
  });

  // @spec RPT-BRIEF-010
  it('reports no source error when every source loaded', () => {
    for (const data of [director, admin]) expect(data.summaryStrip.needsAttention.errors).toEqual([]);
  });
});

describe('the ground-truth readiness panel', () => {
  // @spec RPT-TRUTH-005
  it('takes its title from the validated-evaluation count and carries the four all-time ground-truth figures, each drillable', async () => {
    for (const roleKey of LEADERSHIP_ROLE_KEYS) {
      const body = await bundleAs(roleKey, { page: 'overview', ...PREVIOUS_WEEK });
      const panel = body.data.groundTruth;
      expect(panel.metrics.map((f) => f.key), roleKey).toEqual(GROUND_TRUTH_KEYS);
      const evaluations = panel.metrics[0];
      expect(evaluations.value).toBeGreaterThan(0);
      expect(numbersIn(panel.title)).toContain(String(evaluations.value));
      expect(panel.title).toMatch(/ground truth/i);
      for (const figure of panel.metrics) {
        expect(figure.error, figure.key).toBeUndefined();
        expect(figure.basis?.fromDate ?? null, `${figure.key} is all time`).toBeNull();
        expect(figure.basis?.toDate ?? null, `${figure.key} is all time`).toBeNull();
        expect(figure.drill?.fingerprints, figure.key).toBeTruthy();
      }
      const rows = await server.drillAllAs(roleKey, drillBodyFor(body, evaluations, 'population', { request: PREVIOUS_WEEK }));
      expect(rows.total).toBe(evaluations.value);
    }
  });
});

describe('the weekly brief bundle', () => {
  // @spec RPT-BRIEF-012
  it('opens with a header naming the product, the organization, the resolved period with its zone, the programs, asOfIso and the store revision', async () => {
    const organizationName = server.records('settings')[0].organization.name;
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const { data, meta } = await bundleAs(roleKey, { page: 'brief', preset: 'previous_week' });
      expect(data.header, roleKey).toMatchObject({
        productName: 'Groundline',
        organizationName,
        period: { preset: 'previous_week', ...PREVIOUS_WEEK, timezone: 'America/New_York' },
        asOfIso: minuteOf(server.nowIso()),
        storeEpoch: meta.storeEpoch,
        storeRev: meta.storeRev,
      });
      expect(data.header.programs).toEqual(server.records('programs').map((p) => ({ code: p.id, name: p.name })));
    }
  });

  // @spec RPT-BRIEF-012, RPT-DRILL-037
  it('carries the strip as on the Overview for the same period, the Overview chart headlines, the top three breach reasons, recurrence opened and resolved, and the queue aging buckets', async () => {
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const filter = { preset: 'previous_week' };
      const brief = (await bundleAs(roleKey, { page: 'brief', ...filter })).data;
      const overview = (await bundleAs(roleKey, { page: 'overview', ...filter })).data;

      expect(typeof brief.summaryStrip.bottomLine, roleKey).toBe('string');
      expect(brief.summaryStrip.bullets.map((b) => b.metricKey), roleKey).toEqual(STRIP_KEYS);
      // The Overview's case items carry the case `label`; the brief's never do, and name a case by its flag code,
      // program and routing time instead (RPT-DRILL-037, RPT-BRIEF-013).
      const withoutLabels = (strip) => ({ ...strip, needsAttention: { ...strip.needsAttention, items: strip.needsAttention.items.map(({ label, ...item }) => item) } });
      const withoutCaseNaming = (strip) => ({
        ...strip,
        needsAttention: { ...strip.needsAttention, items: strip.needsAttention.items.map(({ flagCode, programCode, routedAtIso, ...item }) => item) },
      });
      if (LEADERSHIP_ROLE_KEYS.includes(roleKey)) {
        expect(withoutCaseNaming(brief.summaryStrip), roleKey).toEqual(withoutLabels(overview.summaryStrip));
        for (const item of brief.summaryStrip.needsAttention.items) {
          expect(item, roleKey).not.toHaveProperty('label');
          if (item.entityType === 'recurrenceCase') {
            expect(item, roleKey).toMatchObject({ flagCode: expect.any(String), programCode: expect.any(String), routedAtIso: expect.any(String) });
          }
        }
      }

      const expectedHeadlines = Object.entries(overview.charts ?? {})
        .filter(([, chart]) => typeof chart.headline === 'string')
        .map(([chartKey, chart]) => ({ chartKey, headline: chart.headline }));
      expect(brief.chartHeadlines, roleKey).toEqual(expectedHeadlines);

      expect(brief.breachReasons.length, roleKey).toBeLessThanOrEqual(3);
      const counts = brief.breachReasons.map((r) => r.figure.value);
      expect(counts, roleKey).toEqual([...counts].sort((a, b) => b - a));
      for (const reason of brief.breachReasons) {
        expect(reason.figure.key).toBe('sla.breaches_by_category');
        expect(typeof reason.label).toBe('string');
      }
      if (brief.breachReasons.length === 3) {
        for (const category of server.records('breachCategories')) {
          if (brief.breachReasons.some((r) => r.figure.params.breachCategoryId === category.id)) continue;
          const other = await standaloneFigure(roleKey, { key: 'sla.breaches_by_category', params: { breachCategoryId: category.id } }, filter);
          expect(other.value ?? 0, `${category.id} is not in the top three`).toBeLessThanOrEqual(counts[2]);
        }
      }

      expect(brief.recurrence.opened.key).toBe('recur.opened');
      expect(brief.recurrence.resolved.key).toBe('recur.resolved');
      expect(brief.recurrence.opened.basis).toMatchObject(PREVIOUS_WEEK);
      expect(brief.queueAging.key).toBe('sla.queue_aging');
      expect(sumOf(brief.queueAging.split)).toBe(brief.queueAging.value);
    }
  });

  // @spec RPT-BRIEF-013
  it('contains no Care Navigator row or name, no MRN and no free text from evaluations', async () => {
    const names = server.records('careNavigators').map((cn) => cn.name);
    const mrns = server.records('evaluations').map((e) => e.content?.mrn).filter((mrn) => typeof mrn === 'string' && mrn.length > 0);
    const freeText = evaluationFreeText();
    expect(freeText.length).toBeGreaterThan(0);
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const { data } = await bundleAs(roleKey, { page: 'brief', preset: 'previous_week' });
      const json = JSON.stringify(data);
      const keys = [];
      const walk = (value) => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) (keys.push(k), walk(v));
      };
      walk(data);
      expect(keys.filter((k) => /careNavigator|care_navigator|mrn/i.test(k)), roleKey).toEqual([]);
      expect(metricsIn(data).filter((f) => /care_navigator/.test(f.key)).map((f) => f.key), roleKey).toEqual([]);
      for (const name of names) expect(json.includes(name), `${roleKey}: Care Navigator ${name}`).toBe(false);
      for (const mrn of mrns) expect(json.includes(mrn), `${roleKey}: an MRN`).toBe(false);
      for (const text of freeText) expect(json.includes(text), `${roleKey}: "${text}"`).toBe(false);
    }
  });
});
