// The slice-6 Time to audit screens (sub-slice 6c, area C3): the Time to
// audit chart drawing all five SLA stages now that the coaching form and the
// verification panel report active time; the Operational Lead Overview
// showing Time to audit for ops_coaching only, at full width after the team
// load row with no KPI tile beside it; and the Operational Personnel My
// performance page showing effort.my_active_minutes for ops_coaching,
// drilling with page me.
//
// Staged under tests/_pending/slice6/unit/insights/; the 6b pre-flight (6c merged into 6b, G152) moves
// it to tests/unit/insights/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts: the page table rows My performance
// (Operational Personnel) and Overview (Operational Lead), and the row
// layout; Active time (Time to audit); Decisions row "Time to audit stages
// and axis") and decisions G143 (the Operational Lead's chart is computed
// with stageTypes ["ops_coaching"]) and G144 (on the Operational Lead
// Overview, Time to audit sits at full width after the team load row with no
// KPI tile beside it; the default stage list becomes SLA_STAGE_TYPES) of
// docs/research/slice6/decisions-6.md.
//
// The App is the black box, as in tests/unit/insights/TimeToAudit.test.jsx
// and tests/unit/insights/overview-slice5.test.jsx, whose harness this file
// repeats: fake timers at START_ISO, the fake API, the fake EventSource. The
// charts and figures come from the real shared module (chartFor,
// rpt-domain-fixtures.js valueOf) over one world; no figure is written by
// hand except the minimal team board and team load entries the page needs.
//
// DOM contract (as InsightsPage.test.jsx): tiles carry data-metric-key,
// charts data-chart-key, page sections data-section ("team-board"); each
// Time to audit panel is a [data-slot="chart-panel"] titled by an h3 with the
// stage label; TimeToAuditTooltip states the figure's display, "n = {n}" and
// "measured {m} of {t} attempts".
//
// Not covered here: the bundle the server builds
// (tests/api/reports/insights-bundle-slice6.test.js), painted widths
// (tests/e2e/insights-slice6.spec.js).
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is made up.
import { act, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { SLA_STAGE_TYPES } from '../../../src/domain/constants.js';
import { chartFor, decodeDrillTarget } from '../../../src/domain/metrics.js';
import { ACTIVE_TIME_METHOD_KEY } from '../../../src/domain/workflow.js';
import { TimeToAudit, TimeToAuditTooltip } from '../../../src/insights/charts/TimeToAudit.jsx';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { STAGE_LABELS } from '../../../src/ui/labels.js';

import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { actorOf, AS_OF_ISO, rptAttempt, rptEvaluation, snapshotOf, TIMEZONE, USERS, valueOf } from '../../helpers/server/rpt-domain-fixtures.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf } from '../../helpers/ui/work-item-fixtures.js';

// Three weeks: Time to audit shows its panels from 3 points (reporting design, Decisions row "Time to audit minimum and drill").
const PERIOD = Object.freeze({ fromDate: '2026-09-07', toDate: '2026-09-27' });
const REQUEST = Object.freeze({ page: 'overview', preset: 'custom', ...PERIOD });
const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const INSIGHTS_PATH = '/api/reports/queries/insights';
const COACHING = 'ops_coaching';

/** The worker of each stage (the role that owns its attempts). */
const WORKER = Object.freeze({
  qas_submission: USERS.qas.id,
  qas_rework: USERS.qas.id,
  qa_lead_review: USERS.qaLead.id,
  ops_coaching: USERS.opsA.id,
  qa_lead_verification: USERS.qaLead.id,
});

// ---------------------------------------------------------------------------
// The world: three September weeks of measured work at every stage

/**
 * Completed attempts closed at 18:00Z, the week of 09-07 holding one
 * attempt of every stage at 12 min, then:
 *   qas_submission 20 and 22 min; qas_rework 30 and 32 min; qa_lead_review
 *   15 and 18 min; ops_coaching week of 09-14: 20, 25 and 30 min, week of
 *   09-21: 25 and 30 min and one attempt not measured (measured 2 of 3);
 *   qa_lead_verification 64 and 10 min. The 64 verification minutes set the
 *   shared axis.
 */
function fiveStageWorld() {
  const evaluations = [];
  let n = 800;
  const add = (stageType, day, minutes) => {
    n += 1;
    const attempt = rptAttempt({ n, stageType, owners: [WORKER[stageType]], startedAtIso: `2026-09-${day}T13:00:00.000Z`, closedAtIso: `2026-09-${day}T18:00:00.000Z` });
    const activeTime =
      minutes === null
        ? []
        : [
            {
              attemptId: attempt.id,
              stageType,
              userId: WORKER[stageType],
              activeSeconds: minutes * 60,
              reportCount: 1,
              firstReportedAtIso: attempt.startedAtIso,
              lastReportedAtIso: attempt.closedAtIso,
              methodKey: ACTIVE_TIME_METHOD_KEY,
              source: 'client',
            },
          ];
    evaluations.push({ ...rptEvaluation({ id: `EV-${1800 + n}`, status: 'submitted', slaAttempts: [attempt] }), activeTime });
  };
  for (const stageType of SLA_STAGE_TYPES) add(stageType, '09', 12);
  add('qas_submission', '15', 20);
  add('qas_submission', '22', 22);
  add('qas_rework', '16', 30);
  add('qas_rework', '23', 32);
  add('qa_lead_review', '16', 15);
  add('qa_lead_review', '23', 18);
  add(COACHING, '15', 20);
  add(COACHING, '16', 25);
  add(COACHING, '17', 30);
  add(COACHING, '22', 25);
  add(COACHING, '23', 30);
  add(COACHING, '24', null);
  add('qa_lead_verification', '17', 64);
  add('qa_lead_verification', '24', 10);
  return snapshotOf({ evaluations });
}

const timeToAuditOf = (narrowing = {}, snapshot = fiveStageWorld(), actor = actorOf('admin')) => chartFor('time_to_audit', { ...REQUEST, ...narrowing }, snapshot, actor, AT);

// ---------------------------------------------------------------------------
// The chart over all five stages

const panelsOf = (figure) => [...figure.querySelectorAll('[data-slot="chart-panel"]')];
const yTicksOf = (panel) => [...panel.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((tick) => tick.textContent.trim());

function tooltipFor(row, stageType) {
  return render(<TimeToAuditTooltip active stageType={stageType} label={row.key} payload={[{ payload: row, dataKey: stageType, value: row[stageType]?.value ?? null }]} />);
}

describe('the Time to audit chart in slice 6', () => {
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
  it('draws one line panel per SLA stage, all five in stage order, on one shared minutes axis set by the verification minutes', () => {
    const chart = timeToAuditOf();
    expect(chart.stages).toEqual([...SLA_STAGE_TYPES]);
    render(
      <HashRouterProvider>
        <TimeToAudit chart={chart} />
      </HashRouterProvider>,
    );
    const figure = screen.getAllByRole('figure')[0];
    const panels = panelsOf(figure);
    expect(panels.map((panel) => textOf(panel.querySelector('h3')))).toEqual(SLA_STAGE_TYPES.map((stage) => STAGE_LABELS[stage]));
    for (const panel of panels) expect(panel.querySelectorAll('.recharts-line')).toHaveLength(1);

    const ticks = panels.map(yTicksOf);
    expect(ticks[0].length).toBeGreaterThan(1);
    for (let i = 1; i < panels.length; i += 1) expect(ticks[i], `${SLA_STAGE_TYPES[i]} panel axis`).toEqual(ticks[0]);
    expect(Number(ticks[0].at(-1))).toBeGreaterThanOrEqual(64);
    // The first render transforms Recharts.
  }, 30000);

  // @spec RPT-EFFORT-011
  it('shows the week figure, n and the measured share in the tooltip of the coaching and verification panels', () => {
    const chart = timeToAuditOf();
    const lastWeek = chart.rows.find((row) => row.key === '2026-09-21');
    expect(lastWeek).toBeDefined();

    const coaching = tooltipFor(lastWeek, COACHING);
    expect(document.body).toHaveTextContent(lastWeek[COACHING].display);
    expect(document.body).toHaveTextContent('n = 2');
    expect(document.body).toHaveTextContent('measured 2 of 3 attempts');
    coaching.unmount();

    tooltipFor(lastWeek, 'qa_lead_verification');
    expect(document.body).toHaveTextContent(lastWeek.qa_lead_verification.display);
    expect(document.body).toHaveTextContent('n = 1');
    expect(document.body).toHaveTextContent('measured 1 of 1 attempts');
  });
});

// ---------------------------------------------------------------------------
// The pages: the App at #/insights over the fake API

const OPS_A = Object.freeze({ id: USERS.opsA.id, name: 'Avery Fixture' });
const OPS_B = Object.freeze({ id: USERS.opsB.id, name: 'Blake Fixture' });

function figureOf(key, snapshot, actor, params = {}) {
  return valueOf(key, snapshot, actor, { params, period: { preset: 'custom', ...PERIOD } });
}

/** The bundle `data` of a role's Insights page, the figures and Time to audit from the shared module. */
function bundleFor(role) {
  const snapshot = fiveStageWorld();
  const base = { asOfIso: START_ISO, period: { preset: 'custom', ...PERIOD, timezone: TIMEZONE } };
  if (role === 'ops_personnel') {
    const ops = actorOf('opsA');
    return { ...base, page: 'me', metrics: [figureOf('effort.my_active_minutes', snapshot, ops, { stageType: COACHING })], charts: {} };
  }
  const lead = actorOf('opsLead');
  const team = [OPS_A, OPS_B].map((u) => ({
    userId: u.id,
    name: u.name,
    metrics: [figureOf('ops.open_coaching', snapshot, lead, { opsUserId: u.id }), figureOf('ops.overdue', snapshot, lead, { opsUserId: u.id })],
  }));
  return {
    ...base,
    page: 'overview',
    metrics: [
      figureOf('sla.stage_compliance', snapshot, lead, { stageType: COACHING, rate: 'finalized' }),
      figureOf('sla.stage_compliance', snapshot, lead, { stageType: COACHING, rate: 'including_open' }),
      figureOf('queue.recurrence_routed', snapshot, lead),
    ],
    // The server narrows the Operational Lead's chart to ops_coaching (G143); the QA Lead's view of the same world stands in for its figures.
    charts: { ops_team_load: { key: 'ops_team_load', figures: [] }, time_to_audit: timeToAuditOf({ stageTypes: [COACHING] }, snapshot, actorOf('qaLead')) },
    teamBoard: { rows: team },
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

/** The child of `column` that holds `el`: the page row `el` sits in. */
function rowIn(column, el) {
  return [...column.children].find((child) => child === el || child.contains(el)) ?? null;
}

/** The decoded drill target of a tile's drill link. */
function drillTargetOf(el) {
  const link = el.querySelector('a[href^="#/insights/drill?"]') ?? (el.matches('a[href^="#/insights/drill?"]') ? el : null);
  expect(link, 'the tile links to the drill route').not.toBeNull();
  const { target, errors } = decodeDrillTarget(link.getAttribute('href').slice('#/insights/drill?'.length));
  expect(errors).toEqual({});
  return target;
}

describe('Time to audit on the slice-6 Insights pages', () => {
  beforeAll(async () => {
    installResizeObserverStub();
    // The first App import transforms the whole module graph, Recharts included, once.
    await import('../../../src/app/App.jsx');
  }, 60000);

  afterEach(() => {
    closeInsights();
  });

  // @spec RPT-PAGE-025
  it('shows the Operational Lead Overview Time to audit for ops_coaching only, at full width after the team load row, with no tile beside it', async () => {
    const { data } = await openInsights('ops_lead');
    const board = section('team-board');
    const load = chartSlot('ops_team_load');
    const audit = chartSlot('time_to_audit');
    expect(board, 'the team board').not.toBeNull();
    expect(load, 'the Operations team load chart').not.toBeNull();
    expect(audit, 'the Time to audit chart').not.toBeNull();

    // One panel: Ops Coaching.
    const panels = panelsOf(audit);
    expect(panels.map((panel) => textOf(panel.querySelector('h3')))).toEqual([STAGE_LABELS[COACHING]]);
    const chart = data.charts.time_to_audit;
    expect(textOf(audit.querySelector('h2'))).toBe(chart.headline ?? chart.name);
    expect(textOf(audit)).toContain(chart.subtitle);

    // Row order: team board, team load row, then Time to audit in a row of its own.
    const column = commonAncestor(load, audit);
    expect(column).not.toBeNull();
    const loadRow = rowIn(column, load);
    const auditRow = rowIn(column, audit);
    expect(auditRow).not.toBe(loadRow);
    expect(before(board, loadRow)).toBe(true);
    expect(before(loadRow, auditRow)).toBe(true);
    expect([...auditRow.querySelectorAll('[data-chart-key]')].map((el) => el.getAttribute('data-chart-key'))).toEqual(['time_to_audit']);
    expect(auditRow.querySelectorAll('[data-metric-key]'), 'no KPI tile beside Time to audit').toHaveLength(0);

    // The three tiles stay beside the team load chart.
    for (const tile of [...tiles('sla.stage_compliance'), ...tiles('queue.recurrence_routed')]) expect(loadRow.contains(tile)).toBe(true);
    expect(tiles('sla.stage_compliance')).toHaveLength(2);
    expect(tiles('effort.active_minutes')).toHaveLength(0);
  }, 30000);

  // @spec RPT-PAGE-023, RPT-EFFORT-007
  it('shows the Operational Personnel My performance effort.my_active_minutes for ops_coaching, drilling with page me to its own figure', async () => {
    const { data } = await openInsights('ops_personnel');
    const figure = data.metrics.find((m) => m.key === 'effort.my_active_minutes');
    expect(figure.params).toEqual({ stageType: COACHING });
    expect(figure.n, 'the world measures opsA coaching in the period').toBeGreaterThan(0);

    const shown = tiles('effort.my_active_minutes');
    expect(shown).toHaveLength(1);
    const [tile] = shown;
    expect(textOf(tile)).toContain(STAGE_LABELS[COACHING]);
    expect(squash(textOf(tile))).toContain(squash(figure.display));
    const target = drillTargetOf(tile);
    expect(target.key).toBe('effort.my_active_minutes');
    expect(target.params?.stageType).toBe(COACHING);
    expect(target.page).toBe('me');

    expect(chartSlot('time_to_audit')).toBeNull();
    expect(tiles('effort.active_minutes')).toHaveLength(0);
  }, 30000);
});
