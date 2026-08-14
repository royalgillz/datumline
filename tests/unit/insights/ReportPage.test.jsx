// App-level tests for the report page, src/insights/ReportPage.jsx registered
// for #/reports/:id (sub-slice 11b, area B6): the version banner and the
// version selector, the period basis of each column, the resolved period in
// words, the metric labels a report column carries, the small-sample marker,
// the drill link of every report cell and metric card, and the on-screen
// re-sort of a report table.
//
// //
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Visibility and running, Report result; Builder
// metrics: "Each column of a report result carries its basis.periodBasis,
// and the view and export label it"; Period basis and time zones; The
// MetricValue contract; Drill-target encoding), the reporting specs named on
// each test, and docs/research/slice11/decisions-11.md (G259 report-cell
// drill target with definitionId, publishedVersion and groupKey; G260
// top-level `period` in the report result; G261 a run without
// publishedVersion runs the latest version visible to the caller; G277 the
// report page by chartType with a version selector; G278 the `version` query
// of the report route; G279 the definition handed to useRouteRecord).
//
// DOM contract the tests rely on (G277 leaves these open):
//   - the page is in main#main-content; its h1 and the document title hold
//     the shown version's name;
//   - a `table` report is one table whose thead `th` per metric holds the
//     metric's catalog label and its period basis label ("by encounter
//     date"), and whose body rows each hold their group label; a figure cell
//     is the cell of that row under that header;
//   - a `metric_cards` report shows one card per metric, its root carrying
//     data-metric-key="<catalog key>" (as the Insights tiles do);
//   - a drillable figure holds a link to #/insights/drill?<drill target>;
//   - the version selector is a control with role combobox named /version/i
//     (a native select or the Select primitive), its options named
//     "Version <n>" first; choosing one moves the route to ?version=<n>;
//   - the version banner is one role status or alert element in main.
//
// Not covered here: view states and warnings (ReportPage-states.test.jsx),
// refetching (report-view-refresh.test.jsx), the Export CSV control (area B2
// and the B14 flows), painted sizes (B14 e2e).
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and
// ID is fictional.

import { cleanup, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { decodeDrillTarget, METRICS } from '../../../src/domain/metrics.js';
import { formatPeriod } from '../../../src/domain/format.js';
import { PERIOD_PRESET_LABELS } from '../../../src/ui/labels.js';
import { installPrimitiveDomShims } from '../helpers/primitives-part1.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  closeReportBoot,
  definitionFixture,
  FIND,
  metricValueFixture,
  reportBoot,
  reportResultFixture,
  reportRunBody,
  RUN_PATH,
} from '../../helpers/ui/report-fixtures.js';
import { START_ISO, textOf } from '../../helpers/ui/work-item-fixtures.js';

const CURRENT_DATA = 'Figures are computed from current data, not from the data at the time of the original export.';
const FP = '0123456789abcdef';
const metric = (key, params = {}) => ({ key, params });

beforeAll(async () => {
  installPrimitiveDomShims();
  installResizeObserverStub();
  // The first App import transforms the whole module graph, Recharts included; it is paid once here.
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

// ---------------------------------------------------------------------------
// Fixtures

/** The six-column table of the column-label tests: one metric per period basis and label rule. */
const COLUMN_METRICS = Object.freeze([
  metric('quality.evaluations'),
  metric('review.decisions'),
  metric('review.escalation_rate'),
  metric('sla.attempts'),
  metric('submission.time_to_submit', { statistic: 'median' }),
  metric('quality.avg_score'),
]);

function columnCells(index) {
  return [
    metricValueFixture({ key: 'quality.evaluations', value: 10 + index, periodBasis: 'encounter_date' }),
    metricValueFixture({ key: 'review.decisions', value: 8 + index, periodBasis: 'decision_date' }),
    metricValueFixture({
      key: 'review.escalation_rate',
      unit: 'rate',
      value: 87.5,
      numerator: 7,
      denominator: 8,
      display: '87.5% (7 of 8 dispositions)',
      periodBasis: 'decision_date',
    }),
    metricValueFixture({ key: 'sla.attempts', value: 20 + index, periodBasis: 'attempt_date' }),
    metricValueFixture({ key: 'submission.time_to_submit', params: { statistic: 'median' }, unit: 'hours', value: 3.5, n: 10, display: '3.5 business hours (n = 10)' }),
    // Harbor's average rests on 3 evaluations: a small sample, still shown.
    metricValueFixture({ key: 'quality.avg_score', unit: 'score', value: 81.2, n: index === 0 ? 3 : 12, smallSample: index === 0 }),
  ];
}

const COLUMN_ROWS = Object.freeze([
  { groupKey: 'HARBOR', groupLabel: 'Harbor', metrics: columnCells(0) },
  { groupKey: 'HAVEN', groupLabel: 'Haven', metrics: columnCells(1) },
]);

function columnsDefinition(n = 31) {
  return definitionFixture({ n, status: 'published', versions: 1, content: { name: 'Quality and review by program', groupBy: 'program', chartType: 'table', metrics: COLUMN_METRICS } });
}

/** The run body of `definition`'s latest version with `rows`, plus extra result fields. */
function runOf(definition, { rows = COLUMN_ROWS, metrics = COLUMN_METRICS.map((m) => m.key), ...extra } = {}) {
  const latest = definition.publishedVersions.at(-1);
  const result = reportResultFixture({
    groupBy: latest.content.groupBy,
    chartType: latest.content.chartType,
    metrics,
    rows,
    definitionId: definition.id,
    publishedVersion: latest.publishedVersion,
    isLatestPublishedVersion: true,
    definitionStatus: definition.status,
  });
  return reply(200, reportRunBody({ ...result, ...extra }));
}

async function openReport({ role = 'qa_lead', definition, hash = `#/reports/${definition.id}`, run }) {
  const responses = run ? { [`POST ${RUN_PATH}`]: run } : {};
  const app = await reportBoot({ role, hash, definitions: [definition], responses });
  return app;
}

// ---------------------------------------------------------------------------
// Reading the page

const main = () => document.getElementById('main-content');
const mainText = () => textOf(main());
const runRequests = (app) => app.requests('POST', RUN_PATH);

async function waitForTable() {
  await waitFor(() => expect(main()?.querySelector('table tbody tr')).not.toBeNull(), FIND);
  return main().querySelector('table');
}

function headerCells(table) {
  return [...table.querySelectorAll('thead th')];
}

/** The header cell of the column whose text holds `label`. */
function headerOf(table, label) {
  const th = headerCells(table).find((el) => textOf(el).includes(label));
  expect(th, `a column headed "${label}"`).toBeTruthy();
  return th;
}

/** The body row whose text holds `groupLabel`. */
function rowOf(table, groupLabel) {
  const row = [...table.querySelectorAll('tbody tr')].find((tr) => textOf(tr).includes(groupLabel));
  expect(row, `a row for ${groupLabel}`).toBeTruthy();
  return row;
}

/** The figure cell of `groupLabel` under the column headed `label`. */
function cellOf(table, groupLabel, label) {
  const index = headerCells(table).indexOf(headerOf(table, label));
  return rowOf(table, groupLabel).children[index];
}

/** The drill link inside `el`, its raw query parameters and the decoded target. */
function drillOf(el) {
  const link = el.querySelector('a[href^="#/insights/drill?"]');
  expect(link, 'the figure links to the drill route').not.toBeNull();
  const query = link.getAttribute('href').slice('#/insights/drill?'.length);
  return { raw: new URLSearchParams(query), ...decodeDrillTarget(query) };
}

/** The status or alert elements in main whose text holds `text`. */
function bannersWith(text) {
  return [...main().querySelectorAll('[role="status"], [role="alert"]')].filter((el) => textOf(el).includes(text));
}

/** The option names of the version selector, then closes it. */
async function versionOptionNames(user) {
  const control = within(main()).getByRole('combobox', { name: /version/i });
  if (control.tagName === 'SELECT') return [...control.options].map((o) => textOf(o));
  await user.click(control);
  const names = within(document.body)
    .getAllByRole('option')
    .map((o) => textOf(o));
  await user.keyboard('{Escape}');
  return names;
}

async function chooseVersion(user, n) {
  const pattern = new RegExp(`^Version ${n}\\b`);
  const control = within(main()).getByRole('combobox', { name: /version/i });
  if (control.tagName === 'SELECT') {
    const option = [...control.options].find((o) => pattern.test(textOf(o)));
    await user.selectOptions(control, option.value);
    return;
  }
  await user.click(control);
  await user.click(within(document.body).getByRole('option', { name: pattern }));
}

// ---------------------------------------------------------------------------

describe('the version banner and the version selector', () => {
  // @spec RPT-RUN-013
  it('shows no version banner for the latest version of a published definition, titled by its name', async () => {
    const definition = columnsDefinition();
    const app = await openReport({ definition, run: runOf(definition) });
    await waitForTable();
    expect(textOf(main().querySelector('h1'))).toContain('Quality and review by program');
    await waitFor(() => expect(document.title).toContain('Quality and review by program'), FIND);
    expect(runRequests(app)[0].body).toMatchObject({ definitionId: definition.id });
    expect(mainText()).not.toMatch(/Version \d+ of \d+/);
    expect(mainText()).not.toContain(CURRENT_DATA);
  });

  // @spec RPT-RUN-013
  it('runs the version the route names and shows "Version 3 of 5" with the current-data sentence', async () => {
    const definition = definitionFixture({ n: 32, status: 'published', versions: 5, content: { name: 'Five versions report' } });
    const app = await reportBoot({ role: 'qa_lead', hash: `#/reports/${definition.id}?version=3`, definitions: [definition] });
    await waitFor(() => expect(bannersWith('Version 3 of 5')).toHaveLength(1), FIND);
    expect(runRequests(app).at(-1).body).toMatchObject({ definitionId: definition.id, publishedVersion: 3 });
    const banner = bannersWith('Version 3 of 5')[0];
    expect(textOf(banner)).toContain(CURRENT_DATA);
    expect(textOf(banner)).not.toMatch(/archived/i);
  });

  // @spec RPT-RUN-013
  it('names the archived status in the banner when the definition is archived', async () => {
    const definition = definitionFixture({ n: 33, status: 'archived', versions: 2, content: { name: 'Archived two-version report' } });
    await reportBoot({ role: 'qa_lead', hash: `#/reports/${definition.id}`, definitions: [definition] });
    await waitFor(() => expect(bannersWith('Version 2 of 2 (archived).')).toHaveLength(1), FIND);
    expect(textOf(bannersWith('Version 2 of 2 (archived).')[0])).toContain(CURRENT_DATA);
  });

  // @spec RPT-RUN-013, RPT-SCREEN-010
  it('lists only the versions visible to the reader and runs the chosen one with its banner', async () => {
    // Version 1 names the Operational Lead: the QA Lead reads versions 2 and 3 only.
    const definition = definitionFixture({ n: 34, status: 'published', versions: [{ audience: 'ops_lead' }, {}, {}], content: { name: 'Audience change report' } });
    const app = await reportBoot({ role: 'qa_lead', hash: `#/reports/${definition.id}`, definitions: [definition] });
    await waitForTable();
    const names = await versionOptionNames(app.user);
    expect(names.some((name) => /^Version 2\b/.test(name))).toBe(true);
    // The latest reads "Latest (version 3)" (RPT-SCREEN-029).
    expect(names.some((name) => /^Latest \(version 3\)$/.test(name))).toBe(true);
    expect(names.some((name) => /^Version 1\b/.test(name))).toBe(false);

    await chooseVersion(app.user, 2);
    await waitFor(() => expect(window.location.hash).toMatch(/[?&]version=2(?:&|$)/), FIND);
    await waitFor(() => expect(runRequests(app).at(-1).body).toMatchObject({ definitionId: definition.id, publishedVersion: 2 }), FIND);
    await waitFor(() => expect(bannersWith(CURRENT_DATA)).toHaveLength(1), FIND);
    expect(textOf(bannersWith(CURRENT_DATA)[0])).toMatch(/Version 2 of \d+/);
  });

  // Walkthrough S21: a visible "Version" over a select reading "Version 1" said it twice.
  // @spec RPT-SCREEN-029
  it('names the latest version "Latest (version n)" and the select "Version" with no visible label', async () => {
    const definition = definitionFixture({ n: 35, status: 'published', versions: 3, content: { name: 'Three versions report' } });
    const app = await reportBoot({ role: 'qa_lead', hash: `#/reports/${definition.id}`, definitions: [definition] });
    await waitForTable();
    expect(await versionOptionNames(app.user)).toEqual(['Latest (version 3)', 'Version 2', 'Version 1']);
    expect(within(main()).getByRole('combobox', { name: 'Version' })).toBeTruthy();
    // The name is for assistive technology only: every "Version" text node outside the options is visually hidden.
    const named = within(main()).getAllByText('Version', { exact: true });
    for (const node of named) expect(node.className).toMatch(/(^|\s)sr-only(\s|$)/);
  });
});

describe('column labels', () => {
  // @spec RPT-PERIOD-002
  it('labels each column with its period basis', async () => {
    const definition = columnsDefinition();
    await openReport({ definition, run: runOf(definition) });
    const table = await waitForTable();
    expect(textOf(headerOf(table, METRICS['quality.evaluations'].label))).toContain('by encounter date');
    expect(textOf(headerOf(table, METRICS['review.decisions'].label))).toContain('by decision date');
    expect(textOf(headerOf(table, METRICS['review.escalation_rate'].label))).toContain('by decision date');
    expect(textOf(headerOf(table, METRICS['sla.attempts'].label))).toContain('by attempt date');
  });

  // @spec RPT-REVIEW-004
  it('labels the escalation rate "Escalated to Operations" with dispositions as its denominator', async () => {
    const definition = columnsDefinition();
    await openReport({ definition, run: runOf(definition) });
    const table = await waitForTable();
    headerOf(table, 'Escalated to Operations');
    expect(textOf(cellOf(table, 'Haven', 'Escalated to Operations'))).toContain('87.5% (7 of 8 dispositions)');
  });

  // @spec RPT-REVIEW-004
  it('labels the escalation rate card with dispositions as its denominator', async () => {
    const definition = definitionFixture({
      n: 35,
      status: 'published',
      versions: 1,
      content: { name: 'Escalation card', groupBy: 'none', chartType: 'metric_cards', metrics: [metric('review.escalation_rate')] },
    });
    const value = metricValueFixture({ key: 'review.escalation_rate', unit: 'rate', value: 87.5, numerator: 7, denominator: 8, display: '87.5% (7 of 8 dispositions)', periodBasis: 'decision_date' });
    await openReport({ definition, run: runOf(definition, { rows: [{ groupKey: null, groupLabel: 'All programs', metrics: [value] }], metrics: ['review.escalation_rate'] }) });
    await waitFor(() => expect(main().querySelector('[data-metric-key="review.escalation_rate"]')).not.toBeNull(), FIND);
    const card = textOf(main().querySelector('[data-metric-key="review.escalation_rate"]'));
    expect(card).toContain('Escalated to Operations');
    expect(card.replace(/\s+/g, '')).toContain('87.5%(7of8dispositions)');
  });

  // @spec RPT-REVIEW-014
  it('labels submission.time_to_submit "Call to first submission"', async () => {
    const definition = columnsDefinition();
    await openReport({ definition, run: runOf(definition) });
    const table = await waitForTable();
    expect(textOf(cellOf(table, 'Harbor', 'Call to first submission'))).toContain('3.5');
    expect(headerCells(table).map(textOf).join(' ')).not.toMatch(/time_to_submit|Time to submit/);
  });

  // @spec RPT-VALUE-020
  it('shows a small-sample figure with its value and a "Small sample" marker, and no marker on the others', async () => {
    const definition = columnsDefinition();
    await openReport({ definition, run: runOf(definition) });
    const table = await waitForTable();
    const label = METRICS['quality.avg_score'].label;
    const small = cellOf(table, 'Harbor', label);
    expect(textOf(small)).toContain('81.2');
    expect(textOf(small)).toContain('Small sample');
    expect(textOf(cellOf(table, 'Haven', label))).not.toContain('Small sample');
  });
});

describe('the resolved period', () => {
  // @spec RPT-PERIOD-017
  it('shows the resolved dates and the anchoring time zone in words beside the preset name', async () => {
    const period = { preset: 'previous_quarter', fromDate: '2026-07-01', toDate: '2026-09-30', timezone: 'America/New_York' };
    const definition = definitionFixture({
      n: 36,
      status: 'published',
      versions: 1,
      content: { name: 'Quarter report', groupBy: 'program', chartType: 'table', filters: { period: { kind: 'relative', preset: 'previous_quarter' } } },
    });
    const filtersPeriod = { kind: 'relative', preset: 'previous_quarter', fromDate: null, toDate: null, resolvedFromDate: period.fromDate, resolvedToDate: period.toDate, timezone: period.timezone };
    await openReport({
      definition,
      run: runOf(definition, {
        rows: 2,
        metrics: ['quality.evaluations'],
        period,
        filtersApplied: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: filtersPeriod },
      }),
    });
    await waitForTable();
    const words = formatPeriod(period);
    expect(words).toBe('Jul 1 to Sep 30, 2026 (Eastern Time)');
    const presetName = PERIOD_PRESET_LABELS.previous_quarter;
    // The innermost element holding the period words also holds the preset name.
    const holders = [...main().querySelectorAll('*')].filter((el) => textOf(el).includes(words));
    expect(holders.length, 'the period in words is on the page').toBeGreaterThan(0);
    const innermost = holders.filter((el) => !holders.some((other) => other !== el && el.contains(other)));
    expect(innermost.some((el) => textOf(el).includes(presetName) || textOf(el.parentElement).includes(presetName))).toBe(true);
    expect(mainText(), 'no raw date keys').not.toContain('2026-07-01');
  });
});

describe('drill links', () => {
  // @spec RPT-DRILL-024
  it('links every report cell, for each reports.read role, to the drill route with the cell drill target', async () => {
    for (const role of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) {
      const audience = role === 'administrator' ? 'qa_lead' : role;
      const definition = definitionFixture({ n: 40, status: 'published', versions: 1, content: { name: `Report for ${audience}`, audience, groupBy: 'program', chartType: 'table' } });
      await openReport({ role, definition });
      const table = await waitForTable();
      const label = METRICS['quality.evaluations'].label;
      for (const [groupLabel, groupKey] of [
        ['Harbor', 'HARBOR'],
        ['Haven', 'HAVEN'],
      ]) {
        const { raw, target, errors } = drillOf(cellOf(table, groupLabel, label));
        expect(errors, `${role} ${groupKey}`).toEqual({});
        expect(target, `${role} ${groupKey}`).toMatchObject({ key: 'quality.evaluations', part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FP });
        expect(raw.get('definitionId'), role).toBe(definition.id);
        expect(raw.get('publishedVersion'), role).toBe('1');
        expect(raw.get('groupKey'), role).toBe(groupKey);
      }
      cleanup();
      closeReportBoot();
      resetBrowserState();
    }
    // Four signed-in Apps open in turn.
  }, 60000);

  // @spec RPT-DRILL-024
  it('links every metric card to the drill route with the definition and version of the run', async () => {
    const definition = definitionFixture({ n: 41, status: 'published', versions: 2, content: { name: 'Program scorecard', groupBy: 'none', chartType: 'metric_cards', metrics: [metric('quality.evaluations'), metric('quality.meets_rate'), metric('quality.avg_score')] } });
    await openReport({ definition });
    await waitFor(() => expect(main().querySelectorAll('[data-metric-key]').length).toBe(3), FIND);
    for (const card of main().querySelectorAll('[data-metric-key]')) {
      const key = card.getAttribute('data-metric-key');
      const { raw, target, errors } = drillOf(card);
      expect(errors, key).toEqual({});
      expect(target, key).toMatchObject({ key, asOfIso: START_ISO, storeEpoch: STORE_EPOCH });
      expect(raw.get('definitionId'), key).toBe(definition.id);
      expect(raw.get('publishedVersion'), key).toBe('2');
    }
  });
});

describe('re-sorting a report table on screen', () => {
  // @spec UI-DS-A11Y-003
  it('re-sorts the rows on screen when a sortable header is chosen and sets aria-sort on that header', async () => {
    const definition = columnsDefinition(42);
    const app = await openReport({ definition, run: runOf(definition) });
    const table = await waitForTable();
    const label = METRICS['quality.evaluations'].label;
    const order = () => [...main().querySelectorAll('table tbody tr')].map((tr) => textOf(tr)).filter((t) => /Harbor|Haven/.test(t)).map((t) => (t.includes('Harbor') ? 'Harbor' : 'Haven'));
    expect(order(), 'the fixed order first').toEqual(['Harbor', 'Haven']);
    expect(['none', null]).toContain(headerOf(table, label).getAttribute('aria-sort'));

    for (let i = 0; i < 2 && headerOf(main().querySelector('table'), label).getAttribute('aria-sort') !== 'descending'; i += 1) {
      await app.user.click(within(headerOf(main().querySelector('table'), label)).getByRole('button'));
    }
    expect(headerOf(main().querySelector('table'), label).getAttribute('aria-sort')).toBe('descending');
    // Haven's 11 sorts above Harbor's 10.
    expect(order()).toEqual(['Haven', 'Harbor']);
  });
});
