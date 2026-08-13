// The evaluation lists on the shared DataTable (sub-slice 3d, area D4): All
// Evaluations for QA Leads, Operational Leads, Program Directors and
// Administrators, My evaluations for a QAS, the pipeline table view, the
// QA Lead's review queues as presets, the default columns per role, Care
// Navigator names (current name, profile link where permitted), the masked
// MRN, cursor paging with cursor and limit in the URL and the cursor stack in
// history state, server-side sorting, the loading, empty, error and stale
// states, no export control for a QAS and the no-program state.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it unchanged
// to tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Table View and
// List Conventions, Evaluation columns, `DataTable` contract, Loading, Empty,
// Error, and Stale States, Export), docs/intent/reporting/reporting-design.md
// (All Evaluations List: one role-neutral view, the list titles, the sort
// keys), docs/intent/master-data/master-data-design.md (lists show a Care
// Navigator's current name, resolved by ID at read time),
// docs/intent/identity-access/identity-access-design.md (masked MRN display,
// the no-program state) and decision G49 of
// docs/research/slice3/decisions-3.md (UI-WORK-EXPORT-006 closes in slice 3
// with a screen-level absence test).
//
// Module contract under test (plan notes for area D4):
//   src/work/EvaluationTable.jsx exports EVALUATION_COLUMNS, the evaluation
//   list columns [{ key, header, sortKey?, cell(row, context) }] with the MRN
//   column under key 'mrn' (its cell needs no context); the page for
//   #/evaluations and the #/pipeline table view are registered in
//   src/shell/RoutedPage.jsx PAGE_COMPONENTS (keys 'evaluations' and
//   'pipeline'). Everything else is reached through the real App
//   (signin-app-harness.js, the scripted fetch double, the live doubles).
// The current Care Navigator name comes from the bootstrap's careNavigators
// (reference data in scope) by careNavigatorId; the row's
// careNavigatorNameSnapshot is the name recorded at submission.
// A `change` ref for an evaluation shown in a list refetches that list as a
// background load (the stale test relies on it).
//
// DOM contract relied on: the shared DataTable root carries
// data-slot="data-table"; the footer reads "Rows {first} to {last} of
// {total}" with buttons whose names start with "Previous" and "Next"; the
// page size control is named "Rows per page"; skeleton rows are Skeleton
// blocks (data-slot="skeleton"); the stale marker is StaleMarker ("Not up to
// date since ..."). Sorting, paging and limit may use replaceState (area D5
// owns that rule); these tests read the hash and history.state only.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every ID, name and
// MRN is fictional.

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { EVALUATION_SORT_KEYS } from '../../../src/domain/evaluationFilter.js';
import { maskMrn } from '../../../src/domain/masking.js';
import { attemptView } from '../../../src/domain/sla.js';
import { PAGE_COMPONENTS } from '../../../src/shell/RoutedPage.jsx';
import { matchRoute, ROUTES } from '../../../src/shell/routes.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { programLabel } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';
import { EVALUATION_COLUMNS, filterOptions } from '../../../src/work/EvaluationTable.jsx';
import { createFakeApi, deferred, reply, replyError, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { buildOpenAttempt, DIRECTORY } from '../../helpers/server/sla-close-fixtures.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { getSidebarNav, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const FIND = { timeout: 15000 };

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const ALL_EVALUATIONS_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const ROLE_NAMES = {
  qas: 'Test QAS',
  qa_lead: 'Test QA Lead',
  ops_personnel: 'Test Ops Personnel',
  ops_lead: 'Test Ops Lead',
  program_director: 'Test Program Director',
  administrator: 'Test Administrator',
};

const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const EMPTY_MY_WORK = { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } };

const CN_A = 'CN-01JA4M3Z8K0000000000000007';
const CN_B = 'CN-01JA4M3Z8K0000000000000008';
const CN_A_CURRENT = 'Avery Haven-Reyes';
const CN_A_SNAPSHOT = 'Avery Haven';
const CN_B_NAME = 'Blake Both';

/** Parameters of a list request that are paging or ordering, not filters. */
const NON_FILTER_PARAMS = new Set(['limit', 'cursor', 'sort']);

/** Default column headers (UI-WORK-TABLE-006) and the leads' Owner column (UI-WORK-TABLE-007). */
const DEFAULT_HEADERS = ['ID', 'Care Navigator', 'Program', 'Status', 'Classification', 'Score', 'Flags', 'SLA', 'Encounter', 'Updated'];
const HIDDEN_HEADERS = ['MRN', 'QAS', 'Operations assignee'];

function authMeFor(role, { programCodes } = {}) {
  return {
    data: {
      user: {
        id: userId(ROLE_KEYS.indexOf(role) + 1),
        name: ROLE_NAMES[role],
        email: `${role}@test.local`,
        role,
        programCodes: programCodes ?? (role === 'administrator' ? [] : ['HAVEN']),
        capabilities: [...capabilitiesFor(role)],
      },
      session: { ...SESSION_INFO },
    },
  };
}

function careNavigator(id, name, programCodes = ['HAVEN']) {
  return {
    id,
    version: 2,
    name,
    employeeId: null,
    programCodes,
    status: 'active',
    createdAtIso: '2026-01-05T15:00:00.000Z',
    updatedAtIso: '2026-09-01T15:00:00.000Z',
  };
}

function bootstrapOf(authMe) {
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  bootstrap.data.careNavigators = [careNavigator(CN_A, CN_A_CURRENT), careNavigator(CN_B, CN_B_NAME, ['HAVEN', 'NOVA'])];
  return bootstrap;
}

/** A program as its cells show it: its bootstrap name through programLabel (UI-WORK-TABLE-044). */
const programShown = (code) => programLabel(code, bootstrapOf({ data: { user: { id: 'any', capabilities: [], programCodes: [] } } }).data.programs);

/** An open attempt in the shared shape (WorkItem.sla, EvaluationSummary.activeAttempt), long overdue by now. */
function openAttemptView(stageType = 'qa_lead_review') {
  return attemptView(buildOpenAttempt({ stageType }), '2026-10-08T15:00:00.000Z', DIRECTORY);
}

/** An EvaluationSummary row (RPT-LIST-031 columns, EVAL design EvaluationSummary). */
function summaryRow(n, overrides = {}) {
  return {
    id: `EV-${1000 + n}`,
    version: 3,
    status: 'submitted',
    programCode: 'HAVEN',
    careNavigatorId: CN_A,
    careNavigatorNameSnapshot: CN_A_SNAPSHOT,
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
    assignedOpsUserId: null,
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
    updatedAtIso: `2026-10-07T${String(10 + (n % 10)).padStart(2, '0')}:00:00.000Z`,
    allowedActions: [],
    activeAttempt: null,
    ...overrides,
  };
}

function listBody(rows, { total = rows.length, nextCursor = null } = {}) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor, total, excluded: {} } };
}

function paramsOf(request) {
  return new URLSearchParams(request.query ?? '');
}

/**
 * A server double for GET /api/evaluations over `rows`: pages of `limit`
 * (default 25) with opaque cursors "cur-{offset}", meta.total across pages.
 * `?ids=` reads answer the named rows.
 */
function pagedList(rows, { withTotal = true } = {}) {
  return (request) => {
    const q = paramsOf(request);
    if (q.has('ids')) {
      const ids = q.get('ids').split(',');
      return reply(200, listBody(rows.filter((row) => ids.includes(row.id))));
    }
    const limit = Number(q.get('limit') ?? 25);
    const offset = q.get('cursor') ? Number(q.get('cursor').replace('cur-', '')) : 0;
    const page = rows.slice(offset, offset + limit);
    const next = offset + limit < rows.length ? `cur-${offset + limit}` : null;
    const body = listBody(page, { total: rows.length, nextCursor: next });
    if (!withTotal) delete body.meta.total;
    return reply(200, body);
  };
}

const SIXTY = Object.freeze(Array.from({ length: 60 }, (_, i) => summaryRow(i + 1)));

let live;

/**
 * Render the real App signed in as `role` at `hash` (at 1600 px by default,
 * the width from which the whole default column set shows: work-queues
 * design, Evaluation columns, "Columns by viewport width"), with GET
 * /api/evaluations answered by `list` (a responder or a list of responders).
 */
async function openApp(role, { hash = '#/evaluations', list = pagedList(SIXTY), programCodes, width = 1600, waitForHeading = true } = {}) {
  setViewportWidth(width);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const authMe = authMeFor(role, { programCodes });
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapOf(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  fake.on('GET', LIST_PATH, ...(Array.isArray(list) ? list : [list]));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash });
  await screen.findByRole('banner', {}, FIND);
  if (waitForHeading) await screen.findByRole('heading', { level: 1 }, FIND);
  return { fake, user: userEvent.setup(), authMe };
}

/** List requests (not the live client's `?ids=` record refetches). */
function listRequests(fake) {
  return fake.requestsTo('GET', LIST_PATH).filter((request) => !paramsOf(request).has('ids'));
}

function hashParams() {
  return new URLSearchParams(window.location.hash.split('?')[1] ?? '');
}

function main() {
  return screen.getByRole('main');
}

async function findTable() {
  return within(main()).findByRole('table', {}, FIND);
}

function dataTables() {
  return [...main().querySelectorAll('[data-slot="data-table"]')];
}

function header(table, label) {
  return within(table).queryByRole('columnheader', { name: new RegExp(`^${label}\\b`) });
}

function headerLabels(table) {
  // The bulk selection column (UI-WORK-TABLE-023) is no Evaluation column.
  return within(table)
    .getAllByRole('columnheader')
    .filter((th) => !within(th).queryByRole('checkbox'))
    .map((th) => th.textContent.replace(/\s+/g, ' ').trim());
}

/** The ID link texts of the body rows, in display order. */
function shownIds(table) {
  return [...table.querySelectorAll('tbody tr')].map((tr) => within(tr).getAllByRole('link')[0].textContent.trim());
}

function previousButton() {
  return within(main()).getByRole('button', { name: /^Previous\b/i });
}

function nextButton() {
  return within(main()).getByRole('button', { name: /^Next\b/i });
}

function isDisabled(button) {
  return button.disabled || button.getAttribute('aria-disabled') === 'true';
}

async function expectFooter(first, last, total) {
  await within(main()).findByText(new RegExp(`^\\s*Rows ${first} to ${last} of ${total}\\s*$`), {}, FIND);
}

function statusTextPattern(status) {
  const { long, short } = STATUS_LABELS[status];
  return new RegExp(`(${long}|${short})`);
}

/** Every export control a user could reach in main, menus opened included. */
async function exportControls(user) {
  const found = [];
  const scan = () => {
    for (const role of ['button', 'link', 'menuitem', 'option']) {
      found.push(...screen.queryAllByRole(role, { name: /export/i }));
    }
  };
  scan();
  for (const trigger of within(main()).queryAllByRole('button').filter((b) => b.getAttribute('aria-haspopup') === 'menu')) {
    await user.click(trigger);
    scan();
    await user.keyboard('{Escape}');
  }
  return found;
}

// Transform the App's module graph once before the first test, outside any test's time limit
// (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await import('@/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  window.sessionStorage.clear();
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
  vi.restoreAllMocks();
});

describe('the lists on the shared DataTable', () => {
  // @spec UI-WORK-TABLE-001
  it('registers pages for #/evaluations and #/pipeline', () => {
    expect(PAGE_COMPONENTS.evaluations).toBeTypeOf('function');
    expect(PAGE_COMPONENTS.pipeline).toBeTypeOf('function');
  });

  // @spec UI-WORK-TABLE-001, UI-WORK-TABLE-004, RPT-LIST-001
  it.each(ALL_EVALUATIONS_ROLES)('renders All Evaluations for %s with the DataTable', async (role) => {
    await openApp(role);
    const table = await findTable();
    expect(dataTables()).toHaveLength(1);
    expect(dataTables()[0].contains(table)).toBe(true);
    expect(screen.queryByText(/Arrives in slice/)).toBeNull();
  });

  // @spec UI-WORK-TABLE-001, UI-WORK-TABLE-002
  it('renders My evaluations for a QAS with the DataTable', async () => {
    await openApp('qas');
    const table = await findTable();
    expect(dataTables()[0].contains(table)).toBe(true);
  });

  // @spec UI-WORK-TABLE-001
  it('renders the pipeline table view with the DataTable', async () => {
    await openApp('qa_lead', { hash: '#/pipeline?view=table' });
    const table = await findTable();
    expect(dataTables().some((root) => root.contains(table))).toBe(true);
    expect(header(table, 'ID')).toBeTruthy();
    expect(within(table).getByRole('link', { name: 'EV-1001' }).getAttribute('href')).toMatch(/#\/evaluations\/EV-1001$/);
  });
});

describe('one Evaluations list for every role', () => {
  // @spec RPT-LIST-001, UI-WORK-TABLE-004
  it('gives QA Leads, Operational Leads, Program Directors and Administrators the same title and columns', async () => {
    const seen = {};
    for (const role of ALL_EVALUATIONS_ROLES) {
      await openApp(role);
      const table = await findTable();
      seen[role] = { title: screen.getByRole('heading', { level: 1 }).textContent.trim(), headers: headerLabels(table) };
      cleanup();
      live.restore();
      live = undefined;
      resetAppGlobals();
      resetBrowserState();
    }
    for (const role of ALL_EVALUATIONS_ROLES) {
      expect(seen[role].title, role).toBe('Evaluations');
      expect(seen[role].headers, role).toEqual(seen.qa_lead.headers);
    }
  });

  // @spec RPT-LIST-002
  it('asks for no program filter for an Administrator and shows rows of every program the server returns', async () => {
    const rows = [summaryRow(1), summaryRow(2, { programCode: 'NOVA', careNavigatorId: CN_B, careNavigatorNameSnapshot: CN_B_NAME })];
    const { fake } = await openApp('administrator', { list: pagedList(rows) });
    const table = await findTable();
    expect(paramsOf(listRequests(fake)[0]).has('programCode')).toBe(false);
    const programs = [...table.querySelectorAll('tbody tr')].map((tr) => tr.textContent);
    expect(programShown('HAVEN'), 'the bootstrap names HAVEN').not.toBe('HAVEN');
    expect(programs.some((text) => text.includes(programShown('HAVEN')))).toBe(true);
    expect(programs.some((text) => text.includes(programShown('NOVA')))).toBe(true);
  });

  // @spec RPT-LIST-003
  it.each(['qa_lead', 'ops_lead', 'program_director'])('leaves the program scope of %s to the server (no programCode sent)', async (role) => {
    const { fake } = await openApp(role);
    await findTable();
    for (const request of listRequests(fake)) expect(paramsOf(request).has('programCode')).toBe(false);
  });

  // @spec UI-WORK-TABLE-005
  it('serves the QA Lead review queues as presets of the one Evaluations list, not as pages of their own', async () => {
    expect(ROUTES.filter((route) => /queue/i.test(`${route.id} ${route.screen} ${route.pattern}`))).toEqual([]);
    for (const preset of ['#/evaluations?status=submitted', '#/evaluations?status=coaching_delivered']) {
      expect(matchRoute(preset).routeId, preset).toBe('evaluations');
    }
    const { fake } = await openApp('qa_lead', { hash: '#/evaluations?status=submitted' });
    await findTable();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Evaluations$/);
    expect(paramsOf(listRequests(fake).at(-1)).get('status')).toBe('submitted');
    expect(dataTables()).toHaveLength(1);
  });
});

describe('My evaluations for a QAS', () => {
  // @spec RPT-LIST-005, UI-WORK-TABLE-002, UI-NAV-MENU-012
  it('is titled "My evaluations" and asks for the visible set with no filter', async () => {
    const { fake } = await openApp('qas');
    await findTable();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^My evaluations$/);
    const requests = listRequests(fake);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      const keys = [...paramsOf(request).keys()].filter((key) => !NON_FILTER_PARAMS.has(key));
      expect(keys, request.url).toEqual([]);
    }
    expect(within(main()).queryByRole('button', { name: /^Clear (all|filters)$/i })).toBeNull();
  });

  // @spec UI-NAV-MENU-012, RPT-LIST-005
  it('opens from the sidebar item My evaluations', async () => {
    const { user } = await openApp('qas', { hash: '#/work' });
    const nav = getSidebarNav();
    await user.click(within(nav).getByRole('link', { name: /^My evaluations$/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations'));
    await findTable();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^My evaluations$/);
    expect(within(nav).getByRole('link', { name: /^My evaluations$/ }).getAttribute('aria-current')).toBe('page');
  });

  // @spec UI-WORK-EXPORT-006
  it('shows no Export CSV control and no export menu entry to a QAS', async () => {
    const { user } = await openApp('qas');
    await findTable();
    expect(await exportControls(user)).toEqual([]);
    expect(main().textContent).not.toMatch(/Export CSV/i);
  });
});

describe('columns', () => {
  // @spec UI-WORK-TABLE-006, UI-WORK-TABLE-008
  it('shows a QAS the default columns and hides MRN, QAS and Operations assignee and Owner', async () => {
    await openApp('qas');
    const table = await findTable();
    for (const label of DEFAULT_HEADERS) expect(header(table, label), label).toBeTruthy();
    for (const label of [...HIDDEN_HEADERS, 'Owner']) expect(header(table, label), label).toBeNull();
    expect(table.textContent).not.toMatch(/MRN ending|MRN hidden/);
  });

  // @spec UI-WORK-TABLE-006, UI-WORK-TABLE-007, UI-WORK-TABLE-008
  it.each(ALL_EVALUATIONS_ROLES)('shows %s the default columns plus Owner and hides MRN, QAS and Operations assignee', async (role) => {
    await openApp(role);
    const table = await findTable();
    for (const label of [...DEFAULT_HEADERS, 'Owner']) expect(header(table, label), label).toBeTruthy();
    for (const label of HIDDEN_HEADERS) expect(header(table, label), label).toBeNull();
    expect(table.textContent).not.toMatch(/MRN ending|MRN hidden/);
  });

  // @spec UI-WORK-TABLE-006
  it('fills the cells from the row: ID link, status, classification, score, program and an SLA chip', async () => {
    const rows = [summaryRow(1, { status: 'submitted', score: 71.5, scoreClassification: 'high', activeAttempt: openAttemptView('qa_lead_review') })];
    await openApp('qa_lead', { list: pagedList(rows) });
    const table = await findTable();
    const tr = table.querySelector('tbody tr');
    expect(within(tr).getByRole('link', { name: 'EV-1001' }).getAttribute('href')).toMatch(/#\/evaluations\/EV-1001$/);
    expect(tr.textContent).toMatch(statusTextPattern('submitted'));
    expect(tr.textContent).toContain(CLASSIFICATION_LABELS.high);
    expect(tr.textContent).toContain('71.5');
    expect(tr.textContent).toContain(programShown('HAVEN'));
    expect(tr.textContent).toMatch(/overdue/i);
  });
});

describe('program names in the list', () => {
  // @spec UI-WORK-TABLE-044
  it('shows the Program cell at 1536 px by the program name, never the bare code', async () => {
    await openApp('qa_lead', { list: pagedList([summaryRow(1)]), width: 1536 });
    const table = await findTable();
    const index = headerLabels(table).indexOf('Program');
    expect(index, 'the Program column shows at 1536 px').toBeGreaterThanOrEqual(0);
    const columnOffset = within(table).getAllByRole('columnheader').length - headerLabels(table).length;
    const cell = [...table.querySelector('tbody tr').children][index + columnOffset];
    expect(cell.textContent.trim()).toBe('Haven');
    expect(table.querySelector('tbody').textContent).not.toMatch(/\bHAVEN\b/);
  });

  // @spec UI-WORK-TABLE-044
  it('shows the program name, never the bare code, on the narrow card', async () => {
    await openApp('qa_lead', { list: pagedList([summaryRow(1)]), width: 600 });
    await within(main()).findByRole('link', { name: 'EV-1001' }, FIND);
    // The Care Navigator names hold the word Haven too, so they are taken out before the program is looked for.
    const text = main().textContent.split(CN_A_CURRENT).join(' ').split(CN_A_SNAPSHOT).join(' ');
    expect(text).toContain('Haven');
    expect(text).not.toContain('HAVEN');
  });
});

describe('the columns RPT-LIST-031 makes available', () => {
  const RPT_COLUMNS = {
    'Evaluation ID': 'id',
    Program: 'program',
    'Care Navigator': 'careNavigator',
    QAS: 'qas',
    'Encounter date': 'encounter',
    'Encounter type': 'encounterType',
    Score: 'score',
    Classification: 'classification',
    'Effective severity': 'effectiveSeverity',
    Status: 'status',
    SLA: 'sla',
    'Operational Personnel': 'opsAssignee',
    Updated: 'updated',
    MRN: 'mrn',
  };
  const column = (key) => EVALUATION_COLUMNS.find((c) => c.key === key);
  const cellText = (key, row, context) => {
    const { container, unmount } = render(<>{column(key).cell(row, context)}</>);
    const out = container.textContent.trim();
    unmount();
    return out;
  };

  // @spec RPT-LIST-031
  it('declares a list column for every RPT-LIST-031 column, Encounter type and Effective severity hidden by default', () => {
    for (const [name, key] of Object.entries(RPT_COLUMNS)) expect(column(key), name).toBeDefined();
    expect(column('encounterType')).toMatchObject({ header: 'Encounter type', hidden: true });
    expect(column('effectiveSeverity')).toMatchObject({ header: 'Effective severity', hidden: true });
  });

  // @spec RPT-LIST-031
  it("fills Encounter type with the program's label and Effective severity with its classification", () => {
    const programs = [{ code: 'HAVEN', name: 'Haven', encounterTypes: [{ id: 'ENC-01JA4M3Z8K0000000000000001', label: 'Inbound call' }] }];
    const row = summaryRow(1, { encounterTypeId: 'ENC-01JA4M3Z8K0000000000000001', effectiveSeverity: 'critical' });
    expect(cellText('encounterType', row, { programs })).toBe('Inbound call');
    expect(cellText('encounterType', { ...row, encounterTypeId: null }, { programs })).toBe('Not recorded');
    expect(cellText('effectiveSeverity', row, {})).toContain(CLASSIFICATION_LABELS.critical);
  });

  // @spec UI-DS-TZ-003, UI-DS-TZ-006
  it("writes Updated in the row's own zone, a summary-projection draft in its program's, and marks a missing zone with no fallback", () => {
    const bootstrap = { settings: { organization: { timezone: 'Asia/Karachi' } }, programCalendars: [{ programCode: 'HAVEN', timezone: 'Pacific/Kiritimati' }] };
    const context = { bootstrap, now: '2026-10-08T16:00:00.000Z' };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(cellText('updated', summaryRow(1, { timezone: 'America/Denver' }), context)).toMatch(/MDT/);
    expect(cellText('updated', { id: 'EV-1002', status: 'draft', programCode: 'HAVEN', updatedAtIso: '2026-10-05T16:29:00.000Z' }, context)).toMatch(/GMT\+14/);
    const missing = cellText('updated', summaryRow(3, { timezone: null }), context);
    expect(missing).toMatch(/timezone missing/);
    expect(missing).not.toMatch(/GMT\+14|GMT\+5|PKT/);
    errors.mockRestore();
  });
});

describe('user names in the list columns', () => {
  const column = (key) => EVALUATION_COLUMNS.find((c) => c.key === key);
  const FORMER = { id: userId(41), name: 'Test Former Lead', role: 'qa_lead', status: 'inactive', programCodes: ['HAVEN'] };
  const cellText = (key, row, users) => {
    const { container, unmount } = render(<>{column(key).cell(row, { users })}</>);
    const out = container.textContent.trim();
    unmount();
    return out;
  };

  // @spec IAM-DIR-006, IAM-DIR-005, SLA-OWNER-028
  it('names the open attempt owner from the directory in the Owner column, marking an inactive user "(inactive)"', () => {
    const attempt = openAttemptView('qa_lead_review');
    const owned = {
      ...attempt,
      missingOwnerReason: null,
      currentOwner: { ...attempt.currentOwner, ownerKind: 'user', ownerUserId: FORMER.id, ownerRole: 'qa_lead', ownerNameSnapshot: 'Old Lead Name' },
    };
    expect(cellText('owner', summaryRow(1, { activeAttempt: owned }), [FORMER])).toBe('Test Former Lead (inactive)');
    expect(cellText('owner', summaryRow(1, { activeAttempt: owned }), [{ ...FORMER, status: 'active' }])).toBe('Test Former Lead');
    expect(cellText('owner', summaryRow(1, { activeAttempt: owned }), [])).toBe('Old Lead Name');
  });

  // @spec IAM-DIR-006, IAM-DIR-005
  it('marks an inactive QAS "(inactive)" in the QAS column', () => {
    const former = { ...FORMER, role: 'qas', name: 'Test Former QAS' };
    expect(cellText('qas', summaryRow(1, { qasUserId: former.id }), [former])).toBe('Test Former QAS (inactive)');
  });
});

// Work-queues design, Evaluation columns: "Columns by viewport width" and the
// compact SlaChip in the SLA cell; Decisions row "Evaluation columns at
// narrower widths".
describe('columns by viewport width', () => {
  const LEAD_TIERS = [
    { width: 1600, shown: [...DEFAULT_HEADERS, 'Owner'], hidden: [] },
    { width: 1536, shown: ['ID', 'Care Navigator', 'Program', 'Status', 'Classification', 'Score', 'Flags', 'SLA', 'Owner', 'Updated'], hidden: ['Encounter'] },
    { width: 1440, shown: ['ID', 'Care Navigator', 'Status', 'Classification', 'Score', 'Flags', 'SLA', 'Owner', 'Updated'], hidden: ['Encounter', 'Program'] },
    { width: 1280, shown: ['ID', 'Care Navigator', 'Status', 'Classification', 'Score', 'SLA', 'Owner'], hidden: ['Encounter', 'Program', 'Updated', 'Flags'] },
    { width: 1024, shown: ['ID', 'Care Navigator', 'Status', 'Classification', 'SLA'], hidden: ['Encounter', 'Program', 'Updated', 'Score', 'Flags', 'Owner'] },
  ];
  for (const tier of LEAD_TIERS) {
    // @spec UI-WORK-TABLE-038
    it(`shows a QA Lead exactly ${tier.shown.length} columns at ${tier.width} px, in the column order`, async () => {
      await openApp('qa_lead', { width: tier.width });
      const table = await findTable();
      const order = EVALUATION_COLUMNS.map((c) => c.header);
      expect(headerLabels(table)).toEqual([...tier.shown].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
      for (const label of tier.hidden) expect(header(table, label), label).toBeNull();
    });
  }

  // @spec UI-WORK-TABLE-038
  it('follows a resize: leaving 1600 px drops Encounter, returning shows it again', async () => {
    await openApp('qa_lead', { width: 1600 });
    const table = await findTable();
    expect(header(table, 'Encounter')).toBeTruthy();
    await act(async () => setViewportWidth(1500));
    await waitFor(() => expect(header(table, 'Encounter')).toBeNull());
    await act(async () => setViewportWidth(1700));
    await waitFor(() => expect(header(table, 'Encounter')).toBeTruthy());
  });

  // Layout needs a real browser (evaluation-table-fit.spec.js measures the widths); here the classes that let it wrap.
  // @spec UI-WORK-TABLE-043
  it('shows each flag in the Flags cell as a FlagTag with its kind word and code, no name, the kind word free to wrap and the code whole', () => {
    const row = summaryRow(1, { flags: [{ code: 'CF-03', kind: 'critical_failure' }, { code: 'RF-04', kind: 'red_flag' }] });
    const { container, unmount } = render(<>{EVALUATION_COLUMNS.find((c) => c.key === 'flags').cell(row, {})}</>);
    const tags = [...container.firstElementChild.children];
    expect(tags).toHaveLength(2);
    for (const tag of tags) {
      expect(tag.className).toMatch(/\bwhitespace-normal\b/);
      expect(tag.className).not.toMatch(/(^|\s)whitespace-nowrap\b/);
      // The code (the last span) never breaks at its hyphen.
      expect(tag.lastElementChild.textContent).toMatch(/^(CF|RF)-\d+$/);
      expect(tag.className).toContain('[&>span:last-child]:whitespace-nowrap');
    }
    // The kind word, the hidden separator dot and the code: no flag name.
    expect(tags[0].textContent).toBe('Critical Failure·CF-03');
    expect(tags[1].textContent).toBe('Red Flag·RF-04');
    unmount();
  });

  // @spec UI-WORK-TABLE-039, UI-DS-SLA-021
  it('renders the SLA cell chip in the compact form on one line', async () => {
    const rows = [summaryRow(1, { activeAttempt: openAttemptView('qa_lead_review') })];
    await openApp('qa_lead', { list: pagedList(rows), width: 1024 });
    const table = await findTable();
    const chip = table.querySelector('tbody [data-slot="sla-chip"]');
    expect(chip).not.toBeNull();
    expect(chip.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(chip.className).not.toMatch(/\bwhitespace-normal\b/);
    const visible = chip.cloneNode(true);
    for (const el of visible.querySelectorAll('.sr-only')) el.remove();
    expect(visible.textContent).toMatch(/^Overdue/);
    expect(visible.textContent).not.toMatch(/escalated|follow-up/);
    expect(chip.querySelector('.sr-only')?.textContent ?? '').toMatch(/escalated to Program Director|follow-up sent/);
  });
});

// EVAL-COACH-006, the oversight half: the evaluation lists label a saved
// coaching draft "Draft in progress" (evaluation-workflow design,
// EvaluationSummary.coachingDraftSavedAtIso; work-queues design, the Status
// column).
describe('a saved coaching draft in the Status cell', () => {
  const status = (row) => {
    const { container, unmount } = render(<>{EVALUATION_COLUMNS.find((c) => c.key === 'status').cell(row, {})}</>);
    const out = container.textContent.replace(/\s+/g, ' ').trim();
    unmount();
    return out;
  };

  // @spec EVAL-COACH-006
  it('adds "Draft in progress" under the status while coachingDraftSavedAtIso is set, and never "Returned"', () => {
    const drafted = status(summaryRow(1, { status: 'assigned_ops', coachingDraftSavedAtIso: '2026-10-07T15:00:00.000Z' }));
    expect(drafted).toContain('Draft in progress');
    expect(drafted).toMatch(statusTextPattern('assigned_ops'));
    expect(drafted).not.toMatch(/Returned/);
    expect(status(summaryRow(2, { status: 'assigned_ops', coachingDraftSavedAtIso: null }))).not.toContain('Draft in progress');
    expect(status(summaryRow(3, { status: 'assigned_ops' }))).not.toContain('Draft in progress');
  });

  // @spec EVAL-COACH-006
  it('shows the label in the list a lead reads', async () => {
    const rows = [summaryRow(1, { status: 'assigned_ops', coachingDraftSavedAtIso: '2026-10-07T15:00:00.000Z' }), summaryRow(2, { status: 'assigned_ops' })];
    await openApp('ops_lead', { list: pagedList(rows) });
    const table = await findTable();
    const [first, second] = table.querySelectorAll('tbody tr');
    expect(first.textContent).toContain('Draft in progress');
    expect(second.textContent).not.toContain('Draft in progress');
  });
});

// IAM-DIR-005, 006 on the FilterBar person choices (design-system Decisions
// row "User names by ID"; identity-access Decisions row "Names on the
// evaluation timeline and in person filters").
describe('person choices in the filter options', () => {
  // @spec IAM-DIR-005, IAM-DIR-006
  it('names each QAS and Operations user through the directory, marking an inactive one "(inactive)"', () => {
    const users = [
      { id: userId(51), name: 'Test Active QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] },
      { id: userId(52), name: 'Test Former QAS', role: 'qas', status: 'inactive', programCodes: ['HAVEN'] },
      { id: userId(53), name: 'Test Former Ops', role: 'ops_personnel', status: 'inactive', programCodes: ['HAVEN'] },
    ];
    const options = filterOptions({ users, programs: [], careNavigators: [] });
    expect(options.qasUsers).toEqual([
      { value: userId(51), label: 'Test Active QAS' },
      { value: userId(52), label: 'Test Former QAS (inactive)' },
    ]);
    expect(options.opsUsers).toEqual([{ value: userId(53), label: 'Test Former Ops (inactive)' }]);
  });
});

describe('the masked MRN column', () => {
  const mrnColumn = () => EVALUATION_COLUMNS.find((column) => column.key === 'mrn');

  // @spec IAM-MRN-020
  it('renders a masked MRN ending in 4 visible characters as "MRN ending NNNN"', () => {
    const { container } = render(<>{mrnColumn().cell(summaryRow(1, { mrnMasked: maskMrn('SYN-123456') }), {})}</>);
    expect(container.textContent.trim()).toBe('MRN ending 3456');
  });

  // @spec IAM-MRN-021
  it('renders a masked MRN with no visible characters, or none at all, as "MRN hidden"', () => {
    for (const mrnMasked of [maskMrn('12'), null]) {
      const { container, unmount } = render(<>{mrnColumn().cell(summaryRow(1, { mrnMasked }), {})}</>);
      expect(container.textContent.trim(), String(mrnMasked)).toBe('MRN hidden');
      unmount();
    }
  });

  // @spec UI-WORK-TABLE-008
  it('declares MRN, QAS and Operations assignee as list columns', () => {
    const headers = EVALUATION_COLUMNS.map((column) => column.header);
    for (const label of [...DEFAULT_HEADERS, 'Owner', ...HIDDEN_HEADERS]) expect(headers, label).toContain(label);
  });
});

describe('Care Navigator names', () => {
  const rows = [summaryRow(1), summaryRow(2, { careNavigatorId: CN_B, careNavigatorNameSnapshot: CN_B_NAME })];

  // @spec MDATA-READ-028
  it('shows the current Care Navigator name resolved by careNavigatorId, not the name recorded at submission', async () => {
    await openApp('qa_lead', { list: pagedList(rows) });
    const table = await findTable();
    const first = table.querySelector('tbody tr');
    expect(first.textContent).toContain(CN_A_CURRENT);
    expect(first.textContent.replace(CN_A_CURRENT, '')).not.toContain(CN_A_SNAPSHOT);
  });

  // @spec UI-WORK-TABLE-009, UI-WORK-TABLE-036, RPT-PROFILE-018
  it.each([...ALL_EVALUATIONS_ROLES])('links the name to the profile for %s, who may open profiles', async (role) => {
    await openApp(role, { list: pagedList(rows) });
    const table = await findTable();
    const link = within(table).getByRole('link', { name: CN_A_CURRENT });
    expect(link.getAttribute('href')).toMatch(new RegExp(`#/care-navigators/${CN_A}$`));
    expect(within(table).getByRole('link', { name: CN_B_NAME }).getAttribute('href')).toMatch(new RegExp(`#/care-navigators/${CN_B}$`));
  });

  // @spec UI-WORK-TABLE-009, RPT-PROFILE-018
  it('renders the name as plain text for a QAS, who may not open profiles', async () => {
    await openApp('qas', { list: pagedList(rows) });
    const table = await findTable();
    expect(table.textContent).toContain(CN_A_CURRENT);
    expect(within(table).queryByRole('link', { name: CN_A_CURRENT })).toBeNull();
    expect(table.querySelector('a[href*="#/care-navigators/"]')).toBeNull();
  });
});

describe('cursor paging', () => {
  // @spec UI-WORK-TABLE-010
  it('asks for 25 rows by default and offers 25, 50 and 100 as the page size', async () => {
    const { fake, user } = await openApp('qa_lead');
    const table = await findTable();
    expect(paramsOf(listRequests(fake)[0]).get('limit')).toBe('25');
    expect(table.querySelectorAll('tbody tr')).toHaveLength(25);

    const sizeControl = within(main()).getByRole('combobox', { name: /rows per page/i });
    await user.click(sizeControl);
    const options = (await screen.findAllByRole('option', {}, FIND)).map((option) => option.textContent.trim());
    expect(options).toEqual(['25', '50', '100']);
    await user.click(screen.getByRole('option', { name: '50' }));

    await waitFor(() => expect(paramsOf(listRequests(fake).at(-1)).get('limit')).toBe('50'), FIND);
    await waitFor(() => expect(hashParams().get('limit')).toBe('50'));
    await waitFor(() => expect((main().querySelector('table tbody')?.querySelectorAll('tr') ?? []).length).toBe(50), FIND);
  });

  // @spec UI-WORK-TABLE-010, UI-WORK-TABLE-014
  it.each(['50', '100'])('takes limit=%s from the URL', async (limit) => {
    const { fake } = await openApp('qa_lead', { hash: `#/evaluations?limit=${limit}` });
    await findTable();
    expect(paramsOf(listRequests(fake)[0]).get('limit')).toBe(limit);
  });

  // @spec UI-WORK-TABLE-012, UI-WORK-TABLE-013, UI-WORK-TABLE-014, UI-WORK-TABLE-015
  it('pages forward and back with Previous and Next, the cursor in the URL and earlier cursors in history state', async () => {
    const { fake, user } = await openApp('qa_lead');
    await findTable();
    await expectFooter(1, 25, 60);
    expect(isDisabled(previousButton())).toBe(true);
    expect(isDisabled(nextButton())).toBe(false);
    // No numbered pages.
    for (const role of ['button', 'link']) {
      expect(within(main()).queryAllByRole(role, { name: /^(Page\s*)?\d+$/i }), role).toEqual([]);
    }

    await user.click(nextButton());
    await expectFooter(26, 50, 60);
    expect(paramsOf(listRequests(fake).at(-1)).get('cursor')).toBe('cur-25');
    expect(hashParams().get('cursor')).toBe('cur-25');
    expect(shownIds(await findTable())[0]).toBe('EV-1026');

    await user.click(nextButton());
    await expectFooter(51, 60, 60);
    expect(hashParams().get('cursor')).toBe('cur-50');
    expect(isDisabled(nextButton())).toBe(true);
    expect(JSON.stringify(window.history.state)).toContain('cur-25');

    await user.click(previousButton());
    await expectFooter(26, 50, 60);
    expect(hashParams().get('cursor')).toBe('cur-25');

    await user.click(previousButton());
    await expectFooter(1, 25, 60);
    expect(hashParams().has('cursor')).toBe(false);
    expect(isDisabled(previousButton())).toBe(true);
    expect(shownIds(await findTable())[0]).toBe('EV-1001');
  });

  // @spec UI-WORK-TABLE-012
  it('shows no row count when the list query reports no total', async () => {
    await openApp('qa_lead', { list: pagedList(SIXTY, { withTotal: false }) });
    await findTable();
    expect(within(main()).queryByText(/Rows \d+ to \d+ of/)).toBeNull();
    expect(nextButton()).toBeTruthy();
  });

  // @spec UI-WORK-TABLE-016, UI-WORK-TABLE-014
  it('after a reload on a later page, reads the cursor from the URL and Previous returns to the first page', async () => {
    // A fresh load: the cursor is in the hash and the history entry has no state.
    const { fake, user } = await openApp('qa_lead', { hash: '#/evaluations?cursor=cur-25&limit=25' });
    await findTable();
    expect(window.history.state === null || !JSON.stringify(window.history.state).includes('cur-')).toBe(true);
    expect(paramsOf(listRequests(fake)[0]).get('cursor')).toBe('cur-25');
    await waitFor(() => expect(shownIds(main().querySelector('table'))[0]).toBe('EV-1026'), FIND);

    expect(isDisabled(previousButton())).toBe(false);
    await user.click(previousButton());
    await expectFooter(1, 25, 60);
    expect(hashParams().has('cursor')).toBe(false);
    expect(paramsOf(listRequests(fake).at(-1)).has('cursor')).toBe(false);
    expect(shownIds(await findTable())[0]).toBe('EV-1001');
  });
});

describe('server-side sorting', () => {
  // @spec UI-WORK-TABLE-018, RPT-LIST-044
  it('offers sorting only on headers whose sort key is a list sort key, and sends that key', async () => {
    const { fake, user } = await openApp('qa_lead');
    const table = await findTable();
    const sortable = within(table)
      .getAllByRole('columnheader')
      .filter((th) => within(th).queryByRole('button'))
      .map((th) => th.textContent.replace(/\s+/g, ' ').trim());
    expect(sortable.length).toBeGreaterThan(0);
    for (const label of ['Updated', 'Score']) expect(within(header(table, label)).getByRole('button'), label).toBeTruthy();
    for (const label of ['Care Navigator', 'Program', 'Classification', 'Flags', 'Owner']) {
      expect(within(header(table, label)).queryByRole('button'), label).toBeNull();
    }

    for (const label of sortable) {
      const th = within(main()).getAllByRole('columnheader').find((cell) => cell.textContent.replace(/\s+/g, ' ').trim() === label);
      const before = listRequests(fake).length;
      await user.click(within(th).getByRole('button'));
      await waitFor(() => expect(listRequests(fake).length, label).toBeGreaterThan(before), FIND);
      const sort = paramsOf(listRequests(fake).at(-1)).get('sort');
      expect(EVALUATION_SORT_KEYS, `${label} sends ${sort}`).toContain(sort.replace(/^-/, ''));
      await waitFor(() => expect(hashParams().get('sort')).toBe(sort));
    }
  });

  // @spec UI-WORK-TABLE-018, UI-WORK-TABLE-025, UI-WORK-TABLE-017
  it('shows the rows in the order the server returns for the sort, never re-sorting them', async () => {
    // Scores 80, 100.0 and 9.5: neither numeric nor display-string order.
    const byScore = [summaryRow(3, { score: 80 }), summaryRow(1, { score: 100 }), summaryRow(2, { score: 9.5 })];
    const unsorted = [summaryRow(1, { score: 100 }), summaryRow(2, { score: 9.5 }), summaryRow(3, { score: 80 })];
    const list = (request) => reply(200, listBody(paramsOf(request).get('sort')?.replace(/^-/, '') === 'score' ? byScore : unsorted));
    const { fake, user } = await openApp('qa_lead', { list });
    let table = await findTable();
    expect(shownIds(table)).toEqual(['EV-1001', 'EV-1002', 'EV-1003']);

    await user.click(within(header(table, 'Score')).getByRole('button'));
    await waitFor(() => expect(shownIds(main().querySelector('table'))).toEqual(['EV-1003', 'EV-1001', 'EV-1002']), FIND);
    const sort = paramsOf(listRequests(fake).at(-1)).get('sort');
    expect(sort).toMatch(/^-?score$/);
    table = await findTable();
    expect(header(table, 'Score').getAttribute('aria-sort')).toBe(sort.startsWith('-') ? 'descending' : 'ascending');
  });

  // @spec UI-WORK-TABLE-019
  it('returns to the first page when the sort changes', async () => {
    const { fake, user } = await openApp('qa_lead');
    await findTable();
    await user.click(nextButton());
    await expectFooter(26, 50, 60);

    await user.click(within(header(await findTable(), 'Updated')).getByRole('button'));
    await waitFor(() => expect(paramsOf(listRequests(fake).at(-1)).get('sort')).toMatch(/^-?updatedAtIso$/), FIND);
    expect(paramsOf(listRequests(fake).at(-1)).has('cursor')).toBe(false);
    await expectFooter(1, 25, 60);
    expect(hashParams().has('cursor')).toBe(false);
    expect(isDisabled(previousButton())).toBe(true);
  });

  // @spec UI-WORK-TABLE-019, UI-WORK-TABLE-010
  it('returns to the first page when the page size changes', async () => {
    const { fake, user } = await openApp('qa_lead');
    await findTable();
    await user.click(nextButton());
    await expectFooter(26, 50, 60);
    expect(hashParams().get('cursor')).toBe('cur-25');

    await user.click(within(main()).getByRole('combobox', { name: /rows per page/i }));
    await user.click(await screen.findByRole('option', { name: '50' }, FIND));
    await waitFor(() => expect(paramsOf(listRequests(fake).at(-1)).get('limit')).toBe('50'), FIND);
    expect(paramsOf(listRequests(fake).at(-1)).has('cursor')).toBe(false);
    await expectFooter(1, 50, 60);
    expect(hashParams().has('cursor')).toBe(false);
    expect(isDisabled(previousButton())).toBe(true);
  });

  // @spec UI-WORK-TABLE-019
  it('returns to the first page when a filter changes', async () => {
    const { fake, user } = await openApp('qa_lead', { hash: '#/evaluations?status=submitted' });
    await findTable();
    await user.click(nextButton());
    await expectFooter(26, 50, 60);
    expect(hashParams().get('cursor')).toBe('cur-25');

    await user.click(within(main()).getByRole('button', { name: /^Remove / }));
    await waitFor(() => expect(paramsOf(listRequests(fake).at(-1)).has('status')).toBe(false), FIND);
    expect(paramsOf(listRequests(fake).at(-1)).has('cursor')).toBe(false);
    await expectFooter(1, 25, 60);
    expect(hashParams().has('cursor')).toBe(false);
    expect(hashParams().has('status')).toBe(false);
    expect(isDisabled(previousButton())).toBe(true);
  });
});

describe('server-side filtering and paging', () => {
  // @spec UI-WORK-TABLE-025
  it('sends the URL filters to the server and shows exactly the rows it returns, unfiltered and in order', async () => {
    // The server answers a status filter with a row of another status: the client must not filter it out.
    const rows = [summaryRow(5, { status: 'submitted' }), summaryRow(4, { status: 'closed' }), summaryRow(6, { status: 'submitted' })];
    const { fake } = await openApp('qa_lead', { hash: '#/evaluations?status=submitted', list: () => reply(200, listBody(rows, { total: 3 })) });
    const table = await findTable();
    const request = listRequests(fake)[0];
    expect(paramsOf(request).get('status')).toBe('submitted');
    expect(paramsOf(request).get('limit')).toBe('25');
    expect(shownIds(table)).toEqual(['EV-1005', 'EV-1004', 'EV-1006']);
    await expectFooter(1, 3, 3);
  });

  // @spec UI-WORK-TABLE-025
  it('takes the row count from meta.total, not from the rows on the page', async () => {
    await openApp('qa_lead', { list: () => reply(200, listBody(SIXTY.slice(0, 25), { total: 240, nextCursor: 'cur-25' })) });
    await findTable();
    await expectFooter(1, 25, 240);
  });
});

describe('loading, empty, error and stale states', () => {
  // @spec UI-WORK-STATE-015
  it('shows skeleton rows while the list loads for the first time, and no error', async () => {
    const pending = deferred();
    await openApp('qa_lead', { list: [pending, pagedList(SIXTY)] });
    await waitFor(() => expect(main().querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0), FIND);
    expect(within(main()).queryByText(/could not be loaded/i)).toBeNull();
    expect(within(main()).queryByText('No evaluations yet')).toBeNull();

    await act(async () => {
      pending.release(pagedList(SIXTY));
    });
    await findTable();
    await waitFor(() => expect(main().querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0), FIND);
  });

  // @spec UI-WORK-STATE-016
  it('reads "No evaluations yet" when a list with no active filters returns no rows', async () => {
    await openApp('qa_lead', { list: () => reply(200, listBody([], { total: 0 })) });
    await within(main()).findByText('No evaluations yet', {}, FIND);
    expect(within(main()).queryByText('No evaluations match these filters')).toBeNull();
    expect(within(main()).queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  // @spec UI-WORK-STATE-017
  it('reads "No evaluations match these filters" with Clear filters when filters are active, and Clear filters drops them', async () => {
    const list = (request) => (paramsOf(request).has('status') ? reply(200, listBody([], { total: 0 })) : pagedList(SIXTY)(request));
    const { fake, user } = await openApp('qa_lead', { hash: '#/evaluations?status=closed', list });
    await within(main()).findByText('No evaluations match these filters', {}, FIND);
    expect(within(main()).queryByText('No evaluations yet')).toBeNull();

    await user.click(within(main()).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(hashParams().has('status')).toBe(false));
    await waitFor(() => expect(paramsOf(listRequests(fake).at(-1)).has('status')).toBe(false), FIND);
    await findTable();
  });

  // @spec UI-WORK-STATE-018
  it('shows an error EmptyState with the message, the request ID and Retry in place of the table, and Retry reloads', async () => {
    const message = 'Groundline hit an unexpected error. Try again.';
    const { fake, user } = await openApp('qa_lead', {
      list: [replyError(500, 'INTERNAL', message, { requestId: 'req-list-0042' }), pagedList(SIXTY)],
    });
    await within(main()).findByText(message, {}, FIND);
    expect(within(main()).getByText('req-list-0042')).toBeTruthy();
    expect(within(main()).queryByRole('table')).toBeNull();
    expect(main().querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);

    const before = listRequests(fake).length;
    await user.click(within(main()).getByRole('button', { name: 'Retry' }));
    await findTable();
    expect(listRequests(fake).length).toBeGreaterThan(before);
    expect(within(main()).queryByText(message)).toBeNull();
  });

  // @spec UI-WORK-TABLE-037
  it('re-reads the list as a background load 500 ms after the first evaluation change ref, never restarted, so a steady stream still refreshes it', async () => {
    const { fake } = await openApp('qa_lead', { list: pagedList(SIXTY) });
    await findTable();
    await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
    const stream = live.sources.live()[0];
    await act(async () => {
      stream.open();
      stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    // Fake setTimeout from here on so the 500 ms window is measured on the test's clock, not the machine's.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pause = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));
    let rev = 43;
    const emitRef = async () => {
      rev += 1;
      const { payload, id } = changeEvent(rev, [{ collection: 'evaluations', id: 'EV-1001', version: rev, op: 'updated' }]);
      await act(async () => {
        stream.emit('change', payload, { id });
      });
    };
    try {
      // A burst: refs at 0 and 300 ms give no read before 500 ms, then exactly one at 500 ms.
      const before = listRequests(fake).length;
      await emitRef();
      await pause(300);
      expect(listRequests(fake).length, 'no read at 300 ms').toBe(before);
      await emitRef();
      await pause(199);
      expect(listRequests(fake).length, 'no read before 500 ms').toBe(before);
      await pause(1);
      expect(listRequests(fake).length, 'one read at 500 ms').toBe(before + 1);
      await pause(1200);
      expect(listRequests(fake).length, 'one read for the burst').toBe(before + 1);
      expect(listRequests(fake).at(-1).headers['x-groundline-background']).toBe('1');

      // A steady stream, a ref every 200 ms for 1.6 s: a trailing debounce would never read while it lasts.
      // Windows open at 0, 600 and 1200 ms and close at 500, 1100 and 1700 ms, so two reads land inside the 1.6 s.
      const streamStart = listRequests(fake).length;
      for (let i = 0; i < 8; i += 1) {
        await emitRef();
        await pause(200);
      }
      const during = listRequests(fake).length - streamStart;
      expect(during, 'reads while the stream lasts').toBeGreaterThanOrEqual(1);
      expect(during, 'at most one read per 500 ms window').toBeLessThanOrEqual(4);
      expect(during, 'one read per window that closed').toBe(2);
    } finally {
      vi.useRealTimers();
    }
  }, 30000);

  // @spec UI-WORK-STATE-019, UI-WORK-TABLE-037, UI-WORK-STATE-020
  it('keeps the rows and shows a StaleMarker above the table when a background refresh fails', async () => {
    const { fake } = await openApp('qa_lead', {
      // STORE_BUSY: a 503 STORE_UNAVAILABLE would move the whole workspace to StoreUnavailable (DATA-LOAD-014).
      list: [pagedList(SIXTY), replyError(503, 'STORE_BUSY', 'The data store is busy.')],
    });
    const table = await findTable();
    await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
    const stream = live.sources.live()[0];
    await act(async () => {
      stream.open();
      stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    const before = listRequests(fake).length;
    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-1001', version: 4, op: 'updated' }]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });
    await waitFor(() => expect(listRequests(fake).length).toBeGreaterThan(before), FIND);

    const marker = await within(main()).findByText(/Not up to date since/, {}, FIND);
    const kept = main().querySelector('table');
    expect(kept).toBeTruthy();
    expect(kept.querySelectorAll('tbody tr')).toHaveLength(25);
    // The marker sits above the table.
    expect(marker.compareDocumentPosition(kept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(main()).queryByText('No evaluations yet')).toBeNull();
    expect(table.textContent).toContain('EV-1001');
    // The count stays the kept list's: no zero count after the failed refresh (UI-WORK-STATE-020).
    await expectFooter(1, 25, 60);
    expect(within(main()).queryByText(/Rows 0 to 0|of 0\b/)).toBeNull();
  });
});

describe('small screens', () => {
  // @spec UI-WORK-TABLE-024
  it('renders each evaluation as a card with ID, status, classification, SLA chip, Care Navigator and program below 768 px', async () => {
    const rows = [summaryRow(1, { status: 'submitted', scoreClassification: 'critical', activeAttempt: openAttemptView('qa_lead_review') })];
    await openApp('qa_lead', { list: pagedList(rows), width: 600 });
    const link = await within(main()).findByRole('link', { name: 'EV-1001' }, FIND);
    expect(within(main()).queryByRole('table')).toBeNull();
    let card = link;
    while (card && !card.textContent.includes(CN_A_CURRENT)) card = card.parentElement;
    expect(card, 'the card holding EV-1001').toBeTruthy();
    expect(card.textContent).toMatch(statusTextPattern('submitted'));
    expect(card.textContent).toContain(CLASSIFICATION_LABELS.critical);
    expect(card.textContent).toMatch(/overdue/i);
    expect(card.textContent).toContain(programShown('HAVEN'));
    expect(main().querySelectorAll('[class*="overflow-x-auto"], [class*="overflow-x-scroll"]')).toHaveLength(0);
  });

  /** The visible text of the card chip of EV-1001 and its visually hidden text. */
  async function cardChip() {
    await within(main()).findByRole('link', { name: 'EV-1001' }, FIND);
    const chip = main().querySelector('[data-slot="sla-chip"]');
    expect(chip, 'the card SLA chip').not.toBeNull();
    const visible = chip.cloneNode(true);
    for (const el of visible.querySelectorAll('.sr-only')) el.remove();
    return { visible: visible.textContent, hidden: chip.querySelector('.sr-only')?.textContent ?? '' };
  }

  // @spec UI-WORK-TABLE-042
  it('shows the compact SLA chip on a card that carries a selection checkbox at 390 px', async () => {
    const rows = [summaryRow(1, { activeAttempt: openAttemptView('qa_lead_review') })];
    await openApp('qa_lead', { list: pagedList(rows), width: 390 });
    const chip = await cardChip();
    expect(within(main()).getAllByRole('checkbox').length).toBeGreaterThan(0);
    expect(chip.visible).toMatch(/^Overdue/);
    expect(chip.visible).not.toMatch(/escalated|follow-up/);
    expect(chip.hidden).toMatch(/escalated to Program Director|follow-up sent/);
  });

  // @spec UI-WORK-TABLE-042
  it('keeps the full SLA chip on a card without a selection checkbox at 390 px', async () => {
    const rows = [summaryRow(1, { activeAttempt: openAttemptView('qas_submission') })];
    await openApp('qas', { list: pagedList(rows), width: 390 });
    const chip = await cardChip();
    expect(within(main()).queryAllByRole('checkbox')).toHaveLength(0);
    expect(chip.visible).toMatch(/escalated to Program Director|follow-up sent/);
  });
});

describe('the no-program state', () => {
  // @spec UI-NAV-BOOT-018, IAM-SCOPE-009
  it.each([
    ['qas', '#/evaluations'],
    ['qa_lead', '#/evaluations'],
    ['ops_lead', '#/evaluations'],
    ['program_director', '#/evaluations'],
    ['qa_lead', '#/pipeline?view=table'],
    ['ops_personnel', '#/evaluations'],
    ['qas', '#/work'],
    ['ops_personnel', '#/work'],
    ['qa_lead', '#/work'],
  ])('reaches Ready and shows the no-program state for a %s with no programs on %s', async (role, hash) => {
    await openApp(role, { hash, programCodes: [], list: () => reply(200, listBody([], { total: 0 })) });
    expect(screen.getByRole('banner')).toBeTruthy();
    expect((await within(main()).findAllByText(/no program/i, {}, FIND)).length).toBeGreaterThan(0);
    expect(within(main()).queryByRole('table')).toBeNull();
    expect(within(main()).queryByText('No evaluations yet')).toBeNull();
    expect(within(main()).queryByText(/Nothing assigned to you/)).toBeNull();
  });

  // @spec IAM-SCOPE-009
  it('does not show the no-program state to an Administrator, whose programCodes are always empty', async () => {
    await openApp('administrator', { programCodes: [] });
    await findTable();
    expect(within(main()).queryByText(/no program (has been )?assigned/i)).toBeNull();
  });
});
