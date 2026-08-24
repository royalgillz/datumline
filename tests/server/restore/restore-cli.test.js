// @vitest-environment node
//
// `npm run store:restore -- <file>` as a command (sub-slice 2h, area A7):
// `node scripts/store-restore.mjs <backup>` restores the store at
// DL_DATA_PATH and exits 0, and refuses with exit code 1 while a live
// process holds the store lock.
//
// Expected behavior comes from
// docs/intent/data-platform/data-platform-design.md (Module Map > Scripts:
// `scripts/store-restore.mjs`, `npm run store:restore -- <file>`; Backups:
// the store:restore paragraph; Single-writer guarantee across processes: the
// live-lock message; Slices: build slice 2 delivers store:restore with IAM
// credential reconciliation, with its tests).
//
// Each run is a child process started from the repository root with
// NODE_ENV=test and IAM's test session secret (restore-fixtures.js
// runRestoreCli over seed-runner.js seedChildEnv). The live lock names the
// test runner's own pid on this host, so it belongs to a running process.
//
// Assumption where no design fixes the detail: a refusal exits with code 1
// (the code the seed generator's refusals use).
//
// Test data only. Vitest project 'server' (node environment).

import { existsSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BACKUP_NAME,
  CLI_TIMEOUT_MS,
  cleanupRestoreCases,
  CURRENT_STORE_EPOCH,
  liveLockText,
  LOCK_STARTED_ISO,
  NEWCOMER,
  prepareStandardRestore,
  readJson,
  RESTORE_HOOK_TIMEOUT_MS,
  runRestoreCli,
  snapshotStoreDir,
  ULID_RE,
} from '../../helpers/server/restore-fixtures.js';
import { masterSeed } from '../../helpers/server/seed-runner.js';

const PRERESTORE_RE = /^data-\d{8}T\d{6}Z-prerestore\.json$/;

beforeAll(async () => {
  await masterSeed();
}, RESTORE_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await cleanupRestoreCases();
});

describe('node scripts/store-restore.mjs <backup>', () => {
  // @spec DATA-BUILD-020, DATA-BACKUP-006, DATA-BACKUP-013, DATA-BACKUP-014, DATA-BACKUP-016, DATA-BACKUP-018, DATA-BACKUP-019
  it(
    'restores the store at DL_DATA_PATH and exits 0',
    async () => {
      const prepared = await prepareStandardRestore();

      const result = await runRestoreCli([prepared.backupPath], { DL_DATA_PATH: prepared.dataPath });

      expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
      const restored = await readJson(prepared.dataPath);
      expect(restored.meta.storeEpoch).toMatch(ULID_RE);
      expect(restored.meta.storeEpoch).not.toBe(CURRENT_STORE_EPOCH);
      expect(restored.meta.storeEpoch).not.toBe(prepared.backupDocument.meta.storeEpoch);
      expect(restored.sequences.evaluation.lastNumber).toBe(1012);
      expect(restored.users.find((u) => u.id === prepared.ids.a).status).toBe('inactive');
      expect(restored.auditEvents.filter((e) => e.action === 'store.restored')).toHaveLength(1);
      expect(JSON.stringify(restored.auditEvents.at(-1).details)).toContain(BACKUP_NAME);

      const after = await snapshotStoreDir(prepared.dir);
      const prerestore = Object.keys(after.backups).filter((name) => PRERESTORE_RE.test(name));
      expect(prerestore).toHaveLength(1);
      expect(after.backups[prerestore[0]]).toBe(prepared.before.data);

      const credentials = await readJson(prepared.credentialsPath);
      expect(credentials.credentials.some((e) => e.userId === NEWCOMER.id)).toBe(false);
      expect(existsSync(prepared.sessionsPath)).toBe(false);
    },
    CLI_TIMEOUT_MS,
  );

  // @spec DATA-BUILD-020, DATA-BACKUP-011
  it(
    'exits 1 while a live process holds the store lock, printing the stop-the-server message, with nothing changed',
    async () => {
      const prepared = await prepareStandardRestore({ lock: { pid: process.pid, startedAtIso: LOCK_STARTED_ISO } });

      const result = await runRestoreCli([prepared.backupPath], { DL_DATA_PATH: prepared.dataPath });

      expect(result.code).toBe(1);
      expect(`${result.stdout}\n${result.stderr}`).toContain(liveLockText(process.pid, LOCK_STARTED_ISO));
      const after = await snapshotStoreDir(prepared.dir);
      expect(after.data).toBe(prepared.before.data);
      expect(after.credentials).toBe(prepared.before.credentials);
      expect(after.sessions).toBe(prepared.before.sessions);
      expect(after.backups).toEqual(prepared.before.backups);
      expect(after.lock).toBe(prepared.before.lock);
    },
    CLI_TIMEOUT_MS,
  );
});
