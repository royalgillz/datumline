// BulletGraph (sub-slice 3e, area E1): the custom SVG linear scale that
// replaces a gauge, with qualitative bands, a measure bar, a comparison tick
// and its caption.
//
// Staged under tests/_pending/unit/charts/; the 3e pre-flight moves it
// unchanged to tests/unit/charts/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// the BulletGraph paragraph; Data-visualization ramp, Chart chrome: bands in
// --viz-grid and --viz-band, measure and tick in --text) and decision G28 in
// docs/research/slice3/decisions-3.md (one range { from: 0, to: 100, label:
// null } for rates and the average score; Critical open from 0 to
// max(value, 1)).
//
// Component contract under test (src/ui/charts/BulletGraph.jsx):
//   BulletGraph({ value, display, ranges: [{ from, to, label }], tick:
//     { value, label } | null, tickSuppressedReason }).
//   Test hooks, following the data-slot convention of src/ui:
//     data-slot="bullet-graph"       the root;
//     data-slot="bullet-display"     the `display` text;
//     data-slot="bullet-band"        one <rect> per range, lowest first;
//     data-slot="bullet-measure"     the measure bar <rect>;
//     data-slot="bullet-tick"        the comparison tick (<rect> or <line>);
//     data-slot="bullet-band-label"  a band's label;
//     data-slot="bullet-caption"     the line under the graph holding
//                                    tick.label or tickSuppressedReason.
//   Horizontal geometry is read from the band, measure and tick x and width
//   attributes in the SVG's own units (numbers or percentages, one kind per
//   graph); proportions are taken against the bands' total extent, so the
//   unit does not matter. The painted pixel sizes (16 px graph, 4 px bar,
//   2 px tick) and the moving of a label wider than its band need real
//   layout and are checked in tests/e2e/gallery-charts.spec.js.
//   Colour is read from a `var(--token)` attribute or inline style, or from
//   token utilities (`fill-viz-grid`, `fill-text`, `text-muted`, ...).
//
// Vitest project 'ui' (jsdom). Test data only.

import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BulletGraph } from '@/ui/charts/BulletGraph.jsx';

// ---------------------------------------------------------------------------
// Readers

const CLASS_OF_TOKEN = { '--text': 'text', '--text-muted': 'muted' };
const classList = (el) => String(el.getAttribute('class') || '').split(/\s+/).filter(Boolean);

function paints(el, prop, token) {
  const varRef = new RegExp(`^var\\(${token}\\)$`);
  if (prop !== 'color' && varRef.test(String(el.getAttribute(prop) || '').trim())) return true;
  if (varRef.test(String(el.style?.[prop] || '').trim())) return true;
  const prefix = prop === 'color' ? 'text' : prop;
  const name = CLASS_OF_TOKEN[token] || token.replace(/^--/, '');
  return classList(el).some((c) => c.split(':').pop() === `${prefix}-${name}`);
}

function inheritsColour(el, token, stop) {
  for (let node = el; node && node !== stop?.parentElement; node = node.parentElement) {
    if (paints(node, 'color', token)) return true;
  }
  return false;
}

function hasClassUp(el, names, stop) {
  for (let node = el; node && node !== stop?.parentElement; node = node.parentElement) {
    if (classList(node).some((c) => names.includes(c.split(':').pop()))) return true;
  }
  return false;
}

const n = (el, attr) => Number.parseFloat(el.getAttribute(attr) || '0');
const slot = (root, name) => [...root.querySelectorAll(`[data-slot="${name}"]`)];

/** Horizontal extent of an element: rect x/width, or line x1. */
function span(el) {
  if (el.tagName.toLowerCase() === 'line') return { left: n(el, 'x1'), right: n(el, 'x2') };
  return { left: n(el, 'x'), right: n(el, 'x') + n(el, 'width') };
}

function scaleOf(root) {
  const bands = slot(root, 'bullet-band').map(span);
  const left = Math.min(...bands.map((b) => b.left));
  const right = Math.max(...bands.map((b) => b.right));
  return { left, width: right - left, at: (fraction) => left + fraction * (right - left) };
}

const near = (a, b, tolerance = 0.01) => Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b));

// ---------------------------------------------------------------------------
// Fixtures (test data only)

const RANGES = Object.freeze([
  { from: 0, to: 60, label: 'Below target' },
  { from: 60, to: 85, label: 'Near target' },
  { from: 85, to: 100, label: 'At target' },
]);
const TICK = Object.freeze({ value: 84.5, label: 'Previous period 84.5' });

function renderBullet(props = {}) {
  const utils = render(<BulletGraph value={72} display="72.0%" ranges={RANGES} tick={TICK} tickSuppressedReason={null} {...props} />);
  const root = utils.container.querySelector('[data-slot="bullet-graph"]');
  return { ...utils, root };
}

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

// ---------------------------------------------------------------------------

describe('BulletGraph scale, bands, measure and tick', () => {
  // @spec UI-DS-CHART-024
  it('draws one linear scale over a graded --viz-band ground, darkest at the lowest band and 0.3 at the highest', () => {
    const { root } = renderBullet();
    const bands = slot(root, 'bullet-band');
    expect(bands).toHaveLength(3);
    const scale = scaleOf(root);
    RANGES.forEach((range, i) => {
      const { left, right } = span(bands[i]);
      expect(near(left, scale.at(range.from / 100)), `band ${i} start`).toBe(true);
      expect(near(right, scale.at(range.to / 100)), `band ${i} end`).toBe(true);
    });
    for (const band of bands) expect(paints(band, 'fill', '--viz-band')).toBe(true);
    // Opacity steps evenly from 1 at the lowest band to 0.3 at the highest.
    expect(bands.map((band) => n(band, 'fill-opacity'))).toEqual([1, 0.65, 0.3]);

    // The bands fill the graph's height.
    const svg = bands[0].closest('svg');
    const vb = svg.getAttribute('viewBox');
    const height = vb ? Number(vb.split(/[\s,]+/)[3]) : n(svg, 'height');
    for (const band of bands) {
      expect(n(band, 'y')).toBeCloseTo(0, 5);
      expect(n(band, 'height')).toBeCloseTo(height, 5);
    }
  });

  // @spec UI-DS-CHART-024
  it('draws the 4 px --viz-cat-1 measure bar, vertically centred, from the scale start to the value', () => {
    const { root } = renderBullet();
    const scale = scaleOf(root);
    const [measure] = slot(root, 'bullet-measure');
    expect(measure).toBeDefined();
    const { left, right } = span(measure);
    expect(near(left, scale.left)).toBe(true);
    expect(near(right, scale.at(0.72))).toBe(true);
    expect(paints(measure, 'fill', '--viz-cat-1')).toBe(true);
    const band = slot(root, 'bullet-band')[0];
    const bandMiddle = n(band, 'y') + n(band, 'height') / 2;
    expect(n(measure, 'y') + n(measure, 'height') / 2).toBeCloseTo(bandMiddle, 5);
    // 4 px of a 16 px graph, so the bands show above and below it.
    expect(n(measure, 'height') / n(band, 'height')).toBeCloseTo(4 / 16, 5);
  });

  // @spec UI-DS-CHART-024
  it('clamps the measure and the tick to the scale', () => {
    const { root } = renderBullet({ value: 140, display: '140', tick: { value: 150, label: 'Previous period 150' } });
    const scale = scaleOf(root);
    const [measure] = slot(root, 'bullet-measure');
    expect(near(span(measure).right, scale.at(1))).toBe(true);
    const [tick] = slot(root, 'bullet-tick');
    const t = span(tick);
    expect(t.right).toBeLessThanOrEqual(scale.at(1) + 0.01 * scale.width);
    expect(t.left).toBeGreaterThanOrEqual(scale.at(1) - 0.05 * scale.width);
  });

  // @spec UI-DS-CHART-024
  it('draws the --text tick across the full height at tick.value', () => {
    const { root } = renderBullet();
    const scale = scaleOf(root);
    const [tick] = slot(root, 'bullet-tick');
    expect(tick).toBeDefined();
    const t = span(tick);
    expect(near((t.left + t.right) / 2, scale.at(0.845), 0.02)).toBe(true);
    const band = slot(root, 'bullet-band')[0];
    if (tick.tagName.toLowerCase() === 'line') {
      expect(paints(tick, 'stroke', '--text')).toBe(true);
      expect(Math.min(n(tick, 'y1'), n(tick, 'y2'))).toBeCloseTo(0, 5);
      expect(Math.max(n(tick, 'y1'), n(tick, 'y2'))).toBeCloseTo(n(band, 'height'), 5);
    } else {
      expect(paints(tick, 'fill', '--text')).toBe(true);
      expect(n(tick, 'y')).toBeCloseTo(0, 5);
      expect(n(tick, 'height')).toBeCloseTo(n(band, 'height'), 5);
    }
  });

  // @spec UI-DS-CHART-024
  it('shows display above the graph in body-strong tabular numbers', () => {
    const { root } = renderBullet();
    const [display] = slot(root, 'bullet-display');
    expect(display.textContent.trim()).toBe('72.0%');
    const svg = root.querySelector('svg');
    expect(display.compareDocumentPosition(svg) & Node.DOCUMENT_POSITION_FOLLOWING, 'display before the graph').toBeTruthy();
    expect(hasClassUp(display, ['text-body-strong'], root)).toBe(true);
    expect(hasClassUp(display, ['tabular-nums'], root)).toBe(true);
  });

  // @spec UI-DS-CHART-024
  it('draws the single G28 range as one --viz-grid band covering the scale', () => {
    const { root } = renderBullet({ value: 3, display: '3', ranges: [{ from: 0, to: 3, label: null }], tick: null });
    expect(slot(root, 'bullet-band')).toHaveLength(1);
    expect(paints(slot(root, 'bullet-band')[0], 'fill', '--viz-grid')).toBe(true);
    expect(slot(root, 'bullet-band-label')).toHaveLength(0);
    expect(near(span(slot(root, 'bullet-measure')[0]).right, scaleOf(root).at(1))).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe('BulletGraph invalid ranges', () => {
  // @spec UI-DS-CHART-025
  it.each([
    ['empty', []],
    ['not ascending', [{ from: 50, to: 100, label: null }, { from: 0, to: 50, label: null }]],
    ['not contiguous', [{ from: 0, to: 40, label: null }, { from: 50, to: 100, label: null }]],
  ])('calls console.error once and renders display as text only when ranges are %s', (_name, ranges) => {
    const { container } = render(<BulletGraph value={72} display="72.0%" ranges={ranges} tick={TICK} tickSuppressedReason={null} />);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText('72.0%')).toBeInTheDocument();
  });
});

describe('BulletGraph labels and caption', () => {
  // @spec UI-DS-CHART-026
  it('shows each non-null band label in caption-size --text-muted text, untruncated', () => {
    const ranges = [
      { from: 0, to: 60, label: 'Below target' },
      { from: 60, to: 85, label: null },
      { from: 85, to: 100, label: 'At or above the target for this program' },
    ];
    const { root } = renderBullet({ ranges });
    const labels = slot(root, 'bullet-band-label');
    expect(labels.map((l) => l.textContent.trim())).toEqual(['Below target', 'At or above the target for this program']);
    for (const label of labels) {
      expect(hasClassUp(label, ['text-caption'], root), 'caption size').toBe(true);
      expect(inheritsColour(label, '--text-muted', root), '--text-muted').toBe(true);
      expect(hasClassUp(label, ['truncate', 'text-ellipsis', 'line-clamp-1'], root), 'never truncated').toBe(false);
      expect(label.style.textOverflow).not.toBe('ellipsis');
    }
    // Under the graph.
    const svg = root.querySelector('svg');
    for (const label of labels) expect(svg.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-DS-CHART-026
  it('moves the labels, once any is wider than its band, to a boundary tick row and one caption naming the bands in order, untruncated', () => {
    // jsdom lays nothing out: a 400 px graph, each band cell its share of it,
    // each hidden copy 7 px per character.
    const GRAPH = 400;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      const width = this.hasAttribute('data-measure-index') ? this.textContent.length * 7 : (Number.parseFloat(this.style.width) / 100) * GRAPH || GRAPH;
      return { width, height: 16, top: 0, left: 0, right: width, bottom: 16, x: 0, y: 0, toJSON: () => ({}) };
    });
    try {
      const wideA = 'Meets Standard and above for this program';
      const wideB = 'High and Critical for this program';
      const ranges = [
        { from: 0, to: 60, label: 'Below target' },
        { from: 60, to: 85, label: wideB },
        { from: 85, to: 100, label: wideA },
      ];
      const { root } = renderBullet({ ranges, unit: '%' });
      const copies = [...root.querySelectorAll('[data-measure-index]')];
      expect(copies).toHaveLength(3);
      const bandRow = copies[0].parentElement.parentElement;

      // One wide label is enough: no label stays in the band row, even 'Below target', which fits.
      for (const label of slot(root, 'bullet-band-label')) expect(bandRow.contains(label)).toBe(false);

      // The boundary tick row: each place two bands meet, at its position, the last with the unit.
      const ticks = slot(root, 'bullet-boundary');
      expect(ticks.map((tick) => tick.textContent.trim())).toEqual(['60', '85%']);
      expect(ticks.map((tick) => Number.parseFloat(tick.style.left))).toEqual([60, 85]);
      for (const tick of ticks) expect(hasClassUp(tick, ['text-caption'], root)).toBe(true);

      // One caption names the bands in order, untruncated, under the graph.
      const [caption] = slot(root, 'bullet-band-names');
      expect(caption.textContent.replace(/\s+/g, ' ').trim()).toBe(`Bands, left to right: Below target, ${wideB}, ${wideA}`);
      expect(hasClassUp(caption, ['truncate', 'text-ellipsis', 'line-clamp-1'], root)).toBe(false);
      expect(inheritsColour(caption, '--text-muted', root)).toBe(true);
      expect(root.querySelector('svg').compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      rect.mockRestore();
    }
  });

  // A narrow graph under the WCAG 1.4.12 overrides: "75" and "85%" would overlap.
  // @spec UI-DS-CHART-049
  it('drops every second boundary value to a second line, at the same place, while neighbours are closer than 4 px', () => {
    const ranges = [
      { from: 0, to: 65, label: 'Critical' },
      { from: 65, to: 75, label: 'High' },
      { from: 75, to: 85, label: 'Medium' },
      { from: 85, to: 100, label: 'Meets Standard' },
    ];
    const boundaryLayout = (graph, perChar) => {
      const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
        if (this.dataset.slot === 'bullet-boundary') {
          const width = this.textContent.length * perChar;
          const left = (Number.parseFloat(this.style.left) / 100) * graph - width / 2;
          return { width, height: 18, top: 0, left, right: left + width, bottom: 18, x: left, y: 0, toJSON: () => ({}) };
        }
        // Every band label is wider than its band, so the tick row shows.
        const width = this.hasAttribute('data-measure-index') ? 1000 : (Number.parseFloat(this.style.width) / 100) * graph || graph;
        return { width, height: 16, top: 0, left: 0, right: width, bottom: 16, x: 0, y: 0, toJSON: () => ({}) };
      });
      try {
        const { root } = renderBullet({ ranges, unit: '%' });
        const ticks = slot(root, 'bullet-boundary');
        return { ticks, row: ticks[0].parentElement };
      } finally {
        rect.mockRestore();
      }
    };
    // 220 px wide, 11 px a character: "75" ends at 176 px, "85%" starts at 170.5 px.
    const crowded = boundaryLayout(220, 11);
    expect(crowded.ticks.map((t) => t.textContent)).toEqual(['65', '75', '85%']);
    expect(crowded.ticks.map((t) => Number.parseFloat(t.style.left))).toEqual([65, 75, 85]);
    expect(crowded.ticks.map((t) => t.style.top || '0')).toEqual(['0', '1lh', '0']);
    expect(crowded.row.style.height).toBe('2lh');
    // 400 px wide, 7 px a character: room to spare, one line.
    const roomy = boundaryLayout(400, 7);
    expect(roomy.ticks.map((t) => t.style.top || '0')).toEqual(['0', '0', '0']);
    expect(roomy.row.style.height).toBe('1lh');
  });

  // The 1.4.12 overrides arrive after load and widen the values: the row measures again when a value resizes.
  // @spec UI-DS-CHART-049
  it('measures the boundary values again when one resizes, and drops every second value once they crowd', async () => {
    const { act } = await import('@testing-library/react');
    const ranges = [
      { from: 0, to: 65, label: 'Critical' },
      { from: 65, to: 75, label: 'High' },
      { from: 75, to: 85, label: 'Medium' },
      { from: 85, to: 100, label: 'Meets Standard' },
    ];
    let perChar = 7;
    const observers = [];
    const Observer = vi.fn(function ResizeObserverFake(callback) {
      const observed = [];
      observers.push({ callback, observed });
      this.observe = (el) => observed.push(el);
      this.disconnect = () => {};
    });
    vi.stubGlobal('ResizeObserver', Observer);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      if (this.dataset.slot === 'bullet-boundary') {
        const width = this.textContent.length * perChar;
        const left = (Number.parseFloat(this.style.left) / 100) * 220 - width / 2;
        return { width, height: 18, top: 0, left, right: left + width, bottom: 18, x: left, y: 0, toJSON: () => ({}) };
      }
      const width = this.hasAttribute('data-measure-index') ? 1000 : (Number.parseFloat(this.style.width) / 100) * 220 || 220;
      return { width, height: 16, top: 0, left: 0, right: width, bottom: 16, x: 0, y: 0, toJSON: () => ({}) };
    });
    try {
      const { root } = renderBullet({ ranges, unit: '%' });
      const ticks = () => slot(root, 'bullet-boundary');
      expect(ticks().map((t) => t.style.top || '0')).toEqual(['0', '0', '0']);
      const watcher = observers.find((o) => o.observed.some((el) => el.dataset?.slot === 'bullet-boundary'));
      expect(watcher, 'the boundary values are observed').toBeDefined();
      perChar = 11;
      act(() => watcher.callback([]));
      expect(ticks().map((t) => t.style.top || '0')).toEqual(['0', '1lh', '0']);
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  // @spec UI-DS-CHART-027
  it('shows tick.label as caption text under the graph', () => {
    const { root } = renderBullet();
    const [caption] = slot(root, 'bullet-caption');
    expect(caption.textContent.trim()).toBe('Previous period 84.5');
    expect(hasClassUp(caption, ['text-caption'], root)).toBe(true);
    expect(root.querySelector('svg').compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-DS-CHART-027
  it('shows the suppression reason in muted text when tick is null, and nothing when both are null', () => {
    const { root, unmount } = renderBullet({ tick: null, tickSuppressedReason: 'No comparison: the previous period is a small sample' });
    const [caption] = slot(root, 'bullet-caption');
    expect(caption.textContent.trim()).toBe('No comparison: the previous period is a small sample');
    expect(inheritsColour(caption, '--text-muted', root)).toBe(true);
    expect(slot(root, 'bullet-tick')).toHaveLength(0);
    unmount();

    const { root: bare } = renderBullet({ tick: null, tickSuppressedReason: null });
    const captions = slot(bare, 'bullet-caption').filter((c) => c.textContent.trim() !== '');
    expect(captions).toHaveLength(0);
    expect(slot(bare, 'bullet-tick')).toHaveLength(0);
  });
});

describe('BulletGraph with a null value', () => {
  // @spec UI-DS-CHART-028
  it('draws no measure bar and renders display in muted text', () => {
    const { root } = renderBullet({ value: null, display: 'No data' });
    expect(slot(root, 'bullet-measure')).toHaveLength(0);
    const [display] = slot(root, 'bullet-display');
    expect(display.textContent.trim()).toBe('No data');
    expect(inheritsColour(display, '--text-muted', root)).toBe(true);
  });
});

describe('BulletGraph accessible name', () => {
  const nameOf = (root) => root.querySelector('svg[role="img"]').getAttribute('aria-label').trim().replace(/\.$/, '');

  // @spec UI-DS-CHART-029
  it('names the SVG "{display}, in {band label}. {tick label}"', () => {
    const { root } = renderBullet();
    expect(screen.getByRole('img')).toBe(root.querySelector('svg'));
    expect(nameOf(root)).toBe('72.0%, in Near target. Previous period 84.5');
  });

  // @spec UI-DS-CHART-029
  it('uses the suppression reason in place of the tick label', () => {
    const { root } = renderBullet({ tick: null, tickSuppressedReason: 'No comparison: small sample' });
    expect(nameOf(root)).toBe('72.0%, in Near target. No comparison: small sample');
  });

  // @spec UI-DS-CHART-029
  it('leaves out each absent part', () => {
    const { root, unmount } = renderBullet({ ranges: [{ from: 0, to: 100, label: null }] });
    expect(nameOf(root)).toBe('72.0%. Previous period 84.5');
    unmount();
    const { root: noTick, unmount: unmount2 } = renderBullet({ tick: null, tickSuppressedReason: null });
    expect(nameOf(noTick)).toBe('72.0%, in Near target');
    unmount2();
    const { root: nothing } = renderBullet({ value: null, display: 'No data', tick: null, tickSuppressedReason: null });
    expect(nameOf(nothing)).toBe('No data');
  });
});
