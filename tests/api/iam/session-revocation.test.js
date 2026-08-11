// @vitest-environment node
// HTTP tests for session revocation (sub-slice 10b, area B3; identity-access
// design: Sessions > Session lifecycle and "Sessions and the live-update
// stream", Credentials Store, Writes Across IAM Files, User Records and
// Lifecycle > Actions; data-platform design: Live Updates and the hub's
// sendToUser, sendToSession (decisions-10 G231) and closeStreams).
//
// Expected behavior:
//   - a revocation is a password set or reset through a token, an own-password
//     change, a deactivation or "sign out everywhere" (identity unlink waits
//     for redirect providers, G221); it increments the user's sessionEpoch in
//     credentials.json and, after the commit, deletes the revoked session
//     records from sessions.json. Sign-out, expiry, a bcrypt cost-upgrade
//     rehash at sign-in and every other user action leave the epoch as it is;
//   - deactivation, a token password set or reset and sign out everywhere
//     revoke every session of the user; an own-password change revokes every
//     session but the caller's;
//   - a revocation other than deactivation sends `session` { reason:
//     "signed_out" } to the user's streams and then closes them, except the
//     streams of the session that changed its own password, which get nothing
//     and stay open; IAM reaches the streams only through the live hub
//     (sendToUser or sendToSession, then closeStreams), with no stream list
//     of its own;
//   - cleanup and events come only after both the credentials and the
//     data-store writes are durable: a failed data.json write revokes nothing
//     and sends nothing; a failed sessions.json write after the commit still
//     reports success, and the epoch check refuses the revoked sessions.
//
// G231: the own-password-change hub calls (sendToSession per revoked
// session, then closeStreams({ sessionId })) are DATA-LIVE-044 beside
// IAM-STREAM-004 and IAM-STREAM-009.
//
// The hub calls are observed by wrapping createLiveHub (server/live/sse.js)
// with vi.mock, as tests/api/iam/live-hub-delivery.test.js does: the wrapper
// records each call and then calls the hub's own function.
//
// Servers: startUserAdminServer (tests/helpers/server/user-admin-server.js)
// with the Administrator signed in; for the file-fault tests, a server built
// like tests/api/iam/credential-transactions.test.js (real IAM, stub MDATA,
// one faulty fs shared by DATA and IAM).
// Final location: tests/api/iam/session-revocation.test.js (Vitest project "api").
// Test data only: every name, email and password is fictional.

import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';
import { hashSessionId } from '../../../server/iam/session-store.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createStubNotify } from '../../helpers/server/fixture-component.js';
import {
  createStubMdata,
  credentialsDocument,
  IAM_TEST_ACCOUNTS,
  IAM_TEST_PASSWORD,
  IAM_TEST_PROGRAMS,
  iamTestEnv,
  storedUserRecord,
} from '../../helpers/server/iam-test-server.js';
import { unsignCookieValue } from '../../helpers/server/iam-session-server.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { createSessionClient, sessionCookieFrom, signIn } from '../../helpers/server/session-client.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';
import { startUserAdminServer, tokenFromLink } from '../../helpers/server/user-admin-server.js';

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
        sendToSession(sessionId, event) {
          hubCalls.push({ fn: 'sendToSession', sessionId, event });
          return hub.sendToSession(sessionId, event);
        },
        closeStreams(target) {
          hubCalls.push({ fn: 'closeStreams', target: { ...target } });
          return hub.closeStreams(target);
        },
      };
    },
  };
});

const A = IAM_TEST_ACCOUNTS;
const QAS = A.qas;
const LONG = 120_000;
const EVENT_WAIT_MS = 3000;
const CLOSE_WAIT_MS = 2500;
const NEW_PASSWORD = 'Harbor-Lantern-Quietly-47';
const SIGNED_OUT = { event: 'session', data: { reason: 'signed_out' } };
const ABSOLUTE_LIFETIME_MS = 8 * 60 * 60 * 1000;

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  hubCalls.splice(0);
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Local helpers

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retries `check` until it stops throwing (post-commit work may still be in flight). */
async function eventually(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(50);
    }
  }
}

function sidHashOf(cookie) {
  return hashSessionId(unsignCookieValue(cookie.slice(cookie.indexOf('=') + 1)).sid);
}

async function readSessions(server) {
  return JSON.parse(await readFile(join(server.dir, 'sessions.json'), 'utf8')).sessions;
}

async function epochOf(server, userId) {
  const file = JSON.parse(await readFile(join(server.dir, 'credentials.json'), 'utf8'));
  return file.credentials.find((c) => c.userId === userId).sessionEpoch;
}

/** A fresh session of one account (its own cookie and session record). */
async function newSession(server, key, password = IAM_TEST_PASSWORD) {
  const account = A[key];
  const result = await signIn(server, { email: account.email, password, origin: TEST_ORIGIN });
  return { ...result, account, sidHash: sidHashOf(result.cookie) };
}

function clientFor(server, cookie, userId) {
  return createSessionClient(server.url, { cookie, expectedUserId: userId, origin: TEST_ORIGIN });
}

async function openStream(server, session) {
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(session.user.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

function sessionPayloads(stream) {
  return stream.events.filter((e) => e.event === 'session').map((e) => e.data);
}

async function expectStreamOpen(stream, waitMs = 300) {
  await sleep(waitMs);
  const from = stream.events.length;
  const heartbeat = await stream.waitFor((e, i) => i >= from && e.event === 'heartbeat', EVENT_WAIT_MS);
  expect(heartbeat.event).toBe('heartbeat');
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

/** The stream gets `session` { reason: "signed_out" } as its last event, then the server closes it. */
async function expectSignedOutThenClosed(stream) {
  const event = await stream.next('session', EVENT_WAIT_MS);
  expect(event.data).toEqual({ reason: 'signed_out' });
  await expectStreamClosed(stream);
  expect(stream.events.at(-1)).toMatchObject({ event: 'session', data: { reason: 'signed_out' } });
}

async function expectRefused(server, session, reason = 'missing') {
  const res = await clientFor(server, session.cookie, session.user.id).get('/api/auth/me');
  expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason } });
}

async function expectAccepted(server, session, cookie = session.cookie) {
  const res = await clientFor(server, cookie, session.user.id).get('/api/auth/me');
  expect(res.status).toBe(200);
}

async function expectRecordsGone(server, sessions) {
  await eventually(async () => {
    const records = await readSessions(server);
    for (const s of sessions) expect(records[s.sidHash]).toBeUndefined();
  });
}

function versionOf(server, userId) {
  return server.repo.get('users', userId).version;
}

function revokeSessions(server, userId, opts) {
  return server.client.action('users', userId, 'revokeSessions', { baseVersion: versionOf(server, userId) }, opts);
}

function deactivate(server, userId) {
  return server.client.action('users', userId, 'deactivate', {
    baseVersion: versionOf(server, userId),
    reason: 'Moved to another team.',
    confirmedOpenWorkIds: [],
  });
}

async function issueLink(server, userId, purpose) {
  const res = await server.client.action('users', userId, 'issueSetupLink', { baseVersion: versionOf(server, userId), purpose });
  return tokenFromLink(expectActionEnvelope(res, { status: 200 }).data.link);
}

function setPassword(server, token, password) {
  return server.anonymous().post('/api/auth/password/setup', { token, password }, { idempotencyKey: null });
}

function changeOwnPassword(session, server) {
  return clientFor(server, session.cookie, session.user.id).post('/api/auth/password/change', {
    currentPassword: IAM_TEST_PASSWORD,
    newPassword: NEW_PASSWORD,
  });
}

// --- the file-fault server (as in credential-transactions.test.js) ---------------------------

function storedProgram(program) {
  return { version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, ...program };
}

async function startFaultServer() {
  const accounts = Object.values(A);
  const fs = createFaultyFs();
  const notify = createStubNotify();
  const store = buildDocument(
    { users: accounts.map(storedUserRecord), programs: IAM_TEST_PROGRAMS.map(storedProgram) },
    { fixtureCollections: false },
  );
  const server = await startTestServer({
    components: [dataComponent, createIamComponent({ env: iamTestEnv(), fs }), createStubMdata(), notify.component],
    notify,
    store,
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    fs,
  });
  const admin = await newSession(server, 'admin');
  return Object.assign(server, { faultyFs: fs, client: admin.client });
}

const isDataTmp = (path) => basename(String(path)).startsWith('data.json.tmp');
const isSessionsFile = (path) => basename(String(path)).startsWith('sessions.json');

// ---------------------------------------------------------------------------

describe('own-password change', () => {
  // @spec IAM-SESS-007, IAM-SESS-003, IAM-SESS-004, IAM-STREAM-004
  it("revokes every other session of the user, keeps the caller's, and signs out only the other sessions' streams", async () => {
    const server = await startUserAdminServer();
    const caller = await newSession(server, 'qas');
    const second = await newSession(server, 'qas');
    const third = await newSession(server, 'qas');
    const admin = await newSession(server, 'admin');
    const callerStream = await openStream(server, caller);
    const secondStream = await openStream(server, second);
    const adminStream = await openStream(server, admin);
    const epochBefore = await epochOf(server, QAS.id);

    const res = await changeOwnPassword(caller, server);
    expectActionEnvelope(res, { status: 200 });
    // A reissue may set a new cookie (IAM-PWD-014); otherwise the caller's cookie carries on.
    const callerCookie = sessionCookieFrom(res.headers) ?? caller.cookie;

    expect(await epochOf(server, QAS.id)).toBe(epochBefore + 1);
    await expectSignedOutThenClosed(secondStream);
    await expectStreamOpen(callerStream);
    expect(sessionPayloads(callerStream)).toEqual([]);
    await expectStreamOpen(adminStream);
    expect(sessionPayloads(adminStream)).toEqual([]);

    await expectRefused(server, second);
    await expectRefused(server, third);
    await expectAccepted(server, caller, callerCookie);
    await expectAccepted(server, admin);

    await expectRecordsGone(server, [second, third]);
    const records = await readSessions(server);
    expect(records[sidHashOf(callerCookie)]).toMatchObject({ userId: QAS.id, epoch: epochBefore + 1 });
    expect(records[admin.sidHash]).toBeTruthy();
  }, LONG);

  // @spec IAM-STREAM-009, IAM-STREAM-004, DATA-LIVE-044
  it('reaches the other sessions through the hub: sendToSession then closeStreams({ sessionId }) for each, nothing for the caller (G231)', async () => {
    const server = await startUserAdminServer();
    const caller = await newSession(server, 'qas');
    const second = await newSession(server, 'qas');
    const third = await newSession(server, 'qas');
    await openStream(server, caller);
    await openStream(server, second);
    hubCalls.splice(0);

    expectActionEnvelope(await changeOwnPassword(caller, server), { status: 200 });

    await eventually(() => {
      for (const s of [second, third]) {
        const send = hubCalls.findIndex((c) => c.fn === 'sendToSession' && c.sessionId === s.sidHash);
        const close = hubCalls.findIndex((c) => c.fn === 'closeStreams' && c.target.sessionId === s.sidHash);
        expect(send).toBeGreaterThanOrEqual(0);
        expect(hubCalls[send].event).toEqual(SIGNED_OUT);
        expect(close).toBeGreaterThan(send);
      }
    });
    expect(hubCalls.filter((c) => c.sessionId === caller.sidHash || c.target?.sessionId === caller.sidHash)).toEqual([]);
    // A user-wide send or close would reach the caller's streams too.
    expect(hubCalls.filter((c) => c.userId === QAS.id || c.target?.userId === QAS.id)).toEqual([]);
  }, LONG);
});

/**
 * A revocation of every session of a user goes through the hub as one
 * sendToUser(userId, signed_out) followed by closeStreams({ userId }), with no
 * per-session send or close for any of the user's sessions (IAM-STREAM-009).
 */
async function expectUserWideRevocation(userId, sessions) {
  const sidHashes = sessions.map((s) => s.sidHash);
  await eventually(() => {
    const send = hubCalls.findIndex((c) => c.fn === 'sendToUser' && c.userId === userId);
    expect(send).toBeGreaterThanOrEqual(0);
    expect(hubCalls[send].event).toEqual(SIGNED_OUT);
    const close = hubCalls.findIndex((c) => c.fn === 'closeStreams' && c.target.userId === userId);
    expect(close).toBeGreaterThan(send);
    expect(hubCalls[close].target).toEqual({ userId });
  });
  expect(hubCalls.filter((c) => c.fn === 'sendToSession' && sidHashes.includes(c.sessionId))).toEqual([]);
  expect(hubCalls.filter((c) => c.fn === 'closeStreams' && sidHashes.includes(c.target.sessionId))).toEqual([]);
}

describe('sign out everywhere', () => {
  // @spec IAM-SESS-008, IAM-SESS-003, IAM-SESS-004, IAM-STREAM-004
  it("revokes every session of the user, sends signed_out to each of the user's streams and then closes them", async () => {
    const server = await startUserAdminServer();
    const one = await newSession(server, 'qas');
    const two = await newSession(server, 'qas');
    const streamOne = await openStream(server, one);
    const streamTwo = await openStream(server, two);
    const epochBefore = await epochOf(server, QAS.id);

    expectActionEnvelope(await revokeSessions(server, QAS.id), { status: 200 });

    expect(await epochOf(server, QAS.id)).toBe(epochBefore + 1);
    await expectSignedOutThenClosed(streamOne);
    await expectSignedOutThenClosed(streamTwo);
    await expectRefused(server, one);
    await expectRefused(server, two);
    await expectRecordsGone(server, [one, two]);
    // The Administrator who acted stays signed in.
    expect((await server.client.get('/api/auth/me')).status).toBe(200);
    // The user signs in again with the same password.
    await expectAccepted(server, await newSession(server, 'qas'));
  }, LONG);

  // @spec IAM-STREAM-009
  it('revokes every session through sendToUser and then closeStreams({ userId }), never per session', async () => {
    const server = await startUserAdminServer();
    const one = await newSession(server, 'qas');
    const two = await newSession(server, 'qas');
    await openStream(server, one);
    await openStream(server, two);
    hubCalls.splice(0);

    expectActionEnvelope(await revokeSessions(server, QAS.id), { status: 200 });

    await expectUserWideRevocation(QAS.id, [one, two]);
  }, LONG);
});

describe('password set or reset through a token', () => {
  // @spec IAM-SESS-006, IAM-SESS-003, IAM-SESS-004, IAM-STREAM-004
  it('a reset revokes every existing session of the user and signs out their streams', async () => {
    const server = await startUserAdminServer();
    const one = await newSession(server, 'qas');
    const two = await newSession(server, 'qas');
    const stream = await openStream(server, one);
    const token = await issueLink(server, QAS.id, 'reset');
    // Issuing a reset link revokes nothing: the current password keeps working until the link is used.
    await expectAccepted(server, one);
    const epochBefore = await epochOf(server, QAS.id);

    const res = await setPassword(server, token, NEW_PASSWORD);
    expect(res.status).toBe(200);

    expect(await epochOf(server, QAS.id)).toBe(epochBefore + 1);
    await expectSignedOutThenClosed(stream);
    await expectRefused(server, one);
    await expectRefused(server, two);
    await expectRecordsGone(server, [one, two]);
    await expectAccepted(server, await newSession(server, 'qas', NEW_PASSWORD));
  }, LONG);

  // @spec IAM-SESS-006, IAM-SESS-003
  it('a first password set through a setup token increments sessionEpoch', async () => {
    const server = await startUserAdminServer();
    const token = await issueLink(server, A.unset.id, 'setup');
    const epochBefore = await epochOf(server, A.unset.id);

    const res = await setPassword(server, token, NEW_PASSWORD);
    expect(res.status).toBe(200);

    expect(await epochOf(server, A.unset.id)).toBe(epochBefore + 1);
    await expectAccepted(server, await newSession(server, 'unset', NEW_PASSWORD));
  }, LONG);

  // @spec IAM-STREAM-009
  it('a reset revokes every session through sendToUser and then closeStreams({ userId }), never per session', async () => {
    const server = await startUserAdminServer();
    const one = await newSession(server, 'qas');
    const two = await newSession(server, 'qas');
    await openStream(server, one);
    await openStream(server, two);
    const token = await issueLink(server, QAS.id, 'reset');
    hubCalls.splice(0);

    expect((await setPassword(server, token, NEW_PASSWORD)).status).toBe(200);

    await expectUserWideRevocation(QAS.id, [one, two]);
  }, LONG);
});

describe('deactivation', () => {
  // @spec IAM-SESS-005, IAM-SESS-003, IAM-SESS-004, IAM-TXN-006
  it('revokes every session of the user after both files are durable, and publishes the change ref', async () => {
    const server = await startUserAdminServer();
    const target = A.opsPersonnel;
    const one = await newSession(server, 'opsPersonnel');
    const two = await newSession(server, 'opsPersonnel');
    const stream = await openStream(server, one);
    const admin = await newSession(server, 'admin');
    const adminStream = await openStream(server, admin);
    const epochBefore = await epochOf(server, target.id);

    const res = await deactivate(server, target.id);
    expectActionEnvelope(res, { status: 200 });

    // When the session event arrives, both writes are already on disk.
    const event = await stream.next('session', EVENT_WAIT_MS);
    expect(event.data).toEqual({ reason: 'deactivated' });
    expect(await epochOf(server, target.id)).toBe(epochBefore + 1);
    const stored = (await server.readDocument()).users.find((u) => u.id === target.id);
    expect(stored.status).toBe('inactive');
    await expectStreamClosed(stream);

    const change = await adminStream.waitFor(
      (e) => e.event === 'change' && (e.data?.changes ?? []).some((c) => c.collection === 'users' && c.id === target.id),
      EVENT_WAIT_MS,
    );
    expect(change.data.changes.find((c) => c.id === target.id)).toMatchObject({ collection: 'users', version: stored.version });

    // The revoked records are gone and the epoch moved, so the session checks
    // answer `missing` before they reach the status check (identity-access
    // design, Request Pipeline flowchart; IAM-PIPE-011, IAM-SESS-003, 004);
    // the stream already carried `deactivated`.
    await expectRefused(server, one);
    await expectRefused(server, two);
    await expectRecordsGone(server, [one, two]);
  }, LONG);
});

describe('what is not a revocation', () => {
  // @spec IAM-SESS-003, IAM-SESS-004, IAM-CRED-012
  it('sign-out and expiry end a session without incrementing sessionEpoch or touching the other sessions', async () => {
    const server = await startUserAdminServer();
    const leaving = await newSession(server, 'qas');
    const staying = await newSession(server, 'qas');
    const epochBefore = await epochOf(server, QAS.id);

    const out = await clientFor(server, leaving.cookie, QAS.id).post('/api/auth/logout', {}, { idempotencyKey: null });
    expect([200, 204]).toContain(out.status);
    expect(await epochOf(server, QAS.id)).toBe(epochBefore);
    await expectAccepted(server, staying);

    server.clock.advance(ABSOLUTE_LIFETIME_MS + 60 * 1000);
    await expectRefused(server, staying, 'expired');
    expect(await epochOf(server, QAS.id)).toBe(epochBefore);
  }, LONG);

  // @spec IAM-CRED-012
  it('leaves sessionEpoch alone for user actions that revoke nothing: edit, reset link issue, reactivation, a failed password change', async () => {
    const server = await startUserAdminServer();
    const qas = await newSession(server, 'qas');
    const before = { qas: await epochOf(server, QAS.id), inactive: await epochOf(server, A.inactive.id) };

    expectActionEnvelope(await server.client.action('users', QAS.id, 'update', { baseVersion: versionOf(server, QAS.id), name: 'Test QAS Renamed' }), { status: 200 });
    await issueLink(server, QAS.id, 'reset');
    expectActionEnvelope(await server.client.action('users', A.inactive.id, 'reactivate', { baseVersion: versionOf(server, A.inactive.id) }), { status: 200 });
    const failed = await clientFor(server, qas.cookie, QAS.id).post('/api/auth/password/change', {
      currentPassword: 'Not-The-Current-Password-11',
      newPassword: NEW_PASSWORD,
    });
    expectErrorEnvelope(failed, { status: 422, code: 'VALIDATION_FAILED' });

    expect(await epochOf(server, QAS.id)).toBe(before.qas);
    expect(await epochOf(server, A.inactive.id)).toBe(before.inactive);
    await expectAccepted(server, qas);
  }, LONG);

  // @spec IAM-CRED-012
  it('replaces the hash at sign-in for a bcrypt cost upgrade without incrementing sessionEpoch', async () => {
    // The test accounts are hashed at cost 4; a target cost of 5 makes sign-in rehash.
    const server = await startUserAdminServer({ env: { GL_TEST_PASSWORD_COST: '5' }, signIn: [] });
    const epochBefore = await epochOf(server, QAS.id);
    const session = await newSession(server, 'qas');

    const credential = await eventually(async () => {
      const file = await server.readCredentials();
      const entry = file.credentials.find((c) => c.userId === QAS.id);
      expect(bcrypt.getRounds(entry.passwordHash)).toBe(5);
      return entry;
    }, 8000);

    expect(await bcrypt.compare(IAM_TEST_PASSWORD, credential.passwordHash)).toBe(true);
    expect(credential.sessionEpoch).toBe(epochBefore);
    await expectAccepted(server, session);
  }, LONG);
});

describe('order and failure after the commit', () => {
  // @spec IAM-TXN-006, IAM-SESS-004
  it('revokes nothing and sends nothing when the data.json write fails; the retry then revokes', async () => {
    const server = await startFaultServer();
    const one = await newSession(server, 'qas');
    const stream = await openStream(server, one);
    const epochBefore = await epochOf(server, QAS.id);
    const idempotencyKey = '3e9a1c75-2b4d-4f86-a0c3-7d5e1f2b8a94';
    server.faultyFs.reset();
    server.faultyFs.setFail('rename', { code: 'ENOSPC', times: 1, match: isDataTmp });

    const failed = await revokeSessions(server, QAS.id, { idempotencyKey });
    expectErrorEnvelope(failed, { status: 503, code: 'STORE_WRITE_FAILED' });

    expect(await epochOf(server, QAS.id)).toBe(epochBefore);
    await expectStreamOpen(stream);
    expect(sessionPayloads(stream)).toEqual([]);
    await expectAccepted(server, one);
    expect((await readSessions(server))[one.sidHash]).toBeTruthy();

    server.faultyFs.setFail('rename', null);
    expectActionEnvelope(await revokeSessions(server, QAS.id, { idempotencyKey }), { status: 200 });
    expect(await epochOf(server, QAS.id)).toBe(epochBefore + 1);
    await expectSignedOutThenClosed(stream);
    await expectRefused(server, one);
    await expectRecordsGone(server, [one]);
  }, LONG);

  // @spec IAM-TXN-007
  it('reports the committed revocation as successful when the sessions file cannot be written, and the epoch still refuses the sessions', async () => {
    const server = await startFaultServer();
    const one = await newSession(server, 'qas');
    const two = await newSession(server, 'qas');
    const epochBefore = await epochOf(server, QAS.id);
    for (const op of ['open', 'rename', 'writeFile']) server.faultyFs.setFail(op, { code: 'ENOSPC', times: 100, match: isSessionsFile });

    const res = await revokeSessions(server, QAS.id);

    expectActionEnvelope(res, { status: 200 });
    expect(server.repo.list('auditEvents', {}).some((e) => e.action === 'user.sessions_revoked' && e.entityId === QAS.id)).toBe(true);
    expect(await epochOf(server, QAS.id)).toBe(epochBefore + 1);
    await expectRefused(server, one);
    await expectRefused(server, two);
  }, LONG);
});
