// @vitest-environment node
// The session store over sessions.json (sub-slice 2b; identity-access
// design: Sessions > Session store, Health conditions; Code modules
// `server/iam/session-store.js`; data-platform design: Module Map
// `server/repo/json-store.js` writeFileAtomic, Test seams).
//
// Sessions are disposable: the in-memory map is authoritative while the
// server runs and sessions.json, beside the store, is a restart cache keyed
// by the SHA-256 of the session ID. Activity is kept in memory at once and
// written at most every 60 seconds. A missing file starts empty, a corrupt
// file is set aside, records of unknown shape are dropped and counted, and a
// failed write is recorded in the iam.sessions condition, never failing the
// request, and retried on the next flush.
//
// Module contracts this file relies on (identity-access design, Code modules), each read in one place:
//   - createSessionStore({ storeDir, clock, fs, logger, renameRetryDelaysMs })
//     returns an express-session Store (instanceof session.Store) for
//     <storeDir>/sessions.json; `fs` is an fs/promises-compatible adapter
//     (default node:fs/promises), `logger` is DATA's logger, and
//     `renameRetryDelaysMs` is passed to writeFileAtomic;
//   - store.load() reads the file once at startup (async);
//   - get(sid, cb), set(sid, sess, cb), touch(sid, sess, cb) and
//     destroy(sid, cb) follow express-session's callback contract; set and
//     touch call back with no error even when the file write fails;
//   - session data carries top-level userId, provider, epoch, createdAtIso,
//     absoluteExpiresAtIso, lastActivityAtIso and userAgent besides
//     express-session's `cookie`; get resolves to an object holding those
//     fields and a `cookie` object, or to null/undefined;
//   - set of a new session writes the file before calling back; touch keeps
//     lastActivityAtIso in memory and writes the file, before calling back,
//     only when 60 s or more have passed on the clock since the session file
//     was last written;
//   - store.flush() writes the file now when the in-memory sessions differ
//     from the last successful write, and never rejects;
//   - store.condition() returns the iam.sessions condition
//     { degraded, message, details: { resetAtStartup, droppedRecords, failedWrites } };
//   - store.close() writes pending changes and stops any timer;
//   - the file's layout around the records is the store's choice: this file
//     finds records as the objects that carry `sidHash`, and when records
//     sit under object keys, each key is the record's sidHash.
// Test data only: every value below is fictional and no record holds PHI.

import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import session from 'express-session';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createLogger } from '../../../server/logger.js';
import { createSessionStore } from '../../../server/iam/session-store.js';

import { expectNoEmDash } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { TEST_USER } from '../../helpers/server/record-builders.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import { START_ISO, START_MS, TEST_TIMINGS } from '../../helpers/server/timings.js';

const USER_ID = TEST_USER.admin.id;
const OTHER_USER_ID = TEST_USER.qas.id;
const HOUR_MS = 60 * 60 * 1000;
const RECORD_KEYS = [
  'absoluteExpiresAtIso',
  'createdAtIso',
  'epoch',
  'lastActivityAtIso',
  'provider',
  'sidHash',
  'userAgent',
  'userId',
].sort();
const LONG_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) GroundlineTest/${'9'.repeat(160)}`;
const SID_A = 'sidAlpha-0123456789abcdefGHIJKLmnopqr';
const SID_B = 'sidBravo-0123456789abcdefGHIJKLmnopqr';
const SID_C = 'sidCharlie-0123456789abcdefGHIJKLmnop';

let temp;
let stores;
let logLines;

beforeEach(async () => {
  temp = await makeTempStoreDir({ prefix: 'groundline-sessions-' });
  stores = [];
  logLines = [];
});

afterEach(async () => {
  await Promise.allSettled(stores.map((s) => s.close()));
  await temp.cleanup();
});

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function isoAt(offsetMs) {
  return new Date(START_MS + offsetMs).toISOString();
}

function sessionsPath() {
  return join(temp.dir, 'sessions.json');
}

async function openStore({ clock = createManualClock(START_ISO), fs } = {}) {
  const logger = createLogger({ sink: (line) => logLines.push(line) });
  const store = createSessionStore({
    storeDir: temp.dir,
    clock,
    logger,
    renameRetryDelaysMs: TEST_TIMINGS.renameRetryDelaysMs,
    ...(fs ? { fs } : {}),
  });
  stores.push(store);
  await store.load();
  return store;
}

function call(store, method, ...args) {
  return new Promise((resolve, reject) => {
    store[method](...args, (error, value) => (error ? reject(error) : resolve(value)));
  });
}

/** Session data as IAM's sign-in stores it, signed in at createdAtIso. */
function sessionData({
  userId = USER_ID,
  createdAtIso = START_ISO,
  lifetimeMs = 8 * HOUR_MS,
  lastActivityAtIso = createdAtIso,
  userAgent = 'GroundlineTest/1.0',
  extra = {},
} = {}) {
  const absoluteExpiresAtIso = new Date(Date.parse(createdAtIso) + lifetimeMs).toISOString();
  return {
    cookie: { originalMaxAge: lifetimeMs, expires: absoluteExpiresAtIso, httpOnly: true, path: '/', sameSite: 'lax', secure: false },
    userId,
    provider: 'local',
    epoch: 1,
    createdAtIso,
    absoluteExpiresAtIso,
    lastActivityAtIso,
    userAgent,
    ...extra,
  };
}

/** Every object in the parsed file that carries sidHash, with the key it sits under. */
function fileEntries(parsed) {
  const out = [];
  (function walk(node, key) {
    if (Array.isArray(node)) {
      node.forEach((child, i) => walk(child, i));
    } else if (node && typeof node === 'object') {
      if (typeof node.sidHash === 'string') {
        out.push({ key, record: node });
        return;
      }
      for (const [k, child] of Object.entries(node)) walk(child, k);
    }
  })(parsed, null);
  return out;
}

async function readSessionsFile() {
  const text = await readFile(sessionsPath(), 'utf8');
  return { text, parsed: JSON.parse(text), entries: fileEntries(JSON.parse(text)) };
}

async function fileRecordFor(sid) {
  const { entries } = await readSessionsFile();
  return entries.find((e) => e.record.sidHash === sha256Hex(sid))?.record ?? null;
}

describe('file and atomic writes', () => {
  // @spec IAM-STORE-001
  it('is an express-session Store that writes <storeDir>/sessions.json through the atomic writer', async () => {
    const fs = createFaultyFs();
    const store = await openStore({ fs });
    expect(store).toBeInstanceOf(session.Store);
    fs.reset();
    await call(store, 'set', SID_A, sessionData());
    const tmpPath = join(temp.dir, `sessions.json.tmp-${process.pid}`);
    const tmpWrites = fs.calls.filter((c) => c.path === tmpPath && (c.op === 'open' || c.op === 'writeFile'));
    expect(tmpWrites.length).toBeGreaterThan(0);
    const renames = fs.calls.filter((c) => c.op === 'rename');
    expect(renames).toEqual([expect.objectContaining({ path: tmpPath, to: sessionsPath() })]);
    expect(await fileRecordFor(SID_A)).not.toBeNull();
  });

  // @spec IAM-STORE-002
  it('keeps sessions.json beside the store, outside data.json and backups/', async () => {
    const store = await openStore();
    await call(store, 'set', SID_A, sessionData());
    const names = await readdir(temp.dir);
    expect(names).toContain('sessions.json');
    expect(names.filter((n) => n.startsWith('sessions'))).toEqual(['sessions.json']);
    const backups = await readdir(temp.backupsDir).catch((error) => (error.code === 'ENOENT' ? [] : Promise.reject(error)));
    expect(backups.filter((n) => n.includes('session'))).toEqual([]);
  });
});

describe('records', () => {
  // @spec IAM-STORE-004
  it('keys each record by the SHA-256 hex of the session ID and never writes the raw ID', async () => {
    const store = await openStore();
    await call(store, 'set', SID_A, sessionData());
    await call(store, 'set', SID_B, sessionData({ userId: OTHER_USER_ID }));
    const { text, entries } = await readSessionsFile();
    expect(text).not.toContain(SID_A);
    expect(text).not.toContain(SID_B);
    expect(entries.map((e) => e.record.sidHash).sort()).toEqual([sha256Hex(SID_A), sha256Hex(SID_B)].sort());
    for (const { key, record } of entries) {
      expect(record.sidHash).toMatch(/^[0-9a-f]{64}$/);
      if (typeof key === 'string') expect(key).toBe(record.sidHash);
    }
  });

  // @spec IAM-STORE-005, IAM-STORE-006, IAM-STORE-007
  it('stores exactly the eight record fields, no role, program, name or email, and a userAgent cut to 120 characters', async () => {
    const store = await openStore();
    const data = sessionData({
      userAgent: LONG_UA,
      extra: { role: 'administrator', programCodes: ['HAVEN'], name: 'Grace Testadmin', email: 'grace.admin@test.local' },
    });
    await call(store, 'set', SID_A, data);
    const { text } = await readSessionsFile();
    const record = await fileRecordFor(SID_A);
    expect(Object.keys(record).sort()).toEqual(RECORD_KEYS);
    expect(record).toEqual({
      sidHash: sha256Hex(SID_A),
      userId: USER_ID,
      provider: 'local',
      epoch: 1,
      createdAtIso: START_ISO,
      absoluteExpiresAtIso: '2026-10-05T22:00:00.000Z',
      lastActivityAtIso: START_ISO,
      userAgent: LONG_UA.slice(0, 120),
    });
    expect(record.userAgent).toHaveLength(120);
    for (const leaked of ['administrator', 'HAVEN', 'Grace Testadmin', 'grace.admin@test.local', '"role"', '"email"', '"name"', '"programCodes"']) {
      expect(text).not.toContain(leaked);
    }
  });

  // @spec IAM-STORE-007
  it('keeps a userAgent of 120 characters or fewer unchanged', async () => {
    const store = await openStore();
    const ua120 = 'U'.repeat(120);
    await call(store, 'set', SID_A, sessionData({ userAgent: ua120 }));
    await call(store, 'set', SID_B, sessionData({ userAgent: 'Short UA' }));
    expect((await fileRecordFor(SID_A)).userAgent).toBe(ua120);
    expect((await fileRecordFor(SID_B)).userAgent).toBe('Short UA');
  });

  // @spec IAM-STORE-005, IAM-STORE-010
  it('returns the session from memory with its record fields and a cookie', async () => {
    const store = await openStore();
    await call(store, 'set', SID_A, sessionData());
    const got = await call(store, 'get', SID_A);
    expect(got).toMatchObject({
      userId: USER_ID,
      provider: 'local',
      epoch: 1,
      createdAtIso: START_ISO,
      absoluteExpiresAtIso: '2026-10-05T22:00:00.000Z',
      lastActivityAtIso: START_ISO,
    });
    expect(got.cookie).toBeTypeOf('object');
    expect((await call(store, 'get', 'no-such-session-id')) ?? null).toBeNull();
  });
});

describe('activity', () => {
  // @spec IAM-STORE-008, IAM-STORE-009
  it('updates lastActivityAtIso in memory at once and in the file only after 60 s on the clock', async () => {
    const clock = createManualClock(START_ISO);
    const store = await openStore({ clock });
    await call(store, 'set', SID_A, sessionData());
    expect((await fileRecordFor(SID_A)).lastActivityAtIso).toBe(START_ISO);

    clock.advance(10_000);
    await call(store, 'touch', SID_A, sessionData({ lastActivityAtIso: isoAt(10_000) }));
    expect((await call(store, 'get', SID_A)).lastActivityAtIso).toBe('2026-10-05T14:00:10.000Z');
    expect((await fileRecordFor(SID_A)).lastActivityAtIso).toBe(START_ISO);

    clock.set(isoAt(59_000));
    await call(store, 'touch', SID_A, sessionData({ lastActivityAtIso: isoAt(59_000) }));
    expect((await call(store, 'get', SID_A)).lastActivityAtIso).toBe('2026-10-05T14:00:59.000Z');
    expect((await fileRecordFor(SID_A)).lastActivityAtIso).toBe(START_ISO);

    clock.set(isoAt(61_000));
    await call(store, 'touch', SID_A, sessionData({ lastActivityAtIso: isoAt(61_000) }));
    expect((await call(store, 'get', SID_A)).lastActivityAtIso).toBe('2026-10-05T14:01:01.000Z');
    expect((await fileRecordFor(SID_A)).lastActivityAtIso).toBe('2026-10-05T14:01:01.000Z');
  });

  // @spec IAM-STORE-009
  it('writes activity again only after another 60 s have passed since that write', async () => {
    const clock = createManualClock(START_ISO);
    const store = await openStore({ clock });
    await call(store, 'set', SID_A, sessionData());
    clock.set(isoAt(61_000));
    await call(store, 'touch', SID_A, sessionData({ lastActivityAtIso: isoAt(61_000) }));
    clock.set(isoAt(100_000));
    await call(store, 'touch', SID_A, sessionData({ lastActivityAtIso: isoAt(100_000) }));
    expect((await fileRecordFor(SID_A)).lastActivityAtIso).toBe('2026-10-05T14:01:01.000Z');
    clock.set(isoAt(122_000));
    await call(store, 'touch', SID_A, sessionData({ lastActivityAtIso: isoAt(122_000) }));
    expect((await fileRecordFor(SID_A)).lastActivityAtIso).toBe('2026-10-05T14:02:02.000Z');
  });

  // @spec IAM-STORE-010
  it('keeps serving sessions from memory when the file changes under it while running', async () => {
    const store = await openStore();
    await call(store, 'set', SID_A, sessionData());
    await writeFile(sessionsPath(), '{}', 'utf8');
    const got = await call(store, 'get', SID_A);
    expect(got).toMatchObject({ userId: USER_ID, epoch: 1 });
  });
});

describe('startup', () => {
  // @spec IAM-STORE-011
  it('starts with no sessions and a clean condition when sessions.json is missing', async () => {
    const store = await openStore();
    expect((await call(store, 'get', SID_A)) ?? null).toBeNull();
    const condition = store.condition();
    expect(condition.degraded).toBe(false);
    expect(condition.details).toEqual({ resetAtStartup: false, droppedRecords: 0, failedWrites: 0 });
  });

  // @spec IAM-STORE-003
  it('reloads unexpired sessions written by an earlier store on the same directory', async () => {
    const first = await openStore();
    await call(first, 'set', SID_A, sessionData());
    await call(first, 'set', SID_B, sessionData({ userId: OTHER_USER_ID, userAgent: LONG_UA }));
    await first.close();

    const second = await openStore({ clock: createManualClock(isoAt(2 * HOUR_MS)) });
    expect(await call(second, 'get', SID_A)).toMatchObject({
      userId: USER_ID,
      provider: 'local',
      epoch: 1,
      createdAtIso: START_ISO,
      absoluteExpiresAtIso: '2026-10-05T22:00:00.000Z',
    });
    expect(await call(second, 'get', SID_B)).toMatchObject({ userId: OTHER_USER_ID, userAgent: LONG_UA.slice(0, 120) });
    expect(second.condition().details).toEqual({ resetAtStartup: false, droppedRecords: 0, failedWrites: 0 });
  });

  // @spec IAM-STORE-003
  it('does not reload a session whose absolute deadline passed while the server was down', async () => {
    const first = await openStore();
    await call(first, 'set', SID_A, sessionData({ lifetimeMs: 1 * HOUR_MS }));
    await call(first, 'set', SID_B, sessionData());
    await first.close();

    const second = await openStore({ clock: createManualClock(isoAt(2 * HOUR_MS)) });
    expect((await call(second, 'get', SID_A)) ?? null).toBeNull();
    expect(await call(second, 'get', SID_B)).toMatchObject({ userId: USER_ID });
    expect(second.condition().details.droppedRecords).toBe(0);
  });

  // @spec IAM-STORE-012
  it('renames a corrupt file to sessions.corrupt-20261005T140000Z.json, starts empty, logs it and reports resetAtStartup', async () => {
    const corruptText = '{ "sessions": [ { "sidHash": ';
    await writeFile(sessionsPath(), corruptText, 'utf8');
    const store = await openStore();

    const names = await readdir(temp.dir);
    expect(names).toContain('sessions.corrupt-20261005T140000Z.json');
    expect(await readFile(join(temp.dir, 'sessions.corrupt-20261005T140000Z.json'), 'utf8')).toBe(corruptText);
    if (names.includes('sessions.json')) {
      expect(fileEntries(JSON.parse(await readFile(sessionsPath(), 'utf8')))).toEqual([]);
    }
    expect((await call(store, 'get', SID_A)) ?? null).toBeNull();

    const condition = store.condition();
    expect(condition.details.resetAtStartup).toBe(true);
    expect(condition.details.droppedRecords).toBe(0);
    expect(condition.details.failedWrites).toBe(0);
    expect(condition.degraded).toBe(false);
    expectNoEmDash(condition);

    const logged = logLines.filter((l) => l.level === 'warn' || l.level === 'error');
    expect(logged.some((l) => JSON.stringify(l).includes('sessions.corrupt-20261005T140000Z.json'))).toBe(true);
  });

  // @spec IAM-STORE-012
  it('accepts new sessions after a reset and writes a fresh sessions.json', async () => {
    await writeFile(sessionsPath(), 'not json at all', 'utf8');
    const store = await openStore();
    await call(store, 'set', SID_C, sessionData());
    expect(await fileRecordFor(SID_C)).toMatchObject({ userId: USER_ID });
  });

  // @spec IAM-STORE-013
  it('drops two records of unknown shape, keeps the valid one and reports droppedRecords 2', async () => {
    const first = await openStore();
    await call(first, 'set', SID_A, sessionData());
    await call(first, 'set', SID_B, sessionData({ userId: OTHER_USER_ID }));
    await call(first, 'set', SID_C, sessionData());
    await first.close();

    const parsed = JSON.parse(await readFile(sessionsPath(), 'utf8'));
    const byHash = new Map(fileEntries(parsed).map((e) => [e.record.sidHash, e.record]));
    delete byHash.get(sha256Hex(SID_B)).userId;
    byHash.get(sha256Hex(SID_C)).epoch = 'one';
    await writeFile(sessionsPath(), JSON.stringify(parsed, null, 2), 'utf8');

    const second = await openStore();
    expect(await call(second, 'get', SID_A)).toMatchObject({ userId: USER_ID, epoch: 1 });
    expect((await call(second, 'get', SID_B)) ?? null).toBeNull();
    expect((await call(second, 'get', SID_C)) ?? null).toBeNull();
    const condition = second.condition();
    expect(condition.details).toEqual({ resetAtStartup: false, droppedRecords: 2, failedWrites: 0 });
    expect(condition.degraded).toBe(false);
  });
});

describe('write failures', () => {
  // @spec IAM-STORE-014, IAM-STORE-015
  it('records a failed write in the condition without failing the caller, then retries on the next flush', async () => {
    const fs = createFaultyFs();
    const store = await openStore({ fs });
    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: (p) => String(p).includes('sessions.json.tmp') });

    await call(store, 'set', SID_A, sessionData()); // rejects, failing the test, if the write error reaches the caller
    expect(fs.failures).toBe(1);

    const failed = store.condition();
    expect(failed.degraded).toBe(true);
    expect(failed.details.failedWrites).toBe(1);
    expect(failed.details.resetAtStartup).toBe(false);
    expect(failed.message).toBeTypeOf('string');
    expect(failed.message.length).toBeGreaterThan(0);
    expectNoEmDash(failed);
    expect(await call(store, 'get', SID_A)).toMatchObject({ userId: USER_ID });

    await store.flush();
    expect(await fileRecordFor(SID_A)).toMatchObject({ userId: USER_ID, sidHash: sha256Hex(SID_A) });
    expect(store.condition().degraded).toBe(false);
    expect(fs.calls.filter((c) => c.op === 'rename' && !c.failed).length).toBeGreaterThan(0);
  });

  // @spec IAM-STORE-015
  it('lets touch call back without an error while the file write fails', async () => {
    const clock = createManualClock(START_ISO);
    const fs = createFaultyFs();
    const store = await openStore({ clock, fs });
    await call(store, 'set', SID_A, sessionData());
    fs.setFail('rename', { code: 'EACCES', times: 10, match: (p) => String(p).includes('sessions.json.tmp') });
    clock.set(isoAt(61_000));
    await call(store, 'touch', SID_A, sessionData({ lastActivityAtIso: isoAt(61_000) })); // rejects, failing the test, if the write error reaches the caller
    expect((await call(store, 'get', SID_A)).lastActivityAtIso).toBe('2026-10-05T14:01:01.000Z');
    expect(store.condition().degraded).toBe(true);
    expect(store.condition().details.failedWrites).toBe(1);
  });
});
