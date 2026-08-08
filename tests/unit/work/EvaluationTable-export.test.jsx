// "Export CSV" on the Evaluations list and the pipeline table view (sub-slice
// 11b, area B3, decisions G268, G269, G272 and G273), through the real App:
// the one always-visible "Export CSV" control in the evaluation table toolbar
// for QA Lead, Operational Lead, Program Director and Administrator, never
// hidden behind selection; the selection column with 24 px hit areas for
// every export role; with no rows ticked, the export of the full filtered
// set across all pages as `{ kind: "filter", filter, sort }` built from the
// same filter as the shown list; with rows ticked, the export of exactly
// those rows as `{ kind: "ids", ids }`, kept selected after the export; no
// "Select all {n} matching" banner and no "Changed since selected" tag for a
// reader whose only use of the selection is export; no control on the board
// view, Recently deleted, My evaluations (QAS) or My coaching (Operational
// Personnel); and the sort the export sends is the list's sort key.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions and
// Export: Export, Selection scope; Table View and List Conventions; Filter
// Chips and URL State), docs/intent/reporting/reporting-design.md (All
// Evaluations List; CSV Export, Export requests: `POST
// /api/exports/evaluations` with `{ "kind": "filter", "filter": { list
// parameters as arrays }, "sort" }` or `{ "kind": "ids", "ids": [...] }`, no
// Idempotency-Key, answer `200 { data: { fileName, csv, rowCount, excluded },
// meta }`) and decisions G268 to G273 in docs/research/slice11/decisions-11.md.
//
// Contract relied on where the designs leave the DOM open (plan notes for
// 11b B2 and B3):
//   - the control is a button named "Export CSV" inside main; it opens the
//     export dialog (role dialog or alertdialog) of src/work/ExportCsv.jsx,
//     which names the row set as "All {n} matching" or "{k} selected"; its
//     last button that is not Cancel or Close sends the export; the result
//     state reads "Exported {n} rows." and offers Close;
//   - the file is saved from a Blob (URL.createObjectURL and an anchor
//     click), stubbed here; the file contents are the server's (area A12).
// The scripted list server is the one of bulk-selection.test.jsx (copied, not
// imported): opaque cursors "cur-{offset}", a status filter and meta.total.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every ID, name and
// MRN is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { decodeEvaluationFilter, EVALUATION_SORT_KEYS } from '../../../src/domain/evaluationFilter.js';
import { maskMrn } from '../../../src/domain/masking.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { EVALUATION_COLUMNS } from '../../../src/work/EvaluationTable.jsx';
import { createFakeApi, reply, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const EXPORT_PATH = '/api/exports/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const EMPTY_MY_WORK = { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } };
const FILE_NAME = 'groundline-evaluations-20261008-1200.csv';

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const EXPORT_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const TABLE_VIEWS = [
  ['the Evaluations list', '#/evaluations'],
  ['the pipeline table view', '#/pipeline?view=table'],
];
const CN_A = 'CN-01JA4M3Z8K0000000000000007';
const PAGE = 25;
const EXPORT_CSV = /^Export CSV$/;
const PAGING_PARAMS = new Set(['cursor', 'limit']);

// ---------------------------------------------------------------------------
// Rows and the scripted server

function evId(n) {
  return `EV-${1000 + n}`;
}

/** An EvaluationSummary row (EVAL design EvaluationSummary). */
function summaryRow(n, { status = 'submitted', version = 3, score = 92 } = {}) {
  return {
    id: evId(n),
    version,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_A,
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
    assignedOpsUserId: status === 'coaching_delivered' || status === 'assigned_ops' ? userId(3) : null,
    score,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    mrnMasked: maskMrn(`SYN-${String(700000 + n)}`),
    encounterTypeId: null,
    encounterLocal: '2026-10-02T09:30',
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    timezone: 'America/New_York',
    createdAtIso: '2026-10-02T14:00:00.000Z',
    updatedAtIso: '2026-10-07T12:00:00.000Z',
    coachingDraftSavedAtIso: null,
    allowedActions: [],
    activeAttempt: null,
  };
}

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

function paramsOf(request) {
  return new URLSearchParams(request.query ?? '');
}

/** The rows a status filter (comma list or array) keeps, in insertion order. */
function matching(status) {
  const rows = [...server.rows.values()];
  if (!status || status.length === 0) return rows;
  const wanted = Array.isArray(status) ? status : String(status).split(',');
  return rows.filter((row) => wanted.includes(row.status));
}

/** GET /api/evaluations over server.rows: `?ids=` reads, a status filter, opaque cursors "cur-{offset}" and meta.total. */
function listResponder(request) {
  const q = paramsOf(request);
  if (q.has('ids')) {
    const wanted = q.get('ids').split(',');
    return reply(200, { data: [...server.rows.values()].filter((row) => wanted.includes(row.id)), meta: meta({ nextCursor: null }) });
  }
  const rows = matching(q.get('status'));
  const limit = Number(q.get('limit') ?? PAGE);
  const offset = q.get('cursor') ? Number(q.get('cursor').replace('cur-', '')) : 0;
  const page = rows.slice(offset, offset + limit);
  const nextCursor = offset + limit < rows.length ? `cur-${offset + limit}` : null;
  return reply(200, { data: page, meta: meta({ nextCursor, total: rows.length, excluded: {} }) });
}

/** POST /api/exports/evaluations: a filter export of every match, or the IDs that exist. */
function exportResponder(request) {
  const body = request.body ?? {};
  const rows = body.kind === 'ids' ? (body.ids ?? []).map((id) => server.rows.get(id)).filter(Boolean) : matching(body.filter?.status);
  const missing = body.kind === 'ids' ? (body.ids ?? []).length - rows.length : 0;
  const csv = `﻿Evaluation ID,Status\r\n${rows.map((row) => `${row.id},${row.status}\r\n`).join('')}`;
  return reply(200, {
    data: { fileName: FILE_NAME, csv, rowCount: rows.length, excluded: missing > 0 ? { not_available: missing } : {} },
    meta: { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, auditEventIds: ['AUD-01JA4M3Z8K0000000000000001'] },
  });
}

function put(rows) {
  for (const row of rows) server.rows.set(row.id, row);
}

function authMeFor(role) {
  return {
    data: {
      user: {
        id: userId(ROLE_KEYS.indexOf(role) + 1),
        name: `Test ${role}`,
        email: `${role}@test.local`,
        role,
        programCodes: role === 'administrator' ? [] : ['HAVEN'],
        capabilities: [...capabilitiesFor(role)],
      },
      session: { ...SESSION_INFO },
    },
  };
}

function bootstrapOf(authMe) {
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  return bootstrap;
}

/** Render the real App signed in as `role` at `hash` with the live stream open. */
async function openApp(role, hash, { width = 1600 } = {}) {
  setViewportWidth(width);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapOf(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  fake.on('GET', LIST_PATH, listResponder);
  fake.on('POST', EXPORT_PATH, exportResponder);
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash });
  await screen.findByRole('banner', {}, FIND);
  await screen.findByRole('heading', { level: 1 }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return { fake, stream, user: userEvent.setup() };
}

async function emitChange(stream, changes) {
  server.storeRev += 1;
  const { payload, id } = changeEvent(server.storeRev, changes);
  await act(async () => {
    stream.emit('change', payload, { id });
  });
}

/** List page reads (not the live client's `?ids=` refetches). */
function listRequests(fake) {
  return fake.requestsTo('GET', LIST_PATH).filter((request) => !paramsOf(request).has('ids'));
}

/** The EvaluationFilter of a list read, its paging parameters removed. */
function listFilterOf(request) {
  const query = Object.fromEntries([...paramsOf(request)].filter(([name]) => !PAGING_PARAMS.has(name)));
  return decodeEvaluationFilter(query);
}

/** The EvaluationFilter of a filter export body: its arrays plus its sort. */
function exportFilterOf(body) {
  return decodeEvaluationFilter({ ...body.filter, ...(body.sort ? { sort: body.sort } : {}) });
}

// ---------------------------------------------------------------------------
// DOM helpers

function main() {
  return screen.getByRole('main');
}

async function findTable() {
  return within(main()).findByRole('table', {}, FIND);
}

function queryRow(id) {
  const table = main().querySelector('table');
  return [...(table?.querySelectorAll('tbody tr') ?? [])].find((tr) => within(tr).queryAllByRole('link').some((link) => link.textContent.trim() === id)) ?? null;
}

async function findRow(id) {
  return waitFor(() => {
    const row = queryRow(id);
    if (!row) throw new Error(`No row for ${id}`);
    return row;
  }, FIND);
}

async function rowCheckbox(id) {
  return within(await findRow(id)).getByRole('checkbox');
}

async function headerCheckbox() {
  const table = await findTable();
  return within(table.querySelector('thead')).getByRole('checkbox');
}

function checked(box) {
  return box.getAttribute('aria-checked') === 'true' || box.checked === true;
}

function queryExportButton() {
  return within(main()).queryByRole('button', { name: EXPORT_CSV });
}

async function findExportButton() {
  return within(main()).findByRole('button', { name: EXPORT_CSV }, FIND);
}

/** Every control anywhere on the page whose name offers an export. */
function queryAnyExportControl() {
  return [...screen.queryAllByRole('button'), ...screen.queryAllByRole('menuitem'), ...screen.queryAllByRole('link')].filter((el) =>
    /\bexport\b/i.test(el.getAttribute('aria-label') ?? el.textContent ?? ''),
  );
}

function queryExportDialog() {
  return [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')].find((el) => /export/i.test(el.textContent ?? '')) ?? null;
}

async function findExportDialog() {
  return waitFor(() => {
    const dialog = queryExportDialog();
    if (!dialog) throw new Error('No export dialog');
    return dialog;
  }, FIND);
}

function nameOf(button) {
  return (button.getAttribute('aria-label') ?? button.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Open the export dialog, check the row set it names, send, and return the request and the dialog. */
async function exportFromToolbar(user, fake, rowSet) {
  const before = fake.requestsTo('POST', EXPORT_PATH).length;
  await user.click(await findExportButton());
  const dialog = await findExportDialog();
  expect(dialog.textContent).toMatch(rowSet);
  const send = within(dialog)
    .getAllByRole('button')
    .filter((button) => !/^(cancel|close)$/i.test(nameOf(button)))
    .at(-1);
  await user.click(send);
  await waitFor(() => expect(fake.requestsTo('POST', EXPORT_PATH)).toHaveLength(before + 1), FIND);
  return { request: fake.requestsTo('POST', EXPORT_PATH).at(-1), dialog };
}

async function closeExportDialog(user) {
  const dialog = await findExportDialog();
  const close = within(dialog)
    .getAllByRole('button')
    .find((button) => /^close$/i.test(nameOf(button)));
  await user.click(close);
  await waitFor(() => expect(queryExportDialog()).toBeNull(), FIND);
}

function hashParams() {
  return new URLSearchParams(window.location.hash.split('?')[1] ?? '');
}

// ---------------------------------------------------------------------------

const realCreateObjectUrl = URL.createObjectURL;
const realRevokeObjectUrl = URL.revokeObjectURL;

beforeEach(() => {
  resetBrowserState();
  window.sessionStorage.clear();
  server = { rows: new Map(), storeRev: 42 };
  // jsdom has no Blob URLs; the saved file is the export module's (area B2), not this file's.
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost:5174/export-1');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  live?.restore();
  live = undefined;
  URL.createObjectURL = realCreateObjectUrl;
  URL.revokeObjectURL = realRevokeObjectUrl;
  resetAppGlobals();
  resetBrowserState();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe('"Export CSV" in the evaluation table toolbar', () => {
  const cases = EXPORT_ROLES.flatMap((role) => TABLE_VIEWS.map(([where, hash]) => [role, where, hash]));

  // @spec UI-WORK-EXPORT-001, UI-WORK-TABLE-023
  it.each(cases)('shows %s "Export CSV" on %s with no row selected, keeps it once rows are ticked, and gives the rows 24 px selection checkboxes', async (role, _, hash) => {
    put([summaryRow(1), summaryRow(2), summaryRow(3)]);
    const { user } = await openApp(role, hash);
    await findRow(evId(1));
    expect(await findExportButton()).toBeTruthy();

    // The selection column: a header checkbox and one checkbox per row, each the design-system 24 by 24 px hit area.
    const boxes = [await headerCheckbox(), await rowCheckbox(evId(1)), await rowCheckbox(evId(2)), await rowCheckbox(evId(3))];
    for (const box of boxes) {
      expect(box.getAttribute('data-slot'), box.outerHTML).toBe('checkbox');
      expect(box.className, box.outerHTML).toMatch(/\bsize-6\b/);
    }

    await user.click(await rowCheckbox(evId(2)));
    await waitFor(() => expect(checked(queryRow(evId(2)).querySelector('[role="checkbox"], input[type="checkbox"]'))).toBe(true), FIND);
    expect(queryExportButton()).not.toBeNull();
  });

  // @spec UI-WORK-EXPORT-001, UI-WORK-EXPORT-012
  it('shows no "Export CSV" on the pipeline board view, which has no table toolbar', async () => {
    put([summaryRow(1), summaryRow(2)]);
    await openApp('qa_lead', '#/pipeline?view=board');
    await waitFor(() => expect(main().querySelector('[data-slot="board-column"]')).not.toBeNull(), FIND);
    expect(queryExportButton()).toBeNull();
    expect(queryAnyExportControl()).toEqual([]);
  });

  // @spec UI-WORK-EXPORT-001, UI-WORK-EXPORT-012
  it('shows the Administrator no "Export CSV" on Recently deleted', async () => {
    put([summaryRow(1, { status: 'draft' })]);
    const { fake } = await openApp('administrator', '#/deleted');
    await waitFor(() => expect(listRequests(fake).length).toBeGreaterThan(0), FIND);
    await findRow(evId(1));
    expect(queryExportButton()).toBeNull();
    expect(queryAnyExportControl()).toEqual([]);
  });

  // @spec UI-WORK-EXPORT-006, UI-WORK-TABLE-023
  it.each([
    ['qas', 'My evaluations'],
    ['ops_personnel', 'My coaching'],
  ])('shows %s on %s no export control and no selection column', async (role, title) => {
    put([summaryRow(1), summaryRow(2, { status: 'coaching_delivered' }), summaryRow(3, { status: 'assigned_ops' })]);
    const { fake } = await openApp(role, '#/evaluations');
    await within(main()).findByRole('heading', { level: 1, name: title }, FIND);
    await waitFor(() => expect(listRequests(fake).length).toBeGreaterThan(0), FIND);
    await within(main()).findAllByRole('table', {}, FIND);
    expect(queryExportButton()).toBeNull();
    expect(queryAnyExportControl()).toEqual([]);
    for (const table of within(main()).getAllByRole('table')) expect(within(table).queryAllByRole('checkbox')).toEqual([]);
    expect(fake.requestsTo('POST', EXPORT_PATH)).toEqual([]);
  });
});

describe('with no rows selected: every matching row, across all pages', () => {
  // @spec UI-WORK-EXPORT-002, RPT-LIST-039, UI-WORK-FILTER-008
  it.each([
    ['qa_lead', '#/evaluations?status=submitted&sort=-score'],
    ['ops_lead', '#/evaluations?status=submitted&sort=-score'],
    ['program_director', '#/pipeline?view=table&status=submitted'],
  ])('exports as %s on %s the full filtered set from a later page, with the same filter as the shown list', async (role, hash) => {
    put([...Array.from({ length: 30 }, (_, i) => summaryRow(i + 1)), summaryRow(31, { status: 'closed' })]);
    const { fake, user } = await openApp(role, hash);
    await findRow(evId(1));
    await user.click(within(main()).getByRole('button', { name: /^Next\b/i }));
    await findRow(evId(26));
    expect(hashParams().get('cursor')).toBe('cur-25');

    const { request, dialog } = await exportFromToolbar(user, fake, /\bAll 30 matching\b/);
    expect(request.query ?? '').toBe('');
    expect(request.headers['idempotency-key']).toBeUndefined();
    expect(request.body.kind).toBe('filter');
    expect(request.body).not.toHaveProperty('ids');
    for (const key of ['cursor', 'limit']) {
      expect(request.body, key).not.toHaveProperty(key);
      expect(request.body.filter, key).not.toHaveProperty(key);
    }
    // One filter for the list and the export: the last list read and the export body decode alike.
    const shown = listFilterOf(listRequests(fake).at(-1));
    expect(shown.filter.status).toEqual(['submitted']);
    expect(exportFilterOf(request.body)).toEqual(shown);

    await within(dialog).findByText(/Exported 30 rows\./, {}, FIND);
  });
});

describe('with rows selected: exactly the ticked rows', () => {
  // @spec UI-WORK-EXPORT-003, RPT-LIST-040
  it.each([
    ['qa_lead', '#/evaluations?status=submitted'],
    ['program_director', '#/evaluations?status=submitted'],
    ['administrator', '#/pipeline?view=table&status=submitted'],
  ])('exports as %s on %s the three ticked rows by ID and keeps them selected afterwards', async (role, hash) => {
    put(Array.from({ length: 10 }, (_, i) => summaryRow(i + 1)));
    const { fake, user } = await openApp(role, hash);
    for (const n of [2, 5, 7]) await user.click(await rowCheckbox(evId(n)));

    const { request, dialog } = await exportFromToolbar(user, fake, /\b3 selected\b/);
    expect(request.body.kind).toBe('ids');
    expect(request.body).not.toHaveProperty('filter');
    expect([...request.body.ids].sort()).toEqual([evId(2), evId(5), evId(7)]);
    await within(dialog).findByText(/Exported 3 rows\./, {}, FIND);

    await closeExportDialog(user);
    for (const n of [2, 5, 7]) expect(checked(await rowCheckbox(evId(n))), evId(n)).toBe(true);
    for (const n of [1, 3]) expect(checked(await rowCheckbox(evId(n))), evId(n)).toBe(false);
    expect(queryExportButton()).not.toBeNull();
  });

  // @spec UI-WORK-EXPORT-003, RPT-LIST-040
  it('exports the rows ticked on two pages of the same list', async () => {
    put(Array.from({ length: 40 }, (_, i) => summaryRow(i + 1)));
    const { fake, user } = await openApp('ops_lead', '#/evaluations?status=submitted');
    await user.click(await rowCheckbox(evId(3)));
    await user.click(within(main()).getByRole('button', { name: /^Next\b/i }));
    await user.click(await rowCheckbox(evId(30)));

    const { request } = await exportFromToolbar(user, fake, /\b2 selected\b/);
    expect(request.body.kind).toBe('ids');
    expect([...request.body.ids].sort()).toEqual([evId(3), evId(30)]);
  });
});

describe('selection for readers who only export', () => {
  // @spec UI-WORK-EXPORT-003, UI-WORK-TABLE-023, UI-WORK-EXPORT-014
  it('offers an Operational Lead who selects the page no "Select all matching" banner and no bulk action, and exports that page', async () => {
    put(Array.from({ length: 30 }, (_, i) => summaryRow(i + 1)));
    const { fake, user } = await openApp('ops_lead', '#/evaluations?status=submitted');
    await findRow(evId(1));
    await user.click(await headerCheckbox());
    await waitFor(() => expect(checked(queryRow(evId(25)).querySelector('[role="checkbox"], input[type="checkbox"]'))).toBe(true), FIND);

    expect(within(main()).queryByRole('button', { name: /^Select (all \d+ matching|the first)/ })).toBeNull();
    for (const action of [ACTION_LABELS.bulkAssignToOperations, ACTION_LABELS.bulkAcceptCoaching]) {
      expect(within(main()).queryByRole('button', { name: new RegExp(`^${action}\\b`) }), action).toBeNull();
    }

    const { request } = await exportFromToolbar(user, fake, /\b25 selected\b/);
    expect(request.body.ids).toHaveLength(25);
  });

  // @spec UI-WORK-EXPORT-003, UI-WORK-EXPORT-014
  it('shows a Program Director no "Changed since selected" tag when a ticked row changes', async () => {
    put([summaryRow(1, { version: 3 }), summaryRow(2, { version: 3 })]);
    const { fake, stream, user } = await openApp('program_director', '#/evaluations?status=submitted');
    await user.click(await rowCheckbox(evId(1)));
    const reads = listRequests(fake).length;

    server.rows.set(evId(1), { ...server.rows.get(evId(1)), version: 4, updatedAtIso: '2026-10-07T13:00:00.000Z' });
    await emitChange(stream, [{ collection: 'evaluations', id: evId(1), version: 4, op: 'updated' }]);
    await waitFor(() => expect(listRequests(fake).length).toBeGreaterThan(reads), FIND);
    await waitFor(() => expect(checked(queryRow(evId(1)).querySelector('[role="checkbox"], input[type="checkbox"]'))).toBe(true), FIND);
    expect(queryRow(evId(1)).textContent).not.toMatch(/Changed since selected/);

    const { request } = await exportFromToolbar(user, fake, /\b1 selected\b/);
    expect(request.body.ids).toEqual([evId(1)]);
  });
});

describe('sorting and the exported order', () => {
  // @spec RPT-LIST-044
  it('declares a sort only on columns whose sort key is a list sort key', () => {
    const sortable = EVALUATION_COLUMNS.filter((column) => column.sortKey !== undefined);
    expect(sortable.length).toBeGreaterThan(0);
    for (const column of sortable) expect(EVALUATION_SORT_KEYS, column.key).toContain(column.sortKey);
  });

  // @spec RPT-LIST-033, RPT-LIST-044, UI-WORK-FILTER-008
  it('sends the export the sort key of the clicked header, the same the list was read with, never a display string', async () => {
    put([summaryRow(1, { score: 100 }), summaryRow(2, { score: 9.5 }), summaryRow(3, { score: 80 })]);
    const { fake, user } = await openApp('administrator', '#/evaluations?status=submitted');
    const table = await findTable();
    const scoreHeader = within(table)
      .getAllByRole('columnheader')
      .find((th) => th.textContent.replace(/\s+/g, ' ').trim().startsWith('Score'));
    const before = listRequests(fake).length;
    await user.click(within(scoreHeader).getByRole('button'));
    await waitFor(() => expect(listRequests(fake).length).toBeGreaterThan(before), FIND);
    const sort = paramsOf(listRequests(fake).at(-1)).get('sort');
    expect(EVALUATION_SORT_KEYS).toContain(sort.replace(/^-/, ''));

    const { request } = await exportFromToolbar(user, fake, /\bAll 3 matching\b/);
    expect(request.body.sort).toBe(sort);
    expect(request.body).not.toHaveProperty('columns');
    expect(exportFilterOf(request.body)).toEqual(listFilterOf(listRequests(fake).at(-1)));
  });
});
