// Unit tests for the sign-out pending-intent rule of the client boot,
// src/data/boot.js (sub-slice 4a, area A6): sign-out waits for in-flight
// intents, lists failed unsent intents for confirmation, and only then calls
// POST /api/auth/logout.
//
// Staged under tests/_pending/unit/data/; the 4a pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Boot and load lifecycle: "Ready --> SignedOut: sign out (after pending
// intents are settled)"; Sign-out: "Sign-out waits for in-flight intents
// (P-37). If any intent is failed and unsent, the client lists them and asks
// for confirmation before discarding them; then it clears the cache"), the
// identity-access design (Client behavior: "Sign-out calls POST
// /api/auth/logout (after DATA's pending-intent rule)") and decision G67 in
// docs/research/slice4/decisions-4.md (the boot sign-out rule).
//
// Module contract under test:
//   boot.signOut({ confirmDiscard }): while Ready, first waits until no intent
//     is saving; then, when any intent is failed, calls
//     confirmDiscard(failedIntents) once, where failedIntents lists each
//     failed intent as { key, action, failure } (the shape of
//     boot.intents.get(key)), and waits for its answer (a boolean or a promise
//     of one). false keeps the user signed in: no logout request, no
//     'signed-out' broadcast, the boot stays ready and the intents stay.
//     true (or no failed intent, when confirmDiscard is not called) discards
//     the intents and continues with the slice-2 sign-out: POST
//     /api/auth/logout, clear, broadcast. The dialog that asks is the UI half,
//     UI-NAV-SESSION-008 (area A8).
//   Intents are created through the boot's intent module: G67 names the
//   slice-4 entry `send`, slice 3 named it `submit`, both taking
//   { action, path, body } and returning { key, promise }.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name and ID is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { createFakeEventSources, liveBootOptions, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import {
  bootOptions,
  createBroadcastHub,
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
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';

const NOTIF_ID = 'NOTIF-01JA4M3Z8K0000000000000001';
const OTHER_NOTIF_ID = 'NOTIF-01JA4M3Z8K0000000000000002';
const MARK_READ_PATH = `/api/notifications/${NOTIF_ID}/actions/markRead`;
const OTHER_MARK_READ_PATH = `/api/notifications/${OTHER_NOTIF_ID}/actions/markRead`;
const LOGOUT = 'POST /api/auth/logout';

function notification(id, version) {
  return { id, version, recipientUserId: QAS_ID, readAtIso: '2026-10-08T16:00:00.000Z' };
}

function actionBody(record) {
  return { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } };
}

const MARK_READ_OK = reply(200, actionBody(notification(NOTIF_ID, 3)));

let fake;
let hub;
let boot;

/** A ready QAS boot whose logout answers 204. */
async function readyBoot() {
  fake = scriptSignedInQas(createFakeApi());
  fake.on('POST', '/api/auth/logout', reply(204));
  hub = createBroadcastHub();
  boot = createBoot(bootOptions({ fake, hub }));
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state).toBe('ready');
}

/** Start one markRead intent through the boot's intent module. */
function sendIntent(path = MARK_READ_PATH) {
  const intents = boot.intents;
  const start = intents.send ?? intents.submit;
  return start({ action: 'markRead', path, body: { baseVersion: 2 } });
}

beforeEach(() => {
  useBootClock();
});

afterEach(() => {
  boot?.dispose();
  boot = undefined;
  vi.useRealTimers();
});

describe('sign-out with an intent in flight', () => {
  // @spec DATA-LOAD-018, IAM-CLIENT-026
  it('waits for the intent to settle before calling logout and moving to signed_out', async () => {
    await readyBoot();
    const gate = deferred();
    fake.on('POST', MARK_READ_PATH, gate);
    const intent = sendIntent();
    const sent = track(intent.promise);
    await flush();
    const confirmDiscard = vi.fn(() => true);

    const signOut = track(boot.signOut({ confirmDiscard }));
    await flush();

    expect(signOut.status).toBe('pending');
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(0);
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);

    gate.release(MARK_READ_OK);
    await flush();

    // The intent was not cut short: it settled as saved, and only then did logout go out.
    expect(sent.status).toBe('fulfilled');
    expect(confirmDiscard).not.toHaveBeenCalled();
    expect(fake.paths().filter((p) => p === `POST ${MARK_READ_PATH}` || p === LOGOUT)).toEqual([`POST ${MARK_READ_PATH}`, LOGOUT]);
    expect(signOut.status).toBe('fulfilled');
    expect(boot.getSnapshot().state).toBe('signed_out');
  });

  // @spec DATA-LOAD-018, DATA-LOAD-019, IAM-CLIENT-026
  it('lists an in-flight intent that settles as failed for confirmation, after it settles and before logout', async () => {
    await readyBoot();
    const gate = deferred();
    fake.on('POST', MARK_READ_PATH, gate);
    const intent = sendIntent();
    track(intent.promise);
    await flush();
    const logoutsWhenAsked = [];
    const confirmDiscard = vi.fn((failed) => {
      logoutsWhenAsked.push(fake.requestsTo('POST', '/api/auth/logout').length);
      return failed.length > 0;
    });

    track(boot.signOut({ confirmDiscard }));
    await flush();
    expect(confirmDiscard).not.toHaveBeenCalled();

    gate.release(replyError(503, 'STORE_BUSY', 'The data store is busy. Try again.'));
    await flush();

    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    const [failed] = confirmDiscard.mock.calls[0];
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ key: intent.key, action: 'markRead', failure: { code: 'STORE_BUSY' } });
    expect(logoutsWhenAsked).toEqual([0]);
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1);
    expect(boot.getSnapshot().state).toBe('signed_out');
  });
});

describe('sign-out with failed unsent intents', () => {
  /** A ready boot holding one saved and one failed (no response) markRead intent. */
  async function bootWithFailedIntent() {
    await readyBoot();
    fake.on('POST', OTHER_MARK_READ_PATH, reply(200, actionBody(notification(OTHER_NOTIF_ID, 3))));
    fake.on('POST', MARK_READ_PATH, networkError());
    const saved = sendIntent(OTHER_MARK_READ_PATH);
    const failed = sendIntent(MARK_READ_PATH);
    track(saved.promise);
    track(failed.promise);
    await flush();
    expect(boot.intents.get(saved.key).state).toBe('saved');
    expect(boot.intents.get(failed.key).state).toBe('failed');
    return { saved, failed };
  }

  // @spec DATA-LOAD-019, IAM-CLIENT-026
  it('lists only the failed intents and asks for confirmation before calling logout', async () => {
    const { failed } = await bootWithFailedIntent();
    let logoutsWhenAsked = null;
    const confirmDiscard = vi.fn(() => {
      logoutsWhenAsked = fake.requestsTo('POST', '/api/auth/logout').length;
      return true;
    });

    await boot.signOut({ confirmDiscard });
    await flush();

    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    const [listed] = confirmDiscard.mock.calls[0];
    expect(listed.map((intent) => intent.key)).toEqual([failed.key]);
    expect(listed[0]).toMatchObject({ key: failed.key, action: 'markRead', failure: { code: 'NETWORK_ERROR' } });
    expect(logoutsWhenAsked).toBe(0);
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1);
    expect(boot.getSnapshot().state).toBe('signed_out');
    // Confirmed: the failed intent is discarded, never sent again.
    expect(boot.intents.get(failed.key)).toBeUndefined();
    expect(fake.requestsTo('POST', MARK_READ_PATH)).toHaveLength(1);
  });

  // @spec DATA-LOAD-019, IAM-CLIENT-026
  it('keeps the user signed in with the failed intent kept when the confirmation is declined', async () => {
    const { failed } = await bootWithFailedIntent();
    const confirmDiscard = vi.fn(async () => false);

    track(boot.signOut({ confirmDiscard }));
    await flush();

    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(0);
    expect(hub.posted).toEqual([]);
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);
    expect(boot.intents.get(failed.key)).toMatchObject({ key: failed.key, state: 'failed' });

    // The kept intent can still be retried under its own key.
    fake.on('POST', MARK_READ_PATH, MARK_READ_OK);
    const retried = track(boot.intents.retry(failed.key).promise);
    await flush();
    expect(retried.status).toBe('fulfilled');
    const keys = fake.requestsTo('POST', MARK_READ_PATH).map((request) => request.headers['idempotency-key']);
    expect(keys).toEqual([failed.key, failed.key]);
  });

  // @spec DATA-LOAD-019
  it('asks nothing when no intent is failed', async () => {
    await readyBoot();
    fake.on('POST', MARK_READ_PATH, MARK_READ_OK);
    track(sendIntent().promise);
    await flush();
    const confirmDiscard = vi.fn(() => false);

    await boot.signOut({ confirmDiscard });
    await flush();

    expect(confirmDiscard).not.toHaveBeenCalled();
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1);
    expect(boot.getSnapshot().state).toBe('signed_out');
  });
});

// The shell's gate before a signed_out clear (decision G64, contract
// "C: cache hold, version gate and sign-out"): boot.setSignedOutGate(fn).
describe('a signed_out session event with the shell gate set', () => {
  async function liveReadyBoot() {
    fake = scriptLiveRoutes(scriptSignedInQas(createFakeApi()));
    const sources = createFakeEventSources();
    boot = createBoot(liveBootOptions({ fake, sources }));
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    const stream = sources.latest();
    stream.open();
    await flush();
    return stream;
  }

  // @spec DATA-LIVE-027, IAM-CLIENT-031
  it('clears to signed_out only after the gate resolves, and at once again once the gate is removed', async () => {
    const stream = await liveReadyBoot();
    const gate = deferred();
    const seen = [];
    boot.setSignedOutGate((info) => {
      seen.push(info);
      return gate.promise;
    });

    stream.emit('session', { reason: 'signed_out' });
    await flush();
    expect(seen).toEqual([{ reason: 'signed_out' }]);
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().user.id).toBe(QAS_ID);

    // A second event while the gate is open asks nothing more.
    stream.emit('session', { reason: 'signed_out' });
    await flush();
    expect(seen).toHaveLength(1);

    gate.release(true);
    await flush();
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(boot.getSnapshot().signedOutReason).toBe('signed_out');
  });

  // @spec DATA-LIVE-027
  it('clears at once on deactivated even with a gate set', async () => {
    const stream = await liveReadyBoot();
    const gateFn = vi.fn(() => new Promise(() => {}));
    boot.setSignedOutGate(gateFn);

    stream.emit('session', { reason: 'deactivated' });
    await flush();
    expect(gateFn).not.toHaveBeenCalled();
    expect(boot.getSnapshot().state).toBe('signed_out');
    expect(boot.getSnapshot().signedOutReason).toBe('deactivated');
  });
});
