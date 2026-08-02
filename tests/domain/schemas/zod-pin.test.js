// The shared domain module's one third-party dependency: `zod`, pinned exactly
// to 4.6.7 in package.json and imported only by files under
// `src/domain/schemas/`.
//
// Source: docs/intent/data-platform/data-platform-design.md, Shared Domain
// Module, purity rule 4, and Decisions & Alternatives, "Validation library".
//
// This test scans the import specifiers of every source file under
// `src/domain/`. It is not the full purity lint and import test of
// DATA-DOMAIN-010, which covers the other purity rules (no DOM, no ambient
// clock, relative `.js` imports) and arrives with sub-slice 2c.
//
// The scan reads import declarations, re-exports, dynamic `import()` and
// `require()` calls from the file text. It ignores whole-line `//` comments
// and lines inside `/* */` blocks that begin with `*`, so a JSDoc mention of
// a package is not counted; any other match counts, which errs toward failing.
// A specifier is local when it starts with `.` or `/`, and a Node built-in when
// `isBuiltin` says so; every other specifier is a package.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOMAIN_DIR = path.join(repoRoot, 'src', 'domain');
const SCHEMAS_DIR = path.join(DOMAIN_DIR, 'schemas');

const ZOD_VERSION = '4.6.7';
const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);

/** Every source file under dir, recursively, as absolute paths. */
function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

/** Drops whole-line `//` comments and JSDoc-style lines that begin with `*`. */
function withoutCommentLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? '' : line))
    .join('\n');
}

/** The module specifiers a source text imports, re-exports or loads. */
function importSpecifiers(text) {
  const code = withoutCommentLines(text);
  const patterns = [
    /^[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/gm,
    /^[ \t]*import\s*(['"])([^'"]+)\1/gm,
    /\b(?:import|require)\s*\(\s*(['"])([^'"]+)\1\s*\)/g,
  ];
  const found = [];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) found.push(match[2]);
  }
  return found;
}

function isLocal(specifier) {
  return specifier.startsWith('.') || specifier.startsWith('/');
}

function isZod(specifier) {
  return specifier === 'zod' || specifier.startsWith('zod/');
}

/** Package specifiers (neither local nor Node built-in) per file, relative to the repo root. */
function packageImportsByFile() {
  return sourceFiles(DOMAIN_DIR).map((file) => ({
    file: path.relative(repoRoot, file).split(path.sep).join('/'),
    absolute: file,
    packages: importSpecifiers(readFileSync(file, 'utf8')).filter((s) => !isLocal(s) && !isBuiltin(s)),
  }));
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(repoRoot, relativePath), 'utf8'));
}

describe('zod pin in package.json', () => {
  // @spec DATA-DOMAIN-017
  it('declares zod as a runtime dependency pinned exactly to 4.6.7', () => {
    const pkg = readJson('package.json');
    expect(pkg.dependencies?.zod).toBe(ZOD_VERSION);
  });

  // @spec DATA-DOMAIN-017
  it('declares zod in no other dependency list', () => {
    const pkg = readJson('package.json');
    expect(pkg.devDependencies?.zod).toBeUndefined();
    expect(pkg.peerDependencies?.zod).toBeUndefined();
    expect(pkg.optionalDependencies?.zod).toBeUndefined();
  });

  // @spec DATA-DOMAIN-017
  it('locks zod at 4.6.7 in package-lock.json', () => {
    const lock = readJson('package-lock.json');
    expect(lock.packages?.['']?.dependencies?.zod).toBe(ZOD_VERSION);
    expect(lock.packages?.['node_modules/zod']?.version).toBe(ZOD_VERSION);
  });

  // @spec DATA-DOMAIN-017
  it('has zod 4.6.7 installed at the top of node_modules', () => {
    const installed = path.join(repoRoot, 'node_modules', 'zod', 'package.json');
    expect(existsSync(installed)).toBe(true);
    const zodPkg = JSON.parse(readFileSync(installed, 'utf8'));
    expect(zodPkg.name).toBe('zod');
    expect(zodPkg.version).toBe(ZOD_VERSION);
  });
});

describe('zod imports in src/domain/', () => {
  // @spec DATA-DOMAIN-017
  it('reads import specifiers the way the scan below relies on', () => {
    const sample = [
      "import { z } from 'zod';",
      'import {',
      '  a,',
      '  b,',
      "} from './local.js';",
      "import * as v4 from \"zod/v4\";",
      "import './side-effect.js';",
      "export { c } from '../other.js';",
      "export * from 'left-pad';",
      "const lazy = await import('some-package');",
      "const cjs = require('node:fs');",
      "// import { ignored } from 'commented-out';",
      " * @example import { alsoIgnored } from 'jsdoc-mention';",
    ].join('\n');
    expect(importSpecifiers(sample).sort()).toEqual(
      ['zod', './local.js', 'zod/v4', './side-effect.js', '../other.js', 'left-pad', 'some-package', 'node:fs'].sort(),
    );
  });

  // @spec DATA-DOMAIN-017
  it('finds source files to scan', () => {
    expect(existsSync(DOMAIN_DIR)).toBe(true);
    expect(sourceFiles(DOMAIN_DIR).length).toBeGreaterThan(0);
  });

  // @spec DATA-DOMAIN-017
  it('imports no third-party package other than zod', () => {
    const offenders = packageImportsByFile()
      .map(({ file, packages }) => ({ file, packages: packages.filter((s) => !isZod(s)) }))
      .filter(({ packages }) => packages.length > 0);
    expect(offenders).toEqual([]);
  });

  // @spec DATA-DOMAIN-017
  it('imports zod only from files under src/domain/schemas/', () => {
    const outside = packageImportsByFile()
      .filter(({ absolute }) => !absolute.startsWith(SCHEMAS_DIR + path.sep))
      .filter(({ packages }) => packages.some(isZod))
      .map(({ file }) => file);
    expect(outside).toEqual([]);
  });

  // @spec DATA-DOMAIN-017
  it('imports zod from the schemas folder that wraps it', () => {
    const importers = packageImportsByFile()
      .filter(({ absolute }) => absolute.startsWith(SCHEMAS_DIR + path.sep))
      .filter(({ packages }) => packages.some(isZod));
    expect(importers.length).toBeGreaterThan(0);
  });
});
