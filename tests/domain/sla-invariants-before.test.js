// @vitest-environment node
//
// Domain tests for the halves of SLA's invariant check that compare a record
// with its committed predecessor (sub-slice 2d, area A5):
// `checkSlaInvariants(evaluation, before)` from src/domain/sla.js.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Invariants:
// "INV-5 and the permanence half of INV-6 compare against it and are checked
// only when it is given"; INV-5 ("A closed attempt never changes. Within an
// open attempt, only `ownershipHistory` changes, by appending an entry and
// setting the prior entry's `releasedAtIso`"); INV-6 ("Noncompliant is
// permanent"); and Code modules, Registration ("where one change breaks both
// INV-5 and INV-6 ... the INV-6 finding comes first"). The same cases run at
// commit in tests/server/sla/invariants-commit.test.js through DATA's commit
// check; this file checks the domain function alone, so it holds without the
// server seam.
//
// Test data only. Vitest project 'server' (node environment).

import { beforeEach, describe, expect, it } from 'vitest';

import { checkSlaInvariants } from '../../src/domain/sla.js';

import {
  closeAttempt,
  edited,
  invariantsOf,
  reassignOpenAttempt,
  resetSlaRecordIds,
  returnedEvaluation,
  SLA_USERS,
  submittedEvaluation,
  submittedLateEvaluation,
} from '../helpers/server/sla-invariant-records.js';

beforeEach(() => {
  resetSlaRecordIds();
});

const check = (after, before) => invariantsOf(checkSlaInvariants(after, before));

describe('INV-5 with the committed record', () => {
  // @spec SLA-INV-013
  it('names sla_inv_5 for a change to a closed attempt, and nothing without a before record', () => {
    const before = submittedEvaluation();
    const after = edited(before, (e) => {
      e.slaAttempts[0].closureReason = 'resubmitted';
    });
    expect(check(after, before)).toEqual(['sla_inv_5']);
    expect(checkSlaInvariants(after)).toEqual([]);
  });

  // @spec SLA-INV-013
  it('names sla_inv_5 when a closed attempt is removed', () => {
    const before = returnedEvaluation();
    const after = edited(before, (e) => {
      e.slaAttempts.splice(1, 1);
    });
    expect(check(after, before)).toContain('sla_inv_5');
  });

  // @spec SLA-INV-014
  it('accepts a reassignment that releases the current entry and appends one', () => {
    const before = submittedEvaluation();
    const after = reassignOpenAttempt(before, { owner: { ownerKind: 'user', user: SLA_USERS.qaLead }, atIso: '2026-10-05T17:00:00.000Z' });
    expect(checkSlaInvariants(after, before)).toEqual([]);
  });

  // @spec SLA-INV-014
  it('accepts closing the open attempt on time', () => {
    const before = submittedEvaluation();
    const after = edited(before, (e) => {
      e.slaAttempts[1] = closeAttempt(e.slaAttempts[1], { reason: 'closed_not_escalated', atIso: '2026-10-06T14:00:00.000Z', byUserId: SLA_USERS.qaLead.id });
      e.status = 'closed';
      e.closedAtIso = '2026-10-06T14:00:00.000Z';
    });
    expect(checkSlaInvariants(after, before)).toEqual([]);
  });

  // @spec SLA-INV-014
  it.each([
    ['deadlineIso', (a) => (a.deadlineIso = '2026-10-06T17:00:00.000Z')],
    ['an entry changed in place', (a) => (a.ownershipHistory[0].ownerRole = 'administrator')],
    ['the ownership history replaced', (a) => (a.ownershipHistory = [{ ...a.ownershipHistory[0], id: 'OWN-01JA4M2Q7X0000000000000ZZZ' }])],
  ])('names sla_inv_5 for an open attempt with %s', (_label, change) => {
    const before = submittedEvaluation();
    const after = edited(before, (e) => change(e.slaAttempts[1]));
    expect(check(after, before)).toContain('sla_inv_5');
  });

  // @spec SLA-OWNER-005, SLA-INV-014
  it.each([
    ['moved to another instant', '2026-10-05T18:00:00.000Z'],
    ['reset to null', null],
  ])('names sla_inv_5 when an already set releasedAtIso is %s', (_label, releasedAtIso) => {
    const before = reassignOpenAttempt(submittedEvaluation(), { owner: { ownerKind: 'user', user: SLA_USERS.qaLead }, atIso: '2026-10-05T17:00:00.000Z' });
    expect(typeof before.slaAttempts[1].ownershipHistory[0].releasedAtIso).toBe('string');
    const after = edited(before, (e) => {
      e.slaAttempts[1].ownershipHistory[0].releasedAtIso = releasedAtIso;
    });
    expect(check(after, before)).toContain('sla_inv_5');
  });
});

describe('INV-6 permanence with the committed record', () => {
  // @spec SLA-INV-015
  it('names sla_inv_6 first when a closed noncompliant outcome is rewritten to an on-time compliant close', () => {
    const before = submittedLateEvaluation();
    const after = edited(before, (e) => {
      const reopened = { ...e.slaAttempts[0], closedAtIso: null, outcome: null, breachedAtIso: null, breach: null, breachDocumentationStatus: null };
      e.slaAttempts[0] = closeAttempt(reopened, { reason: 'submitted', atIso: '2026-10-06T13:00:00.000Z', byUserId: SLA_USERS.qas.id });
    });
    const findings = checkSlaInvariants(after, before);
    expect(findings[0].invariant).toBe('sla_inv_6');
    expect(invariantsOf(findings)).toEqual(['sla_inv_5', 'sla_inv_6']);
    // Without the committed record the rewritten close is self-consistent.
    expect(checkSlaInvariants(after)).toEqual([]);
  });
});
