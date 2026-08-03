// The session store over sessions.json (identity-access design: Sessions >
// Session store, Health conditions; Code modules `server/iam/session-store.js`;
// data-platform design: Module Map `server/repo/json-store.js` writeFileAtomic).
//
// An express-session Store whose in-memory map is authoritative while the
// server runs; `<storeDir>/sessions.json` is a restart cache, separate from the
// data store so data backups never hold session material. Each record is
// keyed by `sidHash`, the SHA-256 hex of the session ID: the raw ID exists only
// in the signed cookie. A record holds exactly `sidHash`, `userId`,
// `provider`, `epoch`, `createdAtIso`, `absoluteExpiresAtIso`,
// `lastActivityAtIso` and `userAgent` (first 120 characters), never a role,
// program, name or email.
//
// Writes: a new or destroyed session is written at once; activity is kept in
// memory at once and written at most every 60 seconds on the server clock
// (and by a background flush at the same pace). A failed write never fails
// the caller: it is recorded in the `iam.sessions` health condition and
// retried on the next flush.
//
// Startup: a missing file starts empty; a file that fails to parse is renamed
// to `sessions.corrupt-<yyyymmddThhmmssZ>.json` (logged, `resetAtStartup`);
// records of unknown shape are dropped and counted (`droppedRecords`); records
// whose absolute deadline has passed are not reloaded.
//
// File layout: { schemaVersion: 1, sessions: { <sidHash>: record } }.
//
// Exports: createSessionStore({ storeDir, clock, fs, logger, renameRetryDelaysMs })
// returning the Store with, beside express-session's get, set, touch, destroy,
// all, length and clear:
//   load()                     reads the file once at startup
//   flush()                    writes now when memory differs from the file; never rejects
//   close()                    writes pending changes and stops the flush timer
//   condition()                the iam.sessions condition { degraded, message, details }
//   peek(sid), peekByHash(h)   a copy of one record, or null (no expiry check)
//   recordActivity(sid, iso)   lastActivityAtIso in memory, written at most every 60 s
//   destroyByHash(h)           removes one record
//   destroyUserSessions(userId, { exceptSessionId }) removes a user's records (count)
//   sessionsOfUser(userId)     copies of a user's records
//   pruneExpired({ nowMs, idleTimeoutMs }) removes records past a deadline (count)
//   hashSessionId(sid)         the SHA-256 hex of a session ID (also exported)
// @spec IAM-STORE-001, IAM-STORE-002, IAM-STORE-003, IAM-STORE-004, IAM-STORE-005, IAM-STORE-006, IAM-STORE-007, IAM-STORE-008, IAM-STORE-009, IAM-STORE-010, IAM-STORE-011, IAM-STORE-012, IAM-STORE-013, IAM-STORE-014, IAM-STORE-015, IAM-BOOT-007, DATA-STORE-009

import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';

import session from 'express-session';

import { DEFAULT_RENAME_RETRY_DELAYS_MS, writeFileAtomic } from '../repo/json-store.js';

const FILE_NAME = 'sessions.json';
const SCHEMA_VERSION = 1;
const USER_AGENT_MAX = 120;
const ACTIVITY_WRITE_EVERY_MS = 60 * 1000;
const SID_HASH_RE = /^[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const RECORD_FIELDS = Object.freeze([
  'sidHash',
  'userId',
  'provider',
  'epoch',
  'createdAtIso',
  'absoluteExpiresAtIso',
  'lastActivityAtIso',
  'userAgent',
]);

/**
 * The SHA-256 hex of a session ID: the key of its record.
 * @param {string} sid
 */
// @spec IAM-STORE-004
export function hashSessionId(sid) {
  return createHash('sha256').update(String(sid), 'utf8').digest('hex');
}

function isIso(value) {
  return typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
}

function truncateUserAgent(value) {
  return typeof value === 'string' ? value.slice(0, USER_AGENT_MAX) : '';
}

/** `yyyymmddThhmmssZ` for an ISO instant. */
function compactStamp(iso) {
  return iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

/**
 * The record of a well-formed session, or null for one of unknown shape.
 * @param {unknown} raw
 */
// @spec IAM-STORE-005, IAM-STORE-013
function recordFromFile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { sidHash, userId, provider, epoch, createdAtIso, absoluteExpiresAtIso, lastActivityAtIso, userAgent } = raw;
  if (typeof sidHash !== 'string' || !SID_HASH_RE.test(sidHash)) return null;
  if (typeof userId !== 'string' || userId.length === 0) return null;
  if (typeof provider !== 'string' || provider.length === 0) return null;
  if (!Number.isSafeInteger(epoch) || epoch < 1) return null;
  if (!isIso(createdAtIso) || !isIso(absoluteExpiresAtIso) || !isIso(lastActivityAtIso)) return null;
  if (typeof userAgent !== 'string') return null;
  return { sidHash, userId, provider, epoch, createdAtIso, absoluteExpiresAtIso, lastActivityAtIso, userAgent: truncateUserAgent(userAgent) };
}

/** Every candidate record object in the parsed file (an object keyed by hash, or an array). */
function rawRecordsOf(parsed) {
  const container = parsed?.sessions;
  if (Array.isArray(container)) return container;
  if (container && typeof container === 'object') return Object.values(container);
  return [];
}

/**
 * The record IAM stores for session data, keeping exactly the designed
 * fields. Values the data does not carry fall back to the current record.
 */
// @spec IAM-STORE-005, IAM-STORE-006, IAM-STORE-007
function recordFromSessionData(sidHash, data, current, nowIso) {
  const pick = (key, check) => (check(data?.[key]) ? data[key] : current?.[key]);
  const record = {
    sidHash,
    userId: pick('userId', (v) => typeof v === 'string' && v.length > 0),
    provider: pick('provider', (v) => typeof v === 'string' && v.length > 0),
    epoch: pick('epoch', (v) => Number.isSafeInteger(v) && v >= 1),
    createdAtIso: pick('createdAtIso', isIso) ?? nowIso,
    absoluteExpiresAtIso: pick('absoluteExpiresAtIso', isIso),
    lastActivityAtIso: pick('lastActivityAtIso', isIso) ?? nowIso,
    userAgent: truncateUserAgent(pick('userAgent', (v) => typeof v === 'string') ?? ''),
  };
  return record;
}

function isCompleteRecord(record) {
  return recordFromFile(record) !== null;
}

function plainRecord(record) {
  const out = {};
  for (const key of RECORD_FIELDS) out[key] = record[key];
  return out;
}

/** The express-session cookie object for a record (not stored in the file). */
function cookieFor(record, kept) {
  if (kept && typeof kept === 'object') return { ...kept };
  const lifetimeMs = Date.parse(record.absoluteExpiresAtIso) - Date.parse(record.createdAtIso);
  return {
    originalMaxAge: Number.isFinite(lifetimeMs) ? lifetimeMs : null,
    expires: record.absoluteExpiresAtIso,
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
  };
}

function callBack(cb, error, value) {
  if (typeof cb !== 'function') return;
  try {
    cb(error ?? null, value);
  } catch {
    // A caller's callback that throws must not break the store.
  }
}

/**
 * Creates the session store.
 * @param {{
 *   storeDir: string,
 *   clock: { nowMs: () => number, nowIso: () => string },
 *   fs?: object,
 *   logger?: { info?: Function, warn?: Function, error?: Function },
 *   renameRetryDelaysMs?: number[],
 * }} options
 */
// @spec IAM-STORE-001, IAM-STORE-010
export function createSessionStore({ storeDir, clock, fs = nodeFs, logger = null, renameRetryDelaysMs = DEFAULT_RENAME_RETRY_DELAYS_MS } = {}) {
  if (typeof storeDir !== 'string' || storeDir.length === 0) throw new TypeError('createSessionStore needs the store directory.');
  if (!clock || typeof clock.nowMs !== 'function' || typeof clock.nowIso !== 'function') {
    throw new TypeError('createSessionStore needs a clock with nowMs() and nowIso().');
  }
  const adapter = fs ?? nodeFs;
  const path = join(storeDir, FILE_NAME);

  /** sidHash -> record (the authoritative map). */
  const sessions = new Map();
  /** sidHash -> express-session cookie object kept in memory only. */
  const cookies = new Map();

  let dirty = false;
  let lastWriteMs = null;
  let lastWriteFailed = false;
  let failedWrites = 0;
  let resetAtStartup = false;
  let droppedRecords = 0;
  let writeChain = Promise.resolve();
  let timer = null;
  let closed = false;

  // --- file writes -------------------------------------------------------------------

  function documentText() {
    const out = {};
    for (const [hash, record] of sessions) out[hash] = plainRecord(record);
    return `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, sessions: out }, null, 2)}\n`;
  }

  /**
   * Queues one write of the current map. Writes run one at a time (they share
   * one temporary file name). Resolves to true when the write succeeded;
   * never rejects.
   */
  // @spec IAM-STORE-001, IAM-STORE-014, IAM-STORE-015
  function writeNow() {
    const run = async () => {
      const text = documentText();
      dirty = false;
      try {
        await writeFileAtomic(path, text, { fs: adapter, renameRetryDelaysMs });
        lastWriteMs = clock.nowMs();
        lastWriteFailed = false;
        return true;
      } catch (error) {
        dirty = true;
        lastWriteFailed = true;
        failedWrites += 1;
        lastWriteMs = clock.nowMs();
        logger?.warn?.('The session file could not be written; sessions stay in memory and the write is retried.', {
          details: { file: FILE_NAME, code: error?.code ?? null, message: String(error?.message ?? error) },
        });
        return false;
      }
    };
    const next = writeChain.then(run, run);
    writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Writes when memory differs from the last successful write. Never rejects. */
  async function flush() {
    if (!dirty) {
      await writeChain;
      if (!dirty) return;
    }
    await writeNow();
  }

  function activityWriteDue() {
    return lastWriteMs === null || clock.nowMs() - lastWriteMs >= ACTIVITY_WRITE_EVERY_MS;
  }

  function startTimer() {
    if (timer || closed) return;
    timer = setInterval(() => {
      if (dirty && activityWriteDue()) void writeNow();
    }, ACTIVITY_WRITE_EVERY_MS);
    timer.unref?.();
  }

  // --- startup -----------------------------------------------------------------------

  async function setAside(text) {
    const name = `sessions.corrupt-${compactStamp(clock.nowIso())}.json`;
    try {
      await adapter.rename(path, join(storeDir, name));
      logger?.warn?.(`The session file could not be read and was renamed to ${name}; everyone signs in again.`, {
        details: { file: FILE_NAME, renamedTo: name },
      });
    } catch (error) {
      logger?.error?.(`The session file could not be read and could not be renamed to ${name}; it will be replaced.`, {
        details: { file: FILE_NAME, renamedTo: name, code: error?.code ?? null, length: typeof text === 'string' ? text.length : null },
      });
    }
  }

  /** Reads sessions.json once at startup. */
  // @spec IAM-STORE-003, IAM-STORE-011, IAM-STORE-012, IAM-STORE-013
  async function load() {
    sessions.clear();
    cookies.clear();
    let text;
    try {
      text = await adapter.readFile(path, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        startTimer();
        return;
      }
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('The session file is not a JSON object.');
    } catch {
      resetAtStartup = true;
      await setAside(text);
      startTimer();
      return;
    }
    const nowMs = clock.nowMs();
    for (const raw of rawRecordsOf(parsed)) {
      const record = recordFromFile(raw);
      if (!record) {
        droppedRecords += 1;
        continue;
      }
      if (Date.parse(record.absoluteExpiresAtIso) < nowMs) continue;
      sessions.set(record.sidHash, record);
    }
    if (droppedRecords > 0) {
      logger?.warn?.(`The session file held ${droppedRecords} session record(s) of unknown shape; they were dropped.`, {
        details: { file: FILE_NAME, droppedRecords },
      });
    }
    startTimer();
  }

  // --- the Store ---------------------------------------------------------------------

  class GroundlineSessionStore extends session.Store {
    /** express-session: the session data for `sid`, or null. */
    get(sid, cb) {
      const hash = hashSessionId(sid);
      const record = sessions.get(hash);
      callBack(cb, null, record ? { cookie: cookieFor(record, cookies.get(hash)), ...plainRecord(record) } : null);
    }

    /** express-session: stores the session and writes the file before calling back. */
    // @spec IAM-STORE-001, IAM-STORE-004, IAM-STORE-005, IAM-STORE-015
    set(sid, data, cb) {
      const hash = hashSessionId(sid);
      const record = recordFromSessionData(hash, data, sessions.get(hash), clock.nowIso());
      if (!isCompleteRecord(record)) {
        callBack(cb, new TypeError('A session needs userId, provider, epoch and absoluteExpiresAtIso.'));
        return;
      }
      sessions.set(hash, record);
      if (data?.cookie && typeof data.cookie === 'object') cookies.set(hash, { ...data.cookie });
      dirty = true;
      writeNow().then(() => callBack(cb, null));
    }

    /** express-session: keeps activity in memory; writes only when 60 s have passed since the last write. */
    // @spec IAM-STORE-008, IAM-STORE-009, IAM-STORE-015
    touch(sid, data, cb) {
      const iso = isIso(data?.lastActivityAtIso) ? data.lastActivityAtIso : clock.nowIso();
      recordActivity(sid, iso).then(() => callBack(cb, null));
    }

    /** express-session: removes the session and writes the file before calling back. */
    destroy(sid, cb) {
      destroyByHash(hashSessionId(sid)).then(() => callBack(cb, null));
    }

    all(cb) {
      const out = {};
      for (const [hash, record] of sessions) out[hash] = { cookie: cookieFor(record, cookies.get(hash)), ...plainRecord(record) };
      callBack(cb, null, out);
    }

    length(cb) {
      callBack(cb, null, sessions.size);
    }

    clear(cb) {
      sessions.clear();
      cookies.clear();
      dirty = true;
      writeNow().then(() => callBack(cb, null));
    }
  }

  const store = new GroundlineSessionStore();

  // --- IAM's direct access -------------------------------------------------------------

  /**
   * Sets lastActivityAtIso in memory at once; writes the file only when 60 s
   * or more have passed on the clock since it was last written. Never rejects.
   */
  // @spec IAM-STORE-008, IAM-STORE-009
  function recordActivity(sid, iso = clock.nowIso()) {
    const hash = hashSessionId(sid);
    const record = sessions.get(hash);
    if (!record || !isIso(iso)) return Promise.resolve(false);
    if (record.lastActivityAtIso !== iso) {
      sessions.set(hash, { ...record, lastActivityAtIso: iso });
      dirty = true;
    }
    if (dirty && activityWriteDue()) return writeNow();
    return Promise.resolve(true);
  }

  function peekByHash(hash) {
    const record = sessions.get(hash);
    return record ? plainRecord(record) : null;
  }

  /** Removes one record and writes the file. Resolves to true when a record was removed; never rejects. */
  async function destroyByHash(hash) {
    const existed = sessions.delete(hash);
    cookies.delete(hash);
    if (!existed) return false;
    dirty = true;
    await writeNow();
    return true;
  }

  /**
   * Moves one session record to a new epoch (the caller's session after an
   * own-password change) and writes the file. Resolves to true when the
   * record exists; never rejects.
   */
  // @spec IAM-PWD-014
  async function setEpoch(hash, epoch) {
    const record = sessions.get(hash);
    if (!record || !Number.isInteger(epoch)) return false;
    sessions.set(hash, { ...record, epoch });
    dirty = true;
    await writeNow();
    return true;
  }

  /** Removes every record of a user (except one session) and writes the file once. */
  async function destroyUserSessions(userId, { exceptSessionId = null } = {}) {
    let removed = 0;
    for (const [hash, record] of [...sessions]) {
      if (record.userId !== userId || hash === exceptSessionId) continue;
      sessions.delete(hash);
      cookies.delete(hash);
      removed += 1;
    }
    if (removed > 0) {
      dirty = true;
      await writeNow();
    }
    return removed;
  }

  /**
   * Removes every record past its absolute deadline, or past its idle
   * deadline when an idle timeout is given, and writes the file once.
   */
  // @spec IAM-STORE-016
  async function pruneExpired({ nowMs = clock.nowMs(), idleTimeoutMs = null } = {}) {
    let removed = 0;
    for (const [hash, record] of [...sessions]) {
      const absoluteGone = nowMs > Date.parse(record.absoluteExpiresAtIso);
      const idleGone = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 && nowMs > Date.parse(record.lastActivityAtIso) + idleTimeoutMs;
      if (!absoluteGone && !idleGone) continue;
      sessions.delete(hash);
      cookies.delete(hash);
      removed += 1;
    }
    if (removed > 0) {
      dirty = true;
      await writeNow();
    }
    return removed;
  }

  /** The `iam.sessions` health condition (PHI-free counts and flags only). */
  // @spec IAM-BOOT-007, IAM-STORE-012, IAM-STORE-013, IAM-STORE-014
  function condition() {
    let message;
    if (lastWriteFailed) message = 'The session file could not be written. Sessions stay in memory and the write is retried.';
    else if (resetAtStartup) message = 'The session file could not be read at startup and was set aside. Users sign in again.';
    else if (droppedRecords > 0) message = 'Some session records could not be read at startup and were dropped. Those users sign in again.';
    else message = 'The session file is written normally.';
    return {
      degraded: lastWriteFailed,
      message,
      details: { resetAtStartup, droppedRecords, failedWrites },
    };
  }

  /** Writes pending changes and stops the flush timer. */
  async function close() {
    closed = true;
    if (timer) clearInterval(timer);
    timer = null;
    await flush();
  }

  return Object.assign(store, {
    load,
    flush,
    close,
    condition,
    recordActivity,
    peek: (sid) => peekByHash(hashSessionId(sid)),
    peekByHash,
    destroyByHash,
    destroyUserSessions,
    setEpoch,
    sessionsOfUser: (userId) => [...sessions.values()].filter((r) => r.userId === userId).map(plainRecord),
    pruneExpired,
    hashSessionId,
    path,
  });
}
