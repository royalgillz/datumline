// Unit tests for Refreshing and the clear-all session paths in the client boot,
// src/data/boot.js (sub-slice 3b, area B4): a resync, a store epoch change or
// a role or programs change while Ready enters `refreshing`; every boot after
// the first ends in Ready on the bootstrap alone and refetches My Work in the
// background; a deactivated 401 and the deactivated and signed_out session
// events clear the client at once.
//
// Staged under tests/_pending/unit/data/; the 3b pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Client Data Layer, Boot and load lifecycle: "Ready --> Booting: resync,
// epoch change, or role or programs changed"; "Every later boot (a refresh
// entered from Ready, which UI presents as Refreshing, or recovery from
// StoreUnavailable) ends in Ready as soon as the bootstrap succeeds; My Work
// then refetches as a background load, and a failure there marks those
// queries stale ... without leaving Ready"; the 401 branches; Live Updates:
// session events), the shell-and-navigation design (Boot and Session States:
// "Refreshing --> Ready: bootstrap succeeds", "Refreshing --> LoadFailed:
// bootstrap fails"; `session` events), the identity-access design (Client
// behavior) and decision G35 in docs/research/slice3/decisions-3.md (the boot
// state `refreshing`).
//
// Module contract under test (plan notes for areas B1 to B4, decision G35):
//   createBoot({ fetch, BroadcastChannel, EventSource, locks, reload }) as the
//     live tests build it (tests/helpers/ui/fake-event-source.js
//     liveBootOptions); with `locks` undefined the tab opens its own stream,
//     GET /api/events, once Ready;
//   snapshot.state adds 'refreshing' (DATA's Booting entered from Ready);
//   boot.cache: the tab's client cache (src/data/cache.js), through which the
//     boot reads the My Work query 'myWork' (POST
//     /api/work-items/queries/myWork); a dropped cache may be a new object,
//     so each read takes boot.cache afresh;
//   boot.intents: submit({ action, path, body }) -> { key, promise },
//     get(key) -> the intent, or undefined once discarded (decision G38);
//   background reads carry X-Datumline-Background: 1 (area B1).
//
// Not covered here: the idle_expired branch of DATA-LOAD-034 (tests/unit/data/reauth.test.js);
// the forced-navigation dialog with typed text of IAM-CLIENT-031 (slice 4,
// decision G6); what the shell renders (tests/unit/shell/session-events.test.jsx).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name and ID is fictional.

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { useQuery } from '../../../src/data/cache.js';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import {
  advance,
  AUTH_ME_QAS,
  bootstrapWith,
  createFakeApi,
  deferred,
  flush,
  networkError,
  QAS_ID,
  reply,
  replyError,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  trackSnapshots,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import {
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  liveBootOptions,
  resyncEvent,
  scriptLiveRoutes,
  systemEvent,
} from '../../helpers/ui/fake-event-source.js';

const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MARK_READ_PATH = '/api/notifications/NOTIF-01JA4M3Z8K0000000000000001/actions/markRead';
const NEW_EPOCH = '01JA4M3Z8KEPOCH00000000001';
const BACKGROUND = 'x-datumline-background';
const DEACTIVATED_MESSAGE = 'Your account was deactivated.';
const SERVER_MESSAGE = 'Datumline hit an unexpected error. Try again.';

const MY_WORK_BODY = Object.freeze({
  data: { items: [{ id: 'WI-1', entity: { type: 'evaluation', id: 'EV-1034' } }] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
});

/** The signed-in QAS after an Administrator changed the account: same ID, new role or programs. */
function changedUser(reason) {
  const user = structuredClone(AUTH_ME_QAS.data.user);
  if (reason === 'role_changed') {
    user.role = 'qa_lead';
    user.capabilities = [...capabilitiesFor('qa_lead')];
  } else {
    user.programCodes = ['HAVEN', 'CEDAR'];
  }
  return { data: { user, session: structuredClone(AUTH_ME_QAS.data.session) } };
}

function bootstrapOf(authMe, storeEpoch = STORE_EPOCH) {
  return bootstrapWith((copy) => {
    copy.data.user = structuredClone(authMe.data.user);
    copy.data.storeEpoch = storeEpoch;
    copy.meta.storeEpoch = storeEpoch;
  });
}

let fake;
let sources;
let boot;

/** A signed-in QAS boot at Ready, with My Work answered and its own live stream opened. */
async function readyBoot() {
  fake = createFakeApi();
  scriptSignedInQas(fake);
  scriptLiveRoutes(fake);
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  sources = createFakeEventSources();
  vi.stubGlobal('EventSource', sources.EventSource);
  boot = createBoot(liveBootOptions({ fake, sources }));
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state).toBe('ready');
  const stream = openStream();
  stream.open();
  await flush();
  return stream;
}

/** The tab's open GET /api/events stream. */
function openStream() {
  const stream = sources.live().find((source) => eventSourceTarget(source).path === '/api/events');
  expect(stream, 'the ready client opened GET /api/events').toBeDefined();
  return stream;
}

function eventStreamsOpen() {
  return sources.live().filter((source) => eventSourceTarget(source).path === '/api/events');
}

/** Hold the next GET /api/bootstrap until the test releases it. */
function holdBootstrap() {
  const gate = deferred();
  fake.on('GET', '/api/bootstrap', gate);
  return gate;
}

function bootstrapCount() {
  return fake.requestsTo('GET', '/api/bootstrap').length;
}

beforeEach(() => {
  useBootClock();
  window.location.hash = '#/work';
});

afterEach(() => {
  boot?.dispose?.();
  boot = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('entering Refreshing from Ready', () => {
  // @spec DATA-LOAD-017, UI-NAV-BOOT-030
  it.each(['buffer_exceeded', 'epoch_changed'])('enters refreshing on resync (%s), runs the bootstrap again and returns to ready', async (reason) => {
    const stream = await readyBoot();
    const seen = trackSnapshots(boot);
    const gate = holdBootstrap();

    stream.emit('resync', resyncEvent(reason, { storeEpoch: reason === 'epoch_changed' ? NEW_EPOCH : STORE_EPOCH, storeRev: 90 }));
    await flush();

    expect(boot.getSnapshot().state).toBe('refreshing');
    expect(bootstrapCount()).toBe(2);
    // The signed-in user is kept: Refreshing is not a sign-out and not a first boot.
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);

    gate.release(reply(200, bootstrapOf(AUTH_ME_QAS, reason === 'epoch_changed' ? NEW_EPOCH : STORE_EPOCH)));
    await flush();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(seen.states()).toEqual(['ready', 'refreshing', 'ready']);
  });

  // @spec DATA-LOAD-017, UI-NAV-BOOT-030
  it('enters refreshing when a heartbeat carries a storeEpoch other than the cached one, and not again for the new epoch', async () => {
    const stream = await readyBoot();
    const gate = holdBootstrap();

    stream.emit('heartbeat', heartbeatEvent('2026-10-08T16:00:25.000Z', { storeEpoch: NEW_EPOCH, storeRev: 3 }));
    await flush();

    expect(boot.getSnapshot().state).toBe('refreshing');
    gate.release(reply(200, bootstrapOf(AUTH_ME_QAS, NEW_EPOCH)));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(bootstrapCount()).toBe(2);

    // The bootstrap brought the new epoch: the next heartbeat with it changes nothing.
    stream.emit('heartbeat', heartbeatEvent('2026-10-08T16:00:50.000Z', { storeEpoch: NEW_EPOCH, storeRev: 3 }));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(bootstrapCount()).toBe(2);
  });

  // @spec DATA-LOAD-017, UI-NAV-BOOT-030
  it('enters refreshing when a system event carries a storeEpoch other than the cached one', async () => {
    const stream = await readyBoot();
    holdBootstrap();

    stream.emit('system', systemEvent('ok', '2.0.0', NEW_EPOCH));
    await flush();

    expect(boot.getSnapshot().state).toBe('refreshing');
    expect(bootstrapCount()).toBe(2);
  });

  // @spec DATA-LOAD-017, UI-NAV-BOOT-030
  it('enters refreshing when a response meta.storeEpoch differs from the cached one', async () => {
    await readyBoot();
    holdBootstrap();
    fake.on('GET', '/api/evaluations', reply(200, { data: [], meta: { storeEpoch: NEW_EPOCH, storeRev: 3, nextCursor: null } }));

    track(boot.get('/api/evaluations?status=draft'));
    await flush();

    expect(boot.getSnapshot().state).toBe('refreshing');
    expect(bootstrapCount()).toBe(2);
  });

  // @spec DATA-LOAD-035
  it('keeps the held bootstrap in the snapshot while refreshing, replaces it once ready, and carries none after a failed refresh', async () => {
    const stream = await readyBoot();
    const held = boot.getSnapshot().bootstrap;
    expect(held?.settings?.organization?.timezone).toBeTruthy();
    let gate = holdBootstrap();

    stream.emit('resync', resyncEvent('epoch_changed', { storeEpoch: NEW_EPOCH, storeRev: 90 }));
    await flush();

    expect(boot.getSnapshot().state).toBe('refreshing');
    expect(boot.getSnapshot().bootstrap).toBe(held);

    gate.release(reply(200, bootstrapOf(AUTH_ME_QAS, NEW_EPOCH)));
    await flush();
    const replaced = boot.getSnapshot();
    expect(replaced.state).toBe('ready');
    expect(replaced.bootstrap).not.toBe(held);
    expect(replaced.bootstrap.storeEpoch).toBe(NEW_EPOCH);

    gate = holdBootstrap();
    stream.emit('resync', resyncEvent('buffer_exceeded', { storeEpoch: NEW_EPOCH, storeRev: 91 }));
    await flush();
    expect(boot.getSnapshot().state).toBe('refreshing');
    expect(boot.getSnapshot().bootstrap).toBe(replaced.bootstrap);

    gate.release(replyError(500, 'INTERNAL', SERVER_MESSAGE));
    await flush();
    expect(boot.getSnapshot().state).toBe('load_failed');
    expect(boot.getSnapshot().bootstrap).toBeNull();
  });

  // @spec DATA-LOAD-035
  it('keeps the held bootstrap while refreshing after an access change, before GET /api/auth/me answers', async () => {
    const stream = await readyBoot();
    const held = boot.getSnapshot().bootstrap;
    const me = deferred();
    fake.on('GET', '/api/auth/me', me);

    stream.emit('session', { reason: 'role_changed' });
    await flush();

    expect(boot.getSnapshot().state).toBe('refreshing');
    expect(boot.getSnapshot().bootstrap).toBe(held);
  });

  // @spec DATA-LOAD-017
  it('stays ready, with no second bootstrap, while heartbeats, system events and responses carry the cached storeEpoch', async () => {
    const stream = await readyBoot();
    const seen = trackSnapshots(boot);
    fake.on('GET', '/api/evaluations', reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 43, nextCursor: null } }));

    stream.emit('heartbeat', heartbeatEvent('2026-10-08T16:00:25.000Z', { storeEpoch: STORE_EPOCH, storeRev: 43 }));
    stream.emit('system', systemEvent('ok', '2.0.0', STORE_EPOCH));
    track(boot.get('/api/evaluations?status=draft'));
    await flush();

    expect(seen.states()).toEqual(['ready']);
    expect(bootstrapCount()).toBe(1);
  });

  // @spec DATA-LOAD-017, UI-NAV-SESSION-001, UI-NAV-SESSION-002, IAM-CLIENT-022
  it.each(['role_changed', 'programs_changed'])(
    'on a session event with reason %s enters refreshing, refetches GET /api/auth/me and holds the changed user once ready',
    async (reason) => {
      const stream = await readyBoot();
      const changed = changedUser(reason);
      fake.on('GET', '/api/auth/me', reply(200, changed));
      const gate = holdBootstrap();
      const meBefore = fake.requestsTo('GET', '/api/auth/me').length;

      stream.emit('session', { reason });
      await flush();

      expect(boot.getSnapshot().state).toBe('refreshing');
      expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(meBefore + 1);
      expect(bootstrapCount()).toBe(2);

      gate.release(reply(200, bootstrapOf(changed)));
      await flush();

      const snapshot = boot.getSnapshot();
      expect(snapshot.state).toBe('ready');
      expect(snapshot.userSwitched).toBeNull();
      expect(snapshot.user).toEqual(changed.data.user);
    },
  );
});

describe('later boots end in Ready on the bootstrap alone', () => {
  // @spec DATA-LOAD-033, UI-NAV-BOOT-033, UI-NAV-BOOT-042, IAM-IDLE-004, UI-WORK-STATE-001
  it('enters ready from refreshing while the My Work query is still out, and refetches it as a background load', async () => {
    const stream = await readyBoot();
    const myWorkGate = deferred();
    fake.on('POST', MY_WORK_PATH, myWorkGate);

    stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    await flush();

    expect(boot.getSnapshot().state).toBe('ready');
    const myWorkRequests = fake.requestsTo('POST', MY_WORK_PATH);
    expect(myWorkRequests).toHaveLength(2);
    // The first boot's query is the user's own load; the refresh's is a background query POST.
    expect(myWorkRequests[0].headers[BACKGROUND]).toBeUndefined();
    expect(myWorkRequests[1].headers[BACKGROUND]).toBe('1');
    expect(myWorkRequests.map((r) => r.headers['idempotency-key'])).toEqual([undefined, undefined]);
    // The refresh's My Work request went out after its bootstrap.
    const order = fake.paths();
    expect(order.lastIndexOf(`POST ${MY_WORK_PATH}`)).toBeGreaterThan(order.lastIndexOf('GET /api/bootstrap'));

    myWorkGate.release(reply(200, MY_WORK_BODY));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.cache.queryStatus('myWork')).toMatchObject({ state: 'loaded', lastFailure: null });
  });

  // @spec DATA-LOAD-033, UI-NAV-BOOT-042, UI-WORK-STATE-001
  it('enters ready after StoreUnavailable on the bootstrap alone, and refetches My Work as a background load', async () => {
    await readyBoot();
    fake.on('GET', '/api/evaluations', replyError(503, 'STORE_UNAVAILABLE', 'The data store could not be loaded.'));
    track(boot.get('/api/evaluations?status=draft'));
    await flush();
    expect(boot.getSnapshot().state).toBe('store_unavailable');

    fake.on('GET', '/api/health', reply(200, { status: 'ok' }));
    const myWorkGate = deferred();
    fake.on('POST', MY_WORK_PATH, myWorkGate);
    await advance(5000);

    expect(boot.getSnapshot().state).toBe('ready');
    expect(bootstrapCount()).toBe(2);
    const myWorkRequests = fake.requestsTo('POST', MY_WORK_PATH);
    expect(myWorkRequests).toHaveLength(2);
    expect(myWorkRequests[1].headers[BACKGROUND]).toBe('1');
  });

  // @spec DATA-LOAD-033, UI-NAV-BOOT-034, UI-NAV-BOOT-043
  it('stays ready when the background My Work refetch after a refresh fails, with the failure only in the myWork query status', async () => {
    const stream = await readyBoot();
    fake.on('POST', MY_WORK_PATH, replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-mywork-0500' }));

    stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('ready');
    expect(snapshot.failure).toBeNull();
    expect(snapshot.loadStatus).toMatchObject({ state: 'loaded', lastFailure: null });
    expect(boot.cache.queryStatus('myWork')).toMatchObject({
      state: 'failed',
      lastFailure: { code: 'INTERNAL_ERROR', status: 500, message: SERVER_MESSAGE, requestId: 'req-mywork-0500' },
    });
  });

  // @spec DATA-LOAD-033, UI-NAV-BOOT-043
  it('stays ready when the background My Work refetch after StoreUnavailable fails, keeping the earlier items under a failed query status', async () => {
    await readyBoot();
    const { result } = renderHook(() => useQuery(boot.cache, 'myWork'));
    expect(result.current.data).toEqual(MY_WORK_BODY.data);
    fake.on('GET', '/api/evaluations', replyError(503, 'STORE_UNAVAILABLE', 'The data store could not be loaded.'));
    await act(async () => {
      track(boot.get('/api/evaluations?status=draft'));
      await flush();
    });
    expect(boot.getSnapshot().state).toBe('store_unavailable');
    fake.on('GET', '/api/health', reply(200, { status: 'ok' }));
    fake.on('POST', MY_WORK_PATH, replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-mywork-0501' }));

    await act(async () => {
      await advance(5000);
    });

    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().loadStatus).toMatchObject({ state: 'loaded', lastFailure: null });
    expect(result.current.status).toMatchObject({ state: 'failed', lastFailure: { code: 'INTERNAL_ERROR', requestId: 'req-mywork-0501' } });
    // The StaleMarker sits on the last good result, never on an empty list.
    expect(result.current.data).toEqual(MY_WORK_BODY.data);
  });

  // @spec DATA-LOAD-033, DATA-LOAD-003
  it('treats Retry from LoadFailed after a failed refresh as a first boot: it waits on My Work and a My Work failure gives load_failed', async () => {
    const stream = await readyBoot();
    fake.on('GET', '/api/bootstrap', replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-boot-0501' }));
    stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    await flush();
    expect(boot.getSnapshot().state).toBe('load_failed');

    fake.on('GET', '/api/bootstrap', reply(200, bootstrapOf(AUTH_ME_QAS)));
    const myWorkGate = deferred();
    fake.on('POST', MY_WORK_PATH, myWorkGate);
    const myWorkBefore = fake.requestsTo('POST', MY_WORK_PATH).length;
    track(boot.retry());
    await flush();

    expect(boot.getSnapshot().state).toBe('booting');
    const myWorkRequests = fake.requestsTo('POST', MY_WORK_PATH);
    expect(myWorkRequests).toHaveLength(myWorkBefore + 1);
    expect(myWorkRequests.at(-1).headers[BACKGROUND]).toBeUndefined();

    myWorkGate.release(replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-mywork-0502' }));
    await flush();
    expect(boot.getSnapshot().state).toBe('load_failed');
    expect(boot.getSnapshot().failure).toMatchObject({ code: 'INTERNAL_ERROR', status: 500, requestId: 'req-mywork-0502' });

    fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
    track(boot.retry());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
  });

  // @spec UI-NAV-BOOT-034
  it('enters load_failed when the bootstrap fails during refreshing', async () => {
    const stream = await readyBoot();
    fake.on('GET', '/api/bootstrap', replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-boot-0500' }));

    stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('load_failed');
    expect(snapshot.failure).toMatchObject({ code: 'INTERNAL_ERROR', status: 500, message: SERVER_MESSAGE, requestId: 'req-boot-0500' });
  });
});

describe('nothing is sent outside Ready once Ready was reached', () => {
  /** A markRead intent is refused with NOT_READY and its POST is never sent. */
  async function expectRefused() {
    const intent = boot.intents.submit({ action: 'markRead', path: MARK_READ_PATH, body: { baseVersion: 2 } });
    const outcome = track(intent.promise);
    await flush();
    expect(outcome.status).toBe('rejected');
    expect(outcome.reason.code).toBe('NOT_READY');
    expect(fake.requestsTo('POST', MARK_READ_PATH)).toHaveLength(0);
  }

  async function expire() {
    fake.on('GET', '/api/evaluations', replyError(401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again to continue.', { reason: 'expired' }));
    track(boot.get('/api/evaluations?status=draft'));
    await flush();
    expect(boot.getSnapshot().state).toBe('session_expired');
  }

  // @spec DATA-LOAD-022
  it('refuses an intent unsent while refreshing', async () => {
    const stream = await readyBoot();
    holdBootstrap();
    stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    await flush();
    expect(boot.getSnapshot().state).toBe('refreshing');
    await expectRefused();
  });

  // @spec DATA-LOAD-022
  it('refuses an intent unsent while session_expired', async () => {
    await readyBoot();
    await expire();
    await expectRefused();
  });

  // @spec DATA-LOAD-022
  it('refuses an intent unsent while revalidating', async () => {
    await readyBoot();
    await expire();
    fake.on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS)).on('GET', '/api/auth/me', deferred());
    track(boot.reauthenticate('QasTest2026!'));
    await flush();
    expect(boot.getSnapshot().state).toBe('revalidating');
    await expectRefused();
  });
});

describe('clear-all paths', () => {
  // @spec DATA-LOAD-034, UI-NAV-SESSION-015
  it('on a 401 deactivated discards the cache and the pending intents at once and enters signed_out, sending nothing more', async () => {
    await readyBoot();
    expect(boot.cache.queryStatus('myWork')?.lastLoadedAtIso).toBeTruthy();
    fake.on('POST', MARK_READ_PATH, networkError());
    const intent = boot.intents.submit({ action: 'markRead', path: MARK_READ_PATH, body: { baseVersion: 2 } });
    track(intent.promise);
    await flush();
    expect(boot.intents.get(intent.key)).toBeDefined();
    const seen = trackSnapshots(boot);
    fake.on('GET', '/api/evaluations', replyError(401, 'UNAUTHENTICATED', DEACTIVATED_MESSAGE, { reason: 'deactivated' }));

    track(boot.get('/api/evaluations?status=draft'));
    await flush();
    const sentAfter = fake.requests.length;
    await advance(60000);

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(seen.states()).toEqual(['ready', 'signed_out']);
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(boot.cache.queryStatus('myWork')?.lastLoadedAtIso ?? null).toBeNull();
    expect(boot.intents.get(intent.key)).toBeUndefined();
    expect(eventStreamsOpen()).toHaveLength(0);
    // No re-authentication and no session check: nothing is sent once access is revoked.
    expect(fake.requests.slice(sentAfter).map((r) => `${r.method} ${r.path}`).filter((p) => p !== 'GET /api/public/branding' && p !== 'GET /api/auth/config')).toEqual([]);
    expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(0);
  });

  // @spec IAM-CLIENT-025, UI-NAV-SESSION-005
  it('on a session event with reason deactivated clears all loaded data at once and enters signed_out with no request sent', async () => {
    const stream = await readyBoot();
    const sentBefore = fake.requests.length;

    stream.emit('session', { reason: 'deactivated' });
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(snapshot.userSwitched).toBeNull();
    expect(boot.cache.queryStatus('myWork')?.lastLoadedAtIso ?? null).toBeNull();
    expect(eventStreamsOpen()).toHaveLength(0);
    expect(fake.requests.slice(sentBefore).map((r) => `${r.method} ${r.path}`).filter((p) => p !== 'GET /api/public/branding' && p !== 'GET /api/auth/config')).toEqual([]);
  });

  // @spec IAM-CLIENT-031
  it('on a session event with reason signed_out clears all loaded data and enters signed_out', async () => {
    const stream = await readyBoot();

    stream.emit('session', { reason: 'signed_out' });
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(boot.cache.queryStatus('myWork')?.lastLoadedAtIso ?? null).toBeNull();
    expect(eventStreamsOpen()).toHaveLength(0);
  });
});
