// @vitest-environment node
//
// Domain tests for SLA's invariant check (sub-slice 2d, area A5):
// `checkSlaInvariants(evaluation)` from src/domain/sla.js evaluated on one
// evaluation record at a time, and the closed set of attempt outcomes.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Attempt Model, Invariants INV-1 to INV-10 and the paragraph after
//     them (no unknown outcome, no `unknownSlaCases`);
//   - Outcome rules (completed at or before the deadline is compliant,
//     withdrawn at or before it is not_applicable, anything after it is
//     noncompliant; an open attempt is pending or noncompliant);
//   - Business-hour arithmetic, rule 5 (instants lie from
//     2000-01-01T00:00:00Z);
//   - Restore continuation (stage, number, chain root and timing copied);
//   - Code modules, Registration (one validation code per invariant,
//     `sla_inv_1` to `sla_inv_10`);
// and docs/intent/sla/sla-specs.md SLA-INV-004 to 012, 016, 018 to 023, 029.
//
// INV-5 and the "noncompliant is permanent" half of INV-6 compare a record
// with its committed predecessor, so they are exercised at commit in
// tests/server/sla/invariants-commit.test.js and
// tests/api/sla/invariants-commit.test.js. INV-7 (SLA-INV-017) is a property
// of EVAL's transactions, not of one record.
//
// Assumptions where no design fixes the detail:
//   - checkSlaInvariants returns an array of findings, each naming its code
//     in `invariant` (the key the INTEGRITY_VIOLATION carries in `details`)
//     with a PHI-free `message`; an evaluation that keeps every invariant
//     returns an empty array;
//   - INV-4's "ever been submitted" is read from `submittedAtIso` (EVAL: the
//     first submission instant);
//   - INV-8's upper bound (two years after the current time) needs the
//     current time, which checkSlaInvariants does not take, so only the
//     lower bound is asserted here;
//   - slaAttemptOutcome(attempt, now) takes `now` as an ISO instant.
//
// Each broken record breaks exactly one invariant, so the expected list of
// codes is exact (except INV-1, where two open attempts may also be read as
// a second INV-3 problem by an implementation; that case asserts inclusion).
//
// Test data only. Vitest project 'server' (node environment).

import { beforeEach, describe, expect, it } from 'vitest';

import { checkSlaInvariants, slaAttemptOutcome } from '../../src/domain/sla.js';

import {
  assignedOpsEvaluation,
  CALENDAR_SNAPSHOT_KEYS,
  closeAttempt,
  closedEvaluation,
  coachingDeliveredEvaluation,
  continuationOf,
  deletedDraftEvaluation,
  deletedMarker,
  draftWithOpenSubmission,
  draftWithoutAttempt,
  edited,
  evaluationRecord,
  invariantsOf,
  openAttempt,
  openAttemptsOf,
  ownershipEntry,
  reassignOpenAttempt,
  resetSlaRecordIds,
  restoredDraftEvaluation,
  returnedEvaluation,
  SLA_INVARIANT_CODES,
  SLA_OUTCOMES,
  SLA_USERS,
  slotTimes,
  submittedEvaluation,
  submittedLateEvaluation,
} from '../helpers/server/sla-invariant-records.js';

const EM_DASH = '\u2014';

beforeEach(() => {
  resetSlaRecordIds();
});

function check(evaluation) {
  return invariantsOf(checkSlaInvariants(evaluation));
}

const VALID_BY_STATUS = [
  ['draft without an attempt', draftWithoutAttempt],
  ['draft with its open qas_submission', draftWithOpenSubmission],
  ['submitted', submittedEvaluation],
  ['returned', returnedEvaluation],
  ['assigned_ops', assignedOpsEvaluation],
  ['coaching_delivered', coachingDeliveredEvaluation],
  ['closed', closedEvaluation],
  ['soft-deleted draft with its withdrawn qas_submission', deletedDraftEvaluation],
  ['restored draft with its continuation', restoredDraftEvaluation],
  ['submitted after a late, documented qas_submission', submittedLateEvaluation],
];

describe('checkSlaInvariants on records that keep every invariant', () => {
  // @spec SLA-INV-004, SLA-INV-005, SLA-INV-006, SLA-INV-007, SLA-INV-008, SLA-INV-009, SLA-INV-010, SLA-INV-011, SLA-INV-012
  it.each(VALID_BY_STATUS)('finds nothing on a %s', (_label, build) => {
    expect(checkSlaInvariants(build())).toEqual([]);
  });

  // @spec SLA-INV-004
  it('names every finding by one of sla_inv_1 to sla_inv_10 with a message free of the em dash', () => {
    const broken = edited(submittedEvaluation(), (e) => {
      e.slaAttempts.push(openAttempt({ stageType: 'qa_lead_review', day: 1, slot: 'am', attemptNumber: 2 }));
    });
    const findings = checkSlaInvariants(broken);
    expect(findings.length).toBeGreaterThanOrEqual(1);
    for (const finding of findings) {
      expect(SLA_INVARIANT_CODES).toContain(finding.invariant);
      expect(typeof finding.message).toBe('string');
      expect(finding.message.trim().length).toBeGreaterThan(0);
      expect(finding.message).not.toContain(EM_DASH);
    }
  });

  // @spec SLA-INV-004
  it('leaves its input unchanged', () => {
    const evaluation = submittedEvaluation({ slaAttempts: [] });
    const before = structuredClone(evaluation);
    checkSlaInvariants(evaluation);
    expect(evaluation).toEqual(before);
  });
});

describe('INV-1: at most one open attempt', () => {
  // @spec SLA-INV-004
  it('names sla_inv_1 for a draft with two open qas_submission attempts', () => {
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts.push(openAttempt({ stageType: 'qas_submission', day: 0, slot: 'pm', attemptNumber: 2 }));
    });
    expect(openAttemptsOf(evaluation)).toHaveLength(2);
    expect(check(evaluation)).toContain('sla_inv_1');
  });

  // @spec SLA-INV-004
  it('names sla_inv_1 for a submitted evaluation whose qas_submission was never closed', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      const submission = e.slaAttempts[0];
      Object.assign(submission, {
        closedAtIso: null,
        closureKind: null,
        closureReason: null,
        closedByUserId: null,
        outcome: null,
        breachDocumentationStatus: null,
      });
    });
    expect(check(evaluation)).toContain('sla_inv_1');
  });
});

describe('INV-2: no open attempt on a closed or soft-deleted evaluation', () => {
  // @spec SLA-INV-005
  it('names sla_inv_2 for a closed evaluation with an open qa_lead_review', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.status = 'closed';
      e.closedAtIso = '2026-10-06T14:00:00.000Z';
    });
    expect(check(evaluation)).toEqual(['sla_inv_2']);
  });

  // @spec SLA-INV-005
  it('names sla_inv_2 for a soft-deleted draft whose qas_submission is still open', () => {
    const evaluation = draftWithOpenSubmission({ deleted: deletedMarker() });
    expect(check(evaluation)).toEqual(['sla_inv_2']);
  });

  // @spec SLA-INV-005
  it('finds nothing on a soft-deleted draft that never had an attempt', () => {
    expect(checkSlaInvariants(draftWithoutAttempt({ deleted: deletedMarker() }))).toEqual([]);
  });
});

describe('INV-3: a live draft has the open qas_submission it started, and none before', () => {
  // @spec SLA-INV-006
  it('finds nothing on a live draft with no attempt', () => {
    expect(checkSlaInvariants(draftWithoutAttempt())).toEqual([]);
  });

  // @spec SLA-INV-006
  it('names sla_inv_3 for a live draft with an open attempt although no qas_submission ever opened', () => {
    const evaluation = draftWithoutAttempt({ slaAttempts: [openAttempt({ stageType: 'qa_lead_review', day: 0, slot: 'am' })] });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });

  // @spec SLA-INV-007
  it('keeps the open qas_submission valid whatever the current encounter value, cleared included', () => {
    const evaluation = draftWithOpenSubmission();
    evaluation.content.encounterLocal = null;
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });

  // @spec SLA-INV-007
  it('names sla_inv_3 for a live draft whose qas_submission was withdrawn and has no continuation', () => {
    const evaluation = edited(deletedDraftEvaluation(), (e) => {
      e.deleted = null;
    });
    expect(openAttemptsOf(evaluation)).toEqual([]);
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });

  // @spec SLA-INV-007
  it('names sla_inv_3 for a live draft whose only open attempt is a qas_rework after a qas_submission opened', () => {
    const evaluation = edited(deletedDraftEvaluation(), (e) => {
      e.deleted = null;
      e.slaAttempts.push(openAttempt({ stageType: 'qas_rework', day: 0, slot: 'pm' }));
    });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });
});

describe('INV-3: every later status has the open attempt of its stage', () => {
  // @spec SLA-INV-008
  it('names sla_inv_3 for a returned evaluation with no open qas_rework', () => {
    const evaluation = edited(returnedEvaluation(), (e) => {
      e.slaAttempts.pop();
    });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });

  // @spec SLA-INV-009
  it('names sla_inv_3 for a submitted evaluation with no open qa_lead_review', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.slaAttempts.pop();
    });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });

  // @spec SLA-INV-009
  it('names sla_inv_3 for a submitted evaluation whose open attempt is of another stage', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.slaAttempts[1].stageType = 'qas_rework';
      e.slaAttempts[1].effectiveSeveritySnapshot = null;
    });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });

  // @spec SLA-INV-010
  it('names sla_inv_3 for an assigned_ops evaluation whose open attempt is still the qa_lead_review', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.status = 'assigned_ops';
      e.assignedOpsUserId = SLA_USERS.ops.id;
      e.opsAssigneeUserIds = [SLA_USERS.ops.id];
    });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });

  // @spec SLA-INV-011
  it('names sla_inv_3 for a coaching_delivered evaluation whose open attempt is still the ops_coaching', () => {
    const evaluation = edited(assignedOpsEvaluation(), (e) => {
      e.status = 'coaching_delivered';
    });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });

  // @spec SLA-INV-011
  it('names sla_inv_3 for a coaching_delivered evaluation with no open attempt', () => {
    const evaluation = edited(coachingDeliveredEvaluation(), (e) => {
      e.slaAttempts.pop();
    });
    expect(check(evaluation)).toEqual(['sla_inv_3']);
  });
});

describe('INV-4: a submitted evaluation has a qas_submission attempt', () => {
  // @spec SLA-INV-012
  it('names sla_inv_4 for a closed evaluation that was submitted but has no qas_submission attempt', () => {
    const evaluation = edited(closedEvaluation(), (e) => {
      e.slaAttempts = e.slaAttempts.filter((a) => a.stageType !== 'qas_submission');
    });
    expect(evaluation.submittedAtIso).toBe('2026-10-05T16:00:00.000Z');
    expect(check(evaluation)).toEqual(['sla_inv_4']);
  });

  // @spec SLA-INV-012
  it('names sla_inv_4 for a submitted evaluation whose only attempt is the open qa_lead_review', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.slaAttempts = e.slaAttempts.filter((a) => a.stageType !== 'qas_submission');
    });
    expect(check(evaluation)).toEqual(['sla_inv_4']);
  });

  // @spec SLA-INV-012
  it('requires nothing of a draft that was never submitted', () => {
    expect(draftWithoutAttempt().submittedAtIso).toBeNull();
    expect(checkSlaInvariants(draftWithoutAttempt())).toEqual([]);
  });
});

describe('INV-6: a closed attempt stores the outcome its timestamps and closure kind give', () => {
  // @spec SLA-INV-016
  it.each([
    ['completed after the deadline, stored compliant', { kind: 'completed', atIso: '2026-10-06T15:00:00.000Z', stored: 'compliant' }],
    ['completed before the deadline, stored noncompliant', { kind: 'completed', atIso: '2026-10-05T16:00:00.000Z', stored: 'noncompliant' }],
    ['withdrawn before the deadline, stored compliant', { kind: 'withdrawn', atIso: '2026-10-05T16:00:00.000Z', stored: 'compliant' }],
    ['completed before the deadline, stored not_applicable', { kind: 'completed', atIso: '2026-10-05T16:00:00.000Z', stored: 'not_applicable' }],
    ['completed before the deadline, stored unknown', { kind: 'completed', atIso: '2026-10-05T16:00:00.000Z', stored: 'unknown' }],
    ['completed before the deadline, stored null', { kind: 'completed', atIso: '2026-10-05T16:00:00.000Z', stored: null }],
  ])('names sla_inv_6 for a qas_submission %s', (_label, { kind, atIso, stored }) => {
    const base = closedEvaluation();
    const evaluation = edited(base, (e) => {
      const closed = closeAttempt(openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' }), {
        kind,
        reason: kind === 'completed' ? 'submitted' : 'reopened_by_admin',
        atIso,
        byUserId: SLA_USERS.qas.id,
      });
      e.slaAttempts[0] = { ...closed, outcome: stored };
    });
    expect(check(evaluation)).toEqual(['sla_inv_6']);
  });

  // @spec SLA-INV-016
  it('accepts compliant for an attempt completed exactly at its deadline', () => {
    const evaluation = edited(closedEvaluation(), (e) => {
      const open = openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' });
      e.slaAttempts[0] = closeAttempt(open, { reason: 'submitted', atIso: open.deadlineIso, byUserId: SLA_USERS.qas.id });
    });
    expect(evaluation.slaAttempts[0].outcome).toBe('compliant');
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });

  // @spec SLA-INV-016
  it('accepts noncompliant for an attempt withdrawn after its deadline with breach documentation', () => {
    const open = openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' });
    const withdrawn = closeAttempt(open, { kind: 'withdrawn', reason: 'draft_deleted', atIso: '2026-10-07T13:00:00.000Z', byUserId: SLA_USERS.admin.id });
    expect(withdrawn.outcome).toBe('noncompliant');
    const evaluation = evaluationRecord({
      status: 'draft',
      encounterFirstEnteredAtIso: open.startedAtIso,
      deleted: deletedMarker(withdrawn.closedAtIso),
      slaAttempts: [withdrawn],
    });
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });

  // @spec SLA-INV-016
  it('accepts a continuation closed late with its documentation on the predecessor', () => {
    const open = openAttempt({ stageType: 'qas_submission', day: 0, slot: 'am' });
    const withdrawn = closeAttempt(open, { kind: 'withdrawn', reason: 'draft_deleted', atIso: '2026-10-07T13:00:00.000Z', byUserId: SLA_USERS.admin.id });
    const continuation = closeAttempt(continuationOf(withdrawn, { atIso: '2026-10-07T14:00:00.000Z' }), {
      reason: 'submitted',
      atIso: '2026-10-07T15:00:00.000Z',
      byUserId: SLA_USERS.qas.id,
      documentedOnPredecessor: true,
    });
    const review = openAttempt({
      stageType: 'qa_lead_review',
      times: {
        startedAtIso: '2026-10-07T15:00:00.000Z',
        dueSoonAtIso: '2026-10-07T19:30:00.000Z',
        deadlineIso: '2026-10-08T15:00:00.000Z',
        followUpAtIso: '2026-10-09T15:00:00.000Z',
      },
    });
    const evaluation = evaluationRecord({
      status: 'submitted',
      encounterFirstEnteredAtIso: open.startedAtIso,
      submittedAtIso: continuation.closedAtIso,
      currentVersionNumber: 1,
      slaAttempts: [withdrawn, continuation, review],
    });
    expect(continuation).toMatchObject({ outcome: 'noncompliant', breach: null, breachDocumentationStatus: 'documented_on_predecessor' });
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });
});

describe('INV-8: valid timing', () => {
  // @spec SLA-INV-018
  it.each([
    ['dueSoonAtIso before startedAtIso', { dueSoonAtIso: '2026-10-05T13:59:59.000Z' }],
    ['deadlineIso before dueSoonAtIso', { deadlineIso: '2026-10-05T18:29:59.000Z' }],
    ['followUpAtIso equal to deadlineIso', { followUpAtIso: '2026-10-06T14:00:00.000Z' }],
    ['followUpAtIso before deadlineIso', { followUpAtIso: '2026-10-06T13:00:00.000Z' }],
  ])('names sla_inv_8 for an open attempt with %s', (_label, change) => {
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      Object.assign(e.slaAttempts[0], change);
    });
    expect(check(evaluation)).toEqual(['sla_inv_8']);
  });

  // @spec SLA-INV-018
  it('accepts dueSoonAtIso equal to startedAtIso and to deadlineIso at the inclusive ends', () => {
    const atStart = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts[0].dueSoonAtIso = e.slaAttempts[0].startedAtIso;
    });
    const atDeadline = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts[0].dueSoonAtIso = e.slaAttempts[0].deadlineIso;
    });
    expect(checkSlaInvariants(atStart)).toEqual([]);
    expect(checkSlaInvariants(atDeadline)).toEqual([]);
  });

  // @spec SLA-INV-018
  it('names sla_inv_8 for a closed attempt whose deadline precedes its Due Soon instant', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.slaAttempts[0].dueSoonAtIso = '2026-10-06T14:30:00.000Z';
    });
    expect(check(evaluation)).toEqual(['sla_inv_8']);
  });

  // @spec SLA-INV-019
  it('names sla_inv_8 for an attempt started before 2000-01-01T00:00:00Z', () => {
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts[0].startedAtIso = '1999-12-31T23:59:59.000Z';
    });
    expect(check(evaluation)).toEqual(['sla_inv_8']);
  });

  // @spec SLA-INV-019
  it('names sla_inv_8 for an attempt whose instants all lie in 1999, in order', () => {
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      Object.assign(e.slaAttempts[0], {
        startedAtIso: '1999-10-04T14:00:00.000Z',
        dueSoonAtIso: '1999-10-04T18:30:00.000Z',
        deadlineIso: '1999-10-05T14:00:00.000Z',
        followUpAtIso: '1999-10-06T14:00:00.000Z',
      });
      e.encounterFirstEnteredAtIso = '1999-10-04T14:00:00.000Z';
    });
    expect(check(evaluation)).toEqual(['sla_inv_8']);
  });

  // @spec SLA-INV-019
  it('accepts an attempt started at exactly 2000-01-01T00:00:00Z', () => {
    // Its later instants stay within two years of that start (INV-8 upper bound for a stored attempt).
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      Object.assign(e.slaAttempts[0], {
        startedAtIso: '2000-01-01T00:00:00.000Z',
        dueSoonAtIso: '2000-01-03T18:30:00.000Z',
        deadlineIso: '2000-01-04T14:00:00.000Z',
        followUpAtIso: '2000-01-05T14:00:00.000Z',
      });
    });
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });

  // SLA design, INV-8: for a stored attempt the upper bound is two calendar years after its own startedAtIso.
  // @spec SLA-INV-019
  it('accepts a followUpAtIso exactly two calendar years after startedAtIso and names sla_inv_8 one millisecond later', () => {
    const twoYearsAfter = (iso) => {
      const bound = new Date(iso);
      bound.setUTCFullYear(bound.getUTCFullYear() + 2);
      return bound.getTime();
    };
    const atBound = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts[0].followUpAtIso = new Date(twoYearsAfter(e.slaAttempts[0].startedAtIso)).toISOString();
    });
    expect(checkSlaInvariants(atBound)).toEqual([]);
    const past = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts[0].followUpAtIso = new Date(twoYearsAfter(e.slaAttempts[0].startedAtIso) + 1).toISOString();
    });
    expect(check(past)).toEqual(['sla_inv_8']);
  });

  // @spec SLA-INV-019
  it('names sla_inv_8 for a closed attempt whose closedAtIso alone lies before 2000-01-01T00:00:00Z', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      expect(e.slaAttempts[0].closedAtIso).not.toBeNull();
      e.slaAttempts[0].closedAtIso = '1999-12-31T23:59:59.000Z';
    });
    expect(check(evaluation)).toContain('sla_inv_8');
  });

  // @spec SLA-INV-019
  it('does not read an open attempt closedAtIso null as an instant', () => {
    const evaluation = draftWithOpenSubmission();
    expect(evaluation.slaAttempts[0].closedAtIso).toBeNull();
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });

  // @spec SLA-INV-020
  it.each(CALENDAR_SNAPSHOT_KEYS)('names sla_inv_8 for a calendarSnapshot without %s', (key) => {
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      delete e.slaAttempts[0].calendarSnapshot[key];
    });
    expect(check(evaluation)).toEqual(['sla_inv_8']);
  });

  // @spec SLA-INV-020
  it('names sla_inv_8 for an attempt with no calendarSnapshot', () => {
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts[0].calendarSnapshot = null;
    });
    expect(check(evaluation)).toEqual(['sla_inv_8']);
  });

  // @spec SLA-INV-020
  it('accepts a complete calendarSnapshot with an empty holiday list', () => {
    const evaluation = edited(draftWithOpenSubmission(), (e) => {
      e.slaAttempts[0].calendarSnapshot.holidays = [];
    });
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });
});

describe('INV-9: an open attempt has exactly one current ownership entry', () => {
  // @spec SLA-INV-021
  it('names sla_inv_9 for an open attempt whose only entry was released', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.slaAttempts[1].ownershipHistory[0].releasedAtIso = '2026-10-05T17:00:00.000Z';
    });
    expect(check(evaluation)).toEqual(['sla_inv_9']);
  });

  // @spec SLA-INV-021
  it('names sla_inv_9 for an open attempt with two current entries', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.slaAttempts[1].ownershipHistory.push(
        ownershipEntry({ owner: { ownerKind: 'user', user: SLA_USERS.qaLead }, assignedAtIso: '2026-10-05T17:00:00.000Z', assignedByUserId: SLA_USERS.admin.id }),
      );
    });
    expect(check(evaluation)).toEqual(['sla_inv_9']);
  });

  // @spec SLA-INV-021
  it('names sla_inv_9 for an open attempt with no ownership entry', () => {
    const evaluation = edited(submittedEvaluation(), (e) => {
      e.slaAttempts[1].ownershipHistory = [];
    });
    expect(check(evaluation)).toEqual(['sla_inv_9']);
  });

  // @spec SLA-INV-021
  it('accepts a released entry followed by one current entry after a reassignment', () => {
    const evaluation = reassignOpenAttempt(submittedEvaluation(), {
      owner: { ownerKind: 'user', user: SLA_USERS.qaLead },
      atIso: '2026-10-05T17:00:00.000Z',
    });
    expect(evaluation.slaAttempts[1].ownershipHistory.map((e) => e.releasedAtIso)).toEqual(['2026-10-05T17:00:00.000Z', null]);
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });
});

describe('INV-10: a restore continuation resumes a withdrawn attempt of its stage', () => {
  // @spec SLA-INV-022
  it('names sla_inv_10 for a continuation of a withdrawn attempt of another stage', () => {
    const review = openAttempt({ stageType: 'qa_lead_review', day: 0, slot: 'am' });
    const withdrawnReview = closeAttempt(review, { kind: 'withdrawn', reason: 'reopened_by_admin', atIso: '2026-10-05T16:00:00.000Z', byUserId: SLA_USERS.admin.id });
    const continuation = {
      ...continuationOf(withdrawnReview, { atIso: '2026-10-05T17:00:00.000Z', owner: { ownerKind: 'user', user: SLA_USERS.qas } }),
      stageType: 'qas_submission',
      effectiveSeveritySnapshot: null,
    };
    const evaluation = evaluationRecord({ status: 'draft', encounterFirstEnteredAtIso: review.startedAtIso, slaAttempts: [withdrawnReview, continuation] });
    expect(check(evaluation)).toEqual(['sla_inv_10']);
  });

  // @spec SLA-INV-022
  it('names sla_inv_10 for a continuation of an attempt that was completed, not withdrawn', () => {
    const evaluation = edited(restoredDraftEvaluation(), (e) => {
      const [predecessor] = e.slaAttempts;
      Object.assign(predecessor, { closureKind: 'completed', closureReason: 'submitted', closedByUserId: SLA_USERS.qas.id, outcome: 'compliant' });
    });
    expect(check(evaluation)).toEqual(['sla_inv_10']);
  });

  // @spec SLA-INV-022
  it('names sla_inv_10 for a continuation naming an attempt that is not on the evaluation', () => {
    const evaluation = edited(restoredDraftEvaluation(), (e) => {
      e.slaAttempts[1].continuesAttemptId = 'ATT-01JA4M2Q7X0000000000000ZZZ';
    });
    expect(check(evaluation)).toEqual(['sla_inv_10']);
  });

  // @spec SLA-INV-023
  it.each([
    ['startedAtIso', (c) => ({ startedAtIso: '2026-10-05T13:00:00.000Z' })],
    ['deadlineIso', (c) => ({ deadlineIso: '2026-10-06T15:00:00.000Z' })],
    ['attemptNumber', (c) => ({ attemptNumber: c.attemptNumber + 1 })],
    ['chainRootAttemptId', (c) => ({ chainRootAttemptId: c.id })],
  ])('names sla_inv_10 for a continuation whose %s differs from its predecessor', (_field, change) => {
    const evaluation = edited(restoredDraftEvaluation(), (e) => {
      Object.assign(e.slaAttempts[1], change(e.slaAttempts[1]));
    });
    expect(check(evaluation)).toEqual(['sla_inv_10']);
  });

  // @spec SLA-INV-022, SLA-INV-023
  it('accepts a continuation that copies the stage, number, chain root, start and deadline of its withdrawn predecessor', () => {
    const evaluation = restoredDraftEvaluation();
    const [withdrawn, continuation] = evaluation.slaAttempts;
    expect(continuation).toMatchObject({
      stageType: withdrawn.stageType,
      attemptNumber: withdrawn.attemptNumber,
      chainRootAttemptId: withdrawn.id,
      startedAtIso: withdrawn.startedAtIso,
      deadlineIso: withdrawn.deadlineIso,
      continuesAttemptId: withdrawn.id,
    });
    expect(checkSlaInvariants(evaluation)).toEqual([]);
  });
});

describe('outcomes: pending, compliant, noncompliant or not_applicable, never unknown', () => {
  // @spec SLA-INV-029
  it('reports one of the four outcomes for every attempt of every valid record at every instant', () => {
    const instants = ['2026-10-05T14:00:00.000Z', '2026-10-06T14:00:00.000Z', '2026-10-06T14:00:00.001Z', '2026-10-20T14:00:00.000Z'];
    const seen = new Set();
    for (const [, build] of VALID_BY_STATUS) {
      for (const attempt of build().slaAttempts) {
        for (const now of instants) {
          const outcome = slaAttemptOutcome(attempt, now);
          expect(SLA_OUTCOMES).toContain(outcome);
          seen.add(outcome);
        }
      }
    }
    expect([...seen].sort()).toEqual([...SLA_OUTCOMES].sort());
  });

  // @spec SLA-INV-029
  it('derives an open attempt as pending up to its deadline and noncompliant after it', () => {
    const attempt = draftWithOpenSubmission().slaAttempts[0];
    expect(attempt.deadlineIso).toBe(slotTimes(0, 'am').deadlineIso);
    expect(slaAttemptOutcome(attempt, '2026-10-06T14:00:00.000Z')).toBe('pending');
    expect(slaAttemptOutcome(attempt, '2026-10-06T14:00:00.001Z')).toBe('noncompliant');
  });

  // @spec SLA-INV-029, SLA-INV-016
  it('treats a stored outcome outside the four as an integrity finding, not as an unknown outcome', () => {
    const evaluation = edited(closedEvaluation(), (e) => {
      e.slaAttempts[1].outcome = 'unknown';
    });
    expect(check(evaluation)).toEqual(['sla_inv_6']);
  });
});
