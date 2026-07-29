// @vitest-environment node
//
// API tests for GET /api/auth/me (identity-access design, Sessions, Client
// behavior; Sign-in, SessionUser and SessionInfo; Expected-user header),
// against the in-process server with the real IAM component, real sign-in
// cookies and the manual clock. GL_IDLE_TIMEOUT_MINUTES is unset here; the
// idle fields with the timeout on are in idle-timeout.test.js.
//
// Expected behavior:
//   - GET /api/auth/me runs the session checks but not the expected-user
//     check: without the header, or with a header naming another user, it
//     answers 200 with the session user and leaves the comparison to the
//     client;
//   - the body is exactly { data: { user: SessionUser, session: SessionInfo } }
//     with SessionUser { id, name, email, role, programCodes, capabilities[] }
//     built from the current user record (capabilities from the shared
//     capability matrix), and SessionInfo { provider, absoluteExpiresAtIso,
//     idleTimeoutMinutes, idleExpiresAtIso } carrying the session's current
//     deadlines; with the idle timeout unset both idle fields are null.
//
// Test data only.

import { afterEach, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ABSOLUTE_LIFETIME_MS,
  ALLOWED_ORIGIN,
  commitUserChange,
  isoAfterStart,
  PIPELINE_USERS,
  signInUser,
  startPipelineServer,
} from '../../helpers/server/iam-pipeline-server.js';
import { createSessionClient } from '../../helpers/server/session-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = PIPELINE_USERS.admin;
const QAS = PIPELINE_USERS.qas;
const OPS_LEAD = PIPELINE_USERS.opsLead;

afterEach(async () => {
  await closeAllTestServers();
});

/** The body with SessionUser.capabilities sorted, so order does not matter. */
function normalized(body) {
  const copy = structuredClone(body);
  if (Array.isArray(copy?.data?.user?.capabilities)) copy.data.user.capabilities.sort();
  return copy;
}

function expectedBody(user, { absoluteExpiresAtIso, name = user.name, role = user.role, programCodes = user.programCodes, email = user.email } = {}) {
  return {
    data: {
      user: { id: user.id, name, email, role, programCodes: [...programCodes], capabilities: [...capabilitiesFor(role)].sort() },
      session: { provider: 'local', absoluteExpiresAtIso, idleTimeoutMinutes: null, idleExpiresAtIso: null },
    },
  };
}

describe('GET /api/auth/me', () => {
  // @spec IAM-PIPE-016, IAM-PIPE-026, IAM-IDLE-001
  it('answers 200 with the session user and session info when no expected-user header is sent', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const res = await client.expecting(null).get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(normalized(res.body)).toEqual(expectedBody(QAS, { absoluteExpiresAtIso: isoAfterStart(ABSOLUTE_LIFETIME_MS) }));
  });

  // @spec IAM-PIPE-017, IAM-PIPE-026
  it('answers 200 with the session user when the expected-user header names another user', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const res = await client.expecting(ADMIN.id).get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(normalized(res.body)).toEqual(expectedBody(QAS, { absoluteExpiresAtIso: isoAfterStart(ABSOLUTE_LIFETIME_MS) }));
  });

  // @spec IAM-PIPE-017
  it('answers 200 when the expected-user header names no user at all', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const res = await client.expecting('USR-00000000000000000000000000').get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(QAS.id);
  });

  // @spec IAM-PIPE-026
  it('answers the same body with the matching expected-user header', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const res = await client.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(normalized(res.body)).toEqual(expectedBody(QAS, { absoluteExpiresAtIso: isoAfterStart(ABSOLUTE_LIFETIME_MS) }));
  });

  // @spec IAM-PIPE-026, IAM-IDLE-001
  it('shapes an Administrator with an empty programCodes array and the Administrator capabilities', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, ADMIN);
    const res = await client.expecting(null).get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(normalized(res.body)).toEqual(expectedBody(ADMIN, { absoluteExpiresAtIso: isoAfterStart(ABSOLUTE_LIFETIME_MS) }));
  });

  // @spec IAM-PIPE-026
  it('matches the shape of the sign-in response', async () => {
    const server = await startPipelineServer();
    const { client, res: login } = await signInUser(server, QAS);
    const me = await client.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(normalized(me.body)).toEqual(normalized({ data: login.body.data }));
  });

  // @spec IAM-PIPE-026
  it('builds SessionUser from the current user record after a change commits', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await commitUserChange(server, OPS_LEAD.id, { name: 'Renamed Ops Lead', email: 'renamed.ops.lead@test.local', role: 'qa_lead', programCodes: [] });
    const res = await client.expecting(null).get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(normalized(res.body)).toEqual(
      expectedBody(OPS_LEAD, {
        absoluteExpiresAtIso: isoAfterStart(ABSOLUTE_LIFETIME_MS),
        name: 'Renamed Ops Lead',
        email: 'renamed.ops.lead@test.local',
        role: 'qa_lead',
        programCodes: [],
      }),
    );
  });

  // @spec IAM-PIPE-026
  it('keeps absoluteExpiresAtIso at sign-in plus 8 hours as the clock moves', async () => {
    const server = await startPipelineServer();
    server.clock.set(isoAfterStart(30 * 60 * 1000));
    const { client } = await signInUser(server, QAS);
    const expectedDeadline = isoAfterStart(30 * 60 * 1000 + ABSOLUTE_LIFETIME_MS);
    server.clock.set(isoAfterStart(3 * 60 * 60 * 1000));
    const res = await client.expecting(null).get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.data.session).toEqual({ provider: 'local', absoluteExpiresAtIso: expectedDeadline, idleTimeoutMinutes: null, idleExpiresAtIso: null });
  });

  // @spec IAM-PIPE-016, IAM-PIPE-008
  it('answers 401 missing without a session cookie, with or without an expected-user header', async () => {
    const server = await startPipelineServer();
    for (const expectedUserId of [null, QAS.id]) {
      const client = createSessionClient(server.url, { cookie: null, expectedUserId, origin: ALLOWED_ORIGIN });
      const res = await client.get('/api/auth/me');
      expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason: 'missing' }, exactDetails: true });
    }
  });

  // @spec IAM-PIPE-016, IAM-PIPE-009
  it('runs the session checks: answers 401 expired after the absolute deadline', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS + 1));
    const res = await client.expecting(null).get('/api/auth/me');
    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason: 'expired' }, exactDetails: true });
  });
});
