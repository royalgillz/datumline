// App-level tests for the CSV export of the figure drill-down page,
// src/insights/DrillPage.jsx at #/insights/drill (sub-slice 11b, area B4):
// the drill panel hosts ExportCsvButton (src/work/ExportCsv.jsx, area B2)
// for the QA Lead, Operational Lead, Program Director and Administrator, and
// its export posts the drill-down request body to POST /api/exports/drilldown;
// QAS and Operational Personnel see no export control on the drill page.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Drill-down and Reproducibility: "A QA Lead, Operational Lead, Program
// Director or Administrator can export a drill list with the same CSV rules;
// QAS and Operational Personnel have no export action"; CSV Export: the
// drill-down export takes "The drill-down request body"), the work-queues
// design (Export: one "Export CSV" control opening the export dialog) and
// decisions G269 (the drill page is an export placement), G270 (the export
// dialog and its result state) and G271 (requestExport through boot.post) of
// docs/research/slice11/decisions-11.md.
//
// Contract the tests fix where the designs leave the shape open:
//   - the control is a button named "Export CSV" inside main; choosing it
//     opens a dialog (role "dialog") whose confirming button is named
//     "Confirm" or "Export" (any case); confirming posts once to
//     POST /api/exports/drilldown;
//   - the export body holds every field of the drill target the page drills
//     (the body of its first drill-down request), never the drill-down
//     paging fields `cursor` and `limit`, whatever page of rows is shown
//     (tests/_pending/slice11/api/reports/exports.test.js: "drilldown: the
//     drill-down query body without cursor and limit"); after a figure
//     refresh it carries the refreshed figure's asOfIso, storeEpoch and fp;
//   - the export answers `{ data: { fileName, csv, rowCount, excluded },
//     meta: { storeEpoch, storeRev, auditEventIds } }`, and the dialog then
//     says "Exported {n} rows.".
//
// The harness copies the render helper of tests/unit/insights/DrillPage.test.jsx
// (openDrill), adding the export route. URL.createObjectURL is stubbed so
// the saved Blob has a URL in jsdom. The dialog's own rules (Data only, full
// MRNs, failures, Open in new tab, Copy to clipboard) are area B2's
// (tests/unit/work/ExportDialog.test.jsx).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { decodeDrillTarget, encodeDrillTarget } from '../../../src/domain/metrics.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, useBootClock, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, mainRegion, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf, ulidId } from '../../helpers/ui/work-item-fixtures.js';

const METRICS_PATH = '/api/reports/queries/metrics';
const DRILL_PATH = '/api/reports/queries/drilldown';
const EXPORT_PATH = '/api/exports/drilldown';
const EXPORT_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];

const FIGURE_FP = 'a1b2c3d4e5f60718';
const REFRESHED_FP = '0f1e2d3c4b5a6978';
const REFRESHED_EPOCH = '01JA4M3Z8KEPOCH00000000001';
/** Thirty hours before START_ISO: outside the server's 24-hour window. */
const EXPIRED_AS_OF_ISO = '2026-10-07T10:00:00.000Z';

// ---------------------------------------------------------------------------
// Drill targets and rows (the shapes of tests/unit/insights/DrillPage.test.jsx)

/** A period figure each export role may drill: evaluations by encounter date. */
function periodTarget(overrides = {}) {
  return {
    key: 'quality.evaluations',
    params: {},
    part: 'population',
    fromDate: '2026-09-09',
    toDate: '2026-10-08',
    preset: 'last_30_days',
    programCodes: ['HAVEN'],
    asOfIso: START_ISO,
    storeEpoch: STORE_EPOCH,
    fp: FIGURE_FP,
    ...overrides,
  };
}

/** A work count of the reader's own queue (QAS and Operational Personnel). */
function ownQueueTarget(key) {
  return { key, params: {}, part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FIGURE_FP };
}

function evaluationRow(id, extra = {}) {
  return {
    rowType: 'evaluation',
    id,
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
    ...extra,
  };
}

function drillBody(rows, { changedSinceFigure = false, total = rows.length, nextCursor = null, storeEpoch = STORE_EPOCH } = {}) {
  return { data: rows, meta: { storeEpoch, storeRev: 42, total, nextCursor, changedSinceFigure } };
}

function exportReply(rowCount) {
  const header = 'evaluationId,programCode';
  const lines = Array.from({ length: rowCount }, (_, i) => `EV-${2000 + i},HAVEN`);
  return reply(200, {
    data: { fileName: 'groundline-drilldown-2026-10-08.csv', csv: [header, ...lines].join('\r\n'), rowCount, excluded: {} },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 42, auditEventIds: [ulidId('AUD', 1)] },
  });
}

function refreshedFigure(key) {
  return {
    key,
    params: {},
    unit: 'count',
    value: 2,
    numerator: null,
    denominator: null,
    n: 2,
    display: '2',
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'evaluations', periodBasis: 'encounter_date', fromDate: '2026-09-09', toDate: '2026-10-08', programCodes: ['HAVEN'], timezoneRule: 'evaluation_timezone' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: REFRESHED_FP } },
  };
}

// ---------------------------------------------------------------------------
// Harness (copied from DrillPage.test.jsx, plus the export route)

let live = null;
let blobUrls = null;

/** jsdom has no URL.createObjectURL; the export saves its CSV through one. */
function stubObjectUrls() {
  const had = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  URL.createObjectURL = vi.fn(() => 'blob:groundline-test/1');
  URL.revokeObjectURL = vi.fn();
  return () => {
    URL.createObjectURL = had.create;
    URL.revokeObjectURL = had.revoke;
  };
}

async function openDrill({ role = 'qa_lead', target, drill, metrics, exportResponse = exportReply(2) }) {
  useBootClock();
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('POST', DRILL_PATH, ...drill);
  if (metrics) fake.on('POST', METRICS_PATH, metrics);
  fake.on('POST', EXPORT_PATH, exportResponse);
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
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  blobUrls = stubObjectUrls();
  const query = encodeDrillTarget(target);
  const view = await renderApp({ fake, hash: `#/insights/drill?${query}` });
  await settle(40);
  return {
    view,
    fake,
    query,
    drillRequests: () => fake.requestsTo('POST', DRILL_PATH),
    exportRequests: () => fake.requestsTo('POST', EXPORT_PATH),
    anyExportRequests: () => fake.requests.filter((r) => r.path.startsWith('/api/exports/')),
  };
}

function closeDrill() {
  live?.restore();
  live = null;
  blobUrls?.();
  blobUrls = null;
  resetAppGlobals();
  vi.useRealTimers();
}

// Testing Library's async wrapper advances setTimeout(0) only through a `jest`
// global; under Vitest fake timers it is given vi's clock (DrillPage.test.jsx).
function clicker() {
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

/** Every control in main whose name or text speaks of an export. */
function exportControls() {
  const main = mainRegion();
  if (!main) return [];
  return [...main.querySelectorAll('button, a[href], [role="menuitem"], [role="button"]')].filter((el) => /export|csv/i.test(`${textOf(el)} ${el.getAttribute('aria-label') ?? ''}`));
}

/** Choose "Export CSV", confirm the dialog, and return the dialog element. */
async function exportThroughDialog(user) {
  await user.click(within(mainRegion()).getByRole('button', { name: 'Export CSV' }));
  await settle(10);
  const dialog = within(document.body).getByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: /^(confirm|export)\b(?! csv)/i }));
  await settle(30);
  return dialog;
}

/** The drill-down body without the paging fields the export never takes. */
function withoutPaging(body) {
  const { cursor: _cursor, limit: _limit, ...rest } = body;
  return rest;
}

// Transform the App's module graph once before the first test, outside any test's time limit
// (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await import('@/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeDrill();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the drill list export', () => {
  // @spec RPT-DRILL-018
  it.each(EXPORT_ROLES)('offers %s "Export CSV" on the drill panel and posts the drill target to the drill-down export', async (role) => {
    const target = periodTarget();
    const page = await openDrill({ role, target, drill: [reply(200, drillBody([evaluationRow('EV-1040'), evaluationRow('EV-1041')]))] });
    expect(within(mainRegion()).getAllByRole('button', { name: 'Export CSV' })).toHaveLength(1);
    expect(page.exportRequests(), 'nothing is exported before the user confirms').toHaveLength(0);

    const dialog = await exportThroughDialog(clicker());

    const requests = page.exportRequests();
    expect(requests).toHaveLength(1);
    const body = requests[0].body;
    const { target: decoded, errors } = decodeDrillTarget(page.query);
    expect(errors).toEqual({});
    expect(body).toMatchObject(JSON.parse(JSON.stringify(decoded)));
    expect(body).toMatchObject(withoutPaging(page.drillRequests()[0].body));
    expect(body).not.toHaveProperty('cursor');
    expect(body).not.toHaveProperty('limit');
    expect(textOf(dialog)).toContain('Exported 2 rows.');
  }, 30000);

  // @spec RPT-DRILL-018
  it('exports the whole drill list, not the pages loaded so far, after Load more', async () => {
    const page = await openDrill({
      target: periodTarget(),
      drill: [reply(200, drillBody([evaluationRow('EV-1040')], { total: 2, nextCursor: 'cursor-2' })), reply(200, drillBody([evaluationRow('EV-1044')], { total: 2 }))],
    });
    const user = clicker();
    await user.click(within(mainRegion()).getByRole('button', { name: /^(?:next|load more|show more)/i }));
    await settle(40);
    expect(page.drillRequests().at(-1).body.cursor).toBe('cursor-2');

    await exportThroughDialog(user);
    const [request] = page.exportRequests();
    expect(request.body).toMatchObject(withoutPaging(page.drillRequests()[0].body));
    expect(request.body).not.toHaveProperty('cursor');
    expect(request.body).not.toHaveProperty('limit');
  });

  // @spec RPT-DRILL-018
  it('exports the refreshed figure when the page refreshed the figure after an asOfIso refusal', async () => {
    const target = periodTarget({ asOfIso: EXPIRED_AS_OF_ISO });
    const page = await openDrill({
      target,
      drill: [
        reply(422, { error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields: { asOfIso: 'asOfIso must be within the last 24 hours.' }, details: { requestId: 'req-drill-asOfIso' } } }),
        reply(200, drillBody([evaluationRow('EV-2001')], { storeEpoch: REFRESHED_EPOCH })),
      ],
      metrics: reply(200, { data: { values: [refreshedFigure(target.key)] }, meta: { storeEpoch: REFRESHED_EPOCH, storeRev: 43, nextChangeAtIso: null } }),
    });
    await settle(40);
    expect(page.drillRequests()).toHaveLength(2);

    await exportThroughDialog(clicker());
    const [request] = page.exportRequests();
    expect(request.body).toMatchObject({ key: target.key, part: 'population', asOfIso: START_ISO, storeEpoch: REFRESHED_EPOCH, fp: REFRESHED_FP });
    expect(request.body.asOfIso).not.toBe(EXPIRED_AS_OF_ISO);
  });
});

describe('no export for QAS and Operational Personnel', () => {
  // The drill-page half of UI-WORK-EXPORT-006 (the list and table halves are area B3's).
  // @spec RPT-DRILL-018, UI-WORK-EXPORT-006
  it.each([
    ['qas', 'queue.my_drafts'],
    ['ops_personnel', 'queue.my_coaching'],
  ])('shows %s the drill rows with no export control and sends no export request', async (role, key) => {
    const page = await openDrill({ role, target: ownQueueTarget(key), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    expect(textOf(mainRegion())).toContain('EV-1040');
    expect(within(mainRegion()).queryByRole('button', { name: /export/i })).toBeNull();
    expect(exportControls()).toEqual([]);
    expect(page.anyExportRequests()).toEqual([]);
  });
});
