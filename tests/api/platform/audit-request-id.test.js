// @vitest-environment node
// API tests for request IDs and audit events written by requests (Data
// Platform, sub-slice 2a, area 6). Each test starts the in-process server on
// an ephemeral port with a temporary store directory, the manual clock, the
// data component, stub IAM and NOTIF and the fixture component, and reads the
// committed audit events from the store file on disk.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - the logger sink receives one value per log line, a string or an object,
//     and a line belongs to a request when its text contains the request ID;
//   - the server echoes a client X-Request-Id made of letters, digits and hyphens;
//   - runner.run and the jobs route accept the job name `fixture.tick`.
//
// Test data only: no request carries PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';

const AUD_ID_RE = /^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const ACTION_CODE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const IRREGULAR_PAST = new Set(['sent', 'set', 'reset', 'read', 'run', 'held', 'built', 'made', 'done', 'taken', 'given', 'written', 'begun', 'withdrawn', 'chosen']);

let server;
let codeSeq = 0;

function nextCode() {
  codeSeq += 1;
  return `RQ${String(codeSeq).padStart(3, '0')}`;
}

function lineText(line) {
  return typeof line === 'string' ? line : JSON.stringify(line);
}

function requestIdOf(res) {
  return res.headers['x-request-id'];
}

async function storeDoc() {
  return readStoreFile(server.dataPath);
}

async function auditEvents() {
  return (await storeDoc()).auditEvents;
}

async function eventsForRequest(requestId) {
  return (await auditEvents()).filter((e) => e.requestId === requestId);
}

async function waitForStore(predicate, timeoutMs = 2000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const doc = await storeDoc();
    if (predicate(doc)) return doc;
    if (Date.now() > until) throw new Error(`The store did not reach the expected state within ${timeoutMs} ms.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Entity key of a collection: lower_snake_case singular (careNavigators -> care_navigator). */
function entityKeyOf(collection) {
  const snake = collection.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  if (snake.endsWith('ies')) return `${snake.slice(0, -3)}y`;
  if (snake.endsWith('s')) return snake.slice(0, -1);
  return snake;
}

function isPastTense(verb) {
  const last = verb.split('_').pop();
  return last.endsWith('ed') || IRREGULAR_PAST.has(last);
}

async function createWidget(client, overrides = {}) {
  const res = await client.create('widgets', { code: nextCode(), name: 'Widget A', ...overrides });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res;
}

/**
 * The fixture component plus extra registrations. `extra(platform, schemas)`
 * receives the fixture's action request schemas keyed `<collection>.<name>`.
 */
function fixtureWith(extra) {
  const fixture = createFixtureComponent();
  return {
    ...fixture,
    register(platform) {
      const schemas = {};
      const recorder = new Proxy(platform, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (prop === 'action' && typeof value === 'function') {
            return (spec) => {
              schemas[`${spec.collection}.${spec.name}`] = spec.schema;
              return value.call(target, spec);
            };
          }
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      fixture.register(recorder);
      extra(platform, schemas);
    },
  };
}

/** A record action that changes the widget and appends no audit event. */
async function touchWithoutAudit(tx, ctx) {
  const id = ctx.targetId ?? ctx.record?.id;
  const record = await tx.get('widgets', id);
  const next = structuredClone(record);
  next.tags = [...next.tags, 'silent'];
  await tx.update('widgets', id, next, { baseVersion: ctx.input.baseVersion });
  return { primary: { collection: 'widgets', id } };
}

afterEach(async () => {
  await closeAllTestServers();
  server = undefined;
});

// ---------------------------------------------------------------------------

describe('request IDs in log lines and audit events', () => {
  beforeEach(async () => {
    server = await startTestServer();
  });

  // @spec DATA-API-025, DATA-AUDIT-008
  it('writes an echoed client X-Request-Id into the audit event and every log line of the request', async () => {
    const logStart = server.logs.length;
    const res = await server.api.create('widgets', { code: nextCode(), name: 'Widget A' }, { headers: { 'X-Request-Id': 'req-api025-create' } });

    expectActionEnvelope(res, { status: 201 });
    expect(requestIdOf(res)).toBe('req-api025-create');
    const events = await eventsForRequest('req-api025-create');
    expect(events.map((e) => e.id)).toEqual(res.body.meta.auditEventIds);
    expect(events.map((e) => e.action)).toEqual(['widget.created']);
    for (const line of server.logs.slice(logStart)) expect(lineText(line)).toContain('req-api025-create');
  });

  // @spec DATA-API-025, DATA-AUDIT-008
  it('writes a generated request ID into the audit events of the request', async () => {
    const created = await createWidget(server.api);
    const res = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 1, name: 'Widget B' });

    expectActionEnvelope(res);
    const requestId = requestIdOf(res);
    expect(typeof requestId).toBe('string');
    expect(requestId.length).toBeGreaterThan(0);
    expect(requestId).not.toBe(requestIdOf(created));
    const events = await eventsForRequest(requestId);
    expect(events.map((e) => e.action)).toEqual(['widget.updated']);
    expect(events.map((e) => e.id)).toEqual(res.body.meta.auditEventIds);
  });

  // @spec DATA-API-025
  it('logs an unexpected failure with the same request ID the response carries', async () => {
    const created = await createWidget(server.api);
    const logStart = server.logs.length;

    const res = await server.api.action(
      'widgets',
      created.body.data.id,
      'update',
      { baseVersion: 1, name: 'Widget B', defect: 'throw' },
      { headers: { 'X-Request-Id': 'req-api025-failure' } },
    );

    expectErrorEnvelope(res, { status: 500, code: 'INTERNAL_ERROR' });
    expect(res.body.error.details.requestId).toBe('req-api025-failure');
    const lines = server.logs.slice(logStart).map(lineText);
    expect(lines.some((line) => line.includes('req-api025-failure'))).toBe(true);
    for (const line of lines) expect(line).toContain('req-api025-failure');
    expect(await eventsForRequest('req-api025-failure')).toEqual([]);
  });

  // @spec DATA-API-025, DATA-AUDIT-022
  it('writes the request ID into the audit event of every item a per-item bulk action applies', async () => {
    const a = await createWidget(server.api);
    const b = await createWidget(server.api);

    const res = await server.api.bulk(
      'widgets',
      'bulkTagEach',
      { items: [{ id: a.body.data.id, baseVersion: 1 }, { id: b.body.data.id, baseVersion: 1 }], tag: 'green' },
      { headers: { 'X-Request-Id': 'req-api025-bulk' } },
    );

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    const events = await eventsForRequest('req-api025-bulk');
    expect(events.map((e) => e.entityId).sort()).toEqual([a.body.data.id, b.body.data.id].sort());
    for (const event of events) expect(event.action).toBe('widget.tagged');
  });

  // @spec DATA-API-025, DATA-AUDIT-008
  it('writes the request ID into the job.run_requested event and the job name into the events the run writes', async () => {
    server.fixture.job.setMode('change');
    const logStart = server.logs.length;

    const res = await server.api.post('/api/jobs/fixture.tick/actions/run', {}, { headers: { 'X-Request-Id': 'req-api025-job' } });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const doc = await waitForStore((d) => d.auditEvents.some((e) => e.action === 'gadget.created'));
    const requested = doc.auditEvents.filter((e) => e.action === 'job.run_requested');
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({
      requestId: 'req-api025-job',
      actorUserId: TEST_USER.admin.id,
      actorRole: 'administrator',
      source: 'user',
      entityType: 'job',
      programCode: null,
    });
    const jobEvents = doc.auditEvents.filter((e) => e.action === 'gadget.created');
    expect(jobEvents).toHaveLength(1);
    expect(jobEvents[0]).toMatchObject({ jobName: 'fixture.tick', source: 'job', actorUserId: null, actorNameSnapshot: 'System' });
    for (const line of server.logs.slice(logStart).map(lineText)) {
      const run = server.fixture.job.runs[0];
      expect(line.includes('req-api025-job') || (run?.runId != null && line.includes(String(run.runId)))).toBe(true);
    }
  });
});

describe('audit events written by creates and actions', () => {
  beforeEach(async () => {
    server = await startTestServer();
  });

  // @spec DATA-AUDIT-005
  it("takes the actor from the session user, with the user's ID, role and name", async () => {
    const qas = server.as(TEST_USER.qas.id);
    const created = await createWidget(qas);
    const updated = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 1, name: 'Widget B' });
    expectActionEnvelope(updated);

    const events = await auditEvents();
    const byQas = events.find((e) => e.id === created.body.meta.auditEventIds[0]);
    const byAdmin = events.find((e) => e.id === updated.body.meta.auditEventIds[0]);
    expect(byQas).toMatchObject({ actorUserId: TEST_USER.qas.id, actorRole: 'qas', actorNameSnapshot: 'Test QAS', source: 'user' });
    expect(byAdmin).toMatchObject({
      actorUserId: TEST_USER.admin.id,
      actorRole: 'administrator',
      actorNameSnapshot: 'Test Administrator',
      source: 'user',
    });
  });

  // @spec DATA-AUDIT-005
  it('rejects actor fields in a request body and appends no audit event', async () => {
    const before = (await auditEvents()).length;
    const res = await server.as(TEST_USER.qas.id).create('widgets', {
      code: nextCode(),
      name: 'Widget A',
      actorUserId: TEST_USER.admin.id,
      actorRole: 'administrator',
      actorNameSnapshot: 'Test Administrator',
    });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['actorUserId', 'actorRole', 'actorNameSnapshot'] });
    const doc = await storeDoc();
    expect(doc.auditEvents).toHaveLength(before);
    expect(doc.widgets).toEqual([]);
  });

  // @spec DATA-AUDIT-003, DATA-AUDIT-004, DATA-AUDIT-022
  it('appends at least one audit event in the same commit for every fixture create and action', async () => {
    server.clock.set('2026-10-05T15:30:00.000Z');
    const api = server.api;
    const responses = [];
    const record = (label, res) => {
      responses.push({ label, res });
      return res;
    };

    const a = record('create widget', await createWidget(api, { tags: ['blue'] }));
    const aId = a.body.data.id;
    const b = record('create widget with parent', await createWidget(api, { parentWidgetId: aId }));
    const bId = b.body.data.id;
    let aVersion = 1;
    let bVersion = 1;
    const step = async (label, promise, which) => {
      const res = record(label, await promise);
      expectActionEnvelope(res, { status: res.status === 201 ? 201 : 200 });
      if (which === 'a') aVersion = res.body.data.version;
      if (which === 'b') bVersion = res.body.data.version;
      return res;
    };
    await step('update', api.action('widgets', aId, 'update', { baseVersion: aVersion, name: 'Widget A2', tags: ['blue', 'red'] }), 'a');
    await step('addNote', api.action('widgets', aId, 'addNote', { baseVersion: aVersion, text: 'Checked the stage history.' }), 'a');
    await step('transition', api.action('widgets', aId, 'transition', { baseVersion: aVersion, to: 'active' }), 'a');
    await step('softDelete', api.action('widgets', bId, 'softDelete', { baseVersion: bVersion, reason: 'Created by mistake.' }), 'b');
    await step('restore', api.action('widgets', bId, 'restore', { baseVersion: bVersion }), 'b');
    const all = record(
      'bulkTagAll',
      await api.bulk('widgets', 'bulkTagAll', { items: [{ id: aId, baseVersion: aVersion }, { id: bId, baseVersion: bVersion }], tag: 'yellow' }),
    );
    expectActionEnvelope(all);
    expect(all.body.meta.auditEventIds).toHaveLength(2);
    const secret = record('setSecret', await api.bulk('widgets', 'setSecret', { secret: 'fixture-secret-1' }));
    expectActionEnvelope(secret);
    expect(secret.body.meta.auditEventIds).toHaveLength(1);
    await step('create gadget', api.create('gadgets', { name: 'Gadget A', widgetId: aId }));

    const doc = await storeDoc();
    const byId = new Map(doc.auditEvents.map((e) => [e.id, e]));
    for (const { label, res } of responses) {
      const ids = res.body.meta.auditEventIds;
      expect(ids.length, `${label} appended no audit event`).toBeGreaterThan(0);
      for (const id of ids) {
        expect(id).toMatch(AUD_ID_RE);
        const event = byId.get(id);
        expect(event, `${label}: ${id} is not in the store`).toBeDefined();
        expect(event.requestId).toBe(requestIdOf(res));
        expect(event.atIso).toBe('2026-10-05T15:30:00.000Z');
      }
      if (res.body.data && typeof res.body.data === 'object' && 'updatedAtIso' in res.body.data) {
        expect(res.body.data.updatedAtIso).toBe('2026-10-05T15:30:00.000Z');
      }
    }
    const secretEvent = byId.get(secret.body.meta.auditEventIds[0]);
    expect(secretEvent).toMatchObject({ action: 'fixture_secret.changed', entityType: 'fixture_secret', entityId: null, programCode: null });
  });

  // @spec DATA-AUDIT-001, DATA-AUDIT-002, DATA-AUDIT-009
  it('formats every action code as <entity>.<verb_past> and records the entity acted on', async () => {
    const a = await createWidget(server.api);
    const aId = a.body.data.id;
    await server.api.action('widgets', aId, 'update', { baseVersion: 1, name: 'Widget A2' });
    await server.api.action('widgets', aId, 'transition', { baseVersion: 2, to: 'active' });
    await server.api.create('gadgets', { name: 'Gadget A', widgetId: aId });
    await server.api.bulk('widgets', 'setSecret', { secret: 'fixture-secret-2' });

    const doc = await storeDoc();
    const collectionOf = new Map();
    for (const [collection, rows] of Object.entries(doc)) {
      if (!Array.isArray(rows) || collection === 'auditEvents' || collection === 'idempotencyRecords') continue;
      for (const row of rows) if (row && typeof row.id === 'string') collectionOf.set(row.id, collection);
    }
    expect(doc.auditEvents.length).toBeGreaterThanOrEqual(5);
    for (const event of doc.auditEvents) {
      expect(event.action).toMatch(ACTION_CODE_RE);
      const [entity, verb] = event.action.split('.');
      expect(isPastTense(verb), `${event.action} is not past tense`).toBe(true);
      expect(event.entityType).toBe(entity);
      if (event.entityId !== null) {
        const collection = collectionOf.get(event.entityId);
        expect(collection, `${event.entityId} is not a stored record`).toBeDefined();
        expect(entityKeyOf(collection)).toBe(event.entityType);
        const recordRow = doc[collection].find((row) => row.id === event.entityId);
        expect(event.programCode).toBe(recordRow.programCode ?? null);
      }
    }
    const gadgetEvent = doc.auditEvents.find((e) => e.action === 'gadget.created');
    expect(gadgetEvent.programCode).toBeNull();
    const widgetEvent = doc.auditEvents.find((e) => e.action === 'widget.activated');
    expect(widgetEvent).toMatchObject({ entityType: 'widget', entityId: aId, programCode: 'HAVEN' });
  });

  // @spec DATA-AUDIT-010
  it('stores the reason a request gives verbatim', async () => {
    const a = await createWidget(server.api);
    const reason = 'Created by mistake during the demo.\nThe real widget is W001.';

    const res = await server.api.action('widgets', a.body.data.id, 'softDelete', { baseVersion: 1, reason });

    expectActionEnvelope(res);
    const event = (await auditEvents()).find((e) => e.id === res.body.meta.auditEventIds[0]);
    expect(event.action).toBe('widget.deleted');
    expect(event.reason).toBe(reason);
  });

  // @spec DATA-AUDIT-011
  it('stores a field edit as changes: [{ field, from, to }]', async () => {
    const a = await createWidget(server.api, { name: 'Widget A' });

    const res = await server.api.action('widgets', a.body.data.id, 'update', { baseVersion: 1, name: 'Widget B', tags: ['blue'] });

    expectActionEnvelope(res);
    const event = (await auditEvents()).find((e) => e.id === res.body.meta.auditEventIds[0]);
    expect(event.changes).toEqual([
      { field: 'name', from: 'Widget A', to: 'Widget B' },
      { field: 'tags', from: [], to: ['blue'] },
    ]);
  });

  // @spec DATA-AUDIT-021
  it('appends no audit event and commits nothing for reads and queries', async () => {
    const a = await createWidget(server.api);
    const before = await storeDoc();
    const epoch = a.body.meta.storeEpoch;

    await server.api.get('/api/health');
    await server.api.get('/api/admin/health');
    await server.api.get('/api/jobs');
    await server.api.get(`/api/changes?epoch=${encodeURIComponent(epoch)}&sinceRev=0`);
    await server.api.get(`/api/widgets/${encodeURIComponent(a.body.data.id)}`);
    await server.api.get(`/api/widgets?ids=${encodeURIComponent(a.body.data.id)}`);
    const preview = await server.api.query('widgets', 'preview', { code: 'ZZ99', name: 'Preview only' });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);

    const after = await storeDoc();
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.auditEvents).toEqual(before.auditEvents);
  });

  // @spec DATA-AUDIT-022
  it('refuses a commit from a non-exempt action that appends no audit event', async () => {
    await closeAllTestServers();
    const fixture = fixtureWith((platform, schemas) => {
      platform.action({ collection: 'widgets', name: 'touchSilently', kind: 'record', schema: schemas['widgets.restore'], handler: touchWithoutAudit });
    });
    server = await startTestServer({ fixture, iam: createStubIam(), notify: createStubNotify() });
    const a = await createWidget(server.api);
    const before = await storeDoc();

    const res = await server.api.action('widgets', a.body.data.id, 'touchSilently', { baseVersion: 1 });

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION' });
    const after = await storeDoc();
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.widgets).toEqual(before.widgets);
    expect(after.idempotencyRecords).toEqual(before.idempotencyRecords);
  });
});

describe('audit-exempt actions', () => {
  // @spec DATA-AUDIT-024
  it('does not let a component exempt its own action through a registration option', async () => {
    const fixture = fixtureWith((platform, schemas) => {
      platform.action({
        collection: 'widgets',
        name: 'touchSilently',
        kind: 'record',
        schema: schemas['widgets.restore'],
        auditExempt: true,
        exemptFromAudit: true,
        audit: false,
        handler: touchWithoutAudit,
      });
    });

    let started;
    try {
      started = await startTestServer({ fixture, iam: createStubIam(), notify: createStubNotify() });
    } catch (error) {
      // Refusing the registration at startup is a correct outcome.
      expect(error).toBeInstanceOf(Error);
      return;
    }
    server = started;
    const a = await createWidget(server.api);
    const before = await storeDoc();

    const res = await server.api.action('widgets', a.body.data.id, 'touchSilently', { baseVersion: 1 });

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION' });
    const after = await storeDoc();
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.widgets).toEqual(before.widgets);
  });

  // @spec DATA-AUDIT-024
  it('does not exempt an action outside the registry that shares the name markRead', async () => {
    const fixture = fixtureWith((platform, schemas) => {
      platform.action({ collection: 'widgets', name: 'markRead', kind: 'record', schema: schemas['widgets.restore'], handler: touchWithoutAudit });
    });
    server = await startTestServer({ fixture, iam: createStubIam(), notify: createStubNotify() });
    const a = await createWidget(server.api);
    const before = await storeDoc();

    const res = await server.api.action('widgets', a.body.data.id, 'markRead', { baseVersion: 1 });

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION' });
    const after = await storeDoc();
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.widgets).toEqual(before.widgets);
  });
});
