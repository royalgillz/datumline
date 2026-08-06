// @vitest-environment node
//
// API tests for the Insights page bundle (sub-slice 3e, area E3):
// POST /api/reports/queries/insights for every page and role, one bundle at
// one asOfIso, storeEpoch and storeRev, the period and program filter with
// the work-count and ground-truth exceptions, the content of each role's
// Overview and My performance page, the absence of Care Navigator
// comparisons for QAS and Operational Personnel, and identical figures on
// every run at the frozen seed anchor.
//
// Staged under tests/_pending/api/reports/; the 3e pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts and its page table; Period basis and time
// zones; Work counts; SLA (attempts); Operations team; Ground-truth
// readiness; API Summary) and decisions G23 (strict bodies with the
// drill-target names), G24 (last_30_days by default), G26 (the frozen
// clock), G53 (QA Lead Overview row 6 is slice 5) and G54 (Care Navigator
// overview rows embedded in the bundle, computed by the function the
// careNavigatorOverview query serves) of docs/research/slice3/decisions-3.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (Thursday 2026-10-08, 12:00 in New York). The seeded
// store holds one program (HAVEN) and one account per role.
//
// Contract the tests fix where the reporting design leaves the shape open:
//   - request `{ page, preset?, fromDate?, toDate?, programCodes? }`
//     (insightsQueryRequest of src/domain/schemas/reports.js);
//   - response `{ data, meta: { storeEpoch, storeRev, nextChangeAtIso } }`,
//     where `data` holds:
//       page, asOfIso;
//       metrics: the page's tile figures, each a MetricValue or MetricError,
//         in page order;
//       charts: an object keyed by chart key (queue_aging, sla_by_stage,
//         score_trend, classification_mix, rubric_heatmap, recurrence_tiers,
//         ops_team_load), each chart holding its figures as MetricValues or a
//         MetricError somewhere inside it (read through metricsIn below);
//       careNavigatorOverview: `{ rows }` on the QA Lead, Program Director
//         and Administrator Overview, the same rows the careNavigatorOverview
//         query answers for the same filter (decision G54);
//       teamBoard: `{ rows: [{ userId, name, ... }] }` on the Operational
//         Lead Overview, one row per Operations team member;
//       summaryStrip: `{ bottomLine, ... }` on the Program Director and
//         Administrator Overview (row 0, area E7 asserts its content);
//   - a figure is found by key and a subset of its params (`figureOf`); the
//     two SLA rates of a stage or user are two MetricValues selected by the
//     param `rate` (`finalized`, `including_open`), as the 3c domain tests fix;
//     a work count's live-state split is `split` (or `groups`);
//   - the 403 action is `reports.insights`.
// The bundle is walked for figures (metricsIn) instead of fixing every slot
// path, so the tests hold for any nesting of tiles and charts.
//
// Not covered here: the flow and brief pages' content (area E7), the drill
// page (E4), the screens (tests/unit/insights/InsightsPage.test.jsx). The
// "whether or not the actor can still see its evaluation" halves of
// RPT-PAGE-006 and RPT-PAGE-010 are asserted here by computing the expected
// population from every stored evaluation with no visibility filter; the
// hand-built invisible-evaluation case is RPT-POP-004's in
// tests/domain/metrics-populations.test.js, because the seed has one
// account per role.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { METRICS, resolvePeriod } from '../../../src/domain/metrics.js';
import { isCountedForCompliance, slaAttemptOutcome } from '../../../src/domain/sla.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { drillBodyFor, minuteOf, REPORT_READER_ROLE_KEYS, SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PROGRAM_TIMEZONE = 'America/New_York';
const QAS_STAGES = ['qas_submission', 'qas_rework'];
const LIVE_STATE_KEYS = ['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts'];
const SEPTEMBER = Object.freeze({ fromDate: '2026-09-01', toDate: '2026-09-30' });

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers

function insightsAs(roleKey, body, srv = server) {
  return srv.queryAs(roleKey, 'insights', body);
}

async function bundleAs(roleKey, body, srv = server) {
  const res = await insightsAs(roleKey, body, srv);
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

const paramsMatch = (figure, params) => Object.entries(params).every(([name, value]) => figure.params?.[name] === value);

/** The page tile figures of `key` whose params include `params`. */
function figuresOf(data, key, params = {}) {
  return (data.metrics ?? []).filter((figure) => figure.key === key && paramsMatch(figure, params));
}

/** The one page tile figure of `key` with `params`; fails when absent or failed. */
function figureOf(data, key, params = {}) {
  const found = figuresOf(data, key, params);
  expect(found.length, `${key} ${JSON.stringify(params)} on page ${data.page}`).toBe(1);
  expect(found[0].error, `${key} failed: ${JSON.stringify(found[0].error)}`).toBeUndefined();
  return found[0];
}

const splitOf = (figure) => figure.split ?? figure.groups ?? null;
const tileKeys = (data) => (data.metrics ?? []).map((figure) => figure.key);
const pair = (figure) => [figure.numerator, figure.denominator];

/** The YYYY-MM-DD key of `iso` in `timeZone`. */
function dateKey(iso, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

const inPeriod = (key, { fromDate, toDate }) => key >= fromDate && key <= toDate;

async function userIdOf(roleKey) {
  return (await server.sessionFor(roleKey)).user.id;
}

/**
 * Both SLA rates over `attempts` at `asOfIso` (SLA's counting rule): closed
 * Compliant over closed Compliant and Noncompliant, and over those plus open
 * Noncompliant.
 */
function bothRates(entries, asOfIso) {
  let closedCompliant = 0;
  let closedNoncompliant = 0;
  let openNoncompliant = 0;
  for (const { attempt, attempts } of entries) {
    if (!isCountedForCompliance(attempt, attempts, asOfIso)) continue;
    const outcome = slaAttemptOutcome(attempt, asOfIso);
    if (attempt.closedAtIso) {
      if (outcome === 'compliant') closedCompliant += 1;
      else closedNoncompliant += 1;
    } else if (outcome === 'noncompliant') openNoncompliant += 1;
  }
  return {
    finalized: [closedCompliant, closedCompliant + closedNoncompliant],
    includingOpen: [closedCompliant, closedCompliant + closedNoncompliant + openNoncompliant],
  };
}

/** Every stored attempt (soft-deleted evaluations included) with its evaluation's attempts. */
function storedAttempts(predicate) {
  const out = [];
  for (const evaluation of server.records('evaluations')) {
    for (const attempt of evaluation.slaAttempts ?? []) {
      if (predicate(attempt, evaluation)) out.push({ attempt, attempts: evaluation.slaAttempts, evaluation });
    }
  }
  return out;
}

const attemptDateKey = (attempt) => dateKey(attempt.closedAtIso ?? attempt.startedAtIso, attempt.calendarSnapshot.timezone);

/** The user owning `attempt` at its completion, or its current owner while open. */
function ownerAtCompletion(attempt) {
  const at = attempt.closedAtIso;
  const history = attempt.ownershipHistory ?? [];
  const entry = at
    ? history.find((e) => e.assignedAtIso <= at && (e.releasedAtIso === null || e.releasedAtIso >= at))
    : history.find((e) => e.releasedAtIso === null);
  return entry?.ownerKind === 'user' ? entry.ownerUserId : null;
}

/** Fails when any key or param anywhere in `node` names a Care Navigator. */
function expectNoCareNavigatorComparison(node, where) {
  const walk = (value, path) => {
    if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}.${i}`));
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        expect(/careNavigator|care_navigator/i.test(k), `${where}: ${path}.${k}`).toBe(false);
        walk(v, `${path}.${k}`);
      }
    } else if (typeof value === 'string') {
      expect(/^rubric\.care_navigator|^coaching\.score_change_after/.test(value), `${where}: ${path} = ${value}`).toBe(false);
    }
  };
  walk(node, 'data');
}

// ---------------------------------------------------------------------------

describe('POST /api/reports/queries/insights', () => {
  // @spec RPT-API-001
  it('serves overview, flow and brief to the reports.read roles and me to QAS and Operational Personnel, refusing every other pairing with 403', async () => {
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      for (const page of ['overview', 'flow', 'brief']) {
        const res = await insightsAs(roleKey, { page, preset: 'last_30_days' });
        expect(res.status, `${roleKey} ${page}: ${res.text}`).toBe(200);
        expect(res.body.data.page).toBe(page);
      }
      expectErrorEnvelope(await insightsAs(roleKey, { page: 'me', preset: 'last_30_days' }), { status: 403, code: 'FORBIDDEN', details: { action: 'reports.insights' } });
    }
    for (const roleKey of ['qas', 'ops_personnel']) {
      const me = await insightsAs(roleKey, { page: 'me', preset: 'last_30_days' });
      expect(me.status, `${roleKey} me: ${me.text}`).toBe(200);
      expect(me.body.data.page).toBe('me');
      for (const page of ['overview', 'flow', 'brief']) {
        expectErrorEnvelope(await insightsAs(roleKey, { page, preset: 'last_30_days' }), { status: 403, code: 'FORBIDDEN', details: { action: 'reports.insights' } });
      }
    }
  });

  // Insights page half of RPT-API-012 (the metric half is in query-endpoints.test.js).
  // @spec RPT-API-012
  it('refuses a page the role may not use with 403 FORBIDDEN, details.action reports.insights and the offending path page in fields', async () => {
    expectErrorEnvelope(await insightsAs('qas', { page: 'overview', preset: 'last_30_days' }), {
      status: 403,
      code: 'FORBIDDEN',
      fields: ['page'],
      details: { action: 'reports.insights' },
    });
    expectErrorEnvelope(await insightsAs('program_director', { page: 'me', preset: 'last_30_days' }), {
      status: 403,
      code: 'FORBIDDEN',
      fields: ['page'],
      details: { action: 'reports.insights' },
    });
  });

  // @spec RPT-API-001
  it('is a query: no Idempotency-Key needed and nothing written', async () => {
    const before = await server.storeState();
    expect((await insightsAs('program_director', { page: 'overview', preset: 'last_30_days' })).status).toBe(200);
    expect((await insightsAs('qas', { page: 'me', preset: 'last_30_days' })).status).toBe(200);
    const after = await server.storeState();
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.auditEvents).toEqual(before.auditEvents);
    expect(after.fileText).toBe(before.fileText);
  });

  // @spec RPT-API-001
  it('refuses an unknown page with 422 VALIDATION_FAILED naming the page', async () => {
    expectErrorEnvelope(await insightsAs('qa_lead', { page: 'everything', preset: 'last_30_days' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['page'] });
  });
});

describe('one bundle', () => {
  // @spec RPT-PAGE-002
  it('computes every tile and chart figure of every role page at one asOfIso, with the store epoch and revision', async () => {
    const pages = [...REPORT_READER_ROLE_KEYS.map((roleKey) => [roleKey, 'overview']), ['qas', 'me'], ['ops_personnel', 'me']];
    for (const [roleKey, page] of pages) {
      const { data, meta } = await bundleAs(roleKey, { page, preset: 'last_30_days' });
      expect(data.asOfIso).toBe(minuteOf(server.nowIso()));
      expect(meta).toMatchObject({ storeEpoch: server.repo.storeEpoch(), storeRev: server.repo.storeRev() });
      expect(Object.hasOwn(meta, 'nextChangeAtIso')).toBe(true);
      const figures = metricsIn(data);
      expect(figures.length, `${roleKey} ${page}`).toBeGreaterThan(0);
      for (const figure of figures) {
        if (figure.error) {
          expect(figure.error.code, `${roleKey} ${figure.key}`).toMatch(/^METRIC_(FAILED|RETIRED)$/);
          continue;
        }
        expect(figure.asOfIso, `${roleKey} ${page} ${figure.key}`).toBe(data.asOfIso);
      }
    }
  });

  // @spec RPT-PAGE-002
  it('embeds the Care Navigator overview rows the careNavigatorOverview query answers for the same filter', async () => {
    for (const roleKey of ['qa_lead', 'program_director', 'administrator']) {
      const filter = { preset: 'last_30_days' };
      const { data } = await bundleAs(roleKey, { page: 'overview', ...filter });
      const res = await server.queryAs(roleKey, 'careNavigatorOverview', filter);
      expect(res.status, res.text).toBe(200);
      expect(Array.isArray(data.careNavigatorOverview?.rows), roleKey).toBe(true);
      expect(data.careNavigatorOverview.rows).toEqual(res.body.data.rows);
    }
  });
});

describe('the period and program filter', () => {
  // @spec RPT-PAGE-003
  it('applies the period to every figure except work counts (as of asOfIso) and the ground-truth readiness figures (all time)', async () => {
    for (const roleKey of ['qa_lead', 'program_director']) {
      const whole = (await bundleAs(roleKey, { page: 'overview', ...SEEDED_PERIOD })).data;
      const september = (await bundleAs(roleKey, { page: 'overview', ...SEPTEMBER })).data;
      const sameFigure = (data, figure) => metricsIn(data).find((f) => f.key === figure.key && JSON.stringify(f.params) === JSON.stringify(figure.params));
      const expectOwnWindow = (figure) => {
        expect(figure.basis?.fromDate ?? null, `${roleKey} ${figure.key}`).toBeNull();
        expect(figure.basis?.toDate ?? null, `${roleKey} ${figure.key}`).toBeNull();
        const twin = sameFigure(whole, figure);
        expect(twin, `${roleKey} ${figure.key}`).toBeDefined();
        expect(twin.value, `${roleKey} ${figure.key} ignores the period`).toEqual(figure.value);
        expect(splitOf(twin)).toEqual(splitOf(figure));
      };
      // Tiles: the period applies to every tile but the work counts.
      let workCounts = 0;
      for (const figure of september.metrics.filter((f) => !f.error && !f.key.startsWith('groundtruth.'))) {
        if (figure.key.startsWith('queue.')) {
          expectOwnWindow(figure);
          workCounts += 1;
        } else {
          expect(figure.basis, `${roleKey} ${figure.key}`).toMatchObject({ fromDate: SEPTEMBER.fromDate, toDate: SEPTEMBER.toDate });
        }
      }
      expect(workCounts, roleKey).toBeGreaterThan(0);
      // Ground truth: all time, wherever the page places it.
      const truth = metricsIn(september).filter((f) => !f.error && f.key.startsWith('groundtruth.'));
      for (const figure of truth) expectOwnWindow(figure);
      if (roleKey === 'program_director') expect(truth.length).toBeGreaterThan(0);
    }
  });

  // @spec RPT-PAGE-003
  it('applies the period to every quality tile of the page, shrinking the counts of a shorter period', async () => {
    const whole = (await bundleAs('qa_lead', { page: 'overview', ...SEEDED_PERIOD })).data;
    const september = (await bundleAs('qa_lead', { page: 'overview', ...SEPTEMBER })).data;
    const meetsWhole = figureOf(whole, 'quality.meets_rate');
    const meetsSeptember = figureOf(september, 'quality.meets_rate');
    expect(meetsSeptember.denominator).toBeLessThan(meetsWhole.denominator);
    expect(meetsSeptember.basis).toMatchObject({ fromDate: SEPTEMBER.fromDate, toDate: SEPTEMBER.toDate });
  });

  // @spec RPT-PAGE-003
  it('computes the workflow status counts as of asOfIso whatever the period', async () => {
    const whole = (await bundleAs('qa_lead', { page: 'flow', ...SEEDED_PERIOD })).data;
    const september = (await bundleAs('qa_lead', { page: 'flow', ...SEPTEMBER })).data;
    const statusNow = (data) => metricsIn(data).filter((f) => f.key === 'flow.status_now' && !f.error);
    expect(statusNow(september).length).toBeGreaterThan(0);
    for (const figure of statusNow(september)) {
      const twin = statusNow(whole).find((f) => f.params?.status === figure.params?.status);
      expect(twin?.value, figure.params?.status).toEqual(figure.value);
    }
  });

  // @spec RPT-PAGE-003
  it('applies the program filter to every figure of the page, work counts and ground truth included', async () => {
    const { data } = await bundleAs('program_director', { page: 'overview', preset: 'last_30_days', programCodes: ['HAVEN'] });
    for (const figure of metricsIn(data).filter((f) => !f.error)) {
      expect(figure.basis?.programCodes, figure.key).toEqual(['HAVEN']);
    }
  });
});

describe('callouts drill down', () => {
  // @spec RPT-PAGE-004
  it('gives every tile figure a drill target whose rows reproduce it', async () => {
    const request = { page: 'overview', preset: 'last_30_days' };
    const body = await bundleAs('qa_lead', request);
    for (const figure of body.data.metrics.filter((f) => !f.error)) {
      expect(figure.drill?.key, figure.key).toBe(figure.key);
      expect(figure.drill.parts.length, figure.key).toBeGreaterThan(0);
      for (const part of figure.drill.parts) expect(typeof figure.drill.fingerprints[part], `${figure.key} ${part}`).toBe('string');
    }
    const critical = figureOf(body.data, 'queue.critical_open');
    const drill = await server.drillAllAs('qa_lead', drillBodyFor(body, critical, 'population', { request: { preset: request.preset } }));
    expect(drill.total).toBe(critical.value);
    expect(drill.metas[0].changedSinceFigure).toBe(false);
  });
});

describe('QAS My performance', () => {
  // @spec RPT-PAGE-005
  it('shows the QAS own drafts, returned work, Due Soon and Overdue, counted from the store at asOfIso', async () => {
    const qasId = await userIdOf('qas');
    const { data } = await bundleAs('qas', { page: 'me', preset: 'last_30_days' });
    const live = server.records('evaluations').filter((e) => !e.deleted && e.assignedQasUserId === qasId);
    expect(figureOf(data, 'queue.my_drafts').value).toBe(live.filter((e) => e.status === 'draft').length);
    expect(figureOf(data, 'queue.my_returned').value).toBe(live.filter((e) => e.status === 'returned').length);
    for (const key of ['queue.due_soon', 'queue.overdue']) {
      const figure = figureOf(data, key);
      expect(figure.unit).toBe('count');
      expect(figure.comparison).toBeNull();
    }
  });

  // @spec RPT-PAGE-006
  it('shows both SLA rates over every QAS stage attempt whose ownership history names the QAS, whatever the visibility of its evaluation', async () => {
    const qasId = await userIdOf('qas');
    const { data } = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const own = storedAttempts(
      (attempt) => QAS_STAGES.includes(attempt.stageType) && (attempt.ownershipHistory ?? []).some((e) => e.ownerUserId === qasId) && inPeriod(attemptDateKey(attempt), SEEDED_PERIOD),
    );
    expect(own.length).toBeGreaterThan(0);
    const expected = bothRates(own, data.asOfIso);
    expect(pair(figureOf(data, 'sla.finalized_compliance'))).toEqual(expected.finalized);
    expect(pair(figureOf(data, 'sla.compliance_incl_open'))).toEqual(expected.includingOpen);
  });

  // @spec RPT-PAGE-007
  it('shows the return rate of review decisions on evaluations the QAS authored', async () => {
    const qasId = await userIdOf('qas');
    const { data } = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const decisions = server
      .records('evaluations')
      .filter((e) => !e.deleted && e.qasUserId === qasId)
      .flatMap((e) => e.reviewDecisions ?? [])
      .filter((d) => inPeriod(dateKey(d.decidedAtIso, PROGRAM_TIMEZONE), SEEDED_PERIOD));
    expect(decisions.length).toBeGreaterThan(0);
    const returned = decisions.filter((d) => d.decision === 'returned_for_rework').length;
    expect(pair(figureOf(data, 'review.return_rate'))).toEqual([returned, decisions.length]);
  });

  // @spec RPT-PAGE-008
  it('shows time to submit over the evaluations the QAS submitted', async () => {
    const qasId = await userIdOf('qas');
    const { data } = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const encounterKey = (e) => {
      const version = e.validation?.counted ? e.versions[e.validation.validatedVersionNumber - 1] : e.versions.at(-1);
      return version?.content?.encounterLocal?.slice(0, 10) ?? null;
    };
    const measured = server
      .records('evaluations')
      .filter((e) => !e.deleted && e.qasUserId === qasId && e.versions.length > 0 && e.timeToSubmitBusinessHours !== null)
      .filter((e) => encounterKey(e) && inPeriod(encounterKey(e), SEEDED_PERIOD));
    expect(measured.length).toBeGreaterThan(0);
    const figure = figureOf(data, 'submission.time_to_submit');
    expect(figure.n).toBe(measured.length);
    expect(figure.unit).toBe('hours');
  });

  // @spec RPT-PAGE-009, RPT-PAGE-021
  it('shows no program-wide queue and no Care Navigator or colleague comparison', async () => {
    const { data } = await bundleAs('qas', { page: 'me', ...SEEDED_PERIOD });
    const programWide = ['queue.awaiting_review', 'queue.awaiting_verification', 'queue.open_operations', 'queue.critical_open', 'queue.recurrence_active', 'queue.recurrence_routed'];
    for (const figure of metricsIn(data)) {
      expect(programWide, figure.key).not.toContain(figure.key);
      expect(figure.key.startsWith('ops.'), figure.key).toBe(false);
    }
    expect(data.careNavigatorOverview ?? null).toBeNull();
    expect(data.teamBoard ?? null).toBeNull();
    expect(Object.keys(data.charts ?? {})).not.toEqual(expect.arrayContaining(['rubric_heatmap']));
    expectNoCareNavigatorComparison(data, 'qas me');
  });
});

describe('Operational Personnel My performance', () => {
  // @spec RPT-PAGE-010
  it('shows the own coaching queue split New and Returned to me, own Due Soon and Overdue, and the ops figures for the actor', async () => {
    const opsId = await userIdOf('ops_personnel');
    const { data } = await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD });
    const coaching = figureOf(data, 'queue.my_coaching');
    expect(Object.keys(splitOf(coaching)).sort()).toEqual(['new', 'returned_to_me']);
    expect(coaching.value).toBe(server.records('evaluations').filter((e) => !e.deleted && e.status === 'assigned_ops' && e.assignedOpsUserId === opsId).length);
    figureOf(data, 'queue.due_soon');
    figureOf(data, 'queue.overdue');
    for (const key of ['ops.awaiting_verification', 'ops.first_pass_acceptance', 'ops.returns']) figureOf(data, key, { opsUserId: opsId });

    const visible = (e) => !e.deleted && (e.assignedOpsUserId === opsId || (e.status === 'closed' && e.closure?.kind === 'coaching_accepted' && e.coachingResponse?.submittedByUserId === opsId));
    const awaiting = server.records('evaluations').filter((e) => visible(e) && e.status === 'coaching_delivered' && e.coachingResponse?.submittedByUserId === opsId);
    expect(figureOf(data, 'ops.awaiting_verification', { opsUserId: opsId }).value).toBe(awaiting.length);
  });

  // @spec IAM-VIS-033
  it('counts an evaluation while the actor holds it, and no longer once it is only in their assignment history', async () => {
    // Own server: the reassignment below must not reach the shared store the other tests compare.
    const own = await startRptServer();
    const opsId = (await own.sessionFor('ops_personnel')).user.id;
    const body = { page: 'me', ...SEEDED_PERIOD };
    const returnedBy = (e) => (e.coachingHistory ?? []).some((h) => h.endedKind === 'returned_to_operations' && h.submittedByUserId === opsId);
    const held = own.records('evaluations').filter((e) => !e.deleted && e.assignedOpsUserId === opsId);
    const candidate = held.find(returnedBy) ?? held.find((e) => e.status === 'coaching_delivered' && e.coachingResponse?.submittedByUserId === opsId);
    expect(candidate, 'the seed holds an evaluation the actor holds with coaching events by them').toBeDefined();
    const key = returnedBy(candidate) ? 'ops.returns' : 'ops.awaiting_verification';

    // The candidate's share of the figure: its return rounds by the actor, or itself awaiting verification.
    const share = key === 'ops.returns' ? candidate.coachingHistory.filter((h) => h.endedKind === 'returned_to_operations' && h.submittedByUserId === opsId).length : 1;
    const valueNow = async () => {
      const res = await own.queryAs('ops_personnel', 'insights', body);
      expect(res.status).toBe(200);
      return figureOf(res.body.data, key, { opsUserId: opsId }).value;
    };
    const before = await valueNow();
    expect(before).toBeGreaterThanOrEqual(share);

    // Another Operational Personnel user now holds it: the actor keeps it only in opsAssigneeUserIds.
    // A system transaction that is not a job: DATA-JOB-038 refuses job writes to evaluations.
    await own.repo.transact(async (tx) => {
      const opsUser = tx.get('users', opsId);
      const otherId = await tx.allocateId('USR');
      await tx.insert('users', { ...structuredClone(opsUser), id: otherId, version: 1, name: 'Test Second Ops', email: `second-ops-${otherId.toLowerCase()}@example.test` });
      const current = tx.get('evaluations', candidate.id);
      await tx.update('evaluations', candidate.id, {
        ...structuredClone(current),
        assignedOpsUserId: otherId,
        assignedOpsNameSnapshot: 'Test Second Ops',
        opsAssigneeUserIds: [...current.opsAssigneeUserIds, otherId],
      });
      await tx.appendAudit({ action: 'evaluation.ops_reassigned', entityType: 'evaluation', entityId: candidate.id, programCode: current.programCode, details: {} });
    }, { source: 'system', actor: { system: true, jobName: null }, requestId: null });
    const stored = own.records('evaluations').find((e) => e.id === candidate.id);
    expect(stored.opsAssigneeUserIds).toContain(opsId);
    expect(stored.assignedOpsUserId).not.toBe(opsId);

    expect(await valueNow()).toBe(before - share);
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec RPT-PAGE-010
  it('shows both coaching SLA rates over every ops_coaching attempt the actor owned at completion, whatever the visibility of its evaluation', async () => {
    const opsId = await userIdOf('ops_personnel');
    const { data } = await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD });
    const owned = storedAttempts((attempt) => attempt.stageType === 'ops_coaching' && ownerAtCompletion(attempt) === opsId && inPeriod(attemptDateKey(attempt), SEEDED_PERIOD));
    expect(owned.length).toBeGreaterThan(0);
    const expected = bothRates(owned, data.asOfIso);
    expect(pair(figureOf(data, 'ops.coaching_compliance', { opsUserId: opsId, rate: 'finalized' }))).toEqual(expected.finalized);
    expect(pair(figureOf(data, 'ops.coaching_compliance', { opsUserId: opsId, rate: 'including_open' }))).toEqual(expected.includingOpen);
  });

  // @spec RPT-PAGE-021
  it('shows Operational Personnel no Care Navigator comparison', async () => {
    const { data } = await bundleAs('ops_personnel', { page: 'me', ...SEEDED_PERIOD });
    expect(data.careNavigatorOverview ?? null).toBeNull();
    expectNoCareNavigatorComparison(data, 'ops_personnel me');
  });
});

describe('QA Lead Overview', () => {
  let data;
  beforeAll(async () => {
    ({ data } = await bundleAs('qa_lead', { page: 'overview', preset: 'last_30_days' }));
  });

  // @spec RPT-PAGE-011
  it('shows in row 1 the review and verification queues split by live state, Critical open and active recurrence, in that order', async () => {
    for (const key of ['queue.awaiting_review', 'queue.awaiting_verification']) {
      const split = splitOf(figureOf(data, key));
      expect(Object.keys(split), key).toEqual(LIVE_STATE_KEYS);
      expect(Object.values(split).reduce((a, b) => a + b, 0)).toBe(figureOf(data, key).value);
    }
    figureOf(data, 'queue.critical_open');
    figureOf(data, 'queue.recurrence_active');
    const keys = tileKeys(data);
    const row1 = ['queue.awaiting_review', 'queue.awaiting_verification', 'queue.critical_open', 'queue.recurrence_active'].map((k) => keys.indexOf(k));
    expect(row1).toEqual([...row1].sort((a, b) => a - b));
  });

  // @spec RPT-PAGE-012
  it('shows in row 2 the queue aging histogram and the SLA by stage chart with both rates of every stage', async () => {
    expect(metricsIn(data.charts.queue_aging).some((f) => f.key === 'sla.queue_aging')).toBe(true);
    const stageFigures = metricsIn(data.charts.sla_by_stage).filter((f) => f.key === 'sla.stage_compliance');
    for (const stageType of ['qas_submission', 'qa_lead_review', 'qas_rework', 'ops_coaching', 'qa_lead_verification']) {
      const rates = stageFigures.filter((f) => f.params.stageType === stageType).map((f) => f.params.rate).sort();
      expect(rates, stageType).toEqual(['finalized', 'including_open']);
    }
  });

  // @spec RPT-PAGE-013
  it('shows in row 3 the quality and review KPIs, each with a delta and each rate with "x of y", and the awaiting validation count', async () => {
    for (const key of ['quality.avg_score', 'quality.meets_rate', 'review.escalation_rate', 'coaching.first_pass_acceptance']) {
      const figure = figureOf(data, key);
      expect(figure.comparison, `${key} carries its comparison`).not.toBeNull();
      expect(Object.hasOwn(figure.comparison, 'delta')).toBe(true);
      if (figure.unit === 'rate') expect(figure.display, key).toMatch(/\(\d+ of \d+/);
    }
    figureOf(data, 'quality.awaiting_validation');
  });

  // @spec RPT-PAGE-014
  it('shows in row 4 the score trend and the recurrence tiers, and in row 5 the Care Navigator overview', async () => {
    expect(metricsIn(data.charts.score_trend).some((f) => f.key === 'quality.avg_score')).toBe(true);
    expect(metricsIn(data.charts.recurrence_tiers).some((f) => f.key === 'recur.active_by_tier')).toBe(true);
    expect(Array.isArray(data.careNavigatorOverview.rows)).toBe(true);
    expect(data.careNavigatorOverview.rows.length).toBeGreaterThan(0);
  });
});

describe('Operational Lead Overview', () => {
  let data;
  beforeAll(async () => {
    ({ data } = await bundleAs('ops_lead', { page: 'overview', ...SEEDED_PERIOD }));
  });

  // @spec RPT-PAGE-015
  it('shows a team board with one row per Operational Personnel user in scope, in name order, carrying the ops figures', async () => {
    const holdsOpenWork = (u) => server.records('evaluations').some((e) => !e.deleted && e.status === 'assigned_ops' && e.assignedOpsUserId === u.id);
    const team = server
      .records('users')
      .filter((u) => u.role === 'ops_personnel' && (u.programCodes ?? []).includes('HAVEN') && (u.status === 'active' || holdsOpenWork(u)));
    const rows = data.teamBoard.rows;
    expect(rows.map((r) => r.userId).sort()).toEqual(team.map((u) => u.id).sort());
    const names = rows.map((r) => r.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    for (const row of rows) {
      const keys = metricsIn(row).filter((f) => f.params?.opsUserId === row.userId).map((f) => f.key);
      expect(keys, row.name).toEqual(expect.arrayContaining(['ops.open_coaching', 'ops.overdue', 'ops.awaiting_verification', 'ops.first_pass_acceptance', 'ops.returns', 'ops.coaching_compliance']));
    }
  });

  // @spec RPT-PAGE-016
  it('shows the Operations team load chart, both ops_coaching SLA rates and the routed cases tile', async () => {
    expect(metricsIn(data.charts.ops_team_load).some((f) => f.key === 'ops.open_coaching')).toBe(true);
    const all = storedAttempts((attempt) => attempt.stageType === 'ops_coaching' && attempt.programCode === 'HAVEN' && inPeriod(attemptDateKey(attempt), SEEDED_PERIOD));
    const expected = bothRates(all, data.asOfIso);
    expect(pair(figureOf(data, 'sla.stage_compliance', { stageType: 'ops_coaching', rate: 'finalized' }))).toEqual(expected.finalized);
    expect(pair(figureOf(data, 'sla.stage_compliance', { stageType: 'ops_coaching', rate: 'including_open' }))).toEqual(expected.includingOpen);
    const routed = figureOf(data, 'queue.recurrence_routed');
    expect(routed.drill.parts).toEqual(['population']);
  });
});

describe('Program Director and Administrator Overview', () => {
  const ROW_1 = ['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'sla.compliance_incl_open'];
  let director;
  let admin;
  beforeAll(async () => {
    director = (await bundleAs('program_director', { page: 'overview', preset: 'last_30_days' })).data;
    admin = (await bundleAs('administrator', { page: 'overview', preset: 'last_30_days' })).data;
  });

  // @spec RPT-PAGE-017
  it('shows in row 1 the quality and SLA KPIs with deltas, finalized beside including open, Critical open with no delta, and awaiting validation', async () => {
    for (const key of ROW_1) expect(figureOf(director, key).comparison, key).not.toBeNull();
    const keys = tileKeys(director);
    expect(keys.indexOf('sla.compliance_incl_open')).toBe(keys.indexOf('sla.finalized_compliance') + 1);
    expect(figureOf(director, 'queue.critical_open').comparison).toBeNull();
    figureOf(director, 'quality.awaiting_validation');
  });

  // @spec RPT-PAGE-018
  it('shows in row 2 the score trend and the classification mix', async () => {
    expect(metricsIn(director.charts.score_trend).some((f) => f.key === 'quality.avg_score')).toBe(true);
    expect(metricsIn(director.charts.classification_mix).some((f) => f.key === 'quality.classification_mix')).toBe(true);
  });

  // @spec RPT-PAGE-019
  it('shows in row 3 the rubric heatmap, and in row 4 the Care Navigator overview, the recurrence tiers and the routed cases tile', async () => {
    expect(metricsIn(director.charts.rubric_heatmap).some((f) => f.key === 'rubric.care_navigator_avg_rating')).toBe(true);
    expect(Array.isArray(director.careNavigatorOverview.rows)).toBe(true);
    expect(metricsIn(director.charts.recurrence_tiers).some((f) => f.key === 'recur.active_by_tier')).toBe(true);
    figureOf(director, 'queue.recurrence_routed');
  });

  // @spec RPT-CHART-039
  it('orders the rubric heatmap columns by rubric code in natural order, so L2 comes before L10', async () => {
    const codes = director.charts.rubric_heatmap.columns.map((column) => column.rubricCode);
    expect(codes, 'the seed rates rubrics L1 to L10').toContain('L10');
    const natural = [...codes].sort((a, b) => {
      const [, pa, na] = /^(\D*)(\d*)$/.exec(a);
      const [, pb, nb] = /^(\D*)(\d*)$/.exec(b);
      return pa === pb ? Number(na) - Number(nb) : pa < pb ? -1 : 1;
    });
    expect(codes).toEqual(natural);
    expect(codes.indexOf('L2')).toBeLessThan(codes.indexOf('L10'));
  });

  // @spec RPT-PAGE-026
  it('shows in row 0 the leadership summary strip and in row 5 the ground-truth readiness figures', async () => {
    for (const data of [director, admin]) {
      expect(typeof data.summaryStrip?.bottomLine).toBe('string');
      for (const key of ['groundtruth.evaluations', 'groundtruth.evidence_coverage', 'groundtruth.rated_share', 'groundtruth.critical_failure_examples']) {
        expect(metricsIn(data).some((f) => f.key === key && !f.error), `${data.page} ${key}`).toBe(true);
      }
    }
  });

  // @spec RPT-PAGE-020
  it('gives the Administrator the Program Director layout across all programs', async () => {
    expect(tileKeys(admin)).toEqual(tileKeys(director));
    expect(Object.keys(admin.charts).sort()).toEqual(Object.keys(director.charts).sort());
    expect(Array.isArray(admin.careNavigatorOverview.rows)).toBe(true);
    const programs = server.records('programs').map((p) => p.id).sort();
    for (const figure of metricsIn(admin).filter((f) => !f.error && f.basis?.programCodes)) {
      expect([...figure.basis.programCodes].sort(), figure.key).toEqual(programs);
    }
  });
});

describe('work counts on the Insights page', () => {
  // The work counts the Insights page table lists for each role (reporting design, Insights Pages and Work Counts).
  const LISTED = Object.freeze({
    qas: ['queue.my_drafts', 'queue.my_returned', 'queue.due_soon', 'queue.overdue'],
    ops_personnel: ['queue.my_coaching', 'queue.due_soon', 'queue.overdue'],
    qa_lead: ['queue.awaiting_review', 'queue.awaiting_verification', 'queue.critical_open', 'queue.recurrence_active'],
    ops_lead: ['queue.recurrence_routed'],
    program_director: ['queue.critical_open', 'queue.recurrence_routed'],
    administrator: ['queue.critical_open', 'queue.recurrence_routed'],
  });

  // @spec RPT-PAGE-001
  it('shows every work count the page table lists for the role among its Insights tiles, each a work count the role may request', async () => {
    for (const [roleKey, keys] of Object.entries(LISTED)) {
      const page = ['qas', 'ops_personnel'].includes(roleKey) ? 'me' : 'overview';
      const { data } = await bundleAs(roleKey, { page, preset: 'last_30_days' });
      const tiles = tileKeys(data);
      for (const key of keys) {
        expect(tiles, `${roleKey} ${key}`).toContain(key);
        const figure = figureOf(data, key);
        expect(figure.error ?? null, `${roleKey} ${key}`).toBeNull();
        expect(figure.comparison, `${roleKey} ${key} is a work count`).toBeNull();
      }
    }
  }, SEED_HOOK_TIMEOUT_MS);
});

describe('frozen clock', () => {
  // @spec RPT-SEED-005
  it('returns identical figures for every page on a second request and on a second server over the same seeded store', async () => {
    const pages = [
      ['program_director', 'overview'],
      ['qa_lead', 'overview'],
      ['ops_lead', 'overview'],
      ['administrator', 'overview'],
      ['qas', 'me'],
      ['ops_personnel', 'me'],
      ['qa_lead', 'flow'],
      ['ops_lead', 'flow'],
      ['program_director', 'brief'],
      ['administrator', 'brief'],
    ];
    const second = await startRptServer();
    for (const [roleKey, page] of pages) {
      const body = { page, preset: 'last_30_days' };
      const first = (await bundleAs(roleKey, body)).data;
      expect((await bundleAs(roleKey, body)).data, `${roleKey} ${page} again`).toEqual(first);
      expect((await bundleAs(roleKey, body, second)).data, `${roleKey} ${page} on a second server`).toEqual(first);
    }
    // The other Insights page queries: the SLA compliance view and the Care Navigator overview.
    for (const [roleKey, name, query] of [
      ['qa_lead', 'slaAttempts', { preset: 'last_30_days' }],
      ['program_director', 'slaAttempts', { preset: 'last_30_days' }],
      ['program_director', 'careNavigatorOverview', { preset: 'last_30_days' }],
    ]) {
      const read = async (srv) => {
        const res = await srv.queryAs(roleKey, name, query);
        expect(res.status, `${roleKey} ${name}`).toBe(200);
        return res.body.data;
      };
      const first = await read(server);
      expect(await read(server), `${roleKey} ${name} again`).toEqual(first);
      expect(await read(second), `${roleKey} ${name} on a second server`).toEqual(first);
    }
    // The Insights drill page (#/insights/drill) reads the drill-down query: the same rows and total again and on a second server.
    const overview = await bundleAs('qa_lead', { page: 'overview', preset: 'last_30_days' });
    const figure = metricsIn(overview.data).find((f) => !f.error && f.value > 0 && f.drill?.parts.includes('population'));
    expect(figure, 'a tile figure with rows to drill into').toBeDefined();
    const drillBody = drillBodyFor(overview, figure, 'population', { request: { preset: 'last_30_days' } });
    const drill = await server.drillAllAs('qa_lead', drillBody);
    expect(drill.rows.length, `${figure.key} drill rows`).toBeGreaterThan(0);
    const again = await server.drillAllAs('qa_lead', drillBody);
    expect({ rows: again.rows, total: again.total }, `${figure.key} drill again`).toEqual({ rows: drill.rows, total: drill.total });
    const elsewhere = await second.drillAllAs('qa_lead', drillBody);
    expect({ rows: elsewhere.rows, total: elsewhere.total }, `${figure.key} drill on a second server`).toEqual({ rows: drill.rows, total: drill.total });
  }, SEED_HOOK_TIMEOUT_MS);
});

describe('the resolved period in every result', () => {
  // Contract fixed here: every reporting result carries `data.period`, the
  // resolved `{ preset, fromDate, toDate, timezone }` of resolvePeriod in the
  // viewer zone (settings.organization.timezone, decision G20), at the
  // result's asOfIso.
  // @spec RPT-PERIOD-018
  it('returns the resolved date keys and the anchoring time zone with every Insights page and metrics result', async () => {
    const timezone = server.repo.get('settings', 'settings').organization.timezone;
    for (const [roleKey, page, preset] of [
      ['qa_lead', 'overview', 'last_30_days'],
      ['program_director', 'flow', 'current_month'],
      ['program_director', 'brief', 'previous_week'],
      ['qas', 'me', 'last_7_days'],
    ]) {
      const { data } = await bundleAs(roleKey, { page, preset });
      expect(data.period, `${roleKey} ${page}`).toEqual(resolvePeriod(preset, { asOfIso: data.asOfIso, timezone }));
    }
    const custom = (await bundleAs('qa_lead', { page: 'overview', ...SEPTEMBER })).data;
    expect(custom.period).toEqual({ preset: 'custom', ...SEPTEMBER, timezone });

    const figures = await server.figuresAs('qa_lead', { metrics: [{ key: 'quality.evaluations', params: {} }], preset: 'last_30_days' });
    expect(figures.data.period).toEqual(resolvePeriod('last_30_days', { asOfIso: figures.data.asOfIso, timezone }));
  });
});

describe('the Insights payload carries no full MRN', () => {
  /** Whether `value` holds an `mrn` key at any depth. */
  const hasMrnKey = (value) => {
    if (Array.isArray(value)) return value.some(hasMrnKey);
    if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => k === 'mrn' || hasMrnKey(v));
    return false;
  };

  // @spec IAM-MRN-004
  it('returns every Insights page each role opens with no mrn field and none of the stored full MRNs', async () => {
    const mrns = new Set();
    for (const record of server.records('evaluations')) {
      for (const content of [record.content, ...(record.versions ?? []).map((version) => version.content)]) {
        if (content?.mrn) mrns.add(content.mrn);
      }
    }
    expect(mrns.size).toBeGreaterThan(0);

    let opened = 0;
    for (const roleKey of ['qas', 'ops_personnel', ...REPORT_READER_ROLE_KEYS]) {
      for (const page of ['overview', 'flow', 'brief', 'me']) {
        const res = await insightsAs(roleKey, { page, ...SEEDED_PERIOD });
        if (res.status === 403) continue;
        expect(res.status, `${roleKey} ${page}`).toBe(200);
        opened += 1;
        expect(hasMrnKey(res.body), `${roleKey} ${page} has an mrn field`).toBe(false);
        const text = JSON.stringify(res.body);
        const leaked = [...mrns].filter((mrn) => text.includes(mrn));
        expect(leaked, `${roleKey} ${page} carries a full MRN`).toEqual([]);
      }
    }
    expect(opened).toBeGreaterThan(0);
  }, SEED_HOOK_TIMEOUT_MS);
});
