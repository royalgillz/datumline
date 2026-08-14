// The showcase pass on charts and Insights (docs/research/slice11/slice11-critique.md
// C1, C2, C8 to C15, C25; walkthrough W6; the open view-state specs
// RPT-VIEW-001, 005 and 006): report chart titles and value axes, partial
// buckets, lone points and end-label leaders, the small-sample statement,
// the recurrence tiers and team load layouts, one series colour order, Time
// to audit ticks, the Care Navigator overview columns and phone cards, the
// Overview tile rows, the My Work rail, the workflow map's scroll region and
// the first-load and failed-refresh states of the weekly brief, the workflow
// map and the Care Navigator profile.
//
// Expected behaviour comes from docs/intent/reporting/reporting-design.md
// (Charts and its chart table; Report chart headlines; Report screens;
// Partial buckets; Row layout; Care Navigator overview; Live Workflow Map;
// View states), docs/intent/workspace-ui/design-system/design-system-design.md
// (Charts: LineEndLabel) and docs/intent/workspace-ui/work-queues/work-queues-design.md
// (the KPI rail grid).
//
// DOM contract the tests fix where the designs leave it open:
//   - a partial bucket's caption is [data-slot="partial-buckets"];
//   - a lone line point carries data-lone-point; an end-label leader is
//     [data-slot="end-label-leader"];
//   - the small-sample caption is [data-slot="small-sample-note"], before the plot;
//   - recurrence tiers: [data-tier="<key>"] holding [data-slot="tier-name"]
//     and one [data-slot="tier-bar"][data-series="active|resolved"] per bar,
//     the shared axis ticks [data-slot="tier-axis-tick"];
//   - team load: [data-slot="team-load-open"] and [data-slot="team-load-overdue"] rects;
//   - first-load skeletons: [data-slot="brief-skeleton"] per brief section and
//     [data-skeleton] blocks on the profile.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is made up.
import { act, render, screen, within } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '@/app/session.jsx';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { roundTicks } from '@/domain/metrics/axis.js';
import { TIER_KEYS } from '@/domain/recurrence.js';
import { useReportQuery } from '@/insights/reportQuery.js';
import { BreachReasons } from '@/insights/charts/BreachReasons.jsx';
import { OpsTeamLoad } from '@/insights/charts/OpsTeamLoad.jsx';
import { QueueAging } from '@/insights/charts/QueueAging.jsx';
import { RatingsChanged } from '@/insights/charts/RatingsChanged.jsx';
import { RecurrenceTiers } from '@/insights/charts/RecurrenceTiers.jsx';
import { RubricHeatmap } from '@/insights/charts/RubricHeatmap.jsx';
import { timeTicks } from '@/insights/charts/TimeToAudit.jsx';
import { CareNavigatorOverviewTable } from '@/insights/CareNavigatorOverviewTable.jsx';
import { CareNavigatorProfilePage } from '@/insights/CareNavigatorProfilePage.jsx';
import { Overview, TeamBoard } from '@/insights/InsightsPage.jsx';
import { ReportFigures } from '@/insights/reportView.jsx';
import { WeeklyBriefPage } from '@/insights/WeeklyBriefPage.jsx';
import { WorkflowMapPage } from '@/insights/WorkflowMapPage.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { LineEndLabel } from '@/ui/charts/ChartFrame.jsx';
import { REQUIRED_ACTION_LABELS } from '@/ui/labels.js';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import { KpiRail } from '@/work/KpiRail.jsx';

import { setViewportWidth } from '../helpers/shell.jsx';

vi.mock('@/insights/reportQuery.js', async (importOriginal) => ({ ...(await importOriginal()), useReportQuery: vi.fn() }));

// ---------------------------------------------------------------------------
// Layout for Recharts in jsdom (as tests/unit/insights/insights-charts.test.jsx)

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
  setViewportWidth(1440);
  useReportQuery.mockReset();
  useReportQuery.mockReturnValue({ data: undefined, meta: undefined, error: null, refreshing: false, status: { state: 'loading', lastLoadedAtIso: null, lastFailure: null }, refetch: vi.fn() });
});

// ---------------------------------------------------------------------------
// Fixtures

const FP = '0123456789abcdef';
const AS_OF = '2026-10-08T16:00:00.000Z';
const PERIOD = Object.freeze({ preset: 'custom', fromDate: '2026-07-01', toDate: '2026-09-30', timezone: 'America/New_York' });

/** A MetricValue: counts show their value, rates "x% (n of d)", scores "v% (n = n)", ratings "v (n = n)". */
function mv(key, { unit = 'count', value = 3, numerator, denominator, n, smallSample = false, fromDate = PERIOD.fromDate, toDate = PERIOD.toDate, display } = {}) {
  const rate = unit === 'rate';
  let shown = display;
  if (shown === undefined) {
    if (value === null) shown = 'No data';
    else if (rate) shown = `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})`;
    else if (unit === 'score') shown = `${value.toFixed(1)}% (n = ${n ?? 9})`;
    else if (unit === 'rating') shown = `${value.toFixed(1)} (n = ${n ?? 9})`;
    else shown = String(value);
  }
  const parts = rate ? ['numerator', 'denominator'] : ['population'];
  return {
    key,
    params: {},
    unit,
    value: rate ? (numerator / denominator) * 100 : value,
    numerator: rate ? numerator : null,
    denominator: rate ? denominator : null,
    n: n ?? (rate ? denominator : (value ?? 0)),
    display: shown,
    smallSample,
    excluded: {},
    comparison: null,
    basis: { population: 'counted_evaluations', periodBasis: 'encounter_date', fromDate, toDate, programCodes: null, timezoneRule: 'evaluation_timezone' },
    timeDependent: false,
    asOfIso: AS_OF,
    definitionVersion: 1,
    drill: { key, params: {}, parts, fingerprints: Object.fromEntries(parts.map((part) => [part, FP])) },
  };
}

const session = (role, boot = null) => {
  const capabilities = capabilitiesFor(role);
  return { user: { id: `USR-${role}`, name: 'Test User', role, programCodes: ['HAVEN'], capabilities }, capabilities, boot };
};

function renderWith(ui, { role = 'program_director', boot = null } = {}) {
  return render(
    <SessionProvider value={session(role, boot)}>
      <TooltipProvider>
        <HashRouterProvider>{ui}</HashRouterProvider>
      </TooltipProvider>
    </SessionProvider>,
  );
}

const text = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const slots = (root, name) => [...root.querySelectorAll(`[data-slot="${name}"]`)];
// Recharts 3 draws an axis's tick labels in their own layer, `.recharts-{axis}-tick-labels`.
const ticksOf = (root, axis) => [...root.querySelectorAll(`.recharts-${axis}-tick-labels .recharts-cartesian-axis-tick-value`)].map(text);

// ---------------------------------------------------------------------------
// Report charts (C1, C2, C8, C25)

function weekResult({ rows, charts }) {
  return {
    groupBy: 'week',
    period: PERIOD,
    rows: rows.map(([groupKey, figure]) => ({ groupKey, groupLabel: `Week of ${groupKey}`, metrics: [figure] })),
    totals: [mv('quality.evaluations', { value: 12 })],
    charts,
  };
}

describe('report charts', () => {
  // @spec RPT-SCREEN-026, RPT-SCREEN-027
  it('titles a bar report with the run headline over its subtitle and shows a 0 to 100% value axis for a rate', () => {
    const charts = [{ headline: 'Haven Health had the highest meets standard: 87.5% (7 of 8)', subtitle: 'Meets Standard by program, by encounter date, Jul 1 to Sep 30, 2026, n = 18' }];
    const result = {
      groupBy: 'program',
      period: PERIOD,
      rows: [
        { groupKey: 'HAVEN', groupLabel: 'Haven Health', metrics: [mv('quality.meets_rate', { unit: 'rate', numerator: 7, denominator: 8 })] },
        { groupKey: 'NORTH', groupLabel: 'North Clinic', metrics: [mv('quality.meets_rate', { unit: 'rate', numerator: 5, denominator: 10 })] },
      ],
      totals: [mv('quality.meets_rate', { unit: 'rate', numerator: 12, denominator: 18 })],
      charts,
    };
    const { container } = renderWith(<ReportFigures result={result} metrics={[{ key: 'quality.meets_rate', params: {} }]} chartType="bar" run={null} programs={[]} />);
    const figure = container.querySelector('figure');
    expect(within(figure).getByRole('heading', { level: 2 }).textContent).toBe(charts[0].headline);
    expect(text(figure)).toContain(charts[0].subtitle);
    expect(ticksOf(figure, 'xAxis')).toEqual(['0%', '25%', '50%', '75%', '100%']);
  });

  // @spec RPT-SCREEN-026, RPT-SCREEN-027
  it('falls back to the metric name with no headline and labels a count axis at round ticks', () => {
    const result = {
      groupBy: 'program',
      period: PERIOD,
      rows: [{ groupKey: 'HAVEN', groupLabel: 'Haven Health', metrics: [mv('quality.evaluations', { value: 7 })] }],
      totals: [mv('quality.evaluations', { value: 7 })],
      charts: [{ headline: null, subtitle: 'Validated evaluations by program, by encounter date, Jul 1 to Sep 30, 2026, n = 7' }],
    };
    const { container } = renderWith(<ReportFigures result={result} metrics={[{ key: 'quality.evaluations', params: {} }]} chartType="bar" run={null} programs={[]} />);
    const figure = container.querySelector('figure');
    expect(within(figure).getByRole('heading', { level: 2 }).textContent).toBe('Validated evaluations');
    expect(ticksOf(figure, 'xAxis')).toEqual(roundTicks(7).map(String));
  });

  // @spec RPT-CHART-048
  it('marks a partial first and last week on the axis, in one caption and in the data table', async () => {
    const rows = [
      ['2026-06-29', mv('quality.evaluations', { value: 0, fromDate: '2026-07-01', toDate: '2026-07-05' })],
      ['2026-07-06', mv('quality.evaluations', { value: 4, fromDate: '2026-07-06', toDate: '2026-07-12' })],
      ['2026-09-21', mv('quality.evaluations', { value: 6, fromDate: '2026-09-21', toDate: '2026-09-27' })],
      ['2026-09-28', mv('quality.evaluations', { value: 2, fromDate: '2026-09-28', toDate: '2026-09-30' })],
    ];
    const result = weekResult({ rows, charts: [{ headline: null, subtitle: 's' }] });
    const { container } = renderWith(<ReportFigures result={result} metrics={[{ key: 'quality.evaluations', params: {} }]} chartType="line" run={null} programs={[]} />);
    const figure = container.querySelector('figure');
    // Recharts may drop labels that would collide; every label it draws for a partial week carries the asterisk.
    const ticks = ticksOf(figure, 'xAxis');
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) {
      if (/^(Jun 29|Sep 28)/.test(tick)) expect(tick.endsWith('*'), tick).toBe(true);
      else expect(tick.endsWith('*'), tick).toBe(false);
    }
    expect(ticks).toContain('Sep 28*');
    const [caption] = slots(figure, 'partial-buckets');
    expect(text(caption)).toBe('* Partial weeks: Jun 29 counts Jul 1 to Jul 5; Sep 28 counts Sep 28 to Sep 30.');
    await act(async () => within(figure).getByRole('button', { name: 'Show data table' }).click());
    const cells = [...figure.querySelectorAll('table tbody tr')].map((tr) => text(tr.querySelector('td')));
    expect(cells[0]).toBe('Week of 2026-06-29 (partial: Jul 1 to Jul 5)');
    expect(cells[1]).toBe('Week of 2026-07-06');
  });

  // @spec RPT-CHART-049, UI-DS-CHART-034
  it('draws a lone point as a ringed 4 px marker and joins the end label to the last point by a leader', () => {
    const rows = [
      ['2026-07-06', mv('quality.avg_score', { unit: 'score', value: 80, fromDate: '2026-07-06', toDate: '2026-07-12' })],
      ['2026-07-13', mv('quality.avg_score', { unit: 'score', value: 82, fromDate: '2026-07-13', toDate: '2026-07-19' })],
      ['2026-07-20', mv('quality.avg_score', { unit: 'score', value: null, fromDate: '2026-07-20', toDate: '2026-07-26' })],
      ['2026-07-27', mv('quality.avg_score', { unit: 'score', value: 78, fromDate: '2026-07-27', toDate: '2026-08-02' })],
      ['2026-08-03', mv('quality.avg_score', { unit: 'score', value: null, fromDate: '2026-08-03', toDate: '2026-08-09' })],
    ];
    const result = weekResult({ rows, charts: [{ headline: null, subtitle: 's' }] });
    const { container } = renderWith(<ReportFigures result={result} metrics={[{ key: 'quality.avg_score', params: {} }]} chartType="line" run={null} programs={[]} />);
    const lone = container.querySelectorAll('[data-lone-point] circle');
    expect(lone).toHaveLength(1);
    expect(lone[0].getAttribute('r')).toBe('4');
    expect(lone[0].getAttribute('stroke')).toBe('var(--surface)');
    expect(lone[0].getAttribute('stroke-width')).toBe('2');
    // The last non-null point (Jul 27) sits left of the last week: a leader joins it to its label.
    expect(slots(container, 'end-label-leader')).toHaveLength(1);
  });
});

describe('LineEndLabel leader', () => {
  // @spec UI-DS-CHART-034
  it('draws a 1 px --border-control leader only when the point is more than 12 px left of the margin', () => {
    const { container } = render(
      <svg>
        <LineEndLabel series={[{ key: 'a', label: 'Average score', ys: [50], lastX: 200 }, { key: 'b', label: 'Other', ys: [120], lastX: 295 }]} x={300} />
      </svg>,
    );
    const leaders = slots(container, 'end-label-leader');
    expect(leaders).toHaveLength(1);
    expect(Number(leaders[0].getAttribute('x1'))).toBeGreaterThanOrEqual(200);
    expect(Number(leaders[0].getAttribute('x2'))).toBeLessThanOrEqual(304);
    expect(leaders[0].getAttribute('stroke')).toBe('var(--border-control)');
    expect(leaders[0].getAttribute('stroke-width')).toBe('1');
  });
});

// ---------------------------------------------------------------------------
// Small samples (C10)

function heatmapChart(smallCount) {
  const codes = ['L1', 'L2', 'L3', 'L4'];
  const rows = ['Avery Test', 'Blake Test'].map((name, r) => ({
    careNavigatorId: `CN-0${r}`,
    name,
    cells: Object.fromEntries(codes.map((code, c) => [code, mv('rubric.care_navigator_avg_rating', { unit: 'rating', value: 4, n: r * 4 + c < smallCount ? 2 : 5, smallSample: r * 4 + c < smallCount })])),
    average: { value: 4, n: 20, display: '4.0' },
  }));
  return {
    key: 'rubric_heatmap',
    name: 'Where coaching can help',
    headline: null,
    subtitle: 'Average rating by Care Navigator and rubric',
    drillScope: { storeEpoch: 'ep-test' },
    rows,
    columns: codes.map((code) => ({ rubricCode: code, label: code, average: mv('rubric.avg_rating', { unit: 'rating', value: 4, n: 10 }) })),
  };
}

describe('the small-sample statement', () => {
  // @spec RPT-CHART-050
  it('states the heatmap marker once above the plot, as "Most cells ..." when more than half are small, and not at all with none', () => {
    const most = renderWith(<RubricHeatmap chart={heatmapChart(6)} />);
    const [note] = slots(most.container, 'small-sample-note');
    expect(text(note)).toBe('Most cells rest on fewer than 3 ratings (marked in the corner).');
    // Above the plot: the heatmap's scroll region follows the note.
    const plot = most.container.querySelector('figure [role="region"] svg');
    expect(note.contains(plot)).toBe(false);
    expect(note.compareDocumentPosition(plot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    most.unmount();

    const some = renderWith(<RubricHeatmap chart={heatmapChart(2)} />);
    expect(slots(some.container, 'small-sample-note').map(text)).toEqual(['Cells marked in the corner rest on fewer than 3 ratings.']);
    some.unmount();

    const none = renderWith(<RubricHeatmap chart={heatmapChart(0)} />);
    expect(slots(none.container, 'small-sample-note')).toHaveLength(0);
  });

  // @spec RPT-CHART-050
  it('words the Ratings changed caption in the same pattern', () => {
    const row = (code, small) => ({
      rubricCode: code,
      label: code,
      changed: mv('review.ratings_changed', { unit: 'rate', numerator: 2, denominator: small ? 3 : 8, smallSample: small }),
      withinOne: mv('review.rating_within_one', { unit: 'rate', numerator: 3, denominator: 8 }),
      kappa: mv('review.rating_kappa', { unit: 'coefficient', value: null, display: 'No data (needs 20 rating pairs; 8 so far)' }),
    });
    const chart = { key: 'ratings_changed', name: 'Ratings changed in review, by rubric', headline: null, subtitle: 's', drillScope: { storeEpoch: 'ep-test' }, rows: [row('L1', true), row('L2', true), row('L3', false)] };
    const { container } = renderWith(<RatingsChanged chart={chart} />);
    expect(slots(container, 'small-sample-note').map(text)).toEqual(['Most bars rest on fewer than 5 rating pairs (hatched).']);
  });
});

// ---------------------------------------------------------------------------
// Recurrence tiers (C12), team load and colours (C14), Time to audit (C15)

describe('recurrence tiers', () => {
  // @spec RPT-CHART-051, RPT-CHART-053
  it('writes each tier name on its own line above its bars, on an integer axis with a floor of 5, a zero bar keeping its label', () => {
    const rows = TIER_KEYS.map((tierKey, i) => ({ tierKey, active: mv('recur.active_by_tier', { value: [1, 0, 3, 0][i] }), resolved: 0, criticalOverride: i === 0 ? 1 : 0 }));
    const chart = { key: 'recurrence_tiers', name: 'Recurrence tiers', headline: null, subtitle: 's', drillScope: { storeEpoch: 'ep-test' }, rows, resolvedFigure: mv('recur.resolved', { value: 0 }) };
    const { container } = renderWith(<RecurrenceTiers chart={chart} />);
    const tiers = [...container.querySelectorAll('[data-tier]')];
    expect(tiers.map((t) => t.getAttribute('data-tier'))).toEqual([...TIER_KEYS]);
    const first = tiers[0];
    const name = first.querySelector('[data-slot="tier-name"]');
    expect(text(name)).toBe(`${REQUIRED_ACTION_LABELS[TIER_KEYS[0]]} Critical override: 1`);
    const bars = slots(first, 'tier-bar');
    expect(name.compareDocumentPosition(bars[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bars.map((b) => b.getAttribute('data-series'))).toEqual(['active', 'resolved']);
    // The visible label past each bar's end (the mark's native tooltip title aside).
    expect(text(bars[0].querySelector('span'))).toBe('Active 1');
    expect(text(bars[1].querySelector('span'))).toBe('Resolved 0');
    expect(bars[0].querySelector('rect').getAttribute('fill')).toBe('var(--viz-cat-1)');
    // A zero bar draws no mark.
    expect(bars[1].querySelector('rect')).toBeNull();
    expect(slots(container, 'tier-axis-tick').map(text)).toEqual(['0', '1', '2', '3', '4', '5']);
    // Against the floor of 5, one case draws a third of the length of three cases, never a full-width bar.
    const widthOf = (tier) => Number.parseFloat(tiers[tier].querySelector('[data-series="active"] rect').getAttribute('width'));
    expect(widthOf(0) / widthOf(2)).toBeCloseTo(1 / 3, 5);
    expect(slots(container, 'tier-axis-tick').at(-1).textContent).toBe('5');
    const resolvedRow = { ...chart, rows: rows.map((r, i) => (i === 1 ? { ...r, resolved: 2 } : r)) };
    const again = renderWith(<RecurrenceTiers chart={resolvedRow} />);
    const resolvedBar = again.container.querySelectorAll('[data-tier]')[1].querySelector('[data-series="resolved"] rect');
    expect(resolvedBar.getAttribute('fill')).toBe('var(--viz-cat-2)');
  });
});

describe('Operations team load', () => {
  // @spec RPT-CHART-052, RPT-CHART-053
  it('draws one open bar per person at most 20 px thick with overdue as a segment from its baseline', () => {
    const chart = {
      key: 'ops_team_load',
      name: 'Operations team load',
      headline: null,
      subtitle: 's',
      drillScope: { storeEpoch: 'ep-test' },
      rows: [{ userId: 'USR-OPS1', name: 'Test Operations', openCoaching: mv('ops.open_coaching', { value: 5 }), overdue: mv('ops.overdue', { value: 2 }) }],
    };
    const { container } = renderWith(<OpsTeamLoad chart={chart} />, { role: 'ops_lead' });
    const [open] = slots(container, 'team-load-open');
    const [overdue] = slots(container, 'team-load-overdue');
    expect(open.getAttribute('fill')).toBe('var(--viz-cat-1)');
    expect(overdue.getAttribute('fill')).toBe('var(--status-danger-fg)');
    expect(Number(open.getAttribute('height'))).toBeLessThanOrEqual(20);
    expect(overdue.getAttribute('x')).toBe(open.getAttribute('x'));
    expect(overdue.getAttribute('y')).toBe(open.getAttribute('y'));
    expect(Number.parseFloat(overdue.getAttribute('width')) / Number.parseFloat(open.getAttribute('width'))).toBeCloseTo(2 / 5, 5);
    expect(text(container)).toContain('Open 5');
    expect(text(container)).toContain('Overdue 2');
  });

  // A near-full bar on a 320 px phone ran its label past the card: the label is in flow and wraps under the bar.
  // @spec RPT-CHART-069
  it('sets the counts label in a wrapping row after a spacer as wide as the bar end, so a label with no room drops under the bar', () => {
    const chart = {
      key: 'ops_team_load',
      name: 'Operations team load',
      headline: null,
      subtitle: 's',
      drillScope: { storeEpoch: 'ep-test' },
      rows: [{ userId: 'USR-OPS1', name: 'Test Operations', openCoaching: mv('ops.open_coaching', { value: 15 }), overdue: mv('ops.overdue', { value: 1 }) }],
    };
    const { container } = renderWith(<OpsTeamLoad chart={chart} />, { role: 'ops_lead' });
    const label = [...container.querySelectorAll('[data-person="USR-OPS1"] span')].find((s) => s.textContent === 'Open 15 · Overdue 1');
    expect(label).toBeDefined();
    expect(label.className).not.toMatch(/\babsolute\b/);
    expect(label.className).toMatch(/\bwhitespace-nowrap\b/);
    const row = label.parentElement;
    expect(row.className).toMatch(/\bflex-wrap\b/);
    const spacer = label.previousElementSibling;
    // 15 on an axis to 15: the bar takes the whole 70% track, and the label starts 6 px past its end.
    expect(spacer.style.width).toBe('calc(70% + 6px)');
    expect(spacer.style.height).toBe('20px');
    // The bars stay drawn across the row from its start.
    const svg = row.querySelector('svg');
    expect(svg.getAttribute('class')).toMatch(/\babsolute\b/);
  });

  // @spec RPT-CHART-053
  it('draws breach reasons and queue aging outside the overdue bucket in the first categorical colour', () => {
    const breach = { key: 'breach_reasons', name: 'Breach reasons', headline: null, subtitle: 's', drillScope: { storeEpoch: 'ep-test' }, rows: [{ breachCategoryId: 'BC-1', label: 'Missing Information', figure: mv('sla.breaches_by_category', { value: 3 }) }] };
    const b = renderWith(<BreachReasons chart={breach} />);
    const fills = [...b.container.querySelectorAll('[data-drill-target] rect, .recharts-bar-rectangle rect')].map((r) => r.getAttribute('fill'));
    expect(fills.length).toBeGreaterThan(0);
    expect(new Set(fills)).toEqual(new Set(['var(--viz-cat-1)']));
    b.unmount();
    const aging = {
      key: 'queue_aging',
      name: 'Queue aging',
      headline: null,
      subtitle: 's',
      drillScope: { storeEpoch: 'ep-test' },
      figure: mv('sla.queue_aging', { value: 5 }),
      rows: [
        { bucket: 'overdue', count: 2 },
        { bucket: 'under_2h', count: 3 },
      ],
    };
    const q = renderWith(<QueueAging chart={aging} />);
    const agingFills = [...q.container.querySelectorAll('[data-drill-target] rect')].map((r) => r.getAttribute('fill'));
    expect(agingFills).toEqual(['var(--status-danger-fg)', 'var(--viz-cat-1)']);
  });
});

describe('Time to audit ticks', () => {
  // @spec RPT-CHART-054
  it('labels only the first and last week on a panel narrower than 300 px', () => {
    const keys = ['2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05'];
    expect(timeTicks(keys, 280)).toEqual(['2026-09-07', '2026-10-05']);
    expect(timeTicks(keys, 360)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Care Navigator overview (C11)

function cnRow(n, { name, direction = null }) {
  return {
    careNavigatorId: `CN-0${n}`,
    name,
    evaluations: mv('quality.evaluations', { value: 4 }),
    avgScore: mv('quality.avg_score', { unit: 'score', value: 81.2, n: 4 }),
    trend: [],
    direction,
    redFlagOccurrences: mv('quality.red_flag_occurrences', { value: 0 }),
    criticalFailureOccurrences: mv('quality.critical_failure_occurrences', { value: 0 }),
    activeCases: mv('queue.recurrence_active', { value: 1 }),
    lastEvaluated: '2026-09-24',
  };
}

describe('the Care Navigator overview', () => {
  const headers = (container) => [...container.querySelectorAll('thead th')].map(text);

  // @spec RPT-CNAV-019
  it('leaves out the Direction column while no row has a direction', () => {
    const none = renderWith(<CareNavigatorOverviewTable rows={[cnRow(1, { name: 'Quentin Dunmarrow' }), cnRow(2, { name: 'Avery Test' })]} trendWindow={{ toWeek: '2026-09-28' }} />);
    expect(headers(none.container).some((h) => h.startsWith('Direction'))).toBe(false);
    none.unmount();
    const some = renderWith(<CareNavigatorOverviewTable rows={[cnRow(1, { name: 'Quentin Dunmarrow', direction: 'up' }), cnRow(2, { name: 'Avery Test' })]} trendWindow={{ toWeek: '2026-09-28' }} />);
    expect(headers(some.container).some((h) => h.startsWith('Direction'))).toBe(true);
    expect(text(some.container)).toContain('Too few weeks');
  });

  // @spec RPT-CNAV-020
  it('keeps names and Direction values on one line', () => {
    const { container } = renderWith(<CareNavigatorOverviewTable rows={[cnRow(1, { name: 'Quentin Dunmarrow', direction: 'up' }), cnRow(2, { name: 'Avery Test' })]} trendWindow={{ toWeek: '2026-09-28' }} />);
    const name = screen.getByText('Quentin Dunmarrow');
    expect(name.closest('.whitespace-nowrap'), 'the name').not.toBeNull();
    expect(container.contains(name.closest('.whitespace-nowrap'))).toBe(true);
    const direction = screen.getByText('Too few weeks');
    expect(direction.closest('.whitespace-nowrap'), 'the Direction value').not.toBeNull();
  });

  // @spec RPT-CNAV-021
  it('shows one card per Care Navigator below 768 px, with no table', () => {
    setViewportWidth(390);
    const { container } = renderWith(<CareNavigatorOverviewTable rows={[cnRow(1, { name: 'Quentin Dunmarrow' }), cnRow(2, { name: 'Avery Test' })]} trendWindow={{ toWeek: '2026-09-28' }} />);
    expect(container.querySelector('table')).toBeNull();
    const cards = text(container);
    expect(cards).toContain('Quentin Dunmarrow');
    expect(cards).toContain('Average score');
    expect(cards).toContain('81.2% (n = 4)');
  });
});

// ---------------------------------------------------------------------------
// Overview rows (C13) and the team board on a phone

const tile = (key) => mv(key, { value: 2 });

describe('Overview tile rows', () => {
  // @spec RPT-PAGE-028
  it('lays out the QA Lead row 3 tiles in one row of five from 1024 px', () => {
    const keys = ['quality.avg_score', 'quality.meets_rate', 'review.escalation_rate', 'coaching.first_pass_acceptance', 'quality.awaiting_validation'];
    const data = { metrics: keys.map(tile), charts: {} };
    const { container } = renderWith(<Overview group="qa_lead" data={data} scope={{ storeEpoch: 'ep-test' }} timeZone="America/New_York" refetch={() => {}} />, { role: 'qa_lead' });
    const row = container.querySelector('[data-metric-key="quality.avg_score"]')?.closest('[data-tile-row]') ?? container.querySelector('[data-tile-row="quality"]');
    expect(row).not.toBeNull();
    expect(row.className).toMatch(/lg:grid-cols-5/);
  });

  // @spec RPT-PAGE-029
  it('places the Program Director row 1 tiles in a column beside the summary strip from 1024 px', () => {
    const data = { metrics: [tile('quality.awaiting_validation')], charts: {}, summaryStrip: { bottomLine: 'Last 30 days: test line.', bullets: [], needsAttention: { items: [], more: 0, errors: [] } } };
    const { container } = renderWith(<Overview group="director" data={data} scope={{ storeEpoch: 'ep-test' }} timeZone="America/New_York" refetch={() => {}} />);
    const strip = container.querySelector('[data-section="summary-strip"]');
    const tileEl = container.querySelector('[data-metric-key="quality.awaiting_validation"]');
    const row = strip.closest('[data-row="strip"]');
    expect(row).not.toBeNull();
    expect(row.contains(tileEl)).toBe(true);
    expect(row.className).toMatch(/lg:grid-cols-4/);
    expect(strip.parentElement.className).toMatch(/lg:col-span-3/);
  });

  // @spec RPT-PAGE-030
  it('shows the team board as one card per person below 768 px', () => {
    setViewportWidth(390);
    const board = { rows: [{ userId: 'USR-OPS1', name: 'Test Operations', metrics: [mv('ops.open_coaching', { value: 5 }), mv('ops.overdue', { value: 2 })] }] };
    const { container } = renderWith(<TeamBoard board={board} scope={{ storeEpoch: 'ep-test' }} />, { role: 'ops_lead' });
    expect(container.querySelector('table')).toBeNull();
    expect(text(container)).toContain('Test Operations');
  });
});

describe('the My Work rail on a phone', () => {
  // @spec UI-WORK-ROW-013
  it('is one column below 640 px and three columns from 640 px until it moves beside the list', () => {
    const { container } = renderWith(<KpiRail />, { role: 'qa_lead' });
    const rail = container.querySelector('[data-slot="kpi-rail"]');
    const classes = rail.className.split(/\s+/);
    expect(classes).toContain('grid-cols-1');
    expect(classes).toContain('sm:grid-cols-3');
    expect(classes).toContain('lg:grid-cols-1');
    expect(classes).not.toContain('grid-cols-2');
  });
});

// ---------------------------------------------------------------------------
// Pages: first load, failed refresh, the workflow map region (RPT-VIEW-001, 005, 006; RPT-FLOW-017)

function fakeBoot() {
  // One frozen snapshot, as the real boot's is (useSyncExternalStore needs a stable value).
  const snapshot = Object.freeze({ state: 'ready', bootstrap: { programs: [{ code: 'HAVEN', name: 'Haven Health' }], users: [] } });
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    onLiveEvent: () => () => {},
    post: vi.fn(() => new Promise(() => {})),
    get: vi.fn(() => new Promise(() => {})),
  };
}
const failedAfterData = (data) => ({
  data,
  meta: { storeEpoch: 'ep-test' },
  error: null,
  refreshing: false,
  status: { state: 'failed', lastLoadedAtIso: AS_OF, lastFailure: { code: 'STORE_BUSY', message: 'The store is busy. Try again.', requestId: 'REQ-01SHOWCASE' } },
  refetch: vi.fn(),
});

const BRIEF = {
  asOfIso: AS_OF,
  period: { preset: 'previous_week', fromDate: '2026-09-28', toDate: '2026-10-04', timezone: 'America/New_York' },
  header: { productName: 'Groundline', organizationName: 'CARE NETWORK', period: { preset: 'previous_week', fromDate: '2026-09-28', toDate: '2026-10-04', timezone: 'America/New_York' }, programs: [{ code: 'HAVEN', name: 'Haven Health' }], asOfIso: AS_OF, storeEpoch: 'ep-test', storeRev: 4 },
  summaryStrip: { bottomLine: 'Previous week: a brief bottom line for the test.', bullets: [], needsAttention: { items: [], more: 0, errors: [] } },
  chartHeadlines: [],
  breachReasons: [],
  recurrence: { opened: mv('recur.opened', { value: 1 }), resolved: mv('recur.resolved', { value: 0 }) },
  queueAging: { ...mv('sla.queue_aging', { value: 0 }), split: {} },
};

describe('the weekly brief states', () => {
  // @spec RPT-VIEW-001
  it('shows one skeleton per brief section on the first load, and no figure', () => {
    const { container } = renderWith(<WeeklyBriefPage match={{ query: {} }} />, { boot: fakeBoot() });
    const blocks = slots(container, 'brief-skeleton');
    expect(blocks.map((b) => b.getAttribute('data-section-skeleton'))).toEqual(['brief-header', 'summary-strip', 'chart-headlines', 'breach-reasons', 'recurrence', 'queue-aging']);
    expect(container.querySelector('[data-section="brief-header"]')).toBeNull();
  });

  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('shows the page error with its request ID and Retry, and no stale figures, when a refresh fails after data', () => {
    useReportQuery.mockReturnValue(failedAfterData(BRIEF));
    const { container } = renderWith(<WeeklyBriefPage match={{ query: {} }} />, { boot: fakeBoot() });
    expect(text(container)).toContain('The store is busy. Try again.');
    expect(text(container)).toContain('REQ-01SHOWCASE');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(text(container)).not.toContain('a brief bottom line for the test');
    expect(screen.queryByRole('button', { name: 'Copy summary' })).toBeNull();
  });
});

const FLOW = {
  asOfIso: AS_OF,
  period: { preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' },
  headline: { text: 'A flow headline for the test.', slowestStageType: null, returnsForRework: 0 },
  nodes: [],
  edges: [],
};

describe('the workflow map states and region', () => {
  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('shows the page error and no stale map when a refresh fails after data', () => {
    useReportQuery.mockReturnValue(failedAfterData(FLOW));
    const { container } = renderWith(<WorkflowMapPage match={{ query: {} }} />, { boot: fakeBoot(), role: 'qa_lead' });
    expect(text(container)).toContain('The store is busy. Try again.');
    expect(text(container)).toContain('REQ-01SHOWCASE');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(container.querySelector('[data-section="workflow-map"]')).toBeNull();
    expect(text(container)).not.toContain('A flow headline for the test.');
  });

  // @spec RPT-FLOW-017
  it('puts the map in a focusable named scroll region with a hint below 1280 px', () => {
    useReportQuery.mockReturnValue({ data: FLOW, meta: { storeEpoch: 'ep-test' }, error: null, refreshing: false, status: { state: 'loaded', lastLoadedAtIso: AS_OF, lastFailure: null }, refetch: vi.fn() });
    const { container } = renderWith(<WorkflowMapPage match={{ query: {} }} />, { boot: fakeBoot(), role: 'qa_lead' });
    const region = screen.getByRole('region', { name: 'Workflow map, scrolls sideways' });
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(region.getAttribute('data-section')).toBe('workflow-map');
    const hint = screen.getByText('Scroll sideways to see the whole map, or show the data table.');
    expect(hint.className).toMatch(/xl:hidden/);
    expect(hint.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container).toBeTruthy();
  });
});

const PROFILE = {
  asOfIso: AS_OF,
  period: PERIOD,
  header: { name: 'Avery Test', programCodes: ['HAVEN'], status: 'active', evaluations: mv('quality.evaluations', { value: 4 }), evaluationsAllTime: mv('quality.evaluations', { value: 9 }), avgScore: mv('quality.avg_score', { unit: 'score', value: 80, n: 4 }), redFlagOccurrences: mv('quality.red_flag_occurrences', { value: 0 }), criticalFailureOccurrences: mv('quality.critical_failure_occurrences', { value: 0 }), lastEvaluated: '2026-09-24' },
  trend: { points: [], window: { toWeek: '2026-09-28' } },
  rubrics: [],
  coaching: { rows: [] },
};

describe('the Care Navigator profile states', () => {
  // @spec RPT-VIEW-001
  it('shows skeletons for each header fact, the score trend and the rubric table on the first load', () => {
    const { container } = renderWith(<CareNavigatorProfilePage params={{ id: 'CN-01' }} query={{}} />, { boot: fakeBoot() });
    const blocks = [...container.querySelectorAll('[data-skeleton]')].map((b) => b.getAttribute('data-skeleton'));
    expect(blocks.filter((b) => b === 'fact')).toHaveLength(8);
    expect(blocks).toContain('trend');
    expect(blocks).toContain('rubrics');
  });

  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('shows the profile error and no stale figures when a refresh fails after data', () => {
    useReportQuery.mockReturnValue(failedAfterData(PROFILE));
    const { container } = renderWith(<CareNavigatorProfilePage params={{ id: 'CN-01' }} query={{}} />, { boot: fakeBoot() });
    expect(text(container)).toContain('The store is busy. Try again.');
    expect(text(container)).toContain('REQ-01SHOWCASE');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(text(container)).not.toContain('80.0% (n = 4)');
  });
});

// ---------------------------------------------------------------------------
// Tokens and the score axis (C10, C3)

describe('the neutral small-sample hue', () => {
  // @spec UI-DS-VIZ-012
  it('sets --viz-small-n to slate in both themes', async () => {
    const { parseTokens } = await import('@/ui/contrast.js');
    const { readRepoFile } = await import('../helpers/tokens-theme-build.js');
    const tokens = parseTokens(readRepoFile('src/ui/tokens.css'));
    expect(tokens.light['--viz-small-n'].toUpperCase()).toBe('#475569');
    expect(tokens.dark['--viz-small-n'].toUpperCase()).toBe('#94A3B8');
  });
});

describe('the score trend axis', () => {
  // @spec RPT-CHART-047
  it('writes its value ticks with "%"', async () => {
    const { ScoreTrend } = await import('@/insights/charts/ScoreTrend.jsx');
    const weeks = ['2026-09-07', '2026-09-14', '2026-09-21'];
    const chart = {
      key: 'score_trend',
      name: 'Score trend',
      headline: null,
      subtitle: 's',
      drillScope: { storeEpoch: 'ep-test' },
      bucket: 'week',
      series: [{ key: 'value', label: 'Average score' }],
      rows: weeks.map((key, i) => ({ key, value: 78 + i, figures: { value: mv('quality.avg_score', { unit: 'score', value: 78 + i, n: 5, fromDate: key }) }, thresholds: null })),
      figure: mv('quality.avg_score', { unit: 'score', value: 79, n: 15 }),
      pointCount: 3,
      signals: null,
      signalNote: null,
    };
    const { container } = renderWith(<ScoreTrend chart={chart} />);
    expect(ticksOf(container, 'yAxis')).toEqual(['0%', '25%', '50%', '75%', '100%']);
  });
});
