// @vitest-environment node
// HTTP tests for changing one's own password (sub-slice 10b, area B3;
// identity-access design: Setup, reset and link tokens > "Change own
// password", Credentials Store "Hashing" (the password policy), Error Codes
// and Audit Action Codes; data-platform design: Idempotency, DATA-IDEM-020).
//
// Expected behavior:
//   - POST /api/auth/password/change { currentPassword, newPassword } is
//     accepted only from a signed-in user and only with an Idempotency-Key
//     (a missing key is 422 VALIDATION_FAILED at header.Idempotency-Key, as
//     for every create and action);
//   - a wrong currentPassword is 422 VALIDATION_FAILED at
//     fields.currentPassword and writes `user.password_change_failed`;
//   - 5 wrong-currentPassword failures per user in a rolling 15 minutes
//     answer every further change request of that user with 429
//     RATE_LIMITED, details.retryAfterSec and a Retry-After header;
//   - a newPassword that fails the policy is 422 VALIDATION_FAILED with every
//     failing rule (checkPasswordPolicy, server/iam/passwords.js) in
//     fields.newPassword;
//   - success stores the new hash, increments sessionEpoch, writes
//     `user.password_changed`, and reissues the caller's session at the new
//     epoch so it stays signed in;
//   - the success response `data` (kept in the idempotency record for replay)
//     never carries a password, hash or token.
//
// "Reissue" may keep the session ID or set a new cookie; cookieAfter() uses
// the response's Set-Cookie when there is one and the caller's cookie
// otherwise, and the session record of that cookie must carry the new epoch.
// The other sessions of the user are covered in session-revocation.test.js.
//
// The account is the QA Lead (qa.lead@test.local) of IAM_TEST_ACCOUNTS. The
// manual clock starts at EVAL_START_ISO, so failures recorded at one instant
// leave the 15-minute window 900 s later.
//
// The server is startUserAdminServer (tests/helpers/server/user-admin-server.js).
// Final location: tests/api/iam/password-change.test.js (Vitest project "api").
// Test data only: every name, email and password is fictional.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';

import { checkPasswordPolicy } from '../../../server/iam/passwords.js';
import { hashSessionId } from '../../../server/iam/session-store.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD } from '../../helpers/server/iam-test-server.js';
import { unsignCookieValue } from '../../helpers/server/iam-session-server.js';
import { createSessionClient, postLogin, sessionCookieFrom } from '../../helpers/server/session-client.js';
import { closeAllTestServers, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { startUserAdminServer } from '../../helpers/server/user-admin-server.js';

const LONG = 120_000;
const CHANGE_PATH = '/api/auth/password/change';
const LEAD = IAM_TEST_ACCOUNTS.qaLead;
const NEW_PASSWORD = 'Harbor-Lantern-Quietly-47';
const WRONG_PASSWORD = 'Not-The-Current-Password-11';
const MINUTE_MS = 60 * 1000;

afterEach(async () => {
  await closeAllTestServers();
});

async function startLeadServer() {
  const server = await startUserAdminServer({ signIn: ['qaLead'] });
  return { server, lead: server.session };
}

function changePassword(client, body, opts) {
  return client.post(CHANGE_PATH, body, opts);
}

function credentialOf(file, userId) {
  return file.credentials.find((c) => c.userId === userId);
}

/** The session cookie after a change: the response's Set-Cookie, else the caller's own. */
function cookieAfter(res, before) {
  return sessionCookieFrom(res.headers) ?? before;
}

function clientFor(server, cookie, userId) {
  return createSessionClient(server.url, { cookie, expectedUserId: userId, origin: TEST_ORIGIN });
}

function sidHashOf(cookie) {
  return hashSessionId(unsignCookieValue(cookie.slice(cookie.indexOf('=') + 1)).sid);
}

async function readSessions(server) {
  return JSON.parse(await readFile(join(server.dir, 'sessions.json'), 'utf8')).sessions;
}

/** Retries `check` until it stops throwing (writes after the response may still be in flight). */
async function eventually(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function auditOf(server, action) {
  return server.auditEvents().filter((e) => e.action === action && e.entityId === LEAD.id);
}

function expectRateLimited(res, retryAfterSec) {
  const error = expectErrorEnvelope(res, { status: 429, code: 'RATE_LIMITED' });
  expect(error.details.retryAfterSec).toBe(retryAfterSec);
  expect(res.headers['retry-after']).toBe(String(retryAfterSec));
}

/** The password fields of the lead's credentials entry (sign-in metadata lands after sign-in, so it is left out). */
async function passwordStateOf(server) {
  const { passwordHash, passwordSetAtIso, sessionEpoch } = credentialOf(await server.readCredentials(), LEAD.id);
  return { passwordHash, passwordSetAtIso, sessionEpoch };
}

/** Asserts the password, epoch and committed store did not move. */
async function expectNothingChanged(server, stateBefore, revBefore) {
  expect(await passwordStateOf(server)).toEqual(stateBefore);
  expect(server.repo.storeRev()).toBe(revBefore);
}

describe('POST /api/auth/password/change: who may call it and how', () => {
  // @spec IAM-PWD-008
  it('answers 422 at header.Idempotency-Key when the header is missing, and changes nothing', async () => {
    const { server, lead } = await startLeadServer();
    const credentialsBefore = await passwordStateOf(server);
    const revBefore = server.repo.storeRev();

    const res = await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD }, { idempotencyKey: null });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    await expectNothingChanged(server, credentialsBefore, revBefore);
  }, LONG);

  // @spec IAM-PWD-008
  it('answers 401 UNAUTHENTICATED to a caller with no session, even with an Idempotency-Key, and changes nothing', async () => {
    const { server } = await startLeadServer();
    const credentialsBefore = await passwordStateOf(server);
    const revBefore = server.repo.storeRev();

    const res = await changePassword(server.anonymous(), { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD });

    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED' });
    await expectNothingChanged(server, credentialsBefore, revBefore);
  }, LONG);

  // @spec IAM-PWD-008, IAM-PWD-013
  it('accepts a signed-in user with an Idempotency-Key', async () => {
    const { lead } = await startLeadServer();
    const res = await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expectActionEnvelope(res, { status: 200 });
  }, LONG);
});

describe('wrong current password', () => {
  // @spec IAM-PWD-009, IAM-PWD-010
  it('answers 422 at fields.currentPassword, writes user.password_change_failed, and keeps the password and epoch', async () => {
    const { server, lead } = await startLeadServer();
    const credentialsBefore = await passwordStateOf(server);
    const failedBefore = auditOf(server, 'user.password_change_failed').length;

    const res = await changePassword(lead.client, { currentPassword: WRONG_PASSWORD, newPassword: NEW_PASSWORD });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['currentPassword'] });
    const failed = auditOf(server, 'user.password_change_failed');
    expect(failed).toHaveLength(failedBefore + 1);
    expect(failed.at(-1)).toMatchObject({ action: 'user.password_change_failed', entityType: 'user', entityId: LEAD.id, actorUserId: LEAD.id });
    const eventText = JSON.stringify(failed.at(-1));
    for (const secret of [WRONG_PASSWORD, NEW_PASSWORD, IAM_TEST_PASSWORD]) expect(eventText).not.toContain(secret);

    expect(await passwordStateOf(server)).toEqual(credentialsBefore);
    expect(auditOf(server, 'user.password_changed')).toHaveLength(0);
    expect((await lead.client.get('/api/auth/me')).status).toBe(200);
  }, LONG);

  // @spec IAM-PWD-011
  it('after 5 failures at one instant answers 429 with retryAfterSec 900, even for the right current password, until the window passes', async () => {
    const { server, lead } = await startLeadServer();
    for (let i = 0; i < 5; i += 1) {
      const res = await changePassword(lead.client, { currentPassword: WRONG_PASSWORD, newPassword: NEW_PASSWORD });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['currentPassword'] });
    }
    const credentialsBefore = await passwordStateOf(server);

    expectRateLimited(await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD }), 900);
    expect(await passwordStateOf(server)).toEqual(credentialsBefore);

    server.clock.advance(5 * MINUTE_MS);
    expectRateLimited(await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD }), 600);

    server.clock.advance(10 * MINUTE_MS);
    const res = await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expectActionEnvelope(res, { status: 200 });
  }, LONG);

  // @spec IAM-PWD-011
  it('counts failures in a rolling window: 3 then 2 more ten minutes later limit the user until the first 3 age out', async () => {
    const { lead, server } = await startLeadServer();
    const fail = async () => {
      const res = await changePassword(lead.client, { currentPassword: WRONG_PASSWORD, newPassword: NEW_PASSWORD });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['currentPassword'] });
    };
    for (let i = 0; i < 3; i += 1) await fail();
    server.clock.advance(10 * MINUTE_MS);
    for (let i = 0; i < 2; i += 1) await fail();

    // Five failures inside 15 minutes; the oldest leaves the window in 5 minutes.
    expectRateLimited(await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD }), 300);

    server.clock.advance(5 * MINUTE_MS + 1000);
    expectActionEnvelope(await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD }), { status: 200 });
  }, LONG);
});

describe('new password fails the policy', () => {
  // @spec IAM-PWD-012
  it('answers 422 with every failing rule in fields.newPassword, writes no audit event and changes nothing', async () => {
    const { server, lead } = await startLeadServer();
    const weak = 'qa.lead-x1';
    const rules = checkPasswordPolicy(weak, { email: LEAD.email });
    // The fixture password breaks at least two rules: shorter than 12 and holding the email local part.
    expect(rules.length).toBeGreaterThanOrEqual(2);
    const credentialsBefore = await passwordStateOf(server);
    const auditBefore = server.auditEvents().length;
    const revBefore = server.repo.storeRev();

    const res = await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: weak });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['newPassword'] });
    for (const rule of rules) expect(error.fields.newPassword).toContain(rule);
    expect(error.fields.newPassword).not.toContain(weak);
    await expectNothingChanged(server, credentialsBefore, revBefore);
    expect(server.auditEvents()).toHaveLength(auditBefore);
  }, LONG);
});

describe('a successful change', () => {
  // @spec IAM-PWD-013
  it('stores the new hash, increments sessionEpoch and writes user.password_changed in the same commit', async () => {
    const { server, lead } = await startLeadServer();
    const before = credentialOf(await server.readCredentials(), LEAD.id);
    const userBefore = server.user(LEAD.id);

    const res = await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD });
    const body = expectActionEnvelope(res, { status: 200 });

    const after = credentialOf(await server.readCredentials(), LEAD.id);
    expect(after.passwordHash).not.toBe(before.passwordHash);
    expect(await bcrypt.compare(NEW_PASSWORD, after.passwordHash)).toBe(true);
    expect(await bcrypt.compare(IAM_TEST_PASSWORD, after.passwordHash)).toBe(false);
    expect(after.sessionEpoch).toBe(before.sessionEpoch + 1);

    const changed = auditOf(server, 'user.password_changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ action: 'user.password_changed', entityType: 'user', entityId: LEAD.id, actorUserId: LEAD.id });
    expect(body.meta.auditEventIds).toContain(changed[0].id);
    const eventText = JSON.stringify(changed[0]);
    for (const secret of [NEW_PASSWORD, IAM_TEST_PASSWORD, after.passwordHash]) expect(eventText).not.toContain(secret);
    // Only the credentials file changed for the user: the record keeps its version.
    expect(server.user(LEAD.id).version).toBe(userBefore.version);

    const oldSignIn = await postLogin(server, { email: LEAD.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    expectErrorEnvelope(oldSignIn, { status: 401, code: 'INVALID_CREDENTIALS' });
    const newSignIn = await postLogin(server, { email: LEAD.email, password: NEW_PASSWORD, origin: TEST_ORIGIN });
    expect(newSignIn.status).toBe(200);
  }, LONG);

  // @spec IAM-PWD-014
  it("reissues the caller's session at the new epoch, so the caller stays signed in", async () => {
    const { server, lead } = await startLeadServer();

    const res = await changePassword(lead.client, { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expectActionEnvelope(res, { status: 200 });
    const epoch = credentialOf(await server.readCredentials(), LEAD.id).sessionEpoch;
    const cookie = cookieAfter(res, lead.cookie);
    const caller = clientFor(server, cookie, LEAD.id);

    const me = await caller.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(LEAD.id);
    expect((await caller.get(`/api/users/${LEAD.id}`)).status).toBe(200);

    await eventually(async () => {
      const record = (await readSessions(server))[sidHashOf(cookie)];
      expect(record).toMatchObject({ userId: LEAD.id, epoch });
    });
  }, LONG);

  // @spec IAM-PWD-015
  it('keeps passwords, hashes and tokens out of the response data, the idempotency record and the replay', async () => {
    const { server, lead } = await startLeadServer();
    const idempotencyKey = '5d2c7e41-9b3a-4f60-8e1d-2a7c4b9f0e36';
    const body = { currentPassword: IAM_TEST_PASSWORD, newPassword: NEW_PASSWORD };

    const res = await changePassword(lead.client, body, { idempotencyKey });
    const first = expectActionEnvelope(res, { status: 200 });
    const credential = credentialOf(await server.readCredentials(), LEAD.id);
    const cookie = cookieAfter(res, lead.cookie);
    const secrets = [
      NEW_PASSWORD,
      IAM_TEST_PASSWORD,
      credential.passwordHash,
      unsignCookieValue(cookie.slice(cookie.indexOf('=') + 1)).sid,
      sidHashOf(cookie),
    ];

    const dataText = JSON.stringify(first.data ?? null);
    for (const secret of secrets) expect(dataText).not.toContain(secret);
    expect(dataText).not.toMatch(/\$2[aby]\$/);
    expect(dataText).not.toMatch(/"(password|newPassword|currentPassword|passwordHash|token|tokenHash)"\s*:/i);

    // DATA keeps this data as the idempotency record's responseData (DATA-IDEM-020).
    const records = (await server.readDocument()).idempotencyRecords ?? [];
    const record = records.find((r) => r.userId === LEAD.id && r.key === idempotencyKey);
    expect(record).toBeTruthy();
    const recordText = JSON.stringify(record);
    for (const secret of secrets) expect(recordText).not.toContain(secret);
    expect(recordText).not.toMatch(/\$2[aby]\$/);

    const replay = await changePassword(clientFor(server, cookie, LEAD.id), body, { idempotencyKey });
    const replayed = expectActionEnvelope(replay, { status: 200, replay: true });
    expect(replayed.data).toEqual(first.data);
    const replayText = JSON.stringify(replay.body);
    for (const secret of secrets) expect(replayText).not.toContain(secret);
    // The replay changes nothing: same hash, same epoch.
    expect(credentialOf(await server.readCredentials(), LEAD.id)).toMatchObject({ passwordHash: credential.passwordHash, sessionEpoch: credential.sessionEpoch });
  }, LONG);
});
