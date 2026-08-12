// App-level tests for the notification bell and its popover,
// src/shell/NotificationBell.jsx mounted in src/shell/TopBar.jsx (sub-slice
// 3b, area B7): the bell states, the popover rows, closed-work labels, Escape,
// Mark all read, View all, the polite announcement, and titles rendered only
// through renderNotification.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Notification
// Bell and Center; Navigation per Role: "Notifications are reached from the
// bell, not the sidebar"), the notifications design (bell and center states,
// Read API, Deep Links), the design-system label rules (UI-DS-LABEL-019 and
// 020) and decisions G34 (renderNotification returns { title }) and G55 (Mark
// all read shows a success toast) in docs/research/slice3/decisions-3.md.
//
// The App is the black box (signin-app-harness.js): the global fetch is the
// scripted double of boot-fake-api.js and the global EventSource the double of
// fake-event-source.js (no Web Locks, so the tab opens its own stream). The
// summary route answers from `server`, which a test edits before it emits a
// `notifications` change ref.
//
// DOM contract the tests rely on:
//   - the bell is the button whose accessible name starts "Notifications";
//     its visible count badge is an element inside it;
//   - the popover is the Radix popover content (role "dialog");
//   - each notification row is an `li`; an available link is an `a` whose
//     href is the routeFor URL; the entity chip shows the entity ID as its
//     whole text; the relative time is the UI-DS DateTime (`<time dateTime>`);
//     the unread dot carries the accessible text "Unread" (visually hidden
//     text or aria-label).
//
// Vitest project 'ui' (jsdom); real timers except the paused-state tests,
// which run on fake timers at START_ISO. Test data only: every name and ID is
// fictional.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor, ROLE_KEYS } from '../../../src/domain/capabilities.js';
import { navForCapabilities } from '../../../src/shell/nav.js';
import { routeFor } from '../../../src/shell/routes.js';
import { formatDateTime } from '../../../src/ui/format.js';
import * as labelModule from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  advance,
  AUTH_ME_QA_LEAD,
  createFakeApi,
  deferred,
  hang,
  QA_LEAD_ID,
  reply,
  replyError,
  STORE_EPOCH,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, resyncEvent, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

// Every title the App renders goes through this spy, which calls the real
// renderNotification, so a test can compare what was shown with what it returned.
const rendered = vi.hoisted(() => ({ spy: null }));
vi.mock('../../../src/domain/notificationText.js', async (importOriginal) => {
  const actual = await importOriginal();
  const spy = vi.fn((...args) => actual.renderNotification(...args));
  rendered.spy = spy;
  return { ...actual, renderNotification: spy };
});

const FIND = { timeout: 15000 };
const SUMMARY_PATH = '/api/notifications/queries/summary';
const LIST_PATH = '/api/notifications';
const MARK_ALL_READ_PATH = '/api/notifications/actions/markAllRead';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A notification for the QA Lead; `n` orders IDs (higher is newer) and names EV-(1040 + n). */
function notification(n, extra = {}) {
  const evaluationId = `EV-${1040 + n}`;
  const createdAtIso = new Date(Date.parse('2026-10-08T15:00:00.000Z') + n * 60_000).toISOString();
  return {
    id: `NOTIF-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    version: 1,
    createdAtIso,
    updatedAtIso: createdAtIso,
    recipientUserId: QA_LEAD_ID,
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

/** The newest-first `latest` of `count` notifications. */
function latestOf(count) {
  return Array.from({ length: count }, (_, i) => notification(count - i));
}

let server;
let live;

function summaryBody() {
  const { unreadCount, unreadActionCount, latest, storeRev } = server.summary;
  return { data: { recipientUserId: QA_LEAD_ID, unreadCount, unreadActionCount, latest }, meta: { storeEpoch: STORE_EPOCH, storeRev } };
}

/**
 * Script a signed-in QA Lead whose summary route answers from `server` (or
 * with `summary`, a responder, when given), render the App at `hash`, and,
 * unless `stream` is false, open and confirm the live stream.
 */
async function openWorkspace({ summary, hash = '#/work', stream = true, fakeClock = false } = {}) {
  const fake = scriptSignedInFlow(createFakeApi(), { authMe: AUTH_ME_QA_LEAD, bootstrap: reply(200, bootstrapFor(AUTH_ME_QA_LEAD)) });
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  fake.on('POST', SUMMARY_PATH, ...(summary ?? [() => reply(200, summaryBody())]));
  fake.on('GET', LIST_PATH, reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  if (fakeClock) await settle(40);
  else await screen.findByRole('heading', { level: 1 }, FIND);
  let source = null;
  if (stream) {
    if (!fakeClock) await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
    source = live.sources.live()[0];
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    if (fakeClock) await settle(40);
  }
  return { fake, stream: source };
}

function bell() {
  return screen.getByRole('button', { name: /^Notifications/ });
}

async function findBell(name) {
  return screen.findByRole('button', { name }, FIND);
}

async function openPopover(user) {
  await user.click(bell());
  return screen.findByRole('dialog', {}, FIND);
}

/** The innermost `li` row whose text names `entityId` (its entity chip or title). */
function rowFor(container, entityId) {
  const rows = [...container.querySelectorAll('li')].filter((li) => (li.textContent ?? '').includes(entityId));
  const row = rows.find((li) => !rows.some((other) => other !== li && li.contains(other)));
  if (!row) throw new Error(`No notification row names ${entityId}`);
  return row;
}

function rowsIn(container) {
  return [...container.querySelectorAll('li')].filter((li) => !li.parentElement.closest('li'));
}

function hasUnreadDot(row) {
  return within(row).queryAllByText('Unread').length > 0 || within(row).queryAllByLabelText('Unread').length > 0;
}

function successToasts() {
  return [...document.querySelectorAll('[role="status"] .text-status-success-fg')];
}

/** The live region's "New notification" text node holder, or null. */
function announcementNode() {
  return [...document.querySelectorAll('[aria-live="polite"] span')].find((el) => el.textContent === 'New notification') ?? null;
}

function politeText() {
  return [...document.querySelectorAll('[aria-live="polite"]')].map((el) => el.textContent ?? '').join(' ');
}

async function emitNotificationRef(stream) {
  server.summary.storeRev += 1;
  const { payload, id } = changeEvent(server.summary.storeRev, [{ collection: 'notifications', id: notification(99).id, version: 1, op: 'created' }]);
  await act(async () => {
    stream.emit('change', payload, { id });
  });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  server = { summary: { unreadCount: 3, unreadActionCount: 1, latest: latestOf(3), storeRev: 42 } };
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
  vi.useRealTimers();
});

describe('bell states', () => {
  // @spec UI-NAV-BELL-001, UI-NAV-BELL-004, NOTIF-BELL-002
  it('is ready with the unread count once the summary is loaded and live updates are confirmed', async () => {
    await openWorkspace();
    const button = await findBell('Notifications, 3 unread');
    expect(within(button).getByText('3')).toBeInTheDocument();
  });

  // @spec UI-NAV-BELL-004
  it('caps the visible count at "9+" above 9 while the label keeps the full count', async () => {
    server.summary.unreadCount = 12;
    await openWorkspace();
    const button = await findBell('Notifications, 12 unread');
    expect(within(button).getByText('9+')).toBeInTheDocument();
    expect(within(button).queryByText('12')).toBeNull();
  });

  // @spec UI-NAV-BELL-005, NOTIF-BELL-003
  it('uses the danger token on the count while unreadActionCount is above zero, and not otherwise', async () => {
    await openWorkspace();
    const badge = within(await findBell('Notifications, 3 unread')).getByText('3');
    expect(badge.className).toMatch(/danger/);
  });

  // @spec UI-NAV-BELL-005, NOTIF-BELL-003
  it('keeps the count out of the danger token when no unread item needs action', async () => {
    server.summary.unreadActionCount = 0;
    await openWorkspace();
    const badge = within(await findBell('Notifications, 3 unread')).getByText('3');
    expect(badge.className).not.toMatch(/danger/);
  });

  // @spec UI-NAV-BELL-001, UI-NAV-BELL-003, NOTIF-BELL-001
  it('is labelled "Notifications" with no count and shows a loading row while the first summary has not arrived', async () => {
    const user = userEvent.setup();
    await openWorkspace({ summary: [hang()] });
    const button = await findBell('Notifications');
    expect(button.textContent ?? '').not.toMatch(/\d/);

    const popover = await openPopover(user);
    const loadingRow =
      within(popover).queryAllByText(/loading/i).length > 0 ||
      popover.querySelector('[data-slot="skeleton"], [role="progressbar"], [aria-busy="true"]') !== null;
    expect(loadingRow).toBe(true);
    expect(rowsIn(popover).filter((li) => li.querySelector('a[href]'))).toHaveLength(0);
  });

  // @spec UI-NAV-BELL-001, UI-NAV-BELL-006, UI-NAV-BELL-007, NOTIF-BELL-004, NOTIF-BELL-005
  it('shows a warning badge and never a zero count on error, with the request ID and a Retry that loads the summary', async () => {
    const user = userEvent.setup();
    const { fake } = await openWorkspace({
      summary: [replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-notif-0007' })],
    });
    const button = await findBell('Notifications');
    expect(button.textContent ?? '').not.toMatch(/\d/);
    expect(button.querySelector('[class*="warning"]')).not.toBeNull();

    const popover = await openPopover(user);
    expect(within(popover).getByText('Notifications could not be loaded')).toBeInTheDocument();
    expect(within(popover).getByText(/req-notif-0007/)).toBeInTheDocument();

    fake.on('POST', SUMMARY_PATH, () => reply(200, summaryBody()));
    const before = fake.requestsTo('POST', SUMMARY_PATH).length;
    await user.click(within(popover).getByRole('button', { name: 'Retry' }));
    await findBell('Notifications, 3 unread');
    expect(fake.requestsTo('POST', SUMMARY_PATH).length).toBeGreaterThan(before);
  });

  // @spec NOTIF-BELL-007
  it('keeps the rest of the workspace, including My Work, usable when the summary fails', async () => {
    const user = userEvent.setup();
    const { fake } = await openWorkspace({ summary: [replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.')] });
    await findBell('Notifications');

    expect(screen.getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
    expect(fake.requestsTo('POST', MY_WORK_PATH).length).toBeGreaterThan(0);
    expect(screen.queryByText('Groundline could not load your workspace')).toBeNull();

    const primary = screen.getByRole('navigation', { name: 'Primary' });
    await user.click(within(primary).getByRole('link', { name: /Pipeline/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/pipeline'));
  });
});

describe('the paused state', () => {
  // @spec UI-NAV-BELL-008, NOTIF-BELL-006, UI-NAV-BELL-001
  it('keeps the last count and says live updates are paused while the client is polling', async () => {
    useBootClock();
    const { stream } = await openWorkspace({ fakeClock: true });
    expect(bell()).toHaveAccessibleName('Notifications, 3 unread');

    await act(async () => {
      stream.drop();
      await advance(61_000);
    });
    await settle();

    expect(bell()).toHaveAccessibleName('Notifications, 3 unread');
    await act(async () => {
      fireEvent.click(bell());
    });
    await settle();
    const popover = screen.getByRole('dialog');
    expect(within(popover).getByText(/Live updates paused\. Showing notifications as of .+\./)).toBeInTheDocument();
  });

  // @spec UI-NAV-BELL-008, NOTIF-BELL-006, UI-NAV-BELL-001
  it('keeps the last count and says live updates are paused once liveStatus is stale', async () => {
    useBootClock();
    await openWorkspace({ fakeClock: true });
    expect(bell()).toHaveAccessibleName('Notifications, 3 unread');

    await act(async () => {
      await advance(121_000);
    });
    await settle();

    expect(bell()).toHaveAccessibleName('Notifications, 3 unread');
    await act(async () => {
      fireEvent.click(bell());
    });
    await settle();
    expect(within(screen.getByRole('dialog')).getByText(/Live updates paused\. Showing notifications as of .+\./)).toBeInTheDocument();
  });
});

describe('popover rows', () => {
  // @spec UI-NAV-BELL-009
  it('shows the items of the summary latest, up to 8', async () => {
    const user = userEvent.setup();
    server.summary = { unreadCount: 8, unreadActionCount: 8, latest: latestOf(8), storeRev: 42 };
    await openWorkspace();
    await findBell('Notifications, 8 unread');

    const popover = await openPopover(user);
    expect(rowsIn(popover)).toHaveLength(8);
    for (const item of server.summary.latest) expect(rowFor(popover, item.link.entityId)).not.toBeNull();
  });

  // @spec UI-NAV-BELL-009
  it('caps the popover at the first 8 items of a longer latest', async () => {
    const user = userEvent.setup();
    server.summary = { unreadCount: 10, unreadActionCount: 10, latest: latestOf(10), storeRev: 42 };
    await openWorkspace();
    await findBell('Notifications, 10 unread');

    const popover = await openPopover(user);
    expect(rowsIn(popover)).toHaveLength(8);
    for (const item of server.summary.latest.slice(0, 8)) expect(rowFor(popover, item.link.entityId)).not.toBeNull();
    for (const item of server.summary.latest.slice(8)) expect(popover.textContent).not.toContain(item.link.entityId);
  });

  // @spec DATA-STATUS-021
  it('measures relative times from browser time plus the server offset', async () => {
    const user = userEvent.setup();
    const createdAtIso = new Date().toISOString();
    server.summary = { unreadCount: 1, unreadActionCount: 1, latest: [notification(1, { createdAtIso, updatedAtIso: createdAtIso })], storeRev: 42 };
    const { stream } = await openWorkspace();
    await findBell('Notifications, 1 unread');
    // The server clock runs one hour ahead of the browser.
    await act(async () => {
      stream.emit('heartbeat', heartbeatEvent(new Date(Date.now() + 3_600_000).toISOString()));
    });

    const popover = await openPopover(user);
    const time = rowFor(popover, 'EV-1041').querySelector('time');
    expect(time.textContent).toBe('1 hr ago');
  });

  // @spec UI-NAV-BELL-010
  it('shows a category icon, a two-line title, an entity chip, a relative time and an unread dot only on unread items', async () => {
    const user = userEvent.setup();
    const unread = notification(2);
    const read = notification(1, { readAtIso: '2026-10-08T15:30:00.000Z' });
    server.summary = { unreadCount: 1, unreadActionCount: 1, latest: [unread, read], storeRev: 42 };
    await openWorkspace();
    await findBell('Notifications, 1 unread');

    const popover = await openPopover(user);
    const unreadRow = rowFor(popover, unread.link.entityId);
    expect(unreadRow.querySelector('svg')).not.toBeNull();
    expect(within(unreadRow).getAllByText(unread.link.entityId, { exact: true }).length).toBeGreaterThan(0);
    expect(unreadRow.querySelector('.line-clamp-2')).not.toBeNull();
    expect(unreadRow.querySelector(`time[datetime="${unread.createdAtIso}"]`)).not.toBeNull();
    expect(hasUnreadDot(unreadRow)).toBe(true);
    expect(hasUnreadDot(rowFor(popover, read.link.entityId))).toBe(false);
  });

  // A case notice's title names the case; the stored RC- ID shows only on the case page's metadata line
  // (shell-and-navigation Notification Bell and Center; Decisions row "Case IDs in the bell and the palette").
  // @spec UI-NAV-BELL-016
  it('shows no entity chip on a recurrence case notice, and keeps it on an evaluation notice', async () => {
    const user = userEvent.setup();
    const caseId = 'RC-01JA4M3Z8K000000000000000C';
    const caseNotice = notification(2, {
      type: 'recurrence_case_routed',
      category: 'recurrence',
      params: { recurrenceCaseId: caseId, careNavigatorNameSnapshot: 'Test Navigator Nine', flagCode: 'RF-04', requiredActionKey: 'escalation_corrective' },
      link: { entityType: 'recurrence_case', entityId: caseId, focus: null },
      groupKey: `recurrence_case:${caseId}`,
    });
    const evaluationNotice = notification(1);
    server.summary = { unreadCount: 2, unreadActionCount: 2, latest: [caseNotice, evaluationNotice], storeRev: 42 };
    await openWorkspace();
    await findBell('Notifications, 2 unread');

    const popover = await openPopover(user);
    const caseRow = rowFor(popover, 'Test Navigator Nine');
    expect(caseRow.textContent).not.toContain(caseId);
    expect(within(rowFor(popover, evaluationNotice.link.entityId)).getAllByText(evaluationNotice.link.entityId, { exact: true }).length).toBeGreaterThan(0);
  });

  // Closed work carries no unread dot, read or not (UI-NAV-BELL-017, tests/unit/shell/notification-closed-work.test.jsx).
  // @spec UI-NAV-BELL-011
  it('labels closed work muted "Done", "No longer assigned to you" and "No longer needed", with no unread dot', async () => {
    const user = userEvent.setup();
    const done = notification(3, { workClosedReason: 'completed', workClosedAtIso: '2026-10-08T15:40:00.000Z' });
    const moved = notification(2, { workClosedReason: 'no_longer_assigned', workClosedAtIso: '2026-10-08T15:40:00.000Z' });
    const withdrawn = notification(1, { workClosedReason: 'withdrawn', workClosedAtIso: '2026-10-08T15:40:00.000Z', readAtIso: '2026-10-08T15:30:00.000Z' });
    server.summary = { unreadCount: 2, unreadActionCount: 0, latest: [done, moved, withdrawn], storeRev: 42 };
    await openWorkspace();
    await findBell('Notifications, 2 unread');

    const popover = await openPopover(user);
    const cases = [
      [done, 'Done', false],
      [moved, 'No longer assigned to you', false],
      [withdrawn, 'No longer needed', false],
    ];
    for (const [item, text, unread] of cases) {
      const row = rowFor(popover, item.link.entityId);
      const label = within(row).getByText(text, { exact: true });
      expect(label.className).toMatch(/muted/);
      expect(hasUnreadDot(row)).toBe(unread);
    }
  });

  // @spec UI-NAV-BELL-002, NOTIF-LINK-002
  it('renders every title through renderNotification and links each row to its routeFor URL at render time', async () => {
    const user = userEvent.setup();
    const items = [
      notification(3),
      notification(2, { type: 'evaluation_returned_for_rework', params: { evaluationId: 'EV-1042' }, link: { entityType: 'evaluation', entityId: 'EV-1042', focus: 'rework_reason' } }),
      notification(1, {
        type: 'recurrence_case_opened',
        category: 'recurrence',
        params: { careNavigatorId: 'CN-0001', careNavigatorNameSnapshot: 'Test Navigator', flagCode: 'HIPAA', requiredActionKey: 'targeted_coaching' },
        link: { entityType: 'recurrence_case', entityId: 'RC-0001', focus: null } }),
    ];
    server.summary = { unreadCount: 3, unreadActionCount: 3, latest: items, storeRev: 42 };
    await openWorkspace();
    await findBell('Notifications, 3 unread');
    const popover = await openPopover(user);

    const spy = rendered.spy;
    expect(spy).toBeTypeOf('function');
    for (const item of items) {
      const index = spy.mock.calls.findLastIndex(([arg]) => arg?.id === item.id);
      expect(index, `renderNotification was called for ${item.id}`).toBeGreaterThanOrEqual(0);
      const [, options] = spy.mock.calls[index];
      expect(options).toBeTypeOf('object');
      // The UI-DS label module and formatter (the App is loaded on a fresh module graph, so compared by content).
      expect(Object.keys(options.labels).sort()).toEqual(Object.keys(labelModule).sort());
      expect(options.labels.STATUS_LABELS).toEqual(labelModule.STATUS_LABELS);
      expect(options.labels.ENTITY_TYPE_LABELS).toEqual(labelModule.ENTITY_TYPE_LABELS);
      expect(options.labels.label).toBeTypeOf('function');
      expect(options.formatDateTime).toBeTypeOf('function');
      expect(options.formatDateTime.name).toBe('formatDateTime');
      expect(options.formatDateTime(item.createdAtIso, { timeZone: 'America/New_York' })).toBe(formatDateTime(item.createdAtIso, { timeZone: 'America/New_York' }));
      const { title } = spy.mock.results[index].value;
      // A case notice has no entity chip (UI-NAV-BELL-016), so its row is found by its title.
      const row = rowFor(popover, item.link.entityType === 'recurrence_case' ? title : item.link.entityId);
      expect(row.textContent).toContain(title);

      const expected = routeFor({ type: item.link.entityType, id: item.link.entityId, focus: item.link.focus ?? undefined });
      const anchor = row.querySelector('a[href]');
      expect(anchor).not.toBeNull();
      expect(anchor.getAttribute('href')).toBe(expected);
    }
  });

  // @spec UI-DS-LABEL-019
  it('renders "Notification on {entityId}" for a notification type without a label', async () => {
    const user = userEvent.setup();
    server.summary = {
      unreadCount: 1,
      unreadActionCount: 0,
      latest: [notification(1, { type: 'calibration_assigned', category: 'workflow', priority: 'info', params: { evaluationId: 'EV-1099' }, link: { entityType: 'evaluation', entityId: 'EV-1099', focus: 'summary' } })],
      storeRev: 42,
    };
    await openWorkspace();
    await findBell('Notifications, 1 unread');
    const popover = await openPopover(user);
    expect(within(popover).getByText('Notification on EV-1099')).toBeInTheDocument();
  });

  // @spec UI-DS-LABEL-020
  it('renders a notification whose link entity type is unknown as a plain row that navigates nowhere', async () => {
    const user = userEvent.setup();
    const item = notification(1, { link: { entityType: 'calibration_session', entityId: 'CAL-0001', focus: null } });
    server.summary = { unreadCount: 1, unreadActionCount: 1, latest: [item], storeRev: 42 };
    await openWorkspace();
    await findBell('Notifications, 1 unread');
    const popover = await openPopover(user);

    const row = rowFor(popover, 'CAL-0001');
    expect(row.querySelector('a[href]')).toBeNull();
    await user.click(within(row).getByText('CAL-0001', { exact: true }));
    expect(window.location.hash).toBe('#/work');
  });
});

describe('popover actions', () => {
  // @spec UI-NAV-BELL-012
  it('closes on Escape and returns focus to the bell', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await findBell('Notifications, 3 unread');
    await openPopover(user);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bell()).toHaveFocus();
  });

  // @spec UI-NAV-BELL-013, UI-DS-FEED-003
  it('sends markAllRead with upToNotificationId set to the newest item shown and confirms it with a success toast', async () => {
    const user = userEvent.setup();
    const { fake } = await openWorkspace();
    fake.on(
      'POST',
      MARK_ALL_READ_PATH,
      reply(200, {
        data: { markedCount: 3 },
        effects: { created: [], changed: server.summary.latest.map((n) => ({ collection: 'notifications', id: n.id, version: 2 })) },
        meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false },
      }),
    );
    await findBell('Notifications, 3 unread');
    const popover = await openPopover(user);
    expect(successToasts()).toHaveLength(0);

    await user.click(within(popover).getByRole('button', { name: 'Mark all read' }));

    await waitFor(() => expect(fake.requestsTo('POST', MARK_ALL_READ_PATH)).toHaveLength(1));
    const [request] = fake.requestsTo('POST', MARK_ALL_READ_PATH);
    expect(request.body).toEqual({ upToNotificationId: server.summary.latest[0].id });
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
    await waitFor(() => expect(successToasts().length).toBeGreaterThan(0));
    // The success ink marks the toast's icon; the toast's text is in the item that holds it.
    expect(successToasts().map((el) => el.closest('[role="status"] > *')?.textContent ?? '').join(' ')).toContain('All notifications marked as read');
  });

  // @spec UI-NAV-BOOT-032
  it('disables Mark all read and the item open actions while refreshing, and enables them again once ready', async () => {
    const user = userEvent.setup();
    const { fake, stream } = await openWorkspace();
    await findBell('Notifications, 3 unread');
    const gate = deferred();
    fake.on('GET', '/api/bootstrap', gate);

    await act(async () => {
      stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    });
    await screen.findByText('Updating your workspace', { exact: false }, FIND);

    let popover = await openPopover(user);
    expect(within(popover).getByRole('button', { name: 'Mark all read' })).toBeDisabled();
    const row = rowFor(popover, 'EV-1043');
    expect(row.querySelector('a[href]')).toBeNull();
    expect(within(row).getByRole('button')).toBeDisabled();
    await user.keyboard('{Escape}');

    await act(async () => {
      gate.release(reply(200, bootstrapFor(AUTH_ME_QA_LEAD)));
    });
    await waitFor(() => expect(screen.queryByText('Updating your workspace', { exact: false })).toBeNull(), FIND);
    popover = await openPopover(user);
    expect(within(popover).getByRole('button', { name: 'Mark all read' })).toBeEnabled();
    expect(rowFor(popover, 'EV-1043').querySelector('a[href]')).not.toBeNull();
    expect(fake.requestsTo('POST', MARK_ALL_READ_PATH)).toHaveLength(0);
  });

  // @spec UI-DS-TZ-001
  it('names the organization time zone in the bell rows while refreshing, with no display-timezone console error', async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, 'error');
    try {
      const { fake, stream } = await openWorkspace();
      await findBell('Notifications, 3 unread');
      const gate = deferred();
      fake.on('GET', '/api/bootstrap', gate);
      errors.mockClear();

      await act(async () => {
        stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
      });
      await screen.findByText('Updating your workspace', { exact: false }, FIND);
      const popover = await openPopover(user);
      const time = rowFor(popover, 'EV-1043').querySelector('time');
      const iso = time.getAttribute('datetime');
      expect(time.getAttribute('title')).toBe(formatDateTime(iso, { timeZone: 'America/New_York', variant: 'datetime' }));
      expect(time.getAttribute('title')).toMatch(/EDT$/);
      expect(errors.mock.calls.map((args) => String(args[0])).filter((text) => /display timezone/.test(text))).toEqual([]);
      await user.keyboard('{Escape}');

      await act(async () => {
        gate.release(reply(200, bootstrapFor(AUTH_ME_QA_LEAD)));
      });
      await waitFor(() => expect(screen.queryByText('Updating your workspace', { exact: false })).toBeNull(), FIND);
    } finally {
      errors.mockRestore();
    }
  });

  // @spec UI-NAV-BELL-014
  it('opens #/notifications from "View all"', async () => {
    const user = userEvent.setup();
    await openWorkspace();
    await findBell('Notifications, 3 unread');
    const popover = await openPopover(user);

    const viewAll = within(popover).queryByRole('link', { name: 'View all' }) ?? within(popover).getByRole('button', { name: 'View all' });
    await user.click(viewAll);
    await waitFor(() => expect(window.location.hash).toBe('#/notifications'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND)).toBeInTheDocument();
  });
});

describe('live announcements', () => {
  // @spec UI-NAV-NLIVE-006
  it('announces "New notification" politely only when unreadActionCount rises', async () => {
    const { stream } = await openWorkspace();
    await findBell('Notifications, 3 unread');

    server.summary = { ...server.summary, unreadCount: 4, unreadActionCount: 1, latest: latestOf(4) };
    await emitNotificationRef(stream);
    await findBell('Notifications, 4 unread');
    expect(politeText()).not.toContain('New notification');

    server.summary = { ...server.summary, unreadCount: 5, unreadActionCount: 2, latest: latestOf(5) };
    await emitNotificationRef(stream);
    await findBell('Notifications, 5 unread');
    await waitFor(() => expect(politeText()).toContain('New notification'));
    const first = announcementNode();
    expect(first).not.toBeNull();

    // A second rise in a row is a new text node in the live region, so it is announced again.
    server.summary = { ...server.summary, unreadCount: 6, unreadActionCount: 3, latest: latestOf(6) };
    await emitNotificationRef(stream);
    await findBell('Notifications, 6 unread');
    await waitFor(() => {
      const node = announcementNode();
      expect(node).not.toBeNull();
      expect(node).not.toBe(first);
    });
    const second = announcementNode();

    // A change to unreadCount alone makes no new announcement.
    server.summary = { ...server.summary, unreadCount: 7, unreadActionCount: 3, latest: latestOf(7) };
    await emitNotificationRef(stream);
    await findBell('Notifications, 7 unread');
    expect(announcementNode()).toBe(second);
  });
});

describe('where notifications are reached', () => {
  // @spec UI-NAV-MENU-003
  it('has no Notifications item in the sidebar for any role', () => {
    for (const role of ROLE_KEYS) {
      const items = navForCapabilities(capabilitiesFor(role)).flatMap((group) => group.items);
      expect(items.map((item) => item.label), role).not.toContain('Notifications');
      expect(items.map((item) => item.route), role).not.toContain('#/notifications');
    }
  });

  // @spec UI-NAV-MENU-003
  it('reaches notifications from the bell in the top bar, never from the sidebar', async () => {
    await openWorkspace();
    const button = await findBell('Notifications, 3 unread');
    expect(button.closest('header')).not.toBeNull();
    const primary = screen.getByRole('navigation', { name: 'Primary' });
    expect(within(primary).queryByText('Notifications')).toBeNull();
    expect(primary.querySelector('a[href="#/notifications"]')).toBeNull();
  });
});
