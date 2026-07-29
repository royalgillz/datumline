// Unit tests for the client boot lifecycle, src/data/boot.js, on its failure
// and recovery paths (data-platform design: Client Data Layer, Boot and load
// lifecycle, One stream per browser; shell-and-navigation design: Boot and
// Session States, User switched; identity-access design: Expected-user header,
// Client behavior; design-system design: brand, missing organization
// settings).
//
// Module contract under test (names per forLater F3): see boot-lifecycle.test.js.
// snapshot.failure is { code, status, message, requestId, ... } for the load
// failure or unavailable message the screens show; snapshot.userSwitched is
// the other user { id, name, role } while the browser-switched banner shows,
// otherwise null.
//
// Expected behavior:
//   - a bootstrap error gives load_failed at once; a bootstrap with no response
//     in 15000 ms is retried once automatically, and a second 15000 ms with no
//     response gives load_failed; Retry gives booting, and Retry while still
//     loading abandons the current load and starts a new one;
//   - a bootstrap without settings.organization, or without its name or
//     endorsementLine, gives load_failed with "Organization settings are
//     missing";
//   - a 503 STORE_UNAVAILABLE on auth/me or sign-in while signed out exposes
//     the server's message;
//   - a 503 STORE_UNAVAILABLE while ready gives store_unavailable; GET
//     /api/health is then polled 5000, 10000, 20000, 30000 and 30000 ms apart,
//     and any status other than 'unavailable' (here 'degraded', and 'ok') gives
//     booting and then ready on the bootstrap (forLater F9);
//   - behavior branches on error.code only;
//   - a 409 SESSION_USER_CHANGED, or auth/me naming another user, sets
//     userSwitched and every later request is refused unsent; Reload empties
//     the client data, triggers the page reload with no beforeunload prompt,
//     and the reloaded tab starts at checking_session with no held user.
//
// Vitest project 'ui' (jsdom), fake timers. Test data only.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import {
  advance,
  AUTH_ME_QA_LEAD,
  BOOTSTRAP,
  BRANDING_RESPONSE,
  bootOptions,
  bootstrapWith,
  createFakeApi,
  expectedUserOf,
  flush,
  hang,
  msSinceStart,
  QA_LEAD_ID,
  reply,
  replyError,
  scriptSignedInQas,
  scriptSignedOut,
  stallBody,
  track,
  trackSnapshots,
  UNAVAILABLE_MESSAGE,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';

const IDEMPOTENCY_KEY = '0c9e8d7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f';
const LIST_BODY = { data: [], meta: { storeEpoch: 'E1', storeRev: 42, nextCursor: null } };
const QA_LEAD_SESSION_USER = { id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead' };

let fake;
let boot;

function makeBoot(overrides = {}) {
  boot = createBoot(bootOptions({ fake, ...overrides }));
  return boot;
}

async function startReady() {
  scriptSignedInQas(fake);
  makeBoot();
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state).toBe('ready');
}

beforeEach(() => {
  useBootClock();
  fake = createFakeApi();
});

afterEach(() => {
  boot?.dispose?.();
  boot = undefined;
  vi.useRealTimers();
});

describe('load failures', () => {
  // @spec DATA-LOAD-004, UI-NAV-BOOT-012, UI-NAV-BOOT-014, DATA-STATUS-002
  it('enters load_failed at once when the bootstrap answers 500, without a retry and without any data', async () => {
    scriptSignedInQas(fake, { bootstrap: replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.', { requestId: 'req-boot-500' }) });
    makeBoot();
    track(boot.start());
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('load_failed');
    expect(snapshot.failure).toMatchObject({ code: 'INTERNAL_ERROR', status: 500, message: 'Something went wrong on the server.', requestId: 'req-boot-500' });
    expect(snapshot.bootstrap).toBeNull();
    expect(snapshot.loadStatus).toMatchObject({ state: 'failed', lastLoadedAtIso: null });
    expect(snapshot.loadStatus.lastFailure).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
  });

  // @spec DATA-LOAD-004, UI-NAV-BOOT-012, DATA-LOAD-025
  it('retries a bootstrap with no response at 15000 ms once and enters load_failed when the retry also gets none', async () => {
    scriptSignedInQas(fake, { bootstrap: hang() });
    makeBoot();
    track(boot.start());
    await flush();

    const [first] = fake.requestsTo('GET', '/api/bootstrap');
    await advance(14999);
    expect(first.signal.aborted).toBe(false);
    expect(boot.getSnapshot().state).toBe('booting');
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);

    await advance(1);
    expect(first.signal.aborted).toBe(true);
    const bootstraps = fake.requestsTo('GET', '/api/bootstrap');
    expect(bootstraps).toHaveLength(2);
    expect(msSinceStart(bootstraps[1].atIso)).toBe(15000);
    expect(boot.getSnapshot().state).toBe('booting');

    await advance(14999);
    expect(boot.getSnapshot().state).toBe('booting');
    await advance(1);
    expect(bootstraps[1].signal.aborted).toBe(true);
    expect(boot.getSnapshot().state).toBe('load_failed');
    expect(boot.getSnapshot().failure).toMatchObject({ code: 'REQUEST_TIMEOUT' });
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
  });

  // @spec DATA-LOAD-004, UI-NAV-BOOT-012
  it('reaches ready when the automatic retry answers after the first attempt timed out', async () => {
    scriptSignedInQas(fake, { bootstrap: hang() });
    fake.on('GET', '/api/bootstrap', hang(), reply(200, BOOTSTRAP));
    makeBoot();
    track(boot.start());
    await flush();

    await advance(15000);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    expect(boot.getSnapshot().state).toBe('ready');
  });

  // @spec DATA-LOAD-026, DATA-LOAD-004
  it('treats a bootstrap body that stalls past the timeout twice as a visible load failure', async () => {
    scriptSignedInQas(fake, { bootstrap: stallBody(200) });
    makeBoot();
    track(boot.start());
    await flush();

    await advance(15000);
    expect(boot.getSnapshot().state).toBe('booting');
    await advance(15000);
    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('load_failed');
    expect(snapshot.failure.code).toBe('REQUEST_TIMEOUT');
    expect(typeof snapshot.failure.message).toBe('string');
    expect(snapshot.failure.message.trim().length).toBeGreaterThan(0);
    expect(snapshot.bootstrap).toBeNull();
  });

  // @spec DATA-LOAD-005, UI-NAV-BOOT-015
  it('moves from load_failed to booting on Retry and reaches ready when the new bootstrap succeeds', async () => {
    scriptSignedInQas(fake);
    fake.on('GET', '/api/bootstrap', replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'), hang());
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('load_failed');

    track(boot.retry());
    expect(boot.getSnapshot().state).toBe('booting');
    await flush();
    expect(boot.getSnapshot().state).toBe('booting');
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);

    fake.on('GET', '/api/bootstrap', reply(200, BOOTSTRAP));
    track(boot.retry());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().failure).toBeNull();
  });

  // @spec UI-NAV-BOOT-015
  it('moves from load_failed to checking_session on Retry when the session check failed, sending the session check again and no bootstrap', async () => {
    fake
      .on('GET', '/api/auth/me', replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'), hang())
      .on('GET', '/api/public/branding', reply(200, BRANDING_RESPONSE));
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot()).toMatchObject({ state: 'load_failed', user: null });

    track(boot.retry());
    expect(boot.getSnapshot().state).toBe('checking_session');
    await flush();
    expect(boot.getSnapshot().state).toBe('checking_session');
    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(2);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);
  });

  // @spec UI-NAV-BOOT-014
  it('shows no earlier workspace data when a later load fails: ready, store_unavailable, then a failed recovery load', async () => {
    await startReady();
    expect(boot.getSnapshot().bootstrap).not.toBeNull();
    fake
      .on('GET', '/api/programs', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: 'write_failed' }))
      .on('GET', '/api/health', reply(200, { status: 'ok', appVersion: '2.0.0', reason: null }))
      .on('GET', '/api/bootstrap', replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'));
    track(boot.get('/api/programs'));
    await flush();
    expect(boot.getSnapshot().state).toBe('store_unavailable');

    await advance(5000);
    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('load_failed');
    expect(snapshot.bootstrap).toBeNull();
    expect(snapshot.loadStatus.state).toBe('failed');
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
  });

  // @spec UI-NAV-BOOT-040
  it('abandons the current load on Retry while still loading and starts a new one, staying in booting', async () => {
    scriptSignedInQas(fake, { bootstrap: hang() });
    makeBoot();
    const seen = trackSnapshots(boot);
    track(boot.start());
    await flush();

    await advance(11000);
    const [first] = fake.requestsTo('GET', '/api/bootstrap');
    expect(first.signal.aborted).toBe(false);

    fake.on('GET', '/api/bootstrap', reply(200, BOOTSTRAP));
    track(boot.retry());
    await flush();

    expect(first.signal.aborted).toBe(true);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    expect(boot.getSnapshot().state).toBe('ready');
    expect(seen.states()).not.toContain('load_failed');
  });

  // @spec DATA-LOAD-022
  it('sends no create while store_unavailable, entered from ready', async () => {
    await startReady();
    fake
      .on('GET', '/api/programs', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: 'write_failed' }))
      .on('GET', '/api/health', hang());
    track(boot.get('/api/programs'));
    await flush();
    expect(boot.getSnapshot().state).toBe('store_unavailable');

    const outcome = track(boot.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    expect(outcome.status).toBe('rejected');
    expect(fake.requestsTo('POST', '/api/evaluations')).toHaveLength(0);
  });

  // @spec DATA-LOAD-022
  it('sends no create while load_failed', async () => {
    scriptSignedInQas(fake, { bootstrap: replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.') });
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('load_failed');

    const outcome = track(boot.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    expect(outcome.status).toBe('rejected');
    expect(fake.requestsTo('POST', '/api/evaluations')).toHaveLength(0);
  });
});

describe('incomplete bootstrap', () => {
  const MISSING = [
    ['settings.organization', (b) => delete b.data.settings.organization],
    ['settings.organization.name', (b) => delete b.data.settings.organization.name],
    ['settings.organization.endorsementLine', (b) => delete b.data.settings.organization.endorsementLine],
  ];

  // @spec UI-NAV-BOOT-016
  it.each(['user', 'programs', 'users', 'appVersion', 'storeEpoch'])('enters load_failed naming %s when that required part is absent', async (part) => {
    scriptSignedInQas(fake, { bootstrap: reply(200, bootstrapWith((b) => delete b.data[part])) });
    makeBoot();
    track(boot.start());
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('load_failed');
    expect(snapshot.bootstrap).toBeNull();
    expect(snapshot.failure.message).toContain(`"${part}"`);
  });

  // @spec UI-NAV-BOOT-016, UI-DS-BRAND-007
  it.each(MISSING)('enters load_failed with "Organization settings are missing" when %s is absent', async (_part, edit) => {
    scriptSignedInQas(fake, { bootstrap: reply(200, bootstrapWith(edit)) });
    makeBoot();
    track(boot.start());
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('load_failed');
    expect(snapshot.failure.message).toBe('Organization settings are missing');
    expect(snapshot.bootstrap).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
  });
});

describe('store unavailable while signed out', () => {
  // @spec DATA-LOAD-029
  it('exposes the server message when GET /api/auth/me answers 503 STORE_UNAVAILABLE on load', async () => {
    fake
      .on('GET', '/api/auth/me', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { requestId: 'req-me-503', reason: 'missing_store' }))
      .on('GET', '/api/public/branding', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: 'missing_store' }));
    makeBoot();
    track(boot.start());
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.failure).toMatchObject({ code: 'STORE_UNAVAILABLE', status: 503, message: UNAVAILABLE_MESSAGE, requestId: 'req-me-503' });
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(['booting', 'ready']).not.toContain(snapshot.state);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);
  });

  // @spec DATA-LOAD-029
  it('exposes the server message when sign-in answers 503 STORE_UNAVAILABLE', async () => {
    scriptSignedOut(fake);
    fake.on('POST', '/api/auth/login', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { requestId: 'req-login-503', reason: 'missing_store' }));
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');

    const seen = trackSnapshots(boot);
    fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: '2.0.0', reason: null }));
    track(boot.signIn({ email: 'qas@test.local', password: 'correct horse battery staple' }));
    await flush();

    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('store_unavailable');
    expect(snapshot.failure).toMatchObject({ code: 'STORE_UNAVAILABLE', status: 503, message: UNAVAILABLE_MESSAGE, requestId: 'req-login-503' });
    expect(snapshot.user).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);

    // Health recovers: the session check runs again and finds no session.
    await advance(5000);
    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(2);
    expect(seen.states().slice(-2)).toEqual(['checking_session', 'signed_out']);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);
  });
});

describe('store unavailable while ready', () => {
  // @spec DATA-LOAD-014, DATA-LOAD-015, DATA-LOAD-016, UI-NAV-BOOT-025, UI-NAV-BOOT-028
  it('enters store_unavailable on a 503, polls health 5, 10, 20, 30 and 30 s apart, and boots again on degraded', async () => {
    await startReady();
    fake
      .on('GET', '/api/programs', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: 'write_failed' }))
      .on(
        'GET',
        '/api/health',
        reply(200, { status: 'unavailable', appVersion: '2.0.0', reason: 'write_failed' }),
        reply(200, { status: 'unavailable', appVersion: '2.0.0', reason: 'write_failed' }),
        reply(200, { status: 'unavailable', appVersion: '2.0.0', reason: 'write_failed' }),
        reply(200, { status: 'unavailable', appVersion: '2.0.0', reason: 'write_failed' }),
        reply(200, { status: 'degraded', appVersion: '2.0.0', reason: 'validation warnings' }),
      );
    const seen = trackSnapshots(boot);

    const read = track(boot.get('/api/programs'));
    await flush();
    expect(read.status).toBe('rejected');
    expect(read.reason).toMatchObject({ code: 'STORE_UNAVAILABLE', status: 503 });
    expect(boot.getSnapshot().state).toBe('store_unavailable');

    await advance(4999);
    expect(fake.requestsTo('GET', '/api/health')).toHaveLength(0);
    await advance(1);
    expect(fake.requestsTo('GET', '/api/health')).toHaveLength(1);
    await advance(10000);
    await advance(20000);
    await advance(30000);
    expect(boot.getSnapshot().state).toBe('store_unavailable');
    expect(fake.requestsTo('GET', '/api/health')).toHaveLength(4);
    await advance(30000);

    const offsets = fake.requestsTo('GET', '/api/health').map((r) => msSinceStart(r.atIso));
    expect(offsets).toEqual([5000, 15000, 35000, 65000, 95000]);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    expect(seen.states()).toEqual(['ready', 'store_unavailable', 'booting', 'ready']);
    expect(boot.getSnapshot().state).toBe('ready');
  });

  // @spec UI-NAV-BOOT-028, DATA-LOAD-016
  it('boots again when the first health check answers ok', async () => {
    await startReady();
    fake
      .on('GET', '/api/programs', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: 'write_failed' }))
      .on('GET', '/api/health', reply(200, { status: 'ok', appVersion: '2.0.0', reason: null }));
    const seen = trackSnapshots(boot);

    track(boot.get('/api/programs'));
    await flush();
    await advance(5000);

    expect(fake.requestsTo('GET', '/api/health')).toHaveLength(1);
    expect(seen.states()).toEqual(['ready', 'store_unavailable', 'booting', 'ready']);
  });

  // @spec DATA-ERR-003, DATA-LOAD-014
  it('branches on error.code: a 503 STORE_BUSY whose status text and message say unavailable keeps the client ready', async () => {
    await startReady();
    fake.on(
      'GET',
      '/api/programs',
      replyError(503, 'STORE_BUSY', 'STORE_UNAVAILABLE: the data store is unavailable.', {}, { statusText: 'STORE_UNAVAILABLE' }),
    );

    const read = track(boot.get('/api/programs'));
    await flush();
    await advance(5000);

    expect(read.reason).toMatchObject({ code: 'STORE_BUSY' });
    expect(boot.getSnapshot().state).toBe('ready');
    expect(fake.requestsTo('GET', '/api/health')).toHaveLength(0);
  });

  // @spec DATA-ERR-003
  it('branches on error.code: a 409 STALE_VERSION whose message names SESSION_USER_CHANGED does not switch users', async () => {
    await startReady();
    fake.on('GET', '/api/programs', replyError(409, 'STALE_VERSION', 'SESSION_USER_CHANGED was not the cause.', { latest: {}, baseVersion: 1, version: 2 }));

    track(boot.get('/api/programs'));
    await flush();

    expect(boot.getSnapshot().userSwitched).toBeNull();
    expect(boot.getSnapshot().state).toBe('ready');
  });
});

describe('browser signed in as another user', () => {
  // @spec DATA-LIVE-028, IAM-CLIENT-007, UI-NAV-BOOT-035, UI-NAV-BOOT-037
  it('sets userSwitched from 409 SESSION_USER_CHANGED details.sessionUser and refuses every later request unsent', async () => {
    await startReady();
    fake
      .on('GET', '/api/programs', replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as Test QA Lead.', { sessionUser: QA_LEAD_SESSION_USER }))
      .on('GET', '/api/rubrics', reply(200, LIST_BODY));

    track(boot.get('/api/programs'));
    await flush();
    expect(boot.getSnapshot().userSwitched).toEqual(QA_LEAD_SESSION_USER);

    const sentBefore = fake.requests.length;
    const read = track(boot.get('/api/rubrics'));
    const create = track(boot.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    await advance(60000);

    expect(read.status).toBe('rejected');
    expect(create.status).toBe('rejected');
    expect(fake.requests.length).toBe(sentBefore);
  });

  // @spec DATA-LIVE-028, UI-NAV-BOOT-035, IAM-CLIENT-007
  it('sets userSwitched when GET /api/auth/me returns another user and sends nothing further', async () => {
    await startReady();
    fake.on('GET', '/api/auth/me', reply(200, AUTH_ME_QA_LEAD)).on('GET', '/api/rubrics', reply(200, LIST_BODY));

    track(boot.get('/api/auth/me'));
    await flush();
    expect(boot.getSnapshot().userSwitched).toMatchObject(QA_LEAD_SESSION_USER);

    const sentBefore = fake.requests.length;
    const read = track(boot.get('/api/rubrics'));
    await flush();
    expect(read.status).toBe('rejected');
    expect(fake.requests.length).toBe(sentBefore);
  });

  // @spec UI-NAV-BOOT-035
  it('sets userSwitched, not load_failed, when the bootstrap answers 409 SESSION_USER_CHANGED while booting', async () => {
    scriptSignedInQas(fake, {
      bootstrap: replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as Test QA Lead.', { sessionUser: QA_LEAD_SESSION_USER }),
    });
    makeBoot();
    track(boot.start());
    await flush();
    await advance(30000);

    expect(boot.getSnapshot().userSwitched).toEqual(QA_LEAD_SESSION_USER);
    expect(boot.getSnapshot().state).not.toBe('load_failed');
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
  });

  // @spec UI-NAV-BOOT-038, UI-NAV-BOOT-044, DATA-LIVE-028
  it('Reload empties the client data, reloads with no beforeunload prompt, and the reloaded tab starts at checking_session', async () => {
    const atReload = {};
    const reload = vi.fn(() => {
      const snapshot = boot.getSnapshot();
      atReload.user = snapshot.user;
      atReload.bootstrap = snapshot.bootstrap;
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      atReload.prompted = event.defaultPrevented;
    });
    scriptSignedInQas(fake);
    makeBoot({ reload });
    track(boot.start());
    await flush();
    fake.on('GET', '/api/programs', replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as Test QA Lead.', { sessionUser: QA_LEAD_SESSION_USER }));
    track(boot.get('/api/programs'));
    await flush();
    expect(boot.getSnapshot().userSwitched).toEqual(QA_LEAD_SESSION_USER);

    track(boot.reload());
    await flush();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(atReload).toEqual({ user: null, bootstrap: null, prompted: false });

    // The reloaded tab: a new client in the same browser, now holding the QA Lead's session.
    boot.dispose?.();
    fake = createFakeApi();
    fake.on('GET', '/api/auth/me', hang()).on('GET', '/api/public/branding', hang());
    makeBoot();
    track(boot.start());
    expect(boot.getSnapshot()).toMatchObject({ state: 'checking_session', user: null, bootstrap: null, userSwitched: null });
    await flush();
    const [me] = fake.requestsTo('GET', '/api/auth/me');
    expect(expectedUserOf(me)).toBeUndefined();
  });
});

describe('snapshot fields the boot screens read', () => {
  // @spec UI-NAV-BOOT-009, UI-NAV-BOOT-040
  it('sets stillLoading after 10 s of booting and clears it when Retry starts a new load', async () => {
    scriptSignedInQas(fake, { bootstrap: hang() });
    makeBoot();
    track(boot.start());
    await flush();

    await advance(9999);
    expect(boot.getSnapshot()).toMatchObject({ state: 'booting', stillLoading: false });
    await advance(1);
    expect(boot.getSnapshot()).toMatchObject({ state: 'booting', stillLoading: true });

    track(boot.retry());
    await flush();
    expect(boot.getSnapshot()).toMatchObject({ state: 'booting', stillLoading: false });
  });

  // @spec UI-NAV-BOOT-026, DATA-LOAD-015
  it('publishes the time of the next health check while store_unavailable', async () => {
    await startReady();
    fake
      .on('GET', '/api/programs', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: 'write_failed' }))
      .on('GET', '/api/health', reply(200, { status: 'unavailable', appVersion: '2.0.0', reason: 'write_failed' }));

    track(boot.get('/api/programs'));
    await flush();
    expect(msSinceStart(boot.getSnapshot().nextHealthCheckAtIso)).toBe(5000);
    await advance(5000);
    expect(msSinceStart(boot.getSnapshot().nextHealthCheckAtIso)).toBe(15000);
  });

  // @spec DATA-LOAD-029, UI-NAV-BOOT-028
  it('checks the session again when health recovers after GET /api/auth/me answered 503', async () => {
    fake
      .on(
        'GET',
        '/api/auth/me',
        replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: 'missing_store' }),
        replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason: 'missing' }),
      )
      .on('GET', '/api/public/branding', hang())
      .on('GET', '/api/health', reply(200, { status: 'ok', appVersion: '2.0.0', reason: null }));
    makeBoot();
    const seen = trackSnapshots(boot);
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('store_unavailable');

    await advance(5000);
    expect(fake.requestsTo('GET', '/api/auth/me')).toHaveLength(2);
    expect(seen.states()).toEqual(['checking_session', 'store_unavailable', 'checking_session', 'signed_out']);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);
  });

  // @spec UI-NAV-BOOT-041, UI-NAV-SESSION-009
  it('signs out from load_failed through POST /api/auth/logout', async () => {
    scriptSignedInQas(fake, { bootstrap: replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.') });
    fake.on('POST', '/api/auth/logout', reply(204));
    makeBoot();
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('load_failed');

    await boot.signOut();
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1);
    expect(boot.getSnapshot()).toMatchObject({ state: 'signed_out', user: null, bootstrap: null, failure: null });
  });
});
