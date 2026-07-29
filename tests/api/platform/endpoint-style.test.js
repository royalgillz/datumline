// @vitest-environment node
//
// API tests for the endpoint style and the success bodies (data-platform
// design, Shared conventions: Endpoint style, Record envelope; Store Model:
// Soft delete and restore), against the in-process server with the fixture
// component's `widgets` collection.
//
// Visibility comes from stub IAM rules: canSee hides records of programs
// outside the caller's scope and soft-deleted records from everyone but
// Administrators, and scopeFilter gives the matching program constraint.
//
// Module contracts this file relies on (data-platform design, Module Map;
// the fixture registers no read routes of its own):
//   - the platform serves the standard reads, GET /api/<collection> (list,
//     ids, field filters, cursor and limit) and GET /api/<collection>/:id,
//     for every collection registered with reads: true (the fixture's
//     widgets and gadgets), with IAM canSee, scopeFilter and project applied;
//   - list filters compare a stored field with the parameter of the same name;
//   - an invalid list parameter (limit above 200, a fromIso that is not an ISO
//     instant) is 422 VALIDATION_FAILED at query.<name>;
//   - a query answers { data, ... } like the other success bodies;
//   - platform.action and platform.query throw for a name that is not a
//     camelCase verb;
//   - an unrouted method (PATCH, PUT, DELETE) answers 404 NOT_FOUND in the error
//     envelope.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createFixtureComponent, createStubIam, createStubNotify, widgetSchema } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, nextTestId, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';
import { createRegistry } from '../../../server/registry.js';

const ADMIN = TEST_USER.admin;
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

function scopedIam() {
  return createStubIam({
    canSee(actor, collection, record) {
      if (!record) return false;
      if (actor?.isAdministrator) return true;
      if (record.deleted) return false;
      if (record.programCode == null) return true;
      return Boolean(actor?.programCodes?.has(record.programCode));
    },
    scopeFilter: (actor) => (actor?.isAdministrator ? {} : { programCodes: [...(actor?.programCodes ?? [])] }),
  });
}

function deletedMark() {
  return { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Removed for the test.' };
}

/** Follows nextCursor from the first page and returns every page. */
async function allPages(client, query) {
  const pages = [];
  let cursor;
  for (let i = 0; i < 20; i += 1) {
    const res = await client.get('/api/widgets', { query: { ...query, cursor } });
    expectReadEnvelope(res, { list: true });
    pages.push(res.body);
    cursor = res.body.meta.nextCursor;
    if (cursor === null) return pages;
  }
  throw new Error('More than 20 pages.');
}

const ids = (records) => records.map((r) => r.id);
const noop = async () => ({ primary: null });

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('reads', () => {
  // @spec DATA-API-002, DATA-API-019
  it('reads one record at GET /api/<collection>/:id as { data, meta: { storeEpoch, storeRev } }', async () => {
    const widget = buildWidget({ name: 'Widget read' });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.get(`/api/widgets/${widget.id}`);
    const body = expectReadEnvelope(res, { list: false });
    expect(body.data).toMatchObject({ id: widget.id, version: 1, name: 'Widget read' });
    expect(body.meta).toEqual({ storeEpoch: await server.repo.storeEpoch(), storeRev: await storeRevOf(server) });
  });

  // @spec DATA-API-001, DATA-API-020
  it('lists at GET /api/<collection> as { data, meta: { storeEpoch, storeRev, nextCursor } } with no optional keys', async () => {
    const widgets = [buildWidget(), buildWidget(), buildWidget()];
    const server = await startTestServer({ store: buildDocument({ widgets }) });
    const res = await server.api.get('/api/widgets');
    const body = expectReadEnvelope(res, { list: true });
    expect(Object.keys(body.meta).sort()).toEqual(['nextCursor', 'storeEpoch', 'storeRev']);
    expect(body.meta.nextCursor).toBeNull();
    expect(ids(body.data).sort()).toEqual(ids(widgets).sort());
  });

  // @spec DATA-API-003, DATA-API-021, DATA-API-020
  it('reads several by ?ids=a,b,c and lists absent and out-of-scope IDs alike in meta.missing', async () => {
    const visible = buildWidget();
    const outside = buildWidget({ programCode: 'OTHER' });
    const absentId = nextTestId('WID');
    const server = await startTestServer({ iam: scopedIam(), store: buildDocument({ widgets: [visible, outside] }) });

    const res = await server.as(QAS.id).get(`/api/widgets?ids=${visible.id},${outside.id},${absentId}`);
    const body = expectReadEnvelope(res, { list: true });
    expect(ids(body.data)).toEqual([visible.id]);
    expect([...body.meta.missing].sort()).toEqual([absentId, outside.id].sort());
    expect(JSON.stringify(body)).not.toContain('OTHER');
  });

  // @spec DATA-API-014
  it('filters a list by query parameters named after the fields they filter', async () => {
    const draft = buildWidget({ status: 'draft' });
    const active = buildWidget({ status: 'active' });
    const other = buildWidget({ status: 'active', programCode: 'OTHER' });
    const server = await startTestServer({ store: buildDocument({ widgets: [draft, active, other] }) });

    const byStatus = expectReadEnvelope(await server.api.get('/api/widgets', { query: { status: 'active' } }), { list: true });
    expect(ids(byStatus.data).sort()).toEqual([active.id, other.id].sort());
    const both = expectReadEnvelope(await server.api.get('/api/widgets', { query: { status: 'active', programCode: 'HAVEN' } }), { list: true });
    expect(ids(both.data)).toEqual([active.id]);
  });

  // @spec DATA-API-015
  it('accepts several values for one parameter as a comma-separated list', async () => {
    const draft = buildWidget({ status: 'draft' });
    const active = buildWidget({ status: 'active' });
    const archived = buildWidget({ status: 'archived' });
    const server = await startTestServer({ store: buildDocument({ widgets: [draft, active, archived] }) });
    const res = await server.api.get('/api/widgets?status=draft,archived');
    expect(ids(expectReadEnvelope(res, { list: true }).data).sort()).toEqual([draft.id, archived.id].sort());
  });

  // @spec DATA-API-016
  it('accepts a time range as fromIso and toIso and rejects a value that is not an ISO instant', async () => {
    const server = await startTestServer({ store: buildDocument({ widgets: [buildWidget()] }) });
    const ok = await server.api.get('/api/widgets', { query: { fromIso: '2026-10-01T00:00:00.000Z', toIso: '2026-10-31T00:00:00.000Z' } });
    expectReadEnvelope(ok, { list: true });
    const bad = await server.api.get('/api/widgets', { query: { fromIso: 'last tuesday' } });
    expectErrorEnvelope(bad, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.fromIso'] });
  });

  // @spec DATA-API-017
  it('pages with an opaque cursor and a default limit of 50', async () => {
    const widgets = Array.from({ length: 55 }, () => buildWidget());
    const server = await startTestServer({ store: buildDocument({ widgets }) });
    const pages = await allPages(server.api, {});
    expect(pages.map((p) => p.data.length)).toEqual([50, 5]);
    expect(typeof pages[0].meta.nextCursor).toBe('string');
    const seen = pages.flatMap((p) => ids(p.data));
    expect(new Set(seen).size).toBe(55);
    expect([...seen].sort()).toEqual(ids(widgets).sort());
  });

  // @spec DATA-API-017
  it('accepts a limit up to 200 and rejects a larger one at query.limit', async () => {
    const widgets = Array.from({ length: 5 }, () => buildWidget());
    const server = await startTestServer({ store: buildDocument({ widgets }) });
    const pages = await allPages(server.api, { limit: 2 });
    expect(pages.map((p) => p.data.length)).toEqual([2, 2, 1]);
    expectReadEnvelope(await server.api.get('/api/widgets', { query: { limit: 200 } }), { list: true });
    const res = await server.api.get('/api/widgets', { query: { limit: 201 } });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.limit'] });
  });

  // @spec DATA-API-018
  it('applies IAM scope before pagination, so every page is full of visible records', async () => {
    const programs = ['HAVEN', 'OTHER', 'OTHER', 'HAVEN', 'OTHER', 'OTHER', 'HAVEN', 'OTHER'];
    const widgets = programs.map((programCode) => buildWidget({ programCode }));
    const server = await startTestServer({ iam: scopedIam(), store: buildDocument({ widgets }) });
    const pages = await allPages(server.as(QAS.id), { limit: 2 });
    expect(pages.map((p) => p.data.length)).toEqual([2, 1]);
    const seen = pages.flatMap((p) => p.data);
    expect(seen.every((w) => w.programCode === 'HAVEN')).toBe(true);
    expect(ids(seen).sort()).toEqual(ids(widgets.filter((w) => w.programCode === 'HAVEN')).sort());
  });
});

describe('soft-deleted records in reads', () => {
  // @spec DATA-STORE-015
  it('leaves soft-deleted records out of a list unless includeDeleted=true and IAM permits it', async () => {
    const live = buildWidget();
    const deleted = buildWidget({ deleted: deletedMark() });
    const server = await startTestServer({ iam: scopedIam(), store: buildDocument({ widgets: [live, deleted] }) });

    const adminDefault = expectReadEnvelope(await server.api.get('/api/widgets'), { list: true });
    expect(ids(adminDefault.data)).toEqual([live.id]);
    const adminAll = expectReadEnvelope(await server.api.get('/api/widgets?includeDeleted=true'), { list: true });
    expect(ids(adminAll.data).sort()).toEqual([live.id, deleted.id].sort());
    const qasAll = expectReadEnvelope(await server.as(QAS.id).get('/api/widgets?includeDeleted=true'), { list: true });
    expect(ids(qasAll.data)).toEqual([live.id]);
  });

  // @spec DATA-STORE-016, DATA-ERR-014
  it('returns a soft-deleted record by ID to a caller allowed to see it and 404 NOT_FOUND to everyone else', async () => {
    const deleted = buildWidget({ deleted: deletedMark() });
    const server = await startTestServer({ iam: scopedIam(), store: buildDocument({ widgets: [deleted] }) });

    const asAdmin = expectReadEnvelope(await server.api.get(`/api/widgets/${deleted.id}`), { list: false });
    expect(asAdmin.data.deleted).toEqual(deletedMark());

    const asQas = await server.as(QAS.id).get(`/api/widgets/${deleted.id}`);
    const missing = await server.as(QAS.id).get(`/api/widgets/${nextTestId('WID')}`);
    const a = expectErrorEnvelope(asQas, { status: 404, code: 'NOT_FOUND' });
    const b = expectErrorEnvelope(missing, { status: 404, code: 'NOT_FOUND' });
    expect(a.message).toBe(b.message);
  });
});

describe('creates, actions and queries', () => {
  // @spec DATA-API-004, DATA-API-022, DATA-API-023
  it('creates at POST /api/<collection> with 201, a Location header and the action body', async () => {
    const server = await startTestServer();
    const rev = await storeRevOf(server);
    const res = await server.api.create('widgets', { code: 'CW1', name: 'Widget one' });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ code: 'CW1', name: 'Widget one', version: 1, createdByUserId: ADMIN.id, deleted: null });
    expect(body.data.id).toMatch(/^WID-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(body.effects.created).toContainEqual({ collection: 'widgets', id: body.data.id, version: 1 });
    expect(body.effects.changed).toEqual([]);
    expect(body.meta.storeRev).toBe(rev + 1);
    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(res.headers.location).toMatch(new RegExp(`/api/widgets/${body.data.id}$`));

    const read = await server.api.get(res.headers.location.replace(/^https?:\/\/[^/]+/, ''));
    expect(expectReadEnvelope(read, { list: false }).data.id).toBe(body.data.id);
  });

  // @spec DATA-API-005, DATA-API-011, DATA-API-023
  it('edits a field with the update action at POST /api/<collection>/:id/actions/update', async () => {
    const widget = buildWidget({ name: 'Old name' });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const rev = await storeRevOf(server);

    const res = await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'New name' });
    const body = expectActionEnvelope(res, {
      primary: { id: widget.id, version: 2 },
      changed: [{ collection: 'widgets', id: widget.id, version: 2 }],
      created: [],
    });
    expect(body.data.name).toBe('New name');
    expect(body.data.updatedByUserId).toBe(ADMIN.id);
    expect(body.meta.storeRev).toBe(rev + 1);
    expect(body.meta.storeEpoch).toBe(await server.repo.storeEpoch());
    expect(body.meta.auditEventIds).toHaveLength(1);
    const events = await listRecords(server, 'auditEvents', {});
    const event = events.find((e) => e.id === body.meta.auditEventIds[0]);
    expect(event).toMatchObject({ action: 'widget.updated', entityId: widget.id });
  });

  // @spec DATA-API-011
  it('deletes through an owner-defined action that sets deleted in place and keeps the record', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.action('widgets', widget.id, 'softDelete', { baseVersion: 1, reason: 'Duplicate entry.' });
    const body = expectActionEnvelope(res, { primary: { id: widget.id, version: 2 } });
    expect(body.data.deleted).toEqual({ atIso: START_ISO, byUserId: ADMIN.id, reason: 'Duplicate entry.' });
    expect((await getRecord(server, 'widgets', widget.id)).deleted).not.toBeNull();
  });

  // @spec DATA-API-006
  it('serves collection-level actions at POST /api/<collection>/actions/<actionName>', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.post('/api/widgets/actions/bulkTagAll', { items: [{ id: widget.id, baseVersion: 1 }], tag: 'checked' });
    expectActionEnvelope(res, { changed: [{ collection: 'widgets', id: widget.id, version: 2 }] });
  });

  // @spec DATA-API-007
  it('serves a read-only query at POST /api/<collection>/queries/<queryName> without an Idempotency-Key and writes nothing', async () => {
    const taken = buildWidget({ code: 'TAKEN1' });
    const server = await startTestServer({ store: buildDocument({ widgets: [taken] }) });
    const before = await readStoreText(server.dataPath);
    const rev = await storeRevOf(server);

    const res = await server.api.query('widgets', 'preview', { code: 'TAKEN1', name: '  Preview  ' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ code: 'TAKEN1', name: 'Preview', codeTaken: true });
    const again = await server.api.query('widgets', 'preview', { code: 'FREE1', name: 'Preview' });
    expect(again.body.data.codeTaken).toBe(false);

    expect(await storeRevOf(server)).toBe(rev);
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect(await listRecords(server, 'idempotencyRecords', {})).toEqual([]);
  });

  // @spec DATA-API-043
  it('answers the meta keys a query handler adds beside storeEpoch and storeRev, which stay the platform own', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    const metaQuery = {
      key: 'meta-query',
      register(platform) {
        platform.query({
          collection: 'widgets',
          name: 'withMeta',
          schema: z.strictObject({}),
          handler(view, { meta }) {
            meta.marker = 'from-handler';
            meta.storeRev = -1;
            return { ok: true };
          },
        });
      },
    };
    const server = await startTestServer({ iam, notify, fixture, components: [dataComponent, iam.component, notify.component, fixture, metaQuery] });
    const rev = await storeRevOf(server);

    const res = await server.api.query('widgets', 'withMeta', {});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ok: true });
    expect(res.body.meta).toEqual({ marker: 'from-handler', storeEpoch: await server.repo.storeEpoch(), storeRev: rev });
  });

  // @spec DATA-API-046
  it('passes the request ID, the X-Request-Id of the response, to a query handler as requestId', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    const idQuery = {
      key: 'request-id-query',
      register(platform) {
        platform.query({
          collection: 'widgets',
          name: 'echoRequestId',
          schema: z.strictObject({}),
          handler: (view, { requestId }) => ({ requestId }),
        });
      },
    };
    const server = await startTestServer({ iam, notify, fixture, components: [dataComponent, iam.component, notify.component, fixture, idQuery] });

    const res = await server.api.query('widgets', 'echoRequestId', {});
    expect(res.status).toBe(200);
    expect(typeof res.body.data.requestId).toBe('string');
    expect(res.body.data.requestId).toBe(res.headers['x-request-id']);
  });

  // @spec DATA-API-009
  it('names actions and queries with camelCase verbs and refuses any other spelling', async () => {
    const registry = createRegistry();
    dataComponent.register(registry);
    createFixtureComponent().register(registry);
    // A record action's body is its input (with baseVersion), never the whole record (DATA-STORE-024, DATA-CONC-001).
    const actionSchema = z.strictObject({ baseVersion: z.number().int() });
    for (const name of ['mark_read', 'MarkRead', 'mark-read', 'markread!', '']) {
      expect(
        () => registry.action({ collection: 'widgets', name, kind: 'record', schema: actionSchema, handler: noop }),
        `action ${JSON.stringify(name)}`,
      ).toThrow();
      expect(
        () => registry.query({ collection: 'widgets', name, schema: widgetSchema, handler: noop }),
        `query ${JSON.stringify(name)}`,
      ).toThrow();
    }
    expect(() => registry.action({ collection: 'widgets', name: 'returnForRework', kind: 'record', schema: actionSchema, handler: noop })).not.toThrow();
    expect(() => registry.query({ collection: 'widgets', name: 'checkDuplicates', schema: widgetSchema, handler: noop })).not.toThrow();
  });

  // @spec DATA-API-010
  it('exposes no PATCH, PUT or DELETE route', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const before = await readStoreText(server.dataPath);
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      for (const path of [`/api/widgets/${widget.id}`, '/api/widgets']) {
        const res = await server.api.raw(method, path, { body: { baseVersion: 1, name: 'Changed' } });
        expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
      }
    }
    expect(await readStoreText(server.dataPath)).toBe(before);
  });
});

describe('no whole record and no unknown field from a client', () => {
  // @spec DATA-STORE-024
  it('rejects record envelope fields in a create body with 422 VALIDATION_FAILED on each', async () => {
    const server = await startTestServer();
    const rev = await storeRevOf(server);
    const res = await server.api.create('widgets', {
      code: 'CW1',
      name: 'Widget one',
      id: nextTestId('WID'),
      version: 1,
      createdAtIso: START_ISO,
      createdByUserId: ADMIN.id,
      updatedAtIso: START_ISO,
      updatedByUserId: ADMIN.id,
      deleted: null,
    });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['createdAtIso', 'createdByUserId', 'deleted', 'id', 'updatedAtIso', 'updatedByUserId', 'version'],
    });
    expect(await storeRevOf(server)).toBe(rev);
  });

  // @spec DATA-STORE-024
  it('rejects a whole record sent to an action', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const { id, version, createdAtIso, createdByUserId, updatedAtIso, updatedByUserId, deleted, notes, stages, status, code } = widget;
    const res = await server.api.action('widgets', widget.id, 'update', {
      baseVersion: 1,
      id,
      version,
      createdAtIso,
      createdByUserId,
      updatedAtIso,
      updatedByUserId,
      deleted,
      notes,
      stages,
      status,
      code,
    });
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields).sort()).toEqual(
      ['code', 'createdAtIso', 'createdByUserId', 'deleted', 'id', 'notes', 'stages', 'status', 'updatedAtIso', 'updatedByUserId', 'version'].sort(),
    );
    expect((await getRecord(server, 'widgets', widget.id)).version).toBe(1);
  });

  // @spec DATA-API-032
  it('rejects an unknown body field with 422 VALIDATION_FAILED and creates nothing', async () => {
    const server = await startTestServer();
    const rev = await storeRevOf(server);
    const res = await server.api.create('widgets', { code: 'CW1', name: 'Widget one', color: 'blue' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['color'] });
    expect(await storeRevOf(server)).toBe(rev);
    expect(await listRecords(server, 'widgets', { includeDeleted: true })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Standard reads by registration, strict list parameters and the time field.
//
// A local test component, `gizmo`, registers two collections with two-word
// camelCase names so the kebab-case path is observable: `gizmoParts` with
// reads: true and timeField `madeAtIso`, and `gizmoNotes` without reads.

const GIZMO_PREFIXES = Object.freeze({ GZP: 'Test gizmo part', GZN: 'Test gizmo note' });

const gizmoEnvelopeShape = {
  id: z.string(),
  version: z.number().int().min(1),
  createdAtIso: z.string(),
  createdByUserId: z.string().nullable(),
  updatedAtIso: z.string(),
  updatedByUserId: z.string().nullable(),
};

const gizmoPartSchema = z.strictObject({ ...gizmoEnvelopeShape, label: z.string(), madeAtIso: z.string() });
const gizmoNoteSchema = z.strictObject({ ...gizmoEnvelopeShape, text: z.string() });

function gizmoCollectionOptions(idKind, schema, extra = {}) {
  return {
    owner: 'GIZMO',
    schema,
    idKind,
    softDelete: false,
    appendOnly: false,
    appendOnlyArrays: [],
    immutableElements: {},
    naturalKeys: [],
    references: {},
    ...extra,
  };
}

const gizmoComponent = Object.freeze({
  key: 'gizmo',
  register(platform) {
    for (const [prefix, record] of Object.entries(GIZMO_PREFIXES)) platform.prefix(prefix, { owner: 'GIZMO', record });
    platform.collection('gizmoParts', gizmoCollectionOptions('GZP', gizmoPartSchema, { reads: true, timeField: 'madeAtIso' }));
    platform.collection('gizmoNotes', gizmoCollectionOptions('GZN', gizmoNoteSchema));
  },
});

function gizmoRecord(prefix, fields) {
  return {
    id: nextTestId(prefix),
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    ...fields,
  };
}

async function startWithGizmo(store) {
  const iam = createStubIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  return startTestServer({ iam, notify, fixture, store, components: [dataComponent, iam.component, notify.component, fixture, gizmoComponent] });
}

describe('standard reads by registration', () => {
  // @spec DATA-API-033
  it('serves list and read-one at the kebab-case path of a collection registered with reads: true', async () => {
    const part = gizmoRecord('GZP', { label: 'Part one', madeAtIso: START_ISO });
    const server = await startWithGizmo(buildDocument({ gizmoParts: [part], gizmoNotes: [] }));

    const list = expectReadEnvelope(await server.api.get('/api/gizmo-parts'), { list: true });
    expect(ids(list.data)).toEqual([part.id]);
    const one = expectReadEnvelope(await server.api.get(`/api/gizmo-parts/${part.id}`), { list: false });
    expect(one.data).toMatchObject({ id: part.id, label: 'Part one' });

    expectErrorEnvelope(await server.api.get('/api/gizmoParts'), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.get(`/api/gizmoParts/${part.id}`), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec DATA-API-033
  it('serves no read route for a collection registered without reads', async () => {
    const note = gizmoRecord('GZN', { text: 'Fictional note.' });
    const server = await startWithGizmo(buildDocument({ gizmoParts: [], gizmoNotes: [note] }));

    expectErrorEnvelope(await server.api.get('/api/gizmo-notes'), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.get(`/api/gizmo-notes/${note.id}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.get(`/api/gizmo-notes?ids=${note.id}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.get('/api/idempotency-records'), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('strict list parameters', () => {
  // @spec DATA-API-034
  it('rejects a list parameter that is neither a standard parameter nor a top-level field at query.<name>', async () => {
    const server = await startTestServer({ store: buildDocument({ widgets: [buildWidget()] }) });
    const res = await server.api.get('/api/widgets', { query: { color: 'blue' } });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.color'] });

    for (const query of [{ status: 'draft' }, { code: 'W001' }, { ids: nextTestId('WID') }, { includeDeleted: 'false' }, { limit: 1 }]) {
      expectReadEnvelope(await server.api.get('/api/widgets', { query }), { list: true });
    }
  });

  // @spec DATA-API-034
  it('rejects an invalid limit, time bound, includeDeleted value or cursor at query.<name>', async () => {
    const server = await startTestServer({ store: buildDocument({ widgets: [buildWidget(), buildWidget()] }) });
    const cases = [
      [{ limit: 0 }, 'query.limit'],
      [{ limit: 201 }, 'query.limit'],
      [{ limit: 'ten' }, 'query.limit'],
      [{ fromIso: '2026-10-05' }, 'query.fromIso'],
      [{ toIso: 'tomorrow' }, 'query.toIso'],
      [{ includeDeleted: 'yes' }, 'query.includeDeleted'],
      [{ cursor: 'not-a-cursor-the-server-issued' }, 'query.cursor'],
    ];
    for (const [query, path] of cases) {
      const res = await server.api.get('/api/widgets', { query });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [path] });
    }

    const firstPage = expectReadEnvelope(await server.api.get('/api/widgets', { query: { limit: 1 } }), { list: true });
    expect(typeof firstPage.meta.nextCursor).toBe('string');
    expectReadEnvelope(await server.api.get('/api/widgets', { query: { limit: 1, cursor: firstPage.meta.nextCursor } }), { list: true });
  });
});

describe('empty values on field filters', () => {
  // @spec DATA-API-044
  it('answers 422 VALIDATION_FAILED at query.<name> for a field parameter with no value, and drops empty items between commas', async () => {
    const draft = buildWidget({ status: 'draft' });
    const archived = buildWidget({ status: 'archived' });
    const server = await startTestServer({ store: buildDocument({ widgets: [draft, archived] }) });
    for (const value of ['', ',', ' , ']) {
      const res = await server.api.get('/api/widgets', { query: { status: value } });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.status'] });
    }
    const both = await server.api.get('/api/widgets', { query: { status: '', code: '' } });
    expectErrorEnvelope(both, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.code', 'query.status'] });

    const res = await server.api.get('/api/widgets?status=draft,,archived,');
    expect(ids(expectReadEnvelope(res, { list: true }).data).sort()).toEqual([draft.id, archived.id].sort());
  });
});

describe('no query string on creates, actions and queries', () => {
  // @spec DATA-API-045
  it('answers 422 VALIDATION_FAILED at query.<name> for every query-string parameter on a create, a record action, a collection action and a query, and commits nothing', async () => {
    const widget = buildWidget({ name: 'Old name' });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const rev = await storeRevOf(server);
    const qs = `?recipientUserId=${encodeURIComponent(QAS.id)}&dryRun=true`;
    const requests = [
      () => server.api.post(`/api/widgets${qs}`, { code: 'CW9', name: 'Widget nine' }),
      () => server.api.post(`/api/widgets/${widget.id}/actions/update${qs}`, { baseVersion: 1, name: 'New name' }),
      () => server.api.post(`/api/widgets/actions/bulkTagAll${qs}`, { items: [{ id: widget.id, baseVersion: 1 }], tag: 'checked' }),
      () => server.api.post(`/api/widgets/queries/preview${qs}`, { code: 'FREE1', name: 'Preview' }, { idempotencyKey: null }),
    ];
    for (const send of requests) {
      const res = await send();
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.dryRun', 'query.recipientUserId'] });
    }
    expect(await storeRevOf(server)).toBe(rev);
    expect((await getRecord(server, 'widgets', widget.id)).name).toBe('Old name');
    expect(await listRecords(server, 'idempotencyRecords', {})).toEqual([]);

    // The same requests without the query string still succeed.
    expectActionEnvelope(await server.api.post(`/api/widgets/${widget.id}/actions/update`, { baseVersion: 1, name: 'New name' }), {});
  });
});

describe('time range on the registered time field', () => {
  // @spec DATA-API-035
  it('filters on createdAtIso by default: at or after fromIso and before toIso', async () => {
    const at = (iso) => buildWidget({ createdAtIso: iso, updatedAtIso: iso });
    const early = at('2026-10-01T00:00:00.000Z');
    const onFrom = at('2026-10-02T00:00:00.000Z');
    const inside = at('2026-10-03T12:00:00.000Z');
    const onTo = at('2026-10-04T00:00:00.000Z');
    const server = await startTestServer({ store: buildDocument({ widgets: [early, onFrom, inside, onTo] }) });

    const res = await server.api.get('/api/widgets', { query: { fromIso: '2026-10-02T00:00:00.000Z', toIso: '2026-10-04T00:00:00.000Z' } });
    expect(ids(expectReadEnvelope(res, { list: true }).data).sort()).toEqual([onFrom.id, inside.id].sort());

    const fromOnly = await server.api.get('/api/widgets', { query: { fromIso: '2026-10-03T00:00:00.000Z' } });
    expect(ids(expectReadEnvelope(fromOnly, { list: true }).data).sort()).toEqual([inside.id, onTo.id].sort());
    const toOnly = await server.api.get('/api/widgets', { query: { toIso: '2026-10-02T00:00:00.000Z' } });
    expect(ids(expectReadEnvelope(toOnly, { list: true }).data)).toEqual([early.id]);
  });

  // @spec DATA-API-035
  it('filters on the timeField a collection registers instead of createdAtIso', async () => {
    const madeEarly = gizmoRecord('GZP', { label: 'Made early', madeAtIso: '2026-09-01T00:00:00.000Z', createdAtIso: '2026-10-03T00:00:00.000Z' });
    const madeLater = gizmoRecord('GZP', { label: 'Made later', madeAtIso: '2026-10-03T00:00:00.000Z', createdAtIso: '2026-09-01T00:00:00.000Z' });
    const server = await startWithGizmo(buildDocument({ gizmoParts: [madeEarly, madeLater], gizmoNotes: [] }));

    const res = await server.api.get('/api/gizmo-parts', { query: { fromIso: '2026-10-01T00:00:00.000Z', toIso: '2026-10-10T00:00:00.000Z' } });
    expect(ids(expectReadEnvelope(res, { list: true }).data)).toEqual([madeLater.id]);
    const before = await server.api.get('/api/gizmo-parts', { query: { toIso: '2026-10-01T00:00:00.000Z' } });
    expect(ids(expectReadEnvelope(before, { list: true }).data)).toEqual([madeEarly.id]);
  });
});
