// My coaching for Operational Personnel (sub-slice 3d, area D4): the
// Evaluations list titled "My coaching" in two groups, Active and Completed,
// each its own DataTable with its own list request, paging and loading, empty,
// error and stale states, no default filter chip and no export control; a
// `revoked` ref removes the row on the group's next refetch; Care Navigator
// names link to profiles.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it unchanged
// to tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Table View and
// List Conventions, My coaching: the two groups, their list requests and
// empty texts, visibility following the evaluation's state, the profile link
// rule; Export: no export action for Operational Personnel),
// docs/intent/reporting/reporting-design.md (the list titled "My coaching"),
// docs/intent/identity-access/identity-access-design.md (IAM-VIS-042) and
// decision G49 of docs/research/slice3/decisions-3.md.
//
// Module contract under test (plan notes for area D4): src/work/MyCoaching.jsx
// renders the #/evaluations page for a user holding evaluation.coach (nav
// labelByCapability in src/shell/nav.js). Everything is reached through the
// real App (signin-app-harness.js, the scripted fetch double and the live
// doubles of fake-event-source.js), on real timers.
// A `change` ref for an evaluation shown in a group refetches that group
// (data-platform design, Live Updates); the revoked test relies on it.
//
// DOM contract relied on: each group is a section headed by an h2 "Active"
// or "Completed" holding its own shared DataTable (data-slot="data-table");
// each DataTable footer reads "Rows {first} to {last} of {total}" with
// buttons whose names start with "Previous" and "Next"; skeleton rows are
// Skeleton blocks (data-slot="skeleton").
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { createFakeApi, deferred, reply, replyError, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { getSidebarNav, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const FIND = { timeout: 15000 };

const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const EMPTY_MY_WORK = { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } };

const OPS_ID = userId(3);
const CN_A = 'CN-01JA4M3Z8K0000000000000007';
const CN_B = 'CN-01JA4M3Z8K0000000000000008';
const CN_A_NAME = 'Avery Haven';
const CN_B_NAME = 'Blake Both';

const ACTIVE_STATUSES = ['assigned_ops', 'coaching_delivered'];
const NON_FILTER_PARAMS = new Set(['limit', 'cursor', 'sort']);

const AUTH_ME_OPS = Object.freeze({
  data: {
    user: {
      id: OPS_ID,
      name: 'Test Ops Personnel',
      email: 'ops_personnel@test.local',
      role: 'ops_personnel',
      programCodes: ['HAVEN'],
      capabilities: [...capabilitiesFor('ops_personnel')],
    },
    session: { ...SESSION_INFO },
  },
});

function careNavigator(id, name) {
  return { id, version: 1, name, employeeId: null, programCodes: ['HAVEN'], status: 'active', createdAtIso: '2026-01-05T15:00:00.000Z', updatedAtIso: '2026-01-05T15:00:00.000Z' };
}

function bootstrapOf(authMe) {
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  bootstrap.data.careNavigators = [careNavigator(CN_A, CN_A_NAME), careNavigator(CN_B, CN_B_NAME)];
  return bootstrap;
}

/** An EvaluationSummary row of the Operational Personnel user's visible set. */
function summaryRow(n, overrides = {}) {
  return {
    id: `EV-${2000 + n}`,
    version: 6,
    status: 'assigned_ops',
    programCode: 'HAVEN',
    careNavigatorId: n % 2 === 0 ? CN_B : CN_A,
    careNavigatorNameSnapshot: n % 2 === 0 ? CN_B_NAME : CN_A_NAME,
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
    assignedOpsUserId: OPS_ID,
    score: 64,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    flags: [],
    mrnMasked: '•••• 4821',
    encounterTypeId: null,
    encounterLocal: '2026-09-28T10:15',
    encounterAtIso: '2026-09-28T14:15:00.000Z',
    timezone: 'America/New_York',
    createdAtIso: '2026-09-28T15:00:00.000Z',
    updatedAtIso: '2026-10-06T15:00:00.000Z',
    allowedActions: [],
    activeAttempt: null,
    ...overrides,
  };
}

const closedRow = (n) => summaryRow(n, { status: 'closed', assignedOpsUserId: OPS_ID });

function listBody(rows, { total = rows.length, nextCursor = null } = {}) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor, total, excluded: {} } };
}

function paramsOf(request) {
  return new URLSearchParams(request.query ?? '');
}

function statusesOf(request) {
  return (paramsOf(request).get('status') ?? '').split(',').filter(Boolean).sort();
}

const isActiveRequest = (request) => JSON.stringify(statusesOf(request)) === JSON.stringify([...ACTIVE_STATUSES].sort());
const isCompletedRequest = (request) => JSON.stringify(statusesOf(request)) === JSON.stringify(['closed']);

/** Pages of `rows` with cursors "cur-{offset}" and meta.total. */
function pageOf(rows, request) {
  const q = paramsOf(request);
  const limit = Number(q.get('limit') ?? 25);
  const offset = q.get('cursor') ? Number(q.get('cursor').replace('cur-', '')) : 0;
  const next = offset + limit < rows.length ? `cur-${offset + limit}` : null;
  return reply(200, listBody(rows.slice(offset, offset + limit), { total: rows.length, nextCursor: next }));
}

/**
 * A server double for GET /api/evaluations as the server's role scope answers
 * an Operational Personnel caller: `server.active` and `server.completed` are
 * the two sets; `server.failActive` and friends script failures; a `?ids=`
 * read answers rows still in either set.
 */
function coachingServer(server) {
  return (request) => {
    const q = paramsOf(request);
    if (q.has('ids')) {
      const ids = q.get('ids').split(',');
      return reply(200, listBody([...server.active, ...server.completed].filter((row) => ids.includes(row.id))));
    }
    if (isActiveRequest(request)) {
      if (server.activeResponder) return server.activeResponder(request);
      return pageOf(server.active, request);
    }
    if (isCompletedRequest(request)) {
      if (server.completedResponder) return server.completedResponder(request);
      return pageOf(server.completed, request);
    }
    return replyError(422, 'VALIDATION_FAILED', 'Some values need attention.');
  };
}

let live;
let server;

async function openMyCoaching({ hash = '#/evaluations' } = {}) {
  setViewportWidth(1280);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const fake = scriptSignedInFlow(createFakeApi(), { authMe: AUTH_ME_OPS, bootstrap: reply(200, bootstrapOf(AUTH_ME_OPS)) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  fake.on('GET', LIST_PATH, coachingServer(server));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash });
  await screen.findByRole('banner', {}, FIND);
  await screen.findByRole('heading', { level: 1 }, FIND);
  return { fake, user: userEvent.setup() };
}

function main() {
  return screen.getByRole('main');
}

/** The section of group `name` ("Active" or "Completed"). */
async function findGroup(name) {
  const heading = await within(main()).findByRole('heading', { level: 2, name: new RegExp(`^${name}\\b`) }, FIND);
  const section = heading.closest('section') ?? heading.parentElement;
  return section;
}

function listRequests(fake) {
  return fake.requestsTo('GET', LIST_PATH).filter((request) => !paramsOf(request).has('ids'));
}

function rowIds(group) {
  return [...group.querySelectorAll('tbody tr')].map((tr) => within(tr).getAllByRole('link')[0].textContent.trim());
}

async function expectFooter(group, first, last, total) {
  await within(group).findByText(new RegExp(`^\\s*Rows ${first} to ${last} of ${total}\\s*$`), {}, FIND);
}

async function openStream() {
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return stream;
}

beforeEach(() => {
  resetBrowserState();
  window.sessionStorage.clear();
  server = {
    active: [summaryRow(1), summaryRow(2, { status: 'coaching_delivered' }), summaryRow(3)],
    completed: [closedRow(11), closedRow(12)],
  };
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
  vi.restoreAllMocks();
});

describe('the page', () => {
  // @spec RPT-LIST-004, UI-WORK-TABLE-003, IAM-VIS-042
  it('is titled "My coaching" and shows the Active and Completed groups, each a DataTable', async () => {
    await openMyCoaching();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^My coaching$/);
    const active = await findGroup('Active');
    const completed = await findGroup('Completed');
    expect(active).not.toBe(completed);
    for (const group of [active, completed]) {
      await within(group).findByRole('table', {}, FIND);
      expect(group.querySelectorAll('[data-slot="data-table"]')).toHaveLength(1);
    }
    // Active comes first.
    expect(active.compareDocumentPosition(completed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(rowIds(active)).toEqual(['EV-2001', 'EV-2002', 'EV-2003']), FIND);
    await waitFor(() => expect(rowIds(completed)).toEqual(['EV-2011', 'EV-2012']), FIND);
  });

  // @spec UI-NAV-MENU-013, RPT-LIST-004
  it('opens from the sidebar item My coaching', async () => {
    const { user } = await openMyCoaching({ hash: '#/work' });
    const nav = getSidebarNav();
    await user.click(within(nav).getByRole('link', { name: /^My coaching$/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations'));
    expect(await screen.findByRole('heading', { level: 1, name: /^My coaching$/ }, FIND)).toBeTruthy();
    await findGroup('Active');
    await findGroup('Completed');
  });

  // @spec UI-WORK-EXPORT-006, IAM-VIS-042
  it('shows no Export CSV control and no export menu entry to Operational Personnel', async () => {
    const { user } = await openMyCoaching();
    await within(await findGroup('Completed')).findByRole('table', {}, FIND);
    const found = [];
    const scan = () => {
      for (const role of ['button', 'link', 'menuitem', 'option']) found.push(...screen.queryAllByRole(role, { name: /export/i }));
    };
    scan();
    for (const trigger of within(main()).queryAllByRole('button').filter((b) => b.getAttribute('aria-haspopup') === 'menu')) {
      await user.click(trigger);
      scan();
      await user.keyboard('{Escape}');
    }
    expect(found).toEqual([]);
    expect(main().textContent).not.toMatch(/Export CSV/i);
  });
});

describe('the two list requests', () => {
  // @spec UI-WORK-TABLE-026, UI-WORK-TABLE-003
  it('loads Active with status=assigned_ops,coaching_delivered and Completed with status=closed, and no other filter', async () => {
    const { fake } = await openMyCoaching();
    await within(await findGroup('Completed')).findByRole('table', {}, FIND);
    const requests = listRequests(fake);
    expect(requests.filter(isActiveRequest).length).toBeGreaterThan(0);
    expect(requests.filter(isCompletedRequest).length).toBeGreaterThan(0);
    expect(requests.every((request) => isActiveRequest(request) || isCompletedRequest(request)), requests.map((r) => r.query).join(' ')).toBe(true);
    for (const request of requests) {
      const keys = [...paramsOf(request).keys()].filter((key) => key !== 'status' && !NON_FILTER_PARAMS.has(key));
      expect(keys, request.url).toEqual([]);
    }
    // No default filter chip in either group.
    expect(within(main()).queryByRole('button', { name: /^Clear (all|filters)$/i })).toBeNull();
  });

  // @spec UI-WORK-TABLE-026
  it('pages each group on its own', async () => {
    server.active = Array.from({ length: 30 }, (_, i) => summaryRow(i + 1));
    const { fake, user } = await openMyCoaching();
    const active = await findGroup('Active');
    const completed = await findGroup('Completed');
    await expectFooter(active, 1, 25, 30);
    await expectFooter(completed, 1, 2, 2);
    const completedBefore = listRequests(fake).filter(isCompletedRequest).length;

    await user.click(within(active).getByRole('button', { name: /^Next\b/i }));
    await expectFooter(active, 26, 30, 30);
    expect(paramsOf(listRequests(fake).filter(isActiveRequest).at(-1)).get('cursor')).toBe('cur-25');
    expect(rowIds(active)[0]).toBe('EV-2026');
    // Completed keeps its first page and asks for no cursor.
    await expectFooter(completed, 1, 2, 2);
    for (const request of listRequests(fake).filter(isCompletedRequest).slice(completedBefore)) {
      expect(paramsOf(request).has('cursor')).toBe(false);
    }
    expect(rowIds(completed)).toEqual(['EV-2011', 'EV-2012']);
  });

  // @spec UI-WORK-TABLE-026
  it('shows a failed Active load as an error in that group while Completed shows its rows', async () => {
    server.activeResponder = () => replyError(500, 'INTERNAL', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-active-0007' });
    await openMyCoaching();
    const active = await findGroup('Active');
    const completed = await findGroup('Completed');
    await within(active).findByText('Groundline hit an unexpected error. Try again.', {}, FIND);
    expect(within(active).getByText('req-active-0007')).toBeTruthy();
    expect(within(active).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(within(active).queryByRole('table')).toBeNull();
    await within(completed).findByRole('table', {}, FIND);
    expect(rowIds(completed)).toEqual(['EV-2011', 'EV-2012']);
    expect(within(completed).queryByText(/unexpected error/)).toBeNull();
  });

  // @spec UI-WORK-TABLE-026
  it('shows skeleton rows in a group still loading while the other group shows its rows', async () => {
    const pending = deferred();
    server.completedResponder = () => pending;
    await openMyCoaching();
    const active = await findGroup('Active');
    const completed = await findGroup('Completed');
    await within(active).findByRole('table', {}, FIND);
    await waitFor(() => expect(completed.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0), FIND);
    expect(active.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);

    await act(async () => {
      pending.release(pageOf(server.completed, { query: '?status=closed&limit=25' }));
    });
    await within(completed).findByRole('table', {}, FIND);
  });

  // @spec UI-WORK-TABLE-026
  it('shows a failed background refresh of one group as a StaleMarker in that group, keeping its rows', async () => {
    const { fake } = await openMyCoaching();
    const active = await findGroup('Active');
    const completed = await findGroup('Completed');
    await waitFor(() => expect(rowIds(active)).toHaveLength(3), FIND);
    await waitFor(() => expect(rowIds(completed)).toHaveLength(2), FIND);
    const stream = await openStream();

    // STORE_BUSY: a 503 STORE_UNAVAILABLE would move the whole workspace to StoreUnavailable (DATA-LOAD-014).
    server.activeResponder = () => replyError(503, 'STORE_BUSY', 'The data store is busy.');
    const before = listRequests(fake).filter(isActiveRequest).length;
    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-2001', version: 7, op: 'updated' }]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });
    await waitFor(() => expect(listRequests(fake).filter(isActiveRequest).length).toBeGreaterThan(before), FIND);

    await within(active).findByText(/Not up to date since/, {}, FIND);
    expect(rowIds(active)).toEqual(['EV-2001', 'EV-2002', 'EV-2003']);
    expect(within(completed).queryByText(/Not up to date since/)).toBeNull();
  });
});

describe('empty groups', () => {
  // @spec UI-WORK-TABLE-033
  it('reads "No coaching assigned to you right now" when Active returns no rows', async () => {
    server.active = [];
    await openMyCoaching();
    const active = await findGroup('Active');
    await within(active).findByText('No coaching assigned to you right now', {}, FIND);
    expect(within(active).queryByRole('table')).toBeNull();
    await within(await findGroup('Completed')).findByRole('table', {}, FIND);
  });

  // @spec UI-WORK-TABLE-034
  it('reads "No accepted coaching yet" when Completed returns no rows', async () => {
    server.completed = [];
    await openMyCoaching();
    const completed = await findGroup('Completed');
    await within(completed).findByText('No accepted coaching yet', {}, FIND);
    expect(within(completed).queryByRole('table')).toBeNull();
    await within(await findGroup('Active')).findByRole('table', {}, FIND);
  });
});

describe('a revoked row', () => {
  // @spec UI-WORK-TABLE-035
  it('leaves the Active group on its next refetch after a revoked ref', async () => {
    const { fake } = await openMyCoaching();
    const active = await findGroup('Active');
    await waitFor(() => expect(rowIds(active)).toEqual(['EV-2001', 'EV-2002', 'EV-2003']), FIND);
    const stream = await openStream();

    // The evaluation was reassigned to another user: the server stops returning it.
    server.active = server.active.filter((row) => row.id !== 'EV-2002');
    const before = listRequests(fake).filter(isActiveRequest).length;
    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-2002', version: 7, op: 'revoked' }]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });

    await waitFor(() => expect(listRequests(fake).filter(isActiveRequest).length).toBeGreaterThan(before), FIND);
    await waitFor(() => expect(rowIds(active)).toEqual(['EV-2001', 'EV-2003']), FIND);
    expect(within(main()).queryByRole('link', { name: 'EV-2002' })).toBeNull();
    expect(rowIds(await findGroup('Completed'))).toEqual(['EV-2011', 'EV-2012']);
  });

  // @spec UI-WORK-TABLE-035
  it('leaves the Completed group on its next refetch after a revoked ref', async () => {
    const { fake } = await openMyCoaching();
    const completed = await findGroup('Completed');
    await waitFor(() => expect(rowIds(completed)).toEqual(['EV-2011', 'EV-2012']), FIND);
    const stream = await openStream();

    // An Administrator reopened the evaluation: it is no longer closed with the user's accepted response.
    server.completed = server.completed.filter((row) => row.id !== 'EV-2011');
    const before = listRequests(fake).filter(isCompletedRequest).length;
    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-2011', version: 9, op: 'revoked' }]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });

    await waitFor(() => expect(listRequests(fake).filter(isCompletedRequest).length).toBeGreaterThan(before), FIND);
    await waitFor(() => expect(rowIds(completed)).toEqual(['EV-2012']), FIND);
    expect(rowIds(await findGroup('Active'))).toEqual(['EV-2001', 'EV-2002', 'EV-2003']);
  });
});

describe('Care Navigator profile links', () => {
  // @spec UI-WORK-TABLE-036, UI-WORK-TABLE-009, RPT-PROFILE-018
  it('links each Care Navigator name in both groups to the profile', async () => {
    await openMyCoaching();
    for (const name of ['Active', 'Completed']) {
      const group = await findGroup(name);
      const table = await within(group).findByRole('table', {}, FIND);
      const links = within(table).getAllByRole('link', { name: new RegExp(`^(${CN_A_NAME}|${CN_B_NAME})$`) });
      expect(links.length, name).toBeGreaterThan(0);
      for (const link of links) {
        const target = link.textContent.trim() === CN_A_NAME ? CN_A : CN_B;
        expect(link.getAttribute('href'), `${name} ${link.textContent}`).toMatch(new RegExp(`#/care-navigators/${target}$`));
      }
    }
  });
});
