// Run-time warnings and rubric grouping of a custom report (sub-slice 11a,
// area A8). Every report run checks its definition version against the
// current catalog and master data and returns each change as a warning
// `{ code, message, details }` (metric_retired, metric_redefined,
// program_unavailable, encounter_type_unavailable, programs_outside_scope)
// with the effect the warning table states; a report grouped by `rubric`
// returns one row per snapshot rubric code with the three rubric metrics
// under the name and weight snapshot rules, and its cells drill to the
// per-evaluation rubric records.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Report result and its warning table, rubric
// grouping; Metric Catalog: the rubric rows and "Rubric identity is the
// snapshot code"; The MetricValue contract: MetricError, figure extensions
// `label`, `alsoRecordedAs`, `weightRange`) and
// docs/research/slice11/decisions-11.md (G258 module names, G264 Inactive
// master data accepted and "unknown or removed", G280 fixed warning message
// templates in the shared module).
//
// Contract the tests fix where the design leaves the shape open:
//   - `reportWarnings(content, { catalog, programs, encounterTypes, scope,
//     metricDefinitionVersions })` and `runReport(content, snapshot, actor,
//     { now, timezone, scope, metricDefinitionVersions })` live in
//     src/domain/metrics/report.js (G258) and are imported through
//     src/domain/metrics.js; `catalog` is METRICS, `programs` the MDATA
//     program records (`id` is the program code), `encounterTypes` the
//     encounter type entries of those programs, `scope` `{ programCodes }`,
//     and `metricDefinitionVersions` the `{ key: n }` the published version
//     recorded (absent for a builder preview, which then raises no
//     metric_redefined); runReport's `warnings` equal reportWarnings over the
//     snapshot's programs for the same inputs;
//   - warning details: metric_retired and metric_redefined `{ key }`,
//     program_unavailable `{ programCodes }`, encounter_type_unavailable
//     `{ encounterTypeIds }`, programs_outside_scope `{ count }`;
//   - a retired metric's cells are `{ key, params, error: { code:
//     'METRIC_RETIRED', message, details: { key } } }`;
//   - a removed encounter type is one no program lists any more; a program
//     code is unavailable when no program record has it (MDATA never deletes
//     programs, G264);
//   - the rubric row's `groupLabel` is the most recent `nameSnapshot` in the
//     period (by encounter date), the row's `rubric.avg_rating` cell carries
//     `label`, `alsoRecordedAs` and `weightRange`.
//
// Final location: tests/domain/report-warnings.test.js (imports below are
// relative to that location).
// Test data only: every name, MRN and identifier below is made up.
// Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { METRICS, reportWarnings, runReport } from '../../src/domain/metrics.js';
import { NA_RATING } from '../../src/domain/scoring.js';

import {
  actorOf,
  AS_OF_ISO,
  CN_A,
  CN_B,
  drillAt,
  OTHER_PROGRAM_CODE,
  populationWorld,
  PROGRAM_CODE,
  resultEntry,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  TIMEZONE,
} from '../helpers/server/rpt-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

/** The encounter type every fixture version carries (recur-domain-fixtures versionContent). */
const ENCOUNTER_TYPE_ID = `ENT-${testUlid(511)}`;
const GHOST_ENCOUNTER_TYPE_ID = `ENT-${testUlid(599)}`;
const GHOST_PROGRAM_CODE = 'GHOST';
const RETIRED_KEY = 'quality.retired_fixture_metric';

const SCOPES = Object.freeze({
  qaLead: [PROGRAM_CODE],
  admin: [PROGRAM_CODE, OTHER_PROGRAM_CODE],
});

const SEPTEMBER = Object.freeze({ kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30' });
const metric = (key, params = {}) => ({ key, params });
const COUNT_METRICS = Object.freeze([metric('quality.evaluations'), metric('review.decisions')]);

function programs({ encounterTypes = [{ id: ENCOUNTER_TYPE_ID, label: 'Outbound follow-up', status: 'active' }], novaStatus = 'active' } = {}) {
  return [
    { id: PROGRAM_CODE, name: 'Haven Navigation Pilot', status: 'active', encounterTypes: structuredClone(encounterTypes) },
    { id: OTHER_PROGRAM_CODE, name: 'Nova Navigation Pilot', status: novaStatus, encounterTypes: structuredClone(encounterTypes) },
  ];
}

const CARE_NAVIGATORS = Object.freeze([
  { id: CN_A, name: 'Test Navigator One', employeeId: null, programCodes: [PROGRAM_CODE], status: 'active' },
  { id: CN_B, name: 'Test Navigator Two', employeeId: null, programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE], status: 'active' },
]);

function content({ filters = {}, groupBy = 'program', metrics = COUNT_METRICS } = {}) {
  return {
    name: 'Quality by program',
    description: '',
    audience: 'qa_lead',
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: SEPTEMBER, ...filters },
    groupBy,
    metrics: metrics.map((m) => ({ ...m, params: { ...m.params } })),
    chartType: 'table',
  };
}

/** The population world with the reporting snapshot's master data collections. */
function world({ programRecords = programs(), evaluations } = {}) {
  const w = populationWorld();
  const snapshot = snapshotOf({ evaluations: evaluations ?? w.evaluations, recurrenceCases: evaluations ? [] : w.recurrenceCases });
  return { ...snapshot, programs: programRecords, careNavigators: structuredClone(CARE_NAVIGATORS) };
}

/** The versions every metric of the catalog records today. */
function currentVersions(keys) {
  return Object.fromEntries(keys.filter((key) => METRICS[key]).map((key) => [key, METRICS[key].definitionVersion]));
}

function runAs(key, reportContent, snapshot, { metricDefinitionVersions } = {}) {
  return runReport(reportContent, snapshot, actorOf(key), {
    now: AS_OF_ISO,
    timezone: TIMEZONE,
    scope: { programCodes: [...SCOPES[key]] },
    ...(metricDefinitionVersions ? { metricDefinitionVersions } : {}),
  });
}

function warningsFor(reportContent, snapshot, key, { metricDefinitionVersions } = {}) {
  return reportWarnings(reportContent, {
    catalog: METRICS,
    programs: snapshot.programs,
    encounterTypes: snapshot.programs.flatMap((p) => p.encounterTypes ?? []),
    scope: { programCodes: [...SCOPES[key]] },
    ...(metricDefinitionVersions ? { metricDefinitionVersions } : {}),
  });
}

const byCode = (warnings) => [...warnings].sort((a, b) => a.code.localeCompare(b.code));
const codesOf = (warnings) => warnings.map((w) => w.code).sort();
const warningOf = (result, code) => result.warnings.find((w) => w.code === code);
const totalOf = (result, key) => result.totals.find((entry) => entry.key === key);

/** The figures of a result without its warnings, for "same numbers" comparisons. */
function figures(result) {
  return {
    rows: result.rows.map((row) => [row.groupKey, row.metrics.map((m) => [m.key, m.value ?? null, m.n ?? null])]),
    totals: result.totals.map((m) => [m.key, m.value ?? null, m.n ?? null]),
  };
}

function expectWarningShape(warning) {
  expect(Object.keys(warning).sort()).toEqual(['code', 'details', 'message']);
  expect(typeof warning.message).toBe('string');
  expect(warning.message.trim().length).toBeGreaterThan(0);
  expect(warning.details !== null && typeof warning.details === 'object').toBe(true);
}

describe('Report run warnings', () => {
  // @spec RPT-RESULT-007
  it('returns no warning when the version still matches the catalog and master data, and every detected change as { code, message, details } otherwise', () => {
    const snapshot = world();
    const versions = currentVersions(COUNT_METRICS.map((m) => m.key));
    const clean = runAs('qaLead', content(), snapshot, { metricDefinitionVersions: versions });
    expect(clean.warnings).toEqual([]);

    const drifted = content({
      metrics: [...COUNT_METRICS, metric(RETIRED_KEY)],
      filters: { programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE, GHOST_PROGRAM_CODE], encounterTypeIds: [ENCOUNTER_TYPE_ID, GHOST_ENCOUNTER_TYPE_ID] },
    });
    const recorded = { ...versions, 'review.decisions': METRICS['review.decisions'].definitionVersion + 1, [RETIRED_KEY]: 1 };
    const result = runAs('qaLead', drifted, snapshot, { metricDefinitionVersions: recorded });

    expect(codesOf(result.warnings)).toEqual(['encounter_type_unavailable', 'metric_redefined', 'metric_retired', 'program_unavailable', 'programs_outside_scope']);
    for (const warning of result.warnings) expectWarningShape(warning);
    // The run reports exactly what the shared check detects for the same inputs.
    expect(byCode(result.warnings)).toEqual(byCode(warningsFor(drifted, snapshot, 'qaLead', { metricDefinitionVersions: recorded })));
  });

  // @spec RPT-RESULT-008
  it('warns metric_retired for a key no longer in the catalog and makes every cell of it a METRIC_RETIRED MetricError naming the key', () => {
    const snapshot = world();
    const withRetired = content({ metrics: [metric('quality.evaluations'), metric(RETIRED_KEY)] });
    const result = runAs('admin', withRetired, snapshot);
    const baseline = runAs('admin', content({ metrics: [metric('quality.evaluations')] }), snapshot);

    const warning = warningOf(result, 'metric_retired');
    expect(warning).toBeDefined();
    expect(warning.details.key).toBe(RETIRED_KEY);

    const cells = [totalOf(result, RETIRED_KEY), ...result.rows.map((row) => row.metrics.find((m) => m.key === RETIRED_KEY))];
    expect(result.rows.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell).toBeDefined();
      expect(cell.error.code).toBe('METRIC_RETIRED');
      expect(cell.error.details.key).toBe(RETIRED_KEY);
      expect('value' in cell).toBe(false);
    }
    // The other metric is still computed.
    expect(totalOf(result, 'quality.evaluations').value).toBe(totalOf(baseline, 'quality.evaluations').value);
  });

  // @spec RPT-RESULT-009
  it('warns metric_redefined when a definitionVersion differs from the one recorded at publish, asks for review and republish, and computes with the current definition', () => {
    const snapshot = world();
    const reportContent = content();
    const current = currentVersions(['quality.evaluations', 'review.decisions']);
    const recorded = { ...current, 'quality.evaluations': METRICS['quality.evaluations'].definitionVersion + 1 };

    const matching = runAs('admin', reportContent, snapshot, { metricDefinitionVersions: current });
    const redefined = runAs('admin', reportContent, snapshot, { metricDefinitionVersions: recorded });

    expect(warningOf(matching, 'metric_redefined')).toBeUndefined();
    const warnings = redefined.warnings.filter((w) => w.code === 'metric_redefined');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].details.key).toBe('quality.evaluations');
    expect(warnings[0].message).toMatch(/review/i);
    expect(warnings[0].message).toMatch(/republish/i);
    expect(figures(redefined)).toEqual(figures(matching));
  });

  // @spec RPT-RESULT-010
  it('warns program_unavailable for an unknown program code, which contributes no rows, and accepts an Inactive program without a warning', () => {
    const snapshot = world();
    const known = runAs('admin', content({ filters: { programCodes: [PROGRAM_CODE] } }), snapshot);
    const mixed = runAs('admin', content({ filters: { programCodes: [GHOST_PROGRAM_CODE, PROGRAM_CODE] } }), snapshot);

    expect(warningOf(mixed, 'program_unavailable').details.programCodes).toEqual([GHOST_PROGRAM_CODE]);
    expect(mixed.rows.map((row) => row.groupKey)).toEqual([PROGRAM_CODE]);
    expect(figures(mixed)).toEqual(figures(known));

    // Only unknown programs listed: nothing is counted, never "every program".
    const onlyGhost = runAs('admin', content({ filters: { programCodes: [GHOST_PROGRAM_CODE] } }), snapshot);
    expect(warningOf(onlyGhost, 'program_unavailable').details.programCodes).toEqual([GHOST_PROGRAM_CODE]);
    expect(onlyGhost.rows).toEqual([]);
    expect(totalOf(onlyGhost, 'quality.evaluations').n).toBe(0);

    // G264: an Inactive program is accepted and keeps matching.
    const inactive = world({ programRecords: programs({ novaStatus: 'inactive' }) });
    const both = content({ filters: { programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE] } });
    const withInactive = runAs('admin', both, inactive);
    expect(warningOf(withInactive, 'program_unavailable')).toBeUndefined();
    expect(figures(withInactive)).toEqual(figures(runAs('admin', both, snapshot)));
  });

  // @spec RPT-RESULT-011
  it('warns encounter_type_unavailable for an unknown or removed encounter type, which matches nothing, and accepts an Inactive one', () => {
    const snapshot = world();
    const listed = runAs('admin', content({ filters: { encounterTypeIds: [ENCOUNTER_TYPE_ID] } }), snapshot);
    expect(warningOf(listed, 'encounter_type_unavailable')).toBeUndefined();
    expect(totalOf(listed, 'quality.evaluations').n).toBeGreaterThan(0);

    const unknown = runAs('admin', content({ filters: { encounterTypeIds: [ENCOUNTER_TYPE_ID, GHOST_ENCOUNTER_TYPE_ID] } }), snapshot);
    expect(warningOf(unknown, 'encounter_type_unavailable').details.encounterTypeIds).toEqual([GHOST_ENCOUNTER_TYPE_ID]);
    expect(figures(unknown)).toEqual(figures(listed));

    // Removed from every program: the evaluations still carry the ID, but it matches nothing.
    const removed = world({ programRecords: programs({ encounterTypes: [] }) });
    const gone = runAs('admin', content({ filters: { encounterTypeIds: [ENCOUNTER_TYPE_ID] } }), removed);
    expect(warningOf(gone, 'encounter_type_unavailable').details.encounterTypeIds).toEqual([ENCOUNTER_TYPE_ID]);
    expect(totalOf(gone, 'quality.evaluations').n).toBe(0);
    for (const row of gone.rows) expect(row.metrics.find((m) => m.key === 'quality.evaluations').n).toBe(0);

    // G264: an Inactive encounter type is accepted and keeps matching.
    const inactive = world({ programRecords: programs({ encounterTypes: [{ id: ENCOUNTER_TYPE_ID, label: 'Outbound follow-up', status: 'inactive' }] }) });
    const stillMatching = runAs('admin', content({ filters: { encounterTypeIds: [ENCOUNTER_TYPE_ID] } }), inactive);
    expect(warningOf(stillMatching, 'encounter_type_unavailable')).toBeUndefined();
    expect(figures(stillMatching)).toEqual(figures(listed));
  });

  // @spec RPT-RESULT-012
  it('warns programs_outside_scope with their count, and those programs contribute nothing', () => {
    const snapshot = world();
    const both = content({ filters: { programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE] } });
    const lead = runAs('qaLead', both, snapshot);
    const ownOnly = runAs('qaLead', content({ filters: { programCodes: [PROGRAM_CODE] } }), snapshot);

    const warning = warningOf(lead, 'programs_outside_scope');
    expect(warning.details.count).toBe(1);
    expect(lead.rows.map((row) => row.groupKey)).toEqual([PROGRAM_CODE]);
    expect(figures(lead)).toEqual(figures(ownOnly));

    // The Administrator's scope holds both programs: no warning, both contribute.
    const admin = runAs('admin', both, snapshot);
    expect(warningOf(admin, 'programs_outside_scope')).toBeUndefined();
    expect(admin.rows.map((row) => row.groupKey)).toEqual([PROGRAM_CODE, OTHER_PROGRAM_CODE]);
  });

  // @spec RPT-RESULT-016
  it('takes each message from the fixed template of its code, with the details the warning table names', () => {
    const snapshot = world();
    const versions = currentVersions(COUNT_METRICS.map((m) => m.key));
    const drifted = content({
      metrics: [...COUNT_METRICS, metric(RETIRED_KEY)],
      filters: { programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE, GHOST_PROGRAM_CODE], encounterTypeIds: [ENCOUNTER_TYPE_ID, GHOST_ENCOUNTER_TYPE_ID] },
    });
    const recorded = { ...versions, 'review.decisions': METRICS['review.decisions'].definitionVersion + 1 };
    const result = runAs('qaLead', drifted, snapshot, { metricDefinitionVersions: recorded });

    // The warning table of the reporting design (Report result), word for word.
    expect(byCode(result.warnings)).toEqual([
      {
        code: 'encounter_type_unavailable',
        message: 'Encounter types removed from their program match no evaluations (1).',
        details: { encounterTypeIds: [GHOST_ENCOUNTER_TYPE_ID] },
      },
      {
        code: 'metric_redefined',
        message: `${METRICS['review.decisions'].label} is now computed with a newer definition than the one this version was published with. Review the report and republish it.`,
        details: { key: 'review.decisions' },
      },
      {
        code: 'metric_retired',
        message: `${RETIRED_KEY} is no longer a Groundline metric, so its column shows no figures. Edit and republish this report.`,
        details: { key: RETIRED_KEY },
      },
      {
        code: 'program_unavailable',
        message: `Programs no longer in Groundline contribute no rows: ${GHOST_PROGRAM_CODE}.`,
        details: { programCodes: [GHOST_PROGRAM_CODE] },
      },
      {
        code: 'programs_outside_scope',
        message: 'Programs outside your programs contribute nothing (1).',
        details: { count: 1 },
      },
    ]);
    // The same words wherever the check runs.
    expect(byCode(warningsFor(drifted, snapshot, 'qaLead', { metricDefinitionVersions: recorded }))).toEqual(byCode(result.warnings));
  });
});

// ---------------------------------------------------------------------------
// Rubric grouping

const RUBRIC_METRICS = Object.freeze([metric('rubric.avg_rating'), metric('rubric.rated_count'), metric('rubric.na_count')]);

function entry(rating, nameSnapshot, weightSnapshot, comment = null) {
  return { ...resultEntry(rating, { nameSnapshot, weightSnapshot }), comment };
}

/** Four counted HAVEN evaluations; the last falls after September. L10 is in no rubric library. */
function rubricEvaluations() {
  const ev = (n, encounterLocal, results) =>
    rptEvaluation({
      id: `EV-${n}`,
      status: 'closed',
      versions: [rptVersion(1, { content: rptContent({ mrn: `TST-${n}-0001`, encounterLocal, results }), createdAtIso: `${encounterLocal.slice(0, 10)}T20:00:00.000Z` })],
    });
  return [
    ev(2401, '2026-09-08T10:30', { L1: entry(5, 'Greeting', 40, 'Warm opening.'), L2: entry(4, 'Needs assessment', 50), L10: entry(NA_RATING, 'Closing summary', 10) }),
    ev(2402, '2026-09-15T10:30', { L1: entry(3, 'Greeting and verification', 50), L2: entry(NA_RATING, 'Needs assessment', 50), L10: entry(2, 'Closing summary', 10, 'Summary skipped.') }),
    ev(2403, '2026-09-22T10:30', { L1: entry(4, 'Greeting and verification', 50), L2: entry(2, 'Needs assessment', 50) }),
    ev(2404, '2026-10-03T10:30', { L1: entry(1, 'Opening name outside the period', 60), L3: entry(4, 'Out-of-period rubric', 20) }),
  ];
}

describe('Rubric grouping', () => {
  // @spec RPT-RESULT-014
  it('returns one row per snapshot rubric code with the three rubric metrics under the name and weight snapshot rules', () => {
    const snapshot = world({ evaluations: rubricEvaluations() });
    const result = runAs('admin', content({ groupBy: 'rubric', metrics: RUBRIC_METRICS }), snapshot);

    // L3 is rated only outside the period: report rows keep the codes rated in the period (not Insights' all-time codes).
    expect(result.rows.map((row) => row.groupKey).sort()).toEqual(['L1', 'L10', 'L2']);
    expect(result.rows.some((r) => r.groupKey === 'L3')).toBe(false);
    const row = (code) => result.rows.find((r) => r.groupKey === code);
    const cell = (code, key) => row(code).metrics.find((m) => m.key === key);
    for (const r of result.rows) expect(r.metrics.map((m) => m.key)).toEqual(RUBRIC_METRICS.map((m) => m.key));

    // Ratings in period only; NA excluded from the average and counted apart.
    expect(cell('L1', 'rubric.avg_rating').value).toBeCloseTo(4, 5);
    expect(cell('L1', 'rubric.rated_count').value).toBe(3);
    expect(cell('L1', 'rubric.na_count').value).toBe(0);
    expect(cell('L2', 'rubric.avg_rating').value).toBeCloseTo(3, 5);
    expect(cell('L2', 'rubric.rated_count').value).toBe(2);
    expect(cell('L2', 'rubric.na_count').value).toBe(1);
    expect(cell('L10', 'rubric.avg_rating').value).toBeCloseTo(2, 5);
    expect(cell('L10', 'rubric.rated_count').value).toBe(1);
    expect(cell('L10', 'rubric.na_count').value).toBe(1);

    // Name: the most recent nameSnapshot in the period, other names listed; weight: the snapshot range.
    expect(row('L1').groupLabel).toBe('Greeting and verification');
    expect(cell('L1', 'rubric.avg_rating').label).toBe('Greeting and verification');
    expect(cell('L1', 'rubric.avg_rating').alsoRecordedAs).toEqual(['Greeting']);
    expect(cell('L1', 'rubric.avg_rating').weightRange).toEqual({ min: 40, max: 50 });
    expect(row('L2').groupLabel).toBe('Needs assessment');
    expect(cell('L2', 'rubric.avg_rating').alsoRecordedAs).toEqual([]);
    expect(cell('L2', 'rubric.avg_rating').weightRange).toEqual({ min: 50, max: 50 });
    // A code absent from the rubric library still has its row, named from its snapshot.
    expect(snapshot.rubrics).toEqual([]);
    expect(row('L10').groupLabel).toBe('Closing summary');
  });

  // @spec RPT-RESULT-015
  it('drills a rubric row cell to the per-evaluation rubric records with the stored code, name, weight, rating and comment', () => {
    const evaluations = rubricEvaluations();
    const snapshot = world({ evaluations });
    const result = runAs('admin', content({ groupBy: 'rubric', metrics: RUBRIC_METRICS }), snapshot);

    for (const code of ['L1', 'L10']) {
      const cell = result.rows.find((r) => r.groupKey === code).metrics.find((m) => m.key === 'rubric.avg_rating');
      const rows = drillAt({ key: cell.key, params: cell.params, part: 'population', preset: 'custom', fromDate: SEPTEMBER.fromDate, toDate: SEPTEMBER.toDate }, snapshot, actorOf('admin'));
      expect(rows).toHaveLength(cell.n);
      for (const drilled of rows) {
        const stored = evaluations.find((e) => e.id === drilled.evaluationId).versions[0].content.results[code];
        expect(drilled.rowType).toBe('rubric_result');
        expect({ rubricCode: drilled.rubricCode, nameSnapshot: drilled.nameSnapshot, weightSnapshot: drilled.weightSnapshot, rating: drilled.rating, comment: drilled.comment }).toEqual({
          rubricCode: code,
          nameSnapshot: stored.nameSnapshot,
          weightSnapshot: stored.weightSnapshot,
          rating: stored.rating,
          comment: stored.comment,
        });
      }
    }
  });
});
