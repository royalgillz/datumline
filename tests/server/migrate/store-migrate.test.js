// @vitest-environment node
//
// `npm run store:migrate` (data-platform design: Schema evolution, Store
// migration; Backups, the `premigration` kind; Single-writer guarantee
// across processes; Validation severity).
//
// Expected behavior: the script takes the store lock in a dry run and with
// `--apply`; it applies the pending steps in order to an in-memory copy,
// makes the result one commit (schemaVersion, one `migrations` entry
// `{ id, fromVersion, toVersion, appliedAtIso }` per step, one
// `store.migrated` system audit event with `details: { fromVersion,
// toVersion, stepIds, premigrationBackupFile }`, storeRev + 1,
// meta.lastCommitAtIso at the migration instant, storeEpoch kept) and
// validates it with the startup severities. A dry run prints the steps and
// writes nothing; `--apply` writes a `premigration` backup, then the store in
// one atomic replace. An up-to-date store, a blocking finding, a broken
// registry and an unusable schemaVersion all leave everything unchanged.
// `npm run store:restore` holds the same lock (the seed generator's lock
// tests are in tests/server/seed/generate-guards.test.js).
//
// The registry is empty at the switch, so these tests register fixture steps:
// a version-1 store is the master-only seed with `schemaVersion` 1 and no
// `reportDefinitions`; a version-0 store is the same at 0, migrated by two
// steps (0 -> 1 adds `reportDefinitions`, 1 -> 2 requires it).
//
// Test data only: every store is a synthetic seed. Vitest project 'server'.

import { readFileSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { CURRENT_SCHEMA_VERSION } from '../../../server/repo/migrations/index.js';
import { migrateStore } from '../../../scripts/store-migrate.mjs';
import { restoreStore } from '../../../scripts/store-restore.mjs';

import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import {
  captureLog,
  cleanupRestoreCases,
  liveLockText,
  LOCK_STARTED_ISO,
  prepareRestoreCase,
  readJson,
  RESTORE_ISO,
  RESTORE_TEST_TIMEOUT_MS,
  snapshotStoreDir,
  strictValidation,
} from '../../helpers/server/restore-fixtures.js';
import { seedComponents, seedProbeComponent } from '../../helpers/server/seed-runner.js';

const MIGRATE_ISO = '2026-12-18T10:00:00.000Z';
const PREMIGRATION_NAME = 'data-20261218T100000Z-premigration.json';
const T = RESTORE_TEST_TIMEOUT_MS;

const stripBackticks = (text) => String(text).replaceAll('`', '');

/** The fixture steps from version 0: 0 -> 1 adds reportDefinitions, 1 -> 2 needs it. */
function twoSteps() {
  return [
    {
      id: 'test-0001-report-definitions',
      fromVersion: 0,
      toVersion: 1,
      migrate(document) {
        document.reportDefinitions = [];
        return document;
      },
    },
    {
      id: 'test-0002-check-order',
      fromVersion: 1,
      toVersion: 2,
      migrate(document) {
        if (!Array.isArray(document.reportDefinitions)) throw new Error('test-0002 ran before test-0001');
        return document;
      },
    },
  ];
}

/** One fixture step from version 1 to the current version. */
function oneStep() {
  return [
    {
      id: 'test-0002-report-definitions',
      fromVersion: 1,
      toVersion: 2,
      migrate(document) {
        return { ...document, reportDefinitions: [] };
      },
    },
  ];
}

function atVersion(version) {
  return (document) => {
    document.schemaVersion = version;
    delete document.reportDefinitions;
  };
}

/** A store directory whose data.json is the master seed at `version` (unchanged when null). */
function prepareAt(version, extra = {}) {
  return prepareRestoreCase({ ...(version === null ? {} : { current: atVersion(version) }), ...extra });
}

function run(prepared, options = {}) {
  const { log, lines } = captureLog();
  const promise = migrateStore({ storeDir: prepared.storeDir, clock: createManualClock(MIGRATE_ISO), log, ...options });
  return { promise, lines };
}

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return null;
}

/** A probe whose validation check records the lock and the store file on disk. */
function lockProbe(prepared, extra = {}) {
  return seedProbeComponent({
    ...extra,
    onCheck: (document) => ({
      lockExists: existsSync(prepared.lockPath),
      lock: existsSync(prepared.lockPath) ? JSON.parse(readFileSync(prepared.lockPath, 'utf8')) : null,
      validatedVersion: document?.schemaVersion,
      validatedHasReportDefinitions: Array.isArray(document?.reportDefinitions),
      onDiskVersion: JSON.parse(readFileSync(prepared.dataPath, 'utf8')).schemaVersion,
    }),
  });
}

afterAll(async () => {
  await cleanupRestoreCases();
});

describe('a dry run', () => {
  // @spec DATA-MIGRATE-005
  it(
    'applies and validates the pending steps in memory, prints them, and writes nothing',
    async () => {
      const prepared = await prepareAt(0);
      const { promise, lines } = run(prepared, { steps: twoSteps(), baselineVersion: 0 });
      const result = await promise;

      expect(result.applied).toBe(false);
      expect(result.fromVersion).toBe(0);
      expect(result.toVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(result.stepIds).toEqual(['test-0001-report-definitions', 'test-0002-check-order']);
      expect(result.premigrationBackup).toBeNull();

      const text = stripBackticks(lines.join('\n'));
      expect(text).toContain('test-0001-report-definitions: schemaVersion 0 -> 1');
      expect(text).toContain('test-0002-check-order: schemaVersion 1 -> 2');
      expect(text).toContain('The migrated store passes validation.\nDry run: nothing was written. Stop the server, then run npm run store:migrate -- --apply to apply these steps.');
      expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
    },
    T,
  );
});

describe('the store lock', () => {
  // @spec DATA-MIGRATE-006, DATA-LOCK-003
  it.each([
    ['a dry run', false],
    ['--apply', true],
  ])(
    'is held by %s while it validates and is gone afterwards',
    async (_label, apply) => {
      const prepared = await prepareAt(1);
      const probe = lockProbe(prepared);
      await run(prepared, { apply, steps: oneStep(), baselineVersion: 1, components: seedComponents({ extra: [probe] }) }).promise;

      expect(probe.observations.length).toBeGreaterThanOrEqual(1);
      const seen = probe.observations.at(-1);
      expect(seen.lockExists).toBe(true);
      expect(seen.lock.pid).toBe(process.pid);
      expect(seen.lock.startedAtIso).toBe(MIGRATE_ISO);
      expect(existsSync(prepared.lockPath)).toBe(false);
    },
    T,
  );

  // @spec DATA-MIGRATE-006, DATA-LOCK-003
  it.each([
    ['a dry run', false],
    ['--apply', true],
  ])(
    'held by a live process refuses %s with the stop-the-server message and nothing changes',
    async (_label, apply) => {
      const prepared = await prepareAt(1, { lock: { pid: process.pid, startedAtIso: LOCK_STARTED_ISO } });
      const error = await rejectionOf(run(prepared, { apply, steps: oneStep(), baselineVersion: 1 }).promise);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe(liveLockText(process.pid, LOCK_STARTED_ISO));
      expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
    },
    T,
  );

  // @spec DATA-LOCK-008
  it(
    'a failed lock removal after a failure keeps the original error and prints the lock failure as one more line',
    async () => {
      const prepared = await prepareAt(1);
      const fs = createFaultyFs({ fail: { unlink: { code: 'EPERM', match: (path) => String(path) === prepared.lockPath } } });
      const broken = [{ ...oneStep()[0], toVersion: 3 }];
      const { promise, lines } = run(prepared, { apply: true, steps: broken, baselineVersion: 1, fs });
      const error = await rejectionOf(promise);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain('The migration registry is broken');
      expect(error.message).not.toContain('EPERM');
      const lockLines = lines.filter((line) => line.includes(prepared.lockPath));
      expect(lockLines).toHaveLength(1);
      expect(lockLines[0]).toContain('EPERM');
    },
    T,
  );

  // @spec DATA-LOCK-008
  it(
    'a failed lock removal after a successful run fails the command with the lock failure',
    async () => {
      const prepared = await prepareAt(1);
      const fs = createFaultyFs({ fail: { unlink: { code: 'EPERM', match: (path) => String(path) === prepared.lockPath } } });
      const error = await rejectionOf(run(prepared, { steps: oneStep(), baselineVersion: 1, fs }).promise);

      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe('EPERM');
      expect(error.message).toContain(prepared.lockPath);
    },
    T,
  );

  // @spec DATA-LOCK-003
  it(
    'is the one npm run store:restore holds while it validates',
    async () => {
      const prepared = await prepareRestoreCase();
      const probe = lockProbe(prepared);
      await restoreStore({
        file: prepared.backupPath,
        storeDir: prepared.storeDir,
        clock: createManualClock(RESTORE_ISO),
        log: captureLog().log,
        components: seedComponents({ extra: [probe] }),
      });

      const seen = probe.observations.at(-1);
      expect(seen.lockExists).toBe(true);
      expect(seen.lock.pid).toBe(process.pid);
      expect(prepared.lockPath).toBe(join(prepared.storeDir, 'data.json.lock'));
      expect(existsSync(prepared.lockPath)).toBe(false);
    },
    T,
  );
});

describe('--apply', () => {
  // @spec DATA-MIGRATE-007
  it(
    'validates the migrated in-memory copy while the store file still holds the old version',
    async () => {
      const prepared = await prepareAt(1);
      const probe = lockProbe(prepared);
      await run(prepared, { apply: true, steps: oneStep(), baselineVersion: 1, components: seedComponents({ extra: [probe] }) }).promise;

      const seen = probe.observations.at(-1);
      expect(seen.validatedVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(seen.validatedHasReportDefinitions).toBe(true);
      expect(seen.onDiskVersion).toBe(1);
      expect((await readJson(prepared.dataPath)).schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    },
    T,
  );

  // @spec DATA-MIGRATE-007
  it(
    'carries a warning finding through and still writes the store',
    async () => {
      const prepared = await prepareAt(1);
      const probe = seedProbeComponent({ startupSeverity: 'warning', findings: [{ message: 'A probe warning.' }] });
      const { promise, lines } = run(prepared, { apply: true, steps: oneStep(), baselineVersion: 1, components: seedComponents({ extra: [probe] }) });
      const result = await promise;

      expect(result.applied).toBe(true);
      expect(result.warnings.map((w) => w.code)).toContain('TEST_SEED_PROBE');
      expect(lines.join('\n')).toContain('A probe warning.');
      expect((await readJson(prepared.dataPath)).schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    },
    T,
  );

  // @spec DATA-MIGRATE-008
  it(
    'writes the store file only by renaming a fully written temporary file over it',
    async () => {
      const prepared = await prepareAt(1);
      const fs = createFaultyFs();
      await run(prepared, { apply: true, steps: oneStep(), baselineVersion: 1, fs }).promise;

      const onData = fs.calls.filter((c) => c.path === prepared.dataPath || c.to === prepared.dataPath);
      const writes = onData.filter((c) => c.op !== 'readFile' && !(c.op === 'copyFile' && c.path === prepared.dataPath) && !(c.op === 'open' && c.flags === 'r'));
      expect(writes).toHaveLength(1);
      expect(writes[0].op).toBe('rename');
      expect(writes[0].path).toContain('data.json.tmp-');
    },
    T,
  );

  // @spec DATA-MIGRATE-008
  it(
    'leaves the store file byte for byte as it was when the replace fails',
    async () => {
      const prepared = await prepareAt(1);
      const fs = createFaultyFs({ fail: { rename: { code: 'ENOSPC', times: 10, match: (path) => String(path).includes('data.json.tmp-') } } });
      const error = await rejectionOf(run(prepared, { apply: true, steps: oneStep(), baselineVersion: 1, fs }).promise);

      expect(error).toBeInstanceOf(Error);
      const after = await snapshotStoreDir(prepared.dir);
      expect(after.data).toBe(prepared.before.data);
      expect(after.lock).toBeNull();
      expect(after.listing.filter((name) => name.includes('.tmp-'))).toEqual([]);
    },
    T,
  );

  // @spec DATA-MIGRATE-009
  it(
    'appends one migrations entry per step and one store.migrated event, as one commit that keeps storeEpoch',
    async () => {
      const prepared = await prepareAt(0);
      const before = prepared.currentDocument;
      const result = await run(prepared, { apply: true, steps: twoSteps(), baselineVersion: 0 }).promise;
      const after = await readJson(prepared.dataPath);

      expect(result.applied).toBe(true);
      expect(after.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(after.migrations).toEqual([
        ...before.migrations,
        { id: 'test-0001-report-definitions', fromVersion: 0, toVersion: 1, appliedAtIso: MIGRATE_ISO },
        { id: 'test-0002-check-order', fromVersion: 1, toVersion: 2, appliedAtIso: MIGRATE_ISO },
      ]);

      const added = after.auditEvents.slice(before.auditEvents.length);
      expect(after.auditEvents.slice(0, before.auditEvents.length)).toEqual(before.auditEvents);
      expect(added).toHaveLength(1);
      expect(added[0]).toMatchObject({
        atIso: MIGRATE_ISO,
        actorUserId: null,
        actorRole: null,
        actorNameSnapshot: 'System',
        source: 'system',
        jobName: null,
        requestId: null,
        action: 'store.migrated',
        entityType: 'store',
        entityId: null,
        programCode: null,
        details: {
          fromVersion: 0,
          toVersion: CURRENT_SCHEMA_VERSION,
          stepIds: ['test-0001-report-definitions', 'test-0002-check-order'],
          premigrationBackupFile: PREMIGRATION_NAME,
        },
      });
      expect(added[0].id).toMatch(/^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);

      expect(after.storeRev).toBe(before.storeRev + 1);
      expect(after.meta.lastCommitAtIso).toBe(MIGRATE_ISO);
      expect(after.meta.storeEpoch).toBe(before.meta.storeEpoch);

      // Everything else is the store as it was, and the result is a store the server accepts.
      const strip = ({ schemaVersion, migrations, auditEvents, storeRev, meta, reportDefinitions, ...rest }) => rest;
      expect(strip(after)).toEqual(strip(before));
      expect(after.reportDefinitions).toEqual([]);
      const { blocking } = await strictValidation(after, prepared.dir);
      expect(blocking).toEqual([]);
    },
    T,
  );

  // @spec DATA-BACKUP-005
  it(
    'writes a premigration backup of the old store file before replacing it',
    async () => {
      const prepared = await prepareAt(1);
      const { promise, lines } = run(prepared, { apply: true, steps: oneStep(), baselineVersion: 1 });
      const result = await promise;
      const after = await snapshotStoreDir(prepared.dir);

      expect(result.premigrationBackup).toBe(PREMIGRATION_NAME);
      expect(Object.keys(after.backups).sort()).toEqual([...Object.keys(prepared.before.backups), PREMIGRATION_NAME].sort());
      expect(after.backups[PREMIGRATION_NAME]).toBe(prepared.before.data);
      expect(lines.join('\n')).toContain(`Premigration backup ${PREMIGRATION_NAME}.`);
    },
    T,
  );
});

describe('an up-to-date store', () => {
  // @spec DATA-MIGRATE-010
  it.each([
    ['a dry run with the registered steps', {}],
    ['--apply with the registered steps', { apply: true }],
    ['--apply with fixture steps already applied', { apply: true, steps: oneStep(), baselineVersion: 1 }],
  ])(
    'is left unchanged by %s',
    async (_label, options) => {
      const prepared = await prepareAt(null);
      const { promise, lines } = run(prepared, options);
      const result = await promise;

      expect(result.applied).toBe(false);
      expect(result.stepIds).toEqual([]);
      expect(result.premigrationBackup).toBeNull();
      expect(lines.join('\n')).toContain('No migration is pending');
      expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
    },
    T,
  );
});

describe('refusals that change nothing', () => {
  // @spec DATA-MIGRATE-011
  it.each([
    ['a dry run', false],
    ['--apply', true],
  ])(
    'a blocking finding on the migrated copy stops %s with the finding listed',
    async (_label, apply) => {
      const prepared = await prepareAt(1);
      const probe = seedProbeComponent({ startupSeverity: 'blocking', findings: [{ message: 'A probe blocking finding.' }] });
      const error = await rejectionOf(
        run(prepared, { apply, steps: oneStep(), baselineVersion: 1, components: seedComponents({ extra: [probe] }) }).promise,
      );

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain('TEST_SEED_PROBE');
      expect(error.message).toContain('A probe blocking finding.');
      expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
    },
    T,
  );

  // @spec DATA-MIGRATE-004
  it(
    'a broken registry stops the run before anything is written',
    async () => {
      const prepared = await prepareAt(1);
      const broken = [{ ...oneStep()[0], toVersion: 3 }];
      const error = await rejectionOf(run(prepared, { apply: true, steps: broken, baselineVersion: 1 }).promise);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain('The migration registry is broken');
      expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
    },
    T,
  );

  // @spec DATA-MIGRATE-012
  it.each([
    ['not an integer', 'two', 'no integer schemaVersion'],
    ['newer than the code', CURRENT_SCHEMA_VERSION + 1, 'newer Groundline'],
    ['older than the baseline', 0, 'Stop the server, then run npm run seed -- --force'],
  ])(
    'a schemaVersion %s is refused and nothing changes',
    async (_label, version, text) => {
      const prepared = await prepareRestoreCase({
        current(document) {
          document.schemaVersion = version;
        },
      });
      const error = await rejectionOf(run(prepared, { apply: true, steps: oneStep(), baselineVersion: 1 }).promise);

      expect(error).toBeInstanceOf(Error);
      expect(stripBackticks(error.message)).toContain(text);
      expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
      expect(JSON.parse(await readFile(prepared.dataPath, 'utf8')).schemaVersion).toBe(version);
    },
    T,
  );
});
