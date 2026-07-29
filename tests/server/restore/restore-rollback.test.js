// @vitest-environment node
//
// `npm run store:restore` when the reconciled credentials file cannot be
// written after the restored store file was (sub-slice 2h, area A7, U10):
// the prerestore backup goes back over the store file, credentials.json is
// left as it was, and the restore fails naming both files.
//
// Expected behavior comes from
// docs/intent/data-platform/data-platform-design.md (Backups: "The
// credentials file is written atomically after the store file. If that write
// fails, the script writes the prerestore backup back over the store file,
// leaves credentials.json as it was, and stops with an error naming both
// files"; Writer queue and commit step 5: the atomic write is temp file,
// fsync, rename) and docs/intent/identity-access/identity-access-design.md
// (Store restore: DATA writes the restored store file first and the
// reconciled credentials file atomically after it). Decision U10
// (docs/research/design-pass-a.md).
//
// The faulty fs adapter (tests/helpers/server/faulty-fs.js) fails the rename
// of `credentials.json.tmp-<pid>` onto credentials.json with ENOSPC, a code
// the atomic writer never retries.
//
// Test data only. Vitest project 'server' (node environment).

import { basename } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { restoreStore } from '../../../scripts/store-restore.mjs';

import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import {
  captureLog,
  cleanupRestoreCases,
  PRERESTORE_NAME,
  prepareStandardRestore,
  RESTORE_HOOK_TIMEOUT_MS,
  RESTORE_ISO,
  snapshotStoreDir,
} from '../../helpers/server/restore-fixtures.js';

const isCredentialsTemp = (path) => typeof path === 'string' && basename(path).startsWith('credentials.json.tmp-');

let prepared;
let fs;
let error;
let after;

beforeAll(async () => {
  prepared = await prepareStandardRestore();
  fs = createFaultyFs({ fail: { rename: { code: 'ENOSPC', match: isCredentialsTemp, times: 1 } } });
  error = await restoreStore({
    file: prepared.backupPath,
    storeDir: prepared.storeDir,
    fs,
    clock: createManualClock(RESTORE_ISO),
    log: captureLog().log,
  }).then(
    () => null,
    (e) => e,
  );
  after = await snapshotStoreDir(prepared.dir);
}, RESTORE_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await cleanupRestoreCases();
});

describe('a failed credentials write after the store file was written', () => {
  // @spec DATA-BACKUP-021
  it('failed exactly the rename onto credentials.json, after the restored store file was renamed into place', () => {
    expect(fs.failures).toBe(1);
    const renames = fs.calls.filter((c) => c.op === 'rename');
    const failed = renames.filter((c) => c.failed === 'ENOSPC');
    expect(failed).toHaveLength(1);
    expect(basename(failed[0].to)).toBe('credentials.json');
    const storeWrite = renames.findIndex((c) => basename(c.to ?? '') === 'data.json' && !c.failed);
    expect(storeWrite).toBeGreaterThanOrEqual(0);
    expect(storeWrite).toBeLessThan(renames.indexOf(failed[0]));
  });

  // @spec DATA-BACKUP-021
  it('rejects with an error naming data.json and credentials.json', () => {
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('data.json');
    expect(error.message).toContain('credentials.json');
  });

  // @spec DATA-BACKUP-021
  it('writes the prerestore backup back over data.json, so the store holds the bytes it had before the restore', () => {
    expect(after.backups[PRERESTORE_NAME]).toBe(prepared.before.data);
    expect(after.data).toBe(after.backups[PRERESTORE_NAME]);
    expect(after.data).toBe(prepared.before.data);
  });

  // @spec DATA-BACKUP-021
  it('leaves credentials.json byte-unchanged', () => {
    expect(after.credentials).toBe(prepared.before.credentials);
  });
});
