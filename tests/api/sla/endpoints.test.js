// @vitest-environment node
//
// API tests for the SLA governance endpoints (sub-slice 2d, area A10): the
// create and action routes of configuration requests and breach category
// change sets exist, an unknown action name is no route, every create and
// action requires `Idempotency-Key`, every action requires `baseVersion`,
// and a replay with the same key answers the recorded response with
// `meta.idempotentReplay: true`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Interfaces, Server endpoints owned here: `POST
//     /api/sla-configuration-requests`, `POST
//     /api/sla-configuration-requests/:id/actions/{approve,reject,withdraw,cancel}`,
//     `POST /api/breach-category-change-sets`, `POST
//     /api/breach-category-change-sets/:id/actions/{update,submit,approve,reject,withdraw,cancel,discard}`;
//     all follow the Shared conventions: creates and actions require
//     `Idempotency-Key`, and every change to an existing record carries
//     `baseVersion`;
//   - SLA Configuration Governance, Request bodies and diff (`approve`,
//     `reject` and `cancel` take `{ baseVersion, reason }`, `withdraw` takes
//     `{ baseVersion }`) and Breach Category Governance, Request bodies
//     (`update` takes `{ baseVersion, baseCategoriesRevision, operations }`,
//     `submit` `{ baseVersion, requestReason, activationLocal }`, `withdraw`
//     and `discard` `{ baseVersion }`); the requester withdraws a
//     `pending_approval` item; a draft's owner discards it;
// and docs/intent/data-platform/data-platform-design.md:
//   - Check order: step 6 (`Idempotency-Key` present on creates and actions,
//     `422 VALIDATION_FAILED` at `header.Idempotency-Key`, then replay) runs
//     before step 7 (body schema, `baseVersion` presence) and both before
//     step 9 (visibility), and the first failing check decides the response;
//   - Optimistic concurrency: a missing `baseVersion` is `422
//     VALIDATION_FAILED` with `fields.baseVersion`;
//   - Module contracts, Routes: a request that matches no route answers `404
//     NOT_FOUND`;
//   - Endpoint style: a create answers `201` with `Location`; a create or
//     action body carries `meta.idempotentReplay`;
//   - Idempotency: a repeated key with a matching fingerprint is replayed
//     with the same HTTP status, `data` the current projection of the
//     primary record, `effects` as originally recorded and
//     `meta.idempotentReplay: true`.
//
// The checks that fail at steps 6 and 7 target well-formed IDs that name no
// record, so no request in those tests can change a stored record whatever
// the server does; a route that did not exist would answer 404 instead of
// 422. The store and governance records come from startSlaServer
// (tests/helpers/server/sla-read-server.js).
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { READ_ACCOUNTS, REASON, startSlaServer } from '../../helpers/server/sla-read-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const UNUSED_MS = Date.parse('2026-03-01T00:00:00.000Z');
const NO_SUCH_REQUEST = `SCR-${testUlid(901, UNUSED_MS)}`;
const NO_SUCH_CHANGE_SET = `BCS-${testUlid(902, UNUSED_MS)}`;

const REQUEST_ACTIONS = ['approve', 'reject', 'withdraw', 'cancel'];
const CHANGE_SET_ACTIONS = ['update', 'submit', 'approve', 'reject', 'withdraw', 'cancel', 'discard'];

/** A body each action accepts, without `baseVersion`. */
function bodyWithoutBaseVersion(action) {
  switch (action) {
    case 'approve':
    case 'reject':
    case 'cancel':
      return { reason: REASON };
    case 'withdraw':
    case 'discard':
      return {};
    case 'update':
      return { baseCategoriesRevision: 2, operations: [] };
    case 'submit':
      return { requestReason: 'Retire the old categories in one change.', activationLocal: null };
    default:
      throw new Error(`No body for ${action}.`);
  }
}

let ctx;
let clients;
let gov;

beforeAll(async () => {
  ctx = await startSlaServer();
  clients = ctx.clients;
  gov = ctx.governance;
});

afterAll(async () => {
  await ctx?.close();
  await closeAllTestServers();
});

describe('creates', () => {
  // @spec SLA-API-006, SLA-API-007
  it('created the governance records through both create routes', () => {
    expectActionEnvelope(gov.havenSlaConfigRequest.res, { status: 201, primary: { id: gov.havenSlaConfigRequest.record.id } });
    expect(gov.havenSlaConfigRequest.record).toMatchObject({ programCode: 'HAVEN', subject: 'sla_config', direct: true, status: 'activated' });
    expectActionEnvelope(gov.directorCalendarRequest.res, { status: 201 });
    expect(gov.directorCalendarRequest.record).toMatchObject({
      subject: 'calendar',
      direct: false,
      status: 'pending_approval',
      requestedByUserId: READ_ACCOUNTS.director.id,
    });
    expect(gov.directorCalendarRequest.record.id).toMatch(/^SCR-[0-9A-HJKMNP-TV-Z]{26}$/);
    expectActionEnvelope(gov.directChangeSet.res, { status: 201 });
    expect(gov.directChangeSet.record).toMatchObject({ programCode: 'HAVEN', direct: true, status: 'activated' });
    expectActionEnvelope(gov.directorDraft.res, { status: 201 });
    expect(gov.directorDraft.record).toMatchObject({ programCode: 'HAVEN', direct: false, status: 'draft', operations: [] });
    expect(gov.directorDraft.record.id).toMatch(/^BCS-[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  // @spec SLA-API-008, SLA-API-006, SLA-API-007
  it('refuses each create without Idempotency-Key at the header path', async () => {
    const request = await clients.director.post('/api/sla-configuration-requests', gov.directorCalendarRequest.body, { idempotencyKey: null });
    expectErrorEnvelope(request, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });

    const changeSet = await clients.director.post('/api/breach-category-change-sets', { programCode: 'HAVEN' }, { idempotencyKey: null });
    expectErrorEnvelope(changeSet, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });

    const direct = await clients.admin.post('/api/breach-category-change-sets', gov.directChangeSet.body, { idempotencyKey: null });
    expectErrorEnvelope(direct, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });

    // Nothing was created by the refused requests.
    const requests = await clients.admin.get('/api/sla-configuration-requests', { query: { programCode: 'HAVEN' } });
    expect(requests.body.data).toHaveLength(2);
    const changeSets = await clients.admin.get('/api/breach-category-change-sets', { query: { programCode: 'HAVEN' } });
    expect(changeSets.body.data).toHaveLength(2);
  });

  // @spec SLA-API-008
  it('replays a create sent again with the same key and body', async () => {
    const original = gov.havenSlaConfigRequest;
    const replay = await clients.admin.create('slaConfigurationRequests', original.body, { idempotencyKey: original.key });
    const body = expectActionEnvelope(replay, { status: 201, primary: { id: original.record.id }, replay: true });
    expect(body.data).toMatchObject({ id: original.record.id, status: 'activated' });
    expect(body.effects).toEqual(original.res.body.effects);
    const requests = await clients.admin.get('/api/sla-configuration-requests', { query: { programCode: 'HAVEN', subject: 'sla_config' } });
    expect(requests.body.data.map((r) => r.id)).toEqual([original.record.id]);

    const draft = gov.directorDraft;
    const draftReplay = await clients.director.create('breachCategoryChangeSets', draft.body, { idempotencyKey: draft.key });
    expectActionEnvelope(draftReplay, { status: 201, primary: { id: draft.record.id }, replay: true });
  });
});

describe('configuration request actions', () => {
  // @spec SLA-API-006, SLA-API-008
  it('serves each action route and refuses it without Idempotency-Key at the header path', async () => {
    for (const action of REQUEST_ACTIONS) {
      const res = await clients.admin.action('slaConfigurationRequests', NO_SUCH_REQUEST, action, { baseVersion: 1, ...bodyWithoutBaseVersion(action) }, { idempotencyKey: null });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    }
  });

  // @spec SLA-API-008
  it('refuses each action without baseVersion at fields.baseVersion', async () => {
    for (const action of REQUEST_ACTIONS) {
      const res = await clients.admin.action('slaConfigurationRequests', NO_SUCH_REQUEST, action, bodyWithoutBaseVersion(action));
      const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields), action).toContain('baseVersion');
    }
  });

  // @spec SLA-API-006
  it('answers 404 NOT_FOUND for an action name the collection does not define', async () => {
    const res = await clients.admin.action('slaConfigurationRequests', gov.directorCalendarRequest.record.id, 'archive', {
      baseVersion: gov.directorCalendarRequest.record.version,
    });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec SLA-API-006, SLA-API-008
  it('withdraws the requester own pending request and replays the action with the same key', async () => {
    const id = gov.directorCalendarRequest.record.id;
    const current = (await clients.director.get(`/api/sla-configuration-requests/${id}`)).body.data;
    const res = await clients.director.action('slaConfigurationRequests', id, 'withdraw', { baseVersion: current.version });
    const body = expectActionEnvelope(res, { status: 200, primary: { id, version: current.version + 1 } });
    expect(body.data.status).toBe('withdrawn');

    const replay = await clients.director.action('slaConfigurationRequests', id, 'withdraw', { baseVersion: current.version }, { idempotencyKey: res.idempotencyKey });
    const replayed = expectActionEnvelope(replay, { status: 200, primary: { id, version: current.version + 1 }, replay: true });
    expect(replayed.data.status).toBe('withdrawn');
    expect(replayed.effects).toEqual(body.effects);
  });
});

describe('breach category change set actions', () => {
  // @spec SLA-API-007, SLA-API-008
  it('serves each action route and refuses it without Idempotency-Key at the header path', async () => {
    for (const action of CHANGE_SET_ACTIONS) {
      const res = await clients.admin.action('breachCategoryChangeSets', NO_SUCH_CHANGE_SET, action, { baseVersion: 1, ...bodyWithoutBaseVersion(action) }, { idempotencyKey: null });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    }
  });

  // @spec SLA-API-008
  it('refuses each action without baseVersion at fields.baseVersion', async () => {
    for (const action of CHANGE_SET_ACTIONS) {
      const res = await clients.admin.action('breachCategoryChangeSets', NO_SUCH_CHANGE_SET, action, bodyWithoutBaseVersion(action));
      const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields), action).toContain('baseVersion');
    }
  });

  // @spec SLA-API-007
  it('answers 404 NOT_FOUND for an action name the collection does not define', async () => {
    const res = await clients.director.action('breachCategoryChangeSets', gov.directorDraft.record.id, 'publish', {
      baseVersion: gov.directorDraft.record.version,
    });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec SLA-API-007, SLA-API-008
  it('updates and then discards the owner draft, each action replayable with its key', async () => {
    const id = gov.directorDraft.record.id;
    const draft = (await clients.director.get(`/api/breach-category-change-sets/${id}`)).body.data;
    const workload = gov.categoriesBefore.find((c) => c.label === 'Workload');
    const update = await clients.director.action('breachCategoryChangeSets', id, 'update', {
      baseVersion: draft.version,
      baseCategoriesRevision: 2,
      operations: [{ op: 'rename', breachCategoryId: workload.id, label: 'Team workload' }],
    });
    const updated = expectActionEnvelope(update, { status: 200, primary: { id, version: draft.version + 1 } });
    expect(updated.data).toMatchObject({ status: 'draft', operations: [{ op: 'rename', breachCategoryId: workload.id, label: 'Team workload' }] });

    const discard = await clients.director.action('breachCategoryChangeSets', id, 'discard', { baseVersion: draft.version + 1 });
    const discarded = expectActionEnvelope(discard, { status: 200, primary: { id, version: draft.version + 2 } });
    expect(discarded.data.status).toBe('discarded');

    const replay = await clients.director.action('breachCategoryChangeSets', id, 'discard', { baseVersion: draft.version + 1 }, { idempotencyKey: discard.idempotencyKey });
    expect(expectActionEnvelope(replay, { status: 200, primary: { id }, replay: true }).data.status).toBe('discarded');
  });
});
