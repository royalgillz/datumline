// API tests for NOTIF's eligibility filter, no-recipient handling, actor
// exclusion and the two visibility rules NOTIF adds to IAM's canSee
// (sub-slice 2g, area A3).
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Processing contract steps 4 to 6, Actor Exclusion, Notification Matrix,
// Read API) and its EARS specs NOTIF-RESOLVE-005 to 011, NOTIF-ACTOR-001,
// 003, 005, 006, 007 and 009, and NOTIF-MODEL-025 and 026.
//
// Every scenario is driven by real evaluation actions on a server that
// assembles the real IAM, MDATA, SLA, EVAL, RECUR and NOTIF components
// (notif-eval-server.js). Users become inactive, change role or leave HAVEN
// through store edits between two servers (reloadNotifServer with editUser),
// because the slice-2 API has no user-update action. The seed replay goes
// through the probe route of notif-eval-server.js, which calls the shared
// action entry with `source: "seed"` exactly as DATA's seed generator does.
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { canSee } from '../../../server/iam/visibility.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  accountKeyOf,
  assignToOps,
  createDraft,
  currentOwnerOf,
  editUser,
  expectOk,
  highContent,
  NOTIF_EVAL_ACCOUNTS as ACC,
  prepareNotifEvalStore,
  reloadNotifServer,
  RETURN_CODES,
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

/** A store edit applying `fields` to each named account. */
function usersEdit(changes) {
  return (document, { atIso }) => {
    for (const [key, fields] of Object.entries(changes)) editUser(document, ACC[key].id, fields, { atIso });
  };
}

/** A comparable view of a notification: recipient key, priority, focus, work key. */
function view(n) {
  return { to: accountKeyOf(n.recipientUserId), priority: n.priority, focus: n.link.focus, workKey: n.workKey };
}

/** Notification views sorted by recipient key (code-unit order). */
function views(list) {
  return list.map(view).sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
}

/** The recipient keys of a list of notifications, sorted. */
function recipients(list) {
  return list.map((n) => accountKeyOf(n.recipientUserId)).sort();
}

/** IAM's session-less Actor of a stored account. */
function actorOf(key) {
  return buildActor(h.user(key), { sessionId: null, provider: null });
}

describe('eligibility filter', () => {
  // @spec NOTIF-RESOLVE-005
  it('drops candidates whose user status is not active: an inactive QA Lead of the pool, an Ops Lead made inactive and the authoring QAS made inactive', async () => {
    await start();
    await reload(usersEdit({ opsLead: { status: 'inactive' } }));

    const id = await submitHigh(h, prepared.fixture);
    expect(recipients(h.notifications({ entityId: id, type: 'evaluation_submitted' }))).toEqual(['qaLead', 'qaLead2']);

    // The authoring QAS is a named candidate, not a role-pool one, so only the eligibility filter drops them.
    await reload(usersEdit({ qas: { status: 'inactive' } }));
    expect(h.evaluation(id).qasUserId).toBe(ACC.qas.id);
    await assignToOps(h, id);

    const coaching = h.openAttemptOf(id);
    expect(views(h.notifications({ entityId: id, type: 'evaluation_assigned_to_operations' }))).toEqual([
      { to: 'multi', priority: 'info', focus: 'coaching', workKey: null },
      { to: 'opsPersonnel', priority: 'action', focus: 'coaching', workKey: `attempt:${coaching.id}` },
    ]);
  });

  // @spec NOTIF-RESOLVE-006
  it('drops role-rule candidates who no longer hold the role in the program: a QA Lead made QAS and an Ops Lead made Program Director', async () => {
    await start();
    await reload(usersEdit({ qaLead2: { role: 'qas' }, opsLead: { role: 'program_director' } }));

    const id = await submitHigh(h, prepared.fixture);
    expect(recipients(h.notifications({ entityId: id, type: 'evaluation_submitted' }))).toEqual(['qaLead']);

    await assignToOps(h, id);

    expect(recipients(h.notifications({ entityId: id, type: 'evaluation_assigned_to_operations' }))).toEqual(['multi', 'opsPersonnel', 'qas']);
  });

  // @spec NOTIF-RESOLVE-007
  it('drops the authoring QAS once their program scope no longer includes HAVEN, although they did the audit', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);
    await submitCoaching(h, id);
    await reload(usersEdit({ qas: { programCodes: ['OTHER'] } }));

    await h.step('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment });

    expect(h.evaluation(id).qasUserId).toBe(ACC.qas.id);
    expect(canSee(actorOf('qas'), 'evaluations', h.evaluation(id))).toBe(false);
    expect(recipients(h.notifications({ entityId: id, type: 'coaching_accepted' }))).toEqual(['multi', 'opsLead', 'opsPersonnel']);
  });

  // @spec NOTIF-RESOLVE-008
  it('keeps the accepted coach under the completed-coaching rule but drops that coach once they leave the program', async () => {
    await start();
    const kept = await submitHigh(h, prepared.fixture);
    await assignToOps(h, kept);
    await submitCoaching(h, kept);
    const dropped = await submitHigh(h, prepared.fixture);
    await assignToOps(h, dropped);
    await submitCoaching(h, dropped);

    await h.step('qaLead', kept, 'acceptCoaching', { comment: TEXTS.acceptComment });
    expect(canSee(actorOf('opsPersonnel'), 'evaluations', h.evaluation(kept))).toBe(true);
    expect(recipients(h.notifications({ entityId: kept, type: 'coaching_accepted' }))).toEqual(['multi', 'opsLead', 'opsPersonnel', 'qas']);

    await reload(usersEdit({ opsPersonnel: { programCodes: ['OTHER'] } }));
    await h.step('qaLead', dropped, 'acceptCoaching', { comment: TEXTS.acceptComment });

    expect(h.evaluation(dropped).coachingResponse.submittedByUserId).toBe(ACC.opsPersonnel.id);
    expect(recipients(h.notifications({ entityId: dropped, type: 'coaching_accepted' }))).toEqual(['multi', 'opsLead', 'qas']);
  });

  // @spec NOTIF-RESOLVE-008
  it('sends an Administrator reopening that withdraws the coaching stage to no Operational Personnel user', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);

    await h.step('admin', id, 'adminReopen', { destination: 'qas_rework', reason: TEXTS.reopenReason });

    const record = h.evaluation(id);
    const rework = h.openAttemptOf(id);
    expect(record).toMatchObject({ status: 'returned', assignedOpsUserId: null });
    expect(canSee(actorOf('opsPersonnel'), 'evaluations', record)).toBe(false);
    expect(views(h.notifications({ entityId: id, type: 'evaluation_reopened' }))).toEqual([
      { to: 'qas', priority: 'action', focus: 'reopening', workKey: `attempt:${rework.id}` },
    ]);
  });
});

describe('no recipient', () => {
  // @spec NOTIF-RESOLVE-009
  it('writes one no_recipient ledger row for a High submission when HAVEN has no active QA Lead, and the submit still answers 200', async () => {
    await start();
    await reload(usersEdit({ qaLead: { status: 'inactive' }, qaLead2: { status: 'inactive' } }));
    const id = await createDraft(h, prepared.fixture, { content: highContent(prepared.fixture) });
    h.advance();

    // EVAL-SUBMIT-026: a never-submitted draft's submit names the configuration revision it was scored against.
    const res = await h.act('qas', id, 'submit', { configRevision: await h.configRevision('HAVEN', 'qas') });

    expect(res.status).toBe(200);
    const record = h.evaluation(id);
    expect(record).toMatchObject({ status: 'submitted', effectiveSeverity: 'high' });
    const versionId = record.versions.at(-1).id;
    expect(h.notifications({ entityId: id, type: 'evaluation_submitted' })).toEqual([]);
    const rows = h.ledger({ entityId: id, type: 'evaluation_submitted' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      deduplicationKey: `evaluation_submitted|${id}|${versionId}|#no_recipient`,
      type: 'evaluation_submitted',
      category: 'workflow',
      outcome: 'no_recipient',
      recipientUserId: null,
      notificationId: null,
      entityType: 'evaluation',
      entityId: id,
      programCode: 'HAVEN',
      occurrenceRef: versionId,
      actorUserId: ACC.qas.id,
      causedByUserId: null,
      reason: 'no_eligible_recipient',
    });
  });

  // @spec NOTIF-RESOLVE-010
  it('writes no notification and no ledger row for a Not Escalated close whose authoring QAS is inactive', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await reload(usersEdit({ qas: { status: 'inactive' } }));

    const data = await h.step('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expect(data.status).toBe('closed');
    expect(h.notifications({ entityId: id, type: 'evaluation_closed_not_escalated' })).toEqual([]);
    expect(h.ledger({ entityId: id, type: 'evaluation_closed_not_escalated' })).toEqual([]);
  });

  // @spec NOTIF-RESOLVE-011, NOTIF-ACTOR-006
  it('writes nothing, not even a no_recipient row, when a QA Lead who is the only eligible candidate reassigns the review to themselves', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    const review = h.openAttemptOf(id);
    await reload(usersEdit({ qaLead2: { status: 'inactive' } }));
    const marked = h.mark();

    const data = await h.step('qaLead', id, 'reassignSlaOwner', {
      attemptId: review.id,
      newOwner: { ownerKind: 'user', ownerUserId: ACC.qaLead.id },
      reason: TEXTS.reassignReason,
    });

    expect(data.id).toBe(id);
    expect(currentOwnerOf(h.openAttemptOf(id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead.id });
    expect(h.notificationsSince(marked, { entityId: id })).toEqual([]);
    expect(h.ledgerSince(marked, { entityId: id })).toEqual([]);
  });

  // @spec NOTIF-RESOLVE-011, NOTIF-ACTOR-001
  it('writes nothing when the assigned QAS deletes their own draft', async () => {
    await start();
    const id = await createDraft(h, prepared.fixture);
    const marked = h.mark();

    const data = await h.step('qas', id, 'deleteDraft', {});

    expect(data.deleted).not.toBeNull();
    expect(h.notificationsSince(marked, { entityId: id })).toEqual([]);
    expect(h.ledgerSince(marked, { entityId: id })).toEqual([]);
  });
});

describe('actor exclusion', () => {
  // @spec NOTIF-ACTOR-001, NOTIF-ACTOR-006
  it('removes the reassigning QA Lead from the recipients and still tells the other pool member', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    const review = h.openAttemptOf(id);

    await h.step('qaLead', id, 'reassignSlaOwner', {
      attemptId: review.id,
      newOwner: { ownerKind: 'user', ownerUserId: ACC.qaLead.id },
      reason: TEXTS.reassignReason,
    });

    expect(views(h.notifications({ entityId: id, type: 'sla_owner_reassigned' }))).toEqual([
      { to: 'qaLead2', priority: 'info', focus: 'sla', workKey: null },
    ]);
    expect(h.ledger({ entityId: id, type: 'sla_owner_reassigned' }).map((r) => r.outcome)).toEqual(['delivered']);
  });

  // @spec NOTIF-ACTOR-005
  it('copies the session user as actor and a null causedByUserId onto the notifications and ledger rows of an evaluation action', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);

    await assignToOps(h, id);

    const items = h.notifications({ entityId: id, type: 'evaluation_assigned_to_operations' });
    expect(items).toHaveLength(4);
    expect(items.map((n) => [n.actorUserId, n.causedByUserId])).toEqual(items.map(() => [ACC.qaLead.id, null]));
    const rows = h.ledger({ entityId: id, type: 'evaluation_assigned_to_operations' });
    expect(rows.map((r) => [r.outcome, r.actorUserId, r.causedByUserId])).toEqual(rows.map(() => ['delivered', ACC.qaLead.id, null]));
  });

  // @spec NOTIF-ACTOR-003, NOTIF-ACTOR-007, NOTIF-ACTOR-005
  it('excludes nobody from the missing-owner alert an Administrator reopening raises: the reopening Administrator is told', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    await assignToOps(h, id);
    await reload(usersEdit({ qaLead: { status: 'inactive' }, qaLead2: { status: 'inactive' } }));
    const marked = h.mark();

    await h.step('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason });

    const review = h.openAttemptOf(id);
    const entry = currentOwnerOf(review);
    expect(review.stageType).toBe('qa_lead_review');
    const alerts = h.notificationsSince(marked, { entityId: id, type: 'sla_missing_owner' });
    expect(views(alerts)).toEqual([
      { to: 'admin', priority: 'action', focus: 'sla', workKey: `attempt:${review.id}#${entry.id}` },
      { to: 'admin2', priority: 'action', focus: 'sla', workKey: `attempt:${review.id}#${entry.id}` },
    ]);
    expect(alerts.map((n) => [n.actorUserId, n.causedByUserId])).toEqual([
      [null, null],
      [null, null],
    ]);
    const reopened = h.ledgerSince(marked, { entityId: id, type: 'evaluation_reopened' });
    expect(reopened.map((r) => [r.outcome, r.actorUserId, r.causedByUserId])).toEqual([['no_recipient', ACC.admin.id, null]]);
  });

  // @spec NOTIF-ACTOR-003, NOTIF-ACTOR-007, NOTIF-ACTOR-005
  it('tells the QA Lead whose validation opened a recurrence case, because the inline case change carries a null actor', async () => {
    await start();
    const first = await submitHigh(h, prepared.fixture);
    await h.step('qaLead', first, 'closeNotEscalated', { comment: TEXTS.closeComment });
    const second = await submitHigh(h, prepared.fixture);

    await h.step('qaLead', second, 'closeNotEscalated', { comment: TEXTS.closeComment });

    const [recurrenceCase] = h.recurrenceCases().filter((c) => c.careNavigatorId === prepared.fixture.careNavigators.avery.id && c.flagCode === 'RF-02');
    expect(recurrenceCase).toMatchObject({ programCode: 'HAVEN', status: 'open' });
    const opened = h.notifications({ entityId: recurrenceCase.id, type: 'recurrence_case_opened' });
    expect(views(opened)).toEqual([
      { to: 'qaLead', priority: 'action', focus: null, workKey: `recurrence_case:${recurrenceCase.id}:${recurrenceCase.episode}` },
      { to: 'qaLead2', priority: 'action', focus: null, workKey: `recurrence_case:${recurrenceCase.id}:${recurrenceCase.episode}` },
    ]);
    expect(opened.map((n) => [n.actorUserId, n.causedByUserId])).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  // @spec NOTIF-ACTOR-009
  it('carries the acting test user of a replayed seed step as actor, with the step request ID as source', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    h.advance();

    const res = await h.seedStep({
      actorKey: 'qaLead2',
      name: 'returnForRework',
      targetId: id,
      input: { baseVersion: h.evaluation(id).version, reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) },
      requestId: 'seed-1-12',
    });

    expectOk(res, 'The seed step returnForRework');
    const [item] = h.notifications({ entityId: id, type: 'evaluation_returned_for_rework' });
    expect(item).toMatchObject({
      recipientUserId: ACC.qas.id,
      actorUserId: ACC.qaLead2.id,
      causedByUserId: null,
      sourceRequestId: 'seed-1-12',
      sourceJobName: null,
    });
    expect(h.ledger({ entityId: id, type: 'evaluation_returned_for_rework' }).map((r) => [r.outcome, r.actorUserId, r.sourceRequestId])).toEqual([
      ['delivered', ACC.qaLead2.id, 'seed-1-12'],
    ]);
  });
});

describe('canSee for notifications and the system entity', () => {
  // @spec NOTIF-MODEL-025
  it('lets only the recipient see and mark a notification: another QA Lead and an Administrator get 404', async () => {
    await start();
    const id = await submitHigh(h, prepared.fixture);
    const mine = h.notifications({ entityId: id, type: 'evaluation_submitted' }).find((n) => n.recipientUserId === ACC.qaLead.id);

    expect(canSee(actorOf('qaLead'), 'notifications', mine)).toBe(true);
    expect(canSee(actorOf('qaLead2'), 'notifications', mine)).toBe(false);
    expect(canSee(actorOf('admin'), 'notifications', mine)).toBe(false);

    expectErrorEnvelope(await h.markRead('qaLead2', mine.id), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.markRead('admin', mine.id), { status: 404, code: 'NOT_FOUND' });
    expect(h.notifications({ entityId: id }).find((n) => n.id === mine.id).readAtIso).toBeNull();

    const res = await h.markRead('qaLead', mine.id);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: mine.id, recipientUserId: ACC.qaLead.id, readAtIso: h.clock.nowIso() });
  });

  // @spec NOTIF-MODEL-026
  it('shows the system entity only to Administrators', async () => {
    await start();
    const target = { entityType: 'system', entityId: 'sla.scan' };

    expect(canSee(actorOf('admin'), 'system', target)).toBe(true);
    expect(canSee(actorOf('admin2'), 'system', target)).toBe(true);
    expect(canSee(actorOf('qaLead'), 'system', target)).toBe(false);
    expect(canSee(actorOf('opsLead'), 'system', target)).toBe(false);
    expect(canSee(actorOf('director'), 'system', target)).toBe(false);
    expect(canSee(actorOf('qas'), 'system', target)).toBe(false);
  });
});
