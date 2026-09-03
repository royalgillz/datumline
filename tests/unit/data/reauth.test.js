// Unit tests for re-authentication in the client boot, src/data/boot.js
// (sub-slice 3b, area B3): SessionExpired, Revalidating and the 401 branches
// by details.reason, at the data-layer level.
//
// Staged under tests/_pending/unit/data/; the 3b pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Client Data Layer, Boot and load lifecycle: "Ready --> SessionExpired: 401
// with reason missing or expired", "SessionExpired --> Revalidating:
// re-authenticated", "Revalidating --> Ready: same userId; edited records
// re-fetched", "Revalidating --> Booting: different userId; cache and intents
// dropped", and the Re-authentication rule), the identity-access design
// (Client behavior: the 401 branches, and the stream reconnect that "meets 401
// UNAUTHENTICATED, the data layer calls GET /api/auth/me"), and decision G35
// in docs/research/slice3/decisions-3.md (boot states session_expired,
// revalidating and refreshing; reauthenticate(password), allowed only in
// session_expired).
//
// Module contract under test:
//   createBoot(options) as in slice 2, plus
//     boot.reauthenticate(password): only in session_expired; sends
//       POST /api/auth/login { email: <the held user's email>, password },
//       enters revalidating, then lets GET /api/auth/me decide;
//     boot.cache: the boot's client cache (createCache of src/data/cache.js
//       over the boot), which the first boot fills with the 'myWork' query;
//     snapshot.state adds 'session_expired' and 'revalidating';
//     snapshot.failure holds the 401's message while session_expired, for the
//       re-authentication dialog.
//   A record open on screen is a record query key (the API path of one record,
//   '/api/evaluations/EV-1034', as cache.js reads it) with a mounted
//   useQuery(boot.cache, key). Slice 3 opens no form, so the records open for
//   editing are these record views (decision G6: the registered-form halves of
//   DATA-LOAD-009 to 012 close in slice 4).
//   The live client (src/data/live.js) opens the stream with the global
//   EventSource (also offered as options.EventSource); jsdom has no Web Locks,
//   so the tab holds one stream of its own.
//
// The idle_expired branch of IAM-CLIENT-011 and 012 is covered under 'the idle timeout' below
// (decision G45, deferred with IAM-IDLE-013); the dialog and the page under it
// (tests/unit/shell/ReauthDialog.test.jsx).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name, email and ID is fictional.

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../src/data/api.js';
import { createBoot } from '../../../src/data/boot.js';
import { useQuery } from '../../../src/data/cache.js';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  bootOptions,
  bootstrapWith,
  createBroadcastHub,
  createFakeApi,
  deferred,
  expectedUserOf,
  flush,
  networkError,
  QA_LEAD_ID,
  QAS_ID,
  reply,
  replyError,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  trackSnapshots,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';

const RECORD_KEY = '/api/evaluations/EV-1034';
const PASSWORD = 'QasTest2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const MISSING_MESSAGE = 'Sign in to continue.';
const DEACTIVATED_MESSAGE = 'Your account was deactivated.';
const IDEMPOTENCY_KEY = '9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f';
const MARK_READ_PATH = '/api/notifications/NOTIF-01JA4M3Z8K0000000000000001/actions/markRead';

const MY_WORK_BODY = Object.freeze({
  data: { items: [{ id: 'WI-1', entity: { type: 'evaluation', id: 'EV-1034' } }] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
});

const BOOTSTRAP_QA_LEAD = bootstrapWith((copy) => {
  copy.data.user = structuredClone(AUTH_ME_QA_LEAD.data.user);
  copy.data.users = [{ id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] }];
});

function evaluation(version, extra = {}) {
  return { id: 'EV-1034', version, status: 'submitted', programCode: 'HAVEN', careNavigatorName: 'Test CN One', ...extra };
}

function readBody(record, storeRev = 42) {
  return { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev } };
}

function unauthenticated(reason, message = reason === 'missing' ? MISSING_MESSAGE : EXPIRED_MESSAGE) {
  return replyError(401, 'UNAUTHENTICATED', message, { reason });
}

/**
 * A minimal EventSource double: records each stream the client opens and lets
 * the test end it the way a browser ends a reconnect that met a non-200
 * answer (readyState CLOSED, then an `error` event).
 */
class FakeEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances = [];

  constructor(url, init = {}) {
    this.url = String(url);
    this.withCredentials = Boolean(init.withCredentials);
    this.readyState = FakeEventSource.CONNECTING;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.listeners = new Map();
    FakeEventSource.instances.push(this);
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  emit(type, fields = {}) {
    const event = { type, ...fields };
    this[`on${type}`]?.(event);
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  open() {
    this.readyState = FakeEventSource.OPEN;
    this.emit('open');
  }

  /** The browser's reconnect met a non-200 answer: the stream is closed for good. */
  failReconnect() {
    this.readyState = FakeEventSource.CLOSED;
    this.emit('error');
  }
}
Object.assign(FakeEventSource.prototype, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });

let fake;
let boot;

/** A signed-in QAS boot at ready, with the myWork query answered and the stream stubbed. */
async function readyBoot({ authMe } = {}) {
  scriptSignedInQas(fake);
  fake.on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY));
  if (authMe) fake.on('GET', '/api/auth/me', ...authMe);
  boot = createBoot({ ...bootOptions({ fake }), EventSource: FakeEventSource });
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state).toBe('ready');
  return boot;
}

/** Mount a view of the record EV-1034 (version 3) through the boot's cache, as a record page does. */
async function openRecordView() {
  fake.on('GET', RECORD_KEY, reply(200, readBody(evaluation(3))));
  const view = renderHook(() => useQuery(boot.cache, RECORD_KEY));
  await act(async () => {
    track(boot.cache.fetchQuery(RECORD_KEY));
    await flush();
  });
  expect(view.result.current.data).toEqual(evaluation(3));
  return view;
}

/** Make the next read answer 401 with `reason`, while ready. */
async function expireWith(reason, message) {
  fake.on('GET', '/api/evaluations', unauthenticated(reason, message));
  const outcome = track(boot.get('/api/evaluations?status=draft'));
  await act(async () => {
    await flush();
  });
  return outcome;
}

async function settle() {
  await act(async () => {
    await flush();
  });
}

function streamOf() {
  return FakeEventSource.instances.find((source) => new URL(source.url, 'http://localhost:5174').pathname === '/api/events');
}

beforeEach(() => {
  useBootClock();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  fake = createFakeApi();
});

afterEach(() => {
  boot?.dispose?.();
  boot = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a 401 while ready', () => {
  // @spec DATA-LOAD-006, DATA-STATUS-015, IAM-CLIENT-011, UI-NAV-BOOT-019
  it.each([
    ['expired', EXPIRED_MESSAGE],
    ['missing', MISSING_MESSAGE],
  ])('with reason %s enters session_expired with the server message, keeping the user and the loaded data', async (reason, message) => {
    await readyBoot();
    const myWork = renderHook(() => useQuery(boot.cache, 'myWork'));
    expect(myWork.result.current.data).toEqual(MY_WORK_BODY.data);
    const seen = trackSnapshots(boot);

    const outcome = await expireWith(reason, message);

    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(outcome.reason.code).toBe('UNAUTHENTICATED');
    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('session_expired');
    expect(seen.states()).toEqual(['ready', 'session_expired']);
    expect(snapshot.user).toEqual(AUTH_ME_QAS.data.user);
    expect(snapshot.failure).toMatchObject({ code: 'UNAUTHENTICATED', status: 401, message });
    expect(myWork.result.current.data).toEqual(MY_WORK_BODY.data);
    // Nothing is sent to find out more: the dialog waits for the user.
    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(1);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
  });

  // @spec IAM-CLIENT-011
  it('with reason deactivated clears the user and every loaded entry at once and enters signed_out, with no re-authentication', async () => {
    await readyBoot();
    await openRecordView();
    const seen = trackSnapshots(boot);

    await expireWith('deactivated', DEACTIVATED_MESSAGE);

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(seen.states()).not.toContain('session_expired');
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(boot.cache.queryStatus(RECORD_KEY)?.lastLoadedAtIso ?? null).toBeNull();
    expect(boot.cache.queryStatus('myWork')?.lastLoadedAtIso ?? null).toBeNull();
    const outcome = track(boot.reauthenticate(PASSWORD));
    await settle();
    expect(outcome.status).toBe('rejected');
    expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(0);
  });
});

describe('the live stream reconnect meets 401', () => {
  // @spec IAM-CLIENT-012
  it('calls GET /api/auth/me and, on its 401 expired, enters session_expired', async () => {
    await readyBoot();
    const stream = streamOf();
    expect(stream, 'the ready client opened GET /api/events').toBeDefined();
    stream.open();
    await settle();
    fake.on('GET', '/api/auth/me', unauthenticated('expired'));

    stream.failReconnect();
    await settle();

    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(2);
    expect(boot.getSnapshot().state).toBe('session_expired');
    expect(boot.getSnapshot().failure).toMatchObject({ status: 401, message: EXPIRED_MESSAGE });
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);
  });

  // @spec IAM-CLIENT-012
  it('calls GET /api/auth/me and, on its 401 deactivated, clears everything and enters signed_out', async () => {
    await readyBoot();
    const stream = streamOf();
    expect(stream).toBeDefined();
    stream.open();
    await settle();
    fake.on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', DEACTIVATED_MESSAGE, { reason: 'deactivated' }));

    stream.failReconnect();
    await settle();

    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(2);
    expect(boot.getSnapshot()).toMatchObject({ state: 'signed_out', user: null, bootstrap: null });
    expect(boot.cache.queryStatus('myWork')?.lastLoadedAtIso ?? null).toBeNull();
  });
});

describe('reauthenticate', () => {
  // @spec DATA-LOAD-007, DATA-LOAD-008, UI-NAV-BOOT-021
  it('sends the held email with the password, enters revalidating, and waits for GET /api/auth/me to decide', async () => {
    await readyBoot();
    await expireWith('expired');
    const meGate = deferred();
    fake.on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS)).on('GET', '/api/auth/me', meGate);

    const outcome = track(boot.reauthenticate(PASSWORD));
    await settle();

    const [login] = fake.requestsTo('POST', '/api/auth/login');
    expect(login.body).toEqual({ email: AUTH_ME_QAS.data.user.email, password: PASSWORD });
    expect(boot.getSnapshot().state).toBe('revalidating');
    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(2);
    expect(fake.paths().lastIndexOf('GET /api/auth/me')).toBeGreaterThan(fake.paths().indexOf('POST /api/auth/login'));

    // The login answer alone decides nothing: the state holds until auth/me answers.
    await settle();
    expect(boot.getSnapshot().state).toBe('revalidating');
    expect(outcome.status).toBe('pending');

    meGate.release(reply(200, AUTH_ME_QAS));
    await settle();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(outcome.status).toBe('fulfilled');
  });

  // @spec DATA-LOAD-035
  it('carries no bootstrap in session_expired, revalidating or store_unavailable, and the bootstrap again once ready', async () => {
    await readyBoot();
    expect(boot.getSnapshot().bootstrap).not.toBeNull();

    await expireWith('expired');
    expect(boot.getSnapshot().state).toBe('session_expired');
    expect(boot.getSnapshot().bootstrap).toBeNull();

    const meGate = deferred();
    fake.on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS)).on('GET', '/api/auth/me', meGate);
    track(boot.reauthenticate(PASSWORD));
    await settle();
    expect(boot.getSnapshot().state).toBe('revalidating');
    expect(boot.getSnapshot().bootstrap).toBeNull();

    meGate.release(reply(200, AUTH_ME_QAS));
    await settle();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().bootstrap).not.toBeNull();

    fake.on('GET', '/api/evaluations', replyError(503, 'STORE_UNAVAILABLE', 'The data store could not be loaded.'));
    track(boot.get('/api/evaluations?status=draft'));
    await settle();
    expect(boot.getSnapshot().state).toBe('store_unavailable');
    expect(boot.getSnapshot().bootstrap).toBeNull();
  });

  // @spec DATA-LOAD-007
  it('is refused outside session_expired and sends nothing', async () => {
    await readyBoot();
    const outcome = track(boot.reauthenticate(PASSWORD));
    await settle();
    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(0);
    expect(boot.getSnapshot().state).toBe('ready');
  });

  // @spec DATA-LOAD-007
  it('stays in session_expired and rejects with the server error when the password is wrong', async () => {
    await readyBoot();
    await expireWith('expired');
    fake.on('POST', '/api/auth/login', replyError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.'));

    const outcome = track(boot.reauthenticate('NotThePassword2026!'));
    await settle();

    expect(outcome.status).toBe('rejected');
    expect(outcome.reason.code).toBe('INVALID_CREDENTIALS');
    expect(boot.getSnapshot().state).toBe('session_expired');
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);
  });
});

describe('revalidating finds the same user', () => {
  // @spec DATA-LOAD-009, DATA-LOAD-010, IAM-CLIENT-019, UI-NAV-BOOT-022, UI-NAV-BOOT-023
  it('keeps the cache, re-fetches every open record, sends no action until that re-fetch completes, then returns to ready without a new boot', async () => {
    await readyBoot();
    const view = await openRecordView();
    const myWork = renderHook(() => useQuery(boot.cache, 'myWork'));
    await expireWith('expired');
    const refetch = deferred();
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
      .on('GET', RECORD_KEY, refetch);
    const seen = trackSnapshots(boot);

    track(boot.reauthenticate(PASSWORD));
    await settle();

    // The record is re-fetched, and Revalidating holds until that read completes.
    const reads = fake.requestsTo('GET', RECORD_KEY);
    expect(reads).toHaveLength(2);
    expect(expectedUserOf(reads[1])).toBe(QAS_ID);
    expect(boot.getSnapshot().state).toBe('revalidating');
    expect(view.result.current.data).toEqual(evaluation(3));
    expect(myWork.result.current.data).toEqual(MY_WORK_BODY.data);
    const action = track(boot.post('/api/evaluations/EV-1034/actions/submit', { baseVersion: 3 }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await settle();
    expect(action.status).toBe('rejected');
    expect(action.reason.code).toBe('NOT_READY');
    expect(fake.requestsTo('POST', '/api/evaluations/EV-1034/actions/submit')).toHaveLength(0);

    refetch.release(reply(200, readBody(evaluation(3))));
    await settle();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(seen.states()).toEqual(['session_expired', 'revalidating', 'ready']);
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);
    expect(boot.getSnapshot().userSwitched).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
    expect(view.result.current.data).toEqual(evaluation(3));
    expect(myWork.result.current.data).toEqual(MY_WORK_BODY.data);
  });

  // @spec DATA-LOAD-011
  it('takes the newer copy when the re-fetch shows the record version moved', async () => {
    // Slice 3 half: the open record view shows the moved version; the
    // conflict state of an edited form arrives with the forms of slice 4.
    await readyBoot();
    const view = await openRecordView();
    await expireWith('expired');
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
      .on('GET', RECORD_KEY, reply(200, readBody(evaluation(5, { status: 'in_review' }), 44)));

    track(boot.reauthenticate(PASSWORD));
    await settle();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(fake.requestsTo('GET', RECORD_KEY)).toHaveLength(2);
    expect(view.result.current.data).toEqual(evaluation(5, { status: 'in_review' }));
  });

  // @spec DATA-LOAD-012, IAM-CLIENT-020
  it.each([
    [404, 'NOT_FOUND'],
    [403, 'FORBIDDEN'],
  ])('reports an open record that answers %i %s to its view, for the record guard notice, and still returns to ready', async (status, code) => {
    await readyBoot();
    const view = await openRecordView();
    await expireWith('expired');
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
      .on('GET', RECORD_KEY, replyError(status, code, 'This record is not available to you.'));

    track(boot.reauthenticate(PASSWORD));
    await settle();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(fake.requestsTo('GET', RECORD_KEY)).toHaveLength(2);
    expect(view.result.current.status).toMatchObject({ state: 'failed', lastFailure: { code, status } });
    expect(boot.getSnapshot().failure).toBeNull();
  });
});

describe('revalidating finds a different user', () => {
  // @spec DATA-LOAD-013, IAM-CLIENT-021, UI-NAV-BOOT-024
  it('drops the cache and the pending intents before the booting snapshot is published, boots as the new user without the browser-switched banner, and reaches ready', async () => {
    await readyBoot();
    await openRecordView();
    // A pending intent of the old user: its markRead never reached the server.
    fake.on('POST', MARK_READ_PATH, networkError());
    const intent = boot.intents.submit({ action: 'markRead', path: MARK_READ_PATH, body: { baseVersion: 2 } });
    track(intent.promise);
    await settle();
    expect(boot.intents.get(intent.key)).toBeDefined();
    await expireWith('expired');
    expect(boot.intents.get(intent.key)).toBeDefined();
    const bootstrapGate = deferred();
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/auth/me', reply(200, AUTH_ME_QA_LEAD))
      .on('GET', '/api/bootstrap', bootstrapGate);

    // What the cache held at the moment each new state was published.
    const atPublish = [];
    let last = boot.getSnapshot().state;
    boot.subscribe(() => {
      const snapshot = boot.getSnapshot();
      if (snapshot.state === last) return;
      last = snapshot.state;
      atPublish.push({
        state: snapshot.state,
        userId: snapshot.user?.id ?? null,
        record: boot.cache.queryStatus(RECORD_KEY)?.lastLoadedAtIso ?? null,
        myWork: boot.cache.queryStatus('myWork')?.lastLoadedAtIso ?? null,
        intentHeld: boot.intents.get(intent.key) !== undefined,
      });
    });

    track(boot.reauthenticate(PASSWORD));
    await settle();

    expect(boot.getSnapshot().state).toBe('booting');
    expect(boot.getSnapshot().userSwitched).toBeNull();
    const booting = atPublish.find((entry) => entry.state === 'booting');
    expect(booting).toEqual({ state: 'booting', userId: QA_LEAD_ID, record: null, myWork: null, intentHeld: false });
    expect(boot.intents.get(intent.key)).toBeUndefined();
    // The old user's record is not re-fetched for the new one.
    expect(fake.requestsTo('GET', RECORD_KEY)).toHaveLength(1);
    const bootstraps = fake.requestsTo('GET', '/api/bootstrap');
    expect(bootstraps).toHaveLength(2);
    expect(expectedUserOf(bootstraps[1])).toBe(QA_LEAD_ID);

    bootstrapGate.release(reply(200, BOOTSTRAP_QA_LEAD));
    await settle();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().user.id).toBe(QA_LEAD_ID);
    expect(boot.getSnapshot().bootstrap.user.id).toBe(QA_LEAD_ID);
    expect(boot.getSnapshot().userSwitched).toBeNull();
    expect(atPublish.map((entry) => entry.state)).toEqual(['revalidating', 'booting', 'ready']);
  });
});

describe('the idle timeout', () => {
  const IDLE_MESSAGE = 'You were signed out after 15 minutes of inactivity.';
  const IDLE_AT = '2026-10-08T16:15:00.000Z';
  const LATER = '2026-10-08T16:20:00.000Z';
  const EARLIER = '2026-10-08T16:10:00.000Z';
  const AUTH_CHANNEL = 'datumline-auth';
  const meWithIdle = (idleExpiresAtIso = IDLE_AT) =>
    reply(200, { data: { ...AUTH_ME_QAS.data, session: { ...AUTH_ME_QAS.data.session, idleTimeoutMinutes: 15, idleExpiresAtIso } } });

  async function readyIdleBoot(hub = createBroadcastHub()) {
    scriptSignedInQas(fake);
    fake.on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY));
    fake.on('GET', '/api/auth/me', meWithIdle());
    boot = createBoot({ ...bootOptions({ fake, hub }), EventSource: FakeEventSource });
    track(boot.start());
    await settle();
    expect(boot.getSnapshot().state).toBe('ready');
    return hub;
  }

  // @spec IAM-IDLE-013, IAM-CLIENT-011, DATA-LOAD-034, UI-NAV-SESSION-016
  it('with reason idle_expired clears the user and every loaded entry and enters signed_out with the server message, never session_expired', async () => {
    await readyBoot();
    await openRecordView();
    const seen = trackSnapshots(boot);

    await expireWith('idle_expired', IDLE_MESSAGE);

    const snapshot = boot.getSnapshot();
    expect(snapshot).toMatchObject({ state: 'signed_out', user: null, bootstrap: null, signedOutReason: 'idle_expired', signedOutMessage: IDLE_MESSAGE });
    expect(seen.states()).not.toContain('session_expired');
    expect(boot.cache.queryStatus(RECORD_KEY)?.lastLoadedAtIso ?? null).toBeNull();
    expect(boot.getSnapshot().saveStatus.intents).toEqual({});
  });

  // @spec IAM-CLIENT-012, IAM-IDLE-013
  it('on a stream reconnect whose GET /api/auth/me answers 401 idle_expired, clears everything and enters signed_out', async () => {
    await readyBoot();
    const stream = streamOf();
    stream.open();
    await settle();
    fake.on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', IDLE_MESSAGE, { reason: 'idle_expired' }));

    stream.failReconnect();
    await settle();

    expect(boot.getSnapshot()).toMatchObject({ state: 'signed_out', user: null, signedOutReason: 'idle_expired', signedOutMessage: IDLE_MESSAGE });
  });

  // @spec IAM-IDLE-014
  it('reads the idle deadline from GET /api/auth/me, and none while the timeout is off', async () => {
    await readyIdleBoot();
    expect(boot.getSnapshot().idle).toEqual({ timeoutMinutes: 15, expiresAtIso: IDLE_AT });
    boot.dispose?.();

    fake = createFakeApi();
    await readyBoot();
    expect(boot.getSnapshot().idle).toBeNull();
  });

  // @spec IAM-IDLE-008, IAM-IDLE-010, IAM-IDLE-014
  it('sends POST /api/auth/activity for recordActivity, takes the new deadline and posts it to the other tabs', async () => {
    const hub = await readyIdleBoot();
    fake.on('POST', '/api/auth/activity', reply(200, { data: { session: { ...AUTH_ME_QAS.data.session, idleTimeoutMinutes: 15, idleExpiresAtIso: LATER } } }));

    await act(async () => {
      await boot.recordActivity();
    });

    expect(fake.requestsTo('POST', '/api/auth/activity')).toHaveLength(1);
    expect(boot.getSnapshot().idle).toEqual({ timeoutMinutes: 15, expiresAtIso: LATER });
    expect(hub.posted).toContainEqual({ name: AUTH_CHANNEL, data: { type: 'idle', expiresAtIso: LATER } });
  });

  // @spec IAM-IDLE-014
  it("takes a later deadline from another tab's message and keeps its own over an earlier one", async () => {
    const hub = await readyIdleBoot();
    const otherTab = new hub.BroadcastChannel(AUTH_CHANNEL);

    otherTab.postMessage({ type: 'idle', expiresAtIso: LATER });
    await settle();
    expect(boot.getSnapshot().idle.expiresAtIso).toBe(LATER);

    otherTab.postMessage({ type: 'idle', expiresAtIso: EARLIER });
    await settle();
    expect(boot.getSnapshot().idle.expiresAtIso).toBe(LATER);
    otherTab.close();
  });
});
