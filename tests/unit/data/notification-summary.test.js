// Unit tests for the notification summary store, src/data/notifications.js
// (sub-slice 3b, area B7): when the client asks for the summary, which
// summaries it applies, and what a summary for another user does to the tab.
//
// Staged under tests/_pending/unit/data/; the 3b pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Read API: POST /api/notifications/queries/summary answers
// { data: { recipientUserId, unreadCount, unreadActionCount, latest },
// meta: { storeEpoch, storeRev } }; Live delivery: refetch on a
// `notifications` ref debounced by 250 ms, refetch on every connect,
// reconnect and resync, counts only from summaries, older storeRev ignored, a
// foreign recipient discarded followed by GET /api/auth/me and the
// browser-switched banner; bell states), the shell-and-navigation design
// (Notification Bell and Center, Live; Boot and Session States, User switched)
// and decision G35 in docs/research/slice3/decisions-3.md (notifications.js is
// the summary store of the client data layer).
//
// Module contract under test:
//   createBoot(liveBootOptions(...)) as in live-client.test.js. Once the
//   workspace is Ready, `boot.notifications` is the tab's summary store
//   (createNotificationStore of src/data/notifications.js) for the signed-in
//   user, fed by the tab's live client:
//     getSnapshot() -> { state: 'loading' | 'ready' | 'error', recipientUserId,
//                        unreadCount, unreadActionCount, latest, storeRev,
//                        failure }
//       `state` is the summary's own load state (the bell derives `paused`
//       from it and liveStatus); `failure` is the ApiError of the failed
//       summary request ({ code, status, message, requestId }) in `error`.
//     subscribe(listener) -> unsubscribe
//     retry()    sends the summary request again.
//   boot.intents as in intents.test.js.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO; the App scenario
// renders the real App through signin-app-harness.js on real timers. Test
// data only: every name and ID is fictional.

import { act, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import {
  advance,
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  createFakeApi,
  deferred,
  flush,
  QA_LEAD_ID,
  QAS_ID,
  reply,
  replyError,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import {
  changeEvent,
  createBroadcastHub,
  createFakeEventSources,
  heartbeatEvent,
  installLiveGlobals,
  liveBootOptions,
  resyncEvent,
  scriptLiveRoutes,
} from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const SUMMARY_PATH = '/api/notifications/queries/summary';
const LIST_PATH = '/api/notifications';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({
  data: { items: [] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
});
const NOTIF_ID = 'NOTIF-01JA4M3Z8K0000000000000001';
const MARK_READ_PATH = `/api/notifications/${NOTIF_ID}/actions/markRead`;

function notification(n, extra = {}) {
  const id = `NOTIF-01JA4M3Z8K${String(n).padStart(16, '0')}`;
  return {
    id,
    version: 1,
    createdAtIso: '2026-10-08T15:00:00.000Z',
    updatedAtIso: '2026-10-08T15:00:00.000Z',
    recipientUserId: QAS_ID,
    type: 'evaluation_returned_for_rework',
    category: 'workflow',
    priority: 'action',
    params: { evaluationId: `EV-${1040 + n}` },
    link: { entityType: 'evaluation', entityId: `EV-${1040 + n}`, focus: 'rework_reason' },
    programCode: 'HAVEN',
    groupKey: `evaluation:EV-${1040 + n}`,
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
    ...extra,
  };
}

function summaryBody({ recipientUserId = QAS_ID, unreadCount = 1, unreadActionCount = 1, latest = [notification(1)], storeRev = 42 } = {}) {
  return {
    data: { recipientUserId, unreadCount, unreadActionCount, latest },
    meta: { storeEpoch: STORE_EPOCH, storeRev },
  };
}

function summaryReply(options) {
  return reply(200, summaryBody(options));
}

let hub;
let tab;

/**
 * A QAS tab whose session, bootstrap and My Work succeed, started and Ready.
 * `summary` is the list of responders the summary route takes in order (the
 * last repeats). No Web Locks, so the tab opens its own stream.
 */
async function openTab({ summary = [summaryReply()] } = {}) {
  const fake = createFakeApi();
  scriptSignedInQas(fake);
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  fake.on('POST', SUMMARY_PATH, ...summary);
  fake.on('GET', LIST_PATH, reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }));
  scriptLiveRoutes(fake);
  const sources = createFakeEventSources();
  const boot = createBoot(liveBootOptions({ fake, hub, sources, locks: undefined }));
  tab = { fake, sources, boot };
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state, 'the tab reaches Ready').toBe('ready');
  return tab;
}

/** Open the tab's one EventSource and confirm it with a heartbeat. */
async function openStream() {
  const live = tab.sources.live();
  expect(live, 'the tab has one open EventSource').toHaveLength(1);
  live[0].open();
  live[0].emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  await flush();
  return live[0];
}

async function emitNotificationRef(stream, storeRev, id = NOTIF_ID) {
  const { payload, id: eventId } = changeEvent(storeRev, [{ collection: 'notifications', id, version: 2, op: 'updated' }]);
  stream.emit('change', payload, { id: eventId });
  await flush();
}

function summaryRequests() {
  return tab.fake.requestsTo('POST', SUMMARY_PATH).length;
}

function summaryOf() {
  return tab.boot.notifications.getSnapshot();
}

beforeEach(() => {
  useBootClock();
  window.location.hash = '#/work';
  hub = createBroadcastHub();
});

afterEach(() => {
  tab?.boot.dispose();
  tab = undefined;
  vi.useRealTimers();
});

describe('loading and failing summaries', () => {
  // @spec NOTIF-BELL-001
  it('stays loading, without counts, until the first summary arrives, while the workspace is already Ready', async () => {
    const held = deferred();
    await openTab({ summary: [held] });

    expect(summaryOf().state).toBe('loading');
    expect(summaryOf().unreadCount ?? null).toBeNull();

    held.release(summaryReply({ unreadCount: 4, unreadActionCount: 2 }));
    await flush();
    expect(summaryOf()).toMatchObject({ state: 'ready', unreadCount: 4, unreadActionCount: 2 });
  });

  // @spec NOTIF-BELL-004, NOTIF-BELL-007
  it('enters error with the failed request ID when the summary request fails, keeps the workspace Ready, and Retry loads it', async () => {
    await openTab({
      summary: [
        replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-notif-0004' }),
        summaryReply({ unreadCount: 2, unreadActionCount: 0 }),
      ],
    });

    expect(summaryOf().state).toBe('error');
    expect(summaryOf().failure).toMatchObject({ code: 'INTERNAL_ERROR', requestId: 'req-notif-0004' });
    expect(summaryOf().unreadCount ?? null, 'never a zero count on error').not.toBe(0);
    expect(tab.boot.getSnapshot().state).toBe('ready');
    expect(tab.boot.getSnapshot().failure ?? null).toBeNull();

    const before = summaryRequests();
    tab.boot.notifications.retry();
    await flush();
    expect(summaryRequests()).toBe(before + 1);
    expect(summaryOf()).toMatchObject({ state: 'ready', unreadCount: 2, unreadActionCount: 0 });
  });
});

describe('refetching the summary from the live stream', () => {
  // @spec NOTIF-LIVE-007, UI-NAV-NLIVE-003
  it('refetches the summary when the stream connects', async () => {
    await openTab();
    const before = summaryRequests();
    await openStream();
    expect(summaryRequests()).toBe(before + 1);
  });

  // @spec NOTIF-LIVE-007, UI-NAV-NLIVE-003
  it('refetches the summary when the stream reconnects after a drop', async () => {
    await openTab();
    const stream = await openStream();
    const before = summaryRequests();

    stream.drop();
    await advance(1000);
    const reconnected = tab.sources.live().at(-1);
    reconnected.open();
    await flush();

    expect(summaryRequests()).toBe(before + 1);
  });

  // @spec NOTIF-LIVE-007, UI-NAV-NLIVE-003
  it('refetches the summary when the stream receives resync', async () => {
    await openTab();
    const stream = await openStream();
    const before = summaryRequests();

    stream.emit('resync', resyncEvent('gap', { storeRev: 60 }));
    await flush();

    expect(summaryRequests()).toBeGreaterThanOrEqual(before + 1);
  });

  // @spec NOTIF-LIVE-006, UI-NAV-NLIVE-001
  it('refetches the summary 250 ms after a notifications change ref, not before', async () => {
    await openTab();
    const stream = await openStream();
    const before = summaryRequests();

    await emitNotificationRef(stream, 43);
    await advance(249);
    expect(summaryRequests()).toBe(before);

    await advance(1);
    expect(summaryRequests()).toBe(before + 1);
  });

  // @spec NOTIF-LIVE-006, UI-NAV-NLIVE-001
  it('debounces refs that arrive within 250 ms of each other into one summary request', async () => {
    await openTab();
    const stream = await openStream();
    const before = summaryRequests();

    await emitNotificationRef(stream, 43);
    await advance(100);
    await emitNotificationRef(stream, 44, 'NOTIF-01JA4M3Z8K0000000000000002');
    await advance(249);
    expect(summaryRequests()).toBe(before);

    await advance(1);
    expect(summaryRequests()).toBe(before + 1);
    await advance(1000);
    expect(summaryRequests()).toBe(before + 1);
  });

  // @spec UI-NAV-NLIVE-001
  it('does not refetch the summary for a change ref of another collection', async () => {
    await openTab();
    const stream = await openStream();
    const before = summaryRequests();

    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-7001', version: 2, op: 'updated' }]);
    stream.emit('change', payload, { id });
    await advance(1000);

    expect(summaryRequests()).toBe(before);
  });
});

describe('which summaries are applied', () => {
  // @spec NOTIF-LIVE-009, UI-NAV-NLIVE-004
  it('ignores a summary whose meta.storeRev is older than the last applied one', async () => {
    const held = deferred();
    await openTab({
      summary: [summaryReply({ unreadCount: 1, storeRev: 42 }), summaryReply({ unreadCount: 5, unreadActionCount: 3, storeRev: 51 }), held],
    });
    const stream = await openStream();
    expect(summaryOf()).toMatchObject({ unreadCount: 5, unreadActionCount: 3, storeRev: 51 });

    stream.emit('resync', resyncEvent('gap', { storeRev: 51 }));
    await flush();
    held.release(summaryReply({ unreadCount: 2, unreadActionCount: 0, storeRev: 50 }));
    await flush();

    expect(summaryOf()).toMatchObject({ state: 'ready', unreadCount: 5, unreadActionCount: 3, storeRev: 51 });
  });

  // @spec NOTIF-LIVE-008
  it('takes the unread counts only from summaries: a successful markRead leaves them until the next summary', async () => {
    await openTab({ summary: [summaryReply({ unreadCount: 3, unreadActionCount: 1, storeRev: 42 })] });
    const stream = await openStream();
    tab.fake.on(
      'POST',
      MARK_READ_PATH,
      reply(200, {
        data: notification(1, { version: 2, readAtIso: '2026-10-08T16:00:00.000Z' }),
        effects: { created: [], changed: [{ collection: 'notifications', id: NOTIF_ID, version: 2 }] },
        meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false },
      }),
    );

    const intent = tab.boot.intents.submit({ action: 'markRead', path: MARK_READ_PATH, body: { baseVersion: 1 } });
    const outcome = track(intent.promise);
    await flush();
    expect(outcome.status).toBe('fulfilled');
    expect(summaryOf()).toMatchObject({ unreadCount: 3, unreadActionCount: 1 });

    tab.fake.on('POST', SUMMARY_PATH, summaryReply({ unreadCount: 2, unreadActionCount: 0, storeRev: 43 }));
    await emitNotificationRef(stream, 43);
    await advance(250);
    expect(summaryOf()).toMatchObject({ unreadCount: 2, unreadActionCount: 0, storeRev: 43 });
  });
});

describe('a summary for another recipient', () => {
  // @spec NOTIF-LIVE-011, UI-NAV-NLIVE-005, UI-NAV-BOOT-035
  it('discards it, calls GET /api/auth/me, enters UserSwitched when another user answers, and sends nothing further', async () => {
    await openTab({
      summary: [
        summaryReply({ unreadCount: 1, unreadActionCount: 1, storeRev: 42 }),
        summaryReply({ recipientUserId: QA_LEAD_ID, unreadCount: 9, unreadActionCount: 7, storeRev: 52 }),
      ],
    });
    tab.fake.on('GET', '/api/auth/me', reply(200, AUTH_ME_QA_LEAD));
    const meBefore = tab.fake.requestsTo('GET', '/api/auth/me').length;

    const stream = await openStream();

    expect(summaryOf()).toMatchObject({ unreadCount: 1, unreadActionCount: 1 });
    expect(summaryOf().recipientUserId ?? QAS_ID).toBe(QAS_ID);
    expect(tab.fake.requestsTo('GET', '/api/auth/me').length).toBe(meBefore + 1);
    expect(tab.boot.getSnapshot().userSwitched).toMatchObject({ id: QA_LEAD_ID });

    const sent = tab.fake.requests.length;
    await emitNotificationRef(stream, 53);
    await advance(1000);
    expect(tab.fake.requests.length, 'no further API request').toBe(sent);
  });

  // @spec NOTIF-LIVE-011
  it('discards it without switching when GET /api/auth/me still answers the signed-in user', async () => {
    await openTab({
      summary: [
        summaryReply({ unreadCount: 1, unreadActionCount: 1, storeRev: 42 }),
        summaryReply({ recipientUserId: QA_LEAD_ID, unreadCount: 9, unreadActionCount: 7, storeRev: 52 }),
      ],
    });
    tab.fake.on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS));
    const meBefore = tab.fake.requestsTo('GET', '/api/auth/me').length;

    await openStream();

    expect(summaryOf()).toMatchObject({ unreadCount: 1, unreadActionCount: 1 });
    expect(tab.fake.requestsTo('GET', '/api/auth/me').length).toBe(meBefore + 1);
    expect(tab.boot.getSnapshot().userSwitched).toBeNull();
  });
});

describe('a summary for another recipient in the App', () => {
  let live;

  // Transforms the App's module graph once, outside the test's 5 s budget;
  // renderApp still resets the modules and evaluates a fresh App.
  beforeAll(async () => {
    await import('@/app/App.jsx');
  }, 60000);

  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    live?.restore();
    live = undefined;
    resetAppGlobals();
  });

  // @spec NOTIF-LIVE-011, UI-NAV-NLIVE-005, UI-NAV-BOOT-035
  it('shows the browser-switched banner and never the other user\'s counts', async () => {
    let switched = false;
    const fake = scriptSignedInFlow(createFakeApi(), { authMe: AUTH_ME_QAS, bootstrap: reply(200, bootstrapFor(AUTH_ME_QAS)) });
    fake.on('GET', '/api/auth/me', () => reply(200, switched ? AUTH_ME_QA_LEAD : AUTH_ME_QAS));
    fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
    fake.on('POST', SUMMARY_PATH, () => {
      if (!switched) return summaryReply({ unreadCount: 1, unreadActionCount: 0, latest: [] });
      return summaryReply({ recipientUserId: QA_LEAD_ID, unreadCount: 7, unreadActionCount: 7, latest: [], storeRev: 60 });
    });
    scriptLiveRoutes(fake);
    live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });

    await renderApp({ fake, hash: '#/work' });
    await screen.findByRole('button', { name: 'Notifications, 1 unread' }, FIND);

    switched = true;
    const stream = live.sources.live()[0];
    await act(async () => {
      stream.open();
    });

    await screen.findByText(/This browser is now signed in as Test QA Lead/, {}, FIND);
    expect(screen.queryByRole('button', { name: /Notifications, 7 unread/ })).toBeNull();
  });
});
