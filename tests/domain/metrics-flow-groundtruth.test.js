// Workflow status and transitions (the live workflow map figures) and
// ground-truth readiness in the shared reporting module (src/domain/metrics.js):
// flow.status_now, flow.transitions, groundtruth.evaluations,
// groundtruth.evidence_coverage, groundtruth.rated_share and
// groundtruth.critical_failure_examples.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Populations: Workflow transitions; Period basis; Metric Catalog: Work
// counts live-state splits, Workflow status and transitions with its
// transition table, Ground-truth readiness; Drill rows) and decision G22 of
// docs/research/slice3/decisions-3.md (metrics.js holds flow and ground truth).
//
// Contract the tests fix where the design leaves the shape open. Calls go
// through the adapters of tests/helpers/server/rpt-domain-fixtures.js
// (populationOf, valueOf, drillAt), whose header fixes the snapshot,
// computeMetrics and drillRows shapes. In addition:
//   - catalog params are named after the bracket in the catalog key:
//     flow.status_now[status] takes { status }, flow.transitions[from, to]
//     takes { from, to };
//   - a split figure carries `split: { <bucket>: count }` and its drill takes
//     the bucket as `group` (as in metrics-quality.test.js); buckets with a
//     zero count may be present or absent, so the tests compare the non-zero
//     buckets;
//   - transition rows (population rows and drill rows) carry `evaluationId`,
//     `from`, `to`, `atIso`, `byUserId` (who made the transition) and
//     `historyEntryId` (the `id` of the version, review decision, coaching
//     response, closure or administrative reopening that records it);
//   - evaluation drill rows of a quality figure carry `id` and
//     `countedVersionNumber` (the version "as validated");
//   - rubric result rows carry `evaluationId`, `rubricCode`, `nameSnapshot`,
//     `rating` and `evidenceTimestampPresent`;
//   - occurrence rows carry `flagCode` and `evaluationIds` (every
//     contributing evaluation ID);
//   - rate values are C3's choice and are not asserted; numerator and
//     denominator are.
//
// The evaluation instant is AS_OF_ISO (Monday 2026-10-05 10:00 in New York).
// Every evaluation is in program HAVEN (zone America/New_York) unless it
// names NOVA.
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { deriveOccurrences } from '../../src/domain/recurrence.js';

import {
  actorOf,
  closureEntry,
  CN_A,
  CN_B,
  coachingHistoryEntry,
  coachingResponseEntry,
  drillAt,
  OTHER_PROGRAM_CODE,
  populationOf,
  PROGRAM_CODE,
  reopeningEntry,
  resultEntry,
  reviewDecision,
  rptAttempt,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  USERS,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const admin = actorOf('admin');

/** The non-zero buckets of a split. */
function nonZero(split) {
  return Object.fromEntries(Object.entries(split ?? {}).filter(([, count]) => count !== 0));
}

function sum(split) {
  return Object.values(split ?? {}).reduce((total, count) => total + count, 0);
}

function sortedIds(rows) {
  return rows.map((row) => row.id ?? row.evaluationId).sort();
}

// ---------------------------------------------------------------------------
// flow.status_now: live evaluations by status, split by SLA live state

/** Attempt instants that put an open attempt in each live state at AS_OF_ISO (2026-10-05T14:00Z). */
const LIVE = Object.freeze({
  on_track: {},
  due_soon: { dueSoonAtIso: '2026-10-05T12:00:00.000Z', deadlineIso: '2026-10-06T14:00:00.000Z', followUpAtIso: '2026-10-07T14:00:00.000Z' },
  overdue: { dueSoonAtIso: '2026-10-02T14:00:00.000Z', deadlineIso: '2026-10-04T14:00:00.000Z', followUpAtIso: '2026-10-06T14:00:00.000Z' },
  overdue_follow_up: { dueSoonAtIso: '2026-10-01T14:00:00.000Z', deadlineIso: '2026-10-02T14:00:00.000Z', followUpAtIso: '2026-10-03T14:00:00.000Z' },
});

function attemptIn(n, stageType, liveState, owners = []) {
  return rptAttempt({ n, stageType, owners, ...LIVE[liveState] });
}

function statusWorld() {
  const QAS = USERS.qas.id;
  const A = USERS.opsA.id;
  const c = (n, opts = {}) => rptContent({ mrn: `TST-${n}-0001`, encounterLocal: '2026-09-28T10:30', ...opts });
  const draft = (id, n, { attempts = [], content = c(n), deleted = null } = {}) =>
    rptEvaluation({ id, status: 'draft', versions: [], submittedAtIso: null, workingContent: content, slaAttempts: attempts, deleted });
  const submittedVersion = (n) => [rptVersion(1, { content: c(n), createdAtIso: '2026-09-29T15:00:00.000Z' })];
  return [
    draft('EV-1501', 1501, { attempts: [attemptIn(1501, 'qas_submission', 'on_track', [QAS])] }),
    // No encounter date-time yet, so no attempt: not timed.
    draft('EV-1502', 1502, { content: c(1502, { encounterLocal: null }) }),
    draft('EV-1503', 1503, { attempts: [attemptIn(1503, 'qas_submission', 'due_soon', [QAS])] }),
    // An encounter date-time but no attempt: the EVAL invariant is broken.
    draft('EV-1513', 1513),
    // Soft-deleted: part of no live population.
    draft('EV-1512', 1512, {
      attempts: [attemptIn(1512, 'qas_submission', 'on_track', [QAS])],
      deleted: { atIso: '2026-10-02T15:00:00.000Z', byUserId: QAS, reason: 'Duplicate draft entered by mistake.' },
    }),
    rptEvaluation({
      id: 'EV-1504',
      status: 'submitted',
      versions: submittedVersion(1504),
      slaAttempts: [
        rptAttempt({ n: 15041, stageType: 'qas_submission', owners: [QAS], startedAtIso: '2026-09-28T15:00:00.000Z', closedAtIso: '2026-09-29T15:00:00.000Z' }),
        attemptIn(15042, 'qa_lead_review', 'overdue'),
      ],
    }),
    rptEvaluation({ id: 'EV-1505', status: 'submitted', versions: submittedVersion(1505), slaAttempts: [attemptIn(1505, 'qa_lead_review', 'overdue_follow_up')] }),
    rptEvaluation({ id: 'EV-1506', status: 'submitted', versions: submittedVersion(1506), slaAttempts: [] }),
    rptEvaluation({
      id: 'EV-1507',
      status: 'submitted',
      versions: submittedVersion(1507),
      slaAttempts: [attemptIn(15071, 'qa_lead_review', 'on_track'), attemptIn(15072, 'qa_lead_review', 'due_soon')],
    }),
    rptEvaluation({
      id: 'EV-1508',
      status: 'returned',
      versions: submittedVersion(1508),
      counted: false,
      validatedVersionNumber: null,
      reviewDecisions: [reviewDecision(1508, 'returned_for_rework', { decidedAtIso: '2026-09-30T14:00:00.000Z' })],
      slaAttempts: [attemptIn(1508, 'qas_rework', 'on_track', [QAS])],
    }),
    rptEvaluation({
      id: 'EV-1509',
      status: 'assigned_ops',
      versions: submittedVersion(1509),
      assignedOpsUserId: A,
      opsAssigneeUserIds: [A],
      reviewDecisions: [reviewDecision(1509, 'assigned_to_operations', { decidedAtIso: '2026-09-30T14:00:00.000Z', assignedOpsUserId: A })],
      slaAttempts: [attemptIn(1509, 'ops_coaching', 'due_soon', [A])],
    }),
    rptEvaluation({
      id: 'EV-1510',
      status: 'coaching_delivered',
      versions: submittedVersion(1510),
      assignedOpsUserId: A,
      opsAssigneeUserIds: [A],
      reviewDecisions: [reviewDecision(1510, 'assigned_to_operations', { decidedAtIso: '2026-09-30T14:00:00.000Z', assignedOpsUserId: A })],
      coachingResponse: coachingResponseEntry(1510, { submittedByUserId: A, submittedAtIso: '2026-10-01T15:00:00.000Z' }),
      slaAttempts: [attemptIn(1510, 'qa_lead_verification', 'on_track')],
    }),
    rptEvaluation({
      id: 'EV-1511',
      status: 'closed',
      versions: submittedVersion(1511),
      reviewDecisions: [reviewDecision(1511, 'not_escalated', { decidedAtIso: '2026-09-30T14:00:00.000Z' })],
      closure: closureEntry(1511, 'not_escalated', '2026-09-30T14:00:00.000Z'),
    }),
  ];
}

const STATUS_NOW_EXPECTED = Object.freeze({
  draft: { split: { on_track: ['EV-1501'], due_soon: ['EV-1503'], not_timed: ['EV-1502'], no_open_attempt: ['EV-1513'] } },
  submitted: { split: { overdue: ['EV-1504'], overdue_follow_up: ['EV-1505'], no_open_attempt: ['EV-1506'], multiple_open_attempts: ['EV-1507'] } },
  returned: { split: { on_track: ['EV-1508'] } },
  assigned_ops: { split: { due_soon: ['EV-1509'] } },
  coaching_delivered: { split: { on_track: ['EV-1510'] } },
});

describe('flow.status_now', () => {
  const snapshot = snapshotOf({ evaluations: statusWorld() });

  for (const [status, { split }] of Object.entries(STATUS_NOW_EXPECTED)) {
    // @spec RPT-FLOW-001
    it(`counts the live ${status} evaluations as of asOfIso, split by live state, with buckets summing to the total`, () => {
      const value = valueOf('flow.status_now', snapshot, admin, { params: { status } });
      const expectedIds = Object.values(split).flat().sort();
      expect(value.value).toBe(expectedIds.length);
      expect(nonZero(value.split)).toEqual(Object.fromEntries(Object.entries(split).map(([bucket, ids]) => [bucket, ids.length])));
      expect(sum(value.split)).toBe(value.value);
      expect(sortedIds(drillAt({ key: 'flow.status_now', params: { status }, part: 'population' }, snapshot, admin))).toEqual(expectedIds);
    });

    // @spec RPT-FLOW-001
    it(`drills each live-state bucket of the ${status} node to exactly its evaluations`, () => {
      for (const [bucket, ids] of Object.entries(split)) {
        const rows = drillAt({ key: 'flow.status_now', params: { status }, part: 'population', group: bucket }, snapshot, admin);
        expect(sortedIds(rows), bucket).toEqual([...ids].sort());
      }
    });
  }

  // @spec RPT-FLOW-001
  it('places a draft without an attempt and without an encounter date-time in not_timed, never in no_open_attempt', () => {
    const value = valueOf('flow.status_now', snapshot, admin, { params: { status: 'draft' } });
    expect(value.split.not_timed).toBe(1);
    const rows = drillAt({ key: 'flow.status_now', params: { status: 'draft' }, part: 'population', group: 'no_open_attempt' }, snapshot, admin);
    expect(sortedIds(rows)).toEqual(['EV-1513']);
  });

  // @spec RPT-FLOW-001
  it('leaves soft-deleted drafts and closed evaluations out of every status', () => {
    const all = Object.keys(STATUS_NOW_EXPECTED).flatMap((status) =>
      drillAt({ key: 'flow.status_now', params: { status }, part: 'population' }, snapshot, admin).map((row) => row.id ?? row.evaluationId),
    );
    expect(all).not.toContain('EV-1512');
    expect(all).not.toContain('EV-1511');
  });

  // @spec RPT-FLOW-001
  it('reads the live state at the evaluation instant, so a later instant moves evaluations between buckets', () => {
    const later = '2026-10-06T15:00:00.000Z';
    const value = valueOf('flow.status_now', snapshot, admin, { params: { status: 'draft' }, now: later });
    expect(nonZero(value.split)).toEqual({ due_soon: 1, overdue: 1, not_timed: 1, no_open_attempt: 1 });
    expect(value.value).toBe(4);
    const overdue = drillAt({ key: 'flow.status_now', params: { status: 'draft' }, part: 'population', group: 'overdue' }, snapshot, admin, { now: later });
    expect(sortedIds(overdue)).toEqual(['EV-1503']);
  });
});

// ---------------------------------------------------------------------------
// flow.transitions: one event per lifecycle transition, from the record's own history

const QAS_ID = USERS.qas.id;
const LEAD_ID = USERS.qaLead.id;
const ADMIN_ID = USERS.admin.id;
const OPS_A = USERS.opsA.id;

const tc = (n) => rptContent({ mrn: `TST-${n}-0001`, encounterLocal: '2026-09-18T10:30' });

/**
 * EV-1601 walks the whole lifecycle: submitted, returned for rework,
 * resubmitted, assigned to Operations, coaching returned once, accepted,
 * reopened by an Administrator from closed to QA Lead Review, assigned again
 * and accepted again.
 */
function lifecycleEvaluation() {
  const response1 = coachingResponseEntry(16051, { attemptNumber: 1, submittedByUserId: OPS_A, submittedAtIso: '2026-09-25T15:00:00.000Z' });
  const response2 = coachingResponseEntry(16052, { attemptNumber: 2, submittedByUserId: OPS_A, submittedAtIso: '2026-09-28T15:00:00.000Z' });
  const response3 = coachingResponseEntry(16053, { attemptNumber: 1, submittedByUserId: OPS_A, submittedAtIso: '2026-10-02T15:00:00.000Z' });
  const priorClosure = closureEntry(16061, 'coaching_accepted', '2026-09-29T14:00:00.000Z');
  return rptEvaluation({
    id: 'EV-1601',
    status: 'closed',
    versions: [
      rptVersion(1, { content: tc(1601), reasonKey: 'submitted', createdAtIso: '2026-09-21T15:00:00.000Z' }),
      rptVersion(2, { content: tc(1601), reasonKey: 'rework_resubmitted', createdAtIso: '2026-09-23T15:00:00.000Z' }),
      rptVersion(3, { content: tc(1601), reasonKey: 'admin_reopened', createdAtIso: '2026-09-30T14:00:00.000Z' }),
    ],
    assignedOpsUserId: null,
    opsAssigneeUserIds: [OPS_A],
    reviewDecisions: [
      reviewDecision(16011, 'returned_for_rework', { versionNumber: 1, decidedAtIso: '2026-09-22T14:00:00.000Z' }),
      reviewDecision(16012, 'assigned_to_operations', { versionNumber: 2, decidedAtIso: '2026-09-24T14:00:00.000Z', assignedOpsUserId: OPS_A }),
      // 22:00 on 2026-09-30 in New York: a September transition in the program zone.
      reviewDecision(16013, 'assigned_to_operations', { versionNumber: 3, decidedAtIso: '2026-10-01T02:00:00.000Z', assignedOpsUserId: OPS_A }),
    ],
    coachingHistory: [
      coachingHistoryEntry(response1, 'returned_to_operations', '2026-09-26T14:00:00.000Z'),
      coachingHistoryEntry(response2, 'administrative_reopening', '2026-09-30T14:00:00.000Z'),
    ],
    coachingResponse: response3,
    closure: closureEntry(16062, 'coaching_accepted', '2026-10-02T18:00:00.000Z'),
    administrativeReopenings: [
      reopeningEntry(16071, { destination: 'qa_lead_review', reopenedAtIso: '2026-09-30T14:00:00.000Z', priorStatus: 'closed', priorClosure, withdrawnOpsUserId: null, createdVersionNumber: 3 }),
    ],
  });
}

/** The transitions EV-1601 records, in time order: [from, to, atIso, byUserId]. */
const EV_1601_TRANSITIONS = Object.freeze([
  ['draft', 'submitted', '2026-09-21T15:00:00.000Z', QAS_ID],
  ['submitted', 'returned', '2026-09-22T14:00:00.000Z', LEAD_ID],
  ['returned', 'submitted', '2026-09-23T15:00:00.000Z', QAS_ID],
  ['submitted', 'assigned_ops', '2026-09-24T14:00:00.000Z', LEAD_ID],
  ['assigned_ops', 'coaching_delivered', '2026-09-25T15:00:00.000Z', OPS_A],
  ['coaching_delivered', 'assigned_ops', '2026-09-26T14:00:00.000Z', LEAD_ID],
  ['assigned_ops', 'coaching_delivered', '2026-09-28T15:00:00.000Z', OPS_A],
  ['coaching_delivered', 'closed', '2026-09-29T14:00:00.000Z', LEAD_ID],
  ['closed', 'submitted', '2026-09-30T14:00:00.000Z', ADMIN_ID],
  ['submitted', 'assigned_ops', '2026-10-01T02:00:00.000Z', LEAD_ID],
  ['assigned_ops', 'coaching_delivered', '2026-10-02T15:00:00.000Z', OPS_A],
  ['coaching_delivered', 'closed', '2026-10-02T18:00:00.000Z', LEAD_ID],
]);

function transitionWorld() {
  const lifecycle = lifecycleEvaluation();

  // Assigned to Operations with a draft coaching response: no coaching transition yet.
  const draftResponse = rptEvaluation({
    id: 'EV-1602',
    status: 'assigned_ops',
    versions: [rptVersion(1, { content: tc(1602), createdAtIso: '2026-09-21T16:00:00.000Z' })],
    assignedOpsUserId: OPS_A,
    opsAssigneeUserIds: [OPS_A],
    reviewDecisions: [reviewDecision(16021, 'assigned_to_operations', { decidedAtIso: '2026-09-22T16:00:00.000Z', assignedOpsUserId: OPS_A })],
    coachingResponse: coachingResponseEntry(16022, { submittedAtIso: null }),
  });

  // Reopened from Coaching delivered to QAS Rework.
  const response1603 = coachingResponseEntry(16032, { submittedByUserId: OPS_A, submittedAtIso: '2026-09-24T17:00:00.000Z' });
  const reopenedToRework = rptEvaluation({
    id: 'EV-1603',
    status: 'returned',
    versions: [
      rptVersion(1, { content: tc(1603), createdAtIso: '2026-09-21T17:00:00.000Z' }),
      rptVersion(2, { content: tc(1603), reasonKey: 'admin_reopened', createdAtIso: '2026-09-25T17:00:00.000Z' }),
    ],
    counted: false,
    validatedVersionNumber: 1,
    opsAssigneeUserIds: [OPS_A],
    reviewDecisions: [reviewDecision(16031, 'assigned_to_operations', { decidedAtIso: '2026-09-22T17:00:00.000Z', assignedOpsUserId: OPS_A })],
    coachingHistory: [coachingHistoryEntry(response1603, 'administrative_reopening', '2026-09-25T17:00:00.000Z')],
    administrativeReopenings: [
      reopeningEntry(16033, { destination: 'qas_rework', reopenedAtIso: '2026-09-25T17:00:00.000Z', priorStatus: 'coaching_delivered', withdrawnOpsUserId: OPS_A, createdVersionNumber: 2 }),
    ],
  });

  // Reopened from Assigned to Operations to QA Lead Review.
  const reopenedToReview = rptEvaluation({
    id: 'EV-1604',
    status: 'submitted',
    versions: [
      rptVersion(1, { content: tc(1604), createdAtIso: '2026-09-21T18:00:00.000Z' }),
      rptVersion(2, { content: tc(1604), reasonKey: 'admin_reopened', createdAtIso: '2026-09-23T18:00:00.000Z' }),
    ],
    counted: true,
    validatedVersionNumber: 2,
    validationBasis: 'admin_reopened',
    opsAssigneeUserIds: [OPS_A],
    reviewDecisions: [reviewDecision(16041, 'assigned_to_operations', { decidedAtIso: '2026-09-22T18:00:00.000Z', assignedOpsUserId: OPS_A })],
    administrativeReopenings: [
      reopeningEntry(16042, { destination: 'qa_lead_review', reopenedAtIso: '2026-09-23T18:00:00.000Z', priorStatus: 'assigned_ops', withdrawnOpsUserId: OPS_A, createdVersionNumber: 2 }),
    ],
  });

  // Never submitted: no transition (draft deletion and restore are not transitions either).
  const neverSubmitted = rptEvaluation({ id: 'EV-1605', status: 'draft', versions: [], submittedAtIso: null, workingContent: tc(1605) });

  // Closed Not Escalated: the closure is not a coaching closure.
  const notEscalated = rptEvaluation({
    id: 'EV-1607',
    status: 'closed',
    versions: [rptVersion(1, { content: tc(1607), createdAtIso: '2026-09-21T19:00:00.000Z' })],
    reviewDecisions: [reviewDecision(16071, 'not_escalated', { decidedAtIso: '2026-09-22T19:00:00.000Z' })],
    closure: closureEntry(16072, 'not_escalated', '2026-09-22T19:00:00.000Z'),
  });

  return { lifecycle, evaluations: [lifecycle, draftResponse, reopenedToRework, reopenedToReview, neverSubmitted, notEscalated] };
}

/** The fourteen edges of the HLD lifecycle with their all-time counts in transitionWorld. */
const EDGE_COUNTS = Object.freeze([
  ['draft', 'submitted', 5],
  ['submitted', 'closed', 1],
  ['submitted', 'returned', 1],
  ['submitted', 'assigned_ops', 5],
  ['returned', 'submitted', 1],
  ['assigned_ops', 'coaching_delivered', 4],
  ['coaching_delivered', 'assigned_ops', 1],
  ['coaching_delivered', 'closed', 2],
  ['closed', 'submitted', 1],
  ['closed', 'returned', 0],
  ['assigned_ops', 'submitted', 1],
  ['assigned_ops', 'returned', 0],
  ['coaching_delivered', 'submitted', 0],
  ['coaching_delivered', 'returned', 1],
]);

function transitionsOf(rows, evaluationId) {
  return rows
    .filter((row) => row.evaluationId === evaluationId)
    .map((row) => [row.from, row.to, row.atIso])
    .sort((a, b) => a[2].localeCompare(b[2]) || a[0].localeCompare(b[0]));
}

describe('workflow transitions read from the record history', () => {
  const world = transitionWorld();
  const snapshot = snapshotOf({ evaluations: world.evaluations });
  const rows = populationOf('flow.transitions', snapshot, admin);

  // @spec RPT-FLOW-003, RPT-FLOW-004, RPT-FLOW-005, RPT-FLOW-006, RPT-FLOW-007
  it('records every lifecycle transition of an evaluation, each at the instant of the history entry that records it', () => {
    expect(transitionsOf(rows, 'EV-1601')).toEqual(EV_1601_TRANSITIONS.map(([from, to, atIso]) => [from, to, atIso]));
  });

  // @spec RPT-FLOW-003
  it('records draft to submitted for a submitted version and returned to submitted for a rework resubmission, and nothing for an admin_reopened version', () => {
    const v = world.lifecycle.versions;
    const draftToSubmitted = rows.filter((row) => row.evaluationId === 'EV-1601' && row.from === 'draft');
    expect(draftToSubmitted.map((row) => [row.to, row.atIso, row.historyEntryId])).toEqual([['submitted', v[0].createdAtIso, v[0].id]]);
    const resubmitted = rows.filter((row) => row.evaluationId === 'EV-1601' && row.from === 'returned');
    expect(resubmitted.map((row) => [row.to, row.atIso, row.historyEntryId])).toEqual([['submitted', v[1].createdAtIso, v[1].id]]);
    expect(rows.some((row) => row.historyEntryId === v[2].id)).toBe(false);
  });

  // @spec RPT-FLOW-004
  it('records submitted to closed, returned or assigned_ops for each review decision at its decidedAtIso', () => {
    expect(transitionsOf(rows, 'EV-1607')).toEqual([
      ['draft', 'submitted', '2026-09-21T19:00:00.000Z'],
      ['submitted', 'closed', '2026-09-22T19:00:00.000Z'],
    ]);
    const fromSubmitted = rows.filter((row) => row.evaluationId === 'EV-1601' && row.from === 'submitted');
    expect(fromSubmitted.map((row) => row.historyEntryId).sort()).toEqual(world.lifecycle.reviewDecisions.map((d) => d.id).sort());
  });

  // @spec RPT-FLOW-005
  it('records assigned_ops to coaching_delivered for every submitted response, current or in history, and never for a draft response', () => {
    const delivered = rows.filter((row) => row.evaluationId === 'EV-1601' && row.to === 'coaching_delivered');
    const responseIds = [...world.lifecycle.coachingHistory.map((entry) => entry.id), world.lifecycle.coachingResponse.id];
    expect(delivered.map((row) => row.historyEntryId).sort()).toEqual(responseIds.sort());
    expect(transitionsOf(rows, 'EV-1602')).toEqual([
      ['draft', 'submitted', '2026-09-21T16:00:00.000Z'],
      ['submitted', 'assigned_ops', '2026-09-22T16:00:00.000Z'],
    ]);
  });

  // @spec RPT-FLOW-005
  it('records coaching_delivered to assigned_ops only for a coaching history entry ended by a return to Operations', () => {
    const backToOps = rows.filter((row) => row.from === 'coaching_delivered' && row.to === 'assigned_ops');
    expect(backToOps.map((row) => [row.evaluationId, row.atIso, row.historyEntryId])).toEqual([
      ['EV-1601', '2026-09-26T14:00:00.000Z', world.lifecycle.coachingHistory[0].id],
    ]);
  });

  // @spec RPT-FLOW-006
  it('records coaching_delivered to closed for each coaching closure, current and prior, and not for a Not Escalated closure', () => {
    const closures = rows.filter((row) => row.from === 'coaching_delivered' && row.to === 'closed');
    expect(closures.map((row) => [row.evaluationId, row.atIso]).sort()).toEqual([
      ['EV-1601', '2026-09-29T14:00:00.000Z'],
      ['EV-1601', '2026-10-02T18:00:00.000Z'],
    ]);
    const closureIds = [world.lifecycle.administrativeReopenings[0].priorClosure.id, world.lifecycle.closure.id];
    expect(closures.map((row) => row.historyEntryId).sort()).toEqual(closureIds.sort());
  });

  // @spec RPT-FLOW-007
  it('records each administrative reopening from its priorStatus to submitted or returned by its destination', () => {
    const reopenings = rows.filter((row) => ['EV-1601', 'EV-1603', 'EV-1604'].includes(row.evaluationId) && ['closed', 'assigned_ops', 'coaching_delivered'].includes(row.from) && ['submitted', 'returned'].includes(row.to));
    expect(reopenings.map((row) => [row.evaluationId, row.from, row.to, row.atIso]).sort()).toEqual([
      ['EV-1601', 'closed', 'submitted', '2026-09-30T14:00:00.000Z'],
      ['EV-1603', 'coaching_delivered', 'returned', '2026-09-25T17:00:00.000Z'],
      ['EV-1604', 'assigned_ops', 'submitted', '2026-09-23T18:00:00.000Z'],
    ]);
  });

  // @spec RPT-FLOW-003, RPT-FLOW-004, RPT-FLOW-005, RPT-FLOW-006, RPT-FLOW-007
  it('records nothing for a draft that was never submitted', () => {
    expect(transitionsOf(rows, 'EV-1605')).toEqual([]);
  });

  // @spec RPT-FLOW-002
  it('records each transition with the user who made it and the history entry that records it', () => {
    const lifecycleRows = rows
      .filter((row) => row.evaluationId === 'EV-1601')
      .sort((a, b) => a.atIso.localeCompare(b.atIso));
    expect(lifecycleRows.map((row) => [row.from, row.to, row.atIso, row.byUserId])).toEqual(EV_1601_TRANSITIONS.map((t) => [...t]));
    for (const row of lifecycleRows) expect(typeof row.historyEntryId, `${row.from} to ${row.to}`).toBe('string');
  });
});

describe('flow.transitions', () => {
  const world = transitionWorld();
  const snapshot = snapshotOf({ evaluations: world.evaluations });

  // @spec RPT-FLOW-002
  it('counts the transitions of each of the fourteen lifecycle edges, zero included, drilling to transition rows', () => {
    for (const [from, to, count] of EDGE_COUNTS) {
      const value = valueOf('flow.transitions', snapshot, admin, { params: { from, to } });
      expect(value.value, `${from} to ${to}`).toBe(count);
      const drilled = drillAt({ key: 'flow.transitions', params: { from, to }, part: 'population' }, snapshot, admin);
      expect(drilled, `${from} to ${to}`).toHaveLength(count);
      for (const row of drilled) {
        expect(row.from).toBe(from);
        expect(row.to).toBe(to);
        expect(row).toEqual(expect.objectContaining({ evaluationId: expect.any(String), atIso: expect.any(String), byUserId: expect.any(String) }));
      }
    }
  });

  // @spec RPT-FLOW-002
  it('accounts for every recorded transition in exactly one of the fourteen edges', () => {
    const total = populationOf('flow.transitions', snapshot, admin).length;
    expect(EDGE_COUNTS.reduce((acc, [, , count]) => acc + count, 0)).toBe(total);
    expect(total).toBe(23);
  });

  // @spec RPT-FLOW-002
  it('counts only the transitions dated in the period, by the date of the transition in the program zone', () => {
    // The second assignment of EV-1601 is 2026-10-01T02:00Z, which is 2026-09-30 22:00 in New York.
    const september = { fromDate: '2026-09-01', toDate: '2026-09-30' };
    const october = { fromDate: '2026-10-01', toDate: '2026-10-05' };
    const params = { from: 'submitted', to: 'assigned_ops' };
    expect(valueOf('flow.transitions', snapshot, admin, { params, period: september, timezone: 'UTC' }).value).toBe(5);
    expect(valueOf('flow.transitions', snapshot, admin, { params, period: october, timezone: 'UTC' }).value).toBe(0);
    const closings = { from: 'coaching_delivered', to: 'closed' };
    expect(valueOf('flow.transitions', snapshot, admin, { params: closings, period: september }).value).toBe(1);
    expect(valueOf('flow.transitions', snapshot, admin, { params: closings, period: october }).value).toBe(1);
    const drilled = drillAt({ key: 'flow.transitions', params: closings, part: 'population', ...october }, snapshot, admin);
    expect(drilled.map((row) => [row.evaluationId, row.atIso])).toEqual([['EV-1601', '2026-10-02T18:00:00.000Z']]);
  });
});

// ---------------------------------------------------------------------------
// Ground-truth readiness (all time, program filter applies)

const r = resultEntry;

function groundTruthWorld() {
  const content = (n, { results, flags = [], careNavigatorId = CN_A, mrn = `TST-${n}-0001`, encounterLocal = '2026-03-10T09:00' } = {}) =>
    rptContent({ mrn, careNavigatorId, encounterLocal, flags, results });
  const closedWith = (id, versions, opts = {}) =>
    rptEvaluation({ id, status: 'closed', versions, closure: closureEntry(Number(id.slice(3)), 'not_escalated', '2026-03-12T15:00:00.000Z'), ...opts });
  const sameCall = { careNavigatorId: CN_A, mrn: 'TST-1702-0001', encounterLocal: '2026-04-02T11:15', flags: ['CF-01'] };
  return [
    // Encounter in March 2026: outside any page period the tests pass.
    closedWith('EV-1701', [content(1701, { flags: ['CF-01'], results: { L1: r(1, { evidenceTimestamp: '00:03:15' }), L2: r(2, { nameSnapshot: 'Needs assessment' }) } })]),
    // EV-1702 and EV-1703 audit the same call: one Critical Failure occurrence.
    closedWith('EV-1702', [content(1702, { ...sameCall, results: { L1: r(2, { evidenceTimestamp: '00:01:10' }), L2: r('na', { nameSnapshot: 'Needs assessment' }) } })]),
    closedWith('EV-1703', [content(1703, { ...sameCall, results: { L1: r(5), L2: r(1, { nameSnapshot: 'Needs assessment', evidenceTimestamp: '' }) } })]),
    // Counted on its resubmitted version 2: version 1's low rating and Red Flag do not count.
    rptEvaluation({
      id: 'EV-1704',
      status: 'assigned_ops',
      versions: [
        rptVersion(1, { content: content(1704, { results: { L1: r(1), L2: r(4, { nameSnapshot: 'Needs assessment' }) } }), createdAtIso: '2026-05-04T15:00:00.000Z' }),
        rptVersion(2, { reasonKey: 'rework_resubmitted', content: content(1704, { flags: ['RF-04'], results: { L1: r(3), L2: r(4, { nameSnapshot: 'Needs assessment' }) } }), createdAtIso: '2026-05-06T15:00:00.000Z' }),
      ],
      validatedVersionNumber: 2,
      assignedOpsUserId: USERS.opsA.id,
      opsAssigneeUserIds: [USERS.opsA.id],
    }),
    // Submitted, never validated: not counted.
    rptEvaluation({ id: 'EV-1705', status: 'submitted', versions: [content(1705, { flags: ['CF-01'], results: { L1: r(1), L2: r('na', { nameSnapshot: 'Needs assessment' }) } })] }),
    // Validated, then returned for rework: removed from counts.
    rptEvaluation({
      id: 'EV-1706',
      status: 'returned',
      versions: [content(1706, { flags: ['CF-01'], results: { L1: r(1), L2: r(2, { nameSnapshot: 'Needs assessment' }) } })],
      counted: false,
      validatedVersionNumber: 1,
    }),
    // Program NOVA.
    rptEvaluation({
      id: 'EV-1707',
      programCode: OTHER_PROGRAM_CODE,
      status: 'closed',
      versions: [
        rptVersion(1, {
          programCode: OTHER_PROGRAM_CODE,
          content: content(1707, { careNavigatorId: CN_B, flags: ['CF-01'], results: { L1: r(1, { evidenceTimestamp: '00:00:42' }), L2: r(5, { nameSnapshot: 'Needs assessment' }) } }),
        }),
      ],
      closure: closureEntry(1707, 'not_escalated', '2026-03-12T15:00:00.000Z'),
    }),
  ];
}

/** A page period that contains none of the ground-truth encounters. */
const SEPTEMBER = Object.freeze({ fromDate: '2026-09-01', toDate: '2026-09-30' });

const resultKeys = (rows) => rows.map((row) => `${row.evaluationId}:${row.rubricCode}`).sort();

describe('groundtruth.evaluations', () => {
  const snapshot = snapshotOf({ evaluations: groundTruthWorld() });

  // @spec RPT-TRUTH-001
  it('counts the counted evaluations over all time, ignoring the page period', () => {
    const expected = ['EV-1701', 'EV-1702', 'EV-1703', 'EV-1704', 'EV-1707'];
    for (const period of [{}, SEPTEMBER]) {
      const value = valueOf('groundtruth.evaluations', snapshot, admin, { period });
      expect(value.value).toBe(expected.length);
      const rows = drillAt({ key: 'groundtruth.evaluations', part: 'population', ...period }, snapshot, admin);
      expect(sortedIds(rows)).toEqual(expected);
    }
  });

  // @spec RPT-TRUTH-001
  it('drills to the evaluations as validated, naming the counted version', () => {
    const rows = drillAt({ key: 'groundtruth.evaluations', part: 'population' }, snapshot, admin);
    const ev1704 = rows.find((row) => (row.id ?? row.evaluationId) === 'EV-1704');
    expect(ev1704.countedVersionNumber).toBe(2);
  });

  // @spec RPT-TRUTH-001
  it('follows the program filter', () => {
    expect(valueOf('groundtruth.evaluations', snapshot, admin, { programCodes: [PROGRAM_CODE] }).value).toBe(4);
  });
});

describe('groundtruth.evidence_coverage', () => {
  const snapshot = snapshotOf({ evaluations: groundTruthWorld() });

  // @spec RPT-TRUTH-002
  it('divides the low ratings with a non-empty evidence timestamp by the low ratings, in counted versions over all time', () => {
    for (const period of [{}, SEPTEMBER]) {
      const value = valueOf('groundtruth.evidence_coverage', snapshot, admin, { period });
      expect(value.numerator).toBe(3);
      expect(value.denominator).toBe(5);
    }
  });

  // @spec RPT-TRUTH-002
  it('drills the numerator and the denominator to rubric result rows', () => {
    const numerator = drillAt({ key: 'groundtruth.evidence_coverage', part: 'numerator' }, snapshot, admin);
    const denominator = drillAt({ key: 'groundtruth.evidence_coverage', part: 'denominator' }, snapshot, admin);
    expect(resultKeys(numerator)).toEqual(['EV-1701:L1', 'EV-1702:L1', 'EV-1707:L1']);
    expect(resultKeys(denominator)).toEqual(['EV-1701:L1', 'EV-1701:L2', 'EV-1702:L1', 'EV-1703:L2', 'EV-1707:L1']);
    const emptyEvidence = denominator.find((row) => row.evaluationId === 'EV-1703');
    expect(emptyEvidence).toEqual(expect.objectContaining({ rubricCode: 'L2', nameSnapshot: 'Needs assessment', rating: 1, evidenceTimestampPresent: false }));
    const withEvidence = numerator.find((row) => row.evaluationId === 'EV-1701');
    expect(withEvidence).toEqual(expect.objectContaining({ rubricCode: 'L1', nameSnapshot: 'Greeting and verification', rating: 1, evidenceTimestampPresent: true }));
  });

  // @spec RPT-TRUTH-002
  it('follows the program filter', () => {
    const value = valueOf('groundtruth.evidence_coverage', snapshot, admin, { programCodes: [PROGRAM_CODE] });
    expect([value.numerator, value.denominator]).toEqual([2, 4]);
  });
});

describe('groundtruth.rated_share', () => {
  const snapshot = snapshotOf({ evaluations: groundTruthWorld() });

  // @spec RPT-TRUTH-003
  it('divides the results rated 1 to 5 by the results rated 1 to 5 or na, in counted versions over all time', () => {
    for (const period of [{}, SEPTEMBER]) {
      const value = valueOf('groundtruth.rated_share', snapshot, admin, { period });
      expect(value.numerator).toBe(9);
      expect(value.denominator).toBe(10);
    }
  });

  // @spec RPT-TRUTH-003
  it('drills the numerator and the denominator to rubric result rows of counted versions only', () => {
    const numerator = drillAt({ key: 'groundtruth.rated_share', part: 'numerator' }, snapshot, admin);
    const denominator = drillAt({ key: 'groundtruth.rated_share', part: 'denominator' }, snapshot, admin);
    expect(numerator).toHaveLength(9);
    expect(denominator).toHaveLength(10);
    expect(resultKeys(denominator).filter((key) => !resultKeys(numerator).includes(key))).toEqual(['EV-1702:L2']);
    const ev1704 = numerator.filter((row) => row.evaluationId === 'EV-1704').map((row) => [row.rubricCode, row.rating]);
    expect(ev1704.sort()).toEqual([['L1', 3], ['L2', 4]]);
    for (const row of denominator) expect(['EV-1705', 'EV-1706']).not.toContain(row.evaluationId);
  });

  // @spec RPT-TRUTH-003
  it('follows the program filter', () => {
    const value = valueOf('groundtruth.rated_share', snapshot, admin, { programCodes: [PROGRAM_CODE] });
    expect([value.numerator, value.denominator]).toEqual([7, 8]);
  });
});

describe('groundtruth.critical_failure_examples', () => {
  const evaluations = groundTruthWorld();
  const snapshot = snapshotOf({ evaluations });

  // @spec RPT-TRUTH-004
  it('counts the Critical Failure occurrences among counted evaluations over all time, deduplicated as deriveOccurrences does', () => {
    const { groups } = deriveOccurrences(evaluations);
    const viaRecur = [...groups.values()].flat().filter((occurrence) => occurrence.flagKind === 'critical_failure').length;
    expect(viaRecur).toBe(3);
    for (const period of [{}, SEPTEMBER]) {
      expect(valueOf('groundtruth.critical_failure_examples', snapshot, admin, { period }).value).toBe(viaRecur);
    }
  });

  // @spec RPT-TRUTH-004
  it('drills to one row per occurrence listing every contributing evaluation ID', () => {
    const rows = drillAt({ key: 'groundtruth.critical_failure_examples', part: 'population' }, snapshot, admin);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.flagCode).toBe('CF-01');
    expect(rows.map((row) => [...row.evaluationIds].sort()).sort()).toEqual([['EV-1701'], ['EV-1702', 'EV-1703'], ['EV-1707']]);
  });

  // @spec RPT-TRUTH-004
  it('follows the program filter', () => {
    expect(valueOf('groundtruth.critical_failure_examples', snapshot, admin, { programCodes: [PROGRAM_CODE] }).value).toBe(2);
  });
});
