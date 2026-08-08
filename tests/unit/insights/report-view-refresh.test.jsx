// App-level tests for refreshing report figures (sub-slice 11b, area B6): the
// report page at #/reports/:id refetches its run on a change ref for a
// collection it depends on (debounced to 2 seconds) and after a resync, keeps
// the previous figures with an "Updating" marker while a refresh is in
// flight, makes one polite announcement per refresh (a second refresh in the
// same minute included), and replaces the figures with the page-level error
// when a refresh fails; the drill page keeps its rows with "Updating" while
// "Refresh figure" recomputes and drills the figure, then announces once.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Computation and Delivery: the refetch rules; Insights Pages and Work
// Counts: View states; Drill-down and Reproducibility: "Refresh figure"),
// docs/research/slice3/3e-coherence.md (RPT-VIEW-003: a refresh in the same
// minute set an identical announcement and nothing was announced) and
// docs/research/slice11/decisions-11.md (G277: the report page reads the run
// through useReportQuery("run", body)).
//
// DOM contract the tests rely on:
//   - the page is in main#main-content; a `table` report is one table whose
//     body rows each hold their group label and figures;
//   - the refresh marker is the text "Updating" in main;
//   - the refresh announcement is a polite live region (aria-live="polite"
//     or role status) in main; the "Updating" marker's own text is not
//     counted as an announcement;
//   - a drill row is the innermost tr, [role="row"] or li in main holding
//     the record ID.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only:
// every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encodeDrillTarget } from '../../../src/domain/metrics.js';
import { installPrimitiveDomShims } from '../helpers/primitives-part1.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, createFakeApi, deferred, reply, replyError, useBootClock, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, resyncEvent, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import {
  closeReportBoot,
  definitionFixture,
  metricValueFixture,
  reportBoot,
  reportResultFixture,
  reportRunBody,
  RUN_PATH,
} from '../../helpers/ui/report-fixtures.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf, ulidId } from '../../helpers/ui/work-item-fixtures.js';

const SECOND = 1000;

beforeAll(async () => {
  installPrimitiveDomShims();
  installResizeObserverStub();
  // The first App import transforms the whole module graph, Recharts included; it is paid once here.
  await import('../../../src/app/App.jsx');
}, 60000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

let drillLive = null;

afterEach(() => {
  closeReportBoot();
  drillLive?.restore();
  drillLive = null;
  resetAppGlobals();
  vi.useRealTimers();
  resetBrowserState();
});

const main = () => document.getElementById('main-content');
const mainText = () => textOf(main());

/**
 * Collects the distinct non-empty texts the polite live regions in main take
 * from now on, leaving out the "Updating" marker's own text.
 */
function collectPolite() {
  const seen = [];
  const last = new Map();
  const read = () => {
    for (const el of main().querySelectorAll('[aria-live="polite"], [role="status"]')) {
      const text = textOf(el);
      if (text && last.get(el) !== text && !/^updating\b/i.test(text)) seen.push(text);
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
    return [...seen];
  };
}

// ---------------------------------------------------------------------------
// The report page under fake timers

const DEFINITION = definitionFixture({ n: 61, status: 'published', versions: 1, content: { name: 'Validated evaluations by program', groupBy: 'program', chartType: 'table' } });

/** A run result whose Haven count is `haven` (Harbor stays at 10). */
function resultWith(haven) {
  return reportResultFixture({
    groupBy: 'program',
    chartType: 'table',
    definitionId: DEFINITION.id,
    publishedVersion: 1,
    rows: [
      { groupKey: 'HARBOR', groupLabel: 'Harbor', metrics: [metricValueFixture({ key: 'quality.evaluations', value: 10 })] },
      { groupKey: 'HAVEN', groupLabel: 'Haven', metrics: [metricValueFixture({ key: 'quality.evaluations', value: haven })] },
    ],
  });
}

/**
 * Render the report signed in as `role` under fake timers. Run requests take
 * `server.queue` first, else a 200 with `server.haven` as Haven's count.
 */
async function openReport({ role = 'qa_lead', hash = `#/reports/${DEFINITION.id}` } = {}) {
  const server = { queue: [], haven: 12, storeRev: 42 };
  const run = () => server.queue.shift() ?? reply(200, reportRunBody(resultWith(server.haven)));
  // The definition names the reader's role as its audience (the Administrator reads every definition).
  const audience = role === 'administrator' ? 'qa_lead' : role;
  const definition = { ...DEFINITION, publishedVersions: DEFINITION.publishedVersions.map((v) => ({ ...v, content: { ...v.content, audience } })) };
  const app = await reportBoot({ role, hash, definitions: [definition], responses: { [`POST ${RUN_PATH}`]: run }, clock: 'fake' });
  await settle(20);

  const source = app.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  expect(source, 'the live stream is open').not.toBeNull();
  await act(async () => {
    source.open();
    source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  await settle(20);

  async function emit(type, payload, options) {
    await act(async () => {
      source.emit(type, payload, options);
    });
    await settle(10);
  }

  return {
    ...app,
    server,
    runs: () => app.requests('POST', RUN_PATH),
    async emitChange(collection, id) {
      server.storeRev += 1;
      const { payload, id: eventId } = changeEvent(server.storeRev, [{ collection, id, version: 2, op: 'updated' }]);
      await emit('change', payload, { id: eventId });
    },
    async emitResync() {
      await emit('resync', resyncEvent('buffer_exceeded', { storeRev: server.storeRev }));
    },
  };
}

/** Haven's figure cell text (the row's text without its label). */
function havenText() {
  const row = [...(main()?.querySelectorAll('table tbody tr') ?? [])].find((tr) => textOf(tr).includes('Haven'));
  return row ? textOf(row).replace('Haven', '').trim() : null;
}

describe('refetching the report', () => {
  // @spec RPT-CALC-008
  it('refetches the run once, debounced to 2 seconds after the last change ref for a collection it depends on', async () => {
    const report = await openReport();
    expect(report.runs()).toHaveLength(1);
    await report.emitChange('evaluations', 'EV-1201');
    await advance(500);
    await report.emitChange('evaluations', 'EV-1202');
    await advance(500);
    await report.emitChange('recurrenceCases', ulidId('RC', 1));
    await advance(1800);
    expect(report.runs(), 'nothing before 2 seconds after the last change').toHaveLength(1);
    await advance(400);
    expect(report.runs()).toHaveLength(2);
    expect(report.runs()[1].body).toMatchObject({ definitionId: DEFINITION.id });
    await advance(5 * SECOND);
    expect(report.runs()).toHaveLength(2);
  });

  // @spec RPT-CALC-008
  it('does not refetch for a change in a collection the report does not depend on', async () => {
    const report = await openReport();
    await report.emitChange('notifications', ulidId('NTF', 1));
    await advance(5 * SECOND);
    expect(report.runs()).toHaveLength(1);
  });

  // @spec RPT-CALC-010
  it('refetches the open report after a resync', async () => {
    const report = await openReport({ role: 'program_director' });
    const sent = report.runs().length;
    report.server.haven = 15;
    await report.emitResync();
    await advance(500);
    await settle(20);
    expect(report.runs().length).toBeGreaterThan(sent);
    expect(havenText()).toContain('15');
  });
});

describe('report definitions changing while a report screen is open', () => {
  const definitionReads = (app) => app.requests('GET', `/api/report-definitions/${DEFINITION.id}`).length;

  // @spec RPT-SCREEN-022
  it('reads the shown definition again and runs it again when a change event names it, and not for another definition', async () => {
    const report = await openReport();
    const reads = definitionReads(report);
    const runs = report.runs().length;
    expect(reads).toBeGreaterThan(0);

    await report.emitChange('reportDefinitions', ulidId('RPD', 99));
    await advance(3 * SECOND);
    await settle(20);
    expect(definitionReads(report), 'another definition changed').toBe(reads);
    expect(report.runs(), 'another definition changed').toHaveLength(runs);

    await report.emitChange('reportDefinitions', DEFINITION.id);
    await advance(3 * SECOND);
    await settle(20);
    expect(definitionReads(report)).toBe(reads + 1);
    expect(report.runs()).toHaveLength(runs + 1);
  });

  // @spec RPT-SCREEN-021
  it('reads the Reports list again in the background 500 ms after a change event names a report definition, once for a burst', async () => {
    const list = await openReport({ hash: '#/reports' });
    const listReads = () => list.requests('GET', '/api/report-definitions').length;
    const before = listReads();
    expect(before).toBeGreaterThan(0);

    await list.emitChange('evaluations', 'EV-1201');
    await advance(2 * SECOND);
    expect(listReads(), 'a change to another collection').toBe(before);

    await list.emitChange('reportDefinitions', DEFINITION.id);
    await list.emitChange('reportDefinitions', ulidId('RPD', 99));
    await advance(400);
    expect(listReads(), 'nothing before 500 ms').toBe(before);
    await advance(200);
    await settle(20);
    expect(listReads()).toBe(before + 1);
  });
});

describe('refresh states of the report', () => {
  // @spec RPT-VIEW-002, RPT-VIEW-003
  it('keeps the previous figures with "Updating" while a refresh runs, then shows the new figures and announces once', async () => {
    const report = await openReport({ role: 'ops_lead' });
    expect(havenText()).toContain('12');
    expect(mainText()).not.toMatch(/Updating/);
    const gate = deferred();
    report.server.queue.push(gate);

    await report.emitChange('evaluations', 'EV-1201');
    await advance(2500);
    expect(report.runs()).toHaveLength(2);
    expect(havenText()).toContain('12');
    expect(mainText()).toMatch(/Updating/);

    const stop = collectPolite();
    await act(async () => {
      gate.release(reply(200, reportRunBody(resultWith(17))));
    });
    await settle(20);
    expect(havenText()).toContain('17');
    expect(mainText()).not.toMatch(/Updating/);
    expect(stop()).toHaveLength(1);
  });

  // @spec RPT-VIEW-003
  it('announces a second refresh in the same minute as well, once each', async () => {
    const report = await openReport();
    const stop = collectPolite();

    report.server.haven = 13;
    await report.emitChange('evaluations', 'EV-1201');
    await advance(2500);
    expect(report.runs()).toHaveLength(2);

    // Both results carry the same minute-floored asOfIso (START_ISO).
    report.server.haven = 14;
    await report.emitChange('evaluations', 'EV-1202');
    await advance(2500);
    expect(report.runs()).toHaveLength(3);
    expect(havenText()).toContain('14');
    expect(stop()).toHaveLength(2);
  });

  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('replaces the figures with the page-level error, request ID and Retry when a refresh fails, never showing them stale', async () => {
    const report = await openReport({ role: 'administrator' });
    expect(havenText()).toContain('12');
    report.server.queue.push(replyError(500, 'INTERNAL_ERROR', 'The report could not be computed.', { requestId: 'req-refresh-500' }));
    await report.emitChange('evaluations', 'EV-1201');
    await advance(2500);
    expect(mainText()).toContain('The report could not be computed.');
    expect(mainText()).toContain('req-refresh-500');
    expect(within(main()).getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(havenText()).toBeNull();
    expect(mainText()).not.toMatch(/Haven|Harbor/);
  });
});

// ---------------------------------------------------------------------------
// The drill page's "Refresh figure"

const DRILL_PATH = '/api/reports/queries/drilldown';
const METRICS_PATH = '/api/reports/queries/metrics';
const FIGURE_FP = 'a1b2c3d4e5f60718';
const REFRESHED_FP = '0f1e2d3c4b5a6978';

function evaluationRow(id) {
  return {
    rowType: 'evaluation',
    id,
    evaluationId: id,
    countedVersionNumber: null,
    programCode: 'HAVEN',
    careNavigatorId: ulidId('CN', 1),
    careNavigatorName: 'Test CN One',
    careNavigatorRecordedAs: null,
    qasUserId: userId(1),
    qasName: 'Test QAS',
    encounterDate: '2026-10-01',
    score: 77.4,
    scoreClassification: 'high',
    flags: [],
    status: 'submitted',
    slaLiveState: 'on_track',
    mrnMasked: '*****1234',
  };
}

function drillBody(rows, changedSinceFigure) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, total: rows.length, nextCursor: null, changedSinceFigure } };
}

function refreshedFigure(key) {
  return {
    ...metricValueFixture({ key, value: 2 }),
    basis: { population: 'work', periodBasis: null, fromDate: null, toDate: null, programCodes: [], timezoneRule: 'program' },
    timeDependent: true,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: REFRESHED_FP } },
  };
}

/** The innermost row element in main whose text holds `text`, or null. */
function drillRowOf(text) {
  const candidates = [...(main()?.querySelectorAll('tr, [role="row"], li') ?? [])].filter((el) => (el.textContent ?? '').includes(text));
  return candidates.find((el) => !candidates.some((other) => other !== el && el.contains(other))) ?? null;
}

async function openDrill({ drill, metrics }) {
  useBootClock();
  const authMe = authMeFor('qa_lead');
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('POST', DRILL_PATH, ...drill);
  fake.on('POST', METRICS_PATH, metrics);
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  scriptLiveRoutes(fake);
  drillLive = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const target = { key: 'queue.awaiting_review', params: {}, part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FIGURE_FP };
  await renderApp({ fake, hash: `#/insights/drill?${encodeDrillTarget(target)}` });
  await settle(40);
  return { drillRequests: () => fake.requestsTo('POST', DRILL_PATH), metricsRequests: () => fake.requestsTo('POST', METRICS_PATH) };
}

describe('refresh states of the drill page', () => {
  // @spec RPT-VIEW-002, RPT-VIEW-003
  it('keeps the rows with "Updating" while Refresh figure recomputes and drills the figure, then shows the new rows and announces once', async () => {
    const figureGate = deferred();
    const rowsGate = deferred();
    const page = await openDrill({ drill: [reply(200, drillBody([evaluationRow('EV-1040')], true)), rowsGate], metrics: figureGate });
    expect(drillRowOf('EV-1040')).not.toBeNull();
    expect(mainText()).not.toMatch(/Updating/);

    await act(async () => {
      fireEvent.click(within(main()).getByRole('button', { name: /refresh figure/i }));
    });
    await settle(20);
    expect(page.metricsRequests()).toHaveLength(1);
    expect(drillRowOf('EV-1040'), 'the rows stay while the figure is recomputed').not.toBeNull();
    expect(mainText()).toMatch(/Updating/);

    const stop = collectPolite();
    await act(async () => {
      figureGate.release(reply(200, { data: { values: [refreshedFigure('queue.awaiting_review')] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, nextChangeAtIso: null } }));
    });
    await settle(20);
    expect(page.drillRequests()).toHaveLength(2);
    expect(page.drillRequests()[1].body).toMatchObject({ fp: REFRESHED_FP });
    expect(drillRowOf('EV-1040'), 'the rows stay while the refreshed figure is drilled').not.toBeNull();
    expect(mainText()).toMatch(/Updating/);

    await act(async () => {
      rowsGate.release(reply(200, drillBody([evaluationRow('EV-1040'), evaluationRow('EV-1041')], false)));
    });
    await settle(20);
    expect(drillRowOf('EV-1041')).not.toBeNull();
    expect(mainText()).not.toMatch(/Updating/);
    expect(mainText()).not.toContain('Data changed since this figure was shown');
    expect(stop()).toHaveLength(1);
  });
});
