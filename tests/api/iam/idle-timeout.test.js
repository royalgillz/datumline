// @vitest-environment node
//
// API tests for the server side of the inactivity timeout (identity-access
// design, Inactivity Timeout; Request Pipeline and Session Checks; Sessions),
// against the in-process server with the real IAM component built with
// GL_IDLE_TIMEOUT_MINUTES=15, real sign-in cookies and the manual clock.
//
// Expected behavior:
//   - SessionInfo carries idleTimeoutMinutes 15 and idleExpiresAtIso, the
//     session's lastActivityAtIso plus 15 minutes, in the sign-in response and
//     in GET /api/auth/me;
//   - a request is interactive unless it carries X-Groundline-Background: 1
//     or is the live-update stream; only interactive requests and
//     POST /api/auth/activity move lastActivityAtIso;
//   - a request after lastActivityAtIso plus 15 minutes is 401
//     UNAUTHENTICATED, reason idle_expired, message "You were signed out after
//     15 minutes of inactivity.", the session is destroyed and a
//     user.session_expired event with details.expiry "idle" is written;
//   - POST /api/auth/activity runs the full pipeline and never revives an
//     expired session;
//   - the absolute deadline is checked before the idle deadline, and the idle
//     deadline before the credentials and status checks.
//
// Test data only.

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ABSOLUTE_LIFETIME_MS,
  auditEventsOf,
  bumpSessionEpoch,
  commitInactive,
  isoAfterStart,
  PIPELINE_USERS,
  PROBE_PATH,
  settle,
  signInUser,
  startPipelineServer,
  waitForAuditEvents,
} from '../../helpers/server/iam-pipeline-server.js';
import { BACKGROUND_HEADER } from '../../helpers/server/session-client.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS = PIPELINE_USERS.qas;
const ADMIN = PIPELINE_USERS.admin;
const OPS_LEAD = PIPELINE_USERS.opsLead;

const MINUTE_MS = 60 * 1000;
const IDLE_MS = 15 * MINUTE_MS;
const IDLE_ENV = Object.freeze({ GL_IDLE_TIMEOUT_MINUTES: '15' });
const IDLE_MESSAGE = 'You were signed out after 15 minutes of inactivity.';

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function startIdleServer() {
  return startPipelineServer({ env: IDLE_ENV });
}

/** idleExpiresAtIso as GET /api/auth/me reports it, read as a background request (moves nothing). */
async function idleDeadlineOf(client) {
  const res = await client.expecting(null).background('/api/auth/me');
  expect(res.status).toBe(200);
  expect(res.body.data.session.idleTimeoutMinutes).toBe(15);
  return res.body.data.session.idleExpiresAtIso;
}

function expectIdleExpired(res) {
  const error = expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason: 'idle_expired' }, exactDetails: true });
  expect(error.message).toBe(IDLE_MESSAGE);
  return error;
}

function expectUnauthenticated(res, reason) {
  return expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason }, exactDetails: true });
}

async function expectProbeOk(res, userId) {
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ data: { userId } });
}

describe('SessionInfo with the idle timeout on', () => {
  // @spec IAM-IDLE-002
  it('returns idleTimeoutMinutes 15 and idleExpiresAtIso at sign-in plus 15 minutes in the sign-in response and auth/me', async () => {
    const server = await startIdleServer();
    const { client, session } = await signInUser(server, QAS);
    expect(session).toEqual({
      provider: 'local',
      absoluteExpiresAtIso: isoAfterStart(ABSOLUTE_LIFETIME_MS),
      idleTimeoutMinutes: 15,
      idleExpiresAtIso: isoAfterStart(IDLE_MS),
    });
    const me = await client.expecting(null).background('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.session).toEqual({
      provider: 'local',
      absoluteExpiresAtIso: isoAfterStart(ABSOLUTE_LIFETIME_MS),
      idleTimeoutMinutes: 15,
      idleExpiresAtIso: isoAfterStart(IDLE_MS),
    });
  });
});

describe('interactive and background requests', () => {
  // @spec IAM-IDLE-003, IAM-IDLE-005, IAM-STORE-008
  it('does not move the idle deadline on a request marked X-Groundline-Background: 1', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(5 * MINUTE_MS));
    await expectProbeOk(await client.get(PROBE_PATH, { headers: { [BACKGROUND_HEADER]: '1' } }), QAS.id);
    expect(await idleDeadlineOf(client)).toBe(isoAfterStart(IDLE_MS));
  });

  // @spec IAM-IDLE-003, IAM-IDLE-005, IAM-IDLE-002, IAM-STORE-008
  it('moves the idle deadline to the time of an interactive request plus 15 minutes', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(5 * MINUTE_MS));
    await expectProbeOk(await client.get(PROBE_PATH), QAS.id);
    expect(await idleDeadlineOf(client)).toBe(isoAfterStart(20 * MINUTE_MS));

    server.clock.set(isoAfterStart(12 * MINUTE_MS));
    await expectProbeOk(await client.raw('POST', PROBE_PATH, { body: {} }), QAS.id);
    expect(await idleDeadlineOf(client)).toBe(isoAfterStart(27 * MINUTE_MS));
  });

  // @spec IAM-IDLE-003, IAM-IDLE-002
  it('treats GET /api/auth/me without the background header as interactive', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(5 * MINUTE_MS));
    const me = await client.expecting(null).get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.session.idleExpiresAtIso).toBe(isoAfterStart(20 * MINUTE_MS));
  });

  // @spec IAM-IDLE-003, IAM-IDLE-005, IAM-STORE-008
  it('does not move the idle deadline when the live-update stream opens', async () => {
    const server = await startIdleServer();
    const { client, cookie } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(5 * MINUTE_MS));
    const stream = await openEventStream(`${server.url}/api/events?expectedUserId=${encodeURIComponent(QAS.id)}`, {
      headers: { Cookie: cookie },
    });
    openStreams.push(stream);
    expect(stream.response.status).toBe(200);
    stream.close();
    expect(await idleDeadlineOf(client)).toBe(isoAfterStart(IDLE_MS));
  });

  // @spec IAM-IDLE-005, IAM-IDLE-007
  it('moves the idle deadline on POST /api/auth/activity, even when marked as background', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(10 * MINUTE_MS));
    const activity = await client.raw('POST', '/api/auth/activity', { body: {} });
    expect([200, 204]).toContain(activity.status);
    expect(await idleDeadlineOf(client)).toBe(isoAfterStart(25 * MINUTE_MS));

    server.clock.set(isoAfterStart(20 * MINUTE_MS));
    const marked = await client.raw('POST', '/api/auth/activity', { body: {}, headers: { [BACKGROUND_HEADER]: '1' } });
    expect([200, 204]).toContain(marked.status);
    expect(await idleDeadlineOf(client)).toBe(isoAfterStart(35 * MINUTE_MS));
  });

  // @spec IAM-IDLE-003, IAM-IDLE-006
  it('keeps a session alive through steady interactive use past the first 15 minutes', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    for (let minutes = 10; minutes <= 60; minutes += 10) {
      server.clock.set(isoAfterStart(minutes * MINUTE_MS));
      await expectProbeOk(await client.get(PROBE_PATH), QAS.id);
    }
    expect(await idleDeadlineOf(client)).toBe(isoAfterStart(75 * MINUTE_MS));
  });
});

describe('idle expiry', () => {
  // @spec IAM-IDLE-006, IAM-PIPE-024, IAM-SESS-002, DATA-ERR-010, IAM-AUDIT-001
  it('answers 401 idle_expired 15 minutes plus 1 ms after the last activity, destroys the session and writes user.session_expired with expiry idle', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(5 * MINUTE_MS));
    await expectProbeOk(await client.get(PROBE_PATH), QAS.id);

    // Last activity at +5 min: the deadline is +20 min.
    server.clock.set(isoAfterStart(20 * MINUTE_MS - 1));
    await expectProbeOk(await client.get(PROBE_PATH, { headers: { [BACKGROUND_HEADER]: '1' } }), QAS.id);
    expect(await auditEventsOf(server, { action: 'user.session_expired' })).toHaveLength(0);

    server.clock.set(isoAfterStart(20 * MINUTE_MS + 1));
    const expiredAtIso = server.clock.nowIso();
    expectIdleExpired(await client.get(PROBE_PATH));

    const events = await waitForAuditEvents(server, { action: 'user.session_expired' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'user.session_expired',
      entityType: 'user',
      entityId: QAS.id,
      atIso: expiredAtIso,
      details: { expiry: 'idle' },
    });

    // The session record is gone: the same cookie now maps to nothing.
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    await settle();
    expect(await auditEventsOf(server, { action: 'user.session_expired' })).toHaveLength(1);
  });

  // @spec IAM-IDLE-006, IAM-IDLE-003
  it('expires a background request that arrives after the idle deadline too', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(IDLE_MS + 1));
    expectIdleExpired(await client.get(PROBE_PATH, { headers: { [BACKGROUND_HEADER]: '1' } }));
  });

  // @spec IAM-IDLE-006, IAM-PIPE-024
  it('answers GET /api/auth/me after the idle deadline with 401 idle_expired', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(IDLE_MS + 1));
    expectIdleExpired(await client.expecting(null).background('/api/auth/me'));
  });

  // @spec IAM-IDLE-007, IAM-PIPE-024
  it('answers POST /api/auth/activity after the idle deadline with 401 idle_expired and does not revive the session', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(IDLE_MS + 1));
    expectIdleExpired(await client.raw('POST', '/api/auth/activity', { body: {} }));
    expectUnauthenticated(await client.raw('POST', '/api/auth/activity', { body: {} }), 'missing');
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    const events = await waitForAuditEvents(server, { action: 'user.session_expired' });
    expect(events).toHaveLength(1);
    expect(events[0].details.expiry).toBe('idle');
  });

  // @spec IAM-IDLE-006
  it('measures the idle deadline per session', async () => {
    const server = await startIdleServer();
    const quiet = await signInUser(server, QAS);
    const busy = await signInUser(server, ADMIN);
    server.clock.set(isoAfterStart(10 * MINUTE_MS));
    await expectProbeOk(await busy.client.get(PROBE_PATH), ADMIN.id);
    server.clock.set(isoAfterStart(IDLE_MS + 1));
    expectIdleExpired(await quiet.client.get(PROBE_PATH));
    await expectProbeOk(await busy.client.get(PROBE_PATH), ADMIN.id);
  });
});

describe('order of the deadline checks', () => {
  // @spec IAM-PIPE-023, IAM-PIPE-009, IAM-SESS-002
  it('answers expired, not idle_expired, when both the absolute and the idle deadlines have passed', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS + 1));
    expectUnauthenticated(await client.get(PROBE_PATH), 'expired');
    const events = await waitForAuditEvents(server, { action: 'user.session_expired' });
    expect(events).toHaveLength(1);
    expect(events[0].details.expiry).toBe('absolute');
  });

  // @spec IAM-PIPE-023, IAM-PIPE-024, IAM-PIPE-011
  it('answers idle_expired, not missing, when the idle deadline passed and the epoch was also incremented', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await bumpSessionEpoch(server, OPS_LEAD.id);
    server.clock.set(isoAfterStart(IDLE_MS + 1));
    expectIdleExpired(await client.get(PROBE_PATH));
  });

  // @spec IAM-PIPE-023, IAM-PIPE-024, IAM-PIPE-012
  it('answers idle_expired, not deactivated, when the idle deadline passed and the user is also inactive', async () => {
    const server = await startIdleServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await commitInactive(server, OPS_LEAD.id);
    server.clock.set(isoAfterStart(IDLE_MS + 1));
    expectIdleExpired(await client.expecting(ADMIN.id).get(PROBE_PATH));
  });
});
