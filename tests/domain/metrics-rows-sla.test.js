// The `sla` field of evaluation drill rows in the shared reporting module
// (src/domain/metrics/rows.js through src/domain/metrics.js drillRows; build
// slice 7, sub-slice 7c, area C3; decision G167, the reporting half of
// slice-4 finding C14): each evaluation row carries `sla`, SLA's attempt view
// of the evaluation's one open attempt at the figure's `asOfIso`, or null
// when the row has no single open attempt (the `no_open_attempt` and
// `multiple_open_attempts` Data issue buckets), so the drill page can draw
// the row's SLA cell as `SlaChip` compact at the instant the row was counted.
//
// Staged under tests/_pending/slice7/domain/; the 7c pre-flight moves it to
// tests/domain/ (decision G173), so the imports below are relative to that
// final place.
//
// Expected behavior comes from decision G167 of
// docs/research/slice7/decisions-7.md (option a: rows.js adds `sla`, the open
// attempt's view or null, to evaluation drill rows), the reporting design
// (Drill rows; "Evaluation instant": drill rows are recomputed at the
// figure's `asOfIso`) and the SLA design (Read Access: the one open-attempt
// shape `attemptView(attempt, now, directory)`, its `liveState` taken at
// `now`, its `missingOwnerReason` read against the user directory).
//
// Spec IDs: G167's new RPT-DRILL spec is added to reporting-specs.md by the
// 7c pre-flight; until its ID exists these tests cite RPT-DRILL-013 (the
// evaluation row's SLA live state), and the pre-flight adds the new ID to
// their annotations.
//
// Fixtures: tests/helpers/server/rpt-domain-fixtures.js (rptEvaluation,
// rptAttempt, snapshotOf, drillAt at AS_OF_ISO, Monday 2026-10-05 10:00 in
// New York). The rows come from the work count `queue.awaiting_review`,
// whose population is every live submitted evaluation and whose drill rows
// are evaluation rows.
//
// Vitest project 'server' (node environment). Test data only: every name,
// MRN and identifier is made up.
import { describe, expect, it } from 'vitest';

import { attemptLiveState, attemptView } from '../../src/domain/sla.js';

import { actorOf, AS_OF_ISO, drillAt, rptAttempt, rptEvaluation, rptVersion, snapshotOf, USERS } from '../helpers/server/rpt-domain-fixtures.js';

const MINUTE_MS = 60 * 1000;

/** AS_OF_ISO moved by whole minutes. */
function at(minutes) {
  return new Date(Date.parse(AS_OF_ISO) + minutes * MINUTE_MS).toISOString();
}

/** A QA Lead review attempt that is Due Soon at AS_OF_ISO and overdue three hours later. */
function dueSoonReview(n, owners = []) {
  return rptAttempt({ n, stageType: 'qa_lead_review', owners, startedAtIso: at(-360), dueSoonAtIso: at(-60), deadlineIso: at(120), followUpAtIso: at(1560) });
}

function submitted(n, slaAttempts) {
  return rptEvaluation({
    id: `EV-${n}`,
    status: 'submitted',
    versions: [rptVersion(1, { effectiveSeverity: 'meets_standard' })],
    slaAttempts,
  });
}

/** The one open attempt, pool owned. */
const SINGLE_POOL = submitted(7101, [dueSoonReview(71011)]);
/** The one open attempt, moved from the pool to a named QA Lead. */
const SINGLE_NAMED = submitted(7102, [dueSoonReview(71021, [USERS.qaLead.id])]);
/** An earlier closed attempt and the open one: the view is the open one's. */
const AFTER_CLOSED = submitted(7103, [
  rptAttempt({ n: 71031, stageType: 'qa_lead_review', startedAtIso: at(-10080), dueSoonAtIso: at(-9900), deadlineIso: at(-9800), followUpAtIso: at(-8400), closedAtIso: at(-9850) }),
  { ...dueSoonReview(71032), attemptNumber: 2 },
]);
/** Every attempt closed: Data issue, no open attempt. */
const NONE_OPEN = submitted(7104, [
  rptAttempt({ n: 71041, stageType: 'qa_lead_review', startedAtIso: at(-600), dueSoonAtIso: at(-300), deadlineIso: at(-100), followUpAtIso: at(1300), closedAtIso: at(-200) }),
]);
/** Two open attempts: Data issue, several open attempts. */
const TWO_OPEN = submitted(7105, [dueSoonReview(71051), { ...dueSoonReview(71052), attemptNumber: 2 }]);

const SNAPSHOT = snapshotOf({ evaluations: [SINGLE_POOL, SINGLE_NAMED, AFTER_CLOSED, NONE_OPEN, TWO_OPEN] });

const openOf = (evaluation) => evaluation.slaAttempts.filter((a) => a.closedAtIso == null);

function rowsAt(now, actorKey = 'qaLead') {
  const rows = drillAt({ key: 'queue.awaiting_review', params: {}, part: 'population' }, SNAPSHOT, actorOf(actorKey), { now });
  return new Map(rows.map((row) => [row.id, row]));
}

describe('evaluation drill rows carry the open attempt as `sla`', () => {
  it('fixtures: the population holds every evaluation, each in the live state its name says', () => {
    const rows = rowsAt(AS_OF_ISO);
    expect([...rows.keys()].sort()).toEqual(['EV-7101', 'EV-7102', 'EV-7103', 'EV-7104', 'EV-7105']);
    for (const row of rows.values()) expect(row.rowType).toBe('evaluation');
    expect(rows.get('EV-7101').slaLiveState).toBe('due_soon');
    expect(rows.get('EV-7104').slaLiveState).toBe('no_open_attempt');
    expect(rows.get('EV-7105').slaLiveState).toBe('multiple_open_attempts');
  });

  // @spec RPT-DRILL-013, RPT-DRILL-035
  it("sets `sla` to SLA's attempt view of the one open attempt at the figure's asOfIso, read against the snapshot's user directory", () => {
    const rows = rowsAt(AS_OF_ISO);
    for (const evaluation of [SINGLE_POOL, SINGLE_NAMED, AFTER_CLOSED]) {
      const [open] = openOf(evaluation);
      const row = rows.get(evaluation.id);
      expect(Object.hasOwn(row, 'sla'), evaluation.id).toBe(true);
      expect(row.sla, evaluation.id).toEqual(attemptView(open, AS_OF_ISO, SNAPSHOT.users));
      expect(row.sla.attemptId, evaluation.id).toBe(open.id);
      expect(row.sla.liveState, `${evaluation.id} agrees with the row's bucket`).toBe(row.slaLiveState);
    }
    expect(rows.get('EV-7102').sla.currentOwner).toMatchObject({ ownerKind: 'user', ownerUserId: USERS.qaLead.id });
    expect(rows.get('EV-7101').sla.currentOwner).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead' });
  });

  // @spec RPT-DRILL-013, RPT-DRILL-035
  it("pins `sla` to the drill's instant, not to a later clock", () => {
    const later = at(180);
    expect(attemptLiveState(openOf(SINGLE_POOL)[0], later), 'the attempt is overdue three hours later').toBe('overdue');
    const atFigure = rowsAt(AS_OF_ISO).get('EV-7101');
    const atLater = rowsAt(later).get('EV-7101');
    expect(atFigure.sla.liveState).toBe('due_soon');
    expect(atLater.sla.liveState).toBe('overdue');
    expect(atLater.sla).toEqual(attemptView(openOf(SINGLE_POOL)[0], later, SNAPSHOT.users));
  });

  // @spec RPT-DRILL-013, RPT-DRILL-035
  it('sets `sla` to null for the no_open_attempt and multiple_open_attempts buckets, whose cell keeps its Data issue text', () => {
    const rows = rowsAt(AS_OF_ISO);
    for (const id of ['EV-7104', 'EV-7105']) {
      expect(Object.hasOwn(rows.get(id), 'sla'), id).toBe(true);
      expect(rows.get(id).sla, id).toBeNull();
    }
  });

  // @spec RPT-DRILL-013, RPT-DRILL-035
  it('returns the same `sla` to the Administrator as to the QA Lead', () => {
    const lead = rowsAt(AS_OF_ISO, 'qaLead');
    const admin = rowsAt(AS_OF_ISO, 'admin');
    expect([...admin.keys()].sort()).toEqual([...lead.keys()].sort());
    for (const id of lead.keys()) expect(admin.get(id).sla, id).toEqual(lead.get(id).sla);
  });
});
