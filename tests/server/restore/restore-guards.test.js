// @vitest-environment node
//
// `npm run store:restore` refusals (sub-slice 2h, area A7): the store lock
// held by a live process, and a backup with any validation finding, each
// refused before anything is written.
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

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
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
  RESTORE_HOOK_TIMEOUT_MS,
  RESTORE_ISO,
  RESTORE_TEST_TIMEOUT_MS,
  snapshotStoreDir,
} from '../../helpers/server/restore-fixtures.js';
import { masterSeed } from '../../helpers/server/seed-runner.js';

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
