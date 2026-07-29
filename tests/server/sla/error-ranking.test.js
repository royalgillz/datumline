// @vitest-environment node
//
// Ranking of SLA's breach error against the other business validation codes
// (sub-slice 2d): `rankOf(code)` and `pickWinningError(failures)` from
// server/http/errors.js, on a registry that assembles the `data` component,
// the real `sla` component and a stub IAM sibling (only
// `iam.declarePermissions`, which SLA calls to declare its actions, decision
// B6), so SLA's component error codes are registered the way the production
// assembly registers them.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Check order step 13: `BULK_ITEM_NOT_ELIGIBLE` for bulk items, then
// `BREACH_DOCUMENTATION_REQUIRED`, `DEFAULT_OWNER_INELIGIBLE`,
// `VALIDATION_FAILED`, then `DUPLICATE_KEY`, 409 only when uniqueness is the
// sole failure; whichever code wins carries every failing path in `fields`
// and every applicable `details` block; Module contracts, Errors:
// `pickWinningError` returns the code, status and message of the
// smallest-ranked failure, with `fields` and `details` merged from every
// failure, the winner's own entries kept where keys repeat) and from
// docs/intent/sla/sla-design.md (Breach Documentation; component error code
// table: `BREACH_DOCUMENTATION_REQUIRED` 422, `DEFAULT_OWNER_INELIGIBLE` 422;
// Interfaces: the handler maps an `SlaError` to the `AppError` of the same
// code, message, fields and details, with the status from the table).
//
// The breach failure is the real `SlaError` `closeOpenAttempt` throws for the
// anchor attempt (deadline 2026-10-06T14:00:00.000Z) closed 1 hour late
// without documentation. The other failures are built as the handlers would
// build them; their paths and details are illustrative test data.
//
// The action-level halves (an EVAL action returning these codes through the
// envelope) belong to sub-slice 2e and re-cite SLA-BREACH-014, 016 and 025.
//
// Test data only. Vitest project 'server' (node environment).

import { beforeAll, describe, expect, it } from 'vitest';

import { register as registerSla } from '../../../server/components/sla.js';
import { AppError, pickWinningError, rankOf } from '../../../server/http/errors.js';
import { createRegistry } from '../../../server/registry.js';
import { SlaError, closeOpenAttempt } from '../../../src/domain/sla.js';

import {
  ACTIVE_CATEGORIES,
  ACTIVE_CATEGORY_DETAILS,
  ANCHOR,
  BREACH_REQUIRED_MESSAGE,
  USERS,
  anchorEvaluation,
  attemptIdOf,
  thrownBy,
} from '../../helpers/server/sla-close-fixtures.js';
import { dataComponent } from '../../helpers/server/test-server.js';

/** A stub IAM sibling that accepts SLA's permission declarations. */
const stubIam = Object.freeze({
  key: 'iam',
  register(platform) {
    platform.provide('iam.declarePermissions', () => {});
  },
});

const DEFAULT_OWNER_MESSAGE = 'Test QAS can no longer take this stage. Choose another owner.';
const DUPLICATE_MATCHES = Object.freeze([
  Object.freeze({ id: 'EV-1042', status: 'submitted', mrnMasked: '***4321', qasNameSnapshot: 'Test QAS', canOpen: true }),
]);

let breachSlaError;

beforeAll(() => {
  const registry = createRegistry();
  for (const component of [dataComponent, stubIam, { key: 'sla', register: registerSla }]) component.register(registry);
  breachSlaError = thrownBy(() =>
    closeOpenAttempt(anchorEvaluation(), {
      atIso: ANCHOR.lateIso,
      closureReason: 'submitted',
      actorUserId: USERS.qas.id,
      breach: null,
      activeCategories: ACTIVE_CATEGORIES,
    }),
  );
});

/** The AppError a handler raises for the SlaError (status from SLA's code table). */
function breachFailure() {
  expect(breachSlaError).toBeInstanceOf(SlaError);
  return new AppError({
    code: breachSlaError.code,
    status: 422,
    message: breachSlaError.message,
    fields: breachSlaError.fields,
    details: breachSlaError.details,
  });
}

function defaultOwnerFailure() {
  return new AppError({
    code: 'DEFAULT_OWNER_INELIGIBLE',
    status: 422,
    message: 'The next owner of this stage can no longer take it. Choose another owner.',
    fields: { nextStageOwnerUserId: DEFAULT_OWNER_MESSAGE },
    details: { stageType: 'qas_rework', defaultOwnerUserId: USERS.inactive.id, reason: 'user_inactive' },
  });
}

function validationFailure() {
  return new AppError({
    code: 'VALIDATION_FAILED',
    status: 422,
    message: 'Some values need attention.',
    fields: { 'content.comments.overall': 'Write at least 10 characters.' },
  });
}

function duplicateFailure() {
  return new AppError({
    code: 'DUPLICATE_KEY',
    status: 409,
    message: 'This value is already in use.',
    fields: { 'content.header.callReference': 'This call already has an evaluation.' },
    details: { duplicateMatches: DUPLICATE_MATCHES },
  });
}

function bulkItemFailure() {
  return new AppError({
    code: 'BULK_ITEM_NOT_ELIGIBLE',
    status: 409,
    message: 'This item cannot be included in the bulk action.',
    details: { reason: 'status' },
  });
}

describe('rankOf along the business validation sub-order', () => {
  // @spec SLA-BREACH-014, SLA-BREACH-016, SLA-BREACH-025
  it('ranks BULK_ITEM_NOT_ELIGIBLE, BREACH_DOCUMENTATION_REQUIRED, DEFAULT_OWNER_INELIGIBLE, VALIDATION_FAILED, DUPLICATE_KEY in that order', () => {
    const ranks = ['BULK_ITEM_NOT_ELIGIBLE', 'BREACH_DOCUMENTATION_REQUIRED', 'DEFAULT_OWNER_INELIGIBLE', 'VALIDATION_FAILED', 'DUPLICATE_KEY'].map(
      rankOf,
    );
    for (let i = 1; i < ranks.length; i += 1) expect(ranks[i]).toBeGreaterThan(ranks[i - 1]);
  });

  // @spec SLA-BREACH-025
  it('ranks BREACH_DOCUMENTATION_REQUIRED after every status precondition code', () => {
    for (const code of ['INVALID_TRANSITION', 'ATTEMPT_NOT_ACTIVE', 'CONFIG_CHANGED', 'GOVERNANCE_ITEM_OPEN', 'BASE_REVISION_CHANGED', 'NOT_CURRENT_OWNER']) {
      expect(rankOf('BREACH_DOCUMENTATION_REQUIRED')).toBeGreaterThan(rankOf(code));
    }
  });
});

describe('the SlaError for missing breach documentation', () => {
  // @spec SLA-BREACH-012, SLA-BREACH-013, SLA-BREACH-014
  it('holds the code, message, failing breach paths and details the handler maps to the envelope', () => {
    expect(breachSlaError.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(breachSlaError.message).toBe(BREACH_REQUIRED_MESSAGE);
    expect(Object.keys(breachSlaError.fields)).toEqual(expect.arrayContaining(['breach.breachCategoryId', 'breach.explanation']));
    expect(breachSlaError.details).toEqual({
      attemptId: attemptIdOf(1),
      stageType: 'qas_submission',
      deadlineIso: '2026-10-06T14:00:00.000Z',
      breachedAtIso: '2026-10-06T14:00:00.000Z',
      categories: ACTIVE_CATEGORY_DETAILS,
    });
  });
});

describe('pickWinningError with breach documentation missing', () => {
  // @spec SLA-BREACH-014, SLA-BREACH-025
  it('BREACH_DOCUMENTATION_REQUIRED wins over DEFAULT_OWNER_INELIGIBLE and VALIDATION_FAILED with fields and details merged', () => {
    const winner = pickWinningError([validationFailure(), defaultOwnerFailure(), breachFailure()]);
    expect(winner).toBeInstanceOf(AppError);
    expect(winner.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(winner.status).toBe(422);
    expect(winner.message).toBe(BREACH_REQUIRED_MESSAGE);
    expect(winner.fields).toEqual({
      ...breachSlaError.fields,
      nextStageOwnerUserId: DEFAULT_OWNER_MESSAGE,
      'content.comments.overall': 'Write at least 10 characters.',
    });
    expect(winner.details).toEqual({
      attemptId: attemptIdOf(1),
      stageType: 'qas_submission',
      deadlineIso: ANCHOR.deadlineIso,
      breachedAtIso: ANCHOR.deadlineIso,
      categories: ACTIVE_CATEGORY_DETAILS,
      defaultOwnerUserId: USERS.inactive.id,
      reason: 'user_inactive',
    });
  });

  // @spec SLA-BREACH-014, SLA-BREACH-025
  it('BREACH_DOCUMENTATION_REQUIRED wins over DUPLICATE_KEY and carries duplicateMatches, whatever the order of the failures', () => {
    const orders = [
      [duplicateFailure(), validationFailure(), defaultOwnerFailure(), breachFailure()],
      [breachFailure(), duplicateFailure(), defaultOwnerFailure(), validationFailure()],
      [defaultOwnerFailure(), breachFailure(), validationFailure(), duplicateFailure()],
    ];
    for (const failures of orders) {
      const winner = pickWinningError(failures);
      expect(winner.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
      expect(winner.status).toBe(422);
      expect(winner.fields['content.header.callReference']).toBe('This call already has an evaluation.');
      expect(winner.fields.nextStageOwnerUserId).toBe(DEFAULT_OWNER_MESSAGE);
      expect(Object.keys(winner.fields)).toEqual(expect.arrayContaining(['breach.breachCategoryId', 'breach.explanation']));
      expect(winner.details.categories).toEqual(ACTIVE_CATEGORY_DETAILS);
      expect(winner.details.defaultOwnerUserId).toBe(USERS.inactive.id);
      expect(winner.details.duplicateMatches).toEqual(DUPLICATE_MATCHES);
    }
  });

  // @spec SLA-BREACH-025
  it('yields only to BULK_ITEM_NOT_ELIGIBLE for a bulk item', () => {
    const winner = pickWinningError([breachFailure(), bulkItemFailure(), validationFailure()]);
    expect(winner.code).toBe('BULK_ITEM_NOT_ELIGIBLE');
    expect(winner.status).toBe(409);
    expect(winner.details.categories).toEqual(ACTIVE_CATEGORY_DETAILS);
  });
});

describe('pickWinningError with valid breach documentation', () => {
  // @spec SLA-BREACH-016
  it('DEFAULT_OWNER_INELIGIBLE wins over VALIDATION_FAILED and DUPLICATE_KEY, listing every failing path', () => {
    const winner = pickWinningError([duplicateFailure(), validationFailure(), defaultOwnerFailure()]);
    expect(winner.code).toBe('DEFAULT_OWNER_INELIGIBLE');
    expect(winner.status).toBe(422);
    expect(winner.fields).toEqual({
      nextStageOwnerUserId: DEFAULT_OWNER_MESSAGE,
      'content.comments.overall': 'Write at least 10 characters.',
      'content.header.callReference': 'This call already has an evaluation.',
    });
    expect(winner.details).toEqual({
      stageType: 'qas_rework',
      defaultOwnerUserId: USERS.inactive.id,
      reason: 'user_inactive',
      duplicateMatches: DUPLICATE_MATCHES,
    });
  });

  // @spec SLA-BREACH-016
  it('VALIDATION_FAILED wins over DUPLICATE_KEY as a 422 listing the taken key path', () => {
    const winner = pickWinningError([duplicateFailure(), validationFailure()]);
    expect(winner.code).toBe('VALIDATION_FAILED');
    expect(winner.status).toBe(422);
    expect(winner.fields).toEqual({
      'content.comments.overall': 'Write at least 10 characters.',
      'content.header.callReference': 'This call already has an evaluation.',
    });
    expect(winner.details).toEqual({ duplicateMatches: DUPLICATE_MATCHES });
  });

  // @spec SLA-BREACH-016
  it('DUPLICATE_KEY is a 409 only when uniqueness is the sole failure', () => {
    const winner = pickWinningError([duplicateFailure()]);
    expect(winner.code).toBe('DUPLICATE_KEY');
    expect(winner.status).toBe(409);
    expect(winner.fields).toEqual({ 'content.header.callReference': 'This call already has an evaluation.' });
  });
});
