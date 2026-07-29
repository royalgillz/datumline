// @vitest-environment node
// HTTP tests for idempotency on per-item bulk actions: the key held in flight
// until the last item, one transaction per item without an idempotency
// record, the final record with `results`, replay, and the retry after the
// server stopped before the final record was written.
//
// The fixture's `bulkTagEach` action (per-item mode) adds a tag to each listed
// widget; an archived widget fails its item with INVALID_TRANSITION.
// Each test starts the in-process server on 127.0.0.1 on an ephemeral port
// with a fresh temporary store directory and the manual clock (startTestServer).
//
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, resetBuilderIds, sha256Hex, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreFile, removeWithRetry } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';

const ADMIN = TEST_USER.admin;
const BULK_PATH = '/api/widgets/actions/bulkTagEach';
const BULK_RECORD_KEYS = ['bodyHash', 'createdAtIso', 'id', 'key', 'method', 'path', 'results', 'status', 'userId'];

// --- local helpers -----------------------------------------------------------

const openGates = new Set();
const keptDirs = new Set();

function createGate() {
  let releaseFn;
  let reachedFn;
  const released = new Promise((resolve) => {
    releaseFn = resolve;
  });
  const reached = new Promise((resolve) => {
    reachedFn = resolve;
  });
  const gate = {
    reached,
    hit() {
      reachedFn();
      return released;
    },
    release() {
      releaseFn();
      openGates.delete(gate);
    },
  };
  openGates.add(gate);
  return gate;
}

/** Wraps the fixture so the handler of one widgets action waits on `gate` whenever `when(ctx)` is true. */
function gateAction(fixture, actionName, gate, when) {
  return {
    key: fixture.key,
    register(platform) {
      const proxy = new Proxy(platform, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (prop === 'action') {
            return (def) => {
              if (def.collection !== 'widgets' || def.name !== actionName) return target.action(def);
              const handler = def.handler;
              return target.action({
                ...def,
                handler: async (tx, ctx) => {
                  if (when(ctx)) await gate.hit();
                  return handler(tx, ctx);
                },
              });
            };
          }
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      fixture.register(proxy);
    },
  };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function recordsFor(doc, key, userId = ADMIN.id) {
  return doc.idempotencyRecords.filter((r) => r.key === key && r.userId === userId);
}

function widgetIn(doc, id) {
  return doc.widgets.find((w) => w.id === id);
}

/** Three stored widgets: two drafts and one archived (its item fails). */
function threeWidgets() {
  const a = buildWidget({ code: 'W001', name: 'Widget A' });
  const b = buildWidget({ code: 'W002', name: 'Widget B' });
  const c = buildWidget({ code: 'W003', name: 'Widget C', status: 'archived' });
  return { a, b, c, document: buildDocument({ widgets: [a, b, c] }) };
}

function bulkBody(widgets, tag = 'blue') {
  return { items: widgets.map((w) => ({ id: w.id, baseVersion: w.version })), tag };
}

function expectBulkResponse(res, { replay }) {
  expect(res.status).toBe(200);
  expect(Array.isArray(res.body.data.results)).toBe(true);
  expect(res.body.meta.idempotentReplay).toBe(replay);
  return res.body.data.results;
}

async function stopAndReadDisk(server) {
  await server.close();
  keptDirs.add(server.dir);
  return readStoreFile(server.dataPath);
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  for (const gate of [...openGates]) gate.release();
  await closeAllTestServers();
  for (const dir of keptDirs) await removeWithRetry(dir);
  keptDirs.clear();
});

// -----------------------------------------------------------------------------

describe('per-item bulk commits', () => {
  // @spec DATA-IDEM-010, DATA-IDEM-011
  it('commits each item in its own transaction and then writes one record with results in place of primary and effects', async () => {
    const { a, b, document } = threeWidgets();
    const server = await startTestServer({ store: document });
    const rev0 = server.repo.storeRev();
    const body = bulkBody([a, b]);

    const res = await server.api.bulk('widgets', 'bulkTagEach', body);
    const results = expectBulkResponse(res, { replay: false });
    expect(results.map((r) => [r.id, r.outcome])).toEqual([
      [a.id, 'applied'],
      [b.id, 'applied'],
    ]);

    const doc = await readStoreFile(server.dataPath);
    // Two item transactions plus one transaction for the idempotency record.
    expect(doc.storeRev).toBe(rev0 + 3);
    expect(widgetIn(doc, a.id)).toMatchObject({ version: 2, tags: ['blue'] });
    expect(widgetIn(doc, b.id)).toMatchObject({ version: 2, tags: ['blue'] });

    const records = recordsFor(doc, res.idempotencyKey);
    expect(records).toHaveLength(1);
    const [record] = records;
    expect(Object.keys(record).sort()).toEqual([...BULK_RECORD_KEYS].sort());
    expect(record).toMatchObject({ userId: ADMIN.id, key: res.idempotencyKey, method: 'POST', path: BULK_PATH, status: 200 });
    expect(record.bodyHash).toBe(sha256Hex(canonical(body)));
    expect(record.results).toEqual([
      { id: a.id, outcome: 'applied' },
      { id: b.id, outcome: 'applied' },
    ]);
  });

  // @spec DATA-IDEM-010, DATA-IDEM-009
  it('holds the key in flight while items are left, with each finished item already committed without a record', async () => {
    const { a, b, document } = threeWidgets();
    const gate = createGate();
    const fixture = createFixtureComponent();
    const iam = createStubIam();
    const notify = createStubNotify();
    const components = [dataComponent, iam.component, notify.component, gateAction(fixture, 'bulkTagEach', gate, (ctx) => ctx.item?.id === b.id)];
    const server = await startTestServer({ store: document, fixture, iam, notify, components });
    const rev0 = server.repo.storeRev();
    const body = bulkBody([a, b]);
    const key = '0f4a3c55-8a59-4f43-9d38-5a2f7b0e9c11';

    const pending = server.api.bulk('widgets', 'bulkTagEach', body, { idempotencyKey: key });
    await gate.reached;

    // Item one is committed on its own; the request's record is not written yet.
    expect(server.repo.storeRev()).toBe(rev0 + 1);
    expect(server.repo.get('widgets', a.id).version).toBe(2);
    expect(server.repo.get('widgets', b.id).version).toBe(1);
    const midway = await readStoreFile(server.dataPath);
    expect(widgetIn(midway, a.id).tags).toEqual(['blue']);
    expect(recordsFor(midway, key)).toEqual([]);

    const same = await server.api.bulk('widgets', 'bulkTagEach', body, { idempotencyKey: key });
    expectErrorEnvelope(same, { status: 409, code: 'REQUEST_IN_PROGRESS', fields: [], details: {}, exactDetails: true });
    expect(same.headers['retry-after']).toBe('1');
    const different = await server.api.bulk('widgets', 'bulkTagEach', bulkBody([a, b], 'green'), { idempotencyKey: key });
    expectErrorEnvelope(different, { status: 409, code: 'REQUEST_IN_PROGRESS' });

    gate.release();
    expectBulkResponse(await pending, { replay: false });
    const replay = await server.api.bulk('widgets', 'bulkTagEach', body, { idempotencyKey: key });
    expectBulkResponse(replay, { replay: true });
    expect(server.repo.storeRev()).toBe(rev0 + 3);
  });
});

describe('per-item bulk replay', () => {
  // @spec DATA-IDEM-011, DATA-IDEM-012
  it('replays 200 with the outcomes and errors as recorded and each applied item as its current projection', async () => {
    const { a, c, document } = threeWidgets();
    const server = await startTestServer({ store: document });
    const rev0 = server.repo.storeRev();
    const body = bulkBody([a, c]);

    const original = await server.api.bulk('widgets', 'bulkTagEach', body);
    const results = expectBulkResponse(original, { replay: false });
    expect(results[0]).toMatchObject({ id: a.id, outcome: 'applied' });
    expect(results[1]).toMatchObject({ id: c.id, outcome: 'failed', error: { code: 'INVALID_TRANSITION' } });

    let doc = await readStoreFile(server.dataPath);
    // One applied item plus the record transaction; the failed item committed nothing.
    expect(doc.storeRev).toBe(rev0 + 2);
    const [record] = recordsFor(doc, original.idempotencyKey);
    expect(record.results).toHaveLength(2);
    expect(record.results[0]).toEqual({ id: a.id, outcome: 'applied' });
    expect(record.results[1]).toMatchObject({ id: c.id, outcome: 'failed', error: { code: 'INVALID_TRANSITION' } });
    expect(Object.keys(record.results[1].error).sort()).toEqual(['code', 'details', 'fields', 'message']);

    const renamed = await server.api.action('widgets', a.id, 'update', { baseVersion: 2, name: 'Renamed after bulk' });
    expect(renamed.status).toBe(200);
    const revBeforeReplay = server.repo.storeRev();

    const replay = await server.api.bulk('widgets', 'bulkTagEach', body, { idempotencyKey: original.idempotencyKey });
    const replayed = expectBulkResponse(replay, { replay: true });
    expect(replayed).toHaveLength(2);
    expect(replayed[0]).toMatchObject({ id: a.id, outcome: 'applied' });
    expect(replayed[0].record).toMatchObject({ id: a.id, version: 3, name: 'Renamed after bulk', tags: ['blue'] });
    expect(replayed[1]).toEqual({ id: c.id, outcome: 'failed', error: record.results[1].error });
    expect(server.repo.storeRev()).toBe(revBeforeReplay);

    doc = await readStoreFile(server.dataPath);
    expect(widgetIn(doc, a.id).tags).toEqual(['blue']);
  });

  // @spec DATA-ERR-017
  it('rejects the bulk key reused with a different body with IDEMPOTENCY_CONFLICT naming the bulk path', async () => {
    const { a, b, document } = threeWidgets();
    const server = await startTestServer({ store: document });
    const original = await server.api.bulk('widgets', 'bulkTagEach', bulkBody([a, b]));
    expect(original.status).toBe(200);

    const reused = await server.api.bulk('widgets', 'bulkTagEach', bulkBody([a, b], 'green'), { idempotencyKey: original.idempotencyKey });
    expectErrorEnvelope(reused, { status: 409, code: 'IDEMPOTENCY_CONFLICT', details: { originalPath: BULK_PATH }, exactDetails: true });
  });
});

describe('retry after a stop before the final record', () => {
  // @spec DATA-IDEM-013
  it('runs the request again and fails each item applied the first time with 409 STALE_VERSION instead of applying it twice', async () => {
    const { a, b, document } = threeWidgets();
    const fs = createFaultyFs();
    const first = await startTestServer({ store: document, fs, keepDir: true });
    const body = bulkBody([a, b]);
    const key = '6c1d2e8a-4b7f-4a39-8e65-1f0d9c3b2a77';

    // The two item commits write the store; the third write (the request's
    // idempotency record) fails, standing in for a stop before that record.
    let storeRenames = 0;
    fs.setFail('rename', {
      code: 'ENOSPC',
      times: 1,
      match: (p) => typeof p === 'string' && p.includes('data.json.tmp') && ++storeRenames === 3,
    });
    await first.api.bulk('widgets', 'bulkTagEach', body, { idempotencyKey: key });
    const stopped = await stopAndReadDisk(first);
    expect(widgetIn(stopped, a.id)).toMatchObject({ version: 2, tags: ['blue'] });
    expect(widgetIn(stopped, b.id)).toMatchObject({ version: 2, tags: ['blue'] });
    expect(recordsFor(stopped, key)).toEqual([]);
    const taggedBefore = stopped.auditEvents.filter((e) => e.action === 'widget.tagged').length;
    expect(taggedBefore).toBe(2);

    const second = await startTestServer({ store: stopped });
    const retry = await second.api.bulk('widgets', 'bulkTagEach', body, { idempotencyKey: key });
    const results = expectBulkResponse(retry, { replay: false });
    expect(results).toHaveLength(2);
    for (const [index, widget] of [a, b].entries()) {
      expect(results[index]).toMatchObject({
        id: widget.id,
        outcome: 'failed',
        error: { code: 'STALE_VERSION', details: expect.objectContaining({ baseVersion: 1, version: 2 }) },
      });
    }

    const after = await readStoreFile(second.dataPath);
    expect(widgetIn(after, a.id)).toMatchObject({ version: 2, tags: ['blue'] });
    expect(widgetIn(after, b.id)).toMatchObject({ version: 2, tags: ['blue'] });
    expect(after.auditEvents.filter((e) => e.action === 'widget.tagged')).toHaveLength(taggedBefore);
    const [record] = recordsFor(after, key);
    expect(record.results.map((r) => [r.id, r.outcome, r.error?.code])).toEqual([
      [a.id, 'failed', 'STALE_VERSION'],
      [b.id, 'failed', 'STALE_VERSION'],
    ]);
  });
});
