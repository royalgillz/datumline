// @vitest-environment node
// Per-session delivery of `signed_out` (sub-slice 10b, area B3; decisions-10
// G231; data-platform design: Live Updates, the hub's sendToSession;
// identity-access design: Sessions and the live-update stream, Writes Across
// IAM Files step 5).
//
// Expected behavior:
//   - the live hub's sendToSession(sessionId, event) writes the event to every
//     open GET /api/events stream opened by that one session and to no other
//     stream (not the same user's other sessions), writes nothing to the store
//     and is a no-op for a session with no open stream;
//   - revokeUserSessions(userId, { exceptSessionId }) in
//     server/iam/session-middleware.js (an own-password change) sends
//     `session` { reason: "signed_out" } to each revoked session through
//     sendToSession and then closes that session's streams with
//     closeStreams({ sessionId }); the kept session gets neither, no
//     user-wide send or close is made, and the revoked records are deleted
//     after the hub calls;
//   - the cleanup is best effort: when deleting the records fails, the call
//     still resolves, so the committed action is reported as successful.
//
// G231: the hub half is DATA-LIVE-044, cited beside IAM-STREAM-009 (delivery
// through the hub, no registry of IAM's own) and IAM-STREAM-004.
//
// The hub runs inside the in-process server with the real IAM component
// (startPipelineServer, tests/helpers/server/iam-pipeline-server.js), so its
// streams carry real session Actors; the hub instance is captured by
// wrapping createLiveHub with vi.mock. The middleware half uses a recording
// hub double, as tests/server/iam/session-revocation-order.test.js does.
//
// Final location: tests/server/live/send-to-session.test.js (Vitest project "server").
// Test data only: every ID is fictional.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionMiddleware } from '../../../server/iam/session-middleware.js';
import { hashSessionId } from '../../../server/iam/session-store.js';

import { PIPELINE_USERS, signInUser, startPipelineServer } from '../../helpers/server/iam-pipeline-server.js';
import { unsignCookieValue } from '../../helpers/server/iam-session-server.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const hubs = vi.hoisted(() => []);

vi.mock('../../../server/live/sse.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createLiveHub(options) {
      const hub = actual.createLiveHub(options);
      hubs.push(hub);
      return hub;
    },
  };
});

const QAS = PIPELINE_USERS.qas;
const OPS_LEAD = PIPELINE_USERS.opsLead;
const SIGNED_OUT = { event: 'session', data: { reason: 'signed_out' } };
const EVENT_WAIT_MS = 3000;
const QUIET_MS = 400;
const LONG = 60_000;

const USER_ID = 'USR-01JA4M3Z8K0000000000000001';
const SESSION_A = 'a'.repeat(64);
const SESSION_B = 'b'.repeat(64);
const SESSION_C = 'c'.repeat(64);

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  hubs.splice(0);
  await closeAllTestServers();
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sidHashOf(cookie) {
  return hashSessionId(unsignCookieValue(cookie.slice(cookie.indexOf('=') + 1)).sid);
}

async function signedIn(server, user) {
  const result = await signInUser(server, user);
  return { ...result, sidHash: sidHashOf(result.cookie) };
}

async function openStream(server, session) {
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(session.user.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

function sessionEvents(stream) {
  return stream.events.filter((e) => e.event === 'session');
}

/** A live hub double that records each call in order. */
function recordingHub() {
  const calls = [];
  return {
    calls,
    sendToUser: (userId, event) => calls.push(['sendToUser', userId, event]),
    sendToSession: (sessionId, event) => calls.push(['sendToSession', sessionId, event]),
    closeStreams: async (target) => {
      calls.push(['closeStreams', target]);
      return 1;
    },
  };
}

function middlewareWith(live, { destroyUserSessions } = {}) {
  const records = [SESSION_A, SESSION_B, SESSION_C].map((sidHash) => ({ sidHash, userId: USER_ID, provider: 'local', epoch: 1 }));
  const store = {
    peek: () => null,
    sessionsOfUser: (userId) => (userId === USER_ID ? records.map((r) => ({ ...r })) : []),
    destroyUserSessions:
      destroyUserSessions ??
      (async (userId, options) => {
        live.calls.push(['destroyUserSessions', userId, options]);
        return 2;
      }),
  };
  return createSessionMiddleware({ config: { sessionSecrets: ['a'.repeat(64)] }, store, credentialFor: () => null, live });
}

describe('live hub sendToSession', () => {
  // @spec IAM-STREAM-009, IAM-STREAM-004, DATA-LIVE-044
  it("writes the event to every stream of that session only, not the same user's other session or another user (G231)", async () => {
    const server = await startPipelineServer();
    const first = await signedIn(server, QAS);
    const second = await signedIn(server, QAS);
    const other = await signedIn(server, OPS_LEAD);
    const firstTabOne = await openStream(server, first);
    const firstTabTwo = await openStream(server, first);
    const secondTab = await openStream(server, second);
    const otherTab = await openStream(server, other);
    const hub = hubs.at(-1);
    const revBefore = server.repo.storeRev();

    const sent = hub.sendToSession(first.sidHash, SIGNED_OUT);

    expect(sent).toBe(2);
    for (const stream of [firstTabOne, firstTabTwo]) {
      const event = await stream.next('session', EVENT_WAIT_MS);
      expect(event.data).toEqual({ reason: 'signed_out' });
    }
    await sleep(QUIET_MS);
    expect(sessionEvents(secondTab)).toEqual([]);
    expect(sessionEvents(otherTab)).toEqual([]);
    // Delivery alone closes nothing and writes nothing to the store.
    const from = firstTabOne.events.length;
    await firstTabOne.waitFor((e, i) => i >= from && e.event === 'heartbeat', EVENT_WAIT_MS);
    expect(server.repo.storeRev()).toBe(revBefore);
  }, LONG);

  // @spec IAM-STREAM-009, DATA-LIVE-044
  it('is a no-op for a session with no open stream (G231)', async () => {
    const server = await startPipelineServer();
    const first = await signedIn(server, QAS);
    const tab = await openStream(server, first);
    const hub = hubs.at(-1);

    expect(hub.sendToSession('f'.repeat(64), SIGNED_OUT)).toBe(0);
    await sleep(QUIET_MS);
    expect(sessionEvents(tab)).toEqual([]);
  }, LONG);
});

describe('revokeUserSessions with exceptSessionId (own-password change)', () => {
  // @spec IAM-STREAM-004, IAM-STREAM-009, IAM-SESS-004, IAM-TXN-006
  it('sends signed_out to each revoked session, then closes its streams, then deletes the records; the kept session gets nothing', async () => {
    const live = recordingHub();
    const sessions = middlewareWith(live);

    await sessions.revokeUserSessions(USER_ID, { exceptSessionId: SESSION_B, reason: 'signed_out' });

    for (const revoked of [SESSION_A, SESSION_C]) {
      const send = live.calls.findIndex((c) => c[0] === 'sendToSession' && c[1] === revoked);
      const close = live.calls.findIndex((c) => c[0] === 'closeStreams' && c[1]?.sessionId === revoked);
      expect(send).toBeGreaterThanOrEqual(0);
      expect(live.calls[send][2]).toEqual(SIGNED_OUT);
      expect(close).toBeGreaterThan(send);
    }
    expect(live.calls.filter((c) => c[1] === SESSION_B || c[1]?.sessionId === SESSION_B)).toEqual([]);
    expect(live.calls.filter((c) => c[0] === 'sendToUser' || c[1]?.userId === USER_ID)).toEqual([]);

    const destroy = live.calls.findIndex((c) => c[0] === 'destroyUserSessions');
    expect(live.calls[destroy]).toEqual(['destroyUserSessions', USER_ID, expect.objectContaining({ exceptSessionId: SESSION_B })]);
    expect(destroy).toBe(live.calls.length - 1);
  });

  // @spec IAM-TXN-007
  it('resolves without throwing when deleting the revoked records fails, so the committed action still succeeds', async () => {
    const live = recordingHub();
    const sessions = middlewareWith(live, {
      destroyUserSessions: async () => {
        throw new Error('sessions.json could not be written');
      },
    });

    await expect(sessions.revokeUserSessions(USER_ID, { exceptSessionId: SESSION_B })).resolves.toBe(0);
    expect(live.calls.some((c) => c[0] === 'sendToSession' && c[1] === SESSION_A)).toBe(true);
  });

  // @spec IAM-TXN-007
  it('resolves without throwing when the hub fails to send', async () => {
    const live = recordingHub();
    live.sendToSession = () => {
      throw new Error('stream write failed');
    };
    const sessions = middlewareWith(live);

    await expect(sessions.revokeUserSessions(USER_ID, { exceptSessionId: SESSION_B })).resolves.toEqual(expect.any(Number));
  });
});
