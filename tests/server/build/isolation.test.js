// @vitest-environment node
// Build isolation from the V1.103 app (sub-slice 2a; data-platform design:
// Building Alongside and Switching Over, Two apps side by side).
//
// Until the switch the Groundline build edits no V1.103 file (checked against
// the SHA-256 values stored below), Groundline code never imports from
// src/App.jsx, src/main.jsx, src/lib/, src/components/ or server/index.cjs,
// and the two apps share no data: Groundline keeps its own store path
// (server/store/), its own ports (3101 and 5174) and its own session cookie
// name, and serves no transitional legacy API (the V1.103 GET and PUT
// /api/state).
//
// The client-side source rules of build slice 1 (tests/unit/rules) check the
// Groundline client files; this file adds the server, script and test trees
// and the data separation.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - an unrouted path, and an unrouted method on it, answers 404 NOT_FOUND
//     in the error envelope;
//   - loadConfig(env) reports dataPath and storeDir as absolute paths or
//     paths relative to the repository root.
// Test data only: no record holds PHI.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../server/config.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const THIS_FILE = fileURLToPath(import.meta.url);
const CASE_INSENSITIVE = process.platform === 'win32';

/**
 * SHA-256 of every V1.103 source file, recorded from the untouched V1.103
 * tree. server/data.json and server/test-users.json are excluded because the
 * V1.103 server and its setup script write them at run time, and package.json
 * because Groundline adds dependencies and scripts to it under DATA-BUILD-007.
 */
const V1103_SHA256 = Object.freeze({
  'index.html': '8f4b790ef44c8403660a837b3419db9d6bdefcf2001296e1778469206b052f96',
  'vite.config.js': '0245f00c5f51f151805ea699a6ab9f233e9593379194a24f4e98c05724b31259',
  'server/index.cjs': 'b4a2498f045a55d1fb3305f4fa59bf265f43922137cea352233f54d3d6f5cd1c',
  'scripts/hash-users.cjs': '67e320f87eee138b6ab024c56d021edc46c1b81cdd28f8601f126af1cc8fe74b',
  'src/main.jsx': '040cea3d63045fbe76ad9cb163c8faa9bb81831ea544f70302a5761509c31429',
  'src/App.jsx': '067bb82f687bdb09ccf9f35dad0f9a82ef9ccfb67ed8a5274cc3018c13908859',
  'src/lib/api.js': 'a1ca88d06bfce2241d193c087c8b30c8cee7ce905eda50f3f36d13a26bce2d2d',
  'src/components/ui/badge.jsx': '37d810124a08b8fb9de72c5a10cceda798402252bbdc65392c8e4b3e2586a549',
  'src/components/ui/button.jsx': '79654e16ff386259da7d5031adb14ad9fd9d51937c0bd646a39b72d07448a612',
  'src/components/ui/card.jsx': 'c4b9a2715a057ce2f8143f55cbeda29487b69aa81ee623ec28e2fc835dbc4198',
  'src/components/ui/input.jsx': '06c7021b2cfe524dbeeb4bf6e3b6c44962753d5a6b2a0a1a30b22ca57a08704a',
  'src/components/ui/label.jsx': '13ba345c8144a980fa99fdec93fd52928b89373882c47ecba6a0bc3e81c2627d',
  'src/components/ui/select.jsx': '72b975b25646e2bf0465a5eaa4d67bfca19ea15017552d87f412b5876f658790',
});

/** V1.103 folders whose whole content is V1.103 code. */
const V1103_DIRS = ['src/lib', 'src/components'];

/** Import targets Groundline code must never reach (DATA-BUILD-006). */
const FORBIDDEN_FILES = ['src/App.jsx', 'src/main.jsx', 'server/index.cjs'];
const FORBIDDEN_DIRS = ['src/lib', 'src/components'];

/** Where Groundline code lives: new folders under server/, src/, web/, scripts/ and tests/, and its own configs. */
const GROUNDLINE_ROOTS = ['server', 'src', 'web', 'scripts', 'tests'];
const GROUNDLINE_ROOT_FILES = ['vite.web.config.js', 'vitest.config.js', 'playwright.config.js'];
const SKIPPED_DIRS = new Set(['node_modules', '.git', '.vite', '.vite-web', 'dist', 'dist-web', 'coverage', 'test-results', 'playwright-report']);
const V1103_RUNTIME_FILES = ['server/data.json', 'server/test-users.json'];
const SKIPPED_PATHS = ['server/archive', 'server/store', ...Object.keys(V1103_SHA256), ...V1103_DIRS, ...V1103_RUNTIME_FILES];
const CODE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.html']);
const RESOLVE_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'];

/** Files the 2a server must have, so the scan cannot pass vacuously. */
const REQUIRED_SCANNED = ['server/server.js', 'server/config.js', 'server/registry.js', 'server/main.js', 'server/components/data.js'];

// ---------------------------------------------------------------------------
// Local helpers

afterEach(async () => {
  await closeAllTestServers();
});

function toPosix(path) {
  return path.split(sep).join('/');
}

function relFromRoot(abs) {
  return toPosix(relative(REPO_ROOT, abs));
}

function samePath(a, b) {
  return CASE_INSENSITIVE ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function underDir(rel, dir) {
  return samePath(rel, dir) || (CASE_INSENSITIVE ? rel.toLowerCase().startsWith(`${dir.toLowerCase()}/`) : rel.startsWith(`${dir}/`));
}

function sha256(abs) {
  return createHash('sha256').update(readFileSync(abs)).digest('hex');
}

function walkFiles(relDir) {
  const out = [];
  const absDir = join(REPO_ROOT, relDir);
  if (!existsSync(absDir)) return out;
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkFiles(rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function isSkipped(rel) {
  if (rel.split('/').some((part) => SKIPPED_DIRS.has(part))) return true;
  return SKIPPED_PATHS.some((p) => underDir(rel, p));
}

/** Every Groundline code file, as repository-relative POSIX paths. */
function groundlineFiles() {
  const files = [];
  for (const root of GROUNDLINE_ROOTS) {
    for (const rel of walkFiles(root)) {
      if (isSkipped(rel)) continue;
      if (!CODE_EXTENSIONS.has(extname(rel))) continue;
      if (resolve(REPO_ROOT, rel) === THIS_FILE) continue;
      files.push(rel);
    }
  }
  for (const rel of GROUNDLINE_ROOT_FILES) if (existsSync(join(REPO_ROOT, rel))) files.push(rel);
  return files.sort();
}

const STATIC_IMPORT = /^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/gm;
const SIDE_EFFECT_IMPORT = /^\s*import\s*(['"])([^'"]+)\1/gm;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g;
const REQUIRE_CALL = /\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g;
const HTML_SOURCE = /<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*(['"])([^'"]+)\1/gi;

/** Module specifiers a file names, for JavaScript and HTML. */
function specifiersOf(text, { html = false } = {}) {
  const patterns = html ? [HTML_SOURCE] : [STATIC_IMPORT, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT, REQUIRE_CALL];
  const out = [];
  for (const re of patterns) for (const m of text.matchAll(new RegExp(re.source, re.flags))) out.push(m[2]);
  return out;
}

/** Resolves a specifier to a repository-relative path, or null for a package. */
function resolveSpecifier(spec, fromRel) {
  const bare = spec.split('?')[0].split('#')[0];
  let abs = null;
  if (bare.startsWith('@/')) abs = join(REPO_ROOT, 'src', bare.slice(2));
  else if (bare === '.' || bare === '..' || bare.startsWith('./') || bare.startsWith('../')) abs = resolve(dirname(join(REPO_ROOT, fromRel)), bare);
  else if (bare.startsWith('/src/') || bare.startsWith('/server/')) abs = join(REPO_ROOT, bare.slice(1));
  else if (bare.startsWith('file:')) abs = fileURLToPath(bare);
  return abs === null ? null : relFromRoot(abs);
}

/** True when a resolved path reaches a V1.103 import target. */
function reachesV1103(rel) {
  if (rel === null) return false;
  if (FORBIDDEN_DIRS.some((dir) => underDir(rel, dir))) return true;
  if (FORBIDDEN_FILES.some((file) => samePath(rel, file))) return true;
  if (extname(rel) === '') return FORBIDDEN_FILES.some((file) => RESOLVE_EXTENSIONS.some((ext) => samePath(`${rel}${ext}`, file)));
  return false;
}

function v1103ImportsOf(text, fromRel) {
  return specifiersOf(text, { html: fromRel.endsWith('.html') })
    .filter((spec) => reachesV1103(resolveSpecifier(spec, fromRel)))
    .map((spec) => `${fromRel}: ${spec}`);
}

function serverSourceFiles() {
  return groundlineFiles().filter((rel) => rel.startsWith('server/'));
}

// ---------------------------------------------------------------------------

describe('V1.103 files are not edited', () => {
  // @spec DATA-BUILD-005
  it('keeps every V1.103 file byte for byte as recorded', () => {
    const changed = [];
    for (const [rel, expected] of Object.entries(V1103_SHA256)) {
      const abs = join(REPO_ROOT, rel);
      if (!existsSync(abs)) changed.push(`${rel}: missing`);
      else if (sha256(abs) !== expected) changed.push(`${rel}: changed`);
    }
    expect(changed).toEqual([]);
  });

  // @spec DATA-BUILD-005
  it('adds no file to and removes none from src/lib and src/components', () => {
    const recorded = Object.keys(V1103_SHA256).filter((rel) => V1103_DIRS.some((dir) => rel.startsWith(`${dir}/`)));
    const onDisk = V1103_DIRS.flatMap((dir) => walkFiles(dir));
    expect(onDisk.sort()).toEqual(recorded.sort());
  });

  // @spec DATA-BUILD-005
  it('keeps the V1.103 data and credentials files where the V1.103 server reads them', () => {
    for (const rel of V1103_RUNTIME_FILES) expect(existsSync(join(REPO_ROOT, rel)), rel).toBe(true);
    expect(statSync(join(REPO_ROOT, 'server', 'data.json')).size).toBeGreaterThan(0);
  });
});

describe('no Groundline import from V1.103 code', () => {
  // @spec DATA-BUILD-006
  it('recognizes V1.103 imports in every import form and passes Groundline imports', () => {
    const from = 'server/http/example.js';
    const clientFrom = 'src/app/example.jsx';
    const hits = (line, rel = clientFrom) => v1103ImportsOf(line, rel).length;
    expect(hits("import App from '../App.jsx';")).toBe(1);
    // The alias and root-absolute samples are assembled at run time, so the
    // LID coherence check's own import scan does not read them as imports.
    expect(hits(`import { apiLogin } from '${'@'}/lib/api.js';`)).toBe(1);
    expect(hits("export { Button } from '../components/ui/button.jsx';")).toBe(1);
    expect(hits("import '../main.jsx';")).toBe(1);
    expect(hits("const m = await import('../lib/api.js');")).toBe(1);
    expect(hits("const legacy = require('../index.cjs');", from)).toBe(1);
    expect(hits(`<script type="module" src="${'/src'}/main.jsx"></script>`, 'web/index.html')).toBe(1);
    expect(hits("import { App } from './App.jsx';")).toBe(0);
    expect(hits("import { Button } from '../ui/Button.jsx';")).toBe(0);
    expect(hits("import { register } from '../components/data.js';", from)).toBe(0);
    expect(hits("import express from 'express';", from)).toBe(0);
    expect(hits("// import App from '../App.jsx';")).toBe(0);
    expect(hits('<script type="module" src="/src/app/main.jsx"></script>', 'web/index.html')).toBe(0);
  });

  // The whole-tree scan reads every Groundline file: about 1 s alone, 1 to 29 s measured beside a full ui and server
  // run, so it takes 60 s, about twice the slowest (data-platform design, Test seams: Static source scans).
  // @spec DATA-BUILD-006
  it('finds no import of src/App.jsx, src/main.jsx, src/lib/, src/components/ or server/index.cjs in Groundline code', { timeout: 60_000 }, () => {
    const files = groundlineFiles();
    for (const rel of REQUIRED_SCANNED) expect(files, `${rel} is scanned`).toContain(rel);
    expect(files.length).toBeGreaterThanOrEqual(40);
    expect(files.some((rel) => rel.startsWith('src/'))).toBe(true);
    expect(files.some((rel) => rel.startsWith('tests/'))).toBe(true);
    expect(files).not.toContain('server/index.cjs');
    expect(files).not.toContain('src/App.jsx');

    const violations = files.flatMap((rel) => v1103ImportsOf(readFileSync(join(REPO_ROOT, rel), 'utf8'), rel));
    expect(violations).toEqual([]);
  });
});

describe('the two apps share no data', () => {
  // @spec DATA-BUILD-008
  it('keeps the Groundline store in server/store/, apart from the V1.103 store and credentials', () => {
    const config = loadConfig({});
    const dataPath = resolve(REPO_ROOT, config.dataPath);
    const storeDir = resolve(REPO_ROOT, config.storeDir);
    expect(dataPath).toBe(join(REPO_ROOT, 'server', 'store', 'data.json'));
    expect(storeDir).toBe(join(REPO_ROOT, 'server', 'store'));
    expect(samePath(dataPath, join(REPO_ROOT, 'server', 'data.json'))).toBe(false);
    expect(samePath(storeDir, join(REPO_ROOT, 'server'))).toBe(false);
    expect(() => loadConfig({ GL_DATA_PATH: join(REPO_ROOT, 'server', 'data.json') })).toThrow();
  });

  // @spec DATA-BUILD-008, DATA-BUILD-002
  it('uses ports 3101 and 5174, apart from the V1.103 ports 3001 and 5173', () => {
    expect(loadConfig({}).port).toBe(3101);
    const v1103Server = readFileSync(join(REPO_ROOT, 'server', 'index.cjs'), 'utf8');
    expect(v1103Server).toMatch(/\.listen\(\s*3001\b/);

    const groundlineVite = readFileSync(join(REPO_ROOT, 'vite.web.config.js'), 'utf8');
    expect(groundlineVite).toMatch(/\bport:\s*5174\b/);
    // The proxy entry is a target string or an options object whose target names 3101 (DATA-BUILD-025 adds an agent).
    expect(groundlineVite).toMatch(/['"]\/api['"]\s*:\s*(?:\{\s*target:\s*)?['"]http:\/\/(?:127\.0\.0\.1|localhost):3101['"]/);
    expect(groundlineVite).not.toMatch(/\b(?:3001|5173)\b/);

    // The V1.103 Vite config sets no port, so Vite serves it on its default 5173.
    const v1103Vite = readFileSync(join(REPO_ROOT, 'vite.config.js'), 'utf8');
    expect(v1103Vite).not.toMatch(/\bport\s*:/);
    expect(v1103Vite).toMatch(/['"]\/api['"]\s*:\s*['"]http:\/\/localhost:3001['"]/);
  });

  // @spec DATA-BUILD-002
  it('builds from its own HTML entry and its own Vite configuration, apart from the V1.103 entry', () => {
    const groundlineVite = readFileSync(join(REPO_ROOT, 'vite.web.config.js'), 'utf8');
    expect(groundlineVite).toMatch(/\broot:\s*path\.resolve\(\s*repoRoot\s*,\s*['"]web['"]\s*\)/);
    const entry = readFileSync(join(REPO_ROOT, 'web', 'index.html'), 'utf8');
    expect(entry).toMatch(/<script[^>]+type="module"[^>]+src="\/src\/app\/main\.jsx"/);
    expect(entry).not.toMatch(/\/src\/main\.jsx/);
    const v1103Entry = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
    expect(v1103Entry).toMatch(/\/src\/main\.jsx/);
    expect(v1103Entry).not.toBe(entry);
  });

  // @spec DATA-BUILD-008, DATA-BUILD-004
  it('never uses the V1.103 session cookie name', async () => {
    // The V1.103 server passes no cookie name to express-session, so its
    // cookie is the express-session default, connect.sid.
    const v1103Server = readFileSync(join(REPO_ROOT, 'server', 'index.cjs'), 'utf8');
    expect(v1103Server).toMatch(/\bsession\(\s*\{/);
    expect(v1103Server).not.toMatch(/\bname\s*:/);

    const mentions = serverSourceFiles().filter((rel) => readFileSync(join(REPO_ROOT, rel), 'utf8').includes('connect.sid'));
    expect(mentions).toEqual([]);

    const server = await startTestServer();
    const responses = [
      await server.api.get('/api/health'),
      await server.api.get('/api/widgets'),
      await server.api.create('widgets', { code: 'COOK1', name: 'No V1.103 cookie' }),
    ];
    for (const res of responses) {
      const cookies = [].concat(res.headers['set-cookie'] ?? []);
      expect(cookies.filter((c) => /^\s*connect\.sid=/i.test(c))).toEqual([]);
    }
  });

  // @spec DATA-BUILD-008
  it('serves no legacy whole-state API: GET and PUT /api/state do not exist', async () => {
    const server = await startTestServer();
    const before = await readStoreText(server.dataPath);

    const read = await server.api.get('/api/state');
    expect(read.status).toBe(404);
    expectErrorEnvelope(read);

    const wholeState = { users: [], evaluations: [] };
    for (const method of ['PUT', 'POST']) {
      const res = await server.api.raw(method, '/api/state', { body: wholeState, headers: { 'Idempotency-Key': '7d4f5c1e-2b3a-4c5d-8e9f-0a1b2c3d4e5f' } });
      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    }
    expect(await readStoreText(server.dataPath)).toBe(before);
  });

  // @spec DATA-BUILD-008
  it('has no Groundline code that calls the legacy /api/state endpoint', () => {
    const callers = groundlineFiles()
      .filter((rel) => !rel.startsWith('tests/'))
      .filter((rel) => /['"`]\/api\/state\b|['"`]\/state['"`]/.test(readFileSync(join(REPO_ROOT, rel), 'utf8')));
    expect(callers).toEqual([]);
  });
});
