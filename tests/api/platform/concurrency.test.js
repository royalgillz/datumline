// @vitest-environment node
//
// API tests for optimistic concurrency on single-record actions
// (data-platform design, Shared conventions: Optimistic concurrency; Versioning
// and Optimistic Concurrency), against the in-process server with the fixture
// component. Multi-record and bulk behavior is in bulk.test.js.
//
// The caller's projection of details.latest comes from a stub IAM project()
// that marks each record with the reader and masks the name for QAS users, so
// the test can see that the server used IAM's projection.
//
// Module contracts this file relies on (data-platform design, Module Map): repo.get and repo.storeRev may be
// sync or async (awaited).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubIam } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { DESIGN_TIMINGS, START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const MASKED_NAME = 'Masked for QAS';

async function getRecord(server, collection, id) {
  return server.repo.get(collection, id);
}

async function storeRevOf(server) {
  return server.repo.storeRev();
}

function projectingIam() {
  return createStubIam({
    project(collection, record, actor) {
      if (!record) return record;
      const projected = { ...record, projectedFor: actor?.userId ?? null };
      if (actor?.role === 'qas') projected.name = MASKED_NAME;
      return projected;
    },
  });
}

function deletedMark() {
  return { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Removed for the test.' };
}

/** Every single-record fixture action with an otherwise valid body, without baseVersion. */
function actionBodies() {
  return [
    ['update', { name: 'Renamed' }],
    ['addNote', { text: 'A note.' }],
    ['softDelete', { reason: 'Not needed.' }],
    ['restore', {}],
    ['transition', { to: 'active' }],
  ];
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('baseVersion is required on every change to an existing record', () => {
  // @spec DATA-CONC-001
  it('answers a single-record action without baseVersion with 422 VALIDATION_FAILED and fields.baseVersion', async () => {
    const widget = buildWidget();
    const deleted = buildWidget({ deleted: deletedMark() });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget, deleted] }) });
    for (const [name, body] of actionBodies()) {
      const target = name === 'restore' ? deleted : widget;
      const res = await server.api.action('widgets', target.id, name, body);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    }
    expect((await getRecord(server, 'widgets', widget.id)).version).toBe(1);
  });

  // @spec DATA-CONC-001
  it('answers a non-integer baseVersion with 422 VALIDATION_FAILED and fields.baseVersion', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    for (const baseVersion of ['1', 1.5, null, true, [1], { version: 1 }]) {
      const res = await server.api.action('widgets', widget.id, 'update', { baseVersion, name: 'Renamed' });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    }
  });
});

describe('stale baseVersion', () => {
  // @spec DATA-CONC-002
  it('changes nothing and answers 409 STALE_VERSION when baseVersion differs from the stored version', async () => {
    const widget = buildWidget({ version: 3 });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const before = await readStoreText(server.dataPath);
    const rev = await storeRevOf(server);

    for (const baseVersion of [2, 4]) {
      const res = await server.api.action('widgets', widget.id, 'update', { baseVersion, name: 'Renamed' });
      expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
    }
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect(await storeRevOf(server)).toBe(rev);
    const stored = await getRecord(server, 'widgets', widget.id);
    expect(stored.version).toBe(3);
    expect(stored.name).toBe(widget.name);
  });

  // The second writer waits in the writer queue while the first commits. The
  // shortened test wait limit (200 ms) can be shorter than one commit's file
  // write, fsync and rename under full-suite load, which would answer the
  // second writer 503 STORE_BUSY before it reaches the baseVersion check; this
  // test is about that check, so it runs with the designed 10 s wait limit
  // (DATA-SEAM-005 allows the shortening; the STORE_BUSY tests keep it).
  // @spec DATA-CONC-002
  it('lets the first of two writers with the same baseVersion win and answers the second with STALE_VERSION', async () => {
    const widget = buildWidget();
    const server = await startTestServer({
      store: buildDocument({ widgets: [widget] }),
      timings: { ...TEST_TIMINGS, writerWaitLimitMs: DESIGN_TIMINGS.writerWaitLimitMs },
    });
    const [a, b] = await Promise.all([
      server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'First writer' }),
      server.as(TEST_USER.qaLead.id).action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Second writer' }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    const winner = a.status === 200 ? a : b;
    expectErrorEnvelope(loser, { code: 'STALE_VERSION', details: { baseVersion: 1, version: 2 } });
    const stored = await getRecord(server, 'widgets', widget.id);
    expect(stored.version).toBe(2);
    expect(stored.name).toBe(winner.body.data.name);
  });

  // @spec DATA-CONC-003
  it('includes the latest record as projected for the caller, baseVersion and version in details', async () => {
    const widget = buildWidget({ version: 3, name: 'Stored name' });
    const server = await startTestServer({ iam: projectingIam(), store: buildDocument({ widgets: [widget] }) });

    const res = await server.as(QAS.id).action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed' });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 1, version: 3 } });
    expect(Object.keys(error.details).sort()).toEqual(['baseVersion', 'latest', 'requestId', 'version']);
    expect(error.details.latest).toMatchObject({ id: widget.id, version: 3, projectedFor: QAS.id, name: MASKED_NAME });

    const asAdmin = await server.api.action('widgets', widget.id, 'update', { baseVersion: 2, name: 'Renamed' });
    const adminError = expectErrorEnvelope(asAdmin, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 2, version: 3 } });
    expect(adminError.details.latest).toMatchObject({ id: widget.id, version: 3, projectedFor: ADMIN.id, name: 'Stored name' });
  });
});

describe('which records baseVersion asserts', () => {
  // @spec DATA-CONC-004
  it('checks baseVersion only against the primary record, not a record the request references', async () => {
    const parent = buildWidget({ version: 7 });
    const child = buildWidget({ version: 2 });
    const server = await startTestServer({ store: buildDocument({ widgets: [parent, child] }) });

    // baseVersion 2 is the child's version; the parent's version (7) is not compared.
    const res = await server.api.action('widgets', child.id, 'update', { baseVersion: 2, parentWidgetId: parent.id });
    expectActionEnvelope(res, {
      primary: { id: child.id, version: 3 },
      changed: [{ collection: 'widgets', id: child.id, version: 3 }],
      created: [],
    });
    expect((await getRecord(server, 'widgets', parent.id)).version).toBe(7);
  });

  // @spec DATA-CONC-002, DATA-CONC-004
  it('applies the action and bumps the version by one when baseVersion matches', async () => {
    const widget = buildWidget({ version: 4 });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const rev = await storeRevOf(server);
    const res = await server.api.action('widgets', widget.id, 'addNote', { baseVersion: 4, text: 'Checked.' });
    const body = expectActionEnvelope(res, { primary: { id: widget.id, version: 5 } });
    expect(body.data.notes.map((n) => n.text)).toEqual(['Checked.']);
    expect(await storeRevOf(server)).toBe(rev + 1);

    const again = await server.api.action('widgets', widget.id, 'addNote', { baseVersion: 4, text: 'Second try.' });
    expectErrorEnvelope(again, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 4, version: 5 } });
  });
});
