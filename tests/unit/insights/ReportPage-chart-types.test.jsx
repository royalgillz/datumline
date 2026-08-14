// The report page renders a run by its chart type and offers Export CSV for
// the run (sub-slice 11b, area B6; decisions G277 and G269 in
// docs/research/slice11/decisions-11.md).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md,
// Report screens: "Rendering by chartType: table as a DataTable (one row per
// group, a totals row ...); metric_cards as the run's summary sentence above one
// Insights tile per total, each with its own comparison line; classification_bar as the ClassificationMix rows;
// bar as horizontal bars with BarValueLabel; line as a ChartFrame line with
// LineEndLabel" and "Export CSV (QA Lead, Operational Lead, Program Director,
// Administrator) exports the run through UI-WORK's ExportCsvButton with kind
// report and the run's { definitionId, publishedVersion }".
//
// DOM contract: the page is in main#main-content; a metric card or chart
// root carries data-metric-key; the classification rows are a list with
// data-slot="classification-rows"; every chart is a figure in a ChartFrame
// with its "Show data table" toggle; BarValueLabel and LineEndLabel write
// SVG text.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and
// ID is fictional.

import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, reply } from '../../helpers/server/boot-fake-api.js';
import { exportResponse, stubBlobUrls } from '../../helpers/ui/export-fixtures.js';
import { decodeDrillTarget, metricValue } from '../../../src/domain/metrics.js';
import { closeReportBoot, definitionFixture, FIND, metricValueFixture, reportBoot, reportResultFixture, reportRunBody, RUN_PATH } from '../../helpers/ui/report-fixtures.js';
import { START_ISO, textOf } from '../../helpers/ui/work-item-fixtures.js';

const EXPORT_PATH = '/api/exports/report';
const EXPORT_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const metric = (key, params = {}) => ({ key, params });

beforeAll(async () => {
  installResizeObserverStub();
  await import('../../../src/app/App.jsx');
}, 60000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeReportBoot();
  resetBrowserState();
});

const main = () => document.getElementById('main-content');

/** The report of a one-version definition with `content`, opened by `role`, its run answered from the fixture. */
async function openReport({ role = 'qa_lead', n, content, responses = {} }) {
  const audience = role === 'administrator' ? 'qa_lead' : role;
  const definition = definitionFixture({ n, status: 'published', versions: 1, content: { audience, ...content } });
  const run = reply(
    200,
    reportRunBody(reportResultFixture({ groupBy: content.groupBy, chartType: content.chartType, metrics: content.metrics.map((m) => m.key), definitionId: definition.id, publishedVersion: 1 })),
  );
  const app = await reportBoot({ role, hash: `#/reports/${definition.id}`, definitions: [definition], responses: { [`POST ${RUN_PATH}`]: run, ...responses } });
  return { app, definition };
}

/** Like openReport, with the result's rows given (`rows`) and the result returned. */
async function openReportRun({ role = 'qa_lead', n, content, rows }) {
  const audience = role === 'administrator' ? 'qa_lead' : role;
  const definition = definitionFixture({ n, status: 'published', versions: 1, content: { audience, ...content } });
  const result = reportResultFixture({ groupBy: content.groupBy, chartType: content.chartType, metrics: content.metrics.map((m) => m.key), rows, definitionId: definition.id, publishedVersion: 1 });
  const app = await reportBoot({ role, hash: `#/reports/${definition.id}`, definitions: [definition], responses: { [`POST ${RUN_PATH}`]: reply(200, reportRunBody(result)) } });
  return { app, definition, result };
}

/** A drill query decoded, with publishedVersion as a number. */
function drillOf(query) {
  const { target, errors } = decodeDrillTarget(query);
  return { errors, target: target ? { ...target, publishedVersion: target.publishedVersion === undefined ? undefined : Number(target.publishedVersion) } : target };
}

describe('rendering by chart type', () => {
  // @spec RPT-SCREEN-011
  it('renders a table report as a DataTable with one row per group and a totals row', async () => {
    await openReport({ n: 71, content: { name: 'Evaluations by program', groupBy: 'program', chartType: 'table', metrics: [metric('quality.evaluations')] } });
    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    const rows = [...main().querySelectorAll('table tbody tr')].map(textOf);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Harbor');
    expect(rows[1]).toContain('Haven');
    expect(rows[2]).toMatch(/^Total/);
    expect(main().querySelector('[data-slot="data-table"]')).not.toBeNull();
  });

  // @spec RPT-SCREEN-011
  it('renders metric cards, one per total, with no delta while the totals carry no comparison', async () => {
    const keys = ['quality.evaluations', 'quality.meets_rate', 'quality.avg_score'];
    await openReport({ n: 72, content: { name: 'Scorecard', groupBy: 'none', chartType: 'metric_cards', metrics: keys.map((key) => metric(key)) } });
    await waitFor(() => expect(main().querySelectorAll('[data-metric-key]')).toHaveLength(3), FIND);
    expect([...main().querySelectorAll('[data-metric-key]')].map((el) => el.getAttribute('data-metric-key'))).toEqual(keys);
    for (const card of main().querySelectorAll('[data-metric-key]')) {
      expect(card.querySelector('[data-slot="metric-card"]')).not.toBeNull();
      expect(textOf(card)).not.toMatch(/previous period|\bup\b|\bdown\b|No change|Compared with/i);
    }
    expect(main().querySelector('table')).toBeNull();
  });

  // @spec RPT-SCREEN-011
  it('renders a classification bar report as one classification mix row per group, each class named with its count', async () => {
    await openReport({ n: 73, content: { name: 'Mix by program', groupBy: 'program', chartType: 'classification_bar', metrics: [metric('quality.classification_mix')] } });
    await waitFor(() => expect(main().querySelector('[data-slot="classification-rows"]')).not.toBeNull(), FIND);
    const rows = [...main().querySelectorAll('[data-slot="classification-rows"] > li')].map(textOf);
    expect(rows).toHaveLength(2);
    // The fixture's split: Meets Standard 6 + row index, Medium 3, High 2, Critical 1.
    expect(rows[0]).toContain('Harbor');
    expect(rows[0]).toContain('Meets Standard 6 · Medium 3 · High 2 · Critical 1');
    expect(rows[1]).toContain('Meets Standard 7');
  });

  describe('charts', () => {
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
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(BOX.width);
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(BOX.height);
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(BOX.width);
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(BOX.height);
    });
    afterAll(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    // @spec RPT-SCREEN-011
    it('renders a bar report as horizontal bars, each value written beside its bar, in a chart with its data table', async () => {
      await openReport({ n: 74, content: { name: 'Bars by program', groupBy: 'program', chartType: 'bar', metrics: [metric('quality.evaluations')] } });
      await waitFor(() => expect(within(main()).queryAllByRole('figure')).toHaveLength(1), FIND);
      const figure = within(main()).getByRole('figure');
      await waitFor(() => expect(figure.querySelectorAll('.recharts-bar-rectangle').length).toBe(2), FIND);
      const values = [...figure.querySelectorAll('svg text')].map(textOf);
      // The fixture's counts: Harbor 10, Haven 12.
      expect(values).toEqual(expect.arrayContaining(['10', '12']));
      expect(within(figure).getByRole('button', { name: /show data table/i })).toBeInTheDocument();
    });

    // @spec RPT-SCREEN-011
    it('renders a line report as a line in a ChartFrame with its end label', async () => {
      await openReport({ n: 75, content: { name: 'Weekly average', groupBy: 'week', chartType: 'line', metrics: [metric('quality.avg_score')] } });
      await waitFor(() => expect(within(main()).queryAllByRole('figure')).toHaveLength(1), FIND);
      const figure = within(main()).getByRole('figure');
      await waitFor(() => expect(figure.querySelector('.recharts-line')).not.toBeNull(), FIND);
      await waitFor(() => expect(figure.querySelector('[data-slot="line-end-labels"]')).not.toBeNull(), FIND);
      expect(textOf(figure.querySelector('[data-slot="line-end-labels"]'))).toContain('Average score');
      expect(within(figure).getByRole('button', { name: /show data table/i })).toBeInTheDocument();
    });

    // @spec RPT-DRILL-024
    it.each([
      ['bar', 'program', 'quality.evaluations', ['HARBOR', 'HAVEN']],
      ['line', 'week', 'quality.avg_score', null],
    ])('drills each %s mark and its data-table cell to the report cell of its group', async (chartType, groupBy, key, groupKeys) => {
      const { definition, result } = await openReportRun({ n: chartType === 'bar' ? 78 : 79, content: { name: `Drill ${chartType}`, groupBy, chartType, metrics: [metric(key)] } });
      const expectedKeys = groupKeys ?? result.rows.filter((row) => row.metrics[0].value !== null).map((row) => row.groupKey);
      const figure = await within(main()).findByRole('figure', {}, FIND);
      await waitFor(() => expect(figure.querySelectorAll('svg [data-drill-target]').length).toBe(expectedKeys.length), FIND);
      const marks = [...figure.querySelectorAll('svg [data-drill-target]')].map((mark) => drillOf(mark.getAttribute('data-drill-target')));
      for (const mark of marks) {
        expect(mark.errors).toEqual({});
        expect(mark.target).toMatchObject({ key, definitionId: definition.id, publishedVersion: 1 });
      }
      expect(marks.map((mark) => mark.target.groupKey).sort()).toEqual([...expectedKeys].sort());

      // A click on a mark opens its drill.
      fireEvent.click(figure.querySelector('svg [data-drill-target]'));
      await waitFor(() => expect(window.location.hash).toMatch(/^#\/insights\/drill\?/), FIND);
      expect(drillOf(window.location.hash.split('?')[1]).target).toMatchObject({ key, definitionId: definition.id, publishedVersion: 1 });
    });

    // @spec RPT-PERIOD-002
    it.each(['bar', 'line'])('states the period basis in the %s chart subtitle', async (chartType) => {
      await openReportRun({ n: chartType === 'bar' ? 80 : 81, content: { name: `Basis ${chartType}`, groupBy: chartType === 'bar' ? 'program' : 'week', chartType, metrics: [metric('quality.evaluations')] } });
      const figure = await within(main()).findByRole('figure', {}, FIND);
      const subtitle = document.getElementById(figure.getAttribute('aria-describedby'));
      expect(textOf(subtitle)).toContain('by encounter date');
    });

    // @spec RPT-VALUE-020
    it('marks a small-sample figure "Small sample" in the bar chart data table', async () => {
      const rows = [
        { groupKey: 'HARBOR', groupLabel: 'Harbor', metrics: [metricValueFixture({ key: 'quality.avg_score', value: 81.2, n: 2, smallSample: true })] },
        { groupKey: 'HAVEN', groupLabel: 'Haven', metrics: [metricValueFixture({ key: 'quality.avg_score', value: 84.1, n: 30 })] },
      ];
      await openReportRun({ n: 82, content: { name: 'Small bars', groupBy: 'program', chartType: 'bar', metrics: [metric('quality.avg_score')] }, rows });
      const figure = await within(main()).findByRole('figure', {}, FIND);
      fireEvent.click(within(figure).getByRole('button', { name: /show data table/i }));
      const table = await within(figure).findByRole('table', {}, FIND);
      const rowText = (name) => textOf([...table.querySelectorAll('tbody tr')].find((tr) => textOf(tr).includes(name)));
      expect(rowText('Harbor')).toContain('81.2');
      expect(rowText('Harbor')).toContain('Small sample');
      expect(rowText('Haven')).not.toContain('Small sample');
    });
  });
});

describe('report cards and classification rows', () => {
  // @spec RPT-PERIOD-002, RPT-VALUE-020
  it('states the period basis on each metric card and marks a small-sample card "Small sample"', async () => {
    const rows = [
      {
        groupKey: null,
        groupLabel: 'All programs',
        metrics: [metricValueFixture({ key: 'quality.evaluations', value: 12 }), metricValueFixture({ key: 'quality.avg_score', value: 91.5, n: 2, smallSample: true })],
      },
    ];
    await openReportRun({ n: 83, content: { name: 'Cards', groupBy: 'none', chartType: 'metric_cards', metrics: [metric('quality.evaluations'), metric('quality.avg_score')] }, rows });
    await waitFor(() => expect(main().querySelectorAll('[data-metric-key]')).toHaveLength(2), FIND);
    const card = (key) => textOf(main().querySelector(`[data-metric-key="${key}"]`));
    expect(card('quality.evaluations')).toContain('by encounter date');
    expect(card('quality.evaluations')).not.toContain('Small sample');
    expect(card('quality.avg_score')).toContain('91.5');
    expect(card('quality.avg_score')).toContain('Small sample');
  });

  // @spec RPT-SCREEN-033
  it('shows the run summary above tiles that fill the row, each with the previous-period line of its own comparison', async () => {
    const comparison = { previousValue: 19, delta: -3, previousN: 19, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed: null };
    const rows = [{ groupKey: null, groupLabel: 'All programs', metrics: [{ ...metricValueFixture({ key: 'quality.evaluations', value: 16 }), comparison }, metricValueFixture({ key: 'quality.avg_score', value: 81.5, n: 12 })] }];
    const content = { audience: 'qa_lead', name: 'Cards', groupBy: 'none', chartType: 'metric_cards', metrics: [metric('quality.evaluations'), metric('quality.avg_score')] };
    const definition = definitionFixture({ n: 86, status: 'published', versions: 1, content });
    const summary = 'Last 30 days: Validated evaluations 16, down 3; Average score 81.5%.';
    const result = { ...reportResultFixture({ groupBy: 'none', chartType: 'metric_cards', metrics: ['quality.evaluations', 'quality.avg_score'], rows, definitionId: definition.id, publishedVersion: 1 }), summary };
    await reportBoot({ role: 'qa_lead', hash: `#/reports/${definition.id}`, definitions: [definition], responses: { [`POST ${RUN_PATH}`]: reply(200, reportRunBody(result)) } });
    await waitFor(() => expect(main().querySelectorAll('[data-metric-key]')).toHaveLength(2), FIND);
    const sentence = main().querySelector('[data-slot="report-summary"]');
    expect(textOf(sentence)).toBe(summary);
    expect(sentence.compareDocumentPosition(main().querySelector('[data-metric-key]')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const card = (key) => main().querySelector(`[data-metric-key="${key}"]`);
    expect(textOf(card('quality.evaluations'))).toMatch(/down 3 from the previous \w+/);
    expect(textOf(card('quality.avg_score'))).not.toMatch(/previous period/);
    // The tiles fill the row: the grid fits its columns to the tiles instead of leaving empty tracks.
    expect(card('quality.evaluations').parentElement.className).toContain('auto-fit');
    const { target } = drillOf(card('quality.evaluations').querySelector('a').getAttribute('href').split('?')[1]);
    expect(target).toMatchObject({ key: 'quality.evaluations', definitionId: definition.id, publishedVersion: 1 });
  });

  // @spec RPT-DRILL-024
  it('links each classification row to the drill of its group', async () => {
    const { definition } = await openReportRun({ n: 84, content: { name: 'Mix drill', groupBy: 'program', chartType: 'classification_bar', metrics: [metric('quality.classification_mix')] } });
    await waitFor(() => expect(main().querySelector('[data-slot="classification-rows"]')).not.toBeNull(), FIND);
    const links = [...main().querySelectorAll('[data-slot="classification-rows"] > li a')];
    expect(links.map(textOf)).toEqual(['Harbor', 'Haven']);
    for (const [i, link] of links.entries()) {
      const { target, errors } = drillOf(link.getAttribute('href').split('?')[1]);
      expect(errors).toEqual({});
      expect(target).toMatchObject({ key: 'quality.classification_mix', definitionId: definition.id, publishedVersion: 1, groupKey: ['HARBOR', 'HAVEN'][i] });
    }
  });

  // The rate comes from the production metricValue, so the "(x of y)" is the shared module's, not a fixture's.
  // @spec SLA-RATE-003
  it('shows each SLA compliance rate in a report cell as its percentage with "(x of y)"', async () => {
    const rate = (key, numerator, denominator) => ({
      ...metricValue({ key, unit: 'rate', numerator, denominator, basis: { periodBasis: 'attempt_date', fromDate: '2026-09-09', toDate: '2026-10-08' }, asOfIso: START_ISO }),
    });
    const keys = ['sla.finalized_compliance', 'sla.compliance_incl_open'];
    const rows = [{ groupKey: 'HAVEN', groupLabel: 'Haven', metrics: [rate(keys[0], 29, 29), rate(keys[1], 29, 36)] }];
    await openReportRun({ n: 85, content: { name: 'SLA rates', groupBy: 'program', chartType: 'table', metrics: keys.map((key) => metric(key)) }, rows });
    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    const haven = textOf([...main().querySelectorAll('table tbody tr')].find((tr) => textOf(tr).includes('Haven')));
    const withCounts = (numerator, denominator) => `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})`;
    expect(haven.replace(/\s+/g, ' ')).toContain(withCounts(29, 29));
    expect(haven.replace(/\s+/g, ' ')).toContain(withCounts(29, 36));
  });
});

describe('chart skeletons at the size of their charts', () => {
  // @spec RPT-VIEW-001
  it.each([
    ['line', 'week', 'quality.avg_score'],
    ['bar', 'none', 'quality.evaluations'],
  ])('holds the %s chart frame, its name, plot height and table control while the run is pending', async (chartType, groupBy, key) => {
    const gate = deferred();
    const content = { name: `Skeleton ${chartType}`, groupBy, chartType, metrics: [metric(key)] };
    const { definition } = await openReport({ n: chartType === 'line' ? 76 : 77, content, responses: { [`POST ${RUN_PATH}`]: gate } });
    const skeleton = await waitFor(() => {
      const found = main().querySelector('[data-slot="chart-skeleton"]');
      expect(found).not.toBeNull();
      return found;
    }, FIND);
    expect(skeleton.closest('[aria-busy="true"]')).not.toBeNull();
    const plotHeight = (root) => [...root.querySelectorAll('[style]')].map((el) => el.style.height).find((h) => h && h !== '100%');
    const skeletonPlot = plotHeight(skeleton);
    expect(skeletonPlot).toMatch(/^\d+px$/);
    expect(main().querySelector('[data-metric-key]')).toBeNull();

    await act(async () => {
      gate.release(
        reply(200, reportRunBody(reportResultFixture({ groupBy, chartType, metrics: [key], definitionId: definition.id, publishedVersion: 1 }))),
      );
    });
    const figure = await within(main()).findByRole('figure', {}, FIND);
    expect(plotHeight(figure), 'the drawn plot has the skeleton height').toBe(skeletonPlot);
    expect(textOf(figure)).toContain(textOf(skeleton.querySelector('.text-h2')));
  });
});

describe('Export CSV on the report page', () => {
  let blobs;
  beforeEach(() => {
    blobs = stubBlobUrls();
  });
  afterEach(() => {
    blobs.restore();
  });

  // @spec RPT-SCREEN-012
  it.each(EXPORT_ROLES)('offers %s "Export CSV" and sends kind report with the run\'s definitionId and publishedVersion', async (role) => {
    const { app, definition } = await openReport({
      role,
      n: 76,
      content: { name: 'Exported by program', groupBy: 'program', chartType: 'table', metrics: [metric('quality.evaluations')] },
      responses: { [`POST ${EXPORT_PATH}`]: reply(200, exportResponse({ rowCount: 3 })) },
    });
    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    const buttons = within(main()).getAllByRole('button', { name: 'Export CSV' });
    expect(buttons).toHaveLength(1);
    await app.user.click(buttons[0]);
    const dialog = await waitFor(() => within(document.body).getByRole('dialog'), FIND);
    expect(app.requests('POST', EXPORT_PATH), 'nothing is sent before the confirmation').toHaveLength(0);
    await app.user.click(within(dialog).getByRole('button', { name: /^(confirm|export)\b(?! csv)/i }));
    await waitFor(() => expect(app.requests('POST', EXPORT_PATH)).toHaveLength(1), FIND);
    expect(app.requests('POST', EXPORT_PATH)[0].body).toMatchObject({ definitionId: definition.id, publishedVersion: 1 });
  }, 30000);
});
