// RPT Time to audit in the shared reporting module (src/domain/metrics.js):
// the Measured attempts population, the attempt-date key of a measured
// attempt, `effort.active_minutes[stageType]` and
// `effort.my_active_minutes[stageType]`, the `not_measured` and
// `other_method` exclusions, the `minutes` display, the measured attempt
// drill rows, the `time_to_audit` chart (rows, seeded buckets, headline and
// subtitle), and the guards: no person in any active-time figure, no raw
// `activeTime[]` element in any row, and no SLA figure reading active time.
//
// Staged under tests/_pending/domain/; the 4a pre-flight moves it to
// tests/domain/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Populations: Measured attempts; Period basis and time zones; Active time
// (Time to audit); Drill rows; Charts) and decisions G73, G74, G76 and G77 of
// docs/research/slice4/decisions-4.md.
//
// Contract the tests fix where the designs leave the shape open:
//   - Catalog entries `effort.active_minutes` and `effort.my_active_minutes`:
//     unit `minutes`, population `measured_attempts`, period basis
//     `attempt_date`, the one param `stageType`, drill row type
//     `measured_attempt`; `effort.my_active_minutes` lists the roles
//     `['qas', 'ops_personnel']` (G73).
//   - `populationFor(key, snapshot, actor)` of an effort key returns one row
//     per completed attempt in the SLA attempts scope: `id` (the attempt),
//     `evaluationId`, and `activeTime`, the `activeTime[]` elements of the
//     attempt's chain (every attempt sharing its `chainRootAttemptId`).
//   - A MetricValue's `excluded` counts attempts by reason:
//     `not_measured` (no element) and `other_method` (every element under
//     another `methodKey`); `effort.my_active_minutes` never carries
//     `not_measured` (G77).
//   - Measured attempt drill rows (G76): `rowType: 'measured_attempt'`, the
//     attempt fields (`id` the attempt, `evaluationId`, `programCode`,
//     `stageType`, `attemptNumber`, `startedAtIso`, `closedAtIso`), plus
//     `activeMinutes` (chain sum of current-method seconds over 60) and
//     `reportCount` (chain sum). The worker names (RPT-EFFORT-008) are the
//     drill-down query's and are asserted in tests/api/reports/effort.test.js.
//   - `chartFor('time_to_audit', request, snapshot, actor, at)` (G74): `rows`
//     `[{ key (week Monday), [stageType]: MetricValue, seeded: { [stageType]:
//     boolean } }]`, `stages` in SLA stage order, `bucket: 'week'`; headline
//     "Median time to audit for {stage phrase} {X} min, up or down D min from the
//     previous {span}", null while the comparison is suppressed; subtitle
//     "Median active minutes by week, by attempt date, {from} to {to},
//     measured {m} of {t} attempts".
//
// Out of scope here: the server's allow rule, the Insights bundle slots and
// the worker names in drill rows (tests/api/reports/effort.test.js); the
// Time to audit screens (sub-slice 4c).
//
// Calendar: every attempt runs under the HAVEN calendar snapshot of
// rpt-domain-fixtures.js (America/New_York, EDT is UTC-4 in September 2026)
// unless a test overrides its zone.
//
// Test data only: every ID below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { CHART_KEYS, chartFor, computeMetrics, METRICS, metricValue, populationFor } from '../../src/domain/metrics.js';
import { roundTicks } from '../../src/domain/metrics/axis.js';
import { SLA_STAGE_TYPES } from '../../src/domain/constants.js';
import { ACTIVE_TIME_METHOD_KEY } from '../../src/domain/workflow.js';

import { actorOf, AS_OF_ISO, att, drillAt, idsOf, rptAttempt, rptEvaluation, snapshotOf, TIMEZONE, USERS, valueOf } from '../helpers/server/rpt-domain-fixtures.js';

const EFFORT_KEYS = Object.freeze(['effort.active_minutes', 'effort.my_active_minutes']);
const SEPTEMBER = Object.freeze({ fromDate: '2026-09-01', toDate: '2026-09-30' });
const OTHER_METHOD = 'legacy_focus_count';
const SUBMISSION = Object.freeze({ stageType: 'qas_submission' });
/** The field names a raw `activeTime[]` element carries; none may leave the server-side computation. */
const RAW_ELEMENT_KEYS = Object.freeze(['activeTime', 'activeSeconds', 'methodKey', 'firstReportedAtIso', 'lastReportedAtIso']);

// ---------------------------------------------------------------------------
// Builders

/** One `activeTime[]` element in EVAL's shape for an attempt and user. */
function element(attempt, userId, activeSeconds, { methodKey = ACTIVE_TIME_METHOD_KEY, source = 'client', reportCount = 1 } = {}) {
  return {
    attemptId: attempt.id,
    stageType: attempt.stageType,
    userId,
    activeSeconds,
    reportCount,
    firstReportedAtIso: attempt.startedAtIso,
    lastReportedAtIso: attempt.closedAtIso ?? attempt.startedAtIso,
    methodKey,
    source,
  };
}

/** An evaluation with its attempts and active time (rptEvaluation leaves `activeTime` empty). */
function evaluationWith(id, slaAttempts, activeTime, fields = {}) {
  return { ...rptEvaluation({ id, status: 'submitted', slaAttempts, ...fields }), activeTime };
}

/** A completed attempt worked by `owners`, started the morning before it closed. */
function completed(n, stageType, closedAtIso, { owners = [USERS.qas.id], ...rest } = {}) {
  const startedAtIso = new Date(Date.parse(closedAtIso) - 5 * 60 * 60 * 1000).toISOString();
  return rptAttempt({ n, stageType, owners, startedAtIso, closedAtIso, ...rest });
}

/**
 * The main world, qas_submission unless named, every completion in September
 * 2026 unless named:
 *   - EV-1301: one attempt, the QAS 600 s (10 min);
 *   - EV-1302: one attempt reassigned from the QAS to qasOther, 900 s and
 *     300 s (20 min); authored by and assigned to qasOther, so the QAS cannot
 *     see the evaluation;
 *   - EV-1303: a deleted draft's withdrawn attempt (300 s) restored into a
 *     continuation completed with 1500 s: one chain, 30 min;
 *   - EV-1304: the QAS 2400 s under the current method and qasOther 600 s
 *     under another method (40 min);
 *   - EV-1305: completed with no element (not measured);
 *   - EV-1306: completed with only an element under another method;
 *   - EV-1307: an open attempt with an element (not completed);
 *   - EV-1308: a withdrawn attempt with no continuation (not completed);
 *   - EV-1309: completed on 2026-10-02 (outside September), 6000 s;
 *   - EV-1310: a qas_rework attempt, 3000 s (50 min);
 *   - EV-1311: an ops_coaching attempt of opsA, 720 s (12 min).
 */
function mainWorld() {
  const a1 = completed(1, 'qas_submission', '2026-09-08T18:00:00.000Z');
  const a2 = completed(2, 'qas_submission', '2026-09-09T18:00:00.000Z', { owners: [USERS.qas.id, USERS.qasOther.id] });
  const a3 = completed(3, 'qas_submission', '2026-09-09T15:00:00.000Z', { closureKind: 'withdrawn' });
  const a4 = completed(4, 'qas_submission', '2026-09-10T17:00:00.000Z', { continuesAttemptId: a3.id, chainRootAttemptId: a3.id });
  const a5 = completed(5, 'qas_submission', '2026-09-11T18:00:00.000Z');
  const a6 = completed(6, 'qas_submission', '2026-09-14T18:00:00.000Z');
  const a7 = completed(7, 'qas_submission', '2026-09-15T18:00:00.000Z');
  const a8 = rptAttempt({ n: 8, stageType: 'qas_submission', owners: [USERS.qas.id], startedAtIso: '2026-09-16T13:00:00.000Z' });
  const a9 = completed(9, 'qas_submission', '2026-09-16T18:00:00.000Z', { closureKind: 'withdrawn' });
  const a10 = completed(10, 'qas_submission', '2026-10-02T18:00:00.000Z');
  const a11 = completed(11, 'qas_rework', '2026-09-16T18:00:00.000Z');
  const a12 = completed(12, 'ops_coaching', '2026-09-17T18:00:00.000Z', { owners: [USERS.opsA.id] });
  const qasOther = { qasUserId: USERS.qasOther.id, assignedQasUserId: USERS.qasOther.id };
  const evaluations = [
    evaluationWith('EV-1301', [a1], [element(a1, USERS.qas.id, 600)]),
    evaluationWith('EV-1302', [a2], [element(a2, USERS.qas.id, 900), element(a2, USERS.qasOther.id, 300)], qasOther),
    evaluationWith('EV-1303', [a3, a4], [element(a3, USERS.qas.id, 300), element(a4, USERS.qas.id, 1500)]),
    evaluationWith('EV-1304', [a5], [element(a5, USERS.qas.id, 2400), element(a5, USERS.qasOther.id, 600, { methodKey: OTHER_METHOD })]),
    evaluationWith('EV-1305', [a6], []),
    evaluationWith('EV-1306', [a7], [element(a7, USERS.qas.id, 1200, { methodKey: OTHER_METHOD })]),
    evaluationWith('EV-1307', [a8], [element(a8, USERS.qas.id, 999)], { status: 'draft', submittedAtIso: null }),
    evaluationWith('EV-1308', [a9], [element(a9, USERS.qas.id, 999)], { status: 'draft', submittedAtIso: null }),
    evaluationWith('EV-1309', [a10], [element(a10, USERS.qas.id, 6000)]),
    evaluationWith('EV-1310', [a11], [element(a11, USERS.qas.id, 3000)], { status: 'submitted' }),
    evaluationWith('EV-1311', [a12], [element(a12, USERS.opsA.id, 720)], { status: 'coaching_delivered', assignedOpsUserId: USERS.opsA.id, opsAssigneeUserIds: [USERS.opsA.id] }),
  ];
  return { snapshot: snapshotOf({ evaluations }), attempts: { a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12 } };
}

/**
 * The trend world, all qas_submission. Previous 14 days (2026-08-31 to
 * 2026-09-13): three attempts of 20 min. Current period (2026-09-14 to
 * 2026-09-27): week of 2026-09-14, 20, 25 (one seeded element) and 30 min;
 * week of 2026-09-21, 25 and 30 min and one attempt not measured.
 * Current median 25 over 5 measured of 6 completed attempts; previous 20.
 */
function trendWorld({ withPrevious = true } = {}) {
  return snapshotOf({ evaluations: trendEvaluations({ withPrevious }) });
}

/**
 * The trend world's evaluations for one stage; `previousSeconds` sets the
 * previous-period attempts and `firstN` keeps attempt and evaluation IDs
 * apart when two stages share a world.
 */
function trendEvaluations({ stageType = 'qas_submission', withPrevious = true, previousSeconds = 1200, firstN = 100 } = {}) {
  const evaluations = [];
  let n = firstN;
  const add = (closedAtIso, seconds, { source = 'client' } = {}) => {
    n += 1;
    const attempt = completed(n, stageType, closedAtIso);
    evaluations.push(evaluationWith(`EV-${1300 + n}`, [attempt], seconds === null ? [] : [element(attempt, USERS.qas.id, seconds, { source })]));
  };
  if (withPrevious) for (const day of ['01', '02', '03']) add(`2026-09-${day}T18:00:00.000Z`, previousSeconds);
  add('2026-09-15T18:00:00.000Z', 1200);
  add('2026-09-16T18:00:00.000Z', 1500, { source: 'seed' });
  add('2026-09-17T18:00:00.000Z', 1800);
  add('2026-09-22T18:00:00.000Z', 1500);
  add('2026-09-23T18:00:00.000Z', 1800);
  add('2026-09-24T18:00:00.000Z', null);
  return evaluations;
}

const TREND_PERIOD = Object.freeze({ fromDate: '2026-09-14', toDate: '2026-09-27' });
const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });

/** The dotted paths of every raw active-time field inside `node`. */
function rawActiveTimePaths(node, path = '', out = []) {
  if (Array.isArray(node)) node.forEach((item, i) => rawActiveTimePaths(item, `${path}[${i}]`, out));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (RAW_ELEMENT_KEYS.includes(key)) out.push(path ? `${path}.${key}` : key);
      rawActiveTimePaths(value, path ? `${path}.${key}` : key, out);
    }
  }
  return out;
}

const minutesOf = (rows) => Object.fromEntries(rows.map((row) => [row.id, row.activeMinutes]));

// ---------------------------------------------------------------------------
// Catalog

describe('the effort catalog entries', () => {
  // @spec RPT-EFFORT-001, RPT-EFFORT-004, RPT-POP-022, RPT-PERIOD-045
  it('defines both effort keys in minutes over measured attempts by attempt date, one stageType param, drilling to measured attempt rows', () => {
    for (const key of EFFORT_KEYS) {
      expect(METRICS[key], key).toMatchObject({ unit: 'minutes', population: 'measured_attempts', periodBasis: 'attempt_date', minN: 3 });
      expect([...METRICS[key].params], key).toEqual(['stageType']);
      expect(METRICS[key].drill.rowType, key).toBe('measured_attempt');
    }
  });

  // @spec RPT-EFFORT-007
  it('lists QAS and Operational Personnel as the roles of the own figure', () => {
    expect([...METRICS['effort.my_active_minutes'].roles].sort()).toEqual(['ops_personnel', 'qas']);
  });

  // @spec RPT-EFFORT-009
  it('takes no person parameter on either effort key', () => {
    for (const key of EFFORT_KEYS) {
      for (const name of METRICS[key].params) expect(name, key).not.toMatch(/user|qas|ops|careNavigator/i);
    }
  });
});

// ---------------------------------------------------------------------------
// Population and period

describe('the Measured attempts population', () => {
  // @spec RPT-POP-022
  it('holds every completed attempt of the SLA attempts scope, never an open or withdrawn one', () => {
    const { snapshot, attempts: a } = mainWorld();
    const rows = populationFor('effort.active_minutes', snapshot, actorOf('qaLead'));
    expect(idsOf(rows)).toEqual([a.a1, a.a2, a.a4, a.a5, a.a6, a.a7, a.a10, a.a11, a.a12].map((x) => x.id).sort());
    for (const excluded of [a.a3, a.a8, a.a9]) expect(idsOf(rows)).not.toContain(excluded.id);
  });

  // @spec RPT-POP-022
  it('joins each attempt with the active-time elements of its whole chain', () => {
    const { snapshot, attempts: a } = mainWorld();
    const rows = populationFor('effort.active_minutes', snapshot, actorOf('qaLead'));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const restored = byId.get(a.a4.id);
    expect(restored.evaluationId).toBe('EV-1303');
    expect(restored.activeTime.map((e) => [e.attemptId, e.activeSeconds]).sort()).toEqual([
      [a.a3.id, 300],
      [a.a4.id, 1500],
    ].sort());
    expect(byId.get(a.a2.id).activeTime.map((e) => e.userId).sort()).toEqual([USERS.qas.id, USERS.qasOther.id].sort());
    expect(byId.get(a.a6.id).activeTime).toEqual([]);
  });

  // @spec RPT-PERIOD-045
  it("dates a measured attempt by its closedAtIso in the attempt's calendar zone, not by its start", () => {
    const attempt = completed(40, 'qas_submission', '2026-09-15T03:00:00.000Z', { startedAtIso: '2026-09-11T14:00:00.000Z' });
    const snapshot = snapshotOf({ evaluations: [evaluationWith('EV-1340', [attempt], [element(attempt, USERS.qas.id, 600)])] });
    const qaLead = actorOf('qaLead');
    // 03:00Z on the 15th is 23:00 on the 14th in New York.
    expect(valueOf('effort.active_minutes', snapshot, qaLead, { params: SUBMISSION, period: { fromDate: '2026-09-14', toDate: '2026-09-14' } }).n).toBe(1);
    expect(valueOf('effort.active_minutes', snapshot, qaLead, { params: SUBMISSION, period: { fromDate: '2026-09-15', toDate: '2026-09-15' } }).n).toBe(0);
    expect(valueOf('effort.active_minutes', snapshot, qaLead, { params: SUBMISSION, period: { fromDate: '2026-09-11', toDate: '2026-09-11' } }).n).toBe(0);
  });

  // @spec RPT-PERIOD-045
  it("uses the attempt's own calendarSnapshot.timezone even where the viewer's zone gives another date", () => {
    const base = completed(41, 'qas_submission', '2026-09-15T05:30:00.000Z');
    const attempt = { ...base, calendarSnapshot: { ...base.calendarSnapshot, timezone: 'America/Los_Angeles' } };
    const snapshot = snapshotOf({ evaluations: [evaluationWith('EV-1341', [attempt], [element(attempt, USERS.qas.id, 600)])] });
    const qaLead = actorOf('qaLead');
    // 05:30Z is 22:30 on the 14th in Los Angeles and 01:30 on the 15th in New York (the viewer zone).
    expect(valueOf('effort.active_minutes', snapshot, qaLead, { params: SUBMISSION, period: { fromDate: '2026-09-14', toDate: '2026-09-14' } }).n).toBe(1);
    expect(valueOf('effort.active_minutes', snapshot, qaLead, { params: SUBMISSION, period: { fromDate: '2026-09-15', toDate: '2026-09-15' } }).n).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The figures

describe('effort.active_minutes', () => {
  // @spec RPT-EFFORT-001, RPT-EFFORT-002, RPT-EFFORT-003
  it('is the median of per-attempt chain minutes over the stage, current method only, with not_measured and other_method excluded', () => {
    const { snapshot } = mainWorld();
    const value = valueOf('effort.active_minutes', snapshot, actorOf('qaLead'), { params: SUBMISSION, period: SEPTEMBER });
    // 10, 20 (two people), 30 (restored chain), 40 (other-method seconds left out): median 25.
    expect(value.unit).toBe('minutes');
    expect(value.value).toBe(25);
    expect(value.n).toBe(4);
    expect(value.excluded).toEqual({ not_measured: 1, other_method: 1 });
    expect(value.basis.periodBasis).toBe('attempt_date');
  });

  // @spec RPT-EFFORT-001
  it('reads only the requested stage', () => {
    const { snapshot } = mainWorld();
    const rework = valueOf('effort.active_minutes', snapshot, actorOf('qaLead'), { params: { stageType: 'qas_rework' }, period: SEPTEMBER });
    expect(rework.value).toBe(50);
    expect(rework.n).toBe(1);
    const coaching = valueOf('effort.active_minutes', snapshot, actorOf('admin'), { params: { stageType: 'ops_coaching' }, period: SEPTEMBER });
    expect(coaching.value).toBe(12);
    expect(coaching.n).toBe(1);
  });

  // @spec RPT-EFFORT-001
  it('counts only attempts completed in the period', () => {
    const { snapshot } = mainWorld();
    const october = valueOf('effort.active_minutes', snapshot, actorOf('qaLead'), { params: SUBMISSION, period: { fromDate: '2026-10-01', toDate: '2026-10-05' } });
    expect(october.value).toBe(100);
    expect(october.n).toBe(1);
  });

  // @spec RPT-EFFORT-002
  it('excludes as other_method an attempt whose elements all carry another method, never mixing the two', () => {
    const attempt = completed(42, 'qas_submission', '2026-09-08T18:00:00.000Z');
    const snapshot = snapshotOf({
      evaluations: [evaluationWith('EV-1342', [attempt], [element(attempt, USERS.qas.id, 600, { methodKey: OTHER_METHOD }), element(attempt, USERS.qasOther.id, 1200, { methodKey: OTHER_METHOD })])],
    });
    const value = valueOf('effort.active_minutes', snapshot, actorOf('qaLead'), { params: SUBMISSION, period: SEPTEMBER });
    expect(value.n).toBe(0);
    expect(value.value).toBeNull();
    expect(value.excluded).toEqual({ other_method: 1 });
  });

  // @spec RPT-VALUE-027, RPT-EFFORT-001
  it('displays the median with one decimal, "min" and n', () => {
    const { snapshot } = mainWorld();
    expect(valueOf('effort.active_minutes', snapshot, actorOf('qaLead'), { params: SUBMISSION, period: SEPTEMBER }).display).toBe('25.0 min (n = 4)');
  });
});

describe('effort.my_active_minutes', () => {
  // @spec RPT-EFFORT-004
  it("is the median over the actor's own elements only, whether or not the actor can still see the evaluation", () => {
    const { snapshot } = mainWorld();
    const qas = actorOf('qas');
    const hidden = snapshot.evaluations.find((e) => e.id === 'EV-1302');
    expect(snapshot.canSee(qas, 'evaluations', hidden), 'the QAS cannot see EV-1302').toBe(false);
    const value = valueOf('effort.my_active_minutes', snapshot, qas, { params: SUBMISSION, period: SEPTEMBER });
    // Own seconds: 600 (10), 900 on the hidden EV-1302 (15), 300 + 1500 (30), 2400 (40): median 22.5.
    expect(value.value).toBe(22.5);
    expect(value.n).toBe(4);
  });

  // @spec RPT-EFFORT-004, RPT-EFFORT-002, RPT-EFFORT-003
  it('counts only attempts the actor reported time on: other_method only, never not_measured', () => {
    const { snapshot } = mainWorld();
    const mine = valueOf('effort.my_active_minutes', snapshot, actorOf('qas'), { params: SUBMISSION, period: SEPTEMBER });
    expect(mine.excluded).toEqual({ other_method: 1 });
    const other = valueOf('effort.my_active_minutes', snapshot, actorOf('qasOther'), { params: SUBMISSION, period: SEPTEMBER });
    // qasOther: 300 s on EV-1302 (5 min); the other-method element on EV-1304 is excluded.
    expect(other.value).toBe(5);
    expect(other.n).toBe(1);
    expect(other.excluded).toEqual({ other_method: 1 });
  });

  // @spec RPT-EFFORT-004
  it('gives Operational Personnel their own ops_coaching figure', () => {
    const { snapshot } = mainWorld();
    const value = valueOf('effort.my_active_minutes', snapshot, actorOf('opsA'), { params: { stageType: 'ops_coaching' }, period: SEPTEMBER });
    expect(value.value).toBe(12);
    expect(value.n).toBe(1);
    expect(valueOf('effort.my_active_minutes', snapshot, actorOf('opsB'), { params: { stageType: 'ops_coaching' }, period: SEPTEMBER }).n).toBe(0);
  });
});

describe('the minutes display', () => {
  // @spec RPT-VALUE-027
  it('formats a minutes value with one decimal, "min" and "(n = <n>)"', () => {
    const base = { key: 'effort.active_minutes', params: SUBMISSION, unit: 'minutes', basis: SEPTEMBER, asOfIso: AS_OF_ISO };
    expect(metricValue({ ...base, value: 12.5, n: 40 }).display).toBe('12.5 min (n = 40)');
    expect(metricValue({ ...base, value: 12, n: 3 }).display).toBe('12.0 min (n = 3)');
    expect(metricValue({ ...base, value: 7.46, n: 5 }).display).toBe('7.5 min (n = 5)');
  });
});

// ---------------------------------------------------------------------------
// Drill rows

describe('measured attempt drill rows', () => {
  // @spec RPT-DRILL-015, RPT-DRILL-025, RPT-EFFORT-001
  it('returns one measured_attempt row per measured attempt, with the attempt fields, active minutes and report count', () => {
    const { snapshot, attempts: a } = mainWorld();
    const rows = drillAt({ key: 'effort.active_minutes', params: SUBMISSION, part: 'population', ...SEPTEMBER }, snapshot, actorOf('qaLead'));
    expect(rows).toHaveLength(4);
    expect(idsOf(rows)).toEqual([a.a1.id, a.a2.id, a.a4.id, a.a5.id].sort());
    for (const row of rows) expect(row.rowType).toBe('measured_attempt');
    expect(minutesOf(rows)).toEqual({ [a.a1.id]: 10, [a.a2.id]: 20, [a.a4.id]: 30, [a.a5.id]: 40 });
    const restored = rows.find((row) => row.id === a.a4.id);
    expect(restored).toMatchObject({
      evaluationId: 'EV-1303',
      programCode: a.a4.programCode,
      stageType: 'qas_submission',
      attemptNumber: a.a4.attemptNumber,
      startedAtIso: a.a4.startedAtIso,
      closedAtIso: a.a4.closedAtIso,
      reportCount: 2,
    });
    expect(rows.find((row) => row.id === a.a2.id).reportCount).toBe(2);
    expect(rows.find((row) => row.id === a.a1.id).reportCount).toBe(1);
  });

  // @spec RPT-DRILL-015, RPT-DRILL-025, RPT-EFFORT-004
  it("drills the own figure to the actor's measured attempts, the hidden evaluation's included", () => {
    const { snapshot, attempts: a } = mainWorld();
    const rows = drillAt({ key: 'effort.my_active_minutes', params: SUBMISSION, part: 'population', ...SEPTEMBER }, snapshot, actorOf('qas'));
    expect(idsOf(rows)).toEqual([a.a1.id, a.a2.id, a.a4.id, a.a5.id].sort());
    for (const row of rows) expect(row.rowType).toBe('measured_attempt');
  });

  // @spec RPT-EFFORT-010
  it('never carries a raw activeTime element in a figure or a drill row', () => {
    const { snapshot } = mainWorld();
    for (const [key, actor] of [
      ['effort.active_minutes', actorOf('qaLead')],
      ['effort.my_active_minutes', actorOf('qas')],
    ]) {
      const value = valueOf(key, snapshot, actor, { params: SUBMISSION, period: SEPTEMBER });
      const rows = drillAt({ key, params: SUBMISSION, part: 'population', ...SEPTEMBER }, snapshot, actor);
      expect(rows.length, key).toBeGreaterThan(0);
      expect(rawActiveTimePaths(value), key).toEqual([]);
      expect(rawActiveTimePaths(rows), key).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// The time_to_audit chart

describe('the time_to_audit chart', () => {
  // @spec RPT-EFFORT-001, RPT-CHART-032, RPT-CHART-036, RPT-EFFORT-011
  it('is a chart key with weekly effort.active_minutes rows per stage in stage order', () => {
    expect(CHART_KEYS).toContain('time_to_audit');
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, trendWorld(), actorOf('qaLead'), AT);
    expect(chart.key).toBe('time_to_audit');
    expect(chart.bucket).toBe('week');
    expect(chart.stages).toEqual(SLA_STAGE_TYPES);
    const narrowed = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD, stageTypes: ['qas_rework', 'qas_submission'] }, trendWorld(), actorOf('qaLead'), AT);
    expect(narrowed.stages).toEqual(['qas_submission', 'qas_rework']);
    const one = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD, stageTypes: ['ops_coaching'] }, trendWorld(), actorOf('qaLead'), AT);
    expect(one.stages).toEqual(['ops_coaching']);
    expect(chart.rows.map((row) => row.key)).toEqual(['2026-09-14', '2026-09-21']);
    const [first, second] = chart.rows;
    expect(first.qas_submission).toMatchObject({ key: 'effort.active_minutes', params: SUBMISSION, value: 25, n: 3 });
    expect(second.qas_submission).toMatchObject({ key: 'effort.active_minutes', params: SUBMISSION, value: 27.5, n: 2 });
  });

  // @spec RPT-CHART-036, RPT-EFFORT-003
  it('gives each week its measured and total attempt counts, and every panel one shared minutes axis', () => {
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, trendWorld(), actorOf('qaLead'), AT);
    const [first, second] = chart.rows;
    expect(first.counts.qas_submission).toEqual({ measured: 3, total: 3 });
    expect(second.counts.qas_submission).toEqual({ measured: 2, total: 3 });
    expect(chart.pointCount).toBe(2);
    // The largest weekly median is 27.5 min, rounded up to the next round tick (steps of 10 min).
    expect(chart.yDomain).toEqual([0, 30]);
  });

  // @spec RPT-CHART-036, UI-DS-VIZ-011
  it('rounds the shared minutes axis up to a round tick, so 33 min gives [0, 40] with ticks every 10 min', () => {
    const attempt = completed(1, 'qas_submission', '2026-09-15T18:00:00.000Z');
    const world = snapshotOf({ evaluations: [evaluationWith('EV-1402', [attempt], [element(attempt, USERS.qas.id, 33 * 60)])] });

    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, world, actorOf('qaLead'), AT);

    expect(chart.rows[0].qas_submission.value).toBe(33);
    expect(chart.yDomain).toEqual([0, 40]);
    expect(roundTicks(chart.yDomain[1])).toEqual([0, 10, 20, 30, 40]);
  });

  // @spec UI-DS-VIZ-011
  it.each([
    [5, [0, 1, 2, 3, 4, 5]],
    [27.5, [0, 10, 20, 30]],
    [35, [0, 10, 20, 30, 40]],
    [55, [0, 20, 40, 60]],
    [120, [0, 50, 100, 150]],
  ])('gives roundTicks(%s) the ticks %j', (top, ticks) => {
    expect(roundTicks(top)).toEqual(ticks);
  });

  // @spec RPT-CHART-036
  it('keeps the shared minutes axis at least [0, 5] when every median is small', () => {
    const attempt = completed(1, 'qas_submission', '2026-09-15T18:00:00.000Z');
    const world = snapshotOf({ evaluations: [evaluationWith('EV-1401', [attempt], [element(attempt, USERS.qas.id, 120)])] });

    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, world, actorOf('qaLead'), AT);

    expect(chart.rows[0].qas_submission.value).toBe(2);
    expect(chart.yDomain).toEqual([0, 5]);
  });

  // @spec RPT-EFFORT-005
  it('labels a week seeded when any summed element in it has source seed, and only that week', () => {
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, trendWorld(), actorOf('qaLead'), AT);
    const [first, second] = chart.rows;
    expect(first.seeded.qas_submission).toBe(true);
    expect(second.seeded.qas_submission).toBe(false);
  });

  // @spec RPT-EFFORT-003, RPT-CHART-004, RPT-CHART-032, RPT-CHART-038
  it('states the measured share in the subtitle', () => {
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, trendWorld(), actorOf('qaLead'), AT);
    expect(chart.subtitle).toBe('Median active minutes by week, by attempt date, Sep 14 to Sep 27, 2026, measured 5 of 6 attempts');
  });

  // @spec RPT-EFFORT-001, RPT-CHART-003, RPT-CHART-032, RPT-CHART-037
  it('headlines the median and its change from the previous period', () => {
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, trendWorld(), actorOf('qaLead'), AT);
    expect(chart.headline).toBe('Median time to audit for QAS Submission 25.0 min, up 5.0 min from the previous 14 days');
  });

  // @spec RPT-CHART-037
  it('states a fall from the previous period as down', () => {
    const world = snapshotOf({ evaluations: trendEvaluations({ previousSeconds: 2400 }) });
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, world, actorOf('qaLead'), AT);
    expect(chart.headline).toBe('Median time to audit for QAS Submission 25.0 min, down 15.0 min from the previous 14 days');
  });

  // @spec RPT-CHART-037
  it('headlines the first stage in stage order whose comparison states a change', () => {
    const world = snapshotOf({
      evaluations: [
        ...trendEvaluations({ withPrevious: false }),
        ...trendEvaluations({ stageType: 'qas_rework', previousSeconds: 2400, firstN: 200 }),
      ],
    });
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, world, actorOf('qaLead'), AT);
    expect(chart.headline).toBe('Median time to audit for QAS Rework 25.0 min, down 15.0 min from the previous 14 days');
  });

  // @spec RPT-CHART-005, RPT-CHART-032, RPT-CHART-037
  it('has a null headline while the comparison is suppressed', () => {
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, trendWorld({ withPrevious: false }), actorOf('qaLead'), AT);
    expect(chart.headline).toBeNull();
    expect(chart.subtitle).toContain('measured 5 of 6 attempts');
  });

  // @spec RPT-EFFORT-009, RPT-EFFORT-010
  it('names no person and carries no raw element', () => {
    const chart = chartFor('time_to_audit', { page: 'overview', ...TREND_PERIOD }, trendWorld(), actorOf('admin'), AT);
    const text = JSON.stringify(chart);
    for (const user of Object.values(USERS)) {
      expect(text, user.key).not.toContain(user.id);
      expect(text, user.key).not.toContain(user.name);
    }
    expect(rawActiveTimePaths(chart)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Guards

describe('active time and people', () => {
  // @spec RPT-EFFORT-009
  it('puts no user ID or name in an effort figure', () => {
    const { snapshot } = mainWorld();
    for (const [key, actor] of [
      ['effort.active_minutes', actorOf('admin')],
      ['effort.my_active_minutes', actorOf('qas')],
    ]) {
      const value = valueOf(key, snapshot, actor, { params: SUBMISSION, period: SEPTEMBER });
      expect(value.split, key).toBeUndefined();
      const text = JSON.stringify(value);
      for (const user of Object.values(USERS)) {
        expect(text, `${key} ${user.key}`).not.toContain(user.id);
        expect(text, `${key} ${user.key}`).not.toContain(user.name);
      }
    }
  });
});

describe('active time and SLA figures', () => {
  /** The main world with every activeTime[] replaced through `change`. */
  function withActiveTime(change) {
    const { snapshot } = mainWorld();
    return { ...snapshot, evaluations: snapshot.evaluations.map((e) => ({ ...e, activeTime: change(e.activeTime) })) };
  }

  const SLA_FIGURES = Object.freeze([
    { key: 'sla.attempts' },
    { key: 'sla.repeated_attempts' },
    { key: 'sla.finalized_compliance' },
    { key: 'sla.compliance_incl_open' },
    { key: 'sla.outcome', params: { outcome: 'compliant' } },
    ...SLA_STAGE_TYPES.flatMap((stageType) => [
      { key: 'sla.stage_compliance', params: { stageType, rate: 'finalized' } },
      { key: 'sla.stage_compliance', params: { stageType, rate: 'including_open' } },
      { key: 'sla.median_duration', params: { stageType } },
    ]),
    { key: 'sla.queue_aging' },
  ]);

  // @spec RPT-EFFORT-012
  it('gives every SLA figure and the SLA chart the same result whatever the active time holds', () => {
    const request = { metrics: SLA_FIGURES.map(({ key, params = {} }) => ({ key, params })), ...SEPTEMBER };
    const qaLead = actorOf('qaLead');
    const worlds = [mainWorld().snapshot, withActiveTime(() => []), withActiveTime((elements) => elements.map((e) => ({ ...e, activeSeconds: e.activeSeconds * 7 + 11 })))];
    const results = worlds.map((snapshot) => computeMetrics(request, snapshot, qaLead, AT));
    expect(results[0].values.some((v) => v.n > 0)).toBe(true);
    expect(results[1].values).toEqual(results[0].values);
    expect(results[2].values).toEqual(results[0].values);
    const charts = worlds.map((snapshot) => chartFor('sla_by_stage', { page: 'overview', ...SEPTEMBER }, snapshot, qaLead, AT));
    expect(charts[1]).toEqual(charts[0]);
    expect(charts[2]).toEqual(charts[0]);
  });
});
