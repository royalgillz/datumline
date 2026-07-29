// @vitest-environment node
// `npm run seed` as a command (data-platform design: Seed generator, inputs
// table): `node scripts/seed/generate.mjs` writes to GL_DATA_PATH by default
// and to `--out <path>` when given, with IAM's credential file beside the
// store file; `--seed <int>` and `--anchor <iso>` override the PRNG seed and
// the anchor, `--anchor now` ends the seeded history at the current instant,
// and `--master-only` writes master data and users with no activity.
//
// Each run is a child process started from the repository root with
// NODE_ENV=test and IAM's test session secret (seedChildEnv in
// tests/helpers/server/seed-runner.js).

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { PLAN_VERSION } from '../../../scripts/seed/plan.js';
import { ANCHOR_ISO, CLI_TIMEOUT_MS, runSeedCli, SEED_DEFAULT, WINDOW_MS } from '../../helpers/server/seed-runner.js';
import { makeTempStoreDir, snapshotDir, writeStoreFile } from '../../helpers/server/temp-store.js';

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const cleanups = [];
afterAll(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function freshDir() {
  const temp = await makeTempStoreDir({ prefix: 'groundline-seed-cli-' });
  cleanups.push(temp.cleanup);
  return temp;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

describe('node scripts/seed/generate.mjs', () => {
  // @spec DATA-SEED-005, DATA-SEED-003, DATA-SEED-004, DATA-SEED-006, DATA-SEED-009
  it('writes to --out with --seed 7 and --anchor, leaving GL_DATA_PATH untouched', async () => {
    const { dir } = await freshDir();
    const out = join(dir, 'x.json');
    const ignored = join(dir, 'ignored', 'data.json');

    const result = await runSeedCli(['--master-only', '--out', out, '--seed', '7', '--anchor', '2026-09-03T16:00:00Z'], { GL_DATA_PATH: ignored });

    expect(result.code, result.stderr).toBe(0);
    const document = await readJson(out);
    expect(document.meta.origin).toEqual({ kind: 'seed', seed: 7, anchorIso: '2026-09-03T16:00:00.000Z', planVersion: PLAN_VERSION });
    expect(document.evaluations).toEqual([]);
    expect(document.users).toHaveLength(6);
    expect(document.users.map((u) => u.createdAtIso)).toEqual(Array(6).fill('2026-06-04T16:00:00.000Z'));
    const credentials = await readJson(join(dir, 'credentials.json'));
    expect(credentials.credentials).toHaveLength(6);
    expect(existsSync(ignored)).toBe(false);
  }, CLI_TIMEOUT_MS);

  // @spec DATA-SEED-005, DATA-SEED-001, DATA-SEED-003, DATA-SEED-004
  it('writes to GL_DATA_PATH when no --out is given, with the default seed and anchor', async () => {
    const { dir, dataPath } = await freshDir();

    const result = await runSeedCli(['--master-only'], { GL_DATA_PATH: dataPath });

    expect(result.code, result.stderr).toBe(0);
    expect(await snapshotDir(dir)).toEqual(expect.arrayContaining(['credentials.json', 'data.json']));
    const document = await readJson(dataPath);
    expect(document.meta.origin).toEqual({ kind: 'seed', seed: SEED_DEFAULT, anchorIso: ANCHOR_ISO, planVersion: PLAN_VERSION });
  }, CLI_TIMEOUT_MS);

  // @spec DATA-SEED-004, DATA-SEED-009
  it('ends the seeded history at the current instant with --anchor now', async () => {
    const { dir } = await freshDir();
    const out = join(dir, 'data.json');
    const beforeMs = Date.now();

    const result = await runSeedCli(['--master-only', '--out', out, '--anchor', 'now']);

    const afterMs = Date.now();
    expect(result.code, result.stderr).toBe(0);
    const document = await readJson(out);
    const { anchorIso } = document.meta.origin;
    expect(anchorIso).toMatch(ISO_RE);
    expect(Date.parse(anchorIso)).toBeGreaterThanOrEqual(beforeMs - 60_000);
    expect(Date.parse(anchorIso)).toBeLessThanOrEqual(afterMs);
    const windowStartIso = new Date(Date.parse(anchorIso) - WINDOW_MS).toISOString();
    expect(document.users.map((u) => u.createdAtIso)).toEqual(Array(6).fill(windowStartIso));
  }, CLI_TIMEOUT_MS);

  // @spec DATA-SEED-007
  it('exits with a failure and leaves an existing store unchanged without --force', async () => {
    const { dir, dataPath } = await freshDir();
    await writeStoreFile(dataPath, '{"existing":true}');

    const result = await runSeedCli(['--master-only', '--out', dataPath]);

    expect(result.code).not.toBe(0);
    expect(await readFile(dataPath, 'utf8')).toBe('{"existing":true}');
    expect(await snapshotDir(dir)).toEqual(['data.json']);
  }, CLI_TIMEOUT_MS);
});
