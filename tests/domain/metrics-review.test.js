// RPT review, coaching and submission metrics in the shared reporting module
// (src/domain/metrics.js): review.decisions, review.escalation_rate,
// review.return_rate, coaching.first_pass_acceptance, coaching.returns,
// coaching.score_change_after and submission.time_to_submit.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Populations: Review decisions, Coaching closures, Coaching returns; Period
// basis: decision date and closure or return instants in the program time
// zone; Metric Catalog: Review and coaching) and the EVAL record shape
// (src/domain/schemas/evaluation.js: reviewDecisions[], coachingHistory[],
// closure, administrativeReopenings[].priorClosure, timeToSubmitBusinessHours).
// Module contract: decision G22 of docs/research/slice3/decisions-3.md.
// RPT-REVIEW-017 to 022 (return reasons) are slice 5 and are not here.
//
// Contract: computeMetrics, drillRows and the snapshot shape are those of
// tests/helpers/server/rpt-domain-fixtures.js (valueOf, drillAt, snapshotOf),
// read through figure() and drill() below. Beyond it, the tests fix:
//   - METRICS[key].label is the catalog label;
//   - params: coaching.score_change_after[careNavigatorId] takes
//     { careNavigatorId }; submission.time_to_submit takes
//     { statistic: 'median' | 'mean' } for its two figures;
//   - coaching.score_change_after drills its two evaluation lists as part
//     population with group 'before' or 'after';
//   - decision rows carry id (the decision), evaluationId, round, decision,
//     decidedAtIso and decidedByUserId; closure rows carry id (the closure),
//     evaluationId and returnCount; return rows carry id (the coaching
//     history entry), evaluationId, endedAtIso and endedReason;
//     time-to-submit rows carry id (the evaluation), encounterDate (the date
//     key) and timeToSubmitBusinessHours.
// Rate values are not asserted (their scale belongs to the MetricValue
// contract); their numerator, denominator and display are.
//
// Program HAVEN and the viewer run on America/New_York (EDT, UTC-4, in
// September 2026). Two decisions sit near midnight to prove the zoned date
// key: 2026-09-01T03:00Z is 2026-08-31 in New York and 2026-10-01T02:00Z is
// 2026-09-30.
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { METRICS } from '../../src/domain/metrics.js';
import {
  actorOf,
  CN_A,
  CN_B,
  closureEntry,
  coachingHistoryEntry,
  coachingResponseEntry,
  drillAt,
  evaluationIdsOf,
  his,
  reopeningEntry,
  reviewDecision,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  USERS,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const SEPTEMBER = Object.freeze({ preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });
const AUGUST = Object.freeze({ preset: 'custom', fromDate: '2026-08-01', toDate: '2026-08-31' });
const RETURN_REASON = 'Add the corrective action agreed with the navigator.';

// ---------------------------------------------------------------------------
// Fixture builders

let serial = 5000;
const next = () => (serial += 1);
const noon = (date) => `${date}T16:00:00.000Z`;

/** A version with its own score snapshot; content options are rptContent's. */
function version(n, { score = 90, reasonKey, ...contentOpts } = {}) {
  return rptVersion(n, { content: rptContent(contentOpts), score, ...(reasonKey ? { reasonKey } : {}) });
}

const decision = (kind, versionNumber, decidedAtIso) => reviewDecision(next(), kind, { versionNumber, decidedAtIso });
const closure = (kind, atIso) => closureEntry(next(), kind, atIso);
const coachingReturn = (endedAtIso, endedKind = 'returned_to_operations') =>
  coachingHistoryEntry(coachingResponseEntry(next(), { submittedByUserId: USERS.opsA.id, submittedAtIso: endedAtIso }), endedKind, endedAtIso);
const reopening = (priorClosure, reopenedAtIso) => reopeningEntry(next(), { reopenedAtIso, priorStatus: 'closed', priorClosure });

/** An evaluation with one version dated 2026-09-01 unless `versions` says otherwise. */
function evaluation(id, { versions = [version(1, { mrn: `TST-${id.slice(3)}-0001`, encounterLocal: '2026-09-01T10:00' })], ...fields } = {}) {
  return rptEvaluation({ id, versions, ...fields });
}

const admin = () => actorOf('admin');

function figure(key, params, evaluations, { period = SEPTEMBER, now } = {}) {
  return valueOf(key, snapshotOf({ evaluations }), admin(), { params, period, now });
}

function drill(key, params, part, evaluations, { group, period = SEPTEMBER, now } = {}) {
  return drillAt({ key, params, part, ...(group ? { group } : {}), ...period }, snapshotOf({ evaluations }), admin(), now ? { now } : {});
}

const decisionKeysOf = (rows) => rows.map((row) => `${row.evaluationId} ${row.decision} ${row.decidedAtIso}`).sort();

// ---------------------------------------------------------------------------
// Review decisions

/**
 * Decisions (period September 2026, New York date keys):
 *   EV-501 returned_for_rework 09-02, then assigned_to_operations 09-04
 *   EV-502 not_escalated 09-05
 *   EV-503 assigned_to_operations 09-06, reopened by an Administrator, and
 *          assigned_to_operations again 09-20 (two dispositions)
 *   EV-504 returned_for_rework 09-08 (now returned, not counted)
 *   EV-505 not_escalated at 2026-09-01T03:00Z (2026-08-31 in New York: out)
 *   EV-506 not_escalated at 2026-10-01T02:00Z (2026-09-30 in New York: in)
 * In period: 7 decisions; dispositions 5 (3 assigned, 2 not escalated);
 * returns 2.
 */
function decisionSet() {
  return [
    evaluation('EV-501', {
      status: 'assigned_ops',
      versions: [version(1), version(2, { reasonKey: 'rework_resubmitted' })],
      reviewDecisions: [decision('returned_for_rework', 1, noon('2026-09-02')), decision('assigned_to_operations', 2, noon('2026-09-04'))],
    }),
    evaluation('EV-502', { reviewDecisions: [decision('not_escalated', 1, noon('2026-09-05'))], closure: closure('not_escalated', noon('2026-09-05')) }),
    evaluation('EV-503', {
      status: 'assigned_ops',
      versions: [version(1), version(2, { reasonKey: 'admin_reopened' })],
      reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-09-06')), decision('assigned_to_operations', 2, noon('2026-09-20'))],
    }),
    evaluation('EV-504', { status: 'returned', reviewDecisions: [decision('returned_for_rework', 1, noon('2026-09-08'))] }),
    evaluation('EV-505', { reviewDecisions: [decision('not_escalated', 1, '2026-09-01T03:00:00.000Z')], closure: closure('not_escalated', '2026-09-01T03:00:00.000Z') }),
    evaluation('EV-506', { reviewDecisions: [decision('not_escalated', 1, '2026-10-01T02:00:00.000Z')], closure: closure('not_escalated', '2026-10-01T02:00:00.000Z') }),
  ];
}

describe('review.decisions', () => {
  // @spec RPT-REVIEW-001
  it('counts review decisions dated in the period by decision date in the program zone', () => {
    expect(figure('review.decisions', {}, decisionSet())).toMatchObject({ unit: 'count', value: 7 });
    expect(figure('review.decisions', {}, decisionSet(), { period: AUGUST }).value).toBe(1);
  });

  // @spec RPT-REVIEW-001
  it('drills to the decision events with evaluation, round, decision, decided at and decided by', () => {
    const set = decisionSet();
    const rows = drill('review.decisions', {}, 'population', set);
    expect(rows).toHaveLength(7);
    const ev502 = set.find((e) => e.id === 'EV-502').reviewDecisions[0];
    expect(rows.find((r) => r.evaluationId === 'EV-502')).toMatchObject({
      id: ev502.id,
      evaluationId: 'EV-502',
      decision: 'not_escalated',
      decidedAtIso: noon('2026-09-05'),
      decidedByUserId: USERS.qaLead.id,
    });
    const rounds = rows
      .filter((r) => r.evaluationId === 'EV-501')
      .sort((a, b) => a.decidedAtIso.localeCompare(b.decidedAtIso))
      .map((r) => [r.decision, r.round]);
    expect(rounds).toEqual([
      ['returned_for_rework', 1],
      ['assigned_to_operations', 2],
    ]);
  });
});

describe('review.escalation_rate', () => {
  // @spec RPT-REVIEW-002
  it('divides Assign to Operations decisions by dispositions in the period, with both event lists', () => {
    const value = figure('review.escalation_rate', {}, decisionSet());
    expect(value).toMatchObject({ unit: 'rate', numerator: 3, denominator: 5 });
    expect(value.drill.parts).toEqual(['numerator', 'denominator']);
    expect(decisionKeysOf(drill('review.escalation_rate', {}, 'numerator', decisionSet()))).toEqual([
      `EV-501 assigned_to_operations ${noon('2026-09-04')}`,
      `EV-503 assigned_to_operations ${noon('2026-09-06')}`,
      `EV-503 assigned_to_operations ${noon('2026-09-20')}`,
    ]);
    expect(drill('review.escalation_rate', {}, 'denominator', decisionSet())).toHaveLength(5);
  });

  // @spec RPT-REVIEW-003
  it('leaves returned_for_rework decisions out of both numerator and denominator', () => {
    expect(drill('review.escalation_rate', {}, 'denominator', decisionSet()).some((r) => r.decision === 'returned_for_rework')).toBe(false);
    const returnsOnly = [evaluation('EV-510', { status: 'returned', reviewDecisions: [decision('returned_for_rework', 1, noon('2026-09-10'))] })];
    expect(figure('review.escalation_rate', {}, returnsOnly)).toMatchObject({ numerator: 0, denominator: 0, value: null });
  });

  // @spec RPT-REVIEW-004
  it('labels its denominator as dispositions', () => {
    expect(METRICS['review.escalation_rate'].label).toBe('Escalated to Operations');
    expect(figure('review.escalation_rate', {}, decisionSet()).display).toBe('60% (3 of 5 dispositions)');
  });

  // @spec RPT-REVIEW-005
  it('counts each decision event, so an evaluation reopened and dispositioned again contributes each decision', () => {
    expect(drill('review.escalation_rate', {}, 'numerator', decisionSet()).filter((r) => r.evaluationId === 'EV-503')).toHaveLength(2);
    expect(drill('review.escalation_rate', {}, 'denominator', decisionSet()).filter((r) => r.evaluationId === 'EV-503')).toHaveLength(2);
  });
});

describe('review.return_rate', () => {
  // @spec RPT-REVIEW-006
  it('divides returned_for_rework decisions by all decisions in the period, with both event lists', () => {
    expect(figure('review.return_rate', {}, decisionSet())).toMatchObject({ unit: 'rate', numerator: 2, denominator: 7 });
    expect(decisionKeysOf(drill('review.return_rate', {}, 'numerator', decisionSet()))).toEqual([
      `EV-501 returned_for_rework ${noon('2026-09-02')}`,
      `EV-504 returned_for_rework ${noon('2026-09-08')}`,
    ]);
    expect(drill('review.return_rate', {}, 'denominator', decisionSet())).toHaveLength(7);
  });

  // @spec RPT-REVIEW-007
  it('computes workflow rates from events, never from the latest decision or the current status', () => {
    // EV-501 is now assigned_ops (latest decision: assigned) yet its return
    // still counts; EV-503's two dispositions both count; only EV-504 is
    // currently returned.
    const set = decisionSet();
    expect(set.filter((e) => e.status === 'returned')).toHaveLength(1);
    expect(figure('review.return_rate', {}, set).numerator).toBe(2);
    expect(figure('review.escalation_rate', {}, set).numerator).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Coaching closures and returns

/**
 * Coaching closures (period September 2026):
 *   EV-601 assigned 09-01, accepted 09-10, no return              -> first pass
 *   EV-602 assigned 09-02, returned 09-05, accepted 09-12         -> 1 return
 *   EV-603 assigned 09-01, accepted 09-05 (C1, prior), reopened 09-08
 *          (an administrative_reopening coaching entry), assigned 09-09,
 *          returned 09-11, accepted 09-15 (C2, current)
 *                                       C1 -> first pass, C2 -> 1 return
 *   EV-604 assigned 08-25, returned 08-28, accepted 08-30 (prior, August),
 *          reopened 09-01, assigned 09-03, accepted 09-06 (current)
 *                                       current -> first pass (the return is
 *                                       before the latest assignment)
 *   EV-605 closed not_escalated 09-07 (not a coaching closure)
 * In period: 5 closures, 3 first pass; returns in period 2 (EV-602, EV-603).
 */
function closureSet() {
  const c603prior = closure('coaching_accepted', noon('2026-09-05'));
  const c604prior = closure('coaching_accepted', noon('2026-08-30'));
  return {
    c603prior,
    evaluations: [
      evaluation('EV-601', { reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-09-01'))], closure: closure('coaching_accepted', noon('2026-09-10')) }),
      evaluation('EV-602', {
        reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-09-02'))],
        coachingHistory: [coachingReturn(noon('2026-09-05'))],
        closure: closure('coaching_accepted', noon('2026-09-12')),
      }),
      evaluation('EV-603', {
        versions: [version(1), version(2, { reasonKey: 'admin_reopened' })],
        reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-09-01')), decision('assigned_to_operations', 2, noon('2026-09-09'))],
        coachingHistory: [coachingReturn(noon('2026-09-08'), 'administrative_reopening'), coachingReturn(noon('2026-09-11'))],
        administrativeReopenings: [reopening(c603prior, noon('2026-09-08'))],
        closure: closure('coaching_accepted', noon('2026-09-15')),
      }),
      evaluation('EV-604', {
        versions: [version(1), version(2, { reasonKey: 'admin_reopened' })],
        reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-08-25')), decision('assigned_to_operations', 2, noon('2026-09-03'))],
        coachingHistory: [coachingReturn(noon('2026-08-28'))],
        administrativeReopenings: [reopening(c604prior, noon('2026-09-01'))],
        closure: closure('coaching_accepted', noon('2026-09-06')),
      }),
      evaluation('EV-605', { reviewDecisions: [decision('not_escalated', 1, noon('2026-09-07'))], closure: closure('not_escalated', noon('2026-09-07')) }),
    ],
  };
}

describe('coaching.first_pass_acceptance', () => {
  // @spec RPT-REVIEW-008
  it('divides closures with no return since the latest Assign to Operations by closures in the period, each closure separately', () => {
    expect(figure('coaching.first_pass_acceptance', {}, closureSet().evaluations)).toMatchObject({ unit: 'rate', numerator: 3, denominator: 5 });
  });

  // @spec RPT-REVIEW-008
  it('counts a return at the same instant as the latest Assign to Operations as part of that cycle', () => {
    // A frozen clock gives the assignment, the return and the closure one instant.
    const at = noon('2026-09-10');
    const tied = evaluation('EV-606', {
      reviewDecisions: [decision('assigned_to_operations', 1, at)],
      coachingHistory: [coachingReturn(at)],
      closure: closure('coaching_accepted', at),
    });
    expect(figure('coaching.first_pass_acceptance', {}, [tied])).toMatchObject({ numerator: 0, denominator: 1 });
    expect(drill('coaching.first_pass_acceptance', {}, 'denominator', [tied]).map((r) => r.returnCount)).toEqual([1]);
  });

  // @spec RPT-REVIEW-008
  it('dates a prior closure by its own atIso', () => {
    // August holds only EV-604's prior closure (with a return after its assignment).
    expect(figure('coaching.first_pass_acceptance', {}, closureSet().evaluations, { period: AUGUST })).toMatchObject({ numerator: 0, denominator: 1 });
  });

  // @spec RPT-REVIEW-009
  it('drills to closure lists, one row per closure with its return count', () => {
    const { evaluations, c603prior } = closureSet();
    const denominator = drill('coaching.first_pass_acceptance', {}, 'denominator', evaluations);
    expect(denominator).toHaveLength(5);
    expect(denominator.map((r) => `${r.evaluationId}:${r.returnCount}`).sort()).toEqual(['EV-601:0', 'EV-602:1', 'EV-603:0', 'EV-603:1', 'EV-604:0']);
    expect(new Set(denominator.map((r) => r.id)).size).toBe(5);
    expect(denominator.find((r) => r.id === c603prior.id).returnCount).toBe(0);

    const numerator = drill('coaching.first_pass_acceptance', {}, 'numerator', evaluations);
    expect(numerator.map((r) => r.evaluationId).sort()).toEqual(['EV-601', 'EV-603', 'EV-604']);
    expect(numerator.every((r) => r.returnCount === 0)).toBe(true);
  });
});

describe('coaching.returns', () => {
  // @spec RPT-REVIEW-010
  it('counts coaching returns dated in the period, drilling to them with their reason', () => {
    const { evaluations } = closureSet();
    // The administrative_reopening entry on EV-603 is not a return; EV-604's return is in August.
    expect(figure('coaching.returns', {}, evaluations)).toMatchObject({ unit: 'count', value: 2 });
    const rows = drill('coaching.returns', {}, 'population', evaluations);
    expect(rows.map((r) => [r.evaluationId, r.endedAtIso, r.endedReason]).sort()).toEqual([
      ['EV-602', noon('2026-09-05'), RETURN_REASON],
      ['EV-603', noon('2026-09-11'), RETURN_REASON],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Score change after coaching

/** An instant after every encounter of the score change set. */
const LATE_NOW = '2026-10-20T16:00:00.000Z';

/**
 * CN_B's coaching was accepted at 2026-09-16T02:00Z, which is 2026-09-15 in
 * the evaluation's frozen zone (New York). Counted CN_B evaluations:
 *   before (08-16 to 09-14): EV-701 50, EV-702 60, EV-703 70, EV-704 80 -> 65
 *   after  (09-16 to 10-15): EV-705 90, EV-706 80, EV-707 85            -> 85
 *   EV-708 0 on 10-16: day 31 in New York (out); day 30 under a UTC key
 *   EV-709 CN_A, EV-710 CN_B not counted: never included
 */
function scoreChangeSet() {
  const scored = (id, encounterDate, score, { careNavigatorId = CN_B, ...extra } = {}) =>
    evaluation(id, { versions: [version(1, { score, careNavigatorId, mrn: `TST-${id.slice(3)}-0001`, encounterLocal: `${encounterDate}T10:00` })], ...extra });
  return [
    scored('EV-701', '2026-09-01', 50, {
      reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-09-03'))],
      closure: closure('coaching_accepted', '2026-09-16T02:00:00.000Z'),
    }),
    scored('EV-702', '2026-09-03', 60),
    scored('EV-703', '2026-09-05', 70),
    scored('EV-704', '2026-09-08', 80),
    scored('EV-705', '2026-09-20', 90),
    scored('EV-706', '2026-09-25', 80),
    scored('EV-707', '2026-10-01', 85),
    scored('EV-708', '2026-10-16', 0),
    scored('EV-709', '2026-09-20', 10, { careNavigatorId: CN_A }),
    scored('EV-710', '2026-09-22', 0, { status: 'submitted' }),
  ];
}

describe('coaching.score_change_after', () => {
  // @spec RPT-REVIEW-011
  it('is the mean counted score in the 30 days after the closure date key minus the 30 days before', () => {
    expect(figure('coaching.score_change_after', { careNavigatorId: CN_B }, scoreChangeSet(), { now: LATE_NOW }).value).toBe(20);
  });

  // @spec RPT-REVIEW-011
  it('drills to both evaluation lists', () => {
    const set = scoreChangeSet();
    const side = (group) => evaluationIdsOf(drill('coaching.score_change_after', { careNavigatorId: CN_B }, 'population', set, { group, now: LATE_NOW }));
    expect(side('before')).toEqual(['EV-701', 'EV-702', 'EV-703', 'EV-704']);
    expect(side('after')).toEqual(['EV-705', 'EV-706', 'EV-707']);
  });

  // @spec RPT-REVIEW-011
  it('leaves the closure day out of both windows and bounds the before window at day -30', () => {
    const scored = (id, encounterDate) => evaluation(id, { versions: [version(1, { score: 70, careNavigatorId: CN_B, mrn: `TST-${id.slice(3)}-0001`, encounterLocal: `${encounterDate}T10:00` })] });
    // The closure of EV-701 is dated 2026-09-15 (02:00 UTC on 09-16 is 22:00 on 09-15 in New York).
    const set = [...scoreChangeSet(), scored('EV-711', '2026-09-15'), scored('EV-712', '2026-08-16'), scored('EV-713', '2026-08-15'), scored('EV-714', '2026-10-15'), scored('EV-715', '2026-10-16')];
    const side = (group) => evaluationIdsOf(drill('coaching.score_change_after', { careNavigatorId: CN_B }, 'population', set, { group, now: LATE_NOW }));
    expect(side('before')).toEqual(['EV-701', 'EV-702', 'EV-703', 'EV-704', 'EV-712']);
    expect(side('after')).toEqual(['EV-705', 'EV-706', 'EV-707', 'EV-714']);
    for (const outside of ['EV-711', 'EV-713', 'EV-715']) {
      expect([...side('before'), ...side('after')], outside).not.toContain(outside);
    }
  });

  // @spec RPT-REVIEW-011
  it('uses the latest accepted closure of the Care Navigator dated in the period, and none dated outside it', () => {
    // A second, earlier accepted closure in September (2026-09-05): the windows still follow the 09-15 closure.
    const earlier = evaluation('EV-716', {
      versions: [version(1, { score: 75, careNavigatorId: CN_B, mrn: 'TST-716-0001', encounterLocal: '2026-08-28T10:00' })],
      reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-09-01'))],
      closure: closure('coaching_accepted', noon('2026-09-05')),
    });
    const set = [...scoreChangeSet(), earlier];
    const side = (group, period) => evaluationIdsOf(drill('coaching.score_change_after', { careNavigatorId: CN_B }, 'population', set, { group, period, now: LATE_NOW }));
    // EV-704 (09-08) is before the 09-15 closure; it would be after the 09-05 one.
    expect(side('before')).toEqual(['EV-701', 'EV-702', 'EV-703', 'EV-704', 'EV-716']);
    expect(side('after')).toEqual(['EV-705', 'EV-706', 'EV-707']);
    expect(figure('coaching.score_change_after', { careNavigatorId: CN_B }, set, { now: LATE_NOW }).value).toBe(85 - 67);
    // August holds no closure of CN_B: the September closures are not used.
    const august = figure('coaching.score_change_after', { careNavigatorId: CN_B }, set, { period: AUGUST, now: LATE_NOW });
    expect(august).toMatchObject({ value: null, n: 0 });
    expect(side('before', AUGUST)).toEqual([]);
    expect(side('after', AUGUST)).toEqual([]);
  });

  // @spec RPT-REVIEW-011, RPT-PERIOD-006
  it('dates the closure in the period in the program zone and builds the windows from its date in the evaluation zone', () => {
    // 03:30 UTC on 2026-09-01 is 23:30 on 08-31 in New York (the program zone) and 04:30 on 09-01 in London (the evaluation zone).
    const LONDON = 'Europe/London';
    const scored = (id, encounterDate, score, extra = {}) =>
      evaluation(id, { versions: [version(1, { score, careNavigatorId: CN_A, timezone: LONDON, mrn: `TST-${id.slice(3)}-0001`, encounterLocal: `${encounterDate}T10:00` })], ...extra });
    const set = [
      scored('EV-721', '2026-08-20', 40, { reviewDecisions: [decision('assigned_to_operations', 1, noon('2026-08-25'))], closure: closure('coaching_accepted', '2026-09-01T03:30:00.000Z') }),
      scored('EV-722', '2026-08-31', 50),
      scored('EV-723', '2026-09-01', 60),
      scored('EV-724', '2026-09-02', 70),
    ];
    const side = (group, period) => evaluationIdsOf(drill('coaching.score_change_after', { careNavigatorId: CN_A }, 'population', set, { group, period, now: LATE_NOW }));
    // In August by the program zone, so not in September.
    expect(figure('coaching.score_change_after', { careNavigatorId: CN_A }, set, { now: LATE_NOW }).n).toBe(0);
    const august = figure('coaching.score_change_after', { careNavigatorId: CN_A }, set, { period: AUGUST, now: LATE_NOW });
    expect(august.n).toBe(3);
    expect(august.basis.timezoneRule).toBe('program_timezone');
    // The windows turn on 09-01, the London date: 08-31 is before, 09-01 is the closure day, 09-02 is after.
    expect(side('before', AUGUST)).toEqual(['EV-721', 'EV-722']);
    expect(side('after', AUGUST)).toEqual(['EV-724']);
  });

  // @spec RPT-REVIEW-012
  it('is null, displayed No data, when either side has fewer than 3 evaluations', () => {
    const set = scoreChangeSet().filter((e) => e.id !== 'EV-706' && e.id !== 'EV-707');
    const value = figure('coaching.score_change_after', { careNavigatorId: CN_B }, set, { now: LATE_NOW });
    expect(value.value).toBeNull();
    expect(value.display).toMatch(/^No data/);
  });
});

// ---------------------------------------------------------------------------
// Time to submit

/** Submitted evaluations with EVAL's call-to-first-submission lag. */
function timeToSubmitSet() {
  const submitted = (id, encounterDate, hours, extra = {}) =>
    evaluation(id, { versions: [version(1, { mrn: `TST-${id.slice(3)}-0001`, encounterLocal: `${encounterDate}T10:00` })], timeToSubmitBusinessHours: hours, ...extra });
  return [
    submitted('EV-801', '2026-09-03', 4),
    submitted('EV-802', '2026-09-07', 10, { status: 'submitted' }),
    submitted('EV-803', '2026-09-09', 1, { status: 'returned' }),
    submitted('EV-804', '2026-09-11', null, { status: 'draft', versions: [], submittedAtIso: null }),
    submitted('EV-805', '2026-08-20', 50),
  ];
}

describe('submission.time_to_submit', () => {
  // @spec RPT-REVIEW-013
  it('gives the median and the mean over submitted evaluations dated in the period, drilling to their values', () => {
    const set = timeToSubmitSet();
    expect(figure('submission.time_to_submit', { statistic: 'median' }, set)).toMatchObject({ unit: 'hours', value: 4, n: 3 });
    expect(figure('submission.time_to_submit', { statistic: 'mean' }, set)).toMatchObject({ unit: 'hours', value: 5, n: 3 });
    const rows = drill('submission.time_to_submit', { statistic: 'median' }, 'population', set);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.timeToSubmitBusinessHours]))).toEqual({ 'EV-801': 4, 'EV-802': 10, 'EV-803': 1 });
  });

  // @spec RPT-REVIEW-014
  it('is labelled Call to first submission', () => {
    expect(METRICS['submission.time_to_submit'].label).toBe('Call to first submission');
  });

  // @spec RPT-REVIEW-015
  it('is not the QAS Submission SLA, which sla.stage_compliance reports over attempts', () => {
    const timeToSubmit = METRICS['submission.time_to_submit'];
    const stageCompliance = METRICS['sla.stage_compliance'];
    expect(stageCompliance).toBeDefined();
    expect(stageCompliance.unit).toBe('rate');
    expect(timeToSubmit.unit).toBe('hours');
    expect(stageCompliance.population).not.toBe(timeToSubmit.population);
    expect(timeToSubmit.label).not.toMatch(/SLA|timeliness/i);
  });

  // @spec RPT-REVIEW-016
  it('uses the recalculated value and the new encounter date key after a returned evaluation is resubmitted with a changed encounter', () => {
    // Submitted with an encounter of 2026-08-28 (30 business hours), returned,
    // and resubmitted with the encounter changed to 2026-09-04; EVAL
    // recalculated the lag to 6 business hours (EVAL-REC-028).
    const resubmitted = {
      ...evaluation('EV-901', {
        status: 'submitted',
        versions: [
          version(1, { mrn: 'TST-0901-0001', encounterLocal: '2026-08-28T10:00' }),
          version(2, { mrn: 'TST-0901-0001', encounterLocal: '2026-09-04T10:00', reasonKey: 'rework_resubmitted' }),
        ],
        reviewDecisions: [decision('returned_for_rework', 1, noon('2026-09-08'))],
        timeToSubmitBusinessHours: 6,
      }),
      timeToSubmitHistory: [30],
      encounterCorrectionHistory: [
        {
          id: his(next()),
          priorLocal: '2026-08-28T10:00',
          correctedLocal: '2026-09-04T10:00',
          reason: 'Encounter time changed during rework.',
          actorUserId: USERS.qas.id,
          actorRole: 'qas',
          correctedAtIso: noon('2026-09-10'),
          workflowContext: 'qas_rework',
          relatedVersionNumber: 2,
          priorTimeToSubmitBusinessHours: 30,
          recalculatedTimeToSubmitBusinessHours: 6,
        },
      ],
    };

    expect(figure('submission.time_to_submit', { statistic: 'median' }, [resubmitted])).toMatchObject({ value: 6, n: 1 });
    expect(figure('submission.time_to_submit', { statistic: 'mean' }, [resubmitted]).value).toBe(6);
    const rows = drill('submission.time_to_submit', { statistic: 'median' }, 'population', [resubmitted]);
    expect(rows).toEqual([expect.objectContaining({ id: 'EV-901', encounterDate: '2026-09-04', timeToSubmitBusinessHours: 6 })]);
    expect(figure('submission.time_to_submit', { statistic: 'median' }, [resubmitted], { period: AUGUST }).n).toBe(0);
  });
});
