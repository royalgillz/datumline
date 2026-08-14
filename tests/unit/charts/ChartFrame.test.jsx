// ChartFrame and its direct-label helpers (sub-slice 3e, area E1): the frame
// every Recharts chart sits in, its heading and subtitle, the data table
// toggle, the below-minimum empty state, figure labelling, the absence of a
// legend, small multiples and the fail-loud path for a missing yDomain; and
// LineEndLabel and BarValueLabel.
//
// Staged under tests/_pending/unit/charts/; the 3e pre-flight moves it
// unchanged to tests/unit/charts/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// chart grammar, the ChartFrame props table and the paragraphs under it; the
// Data-visualization ramp and its Chart chrome table) and the plan notes for
// area E1 in docs/research/slice3/slice3-plan.json.
//
// Component contract under test (src/ui/charts/ChartFrame.jsx):
//   ChartFrame({ name, headline, subtitle, series: [{ key, label }], yDomain,
//     renderChart({ series, yDomain, panel }), table: { caption, columns:
//     [{ key, label }], rows: [{ [columnKey]: text }] }, pointCount,
//     minPoints, emptyText, headingLevel }) as the design's props table
//     states. The table's columns are `{ key, label }` and each row is an
//     object of display text keyed by column key.
//   Test hooks, following the data-slot convention of src/ui: the frame's
//     Card keeps data-slot="card"; each small-multiple panel carries
//     data-slot="chart-panel".
//   LineEndLabel({ series: [{ key, label, ys }], x }) is an SVG layer for a
//     Recharts chart (rendered as a chart child): `ys` holds the plotted
//     pixel y of each of the series' points in order, null where the value is
//     null; `x` is the left edge of the plot's right margin. It renders one
//     SVG <text> per series that has a non-null point, holding the series
//     label.
//   BarValueLabel is Recharts label content: it receives the bar's `{ x, y,
//     width, height, value }` plus Recharts' `layout` ("vertical" for
//     horizontal bars, "horizontal" for columns) and renders one SVG <text>
//     holding `value` as given.
//   CLASSIFICATION_VIZ (the classification fill and marker of each
//     classification) is exercised in tests/unit/tokens/viz-tokens.test.js.
//   Colour and size are read from token utilities (`fill-text`,
//   `text-muted`, `text-caption`, ...) or from a `var(--token)` attribute or
//   inline style; jsdom computes neither, so both forms are accepted.
//
// Painted geometry (panel widths, equal panel heights) needs real layout and
// is checked in tests/e2e/gallery-charts.spec.js.
//
// Vitest project 'ui' (jsdom). Test data only.

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BarValueLabel, ChartFrame, LineEndLabel } from '@/ui/charts/ChartFrame.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';

// ---------------------------------------------------------------------------
// Paint and size readers

const CLASS_OF_TOKEN = { '--text': 'text', '--text-muted': 'muted', '--surface': 'surface', '--brand': 'brand' };

function classList(el) {
  return String(el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
}

/** True when `el` paints `prop` (fill, stroke or color) with `token`, by attribute, inline style or utility. */
function paints(el, prop, token) {
  const varRef = new RegExp(`^var\\(${token}\\)$`);
  if (prop !== 'color' && varRef.test(String(el.getAttribute(prop) || '').trim())) return true;
  if (varRef.test(String(el.style?.[prop] || '').trim())) return true;
  const prefix = prop === 'color' ? 'text' : prop;
  const name = CLASS_OF_TOKEN[token] || token.replace(/^--/, '');
  return classList(el).some((c) => c.split(':').pop() === `${prefix}-${name}`);
}

/** The element or its nearest ancestor (up to `stop`) satisfying `test`. */
function selfOrAncestor(el, test, stop = document.body) {
  for (let node = el; node && node !== stop.parentElement; node = node.parentElement) {
    if (test(node)) return node;
  }
  return null;
}

const textInk = (el, token) => Boolean(selfOrAncestor(el, (n) => paints(n, 'color', token) || paints(n, 'fill', token)));

function isCaption(el) {
  return Boolean(
    selfOrAncestor(el, (n) => {
      if (classList(n).some((c) => c.split(':').pop() === 'text-caption')) return true;
      const size = n.getAttribute('font-size') || n.style?.fontSize || '';
      return /^12(px)?$/.test(String(size).trim());
    }),
  );
}

function isSmall(el) {
  return Boolean(selfOrAncestor(el, (n) => classList(n).some((c) => ['text-small', 'text-sm'].includes(c.split(':').pop()))));
}

/** The first text node under `root` whose text contains `text`. */
function textNodeContaining(root, text) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent.includes(text)) return node;
  }
  return null;
}

const num = (el, attr) => Number.parseFloat(el.getAttribute(attr));

// ---------------------------------------------------------------------------
// Fixtures (test data only)

const ONE_SERIES = Object.freeze([{ key: 'score', label: 'Average score' }]);
const FIVE_SERIES = Object.freeze([
  { key: 'HAVEN', label: 'Haven program' },
  { key: 'NOVA', label: 'Nova program' },
  { key: 'ORBIT', label: 'Orbit program' },
  { key: 'PRISM', label: 'Prism program' },
  { key: 'QUILL', label: 'Quill program' },
]);

const TABLE = Object.freeze({
  caption: 'Average score by week',
  columns: [
    { key: 'week', label: 'Week of' },
    { key: 'score', label: 'Average score' },
  ],
  rows: [
    { week: '2026-09-07', score: '84.5' },
    { week: '2026-09-14', score: '82.4' },
    { week: '2026-09-21', score: '81.0' },
  ],
});

const HEADLINE = 'Average score 82.4, down 2.1 from the previous 4 weeks';
const SUBTITLE = 'Average score by week, by encounter date, 2026-08-03 to 2026-09-27, n = 148';
const EMPTY_TEXT = 'Not enough data for a trend: 2 points in this period';

const stubChart = vi.fn(() => <svg data-testid="chart-body" />);

function frame(overrides = {}) {
  return (
    <ChartFrame
      name="Score trend"
      headline={HEADLINE}
      subtitle={SUBTITLE}
      series={ONE_SERIES}
      renderChart={stubChart}
      table={TABLE}
      pointCount={8}
      minPoints={3}
      emptyText={EMPTY_TEXT}
      {...overrides}
    />
  );
}

beforeAll(() => {
  installResizeObserverStub();
});

let errorSpy;
beforeEach(() => {
  stubChart.mockClear();
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  errorSpy.mockRestore();
});

// ---------------------------------------------------------------------------
// ChartFrame

describe('ChartFrame heading, subtitle and card', () => {
  // @spec UI-DS-CHART-001
  it('wraps the chart in an e0 Card holding a figure with the headline heading, the name above it and the subtitle beneath', () => {
    const { container } = render(frame());
    const figure = container.querySelector('figure');
    expect(figure, 'a figure element').not.toBeNull();
    const card = figure.closest('[data-slot="card"]');
    expect(card, 'the figure sits in a Card').not.toBeNull();
    expect(classList(card).filter((c) => /^shadow-(?!none$|e0$)/.test(c.split(':').pop())), 'elevation e0: no shadow').toEqual([]);

    const heading = within(figure).getByRole('heading', { level: 2, name: new RegExp(HEADLINE.replace(/[.,]/g, '.')) });
    expect(heading).toHaveTextContent(HEADLINE);

    // The plain name sits above the headline, in caption-size --text-muted text.
    const nameEl = within(figure).getByText('Score trend', { exact: true });
    const headlineText = textNodeContaining(figure, HEADLINE);
    expect(headlineText, 'the headline text').not.toBeNull();
    expect(nameEl.compareDocumentPosition(headlineText) & Node.DOCUMENT_POSITION_FOLLOWING, 'name before headline').toBeTruthy();
    expect(isCaption(nameEl), 'name in caption size').toBe(true);
    expect(textInk(nameEl, '--text-muted'), 'name in --text-muted').toBe(true);

    // The subtitle follows the heading in small --text-muted text, and the chart follows.
    const subtitle = within(figure).getByText(SUBTITLE);
    expect(heading.compareDocumentPosition(subtitle) & Node.DOCUMENT_POSITION_FOLLOWING, 'subtitle beneath heading').toBeTruthy();
    expect(isSmall(subtitle), 'subtitle in small text').toBe(true);
    expect(textInk(subtitle, '--text-muted'), 'subtitle in --text-muted').toBe(true);
    expect(within(figure).getByTestId('chart-body')).toBeInTheDocument();
  });

  // @spec UI-DS-CHART-001
  it('falls back to the plain name alone as the heading when headline is null', () => {
    const { container } = render(frame({ headline: null }));
    const figure = container.querySelector('figure');
    const heading = within(figure).getByRole('heading', { level: 2 });
    expect(heading.textContent.trim()).toBe('Score trend');
    expect(within(figure).getAllByText('Score trend', { exact: true })).toHaveLength(1);
    expect(within(figure).getByText(SUBTITLE)).toBeInTheDocument();
  });

  // @spec UI-DS-CHART-012
  it('labels the figure by its heading and describes it by its subtitle', () => {
    const { container } = render(frame());
    const figure = container.querySelector('figure');
    const heading = within(figure).getByRole('heading', { level: 2 });
    const labelIds = String(figure.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    expect(labelIds.length, 'aria-labelledby is set').toBeGreaterThan(0);
    const labelled = labelIds.map((id) => document.getElementById(id));
    expect(labelled.some((el) => el && (el === heading || el.contains(heading) || heading.contains(el))), 'labelled by the heading').toBe(true);
    const describedIds = String(figure.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    expect(describedIds.map((id) => document.getElementById(id)?.textContent.trim())).toContain(SUBTITLE);
    expect(screen.getByRole('figure')).toHaveAccessibleDescription(SUBTITLE);
    expect(screen.getByRole('figure', { name: new RegExp(HEADLINE.slice(0, 20)) })).toBe(figure);
  });

  // @spec UI-DS-CHART-001
  it('uses a level 3 heading when headingLevel is 3', () => {
    const { container } = render(frame({ headingLevel: 3 }));
    const figure = container.querySelector('figure');
    expect(within(figure).getByRole('heading', { level: 3 })).toHaveTextContent(HEADLINE);
    expect(within(figure).queryByRole('heading', { level: 2 })).toBeNull();
  });
});

describe('ChartFrame data table', () => {
  // @spec UI-DS-CHART-002
  it('offers a "Show data table" toggle that renders the same series as an accessible table', async () => {
    const user = userEvent.setup();
    const { container } = render(frame());
    const figure = container.querySelector('figure');
    expect(within(figure).queryByRole('table')).toBeNull();

    await user.click(within(figure).getByRole('button', { name: /show data table/i }));
    const table = within(figure).getByRole('table', { name: TABLE.caption });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((h) => h.textContent.trim())).toEqual(TABLE.columns.map((c) => c.label));
    for (const th of headers) expect(th.tagName).toBe('TH');
    for (const th of headers) expect(th.getAttribute('scope')).toBe('col');
    const body = [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim()));
    expect(body).toEqual(TABLE.rows.map((r) => TABLE.columns.map((c) => r[c.key])));

    // The toggle hides the table again.
    await user.click(within(figure).getByRole('button', { name: /data table/i }));
    expect(within(figure).queryByRole('table')).toBeNull();
  });
});

describe('ChartFrame below its minimum point count', () => {
  // @spec UI-DS-CHART-003
  it('shows the heading, the subtitle and the empty-state text instead of the chart', () => {
    const { container } = render(frame({ pointCount: 2, minPoints: 3 }));
    const figure = container.querySelector('figure');
    expect(within(figure).getByRole('heading', { level: 2 })).toBeInTheDocument();
    expect(within(figure).getByText(SUBTITLE)).toBeInTheDocument();
    expect(within(figure).getByText(EMPTY_TEXT)).toBeInTheDocument();
    expect(within(figure).queryByTestId('chart-body')).toBeNull();
    expect(stubChart).not.toHaveBeenCalled();
  });

  // @spec UI-DS-CHART-003
  it('draws the chart once the point count reaches the minimum', () => {
    const { container } = render(frame({ pointCount: 3, minPoints: 3 }));
    const figure = container.querySelector('figure');
    expect(within(figure).getByTestId('chart-body')).toBeInTheDocument();
    expect(within(figure).queryByText(EMPTY_TEXT)).toBeNull();
  });
});

describe('ChartFrame has no legend', () => {
  // @spec UI-DS-CHART-011, UI-DS-CHART-005
  it('renders no legend and ignores a legend passed to it', () => {
    const { container } = render(frame({ legend: <div data-testid="legend-attempt">Legend</div>, series: FIVE_SERIES.slice(0, 3) }));
    expect(screen.queryByTestId('legend-attempt')).toBeNull();
    expect(container.querySelector('.recharts-legend-wrapper, [data-slot*="legend"], legend')).toBeNull();
    expect(screen.queryByText('Legend')).toBeNull();
  });
});

describe('ChartFrame small multiples', () => {
  // @spec UI-DS-CHART-013
  it('draws one chart with every series when it receives four series or fewer', () => {
    const four = FIVE_SERIES.slice(0, 4);
    const { container } = render(frame({ series: four, yDomain: [0, 100] }));
    expect(container.querySelectorAll('[data-slot="chart-panel"]')).toHaveLength(0);
    expect(stubChart).toHaveBeenCalledTimes(1);
    const [arg] = stubChart.mock.calls[0];
    expect(arg.series.map((s) => s.key)).toEqual(four.map((s) => s.key));
    expect(arg.panel).toBeNull();
  });

  // @spec UI-DS-CHART-013
  it('lays out one panel per series in series order, each drawn with the one yDomain and titled one heading level below the frame', () => {
    const { container } = render(frame({ series: FIVE_SERIES, yDomain: [0, 100] }));
    const panels = [...container.querySelectorAll('[data-slot="chart-panel"]')];
    expect(panels).toHaveLength(5);
    panels.forEach((panel, index) => {
      const title = within(panel).getByRole('heading', { level: 3 });
      expect(title.textContent.trim()).toBe(FIVE_SERIES[index].label);
    });

    expect(stubChart).toHaveBeenCalledTimes(5);
    stubChart.mock.calls.forEach(([arg], index) => {
      expect(arg.series.map((s) => s.key)).toEqual([FIVE_SERIES[index].key]);
      expect(arg.yDomain).toEqual([0, 100]);
      expect(arg.panel).toEqual({ index, count: 5 });
    });

    // Wrapping rows of panels with a 220 px basis (basis-55) that grow to fill their row (UI-DS-CHART-037; painted widths: gallery spec).
    const grid = panels[0].parentElement;
    expect(grid.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex', 'flex-wrap']));
    for (const panel of panels) expect(panel.className.split(/\s+/)).toEqual(expect.arrayContaining(['grow', 'basis-55']));
  });

  // @spec UI-DS-CHART-013
  it('titles the panels at level 4 under a level 3 frame heading', () => {
    const { container } = render(frame({ series: FIVE_SERIES, yDomain: [0, 100], headingLevel: 3 }));
    const panels = [...container.querySelectorAll('[data-slot="chart-panel"]')];
    expect(panels).toHaveLength(5);
    for (const [index, panel] of panels.entries()) {
      expect(within(panel).getByRole('heading', { level: 4 }).textContent.trim()).toBe(FIVE_SERIES[index].label);
    }
  });

  // @spec UI-DS-CHART-014
  it('without a yDomain, calls console.error once per chart name and renders the data table in place of the chart', () => {
    const { container, unmount } = render(frame({ name: 'Panels without domain A', series: FIVE_SERIES, yDomain: undefined }));
    expect(stubChart).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-slot="chart-panel"]')).toHaveLength(0);
    expect(within(container.querySelector('figure')).getByRole('table', { name: TABLE.caption })).toBeInTheDocument();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    unmount();

    // The same chart name again: no second report.
    render(frame({ name: 'Panels without domain A', series: FIVE_SERIES, yDomain: undefined }));
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // Another chart name: reported once more.
    render(frame({ name: 'Panels without domain B', series: FIVE_SERIES, yDomain: undefined }));
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  // @spec UI-DS-CHART-030
  it("with layout 'small_multiples', lays out one panel per series at two series, each drawn with the one yDomain", () => {
    const two = FIVE_SERIES.slice(0, 2);
    const { container } = render(frame({ series: two, yDomain: [0, 60], layout: 'small_multiples' }));
    const panels = [...container.querySelectorAll('[data-slot="chart-panel"]')];
    expect(panels).toHaveLength(2);
    panels.forEach((panel, index) => {
      expect(within(panel).getByRole('heading', { level: 3 }).textContent.trim()).toBe(two[index].label);
    });
    expect(stubChart).toHaveBeenCalledTimes(2);
    stubChart.mock.calls.forEach(([arg], index) => {
      expect(arg.series.map((s) => s.key)).toEqual([two[index].key]);
      expect(arg.yDomain).toEqual([0, 60]);
      expect(arg.panel).toEqual({ index, count: 2 });
    });
  });

  // @spec UI-DS-CHART-030
  it("with layout 'small_multiples' and no yDomain, calls console.error once per chart name and renders the data table in place of the chart", () => {
    const { container, unmount } = render(frame({ name: 'Requested panels without domain', series: FIVE_SERIES.slice(0, 2), yDomain: undefined, layout: 'small_multiples' }));
    expect(stubChart).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-slot="chart-panel"]')).toHaveLength(0);
    expect(within(container.querySelector('figure')).getByRole('table', { name: TABLE.caption })).toBeInTheDocument();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    unmount();

    // The same chart name again: no second report.
    render(frame({ name: 'Requested panels without domain', series: FIVE_SERIES.slice(0, 2), yDomain: undefined, layout: 'small_multiples' }));
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // Another chart name: reported once more.
    render(frame({ name: 'Requested panels without domain B', series: FIVE_SERIES.slice(0, 2), yDomain: undefined, layout: 'small_multiples' }));
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Direct-label helpers

function renderInSvg(node) {
  const { container } = render(<svg viewBox="0 0 400 200">{node}</svg>);
  return container.querySelector('svg');
}

describe('LineEndLabel', () => {
  // @spec UI-DS-CHART-015, UI-DS-CHART-005
  it('writes each series label beside its last non-null point, in the right margin, in caption-size --text', () => {
    const svg = renderInSvg(
      <LineEndLabel
        x={340}
        series={[
          { key: 'HAVEN', label: 'Haven program', ys: [120, 100, 60, null] },
          { key: 'NOVA', label: 'Nova program', ys: [150, 160, 170, 180] },
        ]}
      />,
    );
    const texts = [...svg.querySelectorAll('text')];
    expect(texts.map((t) => t.textContent.trim()).sort()).toEqual(['Haven program', 'Nova program']);
    const haven = texts.find((t) => t.textContent.includes('Haven'));
    const nova = texts.find((t) => t.textContent.includes('Nova'));
    // Beside the last non-null point (60 for Haven, whose last value is null; 180 for Nova).
    expect(Math.abs(num(haven, 'y') - 60)).toBeLessThanOrEqual(6);
    expect(Math.abs(num(nova, 'y') - 180)).toBeLessThanOrEqual(6);
    for (const t of texts) {
      expect(num(t, 'x'), 'in the right margin').toBeGreaterThanOrEqual(340);
      expect(isCaption(t), 'caption size').toBe(true);
      expect(textInk(t, '--text'), 'written in --text').toBe(true);
      expect(String(t.getAttribute('fill') || '')).not.toMatch(/--viz-/);
      expect(classList(t).some((c) => /(?:^|:)fill-viz-/.test(c))).toBe(false);
    }
  });

  // @spec UI-DS-CHART-015
  it('pushes labels apart to at least 16 px between baselines, keeping their order', () => {
    const svg = renderInSvg(
      <LineEndLabel
        x={340}
        series={[
          { key: 'A', label: 'Series A', ys: [80, 100] },
          { key: 'B', label: 'Series B', ys: [90, 104] },
          { key: 'C', label: 'Series C', ys: [95, 108] },
        ]}
      />,
    );
    const ys = ['Series A', 'Series B', 'Series C'].map((label) => num([...svg.querySelectorAll('text')].find((t) => t.textContent.trim() === label), 'y'));
    expect(ys[0]).toBeLessThan(ys[1]);
    expect(ys[1]).toBeLessThan(ys[2]);
    expect(ys[1] - ys[0]).toBeGreaterThanOrEqual(16 - 0.01);
    expect(ys[2] - ys[1]).toBeGreaterThanOrEqual(16 - 0.01);
  });

  // @spec UI-DS-CHART-015
  it('writes no label for a series with no non-null point', () => {
    const svg = renderInSvg(<LineEndLabel x={340} series={[{ key: 'A', label: 'Series A', ys: [null, null] }]} />);
    expect(svg.querySelectorAll('text')).toHaveLength(0);
  });
});

describe('BarValueLabel', () => {
  // @spec UI-DS-CHART-015, UI-DS-CHART-005
  it('writes a horizontal bar value just past the bar end, in caption-size --text', () => {
    const svg = renderInSvg(<BarValueLabel x={40} y={20} width={120} height={16} value="18" layout="vertical" />);
    const text = svg.querySelector('text');
    expect(text.textContent.trim()).toBe('18');
    expect(num(text, 'x')).toBeGreaterThanOrEqual(160);
    expect(num(text, 'x')).toBeLessThanOrEqual(160 + 12);
    expect(num(text, 'y')).toBeGreaterThanOrEqual(20);
    expect(num(text, 'y')).toBeLessThanOrEqual(36 + 4);
    expect(isCaption(text)).toBe(true);
    expect(textInk(text, '--text')).toBe(true);
  });

  // @spec UI-DS-CHART-015
  it('writes a column value just above the column top', () => {
    const svg = renderInSvg(<BarValueLabel x={40} y={80} width={24} height={100} value="82.4" layout="horizontal" />);
    const text = svg.querySelector('text');
    expect(text.textContent.trim()).toBe('82.4');
    expect(num(text, 'y')).toBeLessThanOrEqual(80);
    expect(num(text, 'y')).toBeGreaterThanOrEqual(80 - 16);
    expect(textInk(text, '--text')).toBe(true);
  });
});
