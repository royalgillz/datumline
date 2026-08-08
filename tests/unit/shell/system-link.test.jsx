// App-level tests for opening a `system` notification (build slice 10,
// sub-slice 10b, area B12; decision G240 in
// docs/research/slice10/decisions-10.md): an Administrator's
// `system_job_failing` notice, whose link is `{ entityType: 'system',
// entityId: <job>, focus: <job> }`, opens #/admin/health?job=<job> from the
// bell and from the notification center, and lands on the System health page
// (src/admin/SystemHealthPage.jsx, no longer the route placeholder) with that
// job's row highlighted and scrolled to (NOTIF-LINK-007). The server half
// (the notice and its link) stays on
// tests/api/notifications/system-job-failing.test.js; the browser step of
// the seeded server is in the area B14 Playwright flow.
//
// Staged under tests/_pending/slice10/unit/shell/; the 10b pre-flight moves it
// to tests/unit/shell/, so the relative imports below are relative to that
// final place. The same pre-flight removes the NOTIF-LINK-007 row of the
// "deep-link targets of later slices" placeholder test in
// tests/unit/shell/notification-open.test.jsx, which expects the placeholder.
//
// Expected behavior comes from the notifications design (Deep Links: a
// `system` link opens the system health panel focused on the job named by
// `focus`), the shell-and-navigation design (route table: `#/admin/health`
// with the `job` parameter from a `system` entity reference; routeFor;
// Notification Bell and Center: opening a notification marks it read and
// performs no other action) and decision G240 (job focus).
//
// DOM contract: shared with tests/unit/shell/notification-open.test.jsx for
// the bell and center (rows are `li`, an available link is an `a` with the
// routeFor href, the entity chip's text is the entity ID, the popover is role
// "dialog"); shared with tests/unit/admin/SystemHealthPage.test.jsx for the
// page (each job is a table row naming the job; the focused row carries
// `data-highlighted` and receives `scrollIntoView`, on itself or an element
// inside it).
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { routeFor } from '../../../src/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const SUMMARY_PATH = '/api/notifications/queries/summary';
const LIST_PATH = '/api/notifications';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const HEALTH_PATH = '/api/admin/health';
const JOB = 'sla.scan';
const JOBS = Object.freeze(['store.backup', JOB, 'notifications.reconcile-work', 'iam.prune']);

const AUTH_ME_ADMIN = {
  data: {
    user: {
      id: userId(6),
      name: 'Test Administrator',
      email: 'administrator@test.local',
      role: 'administrator',
      programCodes: [],
      capabilities: [...capabilitiesFor('administrator')],
    },
    session: { ...SESSION_INFO },
  },
};

const NOTICE = Object.freeze({
  id: 'NOTIF-01JA9G0V8K0000000000000071',
  version: 1,
  createdAtIso: '2026-10-08T15:40:00.000Z',
  updatedAtIso: '2026-10-08T15:40:00.000Z',
  recipientUserId: AUTH_ME_ADMIN.data.user.id,
  type: 'system_job_failing',
  category: 'system',
  priority: 'action',
  params: { jobName: JOB },
  link: { entityType: 'system', entityId: JOB, focus: JOB },
  programCode: null,
  groupKey: `system:${JOB}`,
  workKey: `system:${JOB}:failing`,
  workClosedAtIso: null,
  workClosedReason: null,
  readAtIso: null,
  linkAvailable: true,
});
const MARK_READ_PATH = `${LIST_PATH}/${NOTICE.id}/actions/markRead`;

/** A GET /api/admin/health body in the data-platform design's shape, sla.scan failing. */
const PANEL = Object.freeze({
  server: { appVersion: '0.0.0-server-fixture', nodeVersion: 'v24.16.0', startedAtIso: '2026-10-08T03:15:00.000Z', uptimeSec: 45900, pid: 4242, host: '127.0.0.1' },
  store: {
    kind: 'json',
    schemaVersion: 1,
    storeEpoch: STORE_EPOCH,
    storeRev: 42,
    sizeBytes: 182044,
    origin: {},
    lastCommitAtIso: '2026-10-08T15:55:00.000Z',
    lastWriteDurationMs: 12,
    lastWriteError: null,
    lastBackupAtIso: '2026-10-08T15:00:00.000Z',
    backupCount: 4,
    validation: { status: 'ok', warnings: [] },
    integrityViolations: [],
    migrations: [],
  },
  jobs: JOBS.map((name) => ({
    name,
    lastOutcome: name === JOB ? 'failed' : 'ok',
    lastFinishedAtIso: '2026-10-08T15:40:00.000Z',
    failures: name === JOB ? 3 : 0,
    ranSinceStartup: true,
  })),
  jobWarnings: [],
  live: { sseConnections: 1, changeLogSize: 40, oldestBufferedRev: 3 },
  requests: { last5xxAtIso: null, count5xxLastHour: 0, conflictsLastHour: 0, storeBusyLastHour: 0, idempotentReplaysLastHour: 0 },
  conditions: [],
  notifications: { noRecipientLast24h: { count: 0, reasons: [] }, staleEventsLast24h: 0, workClosedByReconcileLast24h: 0 },
});

let live;
let scrolled;
let originalScrollIntoView;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  scrolled = [];
  originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolled.push(this);
  };
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

/**
 * Sign in as the Administrator with the unread system notice, render the App
 * at `hash`, confirm the live stream, and wait for the ready bell.
 */
async function openWorkspace(hash) {
  const fake = scriptSignedInFlow(createFakeApi(), { authMe: AUTH_ME_ADMIN, bootstrap: reply(200, bootstrapFor(AUTH_ME_ADMIN)) });
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { ...meta, nextChangeAtIso: null } }));
  fake.on('POST', SUMMARY_PATH, reply(200, { data: { recipientUserId: AUTH_ME_ADMIN.data.user.id, unreadCount: 1, unreadActionCount: 1, latest: [NOTICE] }, meta }));
  fake.on('GET', LIST_PATH, reply(200, { data: [NOTICE], meta: { ...meta, nextCursor: null } }));
  fake.on(
    'POST',
    MARK_READ_PATH,
    reply(200, {
      data: { ...NOTICE, version: 2, readAtIso: '2026-10-08T16:00:00.000Z' },
      effects: { created: [], changed: [{ collection: 'notifications', id: NOTICE.id, version: 2 }] },
      meta: { ...meta, storeRev: 43, auditEventIds: [], idempotentReplay: false },
    }),
  );
  fake.on('GET', HEALTH_PATH, reply(200, structuredClone(PANEL)));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1 }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const source = live.sources.live()[0];
  await act(async () => {
    source.open();
    source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  await screen.findByRole('button', { name: 'Notifications, 1 unread' }, FIND);
  return { fake };
}

function main() {
  return document.getElementById('main-content');
}

/** The innermost `li` row of `container` whose text names `text`. */
function rowFor(container, text) {
  const rows = [...container.querySelectorAll('li')].filter((li) => (li.textContent ?? '').includes(text));
  const row = rows.find((li) => !rows.some((other) => other !== li && li.contains(other)));
  if (!row) throw new Error(`No notification row names ${text}`);
  return row;
}

/** The System health page's table row naming the job `name`, or null. */
function jobRow(name) {
  const rows = [...(main()?.querySelectorAll('tbody tr, [role="row"]') ?? [])].filter((row) => (row.textContent ?? '').includes(name));
  return rows.find((row) => !rows.some((other) => other !== row && row.contains(other))) ?? null;
}

const HREF = routeFor({ type: NOTICE.link.entityType, id: NOTICE.link.entityId, focus: NOTICE.link.focus });

/** Click the notice's link in `container`, then check the landing on the focused System health page. */
async function openAndExpectFocusedJob(user, fake, container) {
  const anchor = rowFor(container, JOB).querySelector('a[href]');
  expect(anchor, 'the system notice renders as a link').not.toBeNull();
  expect(anchor.getAttribute('href')).toBe('#/admin/health?job=sla.scan');
  expect(anchor.getAttribute('href')).toBe(HREF);
  const before = fake.requests.length;

  await user.click(anchor);

  await waitFor(() => expect(window.location.hash).toBe('#/admin/health?job=sla.scan'), FIND);
  await waitFor(() => expect(fake.requestsTo('GET', HEALTH_PATH).length).toBeGreaterThan(0), FIND);
  await waitFor(() => expect(jobRow(JOB)).not.toBeNull(), FIND);
  expect(screen.queryByText(/Arrives in slice \d+/)).toBeNull();
  expect(document.querySelectorAll('h1')).toHaveLength(1);

  const row = jobRow(JOB);
  await waitFor(() => expect(row.hasAttribute('data-highlighted')).toBe(true), FIND);
  await waitFor(() => expect(scrolled.some((el) => el === row || row.contains(el))).toBe(true), FIND);
  for (const other of JOBS.filter((name) => name !== JOB)) {
    expect(jobRow(other)?.hasAttribute('data-highlighted'), `${other} is not highlighted`).toBe(false);
  }

  await waitFor(() => expect(fake.requestsTo('POST', MARK_READ_PATH)).toHaveLength(1), FIND);
  const actions = fake.requests.slice(before).filter((r) => r.method === 'POST' && r.path.includes('/actions/'));
  expect(actions.map((r) => r.path), 'no workflow action besides markRead').toEqual([MARK_READ_PATH]);
}

describe('NOTIF-LINK-007: a system notice opens System health focused on its job', () => {
  // @spec NOTIF-LINK-007, NOTIF-LINK-002, NOTIF-LINK-008, NOTIF-LINK-009
  it('from the bell', async () => {
    const user = userEvent.setup();
    const { fake } = await openWorkspace('#/work');

    await user.click(screen.getByRole('button', { name: /^Notifications/ }));
    const popover = await screen.findByRole('dialog', {}, FIND);

    await openAndExpectFocusedJob(user, fake, popover);
  });

  // @spec NOTIF-LINK-007, NOTIF-LINK-002, NOTIF-LINK-008, NOTIF-LINK-009
  it('from the notification center', async () => {
    const user = userEvent.setup();
    const { fake } = await openWorkspace('#/notifications');
    await waitFor(() => expect(() => rowFor(main(), JOB)).not.toThrow(), FIND);

    await openAndExpectFocusedJob(user, fake, main());
  });
});
