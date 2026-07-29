// Unit tests for the client boot lifecycle, src/data/boot.js, on its success
// paths (data-platform design: Client Data Layer, Boot and load lifecycle,
// Status data; shell-and-navigation design: Boot and Session States, Branding
// and support contact; identity-access design: Client behavior).
//
// Module contract under test (names per forLater F3):
//   createBoot({ fetch, BroadcastChannel, reload }) -> boot with
//     start(), signIn({ email, password }), retry(), signOut(), reload(),
//     get(path), post(path, body, { idempotencyKey }), getSnapshot(),
//     subscribe(listener) -> unsubscribe, dispose()
//   useBoot(boot) -> the current snapshot, through useSyncExternalStore
//   snapshot: { state, user, bootstrap, branding, failure, userSwitched,
//               loadStatus, saveStatus, liveStatus }
//   state keys: checking_session, signed_out, booting, ready, load_failed,
//               store_unavailable (lower_snake_case, as every enumerated value)
//
// Expected behavior:
//   - on load the client enters checking_session and sends GET /api/auth/me
//     and GET /api/public/branding in parallel;
//   - auth/me 401 gives signed_out; auth/me 200 gives booting, then ready after
//     GET /api/bootstrap and the role's My Work queries (myWorkQueriesFor(role)
//     is ['myWork'] from build slice 3, UI-NAV-WORKQ-001); the route in
//     location.hash is kept;
//   - sign-in success gives booting, then ready;
//   - before ready the snapshot holds no bootstrap data and post() sends no
//     create or action;
//   - the held branding comes from the public read, is replaced by the
//     bootstrap's settings.organization and survives sign-out; a failed
//     branding read leaves it unchanged;
//   - loadStatus, saveStatus and liveStatus are three separate objects, and
//     loadStatus is { state: 'loaded', lastLoadedAtIso, lastFailure: null }
//     after ready;
//   - useBoot re-renders when the snapshot changes.
//
// Vitest project 'ui' (jsdom), fake timers. Test data only.

import { createElement } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot, useBoot } from '../../../src/data/boot.js';
import {
  AUTH_ME_QAS,
  BOOTSTRAP,
  BOOTSTRAP_BRANDING,
  BRANDING,
  BRANDING_RESPONSE,
  bootOptions,
  createFakeApi,
  deferred,
  EMPTY_MY_WORK_RESPONSE,
  expectedUserOf,
  flush,
  hang,
  MY_WORK_PATH,
  QAS_ID,
  reply,
  replyError,
  scriptSignedInQas,
  scriptSignedOut,
  START_ISO,
  track,
  trackSnapshots,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';

const ROUTE_HASH = '#/evaluations/EV-1034';
const IDEMPOTENCY_KEY = '9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f';
const ACTION_BODY = { data: { id: 'EV-1034', version: 4 }, effects: { created: [], changed: [] }, meta: { storeEpoch: 'E1', storeRev: 43, auditEventIds: [], idempotentReplay: false } };

let fake;
let boot;

function makeBoot(overrides = {}) {
  boot = createBoot(bootOptions({ fake, ...overrides }));
  return boot;
}

beforeEach(() => {
  useBootClock();
  window.location.hash = ROUTE_HASH;
  fake = createFakeApi();
});

afterEach(() => {
  boot?.dispose?.();
  boot = undefined;
  vi.useRealTimers();
  window.location.hash = '';
});

describe('app load', () => {
  // @spec UI-NAV-BOOT-001, IAM-CLIENT-001, UI-NAV-BOOT-046
  it('enters checking_session and sends GET /api/auth/me and GET /api/public/branding in parallel', async () => {
    fake.on('GET', '/api/auth/me', hang()).on('GET', '/api/public/branding', hang());
    makeBoot();
    track(boot.start());
    expect(boot.getSnapshot().state).toBe('checking_session');
    await flush();

    expect(fake.paths().sort()).toEqual(['GET /api/auth/me', 'GET /api/public/branding']);
    expect(boot.getSnapshot().state).toBe('checking_session');
    expect(boot.getSnapshot().user).toBeNull();
    expect(boot.getSnapshot().bootstrap).toBeNull();
  });

  // @spec UI-NAV-BOOT-003, IAM-CLIENT-003
  it('enters signed_out when GET /api/auth/me answers 401, sending no bootstrap', async () => {
    scriptSignedOut(fake);
    makeBoot();
    const seen = trackSnapshots(boot);
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(seen.states()).toEqual(['checking_session', 'signed_out']);
    expect(boot.getSnapshot().user).toBeNull();
    expect(boot.getSnapshot().bootstrap).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);
  });

  // @spec UI-NAV-BOOT-004, DATA-LOAD-002, IAM-CLIENT-004
  it('enters booting when GET /api/auth/me answers 200 and sends the bootstrap with the expected-user header', async () => {
    scriptSignedInQas(fake, { bootstrap: hang() });
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('booting');
    const bootstraps = fake.requestsTo('GET', '/api/bootstrap');
    expect(bootstraps).toHaveLength(1);
    expect(expectedUserOf(bootstraps[0])).toBe(QAS_ID);
    expect(expectedUserOf(fake.requestsTo('GET', '/api/auth/me')[0])).toBeUndefined();
  });

  // @spec DATA-LOAD-003, UI-NAV-BOOT-010, IAM-CLIENT-002, UI-NAV-WORKQ-001
  it('reaches ready on the bootstrap and the My Work query, restoring the session user and keeping the route in the hash', async () => {
    scriptSignedInQas(fake);
    makeBoot();
    const seen = trackSnapshots(boot);
    track(boot.start());
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('ready');
    expect(seen.states()).toEqual(['checking_session', 'booting', 'ready']);
    expect(snapshot.user).toEqual(AUTH_ME_QAS.data.user);
    expect(snapshot.bootstrap.settings.organization.name).toBe('CARE NETWORK Pilot');
    expect(window.location.hash).toBe(ROUTE_HASH);

    // Unscripted requests hang in this double, so any extra boot request would
    // have kept the client in booting; the role's one My Work query was sent once.
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(1);
    expect(fake.requestsTo('POST', MY_WORK_PATH)).toHaveLength(1);
  });
});

describe('sign-in', () => {
  // @spec UI-NAV-BOOT-005, DATA-LOAD-002
  it('moves from signed_out to booting when sign-in succeeds, then to ready after the bootstrap', async () => {
    scriptSignedOut(fake);
    const bootstrapGate = deferred();
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/bootstrap', bootstrapGate)
      .on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK_RESPONSE));
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');

    track(boot.signIn({ email: 'qas@test.local', password: 'correct horse battery staple' }));
    await flush();

    const [login] = fake.requestsTo('POST', '/api/auth/login');
    expect(login.body).toEqual({ email: 'qas@test.local', password: 'correct horse battery staple' });
    expect(boot.getSnapshot().state).toBe('booting');
    expect(boot.getSnapshot().bootstrap).toBeNull();
    const [bootstrap] = fake.requestsTo('GET', '/api/bootstrap');
    expect(expectedUserOf(bootstrap)).toBe(QAS_ID);

    bootstrapGate.release(reply(200, BOOTSTRAP));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);
  });
});

describe('nothing before ready', () => {
  // @spec DATA-LOAD-022, UI-NAV-BOOT-006
  it('holds no user or bootstrap data and sends no create while checking the session', async () => {
    fake.on('GET', '/api/auth/me', hang()).on('GET', '/api/public/branding', reply(200, BRANDING_RESPONSE));
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot()).toMatchObject({ state: 'checking_session', user: null, bootstrap: null });
    const outcome = track(boot.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    expect(outcome.status).toBe('rejected');
    expect(fake.requestsTo('POST', '/api/evaluations')).toHaveLength(0);
  });

  // @spec DATA-LOAD-022, UI-NAV-BOOT-006
  it('holds no bootstrap data and sends no action while booting, then sends it once ready', async () => {
    const bootstrapGate = deferred();
    scriptSignedInQas(fake, { bootstrap: bootstrapGate });
    fake.on('POST', '/api/evaluations/EV-1034/actions/submit', reply(200, ACTION_BODY));
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('booting');
    expect(boot.getSnapshot().bootstrap).toBeNull();
    const refused = track(boot.post('/api/evaluations/EV-1034/actions/submit', { baseVersion: 3 }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    expect(refused.status).toBe('rejected');
    expect(fake.requestsTo('POST', '/api/evaluations/EV-1034/actions/submit')).toHaveLength(0);

    bootstrapGate.release(reply(200, BOOTSTRAP));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');

    const sent = track(boot.post('/api/evaluations/EV-1034/actions/submit', { baseVersion: 3 }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    expect(sent.status).toBe('fulfilled');
    const [action] = fake.requestsTo('POST', '/api/evaluations/EV-1034/actions/submit');
    expect(action.body).toEqual({ baseVersion: 3 });
    expect(expectedUserOf(action)).toBe(QAS_ID);
  });

  // @spec DATA-LOAD-022
  it('sends no create while signed out', async () => {
    scriptSignedOut(fake);
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('signed_out');
    const outcome = track(boot.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    expect(outcome.status).toBe('rejected');
    expect(fake.requestsTo('POST', '/api/evaluations')).toHaveLength(0);
  });
});

describe('held branding', () => {
  // @spec UI-NAV-BOOT-046
  it('holds the public branding while signed out', async () => {
    scriptSignedOut(fake);
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().branding).toEqual(BRANDING);
  });

  // @spec UI-NAV-BOOT-046, UI-DS-BRAND-002
  it('replaces the held branding with the bootstrap settings.organization and keeps it after sign-out', async () => {
    scriptSignedInQas(fake);
    fake.on('POST', '/api/auth/logout', reply(204));
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().branding).toEqual(BOOTSTRAP_BRANDING);

    await boot.signOut();
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(boot.getSnapshot().branding).toEqual(BOOTSTRAP_BRANDING);
  });

  // @spec UI-NAV-BOOT-046, UI-DS-BRAND-002
  it('leaves the held branding empty when the branding read fails, then takes the bootstrap organization', async () => {
    scriptSignedOut(fake, { branding: replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.', { reason: 'startup' }) });
    fake
      .on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS))
      .on('GET', '/api/bootstrap', reply(200, BOOTSTRAP))
      .on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK_RESPONSE));
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(boot.getSnapshot().branding).toBeNull();

    track(boot.signIn({ email: 'qas@test.local', password: 'correct horse battery staple' }));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().branding).toEqual(BOOTSTRAP_BRANDING);
  });
});

describe('held branding when a later branding read fails', () => {
  // @spec UI-NAV-BOOT-046
  it('keeps the held branding unchanged when the branding read of a retried start fails', async () => {
    fake
      .on('GET', '/api/public/branding', reply(200, BRANDING_RESPONSE), replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.', { reason: 'startup' }))
      .on(
        'GET',
        '/api/auth/me',
        replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'),
        replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason: 'missing' }),
      );
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot()).toMatchObject({ state: 'load_failed', user: null });
    expect(boot.getSnapshot().branding).toEqual(BRANDING);

    track(boot.retry());
    await flush();
    expect(fake.requestsTo('GET', '/api/public/branding')).toHaveLength(2);
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(boot.getSnapshot().branding).toEqual(BRANDING);
  });
});

describe('status objects', () => {
  // @spec DATA-STATUS-001, DATA-STATUS-002
  it('publishes loadStatus, saveStatus and liveStatus as three separate objects, loadStatus loading while booting', async () => {
    scriptSignedInQas(fake, { bootstrap: hang() });
    makeBoot();
    track(boot.start());
    await flush();

    const { loadStatus, saveStatus, liveStatus } = boot.getSnapshot();
    expect(boot.getSnapshot().state).toBe('booting');
    expect(loadStatus).toEqual({ state: 'loading', lastLoadedAtIso: null, lastFailure: null });
    expect(saveStatus).toMatchObject({ state: 'idle', intents: {} });
    expect(['connecting', 'live', 'reconnecting', 'polling']).toContain(liveStatus.state);
    expect(liveStatus.serverOffsetMs).toBe(0);
    expect(new Set([loadStatus, saveStatus, liveStatus]).size).toBe(3);
  });

  // @spec DATA-STATUS-002
  it('shapes loadStatus as { state: loaded, lastLoadedAtIso, lastFailure: null } once ready', async () => {
    scriptSignedInQas(fake);
    makeBoot();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().loadStatus).toEqual({ state: 'loaded', lastLoadedAtIso: START_ISO, lastFailure: null });
  });
});

describe('React binding', () => {
  function StateProbe({ source }) {
    const snapshot = useBoot(source);
    return createElement('p', { 'data-testid': 'boot-state' }, `${snapshot.state}|${snapshot.user ? snapshot.user.name : 'nobody'}`);
  }

  // @spec DATA-LOAD-001
  it('returns a stable snapshot between changes and re-renders useBoot consumers when it changes', async () => {
    scriptSignedInQas(fake);
    makeBoot();
    expect(boot.getSnapshot()).toBe(boot.getSnapshot());

    render(createElement(StateProbe, { source: boot }));
    expect(screen.getByTestId('boot-state')).toHaveTextContent('nobody');

    await act(async () => {
      track(boot.start());
      await flush();
    });

    expect(screen.getByTestId('boot-state')).toHaveTextContent('ready|Test QAS');
    expect(boot.getSnapshot()).toBe(boot.getSnapshot());
  });

  // @spec DATA-LOAD-001
  it('stops notifying a listener after it unsubscribes', async () => {
    scriptSignedOut(fake);
    makeBoot();
    const listener = vi.fn();
    const unsubscribe = boot.subscribe(listener);
    unsubscribe();
    track(boot.start());
    await flush();

    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('held branding ordering', () => {
  // @spec UI-NAV-BOOT-046, UI-DS-BRAND-002
  it('keeps the bootstrap organization when the public branding read answers after the bootstrap', async () => {
    const brandingGate = deferred();
    scriptSignedInQas(fake, { branding: brandingGate });
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');

    brandingGate.release(reply(200, BRANDING_RESPONSE));
    await flush();
    expect(boot.getSnapshot().branding).toEqual(BOOTSTRAP_BRANDING);
  });
});
