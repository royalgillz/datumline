// Unit tests for the client live-update stream (sub-slice 3b, area B2):
// leader election with Web Locks, the one EventSource per browser and its
// BroadcastChannel rebroadcast, the Last-Event-ID handover, the fallback
// poll, and how the client applies change refs, resync and session events.
//
// Staged under tests/_pending/unit/data/; the 3b pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Shared conventions, Live update events; Live Updates: Stream behavior,
// Session events and stream closing, One stream per browser; Client Data
// Layer), docs/intent/identity-access/identity-access-design.md (Client
// behavior: expectedUserId on GET /api/events, the browser-switched banner,
// supported browsers) and decisions G35, G38 and G40 in
// docs/research/slice3/decisions-3.md.
//
// Module contract under test (plan notes for area B2, decision G35):
//   createBoot({ fetch, BroadcastChannel, EventSource, locks, reload, timeouts })
//     `EventSource` is the page's EventSource constructor and `locks` its
//     navigator.locks (undefined when the Web Locks API is unavailable). Once
//     the signed-in user is known and the workspace is Ready, the boot runs
//     the live client of src/data/live.js (createLiveClient({ api, cache,
//     status, userId, ... })) for that user, and stops it (closing its
//     EventSource and releasing its lock) on sign-out and on dispose(), which
//     stands for the tab closing.
//   boot.cache    the tab's client cache (src/data/cache.js createCache, area
//                 B1): upsert(collection, record, shape), evict(collection, id)
//                 and the useRecord(cache, collection, id, shape) hook. A
//                 dropped cache may be a new cache object, so each read takes
//                 boot.cache afresh.
//   boot.intents  the tab's intents (src/data/intents.js createIntents, area
//                 B1, decision G38): submit({ action, path, body }) ->
//                 { key, promise }, retry(key), get(key) -> { key, action,
//                 state, failure } or undefined once discarded.
//   The new leader of DATA-LIVE-032 cannot set a request header on an
//   EventSource, so it sends the last event ID as the `lastEventId` query
//   parameter, beside `expectedUserId` (the same reason IAM-CLIENT-005 uses a
//   query parameter).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO; the App scenarios
// render the real App through signin-app-harness.js on real timers. Test data
// only: every name and ID is fictional.

import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { useRecord } from '../../../src/data/cache.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  bootstrapWith,
  createFakeApi,
  flush,
  networkError,
  QA_LEAD_ID,
  QAS_ID,
  reply,
  replyError,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import {
  changeEvent,
  createBroadcastHub,
  createFakeEventSources,
  createLockRegistry,
  eventsChannelName,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  liveBootOptions,
  resyncEvent,
  scriptLiveRoutes,
  sseLockName,
  systemEvent,
} from '../../helpers/ui/fake-event-source.js';

const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({
  data: { items: [] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
});
const NOTIF_ID = 'NOTIF-01JA4M3Z8K0000000000000001';
const MARK_READ_PATH = `/api/notifications/${NOTIF_ID}/actions/markRead`;
const EPOCH_CHANGED_MESSAGE = 'The data store was restored. Review this change and send it again.';
const NEW_EPOCH = '01JA4M3Z8KEPOCH00000000099';

function evaluation(id, version, extra = {}) {
  return { id, version, status: 'submitted', programCode: 'HAVEN', updatedAtIso: '2026-10-08T15:00:00.000Z', ...extra };
}

function listBody(records, { missing } = {}) {
  return {
    data: records,
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, nextCursor: null, ...(missing ? { missing } : {}) },
  };
}

function readBody(record) {
  return { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } };
}

/** The ids query parameter of a recorded GET /api/<collection>?ids= request, as a list. */
function idsOf(request) {
  const ids = new URLSearchParams(request.query).get('ids');
  return ids === null ? null : ids.split(',');
}

let hub;
let registry;
const tabs = [];

/**
 * A browser tab whose QAS session, bootstrap and My Work query succeed,
 * started and Ready. Each tab has its own fetch double and EventSource
 * double; every tab shares the BroadcastChannel hub and the lock registry
 * (one browser profile). `locks: false` gives a browser without Web Locks.
 */
async function openTab(name, { locks = true } = {}) {
  const fake = createFakeApi();
  scriptSignedInQas(fake);
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  scriptLiveRoutes(fake);
  const sources = createFakeEventSources();
  const boot = createBoot(liveBootOptions({ fake, hub, sources, locks: locks ? registry.managerFor(name) : undefined }));
  const tab = { name, fake, sources, boot };
  tabs.push(tab);
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state, `tab ${name} reaches Ready`).toBe('ready');
  return tab;
}

/** The tab's open leader stream: the one EventSource it created, opened. */
async function openStream(tab) {
  const live = tab.sources.live();
  expect(live, `tab ${tab.name} has one open EventSource`).toHaveLength(1);
  live[0].open();
  await flush();
  return live[0];
}

async function emitChange(stream, storeRev, changes, storeEpoch = STORE_EPOCH) {
  const { payload, id } = changeEvent(storeRev, changes, storeEpoch);
  stream.emit('change', payload, { id });
  await flush();
  return id;
}

/** The cached record of a shape in the tab's current cache, read through useRecord. */
function cachedRecord(tab, collection, id, shape) {
  const { result, unmount } = renderHook(() => useRecord(tab.boot.cache, collection, id, shape));
  const record = result.current;
  unmount();
  return record ?? null;
}

async function settleAll() {
  await act(async () => {
    await flush();
  });
}

beforeEach(() => {
  useBootClock();
  window.location.hash = '#/work';
  hub = createBroadcastHub();
  registry = createLockRegistry();
});

afterEach(() => {
  for (const tab of tabs.splice(0)) tab.boot.dispose();
  vi.useRealTimers();
});

describe('opening the live stream', () => {
  // @spec IAM-CLIENT-005, DATA-LIVE-029
  it('opens GET /api/events with expectedUserId once Ready, from the tab holding the Web Locks lock of that user', async () => {
    const tab = await openTab('A');

    expect(tab.sources.instances).toHaveLength(1);
    const target = eventSourceTarget(tab.sources.latest());
    expect(target.path).toBe('/api/events');
    expect(target.query.get('expectedUserId')).toBe(QAS_ID);

    expect(registry.requests.map((r) => r.name)).toEqual([sseLockName(QAS_ID)]);
    expect(registry.holderOf(sseLockName(QAS_ID))).toBe('A');
    expect(tab.boot.getSnapshot().liveStatus.isLeader).toBe(true);
  });

  // @spec DATA-LIVE-029
  it('holds the lock for the life of the tab and releases it only when the tab closes', async () => {
    const tab = await openTab('A');
    await openStream(tab);

    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await flush();
    expect(registry.holderOf(sseLockName(QAS_ID))).toBe('A');
    expect(tab.sources.live()).toHaveLength(1);

    tab.boot.dispose();
    tabs.splice(tabs.indexOf(tab), 1);
    await flush();
    expect(registry.holderOf(sseLockName(QAS_ID))).toBeNull();
    expect(tab.sources.live()).toHaveLength(0);
  });

  // @spec IAM-CLIENT-005
  it('closes the stream and releases the lock when the user signs out and the client no longer knows a user', async () => {
    const tab = await openTab('A');
    tab.fake.on('POST', '/api/auth/logout', reply(204, null));
    await openStream(tab);

    await tab.boot.signOut();
    await flush();

    expect(tab.boot.getSnapshot().state).toBe('signed_out');
    expect(tab.sources.live()).toHaveLength(0);
    expect(registry.holderOf(sseLockName(QAS_ID))).toBeNull();
  });
});

describe('one stream per browser', () => {
  // @spec DATA-LIVE-030
  it('opens no EventSource in a tab that is not the leader', async () => {
    const leader = await openTab('A');
    const follower = await openTab('B');
    await openStream(leader);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await flush();

    expect(follower.sources.instances).toHaveLength(0);
    expect(registry.waitingFor(sseLockName(QAS_ID))).toEqual(['B']);
    expect(follower.boot.getSnapshot().liveStatus.isLeader).toBe(false);
    expect(leader.sources.instances).toHaveLength(1);
  });

  // @spec DATA-LIVE-031
  it('rebroadcasts every event the leader receives on BroadcastChannel("groundline:events:<userId>")', async () => {
    const leader = await openTab('A');
    await openTab('B');
    const stream = await openStream(leader);
    const channel = eventsChannelName(QAS_ID);
    const postedOnChannel = () => hub.posted.filter((m) => m.name === channel).map((m) => JSON.stringify(m.data));

    const sent = [
      ['change', changeEvent(43, [{ collection: 'evaluations', id: 'EV-7001', version: 2, op: 'updated' }]).payload, 'EV-7001'],
      ['heartbeat', heartbeatEvent('2026-10-08T16:00:07.123Z'), '2026-10-08T16:00:07.123Z'],
      ['system', systemEvent('degraded', 'marker-version-7'), 'marker-version-7'],
      ['resync', resyncEvent('buffer_exceeded'), 'buffer_exceeded'],
      ['session', { reason: 'role_changed' }, 'role_changed'],
    ];
    for (const [type, payload, token] of sent) {
      const before = postedOnChannel().length;
      stream.emit(type, payload);
      await flush();
      const after = postedOnChannel();
      expect(after.length, `${type} is rebroadcast`).toBeGreaterThan(before);
      expect(after.slice(before).some((text) => text.includes(token)), `${type} carries its payload`).toBe(true);
    }
  });

  // @spec DATA-LIVE-031
  it('lets a follower tab act on the rebroadcast events: refs, heartbeats and resync', async () => {
    const leader = await openTab('A');
    const follower = await openTab('B');
    const stream = await openStream(leader);
    follower.boot.cache.upsert('evaluations', evaluation('EV-7001', 1), 'summary');
    follower.fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-7001', 2)])));

    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', version: 2, op: 'updated' }]);
    const refetch = follower.fake.requestsTo('GET', '/api/evaluations');
    expect(refetch).toHaveLength(1);
    expect(idsOf(refetch[0])).toEqual(['EV-7001']);

    stream.emit('heartbeat', heartbeatEvent('2026-10-08T16:00:00.000Z'));
    await flush();
    expect(follower.boot.getSnapshot().liveStatus.lastConfirmedAtIso).toBe(new Date().toISOString());

    const bootstraps = follower.fake.requestsTo('GET', '/api/bootstrap').length;
    stream.emit('resync', resyncEvent('buffer_exceeded'));
    await flush();
    expect(follower.fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(bootstraps + 1);
    expect(follower.sources.instances, 'the follower still opens no stream').toHaveLength(0);
  });

  // @spec DATA-LIVE-032
  it('passes the lock to another tab when the leader closes, which opens the stream with the last event ID', async () => {
    const leader = await openTab('A');
    const follower = await openTab('B');
    const stream = await openStream(leader);
    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', version: 2, op: 'updated' }]);
    const lastId = await emitChange(stream, 44, [{ collection: 'evaluations', id: 'EV-7002', version: 5, op: 'updated' }]);
    expect(follower.sources.instances).toHaveLength(0);

    leader.boot.dispose();
    tabs.splice(tabs.indexOf(leader), 1);
    await flush();

    expect(stream.closed).toBe(true);
    expect(registry.holderOf(sseLockName(QAS_ID))).toBe('B');
    expect(follower.sources.instances).toHaveLength(1);
    const target = eventSourceTarget(follower.sources.latest());
    expect(target.path).toBe('/api/events');
    expect(target.query.get('expectedUserId')).toBe(QAS_ID);
    expect(target.query.get('lastEventId')).toBe(lastId);
    expect(follower.boot.getSnapshot().liveStatus.isLeader).toBe(true);
  });

  // @spec DATA-LIVE-033
  it('opens one stream in each tab when the Web Locks API is unavailable', async () => {
    const first = await openTab('A', { locks: false });
    const second = await openTab('B', { locks: false });

    expect(registry.requests).toHaveLength(0);
    for (const tab of [first, second]) {
      expect(tab.sources.instances, `tab ${tab.name}`).toHaveLength(1);
      const target = eventSourceTarget(tab.sources.latest());
      expect(target.path).toBe('/api/events');
      expect(target.query.get('expectedUserId')).toBe(QAS_ID);
    }
  });
});

describe('applying change refs', () => {
  // @spec DATA-LIVE-023
  it('fetches a cached summary with GET /api/<collection>?ids= when a created or updated ref is newer than the cached copy', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    tab.boot.cache.upsert('evaluations', evaluation('EV-7002', 1), 'summary');
    tab.fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-7001', 4), evaluation('EV-7002', 2)])));

    await emitChange(stream, 43, [
      { collection: 'evaluations', id: 'EV-7001', version: 4, op: 'updated' },
      { collection: 'evaluations', id: 'EV-7002', version: 2, op: 'created' },
    ]);

    const requests = tab.fake.requestsTo('GET', '/api/evaluations');
    expect(requests.length).toBeGreaterThanOrEqual(1);
    expect(requests.flatMap(idsOf).sort()).toEqual(['EV-7001', 'EV-7002']);
  });

  // @spec DATA-LIVE-023
  it('fetches nothing for a ref whose version is not newer than the cached copy', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    const before = tab.fake.requests.length;

    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', version: 3, op: 'updated' }]);
    await emitChange(stream, 44, [{ collection: 'evaluations', id: 'EV-7001', version: 2, op: 'updated' }]);

    expect(tab.fake.requests.slice(before).filter((r) => r.path.startsWith('/api/evaluations'))).toEqual([]);
  });

  // @spec DATA-LIVE-023
  it('fetches a record held as the full projection with GET /api/<collection>/:id (decision G40)', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3, { timeline: [] }), 'full');
    tab.fake.on('GET', '/api/evaluations/EV-7001', reply(200, readBody(evaluation('EV-7001', 4, { timeline: [] }))));

    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', version: 4, op: 'updated' }]);

    expect(tab.fake.requestsTo('GET', '/api/evaluations/EV-7001')).toHaveLength(1);
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'full')?.version).toBe(4);
  });

  // @spec DATA-LIVE-036
  it('replaces the cached record with the newer copy the ref fetch returns, as for any cached copy', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3, { status: 'submitted' }), 'summary');
    tab.fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-7001', 4, { status: 'returned' })])));

    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', version: 4, op: 'updated' }]);
    await settleAll();

    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toMatchObject({ id: 'EV-7001', version: 4, status: 'returned' });
  });

  // @spec DATA-LIVE-024
  it('evicts a record on a revoked ref, without fetching it', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3, { timeline: [] }), 'full');
    const before = tab.fake.requests.length;

    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', op: 'revoked' }]);
    await settleAll();

    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'full')).toBeNull();
    expect(tab.fake.requests.slice(before).filter((r) => r.path.startsWith('/api/evaluations'))).toEqual([]);
  });

  // @spec DATA-LIVE-024
  it('evicts a record whose ID the ref fetch returns in meta.missing', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    tab.boot.cache.upsert('evaluations', evaluation('EV-7002', 1), 'summary');
    tab.fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-7002', 2)], { missing: ['EV-7001'] })));

    await emitChange(stream, 43, [
      { collection: 'evaluations', id: 'EV-7001', version: 4, op: 'updated' },
      { collection: 'evaluations', id: 'EV-7002', version: 2, op: 'updated' },
    ]);
    await settleAll();

    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
    expect(cachedRecord(tab, 'evaluations', 'EV-7002', 'summary')?.version).toBe(2);
  });

  // @spec DATA-LIVE-024
  it.each([
    [403, 'FORBIDDEN', 'You do not have access to this evaluation.'],
    [404, 'NOT_FOUND', 'Evaluation not found.'],
  ])('evicts both projections of a record whose full-projection refetch answers %i %s', async (status, code, message) => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    // The summary is already at the ref's version, so only the full projection is refetched.
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 4), 'summary');
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3, { timeline: [] }), 'full');
    tab.fake.on('GET', '/api/evaluations/EV-7001', replyError(status, code, message));

    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', version: 4, op: 'updated' }]);
    await settleAll();

    expect(tab.fake.requestsTo('GET', '/api/evaluations/EV-7001')).toHaveLength(1);
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'full')).toBeNull();
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
  });

  // @spec DATA-LIVE-024
  it.each([
    [403, 'ACCOUNT_INACTIVE', 'Your account is inactive.'],
    [500, 'INTERNAL_ERROR', 'Something went wrong.'],
  ])('keeps the cached full projection when its refetch answers %i %s, a code that is not FORBIDDEN or NOT_FOUND', async (status, code, message) => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3, { timeline: [] }), 'full');
    tab.fake.on('GET', '/api/evaluations/EV-7001', replyError(status, code, message));

    await emitChange(stream, 43, [{ collection: 'evaluations', id: 'EV-7001', version: 4, op: 'updated' }]);
    await settleAll();

    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'full')?.version).toBe(3);
  });
});

describe('resync and session events', () => {
  // @spec DATA-LIVE-021
  it('drops the cache and runs the bootstrap again on resync', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    expect(tab.fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);

    stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    await flush();

    expect(tab.fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    expect(tab.boot.getSnapshot().state).toBe('ready');
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
  });

  // @spec DATA-LIVE-021, DATA-LIVE-035
  it('treats a fallback poll answering { resync: true } as a resync', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    tab.fake.on('GET', '/api/changes', reply(200, { data: { resync: true, reason: 'buffer_exceeded' } }));

    stream.drop();
    await vi.advanceTimersByTimeAsync(61_000);
    await flush();

    expect(tab.fake.requestsTo('GET', '/api/changes')).toHaveLength(1);
    expect(tab.fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
  });

  // @spec DATA-LIVE-022
  it('marks each pending intent failed and not retryable after resync with epoch_changed, and never resends it with its old key', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.fake.on('POST', MARK_READ_PATH, networkError());
    tab.fake.on('GET', '/api/bootstrap', reply(200, bootstrapWith((copy) => {
      copy.data.storeEpoch = NEW_EPOCH;
      copy.meta.storeEpoch = NEW_EPOCH;
    })));
    const intent = tab.boot.intents.submit({ action: 'markRead', path: MARK_READ_PATH, body: { baseVersion: 2 } });
    track(intent.promise);
    await flush();
    expect(tab.boot.intents.get(intent.key).state).toBe('failed');

    stream.emit('resync', resyncEvent('epoch_changed', { storeEpoch: NEW_EPOCH, storeRev: 3 }));
    await flush();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await flush();

    expect(tab.boot.intents.get(intent.key)).toMatchObject({
      state: 'failed',
      failure: { retryable: false, message: EPOCH_CHANGED_MESSAGE },
    });
    expect(tab.fake.requestsTo('POST', MARK_READ_PATH), 'no automatic resend').toHaveLength(1);

    // Resending is a new intent: nothing goes out under the old key.
    tab.fake.on('POST', MARK_READ_PATH, reply(200, { data: { id: NOTIF_ID, version: 3 }, effects: { created: [], changed: [] }, meta: { storeEpoch: NEW_EPOCH, storeRev: 4, auditEventIds: [], idempotentReplay: false } }));
    try {
      track(tab.boot.intents.retry(intent.key)?.promise);
    } catch {
      // a refused retry sends nothing, which also keeps the old key unused
    }
    await flush();
    const keys = tab.fake.requestsTo('POST', MARK_READ_PATH).map((r) => r.headers['idempotency-key']);
    expect(keys[0]).toBe(intent.key);
    expect(keys.slice(1).every((key) => key !== intent.key)).toBe(true);
  });

  // @spec DATA-LIVE-026
  it.each(['role_changed', 'programs_changed'])('purges the cache and runs the bootstrap again on a session event with reason %s', async (reason) => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');

    stream.emit('session', { reason });
    await flush();

    expect(tab.fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    expect(tab.boot.getSnapshot().state).toBe('ready');
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
  });

  // @spec DATA-LIVE-027
  it('clears the cache and returns to the sign-in screen on a session event with reason signed_out', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');

    stream.emit('session', { reason: 'signed_out' });
    await flush();

    expect(tab.boot.getSnapshot().state).toBe('signed_out');
    expect(tab.boot.getSnapshot().user).toBeNull();
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
    expect(tab.sources.live()).toHaveLength(0);
  });

  // @spec DATA-LIVE-037
  it('on a deactivated session event discards the cache and pending intents at once and returns to sign-in without sending anything', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    tab.fake.on('POST', MARK_READ_PATH, networkError());
    const intent = tab.boot.intents.submit({ action: 'markRead', path: MARK_READ_PATH, body: { baseVersion: 2 } });
    track(intent.promise);
    await flush();
    const sentBefore = tab.fake.requests.length;

    stream.emit('session', { reason: 'deactivated' });
    await flush();

    expect(tab.boot.getSnapshot().state).toBe('signed_out');
    expect(tab.boot.getSnapshot().user).toBeNull();
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
    expect(tab.boot.intents.get(intent.key)).toBeUndefined();
    // At once: no logout, no session check, no other request before the sign-in screen.
    expect(tab.fake.paths().slice(sentBefore).filter((p) => p !== 'GET /api/public/branding' && p !== 'GET /api/auth/config')).toEqual([]);
  });
});

describe('stream failures', () => {
  // @spec IAM-CLIENT-008
  it('checks GET /api/auth/me when the stream fails and shows the browser-switched state when another user answers', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    const checks = tab.fake.requestsTo('GET', '/api/auth/me').length;
    tab.fake.on('GET', '/api/auth/me', reply(200, AUTH_ME_QA_LEAD));

    stream.drop();
    await flush();

    expect(tab.fake.requestsTo('GET', '/api/auth/me')).toHaveLength(checks + 1);
    expect(tab.boot.getSnapshot().userSwitched).toMatchObject({ id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead' });
  });

  // @spec IAM-CLIENT-008
  it('stays as it is when the session check after a stream failure answers the same user', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    const checks = tab.fake.requestsTo('GET', '/api/auth/me').length;

    stream.refuse();
    await flush();

    expect(tab.fake.requestsTo('GET', '/api/auth/me')).toHaveLength(checks + 1);
    expect(tab.boot.getSnapshot().userSwitched).toBeNull();
    expect(tab.boot.getSnapshot().state).toBe('ready');
  });

  // @spec DATA-LIVE-035
  it('polls GET /api/changes every 60 s once the stream has been down for more than 60 s, until it reconnects', async () => {
    const tab = await openTab('A');
    const stream = await openStream(tab);
    await emitChange(stream, 43, []);

    stream.drop();
    await flush();
    await vi.advanceTimersByTimeAsync(59_000);
    await flush();
    expect(tab.fake.requestsTo('GET', '/api/changes'), 'not before 60 s down').toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2_000);
    await flush();
    const first = tab.fake.requestsTo('GET', '/api/changes');
    expect(first).toHaveLength(1);
    const query = new URLSearchParams(first[0].query);
    expect(query.get('epoch')).toBe(STORE_EPOCH);
    expect(query.get('sinceRev')).toBe('43');

    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(tab.fake.requestsTo('GET', '/api/changes')).toHaveLength(2);

    // The browser's own retry reconnects the stream: polling stops.
    stream.open();
    await flush();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await flush();
    expect(tab.fake.requestsTo('GET', '/api/changes')).toHaveLength(2);
  });
});

describe('in the App, on the page\'s own browser APIs', { timeout: 20000 }, () => {
  let globals;

  function liveFlow(fake, authMe = AUTH_ME_QAS) {
    scriptSignedInFlow(fake, {
      authMe,
      bootstrap: reply(200, bootstrapWith((copy) => {
        copy.data.appVersion = APP_VERSION;
      })),
    });
    fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
    scriptLiveRoutes(fake);
    return fake;
  }

  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    globals?.restore();
    globals = undefined;
    resetAppGlobals();
  });

  // @spec IAM-CLIENT-030, DATA-LIVE-029, DATA-LIVE-031
  it('elects the leader with navigator.locks and rebroadcasts on the page BroadcastChannel', async () => {
    const lockTab = registry.managerFor('page');
    globals = installLiveGlobals({ locks: lockTab });
    const appHub = createBroadcastHub();
    await renderApp({ fake: liveFlow(createFakeApi()), hash: '#/work', hub: appHub });

    await waitFor(() => expect(registry.holderOf(sseLockName(QAS_ID))).toBe('page'));
    await waitFor(() => expect(globals.sources.instances).toHaveLength(1));
    expect(eventSourceTarget(globals.sources.latest()).query.get('expectedUserId')).toBe(QAS_ID);

    globals.sources.latest().open();
    globals.sources.latest().emit('heartbeat', heartbeatEvent('2026-10-08T16:00:00.000Z'));
    await waitFor(() => expect(appHub.posted.some((m) => m.name === eventsChannelName(QAS_ID))).toBe(true));
  });

  // @spec DATA-LIVE-037
  it('shows the sign-in screen stating that access was revoked after a deactivated session event', async () => {
    globals = installLiveGlobals({ locks: registry.managerFor('page') });
    await renderApp({ fake: liveFlow(createFakeApi()), hash: '#/work' });
    await waitFor(() => expect(globals.sources.instances).toHaveLength(1));
    globals.sources.latest().open();

    globals.sources.latest().emit('session', { reason: 'deactivated' });

    expect(await screen.findByText(/Your account was deactivated/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    // The shell is gone: the sign-in screen holds the one main region (UI-DS-A11Y-024) and no sidebar.
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main')).toContainElement(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull();
  });
});
