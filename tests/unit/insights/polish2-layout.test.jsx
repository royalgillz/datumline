// Showcase polish round 2, layout and copy (walkthrough S8, S15, S16; critique C17, C18, C19; WCAG A12): the
// reporting views jsdom can check by structure and text. Reporting design: Row layout, Tile wording, Charts (the
// Ratings changed row), Care Navigator profile; design-system design: ThresholdBand, SlaChip, small multiples.
// Layout itself (heights, widths) is measured in tests/e2e/showcase-polish2-layout.spec.js. Test data only.
import { render, screen, within } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '@/app/session.jsx';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { attemptView } from '@/domain/sla.js';
import { useReportQuery } from '@/insights/reportQuery.js';
import { RatingsChanged } from '@/insights/charts/RatingsChanged.jsx';
import { CareNavigatorProfilePage } from '@/insights/CareNavigatorProfilePage.jsx';
import { Overview, TeamBoard } from '@/insights/InsightsPage.jsx';
import { MetricTile } from '@/insights/overview/MetricTile.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { ChartFrame } from '@/ui/charts/ChartFrame.jsx';
import { SlaChip } from '@/ui/SlaChip.jsx';
import { ThresholdBand } from '@/ui/ThresholdBand.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';

import { buildOpenAttempt, DIRECTORY } from '../../helpers/server/sla-close-fixtures.js';
import { setViewportWidth } from '../helpers/shell.jsx';

vi.mock('@/insights/reportQuery.js', async (importOriginal) => ({ ...(await importOriginal()), useReportQuery: vi.fn() }));

// Recharts measures its container; a fixed box lets the charts draw in jsdom.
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

const FP = '0123456789abcdef';
const AS_OF = '2026-10-08T16:00:00.000Z';
const PERIOD = Object.freeze({ preset: 'custom', fromDate: '2026-07-01', toDate: '2026-09-30', timezone: 'America/New_York' });

/** A MetricValue: counts show their value, rates "x% (n of d)", scores "v% (n = n)", ratings "v (n = n)". */
function mv(key, { unit = 'count', value = 3, numerator, denominator, n, smallSample = false, comparison = null, split, display, periodBasis = 'encounter_date' } = {}) {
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
    comparison,
    ...(split ? { split } : {}),
    basis: { population: 'counted_evaluations', periodBasis, fromDate: PERIOD.fromDate, toDate: PERIOD.toDate, programCodes: null, timezoneRule: 'evaluation_timezone' },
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
const classesOf = (el) => (el?.className ?? '').split(/\s+/);

function fakeBoot() {
  const snapshot = Object.freeze({ state: 'ready', bootstrap: { programs: [{ code: 'HAVEN', name: 'Haven Health' }], users: [] } });
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    onLiveEvent: () => () => {},
    post: vi.fn(() => new Promise(() => {})),
    get: vi.fn(() => new Promise(() => {})),
  };
}

const suppressed = (reason) => ({ previousValue: null, delta: null, previousN: 2, fromDate: '2026-04-01', toDate: '2026-06-30', suppressed: reason });

// ---------------------------------------------------------------------------
// Tiles: one fact once (S15, S16)

describe('a KPI tile says each fact once', () => {
  // @spec RPT-PERIOD-049
  it('shows "Small sample" and no "No comparison: small sample" when the figure itself is the small sample', () => {
    const figure = mv('activity.active_minutes', { unit: 'minutes', value: 29.5, n: 2, smallSample: true, comparison: suppressed('small_sample'), display: '29.5 min (n = 2)' });
    const { container } = renderWith(<MetricTile figure={figure} name="My time to audit" scope={{ storeEpoch: 'ep' }} />);
    expect(text(container)).toContain('Small sample');
    expect(text(container)).not.toContain('No comparison: small sample');
  });

  // @spec RPT-PERIOD-049, RPT-PERIOD-032
  it('keeps "No comparison: small sample" when only the previous side is small', () => {
    const figure = mv('quality.avg_score', { unit: 'score', value: 80, n: 12, comparison: suppressed('small_sample') });
    const { container } = renderWith(<MetricTile figure={figure} scope={{ storeEpoch: 'ep' }} />);
    expect(text(container)).toContain('No comparison: small sample');
    expect(text(container)).not.toMatch(/(^| )Small sample/);
  });

  // @spec RPT-PAGE-033
  it('leaves out a kind split with one non-zero part and keeps it with two', () => {
    const one = renderWith(<MetricTile figure={mv('quality.awaiting_validation', { value: 7, split: { awaiting_first_validation: 7, awaiting_revalidation: 0 } })} scope={{ storeEpoch: 'ep' }} />);
    expect(text(one.container)).not.toContain('Awaiting first validation');
    one.unmount();
    const two = renderWith(<MetricTile figure={mv('quality.awaiting_validation', { value: 7, split: { awaiting_first_validation: 5, awaiting_revalidation: 2 } })} scope={{ storeEpoch: 'ep' }} />);
    expect(text(two.container)).toContain('Awaiting first validation 5, Awaiting revalidation 2');
  });

  // @spec RPT-PAGE-033
  it('keeps a live-state split with one part, which names the state', () => {
    const figure = mv('queue.awaiting_verification', { value: 2, periodBasis: null, split: { on_track: 0, due_soon: 0, overdue: 0, overdue_follow_up: 2 } });
    const { container } = renderWith(<MetricTile figure={figure} scope={{ storeEpoch: 'ep' }} timeZone="America/New_York" />);
    expect(text(container)).toMatch(/Overdue Follow-up 2/i);
  });
});

// ---------------------------------------------------------------------------
// Overview rows and the team board (C17, S8, A12)

describe('Overview rows stretch their cards', () => {
  // @spec RPT-PAGE-031
  it('stretches the side tiles beside the strip and fills each chart cell', () => {
    const chart = { key: 'score_trend', name: 'Score trend', headline: null, subtitle: 's', drillScope: { storeEpoch: 'ep' }, rows: [], series: [{ key: 'value', label: 'Average score' }], bucket: 'week', pointCount: 0 };
    const data = {
      metrics: [mv('quality.awaiting_validation', { value: 7 }), mv('queue.recurrence_routed', { value: 2, periodBasis: null })],
      charts: { score_trend: chart },
      summaryStrip: { bottomLine: 'Last 30 days: test line.', bullets: [], needsAttention: { items: [], more: 0, errors: [] } },
    };
    const { container } = renderWith(<Overview group="director" data={data} scope={{ storeEpoch: 'ep' }} timeZone="America/New_York" refetch={() => {}} />);
    const sideColumn = container.querySelector('[data-tile-row="one"]');
    expect(classesOf(sideColumn)).not.toContain('content-start');
    expect(classesOf(sideColumn)).toContain('grid');
    const routedColumn = container.querySelector('[data-metric-key="queue.recurrence_routed"]').parentElement;
    expect(classesOf(routedColumn)).not.toContain('content-start');
    const slot = container.querySelector('[data-chart-key="score_trend"]');
    expect(classesOf(slot)).toContain('*:h-full');
  });

  // @spec RPT-PAGE-032
  it('puts each team board figure name on its own line above its value on a phone', () => {
    setViewportWidth(390);
    const board = { rows: [{ userId: 'USR-OPS1', name: 'Test Operations', metrics: [mv('ops.open_coaching', { value: 5 }), mv('ops.overdue', { value: 2 })] }] };
    const { container } = renderWith(<TeamBoard board={board} scope={{ storeEpoch: 'ep' }} />, { role: 'ops_lead' });
    const list = container.querySelector('dl');
    expect(list).not.toBeNull();
    expect(list.className).not.toMatch(/grid-cols-\[max-content/);
    for (const pair of list.children) {
      const [term, value] = pair.children;
      expect(term.tagName).toBe('DT');
      expect(value.tagName).toBe('DD');
      expect(classesOf(pair)).not.toContain('contents');
    }
  });
});

// ---------------------------------------------------------------------------
// Ratings changed when every bar is small (C18)

describe('Ratings changed when every bar is a small sample', () => {
  const row = (code, small) => ({
    rubricCode: code,
    label: code,
    changed: mv('review.ratings_changed', { unit: 'rate', numerator: 1, denominator: small ? 2 : 8, smallSample: small }),
    withinOne: mv('review.rating_within_one', { unit: 'rate', numerator: 1, denominator: 2 }),
    kappa: mv('review.rating_kappa', { unit: 'coefficient', value: null, display: 'No data (needs 20 rating pairs; 2 so far)' }),
  });
  const chart = (rows) => ({ key: 'ratings_changed', name: 'Ratings changed in review, by rubric', headline: null, subtitle: 's', drillScope: { storeEpoch: 'ep' }, rows });

  // @spec RPT-CHART-061
  it('states it once, draws no hatch and tints the bars', () => {
    const { container } = renderWith(<RatingsChanged chart={chart([row('L1', true), row('L2', true), row('L3', true)])} />);
    expect(slots(container, 'small-sample-note').map(text)).toEqual(['Every bar rests on fewer than 5 rating pairs.']);
    expect(slots(container, 'small-sample-hatch')).toHaveLength(0);
    const bars = [...container.querySelectorAll('[data-slot="ratings-bar"]')];
    expect(bars.length).toBe(3);
    for (const bar of bars) expect(Number(bar.getAttribute('fill-opacity'))).toBeLessThan(1);
  });

  // @spec RPT-CHART-061, RPT-CHART-050
  it('keeps the hatch and the "Most bars" caption while some bar is not small', () => {
    const { container } = renderWith(<RatingsChanged chart={chart([row('L1', true), row('L2', true), row('L3', false)])} />);
    expect(slots(container, 'small-sample-note').map(text)).toEqual(['Most bars rest on fewer than 5 rating pairs (hatched).']);
    expect(slots(container, 'small-sample-hatch').length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The Care Navigator profile (C19, A12)

const loaded = (data) => ({ data, meta: { storeEpoch: 'ep' }, error: null, refreshing: false, status: { state: 'loaded', lastLoadedAtIso: AS_OF, lastFailure: null }, refetch: vi.fn() });
const rating = (value, n) => mv('rubric.avg_rating', { unit: 'rating', value, n });
const PROFILE = {
  asOfIso: AS_OF,
  period: PERIOD,
  header: {
    name: 'Avery Test',
    programCodes: ['HAVEN'],
    status: 'active',
    evaluations: mv('quality.evaluations', { value: 4 }),
    evaluationsAllTime: mv('quality.evaluations', { value: 9 }),
    avgScore: mv('quality.avg_score', { unit: 'score', value: 80, n: 4 }),
    redFlagOccurrences: mv('quality.red_flag_occurrences', { value: 0 }),
    criticalFailureOccurrences: mv('quality.critical_failure_occurrences', { value: 0 }),
    lastEvaluated: '2026-09-24',
  },
  trend: { points: [], window: { fromWeek: '2026-08-10', toWeek: '2026-09-28' } },
  trendChart: {
    key: 'score_trend',
    name: 'Score trend',
    headline: null,
    subtitle: 'Average score by week, by encounter date, Jul 1 to Sep 30, 2026, n = 4',
    drillScope: { storeEpoch: 'ep' },
    series: [{ key: 'value', label: 'Average score' }],
    bucket: 'week',
    pointCount: 1,
    rows: [{ key: '2026-09-21', value: 80, figures: { value: mv('quality.avg_score', { unit: 'score', value: 80, n: 4 }) }, thresholds: null }],
  },
  rubrics: [
    { rubricCode: 'L1', label: 'Professionalism', careNavigator: rating(2.5, 4), programAverage: rating(3.7, 16), belowProgramAverage: true },
    { rubricCode: 'L2', label: 'Active Listening', careNavigator: rating(4.0, 4), programAverage: rating(3.9, 16), belowProgramAverage: false },
  ],
  flagsAndRecurrence: { occurrences: [], cases: [{ id: 'RC-FIXTURE01', label: 'Avery Test · RF-04', flagCode: 'RF-04', flagNameSnapshot: 'Required confirmation incomplete', requiredActionKey: 'targeted_coaching', status: 'open' }] },
  coaching: { rounds: [], scoreChangeAfter: mv('coaching.score_change_after', { unit: 'score', value: null }) },
};

/** A profile section, by the ID of its heading. */
const sectionOf = (headingId) => document.getElementById(headingId).closest('section');

const EVALUATION_ROWS = [{ id: 'EV-1001', encounterLocal: '2026-09-21T10:00', programCode: 'HAVEN', status: 'closed', scoreClassification: 'high', score: 70 }];

/** The profile read through the report query; the Care Navigator record and the Evaluations rows through the boot. */
async function openProfile(data = PROFILE) {
  useReportQuery.mockReturnValue(loaded(data));
  const boot = fakeBoot();
  boot.get = vi.fn((path) => Promise.resolve(path.startsWith('/api/evaluations') ? { data: EVALUATION_ROWS, meta: { nextCursor: null } } : { data: { id: 'CN-01', name: 'Avery Test' } }));
  const view = renderWith(<CareNavigatorProfilePage params={{ id: 'CN-01' }} query={{}} />, { boot, role: 'qa_lead' });
  await screen.findByText('EV-1001');
  return view;
}

describe('the Care Navigator profile', () => {
  // @spec RPT-PROFILE-021
  it('draws the score trend as the Overview score trend chart, titled in a figure', async () => {
    await openProfile();
    const overview = sectionOf('cn-overview');
    const figure = overview.querySelector('figure');
    expect(figure).not.toBeNull();
    expect(text(figure)).toContain('Score trend');
    expect(text(figure)).toContain(PROFILE.trendChart.subtitle);
    expect(overview.querySelector('[data-slot="sparkline"]')).toBeNull();
  });

  // @spec RPT-PROFILE-022
  it('marks a rubric below the program average under its rating', async () => {
    await openProfile();
    const table = screen.getByRole('table', { name: 'Rubric ratings' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(text(first)).toContain('Below program average');
    expect(text(second)).not.toContain('Below program average');
  });

  // @spec RPT-PROFILE-024
  it('leaves out "Score change after coaching" while it has no value', async () => {
    const { container } = await openProfile();
    expect(text(container)).not.toContain('Score change after coaching');
  });

  // @spec RPT-PROFILE-024
  it('shows "Score change after coaching" while it has a value', async () => {
    const { container } = await openProfile({ ...PROFILE, coaching: { rounds: [], scoreChangeAfter: mv('coaching.score_change_after', { unit: 'score', value: 3.2, display: '+3.2 points (n = 4)' }) } });
    expect(text(container)).toContain('Score change after coaching: +3.2 points (n = 4)');
  });

  // @spec RPT-PROFILE-025
  it('heads the Evaluations badge column "Classification"', async () => {
    await openProfile();
    const headers = [...sectionOf('cn-evaluations').querySelectorAll('th, [role="columnheader"]')].map(text);
    expect(headers.some((h) => /^Classification/.test(h))).toBe(true);
    expect(headers.some((h) => /^Score\b/.test(h))).toBe(false);
  });

  // @spec RPT-PROFILE-026
  it('puts the rubric table and the Recurrence cases table in focusable named scroll regions', async () => {
    await openProfile();
    for (const name of ['Rubric ratings', 'Recurrence cases']) {
      const table = screen.getByRole('table', { name });
      const region = table.closest('[role="region"]');
      expect(region, name).not.toBeNull();
      expect(region.getAttribute('tabindex')).toBe('0');
      expect(region.getAttribute('aria-label')).toMatch(new RegExp(name));
      expect(classesOf(region)).toContain('overflow-x-auto');
    }
  });
});

// ---------------------------------------------------------------------------
// Design-system pieces (S18, A12, C17)

describe('ThresholdBand labels', () => {
  const BANDS = [
    { key: 'critical', minScore: 0 },
    { key: 'high', minScore: 65 },
    { key: 'medium', minScore: 75 },
    { key: 'meets_standard', minScore: 85 },
  ];

  // @spec UI-DS-PRIM-025, UI-DS-PRIM-021, UI-DS-PRIM-023
  it('writes each inner boundary under the bar at its place and names the bands left to right once', () => {
    const { container } = render(<ThresholdBand bands={BANDS} score={72} />);
    const boundaries = slots(container, 'threshold-band-boundary');
    expect(boundaries.map(text)).toEqual(['65', '75', '85%']);
    expect(boundaries.map((b) => b.style.left)).toEqual(['65%', '75%', '85%']);
    expect(slots(container, 'threshold-band-names').map(text)).toEqual(['Bands, left to right: Critical, High, Medium, Meets Standard']);
    const band = container.querySelector('[data-slot="threshold-band"]');
    expect(band.getAttribute('aria-label')).toContain('High 65 to 75');
    expect(band.querySelector('ul')).toBeNull();
  });
});

describe('the full SLA chip in a narrow card', () => {
  // The SLA fixtures' anchor attempt (a QA Lead review), read on Wednesday 12:00 New York, past its follow-up time.
  const FOLLOW_UP_NOW = '2026-10-07T16:00:00.000Z';
  const attempt = attemptView(buildOpenAttempt({ stageType: 'qa_lead_review' }), FOLLOW_UP_NOW, DIRECTORY);

  // @spec UI-DS-SLA-024
  it('caps the full text chip at its container width and lets its words wrap', () => {
    const { container } = render(
      <TooltipProvider>
        <SlaChip attempt={attempt} now={FOLLOW_UP_NOW} />
      </TooltipProvider>,
    );
    expect(text(container)).toContain('escalated to Program Director');
    const chip = container.querySelector('[data-slot="sla-chip"]');
    expect(classesOf(chip)).toContain('max-w-full');
    expect(classesOf(chip)).toContain('whitespace-normal');
    expect(classesOf(chip)).not.toContain('whitespace-nowrap');
  });

  // @spec UI-DS-SLA-024
  it('keeps the compact chip on one line', () => {
    const { container } = render(
      <TooltipProvider>
        <SlaChip attempt={attempt} now={FOLLOW_UP_NOW} compact />
      </TooltipProvider>,
    );
    expect(classesOf(container.querySelector('[data-slot="sla-chip"]'))).toContain('whitespace-nowrap');
  });
});

describe('small multiples', () => {
  // @spec UI-DS-CHART-037
  it('wraps panels in rows that grow to fill, so a short last row leaves no empty cell', () => {
    const series = ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, label: `Stage ${key}` }));
    const { container } = render(<ChartFrame name="Time to audit" subtitle="s" series={series} yDomain={[0, 40]} layout="small_multiples" renderChart={() => <div />} />);
    const panels = slots(container, 'chart-panel');
    expect(panels).toHaveLength(5);
    const grid = panels[0].parentElement;
    expect(classesOf(grid)).toContain('flex');
    expect(classesOf(grid)).toContain('flex-wrap');
    for (const panel of panels) {
      expect(classesOf(panel)).toContain('grow');
      expect(classesOf(panel)).toContain('basis-55');
    }
  });
});
