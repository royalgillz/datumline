// @vitest-environment node
//
// API tests for the My Work read model (sub-slice 3a, area A7):
// POST /api/work-items/queries/myWork, its response contract, its IAM
// scoping, `meta.nextChangeAtIso`, and every role's list over the seeded
// store compared with what the owners' read functions say.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Work item read
// model; Sources per role; "Every item that is not `waiting` offers an action
// the server allows the actor now ... My Work never offers work the server
// would refuse"), docs/intent/data-platform/data-platform-design.md (Endpoint
// style: a query answers `200 { data, meta }`, never writes and takes no
// Idempotency-Key; Error envelope), decision G2 of
// docs/research/slice3/decisions-3.md (the work-verb keys), EVAL's read
// projection (GET /api/evaluations/:id `allowedActions` and `activeAttempt`,
// area A2 of the same sub-slice) and RECUR's case read
// (GET /api/recurrence-cases/:id `allowedActions`).
//
// Servers (work-test-server.js):
//   - startWorkServer: the production assembly plus `work` over the
//     prepareNotifStore document (programs HAVEN and OTHER, the NOTIF_ACCOUNTS
//     users), steps through the real actions;
//   - startSeededWorkServer over fullSeed(): the default seeded store (13
//     weeks of history, routed cases and pending governance), the
//     START-HERE.txt accounts, the clock at the seed anchor. Records are
//     selected from the store by query, never by a hard-coded ID.
//
// Reads where no design fixes the detail:
//   - "opening the evaluation page" with no focus named is an entity
//     reference with `focus` null;
//   - a WorkItem.context field "does not apply" when the record holds null
//     for it (a never-submitted draft has no score), so it is omitted;
//   - the title of an item about one record is that record's ID (evaluation
//     IDs are the display IDs `EV-<n>`);
//   - the owner of an item about an open attempt is that attempt's current
//     ownership entry (kind, user ID and name snapshot).
//
// Test data only: every name, email and MRN is fictional.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { isProgramScoped } from '../../../src/domain/capabilities.js';
import { attemptLiveState, openAttemptOf } from '../../../src/domain/sla.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { actOk, submitCriticalOther, submitHigh, TEXTS } from '../../helpers/server/notif-work-items.js';
import { submittedWith } from '../../helpers/server/sla-changeset-server.js';
import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_ROLE_KEYS } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import {
  ACTIONS_FOR_VERB,
  expectedOwnerOf,
  expectedSlaOf,
  idsWithVerb,
  itemsWith,
  keysDeep,
  MINUTE_MS,
  mrnStringsOf,
  NOTIF_ACCOUNTS,
  prepareWorkStore,
  REVIEW_DECISIONS,
  startSeededWorkServer,
  startWorkServer,
  VERIFICATION_DECISIONS,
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
});

afterAll(async () => {
  await closeAllTestServers();
});

async function start(opts = {}) {
  h = await startWorkServer({ document: prepared.document, fixture: prepared.fixture, ...opts });
  return h;
}

async function assignToOps(server, id, opsKey = 'opsPersonnel') {
  server.advance(MINUTE_MS);
  return actOk(server, 'qaLead', id, 'assignToOperations', { assignedOpsUserId: NOTIF_ACCOUNTS[opsKey].id, instructions: TEXTS.instructions });
}

const sortedKeys = (value) => Object.keys(value).sort();

describe('POST /api/work-items/queries/myWork: the query endpoint', () => {
  // @spec UI-WORK-API-001, UI-WORK-API-002, UI-WORK-API-006
  it('answers 200 with data.items and meta storeEpoch and storeRev, without an Idempotency-Key, and writes nothing', async () => {
    await start({ signIn: ['qas'] });
    const draft = await h.createDraftEvaluation('qas', 1);
    const client = await h.as('qas');
    // Read after the sign-in and the create, which write; the queries below must not.
    const storeRev = h.storeRev();
    const document = await h.readDocument();

    const res = await client.query('work-items', 'myWork', {});
    expect(res.status).toBe(200);
    expect(sortedKeys(res.body)).toEqual(['data', 'meta']);
    expect(sortedKeys(res.body.data)).toEqual(['items']);
    expect(Array.isArray(res.body.data.items)).toBe(true);
    expect(res.body.meta).toMatchObject({ storeEpoch: h.storeEpoch(), storeRev });
    expect(res.body.meta).toHaveProperty('nextChangeAtIso');
    expect(itemsWith(res.body.data.items, { entityId: draft.id })).toHaveLength(1);

    const again = await client.query('work-items', 'myWork', {});
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);

    expect(h.storeRev()).toBe(storeRev);
    expect(await h.readDocument()).toEqual(document);
  }, TEST_MS);

  // @spec UI-WORK-API-021
  it('refuses a body with any key with 422 VALIDATION_FAILED naming each key path, and sends no items', async () => {
    await start({ signIn: ['qaLead'] });
    await submitHigh(h, 1);
    const client = await h.as('qaLead');

    const one = await client.query('work-items', 'myWork', { programCode: 'HAVEN' });
    expectErrorEnvelope(one, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });

    const two = await client.query('work-items', 'myWork', { role: 'qa_lead', limit: 5 });
    expectErrorEnvelope(two, { status: 422, code: 'VALIDATION_FAILED', fields: ['limit', 'role'] });
    expect(JSON.stringify(two.body)).not.toContain('"items"');
  }, TEST_MS);

  // @spec UI-WORK-API-003
  it('runs inside the request pipeline: an anonymous request is 401 UNAUTHENTICATED', async () => {
    await start();
    const res = await h.anonymous().query('work-items', 'myWork', {});
    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED' });
  }, TEST_MS);

  // @spec UI-WORK-API-003, UI-WORK-SOURCE-007
  it('scopes every item to the caller programs before it is listed', async () => {
    await start();
    // OTHER has no QA Lead, so its Critical review attempt is owned by an empty pool.
    const other = await submitCriticalOther(h, 1);
    const haven = await submitHigh(h, 2);

    const qaLead = await h.itemsFor('qaLead');
    expect(itemsWith(qaLead, { entityId: other.id })).toEqual([]);
    expect(itemsWith(qaLead, { entityId: haven.id, verb: 'review' })).toHaveLength(1);
    for (const item of qaLead) if (item.context.programCode !== undefined) expect(item.context.programCode).toBe('HAVEN');

    const outsider = await h.itemsFor('outsider');
    expect(itemsWith(outsider, { entityId: other.id, verb: 'awaiting_qa_review' })).toHaveLength(1);
    expect(itemsWith(outsider, { entityId: haven.id })).toEqual([]);

    const qas = await h.itemsFor('qas');
    expect(itemsWith(qas, { entityId: other.id })).toEqual([]);

    // The Administrator has every program: the empty OTHER pool is a missing owner there.
    const admin = await h.itemsFor('admin');
    const missing = itemsWith(admin, { entityId: other.id, kind: 'sla_missing_owner' });
    expect(missing).toHaveLength(1);
    expect(missing[0].sla.missingOwnerReason).toBe('pool_empty');
  }, TEST_MS);
});

describe('the WorkItem contract', () => {
  // @spec UI-WORK-API-005, IAM-MRN-004
  it('sends no MRN, masked or full, to any role', async () => {
    await start();
    await h.createDraftEvaluation('qas', 1);
    await submitHigh(h, 2);
    const assigned = await submitHigh(h, 3);
    await assignToOps(h, assigned.id);
    const mrns = mrnStringsOf(h.records('evaluations'));
    expect(mrns.length).toBeGreaterThan(0);

    for (const key of ['qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'admin']) {
      const res = await h.myWork(key);
      expect(res.status, key).toBe(200);
      const keys = keysDeep(res.body);
      expect(keys.has('mrn'), key).toBe(false);
      expect(keys.has('mrnMasked'), key).toBe(false);
      for (const value of mrns) expect(res.text.includes(value), `${key} response holds ${value}`).toBe(false);
    }
  }, TEST_MS);

  // @spec UI-WORK-API-007
  it('keeps each item key the same across refetches while the item is the same work, and never repeats a key', async () => {
    await start();
    const draft = await h.createDraftEvaluation('qas', 1);
    const submitted = await submitHigh(h, 2);

    const first = await h.itemsFor('qas');
    const second = await h.itemsFor('qas');
    expect(second).toEqual(first);

    // An unrelated write leaves the qas items' keys unchanged.
    await h.createDraftEvaluation('qas2', 3);
    const third = await h.itemsFor('qas');
    for (const id of [draft.id, submitted.id]) {
      expect(itemsWith(third, { entityId: id }).map((i) => i.key)).toEqual(itemsWith(first, { entityId: id }).map((i) => i.key));
    }
    for (const list of [first, third]) expect(new Set(list.map((i) => i.key)).size).toBe(list.length);
  }, TEST_MS);

  // @spec UI-WORK-API-008, UI-WORK-API-009, UI-WORK-API-010, UI-WORK-API-011, UI-WORK-API-012, UI-WORK-API-013, UI-WORK-API-014, UI-WORK-API-015, UI-WORK-API-016, UI-WORK-API-017, UI-WORK-API-018
  it('fills kind, verb, entity, title, context, reason, sla, owner, instants and waiting for evaluation items from the record', async () => {
    await start();
    const withAttempt = await h.createDraftEvaluation('qas', 1);
    const noAttempt = await h.createDraftEvaluation('qas', 2, { encounter: false });
    const submitted = await submitHigh(h, 3);
    const now = h.nowIso();
    const directory = h.directory();

    for (const key of ['qas', 'qaLead']) {
      const items = await h.itemsFor(key);
      expect(items.length, key).toBeGreaterThan(0);
      for (const item of items) {
        expect(workItemProblems(item), key).toEqual([]);
        if (item.kind !== 'evaluation') continue;
        const record = h.evaluation(item.entity.id);
        expect(item.entity.type).toBe('evaluation');
        expect(item.title).toBe(record.id);

        const expectedContext = {
          careNavigatorId: record.content.careNavigatorId,
          careNavigatorNameSnapshot: record.content.careNavigatorNameSnapshot,
          programCode: record.programCode,
          scoreClassification: record.scoreClassification,
          score: record.score,
          effectiveSeverity: record.effectiveSeverity,
        };
        expect(item.context).toEqual(Object.fromEntries(Object.entries(expectedContext).filter(([, v]) => v !== null && v !== undefined)));

        expect(item.sla).toEqual(expectedSlaOf(record, now, directory));
        const owner = expectedOwnerOf(record);
        if (owner === null) expect(item.owner).toBeNull();
        else expect(item.owner).toEqual(owner);
        expect(Date.parse(item.createdAtIso)).toBeLessThanOrEqual(Date.parse(item.updatedAtIso));
      }
    }

    const qas = await h.itemsFor('qas');
    const [draftItem] = itemsWith(qas, { entityId: withAttempt.id });
    expect(draftItem.sla).not.toBeNull();
    expect(draftItem.context.score).toBeUndefined();
    const [bare] = itemsWith(qas, { entityId: noAttempt.id });
    expect(bare.sla).toBeNull();
    expect(bare.owner).toBeNull();
    const [waiting] = itemsWith(qas, { entityId: submitted.id });
    expect(waiting.waiting).toBe(true);
    expect(waiting.context).toMatchObject({ score: submitted.score, scoreClassification: 'high' });
    // A pool-owned review: the owner is the QA Lead role, with no user.
    const [review] = itemsWith(await h.itemsFor('qaLead'), { entityId: submitted.id, verb: 'review' });
    expect(review.owner).toMatchObject({ kind: 'role_pool', userId: null, role: 'qa_lead' });
  }, TEST_MS);

  // @spec UI-WORK-API-013
  it('carries the return reason on a rework item and the Operations instructions on a coaching item, each as one line', async () => {
    await start();
    const returned = await submitHigh(h, 1);
    h.advance(MINUTE_MS);
    await actOk(h, 'qaLead', returned.id, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: [{ code: 'rating_too_low', target: null }] });
    const assigned = await submitHigh(h, 2);
    await assignToOps(h, assigned.id);

    const [rework] = itemsWith(await h.itemsFor('qas'), { entityId: returned.id, verb: 'rework' });
    expect(rework.reason).toBe(TEXTS.returnReason);
    const [coach] = itemsWith(await h.itemsFor('opsPersonnel'), { entityId: assigned.id, verb: 'coach' });
    expect(coach.reason).toBe(TEXTS.instructions);
  }, TEST_MS);

  // @spec UI-WORK-API-013
  it('carries the governance request summary as one line, and no reason where none applies', async () => {
    await start();
    const draft = await h.createDraftEvaluation('qas', 1);
    const [cont] = itemsWith(await h.itemsFor('qas'), { entityId: draft.id, verb: 'continue_draft' });
    expect(cont.reason).toBeNull();

    const workload = h.records('breachCategories').find((c) => c.programCode === 'HAVEN' && c.label === 'Workload');
    const changeSet = await submittedWith(await h.as('director'), [{ op: 'rename', breachCategoryId: workload.id, label: 'Heavy workload' }], {
      requestReason: 'Line one.  \n  Line two.',
    });
    expect(changeSet.requestReason).toContain('\n');
    const [decide] = itemsWith(await h.itemsFor('admin'), { entityId: changeSet.id, verb: 'decide' });
    expect(decide.reason).toBe('Line one. Line two.');
    const [awaiting] = itemsWith(await h.itemsFor('director'), { entityId: changeSet.id, verb: 'awaiting_decision' });
    expect(awaiting.reason).toBe('Line one. Line two.');
  }, TEST_MS);

  // @spec UI-WORK-API-019
  it('matches items to the caller by user ID, never by display name', async () => {
    await start();
    await h.updateUser('qas2', { name: NOTIF_ACCOUNTS.qas.name });
    const mine = await h.createDraftEvaluation('qas', 1);
    const theirs = await h.createDraftEvaluation('qas2', 2);
    expect(h.evaluation(theirs.id).qasNameSnapshot).toBe(h.evaluation(mine.id).qasNameSnapshot);

    expect(idsWithVerb(await h.itemsFor('qas'), 'continue_draft')).toEqual([mine.id]);
    expect(idsWithVerb(await h.itemsFor('qas2'), 'continue_draft')).toEqual([theirs.id]);
  }, TEST_MS);
});

describe('meta.nextChangeAtIso', () => {
  // @spec UI-WORK-API-020
  it('is null for a QAS, whose items never enter or leave the list on a deadline', async () => {
    await start();
    await h.createDraftEvaluation('qas', 1);
    const res = await h.myWork('qas');
    expect(res.status).toBe(200);
    expect(res.body.meta.nextChangeAtIso).toBeNull();
  }, TEST_MS);

  // @spec UI-WORK-API-020, UI-WORK-SOURCE-014
  it('is the deadline at which an Operational Lead Follow up item appears, then null once it has appeared', async () => {
    await start();
    const record = await submitHigh(h, 1);
    await assignToOps(h, record.id);
    const attempt = h.openAttempt(record.id);
    expect(attempt.stageType).toBe('ops_coaching');

    const before = await h.myWork('opsLead');
    expect(before.body.meta.nextChangeAtIso).toBe(attempt.deadlineIso);
    expect(itemsWith(before.body.data.items, { entityId: record.id, verb: 'follow_up' })).toEqual([]);

    h.setClock(new Date(Date.parse(attempt.deadlineIso) + MINUTE_MS).toISOString());
    const after = await h.myWork('opsLead');
    expect(itemsWith(after.body.data.items, { entityId: record.id, verb: 'follow_up' })).toHaveLength(1);
    expect(after.body.meta.nextChangeAtIso).toBeNull();
  }, TEST_MS);

  // @spec UI-WORK-API-020, UI-WORK-SOURCE-015
  it('is the follow-up instant at which a Program Director escalation item appears', async () => {
    await start();
    const record = await submitHigh(h, 1);
    const attempt = h.openAttempt(record.id);
    expect(attempt.stageType).toBe('qa_lead_review');

    const before = await h.myWork('director');
    expect(before.body.meta.nextChangeAtIso).toBe(attempt.followUpAtIso);

    h.setClock(new Date(Date.parse(attempt.followUpAtIso) + MINUTE_MS).toISOString());
    const after = await h.myWork('director');
    expect(itemsWith(after.body.data.items, { entityId: record.id, verb: 'escalated_follow_up' })).toHaveLength(1);
    expect(after.body.meta.nextChangeAtIso).toBeNull();
  }, TEST_MS);

  // @spec UI-WORK-API-020, UI-WORK-SOURCE-025
  it('is the deadline of a QAS stage for a QA Lead, and null when only a review is open', async () => {
    await start();
    const submitted = await submitHigh(h, 1);
    expect(submitted.status).toBe('submitted');
    const onlyReview = await h.myWork('qaLead');
    expect(onlyReview.body.meta.nextChangeAtIso).toBeNull();

    const draft = await h.createDraftEvaluation('qas', 2);
    const attempt = h.openAttempt(draft.id);
    expect(attempt.stageType).toBe('qas_submission');
    const withDraft = await h.myWork('qaLead');
    expect(withDraft.body.meta.nextChangeAtIso).toBe(attempt.deadlineIso);
  }, TEST_MS);

  // @spec UI-WORK-API-020
  it('is the earliest qualifying instant when several items are pending', async () => {
    await start();
    // QA Lead: two QAS drafts some business hours apart; the earlier deadline is the first stored.
    const first = await h.createDraftEvaluation('qas', 1);
    h.advance(120 * MINUTE_MS);
    const second = await h.createDraftEvaluation('qas', 2);
    const [d1, d2] = [h.openAttempt(first.id).deadlineIso, h.openAttempt(second.id).deadlineIso];
    expect(Date.parse(d1)).toBeLessThan(Date.parse(d2));
    expect((await h.myWork('qaLead')).body.meta.nextChangeAtIso).toBe(d1);

    // Operational Lead: the evaluation stored first is assigned last, so the earlier deadline is the second stored.
    const x = await submitHigh(h, 3);
    const y = await submitHigh(h, 4);
    await assignToOps(h, y.id);
    h.advance(120 * MINUTE_MS);
    await assignToOps(h, x.id);
    const [dx, dy] = [h.openAttempt(x.id).deadlineIso, h.openAttempt(y.id).deadlineIso];
    expect(Date.parse(dy)).toBeLessThan(Date.parse(dx));
    expect((await h.myWork('opsLead')).body.meta.nextChangeAtIso).toBe(dy);
  }, TEST_MS);
});

// ---------------------------------------------------------------------------
// Every role over the seeded store

const ROLE_VERBS = Object.freeze({
  qas: ['continue_draft', 'rework', 'awaiting_qa_review'],
  qa_lead: ['review', 'verify_coaching', 'follow_up', 'act_on_case', 'assign_owner', 'with_operations'],
  ops_personnel: ['coach', 'revise_coaching', 'coaching_draft_in_progress', 'awaiting_verification'],
  ops_lead: ['assign_owner', 'log_completion_evidence', 'follow_up'],
  program_director: ['escalated_follow_up', 'review_routed_case', 'awaiting_decision'],
  administrator: ['assign_owner', 'decide', 'finish_setup', 'check_system_health'],
});

const ATTENTION_ONLY = new Set(['escalated_follow_up', 'review_routed_case']);

describe('over the seeded store', () => {
  let seeded;
  const listOf = new Map();

  beforeAll(async () => {
    seeded = await startSeededWorkServer({ run: await fullSeed() });
    for (const role of SEEDED_ROLE_KEYS) {
      const res = await seeded.myWorkAs(role);
      if (res.status !== 200) throw new Error(`My Work of ${role} answered ${res.status}: ${res.text}`);
      listOf.set(role, res.body.data.items);
    }
  }, SEED_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await seeded?.close();
  });

  const evaluations = () => seeded.records('evaluations');
  const live = (record) => {
    const open = openAttemptOf(record);
    return open ? attemptLiveState(open, seeded.nowIso()) : null;
  };
  async function me(role) {
    const session = await seeded.sessionFor(role);
    return seeded.records('users').find((u) => u.id === session.user.id);
  }
  async function actionKeys(role, id) {
    const res = await seeded.projectionAs(role, id);
    return res.status === 200 ? res.body.data.allowedActions.map((entry) => entry.action) : [];
  }
  async function caseActionKeys(role, id) {
    const res = await seeded.caseAs(role, id);
    return res.status === 200 ? res.body.data.allowedActions.map((entry) => entry.action) : [];
  }

  // @spec UI-WORK-API-005, UI-WORK-API-006, UI-WORK-API-007, UI-WORK-API-008, UI-WORK-API-009, UI-WORK-API-010, UI-WORK-API-013, UI-WORK-API-014, UI-WORK-API-015, UI-WORK-API-016, UI-WORK-API-017, UI-WORK-API-018, RECUR-UI-021
  it.each(SEEDED_ROLE_KEYS)('gives %s only its own item kinds and verbs, each a conforming WorkItem with no MRN', async (role) => {
    const items = listOf.get(role);
    const now = seeded.nowIso();
    const directory = seeded.directory();
    const mrns = mrnStringsOf(evaluations());
    const text = JSON.stringify(items);

    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    for (const item of items) {
      expect(workItemProblems(item)).toEqual([]);
      expect(ROLE_VERBS[role], `${role} got ${item.verb}`).toContain(item.verb);
      if (item.kind === 'evaluation' || item.kind === 'sla_missing_owner') {
        const record = evaluations().find((e) => e.id === item.entity.id);
        expect(record, item.key).toBeTruthy();
        expect(item.sla).toEqual(expectedSlaOf(record, now, directory));
      } else {
        expect(item.sla, item.key).toBeNull();
      }
    }
    expect(keysDeep(items).has('mrn')).toBe(false);
    expect(keysDeep(items).has('mrnMasked')).toBe(false);
    for (const value of mrns) expect(text.includes(value), `${role} items hold ${value}`).toBe(false);

    // Recurrence case items only as UI-WORK defines them (RECUR-UI-021).
    const caseVerbs = new Set(itemsWith(items, { kind: 'recurrence_case' }).map((i) => i.verb));
    const allowedCaseVerbs = { qa_lead: ['act_on_case'], ops_lead: ['log_completion_evidence'], program_director: ['review_routed_case'] }[role] ?? [];
    for (const verb of caseVerbs) expect(allowedCaseVerbs).toContain(verb);
  }, TEST_MS);

  // @spec UI-WORK-API-004, UI-WORK-SOURCE-021, UI-WORK-SOURCE-024
  it.each(SEEDED_ROLE_KEYS)('offers %s no non-waiting item without an action the owner allows now', async (role) => {
    for (const item of listOf.get(role)) {
      if (item.waiting || ATTENTION_ONLY.has(item.verb)) continue;
      const expected = ACTIONS_FOR_VERB[item.verb];
      if (item.kind === 'evaluation' || item.kind === 'sla_missing_owner') {
        const keys = await actionKeys(role, item.entity.id);
        expect(keys.some((k) => expected.includes(k)), `${item.key} offers ${item.verb} with allowedActions ${keys.join(', ')}`).toBe(true);
      } else if (item.kind === 'recurrence_case') {
        const keys = await caseActionKeys(role, item.entity.id);
        if (expected) expect(keys.some((k) => expected.includes(k)), item.key).toBe(true);
        else expect(keys.length, item.key).toBeGreaterThan(0);
      } else {
        expect(role, `${item.key} is a ${item.kind} item`).toBe('administrator');
      }
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-001, UI-WORK-SOURCE-002, UI-WORK-SOURCE-003
  it('lists exactly the QAS drafts, reworks and submissions of the signed-in QAS', async () => {
    const user = await me('qas');
    const items = listOf.get('qas');
    const records = evaluations();
    const ownsOpen = (e, stage) => {
      const open = openAttemptOf(e);
      const entry = (open?.ownershipHistory ?? []).find((o) => o.releasedAtIso === null);
      return open?.stageType === stage && entry?.ownerUserId === user.id;
    };
    const ids = (list) => list.map((e) => e.id).sort();

    expect(idsWithVerb(items, 'continue_draft')).toEqual(ids(records.filter((e) => e.status === 'draft' && !e.deleted && e.assignedQasUserId === user.id)));
    expect(idsWithVerb(items, 'rework')).toEqual(ids(records.filter((e) => e.status === 'returned' && ownsOpen(e, 'qas_rework'))));
    expect(idsWithVerb(items, 'awaiting_qa_review')).toEqual(
      ids(records.filter((e) => e.status === 'submitted' && (e.qasUserId === user.id || e.assignedQasUserId === user.id))),
    );
    for (const item of itemsWith(items, { kind: 'evaluation' })) {
      expect(item.entity.focus, item.key).toBeNull();
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-004, UI-WORK-SOURCE-005, UI-WORK-SOURCE-008, UI-WORK-SOURCE-025, UI-WORK-API-004
  it('lists exactly the QA Lead reviews, verifications, follow-ups and evaluations with Operations the owners allow', async () => {
    const user = await me('qa_lead');
    const items = listOf.get('qa_lead');
    const inScope = evaluations().filter((e) => user.programCodes.includes(e.programCode) && !e.deleted);
    const want = { review: [], verify_coaching: [], follow_up: [] };
    for (const e of inScope) {
      if (e.status === 'submitted' && (await actionKeys('qa_lead', e.id)).some((k) => REVIEW_DECISIONS.includes(k))) want.review.push(e.id);
      if (e.status === 'coaching_delivered' && (await actionKeys('qa_lead', e.id)).some((k) => VERIFICATION_DECISIONS.includes(k))) want.verify_coaching.push(e.id);
      const open = openAttemptOf(e);
      if (open && ['qas_submission', 'qas_rework'].includes(open.stageType) && ['overdue', 'overdue_follow_up'].includes(live(e))) {
        if ((await actionKeys('qa_lead', e.id)).includes('reassignSlaOwner')) want.follow_up.push(e.id);
      }
    }
    expect(idsWithVerb(items, 'review')).toEqual(want.review.sort());
    expect(idsWithVerb(items, 'verify_coaching')).toEqual(want.verify_coaching.sort());
    expect(idsWithVerb(items, 'follow_up')).toEqual(want.follow_up.sort());
    expect(idsWithVerb(items, 'with_operations')).toEqual(inScope.filter((e) => e.status === 'assigned_ops').map((e) => e.id).sort());

    for (const item of itemsWith(items, { verb: 'review' })) expect(item.entity.focus).toBe('decision');
    for (const item of itemsWith(items, { verb: 'verify_coaching' })) expect(item.entity.focus).toBe('verification');
    for (const item of itemsWith(items, { verb: 'follow_up' })) expect(item.entity.focus).toBe('sla');
    for (const item of itemsWith(items, { verb: 'with_operations' })) expect(item.entity.focus).toBeNull();
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-006, UI-WORK-SOURCE-013, UI-WORK-SOURCE-016, RECUR-UI-021
  it('lists exactly the recurrence cases each lead role may act on or must review', async () => {
    for (const role of ['qa_lead', 'ops_lead', 'program_director']) {
      const user = await me(role);
      const cases = seeded.records('recurrenceCases').filter((c) => user.programCodes.includes(c.programCode));
      const expected = [];
      for (const c of cases) {
        if (role === 'program_director') {
          if (c.status === 'routed') expected.push(c.id);
          continue;
        }
        const keys = await caseActionKeys(role, c.id);
        if (role === 'qa_lead' && keys.length > 0) expected.push(c.id);
        if (role === 'ops_lead' && c.status === 'routed' && keys.includes('logAction')) expected.push(c.id);
      }
      const verb = { qa_lead: 'act_on_case', ops_lead: 'log_completion_evidence', program_director: 'review_routed_case' }[role];
      const items = itemsWith(listOf.get(role), { kind: 'recurrence_case' });
      expect(idsWithVerb(items, verb), role).toEqual(expected.sort());
      for (const item of items) {
        expect(item.entity).toEqual({ type: 'recurrence_case', id: item.entity.id, focus: null });
        expect(item.owner).toBeNull();
      }
    }
    for (const role of ['qas', 'ops_personnel', 'administrator']) {
      expect(itemsWith(listOf.get(role), { kind: 'recurrence_case' }), role).toEqual([]);
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-009, UI-WORK-SOURCE-010, UI-WORK-SOURCE-011, UI-WORK-SOURCE-012, UI-WORK-SOURCE-026
  it('lists exactly the coaching the Operational Personnel user owns and the coaching awaiting verification', async () => {
    const user = await me('ops_personnel');
    const items = listOf.get('ops_personnel');
    const records = evaluations();
    const owned = records.filter((e) => {
      const open = openAttemptOf(e);
      const entry = (open?.ownershipHistory ?? []).find((o) => o.releasedAtIso === null);
      return e.status === 'assigned_ops' && open?.stageType === 'ops_coaching' && entry?.ownerUserId === user.id;
    });
    const coachingIds = [...idsWithVerb(items, 'coach'), ...idsWithVerb(items, 'revise_coaching'), ...idsWithVerb(items, 'coaching_draft_in_progress')].sort();
    expect(coachingIds).toEqual(owned.map((e) => e.id).sort());
    expect(idsWithVerb(items, 'coaching_draft_in_progress')).toEqual(owned.filter((e) => e.coachingResponse?.savedAtIso).map((e) => e.id).sort());
    expect(idsWithVerb(items, 'awaiting_verification')).toEqual(
      records.filter((e) => e.status === 'coaching_delivered' && e.assignedOpsUserId === user.id).map((e) => e.id).sort(),
    );
    for (const item of items) {
      const record = records.find((e) => e.id === item.entity.id);
      expect(record.status, item.key).not.toBe('closed');
      expect(item.entity.focus).toBe(item.waiting ? null : 'coaching');
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-007, UI-WORK-SOURCE-014, UI-WORK-SOURCE-015, UI-WORK-API-004
  it('lists exactly the missing owners, Operations follow-ups and escalations the lead roles may act on', async () => {
    const directory = seeded.directory();
    const now = seeded.nowIso();
    for (const role of ['qa_lead', 'ops_lead', 'administrator']) {
      const user = await me(role);
      const expected = [];
      for (const e of evaluations()) {
        if (role !== 'administrator' && !user.programCodes.includes(e.programCode)) continue;
        const view = expectedSlaOf(e, now, directory);
        if (view?.missingOwnerReason && (await actionKeys(role, e.id)).includes('reassignSlaOwner')) expected.push(e.id);
      }
      const items = itemsWith(listOf.get(role), { kind: 'sla_missing_owner' });
      expect(idsWithVerb(items, 'assign_owner'), role).toEqual(expected.sort());
      for (const item of items) expect(item.entity).toMatchObject({ type: 'evaluation', focus: 'sla' });
    }

    const opsLead = await me('ops_lead');
    const followUps = [];
    for (const e of evaluations()) {
      if (e.status !== 'assigned_ops' || !opsLead.programCodes.includes(e.programCode)) continue;
      if (['overdue', 'overdue_follow_up'].includes(live(e)) && (await actionKeys('ops_lead', e.id)).includes('reassignSlaOwner')) followUps.push(e.id);
    }
    expect(idsWithVerb(listOf.get('ops_lead'), 'follow_up')).toEqual(followUps.sort());

    const director = await me('program_director');
    const escalated = evaluations()
      .filter((e) => director.programCodes.includes(e.programCode))
      .filter((e) => ['qa_lead_review', 'qa_lead_verification'].includes(openAttemptOf(e)?.stageType) && live(e) === 'overdue_follow_up')
      .map((e) => e.id);
    const directorItems = itemsWith(listOf.get('program_director'), { verb: 'escalated_follow_up' });
    expect(directorItems.map((i) => i.entity.id).sort()).toEqual(escalated.sort());
    for (const item of directorItems) {
      expect(item.waiting).toBe(false);
      expect(item.entity).toMatchObject({ type: 'evaluation', focus: 'sla' });
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-017, UI-WORK-SOURCE-018
  it('lists the pending governance proposals: awaiting decision for the proposing Program Director, decide for the Administrator', async () => {
    const director = await me('program_director');
    const pending = [
      ...seeded.records('slaConfigurationRequests').map((r) => ({ ...r, type: 'sla_configuration_request' })),
      ...seeded.records('breachCategoryChangeSets').map((r) => ({ ...r, type: 'breach_category_change_set' })),
    ].filter((r) => r.status === 'pending_approval');

    const decide = itemsWith(listOf.get('administrator'), { verb: 'decide' });
    expect(decide.map((i) => i.entity.id).sort()).toEqual(pending.map((r) => r.id).sort());
    for (const item of decide) {
      expect(item.waiting).toBe(false);
      expect(item.kind).toBe(pending.find((r) => r.id === item.entity.id).type);
      expect(item.entity.type).toBe(item.kind);
    }

    const awaiting = itemsWith(listOf.get('program_director'), { verb: 'awaiting_decision' });
    expect(awaiting.map((i) => i.entity.id).sort()).toEqual(pending.filter((r) => r.requestedByUserId === director.id).map((r) => r.id).sort());
    for (const item of awaiting) expect(item.waiting).toBe(true);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-019, UI-WORK-SOURCE-020, UI-WORK-SOURCE-027, IAM-SCOPE-010
  it('lists active users to finish setting up, and a system health item exactly while DATA reports degraded, for the Administrator', async () => {
    const users = seeded.records('users');
    const setup = itemsWith(listOf.get('administrator'), { kind: 'user_setup' });
    const ids = setup.map((i) => i.entity.id);
    const unscopedUsers = users.filter((u) => u.status === 'active' && isProgramScoped(u.role) && u.programCodes.length === 0).map((u) => u.id);
    for (const id of unscopedUsers) expect(ids).toContain(id);
    for (const item of setup) {
      const user = users.find((u) => u.id === item.entity.id);
      const noCredential = !user.credentialState.hasPassword && user.credentialState.linkedProviders.length === 0;
      expect(noCredential || (isProgramScoped(user.role) && user.programCodes.length === 0), item.key).toBe(true);
      expect(user.status, item.key).toBe('active');
      expect(item).toMatchObject({ verb: 'finish_setup', waiting: false, entity: { type: 'user', id: user.id } });
    }

    const health = await seeded.health();
    const healthItems = itemsWith(listOf.get('administrator'), { kind: 'system_health' });
    expect(healthItems).toHaveLength(health.body.status === 'degraded' ? 1 : 0);
  }, TEST_MS);
});
