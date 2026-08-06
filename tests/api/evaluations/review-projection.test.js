// @vitest-environment node
//
// API tests for the QA Lead review decisions as slice 5 reads and closes
// them (sub-slice 5a, area A4): the return reason options and the
// `requires.returnReasonCodes` flag on the read projection while
// `returnForRework` is allowed; the breach audit event ID that a
// noncompliant `closeNotEscalated`, `returnForRework` or
// `assignToOperations` lists in `meta.auditEventIds`; and the owner rule of
// the stage a review decision opens, where a named next owner is a chosen
// owner and the stage's default owner is not.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - QA Lead Review Decisions, Return reason codes: while `returnForRework`
//     is among the reader's `allowedActions`, the read projection carries
//     `returnReasonOptions: [{ code, label }]`, the program's Active entries
//     in list order, and `allowedActions[].requires.returnReasonCodes` is
//     true for `returnForRework` (EVAL-REVIEW-021);
//   - Interfaces with Other Components, SLA: a noncompliant close calls
//     `recordBreach(tx, { evaluation, attempt, systemEffect: true })` in the
//     same transaction and lists the audit event ID it returns, when not
//     null, in the action's `meta.auditEventIds` (EVAL-IFACE-016); an action
//     that opens a user-owned attempt passes the owner as `{ ownerKind:
//     "user", ownerUserId, chosen }`, `chosen` true for a named
//     `nextStageOwnerUserId` and false for the stage's default owner, so an
//     ineligible named owner fails with `422 VALIDATION_FAILED` on
//     `nextStageOwnerUserId` and an ineligible default owner with
//     `422 DEFAULT_OWNER_INELIGIBLE` (EVAL-IFACE-017);
// docs/intent/master-data/master-data-design.md, Return reason list (the
// default list of seven codes, `{ code, label, status }` entries); and
// docs/intent/sla/sla-design.md (Breach record: one `evaluation.sla_breached`
// event per late close; Owner model, Eligibility at open).
//
// Every test starts its own server from the store prepared by
// tests/helpers/server/eval-review-server.js (accounts, HAVEN and OTHER,
// allowances) with the manual clock at Monday 2026-10-05 11:00 in New
// York; at OVERDUE_ISO (Thursday 11:00) every review opened on Monday is
// overdue. The return reason list changes are store edits in a system
// transaction, because the return reason program actions ship in slice 10.
//
// Assumptions where no design fixes the detail:
//   - a reader for whom `returnForRework` is not allowed gets no
//     `returnReasonOptions` key at all (the design adds the key only while
//     the action is allowed);
//   - the IAM user directory EVAL passes to SLA is observable only through
//     the eligibility outcomes, so the tests assert those.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  DEFAULT_RETURN_REASONS,
  OVERDUE_ISO,
  prepareReviewStore,
  REVIEW_ACCOUNTS as ACC,
  startReviewServer,
} from '../../helpers/server/eval-review-server.js';

const OK_COMMENT = 'Reviewed and fine';
const RETURN_REASON = 'Ratings on the needs assessment need evidence from the call.';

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

/** GET /api/evaluations/:id as an account; the projection `data`. */
async function readData(key, id) {
  const res = await server.read(key, id);
  expect(res.status, res.text).toBe(200);
  return res.body.data;
}

function returnBody(id, extra = {}) {
  return {
    baseVersion: server.versionOf(id),
    reason: RETURN_REASON,
    returnReasonCodes: [{ code: 'evidence_missing', target: null }],
    ...extra,
  };
}

/** The `evaluation.sla_breached` audit events of an evaluation, in stored order. */
function breachEventsOf(id) {
  return server.repo.list('auditEvents', {}).filter((e) => e.entityId === id && e.action === 'evaluation.sla_breached');
}

describe('return reason options on the read projection', () => {
  // @spec EVAL-REVIEW-021
  it('gives a QA Lead who may return the evaluation the Active entries in list order and requires.returnReasonCodes on returnForRework only', async () => {
    const submitted = await server.submitEvaluation();

    const data = await readData('qaLead', submitted.id);

    const returnEntry = data.allowedActions.find((entry) => entry.action === 'returnForRework');
    expect(returnEntry, JSON.stringify(data.allowedActions)).toBeDefined();
    expect(returnEntry.requires.returnReasonCodes).toBe(true);
    for (const entry of data.allowedActions.filter((e) => e.action !== 'returnForRework')) {
      expect(entry.requires.returnReasonCodes, entry.action).toBe(false);
    }
    expect(data.returnReasonOptions).toEqual(DEFAULT_RETURN_REASONS.map(({ code, label }) => ({ code, label })));
  });

  // @spec EVAL-REVIEW-021
  it('leaves Inactive entries out and follows the stored list order after the list changes', async () => {
    const submitted = await server.submitEvaluation();
    await server.editRecord(
      'programs',
      'HAVEN',
      (program) => {
        const entries = program.returnReasons.map((entry) => ({ ...entry, status: entry.code === 'rating_too_low' ? 'inactive' : entry.status }));
        const moved = entries.find((entry) => entry.code === 'na_misapplied');
        return { ...program, returnReasons: [moved, ...entries.filter((entry) => entry !== moved)] };
      },
      'program.updated',
    );
    const expected = server.repo
      .get('programs', 'HAVEN')
      .returnReasons.filter((entry) => entry.status === 'active')
      .map(({ code, label }) => ({ code, label }));
    expect(expected[0].code).toBe('na_misapplied');
    expect(expected.map((entry) => entry.code)).not.toContain('rating_too_low');

    const data = await readData('qaLead', submitted.id);

    expect(data.returnReasonOptions).toEqual(expected);
  });

  // @spec EVAL-REVIEW-021
  it('gives no returnReasonOptions to a reader for whom returnForRework is not allowed', async () => {
    const submitted = await server.submitEvaluation();

    const author = await readData('qas', submitted.id);
    expect(author.allowedActions.map((entry) => entry.action)).not.toContain('returnForRework');
    expect(author).not.toHaveProperty('returnReasonOptions');

    const closed = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version });
    expect(closed.status, closed.text).toBe(200);
    const lead = await readData('qaLead', submitted.id);
    expect(lead.allowedActions.map((entry) => entry.action)).not.toContain('returnForRework');
    expect(lead).not.toHaveProperty('returnReasonOptions');
  });
});

describe('the breach audit event of a noncompliant review decision', () => {
  const DECISIONS = [
    ['closeNotEscalated', (id) => ({ baseVersion: server.versionOf(id), comment: OK_COMMENT, breach: server.breach() })],
    ['returnForRework', (id) => returnBody(id, { breach: server.breach() })],
    ['assignToOperations', (id) => ({ baseVersion: server.versionOf(id), assignedOpsUserId: ACC.opsPersonnel.id, breach: server.breach() })],
  ];

  // @spec EVAL-IFACE-016
  it.each(DECISIONS)('lists the evaluation.sla_breached event ID in meta.auditEventIds when %s closes the review late', async (action, bodyFor) => {
    const submitted = await server.submitEvaluation();
    const review = server.openAttempt(submitted.id);
    server.setClock(OVERDUE_ISO);

    const res = await server.act('qaLead', submitted.id, action, bodyFor(submitted.id));

    expect(res.status, res.text).toBe(200);
    const closedReview = server.record(submitted.id).slaAttempts.find((a) => a.id === review.id);
    expect(closedReview).toMatchObject({ outcome: 'noncompliant', closureKind: 'completed' });
    const breached = breachEventsOf(submitted.id);
    expect(breached).toHaveLength(1);
    expect(breached[0]).toMatchObject({ actorUserId: null, details: { attemptId: review.id, stageType: 'qa_lead_review' } });
    expect(res.body.meta.auditEventIds).toContain(breached[0].id);
  });

  // @spec EVAL-IFACE-016
  it.each(DECISIONS)('lists no breach event when %s closes the review on time', async (action, bodyFor) => {
    const submitted = await server.submitEvaluation();
    const body = bodyFor(submitted.id);
    delete body.breach;

    const res = await server.act('qaLead', submitted.id, action, body);

    expect(res.status, res.text).toBe(200);
    expect(breachEventsOf(submitted.id)).toEqual([]);
    const breachedIds = new Set(
      server.repo
        .list('auditEvents', {})
        .filter((e) => e.action === 'evaluation.sla_breached')
        .map((e) => e.id),
    );
    expect(res.body.meta.auditEventIds.filter((id) => breachedIds.has(id))).toEqual([]);
  });
});

describe('the owner of the stage a review decision opens', () => {
  // @spec EVAL-IFACE-017
  it('opens qas_rework for a named eligible next owner', async () => {
    const submitted = await server.submitEvaluation();

    const res = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.id, { nextStageOwnerUserId: ACC.qas2.id }));

    expect(res.status, res.text).toBe(200);
    expect(server.currentOwner(server.openAttempt(submitted.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
  });

  // @spec EVAL-IFACE-017
  it.each([
    ['an Operational Personnel user', () => ACC.opsPersonnel.id],
    ['a QA Lead', () => ACC.qaLead2.id],
  ])('refuses %s named as the next owner with VALIDATION_FAILED on nextStageOwnerUserId while the default owner is eligible', async (_label, ownerId) => {
    const submitted = await server.submitEvaluation();

    const res = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.id, { nextStageOwnerUserId: ownerId() }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec EVAL-IFACE-017
  it('refuses an ineligible default owner with DEFAULT_OWNER_INELIGIBLE, and an ineligible named owner with VALIDATION_FAILED', async () => {
    const submitted = await server.submitEvaluation({ qasKey: 'qasLeaving' });
    await server.deactivateUser('qasLeaving');
    const version = server.versionOf(submitted.id);

    const byDefault = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.id));
    expectErrorEnvelope(byDefault, {
      status: 422,
      code: 'DEFAULT_OWNER_INELIGIBLE',
      fields: ['nextStageOwnerUserId'],
      details: { stageType: 'qas_rework', defaultOwnerUserId: ACC.qasLeaving.id },
    });

    // The same inactive user, named: a chosen owner fails on the field, never as the default owner.
    const named = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.id, { nextStageOwnerUserId: ACC.qasLeaving.id }));
    expectErrorEnvelope(named, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });

    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version });
  });
});
