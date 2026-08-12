// @vitest-environment node
// JSON store: one document at GL_DATA_PATH, atomic write (temp file, fsync,
// rename), rename retries on Windows, temp-file cleanup on failure, async I/O
// through an injected fs/promises adapter, and every file kept inside the
// store directory.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - createJsonStore(...).write(document) takes the document object and
//     serializes it; load() resolves to the parsed document;
//   - writeFileAtomic(path, text, ...) uses a temp file in the same directory.

import fsDefault, { existsSync } from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../server/config.js';
import { createJsonStore, writeFileAtomic } from '../../../server/repo/json-store.js';
import { CURRENT_SCHEMA_VERSION } from '../../../server/repo/migrations/index.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { buildDocument, buildWidget } from '../../helpers/server/record-builders.js';
import {
  isWithinDir,
  makeTempStoreDir,
  readStoreFile,
  readStoreText,
  snapshotDir,
  writeStoreFile,
} from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { DESIGN_TIMINGS, TEST_TIMINGS } from '../../helpers/server/timings.js';

const SYSTEM = Object.freeze({ actor: { system: true, jobName: null }, source: 'system', requestId: null });
const TMP_NAME = `data.json.tmp-${process.pid}`;
const WRITE_OPS = new Set(['writeFile', 'appendFile', 'rename', 'unlink', 'rm', 'rmdir', 'mkdir', 'copyFile', 'cp', 'truncate', 'link', 'symlink']);
const SYNC_FNS = ['writeFileSync', 'renameSync', 'fsyncSync', 'openSync', 'readFileSync', 'copyFileSync', 'unlinkSync', 'writeSync'];

const temps = [];

async function tempStore() {
  const temp = await makeTempStoreDir();
  temps.push(temp);
  return temp;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await closeAllTestServers();
  while (temps.length > 0) await temps.pop().cleanup();
});

function isStoreTmp(path) {
  return typeof path === 'string' && basename(path) === TMP_NAME;
}

function indexWhere(calls, pred) {
  return calls.findIndex(pred);
}

function lastIndexWhere(calls, pred) {
  for (let i = calls.length - 1; i >= 0; i -= 1) if (pred(calls[i])) return i;
  return -1;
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

/** A store document with recognizable content, and a second, different one. */
function twoDocuments() {
  const first = buildDocument({ widgets: [buildWidget({ name: 'First widget' })] });
  const second = buildDocument({ storeRev: 1, widgets: [buildWidget({ name: 'Second widget' })] });
  return { first, second };
}

describe('store location', () => {
  // @spec DATA-STORE-001
  it('defaults GL_DATA_PATH to server/store/data.json', () => {
    const config = loadConfig({});
    expect(resolve(config.dataPath).endsWith(join('server', 'store', 'data.json'))).toBe(true);
  });

  // @spec DATA-STORE-001, DATA-SEAM-003
  it('takes the store path from GL_DATA_PATH and derives the store directory from it', () => {
    const dataPath = join(tmpdir(), 'groundline-config-check', 'nested', 'data.json');
    const config = loadConfig({ GL_DATA_PATH: dataPath });
    expect(resolve(config.dataPath)).toBe(resolve(dataPath));
    expect(resolve(config.storeDir)).toBe(resolve(dirname(dataPath)));
  });

  // @spec DATA-STORE-001
  it('keeps the whole store as one JSON document at the configured path', async () => {
    const server = await startTestServer();
    const id = await insertGadget(server.repo, 'Stored in the one document');
    const onDisk = await readStoreFile(server.dataPath);
    expect(onDisk.gadgets.map((g) => g.id)).toEqual([id]);
    expect(onDisk.storeRev).toBe(server.repo.storeRev());
    const jsonFiles = (await snapshotDir(server.dir)).filter((f) => !f.includes('/') && f.endsWith('.json'));
    expect(jsonFiles.sort()).toEqual(['data.json', 'fixture.json']);
  });
});

describe('createJsonStore write', () => {
  // @spec DATA-WRITE-010
  it('serializes the document as JSON with 2-space indentation', async () => {
    const { dataPath } = await tempStore();
    const { first } = twoDocuments();
    const store = createJsonStore({ path: dataPath, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await store.write(first);
    const text = await readStoreText(dataPath);
    expect(text.replace(/\n$/, '')).toBe(JSON.stringify(first, null, 2));
  });

  // @spec DATA-WRITE-010
  it('writes a commit made by the server with 2-space indentation', async () => {
    const server = await startTestServer();
    await insertGadget(server.repo, 'Indented');
    const text = await readStoreText(server.dataPath);
    expect(text.replace(/\n$/, '')).toBe(JSON.stringify(JSON.parse(text), null, 2));
    expect(text).toContain(`\n  "schemaVersion": ${CURRENT_SCHEMA_VERSION}`);
  });

  // @spec DATA-WRITE-011
  it('writes data.json.tmp-<pid>, fsyncs it, then renames it over data.json', async () => {
    const { dir, dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const fs = createFaultyFs();
    const store = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await store.write(second);

    const calls = fs.calls;
    const tmpPath = join(dir, TMP_NAME);
    const openIndex = indexWhere(calls, (c) => c.op === 'open' && isStoreTmp(c.path));
    const lastWrite = lastIndexWhere(calls, (c) => c.op === 'writeFile' && isStoreTmp(c.path));
    const fsyncIndex = indexWhere(calls, (c) => c.op === 'fsync' && isStoreTmp(c.path));
    const renameIndex = indexWhere(calls, (c) => c.op === 'rename' && isStoreTmp(c.path));

    expect(openIndex).toBeGreaterThanOrEqual(0);
    expect(calls[openIndex].flags).not.toBe('r');
    expect(lastWrite).toBeGreaterThanOrEqual(0);
    expect(fsyncIndex).toBeGreaterThan(lastWrite);
    expect(renameIndex).toBeGreaterThan(fsyncIndex);
    expect(resolve(calls[renameIndex].path)).toBe(resolve(tmpPath));
    expect(resolve(calls[renameIndex].to)).toBe(resolve(dataPath));
    expect(calls.filter((c) => c.op === 'rename')).toHaveLength(1);

    expect(existsSync(tmpPath)).toBe(false);
    expect(await readStoreFile(dataPath)).toEqual(second);
  });

  // @spec DATA-WRITE-011
  it('leaves data.json holding the previous document until the rename', async () => {
    const { dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    let seenBeforeRename = null;
    const base = {
      ...nodeFs,
      async rename(from, to) {
        seenBeforeRename = JSON.parse(await readFile(dataPath, 'utf8'));
        return nodeFs.rename(from, to);
      },
    };
    const store = createJsonStore({ path: dataPath, fs: createFaultyFs({ base }), renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await store.write(second);
    expect(seenBeforeRename).toEqual(first);
    expect(await readStoreFile(dataPath)).toEqual(second);
  });

  // @spec DATA-WRITE-011, DATA-SEAM-004
  it('writes other files beside the store atomically through writeFileAtomic', async () => {
    const { dir } = await tempStore();
    const target = join(dir, 'credentials.json');
    await writeFile(target, '{"before":true}', 'utf8');
    const fs = createFaultyFs();
    await writeFileAtomic(target, '{"after":true}\n', { fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    expect(await readFile(target, 'utf8')).toBe('{"after":true}\n');

    const rename = fs.calls.find((c) => c.op === 'rename');
    expect(rename).toBeDefined();
    expect(resolve(rename.to)).toBe(resolve(target));
    expect(resolve(dirname(rename.path))).toBe(resolve(dir));
    const fsyncIndex = indexWhere(fs.calls, (c) => c.op === 'fsync' && c.path === rename.path);
    expect(fsyncIndex).toBeGreaterThanOrEqual(0);
    expect(fsyncIndex).toBeLessThan(fs.calls.indexOf(rename));
    expect((await readdir(dir)).sort()).toEqual(['credentials.json']);
  });
});

describe.runIf(process.platform === 'win32')('rename retries on Windows', () => {
  // @spec DATA-WRITE-012
  it.each(['EPERM', 'EBUSY', 'EACCES'])('retries a rename failing with %s and then succeeds', async (code) => {
    const { dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const fs = createFaultyFs({ fail: { rename: { code, times: 2, match: isStoreTmp } } });
    const store = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await store.write(second);
    const renames = fs.calls.filter((c) => c.op === 'rename');
    expect(renames).toHaveLength(3);
    expect(renames.map((c) => c.failed ?? null)).toEqual([code, code, null]);
    expect(await readStoreFile(dataPath)).toEqual(second);
  });

  // @spec DATA-WRITE-012
  it('retries up to 5 times with delays of 20, 40, 80, 160 and 320 ms', async () => {
    const { dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const faulty = createFaultyFs({ fail: { rename: { code: 'EBUSY', times: 5, match: isStoreTmp } } });
    const times = [];
    const timed = {
      ...faulty,
      async rename(...args) {
        times.push(performance.now());
        return faulty.rename(...args);
      },
    };
    const store = createJsonStore({ path: dataPath, fs: timed, renameRetryDelaysMs: DESIGN_TIMINGS.renameRetryDelaysMs });
    await store.write(second);

    expect(times).toHaveLength(6);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    DESIGN_TIMINGS.renameRetryDelaysMs.forEach((delay, i) => {
      expect(gaps[i]).toBeGreaterThanOrEqual(delay - 2);
    });
    expect(await readStoreFile(dataPath)).toEqual(second);
  });

  // @spec DATA-WRITE-012, DATA-WRITE-013
  it('gives up after the fifth retry, removes the temp file and keeps the previous file', async () => {
    const { dir, dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const before = await readStoreText(dataPath);
    const fs = createFaultyFs({ fail: { rename: { code: 'EPERM', times: 6, match: isStoreTmp } } });
    const store = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    const error = await rejectionOf(store.write(second));
    expect(error).toBeInstanceOf(Error);
    expect(fs.calls.filter((c) => c.op === 'rename')).toHaveLength(6);
    expect(existsSync(join(dir, TMP_NAME))).toBe(false);
    expect(await readStoreText(dataPath)).toBe(before);
  });
});

describe('failed writes', () => {
  // @spec DATA-WRITE-012
  it('does not retry a rename that fails with a code other than EPERM, EBUSY or EACCES', async () => {
    const { dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const fs = createFaultyFs({ fail: { rename: { code: 'ENOSPC', times: 1, match: isStoreTmp } } });
    const store = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await rejectionOf(store.write(second));
    expect(fs.calls.filter((c) => c.op === 'rename')).toHaveLength(1);
  });

  // @spec DATA-WRITE-013
  it.each([
    ['writeFile', 'ENOSPC'],
    ['fsync', 'ENOSPC'],
    ['rename', 'ENOSPC'],
  ])('deletes the temp file when %s fails with %s and leaves data.json unchanged', async (op, code) => {
    const { dir, dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const before = await readStoreText(dataPath);
    const fs = createFaultyFs({ fail: { [op]: { code, times: 1, match: isStoreTmp } } });
    const store = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await rejectionOf(store.write(second));
    expect(existsSync(join(dir, TMP_NAME))).toBe(false);
    expect((await readdir(dir)).sort()).toEqual(['data.json']);
    expect(await readStoreText(dataPath)).toBe(before);
  });
});

describe('file system adapter', () => {
  // @spec DATA-SEAM-004, DATA-WRITE-018
  it('performs every write and read of the store through the injected adapter', async () => {
    const { dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const fs = createFaultyFs();
    const store = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });

    const loaded = await store.load();
    expect(loaded).toEqual(first);
    expect(fs.calls.some((c) => (c.op === 'readFile' || c.op === 'open') && resolve(c.path) === resolve(dataPath))).toBe(true);

    fs.reset();
    await store.write(second);
    expect(fs.opsInOrder((c) => isStoreTmp(c.path))).toEqual(expect.arrayContaining(['open', 'writeFile', 'fsync', 'rename']));
    expect(await store.load()).toEqual(second);
  });

  // @spec DATA-SEAM-004
  it('fails the write when the adapter fails, which proves the adapter is the one used', async () => {
    const { dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const fs = createFaultyFs({ fail: { open: { code: 'EACCES', times: 1, match: isStoreTmp } } });
    const store = createJsonStore({ path: dataPath, fs, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await rejectionOf(store.write(second));
    expect(fs.failures).toBe(1);
    expect(await readStoreFile(dataPath)).toEqual(first);
  });

  // @spec DATA-SEAM-004
  it('defaults to node:fs/promises when no adapter is passed', async () => {
    const { dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const store = createJsonStore({ path: dataPath, renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    expect(await store.load()).toEqual(first);
    await store.write(second);
    expect(await readStoreFile(dataPath)).toEqual(second);
  });

  // @spec DATA-WRITE-018
  it('uses no synchronous fs call for the store files while writing and loading', async () => {
    const { dir, dataPath } = await tempStore();
    const { first, second } = twoDocuments();
    await writeStoreFile(dataPath, first);
    const spies = SYNC_FNS.filter((name) => typeof fsDefault[name] === 'function').map((name) => vi.spyOn(fsDefault, name));
    const store = createJsonStore({ path: dataPath, fs: createFaultyFs(), renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs });
    await store.write(second);
    await store.load();
    for (const spy of spies) {
      const storeCalls = spy.mock.calls.filter((args) => typeof args[0] === 'string' && isWithinDir(dir, args[0]));
      expect(storeCalls).toEqual([]);
    }
  });

  // @spec DATA-WRITE-018, DATA-SEAM-004
  it('sends a server commit through the adapter given to createServer', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    fs.reset();
    await insertGadget(server.repo, 'Through the adapter');
    const ops = fs.opsInOrder((c) => isStoreTmp(c.path));
    expect(ops).toEqual(expect.arrayContaining(['open', 'writeFile', 'fsync', 'rename']));
  });
});

describe('store directory', () => {
  // @spec DATA-SEAM-003
  it('writes the store, its temp files, the lockfile and backups only inside the directory of GL_DATA_PATH', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    await insertGadget(server.repo, 'Inside the store directory');
    server.clock.advance(11 * 60 * 1000);
    await insertGadget(server.repo, 'After the backup interval');
    await server.runner.run('store.backup', { kind: 'manual' });

    const writes = fs.calls.filter((c) => WRITE_OPS.has(c.op) || (c.op === 'open' && c.flags !== 'r'));
    expect(writes.length).toBeGreaterThan(0);
    for (const call of writes) {
      if (call.path) expect(isWithinDir(server.dir, call.path), `${call.op} ${call.path}`).toBe(true);
      if (call.to) expect(isWithinDir(server.dir, call.to), `${call.op} to ${call.to}`).toBe(true);
    }

    const files = await snapshotDir(server.dir);
    for (const file of files) {
      expect(file).toMatch(/^(data\.json|data\.json\.lock|fixture\.json|backups\/data-\d{8}T\d{6}Z-(startup|interval)\.json)$/);
    }
    expect(files).toEqual(expect.arrayContaining(['data.json', 'data.json.lock', 'fixture.json']));
  });
});
