// @vitest-environment node
// HTTP tests for access changes (sub-slice 10b, area B5; identity-access
// design: User Records and Lifecycle > Actions "Access-change preview",
// "Edit", "Deactivate", "Reactivate"; Access changes; How changes reach
// other components; User CSV Import, merges).
//
// Expected behavior:
//   - POST /api/users/queries/accessChangePreview { userId, role,
//     programCodes, status } writes nothing and returns the user's open work
//     that would fall outside the proposed access;
//   - open work is the user's active SLA attempts they own, drafts and
//     returned evaluations whose assignedQasUserId is the user, and
//     evaluations in assigned_ops whose assignedOpsUserId is the user;
//   - a program change counts only the work in programs the proposal drops;
//     a deactivation and a role change that removes the capability the work
//     depends on count all of it;
//   - `update` (role or programs) and `deactivate` take
//     confirmedOpenWorkIds[]; the server recomputes the affected work inside
//     the writer transaction and, when any recomputed item is missing from
//     the list, changes nothing and answers 422 ACCESS_CHANGE_NOT_CONFIRMED
//     with details.openWork [{ collection, id, programCode, kind }];
//   - promotion to administrator stores programCodes [] and records the
//     prior list in user.updated `changes`; a change from administrator to a
//     scoped role needs programCodes (422 VALIDATION_FAILED at
//     fields.programCodes), and [] yields the no-program state;
//   - IAM reassigns nothing: the evaluations and their attempts are as they
//     were;
//   - a commit that changes role, programCodes or status (edit,
//     deactivation, reactivation, import merge) hands NOTIF a recheck request
//     by recipient, { kind: 'recheck', recipientUserId }, in the same
//     transaction (the stub NOTIF records the requests with the
//     transaction's request ID). The closing effect on NOTIF's items is in
//     tests/api/notifications/user-change-recheck.test.js.
//
// Shapes the design fixes (Access changes; Decisions row "Open-work kinds"):
//   - the preview answers `{ userId, openWork: [{ collection, id,
//     programCode, kind }] }`, the same item shape as details.openWork;
//   - an open-work item's `collection` is `evaluations` and its `id` is the
//     evaluation's record ID; there is one item per evaluation, and `kind`
//     is one of OPEN_WORK_KINDS naming the first reason (`draft`,
//     `returned`, `coaching`, `sla_owner`);
//   - `update` and `deactivate` take their fields flat beside `baseVersion`
//     (`role`, `programCodes`, `name`, `reason`, `confirmedOpenWorkIds`).
// IAM-ACCESS-002's "every program when the proposed role is administrator"
// cannot be isolated by a test: every kind of open work depends on a
// capability only a scoped role holds, so a proposal of `administrator`
// always counts it under IAM-ACCESS-004.
//
// The server is startUserAdminServer (tests/helpers/server/user-admin-server.js,
// B2) with the Administrator signed in, the real IAM, MDATA, SLA and EVAL
// components and the stub NOTIF sibling (`server.notify`). Final location:
// tests/api/iam/access-changes.test.js (Vitest project "api").
// Test data only: every name, email and MRN below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { OPEN_WORK_KINDS } from '../../../src/domain/schemas/user.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { openAttemptOf, currentOwnerOf } from '../../helpers/server/eval-scenarios.js';
import { RETURN_CODES, TEXTS } from '../../helpers/server/eval-pipeline-server.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { csvBase64 } from '../../helpers/server/import-fixtures.js';
import { criticalOtherContent, highHavenContent, recheckByRecipient } from '../../helpers/server/notif-fixtures.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { startUserAdminServer } from '../../helpers/server/user-admin-server.js';

const A = IAM_TEST_ACCOUNTS;
const LONG = 180_000;
const REASSIGN_REASON = 'Covering the audit queue during a planned absence.';
const DEACTIVATION_REASON = 'Left the pilot team at the end of the quarter.';

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Helpers

async function dataOk(pending, status, what) {
  const res = await pending;
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** The committed evaluation (a deep copy). */
function evaluationOf(server, id) {
  const record = server.repo.get('evaluations', id);
  return record ? structuredClone(record) : undefined;
}

/** Creates a draft as an account: High HAVEN content, or Critical OTHER content (n 0 to 8, distinct per server). Resolves to its ID. */
async function draftAs(server, key, n, programCode = 'HAVEN') {
  const content = programCode === 'OTHER' ? criticalOtherContent(server.fixture, n) : highHavenContent(server.fixture, n);
  const data = await dataOk((await server.as(key)).create('evaluations', { programCode, content }), 201, `Creating draft ${n}`);
  return data.id;
}

/** Creates and submits a High HAVEN evaluation as an account in one create. Resolves to its ID. */
async function submittedAs(server, key, n) {
  const client = await server.as(key);
  const { configRevision } = await dataOk(client.query('programs', 'draftConfig', { programCode: 'HAVEN' }), 200, 'draftConfig');
  const body = { programCode: 'HAVEN', content: highHavenContent(server.fixture, n), submit: true, configRevision };
  const data = await dataOk(client.create('evaluations', body), 201, `Submitting evaluation ${n}`);
  return data.id;
}

/** An evaluation action as an account with the stored baseVersion; throws unless 200. */
async function actOk(server, key, id, name, inputs = {}) {
  const body = { baseVersion: evaluationOf(server, id).version, ...inputs };
  return dataOk((await server.as(key)).action('evaluations', id, name, body), 200, `${name} on ${id} as ${key}`);
}

/**
 * Open work of three users, all in HAVEN:
 *   qas: a draft and a returned evaluation (plus a submitted one waiting in the
 *     QA Lead pool and a closed one, neither of them the QAS's open work);
 *   opsPersonnel: an evaluation in assigned_ops;
 *   qaLead: a qa_lead_review attempt reassigned to the QA Lead by name.
 */
async function openWorkWorld(server) {
  const draft = await draftAs(server, 'qas', 1);
  const returned = await submittedAs(server, 'qas', 2);
  await actOk(server, 'qaLead', returned, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) });
  const inPool = await submittedAs(server, 'qas', 3);
  const closed = await submittedAs(server, 'qas', 4);
  await actOk(server, 'qaLead', closed, 'closeNotEscalated', { comment: TEXTS.closeComment });
  const coaching = await submittedAs(server, 'qas', 5);
  await actOk(server, 'qaLead', coaching, 'assignToOperations', { assignedOpsUserId: A.opsPersonnel.id, instructions: TEXTS.instructions });
  const reassigned = await submittedAs(server, 'qas', 6);
  const attempt = openAttemptOf(evaluationOf(server, reassigned));
  expect(attempt.stageType).toBe('qa_lead_review');
  await actOk(server, 'admin', reassigned, 'reassignSlaOwner', {
    attemptId: attempt.id,
    newOwner: { ownerKind: 'user', ownerUserId: A.qaLead.id },
    reason: REASSIGN_REASON,
  });

  expect(evaluationOf(server, draft)).toMatchObject({ status: 'draft', assignedQasUserId: A.qas.id });
  expect(evaluationOf(server, returned)).toMatchObject({ status: 'returned', assignedQasUserId: A.qas.id });
  expect(evaluationOf(server, coaching)).toMatchObject({ status: 'assigned_ops', assignedOpsUserId: A.opsPersonnel.id });
  expect(currentOwnerOf(openAttemptOf(evaluationOf(server, reassigned)))).toMatchObject({ ownerKind: 'user', ownerUserId: A.qaLead.id });
  return { draft, returned, inPool, closed, coaching, reassigned };
}

/** accessChangePreview for a user: the proposal defaults to the user's current access. Remembers the queried user for openWorkOf. */
async function preview(server, userId, proposal = {}) {
  const user = server.user(userId);
  const body = { userId, role: user.role, programCodes: [...user.programCodes], status: user.status, ...proposal };
  const res = await server.client.query('users', 'accessChangePreview', body);
  return { res, userId };
}

/** The open-work list of a preview: data is exactly { userId, openWork }, for the queried user, one item per evaluation. */
function openWorkOf({ res, userId }) {
  expect(res.status, res.text).toBe(200);
  const data = res.body.data;
  expect(data).toBeTypeOf('object');
  expect(Object.keys(data).sort()).toEqual(['openWork', 'userId']);
  expect(data.userId).toBe(userId);
  expect(Array.isArray(data.openWork)).toBe(true);
  for (const item of data.openWork) expectOpenWorkItem(item);
  expect(data.openWork).toHaveLength(idsOf(data.openWork).length);
  return data.openWork;
}

function expectOpenWorkItem(item) {
  expect(Object.keys(item).sort()).toEqual(['collection', 'id', 'kind', 'programCode']);
  expect(item.collection).toBe('evaluations');
  expect(typeof item.id).toBe('string');
  expect(OPEN_WORK_KINDS).toContain(item.kind);
}

/** The kind of each open-work item, by record ID. */
function kindsOf(items) {
  return Object.fromEntries(items.map((item) => [item.id, item.kind]));
}

/** The distinct record IDs of open-work items, sorted. */
function idsOf(items) {
  return [...new Set(items.map((item) => item.id))].sort();
}

/** The open-work IDs a preview returns, ready to send as confirmedOpenWorkIds. */
async function confirmedIds(server, userId, proposal) {
  return openWorkOf(await preview(server, userId, proposal)).map((item) => item.id);
}

/** A user action as the Administrator with the stored baseVersion. */
function userAction(server, userId, name, inputs = {}) {
  return server.client.action('users', userId, name, { baseVersion: server.user(userId).version, ...inputs });
}

/** The user.updated events of a user, in stored order. */
function userUpdated(server, userId) {
  return server.auditEventsFor(userId).filter((event) => event.action === 'user.updated');
}

/** The NOTIF requests the stub recorded in the transaction of one response. */
function requestsOf(server, res) {
  const requestId = res.headers['x-request-id'];
  expect(requestId).toBeTruthy();
  return server.notify.calls.filter((call) => call.requestId === requestId).flatMap((call) => call.requests);
}

/** A snapshot of what a refused commit must leave alone. */
function storeState(server, userId) {
  return { storeRev: server.repo.storeRev(), user: structuredClone(server.user(userId)), audit: server.auditEvents().length };
}

// ---------------------------------------------------------------------------

describe('accessChangePreview', () => {
  // @spec IAM-ADMIN-022, IAM-ACCESS-001, IAM-ACCESS-003
  it('returns each user\'s open work for a proposed deactivation, writing nothing', async () => {
    const server = await startUserAdminServer();
    const w = await openWorkWorld(server);
    const before = {
      storeRev: server.repo.storeRev(),
      audit: server.auditEvents().length,
      users: [A.qas, A.opsPersonnel, A.qaLead, A.director].map((a) => structuredClone(server.user(a.id))),
    };

    const qas = openWorkOf(await preview(server, A.qas.id, { status: 'inactive' }));
    expect(idsOf(qas)).toEqual([w.draft, w.returned].sort());
    // One item per evaluation, its kind naming the first reason.
    expect(qas).toHaveLength(2);
    expect(kindsOf(qas)).toEqual({ [w.draft]: 'draft', [w.returned]: 'returned' });
    for (const item of qas) expect(item.programCode).toBe('HAVEN');
    // Submitted work waiting in the QA Lead pool and closed work are not the QAS's open work.
    expect(idsOf(qas)).not.toContain(w.inPool);
    expect(idsOf(qas)).not.toContain(w.closed);

    expect(kindsOf(openWorkOf(await preview(server, A.opsPersonnel.id, { status: 'inactive' })))).toEqual({ [w.coaching]: 'coaching' });
    // The QA Lead owns only the attempt reassigned to them by name, not the pool's.
    expect(kindsOf(openWorkOf(await preview(server, A.qaLead.id, { status: 'inactive' })))).toEqual({ [w.reassigned]: 'sla_owner' });
    expect(openWorkOf(await preview(server, A.director.id, { status: 'inactive' }))).toEqual([]);

    expect(server.repo.storeRev()).toBe(before.storeRev);
    expect(server.auditEvents()).toHaveLength(before.audit);
    expect([A.qas, A.opsPersonnel, A.qaLead, A.director].map((a) => server.user(a.id))).toEqual(before.users);
  }, LONG);

  // @spec IAM-ACCESS-001
  it('counts only the active attempts a user owns by name, never a completed attempt they owned by name', async () => {
    const server = await startUserAdminServer();
    const w = await openWorkWorld(server);
    /** A qa_lead_review attempt reassigned to the QA Lead by name, then completed by the QA Lead's own decision. */
    const ownedThenCompleted = async (n, decision, inputs) => {
      const id = await submittedAs(server, 'qas', n);
      const attempt = openAttemptOf(evaluationOf(server, id));
      await actOk(server, 'admin', id, 'reassignSlaOwner', { attemptId: attempt.id, newOwner: { ownerKind: 'user', ownerUserId: A.qaLead.id }, reason: REASSIGN_REASON });
      await actOk(server, 'qaLead', id, decision, inputs);
      const completed = evaluationOf(server, id).slaAttempts.find((a) => a.id === attempt.id);
      expect(completed.closedAtIso, 'the attempt the QA Lead owned by name is closed').toBeTruthy();
      expect(completed.ownershipHistory.some((entry) => entry.ownerKind === 'user' && entry.ownerUserId === A.qaLead.id)).toBe(true);
      return id;
    };
    // Closed: no attempt is open any more.
    const closedByLead = await ownedThenCompleted(7, 'closeNotEscalated', { comment: TEXTS.closeComment });
    // Returned: the completed review attempt was the QA Lead's; the open QAS Rework attempt belongs to the QAS.
    const returnedByLead = await ownedThenCompleted(8, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) });

    expect(kindsOf(openWorkOf(await preview(server, A.qaLead.id, { status: 'inactive' })))).toEqual({ [w.reassigned]: 'sla_owner' });
    // The returned evaluation is the QAS's open work, by its assignedQasUserId.
    expect(kindsOf(openWorkOf(await preview(server, A.qas.id, { status: 'inactive' })))).toEqual({ [w.draft]: 'draft', [w.returned]: 'returned', [returnedByLead]: 'returned' });
    expect(idsOf(openWorkOf(await preview(server, A.qas.id, { status: 'inactive' })))).not.toContain(closedByLead);
  }, LONG);

  // @spec IAM-ADMIN-022
  it('returns nothing when the proposal keeps the user\'s current access', async () => {
    const server = await startUserAdminServer();
    await openWorkWorld(server);
    for (const account of [A.qas, A.opsPersonnel, A.qaLead]) {
      expect(openWorkOf(await preview(server, account.id))).toEqual([]);
    }
  }, LONG);

  // @spec IAM-ACCESS-002, IAM-ACCESS-005
  it('counts only the work in the programs a program change drops', async () => {
    const server = await startUserAdminServer();
    // Adding a program drops nothing, so an empty confirmation list is enough.
    expectActionEnvelope(await userAction(server, A.qas.id, 'update', { programCodes: ['HAVEN', 'OTHER'], confirmedOpenWorkIds: [] }));
    expect(server.user(A.qas.id).programCodes.slice().sort()).toEqual(['HAVEN', 'OTHER']);

    const haven = await draftAs(server, 'qas', 7, 'HAVEN');
    const other = await draftAs(server, 'qas', 8, 'OTHER');

    const dropHaven = openWorkOf(await preview(server, A.qas.id, { programCodes: ['OTHER'] }));
    expect(idsOf(dropHaven)).toEqual([haven]);
    for (const item of dropHaven) expect(item.programCode).toBe('HAVEN');

    const dropOther = openWorkOf(await preview(server, A.qas.id, { programCodes: ['HAVEN'] }));
    expect(idsOf(dropOther)).toEqual([other]);
    for (const item of dropOther) expect(item.programCode).toBe('OTHER');

    expect(openWorkOf(await preview(server, A.qas.id, { programCodes: ['OTHER', 'HAVEN'] }))).toEqual([]);
    expect(idsOf(openWorkOf(await preview(server, A.qas.id, { programCodes: [] })))).toEqual([haven, other].sort());
  }, LONG);

  // @spec IAM-ACCESS-004
  it('counts all the open work when a role change removes the capability it depends on, even with the programs kept', async () => {
    const server = await startUserAdminServer();
    const w = await openWorkWorld(server);

    // Drafts and returned work need evaluation.author, which only a QAS holds.
    expect(idsOf(openWorkOf(await preview(server, A.qas.id, { role: 'qa_lead', programCodes: ['HAVEN'] })))).toEqual([w.draft, w.returned].sort());
    // Coaching needs evaluation.coach, which only Operational Personnel hold.
    expect(idsOf(openWorkOf(await preview(server, A.opsPersonnel.id, { role: 'ops_lead', programCodes: ['HAVEN'] })))).toEqual([w.coaching]);
    // A qa_lead_review attempt needs evaluation.review, which only a QA Lead holds.
    expect(idsOf(openWorkOf(await preview(server, A.qaLead.id, { role: 'ops_lead', programCodes: ['HAVEN'] })))).toEqual([w.reassigned]);
  }, LONG);
});

describe('confirmation of affected open work', () => {
  // @spec IAM-ACCESS-005, IAM-ACCESS-006, IAM-ACCESS-007
  it('refuses a program change until every recomputed item is confirmed, then applies it', async () => {
    const server = await startUserAdminServer();
    const first = await draftAs(server, 'qas', 1);
    const proposal = { programCodes: ['OTHER'] };
    const previewed = await confirmedIds(server, A.qas.id, proposal);
    expect([...new Set(previewed)]).toEqual([first]);

    // No confirmation at all.
    let state = storeState(server, A.qas.id);
    let res = await userAction(server, A.qas.id, 'update', proposal);
    let error = expectErrorEnvelope(res, { status: 422, code: 'ACCESS_CHANGE_NOT_CONFIRMED' });
    error.details.openWork.forEach(expectOpenWorkItem);
    expect(idsOf(error.details.openWork)).toEqual([first]);
    expect(error.details.openWork.every((item) => item.programCode === 'HAVEN')).toBe(true);
    expect(storeState(server, A.qas.id)).toEqual(state);

    // New work opened after the preview: the server recomputes inside the transaction.
    const second = await draftAs(server, 'qas', 2);
    state = storeState(server, A.qas.id);
    res = await userAction(server, A.qas.id, 'update', { ...proposal, confirmedOpenWorkIds: previewed });
    error = expectErrorEnvelope(res, { status: 422, code: 'ACCESS_CHANGE_NOT_CONFIRMED' });
    expect(idsOf(error.details.openWork)).toEqual([first, second].sort());
    expect(storeState(server, A.qas.id)).toEqual(state);

    // The current list confirmed: the change commits.
    const current = error.details.openWork.map((item) => item.id);
    const before = server.user(A.qas.id);
    res = await userAction(server, A.qas.id, 'update', { ...proposal, confirmedOpenWorkIds: current });
    expectActionEnvelope(res, { changed: [{ collection: 'users', id: A.qas.id, version: before.version + 1 }] });
    expect(server.user(A.qas.id)).toMatchObject({ programCodes: ['OTHER'], version: before.version + 1 });
    expect(userUpdated(server, A.qas.id).at(-1).changes).toContainEqual({ field: 'programCodes', from: ['HAVEN'], to: ['OTHER'] });
  }, LONG);

  // @spec IAM-ACCESS-003, IAM-ACCESS-005, IAM-ACCESS-006, IAM-ACCESS-007
  it('refuses a deactivation that leaves any open work unconfirmed, and ignores confirmed work that ended before the commit', async () => {
    const server = await startUserAdminServer();
    const haven = await draftAs(server, 'qas', 1);
    const ended = await draftAs(server, 'qas', 2);
    const previewed = await confirmedIds(server, A.qas.id, { status: 'inactive' });
    expect([...new Set(previewed)].sort()).toEqual([haven, ended].sort());

    // A partial list is refused, naming every current item.
    const state = storeState(server, A.qas.id);
    const partial = previewed.filter((id) => id !== ended);
    const refused = await userAction(server, A.qas.id, 'deactivate', { reason: DEACTIVATION_REASON, confirmedOpenWorkIds: partial });
    const error = expectErrorEnvelope(refused, { status: 422, code: 'ACCESS_CHANGE_NOT_CONFIRMED' });
    expect(idsOf(error.details.openWork)).toEqual([haven, ended].sort());
    expect(storeState(server, A.qas.id)).toEqual(state);
    expect(server.user(A.qas.id).status).toBe('active');

    // One draft is deleted after the preview; the stale list still covers the recomputed work.
    await actOk(server, 'qas', ended, 'deleteDraft');
    const res = await userAction(server, A.qas.id, 'deactivate', { reason: DEACTIVATION_REASON, confirmedOpenWorkIds: previewed });
    expectActionEnvelope(res, { changed: [{ collection: 'users', id: A.qas.id }] });
    expect(server.user(A.qas.id)).toMatchObject({ status: 'inactive', deactivation: { reason: DEACTIVATION_REASON, byUserId: A.admin.id } });
  }, LONG);
});

describe('role changes to and from Administrator', () => {
  // @spec IAM-ACCESS-009, IAM-ACCESS-010, IAM-ACCESS-011
  it('stores no programs on promotion, records the prior list, and needs programCodes on the way back', async () => {
    const server = await startUserAdminServer();
    const before = server.user(A.opsLead.id);
    expect(before.programCodes).toEqual(['HAVEN']);

    const promoted = await userAction(server, A.opsLead.id, 'update', { role: 'administrator', confirmedOpenWorkIds: [] });
    expectActionEnvelope(promoted, { changed: [{ collection: 'users', id: A.opsLead.id, version: before.version + 1 }] });
    expect(server.user(A.opsLead.id)).toMatchObject({ role: 'administrator', programCodes: [] });
    const promotion = userUpdated(server, A.opsLead.id).at(-1);
    expect(promotion.changes).toContainEqual({ field: 'programCodes', from: ['HAVEN'], to: [] });
    expect(promotion.changes).toContainEqual({ field: 'role', from: 'ops_lead', to: 'administrator' });

    // Back to a scoped role without programCodes: refused, nothing changes.
    const state = storeState(server, A.opsLead.id);
    const missing = await userAction(server, A.opsLead.id, 'update', { role: 'ops_lead', confirmedOpenWorkIds: [] });
    const error = expectErrorEnvelope(missing, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields)).toContain('programCodes');
    expect(storeState(server, A.opsLead.id)).toEqual(state);

    // With an empty list: accepted, the user is left in the no-program state.
    const demoted = await userAction(server, A.opsLead.id, 'update', { role: 'ops_lead', programCodes: [], confirmedOpenWorkIds: [] });
    expectActionEnvelope(demoted, { changed: [{ collection: 'users', id: A.opsLead.id }] });
    expect(server.user(A.opsLead.id)).toMatchObject({ role: 'ops_lead', programCodes: [], status: 'active' });
    const read = await server.client.get(`/api/users/${A.opsLead.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ role: 'ops_lead', programCodes: [], status: 'active' });
  }, LONG);
});

describe('no reassignment', () => {
  // @spec IAM-ACCESS-012
  it('leaves every evaluation and attempt owner as it was when role, program and status changes commit', async () => {
    const server = await startUserAdminServer();
    const w = await openWorkWorld(server);
    const ids = Object.values(w);
    const before = ids.map((id) => evaluationOf(server, id));

    const changes = [
      [A.qas.id, 'deactivate', { reason: DEACTIVATION_REASON }, { status: 'inactive' }],
      [A.opsPersonnel.id, 'update', { role: 'ops_lead', programCodes: ['HAVEN'] }, { role: 'ops_lead', programCodes: ['HAVEN'] }],
      [A.qaLead.id, 'update', { programCodes: ['OTHER'] }, { programCodes: ['OTHER'] }],
    ];
    for (const [userId, name, inputs, proposal] of changes) {
      const confirmedOpenWorkIds = await confirmedIds(server, userId, proposal);
      expect(confirmedOpenWorkIds.length).toBeGreaterThan(0);
      const res = await userAction(server, userId, name, { ...inputs, confirmedOpenWorkIds });
      const body = expectActionEnvelope(res);
      expect(body.effects.created).toEqual([]);
      for (const ref of body.effects.changed) expect(ref.collection).toBe('users');
    }

    expect(ids.map((id) => evaluationOf(server, id))).toEqual(before);
    expect(evaluationOf(server, w.draft).assignedQasUserId).toBe(A.qas.id);
    expect(currentOwnerOf(openAttemptOf(evaluationOf(server, w.draft)))).toMatchObject({ ownerUserId: A.qas.id });
    expect(evaluationOf(server, w.coaching).assignedOpsUserId).toBe(A.opsPersonnel.id);
    expect(currentOwnerOf(openAttemptOf(evaluationOf(server, w.reassigned)))).toMatchObject({ ownerUserId: A.qaLead.id });
  }, LONG);
});

describe('NOTIF recheck request by recipient', () => {
  // @spec IAM-ACCESS-013, NOTIF-REQ-013
  it('hands NOTIF a recheck naming the user in the transaction of every role, program or status change, and none for a name edit', async () => {
    const server = await startUserAdminServer();
    const cases = [
      ['role', A.director.id, 'update', { role: 'qa_lead', programCodes: ['HAVEN'], confirmedOpenWorkIds: [] }],
      ['programs', A.qaLead.id, 'update', { programCodes: ['HAVEN', 'OTHER'], confirmedOpenWorkIds: [] }],
      ['deactivation', A.outsider.id, 'deactivate', { reason: DEACTIVATION_REASON, confirmedOpenWorkIds: [] }],
      ['reactivation', A.inactive.id, 'reactivate', {}],
    ];
    for (const [what, userId, name, inputs] of cases) {
      const res = await userAction(server, userId, name, inputs);
      expect(res.status, `${what}: ${res.text}`).toBe(200);
      expect(requestsOf(server, res), what).toContainEqual(recheckByRecipient(userId));
    }

    const renamed = await userAction(server, A.opsLead.id, 'update', { name: 'Test Ops Lead Renamed' });
    expect(renamed.status, renamed.text).toBe(200);
    expect(requestsOf(server, renamed)).not.toContainEqual(recheckByRecipient(A.opsLead.id));
  }, LONG);

  // @spec IAM-ACCESS-013
  it('hands NOTIF a recheck naming a user an import merge adds programs to, in the import commit', async () => {
    const server = await startUserAdminServer();
    const file = {
      fileName: 'add-other-program.csv',
      contentBase64: csvBase64([
        ['name', 'email', 'role', 'programs'],
        [A.qas.name, A.qas.email, 'qas', 'OTHER'],
      ]),
    };
    const pre = await server.client.query('users', 'importPreview', file);
    expect(pre.status, pre.text).toBe(200);
    const res = await server.client.bulk('users', 'importCommit', { ...file, previewToken: pre.body.data.previewToken });
    expect(res.status, res.text).toBe(200);
    expect(server.user(A.qas.id).programCodes.slice().sort()).toEqual(['HAVEN', 'OTHER']);
    expect(requestsOf(server, res)).toContainEqual(recheckByRecipient(A.qas.id));
  }, LONG);
});
