// App-level tests for opening a notification from the bell (sub-slice 3b,
// area B7): the unsaved-changes guard path with no dirty form, markRead only
// for unread items, navigation that does not wait for markRead, the silent
// settling of 409 STALE_VERSION, failures that leave the item unread, items
// rendered without a link, and the deep-link targets that open route
// placeholders until their slices ship.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Notification
// Bell and Center: Opening a notification, Links no longer available), the
// notifications design (Deep Links; Read API errors: STALE_VERSION settled
// without a dialog), the evaluation-workflow visibility rule EVAL-VIS-026, SLA's
// SLA-REASSIGN-026 (render half: earlier notifications of a removed
// Operational Personnel owner render without a link), and decisions G4
// (links to later-slice pages open the route placeholder) and G55 (no toast
// for mark-read on open) in docs/research/slice3/decisions-3.md.
//
// Slice 3 registers no editable form, so the unsaved-changes guard always
// passes with no dirty form; the Leave and Save and leave paths of
// UI-NAV-OPEN-001 and 002 are tested with the slice-4 forms.
//
// The App is the black box (signin-app-harness.js) with the scripted fetch
// double and the EventSource double, as in NotificationBell.test.jsx, whose
// DOM contract these tests share (rows are `li`, an available link is an `a`
// with the routeFor href, the entity chip's whole text is the entity ID, the
// unread dot carries the accessible text "Unread", the popover is role
// "dialog").
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { routeFor } from '../../../src/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QA_LEAD,
  createFakeApi,
  deferred,
  reply,
  replyError,
  SESSION_INFO,
  STORE_EPOCH,
  userId,
} from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const SUMMARY_PATH = '/api/notifications/queries/summary';
const LIST_PATH = '/api/notifications';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const UNAVAILABLE_NOTE = 'No longer available to you';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A GET /api/auth/me body for a test account of `role`. */
function authMeFor(role, n, name) {
  return {
    data: {
      user: {
        id: userId(n),
        name,
        email: `${role}@test.local`,
        role,
        programCodes: role === 'administrator' ? [] : ['HAVEN'],
        capabilities: [...capabilitiesFor(role)],
      },
      session: { ...SESSION_INFO },
    },
  };
}

const AUTH_ME_ADMIN = authMeFor('administrator', 6, 'Test Administrator');
const AUTH_ME_OPS = authMeFor('ops_personnel', 4, 'Test Operations');

function notification(n, recipientUserId, extra = {}) {
  const evaluationId = `EV-${1040 + n}`;
  const createdAtIso = new Date(Date.parse('2026-10-08T15:00:00.000Z') + n * 60_000).toISOString();
  return {
    id: `NOTIF-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    version: 2,
    createdAtIso,
    updatedAtIso: createdAtIso,
    recipientUserId,
    type: 'evaluation_submitted',
    category: 'workflow',
    priority: 'action',
    params: { evaluationId, severity: 'high' },
    link: { entityType: 'evaluation', entityId: evaluationId, focus: 'decision' },
    programCode: 'HAVEN',
    groupKey: `evaluation:${evaluationId}`,
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
    ...extra,
  };
}

function markReadPath(item) {
  return `/api/notifications/${item.id}/actions/markRead`;
}

function markReadOk(item, storeRev = 43) {
  return reply(200, {
    data: { ...item, version: item.version + 1, readAtIso: '2026-10-08T16:00:00.000Z' },
    effects: { created: [], changed: [{ collection: 'notifications', id: item.id, version: item.version + 1 }] },
    meta: { storeEpoch: STORE_EPOCH, storeRev, auditEventIds: [], idempotentReplay: false },
  });
}

function staleVersion(item, latest) {
  return replyError(409, 'STALE_VERSION', 'This record changed since you loaded it.', { latest: { ...item, ...latest } });
}

let live;

/**
 * Sign in as `authMe` with a summary whose `latest` is `items`, render the
 * App at #/work, confirm the live stream, and wait for the ready bell.
 */
async function openWorkspace({ authMe = AUTH_ME_QA_LEAD, items }) {
  const unread = items.filter((n) => n.readAtIso === null).length;
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapFor(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, {
      data: { recipientUserId: authMe.data.user.id, unreadCount: unread, unreadActionCount: unread, latest: items },
      meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
    }),
  );
  fake.on('GET', LIST_PATH, reply(200, { data: items, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: '#/work' });
  await screen.findByRole('heading', { level: 1 }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const source = live.sources.live()[0];
  await act(async () => {
    source.open();
    source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  await screen.findByRole('button', { name: `Notifications, ${unread} unread` }, FIND);
  return { fake };
}

async function openPopover(user) {
  await user.click(screen.getByRole('button', { name: /^Notifications/ }));
  return screen.findByRole('dialog', {}, FIND);
}

/** The innermost `li` row whose text names `entityId` (its entity chip or title). */
function rowFor(container, entityId) {
  const rows = [...container.querySelectorAll('li')].filter((li) => (li.textContent ?? '').includes(entityId));
  const row = rows.find((li) => !rows.some((other) => other !== li && li.contains(other)));
  if (!row) throw new Error(`No notification row names ${entityId}`);
  return row;
}

function hasUnreadDot(row) {
  return within(row).queryAllByText('Unread').length > 0 || within(row).queryAllByLabelText('Unread').length > 0;
}

function hrefOf(item) {
  return routeFor({ type: item.link.entityType, id: item.link.entityId, focus: item.link.focus ?? undefined });
}

function successToasts() {
  return [...document.querySelectorAll('[role="status"] .text-status-success-fg')];
}

/** The focusable element of a row without a link: the row itself or its first focusable descendant. */
function focusTargetOf(row) {
  if (row.tabIndex >= 0 && row.hasAttribute('tabindex')) return row;
  return row.querySelector('button, [tabindex]:not([tabindex="-1"]), [role="button"]');
}

/** Wait long enough for a request the client would send at once. */
async function quiet(ms = 300) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

describe('opening a notification with an available link', () => {
  // @spec UI-NAV-OPEN-001, UI-NAV-OPEN-002, UI-NAV-OPEN-009, NOTIF-LINK-008, UI-DS-FEED-003
  it('passes the guard with no dirty form, sends markRead for an unread item, navigates to its link, and shows no toast', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id);
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), markReadOk(item));

    const popover = await openPopover(user);
    await user.click(rowFor(popover, 'EV-1041').querySelector('a[href]'));

    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)));
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
    const [request] = fake.requestsTo('POST', markReadPath(item));
    expect(request.body).toEqual({ baseVersion: item.version });
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
    await quiet();
    expect(successToasts()).toHaveLength(0);
  });

  // @spec UI-NAV-OPEN-001, UI-NAV-OPEN-002
  it('opens it the same way with Enter on the focused row link', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id);
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), markReadOk(item));

    const popover = await openPopover(user);
    rowFor(popover, 'EV-1041').querySelector('a[href]').focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)));
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
  });

  // @spec UI-NAV-OPEN-003
  it('sends no markRead for an item already read and still navigates', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id, { readAtIso: '2026-10-08T15:30:00.000Z' });
    const { fake } = await openWorkspace({ items: [item] });

    const popover = await openPopover(user);
    await user.click(rowFor(popover, 'EV-1041').querySelector('a[href]'));

    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)));
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
  });

  // @spec UI-NAV-OPEN-004
  it('navigates without waiting for markRead to complete', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id);
    const { fake } = await openWorkspace({ items: [item] });
    const held = deferred();
    fake.on('POST', markReadPath(item), held);

    const popover = await openPopover(user);
    await user.click(rowFor(popover, 'EV-1041').querySelector('a[href]'));

    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)));
    held.release(markReadOk(item));
  });

  // @spec NOTIF-LINK-009
  it('performs no workflow action other than marking the notification read', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id);
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), markReadOk(item));
    const before = fake.requests.length;

    const popover = await openPopover(user);
    await user.click(rowFor(popover, 'EV-1041').querySelector('a[href]'));
    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)));
    await quiet();

    const actions = fake.requests.slice(before).filter((r) => r.method === 'POST' && r.path.includes('/actions/'));
    expect(actions.map((r) => r.path)).toEqual([markReadPath(item)]);
  });
});

describe('markRead failures', () => {
  // @spec UI-NAV-OPEN-006, NOTIF-ERR-003, NOTIF-ERR-004
  it('settles 409 STALE_VERSION silently when the latest copy is already read: no dialog, no error, nothing more sent', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id);
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), staleVersion(item, { version: 3, readAtIso: '2026-10-08T15:59:00.000Z' }));

    const popover = await openPopover(user);
    await user.click(rowFor(popover, 'EV-1041').querySelector('a[href]'));
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
    await quiet(500);

    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('');
    expect(window.location.hash).toBe(hrefOf(item));
  });

  // @spec UI-NAV-OPEN-006, NOTIF-ERR-003, NOTIF-ERR-005
  it('sends markRead again with the latest version under a new Idempotency-Key when the latest copy is still unread', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id);
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), staleVersion(item, { version: 5, readAtIso: null }), markReadOk({ ...item, version: 5 }));

    const popover = await openPopover(user);
    await user.click(rowFor(popover, 'EV-1041').querySelector('a[href]'));

    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(2));
    const [first, second] = fake.requestsTo('POST', markReadPath(item));
    expect(first.body).toEqual({ baseVersion: item.version });
    expect(second.body).toEqual({ baseVersion: 5 });
    expect(second.headers['idempotency-key']).toMatch(UUID_V4);
    expect(second.headers['idempotency-key']).not.toBe(first.headers['idempotency-key']);
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(2);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // @spec UI-NAV-OPEN-007
  it('leaves the item shown as unread when markRead fails with another code', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id);
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-mark-0007' }));

    let popover = await openPopover(user);
    await user.click(rowFor(popover, 'EV-1041').querySelector('a[href]'));
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
    await quiet();

    if (screen.queryByRole('dialog')) await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    popover = await openPopover(user);
    expect(hasUnreadDot(rowFor(popover, 'EV-1041'))).toBe(true);
    expect(screen.getByRole('button', { name: /^Notifications/ })).toHaveAccessibleName('Notifications, 1 unread');
  });
});

describe('items rendered without a link', () => {
  // @spec UI-NAV-BELL-015, UI-NAV-OPEN-008, NOTIF-LINK-015, EVAL-VIS-026
  it('renders a linkAvailable false item as plain text with the note; a click marks it read, navigates nowhere and keeps it', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id, { linkAvailable: false });
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), markReadOk(item));

    const popover = await openPopover(user);
    const row = rowFor(popover, 'EV-1041');
    expect(row.querySelector('a[href]')).toBeNull();
    expect(within(row).getByText(UNAVAILABLE_NOTE)).toBeInTheDocument();

    await user.click(within(row).getByText('EV-1041', { exact: true }));
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
    expect(fake.requestsTo('POST', markReadPath(item))[0].body).toEqual({ baseVersion: item.version });
    await quiet();
    expect(window.location.hash).toBe('#/work');
    expect(within(screen.getByRole('dialog')).getAllByText('EV-1041', { exact: true }).length).toBeGreaterThan(0);
  });

  // @spec UI-NAV-OPEN-008, NOTIF-LINK-015
  it('marks a linkAvailable false item read on Enter and navigates nowhere', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id, { linkAvailable: false });
    const { fake } = await openWorkspace({ items: [item] });
    fake.on('POST', markReadPath(item), markReadOk(item));

    const popover = await openPopover(user);
    const target = focusTargetOf(rowFor(popover, 'EV-1041'));
    expect(target, 'the row without a link is still focusable').not.toBeNull();
    target.focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
    await quiet();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-NAV-OPEN-008
  it('sends no markRead when the linkless item is already read', async () => {
    const user = userEvent.setup();
    const unread = notification(2, AUTH_ME_QA_LEAD.data.user.id);
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id, { linkAvailable: false, readAtIso: '2026-10-08T15:30:00.000Z' });
    const { fake } = await openWorkspace({ items: [unread, item] });

    const popover = await openPopover(user);
    await user.click(within(rowFor(popover, 'EV-1041')).getByText('EV-1041', { exact: true }));
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-NAV-BELL-015
  it('renders an item whose link resolves to a route the user may not open as plain text with the note', async () => {
    const user = userEvent.setup();
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id, {
      type: 'system_job_failing',
      category: 'system',
      params: { jobName: 'sla.scan' },
      link: { entityType: 'system', entityId: 'sla.scan', focus: 'sla.scan' },
      linkAvailable: true,
    });
    await openWorkspace({ items: [item] });

    const popover = await openPopover(user);
    const row = rowFor(popover, 'sla.scan');
    expect(row.querySelector('a[href]')).toBeNull();
    expect(within(row).getByText(UNAVAILABLE_NOTE)).toBeInTheDocument();
  });

  // @spec SLA-REASSIGN-026, EVAL-VIS-026
  it('renders an Operational Personnel user\'s earlier notifications on a reassigned evaluation without a link', async () => {
    const user = userEvent.setup();
    const opsId = AUTH_ME_OPS.data.user.id;
    const assigned = notification(1, opsId, {
      type: 'evaluation_assigned_to_operations',
      params: { evaluationId: 'EV-1041' },
      link: { entityType: 'evaluation', entityId: 'EV-1041', focus: 'coaching' },
      readAtIso: '2026-10-08T15:20:00.000Z',
      linkAvailable: false,
    });
    const overdue = notification(2, opsId, {
      type: 'sla_overdue',
      category: 'sla',
      params: { evaluationId: 'EV-1041', stageType: 'ops_coaching', dueAtIso: '2026-10-08T14:00:00.000Z', timezone: 'America/New_York' },
      link: { entityType: 'evaluation', entityId: 'EV-1041', focus: 'sla' },
      groupKey: 'attempt:ATT-0001',
      linkAvailable: false,
    });
    await openWorkspace({ authMe: AUTH_ME_OPS, items: [overdue, assigned] });

    const popover = await openPopover(user);
    const rows = within(popover)
      .getAllByText('EV-1041', { exact: true })
      .map((chip) => chip.closest('li'));
    expect(new Set(rows).size).toBe(2);
    for (const row of rows) {
      expect(row.querySelector('a[href]')).toBeNull();
      expect(within(row).getByText(UNAVAILABLE_NOTE)).toBeInTheDocument();
    }
  });
});

describe('deep-link targets of later slices', () => {
  const cases = [
    {
      spec: 'NOTIF-LINK-005',
      authMe: AUTH_ME_QA_LEAD,
      extra: {
        type: 'sla_configuration_request_pending_approval',
        category: 'governance',
        params: { status: 'pending_approval' },
        link: { entityType: 'sla_configuration_request', entityId: 'SCR-0001', focus: null },
      },
      chip: 'SCR-0001',
      hash: '#/governance/sla-configuration-requests/SCR-0001',
      readPath: '/api/sla-configuration-requests/SCR-0001',
    },
    {
      spec: 'NOTIF-LINK-006',
      authMe: AUTH_ME_QA_LEAD,
      extra: {
        type: 'breach_category_change_set_pending_approval',
        category: 'governance',
        params: { status: 'pending_approval' },
        link: { entityType: 'breach_category_change_set', entityId: 'BCS-0001', focus: null },
      },
      chip: 'BCS-0001',
      hash: '#/governance/breach-category-change-sets/BCS-0001',
      readPath: '/api/breach-category-change-sets/BCS-0001',
    },
  ];

  // @spec NOTIF-LINK-004
  it('NOTIF-LINK-004: opens #/recurrence/RC-0001, which renders the recurrence case page from slice 5 and reads the case', async () => {
    const user = userEvent.setup();
    const casePath = '/api/recurrence-cases/RC-0001';
    const item = notification(1, AUTH_ME_QA_LEAD.data.user.id, {
      type: 'recurrence_case_opened',
      category: 'recurrence',
      params: { careNavigatorId: 'CN-0001', careNavigatorNameSnapshot: 'Test Navigator', flagCode: 'HIPAA', requiredActionKey: 'targeted_coaching' },
      link: { entityType: 'recurrence_case', entityId: 'RC-0001', focus: null },
    });
    const { fake } = await openWorkspace({ authMe: AUTH_ME_QA_LEAD, items: [item] });
    fake.on('POST', markReadPath(item), markReadOk(item));
    // The case is not in this fake store: the case page answers with its record guard.
    fake.on('GET', casePath, reply(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }));

    const popover = await openPopover(user);
    // A case notice has no entity chip (UI-NAV-BELL-016): its row is found by the case its title names.
    const anchor = rowFor(popover, 'Test Navigator · HIPAA').querySelector('a[href]');
    expect(anchor.getAttribute('href')).toBe('#/recurrence/RC-0001');
    await user.click(anchor);

    await waitFor(() => expect(window.location.hash).toBe('#/recurrence/RC-0001'));
    await waitFor(() => expect(fake.requestsTo('GET', casePath).length).toBeGreaterThanOrEqual(1), FIND);
    expect(await screen.findByText('This record is not available to you', {}, FIND)).toBeInTheDocument();
    expect(screen.queryByText(/Arrives in slice \d+/)).toBeNull();
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
  });

  // @spec NOTIF-LINK-005, NOTIF-LINK-006, SLA-SCREEN-028
  it.each(cases.filter((c) => c.readPath))('$spec: opens $hash, which renders the governance page from slice 9 and reads the record', async ({ authMe, extra, chip, hash, readPath }) => {
    const user = userEvent.setup();
    const item = notification(1, authMe.data.user.id, extra);
    const { fake } = await openWorkspace({ authMe, items: [item] });
    fake.on('POST', markReadPath(item), markReadOk(item));
    // The record is not in this fake store: the governance page answers with the record guard's message.
    fake.on('GET', readPath, reply(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }));

    const popover = await openPopover(user);
    const anchor = rowFor(popover, chip).querySelector('a[href]');
    expect(anchor.getAttribute('href')).toBe(hash);
    await user.click(anchor);

    await waitFor(() => expect(window.location.hash).toBe(hash));
    await waitFor(() => expect(fake.requestsTo('GET', readPath).length).toBeGreaterThanOrEqual(1), FIND);
    expect(await screen.findByText('This record is not available to you', {}, FIND)).toBeInTheDocument();
    expect(screen.queryByText(/Arrives in slice \d+/)).toBeNull();
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1));
  });
});
