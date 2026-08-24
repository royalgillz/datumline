// Source scanning for the usage-rule tests under tests/unit/coverage: the
// Datumline client files under src/, never the V1.103 client files that share
// the folder (src/App.jsx, src/main.jsx, src/components/, src/lib/).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const srcDir = path.join(repoRoot, 'src');

const V1103_ENTRIES = new Set(['App.jsx', 'main.jsx', 'components', 'lib']);

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry)) out.push(full);
  }
  return out;
}

/** Every Datumline source file under src/, as { rel, text }, rel with "/" separators. */
export function datumlineSources() {
  const files = [];
  for (const entry of readdirSync(srcDir)) {
    if (V1103_ENTRIES.has(entry)) continue;
    const full = path.join(srcDir, entry);
    if (statSync(full).isDirectory()) walk(full, files);
    else if (/\.(js|jsx)$/.test(entry)) files.push(full);
  }
  return files.map((full) => ({
    rel: path.relative(repoRoot, full).split(path.sep).join('/'),
    text: readFileSync(full, 'utf8'),
  }));
}

/** Source text with comments removed, so rules read code only. */
export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, '')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** The "file:line" of every match of `pattern` (global) in the code of each file. */
export function findInSources(pattern, { exclude = () => false } = {}) {
  const hits = [];
  for (const { rel, text } of datumlineSources()) {
    if (exclude(rel)) continue;
    const code = stripComments(text);
    for (const match of code.matchAll(pattern)) {
      const line = code.slice(0, match.index).split('\n').length;
      hits.push(`${rel}:${line}: ${match[0].trim()}`);
    }
  }
  return hits;
}
