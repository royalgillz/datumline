// @vitest-environment node
//
// Static rules over the Groundline client source (data-platform design,
// Client Data Layer: "The client bundle contains no seed or demo data", every
// server request through src/data/; shell-and-navigation design, Boot and
// Session States: never seed or demo data). Each rule is first checked against
// known-bad and known-good snippets, then run over the real files.
//
// Scope: every file under src/ except the V1.103 client (src/App.jsx,
// src/main.jsx, src/lib/, src/components/), which stays untouched until the
// switch.
//
// Expected behavior:
//   - no file imports scripts/seed, and no code (comments removed) contains the
//     seeded MRN prefix 'SYN-' or a test account domain '@test.local'
//     (DATA-LOAD-021, UI-NAV-BOOT-014);
//   - no .jsx file under src/shell, src/app or src/ui calls fetch( or reads
//     localStorage or sessionStorage, and no .js, .jsx or .mjs file outside
//     src/data/ calls fetch(; requests go through src/data/ (DATA-LOAD-032);
//     src/ui/storage.js is the preferences module, not server data;
//   - the data layer exposes its snapshot to React through
//     useSyncExternalStore (DATA-LOAD-001).
//
// Vitest project 'ui', run in the node environment (file system reads only).
// Test data only.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { REPO_ROOT, stripComments } from '../helpers/tokens-theme-build.js';

const V1103_CLIENT = ['src/App.jsx', 'src/main.jsx', 'src/lib', 'src/components'];
const SOURCE_EXTENSIONS = ['.js', '.jsx', '.mjs', '.json', '.css', '.html'];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function isV1103(rel) {
  return V1103_CLIENT.some((root) => rel === root || rel.startsWith(`${root}/`));
}

function walk(absDir, out = []) {
  for (const name of readdirSync(absDir)) {
    const abs = path.join(absDir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

/** Groundline client files under src/: `{ rel, text }`. */
function groundlineSourceFiles() {
  return walk(path.join(REPO_ROOT, 'src'))
    .map((abs) => ({ abs, rel: toPosix(path.relative(REPO_ROOT, abs)) }))
    .filter(({ rel }) => !isV1103(rel))
    .filter(({ rel }) => SOURCE_EXTENSIONS.some((ext) => rel.endsWith(ext)))
    .map(({ abs, rel }) => ({ rel, text: readFileSync(abs, 'utf8') }));
}

// --- matchers --------------------------------------------------------------

const IMPORT_SPECIFIERS = /(?:import|export)\s[^'"`;]*?from\s*(['"])([^'"]+)\1|import\s*\(\s*(['"])([^'"]+)\3\s*\)|import\s*(['"])([^'"]+)\5|require\(\s*(['"])([^'"]+)\7\s*\)/g;

function importSpecifiers(code) {
  return [...code.matchAll(IMPORT_SPECIFIERS)].map((m) => m[2] ?? m[4] ?? m[6] ?? m[8]);
}

function seedImports(code) {
  return importSpecifiers(code).filter((spec) => /(^|\/)scripts\/seed(\/|$)/.test(spec));
}

function seedDataLiterals(code) {
  return [...stripComments(code).matchAll(/SYN-|@test\.local/g)].map((m) => m[0]);
}

// fetch( or window.fetch( / globalThis.fetch( / self.fetch(, but not api.fetch( or fetchQuery(.
const DIRECT_FETCH = /(?<![\w$.])(?:(?:window|globalThis|self)\.)?fetch\s*\(/g;
const DIRECT_STORAGE = /\b(?:localStorage|sessionStorage)\b/g;

function directRequests(code) {
  const stripped = stripComments(code);
  return [...stripped.matchAll(DIRECT_FETCH), ...stripped.matchAll(DIRECT_STORAGE)].map((m) => m[0]);
}

// --- matcher self-checks ---------------------------------------------------

describe('rule matchers', () => {
  // @spec DATA-LOAD-021, UI-NAV-BOOT-014
  it('flag seed imports and seed data literals in code, not in comments', () => {
    expect(seedImports("import { buildPlan } from '../../scripts/seed/plan.js';")).toEqual(['../../scripts/seed/plan.js']);
    expect(seedImports("const plan = await import('/scripts/seed/generate.mjs');")).toEqual(['/scripts/seed/generate.mjs']);
    expect(seedImports("import { seedHelpers } from './seedHelpers.js';")).toEqual([]);
    expect(seedDataLiterals("const mrn = 'SYN-104233';")).toEqual(['SYN-']);
    expect(seedDataLiterals("const email = 'qas@test.local';")).toEqual(['@test.local']);
    expect(seedDataLiterals('// Seeded MRNs look like SYN-104233\nconst x = 1;')).toEqual([]);
    expect(seedDataLiterals("const label = 'Synthetic';")).toEqual([]);
  });

  // @spec DATA-LOAD-032
  it('flag direct fetch and storage use, not data-layer calls', () => {
    expect(directRequests("const res = await fetch('/api/programs');")).toEqual(['fetch(']);
    expect(directRequests("window.fetch('/api/bootstrap');")).toEqual(['window.fetch(']);
    expect(directRequests("const v = window.localStorage.getItem('groundline:data');")).toEqual(['localStorage']);
    expect(directRequests("sessionStorage.setItem('k', 'v');")).toEqual(['sessionStorage']);
    expect(directRequests("const body = await api.fetch('/api/programs');")).toEqual([]);
    expect(directRequests("const data = await fetchQuery(['programs'], { fresh: true });")).toEqual([]);
    expect(directRequests('// never call fetch( here\nconst x = 1;')).toEqual([]);
  });
});

// --- the real files --------------------------------------------------------

describe('no seed or demo data in the client', () => {
  // @spec DATA-LOAD-021, UI-NAV-BOOT-014
  it('covers the client data layer files', () => {
    const rels = groundlineSourceFiles().map((f) => f.rel);
    expect(rels).toContain('src/data/api.js');
    expect(rels).toContain('src/data/boot.js');
    expect(rels.some((rel) => isV1103(rel))).toBe(false);
  });

  // @spec DATA-LOAD-021, UI-NAV-BOOT-014
  it('has no file that imports scripts/seed', () => {
    const offenders = groundlineSourceFiles()
      .filter((f) => /\.(js|jsx|mjs)$/.test(f.rel))
      .flatMap((f) => seedImports(f.text).map((spec) => `${f.rel}: ${spec}`));
    expect(offenders).toEqual([]);
  });

  // @spec DATA-LOAD-021, UI-NAV-BOOT-014
  it("has no file whose code contains 'SYN-' or '@test.local'", () => {
    const offenders = groundlineSourceFiles().flatMap((f) => seedDataLiterals(f.text).map((hit) => `${f.rel}: ${hit}`));
    expect(offenders).toEqual([]);
  });
});

describe('every server request goes through src/data/', () => {
  // @spec DATA-LOAD-032
  it('has no .jsx under src/shell, src/app or src/ui that calls fetch( or reads localStorage or sessionStorage', () => {
    const scoped = groundlineSourceFiles().filter((f) => /^src\/(shell|app|ui)\//.test(f.rel) && f.rel.endsWith('.jsx'));
    expect(scoped.length).toBeGreaterThan(0);
    const offenders = scoped.flatMap((f) => directRequests(f.text).map((hit) => `${f.rel}: ${hit}`));
    expect(offenders).toEqual([]);
  });

  // The data layer owns fetch; no other client file, of any kind, calls it.
  // @spec DATA-LOAD-032
  it('has no .js, .jsx or .mjs file outside src/data/ that calls fetch(', () => {
    const outside = groundlineSourceFiles().filter((f) => !f.rel.startsWith('src/data/') && /\.(js|jsx|mjs)$/.test(f.rel));
    expect(outside.length).toBeGreaterThan(0);
    const offenders = outside.flatMap((f) => [...stripComments(f.text).matchAll(DIRECT_FETCH)].map((m) => `${f.rel}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });

  // @spec DATA-LOAD-032
  it('keeps the client data layer in src/data/', () => {
    for (const rel of ['src/data/api.js', 'src/data/boot.js']) {
      expect(existsSync(path.join(REPO_ROOT, rel))).toBe(true);
    }
  });
});

describe('React binding', () => {
  // @spec DATA-LOAD-001
  it('exposes the data layer to React through useSyncExternalStore', () => {
    const dataFiles = groundlineSourceFiles().filter((f) => f.rel.startsWith('src/data/') && /\.(js|jsx)$/.test(f.rel));
    const users = dataFiles.filter((f) => /\buseSyncExternalStore\s*\(/.test(stripComments(f.text))).map((f) => f.rel);
    expect(users.length).toBeGreaterThan(0);
  });
});
