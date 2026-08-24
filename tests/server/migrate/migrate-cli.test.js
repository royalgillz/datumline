// @vitest-environment node
//
// The `npm run store:migrate` command line (data-platform design: Store
// migration; Module Map > Scripts `scripts/store-migrate.mjs`; Decisions,
// "Loading `.env` in npm scripts").
//
// Expected behavior: package.json runs `node --env-file-if-exists=.env
// scripts/store-migrate.mjs`; the store directory comes from DL_DATA_PATH;
// the command accepts only `--apply` and exits 1 with a usage message for
// anything else; on an up-to-date store it exits 0 and changes nothing, with
// or without `--apply`.
//
// Test data only: the store is a synthetic seed. Vitest project 'server'.

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  cleanupRestoreCases,
  CLI_TIMEOUT_MS,
  prepareRestoreCase,
  snapshotStoreDir,
} from '../../helpers/server/restore-fixtures.js';
import { REPO_ROOT, seedChildEnv } from '../../helpers/server/seed-runner.js';

const MIGRATE_SCRIPT = join(REPO_ROOT, 'scripts', 'store-migrate.mjs');

function runMigrateCli(args, envOverrides = {}) {
  return new Promise((resolvePromise) => {
    execFile(
      process.execPath,
      [MIGRATE_SCRIPT, ...args],
      { cwd: REPO_ROOT, env: seedChildEnv(envOverrides), timeout: CLI_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolvePromise({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

afterAll(async () => {
  await cleanupRestoreCases();
});

describe('npm run store:migrate', () => {
  // @spec DATA-MIGRATE-005
  it('is the package script that runs the migrate script with .env, and refuses any argument but --apply', async () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['store:migrate']).toBe('node --env-file-if-exists=.env scripts/store-migrate.mjs');

    const prepared = await prepareRestoreCase();
    const result = await runMigrateCli(['--force'], { DL_DATA_PATH: prepared.dataPath });
    expect(result.code).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain('Usage: npm run store:migrate [-- --apply]');
    expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
  }, CLI_TIMEOUT_MS);

  // @spec DATA-MIGRATE-010
  it.each([[[]], [['--apply']]])(
    'with arguments %j exits 0 on an up-to-date store and changes nothing',
    async (args) => {
      const prepared = await prepareRestoreCase();
      const result = await runMigrateCli(args, { DL_DATA_PATH: prepared.dataPath });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('No migration is pending');
      expect(await snapshotStoreDir(prepared.dir)).toEqual(prepared.before);
    },
    CLI_TIMEOUT_MS,
  );
});
