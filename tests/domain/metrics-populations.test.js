// Reporting populations in the shared reporting module (src/domain/metrics.js):
// `populationFor(key, snapshot, actor, params)` over the population world of
// tests/helpers/server/rpt-domain-fixtures.js, visibility through IAM's
// `canSee`, the Operational Personnel visibility rules, soft-deleted
// evaluations, the event populations, and recurrence case visibility in
// reporting and on the live update stream.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Reporting Model: Populations; Computation and Delivery),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility;
// Coaching Loop; Administrator reopen) and
// docs/intent/recurrence/recurrence-design.md (Visibility and Access:
// "canSeeRecurrenceCase(actor, case), which IAM's canSee, case lists, the
// live update stream, and reporting all use").
//
// Contract (each part read in one place, the fixtures helper):
//   - populationFor takes a catalog metric key and returns the rows of that
//     metric's population after visibility and before any period, program,
//     formula or bucket filter; evaluation rows carry the evaluation `id`,
//     event rows their own `id` and `evaluationId`, closure rows `atIso`,
//     transition rows `{ evaluationId, from, to, atIso }`;
//   - `params.page === 'me'` selects the My performance exception;
//   - the snapshot carries IAM's canSee (server/iam/visibility.js);
//   - the live-stream check drives the live hub's change filter
//     (server/live/sse.js `changesHandler`, the GET /api/changes fallback,
//     which filters each change with the same `refsFor` as the SSE stream).
// The probe key for each population is a slice-3 catalog key the design
// assigns to it (Populations table, "Used for").
//
// Test data only: every name, MRN and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { createManualClock } from '../../server/clock.js';
import { canSee } from '../../server/iam/visibility.js';
import { createChangeLog } from '../../server/live/change-log.js';
import { createEventBus } from '../../server/live/event-bus.js';
import { createLiveHub } from '../../server/live/sse.js';
import { METRICS } from '../../src/domain/metrics.js';
import { canSeeRecurrenceCase } from '../../src/domain/recurrence.js';
import { countedVersion } from '../../src/domain/workflow.js';

import {
  actorOf,
  AS_OF_ISO,
  attemptsOwnedBy,
  computeAt,
  countingSituations,
  deepFreeze,
  drillAt,
  evaluationIdsOf,
  idsOf,
  OTHER_PROGRAM_CODE,
  populationOf,
  populationWorld,
  PROGRAM_CODE,
  rptContent,
  rptEvaluation,
  rptVersion,
  resultEntry,
  sampleParamsFor,
  snapshotOf,
  STORE_EPOCH,
  USERS,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';

/** One probe key per population (reporting design, Populations table). */
const PROBE = Object.freeze({
  live: 'queue.my_coaching',
  submitted: 'evaluations.submitted',
  counted: 'quality.evaluations',
  decisions: 'review.escalation_rate',
  closures: 'coaching.first_pass_acceptance',
  returns: 'coaching.returns',
  attempts: 'sla.attempts',
  transitions: 'flow.transitions',
  cases: 'recur.active_by_tier',
});

const EVALUATION_PROBES = ['live', 'submitted', 'counted', 'decisions', 'closures', 'returns', 'attempts', 'transitions'];

function worldSnapshot(world = populationWorld()) {
  return snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
}

const live = (evaluations) => evaluations.filter((e) => e.deleted == null);
const inProgram = (evaluations, programCode = PROGRAM_CODE) => evaluations.filter((e) => e.programCode === programCode);

// ---------------------------------------------------------------------------

describe('reporting reads and never writes', () => {
  // @spec RPT-POP-001
  it('leaves every evaluation, SLA attempt and recurrence case unchanged while computing every population, figure and drill-down', () => {
    const world = populationWorld();
    const before = structuredClone({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
    deepFreeze(world.evaluations);
    deepFreeze(world.recurrenceCases);
    const snapshot = worldSnapshot(world);
    const keys = Object.keys(METRICS);
    for (const actorKey of ['qaLead', 'admin', 'opsA', 'qas', 'director']) {
      const actor = actorOf(actorKey);
      for (const key of keys) populationOf(key, snapshot, actor, {});
      populationOf('sla.attempts', snapshot, actor, { page: 'me' });
      const result = computeAt({ metrics: keys.map((key) => ({ key, params: sampleParamsFor(key) })), fromDate: '2026-09-01', toDate: '2026-10-05' }, snapshot, actor);
      result.values.forEach((value, i) => {
        for (const part of value.drill?.parts ?? []) drillAt({ key: keys[i], params: value.params, part, fromDate: '2026-09-01', toDate: '2026-10-05' }, snapshot, actor, { now: result.asOfIso });
      });
    }
    expect({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases }).toEqual(before);
  });
});

describe('figures come from the snapshot they are given', () => {
  // @spec RPT-POP-002
  it('computes figures and drill rows only from the passed committed snapshot, echoing its storeEpoch and storeRev and keeping no state between snapshots', () => {
    const actor = actorOf('qaLead');
    const world = populationWorld();
    const first = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases, storeRev: 500 });
    const extra = rptEvaluation({ id: 'EV-1299', status: 'closed', versions: [rptContent({ mrn: 'TST-1299-0001', encounterLocal: '2026-09-29T10:30' })] });
    const second = snapshotOf({ evaluations: [...structuredClone(world.evaluations), extra], recurrenceCases: world.recurrenceCases, storeRev: 501 });
    const countedHaven = live(inProgram(world.evaluations)).filter((e) => countedVersion(e) != null).length;

    const a = computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }] }, first, actor);
    expect([a.storeEpoch, a.storeRev]).toEqual([STORE_EPOCH, 500]);
    expect(a.values[0].value).toBe(countedHaven);

    const b = computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }] }, second, actor);
    expect([b.storeEpoch, b.storeRev]).toEqual([STORE_EPOCH, 501]);
    expect(b.values[0].value).toBe(countedHaven + 1);

    const again = computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }] }, first, actor);
    expect(again).toEqual(a);

    const clone = snapshotOf({ evaluations: structuredClone(world.evaluations), recurrenceCases: structuredClone(world.recurrenceCases), storeRev: 500 });
    expect(computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }] }, clone, actor)).toEqual(a);

    const rows = drillAt({ key: 'quality.evaluations', part: 'population' }, second, actor);
    expect(idsOf(rows)).toEqual([...live(inProgram(second.evaluations)).filter((e) => countedVersion(e) != null).map((e) => e.id)].sort());
  });
});

describe('visibility before any figure', () => {
  // @spec RPT-POP-004
  it('restricts every population of a QA Lead to the program in scope', () => {
    const snapshot = worldSnapshot();
    const havenLead = actorOf('qaLead');
    const novaLead = actorOf('qaLeadNova');
    for (const probe of EVALUATION_PROBES) {
      const havenIds = evaluationIdsOf(populationOf(PROBE[probe], snapshot, havenLead, {}));
      expect(havenIds, probe).not.toContain('EV-1214');
      expect(evaluationIdsOf(populationOf(PROBE[probe], snapshot, novaLead, {})).every((id) => id === 'EV-1214'), probe).toBe(true);
    }
    expect(evaluationIdsOf(populationOf(PROBE.live, snapshot, novaLead, {}))).toEqual(['EV-1214']);
    expect(valueOf('quality.evaluations', snapshot, novaLead).value).toBe(1);
  });

  // @spec RPT-POP-004, RPT-POP-023
  it('counts, on the My performance page, every SLA attempt whose ownership history names the QAS, including a draft reassigned to a colleague', () => {
    const world = populationWorld();
    const snapshot = worldSnapshot(world);
    const qas = actorOf('qas');
    const expected = attemptsOwnedBy(inProgram(world.evaluations), USERS.qas.id)
      .map((a) => a.id)
      .filter((id) => id !== world.ids.attempts.withdrawnWithContinuation)
      .sort();
    const mine = idsOf(populationOf(PROBE.attempts, snapshot, qas, { page: 'me' }));
    expect(mine).toEqual(expected);
    expect(mine).toContain(world.ids.attempts.reassignedDraft);
    expect(idsOf(populationOf(PROBE.attempts, snapshot, qas, {}))).not.toContain(world.ids.attempts.reassignedDraft);
  });

  // @spec RPT-POP-004, RPT-POP-017, RPT-POP-018
  it('counts, on the My performance page, every SLA attempt an Operational Personnel user owned, including evaluations reassigned away or reopened', () => {
    const world = populationWorld();
    const snapshot = worldSnapshot(world);
    const opsA = actorOf('opsA');
    const expected = attemptsOwnedBy(world.evaluations, USERS.opsA.id).map((a) => a.id).sort();
    expect(idsOf(populationOf(PROBE.attempts, snapshot, opsA, { page: 'me' }))).toEqual(expected);
    const visibleOnly = evaluationIdsOf(populationOf(PROBE.attempts, snapshot, opsA, {}));
    expect(visibleOnly).toEqual(['EV-1201', 'EV-1202', 'EV-1207']);
  });
});

describe('soft-deleted evaluations', () => {
  for (const actorKey of ['admin', 'qaLead']) {
    // @spec RPT-POP-005, RPT-POP-013
    it(`are in no population but the SLA attempts population (${actorKey})`, () => {
      const world = populationWorld();
      const snapshot = worldSnapshot(world);
      const actor = actorOf(actorKey);
      for (const probe of EVALUATION_PROBES.filter((p) => p !== 'attempts')) {
        expect(evaluationIdsOf(populationOf(PROBE[probe], snapshot, actor, {})), probe).not.toContain('EV-1211');
      }
      expect(idsOf(populationOf(PROBE.attempts, snapshot, actor, {}))).toContain(world.ids.attempts.deletedDraft);
    });
  }
});

describe('the evaluation populations', () => {
  // @spec RPT-POP-006
  it('defines Live evaluations as the visible, not soft-deleted evaluations in their current status', () => {
    const world = populationWorld();
    const snapshot = worldSnapshot(world);
    const rows = populationOf(PROBE.live, snapshot, actorOf('qaLead'), {});
    const expected = live(inProgram(world.evaluations));
    expect(idsOf(rows)).toEqual(expected.map((e) => e.id).sort());
    const statusById = Object.fromEntries(expected.map((e) => [e.id, e.status]));
    for (const row of rows) if (row.status !== undefined) expect(row.status, row.id).toBe(statusById[row.id]);
  });

  // @spec RPT-POP-006
  it('uses Live evaluations for work counts as of the evaluation instant: an evaluation reopened to QA Lead Review counts as awaiting review now', () => {
    const world = populationWorld();
    const snapshot = worldSnapshot(world);
    const rows = drillAt({ key: 'queue.awaiting_review', part: 'population' }, snapshot, actorOf('qaLead'));
    expect(idsOf(rows)).toEqual(['EV-1205', 'EV-1206', 'EV-1213']);
  });

  // @spec RPT-POP-007
  it('defines Submitted evaluations as the live evaluations whose submittedAtIso is set', () => {
    const world = populationWorld();
    const rows = populationOf(PROBE.submitted, worldSnapshot(world), actorOf('qaLead'), {});
    expect(idsOf(rows)).toEqual(live(inProgram(world.evaluations)).filter((e) => e.submittedAtIso != null).map((e) => e.id).sort());
    expect(idsOf(rows)).not.toContain('EV-1210');
  });

  // @spec RPT-POP-008
  it("defines Counted evaluations as the submitted evaluations whose EVAL countedVersion is not null", () => {
    const world = populationWorld();
    const rows = populationOf(PROBE.counted, worldSnapshot(world), actorOf('qaLead'), {});
    const expected = live(inProgram(world.evaluations)).filter((e) => e.submittedAtIso != null && countedVersion(e) != null).map((e) => e.id).sort();
    expect(idsOf(rows)).toEqual(expected);
    expect(idsOf(rows)).toEqual(expect.arrayContaining(['EV-1205', 'EV-1206']));
    expect(idsOf(rows)).not.toContain('EV-1213');
    expect(idsOf(rows)).not.toContain('EV-1216');
  });

  // @spec RPT-POP-009
  it('computes quality metrics over counted evaluations only, so a submitted evaluation awaiting validation moves no score, rating or classification', () => {
    const counted = rptEvaluation({
      id: 'EV-1281',
      status: 'closed',
      versions: [rptVersion(1, { score: 80, scoreClassification: 'medium', content: rptContent({ mrn: 'TST-1281-0001', results: { L1: resultEntry(3) } }) })],
    });
    const awaiting = rptEvaluation({
      id: 'EV-1282',
      status: 'submitted',
      versions: [rptVersion(1, { score: 20, scoreClassification: 'critical', content: rptContent({ mrn: 'TST-1282-0001', flags: ['RF-04'], results: { L1: resultEntry(1) } }) })],
    });
    const snapshot = snapshotOf({ evaluations: [counted, awaiting] });
    const lead = actorOf('qaLead');
    expect(valueOf('quality.evaluations', snapshot, lead).value).toBe(1);
    const avg = valueOf('quality.avg_score', snapshot, lead);
    expect([avg.value, avg.n]).toEqual([80, 1]);
    expect(valueOf('rubric.avg_rating', snapshot, lead, { params: { rubricCode: 'L1' } }).value).toBe(3);
    const mix = valueOf('quality.classification_mix', snapshot, lead, { params: { classification: 'medium' } });
    expect([mix.numerator, mix.denominator]).toEqual([1, 1]);
    expect(valueOf('quality.classification_mix', snapshot, lead, { params: { classification: 'critical' } }).numerator).toBe(0);
    expect(valueOf('quality.red_flag_rate', snapshot, lead).numerator).toBe(0);
    expect(valueOf('groundtruth.evaluations', snapshot, lead).value).toBe(1);
  });
});

describe('the event populations', () => {
  // @spec RPT-POP-010
  it('defines Review decisions as the reviewDecisions[] entries of live evaluations, each one row', () => {
    const world = populationWorld();
    const rows = populationOf(PROBE.decisions, worldSnapshot(world), actorOf('qaLead'), {});
    const expected = live(inProgram(world.evaluations)).flatMap((e) => e.reviewDecisions.map((d) => d.id)).sort();
    expect(idsOf(rows)).toEqual(expected);
    const decisionsOf1209 = rows.filter((r) => r.evaluationId === 'EV-1209');
    expect(decisionsOf1209).toHaveLength(2);
  });

  // @spec RPT-POP-011
  it('defines Coaching closures as the current and every prior coaching_accepted closure, each one event dated by its own atIso', () => {
    const world = populationWorld();
    const rows = populationOf(PROBE.closures, worldSnapshot(world), actorOf('qaLead'), {});
    const c = world.ids.closures;
    expect(idsOf(rows)).toEqual([c.ev1202, c.ev1206Prior, c.ev1207Prior, c.ev1207Current, c.ev1208Prior, c.ev1208Current].sort());
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[c.ev1207Prior].atIso).toBe('2026-09-25T15:00:00.000Z');
    expect(byId[c.ev1207Current].atIso).toBe('2026-09-30T15:00:00.000Z');
    expect(byId[c.ev1207Prior].evaluationId).toBe('EV-1207');
    expect(evaluationIdsOf(rows)).not.toContain('EV-1209');
  });

  // @spec RPT-POP-012
  it('defines Coaching returns as the coachingHistory[] entries ended returned_to_operations, leaving out entries ended by a reopening', () => {
    const world = populationWorld();
    const rows = populationOf(PROBE.returns, worldSnapshot(world), actorOf('qaLead'), {});
    expect(idsOf(rows)).toEqual([world.ids.returns.ev1204]);
    expect(rows[0].evaluationId).toBe('EV-1204');
  });

  // @spec RPT-POP-013
  it('defines SLA attempts as every attempt of every evaluation in scope, soft-deleted drafts included, leaving out only a withdrawn attempt with a restore continuation', () => {
    const world = populationWorld();
    const rows = populationOf(PROBE.attempts, worldSnapshot(world), actorOf('qaLead'), {});
    const expected = inProgram(world.evaluations)
      .flatMap((e) => e.slaAttempts.map((a) => a.id))
      .filter((id) => id !== world.ids.attempts.withdrawnWithContinuation)
      .sort();
    expect(idsOf(rows)).toEqual(expected);
    expect(idsOf(rows)).toContain(world.ids.attempts.deletedDraft);
    expect(idsOf(rows)).toContain(world.ids.attempts.continuation);
    expect(idsOf(rows)).not.toContain(world.ids.attempts.withdrawnWithContinuation);
  });

  // @spec RPT-POP-020
  it('defines Workflow transitions as one event per lifecycle transition read from the evaluation history, never from audit events', () => {
    const world = populationWorld();
    const ev1207 = world.evaluations.find((e) => e.id === 'EV-1207');
    const ev1204 = world.evaluations.find((e) => e.id === 'EV-1204');
    const ev1216 = world.evaluations.find((e) => e.id === 'EV-1216');
    const ev1109 = countingSituations().find((s) => s.evaluation.id === 'EV-1109').evaluation;
    const auditEvents = [
      { id: 'AUD-1', entityType: 'evaluation', entityId: 'EV-1207', code: 'evaluation.submitted', atIso: '2026-09-28T10:00:00.000Z' },
      { id: 'AUD-2', entityType: 'evaluation', entityId: 'EV-1207', code: 'evaluation.returned_for_rework', atIso: '2026-09-28T11:00:00.000Z' },
    ];
    const snapshot = snapshotOf({ evaluations: [ev1207, ev1204, ev1216, ev1109], auditEvents });
    const rows = populationOf(PROBE.transitions, snapshot, actorOf('qaLead'), {});
    const text = (evaluationId, from, to, atIso) => `${evaluationId} ${from}>${to} ${atIso}`;
    const [d1207a, d1207b] = ev1207.reviewDecisions;
    const expected = [
      text('EV-1207', 'draft', 'submitted', ev1207.versions[0].createdAtIso),
      text('EV-1207', 'submitted', 'assigned_ops', d1207a.decidedAtIso),
      text('EV-1207', 'assigned_ops', 'coaching_delivered', ev1207.coachingHistory[0].submittedAtIso),
      text('EV-1207', 'coaching_delivered', 'closed', ev1207.administrativeReopenings[0].priorClosure.atIso),
      text('EV-1207', 'closed', 'submitted', ev1207.administrativeReopenings[0].reopenedAtIso),
      text('EV-1207', 'submitted', 'assigned_ops', d1207b.decidedAtIso),
      text('EV-1207', 'assigned_ops', 'coaching_delivered', ev1207.coachingResponse.submittedAtIso),
      text('EV-1207', 'coaching_delivered', 'closed', ev1207.closure.atIso),
      text('EV-1204', 'draft', 'submitted', ev1204.versions[0].createdAtIso),
      text('EV-1204', 'submitted', 'assigned_ops', ev1204.reviewDecisions[0].decidedAtIso),
      text('EV-1204', 'assigned_ops', 'coaching_delivered', ev1204.coachingHistory[0].submittedAtIso),
      text('EV-1204', 'coaching_delivered', 'assigned_ops', ev1204.coachingHistory[0].endedAtIso),
      text('EV-1216', 'draft', 'submitted', ev1216.versions[0].createdAtIso),
      text('EV-1216', 'submitted', 'returned', ev1216.reviewDecisions[0].decidedAtIso),
      text('EV-1109', 'draft', 'submitted', ev1109.versions[0].createdAtIso),
      text('EV-1109', 'submitted', 'closed', ev1109.reviewDecisions[0].decidedAtIso),
      text('EV-1109', 'closed', 'returned', ev1109.administrativeReopenings[0].reopenedAtIso),
      text('EV-1109', 'returned', 'submitted', ev1109.versions[2].createdAtIso),
    ].sort();
    expect(rows.map((r) => text(r.evaluationId, r.from, r.to, r.atIso)).sort()).toEqual(expected);
  });
});

describe('Operational Personnel visibility', () => {
  const OPS_A_VISIBLE = ['EV-1201', 'EV-1202', 'EV-1207'];

  // @spec RPT-POP-015
  it('treats an evaluation whose assignedOpsUserId is the user as visible to that user', () => {
    const rows = populationOf(PROBE.live, worldSnapshot(), actorOf('opsA'), {});
    expect(idsOf(rows)).toContain('EV-1201');
    expect(idsOf(populationOf(PROBE.live, worldSnapshot(), actorOf('opsB'), {}))).toEqual(expect.arrayContaining(['EV-1203', 'EV-1204']));
  });

  // @spec RPT-POP-016
  it('treats a closed evaluation whose accepted coaching the user submitted as visible to that user', () => {
    const snapshot = worldSnapshot();
    const opsA = actorOf('opsA');
    expect(idsOf(populationOf(PROBE.live, snapshot, opsA, {}))).toContain('EV-1202');
    expect(evaluationIdsOf(populationOf(PROBE.closures, snapshot, opsA, {}))).toContain('EV-1202');
    expect(evaluationIdsOf(populationOf(PROBE.counted, snapshot, opsA, {}))).toContain('EV-1202');
  });

  // @spec RPT-POP-017
  it('excludes from every population of the previous assignee an evaluation reassigned away, returned to a different next owner or reopened by an Administrator', () => {
    const snapshot = worldSnapshot();
    const opsA = actorOf('opsA');
    for (const probe of EVALUATION_PROBES) {
      const ids = evaluationIdsOf(populationOf(PROBE[probe], snapshot, opsA, {}));
      for (const gone of ['EV-1203', 'EV-1204', 'EV-1205']) expect(ids, `${probe} ${gone}`).not.toContain(gone);
    }
  });

  // @spec RPT-POP-018
  it('excludes a coaching acceptance reopened by an Administrator until a later closure again accepts a response the user submitted', () => {
    const world = populationWorld();
    const snapshot = worldSnapshot(world);
    const opsA = actorOf('opsA');
    for (const probe of EVALUATION_PROBES) {
      const ids = evaluationIdsOf(populationOf(PROBE[probe], snapshot, opsA, {}));
      expect(ids, `${probe} EV-1206`).not.toContain('EV-1206');
      expect(ids, `${probe} EV-1208`).not.toContain('EV-1208');
    }
    const closures = idsOf(populationOf(PROBE.closures, snapshot, opsA, {}));
    expect(closures).toEqual([world.ids.closures.ev1202, world.ids.closures.ev1207Prior, world.ids.closures.ev1207Current].sort());
  });

  // @spec RPT-POP-019
  it('never grants visibility through opsAssigneeUserIds alone', () => {
    const world = populationWorld();
    const historyOnly = world.evaluations.filter((e) => e.opsAssigneeUserIds.includes(USERS.opsA.id)).map((e) => e.id);
    expect(historyOnly).toEqual(expect.arrayContaining(['EV-1203', 'EV-1204', 'EV-1205', 'EV-1206', 'EV-1208']));
    const snapshot = worldSnapshot(world);
    const opsA = actorOf('opsA');
    for (const probe of EVALUATION_PROBES) {
      const ids = evaluationIdsOf(populationOf(PROBE[probe], snapshot, opsA, {}));
      expect(ids.every((id) => OPS_A_VISIBLE.includes(id)), `${probe}: ${ids.join(', ')}`).toBe(true);
    }
    expect(idsOf(populationOf(PROBE.live, snapshot, opsA, {}))).toEqual(OPS_A_VISIBLE);
  });
});

describe('recurrence cases', () => {
  const ACTORS = ['admin', 'qas', 'qaLead', 'qaLeadNova', 'opsA', 'opsLead', 'director'];

  // @spec RPT-POP-014, RECUR-VIS-002
  it("defines Recurrence cases as the cases RECUR's canSeeRecurrenceCase lets the actor see", () => {
    const world = populationWorld();
    const snapshot = worldSnapshot(world);
    for (const key of ACTORS) {
      const actor = actorOf(key);
      const expected = world.recurrenceCases.filter((c) => canSeeRecurrenceCase(actor, c)).map((c) => c.id).sort();
      expect(idsOf(populationOf(PROBE.cases, snapshot, actor, {})), key).toEqual(expected);
    }
  });

  // @spec RECUR-VIS-011
  it("computes a Program Director's active cases by tier over routed cases only, and a QA Lead's over every case of the program", () => {
    const snapshot = worldSnapshot();
    const params = { tierKey: 'formal_retraining' };
    expect(valueOf('recur.active_by_tier', snapshot, actorOf('director'), { params }).value).toBe(1);
    expect(valueOf('recur.active_by_tier', snapshot, actorOf('opsLead'), { params }).value).toBe(1);
    expect(valueOf('recur.active_by_tier', snapshot, actorOf('qaLead'), { params }).value).toBe(2);
    expect(valueOf('recur.active_by_tier', snapshot, actorOf('director'), { params: { tierKey: 'targeted_coaching' } }).value).toBe(0);
    expect(valueOf('recur.active_by_tier', snapshot, actorOf('qaLead'), { params: { tierKey: 'targeted_coaching' } }).value).toBe(1);
    expect(valueOf('recur.active_by_tier', snapshot, actorOf('admin'), { params }).value).toBe(3);
  });

  // @spec RECUR-VIS-002
  it('filters a recurrenceCases ref on the live update stream per subscriber with the same role rule', () => {
    const world = populationWorld();
    const clock = createManualClock(AS_OF_ISO);
    const changeLog = createChangeLog({ clock, storeEpoch: STORE_EPOCH, storeRev: 0 });
    const hub = createLiveHub({ changeLog, bus: createEventBus(), canSee, clock, timings: { heartbeatMs: 60000 } });
    const changes = world.recurrenceCases.map((c) => ({
      collection: 'recurrenceCases',
      id: c.id,
      version: c.version,
      op: 'updated',
      programCode: c.programCode,
      recipientUserId: null,
      visibleBefore: { programCode: c.programCode, recipientUserId: null },
      before: { ...c, version: c.version - 1 },
      after: c,
    }));
    changeLog.append({ storeRev: 1, atIso: AS_OF_ISO, changes });

    for (const key of ACTORS) {
      const actor = actorOf(key);
      let body = null;
      const res = {
        status() {
          return this;
        },
        json(payload) {
          body = payload;
        },
      };
      hub.changesHandler({ actor, query: { epoch: STORE_EPOCH, sinceRev: '0' } }, res, (error) => {
        throw error;
      });
      const received = body.data.changes.filter((ref) => ref.collection === 'recurrenceCases').map((ref) => ref.id).sort();
      const expected = world.recurrenceCases.filter((c) => canSeeRecurrenceCase(actor, c)).map((c) => c.id).sort();
      expect(received, key).toEqual(expected);
      expect(received, key).toEqual(idsOf(populationOf(PROBE.cases, worldSnapshot(world), actor, {})));
    }
  });
});

describe('the program of the world', () => {
  it('holds one evaluation and one case of the other program, so scope checks have something to exclude', () => {
    const world = populationWorld();
    expect(world.evaluations.filter((e) => e.programCode === OTHER_PROGRAM_CODE).map((e) => e.id)).toEqual(['EV-1214']);
    expect(world.recurrenceCases.filter((c) => c.programCode === OTHER_PROGRAM_CODE)).toHaveLength(1);
  });
});
