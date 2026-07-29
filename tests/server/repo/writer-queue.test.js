// @vitest-environment node
// Writer queue and commit: one FIFO writer for requests and jobs, each commit
// on disk before the next transaction starts, the 10 s wait limit, failed
// writes that leave the committed state untouched, change events only after a
// durable write, integrity violations in health, transaction participants,
// and the single Node process.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - createWriterQueue(...).enqueue(job) calls job() when the writer is free
//     and resolves to its result; a job removed after the wait limit rejects
//     with the repository's StoreBusy error;
//   - repo.transact rejects with StoreWriteFailed when the file write fails;
//   - runner.run(name, trigger) takes the trigger context { kind: 'manual' };
//   - GET /api/admin/health returns the panel either bare or under `data`.

import cluster from 'node:cluster';
import { existsSync } from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { StoreBusy, StoreWriteFailed } from '../../../server/repo/repository.js';
import { createWriterQueue } from '../../../server/repo/writer-queue.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { TEST_PROGRAM_CODE, TEST_STORE_EPOCH } from '../../helpers/server/record-builders.js';
import { readStoreFile, readStoreText, snapshotDir } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { DESIGN_TIMINGS, TEST_TIMINGS } from '../../helpers/server/timings.js';

const SYSTEM = Object.freeze({ actor: { system: true, jobName: null }, source: 'system', requestId: null });
const TMP_NAME = `data.json.tmp-${process.pid}`;
const MANUAL = Object.freeze({ kind: 'manual' });

afterEach(async () => {
  vi.useRealTimers();
  await closeAllTestServers();
});

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(predicate, timeoutMs = 2000) {
  const until = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > until) throw new Error(`Condition not met in ${timeoutMs} ms.`);
    await delay(5);
  }
}

function isStoreTmp(path) {
  return typeof path === 'string' && basename(path) === TMP_NAME;
}

function failNextStoreRename(fs, code = 'ENOSPC') {
  fs.setFail('rename', { code, times: 1, match: isStoreTmp });
}

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject.');
}

function insertGadget(repo, name, out = {}) {
  return repo
    .transact(async (tx) => {
      out.id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: out.id, name, widgetId: null });
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: out.id, programCode: null, details: {} });
    }, SYSTEM)
    .then(() => out.id);
}

function insertEvaluation(repo, out = {}) {
  return repo
    .transact(async (tx) => {
      out.id = await tx.allocateId('evaluation');
      await tx.insert('evaluations', { id: out.id, status: 'draft', programCode: TEST_PROGRAM_CODE });
      await tx.appendAudit({ action: 'evaluation.created', entityType: 'evaluation', entityId: out.id, programCode: TEST_PROGRAM_CODE, details: {} });
    }, SYSTEM)
    .then(() => out.id);
}

/** Holds the writer until the returned release() is called. */
async function holdWriter(repo) {
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let holding = false;
  const done = repo.transact(async () => {
    holding = true;
    await gate;
  }, SYSTEM);
  await waitUntil(() => holding);
  return { release, done };
}

async function gadgetIdsOnDisk(dataPath) {
  return (await readStoreFile(dataPath)).gadgets.map((g) => g.id);
}

async function adminHealth(server) {
  const res = await server.api.get('/api/admin/health');
  expect(res.status).toBe(200);
  return res.body?.data ?? res.body;
}

async function publicHealth(server) {
  const res = await server.api.get('/api/health');
  return res.body;
}

describe('createWriterQueue', () => {
  // @spec DATA-WRITE-003
  it('runs jobs one at a time in the order they were enqueued', async () => {
    const queue = createWriterQueue({ waitLimitMs: 2000 });
    const log = [];
    let active = 0;
    let maxActive = 0;
    const jobs = [1, 2, 3, 4, 5].map((n) =>
      queue.enqueue(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        log.push(`start ${n}`);
        await delay(n % 2 === 0 ? 2 : 10);
        log.push(`end ${n}`);
        active -= 1;
        return n * 10;
      }),
    );
    expect(await Promise.all(jobs)).toEqual([10, 20, 30, 40, 50]);
    expect(maxActive).toBe(1);
    expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3', 'start 4', 'end 4', 'start 5', 'end 5']);
  });

  // @spec DATA-WRITE-003
  it('keeps serving the queue after a job throws', async () => {
    const queue = createWriterQueue({ waitLimitMs: 2000 });
    const failing = queue.enqueue(async () => {
      throw new Error('Handler failed on purpose.');
    });
    const next = queue.enqueue(async () => 'ran');
    await expect(failing).rejects.toThrow('Handler failed on purpose.');
    expect(await next).toBe('ran');
  });

  // @spec DATA-WRITE-005
  it('removes a job that waited longer than the limit so it never runs, and keeps FIFO for the rest', async () => {
    const queue = createWriterQueue({ waitLimitMs: 50 });
    let releaseBlocker;
    const blocker = queue.enqueue(
      () =>
        new Promise((r) => {
          releaseBlocker = r;
        }),
    );
    const removedJob = vi.fn(async () => 'should not run');
    const startedAt = performance.now();
    const removed = queue.enqueue(removedJob);
    const removedError = await rejectionOf(removed);
    const waited = performance.now() - startedAt;

    expect(removedError).toBeInstanceOf(StoreBusy);
    expect(waited).toBeGreaterThanOrEqual(48);
    expect(removedJob).not.toHaveBeenCalled();

    const order = [];
    const later = queue.enqueue(async () => {
      order.push('later');
      return 'later';
    });
    releaseBlocker('blocker');
    expect(await blocker).toBe('blocker');
    expect(await later).toBe('later');
    await delay(100);
    expect(removedJob).not.toHaveBeenCalled();
    expect(order).toEqual(['later']);
  });

  // @spec DATA-WRITE-005
  it('removes a waiting job only after more than 10 s at the designed limit', async () => {
    vi.useFakeTimers();
    const queue = createWriterQueue({ waitLimitMs: DESIGN_TIMINGS.writerWaitLimitMs });
    let releaseBlocker;
    const blocker = queue.enqueue(
      () =>
        new Promise((r) => {
          releaseBlocker = r;
        }),
    );
    const waitingJob = vi.fn(async () => 'should not run');
    let outcome = null;
    queue.enqueue(waitingJob).then(
      () => {
        outcome = 'resolved';
      },
      (error) => {
        outcome = error;
      },
    );

    await vi.advanceTimersByTimeAsync(9999);
    expect(outcome).toBeNull();
    await vi.advanceTimersByTimeAsync(2);
    expect(outcome).toBeInstanceOf(StoreBusy);

    releaseBlocker();
    await blocker;
    await vi.advanceTimersByTimeAsync(10);
    expect(waitingJob).not.toHaveBeenCalled();
  });
});

describe('transactions through the writer', () => {
  // @spec DATA-WRITE-003
  it('runs concurrent transactions one at a time in arrival order', async () => {
    // The fourth transaction waits for three disk writes; a generous wait
    // limit keeps the arrival-order check independent of machine load.
    const server = await startTestServer({ timings: { ...TEST_TIMINGS, writerWaitLimitMs: 10_000 } });
    let active = 0;
    let maxActive = 0;
    const starts = [];
    const runs = [1, 2, 3, 4].map((n) =>
      server.repo.transact(async (tx) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        starts.push(n);
        await delay(5);
        const id = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id, name: `Gadget ${n}`, widgetId: null });
        await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
        active -= 1;
      }, SYSTEM),
    );
    const rev0 = server.repo.storeRev();
    await Promise.all(runs);
    expect(maxActive).toBe(1);
    expect(starts).toEqual([1, 2, 3, 4]);
    expect(server.repo.storeRev()).toBe(rev0 + 4);
    expect((await readStoreFile(server.dataPath)).gadgets.map((g) => g.name)).toEqual(['Gadget 1', 'Gadget 2', 'Gadget 3', 'Gadget 4']);
  });

  // @spec DATA-WRITE-003
  it('queues a job transaction behind a running transaction in the same writer', async () => {
    const server = await startTestServer();
    server.fixture.job.setMode('change');
    const before = (await gadgetIdsOnDisk(server.dataPath)).length;
    const hold = await holdWriter(server.repo);

    const run = server.runner.run('fixture.tick', MANUAL);
    await server.fixture.job.waitForRuns(1);
    await delay(50);
    expect(await gadgetIdsOnDisk(server.dataPath)).toHaveLength(before);

    hold.release();
    await hold.done;
    await run;
    expect(await gadgetIdsOnDisk(server.dataPath)).toHaveLength(before + 1);
  });

  // @spec DATA-WRITE-004
  it('writes each transaction to disk before the next transaction starts', async () => {
    const slowRename = {
      ...nodeFs,
      async rename(from, to) {
        await delay(50);
        return nodeFs.rename(from, to);
      },
    };
    const server = await startTestServer({ fs: createFaultyFs({ base: slowRename }) });
    const first = {};
    let seenOnDisk = null;
    const one = insertGadget(server.repo, 'First', first);
    const two = server.repo.transact(async (tx) => {
      seenOnDisk = await gadgetIdsOnDisk(server.dataPath);
      const id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id, name: 'Second', widgetId: null });
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
    }, SYSTEM);
    await Promise.all([one, two]);
    expect(seenOnDisk).toEqual([first.id]);
  });

  // @spec DATA-WRITE-005
  it('answers 503 STORE_BUSY after the wait limit and never runs the removed request', async () => {
    const server = await startTestServer();
    const rev0 = server.repo.storeRev();
    const hold = await holdWriter(server.repo);
    const startedAt = performance.now();
    const res = await server.api.create('widgets', { code: 'W500', name: 'Busy widget' });
    const waited = performance.now() - startedAt;
    hold.release();
    await hold.done;

    expectErrorEnvelope(res, { status: 503, code: 'STORE_BUSY' });
    expect(waited).toBeGreaterThanOrEqual(TEST_TIMINGS.writerWaitLimitMs - 2);

    await delay(TEST_TIMINGS.writerWaitLimitMs);
    const onDisk = await readStoreFile(server.dataPath);
    expect(onDisk.widgets).toEqual([]);
    expect(onDisk.auditEvents ?? []).toEqual([]);
    expect(server.repo.storeRev()).toBe(rev0);
  });

  // @spec DATA-STORE-004
  it('keeps the existing storeEpoch on an ordinary commit', async () => {
    const server = await startTestServer();
    expect(server.repo.storeEpoch()).toBe(TEST_STORE_EPOCH);
    const stream = await server.events();
    expect(stream.response.status).toBe(200);
    await insertGadget(server.repo, 'Epoch keeper');
    const change = await stream.next('change');
    stream.close();

    expect(change.data.storeEpoch).toBe(TEST_STORE_EPOCH);
    expect(server.repo.storeEpoch()).toBe(TEST_STORE_EPOCH);
    expect((await readStoreFile(server.dataPath)).meta.storeEpoch).toBe(TEST_STORE_EPOCH);
  });
});

describe('failed store writes', () => {
  // @spec DATA-WRITE-013
  it('deletes the temp file when a commit write fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    failNextStoreRename(fs);
    const error = await rejectionOf(insertGadget(server.repo, 'Never written'));
    expect(error).toBeInstanceOf(StoreWriteFailed);
    expect(existsSync(join(server.dir, TMP_NAME))).toBe(false);
    expect((await snapshotDir(server.dir)).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  // @spec DATA-WRITE-014
  it('keeps the previous snapshot, storeRev and file when a commit write fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    const kept = await insertGadget(server.repo, 'Kept');
    const rev = server.repo.storeRev();
    const textBefore = await readStoreText(server.dataPath);

    failNextStoreRename(fs);
    const failed = {};
    await rejectionOf(insertGadget(server.repo, 'Lost', failed));

    expect(server.repo.storeRev()).toBe(rev);
    expect(server.repo.get('gadgets', failed.id)).toBeNull();
    expect(server.repo.get('gadgets', kept)).not.toBeNull();
    expect(await readStoreText(server.dataPath)).toBe(textBefore);
  });

  // @spec DATA-WRITE-014
  it('leaves the evaluation sequence unchanged when a commit write fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs, fixtureOptions: { evaluationsStub: true } });
    failNextStoreRename(fs);
    const failed = {};
    await rejectionOf(insertEvaluation(server.repo, failed));
    expect(failed.id).toBe('EV-1001');
    expect((await readStoreFile(server.dataPath)).sequences.evaluation.lastNumber).toBe(1000);

    expect(await insertEvaluation(server.repo)).toBe('EV-1001');
    expect((await readStoreFile(server.dataPath)).sequences.evaluation.lastNumber).toBe(1001);
  });

  // @spec DATA-WRITE-014
  it('keeps no idempotency record for a request whose write failed, so its retry runs again', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    failNextStoreRename(fs);
    const first = await server.api.create('widgets', { code: 'W200', name: 'Retry me' });
    expectErrorEnvelope(first, { status: 503, code: 'STORE_WRITE_FAILED' });
    expect((await readStoreFile(server.dataPath)).idempotencyRecords).toEqual([]);

    const retry = await server.api.create('widgets', { code: 'W200', name: 'Retry me' }, { idempotencyKey: first.idempotencyKey });
    expect(retry.status).toBe(201);
    expect(retry.body.meta.idempotentReplay).toBe(false);
    expect((await readStoreFile(server.dataPath)).idempotencyRecords).toHaveLength(1);
  });

  // @spec DATA-WRITE-015
  it('emits no change event for a commit whose write failed', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    const rev0 = server.repo.storeRev();
    const stream = await server.events();
    expect(stream.response.status).toBe(200);

    failNextStoreRename(fs);
    const failed = {};
    await rejectionOf(insertGadget(server.repo, 'Lost', failed));
    const okId = await insertGadget(server.repo, 'Saved');

    const change = await stream.next('change');
    await delay(100);
    stream.close();
    expect(change.data.storeRev).toBe(rev0 + 1);
    expect(change.data.changes.map((c) => c.id)).toContain(okId);
    const allChanged = stream.events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes.map((c) => c.id));
    expect(allChanged).not.toContain(failed.id);
    expect(stream.events.filter((e) => e.event === 'change')).toHaveLength(1);
  });

  // @spec DATA-WRITE-016
  it('records lastWriteError for system health when a commit write fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    expect((await adminHealth(server)).store.lastWriteError).toBeNull();

    failNextStoreRename(fs);
    await rejectionOf(insertGadget(server.repo, 'Lost'));

    const panel = await adminHealth(server);
    expect(panel.store.lastWriteError).not.toBeNull();
    expect((await publicHealth(server)).status).toBe('degraded');
  });
});

describe('successful commits', () => {
  // @spec DATA-WRITE-017
  it('swaps the snapshot and publishes the change only after the file is durable', async () => {
    let renameDoneAt = null;
    const slowRename = {
      ...nodeFs,
      async rename(from, to) {
        await delay(100);
        const result = await nodeFs.rename(from, to);
        if (isStoreTmp(from)) renameDoneAt = performance.now();
        return result;
      },
    };
    const server = await startTestServer({ fs: createFaultyFs({ base: slowRename }) });
    const rev0 = server.repo.storeRev();
    const stream = await server.events();
    expect(stream.response.status).toBe(200);
    let arrivedAt = null;
    const arrival = stream
      .waitFor((e) => e.event === 'change', 3000)
      .then((e) => {
        arrivedAt = performance.now();
        return e;
      });

    const id = await insertGadget(server.repo, 'Durable first');
    const change = await arrival;
    stream.close();

    expect(renameDoneAt).not.toBeNull();
    expect(arrivedAt).toBeGreaterThanOrEqual(renameDoneAt);
    expect(change.data.storeRev).toBe(rev0 + 1);
    expect(change.data.changes).toEqual([expect.objectContaining({ collection: 'gadgets', id, version: 1, op: 'created' })]);
    expect(server.repo.storeRev()).toBe(rev0 + 1);
    expect(server.repo.get('gadgets', id)).toMatchObject({ id, name: 'Durable first', version: 1 });
    expect((await readStoreFile(server.dataPath)).storeRev).toBe(rev0 + 1);
  });

  // @spec DATA-WRITE-019
  it('runs the server inside the one Node process with no worker processes', async () => {
    const server = await startTestServer();
    expect(cluster.isPrimary).toBe(true);
    expect(Object.keys(cluster.workers ?? {})).toEqual([]);
    const lock = JSON.parse(await readFile(server.lockPath, 'utf8'));
    expect(lock.pid).toBe(process.pid);
    expect(lock.host).toBe(hostname());
  });
});

describe('integrity violations and participants', () => {
  // @spec DATA-WRITE-020
  it('records an INTEGRITY_VIOLATION in system health under store.integrityViolations', async () => {
    const server = await startTestServer();
    const created = await server.api.create('widgets', { code: 'W300', name: 'Will dangle' });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect((await adminHealth(server)).store.integrityViolations).toEqual([]);

    const res = await server.api.action('widgets', id, 'update', { baseVersion: 1, defect: 'danglingRef' });
    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION' });

    const violations = (await adminHealth(server)).store.integrityViolations;
    expect(violations).toHaveLength(1);
    expect(JSON.stringify(violations)).toContain(id);
    expect((await publicHealth(server)).status).toBe('degraded');
  });

  // @spec DATA-WRITE-026
  it('rolls back a participant that wrote when the store file write then fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    const rev0 = server.repo.storeRev();
    const textBefore = await readStoreText(server.dataPath);
    failNextStoreRename(fs);

    const res = await server.api.bulk('widgets', 'setSecret', { secret: 'fixture-secret-two' });
    expectErrorEnvelope(res, { status: 503, code: 'STORE_WRITE_FAILED' });

    const { log, state } = server.fixture.participant;
    expect(log.map((e) => e.op)).toEqual(['validate', 'write', 'rollback']);
    expect(log[2].wrote).toBe(true);
    expect(state.value).toBeNull();
    expect(server.repo.storeRev()).toBe(rev0);
    expect(await readStoreText(server.dataPath)).toBe(textBefore);
    expect(existsSync(join(server.dir, TMP_NAME))).toBe(false);
  });

  // @spec DATA-WRITE-026
  it('answers 503 STORE_WRITE_FAILED and writes no store file when a participant write fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    const rev0 = server.repo.storeRev();
    const textBefore = await readStoreText(server.dataPath);
    server.fixture.participant.configure({ failWrite: 1 });
    fs.reset();

    const res = await server.api.bulk('widgets', 'setSecret', { secret: 'fixture-secret-three' });
    expectErrorEnvelope(res, { status: 503, code: 'STORE_WRITE_FAILED' });

    expect(fs.calls.filter((c) => c.op === 'rename' && isStoreTmp(c.path))).toEqual([]);
    expect(server.fixture.participant.state.value).toBeNull();
    expect(server.repo.storeRev()).toBe(rev0);
    expect(await readStoreText(server.dataPath)).toBe(textBefore);
    expect((await adminHealth(server)).store.lastWriteError).not.toBeNull();
  });

  // @spec DATA-WRITE-027
  it('answers 500 INTEGRITY_VIOLATION and records the invariant when a participant rollback fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    server.fixture.participant.configure({ failRollback: 1 });
    failNextStoreRename(fs);

    const res = await server.api.bulk('widgets', 'setSecret', { secret: 'fixture-secret-four' });
    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'fixture_secret_without_commit' } });

    const violations = (await adminHealth(server)).store.integrityViolations;
    expect(JSON.stringify(violations)).toContain('fixture_secret_without_commit');
    expect((await publicHealth(server)).status).toBe('degraded');
  });
});
