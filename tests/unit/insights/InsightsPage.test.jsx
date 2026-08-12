// App-level tests for the Insights dashboard, src/insights/InsightsPage.jsx
// registered for #/insights in src/shell/RoutedPage.jsx (sub-slice 3e, area
// E3): My performance for QAS and Operational Personnel and the Overview of
// each lead role and the Administrator, the period and program filter in the
// route query, tiles that drill down, the view states (first load, refresh in
// flight, one metric failed, whole request failed, live updates paused, no
// data) and the refetch triggers (change refs, nextChangeAtIso, resync).
//
// Staged under tests/_pending/unit/insights/; the 3e pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts and its page table; View states;
// Computation and Delivery: the refetch rules), the shell-and-navigation
// design (the Overview and My performance item hosts the role dashboard; QAS and Operational Personnel
// see their own-work dashboard; the single paused banner with the route's
// "Figures as of" suffix) and decisions G24 (last_30_days and every program
// by default, filters in the route query as preset, fromDate, toDate and
// programCodes), G53 (QA Lead row 6 is slice 5; Administrator links to the
// #/admin/health and #/governance placeholders) and G54 (Care Navigator
// overview rows in the bundle, no second request) of
// docs/research/slice3/decisions-3.md.
//
// The App is the black box, as in tests/unit/work/MyWork.test.jsx: fake
// timers at START_ISO (Thursday 2026-10-08 12:00 EDT), the fake API, the fake
// EventSource. POST /api/reports/queries/insights answers bundles built below
// (bundleFor); the bundle contract is the one
// tests/api/reports/insights-bundle.test.js fixes:
//   `{ data: { page, asOfIso, period, metrics, charts, careNavigatorOverview?,
//   teamBoard?, summaryStrip?, groundTruth? }, meta: { storeEpoch, storeRev,
//   nextChangeAtIso } }`, `metrics` the page's tile figures (MetricValue or
//   MetricError) in page order, `charts` keyed by chart key. The minimal
//   chart, strip and ground-truth entries are built in one place each
//   (chartEntry, summaryStripEntry, groundTruthEntry) so a change of the
//   chart contract (area E2) or the strip contract (area E7) is made there.
//
// DOM contract the tests rely on:
//   - the page is in main#main-content; its h1 reads "My performance" (QAS,
//     Operational Personnel) or "Overview" (the reports.read roles);
//   - each tile's root carries data-metric-key="<catalog key>" and holds the
//     MetricCard link to #/insights/drill?<encodeDrillTarget(...)>; each chart's
//     root carries data-chart-key="<chart key>";
//   - page sections carry data-section: "filters" (the filter bar, a Select
//     named Period and a Combobox named Programs), "care-navigator-overview",
//     "team-board", "summary-strip", "ground-truth";
//   - the page's refresh announcement is a polite live region inside main.
//
// Not covered here: chart drawing (tests/unit/insights/insights-charts.test.jsx),
// the strip, workflow map and brief (area E7), the drill page (E4), painted
// sizes (tests/e2e/insights.spec.js).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { decodeDrillTarget, describeMetricValue } from '../../../src/domain/metrics.js';
import { SKELETON_TILE_COUNTS } from '../../../src/insights/skeletonCounts.js';
import { installPrimitiveDomShims } from '../helpers/primitives-part1.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { advance, createFakeApi, deferred, reply, replyError, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  resyncEvent,
  scriptLiveRoutes,
} from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf, ulidId } from '../../helpers/ui/work-item-fixtures.js';

const INSIGHTS_PATH = '/api/reports/queries/insights';
const METRICS_PATH = '/api/reports/queries/metrics';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const LEAD_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const OWN_ROLES = ['qas', 'ops_personnel'];
const LIVE_STATE_KEYS = ['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts'];
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });
const OPS_A = Object.freeze({ id: ulidId('USR', 61), name: 'Avery Fixture' });
const OPS_B = Object.freeze({ id: ulidId('USR', 62), name: 'Blake Fixture' });

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph, Recharts included,
  // which takes longer than one test's 5 s; it is paid once here.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// Bundle fixtures

const FINGERPRINT = '0123456789abcdef';

/**
 * A MetricValue of the reporting contract. Counts display their value, rates
 * "x% (n of d)", scores "v (n = n)"; `value: null` displays "No data".
 */
function mv(key, { params = {}, unit = 'count', value = 7, numerator, denominator, n, display, comparison = null, split, asOf = false, allTime = false } = {}) {
  const rate = unit === 'rate';
  const shown =
    display ??
    (value === null
      ? 'No data'
      : rate
        ? `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})`
        : unit === 'score'
          ? `${value} (n = ${n ?? 12})`
          : unit === 'hours'
            ? `${value}h (n = ${n ?? 12})`
            : String(value));
  const parts = rate ? ['numerator', 'denominator'] : ['population'];
  const figure = {
    key,
    params,
    unit,
    value: rate && value !== null ? numerator / denominator : value,
    n: n ?? (rate ? denominator : (value ?? 0)),
    display: shown,
    smallSample: false,
    excluded: {},
    comparison,
    basis: {
      population: 'evaluations',
      periodBasis: asOf || allTime ? null : 'encounter_date',
      fromDate: asOf || allTime ? null : PERIOD.fromDate,
      toDate: asOf || allTime ? null : PERIOD.toDate,
      programCodes: ['HAVEN'],
      timezoneRule: 'program',
    },
    timeDependent: asOf,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts, fingerprints: Object.fromEntries(parts.map((part) => [part, FINGERPRINT])) },
  };
  if (rate) Object.assign(figure, { numerator, denominator });
  if (split) figure.split = split;
  return figure;
}

const delta = (previousValue, d) => ({ previousValue, delta: d, previousN: 20, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed: null });
const count = (key, value, extra = {}) => mv(key, { value, asOf: true, ...extra });
const rateOf = (key, numerator, denominator, extra = {}) => mv(key, { unit: 'rate', numerator, denominator, ...extra });
const liveSplit = (total) => Object.fromEntries(LIVE_STATE_KEYS.map((k, i) => [k, i === 0 ? total : 0]));

/** A MetricError for `key`. */
function metricError(key, params = {}, requestId = 'req-metric-failed-7') {
  return { key, params, error: { code: 'METRIC_FAILED', message: 'This figure could not be computed.', details: { requestId } } };
}

/** The minimal chart entry: no buckets, so the chart shows its empty state. */
function chartEntry(key) {
  return { key, figures: [] };
}

function summaryStripEntry() {
  return { bottomLine: 'Last 30 days: average score 82.4 (down 2.1), 3 Critical evaluations open.', bullets: [], needsAttention: { items: [], more: 0, errors: [] } };
}

function groundTruthEntry() {
  return {
    title: '412 validated evaluations ready as AI ground truth',
    metrics: [
      mv('groundtruth.evaluations', { value: 412, allTime: true }),
      rateOf('groundtruth.evidence_coverage', 180, 195, { allTime: true }),
      rateOf('groundtruth.rated_share', 950, 1000, { allTime: true }),
      mv('groundtruth.critical_failure_examples', { value: 9, allTime: true }),
    ],
  };
}

function charts(...keys) {
  return Object.fromEntries(keys.map((key) => [key, chartEntry(key)]));
}

const QAS_TILES = () => [
  count('queue.my_drafts', 37),
  count('queue.my_returned', 2),
  count('queue.due_soon', 1),
  count('queue.overdue', 1),
  rateOf('sla.finalized_compliance', 28, 29),
  rateOf('sla.compliance_incl_open', 28, 32),
  rateOf('review.return_rate', 4, 22),
  mv('submission.time_to_submit', { unit: 'hours', value: 6.5, n: 22 }),
];

const OPS_TILES = (opsUserId) => [
  count('queue.my_coaching', 37, { split: { new: 30, returned_to_me: 7 } }),
  count('queue.due_soon', 1),
  count('queue.overdue', 0),
  count('ops.awaiting_verification', 3, { params: { opsUserId } }),
  rateOf('ops.first_pass_acceptance', 9, 10, { params: { opsUserId } }),
  mv('ops.returns', { value: 1, params: { opsUserId } }),
  rateOf('ops.coaching_compliance', 10, 11, { params: { opsUserId, rate: 'finalized' } }),
  rateOf('ops.coaching_compliance', 10, 12, { params: { opsUserId, rate: 'including_open' } }),
];

const QA_LEAD_TILES = () => [
  count('queue.awaiting_review', 6, { split: liveSplit(6) }),
  count('queue.awaiting_verification', 4, { split: liveSplit(4) }),
  count('queue.critical_open', 37),
  count('queue.recurrence_active', 5, { split: { formal_retraining: 5 } }),
  mv('quality.avg_score', { unit: 'score', value: 82.4, n: 49, comparison: delta(84.5, -2.1) }),
  rateOf('quality.meets_rate', 35, 49, { comparison: delta(0.7, 0.014) }),
  rateOf('review.escalation_rate', 7, 8, { comparison: delta(0.8, 0.075) }),
  rateOf('coaching.first_pass_acceptance', 9, 10, { comparison: delta(0.85, 0.05) }),
  count('quality.awaiting_validation', 6, { split: { awaiting_first_validation: 5, awaiting_revalidation: 1 } }),
];

/** The figures the leadership summary strip carries: no Program Director or Administrator tile repeats them (RPT-PAGE-017). */
const STRIP_KEYS = Object.freeze(['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'sla.compliance_incl_open', 'queue.critical_open']);

const DIRECTOR_TILES = () => [
  mv('quality.avg_score', { unit: 'score', value: 82.4, n: 49, comparison: delta(84.5, -2.1) }),
  rateOf('quality.meets_rate', 35, 49, { comparison: delta(0.7, 0.014) }),
  rateOf('sla.finalized_compliance', 28, 29, { comparison: delta(0.95, 0.016) }),
  rateOf('sla.compliance_incl_open', 28, 32, { comparison: delta(0.9, -0.025) }),
  count('queue.critical_open', 37),
  count('quality.awaiting_validation', 6, { split: { awaiting_first_validation: 5, awaiting_revalidation: 1 } }),
  count('queue.recurrence_routed', 2),
];

/** The bundle `data` a role's page receives for the request `body`. */
function bundleFor(role, body = {}) {
  const base = { page: body.page, asOfIso: START_ISO, period: { ...PERIOD, preset: body.preset ?? PERIOD.preset } };
  switch (role) {
    case 'qas':
      return { ...base, metrics: QAS_TILES(), charts: {} };
    case 'ops_personnel':
      return { ...base, metrics: OPS_TILES(authMeFor('ops_personnel').data.user.id), charts: {} };
    case 'qa_lead':
      return { ...base, metrics: QA_LEAD_TILES(), charts: charts('queue_aging', 'sla_by_stage', 'score_trend', 'recurrence_tiers'), careNavigatorOverview: { rows: [] } };
    case 'ops_lead':
      return {
        ...base,
        metrics: [
          rateOf('sla.stage_compliance', 10, 11, { params: { stageType: 'ops_coaching', rate: 'finalized' } }),
          rateOf('sla.stage_compliance', 10, 12, { params: { stageType: 'ops_coaching', rate: 'including_open' } }),
          count('queue.recurrence_routed', 2),
        ],
        charts: charts('ops_team_load'),
        teamBoard: {
          rows: [OPS_A, OPS_B].map((u, i) => ({
            userId: u.id,
            name: u.name,
            metrics: [
              count('ops.open_coaching', 4 + i, { params: { opsUserId: u.id } }),
              count('ops.overdue', i, { params: { opsUserId: u.id } }),
              count('ops.awaiting_verification', 2, { params: { opsUserId: u.id } }),
              rateOf('ops.first_pass_acceptance', 8, 9, { params: { opsUserId: u.id } }),
              mv('ops.returns', { value: 1, params: { opsUserId: u.id } }),
              rateOf('ops.coaching_compliance', 9, 10, { params: { opsUserId: u.id, rate: 'finalized' } }),
              rateOf('ops.coaching_compliance', 9, 11, { params: { opsUserId: u.id, rate: 'including_open' } }),
            ],
          })),
        },
      };
    case 'program_director':
    case 'administrator':
      return {
        ...base,
        metrics: DIRECTOR_TILES(),
        charts: charts('score_trend', 'classification_mix', 'rubric_heatmap', 'recurrence_tiers'),
        careNavigatorOverview: { rows: [] },
        summaryStrip: summaryStripEntry(),
        groundTruth: groundTruthEntry(),
      };
    default:
      throw new Error(`No bundle for role ${role}`);
  }
}

/** `data` with the tile of `key` replaced by `edit(tile)`. */
function withTile(data, key, edit) {
  return { ...data, metrics: data.metrics.map((figure) => (figure.key === key ? edit(figure) : figure)) };
}

// ---------------------------------------------------------------------------
// The App at #/insights

let current = null;

/**
 * Render the App signed in as `role` at `hash` under fake timers at
 * START_ISO. The insights route answers from `server`:
 *   server.data(body)          the next 200 bundle `data` for a request body;
 *   server.queue               responders taken first, in order;
 *   server.nextChangeAtIso     the next 200's meta.nextChangeAtIso.
 */
async function openInsights({ role, hash = '#/insights', first, data = (body) => bundleFor(role, body), nextChangeAtIso = null, directory } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const server = { data, queue: first ? [first] : [], nextChangeAtIso, storeRev: 42 };
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, directory ? bootstrapWithDirectory(authMe, directory) : bootstrapWithDirectory(authMe)) });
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
  fake.on('POST', INSIGHTS_PATH, (request) => {
    if (server.queue.length > 0) return server.queue.shift();
    return reply(200, { data: server.data(request.body ?? {}), meta: { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, nextChangeAtIso: server.nextChangeAtIso } });
  });
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash });
  await settle(40);

  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }

  async function emit(type, payload, options) {
    if (!source) throw new Error('The live stream is not open');
    await act(async () => {
      source.emit(type, payload, options);
    });
    await settle(10);
  }

  return {
    view,
    fake,
    server,
    authMe,
    insightsRequests: () => fake.requestsTo('POST', INSIGHTS_PATH),
    async emitChange(collection, id) {
      server.storeRev += 1;
      const { payload, id: eventId } = changeEvent(server.storeRev, [{ collection, id, version: 2, op: 'updated' }]);
      await emit('change', payload, { id: eventId });
    },
    async emitHeartbeat(atIso = new Date().toISOString()) {
      await emit('heartbeat', heartbeatEvent(atIso, { storeRev: server.storeRev }));
    },
    async emitResync() {
      await emit('resync', resyncEvent('buffer_exceeded', { storeRev: server.storeRev }));
    },
  };
}

/** Undo openInsights: the rendered App (when given), live globals, App globals and fake timers. */
function closeInsights(app) {
  app?.view.unmount();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

afterEach(() => {
  closeInsights();
});

// ---------------------------------------------------------------------------
// Reading the page

const main = () => document.getElementById('main-content');
const h1Text = () => textOf(main()?.querySelector('h1'));
const tiles = (key) => [...(main()?.querySelectorAll(`[data-metric-key="${key}"]`) ?? [])];
const tile = (key) => {
  const found = tiles(key);
  expect(found.length, `tile ${key}`).toBeGreaterThan(0);
  return found[0];
};
const chart = (key) => main()?.querySelector(`[data-chart-key="${key}"]`) ?? null;
const section = (name) => main()?.querySelector(`[data-section="${name}"]`) ?? null;
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const squash = (text) => String(text ?? '').replace(/\s+/g, '');

/** The element shows `display`, compared without whitespace (a card may split value and "(x of y)"). */
function expectShows(el, display) {
  expect(squash(el.textContent), display).toContain(squash(display));
}

/** The tile's text plus the text of every element its descendants name in aria-describedby. */
function describedText(el) {
  const ids = [el, ...el.querySelectorAll('[aria-describedby]')].flatMap((node) => (node.getAttribute('aria-describedby') ?? '').split(/\s+/)).filter(Boolean);
  return [textOf(el), ...ids.map((id) => textOf(document.getElementById(id)))].join(' ');
}

/** The decoded drill target of a tile's drill link. */
function drillTargetOf(el) {
  const link = el.querySelector('a[href^="#/insights/drill?"]') ?? (el.matches('a[href^="#/insights/drill?"]') ? el : null);
  expect(link, 'the tile links to the drill route').not.toBeNull();
  const { target, errors } = decodeDrillTarget(link.getAttribute('href').slice('#/insights/drill?'.length));
  expect(errors).toEqual({});
  return target;
}

/** Main's text without the filter bar and the h1, where dates and labels live. */
function figureText() {
  const clone = main().cloneNode(true);
  for (const el of clone.querySelectorAll('[data-section="filters"], h1')) el.remove();
  return textOf(clone);
}

/** Collects the distinct non-empty texts polite live regions inside main take after start. */
function collectPolite() {
  const seen = [];
  const last = new Map();
  const read = () => {
    for (const el of main().querySelectorAll('[aria-live="polite"], [role="status"]')) {
      const text = textOf(el);
      if (text && last.get(el) !== text) seen.push(text);
      last.set(el, text);
    }
  };
  read();
  seen.length = 0;
  const observer = new MutationObserver(read);
  observer.observe(main(), { subtree: true, childList: true, characterData: true, attributes: true });
  return () => {
    observer.disconnect();
    read();
    return seen;
  };
}

async function click(el) {
  await act(async () => {
    fireEvent.click(el);
  });
  await settle(10);
}

// ---------------------------------------------------------------------------

describe('which dashboard #/insights shows', () => {
  // @spec UI-NAV-MENU-011, RPT-PAGE-005, RPT-PAGE-006, RPT-PAGE-007, RPT-PAGE-008
  it('shows a QAS My performance with own drafts, returned work, Due Soon, Overdue, both SLA rates, return rate and time to submit', async () => {
    const app = await openInsights({ role: 'qas' });
    expect(app.insightsRequests().map((r) => r.body.page)).toEqual(['me']);
    expect(h1Text()).toMatch(/^My performance/);
    for (const figure of QAS_TILES()) expectShows(tile(figure.key), figure.display);
  });

  // @spec UI-NAV-MENU-011, RPT-PAGE-010
  it('shows Operational Personnel My performance with the coaching queue split New and Returned to me and the ops figures', async () => {
    const app = await openInsights({ role: 'ops_personnel' });
    expect(app.insightsRequests().map((r) => r.body.page)).toEqual(['me']);
    expect(h1Text()).toMatch(/^My performance/);
    const coaching = textOf(tile('queue.my_coaching'));
    expect(coaching).toMatch(/New\D*30|30\D*New/);
    expect(coaching).toMatch(/Returned to me\D*7|7\D*Returned to me/);
    for (const key of ['queue.due_soon', 'queue.overdue', 'ops.awaiting_verification', 'ops.first_pass_acceptance', 'ops.returns']) tile(key);
    expect(tiles('ops.coaching_compliance')).toHaveLength(2);
  });

  // @spec UI-NAV-MENU-011
  it('shows every reports.read role the Overview', async () => {
    for (const role of LEAD_ROLES) {
      const app = await openInsights({ role });
      expect(app.insightsRequests().map((r) => r.body.page), role).toEqual(['overview']);
      expect(h1Text(), role).toMatch(/^Overview/);
      closeInsights(app);
    }
    // Several signed-in Apps open in turn.
  }, 30000);

  // @spec RPT-PAGE-009, RPT-PAGE-021
  it('shows QAS and Operational Personnel no program-wide queue, no Care Navigator comparison and no colleague', async () => {
    for (const role of OWN_ROLES) {
      const app = await openInsights({ role });
      for (const key of ['queue.awaiting_review', 'queue.awaiting_verification', 'queue.critical_open', 'queue.recurrence_active', 'queue.recurrence_routed']) {
        expect(tiles(key), `${role} ${key}`).toHaveLength(0);
      }
      expect(section('care-navigator-overview'), role).toBeNull();
      expect(section('team-board'), role).toBeNull();
      expect(chart('rubric_heatmap'), role).toBeNull();
      expect(main().querySelector('a[href^="#/care-navigators"]'), role).toBeNull();
      expect(textOf(main()), role).not.toMatch(/Care Navigator/i);
      closeInsights(app);
    }
    // Several signed-in Apps open in turn.
  }, 30000);
});

describe('the Overview of each role', () => {
  // @spec RPT-PAGE-011, RPT-PAGE-012, RPT-PAGE-013, RPT-PAGE-014
  it('lays out the QA Lead Overview: row 1 queues, row 2 aging and SLA by stage, row 3 KPIs with deltas and "x of y", row 4 trend and tiers, row 5 Care Navigator overview', async () => {
    await openInsights({ role: 'qa_lead' });
    const review = textOf(tile('queue.awaiting_review'));
    expect(review).toContain('6');
    expect(review).toMatch(/On track/i);
    tile('queue.awaiting_verification');
    tile('queue.critical_open');
    tile('queue.recurrence_active');
    for (const key of ['quality.meets_rate', 'review.escalation_rate', 'coaching.first_pass_acceptance']) expect(textOf(tile(key)), key).toMatch(/\(\d+ of \d+\)/);
    for (const key of ['quality.avg_score', 'quality.meets_rate', 'review.escalation_rate', 'coaching.first_pass_acceptance']) expect(textOf(tile(key)), `${key} delta`).toMatch(/up|down|[+−-]\s?\d/i);
    tile('quality.awaiting_validation');

    const rows = [tile('queue.awaiting_review'), chart('queue_aging'), chart('sla_by_stage'), tile('quality.avg_score'), chart('score_trend'), chart('recurrence_tiers'), section('care-navigator-overview')];
    rows.forEach((el, i) => expect(el, `element ${i}`).not.toBeNull());
    for (let i = 1; i < rows.length; i += 1) expect(before(rows[i - 1], rows[i]), `row order ${i}`).toBe(true);
    // Row 6 ships in slice 5 with no placeholder (decision G53).
    expect(chart('return_reasons')).toBeNull();
  });

  // The same period, programs and filters come from the one bundle request; the domain half is tests/domain/metrics-quality.test.js.
  // @spec RPT-QUAL-014
  it.each(['qa_lead', 'program_director', 'administrator'])('shows the %s Overview, which carries quality figures, the awaiting-validation tile with its drill', async (role) => {
    await openInsights({ role });
    const quality = role === 'qa_lead' ? tile('quality.avg_score') : section('summary-strip');
    expect(quality, 'a quality figure on the page').not.toBeNull();
    const awaiting = tile('quality.awaiting_validation');
    expect(drillTargetOf(awaiting).key).toBe('quality.awaiting_validation');
  });

  // @spec RPT-PAGE-015, RPT-PAGE-016
  it('lays out the Operational Lead Overview: the team board in name order, the team load chart, both ops_coaching SLA rates and the routed cases tile', async () => {
    await openInsights({ role: 'ops_lead' });
    const board = section('team-board');
    expect(board).not.toBeNull();
    const rows = [...board.querySelectorAll('tbody tr')];
    expect(rows.map((row) => (textOf(row).includes(OPS_A.name) ? OPS_A.name : textOf(row).includes(OPS_B.name) ? OPS_B.name : null))).toEqual([OPS_A.name, OPS_B.name]);
    expect(chart('ops_team_load')).not.toBeNull();
    const compliance = tiles('sla.stage_compliance');
    expect(compliance).toHaveLength(2);
    expectShows(compliance[0], '(10 of 11)');
    expectShows(compliance[1], '(10 of 12)');
    expect(drillTargetOf(tile('queue.recurrence_routed')).key).toBe('queue.recurrence_routed');
  });

  // Row 1 keeps only the tiles the summary strip does not carry (RPT-PAGE-017, reworded in 11b).
  // @spec RPT-PAGE-017, RPT-PAGE-018, RPT-PAGE-019, RPT-PAGE-026
  it('lays out the Program Director Overview: row 0 strip, row 1 the awaiting-validation tile, row 2 trend and mix, row 3 heatmap, row 4 Care Navigators and tiers, row 5 ground truth', async () => {
    await openInsights({ role: 'program_director' });
    for (const key of STRIP_KEYS) expect(tiles(key), `no tile repeats the strip figure ${key}`).toHaveLength(0);
    const rows = [
      section('summary-strip'),
      tile('quality.awaiting_validation'),
      chart('score_trend'),
      chart('classification_mix'),
      chart('rubric_heatmap'),
      section('care-navigator-overview'),
      chart('recurrence_tiers'),
      section('ground-truth'),
    ];
    rows.forEach((el, i) => expect(el, `element ${i}`).not.toBeNull());
    for (let i = 1; i < rows.length; i += 1) expect(before(rows[i - 1], rows[i]), `row order ${i}`).toBe(true);
    tile('queue.recurrence_routed');
    expect(textOf(section('summary-strip'))).toContain(summaryStripEntry().bottomLine);
  });

  // @spec RPT-PAGE-020
  it('gives the Administrator the Program Director layout plus links to system health and the governance inbox', async () => {
    await openInsights({ role: 'administrator' });
    for (const figure of DIRECTOR_TILES().filter((f) => !STRIP_KEYS.includes(f.key))) tile(figure.key);
    for (const key of STRIP_KEYS) expect(tiles(key), key).toHaveLength(0);
    for (const key of ['score_trend', 'classification_mix', 'rubric_heatmap', 'recurrence_tiers']) expect(chart(key), key).not.toBeNull();
    expect(section('care-navigator-overview')).not.toBeNull();
    expect(section('summary-strip')).not.toBeNull();
    expect(section('ground-truth')).not.toBeNull();
    expect(main().querySelector('a[href="#/admin/health"]')).not.toBeNull();
    expect(main().querySelector('a[href="#/governance"]')).not.toBeNull();
  });
});

describe('filters and drill links', () => {
  // @spec RPT-PAGE-003, RPT-PAGE-027
  it('requests last_30_days over every program by default, and reads preset, dates and programs from the route query', async () => {
    const app = await openInsights({ role: 'qa_lead' });
    expect(app.insightsRequests()[0].body).toEqual({ page: 'overview', preset: 'last_30_days' });
    const filters = section('filters');
    expect(filters).not.toBeNull();
    expect(within(filters).getByRole('combobox', { name: /period/i })).toBeInTheDocument();
    expect(within(filters).getByRole('combobox', { name: /program/i })).toBeInTheDocument();

    await act(async () => {
      window.location.hash = '#/insights?preset=previous_quarter&programCodes=HAVEN';
    });
    await settle(20);
    expect(app.insightsRequests().at(-1).body).toEqual({ page: 'overview', preset: 'previous_quarter', programCodes: ['HAVEN'] });

    await act(async () => {
      window.location.hash = '#/insights?preset=custom&fromDate=2026-09-01&toDate=2026-09-30';
    });
    await settle(20);
    expect(app.insightsRequests().at(-1).body).toEqual({ page: 'overview', preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });
  });

  // @spec IAM-DIR-005, IAM-DIR-006, RPT-VIEW-009
  it('names the team board rows through the directory, marking an inactive user who still holds work, and gives a no-data cell its reason', async () => {
    const inactive = { id: OPS_A.id, name: OPS_A.name, role: 'ops_personnel', status: 'inactive', programCodes: ['HAVEN'] };
    const active = { id: OPS_B.id, name: OPS_B.name, role: 'ops_personnel', status: 'active', programCodes: ['HAVEN'] };
    const data = (body) => {
      const bundle = bundleFor('ops_lead', body);
      const [first, second] = bundle.teamBoard.rows;
      // The first row's returns have no records: a null figure.
      first.metrics[4] = mv('ops.returns', { value: null, n: 0, params: { opsUserId: first.userId } });
      // The server's name for a row is its stored user name; the screen names the row by user ID.
      return { ...bundle, teamBoard: { rows: [{ ...first, name: 'Old Snapshot Name' }, second] } };
    };
    await openInsights({ role: 'ops_lead', data, directory: [inactive, active] });
    const board = section('team-board');
    expect(board).not.toBeNull();
    const rows = [...board.querySelectorAll('tbody tr')];
    expect(textOf(rows[0])).toContain(`${OPS_A.name} (inactive)`);
    expect(textOf(rows[0])).not.toContain('Old Snapshot Name');
    expect(textOf(rows[1])).toContain(OPS_B.name);
    expect(textOf(rows[1])).not.toContain('(inactive)');
    expect(textOf(rows[0])).toContain('No data (no records)');
  });

  // @spec RPT-PAGE-027
  it('carries the period and program picked in the filter bar in the route query, and requests a comma-separated program list', async () => {
    installPrimitiveDomShims();
    const app = await openInsights({ role: 'qa_lead' });
    // Radix opens a Select on a keyboard Enter and picks an option on its Enter.
    // The program Combobox is a popover button that opens on click.
    const pick = async (trigger, optionName) => {
      await act(async () => {
        trigger.focus();
        if (trigger.tagName === 'BUTTON' && trigger.getAttribute('aria-haspopup') !== 'listbox') fireEvent.click(trigger);
        else fireEvent.keyDown(trigger, { key: 'Enter' });
      });
      await settle(5);
      const listbox = document.querySelector('[role="listbox"]');
      expect(listbox, `${optionName} list`).not.toBeNull();
      const option = within(listbox).getByRole('option', { name: optionName });
      await act(async () => {
        option.focus();
        fireEvent.keyDown(option, { key: 'Enter' });
        fireEvent.click(option);
      });
      await settle(20);
    };

    await pick(within(section('filters')).getByRole('combobox', { name: /period/i }), 'Previous quarter');
    expect(new URLSearchParams(window.location.hash.split('?')[1]).get('preset')).toBe('previous_quarter');
    expect(app.insightsRequests().at(-1).body).toEqual({ page: 'overview', preset: 'previous_quarter' });

    await pick(within(section('filters')).getByRole('combobox', { name: /program/i }), /HAVEN/);
    const query = new URLSearchParams(window.location.hash.split('?')[1]);
    expect(window.location.hash.startsWith('#/insights?')).toBe(true);
    expect(query.get('preset')).toBe('previous_quarter');
    expect(query.get('programCodes')).toBe('HAVEN');
    expect(app.insightsRequests().at(-1).body).toEqual({ page: 'overview', preset: 'previous_quarter', programCodes: ['HAVEN'] });

    await act(async () => {
      window.location.hash = '#/insights?preset=previous_quarter&programCodes=HAVEN,NOVA';
    });
    await settle(20);
    expect(app.insightsRequests().at(-1).body).toEqual({ page: 'overview', preset: 'previous_quarter', programCodes: ['HAVEN', 'NOVA'] });
  }, 30000);

  // @spec RPT-PAGE-003
  it('labels the work counts with their as-of window and the ground-truth readiness figures "All time"', async () => {
    await openInsights({ role: 'program_director' });
    const routed = tile('queue.recurrence_routed');
    expect(textOf(routed.closest('section') ?? routed)).toMatch(/as of/i);
    expect(textOf(section('ground-truth'))).toMatch(/All time/);
  });

  // @spec RPT-PAGE-004
  it('makes every tile a link to the drill route for its own figure', async () => {
    for (const role of ['qa_lead', 'qas']) {
      const app = await openInsights({ role });
      const all = [...main().querySelectorAll('[data-metric-key]')];
      expect(all.length, role).toBeGreaterThan(3);
      for (const el of all) expect(drillTargetOf(el).key, role).toBe(el.getAttribute('data-metric-key'));
      closeInsights(app);
    }
    // Several signed-in Apps open in turn.
  }, 30000);

  // @spec RPT-DRILL-029
  it('carries page me in the drill target of every My performance tile, and no page on the Overview', async () => {
    for (const [role, page] of [['qas', 'me'], ['ops_personnel', 'me'], ['qa_lead', undefined]]) {
      const app = await openInsights({ role });
      const all = [...main().querySelectorAll('[data-metric-key]')].filter((el) => el.querySelector('a[href^="#/insights/drill?"]'));
      expect(all.length, role).toBeGreaterThan(3);
      for (const el of all) expect(drillTargetOf(el).page, `${role} ${el.getAttribute('data-metric-key')}`).toBe(page);
      closeInsights(app);
    }
    // Several signed-in Apps open in turn.
  }, 30000);
});

describe('view states', () => {
  // @spec RPT-VIEW-001
  it('shows skeletons and no numbers on the first load', async () => {
    const gate = deferred();
    await openInsights({ role: 'qa_lead', first: gate });
    expect(main().querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(4);
    expect(figureText()).not.toMatch(/\d/);
    expect(main().querySelector('[data-metric-key]')).toBeNull();

    await act(async () => {
      gate.release(reply(200, { data: bundleFor('qa_lead', { page: 'overview', preset: 'last_30_days' }), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
    });
    await settle(20);
    expect(main().querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
    expect(textOf(tile('queue.critical_open'))).toContain('37');
  });

  // @spec RPT-VALUE-020
  it('shows a small-sample tile with its value and a "Small sample" marker', async () => {
    const small = { ...mv('quality.avg_score', { unit: 'score', value: 91, n: 2 }), smallSample: true };
    await openInsights({ role: 'qa_lead', data: (body) => withTile(bundleFor('qa_lead', body), 'quality.avg_score', () => small) });
    const text = textOf(tile('quality.avg_score'));
    expect(text).toContain('91');
    expect(text).toContain('Small sample');
    expect(textOf(tile('quality.meets_rate'))).not.toContain('Small sample');
  });

  // @spec RPT-PERIOD-002
  it('labels the period basis of each period-filtered tile, and none on an as-of work count', async () => {
    await openInsights({ role: 'qa_lead' });
    expect(textOf(tile('quality.avg_score'))).toContain('by encounter date');
    expect(textOf(tile('quality.meets_rate'))).toContain('by encounter date');
    expect(textOf(tile('queue.critical_open'))).not.toMatch(/by (encounter|decision|attempt|closure|return) date/);
  });

  // The tile counts per row equal the server's tile lists (tests/server/reports/insights-skeleton-counts.test.js).
  // @spec RPT-VIEW-001, RPT-PAGE-029
  it.each([
    ['qas', [SKELETON_TILE_COUNTS.me.qas]],
    ['ops_personnel', [SKELETON_TILE_COUNTS.me.ops_personnel]],
    ['qa_lead', [SKELETON_TILE_COUNTS.qa_lead.queues, 2, SKELETON_TILE_COUNTS.qa_lead.quality]],
    ['ops_lead', [1, 1 + SKELETON_TILE_COUNTS.ops_lead.beside]],
    // The summary strip and the row 1 tiles beside it share one row (RPT-PAGE-029).
    ['program_director', [1 + SKELETON_TILE_COUNTS.director.rowOne, 2]],
  ])('lays out the first-load skeletons of the %s page in its own rows of tiles, charts, board and strip', async (role, perRow) => {
    const gate = deferred();
    await openInsights({ role, first: gate });
    const busy = main().querySelector('[aria-busy="true"]');
    expect(busy, 'the loading layout').not.toBeNull();
    const rows = [...busy.children].map((row) => row.querySelectorAll('[data-slot="skeleton"]').length);
    expect(rows).toEqual(perRow);
    expect(main().querySelector('[data-metric-key]')).toBeNull();
    await act(async () => {
      gate.release(replyError(500, 'INTERNAL_ERROR', 'Stopped by the test.'));
    });
    await settle(20);
  });

  // @spec RPT-VIEW-002, RPT-VIEW-003
  it('keeps the previous values with an "Updating" marker during a refresh, then announces the new values once', async () => {
    const app = await openInsights({ role: 'qa_lead' });
    expect(textOf(tile('queue.critical_open'))).toContain('37');
    const gate = deferred();
    app.server.queue.push(gate);

    await app.emitChange('evaluations', 'EV-1201');
    await advance(2500);
    expect(app.insightsRequests()).toHaveLength(2);
    expect(textOf(tile('queue.critical_open'))).toContain('37');
    expect(textOf(main())).toMatch(/Updating/);

    const stop = collectPolite();
    const next = withTile(bundleFor('qa_lead', { page: 'overview', preset: 'last_30_days' }), 'queue.critical_open', () => count('queue.critical_open', 41));
    await act(async () => {
      gate.release(reply(200, { data: next, meta: { storeEpoch: STORE_EPOCH, storeRev: app.server.storeRev, nextChangeAtIso: null } }));
    });
    await settle(20);
    expect(textOf(tile('queue.critical_open'))).toContain('41');
    expect(textOf(main())).not.toMatch(/Updating/);
    expect(stop()).toHaveLength(1);
  });

  // @spec RPT-VIEW-004
  it('shows a failed metric with its message, request ID and Retry while every other tile and chart renders', async () => {
    const data = (body) => {
      const bundle = withTile(bundleFor('qa_lead', body), 'quality.meets_rate', (figure) => metricError(figure.key, figure.params));
      return { ...bundle, charts: { ...bundle.charts, score_trend: { key: 'score_trend', ...metricError('quality.avg_score', {}, 'req-chart-failed-9') } } };
    };
    const app = await openInsights({ role: 'qa_lead', data });
    const failed = tile('quality.meets_rate');
    expect(textOf(failed)).toContain('This figure could not be computed.');
    expect(textOf(failed)).toContain('req-metric-failed-7');
    const failedChart = chart('score_trend');
    expect(textOf(failedChart)).toContain('req-chart-failed-9');
    expect(within(failedChart).getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(textOf(tile('quality.avg_score'))).toContain('82.4');
    expect(textOf(tile('queue.critical_open'))).toContain('37');
    expect(chart('queue_aging')).not.toBeNull();

    const sent = app.insightsRequests().length + app.fake.requestsTo('POST', METRICS_PATH).length;
    await click(within(failed).getByRole('button', { name: /retry/i }));
    expect(app.insightsRequests().length + app.fake.requestsTo('POST', METRICS_PATH).length).toBe(sent + 1);
  });

  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('shows a page-level error with the message, request ID and Retry when the first request fails, with no figures', async () => {
    const app = await openInsights({ role: 'qa_lead', first: replyError(500, 'INTERNAL_ERROR', 'The figures could not be loaded.', { requestId: 'req-insights-500' }) });
    expect(textOf(main())).toContain('The figures could not be loaded.');
    expect(textOf(main())).toContain('req-insights-500');
    expect(main().querySelector('[data-metric-key]')).toBeNull();
    expect(main().querySelector('[data-chart-key]')).toBeNull();

    await click(within(main()).getByRole('button', { name: /retry/i }));
    expect(app.insightsRequests()).toHaveLength(2);
    expect(textOf(tile('queue.critical_open'))).toContain('37');
  });

  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('replaces the figures on screen with the page-level error when a refresh fails, never showing them stale', async () => {
    const app = await openInsights({ role: 'qa_lead' });
    expect(textOf(tile('queue.critical_open'))).toContain('37');
    app.server.queue.push(replyError(500, 'INTERNAL_ERROR', 'The figures could not be loaded.', { requestId: 'req-refresh-500' }));
    await app.emitChange('evaluations', 'EV-1201');
    await advance(2500);
    expect(textOf(main())).toContain('req-refresh-500');
    expect(within(main()).getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(main().querySelector('[data-metric-key]')).toBeNull();
    expect(figureText()).not.toContain('37');
  });

  // @spec RPT-VIEW-007
  it('supplies "Figures as of" with the asOfIso time and zone to the shell paused banner and shows no paused banner of its own', async () => {
    const app = await openInsights({ role: 'program_director' });
    await app.emitHeartbeat(START_ISO);
    await advance(122 * SECOND);
    const matches = [...document.querySelectorAll('[role="status"], [role="alert"]')].filter((el) => /Live updates paused/.test(el.textContent ?? ''));
    expect(matches).toHaveLength(1);
    const banner = matches[0];
    expect(main().contains(banner)).toBe(false);
    expect(textOf(banner)).toMatch(/Figures as of 12:00( PM)? EDT/);
    expect(textOf(main())).not.toMatch(/Live updates paused|Figures as of/);
  });

  // @spec RPT-VIEW-009
  it('shows a metric with no data as "No data" with its reason', async () => {
    const empty = mv('quality.avg_score', { unit: 'score', value: null, n: 0, comparison: null });
    await openInsights({ role: 'qa_lead', data: (body) => withTile(bundleFor('qa_lead', body), 'quality.avg_score', () => empty) });
    const el = tile('quality.avg_score');
    expect(textOf(el)).toContain('No data');
    expect(describedText(el)).toMatch(/no records/i);
    expect(describeMetricValue(empty)).toMatch(/no records/i);
  });
});

// The period shown beside the preset name is the bundle's `data.period`
// ({ preset, fromDate, toDate, timezone }), never one the client resolves.
// A comparison's period keys and a suppression reason are read from the
// tile's own text, its aria-describedby targets and any tooltip that opens
// while one of its focusable elements has keyboard focus.
describe('period and comparison labels', () => {
  /** The tile's text, described text and every tooltip its focusable elements open. */
  async function tileTexts(el) {
    const texts = [describedText(el)];
    for (const node of el.querySelectorAll('button, a[href], [tabindex]:not([tabindex="-1"])')) {
      await act(async () => {
        node.focus();
      });
      await settle(10);
      for (const tip of document.querySelectorAll('[role="tooltip"]')) texts.push(textOf(tip));
      await act(async () => {
        node.blur();
      });
    }
    return texts.join(' ');
  }

  // @spec RPT-PERIOD-017
  it('shows the resolved dates and the anchoring time zone of the bundle period in words beside the preset name', async () => {
    const quarter = { preset: 'previous_quarter', fromDate: '2026-07-01', toDate: '2026-09-30', timezone: 'America/New_York' };
    await openInsights({ role: 'program_director', hash: '#/insights?preset=previous_quarter', data: (body) => ({ ...bundleFor('program_director', body), period: quarter }) });
    const filters = textOf(section('filters'));
    expect(filters).toContain('Jul 1 to Sep 30, 2026 (Eastern Time)');
    expect(filters, 'no raw date keys').not.toContain(quarter.fromDate);
  });

  // @spec RPT-PERIOD-028
  it('shows the comparison period in words in the KPI comparison tooltip', async () => {
    await openInsights({ role: 'qa_lead' });
    const text = await tileTexts(tile('quality.avg_score'));
    expect(text).toContain('Compared with Aug 10 to Sep 8, 2026');
    expect(text).not.toContain('2026-08-10');
  });

  // @spec RPT-PERIOD-032
  it('shows the reason in place of the delta when a KPI comparison is suppressed', async () => {
    const reasons = {
      small_sample: /small sample|too few/i,
      no_previous_data: /no (previous|earlier|prior) (data|records)|no data (for|in) the (previous|comparison)/i,
      open_period: /open(-ended)? period|no (start|end) date/i,
    };
    for (const [suppressed, shown] of Object.entries(reasons)) {
      const comparison = { previousValue: null, delta: null, previousN: 2, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed };
      const app = await openInsights({
        role: 'qa_lead',
        data: (body) => withTile(bundleFor('qa_lead', body), 'quality.avg_score', (figure) => ({ ...figure, comparison })),
      });
      expect(await tileTexts(tile('quality.avg_score')), suppressed).toMatch(shown);
      closeInsights(app);
    }
    // Several signed-in Apps open in turn.
  }, 30000);
});

describe('refetching', () => {
  // @spec RPT-CALC-008
  it('refetches once, debounced to 2 seconds, after change refs for a collection the page depends on', async () => {
    const app = await openInsights({ role: 'qa_lead' });
    expect(app.insightsRequests()).toHaveLength(1);
    await app.emitChange('evaluations', 'EV-1201');
    await advance(500);
    await app.emitChange('evaluations', 'EV-1202');
    await advance(500);
    await app.emitChange('recurrenceCases', ulidId('RC', 1));
    await advance(800);
    expect(app.insightsRequests(), 'nothing before 2 seconds').toHaveLength(1);
    await advance(1400);
    expect(app.insightsRequests()).toHaveLength(2);
    await advance(5000);
    expect(app.insightsRequests()).toHaveLength(2);
  });

  // @spec RPT-CALC-008
  it('does not refetch for a change in a collection the page does not depend on', async () => {
    const app = await openInsights({ role: 'qa_lead' });
    await app.emitChange('notifications', ulidId('NTF', 1));
    await advance(5000);
    expect(app.insightsRequests()).toHaveLength(1);
  });

  // @spec RPT-CALC-009
  it('refetches when nextChangeAtIso is reached', async () => {
    const app = await openInsights({ role: 'qa_lead', nextChangeAtIso: new Date(Date.parse(START_ISO) + 5 * MINUTE).toISOString() });
    app.server.nextChangeAtIso = null;
    await advance(4 * MINUTE + 50 * SECOND);
    expect(app.insightsRequests()).toHaveLength(1);
    await advance(20 * SECOND);
    expect(app.insightsRequests()).toHaveLength(2);
  });

  // @spec RPT-CALC-009
  it('waits at least 60 seconds after the previous fetch when nextChangeAtIso comes sooner', async () => {
    const app = await openInsights({ role: 'qa_lead', nextChangeAtIso: new Date(Date.parse(START_ISO) + 20 * SECOND).toISOString() });
    app.server.nextChangeAtIso = null;
    await advance(58 * SECOND);
    expect(app.insightsRequests()).toHaveLength(1);
    await advance(4 * SECOND);
    expect(app.insightsRequests()).toHaveLength(2);
  });

  // @spec RPT-CALC-010
  it('refetches the open Insights page after a resync', async () => {
    const app = await openInsights({ role: 'qa_lead' });
    const sent = app.insightsRequests().length;
    await app.emitResync();
    await advance(500);
    await settle(20);
    expect(app.insightsRequests().length).toBeGreaterThan(sent);
    expect(textOf(tile('queue.critical_open'))).toContain('37');
  });
});
