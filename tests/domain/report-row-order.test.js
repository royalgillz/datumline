// The fixed row order and the group labels of a report run in the shared
// reporting module (sub-slice 11a, area A7): `runReport(content, snapshot,
// actor, { now, timezone, scope })` returns its rows in one fixed order per
// grouping, through `orderReportRows(groupBy, rows, names)`, and resolves
// each group label by ID to the current name.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Row order, Report result) and decision G258 of
// docs/research/slice11/decisions-11.md (`runReport` and `orderReportRows`
// in src/domain/metrics/report.js, `runReport` also exported through
// src/domain/metrics.js).
//
// Contract the tests fix where the design leaves the shape open:
//   - `orderReportRows(groupBy, rows, names)` takes report rows
//     `{ groupKey, groupLabel, metrics }` in any order and returns them in
//     the fixed order of the grouping; `names` is a plain object from group
//     key to current name or label (Care Navigator and QAS names, encounter
//     type labels), and the rows given here carry the same labels;
//   - group keys are the program code, the Care Navigator ID, the QAS user
//     ID, the status key, the classification key, the encounter type ID,
//     the snapshot rubric code, a week's Monday date key and a month's
//     `YYYY-MM` key (reporting design, metrics query);
//   - the snapshot is the fixtures' snapshot plus the `programs` (MDATA
//     records, `id` the program code, embedded `encounterTypes`) and
//     `careNavigators` collections the server's reporting snapshot carries,
//     as in tests/domain/report-run.test.js.
// Every case below gives its groups in an order that differs from the fixed
// one (and from plain ID or text order where those differ), so the order
// cannot come from the store, from IDs or from a text sort.
//
// The view and the export both take their rows from runReport
// (RPT-RESULT-006), so the order fixed here is the export's too; the export
// file itself is checked in tests/api/reports/exports.test.js.
//
// Test data only: every name, MRN and identifier below is made up.
// Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { runReport } from '../../src/domain/metrics.js';
import { orderReportRows } from '../../src/domain/metrics/report.js';

import {
  actorOf,
  AS_OF_ISO,
  CN_A,
  CN_B,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  resultEntry,
  rptConfigSnapshot,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  TIMEZONE,
  USERS,
} from '../helpers/server/rpt-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

/** A third Care Navigator whose ID sorts after CN_B's. */
const CN_C = `CN-${testUlid(413)}`;

/** Encounter type IDs in ID order (601 < 602 < 603); their labels run the other way. */
const ET = Object.freeze({ walkIn: `ENT-${testUlid(601)}`, inbound: `ENT-${testUlid(602)}`, callback: `ENT-${testUlid(603)}` });
const ET_LABELS = Object.freeze({ [ET.walkIn]: 'Walk-in visit', [ET.inbound]: 'Inbound call', [ET.callback]: 'Callback' });
const ENCOUNTER_TYPES = Object.freeze(Object.entries(ET_LABELS).map(([id, label]) => ({ id, label, status: 'active' })));

/** Program names run against code order: HAVEN is named last, NOVA first. */
function programRecords({ havenName = 'Zeta Navigation Pilot', novaName = 'Alpha Navigation Pilot', encounterTypes = ENCOUNTER_TYPES } = {}) {
  return [
    { id: PROGRAM_CODE, name: havenName, status: 'active', encounterTypes: structuredClone(encounterTypes) },
    { id: OTHER_PROGRAM_CODE, name: novaName, status: 'active', encounterTypes: structuredClone(encounterTypes) },
  ];
}

/** Current Care Navigator names: CN_B and CN_C share a name that sorts before CN_A's. */
function careNavigatorRecords(names = { [CN_A]: 'Zed Navigator', [CN_B]: 'Ada Navigator', [CN_C]: 'Ada Navigator' }) {
  return Object.entries(names).map(([id, name]) => ({ id, name, employeeId: null, programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE], status: 'active' }));
}

/** The fixture users with current names that sort qasOther before qas (ID order puts qas first). */
function userRecords({ qasName = 'Zoe Reviewer', qasOtherName = 'Abe Reviewer' } = {}) {
  return Object.values(USERS).map((u) => {
    if (u.id === USERS.qas.id) return { ...u, name: qasName };
    if (u.id === USERS.qasOther.id) return { ...u, name: qasOtherName };
    return { ...u };
  });
}

/** The rubric library of the configuration snapshot for the rubric cases. */
const RUBRICS = Object.freeze(
  ['L1', 'L2', 'L3', 'L10', 'L11'].map((code, i) => ({
    rubricId: `RUB-${testUlid(700 + i)}`,
    code,
    revision: 1,
    name: `Rubric ${code}`,
    description: 'Test rubric.',
    category: 'Communication',
    weight: 20,
    ratingGuidance: {},
    naCriteria: null,
  })),
);

/**
 * One evaluation with a single submitted version. The snapshot names it
 * stores (Care Navigator, encounter type) are stale on purpose, so a label
 * or an order taken from them shows.
 */
function evaluation(n, { programCode = PROGRAM_CODE, status = 'closed', careNavigatorId = CN_A, qasUserId = USERS.qas.id, encounterTypeId = ET.inbound, encounterLocal = '2026-09-14T10:30', classification = 'meets_standard', results } = {}) {
  const content = {
    ...rptContent({ careNavigatorId, careNavigatorNameSnapshot: 'Name at audit time', mrn: `TST-${n}-0001`, encounterLocal, ...(results ? { results } : {}) }),
    encounterTypeId,
    encounterTypeNameSnapshot: 'Label at audit time',
  };
  const config = results ? rptConfigSnapshot({ programCode, rubrics: structuredClone(RUBRICS) }) : undefined;
  return rptEvaluation({
    id: `EV-${n}`,
    programCode,
    status,
    qasUserId,
    versions: [rptVersion(1, { programCode, content, scoreClassification: classification, effectiveSeverity: classification, ...(config ? { config } : {}) })],
  });
}

function snapshotWith(evaluations, { programs = programRecords(), careNavigators = careNavigatorRecords(), users = userRecords() } = {}) {
  return { ...snapshotOf({ evaluations, users }), programs, careNavigators };
}

const SEPTEMBER = Object.freeze({ kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30' });
const AUGUST_TO_SEPTEMBER = Object.freeze({ kind: 'fixed', fromDate: '2026-08-01', toDate: '2026-09-30' });

/** A published version's content grouped by `groupBy` with one metric. */
function content(groupBy, metricKey, period = SEPTEMBER) {
  return {
    name: `Row order by ${groupBy}`,
    description: '',
    audience: 'qa_lead',
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period },
    groupBy,
    metrics: [{ key: metricKey, params: {} }],
    chartType: 'table',
  };
}

/** runReport as the Administrator (scope: both fixture programs); every call goes through here. */
function runAsAdmin(reportContent, snapshot) {
  return runReport(reportContent, snapshot, actorOf('admin'), { now: AS_OF_ISO, timezone: TIMEZONE, scope: { programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE] } });
}

const keysOf = (result) => result.rows.map((row) => row.groupKey);
const labelOf = (result, groupKey) => result.rows.find((row) => row.groupKey === groupKey)?.groupLabel;

// Rubric results keyed so their insertion order and text order (L1, L10, L11, L2, L3) both differ from natural order.
const RUBRIC_RESULTS = Object.freeze({
  L11: resultEntry(3, { nameSnapshot: 'Rubric L11', weightSnapshot: 20 }),
  L10: resultEntry(4, { nameSnapshot: 'Rubric L10', weightSnapshot: 20 }),
  L2: resultEntry(5, { nameSnapshot: 'Rubric L2', weightSnapshot: 20 }),
  L1: resultEntry(4, { nameSnapshot: 'Rubric L1', weightSnapshot: 20 }),
  L3: resultEntry(3, { nameSnapshot: 'Rubric L3', weightSnapshot: 20 }),
});

/**
 * One case per grouping: the evaluations (in store order unlike the fixed
 * order), the metric, the period and the expected group keys.
 */
const CASES = [
  {
    spec: 'RPT-ROWS-001',
    groupBy: 'program',
    metric: 'quality.evaluations',
    evaluations: () => [evaluation(1401, { programCode: OTHER_PROGRAM_CODE, careNavigatorId: CN_B }), evaluation(1402)],
    // By code, although the names run the other way (NOVA is "Alpha ...", HAVEN "Zeta ...").
    expected: [PROGRAM_CODE, OTHER_PROGRAM_CODE],
  },
  {
    spec: 'RPT-ROWS-002',
    groupBy: 'care_navigator',
    metric: 'quality.evaluations',
    evaluations: () => [evaluation(1411, { careNavigatorId: CN_C }), evaluation(1412, { careNavigatorId: CN_A }), evaluation(1413, { careNavigatorId: CN_B })],
    // Current name first ("Ada" before "Zed"), then ID for the two "Ada Navigator" rows; ID order alone would be A, B, C.
    expected: [CN_B, CN_C, CN_A],
  },
  {
    spec: 'RPT-ROWS-002',
    groupBy: 'qas',
    metric: 'evaluations.submitted',
    evaluations: () => [evaluation(1421, { qasUserId: USERS.qas.id }), evaluation(1422, { qasUserId: USERS.qasOther.id })],
    // "Abe Reviewer" (qasOther) before "Zoe Reviewer" (qas); ID order would put qas first.
    expected: [USERS.qasOther.id, USERS.qas.id],
  },
  {
    spec: 'RPT-ROWS-003',
    groupBy: 'status',
    metric: 'evaluations.submitted',
    evaluations: () => ['assigned_ops', 'closed', 'coaching_delivered', 'returned', 'submitted'].map((status, i) => evaluation(1431 + i, { status })),
    // Workflow order; text order would be assigned_ops, closed, coaching_delivered, returned, submitted.
    expected: ['submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed'],
  },
  {
    spec: 'RPT-ROWS-004',
    groupBy: 'classification',
    metric: 'quality.evaluations',
    evaluations: () => ['critical', 'high', 'medium', 'meets_standard'].map((classification, i) => evaluation(1441 + i, { classification })),
    expected: ['meets_standard', 'medium', 'high', 'critical'],
  },
  {
    spec: 'RPT-ROWS-005',
    groupBy: 'encounter_type',
    metric: 'quality.evaluations',
    evaluations: () => [evaluation(1451, { encounterTypeId: ET.walkIn }), evaluation(1452, { encounterTypeId: ET.inbound }), evaluation(1453, { encounterTypeId: ET.callback })],
    // By current label (Callback, Inbound call, Walk-in visit); ID order would be the reverse.
    expected: [ET.callback, ET.inbound, ET.walkIn],
  },
  {
    spec: 'RPT-ROWS-006',
    groupBy: 'rubric',
    metric: 'rubric.avg_rating',
    evaluations: () => [evaluation(1461, { results: structuredClone(RUBRIC_RESULTS) })],
    expected: ['L1', 'L2', 'L3', 'L10', 'L11'],
  },
  {
    spec: 'RPT-ROWS-007',
    groupBy: 'month',
    metric: 'quality.evaluations',
    period: AUGUST_TO_SEPTEMBER,
    evaluations: () => [evaluation(1471, { encounterLocal: '2026-09-14T10:30' }), evaluation(1472, { encounterLocal: '2026-08-20T10:30' })],
    expected: ['2026-08', '2026-09'],
  },
];

describe('runReport: the fixed row order per grouping', () => {
  // @spec RPT-ROWS-001, RPT-ROWS-002, RPT-ROWS-003, RPT-ROWS-004, RPT-ROWS-005, RPT-ROWS-006, RPT-ROWS-007
  it.each(CASES)('$spec: rows grouped by $groupBy come in the fixed order', ({ groupBy, metric, period, evaluations, expected }) => {
    const result = runAsAdmin(content(groupBy, metric, period), snapshotWith(evaluations()));
    expect(keysOf(result)).toEqual(expected);
  });

  // @spec RPT-ROWS-007
  it('orders week rows chronologically by their Monday, across a month boundary', () => {
    const snapshot = snapshotWith([
      evaluation(1481, { encounterLocal: '2026-09-23T10:30' }),
      evaluation(1482, { encounterLocal: '2026-08-26T10:30' }),
      evaluation(1483, { encounterLocal: '2026-09-02T10:30' }),
    ]);
    const keys = keysOf(runAsAdmin(content('week', 'quality.evaluations', AUGUST_TO_SEPTEMBER), snapshot));

    // Every week holding an encounter has its row (Mondays 2026-08-24, 2026-08-31, 2026-09-21) ...
    expect(keys).toEqual(expect.arrayContaining(['2026-08-24', '2026-08-31', '2026-09-21']));
    // ... and the rows run strictly forward in time.
    const times = keys.map((key) => Date.parse(`${key}T00:00:00Z`));
    expect(times.every((t) => Number.isFinite(t))).toBe(true);
    for (let i = 1; i < times.length; i += 1) expect(times[i]).toBeGreaterThan(times[i - 1]);
  });

  // @spec RPT-ROWS-002
  it('orders Care Navigator rows by the current name, so a rename moves the row', () => {
    const evaluations = [evaluation(1491, { careNavigatorId: CN_A }), evaluation(1492, { careNavigatorId: CN_B })];
    const reportContent = content('care_navigator', 'quality.evaluations');

    const before = runAsAdmin(reportContent, snapshotWith(evaluations, { careNavigators: careNavigatorRecords({ [CN_A]: 'Ada Navigator', [CN_B]: 'Bea Navigator' }) }));
    expect(keysOf(before)).toEqual([CN_A, CN_B]);

    const after = runAsAdmin(reportContent, snapshotWith(evaluations, { careNavigators: careNavigatorRecords({ [CN_A]: 'Zed Navigator', [CN_B]: 'Bea Navigator' }) }));
    expect(keysOf(after)).toEqual([CN_B, CN_A]);
  });
});

describe('orderReportRows: one ordering whatever order the rows arrive in', () => {
  const row = (groupKey, groupLabel = groupKey) => ({ groupKey, groupLabel, metrics: [] });

  const ORDER_CASES = [
    { groupBy: 'program', rows: [row('NOVA', 'Alpha Navigation Pilot'), row('ATLAS', 'Zeta Navigation Pilot'), row('HAVEN', 'Haven Navigation Pilot')], expected: ['ATLAS', 'HAVEN', 'NOVA'] },
    {
      groupBy: 'care_navigator',
      rows: [row(CN_A, 'Zed Navigator'), row(CN_C, 'Ada Navigator'), row(CN_B, 'Ada Navigator')],
      expected: [CN_B, CN_C, CN_A],
    },
    { groupBy: 'qas', rows: [row(USERS.qas.id, 'Zoe Reviewer'), row(USERS.qasOther.id, 'Abe Reviewer')], expected: [USERS.qasOther.id, USERS.qas.id] },
    {
      groupBy: 'status',
      rows: ['closed', 'submitted', 'coaching_delivered', 'assigned_ops', 'returned'].map((key) => row(key)),
      expected: ['submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed'],
    },
    { groupBy: 'classification', rows: ['high', 'meets_standard', 'critical', 'medium'].map((key) => row(key)), expected: ['meets_standard', 'medium', 'high', 'critical'] },
    { groupBy: 'encounter_type', rows: [row(ET.walkIn, ET_LABELS[ET.walkIn]), row(ET.callback, ET_LABELS[ET.callback]), row(ET.inbound, ET_LABELS[ET.inbound])], expected: [ET.callback, ET.inbound, ET.walkIn] },
    { groupBy: 'rubric', rows: ['L10', 'L2', 'L11', 'L1', 'L9', 'L20'].map((key) => row(key)), expected: ['L1', 'L2', 'L9', 'L10', 'L11', 'L20'] },
    { groupBy: 'week', rows: ['2026-10-05', '2026-09-28', '2027-01-04', '2026-12-28'].map((key) => row(key, `Week of ${key}`)), expected: ['2026-09-28', '2026-10-05', '2026-12-28', '2027-01-04'] },
    { groupBy: 'month', rows: ['2027-01', '2026-11', '2026-12'].map((key) => row(key)), expected: ['2026-11', '2026-12', '2027-01'] },
  ];

  // @spec RPT-ROWS-001, RPT-ROWS-002, RPT-ROWS-003, RPT-ROWS-004, RPT-ROWS-005, RPT-ROWS-006, RPT-ROWS-007
  it.each(ORDER_CASES)('puts $groupBy rows in the fixed order from any input order', ({ groupBy, rows, expected }) => {
    const names = Object.fromEntries(rows.map((r) => [r.groupKey, r.groupLabel]));
    expect(orderReportRows(groupBy, rows, names).map((r) => r.groupKey)).toEqual(expected);
    expect(orderReportRows(groupBy, [...rows].reverse(), names).map((r) => r.groupKey)).toEqual(expected);
  });

  // @spec RPT-ROWS-008
  it.each(CASES)('$groupBy: the run returns the same row order when the store holds the records in reverse, and re-ordering its rows changes nothing', ({ groupBy, metric, period, evaluations, expected }) => {
    const reportContent = content(groupBy, metric, period);
    const forward = runAsAdmin(reportContent, snapshotWith(evaluations()));
    const reversed = runAsAdmin(reportContent, snapshotWith(evaluations().reverse()));

    expect(keysOf(reversed)).toEqual(keysOf(forward));
    expect(reversed.rows.map((r) => r.groupLabel)).toEqual(forward.rows.map((r) => r.groupLabel));
    // The ordering every consumer of the result (view, drill, export) relies on is a fixed point of orderReportRows.
    const names = Object.fromEntries(forward.rows.map((r) => [r.groupKey, r.groupLabel]));
    expect(orderReportRows(groupBy, [...forward.rows].reverse(), names).map((r) => r.groupKey)).toEqual(expected);
  });
});

describe('runReport: group labels resolve by ID to the current name', () => {
  // @spec RPT-RESULT-005
  it('labels a Care Navigator row with the name current at run time, not the name at publish or audit time', () => {
    const evaluations = [evaluation(1501, { careNavigatorId: CN_A })];
    const reportContent = content('care_navigator', 'quality.evaluations');

    const atPublish = runAsAdmin(reportContent, snapshotWith(evaluations, { careNavigators: careNavigatorRecords({ [CN_A]: 'Test Navigator One' }) }));
    expect(labelOf(atPublish, CN_A)).toBe('Test Navigator One');

    // The Care Navigator is renamed after the definition was published; the same content now runs.
    const afterRename = runAsAdmin(reportContent, snapshotWith(evaluations, { careNavigators: careNavigatorRecords({ [CN_A]: 'Test Navigator Renamed' }) }));
    expect(labelOf(afterRename, CN_A)).toBe('Test Navigator Renamed');
    expect(labelOf(afterRename, CN_A)).not.toBe('Name at audit time');
  });

  // @spec RPT-RESULT-005
  it('labels QAS rows with the current user name, not the evaluation name snapshot', () => {
    const result = runAsAdmin(content('qas', 'evaluations.submitted'), snapshotWith([evaluation(1511, { qasUserId: USERS.qas.id })], { users: userRecords({ qasName: 'Test Reviewer Renamed' }) }));
    expect(labelOf(result, USERS.qas.id)).toBe('Test Reviewer Renamed');
  });

  // @spec RPT-RESULT-005
  it('labels program rows with the current program name looked up by the program code, which is the record ID', () => {
    const snapshot = snapshotWith([evaluation(1521), evaluation(1522, { programCode: OTHER_PROGRAM_CODE, careNavigatorId: CN_B })], {
      programs: programRecords({ havenName: 'Haven Pilot Renamed', novaName: 'Nova Pilot Renamed' }),
    });
    const result = runAsAdmin(content('program', 'quality.evaluations'), snapshot);
    expect(labelOf(result, PROGRAM_CODE)).toBe('Haven Pilot Renamed');
    expect(labelOf(result, OTHER_PROGRAM_CODE)).toBe('Nova Pilot Renamed');
  });

  // @spec RPT-RESULT-005
  it('labels encounter type rows with the current label from the program, not the stored label snapshot', () => {
    const renamed = ENCOUNTER_TYPES.map((et) => (et.id === ET.inbound ? { ...et, label: 'Inbound call (renamed)' } : et));
    const snapshot = snapshotWith([evaluation(1531, { encounterTypeId: ET.inbound })], { programs: programRecords({ encounterTypes: renamed }) });
    const result = runAsAdmin(content('encounter_type', 'quality.evaluations'), snapshot);
    expect(labelOf(result, ET.inbound)).toBe('Inbound call (renamed)');
  });
});
