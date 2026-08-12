// @vitest-environment node
//
// Archive of the V1.103 store (data-platform design, Starting Data: Archive
// and Seed, "Archive of the V1.103 store"; Module Map, Scripts:
// scripts/seed/extract.mjs) and the server's refusal to read V1.103 files
// (identity-access design, Starting Data: "The Groundline server never reads
// server/test-users.json or anything under server/archive/").
//
// Every extract run works on a temporary repository-shaped tree built by
// seed-archive-fixtures.js, so the real server/archive/ and scripts/seed/ are
// never written; each test also checks that.
//
// Test data only: the V1.103 files hold test accounts and synthetic records.

import { readFileSync } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { extract, repositoryExtractOptions } from '../../../scripts/seed/extract.mjs';
import { loadConfig } from '../../../server/config.js';
import {
  ARCHIVE_DATA_NAME,
  ARCHIVE_USERS_NAME,
  REPO_ROOT,
  fileFacts,
  makeSeedArchiveTree,
  pinMtime,
  snapshotRealSeedPaths,
  sourceFilesUnder,
  stripComments,
  writeArchive,
} from '../../helpers/server/seed-archive-fixtures.js';

const MARKER_BYTE = ' ';

let tree;
let realBefore;

beforeEach(async () => {
  realBefore = await snapshotRealSeedPaths();
});

afterEach(async () => {
  if (tree) await tree.cleanup();
  tree = null;
  expect(await snapshotRealSeedPaths()).toEqual(realBefore);
});

async function sourceFactsOf(t) {
  return { data: await fileFacts(t.sources.dataPath), users: await fileFacts(t.sources.usersPath) };
}

describe('npm run seed:extract creates the archive when it is absent', () => {
  // @spec DATA-ARCHIVE-001
  it('copies server/data.json and server/test-users.json byte for byte into server/archive/ under their V1.103 names', async () => {
    tree = await makeSeedArchiveTree();
    const sources = await sourceFactsOf(tree);

    await extract(tree.extractOptions);

    expect((await readdir(tree.archive.dir)).sort()).toEqual([ARCHIVE_DATA_NAME, ARCHIVE_USERS_NAME].sort());
    expect(tree.archive.dataPath).toBe(path.join(tree.root, 'server', 'archive', 'data-v1.103.json'));
    expect(tree.archive.usersPath).toBe(path.join(tree.root, 'server', 'archive', 'test-users-v1.103.json'));
    expect((await readFile(tree.archive.dataPath)).equals(sources.data.bytes)).toBe(true);
    expect((await readFile(tree.archive.usersPath)).equals(sources.users.bytes)).toBe(true);
  });

  // @spec DATA-ARCHIVE-001
  it('creates server/archive/ itself when the directory does not exist yet', async () => {
    tree = await makeSeedArchiveTree({ archiveDir: false });
    const sources = await sourceFactsOf(tree);

    await extract(tree.extractOptions);

    expect((await stat(tree.archive.dir)).isDirectory()).toBe(true);
    expect((await readFile(tree.archive.dataPath)).equals(sources.data.bytes)).toBe(true);
    expect((await readFile(tree.archive.usersPath)).equals(sources.users.bytes)).toBe(true);
  });

  // @spec DATA-ARCHIVE-002
  it('marks both archive files read-only', async () => {
    tree = await makeSeedArchiveTree();

    await extract(tree.extractOptions);

    const dataMode = (await stat(tree.archive.dataPath)).mode;
    const usersMode = (await stat(tree.archive.usersPath)).mode;
    expect(dataMode & 0o222).toBe(0);
    expect(usersMode & 0o222).toBe(0);
    // Still readable: the archive is reference material for the next extract.
    expect(dataMode & 0o444).not.toBe(0);
    expect(usersMode & 0o444).not.toBe(0);
  });
});

describe('npm run seed:extract uses an existing archive as is', () => {
  // @spec DATA-ARCHIVE-003
  it('leaves a pre-existing archive byte-equal, marker byte included, with its mtime unchanged', async () => {
    tree = await makeSeedArchiveTree();
    const source = await readFile(tree.sources.dataPath);
    const sourceUsers = await readFile(tree.sources.usersPath);
    // Trailing whitespace keeps the files valid JSON but different from the
    // sources, so a re-copy would show.
    const { dataBytes, usersBytes } = await writeArchive(tree, {
      data: Buffer.concat([source, Buffer.from(MARKER_BYTE)]),
      users: Buffer.concat([sourceUsers, Buffer.from(MARKER_BYTE)]),
    });
    await pinMtime(tree.archive.dataPath);
    await pinMtime(tree.archive.usersPath);
    const before = { data: await fileFacts(tree.archive.dataPath), users: await fileFacts(tree.archive.usersPath) };

    await extract(tree.extractOptions);

    const after = { data: await fileFacts(tree.archive.dataPath), users: await fileFacts(tree.archive.usersPath) };
    expect(after.data.bytes.equals(dataBytes)).toBe(true);
    expect(after.users.bytes.equals(usersBytes)).toBe(true);
    expect(after.data.bytes.at(-1)).toBe(MARKER_BYTE.charCodeAt(0));
    expect(after.data.mtimeMs).toBe(before.data.mtimeMs);
    expect(after.users.mtimeMs).toBe(before.users.mtimeMs);
    expect((await readdir(tree.archive.dir)).sort()).toEqual([ARCHIVE_DATA_NAME, ARCHIVE_USERS_NAME].sort());
  });

  // @spec DATA-ARCHIVE-003
  it('keeps the archive it created on a second run, even after the V1.103 store changed', async () => {
    tree = await makeSeedArchiveTree();
    await extract(tree.extractOptions);
    const firstArchive = await fileFacts(tree.archive.dataPath);
    const firstUsers = await fileFacts(tree.archive.usersPath);

    // The V1.103 app kept running and changed its store after the archive was taken.
    const changed = JSON.parse(await readFile(tree.sources.dataPath, 'utf8'));
    changed.settings = { ...changed.settings, timezone: 'America/Chicago' };
    await writeFile(tree.sources.dataPath, JSON.stringify(changed, null, 2));

    await extract(tree.extractOptions);

    const secondArchive = await fileFacts(tree.archive.dataPath);
    const secondUsers = await fileFacts(tree.archive.usersPath);
    expect(secondArchive.bytes.equals(firstArchive.bytes)).toBe(true);
    expect(secondArchive.mtimeMs).toBe(firstArchive.mtimeMs);
    expect(secondUsers.bytes.equals(firstUsers.bytes)).toBe(true);
    expect(secondUsers.mtimeMs).toBe(firstUsers.mtimeMs);
    expect(JSON.parse(secondArchive.bytes.toString('utf8')).settings.timezone).toBe('America/New_York');
  });
});

describe('npm run seed:extract only reads the V1.103 files', () => {
  // @spec DATA-ARCHIVE-004
  it('keeps server/data.json and server/test-users.json byte-equal with unchanged mtimes when it creates the archive', async () => {
    tree = await makeSeedArchiveTree();
    await pinMtime(tree.sources.dataPath);
    await pinMtime(tree.sources.usersPath);
    const before = await sourceFactsOf(tree);

    await extract(tree.extractOptions);

    const after = await sourceFactsOf(tree);
    expect(after.data.bytes.equals(before.data.bytes)).toBe(true);
    expect(after.users.bytes.equals(before.users.bytes)).toBe(true);
    expect(after.data.mtimeMs).toBe(before.data.mtimeMs);
    expect(after.users.mtimeMs).toBe(before.users.mtimeMs);
    expect(after.data.mode).toBe(before.data.mode);
    expect(after.users.mode).toBe(before.users.mode);
  });

  // @spec DATA-ARCHIVE-004
  it('keeps server/data.json and server/test-users.json byte-equal with unchanged mtimes when the archive already exists', async () => {
    tree = await makeSeedArchiveTree();
    await writeArchive(tree);
    await pinMtime(tree.sources.dataPath);
    await pinMtime(tree.sources.usersPath);
    const before = await sourceFactsOf(tree);

    await extract(tree.extractOptions);

    const after = await sourceFactsOf(tree);
    expect(after.data.bytes.equals(before.data.bytes)).toBe(true);
    expect(after.users.bytes.equals(before.users.bytes)).toBe(true);
    expect(after.data.mtimeMs).toBe(before.data.mtimeMs);
    expect(after.users.mtimeMs).toBe(before.users.mtimeMs);
  });

  // @spec DATA-ARCHIVE-004
  it('writes nothing in the tree beyond the archive and scripts/seed/haven-config.json', async () => {
    tree = await makeSeedArchiveTree();

    await extract(tree.extractOptions);

    const entries = await readdir(tree.root, { recursive: true, withFileTypes: true });
    const files = entries
      .filter((e) => e.isFile())
      .map((e) => path.relative(tree.root, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join('/'))
      .sort();
    expect(files).toEqual(
      [
        'scripts/seed/haven-config.json',
        'server/archive/data-v1.103.json',
        'server/archive/test-users-v1.103.json',
        'server/data.json',
        'server/test-users.json',
      ].sort(),
    );
  });
});

describe('the Groundline server never reads V1.103 credentials or the archive', () => {
  // Matches a reference to server/test-users.json, to the archive directory as
  // a path or path segment, or to an archive file name.
  const TEST_USERS_RE = /test-users/;
  const ARCHIVE_PATH_RE = /['"`]archive['"`]|archive[\\/]|data-v1\.103|test-users-v1\.103/;
  const READ_CALL_RE = /\b(?:readFile|readFileSync|readdir|readdirSync|createReadStream|open|openSync|opendir|existsSync|stat|statSync|access|accessSync|copyFile|cp)\s*\(/;

  // server/config.js names both only to refuse them as store paths; the next
  // test checks that it never reads them.
  // @spec IAM-SEED-004
  it('has no server source file other than the V1.103 index.cjs and config.js that names test-users or a path under server/archive', async () => {
    const files = await sourceFilesUnder('server', { skipDirs: ['server/archive', 'server/store', 'server/node_modules'] });
    expect(files).toContain('server/config.js');
    expect(files).toContain('server/server.js');

    const offenders = [];
    for (const rel of files) {
      if (rel === 'server/index.cjs') continue;
      // Read synchronously: ~110 awaited reads each wait for an event-loop turn, which under the seed tests' CPU load took over 5 s.
      // RPT registers an action named `archive` (reporting design, Lifecycle) as `name: 'archive'`; it is no path.
      const code = stripComments(readFileSync(path.join(REPO_ROOT, rel), 'utf8')).replace(/\bname:\s*['"`]archive['"`]/g, '');
      if (rel !== 'server/config.js' && TEST_USERS_RE.test(code)) offenders.push(`${rel}: test-users`);
      if (rel !== 'server/config.js' && ARCHIVE_PATH_RE.test(code)) offenders.push(`${rel}: archive path`);
    }
    expect(offenders).toEqual([]);
  });

  // @spec IAM-SEED-004
  it('names the archive and test-users.json in server/config.js only to refuse them as store paths, never in a file read', async () => {
    const code = stripComments(await readFile(path.join(REPO_ROOT, 'server', 'config.js'), 'utf8'));
    const archiveIdentifiers = [
      ...code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=[^\n;]*['"`](?:archive|test-users\.json)['"`]/g),
    ].map((m) => m[1]);
    expect(archiveIdentifiers.length).toBeGreaterThanOrEqual(2);
    const lines = code.split('\n');
    const readsArchive = lines.filter(
      (line) =>
        READ_CALL_RE.test(line) &&
        (ARCHIVE_PATH_RE.test(line) || TEST_USERS_RE.test(line) || archiveIdentifiers.some((name) => new RegExp(`\\b${name}\\b`).test(line))),
    );
    expect(readsArchive).toEqual([]);

    expect(() => loadConfig({ GL_DATA_PATH: 'server/test-users.json' })).toThrow(/test-users/);
    expect(() => loadConfig({ GL_DATA_PATH: path.join(REPO_ROOT, 'server', 'test-users.json') })).toThrow(/test-users/);

    expect(() => loadConfig({ GL_DATA_PATH: 'server/archive/data-v1.103.json' })).toThrow(/server\/archive/);
    expect(() => loadConfig({ GL_DATA_PATH: path.join(REPO_ROOT, 'server', 'archive', 'test-users-v1.103.json') })).toThrow(
      /server\/archive/,
    );
  });
});

describe('npm run seed:extract uses the repository paths', () => {
  // The CLI passes repositoryExtractOptions(root) to extract; it is never run
  // here, because it would rewrite the reviewed scripts/seed/haven-config.json.
  // @spec DATA-ARCHIVE-001, DATA-EXTRACT-001
  it('reads server/data.json and server/test-users.json, archives into server/archive/ and writes scripts/seed/haven-config.json', () => {
    const root = path.join(path.sep, 'repo-root');
    expect(repositoryExtractOptions(root)).toEqual({
      v103DataPath: path.join(root, 'server', 'data.json'),
      v103UsersPath: path.join(root, 'server', 'test-users.json'),
      archiveDir: path.join(root, 'server', 'archive'),
      out: path.join(root, 'scripts', 'seed', 'haven-config.json'),
    });
  });

  // @spec DATA-ARCHIVE-001, DATA-EXTRACT-001
  it('is what the CLI passes to extract', async () => {
    const code = stripComments(await readFile(path.join(REPO_ROOT, 'scripts', 'seed', 'extract.mjs'), 'utf8'));
    const cli = code.slice(code.indexOf('if (isMain)'));
    expect(cli).toMatch(/extract\(repositoryExtractOptions\(root\)\)/);
    expect(cli).toMatch(/process\.exitCode = 1/);
  });
});
