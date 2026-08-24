// Loading placeholders (UI-DS, Feedback): Skeleton only while a first load is
// pending, and neither Skeleton nor Spinner in place of an error. The
// primitives are checked for a placeholder-only structure (no message, no
// alert), and the Datumline sources are checked for how screens render them.
// The development-only design gallery (src/ui/dev/) shows the primitives as
// specimens and is outside these usage rules.
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Skeleton } from '@/ui/Skeleton';
import { Spinner } from '@/ui/Spinner';
import { findInSources, datumlineSources, stripComments } from './source-scan.js';

const isPrimitiveOrGallery = (rel) => /^src\/ui\/[^/]+\.jsx?$/.test(rel) || rel.startsWith('src/ui/dev/');

// A pending first-load gate in the text just before a render: a `loading ? ...` style condition, or a branch taken
// while the loaded value is still missing (`else if (!data) {`, `if (!form) { return (`), with no block opened since.
const LOADING_GATE = /(loading|pending|firstLoad|initialLoad)\w*\s*(\?|&&)\s*\(?\s*(<>\s*)?$/i;
const MISSING_BRANCH = /\bif\s*\(\s*!\s*[\w.?]+(\s*\|\|\s*!\s*[\w.?]+)*\s*\)\s*(\{[^{}]*|[^;{}]*)$/;
const gatedAt = (code, index) => {
  const before = code.slice(Math.max(0, index - 300), index);
  return LOADING_GATE.test(before) || MISSING_BRANCH.test(before);
};

/**
 * The first-load views of the sources: components and helpers named as one (`Loading...`, `...Skeleton`,
 * `...Skeletons`), each with the span of its definition. A view is gated when every place it is rendered or
 * called sits behind a first-load gate or inside another gated view.
 */
function gatedViewSpans(sources) {
  const views = [];
  for (const { rel, text } of sources) {
    const code = stripComments(text);
    const defs = /(?<![^\n])(?:export\s+)?(?:function\s+(Loading\w*|\w*Skeletons?)\b[\s\S]*?\r?\n\}\r?\n|const\s+(Loading\w*|\w*Skeletons?)\s*=\s*(?:[^\n]*;\r?\n|[\s\S]*?\r?\n\);?\r?\n))/g;
    for (const m of code.matchAll(defs)) views.push({ rel, name: m[1] ?? m[2], start: m.index, end: m.index + m[0].length });
  }
  const gated = new Set();
  const inside = (rel, index) => views.some((v) => gated.has(v) && v.rel === rel && index >= v.start && index < v.end);
  for (let changed = true; changed; ) {
    changed = false;
    for (const view of views) {
      if (gated.has(view)) continue;
      const uses = [];
      for (const { rel, text } of sources) {
        const code = stripComments(text);
        for (const m of code.matchAll(new RegExp(`<${view.name}\\b|\\b${view.name}\\(`, 'g'))) {
          if (rel === view.rel && m.index >= view.start && m.index < view.end) continue;
          uses.push({ rel, code, index: m.index });
        }
      }
      if (uses.length > 0 && uses.every((u) => gatedAt(u.code, u.index) || inside(u.rel, u.index))) {
        gated.add(view);
        changed = true;
      }
    }
  }
  return views.filter((v) => gated.has(v));
}

describe('Skeleton', () => {
  // @spec UI-DS-FEED-011, UI-DS-FEED-012
  it('is a content-free placeholder hidden from assistive technology, so it carries no message', () => {
    const { container } = render(<Skeleton className="w-1/2" />);
    const block = container.querySelector('[data-slot="skeleton"]');
    expect(block).not.toBeNull();
    expect(block).toHaveAttribute('aria-hidden', 'true');
    expect(block.textContent).toBe('');
    expect(block.getAttribute('role')).toBeNull();
  });

  // @spec UI-DS-FEED-011, UI-NAV-BOOT-007
  it('is rendered by screens only under a pending first-load condition', () => {
    const sources = datumlineSources();
    // The Booting frame (shell-and-navigation design, Boot and Session States,
    // Booting row: "Shell frame with skeletons") is a whole component whose
    // gate is the boot state: its skeletons count as gated only while App
    // renders it under the `booting` state alone.
    const app = stripComments(sources.find((s) => s.rel === 'src/app/App.jsx')?.text ?? '');
    const bootFrameGated =
      /case 'booting':\s*(return|screen\s*=)\s*\(?\s*<WorkspaceLoading\b/.test(app) && (app.match(/<WorkspaceLoading\b/g) ?? []).length === 1;
    const offenders = [];
    const views = gatedViewSpans(sources.filter(({ rel }) => !isPrimitiveOrGallery(rel)));
    for (const { rel, text } of sources) {
      if (isPrimitiveOrGallery(rel)) continue;
      const code = stripComments(text);
      const renders = code.match(/<Skeleton\b/g) ?? [];
      // A Skeleton is gated by a first-load condition before it, or by sitting inside a gated first-load view.
      const gated = [...code.matchAll(/<Skeleton\b/g)].filter(
        (m) => gatedAt(code, m.index) || views.some((v) => v.rel === rel && m.index >= v.start && m.index < v.end),
      );
      if (rel === 'src/shell/BootScreens.jsx' && bootFrameGated) {
        const frame = code.match(/export function WorkspaceLoading\b[\s\S]*?\r?\n\}\r?\n/)?.[0] ?? '';
        gated.push(...(frame.match(/<Skeleton\b/g) ?? []));
      }
      if (renders.length > gated.length) offenders.push(`${rel}: ${renders.length - gated.length} ungated Skeleton`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('Spinner', () => {
  // @spec UI-DS-FEED-012
  it('is decorative without a label and a polite status with one, never an alert', () => {
    const { container, rerender } = render(<Spinner />);
    let spinner = container.querySelector('[data-slot="spinner"]');
    expect(spinner).toHaveAttribute('aria-hidden', 'true');
    expect(spinner.getAttribute('role')).toBeNull();

    rerender(<Spinner label="Loading evaluations" />);
    spinner = container.querySelector('[data-slot="spinner"]');
    expect(spinner).toHaveAttribute('role', 'status');
    expect(spinner).toHaveTextContent('Loading evaluations');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});

describe('errors are never replaced by a loading placeholder', () => {
  // @spec UI-DS-FEED-012
  it('renders no Skeleton or Spinner on an error or failure condition', () => {
    const hits = findInSources(
      /(error|failed|failure|isError)\w*\s*(\?|&&)\s*\(?\s*(<>\s*)?<(Skeleton|Spinner)\b/gi,
      { exclude: isPrimitiveOrGallery },
    );
    expect(hits).toEqual([]);
  });
});
