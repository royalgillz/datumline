// Month buckets on the score trend and the classification mix over time
// (reporting design, Charts: "names each time bucket by its grain"; Run-chart
// signals: "Not enough points"). A period over 26 weeks buckets by month
// (RPT-PERIOD-041); the charts then name each bucket by formatMonth ("Sep
// 2026") on the axis, in the tooltip, in a mark's title and in the data table
// under "Month", and the run-chart note counts months. Week buckets keep
// "Week of {date}". The charts come from the real chartFor over a synthetic
// world of evaluations, one month or week at a time. Test data only.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { chartFor } from '@/domain/metrics.js';
import { ClassificationMix, ClassificationMixTooltip } from '@/insights/charts/ClassificationMix.jsx';
import { ScoreTrend, ScoreTrendTooltip } from '@/insights/charts/ScoreTrend.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';

import { AS_OF_ISO, CN_A, PROGRAM_CODE, TIMEZONE, actorOf, rptConfigSnapshot, rptContent, rptEvaluation, rptVersion, snapshotOf } from '../../helpers/server/rpt-domain-fixtures.js';

const BOX = Object.freeze({ width: 900, height: 320, top: 0, left: 0, right: 900, bottom: 320, x: 0, y: 0 });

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

/** Jan 1 to Sep 30, 2026: 273 days, so the charts bucket by month. */
const YEAR_TO_SEP = Object.freeze({ preset: 'custom', fromDate: '2026-01-01', toDate: '2026-09-30' });
/** Aug 3 to Sep 27, 2026: eight whole ISO weeks. */
const EIGHT_WEEKS = Object.freeze({ preset: 'custom', fromDate: '2026-08-03', toDate: '2026-09-27' });
const MONTHS = Object.freeze(['Jan 2026', 'Feb 2026', 'Mar 2026', 'Apr 2026', 'May 2026', 'Jun 2026', 'Jul 2026', 'Aug 2026', 'Sep 2026']);
const MONTH_NAME = /^[A-Z][a-z]{2} \d{4}\*?$/;
const SHORT_DATE = /^[A-Z][a-z]{2} \d{1,2}\*?$/;
const BANDS = rptConfigSnapshot().classificationBands;

let sequence = 0;

function classify(score) {
  return [...BANDS].sort((a, b) => b.minScore - a.minScore).find((band) => score >= band.minScore).key;
}

/** One counted evaluation encountered at 10:30 on `dateKey`, scored `score`. */
function scored(dateKey, score) {
  sequence += 1;
  const n = 8100 + sequence;
  const classification = classify(score);
  const content = rptContent({ mrn: `TST-${n}-0001`, careNavigatorId: CN_A, encounterLocal: `${dateKey}T10:30` });
  const version = rptVersion(1, {
    programCode: PROGRAM_CODE,
    content,
    score,
    scoreClassification: classification,
    effectiveSeverity: classification,
    config: rptConfigSnapshot({ programCode: PROGRAM_CODE }),
    createdAtIso: `${dateKey}T18:00:00.000Z`,
  });
  return rptEvaluation({ id: `EV-${n}`, programCode: PROGRAM_CODE, status: 'closed', versions: [version] });
}

/** Three evaluations on the 15th of each month from January to September. */
function monthlyWorld() {
  const scores = [70, 92, 78, 84, 66, 88, 75, 90, 81];
  return snapshotOf({ evaluations: scores.flatMap((score, i) => [0, 1, 2].map(() => scored(`2026-${String(i + 1).padStart(2, '0')}-15`, score))) });
}

/** Three evaluations on the Wednesday of each of the eight weeks. */
function weeklyWorld() {
  const wednesdays = ['2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26', '2026-09-02', '2026-09-09', '2026-09-16', '2026-09-23'];
  const scores = [72, 88, 79, 91, 68, 85, 77, 83];
  return snapshotOf({ evaluations: wednesdays.flatMap((day, i) => [0, 1, 2].map(() => scored(day, scores[i]))) });
}

const chartOf = (key, snapshot, period, page = 'overview') =>
  chartFor(key, { page, ...period, programCodes: [PROGRAM_CODE] }, snapshot, actorOf('admin'), { now: AS_OF_ISO, timezone: TIMEZONE });

function renderChart(Chart, chart) {
  render(
    <HashRouterProvider>
      <Chart chart={chart} />
    </HashRouterProvider>,
  );
  return screen.getAllByRole('figure')[0];
}

const xTicks = (figure) => [...figure.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((tick) => ([...tick.querySelectorAll('tspan')].map((t) => t.textContent.trim()).join(' ') || tick.textContent).trim());
const markTitles = (figure) => [...figure.querySelectorAll('[data-drill-target] > title')].map((title) => title.textContent);

async function openTable(figure) {
  await userEvent.setup().click(within(figure).getByRole('button', { name: 'Show data table' }));
  const table = within(figure).getByRole('table');
  return {
    table,
    head: within(table).getAllByRole('columnheader').map((cell) => cell.textContent.trim()),
    groups: [...table.querySelectorAll('tbody tr')].map((row) => row.querySelector('th, td').textContent.trim()),
  };
}

function tooltipText(Tooltip, row, props = {}) {
  const view = render(<Tooltip active label={row.key} payload={[{ payload: row, dataKey: 'value', name: 'value' }]} {...props} />);
  const text = view.container.textContent;
  view.unmount();
  return text;
}

describe('score trend over month buckets', () => {
  // @spec RPT-CHART-070
  it('names each month "Jan 2026" to "Sep 2026" on the axis, in the mark titles and in the data table under "Month"', async () => {
    const chart = chartOf('score_trend', monthlyWorld(), YEAR_TO_SEP);
    expect(chart.bucket).toBe('month');
    const figure = renderChart(ScoreTrend, chart);

    const ticks = xTicks(figure);
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) expect(tick).toMatch(MONTH_NAME);

    const titles = markTitles(figure);
    expect(titles).toHaveLength(9);
    titles.forEach((title, i) => expect(title.startsWith(`${MONTHS[i]}: `), title).toBe(true));

    const { head, groups, table } = await openTable(figure);
    expect(head[0]).toBe('Month');
    expect(groups).toEqual(MONTHS);
    expect(table.querySelector('caption')?.textContent).toMatch(/per month$/);
    expect(figure.textContent).not.toMatch(/week/i);
  });

  // @spec RPT-CHART-070
  it('heads the tooltip with the month name', () => {
    const chart = chartOf('score_trend', monthlyWorld(), YEAR_TO_SEP);
    const row = chart.rows.find((r) => r.key === '2026-09');
    const text = tooltipText(ScoreTrendTooltip, row, { series: chart.series, bucket: chart.bucket });
    expect(text.startsWith('Sep 2026')).toBe(true);
    expect(text).not.toMatch(/Week of/);
  });

  // @spec RPT-SIGNAL-006, RPT-CHART-070
  it('counts months in the run-chart note below 10 buckets', () => {
    const chart = chartOf('score_trend', monthlyWorld(), YEAR_TO_SEP);
    expect(chart.signalNote).toBe('Signals need 10 or more months of data');
  });
});

describe('classification mix over month buckets', () => {
  // @spec RPT-CHART-070
  it('names each month on the axis, in the segment titles, in the tooltip and in the data table under "Month"', async () => {
    const chart = chartOf('classification_mix', monthlyWorld(), YEAR_TO_SEP);
    expect(chart.bucket).toBe('month');
    const figure = renderChart(ClassificationMix, chart);

    const ticks = xTicks(figure);
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) expect(tick).toMatch(MONTH_NAME);
    for (const title of markTitles(figure)) expect(title).toMatch(/^(Critical|High|Medium|Meets Standard), [A-Z][a-z]{2} 2026: /);

    const { head, groups, table } = await openTable(figure);
    expect(head[0]).toBe('Month');
    expect(groups).toEqual(MONTHS);
    expect(table.querySelector('caption')?.textContent).toMatch(/per month$/);
    expect(figure.textContent).not.toMatch(/week/i);

    const row = chart.rows.find((r) => r.key === '2026-09');
    const text = tooltipText(ClassificationMixTooltip, row, { bucket: chart.bucket });
    expect(text.startsWith('Sep 2026')).toBe(true);
  });
});

describe('week buckets keep the week names', () => {
  // @spec RPT-CHART-071
  it('names each week "Week of {date}" in the tooltip, by its short date on the axis and under "Week of" in the data table', async () => {
    const chart = chartOf('score_trend', weeklyWorld(), EIGHT_WEEKS);
    expect(chart.bucket).toBe('week');
    const figure = renderChart(ScoreTrend, chart);

    const ticks = xTicks(figure);
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) expect(tick).toMatch(SHORT_DATE);
    expect(markTitles(figure)[0]).toMatch(/^Week of Aug 3, 2026: /);

    const { head, groups } = await openTable(figure);
    expect(head[0]).toBe('Week of');
    expect(groups[0]).toBe('Aug 3, 2026');

    const text = tooltipText(ScoreTrendTooltip, chart.rows[0], { series: chart.series, bucket: chart.bucket });
    expect(text.startsWith('Week of Aug 3, 2026')).toBe(true);
    expect(chart.signalNote).toBe('Signals need 10 or more weeks of data');
  });

  // @spec RPT-CHART-071
  it('names each week of the classification mix the same way: tooltip, axis tick and the "Week of" column', async () => {
    const chart = chartOf('classification_mix', weeklyWorld(), EIGHT_WEEKS);
    expect(chart.bucket).toBe('week');
    const figure = renderChart(ClassificationMix, chart);

    const ticks = xTicks(figure);
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) expect(tick).toMatch(SHORT_DATE);

    const { head, groups } = await openTable(figure);
    expect(head[0]).toBe('Week of');
    expect(groups[0]).toBe('Aug 3, 2026');

    const text = tooltipText(ClassificationMixTooltip, chart.rows[0], { bucket: chart.bucket });
    expect(text.startsWith('Week of Aug 3, 2026')).toBe(true);
  });
});
