// @vitest-environment node
// The seed generator's guards (data-platform design: Seed generator step 1;
// Single-writer guarantee across processes; Backups): it refuses to replace
// an existing store without --force, takes a `preseed` backup of the old
// file before replacing it with --force, and takes the store lockfile for
// the whole run, so a live server's lock refuses it with the operator
// message and nothing is written. The lock is held while the generator's
// final validation runs and released afterwards; a failed release after a
// failed run is one more log line and never replaces the run's own error.
//
// Module contracts this file relies on: runSeed and seedProbeComponent in
// tests/helpers/server/seed-runner.js (generate's `components` seam is the
// full assembly, as createServer takes it); backups named
// `data-<yyyymmddThhmmssZ>-<kind>.json` under `<store dir>/backups/`; the
// lockfile `<store dir>/data.json.lock` holding `{ pid, host, startedAtIso }`.

import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { masterSeed, runSeed, seedComponents, seedProbeComponent, SEED_HOOK_TIMEOUT_MS, SEED_TEST_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { listBackups, makeTempStoreDir, snapshotDir, writeLockFile, writeStoreFile } from '../../helpers/server/temp-store.js';

const LOCK_STARTED_ISO = '2026-10-10T09:00:00.000Z';

const cleanups = [];
afterAll(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function freshDir() {
  const temp = await makeTempStoreDir({ prefix: 'groundline-seed-guard-' });
  cleanups.push(temp.cleanup);
  return temp;
}

let master;
beforeAll(async () => {
  master = await masterSeed();
}, SEED_HOOK_TIMEOUT_MS);

describe('an existing store file', () => {
  // @spec DATA-SEED-007
  it('makes the generator refuse without --force, leaving the bytes unchanged and taking no backup', async () => {
    const { dir, dataPath } = await freshDir();
    await writeStoreFile(dataPath, master.text);
    const before = await readFile(dataPath);

    await expect(runSeed({ masterOnly: true, dir })).rejects.toThrow(Error);

    expect((await readFile(dataPath)).equals(before)).toBe(true);
    expect(await listBackups(dir)).toEqual([]);
    expect(await snapshotDir(dir)).toEqual(['data.json']);
  }, SEED_TEST_TIMEOUT_MS);

  // @spec DATA-BACKUP-004, DATA-SEED-007
  it('is copied to a preseed backup before --force replaces it, and the new store has a new storeEpoch', async () => {
    const { dir, dataPath } = await freshDir();
    await writeStoreFile(dataPath, master.text);
    const oldBytes = await readFile(dataPath);
    const oldEpoch = master.document.meta.storeEpoch;

    const run = await runSeed({ masterOnly: true, force: true, dir });

    const backups = await listBackups(dir);
    expect(backups.map((b) => b.kind)).toEqual(['preseed']);
    expect(backups[0].name).toMatch(/^data-\d{8}T\d{6}Z-preseed\.json$/);
    expect((await readFile(join(dir, 'backups', backups[0].name))).equals(oldBytes)).toBe(true);
    expect(typeof run.document.meta.storeEpoch).toBe('string');
    expect(run.document.meta.storeEpoch).not.toBe(oldEpoch);
  }, SEED_TEST_TIMEOUT_MS);
});

describe('the store lockfile', () => {
  // @spec DATA-SEED-008, DATA-LOCK-003
  it('held by a live process on this host refuses the run with the operator message and nothing is written', async () => {
    const { dir, lockPath } = await freshDir();
    await writeLockFile(lockPath, { pid: process.pid, host: hostname(), startedAtIso: LOCK_STARTED_ISO });
    const lockBefore = await readFile(lockPath, 'utf8');

    let error = null;
    try {
      await runSeed({ masterOnly: true, dir });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(`Stop the Groundline server (pid ${process.pid}, started ${LOCK_STARTED_ISO}) first, then run the command again.`);
    expect(await snapshotDir(dir)).toEqual(['data.json.lock']);
    expect(await readFile(lockPath, 'utf8')).toBe(lockBefore);
  }, SEED_TEST_TIMEOUT_MS);

  // @spec DATA-SEED-008, DATA-LOCK-003
  it('is held by the generator while its final validation runs and is gone after the run', async () => {
    const { dir, lockPath } = await freshDir();
    const probe = seedProbeComponent({
      onCheck: () => ({
        lockExists: existsSync(lockPath),
        lock: existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')) : null,
      }),
    });

    await runSeed({ masterOnly: true, dir, components: seedComponents({ extra: [probe] }) });

    expect(probe.observations.length).toBeGreaterThanOrEqual(1);
    const seen = probe.observations.at(-1);
    expect(seen.lockExists).toBe(true);
    expect(seen.lock.pid).toBe(process.pid);
    expect(seen.lock.host).toBe(hostname());
    expect(typeof seen.lock.startedAtIso).toBe('string');
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(join(dir, 'data.json'))).toBe(true);
  }, SEED_TEST_TIMEOUT_MS);

  // @spec DATA-LOCK-008
  it('a failed lock removal after a failed run keeps the original error and prints the lock failure as one more line', async () => {
    const { dir, lockPath } = await freshDir();
    const fs = createFaultyFs({ fail: { unlink: { code: 'EPERM', match: (path) => String(path) === lockPath } } });
    const lines = [];

    let error = null;
    try {
      await runSeed({ masterOnly: true, dir, fs, buildPlan: () => null, log: (line) => lines.push(String(line)) });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('buildPlan did not return a list of steps.');
    const lockLines = lines.filter((line) => line.includes(lockPath));
    expect(lockLines).toHaveLength(1);
    expect(lockLines[0]).toContain('EPERM');
  }, SEED_TEST_TIMEOUT_MS);

  // @spec DATA-LOCK-008
  it('a failed lock removal after a successful run fails the run with the lock failure', async () => {
    const { dir, lockPath } = await freshDir();
    const fs = createFaultyFs({ fail: { unlink: { code: 'EPERM', match: (path) => String(path) === lockPath } } });

    let error = null;
    try {
      await runSeed({ masterOnly: true, dir, fs, log: () => {} });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('EPERM');
    expect(error.message).toContain(lockPath);
    expect(existsSync(join(dir, 'data.json'))).toBe(true);
  }, SEED_TEST_TIMEOUT_MS);
});
