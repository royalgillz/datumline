// Retention of the browser-test store backups (data-platform design, Test
// seams: Browser-test backups). Every Playwright run reseeds the disposable
// .e2e-store/data.json, so its backups/ directory gains a preseed data backup
// and startup data and credential backups per run. The global setup keeps the
// newest KEEP backups of each file and kind and deletes the rest.
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const KEEP = 3;
// <file>-<yyyymmddThhmmssZ>-<kind>.json, as the server and IAM name backups.
const BACKUP_NAME = /^([a-z]+)-(\d{8}T\d{6}Z)-([a-z]+)\.json$/;

/**
 * Deletes all but the newest `keep` backups of each file and kind in `dir`;
 * other names and subdirectories are left alone, and a missing directory is
 * nothing to prune.
 * @spec DATA-SEAM-018
 * @param {string} dir the backups directory
 * @param {{ keep?: number }} [options]
 * @returns {Promise<string[]>} the deleted file names
 */
export async function pruneE2eBackups(dir, { keep = KEEP } = {}) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const groups = new Map();
  for (const entry of entries) {
    const match = entry.isFile() ? BACKUP_NAME.exec(entry.name) : null;
    if (!match) continue;
    const key = `${match[1]}-${match[3]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ name: entry.name, stamp: match[2] });
  }
  const removed = [];
  for (const list of groups.values()) {
    list.sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0));
    for (const { name } of list.slice(keep)) {
      await rm(join(dir, name), { force: true });
      removed.push(name);
    }
  }
  return removed;
}
