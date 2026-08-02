// @vitest-environment node
// src/ui/index.css imports (UI-DS, Build Setup): Tailwind through
// `@import "tailwindcss"` with the source(...) option that UI-DS-BUILD-024
// relies on (without it the scanner takes the whole Vite root), the tokens
// import, and the @theme inline mappings that
// expose every colour and elevation token as a utility.
//
// Compiled with the same Tailwind compiler @tailwindcss/vite uses, so the
// source option is checked as Tailwind reads it, not only as text.
//
// Final location: tests/unit/build/index-css-imports.test.js (Vitest project
// "ui"; imports below are relative to that location).
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { compile } from '@tailwindcss/node';

import { readRepoFile, repoPath, toPosix } from '../helpers/tokens-theme-build.js';

const INDEX_CSS = 'src/ui/index.css';

let css;
let compiler;

beforeAll(async () => {
  css = readRepoFile(INDEX_CSS);
  compiler = await compile(css, { base: toPosix(path.dirname(repoPath(INDEX_CSS))), onDependency: () => {} });
});

/** The body of the `@theme inline { ... }` block. */
function themeInlineBody() {
  const m = css.match(/@theme\s+inline\s*\{([^}]*)\}/);
  expect(m, '@theme inline block').not.toBeNull();
  return m[1];
}

/** The custom properties tokens.css declares on :root. */
function lightTokenNames() {
  const tokens = readRepoFile('src/ui/tokens.css');
  const root = tokens.match(/(?:^|[\s,}]):root\s*\{([^}]*)\}/);
  expect(root, ':root block of tokens.css').not.toBeNull();
  return [...root[1].matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]);
}

describe('index.css imports', () => {
  // @spec UI-DS-BUILD-007
  it('imports Tailwind with @import "tailwindcss" carrying a source(...) option', () => {
    // The option is required, not optional: without it Tailwind scans the
    // whole Vite root automatically.
    expect(css).toMatch(/@import\s+["']tailwindcss["']\s+source\(\s*[^)\s][^)]*\)\s*;/);
    const imports = [...css.matchAll(/@import\s+["']tailwindcss["']([^;]*);/g)];
    expect(imports, 'one Tailwind import').toHaveLength(1);
    expect(imports[0][1]).toMatch(/source\(/);
  });

  // @spec UI-DS-BUILD-007
  it('gives Tailwind the source option, so the scanner does not detect sources from the Vite root', () => {
    // compile().root is null when the import has no source(...) option, which
    // makes the scanner take the whole Vite root (web/) automatically.
    expect(compiler.root, 'Tailwind sees a source option').not.toBeNull();
    const declared = compiler.sources.filter((s) => !s.negated).map((s) => s.pattern);
    expect(declared.length, 'explicit @source lines').toBeGreaterThan(0);
  });

  // @spec UI-DS-BUILD-007
  it('imports the tokens after Tailwind', () => {
    const tailwind = css.search(/@import\s+["']tailwindcss["']/);
    const tokens = css.search(/@import\s+["']\.\/tokens\.css["']\s*;/);
    expect(tailwind).toBeGreaterThanOrEqual(0);
    expect(tokens, 'the tokens import').toBeGreaterThan(tailwind);
  });

  // @spec UI-DS-BUILD-007
  it('maps every colour and elevation token through @theme inline', () => {
    const body = themeInlineBody();
    const mapped = new Map([...body.matchAll(/(--[\w-]+)\s*:\s*var\((--[\w-]+)\)\s*;/g)].map((m) => [m[2], m[1]]));
    const names = lightTokenNames();
    expect(names.length).toBeGreaterThan(20);
    for (const name of names) expect(mapped.has(name), `${name} is mapped in @theme inline`).toBe(true);
    // Colour tokens become --color-* utilities and elevations --shadow-*.
    for (const [token, themeVar] of mapped) {
      expect(themeVar, token).toMatch(token.startsWith('--elevation-') ? /^--shadow-/ : /^--color-/);
    }
    const out = compiler.build(['bg-surface', 'border-control', 'text-disabled', 'shadow-e2']);
    expect(out).toMatch(/\.bg-surface\s*\{\s*background-color:\s*var\(--surface\)/);
    expect(out).toMatch(/\.text-disabled\s*\{\s*color:\s*var\(--text-disabled\)/);
  });
});
