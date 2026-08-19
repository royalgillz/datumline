// @vitest-environment node
// The Groundline package (data-platform design, Decisions: "The Groundline
// package name and version", "Packages only the V1.103 app used"): package.json
// names the app "groundline" at version 0.1.0, the version the server reports
// as appVersion, and declares no runtime dependency that no Groundline file
// imports (react-is, the Recharts peer, apart).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../../server/config.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8'));

const SOURCE_DIRS = ['src', 'server', 'scripts', 'web'];
const SKIPPED = new Set([join('server', 'archive'), join('server', 'store'), 'node_modules']);
const SOURCE_FILE = /\.(c|m)?jsx?$|\.css$|\.html$/;
/** Recharts' peer, pinned to the installed React; no Groundline file imports it. */
const PEERS_ONLY = new Set(['react-is']);

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(join(REPO_ROOT, dir))) {
    const rel = join(dir, name);
    if (SKIPPED.has(rel)) continue;
    if (statSync(join(REPO_ROOT, rel)).isDirectory()) sourceFiles(rel, out);
    else if (SOURCE_FILE.test(name)) out.push(rel);
  }
  return out;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** `from 'pkg'`, `import 'pkg'`, `import('pkg')`, `require('pkg')` or `@import "pkg"`, with or without a subpath. */
const importsOf = (name) => new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*|@import\\s+)["']${escape(name)}(?:/[^"']*)?["']`);

describe('the Groundline package', () => {
  // @spec DATA-BUILD-029
  it('is named "groundline" at version 0.1.0 in package.json and package-lock.json, and the server reports that version', () => {
    expect(pkg.name).toBe('groundline');
    expect(pkg.version).toBe('0.1.0');
    expect(lock.name).toBe('groundline');
    expect(lock.version).toBe('0.1.0');
    expect(lock.packages[''].name).toBe('groundline');
    expect(lock.packages[''].version).toBe('0.1.0');
    expect(loadConfig({}).appVersion).toBe('0.1.0');
  });

  // @spec DATA-BUILD-030
  it('declares no runtime dependency that no Groundline file imports', () => {
    const texts = SOURCE_DIRS.flatMap((dir) => sourceFiles(dir)).map((rel) => ({ rel: relative(REPO_ROOT, join(REPO_ROOT, rel)).split(sep).join('/'), text: readFileSync(join(REPO_ROOT, rel), 'utf8') }));
    expect(texts.length).toBeGreaterThan(100);
    const unused = Object.keys(pkg.dependencies)
      .filter((name) => !PEERS_ONLY.has(name))
      .filter((name) => !texts.some(({ text }) => importsOf(name).test(text)));
    expect(unused).toEqual([]);
    expect(lock.packages[''].dependencies).toEqual(pkg.dependencies);
  });

  // @spec DATA-BUILD-030
  it('finds an import of a dependency in each form the rule reads', () => {
    for (const line of ["import x from 'zod';", "import 'zod/v4';", "await import('zod')", "const z = require('zod');", '@import "zod";']) {
      expect(importsOf('zod').test(line), line).toBe(true);
    }
    expect(importsOf('zod').test("import x from 'zodiac';")).toBe(false);
  });
});
