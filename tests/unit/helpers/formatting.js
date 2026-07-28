// Shared helpers for the area 2 tests (formatting, timezones, labels, brand).
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// ICU versions differ on the space before AM/PM (U+0020, U+00A0 or U+202F).
// The specs give the form with an ordinary space, so tests compare after
// folding those spaces to U+0020.
export function norm(value) {
  return typeof value === 'string' ? value.replace(new RegExp('[' + String.fromCharCode(0xa0, 0x202f) + ']', 'g'), ' ') : value;
}

// V1.103 client files under src/ that Groundline never touches or scans.
const V1103_PATHS = ['src/App.jsx', 'src/main.jsx', 'src/lib/', 'src/components/'];

function isV1103(rel) {
  return V1103_PATHS.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p));
}

function walk(dirAbs, out) {
  if (!existsSync(dirAbs)) return out;
  for (const name of readdirSync(dirAbs)) {
    const abs = path.join(dirAbs, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

// Every Groundline client source file (repo-relative, forward slashes) under
// src/ and web/, excluding the V1.103 client files.
export function groundlineSourceFiles({ extensions = ['.js', '.jsx', '.css', '.html'] } = {}) {
  const files = [...walk(path.join(REPO_ROOT, 'src'), []), ...walk(path.join(REPO_ROOT, 'web'), [])];
  return files
    .map((abs) => path.relative(REPO_ROOT, abs).split(path.sep).join('/'))
    .filter((rel) => !isV1103(rel))
    .filter((rel) => extensions.some((ext) => rel.endsWith(ext)))
    .sort();
}

export function readRepoFile(rel) {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

// Removes // line comments and /* */ block comments (approximate; used only
// to look for literal values in code, never to judge comments).
export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

// Lists `file:line: text` for every line of the given files matching pattern.
export function findMatches(files, pattern, { transform } = {}) {
  const hits = [];
  for (const rel of files) {
    let text = readRepoFile(rel);
    if (transform) text = transform(text);
    text.split(/\r?\n/).forEach((line, i) => {
      pattern.lastIndex = 0;
      if (pattern.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  return hits;
}
