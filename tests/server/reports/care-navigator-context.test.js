// The Care Navigator context computation (sub-slice 5a, area A3): the pure
// function behind POST /api/reports/queries/careNavigatorContext, called
// directly on fixture snapshots, and the strict request body.
//
// Staged under tests/_pending/server/reports/; the 5a pre-flight moves it to
// tests/server/reports/, so the imports below are relative to that place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Care Navigator context query: the CareNavigatorContext shape, "Points and
// markers share week keys", "Same computation as the profile", "Earlier
// coaching on the same rubric"), RPT-CONTEXT-001 to 008 and 010, and
// decision G116 of docs/research/slice5/decisions-5.md (the strict body
// `careNavigatorContextQueryRequest` in src/domain/schemas/reports.js).
// The HTTP half (who may call, 404 and 403, the seeded store) is
// tests/api/reports/care-navigator-context.test.js.
//
// Contract the tests fix where the design leaves the shape open:
//   - server/services/reports/careNavigators.js exports
//     `careNavigatorContext(snapshot, actor, { evaluationId }, { now,
//     timezone })`, the pure computation the query handler
//     (`careNavigatorContextQuery(context)`, registered by
//     server/components/rpt.js) calls with the request snapshot, in the shape
//     of `careNavigatorOverview(snapshot, actor, filter, { now, timezone })`.
//     It returns the CareNavigatorContext `{ careNavigatorId, programCode,
//     asOfIso, basis, trend: { window: { fromWeek, toWeek }, points,
//     coachingMarkers }, earlierCoaching, totalEarlierCoaching }`. Every call
//     goes through `contextFor` below, so a change of signature is made in
//     one place;
//   - "the same Care Navigator" of an earlier evaluation is the Care
//     Navigator of its current record;
//   - an earlier coaching item's `lastAtIso` is the latest instant among its
//     coaching events: its submitted responses' `submittedAtIso`, its ended
//     rounds' `endedAtIso` and its accepted closures' `atIso` (current and
//     prior); "most recent first" orders items by it, descending;
//   - `rubricCodes` is compared as a set;
//   - a marker's `dateKey` is the closure's day in the viewer's zone.
//
// Fixtures: rpt-domain-fixtures.js (program HAVEN, zone America/New_York,
// AS_OF_ISO Monday 2026-10-05 10:00 in New York, so the 8-week trend window
// runs from the week of 2026-08-17 to the week of 2026-10-05). The snapshot
// adds `project` (identity, as IAM's projection is for these readers) and
// the two fixture Care Navigators.
//
// Vitest project 'server' (node environment).
// Test data only: every name, MRN and identifier below is made up.
import { describe, expect, it } from 'vitest';

import { careNavigatorContext } from '../../../server/services/reports/careNavigators.js';
import { EARLIER_COACHING_OUTCOMES } from '../../../src/domain/metrics.js';
import { careNavigatorContextQueryRequest } from '../../../src/domain/schemas/reports.js';

import {
  actorOf,
  AS_OF_ISO,
  careNavigatorFilter,
  CN_A,
  CN_B,
  closureEntry,
  coachingHistoryEntry,
  coachingResponseEntry,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  reopeningEntry,
  resultEntry,
  reviewDecision,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  TIMEZONE,
  USERS,
  valueOf,
} from '../../helpers/server/rpt-domain-fixtures.js';

const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const FROM_WEEK = '2026-08-17';
const TO_WEEK = '2026-10-05';
const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (dateKey, days) => new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const WEEKS = Array.from({ length: 8 }, (_, i) => addDays(FROM_WEEK, i * 7));

const CURRENT = 'EV-5301';

// ---------------------------------------------------------------------------
// Builders

/** Content rating each named rubric code. */
function rated(ratings, { careNavigatorId = CN_A, encounterLocal = '2026-09-14T10:30', mrn } = {}) {
  const results = Object.fromEntries(Object.entries(ratings).map(([code, rating]) => [code, resultEntry(rating, { nameSnapshot: `Rubric ${code}`, weightSnapshot: 30 })]));
  return rptContent({ results, careNavigatorId, encounterLocal, ...(mrn ? { mrn } : {}) });
}

/** The evaluation under review: a submitted, not yet counted record of CN_A in HAVEN. */
function underReview(ratings, { id = CURRENT, versions } = {}) {
  return rptEvaluation({ id, status: 'submitted', versions: versions ?? [rated(ratings)] });
}

/**
 * An evaluation of the Care Navigator with coaching. `n` keeps every history
 * ID unique (n * 10 + offset). `day` dates its events: the latest response
 * submitted at 15:00Z, the accepted closure at 18:00Z.
 *   - status 'closed': coaching accepted (closure kind coaching_accepted);
 *   - status 'assigned_ops' or 'coaching_delivered': in progress;
 *   - returns: how many earlier rounds the QA Lead returned to Operations;
 *   - submitted false: the current response is a draft;
 *   - versions: overrides the version list (the counted version is the latest unless validatedVersionNumber says otherwise);
 *   - closedAtIso: overrides the accepted closure instant.
 */
function coached(id, ratings, { n, day = '2026-09-20', status = 'closed', opsKey = 'opsA', returns = 0, submitted = true, careNavigatorId = CN_A, programCode = PROGRAM_CODE, versions, validatedVersionNumber, closedAtIso = `${day}T18:00:00.000Z` } = {}) {
  const opsUserId = USERS[opsKey].id;
  const submittedAtIso = `${day}T15:00:00.000Z`;
  const history = Array.from({ length: returns }, (_, i) => {
    const earlier = coachingResponseEntry(n * 10 + 1 + i, { attemptNumber: i + 1, submittedByUserId: opsUserId, submittedAtIso: `${addDays(day, -(returns - i) * 2)}T15:00:00.000Z` });
    return coachingHistoryEntry(earlier, 'returned_to_operations', `${addDays(day, -(returns - i) * 2)}T17:00:00.000Z`);
  });
  const response = coachingResponseEntry(n * 10, { attemptNumber: returns + 1, submittedByUserId: submitted ? opsUserId : null, submittedAtIso: submitted ? submittedAtIso : null });
  const inProgress = status === 'assigned_ops' || status === 'coaching_delivered';
  return rptEvaluation({
    id,
    programCode,
    status,
    versions: versions ?? [rptVersion(1, { programCode, content: rated(ratings, { careNavigatorId }) })],
    ...(validatedVersionNumber !== undefined ? { counted: true, validatedVersionNumber } : {}),
    assignedOpsUserId: inProgress ? opsUserId : null,
    opsAssigneeUserIds: [opsUserId],
    reviewDecisions: [reviewDecision(n * 10 + 7, 'assigned_to_operations', { assignedOpsUserId: opsUserId })],
    coachingResponse: response,
    coachingHistory: history,
    closure: status === 'closed' ? closureEntry(n * 10 + 8, 'coaching_accepted', closedAtIso) : null,
  });
}

/** A coached evaluation whose accepted closure an Administrator reopened to QA Lead Review (the latest round ended by reopening). */
function reopenedAfterCoaching(id, ratings, { n, closedAtIso, reopenedAtIso }) {
  const submitted = coachingResponseEntry(n * 10, { attemptNumber: 1, submittedByUserId: USERS.opsA.id, submittedAtIso: `${closedAtIso.slice(0, 10)}T12:00:00.000Z` });
  const content = rated(ratings);
  return rptEvaluation({
    id,
    status: 'submitted',
    versions: [rptVersion(1, { content }), rptVersion(2, { content, reasonKey: 'admin_reopened', createdAtIso: reopenedAtIso })],
    counted: true,
    validatedVersionNumber: 1,
    opsAssigneeUserIds: [USERS.opsA.id],
    reviewDecisions: [reviewDecision(n * 10 + 7, 'assigned_to_operations', { assignedOpsUserId: USERS.opsA.id })],
    coachingResponse: null,
    coachingHistory: [coachingHistoryEntry(submitted, 'administrative_reopening', reopenedAtIso)],
    closure: null,
    administrativeReopenings: [
      reopeningEntry(n * 10 + 1, { reopenedAtIso, priorStatus: 'closed', priorClosure: closureEntry(n * 10 + 8, 'coaching_accepted', closedAtIso), withdrawnOpsUserId: USERS.opsA.id }),
    ],
  });
}

/** An evaluation closed without escalation (no coaching response at all). */
function closedNotEscalated(id, ratings, { n, day = '2026-09-18', careNavigatorId = CN_A, programCode = PROGRAM_CODE, score } = {}) {
  return rptEvaluation({
    id,
    programCode,
    status: 'closed',
    versions: [rptVersion(1, { programCode, content: rated(ratings, { careNavigatorId }), ...(score !== undefined ? { score } : {}) })],
    reviewDecisions: [reviewDecision(n * 10 + 7, 'not_escalated')],
    closure: closureEntry(n * 10 + 8, 'not_escalated', `${day}T18:00:00.000Z`),
  });
}

const CARE_NAVIGATORS = Object.freeze([
  { id: CN_A, version: 1, deleted: null, name: 'Test Navigator One', employeeId: null, programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE], status: 'active' },
  { id: CN_B, version: 1, deleted: null, name: 'Test Navigator Two', employeeId: null, programCodes: [PROGRAM_CODE], status: 'active' },
]);

function snapshotWith(evaluations) {
  return { ...snapshotOf({ evaluations }), careNavigators: CARE_NAVIGATORS, project: (_actor, _collection, record) => record };
}

/** The one call site of the computation under test. */
function contextFor(evaluations, actorKey, evaluationId = CURRENT) {
  return careNavigatorContext(snapshotWith(evaluations), actorOf(actorKey), { evaluationId }, AT);
}

const ids = (context) => context.earlierCoaching.map((item) => item.evaluationId);
const itemOf = (context, id) => context.earlierCoaching.find((item) => item.evaluationId === id);
const sortedCodes = (codes) => [...codes].sort();
const mondayOf = (dateKey) => {
  const ms = Date.parse(`${dateKey}T00:00:00Z`);
  return new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
};

// ---------------------------------------------------------------------------

describe('the request body', () => {
  // @spec RPT-API-014, RPT-CONTEXT-001
  it('is the strict { evaluationId } of careNavigatorContextQueryRequest: an unknown key or a missing ID is refused', () => {
    expect(careNavigatorContextQueryRequest.safeParse({ evaluationId: CURRENT }).success).toBe(true);
    expect(careNavigatorContextQueryRequest.safeParse({}).success).toBe(false);
    expect(careNavigatorContextQueryRequest.safeParse({ evaluationId: '' }).success).toBe(false);
    expect(careNavigatorContextQueryRequest.safeParse({ evaluationId: CURRENT, careNavigatorId: CN_A }).success).toBe(false);
    expect(careNavigatorContextQueryRequest.safeParse({ evaluationId: CURRENT, preset: 'last_30_days' }).success).toBe(false);
  });
});

describe('the evaluation it describes', () => {
  // @spec RPT-CONTEXT-001
  it('takes careNavigatorId and programCode from the current record, not from an earlier version', () => {
    const current = underReview({}, { versions: [rated({ L1: 2 }, { careNavigatorId: CN_B }), rptVersion(2, { content: rated({ L1: 2 }, { careNavigatorId: CN_A }), reasonKey: 'care_navigator_corrected' })] });
    const context = contextFor([current], 'qaLead');
    expect(context.careNavigatorId).toBe(CN_A);
    expect(context.programCode).toBe(PROGRAM_CODE);
  });
});

describe('earlier coaching on the same rubric', () => {
  // Current record: L1 2 and L2 1 are its focus rubrics; L3 4 is not.
  const current = underReview({ L1: 2, L2: 1, L3: 4 });
  const world = [
    current,
    coached('EV-5311', { L1: 1, L2: 5, L3: 1 }, { n: 11, day: '2026-09-10' }), // shares L1 (L3 low there only)
    coached('EV-5312', { L1: 5, L2: 2, L3: 2 }, { n: 12, day: '2026-09-11' }), // shares L2
    coached('EV-5313', { L1: 1, L2: 1, L3: 5 }, { n: 13, day: '2026-09-12' }), // shares L1 and L2
    coached('EV-5321', { L1: 4, L2: 3, L3: 1 }, { n: 21, day: '2026-09-13' }), // low only on L3: excluded
    closedNotEscalated('EV-5322', { L1: 1, L2: 1 }, { n: 22 }), // no coaching response: excluded
    coached('EV-5323', { L1: 1 }, { n: 23, status: 'assigned_ops', submitted: false }), // draft response only: excluded
    coached('EV-5324', { L1: 1 }, { n: 24, careNavigatorId: CN_B }), // another Care Navigator: excluded
    coached('EV-5325', { L1: 1 }, { n: 25, programCode: OTHER_PROGRAM_CODE }), // another program: excluded
    // Counted version 1 rates L1 5; the later uncounted version 2 rates it 1: excluded.
    coached('EV-5326', {}, { n: 26, versions: [rptVersion(1, { content: rated({ L1: 5, L2: 5 }) }), rptVersion(2, { content: rated({ L1: 1, L2: 1 }) })], validatedVersionNumber: 1 }),
    // Counted version 1 rates L2 2; the later uncounted version 2 rates it 5: included on L2.
    coached('EV-5314', {}, { n: 14, day: '2026-09-14', versions: [rptVersion(1, { content: rated({ L1: 5, L2: 2 }) }), rptVersion(2, { content: rated({ L1: 5, L2: 5 }) })], validatedVersionNumber: 1 }),
  ];

  // @spec RPT-CONTEXT-005
  it('lists the other evaluations of the same Care Navigator in the program with a submitted coaching response whose counted version rates a shared focus rubric 1 or 2', () => {
    for (const actorKey of ['qaLead', 'admin']) {
      const context = contextFor(world, actorKey);
      expect(sortedCodes(ids(context)), actorKey).toEqual(['EV-5311', 'EV-5312', 'EV-5313', 'EV-5314']);
      expect(context.totalEarlierCoaching, actorKey).toBe(4);
      expect(ids(context), `${actorKey}: never the current evaluation`).not.toContain(CURRENT);
    }
  });

  // @spec RPT-CONTEXT-005
  it('names on each item only the rubric codes both records rate 1 or 2', () => {
    const context = contextFor(world, 'qaLead');
    expect(sortedCodes(itemOf(context, 'EV-5311').rubricCodes)).toEqual(['L1']);
    expect(sortedCodes(itemOf(context, 'EV-5312').rubricCodes)).toEqual(['L2']);
    expect(sortedCodes(itemOf(context, 'EV-5313').rubricCodes)).toEqual(['L1', 'L2']);
    expect(sortedCodes(itemOf(context, 'EV-5314').rubricCodes)).toEqual(['L2']);
  });

  // @spec RPT-CONTEXT-005
  it('orders the items most recent first', () => {
    const context = contextFor(world, 'qaLead');
    expect(ids(context)).toEqual(['EV-5314', 'EV-5313', 'EV-5312', 'EV-5311']);
    const instants = context.earlierCoaching.map((item) => item.lastAtIso);
    expect(instants).toEqual([...instants].sort().reverse());
  });

  // @spec RPT-CONTEXT-005
  it('returns at most five items, the five most recent, with totalEarlierCoaching counting every qualifying evaluation', () => {
    const seven = Array.from({ length: 7 }, (_, i) => coached(`EV-540${i + 1}`, { L1: 1 }, { n: 40 + i, day: addDays('2026-09-01', i) }));
    const context = contextFor([underReview({ L1: 2 }), ...seven], 'qaLead');
    expect(context.earlierCoaching).toHaveLength(5);
    expect(context.totalEarlierCoaching).toBe(7);
    expect(ids(context)).toEqual(['EV-5407', 'EV-5406', 'EV-5405', 'EV-5404', 'EV-5403']);
  });

  // @spec RPT-CONTEXT-005, RPT-CONTEXT-004
  it('counts only the evaluations the caller can see: Operational Personnel miss coaching another user delivered', () => {
    const opsWorld = [
      coached('EV-5501', { L1: 2 }, { n: 51, status: 'assigned_ops', submitted: false, opsKey: 'opsA' }),
      coached('EV-5502', { L1: 1 }, { n: 52, day: '2026-09-15', opsKey: 'opsA' }),
      coached('EV-5503', { L1: 1 }, { n: 53, day: '2026-09-16', opsKey: 'opsB' }),
    ];
    const ops = contextFor(opsWorld, 'opsA', 'EV-5501');
    expect(ids(ops)).toEqual(['EV-5502']);
    expect(ops.totalEarlierCoaching).toBe(1);
    const lead = contextFor(opsWorld, 'qaLead', 'EV-5501');
    expect(ids(lead)).toEqual(['EV-5503', 'EV-5502']);
    expect(lead.totalEarlierCoaching).toBe(2);
  });

  // @spec RPT-CONTEXT-007
  it('returns no item when the current record rates no rubric 1 or 2, however many earlier coaching rounds exist', () => {
    const calm = underReview({ L1: 3, L2: 4, L3: 5 });
    const context = contextFor([calm, ...world.slice(1)], 'qaLead');
    expect(context.earlierCoaching).toEqual([]);
    expect(context.totalEarlierCoaching).toBe(0);
  });
});

describe('the outcome of each earlier coaching item', () => {
  const world = [
    underReview({ L1: 1 }),
    coached('EV-5601', { L1: 2 }, { n: 61, day: '2026-09-21' }), // accepted, never returned
    coached('EV-5602', { L1: 2 }, { n: 62, day: '2026-09-22', returns: 2 }), // accepted after two returns
    coached('EV-5603', { L1: 2 }, { n: 63, day: '2026-09-23', status: 'assigned_ops', returns: 1, submitted: false }), // revising after a return
    coached('EV-5604', { L1: 2 }, { n: 64, day: '2026-09-24', status: 'coaching_delivered' }), // submitted, awaiting the QA Lead
    reopenedAfterCoaching('EV-5605', { L1: 2 }, { n: 65, closedAtIso: '2026-09-18T18:00:00.000Z', reopenedAtIso: '2026-09-25T15:00:00.000Z' }),
  ];

  // @spec RPT-CONTEXT-006
  it('reads accepted_first_pass, accepted_after_return, in_progress or ended_by_reopening, with the number of coaching returns', () => {
    const context = contextFor(world, 'qaLead');
    const got = Object.fromEntries(context.earlierCoaching.map((item) => [item.evaluationId, { outcome: item.outcome, returnCount: item.returnCount }]));
    expect(got).toEqual({
      'EV-5601': { outcome: 'accepted_first_pass', returnCount: 0 },
      'EV-5602': { outcome: 'accepted_after_return', returnCount: 2 },
      'EV-5603': { outcome: 'in_progress', returnCount: 1 },
      'EV-5604': { outcome: 'in_progress', returnCount: 0 },
      'EV-5605': { outcome: 'ended_by_reopening', returnCount: 0 },
    });
    for (const item of context.earlierCoaching) expect(EARLIER_COACHING_OUTCOMES, item.evaluationId).toContain(item.outcome);
  });

  // @spec RPT-CONTEXT-006
  it('dates each item by its latest coaching event in lastAtIso', () => {
    const context = contextFor(world, 'qaLead');
    expect(itemOf(context, 'EV-5601').lastAtIso).toBe('2026-09-21T18:00:00.000Z'); // the accepted closure
    expect(itemOf(context, 'EV-5604').lastAtIso).toBe('2026-09-24T15:00:00.000Z'); // the submitted response
    expect(itemOf(context, 'EV-5605').lastAtIso).toBe('2026-09-25T15:00:00.000Z'); // the reopening that ended the round
  });
});

describe('the trend and its coaching markers', () => {
  const current = underReview({ L1: 2 });
  const world = [
    current,
    // Accepted on Sunday 2026-09-27 22:00 in New York (Monday 02:00Z): the week of 2026-09-21, not of 2026-09-28.
    coached('EV-5701', { L1: 4 }, { n: 71, day: '2026-09-27', closedAtIso: '2026-09-28T02:00:00.000Z' }),
    // A prior accepted closure kept by an Administrator reopening.
    reopenedAfterCoaching('EV-5702', { L1: 4 }, { n: 72, closedAtIso: '2026-09-15T16:00:00.000Z', reopenedAtIso: '2026-09-29T15:00:00.000Z' }),
    // Accepted before the window opens (2026-08-17): no marker.
    coached('EV-5703', { L1: 4 }, { n: 73, day: '2026-08-10' }),
    // Another Care Navigator's accepted closure: no marker.
    coached('EV-5704', { L1: 4 }, { n: 74, day: '2026-09-16', careNavigatorId: CN_B }),
    // Closed without escalation: not a coaching closure.
    closedNotEscalated('EV-5705', { L1: 4 }, { n: 75, day: '2026-09-17' }),
    // Same Care Navigator, other program, same week as EV-5702's encounter: kept out of the HAVEN trend.
    closedNotEscalated('EV-5706', { L1: 1 }, { n: 76, programCode: OTHER_PROGRAM_CODE, score: 20 }),
  ];

  // @spec RPT-CONTEXT-003
  it('carries the 8 weekly quality.avg_score points of the Care Navigator in the evaluation program, anchored on today in the viewer zone', () => {
    const admin = actorOf('admin');
    const snapshot = snapshotWith(world);
    const context = careNavigatorContext(snapshot, admin, { evaluationId: CURRENT }, AT);
    expect(context.trend.window).toEqual({ fromWeek: FROM_WEEK, toWeek: TO_WEEK });
    expect(context.trend.points.map((point) => point.key)).toEqual(Array(8).fill('quality.avg_score'));
    expect(context.trend.points.map((point) => point.basis.fromDate)).toEqual(WEEKS);
    for (const point of context.trend.points) {
      const week = point.basis.fromDate;
      const oracle = valueOf('quality.avg_score', snapshot, admin, { period: { preset: 'custom', fromDate: week, toDate: addDays(week, 6) }, filter: careNavigatorFilter(CN_A), programCodes: [PROGRAM_CODE] });
      expect({ value: point.value, n: point.n }, week).toEqual({ value: oracle.value, n: oracle.n });
    }
    // The fixture discriminates: with NOVA mixed in, the week of 2026-09-14 would read otherwise.
    const mixed = valueOf('quality.avg_score', snapshot, admin, { period: { preset: 'custom', fromDate: '2026-09-14', toDate: '2026-09-20' }, filter: careNavigatorFilter(CN_A) });
    expect(context.trend.points[4].value).not.toBe(mixed.value);
  });

  // @spec RPT-CONTEXT-003, RPT-CONTEXT-010
  it('marks the accepted coaching closures, current and prior, of the Care Navigator in the window, each keyed to the week of its point', () => {
    const context = contextFor(world, 'qaLead');
    const markers = [...context.trend.coachingMarkers].sort((a, b) => (a.evaluationId < b.evaluationId ? -1 : 1));
    expect(markers).toEqual([
      { closureId: world[1].closure.id, evaluationId: 'EV-5701', dateKey: '2026-09-27', weekKey: '2026-09-21' },
      { closureId: world[2].administrativeReopenings[0].priorClosure.id, evaluationId: 'EV-5702', dateKey: '2026-09-15', weekKey: '2026-09-14' },
    ]);
    const pointWeeks = context.trend.points.map((point) => point.basis.fromDate);
    for (const marker of context.trend.coachingMarkers) {
      expect(pointWeeks, marker.closureId).toContain(marker.weekKey);
      expect(marker.weekKey, marker.closureId).toBe(mondayOf(marker.dateKey));
    }
  });

  // @spec RPT-CONTEXT-003, RPT-CONTEXT-004
  it('computes the points and markers of Operational Personnel only over the evaluations they can see, and says so in basis', () => {
    const opsWorld = [
      coached('EV-5801', { L1: 2 }, { n: 81, status: 'assigned_ops', submitted: false, opsKey: 'opsA' }),
      coached('EV-5802', { L1: 3 }, { n: 82, day: '2026-09-15', opsKey: 'opsA' }),
      coached('EV-5803', {}, { n: 83, day: '2026-09-16', opsKey: 'opsB', versions: [rptVersion(1, { content: rated({ L1: 1 }), score: 30 })] }),
    ];
    const snapshot = snapshotWith(opsWorld);
    const opsA = actorOf('opsA');
    const ops = careNavigatorContext(snapshot, opsA, { evaluationId: 'EV-5801' }, AT);
    expect(ops.basis).toBe('own_evaluations');
    expect(ops.trend.coachingMarkers.map((marker) => marker.evaluationId)).toEqual(['EV-5802']);
    for (const point of ops.trend.points) {
      const week = point.basis.fromDate;
      const oracle = valueOf('quality.avg_score', snapshot, opsA, { period: { preset: 'custom', fromDate: week, toDate: addDays(week, 6) }, filter: careNavigatorFilter(CN_A), programCodes: [PROGRAM_CODE] });
      expect({ value: point.value, n: point.n }, week).toEqual({ value: oracle.value, n: oracle.n });
    }
    const lead = careNavigatorContext(snapshot, actorOf('qaLead'), { evaluationId: 'EV-5801' }, AT);
    expect(lead.basis).toBe('program');
    expect(lead.trend.coachingMarkers.map((marker) => marker.evaluationId).sort()).toEqual(['EV-5802', 'EV-5803']);
    expect(ops.trend.points[4].value).not.toBe(lead.trend.points[4].value);
  });

  // @spec RPT-CONTEXT-004
  it('reads basis "program" for every reports.read role', () => {
    for (const actorKey of ['qaLead', 'opsLead', 'director', 'admin']) expect(contextFor(world, actorKey).basis, actorKey).toBe('program');
  });
});

describe('what the context never carries', () => {
  // @spec RPT-CONTEXT-008
  it('holds no MRN, no program average and no figure or ID of another Care Navigator', () => {
    const current = underReview({ L1: 2 });
    const world = [
      current,
      coached('EV-5901', { L1: 1 }, { n: 91, day: '2026-09-20' }),
      coached('EV-5902', { L1: 1 }, { n: 92, day: '2026-09-21', careNavigatorId: CN_B }),
      closedNotEscalated('EV-5903', { L1: 1 }, { n: 93, careNavigatorId: CN_B, score: 40 }),
    ];
    const mrns = new Set(world.flatMap((e) => [e.content?.mrn, ...e.versions.map((v) => v.content?.mrn)]).filter(Boolean));
    const context = contextFor(world, 'qaLead');
    const keys = [];
    const strings = [];
    (function walk(node) {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
          keys.push(key);
          walk(value);
        }
      } else if (typeof node === 'string') strings.push(node);
    })(context);
    expect(keys.filter((key) => /mrn/i.test(key))).toEqual([]);
    expect(keys.filter((key) => /programAverage/i.test(key))).toEqual([]);
    expect(strings.filter((text) => mrns.has(text))).toEqual([]);
    expect(strings).not.toContain(CN_B);
    expect(ids(context)).toEqual(['EV-5901']);
    expect(context.trend.coachingMarkers.map((marker) => marker.evaluationId)).toEqual(['EV-5901']);
  });
});
