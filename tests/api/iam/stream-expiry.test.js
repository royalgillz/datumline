// @vitest-environment node
//
// API tests for the session expiry timer on live-update streams (sub-slice
// 2b), against the in-process server with the real IAM component, real
// sign-in cookies and the manual clock.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md
// (Sessions and the live-update stream; Inactivity Timeout, Streams; Request
// Pipeline and Session Checks):
//   - when GET /api/events opens, the server sets a timer for the session's
//     absoluteExpiresAtIso, or for the earlier of it and idleExpiresAtIso
//     where GL_IDLE_TIMEOUT_MINUTES is set, and closes the stream when it
//     fires;
//   - the browser's reconnect then meets 401 UNAUTHENTICATED with reason
//     `expired` (absolute deadline) or `idle_expired` (idle deadline);
//   - the stream itself is not interactive, so opening it moves nothing, but
//     an interactive request on the same session moves the idle deadline and
//     the server recomputes the timer of that session's open streams.
//
// How time works here: the manual clock gives the server's notion of "now",
// and the timer is a real timer for the time left until the deadline, so a
// stream opened 1 s before the deadline closes about 1 s later in real time.
// Before reconnecting, the test moves the manual clock past the deadline,
// as real time would have.
//
// Test data only: every user below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ABSOLUTE_LIFETIME_MS,
  isoAfterStart,
  PIPELINE_USERS,
  PROBE_PATH,
  signInUser,
  startPipelineServer,
} from '../../helpers/server/iam-pipeline-server.js';
import { BACKGROUND_HEADER } from '../../helpers/server/session-client.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_MS } from '../../helpers/server/timings.js';

const QAS = PIPELINE_USERS.qas;

const MINUTE_MS = 60 * 1000;
const IDLE_MS = 15 * MINUTE_MS;
const IDLE_ENV = Object.freeze({ GL_IDLE_TIMEOUT_MINUTES: '15' });
const CLOSE_WAIT_MS = 2000;
const EVENT_WAIT_MS = 3000;

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Opens GET /api/events with the session cookie and expectedUserId (the response may be an error). */
async function openStream(server, signedIn) {
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(signedIn.user.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: signedIn.cookie } });
  openStreams.push(stream);
  return stream;
}

/** Resolves to the real milliseconds until the server closes the stream, or rejects after `timeoutMs`. */
async function msUntilClosed(stream, startedAt, timeoutMs = CLOSE_WAIT_MS) {
  let message = null;
  try {
    await stream.waitFor(() => false, timeoutMs);
  } catch (error) {
    message = error.message;
  }
  expect(message).toMatch(/closed before/);
  return Date.now() - startedAt;
}

/** Asserts the stream is still open after `waitMs`: a heartbeat arrives after the wait. */
async function expectStreamOpenAfter(stream, waitMs) {
  await sleep(waitMs);
  const from = stream.events.length;
  const heartbeat = await stream.waitFor((e, i) => i >= from && e.event === 'heartbeat', EVENT_WAIT_MS);
  expect(heartbeat.event).toBe('heartbeat');
}

function expectUnauthenticated(response, reason) {
  return expectErrorEnvelope(response, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason }, exactDetails: true });
}

describe('absolute deadline', () => {
  // @spec IAM-STREAM-001, IAM-STREAM-003
  it('closes a stream opened 1 s before the absolute deadline within 2 s, and the reconnect gets 401 expired', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const deadlineIso = isoAfterStart(ABSOLUTE_LIFETIME_MS);
    expect(qas.session.absoluteExpiresAtIso).toBe(deadlineIso);

    server.clock.set(new Date(Date.parse(deadlineIso) - 1000).toISOString());
    const startedAt = Date.now();
    const stream = await openStream(server, qas);
    expect(stream.response.status).toBe(200);

    const elapsed = await msUntilClosed(stream, startedAt);
    // The timer fires at the deadline, not at once.
    expect(elapsed).toBeGreaterThanOrEqual(800);

    // Real time has reached the deadline: move the manual clock past it and reconnect.
    server.clock.set(new Date(Date.parse(deadlineIso) + 1).toISOString());
    const reconnect = await openStream(server, qas);
    expectUnauthenticated(reconnect.response, 'expired');
  });

  // @spec IAM-STREAM-001
  it('keeps a stream open while the absolute deadline is hours away', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(MINUTE_MS));
    const stream = await openStream(server, qas);
    expect(stream.response.status).toBe(200);
    await expectStreamOpenAfter(stream, 2500);
  });

  // @spec IAM-STREAM-001, IAM-STREAM-003
  it('closes every stream of the session at the deadline', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const deadlineMs = START_MS + ABSOLUTE_LIFETIME_MS;

    server.clock.set(new Date(deadlineMs - 1000).toISOString());
    const startedAt = Date.now();
    const first = await openStream(server, qas);
    const second = await openStream(server, qas);
    expect(first.response.status).toBe(200);
    expect(second.response.status).toBe(200);

    await msUntilClosed(first, startedAt);
    await msUntilClosed(second, startedAt, 500);
  });
});

describe('idle deadline (GL_IDLE_TIMEOUT_MINUTES set)', () => {
  // @spec IAM-STREAM-001, IAM-STREAM-003
  it('closes a stream at the idle deadline when it comes before the absolute deadline, and the reconnect gets 401 idle_expired', async () => {
    const server = await startPipelineServer({ env: IDLE_ENV });
    const qas = await signInUser(server, QAS);
    expect(qas.session.idleExpiresAtIso).toBe(isoAfterStart(IDLE_MS));
    expect(qas.session.absoluteExpiresAtIso).toBe(isoAfterStart(ABSOLUTE_LIFETIME_MS));

    server.clock.set(isoAfterStart(IDLE_MS - 1000));
    const startedAt = Date.now();
    const stream = await openStream(server, qas);
    expect(stream.response.status).toBe(200);

    const elapsed = await msUntilClosed(stream, startedAt);
    expect(elapsed).toBeGreaterThanOrEqual(800);

    server.clock.set(isoAfterStart(IDLE_MS + 1));
    const reconnect = await openStream(server, qas);
    expectUnauthenticated(reconnect.response, 'idle_expired');
  });

  // @spec IAM-STREAM-002, IAM-STREAM-001
  it('recomputes the timer of an open stream when an interactive request moves the idle deadline, so the stream stays open', async () => {
    const server = await startPipelineServer({ env: IDLE_ENV });
    const qas = await signInUser(server, QAS);

    server.clock.set(isoAfterStart(IDLE_MS - 1500));
    const stream = await openStream(server, qas);
    expect(stream.response.status).toBe(200);

    // An interactive request on the same session: the idle deadline moves to now plus 15 minutes.
    const probe = await qas.client.get(PROBE_PATH);
    expect(probe.status).toBe(200);
    const me = await qas.client.expecting(null).background('/api/auth/me');
    expect(me.body.data.session.idleExpiresAtIso).toBe(isoAfterStart(2 * IDLE_MS - 1500));

    await expectStreamOpenAfter(stream, 2500);
  });

  // @spec IAM-STREAM-002, IAM-STREAM-003
  it('keeps the timer when only a background request arrives, so the stream closes at the idle deadline', async () => {
    const server = await startPipelineServer({ env: IDLE_ENV });
    const qas = await signInUser(server, QAS);

    server.clock.set(isoAfterStart(IDLE_MS - 1500));
    const startedAt = Date.now();
    const stream = await openStream(server, qas);
    expect(stream.response.status).toBe(200);

    const background = await qas.client.get(PROBE_PATH, { headers: { [BACKGROUND_HEADER]: '1' } });
    expect(background.status).toBe(200);

    const elapsed = await msUntilClosed(stream, startedAt, 2500);
    expect(elapsed).toBeGreaterThanOrEqual(1200);
  });
});
