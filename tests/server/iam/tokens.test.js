// @vitest-environment node
// Setup, reset and link tokens in IAM's credential writer (sub-slice 10b,
// area B2; identity-access design: Credentials Store "Tokens", Setup, reset
// and link tokens, Writes Across IAM Files, User record `credentialState`;
// Code modules `server/iam/credential-writer.js`).
//
// A token is 32 random bytes in base64url; only its SHA-256 hash is stored
// in credentials.json with `issuedAtIso`, `issuedByUserId` and an
// `expiresAtIso` 72 hours after issue; issuing a new token for a user
// revokes every earlier unused one; deactivation revokes them all; a
// successful use stores the new password hash, sets `usedAtIso` and
// increments `sessionEpoch` in one credentials write; and every change lands
// with the user record's `credentialState.pendingLink` in the same commit.
//
// Module contracts this file fixes for the credential writer (the design
// names the duties, not the exports):
//   - hashToken(token) (named export): the SHA-256 hash of the raw token as
//     stored in `tokens[].tokenHash` (hex, base64 or base64url digest);
//   - writer.issueToken(tx, { userId, purpose, issuedByUserId }) resolves (or
//     returns) { id, token, expiresAtIso }: the raw token, returned to the
//     caller only, and the stored entry's ID and expiry;
//   - writer.useToken(tx, { tokenId, passwordHash }) sets the user's
//     passwordHash and passwordSetAtIso, the token's usedAtIso (both the
//     transaction time) and adds 1 to sessionEpoch;
//   - writer.revokeUnusedTokens(tx, userId) sets revokedAtIso (the
//     transaction time) on every unused, unrevoked token of the user (the
//     deactivate handler's call).
//
// Every transaction runs on buildRepoOnly (memory store, manual clock at
// START_ISO, seeded ULIDs) with the data component, the real IAM component
// and the stub MDATA sibling; the credentials file lives in a fresh temporary
// directory and its store counts each atomic replace of credentials.json.
//
// Final location: tests/server/iam/tokens.test.js (Vitest project "server").
// Test data only: every name, email, hash and token below is fictional.

import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';

import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';
import { createCredentialStore } from '../../../server/iam/credential-store.js';
import { createCredentialWriter, formatSetupLink, hashToken } from '../../../server/iam/credential-writer.js';

import { createStubMdata, iamTestEnv } from '../../helpers/server/iam-test-server.js';
import { buildDocument, TEST_USER } from '../../helpers/server/record-builders.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });
const OLD_HASH = bcrypt.hashSync('Fictional-Old-Passphrase-1', 4);
const NEW_HASH = bcrypt.hashSync('Fictional-New-Passphrase-2', 4);
const HOURS_72_MS = 72 * 60 * 60 * 1000;
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const TKN_RE = /^TKN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;

function storedUser(user, email, hasPassword) {
  return {
    id: user.id,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: user.name,
    email,
    role: user.role,
    programCodes: [...user.programCodes],
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword, linkedProviders: [], pendingLink: null },
  };
}

function storedProgram(id, name) {
  return { id, version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, name, status: 'active' };
}

/** The SHA-256 digests of a token in the encodings a stored hash may use. */
function sha256Encodings(token) {
  const digest = createHash('sha256').update(token).digest();
  return [digest.toString('hex'), digest.toString('base64'), digest.toString('base64url')];
}

let temp;
let credentialsPath;
let renames;

beforeEach(async () => {
  temp = await makeTempStoreDir({ prefix: 'groundline-tokens-' });
  credentialsPath = join(temp.dir, 'credentials.json');
  renames = [];
});

afterEach(async () => {
  await temp.cleanup();
});

/** An fs adapter that records every rename onto credentials.json (one per atomic replace). */
const countingFs = {
  ...nodeFs,
  rename(from, to) {
    if (to === credentialsPath) renames.push(to);
    return nodeFs.rename(from, to);
  },
};

async function setUp() {
  const users = [storedUser(ADMIN, 'admin@test.local', true), storedUser(QAS, 'qas@test.local', false)];
  const credentials = {
    schemaVersion: 1,
    credentials: [
      { userId: ADMIN.id, passwordHash: OLD_HASH, passwordSetAtIso: START_ISO, sessionEpoch: 1 },
      { userId: QAS.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 },
    ],
    identities: [],
    tokens: [],
    signIns: [],
  };
  await nodeFs.writeFile(credentialsPath, JSON.stringify(credentials, null, 2), 'utf8');
  const built = await buildRepoOnly({
    registryComponents: [dataComponent, createIamComponent({ env: iamTestEnv() }), createStubMdata()],
    document: buildDocument({ users, programs: [storedProgram('HAVEN', 'Haven')] }, { fixtureCollections: false }),
  });
  const store = createCredentialStore({ storeDir: temp.dir, fs: countingFs, clock: built.clock, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
  await store.load();
  return { ...built, store, writer: createCredentialWriter({ store }) };
}

async function readCredentials() {
  return JSON.parse(await nodeFs.readFile(credentialsPath, 'utf8'));
}

async function issue(repo, writer, { userId = QAS.id, purpose = 'setup' } = {}) {
  const { value } = await repo.transact(async (tx) => {
    const issued = await writer.issueToken(tx, { userId, purpose, issuedByUserId: ADMIN.id });
    await tx.appendAudit({ action: 'user.setup_link_issued', entityType: 'user', entityId: userId, programCode: null, details: { purpose } });
    return issued;
  }, SYSTEM_TX);
  return value;
}

describe('issuing a token', () => {
  // @spec IAM-TOKEN-003
  it('generates each token as 32 random bytes encoded in base64url, different on every issue', async () => {
    const { repo, writer } = await setUp();
    const tokens = [];
    for (let i = 0; i < 5; i += 1) tokens.push((await issue(repo, writer)).token);
    for (const token of tokens) {
      expect(token).toMatch(BASE64URL_43);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
      expect(Buffer.from(token, 'base64url').toString('base64url')).toBe(token);
    }
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  // @spec IAM-TOKEN-004, IAM-CRED-017
  it('stores only the SHA-256 hash of the token in credentials.json and never the raw token in either file', async () => {
    const { repo, writer, store } = await setUp();
    const { id, token } = await issue(repo, writer);

    const file = await readCredentials();
    expect(file.tokens).toHaveLength(1);
    const entry = file.tokens[0];
    expect(entry.id).toBe(id);
    expect(entry.id).toMatch(TKN_RE);
    expect(sha256Encodings(token)).toContain(entry.tokenHash);
    expect(hashToken(token)).toBe(entry.tokenHash);
    expect(Object.keys(entry).sort()).toEqual(['expiresAtIso', 'id', 'issuedAtIso', 'issuedByUserId', 'purpose', 'revokedAtIso', 'tokenHash', 'usedAtIso', 'userId']);

    expect(await nodeFs.readFile(credentialsPath, 'utf8')).not.toContain(token);
    expect(JSON.stringify(store.current())).not.toContain(token);
    expect(JSON.stringify(repo.list('users', {}))).not.toContain(token);
    expect(JSON.stringify(repo.list('auditEvents', {}))).not.toContain(token);
  });

  // @spec IAM-TOKEN-005
  it('sets expiresAtIso to exactly 72 hours after the issue instant, with issuedAtIso and issuedByUserId', async () => {
    const { repo, writer, clock } = await setUp();
    clock.set('2026-10-06T14:00:00.000Z');
    const { expiresAtIso } = await issue(repo, writer, { purpose: 'setup' });
    const [entry] = (await readCredentials()).tokens;
    expect(entry).toMatchObject({ userId: QAS.id, purpose: 'setup', issuedAtIso: '2026-10-06T14:00:00.000Z', issuedByUserId: ADMIN.id, usedAtIso: null, revokedAtIso: null });
    expect(Date.parse(entry.expiresAtIso) - Date.parse(entry.issuedAtIso)).toBe(HOURS_72_MS);
    expect(entry.expiresAtIso).toBe('2026-10-09T14:00:00.000Z');
    expect(expiresAtIso).toBe(entry.expiresAtIso);
  });

  // @spec IAM-TOKEN-015, IAM-USER-012
  it('sets the user record credentialState.pendingLink to { purpose, expiresAtIso } in the same commit as the token', async () => {
    const { repo, writer } = await setUp();
    const revBefore = repo.storeRev();
    const { expiresAtIso } = await issue(repo, writer, { purpose: 'setup' });
    expect(repo.storeRev()).toBe(revBefore + 1);
    const user = repo.get('users', QAS.id);
    expect(user.version).toBe(2);
    expect(user.credentialState).toEqual({ hasPassword: false, linkedProviders: [], pendingLink: { purpose: 'setup', expiresAtIso } });
    expect(renames).toHaveLength(1);
  });

  // @spec IAM-TOKEN-007
  it('revokes every earlier unused token of the user when a new one is issued, and leaves other users and used tokens alone', async () => {
    const { repo, writer, clock } = await setUp();
    const adminToken = await issue(repo, writer, { userId: ADMIN.id, purpose: 'reset' });
    clock.advance(60_000);
    const first = await issue(repo, writer, { userId: QAS.id, purpose: 'setup' });
    clock.advance(60_000);
    const secondIssuedIso = clock.nowIso();
    const second = await issue(repo, writer, { userId: QAS.id, purpose: 'setup' });
    clock.advance(60_000);
    const third = await issue(repo, writer, { userId: QAS.id, purpose: 'setup' });

    const byId = Object.fromEntries((await readCredentials()).tokens.map((t) => [t.id, t]));
    expect(byId[first.id]).toMatchObject({ revokedAtIso: secondIssuedIso, usedAtIso: null });
    expect(byId[second.id].revokedAtIso).toBe(clock.nowIso());
    expect(byId[third.id]).toMatchObject({ revokedAtIso: null, usedAtIso: null });
    expect(byId[adminToken.id]).toMatchObject({ revokedAtIso: null, usedAtIso: null });
    expect(repo.get('users', QAS.id).credentialState.pendingLink).toEqual({ purpose: 'setup', expiresAtIso: third.expiresAtIso });
  });
});

describe('using a token', () => {
  // @spec IAM-TOKEN-023, IAM-TOKEN-006, IAM-CRED-012
  it('stores the new password hash, marks the token used and increments sessionEpoch in one credentials write', async () => {
    const { repo, writer, clock } = await setUp();
    const { id } = await issue(repo, writer, { userId: QAS.id, purpose: 'setup' });
    clock.advance(5 * 60_000);
    renames.length = 0;
    const revBefore = repo.storeRev();

    await repo.transact(async (tx) => {
      await writer.useToken(tx, { tokenId: id, passwordHash: NEW_HASH });
      await tx.appendAudit({ action: 'user.password_set', entityType: 'user', entityId: QAS.id, programCode: null, details: { purpose: 'setup' } });
    }, SYSTEM_TX);

    expect(renames).toHaveLength(1);
    expect(repo.storeRev()).toBe(revBefore + 1);
    const file = await readCredentials();
    expect(file.credentials.find((c) => c.userId === QAS.id)).toEqual({ userId: QAS.id, passwordHash: NEW_HASH, passwordSetAtIso: clock.nowIso(), sessionEpoch: 2 });
    expect(file.tokens.find((t) => t.id === id)).toMatchObject({ usedAtIso: clock.nowIso(), revokedAtIso: null });
    expect(repo.get('users', QAS.id).credentialState).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
  });

  // @spec IAM-TOKEN-023
  it('writes nothing to credentials.json when the transaction that uses the token fails', async () => {
    const { repo, writer } = await setUp();
    const { id } = await issue(repo, writer, { userId: QAS.id, purpose: 'setup' });
    const before = await nodeFs.readFile(credentialsPath, 'utf8');
    await expect(
      repo.transact(async (tx) => {
        await writer.useToken(tx, { tokenId: id, passwordHash: NEW_HASH });
        throw new Error('The handler failed after using the token.');
      }, SYSTEM_TX),
    ).rejects.toThrow('The handler failed after using the token.');
    expect(await nodeFs.readFile(credentialsPath, 'utf8')).toBe(before);
  });
});

describe('revoking tokens on deactivation', () => {
  // @spec IAM-TOKEN-008
  it('revokes every unused token of the user and clears credentialState.pendingLink in the same commit', async () => {
    const { repo, writer, clock } = await setUp();
    const { id } = await issue(repo, writer, { userId: ADMIN.id, purpose: 'reset' });
    clock.advance(60_000);
    await repo.transact(async (tx) => {
      await writer.revokeUnusedTokens(tx, ADMIN.id);
      await tx.appendAudit({ action: 'user.deactivated', entityType: 'user', entityId: ADMIN.id, programCode: null, details: {} });
    }, SYSTEM_TX);
    const token = (await readCredentials()).tokens.find((t) => t.id === id);
    expect(token).toMatchObject({ revokedAtIso: clock.nowIso(), usedAtIso: null });
    expect(repo.get('users', ADMIN.id).credentialState.pendingLink).toBeNull();
  });
});

describe('the set-password link', () => {
  // @spec IAM-TOKEN-009, IAM-CONFIG-017
  it('puts the raw token in the URL fragment of the public origin, without a doubled slash', () => {
    const token = Buffer.alloc(32, 5).toString('base64url');
    expect(formatSetupLink(token, 'http://localhost:5174')).toBe(`http://localhost:5174/#/set-password?token=${token}`);
    expect(formatSetupLink(token, 'https://qa.test.local/')).toBe(`https://qa.test.local/#/set-password?token=${token}`);
  });
});
