// @vitest-environment node
//
// `npm run store:restore` refusals (sub-slice 2h, area A7): the store lock
// held by a live process, a backup with any validation finding, and a backup
// with an older schemaVersion (Backups: refused with the sequence that brings
// it forward, which the last test follows), each refused before anything is
// written. A failed lock release after a refusal is one more log line and
// never replaces the refusal.
//
// Expected behavior comes from
// docs/intent/data-platform/data-platform-design.md (Single-writer guarantee
// across processes: the live-lock operator message; Backups: the restore
// "requires the server to be stopped (lockfile)" and validates the restored
// document "with every finding treated as blocking"; Validation severity:
// DATA_DANGLING_REFERENCE and DATA_UNKNOWN_KEY are startup warnings, SLA and
// EVAL record invariant violations are warnings at startup and blocking for
// restore), docs/intent/sla/sla-design.md (Invariants: INV-2, `sla_inv_2`;
// seed and backup restore treat every violation as blocking) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Record
// invariants: registered as warnings for startup, blocking for restore).
//
// restoreStore({ file, storeDir, fs, clock, log }) comes from
// scripts/store-restore.mjs (data-platform design, Module Map > Scripts).
// Every case starts from the master-only seed copied into a temporary
// directory (restore-fixtures.js prepareRestoreCase).
//
// Assumption where no design fixes the detail: EVAL reports record
// invariant 2 under `eval_inv_2`, the form eval-invariant-cases.js assumes
// for every EVAL invariant code.
//
// Test data only. Vitest project 'server' (node environment).

import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { BASELINE_SCHEMA_VERSION, CURRENT_SCHEMA_VERSION } from '../../../server/repo/migrations/index.js';
import { migrateStore } from '../../../scripts/store-migrate.mjs';
import { restoreStore } from '../../../scripts/store-restore.mjs';

import {
  addDanglingReference,
  addUnknownKey,
  BACKUP_EDIT_ISO,
  breakEvalInvariant,
  breakSlaInvariant,
  captureLog,
  cleanupRestoreCases,
  liveLockText,
  LOCK_STARTED_ISO,
  prepareRestoreCase,
  prepareStandardRestore,
  productionRegistry,
  readJson,
  RESTORE_HOOK_TIMEOUT_MS,
  RESTORE_ISO,
  RESTORE_TEST_TIMEOUT_MS,
  snapshotStoreDir,
} from '../../helpers/server/restore-fixtures.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { masterSeed } from '../../helpers/server/seed-runner.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';

beforeAll(async () => {
  await masterSeed();
}, RESTORE_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await cleanupRestoreCases();
});

function restoreOf(prepared, log = captureLog().log) {
  return restoreStore({ file: prepared.backupPath, storeDir: prepared.storeDir, clock: createManualClock(RESTORE_ISO), log });
}

/** Asserts data.json, credentials.json, sessions.json and backups/ kept their bytes and listing. */
async function expectNothingChanged(prepared, { lockKept = false } = {}) {
  const after = await snapshotStoreDir(prepared.dir);
  expect(after.data).toBe(prepared.before.data);
  expect(after.credentials).toBe(prepared.before.credentials);
  expect(after.sessions).toBe(prepared.before.sessions);
  expect(after.backups).toEqual(prepared.before.backups);
  expect(Object.keys(after.backups).some((name) => name.endsWith('-prerestore.json'))).toBe(false);
  const listing = (names) => names.filter((name) => name !== 'data.json.lock');
  expect(listing(after.listing)).toEqual(listing(prepared.before.listing));
  if (lockKept) expect(after.lock).toBe(prepared.before.lock);
}

describe('the store lock', () => {
  // @spec DATA-BACKUP-011
  it(
    'refuses while a live process on this host holds the lock, naming its pid and start, with nothing changed',
    async () => {
      const prepared = await prepareStandardRestore({ lock: { pid: process.pid, startedAtIso: LOCK_STARTED_ISO } });
      const { log } = captureLog();

      await expect(restoreOf(prepared, log)).rejects.toThrow(liveLockText(process.pid, LOCK_STARTED_ISO));
      expect(liveLockText(process.pid, LOCK_STARTED_ISO)).toBe(
        `Stop the Groundline server (pid ${process.pid}, started 2026-10-10T11:30:00.000Z) first, then run the command again.`,
      );

      await expectNothingChanged(prepared, { lockKept: true });
      expect(JSON.parse(prepared.before.lock)).toMatchObject({ pid: process.pid, startedAtIso: LOCK_STARTED_ISO });
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-LOCK-008
  it(
    'a failed lock removal after a refused restore keeps the original error and prints the lock failure as one more line',
    async () => {
      const prepared = await prepareRestoreCase({ backup: breakSlaInvariant, sessionsFor: [] });
      const fs = createFaultyFs({ fail: { unlink: { code: 'EPERM', match: (path) => String(path) === prepared.lockPath } } });
      const { log, lines } = captureLog();

      const error = await restoreStore({ file: prepared.backupPath, storeDir: prepared.storeDir, clock: createManualClock(RESTORE_ISO), log, fs }).catch((caught) => caught);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain('sla_inv_2');
      expect(error.message).not.toContain('EPERM');
      const lockLines = lines.filter((line) => line.includes(prepared.lockPath));
      expect(lockLines).toHaveLength(1);
      expect(lockLines[0]).toContain('EPERM');
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-LOCK-008
  it(
    'a failed lock removal after a successful restore fails the command with the lock failure',
    async () => {
      const prepared = await prepareRestoreCase();
      const fs = createFaultyFs({ fail: { unlink: { code: 'EPERM', match: (path) => String(path) === prepared.lockPath } } });

      const error = await restoreStore({ file: prepared.backupPath, storeDir: prepared.storeDir, clock: createManualClock(RESTORE_ISO), log: captureLog().log, fs }).catch((caught) => caught);

      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe('EPERM');
      expect(error.message).toContain(prepared.lockPath);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );
});

describe('a backup with a validation finding', () => {
  // @spec DATA-BACKUP-012, DATA-BACKUP-017, SLA-INV-030
  it(
    'refuses a backup holding an SLA invariant violation (an open attempt on a closed evaluation), naming sla_inv_2, with nothing changed',
    async () => {
      let broken;
      const prepared = await prepareRestoreCase({
        backup(document) {
          broken = breakSlaInvariant(document);
        },
        sessionsFor: [],
      });
      expect(broken).toEqual({ evaluationId: 'EV-1001', code: 'sla_inv_2' });
      const evaluation = prepared.backupDocument.evaluations.find((e) => e.id === 'EV-1001');
      expect(evaluation.status).toBe('closed');
      expect(evaluation.slaAttempts.filter((a) => a.closedAtIso === null)).toHaveLength(1);

      await expect(restoreOf(prepared)).rejects.toThrow('sla_inv_2');

      await expectNothingChanged(prepared);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-BACKUP-012, DATA-BACKUP-017, EVAL-INV-020
  it(
    'refuses a backup holding an EVAL record invariant violation (currentVersionNumber 2 with one version), naming its code, with nothing changed',
    async () => {
      let broken;
      const prepared = await prepareRestoreCase({
        backup(document) {
          broken = breakEvalInvariant(document);
        },
        sessionsFor: [],
      });
      expect(broken).toEqual({ evaluationId: 'EV-1001', code: 'eval_inv_2' });
      const evaluation = prepared.backupDocument.evaluations.find((e) => e.id === 'EV-1001');
      expect(evaluation.currentVersionNumber).toBe(2);
      expect(evaluation.versions).toHaveLength(1);

      await expect(restoreOf(prepared)).rejects.toThrow('eval_inv_2');

      await expectNothingChanged(prepared);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-BACKUP-012, DATA-BACKUP-017
  it(
    'refuses a backup holding a dangling reference, a finding that is only a warning at startup, naming DATA_DANGLING_REFERENCE',
    async () => {
      const registry = productionRegistry();
      expect(registry.validations().find((v) => v.code === 'DATA_DANGLING_REFERENCE')).toMatchObject({ startupSeverity: 'warning' });
      let dangling;
      const prepared = await prepareRestoreCase({
        backup(document) {
          dangling = addDanglingReference(document, { atIso: BACKUP_EDIT_ISO, registry });
        },
        sessionsFor: [],
      });
      const ids = new Set(prepared.backupDocument[dangling.target].map((r) => r.id));
      expect(ids.has(dangling.value)).toBe(false);

      await expect(restoreOf(prepared)).rejects.toThrow('DATA_DANGLING_REFERENCE');

      await expectNothingChanged(prepared);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-BACKUP-012, DATA-BACKUP-017
  it(
    'refuses a backup holding an unknown top-level key, a startup warning, naming DATA_UNKNOWN_KEY',
    async () => {
      const registry = productionRegistry();
      expect(registry.validations().find((v) => v.code === 'DATA_UNKNOWN_KEY')).toMatchObject({ startupSeverity: 'warning' });
      const prepared = await prepareRestoreCase({
        backup(document) {
          addUnknownKey(document, 'legacyNotes');
        },
        sessionsFor: [],
      });

      await expect(restoreOf(prepared)).rejects.toThrow('DATA_UNKNOWN_KEY');

      await expectNothingChanged(prepared);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-BACKUP-017, SLA-INV-030
  it(
    'names every finding when a backup holds several: the SLA code and the unknown key',
    async () => {
      const prepared = await prepareRestoreCase({
        backup(document) {
          breakSlaInvariant(document);
          addUnknownKey(document, 'legacyNotes');
        },
        sessionsFor: [],
      });

      const error = await restoreOf(prepared).then(
        () => null,
        (e) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain('sla_inv_2');
      expect(error.message).toContain('DATA_UNKNOWN_KEY');

      await expectNothingChanged(prepared);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-BACKUP-012
  it(
    'restores the unedited seed backup, so each refusal above comes from its own finding',
    async () => {
      const prepared = await prepareRestoreCase({ sessionsFor: [] });

      await restoreOf(prepared);

      const after = await snapshotStoreDir(prepared.dir);
      expect(after.data).not.toBe(prepared.before.data);
      expect(Object.keys(after.backups)).toContain('data-20261010T120000Z-prerestore.json');
    },
    RESTORE_TEST_TIMEOUT_MS,
  );
});

describe('a backup with an older schemaVersion', () => {
  const stripBackticks = (text) => String(text).replaceAll('`', '');
  const sentencesOf = (text) => String(text).split(/(?<=\.)\s+/);

  /** A backup at `version`: the master seed with that schemaVersion and no reportDefinitions. */
  function backupAt(version) {
    return (document) => {
      document.schemaVersion = version;
      delete document.reportDefinitions;
    };
  }

  // @spec DATA-BACKUP-022, DATA-LOCK-007
  it(
    'below the baseline is refused before any work, naming npm run seed -- --force and never store:migrate, with nothing changed',
    async () => {
      const prepared = await prepareRestoreCase({ backup: backupAt(BASELINE_SCHEMA_VERSION - 1), sessionsFor: [] });

      const error = await restoreOf(prepared).then(() => null, (e) => e);

      expect(error).toBeInstanceOf(Error);
      const message = stripBackticks(error.message);
      expect(message).toContain(`schemaVersion ${BASELINE_SCHEMA_VERSION - 1}`);
      expect(message).toContain('Stop the server, then run npm run seed -- --force');
      expect(message).not.toContain('store:migrate');
      await expectNothingChanged(prepared);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-BACKUP-022, DATA-LOCK-007
  it(
    'at or above the baseline is refused with a sequence that, followed as written, restores the backup at the current version',
    async () => {
      const older = CURRENT_SCHEMA_VERSION - 1;
      const steps = [{ id: 'test-older-backup', fromVersion: older, toVersion: CURRENT_SCHEMA_VERSION, migrate: (document) => ({ ...document, reportDefinitions: [] }) }];
      const prepared = await prepareRestoreCase({ backup: backupAt(older), sessionsFor: [] });
      const clock = createManualClock(RESTORE_ISO);
      const { log } = captureLog();

      const error = await restoreStore({ file: prepared.backupPath, storeDir: prepared.storeDir, baselineVersion: older, clock, log }).then(() => null, (e) => e);

      expect(error).toBeInstanceOf(Error);
      const message = stripBackticks(error.message);
      expect(message).toContain(prepared.backupPath);
      expect(message).toContain(prepared.credentialsPath);
      expect(message).toContain(prepared.dataPath);
      expect(message).toContain('npm run store:migrate -- --apply');
      expect(message).toContain('npm run store:restore -- ');
      expect(message).not.toContain('seed -- --force');
      const naming = sentencesOf(message).filter((s) => /npm run (seed|store:migrate|store:restore)\b/.test(s));
      expect(naming.length).toBeGreaterThanOrEqual(1);
      for (const sentence of naming) expect(sentence.startsWith('Stop the server')).toBe(true);
      await expectNothingChanged(prepared);

      // Follow the advice: the backup and credentials.json into an empty folder, migrate there, restore the copy.
      const scratch = await makeTempStoreDir({ prefix: 'groundline-restore-forward-' });
      try {
        await copyFile(prepared.backupPath, scratch.dataPath);
        await copyFile(prepared.credentialsPath, join(scratch.dir, 'credentials.json'));
        await migrateStore({ storeDir: scratch.dir, apply: true, steps, baselineVersion: older, clock, log });
        await restoreStore({ file: scratch.dataPath, storeDir: prepared.storeDir, baselineVersion: older, clock, log });

        const restored = await readJson(prepared.dataPath);
        expect(restored.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
        expect(restored.reportDefinitions).toEqual([]);
        expect(restored.auditEvents.map((e) => e.action)).toEqual(expect.arrayContaining(['store.migrated', 'store.restored']));
      } finally {
        await scratch.cleanup();
      }
    },
    RESTORE_TEST_TIMEOUT_MS,
  );
});
