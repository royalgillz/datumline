// @vitest-environment node
//
// API tests for IAM's expected-user check (identity-access design, Request
// Pipeline and Session Checks, Expected-user header; data-platform design,
// Check order step 5), against the in-process server with the real IAM
// component and real sign-in cookies.
//
// Expected behavior:
//   - every authenticated /api route other than GET /api/auth/me and
//     GET /api/events requires X-Groundline-Expected-User; absent is
//     422 VALIDATION_FAILED with fields["header.X-Groundline-Expected-User"];
//   - GET /api/events carries the expected user as the expectedUserId query
//     parameter; absent is 422 VALIDATION_FAILED with fields.expectedUserId;
//   - an expected user different from the session user is
//     409 SESSION_USER_CHANGED with details.sessionUser { id, name, role },
//     built from the current user record;
//   - neither failure ends the session.
//
// Test data only.

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ALLOWED_ORIGIN,
  commitUserChange,
  PIPELINE_USERS,
  PROBE_PATH,
  signInUser,
  startPipelineServer,
} from '../../helpers/server/iam-pipeline-server.js';
import { EXPECTED_USER_HEADER } from '../../helpers/server/session-client.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = PIPELINE_USERS.admin;
const QAS = PIPELINE_USERS.qas;
const OPS_LEAD = PIPELINE_USERS.opsLead;
const HEADER_FIELD = 'header.X-Groundline-Expected-User';

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function expectHeaderMissing(res) {
  return expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [HEADER_FIELD] });
}

function expectUserChanged(res, user) {
  return expectErrorEnvelope(res, {
    status: 409,
    code: 'SESSION_USER_CHANGED',
    fields: {},
    details: { sessionUser: { id: user.id, name: user.name, role: user.role } },
    exactDetails: true,
  });
}

async function openEvents(server, cookie, query) {
  const url = `${server.url}/api/events${query}`;
  const stream = await openEventStream(url, { headers: { Cookie: cookie } });
  openStreams.push(stream);
  return stream;
}

describe('missing expected-user header', () => {
  // @spec IAM-PIPE-013, DATA-CHECK-003
  it('answers 422 at header.X-Groundline-Expected-User on GET and POST of a non-public route', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const bare = client.expecting(null);
    expectHeaderMissing(await bare.get(PROBE_PATH));
    expectHeaderMissing(await bare.raw('POST', PROBE_PATH, { body: {} }));
    expect(server.probe.seen).toHaveLength(0);
  });

  // @spec IAM-PIPE-013, DATA-CHECK-003
  it('answers 422 at header.X-Groundline-Expected-User on every authenticated route other than auth/me and events', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, ADMIN);
    const bare = client.expecting(null);
    const requests = [
      ['POST /api/auth/activity', () => bare.raw('POST', '/api/auth/activity', { body: {} })],
      ['POST /api/auth/logout', () => bare.raw('POST', '/api/auth/logout', { body: {} })],
      ['GET /api/users', () => bare.get('/api/users')],
      [`GET /api/users/${QAS.id}`, () => bare.get(`/api/users/${QAS.id}`)],
      ['GET /api/jobs', () => bare.get('/api/jobs')],
      ['GET /api/admin/health', () => bare.get('/api/admin/health')],
      ['GET /api/changes', () => bare.get(`/api/changes?epoch=${server.repo.storeEpoch()}&sinceRev=0`)],
      ['GET /api/no-such-route', () => bare.get('/api/no-such-route')],
    ];
    for (const [label, send] of requests) {
      const res = await send();
      expect(res.status, label).toBe(422);
      expectHeaderMissing(res);
    }
    // The session survived every refusal, including the refused logout.
    const ok = await client.get(PROBE_PATH);
    expect(ok.status).toBe(200);
  });

  // @spec IAM-PIPE-013, DATA-CHECK-003
  it('keeps the session after a missing-header refusal', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    expectHeaderMissing(await client.expecting(null).get(PROBE_PATH));
    const res = await client.get(PROBE_PATH);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { userId: QAS.id } });
  });
});

describe('missing expectedUserId on the event stream', () => {
  // @spec IAM-PIPE-014, DATA-CHECK-004
  it('answers GET /api/events without expectedUserId with 422 at fields.expectedUserId', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const res = await client.expecting(null).get('/api/events');
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['expectedUserId'] });
  });

  // @spec IAM-PIPE-014, DATA-CHECK-004
  it('reads the expected user of GET /api/events only from the query, so a matching header does not replace it', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const res = await client.get('/api/events', { headers: { [EXPECTED_USER_HEADER]: QAS.id } });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['expectedUserId'] });
  });

  // @spec IAM-PIPE-014, IAM-PIPE-015
  it('opens the stream when expectedUserId names the session user', async () => {
    const server = await startPipelineServer();
    const { cookie } = await signInUser(server, QAS);
    const stream = await openEvents(server, cookie, `?expectedUserId=${encodeURIComponent(QAS.id)}`);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers['content-type']).toMatch(/^text\/event-stream/);
  });
});

describe('different expected user', () => {
  // @spec IAM-PIPE-015, DATA-CHECK-005
  it('answers 409 SESSION_USER_CHANGED with details.sessionUser when the header names another user', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    // A tab that still believes the Administrator is signed in.
    const staleTab = client.expecting(ADMIN.id);
    expectUserChanged(await staleTab.get(PROBE_PATH), QAS);
    expectUserChanged(await staleTab.raw('POST', PROBE_PATH, { body: {} }), QAS);
    expect(server.probe.seen).toHaveLength(0);
  });

  // @spec IAM-PIPE-015, DATA-CHECK-005
  it('answers 409 SESSION_USER_CHANGED when expectedUserId on GET /api/events names another user', async () => {
    const server = await startPipelineServer();
    const { cookie } = await signInUser(server, QAS);
    const stream = await openEvents(server, cookie, `?expectedUserId=${encodeURIComponent(ADMIN.id)}`);
    expect(stream.response.status).toBe(409);
    const body = stream.response.body;
    expect(body.error.code).toBe('SESSION_USER_CHANGED');
    expect(body.error.details.sessionUser).toEqual({ id: QAS.id, name: QAS.name, role: QAS.role });
    expect(body.error.fields).toEqual({});
  });

  // @spec IAM-PIPE-015, DATA-CHECK-005
  it('answers 409 for an expected user that names no user at all', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    expectUserChanged(await client.expecting('USR-00000000000000000000000000').get(PROBE_PATH), QAS);
  });

  // @spec IAM-PIPE-015
  it('builds details.sessionUser from the current user record', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await commitUserChange(server, OPS_LEAD.id, { name: 'Renamed Ops Lead', role: 'qa_lead' });
    expectUserChanged(await client.expecting(ADMIN.id).get(PROBE_PATH), { id: OPS_LEAD.id, name: 'Renamed Ops Lead', role: 'qa_lead' });
  });

  // @spec IAM-PIPE-015
  it('keeps the session after a mismatch refusal', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    expectUserChanged(await client.expecting(ADMIN.id).get(PROBE_PATH), QAS);
    const res = await client.get(PROBE_PATH);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { userId: QAS.id } });
  });

  // @spec IAM-PIPE-015, IAM-PIPE-013
  it('reports the user of the newest sign-in in this browser to a tab still holding the earlier user', async () => {
    const server = await startPipelineServer();
    const adminTab = await signInUser(server, ADMIN);
    expect((await adminTab.client.get(PROBE_PATH)).status).toBe(200);
    // The second sign-in replaces the browser's cookie; the Administrator tab
    // now sends the new cookie with its old expected user.
    const qasSignIn = await signInUser(server, QAS);
    const adminTabNow = qasSignIn.client.expecting(ADMIN.id);
    expectUserChanged(await adminTabNow.get(PROBE_PATH), QAS);
  });
});

describe('expected user with the allowed Origin', () => {
  // @spec IAM-PIPE-013
  it('passes a POST that carries the cookie, the allowed Origin and the matching expected user', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    expect(client.origin).toBe(ALLOWED_ORIGIN);
    const res = await client.raw('POST', PROBE_PATH, { body: {} });
    expect(res.status).toBe(200);
  });
});
