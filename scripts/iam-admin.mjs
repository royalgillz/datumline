// `npm run iam:admin -- --email <email> [--reactivate] [--promote]`: the
// emergency-access procedure (identity-access design: Command-line access;
// Setup, reset and link tokens; Credentials Store; Writes Across IAM Files;
// Code modules > Scripts `scripts/iam-admin.mjs`; data-platform design:
// Single-writer guarantee across processes).
//
// runIamAdmin({ argv, storeDir, env, fs, now }) -> Promise<{ exitCode, lines }>:
//
//   1. Take DATA's store lockfile before any other file operation; a live
//      holder (the running server) is refused with the operator message.
//   2. Open the store through the repository (the production assembly, with
//      IAM built from `env`) and the credentials file through IAM's
//      credential writer, then refuse an inactive user without
//      --reactivate or a non-Administrator without --promote, changing
//      nothing.
//   3. One transaction with `source: "system"` and the system actor: a
//      missing credentials file gets an empty entry for every user; an
//      unknown email gets a new active Administrator (USR- ID from the
//      allocator, empty credentials entry, `user.created`); --reactivate
//      reactivates (`user.reactivated`); --promote makes the user an
//      Administrator with no programs (`user.updated`); then a `setup` token
//      (no password) or a `reset` token (a password) with
//      `user.setup_link_issued`. Both files reach disk through the
//      repository's unit of work (atomic replace).
//   4. Print the link on GL_PUBLIC_ORIGIN and release the lock (releaseLockAfter).
//
// CLI: node scripts/iam-admin.mjs --email <email>; the store directory comes
// from GL_DATA_PATH. Exits 0 on success and 1 with the reason on a refusal or a failed lock release.
// Test data only: this script holds no record and no PHI.
// @spec IAM-CLI-001, IAM-CLI-002, IAM-CLI-003, IAM-CLI-004, IAM-CLI-005, IAM-CLI-006, IAM-CLI-007, IAM-CLI-008, IAM-CLI-009, IAM-CLI-010, IAM-CLI-011

import * as nodeFs from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClock } from '../server/clock.js';
import { loadConfig } from '../server/config.js';
import { createIamComponent } from '../server/components/iam.js';
import { PRODUCTION_COMPONENTS } from '../server/components/index.js';
import { loadIamConfig } from '../server/iam/config.js';
import { createCredentialStore } from '../server/iam/credential-store.js';
import { createCredentialWriter, formatSetupLink } from '../server/iam/credential-writer.js';
import { createJsonStore } from '../server/repo/json-store.js';
import { acquireLock, releaseLockAfter } from '../server/repo/lockfile.js';
import { createRepository } from '../server/repo/repository.js';
import { createUlid } from '../server/repo/ulid.js';
import { createWriterQueue } from '../server/repo/writer-queue.js';
import { assemble } from '../server/server.js';

const DATA_FILE_NAME = 'data.json';
const SYSTEM_ACTOR = Object.freeze({ system: true, jobName: null });
const USAGE = 'Usage: npm run iam:admin -- --email <email> [--reactivate] [--promote]';
const QUIET_LOGGER = Object.freeze({ info() {}, warn() {}, error() {}, debug() {} });

/** `{ email, reactivate, promote }` from the arguments, or `{ error }`. */
function parseArgs(argv) {
  const out = { email: null, reactivate: false, promote: false };
  const args = Array.isArray(argv) ? [...argv] : [];
  while (args.length > 0) {
    const arg = String(args.shift());
    if (arg === '--reactivate') out.reactivate = true;
    else if (arg === '--promote') out.promote = true;
    else if (arg === '--email') out.email = args.length > 0 ? String(args.shift()) : null;
    else if (arg.startsWith('--email=')) out.email = arg.slice('--email='.length);
    else return { error: `Unknown argument ${arg}. ${USAGE}` };
  }
  const email = String(out.email ?? '').trim().toLowerCase();
  if (!email.includes('@')) return { error: `Name the Administrator's email. ${USAGE}` };
  return { ...out, email };
}

function hasPassword(credentials, userId) {
  const entry = credentials?.credentials?.find((c) => c.userId === userId);
  return typeof entry?.passwordHash === 'string' && entry.passwordHash.length > 0;
}

/** The refusal for an existing user the flags do not cover, or null. */
function refusalFor(user, { reactivate, promote }) {
  if (user.status !== 'active' && !reactivate) {
    return `${user.email} belongs to an inactive user. Run the command again with --reactivate to reactivate the user and issue a link.`;
  }
  if (user.role !== 'administrator' && !promote) {
    return `${user.email} belongs to a user who is not an Administrator. Run the command again with --promote to make the user an Administrator and issue a link.`;
  }
  return null;
}

/**
 * Runs the command and resolves to `{ exitCode, lines }`; never throws.
 * @param {{ argv?: string[], storeDir: string, env?: Record<string, string | undefined>, fs?: object, now?: { nowIso: () => string, nowMs: () => number } }} options
 */
// @spec IAM-CLI-001, IAM-CLI-002, IAM-CLI-003, IAM-CLI-004, IAM-CLI-005, IAM-CLI-006, IAM-CLI-007, IAM-CLI-008, IAM-CLI-009, IAM-CLI-010, IAM-CLI-011, IAM-AUDIT-004, DATA-LOCK-008
export async function runIamAdmin({ argv = [], storeDir, env = process.env, fs = nodeFs, now = createClock() } = {}) {
  const lines = [];
  const args = parseArgs(argv);
  if (args.error) return { exitCode: 1, lines: [args.error] };
  if (typeof storeDir !== 'string' || storeDir.length === 0) return { exitCode: 1, lines: ['Set GL_DATA_PATH to the store file, then run the command again.'] };

  const dataPath = join(storeDir, DATA_FILE_NAME);
  const lockPath = `${dataPath}.lock`;
  try {
    // IAM-CLI-001, 002: the lock first; a live server is refused with the operator message.
    const lock = await acquireLock({ lockPath, pid: process.pid, host: hostname(), nowIso: now.nowIso(), fs });
    if (lock?.takenOverFrom) lines.push(`Took over the store lock of process ${lock.takenOverFrom.pid}, which is no longer running.`);
  } catch (error) {
    return { exitCode: 1, lines: [String(error?.message ?? error)] };
  }

  // DATA-LOCK-008: a release failure is one more line after a failure and fails the command after success.
  const result = await runLocked({ args, storeDir, dataPath, env, fs, now, lines });
  try {
    await releaseLockAfter(lockPath, { failed: result.exitCode !== 0, log: (line) => result.lines.push(line), fs });
  } catch (error) {
    return { exitCode: 1, lines: [...result.lines, String(error?.message ?? error)] };
  }
  return result;
}

/** The work done while holding the lock; resolves to `{ exitCode, lines }` and never throws. */
async function runLocked({ args, storeDir, dataPath, env, fs, now, lines }) {
  try {
    const config = loadConfig({ NODE_ENV: env.NODE_ENV, GL_DATA_PATH: dataPath });
    const iamComponent = createIamComponent({ env, fs });
    const components = PRODUCTION_COMPONENTS.map((c) => (c.key === 'iam' ? iamComponent : c));
    const registry = assemble(components, config, fs);
    const data = registry.provided('data.platform')?.();
    const repo = await createRepository({
      store: createJsonStore({ path: dataPath, fs }),
      registry,
      clock: now,
      ulid: createUlid(),
      writer: createWriterQueue({ waitLimitMs: 60_000 }),
      notifyHook: data?.notify,
      logger: QUIET_LOGGER,
    });
    const credentialStore = createCredentialStore({ storeDir, fs, clock: now });
    const writer = createCredentialWriter({ store: credentialStore });
    const loaded = await credentialStore.load();
    const publicOrigin = loadIamConfig(env).publicOrigin;

    const existing = repo.list('users', {}).find((u) => String(u.email ?? '').trim().toLowerCase() === args.email) ?? null;
    const refusal = existing ? refusalFor(existing, args) : null;
    if (refusal) return { exitCode: 1, lines: [...lines, refusal] };

    const { value } = await repo.transact(
      async (tx) => {
        // IAM-CLI-010: a missing credentials file starts with an empty entry for every user.
        if (!loaded) {
          const userIds = tx.list('users', {}).map((u) => u.id);
          writer.addEmptyEntries(tx, userIds);
          for (const userId of userIds) writer.syncCredentialState(tx, userId);
        }

        let userId = existing?.id ?? null;
        if (!existing) {
          // IAM-CLI-005: a new active Administrator with an allocated ID and an empty entry.
          userId = await tx.allocateId('USR');
          await tx.insert('users', {
            id: userId,
            name: args.email.split('@')[0],
            email: args.email,
            role: 'administrator',
            programCodes: [],
            status: 'active',
            deactivation: null,
            credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
          });
          writer.addEmptyEntries(tx, [userId]);
          await tx.appendAudit({ action: 'user.created', entityType: 'user', entityId: userId, programCode: null, details: { role: 'administrator', programCodes: [] } });
        }

        let user = await tx.get('users', userId);
        if (user.status !== 'active') {
          // IAM-CLI-008
          user = await tx.update('users', userId, { ...structuredClone(user), status: 'active', deactivation: null });
          await tx.appendAudit({ action: 'user.reactivated', entityType: 'user', entityId: userId, programCode: null, changes: [{ field: 'status', from: 'inactive', to: 'active' }], details: {} });
        }
        if (user.role !== 'administrator') {
          // IAM-CLI-009: an Administrator holds no programs.
          const changes = [{ field: 'role', from: user.role, to: 'administrator' }];
          if ((user.programCodes ?? []).length > 0) changes.push({ field: 'programCodes', from: [...user.programCodes], to: [] });
          user = await tx.update('users', userId, { ...structuredClone(user), role: 'administrator', programCodes: [] });
          await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, changes, details: {} });
        }

        // IAM-CLI-004: setup without a password, reset with one.
        const purpose = hasPassword(writer.view(tx), userId) ? 'reset' : 'setup';
        const issued = writer.issueToken(tx, { userId, purpose, issuedByUserId: null });
        await tx.appendAudit({ action: 'user.setup_link_issued', entityType: 'user', entityId: userId, programCode: null, details: { purpose } });
        return { purpose, ...issued };
      },
      { source: 'system', actor: SYSTEM_ACTOR, requestId: null },
    );

    const kind = value.purpose === 'reset' ? 'Reset' : 'Setup';
    lines.push(`${kind} link for ${args.email}, valid until ${value.expiresAtIso}:`);
    lines.push(formatSetupLink(value.token, publicOrigin));
    lines.push('Start the Groundline server, then open the link to set the password.');
    return { exitCode: 0, lines };
  } catch (error) {
    return { exitCode: 1, lines: [...lines, `Nothing was changed: ${String(error?.message ?? error)}`] };
  }
}

// --- CLI -------------------------------------------------------------------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let storeDir = null;
  try {
    storeDir = loadConfig(process.env).storeDir;
  } catch (error) {
    console.error(String(error?.message ?? error));
    process.exitCode = 1;
  }
  if (storeDir) {
    runIamAdmin({ argv: process.argv.slice(2), storeDir }).then(({ exitCode, lines }) => {
      for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
      process.exitCode = exitCode;
    });
  }
}
