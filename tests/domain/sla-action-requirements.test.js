// SLA action requirements in the shared domain module (src/domain/sla.js,
// sub-slice 2d): `actionRequirements(evaluation, action, actor, now,
// directory)` returning `{ breach, comment, nextStageOwner, minLength }`.
//
// Expected values come from docs/intent/sla/sla-design.md, Breach
// Documentation, "Action requirements and client time":
//   - `breach` is true only when the action closes or withdraws an attempt
//     for which `breachRequirement` is true, so never for `saveCoachingDraft`,
//     `restoreDraft`, `adminReopen` from `closed`, or a continuation
//     documented on its predecessor;
//   - `comment` includes the overdue comment rule for `closeNotEscalated` and
//     `acceptCoaching`, and for `closeNotEscalated` the High or Critical rule
//     read from the open `qa_lead_review` attempt's
//     `effectiveSeveritySnapshot` (decision E7, SLA-CLOCK-012);
//   - `nextStageOwner` is true when the action opens a user-owned stage whose
//     default owner, from `defaultOwnerFor(evaluation, stageType, directory)`,
//     is not eligible under the Owner model;
//   - `minLength` is 10 whenever `comment` is true for `closeNotEscalated` or
//     `acceptCoaching`, and null when no comment is required and for every
//     other action;
// and from "Stage transitions driven by EVAL actions" (which attempt each
// action closes, withdraws or opens) and "Restore continuation" (a
// continuation of a noncompliant, documented predecessor closes as
// `documented_on_predecessor`). Decisions S5 and S6
// (docs/research/slice2-decisions.md) fix the fifth `directory` argument and
// the 10-character overdue comment of both actions.
//
// Fixtures: tests/helpers/server/sla-owner-fixtures.js. Every open attempt
// starts at START_ISO (Monday 2026-10-05 10:00 New York); NOW_ON_TIME is
// before every deadline and NOW_OVERDUE after every deadline (the 9-hour
// stages are due Tuesday 10:00, the 18-hour meets_standard review Wednesday
// 10:00). Every content version and QA Lead attempt has effective severity
// `meets_standard`, so the only comment rule in play is the overdue one,
// except in the High or Critical tests, whose review attempt carries a `high`
// or `critical` snapshot (the fixture keeps its 18-hour timing, which
// actionRequirements does not read).
//
// Contract choices this file makes where the designs name no detail:
//   - `action` is the EVAL action key string (`submit`, `closeNotEscalated`,
//     `returnForRework`, `assignToOperations`, `saveCoachingDraft`,
//     `submitCoaching`, `returnCoaching`, `acceptCoaching`, `adminReopen`,
//     `deleteDraft`, `restoreDraft`), and `now` an ISO instant.
//   - `directory` is an array of `{ id, name, role, status, programCodes }`
//     entries; `actor` is IAM's Actor shape.
//
// Not asserted (left for the slices that own them): `nextStageOwner` for
// `assignToOperations` (the assignee is a required input of that action, not
// a default) and any key beyond the four in the result. `nextStageOwner` for
// `adminReopen` reads the optional sixth argument `{ destination }` (the
// evaluation-workflow design, Interfaces); its cases are the last describe
// block. `restoreDraft` always reopens the QAS stage, so its
// `nextStageOwner` follows the Owner model rule that a restore always needs an
// eligible assignee, whether or not a stage opens.
//
// Test data only.
//
// Vitest project 'server' (node environment).
import { beforeEach, describe, expect, it } from 'vitest';

import * as sla from '../../src/domain/sla.js';
import {
  ACCOUNTS,
  DIRECTORY,
  NOW_ON_TIME,
  NOW_OVERDUE,
  REASSIGNED_AT_ISO,
  actorFor,
  assignedOpsEvaluation,
  buildSlaEvaluation,
  changedAccount,
  closedEvaluation,
  coachingDeliveredEvaluation,
  deletedDraftEvaluation,
  directoryFrom,
  draftEvaluation,
  inReviewEvaluation,
  resetFixtureIds,
  restoredDraftEvaluation,
  shiftIso,
  userOwner,
} from '../helpers/server/sla-owner-fixtures.js';
import { START_ISO } from '../helpers/server/timings.js';

const { actionRequirements } = sla;

const { admin, inactive, inactiveOps, opsPersonnel, qaLead, qas, qasTwo } = ACCOUNTS;

const QAS = actorFor(qas);
const QA_LEAD = actorFor(qaLead);
const OPS = actorFor(opsPersonnel);
const ADMIN = actorFor(admin);

const NONE = Object.freeze({ breach: false, comment: false, nextStageOwner: false, minLength: null });

/** A `submitted` evaluation whose closed qas_submission is owned by `owner`. */
const reviewWithQasOwner = (owner) => inReviewEvaluation({ qasOwnership: [userOwner(owner, { assignedAtIso: shiftIso(START_ISO, 1) })] });

/** A `coaching_delivered` evaluation whose closed ops_coaching is owned by `owner`. */
const verificationWithOpsOwner = (owner) =>
  coachingDeliveredEvaluation({ opsOwnership: [userOwner(owner, { assignedAtIso: shiftIso(START_ISO, 1), assignedByUserId: qaLead.id })] });

beforeEach(() => {
  resetFixtureIds();
});

describe('result shape and the overdue comment rule', () => {
  // @spec SLA-CLOCK-006, SLA-CLOCK-007, SLA-CLOCK-010
  it('closeNotEscalated on an overdue review requires breach documentation and a comment of at least 10 characters', () => {
    expect(actionRequirements(inReviewEvaluation(), 'closeNotEscalated', QA_LEAD, NOW_OVERDUE, DIRECTORY)).toEqual({
      breach: true,
      comment: true,
      nextStageOwner: false,
      minLength: 10,
    });
  });

  // @spec SLA-CLOCK-006, SLA-CLOCK-010
  it('closeNotEscalated on a meets_standard review that is on time requires nothing', () => {
    expect(actionRequirements(inReviewEvaluation(), 'closeNotEscalated', QA_LEAD, NOW_ON_TIME, DIRECTORY)).toEqual(NONE);
  });

  // @spec SLA-CLOCK-006, SLA-CLOCK-010, SLA-CLOCK-012
  it.each(['high', 'critical'])('closeNotEscalated on a %s review that is on time requires a comment of at least 10 characters and no breach', (severity) => {
    expect(actionRequirements(inReviewEvaluation({ severity }), 'closeNotEscalated', QA_LEAD, NOW_ON_TIME, DIRECTORY)).toEqual({
      breach: false,
      comment: true,
      nextStageOwner: false,
      minLength: 10,
    });
  });

  // @spec SLA-CLOCK-012
  it('closeNotEscalated on an overdue critical review requires breach documentation and one comment of at least 10 characters', () => {
    expect(actionRequirements(inReviewEvaluation({ severity: 'critical' }), 'closeNotEscalated', QA_LEAD, NOW_OVERDUE, DIRECTORY)).toEqual({
      breach: true,
      comment: true,
      nextStageOwner: false,
      minLength: 10,
    });
  });

  // @spec SLA-CLOCK-006, SLA-CLOCK-007, SLA-CLOCK-010
  it('acceptCoaching on an overdue verification requires breach documentation and a comment of at least 10 characters', () => {
    expect(actionRequirements(coachingDeliveredEvaluation(), 'acceptCoaching', QA_LEAD, NOW_OVERDUE, DIRECTORY)).toEqual({
      breach: true,
      comment: true,
      nextStageOwner: false,
      minLength: 10,
    });
  });

  // @spec SLA-CLOCK-006, SLA-CLOCK-010
  it('acceptCoaching on a verification that is on time requires nothing', () => {
    expect(actionRequirements(coachingDeliveredEvaluation(), 'acceptCoaching', QA_LEAD, NOW_ON_TIME, DIRECTORY)).toEqual(NONE);
  });

  // @spec SLA-CLOCK-010
  it('returns minLength null for every other action, even when it closes an overdue attempt', () => {
    const cases = [
      ['submit', draftEvaluation(qas), QAS],
      ['returnForRework', inReviewEvaluation(), QA_LEAD],
      ['assignToOperations', inReviewEvaluation(), QA_LEAD],
      ['saveCoachingDraft', assignedOpsEvaluation(), OPS],
      ['submitCoaching', assignedOpsEvaluation(), OPS],
      ['returnCoaching', coachingDeliveredEvaluation(), QA_LEAD],
      ['adminReopen', assignedOpsEvaluation(), ADMIN],
      ['deleteDraft', draftEvaluation(qas), ADMIN],
      ['restoreDraft', deletedDraftEvaluation('noncompliant'), ADMIN],
    ];
    for (const [action, evaluation, actor] of cases) {
      expect(actionRequirements(evaluation, action, actor, NOW_OVERDUE, DIRECTORY).minLength, action).toBeNull();
    }
  });
});

describe('breach', () => {
  // @spec SLA-CLOCK-007
  it('is true for submit when the open qas_submission is overdue, and false while it is on time', () => {
    const draft = draftEvaluation(qas);
    expect(actionRequirements(draft, 'submit', QAS, NOW_OVERDUE, DIRECTORY)).toMatchObject({ breach: true, nextStageOwner: false, minLength: null });
    expect(actionRequirements(draft, 'submit', QAS, NOW_ON_TIME, DIRECTORY).breach).toBe(false);
  });

  // @spec SLA-CLOCK-007
  it('is true for every QA Lead review decision that closes an overdue review', () => {
    const review = inReviewEvaluation();
    for (const action of ['closeNotEscalated', 'returnForRework', 'assignToOperations']) {
      expect(actionRequirements(review, action, QA_LEAD, NOW_OVERDUE, DIRECTORY).breach, action).toBe(true);
      expect(actionRequirements(review, action, QA_LEAD, NOW_ON_TIME, DIRECTORY).breach, action).toBe(false);
    }
  });

  // @spec SLA-CLOCK-007
  it('is never true for saveCoachingDraft, while submitCoaching on the same overdue attempt is', () => {
    const coaching = assignedOpsEvaluation();
    expect(actionRequirements(coaching, 'saveCoachingDraft', OPS, NOW_OVERDUE, DIRECTORY)).toEqual(NONE);
    expect(actionRequirements(coaching, 'submitCoaching', OPS, NOW_OVERDUE, DIRECTORY).breach).toBe(true);
  });

  // @spec SLA-CLOCK-007
  it('is true for returnCoaching and acceptCoaching on an overdue verification', () => {
    const verification = coachingDeliveredEvaluation();
    expect(actionRequirements(verification, 'returnCoaching', QA_LEAD, NOW_OVERDUE, DIRECTORY).breach).toBe(true);
    expect(actionRequirements(verification, 'acceptCoaching', QA_LEAD, NOW_OVERDUE, DIRECTORY).breach).toBe(true);
  });

  // @spec SLA-CLOCK-007
  it('is true for the withdrawals deleteDraft and adminReopen when the attempt they withdraw is overdue', () => {
    expect(actionRequirements(draftEvaluation(qas), 'deleteDraft', ADMIN, NOW_OVERDUE, DIRECTORY).breach).toBe(true);
    expect(actionRequirements(draftEvaluation(qas), 'deleteDraft', ADMIN, NOW_ON_TIME, DIRECTORY).breach).toBe(false);
    expect(actionRequirements(assignedOpsEvaluation(), 'adminReopen', ADMIN, NOW_OVERDUE, DIRECTORY).breach).toBe(true);
    expect(actionRequirements(coachingDeliveredEvaluation(), 'adminReopen', ADMIN, NOW_OVERDUE, DIRECTORY).breach).toBe(true);
  });

  // @spec SLA-CLOCK-007
  it('is false for adminReopen from closed, which has no open attempt to withdraw', () => {
    const closed = closedEvaluation();
    expect(closed.slaAttempts.every((a) => a.closedAtIso !== null)).toBe(true);
    expect(actionRequirements(closed, 'adminReopen', ADMIN, NOW_OVERDUE, DIRECTORY).breach).toBe(false);
  });

  // @spec SLA-CLOCK-007
  it('is false for restoreDraft, whatever the withdrawn attempt\'s outcome and the deadline', () => {
    expect(actionRequirements(deletedDraftEvaluation('noncompliant'), 'restoreDraft', ADMIN, NOW_OVERDUE, DIRECTORY).breach).toBe(false);
    expect(actionRequirements(deletedDraftEvaluation('not_applicable'), 'restoreDraft', ADMIN, NOW_OVERDUE, DIRECTORY).breach).toBe(false);
  });

  // @spec SLA-CLOCK-007
  it('is false for a continuation whose noncompliant predecessor was documented, on submit and on delete', () => {
    const restored = restoredDraftEvaluation('noncompliant');
    expect(restored.slaAttempts[1].continuesAttemptId).toBe(restored.slaAttempts[0].id);
    expect(actionRequirements(restored, 'submit', QAS, NOW_OVERDUE, DIRECTORY).breach).toBe(false);
    expect(actionRequirements(restored, 'deleteDraft', ADMIN, NOW_OVERDUE, DIRECTORY).breach).toBe(false);
  });

  // @spec SLA-CLOCK-007
  it('is true for a continuation of a not_applicable predecessor once the shared deadline has passed', () => {
    const restored = restoredDraftEvaluation('not_applicable');
    expect(actionRequirements(restored, 'submit', QAS, NOW_OVERDUE, DIRECTORY).breach).toBe(true);
    expect(actionRequirements(restored, 'submit', QAS, NOW_ON_TIME, DIRECTORY).breach).toBe(false);
  });
});

describe('nextStageOwner', () => {
  // @spec SLA-CLOCK-006, SLA-OWNER-008
  it('is true for returnForRework when the latest QAS-stage owner is inactive', () => {
    expect(actionRequirements(reviewWithQasOwner(inactive), 'returnForRework', QA_LEAD, NOW_ON_TIME, DIRECTORY)).toMatchObject({
      breach: false,
      nextStageOwner: true,
      minLength: null,
    });
  });

  // @spec SLA-CLOCK-006
  it('is false for returnForRework when the latest QAS-stage owner is still eligible', () => {
    expect(actionRequirements(reviewWithQasOwner(qas), 'returnForRework', QA_LEAD, NOW_ON_TIME, DIRECTORY)).toMatchObject({
      breach: false,
      nextStageOwner: false,
      minLength: null,
    });
  });

  // @spec SLA-CLOCK-006, SLA-OWNER-008
  it('reads the current owner after a reassignment of the QAS-stage attempt', () => {
    const toActive = inReviewEvaluation({
      qasOwnership: [
        userOwner(inactive, { assignedAtIso: shiftIso(START_ISO, 1), releasedAtIso: shiftIso(REASSIGNED_AT_ISO, 1) }),
        userOwner(qasTwo, { assignedAtIso: shiftIso(REASSIGNED_AT_ISO, 1), reason: 'reassigned', assignedByUserId: qaLead.id }),
      ],
    });
    expect(actionRequirements(toActive, 'returnForRework', QA_LEAD, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(false);

    const toInactive = inReviewEvaluation({
      qasOwnership: [
        userOwner(qas, { assignedAtIso: shiftIso(START_ISO, 1), releasedAtIso: shiftIso(REASSIGNED_AT_ISO, 1) }),
        userOwner(inactive, { assignedAtIso: shiftIso(REASSIGNED_AT_ISO, 1), reason: 'reassigned', assignedByUserId: qaLead.id }),
      ],
    });
    expect(actionRequirements(toInactive, 'returnForRework', QA_LEAD, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(true);
  });

  // @spec SLA-CLOCK-006
  it('reads eligibility from the directory argument: a QAS whose role changed needs a next owner', () => {
    const review = reviewWithQasOwner(qas);
    const roleChanged = directoryFrom(ACCOUNTS, { replace: [changedAccount(qas, { role: 'qa_lead' })] });
    const unassigned = directoryFrom(ACCOUNTS, { replace: [changedAccount(qas, { programCodes: ['OTHER'] })] });

    expect(actionRequirements(review, 'returnForRework', QA_LEAD, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(false);
    expect(actionRequirements(review, 'returnForRework', QA_LEAD, NOW_ON_TIME, roleChanged).nextStageOwner).toBe(true);
    expect(actionRequirements(review, 'returnForRework', QA_LEAD, NOW_ON_TIME, unassigned).nextStageOwner).toBe(true);
  });

  // @spec SLA-CLOCK-006
  it('is true for returnCoaching when the latest ops_coaching owner is no longer eligible', () => {
    expect(actionRequirements(verificationWithOpsOwner(opsPersonnel), 'returnCoaching', QA_LEAD, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(false);
    expect(actionRequirements(verificationWithOpsOwner(inactiveOps), 'returnCoaching', QA_LEAD, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(true);
    const opsNowLead = directoryFrom(ACCOUNTS, { replace: [changedAccount(opsPersonnel, { role: 'ops_lead' })] });
    expect(actionRequirements(verificationWithOpsOwner(opsPersonnel), 'returnCoaching', QA_LEAD, NOW_ON_TIME, opsNowLead).nextStageOwner).toBe(true);
  });

  // @spec SLA-CLOCK-006
  it('is true for restoreDraft when the withdrawn qas_submission owner is ineligible, false when eligible', () => {
    expect(actionRequirements(deletedDraftEvaluation('not_applicable', inactive), 'restoreDraft', ADMIN, NOW_ON_TIME, DIRECTORY)).toEqual({
      breach: false,
      comment: false,
      nextStageOwner: true,
      minLength: null,
    });
    expect(actionRequirements(deletedDraftEvaluation('not_applicable', qas), 'restoreDraft', ADMIN, NOW_ON_TIME, DIRECTORY)).toEqual(NONE);
  });

  // @spec SLA-CLOCK-006
  it("is true for restoreDraft of a draft with no attempt whose assignedQasUserId is ineligible, whether or not a stage opens", () => {
    const deleted = { atIso: START_ISO, byUserId: admin.id, reason: 'Duplicate draft entered by mistake.' };
    const noAttempt = (owner) => buildSlaEvaluation({ qasUserId: owner.id, assignedQasUserId: owner.id, deleted, slaAttempts: [] });
    expect(actionRequirements(noAttempt(inactive), 'restoreDraft', ADMIN, NOW_ON_TIME, DIRECTORY)).toEqual({ ...NONE, nextStageOwner: true });
    expect(actionRequirements(noAttempt(qas), 'restoreDraft', ADMIN, NOW_ON_TIME, DIRECTORY)).toEqual(NONE);
  });

  // @spec SLA-CLOCK-006
  it('is false for actions that open no user-owned stage, even with an ineligible earlier owner or an empty pool', () => {
    const review = reviewWithQasOwner(inactive);
    expect(actionRequirements(review, 'closeNotEscalated', QA_LEAD, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(false);

    const verification = verificationWithOpsOwner(inactiveOps);
    expect(actionRequirements(verification, 'acceptCoaching', QA_LEAD, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(false);

    const draft = draftEvaluation(qas);
    expect(actionRequirements(draft, 'submit', QAS, NOW_ON_TIME, DIRECTORY).nextStageOwner).toBe(false);

    const coaching = assignedOpsEvaluation(opsPersonnel);
    expect(actionRequirements(coaching, 'submitCoaching', OPS, NOW_ON_TIME, directoryFrom(ACCOUNTS, { replace: [changedAccount(qaLead, { status: 'inactive' })] })).nextStageOwner).toBe(false);
  });
});

// Sub-slice 2e: the optional sixth argument `{ destination }`, read only for
// `adminReopen` (evaluation-workflow design, Interfaces: actionRequirements;
// build contract 2e, B2). The reopening opens `destination`, or `qas_rework`
// when none is given; `qa_lead_review` is a pool stage and never needs a next
// owner. The default QAS owner of `qas_rework` is the current owner of the
// latest QAS-stage attempt (`defaultOwnerFor`), here the `qas` account, made
// ineligible by deactivating it in the directory.
describe('nextStageOwner for adminReopen by destination', () => {
  const qasInactive = directoryFrom(ACCOUNTS, { replace: [changedAccount(qas, { status: 'inactive' })] });

  // @spec SLA-CLOCK-006
  it('is true for destination qas_rework only while the default QAS is ineligible', () => {
    for (const evaluation of [assignedOpsEvaluation(), coachingDeliveredEvaluation(), closedEvaluation()]) {
      expect(actionRequirements(evaluation, 'adminReopen', ADMIN, NOW_ON_TIME, DIRECTORY, { destination: 'qas_rework' }).nextStageOwner).toBe(false);
      expect(actionRequirements(evaluation, 'adminReopen', ADMIN, NOW_ON_TIME, qasInactive, { destination: 'qas_rework' }).nextStageOwner).toBe(true);
    }
  });

  // @spec SLA-CLOCK-006
  it('is never true for destination qa_lead_review, whose stage is the qa_lead pool', () => {
    for (const evaluation of [assignedOpsEvaluation(), coachingDeliveredEvaluation(), closedEvaluation()]) {
      expect(actionRequirements(evaluation, 'adminReopen', ADMIN, NOW_ON_TIME, DIRECTORY, { destination: 'qa_lead_review' }).nextStageOwner).toBe(false);
      expect(actionRequirements(evaluation, 'adminReopen', ADMIN, NOW_ON_TIME, qasInactive, { destination: 'qa_lead_review' }).nextStageOwner).toBe(false);
    }
  });

  // @spec SLA-CLOCK-006
  it('answers for qas_rework when no sixth argument is given, and leaves breach and comment unchanged', () => {
    const evaluation = assignedOpsEvaluation();
    expect(actionRequirements(evaluation, 'adminReopen', ADMIN, NOW_ON_TIME, DIRECTORY)).toEqual(NONE);
    expect(actionRequirements(evaluation, 'adminReopen', ADMIN, NOW_ON_TIME, qasInactive)).toEqual({ ...NONE, nextStageOwner: true });
    expect(actionRequirements(evaluation, 'adminReopen', ADMIN, NOW_OVERDUE, qasInactive, { destination: 'qa_lead_review' })).toEqual({ ...NONE, breach: true });
  });

  // @spec SLA-CLOCK-006
  it('ignores the destination for every other action', () => {
    const review = reviewWithQasOwner(qas);
    expect(actionRequirements(review, 'returnForRework', QA_LEAD, NOW_ON_TIME, qasInactive, { destination: 'qa_lead_review' }).nextStageOwner).toBe(true);
    expect(actionRequirements(review, 'closeNotEscalated', QA_LEAD, NOW_ON_TIME, qasInactive, { destination: 'qas_rework' }).nextStageOwner).toBe(false);
  });
});
