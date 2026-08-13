// The Time to audit chart and the Time to audit places on the Insights pages
// (sub-slice 4c, area C9): the chart draws weekly `effort.active_minutes` as
// small multiples, one line panel per QAS stage in stage order on one shared
// minutes axis, with n and the measured share in its tooltip, the seeded
// buckets labelled and a data table; the Program Director and Administrator
// Overview show it in row 5 after the ground-truth readiness panel, beside a
// `review.return_rate` KPI tile; the QAS My performance page shows
// `effort.my_active_minutes` for `qas_submission` and `qas_rework`, each tile
// drilling to its own figure.
//
// Staged under tests/_pending/unit/insights/; the 4c pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Active time (Time to audit); Charts: the chart table row "Time to audit";
// Insights Pages and Work Counts: the page table rows My performance (QAS)
// and Overview (Program Director); Build Slices: Overview content of later
// slices left out with no placeholder tile),
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// ChartFrame) and decisions G74 (the time_to_audit chart contract), G75 (the
// own-figure drill on My performance), G95 (ChartFrame draws small multiples
// on request, at any series count, on the shared yDomain) and G96 (the chart
// draws qas_submission and qas_rework in slice 4) of
// docs/research/slice4/decisions-4.md. From slice 5, row 5 of the Program
// Director and Administrator Overview also carries the Why work is returned
// and Ratings changed in review charts before Time to audit.
//
// Every chart and figure the tests use is computed through the real shared
// module (chartFor, rpt-domain-fixtures.js valueOf) over records built with
// rpt-domain-fixtures.js; no figure is written by hand.
//
// Contract the tests fix where the designs leave the shape open:
//   - src/insights/charts/TimeToAudit.jsx exports `TimeToAudit({ chart,
//     onRetry, headingLevel = 2 })`, drawn inside ChartFrame with
//     `layout: 'small_multiples'` (G95), and `TimeToAuditTooltip({ active,
//     label, payload, stageType })`, the Recharts tooltip content of the
//     panel of `stageType`, reading the bucket row from `payload[0].payload`.
//     The tooltip states the figure's display, "n = {n}" and "measured {m}
//     of {t} attempts" for that bucket and stage.
//   - Each panel is a `[data-slot="chart-panel"]` titled by the stage label
//     (STAGE_LABELS) in a heading one level below the frame's, holding one
//     Recharts line.
//   - The data table has a Week column and one column per stage; a bucket
//     the chart object marks `seeded[stageType]` reads "seeded" in its stage
//     cell, in the table and in its panel.
//   - The page DOM contract of tests/unit/insights/InsightsPage.test.jsx:
//     tiles carry data-metric-key, charts data-chart-key, page sections
//     data-section ("ground-truth", "care-navigator-overview").
//
// Not covered here: the chart's figures, headline and subtitle text
// (tests/domain/metrics-effort.test.js), the bundle slots and the drill rows
// (tests/api/reports/effort.test.js), painted placement and the tooltip under
// a real pointer (tests/e2e/time-to-audit.spec.js).
//
// Recharts sizes its charts through ResizeObserver, which jsdom lacks; the
// chart tests install a fixed 640 by 320 layout so the SVG marks render, as
// tests/unit/insights/insights-charts.test.jsx does.
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is made up.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { SLA_STAGE_TYPES } from '../../../src/domain/constants.js';
import { chartFor, decodeDrillTarget } from '../../../src/domain/metrics.js';
import { ACTIVE_TIME_METHOD_KEY } from '../../../src/domain/workflow.js';
import { TimeToAudit, TimeToAuditTooltip } from '../../../src/insights/charts/TimeToAudit.jsx';
import { drillTargetOf as figureDrillTarget } from '../../../src/insights/overview/chartKit.jsx';
import { encodeDrillTarget } from '../../../src/domain/metrics.js';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { STAGE_LABELS } from '../../../src/ui/labels.js';

import { expectQuietAxes } from '../helpers/chart-axes.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { AS_OF_ISO, actorOf, resultEntry, reviewDecision, rptAttempt, rptContent, rptEvaluation, rptVersion, snapshotOf, TIMEZONE, USERS, valueOf } from '../../helpers/server/rpt-domain-fixtures.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf } from '../../helpers/ui/work-item-fixtures.js';

// The two QAS stages the world measures (G96), in SLA stage order.
const QAS_STAGES = Object.freeze(SLA_STAGE_TYPES.filter((stage) => stage === 'qas_submission' || stage === 'qas_rework'));
// The stages the chart draws by default from slice 6: every SLA stage (reporting design, Decisions row "Time to audit stages and axis"; G144).
const DEFAULT_STAGES = SLA_STAGE_TYPES;
const PERIOD = Object.freeze({ fromDate: '2026-09-07', toDate: '2026-09-27' });
const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const WEEKS = Object.freeze(['2026-09-07', '2026-09-14', '2026-09-21']);
const INSIGHTS_PATH = '/api/reports/queries/insights';

// ---------------------------------------------------------------------------
// The world: three weeks of measured QAS work

/** One `activeTime[]` element in EVAL's shape for an attempt and user. */
function element(attempt, userId, activeSeconds, { source = 'client' } = {}) {
  return {
    attemptId: attempt.id,
    stageType: attempt.stageType,
    userId,
    activeSeconds,
    reportCount: 1,
    firstReportedAtIso: attempt.startedAtIso,
    lastReportedAtIso: attempt.closedAtIso,
    methodKey: ACTIVE_TIME_METHOD_KEY,
    source,
  };
}

/**
 * Every attempt is the QAS's, completed at 18:00Z (14:00 EDT) on `day`:
 *   qas_submission  week of 09-07: 20, 22 min; week of 09-14: 20, 25 (seeded)
 *                   and 30 min; week of 09-21: 25 and 30 min and one attempt
 *                   not measured (measured 2 of 3).
 *   qas_rework      week of 09-07: 40 min; week of 09-14: 50 and 60 min;
 *                   week of 09-21: 45 min.
 * The rework minutes run far above the submission minutes, so a panel drawn
 * on its own axis would differ from its neighbour's.
 */
function effortWorld() {
  const evaluations = [];
  let n = 400;
  const add = (stageType, day, minutes, { source } = {}) => {
    n += 1;
    const closedAtIso = `2026-09-${day}T18:00:00.000Z`;
    const startedAtIso = `2026-09-${day}T13:00:00.000Z`;
    const attempt = rptAttempt({ n, stageType, owners: [USERS.qas.id], startedAtIso, closedAtIso });
    const activeTime = minutes === null ? [] : [element(attempt, USERS.qas.id, minutes * 60, { source })];
    evaluations.push({ ...rptEvaluation({ id: `EV-${1000 + n}`, status: 'submitted', slaAttempts: [attempt] }), activeTime });
  };
  add('qas_submission', '08', 20);
  add('qas_submission', '09', 22);
  add('qas_submission', '15', 20);
  add('qas_submission', '16', 25, { source: 'seed' });
  add('qas_submission', '17', 30);
  add('qas_submission', '22', 25);
  add('qas_submission', '23', 30);
  add('qas_submission', '24', null);
  add('qas_rework', '10', 40);
  add('qas_rework', '16', 50);
  add('qas_rework', '17', 60);
  add('qas_rework', '23', 45);
  return snapshotOf({ evaluations });
}

function timeToAuditOf(snapshot = effortWorld(), actor = actorOf('admin'), narrowing = {}) {
  return chartFor('time_to_audit', { page: 'overview', ...PERIOD, ...narrowing }, snapshot, actor, AT);
}

// ---------------------------------------------------------------------------
// Reading the chart

function renderChart(chart) {
  const view = render(
    <HashRouterProvider>
      <TimeToAudit chart={chart} />
    </HashRouterProvider>,
  );
  return { ...view, figure: screen.getAllByRole('figure')[0] };
}

const panelsOf = (figure) => [...figure.querySelectorAll('[data-slot="chart-panel"]')];

// Recharts 3 draws an axis's tick labels in a layer classed recharts-<x|y>Axis-tick-labels.
function yTicksOf(panel) {
  return [...panel.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((tick) => tick.textContent.trim());
}

async function openDataTable(figure) {
  const user = userEvent.setup();
  await user.click(within(figure).getByRole('button', { name: /show data table/i }));
  return within(figure).getByRole('table');
}

const bodyRows = (table) => [...table.querySelectorAll('tbody tr')];
const columnIndex = (table, pattern) => within(table).getAllByRole('columnheader').findIndex((header) => pattern.test(header.textContent));
const cellAt = (row, index) => [...row.querySelectorAll('th, td')][index];

function tooltipFor(row, stageType) {
  return render(<TimeToAuditTooltip active stageType={stageType} label={row.key} payload={[{ payload: row, dataKey: stageType, value: row[stageType]?.value ?? null }]} />);
}

// ---------------------------------------------------------------------------
// The chart

describe('the Time to audit chart', () => {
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

  // @spec RPT-EFFORT-011, UI-DS-CHART-030
  it('draws one line panel per stage, in stage order, titled with the stage one heading level below the frame, even with only two stages', () => {
    // Narrowed to the two measured QAS stages, so every panel has a line to draw (RPT-CHART-036 stageTypes).
    const chart = timeToAuditOf(effortWorld(), actorOf('admin'), { stageTypes: [...QAS_STAGES] });
    expect(chart.rows.map((row) => row.key)).toEqual(WEEKS);
    const { figure } = renderChart(chart);

    expect(within(figure).getAllByRole('heading', { level: 2 })).toHaveLength(1);
    const panels = panelsOf(figure);
    expect(panels).toHaveLength(QAS_STAGES.length);
    expect(panels.map((panel) => textOf(panel.querySelector('h3')))).toEqual(QAS_STAGES.map((stage) => STAGE_LABELS[stage]));
    for (const panel of panels) expect(panel.querySelectorAll('.recharts-line')).toHaveLength(1);
  });

  // @spec RPT-EFFORT-011, UI-DS-CHART-030
  it('draws every panel on one shared minutes axis that holds the largest weekly median of any stage', () => {
    const chart = timeToAuditOf();
    // The weekly medians the panels plot: submission 21, 25, 27.5; rework 40, 55, 45.
    const medians = chart.rows.flatMap((row) => QAS_STAGES.map((stage) => row[stage]?.value)).filter((v) => typeof v === 'number');
    expect(Math.max(...medians)).toBe(55);

    const { figure } = renderChart(chart);
    const ticks = panelsOf(figure).map(yTicksOf);
    const [submission, rework] = [ticks[DEFAULT_STAGES.indexOf('qas_submission')], ticks[DEFAULT_STAGES.indexOf('qas_rework')]];
    expect(submission.length).toBeGreaterThan(1);
    expect(submission, 'the submission panel uses the rework panel axis').toEqual(rework);
    expect(Number(submission.at(-1))).toBeGreaterThanOrEqual(55);
    // The axis is the chart's own yDomain in minutes, never one computed per panel.
    expect(Array.isArray(chart.yDomain)).toBe(true);
    expect(chart.yDomain[1]).toBeGreaterThanOrEqual(55);
  });

  // @spec UI-DS-VIZ-011, RPT-CHART-036
  it('labels the shared minutes axis at round ticks: one step of 1, 2 or 5 times a power of ten, from 0 to the domain maximum', () => {
    const chart = timeToAuditOf();
    const { figure } = renderChart(chart);
    const ticks = yTicksOf(panelsOf(figure)[0]).map(Number);
    expect(ticks[0]).toBe(0);
    expect(ticks.at(-1), 'the axis ends on a tick').toBe(chart.yDomain[1]);
    const step = ticks[1] - ticks[0];
    const scale = 10 ** Math.floor(Math.log10(step));
    expect([1, 2, 5], `step ${step} of ticks ${ticks.join(', ')}`).toContain(step / scale);
    ticks.slice(1).forEach((tick, i) => expect(tick - ticks[i], `ticks ${ticks.join(', ')}`).toBe(step));
    expect(ticks.length - 1, 'at most five intervals').toBeLessThanOrEqual(5);
  });

  // @spec UI-DS-VIZ-009
  it('writes every panel tick in --text-muted at caption size inside the tabular-number chart area, with a 1 px --border-control baseline at the minutes axis zero', () => {
    const { figure } = renderChart(timeToAuditOf());
    expectQuietAxes(figure, 'time_to_audit');
    expect(yTicksOf(panelsOf(figure)[0])[0], 'the minutes axis starts at zero').toBe('0');
  });

  // @spec RPT-EFFORT-011
  it('shows the week figure, n and the measured share in the tooltip of a panel', () => {
    const chart = timeToAuditOf();
    const lastWeek = chart.rows.find((row) => row.key === '2026-09-21');

    const submission = tooltipFor(lastWeek, 'qas_submission');
    expect(document.body).toHaveTextContent(lastWeek.qas_submission.display);
    expect(document.body).toHaveTextContent('n = 2');
    expect(document.body).toHaveTextContent('measured 2 of 3 attempts');
    submission.unmount();

    tooltipFor(lastWeek, 'qas_rework');
    expect(document.body).toHaveTextContent(lastWeek.qas_rework.display);
    expect(document.body).toHaveTextContent('n = 1');
    expect(document.body).toHaveTextContent('measured 1 of 1 attempts');
  });

  // @spec RPT-EFFORT-011
  it('renders nothing in the tooltip while no point is active', () => {
    const chart = timeToAuditOf();
    const { container } = render(<TimeToAuditTooltip active={false} stageType="qas_submission" payload={[{ payload: chart.rows[0], dataKey: 'qas_submission' }]} />);
    expect(container).toBeEmptyDOMElement();
  });

  // @spec RPT-EFFORT-011
  it('takes its title and subtitle from the chart object', () => {
    const chart = timeToAuditOf();
    const { figure } = renderChart(chart);
    expect(textOf(within(figure).getByRole('heading', { level: 2 }))).toBe(chart.headline ?? chart.name);
    expect(figure).toHaveTextContent(chart.subtitle);
    expect(chart.subtitle).toMatch(/measured \d+ of \d+ attempts$/);
  });

  // @spec RPT-PERIOD-036
  it('opens the drill of a point\'s own week figure when the point is activated', async () => {
    const chart = timeToAuditOf();
    const { figure } = renderChart(chart);
    const point = figure.querySelector('[data-slot="chart-panel"] [data-drill-target]');
    expect(point, 'a drillable point').not.toBeNull();
    const query = point.getAttribute('data-drill-target');
    const { target, errors } = decodeDrillTarget(query);
    expect(errors).toEqual({});
    // A point is one week: its target names a seven-day span of its own stage's figure.
    expect((Date.parse(target.toDate) - Date.parse(target.fromDate)) / 86400000).toBe(6);
    expect(chart.rows.some((row) => row.key === target.fromDate)).toBe(true);
    await userEvent.setup().click(point);
    expect(window.location.hash).toBe(`#/insights/drill?${query}`);
    window.history.replaceState(null, '', '/#/insights');
  });

  // @spec RPT-EFFORT-011, RPT-EFFORT-005
  it('lists every week of every stage in its data table, the seeded week of a stage labelled "synthetic" there and in its panel', async () => {
    const chart = timeToAuditOf();
    const { figure } = renderChart(chart);
    const [submissionPanel, reworkPanel] = panelsOf(figure);
    expect(textOf(submissionPanel)).toMatch(/synthetic/i);
    expect(textOf(reworkPanel)).not.toMatch(/synthetic/i);

    const table = await openDataTable(figure);
    const rows = bodyRows(table);
    expect(rows).toHaveLength(WEEKS.length);
    const columns = Object.fromEntries(QAS_STAGES.map((stage) => [stage, columnIndex(table, new RegExp(STAGE_LABELS[stage]))]));
    for (const stage of QAS_STAGES) expect(columns[stage], stage).toBeGreaterThanOrEqual(0);

    chart.rows.forEach((row, i) => {
      for (const stage of QAS_STAGES) {
        const cell = textOf(cellAt(rows[i], columns[stage]));
        expect(cell, `${row.key} ${stage}`).toContain(row[stage].display);
        if (row.seeded[stage]) expect(cell, `${row.key} ${stage}`).toMatch(/synthetic/i);
        else expect(cell, `${row.key} ${stage}`).not.toMatch(/synthetic/i);
      }
    });
    expect(chart.rows[1].seeded.qas_submission).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The pages: the App at #/insights over the fake API

const GROUND_TRUTH_KEYS = Object.freeze(['groundtruth.evaluations', 'groundtruth.evidence_coverage', 'groundtruth.rated_share', 'groundtruth.critical_failure_examples']);
// Row 1 KPIs over the page period (the as-of work counts are left out: they take no period).
const DIRECTOR_TILE_KEYS = Object.freeze(['quality.avg_score', 'quality.meets_rate']);
const EMPTY_CHART_KEYS = Object.freeze(['score_trend', 'classification_mix', 'rubric_heatmap', 'recurrence_tiers']);
// Row 5's review charts, before Time to audit (reporting design, Insights Pages: Overview (Program Director)).
const REVIEW_CHART_KEYS = Object.freeze(['return_reasons', 'ratings_changed']);

/** A figure of the shared module over the world, for the page period. */
function figureOf(key, snapshot, actor, params = {}) {
  return valueOf(key, snapshot, actor, { params, period: { preset: 'custom', ...PERIOD } });
}

/** Returns with reason codes and reworked cycles in the page period: the world of the two review charts. */
function reviewWorld() {
  const content = (id, l1 = 4) => rptContent({ mrn: `TST-${id.slice(3)}-0001`, encounterLocal: '2026-09-01T10:00', results: { L1: resultEntry(l1), L2: resultEntry(4, { nameSnapshot: 'Needs assessment' }) } });
  const returned = (n, day, code, label, versionNumber = 1) => ({
    ...reviewDecision(n, 'returned_for_rework', { versionNumber, decidedAtIso: `2026-09-${day}T16:00:00.000Z` }),
    returnReasonCodes: [{ code, labelSnapshot: label, target: 'L1' }],
  });
  const evaluations = [
    rptEvaluation({ id: 'EV-951', status: 'returned', versions: [content('EV-951')], reviewDecisions: [returned(951, '10', 'evidence_missing', 'Evidence missing')] }),
    ...[3, 2, 4].map((before, i) => {
      const id = `EV-96${i}`;
      return rptEvaluation({
        id,
        status: 'assigned_ops',
        versions: [rptVersion(1, { content: content(id, before) }), rptVersion(2, { content: content(id, 4), reasonKey: 'rework_resubmitted' })],
        reviewDecisions: [returned(960 + 2 * i, `1${i}`, 'rating_too_low', 'Rating too low'), reviewDecision(961 + 2 * i, 'assigned_to_operations', { versionNumber: 2, decidedAtIso: `2026-09-1${i}T18:00:00.000Z` })],
      });
    }),
  ];
  return snapshotOf({ evaluations });
}

/** The bundle `data` of a role's Insights page, every figure and chart from the shared module. */
function bundleFor(role) {
  const snapshot = effortWorld();
  const base = { asOfIso: START_ISO, period: { preset: 'custom', ...PERIOD, timezone: TIMEZONE } };
  if (role === 'qas') {
    const qas = actorOf('qas');
    return {
      ...base,
      page: 'me',
      metrics: [figureOf('review.return_rate', snapshot, qas), ...QAS_STAGES.map((stageType) => figureOf('effort.my_active_minutes', snapshot, qas, { stageType }))],
      charts: {},
    };
  }
  const admin = actorOf('admin');
  return {
    ...base,
    page: 'overview',
    metrics: [...DIRECTOR_TILE_KEYS.map((key) => figureOf(key, snapshot, admin)), figureOf('review.return_rate', snapshot, admin)],
    charts: {
      ...Object.fromEntries(EMPTY_CHART_KEYS.map((key) => [key, { key, figures: [] }])),
      ...Object.fromEntries(REVIEW_CHART_KEYS.map((key) => [key, chartFor(key, { page: 'overview', ...PERIOD }, reviewWorld(), admin, AT)])),
      time_to_audit: timeToAuditOf(snapshot, admin),
    },
    careNavigatorOverview: { rows: [] },
    groundTruth: { title: 'Validated evaluations ready as AI ground truth', metrics: GROUND_TRUTH_KEYS.map((key) => valueOf(key, snapshot, admin)) },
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
  fake.on('POST', INSIGHTS_PATH, reply(200, { data: bundleFor(role), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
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
  return { view, fake };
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

/** The decoded drill target of a tile's drill link. */
function drillTargetOf(el) {
  const link = el.querySelector('a[href^="#/insights/drill?"]') ?? (el.matches('a[href^="#/insights/drill?"]') ? el : null);
  expect(link, 'the tile links to the drill route').not.toBeNull();
  const { target, errors } = decodeDrillTarget(link.getAttribute('href').slice('#/insights/drill?'.length));
  expect(errors).toEqual({});
  return target;
}

describe('Time to audit on the Insights pages', () => {
  beforeAll(async () => {
    installResizeObserverStub();
    // The first App import transforms the whole module graph, Recharts included, once.
    await import('../../../src/app/App.jsx');
  }, 60000);

  afterEach(() => {
    closeInsights();
  });

  // @spec RPT-PAGE-026
  it.each(['program_director', 'administrator'])(
    'shows the %s Overview row 5 with the ground-truth panel, Why work is returned, Ratings changed in review, then the Time to audit chart beside a review.return_rate tile',
    async (role) => {
      await openInsights(role);
      const chart = chartSlot('time_to_audit');
      const groundTruth = section('ground-truth');
      expect(chart, 'the Time to audit chart').not.toBeNull();
      expect(groundTruth, 'the ground-truth panel').not.toBeNull();
      expect(panelsOf(chart).map((panel) => textOf(panel.querySelector('h3')))).toEqual(DEFAULT_STAGES.map((stage) => STAGE_LABELS[stage]));

      // Row order: row 4 (Care Navigators, recurrence tiers), then row 5.
      expect(before(section('care-navigator-overview'), groundTruth)).toBe(true);
      expect(before(chartSlot('recurrence_tiers'), groundTruth)).toBe(true);
      expect(before(groundTruth, chart)).toBe(true);

      // One review.return_rate tile, in row 5 beside the chart, not among the row 1 KPIs.
      const returnTiles = tiles('review.return_rate');
      expect(returnTiles).toHaveLength(1);
      const [returnTile] = returnTiles;
      expect(before(groundTruth, returnTile)).toBe(true);
      const figure = bundleFor(role).metrics.find((m) => m.key === 'review.return_rate');
      expect(squash(textOf(returnTile))).toContain(squash(figure.display));

      const row = commonAncestor(chart, returnTile);
      expect(row).not.toBeNull();
      expect([...row.querySelectorAll('[data-chart-key]')].map((el) => el.getAttribute('data-chart-key'))).toEqual(['time_to_audit']);
      const otherTiles = [...row.querySelectorAll('[data-metric-key]')].map((el) => el.getAttribute('data-metric-key')).filter((key) => key !== 'review.return_rate' && !key.startsWith('groundtruth.'));
      expect(otherTiles, 'no row 1 KPI shares the Time to audit row').toEqual([]);

      // The two review charts of row 5, after the ground-truth panel and before Time to audit, outside its row.
      const charts = bundleFor(role).charts;
      const [reasons, ratings] = REVIEW_CHART_KEYS.map(chartSlot);
      expect(reasons, 'the Why work is returned chart').not.toBeNull();
      expect(ratings, 'the Ratings changed in review chart').not.toBeNull();
      expect(before(groundTruth, reasons)).toBe(true);
      expect(before(reasons, ratings)).toBe(true);
      expect(before(ratings, chart)).toBe(true);
      for (const key of REVIEW_CHART_KEYS) {
        expect(charts[key].rows.length, `${key} has data`).toBeGreaterThan(0);
        expect(textOf(chartSlot(key).querySelector('h2')), key).toBe(charts[key].headline ?? charts[key].name);
        expect(textOf(chartSlot(key))).toContain(charts[key].subtitle);
      }
    },
    30000,
  );

  // @spec RPT-PAGE-022
  it('shows the QAS My performance effort.my_active_minutes for qas_submission and qas_rework, each tile drilling to its own figure', async () => {
    await openInsights('qas');
    const own = bundleFor('qas').metrics.filter((m) => m.key === 'effort.my_active_minutes');
    expect(own.map((m) => m.params.stageType)).toEqual([...QAS_STAGES]);

    const shown = tiles('effort.my_active_minutes');
    expect(shown).toHaveLength(QAS_STAGES.length);
    QAS_STAGES.forEach((stage, i) => {
      const tile = shown.find((el) => textOf(el).includes(STAGE_LABELS[stage]));
      expect(tile, `the ${stage} tile`).toBeDefined();
      expect(squash(textOf(tile)), stage).toContain(squash(own[i].display));
      const target = drillTargetOf(tile);
      expect(target.key, stage).toBe('effort.my_active_minutes');
      expect(target.params?.stageType, stage).toBe(stage);
    });
    expect(chartSlot('time_to_audit')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The drill: measured attempt rows (decision G76)

const DRILL_PATH = '/api/reports/queries/drilldown';

/** A measured_attempt drill row in the shape of measuredAttemptRow (src/domain/metrics/rows.js). */
function measuredRow(id, evaluationId, { workers = [], evaluationVisible = true, activeMinutes = 25 } = {}) {
  return {
    rowType: 'measured_attempt',
    id,
    evaluationId,
    stageType: 'qas_submission',
    attemptNumber: 1,
    startedAtIso: '2026-09-22T13:00:00.000Z',
    deadlineIso: '2026-09-23T13:00:00.000Z',
    closedAtIso: '2026-09-22T18:00:00.000Z',
    outcome: 'compliant',
    deletedDraft: false,
    evaluationVisible,
    activeMinutes,
    reportCount: 2,
    workers,
  };
}

describe('the Time to audit drill', () => {
  beforeAll(async () => {
    installResizeObserverStub();
    await import('../../../src/app/App.jsx');
  }, 60000);

  afterEach(() => {
    closeInsights();
  });

  // @spec RPT-DRILL-025, RPT-EFFORT-008
  it('lists measured attempts with their active minutes and report count, naming the workers only when the row carries them', async () => {
    useBootClock();
    const authMe = authMeFor('administrator');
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
    const rows = [
      measuredRow('ATT-9001', 'EV-9001', { workers: [{ userId: USERS.qas.id, name: 'Test Worker Shown' }] }),
      measuredRow('ATT-9002', 'EV-9002', { evaluationVisible: false, activeMinutes: 40 }),
    ];
    fake.on('POST', DRILL_PATH, reply(200, { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, total: rows.length, nextCursor: null, changedSinceFigure: false } }));
    scriptLiveRoutes(fake);
    const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
    current = { live };

    const figure = figureOf('effort.active_minutes', effortWorld(), actorOf('admin'), { stageType: 'qas_submission' });
    const target = figureDrillTarget(figure, { storeEpoch: STORE_EPOCH });
    expect(target).not.toBeNull();
    current.view = await renderApp({ fake, hash: `#/insights/drill?${encodeDrillTarget(target)}` });
    await settle(40);

    const rowOf = (id) => [...main().querySelectorAll('tr')].find((tr) => textOf(tr).includes(id));
    const shown = rowOf('ATT-9001');
    const hidden = rowOf('ATT-9002');
    expect(shown, 'the first measured attempt').toBeDefined();
    expect(hidden, 'the second measured attempt').toBeDefined();
    expect(textOf(shown)).toContain('Test Worker Shown');
    expect(textOf(shown)).toContain('25.0');
    expect(textOf(shown)).toContain(STAGE_LABELS.qas_submission);
    expect(shown.querySelector('a[href^="#/evaluations/EV-9001"]')).not.toBeNull();
    expect(textOf(hidden)).toContain('40.0');
    expect(textOf(hidden)).not.toContain('Test Worker Shown');
    expect(hidden.querySelector('a[href]'), 'no link to an evaluation the reader cannot open').toBeNull();
  }, 30000);
});
