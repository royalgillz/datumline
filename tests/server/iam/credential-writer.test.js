// @vitest-environment node
// IAM's credential writer (sub-slice 2b; identity-access design: Credentials
// Store, Store restore, Writes Across IAM Files, User record
// `credentialState`, Interfaces > Provided "Credential writer", Starting
// Data; Code modules `server/iam/credential-writer.js`; data-platform
// design: Repository interface `tx.addParticipant`, Transaction
// participants, Backups (store:restore), Seed generator step 2.6).
//
// The writer computes the next credentials document in memory and writes
// credentials.json atomically, inside a repository transaction as its
// unit-of-work participant (empty entries in the same commit as the user,
// the seed's archived hashes with credentialState.hasPassword true in the
// same commit, epoch increments), or outside it for sign-in metadata
// (lastSignInAtIso, rehash), and computes store:restore's reconciliation in
// memory, writing it only when asked.
//
// Every transaction here runs on buildRepoOnly (memory store, manual clock,
// seeded ULIDs) with the `data` component, the real IAM component (its
// `users` collection and schema) and the stub MDATA sibling registered; the
// credentials file lives in a fresh temporary directory.
//
// Module contracts this file relies on (the design names the writer and its
// duties, not its exports, so this header fixes them; the generic
// `write(tx, mutate)` is the call shape helpers/server/iam-pipeline-server.js
// fixes for `iam.credentialWriter`):
//   - createCredentialWriter({ store }) takes a credential store from
//     createCredentialStore (credential-store.test.js) whose load() has run,
//     and returns:
//   - write(tx, mutate): mutate(draft) receives a structured copy of the
//     current document and returns the next one; the writer enlists the file
//     as tx's participant, so the file changes only when the commit is
//     durable;
//   - addEmptyEntries(tx, userIds): adds { userId, passwordHash: null,
//     passwordSetAtIso: null, sessionEpoch: 1 } for each user;
//   - setPasswordHashes(tx, [{ userId, passwordHash }]): sets each hash with
//     passwordSetAtIso = the transaction time, and sets each user record's
//     credentialState.hasPassword to true through tx.update in the same
//     transaction;
//   - incrementSessionEpochs(tx, userIds): adds 1 to each sessionEpoch;
//   - recordSignIn({ userId, provider, atIso, passwordHash? }) (async, no
//     transaction): sets the user's single signIns entry
//     { userId, lastSignInAtIso, lastProvider } and, when passwordHash is
//     given, replaces the hash (a bcrypt cost upgrade), writing the file
//     atomically;
//   - reconcileForRestore(document, credentials, { previousDocument })
//     resolves (or returns) { document, credentials, changedUsers } without
//     writing anything and without changing its inputs: `document` is the
//     restored store document with each user's credentialState set from
//     `credentials`; `credentials` is the next credentials document; and
//     `changedUsers` lists { userId, ... } for each restored user whose
//     status or credentialState differs from previousDocument (the store
//     being replaced);
//   - writeReconciled(credentials) writes the reconciled document atomically
//     to credentials.json and removes sessions.json (every session revoked).
// Test data only: every name, email and hash below is fictional.

import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';
import { createCredentialStore } from '../../../server/iam/credential-store.js';
import { createCredentialWriter } from '../../../server/iam/credential-writer.js';

import { createStubMdata, iamTestEnv } from '../../helpers/server/iam-test-server.js';
import { buildDocument, TEST_USER } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });
const ARCHIVED_HASH_A = bcrypt.hashSync('Fictional-Archived-Pass-A', 4);
const ARCHIVED_HASH_B = bcrypt.hashSync('Fictional-Archived-Pass-B', 4);
const UPGRADED_HASH = bcrypt.hashSync('Fictional-Archived-Pass-A', 5);
const EMPTY_STATE = Object.freeze({ hasPassword: false, linkedProviders: Object.freeze([]), pendingLink: null });
const USR_RE = /^USR-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const U = Object.freeze({
  admin: TEST_USER.admin,
  qas: TEST_USER.qas,
  qaLead: TEST_USER.qaLead,
  ops: TEST_USER.opsPersonnel,
  director: TEST_USER.director,
});

const EMAILS = Object.freeze({
  [U.admin.id]: 'admin@test.local',
  [U.qas.id]: 'qas@test.local',
  [U.qaLead.id]: 'qa.lead@test.local',
  [U.ops.id]: 'ops.personnel@test.local',
  [U.director.id]: 'director@test.local',
});

function storedUser(user, { status = 'active', credentialState = { hasPassword: true, linkedProviders: [], pendingLink: null } } = {}) {
  return {
    id: user.id,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: user.name,
    email: EMAILS[user.id],
    role: user.role,
    programCodes: [...user.programCodes],
    status,
    deactivation: status === 'inactive' ? { atIso: START_ISO, byUserId: U.admin.id, reason: 'Left the team.' } : null,
    credentialState: structuredClone(credentialState),
  };
}

function storedProgram(id, name) {
  return { id, version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, name, status: 'active' };
}

function storeDocument(users) {
  return buildDocument({ users, programs: [storedProgram('HAVEN', 'Haven')] }, { fixtureCollections: false });
}

function credentialsFor(entries) {
  return { schemaVersion: 1, credentials: entries, identities: [], tokens: [], signIns: [] };
}

let temp;
let credentialsPath;

beforeEach(async () => {
  temp = await makeTempStoreDir({ prefix: 'groundline-cred-writer-' });
  credentialsPath = join(temp.dir, 'credentials.json');
});

afterEach(async () => {
  await temp.cleanup();
});

async function setUp({ users = [storedUser(U.admin)], credentials } = {}) {
  const initial = credentials ?? credentialsFor(users.map((u) => ({ userId: u.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 1 })));
  await writeFile(credentialsPath, JSON.stringify(initial, null, 2), 'utf8');
  const built = await buildRepoOnly({
    registryComponents: [dataComponent, createIamComponent({ env: iamTestEnv() }), createStubMdata()],
    document: storeDocument(users),
  });
  const store = createCredentialStore({ storeDir: temp.dir, clock: built.clock, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
  await store.load();
  const writer = createCredentialWriter({ store });
  return { ...built, credentialStore: store, writer };
}

async function readCredentials() {
  return JSON.parse(await readFile(credentialsPath, 'utf8'));
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function newUserFields(id, { name = 'Test New Coach', email = 'new.coach@test.local', role = 'ops_personnel' } = {}) {
  return { id, name, email, role, programCodes: ['HAVEN'], status: 'active', deactivation: null, credentialState: structuredClone(EMPTY_STATE) };
}

describe('empty entries for new users', () => {
  // @spec IAM-CRED-010, IAM-CRED-011, IAM-CRED-009, IAM-CRED-008, IAM-IFACE-006
  it('writes { passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 } in the same commit as the user record', async () => {
    const { repo, writer } = await setUp();
    const revBefore = repo.storeRev();

    const { value: id, commit } = await repo.transact(async (tx) => {
      const newId = await tx.allocateId('USR');
      await tx.insert('users', newUserFields(newId));
      await writer.addEmptyEntries(tx, [newId]);
      await tx.appendAudit({ action: 'user.created', entityType: 'user', entityId: newId, details: {} });
      return newId;
    }, SYSTEM_TX);

    expect(id).toMatch(USR_RE);
    expect(commit.storeRev).toBe(revBefore + 1);
    expect(repo.get('users', id)).toMatchObject({ id, version: 1, credentialState: EMPTY_STATE });
    const file = await readCredentials();
    expect(file.credentials.filter((c) => c.userId === id)).toEqual([{ userId: id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 }]);
    expect(file.credentials).toHaveLength(2);
  });

  // @spec IAM-CRED-010, IAM-TXN-003
  it('writes nothing when the transaction aborts or fails commit validation after the entry was added', async () => {
    const { repo, writer } = await setUp();
    const before = await readFile(credentialsPath, 'utf8');
    const revBefore = repo.storeRev();

    await expect(
      repo.transact(async (tx) => {
        const newId = await tx.allocateId('USR');
        await tx.insert('users', newUserFields(newId));
        await writer.addEmptyEntries(tx, [newId]);
        throw new Error('The handler failed after adding the entry.');
      }, SYSTEM_TX),
    ).rejects.toThrow('The handler failed after adding the entry.');
    expect(await readFile(credentialsPath, 'utf8')).toBe(before);

    // A user record that breaks the users schema (unknown role) fails commit
    // validation, which runs before the participant writes.
    await expect(
      repo.transact(async (tx) => {
        const newId = await tx.allocateId('USR');
        await tx.insert('users', newUserFields(newId, { role: 'wizard' }));
        await writer.addEmptyEntries(tx, [newId]);
        await tx.appendAudit({ action: 'user.created', entityType: 'user', entityId: newId, details: {} });
      }, SYSTEM_TX),
    ).rejects.toBeTruthy();
    expect(await readFile(credentialsPath, 'utf8')).toBe(before);
    expect(repo.storeRev()).toBe(revBefore);
    expect(repo.list('users', {})).toHaveLength(1);
  });

  // @spec IAM-IFACE-006, IAM-TXN-003
  it('applies a generic write(tx, mutate) only when the commit is durable', async () => {
    const { repo, writer, credentialStore } = await setUp();
    await repo.transact(async (tx) => {
      await writer.write(tx, (draft) => {
        draft.credentials[0].sessionEpoch += 1;
        return draft;
      });
      expect((await readCredentials()).credentials[0].sessionEpoch).toBe(1);
      await tx.appendAudit({ action: 'user.sessions_revoked', entityType: 'user', entityId: U.admin.id, details: {} });
    }, SYSTEM_TX);
    expect((await readCredentials()).credentials[0].sessionEpoch).toBe(2);
    expect(credentialStore.current().credentials[0].sessionEpoch).toBe(2);
  });
});

describe('archived hashes for the seed', () => {
  // @spec IAM-SEED-005, IAM-USER-012, IAM-IFACE-006, DATA-STORE-009
  it('sets each hash and credentialState.hasPassword true in the same commit, and leaves no hash in the store document', async () => {
    const users = [storedUser(U.admin, { credentialState: EMPTY_STATE }), storedUser(U.qas, { credentialState: EMPTY_STATE })];
    const credentials = credentialsFor(users.map((u) => ({ userId: u.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 })));
    const { repo, writer, store } = await setUp({ users, credentials });
    const revBefore = repo.storeRev();

    const { commit } = await repo.transact(async (tx) => {
      await writer.setPasswordHashes(tx, [
        { userId: U.admin.id, passwordHash: ARCHIVED_HASH_A },
        { userId: U.qas.id, passwordHash: ARCHIVED_HASH_B },
      ]);
    }, SYSTEM_TX);

    expect(commit.storeRev).toBe(revBefore + 1);
    for (const id of [U.admin.id, U.qas.id]) {
      const user = repo.get('users', id);
      expect(user.version).toBe(2);
      expect(user.credentialState).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
      expect(Object.keys(user.credentialState).sort()).toEqual(['hasPassword', 'linkedProviders', 'pendingLink']);
    }
    const file = await readCredentials();
    expect(file.credentials.find((c) => c.userId === U.admin.id)).toMatchObject({ passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO });
    expect(file.credentials.find((c) => c.userId === U.qas.id)).toMatchObject({ passwordHash: ARCHIVED_HASH_B, passwordSetAtIso: START_ISO });

    const storeDoc = await store.load();
    const text = JSON.stringify(storeDoc);
    for (const secret of [ARCHIVED_HASH_A, ARCHIVED_HASH_B, '$2a$', '$2b$', 'passwordHash', 'sessionEpoch', 'tokenHash']) {
      expect(text).not.toContain(secret);
    }
    for (const key of ['credentials', 'sessions', 'identities', 'tokens', 'signIns']) expect(Object.keys(storeDoc)).not.toContain(key);
  });

  // @spec IAM-SEED-006
  it('appends one user.updated per user in the same commit, with the credentialState.hasPassword change and no hash', async () => {
    const users = [storedUser(U.admin, { credentialState: EMPTY_STATE }), storedUser(U.qas, { credentialState: EMPTY_STATE })];
    const credentials = credentialsFor(users.map((u) => ({ userId: u.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 })));
    const { repo, writer, store } = await setUp({ users, credentials });

    await repo.transact((tx) => writer.setPasswordHashes(tx, [
      { userId: U.admin.id, passwordHash: ARCHIVED_HASH_A },
      { userId: U.qas.id, passwordHash: ARCHIVED_HASH_B },
    ]), SYSTEM_TX);

    const events = (await store.load()).auditEvents;
    expect(events.map((event) => [event.action, event.entityType, event.entityId])).toEqual([
      ['user.updated', 'user', U.admin.id],
      ['user.updated', 'user', U.qas.id],
    ]);
    for (const event of events) {
      expect(event.changes).toEqual([{ field: 'credentialState.hasPassword', from: false, to: true }]);
      expect(event.source).toBe('system');
      expect(JSON.stringify(event)).not.toMatch(/\$2[ab]\$|passwordHash/);
    }
  });
});

describe('credentialState follows every credentials change made through the generic write', () => {
  const TOKEN_EXPIRES_ISO = '2026-10-08T14:00:00.000Z';

  /** Runs one generic write in its own transaction with an audit event; returns the commit. */
  async function writeInCommit(repo, writer, userId, mutate) {
    const { commit } = await repo.transact(async (tx) => {
      writer.write(tx, mutate);
      await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, details: {} });
    }, SYSTEM_TX);
    return commit;
  }

  // @spec IAM-USER-012
  it('sets pendingLink { purpose, expiresAtIso } in the same commit as a token issued through write(tx, mutate)', async () => {
    const users = [storedUser(U.admin), storedUser(U.qas, { credentialState: EMPTY_STATE })];
    const credentials = credentialsFor([
      { userId: U.admin.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 1 },
      { userId: U.qas.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 },
    ]);
    const { repo, writer } = await setUp({ users, credentials });
    const revBefore = repo.storeRev();

    const commit = await writeInCommit(repo, writer, U.qas.id, (draft) => {
      draft.tokens.push({
        id: `TKN-${testUlid(301)}`,
        tokenHash: 'ab'.repeat(32),
        userId: U.qas.id,
        purpose: 'setup',
        issuedAtIso: START_ISO,
        issuedByUserId: U.admin.id,
        expiresAtIso: TOKEN_EXPIRES_ISO,
        usedAtIso: null,
        revokedAtIso: null,
      });
      return draft;
    });

    expect(commit.storeRev).toBe(revBefore + 1);
    const user = repo.get('users', U.qas.id);
    expect(user.version).toBe(2);
    expect(user.credentialState).toEqual({ hasPassword: false, linkedProviders: [], pendingLink: { purpose: 'setup', expiresAtIso: TOKEN_EXPIRES_ISO } });
    expect(JSON.stringify(user)).not.toContain('ab'.repeat(32));
    // A user whose summary did not change is not touched.
    expect(repo.get('users', U.admin.id).version).toBe(1);
  });

  // @spec IAM-USER-012
  it('sets linkedProviders in the same commit as an identity linked through write(tx, mutate), with no subject on the user record', async () => {
    const users = [storedUser(U.admin), storedUser(U.qas)];
    const { repo, writer } = await setUp({ users });
    const revBefore = repo.storeRev();

    const commit = await writeInCommit(repo, writer, U.qas.id, (draft) => {
      draft.identities.push({
        id: `IDN-${testUlid(302)}`,
        userId: U.qas.id,
        provider: 'entra',
        issuer: 'https://login.example.test/tenant-fictional/v2.0',
        tenantId: 'tenant-fictional',
        subject: 'subject-fictional-0042',
        emailAtLink: 'qas@corp.example.test',
        linkedAtIso: START_ISO,
        linkedByUserId: U.admin.id,
      });
      return draft;
    });

    expect(commit.storeRev).toBe(revBefore + 1);
    const user = repo.get('users', U.qas.id);
    expect(user.version).toBe(2);
    expect(user.credentialState).toEqual({ hasPassword: true, linkedProviders: ['entra'], pendingLink: null });
    expect(JSON.stringify(user)).not.toContain('subject-fictional-0042');
  });

  // @spec IAM-USER-012
  it('sets hasPassword true in the same commit as a hash set through write(tx, mutate), and back to false when the hash is removed', async () => {
    const users = [storedUser(U.admin), storedUser(U.qas, { credentialState: EMPTY_STATE })];
    const credentials = credentialsFor([
      { userId: U.admin.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 1 },
      { userId: U.qas.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 },
    ]);
    const { repo, writer } = await setUp({ users, credentials });
    const revBefore = repo.storeRev();

    await writeInCommit(repo, writer, U.qas.id, (draft) => {
      const entry = draft.credentials.find((c) => c.userId === U.qas.id);
      entry.passwordHash = ARCHIVED_HASH_B;
      entry.passwordSetAtIso = START_ISO;
      return draft;
    });
    expect(repo.storeRev()).toBe(revBefore + 1);
    expect(repo.get('users', U.qas.id)).toMatchObject({ version: 2, credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null } });

    await writeInCommit(repo, writer, U.qas.id, (draft) => {
      const entry = draft.credentials.find((c) => c.userId === U.qas.id);
      entry.passwordHash = null;
      entry.passwordSetAtIso = null;
      return draft;
    });
    expect(repo.storeRev()).toBe(revBefore + 2);
    expect(repo.get('users', U.qas.id)).toMatchObject({ version: 3, credentialState: EMPTY_STATE });
    const file = await readCredentials();
    expect(file.credentials.find((c) => c.userId === U.qas.id).passwordHash).toBeNull();
  });

  // @spec IAM-USER-012
  it('leaves the user record unchanged when a write changes nothing the summary holds (a sessionEpoch increment)', async () => {
    const users = [storedUser(U.admin), storedUser(U.qas)];
    const { repo, writer } = await setUp({ users });

    await writeInCommit(repo, writer, U.qas.id, (draft) => {
      draft.credentials.find((c) => c.userId === U.qas.id).sessionEpoch += 1;
      return draft;
    });

    expect(repo.get('users', U.qas.id).version).toBe(1);
    expect((await readCredentials()).credentials.find((c) => c.userId === U.qas.id).sessionEpoch).toBe(2);
  });
});

describe('session epochs', () => {
  // @spec IAM-CRED-011, IAM-CRED-012
  it('starts every epoch at 1 and increments only the users named', async () => {
    const users = [storedUser(U.admin), storedUser(U.qas)];
    const { repo, writer } = await setUp({ users });
    await repo.transact(async (tx) => {
      await writer.incrementSessionEpochs(tx, [U.qas.id]);
      await tx.appendAudit({ action: 'user.sessions_revoked', entityType: 'user', entityId: U.qas.id, details: {} });
    }, SYSTEM_TX);
    const file = await readCredentials();
    expect(file.credentials.find((c) => c.userId === U.admin.id).sessionEpoch).toBe(1);
    expect(file.credentials.find((c) => c.userId === U.qas.id).sessionEpoch).toBe(2);
  });
});

describe('sign-in metadata outside the transaction', () => {
  // @spec IAM-CRED-012, IAM-TXN-008
  it('replaces the hash on a sign-in rehash and leaves sessionEpoch at 1', async () => {
    const { repo, writer } = await setUp();
    const revBefore = repo.storeRev();
    await writer.recordSignIn({ userId: U.admin.id, provider: 'local', atIso: '2026-10-05T15:00:00.000Z', passwordHash: UPGRADED_HASH });
    const entry = (await readCredentials()).credentials.find((c) => c.userId === U.admin.id);
    expect(entry.passwordHash).toBe(UPGRADED_HASH);
    expect(entry.sessionEpoch).toBe(1);
    expect(repo.storeRev()).toBe(revBefore);
  });

  // @spec IAM-CRED-013, IAM-TXN-008
  it('keeps lastSignInAtIso in signIns, one entry per user, and never changes the user record or its version', async () => {
    const { repo, writer } = await setUp();
    const revBefore = repo.storeRev();
    const userBefore = repo.get('users', U.admin.id);

    await writer.recordSignIn({ userId: U.admin.id, provider: 'local', atIso: '2026-10-05T15:00:00.000Z' });
    await writer.recordSignIn({ userId: U.admin.id, provider: 'local', atIso: '2026-10-05T16:30:00.000Z' });

    const file = await readCredentials();
    expect(file.signIns).toEqual([{ userId: U.admin.id, lastSignInAtIso: '2026-10-05T16:30:00.000Z', lastProvider: 'local' }]);
    expect(file.credentials.find((c) => c.userId === U.admin.id)).toMatchObject({ passwordHash: ARCHIVED_HASH_A, sessionEpoch: 1 });

    const userAfter = repo.get('users', U.admin.id);
    expect(userAfter.version).toBe(1);
    expect(userAfter).toEqual(userBefore);
    expect(Object.keys(userAfter)).not.toContain('lastSignInAtIso');
    expect(repo.storeRev()).toBe(revBefore);
  });
});

describe('store restore reconciliation', () => {
  const OIDC = 'oidc-test';
  const identity = (n, userId) => ({
    id: `IDN-${testUlid(n)}`,
    userId,
    provider: OIDC,
    issuer: 'https://idp.test.local',
    tenantId: null,
    subject: `sub-fictional-${n}`,
    emailAtLink: EMAILS[userId],
    linkedAtIso: START_ISO,
    linkedByUserId: U.admin.id,
  });

  // The store being replaced: consistent with credentials.json.
  function previousDocument() {
    return storeDocument([
      storedUser(U.admin),
      storedUser(U.qas, { credentialState: { hasPassword: true, linkedProviders: [OIDC], pendingLink: null } }),
      storedUser(U.qaLead, { status: 'inactive' }),
      storedUser(U.ops),
      storedUser(U.director),
    ]);
  }

  // The older backup being restored: the director did not exist yet, the
  // QAS was inactive with a stale summary, the QA Lead active with a stale one.
  function restoredDocument() {
    return storeDocument([
      storedUser(U.admin),
      storedUser(U.qas, { status: 'inactive', credentialState: EMPTY_STATE }),
      storedUser(U.qaLead, { credentialState: EMPTY_STATE }),
      storedUser(U.ops),
    ]);
  }

  // credentials.json as it is now, kept by the restore.
  function currentCredentials() {
    return {
      schemaVersion: 1,
      credentials: [
        { userId: U.admin.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 1 },
        { userId: U.qas.id, passwordHash: ARCHIVED_HASH_B, passwordSetAtIso: START_ISO, sessionEpoch: 3 },
        { userId: U.qaLead.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 1 },
        { userId: U.ops.id, passwordHash: ARCHIVED_HASH_B, passwordSetAtIso: START_ISO, sessionEpoch: 2 },
        { userId: U.director.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 1 },
      ],
      identities: [identity(11, U.qas.id), identity(12, U.director.id)],
      tokens: [
        {
          id: `TKN-${testUlid(13)}`,
          tokenHash: 'a'.repeat(64),
          userId: U.director.id,
          purpose: 'reset',
          issuedAtIso: START_ISO,
          issuedByUserId: U.admin.id,
          expiresAtIso: '2026-10-08T14:00:00.000Z',
          usedAtIso: null,
          revokedAtIso: null,
        },
      ],
      signIns: [
        { userId: U.admin.id, lastSignInAtIso: START_ISO, lastProvider: 'local' },
        { userId: U.director.id, lastSignInAtIso: START_ISO, lastProvider: 'local' },
      ],
    };
  }

  const byUserId = (a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);

  // @spec IAM-STORE-020, IAM-STORE-021, IAM-IFACE-006
  it('computes the next credentials in memory: every epoch plus 1, orphans removed, credentialState from the file, changed users listed', async () => {
    const { writer, credentialStore } = await setUp({ users: previousDocument().users, credentials: currentCredentials() });
    await writeFile(join(temp.dir, 'sessions.json'), JSON.stringify({ fictional: true }), 'utf8');
    const fileBefore = await readFile(credentialsPath, 'utf8');
    const restored = restoredDocument();
    const credentials = currentCredentials();
    const previous = previousDocument();
    const inputs = structuredClone({ restored, credentials, previous });

    const result = await writer.reconcileForRestore(restored, credentials, { previousDocument: previous });

    // Every remaining user's sessionEpoch plus 1; the director's entries gone.
    expect([...result.credentials.credentials].sort(byUserId)).toEqual(
      [
        { userId: U.admin.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 2 },
        { userId: U.qas.id, passwordHash: ARCHIVED_HASH_B, passwordSetAtIso: START_ISO, sessionEpoch: 4 },
        { userId: U.qaLead.id, passwordHash: ARCHIVED_HASH_A, passwordSetAtIso: START_ISO, sessionEpoch: 2 },
        { userId: U.ops.id, passwordHash: ARCHIVED_HASH_B, passwordSetAtIso: START_ISO, sessionEpoch: 3 },
      ].sort(byUserId),
    );
    expect(result.credentials.schemaVersion).toBe(1);
    expect(result.credentials.identities).toEqual([identity(11, U.qas.id)]);
    expect(result.credentials.tokens).toEqual([]);
    expect(result.credentials.signIns).toEqual([{ userId: U.admin.id, lastSignInAtIso: START_ISO, lastProvider: 'local' }]);

    // credentialState of each restored user comes from the file.
    const stateOf = (id) => result.document.users.find((u) => u.id === id).credentialState;
    expect(stateOf(U.admin.id)).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
    expect(stateOf(U.qas.id)).toEqual({ hasPassword: true, linkedProviders: [OIDC], pendingLink: null });
    expect(stateOf(U.qaLead.id)).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
    expect(stateOf(U.ops.id)).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
    expect(result.document.users.map((u) => u.id)).not.toContain(U.director.id);

    // Users whose status or credential state differ from before the restore.
    expect(result.changedUsers.map((c) => c.userId).sort()).toEqual([U.qas.id, U.qaLead.id].sort());

    // Nothing written, nothing revoked yet, inputs untouched.
    expect(await readFile(credentialsPath, 'utf8')).toBe(fileBefore);
    expect(credentialStore.current()).toEqual(JSON.parse(fileBefore));
    expect(await exists(join(temp.dir, 'sessions.json'))).toBe(true);
    expect({ restored, credentials, previous }).toEqual(inputs);
  });

  // @spec IAM-STORE-021, IAM-STORE-020
  it('writes the reconciled credentials atomically and removes sessions.json only when writeReconciled is called', async () => {
    const { writer, credentialStore } = await setUp({ users: previousDocument().users, credentials: currentCredentials() });
    await writeFile(join(temp.dir, 'sessions.json'), JSON.stringify({ fictional: true }), 'utf8');
    const result = await writer.reconcileForRestore(restoredDocument(), currentCredentials(), { previousDocument: previousDocument() });

    await writer.writeReconciled(result.credentials);

    expect(await readCredentials()).toEqual(result.credentials);
    expect(credentialStore.current()).toEqual(result.credentials);
    expect(await exists(join(temp.dir, 'sessions.json'))).toBe(false);
    expect((await readdir(temp.dir)).filter((n) => n.includes('.tmp'))).toEqual([]);
  });
});
