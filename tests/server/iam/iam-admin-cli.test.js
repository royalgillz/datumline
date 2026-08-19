// @vitest-environment node
//
// `npm run iam:admin -- --email <email>` (sub-slice 10b, area B7): the
// documented emergency-access procedure.
//
// Expected behavior comes from
// docs/intent/identity-access/identity-access-design.md (Command-line
// access; Setup, reset and link tokens: link format and issue
// preconditions; Credentials Store; Writes Across IAM Files; User lifecycle:
// promotion to Administrator stores `programCodes: []`; Audit events:
// "Events written by `iam:admin` carry `source: "system"` and a null actor";
// Module Map > Scripts `scripts/iam-admin.mjs`) and
// docs/intent/data-platform/data-platform-design.md (Single-writer guarantee
// across processes: the live-lock operator message; Audit Event Store:
// `actorUserId`, `actorRole`, `actorNameSnapshot` are null, null and
// `System` for the system; Building Alongside and Switching Over: every
// script change to package.json keeps `npm run dev` working).
//
// Module contract this file fixes (slice-10 plan, 10b area B7 notes):
//   runIamAdmin({ argv, storeDir, env, fs, now }) from scripts/iam-admin.mjs
//   resolves to { exitCode, lines }:
//     - argv: the arguments after the script name (process.argv.slice(2)
//       when the npm script runs it), e.g. ['--email', 'x@test.local',
//       '--reactivate'];
//     - storeDir: the directory holding data.json, the lockfile and the
//       files IAM keeps beside the store (credentials.json);
//     - env: the environment IAM and the server configuration read
//       (GL_PUBLIC_ORIGIN for the link, IAM's session secret);
//     - fs: an fs/promises-compatible adapter (default node:fs/promises)
//       that the lockfile, the repository and the credential store use;
//     - now: the clock the transaction runs on, a server/clock.js clock
//       (createManualClock(iso) here, createClock() by default);
//     - exitCode 0 on success and non-zero on a refusal; lines: every line
//       the command prints, in order (the link on success, the reason on a
//       refusal).
//   Run as a file (`node scripts/iam-admin.mjs --email <email>`), it reads
//   the store directory from GL_DATA_PATH and prints `lines`.
//   hashToken(token) from server/iam/credential-writer.js (sub-slice 10b,
//   area B2) is the SHA-256 hash stored as `tokens[].tokenHash`.
//
// Every case runs the command in-process on a copy of the default
// master-only seed (seed-runner.js masterSeed(): data.json and the
// credentials.json the seed wrote) in a fresh temporary directory
// (temp-store.js), edited where a case needs an extra user. IAM-CLI-002 runs
// it while a real Groundline server (seeded-server.js startSeededAppServer)
// holds the lockfile of its own store directory.
//
// Final location: tests/server/iam/iam-admin-cli.test.js (Vitest project
// "server"; imports below are relative to that location).
//
// Test data only: every account, email and token below is fictional.

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runIamAdmin } from '../../../scripts/iam-admin.mjs';
import { createManualClock } from '../../../server/clock.js';
import { emptyCredentialEntry, hashToken } from '../../../server/iam/credential-writer.js';

import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { iamTestEnv } from '../../helpers/server/iam-test-server.js';
import { addUser, seededUser, setUserStatus, strictValidation } from '../../helpers/server/restore-fixtures.js';
import {
  CLI_TIMEOUT_MS,
  masterSeed,
  REPO_ROOT,
  SEED_ACCOUNTS,
  SEED_HOOK_TIMEOUT_MS,
  SEED_TEST_TIMEOUT_MS,
  seedChildEnv,
} from '../../helpers/server/seed-runner.js';
import { startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { makeTempStoreDir, writeSiblingFile, writeStoreFile } from '../../helpers/server/temp-store.js';

// ---------------------------------------------------------------------------
// Instants, accounts and the link

/** Instant of the fixture edits to the copied seed. */
const EDIT_ISO = '2026-10-09T09:00:00.000Z';
const EDIT_MS = Date.parse(EDIT_ISO);

/** The command's manual clock. */
const CLI_ISO = '2026-10-10T12:00:00.000Z';

/** Setup and reset tokens expire 72 hours after issue (IAM-TOKEN-005). */
const EXPIRES_ISO = new Date(Date.parse(CLI_ISO) + 72 * 60 * 60 * 1000).toISOString();

const PUBLIC_ORIGIN = 'http://localhost:5174';

/** `{GL_PUBLIC_ORIGIN}/#/set-password?token=<32 bytes base64url>` (IAM-TOKEN-003, 009). */
const LINK_RE = /http:\/\/localhost:5174\/#\/set-password\?token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/;

const USER_ID_RE = /^USR-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const CLI_ENV = Object.freeze(iamTestEnv({ GL_PUBLIC_ORIGIN: PUBLIC_ORIGIN }));

const ADMIN_EMAIL = SEED_ACCOUNTS.find((a) => a.role === 'administrator').email;
const QAS_EMAIL = SEED_ACCOUNTS.find((a) => a.role === 'qas').email;

/** An email no seeded user has. */
const RECOVERY_EMAIL = 'recovery.admin@test.local';

/** An active Administrator with no password (fictional). */
const FRESH_ADMIN = Object.freeze({
  id: `USR-${testUlid(9302, EDIT_MS)}`,
  name: 'Test Fresh Administrator',
  email: 'fresh.admin@test.local',
  role: 'administrator',
  programCodes: Object.freeze([]),
});

/** An inactive Administrator with no password (fictional). */
const SPARE_ADMIN = Object.freeze({
  id: `USR-${testUlid(9301, EDIT_MS)}`,
  name: 'Test Spare Administrator',
  email: 'spare.admin@test.local',
  role: 'administrator',
  programCodes: Object.freeze([]),
});

// ---------------------------------------------------------------------------
// Store directories

const cleanups = [];

beforeAll(async () => {
  await masterSeed();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup().catch(() => {});
});

async function readOrNull(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Copies the master-only seed into a fresh directory. `edit(document,
 * credentials)` changes both before they are written; `credentials: false`
 * leaves credentials.json out.
 */
async function prepareStore({ edit, credentials = true } = {}) {
  const seed = await masterSeed();
  const temp = await makeTempStoreDir({ prefix: 'groundline-iam-admin-' });
  cleanups.push(temp.cleanup);
  const document = structuredClone(seed.document);
  const credentialsDocument = structuredClone(seed.credentials);
  edit?.(document, credentialsDocument);
  await writeStoreFile(temp.dataPath, document);
  if (credentials) await writeSiblingFile(temp.dataPath, 'credentials.json', credentialsDocument);
  const credentialsPath = join(temp.dir, 'credentials.json');
  return {
    ...temp,
    credentialsPath,
    before: { data: await readOrNull(temp.dataPath), credentials: await readOrNull(credentialsPath) },
    document,
  };
}

/** Adds `user` (active, no password) with its empty credentials entry; `inactive` deactivates it. */
function withUser(user, { inactive = false } = {}) {
  return (document, credentials) => {
    addUser(document, user, { atIso: EDIT_ISO });
    if (inactive) setUserStatus(document, user.id, 'inactive', { atIso: EDIT_ISO });
    credentials.credentials.push(emptyCredentialEntry(user.id));
  };
}

function run(prepared, argv, { fs } = {}) {
  return runIamAdmin({ argv, storeDir: prepared.dir, env: CLI_ENV, fs, now: createManualClock(CLI_ISO) });
}

async function readAfter(prepared) {
  return {
    data: await readOrNull(prepared.dataPath),
    credentials: await readOrNull(prepared.credentialsPath),
    lock: await readOrNull(prepared.lockPath),
  };
}

async function readDocuments(prepared) {
  return {
    document: JSON.parse(await readFile(prepared.dataPath, 'utf8')),
    credentials: JSON.parse(await readFile(prepared.credentialsPath, 'utf8')),
  };
}

/** The printed link and its raw token; fails when the output holds none. */
function linkOf(result) {
  const match = LINK_RE.exec(result.lines.join('\n'));
  expect(match, `no set-password link in: ${result.lines.join(' | ')}`).not.toBeNull();
  return { link: match[0], token: match[1] };
}

/** The audit events the run appended, in stored order. */
function newEvents(beforeDocument, afterDocument) {
  const seen = new Set((beforeDocument.auditEvents ?? []).map((e) => e.id));
  return (afterDocument.auditEvents ?? []).filter((e) => !seen.has(e.id));
}

/** IAM-CLI-011: every event the command writes names the system, with no acting user. */
function expectSystemEvents(events) {
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    expect(event).toMatchObject({ source: 'system', actorUserId: null, actorRole: null, actorNameSnapshot: 'System' });
  }
}

/** The stored token matching the printed one: hashed only, issued now by no user, 72 hours. */
function expectIssuedToken(credentials, { token, userId, purpose }) {
  expect(credentials.tokens.some((t) => t.token === token || t.tokenHash === token)).toBe(false);
  const stored = credentials.tokens.filter((t) => t.tokenHash === hashToken(token));
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    userId,
    purpose,
    issuedAtIso: CLI_ISO,
    issuedByUserId: null,
    expiresAtIso: EXPIRES_ISO,
    usedAtIso: null,
    revokedAtIso: null,
  });
}

function userOf(document, email) {
  return document.users.find((u) => u.email === email) ?? null;
}

async function expectNothingChanged(prepared) {
  const after = await readAfter(prepared);
  expect(after.data).toBe(prepared.before.data);
  expect(after.credentials).toBe(prepared.before.credentials);
  expect(after.lock).toBeNull();
}

const WRITE_OPS = new Set(['writeFile', 'appendFile', 'truncate', 'copyFile', 'cp', 'unlink', 'rm', 'link', 'symlink']);

// ---------------------------------------------------------------------------
// The store lock

describe('the store lock', () => {
  // @spec IAM-CLI-001
  it(
    'takes the store lockfile before any other file operation and releases it when done',
    async () => {
      const prepared = await prepareStore();
      const fs = createFaultyFs();

      const result = await run(prepared, ['--email', ADMIN_EMAIL], { fs });

      expect(result.exitCode).toBe(0);
      expect(fs.calls.length).toBeGreaterThan(1);
      expect(fs.calls[0].op).toBe('writeFile');
      expect(resolve(fs.calls[0].path)).toBe(resolve(prepared.lockPath));
      expect((await readAfter(prepared)).lock).toBeNull();
    },
    SEED_TEST_TIMEOUT_MS,
  );

  // @spec IAM-CLI-001, IAM-CLI-002
  it(
    'refuses while the Groundline server holds the lockfile, naming its pid and start, touching nothing but the lock',
    async () => {
      const server = await startSeededAppServer();
      try {
        const holder = JSON.parse(await readFile(server.lockPath, 'utf8'));
        expect(holder.pid).toBe(process.pid);
        const dataBefore = await readFile(server.dataPath, 'utf8');
        const credentialsPath = join(server.dir, 'credentials.json');
        const credentialsBefore = await readFile(credentialsPath, 'utf8');
        const fs = createFaultyFs();

        const result = await runIamAdmin({
          argv: ['--email', ADMIN_EMAIL],
          storeDir: server.dir,
          env: CLI_ENV,
          fs,
          now: createManualClock(CLI_ISO),
        });

        expect(result.exitCode).not.toBe(0);
        const message = `Stop the Groundline server (pid ${holder.pid}, started ${holder.startedAtIso}) first, then run the command again.`;
        expect(result.lines.some((line) => line.includes(message))).toBe(true);
        expect(result.lines.join('\n')).not.toMatch(LINK_RE);
        // Nothing but the lock was opened, read or written.
        expect(fs.calls.length).toBeGreaterThan(0);
        for (const call of fs.calls) expect(resolve(call.path)).toBe(resolve(server.lockPath));
        expect(await readFile(server.dataPath, 'utf8')).toBe(dataBefore);
        expect(await readFile(credentialsPath, 'utf8')).toBe(credentialsBefore);
        expect(JSON.parse(await readFile(server.lockPath, 'utf8'))).toEqual(holder);
      } finally {
        await server.close();
      }
    },
    SEED_TEST_TIMEOUT_MS,
  );

  /** An fs whose removal of the lockfile fails with EPERM. */
  function lockRemovalFails(prepared) {
    return createFaultyFs({ fail: { unlink: { code: 'EPERM', match: (path) => String(path) === prepared.lockPath } } });
  }

  // @spec DATA-LOCK-008
  it(
    'a failed lock removal after a refusal keeps the refusal and prints the lock failure as one more line',
    async () => {
      const prepared = await prepareStore();

      const result = await run(prepared, ['--email', QAS_EMAIL], { fs: lockRemovalFails(prepared) });

      expect(result.exitCode).not.toBe(0);
      expect(result.lines.join('\n')).toContain('--promote');
      const lockLines = result.lines.filter((line) => line.includes(prepared.lockPath));
      expect(lockLines).toHaveLength(1);
      expect(lockLines[0]).toContain('EPERM');
    },
    SEED_TEST_TIMEOUT_MS,
  );

  // @spec DATA-LOCK-008
  it(
    'a failed lock removal after success fails the command, printing the lock failure after the link',
    async () => {
      const prepared = await prepareStore();

      const result = await run(prepared, ['--email', ADMIN_EMAIL], { fs: lockRemovalFails(prepared) });

      expect(result.exitCode).not.toBe(0);
      linkOf(result);
      const last = result.lines.at(-1);
      expect(last).toContain(prepared.lockPath);
      expect(last).toContain('EPERM');
      expect((await readAfter(prepared)).lock).not.toBeNull();
    },
    SEED_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// Changes through the repository

describe('changes through the repository', () => {
  // @spec IAM-CLI-003, IAM-CLI-011
  it(
    'commits one repository transaction with source system, writing data.json and credentials.json only by atomic replace',
    async () => {
      const prepared = await prepareStore();
      const fs = createFaultyFs();

      const result = await run(prepared, ['--email', RECOVERY_EMAIL], { fs });

      expect(result.exitCode).toBe(0);
      const { document } = await readDocuments(prepared);

      // One commit: storeRev + 1, stamped with the transaction time.
      expect(document.storeRev).toBe(prepared.document.storeRev + 1);
      expect(document.meta.lastCommitAtIso).toBe(CLI_ISO);
      const events = newEvents(prepared.document, document);
      expectSystemEvents(events);
      expect(new Set(events.map((e) => e.atIso))).toEqual(new Set([CLI_ISO]));
      expect(new Set(events.map((e) => e.requestId)).size).toBe(1);

      // No direct edit of either file: both reach disk through the atomic writer's rename.
      const targets = [resolve(prepared.dataPath), resolve(prepared.credentialsPath)];
      const onTarget = (path) => typeof path === 'string' && targets.includes(resolve(path));
      const direct = fs.calls.filter(
        (c) => onTarget(c.path) && (WRITE_OPS.has(c.op) || (c.op === 'open' && !/^r$/.test(String(c.flags)))),
      );
      expect(direct).toEqual([]);
      const renamedOnto = fs.calls.filter((c) => c.op === 'rename' && onTarget(c.to)).map((c) => resolve(c.to));
      expect(renamedOnto).toEqual(expect.arrayContaining(targets));

      // The committed store and credentials pass the validation the repository applies.
      const validation = await strictValidation(document, prepared.dir);
      expect([...validation.blocking, ...validation.warnings]).toEqual([]);
    },
    SEED_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// An active Administrator

describe('the email of an active Administrator', () => {
  // @spec IAM-CLI-004, IAM-CLI-011
  it(
    'issues a reset token for an Administrator with a password, prints the link and keeps the password',
    async () => {
      const prepared = await prepareStore();
      const admin = seededUser(prepared.document, ADMIN_EMAIL);
      const seedCredentials = JSON.parse(prepared.before.credentials);
      const entryBefore = seedCredentials.credentials.find((c) => c.userId === admin.id);
      expect(typeof entryBefore.passwordHash).toBe('string');

      const result = await run(prepared, ['--email', ADMIN_EMAIL]);

      expect(result.exitCode).toBe(0);
      const { token, link } = linkOf(result);
      expect(link.startsWith(`${PUBLIC_ORIGIN}/#/set-password?token=`)).toBe(true);
      const { document, credentials } = await readDocuments(prepared);
      expectIssuedToken(credentials, { token, userId: admin.id, purpose: 'reset' });
      // A reset keeps the current password until the link is used.
      expect(credentials.credentials.find((c) => c.userId === admin.id)).toEqual(entryBefore);
      expect(userOf(document, ADMIN_EMAIL).credentialState.pendingLink).toEqual({ purpose: 'reset', expiresAtIso: EXPIRES_ISO });

      const events = newEvents(prepared.document, document);
      expectSystemEvents(events);
      expect(events.find((e) => e.action === 'user.setup_link_issued')).toMatchObject({
        entityType: 'user',
        entityId: admin.id,
        details: expect.objectContaining({ purpose: 'reset' }),
      });
      // The raw token is printed once and stored nowhere.
      expect(await readFile(prepared.dataPath, 'utf8')).not.toContain(token);
      expect(await readFile(prepared.credentialsPath, 'utf8')).not.toContain(token);
    },
    SEED_TEST_TIMEOUT_MS,
  );

  // @spec IAM-CLI-004, IAM-CLI-011
  it(
    'issues a setup token for an Administrator without a password and prints the link',
    async () => {
      const prepared = await prepareStore({ edit: withUser(FRESH_ADMIN) });

      const result = await run(prepared, ['--email', FRESH_ADMIN.email]);

      expect(result.exitCode).toBe(0);
      const { token } = linkOf(result);
      const { document, credentials } = await readDocuments(prepared);
      expectIssuedToken(credentials, { token, userId: FRESH_ADMIN.id, purpose: 'setup' });
      expect(credentials.credentials.find((c) => c.userId === FRESH_ADMIN.id).passwordHash).toBeNull();
      expect(userOf(document, FRESH_ADMIN.email).credentialState.pendingLink).toEqual({ purpose: 'setup', expiresAtIso: EXPIRES_ISO });
      const events = newEvents(prepared.document, document);
      expectSystemEvents(events);
      expect(events.find((e) => e.action === 'user.setup_link_issued')).toMatchObject({
        entityId: FRESH_ADMIN.id,
        details: expect.objectContaining({ purpose: 'setup' }),
      });
    },
    SEED_TEST_TIMEOUT_MS,
  );

  // @spec IAM-CLI-004
  it(
    'runs as `node scripts/iam-admin.mjs --email <email>` on the store GL_DATA_PATH names and prints the link',
    async () => {
      const prepared = await prepareStore();
      const admin = seededUser(prepared.document, ADMIN_EMAIL);

      const { code, stdout, stderr } = await new Promise((done) => {
        execFile(
          process.execPath,
          [join(REPO_ROOT, 'scripts', 'iam-admin.mjs'), '--email', ADMIN_EMAIL],
          {
            cwd: REPO_ROOT,
            env: seedChildEnv({ GL_DATA_PATH: prepared.dataPath, GL_PUBLIC_ORIGIN: PUBLIC_ORIGIN, GL_HOST: CLI_ENV.GL_HOST }),
            timeout: CLI_TIMEOUT_MS,
            windowsHide: true,
          },
          (error, out, err) => done({ code: error ? (error.code ?? 1) : 0, stdout: String(out), stderr: String(err) }),
        );
      });

      expect(code, stderr).toBe(0);
      const match = LINK_RE.exec(stdout);
      expect(match).not.toBeNull();
      const { credentials } = await readDocuments(prepared);
      const stored = credentials.tokens.find((t) => t.tokenHash === hashToken(match[1]));
      expect(stored).toMatchObject({ userId: admin.id, purpose: 'reset', usedAtIso: null, revokedAtIso: null });
      expect((await readAfter(prepared)).lock).toBeNull();
    },
    CLI_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// No user with that email

describe('an email that matches no user', () => {
  // @spec IAM-CLI-005, IAM-CLI-011, IAM-AUDIT-004
  it(
    'creates an active Administrator with an allocated USR- ID and an empty credentials entry, then prints a setup link',
    async () => {
      const prepared = await prepareStore();
      expect(userOf(prepared.document, RECOVERY_EMAIL)).toBeNull();

      const result = await run(prepared, ['--email', RECOVERY_EMAIL]);

      expect(result.exitCode).toBe(0);
      const { token } = linkOf(result);
      const { document, credentials } = await readDocuments(prepared);
      const created = userOf(document, RECOVERY_EMAIL);
      expect(created).toMatchObject({ role: 'administrator', status: 'active', programCodes: [], version: 1, createdAtIso: CLI_ISO });
      expect(created.id).toMatch(USER_ID_RE);
      expect(prepared.document.users.some((u) => u.id === created.id)).toBe(false);
      expect(document.users).toHaveLength(prepared.document.users.length + 1);
      expect(credentials.credentials.filter((c) => c.userId === created.id)).toEqual([emptyCredentialEntry(created.id)]);
      expectIssuedToken(credentials, { token, userId: created.id, purpose: 'setup' });
      expect(created.credentialState).toEqual({ hasPassword: false, linkedProviders: [], pendingLink: { purpose: 'setup', expiresAtIso: EXPIRES_ISO } });

      const events = newEvents(prepared.document, document);
      expectSystemEvents(events);
      const actions = events.map((e) => e.action);
      expect(actions).toContain('user.created');
      expect(actions.indexOf('user.created')).toBeLessThan(actions.indexOf('user.setup_link_issued'));
      expect(events.find((e) => e.action === 'user.created')).toMatchObject({ entityType: 'user', entityId: created.id });
    },
    SEED_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// Refusals without the flag

describe('refusals', () => {
  // @spec IAM-CLI-006
  it(
    'refuses the email of an inactive user without --reactivate, says why and changes nothing',
    async () => {
      const prepared = await prepareStore({ edit: withUser(SPARE_ADMIN, { inactive: true }) });
      expect(userOf(prepared.document, SPARE_ADMIN.email).status).toBe('inactive');

      const result = await run(prepared, ['--email', SPARE_ADMIN.email]);

      expect(result.exitCode).not.toBe(0);
      const text = result.lines.join('\n');
      expect(text).toMatch(/inactive/i);
      expect(text).toContain('--reactivate');
      expect(text).not.toMatch(LINK_RE);
      await expectNothingChanged(prepared);
    },
    SEED_TEST_TIMEOUT_MS,
  );

  // @spec IAM-CLI-007
  it(
    'refuses the email of a non-Administrator without --promote, says why and changes nothing',
    async () => {
      const prepared = await prepareStore();
      expect(userOf(prepared.document, QAS_EMAIL).role).toBe('qas');

      const result = await run(prepared, ['--email', QAS_EMAIL]);

      expect(result.exitCode).not.toBe(0);
      const text = result.lines.join('\n');
      expect(text).toMatch(/administrator/i);
      expect(text).toContain('--promote');
      expect(text).not.toMatch(LINK_RE);
      await expectNothingChanged(prepared);
    },
    SEED_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// --reactivate and --promote

describe('the --reactivate and --promote flags', () => {
  // @spec IAM-CLI-008, IAM-CLI-011, IAM-AUDIT-004
  it(
    'reactivates an inactive user with its user.reactivated event before issuing the link',
    async () => {
      const prepared = await prepareStore({ edit: withUser(SPARE_ADMIN, { inactive: true }) });
      const before = userOf(prepared.document, SPARE_ADMIN.email);

      const result = await run(prepared, ['--email', SPARE_ADMIN.email, '--reactivate']);

      expect(result.exitCode).toBe(0);
      const { token } = linkOf(result);
      const { document, credentials } = await readDocuments(prepared);
      const after = userOf(document, SPARE_ADMIN.email);
      expect(after).toMatchObject({ id: SPARE_ADMIN.id, status: 'active', deactivation: null, role: 'administrator' });
      expect(after.version).toBeGreaterThan(before.version);
      expectIssuedToken(credentials, { token, userId: SPARE_ADMIN.id, purpose: 'setup' });

      const events = newEvents(prepared.document, document);
      expectSystemEvents(events);
      const actions = events.map((e) => e.action);
      expect(events.find((e) => e.action === 'user.reactivated')).toMatchObject({ entityType: 'user', entityId: SPARE_ADMIN.id });
      expect(actions.indexOf('user.reactivated')).toBeGreaterThanOrEqual(0);
      expect(actions.indexOf('user.reactivated')).toBeLessThan(actions.indexOf('user.setup_link_issued'));
    },
    SEED_TEST_TIMEOUT_MS,
  );

  // @spec IAM-CLI-009, IAM-CLI-011, IAM-AUDIT-004
  it(
    'promotes a non-Administrator to administrator with its user.updated event before issuing the link',
    async () => {
      const prepared = await prepareStore();
      const before = userOf(prepared.document, QAS_EMAIL);
      expect(before.programCodes.length).toBeGreaterThan(0);

      const result = await run(prepared, ['--email', QAS_EMAIL, '--promote']);

      expect(result.exitCode).toBe(0);
      const { token } = linkOf(result);
      const { document, credentials } = await readDocuments(prepared);
      const after = userOf(document, QAS_EMAIL);
      // Promotion to Administrator stores `programCodes: []`; the prior list is in the event's changes.
      expect(after).toMatchObject({ id: before.id, role: 'administrator', status: 'active', programCodes: [] });
      // The seeded QAS has a password, so the link is a reset.
      expectIssuedToken(credentials, { token, userId: before.id, purpose: 'reset' });

      const events = newEvents(prepared.document, document);
      expectSystemEvents(events);
      const updated = events.find((e) => e.action === 'user.updated' && e.entityId === before.id);
      expect(updated).toBeDefined();
      expect(updated.changes).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'role', from: 'qas', to: 'administrator' })]),
      );
      const actions = events.map((e) => e.action);
      expect(events.indexOf(updated)).toBeLessThan(actions.indexOf('user.setup_link_issued'));
    },
    SEED_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// A missing credentials file

describe('a missing credentials file', () => {
  // @spec IAM-CLI-010, IAM-CLI-011
  it(
    'creates credentials.json with an empty entry for every user, then issues the link',
    async () => {
      const prepared = await prepareStore({ credentials: false });
      expect(prepared.before.credentials).toBeNull();
      const admin = seededUser(prepared.document, ADMIN_EMAIL);

      const result = await run(prepared, ['--email', ADMIN_EMAIL]);

      expect(result.exitCode).toBe(0);
      const { token } = linkOf(result);
      const { document, credentials } = await readDocuments(prepared);
      const entries = [...credentials.credentials].sort((a, b) => (a.userId < b.userId ? -1 : 1));
      const expected = document.users.map((u) => emptyCredentialEntry(u.id)).sort((a, b) => (a.userId < b.userId ? -1 : 1));
      expect(entries).toEqual(expected);
      // With no password left in the new file, the Administrator gets a setup link.
      expectIssuedToken(credentials, { token, userId: admin.id, purpose: 'setup' });
      expectSystemEvents(newEvents(prepared.document, document));
    },
    SEED_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------
// package.json

describe('the npm script', () => {
  // @spec DATA-BUILD-007
  it('adds `iam:admin` running scripts/iam-admin.mjs and leaves the Groundline `npm run dev` script unchanged', async () => {
    const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['iam:admin']).toMatch(/^node (--env-file-if-exists=\.env )?scripts\/iam-admin\.mjs$/);
    // The opt-in smoke run that starts `npm run dev` lives in tests/server/build/dev-smoke.test.js.
    expect(pkg.scripts.dev).toBe('concurrently -k -n server,client "node --env-file-if-exists=.env server/main.js" "vite --config vite.web.config.js"');
  });
});
