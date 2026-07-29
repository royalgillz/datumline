// @vitest-environment node
// HTTP tests for IAM writes that span files (sub-slice 2b; identity-access
// design: Writes Across IAM Files, Credentials Store, Health conditions;
// data-platform design: Transaction participants, Writer queue and commit
// steps 4 to 7, Error envelope `STORE_WRITE_FAILED` and
// `INTEGRITY_VIOLATION`, System Health `store.integrityViolations`, Store
// Model > Collection catalogue).
//
// An IAM action that changes credentials runs in one writer slot: it
// computes and validates everything first, writes credentials.json as the
// transaction's unit-of-work participant after commit validation and before
// data.json, and, when the data.json write fails, writes the previous
// credentials back (503 STORE_WRITE_FAILED, nothing changed). When that
// restore fails as well, the in-memory credentials keep matching the file,
// health records the integrity violation `credentials_without_commit` with
// the user ID, and the response is 500 INTEGRITY_VIOLATION. Session cleanup
// after the commit is best effort, and sign-in metadata is written after
// the commit, outside the protocol. Neither credentials.json nor any of its
// secrets ever reaches a response, and data.json never holds them.
//
// The action that changes credentials in sub-slice 2b is POST /api/users
// (the user record, user.created and the user's empty credentials entry in
// one commit). The other credential-changing actions (deactivate, setup
// links, sign out everywhere, own-password change) are covered by
// user-actions.test.js, setup-links.test.js, password-change.test.js and
// session-revocation.test.js beside this file.
//
// The server runs in-process (startTestServer) with the real IAM component
// built by createIamComponent({ env, fs }) and the stub MDATA sibling of
// helpers/server/iam-test-server.js; DATA and IAM share one faulty fs
// adapter (helpers/server/faulty-fs.js), so a test can fail the data.json
// rename, the credentials restore or the sessions.json write.
// Test data only: every name, email, hash and token below is fictional.

import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';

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
import { buildDocument, sha256Hex } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { signIn } from '../../helpers/server/session-client.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { DESIGN_TIMINGS, START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const ACCOUNTS = Object.values(IAM_TEST_ACCOUNTS);
const TOKEN_HASH = sha256Hex('fictional-setup-token-for-unset');
const SUBJECT = 'sub-fictional-admin-0001';
const HASH_PREFIXES = ['$2a$', '$2b$', '$2y$'];

const NEW_USER = Object.freeze({ name: 'Test New Coach', email: 'new.coach@test.local', role: 'ops_personnel', programCodes: ['HAVEN'] });

afterEach(async () => {
  await closeAllTestServers();
});

function storedProgram(program) {
  return { version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, ...program };
}

/** credentials.json with a token and a linked identity, so their secrets exist to leak. */
function credentialsWithSecrets() {
  const doc = credentialsDocument(ACCOUNTS);
  doc.identities.push({
    id: `IDN-${testUlid(51)}`,
    userId: ADMIN.id,
    provider: 'oidc-test',
    issuer: 'https://idp.test.local',
    tenantId: null,
    subject: SUBJECT,
    emailAtLink: ADMIN.email,
    linkedAtIso: START_ISO,
    linkedByUserId: ADMIN.id,
  });
  doc.tokens.push({
    id: `TKN-${testUlid(52)}`,
    tokenHash: TOKEN_HASH,
    userId: IAM_TEST_ACCOUNTS.unset.id,
    purpose: 'setup',
    issuedAtIso: START_ISO,
    issuedByUserId: ADMIN.id,
    expiresAtIso: '2026-10-08T14:00:00.000Z',
    usedAtIso: null,
    revokedAtIso: null,
  });
  return doc;
}

async function startTxnServer({ credentials, timings } = {}) {
  const fs = createFaultyFs();
  const notify = createStubNotify();
  const store = buildDocument(
    { users: ACCOUNTS.map(storedUserRecord), programs: IAM_TEST_PROGRAMS.map(storedProgram) },
    { fixtureCollections: false },
  );
  const server = await startTestServer({
    components: [dataComponent, createIamComponent({ env: iamTestEnv(), fs }), createStubMdata(), notify.component],
    notify,
    store,
    siblingFiles: { 'credentials.json': credentials ?? credentialsDocument(ACCOUNTS) },
    fs,
    ...(timings ? { timings } : {}),
  });
  return Object.assign(server, { faultyFs: fs, credentialsPath: join(server.dir, 'credentials.json') });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits until the sign-in metadata (and any rehash) written after the
 * sign-in commit has landed and credentials.json stops changing.
 */
async function settleCredentials(server, userId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let stableSince = Date.now();
  for (;;) {
    const text = await readFile(server.credentialsPath, 'utf8');
    if (text !== last) {
      last = text;
      stableSince = Date.now();
    }
    let signedIn = false;
    try {
      signedIn = JSON.parse(text).signIns.some((s) => s.userId === userId);
    } catch {
      signedIn = false;
    }
    if ((signedIn && Date.now() - stableSince >= 400) || Date.now() > deadline) return text;
    await delay(50);
  }
}

async function signInAdmin(server) {
  const session = await signIn(server, { email: ADMIN.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
  await settleCredentials(server, ADMIN.id);
  return session;
}

function usersWithEmail(server, email) {
  return server.repo.list('users', {}).filter((u) => u.email === email);
}

async function tmpFiles(dir) {
  return (await readdir(dir)).filter((n) => n.includes('.tmp'));
}

function isDataTmp(path) {
  return basename(String(path)).startsWith('data.json.tmp');
}

function isCredentialsPath(path) {
  return basename(String(path)).startsWith('credentials.json');
}

function renameTrail(fs) {
  return fs.calls
    .filter((c) => c.op === 'rename' && (isDataTmp(c.path) || isCredentialsPath(c.path)))
    .map((c) => `${basename(String(c.to))}${c.failed ? ':failed' : ''}`);
}

describe('one writer slot, validation before any write', () => {
  // The second create waits in the writer queue while the first writes
  // credentials.json and data.json. The shortened test wait limit (200 ms) can
  // be shorter than those writes under full-suite load, which would answer it
  // 503 STORE_BUSY; this test is about serialization, so it runs with the
  // designed 10 s wait limit (DATA-SEAM-005, DATA-WRITE-022).
  // @spec IAM-TXN-001, IAM-CRED-010
  it('serializes two concurrent creates so both commits and both credentials entries survive', async () => {
    const server = await startTxnServer({ timings: { ...TEST_TIMINGS, writerWaitLimitMs: DESIGN_TIMINGS.writerWaitLimitMs } });
    const { client } = await signInAdmin(server);
    const revBefore = server.repo.storeRev();

    const [a, b] = await Promise.all([
      client.create('users', { ...NEW_USER, email: 'first.coach@test.local' }),
      client.create('users', { ...NEW_USER, name: 'Test Second Coach', email: 'second.coach@test.local' }),
    ]);
    const idA = expectActionEnvelope(a, { status: 201 }).data.id;
    const idB = expectActionEnvelope(b, { status: 201 }).data.id;

    expect(server.repo.storeRev()).toBe(revBefore + 2);
    const file = JSON.parse(await readFile(server.credentialsPath, 'utf8'));
    expect(file.credentials.filter((c) => c.userId === idA)).toEqual([{ userId: idA, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 }]);
    expect(file.credentials.filter((c) => c.userId === idB)).toEqual([{ userId: idB, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 }]);
    expect(file.credentials).toHaveLength(ACCOUNTS.length + 2);
  });

  // @spec IAM-TXN-002, IAM-TXN-003
  it('writes no credentials file at all when the action fails validation (duplicate email)', async () => {
    const server = await startTxnServer();
    const { client } = await signInAdmin(server);
    const before = await readFile(server.credentialsPath, 'utf8');
    const revBefore = server.repo.storeRev();
    server.faultyFs.reset();

    const res = await client.create('users', { ...NEW_USER, email: IAM_TEST_ACCOUNTS.qas.email });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['email'] });

    expect(server.faultyFs.calls.some((c) => (c.op === 'open' || c.op === 'rename') && isCredentialsPath(c.path))).toBe(false);
    expect(await readFile(server.credentialsPath, 'utf8')).toBe(before);
    expect(server.repo.storeRev()).toBe(revBefore);
  });
});

describe('data.json write failure after the credentials write', () => {
  // @spec IAM-TXN-003, IAM-TXN-004, IAM-TXN-006
  it('restores credentials.json byte for byte, answers 503 STORE_WRITE_FAILED with no user, and publishes nothing until a retry commits', async () => {
    const server = await startTxnServer();
    const { client } = await signInAdmin(server);
    const before = await readFile(server.credentialsPath, 'utf8');
    const revBefore = server.repo.storeRev();
    const epoch = server.repo.storeEpoch();
    server.faultyFs.reset();
    server.faultyFs.setFail('rename', { code: 'ENOSPC', times: 1, match: isDataTmp });

    const failed = await client.create('users', NEW_USER, { idempotencyKey: '7b0f3c52-8d7e-4f41-9a3e-2c4d5e6f7a81' });
    expectErrorEnvelope(failed, { status: 503, code: 'STORE_WRITE_FAILED' });

    // The credentials participant wrote first, then data.json failed.
    expect(renameTrail(server.faultyFs).slice(0, 2)).toEqual(['credentials.json', 'data.json:failed']);
    // The rollback put the previous snapshot back exactly.
    expect(await readFile(server.credentialsPath, 'utf8')).toBe(before);
    expect(await tmpFiles(server.dir)).toEqual([]);
    expect(usersWithEmail(server, NEW_USER.email)).toEqual([]);
    expect(server.repo.storeRev()).toBe(revBefore);

    const noChanges = await client.get('/api/changes', { query: { epoch, sinceRev: revBefore } });
    expect(noChanges.status).toBe(200);
    expect(noChanges.body.data).toMatchObject({ storeEpoch: epoch, storeRev: revBefore, changes: [] });

    // 503 is retryable with the same key; the retry commits once.
    server.faultyFs.setFail('rename', null);
    const retried = await client.create('users', NEW_USER, { idempotencyKey: '7b0f3c52-8d7e-4f41-9a3e-2c4d5e6f7a81' });
    const id = expectActionEnvelope(retried, { status: 201 }).data.id;
    expect(usersWithEmail(server, NEW_USER.email)).toHaveLength(1);
    const file = JSON.parse(await readFile(server.credentialsPath, 'utf8'));
    expect(file.credentials.filter((c) => c.userId === id)).toHaveLength(1);

    const changes = await client.get('/api/changes', { query: { epoch, sinceRev: revBefore } });
    expect(changes.status).toBe(200);
    expect(changes.body.data.changes.some((c) => c.collection === 'users' && c.id === id)).toBe(true);
  });

  // @spec IAM-TXN-005, IAM-TXN-004
  it('answers 500 INTEGRITY_VIOLATION credentials_without_commit when the credentials restore fails too, and health lists it', async () => {
    const server = await startTxnServer();
    const { client } = await signInAdmin(server);
    const knownIds = new Set(server.repo.list('users', {}).map((u) => u.id));
    server.faultyFs.reset();

    let dataFailed = false;
    const afterDataFailure = (p) => dataFailed && isCredentialsPath(p);
    server.faultyFs.setFail('rename', [
      {
        code: 'ENOSPC',
        times: 1,
        match: (p) => {
          if (!isDataTmp(p)) return false;
          dataFailed = true;
          return true;
        },
      },
      { code: 'ENOSPC', times: 50, match: afterDataFailure },
    ]);
    server.faultyFs.setFail('open', { code: 'ENOSPC', times: 50, match: afterDataFailure });
    server.faultyFs.setFail('writeFile', { code: 'ENOSPC', times: 50, match: afterDataFailure });

    const res = await client.create('users', NEW_USER);
    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'credentials_without_commit' } });
    expect(usersWithEmail(server, NEW_USER.email)).toEqual([]);

    // The file kept the uncommitted entry; it names the user ID health records.
    const fileAfter = JSON.parse(await readFile(server.credentialsPath, 'utf8'));
    const uncommitted = fileAfter.credentials.filter((c) => !knownIds.has(c.userId));
    expect(uncommitted).toHaveLength(1);
    const orphanId = uncommitted[0].userId;

    const view = server.health.adminView();
    const violation = view.store.integrityViolations.find((v) => v.invariant === 'credentials_without_commit');
    expect(violation).toBeTruthy();
    expect(JSON.stringify(violation)).toContain(orphanId);
    expect(server.health.status()).toBe('degraded');

    // In-memory credentials match the file: the next write still carries the entry.
    for (const op of ['rename', 'open', 'writeFile']) server.faultyFs.setFail(op, null);
    const next = await client.create('users', { ...NEW_USER, name: 'Test Later Coach', email: 'later.coach@test.local' });
    const nextId = expectActionEnvelope(next, { status: 201 }).data.id;
    const fileLater = JSON.parse(await readFile(server.credentialsPath, 'utf8'));
    expect(fileLater.credentials.some((c) => c.userId === orphanId)).toBe(true);
    expect(fileLater.credentials.some((c) => c.userId === nextId)).toBe(true);
  });
});

describe('after the commit', () => {
  // @spec IAM-TXN-007, IAM-TXN-006
  it('still answers 201 when the sessions file cannot be written after the commit', async () => {
    const server = await startTxnServer();
    const { client } = await signInAdmin(server);
    const matchSessions = (p) => basename(String(p)).startsWith('sessions.json');
    for (const op of ['open', 'rename', 'writeFile']) server.faultyFs.setFail(op, { code: 'ENOSPC', times: 100, match: matchSessions });

    const res = await client.create('users', NEW_USER);
    const id = expectActionEnvelope(res, { status: 201 }).data.id;
    expect(server.repo.get('users', id)).toMatchObject({ email: NEW_USER.email, status: 'active' });
    const file = JSON.parse(await readFile(server.credentialsPath, 'utf8'));
    expect(file.credentials.filter((c) => c.userId === id)).toHaveLength(1);
  });

  // @spec IAM-TXN-008, IAM-CRED-013
  it('records lastSignInAtIso in credentials.json after the sign-in commit, never on the user record', async () => {
    const server = await startTxnServer();
    const versionBefore = server.repo.get('users', ADMIN.id).version;
    await signInAdmin(server);

    const file = JSON.parse(await readFile(server.credentialsPath, 'utf8'));
    expect(file.signIns.filter((s) => s.userId === ADMIN.id)).toEqual([{ userId: ADMIN.id, lastSignInAtIso: START_ISO, lastProvider: 'local' }]);
    const user = server.repo.get('users', ADMIN.id);
    expect(user.version).toBe(versionBefore);
    expect(Object.keys(user)).not.toContain('lastSignInAtIso');
    expect(file.credentials.find((c) => c.userId === ADMIN.id).sessionEpoch).toBe(1);
  });

  // @spec IAM-TXN-008
  it('signs in normally when the sign-in metadata write fails, because it runs outside the transaction', async () => {
    const server = await startTxnServer();
    for (const op of ['open', 'rename', 'writeFile']) {
      server.faultyFs.setFail(op, { code: 'ENOSPC', times: 100, match: isCredentialsPath });
    }
    const revBefore = server.repo.storeRev();

    const { client, user } = await signIn(server, { email: ADMIN.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    expect(user.id).toBe(ADMIN.id);
    expect(server.repo.storeRev()).toBe(revBefore + 1);
    const me = await client.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(ADMIN.id);
  });
});

describe('secrets stay in credentials.json', () => {
  // @spec IAM-CRED-005, IAM-CRED-006
  it('serves no password hash, token hash, identity subject or credentials.json content from any endpoint', async () => {
    const server = await startTxnServer({ credentials: credentialsWithSecrets() });
    const session = await signInAdmin(server);
    const { client } = session;
    const created = await client.create('users', NEW_USER);
    expectActionEnvelope(created, { status: 201 });

    const file = JSON.parse(await readFile(server.credentialsPath, 'utf8'));
    const hashes = file.credentials.map((c) => c.passwordHash).filter(Boolean);
    expect(hashes.length).toBeGreaterThan(0);
    const secrets = [...HASH_PREFIXES, ...hashes, TOKEN_HASH, SUBJECT, 'passwordHash', 'tokenHash'];

    const responses = [
      ['POST /api/auth/login', session.res],
      ['POST /api/users', created],
      ['GET /api/health', await client.get('/api/health')],
      ['GET /api/admin/health', await client.get('/api/admin/health')],
      ['GET /api/auth/config', await client.get('/api/auth/config')],
      ['GET /api/auth/me', await client.get('/api/auth/me')],
      ['GET /api/users', await client.get('/api/users')],
      ['GET /api/jobs', await client.get('/api/jobs')],
      ['GET /api/changes', await client.get('/api/changes', { query: { epoch: server.repo.storeEpoch(), sinceRev: 0 } })],
    ];
    for (const account of ACCOUNTS) responses.push([`GET /api/users/${account.key}`, await client.get(`/api/users/${account.id}`)]);
    for (const path of ['/credentials.json', '/api/credentials.json', '/api/credentials', '/server/store/credentials.json', '/api/store/credentials.json']) {
      const res = await client.get(path);
      expect(res.status, path).not.toBe(200);
      responses.push([`GET ${path}`, res]);
    }

    for (const [label, res] of responses) {
      const text = typeof res.text === 'string' ? res.text : JSON.stringify(res.body);
      for (const secret of secrets) expect(text.includes(secret), `${label} contains ${secret}`).toBe(false);
    }
  });

  // @spec DATA-STORE-009, IAM-CRED-006
  it('keeps credentials and sessions out of data.json', async () => {
    const server = await startTxnServer({ credentials: credentialsWithSecrets() });
    const { client } = await signInAdmin(server);
    expectActionEnvelope(await client.create('users', NEW_USER), { status: 201 });

    const text = await readFile(server.dataPath, 'utf8');
    const doc = JSON.parse(text);
    for (const key of ['credentials', 'sessions', 'identities', 'tokens', 'signIns']) expect(Object.keys(doc)).not.toContain(key);
    for (const secret of [...HASH_PREFIXES, TOKEN_HASH, SUBJECT, 'passwordHash', 'tokenHash', 'sessionEpoch', 'sidHash']) {
      expect(text.includes(secret), `data.json contains ${secret}`).toBe(false);
    }
  });
});
