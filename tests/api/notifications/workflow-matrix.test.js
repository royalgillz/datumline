// @vitest-environment node
//
// API tests for the evaluation workflow rows of the notification matrix
// driven by real EVAL actions (sub-slice 2g, area A5): first submission,
// resubmission, return for rework, Not Escalated close, Assign to
// Operations, coaching submitted, returned and accepted (single and bulk),
// and the actions that notify nobody (create, save draft, coaching draft).
//
// Expected behavior comes from
// docs/intent/notifications/notifications-design.md (Notification Matrix,
// Evaluation workflow; Recipient rules; Processing contract steps 3 to 8;
// Notification Type Catalog and Deduplication Keys; Work Items) and its specs
// NOTIF-WF-001 to NOTIF-WF-018, NOTIF-WF-028 and NOTIF-DEDUP-009, and from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Transition
// table; Workflow and history collections; Coaching Loop; Interfaces, Provides
// to NOTIF: the occurrenceRef of each request):
//   - a submission or resubmission is keyed by the new `VER-` version;
//     a return by the `returned` reworkHistory entry; Assign to Operations by
//     the reviewDecisions entry; coaching submitted by `coachingResponse.id`;
//     coaching returned by the coachingHistory entry of the returned
//     response; Not Escalated and accepted coaching by `closure.id`;
//   - a delivered ledger row has the key `${type}|${entityId}|${occurrenceRef}|${recipientUserId}`,
//     a no_recipient row `${type}|${entityId}|${occurrenceRef}|#no_recipient`;
//   - an `action` row carries the work key `attempt:<id of the attempt the
//     action opened>`; an `info` row carries none.
//
// Server: startNotifServer of notif-eval-server.js (data, real IAM, MDATA,
// SLA, EVAL, RECUR and NOTIF). HAVEN has the rubrics L1 50, L2 30, L3 20
// and the default classification bands (DEFAULT_BANDS). Ratings choose the
// band, with no flag selected, so effective severity equals the
// classification:
//   meets_standard 5, 5, 4 = 96.0; medium 4, 4, 4 = 80.0;
//   high 4, 3, 3 = 70.0; critical 3, 3, 3 = 60.0.
// Program QA Leads of HAVEN: qaLead and qaLead2 (qaLeadInactive is stored
// inactive). Program Ops Leads of HAVEN: opsLead and multi.
//
// Required types whose recipient set no real slice-2 action can empty
// (returned for rework, Assign to Operations, coaching returned: the
// action itself requires an eligible owner for the attempt it opens) are
// checked by replaying the request EVAL sent (requestFromLedger) after a
// store edit deactivates the recipients; the others empty the QA Lead pool
// before the real action.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createDraft, currentOwnerOf, DEFAULT_BANDS, fullContent, postAction, rated, saveDraft } from '../../helpers/server/eval-scenarios.js';
import {
  COACHING_FIELDS,
  editUser,
  expectOk,
  MINUTE_MS,
  NOTIF_EVAL_ACCOUNTS,
  prepareNotifEvalStore,
  reloadNotifServer,
  requestFromLedger,
  RETURN_CODES,
  startNotifServer,
  TEXTS,
} from '../../helpers/server/notif-eval-server.js';
import { dedupKey } from '../../helpers/server/notif-fixtures.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = NOTIF_EVAL_ACCOUNTS;
const QA_LEAD_IDS = [ACC.qaLead.id, ACC.qaLead2.id];
const OPS_LEAD_IDS = [ACC.opsLead.id, ACC.multi.id];

const VER_RE = /^VER-[0-9A-HJKMNP-TV-Z]{26}$/;
const HIS_RE = /^HIS-[0-9A-HJKMNP-TV-Z]{26}$/;

/** Ratings per band and the score they give under HAVEN's weights 50, 30, 20. */
const BANDS = Object.freeze({
  meets_standard: Object.freeze({ ratings: [5, 5, 4], score: 96 }),
  medium: Object.freeze({ ratings: [4, 4, 4], score: 80 }),
  high: Object.freeze({ ratings: [4, 3, 3], score: 70 }),
  critical: Object.freeze({ ratings: [3, 3, 3], score: 60 }),
});

function bandResults(severity) {
  const [l1, l2, l3] = BANDS[severity].ratings;
  return {
    L1: rated(l1, `Rated ${l1}: identity verification followed the script.`),
    L2: rated(l2, `Rated ${l2}: the main need was confirmed with the caller.`),
    L3: rated(l3, `Rated ${l3}: next steps were summarized at the close.`),
  };
}

/** The DEFAULT_BANDS key a score falls in. */
function bandOf(score) {
  return DEFAULT_BANDS.find((band) => score >= band.minScore).key;
}

let mrnSeq = 0;
function nextMrn() {
  mrnSeq += 1;
  return `TEST-MRN-A5M-${String(mrnSeq).padStart(4, '0')}`;
}

let requestSeq = 0;
function requestIdFor(label) {
  requestSeq += 1;
  return `notif-a5-matrix-${label}-${requestSeq}`;
}

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareNotifEvalStore();
});

afterEach(async () => {
  await closeAllTestServers();
  h = undefined;
});

async function start() {
  h = await startNotifServer({ document: prepared.document });
  return h;
}

/** Reloads the server with the given accounts stored inactive. */
async function reloadWithInactive(keys) {
  h = await reloadNotifServer(h, {
    edit: (document, { atIso }) => {
      for (const key of keys) editUser(document, ACC[key].id, { status: 'inactive' }, { atIso });
    },
  });
  return h;
}

/**
 * Creates a HAVEN draft with ratings in the given band (eval-scenarios
 * createDraft over fullContent), then submits it with `submit`; resolves to
 * `{ record, requestId }`.
 */
async function submitNew(severity, { qasKey = 'qas' } = {}) {
  const client = await h.as(qasKey);
  h.advance(MINUTE_MS);
  const draft = await createDraft(client, fullContent(prepared.fixture, { mrn: nextMrn(), results: bandResults(severity) }));
  const configRevision = await h.configRevision('HAVEN', qasKey);
  h.advance(MINUTE_MS);
  const requestId = requestIdFor('submit');
  const res = await postAction(client, draft.id, 'submit', { baseVersion: draft.version, configRevision }, { headers: { 'X-Request-Id': requestId } });
  expectOk(res, `Submitting a ${severity} draft`);
  const record = h.evaluation(draft.id);
  expect(record.status).toBe('submitted');
  expect(record.score).toBe(BANDS[severity].score);
  expect(bandOf(record.score)).toBe(severity);
  expect(record.effectiveSeverity).toBe(severity);
  return { record, requestId };
}

/** Runs one evaluation action one minute later under a fresh request ID; resolves to `{ record, requestId, res }`. */
async function act(key, id, name, inputs = {}) {
  h.advance(MINUTE_MS);
  const requestId = requestIdFor(name);
  const res = await h.act(key, id, name, inputs, { headers: { 'X-Request-Id': requestId } });
  expectOk(res, `${name} on ${id} as ${key}`);
  return { record: h.evaluation(id), requestId, res };
}

function returnForRework(id, extra = {}) {
  return act('qaLead', id, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })), ...extra });
}

function assignToOps(id, opsKey = 'opsPersonnel') {
  return act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC[opsKey].id, instructions: TEXTS.instructions });
}

function submitCoaching(id, opsKey = 'opsPersonnel') {
  return act(opsKey, id, 'submitCoaching', structuredClone(COACHING_FIELDS));
}

function returnCoaching(id, extra = {}) {
  return act('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason, ...extra });
}

function acceptCoaching(id) {
  return act('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment });
}

/** An evaluation in `coaching_delivered`, coached by `opsKey`. */
async function coachingDelivered(severity = 'medium', opsKey = 'opsPersonnel') {
  const { record } = await submitNew(severity);
  await assignToOps(record.id, opsKey);
  await submitCoaching(record.id, opsKey);
  return h.evaluation(record.id);
}

/**
 * Asserts the notifications and ledger rows of one type on one evaluation:
 * exactly the given recipients, each with its priority, focus and work key,
 * and one delivered ledger row per recipient carrying the occurrence.
 */
function expectDelivered({ evaluationId, type, occurrenceRef, actorUserId, requestId, recipients }) {
  const notes = h.notifications({ entityId: evaluationId, type });
  expect(notes.map((n) => n.recipientUserId).sort()).toEqual(recipients.map((r) => r.userId).sort());
  const rows = h.ledger({ entityId: evaluationId, type });
  expect(rows).toHaveLength(recipients.length);
  for (const expected of recipients) {
    const key = dedupKey({ type, entityId: evaluationId, occurrenceRef, recipientUserId: expected.userId });
    const note = notes.find((n) => n.recipientUserId === expected.userId);
    expect(note).toMatchObject({
      type,
      category: 'workflow',
      priority: expected.priority,
      programCode: 'HAVEN',
      groupKey: `evaluation:${evaluationId}`,
      workKey: expected.workKey ?? null,
      deduplicationKey: key,
      actorUserId,
      causedByUserId: null,
      readAtIso: null,
      workClosedAtIso: null,
      workClosedReason: null,
    });
    expect(note.link).toEqual({ entityType: 'evaluation', entityId: evaluationId, focus: expected.focus });
    if (requestId) {
      expect(note.sourceRequestId).toBe(requestId);
      expect(note.sourceJobName).toBeNull();
    }
    const row = rows.find((r) => r.recipientUserId === expected.userId);
    expect(row).toMatchObject({
      deduplicationKey: key,
      type,
      category: 'workflow',
      outcome: 'delivered',
      recipientUserId: expected.userId,
      notificationId: note.id,
      entityType: 'evaluation',
      entityId: evaluationId,
      programCode: 'HAVEN',
      occurrenceRef,
      actorUserId,
      causedByUserId: null,
    });
  }
  return notes;
}

/** Asserts one no_recipient ledger row for the occurrence and no notification of the type created by it. */
function expectNoRecipient({ evaluationId, type, occurrenceRef, actorUserId }) {
  const rows = h.ledger({ entityId: evaluationId, type }).filter((r) => r.outcome === 'no_recipient');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    deduplicationKey: dedupKey({ type, entityId: evaluationId, occurrenceRef, outcome: 'no_recipient' }),
    type,
    category: 'workflow',
    outcome: 'no_recipient',
    recipientUserId: null,
    notificationId: null,
    entityType: 'evaluation',
    entityId: evaluationId,
    programCode: 'HAVEN',
    occurrenceRef,
    actorUserId,
    causedByUserId: null,
  });
  expect(typeof rows[0].reason).toBe('string');
  expect(rows[0].reason.trim().length).toBeGreaterThan(0);
  return rows[0];
}

/** Asserts that no notification and no ledger row of the type exist on the evaluation. */
function expectNothing(evaluationId, type) {
  expect(h.notifications({ entityId: evaluationId, type })).toEqual([]);
  expect(h.ledger({ entityId: evaluationId, type })).toEqual([]);
}

/** Replays the request a delivered ledger row records, as `actorKey`, after a store edit. */
async function replayFromLedger(evaluationId, type, actorKey, context = {}) {
  const delivered = h.ledger({ entityId: evaluationId, type }).find((r) => r.outcome === 'delivered');
  expect(delivered).toBeDefined();
  await h.replayNotify(requestFromLedger(delivered, context), { actorKey });
  return delivered;
}

describe('evaluation_submitted (first submission)', () => {
  // @spec NOTIF-WF-001, NOTIF-DEDUP-009
  it.each(['high', 'critical'])('sends one action item per Program QA Lead at %s, focus decision, keyed by the new qa_lead_review attempt and the submitted VER- version', async (severity) => {
    await start();
    const { record, requestId } = await submitNew(severity);

    const version = record.versions[0];
    expect(version.id).toMatch(VER_RE);
    const review = h.openAttemptOf(record.id);
    expect(review.stageType).toBe('qa_lead_review');
    expect(currentOwnerOf(review)).toMatchObject({ ownerKind: 'role_pool' });

    expectDelivered({
      evaluationId: record.id,
      type: 'evaluation_submitted',
      occurrenceRef: version.id,
      actorUserId: ACC.qas.id,
      requestId,
      recipients: QA_LEAD_IDS.map((userId) => ({ userId, priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` })),
    });
  });

  // @spec NOTIF-WF-002
  it.each(['meets_standard', 'medium'])('creates no notification and no ledger row for a %s first submission', async (severity) => {
    await start();
    const before = h.mark();
    const { record } = await submitNew(severity);

    expect(h.openAttemptOf(record.id).stageType).toBe('qa_lead_review');
    expect(h.notifications({ entityId: record.id })).toEqual([]);
    expect(h.ledger({ entityId: record.id })).toEqual([]);
    expect(h.notificationsSince(before)).toEqual([]);
    expect(h.ledgerSince(before)).toEqual([]);
  });

  // @spec NOTIF-WF-003
  it.each(['high', 'critical'])('writes one no_recipient row for a %s first submission when the program has no active QA Lead', async (severity) => {
    await start();
    await reloadWithInactive(['qaLead', 'qaLead2']);
    const { record } = await submitNew(severity);
    expect(record.versions[0].effectiveSeverity).toBe(severity);

    expectNoRecipient({ evaluationId: record.id, type: 'evaluation_submitted', occurrenceRef: record.versions[0].id, actorUserId: ACC.qas.id });
    expect(h.notifications({ entityId: record.id, type: 'evaluation_submitted' })).toEqual([]);
  });
});

describe('evaluation_resubmitted', () => {
  // @spec NOTIF-WF-004, NOTIF-DEDUP-009
  it.each(['high', 'critical'])('sends the %s resubmission to the Returning QA Lead only, focus decision, keyed by the new qa_lead_review attempt and the second VER- version', async (severity) => {
    await start();
    const { record } = await submitNew(severity);
    await returnForRework(record.id);
    expect(h.evaluation(record.id).reworkHistory.at(-1)).toMatchObject({ kind: 'returned', source: 'qa_lead_return', returnedByUserId: ACC.qaLead.id });

    const { record: resubmitted, requestId } = await act('qas', record.id, 'submit');

    expect(resubmitted.status).toBe('submitted');
    expect(resubmitted.versions).toHaveLength(2);
    const version = resubmitted.versions[1];
    expect(version.id).toMatch(VER_RE);
    expect(version.effectiveSeverity).toBe(severity);
    const review = h.openAttemptOf(record.id);
    expect(review.stageType).toBe('qa_lead_review');

    expectDelivered({
      evaluationId: record.id,
      type: 'evaluation_resubmitted',
      occurrenceRef: version.id,
      actorUserId: ACC.qas.id,
      requestId,
      recipients: [{ userId: ACC.qaLead.id, priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` }],
    });
  });

  // @spec NOTIF-WF-005
  it.each(['meets_standard', 'medium'])('creates no notification and no ledger row when the resubmitted version is %s', async (severity) => {
    await start();
    const { record } = await submitNew('high');
    await returnForRework(record.id);
    const client = await h.as('qas');
    h.advance(MINUTE_MS);
    await saveDraft(client, record.id, h.evaluation(record.id).version, { results: bandResults(severity) });

    const before = h.mark();
    const { record: resubmitted } = await act('qas', record.id, 'submit');

    expect(resubmitted.versions[1]).toMatchObject({ score: BANDS[severity].score, effectiveSeverity: severity });
    expectNothing(record.id, 'evaluation_resubmitted');
    expect(h.notificationsSince(before)).toEqual([]);
    expect(h.ledgerSince(before)).toEqual([]);
  });

  // @spec NOTIF-WF-006
  it.each(['high', 'critical'])('writes one no_recipient row for a %s resubmission when the Returning QA Lead and the QA Lead pool are inactive', async (severity) => {
    await start();
    const { record } = await submitNew(severity);
    await returnForRework(record.id);
    await reloadWithInactive(['qaLead', 'qaLead2']);

    const { record: resubmitted } = await act('qas', record.id, 'submit');
    expect(resubmitted.versions[1].effectiveSeverity).toBe(severity);

    expectNoRecipient({ evaluationId: record.id, type: 'evaluation_resubmitted', occurrenceRef: resubmitted.versions[1].id, actorUserId: ACC.qas.id });
    expect(h.notifications({ entityId: record.id, type: 'evaluation_resubmitted' })).toEqual([]);
  });
});

describe('evaluation_returned_for_rework', () => {
  // @spec NOTIF-WF-007, NOTIF-DEDUP-009
  it('sends an action item to the owner of the new qas_rework attempt, focus rework_reason, keyed by the returned HIS- entry', async () => {
    await start();
    const { record } = await submitNew('meets_standard');

    const { record: returned, requestId } = await returnForRework(record.id);

    const entry = returned.reworkHistory.at(-1);
    expect(entry).toMatchObject({ kind: 'returned', source: 'qa_lead_return', returnedByUserId: ACC.qaLead.id });
    expect(entry.id).toMatch(HIS_RE);
    const rework = h.openAttemptOf(record.id);
    expect(rework.stageType).toBe('qas_rework');
    expect(currentOwnerOf(rework)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas.id });

    expectDelivered({
      evaluationId: record.id,
      type: 'evaluation_returned_for_rework',
      occurrenceRef: entry.id,
      actorUserId: ACC.qaLead.id,
      requestId,
      recipients: [{ userId: ACC.qas.id, priority: 'action', focus: 'rework_reason', workKey: `attempt:${rework.id}` }],
    });
  });

  // @spec NOTIF-WF-007
  it('addresses the named next owner of the qas_rework attempt instead of the authoring QAS', async () => {
    await start();
    const { record } = await submitNew('meets_standard');

    const { record: returned } = await returnForRework(record.id, { nextStageOwnerUserId: ACC.qas2.id });

    const rework = h.openAttemptOf(record.id);
    expect(currentOwnerOf(rework)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
    expect(returned.assignedQasUserId).toBe(ACC.qas2.id);
    expectDelivered({
      evaluationId: record.id,
      type: 'evaluation_returned_for_rework',
      occurrenceRef: returned.reworkHistory.at(-1).id,
      actorUserId: ACC.qaLead.id,
      recipients: [{ userId: ACC.qas2.id, priority: 'action', focus: 'rework_reason', workKey: `attempt:${rework.id}` }],
    });
  });

  // @spec NOTIF-WF-007
  it('treats the type as required: the same occurrence with its owner inactive writes one no_recipient row', async () => {
    await start();
    const { record } = await submitNew('meets_standard');
    const { record: returned } = await returnForRework(record.id);
    await reloadWithInactive(['qas']);

    await replayFromLedger(record.id, 'evaluation_returned_for_rework', 'qaLead');

    expectNoRecipient({ evaluationId: record.id, type: 'evaluation_returned_for_rework', occurrenceRef: returned.reworkHistory.at(-1).id, actorUserId: ACC.qaLead.id });
    expect(h.notifications({ entityId: record.id, type: 'evaluation_returned_for_rework' })).toHaveLength(1);
  });
});

describe('evaluation_closed_not_escalated', () => {
  // @spec NOTIF-WF-008, NOTIF-DEDUP-009
  it('sends an info item to the Authoring QAS, focus summary, no work key, keyed by closure.id', async () => {
    await start();
    const { record } = await submitNew('high');

    const { record: closed, requestId } = await act('qaLead', record.id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expect(closed.status).toBe('closed');
    expect(closed.closure).toMatchObject({ kind: 'not_escalated', byUserId: ACC.qaLead.id });
    expect(closed.closure.id).toMatch(HIS_RE);
    expectDelivered({
      evaluationId: record.id,
      type: 'evaluation_closed_not_escalated',
      occurrenceRef: closed.closure.id,
      actorUserId: ACC.qaLead.id,
      requestId,
      recipients: [{ userId: ACC.qas.id, priority: 'info', focus: 'summary', workKey: null }],
    });
  });

  // @spec NOTIF-WF-008
  it('treats the type as non-required: with the Authoring QAS inactive it writes no notification and no ledger row', async () => {
    await start();
    const { record } = await submitNew('high');
    await reloadWithInactive(['qas']);

    await act('qaLead', record.id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expectNothing(record.id, 'evaluation_closed_not_escalated');
  });
});

describe('evaluation_assigned_to_operations', () => {
  // @spec NOTIF-WF-009, NOTIF-WF-010, NOTIF-WF-011, NOTIF-DEDUP-009
  it('sends the Ops assignee an action item, the Program Ops Leads and the Authoring QAS info items, all focus coaching, keyed by the decision entry', async () => {
    await start();
    const { record } = await submitNew('medium');

    const { record: assigned, requestId } = await assignToOps(record.id);

    expect(assigned.status).toBe('assigned_ops');
    expect(assigned.assignedOpsUserId).toBe(ACC.opsPersonnel.id);
    const decision = assigned.reviewDecisions.at(-1);
    expect(decision).toMatchObject({ decision: 'assigned_to_operations', assignedOpsUserId: ACC.opsPersonnel.id });
    expect(decision.id).toMatch(HIS_RE);
    const coaching = h.openAttemptOf(record.id);
    expect(coaching.stageType).toBe('ops_coaching');
    expect(currentOwnerOf(coaching)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });

    expectDelivered({
      evaluationId: record.id,
      type: 'evaluation_assigned_to_operations',
      occurrenceRef: decision.id,
      actorUserId: ACC.qaLead.id,
      requestId,
      recipients: [
        { userId: ACC.opsPersonnel.id, priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
        ...OPS_LEAD_IDS.map((userId) => ({ userId, priority: 'info', focus: 'coaching', workKey: null })),
        { userId: ACC.qas.id, priority: 'info', focus: 'coaching', workKey: null },
      ],
    });
  });

  // @spec NOTIF-WF-012
  it('treats the type as required: the same occurrence with every recipient inactive writes one no_recipient row', async () => {
    await start();
    const { record } = await submitNew('medium');
    const { record: assigned } = await assignToOps(record.id);
    await reloadWithInactive(['opsPersonnel', 'opsLead', 'multi', 'qas']);

    await replayFromLedger(record.id, 'evaluation_assigned_to_operations', 'qaLead');

    expectNoRecipient({ evaluationId: record.id, type: 'evaluation_assigned_to_operations', occurrenceRef: assigned.reviewDecisions.at(-1).id, actorUserId: ACC.qaLead.id });
    expect(h.notifications({ entityId: record.id, type: 'evaluation_assigned_to_operations' })).toHaveLength(4);
  });
});

describe('coaching_submitted', () => {
  // @spec NOTIF-WF-013, NOTIF-DEDUP-009
  it('sends one action item per Program QA Lead owning the new qa_lead_verification, focus verification, keyed by coachingResponse.id', async () => {
    await start();
    const { record } = await submitNew('medium');
    await assignToOps(record.id);

    const { record: delivered, requestId } = await submitCoaching(record.id);

    expect(delivered.status).toBe('coaching_delivered');
    expect(delivered.coachingResponse).toMatchObject({ status: 'submitted', submittedByUserId: ACC.opsPersonnel.id });
    expect(delivered.coachingResponse.id).toMatch(HIS_RE);
    const verification = h.openAttemptOf(record.id);
    expect(verification.stageType).toBe('qa_lead_verification');
    expect(currentOwnerOf(verification)).toMatchObject({ ownerKind: 'role_pool' });

    expectDelivered({
      evaluationId: record.id,
      type: 'coaching_submitted',
      occurrenceRef: delivered.coachingResponse.id,
      actorUserId: ACC.opsPersonnel.id,
      requestId,
      recipients: QA_LEAD_IDS.map((userId) => ({ userId, priority: 'action', focus: 'verification', workKey: `attempt:${verification.id}` })),
    });
  });

  // @spec NOTIF-WF-013
  it('treats the type as required: with no active QA Lead it writes one no_recipient row', async () => {
    await start();
    const { record } = await submitNew('medium');
    await assignToOps(record.id);
    await reloadWithInactive(['qaLead', 'qaLead2']);

    const { record: delivered } = await submitCoaching(record.id);

    expectNoRecipient({ evaluationId: record.id, type: 'coaching_submitted', occurrenceRef: delivered.coachingResponse.id, actorUserId: ACC.opsPersonnel.id });
    expect(h.notifications({ entityId: record.id, type: 'coaching_submitted' })).toEqual([]);
  });
});

describe('coaching_returned', () => {
  // @spec NOTIF-WF-014, NOTIF-WF-015, NOTIF-DEDUP-009
  it('sends the owner of the new ops_coaching attempt an action item and the Program Ops Leads info items, focus coaching, keyed by the returned response', async () => {
    await start();
    const delivered = await coachingDelivered();
    const returnedResponseId = delivered.coachingResponse.id;

    const { record: returned, requestId } = await returnCoaching(delivered.id);

    expect(returned.status).toBe('assigned_ops');
    const ended = returned.coachingHistory.at(-1);
    expect(ended).toMatchObject({ id: returnedResponseId, endedKind: 'returned_to_operations' });
    expect(returned.coachingResponse.id).not.toBe(returnedResponseId);
    const coaching = h.openAttemptOf(delivered.id);
    expect(coaching.stageType).toBe('ops_coaching');
    expect(currentOwnerOf(coaching)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });

    expectDelivered({
      evaluationId: delivered.id,
      type: 'coaching_returned',
      occurrenceRef: returnedResponseId,
      actorUserId: ACC.qaLead.id,
      requestId,
      recipients: [
        { userId: ACC.opsPersonnel.id, priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
        ...OPS_LEAD_IDS.map((userId) => ({ userId, priority: 'info', focus: 'coaching', workKey: null })),
      ],
    });
  });

  // @spec NOTIF-WF-014
  it('addresses the named next owner of the ops_coaching attempt and not the previous coach', async () => {
    await start();
    const delivered = await coachingDelivered();

    const { record: returned } = await returnCoaching(delivered.id, { nextStageOwnerUserId: ACC.ops2.id });

    expect(returned.assignedOpsUserId).toBe(ACC.ops2.id);
    const coaching = h.openAttemptOf(delivered.id);
    expect(currentOwnerOf(coaching)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.ops2.id });
    expectDelivered({
      evaluationId: delivered.id,
      type: 'coaching_returned',
      occurrenceRef: returned.coachingHistory.at(-1).id,
      actorUserId: ACC.qaLead.id,
      recipients: [
        { userId: ACC.ops2.id, priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
        ...OPS_LEAD_IDS.map((userId) => ({ userId, priority: 'info', focus: 'coaching', workKey: null })),
      ],
    });
  });

  // @spec NOTIF-WF-016
  it('treats the type as required: the same occurrence with every recipient inactive writes one no_recipient row', async () => {
    await start();
    const delivered = await coachingDelivered();
    const { record: returned } = await returnCoaching(delivered.id);
    await reloadWithInactive(['opsPersonnel', 'opsLead', 'multi']);

    await replayFromLedger(delivered.id, 'coaching_returned', 'qaLead');

    expectNoRecipient({ evaluationId: delivered.id, type: 'coaching_returned', occurrenceRef: returned.coachingHistory.at(-1).id, actorUserId: ACC.qaLead.id });
    expect(h.notifications({ entityId: delivered.id, type: 'coaching_returned' })).toHaveLength(3);
  });
});

describe('coaching_accepted', () => {
  // @spec NOTIF-WF-017, NOTIF-DEDUP-009
  it('sends info items, focus coaching, to the coach who delivered the accepted coaching, the Authoring QAS and the Program Ops Leads, keyed by closure.id', async () => {
    await start();
    const delivered = await coachingDelivered();

    const { record: closed, requestId } = await acceptCoaching(delivered.id);

    expect(closed.status).toBe('closed');
    expect(closed.assignedOpsUserId).toBeNull();
    expect(closed.coachingResponse.submittedByUserId).toBe(ACC.opsPersonnel.id);
    expect(closed.closure).toMatchObject({ kind: 'coaching_accepted', byUserId: ACC.qaLead.id });
    expect(closed.closure.id).toMatch(HIS_RE);

    expectDelivered({
      evaluationId: delivered.id,
      type: 'coaching_accepted',
      occurrenceRef: closed.closure.id,
      actorUserId: ACC.qaLead.id,
      requestId,
      recipients: [ACC.opsPersonnel.id, ACC.qas.id, ...OPS_LEAD_IDS].map((userId) => ({ userId, priority: 'info', focus: 'coaching', workKey: null })),
    });
  });

  // @spec NOTIF-WF-017
  it('treats the type as non-required: with every recipient inactive it writes no notification and no ledger row', async () => {
    await start();
    const delivered = await coachingDelivered();
    await reloadWithInactive(['opsPersonnel', 'qas', 'opsLead', 'multi']);

    await acceptCoaching(delivered.id);

    expectNothing(delivered.id, 'coaching_accepted');
  });

  // @spec NOTIF-WF-018, NOTIF-DEDUP-009
  it('processes one coaching_accepted occurrence per evaluation of a bulk accept', async () => {
    await start();
    const first = await coachingDelivered('medium');
    const second = await coachingDelivered('high');
    h.advance(MINUTE_MS);
    const requestId = requestIdFor('bulk-accept');

    const res = await (await h.as('qaLead')).bulk(
      'evaluations',
      'bulkAcceptCoaching',
      { items: [first, second].map((e) => ({ id: e.id, baseVersion: h.evaluation(e.id).version })), comment: TEXTS.acceptComment },
      { headers: { 'X-Request-Id': requestId } },
    );

    expect(res.status, res.text).toBe(200);
    expect(res.body.data.results.map((r) => [r.id, r.outcome])).toEqual([
      [first.id, 'applied'],
      [second.id, 'applied'],
    ]);
    const closures = [first, second].map((e) => h.evaluation(e.id).closure);
    expect(closures.map((c) => c.kind)).toEqual(['coaching_accepted', 'coaching_accepted']);
    expect(closures[0].id).not.toBe(closures[1].id);

    for (const [index, evaluation] of [first, second].entries()) {
      expectDelivered({
        evaluationId: evaluation.id,
        type: 'coaching_accepted',
        occurrenceRef: closures[index].id,
        actorUserId: ACC.qaLead.id,
        requestId,
        recipients: [ACC.opsPersonnel.id, ACC.qas.id, ...OPS_LEAD_IDS].map((userId) => ({ userId, priority: 'info', focus: 'coaching', workKey: null })),
      });
    }
    const acceptedRows = h.ledger({ type: 'coaching_accepted' });
    expect(acceptedRows).toHaveLength(8);
    expect(new Set(acceptedRows.map((r) => r.occurrenceRef))).toEqual(new Set(closures.map((c) => c.id)));
  });
});

describe('actions that notify nobody', () => {
  // @spec NOTIF-WF-028
  it('creates no notification and no ledger row for create and save draft', async () => {
    await start();
    const client = await h.as('qas');
    const before = h.mark();

    h.advance(MINUTE_MS);
    const draft = await createDraft(client, fullContent(prepared.fixture, { mrn: nextMrn(), results: { L1: rated(4) } }));
    h.advance(MINUTE_MS);
    const saved = await saveDraft(client, draft.id, draft.version, { results: bandResults('high') });

    expect(saved.status).toBe('draft');
    expect(h.openAttemptOf(draft.id).stageType).toBe('qas_submission');
    expect(h.notificationsSince(before)).toEqual([]);
    expect(h.ledgerSince(before)).toEqual([]);
  });

  // @spec NOTIF-WF-028
  it('creates no notification and no ledger row for a coaching draft save', async () => {
    await start();
    const { record } = await submitNew('medium');
    await assignToOps(record.id);
    const before = h.mark();
    const notificationsBefore = h.notifications({ entityId: record.id });

    const { record: saved } = await act('opsPersonnel', record.id, 'saveCoachingDraft', { notes: COACHING_FIELDS.notes });

    expect(saved.coachingResponse).toMatchObject({ status: 'draft', notes: COACHING_FIELDS.notes });
    expect(h.notificationsSince(before)).toEqual([]);
    expect(h.ledgerSince(before)).toEqual([]);
    expect(h.notifications({ entityId: record.id })).toEqual(notificationsBefore);
  });
});
