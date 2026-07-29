// @vitest-environment node
//
// API tests for the return reason codes of `returnForRework` (sub-slice 2e,
// area A6): the 1 to 20 entry rule, eligibility of each code against the
// program's return reason list at action time, the target and pair rules,
// the frozen `{ code, labelSnapshot, target }` entries on the
// `returned_for_rework` decision, and the refusal of `returnReasonCodes` on
// every other action.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md, QA Lead
// Review Decisions, Return reason codes:
//   - `returnForRework` requires `returnReasonCodes: [{ code, target }]` with 1
//     to 20 entries; `target` is null or one of the request's
//     `reworkTargets[]`; no two entries share both `code` and `target`;
//   - each `code` must name an Active entry of the program's list at action
//     time (MDATA's `isEligibleReturnReason`), otherwise `422` on
//     `returnReasonCodes.<i>.code`;
//   - the choice is frozen as `{ code, labelSnapshot, target }` with the label
//     returned at action time, and a later change to the list never changes a
//     stored decision;
//   - `returnReasonCodes` on any other action, `adminReopen` to QAS Rework
//     included, is `422 VALIDATION_FAILED` on that path;
// EVAL-REVIEW-016 to EVAL-REVIEW-020; and
// docs/intent/master-data/master-data-design.md, Return reason list (the
// default list of seven codes, MDATA-RTN-002; codes are immutable, labels and
// status change through program actions that ship in slice 10).
//
// The list changes are store edits in a system transaction
// (eval-review-server.js `editRecord`), because the return reason program
// actions arrive in slice 10.
//
// Assumptions where no design fixes the detail:
//   - "that entry's path" for a target or pair failure is
//     `returnReasonCodes.<i>` or a path below it, so the tests accept either
//     and pin the index;
//   - rubric codes are valid `reworkTargets[]` values (the design names
//     "rubric codes or header paths").
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  DEFAULT_RETURN_REASONS,
  prepareReviewStore,
  REVIEW_ACCOUNTS as ACC,
  startReviewServer,
} from '../../helpers/server/eval-review-server.js';

const RETURN_REASON = 'Ratings on the needs assessment need evidence from the call.';
const REOPEN_REASON = 'Reopened so the QAS can correct the ratings.';

let server;

beforeAll(async () => {
  await prepareReviewStore();
});

beforeEach(async () => {
  server = await startReviewServer();
});

afterEach(async () => {
  await server?.close();
  server = null;
});

function rubricCodes(evaluation) {
  return Object.keys(evaluation.content.results).sort();
}

function returnRework(id, extra) {
  return server.act('qaLead', id, 'returnForRework', {
    baseVersion: server.versionOf(id),
    reason: RETURN_REASON,
    ...extra,
  });
}

/** Asserts every failing path is `returnReasonCodes.<index>` or below it. */
function expectEntryPath(error, index) {
  const keys = Object.keys(error.fields);
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) {
    expect(key === `returnReasonCodes.${index}` || key.startsWith(`returnReasonCodes.${index}.`), key).toBe(true);
  }
}

/** Edits HAVEN's return reason list by store edit. */
async function editHavenReasons(mutateEntry) {
  await server.editRecord(
    'programs',
    'HAVEN',
    (program) => ({ ...program, returnReasons: program.returnReasons.map((entry) => mutateEntry({ ...entry })) }),
    'program.updated',
  );
}

describe('number of return reason codes', () => {
  // @spec EVAL-REVIEW-016
  it.each([
    ['omitted', undefined],
    ['empty', []],
  ])('refuses a return whose returnReasonCodes is %s', async (_label, codes) => {
    const submitted = await server.submitEvaluation();
    const body = codes === undefined ? {} : { returnReasonCodes: codes };

    const res = await returnRework(submitted.id, body);

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec EVAL-REVIEW-016
  it('refuses 21 entries and accepts 20', async () => {
    const submitted = await server.submitEvaluation();
    const [l1, l2] = rubricCodes(submitted);
    const pairs = DEFAULT_RETURN_REASONS.flatMap(({ code }) => [null, l1, l2].map((target) => ({ code, target })));
    expect(pairs).toHaveLength(21);

    const tooMany = await returnRework(submitted.id, { reworkTargets: [l1, l2], returnReasonCodes: pairs });
    expectErrorEnvelope(tooMany, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes'] });
    expect(server.record(submitted.id).status).toBe('submitted');

    const twenty = await returnRework(submitted.id, { reworkTargets: [l1, l2], returnReasonCodes: pairs.slice(0, 20) });
    expect(twenty.status, twenty.text).toBe(200);
    expect(server.record(submitted.id).reviewDecisions[0].returnReasonCodes).toHaveLength(20);
  });
});

describe('eligibility of each code', () => {
  // @spec EVAL-REVIEW-017
  it('refuses a code that is not on the program list on returnReasonCodes.<i>.code', async () => {
    const submitted = await server.submitEvaluation();

    const first = await returnRework(submitted.id, { returnReasonCodes: [{ code: 'not_a_reason', target: null }] });
    expectErrorEnvelope(first, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes.0.code'] });

    const second = await returnRework(submitted.id, {
      returnReasonCodes: [
        { code: 'evidence_missing', target: null },
        { code: 'not_a_reason', target: null },
      ],
    });
    expectErrorEnvelope(second, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes.1.code'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec EVAL-REVIEW-017
  it('refuses a code whose entry is inactive at action time', async () => {
    const submitted = await server.submitEvaluation();
    await editHavenReasons((entry) => (entry.code === 'na_misapplied' ? { ...entry, status: 'inactive' } : entry));

    const res = await returnRework(submitted.id, { returnReasonCodes: [{ code: 'na_misapplied', target: null }] });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes.0.code'] });
    expect(server.record(submitted.id).status).toBe('submitted');
  });
});

describe('targets and pairs', () => {
  // @spec EVAL-REVIEW-018
  it('refuses a target that is not one of the request reworkTargets on that entry', async () => {
    const submitted = await server.submitEvaluation();
    const [l1, l2] = rubricCodes(submitted);

    const notListed = await returnRework(submitted.id, { reworkTargets: [l2], returnReasonCodes: [{ code: 'rating_too_high', target: l1 }] });
    expectEntryPath(expectErrorEnvelope(notListed, { status: 422, code: 'VALIDATION_FAILED' }), 0);

    const noTargets = await returnRework(submitted.id, {
      returnReasonCodes: [
        { code: 'evidence_missing', target: null },
        { code: 'rating_too_high', target: l1 },
      ],
    });
    expectEntryPath(expectErrorEnvelope(noTargets, { status: 422, code: 'VALIDATION_FAILED' }), 1);
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec EVAL-REVIEW-018
  it('refuses a repeated code and target pair on the repeating entry and accepts the same code with another target', async () => {
    const submitted = await server.submitEvaluation();
    const [l1, l2] = rubricCodes(submitted);

    const repeated = await returnRework(submitted.id, {
      reworkTargets: [l2],
      returnReasonCodes: [
        { code: 'evidence_missing', target: l2 },
        { code: 'evidence_missing', target: l2 },
      ],
    });
    expectEntryPath(expectErrorEnvelope(repeated, { status: 422, code: 'VALIDATION_FAILED' }), 1);
    expect(server.record(submitted.id).status).toBe('submitted');

    const distinct = await returnRework(submitted.id, {
      reworkTargets: [l1, l2],
      returnReasonCodes: [
        { code: 'evidence_missing', target: l2 },
        { code: 'evidence_missing', target: l1 },
        { code: 'evidence_missing', target: null },
      ],
    });
    expect(distinct.status, distinct.text).toBe(200);
  });
});

describe('frozen return reason entries', () => {
  // @spec EVAL-REVIEW-019
  it('stores { code, labelSnapshot, target } with the label at action time and never changes it when the list changes', async () => {
    const first = await server.submitEvaluation();
    const [l1] = rubricCodes(first);

    const res = await returnRework(first.id, {
      reworkTargets: [l1],
      returnReasonCodes: [
        { code: 'rating_too_low', target: l1 },
        { code: 'evidence_missing', target: null },
      ],
    });
    expect(res.status, res.text).toBe(200);

    const expected = [
      { code: 'rating_too_low', labelSnapshot: 'Rating too low', target: l1 },
      { code: 'evidence_missing', labelSnapshot: 'Evidence missing', target: null },
    ];
    expect(server.record(first.id).reviewDecisions[0].returnReasonCodes).toEqual(expected);

    await editHavenReasons((entry) => {
      if (entry.code === 'rating_too_low') return { ...entry, label: 'Score set too low' };
      if (entry.code === 'evidence_missing') return { ...entry, status: 'inactive' };
      return entry;
    });

    expect(server.record(first.id).reviewDecisions[0].returnReasonCodes).toEqual(expected);

    const second = await server.submitEvaluation();
    const later = await returnRework(second.id, { returnReasonCodes: [{ code: 'rating_too_low', target: null }] });
    expect(later.status, later.text).toBe(200);
    expect(server.record(second.id).reviewDecisions[0].returnReasonCodes).toEqual([
      { code: 'rating_too_low', labelSnapshot: 'Score set too low', target: null },
    ]);
    expect(server.record(first.id).reviewDecisions[0].returnReasonCodes).toEqual(expected);
  });
});

describe('returnReasonCodes on other actions', () => {
  const CODES = [{ code: 'evidence_missing', target: null }];

  // @spec EVAL-REVIEW-020
  it('refuses returnReasonCodes on closeNotEscalated and assignToOperations', async () => {
    const submitted = await server.submitEvaluation();

    const close = await server.act('qaLead', submitted.id, 'closeNotEscalated', {
      baseVersion: submitted.version,
      comment: 'Reviewed and fine',
      returnReasonCodes: CODES,
    });
    expectErrorEnvelope(close, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes'] });

    const assign = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: submitted.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
      returnReasonCodes: CODES,
    });
    expectErrorEnvelope(assign, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version, reviewDecisions: [] });
  });

  // @spec EVAL-REVIEW-020
  it('refuses returnReasonCodes on adminReopen to QAS Rework', async () => {
    const submitted = await server.submitEvaluation();
    const closed = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version });
    expect(closed.status, closed.text).toBe(200);
    const version = server.versionOf(submitted.id);

    const res = await server.act('admin', submitted.id, 'adminReopen', {
      baseVersion: version,
      destination: 'qas_rework',
      reason: REOPEN_REASON,
      returnReasonCodes: CODES,
    });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['returnReasonCodes'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'closed', version, administrativeReopenings: [] });
  });
});
