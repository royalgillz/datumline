// The report computation in the shared reporting module: `runReport(content,
// snapshot, actor, { now, timezone, scope })` returns the ReportResult of one
// report definition version's content (sub-slice 11a, area A6). The tests
// run it over the population world of tests/helpers/server/rpt-domain-fixtures.js
// and check the result shape, the filters and the resolved period it reports,
// the evaluation instant, and that rows, totals and exclusions are computed
// after the viewer's scope.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Report definition record, Visibility and running,
// Report result; Reporting Model: Evaluation instant, Period basis and time
// zones) and docs/research/slice11/decisions-11.md (G258 module names, G260
// top-level `period` beside `filtersApplied.period`).
//
// Contract the tests fix where the design leaves the shape open:
//   - `runReport` lives in src/domain/metrics/report.js (G258) and is
//     imported through src/domain/metrics.js, the only import path from
//     outside src/domain/metrics/ (reporting design, Code modules);
//   - `content` is a published version's content: the working-draft shape
//     `{ name, description, audience, filters: { programCodes, statuses,
//     classifications, encounterTypeIds, period }, groupBy, metrics,
//     chartType }`;
//   - the snapshot is the fixtures' snapshot plus the `programs` and
//     `careNavigators` collections the server's reporting snapshot carries
//     (server/components/rpt.js SNAPSHOT_COLLECTIONS);
//   - `scope` is `{ programCodes }`, the viewer's program scope the service
//     passes in; the Administrator's is every program;
//   - a fixed period resolves to the standard period shape with preset
//     `custom` (the shape `computeMetrics` already returns for dates).
//
// Test data only: every name, MRN and identifier below is made up.
// Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { CATALOG_VERSION, computeMetrics, drillFingerprint, drillReportCell, runReport } from '../../src/domain/metrics.js';

import {
  actorOf,
  AS_OF_ISO,
  CN_A,
  CN_B,
  closureEntry,
  OTHER_PROGRAM_CODE,
  populationWorld,
  PROGRAM_CALENDARS,
  PROGRAM_CODE,
  reviewDecision,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  STORE_EPOCH,
  STORE_REV,
  TIMEZONE,
} from '../helpers/server/rpt-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const ENCOUNTER_TYPE_ID = `ENT-${testUlid(511)}`;

const PROGRAMS = Object.freeze([
  { id: PROGRAM_CODE, name: 'Haven Navigation Pilot', status: 'active', encounterTypes: [{ id: ENCOUNTER_TYPE_ID, label: 'Outbound follow-up', status: 'active' }] },
  { id: OTHER_PROGRAM_CODE, name: 'Nova Navigation Pilot', status: 'active', encounterTypes: [{ id: ENCOUNTER_TYPE_ID, label: 'Outbound follow-up', status: 'active' }] },
]);

const CARE_NAVIGATORS = Object.freeze([
  { id: CN_A, name: 'Test Navigator One', employeeId: null, programCodes: [PROGRAM_CODE], status: 'active' },
  { id: CN_B, name: 'Test Navigator Two', employeeId: null, programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE], status: 'active' },
]);

/** The program scope the service passes for each fixture viewer. */
const SCOPES = Object.freeze({
  qaLead: [PROGRAM_CODE],
  qaLeadNova: [OTHER_PROGRAM_CODE],
  admin: [PROGRAM_CODE, OTHER_PROGRAM_CODE],
});

const SEPTEMBER = Object.freeze({ kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30' });

const metric = (key, params = {}) => ({ key, params });

/** A published version's content; `filters` entries override the empty defaults. */
function content({ filters = {}, groupBy = 'program', metrics = [metric('quality.evaluations'), metric('review.decisions'), metric('quality.avg_score')], chartType = 'table' } = {}) {
  return {
    name: 'Quality by program',
    description: '',
    audience: 'qa_lead',
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: SEPTEMBER, ...filters },
    groupBy,
    metrics,
    chartType,
  };
}

/** The population world plus a NOVA counted evaluation with no encounter date (excluded from encounter-date metrics). */
function world({ extra = [], programCalendars } = {}) {
  const w = populationWorld();
  const noDate = rptEvaluation({
    id: 'EV-1290',
    programCode: OTHER_PROGRAM_CODE,
    status: 'closed',
    versions: [rptVersion(1, { programCode: OTHER_PROGRAM_CODE, content: rptContent({ mrn: 'TST-1290-0001', encounterLocal: null, careNavigatorId: CN_B }) })],
  });
  const snapshot = snapshotOf({ evaluations: [...w.evaluations, noDate, ...extra], recurrenceCases: w.recurrenceCases, ...(programCalendars ? { programCalendars } : {}) });
  return { ...snapshot, programs: structuredClone(PROGRAMS), careNavigators: structuredClone(CARE_NAVIGATORS) };
}

/** runReport for a fixture viewer key; every call goes through here so a signature change is made once. */
function runAs(key, reportContent, snapshot, { now = AS_OF_ISO, timezone = TIMEZONE } = {}) {
  return runReport(reportContent, snapshot, actorOf(key), { now, timezone, scope: { programCodes: [...SCOPES[key]] } });
}

function isMetricError(entry) {
  return entry != null && typeof entry === 'object' && entry.error != null && typeof entry.error.code === 'string';
}

function isMetricValue(entry) {
  return entry != null && typeof entry === 'object' && !('error' in entry) && 'value' in entry && 'n' in entry && 'basis' in entry && 'drill' in entry;
}

function totalOf(result, key) {
  return result.totals.find((entry) => entry.key === key);
}

describe('runReport: the ReportResult', () => {
  // @spec RPT-RESULT-001, RPT-RESULT-003, RPT-RUN-014
  it('returns every ReportResult field, each row as { groupKey, groupLabel, metrics } and the totals as a list of MetricValue or MetricError entries, computed at the request instant', () => {
    const snapshot = world();
    const reportContent = content();
    // The instant is truncated to the whole minute, as every reporting result is.
    const result = runAs('qaLead', reportContent, snapshot, { now: '2026-10-05T14:00:37.512Z' });

    for (const field of ['asOfIso', 'nextChangeAtIso', 'catalogVersion', 'scope', 'filtersApplied', 'groupBy', 'rows', 'totals', 'excluded', 'warnings']) {
      expect(result, field).toHaveProperty(field);
    }
    expect(result.asOfIso).toBe(AS_OF_ISO);
    expect(result.nextChangeAtIso === null || typeof result.nextChangeAtIso === 'string').toBe(true);
    expect(result.catalogVersion).toBe(CATALOG_VERSION);
    expect(result.scope).toEqual({ programCodes: [PROGRAM_CODE] });
    expect(result.groupBy).toBe('program');
    expect(result.excluded).toBeTypeOf('object');
    expect(Array.isArray(result.warnings)).toBe(true);

    expect(Array.isArray(result.rows)).toBe(true);
    expect(result.rows.length).toBeGreaterThan(0);
    const keys = reportContent.metrics.map((m) => m.key);
    for (const row of result.rows) {
      expect(Object.keys(row).sort()).toEqual(['groupKey', 'groupLabel', 'metrics']);
      expect(typeof row.groupKey).toBe('string');
      expect(typeof row.groupLabel).toBe('string');
      expect(row.metrics.map((entry) => entry.key)).toEqual(keys);
      for (const entry of row.metrics) expect(isMetricValue(entry) || isMetricError(entry), JSON.stringify(entry)).toBe(true);
    }
    expect(Array.isArray(result.totals)).toBe(true);
    expect(result.totals.map((entry) => entry.key)).toEqual(keys);
    for (const entry of result.totals) {
      expect(isMetricValue(entry) || isMetricError(entry), JSON.stringify(entry)).toBe(true);
      if (isMetricValue(entry)) expect(entry.asOfIso).toBe(AS_OF_ISO);
    }
  });

  // @spec RPT-RESULT-003, RPT-RUN-014
  it('computes the totals from the snapshot it is given with the viewer\'s own visibility, equal to the catalog metrics over the same period', () => {
    const snapshot = world();
    const result = runAs('qaLead', content(), snapshot);
    const insights = computeMetrics(
      { metrics: content().metrics, fromDate: SEPTEMBER.fromDate, toDate: SEPTEMBER.toDate },
      world(),
      actorOf('qaLead'),
      { now: AS_OF_ISO, timezone: TIMEZONE },
    );
    expect(result.totals.map((entry) => [entry.key, entry.n, entry.value])).toEqual(insights.values.map((entry) => [entry.key, entry.n, entry.value]));
    expect(totalOf(result, 'quality.evaluations').n).toBe(9);
  });

  // @spec RPT-RUN-014
  it('reads only the snapshot it is given and never changes it', () => {
    const snapshot = world();
    const before = JSON.stringify({ ...snapshot, canSee: undefined });
    const first = runAs('qaLead', content(), snapshot);
    expect(JSON.stringify({ ...snapshot, canSee: undefined })).toBe(before);
    const again = runAs('qaLead', content(), world());
    expect(again.totals).toEqual(first.totals);
    expect(again.rows).toEqual(first.rows);
  });
});

describe('runReport: filtersApplied and the resolved period', () => {
  // @spec RPT-RESULT-002, RPT-PERIOD-018
  it('reports the definition filters and a fixed period with its resolved date keys and the anchoring zone, and the top-level period in the standard shape', () => {
    const reportContent = content({
      filters: { programCodes: [PROGRAM_CODE], statuses: ['closed', 'assigned_ops'], classifications: ['meets_standard'], encounterTypeIds: [ENCOUNTER_TYPE_ID] },
    });
    const result = runAs('qaLead', reportContent, world(), { timezone: 'America/Chicago' });

    expect(result.filtersApplied).toMatchObject({
      programCodes: [PROGRAM_CODE],
      statuses: ['closed', 'assigned_ops'],
      classifications: ['meets_standard'],
      encounterTypeIds: [ENCOUNTER_TYPE_ID],
    });
    expect(result.filtersApplied.period).toMatchObject({
      kind: 'fixed',
      fromDate: '2026-09-01',
      toDate: '2026-09-30',
      resolvedFromDate: '2026-09-01',
      resolvedToDate: '2026-09-30',
      timezone: 'America/Chicago',
    });
    expect(result.period).toEqual({ preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30', timezone: 'America/Chicago' });
  });

  // @spec RPT-RESULT-002, RPT-PERIOD-018
  it('resolves a relative preset at the request instant in the viewer zone and returns it in both shapes', () => {
    const reportContent = content({ filters: { period: { kind: 'relative', preset: 'last_30_days' } } });
    const result = runAs('qaLead', reportContent, world(), { timezone: 'America/Chicago' });

    expect(result.filtersApplied.period).toMatchObject({
      kind: 'relative',
      preset: 'last_30_days',
      resolvedFromDate: '2026-09-06',
      resolvedToDate: '2026-10-05',
      timezone: 'America/Chicago',
    });
    expect(result.filtersApplied.period).toHaveProperty('fromDate');
    expect(result.filtersApplied.period).toHaveProperty('toDate');
    expect(result.period).toEqual({ preset: 'last_30_days', fromDate: '2026-09-06', toDate: '2026-10-05', timezone: 'America/Chicago' });
  });

  // @spec RPT-PERIOD-018
  it('moves a relative period with the viewer zone\'s today, not UTC\'s', () => {
    // 2026-10-06 02:30 UTC is still 2026-10-05 in Chicago.
    const reportContent = content({ filters: { period: { kind: 'relative', preset: 'last_7_days' } } });
    const result = runAs('qaLead', reportContent, world(), { now: '2026-10-06T02:30:00.000Z', timezone: 'America/Chicago' });
    expect(result.period).toEqual({ preset: 'last_7_days', fromDate: '2026-09-29', toDate: '2026-10-05', timezone: 'America/Chicago' });
    expect(result.filtersApplied.period.resolvedToDate).toBe('2026-10-05');
  });

  // RPT-PERIOD-010 states the current-calendar rule; the G215 RPT period
  // spec (governed timezone changes, decisions-9) restates it for reports.
  // pre-flight: add the G215 RPT period spec ID to this annotation.
  // @spec RPT-PERIOD-010
  it('dates a review decision in its program calendar\'s current zone, so a governed timezone change re-dates it in a report run', () => {
    const late = rptEvaluation({
      id: 'EV-1291',
      status: 'closed',
      versions: [rptVersion(1, { content: rptContent({ mrn: 'TST-1291-0001', encounterLocal: '2026-09-28T10:30' }) })],
      reviewDecisions: [reviewDecision(12911, 'not_escalated', { decidedAtIso: '2026-10-01T02:00:00.000Z' })],
      closure: closureEntry(12912, 'not_escalated', '2026-10-01T02:00:00.000Z'),
    });
    const reportContent = content({ metrics: [metric('review.decisions')] });
    const newYork = runAs('qaLead', reportContent, world({ extra: [late] }));
    const london = runAs(
      'qaLead',
      reportContent,
      world({ extra: [late], programCalendars: PROGRAM_CALENDARS.map((c) => (c.programCode === PROGRAM_CODE ? { ...c, timezone: 'Europe/London', version: 2 } : c)) }),
    );
    // 2026-10-01 02:00 UTC is September 30 in New York and October 1 in London.
    expect(totalOf(newYork, 'review.decisions').n - totalOf(london, 'review.decisions').n).toBe(1);
  });
});

describe('runReport: scope before computation', () => {
  // @spec IAM-APPLY-002
  it('computes rows, totals and exclusions only over the programs the viewer may see', () => {
    const havenLead = runAs('qaLead', content(), world());
    expect(havenLead.rows.map((row) => row.groupKey)).toEqual([PROGRAM_CODE]);
    expect(totalOf(havenLead, 'quality.evaluations').n).toBe(9);
    // The NOVA evaluation without an encounter date is outside this viewer's scope, so it is not counted as excluded.
    expect(havenLead.excluded.missing_encounter_date ?? 0).toBe(0);

    const novaLead = runAs('qaLeadNova', content(), world());
    expect(novaLead.rows.map((row) => row.groupKey)).toEqual([OTHER_PROGRAM_CODE]);
    expect(totalOf(novaLead, 'quality.evaluations').n).toBe(1);
    expect(novaLead.excluded.missing_encounter_date ?? 0).toBeGreaterThan(0);

    const admin = runAs('admin', content(), world());
    expect(admin.rows.map((row) => row.groupKey)).toEqual([PROGRAM_CODE, OTHER_PROGRAM_CODE]);
    expect(totalOf(admin, 'quality.evaluations').n).toBe(10);
    expect(admin.excluded.missing_encounter_date ?? 0).toBeGreaterThan(0);
  });

  // @spec IAM-APPLY-002
  it('gives a QA Lead scoped to one program no rows and empty totals from a definition naming only the other program', () => {
    const result = runAs('qaLead', content({ filters: { programCodes: [OTHER_PROGRAM_CODE] } }), world());
    expect(result.rows).toEqual([]);
    expect(totalOf(result, 'quality.evaluations').n).toBe(0);
    expect(totalOf(result, 'review.decisions').n).toBe(0);
    expect(result.excluded.missing_encounter_date ?? 0).toBe(0);
  });

  // @spec IAM-APPLY-002
  it('groups by Care Navigator only over visible evaluations, so a Care Navigator seen only in another program gets no row', () => {
    const reportContent = content({ groupBy: 'care_navigator', metrics: [metric('quality.evaluations')] });
    const havenLead = runAs('qaLead', reportContent, world());
    // CN_B's only counted evaluations (EV-1214, EV-1290) are NOVA's.
    expect(havenLead.rows.map((row) => row.groupKey)).toEqual([CN_A]);
    const admin = runAs('admin', reportContent, world());
    expect(admin.rows.map((row) => row.groupKey).sort()).toEqual([CN_A, CN_B].sort());
  });
});

describe('runReport: snapshot identity', () => {
  // @spec RPT-RUN-014
  it('computes from the snapshot handed in, whatever its storeEpoch and storeRev', () => {
    const snapshot = world();
    expect(snapshot.storeEpoch).toBe(STORE_EPOCH);
    expect(snapshot.storeRev).toBe(STORE_REV);
    const withoutOne = { ...snapshot, evaluations: snapshot.evaluations.filter((e) => e.id !== 'EV-1201'), storeRev: STORE_REV + 1 };
    const before = runAs('qaLead', content(), snapshot);
    const after = runAs('qaLead', content(), withoutOne);
    expect(totalOf(before, 'quality.evaluations').n - totalOf(after, 'quality.evaluations').n).toBe(1);
  });
});

describe('drillReportCell: the rows behind a report cell', () => {
  /** The figure a drill part must reproduce: numerator, denominator or n. */
  const expectedTotal = (cell, part) => (part === 'numerator' ? cell.numerator : part === 'denominator' ? cell.denominator : cell.n);

  // @spec RPT-DRILL-038, RPT-RESULT-006
  it.each([
    ['program', {}],
    ['care_navigator', { classifications: ['meets_standard'] }],
    ['classification', { statuses: ['closed', 'assigned_ops', 'coaching_delivered'] }],
    ['month', { encounterTypeIds: [ENCOUNTER_TYPE_ID] }],
  ])('drills every row and totals cell of a report grouped by %s with filters %j to exactly the records the cell counted', (groupBy, filters) => {
    const metrics = groupBy === 'month' ? [metric('quality.evaluations'), metric('review.return_rate'), metric('sla.attempts')] : [metric('quality.evaluations'), metric('quality.meets_rate')];
    const reportContent = content({ groupBy, filters, metrics, chartType: 'table' });
    const snapshot = world();
    const options = { now: AS_OF_ISO, timezone: TIMEZONE, scope: { programCodes: [...SCOPES.admin] } };
    const result = runReport(reportContent, snapshot, actorOf('admin'), options);
    const cells = [...result.rows.flatMap((row) => row.metrics.map((cell) => [row.groupKey, cell])), ...result.totals.map((cell) => [undefined, cell])];
    expect(cells.some(([, cell]) => cell.n > 0)).toBe(true);
    for (const [groupKey, cell] of cells) {
      for (const part of cell.drill.parts) {
        const rows = drillReportCell(reportContent, { key: cell.key, params: cell.params, part, groupKey }, snapshot, actorOf('admin'), options);
        expect(rows.length, `${groupKey ?? 'totals'} ${cell.key} ${part}`).toBe(expectedTotal(cell, part));
        expect(drillFingerprint(rows), `${groupKey ?? 'totals'} ${cell.key} ${part}`).toBe(cell.drill.fingerprints[part]);
      }
    }
  });
});
