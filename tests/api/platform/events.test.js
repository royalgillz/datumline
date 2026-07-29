// @vitest-environment node
// HTTP tests for GET /api/events (sub-slice 2a; data-platform design: Shared
// conventions, Live update events; Live Updates, Change log and Stream
// behavior): opening the stream, change events and their per-subscriber
// filtering through IAM canSee before and after each commit, revoked refs,
// replay from Last-Event-ID, and resync.
//
// Each test starts the in-process server on 127.0.0.1 on an ephemeral port
// with a fresh temporary store directory and the manual clock
// (startTestServer), with the fixture component and the stub IAM. The stream
// is read with openEventStream through server.events(userId, { lastEventId }).
//
// Visibility: the stub IAM's canSee follows canSeeRule below, evaluated by the
// server against the record before and after each commit. Administrators see
// everything; other users see a widget of their own program that is not
// tagged "hidden", and every gadget. Tagging a widget "hidden" therefore
// revokes it for QAS users, and removing the tag makes it visible again.
//
// Module contracts this file relies on (data-platform design, Module Map): repo.storeRev() may be sync or
// async (awaited).
//
// Session events (DATA-LIVE-008) arrive with IAM in sub-slice 2b.
// Test data only: no record holds PHI.

import http from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubIam } from '../../helpers/server/fixture-component.js';
import { buildDocument, resetBuilderIds, TEST_PROGRAM_CODE, TEST_STORE_EPOCH, TEST_USER } from '../../helpers/server/record-builders.js';
import { parseSseChunk } from '../../helpers/server/sse-client.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const OUTSIDER = TEST_USER.outsider;
const HIDDEN_TAG = 'hidden';
const OTHER_EPOCH = '01JA4M2Q7X9K3T5V8B0C6D1E2G';
const REF_KEYS = ['collection', 'id', 'op', 'version'];
const REVOKED_KEYS = ['collection', 'id', 'op'];

// ---------------------------------------------------------------------------
// Local helpers

const openStreams = new Set();

function canSeeRule(actor, collection, record) {
  if (!record) return false;
  if (actor?.isAdministrator) return true;
  if (collection !== 'widgets') return true;
  const programs = new Set(actor?.programCodes ?? []);
  return programs.has(record.programCode) && !(record.tags ?? []).includes(HIDDEN_TAG);
}

async function start(opts = {}) {
  const iam = createStubIam({ canSee: (actor, collection, record) => canSeeRule(actor, collection, record) });
  return startTestServer({ ...opts, iam });
}

async function open(server, userId, options) {
  const stream = await server.events(userId, options);
  openStreams.add(stream);
  return stream;
}

/** The stream's refused response in the shape expectErrorEnvelope reads. */
function refusal(stream) {
  return { status: stream.response.status, headers: stream.response.headers, body: stream.response.body };
}

let codeSeq = 0;

function nextCode() {
  codeSeq += 1;
  return `E${String(codeSeq).padStart(3, '0')}`;
}

async function createWidget(api, overrides = {}) {
  const res = await api.create('widgets', { code: nextCode(), name: 'Stream widget', ...overrides });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id, rev: res.body.meta.storeRev, res };
}

async function createGadget(api, name = 'Stream gadget') {
  const res = await api.create('gadgets', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id, rev: res.body.meta.storeRev, res };
}

async function act(api, id, name, body) {
  const res = await api.action('widgets', id, name, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { rev: res.body.meta.storeRev, version: res.body.data.version, res };
}

function sseId(rev, epoch = TEST_STORE_EPOCH) {
  return `${epoch}:${rev}`;
}

/** The change event a stream received for one commit (by SSE id). */
function changeFor(stream, rev, timeoutMs = 2000) {
  return stream.waitFor((e) => e.event === 'change' && e.id === sseId(rev), timeoutMs);
}

function changeEvents(stream) {
  return stream.events.filter((e) => e.event === 'change');
}

function expectRefShape(ref) {
  if (ref.op === 'revoked') expect(Object.keys(ref).sort()).toEqual(REVOKED_KEYS);
  else expect(Object.keys(ref).sort()).toEqual(REF_KEYS);
}

beforeEach(() => {
  resetBuilderIds();
  codeSeq = 0;
});

afterEach(async () => {
  for (const stream of openStreams) stream.close();
  openStreams.clear();
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('GET /api/events: opening the stream', () => {
  // @spec DATA-LIVE-001, DATA-LIVE-002
  it('answers 200 as a Server-Sent Events stream with no-cache, no-transform and X-Accel-Buffering: no, and flushes the headers at once', async () => {
    // A long heartbeat: nothing is written to the stream after the headers.
    const server = await start({ timings: { ...TEST_TIMINGS, heartbeatMs: 60000 } });
    const opened = open(server, QAS.id);
    const stream = await Promise.race([
      opened,
      new Promise((_, reject) => setTimeout(() => reject(new Error('The stream headers were not flushed within 1000 ms.')), 1000)),
    ]);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers['content-type']).toMatch(/^text\/event-stream\b/);
    expect(stream.response.headers['cache-control']).toBe('no-cache, no-transform');
    expect(stream.response.headers['x-accel-buffering']).toBe('no');
  });

  // @spec DATA-LIVE-002
  it('writes an SSE comment right after the headers, so a proxy that holds headers until the first body byte passes them on at once', async () => {
    // A long heartbeat: no event is due, so the first body bytes can only be the opening comment.
    const server = await start({ timings: { ...TEST_TIMINGS, heartbeatMs: 60000 } });
    const first = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No body bytes within 1000 ms of opening the stream.')), 1000);
      const req = http.get(`${server.url}/api/events?expectedUserId=${QAS.id}`, { headers: { Accept: 'text/event-stream', 'X-Test-User': QAS.id }, agent: false }, (res) => {
        res.setEncoding('utf8');
        res.once('data', (chunk) => {
          clearTimeout(timer);
          resolve({ status: res.statusCode, chunk });
          req.destroy();
        });
      });
      req.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    expect(first.status).toBe(200);
    expect(first.chunk).toMatch(/^:[^\n]*\n\n/);
    expect(parseSseChunk(first.chunk)).toEqual([]);
  });

  // @spec DATA-LIVE-001
  it('refuses a request without a session with 401 UNAUTHENTICATED and opens no stream', async () => {
    const server = await start();
    const stream = await open(server, null);
    expect(stream.response.headers['content-type'] ?? '').not.toMatch(/text\/event-stream/);
    expectErrorEnvelope(refusal(stream), { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
  });

  // @spec DATA-LIVE-001
  it('refuses a request without expectedUserId with 422 VALIDATION_FAILED on fields.expectedUserId', async () => {
    const server = await start();
    const stream = await open(server, QAS.id, { expectedUserId: null });
    expectErrorEnvelope(refusal(stream), { status: 422, code: 'VALIDATION_FAILED', fields: ['expectedUserId'] });
  });
});

describe('change events', () => {
  // @spec DATA-LIVE-003, DATA-LIVE-004
  it('sends a change event with id <storeEpoch>:<storeRev> and the payload { storeEpoch, storeRev, changes } for a create and an update', async () => {
    const server = await start();
    const stream = await open(server, QAS.id);

    const widget = await createWidget(server.api);
    expect(widget.res.body.meta.storeEpoch).toBe(TEST_STORE_EPOCH);
    const created = await changeFor(stream, widget.rev);
    expect(created.id).toBe(`${TEST_STORE_EPOCH}:${widget.rev}`);
    expect(created.data).toEqual({
      storeEpoch: TEST_STORE_EPOCH,
      storeRev: widget.rev,
      changes: [{ collection: 'widgets', id: widget.id, version: 1, op: 'created' }],
    });

    const updated = await act(server.api, widget.id, 'update', { baseVersion: 1, name: 'Stream widget renamed' });
    const event = await changeFor(stream, updated.rev);
    expect(updated.rev).toBe(widget.rev + 1);
    expect(event.data).toEqual({
      storeEpoch: TEST_STORE_EPOCH,
      storeRev: updated.rev,
      changes: [{ collection: 'widgets', id: widget.id, version: 2, op: 'updated' }],
    });
  });

  // @spec DATA-LIVE-004
  it('sends one change event per commit listing every record the commit changed', async () => {
    const server = await start();
    const stream = await open(server, ADMIN.id);
    const a = await createWidget(server.api);
    const b = await createWidget(server.api);

    const res = await server.api.bulk('widgets', 'bulkTagAll', {
      items: [
        { id: a.id, baseVersion: 1 },
        { id: b.id, baseVersion: 1 },
      ],
      tag: 'blue',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rev = res.body.meta.storeRev;
    const event = await changeFor(stream, rev);
    expect(event.data.storeRev).toBe(rev);
    expect([...event.data.changes].sort((x, y) => x.id.localeCompare(y.id))).toEqual(
      [
        { collection: 'widgets', id: a.id, version: 2, op: 'updated' },
        { collection: 'widgets', id: b.id, version: 2, op: 'updated' },
      ].sort((x, y) => x.id.localeCompare(y.id)),
    );
    expect(changeEvents(stream).filter((e) => e.data.storeRev === rev)).toHaveLength(1);
  });

  // @spec DATA-LIVE-005
  it('sends a ref only to subscribers for whom canSee is true before or after the commit', async () => {
    const server = await start();
    const admin = await open(server, ADMIN.id);
    const qas = await open(server, QAS.id);
    const outsider = await open(server, OUTSIDER.id);

    const haven = await createWidget(server.api, { programCode: TEST_PROGRAM_CODE });
    const gadget = await createGadget(server.api);

    await changeFor(admin, haven.rev);
    await changeFor(qas, haven.rev);
    // The outsider's first change event is the gadget's: the HAVEN widget was
    // never visible to them, before or after its commit.
    const first = await outsider.next('change', 2000);
    expect(first.id).toBe(sseId(gadget.rev));
    expect(first.data.changes).toEqual([{ collection: 'gadgets', id: gadget.id, version: 1, op: 'created' }]);
    const outsiderIds = changeEvents(outsider).flatMap((e) => e.data.changes.map((c) => c.id));
    expect(outsiderIds).not.toContain(haven.id);
  });

  // @spec DATA-LIVE-005
  it('sends an updated ref with its version when a record becomes visible to a subscriber', async () => {
    const server = await start();
    const qas = await open(server, QAS.id);
    const widget = await createWidget(server.api, { tags: [HIDDEN_TAG] });
    const shown = await act(server.api, widget.id, 'update', { baseVersion: 1, tags: [] });

    const first = await qas.next('change', 2000);
    expect(first.id).toBe(sseId(shown.rev));
    expect(first.data.changes).toEqual([{ collection: 'widgets', id: widget.id, version: 2, op: 'updated' }]);
  });

  // @spec DATA-LIVE-006
  it('sends a revoked ref with no version to a subscriber who could see the record before the commit and cannot after it', async () => {
    const server = await start();
    const admin = await open(server, ADMIN.id);
    const qas = await open(server, QAS.id);
    const widget = await createWidget(server.api);
    await changeFor(qas, widget.rev);

    const hidden = await act(server.api, widget.id, 'update', { baseVersion: 1, tags: [HIDDEN_TAG] });

    const revoked = await changeFor(qas, hidden.rev);
    expect(revoked.data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev: hidden.rev, changes: [{ collection: 'widgets', id: widget.id, op: 'revoked' }] });
    expect('version' in revoked.data.changes[0]).toBe(false);
    const updated = await changeFor(admin, hidden.rev);
    expect(updated.data.changes).toEqual([{ collection: 'widgets', id: widget.id, version: 2, op: 'updated' }]);

    // Later changes to the hidden widget reach QAS no more.
    const renamed = await act(server.api, widget.id, 'update', { baseVersion: 2, name: 'Still hidden' });
    const gadget = await createGadget(server.api);
    const next = await qas.waitFor((e) => e.event === 'change' && qas.events.indexOf(e) > qas.events.indexOf(revoked), 2000);
    expect(next.id).toBe(sseId(gadget.rev));
    expect(changeEvents(qas).some((e) => e.id === sseId(renamed.rev))).toBe(false);
  });

  // @spec DATA-LIVE-006, DATA-LIVE-005
  it('filters each ref of a multi-record commit per subscriber', async () => {
    const server = await start();
    const admin = await open(server, ADMIN.id);
    const qas = await open(server, QAS.id);
    const haven = await createWidget(server.api, { programCode: TEST_PROGRAM_CODE });
    const other = await createWidget(server.api, { programCode: 'OTHER' });

    const res = await server.api.bulk('widgets', 'bulkTagAll', {
      items: [
        { id: haven.id, baseVersion: 1 },
        { id: other.id, baseVersion: 1 },
      ],
      tag: HIDDEN_TAG,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rev = res.body.meta.storeRev;

    const forQas = await changeFor(qas, rev);
    expect(forQas.data.changes).toEqual([{ collection: 'widgets', id: haven.id, op: 'revoked' }]);
    const forAdmin = await changeFor(admin, rev);
    expect(forAdmin.data.changes).toHaveLength(2);
    expect(forAdmin.data.changes.every((c) => c.op === 'updated' && c.version === 2)).toBe(true);
  });

  // @spec DATA-LIVE-011
  it('carries no record content in change refs', async () => {
    const server = await start();
    const qas = await open(server, QAS.id);
    const widget = await createWidget(server.api, { code: 'ZQ987', name: 'Confidential Widget Name', tags: ['teal-marker'] });
    const updated = await act(server.api, widget.id, 'addNote', { baseVersion: 1, text: 'Fictional note text 4417' });
    const hidden = await act(server.api, widget.id, 'update', { baseVersion: 2, tags: [HIDDEN_TAG] });

    const events = [await changeFor(qas, widget.rev), await changeFor(qas, updated.rev), await changeFor(qas, hidden.rev)];
    for (const event of events) {
      expect(Object.keys(event.data).sort()).toEqual(['changes', 'storeEpoch', 'storeRev']);
      for (const ref of event.data.changes) expectRefShape(ref);
      const text = JSON.stringify(event.data);
      for (const content of ['ZQ987', 'Confidential Widget Name', 'teal-marker', 'Fictional note text 4417', TEST_PROGRAM_CODE, 'draft', HIDDEN_TAG]) {
        expect(text).not.toContain(content);
      }
    }
  });

  // @spec DATA-LIVE-012
  it('sends op updated when a record is soft-deleted and when it is restored', async () => {
    const server = await start();
    const qas = await open(server, QAS.id);
    const widget = await createWidget(server.api);

    const deleted = await act(server.api, widget.id, 'softDelete', { baseVersion: 1, reason: 'Fictional test reason.' });
    const deletedEvent = await changeFor(qas, deleted.rev);
    expect(deletedEvent.data.changes).toEqual([{ collection: 'widgets', id: widget.id, version: 2, op: 'updated' }]);

    const restored = await act(server.api, widget.id, 'restore', { baseVersion: 2 });
    const restoredEvent = await changeFor(qas, restored.rev);
    expect(restoredEvent.data.changes).toEqual([{ collection: 'widgets', id: widget.id, version: 3, op: 'updated' }]);
  });
});

describe('reconnecting with Last-Event-ID', () => {
  // @spec DATA-LIVE-017
  it('replays the missed change events, filtered for the subscriber, in storeRev order, then continues live', async () => {
    const server = await start();
    const first = await open(server, QAS.id);
    const a = await createWidget(server.api);
    const seen = await changeFor(first, a.rev);
    first.close();

    const hiddenFromQas = await createWidget(server.api, { programCode: 'OTHER' });
    const b = await createWidget(server.api);
    const aUpdated = await act(server.api, a.id, 'update', { baseVersion: 1, name: 'Changed while away' });
    const aHidden = await act(server.api, a.id, 'update', { baseVersion: 2, tags: [HIDDEN_TAG] });

    const again = await open(server, QAS.id, { lastEventId: seen.id });
    await changeFor(again, aHidden.rev);
    expect(changeEvents(again).map((e) => e.id)).toEqual([sseId(b.rev), sseId(aUpdated.rev), sseId(aHidden.rev)]);
    expect(changeEvents(again).map((e) => e.data)).toEqual([
      { storeEpoch: TEST_STORE_EPOCH, storeRev: b.rev, changes: [{ collection: 'widgets', id: b.id, version: 1, op: 'created' }] },
      { storeEpoch: TEST_STORE_EPOCH, storeRev: aUpdated.rev, changes: [{ collection: 'widgets', id: a.id, version: 2, op: 'updated' }] },
      { storeEpoch: TEST_STORE_EPOCH, storeRev: aHidden.rev, changes: [{ collection: 'widgets', id: a.id, op: 'revoked' }] },
    ]);
    expect(changeEvents(again).some((e) => e.id === sseId(hiddenFromQas.rev))).toBe(false);
    expect(again.events.some((e) => e.event === 'resync')).toBe(false);

    const live = await createGadget(server.api);
    const liveEvent = await changeFor(again, live.rev);
    expect(liveEvent.data.changes).toEqual([{ collection: 'gadgets', id: live.id, version: 1, op: 'created' }]);
  });

  // @spec DATA-LIVE-032
  it('replays the missed change events from the lastEventId query parameter a new leader tab sends', async () => {
    const server = await start();
    const first = await open(server, QAS.id);
    const a = await createWidget(server.api);
    const seen = await changeFor(first, a.rev);
    first.close();

    const b = await createWidget(server.api);
    const again = await open(server, QAS.id, { lastEventIdQuery: seen.id });
    await changeFor(again, b.rev);
    expect(changeEvents(again).map((e) => e.id)).toEqual([sseId(b.rev)]);
    expect(again.events.some((e) => e.event === 'resync')).toBe(false);
  });

  // @spec DATA-LIVE-017
  it('replays nothing and sends no resync for a Last-Event-ID at the current storeRev', async () => {
    const server = await start();
    const widget = await createWidget(server.api);
    const stream = await open(server, QAS.id, { lastEventId: sseId(widget.rev) });

    const gadget = await createGadget(server.api);
    const first = await stream.waitFor((e) => e.event === 'change' || e.event === 'resync', 2000);
    expect(first.event).toBe('change');
    expect(first.id).toBe(sseId(gadget.rev));
  });

  // @spec DATA-LIVE-010, DATA-LIVE-018
  it('sends resync { storeEpoch, storeRev, reason: "epoch_changed" } when the Last-Event-ID epoch differs from the store epoch', async () => {
    const server = await start();
    const widget = await createWidget(server.api);
    const current = await server.repo.storeRev();
    expect(current).toBe(widget.rev);

    const stream = await open(server, QAS.id, { lastEventId: sseId(1, OTHER_EPOCH) });
    const resync = await stream.next('resync', 2000);
    expect(resync.data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev: current, reason: 'epoch_changed' });
    expect(changeEvents(stream)).toEqual([]);
  });

  // @spec DATA-LIVE-010, DATA-LIVE-018
  it('sends resync with reason "epoch_changed" when the Last-Event-ID rev is greater than the current storeRev', async () => {
    const server = await start();
    const widget = await createWidget(server.api);

    const stream = await open(server, QAS.id, { lastEventId: sseId(widget.rev + 5) });
    const resync = await stream.next('resync', 2000);
    expect(resync.data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev: widget.rev, reason: 'epoch_changed' });
    expect(changeEvents(stream)).toEqual([]);
  });

  // @spec DATA-LIVE-010, DATA-LIVE-019
  it('sends resync with reason "buffer_exceeded" when the Last-Event-ID rev is older than the ring buffer', async () => {
    // The store was last written at storeRev 50 by an earlier run: commits up
    // to 50 were never in this process's buffer.
    const server = await start({ store: buildDocument({ storeRev: 50 }) });
    expect(await server.repo.storeRev()).toBe(50);

    const old = await open(server, QAS.id, { lastEventId: sseId(10) });
    const resync = await old.next('resync', 2000);
    expect(resync.data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev: 50, reason: 'buffer_exceeded' });
    expect(changeEvents(old)).toEqual([]);

    const widget = await createWidget(server.api);
    expect(widget.rev).toBe(51);

    const justBefore = await open(server, QAS.id, { lastEventId: sseId(50) });
    const replayed = await changeFor(justBefore, 51);
    expect(replayed.data.changes).toEqual([{ collection: 'widgets', id: widget.id, version: 1, op: 'created' }]);
    expect(justBefore.events.some((e) => e.event === 'resync')).toBe(false);

    const tooOld = await open(server, QAS.id, { lastEventId: sseId(49) });
    const second = await tooOld.next('resync', 2000);
    expect(second.data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev: 51, reason: 'buffer_exceeded' });
    expect(changeEvents(tooOld)).toEqual([]);
  });
});
