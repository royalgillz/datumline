// `npm run store:restore -- <file>`: replace the store from a backup
// (data-platform design: Backups, the store:restore paragraph and its two
// lists; Single-writer guarantee across processes; Validation severity;
// Store Model, `storeEpoch`; Audit Event Store; Module Map > Scripts
// `scripts/store-restore.mjs`; identity-access design: Store restore;
// decisions F2, S10, U10; 2h build contract, B3).
//
// restoreStore({ file, storeDir, fs, clock, log, components }):
//
//   1. Take the store lock (a live holder is refused with the operator
//      message). Read the backup and the store file being replaced. A
//      backup older than this code is refused here with the sequence that
//      brings it forward (olderBackupMessage).
//   2. In memory: IAM's reconcileForRestore over the kept credentials.json;
//      every sequence at the larger of the backup's and the replaced
//      store's value; the backup's own idempotencyRecords; a fresh
//      storeEpoch; one `store.restored` audit event as the system.
//   3. Validate that document strictly (every finding blocking), with IAM's
//      checks reading the reconciled credentials; refuse naming every code.
//   4. Write `backups/data-<stamp>-prerestore.json`, then data.json
//      atomically, then the reconciled credentials through IAM's writer
//      (sessionEpoch + 1 for everyone, sessions.json removed). If that last
//      write fails, the prerestore bytes go back into data.json and the
//      restore fails naming both files.
//
// A store file that does not parse (the server's DATA-START-004 message
// points the operator here) or is missing is restored over with nothing to
// compare against: sequences come from the backup and every restored user is
// listed as changed. A bare backup name is looked up in `<storeDir>/backups/`
// when it is not a file in the working directory, as that message names it.
//
// CLI: node scripts/store-restore.mjs <backup file>; the store directory comes
// from GL_DATA_PATH. Exits 0 on success and 1 with the message on refusal.
// @spec DATA-BACKUP-006, DATA-BACKUP-011, DATA-BACKUP-012, DATA-BACKUP-013, DATA-BACKUP-014, DATA-BACKUP-015, DATA-BACKUP-016, DATA-BACKUP-017, DATA-BACKUP-018, DATA-BACKUP-019, DATA-BACKUP-020, DATA-BACKUP-021, DATA-BACKUP-022
// @spec DATA-BUILD-020, DATA-MIGRATE-002, DATA-ID-005, DATA-STORE-004, DATA-LOCK-003, IAM-STORE-020, IAM-STORE-021, EVAL-INV-020, SLA-INV-030

import * as nodeFs from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClock } from '../server/clock.js';
import { loadConfig } from '../server/config.js';
import { PRODUCTION_COMPONENTS } from '../server/components/index.js';
import { CREDENTIALS_FILE_NAME, createCredentialStore } from '../server/iam/credential-store.js';
import { createCredentialWriter } from '../server/iam/credential-writer.js';
import { backupsDirOf, backupStamp, writeBackup } from '../server/repo/backups.js';
import { writeFileAtomic } from '../server/repo/json-store.js';
import { acquireLock, releaseLockAfter } from '../server/repo/lockfile.js';
import { BASELINE_SCHEMA_VERSION, CURRENT_SCHEMA_VERSION } from '../server/repo/migrations/index.js';
import { createUlid } from '../server/repo/ulid.js';
import { runValidation } from '../server/repo/validate-store.js';
import { assemble } from '../server/server.js';

const DATA_FILE_NAME = 'data.json';

async function readTextOrNull(fs, path) {
  try {
    return await fs.readFile(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** The backup as given, or a bare name looked up in the store's backups directory. */
async function readBackup(fs, file, storeDir) {
  const given = resolve(String(file));
  const text = await readTextOrNull(fs, given);
  if (text !== null) return { path: given, text };
  if (basename(String(file)) === String(file)) {
    const inBackups = join(backupsDirOf(storeDir), String(file));
    const found = await readTextOrNull(fs, inBackups);
    if (found !== null) return { path: inBackups, text: found };
  }
  throw new Error(`No backup file at ${given}.`);
}

function parseOrNull(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Every sequence at the larger of the restored and the prerestore value (DATA-BACKUP-014). */
function largerSequences(restored, previous) {
  const out = structuredClone(restored ?? {});
  for (const [name, prev] of Object.entries(previous ?? {})) {
    const mine = out[name]?.lastNumber;
    if (Number.isSafeInteger(prev?.lastNumber) && !(Number.isSafeInteger(mine) && mine >= prev.lastNumber)) {
      out[name] = { ...out[name], lastNumber: prev.lastNumber };
    }
  }
  return out;
}

/**
 * The audit and console form of the users whose access changed: IAM's list
 * for the restored users, plus each user of the replaced store that the
 * restored store no longer holds (`after: null`), who lost access.
 */
function changedUsersOf(reconciled, previousDocument, restoredUsers) {
  const changed = reconciled.map((c) => ({
    userId: c.userId,
    before: c.statusBefore === null && c.credentialStateBefore === null ? null : { status: c.statusBefore, credentialState: c.credentialStateBefore },
    after: { status: c.statusAfter, credentialState: c.credentialStateAfter },
  }));
  const kept = new Set(restoredUsers.map((u) => u.id));
  for (const user of previousDocument?.users ?? []) {
    if (!kept.has(user.id)) changed.push({ userId: user.id, before: { status: user.status ?? null, credentialState: user.credentialState ?? null }, after: null });
  }
  return changed;
}

function describeCredentialState(state) {
  if (!state) return 'none';
  const providers = state.linkedProviders?.length ? state.linkedProviders.join(', ') : 'none';
  const pending = state.pendingLink ? `${state.pendingLink.purpose} link pending` : 'no link pending';
  return `password ${state.hasPassword ? 'set' : 'not set'}, linked providers ${providers}, ${pending}`;
}

/** One console line per changed user (DATA-BACKUP-020). */
function changeLine({ userId, before, after }) {
  if (after === null) return `User ${userId} is not in the restored store: status ${before.status ?? 'none'} and its credentials were removed.`;
  const parts = [];
  if ((before?.status ?? null) !== after.status) parts.push(`status ${before?.status ?? 'none'} -> ${after.status}`);
  const beforeState = describeCredentialState(before?.credentialState);
  const afterState = describeCredentialState(after.credentialState);
  if (beforeState !== afterState) parts.push(`credential state ${beforeState} -> ${afterState}`);
  return `User ${userId}: ${parts.join('; ')}.`;
}

/**
 * The refusal for a backup older than this code (DATA-BACKUP-022). store:migrate
 * migrates only the store GL_DATA_PATH names, so the way forward is to migrate
 * a copy of the backup in a folder of its own (with credentials.json beside
 * it, which IAM's checks need) and restore that copy; below the baseline no
 * step reaches the backup.
 */
export function olderBackupMessage({ backupPath, version, credentialsPath, dataPath }, baselineVersion = BASELINE_SCHEMA_VERSION) {
  const head = `The backup ${basename(backupPath)} uses schemaVersion ${version}, and this Groundline needs ${CURRENT_SCHEMA_VERSION}; store:restore does not migrate a backup, so nothing was changed.`;
  if (version < baselineVersion) {
    return `${head} No migration step reaches a store older than schemaVersion ${baselineVersion}. Stop the server, then run \`npm run seed -- --force\` to create a new pilot store, or restore a newer backup.`;
  }
  return `${head} Stop the server, then copy ${backupPath} as data.json into an empty folder together with ${credentialsPath}, run \`npm run store:migrate -- --apply\` with GL_DATA_PATH set to that folder's data.json, and run \`npm run store:restore -- <folder>/data.json\` with GL_DATA_PATH set back to ${dataPath}.`;
}

/**
 * Restores the store in `storeDir` from the backup `file`.
 * @param {{ file: string, storeDir: string, baselineVersion?: number, fs?: object, clock?: { nowIso: () => string, nowMs: () => number }, log?: (...args: unknown[]) => void, components?: object[] }} options
 * @returns {Promise<{ storeEpoch: string, prerestoreBackup: string | null, changedUsers: object[] }>}
 */
// @spec DATA-BACKUP-006, DATA-BACKUP-011, DATA-BACKUP-012, DATA-BACKUP-013, DATA-BACKUP-014, DATA-BACKUP-015, DATA-BACKUP-016, DATA-BACKUP-017, DATA-BACKUP-018, DATA-BACKUP-019, DATA-BACKUP-020, DATA-BACKUP-021, DATA-BACKUP-022, DATA-STORE-004, DATA-ID-005, DATA-START-019, IAM-STORE-020, IAM-STORE-021, EVAL-INV-020, SLA-INV-030, DATA-LOCK-008
export async function restoreStore({
  file,
  storeDir,
  baselineVersion = BASELINE_SCHEMA_VERSION,
  fs = nodeFs,
  clock = createClock(),
  log = console.log,
  components = PRODUCTION_COMPONENTS,
} = {}) {
  if (typeof file !== 'string' || file.length === 0) throw new Error('Name the backup file to restore: npm run store:restore -- <file>.');
  if (typeof storeDir !== 'string' || storeDir.length === 0) throw new TypeError('restoreStore needs the store directory.');
  const config = loadConfig({ NODE_ENV: process.env.NODE_ENV, GL_DATA_PATH: join(storeDir, DATA_FILE_NAME) });
  const dataPath = config.dataPath;
  const dir = config.storeDir;
  const credentialsPath = join(dir, CREDENTIALS_FILE_NAME);
  const lockPath = `${dataPath}.lock`;

  // DATA-BACKUP-011: a live holder is refused with the operator message and its lock is left alone.
  await acquireLock({ lockPath, pid: process.pid, host: hostname(), nowIso: clock.nowIso(), fs });
  let failed = false;
  try {
    const backup = await readBackup(fs, file, dir);
    const backupDocument = parseOrNull(backup.text);
    if (backupDocument === null || typeof backupDocument !== 'object' || Array.isArray(backupDocument)) {
      throw new Error(`The backup ${backup.path} is not a JSON store document. Nothing was changed.`);
    }
    const version = backupDocument.schemaVersion;
    if (Number.isInteger(version) && version < CURRENT_SCHEMA_VERSION) {
      throw new Error(olderBackupMessage({ backupPath: backup.path, version, credentialsPath, dataPath }, baselineVersion));
    }
    const previousText = await readTextOrNull(fs, dataPath);
    const previousDocument = previousText === null ? null : parseOrNull(previousText);

    // Step 2: the restored document and the reconciliation, in memory only.
    const credentialStore = createCredentialStore({ storeDir: dir, fs, clock });
    const writer = createCredentialWriter({ store: credentialStore });
    const keptCredentials = await credentialStore.load();
    const reconciled = writer.reconcileForRestore(backupDocument, keptCredentials, { previousDocument });
    const changedUsers = changedUsersOf(reconciled.changedUsers, previousDocument, reconciled.document.users ?? []);

    const nowIso = clock.nowIso();
    const backupFile = basename(backup.path);
    const prerestoreBackupFile = previousText === null ? null : `data-${backupStamp(nowIso)}-prerestore.json`;
    const storeEpoch = createUlid().next(Date.now());
    const restored = reconciled.document;
    restored.sequences = largerSequences(restored.sequences, previousDocument?.sequences);
    restored.storeRev = (Number.isSafeInteger(restored.storeRev) ? restored.storeRev : 0) + 1;
    restored.meta = { ...restored.meta, storeEpoch, lastCommitAtIso: nowIso };
    restored.auditEvents = [
      ...(restored.auditEvents ?? []),
      {
        id: `AUD-${createUlid().next(clock.nowMs())}`,
        atIso: nowIso,
        actorUserId: null,
        actorRole: null,
        actorNameSnapshot: 'System',
        source: 'system',
        jobName: null,
        requestId: null,
        action: 'store.restored',
        entityType: 'store',
        entityId: null,
        programCode: null,
        reason: null,
        details: { backupFile, prerestoreBackupFile, changedUsers },
      },
    ];

    // Step 3: strict validation of exactly what will be written (DATA-BACKUP-012, 017).
    const registry = assemble(components, config, fs);
    const result = await runValidation(restored, registry, {
      mode: 'strict',
      readSiblingFile: async (name) => (name === CREDENTIALS_FILE_NAME ? structuredClone(reconciled.credentials) : null),
    });
    const findings = [...result.blocking, ...result.warnings];
    if (findings.length > 0) {
      const listed = findings.map((f) => `${f.code}: ${f.message ?? ''}${f.collection ? ` (${f.collection}${f.id ? ` ${f.id}` : ''})` : ''}`);
      throw new Error(
        `The backup ${backupFile} failed restore validation with ${findings.length} finding${findings.length === 1 ? '' : 's'}; nothing was changed. ${listed.join(' | ')}`,
      );
    }

    // Step 4: prerestore backup, the store file, then the credentials file.
    if (previousText !== null) await writeBackup({ storeDir: dir, kind: 'prerestore', nowIso, fs });
    await writeFileAtomic(dataPath, `${JSON.stringify(restored, null, 2)}\n`, { fs });
    try {
      await writer.writeReconciled(reconciled.credentials);
    } catch (error) {
      // writeReconciled writes credentials.json, then removes sessions.json:
      // when only the removal failed, the two files already agree (U10 is about the credentials write).
      if (JSON.stringify(credentialStore.current()) === JSON.stringify(reconciled.credentials)) {
        throw new Error(`The store was restored, but sessions.json in ${dir} could not be removed (${error?.message ?? error}). Delete it before starting the server.`);
      }
      // DATA-BACKUP-021: put the replaced store back, so the two files never disagree.
      let rollback = '';
      try {
        if (previousText === null) await fs.unlink(dataPath);
        else await writeFileAtomic(dataPath, previousText, { fs });
        rollback = previousText === null ? `${DATA_FILE_NAME} was removed again` : `${DATA_FILE_NAME} was put back from the prerestore backup ${prerestoreBackupFile}`;
      } catch (rollbackError) {
        rollback = `putting ${DATA_FILE_NAME} back also failed (${rollbackError?.message ?? rollbackError}): copy backups/${prerestoreBackupFile} over ${dataPath} before starting the server`;
      }
      throw new Error(
        `The restore wrote ${dataPath} but could not write ${credentialsPath} (${error?.message ?? error}); ${rollback}, and ${CREDENTIALS_FILE_NAME} is unchanged. Nothing was restored.`,
      );
    }

    for (const change of changedUsers) log(changeLine(change));
    log(`Restored ${dataPath} from ${backupFile}${prerestoreBackupFile ? ` (prerestore backup ${prerestoreBackupFile})` : ''}. Every user must sign in again.`);
    return { storeEpoch, prerestoreBackup: prerestoreBackupFile, changedUsers };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await releaseLockAfter(lockPath, { failed, log, fs });
  }
}

// --- CLI -------------------------------------------------------------------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  Promise.resolve()
    .then(() => {
      const args = process.argv.slice(2);
      if (args.length !== 1) throw new Error('Usage: npm run store:restore -- <backup file>');
      return restoreStore({ file: args[0], storeDir: loadConfig(process.env).storeDir });
    })
    .then(
      () => {
        process.exitCode = 0;
      },
      (error) => {
        console.error(String(error?.message ?? error));
        process.exitCode = 1;
      },
    );
}
