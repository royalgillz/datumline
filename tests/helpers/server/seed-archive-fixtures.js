// Fixtures for the sub-slice 2h archive and master-data extraction tests
// (data-platform design, Starting Data: Archive and Seed; Module Map,
// Scripts). Final path: tests/helpers/server/seed-archive-fixtures.js.
//
// makeSeedArchiveTree() builds a fresh repository-shaped tree under a
// temporary directory (makeTempStoreDir from temp-store.js):
//
//   <root>/server/data.json              copy of the V1.103 store
//   <root>/server/test-users.json        copy of the V1.103 test accounts
//   <root>/server/archive/               empty unless a test writes an archive
//   <root>/scripts/seed/                 where extract writes haven-config.json
//
// The real server/data.json and server/test-users.json are only read, and
// nothing under the real server/archive/ or scripts/seed/ is ever written:
// extract runs against the temporary tree through tree.extractOptions.
// snapshotRealSeedPaths() lets a test prove that.
//
// extract's options follow the export contract of scripts/seed/extract.mjs
// (slice 2 decision F2): `extract({ v103DataPath, v103UsersPath, archiveDir,
// out, fs })`, resolving to `{ archiveCreated, config }`. The tree passes the
// paths of its own copies, its archive folder and its haven-config.json, so
// extract resolves nothing under the real repository root.
//
// The haven-config.json readers below (programOf, weightsByCode, bandsByKey,
// slaOf, ...) accept the field names of the owning designs: MDATA's create
// shapes for program, rubrics, bands and encounter types, SLA's calendar and
// allowance keys, IAM's user fields. Each reader documents what it accepts.
//
// Test data only: the V1.103 files hold test accounts and synthetic records.

import { chmod, mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeTempStoreDir } from './temp-store.js';

/** The repository root (found by walking up, so this works at the pending and the final path). */
export const REPO_ROOT = findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));

export const ARCHIVE_DATA_NAME = 'data-v1.103.json';
export const ARCHIVE_USERS_NAME = 'test-users-v1.103.json';
export const HAVEN_CONFIG_REL = 'scripts/seed/haven-config.json';

/** A fixed past instant used to pin file mtimes, so a rewrite shows. */
export const PINNED_MTIME_ISO = '2026-01-05T12:00:00.000Z';

const ULID_BODY = '[0-9A-HJKMNP-TV-Z]{26}';
export const RUBRIC_ID_RE = new RegExp(`^RUB-${ULID_BODY}$`);
export const USER_ID_RE = new RegExp(`^USR-${ULID_BODY}$`);

function findRepoRoot(start) {
  let dir = start;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(path.join(dir, 'package.json')) && existsSync(path.join(dir, 'server'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error(`Could not find the repository root above ${start}`);
}

/**
 * The V1.103 source files the temporary tree copies (read only, never
 * written): the archive files, byte copies of server/data.json and
 * server/test-users.json, which the switch deleted (DATA-BUILD-016, 019).
 */
export const REAL_SOURCES = Object.freeze({
  dataPath: path.join(REPO_ROOT, 'server', 'archive', 'data-v1.103.json'),
  usersPath: path.join(REPO_ROOT, 'server', 'archive', 'test-users-v1.103.json'),
});

/**
 * Builds the temporary repository-shaped tree.
 * @param {{ archiveDir?: boolean }} [options] archiveDir false leaves
 *   <root>/server/archive/ uncreated, to show extract creates it.
 */
export async function makeSeedArchiveTree({ archiveDir = true } = {}) {
  const temp = await makeTempStoreDir({ prefix: 'groundline-seed-extract-' });
  const root = temp.dir;
  const serverDir = path.join(root, 'server');
  const archiveDirPath = path.join(serverDir, 'archive');
  const seedDir = path.join(root, 'scripts', 'seed');
  await mkdir(serverDir, { recursive: true });
  await mkdir(seedDir, { recursive: true });
  if (archiveDir) await mkdir(archiveDirPath, { recursive: true });

  const sources = {
    dataPath: path.join(serverDir, 'data.json'),
    usersPath: path.join(serverDir, 'test-users.json'),
  };
  await writeFile(sources.dataPath, await readFile(REAL_SOURCES.dataPath));
  await writeFile(sources.usersPath, await readFile(REAL_SOURCES.usersPath));

  const archive = {
    dir: archiveDirPath,
    dataPath: path.join(archiveDirPath, ARCHIVE_DATA_NAME),
    usersPath: path.join(archiveDirPath, ARCHIVE_USERS_NAME),
  };

  async function cleanup() {
    await makeTreeWritable(root);
    await temp.cleanup();
  }

  return {
    root,
    serverDir,
    seedDir,
    sources,
    archive,
    configPath: path.join(seedDir, 'haven-config.json'),
    extractOptions: {
      v103DataPath: sources.dataPath,
      v103UsersPath: sources.usersPath,
      archiveDir: archive.dir,
      out: path.join(seedDir, 'haven-config.json'),
    },
    cleanup,
  };
}

/** Clears read-only bits so the temporary tree can be removed on Windows. */
async function makeTreeWritable(dir) {
  let entries;
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    try {
      await chmod(file, 0o666);
    } catch {
      // best effort; removeWithRetry reports what is left
    }
  }
}

/**
 * Writes a pre-existing archive into the tree. `data` and `users` are each a
 * Buffer or string written as given, or a function receiving the parsed
 * source copy and returning the object to write (2-space JSON).
 * @returns {Promise<{ dataBytes: Buffer, usersBytes: Buffer }>}
 */
export async function writeArchive(tree, { data, users } = {}) {
  await mkdir(tree.archive.dir, { recursive: true });
  const dataBytes = await archiveBytes(tree.sources.dataPath, data);
  const usersBytes = await archiveBytes(tree.sources.usersPath, users);
  await writeFile(tree.archive.dataPath, dataBytes);
  await writeFile(tree.archive.usersPath, usersBytes);
  return { dataBytes, usersBytes };
}

async function archiveBytes(sourcePath, spec) {
  const source = await readFile(sourcePath);
  if (spec === undefined) return source;
  if (Buffer.isBuffer(spec)) return spec;
  if (typeof spec === 'string') return Buffer.from(spec, 'utf8');
  if (typeof spec === 'function') {
    const next = spec(JSON.parse(source.toString('utf8')));
    return Buffer.from(JSON.stringify(next, null, 2), 'utf8');
  }
  throw new TypeError('archive spec must be a Buffer, a string or a function');
}

/** Sets a file's atime and mtime to PINNED_MTIME_ISO (or the given instant). */
export async function pinMtime(file, iso = PINNED_MTIME_ISO) {
  const when = new Date(iso);
  await utimes(file, when, when);
}

/** Bytes, mtime and permission bits of a file. */
export async function fileFacts(file) {
  const [bytes, info] = await Promise.all([readFile(file), stat(file)]);
  return { bytes, mtimeMs: info.mtimeMs, mode: info.mode };
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

/** The parsed copy of the V1.103 store and test accounts inside the tree. */
export async function readSourceCopies(tree) {
  return { data: await readJson(tree.sources.dataPath), users: await readJson(tree.sources.usersPath) };
}

/**
 * A comparable picture of the real server/archive/ and scripts/seed/ (file
 * names with size and mtime) plus the real V1.103 files' mtimes, so a test
 * can show extract never touched them.
 */
export async function snapshotRealSeedPaths() {
  const out = {};
  for (const rel of ['server/archive', 'scripts/seed']) {
    const dir = path.join(REPO_ROOT, rel);
    if (!existsSync(dir)) {
      out[rel] = null;
      continue;
    }
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    const files = {};
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      const info = await stat(file);
      files[path.relative(dir, file).split(path.sep).join('/')] = { size: info.size, mtimeMs: info.mtimeMs };
    }
    out[rel] = files;
  }
  for (const [key, file] of Object.entries(REAL_SOURCES)) {
    const info = await stat(file);
    out[key] = { size: info.size, mtimeMs: info.mtimeMs };
  }
  return out;
}

// ---------------------------------------------------------------------------
// haven-config.json readers
// ---------------------------------------------------------------------------

/** Folds an encounter type label: case, spacing and punctuation removed. */
export function foldEncounterType(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The program section (`program`). */
export function programOf(config) {
  return config.program;
}

/** The carried rubric list (`rubrics`). */
export function rubricsOf(config) {
  return config.rubrics;
}

/**
 * Haven's weights as `{ code: weight }`. Accepts MDATA's create-program
 * shape `program.rubrics: [{ code, weight }]`, a `weight` on each carried
 * rubric, or a `rubricWeights` map on the program or at the top level.
 */
export function weightsByCode(config) {
  const program = programOf(config) ?? {};
  if (Array.isArray(program.rubrics)) {
    return Object.fromEntries(program.rubrics.map((r) => [r.code, r.weight]));
  }
  const rubrics = rubricsOf(config) ?? [];
  if (rubrics.length > 0 && rubrics.every((r) => r.weight !== undefined)) {
    return Object.fromEntries(rubrics.map((r) => [r.code, r.weight]));
  }
  return program.rubricWeights ?? config.rubricWeights;
}

/**
 * The classification bands as found: MDATA's `[{ key, minScore }]` on the
 * program (or at the top level), or a `{ key: min }` map.
 */
export function rawBandsOf(config) {
  const program = programOf(config) ?? {};
  return program.classificationBands ?? config.classificationBands;
}

/** The bands as `{ key: minimum }`, keys in stored order. */
export function bandsByKey(config) {
  const raw = rawBandsOf(config);
  if (Array.isArray(raw)) return Object.fromEntries(raw.map((b) => [b.key, b.minScore ?? b.min]));
  return raw;
}

/** The proposed encounter types as labels (entries may be `{ label }` or strings). */
export function encounterTypeLabels(config) {
  const program = programOf(config) ?? {};
  const list = program.encounterTypes ?? config.encounterTypes;
  return list.map((entry) => (typeof entry === 'string' ? entry : entry.label));
}

/** The carried flags (`flags`). */
export function flagsOf(config) {
  return config.flags;
}

/** The carried SLA configuration (`sla`). */
export function slaOf(config) {
  return config.sla ?? config.slaConfig;
}

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * The SLA calendar as `{ timezone, start, end, workingDays }`, with working
 * days as ISO weekday numbers (1 Monday to 7 Sunday). Accepts SLA's keys
 * (`businessStartLocal`, `businessEndLocal`, `workingDays` of `mon`..`sun`)
 * or the archived ones (`businessStart`, `businessEnd`, numeric days).
 */
export function slaCalendarOf(config) {
  const sla = slaOf(config);
  const days = (sla.workingDays ?? []).map((d) => {
    if (typeof d === 'number') return d;
    const index = WEEKDAY_KEYS.indexOf(d);
    return index === 0 ? 7 : index;
  });
  return {
    timezone: sla.timezone,
    start: sla.businessStartLocal ?? sla.businessStart,
    end: sla.businessEndLocal ?? sla.businessEnd,
    workingDays: days,
  };
}

/** The carried breach categories (`breachCategories`). */
export function breachCategoriesOf(config) {
  return config.breachCategories;
}

/**
 * True when a breach category is the mandatory-reason one: SLA's
 * `kind: "other"`, or a `mandatory` / `mandatoryReason` / `reasonRequired`
 * flag set true.
 */
export function isMandatoryReason(category) {
  return (
    category.kind === 'other' ||
    category.mandatory === true ||
    category.mandatoryReason === true ||
    category.reasonRequired === true
  );
}

/** The organization settings (`organization`). */
export function organizationOf(config) {
  return config.organization ?? config.settings?.organization;
}

/** The carried test accounts (`users`). */
export function usersOf(config) {
  return config.users;
}

/** The carried password hash of a user (`passwordHash`). */
export function hashOf(user) {
  return user.passwordHash;
}

/** Every `[path, key, value]` in a JSON value, depth first. */
export function walkJson(value, at = '$') {
  const out = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => out.push(...walkJson(item, `${at}[${i}]`)));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.push([`${at}.${key}`, key, child]);
      out.push(...walkJson(child, `${at}.${key}`));
    }
  }
  return out;
}

/**
 * Removes block comments and line comments, so a static scan sees code and
 * string literals only. A `//` directly after a colon (a URL) is kept.
 */
export function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:\\'"])\/\/.*$/, '$1'))
    .join('\n');
}

/**
 * Lists source files (.js, .mjs, .cjs) under a repository directory, as
 * forward-slash paths relative to the repository root, skipping the given
 * relative directories.
 */
export async function sourceFilesUnder(relDir, { skipDirs = [] } = {}) {
  const base = path.join(REPO_ROOT, relDir);
  if (!existsSync(base)) return [];
  const entries = await readdir(base, { recursive: true, withFileTypes: true });
  const skip = skipDirs.map((d) => `${d.replace(/\/$/, '')}/`);
  return entries
    .filter((e) => e.isFile() && /\.(?:m|c)?js$/.test(e.name))
    .map((e) => path.relative(REPO_ROOT, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join('/'))
    .filter((rel) => !skip.some((d) => rel.startsWith(d)))
    .sort();
}
