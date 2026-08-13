// The score trend chart of the Insights pages (sub-slice 3e, area E2): its
// line, axis, tooltip, band thresholds, program lines and small multiples,
// its empty state and gaps, its headline and subtitle, and the run-chart
// signals it displays (median line, shift brackets, crossings sentence).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Charts: chart grammar and the chart table row "Score trend"; Run-chart
// signals; Period basis and time zones), the RPT-CHART and RPT-SIGNAL specs,
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// ChartFrame) and decisions G22 and G25 of docs/research/slice3/decisions-3.md.
// Every figure the tests expect is computed through the real shared module
// (rpt-domain-fixtures.js valueOf, statistics.js runChartSignals) over
// records built with rpt-domain-fixtures.js; no figure is written by hand.
//
// Contract the tests fix where the designs leave the shape open (the same
// contract heads insights-charts.test.jsx):
//   - src/domain/metrics.js exports `chartFor(chartKey, request, snapshot,
//     actor, { now, timezone })`, the chart object the insights bundle
//     carries under `charts[chartKey]`. `request` is the page filter
//     `{ page, preset?, fromDate?, toDate?, programCodes? }` with `page`
//     `overview` or `me`; a Care Navigator trend is the same chart requested
//     with `page: 'care_navigator'` and `careNavigatorId`.
//   - Every chart object carries `key`, `name`, `headline` (null when
//     RPT-CHART-005 applies) and `subtitle`. A time-series chart object also
//     carries `rows`, one per bucket in bucket order, each with the bucket
//     `key`; a row is what Recharts receives as a data point and what the
//     chart's tooltip content receives as `payload[i].payload`.
//   - The score trend object carries `signals`: the runChartSignals result
//     over the bucket values ({ key, value } with value null for an empty
//     bucket, options { minPoints: 10, shiftLength: 6 }) while signals are
//     shown, and null otherwise.
//   - src/insights/charts/ScoreTrend.jsx exports `ScoreTrend({ chart })`,
//     drawn inside ChartFrame (heading level 2), and `ScoreTrendTooltip`,
//     the Recharts tooltip content.
//   - Drillable marks carry `data-drill-target`, the encodeDrillTarget query
//     of the records behind the mark (see insights-charts.test.jsx).
//
// Fixtures: the evaluation instant is AS_OF_ISO (Monday 2026-10-05 10:00 in
// New York). previous_quarter there is 2026-07-01 to 2026-09-30, fourteen
// ISO weeks keyed 2026-06-29 to 2026-09-28. Each week holds three counted
// evaluations encountered on its Wednesday with the same score, so a week's
// average is that score and no bucket is a small sample.
//
// Recharts sizes its charts through ResizeObserver, which jsdom lacks; the
// tests install a fixed 640 by 320 layout so the SVG marks render.
//
// Final location: tests/unit/insights/run-chart-display.test.jsx (Vitest
// project 'ui', jsdom). Test data only: every ID and MRN below is made up.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { chartFor } from '@/domain/metrics.js';
import { runChartSignals } from '@/domain/statistics.js';
import { ScoreTrend, ScoreTrendTooltip } from '@/insights/charts/ScoreTrend.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';

import {
  AS_OF_ISO,
  CN_A,
  CN_B,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  TIMEZONE,
  actorOf,
  rptConfigSnapshot,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  valueOf,
} from '../../helpers/server/rpt-domain-fixtures.js';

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

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Fixtures

const SIGNAL_OPTIONS = Object.freeze({ minPoints: 10, shiftLength: 6 });
const Q3 = Object.freeze({ preset: 'previous_quarter', fromDate: '2026-07-01', toDate: '2026-09-30' });
const Q3_MONDAYS = Object.freeze([
  '2026-06-29', '2026-07-06', '2026-07-13', '2026-07-20', '2026-07-27', '2026-08-03', '2026-08-10',
  '2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28',
]);
/** One Q2 week, so the previous_quarter comparison has data (three records, not a small sample). */
const Q2_MONDAY = '2026-06-15';

/** Seven weeks below the median, then seven above, ending at the latest week: two shifts of 7 and one crossing. */
const SHIFT_AT_END = Object.freeze([72, 70, 74, 71, 73, 69, 75, 86, 88, 85, 90, 87, 89, 91]);
/** A shift of six weeks above the median in the middle of the quarter, then four weeks below. */
const SHIFT_IN_MIDDLE = Object.freeze([70, 88, 71, 86, 90, 91, 92, 93, 94, 95, 72, 74, 83, 73]);
/** Six rising weeks and one extreme week, with no shift and enough crossings. */
const TREND_AND_OUTLIER = Object.freeze([78, 86, 77, 85, 76, 62, 66, 70, 74, 79, 84, 83, 100, 75]);

const DEFAULT_BANDS = rptConfigSnapshot().classificationBands;

let sequence = 0;

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function classify(score, bands) {
  return [...bands].sort((a, b) => b.minScore - a.minScore).find((band) => score >= band.minScore).key;
}

/** One counted evaluation encountered on the Wednesday of `monday`, scored `score`. */
function scoredEvaluation({ monday, score, programCode = PROGRAM_CODE, careNavigatorId = CN_A, bands = DEFAULT_BANDS }) {
  sequence += 1;
  const n = 7000 + sequence;
  const config = { ...rptConfigSnapshot({ programCode }), classificationBands: bands };
  const classification = classify(score, bands);
  const content = rptContent({ mrn: `TST-${n}-0001`, careNavigatorId, encounterLocal: `${addDays(monday, 2)}T10:30` });
  const version = rptVersion(1, {
    programCode,
    content,
    score,
    scoreClassification: classification,
    effectiveSeverity: classification,
    config,
    createdAtIso: `${addDays(monday, 3)}T15:00:00.000Z`,
  });
  return rptEvaluation({ id: `EV-${n}`, programCode, status: 'closed', versions: [version] });
}

/**
 * Three evaluations per week for each non-null score, on the given Mondays.
 * `bandsFor(index)` gives the classification bands of the week's versions.
 */
function weeklyEvaluations(scores, { mondays = Q3_MONDAYS, perWeek = 3, programCode, careNavigatorId, bandsFor } = {}) {
  return scores.flatMap((score, i) =>
    score == null
      ? []
      : Array.from({ length: perWeek }, () =>
          scoredEvaluation({ monday: mondays[i], score, programCode, careNavigatorId, bands: bandsFor ? bandsFor(i) : DEFAULT_BANDS }),
        ),
  );
}

/** A quarter of weekly scores for HAVEN, plus the Q2 week that gives the comparison its data. */
function quarterWorld(scores, options = {}) {
  const evaluations = [...weeklyEvaluations([80], { mondays: [Q2_MONDAY] }), ...weeklyEvaluations(scores, options)];
  return snapshotOf({ evaluations });
}

const admin = () => actorOf('admin');

/** The weekly quality.avg_score MetricValues of the quarter, computed through the real module. */
function weeklyFigures(snapshot, actor, { programCodes = [PROGRAM_CODE], filter, mondays = Q3_MONDAYS, period = Q3 } = {}) {
  return mondays.map((monday) => {
    const fromDate = monday < period.fromDate ? period.fromDate : monday;
    const sunday = addDays(monday, 6);
    const toDate = sunday > period.toDate ? period.toDate : sunday;
    return valueOf('quality.avg_score', snapshot, actor, { period: { preset: 'custom', fromDate, toDate }, programCodes, filter });
  });
}

function expectedSignals(figures, mondays = Q3_MONDAYS) {
  return runChartSignals(mondays.map((key, i) => ({ key, value: figures[i].value })), SIGNAL_OPTIONS);
}

function scoreTrendOf(snapshot, request, actor = admin()) {
  return chartFor('score_trend', { page: 'overview', ...request }, snapshot, actor, { now: AS_OF_ISO, timezone: TIMEZONE });
}

function renderTrend(chart) {
  const view = render(
    <HashRouterProvider>
      <ScoreTrend chart={chart} />
    </HashRouterProvider>,
  );
  return { ...view, figure: screen.getAllByRole('figure')[0] };
}

async function openDataTable(figure) {
  const user = userEvent.setup();
  await user.click(within(figure).getByText(/show data table/i));
  return within(figure).getByRole('table');
}

/** The body rows of a data table, in order. */
function bodyRows(table) {
  return [...table.querySelectorAll('tbody tr')];
}

function columnIndex(table, pattern) {
  return within(table).getAllByRole('columnheader').findIndex((header) => pattern.test(header.textContent));
}

function cellAt(row, index) {
  return [...row.querySelectorAll('th, td')][index];
}

// Recharts 3 draws an axis's tick labels in a z-index layer outside the
// axis group, classed recharts-<x|y>Axis-tick-labels; the tests read them there.
function tickTexts(axis) {
  return [...axis.querySelectorAll('.recharts-cartesian-axis-tick-value')].map((tick) => tick.textContent.trim());
}

function shiftLabel(shift) {
  return `Shift: ${shift.length} weeks ${shift.side} median`;
}

// ---------------------------------------------------------------------------
// The line, its axis and its tooltip

describe('score trend line', () => {
  // @spec RPT-CHART-014, RPT-CHART-047
  it('plots quality.avg_score per week as one line on a Y axis from 0 to 100%', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const figures = weeklyFigures(snapshot, admin());

    expect(chart.rows.map((row) => row.key)).toEqual(Q3_MONDAYS);
    const { figure } = renderTrend(chart);
    expect(figure.querySelectorAll('.recharts-line')).toHaveLength(1);
    const ticks = tickTexts(figure.querySelector('.recharts-yAxis-tick-labels'));
    expect(ticks[0]).toBe('0%');
    expect(ticks.at(-1)).toBe('100%');
    // The values plotted are the weekly averages of the shared module.
    expect(figures.map((figureValue) => figureValue.value)).toEqual(SHIFT_AT_END);
  });

  // @spec RPT-CHART-014
  it('shows n in the tooltip of a week', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const figures = weeklyFigures(snapshot, admin());
    const row = chart.rows.find((candidate) => candidate.key === Q3_MONDAYS[3]);

    render(<ScoreTrendTooltip active label={row.key} payload={[{ payload: row, value: figures[3].value, dataKey: 'value' }]} />);
    expect(document.body).toHaveTextContent(`n = ${figures[3].n}`);
  });

  // @spec RPT-CHART-006, RPT-CHART-014
  it('lists the exact weekly figures in its data table', async () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const figures = weeklyFigures(snapshot, admin());
    const { figure } = renderTrend(chart);

    const rows = bodyRows(await openDataTable(figure));
    expect(rows).toHaveLength(Q3_MONDAYS.length);
    rows.forEach((row, i) => expect(row).toHaveTextContent(figures[i].display));
  });
});

// ---------------------------------------------------------------------------
// Empty state and gaps

describe('score trend empty state and gaps', () => {
  // @spec RPT-CHART-012
  it('shows the empty state stating the count while fewer than 3 weeks have data', () => {
    // Two weeks of last_30_days hold evaluations; the other weeks are empty.
    const snapshot = snapshotOf({ evaluations: weeklyEvaluations([90, 84], { mondays: ['2026-09-14', '2026-09-21'] }) });
    const chart = scoreTrendOf(snapshot, { preset: 'last_30_days', programCodes: [PROGRAM_CODE] });
    const { figure } = renderTrend(chart);

    expect(figure).toHaveTextContent('Not enough data for a trend: 2 points in this period');
    expect(figure.querySelector('.recharts-line')).toBeNull();
  });

  // @spec RPT-CHART-013
  it('shows an empty week as a gap in the line and as no data in the table, never as zero', async () => {
    const scores = [...SHIFT_AT_END];
    scores[5] = null;
    const snapshot = quarterWorld(scores);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const figures = weeklyFigures(snapshot, admin());
    expect(figures[5].value).toBeNull();

    const gapRow = chart.rows.find((row) => row.key === Q3_MONDAYS[5]);
    expect(Object.values(gapRow).filter((value) => typeof value === 'number')).not.toContain(0);

    const { figure } = renderTrend(chart);
    const path = figure.querySelector('.recharts-line .recharts-line-curve');
    // The line restarts after the gap: two move-to commands, one per run of weeks.
    expect(path.getAttribute('d').match(/M/g)).toHaveLength(2);

    const rows = bodyRows(await openDataTable(figure));
    expect(rows[5]).toHaveTextContent(figures[5].display);
    expect(rows[5]).not.toHaveTextContent(/\b0(\.0)?\b/);
  });
});

// ---------------------------------------------------------------------------
// Band thresholds, program lines and small multiples

describe('score trend thresholds and programs', () => {
  // @spec RPT-CHART-015
  it('shows dashed band thresholds of each week counted versions while one program is selected, stepped where they change', async () => {
    const raised = DEFAULT_BANDS.map((band) => (band.key === 'meets_standard' ? { ...band, minScore: 88 } : band));
    const snapshot = quarterWorld(SHIFT_AT_END, { bandsFor: (i) => (i < 7 ? DEFAULT_BANDS : raised) });
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const { figure } = renderTrend(chart);

    expect(figure.querySelectorAll('[stroke-dasharray]').length).toBeGreaterThan(0);
    const table = await openDataTable(figure);
    const meets = columnIndex(table, /Meets Standard/);
    expect(meets).toBeGreaterThan(-1);
    const rows = bodyRows(table);
    rows.forEach((row, i) => expect(cellAt(row, meets)).toHaveTextContent(i < 7 ? '85' : '88'));
  });

  // The band labels sat on their own dashed lines at the left, struck through and covered by the first point (critique C5).
  // @spec RPT-CHART-045
  it('writes each band threshold label in the right margin beside its line, past every plotted point, over a surface halo', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const { figure } = renderTrend(chart);
    const svg = figure.querySelector('svg.recharts-surface');
    const right = Math.max(...[...svg.querySelectorAll('.recharts-cartesian-grid-horizontal line')].map((line) => Number(line.getAttribute('x2'))));
    expect(Number.isFinite(right), 'the plot area right edge').toBe(true);
    const labels = [...svg.querySelectorAll('text')].filter((t) => ['Meets Standard', 'Medium', 'High'].includes(t.textContent.trim()));
    expect(labels.length, 'one label per drawn band threshold').toBeGreaterThan(0);
    for (const t of labels) {
      expect(Number(t.getAttribute('x')), t.textContent).toBeGreaterThanOrEqual(right);
      expect(t.getAttribute('stroke'), `${t.textContent} halo`).toBe('var(--surface)');
      expect(t.getAttribute('paint-order')).toBe('stroke');
    }
    const median = [...svg.querySelectorAll('text')].find((t) => t.textContent.trim().startsWith('Median'));
    expect(median, 'the median label').toBeTruthy();
    expect(median.getAttribute('stroke'), 'median halo').toBe('var(--surface)');
    expect(median.getAttribute('paint-order')).toBe('stroke');
  });

  // @spec RPT-CHART-016, RPT-CHART-028, UI-DS-CHART-005
  it('draws one directly labelled line per program while two to four programs are selected, with no band thresholds', async () => {
    const snapshot = snapshotOf({
      evaluations: [
        ...weeklyEvaluations(SHIFT_AT_END),
        ...weeklyEvaluations(SHIFT_IN_MIDDLE, { programCode: OTHER_PROGRAM_CODE, careNavigatorId: CN_B }),
      ],
    });
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE] });
    const { figure } = renderTrend(chart);

    expect(figure.querySelectorAll('.recharts-line')).toHaveLength(2);
    expect(figure.querySelector('.recharts-legend-wrapper')).toBeNull();
    const plotText = figure.querySelector('svg.recharts-surface').textContent;
    expect(plotText).toContain(PROGRAM_CODE);
    expect(plotText).toContain(OTHER_PROGRAM_CODE);

    const table = await openDataTable(figure);
    expect(columnIndex(table, /Meets Standard/)).toBe(-1);
  });

  // @spec UI-DS-VIZ-006, RPT-CHART-007
  it('strokes each program line with the categorical palette in program-code order, never a classification fill', () => {
    const codes = [PROGRAM_CODE, OTHER_PROGRAM_CODE, 'PAVO'];
    const snapshot = snapshotOf({ evaluations: codes.flatMap((programCode) => weeklyEvaluations(SHIFT_AT_END, { programCode })) });
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: codes });
    const sorted = [...codes].sort();
    expect(chart.series.map((s) => s.label)).toEqual(sorted.map((code) => expect.stringContaining(code)));
    const { figure } = renderTrend(chart);
    const strokes = [...figure.querySelectorAll('.recharts-line-curve')].map((curve) => curve.getAttribute('stroke'));
    expect(strokes).toEqual(['var(--viz-cat-1)', 'var(--viz-cat-2)', 'var(--viz-cat-3)']);
    // Each line's points take its line's colour.
    const lines = [...figure.querySelectorAll('.recharts-line')];
    lines.forEach((line, i) => {
      for (const dot of line.querySelectorAll('circle')) expect(dot.getAttribute('stroke')).toBe(strokes[i]);
    });
    const classificationFills = /--viz-(meets|medium|high|critical)\b/;
    for (const element of figure.querySelectorAll('svg [stroke], svg [fill]')) {
      expect(`${element.getAttribute('stroke') ?? ''} ${element.getAttribute('fill') ?? ''}`).not.toMatch(classificationFills);
    }
  });

  // @spec RPT-CHART-016, RPT-CHART-029
  it('renders small multiples per program, in program code order on one shared axis, while more than four programs are selected', () => {
    const codes = ['RIGEL', PROGRAM_CODE, 'PAVO', OTHER_PROGRAM_CODE, 'ORION'];
    const snapshot = snapshotOf({ evaluations: codes.flatMap((programCode) => weeklyEvaluations(SHIFT_AT_END, { programCode })) });
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: codes });
    const { figure } = renderTrend(chart);

    const panelHeadings = within(figure).getAllByRole('heading', { level: 3 });
    expect(panelHeadings.map((heading) => heading.textContent.trim())).toEqual(
      [...codes].sort().map((code) => expect.stringContaining(code)),
    );
    const axes = [...figure.querySelectorAll('.recharts-yAxis-tick-labels')];
    expect(axes).toHaveLength(5);
    const first = tickTexts(axes[0]);
    expect(first[0]).toBe('0%');
    expect(first.at(-1)).toBe('100%');
    axes.forEach((axis) => expect(tickTexts(axis)).toEqual(first));
  });
});

// ---------------------------------------------------------------------------
// Headline and subtitle

describe('score trend headline and subtitle', () => {
  // @spec RPT-CHART-003
  it('titles the chart with the takeaway sentence built from the period figure and its comparison', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const request = { preset: 'last_30_days', programCodes: [PROGRAM_CODE] };
    const chart = scoreTrendOf(snapshot, request);
    const figureValue = valueOf('quality.avg_score', snapshot, admin(), { period: { preset: 'last_30_days' }, programCodes: [PROGRAM_CODE] });
    const { delta, suppressed } = figureValue.comparison;
    expect(suppressed).toBeNull();
    expect(delta).not.toBe(0);

    const direction = delta < 0 ? 'down' : 'up';
    const shown = figureValue.display.replace(/ \(n = \d+\)$/, '');
    expect(chart.headline.startsWith(`Average score ${shown}, ${direction} ${Math.abs(delta).toFixed(1)} points from the previous `)).toBe(true);
    renderTrend(chart);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(chart.headline);
  });

  // @spec RPT-CHART-003
  it('computes the same headline from the same data whatever the browser clock says', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const request = { preset: 'last_30_days', programCodes: [PROGRAM_CODE] };
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-03-01T12:00:00.000Z'));
    const later = scoreTrendOf(snapshot, request);
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'));
    const earlier = scoreTrendOf(snapshot, request);
    expect(later.headline).toBe(earlier.headline);
    expect(later.subtitle).toBe(earlier.subtitle);
  });

  // @spec RPT-CHART-004
  it('states the metric, its period basis, the resolved period and n in the subtitle', () => {
    const snapshot = quarterWorld(SHIFT_IN_MIDDLE);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const period = valueOf('quality.avg_score', snapshot, admin(), { period: { preset: 'previous_quarter' }, programCodes: [PROGRAM_CODE] });

    expect(chart.subtitle.startsWith(`Average score by week, by encounter date, Jul 1 to Sep 30, 2026, n = ${period.n}`)).toBe(true);
    const { figure } = renderTrend(chart);
    expect(figure).toHaveTextContent(`Average score by week, by encounter date, Jul 1 to Sep 30, 2026, n = ${period.n}`);
  });

  // @spec RPT-CHART-005
  it('falls back to the plain name and states no change while the comparison is suppressed', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    // An open-ended period suppresses the comparison (open_period).
    const chart = scoreTrendOf(snapshot, { preset: 'custom', fromDate: '2026-07-01', toDate: '', programCodes: [PROGRAM_CODE] });
    expect(chart.headline).toBeNull();
    renderTrend(chart);
    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading).toHaveTextContent(/^\s*Score trend\s*$/);
    expect(heading).not.toHaveTextContent(/\b(up|down)\b/);
  });

  // @spec RPT-CHART-005
  it('falls back to the plain name while the figure is null and while every week is a small sample', () => {
    const empty = scoreTrendOf(snapshotOf({ evaluations: [] }), { preset: 'last_30_days', programCodes: [PROGRAM_CODE] });
    expect(empty.headline).toBeNull();
    expect(empty.name).toBe('Score trend');

    // One evaluation per week: every bucket is a small sample, while the
    // period (n = 4) and its comparison (n = 3) are not.
    const thin = snapshotOf({
      evaluations: [
        ...weeklyEvaluations([80], { mondays: ['2026-08-10'], perWeek: 3 }),
        ...weeklyEvaluations([90, 84, 88, 86], { mondays: ['2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28'], perWeek: 1 }),
      ],
    });
    const thinPeriod = valueOf('quality.avg_score', thin, admin(), { period: { preset: 'last_30_days' }, programCodes: [PROGRAM_CODE] });
    expect(thinPeriod.smallSample).toBe(false);
    expect(thinPeriod.comparison.suppressed).toBeNull();
    const small = scoreTrendOf(thin, { preset: 'last_30_days', programCodes: [PROGRAM_CODE] });
    expect(small.headline).toBeNull();
    renderTrend(small);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^\s*Score trend\s*$/);
    expect(document.body).not.toHaveTextContent(/\b(up|down) \d/);
  });
});

// ---------------------------------------------------------------------------
// Run-chart signals

describe('run-chart signals on the score trend', () => {
  // @spec RPT-SIGNAL-007, DATA-BUILD-021
  it('shows the median line and the signals on the Overview score trend while exactly one program is selected', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const signals = expectedSignals(weeklyFigures(snapshot, admin()));
    expect(signals.status).not.toBe('insufficient_points');

    expect(chart.signals).toEqual(signals);
    const { figure } = renderTrend(chart);
    expect(figure.querySelector('svg.recharts-surface')).toHaveTextContent(/Median/);
    expect(figure).not.toHaveTextContent('Select one program to see run-chart signals');
  });

  // @spec RPT-SIGNAL-006
  it('shows the line, the median and "Signals need 10 or more weeks of data", with no shift or crossings, while fewer than 10 weeks have data', () => {
    // Six weeks with data, then eight empty weeks.
    const snapshot = quarterWorld([80, 84, 78, 86, 82, 79, null, null, null, null, null, null, null, null]);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const signals = expectedSignals(weeklyFigures(snapshot, admin()));
    expect(signals.status).toBe('insufficient_points');
    expect(signals.minCrossings).toBeNull();
    expect(chart.signals).toEqual(signals);
    expect(chart.signalNote).toBe('Signals need 10 or more weeks of data');

    const { figure } = renderTrend(chart);
    const surface = figure.querySelector('svg.recharts-surface');
    expect(surface.querySelector('.recharts-line-curve'), 'the weekly line').not.toBeNull();
    expect(surface).toHaveTextContent(`Median ${signals.median.toFixed(1)}`);
    expect(figure).toHaveTextContent('Signals need 10 or more weeks of data');
    expect(figure).not.toHaveTextContent(/Shift:/);
    expect(figure).not.toHaveTextContent(/median crossings/i);
  });

  // @spec RPT-SIGNAL-007
  it('states "Select one program to see run-chart signals" and draws no median while several programs are selected', () => {
    const snapshot = snapshotOf({
      evaluations: [...weeklyEvaluations(SHIFT_AT_END), ...weeklyEvaluations(SHIFT_AT_END, { programCode: OTHER_PROGRAM_CODE })],
    });
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE] });

    expect(chart.signals).toBeNull();
    const { figure } = renderTrend(chart);
    expect(figure).toHaveTextContent('Select one program to see run-chart signals');
    expect(figure.querySelector('svg.recharts-surface')).not.toHaveTextContent(/Median/);
    expect(figure).not.toHaveTextContent(/Shift:/);
  });

  // @spec RPT-SIGNAL-008
  it('shows no run-chart signal on a Care Navigator trend', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { page: 'care_navigator', careNavigatorId: CN_A, preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    // The same weeks carry two shifts at program level.
    expect(expectedSignals(weeklyFigures(snapshot, admin())).shifts.length).toBeGreaterThan(0);

    expect(chart.signals).toBeNull();
    const { figure } = renderTrend(chart);
    expect(figure).not.toHaveTextContent(/Median|Shift:|median crossings|Select one program/);
    expect(chart.subtitle).not.toMatch(/median crossings/i);
  });

  // @spec RPT-SIGNAL-009
  it('brackets and labels each shift on the chart', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const signals = expectedSignals(weeklyFigures(snapshot, admin()));
    expect(signals.shifts.length).toBeGreaterThan(0);

    const { figure } = renderTrend(chart);
    const plotText = figure.querySelector('svg.recharts-surface').textContent;
    for (const shift of signals.shifts) expect(plotText).toContain(shiftLabel(shift));
  });

  // @spec RPT-SIGNAL-009
  it('states a crossings signal and the expected minimum in the subtitle', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const signals = expectedSignals(weeklyFigures(snapshot, admin()));
    expect(signals.crossingsSignal).toBe(true);

    const sentence = `Fewer median crossings than expected: ${signals.crossings}, expected at least ${signals.minCrossings}`;
    expect(chart.subtitle).toContain(sentence);
    const { figure } = renderTrend(chart);
    expect(figure).toHaveTextContent(sentence);
  });

  // @spec RPT-SIGNAL-009
  it('states no crossings sentence while the crossings are as expected', () => {
    const snapshot = quarterWorld(SHIFT_IN_MIDDLE);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    expect(expectedSignals(weeklyFigures(snapshot, admin())).crossingsSignal).toBe(false);
    expect(chart.subtitle).not.toMatch(/median crossings/i);
  });

  // @spec RPT-SIGNAL-010
  it('reports a shift that ends at the latest week in the headline instead of the period delta', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const signals = expectedSignals(weeklyFigures(snapshot, admin()));
    const last = signals.shifts.at(-1);
    expect(last.toKey).toBe(Q3_MONDAYS.at(-1));
    // The comparison exists, so only the shift rule keeps the delta out.
    expect(valueOf('quality.avg_score', snapshot, admin(), { period: { preset: 'previous_quarter' }, programCodes: [PROGRAM_CODE] }).comparison.suppressed).toBeNull();

    expect(chart.headline).toContain(`${last.length} weeks ${last.side} median`);
    expect(chart.headline).not.toMatch(/from the previous/);
  });

  // @spec RPT-SIGNAL-010
  it('keeps the period delta in the headline when the shift ends before the latest week', () => {
    const snapshot = quarterWorld(SHIFT_IN_MIDDLE);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const signals = expectedSignals(weeklyFigures(snapshot, admin()));
    expect(signals.shifts).toHaveLength(1);
    expect(signals.shifts[0].toKey).not.toBe(Q3_MONDAYS.at(-1));

    expect(chart.headline).toMatch(/^Average score \d+\.\d%, (up|down) \d+\.\d points from the previous /);
    expect(chart.headline).not.toMatch(/Shift|median/);
    const { figure } = renderTrend(chart);
    expect(figure.querySelector('svg.recharts-surface')).toHaveTextContent(shiftLabel(signals.shifts[0]));
  });

  // @spec RPT-SIGNAL-011
  it('applies no trend rule and no astronomical-point rule', () => {
    const snapshot = quarterWorld(TREND_AND_OUTLIER);
    const chart = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    const signals = expectedSignals(weeklyFigures(snapshot, admin()));
    // Six rising weeks and one extreme week, but no shift and no crossings signal.
    expect(signals.shifts).toEqual([]);
    expect(signals.crossingsSignal).toBe(false);

    expect(Object.keys(chart.signals).sort()).toEqual(Object.keys(signals).sort());
    expect(JSON.stringify(chart)).not.toMatch(/astronomical|outlier|trendRule|trend_rule/i);
    expect(chart.headline).toMatch(/from the previous /);
    const { figure } = renderTrend(chart);
    expect(figure).not.toHaveTextContent(/Shift:|trend rule|astronomical|outlier|unusual point/i);
  });

  // @spec RPT-SIGNAL-007, RPT-SIGNAL-009
  it('updates the signals when the period changes from last_30_days to previous_quarter (decision G25)', () => {
    const snapshot = quarterWorld(SHIFT_AT_END);
    const month = scoreTrendOf(snapshot, { preset: 'last_30_days', programCodes: [PROGRAM_CODE] });
    expect(month.signals.status).toBe('insufficient_points');
    expect(month.signals.shifts).toEqual([]);
    const { figure, unmount } = renderTrend(month);
    expect(figure).not.toHaveTextContent(/Shift:/);
    unmount();

    const quarter = scoreTrendOf(snapshot, { preset: 'previous_quarter', programCodes: [PROGRAM_CODE] });
    expect(quarter.signals.shifts.length).toBeGreaterThan(0);
  });
});
