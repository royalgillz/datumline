// @vitest-environment node
// The credentials file and its store (sub-slice 2b; identity-access design:
// Credentials Store, Startup validation, Writes Across IAM Files; Code
// modules `server/iam/credential-store.js`; data-platform design: Shared
// conventions > ID formats, Module Map `server/repo/json-store.js`
// writeFileAtomic, Store Model > Collection catalogue, Transaction
// participants).
//
// credentials.json beside the store holds every password hash, linked
// identity, token and sign-in fact as
// { schemaVersion: 1, credentials, identities, tokens, signIns }. It is
// written atomically through DATA's writeFileAtomic (`<name>.tmp-<pid>`,
// fsync, rename), has rolling backups named
// `credentials-<yyyymmddThhmmssZ>-<kind>.json` (kinds startup and interval,
// newest 50 kept) and joins IAM transactions as a unit-of-work participant
// whose rollback writes the previous snapshot back.
//
// Module contracts this file relies on (the design names the file and its
// duties, not its exports, so this header fixes them):
//   - CREDENTIALS_FILE_NAME is 'credentials.json';
//   - emptyCredentialsDocument() returns
//     { schemaVersion: 1, credentials: [], identities: [], tokens: [], signIns: [] };
//   - validateCredentialsDocument(document) returns { ok, problems }, where
//     problems is an array of PHI-free strings (empty when ok);
//   - createCredentialStore({ storeDir, fs, clock, renameRetryDelaysMs })
//     returns { path, load, current, write, writeBackup, participant } for
//     <storeDir>/credentials.json; `fs` is an fs/promises-compatible adapter
//     (default node:fs/promises) used for every file operation;
//   - store.load() resolves to the parsed document (also kept in memory), to
//     null when the file does not exist, and rejects when it does not parse
//     or fails validateCredentialsDocument;
//   - store.current() returns the in-memory document; changing the returned
//     value never changes the store's copy;
//   - store.write(document) rejects without touching the file when the
//     document fails validation, otherwise writes it with writeFileAtomic
//     and, on success only, makes it the in-memory document;
//   - store.writeBackup(kind) copies the committed file to
//     <storeDir>/backups/credentials-<stamp>-<kind>.json (stamp from the
//     clock), prunes the credential backups to the newest 50 and resolves to
//     { name, path };
//   - store.participant(nextDocument) returns the unit-of-work participant
//     { validate, write, rollback, invariant: 'credentials_without_commit' }:
//     validate rejects an invalid next document, write writes it, rollback
//     writes the snapshot that was on disk before write; the in-memory
//     document always matches the file, including after a failed rollback;
//   - newestParsableCredentialBackup({ storeDir, fs }) resolves to
//     { name, path } for the newest credential backup that parses, or null.
// Test data only: every value below is fictional and no record holds PHI.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import {
  CREDENTIALS_FILE_NAME,
  createCredentialStore,
  emptyCredentialsDocument,
  newestParsableCredentialBackup,
  validateCredentialsDocument,
} from '../../../server/iam/credential-store.js';
import { createRegistry } from '../../../server/registry.js';
import { emptyDocument } from '../../../server/repo/memory-store.js';
import { ID_PREFIXES } from '../../../src/domain/ids.js';

import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { iamTestEnv } from '../../helpers/server/iam-test-server.js';
import { sha256Hex, TEST_USER } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN_ID = TEST_USER.admin.id;
const QAS_ID = TEST_USER.qas.id;
const HASH = bcrypt.hashSync('Fictional-Credential-Store-Pass', 4);
const TOKEN_HASH = sha256Hex('fictional-setup-token-value');
const BACKUP_RE = /^credentials-(\d{8}T\d{6}Z)-(startup|interval)\.json$/;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function sampleCredentials() {
  return {
    schemaVersion: 1,
    credentials: [
      { userId: ADMIN_ID, passwordHash: HASH, passwordSetAtIso: START_ISO, sessionEpoch: 1 },
      { userId: QAS_ID, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 },
    ],
    identities: [
      {
        id: `IDN-${testUlid(1)}`,
        userId: ADMIN_ID,
        provider: 'oidc-test',
        issuer: 'https://idp.test.local',
        tenantId: null,
        subject: 'sub-fictional-0001',
        emailAtLink: 'admin@test.local',
        linkedAtIso: START_ISO,
        linkedByUserId: ADMIN_ID,
      },
    ],
    tokens: [
      {
        id: `TKN-${testUlid(2)}`,
        tokenHash: TOKEN_HASH,
        userId: QAS_ID,
        purpose: 'setup',
        issuedAtIso: START_ISO,
        issuedByUserId: ADMIN_ID,
        expiresAtIso: '2026-10-08T14:00:00.000Z',
        usedAtIso: null,
        revokedAtIso: null,
      },
    ],
    signIns: [{ userId: ADMIN_ID, lastSignInAtIso: START_ISO, lastProvider: 'local' }],
  };
}

let temp;
let clock;
let credentialsPath;

beforeEach(async () => {
  temp = await makeTempStoreDir({ prefix: 'groundline-cred-store-' });
  clock = createManualClock(START_ISO);
  credentialsPath = join(temp.dir, 'credentials.json');
});

afterEach(async () => {
  await temp.cleanup();
});

function openStore(fs) {
  return createCredentialStore({
    storeDir: temp.dir,
    clock,
    renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs,
    ...(fs ? { fs } : {}),
  });
}

async function writeCredentialsFile(content) {
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  await writeFile(credentialsPath, text, 'utf8');
  return text;
}

async function tmpFilesIn(dir) {
  return (await readdir(dir)).filter((name) => name.includes('.tmp'));
}

async function credentialBackups() {
  try {
    return (await readdir(join(temp.dir, 'backups'))).filter((n) => BACKUP_RE.test(n)).sort();
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

describe('file schema', () => {
  // @spec IAM-CRED-001
  it('names the file credentials.json and starts an empty document with the four arrays at schemaVersion 1', () => {
    expect(CREDENTIALS_FILE_NAME).toBe('credentials.json');
    expect(emptyCredentialsDocument()).toEqual({ schemaVersion: 1, credentials: [], identities: [], tokens: [], signIns: [] });
    expect(validateCredentialsDocument(emptyCredentialsDocument())).toEqual({ ok: true, problems: [] });
  });

  // @spec IAM-CRED-001, IAM-CRED-008, IAM-CRED-009, IAM-CRED-014, IAM-CRED-015
  it('accepts a document holding a hash entry, an empty entry, an IDN identity, a TKN token and a sign-in', () => {
    expect(validateCredentialsDocument(sampleCredentials())).toEqual({ ok: true, problems: [] });
  });

  // @spec IAM-CRED-001
  it('rejects a document with a missing array or another schemaVersion', () => {
    const noSignIns = sampleCredentials();
    delete noSignIns.signIns;
    const v2 = { ...sampleCredentials(), schemaVersion: 2 };
    for (const doc of [noSignIns, v2]) {
      const result = validateCredentialsDocument(doc);
      expect(result.ok).toBe(false);
      expect(result.problems.length).toBeGreaterThan(0);
    }
  });

  // @spec IAM-CRED-008, IAM-CRED-009
  it('rejects a credentials entry missing sessionEpoch and a second entry for the same user', () => {
    const noEpoch = sampleCredentials();
    delete noEpoch.credentials[1].sessionEpoch;
    const duplicate = sampleCredentials();
    duplicate.credentials.push({ userId: ADMIN_ID, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 });
    expect(validateCredentialsDocument(noEpoch).ok).toBe(false);
    expect(validateCredentialsDocument(duplicate).ok).toBe(false);
  });

  // @spec IAM-CRED-014
  it('rejects an identity whose id is not IDN-<ULID> or that lacks subject', () => {
    const cases = [
      (d) => { d.identities[0].id = 'IDN-123'; },
      (d) => { d.identities[0].id = `TKN-${testUlid(1)}`; },
      (d) => { delete d.identities[0].subject; },
    ];
    for (const mutate of cases) {
      const doc = sampleCredentials();
      mutate(doc);
      expect(validateCredentialsDocument(doc).ok).toBe(false);
    }
  });

  // @spec IAM-CRED-015
  it('rejects a token whose id is not TKN-<ULID>, whose purpose is unknown or that lacks tokenHash', () => {
    const cases = [
      (d) => { d.tokens[0].id = `IDN-${testUlid(2)}`; },
      (d) => { d.tokens[0].id = 'TKN-not-a-ulid'; },
      (d) => { d.tokens[0].purpose = 'invite'; },
      (d) => { delete d.tokens[0].tokenHash; },
    ];
    for (const mutate of cases) {
      const doc = sampleCredentials();
      mutate(doc);
      expect(validateCredentialsDocument(doc).ok).toBe(false);
    }
    for (const purpose of ['setup', 'reset', 'link']) {
      const doc = sampleCredentials();
      doc.tokens[0].purpose = purpose;
      expect(validateCredentialsDocument(doc).ok).toBe(true);
    }
  });
});

describe('loading', () => {
  // @spec IAM-CRED-001
  it('loads the file into memory and returns a copy that cannot change the store', async () => {
    await writeCredentialsFile(sampleCredentials());
    const store = openStore();
    expect(store.path).toBe(credentialsPath);
    expect(await store.load()).toEqual(sampleCredentials());

    const copy = store.current();
    try {
      copy.credentials.push({ userId: 'USR-x', passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 });
    } catch {
      // A frozen copy throws; either way the store's copy is unchanged.
    }
    expect(store.current()).toEqual(sampleCredentials());
  });

  // @spec IAM-CRED-001
  it('resolves to null for a missing file and rejects an unparsable or schema-invalid file', async () => {
    const store = openStore();
    expect(await store.load()).toBeNull();

    await writeCredentialsFile('{ "schemaVersion": 1, "credentials": [');
    await expect(openStore().load()).rejects.toThrow();

    const bad = sampleCredentials();
    bad.tokens[0].id = 'TKN-1';
    await writeCredentialsFile(bad);
    await expect(openStore().load()).rejects.toThrow();
  });
});

describe('atomic writes', () => {
  // @spec IAM-CRED-002
  it('writes through writeFileAtomic: <name>.tmp-<pid>, fsync, rename over credentials.json, no temp file left', async () => {
    await writeCredentialsFile(sampleCredentials());
    const fs = createFaultyFs();
    const store = openStore(fs);
    await store.load();
    fs.reset();

    const next = sampleCredentials();
    next.credentials[1].sessionEpoch = 2;
    await store.write(next);

    const tmpPath = `${credentialsPath}.tmp-${process.pid}`;
    const openIndex = fs.calls.findIndex((c) => c.op === 'open' && c.path === tmpPath);
    const fsyncIndex = fs.calls.findIndex((c) => c.op === 'fsync' && c.path === tmpPath);
    const renameIndex = fs.calls.findIndex((c) => c.op === 'rename' && c.path === tmpPath && c.to === credentialsPath);
    expect(openIndex).toBeGreaterThanOrEqual(0);
    expect(fs.calls[openIndex].flags).toBe('w');
    expect(fsyncIndex).toBeGreaterThan(openIndex);
    expect(renameIndex).toBeGreaterThan(fsyncIndex);
    expect(fs.calls.some((c) => c.op === 'writeFile' && c.path === credentialsPath)).toBe(false);

    expect(JSON.parse(await readFile(credentialsPath, 'utf8'))).toEqual(next);
    expect(store.current()).toEqual(next);
    expect(await tmpFilesIn(temp.dir)).toEqual([]);
  });

  // @spec IAM-CRED-002
  it('leaves credentials.json and the in-memory document unchanged and deletes the temp file when the rename fails', async () => {
    const before = await writeCredentialsFile(sampleCredentials());
    const fs = createFaultyFs();
    const store = openStore(fs);
    await store.load();
    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: (p) => String(p).includes('credentials.json.tmp') });

    const next = sampleCredentials();
    next.credentials[0].sessionEpoch = 5;
    await expect(store.write(next)).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(await readFile(credentialsPath, 'utf8')).toBe(before);
    expect(store.current()).toEqual(sampleCredentials());
    expect(await tmpFilesIn(temp.dir)).toEqual([]);
  });

  // @spec IAM-CRED-001, IAM-CRED-002
  it('refuses to write a document that fails the schema and touches no file', async () => {
    const before = await writeCredentialsFile(sampleCredentials());
    const fs = createFaultyFs();
    const store = openStore(fs);
    await store.load();
    fs.reset();

    const bad = sampleCredentials();
    bad.identities[0].id = 'IDN-oops';
    await expect(store.write(bad)).rejects.toThrow();
    expect(fs.calls.some((c) => c.op === 'open' || c.op === 'rename')).toBe(false);
    expect(await readFile(credentialsPath, 'utf8')).toBe(before);
  });
});

describe('rolling backups', () => {
  // @spec IAM-CRED-003
  it('names backups credentials-<yyyymmddThhmmssZ>-<kind>.json for the startup and interval kinds, copying the file', async () => {
    await writeCredentialsFile(sampleCredentials());
    const store = openStore();
    await store.load();

    const startup = await store.writeBackup('startup');
    expect(startup.name).toBe('credentials-20261005T140000Z-startup.json');
    expect(startup.path).toBe(join(temp.dir, 'backups', 'credentials-20261005T140000Z-startup.json'));
    expect(JSON.parse(await readFile(startup.path, 'utf8'))).toEqual(sampleCredentials());

    clock.advance(10 * 60 * 1000);
    const interval = await store.writeBackup('interval');
    expect(interval.name).toBe('credentials-20261005T141000Z-interval.json');

    expect(await credentialBackups()).toEqual([
      'credentials-20261005T140000Z-startup.json',
      'credentials-20261005T141000Z-interval.json',
    ]);
    expect(await tmpFilesIn(join(temp.dir, 'backups'))).toEqual([]);
  });

  // @spec IAM-CRED-004
  it('prunes 51 credential backups to the newest 50 and leaves other files in backups/ alone', async () => {
    await writeCredentialsFile(sampleCredentials());
    const backupsDir = join(temp.dir, 'backups');
    await mkdir(backupsDir, { recursive: true });
    const seeded = [];
    for (let i = 0; i < 50; i += 1) {
      const mm = String(i).padStart(2, '0');
      const name = `credentials-20261004T00${mm}00Z-${i % 2 === 0 ? 'startup' : 'interval'}.json`;
      seeded.push(name);
      await writeFile(join(backupsDir, name), JSON.stringify(sampleCredentials()), 'utf8');
    }
    await writeFile(join(backupsDir, 'data-20261004T000000Z-startup.json'), '{}', 'utf8');
    await writeFile(join(backupsDir, 'notes.txt'), 'operator notes', 'utf8');

    const store = openStore();
    await store.load();
    const written = await store.writeBackup('interval');
    expect(written.name).toBe('credentials-20261005T140000Z-interval.json');

    const remaining = await credentialBackups();
    expect(remaining).toHaveLength(50);
    expect(remaining).not.toContain('credentials-20261004T000000Z-startup.json');
    expect(remaining).toContain('credentials-20261004T000100Z-interval.json');
    expect(remaining).toContain('credentials-20261005T140000Z-interval.json');
    expect(remaining).toEqual([...seeded.slice(1), 'credentials-20261005T140000Z-interval.json'].sort());

    const all = await readdir(backupsDir);
    expect(all).toContain('data-20261004T000000Z-startup.json');
    expect(all).toContain('notes.txt');
  });

  // @spec IAM-BOOT-002, IAM-CRED-003
  it('finds the newest credential backup that parses, skipping a newer corrupt one', async () => {
    const backupsDir = join(temp.dir, 'backups');
    expect(await newestParsableCredentialBackup({ storeDir: temp.dir })).toBeNull();

    await mkdir(backupsDir, { recursive: true });
    await writeFile(join(backupsDir, 'credentials-20261005T120000Z-interval.json'), JSON.stringify(sampleCredentials()), 'utf8');
    await writeFile(join(backupsDir, 'credentials-20261005T130000Z-startup.json'), JSON.stringify(sampleCredentials()), 'utf8');
    await writeFile(join(backupsDir, 'credentials-20261005T133000Z-interval.json'), '{ "schemaVersion": 1, ', 'utf8');
    await writeFile(join(backupsDir, 'data-20261005T135000Z-interval.json'), '{}', 'utf8');

    const found = await newestParsableCredentialBackup({ storeDir: temp.dir });
    expect(found).toMatchObject({
      name: 'credentials-20261005T130000Z-startup.json',
      path: join(backupsDir, 'credentials-20261005T130000Z-startup.json'),
    });
  });
});

describe('unit-of-work participant', () => {
  // @spec IAM-TXN-003, IAM-TXN-004
  it('writes the next document and, on rollback, writes the previous file back byte for byte', async () => {
    const before = await writeCredentialsFile(sampleCredentials());
    const store = openStore();
    await store.load();

    const next = sampleCredentials();
    next.credentials.push({ userId: TEST_USER.qaLead.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 });
    const participant = store.participant(next);
    expect(participant.invariant).toBe('credentials_without_commit');

    await participant.validate();
    await participant.write();
    expect(JSON.parse(await readFile(credentialsPath, 'utf8'))).toEqual(next);

    await participant.rollback();
    expect(await readFile(credentialsPath, 'utf8')).toBe(before);
    expect(store.current()).toEqual(sampleCredentials());
    expect(await tmpFilesIn(temp.dir)).toEqual([]);
  });

  // @spec IAM-TXN-002
  it('rejects in validate an invalid next document before anything is written', async () => {
    const before = await writeCredentialsFile(sampleCredentials());
    const store = openStore();
    await store.load();
    const bad = sampleCredentials();
    bad.credentials[0].sessionEpoch = 'one';
    await expect(store.participant(bad).validate()).rejects.toThrow();
    expect(await readFile(credentialsPath, 'utf8')).toBe(before);
  });

  // @spec IAM-TXN-005
  it('keeps the in-memory document matching the file when the rollback write fails too', async () => {
    await writeCredentialsFile(sampleCredentials());
    const fs = createFaultyFs();
    const store = openStore(fs);
    await store.load();

    const next = sampleCredentials();
    next.credentials.push({ userId: TEST_USER.qaLead.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 });
    const participant = store.participant(next);
    await participant.validate();
    await participant.write();

    fs.setFail('rename', { code: 'ENOSPC', times: 10, match: (p) => String(p).includes('credentials.json') });
    fs.setFail('open', { code: 'ENOSPC', times: 10, match: (p) => String(p).includes('credentials.json') });
    fs.setFail('writeFile', { code: 'ENOSPC', times: 10, match: (p) => String(p).includes('credentials.json') });
    await expect(participant.rollback()).rejects.toBeTruthy();

    const onDisk = JSON.parse(await readFile(credentialsPath, 'utf8'));
    expect(onDisk).toEqual(next);
    expect(store.current()).toEqual(onDisk);
  });
});

describe('ID prefixes and repository hygiene', () => {
  // @spec IAM-CRED-007
  it('lists IDN and TKN with owner IAM in ID_PREFIXES, and the IAM component registers both', async () => {
    expect(ID_PREFIXES.IDN).toMatchObject({ owner: 'IAM' });
    expect(ID_PREFIXES.TKN).toMatchObject({ owner: 'IAM' });
    expect(ID_PREFIXES.USR).toMatchObject({ owner: 'IAM' });

    const registry = createRegistry();
    const iam = createIamComponent({ env: iamTestEnv() });
    iam.register(registry.forComponent(iam.key));
    expect(registry.prefixFor('IDN')).toMatchObject({ prefix: 'IDN', owner: 'IAM' });
    expect(registry.prefixFor('TKN')).toMatchObject({ prefix: 'TKN', owner: 'IAM' });
  });

  // @spec IAM-CRED-016
  it('keeps server/store/ out of version control through .gitignore', async () => {
    const lines = (await readFile(join(REPO_ROOT, '.gitignore'), 'utf8')).split(/\r?\n/).map((l) => l.trim());
    expect(lines.some((l) => /^\/?server\/store\/?$/.test(l))).toBe(true);
  });

  // @spec DATA-STORE-009
  it('keeps credentials and sessions out of a new store document', () => {
    const doc = emptyDocument({ storeEpoch: '01JA4M2Q7X9K3T5V8B0C6D1E2F', nowIso: START_ISO, collections: ['users'] });
    for (const key of ['credentials', 'sessions', 'identities', 'tokens', 'signIns']) expect(Object.keys(doc)).not.toContain(key);
  });
});
