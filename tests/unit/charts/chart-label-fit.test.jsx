// Showcase polish round 2, charts and accessibility: the chart kit's label fitting (measured text
// widths, axis widths, tick thinning, fewer value ticks, wrapped label lines), the Classification mix
// segment glyphs, the end-label stub leader, the sparkline's gap bridges, the rubric key under the
// heatmap and the one small-sample statement of the Care Navigator overview.
//
// Expected behaviour comes from docs/intent/workspace-ui/design-system/design-system-design.md
// (Charts: Direct labels, ChartArea, Label fitting, Sparkline) and docs/intent/reporting/
// reporting-design.md (Charts: the chart table rows "Rubric by Care Navigator" and "SLA by stage";
// Care Navigator overview). What only a browser lays out (no chart text clipped or overlapping under
// the WCAG 1.4.12 overrides and at 390 px) is checked in tests/e2e/chart-label-fit.spec.js.
//
// DOM contract: a segment glyph is [data-slot="segment-glyph"] with data-classification and
// data-marker; an end-label stub leader is [data-slot="end-label-stub"]; a sparkline bridge is
// [data-slot="sparkline-bridge"]; the rubric key is [data-slot="rubric-key"]; the overview's
// statement is [data-slot="small-sample-note"]; useTextWidths' hidden copies sit in
// [data-slot="text-widths"], one [data-text] element per text.
//
// Vitest project 'ui' (jsdom). Recharts sizes through ResizeObserver, which jsdom lacks: the tests
// install a fixed 640 by 320 layout. Test data only: every name and ID is fictional.
import { act, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ClassificationMix } from '@/insights/charts/ClassificationMix.jsx';
import { RubricHeatmap } from '@/insights/charts/RubricHeatmap.jsx';
import { CareNavigatorOverviewTable } from '@/insights/CareNavigatorOverviewTable.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { categoryTicks, LineEndLabel, useTextWidths, valueAxisIntervals, wrapLabel } from '@/ui/charts/ChartFrame.jsx';
import { Sparkline } from '@/ui/charts/Sparkline.jsx';

import { renderInApp } from '../helpers/routing.jsx';

const BOX = Object.freeze({ width: 640, height: 320, top: 0, left: 0, right: 640, bottom: 320, x: 0, y: 0 });
const observers = new Set();

class FixedResizeObserver {
  constructor(callback) {
    this.callback = callback;
    observers.add(this);
  }
  observe(target) {
    this.callback([{ target, contentRect: BOX, borderBoxSize: [{ inlineSize: BOX.width, blockSize: BOX.height }] }], this);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this);
  }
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

afterEach(() => {
  observers.clear();
});

const svgOf = (children) => render(createElement('svg', { width: 400, height: 200 }, children)).container;
const slots = (root, slot) => [...root.querySelectorAll(`[data-slot="${slot}"]`)];

// ---------------------------------------------------------------------------
// Measured widths

function Widths({ texts }) {
  const { probe, widthOf } = useTextWidths(texts);
  return (
    <div>
      {probe}
      <output>{texts.map((t) => `${t}=${widthOf(t)}`).join('|')}</output>
    </div>
  );
}

describe('useTextWidths', () => {
  // @spec UI-DS-CHART-042
  it('reads each width from its hidden copy and measures again when a copy is resized', () => {
    let perChar = 7;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      if (this.dataset?.slot === 'text-widths') return { ...BOX, width: 0, right: 0 };
      const width = this.dataset?.text !== undefined ? this.dataset.text.length * perChar : BOX.width;
      return { ...BOX, width, right: width };
    });
    try {
      render(<Widths texts={['100%', 'Meets Standard']} />);
      expect(screen.getByRole('status', { hidden: true }).textContent).toBe('100%=28|Meets Standard=98');
      const copies = slots(document.body, 'text-widths')[0];
      expect(copies.getAttribute('aria-hidden')).toBe('true');
      perChar = 8;
      act(() => {
        for (const observer of observers) observer.callback([], observer);
      });
      expect(screen.getByRole('status', { hidden: true }).textContent).toBe('100%=32|Meets Standard=112');
    } finally {
      rect.mockReturnValue({ ...BOX, toJSON: () => BOX });
    }
  });

  // @spec UI-DS-CHART-042
  it('reports no width while the page has no real layout (the zero-size box of copies measures wider than zero)', () => {
    render(<Widths texts={['100%']} />);
    expect(screen.getByRole('status', { hidden: true }).textContent).toBe('100%=0');
  });
});

// ---------------------------------------------------------------------------
// Fitting helpers

describe('label fitting helpers', () => {
  // @spec UI-DS-CHART-044
  it('shows every k-th category label, the smallest step at which the widest label fits its band', () => {
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(categoryTicks(keys, { widest: 30, plotWidth: 300 })).toBeUndefined();
    expect(categoryTicks(keys, { widest: 0, plotWidth: 300 })).toBeUndefined();
    // Bands of 50 px: a 60 px label needs 2 bands, counted from the first or from the last.
    expect(categoryTicks(keys, { widest: 60, plotWidth: 300, from: 'start' })).toEqual(['a', 'c', 'e']);
    expect(categoryTicks(keys, { widest: 60, plotWidth: 300, from: 'end' })).toEqual(['b', 'd', 'f']);
    expect(categoryTicks(keys, { widest: 130, plotWidth: 300, from: 'end' })).toEqual(['c', 'f']);
  });

  // @spec UI-DS-CHART-045
  it('lets a value axis hold as many intervals as widest tick labels plus 12 px fit, at most five', () => {
    expect(valueAxisIntervals(400, 30)).toBe(5);
    expect(valueAxisIntervals(130, 30)).toBe(3);
    expect(valueAxisIntervals(60, 40)).toBe(1);
    expect(valueAxisIntervals(130, 0)).toBe(5);
  });

  // @spec UI-DS-CHART-043, RPT-CHART-068
  it('wraps a label line at its " · " joins, then between words, and keeps it whole without widths', () => {
    const widthOf = (text) => text.length * 6;
    const line = 'Finalized 86.2% (25 of 29) · with open 80.6% (25 of 31) · Pending 3';
    expect(wrapLabel(line, 1000, widthOf)).toEqual([line]);
    expect(wrapLabel(line, 240, widthOf)).toEqual(['Finalized 86.2% (25 of 29)', 'with open 80.6% (25 of 31) · Pending 3']);
    expect(wrapLabel('Closed Noncompliant 4', 80, widthOf)).toEqual(['Closed', 'Noncompliant', '4']);
    expect(wrapLabel(line, 240, () => 0)).toEqual([line]);
  });
});

// ---------------------------------------------------------------------------
// Direct labels and sparklines

describe('end-label stub leader', () => {
  // @spec UI-DS-CHART-046
  it('starts a label 14 px past the margin with a short leader when its last point sits at the plot edge', () => {
    const container = svgOf(<LineEndLabel series={[{ key: 'a', label: 'Average score', ys: [50], lastX: 296 }]} x={300} />);
    const [stub] = slots(container, 'end-label-stub');
    expect(stub).toBeDefined();
    expect(stub.getAttribute('stroke')).toBe('var(--border-control)');
    expect(stub.getAttribute('stroke-width')).toBe('1');
    expect(Number(stub.getAttribute('x2'))).toBeLessThanOrEqual(312);
    expect(Number(container.querySelector('text').getAttribute('x'))).toBe(314);
  });

  // @spec UI-DS-CHART-046
  it('keeps a label without a point position, and a far point with its leader, as before', () => {
    const container = svgOf(
      <LineEndLabel
        series={[
          { key: 'cls', label: 'Medium', classification: 'medium', ys: [40] },
          { key: 'far', label: 'Far', ys: [120], lastX: 100 },
        ]}
        x={300}
      />,
    );
    expect(slots(container, 'end-label-stub')).toHaveLength(0);
    expect(slots(container, 'end-label-leader')).toHaveLength(1);
    const xs = [...container.querySelectorAll('text')].map((t) => Number(t.getAttribute('x')));
    expect(xs).toEqual([318, 304]);
  });
});

describe('end labels inside the plot', () => {
  // A week with no Critical, High or Medium evaluation: three class labels at the plot's bottom.
  // @spec UI-DS-CHART-048
  it('moves labels pushed below the given plot bottom back up, 16 px apart, the lowest at the bottom', () => {
    const series = [
      { key: 'critical', label: 'Critical', classification: 'critical', ys: [240] },
      { key: 'high', label: 'High', classification: 'high', ys: [240] },
      { key: 'medium', label: 'Medium', classification: 'medium', ys: [240] },
      { key: 'meets_standard', label: 'Meets Standard', classification: 'meets_standard', ys: [130] },
    ];
    const ysOf = (container) => Object.fromEntries([...container.querySelectorAll('[data-series-label]')].map((g) => [g.getAttribute('data-series-label'), Number(g.querySelector('text').getAttribute('y'))]));
    const bounded = ysOf(svgOf(<LineEndLabel series={series} x={300} bottom={240} />));
    expect(Math.max(...Object.values(bounded))).toBe(240);
    expect(Object.values(bounded).sort((a, b) => a - b)).toEqual([130, 208, 224, 240]);
    // Without a bottom the labels are only pushed down, as before.
    expect(Math.max(...Object.values(ysOf(svgOf(<LineEndLabel series={series} x={300} />))))).toBe(272);
  });

  // jsdom draws no Recharts plot, so the callers are read from their source: each passes the plot's bottom.
  // @spec UI-DS-CHART-048
  it('is given the plot bottom by the Classification mix, Score trend and line report charts', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['src/insights/charts/ClassificationMix.jsx', 'src/insights/charts/ScoreTrend.jsx', 'src/insights/reportView.jsx']) {
      const calls = readFileSync(file, 'utf8').match(/<LineEndLabel\b[^>]*\/>/g) ?? [];
      expect(calls.length, file).toBeGreaterThan(0);
      for (const call of calls) expect(call, file).toContain('bottom={plot.y + plot.height}');
    }
  });
});

describe('sparkline gap bridges', () => {
  const points = (values) => values.map((value, i) => ({ key: `w${i}`, value, smallSample: false }));

  // @spec UI-DS-CHART-047
  it('joins the points either side of each gap with a 1 px dashed --text-muted bridge', () => {
    const { container } = render(<Sparkline points={points([70, null, 72, null, null, 75, 76, 77])} label="Trend" />);
    const bridges = slots(container, 'sparkline-bridge');
    expect(bridges).toHaveLength(2);
    for (const bridge of bridges) {
      expect(bridge.getAttribute('stroke')).toBe('var(--text-muted)');
      expect(bridge.getAttribute('stroke-width')).toBe('1');
      expect(bridge.getAttribute('stroke-dasharray')).toBeTruthy();
    }
  });

  // @spec UI-DS-CHART-047
  it('draws no bridge without an inner gap', () => {
    expect(slots(render(<Sparkline points={points([70, 71, 72])} label="Trend" />).container, 'sparkline-bridge')).toHaveLength(0);
    expect(slots(render(<Sparkline points={points([null, 70, 71, 72, null])} label="Trend" />).container, 'sparkline-bridge')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Classification mix segment glyphs

describe('Classification mix segment glyphs', () => {
  const row = (key, shares) => ({ key, ...shares, figures: {} });
  const chart = {
    key: 'classification_mix',
    name: 'Classification mix',
    headline: null,
    subtitle: 'Classification mix by week',
    bucket: 'week',
    drillScope: {},
    pointCount: 3,
    rows: [
      row('2026-09-14', { critical: 5, high: 10, medium: 25, meets_standard: 60 }),
      row('2026-09-21', { critical: 5, high: 10, medium: 25, meets_standard: 60 }),
      row('2026-09-28', { critical: 5, high: 10, medium: 25, meets_standard: 60 }),
    ],
  };

  // @spec UI-DS-CHART-041
  it('marks each segment at least 12 px tall with its class shape in --surface ink, and no smaller segment', () => {
    const { container } = render(
      <HashRouterProvider>
        <ClassificationMix chart={chart} />
      </HashRouterProvider>,
    );
    const glyphs = slots(container, 'segment-glyph');
    const byClass = (c) => glyphs.filter((g) => g.getAttribute('data-classification') === c);
    expect(byClass('meets_standard')).toHaveLength(3);
    expect(byClass('medium')).toHaveLength(3);
    expect(byClass('high')).toHaveLength(3);
    expect(byClass('critical')).toHaveLength(0);
    expect(byClass('medium')[0].getAttribute('data-marker')).toBe('diamond');
    expect(byClass('high')[0].getAttribute('data-marker')).toBe('triangle');
    for (const glyph of glyphs) expect(glyph.getAttribute('fill')).toBe('var(--surface)');
  });
});

// ---------------------------------------------------------------------------
// Rubric key

const FINGERPRINT = '0123456789abcdef';
function mv(key, { unit = 'count', value = 7, n, display, smallSample = false } = {}) {
  return {
    key,
    params: {},
    unit,
    value,
    n: n ?? value ?? 0,
    display: display ?? (value === null ? 'No data' : unit === 'score' || unit === 'rating' ? `${value.toFixed(1)} (n = ${n ?? 12})` : String(value)),
    smallSample,
    excluded: {},
    comparison: null,
    basis: { population: 'evaluations', periodBasis: 'encounter_date', fromDate: '2026-09-09', toDate: '2026-10-08', programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: '2026-10-08T16:00:00.000Z',
    definitionVersion: 1,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: FINGERPRINT } },
  };
}

describe('the rubric key', () => {
  // @spec RPT-CHART-067
  it('names every rubric code with its rubric name under the heatmap', () => {
    const rating = (value) => mv('rubric.care_navigator_avg_rating', { unit: 'rating', value, n: 4 });
    const chart = {
      key: 'rubric_heatmap',
      name: 'Where coaching can help',
      headline: 'Lowest average rating: L2, 3.5',
      subtitle: 'Average rating by Care Navigator and rubric',
      drillScope: {},
      columns: [
        { rubricCode: 'L1', label: 'Greeting and Verification', average: rating(4.0) },
        { rubricCode: 'L2', label: 'Program Knowledge', average: rating(3.5) },
      ],
      rows: [{ careNavigatorId: 'CN-01JA4M2Q7X9K3T5V8B0C6D1F01', name: 'Avery Test', cells: { L1: rating(4.0), L2: rating(3.5) }, average: { value: 3.8, n: 8, display: '3.8' } }],
    };
    renderInApp(<RubricHeatmap chart={chart} />, { role: 'program_director', hash: '#/insights' });
    const [key] = slots(document.body, 'rubric-key');
    expect(key).toBeDefined();
    const text = key.textContent.replace(/\s+/g, ' ');
    expect(text).toContain('L1 Greeting and Verification');
    expect(text).toContain('L2 Program Knowledge');
  });
});

// ---------------------------------------------------------------------------
// Care Navigator overview small samples

describe('the Care Navigator overview small-sample statement', () => {
  const week = (i) => `2026-08-${String(10 + i * 7).padStart(2, '0')}`;
  function row(n, { name, avgN, trend }) {
    return {
      careNavigatorId: `CN-01JA4M2Q7X9K3T5V8B0C6D1F${String(n).padStart(2, '0')}`,
      name,
      evaluations: mv('quality.evaluations', { value: avgN }),
      avgScore: mv('quality.avg_score', { unit: 'score', value: 82.1, n: avgN, smallSample: avgN < 3 }),
      trend: trend.map((p, i) => ({ ...mv('quality.avg_score', { unit: 'score', value: p?.[0] ?? null, n: p?.[1] ?? 0, smallSample: Boolean(p) && p[1] < 3 }), basis: { fromDate: week(i) } })),
      direction: null,
      redFlagOccurrences: mv('quality.red_flag_occurrences', { value: 0 }),
      criticalFailureOccurrences: mv('quality.critical_failure_occurrences', { value: 0 }),
      activeCases: mv('queue.recurrence_active', { value: 0 }),
      lastEvaluated: '2026-09-24',
    };
  }
  const STEADY = [[80, 3], [81, 3], [82, 3], [83, 3], [82, 3], [81, 3], [80, 3], [82, 3]];
  const HOLLOW = [[80, 1], null, [81, 3], [82, 3], null, null, null, [83, 3]];
  const render8 = (rows) => renderInApp(<CareNavigatorOverviewTable rows={rows} trendWindow={{ fromWeek: '2026-08-10', toWeek: '2026-09-28' }} />, { role: 'program_director', hash: '#/insights' });
  const note = () => slots(document.body, 'small-sample-note');

  // @spec RPT-CNAV-023
  it('marks a small-sample average with an asterisk and states both marks once above the table', () => {
    render8([row(1, { name: 'Avery Test', avgN: 2, trend: HOLLOW }), row(2, { name: 'Blake Test', avgN: 2, trend: STEADY }), row(3, { name: 'Casey Test', avgN: 6, trend: STEADY })]);
    const table = screen.getByRole('table');
    expect(table.textContent).not.toMatch(/Small sample/);
    const cell = (name) => within(within(table).getAllByRole('row').find((tr) => tr.textContent.includes(name))).getByText(/82\.1/);
    expect(cell('Avery Test').closest('td').textContent.trim()).toMatch(/\*$/);
    expect(cell('Casey Test').closest('td').textContent.trim()).not.toMatch(/\*$/);
    expect(note()).toHaveLength(1);
    expect(note()[0].textContent.replace(/\s+/g, ' ').trim()).toBe('* Small sample: fewer than 3 evaluations. Hollow trend points are weeks with fewer than 3.');
  });

  // @spec RPT-CNAV-023
  it('states only the mark that is shown, and nothing when no row carries one', () => {
    render8([row(1, { name: 'Avery Test', avgN: 2, trend: STEADY })]);
    expect(note()[0].textContent.replace(/\s+/g, ' ').trim()).toBe('* Small sample: fewer than 3 evaluations.');
  });

  // @spec RPT-CNAV-023
  it('shows no statement when no average is marked and no hollow point is drawn', () => {
    render8([row(1, { name: 'Avery Test', avgN: 6, trend: STEADY })]);
    expect(note()).toHaveLength(0);
  });
});
