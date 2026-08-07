// The Ratings changed in review, by rubric chart (sub-slice 5c, area A6):
// review.ratings_changed as one horizontal bar per rubric code in descending
// share changed, ties ordered by code, each labelled with its share and
// "x of y", with review.rating_within_one and review.rating_kappa (with its
// band) in the tooltip and the data table, and the quiet axis of
// UI-DS-VIZ-009.
//
// Staged under tests/_pending/unit/insights/; the 5c pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Ratings changed in review; Charts: chart grammar and the chart table row
// "Ratings changed in review, by rubric"; Formatting: a coefficient with two
// decimals followed by its interpretation band), docs/intent/workspace-ui/
// design-system/design-system-design.md (Charts: ChartFrame, ChartArea) and
// decision G110 (the ratings_changed chart contract) of
// docs/research/slice5/decisions-5.md.
//
// Every chart the tests use is computed through the real shared module
// (chartFor) over records built with rpt-domain-fixtures.js, as
// tests/domain/metrics-review-charts.test.js builds them; no figure is
// written by hand.
//
// Contract the tests fix where the designs leave the shape open:
//   - src/insights/charts/RatingsChanged.jsx exports `RatingsChanged({
//     chart, onRetry, headingLevel = 2 })`, drawn inside ChartFrame and
//     ChartArea, and `RatingsChangedTooltip({ active, label, payload })`, the
//     Recharts tooltip content, reading the chart row from
//     `payload[0].payload`; it states the rubric code and the displays of
//     the row's changed, withinOne and kappa figures.
//   - Each bar is a drillable mark (`[data-drill-target]` holding a rect)
//     whose target is its row's review.ratings_changed figure
//     (RPT-CHART-011); the rubric codes are the category axis ticks.
//   - A bar's direct label is its changed figure's display ("22.7% (5 of
//     22)"), the share followed by "x of y".
//
// Not covered here: the figures and the ordering of the chart object
// (tests/domain/metrics-review-charts.test.js), the bundle slot
// (tests/api/reports/insights-bundle-slice5.test.js), painted placement and
// computed tick styles (tests/e2e/insights-slice5.spec.js).
//
// Recharts sizes its charts through ResizeObserver, which jsdom lacks; the
// tests install a fixed 640 by 320 layout so the SVG marks render.
//
// Vitest project 'ui' (jsdom). Test data only: every ID, MRN and name is made up.
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { chartFor, decodeDrillTarget } from '../../../src/domain/metrics.js';
import { RatingsChanged, RatingsChangedTooltip } from '../../../src/insights/charts/RatingsChanged.jsx';
import { HashRouterProvider } from '../../../src/shell/router.jsx';

import { actorOf, AS_OF_ISO, resultEntry, reviewDecision, rptContent, rptEvaluation, rptVersion, snapshotOf, TIMEZONE, USERS } from '../../helpers/server/rpt-domain-fixtures.js';

const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const REQUEST = Object.freeze({ page: 'overview', preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });
const L1_NAME = 'Greeting and verification';
const L2_NAME = 'Needs assessment';
const KAPPA_DISPLAY = /^-?\d\.\d{2} \((poor|slight|fair|moderate|substantial|almost perfect)\)$/;

// ---------------------------------------------------------------------------
// The world: reworked review cycles (as tests/domain/metrics-review-charts.test.js)

const noon = (date) => `${date}T16:00:00.000Z`;
let serial = 9400;
const next = () => (serial += 1);

function content(id, { l1 = 4, l2 = 4 } = {}) {
  return rptContent({
    mrn: `TST-${id.slice(3)}-0001`,
    encounterLocal: '2026-09-01T10:00',
    results: { L1: resultEntry(l1, { nameSnapshot: L1_NAME }), L2: resultEntry(l2, { nameSnapshot: L2_NAME }) },
  });
}

function returned(decidedAtIso) {
  return { ...reviewDecision(next(), 'returned_for_rework', { versionNumber: 1, decidedAtIso }), returnReasonCodes: [{ code: 'rating_too_low', labelSnapshot: 'Rating too low', target: 'L1' }] };
}

/** One reworked cycle per `[l1Submitted, l1Validated, l2Submitted, l2Validated]`: returned on v1, assigned to Operations on v2. */
function cycleWorld(cycles) {
  return snapshotOf({
    evaluations: cycles.map(([s1, v1, s2, v2], i) => {
      const id = `EV-${960 + i}`;
      const day = String(2 + i).padStart(2, '0');
      return rptEvaluation({
        id,
        status: 'assigned_ops',
        versions: [rptVersion(1, { content: content(id, { l1: s1, l2: s2 }) }), rptVersion(2, { content: content(id, { l1: v1, l2: v2 }), reasonKey: 'rework_resubmitted' })],
        reviewDecisions: [returned(noon(`2026-09-${day}`)), reviewDecision(next(), 'assigned_to_operations', { versionNumber: 2, decidedAtIso: `2026-09-${day}T18:00:00.000Z` })],
      });
    }),
  });
}

/**
 * 22 cycles, enough numeric pairs (20) for a weighted kappa on each rubric:
 * L1 raised by one in 5 of 22, L2 lowered by one in 6 of 22, ratings spread
 * over 1 to 5.
 */
function kappaCycles() {
  return Array.from({ length: 22 }, (_, i) => {
    const s1 = (i % 5) + 1;
    const v1 = i % 4 === 0 ? Math.min(5, s1 + 1) : s1;
    const s2 = ((i * 2) % 5) + 1;
    const v2 = i % 3 === 0 ? Math.max(1, s2 - 1) : s2;
    return [s1, v1, s2, v2];
  });
}

/** L1 and L2 each change in 2 of 6: equal shares. */
const TIED_CYCLES = Object.freeze([
  [3, 4, 3, 4],
  [4, 5, 4, 5],
  [4, 4, 4, 4],
  [4, 4, 4, 4],
  [4, 4, 4, 4],
  [4, 4, 4, 4],
]);

const chartOf = (cycles = kappaCycles()) => chartFor('ratings_changed', REQUEST, cycleWorld(cycles), actorOf('qaLead'), AT);

// ---------------------------------------------------------------------------
// Layout for Recharts in jsdom

const BOX = Object.freeze({ width: 640, height: 320, top: 0, left: 0, right: 640, bottom: 320, x: 0, y: 0 });

class FixedResizeObserver {
  constructor(callback) {
    this.callback = callback;
  }
  observe(target) {
    this.callback([{ target, contentRect: BOX, borderBoxSize: [{ inlineSize: BOX.width, blockSize: BOX.height }] }], this);
  }
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', FixedResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...BOX, toJSON: () => BOX });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(BOX.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(BOX.height);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(BOX.width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(BOX.height);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  window.history.replaceState(null, '', '/#/insights');
});

// ---------------------------------------------------------------------------
// Reading the chart

function renderChart(chart) {
  const view = render(
    <HashRouterProvider>
      <RatingsChanged chart={chart} />
    </HashRouterProvider>,
  );
  return { ...view, figure: screen.getAllByRole('figure')[0] };
}

const textOf = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const plot = (figure) => figure.querySelector('svg.recharts-surface') ?? figure.querySelector('svg');

/** The bars: drillable marks holding a rect, in DOM order, with their decoded targets. */
function barsOf(figure) {
  return [...figure.querySelectorAll('[data-drill-target]')]
    .filter((element) => element.querySelector('rect'))
    .map((element) => {
      const query = element.getAttribute('data-drill-target');
      const { target, errors } = decodeDrillTarget(query);
      return { element, query, target, errors, rect: element.querySelector('rect') };
    });
}

/** Text drawn on the plot that is not an axis tick: the direct labels. */
function directLabels(figure) {
  return [...plot(figure).querySelectorAll('text')].filter((text) => !text.classList.contains('recharts-cartesian-axis-tick-value') && !text.closest('.recharts-cartesian-axis')).map((text) => text.textContent.trim());
}

const tickValues = (figure, axis) => [...figure.querySelectorAll(`.recharts-${axis}Axis-tick-labels .recharts-cartesian-axis-tick-value`)];

async function openDataTable(figure) {
  const user = userEvent.setup();
  await user.click(within(figure).getByRole('button', { name: /show data table/i }));
  return within(figure).getAllByRole('table')[0];
}

function tooltipFor(row) {
  return render(<RatingsChangedTooltip active label={row.rubricCode} payload={[{ payload: row, dataKey: 'share', value: row.changed.value }]} />);
}

// ---------------------------------------------------------------------------
// The chart

describe('the Ratings changed in review chart', () => {
  // @spec RPT-AGREE-011
  it('draws one horizontal bar per rubric code in descending share changed, top to bottom, named by the rubric code on the category axis', () => {
    const chart = chartOf();
    expect(chart.rows.map((row) => row.rubricCode)).toEqual(['L2', 'L1']);
    expect(chart.rows[0].changed.value).toBeGreaterThan(chart.rows[1].changed.value);
    const { figure } = renderChart(chart);

    const bars = barsOf(figure);
    expect(bars).toHaveLength(2);
    for (const bar of bars) expect(bar.errors).toEqual({});
    expect(bars.map((bar) => [bar.target.key, bar.target.params.rubricCode])).toEqual([
      ['review.ratings_changed', 'L2'],
      ['review.ratings_changed', 'L1'],
    ]);
    // Horizontal: the bars stack top to bottom and the larger share runs longer.
    const [top, bottom] = bars.map((bar) => bar.rect);
    expect(Number(top.getAttribute('y'))).toBeLessThan(Number(bottom.getAttribute('y')));
    expect(Number(top.getAttribute('width'))).toBeGreaterThan(Number(bottom.getAttribute('width')));
    expect(tickValues(figure, 'y').map((tick) => tick.textContent.trim())).toEqual(['L2', 'L1']);
  });

  // @spec RPT-AGREE-011
  it('orders rubric codes with equal shares by code', () => {
    const chart = chartOf(TIED_CYCLES);
    expect(chart.rows[0].changed.value).toBe(chart.rows[1].changed.value);
    const { figure } = renderChart(chart);
    expect(barsOf(figure).map((bar) => bar.target.params.rubricCode)).toEqual(['L1', 'L2']);
    expect(tickValues(figure, 'y').map((tick) => tick.textContent.trim())).toEqual(['L1', 'L2']);
  });

  // @spec RPT-AGREE-011
  it('labels each bar with its share and "x of y"', () => {
    const chart = chartOf();
    const { figure } = renderChart(chart);
    const expected = chart.rows.map((row) => row.changed.display);
    for (const [i, display] of expected.entries()) expect(display, chart.rows[i].rubricCode).toMatch(/^\d+(\.\d)?% \(\d+ of \d+[^)]*\)$/);
    expect(directLabels(figure).filter((text) => /% \(\d+ of \d+/.test(text))).toEqual(expected);
  });

  // @spec RPT-AGREE-011, RPT-CHART-011
  it('navigates to the drill route of a bar on click', () => {
    const { figure } = renderChart(chartOf());
    const [first] = barsOf(figure);
    fireEvent.click(first.element);
    expect(window.location.hash).toBe(`#/insights/drill?${first.query}`);
  });

  // @spec RPT-AGREE-011
  it('adds the within-one agreement and the weighted kappa with its band in the tooltip', () => {
    const chart = chartOf();
    for (const row of chart.rows) {
      expect(row.kappa.value, `${row.rubricCode} has 20 numeric pairs or more`).not.toBeNull();
      expect(row.kappa.display, row.rubricCode).toMatch(KAPPA_DISPLAY);
      const view = tooltipFor(row);
      const text = textOf(document.body);
      expect(text, row.rubricCode).toContain(row.rubricCode);
      expect(text, row.rubricCode).toContain(row.changed.display);
      expect(text, row.rubricCode).toContain(row.withinOne.display);
      expect(text, row.rubricCode).toContain(row.kappa.display);
      view.unmount();
    }
  });

  // @spec RPT-AGREE-011
  it('renders nothing in the tooltip while no bar is active', () => {
    const chart = chartOf();
    const { container } = render(<RatingsChangedTooltip active={false} payload={[{ payload: chart.rows[0] }]} />);
    expect(container).toBeEmptyDOMElement();
  });

  // @spec RPT-AGREE-011
  it('lists every rubric code in the data table in bar order, with the share changed, the within-one agreement and the kappa with its band', async () => {
    const chart = chartOf();
    const { figure } = renderChart(chart);
    const table = await openDataTable(figure);
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(chart.rows.length);
    chart.rows.forEach((row, i) => {
      const text = textOf(rows[i]);
      expect(text, row.rubricCode).toContain(row.rubricCode);
      expect(text, row.rubricCode).toContain(row.changed.display);
      expect(text, row.rubricCode).toContain(row.withinOne.display);
      expect(text, row.rubricCode).toContain(row.kappa.display);
    });
  });

  // Bars at n = 2 drew as solid bars with no marker, against the Small samples rule (walkthrough W4).
  // @spec RPT-AGREE-012, RPT-CHART-050
  it('hatches a small-sample bar and names "Small sample" in its tooltip, its data-table row and a caption, and leaves other bars plain', async () => {
    const base = chartOf();
    const chart = { ...base, rows: base.rows.map((row, i) => (i === 1 ? { ...row, changed: { ...row.changed, smallSample: true } } : row)) };
    const { figure } = renderChart(chart);
    const bars = barsOf(figure);
    expect(bars[0].element.querySelector('[data-slot="small-sample-hatch"]'), 'a plain bar').toBeNull();
    expect(bars[1].element.querySelector('[data-slot="small-sample-hatch"]'), 'the small-sample bar').not.toBeNull();
    expect(textOf(figure)).toMatch(/Hatched bars rest on fewer than 5 rating pairs./);
    // The bar label stays the figure's display.
    expect(directLabels(figure).filter((text) => /% \(\d+ of \d+/.test(text))).toEqual(chart.rows.map((row) => row.changed.display));

    const table = await openDataTable(figure);
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(textOf(rows[1])).toContain('Small sample');
    expect(textOf(rows[0])).not.toContain('Small sample');

    const view = tooltipFor(chart.rows[1]);
    // The tooltip's own text: the open data table above also says "Small sample".
    expect(textOf(view.container)).toContain('Small sample');
    view.unmount();
  });

  // @spec RPT-AGREE-011
  it('takes its title and subtitle from the chart object and names no person', () => {
    const chart = chartOf();
    const { figure } = renderChart(chart);
    expect(within(figure).getByRole('heading', { level: 2 })).toHaveTextContent(chart.headline ?? chart.name);
    expect(textOf(figure)).toContain(chart.subtitle);
    for (const name of [USERS.qas.name, USERS.qaLead.name]) expect(textOf(figure)).not.toContain(name);
  });
});

// ---------------------------------------------------------------------------
// The quiet axis

describe('the Ratings changed in review axes', () => {
  // @spec UI-DS-VIZ-009
  it('writes every axis and tick text at caption size in --text-muted inside the tabular-number chart area', () => {
    const { figure } = renderChart(chartOf());
    const ticks = [...figure.querySelectorAll('.recharts-cartesian-axis-tick-value')];
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) {
      expect(tick.getAttribute('fill'), tick.textContent).toBe('var(--text-muted)');
      expect(String(tick.getAttribute('font-size')), tick.textContent).toBe('12');
      expect(tick.closest('[class*="tabular-nums"]'), `${tick.textContent} sits in ChartArea`).not.toBeNull();
    }
  });

  // @spec UI-DS-VIZ-009
  it('draws a 1 px --border-control zero baseline where the bars start, at the share axis zero', () => {
    const { figure } = renderChart(chartOf());
    const zeroTick = tickValues(figure, 'x').find((tick) => /^0(?:\.0+)?%?$/.test(tick.textContent.trim()));
    expect(zeroTick, 'the share axis starts at zero').toBeDefined();
    // Horizontal bars: the category axis line is vertical and stands at the value axis zero.
    const baseline = figure.querySelector('.recharts-yAxis .recharts-cartesian-axis-line');
    expect(baseline).not.toBeNull();
    expect(baseline.getAttribute('stroke')).toBe('var(--border-control)');
    expect(['1', null]).toContain(baseline.getAttribute('stroke-width'));
    expect(Number(baseline.getAttribute('x1'))).toBe(Number(baseline.getAttribute('x2')));
    expect(Math.abs(Number(baseline.getAttribute('x1')) - Number(zeroTick.getAttribute('x')))).toBeLessThanOrEqual(1);
    // Every bar starts on the baseline.
    for (const { rect } of barsOf(figure)) expect(Math.abs(Number(rect.getAttribute('x')) - Number(baseline.getAttribute('x1')))).toBeLessThanOrEqual(1);
  });
});
