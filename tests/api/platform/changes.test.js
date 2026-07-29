// @vitest-environment node
// HTTP tests for GET /api/changes?epoch=&sinceRev= (sub-slice 2a;
// data-platform design: Live Updates, Stream behavior; Endpoint Catalogue,
// Live): the fallback poll returns the same per-caller filtered change refs
// the stream would replay, or { resync: true, reason } under the same resync
// conditions.
//
// Each test starts the in-process server on 127.0.0.1 on an ephemeral port
// with a fresh temporary store directory and the manual clock
// (startTestServer), with the fixture component and the stub IAM.
//
// Visibility: the stub IAM's canSee follows canSeeRule below, evaluated
// against the record before and after each commit. Administrators see
// everything; other users see a widget of their own program that is not
// tagged "hidden", and every gadget.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place below:
//   - a successful poll answers 200 with { storeEpoch, storeRev, changes },
//     where changes is the concatenation, in storeRev order, of the refs of
//     the change events the stream would replay, and storeRev is the current
//     storeRev, under `data` (DATA-LIVE-038, asserted exactly below; pollOf
//     also reads a bare body);
//   - a resync answers 200 with { data: { resync: true, reason } };
//   - a missing or non-integer sinceRev is 422 VALIDATION_FAILED on
//     fields["query.sinceRev"], and a missing epoch on fields["query.epoch"];
//   - repo.storeRev() may be sync or async (awaited).
//
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubIam } from '../../helpers/server/fixture-component.js';
import { buildDocument, resetBuilderIds, TEST_PROGRAM_CODE, TEST_STORE_EPOCH, TEST_USER } from '../../helpers/server/record-builders.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const OUTSIDER = TEST_USER.outsider;
const HIDDEN_TAG = 'hidden';
const OTHER_EPOCH = '01JA4M2Q7X9K3T5V8B0C6D1E2G';

// ---------------------------------------------------------------------------
// Local helpers (the module contracts are read here)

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

function poll(server, userId, query) {
  return server.as(userId).get('/api/changes', { query });
}

/** The poll result: { storeEpoch, storeRev, changes } or { resync, reason }. */
function pollOf(res) {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body?.data ?? res.body;
}

async function refsSince(server, userId, sinceRev, epoch = TEST_STORE_EPOCH) {
  const result = pollOf(await poll(server, userId, { epoch, sinceRev }));
  expect(result.resync ?? false, JSON.stringify(result)).toBe(false);
  return result;
}

let codeSeq = 0;

function nextCode() {
  codeSeq += 1;
  return `C${String(codeSeq).padStart(3, '0')}`;
}

async function createWidget(api, overrides = {}) {
  const res = await api.create('widgets', { code: nextCode(), name: 'Polled widget', ...overrides });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id, rev: res.body.meta.storeRev };
}

async function createGadget(api, name = 'Polled gadget') {
  const res = await api.create('gadgets', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id, rev: res.body.meta.storeRev };
}

async function act(api, id, name, body) {
  const res = await api.action('widgets', id, name, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { rev: res.body.meta.storeRev };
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

describe('GET /api/changes: refs', () => {
  // @spec DATA-LIVE-020
  it('returns the refs committed after sinceRev that the caller can see, in storeRev order', async () => {
    const server = await start();
    const startRev = await server.repo.storeRev();
    const haven = await createWidget(server.api, { programCode: TEST_PROGRAM_CODE });
    const other = await createWidget(server.api, { programCode: 'OTHER' });
    const gadget = await createGadget(server.api);
    const renamed = await act(server.api, haven.id, 'update', { baseVersion: 1, name: 'Polled widget renamed' });

    const forQas = await refsSince(server, QAS.id, startRev);
    expect(forQas).toMatchObject({ storeEpoch: TEST_STORE_EPOCH, storeRev: renamed.rev });
    expect(forQas.changes).toEqual([
      { collection: 'widgets', id: haven.id, version: 1, op: 'created' },
      { collection: 'gadgets', id: gadget.id, version: 1, op: 'created' },
      { collection: 'widgets', id: haven.id, version: 2, op: 'updated' },
    ]);

    const forOutsider = await refsSince(server, OUTSIDER.id, startRev);
    expect(forOutsider.changes).toEqual([
      { collection: 'widgets', id: other.id, version: 1, op: 'created' },
      { collection: 'gadgets', id: gadget.id, version: 1, op: 'created' },
    ]);

    const forAdmin = await refsSince(server, ADMIN.id, startRev);
    expect(forAdmin.changes.map((c) => c.id)).toEqual([haven.id, other.id, gadget.id, haven.id]);

    const sinceGadget = await refsSince(server, QAS.id, gadget.rev);
    expect(sinceGadget.changes).toEqual([{ collection: 'widgets', id: haven.id, version: 2, op: 'updated' }]);
  });

  // @spec DATA-LIVE-020
  it('returns the same refs the stream replays for the same Last-Event-ID', async () => {
    const server = await start();
    const startRev = await server.repo.storeRev();
    const a = await createWidget(server.api);
    await createWidget(server.api, { programCode: 'OTHER' });
    const aHidden = await act(server.api, a.id, 'update', { baseVersion: 1, tags: [HIDDEN_TAG] });
    const b = await createWidget(server.api);
    const last = await createGadget(server.api);

    const stream = await server.events(QAS.id, { lastEventId: `${TEST_STORE_EPOCH}:${startRev}` });
    openStreams.add(stream);
    await stream.waitFor((e) => e.event === 'change' && e.id === `${TEST_STORE_EPOCH}:${last.rev}`, 2000);
    const replayed = stream.events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes);

    const polled = await refsSince(server, QAS.id, startRev);
    expect(polled.changes).toEqual(replayed);
    expect(polled.changes).toEqual([
      { collection: 'widgets', id: a.id, version: 1, op: 'created' },
      { collection: 'widgets', id: a.id, op: 'revoked' },
      { collection: 'widgets', id: b.id, version: 1, op: 'created' },
      { collection: 'gadgets', id: last.id, version: 1, op: 'created' },
    ]);
    expect(aHidden.rev).toBe(a.rev + 2);
  });

  // @spec DATA-LIVE-020, DATA-LIVE-016
  it('returns no refs for the audit events and idempotency records the commits wrote', async () => {
    const server = await start();
    const startRev = await server.repo.storeRev();
    const widget = await createWidget(server.api);
    await act(server.api, widget.id, 'addNote', { baseVersion: 1, text: 'Fictional note.' });

    const result = await refsSince(server, ADMIN.id, startRev);
    expect(result.changes.map((c) => c.collection)).toEqual(['widgets', 'widgets']);
  });

  // @spec DATA-LIVE-020
  it('returns an empty list and no resync for sinceRev equal to the current storeRev', async () => {
    const server = await start();
    const widget = await createWidget(server.api);
    const result = await refsSince(server, QAS.id, widget.rev);
    expect(result).toMatchObject({ storeEpoch: TEST_STORE_EPOCH, storeRev: widget.rev, changes: [] });
  });

  // @spec DATA-LIVE-020
  it('requires a session', async () => {
    const server = await start();
    const res = await server.as(null).get('/api/changes', { query: { epoch: TEST_STORE_EPOCH, sinceRev: 0 } });
    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'missing' } });
  });

  // @spec DATA-LIVE-020, DATA-ERR-006
  it('rejects a missing epoch or a non-integer sinceRev with 422 VALIDATION_FAILED on the query path', async () => {
    const server = await start();
    const noEpoch = await poll(server, QAS.id, { sinceRev: 0 });
    expectErrorEnvelope(noEpoch, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.epoch'] });
    const badRev = await poll(server, QAS.id, { epoch: TEST_STORE_EPOCH, sinceRev: 'abc' });
    expectErrorEnvelope(badRev, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.sinceRev'] });
  });
});

describe('GET /api/changes: resync', () => {
  // @spec DATA-LIVE-020, DATA-LIVE-018
  it('answers { resync: true, reason: "epoch_changed" } when the epoch differs from the store epoch', async () => {
    const server = await start();
    await createWidget(server.api);
    const result = pollOf(await poll(server, QAS.id, { epoch: OTHER_EPOCH, sinceRev: 0 }));
    expect(result).toEqual({ resync: true, reason: 'epoch_changed' });
  });

  // @spec DATA-LIVE-020, DATA-LIVE-018
  it('answers { resync: true, reason: "epoch_changed" } when sinceRev is greater than the current storeRev', async () => {
    const server = await start();
    const widget = await createWidget(server.api);
    const result = pollOf(await poll(server, QAS.id, { epoch: TEST_STORE_EPOCH, sinceRev: widget.rev + 1 }));
    expect(result).toEqual({ resync: true, reason: 'epoch_changed' });
  });

  // @spec DATA-LIVE-020, DATA-LIVE-019
  it('answers { resync: true, reason: "buffer_exceeded" } when sinceRev is older than the ring buffer', async () => {
    const server = await start({ store: buildDocument({ storeRev: 50 }) });
    expect(pollOf(await poll(server, QAS.id, { epoch: TEST_STORE_EPOCH, sinceRev: 10 }))).toEqual({ resync: true, reason: 'buffer_exceeded' });

    const widget = await createWidget(server.api);
    expect(widget.rev).toBe(51);
    const fromFifty = await refsSince(server, QAS.id, 50);
    expect(fromFifty.changes).toEqual([{ collection: 'widgets', id: widget.id, version: 1, op: 'created' }]);
    expect(pollOf(await poll(server, QAS.id, { epoch: TEST_STORE_EPOCH, sinceRev: 49 }))).toEqual({ resync: true, reason: 'buffer_exceeded' });
  });
});

describe('GET /api/changes: response body', () => {
  // @spec DATA-LIVE-038
  it('answers { data: { storeEpoch, storeRev, changes } } with the current storeRev', async () => {
    const server = await start();
    const startRev = await server.repo.storeRev();
    await createWidget(server.api);
    const last = await createGadget(server.api);

    const res = await poll(server, QAS.id, { epoch: TEST_STORE_EPOCH, sinceRev: startRev });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Object.keys(res.body)).toEqual(['data']);
    expect(Object.keys(res.body.data).sort()).toEqual(['changes', 'storeEpoch', 'storeRev']);
    expect(res.body.data.storeEpoch).toBe(TEST_STORE_EPOCH);
    expect(res.body.data.storeRev).toBe(await server.repo.storeRev());
    expect(res.body.data.storeRev).toBe(last.rev);
    expect(res.body.data.changes).toHaveLength(2);
  });

  // @spec DATA-LIVE-038
  it('answers a resync as { data: { resync: true, reason } }', async () => {
    const server = await start();
    const res = await poll(server, QAS.id, { epoch: OTHER_EPOCH, sinceRev: 0 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { resync: true, reason: 'epoch_changed' } });
  });

  // @spec DATA-LIVE-038
  it('rejects a missing epoch, a missing sinceRev or a non-integer sinceRev with 422 VALIDATION_FAILED on the query path', async () => {
    const server = await start();
    expectErrorEnvelope(await poll(server, QAS.id, { sinceRev: 0 }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.epoch'] });
    expectErrorEnvelope(await poll(server, QAS.id, { epoch: TEST_STORE_EPOCH }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.sinceRev'] });
    for (const sinceRev of ['abc', '1.5', '']) {
      const res = await server.as(QAS.id).get(`/api/changes?epoch=${TEST_STORE_EPOCH}&sinceRev=${encodeURIComponent(sinceRev)}`);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.sinceRev'] });
    }
  });
});

describe('records kept in the change log', () => {
  /**
   * A stub IAM whose canSee hides widgets tagged "hidden" from everyone but
   * Administrators (a rule that reads more than programCode and recipient)
   * and records every widget record it is asked about.
   */
  function recordingIam() {
    const seen = [];
    const iam = createStubIam({
      canSee(actor, collection, record) {
        if (collection === 'widgets' && record) {
          seen.push({ id: record.id, version: record.version, tags: [...(record.tags ?? [])], frozen: Object.isFrozen(record) && Object.isFrozen(record.tags) });
        }
        return canSeeRule(actor, collection, record);
      },
    });
    return { iam, seen };
  }

  // @spec DATA-LIVE-039
  it('evaluates canSee against the deep-frozen records before and after each commit when it filters replay', async () => {
    const { iam, seen } = recordingIam();
    const server = await startTestServer({ iam });
    const startRev = await server.repo.storeRev();
    const widget = await createWidget(server.api);
    await act(server.api, widget.id, 'update', { baseVersion: 1, tags: [HIDDEN_TAG] });
    await act(server.api, widget.id, 'update', { baseVersion: 2, tags: [] });

    seen.length = 0;
    const result = await refsSince(server, QAS.id, startRev);
    expect(result.changes).toEqual([
      { collection: 'widgets', id: widget.id, version: 1, op: 'created' },
      { collection: 'widgets', id: widget.id, op: 'revoked' },
      { collection: 'widgets', id: widget.id, version: 3, op: 'updated' },
    ]);

    const asked = seen.filter((s) => s.id === widget.id);
    expect(asked.some((s) => s.version === 1 && s.tags.length === 0)).toBe(true);
    expect(asked.some((s) => s.version === 2 && s.tags.includes(HIDDEN_TAG))).toBe(true);
    expect(asked.some((s) => s.version === 3 && s.tags.length === 0)).toBe(true);
    expect(asked.every((s) => s.frozen)).toBe(true);
  });

  // @spec DATA-LIVE-039
  it('never sends the kept records to a client', async () => {
    const { iam } = recordingIam();
    const server = await startTestServer({ iam });
    const startRev = await server.repo.storeRev();
    const widget = await createWidget(server.api, { name: 'Name that stays on the server' });
    await act(server.api, widget.id, 'update', { baseVersion: 1, name: 'Renamed on the server' });

    const res = await poll(server, ADMIN.id, { epoch: TEST_STORE_EPOCH, sinceRev: startRev });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('Name that stays on the server');
    expect(res.text).not.toContain('Renamed on the server');
    expect(res.text).not.toMatch(/"(before|after|visibleBefore)"\s*:/);
    for (const change of res.body.data.changes) expect(Object.keys(change).sort()).toEqual(['collection', 'id', 'op', 'version']);
  });
});
