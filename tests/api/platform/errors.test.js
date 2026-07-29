// @vitest-environment node
//
// API tests for the error envelope and the shared error codes, against the
// in-process server assembled from the `data` component, the fixture
// component, a stub IAM and a stub NOTIF (tests/helpers/server).
//
// Expected values come from docs/intent/data-platform/data-platform-design.md
// (Shared conventions: Error envelope; Check order; Store Model: Soft delete
// and restore, Append-only enforcement; Repository and JSON Store: Writer
// queue and commit, Startup validation and unavailable mode).
//
// FORBIDDEN, NOT_CURRENT_OWNER and 404 visibility come from stub IAM rules:
// canSee hides records of programs outside the caller's scope and soft-deleted
// records from everyone but Administrators; canPerform returns the code the
// test sets. Real IAM behavior (DATA-ERR-010, DATA-CHECK-003 to 005, 013 and
// 014) is tested in sub-slice 2b.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - the platform serves GET /api/<collection>/:id for every collection
//     registered with reads: true (the fixture registers no read routes of
//     its own);
//   - repo.transact(work, { actor, source, requestId }) runs `work` in the
//     writer queue (used to hold the writer for STORE_BUSY);
//   - repo.storeRev() returns the committed storeRev and repo.list returns an
//     array (or { items } / { data }; see toArray).

import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createStubIam } from '../../helpers/server/fixture-component.js';
import {
  buildAuditEvent,
  buildDocument,
  buildWidget,
  nextTestId,
  resetBuilderIds,
  TEST_PROGRAM_CODE,
  TEST_USER,
} from '../../helpers/server/record-builders.js';
import { readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const REQUEST_ID = '01JA4M2Q7X9K3T5V8B0C6D1E2G';

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

/** Repository reads, awaited so a sync or async repository both work. */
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

/** Stub IAM with program scope, Administrator-only deleted visibility and a settable permission result. */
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

function deletedMark() {
  return { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Removed for the test.' };
}

/** Holds the writer queue until release() is called. */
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

describe('error envelope', () => {
  // @spec DATA-ERR-001, DATA-ERR-002, DATA-ERR-004, DATA-ERR-005, DATA-ERR-008
  it('answers every kind of failure with exactly { error: { code, message, fields, details } }', async () => {
    const widget = buildWidget({ version: 2 });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const responses = [
      await server.api.raw('POST', '/api/widgets', { rawBody: '{ "code": ', headers: { 'Idempotency-Key': randomUUID() } }),
      await server.api.create('widgets', { code: 'bad code', name: '' }),
      await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed' }),
      await server.api.get(`/api/widgets/${nextTestId('WID')}`),
      await server.api.get('/api/no-such-collection'),
      await server.as(null).get(`/api/widgets/${widget.id}`),
    ];
    expect(responses.map((r) => r.status)).toEqual([400, 422, 409, 404, 404, 401]);
    for (const res of responses) expectErrorEnvelope(res);
  });

  // @spec DATA-ERR-005
  it('sends fields as an empty object when no field failed', async () => {
    const server = await startTestServer();
    const error = expectErrorEnvelope(await server.api.get(`/api/widgets/${nextTestId('WID')}`), { status: 404, code: 'NOT_FOUND' });
    expect(error.fields).toEqual({});
  });

  // @spec DATA-ERR-008
  it('sets details.requestId to the X-Request-Id header, echoed from the request when one is sent', async () => {
    const server = await startTestServer();
    const echoed = await server.api.get(`/api/widgets/${nextTestId('WID')}`, { headers: { 'X-Request-Id': REQUEST_ID } });
    expect(echoed.headers['x-request-id']).toBe(REQUEST_ID);
    expect(expectErrorEnvelope(echoed, { status: 404 }).details.requestId).toBe(REQUEST_ID);

    const generated = await server.api.create('widgets', { code: 'CW1' }, {});
    const error = expectErrorEnvelope(generated, { status: 422 });
    expect(error.details.requestId).toBe(generated.headers['x-request-id']);
    expect(error.details.requestId.length).toBeGreaterThan(0);
  });
});

describe('permission and responsibility (stub IAM canPerform)', () => {
  // @spec DATA-ERR-011
  it('answers 403 FORBIDDEN with details.action when the role or scope does not permit a visible record action', async () => {
    const widget = buildWidget();
    const { iam, permission } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [widget] }) });
    permission.result = 'FORBIDDEN';
    const before = await readStoreText(server.dataPath);

    const res = await server.as(QAS.id).action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed' });
    const error = expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
    expect(typeof error.details.action).toBe('string');
    expect(error.details.action).toContain('update');
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect(iam.callsOf('canPerform').length).toBeGreaterThan(0);
  });

  // @spec DATA-ERR-012
  it('answers 403 NOT_CURRENT_OWNER with details.action when the caller is not the current owner', async () => {
    const widget = buildWidget();
    const { iam, permission } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [widget] }) });
    permission.result = 'NOT_CURRENT_OWNER';

    const res = await server.as(QAS.id).action('widgets', widget.id, 'addNote', { baseVersion: 1, text: 'A note.' });
    const error = expectErrorEnvelope(res, { status: 403, code: 'NOT_CURRENT_OWNER' });
    expect(error.details.action).toContain('addNote');
    expect((await getRecord(server, 'widgets', widget.id)).notes).toEqual([]);
  });
});

describe('canPerform call shape', () => {
  /** Stub IAM whose canPerform records its raw arguments and returns a settable result per action string. */
  function recordingIam() {
    const seen = [];
    const results = new Map();
    const iam = createStubIam({
      canPerform(actor, action, record) {
        seen.push({ userId: actor?.userId ?? null, action, record: record === undefined ? 'undefined' : record });
        return results.has(action) ? results.get(action) : null;
      },
    });
    return { iam, seen, results };
  }

  // @spec DATA-CHECK-018
  it('calls canPerform(actor, "<collection>.<actionName>", record) with the record for an action and null for a create, and treats null as allowed', async () => {
    const widget = buildWidget();
    const { iam, seen } = recordingIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [widget] }) });

    const created = await server.as(QAS.id).create('widgets', { code: 'CP1', name: 'Permission create' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const createCall = seen.find((c) => c.action === 'widgets.create');
    expect(createCall).toBeDefined();
    expect(createCall.userId).toBe(QAS.id);
    expect(createCall.record).toBeNull();

    const updated = await server.as(QAS.id).action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Permission update' });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    const updateCall = seen.find((c) => c.action === 'widgets.update');
    expect(updateCall).toBeDefined();
    expect(updateCall.userId).toBe(QAS.id);
    expect(updateCall.record).toMatchObject({ id: widget.id, version: 1 });

    expect(seen.every((c) => /^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/.test(c.action))).toBe(true);
  });

  // @spec DATA-CHECK-018
  it('answers 403 with the returned code and the action string in details.action', async () => {
    const widget = buildWidget();
    const { iam, results } = recordingIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [widget] }) });
    results.set('widgets.create', 'FORBIDDEN');
    results.set('widgets.transition', 'NOT_CURRENT_OWNER');
    const rev = await storeRevOf(server);

    const create = await server.as(QAS.id).create('widgets', { code: 'CP2', name: 'Refused create' });
    expectErrorEnvelope(create, { status: 403, code: 'FORBIDDEN', details: { action: 'widgets.create' } });
    const transition = await server.as(QAS.id).action('widgets', widget.id, 'transition', { baseVersion: 1, to: 'active' });
    expectErrorEnvelope(transition, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'widgets.transition' } });
    expect(await storeRevOf(server)).toBe(rev);
  });
});

describe('not found and visibility', () => {
  // @spec DATA-ERR-014
  it('answers a read of a missing record and of an out-of-scope record identically with 404 NOT_FOUND', async () => {
    const outside = buildWidget({ programCode: 'OTHER' });
    const { iam } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [outside] }) });
    const qas = server.as(QAS.id);

    const hidden = await qas.get(`/api/widgets/${outside.id}`);
    const missing = await qas.get(`/api/widgets/${nextTestId('WID')}`);
    const a = expectErrorEnvelope(hidden, { status: 404, code: 'NOT_FOUND' });
    const b = expectErrorEnvelope(missing, { status: 404, code: 'NOT_FOUND' });
    expect({ ...a, details: { ...a.details, requestId: null } }).toEqual({ ...b, details: { ...b.details, requestId: null } });
    expect(hidden.headers['content-type']).toBe(missing.headers['content-type']);
  });

  // @spec DATA-ERR-014
  it('answers an action on a missing record and on an out-of-scope record identically with 404 NOT_FOUND', async () => {
    const outside = buildWidget({ programCode: 'OTHER' });
    const { iam } = scopedIam();
    const server = await startTestServer({ iam, store: buildDocument({ widgets: [outside] }) });
    const qas = server.as(QAS.id);

    const hidden = await qas.action('widgets', outside.id, 'update', { baseVersion: 1, name: 'Renamed' });
    const missing = await qas.action('widgets', nextTestId('WID'), 'update', { baseVersion: 1, name: 'Renamed' });
    const a = expectErrorEnvelope(hidden, { status: 404, code: 'NOT_FOUND' });
    const b = expectErrorEnvelope(missing, { status: 404, code: 'NOT_FOUND' });
    expect({ ...a, details: { ...a.details, requestId: null } }).toEqual({ ...b, details: { ...b.details, requestId: null } });
    expect((await getRecord(server, 'widgets', outside.id)).name).toBe(outside.name);
  });
});

describe('status preconditions and soft-deleted records', () => {
  // @spec DATA-ERR-015
  it('answers 409 INVALID_TRANSITION with status, version, allowedFrom and deleted when the status does not allow the action', async () => {
    const archived = buildWidget({ status: 'archived', version: 4 });
    const server = await startTestServer({ store: buildDocument({ widgets: [archived] }) });

    const res = await server.api.action('widgets', archived.id, 'transition', { baseVersion: 4, to: 'active' });
    expectErrorEnvelope(res, {
      status: 409,
      code: 'INVALID_TRANSITION',
      details: { status: 'archived', version: 4, allowedFrom: ['draft'], deleted: false },
    });
  });

  // @spec DATA-STORE-014, DATA-ERR-015
  it('answers every action except restore on a soft-deleted record with 409 INVALID_TRANSITION and details.deleted true', async () => {
    const deleted = buildWidget({ deleted: deletedMark(), version: 2 });
    const server = await startTestServer({ store: buildDocument({ widgets: [deleted] }) });
    const attempts = [
      ['update', { baseVersion: 2, name: 'Renamed' }],
      ['addNote', { baseVersion: 2, text: 'A note on a deleted widget.' }],
      ['transition', { baseVersion: 2, to: 'active' }],
      ['softDelete', { baseVersion: 2, reason: 'Again.' }],
    ];
    for (const [name, body] of attempts) {
      const res = await server.api.action('widgets', deleted.id, name, body);
      const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
      expect(error.details.deleted, name).toBe(true);
    }
    expect((await getRecord(server, 'widgets', deleted.id)).version).toBe(2);

    const restored = await server.api.action('widgets', deleted.id, 'restore', { baseVersion: 2 });
    const body = expectActionEnvelope(restored, { primary: { id: deleted.id, version: 3 } });
    expect(body.data.deleted).toBeNull();
  });
});

describe('validation failures', () => {
  // @spec DATA-ERR-021, DATA-ERR-007
  it('answers a body that fails its schema with 422 VALIDATION_FAILED listing every failing path', async () => {
    const server = await startTestServer();
    const res = await server.api.create('widgets', { code: 'bad code', name: '', tags: ['ok', ''] });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['code', 'name', 'tags.1'] });
  });

  // @spec DATA-ERR-021
  it('answers a newly set reference that does not resolve with 422 VALIDATION_FAILED on its path', async () => {
    const server = await startTestServer();
    const res = await server.api.create('widgets', { code: 'CW1', name: 'Child', parentWidgetId: nextTestId('WID') });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['parentWidgetId'] });
  });
});

describe('server-side failures', () => {
  // @spec DATA-ERR-023
  it('writes nothing and answers 500 INTEGRITY_VIOLATION when a handler changes an append-only array element', async () => {
    const widget = buildWidget({ notes: [{ id: nextTestId('WNT'), text: 'First note.', atIso: START_ISO, byUserId: null }] });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const before = await readStoreText(server.dataPath);
    const rev = await storeRevOf(server);

    const res = await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed', defect: 'editNote' });
    expectErrorEnvelope(res, {
      status: 500,
      code: 'INTEGRITY_VIOLATION',
      details: { invariant: 'append_only', collection: 'widgets', id: widget.id },
    });
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect(await storeRevOf(server)).toBe(rev);
    expect((await getRecord(server, 'widgets', widget.id)).name).toBe(widget.name);
  });

  // @spec DATA-ERR-023
  it('answers 500 INTEGRITY_VIOLATION naming the audit event when a handler edits an append-only collection', async () => {
    const widget = buildWidget();
    const event = buildAuditEvent({ entityId: widget.id });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget], auditEvents: [event] }) });
    const before = await readStoreText(server.dataPath);

    const res = await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed', defect: 'editAudit' });
    expectErrorEnvelope(res, {
      status: 500,
      code: 'INTEGRITY_VIOLATION',
      details: { invariant: 'append_only', collection: 'auditEvents', id: event.id },
    });
    expect(await readStoreText(server.dataPath)).toBe(before);
  });

  // @spec DATA-ERR-024, DATA-API-030
  it('logs an unexpected handler failure with the request ID and answers 500 INTERNAL_ERROR without internals', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });

    const res = await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed', defect: 'throw' }, {
      headers: { 'X-Request-Id': REQUEST_ID },
    });
    expectErrorEnvelope(res, { status: 500, code: 'INTERNAL_ERROR', fields: {}, details: {}, exactDetails: true });
    expect(res.text).not.toContain('Simulated fixture handler defect');
    const logged = server.logs.map((line) => (typeof line === 'string' ? line : JSON.stringify(line)));
    expect(logged.some((line) => line.includes(REQUEST_ID))).toBe(true);
    expect((await getRecord(server, 'widgets', widget.id)).version).toBe(1);
  });

  // @spec DATA-ERR-025
  it('answers every request but GET /api/health with 503 STORE_UNAVAILABLE and details.reason while the store is not loaded', async () => {
    const server = await startTestServer({ store: 'missing' });
    const requests = [
      () => server.api.get(`/api/widgets/${nextTestId('WID')}`),
      () => server.api.get('/api/widgets'),
      () => server.api.create('widgets', { code: 'CW1', name: 'Widget one' }),
      () => server.api.post('/api/auth/login', { email: 'qas@example.test', password: 'not-a-real-password' }),
      () => server.api.query('widgets', 'preview', { code: 'CW1', name: 'Widget one' }),
      () => server.as(null).get('/api/auth/me'),
    ];
    for (const send of requests) {
      const res = await send();
      const error = expectErrorEnvelope(res, { status: 503, code: 'STORE_UNAVAILABLE' });
      expect(typeof error.details.reason).toBe('string');
      expect(error.details.reason.length).toBeGreaterThan(0);
    }
    const health = await server.as(null).get('/api/health');
    expect(health.body?.error?.code).not.toBe('STORE_UNAVAILABLE');
  });

  // @spec DATA-ERR-026
  it('answers 503 STORE_BUSY with Retry-After 2 after the writer wait limit and never runs the request later', async () => {
    const server = await startTestServer();
    const hold = await holdWriter(server);
    let res;
    const startedAt = Date.now();
    try {
      res = await server.api.create('widgets', { code: 'BUSY1', name: 'Never written' });
    } finally {
      await hold.release();
    }
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(TEST_TIMINGS.writerWaitLimitMs - 20);
    expectErrorEnvelope(res, { status: 503, code: 'STORE_BUSY', details: {}, exactDetails: true });
    expect(res.headers['retry-after']).toBe('2');

    await sleep(TEST_TIMINGS.writerWaitLimitMs);
    const widgets = await listRecords(server, 'widgets', { includeDeleted: true });
    expect(widgets.some((w) => w.code === 'BUSY1')).toBe(false);
  });

  // @spec DATA-ERR-027
  it('commits nothing and answers 503 STORE_WRITE_FAILED when the store file write fails', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    const before = await readStoreText(server.dataPath);
    const rev = await storeRevOf(server);
    fs.setFail('rename', { code: 'ENOSPC', match: (path) => String(path).includes('.tmp-') });

    const res = await server.api.create('widgets', { code: 'CW1', name: 'Widget one' });
    expectErrorEnvelope(res, { status: 503, code: 'STORE_WRITE_FAILED', details: {}, exactDetails: true });
    expect(fs.failures).toBe(1);
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect(await storeRevOf(server)).toBe(rev);
    expect(await listRecords(server, 'widgets', { includeDeleted: true })).toEqual([]);
    expect((await readdir(server.dir)).filter((name) => name.includes('.tmp-'))).toEqual([]);

    // Nothing was recorded, so the same key may be retried and now succeeds.
    const retry = await server.api.create('widgets', { code: 'CW1', name: 'Widget one' }, { idempotencyKey: res.idempotencyKey });
    expectActionEnvelope(retry, { status: 201 });
    expect(retry.body.data.programCode).toBe(TEST_PROGRAM_CODE);
  });
});
