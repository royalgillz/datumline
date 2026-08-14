// Chart grammar and Overview density (build slice 11, sub-slice 11b, area
// B9; decision G296 in docs/research/slice11/decisions-11.md; slice-4
// findings C15 and C16, slice-5 C16, C19, C23 and C24):
//   - Sparkline draws only with 3 or more points, so a trend of 1 or 2
//     points is never an isolated dot;
//   - the KPI tile's comparison tooltip anchors to the delta line and opens
//     below it, so it never covers the value it explains;
//   - the rubric heatmap marks small-n cells with a lighter marker token of
//     its own, not the --text-muted hatch that hid most cells;
//   - the Care Navigator overview writes "Too few weeks" in Direction
//     (RPT-CNAV-009 reworded) and "None" for zero flag counts;
//   - the Program Director and Administrator Overview drops the row-1 tiles
//     that repeat the summary strip.
//
// Spec citations: UI-DS-CHART-031 (three-point Sparkline), UI-DS-CHART-032
// (the MetricCard tooltip anchor), UI-DS-CHART-033 with RPT-CHART-019 reworded
// (the small-sample marker token) and RPT-PAGE-017 reworded (no row-1 tile
// repeats the summary strip). RPT-CNAV-009 and RPT-CNAV-012 are reworded with
// their [x] markers kept and are re-verified here; UI-DS-CHART-023 ("No data"
// when every point is null) is re-verified beside the new minimum.
// RPT-CHART-026 stays [D] and is not cited.
//
// Not asserted, because G296 fixes no value: the heatmap ramp steps (a
// "stronger ramp" is a token or opacity call the pre-flight records; the
// token contrast test covers declared pairs). Already shipped and covered by
// their own tests: round ticks, right-margin threshold labels, line-end
// labels, and empty weeks drawn as plain gaps (RPT-CHART-013).
//
// DOM contract these tests read beside the design text (G296):
//   - with fewer than 3 non-null values and at least one, Sparkline renders
//     no graphic (no `svg`, no `sparkline-*` slot); the caller's own text
//     carries the figure;
//   - the KPI tooltip is the UI-DS Tooltip whose content carries Radix's
//     `data-side`; its trigger is inside the tile's delta line, after the
//     value, and does not hold the value;
//   - the heatmap's small-n marking paints at least one token the same
//     cell with n of 3 or more does not paint, none of them --text-muted,
//     each declared in both themes of src/ui/tokens.css;
//   - the Flags cell reads exactly "None" when both counts are 0, and keeps
//     each count when either is above 0;
//   - a row-1 tile duplicates the strip when its catalog key is the
//     `metricKey` of a summary strip bullet.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { act, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CareNavigatorOverviewTable } from '@/insights/CareNavigatorOverviewTable.jsx';
import { RubricHeatmap } from '@/insights/charts/RubricHeatmap.jsx';
import { MetricTile } from '@/insights/overview/MetricTile.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { parseTokens } from '@/ui/contrast.js';
import { Sparkline } from '@/ui/charts/Sparkline.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';

import { installPrimitiveDomShims } from '../helpers/primitives-part1.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { renderInApp } from '../helpers/routing.jsx';
import { readRepoFile } from '../helpers/tokens-theme-build.js';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH } from '../../helpers/ui/work-item-fixtures.js';

const FINGERPRINT = '0123456789abcdef';
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });

beforeAll(() => {
  installResizeObserverStub();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Fixtures

/** A MetricValue of the reporting contract: counts display their value, scores "v (n = n)", rates "x% (n of d)". */
function mv(key, { params = {}, unit = 'count', value = 7, numerator, denominator, n, display, comparison = null, smallSample = false } = {}) {
  const rate = unit === 'rate';
  const shown =
    display ??
    (value === null
      ? 'No data'
      : rate
        ? `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})`
        : unit === 'score' || unit === 'rating'
          ? `${value.toFixed(1)} (n = ${n ?? 12})`
          : String(value));
  const parts = rate ? ['numerator', 'denominator'] : ['population'];
  const figure = {
    key,
    params,
    unit,
    value: rate && value !== null ? numerator / denominator : value,
    n: n ?? (rate ? denominator : (value ?? 0)),
    display: shown,
    smallSample,
    excluded: {},
    comparison,
    basis: { population: 'evaluations', periodBasis: 'encounter_date', fromDate: PERIOD.fromDate, toDate: PERIOD.toDate, programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts, fingerprints: Object.fromEntries(parts.map((part) => [part, FINGERPRINT])) },
  };
  if (rate) Object.assign(figure, { numerator, denominator });
  return figure;
}

const delta = (previousValue, d) => ({ previousValue, delta: d, previousN: 16, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed: null });

const point = (i, value, smallSample = false) => ({ key: `2026-08-${String(10 + i * 7).padStart(2, '0')}`, value, smallSample });

// ---------------------------------------------------------------------------
// Sparkline

describe('Sparkline draws only with 3 or more points', () => {
  const renderSpark = (values) => render(<Sparkline points={values.map((v, i) => point(i, v))} label="Average score trend" />);

  // @spec UI-DS-CHART-031
  it('draws no graphic for 1 or 2 non-null points, whatever the gaps around them', () => {
    for (const values of [[80.5], [80.5, 82.1], [80.5, null, 82.1], [null, 80.5, null, null, 79.9, null]]) {
      const { container, unmount } = renderSpark(values);
      expect(container.querySelector('svg'), JSON.stringify(values)).toBeNull();
      expect(container.querySelector('[data-slot^="sparkline-"]'), JSON.stringify(values)).toBeNull();
      unmount();
    }
  });

  // @spec UI-DS-CHART-031
  it('draws the line from 3 non-null points, gaps included', () => {
    for (const values of [[80.5, 82.1, 79.4], [80.5, null, 82.1, 79.4]]) {
      const { container, unmount } = renderSpark(values);
      const svg = container.querySelector('svg');
      expect(svg, JSON.stringify(values)).not.toBeNull();
      expect(svg.getAttribute('role')).toBe('img');
      expect(svg.getAttribute('aria-label')).toBe('Average score trend');
      unmount();
    }
  });

  // @spec UI-DS-CHART-023
  it('still reads "No data" when every point is null', () => {
    renderSpark([null, null, null]);
    expect(screen.getByText('No data')).toBeTruthy();
    expect(document.querySelector('svg')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The KPI tile's comparison tooltip

describe('the KPI comparison tooltip', () => {
  // Every element sits mid-viewport, so Radix keeps the side it is asked for instead of flipping off an edge.
  const BOX = Object.freeze({ x: 300, y: 300, top: 300, left: 300, right: 420, bottom: 320, width: 120, height: 20 });
  // jsdom gives <html> no client size, which the collision check reads as the viewport; give it a 1024 x 768 one.
  const html = document.documentElement;
  beforeEach(() => {
    Object.defineProperty(html, 'clientWidth', { configurable: true, value: 1024 });
    Object.defineProperty(html, 'clientHeight', { configurable: true, value: 768 });
  });
  afterEach(() => {
    delete html.clientWidth;
    delete html.clientHeight;
  });

  // @spec UI-DS-CHART-032
  it('anchors to the delta line and opens below it, never over the value', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ ...BOX, toJSON: () => BOX });
    const figure = mv('quality.avg_score', { unit: 'score', value: 78.7, n: 16, comparison: delta(80.8, -2.1) });
    const { container } = render(
      <HashRouterProvider>
        <TooltipProvider delayDuration={0}>
          <MetricTile figure={figure} name="Average score" />
        </TooltipProvider>
      </HashRouterProvider>,
    );
    const tile = container.querySelector('[data-metric-key="quality.avg_score"]');
    const value = [...tile.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent === figure.display);
    expect(value, 'the value').toBeDefined();

    // The focusable that opens the comparison tooltip (the card link opens none).
    let trigger = null;
    for (const node of tile.querySelectorAll('[tabindex]:not([tabindex="-1"]), button')) {
      await act(async () => {
        node.focus();
      });
      const tip = await screen.findByRole('tooltip', {}, { timeout: 1000 }).catch(() => null);
      if (tip) {
        trigger = node;
        break;
      }
      await act(async () => {
        node.blur();
      });
    }
    expect(trigger, 'a focusable that opens the comparison tooltip').not.toBeNull();
    expect(trigger.textContent).toContain('down 2.1 points from the previous 30 days');
    expect(trigger.contains(value), 'the trigger does not hold the value').toBe(false);
    expect(value.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING, 'the trigger comes after the value').toBeTruthy();

    const tooltipContent = () => [...document.querySelectorAll('[data-side]')].find((el) => (el.textContent ?? '').includes('Compared with')) ?? null;
    await waitFor(() => expect(tooltipContent()).not.toBeNull());
    const content = tooltipContent();
    expect(content.textContent).toContain('Compared with Aug 10 to Sep 8, 2026');
    expect(content.getAttribute('data-side'), 'the tooltip opens below its anchor').toBe('bottom');
  });
});

// ---------------------------------------------------------------------------
// The rubric heatmap's small-n marker

describe('the rubric heatmap small-n marker', () => {
  const CN_SMALL = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E01';
  const CN_FULL = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E02';
  const cell = (careNavigatorId, rubricCode, value, n) =>
    mv('rubric.care_navigator_avg_rating', { unit: 'rating', value, n, params: { careNavigatorId, rubricCode }, smallSample: n < 3 });

  function heatmapChart() {
    return {
      key: 'rubric_heatmap',
      name: 'Where coaching can help',
      headline: null,
      subtitle: 'Average rating, 1 to 5',
      drillScope: { programCodes: ['HAVEN'], storeEpoch: STORE_EPOCH },
      columns: [{ rubricCode: 'L1', label: 'L1 Greeting and verification', average: mv('rubric.avg_rating', { unit: 'rating', value: 3.0, n: 7, params: { rubricCode: 'L1' } }) }],
      rows: [
        { careNavigatorId: CN_SMALL, name: 'Abe Navigator', cells: { L1: cell(CN_SMALL, 'L1', 3.0, 2) }, average: cell(CN_SMALL, 'L1', 3.0, 2) },
        { careNavigatorId: CN_FULL, name: 'Zed Navigator', cells: { L1: cell(CN_FULL, 'L1', 3.0, 5) }, average: cell(CN_FULL, 'L1', 3.0, 5) },
      ],
    };
  }

  /** Every var(--token) an element subtree paints, following url(#id) references to patterns and markers. */
  function tokensOf(root, seen = new Set()) {
    const out = new Set();
    for (const el of [root, ...root.querySelectorAll('*')]) {
      for (const attr of ['fill', 'stroke', 'style', 'color', 'stop-color']) {
        const value = el.getAttribute(attr) ?? '';
        for (const m of value.matchAll(/var\((--[\w-]+)\)/g)) out.add(m[1]);
        for (const m of value.matchAll(/url\(#([^)]+)\)/g)) {
          if (seen.has(m[1])) continue;
          seen.add(m[1]);
          const target = document.getElementById(m[1]);
          if (target) for (const token of tokensOf(target, seen)) out.add(token);
        }
      }
    }
    return out;
  }

  const cellGroup = (figure, name) => [...figure.querySelectorAll('g[data-drill-target]')].find((g) => (g.querySelector(':scope > title')?.textContent ?? '').startsWith(`${name}, L1:`));

  // @spec RPT-CHART-019, UI-DS-CHART-033
  it('marks a cell with n under 3 by a lighter token of its own, not the --text-muted hatch', () => {
    const { container } = renderInApp(createElement(RubricHeatmap, { chart: heatmapChart() }), { role: 'program_director', hash: '#/insights' });
    const small = cellGroup(container, 'Abe Navigator');
    const full = cellGroup(container, 'Zed Navigator');
    expect(small, 'the small-n cell').toBeDefined();
    expect(full, 'the cell with n of 5').toBeDefined();
    const fullTokens = tokensOf(full);
    const markerTokens = [...tokensOf(small)].filter((token) => !fullTokens.has(token));
    expect(markerTokens.length, 'the small-n cell paints a marker token').toBeGreaterThan(0);
    expect(markerTokens, 'not the --text-muted hatch').not.toContain('--text-muted');

    const tokens = parseTokens(readRepoFile('src/ui/tokens.css'));
    for (const token of markerTokens) {
      expect(tokens.light[token], `${token} in the light theme`).toBeTruthy();
      expect(tokens.dark[token], `${token} in the dark theme`).toBeTruthy();
    }
    // The value stays written in the marked cell.
    expect(small.textContent).toContain('3.0');
  });
});

// ---------------------------------------------------------------------------
// The Care Navigator overview

describe('the Care Navigator overview density', () => {
  const TREND = [78, 79, 80, 81, 80, 82, 83, 84];

  function row(n, { name, direction = 'steady', red = 0, critical = 0 }) {
    const id = `CN-01JA4M2Q7X9K3T5V8B0C6D1F${String(n).padStart(2, '0')}`;
    return {
      careNavigatorId: id,
      name,
      evaluations: mv('quality.evaluations', { value: 6 }),
      avgScore: mv('quality.avg_score', { unit: 'score', value: 81.2, n: 6 }),
      trend: TREND.map((v, i) => ({ ...mv('quality.avg_score', { unit: 'score', value: v, n: 3 }), basis: { fromDate: point(i, v).key } })),
      direction,
      redFlagOccurrences: mv('quality.red_flag_occurrences', { value: red }),
      criticalFailureOccurrences: mv('quality.critical_failure_occurrences', { value: critical }),
      activeCases: mv('queue.recurrence_active', { value: 0 }),
      lastEvaluated: '2026-09-24',
    };
  }

  const ROWS = [
    row(1, { name: 'Avery Test', direction: null, red: 0, critical: 0 }),
    row(2, { name: 'Blake Test', direction: 'up', red: 2, critical: 0 }),
    row(3, { name: 'Casey Test', direction: 'down', red: 0, critical: 1 }),
  ];

  function renderTable() {
    renderInApp(createElement(CareNavigatorOverviewTable, { rows: ROWS, trendWindow: { fromWeek: '2026-08-10', toWeek: '2026-09-28' } }), { role: 'program_director', hash: '#/insights' });
    const table = screen.getByRole('table');
    const headers = within(table).getAllByRole('columnheader').map((th) => (th.textContent ?? '').replace(/\s+/g, ' ').trim());
    const column = (label) => headers.findIndex((h) => h.startsWith(label));
    const bodyRow = (name) => within(table).getAllByRole('row').find((tr) => (tr.textContent ?? '').includes(name));
    const cellText = (name, label) => ([...bodyRow(name).querySelectorAll('th, td')][column(label)]?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return { cellText };
  }

  // @spec RPT-CNAV-009
  it('writes "Too few weeks" in Direction for a row with no direction', () => {
    const { cellText } = renderTable();
    expect(cellText('Avery Test', 'Direction')).toBe('Too few weeks');
    expect(cellText('Blake Test', 'Direction')).toBe('Up');
    expect(cellText('Casey Test', 'Direction')).toBe('Down');
  });

  // @spec RPT-CNAV-012
  it('writes "None" when both flag counts are 0, and keeps the counts otherwise', () => {
    const { cellText } = renderTable();
    expect(cellText('Avery Test', 'Flags')).toBe('None');
    expect(cellText('Blake Test', 'Flags')).toMatch(/\b2\b/);
    expect(cellText('Casey Test', 'Flags')).toMatch(/\b1\b/);
    expect(cellText('Blake Test', 'Flags')).not.toBe('None');
  });
});

// ---------------------------------------------------------------------------
// The leadership Overview: no row-1 tile repeats the summary strip

describe('the Program Director and Administrator Overview row 1', () => {
  const INSIGHTS_PATH = '/api/reports/queries/insights';
  const STRIP_KEYS = Object.freeze(['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'queue.critical_open']);

  function bundleFor(body) {
    return {
      page: body.page,
      asOfIso: START_ISO,
      period: { ...PERIOD },
      metrics: [
        mv('quality.avg_score', { unit: 'score', value: 82.4, n: 49, comparison: delta(84.5, -2.1) }),
        mv('quality.meets_rate', { unit: 'rate', numerator: 35, denominator: 49, comparison: delta(0.7, 0.014) }),
        mv('sla.finalized_compliance', { unit: 'rate', numerator: 28, denominator: 29, comparison: delta(0.95, 0.016) }),
        mv('sla.compliance_incl_open', { unit: 'rate', numerator: 28, denominator: 32, comparison: delta(0.9, -0.025) }),
        mv('queue.critical_open', { value: 3 }),
        mv('quality.awaiting_validation', { value: 6 }),
        mv('queue.recurrence_routed', { value: 2 }),
      ],
      charts: Object.fromEntries(['score_trend', 'classification_mix', 'rubric_heatmap', 'recurrence_tiers'].map((key) => [key, { key, figures: [] }])),
      careNavigatorOverview: { rows: [] },
      summaryStrip: {
        bottomLine: 'Last 30 days: average score 82.4 (down 2.1), 3 Critical evaluations open.',
        bullets: [
          { metricKey: 'quality.avg_score', value: 82.4, display: '82.4 (n = 49)', ranges: null, tick: null, tickSuppressedReason: null, note: null },
          { metricKey: 'quality.meets_rate', value: 71.4, display: '71.4% (35 of 49)', ranges: null, tick: null, tickSuppressedReason: null, note: null },
          { metricKey: 'sla.finalized_compliance', value: 96.6, display: '96.6% (28 of 29)', ranges: null, tick: null, tickSuppressedReason: null, note: null },
          { metricKey: 'queue.critical_open', value: 3, display: '3', ranges: null, tick: null, tickSuppressedReason: null, note: null },
        ],
        needsAttention: { items: [], more: 0, errors: [] },
      },
    };
  }

  let live = null;
  let view = null;

  async function openOverview(role) {
    useBootClock();
    installPrimitiveDomShims();
    const authMe = authMeFor(role);
    const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
    const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
    fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
    fake.on('POST', '/api/notifications/queries/summary', reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }));
    const emptyList = reply(200, { data: [], meta: { ...meta, nextCursor: null } });
    fake.on('GET', '/api/notifications', emptyList);
    fake.on('GET', '/api/evaluations', emptyList);
    fake.on('GET', '/api/users', emptyList);
    fake.on('POST', INSIGHTS_PATH, (request) => reply(200, { data: bundleFor(request.body ?? {}), meta: { ...meta, nextChangeAtIso: null } }));
    scriptLiveRoutes(fake);
    live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
    view = await renderApp({ fake, hash: '#/insights' });
    await settle(40);
    const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
    if (source) {
      await act(async () => {
        source.open();
        source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
      });
      await settle(20);
    }
  }

  afterEach(() => {
    view?.unmount();
    view = null;
    live?.restore();
    live = null;
    resetAppGlobals();
    vi.useRealTimers();
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  /** The tiles outside the summary strip, by catalog key. */
  function tileKeys() {
    const main = document.getElementById('main-content');
    return [...(main?.querySelectorAll('[data-metric-key]') ?? [])].filter((el) => !el.closest('[data-section="summary-strip"]')).map((el) => el.getAttribute('data-metric-key'));
  }

  for (const role of ['program_director', 'administrator']) {
    // @spec RPT-PAGE-017
    it(`shows no tile that repeats a summary strip figure, and keeps the others, for the ${role}`, async () => {
      await openOverview(role);
      const main = document.getElementById('main-content');
      expect(main.querySelector('[data-section="summary-strip"]'), 'the summary strip').not.toBeNull();
      const keys = tileKeys();
      expect(keys, 'a tile the strip does not carry stays').toContain('quality.awaiting_validation');
      for (const key of STRIP_KEYS) expect(keys, `no tile repeats ${key}`).not.toContain(key);
    }, 30000);
  }
});
