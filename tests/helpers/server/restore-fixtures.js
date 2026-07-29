// Store directories for the `npm run store:restore` tests (sub-slice 2h,
// area A7: store:restore with credential reconciliation and rollback).
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Backups: the store:restore paragraph and its two lists; Single-writer
// guarantee across processes; Validation severity; Store Model, Document
// layout; Record envelope; Audit Event Store; Module Map > Scripts
// `scripts/store-restore.mjs`) and
// docs/intent/identity-access/identity-access-design.md (Credentials Store;
// Store restore; Sessions file layout).
//
// prepareRestoreCase() copies the default master-only seed (seed-runner.js
// masterSeed(): data.json and the credentials.json the seed wrote beside it)
// into a fresh temporary store directory, applies the given edits to the
// current store document and to the credentials document, and writes a
// backup file `backups/<BACKUP_NAME>` holding the seed document with the
// backup edits. It can also write a sessions.json, an IAM rolling credential
// backup from the backup instant whose hashes differ from credentials.json
// (so a test sees that restore never takes credentials from a backup), and a
// live lock `{ pid: process.pid, host }`.
//
// prepareStandardRestore() is the scenario most restore tests share, built
// from the seeded test accounts (fictional, START-HERE.txt):
//   - A, the Operational Personnel account, is active in the current store
//     and inactive in the backup (a status change);
//   - C, the QA Lead account, carries `credentialState.hasPassword: false` in
//     the backup and in the current store while credentials.json holds its
//     archived hash (the seeded-store disagreement store:restore reconciles,
//     docs/research/slice2-decisions.md), so after the restore it reads true
//     (a credential change against the store it replaced);
//   - B, the QAS account, and the other seeded accounts change nothing; B has
//     a signIns entry that the restore keeps;
//   - D, a user created after the backup, exists in the current store and in
//     credentials.json with a password hash, a linked identity, a used token
//     and a signIns entry, and is absent from the backup;
//   - the evaluation sequence is `backupSequence` in the backup (default
//     1000) and `currentSequence` in the current store (default 1012);
//   - each store holds its own idempotency record (the backup's from before
//     the backup instant, the current store's from after it);
//   - the current store has a storeEpoch of its own, so the restored epoch
//     can be told apart from both.
//
// Edits follow DATA's record envelope as a committed change would leave it
// (the rule of eval-store-edits.js): `version` + 1, `updatedAtIso` the edit
// instant and `updatedByUserId` the seeded Administrator. Backup edits are
// stamped BACKUP_EDIT_ISO, before the backup instant; current-store edits
// CURRENT_EDIT_ISO, after it. Collections without an envelope
// (idempotencyRecords) and the `sequences` and `meta` entries are not
// records and get no stamp.
//
// The invariant breaks rebase their fixture records onto the seeded store:
// every stub user ID of record-builders.js and eval-invariant-cases.js is
// replaced by the seeded user of the same role, and the fixture Care
// Navigator IDs by the seeded HAVEN Care Navigators, so the finding the test
// looks for is the one the case is about.
//
// restoreStore({ file, storeDir, fs, clock, log }) assembles the production
// components itself, so IAM reads its settings from process.env.
// prepareRestoreCase therefore sets NODE_ENV=test and, when they are unset,
// IAM's test session secret and host (iam-test-server.js iamTestEnv), as
// startTestServer sets NODE_ENV for its own server.
//
// Final location: tests/helpers/server/restore-fixtures.js (imports below
// are relative to that location).
//
// Test data only: every account, hash, subject and identifier below is
// fictional; no record holds PHI.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { createRegistry } from '../../../server/registry.js';
import { runValidation } from '../../../server/repo/validate-store.js';

import { CN_ID, CN_OTHER_ID } from './eval-domain-fixtures.js';
import { EVAL_USERS, INVARIANT_CASES, resetEvalRecordIds, violatingRecord } from './eval-invariant-cases.js';
import { iamTestEnv } from './iam-test-server.js';
import { TEST_USERS } from './record-builders.js';
import { CLI_TIMEOUT_MS, masterSeed, REPO_ROOT, SEED_ACCOUNTS, seedChildEnv, seedComponents } from './seed-runner.js';
import { testUlid } from './seeded-random.js';
import { closedEvaluation, openAttempt, resetSlaRecordIds } from './sla-invariant-records.js';
import { makeTempStoreDir, snapshotDir, writeLockFile } from './temp-store.js';

// ---------------------------------------------------------------------------
// Instants and names

/** Instant of every edit made to the backup document (before the backup). */
export const BACKUP_EDIT_ISO = '2026-10-09T09:00:00.000Z';

/** The backup's instant, as its file name carries it. */
export const BACKUP_ISO = '2026-10-09T12:00:00.000Z';

/** The backup the operator names to store:restore (an interval backup). */
export const BACKUP_NAME = 'data-20261009T120000Z-interval.json';

/** IAM's rolling credential backup from the same instant (IAM-CRED-003). */
export const CREDENTIAL_BACKUP_NAME = 'credentials-20261009T120000Z-interval.json';

/** Instant of every edit made to the current store after the backup. */
export const CURRENT_EDIT_ISO = '2026-10-09T15:00:00.000Z';

/** The restore's manual clock. */
export const RESTORE_ISO = '2026-10-10T12:00:00.000Z';

/** The prerestore backup the restore writes at RESTORE_ISO (DATA-BACKUP-009). */
export const PRERESTORE_NAME = 'data-20261010T120000Z-prerestore.json';

/** The `startedAtIso` of the live lock a guard test writes. */
export const LOCK_STARTED_ISO = '2026-10-10T11:30:00.000Z';

/** The operator message for the live lock (data-platform design, Single-writer guarantee). */
export function liveLockText(pid = process.pid, startedAtIso = LOCK_STARTED_ISO) {
  return `Stop the Groundline server (pid ${pid}, started ${startedAtIso}) first, then run the command again.`;
}

/** The storeEpoch given to the current store, distinct from the seed's. */
export const CURRENT_STORE_EPOCH = testUlid(8800, Date.parse(CURRENT_EDIT_ISO));

/** A bare ULID (storeEpoch). */
export const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** `AUD-<ULID>` */
export const AUDIT_ID_RE = /^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Timeout for a hook that copies the master-only seed (the first call generates it). */
export const RESTORE_HOOK_TIMEOUT_MS = 300_000;

/** Timeout for one restore test. */
export const RESTORE_TEST_TIMEOUT_MS = 120_000;

export { CLI_TIMEOUT_MS };

// ---------------------------------------------------------------------------
// Seeded accounts and the user created after the backup

function seededAccount(role) {
  const account = SEED_ACCOUNTS.find((a) => a.role === role);
  if (!account) throw new Error(`No seeded test account with role ${role}.`);
  return account;
}

/** The seeded accounts the standard scenario names (fictional, START-HERE.txt). */
export const ACCOUNTS = Object.freeze({
  admin: seededAccount('administrator'),
  /** B: unchanged. */
  qas: seededAccount('qas'),
  /** C: hasPassword false in the stores, hash in credentials.json. */
  qaLead: seededAccount('qa_lead'),
  /** A: active now, inactive in the backup. */
  ops: seededAccount('ops_personnel'),
  opsLead: seededAccount('ops_lead'),
  director: seededAccount('program_director'),
});

/** The seeded user record with `email`; throws when the document holds none. */
export function seededUser(document, email) {
  const user = (document.users ?? []).find((u) => u.email === email);
  if (!user) throw new Error(`The store document holds no user ${email}.`);
  return user;
}

/** The first seeded user with `role`. */
export function seededUserWithRole(document, role) {
  const user = (document.users ?? []).find((u) => u.role === role);
  if (!user) throw new Error(`The store document holds no ${role} user.`);
  return user;
}

const D_MS = Date.parse(CURRENT_EDIT_ISO);

/** D: the user created after the backup (fictional). */
export const NEWCOMER = Object.freeze({
  id: `USR-${testUlid(8801, D_MS)}`,
  name: 'Test Restore Newcomer',
  email: 'newcomer@test.local',
  role: 'qas',
  programCodes: Object.freeze(['HAVEN']),
  identityId: `IDN-${testUlid(8802, D_MS)}`,
  tokenId: `TKN-${testUlid(8803, D_MS)}`,
  provider: 'entra',
  /** A fictional bcrypt-shaped hash; no password produces it. */
  passwordHash: `$2b$10$${'N'.repeat(53)}`,
});

/** A fictional bcrypt-shaped hash placed in the credential backup only. */
export const CREDENTIAL_BACKUP_HASH = `$2b$10$${'K'.repeat(53)}`;

// ---------------------------------------------------------------------------
// Envelope stamping and document edits

function adminIdOf(document) {
  return seededUser(document, ACCOUNTS.admin.email).id;
}

function touch(document, record, atIso) {
  if (typeof record.version === 'number') {
    record.version += 1;
    record.updatedAtIso = atIso;
    record.updatedByUserId = adminIdOf(document);
  }
  return record;
}

/**
 * Adds a user record (identity-access design, users record) with the given
 * credential summary, created at `atIso` by the seeded Administrator.
 * @param {object} document
 * @param {{ id: string, name: string, email: string, role: string, programCodes: string[], credentialState?: object }} user
 * @param {{ atIso: string }} opts
 */
export function addUser(document, user, { atIso }) {
  const record = {
    id: user.id,
    version: 1,
    createdAtIso: atIso,
    createdByUserId: adminIdOf(document),
    updatedAtIso: atIso,
    updatedByUserId: adminIdOf(document),
    name: user.name,
    email: user.email,
    role: user.role,
    programCodes: [...user.programCodes],
    status: 'active',
    deactivation: null,
    credentialState: structuredClone(user.credentialState ?? { hasPassword: false, linkedProviders: [], pendingLink: null }),
  };
  document.users.push(record);
  return record;
}

/** Sets a user's `status`, with the deactivation facts an inactive user carries. */
export function setUserStatus(document, userId, status, { atIso }) {
  const user = document.users.find((u) => u.id === userId);
  if (!user) throw new Error(`No user ${userId} in the store document.`);
  user.status = status;
  user.deactivation = status === 'inactive' ? { atIso, byUserId: adminIdOf(document), reason: 'Left the pilot team for the quarter.' } : null;
  return touch(document, user, atIso);
}

/** Merges `fields` into a user's `credentialState`. */
export function setCredentialState(document, userId, fields, { atIso }) {
  const user = document.users.find((u) => u.id === userId);
  if (!user) throw new Error(`No user ${userId} in the store document.`);
  user.credentialState = { ...structuredClone(user.credentialState), ...structuredClone(fields) };
  return touch(document, user, atIso);
}

/** Sets `sequences.<name>.lastNumber` (not a record: no envelope). */
export function setSequence(document, name, lastNumber) {
  document.sequences = { ...(document.sequences ?? {}), [name]: { ...(document.sequences?.[name] ?? {}), lastNumber } };
  return document.sequences[name];
}

/** Sets `meta.storeEpoch`. */
export function setStoreEpoch(document, storeEpoch) {
  document.meta = { ...document.meta, storeEpoch };
  return document.meta;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Appends an idempotency record (data-platform design, Idempotency) by the
 * seeded Administrator for a rubric create, naming the first seeded rubric.
 * @param {object} document
 * @param {{ n: number, key: string, atIso: string }} spec
 */
export function addIdempotencyRecord(document, { n, key, atIso }) {
  const rubric = (document.rubrics ?? [])[0];
  if (!rubric) throw new Error('The store document holds no rubric to name in an idempotency record.');
  const ref = { collection: 'rubrics', id: rubric.id, version: rubric.version };
  const record = {
    id: `IDK-${testUlid(n, Date.parse(atIso))}`,
    userId: adminIdOf(document),
    key,
    method: 'POST',
    path: '/api/rubrics',
    bodyHash: sha256Hex(`{"name":"Restore fixture ${n}"}`),
    status: 201,
    primary: ref,
    effects: { created: [ref], changed: [] },
    createdAtIso: atIso,
  };
  document.idempotencyRecords = [...(document.idempotencyRecords ?? []), record];
  return record;
}

/** Adds an unknown top-level key (DATA_UNKNOWN_KEY, a startup warning). */
export function addUnknownKey(document, key = 'legacyNotes') {
  document[key] = [];
  return key;
}

// ---------------------------------------------------------------------------
// Invariant breaks rebased onto the seeded store

function rebaseOntoSeed(document, record) {
  let text = JSON.stringify(record);
  const stubUsers = [...TEST_USERS, ...Object.values(EVAL_USERS)];
  for (const stub of stubUsers) {
    const seeded = (document.users ?? []).find((u) => u.role === stub.role && u.status === 'active');
    if (seeded) text = text.split(stub.id).join(seeded.id);
  }
  const navigators = (document.careNavigators ?? []).filter((cn) => (cn.programCodes ?? []).includes('HAVEN'));
  [CN_ID, CN_OTHER_ID].forEach((fixtureId, index) => {
    const seeded = navigators[index] ?? navigators[0];
    if (seeded) text = text.split(fixtureId).join(seeded.id);
  });
  return JSON.parse(text);
}

function insertEvaluation(document, record) {
  document.evaluations = [...(document.evaluations ?? []), record];
  const n = Number(String(record.id).replace(/^EV-/, ''));
  const current = document.sequences?.evaluation?.lastNumber ?? 1000;
  if (Number.isInteger(n) && n > current) setSequence(document, 'evaluation', n);
  return record;
}

/**
 * Stores EV-1001 as a `closed` evaluation that still holds an open
 * `qa_lead_verification` attempt: SLA INV-2 (`sla_inv_2`), built with the
 * sla-invariant-records.js builders.
 * @returns {{ evaluationId: string, code: string }}
 */
export function breakSlaInvariant(document) {
  resetSlaRecordIds();
  const evaluation = closedEvaluation({ id: 'EV-1001' });
  evaluation.slaAttempts.push(openAttempt({ stageType: 'qa_lead_verification', day: 1, slot: 'pm', attemptNumber: 2 }));
  insertEvaluation(document, rebaseOntoSeed(document, evaluation));
  return { evaluationId: 'EV-1001', code: 'sla_inv_2' };
}

/** The EVAL-only invariant case the restore tests store (EVAL invariant 2). */
export const EVAL_BREAK_CASE = INVARIANT_CASES.find((c) => c.key === 'currentVersionNumber 2 with one version');

/**
 * Stores EV-1001 as a submitted evaluation whose currentVersionNumber is 2
 * with one version: EVAL record invariant 2, reported under the code
 * eval-invariant-cases.js assumes (`eval_inv_2`), with no SLA overlap.
 * @returns {{ evaluationId: string, code: string }}
 */
export function breakEvalInvariant(document) {
  if (!EVAL_BREAK_CASE) throw new Error('eval-invariant-cases.js no longer lists the currentVersionNumber case.');
  resetEvalRecordIds();
  insertEvaluation(document, rebaseOntoSeed(document, violatingRecord(EVAL_BREAK_CASE, { id: 'EV-1001' })));
  return { evaluationId: 'EV-1001', code: EVAL_BREAK_CASE.invariants[0] };
}

/**
 * The production assembly as the seed tests build it (seed-runner.js
 * seedComponents: IAM on the test environment), registered and resolved
 * like createServer does, for reading the registered reference fields and
 * running the severity table directly.
 */
export function productionRegistry() {
  const components = seedComponents();
  const registry = createRegistry();
  for (const component of components) component.register(registry.forComponent(component.key));
  registry.resolveUses(components.map((c) => c.key));
  return registry;
}

const ULID_TAIL_RE = /^(.*?)([0-7][0-9A-HJKMNP-TV-Z]{25})$/;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function missingIdIn(document, target) {
  const ids = new Set((document[target] ?? []).map((r) => r?.id));
  const sample = [...ids].find((id) => typeof id === 'string') ?? `${target.toUpperCase()}MISSING`;
  const m = ULID_TAIL_RE.exec(sample);
  if (m) {
    for (const ch of CROCKFORD) {
      const candidate = `${m[1]}${m[2].slice(0, 25)}${ch}`;
      if (!ids.has(candidate)) return candidate;
    }
  }
  let candidate = `${sample}Z`;
  while (ids.has(candidate)) candidate = `${candidate}Z`;
  return candidate;
}

function setReferenceAt(node, segments, value) {
  if (!node || typeof node !== 'object') return false;
  const [head, ...rest] = segments;
  const isArray = head.endsWith('[]');
  const key = isArray ? head.slice(0, -2) : head;
  if (!Object.hasOwn(node, key)) return false;
  if (isArray) {
    const list = node[key];
    if (!Array.isArray(list) || list.length === 0) return false;
    if (rest.length === 0) {
      list[0] = value;
      return true;
    }
    return list.some((element) => setReferenceAt(element, rest, value));
  }
  if (rest.length === 0) {
    if (node[key] === null || node[key] === undefined) return false;
    node[key] = value;
    return true;
  }
  return setReferenceAt(node[key], rest, value);
}

/**
 * Points the first registered reference field that a seeded record fills
 * (registry.collections()[].references) at a record that does not exist:
 * DATA_DANGLING_REFERENCE, a startup warning.
 * @returns {{ collection: string, id: string, path: string, target: string, value: string, code: string }}
 */
export function addDanglingReference(document, { atIso, registry = productionRegistry() }) {
  for (const entry of registry.collections()) {
    const references = Object.entries(entry.references ?? {});
    if (references.length === 0) continue;
    for (const record of document[entry.name] ?? []) {
      for (const [path, target] of references) {
        const value = missingIdIn(document, target);
        if (setReferenceAt(record, path.split('.'), value)) {
          touch(document, record, atIso);
          return { collection: entry.name, id: record.id, path, target, value, code: 'DATA_DANGLING_REFERENCE' };
        }
      }
    }
  }
  throw new Error('No registered reference field is filled by a record of the seeded store.');
}

// ---------------------------------------------------------------------------
// Credentials document edits

/**
 * Adds D's credentials-file entries: a password, a linked identity, a used
 * setup token and a sign-in.
 */
export function addNewcomerCredentials(credentials) {
  credentials.credentials.push({ userId: NEWCOMER.id, passwordHash: NEWCOMER.passwordHash, passwordSetAtIso: CURRENT_EDIT_ISO, sessionEpoch: 2 });
  credentials.identities.push({
    id: NEWCOMER.identityId,
    userId: NEWCOMER.id,
    provider: NEWCOMER.provider,
    issuer: 'https://login.example.test/tenant-0001/v2.0',
    tenantId: 'tenant-0001',
    subject: 'subject-newcomer-0001',
    emailAtLink: NEWCOMER.email,
    linkedAtIso: CURRENT_EDIT_ISO,
    linkedByUserId: null,
  });
  credentials.tokens.push({
    id: NEWCOMER.tokenId,
    tokenHash: sha256Hex('fictional-newcomer-setup-token'),
    userId: NEWCOMER.id,
    purpose: 'setup',
    issuedAtIso: CURRENT_EDIT_ISO,
    issuedByUserId: null,
    expiresAtIso: '2026-10-12T15:00:00.000Z',
    usedAtIso: '2026-10-09T15:30:00.000Z',
    revokedAtIso: null,
  });
  credentials.signIns.push({ userId: NEWCOMER.id, lastSignInAtIso: '2026-10-09T15:31:00.000Z', lastProvider: 'local' });
  return credentials;
}

/** Sets one user's signIns entry. */
export function setSignIn(credentials, userId, atIso, provider = 'local') {
  credentials.signIns = credentials.signIns.filter((s) => s.userId !== userId);
  credentials.signIns.push({ userId, lastSignInAtIso: atIso, lastProvider: provider });
  return credentials;
}

/** A sessions.json holding one session for each user ID (identity-access design, Sessions). */
export function sessionsDocument(userIds) {
  const sessions = {};
  userIds.forEach((userId, index) => {
    const sidHash = sha256Hex(`fictional-session-${index}`);
    sessions[sidHash] = {
      sidHash,
      userId,
      provider: 'local',
      epoch: 1,
      createdAtIso: '2026-10-10T08:00:00.000Z',
      absoluteExpiresAtIso: '2026-10-10T20:00:00.000Z',
      lastActivityAtIso: '2026-10-10T11:00:00.000Z',
      userAgent: 'Fictional Test Browser',
    };
  });
  return { schemaVersion: 1, sessions };
}

// ---------------------------------------------------------------------------
// Directory preparation

function ensureIamProcessEnv() {
  process.env.NODE_ENV = 'test';
  const env = iamTestEnv();
  for (const name of ['GL_SESSION_SECRET', 'GL_HOST']) {
    if (process.env[name] === undefined) process.env[name] = env[name];
  }
}

function serialize(document) {
  return JSON.stringify(document, null, 2);
}

const cleanups = [];

/** Removes every directory prepareRestoreCase made (call in afterAll). */
export async function cleanupRestoreCases() {
  for (const cleanup of cleanups.splice(0)) await cleanup().catch(() => {});
}

/**
 * Prepares a store directory for one restore.
 * @param {{
 *   current?: (document: object) => void,
 *   backup?: (document: object) => void,
 *   credentials?: (credentials: object, context: { current: object, backup: object }) => void,
 *   sessionsFor?: string[] | null,
 *   credentialBackup?: boolean,
 *   lock?: { pid?: number, host?: string, startedAtIso?: string } | null,
 * }} [spec]
 */
export async function prepareRestoreCase({ current, backup, credentials, sessionsFor = null, credentialBackup = false, lock = null } = {}) {
  ensureIamProcessEnv();
  const seed = await masterSeed();
  const temp = await makeTempStoreDir({ prefix: 'groundline-restore-' });
  cleanups.push(temp.cleanup);
  const { dir, dataPath, lockPath, backupsDir } = temp;

  const currentDocument = structuredClone(seed.document);
  if (current) current(currentDocument);
  const backupDocument = structuredClone(seed.document);
  if (backup) backup(backupDocument);
  const credentialsDocument = structuredClone(seed.credentials);
  if (credentials) credentials(credentialsDocument, { current: currentDocument, backup: backupDocument });

  const credentialsPath = join(dir, 'credentials.json');
  const sessionsPath = join(dir, 'sessions.json');
  const backupPath = join(backupsDir, BACKUP_NAME);

  await writeFile(dataPath, current ? serialize(currentDocument) : seed.text, 'utf8');
  await writeFile(credentialsPath, credentials ? serialize(credentialsDocument) : seed.credentialsText, 'utf8');
  await mkdir(backupsDir, { recursive: true });
  await writeFile(backupPath, serialize(backupDocument), 'utf8');
  if (credentialBackup) {
    const stale = structuredClone(seed.credentials);
    for (const entry of stale.credentials) entry.passwordHash = CREDENTIAL_BACKUP_HASH;
    await writeFile(join(backupsDir, CREDENTIAL_BACKUP_NAME), serialize(stale), 'utf8');
  }
  if (sessionsFor) await writeFile(sessionsPath, `${serialize(sessionsDocument(sessionsFor))}\n`, 'utf8');
  if (lock) await writeLockFile(lockPath, { pid: process.pid, host: hostname(), startedAtIso: LOCK_STARTED_ISO, ...lock });

  const before = await snapshotStoreDir(dir);
  return {
    dir,
    storeDir: dir,
    dataPath,
    credentialsPath,
    sessionsPath,
    lockPath,
    backupsDir,
    backupPath,
    backupName: BACKUP_NAME,
    currentDocument,
    backupDocument,
    credentialsDocument,
    before,
  };
}

async function readOrNull(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * The bytes of data.json, credentials.json, sessions.json and the lock, the
 * sorted file listing of the directory, and the bytes of every file in
 * backups/ by name.
 * @param {string} dir
 */
export async function snapshotStoreDir(dir) {
  const backups = {};
  let names = [];
  try {
    names = (await readdir(join(dir, 'backups'))).sort();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  for (const name of names) backups[name] = await readFile(join(dir, 'backups', name), 'utf8');
  return {
    data: await readOrNull(join(dir, 'data.json')),
    credentials: await readOrNull(join(dir, 'credentials.json')),
    sessions: await readOrNull(join(dir, 'sessions.json')),
    lock: await readOrNull(join(dir, 'data.json.lock')),
    listing: await snapshotDir(dir),
    backups,
  };
}

/** Parses a JSON file. */
export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

/**
 * A log seam for restoreStore: each call becomes one line (strings as
 * given, other values as JSON, joined by spaces).
 */
export function captureLog() {
  const lines = [];
  function log(...args) {
    lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  }
  return { log, lines };
}

/**
 * The standard scenario (see the header). Resolves to the prepared case plus
 * the user IDs it names: `ids.a` (status change), `ids.b` (unchanged QAS),
 * `ids.c` (credential change), `ids.d` (created after the backup), and the
 * idempotency records of each store.
 * @param {{ backupSequence?: number, currentSequence?: number, lock?: object | null }} [opts]
 */
export async function prepareStandardRestore({ backupSequence = 1000, currentSequence = 1012, lock = null } = {}) {
  const seed = await masterSeed();
  const a = seededUser(seed.document, ACCOUNTS.ops.email).id;
  const b = seededUser(seed.document, ACCOUNTS.qas.email).id;
  const c = seededUser(seed.document, ACCOUNTS.qaLead.email).id;
  const records = {};

  const prepared = await prepareRestoreCase({
    backup(document) {
      setSequence(document, 'evaluation', backupSequence);
      setUserStatus(document, a, 'inactive', { atIso: BACKUP_EDIT_ISO });
      setCredentialState(document, c, { hasPassword: false }, { atIso: BACKUP_EDIT_ISO });
      records.backup = addIdempotencyRecord(document, { n: 8811, key: 'restore-fixture-key-before-backup', atIso: BACKUP_EDIT_ISO });
    },
    current(document) {
      setStoreEpoch(document, CURRENT_STORE_EPOCH);
      setSequence(document, 'evaluation', currentSequence);
      setCredentialState(document, c, { hasPassword: false }, { atIso: CURRENT_EDIT_ISO });
      addUser(
        document,
        { ...NEWCOMER, credentialState: { hasPassword: true, linkedProviders: [NEWCOMER.provider], pendingLink: null } },
        { atIso: CURRENT_EDIT_ISO },
      );
      records.current = addIdempotencyRecord(document, { n: 8812, key: 'restore-fixture-key-after-backup', atIso: CURRENT_EDIT_ISO });
    },
    credentials(document) {
      addNewcomerCredentials(document);
      setSignIn(document, b, '2026-10-09T13:00:00.000Z');
    },
    sessionsFor: [b, NEWCOMER.id],
    credentialBackup: true,
    lock,
  });
  return { ...prepared, ids: { a, b, c, d: NEWCOMER.id }, idempotency: records };
}

/**
 * Runs the severity table of the production assembly on `document` in
 * strict mode, with `readSiblingFile` reading the files in `dir`.
 */
export async function strictValidation(document, dir, registry = productionRegistry()) {
  return runValidation(document, registry, {
    mode: 'strict',
    readSiblingFile: async (name) => {
      const text = await readOrNull(join(dir, name));
      return text === null ? null : JSON.parse(text);
    },
  });
}

// ---------------------------------------------------------------------------
// The command

/** The script `npm run store:restore` runs. */
export const RESTORE_SCRIPT = join(REPO_ROOT, 'scripts', 'store-restore.mjs');

/**
 * Runs `node scripts/store-restore.mjs <args>` from the repository root with
 * NODE_ENV=test and IAM's test secret (seedChildEnv) plus `envOverrides`, and
 * resolves to `{ code, stdout, stderr }` whatever the exit code.
 */
export function runRestoreCli(args, envOverrides = {}) {
  return new Promise((resolvePromise) => {
    execFile(
      process.execPath,
      [RESTORE_SCRIPT, ...args],
      { cwd: REPO_ROOT, env: seedChildEnv(envOverrides), timeout: CLI_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolvePromise({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}
