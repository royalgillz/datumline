// @vitest-environment node
// TOKEN_PAIRS lists every pair the client paints: a class string that sets
// both a token background (bg-X) and a token text colour (text-Y) on one
// element names a pair, and that pair must be declared for both themes.
// Scans the Groundline client (src/ui, src/shell, src/app; never V1.103).
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TOKEN_PAIRS } from '@/ui/tokenPairs.js';
import { REPO_ROOT, readRepoFile } from '../helpers/tokens-theme-build.js';

/** Tailwind colour name -> token, from the @theme inline block of index.css. */
function colourTokens() {
  const css = readRepoFile('src/ui/index.css');
  const block = css.match(/@theme inline\s*\{([\s\S]*?)\}/);
  expect(block, '@theme inline block').not.toBeNull();
  return Object.fromEntries([...block[1].matchAll(/--color-([\w-]+):\s*var\((--[\w-]+)\)/g)].map((m) => [m[1], m[2]]));
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(js|jsx)$/.test(e.name) ? [path.join(dir, e.name)] : [],
  );
}

/** Unprefixed bg-X / text-Y token utilities that share one string literal. */
function paintedPairs(source, colours) {
  const names = Object.keys(colours).sort((a, b) => b.length - a.length).join('|');
  const bg = new RegExp(`(?<![\\w:/-])bg-(${names})(?![\\w/-])`);
  const ink = new RegExp(`(?<![\\w:/-])text-(${names})(?![\\w/-])`);
  const out = [];
  for (const m of source.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
    const b = bg.exec(m[2]);
    const t = ink.exec(m[2]);
    if (b && t) out.push({ fg: colours[t[1]], bg: colours[b[1]], where: m[2].slice(0, 60) });
  }
  return out;
}

describe('TOKEN_PAIRS covers every painted pair', () => {
  // @spec UI-DS-TOKEN-040
  it('finds pairs in a class string, and ignores variant-prefixed and opacity-modified utilities (self-check)', () => {
    const colours = colourTokens();
    expect(paintedPairs("'bg-text text-surface shadow-e2'", colours)).toEqual([{ fg: '--surface', bg: '--text', where: 'bg-text text-surface shadow-e2' }]);
    expect(paintedPairs("'hover:bg-bg text-text'", colours)).toEqual([]);
    expect(paintedPairs("'bg-text/40 text-text'", colours)).toEqual([]);
    expect(paintedPairs("'bg-surface border-control'", colours)).toEqual([]);
  });

  // @spec UI-DS-TOKEN-040
  it('declares, for both themes, every token pair the client sets on one element', () => {
    const colours = colourTokens();
    const files = ['src/ui', 'src/shell', 'src/app'].flatMap((d) => walk(path.join(REPO_ROOT, d)));
    expect(files.length).toBeGreaterThan(20);
    const found = files.flatMap((f) =>
      paintedPairs(readFileSync(f, 'utf8'), colours).map((p) => ({ ...p, file: path.relative(REPO_ROOT, f).split(path.sep).join('/') })),
    );
    expect(found.length, 'pairs found').toBeGreaterThan(10);
    const missing = [];
    for (const p of found) {
      for (const theme of ['light', 'dark']) {
        if (!TOKEN_PAIRS.some((d) => d.fg === p.fg && d.bg === p.bg && d.theme === theme)) {
          missing.push(`${p.file}: ${p.fg} on ${p.bg} (${theme})`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  // @spec UI-DS-TOKEN-040
  it('declares the tooltip pair, --surface ink on a --text fill, in both themes as text', () => {
    for (const theme of ['light', 'dark']) {
      expect(TOKEN_PAIRS.find((p) => p.fg === '--surface' && p.bg === '--text' && p.theme === theme)?.kind, theme).toBe('text');
    }
  });
});
