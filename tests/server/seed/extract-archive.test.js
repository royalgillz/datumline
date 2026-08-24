// @vitest-environment node
//
// Archive of the V1.103 store (data-platform design, Starting Data: Archive
// and Seed, "Archive of the V1.103 store"; Module Map, Scripts:
// scripts/seed/extract.mjs) and the server's refusal to read V1.103 files
// (identity-access design, Starting Data: "The Datumline server never reads
// server/test-users.json or anything under server/archive/").
//
// Every extract run works on a temporary repository-shaped tree built by
// seed-archive-fixtures.js, so the real server/archive/ and scripts/seed/ are
// never written; each test also checks that.
//
// Test data only: the V1.103 files hold test accounts and synthetic records.

import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile, unlink } from 'node:fs/promises';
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

/** Every file under the tree, as sorted forward-slash paths relative to its root. */
async function treeFiles(t) {
  const entries = await readdir(t.root, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(t.root, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join('/'))
    .sort();
}

async function archiveFactsOf(t) {
  return { data: await fileFacts(t.archive.dataPath), users: await fileFacts(t.archive.usersPath) };
}

describe('npm run seed:extract reads only the tracked archive', () => {
  // @spec DATA-ARCHIVE-001
  it('reads the V1.103 configuration and test accounts from the archive files in the folder it is given', async () => {
    tree = await makeSeedArchiveTree();
    await writeArchive(tree, {
      data: (doc) => ({ ...doc, settings: { ...doc.settings, timezone: 'America/Chicago' } }),
      users: (accounts) => (Array.isArray(accounts) ? accounts : accounts.users).slice(0, 1),
    });

    const { config } = await extract(tree.extractOptions);

    expect(config.organization.timezone).toBe('America/Chicago');
    expect(config.users).toHaveLength(1);
  });

  // @spec DATA-ARCHIVE-004
  it('never names server/data.json or server/test-users.json in its code', async () => {
    const code = stripComments(await readFile(path.join(REPO_ROOT, 'scripts', 'seed', 'extract.mjs'), 'utf8'));
    expect(code).not.toMatch(/['"`]data\.json['"`]|test-users\.json/);
    expect(code).not.toMatch(/v103DataPath|v103UsersPath/);
  });

  // @spec DATA-ARCHIVE-004
  it('writes nothing in the tree beyond scripts/seed/haven-config.json', async () => {
    tree = await makeSeedArchiveTree();

    await extract(tree.extractOptions);

    expect(await treeFiles(tree)).toEqual(
      ['scripts/seed/haven-config.json', 'server/archive/data-v1.103.json', 'server/archive/test-users-v1.103.json'].sort(),
    );
  });
});

describe('npm run seed:extract uses the archive as is', () => {
  // @spec DATA-ARCHIVE-003
  it('leaves the archive byte-equal, marker byte included, with its mtime and mode unchanged', async () => {
    tree = await makeSeedArchiveTree();
    const source = await readFile(tree.archive.dataPath);
    const sourceUsers = await readFile(tree.archive.usersPath);
    // Trailing whitespace keeps the files valid JSON but different from the
    // tracked archive, so a rewrite from anywhere would show.
    const { dataBytes, usersBytes } = await writeArchive(tree, {
      data: Buffer.concat([source, Buffer.from(MARKER_BYTE)]),
      users: Buffer.concat([sourceUsers, Buffer.from(MARKER_BYTE)]),
    });
    await pinMtime(tree.archive.dataPath);
    await pinMtime(tree.archive.usersPath);
    const before = await archiveFactsOf(tree);

    await extract(tree.extractOptions);
    await extract(tree.extractOptions);

    const after = await archiveFactsOf(tree);
    expect(after.data.bytes.equals(dataBytes)).toBe(true);
    expect(after.users.bytes.equals(usersBytes)).toBe(true);
    expect(after.data.bytes.at(-1)).toBe(MARKER_BYTE.charCodeAt(0));
    expect(after.data.mtimeMs).toBe(before.data.mtimeMs);
    expect(after.users.mtimeMs).toBe(before.users.mtimeMs);
    expect(after.data.mode).toBe(before.data.mode);
    expect(after.users.mode).toBe(before.users.mode);
    expect((await readdir(tree.archive.dir)).sort()).toEqual([ARCHIVE_DATA_NAME, ARCHIVE_USERS_NAME].sort());
  });
});

describe('npm run seed:extract refuses a missing archive file', () => {
  // @spec DATA-ARCHIVE-002, DATA-ARCHIVE-006
  it.each([
    ['the data file', ['dataPath']],
    ['the test accounts file', ['usersPath']],
    ['both files', ['dataPath', 'usersPath']],
  ])(
    'stops when %s is missing, naming each missing archive path and the git restore, and writes nothing',
    async (_label, missing) => {
      tree = await makeSeedArchiveTree();
      for (const key of missing) await unlink(tree.archive[key]);
      const before = await treeFiles(tree);

      const error = await extract(tree.extractOptions).then(() => null, (e) => e);

      expect(error).toBeInstanceOf(Error);
      for (const key of ['dataPath', 'usersPath']) {
        if (missing.includes(key)) expect(error.message).toContain(tree.archive[key]);
        else expect(error.message).not.toContain(tree.archive[key]);
      }
      expect(error.message).toContain('git checkout -- server/archive/');
      expect(error.message).not.toMatch(/\bdata\.json|test-users\.json/);
      expect(await treeFiles(tree)).toEqual(before);
    },
  );

  // @spec DATA-ARCHIVE-002, DATA-ARCHIVE-006
  it('stops when server/archive/ does not exist, naming both archive paths, and creates nothing', async () => {
    tree = await makeSeedArchiveTree({ archive: false });

    const error = await extract(tree.extractOptions).then(() => null, (e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain(tree.archive.dataPath);
    expect(error.message).toContain(tree.archive.usersPath);
    expect(error.message).toContain('git checkout -- server/archive/');
    expect(existsSync(tree.archive.dir)).toBe(false);
    expect(await treeFiles(tree)).toEqual([]);
  });
});

describe('the Datumline server never reads V1.103 credentials or the archive', () => {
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
      const code = stripComments(readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')).replace(/\bname:\s*['"`]archive['"`]/g, '');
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

    expect(() => loadConfig({ DL_DATA_PATH: 'server/test-users.json' })).toThrow(/test-users/);
    expect(() => loadConfig({ DL_DATA_PATH: path.join(REPO_ROOT, 'server', 'test-users.json') })).toThrow(/test-users/);

    expect(() => loadConfig({ DL_DATA_PATH: 'server/archive/data-v1.103.json' })).toThrow(/server\/archive/);
    expect(() => loadConfig({ DL_DATA_PATH: path.join(REPO_ROOT, 'server', 'archive', 'test-users-v1.103.json') })).toThrow(
      /server\/archive/,
    );
  });
});

describe('npm run seed:extract uses the repository paths', () => {
  // The CLI passes repositoryExtractOptions(root) to extract; it is never run
  // here, because it would rewrite the reviewed scripts/seed/haven-config.json.
  // @spec DATA-ARCHIVE-001, DATA-EXTRACT-001
  it('reads the archive in server/archive/ and writes scripts/seed/haven-config.json', () => {
    const root = path.join(path.sep, 'repo-root');
    expect(repositoryExtractOptions(root)).toEqual({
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
