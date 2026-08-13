// @vitest-environment node
//
// API tests for the slice-6 Time to audit slots of the Insights page bundle
// (sub-slice 6c, area C3): POST /api/reports/queries/insights draws Time to
// audit for all five SLA stages on the QA Lead, Program Director and
// Administrator Overview; the Operational Lead Overview and weekly brief
// carry Time to audit narrowed to `ops_coaching` on the server; the
// Operational Personnel My performance page carries
// `effort.my_active_minutes` for `ops_coaching`, which drills with `page`
// `me` and which the metrics query still refuses.
//
// Staged under tests/_pending/slice6/api/reports/; the 6b pre-flight (6c merged into 6b, G152) moves it
// to tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts: the page table rows My performance
// (Operational Personnel) and Overview (Operational Lead); Active time (Time
// to audit); Decisions row "Time to audit stages and axis": `ops_coaching`
// and `qa_lead_verification` from slice 6) and decisions G143 (the
// Operational Lead's Time to audit is computed with `{ ...request,
// stageTypes: ["ops_coaching"] }` on the overview and the brief) and G144 of
// docs/research/slice6/decisions-6.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (2026-10-08). The seed reports active time on every
// coaching save and submit and on every verification decision
// (scripts/seed/plan.js), so the coaching and verification stages hold
// measured attempts. At the anchor, last_30_days (2026-09-09 to 2026-10-08)
// compares with a previous 30 days that also holds measured coaching, so the
// narrowed chart has a headline.
//
// Contract the tests fix where the designs leave the shape open (as
// tests/api/reports/insights-bundle-slice5.test.js and
// tests/api/reports/effort.test.js): `data.charts.time_to_audit` is the
// chartFor('time_to_audit') object (`stages`, `rows` with `[stageType]`,
// `seeded` and `counts`, `headline`, `subtitle`); the brief carries
// `chartHeadlines: [{ chartKey, headline }]` and no chart object, so its
// narrowing is read through the headline; a My performance figure drills
// with `page: "me"`.
//
// Not covered here: the chart over hand-built records
// (tests/domain/metrics-effort-slice6.test.js), the screens
// (tests/unit/insights/overview-slice6.test.jsx), the browser
// (tests/e2e/insights-slice6.spec.js).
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

const LEAD_READERS = Object.freeze(['qa_lead', 'program_director', 'administrator']);
const COACHING = 'ops_coaching';
const LAST_30 = Object.freeze({ preset: 'last_30_days' });
/** The phrases the other four stages carry in a sentence (summary.js stagePhrase). */
const OTHER_STAGE_PHRASES = /QAS Submission|QAS Rework|QA Lead Review|QA Lead Verification/i;

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers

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

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The expected effort figure from the stored records, computed without the
 * reporting module (as tests/api/reports/effort.test.js): completed attempts
 * of `stageType` dated by `closedAtIso` in the attempt's zone inside
 * `period`, each summing the current-method seconds of its chain's elements
 * (only `userId`'s when given).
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
  return { value: minutes.length > 0 ? median(minutes) : null, n: minutes.length, total: minutes.length + notMeasured + otherMethod, notMeasured, otherMethod };
}

function expectFigureMatches(figure, expected, where) {
  expect(figure.error, `${where}: ${JSON.stringify(figure.error)}`).toBeUndefined();
  expect(figure.unit, where).toBe('minutes');
  expect(figure.n, where).toBe(expected.n);
  if (expected.value === null) expect(figure.value, where).toBeNull();
  else expect(figure.value, where).toBeCloseTo(expected.value, 6);
}

function expectForbidden(res, pathPrefix) {
  expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
  const paths = Object.keys(res.body.error.fields ?? {});
  expect(
    paths.some((p) => p.startsWith(pathPrefix)),
    `a failing path under ${pathPrefix}: ${JSON.stringify(paths)}`,
  ).toBe(true);
}

/** The "measured m of t attempts" counts of a Time to audit subtitle. */
function measuredShareOf(subtitle) {
  const match = /measured (\d+) of (\d+) attempts$/.exec(subtitle ?? '');
  expect(match, `subtitle ${JSON.stringify(subtitle)}`).not.toBeNull();
  return { measured: Number(match[1]), total: Number(match[2]) };
}

const timeToAuditOf = (data, where) => {
  const chart = data.charts?.time_to_audit;
  expect(chart, `${where}: charts.time_to_audit`).toBeDefined();
  expect(chart.error, `${where}: ${JSON.stringify(chart.error)}`).toBeUndefined();
  return chart;
};

// ---------------------------------------------------------------------------
// All five stages for the lead readers

describe('Time to audit on the QA Lead, Program Director and Administrator Overview', () => {
  // @spec RPT-EFFORT-011
  it('draws all five SLA stages in stage order, every weekly row carrying effort.active_minutes for each', async () => {
    for (const roleKey of LEAD_READERS) {
      const chart = timeToAuditOf((await bundleAs(roleKey, { page: 'overview', ...SEEDED_PERIOD })).data, roleKey);
      expect(chart.stages, roleKey).toEqual([...SLA_STAGE_TYPES]);
      expect(chart.rows.length, roleKey).toBeGreaterThan(0);
      for (const row of chart.rows) {
        for (const stageType of SLA_STAGE_TYPES) {
          expect(row[stageType], `${roleKey} ${row.key} ${stageType}`).toMatchObject({ key: 'effort.active_minutes', params: { stageType } });
          expect(row.counts?.[stageType], `${roleKey} ${row.key} ${stageType} counts`).toEqual({ measured: expect.any(Number), total: expect.any(Number) });
        }
      }
    }
  });

  // @spec RPT-EFFORT-011
  it('measures the coaching and verification stages from the stored active time, and states the measured share over all five stages', async () => {
    const { data } = await bundleAs('administrator', { page: 'overview', ...SEEDED_PERIOD });
    const chart = timeToAuditOf(data, 'administrator');
    const period = { fromDate: data.period.fromDate, toDate: data.period.toDate };
    for (const stageType of [COACHING, 'qa_lead_verification']) {
      const expected = expectedEffort(stageType, period);
      expect(expected.n, `the seed measured ${stageType} in the period`).toBeGreaterThan(0);
      const measured = chart.rows.reduce((sum, row) => sum + row.counts[stageType].measured, 0);
      expect(measured, stageType).toBe(expected.n);
    }
    const all = SLA_STAGE_TYPES.map((stageType) => expectedEffort(stageType, period));
    expect(measuredShareOf(chart.subtitle)).toEqual({ measured: all.reduce((s, e) => s + e.n, 0), total: all.reduce((s, e) => s + e.total, 0) });
  });

  // @spec RPT-EFFORT-011
  it('gives every reader of the chart the same stage list and the same coaching figures', async () => {
    const charts = {};
    for (const roleKey of LEAD_READERS) charts[roleKey] = timeToAuditOf((await bundleAs(roleKey, { page: 'overview', ...LAST_30 })).data, roleKey);
    const coachingOf = (chart) => chart.rows.map((row) => [row.key, row[COACHING].value, row[COACHING].n]);
    for (const roleKey of ['program_director', 'administrator']) {
      expect(charts[roleKey].stages, roleKey).toEqual(charts.qa_lead.stages);
      expect(coachingOf(charts[roleKey]), roleKey).toEqual(coachingOf(charts.qa_lead));
    }
  });
});

// ---------------------------------------------------------------------------
// The Operational Lead: ops_coaching only, on the Overview and the brief (G143)

describe('Time to audit on the Operational Lead Overview', () => {
  // @spec RPT-PAGE-025, RPT-EFFORT-006
  it('draws the ops_coaching stage only, every row carrying no other stage', async () => {
    for (const scope of [SEEDED_PERIOD, LAST_30]) {
      const { data } = await bundleAs('ops_lead', { page: 'overview', ...scope });
      const chart = timeToAuditOf(data, `ops_lead ${JSON.stringify(scope)}`);
      expect(chart.stages).toEqual([COACHING]);
      expect(chart.rows.length).toBeGreaterThan(0);
      for (const row of chart.rows) {
        expect(row[COACHING], row.key).toMatchObject({ key: 'effort.active_minutes', params: { stageType: COACHING } });
        for (const stageType of SLA_STAGE_TYPES.filter((s) => s !== COACHING)) expect(row, `${row.key} ${stageType}`).not.toHaveProperty(stageType);
        expect(Object.keys(row.seeded ?? {}), row.key).toEqual([COACHING]);
        expect(Object.keys(row.counts ?? {}), row.key).toEqual([COACHING]);
      }
      const stagesInFigures = new Set(metricsIn(chart).filter((f) => f.key === 'effort.active_minutes').map((f) => f.params.stageType));
      expect([...stagesInFigures]).toEqual([COACHING]);
    }
  });

  // @spec RPT-PAGE-025, RPT-EFFORT-006
  it('states the measured share of ops_coaching attempts only, the same weekly figures the QA Lead sees for that stage', async () => {
    const { data } = await bundleAs('ops_lead', { page: 'overview', ...SEEDED_PERIOD });
    const chart = timeToAuditOf(data, 'ops_lead');
    const expected = expectedEffort(COACHING, { fromDate: data.period.fromDate, toDate: data.period.toDate });
    expect(expected.n, 'the seed measured coaching in the period').toBeGreaterThan(0);
    expect(measuredShareOf(chart.subtitle)).toEqual({ measured: expected.n, total: expected.total });

    const lead = timeToAuditOf((await bundleAs('qa_lead', { page: 'overview', ...SEEDED_PERIOD })).data, 'qa_lead');
    const leadWeeks = new Map(lead.rows.map((row) => [row.key, row[COACHING]]));
    for (const row of chart.rows) {
      const same = leadWeeks.get(row.key);
      expect(same, `the QA Lead chart has the week ${row.key}`).toBeDefined();
      expect([row[COACHING].value, row[COACHING].n], row.key).toEqual([same.value, same.n]);
    }
  });

  // @spec RPT-PAGE-025, RPT-EFFORT-006
  it('headlines Ops Coaching only', async () => {
    const chart = timeToAuditOf((await bundleAs('ops_lead', { page: 'overview', ...LAST_30 })).data, 'ops_lead');
    expect(typeof chart.headline, 'last_30_days compares with a previous period that holds measured coaching').toBe('string');
    expect(chart.headline).toMatch(/^Median time to audit for Ops Coaching \d/);
    expect(chart.headline).not.toMatch(OTHER_STAGE_PHRASES);
  });

  // @spec RPT-PAGE-025, RPT-EFFORT-009
  it('adds no tile: the page tiles and the team board carry no active-time figure', async () => {
    const { data } = await bundleAs('ops_lead', { page: 'overview', ...SEEDED_PERIOD });
    expect((data.metrics ?? []).filter((f) => f.key.startsWith('effort.')).map((f) => f.key)).toEqual([]);
    expect(metricsIn(data.teamBoard).filter((f) => f.key.startsWith('effort.')).map((f) => f.key)).toEqual([]);
    expect(metricsIn(data).some((f) => f.key === 'effort.my_active_minutes')).toBe(false);
  });
});

describe('Time to audit in the Operational Lead weekly brief', () => {
  // @spec RPT-PAGE-025, RPT-EFFORT-006
  it('carries the narrowed chart headline, naming Ops Coaching only', async () => {
    const overview = timeToAuditOf((await bundleAs('ops_lead', { page: 'overview', ...LAST_30 })).data, 'ops_lead overview');
    const { data } = await bundleAs('ops_lead', { page: 'brief', ...LAST_30 });
    const entries = (data.chartHeadlines ?? []).filter((entry) => entry.chartKey === 'time_to_audit');
    expect(entries).toHaveLength(1);
    expect(entries[0].headline).toBe(overview.headline);
    expect(entries[0].headline).toMatch(/^Median time to audit for Ops Coaching \d/);
    expect(entries[0].headline).not.toMatch(OTHER_STAGE_PHRASES);
  });
});

// ---------------------------------------------------------------------------
// Operational Personnel My performance: effort.my_active_minutes for ops_coaching

describe('effort.my_active_minutes on the Operational Personnel My performance page', () => {
  // @spec RPT-PAGE-023, RPT-EFFORT-007
  it("shows one tile for ops_coaching over the actor's own elements, and no program-wide effort figure or chart", async () => {
    const opsId = (await server.sessionFor('ops_personnel')).user.id;
    const { data } = await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD });
    const own = (data.metrics ?? []).filter((f) => f.key === 'effort.my_active_minutes');
    expect(own.map((f) => f.params)).toEqual([{ stageType: COACHING }]);
    const expected = expectedEffort(COACHING, { fromDate: data.period.fromDate, toDate: data.period.toDate }, { userId: opsId });
    expect(expected.n, 'the seeded Operational Personnel user reported coaching time in the period').toBeGreaterThan(0);
    expectFigureMatches(own[0], expected, 'ops_personnel me ops_coaching');
    expect(metricsIn(data).some((f) => f.key === 'effort.active_minutes')).toBe(false);
    expect(data.charts?.time_to_audit ?? null).toBeNull();
  });

  // @spec RPT-EFFORT-007
  it('gives the QAS page the two QAS stages only, and the Operational Personnel page no QAS stage', async () => {
    const qas = (await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD })).data;
    expect(qas.metrics.filter((f) => f.key === 'effort.my_active_minutes').map((f) => f.params.stageType)).toEqual(['qas_submission', 'qas_rework']);
    const ops = (await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD })).data;
    expect(ops.metrics.filter((f) => f.key === 'effort.my_active_minutes').map((f) => f.params.stageType)).toEqual([COACHING]);
  });

  // @spec RPT-EFFORT-007, RPT-PAGE-023
  it("drills from the tile with page me to the actor's measured ops_coaching attempts", async () => {
    const body = await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD });
    const figure = body.data.metrics.find((f) => f.key === 'effort.my_active_minutes' && f.params.stageType === COACHING);
    const { rows, total } = await server.drillAllAs('ops_personnel', { ...drillBodyFor(body, figure, 'population'), page: 'me' });
    expect(total).toBe(figure.n);
    expect(rows).toHaveLength(figure.n);
    for (const row of rows) {
      expect(row.rowType).toBe('measured_attempt');
      expect(row.stageType).toBe(COACHING);
      expect(row.workers ?? []).toEqual([]);
    }
  });

  // @spec RPT-EFFORT-007
  it('refuses the own-figure drill without page me, and to every role but the owner of the page', async () => {
    const body = await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD });
    const figure = body.data.metrics.find((f) => f.key === 'effort.my_active_minutes' && f.params.stageType === COACHING);
    const drill = drillBodyFor(body, figure, 'population');
    expectForbidden(await server.drillAs('ops_personnel', drill), 'key');
    for (const roleKey of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) expectForbidden(await server.drillAs(roleKey, { ...drill, page: 'me' }), 'key');
  });

  // @spec RPT-EFFORT-007
  it("refuses a front-line role the page me drill of the other front-line role's stages", async () => {
    const opsBody = await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD });
    const coaching = opsBody.data.metrics.find((f) => f.key === 'effort.my_active_minutes' && f.params.stageType === COACHING);
    expectForbidden(await server.drillAs('qas', { ...drillBodyFor(opsBody, coaching, 'population'), page: 'me' }), 'key');

    const qasBody = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const qasFigures = qasBody.data.metrics.filter((f) => f.key === 'effort.my_active_minutes');
    expect(qasFigures.map((f) => f.params.stageType)).toEqual(['qas_submission', 'qas_rework']);
    for (const figure of qasFigures) {
      expectForbidden(await server.drillAs('ops_personnel', { ...drillBodyFor(qasBody, figure, 'population'), page: 'me' }), 'key');
    }
  });

  // @spec RPT-EFFORT-007
  it('is still refused in the metrics query, to Operational Personnel and the Operational Lead alike', async () => {
    for (const roleKey of ['ops_personnel', 'ops_lead', 'qas']) {
      const res = await server.metricsAs(roleKey, { metrics: [{ key: 'effort.my_active_minutes', params: { stageType: COACHING } }], ...SEEDED_PERIOD });
      expectForbidden(res, 'metrics.0');
    }
  });
});
