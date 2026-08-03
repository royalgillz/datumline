// @vitest-environment node
// Retention of the browser-test store backups (data-platform design, Test
// seams: Browser-test backups). Each Playwright run reseeds
// .e2e-store/data.json and starts the server on it, adding a preseed data
// backup and startup data and credential backups to .e2e-store/backups/. The
// global setup keeps the newest three of each file and kind and deletes the
// rest, touching nothing else.
//
// The test runs the prune on a temporary directory, never on .e2e-store.
// Test data only: the backup files hold placeholder text.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { pruneE2eBackups } from '../../e2e/helpers/prune-backups.js';

const dirs = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'gl-e2e-backups-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const stamp = (day, hour) => `202612${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}0000Z`;

describe('pruneE2eBackups', () => {
  // @spec DATA-SEAM-018
  it('keeps the newest three backups of each file and kind, deletes the others, and leaves other names and directories alone', async () => {
    const root = tempDir();
    const backups = join(root, 'backups');
    mkdirSync(backups);
    const names = [];
    for (let i = 1; i <= 5; i += 1) {
      names.push(`data-${stamp(i, 10)}-preseed.json`, `data-${stamp(i, 11)}-startup.json`, `credentials-${stamp(i, 11)}-startup.json`);
    }
    names.push(`data-${stamp(2, 12)}-interval.json`, `credentials-${stamp(2, 12)}-interval.json`, 'notes.txt', 'data-latest.json');
    for (const name of names) writeFileSync(join(backups, name), 'placeholder');
    mkdirSync(join(backups, 'data-20261201T000000Z-preseed.json.d'));
    writeFileSync(join(root, `data-${stamp(1, 10)}-preseed.json`), 'outside the backups directory');

    const removed = await pruneE2eBackups(backups);

    const expectedKept = [
      ...[3, 4, 5].flatMap((i) => [`data-${stamp(i, 10)}-preseed.json`, `data-${stamp(i, 11)}-startup.json`, `credentials-${stamp(i, 11)}-startup.json`]),
      `data-${stamp(2, 12)}-interval.json`,
      `credentials-${stamp(2, 12)}-interval.json`,
      'notes.txt',
      'data-latest.json',
      'data-20261201T000000Z-preseed.json.d',
    ].sort();
    expect(readdirSync(backups).sort()).toEqual(expectedKept);
    expect([...removed].sort()).toEqual(
      [1, 2].flatMap((i) => [`data-${stamp(i, 10)}-preseed.json`, `data-${stamp(i, 11)}-startup.json`, `credentials-${stamp(i, 11)}-startup.json`]).sort(),
    );
    expect(readdirSync(root).sort()).toEqual(['backups', `data-${stamp(1, 10)}-preseed.json`].sort());
  });

  // @spec DATA-SEAM-018
  it('treats a missing backups directory as nothing to prune', async () => {
    const root = tempDir();
    await expect(pruneE2eBackups(join(root, 'backups'))).resolves.toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  });
});
