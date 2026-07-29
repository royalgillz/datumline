// @vitest-environment node
//
// API tests for collection-level bulk actions in both declared modes
// (data-platform design, Shared conventions: Optimistic concurrency;
// Repository and JSON Store: Idempotency), against the in-process server with
// the fixture component's bulkTagAll (all or nothing) and bulkTagEach (per
// item) actions on `widgets`. Each item is { id, baseVersion }; each applied
// item gains the request's tag.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - platform.action throws for a bulkMode other than 'all_or_nothing' and
//     'per_item', and registry.actionFor(collection, name) returns the
//     registration with its bulkMode (the registry is built with the data
//     and fixture components, as createServer would);
//   - repo.get, repo.list and repo.storeRev may be sync or async (awaited);
//     repo.list returns an array (or { items } / { data }; see toArray);
//   - audit event IDs are monotonic ULIDs from one transaction clock, so their
//     order is the commit order (ID Allocation).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFixtureComponent, createStubIam, widgetSchema } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { createRegistry } from '../../../server/registry.js';

const QAS = TEST_USER.qas;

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

function item(widget, baseVersion = widget.version) {
  return { id: widget.id, baseVersion };
}

function projectingIam() {
  return createStubIam({
    project: (collection, record, actor) => (record ? { ...record, projectedFor: actor?.userId ?? null } : record),
  });
}

/** Three draft widgets (versions 1, 2, 1) and one archived widget. */
function bulkStore() {
  const w1 = buildWidget({ version: 1 });
  const w2 = buildWidget({ version: 2 });
  const w3 = buildWidget({ version: 1 });
  const archived = buildWidget({ status: 'archived', version: 1 });
  return { w1, w2, w3, archived, document: buildDocument({ widgets: [w1, w2, w3, archived] }) };
}

async function tagsOf(server, ...widgets) {
  return Promise.all(widgets.map(async (w) => (await getRecord(server, 'widgets', w.id)).tags));
}

const noop = async () => ({ primary: null });

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('bulk mode declaration', () => {
  // @spec DATA-CONC-006
  it('accepts exactly the two bulk modes and keeps the declared mode on the registration', async () => {
    const registry = createRegistry();
    dataComponent.register(registry);
    createFixtureComponent().register(registry);
    expect(registry.actionFor('widgets', 'bulkTagAll').bulkMode).toBe('all_or_nothing');
    expect(registry.actionFor('widgets', 'bulkTagEach').bulkMode).toBe('per_item');
    for (const [index, bulkMode] of ['sometimes', 'allOrNothing', 'PER_ITEM', 42].entries()) {
      expect(
        () =>
          registry.action({
            collection: 'widgets',
            name: `bulkTagOther${index}`,
            kind: 'collection',
            bulkMode,
            schema: widgetSchema,
            handler: noop,
          }),
        `bulkMode ${String(bulkMode)}`,
      ).toThrow();
    }
  });
});

describe('all-or-nothing mode', () => {
  // @spec DATA-CONC-007
  it('applies every item in one transaction', async () => {
    const { w1, w2, w3, document } = bulkStore();
    const server = await startTestServer({ store: document });
    const rev = await storeRevOf(server);

    const res = await server.api.bulk('widgets', 'bulkTagAll', { items: [item(w1), item(w2), item(w3)], tag: 'reviewed' });
    const body = expectActionEnvelope(res, {
      changed: [
        { collection: 'widgets', id: w1.id, version: 2 },
        { collection: 'widgets', id: w2.id, version: 3 },
        { collection: 'widgets', id: w3.id, version: 2 },
      ],
      created: [],
    });
    expect(body.meta.auditEventIds).toHaveLength(3);
    expect(await storeRevOf(server)).toBe(rev + 1);
    expect(body.meta.storeRev).toBe(rev + 1);
    expect(await tagsOf(server, w1, w2, w3)).toEqual([['reviewed'], ['reviewed'], ['reviewed']]);
  });

  // @spec DATA-CONC-007
  it('applies no item when any item fails a rule', async () => {
    const { w1, w3, archived, document } = bulkStore();
    const server = await startTestServer({ store: document });
    const before = await readStoreText(server.dataPath);

    const res = await server.api.bulk('widgets', 'bulkTagAll', { items: [item(w1), item(archived), item(w3)], tag: 'reviewed' });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect(await tagsOf(server, w1, w3)).toEqual([[], []]);
  });

  // @spec DATA-CONC-008, DATA-CONC-004
  it('applies no item and lists every stale item with the latest records keyed by ID', async () => {
    const { w1, w2, w3, document } = bulkStore();
    const server = await startTestServer({ iam: projectingIam(), store: document });
    const before = await readStoreText(server.dataPath);

    // w1 is current; w2 (stored 2) and w3 (stored 1) are stale.
    const res = await server.as(QAS.id).bulk('widgets', 'bulkTagAll', {
      items: [item(w1), item(w2, 1), item(w3, 4)],
      tag: 'reviewed',
    });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
    const byId = (a, b) => a.id.localeCompare(b.id);
    expect([...error.details.stale].sort(byId)).toEqual(
      [
        { collection: 'widgets', id: w2.id, version: 2 },
        { collection: 'widgets', id: w3.id, version: 1 },
      ].sort(byId),
    );
    expect(Object.keys(error.details.latest).sort()).toEqual([w2.id, w3.id].sort());
    expect(error.details.latest[w2.id]).toMatchObject({ id: w2.id, version: 2, projectedFor: QAS.id });
    expect(error.details.latest[w3.id]).toMatchObject({ id: w3.id, version: 1, projectedFor: QAS.id });
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect(await tagsOf(server, w1, w2, w3)).toEqual([[], [], []]);
  });

  // @spec DATA-CONC-004
  it('checks each item against its own baseVersion', async () => {
    const { w1, w2, document } = bulkStore();
    const server = await startTestServer({ store: document });
    const res = await server.api.bulk('widgets', 'bulkTagAll', { items: [item(w1, 1), item(w2, 2)], tag: 'reviewed' });
    expectActionEnvelope(res, {
      changed: [
        { collection: 'widgets', id: w1.id, version: 2 },
        { collection: 'widgets', id: w2.id, version: 3 },
      ],
    });
  });

  // @spec DATA-CONC-001, DATA-ERR-006
  it('reports each item missing a valid baseVersion at items.<n>.baseVersion', async () => {
    const { w1, w2, w3, document } = bulkStore();
    const server = await startTestServer({ store: document });
    const res = await server.api.bulk('widgets', 'bulkTagAll', {
      items: [item(w1), { id: w2.id }, item(w3, '1')],
      tag: 'reviewed',
    });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.1.baseVersion', 'items.2.baseVersion'] });
    expect(await tagsOf(server, w1)).toEqual([[]]);
  });
});

describe('per-item mode', () => {
  // @spec DATA-CONC-009, DATA-CONC-010
  it('applies items in request order, each in its own transaction, and reports each outcome', async () => {
    const { w1, w3, archived, document } = bulkStore();
    const server = await startTestServer({ store: document });
    const rev = await storeRevOf(server);

    const res = await server.api.bulk('widgets', 'bulkTagEach', { items: [item(w3), item(archived), item(w1)], tag: 'reviewed' });
    expect(res.status).toBe(200);
    const results = res.body.data.results;
    expect(results.map((r) => [r.id, r.outcome])).toEqual([
      [w3.id, 'applied'],
      [archived.id, 'failed'],
      [w1.id, 'applied'],
    ]);

    // The failed middle item did not undo the first: each item had its own transaction.
    expect(await tagsOf(server, w3, archived, w1)).toEqual([['reviewed'], [], ['reviewed']]);
    // Two item commits plus the one commit that writes the request's idempotency record.
    expect(await storeRevOf(server)).toBe(rev + 3);

    const tagged = (await listRecords(server, 'auditEvents', {}))
      .filter((e) => e.action === 'widget.tagged')
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((e) => e.entityId);
    expect(tagged).toEqual([w3.id, w1.id]);
  });

  // @spec DATA-CONC-010
  it('gives each applied item its record and each failed item an error in the error object shape', async () => {
    const { w1, w2, archived, document } = bulkStore();
    const server = await startTestServer({ store: document });

    const res = await server.api.bulk('widgets', 'bulkTagEach', {
      items: [item(w1), item(archived), item(w2, 1)],
      tag: 'reviewed',
    });
    expect(res.status).toBe(200);
    const [applied, wrongStatus, stale] = res.body.data.results;

    expect(applied).toMatchObject({ id: w1.id, outcome: 'applied' });
    expect(applied.record).toMatchObject({ id: w1.id, version: 2, tags: ['reviewed'] });
    expect(applied.error).toBeUndefined();

    for (const failed of [wrongStatus, stale]) {
      expect(failed.outcome).toBe('failed');
      expect(failed.record).toBeUndefined();
      expect(Object.keys(failed.error).sort()).toEqual(['code', 'details', 'fields', 'message']);
      expect(failed.error.fields).toEqual({});
      expect(failed.error.message).toMatch(/[.!?]$/);
    }
    expect(wrongStatus.error.code).toBe('INVALID_TRANSITION');
    expect(wrongStatus.error.details).toMatchObject({ status: 'archived', version: 1, deleted: false });
    expect(stale.error.code).toBe('STALE_VERSION');
    expect(stale.error.details).toMatchObject({ baseVersion: 1, version: 2 });
  });
});

describe('one Idempotency-Key covers the whole bulk request', () => {
  // @spec DATA-CONC-011
  it('replays a per-item request under its key without applying any item twice', async () => {
    const { w1, w3, archived, document } = bulkStore();
    const server = await startTestServer({ store: document });
    const body = { items: [item(w1), item(archived), item(w3)], tag: 'reviewed' };

    const first = await server.api.bulk('widgets', 'bulkTagEach', body);
    expect(first.status).toBe(200);
    const rev = await storeRevOf(server);

    const replay = await server.api.bulk('widgets', 'bulkTagEach', body, { idempotencyKey: first.idempotencyKey });
    expect(replay.status).toBe(200);
    expect(replay.body.data.results.map((r) => [r.id, r.outcome])).toEqual(first.body.data.results.map((r) => [r.id, r.outcome]));
    expect(replay.body.data.results[0].record).toMatchObject({ id: w1.id, version: 2 });
    expect(replay.body.data.results[1].error.code).toBe('INVALID_TRANSITION');
    expect(await storeRevOf(server)).toBe(rev);
    expect((await getRecord(server, 'widgets', w1.id)).version).toBe(2);
    expect((await getRecord(server, 'widgets', w3.id)).version).toBe(2);
  });

  // @spec DATA-CONC-011
  it('replays an all-or-nothing request under its key as one request', async () => {
    const { w1, w2, document } = bulkStore();
    const server = await startTestServer({ store: document });
    const body = { items: [item(w1), item(w2)], tag: 'reviewed' };

    const first = await server.api.bulk('widgets', 'bulkTagAll', body);
    expectActionEnvelope(first);
    const rev = await storeRevOf(server);

    const replay = await server.api.bulk('widgets', 'bulkTagAll', body, { idempotencyKey: first.idempotencyKey });
    const replayed = expectActionEnvelope(replay, { replay: true });
    expect(replayed.effects).toEqual(first.body.effects);
    expect(await storeRevOf(server)).toBe(rev);
    expect(await tagsOf(server, w1, w2)).toEqual([['reviewed'], ['reviewed']]);
  });

  // @spec DATA-CONC-011, DATA-CHECK-006
  it('requires the Idempotency-Key header on a bulk request in either mode', async () => {
    const { w1, document } = bulkStore();
    const server = await startTestServer({ store: document });
    for (const name of ['bulkTagAll', 'bulkTagEach']) {
      const res = await server.api.bulk('widgets', name, { items: [item(w1)], tag: 'reviewed' }, { idempotencyKey: null });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    }
    expect(await tagsOf(server, w1)).toEqual([[]]);
  });
});
