// @vitest-environment node
//
// IAM's use of DATA's live hub for session events and stream closing
// (sub-slice 2b), against the in-process server with the real IAM component,
// real sign-in cookies and the manual clock.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md
// (Sessions and the live-update stream: DATA's live hub owns the open
// streams, and IAM addresses them through sendToUser and closeStreams;
// Decisions & Alternatives "Session events and stream closing") and
// docs/intent/data-platform/data-platform-design.md (Session events and
// stream closing):
//   - a role or program change uses sendToUser alone;
//   - a deactivation sends its event with sendToUser and then closes the
//     user's streams with closeStreams({ userId });
//   - a session's expiry timer closes that session's streams with
//     closeStreams({ sessionId }), leaving the user's other sessions open;
//   - IAM keeps no stream registry of its own: every stream it closes is
//     closed through the hub.
//
// The calls are observed by wrapping createLiveHub (server/live/sse.js, the
// Module Map's hub factory) with vi.mock: the wrapper records each
// sendToUser and closeStreams call and then calls the hub's own function, so
// the streams behave as they do in production.
//
// Test data only: every user below is fictional.

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ABSOLUTE_LIFETIME_MS,
  commitInactive,
  commitUserChange,
  isoAfterStart,
  PIPELINE_USERS,
  PROBE_PATH,
  signInUser,
  startPipelineServer,
} from '../../helpers/server/iam-pipeline-server.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const hubCalls = vi.hoisted(() => []);

vi.mock('../../../server/live/sse.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createLiveHub(options) {
      const hub = actual.createLiveHub(options);
      return {
        ...hub,
        sendToUser(userId, event) {
          hubCalls.push({ fn: 'sendToUser', userId, event });
          return hub.sendToUser(userId, event);
        },
        closeStreams(target) {
          hubCalls.push({ fn: 'closeStreams', target: { ...target } });
          return hub.closeStreams(target);
        },
      };
    },
  };
});

const QAS = PIPELINE_USERS.qas;
const OPS_LEAD = PIPELINE_USERS.opsLead;
const HOUR_MS = 60 * 60 * 1000;
const EVENT_WAIT_MS = 3000;
const CLOSE_WAIT_MS = 2500;

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  hubCalls.splice(0);
  await closeAllTestServers();
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openStream(server, signedIn) {
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(signedIn.user.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: signedIn.cookie } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

async function expectStreamClosed(stream, timeoutMs = CLOSE_WAIT_MS) {
  let message = null;
  try {
    await stream.waitFor(() => false, timeoutMs);
  } catch (error) {
    message = error.message;
  }
  expect(message).toMatch(/closed before/);
}

async function expectStreamOpen(stream, waitMs = 300) {
  await sleep(waitMs);
  const from = stream.events.length;
  const heartbeat = await stream.waitFor((e, i) => i >= from && e.event === 'heartbeat', EVENT_WAIT_MS);
  expect(heartbeat.event).toBe('heartbeat');
}

/** The session ID IAM put on the Actor of this signed-in client (via the probe route). */
async function sessionIdOf(server, signedIn) {
  const res = await signedIn.client.get(PROBE_PATH);
  expect(res.status).toBe(200);
  const sessionId = server.probe.seen.at(-1).actor.sessionId;
  expect(typeof sessionId).toBe('string');
  return sessionId;
}

function callsOf(fn) {
  return hubCalls.filter((c) => c.fn === fn);
}

describe('session events through the live hub', () => {
  // @spec IAM-STREAM-009
  it('sends a role change through sendToUser alone, to that user', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const stream = await openStream(server, qas);

    await commitUserChange(server, QAS.id, { role: 'qa_lead' });
    const event = await stream.next('session', EVENT_WAIT_MS);
    expect(event.data).toEqual({ reason: 'role_changed' });

    const sends = callsOf('sendToUser');
    expect(sends.map((c) => c.userId)).toEqual([QAS.id]);
    expect(callsOf('closeStreams')).toEqual([]);
    await expectStreamOpen(stream);
  });

  // @spec IAM-STREAM-009
  it('sends deactivated through sendToUser and then closes the user\'s streams with closeStreams({ userId })', async () => {
    const server = await startPipelineServer();
    const opsLead = await signInUser(server, OPS_LEAD);
    const stream = await openStream(server, opsLead);

    await commitInactive(server, OPS_LEAD.id);
    const event = await stream.next('session', EVENT_WAIT_MS);
    expect(event.data).toEqual({ reason: 'deactivated' });
    await expectStreamClosed(stream);

    const relevant = hubCalls.filter((c) => c.userId === OPS_LEAD.id || c.target?.userId === OPS_LEAD.id);
    expect(relevant.map((c) => c.fn)).toEqual(['sendToUser', 'closeStreams']);
    expect(relevant[1].target).toEqual({ userId: OPS_LEAD.id });
  });
});

describe('stream expiry through the live hub', () => {
  // @spec IAM-STREAM-009
  it('closes an expiring session\'s streams with closeStreams({ sessionId }) and leaves the user\'s other session open', async () => {
    const server = await startPipelineServer();
    const early = await signInUser(server, QAS);
    const earlySessionId = await sessionIdOf(server, early);

    // A second session of the same user, signed in an hour later, expires an hour later.
    server.clock.set(isoAfterStart(HOUR_MS));
    const late = await signInUser(server, QAS);
    const lateSessionId = await sessionIdOf(server, late);
    expect(lateSessionId).not.toBe(earlySessionId);

    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS - 1000));
    const earlyStream = await openStream(server, early);
    const lateStream = await openStream(server, late);

    await expectStreamClosed(earlyStream);
    await expectStreamOpen(lateStream);

    const closes = callsOf('closeStreams');
    expect(closes.map((c) => c.target)).toContainEqual({ sessionId: earlySessionId });
    expect(closes.map((c) => c.target)).not.toContainEqual({ sessionId: lateSessionId });
    expect(closes.map((c) => c.target)).not.toContainEqual({ userId: QAS.id });
  });
});
