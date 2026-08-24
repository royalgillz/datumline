// Phase-1 characterization port for the SLA attempt lifecycle (sub-slice 2d).
//
// The data-platform design (Shared Domain Module) ports the 98 Phase-1 tests
// in docs/reference/phase1-libs/tests/ to the shared domain module, adapted
// to the module's contract (explicit `now`, caller-supplied IDs,
// lower_snake_case keys), keeping every expected value except where an owning
// design deliberately changes the behavior, and rewriting or retiring the
// tests of a function whose contract an owning design replaces (DATA-DOMAIN-011).
// Sub-slice 2c's ledger (tests/domain/phase1-port-ledger.test.js) marks the
// slaEngine.test.js titles of the attempt lifecycle as later work of 2d. This
// file parses those titles, gives each one a disposition under the SLA design
// (docs/intent/sla/sla-design.md), and implements the ported and changed ones:
//   - ported:  kept with its expected values, adapted to the contract;
//   - changed: kept with an expected value or input the SLA design
//              deliberately changes, named in the entry's reason;
//   - retired: the SLA design leaves no counterpart; the reason names it.
//
// Contract mapping from Phase-1 to the SLA design (Interfaces, Shared domain
// functions):
//   - makeSlaAttempt(evaluation, stage, ownerName, start, allowance, config,
//     severity) becomes openAttempt(evaluation, { stageType, owner, atIso,
//     startBasis, effectiveSeverity, calendar, slaConfig, directory, ids }),
//     returning a new evaluation; the allowance comes from the program SLA
//     configuration (allowanceFor), so the 9-hour QA Lead review of the
//     Phase-1 test is a `high` severity review;
//   - completeSlaAttempt(attempt, at, reason, breach) becomes
//     closeOpenAttempt(evaluation, { atIso, closureReason, actorUserId,
//     breach, activeCategories }); `completedAtIso` becomes `closedAtIso`;
//     "Reviewed" becomes the closure reason key `closed_not_escalated`; the
//     breach input is `{ breachCategoryId, explanation, otherReason }` and the
//     label snapshot comes from the active category list;
//   - activeSlaAttempt(evaluation) becomes openAttemptOf(evaluation);
//   - SLA_OUTCOMES labels become the keys `pending`, `compliant`,
//     `noncompliant`, `not_applicable` (no `unknown`).
//
// Phase-1 instants are New York wall-clock times; the port writes them as UTC
// instants (EDT is UTC-4 in late September 2026): 2026-09-28T09:00 local is
// 2026-09-28T13:00:00.000Z, and the 9-hour deadline 18:00 local is
// 2026-09-28T22:00:00.000Z.
//
// Contract choices where no design fixes the detail: the user `directory` is
// an array of `{ id, name, role, status, programCodes }`; a `role_pool`
// owner's `ownerNameSnapshot` is the role key (SLA design, Owner model); an
// unusable start makes `openAttempt` throw (any error type).
//
// Test data only. Vitest project 'server' (node environment).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  SlaError,
  attemptElapsedBusinessHours,
  closeOpenAttempt,
  openAttempt,
  openAttemptOf,
  slaAttemptOutcome,
} from '../../src/domain/sla.js';

import {
  ACTIVE_CATEGORIES,
  CALENDAR_SNAPSHOT,
  CATEGORY,
  DIRECTORY,
  PROGRAM_CALENDAR,
  PROGRAM_SLA_CONFIG,
  SHORT_EXPLANATION_MESSAGE,
  USERS,
  attemptById,
  attemptIdOf,
  buildEvaluation,
  buildOpenAttempt,
  ownershipEntryIdOf,
  thrownBy,
} from '../helpers/server/sla-close-fixtures.js';
import { HAS_DOCS } from '../helpers/local-docs.js';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(THIS_FILE), '../..');
const PHASE1_SLA_ENGINE = path.join(ROOT, 'docs', 'reference', 'phase1-libs', 'tests', 'slaEngine.test.js');
const SLA_DESIGN = 'docs/intent/sla/sla-design.md';

/** slaEngine.test.js titles owned by sub-slice 2c (allowances, severity labels, effective severity, migration baseline). */
const OWNED_BY_2C = Object.freeze([
  'returns severity-specific allowances for QA Lead Review',
  'falls back to 18 hours for an unrecognised severity',
  'returns flat allowances for non-review stages',
  'normalises known labels case-insensitively',
  'returns null for unknown or empty input',
  'defaults to Meets Standard with no classification or flags',
  'uses the score classification when no flags are present',
  'escalates to the worst flag severity',
  'never downgrades below the score classification',
  'forces Critical when any Critical Failure flag is present',
  'exempts migration-baselined attempts from breach capture',
]);

const ported = (reason) => ({ disposition: 'ported', design: SLA_DESIGN, reason });
const changed = (reason) => ({ disposition: 'changed', design: SLA_DESIGN, reason });
const retired = (reason) => ({ disposition: 'retired', design: SLA_DESIGN, reason });

const SCAN_RETIRED = retired(
  'refreshSlaAttempt has no counterpart: no job writes an evaluation, the breach instant is the frozen deadlineIso stored at close (SLA-OUTCOME-010, SLA-ATTEMPT-013), and sla.scan records the breach as an evaluation.sla_breached audit event (SLA design, SLA scan job).',
);
const OVERDUE_RETIRED = retired(
  'attemptOverdueBusinessHours has no counterpart: countdowns read businessHoursBetween(now, deadlineIso, calendarSnapshot) (SLA design, Live state).',
);
const UNKNOWN_RETIRED = retired(
  'The outcome set has no unknown and no attempt with uncomputable timing is ever stored (SLA-ATTEMPT-018; SLA design, Decisions: Unknown timing).',
);

/** One disposition per 2d-owned Phase-1 title. */
const DISPOSITIONS = Object.freeze({
  'computes a deadline from the allowance and snapshots the config': changed(
    'openAttempt takes the allowance from the program SLA configuration (a high severity review is 9 hours) and freezes calendarSnapshot with keyed working days; the stored outcome is null while open (SLA-ATTEMPT-005, 007, 012).',
  ),
  'marks the attempt Unknown when the start is unusable': changed(
    'An unusable start never produces a stored attempt: openAttempt throws instead of returning an Unknown attempt (SLA-ATTEMPT-018).',
  ),
  'increments the attempt number per stage independently': changed(
    'At most one attempt is open (INV-1), so the first review closes before the second opens; the numbering rule is kept (SLA-ATTEMPT-003).',
  ),
  'opens an ownership record for the assigned owner': changed(
    'The ownership entry has ownerKind, ownerUserId, ownerRole and ownerNameSnapshot; a QA Lead review opens to the qa_lead pool (SLA-OWNER-001, 003, 009).',
  ),
  'is Pending before the deadline while still open': ported('Outcome keys are lower_snake_case.'),
  'is Noncompliant once the deadline passes while still open': ported('Outcome keys are lower_snake_case.'),
  'is Compliant when completed on or before the deadline': changed(
    'The outcome is stored by closeOpenAttempt at close and slaAttemptOutcome returns the stored outcome (SLA-OUTCOME-004, 011).',
  ),
  'treats completion exactly on the deadline as Compliant': changed(
    'Completion at deadlineIso is compliant when closeOpenAttempt stores it (SLA-OUTCOME-004).',
  ),
  'is Noncompliant when completed after the deadline': changed(
    'A late completion needs breach documentation to close and stores noncompliant (SLA-OUTCOME-006, SLA-BREACH-001).',
  ),
  'is Unknown when the deadline or start is missing': UNKNOWN_RETIRED,
  'keeps a recorded breach permanent even if completed early on paper': changed(
    'A closed attempt returns its stored outcome, so a stored noncompliant outcome stays noncompliant whatever its closedAtIso (SLA-OUTCOME-011, INV-6).',
  ),
  'stamps breachedAtIso the first time an attempt goes overdue': SCAN_RETIRED,
  'does not overwrite an existing breach timestamp': SCAN_RETIRED,
  'leaves an on-track attempt untouched': SCAN_RETIRED,
  'completes an on-time attempt without requiring breach details': changed(
    'closeOpenAttempt with the closure reason key closed_not_escalated; breach null and breachDocumentationStatus not_required (SLA-ATTEMPT-019).',
  ),
  'rejects a late completion with no breach category': changed(
    'Throws SlaError BREACH_DOCUMENTATION_REQUIRED with fields["breach.breachCategoryId"] instead of an Error message (SLA-BREACH-024).',
  ),
  'rejects a late completion with a too-short explanation': changed(
    'Throws SlaError BREACH_DOCUMENTATION_REQUIRED with fields["breach.explanation"] "Explain the delay in at least 10 characters." (SLA-BREACH-015).',
  ),
  'requires an additional reason when the category is Other': changed(
    'The Other category is the one with kind other; the reason is breach.otherReason, stored on attempt.breach.otherReason (SLA-BREACH-006).',
  ),
  'accepts a late completion with full breach details and snapshots the label': changed(
    'The label snapshot comes from the active category list (breach.categoryLabelSnapshot) and breachedAtIso is the deadline (SLA-BREACH-009, SLA-ATTEMPT-013).',
  ),
  'returns null when there are no attempts': changed('activeSlaAttempt becomes openAttemptOf (SLA-ATTEMPT-021).'),
  'returns null when every attempt is complete': changed(
    'activeSlaAttempt becomes openAttemptOf; a closed attempt has closedAtIso set (SLA-ATTEMPT-021).',
  ),
  'returns the most recent open attempt': changed(
    'openAttemptOf returns the one attempt whose closedAtIso is null; there is at most one (SLA-ATTEMPT-021, INV-1).',
  ),
  'measures elapsed business hours against now while open': ported('attemptElapsedBusinessHours(attempt, now) under the calendar snapshot (SLA-RATE-010).'),
  'measures elapsed business hours to completion once closed': ported('completedAtIso becomes closedAtIso (SLA-RATE-010).'),
  'returns null overdue hours when within the deadline': OVERDUE_RETIRED,
  'measures overdue business hours past the deadline': OVERDUE_RETIRED,
  'returns null when the attempt has no start or deadline': UNKNOWN_RETIRED,
});

/** it() and test() titles of a test file, in source order (literal titles only). */
function titlesOf(source) {
  const titles = [];
  const re = /\b(?:it|test)(?:\.(?:skip|only|todo|concurrent|fails))?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const m of source.matchAll(re)) titles.push(m[2].replace(/\\(['"`\\])/g, '$1'));
  return titles;
}

// ---------------------------------------------------------------------------
// Phase-1 fixtures in the new contract

const SEP_28_OPEN = '2026-09-28T13:00:00.000Z'; // 09:00 New York
const SEP_28_DEADLINE = '2026-09-28T22:00:00.000Z'; // 18:00 New York
const at = Object.freeze({
  sep28_10: '2026-09-28T14:00:00.000Z',
  sep28_12: '2026-09-28T16:00:00.000Z',
  sep28_13: '2026-09-28T17:00:00.000Z',
  sep28_15: '2026-09-28T19:00:00.000Z',
  sep28_16: '2026-09-28T20:00:00.000Z',
  sep28_17: '2026-09-28T21:00:00.000Z',
  sep29_09: '2026-09-29T13:00:00.000Z',
  sep29_0930: '2026-09-29T13:30:00.000Z',
  sep29_10: '2026-09-29T14:00:00.000Z',
  sep30_09: '2026-09-30T13:00:00.000Z',
});

/** The Phase-1 `base`: an open QA Lead review started Monday 09:00 with a 9-hour allowance. */
function phase1Base(overrides = {}) {
  return buildOpenAttempt({
    stageType: 'qa_lead_review',
    startedAtIso: SEP_28_OPEN,
    dueSoonAtIso: '2026-09-28T17:30:00.000Z',
    deadlineIso: SEP_28_DEADLINE,
    followUpAtIso: '2026-09-29T22:00:00.000Z',
    ownershipHistory: [
      {
        id: ownershipEntryIdOf(1),
        ownerKind: 'role_pool',
        ownerUserId: null,
        ownerRole: 'qa_lead',
        ownerNameSnapshot: 'qa_lead',
        assignedAtIso: SEP_28_OPEN,
        releasedAtIso: null,
        reason: null,
        assignedByUserId: USERS.qas.id,
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      },
    ],
    ...overrides,
  });
}

function phase1Evaluation(attempts = [phase1Base()]) {
  return buildEvaluation({ status: 'submitted', attempts });
}

const BASE_ID = attemptIdOf(1);

function open(evaluation, { stageType, owner, atIso, effectiveSeverity = null, n }) {
  return openAttempt(evaluation, {
    stageType,
    owner,
    atIso,
    startBasis: 'transition',
    effectiveSeverity,
    calendar: PROGRAM_CALENDAR,
    slaConfig: PROGRAM_SLA_CONFIG,
    directory: DIRECTORY,
    ids: { attemptId: attemptIdOf(n), ownershipEntryId: ownershipEntryIdOf(n) },
  });
}

const POOL = Object.freeze({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

function closeReview(evaluation, atIso, breach = null, closureReason = 'closed_not_escalated') {
  return closeOpenAttempt(evaluation, {
    atIso,
    closureReason,
    actorUserId: USERS.qaLead.id,
    breach,
    activeCategories: ACTIVE_CATEGORIES,
  });
}

/** The Phase-1 `validBreach`, as the breach input of the SLA design. */
const VALID_BREACH = Object.freeze({
  breachCategoryId: CATEGORY.workload.id,
  explanation: 'Queue volume exceeded capacity for the day.',
  otherReason: '',
});

// ---------------------------------------------------------------------------

describe.skipIf(!HAS_DOCS)('Phase-1 slaEngine titles owned by sub-slice 2d', () => {
  const phase1Titles = HAS_DOCS ? titlesOf(readFileSync(PHASE1_SLA_ENGINE, 'utf8')) : [];
  const owned = phase1Titles.filter((title) => !OWNED_BY_2C.includes(title));

  // @spec DATA-DOMAIN-011
  it('gives every 2d-owned Phase-1 slaEngine title exactly one disposition', () => {
    expect(phase1Titles).toHaveLength(38);
    expect(owned).toHaveLength(Object.keys(DISPOSITIONS).length);
    expect([...owned].sort()).toEqual(Object.keys(DISPOSITIONS).sort());
  });

  // @spec DATA-DOMAIN-011
  it('names the SLA design and a reason for every disposition', () => {
    for (const [title, entry] of Object.entries(DISPOSITIONS)) {
      expect(['ported', 'changed', 'retired'], title).toContain(entry.disposition);
      expect(entry.design, title).toBe(SLA_DESIGN);
      expect(entry.reason.trim().length, title).toBeGreaterThan(20);
    }
  });

  // @spec DATA-DOMAIN-011
  it('implements every ported and changed title as a test in this file under its Phase-1 title', () => {
    const ownTitles = titlesOf(readFileSync(THIS_FILE, 'utf8'));
    for (const [title, entry] of Object.entries(DISPOSITIONS)) {
      const implemented = ownTitles.includes(title);
      expect(implemented, title).toBe(entry.disposition !== 'retired');
    }
  });
});

describe('openAttempt (Phase-1 makeSlaAttempt)', () => {
  // @spec DATA-DOMAIN-011, SLA-ATTEMPT-005, SLA-ATTEMPT-007, SLA-ATTEMPT-012
  it('computes a deadline from the allowance and snapshots the config', () => {
    const next = open(buildEvaluation({ status: 'submitted', attempts: [] }), {
      stageType: 'qa_lead_review',
      owner: POOL,
      atIso: SEP_28_OPEN,
      effectiveSeverity: 'high',
      n: 1,
    });
    const a = attemptById(next, attemptIdOf(1));
    expect(a.allowanceBusinessHours).toBe(9);
    expect(a.deadlineIso).toBe('2026-09-28T22:00:00.000Z');
    expect(a.calendarSnapshot.timezone).toBe('America/New_York');
    expect(a.calendarSnapshot.businessStartLocal).toBe('09:00');
    expect(a.calendarSnapshot.workingDays).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
    expect(a.outcome).toBeNull();
    expect(slaAttemptOutcome(a, SEP_28_OPEN)).toBe('pending');
  });

  // @spec DATA-DOMAIN-011, SLA-ATTEMPT-018
  it('marks the attempt Unknown when the start is unusable', () => {
    const evaluation = buildEvaluation({ status: 'submitted', attempts: [] });
    expect(() => open(evaluation, { stageType: 'qa_lead_review', owner: POOL, atIso: 'not-a-date', effectiveSeverity: 'high', n: 1 })).toThrow();
    expect(evaluation.slaAttempts).toEqual([]);
  });

  // @spec DATA-DOMAIN-011, SLA-ATTEMPT-003
  it('increments the attempt number per stage independently', () => {
    const first = open(buildEvaluation({ status: 'submitted', attempts: [] }), {
      stageType: 'qa_lead_review',
      owner: POOL,
      atIso: SEP_28_OPEN,
      effectiveSeverity: 'medium',
      n: 1,
    });
    const afterFirst = closeReview(first, at.sep28_10, null, 'returned_for_rework');
    const second = open(afterFirst, { stageType: 'qa_lead_review', owner: POOL, atIso: at.sep29_09, effectiveSeverity: 'medium', n: 2 });
    expect(attemptById(second, attemptIdOf(2)).attemptNumber).toBe(2);
    const afterSecond = closeReview(second, at.sep29_10, null, 'assigned_to_operations');
    const otherStage = open(afterSecond, {
      stageType: 'ops_coaching',
      owner: { ownerKind: 'user', ownerUserId: USERS.opsPersonnel.id, chosen: true },
      atIso: at.sep29_10,
      n: 3,
    });
    expect(attemptById(otherStage, attemptIdOf(3)).attemptNumber).toBe(1);
  });

  // @spec DATA-DOMAIN-011, SLA-OWNER-001, SLA-OWNER-003, SLA-OWNER-009
  it('opens an ownership record for the assigned owner', () => {
    const next = open(buildEvaluation({ status: 'submitted', attempts: [] }), {
      stageType: 'qa_lead_review',
      owner: POOL,
      atIso: SEP_28_OPEN,
      effectiveSeverity: 'high',
      n: 1,
    });
    const a = attemptById(next, attemptIdOf(1));
    expect(a.ownershipHistory).toHaveLength(1);
    expect(a.ownershipHistory[0]).toEqual(
      expect.objectContaining({
        id: ownershipEntryIdOf(1),
        ownerKind: 'role_pool',
        ownerUserId: null,
        ownerRole: 'qa_lead',
        ownerNameSnapshot: 'qa_lead',
        assignedAtIso: SEP_28_OPEN,
        releasedAtIso: null,
      }),
    );
  });
});

describe('slaAttemptOutcome', () => {
  // @spec DATA-DOMAIN-011, SLA-OUTCOME-003
  it('is Pending before the deadline while still open', () => {
    expect(slaAttemptOutcome(phase1Base(), at.sep28_15)).toBe('pending');
  });

  // @spec DATA-DOMAIN-011, SLA-OUTCOME-002
  it('is Noncompliant once the deadline passes while still open', () => {
    expect(slaAttemptOutcome(phase1Base(), at.sep29_10)).toBe('noncompliant');
  });

  // @spec DATA-DOMAIN-011, SLA-OUTCOME-004, SLA-OUTCOME-011
  it('is Compliant when completed on or before the deadline', () => {
    const done = attemptById(closeReview(phase1Evaluation(), at.sep28_17), BASE_ID);
    expect(done.closedAtIso).toBe(at.sep28_17);
    expect(slaAttemptOutcome(done, at.sep30_09)).toBe('compliant');
  });

  // @spec DATA-DOMAIN-011, SLA-OUTCOME-004
  it('treats completion exactly on the deadline as Compliant', () => {
    const done = attemptById(closeReview(phase1Evaluation(), SEP_28_DEADLINE), BASE_ID);
    expect(done.outcome).toBe('compliant');
    expect(slaAttemptOutcome(done, at.sep30_09)).toBe('compliant');
  });

  // @spec DATA-DOMAIN-011, SLA-OUTCOME-006, SLA-OUTCOME-011
  it('is Noncompliant when completed after the deadline', () => {
    const done = attemptById(closeReview(phase1Evaluation(), at.sep29_0930, VALID_BREACH), BASE_ID);
    expect(done.outcome).toBe('noncompliant');
    expect(slaAttemptOutcome(done, at.sep30_09)).toBe('noncompliant');
  });

  // @spec DATA-DOMAIN-011, SLA-OUTCOME-011
  it('keeps a recorded breach permanent even if completed early on paper', () => {
    const breached = phase1Base({
      closedAtIso: at.sep28_10,
      closureKind: 'completed',
      closureReason: 'closed_not_escalated',
      closedByUserId: USERS.qaLead.id,
      outcome: 'noncompliant',
      breachedAtIso: at.sep29_09,
      breach: null,
      breachDocumentationStatus: 'not_required',
    });
    expect(slaAttemptOutcome(breached, at.sep28_12)).toBe('noncompliant');
  });
});

describe('closeOpenAttempt (Phase-1 completeSlaAttempt)', () => {
  // @spec DATA-DOMAIN-011, SLA-ATTEMPT-019, SLA-OUTCOME-004
  it('completes an on-time attempt without requiring breach details', () => {
    const done = attemptById(closeReview(phase1Evaluation(), at.sep28_16), BASE_ID);
    expect(done.outcome).toBe('compliant');
    expect(done.closureReason).toBe('closed_not_escalated');
    expect(done.breach).toBeNull();
    expect(done.breachDocumentationStatus).toBe('not_required');
  });

  // @spec DATA-DOMAIN-011, SLA-BREACH-004, SLA-BREACH-024
  it('rejects a late completion with no breach category', () => {
    const error = thrownBy(() => closeReview(phase1Evaluation(), at.sep29_10, { ...VALID_BREACH, breachCategoryId: null }));
    expect(error).toBeInstanceOf(SlaError);
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(typeof error.fields['breach.breachCategoryId']).toBe('string');
    expect(error.fields['breach.breachCategoryId'].length).toBeGreaterThan(0);
  });

  // @spec DATA-DOMAIN-011, SLA-BREACH-015
  it('rejects a late completion with a too-short explanation', () => {
    const error = thrownBy(() => closeReview(phase1Evaluation(), at.sep29_10, { ...VALID_BREACH, explanation: 'late' }));
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(error.fields['breach.explanation']).toBe(SHORT_EXPLANATION_MESSAGE);
  });

  // @spec DATA-DOMAIN-011, SLA-BREACH-006
  it('requires an additional reason when the category is Other', () => {
    const other = { breachCategoryId: CATEGORY.other.id, explanation: 'Explained adequately here.', otherReason: '' };
    const error = thrownBy(() => closeReview(phase1Evaluation(), at.sep29_10, other));
    expect(error.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(typeof error.fields['breach.otherReason']).toBe('string');
    const complete = { ...other, otherReason: 'Vendor outage blocked recording access.' };
    const done = attemptById(closeReview(phase1Evaluation(), at.sep29_10, complete), BASE_ID);
    expect(done.breach.otherReason).toBe('Vendor outage blocked recording access.');
  });

  // @spec DATA-DOMAIN-011, SLA-BREACH-009, SLA-ATTEMPT-013
  it('accepts a late completion with full breach details and snapshots the label', () => {
    const renamed = [{ ...CATEGORY.workload, label: 'Workload / Queue Volume' }, CATEGORY.awaitingInformation, CATEGORY.other];
    const done = attemptById(
      closeOpenAttempt(phase1Evaluation(), {
        atIso: at.sep29_10,
        closureReason: 'closed_not_escalated',
        actorUserId: USERS.qaLead.id,
        breach: VALID_BREACH,
        activeCategories: renamed,
      }),
      BASE_ID,
    );
    expect(done.outcome).toBe('noncompliant');
    expect(done.breach.categoryLabelSnapshot).toBe('Workload / Queue Volume');
    expect(done.breachedAtIso).toBe(SEP_28_DEADLINE);
  });
});

describe('openAttemptOf (Phase-1 activeSlaAttempt)', () => {
  // @spec DATA-DOMAIN-011, SLA-ATTEMPT-021
  it('returns null when there are no attempts', () => {
    expect(openAttemptOf({ slaAttempts: [] })).toBeNull();
    expect(openAttemptOf({})).toBeNull();
  });

  // @spec DATA-DOMAIN-011, SLA-ATTEMPT-021
  it('returns null when every attempt is complete', () => {
    const done = attemptById(closeReview(phase1Evaluation(), at.sep28_10), BASE_ID);
    expect(openAttemptOf({ slaAttempts: [done] })).toBeNull();
  });

  // @spec DATA-DOMAIN-011, SLA-ATTEMPT-021
  it('returns the most recent open attempt', () => {
    const closed = { ...attemptById(closeReview(phase1Evaluation(), at.sep28_10), BASE_ID), id: 'ATT-A' };
    const openOne = phase1Base({ id: attemptIdOf(2), chainRootAttemptId: attemptIdOf(2), startedAtIso: at.sep29_09 });
    expect(openAttemptOf({ slaAttempts: [closed, openOne] }).id).toBe(attemptIdOf(2));
  });
});

describe('attemptElapsedBusinessHours (Phase-1 attempt duration helpers)', () => {
  // @spec DATA-DOMAIN-011, SLA-RATE-010
  it('measures elapsed business hours against now while open', () => {
    expect(attemptElapsedBusinessHours(phase1Base({ calendarSnapshot: CALENDAR_SNAPSHOT }), at.sep28_13)).toBe(4);
  });

  // @spec DATA-DOMAIN-011, SLA-RATE-010
  it('measures elapsed business hours to completion once closed', () => {
    const closed = phase1Base({
      closedAtIso: at.sep28_12,
      closureKind: 'completed',
      closureReason: 'closed_not_escalated',
      closedByUserId: USERS.qaLead.id,
      outcome: 'compliant',
      breachDocumentationStatus: 'not_required',
    });
    expect(attemptElapsedBusinessHours(closed, at.sep30_09)).toBe(3);
  });
});
