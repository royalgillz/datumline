// RPT recurrence case metrics and Operations team metrics in the shared
// reporting module (src/domain/metrics.js): active cases by tier over the
// visible set, cases opened and resolved, median days to resolve, the
// absence of a resolution rate, the per-user Operations figures and the
// Operations team membership.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Populations; Period basis and time zones: recurrence openings and
// resolutions and coaching closures and returns in the program time zone;
// Metric Catalog: Review and coaching, Recurrence (cases), Operations team)
// and docs/intent/recurrence/recurrence-design.md (Recurrence Case Record:
// `statusHistory[]` `{ fromStatus, toStatus, atIso, episode }` and
// `resolutions[]` `{ resolvedAtIso, episode }`; `canSeeRecurrenceCase`).
// Module decisions of docs/research/slice3/decisions-3.md: G22
// (src/domain/metrics.js).
//
// Contract the tests fix where the designs leave the shape open (shared with
// metrics-sla.test.js):
//   - The module's computeMetrics, drillRows and snapshot are those of
//     tests/helpers/server/rpt-domain-fixtures.js; the local adapters below
//     keep the call sites reading one figure or one part's rows. The
//     snapshot adds `storeEpoch`, `storeRev` and IAM's `canSee`.
//   - `computeMetric({ key, params, period, programCodes }, { snapshot,
//     actor, asOfIso })` returns one MetricValue; `drillRows` takes the same
//     request plus `part` and an optional `group` and returns
//     `{ total, rows }`. `snapshot` holds the committed records by collection
//     (`evaluations`, `recurrenceCases`, `users`, `programCalendars`);
//     `actor` is IAM's Actor with `programCodes` a Set.
//   - Case rows carry `rowType: 'case'`, `id` (the case) and `episode`;
//     evaluation rows `rowType: 'evaluation'` and `evaluationId`; attempt
//     rows `rowType: 'attempt'`, `id` (the attempt) and `evaluationId`; closure and
//     coaching return rows carry `evaluationId`.
//   - `recur.active_by_tier` takes the param `tierKey` and carries
//     `markers: { critical_override: n }`, the active cases of the group
//     whose tier the Critical override set (here, Critical cases at
//     `immediate_leadership` under the default policy).
//   - `ops.*` take the param `opsUserId`; "both SLA compliance rates" of
//     `ops.coaching_compliance` are selected by the param `rate`
//     (`finalized` or `including_open`).
//   - `operationsTeam({ snapshot, actor, asOfIso })` returns the user IDs of
//     the Operations team for the viewer (compared as a set here).
//   - A user record is IAM's directory shape `{ id, name, role, status,
//     programCodes }`; a deactivated user has `status: 'inactive'`.
//   - Rate values are not asserted; rates are checked through `numerator`,
//     `denominator` and `display`.
//
// Times are 14:00Z (10:00 in New York, EDT) unless a test says otherwise, so
// a date key is the same in UTC and in the program zone, and a difference of
// whole days is the same in calendar days and in 24-hour days.
//
// Test data only: every ID and name below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { canSee } from '../../server/iam/visibility.js';
import { METRICS, computeMetrics, drillRows as drillRowsOf, operationsTeam } from '../../src/domain/metrics.js';
import {
  CALENDAR_SNAPSHOT,
  PROGRAM_CALENDAR,
  PROGRAM_CODE,
  USERS,
  buildEvaluation,
  buildOpenAttempt,
  deepFreeze,
  storedBreach,
} from '../helpers/server/sla-close-fixtures.js';
import { recurrenceCaseRecord, routingEntry } from '../helpers/server/recur-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

// ---------------------------------------------------------------------------
// Shared fixtures

const OTHER_PROGRAM = 'NOVA';
const WEEK = Object.freeze({ preset: 'custom', fromDate: '2026-10-05', toDate: '2026-10-09' });
/** Friday 2026-10-09, 11:00 in New York. */
const AS_OF = '2026-10-09T15:00:00.000Z';

const USERS_MS = Date.parse('2026-03-01T00:00:00.000Z');
const userId = (n) => `USR-${testUlid(n, USERS_MS)}`;

function actorOf(user) {
  return Object.freeze({
    userId: user.id,
    role: user.role,
    programCodes: new Set(user.programCodes),
    isAdministrator: user.role === 'administrator',
    capabilities: new Set(['reports.read']),
  });
}

const OPS_A = USERS.opsPersonnel;
const OPS_B = Object.freeze({ id: userId(1), name: 'Test Second Ops Personnel', role: 'ops_personnel', status: 'active', programCodes: [PROGRAM_CODE] });
const OPS_OUTSIDE = Object.freeze({ id: userId(2), name: 'Test Outside Ops Personnel', role: 'ops_personnel', status: 'active', programCodes: [OTHER_PROGRAM] });
const OPS_GONE_WITH_WORK = Object.freeze({ id: userId(3), name: 'Test Departed Ops Personnel', role: 'ops_personnel', status: 'inactive', programCodes: [PROGRAM_CODE] });
const OPS_GONE_IDLE = Object.freeze({ id: userId(4), name: 'Test Idle Departed Ops Personnel', role: 'ops_personnel', status: 'inactive', programCodes: [PROGRAM_CODE] });
const DIRECTORY = Object.freeze([
  USERS.admin,
  USERS.qas,
  USERS.qaLead,
  USERS.opsLead,
  USERS.director,
  OPS_A,
  OPS_B,
  OPS_OUTSIDE,
  OPS_GONE_WITH_WORK,
  OPS_GONE_IDLE,
].map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes: [...programCodes] })));

const QA_LEAD = actorOf(USERS.qaLead);
const OPS_LEAD = actorOf(USERS.opsLead);
const ADMIN = actorOf(USERS.admin);

function snapshotOf({ evaluations = [], recurrenceCases = [] }) {
  return deepFreeze({
    storeEpoch: 'EPOCH-RPT-CASES',
    storeRev: 1,
    evaluations,
    recurrenceCases,
    auditEvents: [],
    users: DIRECTORY,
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


function request(key, params, extra = {}) {
  return { key, params, period: WEEK, programCodes: null, ...extra };
}

const sorted = (values) => [...values].sort();

// ---------------------------------------------------------------------------
// Recurrence cases

let historySeq = 0;
const historyId = () => `RCE-${testUlid(700 + ++historySeq)}`;

function statusEntry(fromStatus, toStatus, atIso, episode) {
  return { id: historyId(), fromStatus, toStatus, atIso, byUserId: null, cause: null, episode };
}

function resolution(resolvedAtIso, episode) {
  return {
    id: historyId(),
    resolvedAtIso,
    resolvedByUserId: USERS.qaLead.id,
    note: 'Verified that the required action was completed.',
    countAtResolution: 2,
    evaluationIdsAtResolution: ['EV-101', 'EV-102'],
    tierKey: 'targeted_coaching',
    episode,
  };
}

let caseSeq = 0;

/** A case created at `createdAtIso` with its creation entry in statusHistory. */
function caseRecord({ createdAtIso, status = 'open', history = [], programCode = PROGRAM_CODE, ...fields }) {
  caseSeq += 1;
  const flagCode = `RF-${String(caseSeq).padStart(2, '0')}`;
  return recurrenceCaseRecord({
    id: `RC-${testUlid(800 + caseSeq)}`,
    identityKey: `${programCode}|CN-TEST|${flagCode}`,
    programCode,
    flagCode,
    createdAtIso,
    requiredActionSetAtIso: createdAtIso,
    status,
    statusHistory: [statusEntry(null, 'open', createdAtIso, 1), ...history],
    ...fields,
  });
}

/**
 * The cases, with the week 2026-10-05 to 2026-10-09:
 *   A open (targeted_coaching), created 10-06.
 *   B created 09-01, resolved 09-20 (episode 1), reopened 10-07 (episode 2),
 *     resolved 10-09 (2 days).
 *   D created 10-01, resolved 10-06 (5 days).
 *   E created 09-29, resolved 10-08 (9 days).
 *   F action_logged (formal_retraining, high), never routed.
 *   G and H routed (immediate_leadership, Critical: the Critical override).
 *   I adjusted_below_threshold. K open (targeted_coaching, medium).
 *   J open in NOVA, created 10-06: outside the HAVEN viewers' scope.
 */
function caseScenario() {
  const A = caseRecord({ createdAtIso: '2026-10-06T14:00:00.000Z', requiredActionKey: 'targeted_coaching', severity: 'high' });
  const B = caseRecord({
    createdAtIso: '2026-09-01T14:00:00.000Z',
    status: 'resolved',
    episode: 2,
    history: [
      statusEntry('open', 'action_logged', '2026-09-15T14:00:00.000Z', 1),
      statusEntry('action_logged', 'resolved', '2026-09-20T14:00:00.000Z', 1),
      statusEntry('resolved', 'open', '2026-10-07T14:00:00.000Z', 2),
      statusEntry('open', 'action_logged', '2026-10-08T14:00:00.000Z', 2),
      statusEntry('action_logged', 'resolved', '2026-10-09T14:00:00.000Z', 2),
    ],
    resolutions: [resolution('2026-09-20T14:00:00.000Z', 1), resolution('2026-10-09T14:00:00.000Z', 2)],
  });
  const D = caseRecord({
    createdAtIso: '2026-10-01T14:00:00.000Z',
    status: 'resolved',
    history: [
      statusEntry('open', 'action_logged', '2026-10-02T14:00:00.000Z', 1),
      statusEntry('action_logged', 'resolved', '2026-10-06T14:00:00.000Z', 1),
    ],
    resolutions: [resolution('2026-10-06T14:00:00.000Z', 1)],
  });
  const E = caseRecord({
    createdAtIso: '2026-09-29T14:00:00.000Z',
    status: 'resolved',
    history: [
      statusEntry('open', 'action_logged', '2026-10-01T14:00:00.000Z', 1),
      statusEntry('action_logged', 'resolved', '2026-10-08T14:00:00.000Z', 1),
    ],
    resolutions: [resolution('2026-10-08T14:00:00.000Z', 1)],
  });
  const F = caseRecord({
    createdAtIso: '2026-09-15T14:00:00.000Z',
    status: 'action_logged',
    requiredActionKey: 'formal_retraining',
    computedActionKey: 'formal_retraining',
    severity: 'high',
    history: [statusEntry('open', 'action_logged', '2026-09-16T14:00:00.000Z', 1)],
  });
  const routedCritical = (n, createdAtIso) =>
    caseRecord({
      createdAtIso,
      status: 'routed',
      requiredActionKey: 'immediate_leadership',
      computedActionKey: 'immediate_leadership',
      severity: 'critical',
      flagKind: 'critical_failure',
      routings: [routingEntry(1, n)],
      history: [
        statusEntry('open', 'action_logged', '2026-09-18T14:00:00.000Z', 1),
        statusEntry('action_logged', 'routed', '2026-09-19T14:00:00.000Z', 1),
      ],
    });
  const G = routedCritical(1, '2026-09-16T14:00:00.000Z');
  const H = routedCritical(2, '2026-09-17T14:00:00.000Z');
  const I = caseRecord({
    createdAtIso: '2026-09-10T14:00:00.000Z',
    status: 'adjusted_below_threshold',
    history: [statusEntry('open', 'adjusted_below_threshold', '2026-09-12T14:00:00.000Z', 1)],
  });
  const K = caseRecord({ createdAtIso: '2026-09-18T14:00:00.000Z', requiredActionKey: 'targeted_coaching', severity: 'medium' });
  const J = caseRecord({ createdAtIso: '2026-10-06T14:00:00.000Z', programCode: OTHER_PROGRAM, requiredActionKey: 'targeted_coaching' });
  const cases = { A, B, D, E, F, G, H, I, K, J };
  return { snapshot: snapshotOf({ recurrenceCases: Object.values(cases) }), id: Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v.id])) };
}

const CASES = caseScenario();
const caseCtx = (actor) => ({ snapshot: CASES.snapshot, actor, asOfIso: AS_OF });
const caseRows = (result) => sorted(result.rows.map((row) => `${row.id}#${row.episode}`));

describe('recurrence case metrics', () => {
  // @spec RPT-CASES-001
  it('counts the active visible cases by requiredActionKey with a Critical override marker', () => {
    const tier = (tierKey) => computeMetric(request('recur.active_by_tier', { tierKey }), caseCtx(QA_LEAD));
    expect(tier('targeted_coaching')).toMatchObject({ value: 2, markers: { critical_override: 0 } });
    expect(tier('formal_retraining')).toMatchObject({ value: 1, markers: { critical_override: 0 } });
    expect(tier('escalation_corrective')).toMatchObject({ value: 0 });
    expect(tier('immediate_leadership')).toMatchObject({ value: 2, markers: { critical_override: 2 } });
    const rows = drillRows(request('recur.active_by_tier', { tierKey: 'targeted_coaching' }, { part: 'population' }), caseCtx(QA_LEAD));
    expect(rows.total).toBe(2);
    expect(rows.rows.every((row) => row.rowType === 'case')).toBe(true);
    expect(sorted(rows.rows.map((row) => row.id))).toEqual(sorted([CASES.id.A, CASES.id.K]));
  });

  // @spec RPT-CASES-001
  it('marks a case as a Critical override only when it is Critical and its required action is the override tier', () => {
    // L: active, high severity, required action immediate_leadership reached by count. M: active, Critical, formal_retraining.
    const L = caseRecord({ createdAtIso: '2026-09-21T14:00:00.000Z', requiredActionKey: 'immediate_leadership', computedActionKey: 'immediate_leadership', severity: 'high' });
    const M = caseRecord({ createdAtIso: '2026-09-22T14:00:00.000Z', requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', severity: 'critical', flagKind: 'critical_failure' });
    const ctx = { ...caseCtx(QA_LEAD), snapshot: snapshotOf({ recurrenceCases: [...CASES.snapshot.recurrenceCases, L, M] }) };
    const tier = (tierKey) => computeMetric(request('recur.active_by_tier', { tierKey }), ctx);
    expect(tier('immediate_leadership')).toMatchObject({ value: 3, markers: { critical_override: 2 } });
    expect(tier('formal_retraining')).toMatchObject({ value: 2, markers: { critical_override: 0 } });
  });

  // @spec RPT-CASES-001
  it('counts only the cases the viewer may see: an Operational Lead sees routed cases only', () => {
    const tier = (tierKey) => computeMetric(request('recur.active_by_tier', { tierKey }), caseCtx(OPS_LEAD)).value;
    expect(tier('targeted_coaching')).toBe(0);
    expect(tier('formal_retraining')).toBe(0);
    expect(tier('immediate_leadership')).toBe(2);
  });

  // @spec RPT-CASES-002
  it('counts creations and reopenings dated in the period, drilling to case rows with the episode', () => {
    expect(computeMetric(request('recur.opened', {}), caseCtx(QA_LEAD)).value).toBe(2);
    const result = drillRows(request('recur.opened', {}, { part: 'population' }), caseCtx(QA_LEAD));
    expect(result.total).toBe(2);
    expect(result.rows.every((row) => row.rowType === 'case')).toBe(true);
    expect(caseRows(result)).toEqual(sorted([`${CASES.id.A}#1`, `${CASES.id.B}#2`]));
  });

  // @spec RPT-CASES-003
  it('counts the resolutions dated in the period, one row per resolution', () => {
    expect(computeMetric(request('recur.resolved', {}), caseCtx(QA_LEAD)).value).toBe(3);
    const result = drillRows(request('recur.resolved', {}, { part: 'population' }), caseCtx(QA_LEAD));
    expect(result.total).toBe(3);
    expect(caseRows(result)).toEqual(sorted([`${CASES.id.B}#2`, `${CASES.id.D}#1`, `${CASES.id.E}#1`]));
  });

  // @spec RPT-CASES-004
  it('takes the median calendar days from episode open to resolution over the resolutions in the period', () => {
    // B episode 2: 10-07 to 10-09 (2); D: 10-01 to 10-06 (5); E: 09-29 to 10-08 (9).
    expect(computeMetric(request('recur.median_days_to_resolve', {}), caseCtx(QA_LEAD))).toMatchObject({ value: 5, n: 3 });
    const result = drillRows(request('recur.median_days_to_resolve', {}, { part: 'population' }), caseCtx(QA_LEAD));
    expect(result.total).toBe(3);
    expect(caseRows(result)).toEqual(sorted([`${CASES.id.B}#2`, `${CASES.id.D}#1`, `${CASES.id.E}#1`]));
  });

  // @spec RPT-CASES-005
  it('offers no recurrence resolution rate metric', () => {
    const keys = Object.keys(METRICS);
    expect(keys).toEqual(expect.arrayContaining(['recur.active_by_tier', 'recur.opened', 'recur.resolved', 'recur.median_days_to_resolve']));
    expect(keys.filter((key) => key.startsWith('recur.') && METRICS[key].unit === 'rate')).toEqual([]);
    expect(keys.filter((key) => /resol\w*_rate|rate\w*_resol/.test(key))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Operations team: work in hand and coaching outcomes

let attemptSeq = 0;

function ownerEntry(user, assignedAtIso, releasedAtIso = null) {
  attemptSeq += 1;
  return {
    id: `OWN-${testUlid(900 + attemptSeq)}`,
    ownerKind: 'user',
    ownerUserId: user.id,
    ownerRole: 'ops_personnel',
    ownerNameSnapshot: user.name,
    assignedAtIso,
    releasedAtIso,
    reason: null,
    assignedByUserId: USERS.qaLead.id,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

/** An ops_coaching attempt under the HAVEN snapshot; open unless `closedAtIso` is given. */
function coachingAttempt({ owners, closedAtIso = null, outcome = null, ...fields }) {
  attemptSeq += 1;
  const late = outcome === 'noncompliant';
  return buildOpenAttempt({
    n: 600 + attemptSeq,
    stageType: 'ops_coaching',
    startBasis: 'transition',
    calendarSnapshot: CALENDAR_SNAPSHOT,
    ownershipHistory: owners,
    ...(closedAtIso
      ? {
          closedAtIso,
          closureKind: 'completed',
          closureReason: 'coaching_submitted',
          closedByUserId: owners.at(-1).ownerUserId,
          outcome,
          breachedAtIso: late ? fields.deadlineIso : null,
          breach: late ? storedBreach({ documentedByUserId: owners.at(-1).ownerUserId, documentedAtIso: closedAtIso }) : null,
          breachDocumentationStatus: late ? 'documented' : 'not_required',
        }
      : {}),
    ...fields,
  });
}

/** An open ops_coaching attempt owned by `user` with the given instants. */
function openCoaching(user, { startedAtIso, dueSoonAtIso, deadlineIso, followUpAtIso }) {
  return coachingAttempt({ owners: [ownerEntry(user, startedAtIso)], startedAtIso, dueSoonAtIso, deadlineIso, followUpAtIso });
}

function coachingResponse(user, { status = 'submitted', submittedAtIso = '2026-10-05T14:00:00.000Z', attemptNumber = 1 } = {}) {
  return {
    id: `HIS-${testUlid(10000 + ++attemptSeq)}`,
    attemptNumber,
    status,
    notes: 'Reviewed the call opening with the Care Navigator.',
    correctiveAction: 'Practice the greeting script.',
    expectedImprovement: null,
    coachingDeliveredDate: '2026-10-02',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: '' },
    savedAtIso: null,
    submittedAtIso: status === 'submitted' ? submittedAtIso : null,
    submittedByUserId: status === 'submitted' ? user.id : null,
  };
}

function returned(user, endedAtIso) {
  return {
    ...coachingResponse(user, { submittedAtIso: endedAtIso }),
    endedKind: 'returned_to_operations',
    endedReason: 'The corrective action does not match the flagged behavior.',
    endedByUserId: USERS.qaLead.id,
    endedAtIso,
  };
}

function assignDecision(decidedAtIso, opsUser) {
  return {
    id: `HIS-${testUlid(20000 + ++attemptSeq)}`,
    decision: 'assigned_to_operations',
    versionNumber: 1,
    decidedAtIso,
    decidedByUserId: USERS.qaLead.id,
    comment: null,
    instructions: 'Coach the Care Navigator on the call opening.',
    assignedOpsUserId: opsUser.id,
    completedAttemptId: null,
    returnReasonCodes: [],
  };
}

function opsEvaluation(id, fields) {
  return buildEvaluation({
    id,
    deleted: null,
    attempts: [],
    validation: { counted: true, validatedVersionNumber: 1 },
    reviewDecisions: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    administrativeReopenings: [],
    ...fields,
    slaAttempts: fields.slaAttempts ?? [],
  });
}

function assignedOps(id, user, { attempt, history = [user.id], ...fields }) {
  return opsEvaluation(id, { status: 'assigned_ops', assignedOpsUserId: user.id, opsAssigneeUserIds: history, slaAttempts: [attempt], ...fields });
}

function acceptedClosure(id, user, closedAtIso, fields = {}) {
  return opsEvaluation(id, {
    status: 'closed',
    assignedOpsUserId: null,
    opsAssigneeUserIds: [user.id],
    coachingResponse: coachingResponse(user),
    closedAtIso,
    closure: { id: `HIS-${testUlid(30000 + ++attemptSeq)}`, kind: 'coaching_accepted', atIso: closedAtIso, byUserId: USERS.qaLead.id, comment: null },
    reviewDecisions: [assignDecision('2026-10-02T14:00:00.000Z', user)],
    ...fields,
  });
}

const ON_TRACK = Object.freeze({
  startedAtIso: '2026-10-09T13:00:00.000Z',
  dueSoonAtIso: '2026-10-09T17:30:00.000Z',
  deadlineIso: '2026-10-09T22:00:00.000Z',
  followUpAtIso: '2026-10-12T22:00:00.000Z',
});

/**
 * Evaluations at Friday 2026-10-09 11:00 local:
 *   EV-4101 to 4103 assigned_ops to OPS_A: open coaching overdue_follow_up,
 *     overdue and on track; 4103 also holds a coaching return of OPS_A's
 *     coaching on 10-08.
 *   EV-4104 assigned_ops to OPS_B, reassigned from OPS_A (assignment
 *     history only); holds a return of OPS_B's coaching on 10-07.
 *   EV-4105 assigned_ops to OPS_GONE_WITH_WORK.
 *   EV-4106, 4107 coaching_delivered by OPS_A and OPS_B.
 *   EV-4108 closed, OPS_A's coaching accepted 10-06, first pass.
 *   EV-4109 closed, OPS_A's coaching accepted 10-07 after a return on 10-05.
 *   EV-4110 closed, OPS_B's coaching accepted 10-08, first pass.
 *   EV-4111 closed, OPS_A's coaching accepted 09-30 (before the period).
 *   EV-4112 closed, OPS_A's coaching accepted 10-08; its only return (09-25)
 *     precedes the latest Assign to Operations decision (10-06), so it is a
 *     first pass.
 */
function opsScenario() {
  const evaluations = [
    assignedOps('EV-4101', OPS_A, {
      attempt: openCoaching(OPS_A, {
        startedAtIso: '2026-10-07T13:00:00.000Z',
        dueSoonAtIso: '2026-10-07T17:30:00.000Z',
        deadlineIso: '2026-10-07T22:00:00.000Z',
        followUpAtIso: '2026-10-08T22:00:00.000Z',
      }),
    }),
    assignedOps('EV-4102', OPS_A, {
      attempt: openCoaching(OPS_A, {
        startedAtIso: '2026-10-08T13:00:00.000Z',
        dueSoonAtIso: '2026-10-08T17:30:00.000Z',
        deadlineIso: '2026-10-08T22:00:00.000Z',
        followUpAtIso: '2026-10-09T22:00:00.000Z',
      }),
    }),
    assignedOps('EV-4103', OPS_A, {
      attempt: openCoaching(OPS_A, ON_TRACK),
      coachingResponse: coachingResponse(OPS_A, { status: 'draft', attemptNumber: 2 }),
      coachingHistory: [returned(OPS_A, '2026-10-08T14:00:00.000Z')],
    }),
    assignedOps('EV-4104', OPS_B, {
      attempt: openCoaching(OPS_B, ON_TRACK),
      history: [OPS_A.id, OPS_B.id],
      coachingResponse: coachingResponse(OPS_B, { status: 'draft', attemptNumber: 2 }),
      coachingHistory: [returned(OPS_B, '2026-10-07T14:00:00.000Z')],
    }),
    assignedOps('EV-4105', OPS_GONE_WITH_WORK, { attempt: openCoaching(OPS_GONE_WITH_WORK, ON_TRACK) }),
    opsEvaluation('EV-4106', { status: 'coaching_delivered', assignedOpsUserId: OPS_A.id, opsAssigneeUserIds: [OPS_A.id], coachingResponse: coachingResponse(OPS_A) }),
    opsEvaluation('EV-4107', { status: 'coaching_delivered', assignedOpsUserId: OPS_B.id, opsAssigneeUserIds: [OPS_B.id], coachingResponse: coachingResponse(OPS_B) }),
    acceptedClosure('EV-4108', OPS_A, '2026-10-06T14:00:00.000Z'),
    acceptedClosure('EV-4109', OPS_A, '2026-10-07T14:00:00.000Z', { coachingHistory: [returned(OPS_A, '2026-10-05T14:00:00.000Z')] }),
    acceptedClosure('EV-4110', OPS_B, '2026-10-08T14:00:00.000Z'),
    acceptedClosure('EV-4111', OPS_A, '2026-09-30T14:00:00.000Z', {
      reviewDecisions: [assignDecision('2026-09-25T14:00:00.000Z', OPS_A)],
    }),
    acceptedClosure('EV-4112', OPS_A, '2026-10-08T14:00:00.000Z', {
      reviewDecisions: [assignDecision('2026-09-20T14:00:00.000Z', OPS_A), assignDecision('2026-10-06T14:00:00.000Z', OPS_A)],
      coachingHistory: [returned(OPS_A, '2026-09-25T14:00:00.000Z')],
    }),
  ];
  return snapshotOf({ evaluations });
}

const OPS_CTX = Object.freeze({ snapshot: opsScenario(), actor: OPS_LEAD, asOfIso: AS_OF });
const opsFigure = (key, user, extra = {}) => computeMetric(request(key, { opsUserId: user.id, ...extra }), OPS_CTX);
const opsDrill = (key, user, part, extra = {}) => drillRows(request(key, { opsUserId: user.id, ...extra }, { part }), OPS_CTX);
const evaluationIdsOf = (result) => sorted(result.rows.map((row) => row.evaluationId));

describe('Operations team figures per Operational Personnel user', () => {
  // @spec RPT-OPS-001, RPT-OPS-007
  it('counts the assigned_ops evaluations whose assignedOpsUserId is the user, never by assignment history', () => {
    expect(opsFigure('ops.open_coaching', OPS_A).value).toBe(3);
    expect(opsFigure('ops.open_coaching', OPS_B).value).toBe(1);
    const result = opsDrill('ops.open_coaching', OPS_A, 'population');
    expect(result.total).toBe(3);
    expect(result.rows.every((row) => row.rowType === 'evaluation')).toBe(true);
    expect(evaluationIdsOf(result)).toEqual(['EV-4101', 'EV-4102', 'EV-4103']);
  });

  // @spec RPT-OPS-002, RPT-OPS-007
  it('counts the open coaching whose ops_coaching attempt is overdue or overdue_follow_up at asOfIso', () => {
    expect(opsFigure('ops.overdue', OPS_A).value).toBe(2);
    expect(opsFigure('ops.overdue', OPS_B).value).toBe(0);
    expect(evaluationIdsOf(opsDrill('ops.overdue', OPS_A, 'population'))).toEqual(['EV-4101', 'EV-4102']);
    // An hour before EV-4102's deadline it is still Due Soon.
    const earlier = { ...OPS_CTX, asOfIso: '2026-10-08T21:00:00.000Z' };
    expect(computeMetric(request('ops.overdue', { opsUserId: OPS_A.id }), earlier).value).toBe(1);
  });

  // @spec RPT-OPS-003, RPT-OPS-007
  it('counts the coaching_delivered evaluations whose current coaching the user submitted', () => {
    expect(opsFigure('ops.awaiting_verification', OPS_A).value).toBe(1);
    expect(evaluationIdsOf(opsDrill('ops.awaiting_verification', OPS_A, 'population'))).toEqual(['EV-4106']);
    expect(evaluationIdsOf(opsDrill('ops.awaiting_verification', OPS_B, 'population'))).toEqual(['EV-4107']);
  });

  // @spec RPT-OPS-003
  it('follows the submitter of the current coaching, not the assignee or the assignment history', () => {
    // EV-4114: assigned to OPS_A after OPS_B, the coaching submitted by OPS_B.
    const delivered = opsEvaluation('EV-4114', { status: 'coaching_delivered', assignedOpsUserId: OPS_A.id, opsAssigneeUserIds: [OPS_A.id, OPS_B.id], coachingResponse: coachingResponse(OPS_B) });
    const ctx = { ...OPS_CTX, snapshot: snapshotOf({ evaluations: [...OPS_CTX.snapshot.evaluations, delivered] }) };
    const ids = (user) => evaluationIdsOf(drillRows(request('ops.awaiting_verification', { opsUserId: user.id }, { part: 'population' }), ctx));
    expect(ids(OPS_B)).toEqual(['EV-4107', 'EV-4114']);
    expect(ids(OPS_A)).toEqual(['EV-4106']);
    expect(computeMetric(request('ops.awaiting_verification', { opsUserId: OPS_B.id }), ctx).value).toBe(2);
  });

  // @spec RPT-OPS-004
  it('credits a closure to the user who submitted the accepted coaching, not the assignee or the Assign to Operations decision', () => {
    // EV-4115: assigned to OPS_A (decision and history name both), OPS_B's coaching accepted 10-08, first pass.
    const closed = acceptedClosure('EV-4115', OPS_A, '2026-10-08T15:00:00.000Z', { opsAssigneeUserIds: [OPS_A.id, OPS_B.id], coachingResponse: coachingResponse(OPS_B) });
    const ctx = { ...OPS_CTX, snapshot: snapshotOf({ evaluations: [...OPS_CTX.snapshot.evaluations, closed] }) };
    const value = (user) => computeMetric(request('ops.first_pass_acceptance', { opsUserId: user.id }), ctx);
    const denominator = (user) => evaluationIdsOf(drillRows(request('ops.first_pass_acceptance', { opsUserId: user.id }, { part: 'denominator' }), ctx));
    expect(value(OPS_B)).toMatchObject({ numerator: 2, denominator: 2 });
    expect(denominator(OPS_B)).toEqual(['EV-4110', 'EV-4115']);
    expect(value(OPS_A)).toMatchObject({ numerator: 2, denominator: 3 });
    expect(denominator(OPS_A)).not.toContain('EV-4115');
  });

  // @spec RPT-OPS-004, RPT-OPS-007
  it('restricts first-pass acceptance to closures in the period whose accepted coaching the user submitted', () => {
    const value = opsFigure('ops.first_pass_acceptance', OPS_A);
    expect(value).toMatchObject({ unit: 'rate', numerator: 2, denominator: 3, display: '66.7% (2 of 3)' });
    expect(evaluationIdsOf(opsDrill('ops.first_pass_acceptance', OPS_A, 'numerator'))).toEqual(['EV-4108', 'EV-4112']);
    expect(evaluationIdsOf(opsDrill('ops.first_pass_acceptance', OPS_A, 'denominator'))).toEqual(['EV-4108', 'EV-4109', 'EV-4112']);
    expect(opsFigure('ops.first_pass_acceptance', OPS_B)).toMatchObject({ numerator: 1, denominator: 1 });
  });

  // @spec RPT-OPS-004
  it('credits a prior closure to the coach whose response the Administrator reopening moved into coachingHistory', () => {
    // EV-4113: OPS_B's coaching accepted 10-06, reopened by an Administrator 10-07.
    const reopened = opsEvaluation('EV-4113', {
      status: 'submitted',
      assignedOpsUserId: null,
      opsAssigneeUserIds: [OPS_B.id],
      reviewDecisions: [assignDecision('2026-10-02T14:00:00.000Z', OPS_B)],
      coachingHistory: [{ ...coachingResponse(OPS_B), endedKind: 'administrative_reopening', endedReason: null, endedByUserId: USERS.admin.id, endedAtIso: '2026-10-07T14:00:00.000Z' }],
      administrativeReopenings: [
        {
          id: `HIS-${testUlid(40001)}`,
          sequence: 1,
          reason: 'Reopened to correct the encounter.',
          destination: 'qa_lead_review',
          actorUserId: USERS.admin.id,
          reopenedAtIso: '2026-10-07T14:00:00.000Z',
          priorStatus: 'closed',
          priorClosure: { id: `HIS-${testUlid(40002)}`, kind: 'coaching_accepted', atIso: '2026-10-06T14:00:00.000Z', byUserId: USERS.qaLead.id, comment: null },
          withdrawnAttemptId: null,
          openedAttemptId: null,
          createdVersionNumber: 2,
          withdrawnOpsUserId: null,
        },
      ],
    });
    const ctx = { ...OPS_CTX, snapshot: snapshotOf({ evaluations: [...OPS_CTX.snapshot.evaluations, reopened] }) };
    const value = (user) => computeMetric(request('ops.first_pass_acceptance', { opsUserId: user.id }), ctx);
    expect(value(OPS_B)).toMatchObject({ numerator: 2, denominator: 2 });
    expect(value(OPS_A)).toMatchObject({ numerator: 2, denominator: 3 });
  });

  // @spec RPT-OPS-005, RPT-OPS-007
  it('restricts coaching returns in the period to the coaching the user submitted', () => {
    expect(opsFigure('ops.returns', OPS_A).value).toBe(2);
    expect(evaluationIdsOf(opsDrill('ops.returns', OPS_A, 'population'))).toEqual(['EV-4103', 'EV-4109']);
    expect(evaluationIdsOf(opsDrill('ops.returns', OPS_B, 'population'))).toEqual(['EV-4104']);
  });
});

describe('Operations coaching compliance by owner at completion', () => {
  /**
   * Closed ops_coaching attempts in the week:
   *   g1 OPS_A compliant; g2 OPS_A noncompliant then g3 OPS_A compliant;
   *   g4 reassigned OPS_A to OPS_B, completed by OPS_B, compliant;
   *   g5 reassigned OPS_B to OPS_A, completed by OPS_A, noncompliant;
   *   v1 a qa_lead_verification attempt (not coaching), compliant.
   */
  function complianceScenario() {
    const slot = (day) => ({
      startedAtIso: `2026-10-${day}T13:00:00.000Z`,
      dueSoonAtIso: `2026-10-${day}T17:30:00.000Z`,
      deadlineIso: `2026-10-${day}T22:00:00.000Z`,
      followUpAtIso: '2026-10-20T22:00:00.000Z',
    });
    const g1 = coachingAttempt({ ...slot('05'), owners: [ownerEntry(OPS_A, '2026-10-05T13:00:00.000Z')], closedAtIso: '2026-10-05T20:00:00.000Z', outcome: 'compliant' });
    const g2 = coachingAttempt({ ...slot('05'), owners: [ownerEntry(OPS_A, '2026-10-05T13:00:00.000Z')], closedAtIso: '2026-10-06T14:00:00.000Z', outcome: 'noncompliant' });
    const g3 = coachingAttempt({ ...slot('06'), attemptNumber: 2, owners: [ownerEntry(OPS_A, '2026-10-06T15:00:00.000Z')], closedAtIso: '2026-10-06T20:00:00.000Z', outcome: 'compliant' });
    const g4 = coachingAttempt({
      ...slot('07'),
      owners: [ownerEntry(OPS_A, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z'), ownerEntry(OPS_B, '2026-10-07T14:00:00.000Z')],
      closedAtIso: '2026-10-07T20:00:00.000Z',
      outcome: 'compliant',
    });
    const g5 = coachingAttempt({
      ...slot('07'),
      owners: [ownerEntry(OPS_B, '2026-10-07T13:00:00.000Z', '2026-10-07T15:00:00.000Z'), ownerEntry(OPS_A, '2026-10-07T15:00:00.000Z')],
      closedAtIso: '2026-10-08T14:00:00.000Z',
      outcome: 'noncompliant',
    });
    const v1 = coachingAttempt({
      ...slot('08'),
      stageType: 'qa_lead_verification',
      owners: [ownerEntry(OPS_A, '2026-10-08T13:00:00.000Z')],
      closedAtIso: '2026-10-08T16:00:00.000Z',
      outcome: 'compliant',
    });
    const evaluations = [
      opsEvaluation('EV-4201', { status: 'coaching_delivered', slaAttempts: [g1] }),
      opsEvaluation('EV-4202', { status: 'coaching_delivered', slaAttempts: [g2, g3] }),
      opsEvaluation('EV-4203', { status: 'coaching_delivered', slaAttempts: [g4] }),
      opsEvaluation('EV-4204', { status: 'coaching_delivered', slaAttempts: [g5] }),
      opsEvaluation('EV-4205', { status: 'closed', slaAttempts: [v1] }),
    ];
    return { ctx: { snapshot: snapshotOf({ evaluations }), actor: OPS_LEAD, asOfIso: AS_OF }, ids: { g1, g2, g3, g4, g5, v1 } };
  }

  // @spec RPT-OPS-006, RPT-OPS-007
  it('computes both rates over the ops_coaching attempts the user owned at completion', () => {
    const { ctx, ids } = complianceScenario();
    const rate = (user, which) => computeMetric(request('ops.coaching_compliance', { opsUserId: user.id, rate: which }), ctx);
    for (const which of ['finalized', 'including_open']) {
      expect(rate(OPS_A, which)).toMatchObject({ unit: 'rate', numerator: 2, denominator: 4, display: '50% (2 of 4)' });
      expect(rate(OPS_B, which)).toMatchObject({ numerator: 1, denominator: 1, display: '100% (1 of 1)' });
    }
    const rows = drillRows(request('ops.coaching_compliance', { opsUserId: OPS_A.id, rate: 'finalized' }, { part: 'denominator' }), ctx);
    expect(rows.rows.every((row) => row.rowType === 'attempt')).toBe(true);
    expect(sorted(rows.rows.map((row) => row.id))).toEqual(sorted([ids.g1.id, ids.g2.id, ids.g3.id, ids.g5.id]));
    const numerator = drillRows(request('ops.coaching_compliance', { opsUserId: OPS_A.id, rate: 'finalized' }, { part: 'numerator' }), ctx);
    expect(sorted(numerator.rows.map((row) => row.id))).toEqual(sorted([ids.g1.id, ids.g3.id]));
  });
});

describe('Operations coaching compliance with an open overdue attempt', () => {
  // @spec RPT-OPS-006
  it('counts an open ops_coaching attempt past its deadline by its current owner in the including_open rate only', () => {
    const slot = (day) => ({ startedAtIso: `2026-10-${day}T13:00:00.000Z`, dueSoonAtIso: `2026-10-${day}T17:30:00.000Z`, deadlineIso: `2026-10-${day}T22:00:00.000Z`, followUpAtIso: '2026-10-20T22:00:00.000Z' });
    const closed = (day, user, closedAtIso, outcome) => coachingAttempt({ ...slot(day), owners: [ownerEntry(user, `2026-10-${day}T13:00:00.000Z`)], closedAtIso, outcome });
    const g1 = closed('05', OPS_A, '2026-10-05T20:00:00.000Z', 'compliant');
    const g2 = closed('05', OPS_A, '2026-10-06T14:00:00.000Z', 'noncompliant');
    const g3 = closed('06', OPS_A, '2026-10-06T20:00:00.000Z', 'compliant');
    const g5 = closed('07', OPS_A, '2026-10-08T14:00:00.000Z', 'noncompliant');
    const b1 = closed('07', OPS_B, '2026-10-07T20:00:00.000Z', 'compliant');
    // Started in the week, past its deadline at asOfIso, still open: owned by OPS_A after a reassignment from OPS_B.
    const open = coachingAttempt({ ...slot('08'), owners: [ownerEntry(OPS_B, '2026-10-08T13:00:00.000Z', '2026-10-08T14:00:00.000Z'), ownerEntry(OPS_A, '2026-10-08T14:00:00.000Z')] });
    const evaluations = [
      opsEvaluation('EV-4301', { status: 'coaching_delivered', slaAttempts: [g1] }),
      opsEvaluation('EV-4302', { status: 'coaching_delivered', slaAttempts: [g2, g3] }),
      opsEvaluation('EV-4303', { status: 'coaching_delivered', slaAttempts: [g5] }),
      opsEvaluation('EV-4304', { status: 'coaching_delivered', slaAttempts: [b1] }),
      opsEvaluation('EV-4305', { status: 'assigned_ops', assignedOpsUserId: OPS_A.id, opsAssigneeUserIds: [OPS_B.id, OPS_A.id], slaAttempts: [open] }),
    ];
    const ctx = { snapshot: snapshotOf({ evaluations }), actor: OPS_LEAD, asOfIso: AS_OF };
    const rate = (user, which) => computeMetric(request('ops.coaching_compliance', { opsUserId: user.id, rate: which }), ctx);
    const denominator = (user, which) => sorted(drillRows(request('ops.coaching_compliance', { opsUserId: user.id, rate: which }, { part: 'denominator' }), ctx).rows.map((row) => row.id));
    expect(rate(OPS_A, 'finalized')).toMatchObject({ numerator: 2, denominator: 4, display: '50% (2 of 4)' });
    expect(rate(OPS_A, 'including_open')).toMatchObject({ numerator: 2, denominator: 5, display: '40% (2 of 5)' });
    expect(denominator(OPS_A, 'finalized')).not.toContain(open.id);
    expect(denominator(OPS_A, 'including_open')).toContain(open.id);
    for (const which of ['finalized', 'including_open']) {
      expect(rate(OPS_B, which)).toMatchObject({ numerator: 1, denominator: 1 });
      expect(denominator(OPS_B, which)).toEqual([b1.id]);
    }
  });
});

// ---------------------------------------------------------------------------
// Operations team membership

describe('Operations team membership', () => {
  // @spec RPT-OPS-008
  it('is the Operational Personnel, by user ID, whose programs intersect the viewer scope', () => {
    const team = operationsTeam({ snapshot: OPS_CTX.snapshot, actor: OPS_LEAD, asOfIso: AS_OF });
    expect(team).toEqual(expect.arrayContaining([OPS_A.id, OPS_B.id]));
    expect(team).not.toContain(OPS_OUTSIDE.id);
    // Users of other roles are never members.
    expect(team).not.toContain(USERS.qas.id);
    expect(team).not.toContain(USERS.opsLead.id);
    const everyProgram = operationsTeam({ snapshot: OPS_CTX.snapshot, actor: ADMIN, asOfIso: AS_OF });
    expect(everyProgram).toEqual(expect.arrayContaining([OPS_A.id, OPS_B.id, OPS_OUTSIDE.id]));
  });

  // @spec RPT-OPS-008
  it('keeps an active user whose programs left the viewer scope while they hold visible open coaching', () => {
    const OPS_MOVED = Object.freeze({ id: userId(5), name: 'Test Moved Ops Personnel', role: 'ops_personnel', status: 'active', programCodes: [OTHER_PROGRAM] });
    const held = assignedOps('EV-4116', OPS_MOVED, { attempt: openCoaching(OPS_MOVED, ON_TRACK) });
    const snapshot = deepFreeze({ ...OPS_CTX.snapshot, users: [...DIRECTORY, { ...OPS_MOVED, programCodes: [...OPS_MOVED.programCodes] }], evaluations: [...OPS_CTX.snapshot.evaluations, held] });
    const team = operationsTeam({ snapshot, actor: OPS_LEAD, asOfIso: AS_OF });
    expect(team).toContain(OPS_MOVED.id);
    expect(team).not.toContain(OPS_OUTSIDE.id);
    expect(computeMetric(request('ops.open_coaching', { opsUserId: OPS_MOVED.id }), { snapshot, actor: OPS_LEAD, asOfIso: AS_OF }).value).toBe(1);
  });

  // @spec RPT-OPS-009
  it('keeps a deactivated user who still holds open work in scope, and drops one who holds none', () => {
    const team = operationsTeam({ snapshot: OPS_CTX.snapshot, actor: OPS_LEAD, asOfIso: AS_OF });
    expect(sorted(team)).toEqual(sorted([OPS_A.id, OPS_B.id, OPS_GONE_WITH_WORK.id]));
    expect(team).not.toContain(OPS_GONE_IDLE.id);
    expect(opsFigure('ops.open_coaching', OPS_GONE_WITH_WORK).value).toBe(1);
  });
});
