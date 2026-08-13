// The Insights charts (sub-slice 3e, area E2): the chart grammar every
// reporting chart follows (headline title, statistical subtitle, data table,
// chart tokens, never colour alone, drill-down on marks, direct labels,
// quiet frame, forms not used) and the form of each chart: classification
// mix, rubric-by-Care-Navigator heatmap, SLA by stage, breach reasons,
// recurrence tiers, Operations team load, queue aging and the KPI tile. The
// score trend and its run-chart signals are in run-chart-display.test.jsx.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Charts: chart grammar, the chart table; Period basis and time zones: trend
// anchor and buckets; The MetricValue contract; Drill-target encoding), the
// RPT-CHART specs, docs/intent/workspace-ui/design-system/design-system-design.md
// (Data-visualization ramp, Chart chrome, Charts: ChartFrame, Sparkline) and
// decisions G18 and G22 of docs/research/slice3/decisions-3.md. Every figure
// the tests expect is computed through the real shared module
// (rpt-domain-fixtures.js valueOf and drillAt) over records built with
// rpt-domain-fixtures.js and sla-close-fixtures.js; no figure is written by
// hand.
//
// Contract the tests fix where the designs leave the shape open (the same
// contract heads run-chart-display.test.jsx):
//   - src/domain/metrics.js exports `CHART_KEYS` and `chartFor(chartKey,
//     request, snapshot, actor, { now, timezone })`, the chart object the
//     insights bundle carries under `charts[chartKey]`. `request` is the page
//     filter `{ page, preset?, fromDate?, toDate?, programCodes? }`.
//     Slice-3 chart keys: score_trend, classification_mix, rubric_heatmap,
//     sla_by_stage, breach_reasons, recurrence_tiers, ops_team_load,
//     queue_aging.
//   - Every chart object carries `key`, `name`, `headline` (null when
//     RPT-CHART-005 applies) and `subtitle`. A time-series chart object also
//     carries `rows`, one per bucket in bucket order, each with the bucket
//     `key`; a row is what the chart's tooltip content receives as
//     `payload[i].payload`.
//   - src/domain/metrics.js exports `kpiTileFor({ key, params }, request,
//     snapshot, actor, { now, timezone })` returning `{ value, trend: { label,
//     points: [{ key, value, smallSample }] } }`: the tile's MetricValue and
//     its 8-week trend over trendWindow's week keys.
//   - src/insights/charts/<Name>.jsx exports one component per chart, taking
//     `{ chart }` and drawn inside ChartFrame (heading level 2):
//     ScoreTrend, ClassificationMix (also ClassificationMixTooltip, its
//     Recharts tooltip content), RubricHeatmap, SlaByStage, BreachReasons,
//     RecurrenceTiers, OpsTeamLoad, QueueAging; KpiTile takes `{ tile }`.
//   - Every drillable mark (point, bar, segment, heatmap cell) carries
//     `data-drill-target`, the encodeDrillTarget query of the records behind
//     the mark; a click navigates to `#/insights/drill?<that query>`.
//   - The Operations team load labels each Operational Personnel user by the
//     `name` of their record in `snapshot.users`.
//   - A classification segment is filled with its `--viz-<class>` token
//     (`--viz-meets`, `--viz-medium`, `--viz-high`, `--viz-critical`).
//
// Not tested here: RPT-CHART-010 (the two-theme Playwright crawl of the chart
// pages) is a browser crawl, asserted by area E8 (crawl and gallery specs).
//
// Recharts sizes its charts through ResizeObserver, which jsdom lacks; the
// tests install a fixed 640 by 320 layout so the SVG marks render.
//
// Final location: tests/unit/insights/insights-charts.test.jsx (Vitest
// project 'ui', jsdom). Test data only: every ID, MRN and name below is made
// up.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SLA_STAGE_TYPES } from '@/domain/constants.js';
import {
  CHART_KEYS,
  METRICS,
  SLA_QUEUE_AGING_BUCKETS,
  bucketsFor,
  chartFor,
  decodeDrillTarget,
  kpiTileFor,
  resolvePeriod,
  trendWindow,
} from '@/domain/metrics.js';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { formatPeriod } from '@/domain/format.js';
import { TIER_KEYS } from '@/domain/recurrence.js';
import { SessionProvider } from '@/app/session.jsx';
import { BreachReasons } from '@/insights/charts/BreachReasons.jsx';
import { ClassificationMix, ClassificationMixTooltip } from '@/insights/charts/ClassificationMix.jsx';
import { KpiTile } from '@/insights/charts/KpiTile.jsx';
import { OpsTeamLoad } from '@/insights/charts/OpsTeamLoad.jsx';
import { QueueAging } from '@/insights/charts/QueueAging.jsx';
import { RecurrenceTiers } from '@/insights/charts/RecurrenceTiers.jsx';
import { RubricHeatmap } from '@/insights/charts/RubricHeatmap.jsx';
import { ScoreTrend } from '@/insights/charts/ScoreTrend.jsx';
import { SlaByStage } from '@/insights/charts/SlaByStage.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { CLASSIFICATION_LABELS, STAGE_LABELS } from '@/ui/labels.js';

import {
  AS_OF_ISO,
  CN_A,
  CN_B,
  PROGRAM_CODE,
  TIMEZONE,
  USERS,
  actorOf,
  drillAt,
  evaluationIdsOf,
  populationWorld,
  resultEntry,
  rptAttempt,
  rptConfigSnapshot,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  valueOf,
} from '../../helpers/server/rpt-domain-fixtures.js';
import { recurrenceCaseRecord } from '../../helpers/server/recur-domain-fixtures.js';
import { CATEGORY, storedBreach } from '../../helpers/server/sla-close-fixtures.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { expectQuietAxes } from '../helpers/chart-axes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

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
// Charts and requests

const COMPONENTS = Object.freeze({
  score_trend: ScoreTrend,
  classification_mix: ClassificationMix,
  rubric_heatmap: RubricHeatmap,
  sla_by_stage: SlaByStage,
  breach_reasons: BreachReasons,
  recurrence_tiers: RecurrenceTiers,
  ops_team_load: OpsTeamLoad,
  queue_aging: QueueAging,
});
const KEYS = Object.keys(COMPONENTS);
/** The source file of each chart under src/insights/charts. */
const FILE_NAMES = Object.freeze({
  score_trend: 'ScoreTrend.jsx',
  classification_mix: 'ClassificationMix.jsx',
  rubric_heatmap: 'RubricHeatmap.jsx',
  sla_by_stage: 'SlaByStage.jsx',
  breach_reasons: 'BreachReasons.jsx',
  recurrence_tiers: 'RecurrenceTiers.jsx',
  ops_team_load: 'OpsTeamLoad.jsx',
  queue_aging: 'QueueAging.jsx',
});
/** Charts drawn with Recharts (the heatmap is custom SVG). */
// The heatmap, recurrence tiers and team load are custom SVG (reporting design, Charts; showcase pass).
const CUSTOM_KEYS = Object.freeze(['rubric_heatmap', 'recurrence_tiers', 'ops_team_load']);
const RECHARTS_KEYS = KEYS.filter((key) => !CUSTOM_KEYS.includes(key));
/** Charts whose figure is null over an empty store (averages and rates with nothing to measure). */
const NULL_FIGURE_KEYS = ['score_trend', 'classification_mix', 'rubric_heatmap', 'sla_by_stage'];
/** Charts whose figures follow the page period (queue aging and team load are as of asOfIso). */
const PERIOD_KEYS = ['score_trend', 'classification_mix', 'rubric_heatmap', 'sla_by_stage', 'breach_reasons', 'recurrence_tiers'];

const PROGRAMS = Object.freeze([PROGRAM_CODE]);
const REQUEST = Object.freeze({ page: 'overview', preset: 'last_30_days', programCodes: PROGRAMS });
const PERIOD = Object.freeze({ preset: 'last_30_days' });
const OPTS = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });

const VIZ_FILL = Object.freeze({
  meets_standard: 'var(--viz-meets)',
  medium: 'var(--viz-medium)',
  high: 'var(--viz-high)',
  critical: 'var(--viz-critical)',
});
/** Bottom to top of the classification mix stack. */
const STACK_ORDER = Object.freeze(['critical', 'high', 'medium', 'meets_standard']);

const admin = () => actorOf('admin');
/** Tests that render every chart in turn take several seconds under load (harness only). */
const LOOP_TIMEOUT = 20_000;

function chartOf(key, snapshot, request = REQUEST, actor = admin()) {
  return chartFor(key, request, snapshot, actor, OPTS);
}

function renderChart(key, chart, session = null) {
  const Component = COMPONENTS[key];
  const tree = (
    <HashRouterProvider>
      <Component chart={chart} />
    </HashRouterProvider>
  );
  const view = render(session ? <SessionProvider value={session}>{tree}</SessionProvider> : tree);
  return { ...view, figure: screen.getAllByRole('figure')[0] };
}

async function openDataTable(figure) {
  const user = userEvent.setup();
  await user.click(within(figure).getByText(/show data table/i));
  return within(figure).getByRole('table');
}

function bodyRows(table) {
  return [...table.querySelectorAll('tbody tr')];
}

function headerTexts(table) {
  return within(table).getAllByRole('columnheader').map((header) => header.textContent.trim());
}

function columnIndex(table, test) {
  return headerTexts(table).findIndex(test);
}

function cellAt(row, index) {
  return [...row.querySelectorAll('th, td')][index];
}

function rowHeader(row) {
  return row.querySelector('th')?.textContent.trim() ?? cellAt(row, 0).textContent.trim();
}

/** The chart body: a Recharts surface, the heatmap's scroll region drawing, or a custom bar chart's rows. */
function plot(figure) {
  return figure.querySelector('svg.recharts-surface') ?? figure.querySelector('[role="region"] svg') ?? figure.querySelector('[data-tier], [data-person]')?.parentElement ?? figure.querySelector('svg');
}

// Recharts 3 draws an axis's tick labels in a z-index layer outside the
// axis group, classed recharts-<x|y>Axis-tick-labels; the tests read them there.
function tickTexts(axis) {
  return [...(axis?.querySelectorAll('.recharts-cartesian-axis-tick-value') ?? [])].map((tick) => tick.textContent.trim());
}

/** The drillable marks of a figure, with their decoded targets. */
function marksOf(figure) {
  return [...figure.querySelectorAll('[data-drill-target]')].map((element) => {
    const query = element.getAttribute('data-drill-target');
    const { target, errors } = decodeDrillTarget(query);
    return { element, query, target, errors };
  });
}

/** The fill a mark paints: its own, or its first painted descendant's. */
function fillOf(element) {
  const own = element.getAttribute('fill');
  if (own && own !== 'none') return own;
  return element.querySelector('[fill]:not([fill="none"])')?.getAttribute('fill') ?? null;
}

function rowsArray(result) {
  return Array.isArray(result) ? result : result.rows;
}

function sourceFiles(dir) {
  const absolute = path.join(ROOT, dir);
  return readdirSync(absolute, { recursive: true })
    .filter((file) => /\.(js|jsx)$/.test(file))
    .map((file) => ({ file: path.join(dir, file), text: readFileSync(path.join(absolute, file), 'utf8') }));
}

// ---------------------------------------------------------------------------
// Fixtures

let sequence = 0;

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const DEFAULT_BANDS = rptConfigSnapshot().classificationBands;

function classify(score) {
  return [...DEFAULT_BANDS].sort((a, b) => b.minScore - a.minScore).find((band) => score >= band.minScore).key;
}

/** One counted HAVEN evaluation encountered on the Wednesday of `monday`. */
function scoredEvaluation({ monday, score, careNavigatorId = CN_A, careNavigatorNameSnapshot = 'Test Navigator One', results }) {
  sequence += 1;
  const n = 7500 + sequence;
  const classification = classify(score);
  const content = rptContent({
    mrn: `TST-${n}-0001`,
    careNavigatorId,
    careNavigatorNameSnapshot,
    encounterLocal: `${addDays(monday, 2)}T10:30`,
    ...(results ? { results } : {}),
  });
  const version = rptVersion(1, { content, score, scoreClassification: classification, effectiveSeverity: classification, createdAtIso: `${addDays(monday, 3)}T15:00:00.000Z` });
  return rptEvaluation({ id: `EV-${n}`, status: 'closed', versions: [version] });
}

/** Evaluations for `{ [monday]: [scores] }`. */
function weeks(scoresByMonday, options = {}) {
  return Object.entries(scoresByMonday).flatMap(([monday, scores]) => scores.map((score) => scoredEvaluation({ monday, score, ...options })));
}

/** A week of last_30_days, clipped to the period. */
function weekPeriod(bucketKey, period) {
  const fromDate = bucketKey < period.fromDate ? period.fromDate : bucketKey;
  const sunday = addDays(bucketKey, 6);
  return { preset: 'custom', fromDate, toDate: sunday > period.toDate ? period.toDate : sunday };
}

function resolvedPeriod() {
  return resolvePeriod('last_30_days', { asOfIso: AS_OF_ISO, timezone: TIMEZONE });
}

// SLA attempts dated in last_30_days, each in its own evaluation.

const COMPLIANT_TIMES = Object.freeze({ startedAtIso: '2026-09-21T14:00:00.000Z', dueSoonAtIso: '2026-09-22T10:00:00.000Z', deadlineIso: '2026-09-22T14:00:00.000Z', followUpAtIso: '2026-09-23T14:00:00.000Z' });

function stageOwners(stageType) {
  if (stageType.startsWith('qa_lead')) return [];
  return [stageType === 'ops_coaching' ? USERS.opsA.id : USERS.qas.id];
}

function closedAttempt(n, stageType, { breach = null } = {}) {
  const late = breach != null;
  const attempt = rptAttempt({
    n,
    stageType,
    owners: stageOwners(stageType),
    ...COMPLIANT_TIMES,
    closedAtIso: late ? '2026-09-23T15:00:00.000Z' : '2026-09-21T18:00:00.000Z',
    outcome: late ? 'noncompliant' : 'compliant',
  });
  return late ? { ...attempt, breachedAtIso: attempt.deadlineIso, breach, breachDocumentationStatus: 'documented' } : attempt;
}

function openAttempt(n, stageType, { overdue = false } = {}) {
  return rptAttempt({
    n,
    stageType,
    owners: stageOwners(stageType),
    ...(overdue
      ? { startedAtIso: '2026-10-01T14:00:00.000Z', dueSoonAtIso: '2026-10-01T18:00:00.000Z', deadlineIso: '2026-10-02T14:00:00.000Z', followUpAtIso: '2026-10-06T14:00:00.000Z' }
      : {}),
  });
}

const BREACH = Object.freeze({
  workload: () => storedBreach({ breachCategoryId: CATEGORY.workload.id, categoryLabelSnapshot: 'Workload' }),
  awaiting: () => storedBreach({ breachCategoryId: CATEGORY.awaitingInformation.id, categoryLabelSnapshot: 'Awaiting information', explanation: 'The program office had not sent the call file.' }),
  other: () => storedBreach({ breachCategoryId: CATEGORY.other.id, categoryLabelSnapshot: 'Other', otherReason: 'Site phone outage', explanation: 'The site phones were down for the afternoon.' }),
});

/** Workload 3, Other 2, Awaiting information 1; compliant, overdue and pending attempts across the stages. */
function slaEvaluations() {
  const attempts = [
    closedAttempt(6001, 'qa_lead_review'),
    closedAttempt(6002, 'qa_lead_review'),
    closedAttempt(6003, 'qa_lead_review'),
    closedAttempt(6004, 'qa_lead_review', { breach: BREACH.workload() }),
    closedAttempt(6005, 'qa_lead_review', { breach: BREACH.workload() }),
    closedAttempt(6006, 'qas_submission'),
    closedAttempt(6007, 'qas_submission'),
    closedAttempt(6008, 'qas_submission', { breach: BREACH.workload() }),
    closedAttempt(6009, 'ops_coaching'),
    closedAttempt(6010, 'ops_coaching', { breach: BREACH.other() }),
    closedAttempt(6011, 'qa_lead_verification', { breach: BREACH.other() }),
    closedAttempt(6012, 'qas_rework', { breach: BREACH.awaiting() }),
    openAttempt(6013, 'qa_lead_review', { overdue: true }),
    openAttempt(6014, 'qa_lead_review'),
  ];
  return attempts.map((attempt, i) => {
    const id = `EV-${6100 + i}`;
    return rptEvaluation({
      id,
      status: attempt.closedAtIso ? 'closed' : 'submitted',
      versions: [rptContent({ mrn: `TST-${6100 + i}-0001`, encounterLocal: '2026-09-18T10:30' })],
      slaAttempts: [attempt],
    });
  });
}

/** An active case whose tier comes from the Critical override (count 2, newest occurrence Critical). */
function criticalOverrideCase() {
  return recurrenceCaseRecord({
    id: `RC-${testUlid(1399)}`,
    status: 'open',
    careNavigatorId: CN_B,
    flagCode: 'CF-01',
    flagKind: 'critical_failure',
    flagNameSnapshot: 'Unsafe advice given',
    severity: 'critical',
    identityKey: `${PROGRAM_CODE}|${CN_B}|CF-01`,
    computedActionKey: 'immediate_leadership',
    requiredActionKey: 'immediate_leadership',
  });
}

const OPS_NAMES = Object.freeze({ [USERS.opsA.id]: 'Zora Test Ops', [USERS.opsB.id]: 'Abel Test Ops' });

function usersOf() {
  return Object.values(USERS).map((user) => ({ ...user, name: OPS_NAMES[user.id] ?? user.name }));
}

/** Every chart's data in one store: weekly scores, the population world, SLA attempts and recurrence cases. */
function pageWorld({ withOverride = true } = {}) {
  const world = populationWorld();
  const evaluations = [
    ...weeks({ '2026-08-17': [85, 80, 76] }),
    ...weeks({ '2026-09-07': [92, 80, 70, 60], '2026-09-14': [88, 78, 66], '2026-09-21': [91, 62, 86] }),
    ...world.evaluations,
    ...slaEvaluations(),
  ];
  const recurrenceCases = [...world.recurrenceCases, ...(withOverride ? [criticalOverrideCase()] : [])];
  return { ...snapshotOf({ evaluations, recurrenceCases }), users: usersOf() };
}

/** CN_A (named Zed) rated L1 5 and L2 3 on three evaluations; CN_B (named Abe) L1 4 and L2 2 on two. */
function heatmapWorld() {
  const ratings = (l1, l2) => ({
    L1: resultEntry(l1, { nameSnapshot: 'Greeting and verification', weightSnapshot: 50 }),
    L2: resultEntry(l2, { nameSnapshot: 'Needs assessment', weightSnapshot: 50 }),
  });
  const evaluations = [
    ...weeks({ '2026-09-14': [90, 88], '2026-09-21': [86] }, { careNavigatorId: CN_A, careNavigatorNameSnapshot: 'Zed Navigator', results: ratings(5, 3) }),
    ...weeks({ '2026-09-14': [72], '2026-09-21': [70] }, { careNavigatorId: CN_B, careNavigatorNameSnapshot: 'Abe Navigator', results: ratings(4, 2) }),
  ];
  return snapshotOf({ evaluations });
}

const NAVIGATOR_NAMES = Object.freeze({ [CN_A]: 'Zed Navigator', [CN_B]: 'Abe Navigator' });

/** Each stage's SLA by stage figures, from the shared module. */
function stageFiguresOf(snapshot) {
  const pendingRows = rowsArray(drillAt({ key: 'sla.outcome', params: { outcome: 'pending' }, part: 'population', ...PERIOD, programCodes: [...PROGRAMS] }, snapshot, admin()));
  return SLA_STAGE_TYPES.map((stageType) => {
    const rate = (which) => valueOf('sla.stage_compliance', snapshot, admin(), { params: { stageType, rate: which }, period: PERIOD, programCodes: [...PROGRAMS] });
    const finalized = rate('finalized');
    const includingOpen = rate('including_open');
    return {
      stageType,
      finalized,
      includingOpen,
      closedCompliant: finalized.numerator,
      closedNoncompliant: finalized.denominator - finalized.numerator,
      openNoncompliant: includingOpen.denominator - finalized.denominator,
      pending: pendingRows.filter((row) => row.stageType === stageType).length,
    };
  });
}

// ---------------------------------------------------------------------------
// Library and rendering technology

describe('chart library', () => {
  // @spec RPT-CHART-001
  it('pins Recharts 3.11.3 with react-is at the installed React version, and draws the reporting charts with it', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.dependencies.recharts).toBe('3.11.3');
    expect(pkg.dependencies['react-is']).toBe(pkg.dependencies.react);
    const installed = (name) => JSON.parse(readFileSync(path.join(ROOT, 'node_modules', name, 'package.json'), 'utf8')).version;
    expect(installed('recharts')).toBe('3.11.3');
    expect(installed('react-is')).toBe(installed('react'));

    for (const key of RECHARTS_KEYS) {
      const source = readFileSync(path.join(ROOT, 'src/insights/charts', FILE_NAMES[key]), 'utf8');
      expect(source, key).toMatch(/from ['"]recharts['"]/);
    }
  });

  // @spec RPT-CHART-002, RPT-CHART-051, RPT-CHART-052
  it('draws the rubric heatmap, the recurrence tiers, the team load and the table sparklines as custom SVG, without Recharts', () => {
    const heatmapSource = readFileSync(path.join(ROOT, 'src/insights/charts/RubricHeatmap.jsx'), 'utf8');
    const sparklineSource = readFileSync(path.join(ROOT, 'src/ui/charts/Sparkline.jsx'), 'utf8');
    expect(heatmapSource).not.toMatch(/['"]recharts['"]/);
    expect(sparklineSource).not.toMatch(/['"]recharts['"]/);
    for (const file of ['RecurrenceTiers.jsx', 'OpsTeamLoad.jsx']) expect(readFileSync(path.join(ROOT, 'src/insights/charts', file), 'utf8'), file).not.toMatch(/['"]recharts['"]/);

    const { figure } = renderChart('rubric_heatmap', chartOf('rubric_heatmap', heatmapWorld()));
    expect(figure.querySelector('svg')).not.toBeNull();
    expect(figure.querySelector('.recharts-wrapper, .recharts-surface')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Headline, subtitle and plain name

describe('chart text from the shared module', () => {
  // @spec RPT-CHART-032
  it('returns every chart with its plain name, its headline or null, and its statistical subtitle', () => {
    expect(CHART_KEYS).toEqual(expect.arrayContaining(KEYS));
    const snapshot = pageWorld();
    for (const key of KEYS) {
      const chart = chartOf(key, snapshot);
      expect(chart.key, key).toBe(key);
      expect(typeof chart.name, key).toBe('string');
      expect(chart.name.length, key).toBeGreaterThan(0);
      expect(chart.headline === null || (typeof chart.headline === 'string' && chart.headline.length > 0), key).toBe(true);
      expect(typeof chart.subtitle, key).toBe('string');
      expect(chart.subtitle.length, key).toBeGreaterThan(0);
    }
  });

  // @spec RPT-CHART-003
  it('computes each headline deterministically from the chart data, whatever the browser clock says', () => {
    const snapshot = pageWorld();
    for (const key of KEYS) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2027-05-03T12:00:00.000Z'));
      const later = chartOf(key, snapshot);
      vi.setSystemTime(new Date('2025-11-20T12:00:00.000Z'));
      const earlier = chartOf(key, snapshot);
      vi.useRealTimers();
      expect(later.headline, key).toBe(earlier.headline);
      expect(later.subtitle, key).toBe(earlier.subtitle);
      expect(chartOf(key, snapshot)).toEqual(later);
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-003
  it('shows the headline as the chart title, with the plain name above it', () => {
    const snapshot = pageWorld();
    for (const key of KEYS) {
      const chart = chartOf(key, snapshot);
      if (chart.headline === null) continue;
      const { figure, unmount } = renderChart(key, chart);
      const heading = within(figure).getByRole('heading', { level: 2 });
      expect(heading, key).toHaveTextContent(chart.headline);
      expect(figure, key).toHaveTextContent(chart.name);
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-004
  it('states the resolved period and n in the subtitle of every period chart, and n in every subtitle', () => {
    const snapshot = pageWorld();
    const { fromDate, toDate } = resolvedPeriod();
    for (const key of KEYS) {
      const chart = chartOf(key, snapshot);
      expect(chart.subtitle, key).toMatch(/n = \d+/);
      // The period in words (formatPeriod, UI-DS-FMT-031), never the raw keys.
      if (PERIOD_KEYS.includes(key)) expect(chart.subtitle, key).toContain(formatPeriod({ fromDate, toDate }));
      expect(chart.subtitle, key).not.toContain(fromDate);
      const { figure, unmount } = renderChart(key, chart);
      expect(figure, key).toHaveTextContent(chart.subtitle);
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-005, RPT-CHART-032
  it('uses the plain name as the title and states no change while the figure is null', () => {
    const empty = { ...snapshotOf({ evaluations: [], recurrenceCases: [] }), users: usersOf() };
    for (const key of NULL_FIGURE_KEYS) {
      const chart = chartOf(key, empty);
      expect(chart.headline, key).toBeNull();
      const { figure, unmount } = renderChart(key, chart);
      const heading = within(figure).getByRole('heading', { level: 2 });
      expect(heading.textContent.trim(), key).toBe(chart.name);
      expect(heading, key).not.toHaveTextContent(/\b(up|down)\b/);
      unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// Data table, tokens, colour and drill-down

describe('data table, tokens and drill-down on every chart', () => {
  // @spec RPT-CHART-006
  it('offers a data table toggle on every chart, rendering an accessible table with header cells', async () => {
    const snapshot = pageWorld();
    for (const key of KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      expect(within(figure).queryByRole('table'), key).toBeNull();
      const table = await openDataTable(figure);
      expect(table.querySelectorAll('th[scope]').length, key).toBeGreaterThan(0);
      expect(bodyRows(table).length, key).toBeGreaterThan(0);
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-007, RPT-CHART-009
  it('paints every chart only with theme tokens, never a literal colour', () => {
    const allowed = /^(none|transparent|currentColor|var\(--[a-z0-9-]+\)|url\(#[^)]+\))$/;
    const snapshot = pageWorld();
    for (const key of KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      for (const element of figure.querySelectorAll('svg [fill], svg [stroke], svg [stop-color]')) {
        for (const attribute of ['fill', 'stroke', 'stop-color']) {
          const value = element.getAttribute(attribute);
          if (value != null) expect(value, `${key} ${element.tagName} ${attribute}`).toMatch(allowed);
        }
      }
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-009
  it('writes no literal colour in the chart sources', () => {
    for (const { file, text } of sourceFiles('src/insights/charts')) {
      expect(text, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![-\w])/);
      expect(text, file).not.toMatch(/\b(rgba?|hsla?|oklch|oklab)\(/);
    }
  });

  // @spec RPT-CHART-007, RPT-CHART-008
  it('fills each classification segment with its chart token and labels it, so colour is never the only cue', () => {
    const { figure } = renderChart('classification_mix', chartOf('classification_mix', pageWorld()));
    const marks = marksOf(figure);
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) expect(fillOf(mark.element)).toBe(VIZ_FILL[mark.target.params.classification]);
    const plotText = plot(figure).textContent;
    for (const classification of STACK_ORDER) expect(plotText).toContain(CLASSIFICATION_LABELS[classification]);
  });

  // @spec RPT-CHART-008
  it('names each SLA by stage segment with its count above its bar, and the overdue queue aging bar by its tick', () => {
    const snapshot = pageWorld();
    const figures = stageFiguresOf(snapshot);
    const { figure, unmount } = renderChart('sla_by_stage', chartOf('sla_by_stage', snapshot));
    const plotText = plot(figure).textContent;
    let named = 0;
    for (const stage of figures) {
      for (const [name, count] of [['Closed Compliant', stage.closedCompliant], ['Closed Noncompliant', stage.closedNoncompliant], ['Open Noncompliant', stage.openNoncompliant]]) {
        if (count > 0) {
          expect(plotText, `${stage.stageType} ${name}`).toContain(`${name} ${count}`);
          named += 1;
        }
      }
    }
    // The fixture holds every kind of segment, so each kind is named somewhere.
    for (const name of ['Closed Compliant', 'Closed Noncompliant', 'Open Noncompliant']) expect(plotText).toContain(name);
    expect(named).toBeGreaterThan(3);
    unmount();

    const aging = renderChart('queue_aging', chartOf('queue_aging', snapshot));
    const overdueMark = marksOf(aging.figure).find((mark) => mark.target.group === 'overdue');
    expect(fillOf(overdueMark.element)).toBe('var(--status-danger-fg)');
    expect(tickTexts(aging.figure.querySelector('.recharts-xAxis-tick-labels'))[0]).toMatch(/overdue/i);
  });

  // @spec RPT-CHART-033
  it('paints the SLA by stage label lines over an 8 px --surface halo and each hatched count over a halo in its segment colour', () => {
    const { figure } = renderChart('sla_by_stage', chartOf('sla_by_stage', pageWorld()));
    const lines = [...figure.querySelectorAll('[data-slot="stage-labels"] text')];
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      expect(line.getAttribute('stroke')).toBe('var(--surface)');
      expect(Number(line.getAttribute('stroke-width'))).toBeGreaterThanOrEqual(8);
      expect(line.getAttribute('paint-order')).toBe('stroke');
    }
    const hatchedCounts = [...figure.querySelectorAll('[data-slot="segment-count"][data-segment="openNoncompliant"]')];
    expect(hatchedCounts.length).toBeGreaterThan(0);
    for (const count of hatchedCounts) {
      expect(count.getAttribute('stroke')).toBe('var(--status-warning-fg)');
      expect(Number(count.getAttribute('stroke-width'))).toBeGreaterThanOrEqual(4);
      expect(count.getAttribute('paint-order')).toBe('stroke');
    }
    for (const count of figure.querySelectorAll('[data-slot="segment-count"]:not([data-segment="openNoncompliant"])')) expect(count.getAttribute('stroke')).toBeNull();
  });

  // @spec RPT-CHART-007
  it('draws the heatmap from the 0.15 to 0.75 ramp and the small-sample corner marker from --viz-small-n', () => {
    const snapshot = heatmapWorld();
    const { figure } = renderChart('rubric_heatmap', chartOf('rubric_heatmap', snapshot));
    const cells = marksOf(figure).filter((mark) => mark.target.key === 'rubric.care_navigator_avg_rating');
    const filled = cells.map((cell) => ({ ...cell.target.params, rect: cell.element.querySelector('rect') }));
    for (const cell of filled) expect(cell.rect.getAttribute('fill')).toBe('var(--viz-cat-2)');
    const opacity = (careNavigatorId, rubricCode) => Number(filled.find((c) => c.careNavigatorId === careNavigatorId && c.rubricCode === rubricCode).rect.getAttribute('fill-opacity'));
    // Zed rates L1 5 and L2 3, Abe L1 4 and L2 2: the lower rating has the stronger fill.
    expect(opacity(CN_A, 'L2')).toBeGreaterThan(opacity(CN_A, 'L1'));
    expect(opacity(CN_B, 'L2')).toBeGreaterThan(opacity(CN_B, 'L1'));
    expect(opacity(CN_B, 'L2')).toBeGreaterThan(opacity(CN_A, 'L2'));
    // Rating 5 is the lightest end of the ramp (reporting design, "Heatmap ramp and small-sample marker").
    expect(opacity(CN_A, 'L1')).toBeCloseTo(0.15, 5);
    for (const cell of filled) expect(Number(cell.rect.getAttribute('fill-opacity'))).toBeLessThanOrEqual(0.75);
    const marker = figure.querySelector('[data-slot="small-n-marker"]');
    expect(marker.getAttribute('fill')).toBe('var(--viz-small-n)');
    expect(figure.querySelector('pattern'), 'no hatch').toBeNull();
  });

  // @spec UI-DS-VIZ-001, UI-DS-VIZ-002, UI-DS-VIZ-003, UI-DS-VIZ-004
  it('pairs each classification label with its marker shape in its fill: circle, diamond, triangle, octagon', () => {
    const SHAPES = Object.freeze({ meets_standard: ['circle', 0], medium: ['diamond', 4], high: ['triangle', 3], critical: ['octagon', 8] });
    const { figure } = renderChart('classification_mix', chartOf('classification_mix', pageWorld()));
    const texts = [...plot(figure).querySelectorAll('text')];
    for (const classification of STACK_ORDER) {
      const [shape, vertices] = SHAPES[classification];
      const text = texts.find((t) => t.textContent.trim() === CLASSIFICATION_LABELS[classification]);
      expect(text, classification).toBeDefined();
      const marker = text.parentElement.querySelector('[data-marker]');
      expect(marker, classification).not.toBeNull();
      expect(marker.getAttribute('data-marker'), classification).toBe(shape);
      expect(marker.getAttribute('fill'), classification).toBe(VIZ_FILL[classification]);
      let centre;
      if (shape === 'circle') {
        expect(marker.tagName.toLowerCase()).toBe('circle');
        centre = { x: Number(marker.getAttribute('cx')), y: Number(marker.getAttribute('cy')), right: Number(marker.getAttribute('cx')) + Number(marker.getAttribute('r')) };
      } else {
        expect(marker.tagName.toLowerCase(), classification).toBe('polygon');
        const points = marker.getAttribute('points').trim().split(/\s+/).map((pair) => pair.split(',').map(Number));
        expect(points, classification).toHaveLength(vertices);
        const xs = points.map(([x]) => x);
        const ys = points.map(([, y]) => y);
        centre = { y: (Math.min(...ys) + Math.max(...ys)) / 2, right: Math.max(...xs) };
      }
      // Beside its label: on the label's line, just before it.
      expect(Math.abs(centre.y - Number(text.getAttribute('y'))), classification).toBeLessThanOrEqual(3);
      expect(centre.right, classification).toBeLessThan(Number(text.getAttribute('x')));
    }
  });

  // @spec UI-DS-VIZ-009
  it('draws a 1 px --border-control zero baseline on a shipped chart whose value axis includes zero', () => {
    const { figure } = renderChart('classification_mix', chartOf('classification_mix', pageWorld()));
    const zeroTick = [...figure.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].find((tick) => tick.textContent.trim() === '0%');
    expect(zeroTick).toBeDefined();
    const baseline = figure.querySelector('.recharts-xAxis .recharts-cartesian-axis-line');
    expect(baseline).not.toBeNull();
    expect(baseline.getAttribute('stroke')).toBe('var(--border-control)');
    expect(['1', null]).toContain(baseline.getAttribute('stroke-width'));
    expect(Number(baseline.getAttribute('y1'))).toBe(Number(baseline.getAttribute('y2')));
    expect(Math.abs(Number(baseline.getAttribute('y1')) - Number(zeroTick.getAttribute('y')))).toBeLessThanOrEqual(1);
  });

  // @spec UI-DS-VIZ-009
  it('writes every tick of every shipped Recharts chart in --text-muted at caption size inside the tabular-number chart area, with a 1 px --border-control baseline at a value axis zero', () => {
    const snapshot = pageWorld();
    for (const key of RECHARTS_KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      expectQuietAxes(figure, key);
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-011
  it('gives every mark a drill target that decodes to a catalog figure and navigates to the drill route on click', () => {
    const snapshot = pageWorld();
    for (const key of KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      const marks = marksOf(figure);
      expect(marks.length, key).toBeGreaterThan(0);
      for (const mark of marks) {
        expect(mark.errors, key).toEqual({});
        expect(METRICS[mark.target.key], `${key} ${mark.target.key}`).toBeDefined();
      }
      fireEvent.click(marks[0].element);
      expect(window.location.hash, key).toBe(`#/insights/drill?${marks[0].query}`);
      window.history.replaceState(null, '', '/#/insights');
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-011, RPT-PERIOD-036
  it('drills a score trend point to exactly the evaluations of its week', () => {
    const snapshot = pageWorld();
    const { figure } = renderChart('score_trend', chartOf('score_trend', snapshot));
    const point = marksOf(figure).find((mark) => mark.target.fromDate === '2026-09-14');
    expect(point.target.key).toBe('quality.avg_score');

    const week = { key: 'quality.avg_score', params: {}, part: 'population', preset: 'custom', fromDate: '2026-09-14', toDate: '2026-09-20', programCodes: [...PROGRAMS] };
    const expected = evaluationIdsOf(rowsArray(drillAt(week, snapshot, admin())));
    const actual = evaluationIdsOf(rowsArray(drillAt({ ...point.target, part: point.target.part ?? 'population' }, snapshot, admin())));
    expect(actual).toEqual(expected);
    expect(actual).toHaveLength(valueOf('quality.avg_score', snapshot, admin(), { period: week, programCodes: [...PROGRAMS] }).n);

    // Activating the point opens that week's drill.
    fireEvent.click(point.element);
    expect(window.location.hash).toBe(`#/insights/drill?${point.query}`);
    window.history.replaceState(null, '', '/#/insights');
  });

  // @spec RPT-CHART-011
  it('drills a breach reason bar to exactly the attempts of its category', () => {
    const snapshot = pageWorld();
    const { figure } = renderChart('breach_reasons', chartOf('breach_reasons', snapshot));
    const bar = marksOf(figure).find((mark) => mark.target.params?.breachCategoryId === CATEGORY.workload.id);
    expect(bar.target.key).toBe('sla.breaches_by_category');

    const figureTarget = { key: 'sla.breaches_by_category', params: { breachCategoryId: CATEGORY.workload.id }, part: 'population', ...PERIOD, programCodes: [...PROGRAMS] };
    const ids = (result) => rowsArray(result).map((row) => row.attemptId ?? row.id).sort();
    expect(ids(drillAt(bar.target, snapshot, admin()))).toEqual(ids(drillAt(figureTarget, snapshot, admin())));

    fireEvent.click(bar.element);
    expect(window.location.hash).toBe(`#/insights/drill?${bar.query}`);
  });
});

// ---------------------------------------------------------------------------
// Grammar: legend, gridlines, forms, people

describe('chart grammar', () => {
  // @spec RPT-CHART-028, UI-DS-CHART-005
  it('labels series and segments at the marks and renders no legend', () => {
    const snapshot = pageWorld();
    for (const key of KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      expect(figure.querySelector('.recharts-legend-wrapper, .recharts-default-legend'), key).toBeNull();
      expect(within(figure).queryByRole('list', { name: /legend/i }), key).toBeNull();
      unmount();
    }
    const labelsOf = (key) => {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      const text = plot(figure).textContent;
      unmount();
      return text;
    };
    const mix = labelsOf('classification_mix');
    for (const classification of STACK_ORDER) expect(mix).toContain(CLASSIFICATION_LABELS[classification]);
    expect(labelsOf('recurrence_tiers')).toMatch(/Active[\s\S]*Resolved|Resolved[\s\S]*Active/i);
    expect(labelsOf('ops_team_load')).toMatch(/Open \d/);
    expect(labelsOf('ops_team_load')).toMatch(/Overdue \d/);
    const stages = labelsOf('sla_by_stage');
    for (const name of ['Closed Compliant', 'Closed Noncompliant', 'Open Noncompliant']) expect(stages).toContain(name);
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-030
  it('draws thin horizontal gridlines from the chart gridline token, with no plot border and no plot background', () => {
    const snapshot = pageWorld();
    for (const key of RECHARTS_KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      const horizontal = [...figure.querySelectorAll('.recharts-cartesian-grid-horizontal line')];
      expect(horizontal.length, key).toBeGreaterThan(0);
      for (const line of horizontal) {
        expect(line.getAttribute('stroke'), key).toBe('var(--viz-grid)');
        expect(['1', null], key).toContain(line.getAttribute('stroke-width'));
      }
      expect(figure.querySelectorAll('.recharts-cartesian-grid-vertical line'), key).toHaveLength(0);
      expect(figure.querySelector('.recharts-cartesian-grid-bg'), key).toBeNull();
      expect(plot(figure).getAttribute('style') ?? '', key).not.toMatch(/border|background/);
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-031
  it('renders no pie, donut, gauge, radar or 3D chart and no shadow on any mark', () => {
    const snapshot = pageWorld();
    for (const key of KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      expect(figure.querySelector('.recharts-pie, .recharts-radial-bar, .recharts-radar, .recharts-polar-grid, .recharts-funnel'), key).toBeNull();
      expect(figure.querySelector('filter, [filter], feDropShadow, feGaussianBlur'), key).toBeNull();
      for (const element of figure.querySelectorAll('svg *')) {
        expect(element.getAttribute('style') ?? '', key).not.toMatch(/shadow|perspective|rotate[XY3]/i);
        expect(element.getAttribute('class') ?? '', key).not.toMatch(/shadow/);
      }
      unmount();
    }
    for (const { file, text } of sourceFiles('src/insights')) {
      expect(text, file).not.toMatch(/\b(Pie|PieChart|RadialBar|RadialBarChart|Radar|RadarChart|Funnel|FunnelChart)\b/);
      expect(text, file).not.toMatch(/<filter\b|drop-shadow|preserve-3d|perspective\(/);
    }
  }, LOOP_TIMEOUT);

  // @spec RPT-CHART-027
  it('offers no bar chart or top list of individual Care Navigators', () => {
    expect(CHART_KEYS.filter((key) => /care_navigator|navigator|top|rank/i.test(key))).toEqual([]);
    const snapshot = pageWorld();
    const navigatorNames = ['Test Navigator One', ...Object.values(NAVIGATOR_NAMES)];
    for (const key of KEYS.filter((candidate) => candidate !== 'rubric_heatmap')) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      for (const mark of marksOf(figure)) expect(mark.target.params?.careNavigatorId, key).toBeUndefined();
      const ticks = [...figure.querySelectorAll('.recharts-cartesian-axis-tick-value')].map((tick) => tick.textContent.trim());
      for (const name of navigatorNames) expect(ticks, key).not.toContain(name);
      unmount();
    }
    for (const { file, text } of sourceFiles('src/insights')) {
      expect(text, file).not.toMatch(/top performer|leaderboard|league table|top \d+ (care )?navigators?/i);
    }
  }, LOOP_TIMEOUT);
});

// ---------------------------------------------------------------------------
// Time-series empty state

describe('time-series empty state', () => {
  // @spec RPT-CHART-012
  it('shows the classification mix empty state stating the count while fewer than 3 weeks have data', () => {
    const snapshot = snapshotOf({ evaluations: weeks({ '2026-09-14': [90, 70, 60], '2026-09-21': [88] }) });
    const { figure } = renderChart('classification_mix', chartOf('classification_mix', snapshot));
    expect(figure).toHaveTextContent('Not enough data for a trend: 2 points in this period');
    expect(marksOf(figure)).toEqual([]);
  });

  // @spec RPT-CHART-012
  it('shows the KPI tile sparkline empty state stating the count while fewer than 3 weeks of its window have data', () => {
    const snapshot = snapshotOf({ evaluations: weeks({ '2026-09-14': [90, 80, 70], '2026-09-21': [88, 84, 82] }) });
    const tile = kpiTileFor({ key: 'quality.avg_score', params: {} }, REQUEST, snapshot, admin(), OPTS);
    render(
      <HashRouterProvider>
        <KpiTile tile={tile} />
      </HashRouterProvider>,
    );
    expect(document.body).toHaveTextContent('Not enough data for a trend: 2 points');
  });
});

// ---------------------------------------------------------------------------
// Classification mix

describe('classification mix', () => {
  function mixWorld() {
    return snapshotOf({ evaluations: weeks({ '2026-09-07': [92, 80, 70, 60], '2026-09-14': [88, 78, 66], '2026-09-21': [91, 62, 86] }) });
  }

  function bucketFigures(snapshot) {
    const period = resolvedPeriod();
    const { keys } = bucketsFor(period, {});
    return keys.map((key) => ({
      key,
      byClass: Object.fromEntries(
        STACK_ORDER.map((classification) => [
          classification,
          valueOf('quality.classification_mix', snapshot, admin(), { params: { classification }, period: weekPeriod(key, period), programCodes: [...PROGRAMS] }),
        ]),
      ),
    }));
  }

  // @spec RPT-CHART-017
  it('plots the weekly classification mix as 100% stacked bars, Critical at the bottom to Meets Standard at the top', () => {
    const snapshot = mixWorld();
    const chart = chartOf('classification_mix', snapshot);
    const { figure } = renderChart('classification_mix', chart);

    const ticks = tickTexts(figure.querySelector('.recharts-yAxis-tick-labels'));
    expect(ticks.at(-1)).toBe('100%');
    // Recharts stacks its bars in declaration order from the bottom, so the
    // segments of one week appear in stack order.
    const firstWeek = marksOf(figure).filter((mark) => mark.target.fromDate === '2026-09-07');
    expect(firstWeek.map((mark) => mark.target.params.classification)).toEqual(STACK_ORDER);
  });

  // @spec RPT-CHART-006, RPT-CHART-017
  it('lists the exact weekly shares and counts in the data table, in stack order', async () => {
    const snapshot = mixWorld();
    const figures = bucketFigures(snapshot);
    const { figure } = renderChart('classification_mix', chartOf('classification_mix', snapshot));
    const table = await openDataTable(figure);

    const classColumns = STACK_ORDER.map((classification) => columnIndex(table, (text) => text === CLASSIFICATION_LABELS[classification]));
    expect(classColumns.every((index) => index > 0)).toBe(true);
    expect([...classColumns].sort((a, b) => a - b)).toEqual(classColumns);
    const rows = bodyRows(table);
    expect(rows).toHaveLength(figures.length);
    rows.forEach((row, i) => {
      STACK_ORDER.forEach((classification, c) => expect(cellAt(row, classColumns[c])).toHaveTextContent(figures[i].byClass[classification].display));
    });
  });

  // @spec RPT-CHART-013, RPT-VIEW-009
  it('shows an empty week as a gap, never as 0%, with "No data" and its reason in the data table', async () => {
    const snapshot = snapshotOf({ evaluations: weeks({ '2026-09-07': [92, 80, 70, 60], '2026-09-21': [91, 62, 86], '2026-09-28': [88, 78] }) });
    const chart = chartOf('classification_mix', snapshot);
    const empty = chart.rows.find((row) => row.key === '2026-09-14');
    expect(empty).toBeDefined();
    for (const classification of STACK_ORDER) expect(empty[classification], classification).toBeNull();

    const { figure } = renderChart('classification_mix', chart);
    expect(marksOf(figure).filter((mark) => mark.target.fromDate === '2026-09-14')).toEqual([]);
    expect(marksOf(figure).filter((mark) => mark.target.fromDate === '2026-09-07').length).toBeGreaterThan(0);

    const table = await openDataTable(figure);
    const week = bodyRows(table).find((row) => cellAt(row, 0).textContent.includes('Sep 14'));
    expect(week).toBeDefined();
    const expected = valueOf('quality.classification_mix', snapshot, admin(), { params: { classification: 'meets_standard' }, period: { preset: 'custom', fromDate: '2026-09-14', toDate: '2026-09-20' }, programCodes: [...PROGRAMS] });
    expect(expected.value).toBeNull();
    for (const classification of STACK_ORDER) {
      const cell = cellAt(week, columnIndex(table, (text) => text === CLASSIFICATION_LABELS[classification]));
      expect(cell.textContent, classification).toMatch(/^No data \(no records/);
      expect(cell.textContent, classification).not.toMatch(/\b0(\.0)?%/);
    }
  });

  // @spec RPT-CHART-017
  it('shows the counts of a week in the tooltip', () => {
    const snapshot = mixWorld();
    const chart = chartOf('classification_mix', snapshot);
    const week = bucketFigures(snapshot).find((bucket) => bucket.key === '2026-09-07');
    const row = chart.rows.find((candidate) => candidate.key === '2026-09-07');

    render(<ClassificationMixTooltip active label={row.key} payload={STACK_ORDER.map((classification) => ({ payload: row, dataKey: classification, name: classification }))} />);
    for (const classification of STACK_ORDER) {
      const { numerator } = week.byClass[classification];
      expect(document.body).toHaveTextContent(new RegExp(`${CLASSIFICATION_LABELS[classification]}\\D*\\b${numerator}\\b`));
    }
  });
});

// ---------------------------------------------------------------------------
// Rubric heatmap

describe('rubric-by-Care-Navigator heatmap', () => {
  /** The heatmap's cells (the margins may drill to other figures). */
  const heatmapCells = (figure) => marksOf(figure).filter((mark) => mark.target.key === 'rubric.care_navigator_avg_rating');

  const rating = (snapshot, careNavigatorId, rubricCode) =>
    valueOf('rubric.care_navigator_avg_rating', snapshot, admin(), { params: { careNavigatorId, rubricCode }, period: PERIOD, programCodes: [...PROGRAMS] });

  // @spec RPT-CHART-018
  it('is titled "Where coaching can help", with Care Navigators as rows in name order and rubric codes as columns', async () => {
    const snapshot = heatmapWorld();
    const chart = chartOf('rubric_heatmap', snapshot);
    expect(chart.name).toBe('Where coaching can help');
    const { figure } = renderChart('rubric_heatmap', chart);
    // The chart grammar (RPT-CHART-003, UI-DS ChartFrame): the heading holds the
    // takeaway when there is one, with the plain name above it; else the name.
    expect(figure).toHaveTextContent('Where coaching can help');
    expect(within(figure).getByRole('heading', { level: 2 })).toHaveTextContent(chart.headline ?? 'Where coaching can help');

    const table = await openDataTable(figure);
    const headers = headerTexts(table);
    expect(headers.filter((text) => /^L\d$/.test(text))).toEqual(['L1', 'L2']);
    const names = bodyRows(table).map(rowHeader).filter((name) => !/average/i.test(name));
    expect(names).toEqual(['Abe Navigator', 'Zed Navigator']);

    // The cells follow the same rows: every cell of a row belongs to its Care Navigator.
    const cells = heatmapCells(figure);
    expect(cells.map((cell) => NAVIGATOR_NAMES[cell.target.params.careNavigatorId])).toEqual(['Abe Navigator', 'Abe Navigator', 'Zed Navigator', 'Zed Navigator']);
    expect(cells.map((cell) => cell.target.params.rubricCode)).toEqual(['L1', 'L2', 'L1', 'L2']);

    bodyRows(table)
      .filter((row) => !/average/i.test(rowHeader(row)))
      .forEach((row) => {
        const careNavigatorId = rowHeader(row) === 'Abe Navigator' ? CN_B : CN_A;
        for (const rubricCode of ['L1', 'L2']) {
          const index = columnIndex(table, (text) => text === rubricCode);
          expect(cellAt(row, index)).toHaveTextContent(rating(snapshot, careNavigatorId, rubricCode).display);
        }
      });
  });

  // @spec RPT-CHART-019, RPT-CHART-008
  it('marks every cell whose n is under 3 with the corner marker, and keeps its rating written', () => {
    const snapshot = heatmapWorld();
    expect(rating(snapshot, CN_B, 'L1').n).toBe(2);
    expect(rating(snapshot, CN_A, 'L1').n).toBe(3);
    const { figure } = renderChart('rubric_heatmap', chartOf('rubric_heatmap', snapshot));

    const cells = heatmapCells(figure);
    expect(cells).toHaveLength(4);
    for (const cell of cells) {
      const { careNavigatorId, rubricCode } = cell.target.params;
      const marked = cell.element.querySelector('[data-slot="small-n-marker"]') != null;
      expect(marked, `${NAVIGATOR_NAMES[careNavigatorId]} ${rubricCode}`).toBe(rating(snapshot, careNavigatorId, rubricCode).n < 3);
    }
    expect(figure.textContent).toMatch(/fewer than 3 ratings/);
  });

  // @spec RPT-PROFILE-018
  it('links each Care Navigator name to the profile for a viewer who may open it, and keeps it plain otherwise', async () => {
    const snapshot = heatmapWorld();
    const chart = chartOf('rubric_heatmap', snapshot);
    const lead = renderChart('rubric_heatmap', chart, { capabilities: capabilitiesFor('qa_lead') });
    expect(capabilitiesFor('qa_lead')).toContain('careNavigator.profile.read');
    const svgTargets = [...lead.figure.querySelectorAll('[data-profile-link]')].map((element) => element.getAttribute('data-profile-link'));
    expect(svgTargets).toEqual([`#/care-navigators/${CN_B}`, `#/care-navigators/${CN_A}`]);
    fireEvent.click(lead.figure.querySelector(`[data-profile-link="#/care-navigators/${CN_A}"]`));
    expect(window.location.hash).toBe(`#/care-navigators/${CN_A}`);
    window.history.replaceState(null, '', '/#/insights');
    const table = await openDataTable(lead.figure);
    expect(within(table).getByRole('link', { name: 'Zed Navigator' })).toHaveAttribute('href', `#/care-navigators/${CN_A}`);
    expect(within(table).getByRole('link', { name: 'Abe Navigator' })).toHaveAttribute('href', `#/care-navigators/${CN_B}`);
    lead.unmount();

    const plain = renderChart('rubric_heatmap', chart, { capabilities: [] });
    expect(plain.figure.querySelector('[data-profile-link]')).toBeNull();
    const plainTable = await openDataTable(plain.figure);
    expect(within(plainTable).queryByRole('link', { name: /Navigator/ })).toBeNull();
    expect(plainTable).toHaveTextContent('Zed Navigator');
  });

  // @spec UI-DS-VIZ-009
  it('writes its column headers and plain row names in --text-muted at caption size, and a linked row name in the link colour', () => {
    const chart = chartOf('rubric_heatmap', heatmapWorld());
    const names = ['Zed Navigator', 'Abe Navigator'];
    const nameTexts = (figure) => [...figure.querySelectorAll('svg text')].filter((t) => names.includes(t.textContent.trim()));

    const plain = renderChart('rubric_heatmap', chart, { capabilities: [] });
    expect(nameTexts(plain.figure)).toHaveLength(2);
    for (const t of nameTexts(plain.figure)) {
      expect(t.getAttribute('fill'), t.textContent).toBe('var(--text-muted)');
      expect(String(t.getAttribute('font-size')), t.textContent).toBe('12');
    }
    const headers = [...plain.figure.querySelectorAll('svg text')].filter((t) => /^L\d+$/.test((t.lastChild?.textContent ?? '').trim()));
    expect(headers.length).toBeGreaterThan(0);
    for (const t of headers) expect(t.getAttribute('fill'), t.textContent).toBe('var(--text-muted)');
    plain.unmount();

    // A profile link is exempt: the link colour marks it as one (design-system Decisions, "Linked axis names").
    const lead = renderChart('rubric_heatmap', chart, { capabilities: capabilitiesFor('qa_lead') });
    for (const t of nameTexts(lead.figure)) {
      expect(t.closest('[data-profile-link]'), t.textContent).not.toBeNull();
      expect(t.getAttribute('fill'), t.textContent).toBe('var(--brand)');
      expect(String(t.getAttribute('font-size')), t.textContent).toBe('12');
    }
  });

  // @spec RPT-CHART-020
  it('shows row and column averages in its margins', async () => {
    const snapshot = heatmapWorld();
    const { figure } = renderChart('rubric_heatmap', chartOf('rubric_heatmap', snapshot));
    const columnAverage = (rubricCode) => valueOf('rubric.avg_rating', snapshot, admin(), { params: { rubricCode }, period: PERIOD, programCodes: [...PROGRAMS] });

    // Every rating of a Care Navigator is the same, so any averaging gives 4.0 (Zed) and 3.0 (Abe).
    const svgText = plot(figure).textContent;
    for (const text of ['4.0', '3.0', columnAverage('L1').value.toFixed(1), columnAverage('L2').value.toFixed(1)]) expect(svgText).toContain(text);

    const table = await openDataTable(figure);
    const averageColumn = columnIndex(table, (text) => /average/i.test(text));
    expect(averageColumn).toBeGreaterThan(0);
    const rows = bodyRows(table);
    expect(cellAt(rows.find((row) => rowHeader(row) === 'Zed Navigator'), averageColumn)).toHaveTextContent('4.0');
    expect(cellAt(rows.find((row) => rowHeader(row) === 'Abe Navigator'), averageColumn)).toHaveTextContent('3.0');
    const averageRow = rows.find((row) => /average/i.test(rowHeader(row)));
    for (const rubricCode of ['L1', 'L2']) {
      expect(cellAt(averageRow, columnIndex(table, (text) => text === rubricCode))).toHaveTextContent(columnAverage(rubricCode).value.toFixed(1));
    }
  });
});

describe('no-data figures on the heatmap and SLA by stage', () => {
  // @spec RPT-VIEW-009
  it('writes "No data" with its reason in a heatmap cell and margin with no ratings, and in its data table', async () => {
    // Abe Navigator was never rated on L2 and nobody on L3 (N/A), so those cells and the L3 average have no data.
    const evaluations = [
      ...weeks(
        { '2026-09-14': [90, 88], '2026-09-21': [86] },
        {
          careNavigatorId: CN_A,
          careNavigatorNameSnapshot: 'Zed Navigator',
          results: { L1: resultEntry(5), L2: resultEntry(3, { nameSnapshot: 'Needs assessment' }), L3: resultEntry('na', { nameSnapshot: 'Closing' }) },
        },
      ),
      ...weeks({ '2026-09-14': [72], '2026-09-21': [70] }, { careNavigatorId: CN_B, careNavigatorNameSnapshot: 'Abe Navigator', results: { L1: resultEntry(4) } }),
    ];
    const chart = chartOf('rubric_heatmap', snapshotOf({ evaluations }));
    const empty = [
      ...chart.rows.flatMap((row) => [...Object.values(row.cells ?? {}), row.average]),
      ...(chart.columns ?? []).map((column) => column.average),
    ].filter((figure) => figure && !figure.error && figure.value === null);
    expect(empty.length, 'the fixture has figures with no data').toBeGreaterThan(0);

    const { figure } = renderChart('rubric_heatmap', chart);
    const drawn = [...figure.querySelectorAll('svg [data-slot="no-data"]')].map((t) => t.textContent.replace(/\s+/g, ' ').trim());
    expect(drawn.length, 'every no-data figure is drawn with its reason').toBe(empty.length);
    for (const text of drawn) expect(text).toMatch(/^No data ?(no records|too few records)$/);
    expect(figure.querySelector('svg').textContent).not.toMatch(/No data(?! ?\(?(no records|too few records))/);

    const table = await openDataTable(figure);
    expect(table).toHaveTextContent('No data (no records)');
  });

  // @spec RPT-VIEW-009
  it('writes "No data" with its reason in the rate line of a stage with no finalized attempt', () => {
    // The heatmap world's evaluations carry no QA Lead stage attempts.
    const snapshot = heatmapWorld();
    const figures = stageFiguresOf(snapshot);
    const { figure } = renderChart('sla_by_stage', chartOf('sla_by_stage', snapshot));
    const labels = [...plot(figure).querySelectorAll('[data-slot="stage-labels"]')].map((g) => g.textContent);
    const emptyStages = figures.filter((stage) => stage.finalized.value === null);
    expect(emptyStages.length, 'a stage with no finalized attempt').toBeGreaterThan(0);
    const reason = /No data \((?:no records, )?zero denominator\)/;
    expect(labels.filter((text) => new RegExp(`^Finalized ${reason.source}`).test(text))).toHaveLength(emptyStages.length);
    expect(labels.join(' ')).not.toMatch(/No data(?! \()/);
  });
});

// ---------------------------------------------------------------------------
// SLA by stage and breach reasons

describe('SLA by stage', () => {
  // @spec RPT-CHART-021
  it('draws one horizontal stacked bar per stage, in stage order, labelled with both compliance rates', () => {
    const snapshot = pageWorld();
    const figures = stageFiguresOf(snapshot);
    const { figure } = renderChart('sla_by_stage', chartOf('sla_by_stage', snapshot));

    expect(tickTexts(figure.querySelector('.recharts-yAxis-tick-labels'))).toEqual(SLA_STAGE_TYPES.map((stageType) => STAGE_LABELS[stageType]));
    const plotText = plot(figure).textContent;
    for (const stage of figures) {
      if (stage.finalized.denominator > 0) expect(plotText, stage.stageType).toContain(stage.finalized.display);
      if (stage.includingOpen.denominator > 0) expect(plotText, stage.stageType).toContain(stage.includingOpen.display);
    }
    expect(plotText).toMatch(/Pending/);
    for (const stage of figures) expect(plotText, stage.stageType).toContain(`Pending ${stage.pending}`);
  });

  // @spec RPT-CHART-021, RPT-CHART-006
  it('lists closed Compliant, closed Noncompliant, open Noncompliant and the Pending count per stage', async () => {
    const snapshot = pageWorld();
    const figures = stageFiguresOf(snapshot);
    // The fixture holds every kind of segment.
    const review = figures.find((stage) => stage.stageType === 'qa_lead_review');
    expect(review.closedNoncompliant).toBeGreaterThan(0);
    expect(review.openNoncompliant).toBeGreaterThan(0);
    expect(review.pending).toBeGreaterThan(0);

    const { figure } = renderChart('sla_by_stage', chartOf('sla_by_stage', snapshot));
    const table = await openDataTable(figure);
    const compliant = columnIndex(table, (text) => /compliant/i.test(text) && !/noncompliant/i.test(text));
    const closedLate = columnIndex(table, (text) => /noncompliant/i.test(text) && /closed/i.test(text));
    const openLate = columnIndex(table, (text) => /noncompliant/i.test(text) && /open/i.test(text));
    const pending = columnIndex(table, (text) => /pending/i.test(text));
    expect([compliant, closedLate, openLate, pending].every((index) => index > 0)).toBe(true);

    const rows = bodyRows(table);
    expect(rows.map(rowHeader)).toEqual(SLA_STAGE_TYPES.map((stageType) => STAGE_LABELS[stageType]));
    rows.forEach((row, i) => {
      const stage = figures[i];
      expect(cellAt(row, compliant).textContent.trim(), stage.stageType).toBe(String(stage.closedCompliant));
      expect(cellAt(row, closedLate).textContent.trim(), stage.stageType).toBe(String(stage.closedNoncompliant));
      expect(cellAt(row, openLate).textContent.trim(), stage.stageType).toBe(String(stage.openNoncompliant));
      expect(cellAt(row, pending).textContent.trim(), stage.stageType).toBe(String(stage.pending));
    });
  });
});

describe('breach reasons', () => {
  // @spec RPT-CHART-022
  it('plots breaches by category as horizontal bars in descending count order', async () => {
    const snapshot = pageWorld();
    const categories = [CATEGORY.workload, CATEGORY.awaitingInformation, CATEGORY.other]
      .map((category) => valueOf('sla.breaches_by_category', snapshot, admin(), { params: { breachCategoryId: category.id }, period: PERIOD, programCodes: [...PROGRAMS] }))
      .sort((a, b) => b.value - a.value);
    expect(categories.map((value) => value.value)).toEqual([3, 2, 1]);

    const { figure } = renderChart('breach_reasons', chartOf('breach_reasons', snapshot));
    expect(tickTexts(figure.querySelector('.recharts-yAxis-tick-labels'))).toEqual(categories.map((value) => value.label));
    expect(marksOf(figure).map((mark) => mark.target.params.breachCategoryId)).toEqual(categories.map((value) => value.params.breachCategoryId));

    const rows = bodyRows(await openDataTable(figure));
    expect(rows.map(rowHeader)).toEqual(categories.map((value) => value.label));
    rows.forEach((row, i) => expect(row).toHaveTextContent(String(categories[i].value)));
  });
});

// ---------------------------------------------------------------------------
// Recurrence tiers, Operations team load, queue aging

describe('recurrence tiers', () => {
  function tierFigures(snapshot) {
    return TIER_KEYS.map((tierKey) => valueOf('recur.active_by_tier', snapshot, admin(), { params: { tierKey }, period: PERIOD, programCodes: [...PROGRAMS] }));
  }

  // @spec RPT-CHART-023
  it('plots grouped bars per tier for active cases now and cases resolved in the period', async () => {
    const snapshot = pageWorld();
    const active = tierFigures(snapshot);
    const resolved = valueOf('recur.resolved', snapshot, admin(), { period: PERIOD, programCodes: [...PROGRAMS] });
    const { figure } = renderChart('recurrence_tiers', chartOf('recurrence_tiers', snapshot));

    // Two bars per tier (active now, resolved in the period), each tier's name on its own line above them.
    const tiers = [...figure.querySelectorAll('[data-tier]')];
    expect(tiers).toHaveLength(TIER_KEYS.length);
    for (const tier of tiers) expect([...tier.querySelectorAll('[data-slot="tier-bar"]')].map((bar) => bar.getAttribute('data-series'))).toEqual(['active', 'resolved']);

    const table = await openDataTable(figure);
    const activeColumn = columnIndex(table, (text) => /active/i.test(text));
    const resolvedColumn = columnIndex(table, (text) => /resolved/i.test(text));
    const rows = bodyRows(table);
    expect(rows).toHaveLength(TIER_KEYS.length);
    rows.forEach((row, i) => expect(cellAt(row, activeColumn).textContent.trim(), TIER_KEYS[i]).toBe(String(active[i].value)));
    const resolvedTotal = rows.reduce((sum, row) => sum + Number(cellAt(row, resolvedColumn).textContent.trim()), 0);
    expect(resolvedTotal).toBe(resolved.value);
  });

  // @spec RPT-CHART-023
  it('marks a tier holding an active case raised by the Critical override, and only then', () => {
    const { figure, unmount } = renderChart('recurrence_tiers', chartOf('recurrence_tiers', pageWorld({ withOverride: true })));
    expect(plot(figure)).toHaveTextContent(/Critical override/);
    unmount();

    const without = renderChart('recurrence_tiers', chartOf('recurrence_tiers', pageWorld({ withOverride: false })));
    expect(plot(without.figure)).not.toHaveTextContent(/Critical override/);
  });
});

describe('Operations team load', () => {
  // @spec RPT-CHART-024
  it('plots open coaching and overdue as one bar group per Operational Personnel user, in name order', async () => {
    const snapshot = pageWorld();
    const people = [USERS.opsA, USERS.opsB]
      .map((user) => ({
        name: OPS_NAMES[user.id],
        openCoaching: valueOf('ops.open_coaching', snapshot, admin(), { params: { opsUserId: user.id }, period: PERIOD, programCodes: [...PROGRAMS] }),
        overdue: valueOf('ops.overdue', snapshot, admin(), { params: { opsUserId: user.id }, period: PERIOD, programCodes: [...PROGRAMS] }),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // Name order differs from ID order in this fixture.
    expect(people.map((person) => person.name)).toEqual(['Abel Test Ops', 'Zora Test Ops']);

    const { figure } = renderChart('ops_team_load', chartOf('ops_team_load', snapshot));
    const names = [...figure.querySelectorAll('[data-person] > p')].map((p) => p.textContent.trim());
    expect(names.filter((text) => Object.values(OPS_NAMES).includes(text))).toEqual(people.map((person) => person.name));

    const table = await openDataTable(figure);
    const open = columnIndex(table, (text) => /open coaching/i.test(text));
    const overdue = columnIndex(table, (text) => /overdue/i.test(text));
    const rows = bodyRows(table);
    expect(rows.map(rowHeader)).toEqual(people.map((person) => person.name));
    rows.forEach((row, i) => {
      expect(cellAt(row, open).textContent.trim()).toBe(String(people[i].openCoaching.value));
      expect(cellAt(row, overdue).textContent.trim()).toBe(String(people[i].overdue.value));
    });
  });
});

describe('Operations team load names', () => {
  // @spec IAM-DIR-005, IAM-DIR-006
  it('names each person through the directory by user ID, marking an inactive user who still holds coaching work', async () => {
    const snapshot = pageWorld();
    const chart = chartOf('ops_team_load', snapshot);
    const held = chart.rows.find((row) => (row.openCoaching.value ?? 0) > 0);
    expect(held).toBeDefined();
    const users = usersOf().map((user) => (user.id === held.userId ? { ...user, status: 'inactive' } : user));
    const bootSnapshot = { bootstrap: { users } };
    const directory = { subscribe: () => () => {}, getSnapshot: () => bootSnapshot };
    const { figure } = renderChart('ops_team_load', chart, { boot: directory });
    const name = `${OPS_NAMES[held.userId]} (inactive)`;
    expect([...figure.querySelectorAll('[data-person] > p')].map((p) => p.textContent.trim())).toContain(name);
    const table = await openDataTable(figure);
    expect(bodyRows(table).map(rowHeader)).toContain(name);
    const other = chart.rows.find((row) => row.userId !== held.userId);
    expect(bodyRows(table).map(rowHeader)).toContain(OPS_NAMES[other.userId]);
  });
});

describe('queue aging', () => {
  // @spec RPT-CHART-025
  it('plots sla.queue_aging as a histogram over its buckets in order', async () => {
    const snapshot = pageWorld();
    const aging = valueOf('sla.queue_aging', snapshot, admin(), { period: PERIOD, programCodes: [...PROGRAMS] });
    const groups = aging.groups ?? aging.split;
    const { figure } = renderChart('queue_aging', chartOf('queue_aging', snapshot));

    expect(figure.querySelectorAll('.recharts-bar')).toHaveLength(1);
    expect(tickTexts(figure.querySelector('.recharts-xAxis-tick-labels'))).toHaveLength(SLA_QUEUE_AGING_BUCKETS.length);
    const filled = SLA_QUEUE_AGING_BUCKETS.filter((bucket) => (groups[bucket] ?? 0) > 0);
    expect(filled.length).toBeGreaterThan(1);
    expect(marksOf(figure).map((mark) => mark.target.group)).toEqual(filled);

    const rows = bodyRows(await openDataTable(figure));
    expect(rows).toHaveLength(SLA_QUEUE_AGING_BUCKETS.length);
    rows.forEach((row, i) => expect(row.querySelector('td:last-child').textContent.trim(), SLA_QUEUE_AGING_BUCKETS[i]).toBe(String(groups[SLA_QUEUE_AGING_BUCKETS[i]] ?? 0)));
  });

  // @spec RPT-CHART-034
  it('names the x-axis ticks with the short axis names under one "Business hours left" caption, and the table rows with the long names', async () => {
    const { QUEUE_AGING_AXIS_LABELS, QUEUE_AGING_BUCKET_LABELS } = await import('@/ui/labels.js');
    const { figure } = renderChart('queue_aging', chartOf('queue_aging', pageWorld()));
    expect(tickTexts(figure.querySelector('.recharts-xAxis-tick-labels'))).toEqual(SLA_QUEUE_AGING_BUCKETS.map((bucket) => QUEUE_AGING_AXIS_LABELS[bucket]));
    const captions = [...figure.querySelectorAll('.recharts-xAxis .recharts-label, .recharts-label')].map((node) => node.textContent.trim());
    expect(captions).toContain('Business hours left');
    const rows = bodyRows(await openDataTable(figure));
    expect(rows.map((row) => row.querySelector('th, td').textContent.trim())).toEqual(SLA_QUEUE_AGING_BUCKETS.map((bucket) => QUEUE_AGING_BUCKET_LABELS[bucket]));
  });
});

// ---------------------------------------------------------------------------
// KPI tile

describe('KPI tile', () => {
  function renderTile(tile) {
    return render(
      <HashRouterProvider>
        <KpiTile tile={tile} />
      </HashRouterProvider>,
    );
  }

  // @spec RPT-CHART-026
  it('shows a score metric value, its delta and an 8-week sparkline of its weekly values', () => {
    const snapshot = pageWorld();
    const tile = kpiTileFor({ key: 'quality.avg_score', params: {} }, REQUEST, snapshot, admin(), OPTS);
    const expected = valueOf('quality.avg_score', snapshot, admin(), { period: PERIOD, programCodes: [...PROGRAMS] });
    expect(tile.value.display).toBe(expected.display);
    expect(expected.comparison.suppressed).toBeNull();

    const period = resolvedPeriod();
    const trend = trendWindow(period, { asOfIso: AS_OF_ISO, timezone: TIMEZONE });
    expect(tile.trend.label).toBe(trend.label);
    expect(tile.trend.points.map((point) => point.key)).toEqual(trend.weekKeys);
    expect(tile.trend.points).toHaveLength(8);
    tile.trend.points.forEach((point) => {
      const week = valueOf('quality.avg_score', snapshot, admin(), { period: { preset: 'custom', fromDate: point.key, toDate: addDays(point.key, 6) }, programCodes: [...PROGRAMS] });
      expect(point.value, point.key).toBe(week.value);
    });

    renderTile(tile);
    expect(document.body).toHaveTextContent(expected.display);
    const delta = Math.abs(expected.comparison.delta).toFixed(1);
    expect(document.body).toHaveTextContent(new RegExp(`(up|down|[+\\u2212-])\\s?${delta.replace('.', '\\.')}`));
    const sparkline = screen.getByRole('img', { name: new RegExp(trend.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
    expect(sparkline.tagName.toLowerCase()).toBe('svg');
  });

  // @spec RPT-CHART-026
  it('shows a rate metric value with its "x of y" and its delta', () => {
    const snapshot = pageWorld();
    const tile = kpiTileFor({ key: 'quality.meets_rate', params: {} }, REQUEST, snapshot, admin(), OPTS);
    const expected = valueOf('quality.meets_rate', snapshot, admin(), { period: PERIOD, programCodes: [...PROGRAMS] });
    renderTile(tile);
    expect(document.body).toHaveTextContent(expected.display);
    expect(expected.display).toMatch(/\(\d+ of \d+\)/);
  });

  // @spec RPT-CHART-026
  it('shows a work count with its value and no delta', () => {
    const snapshot = pageWorld();
    const tile = kpiTileFor({ key: 'queue.critical_open', params: {} }, REQUEST, snapshot, admin(), OPTS);
    expect(tile.value.comparison).toBeNull();
    renderTile(tile);
    expect(document.body).toHaveTextContent(tile.value.display);
    expect(document.body).not.toHaveTextContent(/\b(up|down)\s\d|[+−]\d|from the previous|vs\.? previous/i);
  });
});

// Showcase WCAG review A3 (SC 4.1.2, 4.1.3) and A7 (SC 1.4.11): no chart surface is an unnamed
// application Tab stop, and neighbouring stacked segments are parted by a surface gap.
describe('chart surfaces and stacked-segment gaps', () => {
  // @spec UI-DS-CHART-035
  it('renders every shipped Recharts chart with its SVG hidden from assistive technology and out of the Tab order', () => {
    const snapshot = pageWorld();
    for (const key of RECHARTS_KEYS) {
      const { figure, unmount } = renderChart(key, chartOf(key, snapshot));
      const surfaces = [...figure.querySelectorAll('svg.recharts-surface')];
      expect(surfaces.length, key).toBeGreaterThan(0);
      for (const svg of surfaces) {
        expect(svg.getAttribute('role'), key).not.toBe('application');
        expect(svg.hasAttribute('tabindex'), key).toBe(false);
        expect(svg.getAttribute('aria-hidden'), key).toBe('true');
      }
      unmount();
    }
  }, LOOP_TIMEOUT);

  // @spec UI-DS-CHART-036
  it('parts neighbouring Classification mix segments by a 2 px gap', () => {
    const { figure } = renderChart('classification_mix', chartOf('classification_mix', pageWorld()));
    const fills = new Set(Object.values(VIZ_FILL));
    const rects = [...plot(figure).querySelectorAll('rect')]
      .filter((r) => fills.has(r.getAttribute('fill')) && Number(r.getAttribute('height')) > 0)
      .map((r) => ({ x: Number(r.getAttribute('x')), y: Number(r.getAttribute('y')), h: Number(r.getAttribute('height')) }));
    const byBar = new Map();
    for (const r of rects) byBar.set(r.x, [...(byBar.get(r.x) ?? []), r]);
    let pairs = 0;
    for (const segments of byBar.values()) {
      segments.sort((a, b) => a.y - b.y);
      for (let i = 1; i < segments.length; i += 1) {
        const gap = segments[i].y - (segments[i - 1].y + segments[i - 1].h);
        expect(gap).toBeCloseTo(2, 1);
        pairs += 1;
      }
    }
    expect(pairs, 'stacked neighbours checked').toBeGreaterThan(0);
  });
});

// Critique C3, walkthrough S6: a routed-case scope says so; critique C2: a stage reads by its one name.
describe('recurrence tiers scope and stage names in headlines', () => {
  // @spec RPT-CHART-059
  it('says "routed to leadership" in the recurrence tiers headline and subtitle for the Program Director and the Operational Lead only', () => {
    const snapshot = pageWorld();
    for (const key of ['director', 'opsLead']) {
      const chart = chartOf('recurrence_tiers', snapshot, REQUEST, actorOf(key));
      expect(chart.headline, key).toMatch(/^\d+ active recurrence cases? routed to leadership; \d+ resolved in the period$/);
      expect(chart.subtitle, key).toMatch(/^Active routed cases now by tier, and routed cases resolved by case resolution date, /);
    }
    for (const key of ['admin', 'qaLead']) {
      const chart = chartOf('recurrence_tiers', snapshot, REQUEST, actorOf(key));
      expect(chart.headline, key).toMatch(/^\d+ active recurrence cases?; \d+ resolved in the period$/);
      expect(chart.subtitle, key).toMatch(/^Active cases now by tier, /);
    }
  });

  // @spec RPT-CHART-060
  it('names a stage in the SLA by stage headline exactly as its row does', () => {
    const chart = chartOf('sla_by_stage', pageWorld());
    expect(chart.headline).not.toBeNull();
    const named = Object.values(STAGE_LABELS).filter((name) => chart.headline.includes(name));
    expect(named, chart.headline).toHaveLength(1);
  });
});
