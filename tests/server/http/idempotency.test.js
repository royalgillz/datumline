// @vitest-environment node
// Unit tests for server/http/idempotency.js: the request fingerprint, the
// canonical JSON it hashes, and begin, finish and replay on a repository over
// the memory store (no HTTP). The HTTP behavior is covered in
// tests/api/platform/idempotency.test.js and idempotency-bulk.test.js.
//
// Module contracts this file relies on (data-platform design, Module Map,
// `server/http/idempotency.js` and Module contracts, Repository), each read
// in a single adapter below:
//   - fingerprint(method, path, body) returns { method, path, bodyHash };
//   - begin({ userId, key, method, path, body }) resolves to
//     { kind: 'new' } when the key is free (the key is then held in flight)
//     or { kind: 'replay', record } when a completed record matches, and
//     throws an AppError with code IDEMPOTENCY_CONFLICT or REQUEST_IN_PROGRESS;
//   - finish({ userId, key }) releases the in-flight hold;
//   - replay(record, { actor, project }) resolves to { status, body };
//   - repo.transact takes options.idempotency = { userId, key, method, path, bodyHash, status }
//     and appends the idempotency record when the transaction commits;
//   - the memory store's load() returns the last committed document.
//
// Test data only: no record holds PHI.

import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { canonicalJson, createIdempotency, fingerprint } from '../../../server/http/idempotency.js';
import { buildRepoOnly } from '../../helpers/server/test-server.js';
import { buildStubActor } from '../../helpers/server/fixture-component.js';
import {
  buildDocument,
  buildIdempotencyRecord,
  buildWidget,
  resetBuilderIds,
  sha256Hex,
  TEST_USER,
} from '../../helpers/server/record-builders.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;

// --- contract adapters (one place per assumed signature) --------------------

function bodyHashOf(fp) {
  return fp.bodyHash;
}

async function begin(idem, { userId, key, method = 'POST', path, body }) {
  return idem.begin({ userId, key, method, path, body });
}

async function finish(idem, { userId, key }) {
  return idem.finish({ userId, key });
}

async function replay(idem, record) {
  return idem.replay(record, { actor: buildStubActor(ADMIN), project: (collection, rec) => rec });
}

function kindOf(result) {
  return result?.kind;
}

async function transactWithKey(repo, { userId, key, path, body, status }, handler) {
  return repo.transact(handler, {
    actor: buildStubActor(userId === ADMIN.id ? ADMIN : QAS),
    requestId: `req-${randomUUID()}`,
    source: 'user',
    idempotency: { userId, key, method: 'POST', path, bodyHash: sha256Hex(canonicalJson(body)), status },
  });
}

// ----------------------------------------------------------------------------

function recordFor({ userId = ADMIN.id, key = randomUUID(), method = 'POST', path = '/api/widgets', body = {}, ...rest } = {}) {
  return buildIdempotencyRecord({ userId, key, method, path, bodyHash: sha256Hex(canonicalJson(body)), ...rest });
}

async function storedDocument(ctx) {
  return ctx.store.load();
}

async function insertGadget(tx, name) {
  const id = await tx.allocateId('GAD');
  await tx.insert('gadgets', { id, name, widgetId: null });
  await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
  return { primary: { collection: 'gadgets', id } };
}

beforeEach(() => {
  resetBuilderIds();
});

describe('canonicalJson', () => {
  // @spec DATA-IDEM-002
  it('sorts object keys at every depth and keeps array order, with no whitespace', () => {
    const value = { b: 1, a: { d: [3, 1, { z: true, y: null }], c: 'text' } };
    expect(canonicalJson(value)).toBe('{"a":{"c":"text","d":[3,1,{"y":null,"z":true}]},"b":1}');
  });

  // @spec DATA-IDEM-002
  it('gives the same text for objects that differ only in key insertion order', () => {
    const one = { name: 'Widget', code: 'W001', tags: ['a', 'b'], nested: { y: 2, x: 1 } };
    const two = { nested: { x: 1, y: 2 }, tags: ['a', 'b'], code: 'W001', name: 'Widget' };
    expect(canonicalJson(one)).toBe(canonicalJson(two));
  });

  // @spec DATA-IDEM-002
  it('distinguishes array order, value types and nested values', () => {
    expect(canonicalJson({ tags: ['a', 'b'] })).not.toBe(canonicalJson({ tags: ['b', 'a'] }));
    expect(canonicalJson({ baseVersion: 1 })).not.toBe(canonicalJson({ baseVersion: '1' }));
    expect(canonicalJson({ a: { b: null } })).not.toBe(canonicalJson({ a: {} }));
    expect(canonicalJson({})).toBe('{}');
    expect(canonicalJson([])).toBe('[]');
  });
});

describe('fingerprint', () => {
  // @spec DATA-IDEM-002
  it('is the method, the path and the SHA-256 hex of the canonical JSON body', () => {
    const body = { name: 'Widget', code: 'W001' };
    const fp = fingerprint('POST', '/api/widgets', body);
    expect(fp.method).toBe('POST');
    expect(fp.path).toBe('/api/widgets');
    expect(bodyHashOf(fp)).toBe(sha256Hex('{"code":"W001","name":"Widget"}'));
    expect(bodyHashOf(fp)).toMatch(/^[0-9a-f]{64}$/);
  });

  // @spec DATA-IDEM-002
  it('ignores key order and changes with the method, the path or the body', () => {
    const base = fingerprint('POST', '/api/widgets', { code: 'W001', name: 'Widget' });
    const reordered = fingerprint('POST', '/api/widgets', { name: 'Widget', code: 'W001' });
    expect(reordered).toEqual(base);

    expect(fingerprint('PUT', '/api/widgets', { code: 'W001', name: 'Widget' })).not.toEqual(base);
    expect(fingerprint('POST', '/api/gadgets', { code: 'W001', name: 'Widget' })).not.toEqual(base);
    const changedBody = fingerprint('POST', '/api/widgets', { code: 'W002', name: 'Widget' });
    expect(changedBody).not.toEqual(base);
    expect(bodyHashOf(changedBody)).not.toBe(bodyHashOf(base));
  });
});

describe('begin and finish', () => {
  let ctx;
  let idem;

  beforeEach(async () => {
    ctx = await buildRepoOnly();
    idem = createIdempotency({ repo: ctx.repo });
  });

  afterEach(() => {
    ctx = null;
    idem = null;
  });

  // @spec DATA-IDEM-003, DATA-ERR-018
  it('holds a new key in flight until finish, rejecting a second request with REQUEST_IN_PROGRESS meanwhile', async () => {
    const req = { userId: ADMIN.id, key: randomUUID(), path: '/api/widgets', body: { code: 'W001', name: 'Widget' } };
    expect(kindOf(await begin(idem, req))).toBe('new');

    await expect(begin(idem, req)).rejects.toMatchObject({ code: 'REQUEST_IN_PROGRESS', status: 409 });
    // Even a different body under the held key is in progress, not a conflict.
    await expect(begin(idem, { ...req, body: { code: 'W009', name: 'Other' } })).rejects.toMatchObject({
      code: 'REQUEST_IN_PROGRESS',
      status: 409,
    });

    await finish(idem, req);
    expect(kindOf(await begin(idem, req))).toBe('new');
    await finish(idem, req);
  });

  // @spec DATA-IDEM-001
  it('scopes the in-flight hold by user: the same key for another user is a new request', async () => {
    const key = randomUUID();
    const body = { code: 'W001', name: 'Widget' };
    expect(kindOf(await begin(idem, { userId: ADMIN.id, key, path: '/api/widgets', body }))).toBe('new');
    expect(kindOf(await begin(idem, { userId: QAS.id, key, path: '/api/widgets', body }))).toBe('new');
    await finish(idem, { userId: ADMIN.id, key });
    await finish(idem, { userId: QAS.id, key });
  });

  // @spec DATA-IDEM-008, DATA-IDEM-019
  it('leaves no trace after finish when nothing committed, so the same key runs again as new', async () => {
    const req = { userId: ADMIN.id, key: randomUUID(), path: '/api/widgets', body: { code: 'W001', name: 'Widget' } };
    expect(kindOf(await begin(idem, req))).toBe('new');
    await finish(idem, req);
    const doc = await storedDocument(ctx);
    expect(doc.idempotencyRecords).toEqual([]);
    expect(kindOf(await begin(idem, { ...req, body: { code: 'W002', name: 'Changed input' } }))).toBe('new');
    await finish(idem, req);
  });
});

describe('lookup of completed requests', () => {
  // @spec DATA-IDEM-006
  it('returns the stored record for a completed key whose fingerprint matches, even with keys reordered', async () => {
    const body = { code: 'W001', name: 'Widget' };
    const widget = buildWidget({ code: 'W001', name: 'Widget' });
    const record = recordFor({ body, status: 201, primary: { collection: 'widgets', id: widget.id, version: 1 } });
    const ctx = await buildRepoOnly({ document: buildDocument({ widgets: [widget], idempotencyRecords: [record] }, { evaluations: true }) });
    const idem = createIdempotency({ repo: ctx.repo });

    const result = await begin(idem, { userId: ADMIN.id, key: record.key, path: '/api/widgets', body: { name: 'Widget', code: 'W001' } });
    expect(kindOf(result)).toBe('replay');
    expect(result.record.id).toBe(record.id);
    // A replayed key is not held in flight.
    const again = await begin(idem, { userId: ADMIN.id, key: record.key, path: '/api/widgets', body });
    expect(kindOf(again)).toBe('replay');
  });

  // @spec DATA-ERR-017
  it('rejects a completed key reused with a different body, path or method with IDEMPOTENCY_CONFLICT and details.originalPath', async () => {
    const body = { code: 'W001', name: 'Widget' };
    const record = recordFor({ body, path: '/api/widgets', status: 201 });
    const ctx = await buildRepoOnly({ document: buildDocument({ idempotencyRecords: [record] }, { evaluations: true }) });
    const idem = createIdempotency({ repo: ctx.repo });
    const conflict = { code: 'IDEMPOTENCY_CONFLICT', status: 409, details: expect.objectContaining({ originalPath: '/api/widgets' }) };

    await expect(begin(idem, { userId: ADMIN.id, key: record.key, path: '/api/widgets', body: { ...body, name: 'Other' } })).rejects.toMatchObject(conflict);
    await expect(begin(idem, { userId: ADMIN.id, key: record.key, path: '/api/gadgets', body })).rejects.toMatchObject(conflict);
    await expect(begin(idem, { userId: ADMIN.id, key: record.key, method: 'PUT', path: '/api/widgets', body })).rejects.toMatchObject(conflict);
  });

  // @spec DATA-IDEM-001
  it('never matches a record of another user: the same key for a different user is new, whatever its body', async () => {
    const record = recordFor({ userId: ADMIN.id, body: { code: 'W001', name: 'Widget' }, status: 201 });
    const ctx = await buildRepoOnly({ document: buildDocument({ idempotencyRecords: [record] }, { evaluations: true }) });
    const idem = createIdempotency({ repo: ctx.repo });

    const result = await begin(idem, { userId: QAS.id, key: record.key, path: '/api/widgets', body: { code: 'W777', name: 'Another' } });
    expect(kindOf(result)).toBe('new');
    await finish(idem, { userId: QAS.id, key: record.key });
  });
});

describe('replay', () => {
  // @spec DATA-IDEM-006
  it('answers with the recorded status and effects, the current projection of the primary record and idempotentReplay true', async () => {
    const widget = buildWidget({ code: 'W001', name: 'Renamed since', version: 3, updatedAtIso: '2026-10-05T15:00:00.000Z' });
    const primary = { collection: 'widgets', id: widget.id, version: 1 };
    const effects = { created: [primary], changed: [] };
    const record = recordFor({ body: { code: 'W001', name: 'Widget' }, status: 201, primary, effects });
    const ctx = await buildRepoOnly({ document: buildDocument({ widgets: [widget], idempotencyRecords: [record] }, { evaluations: true }) });
    const idem = createIdempotency({ repo: ctx.repo });

    const { status, body } = await replay(idem, record);
    expect(status).toBe(201);
    expect(body.data.id).toBe(widget.id);
    expect(body.data.version).toBe(3);
    expect(body.data.name).toBe('Renamed since');
    expect(body.effects).toEqual(effects);
    expect(body.meta.idempotentReplay).toBe(true);
    expect(JSON.stringify(body)).not.toContain(record.id);
  });

  // @spec DATA-IDEM-020
  it('returns the recorded responseData for a request whose subject is not a store record', async () => {
    const record = recordFor({
      path: '/api/widgets/actions/setSecret',
      body: { secret: 'fixture-secret-1' },
      status: 200,
      primary: null,
      effects: { created: [], changed: [] },
      responseData: { changed: true },
    });
    const ctx = await buildRepoOnly({ document: buildDocument({ idempotencyRecords: [record] }, { evaluations: true }) });
    const idem = createIdempotency({ repo: ctx.repo });

    const { status, body } = await replay(idem, record);
    expect(status).toBe(200);
    expect(body.data).toEqual({ changed: true });
    expect(body.meta.idempotentReplay).toBe(true);
  });

  // @spec DATA-IDEM-012
  it('answers a per-item bulk record with 200, the recorded outcomes and errors, and each applied item as its current projection', async () => {
    const a = buildWidget({ code: 'W001', tags: ['blue'], version: 4 });
    const b = buildWidget({ code: 'W002' });
    const recordedError = {
      code: 'INVALID_TRANSITION',
      message: 'This widget cannot make that change in its current status.',
      fields: {},
      details: { status: 'archived', version: 1, allowedFrom: ['draft', 'active'], deleted: false },
    };
    const record = recordFor({ path: '/api/widgets/actions/bulkTagEach', body: { items: [], tag: 'blue' }, status: 200 });
    delete record.primary;
    delete record.effects;
    record.results = [
      { id: a.id, outcome: 'applied' },
      { id: b.id, outcome: 'failed', error: recordedError },
    ];
    const ctx = await buildRepoOnly({ document: buildDocument({ widgets: [a, b], idempotencyRecords: [record] }, { evaluations: true }) });
    const idem = createIdempotency({ repo: ctx.repo });

    const { status, body } = await replay(idem, record);
    expect(status).toBe(200);
    expect(body.meta.idempotentReplay).toBe(true);
    expect(body.data.results).toHaveLength(2);
    expect(body.data.results[0]).toMatchObject({ id: a.id, outcome: 'applied' });
    expect(body.data.results[0].record.version).toBe(4);
    expect(body.data.results[0].record.tags).toEqual(['blue']);
    expect(body.data.results[1]).toEqual({ id: b.id, outcome: 'failed', error: recordedError });
  });
});

describe('records written by a commit', () => {
  // @spec DATA-IDEM-004
  it('appends { id, userId, key, method, path, bodyHash, status, primary, effects, createdAtIso } in the committing transaction', async () => {
    const ctx = await buildRepoOnly();
    const key = randomUUID();
    const body = { name: 'Gadget' };
    const before = ctx.repo.storeRev();
    const result = await transactWithKey(ctx.repo, { userId: ADMIN.id, key, path: '/api/gadgets', body, status: 201 }, (tx) => insertGadget(tx, 'Gadget'));

    expect(ctx.repo.storeRev()).toBe(before + 1);
    const doc = await storedDocument(ctx);
    expect(doc.idempotencyRecords).toHaveLength(1);
    const record = doc.idempotencyRecords[0];
    expect(Object.keys(record).sort()).toEqual(
      ['bodyHash', 'createdAtIso', 'effects', 'id', 'key', 'method', 'path', 'primary', 'status', 'userId'].sort(),
    );
    expect(record.id).toMatch(/^IDK-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(record).toMatchObject({ userId: ADMIN.id, key, method: 'POST', path: '/api/gadgets', status: 201, createdAtIso: START_ISO });
    expect(record.bodyHash).toBe(sha256Hex('{"name":"Gadget"}'));
    const gadgetId = result?.primary?.id ?? doc.gadgets[0].id;
    expect(record.primary).toEqual({ collection: 'gadgets', id: gadgetId, version: 1 });
    expect(record.effects.created).toEqual([{ collection: 'gadgets', id: gadgetId, version: 1 }]);
    expect(doc.gadgets.map((g) => g.id)).toEqual([gadgetId]);
  });

  // @spec DATA-IDEM-019
  it('appends nothing when the transaction changes no record', async () => {
    const ctx = await buildRepoOnly();
    const before = ctx.repo.storeRev();
    await transactWithKey(ctx.repo, { userId: ADMIN.id, key: randomUUID(), path: '/api/gadgets', body: {}, status: 200 }, async () => ({ primary: null }));
    expect(ctx.repo.storeRev()).toBe(before);
    const doc = await storedDocument(ctx);
    expect(doc.idempotencyRecords).toEqual([]);
  });

  // @spec DATA-IDEM-008
  it('appends nothing when the handler throws, so the key stays free', async () => {
    const ctx = await buildRepoOnly();
    const before = ctx.repo.storeRev();
    await expect(
      transactWithKey(ctx.repo, { userId: ADMIN.id, key: randomUUID(), path: '/api/gadgets', body: { name: 'G' }, status: 201 }, async (tx) => {
        await insertGadget(tx, 'G');
        throw new Error('Simulated handler failure.');
      }),
    ).rejects.toThrow('Simulated handler failure.');
    expect(ctx.repo.storeRev()).toBe(before);
    const doc = await storedDocument(ctx);
    expect(doc.idempotencyRecords).toEqual([]);
    expect(doc.gadgets).toEqual([]);
  });

  // @spec DATA-IDEM-017
  it('rejects a second commit for the same (userId, key) and keeps one record, while another user may use the key', async () => {
    const ctx = await buildRepoOnly();
    const key = randomUUID();
    await transactWithKey(ctx.repo, { userId: ADMIN.id, key, path: '/api/gadgets', body: { name: 'One' }, status: 201 }, (tx) => insertGadget(tx, 'One'));
    const rev = ctx.repo.storeRev();

    let error = null;
    try {
      await transactWithKey(ctx.repo, { userId: ADMIN.id, key, path: '/api/gadgets', body: { name: 'Two' }, status: 201 }, (tx) => insertGadget(tx, 'Two'));
    } catch (e) {
      error = e;
    }
    expect(error).not.toBeNull();
    expect(error.code).toBe('INTEGRITY_VIOLATION');
    expect(ctx.repo.storeRev()).toBe(rev);
    let doc = await storedDocument(ctx);
    expect(doc.idempotencyRecords.filter((r) => r.userId === ADMIN.id && r.key === key)).toHaveLength(1);
    expect(doc.gadgets.map((g) => g.name)).toEqual(['One']);

    await transactWithKey(ctx.repo, { userId: QAS.id, key, path: '/api/gadgets', body: { name: 'Three' }, status: 201 }, (tx) => insertGadget(tx, 'Three'));
    doc = await storedDocument(ctx);
    expect(doc.idempotencyRecords.filter((r) => r.key === key).map((r) => r.userId).sort()).toEqual([ADMIN.id, QAS.id].sort());
  });
});
