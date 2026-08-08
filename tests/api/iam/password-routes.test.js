// @vitest-environment node
// HTTP tests for the public password routes (sub-slice 10b, area B2;
// identity-access design: Setup, reset and link tokens "Use preconditions"
// and "Reset", Public routes and the Origin check, Credentials Store
// "Hashing" and "sessionEpoch", Error Codes `INVALID_TOKEN`).
//
// Expected behavior:
//   - POST /api/auth/password/inspect {token} and
//     POST /api/auth/password/setup {token, password} need no session;
//   - inspect of a usable token answers { name, emailMasked, purpose,
//     expiresAtIso };
//   - a token that does not exist, is used, revoked or expired, belongs to an
//     inactive user, or whose purpose no longer matches the user's state
//     (`setup` with a password, `reset` without one) is 422 INVALID_TOKEN with
//     the message below, on both routes;
//   - 30 invalid tokens from one IP in a rolling 15 minutes give 429
//     RATE_LIMITED with details.retryAfterSec and Retry-After to every further
//     token request from that IP;
//   - setup stores the new password hash, marks the token used and increments
//     sessionEpoch in one write, writes `user.password_set` with
//     details.purpose and answers 200 { email };
//   - a password failing the policy is 422 VALIDATION_FAILED listing every
//     failing rule in fields.password (server/iam/passwords.js
//     checkPasswordPolicy, area B1, gives the rule messages);
//   - while a reset token is unused, the user's current password keeps
//     working.
//
// The OIDC link-flow halves of IAM-TOKEN-019, 020 and 022 are deferred (G221
// [D] companions); these tests cover the local-provider routes.
//
// All requests come from 127.0.0.1 with the allowed Origin. The manual clock
// stays put unless a test advances it, so the invalid-token window is exactly
// 900 seconds. Final location: tests/api/iam/password-routes.test.js (Vitest
// project "api").
// Test data only: every name, email, password and token below is fictional.

import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';

import { checkPasswordPolicy } from '../../../server/iam/passwords.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD } from '../../helpers/server/iam-test-server.js';
import { postLogin } from '../../helpers/server/session-client.js';
import { closeAllTestServers, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { startUserAdminServer, TOKEN_LIFETIME_MS, tokenFromLink } from '../../helpers/server/user-admin-server.js';

const A = IAM_TEST_ACCOUNTS;
const LONG = 120_000;
const INVALID_TOKEN_MESSAGE = 'This link is no longer valid. Ask your Administrator for a new one. If you just set your password, sign in with it.';
const NEW_PASSWORD = 'Harbor-Lantern-Quietly-47';
const UNKNOWN_TOKEN = seededToken(9);
const INSPECT = '/api/auth/password/inspect';
const SETUP = '/api/auth/password/setup';

/** A well-formed token (32 bytes in base64url) for seeding credentials.json; only the hash is stored. */
function seededToken(fill) {
  return Buffer.alloc(32, fill).toString('base64url');
}

const INACTIVE_RESET = seededToken(1);
const SETUP_WITH_PASSWORD = seededToken(2);
const RESET_WITHOUT_PASSWORD = seededToken(3);
const CONTROL_RESET = seededToken(4);

afterEach(async () => {
  await closeAllTestServers();
});

function inspect(server, token) {
  return server.anonymous().raw('POST', INSPECT, { body: { token } });
}

function setPassword(server, token, password = NEW_PASSWORD) {
  return server.anonymous().raw('POST', SETUP, { body: { token, password } });
}

async function issueLink(server, userId, purpose) {
  const read = await server.client.get(`/api/users/${userId}`);
  const res = await server.client.action('users', userId, 'issueSetupLink', { baseVersion: read.body.data.version, purpose });
  if (res.status !== 200) throw new Error(`issueSetupLink answered ${res.status}: ${res.text}`);
  return { token: tokenFromLink(res.body.data.link), expiresAtIso: res.body.data.expiresAtIso };
}

function expectInvalidToken(res) {
  expectErrorEnvelope(res, { status: 422, code: 'INVALID_TOKEN' });
  expect(res.body.error.message).toBe(INVALID_TOKEN_MESSAGE);
}

/** Both routes refuse the token with INVALID_TOKEN and change nothing. */
async function expectRefusedOnBothRoutes(server, token) {
  const before = await server.readCredentialsText();
  expectInvalidToken(await inspect(server, token));
  expectInvalidToken(await setPassword(server, token));
  expect(await server.readCredentialsText()).toBe(before);
}

function credentialEntry(credentials, userId) {
  return credentials.credentials.find((c) => c.userId === userId);
}

describe('POST /api/auth/password/inspect', () => {
  // @spec IAM-TOKEN-018, IAM-PIPE-002
  it('answers a usable token without a session with { name, emailMasked, purpose, expiresAtIso } and nothing else', async () => {
    const server = await startUserAdminServer();
    const { token, expiresAtIso } = await issueLink(server, A.unset.id, 'setup');
    const res = await inspect(server, token);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data).sort()).toEqual(['emailMasked', 'expiresAtIso', 'name', 'purpose']);
    expect(res.body.data).toMatchObject({ name: A.unset.name, purpose: 'setup', expiresAtIso });
    expect(typeof res.body.data.emailMasked).toBe('string');
    expect(res.body.data.emailMasked).not.toBe(A.unset.email);
    expect(res.text).not.toContain(A.unset.email);
    expect(res.text).not.toContain(token);
    // Inspecting uses nothing: the token stays usable.
    expect((await inspect(server, token)).status).toBe(200);
  }, LONG);
});

describe('tokens that are no longer valid', () => {
  // @spec IAM-TOKEN-019
  it('refuses a token that does not exist on both routes with 422 INVALID_TOKEN and the set message', async () => {
    const server = await startUserAdminServer();
    await expectRefusedOnBothRoutes(server, UNKNOWN_TOKEN);
  }, LONG);

  // @spec IAM-TOKEN-019, IAM-TOKEN-006
  it('refuses a token once it has been used', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.unset.id, 'setup');
    expect((await setPassword(server, token)).status).toBe(200);
    await expectRefusedOnBothRoutes(server, token);
  }, LONG);

  // @spec IAM-TOKEN-019
  it('refuses a revoked token', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.qas.id, 'reset');
    server.clock.advance(60_000);
    await issueLink(server, A.qas.id, 'reset');
    await expectRefusedOnBothRoutes(server, token);
  }, LONG);

  // @spec IAM-TOKEN-019, IAM-TOKEN-005
  it('accepts a token until its 72 hours run out and refuses it after', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.unset.id, 'setup');
    server.clock.advance(TOKEN_LIFETIME_MS - 1000);
    expect((await inspect(server, token)).status).toBe(200);
    server.clock.advance(2000);
    await expectRefusedOnBothRoutes(server, token);
  }, LONG);

  // @spec IAM-TOKEN-020
  it('refuses an unused, unexpired token whose user is inactive', async () => {
    const server = await startUserAdminServer({
      tokens: [
        { user: 'inactive', token: INACTIVE_RESET, purpose: 'reset' },
        { user: 'qas', token: CONTROL_RESET, purpose: 'reset' },
      ],
    });
    // The same seeded token shape is usable for an active user.
    expect((await inspect(server, CONTROL_RESET)).status).toBe(200);
    await expectRefusedOnBothRoutes(server, INACTIVE_RESET);
  }, LONG);

  // @spec IAM-TOKEN-021
  it('refuses a setup token of a user who now has a password and a reset token of a user who now has none', async () => {
    const server = await startUserAdminServer({
      tokens: [
        { user: 'qas', token: SETUP_WITH_PASSWORD, purpose: 'setup' },
        { user: 'unset', token: RESET_WITHOUT_PASSWORD, purpose: 'reset' },
        { user: 'multi', token: CONTROL_RESET, purpose: 'reset' },
      ],
    });
    // Control: a seeded reset token of a user with a password is usable.
    expect((await inspect(server, CONTROL_RESET)).status).toBe(200);
    await expectRefusedOnBothRoutes(server, SETUP_WITH_PASSWORD);
    await expectRefusedOnBothRoutes(server, RESET_WITHOUT_PASSWORD);
  }, LONG);
});

describe('invalid-token rate limit', () => {
  // @spec IAM-TOKEN-022, IAM-RATE-009, DATA-ERR-022
  it('answers 429 RATE_LIMITED with details.retryAfterSec and Retry-After after 30 invalid tokens from one IP, valid tokens included, until the window passes', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.unset.id, 'setup');

    for (let i = 0; i < 29; i += 1) {
      const res = i % 2 === 0 ? await inspect(server, `${UNKNOWN_TOKEN}${i}`) : await setPassword(server, `${UNKNOWN_TOKEN}${i}`);
      expectInvalidToken(res);
    }
    // A valid token does not count against the limit.
    for (let i = 0; i < 3; i += 1) expect((await inspect(server, token)).status).toBe(200);
    expectInvalidToken(await inspect(server, `${UNKNOWN_TOKEN}-30`));

    for (const res of [await inspect(server, `${UNKNOWN_TOKEN}-31`), await setPassword(server, `${UNKNOWN_TOKEN}-32`), await inspect(server, token), await setPassword(server, token)]) {
      const error = expectErrorEnvelope(res, { status: 429, code: 'RATE_LIMITED' });
      expect(error.details.retryAfterSec).toBe(900);
      expect(res.headers['retry-after']).toBe('900');
    }
    expect(credentialEntry(await server.readCredentials(), A.unset.id).passwordHash).toBeNull();

    server.clock.advance(15 * 60 * 1000 + 1000);
    expect((await inspect(server, token)).status).toBe(200);
  }, LONG);

  // @spec IAM-TOKEN-022
  it('counts invalid tokens over a rolling 15 minutes: failures spread over time leave the window one by one, not all at once', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.unset.id, 'setup');
    const MINUTE = 60 * 1000;
    const expectLimited = (res, retryAfterSec) => {
      const error = expectErrorEnvelope(res, { status: 429, code: 'RATE_LIMITED' });
      expect(error.details.retryAfterSec).toBe(retryAfterSec);
      expect(res.headers['retry-after']).toBe(String(retryAfterSec));
    };

    // 15 failures at t0, 15 more at t0 + 10 min: the limit of 30 is reached.
    for (let i = 0; i < 15; i += 1) expectInvalidToken(await inspect(server, `${UNKNOWN_TOKEN}a${i}`));
    server.clock.advance(10 * MINUTE);
    for (let i = 0; i < 15; i += 1) expectInvalidToken(await inspect(server, `${UNKNOWN_TOKEN}b${i}`));
    // Allowed again once the oldest batch leaves the window: 5 minutes from now.
    expectLimited(await inspect(server, token), 300);

    // t0 + 15 min + 1 s: the first 15 have left the window, the second 15 still count.
    server.clock.advance(5 * MINUTE + 1000);
    expect((await inspect(server, token)).status).toBe(200);
    for (let i = 0; i < 15; i += 1) expectInvalidToken(await inspect(server, `${UNKNOWN_TOKEN}c${i}`));
    // 30 failures again inside the window ending now; the second batch leaves at t0 + 25 min.
    expectLimited(await inspect(server, token), 599);
  }, LONG);
});

describe('POST /api/auth/password/setup', () => {
  // @spec IAM-TOKEN-023, IAM-TOKEN-024, IAM-TOKEN-006, IAM-PIPE-002, IAM-CRED-012
  it('stores the new hash, marks the token used, increments sessionEpoch, writes user.password_set and answers 200 { email }', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.unset.id, 'setup');
    const before = credentialEntry(await server.readCredentials(), A.unset.id);
    server.clock.advance(60_000);

    const res = await setPassword(server, token);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ email: A.unset.email });
    expect(res.text).not.toContain(NEW_PASSWORD);

    const credentials = await server.readCredentials();
    const entry = credentialEntry(credentials, A.unset.id);
    expect(bcrypt.compareSync(NEW_PASSWORD, entry.passwordHash)).toBe(true);
    expect(entry.passwordSetAtIso).toBe(server.clock.nowIso());
    expect(entry.sessionEpoch).toBe(before.sessionEpoch + 1);
    const used = credentials.tokens.filter((t) => t.userId === A.unset.id);
    expect(used).toHaveLength(1);
    expect(used[0]).toMatchObject({ usedAtIso: server.clock.nowIso(), revokedAtIso: null });
    expect(server.user(A.unset.id).credentialState).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });

    const events = server.auditEventsFor(A.unset.id).filter((e) => e.action === 'user.password_set');
    expect(events).toHaveLength(1);
    expect(events[0].details).toMatchObject({ purpose: 'setup' });
    expect(JSON.stringify(events[0])).not.toContain(NEW_PASSWORD);
    expect(JSON.stringify(events[0])).not.toContain(token);

    const signIn = await postLogin(server, { email: A.unset.email, password: NEW_PASSWORD, origin: TEST_ORIGIN });
    expect(signIn.status).toBe(200);
  }, LONG);

  // @spec IAM-TOKEN-024
  it('writes user.password_set with details.purpose reset for a reset link', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.qas.id, 'reset');
    const res = await setPassword(server, token);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ email: A.qas.email });
    const events = server.auditEventsFor(A.qas.id).filter((e) => e.action === 'user.password_set');
    expect(events.map((e) => e.details.purpose)).toEqual(['reset']);
  }, LONG);

  // @spec IAM-TOKEN-026, IAM-TOKEN-023
  it('keeps the current password valid while a reset link is unused, then ends the old sessions and password once it is used', async () => {
    const server = await startUserAdminServer({ signIn: ['admin', 'qas'] });
    const oldSession = await server.signInAs('qas');
    const { token } = await issueLink(server, A.qas.id, 'reset');

    const stillWorks = await postLogin(server, { email: A.qas.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    expect(stillWorks.status).toBe(200);
    expect((await oldSession.client.get('/api/auth/me')).status).toBe(200);

    expect((await setPassword(server, token)).status).toBe(200);
    expectErrorEnvelope(await postLogin(server, { email: A.qas.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN }), { status: 401, code: 'INVALID_CREDENTIALS' });
    expect((await postLogin(server, { email: A.qas.email, password: NEW_PASSWORD, origin: TEST_ORIGIN })).status).toBe(200);
    expectErrorEnvelope(await oldSession.client.get('/api/auth/me'), { status: 401, code: 'UNAUTHENTICATED' });
  }, LONG);

  // @spec IAM-PWD-007
  it('answers 422 VALIDATION_FAILED listing every failing rule in fields.password, and leaves the token usable', async () => {
    const server = await startUserAdminServer();
    const { token } = await issueLink(server, A.unset.id, 'setup');
    const weak = 'unset-short';
    const rules = checkPasswordPolicy(weak, { email: A.unset.email });
    expect(rules.length).toBeGreaterThanOrEqual(2);

    const before = await server.readCredentialsText();
    const res = await setPassword(server, token, weak);
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['password'] });
    for (const rule of rules) expect(error.fields.password).toContain(rule);
    expect(res.text).not.toContain(weak);
    expect(await server.readCredentialsText()).toBe(before);
    expect((await inspect(server, token)).status).toBe(200);
  }, LONG);
});
