// Breach documentation in the shared domain module (src/domain/sla.js,
// sub-slice 2d): `closeOpenAttempt` and `withdrawOpenAttempt` requiring,
// validating and storing breach documentation, `validateBreachDocumentation(
// breach, activeCategories)`, `effectiveBreach(attempt, attempts)` and the
// `SlaError` they throw. `continueWithdrawnAttempt` is used only to build a
// restore continuation chain.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Breach Documentation: required when an action closes an attempt whose
//     outcome at action time is `noncompliant`, unless the attempt is a
//     continuation with a documented predecessor; the input
//     `breach: { breachCategoryId, explanation, otherReason }`; the field
//     rules (active category of the program at action time, explanation at
//     least 10 characters after trimming, otherReason required for `kind:
//     other` and absent or empty otherwise); normalization of `\r\n` to `\n`
//     and trimming; `categoryLabelSnapshot`, `documentedByUserId`,
//     `documentedAtIso`; the error message, `fields` and `details`; supplied
//     but not required documentation is not stored; Effective breach;
//   - Restore continuation: a continuation of a `noncompliant` predecessor
//     closes `noncompliant` with `breach: null` and
//     `breachDocumentationStatus: documented_on_predecessor`; a continuation
//     of a `not_applicable` predecessor whose deadline has passed needs
//     documentation like any overdue attempt;
//   - Interfaces: `SlaError` carries `code`, `message`, `fields` and
//     `details`; a `BREACH_DOCUMENTATION_REQUIRED` one holds the message, the
//     failing breach paths in `fields`, and `details` `{ attemptId,
//     stageType, deadlineIso, breachedAtIso, categories }` (the handler adds
//     `requestId` when it maps the error to the envelope).
//
// The anchor attempt (tests/helpers/server/sla-close-fixtures.js) has
// deadlineIso 2026-10-06T14:00:00.000Z.
//
// Contract choices where no design fixes the detail:
//   - Field messages other than the 10-character explanation message are
//     asserted only as non-empty strings.
//   - `validateBreachDocumentation` returns `{ ok, fields }` (it may add
//     other keys), DATA's validation result shape, with `fields` keyed by the
//     same `breach.*` paths the close reports.
//   - A standard category's stored `otherReason` is not asserted (null or
//     empty are both "absent or empty").
//   - `continueWithdrawnAttempt` receives `{ atIso, owner, directory, ids }`
//     with `owner` `{ ownerKind: 'user', ownerUserId, chosen: false }`, the
//     directory as an array of `{ id, name, role, status, programCodes }` and
//     `ids` `{ attemptId, ownershipEntryId }`.
//
// The action-level halves (the 422 envelope, `details.requestId`, the check
// order inside EVAL actions and bulk items) belong to sub-slice 2e.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import {
  SlaError,
  breachRequirement,
  closeOpenAttempt,
  continueWithdrawnAttempt,
  effectiveBreach,
  validateBreachDocumentation,
  withdrawOpenAttempt,
} from '../../src/domain/sla.js';

import {
  ACTIVE_CATEGORIES,
  ACTIVE_CATEGORY_DETAILS,
  ANCHOR,
  BREACH_REQUIRED_MESSAGE,
  CATEGORY,
  DIRECTORY,
  SHORT_EXPLANATION_MESSAGE,
  USERS,
  anchorEvaluation,
  attemptById,
  attemptIdOf,
  continuationChain,
  deepFreeze,
  evaluationWithOpenStage,
  ownershipEntryIdOf,
  snapshotOf,
  storedBreach,
  thrownBy,
  validBreach,
  validOtherBreach,
} from '../helpers/server/sla-close-fixtures.js';

const ANCHOR_ID = attemptIdOf(1);

function closeOptions(extra = {}) {
  return {
    atIso: ANCHOR.lateIso,
    closureReason: 'submitted',
    actorUserId: USERS.qas.id,
    breach: null,
    activeCategories: ACTIVE_CATEGORIES,
    ...extra,
  };
}

function closeLate(extra = {}, evaluation = anchorEvaluation()) {
  return closeOpenAttempt(evaluation, closeOptions(extra));
}

function withdrawLate(extra = {}, evaluation = anchorEvaluation()) {
  return withdrawOpenAttempt(evaluation, closeOptions({ closureReason: 'draft_deleted', actorUserId: USERS.admin.id, ...extra }));
}

/** The SlaError a late close throws for `breach`. */
function breachErrorFor(breach, extra = {}) {
  return thrownBy(() => closeLate({ breach, ...extra }));
}

function expectFieldMessage(fields, path) {
  expect(typeof fields[path]).toBe('string');
  expect(fields[path].trim().length).toBeGreaterThan(0);
}

describe('when breach documentation is required', () => {
  // @spec SLA-BREACH-012, SLA-BREACH-024
  it('a completion 1 ms after the deadline without breach throws SlaError BREACH_DOCUMENTATION_REQUIRED with the message', () => {
    const error = thrownBy(() => closeLate({ atIso: ANCHOR.justLateIso, breach: null }));
    expect(error).toBeInstanceOf(SlaError);
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(error.message).toBe('This stage passed its deadline. Choose a breach category and explain the delay to continue.');
    expect(error.message).toBe(BREACH_REQUIRED_MESSAGE);
  });

  // @spec SLA-BREACH-014, SLA-BREACH-024
  it('lists breach.breachCategoryId and breach.explanation in fields when breach is missing', () => {
    for (const breach of [null, undefined]) {
      const error = thrownBy(() => closeLate({ atIso: ANCHOR.justLateIso, breach }));
      expect(Object.keys(error.fields)).toEqual(expect.arrayContaining(['breach.breachCategoryId', 'breach.explanation']));
      expectFieldMessage(error.fields, 'breach.breachCategoryId');
      expectFieldMessage(error.fields, 'breach.explanation');
      expect(error.fields['breach.otherReason']).toBeUndefined();
    }
  });

  // @spec SLA-BREACH-013, SLA-BREACH-024
  it('carries details { attemptId, stageType, deadlineIso, breachedAtIso, categories } with the active categories in order', () => {
    const error = thrownBy(() => closeLate({ atIso: ANCHOR.justLateIso, breach: null }));
    expect(error.details).toEqual({
      attemptId: ANCHOR_ID,
      stageType: 'qas_submission',
      deadlineIso: '2026-10-06T14:00:00.000Z',
      breachedAtIso: '2026-10-06T14:00:00.000Z',
      categories: [
        { id: CATEGORY.workload.id, label: 'Workload', order: 1, kind: 'standard' },
        { id: CATEGORY.awaitingInformation.id, label: 'Awaiting information', order: 2, kind: 'standard' },
        { id: CATEGORY.other.id, label: 'Other', order: 4, kind: 'other' },
      ],
    });
    expect(error.details.categories).toEqual(ACTIVE_CATEGORY_DETAILS);
  });

  // @spec SLA-BREACH-013
  it('names the stage of the attempt being closed in details.stageType', () => {
    const error = thrownBy(() =>
      closeOpenAttempt(evaluationWithOpenStage('ops_coaching'), closeOptions({ closureReason: 'coaching_submitted', actorUserId: USERS.opsPersonnel.id })),
    );
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(error.details.stageType).toBe('ops_coaching');
    expect(error.details.attemptId).toBe(ANCHOR_ID);
  });

  // @spec SLA-BREACH-001, SLA-BREACH-024
  it('an overdue withdrawal also requires breach documentation', () => {
    const error = thrownBy(() => withdrawLate({ breach: null }));
    expect(error).toBeInstanceOf(SlaError);
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(error.details.attemptId).toBe(ANCHOR_ID);
    const adminReopen = thrownBy(() =>
      withdrawOpenAttempt(
        evaluationWithOpenStage('ops_coaching'),
        closeOptions({ closureReason: 'reopened_by_admin', actorUserId: USERS.admin.id, breach: null }),
      ),
    );
    expect(adminReopen.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
  });

  // @spec SLA-BREACH-001
  it('requires documentation for every closing stage and leaves the input evaluation unchanged when it throws', () => {
    const input = deepFreeze(anchorEvaluation());
    const before = snapshotOf(input);
    expect(() => closeLate({ breach: null }, input)).toThrow(SlaError);
    expect(snapshotOf(input)).toEqual(before);
    for (const [stageType, closureReason] of [
      ['qas_rework', 'resubmitted'],
      ['qa_lead_review', 'closed_not_escalated'],
      ['qa_lead_verification', 'coaching_accepted'],
    ]) {
      const error = thrownBy(() => closeOpenAttempt(evaluationWithOpenStage(stageType), closeOptions({ closureReason, breach: null })));
      expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    }
  });
});

describe('breach field rules', () => {
  // @spec SLA-BREACH-005, SLA-BREACH-015
  it('reports "Explain the delay in at least 10 characters." for an explanation shorter than 10 characters after trimming', () => {
    const error = breachErrorFor(validBreach({ explanation: '  short  ' }));
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(error.fields['breach.explanation']).toBe('Explain the delay in at least 10 characters.');
    expect(error.fields['breach.explanation']).toBe(SHORT_EXPLANATION_MESSAGE);
    expect(error.fields['breach.breachCategoryId']).toBeUndefined();
  });

  // @spec SLA-BREACH-005, SLA-BREACH-015
  it('counts the explanation after trimming: 9 characters fail and 10 characters pass', () => {
    const nine = breachErrorFor(validBreach({ explanation: '   Late work   ' }));
    expect(nine.fields['breach.explanation']).toBe(SHORT_EXPLANATION_MESSAGE);
    const whitespace = breachErrorFor(validBreach({ explanation: '\r\n          \r\n' }));
    expectFieldMessage(whitespace.fields, 'breach.explanation');
    const closed = attemptById(closeLate({ breach: validBreach({ explanation: '   Late queue   ' }) }), ANCHOR_ID);
    expect(closed.breach.explanation).toBe('Late queue');
  });

  // @spec SLA-BREACH-004
  it('rejects a category that is inactive in the program at action time', () => {
    const error = breachErrorFor(validBreach({ breachCategoryId: CATEGORY.systemIssueInactive.id }));
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expectFieldMessage(error.fields, 'breach.breachCategoryId');
  });

  // @spec SLA-BREACH-004
  it('rejects an inactive category even when the list given carries it, and leaves it out of details.categories', () => {
    const withInactive = [...ACTIVE_CATEGORIES, { ...CATEGORY.systemIssueInactive }];
    expect(CATEGORY.systemIssueInactive.active).toBe(false);
    const error = breachErrorFor(validBreach({ breachCategoryId: CATEGORY.systemIssueInactive.id }), { activeCategories: withInactive });
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expectFieldMessage(error.fields, 'breach.breachCategoryId');
    expect(error.details.categories.map((c) => c.id)).not.toContain(CATEGORY.systemIssueInactive.id);
    expect(error.details.categories).toEqual(ACTIVE_CATEGORY_DETAILS);
  });

  // @spec SLA-BREACH-004
  it('rejects a category of another program and an unknown category ID', () => {
    for (const breachCategoryId of [CATEGORY.foreignWorkload.id, 'BRC-01JA4M2Q7X9K3T5V8B0C6D1E2F', '']) {
      const error = breachErrorFor(validBreach({ breachCategoryId }));
      expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
      expectFieldMessage(error.fields, 'breach.breachCategoryId');
    }
  });

  // @spec SLA-BREACH-004
  it('accepts a category only when it is in the active list given at action time', () => {
    const listWithoutWorkload = [CATEGORY.awaitingInformation, CATEGORY.other];
    const error = breachErrorFor(validBreach({ breachCategoryId: CATEGORY.workload.id }), { activeCategories: listWithoutWorkload });
    expectFieldMessage(error.fields, 'breach.breachCategoryId');
    expect(error.details.categories).toEqual([
      { id: CATEGORY.awaitingInformation.id, label: 'Awaiting information', order: 2, kind: 'standard' },
      { id: CATEGORY.other.id, label: 'Other', order: 4, kind: 'other' },
    ]);
  });

  // @spec SLA-BREACH-006
  it('requires breach.otherReason for the Other category', () => {
    for (const otherReason of [undefined, null, '', '   ']) {
      const error = breachErrorFor(validOtherBreach({ otherReason }));
      expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
      expectFieldMessage(error.fields, 'breach.otherReason');
      expect(error.fields['breach.explanation']).toBeUndefined();
    }
  });

  // @spec SLA-BREACH-006
  it('requires at least 10 characters in breach.otherReason after trimming for the Other category', () => {
    const short = breachErrorFor(validOtherBreach({ otherReason: '  Outage  ' }));
    expectFieldMessage(short.fields, 'breach.otherReason');
    const closed = attemptById(closeLate({ breach: validOtherBreach({ otherReason: '  Outage now  ' }) }), ANCHOR_ID);
    expect(closed.breach.otherReason).toBe('Outage now');
  });

  // @spec SLA-BREACH-007
  it('rejects a non-empty breach.otherReason for a standard category', () => {
    const error = breachErrorFor(validBreach({ otherReason: 'Vendor outage blocked recording access.' }));
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expectFieldMessage(error.fields, 'breach.otherReason');
  });

  // @spec SLA-BREACH-007
  it('accepts an absent or empty breach.otherReason for a standard category', () => {
    const { otherReason: _omit, ...withoutOther } = validBreach();
    expect(attemptById(closeLate({ breach: withoutOther }), ANCHOR_ID).breachDocumentationStatus).toBe('documented');
    expect(attemptById(closeLate({ breach: validBreach({ otherReason: '' }) }), ANCHOR_ID).breachDocumentationStatus).toBe('documented');
  });

  // @spec SLA-BREACH-014
  it('lists every failing breach path at once', () => {
    const error = breachErrorFor({ breachCategoryId: CATEGORY.other.id, explanation: 'late', otherReason: '' });
    expect(error.fields['breach.explanation']).toBe(SHORT_EXPLANATION_MESSAGE);
    expectFieldMessage(error.fields, 'breach.otherReason');
    const standard = breachErrorFor({ breachCategoryId: CATEGORY.workload.id, explanation: 'x', otherReason: 'Should not be here.' });
    expect(standard.fields['breach.explanation']).toBe(SHORT_EXPLANATION_MESSAGE);
    expectFieldMessage(standard.fields, 'breach.otherReason');
  });
});

describe('storing breach documentation', () => {
  // @spec SLA-BREACH-003, SLA-BREACH-008, SLA-BREACH-009, SLA-BREACH-010, SLA-BREACH-011
  it('stores the Other breach with the label snapshot, normalized text, the actor and the commit time', () => {
    const next = closeLate({
      atIso: ANCHOR.lateIso,
      actorUserId: USERS.qas.id,
      breach: {
        breachCategoryId: CATEGORY.other.id,
        explanation: '  Recording access was blocked\r\nall morning.  ',
        otherReason: '\r\nVendor outage blocked\r\nrecording access.\r\n',
      },
    });
    const closed = attemptById(next, ANCHOR_ID);
    expect(closed.breach).toEqual({
      breachCategoryId: CATEGORY.other.id,
      categoryLabelSnapshot: 'Other',
      explanation: 'Recording access was blocked\nall morning.',
      otherReason: 'Vendor outage blocked\nrecording access.',
      documentedByUserId: USERS.qas.id,
      documentedAtIso: '2026-10-06T15:00:00.000Z',
    });
    expect(closed.breachDocumentationStatus).toBe('documented');
    expect(closed.outcome).toBe('noncompliant');
    expect(closed.breachedAtIso).toBe('2026-10-06T14:00:00.000Z');
  });

  // @spec SLA-BREACH-009
  it('snapshots the category label passed in activeCategories at that moment', () => {
    const renamed = { ...CATEGORY.workload, label: 'Workload and queue volume' };
    const closed = attemptById(
      closeLate({ breach: validBreach(), activeCategories: [renamed, CATEGORY.awaitingInformation, CATEGORY.other] }),
      ANCHOR_ID,
    );
    expect(closed.breach.breachCategoryId).toBe(CATEGORY.workload.id);
    expect(closed.breach.categoryLabelSnapshot).toBe('Workload and queue volume');
  });

  // @spec SLA-BREACH-003, SLA-BREACH-008, SLA-BREACH-010, SLA-BREACH-011
  it('stores a standard breach with normalized explanation, the actor and the commit time', () => {
    const closed = attemptById(
      withdrawLate({
        atIso: ANCHOR.muchLaterIso,
        actorUserId: USERS.admin.id,
        breach: { breachCategoryId: CATEGORY.awaitingInformation.id, explanation: '\tWaiting on the\r\ncall recording.\t', otherReason: '' },
      }),
      ANCHOR_ID,
    );
    expect(closed.breach).toEqual(
      expect.objectContaining({
        breachCategoryId: CATEGORY.awaitingInformation.id,
        categoryLabelSnapshot: 'Awaiting information',
        explanation: 'Waiting on the\ncall recording.',
        documentedByUserId: USERS.admin.id,
        documentedAtIso: '2026-10-08T15:00:00.000Z',
      }),
    );
    expect(Object.keys(closed.breach).sort()).toEqual(
      ['breachCategoryId', 'categoryLabelSnapshot', 'documentedAtIso', 'documentedByUserId', 'explanation', 'otherReason'].sort(),
    );
    expect(closed.breachDocumentationStatus).toBe('documented');
    expect(closed.closureKind).toBe('withdrawn');
  });

  // @spec SLA-BREACH-001, SLA-BREACH-011
  it('stores documentation supplied on an overdue withdrawal', () => {
    const closed = attemptById(withdrawLate({ breach: validBreach() }), ANCHOR_ID);
    expect(closed.outcome).toBe('noncompliant');
    expect(closed.breach.breachCategoryId).toBe(CATEGORY.workload.id);
    expect(closed.breach.documentedByUserId).toBe(USERS.admin.id);
    expect(closed.breachDocumentationStatus).toBe('documented');
  });
});

describe('when breach documentation is supplied but not required', () => {
  // @spec SLA-BREACH-018
  it('closes compliant at the deadline without storing a valid breach', () => {
    const closed = attemptById(closeLate({ atIso: ANCHOR.deadlineIso, breach: validBreach() }), ANCHOR_ID);
    expect(closed.outcome).toBe('compliant');
    expect(closed.breach).toBeNull();
    expect(closed.breachDocumentationStatus).toBe('not_required');
    expect(closed.breachedAtIso).toBeNull();
  });

  // @spec SLA-BREACH-018
  it('withdraws not_applicable before the deadline without storing a breach', () => {
    const closed = attemptById(withdrawLate({ atIso: ANCHOR.onTimeIso, breach: validOtherBreach() }), ANCHOR_ID);
    expect(closed.outcome).toBe('not_applicable');
    expect(closed.breach).toBeNull();
    expect(closed.breachDocumentationStatus).toBe('not_required');
  });

  // @spec SLA-BREACH-018
  it('accepts the close even when the unneeded documentation would fail validation', () => {
    const closed = attemptById(closeLate({ atIso: ANCHOR.onTimeIso, breach: validBreach({ explanation: 'late' }) }), ANCHOR_ID);
    expect(closed.outcome).toBe('compliant');
    expect(closed.breach).toBeNull();
    expect(closed.breachDocumentationStatus).toBe('not_required');
  });
});

describe('restore continuations', () => {
  // @spec SLA-BREACH-002
  it('closes a continuation of a noncompliant predecessor noncompliant without documentation', () => {
    const { evaluation, continuation } = continuationChain({ predecessorOutcome: 'noncompliant' });
    expect(Boolean(breachRequirement(evaluation, '2026-10-06T17:00:00.000Z'))).toBe(false);
    const next = closeOpenAttempt(evaluation, closeOptions({ atIso: '2026-10-06T17:00:00.000Z', breach: null }));
    const closed = attemptById(next, continuation.id);
    expect(closed.outcome).toBe('noncompliant');
    expect(closed.breachedAtIso).toBe('2026-10-06T14:00:00.000Z');
    expect(closed.breach).toBeNull();
    expect(closed.breachDocumentationStatus).toBe('documented_on_predecessor');
  });

  // @spec SLA-BREACH-002
  it('does not store documentation supplied for a continuation documented on its predecessor', () => {
    const { evaluation, continuation } = continuationChain({ predecessorOutcome: 'noncompliant' });
    const closed = attemptById(
      closeOpenAttempt(evaluation, closeOptions({ atIso: '2026-10-06T17:00:00.000Z', breach: validBreach() })),
      continuation.id,
    );
    expect(closed.breach).toBeNull();
    expect(closed.breachDocumentationStatus).toBe('documented_on_predecessor');
  });

  // @spec SLA-BREACH-001, SLA-BREACH-002
  it('requires documentation for a continuation of a not_applicable predecessor closed after the deadline', () => {
    const { evaluation, continuation } = continuationChain({ predecessorOutcome: 'not_applicable' });
    expect(Boolean(breachRequirement(evaluation, '2026-10-06T17:00:00.000Z'))).toBe(true);
    const error = thrownBy(() => closeOpenAttempt(evaluation, closeOptions({ atIso: '2026-10-06T17:00:00.000Z', breach: null })));
    expect(error).toBeInstanceOf(SlaError);
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(error.details.attemptId).toBe(continuation.id);
    expect(error.details.deadlineIso).toBe(ANCHOR.deadlineIso);
    const closed = attemptById(
      closeOpenAttempt(evaluation, closeOptions({ atIso: '2026-10-06T17:00:00.000Z', breach: validBreach() })),
      continuation.id,
    );
    expect(closed.breachDocumentationStatus).toBe('documented');
  });

  // @spec SLA-BREACH-002, SLA-BREACH-026
  it('a chain built with withdrawOpenAttempt and continueWithdrawnAttempt closes documented_on_predecessor', () => {
    const withdrawn = withdrawOpenAttempt(
      anchorEvaluation(),
      closeOptions({ atIso: ANCHOR.lateIso, closureReason: 'draft_deleted', actorUserId: USERS.admin.id, breach: validBreach() }),
    );
    const restored = continueWithdrawnAttempt(withdrawn, {
      atIso: '2026-10-06T16:00:00.000Z',
      owner: { ownerKind: 'user', ownerUserId: USERS.qas.id, chosen: false },
      directory: DIRECTORY,
      ids: { attemptId: attemptIdOf(2), ownershipEntryId: ownershipEntryIdOf(2) },
    });
    const next = closeOpenAttempt(restored, closeOptions({ atIso: '2026-10-06T17:00:00.000Z', breach: null }));
    const predecessor = attemptById(next, ANCHOR_ID);
    const continuation = attemptById(next, attemptIdOf(2));
    expect(continuation.continuesAttemptId).toBe(ANCHOR_ID);
    expect(continuation.outcome).toBe('noncompliant');
    expect(continuation.breach).toBeNull();
    expect(continuation.breachDocumentationStatus).toBe('documented_on_predecessor');
    expect(effectiveBreach(continuation, next.slaAttempts)).toEqual(predecessor.breach);
    expect(effectiveBreach(continuation, next.slaAttempts).documentedByUserId).toBe(USERS.admin.id);
  });
});

describe('effectiveBreach(attempt, attempts)', () => {
  // @spec SLA-BREACH-026
  it("returns the predecessor's documentation for a continuation documented on its predecessor", () => {
    const { evaluation, predecessor, continuation } = continuationChain({ predecessorOutcome: 'noncompliant' });
    const next = closeOpenAttempt(evaluation, closeOptions({ atIso: '2026-10-06T17:00:00.000Z', breach: null }));
    const closed = attemptById(next, continuation.id);
    const result = effectiveBreach(closed, next.slaAttempts);
    expect(result).toEqual(predecessor.breach);
    expect(result.breachCategoryId).toBe(CATEGORY.workload.id);
    expect(result.categoryLabelSnapshot).toBe('Workload');
  });

  // @spec SLA-BREACH-026
  it("returns the attempt's own breach when it documented it, and null when none was required", () => {
    const documented = attemptById(closeLate({ breach: validBreach() }), ANCHOR_ID);
    expect(effectiveBreach(documented, [documented])).toEqual(documented.breach);
    const compliant = attemptById(closeLate({ atIso: ANCHOR.onTimeIso }), ANCHOR_ID);
    expect(effectiveBreach(compliant, [compliant])).toBeNull();
  });

  // @spec SLA-BREACH-026
  it('does not change its inputs', () => {
    const { predecessor } = continuationChain({ predecessorOutcome: 'noncompliant' });
    const continuation = deepFreeze({
      ...continuationChain({ predecessorOutcome: 'noncompliant' }).continuation,
      closedAtIso: '2026-10-06T17:00:00.000Z',
      closureKind: 'completed',
      closureReason: 'submitted',
      closedByUserId: USERS.qas.id,
      outcome: 'noncompliant',
      breachedAtIso: ANCHOR.deadlineIso,
      breach: null,
      breachDocumentationStatus: 'documented_on_predecessor',
    });
    const attempts = deepFreeze([predecessor, continuation]);
    const before = snapshotOf(attempts);
    expect(effectiveBreach(continuation, attempts)).toEqual(storedBreach({ documentedByUserId: USERS.admin.id, documentedAtIso: ANCHOR.lateIso }));
    expect(snapshotOf(attempts)).toEqual(before);
  });
});

describe('validateBreachDocumentation(breach, activeCategories)', () => {
  // @spec SLA-BREACH-023
  it('returns the same fields as the close for each invalid breach', () => {
    const cases = [
      null,
      validBreach({ explanation: '  short  ' }),
      validBreach({ breachCategoryId: CATEGORY.systemIssueInactive.id }),
      validBreach({ breachCategoryId: CATEGORY.foreignWorkload.id }),
      validBreach({ otherReason: 'Vendor outage blocked recording access.' }),
      validOtherBreach({ otherReason: '' }),
      { breachCategoryId: CATEGORY.other.id, explanation: 'late', otherReason: '' },
    ];
    for (const breach of cases) {
      const result = validateBreachDocumentation(breach, ACTIVE_CATEGORIES);
      const error = breachErrorFor(breach);
      expect(result.ok).toBe(false);
      expect(result.fields).toEqual(error.fields);
    }
  });

  // @spec SLA-BREACH-023
  it('accepts a valid standard and a valid Other breach with no fields', () => {
    for (const breach of [validBreach(), validOtherBreach(), validBreach({ explanation: '  Late queue  ' })]) {
      const result = validateBreachDocumentation(breach, ACTIVE_CATEGORIES);
      expect(result.ok).toBe(true);
      expect(result.fields).toEqual({});
    }
  });

  // @spec SLA-BREACH-023
  it('reports the 10-character explanation message the server reports', () => {
    const result = validateBreachDocumentation(validBreach({ explanation: 'too short' }), ACTIVE_CATEGORIES);
    expect(result.fields['breach.explanation']).toBe('Explain the delay in at least 10 characters.');
  });

  // @spec SLA-BREACH-023
  it('does not change its inputs', () => {
    const breach = deepFreeze(validOtherBreach({ explanation: '  Recording access was blocked\r\nall morning.  ' }));
    const categories = deepFreeze([...ACTIVE_CATEGORIES]);
    const before = snapshotOf({ breach, categories });
    validateBreachDocumentation(breach, categories);
    expect(snapshotOf({ breach, categories })).toEqual(before);
  });
});
