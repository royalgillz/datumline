// @vitest-environment node
//
// What `npm run store:restore` writes (sub-slice 2h, area A7): the
// prerestore backup of the store file, the restored document with a new
// storeEpoch, every sequence at the larger of the restored and prerestore
// values, the backup's own idempotency records and one `store.restored`
// audit event; credentials.json is kept, never taken from a backup. After a
// restore, the next evaluation created through the real EVAL API continues
// the larger sequence.
//
// Expected behavior comes from
// docs/intent/data-platform/data-platform-design.md (Backups: the
// store:restore paragraph and its list "The restored document is written
// with"; backup names `data-<yyyymmddThhmmssZ>-<kind>.json`; Store Model,
// Document layout: `storeEpoch` changes whenever the file is replaced as a
// whole; ID Allocation: `EV-<lastNumber + 1>`; Audit Event Store: a system
// event has a null actor and `actorNameSnapshot` "System", `programCode`
// null for store events; Audit action codes: `<entity>.<verb_past>`; Module
// contracts, Actors: `jobName` null for `store.restored`) and
// docs/intent/identity-access/identity-access-design.md (Store restore: the
// credentials file is kept).
//
// The scenario is restore-fixtures.js prepareStandardRestore: A (the
// Operational Personnel account) active now and inactive in the backup, C
// (the QA Lead account) whose stored credentialState disagrees with the
// credentials file, D created after the backup, sequences 1000 in the
// backup and 1012 in the current store, and an IAM credential backup from
// the backup instant carrying other hashes.
//
// Assumption where no design fixes the detail: the `store.restored` event
// names its files and users somewhere in `details`; the tests read
// `details` as a whole rather than by key.
//
// Test data only. Vitest project 'server' (node environment).

import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { restoreStore } from '../../../scripts/store-restore.mjs';

import { expectActionEnvelope } from '../../helpers/server/assertions.js';
import {
  ACCOUNTS,
  AUDIT_ID_RE,
  BACKUP_NAME,
  captureLog,
  cleanupRestoreCases,
  CREDENTIAL_BACKUP_HASH,
  CURRENT_STORE_EPOCH,
  PRERESTORE_NAME,
  prepareRestoreCase,
  prepareStandardRestore,
  readJson,
  RESTORE_HOOK_TIMEOUT_MS,
  RESTORE_ISO,
  RESTORE_TEST_TIMEOUT_MS,
  seededUser,
  snapshotStoreDir,
  ULID_RE,
} from '../../helpers/server/restore-fixtures.js';
import { startSeededServer } from '../../helpers/server/seed-a3-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

let prepared;
let restored;
let credentialsAfter;
let after;

beforeAll(async () => {
  prepared = await prepareStandardRestore({ backupSequence: 1000, currentSequence: 1012 });
  const { log } = captureLog();
  await restoreStore({ file: prepared.backupPath, storeDir: prepared.storeDir, clock: createManualClock(RESTORE_ISO), log });
  restored = await readJson(prepared.dataPath);
  credentialsAfter = await readJson(prepared.credentialsPath);
  after = await snapshotStoreDir(prepared.dir);
}, RESTORE_HOOK_TIMEOUT_MS);

afterEach(async () => {
  await closeAllTestServers();
});

afterAll(async () => {
  await cleanupRestoreCases();
});

describe('the prerestore backup', () => {
  // @spec DATA-BACKUP-006
  it('writes backups/data-20261010T120000Z-prerestore.json holding exactly the bytes data.json had before the restore', () => {
    expect(PRERESTORE_NAME).toBe('data-20261010T120000Z-prerestore.json');
    expect(Object.keys(after.backups).sort()).toEqual(
      [...Object.keys(prepared.before.backups), PRERESTORE_NAME].sort(),
    );
    expect(after.backups[PRERESTORE_NAME]).toBe(prepared.before.data);
    expect(JSON.parse(after.backups[PRERESTORE_NAME]).meta.storeEpoch).toBe(CURRENT_STORE_EPOCH);
  });

  // @spec DATA-BACKUP-006
  it('leaves the backup it restored from and the other backups byte-unchanged', () => {
    for (const [name, text] of Object.entries(prepared.before.backups)) expect(after.backups[name]).toBe(text);
    expect(after.backups[BACKUP_NAME]).toBe(prepared.before.backups[BACKUP_NAME]);
  });

  // @spec DATA-BACKUP-006
  it('keeps credentials.json in place: every kept user has the hash it had before, never the credential backup\'s', () => {
    const beforeCredentials = JSON.parse(prepared.before.credentials);
    const keptIds = restored.users.map((u) => u.id);
    for (const userId of keptIds) {
      const was = beforeCredentials.credentials.find((c) => c.userId === userId);
      const now = credentialsAfter.credentials.find((c) => c.userId === userId);
      expect(now.passwordHash).toBe(was.passwordHash);
      expect(now.passwordSetAtIso).toBe(was.passwordSetAtIso);
      expect(now.passwordHash).not.toBe(CREDENTIAL_BACKUP_HASH);
    }
    expect(keptIds).toHaveLength(6);
  });
});

describe('the restored document', () => {
  // @spec DATA-BACKUP-013, DATA-STORE-004
  it('carries a new storeEpoch, different from the backup\'s and from the replaced store\'s', () => {
    const backupEpoch = prepared.backupDocument.meta.storeEpoch;
    expect(backupEpoch).not.toBe(CURRENT_STORE_EPOCH);
    expect(restored.meta.storeEpoch).toMatch(ULID_RE);
    expect(restored.meta.storeEpoch).not.toBe(backupEpoch);
    expect(restored.meta.storeEpoch).not.toBe(CURRENT_STORE_EPOCH);
  });

  // @spec DATA-BACKUP-014
  it('keeps the prerestore evaluation sequence 1012 when the backup holds 1000', () => {
    expect(prepared.backupDocument.sequences.evaluation.lastNumber).toBe(1000);
    expect(prepared.currentDocument.sequences.evaluation.lastNumber).toBe(1012);
    expect(restored.sequences.evaluation.lastNumber).toBe(1012);
  });

  // @spec DATA-BACKUP-015
  it('holds the backup\'s own idempotency records unchanged and none recorded after the backup', () => {
    expect(restored.idempotencyRecords).toEqual(prepared.backupDocument.idempotencyRecords);
    expect(restored.idempotencyRecords.map((r) => r.key)).toContain('restore-fixture-key-before-backup');
    expect(restored.idempotencyRecords.map((r) => r.key)).not.toContain('restore-fixture-key-after-backup');
    expect(restored.idempotencyRecords.find((r) => r.id === prepared.idempotency.current.id)).toBeUndefined();
  });

  // @spec DATA-BACKUP-016
  it('appends exactly one store.restored audit event after the backup\'s own events', () => {
    const backupEvents = prepared.backupDocument.auditEvents;
    expect(backupEvents.filter((e) => e.action === 'store.restored')).toEqual([]);
    expect(restored.auditEvents).toHaveLength(backupEvents.length + 1);
    expect(restored.auditEvents.slice(0, backupEvents.length)).toEqual(backupEvents);
    expect(restored.auditEvents.filter((e) => e.action === 'store.restored')).toHaveLength(1);
  });

  // @spec DATA-BACKUP-016
  it('records the event as the system: source system, null actor, "System", entity store, no program, at the restore instant', () => {
    const event = restored.auditEvents.at(-1);
    expect(event).toMatchObject({
      action: 'store.restored',
      source: 'system',
      actorUserId: null,
      actorRole: null,
      actorNameSnapshot: 'System',
      entityType: 'store',
      programCode: null,
      atIso: RESTORE_ISO,
    });
    expect(event.id).toMatch(AUDIT_ID_RE);
    expect(event.jobName ?? null).toBeNull();
  });

  // @spec DATA-BACKUP-016
  it('names the backup file and the prerestore backup by file name, with no directory', () => {
    const details = JSON.stringify(restored.auditEvents.at(-1).details);
    expect(details).toContain(BACKUP_NAME);
    expect(details).toContain(PRERESTORE_NAME);
    expect(details).not.toContain(basename(prepared.dir));
    expect(details).not.toContain('backups/');
    expect(details).not.toContain('backups\\\\');
  });

  // @spec DATA-BACKUP-016
  it('lists the users whose status or credentialState differ from the replaced store: A and C, and no unchanged account', () => {
    const details = JSON.stringify(restored.auditEvents.at(-1).details);
    expect(details).toContain(prepared.ids.a);
    expect(details).toContain(prepared.ids.c);
    for (const email of [ACCOUNTS.qas.email, ACCOUNTS.opsLead.email, ACCOUNTS.director.email]) {
      expect(details).not.toContain(seededUser(restored, email).id);
    }
  });
});

describe('the restored sequence when the backup is ahead', () => {
  // @spec DATA-BACKUP-014
  it(
    'keeps the backup\'s 1015 when the replaced store holds 1012',
    async () => {
      const ahead = await prepareStandardRestore({ backupSequence: 1015, currentSequence: 1012 });

      await restoreStore({ file: ahead.backupPath, storeDir: ahead.storeDir, clock: createManualClock(RESTORE_ISO), log: captureLog().log });

      const document = await readJson(ahead.dataPath);
      expect(document.sequences.evaluation.lastNumber).toBe(1015);
    },
    RESTORE_TEST_TIMEOUT_MS,
  );
});

describe('evaluation IDs after a restore', () => {
  // @spec DATA-ID-005
  it(
    'allocates EV-1013 to the next evaluation the QAS creates through POST /api/evaluations, never a number shown before the restore',
    async () => {
      expect(restored.sequences.evaluation.lastNumber).toBe(1012);
      const server = await startSeededServer({ document: restored, credentials: credentialsAfter }, { clockIso: '2026-10-13T14:00:00.000Z' });

      const session = await server.signInWith(ACCOUNTS.qas.email, ACCOUNTS.qas.password);
      expect(session.res.status).toBe(200);

      const res = await session.client.create('evaluations', { programCode: 'HAVEN', content: {} });
      expectActionEnvelope(res, { status: 201, primary: { id: 'EV-1013' } });
      expect(server.repo.get('evaluations', 'EV-1013')).toMatchObject({ id: 'EV-1013', status: 'draft' });
    },
    RESTORE_TEST_TIMEOUT_MS,
  );
});

describe('a store file that does not parse', () => {
  // The server names a backup by its bare file name when data.json is not
  // valid JSON (DATA-START-004: "run npm run store:restore -- <name>"); the
  // restore takes that name from backups/, keeps the unparsable bytes in the
  // prerestore backup and takes the sequences from the backup alone.
  // @spec DATA-BACKUP-006, DATA-BACKUP-014
  it(
    'restores from a bare backup name over an unparsable store file, keeping its bytes in the prerestore backup',
    async () => {
      const corrupt = await prepareRestoreCase({ sessionsFor: [] });
      await writeFile(corrupt.dataPath, '{ "schemaVersion": 1, ', 'utf8');

      const result = await restoreStore({ file: BACKUP_NAME, storeDir: corrupt.storeDir, clock: createManualClock(RESTORE_ISO), log: captureLog().log });

      const document = await readJson(corrupt.dataPath);
      expect(result.prerestoreBackup).toBe(PRERESTORE_NAME);
      expect((await snapshotStoreDir(corrupt.dir)).backups[PRERESTORE_NAME]).toBe('{ "schemaVersion": 1, ');
      expect(document.meta.storeEpoch).toBe(result.storeEpoch);
      expect(document.sequences).toEqual(corrupt.backupDocument.sequences);
      expect(document.auditEvents.at(-1).details).toMatchObject({ backupFile: BACKUP_NAME, prerestoreBackupFile: PRERESTORE_NAME });
    },
    RESTORE_TEST_TIMEOUT_MS,
  );
});
