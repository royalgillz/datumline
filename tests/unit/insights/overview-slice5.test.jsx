// The slice-5 rows of the Overview pages (sub-slice 5c, area A6): the QA Lead
// Overview row 6 (Why work is returned, Ratings changed in review by rubric,
// and Time to audit beside a review.return_rate tile), the Program Director
// and Administrator Overview row 5 (the ground-truth readiness panel, then
// the same two review charts and Time to audit beside the tile), and the
// Time to audit chart drawing the qa_lead_review stage the review decision
// panel now measures.
//
// Staged under tests/_pending/unit/insights/; the 5c pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts: the page table rows Overview (QA Lead) and
// Overview (Program Director); Active time (Time to audit): the stages whose
// form reports active time; Charts: the chart table rows of the three charts)
// and decisions G110 (the chart keys return_reasons and ratings_changed) and
// G116 (review.return_rate is the last entry of the QA Lead bundle's
// data.metrics; OVERVIEW_CHARTS.qa_lead adds return_reasons, ratings_changed
// and time_to_audit; the Time to audit stages add qa_lead_review in slice 5)
// of docs/research/slice5/decisions-5.md.
//
// The App is the black box, as in tests/unit/insights/InsightsPage.test.jsx
// and tests/unit/insights/TimeToAudit.test.jsx, whose harness this file
// repeats: fake timers at START_ISO, the fake API, the fake EventSource. The
// three charts and the return rate tile are computed through the real shared
// module (chartFor, rpt-domain-fixtures.js valueOf) over one world built with
// rpt-domain-fixtures.js; no figure is written by hand.
//
// DOM contract (as InsightsPage.test.jsx): tiles carry data-metric-key,
// charts data-chart-key, page sections data-section ("care-navigator-
// overview", "ground-truth"); each Time to audit panel is a
// [data-slot="chart-panel"] titled by an h3 with the stage label.
//
// Not covered here: the chart drawing (WhyWorkIsReturned.test.jsx,
// RatingsChanged.test.jsx), the bundle the server builds
// (tests/api/reports/insights-bundle-slice5.test.js), painted placement
// (tests/e2e/insights-slice5.spec.js).
//
// Vitest project 'ui' (jsdom). Test data only: every ID, MRN and name is made up.
import { act, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { SLA_STAGE_TYPES } from '../../../src/domain/constants.js';
import { chartFor } from '../../../src/domain/metrics.js';
import { ACTIVE_TIME_METHOD_KEY } from '../../../src/domain/workflow.js';
import { TimeToAudit } from '../../../src/insights/charts/TimeToAudit.jsx';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { STAGE_LABELS } from '../../../src/ui/labels.js';

import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import {
  actorOf,
  AS_OF_ISO,
  resultEntry,
  reviewDecision,
  rptAttempt,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  TIMEZONE,
  USERS,
  valueOf,
} from '../../helpers/server/rpt-domain-fixtures.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf } from '../../helpers/ui/work-item-fixtures.js';

const PERIOD = Object.freeze({ fromDate: '2026-09-01', toDate: '2026-09-30' });
const REQUEST = Object.freeze({ page: 'overview', preset: 'custom', ...PERIOD });
const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const INSIGHTS_PATH = '/api/reports/queries/insights';
/** The Time to audit default stages: every SLA stage, in stage order (every stage form reports active time from slice 6; reporting Code modules, G144). */
const STAGES = SLA_STAGE_TYPES;
const REVIEW_CHART_KEYS = Object.freeze(['return_reasons', 'ratings_changed']);

// ---------------------------------------------------------------------------
// The world: returns with codes, reworked cycles and measured attempts of the five stages

const noon = (date) => `${date}T16:00:00.000Z`;
let serial = 9500;
const next = () => (serial += 1);

function content(id, { l1 = 4, l2 = 4 } = {}) {
  return rptContent({
    mrn: `TST-${id.slice(3)}-0001`,
    encounterLocal: '2026-09-01T10:00',
    results: { L1: resultEntry(l1, { nameSnapshot: 'Greeting and verification' }), L2: resultEntry(l2, { nameSnapshot: 'Needs assessment' }) },
  });
}

function returned(decidedAtIso, codes, versionNumber = 1) {
  return { ...reviewDecision(next(), 'returned_for_rework', { versionNumber, decidedAtIso }), returnReasonCodes: codes.map(([code, labelSnapshot, target = null]) => ({ code, labelSnapshot, target })) };
}

function returns() {
  const evaluation = (id, decision) => rptEvaluation({ id, status: 'returned', versions: [content(id)], reviewDecisions: [decision] });
  return [
    evaluation('EV-921', returned(noon('2026-09-03'), [['rubric_ambiguous', 'Rubric ambiguous', 'L1'], ['flag_wrong_or_missing', 'Wrong or missing flag', null]])),
    evaluation('EV-922', returned(noon('2026-09-10'), [['rubric_ambiguous', 'Rubric ambiguous', 'L2']])),
    evaluation('EV-923', returned(noon('2026-09-20'), [['evidence_missing', 'Evidence missing', 'L2']])),
  ];
}

function cycles() {
  return [
    [3, 4, 2, 4],
    [4, 4, 3, 4],
    [4, 4, 5, 3],
    [5, 5, 4, 4],
    [2, 2, 4, 4],
    [3, 3, 4, 4],
  ].map(([s1, v1, s2, v2], i) => {
    const id = `EV-${930 + i}`;
    const day = String(2 + i).padStart(2, '0');
    return rptEvaluation({
      id,
      status: 'assigned_ops',
      versions: [rptVersion(1, { content: content(id, { l1: s1, l2: s2 }) }), rptVersion(2, { content: content(id, { l1: v1, l2: v2 }), reasonKey: 'rework_resubmitted' })],
      reviewDecisions: [returned(noon(`2026-09-${day}`), [['rating_too_low', 'Rating too low', 'L1']]), reviewDecision(next(), 'assigned_to_operations', { versionNumber: 2, decidedAtIso: `2026-09-${day}T18:00:00.000Z` })],
    });
  });
}

/** Measured attempts of each stage over three September weeks, the QA Lead review minutes the largest. */
function measured() {
  const out = [];
  let n = 600;
  const add = (stageType, userId, day, minutes) => {
    n += 1;
    const attempt = rptAttempt({ n, stageType, owners: [userId], startedAtIso: `2026-09-${day}T13:00:00.000Z`, closedAtIso: `2026-09-${day}T18:00:00.000Z` });
    const activeTime = [
      {
        attemptId: attempt.id,
        stageType,
        userId,
        activeSeconds: minutes * 60,
        reportCount: 1,
        firstReportedAtIso: attempt.startedAtIso,
        lastReportedAtIso: attempt.closedAtIso,
        methodKey: ACTIVE_TIME_METHOD_KEY,
        source: 'client',
      },
    ];
    out.push({ ...rptEvaluation({ id: `EV-${1600 + n}`, status: 'submitted', slaAttempts: [attempt] }), activeTime });
  };
  for (const day of ['08', '15', '22']) {
    add('qas_submission', USERS.qas.id, day, 20);
    add('qas_rework', USERS.qas.id, String(Number(day) + 1).padStart(2, '0'), 35);
    add('qa_lead_review', USERS.qaLead.id, String(Number(day) + 2).padStart(2, '0'), 70);
    add('ops_coaching', USERS.opsA.id, String(Number(day) + 3).padStart(2, '0'), 45);
    add('qa_lead_verification', USERS.qaLead.id, String(Number(day) + 4).padStart(2, '0'), 25);
  }
  return out;
}

const world = () => snapshotOf({ evaluations: [...returns(), ...cycles(), ...measured()] });

const chartOf = (key, snapshot, actor) => chartFor(key, REQUEST, snapshot, actor, AT);

// ---------------------------------------------------------------------------
// Time to audit with the review stage

const panelsOf = (figure) => [...figure.querySelectorAll('[data-slot="chart-panel"]')];
const yTicksOf = (panel) => [...panel.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((tick) => tick.textContent.trim());

describe('the Time to audit chart in slice 5', () => {
  const BOX = Object.freeze({ width: 640, height: 320, top: 0, left: 0, right: 640, bottom: 320, x: 0, y: 0 });

  class FixedResizeObserver {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target) {
      this.callback([{ target, contentRect: BOX, borderBoxSize: [{ inlineSize: BOX.width, blockSize: BOX.height }] }], this);
    }
    unobserve() {}
    disconnect() {}
  }

  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', FixedResizeObserver);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...BOX, toJSON: () => BOX });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(BOX.width);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(BOX.height);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(BOX.width);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(BOX.height);
    window.history.replaceState(null, '', '/#/insights');
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // @spec RPT-EFFORT-011
  it('draws one line panel per SLA stage in stage order, QA Lead Review after the two QAS stages, on one shared minutes axis', () => {
    const chart = chartOf('time_to_audit', world(), actorOf('admin'));
    expect(chart.stages).toEqual([...STAGES]);
    render(
      <HashRouterProvider>
        <TimeToAudit chart={chart} />
      </HashRouterProvider>,
    );
    const figure = screen.getAllByRole('figure')[0];
    const panels = panelsOf(figure);
    expect(panels.map((panel) => textOf(panel.querySelector('h3')))).toEqual(STAGES.map((stage) => STAGE_LABELS[stage]));
    for (const panel of panels) expect(panel.querySelectorAll('.recharts-line')).toHaveLength(1);

    // The review panel's 70 minutes set the axis every panel shares.
    const ticks = panels.map(yTicksOf);
    expect(ticks[0].length).toBeGreaterThan(1);
    for (let i = 1; i < STAGES.length; i += 1) expect(ticks[i], STAGES[i]).toEqual(ticks[0]);
    expect(Number(ticks[0].at(-1))).toBeGreaterThanOrEqual(70);
  });
});

// ---------------------------------------------------------------------------
// The pages: the App at #/insights over the fake API

// Row 3 KPIs over the page period (the as-of work counts are left out: they take no period).
const QA_LEAD_TILE_KEYS = Object.freeze(['quality.avg_score', 'quality.meets_rate']);
const DIRECTOR_TILE_KEYS = Object.freeze(['quality.avg_score', 'quality.meets_rate']);
const GROUND_TRUTH_KEYS = Object.freeze(['groundtruth.evaluations', 'groundtruth.evidence_coverage', 'groundtruth.rated_share', 'groundtruth.critical_failure_examples']);
const empty = (...keys) => Object.fromEntries(keys.map((key) => [key, { key, figures: [] }]));

function figureOf(key, snapshot, actor) {
  return valueOf(key, snapshot, actor, { period: { preset: 'custom', ...PERIOD } });
}

/** The bundle `data` of a role's Overview: the slice-5 charts and the return rate tile from the shared module. */
function bundleFor(role) {
  const snapshot = world();
  const base = { page: 'overview', asOfIso: START_ISO, period: { preset: 'custom', ...PERIOD, timezone: TIMEZONE } };
  const actor = role === 'qa_lead' ? actorOf('qaLead') : actorOf(role === 'program_director' ? 'director' : 'admin');
  const slice5Charts = Object.fromEntries([...REVIEW_CHART_KEYS, 'time_to_audit'].map((key) => [key, chartOf(key, snapshot, actor)]));
  if (role === 'qa_lead') {
    return {
      ...base,
      // review.return_rate is the last entry of data.metrics (G116).
      metrics: [...QA_LEAD_TILE_KEYS.map((key) => figureOf(key, snapshot, actor)), figureOf('review.return_rate', snapshot, actor)],
      charts: { ...empty('queue_aging', 'sla_by_stage', 'score_trend', 'recurrence_tiers'), ...slice5Charts },
      careNavigatorOverview: { rows: [] },
    };
  }
  return {
    ...base,
    metrics: [...DIRECTOR_TILE_KEYS.map((key) => figureOf(key, snapshot, actor)), figureOf('review.return_rate', snapshot, actor)],
    charts: { ...empty('score_trend', 'classification_mix', 'rubric_heatmap', 'recurrence_tiers'), ...slice5Charts },
    careNavigatorOverview: { rows: [] },
    groundTruth: { title: 'Validated evaluations ready as AI ground truth', metrics: GROUND_TRUTH_KEYS.map((key) => valueOf(key, snapshot, actor)) },
  };
}

let current = null;

/** Render the App signed in as `role` at #/insights under fake timers at START_ISO, the insights route answering bundleFor(role). */
async function openInsights(role) {
  useBootClock();
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  const data = bundleFor(role);
  fake.on('POST', INSIGHTS_PATH, reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: '#/insights' });
  await settle(40);
  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }
  current.view = view;
  return { view, fake, data };
}

function closeInsights() {
  current?.view?.unmount();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

const main = () => document.getElementById('main-content');
const tiles = (key) => [...(main()?.querySelectorAll(`[data-metric-key="${key}"]`) ?? [])];
const chartSlot = (key) => main()?.querySelector(`[data-chart-key="${key}"]`) ?? null;
const section = (name) => main()?.querySelector(`[data-section="${name}"]`) ?? null;
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const squash = (text) => String(text ?? '').replace(/\s+/g, '');

/** The nearest element holding both `a` and `b`. */
function commonAncestor(a, b) {
  let node = a.parentElement;
  while (node && !node.contains(b)) node = node.parentElement;
  return node;
}

/** The review charts in page order with Time to audit, each titled from its chart object, and the return rate tile beside Time to audit. */
function expectReviewRow(data, after) {
  const [reasons, ratings, audit] = [...REVIEW_CHART_KEYS, 'time_to_audit'].map(chartSlot);
  expect(reasons, 'the Why work is returned chart').not.toBeNull();
  expect(ratings, 'the Ratings changed in review chart').not.toBeNull();
  expect(audit, 'the Time to audit chart').not.toBeNull();
  expect(before(after, reasons), 'the review charts follow the row before them').toBe(true);
  expect(before(reasons, ratings)).toBe(true);
  expect(before(ratings, audit)).toBe(true);
  for (const key of REVIEW_CHART_KEYS) {
    const chart = data.charts[key];
    expect(textOf(chartSlot(key).querySelector('h2')), key).toBe(chart.headline ?? chart.name);
  }
  expect(textOf(reasons)).toContain(data.charts.return_reasons.subtitle);
  expect(textOf(ratings)).toContain(data.charts.ratings_changed.subtitle);

  // One review.return_rate tile, after the row before, beside Time to audit and no other chart.
  const returnTiles = tiles('review.return_rate');
  expect(returnTiles).toHaveLength(1);
  const [tile] = returnTiles;
  expect(before(after, tile)).toBe(true);
  const figure = data.metrics.at(-1);
  expect(figure.key).toBe('review.return_rate');
  expect(squash(textOf(tile))).toContain(squash(figure.display));
  const pair = commonAncestor(audit, tile);
  expect(pair).not.toBeNull();
  expect([...pair.querySelectorAll('[data-chart-key]')].map((el) => el.getAttribute('data-chart-key'))).toEqual(['time_to_audit']);
  expect([...pair.querySelectorAll('[data-metric-key]')].map((el) => el.getAttribute('data-metric-key')).filter((key) => key !== 'review.return_rate' && !key.startsWith('groundtruth.') && !key.startsWith('effort.'))).toEqual([]);
}

describe('the slice-5 Overview rows', () => {
  beforeAll(async () => {
    installResizeObserverStub();
    // The first App import transforms the whole module graph, Recharts included, once.
    await import('../../../src/app/App.jsx');
  }, 60000);

  afterEach(() => {
    closeInsights();
  });

  // @spec RPT-PAGE-024
  it('shows the QA Lead Overview row 6: Why work is returned, Ratings changed in review and Time to audit beside a review.return_rate tile, after the Care Navigator overview', async () => {
    const { data } = await openInsights('qa_lead');
    const careNavigators = section('care-navigator-overview');
    expect(careNavigators).not.toBeNull();
    expect(before(chartSlot('recurrence_tiers'), careNavigators)).toBe(true);
    expectReviewRow(data, careNavigators);
    // The tile is not among the row 3 KPIs.
    expect(before(tiles('quality.meets_rate')[0], tiles('review.return_rate')[0])).toBe(true);
    expect(chartSlot('time_to_audit').querySelectorAll('[data-slot="chart-panel"]')).toHaveLength(STAGES.length);
  }, 30000);

  // @spec RPT-PAGE-026
  it.each(['program_director', 'administrator'])(
    'shows the %s Overview row 5: the ground-truth panel, then Why work is returned, Ratings changed in review and Time to audit beside a review.return_rate tile',
    async (role) => {
      const { data } = await openInsights(role);
      const groundTruth = section('ground-truth');
      expect(groundTruth).not.toBeNull();
      expect(before(section('care-navigator-overview'), groundTruth)).toBe(true);
      expect(before(chartSlot('recurrence_tiers'), groundTruth)).toBe(true);
      expectReviewRow(data, groundTruth);
    },
    30000,
  );
});
