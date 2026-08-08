// The whole 429 RATE_LIMITED set of IAM: sign-in throttling, own-password
// change after 5 wrong current passwords per user, and invalid token use per
// client IP (30 across password/inspect and password/setup), each with
// details.retryAfterSec and a Retry-After header; and no 429 anywhere else.
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Sign-in > Local accounts ("Rate limiting"), Setup, reset and link tokens
// ("Use preconditions", "Change own password") and Error Codes ("IAM returns
// 429 RATE_LIMITED in exactly three places"); docs/intent/data-platform/
// data-platform-design.md, Shared conventions, Error envelope (`RATE_LIMITED`).
//
// "Only" is shown by behavior: failures that are not one of the three counted
// kinds (password-policy failures on a password change, unauthenticated
// requests) never reach 429, and each throttle counts only its own failures,
// so a limit reached on one leaves the other two routes answering normally.
// The per-route details (audit events, counting before lookup) live in
// tests/api/iam/login-rate-limit.test.js (sign-in), the B3 password-change
// tests and the B2 password-route tests.
//
// The manual clock starts at START_ISO, so failures recorded at one instant
// leave the window 900 s later; advancing 5 minutes leaves 600 s. All
// requests come from 127.0.0.1. Invalid tokens are well-formed (32 random
// bytes, base64url), so they fail the use preconditions, not a format check.
//
// Final location: tests/api/iam/rate-limited-set.test.js (Vitest project "api").
// Test data only: every name, email and password is fictional.
import { randomBytes } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { sendRequest } from '../../helpers/server/api-client.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { LOGIN_USER, PASSWORD, QAS_PASSWORD, signIn as postSignIn, startIamServer, WRONG_PASSWORD } from '../../helpers/server/iam-login-server.js';
import { signIn as signInClient } from '../../helpers/server/session-client.js';
import { closeAllTestServers, TEST_ORIGIN } from '../../helpers/server/test-server.js';

const LONG = 120_000;
const FIVE_MINUTES = 5 * 60 * 1000;
const NEW_PASSWORD = 'Copper-Meadow-Signal-58';
const CHANGE_PATH = '/api/auth/password/change';

afterEach(async () => {
  await closeAllTestServers();
});

function expectRateLimited(res, retryAfterSec) {
  const error = expectErrorEnvelope(res, { status: 429, code: 'RATE_LIMITED' });
  expect(Number.isInteger(error.details.retryAfterSec)).toBe(true);
  expect(error.details.retryAfterSec).toBe(retryAfterSec);
  expect(res.headers['retry-after']).toBe(String(retryAfterSec));
  return error;
}

function expectNotRateLimited(res) {
  expect(res.status).not.toBe(429);
  expect(res.headers['retry-after']).toBeUndefined();
}

function invalidToken() {
  return randomBytes(32).toString('base64url');
}

function postPublic(server, path, body) {
  return sendRequest(server.url, 'POST', path, {
    headers: { Origin: TEST_ORIGIN, 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
  });
}

const inspect = (server, token) => postPublic(server, '/api/auth/password/inspect', { token });
const setup = (server, token) => postPublic(server, '/api/auth/password/setup', { token, password: NEW_PASSWORD });

async function presentInvalidTokens(server, count) {
  for (let i = 0; i < count; i += 1) {
    const res = i % 2 === 0 ? await inspect(server, invalidToken()) : await setup(server, invalidToken());
    expectErrorEnvelope(res, { status: 422, code: 'INVALID_TOKEN' });
  }
}

async function failSignIns(server, count, email) {
  for (let i = 0; i < count; i += 1) {
    expectErrorEnvelope(await postSignIn(server, email, WRONG_PASSWORD), { status: 401, code: 'INVALID_CREDENTIALS' });
  }
}

function changePassword(client, currentPassword, newPassword = NEW_PASSWORD) {
  return client.post(CHANGE_PATH, { currentPassword, newPassword });
}

async function failChanges(client, count) {
  for (let i = 0; i < count; i += 1) {
    const error = expectErrorEnvelope(await changePassword(client, WRONG_PASSWORD), { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields)).toContain('currentPassword');
  }
}

async function adminSession(server) {
  return signInClient(server, { email: LOGIN_USER.admin.email, password: PASSWORD, origin: TEST_ORIGIN });
}

describe('the 429 RATE_LIMITED set: each throttle answers with details.retryAfterSec and Retry-After', () => {
  // @spec IAM-RATE-009, DATA-ERR-022
  it('sign-in throttling: the 11th attempt for an email after 10 failures', async () => {
    const server = await startIamServer();
    await failSignIns(server, 10, LOGIN_USER.admin.email);

    expectRateLimited(await postSignIn(server, LOGIN_USER.admin.email, PASSWORD), 900);

    server.clock.advance(FIVE_MINUTES);
    expectRateLimited(await postSignIn(server, LOGIN_USER.admin.email, PASSWORD), 600);
  }, LONG);

  // @spec IAM-RATE-009, DATA-ERR-022
  it('own-password change: after 5 wrong current passwords the user gets 429, even with the right current password', async () => {
    const server = await startIamServer();
    const { client } = await adminSession(server);
    await failChanges(client, 5);

    expectRateLimited(await changePassword(client, PASSWORD), 900);

    server.clock.advance(FIVE_MINUTES);
    expectRateLimited(await changePassword(client, PASSWORD), 600);
  }, LONG);

  // @spec IAM-RATE-009
  it('own-password change counts per user: another user on the same IP is not limited', async () => {
    const server = await startIamServer();
    const { client: admin } = await adminSession(server);
    await failChanges(admin, 5);
    expectRateLimited(await changePassword(admin, PASSWORD), 900);

    const { client: qas } = await signInClient(server, { email: LOGIN_USER.qas.email, password: QAS_PASSWORD, origin: TEST_ORIGIN });
    const res = await changePassword(qas, WRONG_PASSWORD);

    expectNotRateLimited(res);
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
  }, LONG);

  // @spec IAM-RATE-009, DATA-ERR-022
  it('invalid token use: after 30 invalid tokens across inspect and setup, both routes answer 429 for that IP', async () => {
    const server = await startIamServer();
    await presentInvalidTokens(server, 30);

    expectRateLimited(await inspect(server, invalidToken()), 900);
    expectRateLimited(await setup(server, invalidToken()), 900);

    server.clock.advance(FIVE_MINUTES);
    expectRateLimited(await inspect(server, invalidToken()), 600);
    expectRateLimited(await setup(server, invalidToken()), 600);
  }, LONG);
});

describe('the 429 RATE_LIMITED set: no other source of 429', () => {
  // @spec IAM-RATE-009
  it('password-policy failures on a password change are not counted: eight in a row stay 422 on fields.newPassword', async () => {
    const server = await startIamServer();
    const { client } = await adminSession(server);

    for (let i = 0; i < 8; i += 1) {
      const res = await changePassword(client, PASSWORD, 'too-short');
      expectNotRateLimited(res);
      const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields)).toContain('newPassword');
      expect(Object.keys(error.fields)).not.toContain('currentPassword');
    }

    // Policy failures left the wrong-current-password counter at 0: four more failures still answer 422.
    await failChanges(client, 4);
  }, LONG);

  // @spec IAM-RATE-009
  it('repeated unauthenticated requests are never throttled', async () => {
    const server = await startIamServer();
    for (let i = 0; i < 40; i += 1) {
      const res = await sendRequest(server.url, 'GET', '/api/auth/me', {});
      expectNotRateLimited(res);
      expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED' });
    }
  }, LONG);

  // @spec IAM-RATE-009
  it('a token-limited IP still signs in and changes its password normally', async () => {
    const server = await startIamServer();
    await presentInvalidTokens(server, 30);
    expectRateLimited(await inspect(server, invalidToken()), 900);

    const signedIn = await postSignIn(server, LOGIN_USER.admin.email, PASSWORD);
    expect(signedIn.status).toBe(200);
    const { client } = await adminSession(server);
    const wrong = await changePassword(client, WRONG_PASSWORD);
    expectNotRateLimited(wrong);
    expectErrorEnvelope(wrong, { status: 422, code: 'VALIDATION_FAILED' });
  }, LONG);

  // @spec IAM-RATE-009
  it('a sign-in-limited email and a password-change-limited user leave token use answering 422 INVALID_TOKEN', async () => {
    const server = await startIamServer();
    const { client } = await adminSession(server);
    await failChanges(client, 5);
    expectRateLimited(await changePassword(client, PASSWORD), 900);
    await failSignIns(server, 10, LOGIN_USER.admin.email);
    expectRateLimited(await postSignIn(server, LOGIN_USER.admin.email, PASSWORD), 900);

    for (const res of [await inspect(server, invalidToken()), await setup(server, invalidToken())]) {
      expectNotRateLimited(res);
      expectErrorEnvelope(res, { status: 422, code: 'INVALID_TOKEN' });
    }

    // The limited user's session still reads normally.
    const me = await client.get('/api/auth/me');
    expect(me.status).toBe(200);
  }, LONG);
});
