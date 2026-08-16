// @vitest-environment node
// Seed tests (sub-slice 2h, area A5): determinism of the seed generator, the
// simulated clock as its only source of time, and the store epoch
// (data-platform design, Starting Data: Archive and Seed > Seed generator,
// Determinism; Store Model > Document layout).
//
//   - The same seed, anchor, planVersion and code produce a data.json that is
//     byte-identical except for meta.storeEpoch (compared as sha256 with the
//     epoch replaced by a fixed token) and a byte-identical credentials.json.
//   - Every seed writes a fresh storeEpoch ULID from the real clock and system
//     randomness: two runs give two epochs, and an epoch's time part lies
//     between the real clock readings around its run, never in the simulated
//     window (2026-07-09T16:00Z to the anchor 2026-10-08T16:00Z), which ends
//     before any real run of this suite.
//   - Every recorded instant comes from the simulated clock, so it lies in
//     that window (scheduled deadlines and the encounter instant follow the
//     rules in seed-a5-determinism.js).
//
// Stores: fullSeed() (the cached default full store) and one fresh full run
// with the same options; master-only runs with seed 7 and the default seed;
// a master-only reseed with --force over an existing store.
//
// The restore half of DATA-STORE-004 is DATA-BACKUP-013, tested with
// store:restore in area A7.
//
// Test data only: the seeded stores are synthetic.

import { readFile, stat } from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ulidTimeOf } from '../../helpers/server/seeded-random.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import {
  ANCHOR_ISO,
  SEED_DEFAULT,
  SEED_HOOK_TIMEOUT_MS,
  SEED_TEST_TIMEOUT_MS,
  WINDOW_START_ISO,
  fullSeed,
} from '../../helpers/server/seed-runner.js';
import {
  BARE_ULID_RE,
  epochFreeSha256,
  instantViolations,
  sha256Hex,
  timedSeed,
} from '../../helpers/server/seed-a5-determinism.js';

const ANCHOR_MS = Date.parse(ANCHOR_ISO);
const WINDOW = Object.freeze({ startIso: WINDOW_START_ISO, endIso: ANCHOR_ISO });

/** Slack for a file system's modification-time granularity (FAT keeps 2 s). */
const MTIME_SLACK_MS = 2000;

const cleanups = [];

afterAll(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
}, SEED_HOOK_TIMEOUT_MS);

describe('full seed: the same seed, anchor, planVersion and code twice', () => {
  let cached;
  let fresh;

  beforeAll(async () => {
    cached = await fullSeed();
    fresh = await timedSeed({});
    cleanups.push(fresh.cleanup);
  }, 2 * SEED_HOOK_TIMEOUT_MS);

  // @spec DATA-SEED-029, DATA-BUILD-015
  it('writes data.json files with equal sha256 once meta.storeEpoch is replaced by a fixed token', () => {
    const cachedEpoch = cached.document.meta.storeEpoch;
    const freshEpoch = fresh.document.meta.storeEpoch;
    expect(cached.text.includes(cachedEpoch)).toBe(true);
    expect(fresh.text.includes(freshEpoch)).toBe(true);
    expect(fresh.document.meta.origin).toEqual(cached.document.meta.origin);
    expect(fresh.document.meta.origin).toMatchObject({ kind: 'seed', seed: SEED_DEFAULT });
    expect(Date.parse(fresh.document.meta.origin.anchorIso)).toBe(ANCHOR_MS);
    expect(fresh.text.length).toBe(cached.text.length);
    expect(epochFreeSha256(fresh.text, freshEpoch)).toBe(epochFreeSha256(cached.text, cachedEpoch));
  });

  // @spec DATA-SEED-029, DATA-BUILD-015
  it('writes byte-identical credentials.json files', () => {
    expect(fresh.credentialsText.length).toBeGreaterThan(0);
    expect(sha256Hex(fresh.credentialsText)).toBe(sha256Hex(cached.credentialsText));
    expect(fresh.credentialsText === cached.credentialsText).toBe(true);
  });

  // @spec DATA-SEED-028, DATA-STORE-004
  it('gives each run its own storeEpoch, a bare 26-character ULID', () => {
    const cachedEpoch = cached.document.meta.storeEpoch;
    const freshEpoch = fresh.document.meta.storeEpoch;
    expect(cachedEpoch).toMatch(BARE_ULID_RE);
    expect(freshEpoch).toMatch(BARE_ULID_RE);
    expect(freshEpoch).not.toBe(cachedEpoch);
  });

  // @spec DATA-SEED-028, DATA-STORE-004
  it('takes the fresh storeEpoch time from the real clock during the run, after the simulated window', () => {
    const epochMs = ulidTimeOf(fresh.document.meta.storeEpoch);
    expect(epochMs).toBeGreaterThanOrEqual(fresh.realBeforeMs);
    expect(epochMs).toBeLessThanOrEqual(fresh.realAfterMs);
    expect(epochMs).toBeGreaterThan(ANCHOR_MS);
    // The simulated clock wrote meta.createdAtIso; the epoch is not from it.
    expect(epochMs).not.toBe(Date.parse(fresh.document.meta.createdAtIso));
    expect(epochMs).not.toBe(Date.parse(fresh.document.meta.lastCommitAtIso));
  });

  // @spec DATA-SEED-028
  it('took the cached store\'s storeEpoch time from the real clock before its file was written', async () => {
    const epochMs = ulidTimeOf(cached.document.meta.storeEpoch);
    const { mtimeMs } = await stat(cached.dataPath);
    expect(epochMs).toBeGreaterThan(ANCHOR_MS);
    expect(epochMs).toBeLessThanOrEqual(mtimeMs + MTIME_SLACK_MS);
    expect(epochMs).toBeLessThanOrEqual(fresh.realBeforeMs);
  });

  // @spec DATA-SEED-027
  it('keeps every instant of data.json inside the simulated window from 2026-07-09T16:00Z to the anchor', () => {
    const { checked, recorded, violations } = instantViolations(fresh.document, WINDOW);
    expect(violations).toEqual([]);
    expect(checked).toBeGreaterThan(1000);
    expect(recorded).toBeGreaterThan(1000);
    expect(Date.parse(fresh.document.meta.createdAtIso)).toBeGreaterThanOrEqual(Date.parse(WINDOW_START_ISO));
    expect(Date.parse(fresh.document.meta.lastCommitAtIso)).toBeLessThanOrEqual(ANCHOR_MS);
  });

  // @spec DATA-SEED-027
  it('keeps every instant of credentials.json inside the simulated window', () => {
    const { checked, violations } = instantViolations(JSON.parse(fresh.credentialsText), WINDOW);
    expect(violations).toEqual([]);
    // One passwordSetAtIso per seeded account (six test accounts).
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  // @spec DATA-SEED-027
  it('records audit event times from the simulated clock, the last one no later than the anchor', () => {
    const events = fresh.document.auditEvents;
    expect(events.length).toBeGreaterThan(100);
    const times = events.map((event) => Date.parse(event.atIso));
    for (const ms of times) {
      expect(ms).toBeGreaterThanOrEqual(Date.parse(WINDOW_START_ISO));
      expect(ms).toBeLessThanOrEqual(ANCHOR_MS);
    }
    // Real-clock times would lie after the anchor; none does.
    expect(times.filter((ms) => ms > ANCHOR_MS)).toEqual([]);
  });
});

describe('master-only seeds: the PRNG seed decides the content, never the epoch', () => {
  let seven;
  let standardA;
  let standardB;

  beforeAll(async () => {
    seven = await timedSeed({ masterOnly: true, seed: 7 });
    cleanups.push(seven.cleanup);
    standardA = await timedSeed({ masterOnly: true });
    cleanups.push(standardA.cleanup);
    standardB = await timedSeed({ masterOnly: true, seed: SEED_DEFAULT });
    cleanups.push(standardB.cleanup);
  }, 3 * SEED_TEST_TIMEOUT_MS);

  // No seed and seed 20261008 give the same content, so the default seed is 20261008.
  // @spec DATA-SEED-029, DATA-SEED-003
  it('gives equal epoch-free hashes for the same seed twice', () => {
    expect(epochFreeSha256(standardB.text, standardB.document.meta.storeEpoch)).toBe(
      epochFreeSha256(standardA.text, standardA.document.meta.storeEpoch),
    );
    expect(sha256Hex(standardB.credentialsText)).toBe(sha256Hex(standardA.credentialsText));
  });

  // @spec DATA-SEED-026, DATA-SEED-029
  it('gives a different epoch-free hash for seed 7 than for the default seed', () => {
    expect(seven.document.meta.origin).toMatchObject({ kind: 'seed', seed: 7 });
    expect(standardA.document.meta.origin).toMatchObject({ kind: 'seed', seed: SEED_DEFAULT });
    expect(epochFreeSha256(seven.text, seven.document.meta.storeEpoch)).not.toBe(
      epochFreeSha256(standardA.text, standardA.document.meta.storeEpoch),
    );
  });

  // Without meta, the seed-7 content still differs: the seed reaches the PRNG, not only meta.origin.
  // @spec DATA-SEED-003, DATA-SEED-026
  it('draws different content from the PRNG for seed 7 than for the default seed', () => {
    const { meta: sevenMeta, ...sevenContent } = seven.document;
    const { meta: standardMeta, ...standardContent } = standardA.document;
    expect(sevenMeta.origin.seed).toBe(7);
    expect(standardMeta.origin.seed).toBe(SEED_DEFAULT);
    expect(sevenContent).not.toEqual(standardContent);
    const names = (document) => document.careNavigators.map((cn) => cn.name);
    expect(names(seven.document)).not.toEqual(names(standardA.document));
    expect(seven.document.users.map((user) => user.id)).not.toEqual(standardA.document.users.map((user) => user.id));
  });

  // @spec DATA-SEED-028, DATA-STORE-004
  it('gives three runs three different storeEpochs, each from the real clock during its own run', () => {
    const runs = [seven, standardA, standardB];
    const epochs = runs.map((run) => run.document.meta.storeEpoch);
    for (const epoch of epochs) expect(epoch).toMatch(BARE_ULID_RE);
    expect(new Set(epochs).size).toBe(3);
    // Two runs on the same seed draw different random parts: system randomness, not the PRNG.
    expect(standardA.document.meta.storeEpoch.slice(10)).not.toBe(standardB.document.meta.storeEpoch.slice(10));
    expect(seven.document.meta.storeEpoch.slice(10)).not.toBe(standardA.document.meta.storeEpoch.slice(10));
    for (const run of runs) {
      const epochMs = ulidTimeOf(run.document.meta.storeEpoch);
      expect(epochMs).toBeGreaterThanOrEqual(run.realBeforeMs);
      expect(epochMs).toBeLessThanOrEqual(run.realAfterMs);
      expect(epochMs).toBeGreaterThan(ANCHOR_MS);
    }
  });

  // @spec DATA-SEED-027
  it('keeps every instant of the master-only store and its credentials inside the simulated window', () => {
    for (const run of [seven, standardA]) {
      const store = instantViolations(run.document, WINDOW);
      expect(store.violations).toEqual([]);
      expect(store.recorded).toBeGreaterThan(20);
      const credentials = instantViolations(JSON.parse(run.credentialsText), WINDOW);
      expect(credentials.violations).toEqual([]);
    }
  });
});

describe('reseeding over an existing store with --force', () => {
  // @spec DATA-STORE-004, DATA-SEED-028
  it(
    'writes a new storeEpoch that differs from the replaced store\'s',
    async () => {
      const temp = await makeTempStoreDir({ prefix: 'groundline-seed-a5-' });
      cleanups.push(temp.cleanup);
      const first = await timedSeed({ masterOnly: true, dir: temp.dir });
      const firstEpoch = first.document.meta.storeEpoch;
      const second = await timedSeed({ masterOnly: true, dir: temp.dir, force: true });
      const secondEpoch = second.document.meta.storeEpoch;

      expect(secondEpoch).toMatch(BARE_ULID_RE);
      expect(secondEpoch).not.toBe(firstEpoch);
      const onDisk = JSON.parse(await readFile(second.dataPath, 'utf8'));
      expect(onDisk.meta.storeEpoch).toBe(secondEpoch);
      const epochMs = ulidTimeOf(secondEpoch);
      expect(epochMs).toBeGreaterThanOrEqual(second.realBeforeMs);
      expect(epochMs).toBeLessThanOrEqual(second.realAfterMs);
      // Same seed and anchor: the content is unchanged apart from the epoch.
      expect(epochFreeSha256(second.text, secondEpoch)).toBe(epochFreeSha256(first.text, firstEpoch));
    },
    2 * SEED_TEST_TIMEOUT_MS,
  );
});
