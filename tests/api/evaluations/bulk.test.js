// @vitest-environment node
//
// API tests for the evaluation bulk actions (sub-slice 2e, area A6):
// POST /api/evaluations/actions/bulkAssignToOperations and
// POST /api/evaluations/actions/bulkAcceptCoaching in DATA's per-item mode,
// the whole-request checks that run before any item, per-item results in
// request order with each item's own error chosen by the check order,
// one transaction per item, and replay of the per-item results under one
// Idempotency-Key.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - Bulk actions: bodies `{ items: [{ id, baseVersion }], assignedOpsUserId,
//     instructions? }` and `{ items: [{ id, baseVersion }], comment? }`; 1 to
//     100 items; duplicate IDs, an empty list or more than 100 items reject the
//     whole request with `422` before any item runs; items applied in request
//     order, each in its own transaction under the single-action rules;
//     `200` with `data.results: [{ id, outcome, record?, error? }]`; per-item
//     errors `NOT_FOUND` (no existence leak), `STALE_VERSION`, `FORBIDDEN`,
//     `NOT_CURRENT_OWNER`, `INVALID_TRANSITION` (an item already in
//     `assigned_ops`), then `BULK_ITEM_NOT_ELIGIBLE` with
//     `reason: high_or_critical`, then `BREACH_DOCUMENTATION_REQUIRED` for an
//     item overdue at its turn; the winning code lists every failing path of
//     the item; an applied item's `record` is the single-record projection;
//     one Idempotency-Key covers the request and a retry replays the results;
//   - Counting Rule: a bulk assignment validates each applied item like the
//     single action (`basis: qa_lead_decision`);
//   - Visibility: bulk item results carry the full MRN to a reader in the
//     program;
// EVAL-BULK-001 to EVAL-BULK-010 and EVAL-API-005; and
// docs/intent/data-platform/data-platform-design.md (Optimistic concurrency
// per-item mode, Idempotency for per-item bulk requests: items commit in
// their own transactions and one more transaction writes the request's
// idempotency record; a replay answers the recorded outcomes and errors with
// each applied item's current projection).
//
// The evaluations come from tests/helpers/server/eval-review-server.js. An
// evaluation submitted on Monday 11:00 in New York is overdue at OVERDUE_ISO
// (Thursday 11:00); one submitted at OVERDUE_ISO is not.
//
// Assumptions where no design fixes the detail:
//   - the path of a whole-request item-count failure is `items`; the path of a
//     duplicate ID is `items` or a path below it;
//   - a per-item `error` carries the error object shape
//     `{ code, message, fields, details }`, and the NOT_FOUND comparison
//     leaves out `details.requestId`.
//
// Test data only. Vitest project 'api' (node environment).

import { randomUUID } from 'node:crypto';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  OVERDUE_ISO,
  prepareReviewStore,
  REVIEW_ACCOUNTS as ACC,
  REVIEW_START_ISO,
  startReviewServer,
} from '../../helpers/server/eval-review-server.js';

const INSTRUCTIONS = 'Coach on the safety screening script before the next shift.';
const REASSIGN_REASON = 'Covering for a planned absence this week.';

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

function item(id) {
  return { id, baseVersion: server.versionOf(id) };
}

function bulkAssign(key, items, extra = {}, opts) {
  return server.bulk(key, 'bulkAssignToOperations', { items, assignedOpsUserId: ACC.opsPersonnel.id, ...extra }, opts);
}

async function reassignReview(id, ownerUserId) {
  const res = await server.act('admin', id, 'reassignSlaOwner', {
    baseVersion: server.versionOf(id),
    attemptId: server.openAttempt(id).id,
    newOwner: { ownerKind: 'user', ownerUserId },
    reason: REASSIGN_REASON,
  });
  expect(res.status, res.text).toBe(200);
}

/** Records the evaluation IDs each commit changed while `fn` runs. */
async function evaluationCommitsDuring(fn) {
  const commits = [];
  const stop = server.repo.onCommit((event) => {
    commits.push((event.changes ?? []).filter((c) => c.collection === 'evaluations').map((c) => c.id));
  });
  try {
    const result = await fn();
    return { result, commits };
  } finally {
    stop();
  }
}

function withoutRequestId(error) {
  const { requestId: _ignored, ...details } = error.details ?? {};
  return { ...error, details };
}

describe('bulkAssignToOperations', () => {
  // @spec EVAL-API-005, EVAL-BULK-001, EVAL-BULK-004, EVAL-BULK-005, EVAL-COUNT-004
  it('applies every eligible item in request order, each in its own transaction, and validates each like the single action', async () => {
    const first = await server.submitEvaluation();
    const second = await server.submitEvaluation();

    const { result: res, commits } = await evaluationCommitsDuring(() =>
      bulkAssign('qaLead', [item(second.id), item(first.id)], { instructions: INSTRUCTIONS }),
    );

    expect(res.status, res.text).toBe(200);
    const results = res.body.data.results;
    expect(results.map((r) => [r.id, r.outcome])).toEqual([
      [second.id, 'applied'],
      [first.id, 'applied'],
    ]);
    for (const [index, evaluation] of [second, first].entries()) {
      const stored = server.record(evaluation.id);
      expect(results[index].error).toBeUndefined();
      expect(results[index].record).toMatchObject({ id: evaluation.id, version: stored.version, status: 'assigned_ops' });
      expect(results[index].record.content.mrn).toBe(stored.content.mrn);
      expect(stored).toMatchObject({ status: 'assigned_ops', assignedOpsUserId: ACC.opsPersonnel.id, opsAssigneeUserIds: [ACC.opsPersonnel.id] });
      expect(stored.reviewDecisions).toHaveLength(1);
      expect(stored.reviewDecisions[0]).toMatchObject({
        decision: 'assigned_to_operations',
        versionNumber: 1,
        decidedByUserId: ACC.qaLead.id,
        instructions: INSTRUCTIONS,
        assignedOpsUserId: ACC.opsPersonnel.id,
      });
      expect(stored.validation).toEqual({
        counted: true,
        validatedVersionNumber: 1,
        validatedAtIso: REVIEW_START_ISO,
        validatedByUserId: ACC.qaLead.id,
        basis: 'qa_lead_decision',
      });
      expect(server.currentOwner(server.openAttempt(evaluation.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });
    }

    const evaluationCommits = commits.filter((ids) => ids.length > 0);
    expect(evaluationCommits).toEqual([[second.id], [first.id]]);
  });

  // @spec EVAL-BULK-003
  it.each([
    ['an empty item list', () => []],
    ['101 items', (real) => [real, ...Array.from({ length: 100 }, (_, i) => ({ id: `EV-${5001 + i}`, baseVersion: 1 }))]],
  ])('rejects %s on items before any item runs', async (_label, buildItems) => {
    const submitted = await server.submitEvaluation();
    await server.clientFor('qaLead'); // signing in writes a session; take the store revision after it
    const storeRev = server.repo.storeRev();

    const res = await bulkAssign('qaLead', buildItems(item(submitted.id)));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['items'] });
    expect(server.repo.storeRev()).toBe(storeRev);
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec EVAL-BULK-003
  it('rejects a request naming one ID twice before any item runs', async () => {
    const submitted = await server.submitEvaluation();
    const other = await server.submitEvaluation();
    await server.clientFor('qaLead'); // signing in writes a session; take the store revision after it
    const storeRev = server.repo.storeRev();

    const res = await bulkAssign('qaLead', [item(other.id), item(submitted.id), item(submitted.id)]);

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    const keys = Object.keys(error.fields);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key === 'items' || key.startsWith('items.'), key).toBe(true);
    expect(server.repo.storeRev()).toBe(storeRev);
    expect(server.record(other.id)).toMatchObject({ status: 'submitted', version: other.version });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec EVAL-BULK-004, EVAL-BULK-005, EVAL-BULK-006, EVAL-BULK-007, EVAL-BULK-008, EVAL-BULK-009, EVAL-BULK-010, SLA-BREACH-020, SLA-BREACH-021, EVAL-ERR-010
  it('reports each item by the single-action check order, in request order, and replays the same results under the same key', async () => {
    // Monday: the reviews that will be overdue on Thursday.
    const overdue = await server.submitEvaluation();
    const overdueHigh = await server.submitEvaluation({ severity: 'high' });
    const overdueAttempt = server.openAttempt(overdue.id);

    server.setClock(OVERDUE_ISO);
    const applied = await server.submitEvaluation();
    const otherProgram = await server.submitEvaluation({ qasKey: 'outsider', programCode: 'OTHER' });
    const stale = await server.submitEvaluation();
    const staleVersion = server.versionOf(stale.id);
    await reassignReview(stale.id, ACC.qaLead.id);
    const notOwner = await server.submitEvaluation();
    await reassignReview(notOwner.id, ACC.qaLead2.id);
    const alreadyAssigned = await server.submitEvaluation();
    const single = await server.act('qaLead', alreadyAssigned.id, 'assignToOperations', {
      baseVersion: alreadyAssigned.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
    });
    expect(single.status, single.text).toBe(200);
    const high = await server.submitEvaluation({ severity: 'high' });

    const items = [
      item(applied.id),
      { id: otherProgram.id, baseVersion: otherProgram.version },
      { id: stale.id, baseVersion: staleVersion },
      item(notOwner.id),
      item(alreadyAssigned.id),
      item(high.id),
      item(overdue.id),
      item(overdueHigh.id),
    ];
    const before = Object.fromEntries(items.map(({ id }) => [id, server.record(id)]));
    const key = randomUUID();

    const res = await bulkAssign('qaLead', items, {}, { idempotencyKey: key });

    expect(res.status, res.text).toBe(200);
    const results = res.body.data.results;
    expect(results.map((r) => r.id)).toEqual(items.map((i) => i.id));
    expect(results.map((r) => [r.outcome, r.error?.code ?? null])).toEqual([
      ['applied', null],
      ['failed', 'NOT_FOUND'],
      ['failed', 'STALE_VERSION'],
      ['failed', 'NOT_CURRENT_OWNER'],
      ['failed', 'INVALID_TRANSITION'],
      ['failed', 'BULK_ITEM_NOT_ELIGIBLE'],
      ['failed', 'BREACH_DOCUMENTATION_REQUIRED'],
      ['failed', 'BULK_ITEM_NOT_ELIGIBLE'],
    ]);
    for (const failed of results.filter((r) => r.outcome === 'failed')) {
      expect(failed.record).toBeUndefined();
      expect(Object.keys(failed.error).sort()).toEqual(['code', 'details', 'fields', 'message']);
    }

    // Applied.
    expect(results[0].record).toMatchObject({ id: applied.id, status: 'assigned_ops' });
    expect(server.record(applied.id).status).toBe('assigned_ops');

    // Stale: the version the caller sent and the stored one.
    expect(results[2].error.details).toMatchObject({ baseVersion: staleVersion, version: server.versionOf(stale.id) });

    // Not the owner: reassigned to the second QA Lead.
    expect(results[3].error.details).toMatchObject({ action: 'evaluations.bulkAssignToOperations' });

    // Wrong status: no qa_lead_review is open, so responsibility passes.
    expect(results[4].error.details).toMatchObject({ status: 'assigned_ops', version: server.versionOf(alreadyAssigned.id) });

    // High needs its own decision panel; the missing instructions are listed as another failing path.
    expect(results[5].error.details).toMatchObject({ reason: 'high_or_critical' });
    expect(Object.keys(results[5].error.fields)).toContain('instructions');

    // Overdue: SLA's breach details, never applied without documentation.
    expect(results[6].error.details).toMatchObject({
      attemptId: overdueAttempt.id,
      stageType: 'qa_lead_review',
      deadlineIso: overdueAttempt.deadlineIso,
    });
    expect(Object.keys(results[6].error.fields).some((path) => path === 'breach' || path.startsWith('breach.'))).toBe(true);
    expect(server.openAttempt(overdue.id)).toMatchObject({ id: overdueAttempt.id, closedAtIso: null });

    // High and overdue: BULK_ITEM_NOT_ELIGIBLE wins and still lists the breach paths.
    expect(results[7].error.details).toMatchObject({ reason: 'high_or_critical' });
    expect(Object.keys(results[7].error.fields).some((path) => path === 'breach' || path.startsWith('breach.'))).toBe(true);
    expect(Object.keys(results[7].error.fields)).toContain('instructions');

    // Every failed item is unchanged.
    for (const id of [otherProgram.id, stale.id, notOwner.id, alreadyAssigned.id, high.id, overdue.id, overdueHigh.id]) {
      expect(server.record(id), id).toEqual(before[id]);
    }

    // Replay with the same key: identical results, nothing committed.
    const storeRev = server.repo.storeRev();
    const replay = await bulkAssign('qaLead', items, {}, { idempotencyKey: key });
    expect(replay.status, replay.text).toBe(200);
    expect(replay.body.data.results).toEqual(results);
    expect(server.repo.storeRev()).toBe(storeRev);
  });

  // @spec EVAL-BULK-006
  it('reports an ID outside the caller program exactly like an ID that does not exist', async () => {
    const otherProgram = await server.submitEvaluation({ qasKey: 'outsider', programCode: 'OTHER' });

    const res = await bulkAssign('qaLead', [
      { id: otherProgram.id, baseVersion: otherProgram.version },
      { id: 'EV-9999', baseVersion: 1 },
    ]);

    expect(res.status, res.text).toBe(200);
    const [hidden, missing] = res.body.data.results;
    expect(hidden).toMatchObject({ id: otherProgram.id, outcome: 'failed', error: { code: 'NOT_FOUND' } });
    expect(missing).toMatchObject({ id: 'EV-9999', outcome: 'failed', error: { code: 'NOT_FOUND' } });
    expect(withoutRequestId(hidden.error)).toEqual(withoutRequestId(missing.error));
    expect(JSON.stringify(hidden.error)).not.toContain(otherProgram.content.mrn);
    expect(server.record(otherProgram.id)).toEqual(otherProgram);
  });

  // @spec EVAL-BULK-007
  it('reports FORBIDDEN for an item the caller can see but whose role may not review', async () => {
    const submitted = await server.submitEvaluation();

    const res = await bulkAssign('opsLead', [item(submitted.id)]);

    expect(res.status, res.text).toBe(200);
    expect(res.body.data.results).toEqual([
      expect.objectContaining({ id: submitted.id, outcome: 'failed', error: expect.objectContaining({ code: 'FORBIDDEN' }) }),
    ]);
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });
});

describe('closed items and High or Critical evaluations outside a bulk request', () => {
  // @spec EVAL-BULK-007
  it('reports INVALID_TRANSITION for an item already closed, in both bulk actions, and changes nothing', async () => {
    const submitted = await server.submitEvaluation();
    const closed = await server.act('qaLead', submitted.id, 'closeNotEscalated', {
      baseVersion: submitted.version,
      comment: 'Meets the standard; no coaching needed.',
    });
    expect(closed.status, closed.text).toBe(200);
    const before = server.record(submitted.id);
    expect(before.status).toBe('closed');

    const assign = await bulkAssign('qaLead', [item(submitted.id)], { instructions: INSTRUCTIONS });
    expect(assign.status, assign.text).toBe(200);
    const [assignResult] = assign.body.data.results;
    expect(assignResult).toMatchObject({ id: submitted.id, outcome: 'failed', error: { code: 'INVALID_TRANSITION' } });
    expect(assignResult.error.details).toMatchObject({ status: 'closed', version: before.version, deleted: false });

    const accept = await server.bulk('qaLead', 'bulkAcceptCoaching', { items: [item(submitted.id)], comment: 'Coaching covered the gap well.' });
    expect(accept.status, accept.text).toBe(200);
    const [acceptResult] = accept.body.data.results;
    expect(acceptResult).toMatchObject({ id: submitted.id, outcome: 'failed', error: { code: 'INVALID_TRANSITION' } });
    expect(acceptResult.error.details).toMatchObject({ status: 'closed', version: before.version, deleted: false });

    expect(server.record(submitted.id)).toEqual(before);
  });

  // @spec EVAL-ERR-010
  it('never answers BULK_ITEM_NOT_ELIGIBLE to a single assignToOperations on a High or Critical evaluation', async () => {
    for (const severity of ['high', 'critical']) {
      const submitted = await server.submitEvaluation({ severity });
      const before = server.record(submitted.id);

      // The same evaluation in a bulk request is not eligible.
      const bulk = await bulkAssign('qaLead', [item(submitted.id)]);
      expect(bulk.status, bulk.text).toBe(200);
      expect(bulk.body.data.results[0]).toMatchObject({ outcome: 'failed', error: { code: 'BULK_ITEM_NOT_ELIGIBLE', details: { reason: 'high_or_critical' } } });

      // As a single action without instructions it fails validation on the instructions, not eligibility.
      const missing = await server.act('qaLead', submitted.id, 'assignToOperations', {
        baseVersion: submitted.version,
        assignedOpsUserId: ACC.opsPersonnel.id,
      });
      const error = expectErrorEnvelope(missing, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields), severity).toContain('instructions');
      expect(server.record(submitted.id)).toEqual(before);

      // With instructions the single action applies.
      const applied = await server.act('qaLead', submitted.id, 'assignToOperations', {
        baseVersion: submitted.version,
        assignedOpsUserId: ACC.opsPersonnel.id,
        instructions: INSTRUCTIONS,
      });
      expect(applied.status, applied.text).toBe(200);
      expect(server.record(submitted.id).status).toBe('assigned_ops');
    }
  });
});

describe('bulkAcceptCoaching', () => {
  // @spec EVAL-API-005, EVAL-BULK-002, EVAL-BULK-005
  it('accepts delivered coaching per item and closes each applied evaluation', async () => {
    const submitted = await server.submitEvaluation();
    const assigned = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: submitted.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
    });
    expect(assigned.status, assigned.text).toBe(200);
    const coached = await server.act('opsPersonnel', submitted.id, 'submitCoaching', {
      baseVersion: server.versionOf(submitted.id),
      notes: 'Walked through the verification script together.',
      correctiveAction: 'Use the two-identifier check on every call.',
      coachingDeliveredDate: '2026-10-05',
    });
    expect(coached.status, coached.text).toBe(200);
    expect(server.record(submitted.id).status).toBe('coaching_delivered');
    const stillSubmitted = await server.submitEvaluation();

    const res = await server.bulk('qaLead', 'bulkAcceptCoaching', {
      items: [item(submitted.id), item(stillSubmitted.id)],
      comment: 'Coaching covered the gap well.',
    });

    expect(res.status, res.text).toBe(200);
    const [accepted, wrongStatus] = res.body.data.results;
    expect(accepted).toMatchObject({ id: submitted.id, outcome: 'applied', record: { id: submitted.id, status: 'closed' } });
    expect(wrongStatus).toMatchObject({ id: stillSubmitted.id, outcome: 'failed', error: { code: 'INVALID_TRANSITION' } });
    const stored = server.record(submitted.id);
    expect(stored).toMatchObject({ status: 'closed', assignedOpsUserId: null, closure: { kind: 'coaching_accepted', byUserId: ACC.qaLead.id } });
    expect(server.record(stillSubmitted.id)).toMatchObject({ status: 'submitted', version: stillSubmitted.version });
  });
});

describe('per-item ranking of breach documentation', () => {
  // @spec EVAL-BULK-009, EVAL-BULK-007
  it('reports BREACH_DOCUMENTATION_REQUIRED ahead of VALIDATION_FAILED for an overdue item, listing the other failing path, and applies neither item', async () => {
    const overdue = await server.submitEvaluation();
    server.setClock(OVERDUE_ISO);
    const onTime = await server.submitEvaluation();
    const before = { [overdue.id]: server.record(overdue.id), [onTime.id]: server.record(onTime.id) };

    const res = await server.bulk('qaLead', 'bulkAssignToOperations', {
      items: [item(overdue.id), item(onTime.id)],
      assignedOpsUserId: ACC.opsInactive.id,
    });

    expect(res.status, res.text).toBe(200);
    const [late, current] = res.body.data.results;
    expect([late.outcome, late.error.code]).toEqual(['failed', 'BREACH_DOCUMENTATION_REQUIRED']);
    const lateFields = Object.keys(late.error.fields);
    expect(lateFields.some((path) => path === 'breach' || path.startsWith('breach.'))).toBe(true);
    expect(lateFields).toContain('assignedOpsUserId');
    expect([current.outcome, current.error.code]).toEqual(['failed', 'VALIDATION_FAILED']);
    expect(Object.keys(current.error.fields)).toContain('assignedOpsUserId');
    for (const id of [overdue.id, onTime.id]) expect(server.record(id)).toEqual(before[id]);
  });

  // @spec EVAL-BULK-003
  it('rejects a bulkAcceptCoaching request naming one ID twice before any item runs', async () => {
    const submitted = await server.submitEvaluation();
    // Sign in first: a sign-in writes to the store, and only the refused request is measured.
    await server.clientFor('qaLead');
    const storeRev = server.repo.storeRev();

    const res = await server.bulk('qaLead', 'bulkAcceptCoaching', { items: [item(submitted.id), item(submitted.id)] });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(server.repo.storeRev()).toBe(storeRev);
  });
});
