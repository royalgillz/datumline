// App-level tests for the notification center, src/shell/pages/NotificationsPage.jsx
// registered for the `notifications` route in src/shell/RoutedPage.jsx
// (sub-slice 3b, area B7): the route for every role, grouping by day in each
// item's display timezone, the filter chips, collapsing consecutive items of
// one groupKey, cursor paging, closed-work labels, link availability, opening
// from the center, and live refetch of the rows in view.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Notification
// Bell and Center: Center, Live; Route table: `#/notifications`, any signed-in
// user, nav key none, title "Notifications"), the notifications design (Read
// API: GET /api/notifications with unread, category, priority, cursor and
// limit, newest first, meta.nextCursor; GET /api/notifications?ids=; the
// groupKey collapse; closed work labels; Deep Links) and the design-system
// Display timezone rule (UI-DS-TZ-009: params.timezone when present,
// otherwise settings.organization.timezone, America/New_York in the
// bootstrap fixture).
//
// DOM contract the tests rely on, shared with NotificationBell.test.jsx: rows
// are `li`; an available link is an `a` with the routeFor href; the entity
// chip's whole text is the entity ID; the relative time is a `<time
// dateTime>`; the unread dot carries the accessible text "Unread". Each day
// group is a `section` (or an element with role group or region) holding its
// day heading (h2 or h3) and that day's rows. A collapsed group row has a
// control with aria-expanded.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { capabilitiesFor, ROLE_KEYS } from '../../../src/domain/capabilities.js';
import { routeFor } from '../../../src/shell/routes.js';
import { NOTIFICATION_CATEGORY_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { AUTH_ME_QA_LEAD, createFakeApi, reply, replyError, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const SUMMARY_PATH = '/api/notifications/queries/summary';
const LIST_PATH = '/api/notifications';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const UNAVAILABLE_NOTE = 'No longer available to you';
const QA_LEAD = AUTH_ME_QA_LEAD.data.user.id;

const ROLE_NAMES = Object.freeze({
  qas: 'Test QAS',
  qa_lead: 'Test QA Lead',
  ops_personnel: 'Test Operations',
  ops_lead: 'Test Operations Lead',
  program_director: 'Test Program Director',
  administrator: 'Test Administrator',
});

function authMeFor(role) {
  return {
    data: {
      user: {
        id: userId(20 + ROLE_KEYS.indexOf(role)),
        name: ROLE_NAMES[role],
        email: `${role}@test.local`,
        role,
        programCodes: role === 'administrator' ? [] : ['HAVEN'],
        capabilities: [...capabilitiesFor(role)],
      },
      session: { ...SESSION_INFO },
    },
  };
}

function notification(n, extra = {}) {
  const evaluationId = `EV-${1040 + n}`;
  const createdAtIso = new Date(Date.parse('2026-10-08T15:00:00.000Z') + n * 60_000).toISOString();
  return {
    id: `NOTIF-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    version: 1,
    createdAtIso,
    updatedAtIso: createdAtIso,
    recipientUserId: QA_LEAD,
    type: 'evaluation_submitted',
    category: 'workflow',
    priority: 'action',
    params: { evaluationId, severity: 'high' },
    link: { entityType: 'evaluation', entityId: evaluationId, focus: 'decision' },
    programCode: 'HAVEN',
    groupKey: `evaluation:${evaluationId}:${n}`,
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
    ...extra,
  };
}

/** An SLA notification on EV-1050 in the reminder group of one attempt chain. */
function slaReminder(n, type, extra = {}) {
  return notification(n, {
    type,
    category: 'sla',
    params: { evaluationId: 'EV-1050', stageType: 'qa_lead_review', dueAtIso: '2026-10-08T14:00:00.000Z', timezone: 'America/New_York' },
    link: { entityType: 'evaluation', entityId: 'EV-1050', focus: 'sla' },
    groupKey: 'attempt:ATT-01JA4M3Z8K0000000000000001',
    ...extra,
  });
}

let server;
let live;

function listBody(items, nextCursor = null, missing) {
  return { data: items, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor, ...(missing ? { missing } : {}) } };
}

/** GET /api/notifications: `?ids=` reads from server.byId, otherwise the page named by `cursor`. */
function listResponder(request) {
  const query = new URLSearchParams(request.query);
  const ids = query.get('ids');
  if (ids !== null) {
    const wanted = ids.split(',');
    return reply(200, listBody(wanted.map((id) => server.byId.get(id)).filter(Boolean), null, wanted.filter((id) => !server.byId.has(id))));
  }
  const page = server.pages[query.get('cursor') ?? ''] ?? { items: [], nextCursor: null };
  return reply(200, listBody(page.items, page.nextCursor));
}

/** Serve `items` as the first page (and by ID), with optional further pages keyed by cursor. */
function serve(items, { nextCursor = null, pages = {} } = {}) {
  server.pages = { '': { items, nextCursor }, ...pages };
  server.byId = new Map([...items, ...Object.values(pages).flatMap((p) => p.items)].map((n) => [n.id, n]));
}

/** Sign in as `authMe`, render the App at #/notifications, confirm the live stream and wait for the page. */
async function openCenter({ authMe = AUTH_ME_QA_LEAD, hash = '#/notifications' } = {}) {
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapFor(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', LIST_PATH, listResponder);
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  await waitFor(() => expect(fake.requestsTo('GET', LIST_PATH).length).toBeGreaterThan(0), FIND);
  return { fake, stream };
}

function main() {
  return document.getElementById('main-content');
}

/** The innermost `li` row whose text names `entityId`. */
function rowFor(container, entityId) {
  const rows = [...container.querySelectorAll('li')].filter((li) => (li.textContent ?? '').includes(entityId));
  const row = rows.find((li) => !rows.some((other) => other !== li && li.contains(other)));
  if (!row) throw new Error(`No notification row names ${entityId}`);
  return row;
}

function hasUnreadDot(row) {
  return within(row).queryAllByText('Unread').length > 0 || within(row).queryAllByLabelText('Unread').length > 0;
}

function isShown(element) {
  for (let node = element; node; node = node.parentElement) {
    if (node.hidden) return false;
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function shownChips(entityId) {
  return within(main())
    .queryAllByText(entityId, { exact: true })
    .filter(isShown);
}

function dayHeadingOf(row) {
  const group = row.closest('section, [role="group"], [role="region"]');
  const heading = group?.querySelector('h2, h3, [role="heading"]');
  return (heading?.textContent ?? '').replace(/2026/g, ' ');
}

/** A filter chip by name, whichever toggle role it takes. */
function chip(name) {
  for (const role of ['button', 'checkbox', 'switch', 'radio', 'option']) {
    const found = within(main()).queryByRole(role, { name });
    if (found) return found;
  }
  return null;
}

function listQueries(fake) {
  return fake.requestsTo('GET', LIST_PATH).map((r) => new URLSearchParams(r.query));
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  server = { pages: {}, byId: new Map() };
  serve([]);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

describe('the notifications route', () => {
  // @spec UI-NAV-ROUTE-027
  it.each(ROLE_KEYS)('opens #/notifications for %s with the title "Notifications" and no active sidebar item', async (role) => {
    const { fake } = await openCenter({ authMe: authMeFor(role) });

    expect(document.title).toContain('Notifications');
    expect(screen.queryByRole('heading', { level: 1, name: 'This page is not available for your role' })).toBeNull();
    const primary = screen.getByRole('navigation', { name: 'Primary' });
    expect(primary.querySelector('[aria-current="page"]')).toBeNull();
    expect(fake.requestsTo('GET', LIST_PATH).length).toBeGreaterThan(0);
  });
});

describe('the list', () => {
  // @spec UI-NAV-CENTER-001
  it('groups items by day, choosing each day in params.timezone when present and the organization timezone otherwise', async () => {
    const honolulu = notification(5, {
      type: 'sla_overdue',
      category: 'sla',
      createdAtIso: '2026-10-08T05:00:00.000Z',
      params: { evaluationId: 'EV-1045', stageType: 'qa_lead_review', dueAtIso: '2026-10-08T04:00:00.000Z', timezone: 'Pacific/Honolulu' },
      link: { entityType: 'evaluation', entityId: 'EV-1045', focus: 'sla' },
    });
    const newYork = notification(4, { createdAtIso: '2026-10-08T04:30:00.000Z' });
    serve([honolulu, newYork]);
    await openCenter();

    const honoluluRow = await waitFor(() => rowFor(main(), 'EV-1045'), FIND);
    const newYorkRow = rowFor(main(), 'EV-1044');
    const honoluluDay = dayHeadingOf(honoluluRow);
    const newYorkDay = dayHeadingOf(newYorkRow);

    expect(honoluluDay).not.toBe('');
    expect(newYorkDay).not.toBe('');
    expect(honoluluDay).not.toBe(newYorkDay);
    expect(honoluluDay).toMatch(/(^|\D)7(\D|$)/);
    expect(newYorkDay).toMatch(/(^|\D)8(\D|$)/);
  });

  // @spec UI-NAV-CENTER-002
  it('offers the filter chips Unread, each category and Action needed, each a checkbox narrowing the list request', async () => {
    const user = userEvent.setup();
    serve([notification(2), notification(1, { priority: 'info', readAtIso: '2026-10-08T15:30:00.000Z' })]);
    const { fake } = await openCenter();
    await waitFor(() => rowFor(main(), 'EV-1042'), FIND);

    // Exactly these checkboxes, in this order, inside the Filters group (design: Notification Bell and Center).
    const filters = within(main()).getByRole('group', { name: 'Filters' });
    const box = (name) => within(filters).getByRole('checkbox', { name });
    const names = ['Unread', ...Object.values(NOTIFICATION_CATEGORY_LABELS), 'Action needed'];
    const boxes = within(filters).getAllByRole('checkbox');
    expect(boxes).toHaveLength(7);
    expect(names.map((name) => boxes.indexOf(box(name)))).toEqual([0, 1, 2, 3, 4, 5, 6]);

    await user.click(box('Unread'));
    await waitFor(() => expect(listQueries(fake).some((q) => q.get('unread') === 'true')).toBe(true));

    await user.click(box('Action needed'));
    await waitFor(() => expect(listQueries(fake).some((q) => (q.get('priority') ?? '').split(',').includes('action'))).toBe(true));

    await user.click(box('Workflow'));
    await waitFor(() => expect(listQueries(fake).some((q) => (q.get('category') ?? '').split(',').includes('workflow'))).toBe(true));
    // Two category chips ticked send both categories (Decisions: "Notification center filters and grouping").
    await user.click(box('SLA'));
    await waitFor(() => expect(listQueries(fake).some((q) => q.get('category') === 'workflow,sla')).toBe(true));
  });

  // @spec UI-NAV-CENTER-003, NOTIF-BELL-009
  it('collapses consecutive items with the same groupKey into one row that expands', async () => {
    const user = userEvent.setup();
    const followUp = slaReminder(3, 'sla_overdue_follow_up', { priority: 'escalation' });
    const overdue = slaReminder(2, 'sla_overdue');
    serve([followUp, overdue, notification(1)]);
    await openCenter();
    await waitFor(() => rowFor(main(), 'EV-1041'), FIND);

    expect(shownChips('EV-1050')).toHaveLength(1);
    const toggle = [...main().querySelectorAll('[aria-expanded]')].find((el) => (el.closest('li')?.textContent ?? '').includes('EV-1050'));
    expect(toggle, 'the collapsed row has an expand control').toBeTruthy();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAccessibleName('Show 1 earlier');

    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
    expect(toggle).toHaveAccessibleName('Hide 1 earlier');
    await waitFor(() => expect(shownChips('EV-1050')).toHaveLength(2));
    const olderTime = main().querySelector(`time[datetime="${overdue.createdAtIso}"]`);
    expect(olderTime && isShown(olderTime)).toBe(true);
  });

  // @spec UI-NAV-CENTER-003, NOTIF-BELL-009
  it('keeps items with the same groupKey apart when they are not consecutive', async () => {
    const followUp = slaReminder(3, 'sla_overdue_follow_up', { priority: 'escalation' });
    const overdue = slaReminder(1, 'sla_overdue');
    serve([followUp, notification(2), overdue]);
    await openCenter();
    await waitFor(() => rowFor(main(), 'EV-1042'), FIND);

    expect(shownChips('EV-1050')).toHaveLength(2);
  });

  // @spec UI-NAV-CENTER-004
  it('pages with the cursor through "Load more" until meta.nextCursor is null', async () => {
    const user = userEvent.setup();
    serve([notification(3), notification(2)], { nextCursor: 'cursor-page-2', pages: { 'cursor-page-2': { items: [notification(1)], nextCursor: null } } });
    const { fake } = await openCenter();
    await waitFor(() => rowFor(main(), 'EV-1043'), FIND);
    expect(within(main()).queryByText('EV-1041', { exact: true })).toBeNull();

    await user.click(within(main()).getByRole('button', { name: 'Load more' }));

    await waitFor(() => expect(listQueries(fake).some((q) => q.get('cursor') === 'cursor-page-2')).toBe(true));
    await waitFor(() => rowFor(main(), 'EV-1041'), FIND);
    expect(rowFor(main(), 'EV-1043')).toBeTruthy();
    await waitFor(() => expect(within(main()).queryByRole('button', { name: 'Load more' })).toBeNull());
  });
});

describe('rows in the center', () => {
  // Closed work carries no unread dot, read or not (UI-NAV-BELL-017).
  // @spec NOTIF-BELL-008, UI-NAV-BELL-011
  it('shows closed work muted with its label and no unread dot, read or not', async () => {
    serve([
      notification(3, { workClosedReason: 'completed', workClosedAtIso: '2026-10-08T15:40:00.000Z' }),
      notification(2, { workClosedReason: 'no_longer_assigned', workClosedAtIso: '2026-10-08T15:40:00.000Z', readAtIso: '2026-10-08T15:35:00.000Z' }),
      notification(1, { workClosedReason: 'withdrawn', workClosedAtIso: '2026-10-08T15:40:00.000Z' }),
    ]);
    await openCenter();
    await waitFor(() => rowFor(main(), 'EV-1043'), FIND);

    for (const [entityId, text, unread] of [
      ['EV-1043', 'Done', false],
      ['EV-1042', 'No longer assigned to you', false],
      ['EV-1041', 'No longer needed', false],
    ]) {
      const row = rowFor(main(), entityId);
      expect(within(row).getByText(text, { exact: true }).className).toMatch(/muted/);
      expect(hasUnreadDot(row)).toBe(unread);
    }
  });

  // @spec UI-NAV-BELL-016
  it('shows no entity chip on a recurrence case notice, and keeps it on an evaluation notice', async () => {
    const caseId = 'RC-01JA4M3Z8K000000000000000C';
    serve([
      notification(2, {
        type: 'recurrence_case_routed',
        category: 'recurrence',
        params: { recurrenceCaseId: caseId, careNavigatorNameSnapshot: 'Test Navigator Nine', flagCode: 'RF-04', requiredActionKey: 'escalation_corrective' },
        link: { entityType: 'recurrence_case', entityId: caseId, focus: null },
        groupKey: `recurrence_case:${caseId}`,
      }),
      notification(1),
    ]);
    await openCenter();
    await waitFor(() => rowFor(main(), 'Test Navigator Nine'), FIND);

    expect(rowFor(main(), 'Test Navigator Nine').textContent).not.toContain(caseId);
    expect(shownChips(caseId)).toHaveLength(0);
    expect(shownChips('EV-1041').length, 'the evaluation notice keeps its chip').toBeGreaterThan(0);
  });

  // @spec UI-NAV-BELL-015, NOTIF-LINK-015, UI-NAV-OPEN-008
  it('renders a linkAvailable false item as plain text with the note; a click marks it read and stays on the page', async () => {
    const user = userEvent.setup();
    const item = notification(1, { linkAvailable: false });
    serve([item]);
    const { fake } = await openCenter();
    const path = `/api/notifications/${item.id}/actions/markRead`;
    fake.on('POST', path, reply(200, { data: { ...item, version: 2, readAtIso: '2026-10-08T16:00:00.000Z' }, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } }));

    const row = await waitFor(() => rowFor(main(), 'EV-1041'), FIND);
    expect(row.querySelector('a[href]')).toBeNull();
    expect(within(row).getByText(UNAVAILABLE_NOTE)).toBeInTheDocument();

    await user.click(within(row).getByText('EV-1041', { exact: true }));
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(1));
    expect(window.location.hash).toBe('#/notifications');
    expect(rowFor(main(), 'EV-1041')).toBeTruthy();
  });

  // @spec UI-NAV-OPEN-007
  it('keeps the row unread in the center when markRead fails with other than STALE_VERSION', async () => {
    const user = userEvent.setup();
    const item = notification(1, { linkAvailable: false });
    serve([item]);
    const { fake } = await openCenter();
    const path = `/api/notifications/${item.id}/actions/markRead`;
    fake.on('POST', path, replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-mark-0500' }));

    const row = await waitFor(() => rowFor(main(), 'EV-1041'), FIND);
    expect(hasUnreadDot(row)).toBe(true);
    await user.click(within(row).getByText('EV-1041', { exact: true }));
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(1));
    await act(async () => {});

    expect(window.location.hash).toBe('#/notifications');
    expect(hasUnreadDot(rowFor(main(), 'EV-1041'))).toBe(true);
    expect(fake.requestsTo('POST', path)).toHaveLength(1);
  });

  // @spec UI-NAV-OPEN-001, UI-NAV-OPEN-002, NOTIF-LINK-008
  it('opens an available item from the center: markRead, then its link', async () => {
    const user = userEvent.setup();
    const item = notification(1);
    serve([item]);
    const { fake } = await openCenter();
    const path = `/api/notifications/${item.id}/actions/markRead`;
    fake.on('POST', path, reply(200, { data: { ...item, version: 2, readAtIso: '2026-10-08T16:00:00.000Z' }, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } }));

    const row = await waitFor(() => rowFor(main(), 'EV-1041'), FIND);
    const href = routeFor({ type: 'evaluation', id: 'EV-1041', focus: 'decision' });
    const anchor = row.querySelector('a[href]');
    expect(anchor.getAttribute('href')).toBe(href);
    await user.click(anchor);

    await waitFor(() => expect(window.location.hash).toBe(href));
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(1));
    expect(fake.requestsTo('POST', path)[0].body).toEqual({ baseVersion: 1 });
  });
});

describe('live updates in the center', () => {
  // @spec UI-NAV-NLIVE-002, NOTIF-LIVE-005
  it('fetches the changed notification rows in view by ids and shows their new state', async () => {
    const inView = notification(2);
    serve([inView, notification(1)]);
    const { fake, stream } = await openCenter();
    const row = await waitFor(() => rowFor(main(), 'EV-1042'), FIND);
    expect(hasUnreadDot(row)).toBe(true);

    const readCopy = { ...inView, version: 2, readAtIso: '2026-10-08T16:00:00.000Z' };
    server.byId.set(inView.id, readCopy);
    const outOfView = 'NOTIF-01JA4M3Z8K0000000000000099';
    const { payload, id } = changeEvent(43, [
      { collection: 'notifications', id: inView.id, version: 2, op: 'updated' },
      { collection: 'notifications', id: outOfView, version: 1, op: 'created' },
    ]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });

    await waitFor(() => expect(listQueries(fake).some((q) => (q.get('ids') ?? '').split(',').includes(inView.id))).toBe(true), FIND);
    for (const query of listQueries(fake).filter((q) => q.get('ids') !== null)) {
      expect(query.get('ids').split(',')).not.toContain(outOfView);
    }
    await waitFor(() => expect(hasUnreadDot(rowFor(main(), 'EV-1042'))).toBe(false), FIND);
  });
});
