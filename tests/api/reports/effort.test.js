// @vitest-environment node
//
// API tests for Time to audit (sub-slice 4a, area A4): who may request
// `effort.active_minutes` and `effort.my_active_minutes` through the metrics
// and drill-down queries (the catalog allow rule of decision G73), the
// Program Director and Administrator Overview chart `time_to_audit` beside a
// `review.return_rate` figure, the QAS My performance figures, the measured
// attempt drill rows with the worker's name only under the active-time rule,
// the seeded label, and the guards: no person grouping or filter, and no raw
// `activeTime[]` element in any reporting response.
//
// Staged under tests/_pending/api/reports/; the 4a pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Active time (Time to audit); Insights Pages and Work Counts and its page
// table; Drill rows; Charts) and decisions G73 to G77 of
// docs/research/slice4/decisions-4.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor. The seed replays saves, submits, decisions and
// coaching through the real actions with `activeSeconds`, so every stored
// `activeTime[]` element carries `source: "seed"`. The seeded store holds
// one program (HAVEN) and one account per role.
//
// Contract the tests fix where the designs leave the shape open:
//   - the metrics, drill-down and insights request and response shapes of
//     rpt-test-server.js and tests/api/reports/insights-bundle.test.js;
//   - a refused effort request is `403 FORBIDDEN` with a failing path under
//     `metrics.<i>` (metrics query) or `key` (drill-down query);
//   - a request grouping or filtering an effort figure by person (`groupBy:
//     'qas'`, a `qasUserId` or `assignedQasUserId` filter) is refused with
//     `403` or `422` and computes nothing;
//   - the Overview bundle holds the chart under `data.charts.time_to_audit`
//     (chart object as tests/domain/metrics-effort.test.js fixes it); the
//     QAS `me` bundle holds the two own figures anywhere inside `data`
//     (found by walking it);
//   - measured attempt rows (G76) carry `workers: [{ userId, name }]` only
//     for the workers the viewer may see by name (RPT-EFFORT-008); for every
//     other viewer `workers` is absent or empty and no worker name appears in
//     the row; attempt rows from the drill-down query carry
//     `evaluationVisible`, and a row whose evaluation the reader cannot see
//     leaves out the evaluation's `version` (G75);
//   - the own-figure drill carries `page: 'me'`, as every My performance
//     drill does (reporting design, My performance drills); without it the
//     catalog `allow` rule refuses the key.
//
// RPT-EFFORT-007: the QAS half is asserted here; the Operational Personnel
// figure on My performance and the refusal of each front-line role's drill of
// the other role's stages are in insights-bundle-slice6.test.js.
// RPT-DRILL-015 and RPT-DRILL-025 close their measured attempt rows here.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SLA_STAGE_TYPES } from '../../../src/domain/constants.js';
import { localDateOf } from '../../../src/domain/dates.js';
import { METRICS } from '../../../src/domain/metrics.js';
import { ACTIVE_TIME_METHOD_KEY } from '../../../src/domain/workflow.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { drillBodyFor, SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS_STAGES = Object.freeze(['qas_submission', 'qas_rework']);
const LEAD_READERS = Object.freeze(['qa_lead', 'program_director', 'administrator']);
const RAW_ELEMENT_KEYS = Object.freeze(['activeTime', 'activeSeconds', 'methodKey', 'firstReportedAtIso', 'lastReportedAtIso']);

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers

const effort = (key, stageType) => ({ key, params: { stageType } });

function metricsBody(key, stageType, extra = {}) {
  return { metrics: [effort(key, stageType)], ...SEEDED_PERIOD, ...extra };
}

async function bundleAs(roleKey, body) {
  const res = await server.queryAs(roleKey, 'insights', body);
  if (res.status !== 200) throw new Error(`insights ${body.page} as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

const isFigure = (o) => o && typeof o === 'object' && !Array.isArray(o) && typeof o.key === 'string' && Object.hasOwn(METRICS, o.key) && ('drill' in o || 'error' in o);

/** Every MetricValue and MetricError anywhere inside `node`. */
function metricsIn(node, out = []) {
  if (Array.isArray(node)) for (const item of node) metricsIn(item, out);
  else if (node && typeof node === 'object') {
    if (isFigure(node)) out.push(node);
    else for (const value of Object.values(node)) metricsIn(value, out);
  }
  return out;
}

/** The dotted paths of every raw active-time field inside `node`. */
function rawActiveTimePaths(node, path = '', out = []) {
  if (Array.isArray(node)) node.forEach((item, i) => rawActiveTimePaths(item, `${path}[${i}]`, out));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (RAW_ELEMENT_KEYS.includes(key)) out.push(path ? `${path}.${key}` : key);
      rawActiveTimePaths(value, path ? `${path}.${key}` : key, out);
    }
  }
  return out;
}

async function userOf(roleKey) {
  return (await server.sessionFor(roleKey)).user;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The expected effort figure from the stored records, computed here without
 * the reporting module: completed attempts of `stageType` dated by
 * `closedAtIso` in the attempt's zone inside `period`, each summing the
 * current-method seconds of its chain's elements (only `userId`'s when given).
 */
function expectedEffort(stageType, period, { userId = null } = {}) {
  const minutes = [];
  let notMeasured = 0;
  let otherMethod = 0;
  for (const evaluation of server.records('evaluations')) {
    for (const attempt of evaluation.slaAttempts ?? []) {
      if (attempt.stageType !== stageType || attempt.closureKind !== 'completed' || !attempt.closedAtIso) continue;
      const key = localDateOf(attempt.closedAtIso, attempt.calendarSnapshot.timezone);
      if (key < period.fromDate || key > period.toDate) continue;
      const chain = new Set((evaluation.slaAttempts ?? []).filter((a) => a.chainRootAttemptId === attempt.chainRootAttemptId).map((a) => a.id));
      const elements = (evaluation.activeTime ?? []).filter((e) => chain.has(e.attemptId) && (userId === null || e.userId === userId));
      if (elements.length === 0) {
        if (userId === null) notMeasured += 1;
        continue;
      }
      const current = elements.filter((e) => e.methodKey === ACTIVE_TIME_METHOD_KEY);
      if (current.length === 0) {
        otherMethod += 1;
        continue;
      }
      minutes.push(current.reduce((sum, e) => sum + e.activeSeconds, 0) / 60);
    }
  }
  return { value: minutes.length > 0 ? median(minutes) : null, n: minutes.length, notMeasured, otherMethod };
}

function expectFigureMatches(figure, expected, where) {
  expect(figure.error, `${where}: ${JSON.stringify(figure.error)}`).toBeUndefined();
  expect(figure.unit, where).toBe('minutes');
  expect(figure.n, where).toBe(expected.n);
  if (expected.value === null) expect(figure.value, where).toBeNull();
  else expect(figure.value, where).toBeCloseTo(expected.value, 6);
  expect(figure.excluded?.not_measured ?? 0, where).toBe(expected.notMeasured);
  expect(figure.excluded?.other_method ?? 0, where).toBe(expected.otherMethod);
}

/** The figure of one metrics request as `role`; fails unless it answers 200. */
async function figureAs(roleKey, key, stageType) {
  const body = await server.figuresAs(roleKey, metricsBody(key, stageType));
  return { body, value: body.data.values[0] };
}

function expectForbidden(res, pathPrefix) {
  expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
  const paths = Object.keys(res.body.error.fields ?? {});
  expect(
    paths.some((p) => p.startsWith(pathPrefix)),
    `a failing path under ${pathPrefix}: ${JSON.stringify(paths)}`,
  ).toBe(true);
}

// ---------------------------------------------------------------------------
// Seed precondition

describe('the seeded active time', () => {
  // @spec RPT-EFFORT-005
  it('holds current-method elements from the seed on completed QAS attempts', () => {
    const elements = server.records('evaluations').flatMap((e) => e.activeTime ?? []);
    expect(elements.length).toBeGreaterThan(0);
    for (const element of elements) expect(element.source).toBe('seed');
    expect(elements.some((e) => e.stageType === 'qas_submission' && e.methodKey === ACTIVE_TIME_METHOD_KEY)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Who may request the figures (G73)

describe('effort.active_minutes through the metrics query', () => {
  // @spec RPT-EFFORT-006, RPT-EFFORT-001
  it('serves QA Lead, Program Director and Administrator every stage, computed from the stored active time', async () => {
    for (const roleKey of LEAD_READERS) {
      for (const stageType of SLA_STAGE_TYPES) {
        const res = await server.metricsAs(roleKey, metricsBody('effort.active_minutes', stageType));
        expect(res.status, `${roleKey} ${stageType}: ${res.text}`).toBe(200);
        expectFigureMatches(res.body.data.values[0], expectedEffort(stageType, SEEDED_PERIOD), `${roleKey} ${stageType}`);
      }
    }
  });

  // @spec RPT-EFFORT-006, RPT-CAT-007
  it('serves the Operational Lead ops_coaching only and refuses every other stage with 403', async () => {
    const coaching = await server.metricsAs('ops_lead', metricsBody('effort.active_minutes', 'ops_coaching'));
    expect(coaching.status, coaching.text).toBe(200);
    expectFigureMatches(coaching.body.data.values[0], expectedEffort('ops_coaching', SEEDED_PERIOD), 'ops_lead ops_coaching');
    for (const stageType of SLA_STAGE_TYPES.filter((s) => s !== 'ops_coaching')) {
      expectForbidden(await server.metricsAs('ops_lead', metricsBody('effort.active_minutes', stageType)), 'metrics.0');
    }
  });

  // @spec RPT-EFFORT-006
  it('refuses QAS and Operational Personnel', async () => {
    for (const roleKey of ['qas', 'ops_personnel']) {
      for (const stageType of SLA_STAGE_TYPES) {
        expectForbidden(await server.metricsAs(roleKey, metricsBody('effort.active_minutes', stageType)), 'metrics.0');
      }
    }
  });

  // @spec RPT-EFFORT-006, RPT-CAT-007
  it('refuses the Operational Lead drill-down of a stage other than ops_coaching', async () => {
    const { body, value } = await figureAs('administrator', 'effort.active_minutes', 'qas_submission');
    const drill = drillBodyFor(body, value, 'population');
    expectForbidden(await server.drillAs('ops_lead', drill), 'key');
    for (const roleKey of ['qas', 'ops_personnel']) expectForbidden(await server.drillAs(roleKey, drill), 'key');
  });
});

describe('effort.my_active_minutes', () => {
  // @spec RPT-EFFORT-007, RPT-CAT-007
  it('is refused in the metrics query for every role', async () => {
    for (const roleKey of ['qas', 'ops_personnel', 'qa_lead', 'ops_lead', 'program_director', 'administrator']) {
      for (const stageType of ['qas_submission', 'qas_rework', 'ops_coaching']) {
        expectForbidden(await server.metricsAs(roleKey, metricsBody('effort.my_active_minutes', stageType)), 'metrics.0');
      }
    }
  });

  // @spec RPT-EFFORT-007, RPT-EFFORT-004, RPT-PAGE-022
  it("is on the QAS My performance page for qas_submission and qas_rework, over the QAS's own elements", async () => {
    const qas = await userOf('qas');
    const { data } = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const own = metricsIn(data).filter((f) => f.key === 'effort.my_active_minutes');
    expect(own.map((f) => f.params.stageType).sort()).toEqual([...QAS_STAGES].sort());
    for (const figure of own) expectFigureMatches(figure, expectedEffort(figure.params.stageType, data.period, { userId: qas.id }), `me ${figure.params.stageType}`);
    expect(own.find((f) => f.params.stageType === 'qas_submission').n, 'the seeded QAS measured submissions').toBeGreaterThan(0);
    expect(metricsIn(data).some((f) => f.key === 'effort.active_minutes'), 'no program-wide effort figure on My performance').toBe(false);
  });

  // @spec RPT-EFFORT-007
  it('is not on any Overview page', async () => {
    for (const roleKey of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) {
      const { data } = await bundleAs(roleKey, { page: 'overview', ...SEEDED_PERIOD });
      expect(metricsIn(data).some((f) => f.key === 'effort.my_active_minutes'), roleKey).toBe(false);
    }
  });

  // @spec RPT-EFFORT-007, RPT-DRILL-015, RPT-DRILL-025
  it('drills from the QAS tile to measured attempt rows, the evaluation fields kept only where the QAS may open it', async () => {
    const body = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const figure = metricsIn(body.data).find((f) => f.key === 'effort.my_active_minutes' && f.params.stageType === 'qas_submission');
    // A My performance figure drills with `page` `me` (reporting design, My performance drills; RPT-DRILL-030).
    const { rows, total } = await server.drillAllAs('qas', { ...drillBodyFor(body, figure, 'population'), page: 'me' });
    expect(total).toBe(figure.n);
    expect(rows).toHaveLength(figure.n);
    for (const row of rows) {
      expect(row.rowType).toBe('measured_attempt');
      expect(row.stageType).toBe('qas_submission');
      expect(typeof row.evaluationVisible).toBe('boolean');
      if (!row.evaluationVisible) expect(row).not.toHaveProperty('version');
      expect(row.workers ?? []).toEqual([]);
    }
  });

  // @spec RPT-EFFORT-007, RPT-CAT-007
  it('refuses the own-figure drill-down to every role but QAS and Operational Personnel', async () => {
    const body = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const figure = metricsIn(body.data).find((f) => f.key === 'effort.my_active_minutes' && f.params.stageType === 'qas_submission');
    const drill = drillBodyFor(body, figure, 'population');
    for (const roleKey of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) {
      expectForbidden(await server.drillAs(roleKey, drill), 'key');
      expectForbidden(await server.drillAs(roleKey, { ...drill, page: 'me' }), 'key');
    }
  });

  // @spec RPT-EFFORT-007, RPT-CAT-007, RPT-DRILL-031
  it('refuses the own-figure drill-down without page me, even to the QAS', async () => {
    const body = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const figure = metricsIn(body.data).find((f) => f.key === 'effort.my_active_minutes' && f.params.stageType === 'qas_submission');
    expectForbidden(await server.drillAs('qas', drillBodyFor(body, figure, 'population')), 'key');
  });
});

// ---------------------------------------------------------------------------
// The Overview chart

describe('Time to audit on the Overview', () => {
  // @spec RPT-EFFORT-001, RPT-PAGE-026
  it('shows the time_to_audit chart beside a review.return_rate figure to the Program Director and Administrator', async () => {
    for (const roleKey of ['program_director', 'administrator']) {
      const { data } = await bundleAs(roleKey, { page: 'overview', ...SEEDED_PERIOD });
      const chart = data.charts?.time_to_audit;
      expect(chart, roleKey).toBeDefined();
      expect(chart.error, `${roleKey}: ${JSON.stringify(chart.error)}`).toBeUndefined();
      expect(chart.stages, roleKey).toEqual(expect.arrayContaining(QAS_STAGES));
      expect(metricsIn(data).some((f) => f.key === 'review.return_rate' && !f.error), roleKey).toBe(true);
      const figures = metricsIn(chart).filter((f) => f.key === 'effort.active_minutes');
      expect(figures.length, roleKey).toBeGreaterThan(0);
      expect(figures.some((f) => f.n > 0), roleKey).toBe(true);
      expect(chart.subtitle, roleKey).toMatch(/^Median active minutes by week, by attempt date, [A-Z][a-z]{2} \d{1,2}(, \d{4})? to [A-Z][a-z]{2} \d{1,2}, \d{4}, measured \d+ of \d+ attempts$/);
    }
  });

  // @spec RPT-EFFORT-005
  it('labels every seeded week seeded', async () => {
    const { data } = await bundleAs('administrator', { page: 'overview', ...SEEDED_PERIOD });
    const chart = data.charts.time_to_audit;
    let measuredBuckets = 0;
    for (const row of chart.rows) {
      for (const stageType of chart.stages) {
        if ((row[stageType]?.n ?? 0) === 0) continue;
        measuredBuckets += 1;
        expect(row.seeded?.[stageType], `${row.key} ${stageType}`).toBe(true);
      }
    }
    expect(measuredBuckets).toBeGreaterThan(0);
  });

  // @spec RPT-EFFORT-001, RPT-BRIEF-012
  it("puts the chart's headline among the weekly brief's chart headlines exactly when it has one", async () => {
    const { data: overview } = await bundleAs('program_director', { page: 'overview', ...SEEDED_PERIOD });
    const { data: brief } = await bundleAs('program_director', { page: 'brief', ...SEEDED_PERIOD });
    const entry = (brief.chartHeadlines ?? []).find((h) => h.chartKey === 'time_to_audit');
    const headline = overview.charts.time_to_audit.headline;
    if (headline === null) expect(entry).toBeUndefined();
    else expect(entry?.headline).toBe(headline);
  });
});

// ---------------------------------------------------------------------------
// Drill rows and the worker's name (RPT-EFFORT-008)

describe('measured attempt drill rows', () => {
  async function drillRowsAs(roleKey, stageType) {
    const { body, value } = await figureAs(roleKey, 'effort.active_minutes', stageType);
    const drill = await server.drillAllAs(roleKey, drillBodyFor(body, value, 'population'));
    return { value, ...drill };
  }

  // @spec RPT-DRILL-015, RPT-DRILL-025, RPT-EFFORT-001
  it('returns one measured_attempt row per measured attempt with active minutes and report count', async () => {
    const { value, rows, total } = await drillRowsAs('administrator', 'qas_submission');
    expect(value.n).toBeGreaterThan(0);
    expect(total).toBe(value.n);
    for (const row of rows) {
      expect(row.rowType).toBe('measured_attempt');
      expect(row.stageType).toBe('qas_submission');
      expect(typeof row.evaluationId).toBe('string');
      expect(typeof row.closedAtIso).toBe('string');
      expect(row.activeMinutes).toBeGreaterThan(0);
      expect(Number.isInteger(row.reportCount) && row.reportCount > 0).toBe(true);
    }
    const sortedMinutes = rows.map((row) => row.activeMinutes);
    expect(median(sortedMinutes)).toBeCloseTo(value.value, 6);
  });

  // @spec RPT-EFFORT-008
  it('names the worker to an Administrator and to the lead of the worker in the program', async () => {
    const qas = await userOf('qas');
    for (const roleKey of ['administrator', 'qa_lead']) {
      const { rows } = await drillRowsAs(roleKey, 'qas_submission');
      expect(rows.length, roleKey).toBeGreaterThan(0);
      const named = rows.filter((row) => (row.workers ?? []).some((w) => w.userId === qas.id));
      expect(named.length, `${roleKey} sees the seeded QAS named`).toBeGreaterThan(0);
      for (const row of named) expect(row.workers.find((w) => w.userId === qas.id).name).toBe(qas.name);
    }
  });

  // @spec RPT-EFFORT-008
  it('names the Operational Personnel worker to the Operational Lead on ops_coaching', async () => {
    const ops = await userOf('ops_personnel');
    const { rows } = await drillRowsAs('ops_lead', 'ops_coaching');
    expect(rows.length, 'the seed completes coaching with active time').toBeGreaterThan(0);
    expect(rows.some((row) => (row.workers ?? []).some((w) => w.userId === ops.id && w.name === ops.name))).toBe(true);
  });

  // @spec RPT-EFFORT-008
  it('omits the worker from every other viewer', async () => {
    const qas = await userOf('qas');
    const { rows } = await drillRowsAs('program_director', 'qas_submission');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.workers ?? []).toEqual([]);
      expect(JSON.stringify(row)).not.toContain(qas.name);
    }
  });
});

// ---------------------------------------------------------------------------
// Guards

describe('active time is never ranked by person', () => {
  // @spec RPT-EFFORT-009
  it('refuses grouping or filtering an effort figure by person', async () => {
    const qas = await userOf('qas');
    const coach = await userOf('ops_personnel');
    const requests = [
      [metricsBody('effort.active_minutes', 'qas_submission', { groupBy: 'qas' }), 'groupBy'],
      [metricsBody('effort.active_minutes', 'qas_submission', { filter: { qasUserId: qas.id } }), 'filter.qasUserId'],
      [metricsBody('effort.active_minutes', 'qas_submission', { filter: { assignedQasUserId: qas.id } }), 'filter.assignedQasUserId'],
      [metricsBody('effort.active_minutes', 'ops_coaching', { filter: { opsAssigneeUserId: coach.id } }), 'filter.opsAssigneeUserId'],
    ];
    for (const [body, path] of requests) {
      const res = await server.metricsAs('administrator', body);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(res.body.error.fields), `${JSON.stringify(body)}: ${res.text}`).toContain(path);
    }
  });

  // @spec RPT-EFFORT-009
  it('refuses the drill-down of an effort figure filtered by person with 422 at the filter', async () => {
    const qas = await userOf('qas');
    const { body, value } = await figureAs('administrator', 'effort.active_minutes', 'qas_submission');

    const res = await server.drillAs('administrator', { ...drillBodyFor(body, value, 'population'), filter: { qasUserId: qas.id } });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(res.body.error.fields), res.text).toContain('filter.qasUserId');
  });

  // @spec RPT-EFFORT-009
  it('lists no person with active time on any page', async () => {
    const users = server.records('users');
    const pages = [
      ['program_director', 'overview'],
      ['administrator', 'overview'],
      ['qas', 'me'],
    ];
    for (const [roleKey, page] of pages) {
      const { data } = await bundleAs(roleKey, { page, ...SEEDED_PERIOD });
      const effortNodes = [data.charts?.time_to_audit, ...metricsIn(data).filter((f) => f.key.startsWith('effort.'))].filter(Boolean);
      expect(effortNodes.length, `${roleKey} ${page}`).toBeGreaterThan(0);
      const text = JSON.stringify(effortNodes);
      for (const user of users) {
        expect(text, `${roleKey} ${page} ${user.id}`).not.toContain(user.id);
        if (user.name) expect(text, `${roleKey} ${page} ${user.id}`).not.toContain(user.name);
      }
    }
  });
});

describe('no raw active-time element leaves the server', () => {
  // @spec RPT-EFFORT-010
  it('keeps every element out of the metrics, insights and drill-down responses', async () => {
    const responses = [];
    const metrics = await server.figuresAs('administrator', { metrics: SLA_STAGE_TYPES.map((s) => effort('effort.active_minutes', s)), ...SEEDED_PERIOD });
    responses.push(['metrics', metrics]);
    for (const [roleKey, page] of [
      ['program_director', 'overview'],
      ['administrator', 'overview'],
      ['qa_lead', 'overview'],
      ['qas', 'me'],
      ['program_director', 'brief'],
    ]) {
      responses.push([`${roleKey} ${page}`, await bundleAs(roleKey, { page, ...SEEDED_PERIOD })]);
    }
    const value = metrics.data.values[0];
    responses.push(['drill', await server.drillAllAs('administrator', drillBodyFor(metrics, value, 'population'))]);
    const me = responses.find(([name]) => name === 'qas me')[1];
    const own = metricsIn(me.data).find((f) => f.key === 'effort.my_active_minutes');
    responses.push(['own drill', await server.drillAllAs('qas', { ...drillBodyFor(me, own, 'population'), page: 'me' })]);
    for (const [name, response] of responses) expect(rawActiveTimePaths(response), name).toEqual([]);
  });
});
