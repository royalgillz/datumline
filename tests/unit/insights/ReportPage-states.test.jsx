// App-level tests for the view states of the report page,
// src/insights/ReportPage.jsx at #/reports/:id (sub-slice 11b, area B6):
// skeletons shaped by the report's chart type on the first load, the
// page-level error of a failed run with no figures in its place, the warning
// banner of a run that returns warnings, and the "No data" display with its
// reason in report cells.
//
// //
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts: View states, whose rows govern every
// report view; Report result: the warning table) and
// docs/research/slice11/decisions-11.md (G277 the report page by chartType,
// G280 run warnings show the server's message).
//
// DOM contract the tests rely on (G277 leaves these open):
//   - the page is in main#main-content; skeletons are the Skeleton primitive
//     (data-slot="skeleton");
//   - a `metric_cards` report shows one card per metric, its root carrying
//     data-metric-key="<catalog key>"; on the first load it shows one
//     skeleton per card at least, so the skeleton follows the definition's
//     metrics and is never a fixed count;
//   - a `table` report is one table whose thead `th` per metric holds the
//     metric's catalog label, and whose body rows each hold their group
//     label;
//   - the warning banner is one role status or alert element in main;
//   - the "No data" reason of a cell is in its text or in the text of an
//     element it names in aria-describedby.
//
// Refresh states (Updating, the announcement, a failed refresh) are in
// report-view-refresh.test.jsx.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and
// ID is fictional.

import { waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { describeMetricValue, METRICS } from '../../../src/domain/metrics.js';
import { installPrimitiveDomShims } from '../helpers/primitives-part1.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, reply, replyError } from '../../helpers/server/boot-fake-api.js';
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
import { textOf } from '../../helpers/ui/work-item-fixtures.js';
import { valueDomain } from '../../../src/insights/reportView.jsx';

const metric = (key, params = {}) => ({ key, params });
const FIVE_CARDS = Object.freeze(['quality.evaluations', 'quality.meets_rate', 'quality.avg_score', 'review.decisions', 'review.return_rate']);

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

/** The run body of `definition`'s latest version, with result overrides. */
function runBodyOf(definition, options = {}) {
  const latest = definition.publishedVersions.at(-1);
  return reportRunBody(
    reportResultFixture({
      groupBy: latest.content.groupBy,
      chartType: latest.content.chartType,
      metrics: latest.content.metrics.map((m) => m.key),
      definitionId: definition.id,
      publishedVersion: latest.publishedVersion,
      ...options,
    }),
  );
}

/** Render the report of `definition`; `run` is the list of run responders (the last one repeating; a function may fall through to the default answer). */
async function openReport({ role = 'qa_lead', definition, run }) {
  return reportBoot({ role, hash: `#/reports/${definition.id}`, definitions: [definition], responses: run ? { [`POST ${RUN_PATH}`]: run } : {} });
}

const main = () => document.getElementById('main-content');
const mainText = () => textOf(main());
const skeletons = () => [...(main()?.querySelectorAll('[data-slot="skeleton"]') ?? [])];
const cards = () => [...(main()?.querySelectorAll('[data-metric-key]') ?? [])];
const fallThrough = () => undefined;

function headerIndex(table, label) {
  const index = [...table.querySelectorAll('thead th')].findIndex((th) => textOf(th).includes(label));
  expect(index, `a column headed "${label}"`).toBeGreaterThanOrEqual(0);
  return index;
}

function cellOf(table, groupLabel, label) {
  const row = [...table.querySelectorAll('tbody tr')].find((tr) => textOf(tr).includes(groupLabel));
  expect(row, `a row for ${groupLabel}`).toBeTruthy();
  return row.children[headerIndex(table, label)];
}

/** The element's text plus the text of every element it or its descendants name in aria-describedby. */
function describedText(el) {
  const ids = [el, ...el.querySelectorAll('[aria-describedby]')].flatMap((node) => (node.getAttribute('aria-describedby') ?? '').split(/\s+/)).filter(Boolean);
  return [textOf(el), ...ids.map((id) => textOf(document.getElementById(id)))].join(' ');
}

// ---------------------------------------------------------------------------

describe('first load', () => {
  // @spec RPT-VIEW-001
  it('shows one skeleton per metric card of the definition and no numbers until the run answers', async () => {
    const definition = definitionFixture({
      n: 51,
      status: 'published',
      versions: 1,
      content: { name: 'Five card scorecard', groupBy: 'none', chartType: 'metric_cards', metrics: FIVE_CARDS.map((key) => metric(key)) },
    });
    const gate = deferred();
    await openReport({ definition, run: [gate, fallThrough] });

    await waitFor(() => expect(skeletons().length).toBeGreaterThanOrEqual(FIVE_CARDS.length), FIND);
    expect(cards()).toHaveLength(0);
    // The figures of the fixture: none shows before the run answers.
    expect(mainText()).not.toContain('(6 of 8)');
    expect(mainText()).not.toContain('82.4');

    gate.release(reply(200, runBodyOf(definition)));
    await waitFor(() => expect(cards()).toHaveLength(FIVE_CARDS.length), FIND);
    expect(skeletons()).toHaveLength(0);
  });

  // @spec RPT-VIEW-001
  it('shows a skeleton in place of a table report and no figure cells until the run answers', async () => {
    const definition = definitionFixture({ n: 52, status: 'published', versions: 1, content: { name: 'Table on first load', groupBy: 'program', chartType: 'table' } });
    const gate = deferred();
    await openReport({ definition, run: [gate, fallThrough] });

    await waitFor(() => expect(skeletons().length).toBeGreaterThan(0), FIND);
    expect(mainText()).not.toMatch(/Harbor|Haven/);

    gate.release(reply(200, runBodyOf(definition)));
    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    expect(mainText()).toContain('Haven');
    expect(skeletons()).toHaveLength(0);
  });
});

describe('a failed run', () => {
  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('shows a page-level error with the message, request ID and Retry, and no figures, then loads on Retry', async () => {
    const definition = definitionFixture({ n: 53, status: 'published', versions: 1, content: { name: 'Failing scorecard', groupBy: 'none', chartType: 'metric_cards', metrics: FIVE_CARDS.slice(0, 3).map((key) => metric(key)) } });
    const app = await openReport({
      definition,
      run: [replyError(500, 'INTERNAL_ERROR', 'The report could not be computed.', { requestId: 'req-run-500' }), fallThrough],
    });

    await waitFor(() => expect(mainText()).toContain('The report could not be computed.'), FIND);
    expect(mainText()).toContain('req-run-500');
    expect(cards()).toHaveLength(0);
    expect(main().querySelector('table tbody td')).toBeNull();
    // No zero figures stand in for the failed ones.
    expect(mainText()).not.toMatch(/\b0(?:\.0)?%|\bNo data\b/);

    await app.user.click(within(main()).getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(cards()).toHaveLength(3), FIND);
    expect(app.requests('POST', RUN_PATH)).toHaveLength(2);
    expect(mainText()).not.toContain('req-run-500');
  });
});

describe('run warnings', () => {
  // @spec RPT-VIEW-008
  it('shows one banner listing each warning message, with the figures below it', async () => {
    const definition = definitionFixture({ n: 54, status: 'published', versions: 1, content: { name: 'Report with warnings', groupBy: 'program', chartType: 'table' } });
    const warnings = [
      { code: 'metric_redefined', message: 'A metric in this report has a new definition. Review the report and publish it again.', details: { key: 'quality.evaluations' } },
      { code: 'programs_outside_scope', message: '1 program in this report is outside your scope and contributes nothing.', details: { count: 1 } },
    ];
    await openReport({ definition, run: [reply(200, runBodyOf(definition, { warnings }))] });

    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    const banners = [...main().querySelectorAll('[role="status"], [role="alert"]')].filter((el) => warnings.some((w) => textOf(el).includes(w.message)));
    expect(banners.length, 'one banner holds the warnings').toBeGreaterThan(0);
    const innermost = banners.filter((el) => !banners.some((other) => other !== el && el.contains(other)));
    expect(innermost).toHaveLength(1);
    for (const warning of warnings) expect(textOf(innermost[0])).toContain(warning.message);
    expect(textOf(innermost[0]), 'messages, not codes').not.toMatch(/metric_redefined|programs_outside_scope/);
    expect(mainText()).toContain('Haven');
  });

  // @spec RPT-VIEW-008
  it('shows no warning banner when the run returns no warnings', async () => {
    const definition = definitionFixture({ n: 55, status: 'published', versions: 1, content: { name: 'Report without warnings', groupBy: 'program', chartType: 'table' } });
    await openReport({ definition, run: [reply(200, runBodyOf(definition))] });
    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    expect(mainText()).not.toMatch(/new definition|outside your scope|no longer/);
  });
});

describe('no data', () => {
  // @spec RPT-VIEW-009
  it('shows "No data" with its reason in a report cell, for an average with no records and a rate with a zero denominator', async () => {
    const keys = ['quality.evaluations', 'quality.avg_score', 'quality.meets_rate'];
    const definition = definitionFixture({ n: 56, status: 'published', versions: 1, content: { name: 'Sparse report', groupBy: 'program', chartType: 'table', metrics: keys.map((key) => metric(key)) } });
    const noScore = metricValueFixture({ key: 'quality.avg_score', unit: 'score', value: null, n: 0 });
    const noRate = metricValueFixture({ key: 'quality.meets_rate', unit: 'rate', value: null, numerator: 0, denominator: 0, n: 0 });
    const rows = [
      { groupKey: 'HARBOR', groupLabel: 'Harbor', metrics: [metricValueFixture({ key: 'quality.evaluations', value: 0 }), noScore, noRate] },
      { groupKey: 'HAVEN', groupLabel: 'Haven', metrics: [metricValueFixture({ key: 'quality.evaluations', value: 12 }), metricValueFixture({ key: 'quality.avg_score', unit: 'score', value: 82.4, n: 12 }), metricValueFixture({ key: 'quality.meets_rate', unit: 'rate', value: 75, numerator: 6, denominator: 8 })] },
    ];
    await openReport({ definition, run: [reply(200, runBodyOf(definition, { rows }))] });
    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    const table = main().querySelector('table');

    for (const [key, value] of [
      ['quality.avg_score', noScore],
      ['quality.meets_rate', noRate],
    ]) {
      const reason = /No data \((.+)\)\.$/.exec(describeMetricValue(value))[1];
      const cell = cellOf(table, 'Harbor', METRICS[key].label);
      expect(textOf(cell), key).toContain('No data');
      expect(describedText(cell), key).toContain(reason);
    }
    expect(textOf(cellOf(table, 'Haven', METRICS['quality.avg_score'].label))).not.toContain('No data');
  });
});

describe('a report outside the reader\'s audience', () => {
  // A definition the reader cannot see answers 404 to both its read and its run; the page is the shared record
  // guard (shell-and-navigation, Record guard), never a load error with a Retry that cannot help.
  // @spec UI-NAV-GUARD-005
  it('shows "This record is not available to you" with Go back, and no load error or Retry', async () => {
    const definition = definitionFixture({ n: 61, status: 'published', versions: 1, content: { name: 'Director scorecard', audience: 'program_director', groupBy: 'none', chartType: 'metric_cards', metrics: [metric('quality.evaluations')] } });
    await reportBoot({
      role: 'qa_lead',
      hash: `#/reports/${definition.id}`,
      definitions: [definition],
      responses: {
        [`GET /api/report-definitions/${definition.id}`]: replyError(404, 'NOT_FOUND', 'This report definition was not found.'),
        [`POST ${RUN_PATH}`]: replyError(404, 'NOT_FOUND', 'This report definition was not found.'),
      },
    });

    await waitFor(() => expect(mainText()).toContain('This record is not available to you'), FIND);
    expect(within(main()).getByRole('link', { name: 'Go back' })).toBeTruthy();
    expect(mainText()).not.toContain('This report definition was not found.');
    expect(within(main()).queryByRole('button', { name: /retry/i })).toBeNull();
    expect(cards()).toHaveLength(0);
  });
});

describe('the density control of a table report', () => {
  // A table report's one density control sits in the page header, never alone in a row above the table.
  // @spec UI-WORK-TABLE-045
  it('holds one density control, in the page header actions', async () => {
    const definition = definitionFixture({ n: 62, status: 'published', versions: 1, content: { name: 'Density in the header', groupBy: 'program', chartType: 'table' } });
    await openReport({ definition, run: [reply(200, runBodyOf(definition))] });

    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    const controls = within(main()).queryAllByRole('radiogroup', { name: 'Density' });
    expect(controls).toHaveLength(1);
    expect(main().querySelector('[data-slot="page-header-actions"]').contains(controls[0])).toBe(true);
  });
});

describe('a table report on a phone', () => {
  // Each card names every metric with its period basis, one metric per line, as the desktop header does.
  // @spec RPT-PERIOD-002
  it('names each metric with its period basis on its own line, with no " · " joiner', async () => {
    setViewportWidth(390);
    const definition = definitionFixture({ n: 63, status: 'published', versions: 1, content: { name: 'Phone cards', groupBy: 'program', chartType: 'table', metrics: [metric('quality.evaluations'), metric('quality.meets_rate')] } });
    await openReport({ definition, run: [reply(200, runBodyOf(definition))] });

    await waitFor(() => expect(main().querySelector('[data-slot="table-card"]')).not.toBeNull(), FIND);
    const card = main().querySelector('[data-slot="table-card"]');
    const lines = [...card.querySelectorAll('[data-metric-line]')].map((line) => textOf(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Validated evaluations by encounter date: /);
    expect(lines[1]).toMatch(/ by encounter date: /);
    expect(textOf(card.querySelector('[data-slot="table-card-meta"]'))).not.toContain('·');
  });
});

describe('a month-grouped report', () => {
  // A month group reads "Jul 2026" on screen; the YYYY-MM key stays in the URL drill target and the CSV.
  // @spec UI-DS-FMT-036
  it('names each month group "Jul 2026", never the raw key', async () => {
    const definition = definitionFixture({ n: 64, status: 'published', versions: 1, content: { name: 'Monthly table', groupBy: 'month', chartType: 'table' } });
    await openReport({ definition, run: [reply(200, runBodyOf(definition, { rows: [{ groupKey: '2026-07', groupLabel: '2026-07' }, { groupKey: '2026-08', groupLabel: '2026-08' }] }))] });

    await waitFor(() => expect(main().querySelector('table tbody tr')).not.toBeNull(), FIND);
    const groups = [...main().querySelectorAll('table tbody tr')].map((tr) => textOf(tr.children[0]));
    expect(groups.slice(0, 2)).toEqual(['Jul 2026', 'Aug 2026']);
    expect(mainText()).not.toContain('2026-07');
  });
});

describe('the value axis of a report chart', () => {
  // A rate is drawn on a fixed 0 to 100% axis, so 18.4% never draws as long as 100% in the next chart.
  // @spec RPT-SCREEN-025
  it('fixes a rate metric at 0 to 100 and lets a count fit its data from zero', () => {
    expect(valueDomain(metric('quality.meets_rate'))).toEqual([0, 100]);
    expect(valueDomain(metric('review.return_rate'))).toEqual([0, 100]);
    expect(valueDomain(metric('quality.evaluations'))).toEqual([0, 'auto']);
    expect(valueDomain(metric('quality.avg_score'))).toEqual([0, 'auto']);
  });
});
