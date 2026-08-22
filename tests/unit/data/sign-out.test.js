// Unit tests for sign-out in the client data layer, src/data/boot.js
// (shell-and-navigation design: Boot and Session States, Sign-out;
// identity-access design: Client behavior; data-platform design: Boot and
// load lifecycle, Sign-out).
//
// Module contract under test (names per forLater F3): see boot-lifecycle.test.js.
// Each "tab" is its own createBoot over its own fetch double; the tabs of one
// browser share one BroadcastChannel hub.
//
// Expected behavior:
//   - sign-out posts 'signed-out' on BroadcastChannel('groundline-auth'), calls
//     POST /api/auth/logout and clears all loaded data from memory;
//   - another tab that receives 'signed-out' clears its loaded data and shows
//     the sign-in screen (signed_out) without calling logout itself;
//   - a 401 met while the logout request is in flight (the server closes the
//     stream before it answers) never shows session_expired or load_failed, in
//     the tab signing out, in another tab, or behind its signed-out gate;
//   - no snapshot in signed_out ever carries loaded data;
//   - after sign-out nothing from the cache is reused: the next sign-in loads
//     a fresh bootstrap for the new user.
//
// The pending-intent rule before logout (UI-NAV-SESSION-008, IAM-CLIENT-026)
// needs intents, which slice 2 does not build; it is not tested here.
//
// Vitest project 'ui' (jsdom), fake timers. Test data only.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  BOOTSTRAP_BRANDING,
  bootOptions,
  bootstrapWith,
  createBroadcastHub,
  createFakeApi,
  deferred,
  expectedUserOf,
  flush,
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
import { createFakeEventSources, liveBootOptions, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const AUTH_CHANNEL = 'groundline-auth';

const boots = [];

async function startReadyTab(hub) {
  const fake = scriptSignedInQas(createFakeApi());
  fake.on('POST', '/api/auth/logout', reply(204));
  const boot = createBoot(bootOptions({ fake, hub }));
  boots.push(boot);
  const seen = trackSnapshots(boot);
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state).toBe('ready');
  return { fake, boot, seen };
}

function expectNoLoadedDataWhileSignedOut(seen) {
  for (const snapshot of seen.snapshots.filter((s) => s.state === 'signed_out')) {
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
  }
}

beforeEach(() => {
  useBootClock();
});

afterEach(() => {
  for (const boot of boots.splice(0)) boot.dispose?.();
  vi.useRealTimers();
});

describe('signing out in this tab', () => {
  // @spec UI-NAV-SESSION-009, IAM-CLIENT-027, UI-NAV-SESSION-010, DATA-LOAD-020, UI-NAV-BOOT-039
  it('calls POST /api/auth/logout, then clears all loaded data and shows signed_out', async () => {
    const hub = createBroadcastHub();
    const { fake, boot, seen } = await startReadyTab(hub);

    await boot.signOut();
    await flush();

    const logouts = fake.requestsTo('POST', '/api/auth/logout');
    expect(logouts).toHaveLength(1);
    expect(expectedUserOf(logouts[0])).toBe(QAS_ID);
    const snapshot = boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(snapshot.userSwitched).toBeNull();
    expect(snapshot.branding).toEqual(BOOTSTRAP_BRANDING);
    expectNoLoadedDataWhileSignedOut(seen);
  });

  // @spec IAM-CLIENT-028, UI-NAV-SESSION-011
  it("posts 'signed-out' on BroadcastChannel('groundline-auth')", async () => {
    const hub = createBroadcastHub();
    const { boot } = await startReadyTab(hub);

    await boot.signOut();
    await flush();

    expect(hub.posted).toEqual([{ name: AUTH_CHANNEL, data: 'signed-out' }]);
  });

  // @spec IAM-CLIENT-028, UI-NAV-SESSION-011
  it("has posted 'signed-out' by the time the logout request is sent", async () => {
    const hub = createBroadcastHub();
    const { fake, boot } = await startReadyTab(hub);
    const postedAtLogout = [];
    fake.on('POST', '/api/auth/logout', () => {
      postedAtLogout.push(hub.posted.length);
      return reply(204);
    });

    await boot.signOut();
    await flush();

    expect(postedAtLogout).toEqual([1]);
    expect(hub.posted).toHaveLength(1);
  });

  // @spec DATA-LOAD-020, IAM-CLIENT-027
  it('keeps nothing from the cache: the next sign-in as another user loads a fresh bootstrap', async () => {
    const hub = createBroadcastHub();
    const { fake, boot } = await startReadyTab(hub);
    await boot.signOut();
    await flush();

    const leadBootstrap = bootstrapWith((b) => {
      b.data.user = { ...AUTH_ME_QA_LEAD.data.user };
    });
    fake.on('POST', '/api/auth/login', reply(200, AUTH_ME_QA_LEAD)).on('GET', '/api/bootstrap', reply(200, leadBootstrap));
    track(boot.signIn({ email: 'qa.lead@test.local', password: 'another long passphrase' }));
    await flush();

    const bootstraps = fake.requestsTo('GET', '/api/bootstrap');
    expect(bootstraps).toHaveLength(2);
    expect(expectedUserOf(bootstraps[1])).toBe(QA_LEAD_ID);
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().user.id).toBe(QA_LEAD_ID);
    expect(boot.getSnapshot().bootstrap.user.id).toBe(QA_LEAD_ID);
  });
});

describe('a 401 while the logout request is in flight', () => {
  // The server ends the session and closes its stream before it answers logout.
  async function startSigningOut() {
    const hub = createBroadcastHub();
    const fake = scriptLiveRoutes(scriptSignedInQas(createFakeApi()));
    const logout = deferred();
    fake.on('POST', '/api/auth/logout', logout);
    const sources = createFakeEventSources();
    const boot = createBoot(liveBootOptions({ fake, hub, sources }));
    boots.push(boot);
    const seen = trackSnapshots(boot);
    track(boot.start());
    await flush();
    const stream = sources.latest();
    stream.open();
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    return { fake, boot, seen, stream, logout };
  }

  const statesOf = (seen) => [...new Set(seen.snapshots.map((s) => s.state))];

  // @spec DATA-LOAD-040
  it.each(['missing', 'expired'])('never enters session_expired when the stream closes and the session check answers 401 %s', async (reason) => {
    const { fake, boot, seen, stream, logout } = await startSigningOut();
    const signedOut = track(boot.signOut());
    await flush();
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1);

    fake.on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason }));
    const checks = fake.requestsTo('GET', '/api/auth/me').length;
    stream.refuse();
    await flush();
    expect(fake.requestsTo('GET', '/api/auth/me').length, 'the session check ran').toBeGreaterThan(checks);
    expect(boot.getSnapshot().state).toBe('ready');

    logout.release(reply(204));
    await flush();
    expect(signedOut.status).toBe('fulfilled');
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(statesOf(seen)).not.toContain('session_expired');
    expectNoLoadedDataWhileSignedOut(seen);
  });

  // @spec DATA-LOAD-040
  it('never enters load_failed when a refresh in progress meets the 401', async () => {
    const { fake, boot, seen, stream, logout } = await startSigningOut();
    const bootstrap = deferred();
    fake.on('GET', '/api/bootstrap', bootstrap);
    stream.emit('resync', { storeEpoch: STORE_EPOCH, storeRev: 42, reason: 'gap' });
    await flush();
    expect(boot.getSnapshot().state).toBe('refreshing');

    track(boot.signOut());
    await flush();
    bootstrap.release(replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason: 'missing' }));
    await flush();
    expect(boot.getSnapshot().state).toBe('refreshing');

    logout.release(reply(204));
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(statesOf(seen)).not.toContain('session_expired');
    expect(statesOf(seen)).not.toContain('load_failed');
  });

  // @spec DATA-LOAD-034, DATA-LOAD-040
  it('still clears at once when the 401 says deactivated', async () => {
    const { fake, boot, stream } = await startSigningOut();
    track(boot.signOut());
    await flush();
    fake.on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', 'Your access was revoked.', { reason: 'deactivated' }));
    stream.refuse();
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(boot.getSnapshot().signedOutReason).toBe('deactivated');
  });

  // @spec DATA-LOAD-006, DATA-LOAD-040
  it('enters session_expired again in the next session, after a logout that failed', async () => {
    const { fake, boot, logout } = await startSigningOut();
    track(boot.signOut());
    await flush();
    logout.release(replyError(500, 'INTERNAL', 'Something went wrong.'));
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');

    fake.on('POST', '/api/auth/login', reply(200, AUTH_ME_QAS));
    track(boot.signIn({ email: 'qas@test.local', password: 'a long enough passphrase' }));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    fake.on('GET', '/api/evaluations/EV-1', replyError(401, 'UNAUTHENTICATED', 'Your session expired.', { reason: 'expired' }));
    track(boot.get('/api/evaluations/EV-1'));
    await flush();
    expect(boot.getSnapshot().state).toBe('session_expired');
  });
});

describe('another tab of the same browser', () => {
  // @spec IAM-CLIENT-029, UI-NAV-SESSION-012, UI-NAV-BOOT-039
  it("clears its loaded data and shows signed_out when it receives 'signed-out', without calling logout itself", async () => {
    const hub = createBroadcastHub();
    const tabA = await startReadyTab(hub);
    const tabB = await startReadyTab(hub);
    expect(hub.openChannels(AUTH_CHANNEL).length).toBeGreaterThanOrEqual(2);
    const tabBSentBefore = tabB.fake.requests.length;

    await tabA.boot.signOut();
    await flush();

    const snapshot = tabB.boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(snapshot.user).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(snapshot.branding).toEqual(BOOTSTRAP_BRANDING);
    expect(tabB.fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(0);
    expect(tabB.fake.requests.length).toBe(tabBSentBefore);
    expect(hub.posted).toEqual([{ name: AUTH_CHANNEL, data: 'signed-out' }]);
    expectNoLoadedDataWhileSignedOut(tabB.seen);
  });

  // Data-platform design, Client Data Layer, Sign-out: the broadcast passes the shell's gate as a
  // signed_out session event does, and clears with no sign-in statement.
  // @spec DATA-LOAD-037
  it("with the shell's signed-out gate set, clears only after the gate resolves, with no signedOutReason", async () => {
    const hub = createBroadcastHub();
    const tabA = await startReadyTab(hub);
    const tabB = await startReadyTab(hub);
    let release;
    const gate = vi.fn(() => new Promise((resolve) => (release = resolve)));
    tabB.boot.setSignedOutGate(gate);

    await tabA.boot.signOut();
    await flush();

    expect(gate).toHaveBeenCalledTimes(1);
    expect(gate).toHaveBeenCalledWith({ reason: 'signed_out' });
    expect(tabB.boot.getSnapshot().state).toBe('ready');
    expect(tabB.boot.getSnapshot().bootstrap).not.toBeNull();

    release(true);
    await flush();

    const snapshot = tabB.boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(snapshot.signedOutReason).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expect(tabB.fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(0);
    expectNoLoadedDataWhileSignedOut(tabB.seen);
  });

  // @spec DATA-LOAD-037
  it("asks the gate once and clears once when two signed-out messages arrive in one burst", async () => {
    const hub = createBroadcastHub();
    const tabB = await startReadyTab(hub);
    let release;
    const gate = vi.fn(() => new Promise((resolve) => (release = resolve)));
    tabB.boot.setSignedOutGate(gate);
    const otherTab = new hub.BroadcastChannel(AUTH_CHANNEL);

    otherTab.postMessage('signed-out');
    otherTab.postMessage('signed-out');
    await flush();
    expect(gate).toHaveBeenCalledTimes(1);

    release(true);
    await flush();
    expect(tabB.boot.getSnapshot().state).toBe('signed_out');
    otherTab.close();
  });

  // @spec DATA-LOAD-037
  it('clears with no signedOutReason when the gate fails', async () => {
    const hub = createBroadcastHub();
    const tabB = await startReadyTab(hub);
    const gate = vi.fn(() => Promise.reject(new Error('gate failed')));
    tabB.boot.setSignedOutGate(gate);
    const otherTab = new hub.BroadcastChannel(AUTH_CHANNEL);

    otherTab.postMessage('signed-out');
    await flush();

    expect(gate).toHaveBeenCalledTimes(1);
    const snapshot = tabB.boot.getSnapshot();
    expect(snapshot.state).toBe('signed_out');
    expect(snapshot.signedOutReason).toBeNull();
    expect(snapshot.bootstrap).toBeNull();
    expectNoLoadedDataWhileSignedOut(tabB.seen);
    otherTab.close();
  });

  // @spec DATA-LOAD-037
  it('asks the gate once and clears exactly once for a burst of a signed-out message and a signed_out session event', async () => {
    const hub = createBroadcastHub();
    const fake = scriptLiveRoutes(scriptSignedInQas(createFakeApi()));
    const sources = createFakeEventSources();
    const boot = createBoot(liveBootOptions({ fake, hub, sources }));
    boots.push(boot);
    const seen = trackSnapshots(boot);
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    const stream = sources.latest();
    stream.open();
    await flush();

    let release;
    const gate = vi.fn(() => new Promise((resolve) => (release = resolve)));
    boot.setSignedOutGate(gate);
    const otherTab = new hub.BroadcastChannel(AUTH_CHANNEL);

    otherTab.postMessage('signed-out');
    stream.emit('session', { reason: 'signed_out' });
    await flush();
    expect(gate).toHaveBeenCalledTimes(1);
    expect(boot.getSnapshot().state).toBe('ready');

    release(true);
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');
    const entries = seen.snapshots.filter((snapshot, i) => snapshot.state === 'signed_out' && seen.snapshots[i - 1]?.state !== 'signed_out');
    expect(entries, 'one transition into signed_out').toHaveLength(1);
    expectNoLoadedDataWhileSignedOut(seen);
    otherTab.close();
  });

  // The tab holding the live stream, its stream closed and its session check refused before the other tab's logout is answered.
  async function startStreamTab(hub) {
    const fake = scriptLiveRoutes(scriptSignedInQas(createFakeApi()));
    const sources = createFakeEventSources();
    const boot = createBoot(liveBootOptions({ fake, hub, sources }));
    boots.push(boot);
    const seen = trackSnapshots(boot);
    track(boot.start());
    await flush();
    const stream = sources.latest();
    stream.open();
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    return { fake, boot, seen, stream };
  }

  // @spec IAM-CLIENT-028, IAM-CLIENT-029, UI-NAV-SESSION-011
  it('signs out the tab holding the stream while the logout request is unanswered, never through session_expired', async () => {
    const hub = createBroadcastHub();
    const streamTab = await startStreamTab(hub);
    const leaving = await startReadyTab(hub);
    const logout = deferred();
    leaving.fake.on('POST', '/api/auth/logout', logout);

    track(leaving.boot.signOut());
    await flush();
    streamTab.fake.on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason: 'missing' }));
    streamTab.stream.refuse();
    await flush();

    expect(leaving.boot.getSnapshot().state).toBe('ready');
    expect(streamTab.boot.getSnapshot().state).toBe('signed_out');
    expect(streamTab.seen.snapshots.map((s) => s.state)).not.toContain('session_expired');

    logout.release(reply(204));
    await flush();
    expect(leaving.boot.getSnapshot().state).toBe('signed_out');
  });

  // @spec DATA-LOAD-041
  it.each(['missing', 'expired', 'idle_expired'])('keeps its state on a 401 %s while the gate waits, then clears', async (reason) => {
    const hub = createBroadcastHub();
    const { fake, boot, seen, stream } = await startStreamTab(hub);
    let release;
    boot.setSignedOutGate(() => new Promise((resolve) => (release = resolve)));
    const otherTab = new hub.BroadcastChannel(AUTH_CHANNEL);
    otherTab.postMessage('signed-out');
    await flush();

    fake.on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason }));
    const checks = fake.requestsTo('GET', '/api/auth/me').length;
    stream.refuse();
    await flush();
    expect(fake.requestsTo('GET', '/api/auth/me').length, 'the session check ran').toBeGreaterThan(checks);
    expect(boot.getSnapshot().state).toBe('ready');

    release(true);
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(seen.snapshots.map((s) => s.state)).not.toContain('session_expired');
    expectNoLoadedDataWhileSignedOut(seen);
    otherTab.close();
  });

  // @spec DATA-LOAD-034, DATA-LOAD-041
  it('still clears at once on a 401 deactivated while the gate waits', async () => {
    const hub = createBroadcastHub();
    const { fake, boot, stream } = await startStreamTab(hub);
    boot.setSignedOutGate(() => new Promise(() => {}));
    const otherTab = new hub.BroadcastChannel(AUTH_CHANNEL);
    otherTab.postMessage('signed-out');
    await flush();
    fake.on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', 'Your access was revoked.', { reason: 'deactivated' }));
    stream.refuse();
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(boot.getSnapshot().signedOutReason).toBe('deactivated');

    // The unanswered gate belongs to the cleared session: the next one can expire as usual.
    fake.on('POST', '/api/auth/login', reply(200, AUTH_ME_QA_LEAD)).on('GET', '/api/auth/me', reply(200, AUTH_ME_QA_LEAD));
    fake.on('GET', '/api/bootstrap', reply(200, bootstrapWith((b) => { b.data.user = { ...AUTH_ME_QA_LEAD.data.user }; })));
    track(boot.signIn({ email: 'qa.lead@test.local', password: 'another long passphrase' }));
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    fake.on('GET', '/api/evaluations/EV-1', replyError(401, 'UNAUTHENTICATED', 'Your session expired.', { reason: 'expired' }));
    track(boot.get('/api/evaluations/EV-1'));
    await flush();
    expect(boot.getSnapshot().state).toBe('session_expired');
    otherTab.close();
  });

  // @spec IAM-CLIENT-029, UI-NAV-SESSION-012
  it("sends no create after receiving 'signed-out'", async () => {
    const hub = createBroadcastHub();
    const tabA = await startReadyTab(hub);
    const tabB = await startReadyTab(hub);

    await tabA.boot.signOut();
    await flush();
    const create = track(tabB.boot.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a' }));
    await flush();

    expect(create.status).toBe('rejected');
    expect(tabB.fake.requestsTo('POST', '/api/evaluations')).toHaveLength(0);
  });
});
