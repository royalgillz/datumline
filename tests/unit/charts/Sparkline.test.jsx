// Sparkline (sub-slice 3e, area E1): the word-sized custom SVG trend used in
// table cells, MetricCard and the Care Navigator context strip.
//
// Staged under tests/_pending/unit/charts/; the 3e pre-flight moves it
// unchanged to tests/unit/charts/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// the Sparkline paragraph and its list).
//
// Component contract under test (src/ui/charts/Sparkline.jsx):
//   Sparkline({ points: [{ key, value, smallSample }], markers: [{ key,
//     label }], label, domain }) renders one <svg role="img"> whose geometry
//   is read from SVG attributes in its own user units, with the plot height
//   taken from the viewBox (or the height attribute when there is none).
//   Test hooks, following the data-slot convention of src/ui:
//     data-slot="sparkline-line"         one element per run of consecutive
//                                        non-null values: a <polyline>, a
//                                        <line> or a <path> written with
//                                        absolute M and L commands;
//     data-slot="sparkline-dot"          a non-null point between two gaps;
//     data-slot="sparkline-small-sample" the hollow circle of a small-sample
//                                        point;
//     data-slot="sparkline-latest"       the filled dot of the latest
//                                        non-null point;
//     data-slot="sparkline-marker"       a marker's vertical <line>.
//   Dots and circles are <circle> (cx, cy) elements. The marker tooltip is a
//   <title> child of the marker, a title attribute, or the Tooltip primitive
//   (role "tooltip" on hover).
//   Colour and stroke width are read from a `var(--token)` attribute or
//   inline style, or from token utilities (`stroke-muted`, `fill-surface`,
//   `stroke-brand`, ...); jsdom computes neither, so both forms are accepted.
//
// Vitest project 'ui' (jsdom). Test data only.

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Sparkline } from '@/ui/charts/Sparkline.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';

// ---------------------------------------------------------------------------
// Readers

const CLASS_OF_TOKEN = { '--text': 'text', '--text-muted': 'muted', '--surface': 'surface', '--brand': 'brand' };

const classList = (el) => String(el.getAttribute('class') || '').split(/\s+/).filter(Boolean);

function paints(el, prop, token) {
  const varRef = new RegExp(`^var\\(${token}\\)$`);
  if (varRef.test(String(el.getAttribute(prop) || '').trim())) return true;
  if (varRef.test(String(el.style?.[prop] || '').trim())) return true;
  const name = CLASS_OF_TOKEN[token] || token.replace(/^--/, '');
  return classList(el).some((c) => c.split(':').pop() === `${prop}-${name}`);
}

function strokeWidth(el) {
  const attr = el.getAttribute('stroke-width') || el.style?.strokeWidth;
  if (attr) return Number.parseFloat(attr);
  const cls = classList(el).map((c) => c.split(':').pop()).find((c) => /^stroke-(?:\[[\d.]+(?:px)?\]|[\d.]+)$/.test(c));
  return cls ? Number.parseFloat(cls.replace(/^stroke-\[?/, '')) : Number.NaN;
}

/** The vertices of a line element: polyline points, line ends or absolute M/L path commands. */
function vertices(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === 'line') return [[+el.getAttribute('x1'), +el.getAttribute('y1')], [+el.getAttribute('x2'), +el.getAttribute('y2')]];
  const raw = tag === 'path' ? el.getAttribute('d') : el.getAttribute('points');
  if (tag === 'path') expect(raw, 'path written with absolute M and L commands').toMatch(/^[\sML\d.,eE+-]+$/);
  const nums = (raw.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi) || []).map(Number);
  const out = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push([nums[i], nums[i + 1]]);
  return out;
}

const centre = (el) => [Number.parseFloat(el.getAttribute('cx')), Number.parseFloat(el.getAttribute('cy'))];

function plotHeight(svg) {
  const vb = svg.getAttribute('viewBox');
  if (vb) return Number(vb.trim().split(/[\s,]+/)[3]);
  return Number.parseFloat(svg.getAttribute('height'));
}

const all = (root, slot) => [...root.querySelectorAll(`[data-slot="${slot}"]`)];
const near = (a, b, tolerance = 0.01) => Math.abs(a - b) <= tolerance;

function points(values, smallSampleAt = []) {
  return values.map((value, i) => ({ key: `2026-W${String(30 + i).padStart(2, '0')}`, value, smallSample: smallSampleAt.includes(i) }));
}

function renderSparkline(props) {
  const utils = render(
    <TooltipProvider>
      <Sparkline label="Average score, 7 weeks" markers={[]} {...props} />
    </TooltipProvider>,
  );
  return { ...utils, svg: utils.container.querySelector('svg') };
}

beforeAll(() => {
  installResizeObserverStub();
});

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

// ---------------------------------------------------------------------------

describe('Sparkline runs, gaps and dots', () => {
  // @spec UI-DS-CHART-017
  it('spaces points evenly, draws each run as a 1.5 px --text-muted line, a null as a gap and a point between gaps as a dot', () => {
    // Runs: indexes 0 to 1 and 5 to 6; index 3 sits between two gaps.
    const { svg } = renderSparkline({ points: points([10, 20, null, 30, null, 40, 50]) });
    const lines = all(svg, 'sparkline-line');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(paints(line, 'stroke', '--text-muted'), 'line in --text-muted').toBe(true);
      expect(strokeWidth(line), 'line 1.5 px').toBeCloseTo(1.5, 5);
    }
    const [first, second] = lines.map(vertices);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    const x0 = first[0][0];
    const step = first[1][0] - x0;
    expect(step).toBeGreaterThan(0);
    expect(near(second[0][0], x0 + 5 * step)).toBe(true);
    expect(near(second[1][0], x0 + 6 * step)).toBe(true);

    const dots = all(svg, 'sparkline-dot');
    expect(dots).toHaveLength(1);
    expect(near(centre(dots[0])[0], x0 + 3 * step)).toBe(true);

    // No mark at the null indexes: a gap, never a zero.
    const xs = [...lines.flatMap(vertices).map((v) => v[0]), ...svg.querySelectorAll('circle')].map((v) => (Array.isArray(v) || typeof v === 'number' ? v : centre(v)[0]));
    for (const gap of [2, 4]) expect(xs.some((x) => near(x, x0 + gap * step))).toBe(false);
  });
});

describe('Sparkline point styles', () => {
  // @spec UI-DS-CHART-018
  it('draws a small-sample point as a hollow circle and the latest non-null point as a filled --text dot', () => {
    const { svg } = renderSparkline({ points: points([10, 20, 30, 40, null], [1]) });
    const hollow = all(svg, 'sparkline-small-sample');
    expect(hollow).toHaveLength(1);
    expect(paints(hollow[0], 'stroke', '--text-muted'), 'hollow stroke --text-muted').toBe(true);
    expect(paints(hollow[0], 'fill', '--surface'), 'hollow fill --surface').toBe(true);

    const latest = all(svg, 'sparkline-latest');
    expect(latest).toHaveLength(1);
    expect(paints(latest[0], 'fill', '--text'), 'latest dot filled --text').toBe(true);

    // The latest non-null point is index 3 (index 4 is null), at the end of the run.
    const [run] = all(svg, 'sparkline-line').map(vertices);
    expect(near(centre(latest[0])[0], run[3][0])).toBe(true);
    expect(near(centre(hollow[0])[0], run[1][0])).toBe(true);
  });
});

describe('Sparkline markers', () => {
  // @spec UI-DS-CHART-019
  it('draws a marker as a 1 px --brand vertical line across the full height at its point, with its label in a tooltip', async () => {
    const pts = points([10, 20, 30, 40]);
    const { svg } = renderSparkline({ points: pts, markers: [{ key: pts[2].key, label: 'Coaching accepted 2026-08-17' }] });
    const markers = all(svg, 'sparkline-marker');
    expect(markers).toHaveLength(1);
    const marker = markers[0];
    const [[mx1, my1], [mx2, my2]] = vertices(marker);
    expect(near(mx1, mx2), 'vertical').toBe(true);
    const [run] = all(svg, 'sparkline-line').map(vertices);
    expect(near(mx1, run[2][0]), 'at the x of the point with the same key').toBe(true);
    const height = plotHeight(svg);
    expect(Math.min(my1, my2)).toBeLessThanOrEqual(0.5);
    expect(Math.max(my1, my2)).toBeGreaterThanOrEqual(height - 0.5);
    expect(paints(marker, 'stroke', '--brand'), 'marker in --brand').toBe(true);
    expect(strokeWidth(marker)).toBeCloseTo(1, 5);

    const title = marker.querySelector('title') || marker.parentElement.querySelector(':scope > title');
    let tip = title?.textContent || marker.getAttribute('title');
    if (!tip) {
      const user = userEvent.setup();
      await user.hover(marker);
      tip = (await screen.findByRole('tooltip')).textContent;
    }
    expect(tip).toContain('Coaching accepted 2026-08-17');
  });

  // @spec UI-DS-CHART-020
  it('draws no marker whose key matches no point and calls console.error once for it', () => {
    const { svg } = renderSparkline({ points: points([10, 20, 30]), markers: [{ key: 'no-such-week', label: 'Orphan marker' }] });
    expect(all(svg, 'sparkline-marker')).toHaveLength(0);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe('Sparkline scale', () => {
  const ysOf = (svg) => all(svg, 'sparkline-line').flatMap(vertices).map((v) => v[1]);

  // @spec UI-DS-CHART-021
  it('scales to domain when given, otherwise to the minimum and maximum of the non-null values', () => {
    const { svg: own, unmount } = renderSparkline({ points: points([40, 50, 60]) });
    const ownYs = ysOf(own);
    const span = Math.max(...ownYs) - Math.min(...ownYs);
    expect(span).toBeGreaterThan(0);
    // 50 sits halfway between 40 and 60; SVG y grows downwards.
    expect(ownYs[0]).toBeGreaterThan(ownYs[2]);
    expect(near(ownYs[1], (ownYs[0] + ownYs[2]) / 2)).toBe(true);
    unmount();

    // The explicit min-max domain reproduces the default.
    const { svg: same, unmount: unmountSame } = renderSparkline({ points: points([40, 50, 60]), domain: [40, 60] });
    ysOf(same).forEach((y, i) => expect(near(y, ownYs[i])).toBe(true));
    unmountSame();

    // On a 0 to 100 domain, 40 to 60 spans a fifth of the full 40 to 60 span.
    const { svg: wide } = renderSparkline({ points: points([40, 50, 60]), domain: [0, 100] });
    const wideYs = ysOf(wide);
    expect(Math.max(...wideYs) - Math.min(...wideYs)).toBeCloseTo(span * 0.2, 5);
  });

  // @spec UI-DS-CHART-021
  it('draws a flat series at mid-height', () => {
    const { svg } = renderSparkline({ points: points([5, 5, 5, 5]) });
    const height = plotHeight(svg);
    for (const y of ysOf(svg)) expect(Math.abs(y - height / 2)).toBeLessThanOrEqual(0.5);
  });
});

describe('Sparkline accessibility', () => {
  // @spec UI-DS-CHART-022
  it('renders an SVG with role img named by its label, with no focusable point or marker', () => {
    const pts = points([10, null, 30, 40], [2]);
    const { svg } = renderSparkline({ points: pts, markers: [{ key: pts[3].key, label: 'Coaching accepted' }], label: 'Average score, 4 weeks, 10 to 40' });
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Average score, 4 weeks, 10 to 40');
    expect(screen.getByRole('img', { name: 'Average score, 4 weeks, 10 to 40' })).toBe(svg);
    const focusable = [...svg.querySelectorAll('*')].filter((el) => {
      const tab = el.getAttribute('tabindex');
      return (tab !== null && Number(tab) >= 0) || el.tagName.toLowerCase() === 'a' || el.getAttribute('focusable') === 'true';
    });
    expect(focusable).toEqual([]);
    expect(svg.getAttribute('tabindex') === null || Number(svg.getAttribute('tabindex')) < 0).toBe(true);
  });

  // @spec UI-DS-CHART-023
  it('renders the muted text "No data" instead of a graphic when every value is null', () => {
    const { container } = renderSparkline({ points: points([null, null, null]) });
    expect(container.querySelector('svg')).toBeNull();
    const text = screen.getByText('No data');
    const muted = (el) => el && (classList(el).some((c) => c.split(':').pop() === 'text-muted') || /var\(--text-muted\)/.test(el.style?.color || ''));
    let node = text;
    while (node && node !== container && !muted(node)) node = node.parentElement;
    expect(muted(node), '"No data" in --text-muted').toBe(true);
  });
});
