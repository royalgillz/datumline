// POST /api/auth/login with local accounts, against an in-process server that
// assembles DATA, the real IAM component and a stub NOTIF on a temporary store
// with the manual clock at START_ISO.
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Sign-in, Local accounts (sequence and Rules), Credentials Store
// (`signIns`, `lastSignInAtIso` kept out of the user record), Writes Across
// IAM Files (sign-in metadata written after the commit), Error Codes and
// Audit Action Codes; docs/intent/data-platform/data-platform-design.md,
// Shared conventions, Error envelope.
//
// Contracts these tests rely on beyond the designs:
//   - the login body is `{ email, password }` and the route takes no
//     `Idempotency-Key`; the session cookie is `groundline.sid` (http);
//   - the bcrypt comparison is observed through a pass-through spy on
//     bcryptjs `compare` and `compareSync`; the gate used by the concurrency
//     tests holds only the asynchronous `compare`, which is what lets the
//     comparison run outside the writer without blocking the event loop;
//   - `DUMMY_HASH` is exported by server/iam/passwords.js (see
//     tests/server/iam/passwords.test.js).
//
// Final location: tests/api/iam/login.test.js (Vitest project "api").
// Test data only: every name, email and password is fictional.
import * as nodeFs from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bcryptSpy = vi.hoisted(() => ({ calls: [], hold: null, onEnter: null }));

vi.mock('bcryptjs', async (importOriginal) => {
  const actual = await importOriginal();
  const compare = (password, hash, ...rest) => {
    bcryptSpy.calls.push([password, hash]);
    if (!bcryptSpy.hold) return actual.compare(password, hash, ...rest);
    const held = bcryptSpy.hold;
    const onEnter = bcryptSpy.onEnter;
    bcryptSpy.onEnter = null;
    onEnter?.();
    const result = held.then(() => actual.compare(password, hash, ...rest));
    return typeof rest[0] === 'function' ? undefined : result;
  };
  const compareSync = (password, hash) => {
    bcryptSpy.calls.push([password, hash]);
    return actual.compareSync(password, hash);
  };
  return { ...actual, compare, compareSync, default: { ...actual.default, compare, compareSync } };
});

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { costOf, DUMMY_HASH } from '../../../server/iam/passwords.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { bumpSessionEpoch, createIamProbeComponent } from '../../helpers/server/iam-pipeline-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';
import {
  auditEventsOf,
  getMe,
  hashFor,
  LOGIN_USER,
  PASSWORD,
  QAS_PASSWORD,
  readCredentialsFile,
  sessionCookieOf,
  signIn,
  signOut,
  startIamServer,
  withTimeout,
  WRONG_PASSWORD,
} from '../../helpers/server/iam-login-server.js';

const INVALID_MESSAGE = 'Email or password is incorrect.';
const INACTIVE_MESSAGE = 'This account is inactive. Contact your Administrator.';
const ABSOLUTE_EXPIRY_ISO = '2026-10-05T22:00:00.000Z'; // START_ISO + 8 h (GL_SESSION_ABSOLUTE_HOURS default)
const SYSTEM_TX = Object.freeze({ source: 'system', actor: { system: true, jobName: null } });

const { admin, qas, inactive, noPassword, archived } = LOGIN_USER;

function holdCompare() {
  let release;
  bcryptSpy.hold = new Promise((resolve) => {
    release = resolve;
  });
  const entered = new Promise((resolve) => {
    bcryptSpy.onEnter = resolve;
  });
  return {
    entered,
    release() {
      bcryptSpy.hold = null;
      release();
    },
  };
}

function settledFlag(promise) {
  const state = { settled: false };
  promise.then(
    () => {
      state.settled = true;
    },
    () => {
      state.settled = true;
    },
  );
  return state;
}

beforeEach(() => {
  bcryptSpy.calls.length = 0;
  bcryptSpy.hold = null;
  bcryptSpy.onEnter = null;
});

afterEach(async () => {
  bcryptSpy.hold = null;
  await closeAllTestServers();
});

describe('POST /api/auth/login, success', () => {
  // @spec IAM-LOGIN-001, IAM-LOGIN-017, IAM-LOGIN-018, IAM-LOGIN-019, IAM-IDP-003
  it('signs in " Admin@Test.Local " and answers 200 with the SessionUser and SessionInfo shapes', async () => {
    const server = await startIamServer();

    const res = await signIn(server, ' Admin@Test.Local ', PASSWORD);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['data']);
    expect(Object.keys(res.body.data).sort()).toEqual(['session', 'user']);
    const { user, session } = res.body.data;
    expect(Object.keys(user).sort()).toEqual(['capabilities', 'email', 'id', 'name', 'programCodes', 'role']);
    expect(user).toMatchObject({ id: admin.id, name: 'Test Administrator', email: 'admin@test.local', role: 'administrator', programCodes: [] });
    expect([...user.capabilities].sort()).toEqual([...capabilitiesFor('administrator')].sort());
    expect(session).toEqual({ provider: 'local', absoluteExpiresAtIso: ABSOLUTE_EXPIRY_ISO, idleTimeoutMinutes: null, idleExpiresAtIso: null });
    expect(sessionCookieOf(res)).toMatch(/^groundline\.sid=.+/);
  }, 30_000);

  // @spec IAM-LOGIN-018, IAM-IDP-003
  it('takes the role and capabilities of a QAS from the user record', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'qas@test.local', QAS_PASSWORD);

    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ id: qas.id, name: 'Test QAS', email: 'qas@test.local', role: 'qas', programCodes: [] });
    expect([...res.body.data.user.capabilities].sort()).toEqual([...capabilitiesFor('qas')].sort());
  }, 30_000);

  // @spec IAM-LOGIN-003
  it("looks the credential up by the user's ID: the admin email with the QAS password is compared against the admin hash and refused", async () => {
    const server = await startIamServer();
    const adminHash = await hashFor(PASSWORD, 12);

    const res = await signIn(server, 'admin@test.local', QAS_PASSWORD);

    expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(bcryptSpy.calls).toEqual([[QAS_PASSWORD, adminHash]]);
  }, 30_000);

  // @spec IAM-LOGIN-014, IAM-AUDIT-003, IAM-AUDIT-001
  it('commits user.signed_in with details.provider local and the user as entity', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'admin@test.local', PASSWORD);

    expect(res.status).toBe(200);
    const events = await auditEventsOf(server, 'user.signed_in');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'user.signed_in', entityType: 'user', entityId: admin.id, atIso: START_ISO });
    expect(events[0].details).toMatchObject({ provider: 'local' });
  }, 30_000);

  // @spec IAM-LOGIN-014
  it('creates the session only after the user.signed_in commit is durable', async () => {
    let armed = false;
    let releaseWrite;
    const writeHeld = new Promise((resolve) => {
      releaseWrite = resolve;
    });
    let signalHeld;
    const heldAtRename = new Promise((resolve) => {
      signalHeld = resolve;
    });
    const gatedFs = {
      ...nodeFs,
      async rename(from, to) {
        if (armed && String(to).endsWith('data.json')) {
          armed = false;
          signalHeld();
          await writeHeld;
        }
        return nodeFs.rename(from, to);
      },
    };
    const server = await startIamServer({ fs: gatedFs });
    armed = true;

    const pending = signIn(server, 'admin@test.local', PASSWORD);
    const flag = settledFlag(pending);
    await withTimeout(heldAtRename, 10_000, 'The sign-in never reached the data-store write.');
    await new Promise((r) => setTimeout(r, 150));

    expect(flag.settled).toBe(false);
    expect(await auditEventsOf(server, 'user.signed_in')).toHaveLength(0);

    releaseWrite();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(sessionCookieOf(res)).not.toBeNull();
    expect(await auditEventsOf(server, 'user.signed_in')).toHaveLength(1);
  }, 30_000);

  // @spec IAM-LOGIN-016
  it('regenerates the session ID: a sign-in that arrives with an existing session cookie gets a different one', async () => {
    const server = await startIamServer();
    const first = await signIn(server, 'admin@test.local', PASSWORD);
    const firstCookie = sessionCookieOf(first);
    expect(firstCookie).not.toBeNull();

    const second = await signIn(server, 'admin@test.local', PASSWORD, { cookie: firstCookie });

    expect(second.status).toBe(200);
    const secondCookie = sessionCookieOf(second);
    expect(secondCookie).not.toBeNull();
    expect(secondCookie).not.toBe(firstCookie);
    const me = await getMe(server, secondCookie);
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(admin.id);
  }, 30_000);

  // @spec IAM-LOGIN-016
  it('ignores a cookie value chosen by someone else and issues its own session ID', async () => {
    const server = await startIamServer();
    const planted = 'groundline.sid=planted-session-id-from-another-tab';

    const res = await signIn(server, 'admin@test.local', PASSWORD, { cookie: planted });

    expect(res.status).toBe(200);
    const cookie = sessionCookieOf(res);
    expect(cookie).not.toBeNull();
    expect(cookie).not.toBe(planted);
    expect(cookie).not.toContain('planted-session-id-from-another-tab');
  }, 30_000);

  // @spec IAM-LOGIN-020
  it('records lastSignInAtIso and lastProvider in the credentials signIns entry, not on the user record', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'admin@test.local', PASSWORD);
    expect(res.status).toBe(200);

    await vi.waitFor(
      async () => {
        const file = await readCredentialsFile(server);
        expect(file.signIns).toContainEqual({ userId: admin.id, lastSignInAtIso: START_ISO, lastProvider: 'local' });
      },
      { timeout: 5_000, interval: 50 },
    );
    const file = await readCredentialsFile(server);
    expect(file.signIns.filter((s) => s.userId === admin.id)).toHaveLength(1);
    const record = server.repo.get('users', admin.id);
    expect(record.version).toBe(1);
    expect(record).not.toHaveProperty('lastSignInAtIso');
  }, 30_000);

  // @spec IAM-LOGIN-021, IAM-LOGIN-022
  it('accepts an archived cost-10 hash and replaces it with a cost-12 hash of the same password, keeping sessionEpoch', async () => {
    const server = await startIamServer();
    const archivedHash = await hashFor(PASSWORD, 10);
    const before = await readCredentialsFile(server);
    expect(before.credentials.find((c) => c.userId === archived.id)).toMatchObject({ passwordHash: archivedHash, sessionEpoch: 1 });

    const res = await signIn(server, 'archived@test.local', PASSWORD);
    expect(res.status).toBe(200);

    await vi.waitFor(
      async () => {
        const entry = (await readCredentialsFile(server)).credentials.find((c) => c.userId === archived.id);
        expect(costOf(entry.passwordHash)).toBe(12);
      },
      { timeout: 10_000, interval: 50 },
    );
    const entry = (await readCredentialsFile(server)).credentials.find((c) => c.userId === archived.id);
    expect(entry.passwordHash).toMatch(/^\$2[ab]\$12\$/);
    expect(entry.passwordHash).not.toBe(archivedHash);
    expect(entry.sessionEpoch).toBe(1);
    expect(server.repo.get('users', archived.id).version).toBe(1);

    const again = await signIn(server, 'archived@test.local', PASSWORD);
    expect(again.status).toBe(200);
  }, 30_000);

  // @spec IAM-CONFIG-018
  it('under NODE_ENV=test with GL_TEST_PASSWORD_COST, keeps a hash at that cost and upgrades a lower one to it', async () => {
    const archivedHash = await hashFor(PASSWORD, 10);

    // Cost 10 is not below the configured 10: the sign-in records its time and keeps the hash.
    const keeping = await startIamServer({ env: { GL_TEST_PASSWORD_COST: '10' } });
    expect((await signIn(keeping, 'archived@test.local', PASSWORD)).status).toBe(200);
    await vi.waitFor(
      async () => expect((await readCredentialsFile(keeping)).signIns.some((s) => s.userId === archived.id)).toBe(true),
      { timeout: 10_000, interval: 50 },
    );
    expect((await readCredentialsFile(keeping)).credentials.find((c) => c.userId === archived.id).passwordHash).toBe(archivedHash);

    // Cost 10 is below the configured 11: the hash is replaced by a cost-11 hash of the same password.
    const upgrading = await startIamServer({ env: { GL_TEST_PASSWORD_COST: '11' } });
    expect((await signIn(upgrading, 'archived@test.local', PASSWORD)).status).toBe(200);
    await vi.waitFor(
      async () => expect(costOf((await readCredentialsFile(upgrading)).credentials.find((c) => c.userId === archived.id).passwordHash)).toBe(11),
      { timeout: 10_000, interval: 50 },
    );
    expect((await signIn(upgrading, 'archived@test.local', PASSWORD)).status).toBe(200);
  }, 30_000);

  // @spec IAM-LOGIN-008
  it('runs the bcrypt comparison outside the writer: a concurrent write commits while the comparison is held', async () => {
    const server = await startIamServer();
    const gate = holdCompare();

    const pending = signIn(server, 'admin@test.local', PASSWORD);
    await withTimeout(gate.entered, 10_000, 'The sign-in never reached an asynchronous bcrypt compare.');

    const write = server.repo.transact((tx) => tx.appendAudit({ action: 'store.checked', entityType: 'store', entityId: null }), SYSTEM_TX);
    const result = await withTimeout(write, 2_000, 'A concurrent write waited for the sign-in bcrypt comparison.');
    expect(result.commit.auditEventIds).toHaveLength(1);

    gate.release();
    const res = await pending;
    expect(res.status).toBe(200);
  }, 30_000);

  // @spec IAM-LOGIN-013
  it('re-checks the status inside the writer: a user deactivated while the password is compared gets no session', async () => {
    const server = await startIamServer();
    const gate = holdCompare();

    const pending = signIn(server, 'qas@test.local', QAS_PASSWORD);
    await withTimeout(gate.entered, 10_000, 'The sign-in never reached an asynchronous bcrypt compare.');
    // Deactivated after the request read the active user and before its writer transaction.
    await server.repo.transact((tx) => {
      const user = tx.get('users', qas.id);
      tx.update('users', qas.id, { ...user, status: 'inactive', deactivation: { atIso: START_ISO, byUserId: admin.id, reason: 'Left the pilot team.' } });
    }, SYSTEM_TX);
    gate.release();
    const res = await pending;

    // The designs fix that no session is created; ACCOUNT_INACTIVE (403) or a 401 both refuse.
    expect([401, 403]).toContain(res.status);
    expect(sessionCookieOf(res)).toBeNull();
    const signedIn = await auditEventsOf(server, 'user.signed_in');
    expect(signedIn.filter((e) => e.entityId === qas.id)).toHaveLength(0);
  }, 30_000);
});

describe('POST /api/auth/login, sessionEpoch re-check inside the writer', () => {
  /** A login server whose `probe` reaches IAM's credential writer (bumpSessionEpoch). */
  async function startWithProbe() {
    const probe = createIamProbeComponent();
    const server = await startIamServer({ extraComponents: [probe.component] });
    return Object.assign(server, { probe });
  }

  /** Signs `email` in while a sessionEpoch increment for `userId` commits during the held bcrypt comparison. */
  async function signInWhileEpochChanges(server, email, password, userId) {
    const gate = holdCompare();
    const pending = signIn(server, email, password);
    await withTimeout(gate.entered, 10_000, 'The sign-in never reached an asynchronous bcrypt compare.');
    // A password set or reset commits here, after the request read the epoch and before its writer transaction.
    await bumpSessionEpoch(server, userId);
    gate.release();
    return pending;
  }

  // @spec IAM-LOGIN-013
  it('refuses with 401 INVALID_CREDENTIALS, no session cookie and no user.signed_in when the sessionEpoch changed while the password was compared', async () => {
    const server = await startWithProbe();

    const res = await signInWhileEpochChanges(server, 'qas@test.local', QAS_PASSWORD, qas.id);

    expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(sessionCookieOf(res)).toBeNull();
    const signedIn = await auditEventsOf(server, 'user.signed_in');
    expect(signedIn.filter((e) => e.entityId === qas.id)).toHaveLength(0);
    // Control: with the epoch unchanged the same credentials sign in.
    const again = await signIn(server, 'qas@test.local', QAS_PASSWORD);
    expect(again.status).toBe(200);
    expect(sessionCookieOf(again)).not.toBeNull();
  }, 30_000);

  // @spec IAM-RATE-001
  it('counts the in-writer INVALID_CREDENTIALS refusal per email: nine wrong passwords plus that refusal limit the email', async () => {
    const server = await startWithProbe();
    for (let i = 0; i < 9; i += 1) {
      expectErrorEnvelope(await signIn(server, 'admin@test.local', WRONG_PASSWORD), { status: 401, code: 'INVALID_CREDENTIALS' });
    }

    const refused = await signInWhileEpochChanges(server, 'admin@test.local', PASSWORD, admin.id);
    expectErrorEnvelope(refused, { status: 401, code: 'INVALID_CREDENTIALS' });

    // The tenth counted failure limits the email, even for the correct password.
    expectErrorEnvelope(await signIn(server, 'admin@test.local', PASSWORD), { status: 429, code: 'RATE_LIMITED' });
    // Another email from the same client is not limited.
    expect((await signIn(server, 'qas@test.local', QAS_PASSWORD)).status).toBe(200);
  }, 60_000);

  // @spec IAM-RATE-002
  it('counts the in-writer INVALID_CREDENTIALS refusal per client IP: 29 failures plus that refusal limit the IP', async () => {
    const server = await startWithProbe();
    for (let i = 0; i < 29; i += 1) {
      expectErrorEnvelope(await signIn(server, `nobody${i}@test.local`, WRONG_PASSWORD), { status: 401, code: 'INVALID_CREDENTIALS' });
    }

    const refused = await signInWhileEpochChanges(server, 'admin@test.local', PASSWORD, admin.id);
    expectErrorEnvelope(refused, { status: 401, code: 'INVALID_CREDENTIALS' });

    // The thirtieth counted failure limits the client IP for every email.
    expectErrorEnvelope(await signIn(server, 'qas@test.local', QAS_PASSWORD), { status: 429, code: 'RATE_LIMITED' });
  }, 120_000);
});

describe('POST /api/auth/login, refusals', () => {
  // @spec IAM-LOGIN-004, IAM-LOGIN-007, IAM-LOGIN-011, IAM-AUDIT-003, IAM-AUDIT-001
  it('refuses an unknown email with 401 INVALID_CREDENTIALS after a dummy-hash comparison, auditing reason unknown_email with a null entity ID', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'nobody@test.local', PASSWORD);

    const error = expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(error.message).toBe(INVALID_MESSAGE);
    expect(bcryptSpy.calls).toEqual([[PASSWORD, DUMMY_HASH]]);
    expect(sessionCookieOf(res)).toBeNull();
    const events = await auditEventsOf(server, 'user.sign_in_failed');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'user', entityId: null });
    expect(events[0].details).toMatchObject({ reason: 'unknown_email' });
  }, 30_000);

  // @spec IAM-LOGIN-005, IAM-LOGIN-007, IAM-LOGIN-011, IAM-AUDIT-001
  it('refuses a user with no password (passwordHash null) with 401 after a dummy-hash comparison, auditing reason no_password', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'new.lead@test.local', PASSWORD);

    const error = expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(error.message).toBe(INVALID_MESSAGE);
    expect(bcryptSpy.calls).toEqual([[PASSWORD, DUMMY_HASH]]);
    const events = await auditEventsOf(server, 'user.sign_in_failed');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'user', entityId: noPassword.id });
    expect(events[0].details).toMatchObject({ reason: 'no_password' });
  }, 30_000);

  // @spec IAM-LOGIN-006, IAM-LOGIN-011, IAM-AUDIT-001
  it('refuses a wrong password with 401 INVALID_CREDENTIALS, auditing reason wrong_password', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'admin@test.local', WRONG_PASSWORD);

    const error = expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(error.message).toBe(INVALID_MESSAGE);
    expect(sessionCookieOf(res)).toBeNull();
    const events = await auditEventsOf(server, 'user.sign_in_failed');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'user', entityId: admin.id });
    expect(events[0].details).toMatchObject({ reason: 'wrong_password' });
    expect(await auditEventsOf(server, 'user.signed_in')).toHaveLength(0);
  }, 30_000);

  // @spec IAM-LOGIN-009, IAM-LOGIN-011, IAM-AUDIT-001
  it('refuses an inactive user with the right password with 403 ACCOUNT_INACTIVE, auditing reason inactive', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'inactive@test.local', PASSWORD);

    const error = expectErrorEnvelope(res, { status: 403, code: 'ACCOUNT_INACTIVE' });
    expect(error.message).toBe(INACTIVE_MESSAGE);
    expect(sessionCookieOf(res)).toBeNull();
    const events = await auditEventsOf(server, 'user.sign_in_failed');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'user', entityId: inactive.id });
    expect(events[0].details).toMatchObject({ reason: 'inactive' });
  }, 30_000);

  // @spec IAM-LOGIN-010
  it('refuses an inactive user with a wrong password with 401 INVALID_CREDENTIALS, never revealing the inactive state', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'inactive@test.local', WRONG_PASSWORD);

    const error = expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(error.message).toBe(INVALID_MESSAGE);
    const events = await auditEventsOf(server, 'user.sign_in_failed');
    expect(events).toHaveLength(1);
    expect(events[0].details).toMatchObject({ reason: 'wrong_password' });
  }, 30_000);

  // @spec IAM-ROLE-004
  it('gives a stored Care Navigator record no sign-in: its ID and a name-derived email are unknown, and it has no users record or credentials entry', async () => {
    const navigator = {
      id: 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F',
      version: 1,
      createdAtIso: START_ISO,
      createdByUserId: admin.id,
      updatedAtIso: START_ISO,
      updatedByUserId: admin.id,
      deleted: null,
      name: 'Test Navigator Avery',
      programCodes: ['HAVEN'],
    };
    const server = await startIamServer({ careNavigators: [navigator] });
    expect(server.repo.get('careNavigators', navigator.id)).toMatchObject({ id: navigator.id, name: navigator.name });

    for (const email of ['test.navigator.avery@test.local', navigator.id, `${navigator.id.toLowerCase()}@test.local`]) {
      const res = await signIn(server, email, PASSWORD);
      const error = expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
      expect(error.message).toBe(INVALID_MESSAGE);
      expect(sessionCookieOf(res)).toBeNull();
    }
    const failed = await auditEventsOf(server, 'user.sign_in_failed');
    expect(failed).toHaveLength(3);
    expect(failed.every((e) => e.entityId === null && e.details.reason === 'unknown_email')).toBe(true);
    expect(await auditEventsOf(server, 'user.signed_in')).toHaveLength(0);

    // The Care Navigator is a record, not a user: no users record and no credentials entry carry it.
    expect(server.repo.get('users', navigator.id)).toBeNull();
    expect(server.repo.list('users', {}).some((u) => u.name === navigator.name)).toBe(false);
    const file = await readCredentialsFile(server);
    expect(file.credentials.some((c) => c.userId === navigator.id)).toBe(false);
    expect(file.credentials.every((c) => c.userId.startsWith('USR-'))).toBe(true);
  }, 30_000);

  // @spec IAM-ROLE-004, IAM-LOGIN-004
  it('gives a Care Navigator email no sign-in: 401 INVALID_CREDENTIALS with reason unknown_email', async () => {
    const server = await startIamServer();

    const res = await signIn(server, 'care.navigator@test.local', PASSWORD);

    const error = expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(error.message).toBe(INVALID_MESSAGE);
    const events = await auditEventsOf(server, 'user.sign_in_failed');
    expect(events).toHaveLength(1);
    expect(events[0].entityId).toBeNull();
    expect(events[0].details).toMatchObject({ reason: 'unknown_email' });
  }, 30_000);
});

describe('IAM audit events carry no secret or MRN', () => {
  /** A fictional MRN-like value, sent where a careless audit write could copy it. */
  const MRN_LIKE = 'TESTMRN48213907';

  /** Every IAM audit event in the store, serialized. */
  async function serializedIamEvents(server) {
    const events = (server.repo.list('auditEvents', {}) ?? []).filter((e) => String(e.action).startsWith('user.'));
    return { events, text: JSON.stringify(events) };
  }

  function expectNoSecrets(text, passwords) {
    for (const password of passwords) expect(text).not.toContain(password);
    for (const marker of ['$2a$', '$2b$', 'passwordHash', 'tokenHash', 'subject', MRN_LIKE, '48213907']) expect(text).not.toContain(marker);
  }

  // @spec IAM-AUDIT-002
  it('writes user.signed_in and user.sign_in_failed (every reason) without the submitted passwords, hashes, tokens, subjects or an MRN-like value', async () => {
    const server = await startIamServer();
    const mrnPassword = `${MRN_LIKE}-Pebble`;

    expect((await signIn(server, 'admin@test.local', PASSWORD)).status).toBe(200);
    expect((await signIn(server, 'admin@test.local', mrnPassword)).status).toBe(401);
    expect((await signIn(server, `${MRN_LIKE.toLowerCase()}@test.local`, mrnPassword)).status).toBe(401);
    expect((await signIn(server, 'new.lead@test.local', PASSWORD)).status).toBe(401);
    expect((await signIn(server, 'inactive@test.local', PASSWORD)).status).toBe(403);

    const { events, text } = await serializedIamEvents(server);
    const actions = events.map((e) => `${e.action}:${e.details?.reason ?? ''}`).sort();
    expect(actions).toEqual(
      ['user.sign_in_failed:inactive', 'user.sign_in_failed:no_password', 'user.sign_in_failed:unknown_email', 'user.sign_in_failed:wrong_password', 'user.signed_in:'].sort(),
    );
    expectNoSecrets(text, [PASSWORD, mrnPassword, WRONG_PASSWORD]);
    // The hashes actually stored for these accounts are absent too.
    expect(text).not.toContain(await hashFor(PASSWORD, 12));
  }, 60_000);

  // @spec IAM-AUDIT-002
  it('writes user.signed_out without the password, hashes, the session cookie or an MRN-like value', async () => {
    const server = await startIamServer();
    const res = await signIn(server, 'admin@test.local', PASSWORD);
    const cookie = sessionCookieOf(res);
    expect(cookie).not.toBeNull();
    const out = await signOut(server, cookie, admin.id);
    expect([200, 204]).toContain(out.status);

    const { events, text } = await serializedIamEvents(server);
    expect(events.map((e) => e.action).sort()).toEqual(['user.signed_in', 'user.signed_out']);
    expectNoSecrets(text, [PASSWORD]);
    expect(text).not.toContain(cookie.split('=')[1]);
    expect(text).not.toContain(decodeURIComponent(cookie.split('=')[1]));
  }, 30_000);
});

describe('POST /api/auth/login, write failures', () => {
  // @spec IAM-LOGIN-015
  it('answers 503 STORE_WRITE_FAILED and creates no session when the user.signed_in commit cannot be written', async () => {
    const fs = createFaultyFs();
    const server = await startIamServer({ fs });
    fs.setFail('writeFile', { code: 'ENOSPC', times: 1, match: (p) => typeof p === 'string' && p.includes('data.json.tmp') });

    const res = await signIn(server, 'admin@test.local', PASSWORD);

    expectErrorEnvelope(res, { status: 503, code: 'STORE_WRITE_FAILED' });
    expect(sessionCookieOf(res)).toBeNull();
    expect(await auditEventsOf(server, 'user.signed_in')).toHaveLength(0);
    const file = await readCredentialsFile(server);
    expect(file.signIns).toEqual([]);

    const retry = await signIn(server, 'admin@test.local', PASSWORD);
    expect(retry.status).toBe(200);
    expect(sessionCookieOf(retry)).not.toBeNull();
  }, 30_000);

  // @spec IAM-LOGIN-012, IAM-BOOT-007
  it('still refuses the sign-in when user.sign_in_failed cannot be written, and counts the failure in iam.signInAudit', async () => {
    const fs = createFaultyFs();
    const server = await startIamServer({ fs });
    fs.setFail('writeFile', { code: 'ENOSPC', times: 1, match: (p) => typeof p === 'string' && p.includes('data.json.tmp') });

    const res = await signIn(server, 'admin@test.local', WRONG_PASSWORD);

    const error = expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(error.message).toBe(INVALID_MESSAGE);
    expect(await auditEventsOf(server, 'user.sign_in_failed')).toHaveLength(0);
    const condition = server.health.adminView().conditions.find((c) => c.name === 'iam.signInAudit');
    expect(condition).toMatchObject({ degraded: true });
    expect(condition.details).toMatchObject({ failedWrites: 1 });

    // A later successful user.sign_in_failed write clears `degraded`; the count of failed writes stays.
    expectErrorEnvelope(await signIn(server, 'admin@test.local', WRONG_PASSWORD), { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(await auditEventsOf(server, 'user.sign_in_failed')).toHaveLength(1);
    const recovered = server.health.adminView().conditions.find((c) => c.name === 'iam.signInAudit');
    expect(recovered).toMatchObject({ degraded: false });
    expect(recovered.details).toMatchObject({ failedWrites: 1 });
  }, 30_000);
});
