// @vitest-environment node
// src/ui/index.css: Tailwind v4 import and sources, base layer, dark variant,
// tokens import and @theme inline mappings. Compiled with the same Tailwind
// compiler and scanner that @tailwindcss/vite uses, with web/ as the Vite root.
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { readRepoFile, repoPath, relFromRepo, toPosix } from '../helpers/tokens-theme-build.js';

const INDEX_CSS = 'src/ui/index.css';

let css;
let compiler;

async function compileIndexCss() {
  // Vite hands the plugin posix-style ids, so the bases are posix here too.
  return compile(css, { base: toPosix(path.dirname(repoPath(INDEX_CSS))), onDependency: () => {} });
}

// The scanner sources exactly as @tailwindcss/vite builds them, with the
// Groundline Vite root (web/) as the base for automatic detection.
function scannedFiles(c) {
  const viteRoot = toPosix(repoPath('web'));
  const rootSources = c.root === 'none' ? [] : c.root === null ? [{ base: viteRoot, pattern: '**/*', negated: false }] : [{ ...c.root, negated: false }];
  const scanner = new Scanner({ sources: rootSources.concat(c.sources) });
  scanner.scan();
  return scanner.files.map((f) => relFromRepo(path.resolve(f)));
}

beforeAll(async () => {
  css = readRepoFile(INDEX_CSS);
  compiler = await compileIndexCss();
});

describe('index.css directives', () => {
  // @spec UI-DS-BUILD-007
  it('contains @import "tailwindcss", the tokens import and an @theme inline block', () => {
    expect(css).toMatch(/@import\s+["']tailwindcss["'](\s+source\([^)]*\))?\s*;/);
    expect(css).toMatch(/@import\s+["']\.\/tokens\.css["']\s*;/);
    expect(css).toMatch(/@theme\s+inline\s*\{/);
  });

  // @spec UI-DS-BUILD-008
  it('excludes server/ from Tailwind sources with @source not "../../server"', () => {
    expect(css).toMatch(/@source\s+not\s+["']\.\.\/\.\.\/server["']\s*;/);
  });

  // @spec UI-DS-BUILD-024
  it('names only paths that exist in its @source and @source not directives', () => {
    const named = [...css.matchAll(/@source\s+(?:not\s+)?["']([^"']+)["']\s*;/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(0);
    const missing = named.filter((p) => !existsSync(path.resolve(path.dirname(repoPath(INDEX_CSS)), p)));
    expect(missing).toEqual([]);
  });

  // @spec UI-DS-BUILD-009, UI-DS-TOKEN-006, UI-DS-TOKEN-010, UI-DS-TOKEN-051
  it('has base layer rules for the default border colour (--border), the placeholder colour (--text-muted) and a pointer cursor on buttons', () => {
    const base = css.match(/@layer\s+base\s*\{([\s\S]*)/);
    expect(base, '@layer base block').not.toBeNull();
    const body = base[1];
    expect(body).toMatch(/border-color:\s*var\(--border\)/);
    expect(body).toMatch(/::placeholder[^{]*\{[^}]*color:\s*var\(--text-muted\)/);
    expect(body).not.toMatch(/::placeholder[^{]*\{[^}]*color:\s*var\(--text-disabled\)/);
    expect(body).toMatch(/button[^{]*\{[^}]*cursor:\s*pointer/);
  });

  // @spec UI-DS-BUILD-010
  it('declares the dark custom variant on data-theme=dark', () => {
    expect(css).toContain('@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));');
    const out = compiler.build(['dark:bg-surface']);
    expect(out).toContain(':where([data-theme=dark], [data-theme=dark] *)');
  });
});

describe('compiled output', () => {
  // @spec UI-DS-BUILD-001, UI-DS-TOKEN-001
  it('compiles with Tailwind v4 and carries the light and dark token declarations', () => {
    const out = compiler.build([]);
    expect(out).toMatch(/tailwindcss v4\./);
    expect(out).toMatch(/:root\s*\{[^}]*--surface:/);
    expect(out).toMatch(/:root\[data-theme="?dark"?\]\s*\{[^}]*--surface:/);
  });

  // @spec UI-DS-TOKEN-002
  it('maps the tokens through @theme inline so bg-surface, text-muted and border-control resolve to the token variables', () => {
    const out = compiler.build(['bg-surface', 'text-muted', 'border-control', 'text-brand']);
    expect(out).toMatch(/\.bg-surface\s*\{\s*background-color:\s*var\(--surface\)/);
    expect(out).toMatch(/\.text-muted\s*\{\s*color:\s*var\(--text-muted\)/);
    expect(out).toMatch(/\.border-control\s*\{[^}]*border-color:\s*var\(--border-control\)/);
    expect(out).toMatch(/\.text-brand\s*\{\s*color:\s*var\(--brand\)/);
  });

  // @spec UI-DS-STYLE-021
  it('defines the nav label style as 12/16/500, uppercase, +0.04em, in one nav-label utility', () => {
    const out = compiler.build(['nav-label']);
    const rule = out.match(/\.nav-label\s*\{([^}]*)\}/);
    expect(rule, '.nav-label rule').not.toBeNull();
    const body = rule[1];
    expect(body).toMatch(/font-size:\s*var\(--text-nav-label\)/);
    expect(body).toMatch(/line-height:\s*var\(--text-nav-label--line-height\)/);
    expect(body).toMatch(/font-weight:\s*var\(--text-nav-label--font-weight\)/);
    expect(body).toMatch(/letter-spacing:\s*var\(--text-nav-label--letter-spacing\)/);
    expect(body).toMatch(/text-transform:\s*uppercase/);
    // The type-scale values are theme variables, emitted once the utility is used.
    expect(out).toMatch(/--text-nav-label:\s*12px;/);
    expect(out).toMatch(/--text-nav-label--line-height:\s*16px;/);
    expect(out).toMatch(/--text-nav-label--font-weight:\s*500;/);
    expect(out).toMatch(/--text-nav-label--letter-spacing:\s*0\.04em;/);
  });

  // @spec UI-DS-BUILD-024
  it('takes Tailwind sources only from web/index.html and the Groundline files under src/', () => {
    const files = scannedFiles(compiler).map(toPosix);
    expect(files).toContain('web/index.html');
    expect(files).toContain('src/app/main.jsx');
    expect(files.some((f) => f.startsWith('src/ui/'))).toBe(true);
    const leaks = files.filter(
      (f) =>
        f === 'index.html' ||
        f === 'src/App.jsx' ||
        f === 'src/main.jsx' ||
        f.startsWith('src/components/') ||
        f.startsWith('src/lib/') ||
        f.startsWith('server/') ||
        f.startsWith('docs/') ||
        f.startsWith('node_modules/') ||
        f.startsWith('tests/'),
    );
    expect(leaks).toEqual([]);
  });
});
