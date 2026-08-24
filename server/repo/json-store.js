// The JSON store: one document at DL_DATA_PATH, written atomically
// (data-platform design: Writer queue and commit steps 5 and 6, Test seams >
// File system; Module Map `server/repo/json-store.js`).
//
// writeFileAtomic writes `<name>.tmp-<pid>` in the target's directory, fsyncs
// its file descriptor, then renames it over the target. On Windows a rename
// failing with EPERM, EBUSY or EACCES is retried up to five times with the
// given delays (designed 20, 40, 80, 160 and 320 ms). Any failure deletes the
// temp file and leaves the target as it was. Every file operation goes
// through the fs/promises-compatible adapter, looked up at call time, so a
// test can make a write, fsync or rename fail; no synchronous call is made.
// @spec DATA-STORE-001, DATA-WRITE-010, DATA-WRITE-011, DATA-WRITE-012, DATA-WRITE-013, DATA-WRITE-018, DATA-SEAM-004

import * as nodeFs from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** The designed rename retry delays. */
export const DEFAULT_RENAME_RETRY_DELAYS_MS = Object.freeze([20, 40, 80, 160, 320]);

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeQuietly(fs, path) {
  try {
    await fs.unlink(path);
  } catch {
    // The temp file may not exist (open failed); nothing else to undo.
  }
}

async function renameWithRetry(fs, from, to, delays) {
  const retries = process.platform === 'win32' ? delays : [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      if (attempt >= retries.length || !RETRYABLE_RENAME_CODES.has(error?.code)) throw error;
      await delay(retries[attempt]);
    }
  }
}

/**
 * Writes `text` to `path` atomically: temp file in the same directory, fsync,
 * rename. Reused by IAM for the files it keeps beside the store.
 * @param {string} path
 * @param {string} text
 * @param {{ fs?: object, renameRetryDelaysMs?: number[] }} [options]
 */
// @spec DATA-WRITE-011, DATA-WRITE-012, DATA-WRITE-013
export async function writeFileAtomic(path, text, { fs = nodeFs, renameRetryDelaysMs = DEFAULT_RENAME_RETRY_DELAYS_MS } = {}) {
  const tmpPath = join(dirname(path), `${basename(path)}.tmp-${process.pid}`);
  let handle = null;
  try {
    handle = await fs.open(tmpPath, 'w');
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await renameWithRetry(fs, tmpPath, path, renameRetryDelaysMs ?? DEFAULT_RENAME_RETRY_DELAYS_MS);
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Closing after a failed write; the original error is the one to report.
      }
    }
    await removeQuietly(fs, tmpPath);
    throw error;
  }
}

/**
 * Creates the JSON store.
 * @param {{ path: string, fs?: object, renameRetryDelaysMs?: number[] }} options
 * @returns {{ load: () => Promise<object>, write: (document: object) => Promise<void> }}
 */
// @spec DATA-STORE-001, DATA-WRITE-010, DATA-SEAM-004
export function createJsonStore({ path, fs = nodeFs, renameRetryDelaysMs = DEFAULT_RENAME_RETRY_DELAYS_MS } = {}) {
  if (typeof path !== 'string' || path.length === 0) throw new TypeError('createJsonStore needs the store path.');
  const adapter = fs ?? nodeFs;

  /**
   * Reads and parses the store file. Rejects with the file system error
   * (code ENOENT when the file is missing) or with a SyntaxError when the
   * file is not JSON.
   */
  async function load() {
    const text = await adapter.readFile(path, 'utf8');
    return JSON.parse(text);
  }

  /** Serializes the document with 2-space indentation and writes it atomically. */
  async function write(document) {
    const text = `${JSON.stringify(document, null, 2)}\n`;
    await writeFileAtomic(path, text, { fs: adapter, renameRetryDelaysMs });
  }

  return { load, write };
}
