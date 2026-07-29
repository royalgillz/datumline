// API tests for NOTIF recipient resolution: the recipient rules of the
// notification matrix and rule precedence (sub-slice 2g, area A3).
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Processing contract steps 3 and 4, Notification Matrix: recipient rules
// and the Evaluation workflow and SLA rows) and its EARS specs
// NOTIF-RULE-001 to 017 and NOTIF-RESOLVE-002, 003, 004 and 014.
//
// Every scenario is driven by real evaluation actions on a server that
// assembles the real IAM, MDATA, SLA, EVAL, RECUR and NOTIF components
// (notif-eval-server.js). Accounts: qas and qas2 (HAVEN QAS), qaLead and
// qaLead2 (HAVEN QA Leads), qaLeadOther (OTHER only), qaLeadInactive
// (inactive), opsPersonnel and ops2 (HAVEN Operational Personnel), opsLead
// and multi (Ops Leads holding HAVEN), opsLeadOther (OTHER only), admin and
// admin2 (Administrators), adminInactive (inactive).
//
// Two states no real slice-2 action reaches are set up by replaying the
// request EVAL sent (read back from its ledger row) after a store edit:
// a Review owner whose current ownership entry names one user when the
// notification is requested (NOTIF-RULE-006), and an Ops assignee who also
// holds `ops_lead` (NOTIF-RESOLVE-002, 003).
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  accountKeyOf,
  assignToOps,
  createDraft,
  currentOwnerOf,
  dropNotificationsOf,
  editUser,
  NOTIF_EVAL_ACCOUNTS as ACC,
  prepareNotifEvalStore,
  reloadNotifServer,
  requestFromLedger,
  returnForRework,
  startNotifServer,
  submitCoaching,
  submitHigh,
  TEXTS,
} from '../../helpers/server/notif-eval-server.js';

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareNotifEvalStore();
});

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

async function start() {
  h = await startNotifServer({ document: prepared.document });
  return h;
}

async function reload(edit) {
  h = await reloadNotifServer(h, { edit });
  return h;
}

/** A comparable view of a notification: recipient key, priority, focus, work key. */
function view(n) {
  return { to: accountKeyOf(n.recipientUserId), priority: n.priority, focus: n.link.focus, workKey: n.workKey };
}

/** Notification views sorted by recipient key (code-unit order). */
function views(list) {
  return list.map(view).sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
}

describe('Review owner (pool) and Program QA Leads', () => {
  // @spec NOTIF-RULE-007, NOTIF-RULE-012
  it('sends a High first submission to every active QA Lead holding HAVEN, never to an inactive QA Lead or one of OTHER', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    const review = h.openAttemptOf(id);
    expect(review.stageType).toBe('qa_lead_review');
    expect(currentOwnerOf(review)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null });

    expect(views(h.notifications({ entityId: id, type: 'evaluation_submitted' }))).toEqual([
      { to: 'qaLead', priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` },
      { to: 'qaLead2', priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` },
    ]);
  });

  // @spec NOTIF-RULE-006
  it('resolves the Review owner to the named QA Lead only while the open review attempt is owned by that user', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    const review = h.openAttemptOf(id);
    const [delivered] = h.ledger({ entityId: id, type: 'evaluation_submitted' });
    expect(delivered.outcome).toBe('delivered');

    await h.step('admin', id, 'reassignSlaOwner', {
      attemptId: review.id,
      newOwner: { ownerKind: 'user', ownerUserId: ACC.qaLead2.id },
      reason: TEXTS.reassignReason,
    });
    expect(currentOwnerOf(h.openAttemptOf(id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead2.id });

    // Replay the submission request EVAL sent, with its earlier deliveries removed.
    await reload((document) => dropNotificationsOf(document, { entityId: id, type: 'evaluation_submitted' }));
    await h.replayNotify(requestFromLedger(delivered), { actorKey: 'qas' });

    expect(views(h.notifications({ entityId: id, type: 'evaluation_submitted' }))).toEqual([
      { to: 'qaLead2', priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` },
    ]);
  });
});

describe('Returning QA Lead', () => {
  // @spec NOTIF-RULE-003
  it('sends a High resubmission after a QA Lead return only to the QA Lead who returned it', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await returnForRework(h, id, { reviewerKey: 'qaLead2' });
    const marked = h.mark();

    await h.step('qas', id, 'submit', {});

    const record = h.evaluation(id);
    expect(record.reworkHistory.filter((e) => e.kind === 'returned').at(-1)).toMatchObject({
      source: 'qa_lead_return',
      returnedByUserId: ACC.qaLead2.id,
    });
    const review = h.openAttemptOf(id);
    expect(review.stageType).toBe('qa_lead_review');
    expect(views(h.notificationsSince(marked, { entityId: id, type: 'evaluation_resubmitted' }))).toEqual([
      { to: 'qaLead2', priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` },
    ]);
  });

  const fallbackEdits = [
    ['made inactive', { status: 'inactive' }],
    ['no longer a QA Lead', { role: 'qas' }],
    ['moved out of HAVEN', { programCodes: ['OTHER'] }],
  ];

  // @spec NOTIF-RULE-004
  it.each(fallbackEdits)('falls back to the Review owner pool when the returning QA Lead is %s', async (_label, fields) => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await returnForRework(h, id, { reviewerKey: 'qaLead2' });
    await reload((document, { atIso }) => editUser(document, ACC.qaLead2.id, fields, { atIso }));
    const marked = h.mark();

    await h.step('qas', id, 'submit', {});

    const review = h.openAttemptOf(id);
    expect(currentOwnerOf(review)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });
    expect(views(h.notificationsSince(marked, { entityId: id, type: 'evaluation_resubmitted' }))).toEqual([
      { to: 'qaLead', priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` },
    ]);
    expect(h.ledgerSince(marked, { entityId: id, type: 'evaluation_resubmitted' }).map((r) => r.outcome)).toEqual(['delivered']);
  });

  // @spec NOTIF-RULE-005
  it('sends a High resubmission after an Administrator reopening to every pool QA Lead, not to the QA Lead of an earlier return', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await returnForRework(h, id, { reviewerKey: 'qaLead2' });
    await h.step('qas', id, 'submit', {});
    await assignToOps(h, id, { reviewerKey: 'qaLead' });
    await h.step('admin', id, 'adminReopen', { destination: 'qas_rework', reason: TEXTS.reopenReason });
    expect(h.evaluation(id).status).toBe('returned');
    const marked = h.mark();

    await h.step('qas', id, 'submit', {});

    const record = h.evaluation(id);
    expect(record.reworkHistory.filter((e) => e.kind === 'returned').at(-1).source).toBe('administrator_reopening');
    const review = h.openAttemptOf(id);
    expect(views(h.notificationsSince(marked, { entityId: id, type: 'evaluation_resubmitted' }))).toEqual([
      { to: 'qaLead', priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` },
      { to: 'qaLead2', priority: 'action', focus: 'decision', workKey: `attempt:${review.id}` },
    ]);
  });
});

describe('Assigned QAS', () => {
  // @spec NOTIF-RULE-001, NOTIF-RESOLVE-004
  it('sends a return for rework to the QAS the return named as next owner, read from the new qas_rework attempt', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);

    await returnForRework(h, id, { nextQasKey: 'qas2' });

    const record = h.evaluation(id);
    const rework = h.openAttemptOf(id);
    expect(rework.stageType).toBe('qas_rework');
    expect(currentOwnerOf(rework).ownerUserId).toBe(ACC.qas2.id);
    expect(record).toMatchObject({ qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    expect(views(h.notifications({ entityId: id, type: 'evaluation_returned_for_rework' }))).toEqual([
      { to: 'qas2', priority: 'action', focus: 'rework_reason', workKey: `attempt:${rework.id}` },
    ]);
  });

  // @spec NOTIF-RULE-001
  it('sends an Administrator reopening to QAS Rework to the QAS the reopening named, not to the authoring QAS', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);

    await h.step('admin', id, 'adminReopen', { destination: 'qas_rework', reason: TEXTS.reopenReason, nextStageOwnerUserId: ACC.qas2.id });

    const rework = h.openAttemptOf(id);
    expect(rework.stageType).toBe('qas_rework');
    expect(views(h.notifications({ entityId: id, type: 'evaluation_reopened' }))).toEqual([
      { to: 'qas2', priority: 'action', focus: 'reopening', workKey: `attempt:${rework.id}` },
    ]);
  });

  // @spec NOTIF-RULE-015
  it('sends an Administrator draft deletion to the assignedQasUserId of the draft, not to its author', async () => {
    await start();
    const id = await createDraft(h, prepared.fixture);
    const submission = h.openAttemptOf(id);
    expect(submission.stageType).toBe('qas_submission');
    await h.step('qaLead', id, 'reassignSlaOwner', {
      attemptId: submission.id,
      newOwner: { ownerKind: 'user', ownerUserId: ACC.qas2.id },
      reason: TEXTS.reassignReason,
    });
    expect(h.evaluation(id).assignedQasUserId).toBe(ACC.qas2.id);

    await h.step('admin', id, 'deleteDraft', { reason: TEXTS.deleteReason });

    expect(views(h.notifications({ entityId: id, type: 'evaluation_draft_deleted' }))).toEqual([
      { to: 'qas2', priority: 'info', focus: 'summary', workKey: null },
    ]);
  });

  // @spec NOTIF-RULE-015
  it('sends a draft restore to the QAS the restore assigned, not to the QAS the draft had before', async () => {
    await start();
    const id = await createDraft(h, prepared.fixture);
    await h.step('admin', id, 'deleteDraft', { reason: TEXTS.deleteReason });

    await h.step('admin', id, 'restoreDraft', { nextStageOwnerUserId: ACC.qas2.id });

    expect(h.evaluation(id)).toMatchObject({ qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id, deleted: null });
    expect(views(h.notifications({ entityId: id, type: 'evaluation_restored' }))).toEqual([
      { to: 'qas2', priority: 'info', focus: 'summary', workKey: null },
    ]);
  });
});

describe('Authoring QAS', () => {
  // @spec NOTIF-RULE-002
  it('sends a Not Escalated close to the qasUserId who did the audit, not to the QAS assigned for rework', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await returnForRework(h, id, { nextQasKey: 'qas2' });
    await h.step('qas2', id, 'submit', {});

    await h.step('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expect(h.evaluation(id)).toMatchObject({ status: 'closed', qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    expect(views(h.notifications({ entityId: id, type: 'evaluation_closed_not_escalated' }))).toEqual([
      { to: 'qas', priority: 'info', focus: 'summary', workKey: null },
    ]);
  });
});

describe('Ops assignee and Program Ops Leads', () => {
  // @spec NOTIF-RULE-008, NOTIF-RULE-012
  it('sends Assign to Operations to the owner of the new ops_coaching attempt as action, and to the HAVEN Ops Leads and the authoring QAS as info', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);

    await assignToOps(h, id);

    const coaching = h.openAttemptOf(id);
    expect(coaching.stageType).toBe('ops_coaching');
    expect(currentOwnerOf(coaching).ownerUserId).toBe(ACC.opsPersonnel.id);
    expect(views(h.notifications({ entityId: id, type: 'evaluation_assigned_to_operations' }))).toEqual([
      { to: 'multi', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsLead', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsPersonnel', priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
      { to: 'qas', priority: 'info', focus: 'coaching', workKey: null },
    ]);
  });

  // @spec NOTIF-RULE-008, NOTIF-RESOLVE-014
  it('sends a coaching return to the next owner it named, never to the former coach left in opsAssigneeUserIds', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);
    await submitCoaching(h, id);

    await h.step('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason, nextStageOwnerUserId: ACC.ops2.id });

    const record = h.evaluation(id);
    const coaching = h.openAttemptOf(id);
    expect(coaching.stageType).toBe('ops_coaching');
    expect(record.assignedOpsUserId).toBe(ACC.ops2.id);
    expect(record.opsAssigneeUserIds).toEqual([ACC.opsPersonnel.id, ACC.ops2.id]);
    expect(views(h.notifications({ entityId: id, type: 'coaching_returned' }))).toEqual([
      { to: 'multi', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'ops2', priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
      { to: 'opsLead', priority: 'info', focus: 'coaching', workKey: null },
    ]);
  });

  // @spec NOTIF-RULE-016, NOTIF-RESOLVE-014
  it('sends a Care Navigator correction to the authoring QAS and the current assignedOpsUserId only', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);
    await submitCoaching(h, id);
    await h.step('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason, nextStageOwnerUserId: ACC.ops2.id });

    await h.step('admin', id, 'correctCareNavigator', { careNavigatorId: prepared.fixture.careNavigators.blake.id, reason: TEXTS.correctionReason });

    expect(h.evaluation(id).assignedOpsUserId).toBe(ACC.ops2.id);
    expect(views(h.notifications({ entityId: id, type: 'evaluation_care_navigator_corrected' }))).toEqual([
      { to: 'ops2', priority: 'info', focus: 'timeline', workKey: null },
      { to: 'qas', priority: 'info', focus: 'timeline', workKey: null },
    ]);
  });

  // @spec NOTIF-RULE-017
  it('sends coaching_accepted to the coach who submitted the accepted coaching although acceptance cleared assignedOpsUserId', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);
    await submitCoaching(h, id);

    await h.step('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment });

    const record = h.evaluation(id);
    expect(record).toMatchObject({ status: 'closed', assignedOpsUserId: null, closure: { kind: 'coaching_accepted' } });
    expect(record.coachingResponse.submittedByUserId).toBe(ACC.opsPersonnel.id);
    expect(views(h.notifications({ entityId: id, type: 'coaching_accepted' }))).toEqual([
      { to: 'multi', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsLead', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsPersonnel', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'qas', priority: 'info', focus: 'coaching', workKey: null },
    ]);
  });

  // @spec NOTIF-RESOLVE-014, NOTIF-RULE-017
  it('sends coaching_accepted to the coach of the accepted round only, never to an earlier coach in opsAssigneeUserIds', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);
    await submitCoaching(h, id);
    await h.step('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason, nextStageOwnerUserId: ACC.ops2.id });
    await submitCoaching(h, id, { opsKey: 'ops2' });

    await h.step('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment });

    const record = h.evaluation(id);
    expect(record.opsAssigneeUserIds).toEqual([ACC.opsPersonnel.id, ACC.ops2.id]);
    expect(record.coachingResponse.submittedByUserId).toBe(ACC.ops2.id);
    expect(views(h.notifications({ entityId: id, type: 'coaching_accepted' }))).toEqual([
      { to: 'multi', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'ops2', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsLead', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'qas', priority: 'info', focus: 'coaching', workKey: null },
    ]);
  });
});

describe('Admins', () => {
  // @spec NOTIF-RULE-013
  it('sends the missing-owner alert of an unstaffed review pool to every active Administrator and no inactive one', async () => {
    await start();
    await reload((document, { atIso }) => {
      editUser(document, ACC.qaLead.id, { status: 'inactive' }, { atIso });
      editUser(document, ACC.qaLead2.id, { status: 'inactive' }, { atIso });
    });

    const id = await submitHigh(h, prepared.fixture);

    const review = h.openAttemptOf(id);
    const entry = currentOwnerOf(review);
    expect(entry.ownerKind).toBe('role_pool');
    expect(views(h.notifications({ entityId: id, type: 'sla_missing_owner' }))).toEqual([
      { to: 'admin', priority: 'action', focus: 'sla', workKey: `attempt:${review.id}#${entry.id}` },
      { to: 'admin2', priority: 'action', focus: 'sla', workKey: `attempt:${review.id}#${entry.id}` },
    ]);
  });
});

describe('Rule precedence', () => {
  // @spec NOTIF-RESOLVE-002, NOTIF-RESOLVE-003
  it('keeps a reassignment new owner who is also a previous pool member once, with the new owner action, key and focus', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    const review = h.openAttemptOf(id);

    await h.step('admin', id, 'reassignSlaOwner', {
      attemptId: review.id,
      newOwner: { ownerKind: 'user', ownerUserId: ACC.qaLead.id },
      reason: TEXTS.reassignReason,
    });

    const reassigned = h.notifications({ entityId: id, type: 'sla_owner_reassigned' });
    expect(reassigned.filter((n) => n.recipientUserId === ACC.qaLead.id)).toHaveLength(1);
    expect(views(reassigned)).toEqual([
      { to: 'qaLead', priority: 'action', focus: 'sla', workKey: `attempt:${review.chainRootAttemptId}` },
      { to: 'qaLead2', priority: 'info', focus: 'sla', workKey: null },
    ]);
  });

  // @spec NOTIF-RESOLVE-002, NOTIF-RESOLVE-003
  it('gives an Ops assignee who also holds ops_lead one Assign to Operations item: the action variant with the attempt key, not the info variant', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);
    const coaching = h.openAttemptOf(id);
    const delivered = h.ledger({ entityId: id, type: 'evaluation_assigned_to_operations' }).find((r) => r.recipientUserId === ACC.opsPersonnel.id);
    expect(delivered).toMatchObject({ outcome: 'delivered', actorUserId: ACC.qaLead.id });

    // The assignee now also holds ops_lead in HAVEN; replay the request EVAL sent.
    await reload((document, { atIso }) => {
      editUser(document, ACC.opsPersonnel.id, { role: 'ops_lead' }, { atIso });
      dropNotificationsOf(document, { entityId: id, type: 'evaluation_assigned_to_operations' });
    });
    expect(h.user('opsPersonnel')).toMatchObject({ role: 'ops_lead', programCodes: ['HAVEN'], status: 'active' });
    await h.replayNotify(requestFromLedger(delivered), { actorKey: 'qaLead' });

    const items = h.notifications({ entityId: id, type: 'evaluation_assigned_to_operations' });
    expect(items.filter((n) => n.recipientUserId === ACC.opsPersonnel.id).map(view)).toEqual([
      { to: 'opsPersonnel', priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
    ]);
    expect(views(items)).toEqual([
      { to: 'multi', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsLead', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsPersonnel', priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
      { to: 'qas', priority: 'info', focus: 'coaching', workKey: null },
    ]);
  });
});
