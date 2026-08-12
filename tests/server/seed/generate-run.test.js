// @vitest-environment node
// The seed generator's run (data-platform design: Starting Data: Archive and
// Seed > Seed generator, steps 1, 2 and 5; identity-access design: Starting
// Data): it creates the store file and IAM's credential file, records
// `meta.origin`, starts the simulated clock at the anchor minus 13 weeks,
// writes master data and the six test users with no activity under
// `--master-only`, appends one `store.seeded` audit event, writes the store
// file atomically once and the credential file through IAM's writer (the
// archived hashes only there, each user's credentialState.hasPassword true in
// the same store), reads master data only from the committed
// haven-config.json, and on `--force` writes a new credential file and
// removes sessions.json.
//
// Module contracts this file relies on (data-platform design, Module Map >
// Scripts): `generate({ seed, anchorIso, out, force, masterOnly })` with the
// test seams `components`, `buildPlan` and `fs` (tests/helpers/server/
// seed-runner.js), and `PLAN_VERSION` from scripts/seed/plan.js. Read-only
// checks use the cached default master-only store (masterSeed()).

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PLAN_VERSION } from '../../../scripts/seed/plan.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import {
  ANCHOR_ISO,
  havenConfigHashes,
  masterSeed,
  REPO_ROOT,
  runSeed,
  SEED_ACCOUNTS,
  SEED_DEFAULT,
  SEED_HOOK_TIMEOUT_MS,
  SEED_TEST_TIMEOUT_MS,
  WINDOW_START_ISO,
} from '../../helpers/server/seed-runner.js';
import { isWithinDir, makeTempStoreDir, snapshotDir, writeSiblingFile, writeStoreFile } from '../../helpers/server/temp-store.js';

const USER_ID_RE = /^USR-[0-9A-HJKMNP-TV-Z]{26}$/;
const NON_ENVELOPE_COLLECTIONS = new Set(['auditEvents', 'idempotencyRecords', 'migrations']);
const READ_OPS = new Set(['readFile', 'readdir', 'stat', 'lstat', 'access', 'opendir', 'readlink', 'realpath', 'copyFile', 'cp']);

const cleanups = [];
afterAll(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function freshDir() {
  const temp = await makeTempStoreDir({ prefix: 'groundline-seed-run-' });
  cleanups.push(temp.cleanup);
  return temp;
}

function norm(path) {
  return resolve(String(path)).toLowerCase();
}

/** Every record of an envelope collection in the document, with its collection name. */
function envelopeRecords(document) {
  const out = [];
  for (const [name, value] of Object.entries(document)) {
    if (!Array.isArray(value) || NON_ENVELOPE_COLLECTIONS.has(name)) continue;
    for (const record of value) out.push({ name, record });
  }
  return out;
}

/** The paths the generator read through the fs seam. */
function readPaths(fs) {
  return fs.calls
    .filter((call) => READ_OPS.has(call.op) || (call.op === 'open' && !/[wa+]/.test(String(call.flags ?? 'r'))))
    .map((call) => call.path)
    .filter((path) => typeof path === 'string');
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

let master;
beforeAll(async () => {
  master = await masterSeed();
}, SEED_HOOK_TIMEOUT_MS);

describe('a default master-only seed into a fresh directory', () => {
  let run;
  let fs;

  beforeAll(async () => {
    const { dir } = await freshDir();
    fs = createFaultyFs();
    run = await runSeed({ masterOnly: true, dir, fs });
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec DATA-SEED-001
  it('creates the store file and IAM credential file beside it, and leaves no lock or temporary file', async () => {
    const files = await snapshotDir(run.dir);
    expect(files).toEqual(expect.arrayContaining(['data.json', 'credentials.json']));
    expect(files.filter((name) => name === 'data.json.lock' || /\.tmp-/.test(name))).toEqual([]);
    expect(run.document.schemaVersion).toBe(2); // the store schema (G274); credentials.json keeps its own version 1
    expect(run.credentials.schemaVersion).toBe(1);
  });

  // @spec DATA-SEED-003, DATA-SEED-004, DATA-SEED-022
  it('records meta.origin with the default PRNG seed 20261008, the default anchor and the plan version', () => {
    expect(SEED_DEFAULT).toBe(20261008);
    expect(run.document.meta.origin).toEqual({ kind: 'seed', seed: 20261008, anchorIso: '2026-10-08T16:00:00.000Z', planVersion: PLAN_VERSION });
  });

  // @spec DATA-SEED-024
  it('writes the store file once, by renaming data.json.tmp-<pid> onto data.json through the fs seam', async () => {
    const dataPath = norm(run.dataPath);
    const renamesOnto = fs.calls.filter((call) => call.op === 'rename' && norm(call.to) === dataPath);
    expect(renamesOnto).toHaveLength(1);
    expect(norm(renamesOnto[0].path)).toBe(norm(join(run.dir, `data.json.tmp-${process.pid}`)));
    expect(renamesOnto[0].failed).toBeUndefined();
    const directWrites = fs.calls.filter(
      (call) =>
        call.path &&
        norm(call.path) === dataPath &&
        (call.op === 'writeFile' || call.op === 'appendFile' || (call.op === 'open' && /[wa+]/.test(String(call.flags ?? 'r')))),
    );
    expect(directWrites).toEqual([]);
    const names = await readdir(run.dir);
    expect(names.filter((name) => name.startsWith('data.json.tmp-'))).toEqual([]);
  });

  // @spec DATA-SEED-002
  it('reads the committed haven-config.json and never the V1.103 store, its users file or the archive', () => {
    const paths = readPaths(fs);
    expect(paths.map(norm)).toContain(norm(join(REPO_ROOT, 'scripts', 'seed', 'haven-config.json')));
    const archive = join(REPO_ROOT, 'server', 'archive');
    const forbidden = paths.filter(
      (path) =>
        isWithinDir(archive, path) ||
        norm(path).startsWith(norm(archive)) ||
        norm(path) === norm(join(REPO_ROOT, 'server', 'data.json')) ||
        norm(path) === norm(join(REPO_ROOT, 'server', 'test-users.json')),
    );
    expect(forbidden).toEqual([]);
  });
});

// @spec DATA-SEED-002
it('names no archive, V1.103 store or V1.103 users file in the generator code under scripts/seed', async () => {
  const dir = join(REPO_ROOT, 'scripts', 'seed');
  const names = (await readdir(dir)).filter((name) => /\.(?:m?js)$/.test(name) && !name.startsWith('extract'));
  expect(names).toEqual(expect.arrayContaining(['generate.mjs', 'plan.js', 'prng.js']));
  const offenders = [];
  let namesConfig = false;
  for (const name of names) {
    // RPT's `archive` action (reporting design, Lifecycle) is named in plan steps as `name: 'archive'`; it is no path.
    const code = stripComments(await readFile(join(dir, name), 'utf8')).replace(/\bname:\s*['"`]archive['"`]/g, '');
    if (/haven-config\.json/.test(code)) namesConfig = true;
    if (/['"`/\\]archive['"`/\\]/.test(code)) offenders.push(`${name}: archive`);
    if (/test-users/.test(code)) offenders.push(`${name}: test-users`);
    if (/v1\.103/i.test(code)) offenders.push(`${name}: v1.103`);
    if (/server['"`]?\s*[,/\\]\s*['"`]?data\.json/.test(code)) offenders.push(`${name}: server/data.json`);
  }
  expect(offenders).toEqual([]);
  expect(namesConfig).toBe(true);
});

// @spec DATA-SEED-003, DATA-SEED-022
it('records the PRNG seed given with seed 7 in meta.origin', async () => {
  const { dir } = await freshDir();
  const run = await runSeed({ masterOnly: true, seed: 7, dir });
  expect(run.document.meta.origin).toEqual({ kind: 'seed', seed: 7, anchorIso: ANCHOR_ISO, planVersion: PLAN_VERSION });
}, SEED_TEST_TIMEOUT_MS);

describe('the default master-only store', () => {
  // @spec DATA-SEED-006
  it('holds master data and the six users with no activity', () => {
    const { document } = master;
    expect(document.evaluations).toEqual([]);
    expect(document.notifications).toEqual([]);
    expect(document.sequences.evaluation.lastNumber).toBe(1000);
    expect(document.users).toHaveLength(6);
    expect(document.recurrencePolicies).toHaveLength(1);
    expect(document.programs.map((p) => p.id)).toEqual(['HAVEN']);
  });

  // @spec DATA-SEED-009
  it('creates every master record at the anchor minus 13 weeks, 2026-07-09T16:00:00.000Z', () => {
    const records = envelopeRecords(master.document);
    const names = new Set(records.map((r) => r.name));
    for (const name of ['users', 'programs', 'rubrics', 'flags', 'careNavigators', 'recurrencePolicies']) expect(names.has(name)).toBe(true);
    const offenders = records
      .filter(({ record }) => record.createdAtIso !== WINDOW_START_ISO)
      .map(({ name, record }) => `${name}/${record.id}=${record.createdAtIso}`);
    expect(offenders).toEqual([]);
    expect(Date.parse(ANCHOR_ISO) - Date.parse(WINDOW_START_ISO)).toBe(91 * 24 * 60 * 60 * 1000);
  });

  // @spec DATA-SEED-023
  it('appends exactly one store.seeded audit event, as the last audit event', () => {
    const events = master.document.auditEvents;
    const seeded = events.filter((e) => e.action === 'store.seeded');
    expect(seeded).toHaveLength(1);
    expect(events.at(-1).id).toBe(seeded[0].id);
    expect(seeded[0]).toMatchObject({ action: 'store.seeded', entityType: 'store', programCode: null, source: 'seed' });
  });

  // @spec IAM-SEED-002
  it('writes six test users, one per role, with HAVEN in programCodes for the five scoped roles', () => {
    const byEmail = new Map(master.document.users.map((u) => [String(u.email).toLowerCase(), u]));
    expect([...byEmail.keys()].sort()).toEqual(SEED_ACCOUNTS.map((a) => a.email).sort());
    for (const account of SEED_ACCOUNTS) {
      const user = byEmail.get(account.email);
      expect(user.id).toMatch(USER_ID_RE);
      expect(user.role).toBe(account.role);
      expect(user.programCodes).toEqual([...account.programCodes]);
      expect(user.status).toBe('active');
      expect(Object.hasOwn(user, 'passwordHash')).toBe(false);
    }
  });

  // @spec DATA-SEED-025, IAM-SEED-001
  it('writes credentials.json with one entry per seeded user, keyed by USR ID, at sessionEpoch 1', () => {
    const { credentials, document } = master;
    expect(credentials.schemaVersion).toBe(1);
    expect(credentials.credentials).toHaveLength(6);
    expect(credentials.credentials.map((c) => c.userId).sort()).toEqual(document.users.map((u) => u.id).sort());
    for (const entry of credentials.credentials) {
      expect(entry.userId).toMatch(USER_ID_RE);
      expect(entry.sessionEpoch).toBe(1);
    }
    expect(credentials.identities).toEqual([]);
    expect(credentials.tokens).toEqual([]);
    expect(credentials.signIns).toEqual([]);
  });

  // @spec DATA-SEED-057, IAM-SEED-002
  it('writes every user archived bcrypt cost-10 hash from haven-config.json, set at the seed time', async () => {
    const hashes = await havenConfigHashes();
    const userById = new Map(master.document.users.map((u) => [u.id, u]));
    for (const entry of master.credentials.credentials) {
      const email = String(userById.get(entry.userId).email).toLowerCase();
      const account = SEED_ACCOUNTS.find((a) => a.email === email);
      expect(entry.passwordHash).toBe(hashes.get(email));
      expect(entry.passwordHash.startsWith('$2b$10$')).toBe(true);
      expect(entry.passwordSetAtIso).toBe(WINDOW_START_ISO);
      expect(bcrypt.compareSync(account.password, entry.passwordHash)).toBe(true);
    }
  }, SEED_TEST_TIMEOUT_MS);

  // @spec DATA-SEED-057, IAM-SEED-005
  it('sets every user credentialState.hasPassword to true in the same store', () => {
    for (const user of master.document.users) {
      expect(user.credentialState).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
    }
  });

  // @spec IAM-SEED-002, DATA-SEED-025
  it('keeps every password hash out of the store file', () => {
    expect(master.text.includes('$2b$')).toBe(false);
    expect(master.text.includes('$2a$')).toBe(false);
  });
});

// @spec IAM-STORE-018
it('writes a new credentials file and removes sessions.json when it replaces a store with --force', async () => {
  const { dir, dataPath } = await freshDir();
  await writeStoreFile(dataPath, master.text);
  await writeSiblingFile(dataPath, 'sessions.json', { schemaVersion: 1, sessions: [] });
  const staleUserId = `USR-${'0'.repeat(25)}Z`;
  await writeSiblingFile(dataPath, 'credentials.json', {
    schemaVersion: 1,
    credentials: [{ userId: staleUserId, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 7 }],
    identities: [],
    tokens: [],
    signIns: [],
  });

  const run = await runSeed({ masterOnly: true, force: true, dir });

  expect(existsSync(join(dir, 'sessions.json'))).toBe(false);
  expect(run.credentials.credentials.map((c) => c.userId).sort()).toEqual(run.document.users.map((u) => u.id).sort());
  expect(run.credentials.credentials.some((c) => c.userId === staleUserId)).toBe(false);
  expect(run.credentials.credentials.every((c) => c.sessionEpoch === 1)).toBe(true);
  expect(basename(run.credentialsPath)).toBe('credentials.json');
}, SEED_TEST_TIMEOUT_MS);
