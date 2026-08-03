// RPT SLA metrics in the shared reporting module (src/domain/metrics.js):
// the attempt counts, the outcome classes, the two compliance rates side by
// side with their "x of y", the per-stage rates, breaches by category, the
// median duration per stage and the queue aging buckets.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Populations: SLA attempts; Period basis and time zones: SLA attempts are
// dated by `closedAtIso` when closed, else `startedAtIso`, in the attempt's
// `calendarSnapshot.timezone`; Metric Catalog, SLA (attempts); Drill rows)
// and docs/intent/sla/sla-design.md (Compliance Rates). Module decisions of
// docs/research/slice3/decisions-3.md: G22 (src/domain/metrics.js).
//
// Contract the tests fix where the designs leave the shape open:
//   - The module's computeMetrics, drillRows and snapshot are those of
//     tests/helpers/server/rpt-domain-fixtures.js; the local adapters
//     `computeMetric(request, ctx)` and `drillRows(request, ctx)` below call
//     them, so each call site reads one figure or one part's rows.
//   - `computeMetric(request, ctx)` returns one MetricValue.
//     `request` is `{ key, params, period, programCodes }`, `period` a
//     `{ preset, fromDate, toDate }` of inclusive `YYYY-MM-DD` keys and
//     `programCodes` null for the whole scope. `ctx` is
//     `{ snapshot, actor, asOfIso }`: `snapshot` holds the committed records
//     by collection (`evaluations`, `recurrenceCases`, `users`,
//     `programCalendars`), soft-deleted evaluations included, with
//     `storeEpoch`, `storeRev` and IAM's `canSee`; `actor` is
//     IAM's Actor `{ userId, role, programCodes: Set, isAdministrator,
//     capabilities: Set }`.
//   - `drillRows(request, ctx)` takes the same request plus `part`
//     (`numerator`, `denominator` or `population`) and an optional `group`,
//     and returns `{ total, rows }` with every row (no paging; the drill-down
//     query pages it). Attempt rows carry `rowType: 'attempt'`, `id` (the
//     attempt), `evaluationId`, `breachCategoryId` and `breachExplanation`
//     (from the effective breach documentation, the predecessor's for
//     `documented_on_predecessor`); evaluation rows carry
//     `rowType: 'evaluation'` and `evaluationId`.
//   - "Both SLA compliance rates" of `sla.stage_compliance` are two
//     MetricValues selected by the param `rate`: `finalized` or
//     `including_open`.
//   - A split or bucketed figure carries `split: { groupKey: count }`, and
//     `drillRows` with that `group` returns the rows of one group:
//     `sla.outcome[noncompliant]` splits into `closed` and `open`;
//     `sla.queue_aging` buckets into `SLA_QUEUE_AGING_BUCKETS`
//     (`overdue`, `under_2h`, `from_2_to_8h`, `from_8_to_24h`, `over_24h`)
//     with the boundaries `SLA_QUEUE_AGING_BOUNDARIES_HOURS` ([2, 8, 24]);
//     "under 2h" is strictly below 2 remaining business hours.
//   - A `sla.breaches_by_category` MetricValue carries `label` (the most
//     recent `categoryLabelSnapshot` in the period) and `alsoRecordedAs`
//     (the other labels).
//   - Rate values are not asserted (their scale belongs to the MetricValue
//     contract); rates are checked through `numerator`, `denominator` and
//     `display`.
//
// Calendar: the HAVEN snapshot of sla-close-fixtures.js (America/New_York,
// 09:00 to 18:00, Monday to Friday, Columbus Day 2026-10-12 a holiday). EDT
// is UTC-4 in October 2026, so 09:00 local is 13:00Z. Business hours below
// are hand-computed under that calendar.
//
// Test data only: every ID below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import {
  METRICS,
  SLA_QUEUE_AGING_BOUNDARIES_HOURS,
  SLA_QUEUE_AGING_BUCKETS,
  computeMetrics,
  drillRows as drillRowsOf,
} from '../../src/domain/metrics.js';
import { canSee } from '../../server/iam/visibility.js';
import {
  CALENDAR_SNAPSHOT,
  CATEGORY,
  PROGRAM_CALENDAR,
  PROGRAM_CODE,
  USERS,
  buildEvaluation,
  buildOpenAttempt,
  deepFreeze,
  storedBreach,
} from '../helpers/server/sla-close-fixtures.js';

// ---------------------------------------------------------------------------
// Fixtures

const QA_LEAD = Object.freeze({
  userId: USERS.qaLead.id,
  role: 'qa_lead',
  programCodes: new Set([PROGRAM_CODE]),
  isAdministrator: false,
  capabilities: new Set(['reports.read']),
});

const WEEK = Object.freeze({ preset: 'custom', fromDate: '2026-10-05', toDate: '2026-10-09' });

let attemptSeq = 0;

/** An attempt under the HAVEN snapshot; open unless `closedAtIso` is given. */
function attempt(fields) {
  attemptSeq += 1;
  return buildOpenAttempt({ n: 500 + attemptSeq, calendarSnapshot: CALENDAR_SNAPSHOT, ...fields });
}

/** A closed attempt: `completed` unless `closureKind` says otherwise. */
function closedAttempt({ outcome, closedAtIso, closureKind = 'completed', closureReason, ...fields }) {
  const late = outcome === 'noncompliant';
  return attempt({
    closedAtIso,
    closureKind,
    closureReason: closureReason ?? (closureKind === 'withdrawn' ? 'draft_deleted' : 'submitted'),
    closedByUserId: USERS.qas.id,
    outcome,
    breachedAtIso: late ? fields.deadlineIso : null,
    breach: null,
    breachDocumentationStatus: late ? 'documented' : 'not_required',
    ...fields,
  });
}

function evaluation(id, attempts, fields = {}) {
  return buildEvaluation({ id, attempts, deleted: null, ...fields });
}

function snapshotOf(evaluations) {
  return deepFreeze({
    storeEpoch: 'EPOCH-RPT-SLA',
    storeRev: 1,
    evaluations,
    recurrenceCases: [],
    auditEvents: [],
    users: [],
    programCalendars: [PROGRAM_CALENDAR],
    canSee,
  });
}

// The module's figure and drill functions through the canonical contract of
// tests/helpers/server/rpt-domain-fixtures.js (computeMetrics and drillRows):
// one MetricValue, and every row of one part as `{ total, rows }`.
function computeMetric({ key, params, period, programCodes }, { snapshot, actor, asOfIso }) {
  const request = { metrics: [{ key, params }], ...period, ...(programCodes ? { programCodes } : {}) };
  return computeMetrics(request, snapshot, actor, { now: asOfIso, timezone: PROGRAM_CALENDAR.timezone }).values[0];
}

function drillRows({ key, params, part, group, period, programCodes }, { snapshot, actor, asOfIso }) {
  const target = { key, params, part, ...(group !== undefined ? { group } : {}), ...period, ...(programCodes ? { programCodes } : {}) };
  const rows = drillRowsOf(target, snapshot, actor, { now: asOfIso, timezone: PROGRAM_CALENDAR.timezone });
  return { total: rows.length, rows };
}


/**
 * The week of 2026-10-05 (Monday) to 2026-10-09 (Friday), computed on
 * Saturday 2026-10-10 at 11:00 local.
 *
 *   EV-3001 (closed, counted): a1 qas_submission #1 compliant (10-05, 2h);
 *     a2 qa_lead_review #1 compliant (10-05, 3h); a3 qas_rework #1
 *     compliant (10-06, 5h); a4 qa_lead_review #2 closed noncompliant
 *     (10-08, 17h, Workload renamed "Staffing and workload").
 *   EV-3002 (submitted, never validated): b1 qas_submission #1 compliant
 *     (10-06, 4h); b2 qa_lead_review #1 open past its deadline (started
 *     10-06): open noncompliant.
 *   EV-3003 (soft-deleted draft): c1 qas_submission #1 withdrawn late,
 *     closed noncompliant (10-08, 10h, Awaiting information).
 *   EV-3004 (deleted and restored draft): w1 withdrawn late (left out: it has
 *     a continuation); k1 its continuation, completed late,
 *     `documented_on_predecessor` (10-07, 18h), taking w1's Workload breach.
 *   EV-3005: d1 and d2 compliant before the period (10-01, 10-02); d3
 *     ops_coaching #1 withdrawn on time, not_applicable (10-05); d4
 *     qa_lead_review #2 open within its deadline (started 10-09): pending.
 *   EV-3006: f1 qa_lead_review #1 compliant, closed Friday 20:30 local
 *     (2026-10-10T00:30Z, a Saturday in UTC) after 9 business hours: dated
 *     2026-10-09 in the attempt's zone.
 */
function weekScenario() {
  const a1 = closedAttempt({
    stageType: 'qas_submission',
    startedAtIso: '2026-10-05T14:00:00.000Z',
    deadlineIso: '2026-10-06T14:00:00.000Z',
    closedAtIso: '2026-10-05T16:00:00.000Z',
    outcome: 'compliant',
  });
  const a2 = closedAttempt({
    stageType: 'qa_lead_review',
    startedAtIso: '2026-10-05T16:00:00.000Z',
    deadlineIso: '2026-10-06T16:00:00.000Z',
    closedAtIso: '2026-10-05T19:00:00.000Z',
    closureReason: 'returned_for_rework',
    outcome: 'compliant',
  });
  const a3 = closedAttempt({
    stageType: 'qas_rework',
    startedAtIso: '2026-10-05T19:00:00.000Z',
    deadlineIso: '2026-10-06T19:00:00.000Z',
    closedAtIso: '2026-10-06T15:00:00.000Z',
    closureReason: 'resubmitted',
    outcome: 'compliant',
  });
  const a4 = closedAttempt({
    stageType: 'qa_lead_review',
    attemptNumber: 2,
    startedAtIso: '2026-10-06T15:00:00.000Z',
    deadlineIso: '2026-10-07T15:00:00.000Z',
    closedAtIso: '2026-10-08T14:00:00.000Z',
    closureReason: 'closed_not_escalated',
    outcome: 'noncompliant',
    breach: storedBreach({
      breachCategoryId: CATEGORY.workload.id,
      categoryLabelSnapshot: 'Staffing and workload',
      explanation: 'Two reviewers were out and the queue backed up.',
      documentedByUserId: USERS.qaLead.id,
      documentedAtIso: '2026-10-08T14:00:00.000Z',
    }),
  });
  const b1 = closedAttempt({
    stageType: 'qas_submission',
    startedAtIso: '2026-10-06T13:00:00.000Z',
    deadlineIso: '2026-10-06T22:00:00.000Z',
    closedAtIso: '2026-10-06T17:00:00.000Z',
    outcome: 'compliant',
  });
  const b2 = attempt({
    stageType: 'qa_lead_review',
    startedAtIso: '2026-10-06T17:00:00.000Z',
    dueSoonAtIso: '2026-10-07T13:00:00.000Z',
    deadlineIso: '2026-10-07T17:00:00.000Z',
    followUpAtIso: '2026-10-08T17:00:00.000Z',
  });
  const c1 = closedAttempt({
    stageType: 'qas_submission',
    startedAtIso: '2026-10-07T13:00:00.000Z',
    deadlineIso: '2026-10-07T22:00:00.000Z',
    closedAtIso: '2026-10-08T14:00:00.000Z',
    closureKind: 'withdrawn',
    outcome: 'noncompliant',
    breach: storedBreach({
      breachCategoryId: CATEGORY.awaitingInformation.id,
      categoryLabelSnapshot: 'Awaiting information',
      explanation: 'The recording was not available until Thursday.',
      documentedAtIso: '2026-10-08T14:00:00.000Z',
    }),
  });
  const w1 = closedAttempt({
    stageType: 'qas_submission',
    startedAtIso: '2026-10-05T14:00:00.000Z',
    deadlineIso: '2026-10-06T14:00:00.000Z',
    closedAtIso: '2026-10-06T15:00:00.000Z',
    closureKind: 'withdrawn',
    outcome: 'noncompliant',
    breach: storedBreach({
      breachCategoryId: CATEGORY.workload.id,
      categoryLabelSnapshot: 'Workload',
      explanation: 'Queue volume exceeded capacity for the day.',
      documentedAtIso: '2026-10-06T15:00:00.000Z',
    }),
  });
  const k1 = closedAttempt({
    stageType: 'qas_submission',
    startBasis: 'restore_continuation',
    startedAtIso: w1.startedAtIso,
    deadlineIso: w1.deadlineIso,
    closedAtIso: '2026-10-07T14:00:00.000Z',
    outcome: 'noncompliant',
    breachDocumentationStatus: 'documented_on_predecessor',
    continuesAttemptId: w1.id,
    chainRootAttemptId: w1.id,
  });
  const d1 = closedAttempt({
    stageType: 'qas_submission',
    startedAtIso: '2026-10-01T13:00:00.000Z',
    deadlineIso: '2026-10-01T22:00:00.000Z',
    closedAtIso: '2026-10-01T15:00:00.000Z',
    outcome: 'compliant',
  });
  const d2 = closedAttempt({
    stageType: 'qa_lead_review',
    startedAtIso: '2026-10-01T15:00:00.000Z',
    deadlineIso: '2026-10-02T15:00:00.000Z',
    closedAtIso: '2026-10-02T14:00:00.000Z',
    closureReason: 'assigned_to_operations',
    outcome: 'compliant',
  });
  const d3 = closedAttempt({
    stageType: 'ops_coaching',
    startedAtIso: '2026-10-02T14:00:00.000Z',
    deadlineIso: '2026-10-05T14:00:00.000Z',
    closedAtIso: '2026-10-05T13:30:00.000Z',
    closureKind: 'withdrawn',
    closureReason: 'reopened_by_admin',
    outcome: 'not_applicable',
  });
  const d4 = attempt({
    stageType: 'qa_lead_review',
    attemptNumber: 2,
    allowanceBusinessHours: 18,
    startedAtIso: '2026-10-09T13:00:00.000Z',
    dueSoonAtIso: '2026-10-13T13:00:00.000Z',
    deadlineIso: '2026-10-13T22:00:00.000Z',
    followUpAtIso: '2026-10-14T22:00:00.000Z',
  });
  const f1 = closedAttempt({
    stageType: 'qa_lead_review',
    allowanceBusinessHours: 18,
    startedAtIso: '2026-10-09T13:00:00.000Z',
    deadlineIso: '2026-10-13T22:00:00.000Z',
    closedAtIso: '2026-10-10T00:30:00.000Z',
    closureReason: 'closed_not_escalated',
    outcome: 'compliant',
  });
  const notCounted = { counted: false, validatedVersionNumber: null };
  const snapshot = snapshotOf([
    evaluation('EV-3001', [a1, a2, a3, a4], { status: 'closed', validation: { counted: true, validatedVersionNumber: 2 } }),
    evaluation('EV-3002', [b1, b2], { status: 'submitted', validation: notCounted }),
    evaluation('EV-3003', [c1], {
      status: 'draft',
      validation: notCounted,
      deleted: { atIso: '2026-10-08T14:00:00.000Z', byUserId: USERS.qas.id, reason: 'Created in error.' },
    }),
    evaluation('EV-3004', [w1, k1], { status: 'submitted', validation: notCounted }),
    evaluation('EV-3005', [d1, d2, d3, d4], { status: 'submitted', validation: notCounted }),
    evaluation('EV-3006', [f1], { status: 'closed', validation: { counted: true, validatedVersionNumber: 1 } }),
  ]);
  const ids = { a1, a2, a3, a4, b1, b2, c1, w1, k1, d1, d2, d3, d4, f1 };
  return { snapshot, ids: Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, v.id])) };
}

const WEEK_AS_OF = '2026-10-10T15:00:00.000Z';
const { snapshot: WEEK_SNAPSHOT, ids: ID } = weekScenario();
const WEEK_CTX = Object.freeze({ snapshot: WEEK_SNAPSHOT, actor: QA_LEAD, asOfIso: WEEK_AS_OF });

function figure(key, params = {}, ctx = WEEK_CTX, period = WEEK) {
  return computeMetric({ key, params, period, programCodes: null }, ctx);
}

function drill(key, params, part, { group, ctx = WEEK_CTX, period = WEEK } = {}) {
  return drillRows({ key, params, part, group, period, programCodes: null }, ctx);
}

const sorted = (values) => [...values].sort();
const attemptIdsOf = (result) => sorted(result.rows.map((row) => row.id));

// ---------------------------------------------------------------------------
// Counts, outcomes and drill rows

describe('SLA attempt counts by attempt date', () => {
  // @spec RPT-SLA-002, RPT-SLA-015
  it('counts the attempts dated in the period, leaving out the withdrawn attempt that has a continuation', () => {
    const value = figure('sla.attempts');
    expect(value).toMatchObject({ key: 'sla.attempts', unit: 'count', value: 11 });
    const result = drill('sla.attempts', {}, 'population');
    expect(result.total).toBe(11);
    expect(attemptIdsOf(result)).toEqual(
      sorted([ID.a1, ID.a2, ID.a3, ID.a4, ID.b1, ID.b2, ID.c1, ID.k1, ID.d3, ID.d4, ID.f1]),
    );
    expect(result.rows.every((row) => row.rowType === 'attempt')).toBe(true);
  });

  // @spec RPT-SLA-002
  it('dates a closed attempt by its closedAtIso in the calendar snapshot zone, not in UTC', () => {
    // f1 closed 2026-10-10T00:30Z, Friday 20:30 in New York.
    const friday = { preset: 'custom', fromDate: '2026-10-09', toDate: '2026-10-09' };
    const saturday = { preset: 'custom', fromDate: '2026-10-10', toDate: '2026-10-10' };
    expect(attemptIdsOf(drill('sla.attempts', {}, 'population', { period: friday }))).toEqual(sorted([ID.d4, ID.f1]));
    expect(figure('sla.attempts', {}, WEEK_CTX, saturday).value).toBe(0);
  });

  // @spec RPT-SLA-002
  it('dates an open attempt by its startedAtIso and a closed one by its closedAtIso', () => {
    // b2 is open and started on 10-06; a4 started on 10-06 but closed on 10-08.
    const tuesday = { preset: 'custom', fromDate: '2026-10-06', toDate: '2026-10-06' };
    expect(attemptIdsOf(drill('sla.attempts', {}, 'population', { period: tuesday }))).toEqual(sorted([ID.a3, ID.b1, ID.b2]));
  });

  // @spec RPT-SLA-003, RPT-SLA-015
  it('counts distinct evaluations and drills to one evaluation row per evaluation', () => {
    expect(figure('sla.distinct_evaluations')).toMatchObject({ unit: 'count', value: 6 });
    const result = drill('sla.distinct_evaluations', {}, 'population');
    expect(result.total).toBe(6);
    expect(result.rows.every((row) => row.rowType === 'evaluation')).toBe(true);
    expect(sorted(result.rows.map((row) => row.evaluationId))).toEqual(['EV-3001', 'EV-3002', 'EV-3003', 'EV-3004', 'EV-3005', 'EV-3006']);
  });

  // @spec RPT-SLA-004
  it('counts the attempts with attemptNumber above 1 as repeated attempts', () => {
    expect(figure('sla.repeated_attempts').value).toBe(2);
    expect(attemptIdsOf(drill('sla.repeated_attempts', {}, 'population'))).toEqual(sorted([ID.a4, ID.d4]));
  });

  // @spec RPT-SLA-005
  it.each([
    ['compliant', ['a1', 'a2', 'a3', 'b1', 'f1']],
    ['noncompliant', ['a4', 'c1', 'k1', 'b2']],
    ['pending', ['d4']],
    ['not_applicable', ['d3']],
  ])('counts sla.outcome[%s] by slaAttemptOutcome at asOfIso', (outcome, names) => {
    expect(figure('sla.outcome', { outcome }).value).toBe(names.length);
    const result = drill('sla.outcome', { outcome }, 'population');
    expect(result.total).toBe(names.length);
    expect(attemptIdsOf(result)).toEqual(sorted(names.map((name) => ID[name])));
  });

  // @spec RPT-SLA-006
  it('splits sla.outcome[noncompliant] into closed and open attempts', () => {
    expect(figure('sla.outcome', { outcome: 'noncompliant' }).split).toEqual({ closed: 3, open: 1 });
    expect(attemptIdsOf(drill('sla.outcome', { outcome: 'noncompliant' }, 'population', { group: 'closed' }))).toEqual(
      sorted([ID.a4, ID.c1, ID.k1]),
    );
    expect(attemptIdsOf(drill('sla.outcome', { outcome: 'noncompliant' }, 'population', { group: 'open' }))).toEqual([ID.b2]);
  });
});

// ---------------------------------------------------------------------------
// Compliance rates

describe('SLA compliance rates', () => {
  // @spec RPT-SLA-007, SLA-RATE-001, SLA-RATE-003
  it('computes the finalized rate as closed compliant over closed compliant plus closed noncompliant', () => {
    const value = figure('sla.finalized_compliance');
    expect(value).toMatchObject({ key: 'sla.finalized_compliance', unit: 'rate', numerator: 5, denominator: 8, display: '62.5% (5 of 8)' });
    expect(value.drill.parts).toEqual(['numerator', 'denominator']);
    expect(attemptIdsOf(drill('sla.finalized_compliance', {}, 'numerator'))).toEqual(sorted([ID.a1, ID.a2, ID.a3, ID.b1, ID.f1]));
    expect(attemptIdsOf(drill('sla.finalized_compliance', {}, 'denominator'))).toEqual(
      sorted([ID.a1, ID.a2, ID.a3, ID.b1, ID.f1, ID.a4, ID.c1, ID.k1]),
    );
  });

  // @spec RPT-SLA-008, SLA-RATE-002, SLA-RATE-003
  it('computes the rate including open breaches with open noncompliant attempts in the denominator', () => {
    const value = figure('sla.compliance_incl_open');
    expect(value).toMatchObject({ key: 'sla.compliance_incl_open', unit: 'rate', numerator: 5, denominator: 9, display: '55.6% (5 of 9)' });
    expect(attemptIdsOf(drill('sla.compliance_incl_open', {}, 'numerator'))).toEqual(sorted([ID.a1, ID.a2, ID.a3, ID.b1, ID.f1]));
    expect(attemptIdsOf(drill('sla.compliance_incl_open', {}, 'denominator'))).toEqual(
      sorted([ID.a1, ID.a2, ID.a3, ID.b1, ID.f1, ID.a4, ID.c1, ID.k1, ID.b2]),
    );
  });

  // @spec RPT-SLA-001
  it('leaves pending, not_applicable and the withdrawn attempt with a continuation out of both rates', () => {
    for (const key of ['sla.finalized_compliance', 'sla.compliance_incl_open']) {
      const denominator = drill(key, {}, 'denominator').rows.map((row) => row.id);
      expect(denominator).not.toContain(ID.d4);
      expect(denominator).not.toContain(ID.d3);
      expect(denominator).not.toContain(ID.w1);
      expect(denominator).toContain(ID.k1);
    }
  });

  // @spec SLA-RATE-007
  it('counts attempts, not evaluations: each round of one evaluation counts', () => {
    const numerator = drill('sla.finalized_compliance', {}, 'numerator').rows;
    expect(numerator.filter((row) => row.evaluationId === 'EV-3001').map((row) => row.id)).toHaveLength(3);
  });

  // @spec SLA-RATE-008
  it('counts attempts whatever the evaluation validation state or soft-delete state', () => {
    const denominator = drill('sla.finalized_compliance', {}, 'denominator').rows;
    // b1: never validated; c1: soft-deleted draft.
    expect(denominator.find((row) => row.id === ID.b1)).toMatchObject({ evaluationId: 'EV-3002' });
    expect(denominator.find((row) => row.id === ID.c1)).toMatchObject({ evaluationId: 'EV-3003' });
  });

  // @spec RPT-SLA-001, SLA-RATE-002
  it('counts an open attempt as open noncompliant only once asOfIso is past its deadline', () => {
    const x1 = closedAttempt({
      stageType: 'qas_submission',
      startedAtIso: '2026-10-05T13:00:00.000Z',
      deadlineIso: '2026-10-05T22:00:00.000Z',
      closedAtIso: '2026-10-05T15:00:00.000Z',
      outcome: 'compliant',
    });
    const x2 = attempt({
      stageType: 'qa_lead_review',
      startedAtIso: '2026-10-05T13:00:00.000Z',
      dueSoonAtIso: '2026-10-05T17:30:00.000Z',
      deadlineIso: '2026-10-05T22:00:00.000Z',
      followUpAtIso: '2026-10-06T22:00:00.000Z',
    });
    const snapshot = snapshotOf([evaluation('EV-3101', [x1]), evaluation('EV-3102', [x2], { status: 'submitted' })]);
    const monday = { preset: 'custom', fromDate: '2026-10-05', toDate: '2026-10-05' };
    const at = (asOfIso) => ({ snapshot, actor: QA_LEAD, asOfIso });
    for (const asOfIso of ['2026-10-05T21:00:00.000Z', '2026-10-05T22:00:00.000Z']) {
      expect(figure('sla.compliance_incl_open', {}, at(asOfIso), monday).display).toBe('100% (1 of 1)');
      expect(figure('sla.outcome', { outcome: 'pending' }, at(asOfIso), monday).value).toBe(1);
    }
    const late = at('2026-10-05T22:01:00.000Z');
    expect(figure('sla.compliance_incl_open', {}, late, monday).display).toBe('50% (1 of 2)');
    expect(figure('sla.finalized_compliance', {}, late, monday).display).toBe('100% (1 of 1)');
    expect(figure('sla.outcome', { outcome: 'noncompliant' }, late, monday).split).toEqual({ closed: 0, open: 1 });
  });

  // @spec RPT-SLA-009, RPT-REVIEW-015
  it('computes both rates for one stage', () => {
    const finalized = figure('sla.stage_compliance', { stageType: 'qa_lead_review', rate: 'finalized' });
    const inclOpen = figure('sla.stage_compliance', { stageType: 'qa_lead_review', rate: 'including_open' });
    expect(finalized).toMatchObject({ numerator: 2, denominator: 3, display: '66.7% (2 of 3)' });
    expect(inclOpen).toMatchObject({ numerator: 2, denominator: 4, display: '50% (2 of 4)' });
    expect(attemptIdsOf(drill('sla.stage_compliance', { stageType: 'qa_lead_review', rate: 'including_open' }, 'denominator'))).toEqual(
      sorted([ID.a2, ID.a4, ID.b2, ID.f1]),
    );
    const submission = figure('sla.stage_compliance', { stageType: 'qas_submission', rate: 'finalized' });
    expect(submission).toMatchObject({ numerator: 2, denominator: 4, display: '50% (2 of 4)' });
  });

  // RPT-SLA-014 and SLA-RATE-004 also need the two rates side by side on
  // every view that shows a breach count; the Insights screens of 3e assert
  // the layout. Here the shared module's text of the design example.
  // @spec RPT-SLA-014, SLA-RATE-003, SLA-RATE-004
  it('writes the design example "100% (29 of 29)" beside "80.6% (29 of 36)" from one snapshot', () => {
    const attempts = [];
    for (let i = 0; i < 29; i += 1) {
      attempts.push(
        closedAttempt({
          stageType: 'qas_submission',
          startedAtIso: '2026-10-05T13:00:00.000Z',
          deadlineIso: '2026-10-05T22:00:00.000Z',
          closedAtIso: '2026-10-05T15:00:00.000Z',
          outcome: 'compliant',
        }),
      );
    }
    for (let i = 0; i < 7; i += 1) {
      attempts.push(
        attempt({
          stageType: 'qa_lead_review',
          startedAtIso: '2026-10-05T13:00:00.000Z',
          dueSoonAtIso: '2026-10-05T17:30:00.000Z',
          deadlineIso: '2026-10-05T22:00:00.000Z',
          followUpAtIso: '2026-10-06T22:00:00.000Z',
        }),
      );
    }
    const snapshot = snapshotOf(attempts.map((a, i) => evaluation(`EV-32${String(i).padStart(2, '0')}`, [a])));
    const ctx = { snapshot, actor: QA_LEAD, asOfIso: '2026-10-07T15:00:00.000Z' };
    const monday = { preset: 'custom', fromDate: '2026-10-05', toDate: '2026-10-05' };
    expect(figure('sla.finalized_compliance', {}, ctx, monday).display).toBe('100% (29 of 29)');
    expect(figure('sla.compliance_incl_open', {}, ctx, monday).display).toBe('80.6% (29 of 36)');
  });
});

// ---------------------------------------------------------------------------
// Breaches by category

describe('SLA breaches by category', () => {
  // @spec RPT-SLA-010
  it('groups closed noncompliant attempts by category, taking a continuation category from its predecessor', () => {
    const workload = figure('sla.breaches_by_category', { breachCategoryId: CATEGORY.workload.id });
    expect(workload).toMatchObject({ value: 2, label: 'Staffing and workload', alsoRecordedAs: ['Workload'] });
    const awaiting = figure('sla.breaches_by_category', { breachCategoryId: CATEGORY.awaitingInformation.id });
    expect(awaiting).toMatchObject({ value: 1, label: 'Awaiting information', alsoRecordedAs: [] });
    // b2 is open noncompliant, so no category group counts it.
    expect(figure('sla.breaches_by_category', { breachCategoryId: CATEGORY.other.id }).value).toBe(0);
  });

  // @spec RPT-SLA-010
  it('labels a category by its most recently documented label in the period, whatever the store or alphabetical order', () => {
    const breachOf = (categoryLabelSnapshot, documentedAtIso) =>
      storedBreach({ breachCategoryId: CATEGORY.workload.id, categoryLabelSnapshot, explanation: 'Queue volume exceeded capacity for the day.', documentedAtIso });
    const late = (startedAtIso, deadlineIso, closedAtIso, breach) => closedAttempt({ stageType: 'qas_submission', startedAtIso, deadlineIso, closedAtIso, outcome: 'noncompliant', breach });
    // First in store order and alphabetically: "Alpha label", documented 10-05.
    const first = late('2026-10-05T13:00:00.000Z', '2026-10-05T22:00:00.000Z', '2026-10-06T14:00:00.000Z', breachOf('Alpha label', '2026-10-05T14:00:00.000Z'));
    // Later in store order: "Zeta label", documented 10-08, the most recent in the period.
    const second = late('2026-10-07T13:00:00.000Z', '2026-10-07T22:00:00.000Z', '2026-10-08T14:00:00.000Z', breachOf('Zeta label', '2026-10-08T14:00:00.000Z'));
    // Closed before the period: its label is not the period's.
    const before = late('2026-09-28T13:00:00.000Z', '2026-09-28T22:00:00.000Z', '2026-09-29T14:00:00.000Z', breachOf('Old label', '2026-10-09T14:00:00.000Z'));
    const snapshot = snapshotOf([evaluation('EV-3501', [first, second], { status: 'submitted' }), evaluation('EV-3502', [before], { status: 'submitted' })]);
    const ctx = { snapshot, actor: QA_LEAD, asOfIso: WEEK_AS_OF };
    const value = figure('sla.breaches_by_category', { breachCategoryId: CATEGORY.workload.id }, ctx);
    expect(value).toMatchObject({ value: 2, label: 'Zeta label', alsoRecordedAs: ['Alpha label'] });
    expect(value.alsoRecordedAs).not.toContain('Old label');
    const rows = drill('sla.breaches_by_category', { breachCategoryId: CATEGORY.workload.id }, 'population', { ctx }).rows;
    expect(rows.map((row) => row.breachCategoryLabel)).toEqual(['Zeta label', 'Zeta label']);
  });

  // @spec RPT-SLA-010, RPT-SLA-015
  it('drills to attempt rows with the breach explanation, from the predecessor for documented_on_predecessor', () => {
    const result = drill('sla.breaches_by_category', { breachCategoryId: CATEGORY.workload.id }, 'population');
    expect(result.total).toBe(2);
    expect(attemptIdsOf(result)).toEqual(sorted([ID.a4, ID.k1]));
    const k1 = result.rows.find((row) => row.id === ID.k1);
    expect(k1).toMatchObject({ rowType: 'attempt', evaluationId: 'EV-3004', breachCategoryId: CATEGORY.workload.id });
    expect(k1.breachExplanation).toBe('Queue volume exceeded capacity for the day.');
    const a4 = result.rows.find((row) => row.id === ID.a4);
    expect(a4.breachExplanation).toBe('Two reviewers were out and the queue backed up.');
  });
});

// ---------------------------------------------------------------------------
// Median duration

describe('SLA median duration per stage', () => {
  // @spec RPT-SLA-011
  it('takes the median attemptElapsedBusinessHours of the closed attempts of the stage in the period', () => {
    // qa_lead_review closed in the week: a2 3h, a4 17h, f1 9h; b2 and d4 are open.
    const value = figure('sla.median_duration', { stageType: 'qa_lead_review' });
    expect(value).toMatchObject({ unit: 'hours', value: 9, n: 3 });
    const result = drill('sla.median_duration', { stageType: 'qa_lead_review' }, 'population');
    expect(result.total).toBe(3);
    expect(attemptIdsOf(result)).toEqual(sorted([ID.a2, ID.a4, ID.f1]));
  });

  // @spec RPT-SLA-011
  it('counts every closed attempt of the stage, withdrawn and completed alike, and takes the mean of the middle two of an even count', () => {
    // qas_submission closed in the week: a1 2h, b1 4h, c1 10h (withdrawn), k1 18h; w1 is a withdrawn attempt with a continuation, left out.
    const value = figure('sla.median_duration', { stageType: 'qas_submission' });
    expect(value).toMatchObject({ unit: 'hours', value: 7, n: 4 });
    expect(attemptIdsOf(drill('sla.median_duration', { stageType: 'qas_submission' }, 'population'))).toEqual(sorted([ID.a1, ID.b1, ID.c1, ID.k1]));
  });

  // @spec RPT-VALUE-015
  it('displays an hours median in days of the program calendar business day', () => {
    // The HAVEN calendar runs 09:00 to 18:00, a 540-minute business day: 12 business hours read "1d 3h".
    const twelve = closedAttempt({ stageType: 'qa_lead_review', startedAtIso: '2026-10-05T13:00:00.000Z', deadlineIso: '2026-10-07T13:00:00.000Z', closedAtIso: '2026-10-06T16:00:00.000Z', outcome: 'compliant' });
    // 3.5 business hours read "3h 30m".
    const short = closedAttempt({ stageType: 'qas_submission', startedAtIso: '2026-10-05T13:00:00.000Z', deadlineIso: '2026-10-05T22:00:00.000Z', closedAtIso: '2026-10-05T16:30:00.000Z', outcome: 'compliant' });
    const ctx = { snapshot: snapshotOf([evaluation('EV-3601', [short, twelve], { status: 'submitted' })]), actor: QA_LEAD, asOfIso: WEEK_AS_OF };
    expect(figure('sla.median_duration', { stageType: 'qa_lead_review' }, ctx)).toMatchObject({ value: 12, n: 1, display: '1d 3h (n = 1)' });
    expect(figure('sla.median_duration', { stageType: 'qas_submission' }, ctx)).toMatchObject({ value: 3.5, display: '3h 30m (n = 1)' });

    // A 10-hour business day (08:00 to 18:00) makes the same 12 hours "1d 2h".
    const longDay = { ...PROGRAM_CALENDAR, businessStartLocal: '08:00' };
    const tenHourCtx = { ...ctx, snapshot: { ...ctx.snapshot, programCalendars: [longDay] } };
    expect(figure('sla.median_duration', { stageType: 'qa_lead_review' }, tenHourCtx).display).toBe('1d 2h (n = 1)');
  });
});

// ---------------------------------------------------------------------------
// Queue aging

describe('SLA queue aging', () => {
  // Friday 2026-10-09 at 11:00 local; Monday 2026-10-12 is a holiday.
  const AS_OF = '2026-10-09T15:00:00.000Z';

  function openAt(deadlineIso, startedAtIso = '2026-10-08T13:00:00.000Z') {
    return attempt({ stageType: 'qa_lead_review', startedAtIso, dueSoonAtIso: startedAtIso, deadlineIso, followUpAtIso: '2026-10-20T22:00:00.000Z' });
  }

  function agingScenario() {
    const q = {
      overdue: openAt('2026-10-08T22:00:00.000Z', '2026-10-07T13:00:00.000Z'),
      oneHour: openAt('2026-10-09T16:00:00.000Z'),
      twoHours: openAt('2026-10-09T17:00:00.000Z'),
      sevenHours: openAt('2026-10-09T22:00:00.000Z'),
      twentyHours: openAt('2026-10-14T17:00:00.000Z'),
      twentyFiveHours: openAt('2026-10-14T22:00:00.000Z'),
    };
    const done = closedAttempt({
      stageType: 'qas_submission',
      startedAtIso: '2026-10-08T13:00:00.000Z',
      deadlineIso: '2026-10-08T22:00:00.000Z',
      closedAtIso: '2026-10-08T15:00:00.000Z',
      outcome: 'compliant',
    });
    const evaluations = Object.values(q).map((a, i) => evaluation(`EV-330${i}`, [a], { status: 'submitted' }));
    evaluations.push(evaluation('EV-3399', [done], { status: 'submitted' }));
    return { ctx: { snapshot: snapshotOf(evaluations), actor: QA_LEAD, asOfIso: AS_OF }, q };
  }

  // @spec RPT-SLA-013
  it('holds the bucket keys and boundaries as module constants', () => {
    expect(SLA_QUEUE_AGING_BUCKETS).toEqual(['overdue', 'under_2h', 'from_2_to_8h', 'from_8_to_24h', 'over_24h']);
    expect(SLA_QUEUE_AGING_BOUNDARIES_HOURS).toEqual([2, 8, 24]);
    expect(Object.isFrozen(SLA_QUEUE_AGING_BUCKETS)).toBe(true);
    expect(Object.isFrozen(SLA_QUEUE_AGING_BOUNDARIES_HOURS)).toBe(true);
  });

  // @spec RPT-SLA-012
  it('buckets the open attempts by remaining business hours at asOfIso, whatever the period', () => {
    const { ctx, q } = agingScenario();
    // The period covers only Friday; the overdue attempt started on Wednesday.
    const friday = { preset: 'custom', fromDate: '2026-10-09', toDate: '2026-10-09' };
    const value = figure('sla.queue_aging', {}, ctx, friday);
    expect(value.n).toBe(6);
    expect(value.split).toEqual({ overdue: 1, under_2h: 1, from_2_to_8h: 2, from_8_to_24h: 1, over_24h: 1 });
    const rowsOf = (group) => attemptIdsOf(drill('sla.queue_aging', {}, 'population', { group, ctx, period: friday }));
    expect(rowsOf('overdue')).toEqual([q.overdue.id]);
    expect(rowsOf('under_2h')).toEqual([q.oneHour.id]);
    expect(rowsOf('from_2_to_8h')).toEqual(sorted([q.twoHours.id, q.sevenHours.id]));
    expect(rowsOf('from_8_to_24h')).toEqual([q.twentyHours.id]);
    expect(rowsOf('over_24h')).toEqual([q.twentyFiveHours.id]);
  });

  // @spec RPT-SLA-012
  it('puts exactly 24 hours left in over 24h and an attempt at its deadline in under 2h, not Overdue', () => {
    // At 11:00 Friday, a 17:00 Wednesday deadline leaves 7 + 9 + 8 = 24 business hours (Monday is a holiday).
    const exactlyDay = openAt('2026-10-14T21:00:00.000Z');
    const atDeadline = openAt(AS_OF);
    const pastDeadline = openAt('2026-10-09T14:59:00.000Z');
    const snapshot = snapshotOf([exactlyDay, atDeadline, pastDeadline].map((a, i) => evaluation(`EV-337${i}`, [a], { status: 'submitted' })));
    const ctx = { snapshot, actor: QA_LEAD, asOfIso: AS_OF };
    const value = figure('sla.queue_aging', {}, ctx);
    expect(value.split).toEqual({ overdue: 1, under_2h: 1, from_2_to_8h: 0, from_8_to_24h: 0, over_24h: 1 });
    const rowsOf = (group) => attemptIdsOf(drill('sla.queue_aging', {}, 'population', { group, ctx }));
    expect(rowsOf('over_24h')).toEqual([exactlyDay.id]);
    expect(rowsOf('under_2h')).toEqual([atDeadline.id]);
    expect(rowsOf('overdue')).toEqual([pastDeadline.id]);
  });

  // @spec RPT-SLA-012, RPT-INSTANT-006
  it('reports the instant an open attempt falls to the next bucket as the next change', () => {
    // 25 business hours left at 11:00 Friday: 24 left at 12:00 local (16:00Z),
    // before the 7-hour attempt reaches 2 hours left (16:00 local, 20:00Z).
    const twentyFive = openAt('2026-10-14T22:00:00.000Z');
    const seven = openAt('2026-10-09T22:00:00.000Z');
    const snapshot = snapshotOf([evaluation('EV-3401', [twentyFive], { status: 'submitted' }), evaluation('EV-3402', [seven], { status: 'submitted' })]);
    const request = { metrics: [{ key: 'sla.queue_aging', params: {} }] };
    const at = (now) => computeMetrics(request, snapshot, QA_LEAD, { now, timezone: PROGRAM_CALENDAR.timezone });
    expect(at(AS_OF).nextChangeAtIso).toBe('2026-10-09T16:00:00.000Z');
    expect(at('2026-10-09T16:01:00.000Z').values[0].split).toMatchObject({ from_2_to_8h: 1, from_8_to_24h: 1, over_24h: 0 });
  });
});

// ---------------------------------------------------------------------------
// Drill row type of every SLA metric

describe('SLA drill row types', () => {
  // @spec RPT-SLA-015
  it('drills every SLA metric except sla.distinct_evaluations to attempt rows whose count equals the figure', () => {
    const cases = [
      ['sla.attempts', {}, 'population', 'value'],
      ['sla.repeated_attempts', {}, 'population', 'value'],
      ['sla.outcome', { outcome: 'noncompliant' }, 'population', 'value'],
      ['sla.finalized_compliance', {}, 'numerator', 'numerator'],
      ['sla.finalized_compliance', {}, 'denominator', 'denominator'],
      ['sla.compliance_incl_open', {}, 'denominator', 'denominator'],
      ['sla.stage_compliance', { stageType: 'qas_submission', rate: 'finalized' }, 'denominator', 'denominator'],
      ['sla.breaches_by_category', { breachCategoryId: CATEGORY.workload.id }, 'population', 'value'],
      ['sla.median_duration', { stageType: 'qa_lead_review' }, 'population', 'n'],
      ['sla.queue_aging', {}, 'population', 'n'],
    ];
    for (const [key, params, part, field] of cases) {
      expect(METRICS[key], key).toBeDefined();
      const result = drill(key, params, part);
      expect(result.rows.length, key).toBeGreaterThan(0);
      expect(result.rows.every((row) => row.rowType === 'attempt' && typeof row.id === 'string'), key).toBe(true);
      expect(result.total, `${key} ${part}`).toBe(figure(key, params)[field]);
    }
    expect(drill('sla.distinct_evaluations', {}, 'population').rows.every((row) => row.rowType === 'evaluation')).toBe(true);
  });
});
