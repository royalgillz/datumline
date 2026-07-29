// @vitest-environment node
// Single-writer lock: data.json.lock created with exclusive create and held
// for the server's life (unavailable mode included), the same lock taken by
// the store scripts through acquireLock, refusal while a live process on this
// host holds it, takeover of a dead process's lock, and refusal for a lock
// written by another host.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - acquireLock rejects (or throws) with an Error whose message is the
//     operator message when it refuses; it resolves when it takes the lock;
//   - isAlive(pid) returns a boolean; without it the module checks the pid
//     itself;
//   - the takeover warning the server logs names the pid of the dead holder.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';

import { afterEach, describe, expect, it } from 'vitest';

import { acquireLock, releaseLock } from '../../../server/repo/lockfile.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { makeTempStoreDir, writeLockFile, writeSiblingFile, writeStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const OTHER_START_ISO = '2026-10-05T13:00:00.000Z';
const LATER_ISO = '2026-10-05T15:30:00.000Z';
// A live process on this host other than the test process (the process that
// started the test runner), standing in for a running store script or a
// second server.
const SCRIPT_PID = process.ppid;

const temps = [];

afterEach(async () => {
  await closeAllTestServers();
  while (temps.length > 0) await temps.pop().cleanup();
});

async function tempStore() {
  const temp = await makeTempStoreDir();
  temps.push(temp);
  return temp;
}

/** A temp store directory holding a valid store and the fixture's sibling file. */
async function preparedStore() {
  const temp = await tempStore();
  await writeStoreFile(temp.dataPath, buildDocument());
  await writeSiblingFile(temp.dataPath, 'fixture.json', { ok: true });
  return temp;
}

/** Starts a test server on a store directory the test prepared itself. */
function startInDir(temp, opts = {}) {
  return startTestServer({
    ...opts,
    store: 'missing',
    siblingFiles: {},
    config: { dataPath: temp.dataPath, storeDir: temp.dir, ...(opts.config ?? {}) },
  });
}

async function readLock(lockPath) {
  return JSON.parse(await readFile(lockPath, 'utf8'));
}

async function rejectionOf(fn) {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected a refusal.');
}

function liveLockMessage(pid, startedAtIso) {
  return `Stop the Groundline server (pid ${pid}, started ${startedAtIso}) first, then run the command again.`;
}

/** The pid of a process that has already exited. */
function deadPid() {
  const result = spawnSync(process.execPath, ['-e', '0']);
  expect(result.status).toBe(0);
  return result.pid;
}

function logText(lines) {
  return lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n');
}

describe('acquireLock', () => {
  // @spec DATA-LOCK-001
  it('creates the lock holding { pid, host, startedAtIso }', async () => {
    const { lockPath } = await tempStore();
    await acquireLock({ lockPath, pid: 4242, host: 'test-host', nowIso: START_ISO, isAlive: () => true });
    expect(await readLock(lockPath)).toEqual({ pid: 4242, host: 'test-host', startedAtIso: START_ISO });
  });

  // @spec DATA-LOCK-001
  it('uses exclusive create, so of two simultaneous takers exactly one gets the lock', async () => {
    const { lockPath } = await tempStore();
    const host = hostname();
    const results = await Promise.allSettled([
      acquireLock({ lockPath, pid: 5001, host, nowIso: START_ISO, isAlive: () => true }),
      acquireLock({ lockPath, pid: 5002, host, nowIso: START_ISO, isAlive: () => true }),
    ]);
    const won = results.map((r) => r.status === 'fulfilled');
    expect(won.filter(Boolean)).toHaveLength(1);
    const winnerPid = won[0] ? 5001 : 5002;
    expect(await readLock(lockPath)).toEqual({ pid: winnerPid, host, startedAtIso: START_ISO });
  });

  // @spec DATA-LOCK-004
  it('refuses while a live process on this host holds the lock and leaves the lock as it was', async () => {
    const { lockPath } = await tempStore();
    const host = hostname();
    await writeLockFile(lockPath, { pid: 1234, host, startedAtIso: OTHER_START_ISO });
    const error = await rejectionOf(() =>
      acquireLock({ lockPath, pid: 5678, host, nowIso: LATER_ISO, isAlive: (pid) => pid === 1234 }),
    );
    expect(error.message).toBe(liveLockMessage(1234, OTHER_START_ISO));
    expect(await readLock(lockPath)).toEqual({ pid: 1234, host, startedAtIso: OTHER_START_ISO });
  });

  // @spec DATA-LOCK-005
  it('takes over a lock written on this host by a process that is no longer alive', async () => {
    const { lockPath } = await tempStore();
    const host = hostname();
    await writeLockFile(lockPath, { pid: 1234, host, startedAtIso: OTHER_START_ISO });
    await acquireLock({ lockPath, pid: 5678, host, nowIso: LATER_ISO, isAlive: () => false });
    expect(await readLock(lockPath)).toEqual({ pid: 5678, host, startedAtIso: LATER_ISO });
  });

  // @spec DATA-LOCK-006
  it('refuses a lock written by a different host name, even when its pid is not alive here', async () => {
    const { lockPath } = await tempStore();
    await writeLockFile(lockPath, { pid: 1234, host: 'another-workstation', startedAtIso: OTHER_START_ISO });
    await rejectionOf(() => acquireLock({ lockPath, pid: 5678, host: hostname(), nowIso: LATER_ISO, isAlive: () => false }));
    expect(await readLock(lockPath)).toEqual({ pid: 1234, host: 'another-workstation', startedAtIso: OTHER_START_ISO });
  });

  // @spec DATA-LOCK-001
  it('releaseLock removes the lock file', async () => {
    const { lockPath } = await tempStore();
    await acquireLock({ lockPath, pid: 4242, host: hostname(), nowIso: START_ISO, isAlive: () => true });
    expect(existsSync(lockPath)).toBe(true);
    await releaseLock(lockPath);
    expect(existsSync(lockPath)).toBe(false);
  });
});

describe('server lock', () => {
  // @spec DATA-LOCK-001
  it('creates data.json.lock beside the store holding this process, this host and the start time', async () => {
    const server = await startTestServer();
    expect(await readLock(server.lockPath)).toEqual({ pid: process.pid, host: hostname(), startedAtIso: START_ISO });
  });

  // @spec DATA-LOCK-002
  it('keeps holding the lock while it runs', async () => {
    const server = await startTestServer();
    const res = await server.api.create('widgets', { code: 'W100', name: 'While locked' });
    expect(res.status).toBe(201);
    expect(await readLock(server.lockPath)).toEqual({ pid: process.pid, host: hostname(), startedAtIso: START_ISO });
  });

  // @spec DATA-LOCK-002
  it('keeps holding the lock in unavailable mode', async () => {
    const server = await startTestServer({ store: 'missing' });
    const health = await server.api.get('/api/health');
    expect(health.body.status).toBe('unavailable');
    expect(await readLock(server.lockPath)).toEqual({ pid: process.pid, host: hostname(), startedAtIso: START_ISO });
  });

  // @spec DATA-LOCK-003, DATA-LOCK-004
  it('makes a store script that takes the same lock refuse while the server runs', async () => {
    const server = await startTestServer();
    const error = await rejectionOf(() =>
      acquireLock({ lockPath: server.lockPath, pid: process.pid + 1, host: hostname(), nowIso: LATER_ISO }),
    );
    expect(error.message).toBe(liveLockMessage(process.pid, START_ISO));
    expect(await readLock(server.lockPath)).toEqual({ pid: process.pid, host: hostname(), startedAtIso: START_ISO });
  });

  // @spec DATA-LOCK-003
  it('lets a store script take the lock once the server has stopped, and blocks a server start while the script holds it', async () => {
    const temp = await preparedStore();
    const server = await startInDir(temp);
    await server.close();
    expect(existsSync(temp.lockPath)).toBe(false);

    await acquireLock({ lockPath: temp.lockPath, pid: SCRIPT_PID, host: hostname(), nowIso: LATER_ISO });
    expect(await readLock(temp.lockPath)).toEqual({ pid: SCRIPT_PID, host: hostname(), startedAtIso: LATER_ISO });

    const error = await rejectionOf(() => startInDir(temp));
    expect(error.message).toBe(liveLockMessage(SCRIPT_PID, LATER_ISO));
    await releaseLock(temp.lockPath);
  });

  // @spec DATA-LOCK-004
  it('refuses to start while a live process on this host holds the lock', async () => {
    const temp = await preparedStore();
    await writeLockFile(temp.lockPath, { pid: SCRIPT_PID, host: hostname(), startedAtIso: OTHER_START_ISO });
    const before = await readFile(temp.lockPath, 'utf8');
    const error = await rejectionOf(() => startInDir(temp));
    expect(error.message).toBe(liveLockMessage(SCRIPT_PID, OTHER_START_ISO));
    expect(await readFile(temp.lockPath, 'utf8')).toBe(before);
  });

  // @spec DATA-LOCK-005
  it('takes over the lock of a dead process on this host and logs a warning', async () => {
    const temp = await preparedStore();
    const pid = deadPid();
    await writeLockFile(temp.lockPath, { pid, host: hostname(), startedAtIso: OTHER_START_ISO });
    const server = await startInDir(temp);
    expect(await readLock(temp.lockPath)).toEqual({ pid: process.pid, host: hostname(), startedAtIso: START_ISO });
    expect(logText(server.logs)).toContain(String(pid));
    expect((await server.api.get('/api/health')).body.status).toBe('ok');
  });

  // @spec DATA-LOCK-006
  it('refuses to start when the lock was written by a different host name', async () => {
    const temp = await preparedStore();
    await writeLockFile(temp.lockPath, { pid: deadPid(), host: 'another-workstation', startedAtIso: OTHER_START_ISO });
    const before = await readFile(temp.lockPath, 'utf8');
    await rejectionOf(() => startInDir(temp));
    expect(await readFile(temp.lockPath, 'utf8')).toBe(before);
  });
});
