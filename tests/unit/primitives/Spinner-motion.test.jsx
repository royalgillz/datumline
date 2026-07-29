// @vitest-environment node
// Spinner motion (UI-DS, Motion): the loading Spinner is the one animation
// outside overlays and highlights. It rotates continuously while shown, and
// under prefers-reduced-motion: reduce it is static (no rotation) and keeps
// its accessible busy semantics. The Spinner's markup is rendered on the
// server and its classes are compiled with the Groundline stylesheet, the
// same Tailwind compiler @tailwindcss/vite uses.
import { describe, it, expect, beforeAll } from 'vitest';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { compile } from '@tailwindcss/node';
import { Spinner } from '@/ui/Spinner';
import { Button } from '@/ui/Button';
import { readRepoFile, repoPath, toPosix } from '../helpers/tokens-theme-build.js';

let compiler;

beforeAll(async () => {
  compiler = await compile(readRepoFile('src/ui/index.css'), {
    base: toPosix(path.dirname(repoPath('src/ui/index.css'))),
    onDependency: () => {},
  });
});

const classesIn = (html) => [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean);
// A class name as it appears in a compiled selector (for example
// `.motion-reduce\:animate-none`), escaped for use inside a RegExp.
const selectorPattern = (c) =>
  c
    .replace(/[:[\]/.%]/g, (ch) => '\\' + ch)
    .replace(/[\\^$.*+?()[\]{}|]/g, (ch) => '\\' + ch);

/** The compiled CSS split into the rules outside and inside the reduced-motion media query. */
function compiledFor(html) {
  const out = compiler.build(classesIn(html));
  const reduced = [...out.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n  \}/g)].map((m) => m[1]).join('\n');
  const outside = out.replace(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n  \}/g, '');
  return { out, reduced, outside };
}

/** The declarations a class carries in a block of compiled CSS. */
function declarations(block, className) {
  const m = new RegExp('\\.' + selectorPattern(className) + '\\s*\\{([^}]*)\\}').exec(block);
  return m ? m[1] : null;
}

describe('Spinner motion', () => {
  // @spec UI-DS-STYLE-016
  it('rotates continuously while shown', () => {
    const html = renderToStaticMarkup(<Spinner label="Loading evaluations" />);
    const { out, outside } = compiledFor(html);
    const rotating = classesIn(html).filter((c) => /animation:/.test(declarations(outside, c) ?? ''));
    expect(rotating, 'a class that animates the glyph').toEqual(['animate-spin']);
    expect(declarations(outside, 'animate-spin')).toMatch(/animation:\s*var\(--animate-spin\)/);
    expect(out).toMatch(/--animate-spin:\s*spin \d+(\.\d+)?m?s linear infinite;/);
    expect(out).toMatch(/@keyframes spin\s*\{\s*to\s*\{\s*transform:\s*rotate\(360deg\)/);
  });

  // @spec UI-DS-STYLE-020, UI-DS-STYLE-018
  it('is static under prefers-reduced-motion: reduce: the rotating glyph has no animation there', () => {
    const html = renderToStaticMarkup(<Spinner />);
    const glyph = /<svg[^>]*class="([^"]*)"/.exec(html);
    expect(glyph, 'the spinner glyph').not.toBeNull();
    const glyphClasses = glyph[1].split(/\s+/);
    expect(glyphClasses).toContain('animate-spin');
    const { reduced } = compiledFor(html);
    const stopped = glyphClasses.filter((c) => /animation:\s*none/.test(declarations(reduced, c) ?? ''));
    expect(stopped.length, 'a reduced-motion rule sets animation: none on the glyph').toBeGreaterThan(0);
  });

  // @spec UI-DS-STYLE-020, UI-DS-PRIM-008
  it('keeps its busy semantics whatever the motion preference: a polite status with its label, and aria-busy on a loading Button', () => {
    // The markup carries no motion-dependent attribute: the reduced-motion
    // rule changes only the glyph's animation, never its role or label.
    const labelled = renderToStaticMarkup(<Spinner label="Loading evaluations" />);
    expect(labelled).toMatch(/role="status"/);
    expect(labelled).toContain('Loading evaluations');
    expect(labelled).not.toMatch(/prefers-reduced-motion|matchMedia/);
    const button = renderToStaticMarkup(<Button loading>Submitting</Button>);
    expect(button).toMatch(/aria-busy="true"/);
    expect(button).toMatch(/data-slot="spinner"/);
  });
});
