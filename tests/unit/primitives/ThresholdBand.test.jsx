// ThresholdBand, the one threshold band primitive (build slice 11, sub-slice
// 11b, area B9; decision G291 in docs/research/slice11/decisions-11.md;
// slice-4 finding C7, slice-5 C21): src/ui/ThresholdBand.jsx, re-exported
// from src/ui/index.js, draws classification thresholds with band names,
// one label format and a visible score marker, its band fills declared as
// token pairs in src/ui/tokenPairs.js. It replaces the private BandDiagram
// functions of src/evaluation/RecordColumn.jsx and src/scoring/ScorePanel.jsx
// and has a specimen in the design-system gallery.
//
// Expected behavior comes from G291, the design-system design (Status
// Encodings: CLASSIFICATION_LABELS through label(); Tokens: TOKEN_PAIRS and
// the token contrast test; the BulletGraph caption form "{from} to {to}",
// UI-DS-CHART-026), the evaluation-page Record Column (UI-PAGE-RECORD-002:
// the snapshot thresholds with a marker at the score) and the scoring-form
// Score Panel (UI-SCORE-PANEL-013, 022 and 028: band names, no marker while
// there is no score, captions lowest band first).
//
// Spec citations: UI-DS-PRIM-020 to 024 (ThresholdBand). UI-PAGE-RECORD-002
// and UI-SCORE-PANEL-013 are reworded by G291 with their [x] markers kept, and
// are re-verified here for the replacement. UI-DS-DEV-009 is a G256 close-only
// citation (the gallery shows every primitive src/ui/index.js exports).
//
// DOM contract these tests read beside the design text (G291):
//   - ThresholdBand({ bands, score }): `bands` is the classification band
//     list as MDATA stores it (`[{ key, minScore }]`, any order); `score` a
//     number, or null or undefined while there is none;
//   - the root carries data-slot="threshold-band" and role="img"; its
//     accessible name holds formatScore(score) while a score exists and
//     every band caption;
//   - one segment per band, lowest band first, each with
//     data-slot="threshold-band-segment" and an inline width of
//     "{to - from}%" of the 0 to 100 scale;
//   - one caption per band, in bar order, reading "{band label} {from} to
//     {to}" (the BulletGraph bounds form), the top band ending at 100;
//   - the marker carries data-slot="threshold-band-marker", positioned by an
//     inline `left` of "{score}%" clamped to 0 and 100, rendered only while a
//     score exists;
//   - each segment paints one token (a `bg-*` utility mapped through the
//     `@theme inline` block of src/ui/index.css, or an inline or SVG
//     `var(--token)`), and the marker paints one token the same way.
//
// Vitest project 'ui' (jsdom). Test data only.
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as ui from '@/ui/index.js';
import { ThresholdBand } from '@/ui/ThresholdBand.jsx';
import { checkTokenPairs, parseTokens } from '@/ui/contrast.js';
import { formatScore } from '@/ui/format.js';
import { CLASSIFICATION_LABELS, label } from '@/ui/labels.js';
import { TOKEN_PAIRS } from '@/ui/tokenPairs.js';
import { readRepoFile } from '../helpers/tokens-theme-build.js';
import { resetBrowserState } from '../helpers/shell.jsx';

const DEFAULT_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 85 }),
  Object.freeze({ key: 'medium', minScore: 75 }),
  Object.freeze({ key: 'high', minScore: 65 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);
// A frozen snapshot with other thresholds, given out of order.
const SNAPSHOT_BANDS = Object.freeze([
  Object.freeze({ key: 'high', minScore: 68 }),
  Object.freeze({ key: 'meets_standard', minScore: 88 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
  Object.freeze({ key: 'medium', minScore: 78 }),
]);

const BAR_ORDER = Object.freeze(['critical', 'high', 'medium', 'meets_standard']);

const squash = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** "{label} {from} to {to}" for each band, lowest first. */
function captionsOf(bands) {
  const sorted = [...bands].sort((a, b) => a.minScore - b.minScore);
  return sorted.map((band, i) => `${label(CLASSIFICATION_LABELS, band.key)} ${band.minScore} to ${sorted[i + 1]?.minScore ?? 100}`);
}

function renderBand(props) {
  const view = render(<ThresholdBand {...props} />);
  const root = view.container.querySelector('[data-slot="threshold-band"]');
  return { ...view, root };
}

const segments = (root) => [...root.querySelectorAll('[data-slot="threshold-band-segment"]')];
const marker = (root) => root.querySelector('[data-slot="threshold-band-marker"]');

/** Tailwind colour name -> token, from the @theme inline block of index.css. */
function colourTokens() {
  const css = readRepoFile('src/ui/index.css');
  const block = css.match(/@theme inline\s*\{([\s\S]*?)\}/);
  return Object.fromEntries([...(block?.[1] ?? '').matchAll(/--color-([\w-]+):\s*var\((--[\w-]+)\)/g)].map((m) => [m[1], m[2]]));
}

/** The one token an element paints as its fill: a bg-* utility, an inline background or an SVG fill. */
function paintedToken(el, colours) {
  const inline = [el.style?.background, el.style?.backgroundColor, el.getAttribute('fill')].filter(Boolean).join(' ');
  const fromVar = /var\((--[\w-]+)\)/.exec(inline)?.[1];
  if (fromVar) return fromVar;
  const names = Object.keys(colours).sort((a, b) => b.length - a.length).join('|');
  const utility = new RegExp(`(?:^|\\s)bg-(${names})(?=\\s|$)`).exec(el.getAttribute('class') ?? '');
  return utility ? colours[utility[1]] : null;
}

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the primitive and its export', () => {
  // @spec UI-DS-DEV-009, UI-DS-PRIM-020
  it('is exported from src/ui/index.js as the same component', () => {
    expect(ui.ThresholdBand).toBe(ThresholdBand);
  });

  // @spec UI-PAGE-RECORD-002, UI-SCORE-PANEL-013, UI-DS-PRIM-020
  it('replaces the private BandDiagram functions of the record column and the score panel', () => {
    for (const file of ['src/evaluation/RecordColumn.jsx', 'src/scoring/ScorePanel.jsx']) {
      const source = readRepoFile(file);
      expect(source, `${file} keeps a private band diagram`).not.toMatch(/function\s+BandDiagram\b/);
      expect(source, `${file} imports ThresholdBand`).toMatch(/import\s*\{[^}]*\bThresholdBand\b[^}]*\}\s*from\s*['"][./]+ui\/(ThresholdBand\.jsx|index\.js)['"]/);
      expect(source, `${file} renders ThresholdBand`).toMatch(/<ThresholdBand\b/);
    }
  });
});

describe('bands, captions and marker', () => {
  // @spec UI-SCORE-PANEL-013, UI-DS-PRIM-021
  it('draws one segment per band, lowest band first, each as wide as its share of the 0 to 100 scale', () => {
    const { root } = renderBand({ bands: SNAPSHOT_BANDS, score: 76 });
    expect(root, 'the threshold band root').not.toBeNull();
    const widths = segments(root).map((s) => s.style.width);
    // critical 0 to 68, high 68 to 78, medium 78 to 88, meets_standard 88 to 100.
    expect(widths).toEqual(['68%', '10%', '10%', '12%']);
  });

  // @spec UI-SCORE-PANEL-028, UI-DS-PRIM-021
  it('names every band in one caption format, "{band} {from} to {to}", in bar order', () => {
    const { root } = renderBand({ bands: DEFAULT_BANDS, score: null });
    const expected = captionsOf(DEFAULT_BANDS);
    expect(expected).toEqual(['Critical 0 to 65', 'High 65 to 75', 'Medium 75 to 85', 'Meets Standard 85 to 100']);
    // The captions are in the accessible name; on screen the boundaries stand under the bar (UI-DS-PRIM-025).
    const name = squash(root.getAttribute('aria-label'));
    let from = 0;
    for (const caption of expected) {
      const at = name.indexOf(squash(caption), from);
      expect(at, `caption "${caption}" after the one before it`).toBeGreaterThanOrEqual(from);
      from = at + squash(caption).length;
    }
    // No other threshold form: no bare "65+".
    const text = squash(root.textContent);
    expect(text).not.toMatch(/\d\+/);
    expect(BAR_ORDER.map((key) => label(CLASSIFICATION_LABELS, key)).every((word) => text.includes(word))).toBe(true);
  });

  // @spec UI-PAGE-RECORD-002, UI-DS-PRIM-021
  it('takes the thresholds it is given, so a frozen snapshot shows its own bands', () => {
    const { root } = renderBand({ bands: SNAPSHOT_BANDS, score: 76 });
    const name = root.getAttribute('aria-label');
    for (const caption of captionsOf(SNAPSHOT_BANDS)) expect(name).toContain(caption);
    for (const other of ['0 to 65', '65 to 75', '75 to 85']) expect(name).not.toContain(other);
  });

  // @spec UI-PAGE-RECORD-002, UI-SCORE-PANEL-013, UI-DS-PRIM-022
  it('shows a marker at the score, clamped to the scale', () => {
    const at = (score) => {
      const { root, unmount } = renderBand({ bands: DEFAULT_BANDS, score });
      const left = marker(root)?.style.left ?? null;
      unmount();
      return left;
    };
    expect(at(76)).toBe('76%');
    expect(at(87.5)).toBe('87.5%');
    expect(at(0)).toBe('0%');
    expect(at(104)).toBe('100%');
    expect(at(-3)).toBe('0%');
  });

  // @spec UI-SCORE-PANEL-022, UI-DS-PRIM-022
  it('shows no marker while there is no score', () => {
    for (const score of [null, undefined]) {
      const { root, unmount } = renderBand({ bands: DEFAULT_BANDS, score });
      expect(marker(root), `score ${score}`).toBeNull();
      expect(segments(root)).toHaveLength(4);
      unmount();
    }
  });

  // @spec UI-DS-PRIM-023
  it('is one image whose name states the score and every band', () => {
    const { root } = renderBand({ bands: SNAPSHOT_BANDS, score: 76 });
    expect(root.getAttribute('role')).toBe('img');
    const name = root.getAttribute('aria-label') ?? '';
    expect(name).toContain(formatScore(76));
    for (const caption of captionsOf(SNAPSHOT_BANDS)) expect(name).toContain(caption);
  });

  // @spec UI-DS-PRIM-023
  it('names no score while there is none', () => {
    const { root } = renderBand({ bands: DEFAULT_BANDS, score: null });
    const name = root.getAttribute('aria-label') ?? '';
    expect(name).not.toMatch(/\d+\.\d%/);
    for (const caption of captionsOf(DEFAULT_BANDS)) expect(name).toContain(caption);
  });
});

describe('token contrast', () => {
  const tokens = parseTokens(readRepoFile('src/ui/tokens.css'));
  const results = checkTokenPairs(tokens, TOKEN_PAIRS);

  /** The checked pair `fg` on `bg` in `theme`, or undefined when TOKEN_PAIRS does not declare it. */
  const resultOf = (fg, bg, theme) => results.find((r) => r.fg === fg && r.bg === bg && r.theme === theme);

  // @spec UI-DS-PRIM-024
  it('paints each band with its own token, declared as a non-text pair on --surface that passes 3:1 in both themes', () => {
    const colours = colourTokens();
    const { root } = renderBand({ bands: DEFAULT_BANDS, score: 76 });
    const fills = segments(root).map((s) => paintedToken(s, colours));
    expect(fills.every(Boolean), `every segment paints a token: ${JSON.stringify(fills)}`).toBe(true);
    expect(new Set(fills).size, 'one token per band').toBe(fills.length);
    for (const token of fills) {
      for (const theme of ['light', 'dark']) {
        const r = resultOf(token, '--surface', theme);
        expect(r, `${theme} ${token} on --surface is declared`).toBeDefined();
        expect(r.kind, `${theme} ${token} on --surface`).toBe('non-text');
        expect(r.result, `${theme} ${token} on --surface: ${r.ratio}`).toBe('pass');
      }
    }
  });

  // @spec UI-DS-PRIM-024
  it('paints the score marker with a token declared against --surface that passes in both themes', () => {
    const colours = colourTokens();
    const { root } = renderBand({ bands: DEFAULT_BANDS, score: 76 });
    const token = paintedToken(marker(root), colours);
    expect(token, 'the marker paints a token').toBeTruthy();
    for (const theme of ['light', 'dark']) {
      const r = resultOf(token, '--surface', theme);
      expect(r, `${theme} ${token} on --surface is declared`).toBeDefined();
      expect(r.kind).not.toBe('exempt');
      expect(r.result, `${theme} ${token} on --surface: ${r.ratio}`).toBe('pass');
    }
  });
});

describe('gallery specimen', () => {
  // @spec UI-DS-DEV-009, UI-DS-PRIM-020
  it('shows ThresholdBand in the Primitives section with and without a score', async () => {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/dev/gallery`);
    const { App } = await import('@/app/App.jsx');
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Design system gallery' }, { timeout: 15000 });
    const primitives = screen.getByRole('heading', { name: 'Primitives' }).closest('section');
    const heading = [...primitives.querySelectorAll('h3')].find((h) => squash(h.textContent) === 'ThresholdBand');
    expect(heading, 'the ThresholdBand specimen').toBeDefined();
    const bands = [...heading.parentElement.querySelectorAll('[data-slot="threshold-band"]')];
    expect(bands.length).toBeGreaterThanOrEqual(2);
    expect(bands.some((b) => marker(b)), 'a band with a score marker').toBe(true);
    expect(bands.some((b) => !marker(b)), 'a band with no score').toBe(true);
  }, 30000);
});

describe('ref', () => {
  // @spec UI-DS-PRIM-003, UI-DS-PRIM-020
  it('forwards its ref to the root element', async () => {
    const { createRef } = await import('react');
    const ref = createRef();
    render(<ThresholdBand ref={ref} bands={DEFAULT_BANDS} score={76} />);
    expect(ref.current?.getAttribute('data-slot')).toBe('threshold-band');
  });
});
