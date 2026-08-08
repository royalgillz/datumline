// @vitest-environment node
// API tests for the bulk Care Navigator status actions of sub-slice 10a,
// area A8: `POST /api/care-navigators/actions/bulkActivate` and
// `bulkDeactivate` taking `items: [{ careNavigatorId, baseVersion }]` and an
// optional `reason`, applied all or nothing in one transaction, the
// whole-request `409 INVALID_TRANSITION` naming the item already in the target
// status, and the whole-request `409 STALE_VERSION` listing every stale item.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Write Actions and Errors: Bulk activate or deactivate Care Navigators, all
// or nothing; an item already in the target status is `409
// INVALID_TRANSITION` for the whole request with the item's path; audit codes
// `care_navigator.activated` and `care_navigator.deactivated` with `changes`
// and the `reason` when given) and
// docs/intent/data-platform/data-platform-design.md (Optimistic concurrency:
// an all-or-nothing bulk action runs in one transaction and any stale item
// fails the whole request with `details.stale: [{ collection, id, version }]`
// and `details.latest` keyed by ID; every item carries its own integer
// `baseVersion`, a missing one failing on `items.N.baseVersion`).
//
// Store setup (mdata-store-setup.js): a first server creates the Active
// program HAVEN and the Care Navigators Ava Stone, Ben Ortiz and Cal Reyes
// (Active, version 1) and Dee Park (deactivated in setup: Inactive, version
// 2). Each test starts its own server on a copy of that store.
//
// Staged under tests/_pending/slice10/api/master-data/; final location
// tests/api/master-data/ (imports below are relative to that location).
//
// Test data only: every name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubEval, IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createActiveProgram,
  createCareNavigator,
  prepareMasterDataStore,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const HAVEN = 'HAVEN';
const REASON = 'Contact center team restructured for the winter rota.';

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()] },
    setup: async (first) => {
      await createActiveProgram(first.client, { programCode: HAVEN, name: 'Haven' });
      const ava = await createCareNavigator(first.client, { name: 'Ava Stone', programCodes: [HAVEN] });
      const ben = await createCareNavigator(first.client, { name: 'Ben Ortiz', programCodes: [HAVEN] });
      const cal = await createCareNavigator(first.client, { name: 'Cal Reyes', programCodes: [HAVEN] });
      const dee = await createCareNavigator(first.client, { name: 'Dee Park', programCodes: [HAVEN] });
      const res = await first.client.action('careNavigators', dee.id, 'deactivate', { baseVersion: dee.version });
      if (res.status !== 200) throw new Error(`Deactivating Dee Park answered ${res.status}: ${res.text}`);
      return { ava, ben, cal, dee };
    },
  });
});

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document, { extraComponents: [createStubEval()] });
}

function stored(server, id) {
  return server.repo.get('careNavigators', id);
}

/** An item with the stored version as baseVersion. */
function item(server, id) {
  return { careNavigatorId: id, baseVersion: stored(server, id).version };
}

/** A snapshot of every Care Navigator and the audit log, for "changes nothing" checks. */
function snapshot(server) {
  return {
    rev: server.repo.storeRev(),
    careNavigators: structuredClone(server.repo.list('careNavigators', { includeDeleted: true })),
    auditCount: server.repo.list('auditEvents', {}).length,
  };
}

function expectUnchanged(server, before) {
  expect(server.repo.storeRev()).toBe(before.rev);
  expect(server.repo.list('careNavigators', { includeDeleted: true })).toEqual(before.careNavigators);
  expect(server.repo.list('auditEvents', {})).toHaveLength(before.auditCount);
}

describe('POST /api/care-navigators/actions/bulkDeactivate and bulkActivate', () => {
  // @spec MDATA-CN-016, MDATA-CN-017, MDATA-AUDIT-005
  it('deactivates every item in one transaction with one care_navigator.deactivated event per item carrying the reason', async () => {
    const server = await startServer();
    const { ava, ben, cal } = prepared.context;
    const revBefore = server.repo.storeRev();

    const res = await server.client.bulk('careNavigators', 'bulkDeactivate', {
      items: [item(server, ava.id), item(server, ben.id), item(server, cal.id)],
      reason: REASON,
    });
    const body = expectActionEnvelope(res, {
      status: 200,
      changed: [ava, ben, cal].map((cn) => ({ collection: 'careNavigators', id: cn.id, version: 2 })),
    });
    expect(body.effects.created).toEqual([]);
    // All or nothing: one commit for the whole request.
    expect(body.meta.storeRev).toBe(revBefore + 1);
    expect(server.repo.storeRev()).toBe(revBefore + 1);

    for (const cn of [ava, ben, cal]) {
      expect(stored(server, cn.id)).toMatchObject({ status: 'inactive', version: 2, updatedByUserId: ADMIN.id });
    }

    expect(body.meta.auditEventIds).toHaveLength(3);
    const events = body.meta.auditEventIds.map((id) => auditEventById(server, id));
    expect(events.map((e) => e.entityId).sort()).toEqual([ava.id, ben.id, cal.id].sort());
    for (const event of events) {
      expect(event).toMatchObject({ action: 'care_navigator.deactivated', entityType: 'care_navigator', actorUserId: ADMIN.id, reason: REASON });
      expect(event.changes).toEqual([{ field: 'status', from: 'active', to: 'inactive' }]);
    }
  });

  // @spec MDATA-CN-016, MDATA-CN-017, MDATA-AUDIT-005
  it('activates the items without a reason, writing care_navigator.activated with no reason', async () => {
    const server = await startServer();
    const { ava, ben, dee } = prepared.context;
    const deactivated = await server.client.bulk('careNavigators', 'bulkDeactivate', { items: [item(server, ava.id), item(server, ben.id)] });
    expectActionEnvelope(deactivated, { status: 200 });
    const revBefore = server.repo.storeRev();

    const res = await server.client.bulk('careNavigators', 'bulkActivate', {
      items: [item(server, dee.id), item(server, ava.id), item(server, ben.id)],
    });
    const body = expectActionEnvelope(res, {
      status: 200,
      changed: [
        { collection: 'careNavigators', id: dee.id, version: 3 },
        { collection: 'careNavigators', id: ava.id, version: 3 },
        { collection: 'careNavigators', id: ben.id, version: 3 },
      ],
    });
    expect(body.meta.storeRev).toBe(revBefore + 1);
    for (const cn of [dee, ava, ben]) expect(stored(server, cn.id).status).toBe('active');

    const events = body.meta.auditEventIds.map((id) => auditEventById(server, id));
    expect(events).toHaveLength(3);
    for (const event of events) {
      expect(event).toMatchObject({ action: 'care_navigator.activated', entityType: 'care_navigator' });
      expect(event.reason ?? null).toBeNull();
      expect(event.changes).toEqual([{ field: 'status', from: 'inactive', to: 'active' }]);
    }
  });

  // @spec MDATA-CN-016
  it('rejects items without a baseVersion or a careNavigatorId on each item path and changes nothing', async () => {
    const server = await startServer();
    const { ava, ben } = prepared.context;
    const before = snapshot(server);

    const res = await server.client.bulk('careNavigators', 'bulkDeactivate', {
      items: [{ careNavigatorId: ava.id }, { baseVersion: stored(server, ben.id).version }],
    });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.0.baseVersion', 'items.1.careNavigatorId'] });
    expectUnchanged(server, before);
  });
});

describe('all or nothing', () => {
  // @spec MDATA-CN-018, MDATA-CN-017
  it.each([
    ['bulkDeactivate', ['ava', 'dee', 'ben'], 'inactive'],
    ['bulkActivate', ['dee', 'ava'], 'active'],
  ])('answers %s with 409 INVALID_TRANSITION naming the path of the item already in the target status, and changes no item', async (name, keys, target) => {
    const server = await startServer();
    const ids = keys.map((key) => prepared.context[key].id);
    expect(stored(server, ids[1]).status).toBe(target);
    const before = snapshot(server);

    const res = await server.client.bulk('careNavigators', name, { items: ids.map((id) => item(server, id)), reason: REASON });
    const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    const paths = Object.keys(error.fields);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) expect(path).toMatch(/^items\.1(\.|$)/);
    expectUnchanged(server, before);
  });

  // @spec MDATA-CN-019, MDATA-CN-017
  it('answers 409 STALE_VERSION listing every stale item in details.stale and details.latest, and changes no item', async () => {
    const server = await startServer();
    const { ava, ben, cal } = prepared.context;
    const before = snapshot(server);

    const res = await server.client.bulk('careNavigators', 'bulkDeactivate', {
      items: [
        { careNavigatorId: ava.id, baseVersion: 7 },
        item(server, ben.id),
        { careNavigatorId: cal.id, baseVersion: 3 },
      ],
      reason: REASON,
    });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });

    const byId = (a, b) => a.id.localeCompare(b.id);
    expect([...error.details.stale].sort(byId)).toEqual(
      [
        { collection: 'careNavigators', id: ava.id, version: 1 },
        { collection: 'careNavigators', id: cal.id, version: 1 },
      ].sort(byId),
    );
    expect(Object.keys(error.details.latest).sort()).toEqual([ava.id, cal.id].sort());
    expect(error.details.latest[ava.id]).toMatchObject({ id: ava.id, version: 1, name: 'Ava Stone', status: 'active' });
    expect(error.details.latest[cal.id]).toMatchObject({ id: cal.id, version: 1, name: 'Cal Reyes', status: 'active' });

    // The fresh item was not applied either.
    expectUnchanged(server, before);
    expect(stored(server, ben.id).status).toBe('active');
  });
});
