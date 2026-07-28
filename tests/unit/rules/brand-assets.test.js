// Brand asset rules: the G1 files served from web/public/brand/ are exact
// copies of docs/research/brand/groundline/, and no Groundline source uses a
// lockup SVG.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const sourceDir = path.join(repoRoot, 'docs/research/brand/groundline');
const publicDir = path.join(repoRoot, 'web/public/brand');

const LOCKUP = /^g\d-lockup/;

function listSvgs(dir, pattern) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => pattern.test(name)).sort();
}

// Groundline source locations (never the V1.103 files under src/App.jsx,
// src/main.jsx, src/components/, src/lib/ or server/).
const SOURCE_ROOTS = ['src/app', 'src/ui', 'src/shell', 'src/domain', 'src/data', 'web'];
const SOURCE_FILES = ['vite.web.config.js'];
const TEXT_EXT = /\.(js|jsx|mjs|cjs|css|html|json|svg|md)$/;

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (TEXT_EXT.test(name)) out.push(full);
  }
  return out;
}

function groundlineSources() {
  const files = [];
  for (const root of SOURCE_ROOTS) walk(path.join(repoRoot, root), files);
  for (const file of SOURCE_FILES) {
    const full = path.join(repoRoot, file);
    if (existsSync(full)) files.push(full);
  }
  return files;
}

describe('brand assets', () => {
  const expected = listSvgs(sourceDir, /^g1-.*\.svg$/).filter((name) => !LOCKUP.test(name));

  // @spec UI-DS-BRAND-010
  it('ships every non-lockup G1 file in web/public/brand/', () => {
    expect(expected).toEqual(
      expect.arrayContaining(['g1-appicon.svg', 'g1-favicon.svg', 'g1-mark-dark.svg', 'g1-mark-mono.svg', 'g1-mark.svg']),
    );
    const shipped = listSvgs(publicDir, /^g1-.*\.svg$/);
    for (const name of expected) {
      expect(shipped, `web/public/brand/${name} is missing`).toContain(name);
    }
  });

  // @spec UI-DS-BRAND-010
  it('serves byte-identical copies of docs/research/brand/groundline/g1-*.svg', () => {
    const shipped = listSvgs(publicDir, /^g1-.*\.svg$/);
    expect(shipped.length).toBeGreaterThan(0);
    for (const name of shipped) {
      const sourceFile = path.join(sourceDir, name);
      expect(existsSync(sourceFile), `${name} has no source in docs/research/brand/groundline`).toBe(true);
      const a = readFileSync(path.join(publicDir, name));
      const b = readFileSync(sourceFile);
      expect(a.equals(b), `web/public/brand/${name} differs from its source`).toBe(true);
    }
  });

  // @spec UI-DS-BRAND-018
  it('ships no lockup SVG in web/public/brand/', () => {
    expect(existsSync(publicDir), 'web/public/brand/ does not exist').toBe(true);
    const lockups = readdirSync(publicDir).filter((name) => /lockup/i.test(name));
    expect(lockups).toEqual([]);
  });

  // @spec UI-DS-BRAND-018
  it('has no Groundline source file that references a lockup SVG', () => {
    const files = groundlineSources();
    // Guard against a vacuous pass: the Groundline UI sources must exist.
    expect(files.some((f) => f.includes(`${path.sep}src${path.sep}ui${path.sep}`))).toBe(true);
    const offenders = files.filter((file) => /g\d-lockup(-dark)?\.svg/.test(readFileSync(file, 'utf8')));
    expect(offenders.map((f) => path.relative(repoRoot, f))).toEqual([]);
  });
});
