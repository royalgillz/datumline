// @vitest-environment node
//
// API tests for IAM's public routes and the Origin check (identity-access
// design, Request Pipeline and Session Checks, Public routes and the Origin
// check), against the in-process server with the real IAM component.
//
// Expected behavior:
//   - exactly eight routes answer without a session: GET /api/auth/config,
//     POST /api/auth/login, POST /api/auth/password/inspect,
//     POST /api/auth/password/setup, GET /api/auth/oidc/:provider/start,
//     GET /api/auth/oidc/:provider/callback, MDATA's GET /api/public/branding
//     and DATA's GET /api/health; every other /api route without a session is
//     401 UNAUTHENTICATED with details.reason "missing";
//   - the two OIDC routes answer 404 NOT_FOUND while no redirect provider is
//     enabled (IAM-IDP-004);
//   - a mutating request with no Origin, or an Origin outside
//     GL_ALLOWED_ORIGINS, is 403 ORIGIN_REJECTED, public or not, and Referer
//     is never consulted;
//   - the expected-user header and query parameter are ignored on public
//     routes.
//
// The branding route is served by the stub MDATA of iam-pipeline-server.js,
// which keeps this server to DATA, IAM and the probe; the test asserts that
// the platform serves it before the session check. The two link endpoints
// sit in a public route group and run the session check themselves, so they
// are listed among the routes that must answer 401 without a session. Both password routes answer without a session
// (never 401), and an unknown token is 422 INVALID_TOKEN (IAM-TOKEN-019).
//
// Test data only.

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ALLOWED_ORIGIN,
  FOREIGN_ORIGIN,
  PIPELINE_USERS,
  signInUser,
  startPipelineServer,
  PIPELINE_PASSWORD,
} from '../../helpers/server/iam-pipeline-server.js';
import { createSessionClient, postLogin, sessionCookieFrom } from '../../helpers/server/session-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS = PIPELINE_USERS.qas;
const BOGUS_USER_ID = 'USR-00000000000000000000000000';

afterEach(async () => {
  await closeAllTestServers();
});

/** A client with no cookie, sending the allowed Origin on mutating requests. */
function anonymous(server, expectedUserId = null) {
  return createSessionClient(server.url, { cookie: null, expectedUserId, origin: ALLOWED_ORIGIN });
}

/** Requests every public route without a session; returns [label, response] pairs. */
async function callPublicRoutes(client) {
  return [
    ['GET /api/auth/config', await client.get('/api/auth/config')],
    ['POST /api/auth/login', await client.raw('POST', '/api/auth/login', { body: { email: QAS.email, password: PIPELINE_PASSWORD } })],
    ['POST /api/auth/password/inspect', await client.raw('POST', '/api/auth/password/inspect', { body: { token: 'not-a-real-token' } })],
    [
      'POST /api/auth/password/setup',
      await client.raw('POST', '/api/auth/password/setup', { body: { token: 'not-a-real-token', password: 'A-long-enough-passphrase-2026' } }),
    ],
    ['GET /api/auth/oidc/oidc-test/start', await client.get('/api/auth/oidc/oidc-test/start')],
    ['GET /api/auth/oidc/oidc-test/callback', await client.get('/api/auth/oidc/oidc-test/callback?code=abc&state=def')],
    ['GET /api/public/branding', await client.get('/api/public/branding')],
    ['GET /api/health', await client.get('/api/health')],
  ];
}

function expectPublicAnswers(results) {
  const byLabel = Object.fromEntries(results);
  for (const [label, res] of results) {
    expect(res.status, `${label} must answer without a session`).not.toBe(401);
    if (res.status >= 400) expect(res.body?.error?.code, label).not.toBe('UNAUTHENTICATED');
  }
  expect(byLabel['GET /api/auth/config'].status).toBe(200);
  expect(byLabel['POST /api/auth/login'].status).toBe(200);
  expect(byLabel['POST /api/auth/login'].body.data.user.id).toBe(QAS.id);
  expectErrorEnvelope(byLabel['POST /api/auth/password/inspect'], { status: 422, code: 'INVALID_TOKEN' });
  expectErrorEnvelope(byLabel['POST /api/auth/password/setup'], { status: 422, code: 'INVALID_TOKEN' });
  expectErrorEnvelope(byLabel['GET /api/auth/oidc/oidc-test/start'], { status: 404, code: 'NOT_FOUND', fields: {} });
  expectErrorEnvelope(byLabel['GET /api/auth/oidc/oidc-test/callback'], { status: 404, code: 'NOT_FOUND', fields: {} });
  expect(byLabel['GET /api/public/branding'].status).toBe(200);
  expect(byLabel['GET /api/health'].status).toBe(200);
}

describe('public routes', () => {
  // @spec IAM-PIPE-002, IAM-PIPE-001
  it('answers each of the eight public routes without a session cookie', async () => {
    const server = await startPipelineServer();
    expectPublicAnswers(await callPublicRoutes(anonymous(server)));
  });

  // @spec IAM-PIPE-002, IAM-PIPE-008, IAM-PIPE-001, DATA-ERR-010
  it('answers every other /api route without a session with 401 UNAUTHENTICATED, reason missing', async () => {
    const server = await startPipelineServer();
    const client = anonymous(server, QAS.id);
    const requests = [
      ['GET /api/auth/me', () => client.get('/api/auth/me')],
      ['POST /api/auth/logout', () => client.raw('POST', '/api/auth/logout', { body: {} })],
      ['POST /api/auth/activity', () => client.raw('POST', '/api/auth/activity', { body: {} })],
      ['GET /api/users', () => client.get('/api/users')],
      [`GET /api/users/${QAS.id}`, () => client.get(`/api/users/${QAS.id}`)],
      ['GET /api/events', () => client.get(`/api/events?expectedUserId=${QAS.id}`)],
      ['GET /api/changes', () => client.get('/api/changes?epoch=01JA4M2Q7X9K3T5V8B0C6D1E2F&sinceRev=0')],
      ['GET /api/jobs', () => client.get('/api/jobs')],
      ['GET /api/admin/health', () => client.get('/api/admin/health')],
      ['GET /api/iamfix/probe', () => client.get('/api/iamfix/probe')],
      ['POST /api/iamfix/probe', () => client.raw('POST', '/api/iamfix/probe', { body: {} })],
      ['GET /api/no-such-route', () => client.get('/api/no-such-route')],
      ['GET /api/public/no-such-route', () => client.get('/api/public/no-such-route')],
      ['POST /api/users/:id/actions/issueSetupLink', () => client.raw('POST', `/api/users/${QAS.id}/actions/issueSetupLink`, { body: { baseVersion: 1, purpose: 'reset' } })],
      ['POST /api/users/actions/issueSetupLinks', () => client.raw('POST', '/api/users/actions/issueSetupLinks', { body: { items: [{ userId: QAS.id, baseVersion: 1 }] } })],
    ];
    for (const [label, send] of requests) {
      const res = await send();
      expect(res.status, label).toBe(401);
      expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason: 'missing' }, exactDetails: true });
    }
  });

  // @spec IAM-IDP-004, IAM-PIPE-002
  it('answers both OIDC routes 404 NOT_FOUND for every provider name while no redirect provider is enabled', async () => {
    const server = await startPipelineServer();
    const client = anonymous(server);
    for (const provider of ['oidc-test', 'entra', 'local', 'unknown']) {
      for (const step of ['start', 'callback']) {
        const res = await client.get(`/api/auth/oidc/${provider}/${step}`);
        expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND', fields: {}, details: {}, exactDetails: true });
      }
    }
  });

  // @spec IAM-PIPE-018
  it('ignores a bogus expected-user header on every public route', async () => {
    const server = await startPipelineServer();
    expectPublicAnswers(await callPublicRoutes(anonymous(server, BOGUS_USER_ID)));
  });

  // @spec IAM-PIPE-018
  it('ignores an expected-user header naming another user on public routes when a session cookie is sent', async () => {
    const server = await startPipelineServer();
    const { cookie } = await signInUser(server, QAS);
    const client = createSessionClient(server.url, { cookie, expectedUserId: PIPELINE_USERS.admin.id, origin: ALLOWED_ORIGIN });
    const config = await client.get('/api/auth/config');
    expect(config.status).toBe(200);
    const health = await client.get('/api/health');
    expect(health.status).toBe(200);
    const branding = await client.get('/api/public/branding');
    expect(branding.status).toBe(200);
    const oidc = await client.get('/api/auth/oidc/oidc-test/start');
    expectErrorEnvelope(oidc, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec IAM-PIPE-018, IAM-PIPE-014
  it('ignores the expectedUserId query parameter on a public route', async () => {
    const server = await startPipelineServer();
    const res = await anonymous(server).get(`/api/health?expectedUserId=${BOGUS_USER_ID}`);
    expect(res.status).toBe(200);
  });
});

describe('Origin check on public routes', () => {
  // @spec IAM-PIPE-007, IAM-PIPE-004, DATA-ERR-010
  it('rejects POST /api/auth/login without an Origin header with 403 ORIGIN_REJECTED and sets no cookie', async () => {
    const server = await startPipelineServer();
    const res = await anonymous(server).raw('POST', '/api/auth/login', {
      body: { email: QAS.email, password: PIPELINE_PASSWORD },
      omitOrigin: true,
    });
    expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED', fields: {}, details: {}, exactDetails: true });
    expect(sessionCookieFrom(res.headers)).toBeNull();
  });

  // @spec IAM-PIPE-007, IAM-PIPE-004
  it('rejects POST /api/auth/login without an Origin header even when a valid Referer is sent', async () => {
    const server = await startPipelineServer();
    const res = await anonymous(server).raw('POST', '/api/auth/login', {
      body: { email: QAS.email, password: PIPELINE_PASSWORD },
      omitOrigin: true,
      headers: { Referer: `${ALLOWED_ORIGIN}/#/sign-in` },
    });
    expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED', fields: {}, details: {}, exactDetails: true });
    expect(sessionCookieFrom(res.headers)).toBeNull();
  });

  // @spec IAM-PIPE-006, IAM-PIPE-004
  it('rejects POST /api/auth/login from Origin http://localhost:5173 even with a valid Referer', async () => {
    const server = await startPipelineServer();
    const res = await postLogin(server, {
      email: QAS.email,
      password: PIPELINE_PASSWORD,
      origin: FOREIGN_ORIGIN,
      headers: { Referer: `${ALLOWED_ORIGIN}/#/sign-in` },
    });
    expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED', fields: {}, details: {}, exactDetails: true });
    expect(sessionCookieFrom(res.headers)).toBeNull();
  });

  // @spec IAM-PIPE-006, IAM-PIPE-004
  it('rejects the public password POSTs from a foreign Origin before any token check', async () => {
    const server = await startPipelineServer();
    const client = createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: FOREIGN_ORIGIN });
    const inspect = await client.raw('POST', '/api/auth/password/inspect', { body: { token: 'not-a-real-token' } });
    expectErrorEnvelope(inspect, { status: 403, code: 'ORIGIN_REJECTED', fields: {}, details: {}, exactDetails: true });
    const setup = await client.raw('POST', '/api/auth/password/setup', { body: { token: 'not-a-real-token', password: 'A-long-enough-passphrase-2026' } });
    expectErrorEnvelope(setup, { status: 403, code: 'ORIGIN_REJECTED', fields: {}, details: {}, exactDetails: true });
  });

  // @spec IAM-PIPE-004
  it('accepts POST /api/auth/login from the allowed Origin and sets the session cookie', async () => {
    const server = await startPipelineServer();
    const res = await postLogin(server, { email: QAS.email, password: PIPELINE_PASSWORD, origin: ALLOWED_ORIGIN });
    expect(res.status).toBe(200);
    expect(sessionCookieFrom(res.headers)).toMatch(/^groundline\.sid=.+/);
  });

  // @spec IAM-PIPE-004
  it('applies no Origin check to GET requests on public routes', async () => {
    const server = await startPipelineServer();
    const client = createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: FOREIGN_ORIGIN });
    const config = await client.get('/api/auth/config', { headers: { Origin: FOREIGN_ORIGIN } });
    expect(config.status).toBe(200);
    const health = await client.get('/api/health');
    expect(health.status).toBe(200);
  });
});
