// @vitest-environment node
//
// Unit tests for server/http/errors.js: the shared error code table, the one
// ranking table that decides which failure wins (Check order), component code
// registration, pickWinningError and toErrorBody.
//
// Expected values come from docs/intent/data-platform/data-platform-design.md
// (Shared conventions, Error envelope; Architecture, Check order) and the
// DATA-ERR and DATA-CHECK specs, not from the code.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place below:
//   - new AppError({ code, status, message, fields, details }) exposes those
//     five as properties (see makeError);
//   - SHARED_CODES is either an array of { code, status } or an object keyed
//     by code whose value is the status or { status } (see sharedTable);
//   - rankOf(code) returns a number that grows along the check order, so the
//     first failing check has the smallest rank;
//   - registerCodes throws on an invalid registration.
//
// errors.js keeps its registrations in module state. Vitest isolates modules
// per test file, and every code registered here is unique to its test.

import { describe, expect, it } from 'vitest';

import {
  AppError,
  SHARED_CODES,
  pickWinningError,
  rankOf,
  registerCodes,
  toErrorBody,
} from '../../../server/http/errors.js';
import { expectNoEmDash } from '../../helpers/server/assertions.js';

const UPPER_SNAKE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const REQUEST_ID = '01JA4M2Q7X9K3T5V8B0C6D1E2G';

/** The shared error codes and their HTTP statuses (Error envelope table). */
const SHARED_STATUS = Object.freeze({
  MALFORMED_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_CURRENT_OWNER: 403,
  ORIGIN_REJECTED: 403,
  NOT_FOUND: 404,
  STALE_VERSION: 409,
  INVALID_TRANSITION: 409,
  DUPLICATE_KEY: 409,
  IDEMPOTENCY_CONFLICT: 409,
  REQUEST_IN_PROGRESS: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  VALIDATION_FAILED: 422,
  RATE_LIMITED: 429,
  INTEGRITY_VIOLATION: 500,
  INTERNAL_ERROR: 500,
  STORE_UNAVAILABLE: 503,
  STORE_BUSY: 503,
  STORE_WRITE_FAILED: 503,
});

/**
 * Codes that occur at exactly one numbered check, in check order (steps 1 to
 * 15). VALIDATION_FAILED is left out here because it is returned at steps 5,
 * 6, 7 and 13; its rank is asserted inside the step 13 sub-order.
 */
const PIPELINE_ORDER = Object.freeze([
  'PAYLOAD_TOO_LARGE', // 1
  'UNSUPPORTED_MEDIA_TYPE', // 2
  'MALFORMED_REQUEST', // 3
  'ORIGIN_REJECTED', // 4
  'UNAUTHENTICATED', // 5
  'IDEMPOTENCY_CONFLICT', // 6
  'STORE_BUSY', // 8
  'NOT_FOUND', // 9
  'STALE_VERSION', // 10
  'FORBIDDEN', // 11
  'NOT_CURRENT_OWNER', // 11, after FORBIDDEN
  'INVALID_TRANSITION', // 12.1 and 12.2
  'ATTEMPT_NOT_ACTIVE', // 12.3
  'REQUIRED_ACTION_NOT_HELD', // 12.3, last named conflict
  'BULK_ITEM_NOT_ELIGIBLE', // 13.1
  'DUPLICATE_KEY', // 13.5
  'INTEGRITY_VIOLATION', // 14
  'STORE_WRITE_FAILED', // 15
]);

/** Step 12 sub-order (DATA-CHECK-011). */
const STATUS_SUB_ORDER = Object.freeze([
  'INVALID_TRANSITION',
  'ATTEMPT_NOT_ACTIVE',
  'CONFIG_CHANGED',
  'GOVERNANCE_ITEM_OPEN',
  'BASE_REVISION_CHANGED',
  'ROUTING_NOT_REQUIRED',
  'ROUTING_REQUIRED',
  'COMPLETION_EVIDENCE_REQUIRED',
  'REQUIRED_ACTION_NOT_HELD',
]);

/** Step 13 sub-order (DATA-CHECK-012). */
const BUSINESS_SUB_ORDER = Object.freeze([
  'BULK_ITEM_NOT_ELIGIBLE',
  'BREACH_DOCUMENTATION_REQUIRED',
  'DEFAULT_OWNER_INELIGIBLE',
  'VALIDATION_FAILED',
  'DUPLICATE_KEY',
]);

const STATUS_OF_NAMED = Object.freeze({
  ATTEMPT_NOT_ACTIVE: 409,
  CONFIG_CHANGED: 409,
  GOVERNANCE_ITEM_OPEN: 409,
  BASE_REVISION_CHANGED: 409,
  ROUTING_NOT_REQUIRED: 409,
  ROUTING_REQUIRED: 409,
  COMPLETION_EVIDENCE_REQUIRED: 409,
  REQUIRED_ACTION_NOT_HELD: 409,
  BULK_ITEM_NOT_ELIGIBLE: 422,
  BREACH_DOCUMENTATION_REQUIRED: 422,
  DEFAULT_OWNER_INELIGIBLE: 422,
});

const RANKED_OWNERS = ['IAM', 'MDATA', 'SLA', 'EVAL', 'RECUR', 'NOTIF', 'RPT'];

function statusOf(code) {
  return SHARED_STATUS[code] ?? STATUS_OF_NAMED[code] ?? 422;
}

/** The only place the AppError constructor shape is assumed. */
function makeError(code, { status = statusOf(code), message, fields = {}, details = {} } = {}) {
  return new AppError({ code, status, message: message ?? `The check ${code} failed.`, fields, details });
}

/** The only place the SHARED_CODES shape is assumed. */
function sharedTable() {
  if (Array.isArray(SHARED_CODES)) return Object.fromEntries(SHARED_CODES.map((e) => [e.code, e.status]));
  return Object.fromEntries(
    Object.entries(SHARED_CODES).map(([code, value]) => [code, typeof value === 'number' ? value : value.status]),
  );
}

function expectStrictlyIncreasingRanks(codes) {
  const ranks = codes.map((code) => rankOf(code));
  for (const [i, rank] of ranks.entries()) {
    expect(typeof rank, `rankOf(${codes[i]}) must be a number`).toBe('number');
    expect(Number.isFinite(rank), `rankOf(${codes[i]}) must be finite`).toBe(true);
  }
  for (let i = 1; i < codes.length; i += 1) {
    expect(ranks[i], `${codes[i - 1]} must rank before ${codes[i]}`).toBeGreaterThan(ranks[i - 1]);
  }
}

/** Asserts that, for every pair, the earlier code wins whatever the input order. */
function expectPairwiseWinners(codes) {
  for (let i = 0; i < codes.length; i += 1) {
    for (let j = i + 1; j < codes.length; j += 1) {
      const early = makeError(codes[i]);
      const late = makeError(codes[j]);
      expect(pickWinningError([late, early]).code, `${codes[i]} must beat ${codes[j]}`).toBe(codes[i]);
      expect(pickWinningError([early, late]).code, `${codes[i]} must beat ${codes[j]}`).toBe(codes[i]);
    }
  }
}

describe('shared error codes', () => {
  // @spec DATA-ERR-002
  it('lists every shared code of the error envelope table with its HTTP status', () => {
    expect(sharedTable()).toEqual(SHARED_STATUS);
  });

  // @spec DATA-ERR-002, DATA-ERR-028
  it('spells every shared code in UPPER_SNAKE_CASE', () => {
    for (const code of Object.keys(sharedTable())) expect(code).toMatch(UPPER_SNAKE);
  });
});

describe('the ranking table (check order)', () => {
  // @spec DATA-CHECK-001
  it('ranks the codes of the numbered checks in check order', () => {
    expectStrictlyIncreasingRanks(PIPELINE_ORDER);
  });

  // @spec DATA-CHECK-001
  it('ranks both idempotency outcomes of step 6 between the session check and the writer wait', () => {
    for (const code of ['IDEMPOTENCY_CONFLICT', 'REQUEST_IN_PROGRESS']) {
      expect(rankOf(code)).toBeGreaterThan(rankOf('UNAUTHENTICATED'));
      expect(rankOf(code)).toBeLessThan(rankOf('STORE_BUSY'));
    }
  });

  // @spec DATA-CHECK-001, DATA-CHECK-008
  it('lets a stale baseVersion win over permission, responsibility, status and business validation', () => {
    expectPairwiseWinners(['STALE_VERSION', 'FORBIDDEN', 'NOT_CURRENT_OWNER', 'INVALID_TRANSITION', 'VALIDATION_FAILED']);
  });

  // @spec DATA-CHECK-009
  it('returns FORBIDDEN rather than NOT_CURRENT_OWNER when both checks fail', () => {
    const winner = pickWinningError([
      makeError('NOT_CURRENT_OWNER', { details: { action: 'update' } }),
      makeError('FORBIDDEN', { details: { action: 'update' } }),
    ]);
    expect(winner.code).toBe('FORBIDDEN');
    expect(winner.status).toBe(403);
  });

  // @spec DATA-CHECK-011
  it('orders status precondition failures: INVALID_TRANSITION, then the named component state conflicts', () => {
    expectStrictlyIncreasingRanks(STATUS_SUB_ORDER);
    expectPairwiseWinners(STATUS_SUB_ORDER);
  });

  // @spec DATA-CHECK-012
  it('orders business validation failures: BULK_ITEM_NOT_ELIGIBLE, BREACH_DOCUMENTATION_REQUIRED, DEFAULT_OWNER_INELIGIBLE, VALIDATION_FAILED, DUPLICATE_KEY', () => {
    expectStrictlyIncreasingRanks(BUSINESS_SUB_ORDER);
    expectPairwiseWinners(BUSINESS_SUB_ORDER);
  });

  // @spec DATA-CHECK-001, DATA-CHECK-011, DATA-CHECK-012
  it('ranks every status precondition failure before every business validation failure', () => {
    const lastStatus = Math.max(...STATUS_SUB_ORDER.map((c) => rankOf(c)));
    const firstBusiness = Math.min(...BUSINESS_SUB_ORDER.map((c) => rankOf(c)));
    expect(lastStatus).toBeLessThan(firstBusiness);
    expect(rankOf('VALIDATION_FAILED')).toBeLessThan(rankOf('INTEGRITY_VIOLATION'));
  });
});

describe('component-defined codes', () => {
  // @spec DATA-CHECK-016
  it('ranks an unnamed 409 after the named state conflicts and an unnamed 422 immediately before VALIDATION_FAILED, owners in the order IAM, MDATA, SLA, EVAL, RECUR, NOTIF, RPT', () => {
    // Registered in reverse owner order, so the rank cannot come from registration order.
    for (const owner of [...RANKED_OWNERS].reverse()) {
      registerCodes(owner, [
        { code: `T16A_${owner}_CONFLICT`, status: 409 },
        { code: `T16A_${owner}_INVALID`, status: 422 },
      ]);
    }
    const conflicts = RANKED_OWNERS.map((o) => `T16A_${o}_CONFLICT`);
    const invalids = RANKED_OWNERS.map((o) => `T16A_${o}_INVALID`);

    expectStrictlyIncreasingRanks(conflicts);
    expectStrictlyIncreasingRanks(invalids);
    for (const code of conflicts) {
      expect(rankOf(code)).toBeGreaterThan(rankOf('REQUIRED_ACTION_NOT_HELD'));
      expect(rankOf(code)).toBeLessThan(rankOf('BULK_ITEM_NOT_ELIGIBLE'));
    }
    for (const code of invalids) {
      expect(rankOf(code)).toBeGreaterThan(rankOf('DEFAULT_OWNER_INELIGIBLE'));
      expect(rankOf(code)).toBeLessThan(rankOf('VALIDATION_FAILED'));
    }
  });

  // @spec DATA-CHECK-016
  it('ranks several codes of one component in the order that component lists them', () => {
    registerCodes('MDATA', [
      { code: 'T16B_ZETA_INVALID', status: 422 },
      { code: 'T16B_ALPHA_INVALID', status: 422 },
      { code: 'T16B_ZETA_CONFLICT', status: 409 },
      { code: 'T16B_ALPHA_CONFLICT', status: 409 },
    ]);
    expectStrictlyIncreasingRanks(['T16B_ZETA_INVALID', 'T16B_ALPHA_INVALID']);
    expectStrictlyIncreasingRanks(['T16B_ZETA_CONFLICT', 'T16B_ALPHA_CONFLICT']);
  });

  // @spec DATA-CHECK-016
  it('ranks a code once, at the place of the component that defines it, even when another component returns it', () => {
    registerCodes('SLA', [{ code: 'T16C_SLA_INVALID', status: 422 }]);
    registerCodes('IAM', [{ code: 'T16C_IAM_INVALID', status: 422 }]);
    // Defined by MDATA, also returned by IAM's user import (like IMPORT_STALE).
    registerCodes('MDATA', [{ code: 'T16C_IMPORT_STALE', status: 422 }]);
    expectStrictlyIncreasingRanks(['T16C_IAM_INVALID', 'T16C_IMPORT_STALE', 'T16C_SLA_INVALID']);
    const winner = pickWinningError([
      makeError('T16C_SLA_INVALID', { status: 422 }),
      makeError('T16C_IMPORT_STALE', { status: 422 }),
      makeError('T16C_IAM_INVALID', { status: 422 }),
    ]);
    expect(winner.code).toBe('T16C_IAM_INVALID');
  });

  // @spec DATA-CHECK-016, DATA-CHECK-012
  it('lets a component 422 win over VALIDATION_FAILED and a component 409 win over every business validation code', () => {
    registerCodes('EVAL', [
      { code: 'T16D_EVAL_CONFLICT', status: 409 },
      { code: 'T16D_EVAL_INVALID', status: 422 },
    ]);
    expect(
      pickWinningError([makeError('VALIDATION_FAILED'), makeError('T16D_EVAL_INVALID', { status: 422 })]).code,
    ).toBe('T16D_EVAL_INVALID');
    expect(
      pickWinningError([
        makeError('BULK_ITEM_NOT_ELIGIBLE'),
        makeError('T16D_EVAL_INVALID', { status: 422 }),
        makeError('T16D_EVAL_CONFLICT', { status: 409 }),
      ]).code,
    ).toBe('T16D_EVAL_CONFLICT');
  });

  // @spec DATA-ERR-028
  it('refuses a component code that is not UPPER_SNAKE_CASE', () => {
    for (const code of ['fixtureCode', 'Fixture_Code', 'FIXTURE-CODE', 'FIXTURE CODE', '_FIXTURE', 'FIXTURE__CODE', '']) {
      expect(() => registerCodes('MDATA', [{ code, status: 422 }]), `code ${JSON.stringify(code)}`).toThrow();
    }
  });

  // @spec DATA-ERR-028
  it('accepts component codes with 409 for state conflicts and 422 for input or business-rule failures', () => {
    expect(() =>
      registerCodes('RECUR', [
        { code: 'T28_RECUR_CONFLICT', status: 409 },
        { code: 'T28_RECUR_INVALID', status: 422 },
      ]),
    ).not.toThrow();
    expect(rankOf('T28_RECUR_CONFLICT')).toBeLessThan(rankOf('T28_RECUR_INVALID'));
  });

  // @spec DATA-ERR-028
  it('refuses a component code whose status is not an HTTP error status', () => {
    for (const status of [200, 201, 302, 'conflict', null]) {
      expect(() => registerCodes('NOTIF', [{ code: `T28_BAD_STATUS_${String(status).toUpperCase()}`, status }])).toThrow();
    }
  });

  // @spec DATA-ERR-028
  it('refuses a component registration that redefines a shared code', () => {
    expect(() => registerCodes('MDATA', [{ code: 'NOT_FOUND', status: 422 }])).toThrow();
    expect(() => registerCodes('IAM', [{ code: 'VALIDATION_FAILED', status: 409 }])).toThrow();
  });
});

describe('pickWinningError', () => {
  // @spec DATA-ERR-016
  it('returns 409 DUPLICATE_KEY when uniqueness is the only failure', () => {
    const winner = pickWinningError([
      makeError('DUPLICATE_KEY', {
        fields: { code: 'This code is already in use.' },
        details: { collection: 'flags', key: 'code' },
      }),
    ]);
    expect(winner.code).toBe('DUPLICATE_KEY');
    expect(winner.status).toBe(409);
    expect(winner.fields).toEqual({ code: 'This code is already in use.' });
    expect(winner.details).toMatchObject({ collection: 'flags', key: 'code' });
  });

  // @spec DATA-ERR-016, DATA-CHECK-012
  it('returns the winning 422 listing every failing path, the taken key included, when other validation also fails', () => {
    const winner = pickWinningError([
      makeError('DUPLICATE_KEY', {
        fields: { email: 'This email is already in use.' },
        details: { collection: 'users', key: 'email' },
      }),
      makeError('VALIDATION_FAILED', { fields: { name: 'Enter a name.' } }),
    ]);
    expect(winner.code).toBe('VALIDATION_FAILED');
    expect(winner.status).toBe(422);
    expect(winner.fields).toEqual({ email: 'This email is already in use.', name: 'Enter a name.' });
  });

  // @spec DATA-ERR-032
  it('keeps every failing path and every applicable details block on the winning code', () => {
    const winner = pickWinningError([
      makeError('VALIDATION_FAILED', { fields: { 'content.results.L3.comment': 'A comment is required for a rating of 2 or lower.' } }),
      makeError('DEFAULT_OWNER_INELIGIBLE', {
        fields: { defaultOwnerUserId: 'Choose an active QA Lead in this program.' },
        details: { defaultOwnerUserId: 'USR-01JA4M2Q7X9K3T5V8B0C6D1E2F' },
      }),
      makeError('BREACH_DOCUMENTATION_REQUIRED', {
        fields: { 'items.0.breachCategory': 'Choose a breach category.' },
        details: { categories: ['staffing', 'system_outage'] },
      }),
      makeError('DUPLICATE_KEY', {
        fields: { code: 'This code is already in use.' },
        details: { collection: 'flags', key: 'code', duplicateMatches: [{ id: 'FLG-01JA4M2Q7X9K3T5V8B0C6D1E2F' }] },
      }),
    ]);
    expect(winner.code).toBe('BREACH_DOCUMENTATION_REQUIRED');
    expect(winner.status).toBe(422);
    expect(Object.keys(winner.fields).sort()).toEqual(
      ['code', 'content.results.L3.comment', 'defaultOwnerUserId', 'items.0.breachCategory'].sort(),
    );
    expect(winner.details).toMatchObject({
      categories: ['staffing', 'system_outage'],
      defaultOwnerUserId: 'USR-01JA4M2Q7X9K3T5V8B0C6D1E2F',
      duplicateMatches: [{ id: 'FLG-01JA4M2Q7X9K3T5V8B0C6D1E2F' }],
    });
  });

  // @spec DATA-CHECK-001, DATA-CHECK-011
  it('picks the same winner for every input order', () => {
    const codes = ['VALIDATION_FAILED', 'CONFIG_CHANGED', 'INVALID_TRANSITION', 'DEFAULT_OWNER_INELIGIBLE'];
    const orders = [codes, [...codes].reverse(), [codes[2], codes[0], codes[3], codes[1]]];
    for (const order of orders) expect(pickWinningError(order.map((c) => makeError(c))).code).toBe('INVALID_TRANSITION');
  });
});

describe('toErrorBody', () => {
  // @spec DATA-ERR-001, DATA-ERR-005, DATA-ERR-008
  it('builds exactly { error: { code, message, fields, details } } with empty fields and the request ID', () => {
    const body = toErrorBody(new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' }), REQUEST_ID);
    expect(Object.keys(body)).toEqual(['error']);
    expect(Object.keys(body.error).sort()).toEqual(['code', 'details', 'fields', 'message']);
    expect(body.error).toEqual({
      code: 'NOT_FOUND',
      message: 'This record was not found.',
      fields: {},
      details: { requestId: REQUEST_ID },
    });
  });

  // @spec DATA-ERR-008, DATA-ERR-006
  it('keeps the error fields and details and adds requestId to details', () => {
    const body = toErrorBody(
      makeError('STALE_VERSION', {
        message: 'EV-1061 was changed by someone else. Reload to see the latest version.',
        details: { baseVersion: 3, version: 4, latest: { id: 'EV-1061', version: 4 } },
      }),
      REQUEST_ID,
    );
    expect(body.error.code).toBe('STALE_VERSION');
    expect(body.error.fields).toEqual({});
    expect(body.error.details).toEqual({ requestId: REQUEST_ID, baseVersion: 3, version: 4, latest: { id: 'EV-1061', version: 4 } });

    const withFields = toErrorBody(makeError('VALIDATION_FAILED', { fields: { 'items.2.baseVersion': 'Reload and try again.' } }), REQUEST_ID);
    expect(withFields.error.fields).toEqual({ 'items.2.baseVersion': 'Reload and try again.' });
  });

  // @spec DATA-ERR-024, DATA-API-030, DATA-ERR-004
  it('turns an unexpected error into INTERNAL_ERROR with a display sentence and no stack trace or file path', () => {
    const unexpected = new Error('ENOENT: no such file or directory, open D:\\Projects\\QA-Test\\server\\store\\x.json');
    const body = toErrorBody(unexpected, REQUEST_ID);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.fields).toEqual({});
    expect(body.error.details).toEqual({ requestId: REQUEST_ID });
    expect(body.error.message).toMatch(/[.!?]$/);
    const text = JSON.stringify(body);
    expect(text).not.toContain('ENOENT');
    expect(text).not.toMatch(/[A-Za-z]:\\\\/);
    expect(text).not.toMatch(/\bat\s+\S+\s+\(/);
    expect(text).not.toContain('"stack"');
    expectNoEmDash(body);
  });
});
