// The Why work is returned chart (sub-slice 5c, area A6): review.return_reasons
// as a Pareto chart, bars in descending count (ties by code) each labelled
// with its count, a cumulative share line whose values appear in the tooltip
// and the data table, a subtitle stating the return and citation counts and
// that one return can cite several reasons, a data table that adds the
// rubric_ambiguous split by cited rubric, and the quiet axis of UI-DS-VIZ-009.
//
// Staged under tests/_pending/unit/insights/; the 5c pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Why work is returned; Charts: chart grammar and the chart table row "Why
// work is returned"; Formatting: rates as percentages with one decimal and a
// trailing ".0" dropped), docs/intent/workspace-ui/design-system/
// design-system-design.md (Charts: ChartFrame, ChartArea) and decisions G110
// (the return_reasons chart contract) and G111 (the target grouping behind
// the rubric_ambiguous split) of docs/research/slice5/decisions-5.md.
//
// Every chart the tests use is computed through the real shared module
// (chartFor) over records built with rpt-domain-fixtures.js, the same world
// as tests/domain/metrics-review-charts.test.js; no figure is written by hand.
//
// Contract the tests fix where the designs leave the shape open:
//   - src/insights/charts/WhyWorkIsReturned.jsx exports
//     `WhyWorkIsReturned({ chart, onRetry, headingLevel = 2 })`, drawn inside
//     ChartFrame and ChartArea, and `WhyWorkIsReturnedTooltip({ active,
//     label, payload })`, the Recharts tooltip content, reading the chart row
//     from `payload[0].payload`; it states the reason label, the count
//     display and the cumulative share.
//   - Each bar is a drillable mark (`[data-drill-target]` holding a rect)
//     whose target is its row's review.return_reasons figure (RPT-CHART-011).
//   - A cumulative share reads as a percentage with one decimal, a trailing
//     ".0" dropped ("42.9%", "100%"), the format of every rate.
//
// Not covered here: the row figures, ordering and headline of the chart
// object (tests/domain/metrics-review-charts.test.js), the bundle slot
// (tests/api/reports/insights-bundle-slice5.test.js), painted placement and
// computed tick styles (tests/e2e/insights-slice5.spec.js).
//
// Recharts sizes its charts through ResizeObserver, which jsdom lacks; the
// tests install a fixed 640 by 320 layout so the SVG marks render, as
// tests/unit/insights/insights-charts.test.jsx does.
//
// Vitest project 'ui' (jsdom). Test data only: every ID, MRN and name is made up.
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { chartFor, decodeDrillTarget } from '../../../src/domain/metrics.js';
import { WhyWorkIsReturned, WhyWorkIsReturnedTooltip } from '../../../src/insights/charts/WhyWorkIsReturned.jsx';
import { HashRouterProvider } from '../../../src/shell/router.jsx';

import { actorOf, AS_OF_ISO, resultEntry, reviewDecision, rptContent, rptEvaluation, snapshotOf, TIMEZONE } from '../../helpers/server/rpt-domain-fixtures.js';

const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const REQUEST = Object.freeze({ page: 'overview', preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });
const EMPTY_REQUEST = Object.freeze({ page: 'overview', preset: 'custom', fromDate: '2026-07-01', toDate: '2026-07-31' });
const HEADER_PATH = 'content.encounterTypeId';
/** The bar order the world below gives: 3, then four codes with 1 each, ties by code. */
const BAR_ORDER = Object.freeze(['rubric_ambiguous', 'evidence_missing', 'flag_wrong_or_missing', 'na_misapplied', 'rating_too_high']);

// ---------------------------------------------------------------------------
// The world (as tests/domain/metrics-review-charts.test.js)

const noon = (date) => `${date}T16:00:00.000Z`;
let serial = 9300;
const next = () => (serial += 1);

function content(id) {
  return rptContent({
    mrn: `TST-${id.slice(3)}-0001`,
    encounterLocal: '2026-09-01T10:00',
    results: { L1: resultEntry(4, { nameSnapshot: 'Greeting and verification' }), L2: resultEntry(4, { nameSnapshot: 'Needs assessment' }) },
  });
}

function returned(decidedAtIso, codes) {
  return { ...reviewDecision(next(), 'returned_for_rework', { versionNumber: 1, decidedAtIso }), returnReasonCodes: codes.map(([code, labelSnapshot, target = null]) => ({ code, labelSnapshot, target })) };
}

const returnedEvaluation = (id, decision) => rptEvaluation({ id, status: 'returned', versions: [content(id)], reviewDecisions: [decision] });

/**
 * September: rubric_ambiguous 3 (EV-911 on L1 and L2, EV-912 on L1, EV-913
 * on a header path), then evidence_missing, flag_wrong_or_missing,
 * na_misapplied and rating_too_high 1 each: 5 returns with codes and 7
 * citations; EV-915 returns with no code.
 */
function returnWorld() {
  return snapshotOf({
    evaluations: [
      returnedEvaluation(
        'EV-911',
        returned(noon('2026-09-03'), [
          ['rubric_ambiguous', 'Rubric ambiguous', 'L1'],
          ['rubric_ambiguous', 'Rubric ambiguous', 'L2'],
          ['flag_wrong_or_missing', 'Wrong or missing flag', null],
        ]),
      ),
      returnedEvaluation('EV-912', returned(noon('2026-09-10'), [['rubric_ambiguous', 'Rubric unclear', 'L1']])),
      returnedEvaluation(
        'EV-913',
        returned(noon('2026-09-20'), [
          ['rubric_ambiguous', 'Rubric ambiguous (renamed)', HEADER_PATH],
          ['evidence_missing', 'Evidence missing', 'L2'],
        ]),
      ),
      returnedEvaluation('EV-914', returned(noon('2026-09-22'), [['rating_too_high', 'Rating too high', 'L1']])),
      returnedEvaluation('EV-915', returned(noon('2026-09-15'), [])),
      returnedEvaluation('EV-916', returned(noon('2026-09-25'), [['na_misapplied', 'N/A misapplied', null]])),
    ],
  });
}

const chartOf = (request = REQUEST) => chartFor('return_reasons', request, returnWorld(), actorOf('qaLead'), AT);

/** A share from 0 to 1 as the reporting format writes a rate: one decimal, a trailing ".0" dropped. */
function percentText(share) {
  const rounded = Math.round(share * 1000) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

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
      <WhyWorkIsReturned chart={chart} />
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
  return within(figure).getAllByRole('table');
}

// ---------------------------------------------------------------------------
// The chart

describe('the Why work is returned chart', () => {
  // @spec RPT-REVIEW-021
  it('draws one bar per cited code in descending count, ties ordered by code, each drilling to its own review.return_reasons figure', () => {
    const chart = chartOf();
    expect(chart.rows.map((row) => row.reasonCode)).toEqual([...BAR_ORDER]);
    const { figure } = renderChart(chart);

    const bars = barsOf(figure);
    expect(bars).toHaveLength(BAR_ORDER.length);
    for (const bar of bars) expect(bar.errors).toEqual({});
    expect(bars.map((bar) => bar.target.key)).toEqual(BAR_ORDER.map(() => 'review.return_reasons'));
    expect(bars.map((bar) => bar.target.params.reasonCode)).toEqual([...BAR_ORDER]);

    // Descending count: the bar heights never grow from left to right, and the bars run left to right.
    const heights = bars.map((bar) => Number(bar.rect.getAttribute('height')));
    const xs = bars.map((bar) => Number(bar.rect.getAttribute('x')));
    heights.slice(1).forEach((height, i) => expect(height, BAR_ORDER[i + 1]).toBeLessThanOrEqual(heights[i]));
    expect(heights[0]).toBeGreaterThan(heights[1]);
    xs.slice(1).forEach((x, i) => expect(x, BAR_ORDER[i + 1]).toBeGreaterThan(xs[i]));
  });

  // @spec RPT-REVIEW-021, RPT-CHART-011
  it('navigates to the drill route of a bar on click', () => {
    const { figure } = renderChart(chartOf());
    const [first] = barsOf(figure);
    fireEvent.click(first.element);
    expect(window.location.hash).toBe(`#/insights/drill?${first.query}`);
  });

  // @spec RPT-REVIEW-021
  it('labels each bar directly with its count', () => {
    const chart = chartOf();
    const { figure } = renderChart(chart);
    const counts = directLabels(figure).filter((text) => /^\d+$/.test(text));
    expect(counts).toEqual(chart.rows.map((row) => String(row.figure.value)));
  });

  // @spec RPT-REVIEW-021
  it('draws a cumulative share line over the bars, with no share written on the plot', () => {
    const chart = chartOf();
    const { figure } = renderChart(chart);
    expect(plot(figure).querySelectorAll('.recharts-line')).toHaveLength(1);
    // The shares are read in the tooltip and the data table (Charts table row), not as direct labels.
    const labels = directLabels(figure);
    for (const row of chart.rows) expect(labels, row.reasonCode).not.toContain(percentText(row.cumulativeShare));
  });

  // @spec RPT-REVIEW-021
  it('states the reason, its count and the cumulative share in the tooltip', () => {
    const chart = chartOf();
    const row = chart.rows[1];
    expect(row.cumulativeShare).toBeCloseTo(4 / 7, 10);
    render(<WhyWorkIsReturnedTooltip active label={row.label} payload={[{ payload: row, dataKey: 'count', value: row.figure.value }]} />);
    expect(document.body).toHaveTextContent(row.label);
    expect(document.body).toHaveTextContent(row.figure.display);
    expect(document.body).toHaveTextContent(percentText(row.cumulativeShare));
    expect(percentText(row.cumulativeShare)).toBe('57.1%');
  });

  // @spec RPT-REVIEW-021
  it('renders nothing in the tooltip while no bar is active', () => {
    const chart = chartOf();
    const { container } = render(<WhyWorkIsReturnedTooltip active={false} payload={[{ payload: chart.rows[0] }]} />);
    expect(container).toBeEmptyDOMElement();
  });

  // @spec RPT-REVIEW-021
  it('lists every reason in the data table in bar order, with its count and its cumulative share ending at 100%', async () => {
    const chart = chartOf();
    const { figure } = renderChart(chart);
    await openDataTable(figure);
    const rows = [...figure.querySelectorAll('tbody tr')];
    const found = chart.rows.map((row) => rows.findIndex((tr) => textOf(tr).includes(row.label) && textOf(tr).includes(percentText(row.cumulativeShare))));
    found.forEach((index, i) => expect(index, chart.rows[i].reasonCode).toBeGreaterThanOrEqual(0));
    found.slice(1).forEach((index, i) => expect(index, `${chart.rows[i + 1].reasonCode} after ${chart.rows[i].reasonCode}`).toBeGreaterThan(found[i]));
    chart.rows.forEach((row, i) => expect(textOf(rows[found[i]]), row.reasonCode).toContain(row.figure.display));
    expect(textOf(rows[found.at(-1)])).toContain('100%');
  });

  // @spec RPT-REVIEW-022
  it('states in its subtitle the returns and the reason citations in the period and that one return can cite several reasons', () => {
    const chart = chartOf();
    expect(chart.returnCount).toBe(5);
    expect(chart.citationCount).toBe(7);
    expect(chart.subtitle).toMatch(/\b5 (QA Lead )?returns\b/i);
    expect(chart.subtitle).toMatch(/\b7 (reason )?citations\b/i);
    expect(chart.subtitle).toMatch(/one return can cite (several|more than one|multiple) reasons/i);

    const { figure } = renderChart(chart);
    expect(within(figure).getByRole('heading', { level: 2 })).toHaveTextContent(chart.headline ?? chart.name);
    expect(textOf(figure)).toContain(chart.subtitle);
  });

  // @spec RPT-REVIEW-022
  it('adds to the data table the rubric_ambiguous split by cited rubric', async () => {
    const chart = chartOf();
    const ambiguous = chart.rows.find((row) => row.reasonCode === 'rubric_ambiguous');
    const byRubric = chart.targetSplit.filter((row) => row.groupKey === 'L1' || row.groupKey === 'L2');
    expect(Object.fromEntries(byRubric.map((row) => [row.groupKey, row.figure.value]))).toEqual({ L1: 2, L2: 1 });

    const { figure } = renderChart(chart);
    await openDataTable(figure);
    const reasonRows = chart.rows.map((row) => [...figure.querySelectorAll('tbody tr')].find((tr) => textOf(tr).includes(row.label) && textOf(tr).includes(percentText(row.cumulativeShare))));
    for (const split of byRubric) {
      const tr = [...figure.querySelectorAll('tbody tr')].find((candidate) => !reasonRows.includes(candidate) && textOf(candidate).includes(split.groupLabel) && textOf(candidate).includes(split.figure.display));
      expect(tr, `the ${split.groupKey} row of the split`).toBeDefined();
      // The split names the reason it splits.
      expect(textOf(tr.closest('table')), split.groupKey).toContain(ambiguous.label);
    }
  });

  // @spec RPT-REVIEW-021
  it('shows its empty state and no bar when the period holds no return', () => {
    const chart = chartOf(EMPTY_REQUEST);
    expect(chart.rows).toEqual([]);
    const { figure } = renderChart(chart);
    expect(within(figure).getByRole('heading', { level: 2 })).toHaveTextContent(chart.name);
    expect(barsOf(figure)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The quiet axis

describe('the Why work is returned axes', () => {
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
  it('draws a 1 px --border-control zero baseline under the bars, at the count axis zero', () => {
    const { figure } = renderChart(chartOf());
    const zeroTick = tickValues(figure, 'y').find((tick) => /^0(?:\.0+)?%?$/.test(tick.textContent.trim()));
    expect(zeroTick, 'the count axis starts at zero').toBeDefined();
    const baseline = figure.querySelector('.recharts-xAxis .recharts-cartesian-axis-line');
    expect(baseline).not.toBeNull();
    expect(baseline.getAttribute('stroke')).toBe('var(--border-control)');
    expect(['1', null]).toContain(baseline.getAttribute('stroke-width'));
    expect(Number(baseline.getAttribute('y1'))).toBe(Number(baseline.getAttribute('y2')));
    expect(Math.abs(Number(baseline.getAttribute('y1')) - Number(zeroTick.getAttribute('y')))).toBeLessThanOrEqual(1);
  });
});
