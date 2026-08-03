// Unit tests for the dirty-record hold and the version gate of the client
// cache, src/data/cache.js (sub-slice 4a, area A6), and for the conflict state
// of a held record after re-authentication in src/data/boot.js.
//
// Staged under tests/_pending/unit/data/; the 4a pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Live Updates: "Any received copy of a record (a read, an action response,
// or error.details.latest) under the cached storeEpoch replaces the cached copy
// only when its version is not lower than the cached one"; "A record open in a
// dirty editing form ... is never replaced under the user's typing: the data
// layer keeps the form's copy, marks it changedRemotely"; Boot and load
// lifecycle, Re-authentication: "a record whose version moved shows the
// conflict state"), the scoring-form design (Conflicts: "Only a dirty form
// freezes its record") and decision G67 in docs/research/slice4/decisions-4.md
// (the cache's holdRecord(key) and releaseRecord(key) with the changedRemotely
// mark).
//
// Module contract under test (G67, plan notes for 4a A6):
//   cache.holdRecord(key) / cache.releaseRecord(key): `key` is the record's
//     read path, '/api/evaluations/EV-1034', the same string as its read
//     query key. A dirty form holds its record (the unsaved-changes registry
//     calls these; the tests here hold by hand, no registry). While held, a
//     newer copy of the record is not applied: the query view of that key and
//     the record cache keep the form's copy.
//   cache.changedRemotely(key) -> the newer copy that was withheld while the
//     record was held (the newest one), or null. Setting the mark notifies the
//     cache's subscribers, so React readers re-render; a copy that replaces
//     the cached one clears it.
//   A read of a record (fetchQuery of its read path, body { data: record,
//     meta: { storeEpoch, storeRev } }) is a received copy: it lands in the
//     record cache as the 'full' shape of the collection the path names
//     ('/api/evaluations/EV-1034' -> collection 'evaluations', id 'EV-1034'),
//     and under the same storeEpoch it replaces the cached copy (query view and
//     record) only when its version is greater than or equal to the cached one.
//   Action responses and error.details.latest reach the cache through
//     cache.upsert(collection, record, 'full') (the intents module of area A5
//     hands them over), so the upsert path stands for them here.
//
// A copy under a storeEpoch other than the boot's is neither compared nor
// stored, and the boot refreshes (DATA-LOAD-030, DATA-LOAD-017; data-platform
// design, Live Updates and the Decisions row "Another epoch outside Ready").
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name and ID is fictional.

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApiClient } from '../../../src/data/api.js';
import { createBoot } from '../../../src/data/boot.js';
import { createCache, useQuery, useRecord } from '../../../src/data/cache.js';
import {
  AUTH_ME_QAS,
  BOOTSTRAP,
  createFakeApi,
  deferred,
  flush,
  reply,
  replyError,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import { createFakeEventSources, liveBootOptions, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const RECORD_KEY = '/api/evaluations/EV-1034';
const PASSWORD = 'QasTest2026!';

function evaluation(version, extra = {}) {
  return { id: 'EV-1034', version, status: 'draft', programCode: 'HAVEN', careNavigatorName: 'Test CN One', ...extra };
}

function readBody(record, storeRev = 42) {
  return { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev } };
}

const BASE = evaluation(3, { content: { notes: 'Base notes' } });
const NEWER = evaluation(4, { content: { notes: 'Changed by Test QA Lead' }, updatedAtIso: '2026-10-08T16:05:00.000Z' });
const NEWEST = evaluation(5, { content: { notes: 'Changed again' }, updatedAtIso: '2026-10-08T16:07:00.000Z' });

let fake;
let cache;
let boot;

/** A cache over the api client with EV-1034 at version 3, read through a mounted useQuery. */
async function cacheWithRecordOpen() {
  cache = createCache({ api: createApiClient({ fetch: fake.fetch }) });
  fake.on('GET', RECORD_KEY, reply(200, readBody(BASE)));
  const view = renderHook(() => useQuery(cache, RECORD_KEY));
  await act(async () => {
    await flush();
  });
  expect(view.result.current.data).toEqual(BASE);
  return view;
}

async function settle() {
  await act(async () => {
    await flush();
  });
}

beforeEach(() => {
  useBootClock();
  fake = createFakeApi();
});

afterEach(() => {
  boot?.dispose();
  boot = undefined;
  vi.useRealTimers();
});

describe('a record held by a dirty form', () => {
  // @spec DATA-LIVE-025, DATA-LOAD-030
  it('keeps the form copy when a read brings a newer version, and marks the record changedRemotely with that version', async () => {
    const view = await cacheWithRecordOpen();
    const record = renderHook(() => useRecord(cache, 'evaluations', 'EV-1034', 'full'));
    expect(record.result.current).toEqual(BASE);
    cache.holdRecord(RECORD_KEY);
    expect(cache.changedRemotely(RECORD_KEY)).toBeNull();

    // A live change ref makes the page re-read the record; the server has version 4.
    fake.on('GET', RECORD_KEY, reply(200, readBody(NEWER, 43)));
    const read = track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();

    expect(read.status).toBe('fulfilled');
    expect(fake.requestsTo('GET', RECORD_KEY)).toHaveLength(2);
    expect(view.result.current.data).toEqual(BASE);
    expect(record.result.current).toEqual(BASE);
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(cache.changedRemotely(RECORD_KEY)).toEqual(NEWER);
  });

  // @spec DATA-LIVE-025, DATA-LOAD-030
  it('keeps the form copy when an action response or error.details.latest brings a newer version, marks it and notifies subscribers', async () => {
    await cacheWithRecordOpen();
    cache.holdRecord(RECORD_KEY);
    const listener = vi.fn();
    cache.subscribe(listener);

    act(() => cache.upsert('evaluations', NEWER, 'full'));

    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(cache.changedRemotely(RECORD_KEY)).toEqual(NEWER);
    expect(listener).toHaveBeenCalled();

    // A still newer copy moves the mark to the newest version; the form copy stays.
    act(() => cache.upsert('evaluations', NEWEST, 'full'));
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(cache.changedRemotely(RECORD_KEY)).toEqual(NEWEST);

    // An older copy arriving late changes neither the copy nor the mark.
    act(() => cache.upsert('evaluations', NEWER, 'full'));
    expect(cache.changedRemotely(RECORD_KEY)).toEqual(NEWEST);
  });

  // @spec DATA-LIVE-025
  it('replaces a record no form holds, without a mark, and holds only the record named', async () => {
    const view = await cacheWithRecordOpen();
    cache.holdRecord('/api/evaluations/EV-2001');

    fake.on('GET', RECORD_KEY, reply(200, readBody(NEWER, 43)));
    track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();

    expect(view.result.current.data).toEqual(NEWER);
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWER);
    expect(cache.changedRemotely(RECORD_KEY)).toBeNull();
  });

  // @spec DATA-LIVE-025
  it('applies newer copies again once the form releases the record, and clears the mark when one replaces the cached copy', async () => {
    const view = await cacheWithRecordOpen();
    cache.holdRecord(RECORD_KEY);
    act(() => cache.upsert('evaluations', NEWER, 'full'));
    expect(cache.changedRemotely(RECORD_KEY)).toEqual(NEWER);

    cache.releaseRecord(RECORD_KEY);
    fake.on('GET', RECORD_KEY, reply(200, readBody(NEWEST, 44)));
    track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();

    expect(view.result.current.data).toEqual(NEWEST);
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWEST);
    expect(cache.changedRemotely(RECORD_KEY)).toBeNull();
  });
});

describe('the version gate on every received copy under the same storeEpoch', () => {
  // @spec DATA-LOAD-030
  it('stores a record read in the record cache, so a late action response with a lower version does not replace it', async () => {
    const view = await cacheWithRecordOpen();
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);

    fake.on('GET', RECORD_KEY, reply(200, readBody(NEWEST, 44)));
    track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWEST);

    act(() => cache.upsert('evaluations', NEWER, 'full'));
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWEST);
    expect(view.result.current.data).toEqual(NEWEST);
  });

  // @spec DATA-LOAD-030
  it('never lets a slow read answering a lower version overwrite a newer copy, and replaces on an equal version', async () => {
    const view = await cacheWithRecordOpen();
    const slow = deferred();
    const equal = evaluation(5, { content: { notes: 'Changed again' }, updatedAtIso: '2026-10-08T16:07:00.000Z', assignedQasName: 'Test QAS' });
    fake.on('GET', RECORD_KEY, slow, reply(200, readBody(NEWEST, 44)), reply(200, readBody(equal, 44)));

    const first = track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();
    const second = track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();
    expect(second.status).toBe('fulfilled');
    expect(view.result.current.data).toEqual(NEWEST);

    // The first read answers last, with version 4, under the same storeEpoch.
    slow.release(reply(200, readBody(NEWER, 43)));
    await settle();
    expect(first.status).toBe('fulfilled');
    expect(view.result.current.data).toEqual(NEWEST);
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWEST);

    // A copy at the cached version replaces it (greater than or equal).
    track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();
    expect(view.result.current.data).toEqual(equal);
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(equal);
  });
});

describe('a held record after re-authentication', () => {
  /** A signed-in QAS boot at ready with EV-1034 (version 3) open in a held form, then expired. */
  async function expiredWithHeldRecord() {
    scriptLiveRoutes(scriptSignedInQas(fake));
    boot = createBoot(liveBootOptions({ fake, sources: createFakeEventSources() }));
    track(boot.start());
    await settle();
    expect(boot.getSnapshot().state).toBe('ready');

    fake.on('GET', RECORD_KEY, reply(200, readBody(BASE)));
    const view = renderHook(() => useQuery(boot.cache, RECORD_KEY));
    await settle();
    expect(view.result.current.data).toEqual(BASE);
    boot.cache.holdRecord(RECORD_KEY);

    fake.on('GET', '/api/evaluations', replyError(401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again to continue.', { reason: 'expired' }));
    track(boot.get('/api/evaluations?status=draft'));
    await settle();
    expect(boot.getSnapshot().state).toBe('session_expired');
    return view;
  }

  // @spec DATA-LOAD-011
  it('puts the record in the conflict state when the re-fetch shows its version moved: the form copy stays and the moved version is marked', async () => {
    const view = await expiredWithHeldRecord();
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
      .on('GET', RECORD_KEY, reply(200, readBody(NEWEST, 44)));

    track(boot.reauthenticate(PASSWORD));
    await settle();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(fake.requestsTo('GET', RECORD_KEY)).toHaveLength(2);
    expect(view.result.current.data).toEqual(BASE);
    expect(boot.cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(boot.cache.changedRemotely(RECORD_KEY)).toEqual(NEWEST);
  });

  // @spec DATA-LOAD-011
  it('leaves the record out of the conflict state when the re-fetch shows the same version', async () => {
    const view = await expiredWithHeldRecord();
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
      .on('GET', RECORD_KEY, reply(200, readBody(BASE, 44)));

    track(boot.reauthenticate(PASSWORD));
    await settle();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(fake.requestsTo('GET', RECORD_KEY)).toHaveLength(2);
    expect(view.result.current.data).toEqual(BASE);
    expect(boot.cache.changedRemotely(RECORD_KEY)).toBeNull();
  });
});

// Contract "C: cache hold, version gate and sign-out": the form's own action
// response and the release of a held record.
describe('the form copy around its own saves', () => {
  // @spec DATA-LIVE-025
  it("withholds the form's own action response without a changed mark, and applies the newest withheld copy on release", async () => {
    const view = await cacheWithRecordOpen();
    cache.holdRecord(RECORD_KEY);

    act(() => cache.upsert('evaluations', NEWER, 'full', { own: true }));
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(cache.changedRemotely(RECORD_KEY)).toBeNull();

    // The form saved and is clean again: the record shows the latest copy.
    act(() => cache.releaseRecord(RECORD_KEY));
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWER);
    expect(view.result.current.data).toEqual(NEWER);
    expect(cache.heldKeys()).toEqual([]);
  });

  // @spec DATA-LIVE-025
  it('keeps a hold, its copy and its mark in the cache that replaces this one', async () => {
    await cacheWithRecordOpen();
    cache.holdRecord(RECORD_KEY);
    act(() => cache.upsert('evaluations', NEWER, 'full'));

    const next = createCache({ api: createApiClient({ fetch: fake.fetch }), holds: cache.holdsState() });
    expect(next.heldKeys()).toEqual([RECORD_KEY]);
    expect(next.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(next.changedRemotely(RECORD_KEY)).toEqual(NEWER);

    fake.on('GET', RECORD_KEY, reply(200, readBody(NEWEST, 44)));
    track(next.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();
    expect(next.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(next.changedRemotely(RECORD_KEY)).toEqual(NEWEST);
  });
});

// The intents module hands every action answer to the cache: the form's own
// answer is withheld without a mark, error.details.latest is marked.
describe('intent answers for a held record in a booted tab', () => {
  const UPDATE_PATH = '/api/evaluations/EV-1034/actions/update';
  const UPDATE_BODY = Object.freeze({ baseVersion: 3, content: { overallComment: 'Fictional comment.' } });
  const EV_REF = Object.freeze({ collection: 'evaluations', id: 'EV-1034' });

  /** A ready QAS boot with EV-1034 at version 3 open and held. */
  async function heldInBoot() {
    scriptLiveRoutes(scriptSignedInQas(fake));
    boot = createBoot(liveBootOptions({ fake, sources: createFakeEventSources() }));
    track(boot.start());
    await settle();
    expect(boot.getSnapshot().state).toBe('ready');
    fake.on('GET', RECORD_KEY, reply(200, readBody(BASE)));
    const view = renderHook(() => useQuery(boot.cache, RECORD_KEY));
    await settle();
    expect(view.result.current.data).toEqual(BASE);
    boot.cache.holdRecord(RECORD_KEY);
    return view;
  }

  // @spec DATA-LIVE-025
  it("withholds the answer to this tab's own update without a changed mark, and shows it once the form releases the record", async () => {
    const view = await heldInBoot();
    fake.on('POST', UPDATE_PATH, reply(200, { data: NEWER, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } }));

    const sent = track(boot.intents.submit({ action: 'update', path: UPDATE_PATH, body: UPDATE_BODY, entityRef: EV_REF }).promise);
    await settle();

    expect(sent.status).toBe('fulfilled');
    expect(boot.cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(view.result.current.data).toEqual(BASE);
    expect(boot.cache.changedRemotely(RECORD_KEY)).toBeNull();

    act(() => boot.cache.releaseRecord(RECORD_KEY));
    expect(boot.cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWER);
    expect(view.result.current.data).toEqual(NEWER);
  });

  // @spec DATA-LIVE-025
  it('marks the record changedRemotely with error.details.latest of a 409 STALE_VERSION, keeping the form copy', async () => {
    await heldInBoot();
    fake.on('POST', UPDATE_PATH, replyError(409, 'STALE_VERSION', 'This record changed since you opened it.', { latest: NEWEST }));

    const sent = track(boot.intents.submit({ action: 'update', path: UPDATE_PATH, body: UPDATE_BODY, entityRef: EV_REF }).promise);
    await settle();

    expect(sent.status).toBe('rejected');
    expect(boot.cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(BASE);
    expect(boot.cache.changedRemotely(RECORD_KEY)).toEqual(NEWEST);
  });
});

describe('a copy under another storeEpoch', () => {
  const OTHER_EPOCH = '01JB9X0000NEWEPOCH00000000';
  const otherEpochBody = (record) => ({ data: record, meta: { storeEpoch: OTHER_EPOCH, storeRev: 2 } });
  const OTHER_BOOTSTRAP = { ...BOOTSTRAP, data: { ...BOOTSTRAP.data, storeEpoch: OTHER_EPOCH, storeRev: 2 }, meta: { ...BOOTSTRAP.meta, storeEpoch: OTHER_EPOCH, storeRev: 2 } };

  // @spec DATA-LOAD-030
  it('is neither compared with the cached version nor stored, from a read or an upsert', async () => {
    cache = createCache({ api: createApiClient({ fetch: fake.fetch }), storeEpoch: () => STORE_EPOCH });
    fake.on('GET', RECORD_KEY, reply(200, readBody(NEWEST)));
    const view = renderHook(() => useQuery(cache, RECORD_KEY));
    await settle();
    expect(view.result.current.data).toEqual(NEWEST);

    // Version 9 under another epoch: a version the same-epoch gate would let through.
    const replaced = evaluation(9, { content: { notes: 'Copy from a replaced store' } });
    fake.on('GET', RECORD_KEY, reply(200, otherEpochBody(replaced)));
    const read = track(cache.fetchQuery(RECORD_KEY, { fresh: true }));
    await settle();

    expect(read.status).toBe('fulfilled');
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWEST);
    expect(view.result.current.data).toEqual(NEWEST);
    expect(view.result.current.status.state).toBe('loaded');

    act(() => cache.upsert('evaluations', replaced, 'full', { own: true, storeEpoch: OTHER_EPOCH }));
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWEST);
    act(() => cache.upsert('evaluations', replaced, 'full', { storeEpoch: STORE_EPOCH }));
    expect(cache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(replaced);
  });

  // @spec DATA-LOAD-030, DATA-LOAD-017
  it('met by the re-fetch of a re-authentication, leads to a refresh on reaching Ready instead of a cross-epoch comparison', async () => {
    scriptLiveRoutes(scriptSignedInQas(fake));
    boot = createBoot(liveBootOptions({ fake, sources: createFakeEventSources() }));
    track(boot.start());
    await settle();
    fake.on('GET', RECORD_KEY, reply(200, readBody(NEWEST)));
    renderHook(() => useQuery(boot.cache, RECORD_KEY));
    await settle();
    boot.cache.holdRecord(RECORD_KEY);
    fake.on('GET', '/api/evaluations', replyError(401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again to continue.', { reason: 'expired' }));
    track(boot.get('/api/evaluations?status=draft'));
    await settle();
    expect(boot.getSnapshot().state).toBe('session_expired');
    const expiredCache = boot.cache;

    const restored = evaluation(2, { content: { notes: 'Restored copy' } });
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
      .on('GET', RECORD_KEY, reply(200, otherEpochBody(restored)))
      .on('GET', '/api/bootstrap', reply(200, OTHER_BOOTSTRAP));
    track(boot.reauthenticate(PASSWORD));
    await settle();

    // The held copy was neither replaced nor marked across epochs; the boot refreshed into the new epoch.
    expect(expiredCache.getRecord('evaluations', 'EV-1034', 'full')).toEqual(NEWEST);
    expect(expiredCache.changedRemotely(RECORD_KEY)).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().bootstrap.storeEpoch).toBe(OTHER_EPOCH);
    expect(boot.cache.heldKeys()).toEqual([RECORD_KEY]);
  });
});
