// @vitest-environment node
//
// The store schema version of slice 11 and the pre-switch refusal of an older
// store (sub-slice 11a, area A14; decision G274 of
// docs/research/slice11/decisions-11.md).
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Schema evolution
//     (until the switch, a change to the store shape bumps `schemaVersion` and
//     is absorbed by re-seeding with `npm run seed -- --force`; the server
//     never migrates at startup), Store Model (the `reportDefinitions`
//     collection, RPT), Backups (`store:restore` validates the backup with
//     every finding treated as blocking; the `preseed` backup before
//     `npm run seed -- --force` replaces a store);
//   - G274: CURRENT_SCHEMA_VERSION goes up by one with the reportDefinitions
//     collection; until the switch, an older store is refused at startup with
//     "Stop the server, then run `npm run seed -- --force`" (never the
//     `store:migrate` command, which does not exist before the switch), and
//     `store:restore` refuses an older-schema backup with the same text.
//
// The version-(n-1) fixture is the default master-only seed with
// `schemaVersion` set one lower and the `reportDefinitions` collection
// removed: the shape a store written before slice 11 has.
//
// Pre-flight marker: PREVIOUS_SCHEMA_VERSION is the value
// server/repo/migrations/index.js holds before this sub-slice (1, verified
// 2026-12-11); re-check it after slices 6 to 10 close.
//
// Final location: tests/server/repo/schema-version-reseed.test.js (imports
// below are relative to that location).
//
// Test data only: every store is a synthetic seed. Vitest project 'server'.

import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { emptyDocument } from '../../../server/repo/memory-store.js';
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from '../../../server/repo/migrations/index.js';
import { restoreStore } from '../../../scripts/store-restore.mjs';

import {
  captureLog,
  cleanupRestoreCases,
  prepareRestoreCase,
  RESTORE_ISO,
  RESTORE_TEST_TIMEOUT_MS,
  snapshotStoreDir,
  strictValidation,
} from '../../helpers/server/restore-fixtures.js';
import { startSeededServer } from '../../helpers/server/seed-a3-server.js';
import { masterSeed, runSeed, SEED_HOOK_TIMEOUT_MS, SEED_TEST_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const PREVIOUS_SCHEMA_VERSION = 1;
/** The pre-switch refusal text of G274, compared with backticks removed. */
const RESEED_TEXT = 'Stop the server, then run npm run seed -- --force';

const stripBackticks = (value) => (typeof value === 'string' ? value : JSON.stringify(value)).replaceAll('`', '');

/** A version-(n-1) store: the seed document with the older schemaVersion and no reportDefinitions. */
function olderStore(document) {
  const older = structuredClone(document);
  older.schemaVersion = CURRENT_SCHEMA_VERSION - 1;
  delete older.reportDefinitions;
  return older;
}

let seed;
const temps = [];

beforeAll(async () => {
  seed = await masterSeed();
}, SEED_HOOK_TIMEOUT_MS);

afterEach(async () => {
  await closeAllTestServers();
});

afterAll(async () => {
  await cleanupRestoreCases();
  while (temps.length > 0) await temps.pop()().catch(() => {});
});

describe('the slice-11 schema version', () => {
  // @spec DATA-MIGRATE-002
  it('bumps schemaVersion by one and ships no migration step before the switch', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(PREVIOUS_SCHEMA_VERSION + 1);
    expect(MIGRATIONS).toEqual([]);
    expect(emptyDocument({ storeEpoch: '00000000000000000000000000', nowIso: START_ISO }).schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  // @spec DATA-MIGRATE-002
  it('writes a fresh seed at the current schemaVersion with the reportDefinitions collection', () => {
    expect(seed.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(Array.isArray(seed.document.reportDefinitions)).toBe(true);
  });
});

describe('an older store before the switch', () => {
  // @spec DATA-MIGRATE-002
  it('is refused at startup with the re-seed command, never store:migrate, and left as it was', async () => {
    const older = olderStore(seed.document);
    const server = await startSeededServer({ document: older, credentials: seed.credentials });

    const health = (await server.api.get('/api/health')).body;
    expect(health.status).toBe('unavailable');
    expect(stripBackticks(health.reason)).toContain(RESEED_TEXT);
    expect(stripBackticks(health.reason)).not.toContain('store:migrate');

    const res = await server.api.get('/api/bootstrap');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('STORE_UNAVAILABLE');
    expect(stripBackticks(res.body.error.message)).toContain(RESEED_TEXT);

    const onDisk = JSON.parse(await readFile(server.dataPath, 'utf8'));
    expect(onDisk.schemaVersion).toBe(CURRENT_SCHEMA_VERSION - 1);
    expect(onDisk).not.toHaveProperty('reportDefinitions');
    expect(onDisk.migrations).toEqual(older.migrations);
  });

  // @spec DATA-MIGRATE-002
  it(
    'is refused by store:restore as a backup with the same re-seed text, with nothing changed',
    async () => {
      const prepared = await prepareRestoreCase({
        backup(document) {
          document.schemaVersion = CURRENT_SCHEMA_VERSION - 1;
          delete document.reportDefinitions;
        },
        sessionsFor: [],
      });
      expect(prepared.backupDocument.schemaVersion).toBe(CURRENT_SCHEMA_VERSION - 1);

      let error = null;
      try {
        await restoreStore({ file: prepared.backupPath, storeDir: prepared.storeDir, clock: createManualClock(RESTORE_ISO), log: captureLog().log });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      expect(stripBackticks(error.message)).toContain(RESEED_TEXT);
      expect(stripBackticks(error.message)).not.toContain('store:migrate');

      const after = await snapshotStoreDir(prepared.dir);
      expect(after.data).toBe(prepared.before.data);
      expect(after.credentials).toBe(prepared.before.credentials);
      expect(after.backups).toEqual(prepared.before.backups);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );

  // @spec DATA-MIGRATE-002
  it(
    'is absorbed by npm run seed -- --force: the new store is current and valid, and the older one is kept as a preseed backup',
    async () => {
      const temp = await makeTempStoreDir({ prefix: 'groundline-reseed-' });
      temps.push(temp.cleanup);
      const older = olderStore(seed.document);
      const olderText = `${JSON.stringify(older, null, 2)}\n`;
      await writeFile(join(temp.dir, 'data.json'), olderText, 'utf8');

      const run = await runSeed({ masterOnly: true, force: true, dir: temp.dir });

      expect(run.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(Array.isArray(run.document.reportDefinitions)).toBe(true);
      const { blocking } = await strictValidation(run.document, temp.dir);
      expect(blocking).toEqual([]);

      const preseed = (await readdir(join(temp.dir, 'backups'))).filter((name) => name.endsWith('-preseed.json'));
      expect(preseed).toHaveLength(1);
      expect(JSON.parse(await readFile(join(temp.dir, 'backups', preseed[0]), 'utf8')).schemaVersion).toBe(CURRENT_SCHEMA_VERSION - 1);
    },
    SEED_TEST_TIMEOUT_MS,
  );
});
