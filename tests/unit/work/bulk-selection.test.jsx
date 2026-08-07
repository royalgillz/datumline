// Bulk selection on the evaluation tables (sub-slice 5c, area A2): the
// selection state src/work/selection.js holds (IDs with the versions seen),
// and, through the real App, the QA Lead's selection on the Evaluations list
// (#/evaluations) and the pipeline table view (#/pipeline?view=table): the
// bulk bar with the selected count and the bulk actions, the request sent as
// explicit items with the versions seen at selection and never as a filter,
// 1 to 100 items, the selection kept across cursor paging and cleared on a
// filter or view change (after the unsaved-changes guard when a side panel
// form is dirty), the "Select all {n} matching" and "Select the first 100
// (current sort)" banner, "Changed since selected" and a revoked row leaving
// the selection with a note.
//
// Staged under tests/_pending/unit/work/; the 5c pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions and
// Export: the bulk bar, Selection scope, Live changes to selected rows,
// Confirmation; Decisions "Bulk request": explicit IDs with the versions the
// user saw, at most 100), the evaluation-workflow design (Bulk actions:
// bodies `{ items: [{ id, baseVersion }], assignedOpsUserId, instructions? }`
// and `{ items: [{ id, baseVersion }], comment? }`; per-item `200` with
// `data.results[]`), the data-platform design (Live updates: a `revoked` ref)
// and decisions G127 (both bulk actions ship in slice 5) and G129 (module
// names) in docs/research/slice5/decisions-5.md.
//
// Module contract under test (plan notes for 5c A2, G129):
//   src/work/selection.js exports useTableSelection(listKey) returning
//   { ids: Map<id, version>, toggle, selectPage, selectMatching, clear }.
//   Contract choices where no design fixes the detail: toggle(row),
//   selectPage(rows) and selectMatching(rows) take EvaluationSummary rows
//   ({ id, version, ... }); selectPage adds the rows, selectMatching makes the
//   selection exactly the rows given; a new listKey (filters or view, never
//   the cursor) starts an empty selection.
//   The bulk bar (src/work/BulkBar.jsx) shows "{n} selected" and the action
//   buttons by their ACTION_LABELS ("Assign to Operations", "Accept and
//   close"); the confirm dialog is the ConfirmDialog (role alertdialog) whose
//   last button confirms. The dialogs' contents are area A3's.
//   The "Select all matching" fetch is one list query read with the shown
//   filters and sort, no cursor, and a limit of at most 200 (the server's
//   largest).
//
// The unsaved-changes guard case replaces src/work/PipelineSidePanel.jsx with
// a side panel double that registers one form through the real registry
// (src/shell/unsavedChanges.jsx), so the guard is the real PipelinePage
// guard without depending on the review panel's DOM (area A1).
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every ID, name and
// MRN is fictional.

import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { maskMrn } from '../../../src/domain/masking.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { useTableSelection } from '../../../src/work/selection.js';
import { createFakeApi, reply, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { dialogButton, findUnsavedChangesDialog, queryUnsavedChangesDialog } from '../helpers/registered-form.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

// A side panel double holding one registered form, built in the App's module graph (see the header).
const sidePanelMock = vi.hoisted(() => async (importOriginal) => {
  const [original, React, registry] = await Promise.all([importOriginal(), import('react'), import('../../../src/shell/unsavedChanges.jsx')]);
  const h = React.createElement;
  function SidePanelDouble({ evaluationId }) {
    const [value, setValue] = React.useState('');
    const latest = React.useRef(value);
    latest.current = value;
    registry.useUnsavedChanges({
      id: `side-panel-${evaluationId}`,
      label: 'Side panel decision',
      isDirty: value !== '',
      text: () => latest.current,
      preservedText: () => latest.current,
    });
    return h(
      'section',
      { 'aria-label': `Side panel ${evaluationId}`, 'data-side-panel-double': evaluationId },
      h('label', null, 'Decision notes', h('textarea', { value, onChange: (event) => setValue(event.target.value) })),
    );
  }
  return { ...original, PipelineSidePanel: SidePanelDouble };
});
vi.mock('../../../src/work/PipelineSidePanel.jsx', sidePanelMock);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the double and the App share one registry and session.
beforeEach(() => {
  vi.doMock('../../../src/work/PipelineSidePanel.jsx', sidePanelMock);
});

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const ACCEPT_PATH = '/api/evaluations/actions/bulkAcceptCoaching';
const ASSIGN_PATH = '/api/evaluations/actions/bulkAssignToOperations';
const EMPTY_MY_WORK = { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } };

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const ROLE_NAMES = { qas: 'Test QAS', qa_lead: 'Test QA Lead' };
const CN_A = 'CN-01JA4M3Z8K0000000000000007';
const ASSIGN = ACTION_LABELS.bulkAssignToOperations;
const ACCEPT = ACTION_LABELS.bulkAcceptCoaching;
const PAGE = 25;

const ALLOWED = Object.freeze({
  submitted: ['closeNotEscalated', 'returnForRework', 'assignToOperations'],
  coaching_delivered: ['acceptCoaching', 'returnCoaching'],
});

// ---------------------------------------------------------------------------
// Rows and the scripted server

function evId(n) {
  return `EV-${1000 + n}`;
}

/** An EvaluationSummary row (EVAL design EvaluationSummary). */
function summaryRow(n, { status = 'coaching_delivered', version = 3 } = {}) {
  return {
    id: evId(n),
    version,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_A,
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
    assignedOpsUserId: status === 'coaching_delivered' ? userId(3) : null,
    score: 92,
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
    allowedActions: ALLOWED[status] ?? [],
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

/**
 * GET /api/evaluations over server.rows (in insertion order, the server's
 * order for any sort): `?ids=` reads, a status filter, opaque cursors
 * "cur-{offset}" and meta.total. `server.matchingOverride(rows, query)` may
 * change the answer of a read with no cursor and a limit above the page size
 * (the select-all fetch).
 */
function listResponder(request) {
  const q = paramsOf(request);
  let rows = [...server.rows.values()];
  if (q.has('ids')) {
    const wanted = q.get('ids').split(',');
    const found = rows.filter((row) => wanted.includes(row.id));
    const missing = wanted.filter((id) => !found.some((row) => row.id === id));
    return reply(200, { data: found, meta: meta({ nextCursor: null, ...(missing.length ? { missing } : {}) }) });
  }
  const status = q.get('status');
  if (status) rows = rows.filter((row) => status.split(',').includes(row.status));
  const limit = Number(q.get('limit') ?? PAGE);
  const offset = q.get('cursor') ? Number(q.get('cursor').replace('cur-', '')) : 0;
  if (!q.has('cursor') && limit > PAGE && server.matchingOverride) rows = server.matchingOverride(rows, q);
  const page = rows.slice(offset, offset + limit);
  const nextCursor = offset + limit < rows.length ? `cur-${offset + limit}` : null;
  return reply(200, { data: page, meta: meta({ nextCursor, total: rows.length, excluded: {} }) });
}

/** POST of a bulk action: every item applied, each applied record one version on. */
function bulkResponder(nextStatus) {
  return (request) => {
    server.storeRev += 1;
    const results = (request.body?.items ?? []).map(({ id, baseVersion }) => {
      const row = server.rows.get(id) ?? summaryRow(0);
      return { id, outcome: 'applied', record: { ...row, id, version: Number(baseVersion) + 1, status: nextStatus, allowedActions: [] } };
    });
    return reply(200, { data: { results }, meta: { ...meta(), auditEventIds: [], idempotentReplay: false } });
  };
}

function put(rows) {
  for (const row of rows) server.rows.set(row.id, row);
}

function authMeFor(role) {
  return {
    data: {
      user: {
        id: userId(ROLE_KEYS.indexOf(role) + 1),
        name: ROLE_NAMES[role] ?? `Test ${role}`,
        email: `${role}@test.local`,
        role,
        programCodes: ['HAVEN'],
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
async function openApp(role = 'qa_lead', hash = '#/evaluations', { width = 1600 } = {}) {
  setViewportWidth(width);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapOf(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  fake.on('GET', LIST_PATH, listResponder);
  fake.on('POST', ACCEPT_PATH, bulkResponder('closed'));
  fake.on('POST', ASSIGN_PATH, bulkResponder('assigned_ops'));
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

/** List page reads and select-all reads (not the live client's `?ids=` refetches). */
function listRequests(fake) {
  return fake.requestsTo('GET', LIST_PATH).filter((request) => !paramsOf(request).has('ids'));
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

/** The row card (below 768 px) whose evaluation link reads `id`, or null. */
function queryCard(id) {
  return [...main().querySelectorAll('li')].find((li) => within(li).queryAllByRole('link').some((link) => link.textContent.trim() === id)) ?? null;
}

async function findCard(id) {
  return waitFor(() => {
    const card = queryCard(id);
    if (!card) throw new Error(`No card for ${id}`);
    return card;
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
  return box.getAttribute('aria-checked') === 'true';
}

async function toggleRow(user, id) {
  await user.click(await rowCheckbox(id));
}

/** The bulk bar count, "{n} selected". */
async function expectSelected(n) {
  await within(main()).findAllByText(new RegExp(`\\b${n} selected\\b`), {}, FIND);
}

/** The first element showing a selected count, or null. */
function queryAnySelectedCount() {
  return within(main()).queryAllByText(/\b\d+ selected\b/)[0] ?? null;
}

function barButton(name) {
  return within(main()).queryByRole('button', { name: new RegExp(`^${name}\\b`) });
}

function hashParams() {
  return new URLSearchParams(window.location.hash.split('?')[1] ?? '');
}

/** Run Accept and close from the bulk bar through its confirm dialog; the request body. */
async function sendAcceptAndClose(user, fake) {
  const before = fake.requestsTo('POST', ACCEPT_PATH).length;
  await user.click(barButton(ACCEPT));
  const dialog = await screen.findByRole('alertdialog', {}, FIND);
  const confirm = within(dialog)
    .getAllByRole('button')
    .filter((button) => !/^(cancel|close)$/i.test(button.textContent.trim()))
    .at(-1);
  await user.click(confirm);
  await waitFor(() => expect(fake.requestsTo('POST', ACCEPT_PATH)).toHaveLength(before + 1), FIND);
  return fake.requestsTo('POST', ACCEPT_PATH).at(-1);
}

beforeEach(() => {
  resetBrowserState();
  window.sessionStorage.clear();
  server = { rows: new Map(), storeRev: 42, matchingOverride: null };
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe('useTableSelection: a set of IDs with their versions', () => {
  const rows = [summaryRow(1, { version: 3 }), summaryRow(2, { version: 7 }), summaryRow(3, { version: 1 })];

  function renderSelection(listKey = 'status=coaching_delivered&sort=score') {
    const wrapper = ({ children }) => (
      <SessionProvider user={{ id: userId(2), name: 'Test QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] }} capabilities={capabilitiesFor('qa_lead')}>
        {children}
      </SessionProvider>
    );
    return renderHook(({ key }) => useTableSelection(key), { initialProps: { key: listKey }, wrapper });
  }

  const entries = (result) => [...result.current.ids.entries()].sort(([a], [b]) => a.localeCompare(b));

  // @spec UI-WORK-BULK-007
  it('holds each selected row as its ID with the version it had when selected', () => {
    const { result } = renderSelection();
    expect(result.current.ids).toBeInstanceOf(Map);
    expect(result.current.ids.size).toBe(0);
    act(() => result.current.toggle(rows[1]));
    expect(entries(result)).toEqual([[evId(2), 7]]);
    act(() => result.current.toggle(rows[1]));
    expect(result.current.ids.size).toBe(0);
  });

  // @spec UI-WORK-BULK-007, UI-WORK-BULK-008
  it('adds a page of rows with their versions, keeping rows selected earlier', () => {
    const { result } = renderSelection();
    const earlier = summaryRow(40, { version: 9 });
    act(() => result.current.toggle(earlier));
    act(() => result.current.selectPage(rows));
    expect(entries(result)).toEqual([[evId(1), 3], [evId(2), 7], [evId(3), 1], [evId(40), 9]]);
  });

  // @spec UI-WORK-BULK-007, UI-WORK-BULK-011
  it('makes the selection exactly the matching rows, and clears it', () => {
    const { result } = renderSelection();
    act(() => result.current.toggle(summaryRow(50, { version: 2 })));
    act(() => result.current.selectMatching(rows));
    expect(entries(result)).toEqual([[evId(1), 3], [evId(2), 7], [evId(3), 1]]);
    act(() => result.current.clear());
    expect(result.current.ids.size).toBe(0);
  });

  // @spec UI-WORK-BULK-008, UI-WORK-BULK-009
  it('keeps the selection while the list key stays the same and starts empty for a new list key', () => {
    const { result, rerender } = renderSelection('status=coaching_delivered&sort=score');
    act(() => result.current.selectPage(rows));
    rerender({ key: 'status=coaching_delivered&sort=score' });
    expect(result.current.ids.size).toBe(3);
    rerender({ key: 'status=submitted&sort=score' });
    expect(result.current.ids.size).toBe(0);
  });
});

describe('the bulk bar', () => {
  // @spec UI-WORK-BULK-001, UI-WORK-TABLE-023
  it.each([
    ['the Evaluations list', '#/evaluations'],
    ['the pipeline table view', '#/pipeline?view=table'],
  ])('shows the QA Lead the bar with the selected count and the bulk actions only while rows are selected, on %s', async (_, hash) => {
    put([summaryRow(1, { status: 'submitted' }), summaryRow(2, { status: 'coaching_delivered' }), summaryRow(3, { status: 'submitted' })]);
    const { user } = await openApp('qa_lead', hash);
    await findTable();
    expect(queryAnySelectedCount()).toBeNull();
    expect(barButton(ASSIGN)).toBeNull();
    expect(barButton(ACCEPT)).toBeNull();

    await toggleRow(user, evId(1));
    await expectSelected(1);
    await toggleRow(user, evId(2));
    await expectSelected(2);
    expect(barButton(ASSIGN)).not.toBeNull();
    expect(barButton(ACCEPT)).not.toBeNull();

    await toggleRow(user, evId(1));
    await toggleRow(user, evId(2));
    await waitFor(() => expect(queryAnySelectedCount()).toBeNull(), FIND);
    expect(barButton(ASSIGN)).toBeNull();
    expect(barButton(ACCEPT)).toBeNull();
  });

  // @spec UI-WORK-TABLE-023
  it('shows a QAS, who has no bulk action, no selection checkboxes', async () => {
    put([summaryRow(1, { status: 'submitted' }), summaryRow(2, { status: 'submitted' })]);
    await openApp('qas', '#/evaluations');
    const table = await findTable();
    await findRow(evId(1));
    expect(within(table).queryAllByRole('checkbox')).toEqual([]);
  });
});

describe('the bulk request', () => {
  // @spec UI-WORK-BULK-004, UI-WORK-BULK-005, UI-WORK-BULK-006
  it('sends the selected rows as explicit items with the versions seen, never a filter', async () => {
    put([summaryRow(1, { version: 3 }), summaryRow(2, { version: 8 }), summaryRow(3, { version: 5 })]);
    const { fake, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered');
    await findTable();
    await toggleRow(user, evId(1));
    await toggleRow(user, evId(3));
    await expectSelected(2);

    const request = await sendAcceptAndClose(user, fake);
    expect(request.query ?? '').toBe('');
    expect(Object.keys(request.body).filter((key) => key !== 'comment')).toEqual(['items']);
    const items = [...request.body.items].sort((a, b) => a.id.localeCompare(b.id));
    expect(items).toEqual([
      { id: evId(1), baseVersion: 3 },
      { id: evId(3), baseVersion: 5 },
    ]);
    for (const item of request.body.items) expect(Object.keys(item).sort()).toEqual(['baseVersion', 'id']);
  });

  // @spec UI-WORK-BULK-006
  it('offers no bulk action with nothing selected, so no request goes out with no items', async () => {
    put([summaryRow(1), summaryRow(2)]);
    const { fake } = await openApp('qa_lead', '#/evaluations');
    await findTable();
    await findRow(evId(1));
    expect(barButton(ACCEPT)).toBeNull();
    expect(barButton(ASSIGN)).toBeNull();
    expect(fake.requestsTo('POST', ACCEPT_PATH)).toHaveLength(0);
    expect(fake.requestsTo('POST', ASSIGN_PATH)).toHaveLength(0);
  });

  // @spec UI-WORK-BULK-006
  it('refuses to send more than 100 items when a selection grows past 100 across pages, and sends once it is back to 100', async () => {
    put(Array.from({ length: 125 }, (_, i) => summaryRow(i + 1)));
    const { fake, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered');
    await findTable();
    for (let page = 0; page < 5; page += 1) {
      await findRow(evId(page * PAGE + 1));
      await user.click(await headerCheckbox());
      await expectSelected((page + 1) * PAGE);
      if (page < 4) await user.click(within(main()).getByRole('button', { name: /^Next\b/i }));
    }

    await user.click(barButton(ACCEPT));
    const dialog = await screen.findByRole('alertdialog', {}, FIND);
    expect(dialog.textContent).toContain('One run acts on at most 100 evaluations, and this selection has 125 evaluations to send. Clear some rows and try again.');
    const confirm = within(dialog)
      .getAllByRole('button')
      .filter((button) => !/^(cancel|close)$/i.test(button.textContent.trim()))
      .at(-1);
    await user.click(confirm);
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    expect(fake.requestsTo('POST', ACCEPT_PATH)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), FIND);

    // The last page's 25 rows leave the selection: 100 rows, which one run may carry.
    await user.click(await headerCheckbox());
    await expectSelected(100);
    const request = await sendAcceptAndClose(user, fake);
    expect(request.body.items).toHaveLength(100);
    for (const post of fake.requestsTo('POST', ACCEPT_PATH)) expect(post.body.items.length).toBeLessThanOrEqual(100);
  });
});

describe('selection scope', () => {
  // @spec UI-WORK-BULK-008
  it('keeps the selection across cursor paging within the same filters and sort', async () => {
    put(Array.from({ length: 60 }, (_, i) => summaryRow(i + 1)));
    const { fake, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered');
    await findTable();
    await toggleRow(user, evId(2));
    await expectSelected(1);

    await user.click(within(main()).getByRole('button', { name: /^Next\b/i }));
    await findRow(evId(26));
    expect(hashParams().get('cursor')).toBe('cur-25');
    await expectSelected(1);
    await toggleRow(user, evId(30));
    await expectSelected(2);

    await user.click(within(main()).getByRole('button', { name: /^Previous\b/i }));
    expect(checked(await rowCheckbox(evId(2)))).toBe(true);
    await expectSelected(2);

    const request = await sendAcceptAndClose(user, fake);
    expect(request.body.items.map((item) => item.id).sort()).toEqual([evId(2), evId(30)]);
  });

  // @spec UI-WORK-BULK-009
  it('clears the selection when a filter changes on the Evaluations list', async () => {
    put([summaryRow(1), summaryRow(2), summaryRow(3)]);
    const { user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered');
    await findTable();
    await toggleRow(user, evId(1));
    await expectSelected(1);

    await user.click(within(main()).getByRole('button', { name: /^Remove / }));
    await waitFor(() => expect(hashParams().has('status')).toBe(false), FIND);
    await findRow(evId(1));
    await waitFor(() => expect(queryAnySelectedCount()).toBeNull(), FIND);
    expect(checked(await rowCheckbox(evId(1)))).toBe(false);
  });

  // @spec UI-WORK-BULK-009
  it('clears the selection when the pipeline view changes', async () => {
    put([summaryRow(1), summaryRow(2)]);
    const { user } = await openApp('qa_lead', '#/pipeline?view=table');
    await findTable();
    await toggleRow(user, evId(1));
    await expectSelected(1);

    await user.click(within(main()).getByRole('radio', { name: 'Board' }));
    await waitFor(() => expect(hashParams().get('view')).toBe('board'), FIND);
    await user.click(within(main()).getByRole('radio', { name: 'Table' }));
    await findRow(evId(1));
    expect(queryAnySelectedCount()).toBeNull();
    expect(checked(await rowCheckbox(evId(1)))).toBe(false);
  });

  // @spec UI-WORK-BULK-009
  it('asks the unsaved-changes guard before a filter change clears the selection while a side panel form is dirty', async () => {
    put([summaryRow(1), summaryRow(2)]);
    const { user } = await openApp('qa_lead', `#/pipeline?view=table&programCode=HAVEN&peek=${evId(2)}`);
    await findTable();
    await toggleRow(user, evId(1));
    await expectSelected(1);
    const notes = await within(main()).findByLabelText('Decision notes', {}, FIND);
    await user.type(notes, 'Halfway through a decision.');

    const clearAll = () => [...main().querySelectorAll('button')].find((button) => (button.textContent ?? '').trim() === 'Clear all');
    fireEvent.click(clearAll());
    // Stay: the filter and the selection are as they were.
    fireEvent.click(dialogButton(await findUnsavedChangesDialog(), 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    expect(hashParams().get('programCode')).toBe('HAVEN');
    await expectSelected(1);
    expect(checked(await rowCheckbox(evId(1)))).toBe(true);

    // Leave without saving: the filter changes and the selection clears.
    fireEvent.click(clearAll());
    fireEvent.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));
    await waitFor(() => expect(hashParams().has('programCode')).toBe(false), FIND);
    await waitFor(() => expect(queryAnySelectedCount()).toBeNull(), FIND);
    expect(checked(await rowCheckbox(evId(1)))).toBe(false);
  });
});

describe('select all matching', () => {
  // @spec UI-WORK-BULK-010, UI-WORK-BULK-011
  it('offers "Select all {n} matching" once the page is selected, fetches every match through the list query and shows the exact count', async () => {
    put(Array.from({ length: 60 }, (_, i) => summaryRow(i + 1, { version: 2 + (i % 3) })));
    // One matching row left between the page read and the select-all read: the count is what the fetch returned.
    server.matchingOverride = (rows) => rows.filter((row) => row.id !== evId(60));
    const { fake, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered&sort=score');
    await findTable();
    expect(within(main()).queryByRole('button', { name: /Select all \d+ matching/ })).toBeNull();

    await user.click(await headerCheckbox());
    await expectSelected(PAGE);
    const before = listRequests(fake).length;
    await user.click(await within(main()).findByRole('button', { name: /Select all 60 matching/ }, FIND));

    await expectSelected(59);
    const reads = listRequests(fake).slice(before);
    expect(reads, 'one list query read').toHaveLength(1);
    const q = paramsOf(reads[0]);
    expect(q.get('status')).toBe('coaching_delivered');
    expect(q.get('sort')).toBe('score');
    expect(q.has('cursor')).toBe(false);
    expect(Number(q.get('limit'))).toBeGreaterThanOrEqual(60);
    expect(Number(q.get('limit'))).toBeLessThanOrEqual(200);

    const request = await sendAcceptAndClose(user, fake);
    expect(request.body.items).toHaveLength(59);
    const sent = new Map(request.body.items.map((item) => [item.id, item.baseVersion]));
    for (const row of [...server.rows.values()].filter((r) => r.id !== evId(60))) expect(sent.get(row.id), row.id).toBe(row.version);
  });

  // @spec UI-WORK-BULK-010
  it('offers "Select all {n} matching" on a later page opened by a reload, from the total the list reports', async () => {
    put(Array.from({ length: 60 }, (_, i) => summaryRow(i + 1)));
    // A cursor in the hash with no history stack is a reload on the second page.
    const { user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered&cursor=cur-25');
    await findRow(evId(26));
    await user.click(await headerCheckbox());
    await expectSelected(PAGE);
    expect(await within(main()).findByRole('button', { name: /Select all 60 matching/ }, FIND)).toBeTruthy();
  });

  // @spec UI-WORK-BULK-010
  it('shows no "Select all" banner when every matching row is already on the page', async () => {
    put([summaryRow(1), summaryRow(2), summaryRow(3)]);
    const { user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered');
    await findTable();
    await user.click(await headerCheckbox());
    await expectSelected(3);
    expect(within(main()).queryByRole('button', { name: /^Select (all|the first)\b/ })).toBeNull();
    expect(main().textContent).not.toMatch(/on this page are selected/);
  });

  // @spec UI-WORK-BULK-012, UI-WORK-BULK-006
  it('offers "Select the first 100 (current sort)" when more than 100 match, says the rest need another run, and sends 100 items', async () => {
    put(Array.from({ length: 150 }, (_, i) => summaryRow(i + 1)));
    const { fake, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered&sort=score');
    await findTable();
    await user.click(await headerCheckbox());
    await expectSelected(PAGE);

    const first100 = await within(main()).findByRole('button', { name: /Select the first 100 \(current sort\)/ }, FIND);
    expect(main().textContent).toMatch(/another run/i);

    const before = listRequests(fake).length;
    await user.click(first100);
    await expectSelected(100);
    const read = listRequests(fake).slice(before).at(-1);
    expect(paramsOf(read).get('sort')).toBe('score');
    expect(paramsOf(read).get('status')).toBe('coaching_delivered');
    expect(paramsOf(read).has('cursor')).toBe(false);
    expect(Number(paramsOf(read).get('limit'))).toBeLessThanOrEqual(200);

    const request = await sendAcceptAndClose(user, fake);
    expect(request.body.items).toHaveLength(100);
    // The first 100 in the server's order for the current sort.
    expect(request.body.items.map((item) => item.id)).toEqual(Array.from({ length: 100 }, (_, i) => evId(i + 1)));
  });
});

describe('live changes to selected rows', () => {
  // @spec UI-WORK-BULK-013, UI-WORK-BULK-005
  it('marks a selected row "Changed since selected" when its record changes and still sends the version seen', async () => {
    put([summaryRow(1, { version: 3 }), summaryRow(2, { version: 4 })]);
    const { fake, stream, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered');
    await findTable();
    await toggleRow(user, evId(1));
    await expectSelected(1);
    expect((await findRow(evId(1))).textContent).not.toMatch(/Changed since selected/);

    server.rows.set(evId(1), { ...server.rows.get(evId(1)), version: 4, updatedAtIso: '2026-10-07T13:00:00.000Z' });
    await emitChange(stream, [{ collection: 'evaluations', id: evId(1), version: 4, op: 'updated' }]);
    await waitFor(() => expect(queryRow(evId(1))?.textContent ?? '').toMatch(/Changed since selected/), FIND);
    expect(queryRow(evId(2))?.textContent ?? '').not.toMatch(/Changed since selected/);
    expect(checked(await rowCheckbox(evId(1)))).toBe(true);

    const request = await sendAcceptAndClose(user, fake);
    expect(request.body.items).toEqual([{ id: evId(1), baseVersion: 3 }]);
  });

  // @spec UI-WORK-BULK-013, UI-WORK-BULK-005
  it('marks a selected card "Changed since selected" below 768 px and still sends the version seen', async () => {
    put([summaryRow(1, { version: 3 }), summaryRow(2, { version: 4 })]);
    const { fake, stream, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered', { width: 390 });
    await user.click(within(await findCard(evId(1))).getByRole('checkbox'));
    await expectSelected(1);
    expect(queryCard(evId(1)).textContent).not.toMatch(/Changed since selected/);

    server.rows.set(evId(1), { ...server.rows.get(evId(1)), version: 4, updatedAtIso: '2026-10-07T13:00:00.000Z' });
    await emitChange(stream, [{ collection: 'evaluations', id: evId(1), version: 4, op: 'updated' }]);
    await waitFor(() => expect(queryCard(evId(1))?.textContent ?? '').toMatch(/Changed since selected/), FIND);
    expect(queryCard(evId(2))?.textContent ?? '').not.toMatch(/Changed since selected/);
    expect(checked(within(queryCard(evId(1))).getByRole('checkbox'))).toBe(true);

    const request = await sendAcceptAndClose(user, fake);
    expect(request.body.items).toEqual([{ id: evId(1), baseVersion: 3 }]);
  });

  // @spec UI-WORK-BULK-014
  it('removes a selected row the reader lost access to from the selection and shows a note naming it', async () => {
    put([summaryRow(1), summaryRow(2), summaryRow(3)]);
    const { fake, stream, user } = await openApp('qa_lead', '#/evaluations?status=coaching_delivered');
    await findTable();
    await toggleRow(user, evId(1));
    await toggleRow(user, evId(2));
    await expectSelected(2);

    server.rows.delete(evId(2));
    await emitChange(stream, [{ collection: 'evaluations', id: evId(2), op: 'revoked' }]);
    await expectSelected(1);
    await waitFor(() => expect(queryRow(evId(2))).toBeNull(), FIND);
    // The row is gone from the table, so the only mention of its ID is the note (inline or a toast).
    await waitFor(() => expect(document.body.textContent).toContain(evId(2)), FIND);

    const request = await sendAcceptAndClose(user, fake);
    expect(request.body.items.map((item) => item.id)).toEqual([evId(1)]);
  });
});
