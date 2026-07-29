// @vitest-environment node
// HTTP tests for idempotency on creates and single-record and collection
// actions: the record written with a commit, replay, conflicts, the in-flight
// map, failures that leave the key free, restart durability, client aborts,
// non-record subjects, pruning, and that records are never exposed.
// Per-item bulk idempotency is in idempotency-bulk.test.js.
//
// Each test starts the in-process server on 127.0.0.1 on an ephemeral port
// with a fresh temporary store directory and the manual clock (startTestServer).
//
// Slow handlers: a test that needs a request to stay running wraps the
// fixture component so one of its action handlers waits on a gate before
// running. The wrapper goes through the fixture's own register(platform); only
// the handler of the chosen action is replaced.
//
// Test data only: no record holds PHI.

import { randomUUID } from 'node:crypto';
import http from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { resetBuilderIds, sha256Hex, TEST_USER } from '../../helpers/server/record-builders.js';
import { readStoreFile, removeWithRetry } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RECORD_KEYS = ['bodyHash', 'createdAtIso', 'effects', 'id', 'key', 'method', 'path', 'primary', 'status', 'userId'];
const IDK_RE = /^IDK-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

// --- local helpers -----------------------------------------------------------

const openGates = new Set();
const keptDirs = new Set();

/** A gate a handler waits on: `reached` resolves when a handler arrives, `release` lets it run. */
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

/** Starts a server whose widgets `action` handler waits on a gate when `when(ctx)` holds. */
async function startGatedServer({ action = 'create', when = () => true, ...opts } = {}) {
  const gate = createGate();
  const fixture = createFixtureComponent();
  const iam = createStubIam();
  const notify = createStubNotify();
  const components = [dataComponent, iam.component, notify.component, gateAction(fixture, action, gate, when)];
  const server = await startTestServer({ ...opts, fixture, iam, notify, components });
  return { server, gate };
}

/** The canonical JSON the fingerprint hashes: sorted keys, no whitespace. */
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

async function diskDoc(server) {
  return readStoreFile(server.dataPath);
}

function recordsFor(doc, key, userId = ADMIN.id) {
  return doc.idempotencyRecords.filter((r) => r.key === key && r.userId === userId);
}

function widgetBody(code, name = `Widget ${code}`) {
  return { code, name };
}

async function waitUntil(predicate, { timeoutMs = 3000, intervalMs = 10 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > until) throw new Error(`Condition not met within ${timeoutMs} ms.`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Sends a create the test can abort before the response arrives. */
function sendAbortable(server, path, body, key, userId = ADMIN.id) {
  const payload = JSON.stringify(body);
  const req = http.request(new URL(path, server.url), {
    method: 'POST',
    agent: false,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      Origin: TEST_ORIGIN,
      'X-Test-User': userId,
      'X-Groundline-Expected-User': userId,
      'Idempotency-Key': key,
    },
  });
  const outcome = new Promise((resolve) => {
    req.on('response', (res) => {
      res.resume();
      resolve({ status: res.statusCode });
    });
    req.on('error', (error) => resolve({ error }));
  });
  req.end(payload);
  return { abort: () => req.destroy(), outcome };
}

/** Closes a server keeping its directory, and returns the store document it left on disk. */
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

describe('idempotency record written with the commit', () => {
  // @spec DATA-IDEM-004
  it('writes { id, userId, key, method, path, bodyHash, status, primary, effects, createdAtIso } for a create', async () => {
    const server = await startTestServer();
    const body = widgetBody('W001');
    const res = await server.api.create('widgets', body);
    const out = expectActionEnvelope(res, { status: 201, primary: { version: 1 } });

    const doc = await diskDoc(server);
    const [record] = recordsFor(doc, res.idempotencyKey);
    expect(doc.idempotencyRecords).toHaveLength(1);
    expect(Object.keys(record).sort()).toEqual([...RECORD_KEYS].sort());
    expect(record.id).toMatch(IDK_RE);
    expect(record).toMatchObject({
      userId: ADMIN.id,
      key: res.idempotencyKey,
      method: 'POST',
      path: '/api/widgets',
      status: 201,
      createdAtIso: START_ISO,
    });
    expect(record.bodyHash).toBe(sha256Hex(canonical(body)));
    expect(record.primary).toEqual({ collection: 'widgets', id: out.data.id, version: 1 });
    expect(record.effects).toEqual(out.effects);
    // Same transaction: the record is in the same committed document as the change.
    expect(doc.storeRev).toBe(out.meta.storeRev);
    expect(doc.widgets.map((w) => w.id)).toEqual([out.data.id]);
  });

  // @spec DATA-IDEM-004
  it('writes status 200, the action path and the primary at its new version for a record action', async () => {
    const server = await startTestServer();
    const created = await server.api.create('widgets', widgetBody('W001'));
    const id = created.body.data.id;
    const body = { baseVersion: 1, name: 'Renamed' };
    const res = await server.api.action('widgets', id, 'update', body);
    const out = expectActionEnvelope(res, { status: 200, primary: { id, version: 2 } });

    const [record] = recordsFor(await diskDoc(server), res.idempotencyKey);
    expect(record).toMatchObject({ method: 'POST', path: `/api/widgets/${id}/actions/update`, status: 200 });
    expect(record.bodyHash).toBe(sha256Hex(canonical(body)));
    expect(record.primary).toEqual({ collection: 'widgets', id, version: 2 });
    expect(record.effects).toEqual(out.effects);
  });

  // @spec DATA-IDEM-019
  it('writes no record for a 2xx that changes nothing, so the same key runs again', async () => {
    const server = await startTestServer();
    const created = await server.api.create('widgets', widgetBody('W001', 'Same name'));
    const id = created.body.data.id;
    const revBefore = server.repo.storeRev();
    const key = randomUUID();

    const first = await server.api.action('widgets', id, 'update', { baseVersion: 1, name: 'Same name' }, { idempotencyKey: key });
    expectActionEnvelope(first, { status: 200, primary: { id, version: 1 }, replay: false });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(recordsFor(await diskDoc(server), key)).toEqual([]);

    const again = await server.api.action('widgets', id, 'update', { baseVersion: 1, name: 'Same name' }, { idempotencyKey: key });
    expectActionEnvelope(again, { status: 200, primary: { id, version: 1 }, replay: false });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(recordsFor(await diskDoc(server), key)).toEqual([]);
  });
});

describe('replay of a completed request', () => {
  // @spec DATA-IDEM-006
  it('replays a create with status 201, the recorded effects, the current primary record and idempotentReplay true', async () => {
    const server = await startTestServer();
    const body = widgetBody('W001', 'Original');
    const original = await server.api.create('widgets', body);
    const first = expectActionEnvelope(original, { status: 201, primary: { version: 1 } });
    const id = first.data.id;
    await server.api.action('widgets', id, 'update', { baseVersion: 1, name: 'Changed later' });
    const before = await diskDoc(server);

    const replay = await server.api.create('widgets', body, { idempotencyKey: original.idempotencyKey });
    const out = expectActionEnvelope(replay, { status: 201, primary: { id, version: 2 }, replay: true });
    expect(out.data.name).toBe('Changed later');
    expect(out.effects).toEqual(first.effects);

    const after = await diskDoc(server);
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.widgets).toHaveLength(1);
    expect(after.auditEvents).toHaveLength(before.auditEvents.length);
    expect(after.idempotencyRecords).toHaveLength(before.idempotencyRecords.length);
  });

  // @spec DATA-IDEM-006
  it('replays a record action with status 200 and the current projection of its primary record', async () => {
    const server = await startTestServer();
    const id = (await server.api.create('widgets', widgetBody('W001'))).body.data.id;
    const body = { baseVersion: 1, tags: ['red'] };
    const original = await server.api.action('widgets', id, 'update', body);
    const first = expectActionEnvelope(original, { status: 200, primary: { id, version: 2 } });
    await server.api.action('widgets', id, 'addNote', { baseVersion: 2, text: 'Added after the update.' });

    const replay = await server.api.action('widgets', id, 'update', body, { idempotencyKey: original.idempotencyKey });
    const out = expectActionEnvelope(replay, { status: 200, primary: { id, version: 3 }, replay: true });
    expect(out.data.notes.map((n) => n.text)).toEqual(['Added after the update.']);
    expect(out.effects).toEqual(first.effects);
    expect(server.repo.get('widgets', id).version).toBe(3);
  });

  // @spec DATA-IDEM-002
  it('matches the fingerprint on the canonical body: reordered keys and whitespace replay, a changed value does not', async () => {
    const server = await startTestServer();
    const original = await server.api.create('widgets', { code: 'W001', name: 'Widget', tags: ['a', 'b'] });
    const id = original.body.data.id;
    const key = original.idempotencyKey;

    const reordered = await server.api.raw('POST', '/api/widgets', {
      rawBody: '{\n  "tags": ["a", "b"],\n  "name": "Widget",\n  "code": "W001"\n}',
      headers: { 'Idempotency-Key': key },
    });
    expectActionEnvelope(reordered, { status: 201, primary: { id }, replay: true });

    const arrayOrder = await server.api.create('widgets', { code: 'W001', name: 'Widget', tags: ['b', 'a'] }, { idempotencyKey: key });
    expectErrorEnvelope(arrayOrder, { status: 409, code: 'IDEMPOTENCY_CONFLICT' });
  });
});

describe('key reuse with a different request', () => {
  // @spec DATA-ERR-017
  it('answers 409 IDEMPOTENCY_CONFLICT with details.originalPath for a different body or path, before schema validation', async () => {
    const server = await startTestServer();
    const original = await server.api.create('widgets', widgetBody('W001'));
    const key = original.idempotencyKey;
    const id = original.body.data.id;
    const rev = server.repo.storeRev();

    const otherBody = await server.api.create('widgets', widgetBody('W002'), { idempotencyKey: key });
    expectErrorEnvelope(otherBody, { status: 409, code: 'IDEMPOTENCY_CONFLICT', fields: [], details: { originalPath: '/api/widgets' }, exactDetails: true });

    const otherPath = await server.api.action('widgets', id, 'update', { baseVersion: 1, name: 'X' }, { idempotencyKey: key });
    expectErrorEnvelope(otherPath, { status: 409, code: 'IDEMPOTENCY_CONFLICT', details: { originalPath: '/api/widgets' }, exactDetails: true });

    // The key lookup (check 6) precedes the body schema (check 7).
    const invalidBody = await server.api.create('widgets', { code: 'lower case', unknownField: true }, { idempotencyKey: key });
    expectErrorEnvelope(invalidBody, { status: 409, code: 'IDEMPOTENCY_CONFLICT', details: { originalPath: '/api/widgets' } });

    expect(server.repo.storeRev()).toBe(rev);
    expect((await diskDoc(server)).widgets).toHaveLength(1);
  });

  // @spec DATA-ERR-017
  it('names the original action path in details.originalPath when an action key is reused on another path', async () => {
    const server = await startTestServer();
    const id = (await server.api.create('widgets', widgetBody('W001'))).body.data.id;
    const original = await server.api.action('widgets', id, 'update', { baseVersion: 1, name: 'Renamed' });
    expect(original.status).toBe(200);

    const reused = await server.api.create('widgets', widgetBody('W002'), { idempotencyKey: original.idempotencyKey });
    expectErrorEnvelope(reused, {
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      details: { originalPath: `/api/widgets/${id}/actions/update` },
      exactDetails: true,
    });
  });

  // @spec DATA-IDEM-001
  it('scopes the key by user: another user may use the same key for a different request', async () => {
    const server = await startTestServer();
    const key = randomUUID();
    const byAdmin = await server.api.create('widgets', widgetBody('W001'), { idempotencyKey: key });
    expectActionEnvelope(byAdmin, { status: 201, replay: false });

    const byQas = await server.as(QAS.id).create('widgets', widgetBody('W002'), { idempotencyKey: key });
    const out = expectActionEnvelope(byQas, { status: 201, replay: false });
    expect(out.data.id).not.toBe(byAdmin.body.data.id);

    const doc = await diskDoc(server);
    expect(recordsFor(doc, key, ADMIN.id)).toHaveLength(1);
    expect(recordsFor(doc, key, QAS.id)).toHaveLength(1);
    expect(doc.widgets.map((w) => w.code).sort()).toEqual(['W001', 'W002']);
  });
});

describe('in-flight requests', () => {
  // @spec DATA-IDEM-003, DATA-ERR-018
  it('answers 409 REQUEST_IN_PROGRESS with Retry-After: 1 while the original request is running', async () => {
    const { server, gate } = await startGatedServer({ action: 'create', when: (ctx) => ctx.input?.code === 'SLOW' });
    const key = randomUUID();
    const body = widgetBody('SLOW');
    const pending = server.api.create('widgets', body, { idempotencyKey: key });
    await gate.reached;

    const same = await server.api.create('widgets', body, { idempotencyKey: key });
    expectErrorEnvelope(same, { status: 409, code: 'REQUEST_IN_PROGRESS', fields: [], details: {}, exactDetails: true });
    expect(same.headers['retry-after']).toBe('1');

    const different = await server.api.create('widgets', widgetBody('W002'), { idempotencyKey: key });
    expectErrorEnvelope(different, { status: 409, code: 'REQUEST_IN_PROGRESS' });
    expect(different.headers['retry-after']).toBe('1');

    gate.release();
    const original = expectActionEnvelope(await pending, { status: 201, replay: false });
    const replay = await server.api.create('widgets', body, { idempotencyKey: key });
    expectActionEnvelope(replay, { status: 201, primary: { id: original.data.id }, replay: true });
    expect((await diskDoc(server)).widgets.map((w) => w.code)).toEqual(['SLOW']);
  });

  // @spec DATA-IDEM-003, DATA-ERR-018
  it('answers 409 REQUEST_IN_PROGRESS while the original request is queued behind another transaction', async () => {
    const { server, gate } = await startGatedServer({
      action: 'create',
      when: (ctx) => ctx.input?.code === 'HOLD',
      timings: { ...TEST_TIMINGS, writerWaitLimitMs: 5000 },
    });
    const holder = server.api.create('widgets', widgetBody('HOLD'));
    await gate.reached;

    const key = randomUUID();
    const body = widgetBody('W002');
    const a = server.api.create('widgets', body, { idempotencyKey: key });
    const b = server.api.create('widgets', body, { idempotencyKey: key });
    // The writer is held, so the queued request cannot finish: the first answer is the in-progress one.
    const firstAnswer = await Promise.race([a, b]);
    expectErrorEnvelope(firstAnswer, { status: 409, code: 'REQUEST_IN_PROGRESS' });
    expect(firstAnswer.headers['retry-after']).toBe('1');

    gate.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    expect((await holder).status).toBe(201);

    const replay = await server.api.create('widgets', body, { idempotencyKey: key });
    expectActionEnvelope(replay, { status: 201, replay: true });
    expect(recordsFor(await diskDoc(server), key)).toHaveLength(1);
  });

  // @spec DATA-IDEM-017, DATA-IDEM-001
  it('keeps exactly one record per (userId, key) under concurrent retries, and a separate one for another user', async () => {
    const { server, gate } = await startGatedServer({ action: 'create', when: (ctx) => ctx.input?.code === 'SLOW' });
    const key = randomUUID();
    const body = widgetBody('SLOW');
    const pending = server.api.create('widgets', body, { idempotencyKey: key });
    await gate.reached;

    const concurrent = await Promise.all(Array.from({ length: 4 }, () => server.api.create('widgets', body, { idempotencyKey: key })));
    for (const res of concurrent) expectErrorEnvelope(res, { status: 409, code: 'REQUEST_IN_PROGRESS' });

    gate.release();
    expect((await pending).status).toBe(201);
    for (let i = 0; i < 3; i += 1) {
      expectActionEnvelope(await server.api.create('widgets', body, { idempotencyKey: key }), { status: 201, replay: true });
    }

    let doc = await diskDoc(server);
    expect(recordsFor(doc, key, ADMIN.id)).toHaveLength(1);
    expect(doc.widgets.filter((w) => w.code === 'SLOW')).toHaveLength(1);

    const other = await server.as(QAS.id).create('widgets', widgetBody('SLOW2'), { idempotencyKey: key });
    expectActionEnvelope(other, { status: 201, replay: false });
    doc = await diskDoc(server);
    expect(doc.idempotencyRecords.filter((r) => r.key === key).map((r) => r.userId).sort()).toEqual([ADMIN.id, QAS.id].sort());
  });
});

describe('requests that end without a commit', () => {
  // @spec DATA-IDEM-008
  it('records nothing for a 409 STALE_VERSION, so the same key with corrected input runs as a new request', async () => {
    const server = await startTestServer();
    const id = (await server.api.create('widgets', widgetBody('W001'))).body.data.id;
    const key = randomUUID();

    const stale = await server.api.action('widgets', id, 'update', { baseVersion: 99, name: 'Renamed' }, { idempotencyKey: key });
    expectErrorEnvelope(stale, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 99, version: 1 } });
    expect(recordsFor(await diskDoc(server), key)).toEqual([]);

    const retry = await server.api.action('widgets', id, 'update', { baseVersion: 1, name: 'Renamed' }, { idempotencyKey: key });
    expectActionEnvelope(retry, { status: 200, primary: { id, version: 2 }, replay: false });
    expect(recordsFor(await diskDoc(server), key)).toHaveLength(1);
  });

  // @spec DATA-IDEM-008
  it('records nothing for a 422 from the schema or from business validation', async () => {
    const server = await startTestServer();
    const key = randomUUID();

    const schema = await server.api.create('widgets', { name: 'No code' }, { idempotencyKey: key });
    expectErrorEnvelope(schema, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(schema.body.error.fields)).toContain('code');

    const business = await server.api.create('widgets', { ...widgetBody('W001'), fail: ['VALIDATION_FAILED'] }, { idempotencyKey: key });
    expectErrorEnvelope(business, { status: 422, code: 'VALIDATION_FAILED' });

    const doc = await diskDoc(server);
    expect(recordsFor(doc, key)).toEqual([]);
    expect(doc.widgets).toEqual([]);

    const retry = await server.api.create('widgets', widgetBody('W001'), { idempotencyKey: key });
    expectActionEnvelope(retry, { status: 201, replay: false });
  });

  // @spec DATA-IDEM-008, DATA-IDEM-005
  it('records nothing and changes nothing on 503 STORE_WRITE_FAILED, and a retry with the same key commits once', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    const revBefore = server.repo.storeRev();
    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: (p) => typeof p === 'string' && p.includes('data.json.tmp') });

    const key = randomUUID();
    const failed = await server.api.create('widgets', widgetBody('W001'), { idempotencyKey: key });
    expectErrorEnvelope(failed, { status: 503, code: 'STORE_WRITE_FAILED' });
    expect(server.repo.storeRev()).toBe(revBefore);
    let doc = await diskDoc(server);
    expect(doc.widgets).toEqual([]);
    expect(recordsFor(doc, key)).toEqual([]);

    const retry = await server.api.create('widgets', widgetBody('W001'), { idempotencyKey: key });
    const out = expectActionEnvelope(retry, { status: 201, replay: false });
    doc = await diskDoc(server);
    expect(doc.widgets.map((w) => w.id)).toEqual([out.data.id]);
    expect(recordsFor(doc, key)).toHaveLength(1);
    expect(recordsFor(doc, key)[0].primary.id).toBe(out.data.id);
  });
});

describe('durability across a restart', () => {
  // @spec DATA-IDEM-005
  it('keeps the change and its record together across a restart, and replays after it', async () => {
    const first = await startTestServer({ keepDir: true });
    const body = widgetBody('W001');
    const original = await first.api.create('widgets', body);
    const created = expectActionEnvelope(original, { status: 201 });
    const doc = await stopAndReadDisk(first);

    const [record] = recordsFor(doc, original.idempotencyKey);
    expect(record.primary).toEqual({ collection: 'widgets', id: created.data.id, version: 1 });
    expect(doc.widgets.map((w) => w.id)).toEqual([created.data.id]);
    expect(doc.storeRev).toBe(created.meta.storeRev);

    const second = await startTestServer({ store: doc });
    const replay = await second.api.create('widgets', body, { idempotencyKey: original.idempotencyKey });
    const out = expectActionEnvelope(replay, { status: 201, primary: { id: created.data.id, version: 1 }, replay: true });
    expect(out.effects).toEqual(created.effects);
    const after = await diskDoc(second);
    expect(after.widgets).toHaveLength(1);
    expect(recordsFor(after, original.idempotencyKey)).toHaveLength(1);
  });

  // @spec DATA-IDEM-005
  it('leaves neither the change nor the record after a failed write and a restart, so the retry runs as new', async () => {
    const fs = createFaultyFs();
    const first = await startTestServer({ fs, keepDir: true });
    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: (p) => typeof p === 'string' && p.includes('data.json.tmp') });
    const key = randomUUID();
    const failed = await first.api.create('widgets', widgetBody('W001'), { idempotencyKey: key });
    expect(failed.status).toBe(503);
    const doc = await stopAndReadDisk(first);
    expect(doc.widgets).toEqual([]);
    expect(recordsFor(doc, key)).toEqual([]);

    const second = await startTestServer({ store: doc });
    const retry = await second.api.create('widgets', widgetBody('W001'), { idempotencyKey: key });
    expectActionEnvelope(retry, { status: 201, replay: false });
    const after = await diskDoc(second);
    expect(after.widgets).toHaveLength(1);
    expect(recordsFor(after, key)).toHaveLength(1);
  });
});

describe('client abort', () => {
  // @spec DATA-IDEM-014
  it('continues an aborted request to completion, and the retry with the same key replays its outcome', async () => {
    const { server, gate } = await startGatedServer({ action: 'create', when: (ctx) => ctx.input?.code === 'SLOW' });
    const key = randomUUID();
    const body = widgetBody('SLOW');
    const revBefore = server.repo.storeRev();
    const sent = sendAbortable(server, '/api/widgets', body, key);
    await gate.reached;

    sent.abort();
    const outcome = await sent.outcome;
    expect(outcome.status).toBeUndefined();
    gate.release();

    await waitUntil(() => server.repo.storeRev() > revBefore);
    const doc = await diskDoc(server);
    expect(doc.widgets.map((w) => w.code)).toEqual(['SLOW']);
    expect(recordsFor(doc, key)).toHaveLength(1);

    const retry = await server.api.create('widgets', body, { idempotencyKey: key });
    expectActionEnvelope(retry, { status: 201, primary: { id: doc.widgets[0].id, version: 1 }, replay: true });
    expect((await diskDoc(server)).widgets).toHaveLength(1);
  });
});

describe('requests whose subject is not a store record', () => {
  // @spec DATA-IDEM-020
  it('records primary: null and responseData, and a replay returns the recorded data without running again', async () => {
    const server = await startTestServer();
    const secret = 'fixture-secret-value-1';
    const original = await server.api.bulk('widgets', 'setSecret', { secret });
    const out = expectActionEnvelope(original, { status: 200, replay: false });
    expect(out.data).toEqual({ changed: true });
    expect(server.fixture.participant.state.value).toBe(secret);

    const doc = await diskDoc(server);
    const [record] = recordsFor(doc, original.idempotencyKey);
    expect(record.primary).toBeNull();
    expect(record.responseData).toEqual({ changed: true });
    expect(record).toMatchObject({ path: '/api/widgets/actions/setSecret', status: 200 });
    expect(JSON.stringify(record)).not.toContain(secret);

    const writesBefore = server.fixture.participant.log.filter((e) => e.op === 'write').length;
    const replay = await server.api.bulk('widgets', 'setSecret', { secret }, { idempotencyKey: original.idempotencyKey });
    const replayed = expectActionEnvelope(replay, { status: 200, replay: true });
    expect(replayed.data).toEqual({ changed: true });
    expect(server.fixture.participant.log.filter((e) => e.op === 'write')).toHaveLength(writesBefore);
    expect((await diskDoc(server)).storeRev).toBe(doc.storeRev);
  });
});

describe('idempotency.prune', () => {
  // @spec DATA-IDEM-015
  it('removes records older than 24 h and keeps younger records and the widgets', async () => {
    const server = await startTestServer();
    const old = await server.api.create('widgets', widgetBody('W001'));
    server.clock.advance(HOUR_MS);
    const young = await server.api.create('widgets', widgetBody('W002'));
    server.clock.advance(DAY_MS - HOUR_MS + 1);
    const before = await diskDoc(server);
    expect(before.idempotencyRecords).toHaveLength(2);

    const run = await server.runner.run('idempotency.prune', { kind: 'manual' });
    expect(run.lastOutcome).toBe('changed');

    const after = await diskDoc(server);
    expect(after.idempotencyRecords.map((r) => r.key)).toEqual([young.idempotencyKey]);
    expect(recordsFor(after, old.idempotencyKey)).toEqual([]);
    expect(after.widgets).toEqual(before.widgets);

    const idle = await server.runner.run('idempotency.prune', { kind: 'manual' });
    expect(idle.lastOutcome).toBe('ok');
    expect((await diskDoc(server)).idempotencyRecords.map((r) => r.key)).toEqual([young.idempotencyKey]);
  });

  // @spec DATA-IDEM-016
  it('treats a key whose record was pruned as a new request', async () => {
    const server = await startTestServer();
    const createBody = widgetBody('W001');
    const created = await server.api.create('widgets', createBody);
    const id = created.body.data.id;
    const updateBody = { baseVersion: 1, name: 'Renamed' };
    const updated = await server.api.action('widgets', id, 'update', updateBody);
    expect(updated.status).toBe(200);

    server.clock.advance(DAY_MS + 1);
    await server.runner.run('idempotency.prune', { kind: 'manual' });
    expect((await diskDoc(server)).idempotencyRecords).toEqual([]);

    const updateAgain = await server.api.action('widgets', id, 'update', updateBody, { idempotencyKey: updated.idempotencyKey });
    expectErrorEnvelope(updateAgain, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 1, version: 2 } });

    const createAgain = await server.api.create('widgets', createBody, { idempotencyKey: created.idempotencyKey });
    expectErrorEnvelope(createAgain, { status: 409, code: 'DUPLICATE_KEY', fields: ['code'], details: { collection: 'widgets', key: 'code' } });

    // No IDEMPOTENCY_CONFLICT either: the pruned key carries no fingerprint any more.
    const newInput = await server.api.action('widgets', id, 'update', { baseVersion: 2, name: 'Renamed again' }, { idempotencyKey: updated.idempotencyKey });
    expectActionEnvelope(newInput, { status: 200, primary: { id, version: 3 }, replay: false });
  });
});

describe('records are never exposed', () => {
  // @spec DATA-IDEM-018
  it('serves no route for idempotency records and leaves them out of responses and change refs', async () => {
    const server = await startTestServer();
    const original = await server.api.create('widgets', widgetBody('W001'));
    expect(original.status).toBe(201);
    const [record] = recordsFor(await diskDoc(server), original.idempotencyKey);
    expect(record.id).toMatch(IDK_RE);

    expectErrorEnvelope(await server.api.get('/api/idempotency-records'), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.get(`/api/idempotency-records/${record.id}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.get(`/api/idempotency-records?ids=${record.id}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.create('idempotencyRecords', { key: original.idempotencyKey }), { status: 404, code: 'NOT_FOUND' });

    const replay = await server.api.create('widgets', widgetBody('W001'), { idempotencyKey: original.idempotencyKey });
    const conflict = await server.api.create('widgets', widgetBody('W002'), { idempotencyKey: original.idempotencyKey });
    const changes = await server.api.get('/api/changes', { query: { epoch: original.body.meta.storeEpoch, sinceRev: 0 } });
    expect(changes.status).toBe(200);
    for (const res of [original, replay, conflict, changes]) {
      expect(res.text).not.toContain(record.id);
      expect(res.text).not.toContain(record.bodyHash);
      expect(res.text).not.toContain('idempotencyRecords');
    }
  });
});
