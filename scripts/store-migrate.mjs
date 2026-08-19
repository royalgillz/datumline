// `npm run store:migrate [-- --apply]`: bring the store to the schemaVersion
// this code uses through the registered migration steps (data-platform
// design: Schema evolution, Store migration; Backups, `premigration`;
// Single-writer guarantee across processes; Validation severity; Module Map
// > Scripts `scripts/store-migrate.mjs`).
//
// migrateStore({ storeDir, apply, steps, baselineVersion, fs, clock, log, components }):
//
//   1. Take the store lock (dry run and apply alike); check the registry.
//   2. Read the store; refuse a missing or unparsable store, and a
//      schemaVersion that is not an integer, newer than the code or older
//      than the baseline.
//   3. Nothing pending: say so and stop, writing nothing.
//   4. Apply the pending steps to an in-memory copy and make it one commit:
//      one `migrations` entry per step, one `store.migrated` system audit
//      event, storeRev + 1, meta.lastCommitAtIso now, storeEpoch kept.
//   5. Validate it with the startup severities; a blocking finding stops the
//      command with nothing written, warnings are printed.
//   6. Dry run: print the steps and stop. --apply: write the `premigration`
//      backup, then the store in one atomic replace.
//
// The lock is released whatever the outcome; a failed release after an
// error is logged as one more line and never replaces that error.
//
// CLI: node scripts/store-migrate.mjs [--apply]; the store directory comes
// from GL_DATA_PATH. Exits 0 on success and 1 with the message on refusal.
// @spec DATA-MIGRATE-004, DATA-MIGRATE-005, DATA-MIGRATE-006, DATA-MIGRATE-007, DATA-MIGRATE-008, DATA-MIGRATE-009, DATA-MIGRATE-010, DATA-MIGRATE-011, DATA-MIGRATE-012, DATA-BACKUP-005, DATA-LOCK-003, DATA-LOCK-008

import * as nodeFs from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SYSTEM_ACTOR_NAME } from '../server/audit/audit-store.js';
import { createClock } from '../server/clock.js';
import { loadConfig } from '../server/config.js';
import { PRODUCTION_COMPONENTS } from '../server/components/index.js';
import { backupStamp, newestParsableBackup, writeBackup } from '../server/repo/backups.js';
import { writeFileAtomic } from '../server/repo/json-store.js';
import { acquireLock, releaseLockAfter } from '../server/repo/lockfile.js';
import { BASELINE_SCHEMA_VERSION, checkMigrations, CURRENT_SCHEMA_VERSION, MIGRATIONS, pendingMigrations } from '../server/repo/migrations/index.js';
import { createUlid } from '../server/repo/ulid.js';
import { corruptStoreMessage, missingStoreMessage, NEWER_SCHEMA_MESSAGE, runValidation } from '../server/repo/validate-store.js';
import { assemble } from '../server/server.js';

const DATA_FILE_NAME = 'data.json';

const describeFinding = (f) => `${f.code}: ${f.message ?? ''}${f.collection ? ` (${f.collection}${f.id ? ` ${f.id}` : ''})` : ''}`;

/** The store document, or a refusal with the startup message for a missing or unparsable store. */
async function readStore(fs, dataPath, storeDir) {
  let text;
  try {
    text = await fs.readFile(dataPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(missingStoreMessage(dataPath));
    throw error;
  }
  try {
    const document = JSON.parse(text);
    if (document && typeof document === 'object' && !Array.isArray(document)) return document;
  } catch {
    // Falls through to the corrupt-store message.
  }
  throw new Error(corruptStoreMessage(await newestParsableBackup({ storeDir, fs }).catch(() => null)));
}

function checkVersion(version, baselineVersion) {
  if (!Number.isInteger(version)) throw new Error(`The data store has no integer schemaVersion (${JSON.stringify(version)}); nothing was changed.`);
  if (version > CURRENT_SCHEMA_VERSION) throw new Error(NEWER_SCHEMA_MESSAGE);
  if (version < baselineVersion) {
    throw new Error(
      `The data store uses schemaVersion ${version}, older than the first migration step (${baselineVersion}). Stop the server, then run \`npm run seed -- --force\` to create a new pilot store.`,
    );
  }
}

/**
 * Migrates the store in `storeDir`, or reports what a migration would do.
 * @param {{ storeDir: string, apply?: boolean, steps?: object[], baselineVersion?: number, fs?: object, clock?: { nowIso: () => string, nowMs: () => number }, log?: (...args: unknown[]) => void, components?: object[] }} options
 * @returns {Promise<{ fromVersion: number, toVersion: number, stepIds: string[], applied: boolean, premigrationBackup: string | null, warnings: object[] }>}
 */
// @spec DATA-MIGRATE-004, DATA-MIGRATE-005, DATA-MIGRATE-006, DATA-MIGRATE-007, DATA-MIGRATE-008, DATA-MIGRATE-009, DATA-MIGRATE-010, DATA-MIGRATE-011, DATA-MIGRATE-012, DATA-BACKUP-005, DATA-LOCK-003, DATA-LOCK-008
export async function migrateStore({
  storeDir,
  apply = false,
  steps = MIGRATIONS,
  baselineVersion = BASELINE_SCHEMA_VERSION,
  fs = nodeFs,
  clock = createClock(),
  log = console.log,
  components = PRODUCTION_COMPONENTS,
} = {}) {
  if (typeof storeDir !== 'string' || storeDir.length === 0) throw new TypeError('migrateStore needs the store directory.');
  const config = loadConfig({ NODE_ENV: process.env.NODE_ENV, GL_DATA_PATH: join(storeDir, DATA_FILE_NAME) });
  const { dataPath, storeDir: dir } = config;
  const lockPath = `${dataPath}.lock`;

  const lock = await acquireLock({ lockPath, pid: process.pid, host: hostname(), nowIso: clock.nowIso(), fs });
  let failed = false;
  try {
    if (lock.takenOverFrom) log(`Warning: took over the store lock left by pid ${lock.takenOverFrom.pid}, which is no longer running.`);
    checkMigrations(steps, { baselineVersion, currentVersion: CURRENT_SCHEMA_VERSION });

    const document = await readStore(fs, dataPath, dir);
    const fromVersion = document.schemaVersion;
    checkVersion(fromVersion, baselineVersion);
    const pending = pendingMigrations(steps, fromVersion);
    const stepIds = pending.map((step) => step.id);
    if (pending.length === 0) {
      log(`The store ${dataPath} is at schemaVersion ${fromVersion}, the version this Groundline uses. No migration is pending; nothing was changed.`);
      return { fromVersion, toVersion: fromVersion, stepIds, applied: false, premigrationBackup: null, warnings: [] };
    }

    // Step 4: the migrated copy, as one commit.
    const nowIso = clock.nowIso();
    const premigrationBackupFile = `data-${backupStamp(nowIso)}-premigration.json`;
    let migrated = structuredClone(document);
    for (const step of pending) migrated = step.migrate(migrated);
    const toVersion = pending.at(-1).toVersion;
    migrated.schemaVersion = toVersion;
    migrated.migrations = [
      ...(migrated.migrations ?? []),
      ...pending.map((step) => ({ id: step.id, fromVersion: step.fromVersion, toVersion: step.toVersion, appliedAtIso: nowIso })),
    ];
    migrated.auditEvents = [
      ...(migrated.auditEvents ?? []),
      {
        id: `AUD-${createUlid().next(clock.nowMs())}`,
        atIso: nowIso,
        actorUserId: null,
        actorRole: null,
        actorNameSnapshot: SYSTEM_ACTOR_NAME,
        source: 'system',
        jobName: null,
        requestId: null,
        action: 'store.migrated',
        entityType: 'store',
        entityId: null,
        programCode: null,
        reason: null,
        details: { fromVersion, toVersion, stepIds, premigrationBackupFile },
      },
    ];
    migrated.storeRev = (Number.isSafeInteger(migrated.storeRev) ? migrated.storeRev : 0) + 1;
    migrated.meta = { ...migrated.meta, lastCommitAtIso: nowIso };

    // Step 5: startup severities, so the result is a store the server will start on.
    const registry = assemble(components, config, fs);
    const result = await runValidation(migrated, registry, {
      mode: 'startup',
      readSiblingFile: async (name) => {
        try {
          return JSON.parse(await fs.readFile(join(dir, name), 'utf8'));
        } catch (error) {
          if (error?.code === 'ENOENT') return null;
          throw error;
        }
      },
    });
    const blocking = result?.blocking ?? [];
    const warnings = result?.warnings ?? [];
    if (blocking.length > 0) {
      throw new Error(
        `The migrated store failed validation with ${blocking.length} blocking finding${blocking.length === 1 ? '' : 's'}; nothing was changed. ${blocking.map(describeFinding).join(' | ')}`,
      );
    }

    log(`The store ${dataPath} is at schemaVersion ${fromVersion}; this Groundline uses ${toVersion}. Pending steps:`);
    for (const step of pending) log(`${step.id}: schemaVersion ${step.fromVersion} -> ${step.toVersion}`);
    for (const warning of warnings) log(`Warning: ${describeFinding(warning)}`);
    log('The migrated store passes validation.');

    if (!apply) {
      log('Dry run: nothing was written. Stop the server, then run `npm run store:migrate -- --apply` to apply these steps.');
      return { fromVersion, toVersion, stepIds, applied: false, premigrationBackup: null, warnings };
    }

    // Step 6: the premigration backup, then one atomic replace.
    await writeBackup({ storeDir: dir, kind: 'premigration', nowIso, fs });
    await writeFileAtomic(dataPath, `${JSON.stringify(migrated, null, 2)}\n`, { fs });
    log(`Migrated ${dataPath} from schemaVersion ${fromVersion} to ${toVersion} (${stepIds.join(', ')}). Premigration backup ${premigrationBackupFile}.`);
    return { fromVersion, toVersion, stepIds, applied: true, premigrationBackup: premigrationBackupFile, warnings };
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
      if (args.length > 1 || (args.length === 1 && args[0] !== '--apply')) throw new Error('Usage: npm run store:migrate [-- --apply]');
      return migrateStore({ storeDir: loadConfig(process.env).storeDir, apply: args.length === 1 });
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
