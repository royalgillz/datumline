// SLA ownership in the shared domain module (src/domain/sla.js, sub-slice
// 2d): the current owner of an attempt, default owners, owner eligibility,
// missing-owner reasons, who may end a stage, and the owner checks of
// `openAttempt` and `continueWithdrawnAttempt`.
//
// Functions under test (SLA design, Interfaces, Shared domain functions):
//   defaultOwnerFor(evaluation, stageType, directory)
//   eligibleOwnersFor(evaluation, stageType, directory)
//   missingOwnerReason(attempt, directory)
//   canActOnStage(attempt, actor, directory)
//   openAttempt(evaluation, { stageType, owner, atIso, startBasis,
//     effectiveSeverity, calendar, slaConfig, directory, ids })
//   continueWithdrawnAttempt(evaluation, { atIso, owner, directory, ids })
//   closeOpenAttempt(evaluation, { atIso, closureReason, actorUserId, breach,
//     activeCategories })
//   SlaError (code, message, fields, details)
//
// Expected values come from docs/intent/sla/sla-design.md, "SLA Attempt
// Model" and "Owner model" (the default owner and eligible owner table,
// "Eligibility at open", "Missing-owner reasons", "Who may end a stage") and
// the Interfaces section (a DEFAULT_OWNER_INELIGIBLE SlaError holds the
// `fields.nextStageOwnerUserId` message naming the person and `details`
// `{ stageType, defaultOwnerUserId, reason }`), with the example message
// "Jordan Lee can no longer take this stage. Choose another owner." of
// SLA-OWNER-017 applied to the fictional test account names.
// DATA-DOMAIN-012 (platform-audit section 14) asks for new tests of the
// V1.103-only helpers `missingOwnerReason` and `eligibleOwnersForAttempt`; the
// V1.103 code matched eligibility by program name (WF-22), which the
// "Haven"-named user and the program-name holder below would expose.
//
// Fixtures: tests/helpers/server/sla-owner-fixtures.js, built on
// IAM_TEST_ACCOUNTS (qas, qaLead, opsPersonnel, opsLead, director, admin,
// outsider: a QAS of OTHER, inactive: an inactive QAS, multi: an Ops Lead of
// both programs, unset: an active QAS without a password) plus extra accounts
// (qasTwo, opsTwo, inactiveQaLead, outsiderQaLead, inactiveOps, havenNamed,
// programNameHolder, nameTwin). Inputs are deeply frozen, so a function that
// changed its input would throw.
//
// Contract choices this file makes where the designs name no detail:
//   - `directory` is an array of `{ id, name, role, status, programCodes }`
//     entries (the bootstrap directory projection).
//   - `defaultOwnerFor` returns an owner descriptor carrying `ownerKind` and
//     `ownerUserId` (and `ownerRole` for a pool); extra keys are allowed.
//   - `eligibleOwnersFor` elements are compared through ownerKey(): a role
//     pool by `ownerKind`/`ownerRole`, a user by `ownerUserId`, `userId` or
//     `id`. Order is not asserted.
//   - `openAttempt`, `continueWithdrawnAttempt` and `closeOpenAttempt` return
//     the new evaluation; the attempt is found by `ids.attemptId`.
//   - The draft's QAS (`assignedQasUserId`) is the saving QAS of a draft that
//     has no attempt yet (evaluation-workflow design: `assignedQasUserId`
//     starts as the creating QAS).
//
// Not asserted, because no design or spec fixes it: the text of the
// VALIDATION_FAILED message for a chosen owner (only that it is a non-empty
// string), `ownerRole` on a user-owned entry, the `reason` key of the entry an
// attempt opens with, and attempt timing (covered by the attempt lifecycle
// tests).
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
  OTHER_PROGRAM,
  REASSIGNED_AT_ISO,
  actorFor,
  buildAttempt,
  changedAccount,
  coachingDeliveredEvaluation,
  currentEntry,
  deletedDraftEvaluation,
  directoryFrom,
  draftEvaluation,
  fixtureId,
  inReviewEvaluation,
  ownerKey,
  poolOwner,
  programCalendar,
  programSlaConfig,
  resetFixtureIds,
  secondRoundEvaluation,
  shiftIso,
  thrownBy,
  userOwner,
} from '../helpers/server/sla-owner-fixtures.js';
import { START_ISO } from '../helpers/server/timings.js';

const { canActOnStage, closeOpenAttempt, continueWithdrawnAttempt, defaultOwnerFor, eligibleOwnersFor, missingOwnerReason, openAttempt, SlaError } = sla;

const {
  admin,
  director,
  inactive,
  inactiveOps,
  inactiveQaLead,
  havenNamed,
  multi,
  nameTwin,
  opsLead,
  opsPersonnel,
  opsTwo,
  outsider,
  outsiderQaLead,
  programNameHolder,
  qaLead,
  qas,
  qasTwo,
  unset,
} = ACCOUNTS;

/** The QAS account after an Administrator changed its role to QA Lead (same ID). */
const qasNowQaLead = changedAccount(qas, { role: 'qa_lead' });
/** The Ops Personnel account after its role changed to Operational Lead (same ID). */
const opsNowOpsLead = changedAccount(opsPersonnel, { role: 'ops_lead' });

/**
 * The directory without `outsiderQaLead`, the one active QA Lead assigned to
 * OTHER, so OTHER has no eligible QA Lead (Owner model: "Active QA Lead
 * assigned to the program"; the canActOnStage tests below rely on that
 * account being eligible in OTHER).
 */
const NO_OTHER_QA_LEAD = directoryFrom(ACCOUNTS, { omit: [ACCOUNTS.outsiderQaLead.id] });

/** Arguments of openAttempt with the default calendar and SLA configuration. */
function openArgs(stageType, owner, { directory = DIRECTORY, atIso = NOW_ON_TIME, effectiveSeverity = null, startBasis = 'transition' } = {}) {
  return {
    stageType,
    owner,
    atIso,
    startBasis,
    effectiveSeverity,
    calendar: programCalendar(),
    slaConfig: programSlaConfig(),
    directory,
    ids: { attemptId: fixtureId('ATT'), ownershipEntryId: fixtureId('OWN') },
  };
}

function attemptById(evaluation, id) {
  return evaluation.slaAttempts.find((a) => a.id === id);
}

function openAttemptIn(evaluation) {
  return evaluation.slaAttempts.find((a) => a.closedAtIso === null);
}

const keysOf = (list) => list.map(ownerKey).sort();
const sortedIds = (...accounts) => accounts.map((a) => a.id).sort();

beforeEach(() => {
  resetFixtureIds();
});

describe('current owner of an attempt', () => {
  // @spec SLA-OWNER-004
  it('reads the one entry with releasedAtIso null, not the first entry, as the current owner', () => {
    const attempt = buildAttempt({
      stageType: 'qas_submission',
      startBasis: 'first_save',
      ownership: [
        userOwner(qas, { releasedAtIso: REASSIGNED_AT_ISO }),
        userOwner(inactive, { assignedAtIso: REASSIGNED_AT_ISO, reason: 'reassigned', assignedByUserId: qaLead.id }),
      ],
    });
    expect(missingOwnerReason(attempt, DIRECTORY)).toBe('user_inactive');
    expect(canActOnStage(attempt, actorFor(inactive), DIRECTORY)).toBe(true);
    expect(canActOnStage(attempt, actorFor(qas), DIRECTORY)).toBe(false);
  });

  // @spec SLA-OWNER-004
  it('treats a valid current owner as valid even when a released earlier owner is now inactive', () => {
    const attempt = buildAttempt({
      stageType: 'qas_submission',
      startBasis: 'first_save',
      ownership: [
        userOwner(inactive, { releasedAtIso: REASSIGNED_AT_ISO }),
        userOwner(qas, { assignedAtIso: REASSIGNED_AT_ISO, reason: 'reassigned', assignedByUserId: admin.id }),
      ],
    });
    expect(missingOwnerReason(attempt, DIRECTORY)).toBeNull();
    expect(canActOnStage(attempt, actorFor(qas), DIRECTORY)).toBe(true);
    expect(canActOnStage(attempt, actorFor(inactive), DIRECTORY)).toBe(false);
  });

  // @spec SLA-OWNER-005
  it('leaves a released entry\'s releasedAtIso unchanged when the attempt closes', () => {
    const released = userOwner(qas, { releasedAtIso: REASSIGNED_AT_ISO });
    const current = userOwner(qasTwo, { assignedAtIso: REASSIGNED_AT_ISO, reason: 'reassigned', assignedByUserId: qaLead.id });
    const evaluation = draftEvaluation(qas);
    const reassigned = {
      ...evaluation,
      assignedQasUserId: qasTwo.id,
      slaAttempts: [{ ...evaluation.slaAttempts[0], ownershipHistory: [released, current] }],
    };
    const attemptId = reassigned.slaAttempts[0].id;

    const next = closeOpenAttempt(reassigned, { atIso: NOW_ON_TIME, closureReason: 'submitted', actorUserId: qasTwo.id, breach: null, activeCategories: [] });

    const closedAttempt = attemptById(next, attemptId);
    expect(closedAttempt.closedAtIso).toBe(NOW_ON_TIME);
    expect(closedAttempt.ownershipHistory[0]).toEqual(released);
    expect(closedAttempt.ownershipHistory[0].releasedAtIso).toBe(REASSIGNED_AT_ISO);
    expect(reassigned.slaAttempts[0].ownershipHistory[0].releasedAtIso).toBe(REASSIGNED_AT_ISO);
  });

  // @spec SLA-OWNER-005
  it('leaves every ownership entry of earlier attempts unchanged when the next attempt opens', () => {
    const evaluation = inReviewEvaluation({ reviewClosure: { atIso: NOW_ON_TIME, kind: 'completed', reason: 'returned_for_rework', byUserId: qaLead.id, outcome: 'compliant' } });
    const before = evaluation.slaAttempts.map((a) => a.ownershipHistory);

    const args = openArgs('qas_rework', { ownerKind: 'user', ownerUserId: qas.id, chosen: false });
    const next = openAttempt(evaluation, args);

    expect(next.slaAttempts.slice(0, 2).map((a) => a.ownershipHistory)).toEqual(before);
    expect(next.slaAttempts).toHaveLength(3);
  });

  // @spec SLA-OWNER-006
  it('routes by ownerUserId: a renamed owner can still act and a user named like the snapshot cannot', () => {
    const renamedDirectory = directoryFrom(ACCOUNTS, { replace: [changedAccount(qas, { name: 'Test QAS Renamed' })] });
    const attempt = buildAttempt({ stageType: 'qas_submission', startBasis: 'first_save', ownership: [userOwner(qas, { nameSnapshot: 'Test QAS' })] });

    expect(canActOnStage(attempt, actorFor(qas), renamedDirectory)).toBe(true);
    expect(nameTwin.name).toBe('Test QAS');
    expect(canActOnStage(attempt, actorFor(nameTwin), renamedDirectory)).toBe(false);
    expect(missingOwnerReason(attempt, renamedDirectory)).toBeNull();
  });

  // @spec SLA-OWNER-006
  it('ignores a snapshot that names a different person than the owner ID', () => {
    const attempt = buildAttempt({ stageType: 'qas_submission', startBasis: 'first_save', ownership: [userOwner(qas, { nameSnapshot: 'Test Second QAS' })] });

    expect(canActOnStage(attempt, actorFor(qas), DIRECTORY)).toBe(true);
    expect(canActOnStage(attempt, actorFor(qasTwo), DIRECTORY)).toBe(false);
  });
});

describe('default owners', () => {
  // @spec SLA-OWNER-007
  it('gives a draft\'s qas_submission to the QAS who saves it', () => {
    const draft = draftEvaluation(qas);
    const fresh = { ...draft, slaAttempts: [] };

    expect(defaultOwnerFor(fresh, 'qas_submission', DIRECTORY)).toMatchObject({ ownerKind: 'user', ownerUserId: qas.id });
  });

  // @spec SLA-OWNER-007
  it('opens the first-save qas_submission with the saving QAS as its one current owner', () => {
    const fresh = { ...draftEvaluation(qas), slaAttempts: [] };
    const args = openArgs('qas_submission', { ownerKind: 'user', ownerUserId: qas.id, chosen: false }, { atIso: START_ISO, startBasis: 'first_save' });

    const next = openAttempt(fresh, args);
    const attempt = attemptById(next, args.ids.attemptId);

    expect(attempt.stageType).toBe('qas_submission');
    expect(attempt.startBasis).toBe('first_save');
    expect(attempt.ownershipHistory).toHaveLength(1);
    expect(attempt.ownershipHistory[0]).toMatchObject({
      id: args.ids.ownershipEntryId,
      ownerKind: 'user',
      ownerUserId: qas.id,
      ownerNameSnapshot: 'Test QAS',
      assignedAtIso: START_ISO,
      releasedAtIso: null,
    });
  });

  // @spec SLA-OWNER-008
  it('gives qas_rework to the current owner of the latest QAS-stage attempt, not to the author', () => {
    const evaluation = secondRoundEvaluation();
    expect(evaluation.qasUserId).toBe(qas.id);

    expect(defaultOwnerFor(evaluation, 'qas_rework', DIRECTORY)).toMatchObject({ ownerKind: 'user', ownerUserId: qasTwo.id });
  });

  // @spec SLA-OWNER-008
  it('follows a reassignment of the qas_submission attempt', () => {
    const evaluation = inReviewEvaluation({
      qasOwnership: [
        userOwner(qas, { assignedAtIso: shiftIso(START_ISO, 1), releasedAtIso: shiftIso(REASSIGNED_AT_ISO, 1) }),
        userOwner(qasTwo, { assignedAtIso: shiftIso(REASSIGNED_AT_ISO, 1), reason: 'reassigned', assignedByUserId: qaLead.id }),
      ],
    });

    expect(defaultOwnerFor(evaluation, 'qas_rework', DIRECTORY)).toMatchObject({ ownerKind: 'user', ownerUserId: qasTwo.id });
  });

  // @spec SLA-OWNER-009
  it('gives qa_lead_review to the qa_lead role pool', () => {
    const evaluation = draftEvaluation(qas);

    expect(defaultOwnerFor(evaluation, 'qa_lead_review', DIRECTORY)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null });
  });

  // @spec SLA-OWNER-009
  it('opens qa_lead_review with a role_pool entry for qa_lead and no owner user', () => {
    const evaluation = inReviewEvaluation();
    const submittedOnly = { ...evaluation, slaAttempts: evaluation.slaAttempts.slice(0, 1) };
    const args = openArgs('qa_lead_review', { ownerKind: 'role_pool', ownerRole: 'qa_lead' }, { effectiveSeverity: 'meets_standard' });

    const next = openAttempt(submittedOnly, args);

    expect(currentEntry(attemptById(next, args.ids.attemptId))).toMatchObject({
      ownerKind: 'role_pool',
      ownerRole: 'qa_lead',
      ownerUserId: null,
      ownerNameSnapshot: 'qa_lead',
      releasedAtIso: null,
    });
  });

  // @spec SLA-OWNER-010
  it('opens ops_coaching through Assign to Operations with the chosen assignee as owner', () => {
    const evaluation = inReviewEvaluation({ reviewClosure: { atIso: NOW_ON_TIME, kind: 'completed', reason: 'assigned_to_operations', byUserId: qaLead.id, outcome: 'compliant' } });
    const args = openArgs('ops_coaching', { ownerKind: 'user', ownerUserId: opsTwo.id, chosen: true });

    const next = openAttempt(evaluation, args);

    expect(currentEntry(attemptById(next, args.ids.attemptId))).toMatchObject({
      ownerKind: 'user',
      ownerUserId: opsTwo.id,
      ownerNameSnapshot: 'Test Second Ops Personnel',
      releasedAtIso: null,
    });
  });

  // @spec SLA-OWNER-011
  it('gives ops_coaching on Return to Operations to the current owner of the latest ops_coaching attempt', () => {
    const evaluation = coachingDeliveredEvaluation({
      opsOwnership: [
        userOwner(opsPersonnel, { assignedAtIso: shiftIso(START_ISO, 1), releasedAtIso: shiftIso(REASSIGNED_AT_ISO, 1), assignedByUserId: qaLead.id }),
        userOwner(opsTwo, { assignedAtIso: shiftIso(REASSIGNED_AT_ISO, 1), reason: 'reassigned', assignedByUserId: opsLead.id }),
      ],
    });

    expect(defaultOwnerFor(evaluation, 'ops_coaching', DIRECTORY)).toMatchObject({ ownerKind: 'user', ownerUserId: opsTwo.id });
  });

  // @spec SLA-OWNER-012
  it('gives qa_lead_verification to the qa_lead role pool', () => {
    const evaluation = coachingDeliveredEvaluation();

    expect(defaultOwnerFor(evaluation, 'qa_lead_verification', DIRECTORY)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null });
  });

  // @spec SLA-OWNER-020
  it('reports an ineligible default owner as is and never substitutes another user', () => {
    const evaluation = inReviewEvaluation({ qasOwnership: [userOwner(inactive, { assignedAtIso: shiftIso(START_ISO, 1) })] });

    expect(defaultOwnerFor(evaluation, 'qas_rework', DIRECTORY)).toMatchObject({ ownerKind: 'user', ownerUserId: inactive.id });
  });
});

describe('owner eligibility', () => {
  const havenEvaluation = draftEvaluation(qas);
  const otherEvaluation = inReviewEvaluation({ programCode: OTHER_PROGRAM, qasOwnership: [userOwner(outsider, { assignedAtIso: shiftIso(START_ISO, 1) })] });

  // @spec SLA-OWNER-013, SLA-OWNER-029, DATA-DOMAIN-012
  it('lists only active QAS assigned to the program for qas_submission and qas_rework, with no pool', () => {
    const expected = sortedIds(qas, unset, qasTwo, nameTwin);

    expect(keysOf(eligibleOwnersFor(havenEvaluation, 'qas_submission', DIRECTORY))).toEqual(expected);
    expect(keysOf(eligibleOwnersFor(havenEvaluation, 'qas_rework', DIRECTORY))).toEqual(expected);
  });

  // @spec SLA-OWNER-014, SLA-OWNER-029, DATA-DOMAIN-012
  it('lists the active QA Leads assigned to the program plus the qa_lead pool for both QA Lead stages', () => {
    const expected = [...sortedIds(qaLead), 'pool:qa_lead'].sort();

    expect(keysOf(eligibleOwnersFor(havenEvaluation, 'qa_lead_review', DIRECTORY))).toEqual(expected);
    expect(keysOf(eligibleOwnersFor(havenEvaluation, 'qa_lead_verification', DIRECTORY))).toEqual(expected);
  });

  // @spec SLA-OWNER-014, SLA-OWNER-029
  it('still offers the qa_lead pool for a program with no eligible QA Lead', () => {
    expect(keysOf(eligibleOwnersFor(otherEvaluation, 'qa_lead_review', NO_OTHER_QA_LEAD))).toEqual(['pool:qa_lead']);
  });

  // @spec SLA-OWNER-015, SLA-OWNER-029, DATA-DOMAIN-012
  it('lists only active Operational Personnel assigned to the program for ops_coaching', () => {
    expect(keysOf(eligibleOwnersFor(havenEvaluation, 'ops_coaching', DIRECTORY))).toEqual(sortedIds(opsPersonnel, opsTwo));
  });

  // @spec SLA-OWNER-013, SLA-OWNER-014, SLA-OWNER-015
  it('excludes inactive users, other programs and other roles from every stage', () => {
    const excluded = [inactive, outsider, inactiveQaLead, outsiderQaLead, inactiveOps, opsLead, multi, director, admin].map((a) => a.id);
    for (const stageType of ['qas_submission', 'qas_rework', 'qa_lead_review', 'ops_coaching', 'qa_lead_verification']) {
      const keys = keysOf(eligibleOwnersFor(havenEvaluation, stageType, DIRECTORY));
      for (const id of excluded) expect(keys, `${stageType} must not list ${id}`).not.toContain(id);
    }
  });

  // @spec SLA-OWNER-016, DATA-DOMAIN-012
  it('checks program assignment by programCode, never by program name', () => {
    expect(havenEvaluation.programNameSnapshot).toBe('Haven');
    expect(havenNamed.name).toBe('Haven');
    expect(programNameHolder.programCodes).toEqual(['Haven']);

    const havenKeys = keysOf(eligibleOwnersFor(havenEvaluation, 'qas_submission', DIRECTORY));
    expect(havenKeys).not.toContain(havenNamed.id);
    expect(havenKeys).not.toContain(programNameHolder.id);

    expect(keysOf(eligibleOwnersFor(otherEvaluation, 'qas_submission', DIRECTORY))).toEqual(sortedIds(outsider, havenNamed));
  });

  // @spec SLA-OWNER-016, SLA-OWNER-037
  it('refuses to open a stage for a "Haven"-named user of another program', () => {
    const evaluation = inReviewEvaluation({ reviewClosure: { atIso: NOW_ON_TIME, kind: 'completed', reason: 'returned_for_rework', byUserId: qaLead.id, outcome: 'compliant' } });
    const err = thrownBy(() => openAttempt(evaluation, openArgs('qas_rework', { ownerKind: 'user', ownerUserId: havenNamed.id, chosen: true })));

    expect(err).toBeInstanceOf(SlaError);
    expect(err.code).toBe('VALIDATION_FAILED');
  });
});

describe('missingOwnerReason', () => {
  const qasAttempt = (owner) => buildAttempt({ stageType: 'qas_rework', ownership: [userOwner(owner)] });

  // @spec SLA-OWNER-036, DATA-DOMAIN-012
  it('returns null for a valid user owner and for a staffed pool', () => {
    expect(missingOwnerReason(qasAttempt(qas), DIRECTORY)).toBeNull();
    expect(missingOwnerReason(buildAttempt({ stageType: 'qa_lead_review', ownership: [poolOwner()] }), DIRECTORY)).toBeNull();
  });

  // @spec SLA-OWNER-036, DATA-DOMAIN-012
  it('returns user_missing for an owner ID that is not in the directory', () => {
    const directory = directoryFrom(ACCOUNTS, { omit: [qasTwo.id] });
    expect(missingOwnerReason(qasAttempt(qasTwo), directory)).toBe('user_missing');
  });

  // @spec SLA-OWNER-036, DATA-DOMAIN-012
  it('returns user_inactive, user_unassigned and user_role_changed for the matching owner', () => {
    expect(missingOwnerReason(qasAttempt(inactive), DIRECTORY)).toBe('user_inactive');
    expect(missingOwnerReason(qasAttempt(outsider), DIRECTORY)).toBe('user_unassigned');
    const roleChanged = directoryFrom(ACCOUNTS, { replace: [qasNowQaLead] });
    expect(missingOwnerReason(qasAttempt(qas), roleChanged)).toBe('user_role_changed');
  });

  // @spec SLA-OWNER-036, DATA-DOMAIN-012
  it('returns pool_empty for a qa_lead pool with no active eligible member in the program', () => {
    const otherPool = buildAttempt({ stageType: 'qa_lead_review', programCode: OTHER_PROGRAM, ownership: [poolOwner()] });
    expect(missingOwnerReason(otherPool, NO_OTHER_QA_LEAD)).toBe('pool_empty');

    const havenPool = buildAttempt({ stageType: 'qa_lead_verification', ownership: [poolOwner()] });
    const leadInactive = directoryFrom(ACCOUNTS, { replace: [changedAccount(qaLead, { status: 'inactive' })] });
    expect(missingOwnerReason(havenPool, leadInactive)).toBe('pool_empty');
  });

  // @spec SLA-OWNER-036
  it('returns the first applicable key in the order user_inactive, user_unassigned, user_role_changed', () => {
    const allThree = changedAccount(qas, { status: 'inactive', programCodes: [OTHER_PROGRAM], role: 'qa_lead' });
    expect(missingOwnerReason(qasAttempt(qas), directoryFrom(ACCOUNTS, { replace: [allThree] }))).toBe('user_inactive');

    const unassignedAndRole = changedAccount(qas, { programCodes: [OTHER_PROGRAM], role: 'qa_lead' });
    expect(missingOwnerReason(qasAttempt(qas), directoryFrom(ACCOUNTS, { replace: [unassignedAndRole] }))).toBe('user_unassigned');
  });

  // @spec SLA-OWNER-036
  it('checks the role eligible for the stage: an Ops Personnel owner whose role changed to Ops Lead', () => {
    const coaching = buildAttempt({ stageType: 'ops_coaching', ownership: [userOwner(opsPersonnel)] });
    expect(missingOwnerReason(coaching, DIRECTORY)).toBeNull();
    expect(missingOwnerReason(coaching, directoryFrom(ACCOUNTS, { replace: [opsNowOpsLead] }))).toBe('user_role_changed');
  });
});

describe('owner checks when a stage opens', () => {
  const reviewReturned = () =>
    inReviewEvaluation({
      qasOwnership: [userOwner(inactive, { assignedAtIso: shiftIso(START_ISO, 1) })],
      reviewClosure: { atIso: NOW_ON_TIME, kind: 'completed', reason: 'returned_for_rework', byUserId: qaLead.id, outcome: 'compliant' },
    });

  // @spec SLA-OWNER-017, SLA-OWNER-037
  it('throws DEFAULT_OWNER_INELIGIBLE naming the person when the default qas_rework owner is inactive', () => {
    const err = thrownBy(() => openAttempt(reviewReturned(), openArgs('qas_rework', { ownerKind: 'user', ownerUserId: inactive.id, chosen: false })));

    expect(err).toBeInstanceOf(SlaError);
    expect(err.code).toBe('DEFAULT_OWNER_INELIGIBLE');
    expect(err.fields).toEqual({ nextStageOwnerUserId: 'Test Inactive QAS can no longer take this stage. Choose another owner.' });
    expect(err.details).toEqual({ stageType: 'qas_rework', defaultOwnerUserId: inactive.id, reason: 'user_inactive' });
  });

  // @spec SLA-OWNER-017, SLA-OWNER-037
  it('throws DEFAULT_OWNER_INELIGIBLE with reason user_role_changed for a Return to Operations default', () => {
    const evaluation = coachingDeliveredEvaluation({
      verificationClosure: { atIso: NOW_ON_TIME, kind: 'completed', reason: 'coaching_returned', byUserId: qaLead.id, outcome: 'compliant' },
    });
    const directory = directoryFrom(ACCOUNTS, { replace: [opsNowOpsLead] });
    const err = thrownBy(() => openAttempt(evaluation, openArgs('ops_coaching', { ownerKind: 'user', ownerUserId: opsPersonnel.id, chosen: false }, { directory })));

    expect(err).toBeInstanceOf(SlaError);
    expect(err.code).toBe('DEFAULT_OWNER_INELIGIBLE');
    expect(err.fields).toEqual({ nextStageOwnerUserId: 'Test Ops Personnel can no longer take this stage. Choose another owner.' });
    expect(err.details).toEqual({ stageType: 'ops_coaching', defaultOwnerUserId: opsPersonnel.id, reason: 'user_role_changed' });
  });

  // @spec SLA-OWNER-017, SLA-OWNER-037
  it('throws DEFAULT_OWNER_INELIGIBLE from continueWithdrawnAttempt when the withdrawn attempt\'s owner is inactive', () => {
    const deleted = deletedDraftEvaluation('not_applicable', inactive);
    const restored = { ...deleted, deleted: null };
    const err = thrownBy(() =>
      continueWithdrawnAttempt(restored, {
        atIso: '2026-10-06T16:00:00.000Z',
        owner: { ownerKind: 'user', ownerUserId: inactive.id, chosen: false },
        directory: DIRECTORY,
        ids: { attemptId: fixtureId('ATT'), ownershipEntryId: fixtureId('OWN') },
      }),
    );

    expect(err).toBeInstanceOf(SlaError);
    expect(err.code).toBe('DEFAULT_OWNER_INELIGIBLE');
    expect(err.fields).toEqual({ nextStageOwnerUserId: 'Test Inactive QAS can no longer take this stage. Choose another owner.' });
    expect(err.details).toEqual({ stageType: 'qas_submission', defaultOwnerUserId: inactive.id, reason: 'user_inactive' });
  });

  // @spec SLA-OWNER-019, SLA-OWNER-037
  it('throws VALIDATION_FAILED on nextStageOwnerUserId for a chosen owner who is not eligible', () => {
    const err = thrownBy(() => openAttempt(reviewReturned(), openArgs('qas_rework', { ownerKind: 'user', ownerUserId: outsider.id, chosen: true })));

    expect(err).toBeInstanceOf(SlaError);
    expect(err.code).toBe('VALIDATION_FAILED');
    expect(Object.keys(err.fields)).toContain('nextStageOwnerUserId');
    expect(typeof err.fields.nextStageOwnerUserId).toBe('string');
    expect(err.fields.nextStageOwnerUserId.trim().length).toBeGreaterThan(0);
  });

  // @spec SLA-OWNER-019, SLA-OWNER-037
  it('throws VALIDATION_FAILED from continueWithdrawnAttempt for a chosen owner of another program', () => {
    const restored = { ...deletedDraftEvaluation('not_applicable', inactive), deleted: null };
    const err = thrownBy(() =>
      continueWithdrawnAttempt(restored, {
        atIso: '2026-10-06T16:00:00.000Z',
        owner: { ownerKind: 'user', ownerUserId: outsider.id, chosen: true },
        directory: DIRECTORY,
        ids: { attemptId: fixtureId('ATT'), ownershipEntryId: fixtureId('OWN') },
      }),
    );

    expect(err).toBeInstanceOf(SlaError);
    expect(err.code).toBe('VALIDATION_FAILED');
    expect(typeof err.fields.nextStageOwnerUserId).toBe('string');
  });

  // @spec SLA-OWNER-037
  it('always opens a role_pool owner, even when the program has no eligible QA Lead', () => {
    const evaluation = inReviewEvaluation({ programCode: OTHER_PROGRAM, qasOwnership: [userOwner(outsider, { assignedAtIso: shiftIso(START_ISO, 1) })] });
    const noOpen = { ...evaluation, slaAttempts: evaluation.slaAttempts.slice(0, 1) };
    const args = openArgs('qa_lead_review', { ownerKind: 'role_pool', ownerRole: 'qa_lead' }, { effectiveSeverity: 'meets_standard', directory: NO_OTHER_QA_LEAD });
    args.calendar = programCalendar(OTHER_PROGRAM);
    args.slaConfig = programSlaConfig(OTHER_PROGRAM);

    const next = openAttempt(noOpen, args);
    const attempt = attemptById(next, args.ids.attemptId);

    expect(attempt.closedAtIso).toBeNull();
    expect(currentEntry(attempt)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null });
    expect(missingOwnerReason(attempt, NO_OTHER_QA_LEAD)).toBe('pool_empty');
  });

  // @spec SLA-OWNER-020
  it('does not open the stage for anyone else when the default owner is ineligible and nobody chose one', () => {
    const evaluation = reviewReturned();
    const err = thrownBy(() => openAttempt(evaluation, openArgs('qas_rework', { ownerKind: 'user', ownerUserId: inactive.id, chosen: false })));

    expect(err).toBeInstanceOf(SlaError);
    expect(openAttemptIn(evaluation)).toBeUndefined();
    expect(evaluation.slaAttempts).toHaveLength(2);
  });

  // @spec SLA-OWNER-020
  it('opens the stage for the owner the acting person chose when the default is ineligible', () => {
    const args = openArgs('qas_rework', { ownerKind: 'user', ownerUserId: qas.id, chosen: true });
    const next = openAttempt(reviewReturned(), args);

    expect(currentEntry(attemptById(next, args.ids.attemptId))).toMatchObject({ ownerKind: 'user', ownerUserId: qas.id, ownerNameSnapshot: 'Test QAS' });
  });
});

describe('canActOnStage', () => {
  const qasStage = buildAttempt({ stageType: 'qas_submission', startBasis: 'first_save', ownership: [userOwner(qas)] });
  const coachingStage = buildAttempt({ stageType: 'ops_coaching', ownership: [userOwner(opsPersonnel)] });
  const reviewStage = buildAttempt({ stageType: 'qa_lead_review', ownership: [poolOwner()] });

  // @spec SLA-OWNER-022
  it('is true for the user owner of a user-owned stage', () => {
    expect(canActOnStage(qasStage, actorFor(qas), DIRECTORY)).toBe(true);
    expect(canActOnStage(coachingStage, actorFor(opsPersonnel), DIRECTORY)).toBe(true);
  });

  // @spec SLA-OWNER-023
  it('is true for an active QA Lead assigned to the attempt\'s program on a qa_lead pool stage', () => {
    expect(canActOnStage(reviewStage, actorFor(qaLead), DIRECTORY)).toBe(true);
    const verification = buildAttempt({ stageType: 'qa_lead_verification', ownership: [poolOwner()] });
    expect(canActOnStage(verification, actorFor(qaLead), DIRECTORY)).toBe(true);
  });

  // @spec SLA-OWNER-023
  it('is true for a user whose role changed to QA Lead, from the record as it stands now', () => {
    const directory = directoryFrom(ACCOUNTS, { replace: [qasNowQaLead] });
    expect(canActOnStage(reviewStage, actorFor(qasNowQaLead), directory)).toBe(true);
  });

  // @spec SLA-OWNER-024
  it('is false on a pool stage for an inactive QA Lead, a QA Lead of another program and every other role', () => {
    for (const account of [inactiveQaLead, outsiderQaLead, qas, opsPersonnel, opsLead, director, admin]) {
      expect(canActOnStage(reviewStage, actorFor(account), DIRECTORY), account.key).toBe(false);
    }
  });

  // @spec SLA-OWNER-024
  it('is false on a pool stage of another program for a QA Lead assigned to HAVEN only', () => {
    const otherReview = buildAttempt({ stageType: 'qa_lead_review', programCode: OTHER_PROGRAM, ownership: [poolOwner()] });
    expect(canActOnStage(otherReview, actorFor(qaLead), DIRECTORY)).toBe(false);
    expect(canActOnStage(otherReview, actorFor(outsiderQaLead), DIRECTORY)).toBe(true);
  });

  // @spec SLA-OWNER-024
  it('is false on a user-owned stage for anyone but the owner, leads and Administrators included', () => {
    for (const account of [qasTwo, nameTwin, qaLead, director, admin]) {
      expect(canActOnStage(qasStage, actorFor(account), DIRECTORY), account.key).toBe(false);
    }
    for (const account of [opsTwo, opsLead, multi, qaLead, admin]) {
      expect(canActOnStage(coachingStage, actorFor(account), DIRECTORY), account.key).toBe(false);
    }
  });

  // @spec SLA-OWNER-024
  it('is false for the previous owner after a reassignment', () => {
    const reassigned = buildAttempt({
      stageType: 'ops_coaching',
      ownership: [
        userOwner(opsPersonnel, { releasedAtIso: REASSIGNED_AT_ISO }),
        userOwner(opsTwo, { assignedAtIso: REASSIGNED_AT_ISO, reason: 'reassigned', assignedByUserId: opsLead.id }),
      ],
    });
    expect(canActOnStage(reassigned, actorFor(opsPersonnel), DIRECTORY)).toBe(false);
    expect(canActOnStage(reassigned, actorFor(opsTwo), DIRECTORY)).toBe(true);
  });
});
