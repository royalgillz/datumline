// @vitest-environment node
//
// DATA's own jobs (sub-slice 2a, data-platform design: Background Job Runner
// job table; Repository and JSON Store: Backups, Idempotency; Module Map
// `server/jobs/platform-jobs.js`): `store.backup` and `idempotency.prune`.
//
// The job bodies are driven through the in-process server's runner
// (`server.runner.run(name, { kind: "manual" })`), so these tests do not
// depend on the shape of the `storeBackupJob` and `idempotencyPruneJob`
// exports. The cadence test turns scheduling on and drives time with Vitest
// fake timers (setTimeout and setInterval only; Date stays real) while moving
// the manual server clock in the same steps, so it holds whether the runner
// schedules with timers or by comparing the server clock.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - the server registers `store.backup` with everyMs = config.backupIntervalMin
//     minutes and `idempotency.prune` with everyMs = 60 minutes, and the
//     startTestServer config override `backupIntervalMin` reaches it;
//   - createServer sets no timer it must wait on during startup, so it starts
//     under fake timers;
//   - a backup's stamp comes from the server clock (Test seams "Clock").
// Test data only: no record holds PHI.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../server/config.js';

import {
  buildChangeRef,
  buildDocument,
  buildIdempotencyRecord,
  buildWidget,
  resetBuilderIds,
} from '../../helpers/server/record-builders.js';
import { listBackups, readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_MS } from '../../helpers/server/timings.js';

const MANUAL = Object.freeze({ kind: 'manual' });
const BACKUP = 'store.backup';
const PRUNE = 'idempotency.prune';
const HOUR_MS = 3_600_000;
const STUB_DATA_PATH = 'groundline-test-store/data.json';

function isoAt(ms) {
  return new Date(ms).toISOString();
}

async function statusOf(server, name) {
  return server.runner.status(name);
}

async function runsOf(server, name) {
  return (await statusOf(server, name))?.runs ?? 0;
}

async function intervalBackups(server) {
  return (await listBackups(server.dir)).filter((b) => b.kind === 'interval');
}

async function readBackup(server, name) {
  return JSON.parse(await readFile(join(server.backupsDir, name), 'utf8'));
}

/** Lets pending I/O callbacks and promise jobs run without using (possibly faked) timers. */
async function flushIo(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Polls with setImmediate until predicate holds, bounded in real time. */
async function settle(predicate, { timeoutMs = 3000, label = 'the condition' } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > until) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}.`);
    await flushIo(1);
  }
}

/**
 * Moves fake timers and the manual server clock forward together, in steps.
 * After each step it waits for any job run in progress to finish: a run does
 * real file I/O, and advancing fake time past the next interval while one is
 * still writing (as a loaded machine allows) would meet the overlap guard
 * (DATA-JOB-003) and skip a run that the cadence under test would make.
 */
async function advanceBoth(server, totalMs, stepMs = 5_000) {
  for (let done = 0; done < totalMs; done += stepMs) {
    const step = Math.min(stepMs, totalMs - done);
    server.clock.advance(step);
    await vi.advanceTimersByTimeAsync(step);
    await flushIo();
    await server.runner.idle();
  }
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  vi.useRealTimers();
  await closeAllTestServers();
});

describe('store.backup', () => {
  // @spec DATA-JOB-026
  it('reads GL_BACKUP_INTERVAL_MIN into config.backupIntervalMin, 10 by default', () => {
    expect(loadConfig({ GL_DATA_PATH: STUB_DATA_PATH }).backupIntervalMin).toBe(10);
    expect(loadConfig({ GL_DATA_PATH: STUB_DATA_PATH, GL_BACKUP_INTERVAL_MIN: '3' }).backupIntervalMin).toBe(3);
  });

  // @spec DATA-JOB-026, DATA-JOB-008
  it('writes an interval backup only when a commit has occurred since the newest backup', async () => {
    // A 1-minute interval, so the newest backup is older than the interval at
    // each two-minute step (DATA-BACKUP-003: an interval backup also needs the
    // newest backup to be older than GL_BACKUP_INTERVAL_MIN).
    // Commits made while the newest backup is younger than the interval get no
    // backup from the commit itself (DATA-BACKUP-003), so each run below shows
    // what the job alone writes.
    const server = await startTestServer({ config: { backupIntervalMin: 1 } });
    const atStart = await listBackups(server.dir);
    expect(atStart.map((b) => b.kind)).toContain('startup');

    // No commit since the startup backup: the run writes nothing.
    server.clock.advance(60_000);
    await server.runner.run(BACKUP, MANUAL);
    expect(await intervalBackups(server)).toHaveLength(0);
    expect(await listBackups(server.dir)).toEqual(atStart);

    // A commit when the newest backup is a minute old gets its interval backup
    // from the commit (DATA-BACKUP-003); a run right after it writes nothing,
    // because no commit has occurred since that backup.
    const created = await server.api.create('widgets', { code: 'BKP1', name: 'Backed up widget' });
    expect(created.status).toBe(201);
    await settle(async () => (await intervalBackups(server)).length === 1, { label: 'the commit backup' });
    expect((await intervalBackups(server))[0].stampIso).toBe('2026-10-05T14:01:00.000Z');
    await server.runner.run(BACKUP, MANUAL);
    expect(await intervalBackups(server)).toHaveLength(1);

    // A commit inside the interval, then a run once the interval has passed:
    // the run writes the interval backup, a copy of the committed file.
    server.clock.advance(30_000);
    const inside = await server.api.create('widgets', { code: 'BKP2', name: 'Second backed up widget' });
    expect(inside.status).toBe(201);
    await flushIo(5);
    expect(await intervalBackups(server)).toHaveLength(1);
    server.clock.advance(30_000);
    await server.runner.run(BACKUP, MANUAL);
    const first = await intervalBackups(server);
    expect(first).toHaveLength(2);
    expect(first[1].stampIso).toBe('2026-10-05T14:02:00.000Z');
    const committed = await readStoreFile(server.dataPath);
    expect(await readBackup(server, first[1].name)).toEqual(committed);
    expect(committed.widgets.map((w) => w.id)).toContain(inside.body.data.id);

    // Another commit inside the interval of the newest backup: the next run
    // after the interval writes another interval backup.
    server.clock.advance(30_000);
    const third = await server.api.create('widgets', { code: 'BKP3', name: 'Third backed up widget' });
    expect(third.status).toBe(201);
    await flushIo(5);
    expect(await intervalBackups(server)).toHaveLength(2);
    server.clock.advance(30_000);
    await server.runner.run(BACKUP, MANUAL);
    const all = await intervalBackups(server);
    expect(all).toHaveLength(3);
    expect(all[2].stampIso).toBe('2026-10-05T14:03:00.000Z');
    expect(await readBackup(server, all[2].name)).toEqual(await readStoreFile(server.dataPath));

    // No further commit: the next run writes nothing.
    server.clock.advance(60_000);
    await server.runner.run(BACKUP, MANUAL);
    expect(await intervalBackups(server)).toHaveLength(3);
  });
});

describe('idempotency.prune', () => {
  // @spec DATA-JOB-027, DATA-JOB-028, DATA-JOB-008, DATA-IDEM-015
  it('removes idempotency records older than 24 h and keeps the rest, committing only when it removed something', async () => {
    const [w1, w2, w3] = [buildWidget(), buildWidget(), buildWidget()];
    const old = buildIdempotencyRecord({
      primary: buildChangeRef({ id: w1.id }),
      createdAtIso: isoAt(START_MS - 25 * HOUR_MS),
    });
    const recent = buildIdempotencyRecord({
      primary: buildChangeRef({ id: w2.id }),
      createdAtIso: isoAt(START_MS - 23 * HOUR_MS),
    });
    const fresh = buildIdempotencyRecord({
      primary: buildChangeRef({ id: w3.id }),
      createdAtIso: isoAt(START_MS - 60_000),
    });
    const server = await startTestServer({
      store: buildDocument({ widgets: [w1, w2, w3], idempotencyRecords: [old, recent, fresh] }),
    });
    const rev0 = await server.repo.storeRev();

    await server.runner.run(PRUNE, MANUAL);
    let stored = await readStoreFile(server.dataPath);
    expect(stored.idempotencyRecords.map((r) => r.id)).toEqual([recent.id, fresh.id]);
    expect((await statusOf(server, PRUNE)).lastOutcome).toBe('changed');
    expect(await server.repo.storeRev()).toBe(rev0 + 1);

    // Nothing older than 24 h left: the run commits nothing.
    await server.runner.run(PRUNE, MANUAL);
    expect((await statusOf(server, PRUNE)).lastOutcome).toBe('ok');
    expect(await server.repo.storeRev()).toBe(rev0 + 1);

    // Two hours later the 23 h record is 25 h old and goes too.
    server.clock.advance(2 * HOUR_MS);
    await server.runner.run(PRUNE, MANUAL);
    stored = await readStoreFile(server.dataPath);
    expect(stored.idempotencyRecords.map((r) => r.id)).toEqual([fresh.id]);
    expect(stored.widgets).toHaveLength(3);
  });
});

describe('cadence', () => {
  // @spec DATA-JOB-026, DATA-JOB-027
  it('schedules store.backup every GL_BACKUP_INTERVAL_MIN minutes and idempotency.prune every 60 minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const server = await startTestServer({ config: { jobsEnabled: true, backupIntervalMin: 3 } });
    try {
      // Startup catch-up: one run each.
      await settle(async () => (await runsOf(server, BACKUP)) >= 1 && (await runsOf(server, PRUNE)) >= 1, {
        label: 'the catch-up runs',
      });
      expect(await runsOf(server, BACKUP)).toBe(1);
      expect(await runsOf(server, PRUNE)).toBe(1);

      // store.backup: not before 3 minutes, then once at 3 minutes.
      await advanceBoth(server, 175_000);
      await flushIo(10);
      expect(await runsOf(server, BACKUP)).toBe(1);
      await advanceBoth(server, 5_000);
      await settle(async () => (await runsOf(server, BACKUP)) === 2, { label: 'the 3-minute store.backup run' });

      // idempotency.prune: not before 60 minutes, then once at 60 minutes.
      await advanceBoth(server, 3_595_000 - 180_000);
      await flushIo(10);
      expect(await runsOf(server, PRUNE)).toBe(1);
      await advanceBoth(server, 5_000);
      await settle(async () => (await runsOf(server, PRUNE)) === 2, { label: 'the 60-minute idempotency.prune run' });

      // Over 60 minutes store.backup ran about every 3 minutes (20 intervals).
      const backupRuns = await runsOf(server, BACKUP);
      expect(backupRuns).toBeGreaterThanOrEqual(1 + 18);
      expect(backupRuns).toBeLessThanOrEqual(1 + 20);
    } finally {
      vi.useRealTimers();
    }
  });
});
