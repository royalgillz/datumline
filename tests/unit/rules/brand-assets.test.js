// Brand asset rules: web/public/brand/ ships the five D1 files, and no
// Datumline source uses a lockup SVG.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const publicDir = path.join(repoRoot, 'web/public/brand');

const LOCKUP = /^g\d-lockup/;

function listSvgs(dir, pattern) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => pattern.test(name)).sort();
}

// Datumline source locations (never the V1.103 files under src/App.jsx,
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

function datumlineSources() {
  const files = [];
  for (const root of SOURCE_ROOTS) walk(path.join(repoRoot, root), files);
  for (const file of SOURCE_FILES) {
    const full = path.join(repoRoot, file);
    if (existsSync(full)) files.push(full);
  }
  return files;
}

describe('brand assets', () => {
  const D1_FILES = ['d1-appicon.svg', 'd1-favicon.svg', 'd1-mark-dark.svg', 'd1-mark-mono.svg', 'd1-mark.svg'];

  // @spec UI-DS-BRAND-010
  it('ships exactly the five D1 files in web/public/brand/', () => {
    expect(listSvgs(publicDir, /\.svg$/)).toEqual(D1_FILES);
  });

  // @spec UI-DS-BRAND-010
  it('ships each D1 file as an SVG that names Datumline', () => {
    for (const name of D1_FILES) {
      const text = readFileSync(path.join(publicDir, name), 'utf8');
      expect(text, name).toMatch(/^<svg[\s>]/);
      expect(text, name).toMatch(/<title>[^<]*Datumline[^<]*<\/title>/);
    }
  });

  // @spec UI-DS-BRAND-018
  it('ships no lockup SVG in web/public/brand/', () => {
    expect(existsSync(publicDir), 'web/public/brand/ does not exist').toBe(true);
    const lockups = readdirSync(publicDir).filter((name) => /lockup/i.test(name));
    expect(lockups).toEqual([]);
  });

  // @spec UI-DS-BRAND-018
  it('has no Datumline source file that references a lockup SVG', () => {
    const files = datumlineSources();
    // Guard against a vacuous pass: the Datumline UI sources must exist.
    expect(files.some((f) => f.includes(`${path.sep}src${path.sep}ui${path.sep}`))).toBe(true);
    const offenders = files.filter((file) => /g\d-lockup(-dark)?\.svg/.test(readFileSync(file, 'utf8')));
    expect(offenders.map((f) => path.relative(repoRoot, f))).toEqual([]);
  });
});
