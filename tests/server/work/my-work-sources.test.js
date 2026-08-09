// @vitest-environment node
//
// Server tests for the My Work item sources (sub-slice 3a, area A7): the
// registration of the `myWork` query by the `work` component, and every row
// of the Sources per role table driven through the real actions, store edits
// and jobs on the focused fixture server.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Work item read
// model; Sources per role, with the rules under it: stage items key on the
// attempt owner, a coaching draft is saved when `coachingResponse.savedAtIso`
// was set by `saveCoachingDraft`, a missing-owner item is decided at read
// time against the current directory and never by `slaOwnerEpisodes`, every
// item that is not waiting offers an action the server allows now except the
// Program Director's escalation and routed-case items), decision G2 of
// docs/research/slice3/decisions-3.md (verb keys: "Continue draft" is
// `continue_draft`, "Draft in progress" `coaching_draft_in_progress`,
// "Escalated: follow up with QA Leads" `escalated_follow_up`, and so on),
// decision G4 (sources whose target page ships later still ship; their entity
// reference resolves through UI-NAV's route table to the placeholder route),
// docs/intent/identity-access/identity-access-specs.md IAM-SCOPE-010 and
// docs/intent/recurrence/recurrence-specs.md RECUR-UI-021 (the server half:
// which roles receive recurrence case items).
//
// The fixture server (work-test-server.js startWorkServer) runs the
// production assembly plus `work` and the `workhealth` switch over the
// prepareNotifStore document: programs HAVEN and OTHER (OTHER has no QA
// Lead), the NOTIF_ACCOUNTS users (qas, qas2, qaLead, qaLead2, opsPersonnel,
// ops2, opsLead, opsLead2, multi, director, programDirector, admin, admin2,
// outsider and qasOther in OTHER, and `unset`, a HAVEN QAS with no password).
// The clock starts at Tuesday 2026-10-06, 10:00 in New York; scheduling is
// off and a test runs `sla.scan` itself.
//
// Reads where no design fixes the detail: "opening the evaluation page" and
// "the case page", "the request detail" and "the user detail page" carry no
// focus (`focus` null).
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { PRODUCTION_COMPONENTS } from '../../../server/components/index.js';
import { createRegistry } from '../../../server/registry.js';
import { myWorkQueryRequest } from '../../../src/domain/schemas/workItems.js';
import { routeFor } from '../../../src/shell/routes.js';

import { COACHING_FIELDS } from '../../helpers/server/eval-pipeline-server.js';
import { productionAssembly } from '../../helpers/server/notif-test-server.js';
import {
  actOk,
  approveScheduled,
  CASE_NOTES,
  caseActionOk,
  deactivateByStoreEdit,
  openRecurrenceCase,
  pendingCalendarRequest,
  reactivateByStoreEdit,
  reassignToUser,
  RETURN_CODES,
  returnForRework,
  submitCriticalOther,
  submitHigh,
  TEXTS,
} from '../../helpers/server/notif-work-items.js';
import { encounterLocal, mrn, submitWithFlags, validate } from '../../helpers/server/recur-scenarios.js';
import { submittedWith } from '../../helpers/server/sla-changeset-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import {
  idsWithVerb,
  itemsWith,
  MINUTE_MS,
  NOTIF_ACCOUNTS,
  prepareWorkStore,
  startWorkServer,
  workComponent,
  workItemProblems,
} from '../../helpers/server/work-test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareWorkStore();
}, SETUP_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
  await closeAllTestServers();
});

async function start(opts = {}) {
  h = await startWorkServer({ document: prepared.document, fixture: prepared.fixture, ...opts });
  return h;
}

/** The items of an account, each checked against the WorkItem contract. */
async function items(key) {
  const list = await h.itemsFor(key);
  for (const item of list) expect(workItemProblems(item), key).toEqual([]);
  return list;
}

/** The one item of an account about an entity with a verb; fails unless there is exactly one. */
async function oneItem(key, entityId, verb) {
  const found = itemsWith(await items(key), { entityId, verb });
  expect(found, `${key} ${verb} ${entityId}`).toHaveLength(1);
  return found[0];
}

async function none(key, entityId) {
  expect(itemsWith(await items(key), { entityId }), `${key} has items on ${entityId}`).toEqual([]);
}

const later = (iso, ms = MINUTE_MS) => new Date(Date.parse(iso) + ms).toISOString();

async function assignToOps(id, opsKey = 'opsPersonnel') {
  h.advance(MINUTE_MS);
  return actOk(h, 'qaLead', id, 'assignToOperations', { assignedOpsUserId: NOTIF_ACCOUNTS[opsKey].id, instructions: TEXTS.instructions });
}

async function submitCoaching(id, key = 'opsPersonnel') {
  h.advance(MINUTE_MS);
  return actOk(h, key, id, 'submitCoaching', structuredClone(COACHING_FIELDS));
}

async function coachingDelivered(n) {
  const record = await submitHigh(h, n);
  await assignToOps(record.id);
  await submitCoaching(record.id);
  return h.evaluation(record.id);
}

describe('registration', () => {
  // @spec UI-WORK-API-001, UI-WORK-API-002, UI-WORK-API-021
  it('registers myWork on collection work-items with the myWorkQueryRequest schema, as a query only, assembled after notif', () => {
    const keys = PRODUCTION_COMPONENTS.map((c) => c.key);
    expect(keys).toContain('work');
    expect(keys.indexOf('work')).toBeGreaterThan(keys.indexOf('notif'));

    const registry = createRegistry();
    for (const component of [...productionAssembly(), workComponent]) component.register(registry.forComponent(component.key));
    const query = registry.queryFor('work-items', 'myWork');
    expect(query).toMatchObject({ collection: 'work-items', name: 'myWork', component: 'work' });
    expect(query.schema).toBe(myWorkQueryRequest);
    expect(registry.actions().filter((a) => a.collection === 'work-items')).toEqual([]);
  });
});

describe('QAS sources', () => {
  // @spec UI-WORK-SOURCE-001
  it('lists one Continue draft item, with no focus, for each live draft assigned to the caller', async () => {
    await start();
    const withEncounter = await h.createDraftEvaluation('qas', 1);
    const withoutEncounter = await h.createDraftEvaluation('qas', 2, { encounter: false });
    const someoneElse = await h.createDraftEvaluation('qas2', 3);
    const deleted = await h.createDraftEvaluation('qas', 4);
    h.advance(MINUTE_MS);
    await actOk(h, 'qas', deleted.id, 'deleteDraft', {});

    const list = await items('qas');
    expect(idsWithVerb(list, 'continue_draft')).toEqual([withEncounter.id, withoutEncounter.id].sort());
    for (const item of itemsWith(list, { verb: 'continue_draft' })) {
      expect(item).toMatchObject({ kind: 'evaluation', waiting: false, title: item.entity.id });
      expect(item.entity).toEqual({ type: 'evaluation', id: item.entity.id, focus: null });
      expect(routeFor(item.entity)).toBe(`#/evaluations/${item.entity.id}`);
    }
    expect(idsWithVerb(await items('qas2'), 'continue_draft')).toEqual([someoneElse.id]);
    expect(itemsWith(await items('qaLead'), { verb: 'continue_draft' })).toEqual([]);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-002
  it('lists one Rework item, with no focus, for each returned evaluation whose open qas_rework attempt the caller owns', async () => {
    await start();
    const mine = await submitHigh(h, 1);
    h.advance(MINUTE_MS);
    await returnForRework(h, mine.id);
    const toQas2 = await submitHigh(h, 2);
    h.advance(MINUTE_MS);
    await actOk(h, 'qaLead', toQas2.id, 'returnForRework', {
      reason: TEXTS.returnReason,
      returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })),
      nextStageOwnerUserId: NOTIF_ACCOUNTS.qas2.id,
    });
    expect(h.openAttempt(toQas2.id).stageType).toBe('qas_rework');

    const qas = await items('qas');
    expect(idsWithVerb(qas, 'rework')).toEqual([mine.id]);
    const item = await oneItem('qas', mine.id, 'rework');
    expect(item.entity).toEqual({ type: 'evaluation', id: mine.id, focus: null });
    expect(item.waiting).toBe(false);
    await none('qas', toQas2.id);
    expect(idsWithVerb(await items('qas2'), 'rework')).toEqual([toQas2.id]);
  }, TEST_MS);

  // @spec SLA-OWNER-028, UI-WORK-SOURCE-002
  it('takes the rework item and its owner from the open attempt current owner, not the stored assignedQasUserId', async () => {
    await start();
    const returned = await submitHigh(h, 1);
    h.advance(MINUTE_MS);
    await returnForRework(h, returned.id);
    // Store edit: the stored assignee names qas2 while the open attempt stays with qas.
    await h.repo.transact(
      async (tx) => {
        const current = await tx.get('evaluations', returned.id);
        await tx.update('evaluations', returned.id, { ...structuredClone(current), assignedQasUserId: NOTIF_ACCOUNTS.qas2.id });
      },
      { source: 'system', actor: { system: true, jobName: null }, requestId: null },
    );
    expect(h.evaluation(returned.id).assignedQasUserId).toBe(NOTIF_ACCOUNTS.qas2.id);

    await none('qas2', returned.id);
    const item = await oneItem('qas', returned.id, 'rework');
    expect(item.owner).toMatchObject({ kind: 'user', userId: NOTIF_ACCOUNTS.qas.id });
    expect(item.sla.currentOwner.ownerUserId).toBe(NOTIF_ACCOUNTS.qas.id);
    // The NOT_CURRENT_OWNER check reads the same owner: the stored assignee alone may not act.
    const refused = await h.act('qas2', returned.id, 'submit', {});
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('NOT_CURRENT_OWNER');
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-003
  it('lists one waiting Awaiting QA Lead review item for each submission the caller authored or is assigned', async () => {
    await start();
    const authored = await submitHigh(h, 1);
    const handedOver = await submitHigh(h, 2);
    h.advance(MINUTE_MS);
    await actOk(h, 'qaLead', handedOver.id, 'returnForRework', {
      reason: TEXTS.returnReason,
      returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })),
      nextStageOwnerUserId: NOTIF_ACCOUNTS.qas2.id,
    });
    h.advance(MINUTE_MS);
    await actOk(h, 'qas2', handedOver.id, 'submit', {});
    const resubmitted = h.evaluation(handedOver.id);
    expect(resubmitted).toMatchObject({ status: 'submitted', qasUserId: NOTIF_ACCOUNTS.qas.id, assignedQasUserId: NOTIF_ACCOUNTS.qas2.id });

    expect(idsWithVerb(await items('qas'), 'awaiting_qa_review')).toEqual([authored.id, handedOver.id].sort());
    expect(idsWithVerb(await items('qas2'), 'awaiting_qa_review')).toEqual([handedOver.id]);
    const item = await oneItem('qas', authored.id, 'awaiting_qa_review');
    expect(item.waiting).toBe(true);
    expect(item.entity).toEqual({ type: 'evaluation', id: authored.id, focus: null });
  }, TEST_MS);
});

describe('QA Lead sources', () => {
  // @spec UI-WORK-SOURCE-004, UI-WORK-SOURCE-024, UI-WORK-SOURCE-021
  it('lists one Review item at focus=decision while a review decision is in the caller allowedActions, and none once another lead owns the review', async () => {
    await start();
    const record = await submitHigh(h, 1);
    const other = await submitCriticalOther(h, 2);
    const attempt = h.openAttempt(record.id);
    expect(attempt.stageType).toBe('qa_lead_review');

    for (const key of ['qaLead', 'qaLead2']) {
      const hasDecision = (await h.allowedActionKeys(key, record.id)).some((k) => ['closeNotEscalated', 'returnForRework', 'assignToOperations'].includes(k));
      expect(itemsWith(await items(key), { entityId: record.id, verb: 'review' }).length, key).toBe(hasDecision ? 1 : 0);
    }
    const item = await oneItem('qaLead', record.id, 'review');
    expect(item.entity).toEqual({ type: 'evaluation', id: record.id, focus: 'decision' });
    expect(routeFor(item.entity)).toBe(`#/evaluations/${record.id}?focus=decision`);
    await none('qaLead', other.id);

    // A named owner: only that lead keeps the item; the other lead's decision is refused.
    h.advance(MINUTE_MS);
    await reassignToUser(h, 'admin', record.id, attempt.id, 'qaLead2');
    await none('qaLead', record.id);
    await oneItem('qaLead2', record.id, 'review');
    h.advance(MINUTE_MS);
    const refused = await h.act('qaLead', record.id, 'closeNotEscalated', { comment: TEXTS.closeComment });
    expect(refused.status).toBe(403);

    // The offered action is allowed: the owner's decision succeeds and the item leaves.
    await actOk(h, 'qaLead2', record.id, 'closeNotEscalated', { comment: TEXTS.closeComment });
    expect(itemsWith(await items('qaLead2'), { entityId: record.id, verb: 'review' })).toEqual([]);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-005, UI-WORK-SOURCE-012, UI-WORK-SOURCE-024
  it('lists Verify coaching at focus=verification for the QA Lead and a waiting Awaiting verification for the coach', async () => {
    await start();
    const record = await coachingDelivered(1);
    expect(record.status).toBe('coaching_delivered');

    const verify = await oneItem('qaLead', record.id, 'verify_coaching');
    expect(verify).toMatchObject({ kind: 'evaluation', waiting: false });
    expect(verify.entity).toEqual({ type: 'evaluation', id: record.id, focus: 'verification' });
    expect((await h.allowedActionKeys('qaLead', record.id)).some((k) => ['acceptCoaching', 'returnCoaching'].includes(k))).toBe(true);

    const waiting = await oneItem('opsPersonnel', record.id, 'awaiting_verification');
    expect(waiting.waiting).toBe(true);
    expect(waiting.entity).toEqual({ type: 'evaluation', id: record.id, focus: null });
    await none('ops2', record.id);

    h.advance(MINUTE_MS);
    await actOk(h, 'qaLead', record.id, 'acceptCoaching', { comment: TEXTS.acceptComment });
    expect(itemsWith(await items('qaLead'), { entityId: record.id })).toEqual([]);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-008
  it('lists a waiting With Operations item, with no focus, for every assigned_ops evaluation in the caller programs', async () => {
    await start();
    const record = await submitHigh(h, 1);
    await assignToOps(record.id);

    for (const key of ['qaLead', 'qaLead2']) {
      const item = await oneItem(key, record.id, 'with_operations');
      expect(item.waiting).toBe(true);
      expect(item.entity).toEqual({ type: 'evaluation', id: record.id, focus: null });
    }
    expect(itemsWith(await items('qaLead'), { entityId: record.id })).toHaveLength(1);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-025
  it('lists Follow up at focus=sla for each overdue qas_submission or qas_rework attempt the caller may reassign', async () => {
    await start();
    const draft = await h.createDraftEvaluation('qas', 1);
    const returned = await submitHigh(h, 2);
    h.advance(MINUTE_MS);
    await returnForRework(h, returned.id);
    const submission = h.openAttempt(draft.id);
    const rework = h.openAttempt(returned.id);
    expect([submission.stageType, rework.stageType]).toEqual(['qas_submission', 'qas_rework']);

    expect(itemsWith(await items('qaLead'), { verb: 'follow_up' })).toEqual([]);

    h.setClock(later(submission.deadlineIso > rework.deadlineIso ? submission.deadlineIso : rework.deadlineIso));
    for (const key of ['qaLead', 'qaLead2']) {
      expect(idsWithVerb(await items(key), 'follow_up'), key).toEqual([draft.id, returned.id].sort());
      for (const id of [draft.id, returned.id]) expect(await h.allowedActionKeys(key, id)).toContain('reassignSlaOwner');
    }
    const item = await oneItem('qaLead', draft.id, 'follow_up');
    expect(item.entity).toEqual({ type: 'evaluation', id: draft.id, focus: 'sla' });
    expect(['overdue', 'overdue_follow_up']).toContain(item.sla.liveState);
    expect(itemsWith(await items('opsLead'), { verb: 'follow_up' })).toEqual([]);
  }, TEST_MS);

  // @spec UI-WORK-API-022
  it('marks a QA Lead item on a live draft contentWithheld, and no item served with content', async () => {
    await start();
    const draft = await h.createDraftEvaluation('qas', 1);
    const returned = await submitHigh(h, 2);
    h.advance(MINUTE_MS);
    await returnForRework(h, returned.id);
    const submission = h.openAttempt(draft.id);
    const rework = h.openAttempt(returned.id);
    h.setClock(later(submission.deadlineIso > rework.deadlineIso ? submission.deadlineIso : rework.deadlineIso));

    // The QA Lead reads the draft in summary projection: no Care Navigator, and the reason why.
    const onDraft = await oneItem('qaLead', draft.id, 'follow_up');
    expect(onDraft.context).toEqual({ programCode: draft.programCode, contentWithheld: true });
    // The returned evaluation is served with content.
    const onReturned = await oneItem('qaLead', returned.id, 'follow_up');
    expect(onReturned.context).not.toHaveProperty('contentWithheld');
    expect(onReturned.context.careNavigatorId).toBeTruthy();
    // The author reads the draft in full.
    expect((await oneItem('qas', draft.id, 'continue_draft')).context).not.toHaveProperty('contentWithheld');
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-006, RECUR-UI-021, UI-WORK-API-012, UI-WORK-API-011
  it('lists Act on case for each recurrence case whose case allowedActions is non-empty for the caller', async () => {
    await start();
    const record = await openRecurrenceCase(h);

    const allowed = async (key) => (await h.caseRead(key, record.id)).body.data.allowedActions;
    expect((await allowed('qaLead')).length).toBeGreaterThan(0);
    const item = await oneItem('qaLead', record.id, 'act_on_case');
    // The title is the case display label (UI-WORK-API-011, G180): the current master-data name and the flag code.
    const careNavigatorName = h.records('careNavigators').find((cn) => cn.id === record.careNavigatorId).name;
    expect(item).toMatchObject({ kind: 'recurrence_case', waiting: false, title: `${careNavigatorName} · ${record.flagCode}`, sla: null, owner: null });
    expect(item.context).toEqual({ careNavigatorId: record.careNavigatorId, programCode: record.programCode });
    expect(item.entity).toEqual({ type: 'recurrence_case', id: record.id, focus: null });
    expect(routeFor(item.entity)).toBe(`#/recurrence/${record.id}`);

    await caseActionOk(h, 'qaLead', record.id, 'logAction', { note: CASE_NOTES.action });
    await caseActionOk(h, 'qaLead', record.id, 'resolve', { note: CASE_NOTES.resolve });
    const after = await allowed('qaLead');
    expect(itemsWith(await items('qaLead'), { entityId: record.id, verb: 'act_on_case' })).toHaveLength(after.length > 0 ? 1 : 0);

    for (const key of ['qas', 'opsPersonnel', 'admin']) expect(itemsWith(await items(key), { kind: 'recurrence_case' }), key).toEqual([]);
  }, TEST_MS);
});

describe('Operational Personnel sources', () => {
  // @spec UI-WORK-SOURCE-009, UI-WORK-SOURCE-011, UI-WORK-SOURCE-024
  it('lists Coach at focus=coaching for an owned coaching attempt, then Draft in progress once a coaching draft is saved', async () => {
    await start();
    const record = await submitHigh(h, 1);
    await assignToOps(record.id);
    expect(h.evaluation(record.id).coachingResponse?.savedAtIso ?? null).toBeNull();

    const coach = await oneItem('opsPersonnel', record.id, 'coach');
    expect(coach).toMatchObject({ kind: 'evaluation', waiting: false });
    expect(coach.entity).toEqual({ type: 'evaluation', id: record.id, focus: 'coaching' });
    expect(itemsWith(await items('opsPersonnel'), { entityId: record.id })).toHaveLength(1);
    await none('ops2', record.id);

    h.advance(MINUTE_MS);
    await actOk(h, 'opsPersonnel', record.id, 'saveCoachingDraft', { notes: COACHING_FIELDS.notes });
    expect(h.evaluation(record.id).coachingResponse.savedAtIso).not.toBeNull();
    const draft = await oneItem('opsPersonnel', record.id, 'coaching_draft_in_progress');
    expect(draft.entity.focus).toBe('coaching');
    expect(itemsWith(await items('opsPersonnel'), { entityId: record.id })).toHaveLength(1);

    // The offered action is allowed.
    await submitCoaching(record.id);
    expect(itemsWith(await items('opsPersonnel'), { entityId: record.id, waiting: false })).toEqual([]);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-010, UI-WORK-SOURCE-011, UI-WORK-API-013
  it('lists Revise coaching after a QA Lead return of coaching, until a coaching draft is saved', async () => {
    await start();
    const record = await coachingDelivered(1);
    h.advance(MINUTE_MS);
    await actOk(h, 'qaLead', record.id, 'returnCoaching', { reason: TEXTS.coachingReturnReason });
    const returned = h.evaluation(record.id);
    expect(returned.status).toBe('assigned_ops');
    expect(returned.coachingResponse?.savedAtIso ?? null).toBeNull();

    const revise = await oneItem('opsPersonnel', record.id, 'revise_coaching');
    expect(revise.entity).toEqual({ type: 'evaluation', id: record.id, focus: 'coaching' });
    // The Revise coaching reason is the QA Lead's coaching return reason.
    expect(revise.reason).toBe(TEXTS.coachingReturnReason);
    expect(itemsWith(await items('opsPersonnel'), { entityId: record.id })).toHaveLength(1);

    h.advance(MINUTE_MS);
    await actOk(h, 'opsPersonnel', record.id, 'saveCoachingDraft', { notes: COACHING_FIELDS.notes });
    await oneItem('opsPersonnel', record.id, 'coaching_draft_in_progress');
    expect(itemsWith(await items('opsPersonnel'), { entityId: record.id })).toHaveLength(1);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-026
  it('lists no closed evaluation, not even one the user still reads through accepted coaching they submitted', async () => {
    await start();
    const record = await coachingDelivered(1);
    h.advance(MINUTE_MS);
    await actOk(h, 'qaLead', record.id, 'acceptCoaching', { comment: TEXTS.acceptComment });
    expect(h.evaluation(record.id).status).toBe('closed');
    expect((await h.projection('opsPersonnel', record.id)).status).toBe(200);

    await none('opsPersonnel', record.id);
  }, TEST_MS);
});

describe('Operational Lead and missing-owner sources', () => {
  // @spec UI-WORK-SOURCE-014
  it('lists Follow up at focus=sla for an overdue assigned_ops evaluation the Operational Lead may reassign, and not for a QA Lead', async () => {
    await start();
    const record = await submitHigh(h, 1);
    await assignToOps(record.id);
    const attempt = h.openAttempt(record.id);
    await none('opsLead', record.id);

    h.setClock(later(attempt.deadlineIso));
    for (const key of ['opsLead', 'opsLead2', 'multi']) {
      const item = await oneItem(key, record.id, 'follow_up');
      expect(item.entity).toEqual({ type: 'evaluation', id: record.id, focus: 'sla' });
      expect(await h.allowedActionKeys(key, record.id)).toContain('reassignSlaOwner');
    }
    expect(itemsWith(await items('qaLead'), { entityId: record.id, verb: 'follow_up' })).toEqual([]);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-007
  it('lists Assign owner at focus=sla for a missing owner from the current directory, whatever the owner episodes say', async () => {
    await start();
    const record = await submitHigh(h, 1);
    await assignToOps(record.id);
    const attempt = h.openAttempt(record.id);
    const openEpisodes = () => h.records('slaOwnerEpisodes').filter((e) => e.attemptId === attempt.id && e.endedAtIso === null);

    for (const key of ['qaLead', 'opsLead', 'admin']) expect(itemsWith(await items(key), { kind: 'sla_missing_owner' }), key).toEqual([]);

    // A store edit: no action, no scan, so no owner episode exists yet.
    await deactivateByStoreEdit(h, 'opsPersonnel');
    expect(openEpisodes()).toEqual([]);
    for (const key of ['qaLead', 'opsLead', 'admin']) {
      const item = await oneItem(key, record.id, 'assign_owner');
      expect(item).toMatchObject({ kind: 'sla_missing_owner', waiting: false, title: record.id });
      expect(item.entity).toEqual({ type: 'evaluation', id: record.id, focus: 'sla' });
      expect(item.sla).toMatchObject({ attemptId: attempt.id, missingOwnerReason: 'user_inactive' });
      expect(await h.allowedActionKeys(key, record.id)).toContain('reassignSlaOwner');
    }
    expect(itemsWith(await items('director'), { kind: 'sla_missing_owner' })).toEqual([]);

    // The scan opens an episode; restaffing by a store edit clears the item while the episode stays open.
    h.advance(MINUTE_MS);
    await h.runJob('sla.scan', { kind: 'manual' });
    expect(openEpisodes()).toHaveLength(1);
    await reactivateByStoreEdit(h, 'opsPersonnel');
    expect(openEpisodes()).toHaveLength(1);
    for (const key of ['qaLead', 'opsLead', 'admin']) expect(itemsWith(await items(key), { kind: 'sla_missing_owner' }), key).toEqual([]);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-007, UI-WORK-SOURCE-024
  it('lists no Assign owner for a missing owner the caller may not reassign: an empty QA Lead pool for an Operational Lead', async () => {
    await start();
    const record = await submitHigh(h, 1);
    expect(h.openAttempt(record.id).stageType).toBe('qa_lead_review');
    await deactivateByStoreEdit(h, 'qaLead');
    await deactivateByStoreEdit(h, 'qaLead2');

    const admin = await oneItem('admin', record.id, 'assign_owner');
    expect(admin.sla).toMatchObject({ stageType: 'qa_lead_review', missingOwnerReason: 'pool_empty' });
    expect(await h.allowedActionKeys('admin', record.id)).toContain('reassignSlaOwner');
    for (const key of ['opsLead', 'opsLead2']) {
      expect(await h.allowedActionKeys(key, record.id), key).not.toContain('reassignSlaOwner');
      expect(itemsWith(await items(key), { entityId: record.id, kind: 'sla_missing_owner' }), key).toEqual([]);
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-013, UI-WORK-SOURCE-016, UI-WORK-SOURCE-021, RECUR-UI-021, UI-WORK-API-012
  it('lists Log completion evidence for Operational Leads and Review routed case for Program Directors on a routed case', async () => {
    await start();
    for (const n of [0, 1, 2]) {
      h.advance(MINUTE_MS);
      const submitted = await submitWithFlags(await h.as('qas'), h.fixture, { mrn: mrn(n), encounterLocal: encounterLocal(n), flags: ['RF-03'] });
      h.advance(MINUTE_MS);
      await validate(h, submitted.id);
    }
    const avery = h.fixture.careNavigators.avery.id;
    const record = h.records('recurrenceCases').find((c) => c.programCode === 'HAVEN' && c.careNavigatorId === avery && c.flagCode === 'RF-03');
    expect(record).toMatchObject({ status: 'open', requiredActionKey: 'formal_retraining' });

    // Open: neither role has an item yet.
    for (const key of ['opsLead', 'director']) await none(key, record.id);

    await caseActionOk(h, 'qaLead', record.id, 'logAction', { note: CASE_NOTES.action });
    await caseActionOk(h, 'qaLead', record.id, 'route', {});
    expect(h.records('recurrenceCases').find((c) => c.id === record.id).status).toBe('routed');

    for (const key of ['opsLead', 'opsLead2', 'multi']) {
      const keys = (await h.caseRead(key, record.id)).body.data.allowedActions.map((a) => a.action);
      expect(keys, key).toContain('logAction');
      const item = await oneItem(key, record.id, 'log_completion_evidence');
      expect(item).toMatchObject({ kind: 'recurrence_case', waiting: false });
      expect(item.context).toEqual({ careNavigatorId: record.careNavigatorId, programCode: record.programCode });
      expect(item.entity).toEqual({ type: 'recurrence_case', id: record.id, focus: null });
    }
    for (const key of ['director', 'programDirector']) {
      const item = await oneItem(key, record.id, 'review_routed_case');
      // Attention only: not waiting, though the Program Director has no case action.
      expect(item.waiting).toBe(false);
      expect(item.context).toEqual({ careNavigatorId: record.careNavigatorId, programCode: record.programCode });
      expect((await h.caseRead(key, record.id)).body.data.allowedActions).toEqual([]);
      expect(item.entity).toEqual({ type: 'recurrence_case', id: record.id, focus: null });
    }
    const qaLeadKeys = (await h.caseRead('qaLead', record.id)).body.data.allowedActions;
    expect(itemsWith(await items('qaLead'), { entityId: record.id, verb: 'act_on_case' })).toHaveLength(qaLeadKeys.length > 0 ? 1 : 0);
    for (const key of ['qas', 'opsPersonnel', 'admin']) expect(itemsWith(await items(key), { kind: 'recurrence_case' }), key).toEqual([]);
  }, TEST_MS);
});

describe('Program Director sources', () => {
  // @spec UI-WORK-SOURCE-015, UI-WORK-SOURCE-021, UI-WORK-SOURCE-022
  it('lists Escalated: follow up with QA Leads at focus=sla for each QA Lead stage past its follow-up point, with no action for the Director', async () => {
    await start();
    const review = await submitHigh(h, 1);
    const verification = await coachingDelivered(2);
    const reviewAttempt = h.openAttempt(review.id);
    const verificationAttempt = h.openAttempt(verification.id);
    expect([reviewAttempt.stageType, verificationAttempt.stageType]).toEqual(['qa_lead_review', 'qa_lead_verification']);

    // Overdue but not yet escalated: no item.
    if (Date.parse(later(reviewAttempt.deadlineIso)) < Date.parse(reviewAttempt.followUpAtIso)) {
      h.setClock(later(reviewAttempt.deadlineIso));
      await none('director', review.id);
    }

    const last = [reviewAttempt.followUpAtIso, verificationAttempt.followUpAtIso].sort()[1];
    h.setClock(later(last));
    expect(idsWithVerb(await items('director'), 'escalated_follow_up')).toEqual([review.id, verification.id].sort());
    for (const id of [review.id, verification.id]) {
      const item = await oneItem('director', id, 'escalated_follow_up');
      expect(item.waiting).toBe(false);
      expect(item.sla.liveState).toBe('overdue_follow_up');
      expect(item.entity).toEqual({ type: 'evaluation', id, focus: 'sla' });
      expect(routeFor(item.entity)).toBe(`#/evaluations/${id}?focus=sla`);
      // The page opened at focus=sla offers the Director no action.
      const projection = await h.projection('director', id);
      expect(projection.status).toBe(200);
      expect(projection.body.data.allowedActions).toEqual([]);
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-017, UI-WORK-SOURCE-018, UI-WORK-API-012, UI-WORK-ROW-020
  it('lists Awaiting decision for the proposing Director and Decide for the Administrator on pending requests and change sets, with the subject, requester and request time in the context', async () => {
    await start();
    const request = await pendingCalendarRequest(h, 'director');
    const workload = h.records('breachCategories').find((c) => c.programCode === 'HAVEN' && c.label === 'Workload');
    const changeSet = await submittedWith(await h.as('director'), [{ op: 'rename', breachCategoryId: workload.id, label: 'Heavy workload' }]);
    expect(changeSet.status).toBe('pending_approval');
    const expected = [
      { id: request.id, kind: 'sla_configuration_request' },
      { id: changeSet.id, kind: 'breach_category_change_set' },
    ];

    const directorId = request.requestedByUserId;
    expect(changeSet.requestedByUserId).toBe(directorId);
    const contexts = {
      [request.id]: { programCode: 'HAVEN', subject: 'calendar', requestedByUserId: directorId, requestedAtIso: request.requestedAtIso },
      [changeSet.id]: { programCode: 'HAVEN', requestedByUserId: directorId },
    };

    for (const { id, kind } of expected) {
      const awaiting = await oneItem('director', id, 'awaiting_decision');
      expect(awaiting).toMatchObject({ kind, waiting: true, title: id, sla: null });
      expect(awaiting.context).toEqual(contexts[id]);
      expect(awaiting.entity).toEqual({ type: kind, id, focus: null });
      expect(routeFor(awaiting.entity)).not.toBeNull();

      const decide = await oneItem('admin', id, 'decide');
      expect(decide).toMatchObject({ kind, waiting: false });
      expect(decide.context).toEqual(contexts[id]);
      expect(decide.entity).toEqual({ type: kind, id, focus: null });
      await oneItem('admin2', id, 'decide');
      for (const key of ['programDirector', 'qaLead']) await none(key, id);
    }

    await approveScheduled(h, request);
    await none('director', request.id);
    await none('admin', request.id);
  }, TEST_MS);
});

describe('Administrator sources', () => {
  // @spec UI-WORK-SOURCE-019, IAM-SCOPE-010
  it('lists Finish setup for each user with no credential set or a program-scoped role with no programs', async () => {
    await start();
    const setupIds = async () => idsWithVerb(await items('admin'), 'finish_setup');

    expect(await setupIds()).toEqual([NOTIF_ACCOUNTS.unset.id]);
    await h.updateUser('qas2', { programCodes: [] });
    expect(await setupIds()).toEqual([NOTIF_ACCOUNTS.unset.id, NOTIF_ACCOUNTS.qas2.id].sort());

    const item = await oneItem('admin', NOTIF_ACCOUNTS.qas2.id, 'finish_setup');
    expect(item).toMatchObject({ kind: 'user_setup', waiting: false, sla: null });
    expect(item.entity).toEqual({ type: 'user', id: NOTIF_ACCOUNTS.qas2.id, focus: null });
    expect(routeFor(item.entity)).toBe(`#/users/${NOTIF_ACCOUNTS.qas2.id}`);
    expect(itemsWith(await items('qaLead'), { kind: 'user_setup' })).toEqual([]);

    await h.updateUser('qas2', { programCodes: ['HAVEN'] });
    expect(await setupIds()).toEqual([NOTIF_ACCOUNTS.unset.id]);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-027, UI-WORK-SOURCE-019, IAM-SCOPE-010
  it('leaves inactive users out of Finish setup, whatever their credential or programs, and lists them again once reactivated', async () => {
    await start();
    const setupIds = async () => idsWithVerb(await items('admin'), 'finish_setup');

    // The stored inactive account: a program-scoped role left with no programs.
    expect(NOTIF_ACCOUNTS.inactive.status).toBe('inactive');
    await h.updateUser('inactive', { programCodes: [] });
    // An active account with no programs, then made inactive; and the account with no credential, made inactive.
    await h.updateUser('qas2', { programCodes: [] });
    expect(await setupIds()).toEqual([NOTIF_ACCOUNTS.unset.id, NOTIF_ACCOUNTS.qas2.id].sort());
    await deactivateByStoreEdit(h, 'qas2');
    await deactivateByStoreEdit(h, 'unset');
    expect(await setupIds()).toEqual([]);

    await reactivateByStoreEdit(h, 'unset');
    await reactivateByStoreEdit(h, 'qas2');
    expect(await setupIds()).toEqual([NOTIF_ACCOUNTS.unset.id, NOTIF_ACCOUNTS.qas2.id].sort());
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-020
  it('lists one Check system health item opening #/admin/health exactly while DATA reports system health degraded', async () => {
    await start();
    expect((await h.health()).body.status).toBe('ok');
    expect(itemsWith(await items('admin'), { kind: 'system_health' })).toEqual([]);

    h.setDegraded(true);
    expect((await h.health()).body.status).toBe('degraded');
    const list = itemsWith(await items('admin'), { kind: 'system_health' });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ verb: 'check_system_health', waiting: false, sla: null, owner: null });
    expect(list[0].entity.type).toBe('system');
    expect(routeFor(list[0].entity)).toMatch(/^#\/admin\/health(\?|$)/);
    expect(itemsWith(await items('qaLead'), { kind: 'system_health' })).toEqual([]);

    h.setDegraded(false);
    expect(itemsWith(await items('admin'), { kind: 'system_health' })).toEqual([]);
  }, TEST_MS);
});
