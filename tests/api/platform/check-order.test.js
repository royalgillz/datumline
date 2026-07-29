// @vitest-environment node
//
// API tests for the normative check order (data-platform design, Architecture,
// Check order): a table of requests that each fail two adjacent checks, where
// the earlier check must decide the response, plus the step 12 and step 13
// sub-orders, reads, and the ranking of component codes, against the
// in-process server with the fixture component.
//
// Expected values come from docs/intent/data-platform/data-platform-design.md
// and the DATA-CHECK and DATA-ERR specs. Permission results and visibility
// come from stub IAM rules; IAM's own checks (DATA-CHECK-003 to 005, 013 and
// 014) are tested in sub-slice 2b.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - the platform serves GET /api/<collection>/:id for every collection
//     registered with reads: true (the fixture registers no read routes of
//     its own);
//   - repo.transact(work, { actor, source, requestId }) runs `work` in the
//     writer queue (used to hold the writer);
//   - repo.get, repo.list and repo.storeRev may be sync or async (awaited).

import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createStubIam } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, nextTestId, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const OVER_ONE_MB = 1_100_000;

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

async function getRecord(server, collection, id) {
  return server.repo.get(collection, id);
}

async function listRecords(server, collection, query = {}) {
  return toArray(await server.repo.list(collection, query));
}

async function storeRevOf(server) {
  return server.repo.storeRev();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bigJsonBody() {
  return JSON.stringify({ code: 'BIG1', name: 'x'.repeat(OVER_ONE_MB) });
}

function scopedIam() {
  const permission = { result: null };
  const iam = createStubIam({
    canSee(actor, collection, record) {
      if (!record) return false;
      if (actor?.isAdministrator) return true;
      if (record.deleted) return false;
      if (record.programCode == null) return true;
      return Boolean(actor?.programCodes?.has(record.programCode));
    },
    canPerform: () => permission.result,
    scopeFilter: (actor) => (actor?.isAdministrator ? {} : { programCodes: [...(actor?.programCodes ?? [])] }),
  });
  return { iam, permission };
}

function note(text = 'First note.') {
  return { id: nextTestId('WNT'), text, atIso: START_ISO, byUserId: null };
}

function deletedMark() {
  return { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Removed for the test.' };
}

async function holdWriter(server) {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  let started = false;
  const done = server.repo.transact(
    async () => {
      started = true;
      await gate;
    },
    { actor: { system: true, jobName: 'test.hold' }, source: 'system', requestId: null },
  );
  const until = Date.now() + 2000;
  while (!started) {
    if (Date.now() > until) throw new Error('The test could not acquire the writer.');
    await sleep(5);
  }
  return {
    async release() {
      open();
      await done;
    },
  };
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('check order: each request fails two adjacent checks and the earlier one decides', () => {
  // @spec DATA-CHECK-001, DATA-ERR-019
  it('1 before 2: an oversized body with the wrong media type is 413 PAYLOAD_TOO_LARGE', async () => {
    const server = await startTestServer();
    const res = await server.api.raw('POST', '/api/widgets', {
      rawBody: bigJsonBody(),
      contentType: 'text/plain',
      headers: { 'Idempotency-Key': randomUUID() },
    });
    expectErrorEnvelope(res, { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

  // @spec DATA-CHECK-001, DATA-ERR-020
  it('2 before 3: unparseable text with the wrong media type is 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const server = await startTestServer();
    const res = await server.api.raw('POST', '/api/widgets', {
      rawBody: '{ "code": ',
      contentType: 'text/plain',
      headers: { 'Idempotency-Key': randomUUID() },
    });
    expectErrorEnvelope(res, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  // @spec DATA-CHECK-001, DATA-ERR-009
  it('3 before 4: unparseable JSON without an Origin is 400 MALFORMED_REQUEST', async () => {
    const server = await startTestServer();
    const res = await server.api.raw('POST', '/api/widgets', {
      rawBody: '{ "code": ',
      omitOrigin: true,
      headers: { 'Idempotency-Key': randomUUID() },
    });
    expectErrorEnvelope(res, { status: 400, code: 'MALFORMED_REQUEST' });
  });

  // @spec DATA-CHECK-001, DATA-ERR-013
  it('4 before 5: no Origin and no session is 403 ORIGIN_REJECTED', async () => {
    const server = await startTestServer();
    const res = await server.as(null).raw('POST', '/api/widgets', {
      body: { code: 'CW1', name: 'Widget one' },
      omitOrigin: true,
      headers: { 'Idempotency-Key': randomUUID() },
    });
    expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED' });
  });

  // @spec DATA-CHECK-001
  it('5 before 6: no session and no Idempotency-Key is 401 UNAUTHENTICATED', async () => {
    const server = await startTestServer();
    const res = await server.as(null).create('widgets', { code: 'CW1', name: 'Widget one' }, { idempotencyKey: null });
    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
  });

  // @spec DATA-CHECK-001, DATA-CHECK-006
  it('5 before 6: no expected-user header and no Idempotency-Key reports only the expected-user header', async () => {
    const server = await startTestServer();
    const res = await server
      .as(ADMIN.id, { expectedUserId: null })
      .create('widgets', { code: 'CW1', name: 'Widget one' }, { idempotencyKey: null });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.X-Groundline-Expected-User'] });
  });

  // @spec DATA-CHECK-001, DATA-CHECK-006
  it('6 before 7: no Idempotency-Key and an invalid body reports only header.Idempotency-Key', async () => {
    const server = await startTestServer();
    const res = await server.api.create('widgets', { code: 'bad code', color: 'blue' }, { idempotencyKey: null });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
  });

  // @spec DATA-CHECK-001
  it('6 before 7: a reused Idempotency-Key with an invalid body is 409 IDEMPOTENCY_CONFLICT', async () => {
    const server = await startTestServer();
    const first = await server.api.create('widgets', { code: 'CW1', name: 'Widget one' });
    expectActionEnvelope(first, { status: 201 });
    const res = await server.api.create('widgets', { code: 'bad code', color: 'blue' }, { idempotencyKey: first.idempotencyKey });
    expectErrorEnvelope(res, { status: 409, code: 'IDEMPOTENCY_CONFLICT' });
  });

  // @spec DATA-CHECK-001
  it('7 before 8: an invalid body while the writer is busy is 422 VALIDATION_FAILED, answered without waiting', async () => {
    const server = await startTestServer();
    const hold = await holdWriter(server);
    let res;
    const startedAt = Date.now();
    try {
      res = await server.api.create('widgets', { code: 'CW1', name: 'Widget one', color: 'blue' });
    } finally {
      await hold.release();
    }
    expect(Date.now() - startedAt).toBeLessThan(TEST_TIMINGS.writerWaitLimitMs);
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['color'] });
  });

  // @spec DATA-CHECK-001, DATA-ERR-026
  it('8 before 9: an action on a missing record while the writer is busy is 503 STORE_BUSY', async () => {
    const server = await startTestServer();
    const hold = await holdWriter(server);
    let res;
    try {
      res = await server.api.action('widgets', nextTestId('WID'), 'update', { baseVersion: 1, name: 'Renamed' });
    } finally {
      await hold.release();
    }
    expectErrorEnvelope(res, { status: 503, code: 'STORE_BUSY' });
    expect(res.headers['retry-after']).toBe('2');
  });

  // @spec DATA-CHECK-001, DATA-ERR-014
  it('9 before 10: an out-of-scope record with a stale baseVersion is 404 NOT_FOUND', async () => {
    const outside = buildWidget({ programCode: 'OTHER', version: 3 });
    const { iam } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [outside] }) });
    const res = await server.as(QAS.id).action('widgets', outside.id, 'update', { baseVersion: 1, name: 'Renamed' });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec DATA-CHECK-001, DATA-CHECK-008
  it('10 before 11: a stale baseVersion on an action the caller may not perform is 409 STALE_VERSION', async () => {
    const widget = buildWidget({ version: 3 });
    const { iam, permission } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [widget] }) });
    permission.result = 'FORBIDDEN';
    const res = await server.as(QAS.id).action('widgets', widget.id, 'update', { baseVersion: 2, name: 'Renamed' });
    expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 2, version: 3 } });
  });

  // @spec DATA-CHECK-001
  it('11 before 12: a forbidden transition from the wrong status is 403 FORBIDDEN', async () => {
    const archived = buildWidget({ status: 'archived' });
    const { iam, permission } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [archived] }) });
    permission.result = 'FORBIDDEN';
    const res = await server.as(QAS.id).action('widgets', archived.id, 'transition', { baseVersion: 1, to: 'active' });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
  });

  // @spec DATA-CHECK-001
  it('12 before 13: a wrong-status transition that also fails business validation is 409 INVALID_TRANSITION', async () => {
    const archived = buildWidget({ status: 'archived' });
    const server = await startTestServer({ store: buildDocument({ widgets: [archived] }) });
    const res = await server.api.action('widgets', archived.id, 'transition', { baseVersion: 1, to: 'active', fail: ['VALIDATION_FAILED'] });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
  });

  // @spec DATA-CHECK-001
  it('13 before 14: a business validation failure in a handler that would also break an invariant is 422', async () => {
    const widget = buildWidget({ notes: [note()] });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.action('widgets', widget.id, 'update', {
      baseVersion: 1,
      name: 'Renamed',
      defect: 'editNote',
      fail: ['VALIDATION_FAILED'],
    });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['fail.0'] });
  });

  // @spec DATA-CHECK-001, DATA-ERR-023
  it('14 before 15: a commit that breaks an invariant while the file write would fail is 500 INTEGRITY_VIOLATION and never writes', async () => {
    const widget = buildWidget({ notes: [note()] });
    const fs = createFaultyFs();
    const server = await startTestServer({ fs, store: buildDocument({ widgets: [widget] }) });
    fs.setFail('rename', { code: 'ENOSPC', match: (path) => String(path).includes('.tmp-') });
    fs.reset();
    const res = await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed', defect: 'editNote' });
    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'append_only' } });
    expect(fs.calls.filter((c) => c.op === 'rename' || String(c.path).includes('.tmp-'))).toEqual([]);
  });
});

describe('reads apply only the session and visibility checks', () => {
  // @spec DATA-CHECK-002
  it('serves a GET without Origin, with a non-JSON Content-Type and without Idempotency-Key', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.get(`/api/widgets/${widget.id}`, { headers: { 'Content-Type': 'text/plain', Origin: null } });
    expectReadEnvelope(res, { list: false });
    expect(res.body.data.id).toBe(widget.id);
  });

  // @spec DATA-CHECK-002
  it('serves a GET at once while the writer is busy', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const hold = await holdWriter(server);
    let res;
    const startedAt = Date.now();
    try {
      res = await server.api.get(`/api/widgets/${widget.id}`);
    } finally {
      await hold.release();
    }
    expect(Date.now() - startedAt).toBeLessThan(TEST_TIMINGS.writerWaitLimitMs);
    expectReadEnvelope(res, { list: false });
  });

  // @spec DATA-CHECK-002
  it('still applies the session check and the visibility check to a GET', async () => {
    const outside = buildWidget({ programCode: 'OTHER' });
    const { iam } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [outside] }) });
    expectErrorEnvelope(await server.as(null).get(`/api/widgets/${outside.id}`), { status: 401, code: 'UNAUTHENTICATED' });
    expectErrorEnvelope(await server.as(QAS.id).get(`/api/widgets/${outside.id}`), { status: 404, code: 'NOT_FOUND' });
    expectReadEnvelope(await server.as(ADMIN.id).get(`/api/widgets/${outside.id}`), { list: false });
  });
});

describe('stale baseVersion comes before permission and rules', () => {
  // @spec DATA-CHECK-008
  it('answers STALE_VERSION before NOT_CURRENT_OWNER, a status precondition or business validation', async () => {
    const archived = buildWidget({ status: 'archived', version: 5 });
    const draft = buildWidget({ version: 5 });
    const { iam, permission } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [archived, draft] }) });
    const qas = server.as(QAS.id);

    permission.result = 'NOT_CURRENT_OWNER';
    expectErrorEnvelope(await qas.action('widgets', draft.id, 'update', { baseVersion: 4, name: 'Renamed' }), {
      status: 409,
      code: 'STALE_VERSION',
    });
    permission.result = null;
    expectErrorEnvelope(await qas.action('widgets', archived.id, 'transition', { baseVersion: 4, to: 'active' }), {
      status: 409,
      code: 'STALE_VERSION',
    });
    expectErrorEnvelope(
      await qas.action('widgets', draft.id, 'update', { baseVersion: 4, name: 'Renamed', fail: ['VALIDATION_FAILED', 'FIXTURE_EVAL_CONFLICT'] }),
      { status: 409, code: 'STALE_VERSION' },
    );
  });
});

describe('newly set references', () => {
  // @spec DATA-CHECK-010
  it('answers a create whose parent does not resolve with 422 VALIDATION_FAILED on the field and creates nothing', async () => {
    const server = await startTestServer();
    const rev = await storeRevOf(server);
    const res = await server.api.create('widgets', { code: 'CW1', name: 'Child', parentWidgetId: nextTestId('WID') });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['parentWidgetId'] });
    expect(await storeRevOf(server)).toBe(rev);
  });

  // @spec DATA-CHECK-010
  it('answers an update that points at an ineligible (soft-deleted) record with 422 on the field, not 500', async () => {
    const parent = buildWidget({ deleted: deletedMark() });
    const child = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [parent, child] }) });
    const res = await server.api.action('widgets', child.id, 'update', { baseVersion: 1, parentWidgetId: parent.id });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['parentWidgetId'] });
    expect((await getRecord(server, 'widgets', child.id)).parentWidgetId).toBeNull();
  });
});

describe('status precondition sub-order', () => {
  // @spec DATA-CHECK-011, DATA-STORE-014
  it('reports a soft-deleted record before a wrong status', async () => {
    const deletedArchived = buildWidget({ status: 'archived', deleted: deletedMark() });
    const server = await startTestServer({ store: buildDocument({ widgets: [deletedArchived] }) });
    const res = await server.api.action('widgets', deletedArchived.id, 'transition', { baseVersion: 1, to: 'active' });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true } });
  });

  // @spec DATA-CHECK-011
  it('allows the owner restore action on a soft-deleted record', async () => {
    const deleted = buildWidget({ deleted: deletedMark() });
    const server = await startTestServer({ store: buildDocument({ widgets: [deleted] }) });
    const res = await server.api.action('widgets', deleted.id, 'restore', { baseVersion: 1 });
    expectActionEnvelope(res, { primary: { id: deleted.id, version: 2 } });
  });

  // @spec DATA-CHECK-011
  it('reports a wrong status with details.deleted false before a component state conflict', async () => {
    const archived = buildWidget({ status: 'archived' });
    const server = await startTestServer({ store: buildDocument({ widgets: [archived] }) });
    const res = await server.api.action('widgets', archived.id, 'transition', { baseVersion: 1, to: 'active', fail: ['FIXTURE_SLA_CONFLICT'] });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: 'archived', allowedFrom: ['draft'], deleted: false } });
  });
});

describe('business validation sub-order and component codes', () => {
  // @spec DATA-CHECK-016, DATA-CHECK-011
  it('ranks a component 409 conflict ahead of every business validation code', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.action('widgets', widget.id, 'transition', {
      baseVersion: 1,
      to: 'active',
      fail: ['VALIDATION_FAILED', 'FIXTURE_IAM_INVALID', 'FIXTURE_SLA_CONFLICT'],
    });
    expectErrorEnvelope(res, { status: 409, code: 'FIXTURE_SLA_CONFLICT', fields: ['fail.0', 'fail.1', 'fail.2'] });
  });

  // @spec DATA-CHECK-016
  it('orders component codes of different owners IAM, MDATA, SLA, EVAL, RECUR, NOTIF, RPT', async () => {
    const server = await startTestServer();
    const conflicts = await server.api.create('widgets', {
      code: 'CW1',
      name: 'Widget one',
      fail: ['FIXTURE_RPT_CONFLICT', 'FIXTURE_RECUR_CONFLICT', 'FIXTURE_MDATA_CONFLICT', 'FIXTURE_EVAL_CONFLICT'],
    });
    expectErrorEnvelope(conflicts, { status: 409, code: 'FIXTURE_MDATA_CONFLICT' });

    const invalids = await server.api.create('widgets', {
      code: 'CW1',
      name: 'Widget one',
      fail: ['FIXTURE_NOTIF_INVALID', 'FIXTURE_SLA_INVALID', 'FIXTURE_RPT_INVALID'],
    });
    expectErrorEnvelope(invalids, { status: 422, code: 'FIXTURE_SLA_INVALID' });
  });

  // @spec DATA-CHECK-012, DATA-CHECK-016, DATA-ERR-032
  it('ranks a component 422 before VALIDATION_FAILED and DUPLICATE_KEY and lists every failing path and details block', async () => {
    const taken = buildWidget({ code: 'TAKEN1' });
    const server = await startTestServer({ store: buildDocument({ widgets: [taken] }) });
    const res = await server.api.create('widgets', {
      code: 'TAKEN1',
      name: 'Widget one',
      parentWidgetId: nextTestId('WID'),
      fail: ['FIXTURE_EVAL_INVALID'],
    });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'FIXTURE_EVAL_INVALID',
      fields: ['code', 'fail.0', 'parentWidgetId'],
      details: { forced: 'FIXTURE_EVAL_INVALID', collection: 'widgets', key: 'code' },
    });
  });

  // @spec DATA-ERR-016
  it('answers 409 DUPLICATE_KEY with collection, key and the offending path when uniqueness is the sole failure', async () => {
    const taken = buildWidget({ code: 'TAKEN1' });
    const server = await startTestServer({ store: buildDocument({ widgets: [taken] }) });
    const res = await server.api.create('widgets', { code: 'TAKEN1', name: 'Widget one' });
    expectErrorEnvelope(res, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['code'],
      details: { collection: 'widgets', key: 'code' },
    });
  });

  // @spec DATA-ERR-016, DATA-CHECK-012
  it('answers 422 VALIDATION_FAILED listing the taken key too when other validation also fails', async () => {
    const taken = buildWidget({ code: 'TAKEN1' });
    const server = await startTestServer({ store: buildDocument({ widgets: [taken] }) });
    const res = await server.api.create('widgets', { code: 'TAKEN1', name: 'Widget one', parentWidgetId: nextTestId('WID') });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['code', 'parentWidgetId'] });
    expect(await listRecords(server, 'widgets', { includeDeleted: true })).toHaveLength(1);
  });
});
