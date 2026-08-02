// @vitest-environment node
//
// API tests for the Administrator and correction rows of the evaluation
// workflow notification matrix driven by real EVAL actions (sub-slice 2g,
// area A5): Administrator reopening to `returned` and to `submitted`, the
// reopening that withdraws an Ops coaching stage, encounter and Care
// Navigator corrections, and draft deletion and restore.
//
// Expected behavior comes from
// docs/intent/notifications/notifications-design.md (Notification Matrix,
// Evaluation workflow and the paragraphs after it; Recipient rules; Work
// Items: `withdrawn`; Notification Type Catalog and Deduplication Keys) and
// its specs NOTIF-WF-019, 020, 022 to 027, 029, NOTIF-DEDUP-009, 010 and 011,
// and from docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Transition table; Corrections and Administrator Reopening; Soft Delete and
// Restore; Interfaces, Provides to NOTIF):
//   - a reopening is keyed by its administrativeReopenings entry, a
//     correction by its correction history entry (both `HIS-`), a draft
//     deletion by `deleted@<deleted.atIso>` and a restore by
//     `restore@<deleted.atIso>` of the deletion it reversed;
//   - a reopening notifies the destination owner as `action`, focus
//     `reopening`, keyed by the attempt it opened, at every severity;
//   - a reopening that withdraws `ops_coaching` sends the coach nothing and
//     closes the coach's open item on that attempt as `withdrawn` in the
//     reopening's own commit;
//   - corrections tell the Authoring QAS (`info`, focus `timeline`), and a
//     Care Navigator correction also tells the Ops assignee while
//     `assignedOpsUserId` is set;
//   - deletion and restore tell the Assigned QAS (`info`, focus `summary`)
//     unless that QAS performed the action.
//
// Server: startNotifServer of notif-eval-server.js (data, real IAM, MDATA,
// SLA, EVAL, RECUR and NOTIF). HAVEN has the rubrics L1 50, L2 30, L3 20 and
// the default classification bands (DEFAULT_BANDS); ratings choose the band
// with no flag selected (meets_standard 5, 5, 4 = 96.0; medium 4, 4, 4 =
// 80.0; high 4, 3, 3 = 70.0). Program QA Leads of HAVEN: qaLead and qaLead2.
//
// A reopening to `returned` always opens `qas_rework` for an eligible QAS
// (EVAL rejects an ineligible default owner), so its no_recipient case is
// checked by replaying the request EVAL sent (requestFromLedger) after a
// store edit deactivates that QAS; the reopening to `submitted` empties the
// QA Lead pool before the real action.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createDraft, currentOwnerOf, DEFAULT_BANDS, deleteDraft, fullContent, postAction, rated } from '../../helpers/server/eval-scenarios.js';
import {
  COACHING_FIELDS,
  editUser,
  expectOk,
  MINUTE_MS,
  NOTIF_EVAL_ACCOUNTS,
  prepareNotifEvalStore,
  reloadNotifServer,
  requestFromLedger,
  startNotifServer,
  TEXTS,
} from '../../helpers/server/notif-eval-server.js';
import { dedupKey } from '../../helpers/server/notif-fixtures.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = NOTIF_EVAL_ACCOUNTS;
const QA_LEAD_IDS = [ACC.qaLead.id, ACC.qaLead2.id];

const HIS_RE = /^HIS-[0-9A-HJKMNP-TV-Z]{26}$/;

/** Ratings per band and the score they give under HAVEN's weights 50, 30, 20. */
const BANDS = Object.freeze({
  meets_standard: Object.freeze({ ratings: [5, 5, 4], score: 96 }),
  medium: Object.freeze({ ratings: [4, 4, 4], score: 80 }),
  high: Object.freeze({ ratings: [4, 3, 3], score: 70 }),
});

function bandResults(severity) {
  const [l1, l2, l3] = BANDS[severity].ratings;
  return {
    L1: rated(l1, `Rated ${l1}: identity verification followed the script.`),
    L2: rated(l2, `Rated ${l2}: the main need was confirmed with the caller.`),
    L3: rated(l3, `Rated ${l3}: next steps were summarized at the close.`),
  };
}

function bandOf(score) {
  return DEFAULT_BANDS.find((band) => score >= band.minScore).key;
}

/** A corrected encounter time, inside the save-time bounds of the HAVEN calendar. */
const CORRECTED_ENCOUNTER_LOCAL = '2026-10-02T10:15';

let mrnSeq = 0;
function nextMrn() {
  mrnSeq += 1;
  return `TEST-MRN-A5A-${String(mrnSeq).padStart(4, '0')}`;
}

let requestSeq = 0;
function requestIdFor(label) {
  requestSeq += 1;
  return `notif-a5-admin-${label}-${requestSeq}`;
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

async function reloadWithInactive(keys) {
  h = await reloadNotifServer(h, {
    edit: (document, { atIso }) => {
      for (const key of keys) editUser(document, ACC[key].id, { status: 'inactive' }, { atIso });
    },
  });
  return h;
}

function draftContent(severity = 'meets_standard') {
  return fullContent(prepared.fixture, { mrn: nextMrn(), results: bandResults(severity) });
}

/** A HAVEN draft created by `qasKey` (its qas_submission attempt opens); resolves to the committed record. */
async function newDraft(qasKey = 'qas') {
  h.advance(MINUTE_MS);
  const draft = await createDraft(await h.as(qasKey), draftContent());
  expect(h.openAttemptOf(draft.id).stageType).toBe('qas_submission');
  return h.evaluation(draft.id);
}

/** A draft in the given band, submitted by the QAS; resolves to the committed record. */
async function submitNew(severity) {
  const client = await h.as('qas');
  h.advance(MINUTE_MS);
  const draft = await createDraft(client, draftContent(severity));
  const configRevision = await h.configRevision('HAVEN', 'qas');
  h.advance(MINUTE_MS);
  expectOk(await postAction(client, draft.id, 'submit', { baseVersion: draft.version, configRevision }), `Submitting a ${severity} draft`);
  const record = h.evaluation(draft.id);
  expect(record.score).toBe(BANDS[severity].score);
  expect(bandOf(record.score)).toBe(severity);
  expect(record.effectiveSeverity).toBe(severity);
  return record;
}

/** Runs one evaluation action one minute later under a fresh request ID; resolves to `{ record, requestId, res }`. */
async function act(key, id, name, inputs = {}) {
  h.advance(MINUTE_MS);
  const requestId = requestIdFor(name);
  const res = await h.act(key, id, name, inputs, { headers: { 'X-Request-Id': requestId } });
  expectOk(res, `${name} on ${id} as ${key}`);
  return { record: h.evaluation(id), requestId, res };
}

async function closedNotEscalated(severity = 'meets_standard') {
  const record = await submitNew(severity);
  await act('qaLead', record.id, 'closeNotEscalated', { comment: TEXTS.closeComment });
  return h.evaluation(record.id);
}

async function assignedOps(severity = 'meets_standard') {
  const record = await submitNew(severity);
  await act('qaLead', record.id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions });
  return h.evaluation(record.id);
}

async function closedOnAcceptedCoaching() {
  const record = await assignedOps('medium');
  await act('opsPersonnel', record.id, 'submitCoaching', structuredClone(COACHING_FIELDS));
  await act('qaLead', record.id, 'acceptCoaching', { comment: TEXTS.acceptComment });
  return h.evaluation(record.id);
}

function reopen(id, destination, extra = {}) {
  return act('admin', id, 'adminReopen', { destination, reason: TEXTS.reopenReason, ...extra });
}

/**
 * Asserts the notifications and ledger rows of one type on one evaluation:
 * exactly the given recipients with their priority, focus and work key, and
 * one delivered ledger row per recipient carrying the occurrence.
 */
function expectDelivered({ evaluationId, type, occurrenceRef, actorUserId, requestId, recipients }) {
  const notes = h.notifications({ entityId: evaluationId, type }).filter((n) => n.deduplicationKey.startsWith(`${type}|${evaluationId}|${occurrenceRef}|`));
  expect(notes.map((n) => n.recipientUserId).sort()).toEqual(recipients.map((r) => r.userId).sort());
  const rows = h.ledger({ entityId: evaluationId, type }).filter((r) => r.occurrenceRef === occurrenceRef);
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
    expect(rows.find((r) => r.recipientUserId === expected.userId)).toMatchObject({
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
  expect(rows[0].reason).toBe('no_eligible_recipient');
}

function expectNothing(evaluationId, type) {
  expect(h.notifications({ entityId: evaluationId, type })).toEqual([]);
  expect(h.ledger({ entityId: evaluationId, type })).toEqual([]);
}

describe('evaluation_reopened', () => {
  // @spec NOTIF-WF-019, NOTIF-DEDUP-009
  it('sends the owner of the new qas_rework attempt an action item, focus reopening, keyed by the reopening entry, on a reopen to returned', async () => {
    await start();
    const closed = await closedNotEscalated('meets_standard');

    const { record: reopened, requestId } = await reopen(closed.id, 'qas_rework');

    expect(reopened.status).toBe('returned');
    const entry = reopened.administrativeReopenings.at(-1);
    expect(entry).toMatchObject({ destination: 'qas_rework', actorUserId: ACC.admin.id });
    expect(entry.id).toMatch(HIS_RE);
    const rework = h.openAttemptOf(closed.id);
    expect(rework.stageType).toBe('qas_rework');
    expect(entry.openedAttemptId).toBe(rework.id);
    expect(currentOwnerOf(rework)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas.id });

    expectDelivered({
      evaluationId: closed.id,
      type: 'evaluation_reopened',
      occurrenceRef: entry.id,
      actorUserId: ACC.admin.id,
      requestId,
      recipients: [{ userId: ACC.qas.id, priority: 'action', focus: 'reopening', workKey: `attempt:${rework.id}` }],
    });
  });

  // @spec NOTIF-WF-019
  it('addresses the named next owner of the qas_rework attempt on a reopen to returned', async () => {
    await start();
    const closed = await closedNotEscalated('meets_standard');

    const { record: reopened } = await reopen(closed.id, 'qas_rework', { nextStageOwnerUserId: ACC.qas2.id });

    expect(reopened.assignedQasUserId).toBe(ACC.qas2.id);
    const rework = h.openAttemptOf(closed.id);
    expect(currentOwnerOf(rework)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
    expectDelivered({
      evaluationId: closed.id,
      type: 'evaluation_reopened',
      occurrenceRef: reopened.administrativeReopenings.at(-1).id,
      actorUserId: ACC.admin.id,
      recipients: [{ userId: ACC.qas2.id, priority: 'action', focus: 'reopening', workKey: `attempt:${rework.id}` }],
    });
  });

  // @spec NOTIF-WF-020, NOTIF-DEDUP-009
  it.each(['meets_standard', 'medium'])('sends one action item per Program QA Lead, focus reopening, on a reopen to submitted of a %s evaluation', async (severity) => {
    await start();
    const closed = await closedNotEscalated(severity);

    const { record: reopened, requestId } = await reopen(closed.id, 'qa_lead_review');

    expect(reopened.status).toBe('submitted');
    expect(reopened.effectiveSeverity).toBe(severity);
    const entry = reopened.administrativeReopenings.at(-1);
    expect(entry).toMatchObject({ destination: 'qa_lead_review' });
    const review = h.openAttemptOf(closed.id);
    expect(review.stageType).toBe('qa_lead_review');
    expect(currentOwnerOf(review)).toMatchObject({ ownerKind: 'role_pool' });

    expectDelivered({
      evaluationId: closed.id,
      type: 'evaluation_reopened',
      occurrenceRef: entry.id,
      actorUserId: ACC.admin.id,
      requestId,
      recipients: QA_LEAD_IDS.map((userId) => ({ userId, priority: 'action', focus: 'reopening', workKey: `attempt:${review.id}` })),
    });
  });

  // @spec NOTIF-WF-022
  it('writes one no_recipient row for a reopen to submitted when the program has no active QA Lead', async () => {
    await start();
    const closed = await closedNotEscalated('meets_standard');
    await reloadWithInactive(['qaLead', 'qaLead2']);

    const { record: reopened } = await reopen(closed.id, 'qa_lead_review');

    expectNoRecipient({ evaluationId: closed.id, type: 'evaluation_reopened', occurrenceRef: reopened.administrativeReopenings.at(-1).id, actorUserId: ACC.admin.id });
    expect(h.notifications({ entityId: closed.id, type: 'evaluation_reopened' })).toEqual([]);
  });

  // @spec NOTIF-WF-022
  it('treats a reopen to returned as required too: the same occurrence with its owner inactive writes one no_recipient row', async () => {
    await start();
    const closed = await closedNotEscalated('meets_standard');
    const { record: reopened } = await reopen(closed.id, 'qas_rework');
    await reloadWithInactive(['qas']);

    const delivered = h.ledger({ entityId: closed.id, type: 'evaluation_reopened' }).find((r) => r.outcome === 'delivered');
    await h.replayNotify(requestFromLedger(delivered, { destination: 'qas_rework' }), { actorKey: 'admin' });

    expectNoRecipient({ evaluationId: closed.id, type: 'evaluation_reopened', occurrenceRef: reopened.administrativeReopenings.at(-1).id, actorUserId: ACC.admin.id });
    expect(h.notifications({ entityId: closed.id, type: 'evaluation_reopened' })).toHaveLength(1);
  });

  // @spec NOTIF-WF-029, NOTIF-WORK-010
  it.each(['qa_lead_review', 'qas_rework'])('sends the withdrawn coach nothing and closes their coaching item as withdrawn in the same commit on a reopen to %s', async (destination) => {
    await start();
    const assigned = await assignedOps('meets_standard');
    const coaching = h.openAttemptOf(assigned.id);
    expect(coaching.stageType).toBe('ops_coaching');
    const coachItems = h.notifications({ entityId: assigned.id }).filter((n) => n.recipientUserId === ACC.opsPersonnel.id);
    expect(coachItems).toHaveLength(1);
    const coachItem = coachItems[0];
    expect(coachItem).toMatchObject({ type: 'evaluation_assigned_to_operations', priority: 'action', workKey: `attempt:${coaching.id}`, workClosedAtIso: null, version: 1 });

    const commits = [];
    const stop = h.repo.onCommit((commit) => {
      commits.push({ storeRev: commit.storeRev, changes: commit.changes.map(({ collection, id }) => ({ collection, id })) });
    });
    const before = h.mark();
    const { record: reopened, res } = await reopen(assigned.id, destination);
    stop();
    const reopenedAtIso = h.clock.nowIso();

    expect(reopened.assignedOpsUserId).toBeNull();
    expect(reopened.administrativeReopenings.at(-1)).toMatchObject({ destination, withdrawnOpsUserId: ACC.opsPersonnel.id, withdrawnAttemptId: coaching.id });
    expect(reopened.slaAttempts.find((a) => a.id === coaching.id).closedAtIso).toBe(reopenedAtIso);

    const created = h.notificationsSince(before);
    expect(created.length).toBeGreaterThan(0);
    expect(created.every((n) => n.type === 'evaluation_reopened')).toBe(true);
    expect(created.filter((n) => n.recipientUserId === ACC.opsPersonnel.id)).toEqual([]);
    const expectedRecipients = destination === 'qa_lead_review' ? [...QA_LEAD_IDS].sort() : [ACC.qas.id];
    expect(created.map((n) => n.recipientUserId).sort()).toEqual(expectedRecipients);
    expect(h.ledgerSince(before).filter((r) => r.recipientUserId === ACC.opsPersonnel.id)).toEqual([]);

    expect(h.notifications({ entityId: assigned.id }).filter((n) => n.recipientUserId === ACC.opsPersonnel.id)).toHaveLength(1);
    const closedItem = h.notifications({ entityId: assigned.id }).find((n) => n.id === coachItem.id);
    expect(closedItem).toMatchObject({
      id: coachItem.id,
      version: 2,
      workClosedReason: 'withdrawn',
      workClosedAtIso: reopenedAtIso,
      readAtIso: null,
      deduplicationKey: coachItem.deduplicationKey,
    });

    const reopenCommit = commits.find((c) => c.storeRev === res.body.meta.storeRev);
    expect(reopenCommit).toBeDefined();
    expect(reopenCommit.changes).toEqual(
      expect.arrayContaining([
        { collection: 'evaluations', id: assigned.id },
        { collection: 'notifications', id: coachItem.id },
      ]),
    );
  });
});

describe('corrections', () => {
  // @spec NOTIF-WF-023, NOTIF-DEDUP-009
  it('sends the Authoring QAS an info item, focus timeline, keyed by the encounter correction entry', async () => {
    await start();
    const submitted = await submitNew('meets_standard');

    const { record: corrected, requestId } = await act('qaLead', submitted.id, 'correctEncounter', {
      encounterLocal: CORRECTED_ENCOUNTER_LOCAL,
      reason: TEXTS.correctionReason,
    });

    expect(corrected.content.encounterLocal).toBe(CORRECTED_ENCOUNTER_LOCAL);
    const entry = corrected.encounterCorrectionHistory.at(-1);
    expect(entry).toMatchObject({ correctedLocal: CORRECTED_ENCOUNTER_LOCAL, actorUserId: ACC.qaLead.id, workflowContext: 'correction' });
    expect(entry.id).toMatch(HIS_RE);
    expectDelivered({
      evaluationId: submitted.id,
      type: 'evaluation_encounter_corrected',
      occurrenceRef: entry.id,
      actorUserId: ACC.qaLead.id,
      requestId,
      recipients: [{ userId: ACC.qas.id, priority: 'info', focus: 'timeline', workKey: null }],
    });
  });

  // @spec NOTIF-WF-023
  it('tells only the Authoring QAS of an encounter correction while the evaluation is assigned to Operations', async () => {
    await start();
    const assigned = await assignedOps('meets_standard');

    const { record: corrected } = await act('admin', assigned.id, 'correctEncounter', { encounterLocal: CORRECTED_ENCOUNTER_LOCAL, reason: TEXTS.correctionReason });

    expect(corrected.assignedOpsUserId).toBe(ACC.opsPersonnel.id);
    expectDelivered({
      evaluationId: assigned.id,
      type: 'evaluation_encounter_corrected',
      occurrenceRef: corrected.encounterCorrectionHistory.at(-1).id,
      actorUserId: ACC.admin.id,
      recipients: [{ userId: ACC.qas.id, priority: 'info', focus: 'timeline', workKey: null }],
    });
  });

  // @spec NOTIF-WF-024, NOTIF-DEDUP-009
  it('sends the Authoring QAS an info item, focus timeline, keyed by the Care Navigator correction entry, while no Ops assignee is set', async () => {
    await start();
    const submitted = await submitNew('meets_standard');
    expect(submitted.assignedOpsUserId).toBeNull();

    const { record: corrected, requestId } = await act('admin', submitted.id, 'correctCareNavigator', {
      careNavigatorId: prepared.fixture.careNavigators.blake.id,
      reason: TEXTS.correctionReason,
    });

    const entry = corrected.careNavigatorCorrectionHistory.at(-1);
    expect(entry).toMatchObject({
      fromCareNavigatorId: prepared.fixture.careNavigators.avery.id,
      toCareNavigatorId: prepared.fixture.careNavigators.blake.id,
      actorUserId: ACC.admin.id,
    });
    expect(entry.id).toMatch(HIS_RE);
    expectDelivered({
      evaluationId: submitted.id,
      type: 'evaluation_care_navigator_corrected',
      occurrenceRef: entry.id,
      actorUserId: ACC.admin.id,
      requestId,
      recipients: [{ userId: ACC.qas.id, priority: 'info', focus: 'timeline', workKey: null }],
    });
  });

  // @spec NOTIF-WF-023
  it('writes no no_recipient row for an encounter correction whose Authoring QAS is inactive, as a non-required type', async () => {
    await start();
    const submitted = await submitNew('meets_standard');
    await reloadWithInactive(['qas']);

    const { record: corrected } = await act('admin', submitted.id, 'correctEncounter', { encounterLocal: CORRECTED_ENCOUNTER_LOCAL, reason: TEXTS.correctionReason });

    expect(corrected.encounterCorrectionHistory.at(-1)).toMatchObject({ correctedLocal: CORRECTED_ENCOUNTER_LOCAL, actorUserId: ACC.admin.id });
    expectNothing(submitted.id, 'evaluation_encounter_corrected');
  });

  // @spec NOTIF-WF-024
  it('writes no no_recipient row for a Care Navigator correction with no Ops assignee and an inactive Authoring QAS, as a non-required type', async () => {
    await start();
    const submitted = await submitNew('meets_standard');
    expect(submitted.assignedOpsUserId).toBeNull();
    await reloadWithInactive(['qas']);

    const { record: corrected } = await act('admin', submitted.id, 'correctCareNavigator', {
      careNavigatorId: prepared.fixture.careNavigators.blake.id,
      reason: TEXTS.correctionReason,
    });

    expect(corrected.careNavigatorCorrectionHistory.at(-1)).toMatchObject({ toCareNavigatorId: prepared.fixture.careNavigators.blake.id, actorUserId: ACC.admin.id });
    expectNothing(submitted.id, 'evaluation_care_navigator_corrected');
  });

  // @spec NOTIF-WF-025
  it('also tells the Ops assignee of a Care Navigator correction while assignedOpsUserId is set', async () => {
    await start();
    const assigned = await assignedOps('meets_standard');

    const { record: corrected } = await act('admin', assigned.id, 'correctCareNavigator', {
      careNavigatorId: prepared.fixture.careNavigators.blake.id,
      reason: TEXTS.correctionReason,
    });

    expect(corrected.assignedOpsUserId).toBe(ACC.opsPersonnel.id);
    expectDelivered({
      evaluationId: assigned.id,
      type: 'evaluation_care_navigator_corrected',
      occurrenceRef: corrected.careNavigatorCorrectionHistory.at(-1).id,
      actorUserId: ACC.admin.id,
      recipients: [
        { userId: ACC.qas.id, priority: 'info', focus: 'timeline', workKey: null },
        { userId: ACC.opsPersonnel.id, priority: 'info', focus: 'timeline', workKey: null },
      ],
    });
  });

  // @spec NOTIF-WF-025
  it('does not tell the accepted coach of a Care Navigator correction once acceptance cleared assignedOpsUserId', async () => {
    await start();
    const closed = await closedOnAcceptedCoaching();
    expect(closed.assignedOpsUserId).toBeNull();
    expect(closed.coachingResponse.submittedByUserId).toBe(ACC.opsPersonnel.id);

    const { record: corrected } = await act('qaLead', closed.id, 'correctCareNavigator', {
      careNavigatorId: prepared.fixture.careNavigators.blake.id,
      reason: TEXTS.correctionReason,
    });

    expectDelivered({
      evaluationId: closed.id,
      type: 'evaluation_care_navigator_corrected',
      occurrenceRef: corrected.careNavigatorCorrectionHistory.at(-1).id,
      actorUserId: ACC.qaLead.id,
      recipients: [{ userId: ACC.qas.id, priority: 'info', focus: 'timeline', workKey: null }],
    });
  });
});

describe('evaluation_draft_deleted', () => {
  // @spec NOTIF-WF-026, NOTIF-DEDUP-010
  it('sends the Assigned QAS an info item, focus summary, keyed deleted@<deleted.atIso>, when an Administrator deletes the draft', async () => {
    await start();
    const draft = await newDraft();
    h.advance(MINUTE_MS);

    const deleted = await deleteDraft(await h.as('admin'), draft.id, draft.version, { reason: TEXTS.deleteReason });

    const stored = h.evaluation(draft.id);
    expect(stored.deleted).toMatchObject({ atIso: h.clock.nowIso(), byUserId: ACC.admin.id });
    expect(deleted.id).toBe(draft.id);
    expectDelivered({
      evaluationId: draft.id,
      type: 'evaluation_draft_deleted',
      occurrenceRef: `deleted@${stored.deleted.atIso}`,
      actorUserId: ACC.admin.id,
      recipients: [{ userId: ACC.qas.id, priority: 'info', focus: 'summary', workKey: null }],
    });
  });

  // @spec NOTIF-WF-026
  it('creates no notification and no ledger row when the Assigned QAS deletes their own draft', async () => {
    await start();
    const draft = await newDraft();
    const before = h.mark();
    h.advance(MINUTE_MS);

    await deleteDraft(await h.as('qas'), draft.id, draft.version);

    expect(h.evaluation(draft.id).deleted).toMatchObject({ byUserId: ACC.qas.id });
    expectNothing(draft.id, 'evaluation_draft_deleted');
    expect(h.notificationsSince(before)).toEqual([]);
    expect(h.ledgerSince(before)).toEqual([]);
  });

  // @spec NOTIF-WF-026
  it('writes no no_recipient row when an Administrator deletes the draft of an inactive Assigned QAS, as a non-required type', async () => {
    await start();
    const draft = await newDraft();
    await reloadWithInactive(['qas']);
    h.advance(MINUTE_MS);

    await deleteDraft(await h.as('admin'), draft.id, h.evaluation(draft.id).version, { reason: TEXTS.deleteReason });

    expect(h.evaluation(draft.id).deleted).toMatchObject({ byUserId: ACC.admin.id });
    expectNothing(draft.id, 'evaluation_draft_deleted');
  });

  // @spec NOTIF-DEDUP-010, NOTIF-DEDUP-011
  it('keys each deletion by its own deleted.atIso, so a second deletion after a restore notifies again', async () => {
    await start();
    const draft = await newDraft();
    const admin = await h.as('admin');

    h.advance(MINUTE_MS);
    await deleteDraft(admin, draft.id, h.evaluation(draft.id).version, { reason: TEXTS.deleteReason });
    const firstAtIso = h.evaluation(draft.id).deleted.atIso;
    await act('admin', draft.id, 'restoreDraft');
    h.advance(MINUTE_MS);
    await deleteDraft(admin, draft.id, h.evaluation(draft.id).version, { reason: TEXTS.deleteReason });
    const secondAtIso = h.evaluation(draft.id).deleted.atIso;

    expect(secondAtIso).not.toBe(firstAtIso);
    const deletions = h.notifications({ entityId: draft.id, type: 'evaluation_draft_deleted' });
    expect(deletions.map((n) => n.deduplicationKey).sort()).toEqual(
      [
        dedupKey({ type: 'evaluation_draft_deleted', entityId: draft.id, occurrenceRef: `deleted@${firstAtIso}`, recipientUserId: ACC.qas.id }),
        dedupKey({ type: 'evaluation_draft_deleted', entityId: draft.id, occurrenceRef: `deleted@${secondAtIso}`, recipientUserId: ACC.qas.id }),
      ].sort(),
    );
    expect(h.ledger({ entityId: draft.id, type: 'evaluation_restored' }).map((r) => r.occurrenceRef)).toEqual([`restore@${firstAtIso}`]);
  });
});

describe('evaluation_restored', () => {
  // @spec NOTIF-WF-027, NOTIF-DEDUP-011
  it('sends the Assigned QAS an info item, focus summary, keyed restore@<deleted.atIso> of the reversed deletion, when an Administrator restores the draft', async () => {
    await start();
    const draft = await newDraft();
    h.advance(MINUTE_MS);
    await deleteDraft(await h.as('admin'), draft.id, draft.version, { reason: TEXTS.deleteReason });
    const deletedAtIso = h.evaluation(draft.id).deleted.atIso;

    const { record: restored, requestId } = await act('admin', draft.id, 'restoreDraft');

    expect(restored.deleted).toBeNull();
    expect(h.clock.nowIso()).not.toBe(deletedAtIso);
    expectDelivered({
      evaluationId: draft.id,
      type: 'evaluation_restored',
      occurrenceRef: `restore@${deletedAtIso}`,
      actorUserId: ACC.admin.id,
      requestId,
      recipients: [{ userId: ACC.qas.id, priority: 'info', focus: 'summary', workKey: null }],
    });
  });

  // @spec NOTIF-WF-027
  it('addresses the QAS an Administrator names on the restore, who becomes assignedQasUserId', async () => {
    await start();
    const draft = await newDraft();
    h.advance(MINUTE_MS);
    await deleteDraft(await h.as('admin'), draft.id, draft.version, { reason: TEXTS.deleteReason });
    const deletedAtIso = h.evaluation(draft.id).deleted.atIso;

    const { record: restored } = await act('admin', draft.id, 'restoreDraft', { nextStageOwnerUserId: ACC.qas2.id });

    expect(restored.assignedQasUserId).toBe(ACC.qas2.id);
    expectDelivered({
      evaluationId: draft.id,
      type: 'evaluation_restored',
      occurrenceRef: `restore@${deletedAtIso}`,
      actorUserId: ACC.admin.id,
      recipients: [{ userId: ACC.qas2.id, priority: 'info', focus: 'summary', workKey: null }],
    });
  });

  // @spec NOTIF-WF-027
  it('writes no no_recipient row for a restore whose Assigned QAS is inactive, as a non-required type', async () => {
    await start();
    const draft = await newDraft();
    h.advance(MINUTE_MS);
    await deleteDraft(await h.as('admin'), draft.id, draft.version, { reason: TEXTS.deleteReason });
    await act('admin', draft.id, 'restoreDraft');
    const rows = h.ledger({ entityId: draft.id, type: 'evaluation_restored' });
    expect(rows.map((r) => [r.outcome, r.recipientUserId])).toEqual([['delivered', ACC.qas.id]]);

    // A real restore needs an eligible owner, so the empty set comes from replaying the same occurrence.
    await reloadWithInactive(['qas']);
    await h.replayNotify(requestFromLedger(rows[0]), { actorKey: 'admin' });

    expect(h.ledger({ entityId: draft.id, type: 'evaluation_restored' })).toEqual(rows);
    expect(h.notifications({ entityId: draft.id, type: 'evaluation_restored' })).toHaveLength(1);
  });

  // @spec NOTIF-WF-027
  it('creates no notification and no ledger row when the Assigned QAS restores the draft', async () => {
    await start();
    const draft = await newDraft();
    h.advance(MINUTE_MS);
    await deleteDraft(await h.as('admin'), draft.id, draft.version, { reason: TEXTS.deleteReason });
    const before = h.mark();

    const { record: restored } = await act('qas', draft.id, 'restoreDraft');

    expect(restored.deleted).toBeNull();
    expectNothing(draft.id, 'evaluation_restored');
    expect(h.notificationsSince(before)).toEqual([]);
    expect(h.ledgerSince(before)).toEqual([]);
  });
});
