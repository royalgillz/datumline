// The single-writer lock `data.json.lock` (data-platform design: Single-writer
// guarantee across processes; Module Map `server/repo/lockfile.js`).
//
// The server and every store script take the lock with exclusive create,
// holding `{ pid, host, startedAtIso }`. A lock held by a live process on this
// host is refused with the operator message; a lock written on this host by a
// process that is no longer alive is taken over (the caller logs a warning
// naming the dead pid from `takenOverFrom`); a lock written by another host
// name is refused and never taken over.
// @spec DATA-LOCK-001, DATA-LOCK-003, DATA-LOCK-004, DATA-LOCK-005, DATA-LOCK-006, DATA-SEAM-004

import * as nodeFs from 'node:fs/promises';
import { hostname } from 'node:os';

/** Reads of a lock file that is being written by its taker are retried this often. */
const READ_ATTEMPTS = 5;
const READ_RETRY_MS = 20;
const TAKEOVER_ATTEMPTS = 3;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * True when a process with this pid exists on this host.
 * @param {number} pid
 */
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function refusal(message, code, holder) {
  const error = new Error(message);
  error.code = code;
  if (holder) error.holder = holder;
  return error;
}

/** The operator message for a lock held by a live process on this host (DATA-LOCK-004). */
export function liveLockMessage(pid, startedAtIso) {
  return `Stop the Groundline server (pid ${pid}, started ${startedAtIso}) first, then run the command again.`;
}

async function tryCreate(fs, lockPath, text) {
  try {
    await fs.writeFile(lockPath, text, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

async function readHolder(fs, lockPath) {
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
    let text;
    try {
      text = await fs.readFile(lockPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return { gone: true };
      throw error;
    }
    try {
      const holder = JSON.parse(text);
      if (holder && typeof holder === 'object') return { holder };
    } catch {
      // The taker may still be writing the file; read it again shortly.
    }
    await delay(READ_RETRY_MS);
  }
  return { unreadable: true };
}

/**
 * Takes the store lock.
 * @param {{ lockPath: string, pid?: number, host?: string, nowIso: string, isAlive?: (pid: number) => boolean, fs?: object }} options
 * @returns {Promise<{ takenOverFrom: { pid: number, host: string, startedAtIso: string } | null }>}
 *   rejects with an Error whose message is the operator message when it refuses
 */
// @spec DATA-LOCK-001, DATA-LOCK-004, DATA-LOCK-005, DATA-LOCK-006
export async function acquireLock({ lockPath, pid = process.pid, host = hostname(), nowIso, isAlive = isProcessAlive, fs = nodeFs } = {}) {
  if (typeof lockPath !== 'string' || lockPath.length === 0) throw new TypeError('acquireLock needs the lock path.');
  const adapter = fs ?? nodeFs;
  const text = JSON.stringify({ pid, host, startedAtIso: nowIso });
  let takenOverFrom = null;

  for (let attempt = 0; attempt < TAKEOVER_ATTEMPTS; attempt += 1) {
    if (await tryCreate(adapter, lockPath, text)) return { takenOverFrom };

    const read = await readHolder(adapter, lockPath);
    if (read.gone) continue;
    if (read.unreadable) {
      throw refusal(
        `The store lock ${lockPath} could not be read. Make sure no Groundline server or store command is running, delete the lock file, then run the command again.`,
        'LOCK_UNREADABLE',
      );
    }
    const holder = read.holder;
    if (holder.host !== host) {
      throw refusal(
        `The store lock was written on another computer (${holder.host}, pid ${holder.pid}, started ${holder.startedAtIso}). Check that no Groundline process uses this store there, delete ${lockPath}, then run the command again.`,
        'LOCK_OTHER_HOST',
        holder,
      );
    }
    if (isAlive(holder.pid)) {
      throw refusal(liveLockMessage(holder.pid, holder.startedAtIso), 'LOCK_HELD', holder);
    }
    // A dead holder on this host: remove its lock and take it with exclusive create again.
    takenOverFrom = { pid: holder.pid, host: holder.host, startedAtIso: holder.startedAtIso };
    try {
      await adapter.unlink(lockPath);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  throw refusal(`The store lock ${lockPath} is changing hands. Run the command again.`, 'LOCK_CONTENDED');
}

/**
 * Removes the store lock. A missing lock is not an error.
 * @param {string} lockPath
 * @param {{ fs?: object }} [options]
 */
// @spec DATA-LOCK-001
export async function releaseLock(lockPath, { fs = nodeFs } = {}) {
  try {
    await (fs ?? nodeFs).unlink(lockPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

/**
 * The release used by the store scripts and iam:admin: when the script has already failed, a release
 * failure is logged as one line and the original error keeps propagating;
 * after success, the release failure rejects.
 * @param {string} lockPath
 * @param {{ failed: boolean, log: Function, fs?: object }} options
 */
// @spec DATA-LOCK-008
export async function releaseLockAfter(lockPath, { failed, log, fs = nodeFs }) {
  try {
    await releaseLock(lockPath, { fs });
  } catch (releaseError) {
    if (!failed) throw releaseError;
    log(`Also could not remove the store lock ${lockPath} (${releaseError?.message ?? releaseError}).`);
  }
}
