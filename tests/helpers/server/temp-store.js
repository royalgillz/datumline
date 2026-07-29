// Temporary store directories for server and API tests.
// Every path a test needs (lockfile, backups/, sibling files) is derived from
// dirname(dataPath), the same rule the server follows, so a test touches
// nothing outside its own directory.
// @spec DATA-SEAM-003, DATA-BACKUP-009, DATA-LOCK-001

import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { START_ISO } from './timings.js';

const BACKUP_NAME_RE = /^data-(\d{8}T\d{6}Z)-([a-z]+)\.json$/;
const RETRYABLE_RM_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);

/**
 * Creates a fresh directory under os.tmpdir() for one test's store.
 * @param {{ prefix?: string }} [options]
 * @returns {Promise<{ dir: string, dataPath: string, lockPath: string, backupsDir: string, cleanup: () => Promise<void> }>}
 */
export async function makeTempStoreDir({ prefix = 'groundline-test-' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const dataPath = join(dir, 'data.json');
  const storeDir = dirname(dataPath);
  const lockPath = join(storeDir, 'data.json.lock');
  const backupsDir = join(storeDir, 'backups');
  let cleaned = false;
  async function cleanup() {
    if (cleaned) return;
    await removeWithRetry(dir);
    cleaned = true;
  }
  return { dir, dataPath, lockPath, backupsDir, cleanup };
}

/**
 * Removes a directory tree, retrying while Windows still holds a handle.
 * @param {string} dir
 * @param {{ attempts?: number, delayMs?: number }} [options]
 */
export async function removeWithRetry(dir, { attempts = 10, delayMs = 100 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE_RM_CODES.has(error?.code)) throw error;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

/**
 * Writes a store file. A string is written as given (for corrupt files);
 * anything else is serialized with 2-space indentation, like the server.
 * @param {string} dataPath
 * @param {object | string} documentOrText
 */
export async function writeStoreFile(dataPath, documentOrText) {
  await mkdir(dirname(dataPath), { recursive: true });
  const text = typeof documentOrText === 'string' ? documentOrText : JSON.stringify(documentOrText, null, 2);
  await writeFile(dataPath, text, 'utf8');
}

/**
 * Reads and parses the store file.
 * @param {string} dataPath
 * @returns {Promise<object>}
 */
export async function readStoreFile(dataPath) {
  return JSON.parse(await readFile(dataPath, 'utf8'));
}

/**
 * Reads the store file as text, for byte-level comparisons.
 * @param {string} dataPath
 */
export async function readStoreText(dataPath) {
  return readFile(dataPath, 'utf8');
}

/**
 * Writes a file beside the store (for example the fixture's fixture.json or
 * IAM's credentials.json). Objects are serialized as JSON.
 * @param {string} dataPath
 * @param {string} name
 * @param {object | string} content
 */
export async function writeSiblingFile(dataPath, name, content) {
  const target = join(dirname(dataPath), name);
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  await writeFile(target, text, 'utf8');
  return target;
}

/**
 * Converts a backup stamp `yyyymmddThhmmssZ` to an ISO instant.
 * @param {string} stamp
 */
export function backupStampToIso(stamp) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp);
  if (!m) throw new TypeError(`Not a backup stamp: ${stamp}`);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
}

/**
 * Lists the backups in `<dir>/backups` whose names follow
 * `data-<yyyymmddThhmmssZ>-<kind>.json`, oldest first.
 * @param {string} dir the store directory
 * @returns {Promise<{ name: string, kind: string, stampIso: string }[]>}
 */
export async function listBackups(dir) {
  let names;
  try {
    names = await readdir(join(dir, 'backups'));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .map((name) => {
      const m = BACKUP_NAME_RE.exec(name);
      return m ? { name, kind: m[2], stampIso: backupStampToIso(m[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Writes a lockfile as the server would, so a test can simulate another
 * process (live or dead pid, same or other host).
 * @param {string} lockPath
 * @param {{ pid?: number, host?: string, startedAtIso?: string }} [lock]
 */
export async function writeLockFile(lockPath, { pid = process.pid, host = hostname(), startedAtIso = START_ISO } = {}) {
  await mkdir(dirname(lockPath), { recursive: true });
  await writeFile(lockPath, JSON.stringify({ pid, host, startedAtIso }), 'utf8');
}

/**
 * Lists every file under `dir`, recursively, as sorted paths relative to
 * `dir` with forward slashes.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function snapshotDir(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath ?? entry.path, entry.name)).split(sep).join('/'))
    .sort();
}

/**
 * True when `path` resolves inside `dir` (or is `dir`).
 * @param {string} dir
 * @param {string} path
 */
export function isWithinDir(dir, path) {
  const rel = relative(resolve(dir), resolve(String(path)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
