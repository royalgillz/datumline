// GET /api/auth/config (public): `{ demoUsers, environmentName }` for the
// sign-in screen, with demo users only in demo mode (GL_DEMO_MODE=1 and the
// server bound to loopback); and the OIDC start and callback routes, which
// answer 404 NOT_FOUND for an unknown or disabled provider.
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Sign-in, Sign-in screen behavior; Identity-provider abstraction (redirect
// flow); Public routes and the Origin check.
//
// The designs do not say whether the config body is wrapped in `data`; these
// tests read `body.data` when the body has a `data` key and the body itself
// otherwise, and assert the payload exactly. `demoUsers` order is not
// specified, so it is compared sorted by email.
//
// Final location: tests/api/iam/auth-config.test.js (Vitest project "api").
// Test data only: every name and email is fictional.
import { afterEach, describe, expect, it } from 'vitest';

import { sendRequest } from '../../helpers/server/api-client.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { getAuthConfig, loopbackUrl, startIamServer } from '../../helpers/server/iam-login-server.js';

function payloadOf(res) {
  expect(res.status).toBe(200);
  const body = res.body;
  return body !== null && typeof body === 'object' && 'data' in body ? body.data : body;
}

function byEmail(a, b) {
  return a.email < b.email ? -1 : a.email > b.email ? 1 : 0;
}

afterEach(async () => {
  await closeAllTestServers();
});

describe('GET /api/auth/config', () => {
  // @spec IAM-SCREEN-008, IAM-SCREEN-009, IAM-SCREEN-011
  it('answers { demoUsers: [], environmentName: null } by default, without a session', async () => {
    const server = await startIamServer();

    const res = await getAuthConfig(server);

    expect(payloadOf(res)).toEqual({ demoUsers: [], environmentName: null });
  }, 30_000);

  // @spec IAM-SCREEN-009
  it('returns GL_ENVIRONMENT_NAME as environmentName', async () => {
    const server = await startIamServer({ env: { GL_ENVIRONMENT_NAME: 'Pilot' } });

    const res = await getAuthConfig(server);

    expect(payloadOf(res)).toEqual({ demoUsers: [], environmentName: 'Pilot' });
  }, 30_000);

  // @spec IAM-SCREEN-010, IAM-SCREEN-012
  it('lists the active *@test.local users as { email, role, name } in demo mode on 127.0.0.1', async () => {
    const server = await startIamServer({ env: { GL_DEMO_MODE: '1' } });

    const payload = payloadOf(await getAuthConfig(server));

    expect(payload.environmentName).toBeNull();
    expect([...payload.demoUsers].sort(byEmail)).toEqual([
      { email: 'admin@test.local', role: 'administrator', name: 'Test Administrator' },
      { email: 'archived@test.local', role: 'ops_lead', name: 'Test Archived Ops Lead' },
      { email: 'new.lead@test.local', role: 'qa_lead', name: 'Test New QA Lead' },
      { email: 'qas@test.local', role: 'qas', name: 'Test QAS' },
    ]);
  }, 30_000);

  // @spec IAM-SCREEN-012
  it('uses GL_DEMO_EMAIL_DOMAIN when it is set', async () => {
    const server = await startIamServer({ env: { GL_DEMO_MODE: '1', GL_DEMO_EMAIL_DOMAIN: 'example.org' } });

    const payload = payloadOf(await getAuthConfig(server));

    expect(payload.demoUsers).toEqual([{ email: 'director@example.org', role: 'program_director', name: 'Test Example Director' }]);
  }, 30_000);

  // @spec IAM-SCREEN-010, IAM-SCREEN-011
  it('keeps demoUsers empty when GL_DEMO_MODE is not 1 on loopback', async () => {
    const server = await startIamServer({ env: { GL_DEMO_MODE: '0' } });

    expect(payloadOf(await getAuthConfig(server))).toEqual({ demoUsers: [], environmentName: null });
  }, 30_000);

  // @spec IAM-SCREEN-010, IAM-SCREEN-011
  it('keeps demoUsers empty on 0.0.0.0 even with GL_DEMO_MODE=1 and local sign-in allowed', async () => {
    const server = await startIamServer({
      env: { GL_DEMO_MODE: '1', GL_HOST: '0.0.0.0', GL_AUTH_ALLOW_LOCAL: '1', GL_ENVIRONMENT_NAME: 'Pilot' },
      config: { host: '0.0.0.0' },
    });

    const res = await getAuthConfig(server, { baseUrl: loopbackUrl(server) });

    expect(payloadOf(res)).toEqual({ demoUsers: [], environmentName: 'Pilot' });
  }, 30_000);
});

describe('GET /api/auth/oidc/:provider/start and /callback', () => {
  // @spec IAM-IDP-004
  it.each([
    ['/api/auth/oidc/entra/start'],
    ['/api/auth/oidc/entra/callback?code=abc&state=xyz'],
    ['/api/auth/oidc/oidc-example/start'],
    ['/api/auth/oidc/unknown-provider/callback?code=abc&state=xyz'],
  ])('answers 404 NOT_FOUND for %s while no redirect provider is enabled', async (path) => {
    const server = await startIamServer();

    const res = await sendRequest(server.url, 'GET', path, {});

    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
  }, 30_000);
});
