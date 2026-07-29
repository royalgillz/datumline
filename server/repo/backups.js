// Store backups (data-platform design: Backups; Module Map
// `server/repo/backups.js`).
//
// A backup is a byte copy of the committed `<storeDir>/data.json` (never of
// in-memory state), written to `<storeDir>/backups/` as
// `data-<yyyymmddThhmmssZ>-<kind>.json`. Rolling backups (`startup`,
// `interval`) are pruned to the newest `keep`; `preseed`, `premigration` and
// `prerestore` backups are never pruned automatically. newestParsableBackup
// finds the backup to name when the store file does not parse. Every file
// operation goes through the fs/promises-compatible adapter.
// @spec DATA-BACKUP-001, DATA-BACKUP-007, DATA-BACKUP-008, DATA-BACKUP-009, DATA-BACKUP-010, DATA-START-004, DATA-SEAM-004

import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';

/** Every backup kind (Backups table). */
export const BACKUP_KINDS = Object.freeze(['startup', 'interval', 'preseed', 'premigration', 'prerestore']);

/** The kinds pruned by retention. */
export const ROLLING_KINDS = Object.freeze(['startup', 'interval']);

const BACKUP_NAME_RE = /^data-(\d{8}T\d{6}Z)-([a-z]+)\.json$/;

/** The backups directory of a store directory. */
export function backupsDirOf(storeDir) {
  return join(storeDir, 'backups');
}

/** `2026-10-05T14:03:07.250Z` becomes `20261005T140307Z`. */
export function backupStamp(nowIso) {
  const iso = new Date(nowIso).toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

function stampToIso(stamp) {
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}.000Z`;
}

/** Parses a backup file name, or returns null for any other file. */
export function parseBackupName(name) {
  const match = BACKUP_NAME_RE.exec(name);
  if (!match || !BACKUP_KINDS.includes(match[2])) return null;
  return { name, kind: match[2], stampIso: stampToIso(match[1]) };
}

/**
 * The backups in `<storeDir>/backups`, oldest first.
 * @param {{ storeDir: string, fs?: object }} options
 * @returns {Promise<{ path: string, name: string, kind: string, stampIso: string }[]>}
 */
export async function listBackups({ storeDir, fs = nodeFs }) {
  const dir = backupsDirOf(storeDir);
  let names;
  try {
    names = await (fs ?? nodeFs).readdir(dir);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .map((name) => parseBackupName(String(name)))
    .filter(Boolean)
    .sort((a, b) => (a.stampIso === b.stampIso ? a.name.localeCompare(b.name) : a.stampIso < b.stampIso ? -1 : 1))
    .map((entry) => ({ path: join(dir, entry.name), ...entry }));
}

/**
 * Copies the committed store file into the backups directory.
 * @param {{ storeDir: string, kind: string, nowIso: string, fs?: object }} options
 * @returns {Promise<{ path: string, name: string, kind: string, stampIso: string }>}
 */
// @spec DATA-BACKUP-001, DATA-BACKUP-009, DATA-BACKUP-010
export async function writeBackup({ storeDir, kind, nowIso, fs = nodeFs }) {
  if (!BACKUP_KINDS.includes(kind)) throw new TypeError(`Unknown backup kind ${JSON.stringify(kind)}.`);
  const adapter = fs ?? nodeFs;
  const dir = backupsDirOf(storeDir);
  const stamp = backupStamp(nowIso);
  const name = `data-${stamp}-${kind}.json`;
  const path = join(dir, name);
  await adapter.mkdir(dir, { recursive: true });
  await adapter.copyFile(join(storeDir, 'data.json'), path);
  return { path, name, kind, stampIso: stampToIso(stamp) };
}

/**
 * Removes the oldest rolling backups beyond `keep`.
 * @param {{ storeDir: string, keep: number, fs?: object }} options
 * @returns {Promise<string[]>} the names removed
 */
// @spec DATA-BACKUP-007, DATA-BACKUP-008
export async function pruneRolling({ storeDir, keep, fs = nodeFs }) {
  const adapter = fs ?? nodeFs;
  const limit = Math.max(0, Number.isInteger(keep) ? keep : 50);
  const rolling = (await listBackups({ storeDir, fs: adapter })).filter((b) => ROLLING_KINDS.includes(b.kind));
  const excess = rolling.slice(0, Math.max(0, rolling.length - limit));
  const removed = [];
  for (const backup of excess) {
    try {
      await adapter.unlink(backup.path);
      removed.push(backup.name);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return removed;
}

/**
 * The newest backup whose content parses as JSON, or null.
 * @param {{ storeDir: string, fs?: object }} options
 * @returns {Promise<{ path: string, name: string, kind: string, stampIso: string } | null>}
 */
// @spec DATA-START-004
export async function newestParsableBackup({ storeDir, fs = nodeFs }) {
  const adapter = fs ?? nodeFs;
  const backups = await listBackups({ storeDir, fs: adapter });
  for (let i = backups.length - 1; i >= 0; i -= 1) {
    const backup = backups[i];
    try {
      JSON.parse(await adapter.readFile(backup.path, 'utf8'));
      return backup;
    } catch {
      // Unreadable or not JSON: try the next older backup.
    }
  }
  return null;
}
