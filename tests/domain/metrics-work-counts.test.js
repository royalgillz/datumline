// RPT work counts in the shared reporting module (src/domain/metrics.js):
// the queue.* counts behind My Work and the Insights pages, computed as of
// the evaluation instant from the reader's current record, their live-state
// splits with the two "Data issue" buckets, the stage rules of
// queue.due_soon and queue.overdue per role, the New and Returned to me
// split of queue.my_coaching, the recurrence counts, the drill rows that
// reproduce each count, the absent comparison and `nextChangeAtIso`.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (The current record; Evaluation instant; Work counts (as of the evaluation
// instant)) and its RPT-WORK specs, with SLA's `attemptLiveState(attempt,
// now)` (src/domain/sla.js) and RECUR's case visibility rule. Module decision
// G22 of docs/research/slice3/decisions-3.md (src/domain/metrics.js).
//
// Contract the tests fix where the designs leave the shape open:
//   - computeMetrics, drillRows and the snapshot shape are those of
//     tests/helpers/server/rpt-domain-fixtures.js (computeAt, drillAt,
//     snapshotOf). A work count takes no params; its drill part is
//     `population`, whose rows are the counted records (evaluation rows and
//     case rows carry the record `id`).
//   - A split figure's MetricValue carries `split`: an object from group key
//     to the number of records in that group (read through groupsOf below);
//     a drill target selects one group's rows with `group`.
//   - Live-state splits (queue.awaiting_review, queue.awaiting_verification)
//     carry every key of LIVE_STATE_BUCKETS, a module constant listing
//     on_track, due_soon, overdue, overdue_follow_up, no_open_attempt and
//     multiple_open_attempts in that order, zeros included.
//   - queue.my_coaching groups are `new` and `returned_to_me`; the latest
//     assignment is the latest `assigned_to_operations` review decision.
//   - queue.recurrence_active groups are `requiredActionKey` values.
//   - A result's `nextChangeAtIso` covers the figures requested in it, a
//     live-state group being part of its figure.
//
// Every live state below is set by the attempt's stored instants relative to
// AS_OF_ISO (Monday 2026-10-05 10:00 in New York), with a per-evaluation
// shift in minutes so that no two boundaries coincide. A sanity test checks
// each fixture against attemptLiveState before the counts are read.
//
// Test data only: every name, MRN and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { LIVE_STATE_BUCKETS, METRICS } from '../../src/domain/metrics.js';
import { attemptLiveState } from '../../src/domain/sla.js';

import { project } from '../../server/iam/projection.js';
import { decodeEvaluationFilter } from '../../src/domain/evaluationFilter.js';

import { recurrenceCaseRecord, routingEntry } from '../helpers/server/recur-domain-fixtures.js';
import {
  actorOf,
  AS_OF_ISO,
  careNavigatorFilter,
  CN_A,
  CN_B,
  coachingHistoryEntry,
  coachingResponseEntry,
  computeAt,
  drillAt,
  idsOf,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  reviewDecision,
  rptAttempt,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  USERS,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

// ---------------------------------------------------------------------------
// Keys, users and instants

const WORK_COUNT_KEYS = Object.freeze([
  'queue.my_drafts',
  'queue.my_returned',
  'queue.awaiting_review',
  'queue.awaiting_verification',
  'queue.my_coaching',
  'queue.open_operations',
  'queue.due_soon',
  'queue.overdue',
  'queue.critical_open',
  'queue.recurrence_active',
  'queue.recurrence_routed',
]);

const LIVE_STATE_SPLIT_KEYS = Object.freeze(['queue.awaiting_review', 'queue.awaiting_verification']);

const BUCKETS = Object.freeze(['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts']);

const ACTOR_KEYS = Object.freeze(['qas', 'qasOther', 'qaLead', 'qaLeadNova', 'opsA', 'opsB', 'opsLead', 'director', 'admin']);

/** A second HAVEN QA Lead who owns one review (not an actor of these tests). */
const QA_LEAD_TWO_ID = `USR-${testUlid(4901)}`;
/** An Operational Personnel user of NOVA who owns one coaching attempt. */
const NOVA_OPS_ID = `USR-${testUlid(4902)}`;

const MINUTE_MS = 60 * 1000;

/** AS_OF_ISO moved by whole minutes. */
function at(minutes) {
  return new Date(Date.parse(AS_OF_ISO) + minutes * MINUTE_MS).toISOString();
}

/** Attempt instants (minutes from AS_OF_ISO) that put an open attempt in a live state at AS_OF_ISO. */
const WINDOWS = Object.freeze({
  on_track: { startedAtIso: -60, dueSoonAtIso: 60, deadlineIso: 180, followUpAtIso: 1620 },
  due_soon: { startedAtIso: -360, dueSoonAtIso: -60, deadlineIso: 120, followUpAtIso: 1560 },
  overdue: { startedAtIso: -1800, dueSoonAtIso: -1200, deadlineIso: -120, followUpAtIso: 1200 },
  overdue_follow_up: { startedAtIso: -3600, dueSoonAtIso: -3000, deadlineIso: -1800, followUpAtIso: -240 },
});

function windowFor(state, shift = 0) {
  return Object.fromEntries(Object.entries(WINDOWS[state]).map(([field, minutes]) => [field, at(minutes + shift)]));
}

const STAGE_OF_STATUS = Object.freeze({
  draft: 'qas_submission',
  returned: 'qas_rework',
  submitted: 'qa_lead_review',
  assigned_ops: 'ops_coaching',
  coaching_delivered: 'qa_lead_verification',
});

/** The ops assignee decision every assigned_ops and coaching_delivered fixture carries. */
function assignment(n, opsUserId, decidedAtIso = '2026-09-22T14:00:00.000Z') {
  return reviewDecision(n, 'assigned_to_operations', { decidedAtIso, assignedOpsUserId: opsUserId });
}

/**
 * One evaluation in a status with one open attempt of the status's stage (or
 * `attempts` given whole). `owners` are the attempt's user owners in order
 * (empty for the QA Lead pool); `state` and `shift` place its instants.
 */
function work(n, { status, programCode = PROGRAM_CODE, owners = [], state = 'on_track', shift = 0, attempts, opsUserId = null, effectiveSeverity, qasUserId = USERS.qas.id, assignedQasUserId = qasUserId, ...fields }) {
  const submittedStatus = status !== 'draft';
  const slaAttempts =
    attempts ?? (STAGE_OF_STATUS[status] ? [rptAttempt({ n: n * 10 + 1, programCode, stageType: STAGE_OF_STATUS[status], owners, ...windowFor(state, shift) })] : []);
  const withOps = status === 'assigned_ops' || status === 'coaching_delivered';
  return rptEvaluation({
    id: `EV-${n}`,
    programCode,
    status,
    versions: submittedStatus ? [rptVersion(1, { programCode, effectiveSeverity: effectiveSeverity ?? 'meets_standard' })] : [],
    ...(effectiveSeverity !== undefined ? { effectiveSeverity } : {}),
    qasUserId,
    assignedQasUserId,
    assignedOpsUserId: withOps ? opsUserId : null,
    opsAssigneeUserIds: withOps ? [opsUserId] : [],
    reviewDecisions: withOps ? [assignment(n * 10 + 2, opsUserId)] : [],
    slaAttempts,
    ...fields,
  });
}

// ---------------------------------------------------------------------------
// The work world: every stage, owner and live state the role rules separate.

function workWorld() {
  const Q = USERS.qas.id;
  const Q2 = USERS.qasOther.id;
  const L = USERS.qaLead.id;
  const A = USERS.opsA.id;
  const B = USERS.opsB.id;
  const evaluations = [
    work(4001, { status: 'draft', owners: [Q], state: 'due_soon', shift: 0 }),
    work(4002, { status: 'draft', owners: [Q], state: 'overdue', shift: 5 }),
    // Authored by qas, reassigned to qasOther: assignedQasUserId decides.
    work(4003, { status: 'draft', owners: [Q, Q2], state: 'overdue', shift: 10, qasUserId: Q, assignedQasUserId: Q2 }),
    work(4004, { status: 'returned', owners: [Q], state: 'overdue_follow_up', shift: 0, effectiveSeverity: 'critical' }),
    work(4005, { status: 'submitted', state: 'due_soon', shift: 15 }),
    work(4006, { status: 'submitted', state: 'overdue', shift: 20 }),
    work(4007, { status: 'submitted', owners: [L], state: 'overdue_follow_up', shift: 25, effectiveSeverity: 'critical' }),
    work(4008, { status: 'submitted', owners: [QA_LEAD_TWO_ID], state: 'overdue_follow_up', shift: 30 }),
    work(4009, { status: 'assigned_ops', owners: [A], opsUserId: A, state: 'due_soon', shift: 35 }),
    work(4010, { status: 'assigned_ops', owners: [B], opsUserId: B, state: 'overdue_follow_up', shift: 40, effectiveSeverity: 'critical' }),
    work(4011, { status: 'coaching_delivered', opsUserId: A, state: 'overdue_follow_up', shift: 45 }),
    work(4012, { status: 'coaching_delivered', opsUserId: B, state: 'on_track', shift: 50 }),
    work(4013, { status: 'submitted', programCode: OTHER_PROGRAM_CODE, state: 'overdue_follow_up', shift: 55, effectiveSeverity: 'critical' }),
    work(4014, { status: 'assigned_ops', programCode: OTHER_PROGRAM_CODE, owners: [NOVA_OPS_ID], opsUserId: NOVA_OPS_ID, state: 'overdue', shift: 60 }),
    // A soft-deleted draft of qas: its withdrawn attempt is closed.
    work(4015, {
      status: 'draft',
      attempts: [rptAttempt({ n: 40151, stageType: 'qas_submission', owners: [Q], ...windowFor('due_soon'), closedAtIso: at(-30), closureKind: 'withdrawn' })],
      deleted: { atIso: at(-30), byUserId: USERS.admin.id, reason: 'Duplicate draft entered by mistake.' },
    }),
    work(4016, { status: 'closed', attempts: [], effectiveSeverity: 'critical' }),
    work(4017, { status: 'draft', owners: [Q], state: 'on_track', shift: 65 }),
    work(4018, { status: 'draft', owners: [Q2], state: 'on_track', shift: -50, qasUserId: Q2 }),
  ];
  const recurrenceCases = [
    recurrenceCaseRecord({ id: `RC-${testUlid(4501)}`, status: 'open', requiredActionKey: 'targeted_coaching' }),
    recurrenceCaseRecord({ id: `RC-${testUlid(4502)}`, status: 'action_logged', requiredActionKey: 'targeted_coaching' }),
    recurrenceCaseRecord({ id: `RC-${testUlid(4503)}`, status: 'routed', requiredActionKey: 'formal_retraining', routings: [routingEntry(1, 1)] }),
    recurrenceCaseRecord({ id: `RC-${testUlid(4504)}`, status: 'resolved', requiredActionKey: 'formal_retraining', routings: [routingEntry(1, 2)] }),
    recurrenceCaseRecord({ id: `RC-${testUlid(4505)}`, status: 'adjusted_below_threshold', requiredActionKey: 'targeted_coaching' }),
    recurrenceCaseRecord({
      id: `RC-${testUlid(4506)}`,
      programCode: OTHER_PROGRAM_CODE,
      identityKey: `${OTHER_PROGRAM_CODE}|CN-X|RF-04`,
      status: 'routed',
      requiredActionKey: 'escalation_corrective',
      routings: [routingEntry(1, 3)],
    }),
    // Open again in episode 2 after a routing in episode 1: active, visible to leads, not routed now.
    recurrenceCaseRecord({ id: `RC-${testUlid(4507)}`, status: 'open', episode: 2, requiredActionKey: 'immediate_leadership', routings: [routingEntry(1, 4)] }),
  ];
  return { evaluations, recurrenceCases };
}

const CASE = Object.freeze({
  open: `RC-${testUlid(4501)}`,
  actionLogged: `RC-${testUlid(4502)}`,
  routed: `RC-${testUlid(4503)}`,
  resolved: `RC-${testUlid(4504)}`,
  adjusted: `RC-${testUlid(4505)}`,
  novaRouted: `RC-${testUlid(4506)}`,
  reopened: `RC-${testUlid(4507)}`,
});

/** The open attempts of each evaluation in the work world and the live state it was built for. */
const BUILT_STATES = Object.freeze({
  'EV-4001': 'due_soon',
  'EV-4002': 'overdue',
  'EV-4003': 'overdue',
  'EV-4004': 'overdue_follow_up',
  'EV-4005': 'due_soon',
  'EV-4006': 'overdue',
  'EV-4007': 'overdue_follow_up',
  'EV-4008': 'overdue_follow_up',
  'EV-4009': 'due_soon',
  'EV-4010': 'overdue_follow_up',
  'EV-4011': 'overdue_follow_up',
  'EV-4012': 'on_track',
  'EV-4013': 'overdue_follow_up',
  'EV-4014': 'overdue',
  'EV-4017': 'on_track',
  'EV-4018': 'on_track',
});

// ---------------------------------------------------------------------------
// The Data issue world: statuses that require an open attempt, without one or with two.

function dataIssueWorld() {
  return [
    work(4201, { status: 'submitted', attempts: [] }),
    work(4202, {
      status: 'submitted',
      attempts: [rptAttempt({ n: 42021, stageType: 'qa_lead_review', ...windowFor('on_track'), closedAtIso: at(-10) })],
    }),
    work(4203, {
      status: 'submitted',
      attempts: [
        rptAttempt({ n: 42031, stageType: 'qa_lead_review', ...windowFor('due_soon', 70) }),
        rptAttempt({ n: 42032, stageType: 'qa_lead_review', attemptNumber: 2, ...windowFor('on_track', 75) }),
      ],
    }),
    work(4204, { status: 'coaching_delivered', opsUserId: USERS.opsA.id, attempts: [] }),
    work(4205, { status: 'submitted', state: 'on_track', shift: 80 }),
  ];
}

// ---------------------------------------------------------------------------
// The coaching rounds world for queue.my_coaching.

function coachingRoundsWorld() {
  const A = USERS.opsA.id;
  const B = USERS.opsB.id;
  const returned = (n, endedAtIso) => coachingHistoryEntry(coachingResponseEntry(n, { submittedByUserId: A, submittedAtIso: '2026-09-24T15:00:00.000Z' }), 'returned_to_operations', endedAtIso);
  const reopened = (n, endedAtIso) => coachingHistoryEntry(coachingResponseEntry(n, { submittedByUserId: A, submittedAtIso: '2026-09-27T15:00:00.000Z' }), 'administrative_reopening', endedAtIso);
  return [
    // Assigned, never returned: New.
    work(4101, { status: 'assigned_ops', owners: [A], opsUserId: A }),
    // Assigned on 09-22, returned on 09-25: Returned to me.
    work(4102, { status: 'assigned_ops', owners: [A], opsUserId: A, coachingHistory: [returned(41021, '2026-09-25T15:00:00.000Z')] }),
    // Returned on 09-25, reopened on 09-28, assigned again on 10-01: New again.
    work(4103, {
      status: 'assigned_ops',
      owners: [A],
      opsUserId: A,
      coachingHistory: [returned(41031, '2026-09-25T15:00:00.000Z'), reopened(41032, '2026-09-28T15:00:00.000Z')],
      reviewDecisions: [assignment(41033, A, '2026-09-22T14:00:00.000Z'), assignment(41034, A, '2026-10-01T14:00:00.000Z')],
    }),
    // Returned to opsB, not to opsA.
    work(4104, { status: 'assigned_ops', owners: [B], opsUserId: B, coachingHistory: [returned(41041, '2026-09-25T15:00:00.000Z')] }),
  ];
}

// ---------------------------------------------------------------------------
// Reading results

function compute(snapshot, actorKey, keys, { now = AS_OF_ISO, ...rest } = {}) {
  return computeAt({ metrics: keys.map((key) => ({ key, params: {} })), ...rest }, snapshot, actorOf(actorKey), { now });
}

function figure(snapshot, actorKey, key, opts) {
  return compute(snapshot, actorKey, [key], opts).values[0];
}

/** The group counts of a split figure (see the contract above). */
function groupsOf(value) {
  return value.split;
}

/** The sorted IDs of the drill rows behind a work count, or behind one of its groups. */
function drillIds(snapshot, actorKey, key, { group, now = AS_OF_ISO } = {}) {
  const target = { key, params: {}, part: 'population', ...(group !== undefined ? { group } : {}) };
  return idsOf(drillAt(target, snapshot, actorOf(actorKey), { now }));
}

const sorted = (ids) => [...ids].sort();

function worldSnapshot(extra = {}) {
  const world = workWorld();
  return snapshotOf({ evaluations: [...world.evaluations, ...(extra.evaluations ?? [])], recurrenceCases: world.recurrenceCases });
}

// ---------------------------------------------------------------------------

describe('the fixtures', () => {
  it('places each open attempt of the work world in the live state it was built for at AS_OF_ISO', () => {
    for (const evaluation of workWorld().evaluations) {
      const open = evaluation.slaAttempts.filter((a) => a.closedAtIso === null);
      if (BUILT_STATES[evaluation.id] === undefined) {
        expect(open, evaluation.id).toEqual([]);
        continue;
      }
      expect(open, evaluation.id).toHaveLength(1);
      expect(attemptLiveState(open[0], AS_OF_ISO), evaluation.id).toBe(BUILT_STATES[evaluation.id]);
    }
  });
});

describe('work counts as of the evaluation instant', () => {
  // @spec RPT-WORK-001
  it('computes every work count for My Work and Insights at one asOfIso, the request instant truncated to the minute', () => {
    const snapshot = worldSnapshot();
    const result = compute(snapshot, 'admin', WORK_COUNT_KEYS, { now: '2026-10-05T14:00:42.517Z' });
    expect(result.asOfIso).toBe(AS_OF_ISO);
    expect(result.values).toHaveLength(WORK_COUNT_KEYS.length);
    result.values.forEach((value, i) => {
      expect(value.error, WORK_COUNT_KEYS[i]).toBeUndefined();
      expect(value.key).toBe(WORK_COUNT_KEYS[i]);
      expect(value.unit).toBe('count');
      expect(Number.isInteger(value.value) && value.value >= 0, value.key).toBe(true);
      expect(value.asOfIso).toBe(AS_OF_ISO);
      expect(value.drill.parts).toEqual(['population']);
    });
  });

  // @spec RPT-WORK-001, RPT-WORK-010, RPT-WORK-011
  it('reads every live state at the evaluation instant, so the same records give other counts later', () => {
    const snapshot = worldSnapshot();
    // EV-4005 (review, due soon) passes its deadline 135 minutes after AS_OF_ISO; EV-4012 (verification) turns due soon at +110.
    const later = at(140);
    expect(drillIds(snapshot, 'qaLead', 'queue.due_soon')).toEqual(['EV-4005']);
    expect(drillIds(snapshot, 'qaLead', 'queue.due_soon', { now: later })).toEqual(['EV-4012']);
    expect(figure(snapshot, 'qaLead', 'queue.overdue', { now: later }).value).toBe(4);
    expect(drillIds(snapshot, 'qaLead', 'queue.overdue', { now: later })).toEqual(sorted(['EV-4005', 'EV-4006', 'EV-4007', 'EV-4011']));
    expect(figure(snapshot, 'qaLead', 'queue.due_soon', { now: later }).asOfIso).toBe(later);
  });

  // @spec RPT-WORK-029
  it('returns comparison null on every work count, for every role, even when the request names a period', () => {
    const snapshot = worldSnapshot();
    for (const actorKey of ACTOR_KEYS) {
      for (const extra of [{}, { preset: 'last_30_days' }, { preset: 'previous_week' }]) {
        const result = compute(snapshot, actorKey, WORK_COUNT_KEYS, extra);
        result.values.forEach((value, i) => expect(value.comparison, `${actorKey} ${WORK_COUNT_KEYS[i]} ${JSON.stringify(extra)}`).toBeNull());
      }
    }
  });
});

describe('the QAS counts', () => {
  // @spec RPT-WORK-003
  it('counts queue.my_drafts as the live drafts whose assignedQasUserId is the actor', () => {
    const snapshot = worldSnapshot();
    expect(figure(snapshot, 'qas', 'queue.my_drafts').value).toBe(3);
    expect(drillIds(snapshot, 'qas', 'queue.my_drafts')).toEqual(sorted(['EV-4001', 'EV-4002', 'EV-4017']));
    // EV-4003 was authored by qas but is assigned to qasOther; EV-4015 is soft-deleted.
    expect(drillIds(snapshot, 'qasOther', 'queue.my_drafts')).toEqual(sorted(['EV-4003', 'EV-4018']));
    expect(figure(snapshot, 'qaLead', 'queue.my_drafts').value).toBe(0);
  });

  // @spec RPT-WORK-004
  it('counts queue.my_returned as the returned evaluations whose assignedQasUserId is the actor', () => {
    const snapshot = worldSnapshot();
    expect(drillIds(snapshot, 'qas', 'queue.my_returned')).toEqual(['EV-4004']);
    expect(figure(snapshot, 'qas', 'queue.my_returned').value).toBe(1);
    expect(figure(snapshot, 'qasOther', 'queue.my_returned').value).toBe(0);
  });
});

describe('the review and verification queues', () => {
  // @spec RPT-WORK-005, RPT-WORK-021
  it('counts queue.awaiting_review as the submitted evaluations in scope, split by the live state of the open attempt', () => {
    const snapshot = worldSnapshot();
    const value = figure(snapshot, 'qaLead', 'queue.awaiting_review');
    expect(value.value).toBe(4);
    expect(drillIds(snapshot, 'qaLead', 'queue.awaiting_review')).toEqual(sorted(['EV-4005', 'EV-4006', 'EV-4007', 'EV-4008']));
    expect(groupsOf(value)).toEqual({ on_track: 0, due_soon: 1, overdue: 1, overdue_follow_up: 2, no_open_attempt: 0, multiple_open_attempts: 0 });
    expect(figure(snapshot, 'qaLeadNova', 'queue.awaiting_review').value).toBe(1);
    expect(drillIds(snapshot, 'admin', 'queue.awaiting_review')).toEqual(sorted(['EV-4005', 'EV-4006', 'EV-4007', 'EV-4008', 'EV-4013']));
  });

  // @spec RPT-WORK-006, RPT-WORK-021
  it('counts queue.awaiting_verification as the coaching_delivered evaluations in scope, split by live state', () => {
    const snapshot = worldSnapshot();
    const value = figure(snapshot, 'qaLead', 'queue.awaiting_verification');
    expect(value.value).toBe(2);
    expect(drillIds(snapshot, 'qaLead', 'queue.awaiting_verification')).toEqual(sorted(['EV-4011', 'EV-4012']));
    expect(groupsOf(value)).toEqual({ on_track: 1, due_soon: 0, overdue: 0, overdue_follow_up: 1, no_open_attempt: 0, multiple_open_attempts: 0 });
  });

  // @spec RPT-WORK-021
  it('exports the live-state bucket keys in order: the four attemptLiveState keys, then the two Data issue buckets', () => {
    expect([...LIVE_STATE_BUCKETS]).toEqual(BUCKETS);
  });

  // @spec RPT-WORK-021, RPT-WORK-024, RPT-WORK-027
  it('drills each live-state group to exactly the evaluations whose open attempt is in that state at asOfIso', () => {
    const snapshot = worldSnapshot();
    expect(drillIds(snapshot, 'qaLead', 'queue.awaiting_review', { group: 'due_soon' })).toEqual(['EV-4005']);
    expect(drillIds(snapshot, 'qaLead', 'queue.awaiting_review', { group: 'overdue' })).toEqual(['EV-4006']);
    expect(drillIds(snapshot, 'qaLead', 'queue.awaiting_review', { group: 'overdue_follow_up' })).toEqual(sorted(['EV-4007', 'EV-4008']));
    expect(drillIds(snapshot, 'qaLead', 'queue.awaiting_review', { group: 'on_track' })).toEqual([]);
    expect(drillIds(snapshot, 'qaLead', 'queue.awaiting_verification', { group: 'on_track' })).toEqual(['EV-4012']);
  });
});

describe('the Data issue buckets', () => {
  const snapshot = () => snapshotOf({ evaluations: dataIssueWorld() });

  // @spec RPT-WORK-022, RPT-WORK-024
  it('places a submitted or coaching_delivered evaluation with no open attempt in no_open_attempt, and drills to it', () => {
    const s = snapshot();
    expect(groupsOf(figure(s, 'qaLead', 'queue.awaiting_review')).no_open_attempt).toBe(2);
    expect(drillIds(s, 'qaLead', 'queue.awaiting_review', { group: 'no_open_attempt' })).toEqual(sorted(['EV-4201', 'EV-4202']));
    expect(groupsOf(figure(s, 'qaLead', 'queue.awaiting_verification')).no_open_attempt).toBe(1);
    expect(drillIds(s, 'qaLead', 'queue.awaiting_verification', { group: 'no_open_attempt' })).toEqual(['EV-4204']);
  });

  // @spec RPT-WORK-023, RPT-WORK-024
  it('places an evaluation with two open attempts in multiple_open_attempts only, never in a live-state bucket', () => {
    const s = snapshot();
    const value = figure(s, 'qaLead', 'queue.awaiting_review');
    expect(value.value).toBe(4);
    expect(groupsOf(value)).toEqual({ on_track: 1, due_soon: 0, overdue: 0, overdue_follow_up: 0, no_open_attempt: 2, multiple_open_attempts: 1 });
    expect(drillIds(s, 'qaLead', 'queue.awaiting_review', { group: 'multiple_open_attempts' })).toEqual(['EV-4203']);
    expect(drillIds(s, 'qaLead', 'queue.awaiting_review', { group: 'on_track' })).toEqual(['EV-4205']);
  });
});

describe('queue.due_soon and queue.overdue by role', () => {
  const cases = [
    // [actor, due_soon, overdue]
    ['qas', ['EV-4001'], ['EV-4002', 'EV-4004']],
    ['qasOther', [], ['EV-4003']],
    ['qaLead', ['EV-4005'], ['EV-4006', 'EV-4007', 'EV-4011']],
    ['qaLeadNova', [], ['EV-4013']],
    ['opsA', ['EV-4009'], []],
    ['opsB', [], ['EV-4010']],
    ['opsLead', ['EV-4009'], ['EV-4010']],
    ['director', [], ['EV-4007', 'EV-4008', 'EV-4011']],
    ['admin', ['EV-4001', 'EV-4005', 'EV-4009'], ['EV-4002', 'EV-4003', 'EV-4004', 'EV-4006', 'EV-4007', 'EV-4008', 'EV-4010', 'EV-4011', 'EV-4013', 'EV-4014']],
  ];

  // @spec RPT-WORK-010, RPT-WORK-011, RPT-WORK-012
  it('counts for a QAS only the qas_submission and qas_rework attempts the actor owns', () => {
    const snapshot = worldSnapshot();
    for (const [actorKey, dueSoon, overdue] of cases.filter(([k]) => k === 'qas' || k === 'qasOther')) {
      expect(drillIds(snapshot, actorKey, 'queue.due_soon'), actorKey).toEqual(sorted(dueSoon));
      expect(drillIds(snapshot, actorKey, 'queue.overdue'), actorKey).toEqual(sorted(overdue));
      expect(figure(snapshot, actorKey, 'queue.overdue').value).toBe(overdue.length);
    }
  });

  // @spec RPT-WORK-010, RPT-WORK-011, RPT-WORK-013
  it('counts for a QA Lead only qa_lead_review and qa_lead_verification attempts in the program pool or owned by the actor', () => {
    const snapshot = worldSnapshot();
    // EV-4008 is owned by another QA Lead; EV-4013 is outside the actor's programs; QAS and Operations stages never count.
    for (const [actorKey, dueSoon, overdue] of cases.filter(([k]) => k === 'qaLead' || k === 'qaLeadNova')) {
      expect(drillIds(snapshot, actorKey, 'queue.due_soon'), actorKey).toEqual(sorted(dueSoon));
      expect(drillIds(snapshot, actorKey, 'queue.overdue'), actorKey).toEqual(sorted(overdue));
      expect(figure(snapshot, actorKey, 'queue.due_soon').value).toBe(dueSoon.length);
    }
  });

  // @spec RPT-WORK-010, RPT-WORK-011, RPT-WORK-014
  it('counts for Operational Personnel only the ops_coaching attempts the actor owns', () => {
    const snapshot = worldSnapshot();
    for (const [actorKey, dueSoon, overdue] of cases.filter(([k]) => k === 'opsA' || k === 'opsB')) {
      expect(drillIds(snapshot, actorKey, 'queue.due_soon'), actorKey).toEqual(sorted(dueSoon));
      expect(drillIds(snapshot, actorKey, 'queue.overdue'), actorKey).toEqual(sorted(overdue));
    }
  });

  // @spec RPT-WORK-010, RPT-WORK-011, RPT-WORK-015
  it('counts for an Operational Lead only the ops_coaching attempts in the actor scope', () => {
    const snapshot = worldSnapshot();
    const [, dueSoon, overdue] = cases.find(([k]) => k === 'opsLead');
    expect(drillIds(snapshot, 'opsLead', 'queue.due_soon')).toEqual(sorted(dueSoon));
    // EV-4014 (NOVA) is out of scope; the overdue reviews and drafts are not Operations stages.
    expect(drillIds(snapshot, 'opsLead', 'queue.overdue')).toEqual(sorted(overdue));
  });

  // @spec RPT-WORK-016
  it('counts for a Program Director only QA Lead stage attempts in scope at overdue_follow_up, so due_soon is zero', () => {
    const snapshot = worldSnapshot();
    const [, , overdue] = cases.find(([k]) => k === 'director');
    // EV-4006 is overdue but not yet at follow-up; EV-4010 is an Operations stage at follow-up; EV-4013 is out of scope.
    expect(drillIds(snapshot, 'director', 'queue.overdue')).toEqual(sorted(overdue));
    expect(figure(snapshot, 'director', 'queue.overdue').value).toBe(3);
    for (let minutes = -4320; minutes <= 2880; minutes += 60) {
      expect(figure(snapshot, 'director', 'queue.due_soon', { now: at(minutes) }).value, at(minutes)).toBe(0);
    }
  });

  // @spec RPT-WORK-017
  it('counts for an Administrator the attempts of every stage in every program', () => {
    const snapshot = worldSnapshot();
    const [, dueSoon, overdue] = cases.find(([k]) => k === 'admin');
    expect(drillIds(snapshot, 'admin', 'queue.due_soon')).toEqual(sorted(dueSoon));
    expect(drillIds(snapshot, 'admin', 'queue.overdue')).toEqual(sorted(overdue));
    expect(figure(snapshot, 'admin', 'queue.overdue').value).toBe(overdue.length);
  });
});

describe('the Operations counts', () => {
  // @spec RPT-WORK-007
  it('counts queue.my_coaching as the assigned_ops evaluations whose assignedOpsUserId is the actor', () => {
    const snapshot = worldSnapshot();
    expect(drillIds(snapshot, 'opsA', 'queue.my_coaching')).toEqual(['EV-4009']);
    expect(drillIds(snapshot, 'opsB', 'queue.my_coaching')).toEqual(['EV-4010']);
    // EV-4011 is coaching_delivered with opsA as assignee: no longer coaching work.
    expect(figure(snapshot, 'opsA', 'queue.my_coaching').value).toBe(1);
  });

  // @spec RPT-WORK-008
  it('splits queue.my_coaching into New and Returned to me by coaching returns since the latest assignment', () => {
    const snapshot = snapshotOf({ evaluations: coachingRoundsWorld() });
    const value = figure(snapshot, 'opsA', 'queue.my_coaching');
    expect(value.value).toBe(3);
    expect(groupsOf(value)).toEqual({ new: 2, returned_to_me: 1 });
    expect(drillIds(snapshot, 'opsA', 'queue.my_coaching', { group: 'new' })).toEqual(sorted(['EV-4101', 'EV-4103']));
    expect(drillIds(snapshot, 'opsA', 'queue.my_coaching', { group: 'returned_to_me' })).toEqual(['EV-4102']);
    expect(groupsOf(figure(snapshot, 'opsB', 'queue.my_coaching'))).toEqual({ new: 0, returned_to_me: 1 });
  });

  // @spec RPT-WORK-008
  it('puts a record returned at the same instant as its latest assignment in Returned to me', () => {
    const A = USERS.opsA.id;
    const at = '2026-09-25T15:00:00.000Z';
    const returned = coachingHistoryEntry(coachingResponseEntry(41051, { submittedByUserId: A, submittedAtIso: at }), 'returned_to_operations', at);
    const tied = work(4105, { status: 'assigned_ops', owners: [A], opsUserId: A, coachingHistory: [returned], reviewDecisions: [assignment(41052, A, at)] });
    expect(groupsOf(figure(snapshotOf({ evaluations: [tied] }), 'opsA', 'queue.my_coaching'))).toEqual({ new: 0, returned_to_me: 1 });
  });

  // @spec RPT-WORK-009
  it('counts queue.open_operations as the assigned_ops evaluations in scope, leaving out coaching delivered and waiting on the QA Lead', () => {
    const snapshot = worldSnapshot();
    // EV-4011 and EV-4012 are coaching_delivered: they wait on the QA Lead's verification, not on Operations.
    expect(drillIds(snapshot, 'opsLead', 'queue.open_operations')).toEqual(sorted(['EV-4009', 'EV-4010']));
    expect(figure(snapshot, 'opsLead', 'queue.open_operations').value).toBe(2);
    expect(drillIds(snapshot, 'admin', 'queue.open_operations')).toEqual(sorted(['EV-4009', 'EV-4010', 'EV-4014']));
  });
});

describe('queue.critical_open', () => {
  // @spec RPT-WORK-018
  it('counts the evaluations in scope that are neither draft nor closed and whose stored effectiveSeverity is critical', () => {
    const snapshot = worldSnapshot();
    // EV-4004 returned, EV-4007 submitted, EV-4010 assigned_ops; EV-4016 is closed; EV-4013 is NOVA.
    expect(drillIds(snapshot, 'qaLead', 'queue.critical_open')).toEqual(sorted(['EV-4004', 'EV-4007', 'EV-4010']));
    expect(figure(snapshot, 'qaLead', 'queue.critical_open').value).toBe(3);
    expect(drillIds(snapshot, 'admin', 'queue.critical_open')).toEqual(sorted(['EV-4004', 'EV-4007', 'EV-4010', 'EV-4013']));
  });

  // @spec RPT-WORK-018
  it('leaves out a draft even when it carries critical, and a coaching_delivered critical evaluation counts', () => {
    const evaluations = [
      work(4301, { status: 'draft', owners: [USERS.qas.id], effectiveSeverity: 'critical' }),
      work(4302, { status: 'coaching_delivered', opsUserId: USERS.opsA.id, effectiveSeverity: 'critical' }),
      work(4303, { status: 'closed', attempts: [], effectiveSeverity: 'critical' }),
      work(4304, { status: 'submitted', effectiveSeverity: 'high' }),
    ];
    const snapshot = snapshotOf({ evaluations });
    expect(drillIds(snapshot, 'admin', 'queue.critical_open')).toEqual(['EV-4302']);
  });

  // @spec RPT-WORK-018
  it('reads the current record: a Critical Failure selected in a returned working copy changes nothing until resubmission', () => {
    // The working copy carries a selected Critical Failure, while the stored effectiveSeverity (set at submit) is high.
    const latest = rptVersion(1, { effectiveSeverity: 'high', scoreClassification: 'high' });
    const workingContent = { ...structuredClone(latest.content), flags: { 'CF-01': { evidenceTimestamp: '02:10', comment: 'Disclosed the wrong record.', commentSnippet: null, kind: 'critical_failure', severity: 'critical', nameSnapshot: 'Privacy breach' } } };
    const evaluations = [
      rptEvaluation({ id: 'EV-4311', status: 'returned', versions: [latest], workingContent, effectiveSeverity: 'high', slaAttempts: [rptAttempt({ n: 43111, stageType: 'qas_rework', owners: [USERS.qas.id] })] }),
    ];
    const snapshot = snapshotOf({ evaluations });
    expect(figure(snapshot, 'qas', 'queue.critical_open').value).toBe(0);
    expect(figure(snapshot, 'qaLead', 'queue.critical_open').value).toBe(0);
  });
});

describe('the recurrence counts', () => {
  // @spec RPT-WORK-019
  it('counts queue.recurrence_active as the visible active cases grouped by requiredActionKey, drilling to those cases', () => {
    const snapshot = worldSnapshot();
    const value = figure(snapshot, 'qaLead', 'queue.recurrence_active');
    expect(value.value).toBe(4);
    const groups = groupsOf(value);
    expect(groups.targeted_coaching).toBe(2);
    expect(groups.formal_retraining).toBe(1);
    expect(groups.immediate_leadership).toBe(1);
    expect(groups.escalation_corrective ?? 0).toBe(0);
    expect(drillIds(snapshot, 'qaLead', 'queue.recurrence_active')).toEqual(sorted([CASE.open, CASE.actionLogged, CASE.routed, CASE.reopened]));
    expect(drillIds(snapshot, 'qaLead', 'queue.recurrence_active', { group: 'targeted_coaching' })).toEqual(sorted([CASE.open, CASE.actionLogged]));
    expect(drillIds(snapshot, 'admin', 'queue.recurrence_active')).toEqual(sorted([CASE.open, CASE.actionLogged, CASE.routed, CASE.reopened, CASE.novaRouted]));
    // An Operational Lead sees only cases routed in some episode.
    expect(drillIds(snapshot, 'opsLead', 'queue.recurrence_active')).toEqual(sorted([CASE.routed, CASE.reopened]));
  });

  // @spec RPT-WORK-020
  it('counts queue.recurrence_routed as the visible cases in status routed, drilling to those cases', () => {
    const snapshot = worldSnapshot();
    for (const actorKey of ['qaLead', 'opsLead', 'director']) {
      expect(drillIds(snapshot, actorKey, 'queue.recurrence_routed'), actorKey).toEqual([CASE.routed]);
      expect(figure(snapshot, actorKey, 'queue.recurrence_routed').value).toBe(1);
    }
    expect(drillIds(snapshot, 'admin', 'queue.recurrence_routed')).toEqual(sorted([CASE.routed, CASE.novaRouted]));
  });
});

describe('drill rows reproduce every work count', () => {
  // @spec RPT-WORK-027
  it('returns, for every work count and role, population drill rows whose number and IDs reproduce the figure', () => {
    const world = workWorld();
    const snapshot = snapshotOf({ evaluations: [...world.evaluations, ...coachingRoundsWorld()], recurrenceCases: world.recurrenceCases });
    for (const actorKey of ACTOR_KEYS) {
      const result = compute(snapshot, actorKey, WORK_COUNT_KEYS);
      result.values.forEach((value, i) => {
        const ids = drillIds(snapshot, actorKey, WORK_COUNT_KEYS[i], { now: result.asOfIso });
        expect(ids.length, `${actorKey} ${WORK_COUNT_KEYS[i]}`).toBe(value.value);
        expect(new Set(ids).size).toBe(ids.length);
        const groups = value.split ?? null;
        if (groups) {
          for (const [group, count] of Object.entries(groups)) {
            expect(drillIds(snapshot, actorKey, WORK_COUNT_KEYS[i], { group, now: result.asOfIso }).length, `${actorKey} ${WORK_COUNT_KEYS[i]} ${group}`).toBe(count);
          }
        }
      });
    }
  });
});

describe('the live-state split invariant', () => {
  // @spec RPT-WORK-025, RPT-WORK-026
  it('makes the buckets of every live-state split sum to the total, with disjoint drill rows matching attemptLiveState, at every instant and role', () => {
    const world = workWorld();
    const evaluations = [...world.evaluations, ...dataIssueWorld(), ...coachingRoundsWorld()];
    const snapshot = snapshotOf({ evaluations, recurrenceCases: world.recurrenceCases });
    const byId = new Map(evaluations.map((e) => [e.id, e]));
    for (let minutes = -4320; minutes <= 2880; minutes += 60) {
      const now = at(minutes);
      for (const actorKey of ['qaLead', 'qaLeadNova', 'opsLead', 'director', 'admin']) {
        for (const key of LIVE_STATE_SPLIT_KEYS) {
          const value = figure(snapshot, actorKey, key, { now });
          const groups = groupsOf(value);
          const label = `${actorKey} ${key} at ${now}`;
          expect(Object.keys(groups).sort(), label).toEqual([...BUCKETS].sort());
          expect(Object.values(groups).reduce((sum, n) => sum + n, 0), label).toBe(value.value);

          const all = drillIds(snapshot, actorKey, key, { now });
          const seen = [];
          for (const bucket of BUCKETS) {
            const ids = drillIds(snapshot, actorKey, key, { group: bucket, now });
            expect(ids.length, `${label} ${bucket}`).toBe(groups[bucket]);
            for (const id of ids) {
              const open = byId.get(id).slaAttempts.filter((a) => a.closedAtIso === null);
              const expected = open.length === 0 ? 'no_open_attempt' : open.length > 1 ? 'multiple_open_attempts' : attemptLiveState(open[0], now);
              expect(expected, `${label} ${id}`).toBe(bucket);
            }
            seen.push(...ids);
          }
          expect(sorted(seen), label).toEqual(all);
        }
      }
    }
  });
});

describe('nextChangeAtIso of the work counts', () => {
  const nextChange = (snapshot, actorKey, keys) => compute(snapshot, actorKey, keys).nextChangeAtIso;

  // @spec RPT-WORK-030
  it('is null for counts no live state changes (a QAS asking for queue.my_drafts and queue.my_returned)', () => {
    expect(nextChange(worldSnapshot(), 'qas', ['queue.my_drafts', 'queue.my_returned'])).toBeNull();
    expect(nextChange(worldSnapshot(), 'opsB', ['queue.my_coaching'])).toBeNull();
  });

  // @spec RPT-WORK-030
  it('is the earliest boundary of the actor own QAS attempts at which queue.due_soon or queue.overdue changes', () => {
    // EV-4001 (due soon) passes its deadline at +120; EV-4017 turns due soon at +125. EV-4018 (qasOther, +10) and the QA Lead stages do not count.
    expect(nextChange(worldSnapshot(), 'qas', ['queue.due_soon', 'queue.overdue'])).toBe(at(120));
  });

  // @spec RPT-WORK-030
  it('ignores the follow-up instant when crossing it changes no requested count, and is then null', () => {
    const snapshot = snapshotOf({ evaluations: [work(4401, { status: 'draft', owners: [USERS.qas.id], state: 'overdue' })] });
    expect(nextChange(snapshot, 'qas', ['queue.due_soon', 'queue.overdue'])).toBeNull();
  });

  // @spec RPT-WORK-030
  it('is the earliest follow-up instant of a QA Lead stage in scope for a Program Director, ignoring Due Soon and deadline instants', () => {
    // EV-4006 reaches follow-up at +1220; EV-4005 and EV-4012 have earlier Due Soon and deadline instants and later follow-ups.
    expect(nextChange(worldSnapshot(), 'director', ['queue.overdue'])).toBe(at(1220));
  });

  // @spec RPT-WORK-030
  it('for a QA Lead is the next deadline of a QA Lead stage for queue.overdue, and the next live-state change for a split', () => {
    const snapshot = worldSnapshot();
    // queue.overdue: EV-4005 passes its deadline at +135 (EV-4012's Due Soon at +110 changes no overdue count).
    expect(nextChange(snapshot, 'qaLead', ['queue.overdue'])).toBe(at(135));
    // queue.awaiting_verification by live state: EV-4012 turns due soon at +110.
    expect(nextChange(snapshot, 'qaLead', ['queue.awaiting_verification'])).toBe(at(110));
    expect(nextChange(snapshot, 'qaLead', ['queue.awaiting_review', 'queue.awaiting_verification', 'queue.overdue'])).toBe(at(110));
  });

  // @spec RPT-WORK-030
  it('is null when every attempt behind the requested counts is already at follow-up', () => {
    expect(nextChange(worldSnapshot(), 'opsB', ['queue.due_soon', 'queue.overdue'])).toBeNull();
  });
});

describe('the Roles column of the work-count table', () => {
  /** The reporting design's work-count table, Roles column. */
  const EVERY_ROLE = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
  const DESIGN_ROLES = Object.freeze({
    'queue.my_drafts': ['qas'],
    'queue.my_returned': ['qas'],
    'queue.awaiting_review': ['qa_lead', 'administrator'],
    'queue.awaiting_verification': ['qa_lead', 'administrator'],
    'queue.my_coaching': ['ops_personnel'],
    'queue.open_operations': ['ops_lead', 'administrator'],
    'queue.due_soon': EVERY_ROLE,
    'queue.overdue': EVERY_ROLE,
    'queue.critical_open': ['qa_lead', 'program_director', 'administrator'],
    'queue.recurrence_active': ['qa_lead', 'administrator'],
    'queue.recurrence_routed': ['ops_lead', 'program_director', 'administrator'],
  });

  // @spec RPT-WORK-002
  it('gives each work count exactly the catalog roles the design lists for it', () => {
    expect(Object.keys(METRICS).filter((key) => key.startsWith('queue.')).sort()).toEqual(Object.keys(DESIGN_ROLES).sort());
    for (const [key, roles] of Object.entries(DESIGN_ROLES)) expect([...METRICS[key].roles].sort(), key).toEqual([...roles].sort());
  });
});

describe("work counts from the reader's projection", () => {
  // The rpt component's snapshot wiring: IAM's real projection of each evaluation for the reader.
  const projected = (snapshot) => ({ ...snapshot, project: (actor, collection, record) => project(collection, record, actor, {}) });
  const MRN_WORKING = 'TST-4321-0001';
  const MRN_LATEST = 'TST-4321-0002';

  /** A returned evaluation whose rework save moved the working copy to CN_A while its latest version names CN_B. */
  function returnedWorld() {
    const latest = rptVersion(1, { content: rptContent({ careNavigatorId: CN_B, mrn: MRN_LATEST }), effectiveSeverity: 'critical', scoreClassification: 'critical' });
    const workingContent = { ...structuredClone(latest.content), careNavigatorId: CN_A, mrn: MRN_WORKING };
    const evaluation = rptEvaluation({ id: 'EV-4321', status: 'returned', versions: [latest], workingContent, slaAttempts: [rptAttempt({ n: 43211, stageType: 'qas_rework', owners: [USERS.qas.id] })] });
    return projected(snapshotOf({ evaluations: [evaluation] }));
  }

  const qFilter = (q) => decodeEvaluationFilter({ q }).filter;

  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('matches a returned evaluation on its latest version view for every reader except the assigned QAS', () => {
    const snapshot = returnedWorld();
    for (const key of ['qaLead', 'director', 'admin']) {
      const count = (filter) => valueOf('queue.critical_open', snapshot, actorOf(key), { filter }).value;
      expect(count(careNavigatorFilter(CN_B)), `${key} latest version Care Navigator`).toBe(1);
      expect(count(careNavigatorFilter(CN_A)), `${key} working copy Care Navigator`).toBe(0);
      expect(count(qFilter(MRN_LATEST)), `${key} latest version MRN`).toBe(1);
      expect(count(qFilter(MRN_WORKING)), `${key} working copy MRN`).toBe(0);
    }
  });

  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('matches a returned evaluation on the working copy for its assigned QAS', () => {
    const snapshot = returnedWorld();
    const count = (filter) => valueOf('queue.my_returned', snapshot, actorOf('qas'), { filter }).value;
    expect(count(careNavigatorFilter(CN_A))).toBe(1);
    expect(count(careNavigatorFilter(CN_B))).toBe(0);
    expect(count(qFilter(MRN_WORKING))).toBe(1);
    expect(count(qFilter(MRN_LATEST))).toBe(0);
  });
});

describe('drafts and the summary projection in work counts', () => {
  // A QA Lead reads a live draft only through the summary projection (EVAL Visibility); no QA Lead work count selects a
  // draft, so the projection's matching rule reaches lists, search, sorting, columns and exports, never a count.
  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('never counts a draft in any work count a QA Lead receives, whatever its stage state, severity or content', () => {
    const Q = USERS.qas.id;
    const extra = [
      work(4901, { status: 'draft', owners: [Q], state: 'overdue_follow_up', shift: 70, effectiveSeverity: 'critical' }),
      work(4902, { status: 'draft', owners: [Q], state: 'due_soon', shift: 75, effectiveSeverity: 'critical' }),
    ];
    const world = workWorld();
    const withDrafts = { ...world, evaluations: [...world.evaluations, ...extra] };
    const drafts = new Set(withDrafts.evaluations.filter((e) => e.status === 'draft').map((e) => e.id));
    expect(drafts.size).toBeGreaterThan(4);
    const withoutDrafts = { ...world, evaluations: withDrafts.evaluations.filter((e) => !drafts.has(e.id)) };
    const leadKeys = WORK_COUNT_KEYS.filter((key) => METRICS[key].roles.includes('qa_lead'));
    expect(leadKeys.length).toBeGreaterThan(3);
    for (const filter of [undefined, careNavigatorFilter(CN_A)]) {
      for (const key of leadKeys) {
        const counted = valueOf(key, snapshotOf(withDrafts), actorOf('qaLead'), { filter });
        const baseline = valueOf(key, snapshotOf(withoutDrafts), actorOf('qaLead'), { filter });
        expect(counted.value, `${key} with drafts`).toBe(baseline.value);
        expect(counted.split ?? null, `${key} split with drafts`).toEqual(baseline.split ?? null);
      }
    }
    for (const key of leadKeys.filter((k) => !k.startsWith('queue.recurrence'))) {
      const rows = drillIds(snapshotOf(withDrafts), 'qaLead', key);
      expect(rows.filter((id) => drafts.has(id)), `${key} drill rows`).toEqual([]);
    }
  });
});
