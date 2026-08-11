// @vitest-environment node
//
// The report builder's metric allow-list and the per-metric period basis of a
// report run (sub-slice 11a, area A3): BUILDER_METRICS and allowedMetricsFor
// against the Builder metrics table of
// docs/intent/reporting/reporting-design.md (Custom Report Builder, Builder
// metrics), and runReport applying the definition's period to each metric on
// its own catalog period basis, bucketing week and month groupings by each
// metric's own date key, selecting events and attempts by the evaluation
// filters on the counted version, and returning basis.periodBasis per column.
//
// Module (decision G258 of docs/research/slice11/decisions-11.md):
// src/domain/metrics/report.js exports
//   - BUILDER_METRICS: a frozen map from each groupBy key to the metric keys
//     the builder offers for it;
//   - allowedMetricsFor(groupBy): those keys;
//   - runReport(content, snapshot, actor, { now, timezone, scope }) ->
//     ReportResult, `content` being a published version's content (the
//     working-draft shape: filters, groupBy, metrics, ...). `totals[i]` and
//     `rows[].metrics[i]` are the MetricValue of `content.metrics[i]`.
// Every runReport call goes through `run` below, so a change of signature is
// made in one place.
//
// Snapshots come from tests/helpers/server/rpt-domain-fixtures.js; the
// evaluation instant is AS_OF_ISO (Monday 2026-10-05, 10:00 in New York), the
// viewer zone and every program calendar America/New_York. Times below are
// mid-day UTC, so each date key is the same day in every zone involved.
//
// Not covered here: the view and export labels of RPT-BUILD-013 (the report
// screens of 11b and the export columns of areas A10 and A11 render
// periodBasisLabel of the basis asserted here); the API half of RPT-BUILD-010
// and RPT-PERIOD-001 (tests/api/reports/report-insights-parity.test.js).
// RPT-PERIOD-001 is also asserted here on drill-downs: drillRows (an Insights
// drill-down) and drillReportCell (a report cell) select each metric's
// records on its own basis.
//
// Test data only: every ID below is made up.
import { describe, expect, it } from 'vitest';

import { computeMetrics, drillRows, METRICS, periodBasisLabel } from '../../src/domain/metrics.js';
import { allowedMetricsFor, BUILDER_METRICS, drillReportCell, runReport } from '../../src/domain/metrics/report.js';

import {
  actorOf,
  AS_OF_ISO,
  drillWorld,
  PROGRAM_CODE,
  reviewDecision,
  rptAttempt,
  rptContent,
  rptEvaluation,
  rptVersion,
  sampleParamsFor,
  snapshotOf,
  TIMEZONE,
} from '../helpers/server/rpt-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

// ---------------------------------------------------------------------------
// The Builder metrics table, transcribed from RPT-BUILD-002 to RPT-BUILD-008.

const PERIOD_GROUPINGS = Object.freeze(['none', 'program', 'week', 'month']);
const GROUP_BYS = Object.freeze(['none', 'program', 'care_navigator', 'qas', 'status', 'classification', 'encounter_type', 'rubric', 'week', 'month']);

const PERIOD_GROUPING_METRICS = Object.freeze([
  'evaluations.submitted',
  'quality.evaluations',
  'quality.awaiting_validation',
  'quality.avg_score',
  'quality.classification_mix',
  'quality.meets_rate',
  'quality.red_flag_rate',
  'quality.red_flag_occurrences',
  'quality.critical_failure_rate',
  'quality.critical_failure_occurrences',
  'review.decisions',
  'review.escalation_rate',
  'review.return_rate',
  'coaching.first_pass_acceptance',
  'coaching.returns',
  'submission.time_to_submit',
  'sla.attempts',
  'sla.finalized_compliance',
  'sla.compliance_incl_open',
  'sla.median_duration',
  'recur.opened',
  'recur.resolved',
]);

const PERSON_AND_TYPE_METRICS = Object.freeze([
  'quality.evaluations',
  'quality.avg_score',
  'quality.classification_mix',
  'quality.meets_rate',
  'quality.red_flag_rate',
  'quality.red_flag_occurrences',
  'quality.critical_failure_rate',
  'quality.critical_failure_occurrences',
]);

const CLASSIFICATION_METRICS = Object.freeze([
  'quality.evaluations',
  'quality.avg_score',
  'quality.red_flag_rate',
  'quality.red_flag_occurrences',
  'quality.critical_failure_rate',
  'quality.critical_failure_occurrences',
]);

const QAS_METRICS = Object.freeze(['evaluations.submitted', 'quality.evaluations', 'quality.avg_score', 'review.return_rate', 'submission.time_to_submit']);
const STATUS_METRICS = Object.freeze(['evaluations.submitted']);
const RUBRIC_METRICS = Object.freeze(['rubric.avg_rating', 'rubric.rated_count', 'rubric.na_count']);

/** The keys RPT-BUILD-001 names as never offered: prefixes end with a dot. */
const NEVER_OFFERED = Object.freeze([
  'queue.',
  'ops.',
  'flow.',
  'effort.',
  'groundtruth.',
  'sla.queue_aging',
  'sla.outcome',
  'recur.active_by_tier',
  'review.return_reasons',
  'review.ratings_changed',
  'review.rating_within_one',
  'review.rating_kappa',
]);

const isNeverOffered = (key) => NEVER_OFFERED.some((entry) => (entry.endsWith('.') ? key.startsWith(entry) : key === entry));
const sorted = (keys) => [...keys].sort();

// ---------------------------------------------------------------------------
// Report content and runs

/** A published version's content: unfiltered, fixed period, the given grouping and metric keys (sample params). */
function reportContent({ groupBy = 'none', keys, period = { kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30' }, filters = {} } = {}) {
  return {
    name: 'Builder metrics test',
    description: '',
    audience: 'qa_lead',
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period, ...filters },
    groupBy,
    metrics: keys.map((key) => ({ key, params: sampleParamsFor(key) })),
    chartType: 'table',
  };
}

/** runReport at AS_OF_ISO in the viewer zone (the one adapter to its signature). */
function run(content, snapshot, actor = actorOf('admin')) {
  return runReport(content, snapshot, actor, { now: AS_OF_ISO, timezone: TIMEZONE });
}

const totalValues = (result) => result.totals.map((figure) => figure.value);
const rowValues = (result) => result.rows.map((row) => [row.groupKey, row.metrics.map((figure) => figure.value)]);

/** What a figure reports, for comparing a report column with the same metric computed for an Insights page. */
const reported = ({ value, n, numerator, denominator, split, excluded, basis, drill }) => ({
  value,
  n,
  numerator,
  denominator,
  split,
  excluded,
  periodBasis: basis?.periodBasis,
  fromDate: basis?.fromDate,
  toDate: basis?.toDate,
  timezoneRule: basis?.timezoneRule,
  fingerprints: drill?.fingerprints,
});

// ---------------------------------------------------------------------------
// Fixture worlds

const ET_A = rptContent().encounterTypeId;
const ET_B = `ENT-${testUlid(512)}`;

const contentOf = (n, encounterLocal, encounterTypeId = ET_A) => ({ ...rptContent({ mrn: `TST-${n}-0001`, encounterLocal }), encounterTypeId });

const reviewAttempt = (n, closedAtIso) =>
  rptAttempt({ n, stageType: 'qa_lead_review', startedAtIso: new Date(Date.parse(closedAtIso) - 24 * 3600 * 1000).toISOString(), closedAtIso });

/**
 * Two counted evaluations whose three period bases fall on different dates:
 *   - EV-1951: encountered 2026-08-25; decided and its review attempt closed 2026-09-03;
 *   - EV-1952: encountered 2026-09-20; decided and its review attempt closed 2026-10-02.
 */
function splitBasisWorld() {
  const ev1951 = rptEvaluation({
    id: 'EV-1951',
    versions: [contentOf(1951, '2026-08-25T10:30')],
    reviewDecisions: [reviewDecision(19511, 'not_escalated', { decidedAtIso: '2026-09-03T16:00:00.000Z' })],
    slaAttempts: [reviewAttempt(19512, '2026-09-03T16:00:00.000Z')],
  });
  const ev1952 = rptEvaluation({
    id: 'EV-1952',
    versions: [contentOf(1952, '2026-09-20T10:30')],
    reviewDecisions: [reviewDecision(19521, 'not_escalated', { decidedAtIso: '2026-10-02T16:00:00.000Z' })],
    slaAttempts: [reviewAttempt(19522, '2026-10-02T16:00:00.000Z')],
  });
  return snapshotOf({ evaluations: [ev1951, ev1952] });
}

/**
 * Three September evaluations, each with one review decision and one closed
 * review attempt, for the evaluation filters:
 *   - EV-1953: closed, counted, Meets Standard, encounter type A;
 *   - EV-1954: closed, counted, High, encounter type B;
 *   - EV-1955: returned for rework, not counted; its latest version is Meets
 *     Standard with encounter type A, while the QAS's working copy (the
 *     record's `content`) already names encounter type B.
 */
function filterWorld({ project } = {}) {
  const ev1953 = rptEvaluation({
    id: 'EV-1953',
    versions: [contentOf(1953, '2026-09-08T10:30', ET_A)],
    reviewDecisions: [reviewDecision(19531, 'not_escalated', { decidedAtIso: '2026-09-10T16:00:00.000Z' })],
    slaAttempts: [reviewAttempt(19532, '2026-09-10T16:00:00.000Z')],
  });
  const ev1954 = rptEvaluation({
    id: 'EV-1954',
    versions: [rptVersion(1, { content: contentOf(1954, '2026-09-09T10:30', ET_B), score: 62, scoreClassification: 'high', effectiveSeverity: 'high' })],
    reviewDecisions: [reviewDecision(19541, 'not_escalated', { decidedAtIso: '2026-09-11T16:00:00.000Z' })],
    slaAttempts: [reviewAttempt(19542, '2026-09-11T16:00:00.000Z')],
  });
  const ev1955 = rptEvaluation({
    id: 'EV-1955',
    status: 'returned',
    versions: [contentOf(1955, '2026-09-10T10:30', ET_A)],
    workingContent: contentOf(1955, '2026-09-10T10:30', ET_B),
    reviewDecisions: [reviewDecision(19551, 'returned_for_rework', { decidedAtIso: '2026-09-12T16:00:00.000Z' })],
    slaAttempts: [reviewAttempt(19552, '2026-09-12T16:00:00.000Z')],
  });
  const snapshot = snapshotOf({ evaluations: [ev1953, ev1954, ev1955] });
  return project ? { ...snapshot, project } : snapshot;
}

const FILTER_KEYS = Object.freeze(['evaluations.submitted', 'review.decisions', 'sla.attempts']);

// ---------------------------------------------------------------------------

describe('the builder metric allow-list', () => {
  // @spec RPT-BUILD-001, SLA-RATE-004, RPT-SLA-014
  it('offers only catalog metrics with a period basis and never a present-moment, Insights-only or breach-count metric', () => {
    expect(sorted(Object.keys(BUILDER_METRICS))).toEqual(sorted(GROUP_BYS));
    expect(Object.isFrozen(BUILDER_METRICS)).toBe(true);
    const offered = new Set(GROUP_BYS.flatMap((groupBy) => allowedMetricsFor(groupBy)));
    expect(offered.size).toBeGreaterThan(0);
    for (const key of offered) {
      expect(Object.hasOwn(METRICS, key), `${key} is a catalog key`).toBe(true);
      expect(METRICS[key].periodBasis, `${key} has a period basis`).not.toBeNull();
      expect(isNeverOffered(key), `${key} is never offered`).toBe(false);
    }
    // Every catalog metric without a period basis is absent from every grouping.
    for (const [key, entry] of Object.entries(METRICS)) {
      if (entry.periodBasis == null) expect(offered.has(key), key).toBe(false);
    }
    // No grouping offers a breach count, so no report view shows one beside its two SLA rates (decision G263).
    for (const groupBy of GROUP_BYS) {
      expect(allowedMetricsFor(groupBy), groupBy).not.toContain('sla.outcome');
      expect(allowedMetricsFor(groupBy), groupBy).not.toContain('sla.breaches_by_category');
    }
  });

  // @spec RPT-BUILD-002
  it.each(PERIOD_GROUPINGS)('allows exactly the period-grouping metrics for groupBy %s', (groupBy) => {
    expect(sorted(allowedMetricsFor(groupBy))).toEqual(sorted(PERIOD_GROUPING_METRICS));
    expect(sorted(BUILDER_METRICS[groupBy])).toEqual(sorted(PERIOD_GROUPING_METRICS));
  });

  // @spec RPT-BUILD-003
  it.each(['care_navigator', 'encounter_type'])('allows exactly the quality metrics for groupBy %s', (groupBy) => {
    expect(sorted(allowedMetricsFor(groupBy))).toEqual(sorted(PERSON_AND_TYPE_METRICS));
    expect(sorted(BUILDER_METRICS[groupBy])).toEqual(sorted(PERSON_AND_TYPE_METRICS));
  });

  // @spec RPT-BUILD-004
  it('allows exactly the six classification-independent quality metrics for groupBy classification', () => {
    expect(sorted(allowedMetricsFor('classification'))).toEqual(sorted(CLASSIFICATION_METRICS));
    expect(sorted(BUILDER_METRICS.classification)).toEqual(sorted(CLASSIFICATION_METRICS));
  });

  // @spec RPT-BUILD-005
  it('never allows quality.classification_mix or quality.meets_rate for groupBy classification', () => {
    expect(allowedMetricsFor('classification')).not.toContain('quality.classification_mix');
    expect(allowedMetricsFor('classification')).not.toContain('quality.meets_rate');
    // Both stay offered for the other quality groupings, so the exclusion is the classification grouping's own.
    expect(allowedMetricsFor('care_navigator')).toEqual(expect.arrayContaining(['quality.classification_mix', 'quality.meets_rate']));
  });

  // @spec RPT-BUILD-006
  it('allows exactly evaluations.submitted, quality.evaluations, quality.avg_score, review.return_rate and submission.time_to_submit for groupBy qas', () => {
    expect(sorted(allowedMetricsFor('qas'))).toEqual(sorted(QAS_METRICS));
    expect(sorted(BUILDER_METRICS.qas)).toEqual(sorted(QAS_METRICS));
  });

  // @spec RPT-BUILD-007
  it('allows only evaluations.submitted for groupBy status', () => {
    expect([...allowedMetricsFor('status')]).toEqual(STATUS_METRICS);
    expect([...BUILDER_METRICS.status]).toEqual(STATUS_METRICS);
  });

  // @spec RPT-BUILD-008
  it('allows only the three rubric metrics for groupBy rubric', () => {
    expect(sorted(allowedMetricsFor('rubric'))).toEqual(sorted(RUBRIC_METRICS));
    expect(sorted(BUILDER_METRICS.rubric)).toEqual(sorted(RUBRIC_METRICS));
  });
});

describe('the period basis of each report column', () => {
  // @spec RPT-BUILD-009, RPT-PERIOD-001
  it("applies the definition's period to each metric on its own catalog basis", () => {
    const snapshot = splitBasisWorld();
    const keys = ['evaluations.submitted', 'quality.evaluations', 'review.decisions', 'sla.attempts'];
    const september = run(reportContent({ keys }), snapshot);
    // EV-1952 by encounter date; EV-1951's decision and attempt by decision and attempt date.
    expect(totalValues(september)).toEqual([1, 1, 1, 1]);
    const august = run(reportContent({ keys, period: { kind: 'fixed', fromDate: '2026-08-01', toDate: '2026-08-31' } }), snapshot);
    // Only EV-1951's encounter falls in August; no decision or attempt does.
    expect(totalValues(august)).toEqual([1, 1, 0, 0]);
    const october = run(reportContent({ keys, period: { kind: 'fixed', fromDate: '2026-10-01', toDate: '2026-10-31' } }), snapshot);
    expect(totalValues(october)).toEqual([0, 0, 1, 1]);
    // The same basis an Insights figure uses for the same metric and period.
    const insights = computeMetrics(
      { metrics: keys.map((key) => ({ key, params: {} })), fromDate: '2026-09-01', toDate: '2026-09-30' },
      snapshot,
      actorOf('admin'),
      { now: AS_OF_ISO, timezone: TIMEZONE },
    ).values;
    keys.forEach((key, i) => {
      expect(september.totals[i].basis.periodBasis, key).toBe(METRICS[key].periodBasis);
      expect(reported(september.totals[i]), key).toEqual(reported(insights[i]));
    });
  });

  // @spec RPT-PERIOD-001
  it('drills each column on the same basis: Insights drill-downs and report cells select the records the figure counted', () => {
    const snapshot = splitBasisWorld();
    const keys = ['evaluations.submitted', 'review.decisions', 'sla.attempts'];
    const content = reportContent({ keys });
    const report = run(content, snapshot);
    const options = { now: AS_OF_ISO, timezone: TIMEZONE };
    const insights = computeMetrics({ metrics: keys.map((key) => ({ key, params: {} })), fromDate: '2026-09-01', toDate: '2026-09-30' }, snapshot, actorOf('admin'), options).values;
    // EV-1952 by encounter date; EV-1951's decision and attempt by decision and attempt date.
    const expectedEvaluation = { 'evaluations.submitted': 'EV-1952', 'review.decisions': 'EV-1951', 'sla.attempts': 'EV-1951' };
    keys.forEach((key, i) => {
      const cell = report.totals[i];
      expect(cell.drill.parts.length, key).toBeGreaterThan(0);
      for (const part of cell.drill.parts) {
        const fromInsights = drillRows({ key, params: {}, part, fromDate: '2026-09-01', toDate: '2026-09-30' }, snapshot, actorOf('admin'), options);
        const fromReport = drillReportCell(content, { key, params: cell.params, part }, snapshot, actorOf('admin'), options);
        const expectedCount = part === 'numerator' ? cell.numerator : part === 'denominator' ? cell.denominator : cell.n;
        for (const [label, rows] of [
          ['Insights drill-down', fromInsights],
          ['report cell', fromReport],
        ]) {
          expect(rows, `${key} ${part} ${label}`).toHaveLength(expectedCount);
          expect(rows.length, `${key} ${part} ${label}`).toBe(1);
          expect(JSON.stringify(rows), `${key} ${part} ${label}`).toContain(expectedEvaluation[key]);
          expect(JSON.stringify(rows), `${key} ${part} ${label}`).not.toContain(expectedEvaluation[key] === 'EV-1951' ? 'EV-1952' : 'EV-1951');
        }
        expect(fromInsights.length, `${key} ${part} Insights figure`).toBe(part === 'numerator' ? insights[i].numerator : part === 'denominator' ? insights[i].denominator : insights[i].n);
      }
    });
  });

  // @spec RPT-BUILD-012
  it('buckets each metric of a month grouping by its own date key', () => {
    const snapshot = splitBasisWorld();
    const keys = ['evaluations.submitted', 'review.decisions', 'sla.attempts'];
    const result = run(reportContent({ groupBy: 'month', keys, period: { kind: 'fixed', fromDate: '2026-08-01', toDate: '2026-10-31' } }), snapshot);
    expect(rowValues(result)).toEqual([
      ['2026-08', [1, 0, 0]],
      ['2026-09', [1, 1, 1]],
      ['2026-10', [0, 1, 1]],
    ]);
  });

  // @spec RPT-BUILD-012
  it('buckets each metric of a week grouping by its own date key', () => {
    const snapshot = splitBasisWorld();
    const keys = ['evaluations.submitted', 'review.decisions', 'sla.attempts'];
    // ISO weeks of Monday 2026-08-24 and Monday 2026-08-31.
    const result = run(reportContent({ groupBy: 'week', keys, period: { kind: 'fixed', fromDate: '2026-08-24', toDate: '2026-09-06' } }), snapshot);
    expect(rowValues(result)).toEqual([
      ['2026-08-24', [1, 0, 0]],
      ['2026-08-31', [0, 1, 1]],
    ]);
  });

  // @spec RPT-BUILD-013
  it('returns basis.periodBasis, the catalog basis, on every column of the totals and of every row', () => {
    const snapshot = splitBasisWorld();
    const result = run(reportContent({ groupBy: 'month', keys: PERIOD_GROUPING_METRICS, period: { kind: 'fixed', fromDate: '2026-08-01', toDate: '2026-10-31' } }), snapshot);
    expect(result.rows.length).toBeGreaterThan(0);
    for (const columns of [result.totals, ...result.rows.map((row) => row.metrics)]) {
      expect(columns).toHaveLength(PERIOD_GROUPING_METRICS.length);
      PERIOD_GROUPING_METRICS.forEach((key, i) => {
        expect(columns[i].key, key).toBe(key);
        expect(columns[i].error, key).toBeUndefined();
        expect(columns[i].basis.periodBasis, key).toBe(METRICS[key].periodBasis);
        // The label the report view and export put on the column.
        expect(periodBasisLabel(columns[i].basis.periodBasis), key).toMatch(/^by /);
      });
    }
  });
});

describe('the evaluation filters of a report', () => {
  const run3 = (filters, snapshot = filterWorld(), groupBy = 'none') => run(reportContent({ groupBy, keys: FILTER_KEYS, filters }), snapshot);

  // @spec RPT-BUILD-011
  it('selects which evaluations count, and so which decisions and attempts count, by the filters', () => {
    expect(totalValues(run3({}))).toEqual([3, 3, 3]);
    // Classification on the counted version: EV-1955 is not counted, so no classification matches it.
    expect(totalValues(run3({ classifications: ['meets_standard'] }))).toEqual([1, 1, 1]);
    expect(totalValues(run3({ classifications: ['high'] }))).toEqual([1, 1, 1]);
    // Encounter type on the counted version, or the latest version of EV-1955, never its working copy.
    expect(totalValues(run3({ encounterTypeIds: [ET_A] }))).toEqual([2, 2, 2]);
    expect(totalValues(run3({ encounterTypeIds: [ET_B] }))).toEqual([1, 1, 1]);
    // Status on the current status.
    expect(totalValues(run3({ statuses: ['returned'] }))).toEqual([1, 1, 1]);
    expect(totalValues(run3({ statuses: ['closed'] }))).toEqual([2, 2, 2]);
  });

  // @spec RPT-BUILD-011
  it("matches the filters on the counted version, not on the reader's projection of the record", () => {
    // A reader projection that disagrees with EV-1953's counted version on classification and encounter type.
    const project = (actor, collection, record) => (record.id === 'EV-1953' ? { ...record, scoreClassification: 'critical', content: { ...record.content, encounterTypeId: ET_B } } : record);
    const projected = filterWorld({ project });
    expect(totalValues(run3({ classifications: ['meets_standard'] }, projected))).toEqual([1, 1, 1]);
    expect(totalValues(run3({ classifications: ['critical'] }, projected))).toEqual([0, 0, 0]);
    expect(totalValues(run3({ encounterTypeIds: [ET_A] }, projected))).toEqual([2, 2, 2]);
  });

  // @spec RPT-BUILD-011
  it('applies the same selection inside each group of a grouped report', () => {
    const grouped = run3({ encounterTypeIds: [ET_A] }, filterWorld(), 'program');
    expect(rowValues(grouped)).toEqual([[PROGRAM_CODE, [2, 2, 2]]]);
    expect(totalValues(grouped)).toEqual([2, 2, 2]);
    const projected = filterWorld({ project: (actor, collection, record) => (record.id === 'EV-1953' ? { ...record, content: { ...record.content, encounterTypeId: ET_B } } : record) });
    expect(rowValues(run3({ encounterTypeIds: [ET_A] }, projected, 'program'))).toEqual([[PROGRAM_CODE, [2, 2, 2]]]);
  });
});

describe('a report beside the Insights figure of the same metric', () => {
  const world = drillWorld();
  const snapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
  const period = { kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-10-05' };

  // @spec RPT-BUILD-010, RPT-PERIOD-001
  it.each([
    ['admin', []],
    ['qaLead', []],
    ['director', [PROGRAM_CODE]],
  ])('returns the Insights figure for every unfiltered column, as %s over programs %j', (actorKey, programCodes) => {
    const actor = actorOf(actorKey);
    const content = reportContent({ keys: PERIOD_GROUPING_METRICS, period, filters: { programCodes } });
    const report = run(content, snapshot, actor);
    const insights = computeMetrics(
      { metrics: content.metrics, fromDate: period.fromDate, toDate: period.toDate, ...(programCodes.length ? { programCodes } : {}) },
      snapshot,
      actor,
      { now: AS_OF_ISO, timezone: TIMEZONE },
    );
    expect(report.asOfIso).toBe(insights.asOfIso);
    expect(report.totals.reduce((total, figure) => total + (figure.n ?? 0), 0)).toBeGreaterThan(0);
    PERIOD_GROUPING_METRICS.forEach((key, i) => {
      expect(report.totals[i].key, key).toBe(key);
      expect(reported(report.totals[i]), key).toEqual(reported(insights.values[i]));
    });
  });
});
