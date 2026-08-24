// @vitest-environment node
// API tests for platform rules enforced by the request pipeline itself
// (Data Platform, sub-slice 2a): request IDs in every log line of a request,
// pre-action activations, the soft-deleted precondition, baseVersion and
// envelope fields in request bodies, broken references on a touched record,
// systemEffect writes, notification actors and the interval backup after a
// commit. The test components registered here leave these rules to the
// platform: their handlers check nothing of the kind themselves.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - the capturing logger keeps one object per log line in server.logs:
//     { level, atIso, message, requestId?, runId?, details? };
//   - the fixture component registers `sla.activations` and the
//     attemptChanging action widgets.advance when given `preAction`, and
//     records each activation run in fixture.preAction.runs;
//   - the server echoes a client X-Request-Id made of letters, digits, dots,
//     colons, underscores and hyphens.
// Test data only: no request carries PHI.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createRunner } from '../../../server/jobs/runner.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, nextTestId, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { listBackups, readStoreFile, readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const PRE_ACTION_JOB = 'sla.activations';

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, { timeoutMs = 3000, label = 'the condition' } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > until) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}.`);
    await sleep(10);
  }
}

function withRequestId(requestId) {
  return { headers: { 'X-Request-Id': requestId } };
}

/** The standard assembly plus extra test components. */
function assembly({ fixtureOptions, iamOptions, extra = [] } = {}) {
  const iam = createStubIam(iamOptions);
  const notify = createStubNotify();
  const fixture = createFixtureComponent(fixtureOptions);
  return { iam, notify, fixture, components: [dataComponent, iam.component, notify.component, fixture, ...extra] };
}

// ---------------------------------------------------------------------------
// Test components

const baseVersionOnly = z.strictObject({ baseVersion: z.number().int() });

/**
 * A soft-deletable collection whose restore action is `restoreDraft`, as an
 * evaluation's is; its handlers never check deletion themselves.
 */
function notebookComponent() {
  const handlerCalls = [];
  function recordAction(platform, name, verb, edit) {
    platform.action({
      collection: 'notebooks',
      name,
      kind: 'record',
      schema: baseVersionOnly,
      handler: async (tx, ctx) => {
        handlerCalls.push(name);
        const next = edit(structuredClone(ctx.record));
        await tx.update('notebooks', ctx.record.id, next, { baseVersion: ctx.input.baseVersion });
        await tx.appendAudit({ action: `notebook.${verb}`, entityType: 'notebook', entityId: ctx.record.id, programCode: null, details: {} });
        return { primary: { collection: 'notebooks', id: ctx.record.id } };
      },
    });
  }
  return {
    key: 'notebook',
    handlerCalls,
    register(platform) {
      platform.prefix('NBK', { owner: 'NOTEBOOK', record: 'Test notebook' });
      platform.collection('notebooks', { owner: 'NOTEBOOK', schema: null, idKind: 'NBK', softDelete: true, restoreAction: 'restoreDraft', reads: true });
      recordAction(platform, 'reassignSlaOwner', 'reassigned', (n) => ({ ...n, ownerUserId: ADMIN.id }));
      recordAction(platform, 'restoreDraft', 'restored', (n) => ({ ...n, deleted: null }));
    },
  };
}

function storedNotebook(overrides = {}) {
  return {
    id: nextTestId('NBK'),
    version: 3,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    deleted: { atIso: START_ISO, byUserId: null, reason: 'Removed by its author' },
    status: 'draft',
    ownerUserId: null,
    ...overrides,
  };
}

/**
 * A collection whose request schemas accept anything, so the baseVersion
 * and envelope rules can only come from the platform.
 */
function permissiveComponent() {
  const handlerCalls = [];
  return {
    key: 'permissive',
    handlerCalls,
    register(platform) {
      platform.prefix('PMS', { owner: 'PERMISSIVE', record: 'Test permissive record' });
      platform.collection('permissives', { owner: 'PERMISSIVE', schema: null, idKind: 'PMS', reads: true });
      platform.action({
        collection: 'permissives',
        name: 'create',
        kind: 'create',
        schema: z.looseObject({ name: z.string() }),
        handler: async (tx, ctx) => {
          handlerCalls.push('create');
          const id = tx.allocateId('PMS');
          await tx.insert('permissives', { id, name: ctx.input.name, touched: 0 });
          await tx.appendAudit({ action: 'permissive.created', entityType: 'permissive', entityId: id, programCode: null, details: {} });
          return { primary: { collection: 'permissives', id } };
        },
      });
      const touch = async (tx, ctx) => {
        handlerCalls.push('touch');
        const record = ctx.record;
        await tx.update('permissives', record.id, { ...structuredClone(record), touched: record.touched + 1 });
        await tx.appendAudit({ action: 'permissive.touched', entityType: 'permissive', entityId: record.id, programCode: null, details: {} });
        return { primary: { collection: 'permissives', id: record.id } };
      };
      platform.action({ collection: 'permissives', name: 'touch', kind: 'record', schema: z.any(), handler: touch });
      platform.action({ collection: 'permissives', name: 'touchEach', kind: 'collection', bulkMode: 'per_item', schema: z.any(), handler: touch });
    },
  };
}

function storedPermissive(overrides = {}) {
  return {
    id: nextTestId('PMS'),
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: 'Stored permissive',
    touched: 0,
    ...overrides,
  };
}

/** A create action that also writes system effects on other records. */
function sideEffectComponent(widgetId) {
  return {
    key: 'sideeffect',
    register(platform) {
      platform.prefix('SDN', { owner: 'SIDEEFFECT', record: 'Test side note' });
      platform.collection('sideNotes', { owner: 'SIDEEFFECT', schema: null, idKind: 'SDN', reads: true });
      platform.action({
        collection: 'sideNotes',
        name: 'create',
        kind: 'create',
        schema: z.strictObject({ text: z.string() }),
        handler: async (tx, ctx) => {
          const id = tx.allocateId('SDN');
          await tx.insert('sideNotes', { id, text: ctx.input.text });
          const gadgetId = tx.allocateId('GAD');
          await tx.insert('gadgets', { id: gadgetId, name: 'Side effect', widgetId: null }, { systemEffect: true });
          const widget = structuredClone(tx.get('widgets', widgetId));
          widget.tags = [...widget.tags, 'side-effect'];
          await tx.update('widgets', widgetId, widget, { systemEffect: true });
          await tx.appendAudit({ action: 'side_note.created', entityType: 'side_note', entityId: id, programCode: null, details: {} });
          await tx.appendAudit({ action: 'widget.tagged', entityType: 'widget', entityId: widgetId, programCode: widget.programCode, details: {} }, { systemEffect: true });
          return { primary: { collection: 'sideNotes', id } };
        },
      });
    },
  };
}

// ---------------------------------------------------------------------------

describe('request IDs in every log line of a request', () => {
  const failingCanSee = (actor, collection) => {
    if (collection === 'gadgets') throw new Error('The canSee probe failed on purpose.');
    return true;
  };

  // @spec DATA-API-025
  it('writes the GET /api/changes request ID into the warning logged while filtering it', async () => {
    const parts = assembly({ iamOptions: { canSee: failingCanSee } });
    const server = await startTestServer({ ...parts });
    const created = await server.api.create('gadgets', { name: 'Filtered gadget' });
    expect(created.status).toBe(201);
    const { storeEpoch, storeRev } = created.body.meta;

    const res = await server.api.get(`/api/changes?epoch=${encodeURIComponent(storeEpoch)}&sinceRev=${storeRev - 1}`, withRequestId('req-changes-probe-1'));
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBe('req-changes-probe-1');
    expect(res.body.data.changes).toEqual([]);
    const warnings = server.logs.filter((line) => line.level === 'warn' && /canSee failed/.test(line.message));
    expect(warnings.length).toBeGreaterThan(0);
    for (const line of warnings) expect(line.requestId).toBe('req-changes-probe-1');
  });

  // @spec DATA-API-025
  it("writes a live stream subscriber's request ID into the warning logged while filtering for that stream", async () => {
    const parts = assembly({ iamOptions: { canSee: failingCanSee } });
    const server = await startTestServer({ ...parts });
    const stream = await server.events(ADMIN.id, { headers: { 'X-Request-Id': 'req-stream-probe-1' } });
    expect(stream.response.status).toBe(200);
    const created = await server.api.create('gadgets', { name: 'Streamed gadget' }, withRequestId('req-create-probe-1'));
    expect(created.status).toBe(201);
    const warnings = await waitUntil(() => {
      const found = server.logs.filter((line) => line.level === 'warn' && /canSee failed/.test(line.message));
      return found.length > 0 ? found : null;
    }, { label: 'the canSee warning' });
    stream.close();
    for (const line of warnings) expect(line.requestId).toBe('req-stream-probe-1');
  });

  // @spec DATA-API-025, DATA-CHECK-017
  it('writes the triggering request ID into every log line of a pre-action activation run', async () => {
    const widget = buildWidget();
    const parts = assembly({ fixtureOptions: { preAction: { mode: 'write' } } });
    const server = await startTestServer({ ...parts, store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.action('widgets', widget.id, 'advance', { baseVersion: 1 }, withRequestId('req-advance-1'));
    expectActionEnvelope(res, { status: 200 });

    const [run] = parts.fixture.preAction.runs;
    const lines = server.logs.filter((line) => line.runId === run.runId);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line.requestId).toBe('req-advance-1');
  });

  // @spec DATA-API-025
  it('writes the triggering request ID into the failure line of a pre-action activation run', async () => {
    const widget = buildWidget();
    const parts = assembly({ fixtureOptions: { preAction: { mode: 'throw' } } });
    const server = await startTestServer({ ...parts, store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.action('widgets', widget.id, 'advance', { baseVersion: 1 }, withRequestId('req-advance-2'));
    expect(res.status).toBe(200);
    const [run] = parts.fixture.preAction.runs;
    const failure = server.logs.find((line) => line.level === 'error' && line.runId === run.runId);
    expect(failure).toBeTruthy();
    expect(failure.requestId).toBe('req-advance-2');
  });
});

describe('pre-action activations', () => {
  // @spec DATA-JOB-015, DATA-CHECK-015, DATA-CHECK-017
  it('runs the activation job once before an attempt-changing action with DL_JOBS=off, as the job actor with the request ID', async () => {
    const widget = buildWidget();
    const parts = assembly({ fixtureOptions: { preAction: { mode: 'write' } } });
    const server = await startTestServer({ ...parts, store: buildDocument({ widgets: [widget] }), config: { jobsEnabled: false } });
    expect(server.runner.status(PRE_ACTION_JOB).runs).toBe(0);

    const res = await server.api.action('widgets', widget.id, 'advance', { baseVersion: 1 }, withRequestId('req-advance-3'));
    expectActionEnvelope(res, { status: 200 });

    expect(parts.fixture.preAction.runs).toHaveLength(1);
    expect(server.runner.status(PRE_ACTION_JOB)).toMatchObject({ runs: 1, lastOutcome: 'changed' });
    const [run] = parts.fixture.preAction.runs;
    expect(run.tx).toEqual({
      source: 'job',
      requestId: 'req-advance-3',
      jobName: PRE_ACTION_JOB,
      actor: { system: true, jobName: PRE_ACTION_JOB },
    });

    // Its own transaction, committed before the action's transaction.
    const doc = await readStoreFile(server.dataPath);
    const activationEvent = doc.auditEvents.find((e) => e.entityId === run.gadgetId);
    const actionEvent = doc.auditEvents.find((e) => e.action === 'widget.advanced');
    expect(activationEvent).toMatchObject({ source: 'job', jobName: PRE_ACTION_JOB, requestId: 'req-advance-3', actorUserId: null, actorNameSnapshot: 'System' });
    expect(actionEvent).toMatchObject({ source: 'user', requestId: 'req-advance-3', actorUserId: ADMIN.id });
    expect(doc.auditEvents.indexOf(activationEvent)).toBeLessThan(doc.auditEvents.indexOf(actionEvent));
    expect(res.body.meta.auditEventIds).toEqual([actionEvent.id]);
    expect(res.body.meta.storeRev).toBe(doc.storeRev);

    // An action that is not attempt-changing runs no activation.
    const update = await server.api.action('widgets', widget.id, 'update', { baseVersion: 2, name: 'Not attempt changing' });
    expect(update.status).toBe(200);
    expect(parts.fixture.preAction.runs).toHaveLength(1);
    expect(parts.fixture.job.runs).toHaveLength(0);
  });

  // The trigger carries `programCode` beside `kind` for a pre-action run: the
  // target record's program for a record action (data-platform design, Module
  // Map row server/jobs/runner.js and Background Job Runner, Trigger context).
  // @spec DATA-JOB-035, DATA-JOB-041
  it('sets ctx.trigger of a pre-action activation run to exactly { kind: "pre_action", programCode } with the program of the target record', async () => {
    const widget = buildWidget();
    const parts = assembly({ fixtureOptions: { preAction: { mode: 'log' } } });
    const server = await startTestServer({ ...parts, store: buildDocument({ widgets: [widget] }) });
    await server.api.action('widgets', widget.id, 'advance', { baseVersion: 1 }, withRequestId('req-advance-4'));
    expect(parts.fixture.preAction.runs.map((r) => r.trigger)).toEqual([{ kind: 'pre_action', programCode: widget.programCode }]);
  });

  // A pre-action trigger keeps only `kind` and `programCode` (null, every
  // program, when the caller names none: DATA-JOB-041).
  // @spec DATA-JOB-035, DATA-JOB-041
  it('keeps ctx.trigger to { kind } (plus programCode for pre_action) even when a caller puts request fields into the trigger object', async () => {
    const parts = assembly({ fixtureOptions: { preAction: { mode: 'write' } } });
    const server = await startTestServer({ ...parts });
    await server.runner.run(PRE_ACTION_JOB, { kind: 'pre_action', requestId: 'req-in-trigger', source: 'user', extra: true });
    const [run] = parts.fixture.preAction.runs;
    expect(run.trigger).toEqual({ kind: 'pre_action', programCode: null });
    expect(Object.isFrozen(run.trigger)).toBe(true);
    expect(run.tx).toMatchObject({ requestId: 'req-in-trigger', source: 'job' });
    const commitTrigger = { kind: 'commit', changes: [{ collection: 'widgets', id: 'WID-01JA4M2Q7X9K3T5V8B0C6D1E2F', version: 1 }], requestId: 'x' };
    parts.fixture.job.setMode('ok');
    await server.runner.run('fixture.tick', commitTrigger);
    expect(parts.fixture.job.runs.at(-1).trigger).toEqual({ kind: 'commit', changes: commitTrigger.changes });
  });

  // @spec DATA-JOB-007, DATA-JOB-035, DATA-JOB-041, DATA-CHECK-017
  it('writes an activation started for the seed generator with source seed and the step request ID', async () => {
    const parts = assembly({ fixtureOptions: { preAction: { mode: 'write' } } });
    const server = await startTestServer({ ...parts });
    await server.runner.run(PRE_ACTION_JOB, { kind: 'pre_action' }, { requestId: 'seed-1-7', source: 'seed' });
    const [run] = parts.fixture.preAction.runs;
    expect(run.trigger).toEqual({ kind: 'pre_action', programCode: null });
    expect(run.tx).toMatchObject({ source: 'seed', requestId: 'seed-1-7', jobName: PRE_ACTION_JOB });
    const event = (await readStoreFile(server.dataPath)).auditEvents.find((e) => e.entityId === run.gadgetId);
    expect(event).toMatchObject({ source: 'seed', jobName: PRE_ACTION_JOB, requestId: 'seed-1-7', actorUserId: null, actorRole: null, actorNameSnapshot: 'System' });
  });

  // @spec DATA-JOB-007, DATA-JOB-035
  it('writes every transaction of a runner the seed generator drives with source seed and the job actor', async () => {
    const parts = assembly();
    const server = await startTestServer({ ...parts });
    const runner = createRunner({ repo: server.repo, clock: server.clock, notifyHook: parts.notify.notify, enabled: false, source: 'seed' });
    const triggers = [];
    runner.register({
      name: 'seed.probe',
      owner: 'FIXTURE',
      run: async (ctx) => {
        triggers.push(ctx.trigger);
        await ctx.transact(async (tx) => {
          const id = tx.allocateId('GAD');
          await tx.insert('gadgets', { id, name: 'Seeded by a job', widgetId: null });
          await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
          ctx.notify([{ kind: 'recheck', entity: { entityType: 'gadget', entityId: id }, actorUserId: null }]);
        });
      },
    });
    await runner.run('seed.probe', { kind: 'schedule' });
    expect(triggers).toEqual([{ kind: 'schedule' }]);
    const event = (await readStoreFile(server.dataPath)).auditEvents.find((e) => e.jobName === 'seed.probe');
    expect(event).toMatchObject({ source: 'seed', actorUserId: null, actorNameSnapshot: 'System' });
    const call = parts.notify.calls.find((c) => c.jobName === 'seed.probe');
    expect(call).toMatchObject({ source: 'seed', actor: { system: true, jobName: 'seed.probe' } });
    expect(call.requests.map((r) => r.actorUserId)).toEqual([null]);
  });
});

describe('a soft-deleted record refuses every action but its restore action', () => {
  // @spec DATA-STORE-014, DATA-CHECK-011, DATA-ERR-015
  it('answers reassignSlaOwner on a deleted record with 409 INVALID_TRANSITION and details.deleted, without calling the handler', async () => {
    const notebook = storedNotebook();
    const component = notebookComponent();
    const parts = assembly({ extra: [component] });
    const server = await startTestServer({ ...parts, store: buildDocument({ notebooks: [notebook] }) });
    const before = await readStoreText(server.dataPath);

    const refused = await server.api.action('notebooks', notebook.id, 'reassignSlaOwner', { baseVersion: 3 });
    expectErrorEnvelope(refused, { status: 409, code: 'INVALID_TRANSITION', details: { status: 'draft', version: 3, allowedFrom: [], deleted: true } });
    expect(component.handlerCalls).toEqual([]);
    expect(await readStoreText(server.dataPath)).toBe(before);

    // A stale baseVersion still answers STALE_VERSION first (check order step 10 before 12).
    const stale = await server.api.action('notebooks', notebook.id, 'reassignSlaOwner', { baseVersion: 2 });
    expectErrorEnvelope(stale, { status: 409, code: 'STALE_VERSION' });

    // The registered restore action runs; after it, the other action runs too.
    const restored = await server.api.action('notebooks', notebook.id, 'restoreDraft', { baseVersion: 3 });
    expectActionEnvelope(restored, { status: 200 });
    expect(restored.body.data).toMatchObject({ deleted: null, version: 4 });
    const reassigned = await server.api.action('notebooks', notebook.id, 'reassignSlaOwner', { baseVersion: 4 });
    expectActionEnvelope(reassigned, { status: 200 });
    expect(component.handlerCalls).toEqual(['restoreDraft', 'reassignSlaOwner']);
  });

  // @spec DATA-CHECK-011, DATA-STORE-014
  it('answers a deleted record in a status that does not allow the action with the soft-deleted refusal', async () => {
    const widget = buildWidget({ status: 'archived', version: 2, deleted: { atIso: START_ISO, byUserId: null, reason: 'Retired' } });
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const res = await server.api.action('widgets', widget.id, 'transition', { baseVersion: 2, to: 'active' });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true, status: 'archived', version: 2, allowedFrom: [] } });
  });

  // @spec DATA-STORE-014
  it('refuses a deleted item of a per-item bulk action and applies the others', async () => {
    const live = buildWidget();
    const deleted = buildWidget({ version: 2, deleted: { atIso: START_ISO, byUserId: null, reason: 'Retired' } });
    const server = await startTestServer({ store: buildDocument({ widgets: [live, deleted] }) });
    const res = await server.api.bulk('widgets', 'bulkTagEach', { items: [{ id: live.id, baseVersion: 1 }, { id: deleted.id, baseVersion: 2 }], tag: 'checked' });
    expect(res.status).toBe(200);
    expect(res.body.data.results.map((r) => r.outcome)).toEqual(['applied', 'failed']);
    expect(res.body.data.results[1].error).toMatchObject({ code: 'INVALID_TRANSITION', details: { deleted: true } });
    expect((await server.repo.get('widgets', deleted.id)).tags).toEqual([]);
  });
});

describe('baseVersion is required by the platform', () => {
  // @spec DATA-CONC-001
  it('answers a record action without an integer baseVersion with 422 at baseVersion although the schema accepts anything', async () => {
    const record = storedPermissive();
    const component = permissiveComponent();
    const server = await startTestServer({ ...assembly({ extra: [component] }), store: buildDocument({ permissives: [record] }) });
    for (const body of [{}, { baseVersion: 'one' }, { baseVersion: 1.5 }, { baseVersion: null }]) {
      const res = await server.api.action('permissives', record.id, 'touch', body);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    }
    expect(component.handlerCalls).toEqual([]);
    const ok = await server.api.action('permissives', record.id, 'touch', { baseVersion: 1 });
    expectActionEnvelope(ok, { status: 200 });
  });

  // @spec DATA-CONC-001
  it('lists every bulk item missing a valid baseVersion at items.<n>.baseVersion', async () => {
    const [a, b, c] = [storedPermissive(), storedPermissive(), storedPermissive()];
    const component = permissiveComponent();
    const server = await startTestServer({ ...assembly({ extra: [component] }), store: buildDocument({ permissives: [a, b, c] }) });
    const res = await server.api.bulk('permissives', 'touchEach', { items: [{ id: a.id }, { id: b.id, baseVersion: 1 }, { id: c.id, baseVersion: '1' }] });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.0.baseVersion', 'items.2.baseVersion'] });
    expect(component.handlerCalls).toEqual([]);
  });
});

describe('record envelope fields in request bodies', () => {
  const ENVELOPE = { id: 'PMS-01JA4M2Q7X9K3T5V8B0C6D1E2F', version: 9, createdAtIso: START_ISO, createdByUserId: ADMIN.id, updatedAtIso: START_ISO, updatedByUserId: ADMIN.id, deleted: null };

  // @spec DATA-ENV-002, DATA-STORE-024
  it('answers a create body carrying envelope fields with 422 at each of them, even when the schema accepts unknown fields', async () => {
    const component = permissiveComponent();
    const server = await startTestServer({ ...assembly({ extra: [component] }), store: buildDocument({ permissives: [] }) });
    const rev = server.repo.storeRev();
    const res = await server.api.create('permissives', { name: 'Whole record', ...ENVELOPE });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: Object.keys(ENVELOPE) });
    expect(component.handlerCalls).toEqual([]);
    expect(server.repo.storeRev()).toBe(rev);
    expect(await server.repo.list('permissives', {})).toEqual([]);
  });

  // @spec DATA-ENV-002, DATA-STORE-024
  it('answers record action and bulk item bodies carrying envelope fields with 422 and commits nothing', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const rev = server.repo.storeRev();
    const action = await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed', updatedByUserId: ADMIN.id, version: 5 });
    expectErrorEnvelope(action, { status: 422, code: 'VALIDATION_FAILED', fields: ['updatedByUserId', 'version'] });
    const bulk = await server.api.bulk('widgets', 'bulkTagAll', { items: [{ id: widget.id, baseVersion: 1, version: 1, deleted: null }], tag: 'x' });
    expectErrorEnvelope(bulk, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.0.version', 'items.0.deleted'] });
    const create = await server.api.create('widgets', { code: 'ENV1', name: 'Envelope', createdAtIso: START_ISO });
    expectErrorEnvelope(create, { status: 422, code: 'VALIDATION_FAILED', fields: ['createdAtIso'] });
    expect(server.repo.storeRev()).toBe(rev);
  });
});

describe('a touched record whose reference is already broken', () => {
  // @spec DATA-ERR-023, DATA-STORE-019, DATA-STORE-025
  it('answers 500 INTEGRITY_VIOLATION and writes nothing when a commit touches a record with a dangling reference', async () => {
    const dangling = buildWidget({ parentWidgetId: nextTestId('WID') });
    const server = await startTestServer({ store: buildDocument({ widgets: [dangling] }) });
    expect((await server.api.get('/api/health')).body.status).toBe('degraded');
    const before = await readStoreText(server.dataPath);

    const res = await server.api.action('widgets', dangling.id, 'update', { baseVersion: 1, name: 'Touches the broken record' });
    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'reference', collection: 'widgets', id: dangling.id } });
    expect(await readStoreText(server.dataPath)).toBe(before);
    expect((await server.repo.get('widgets', dangling.id)).version).toBe(1);
  });
});

describe('system effects inside a user action', () => {
  // @spec DATA-JOB-038, DATA-REPO-016
  it('asks IAM canPerform only about the user action, never about the system-effect writes it makes', async () => {
    const widget = buildWidget();
    const parts = assembly({ extra: [sideEffectComponent(widget.id)] });
    const server = await startTestServer({ ...parts, store: buildDocument({ widgets: [widget], sideNotes: [] }) });
    parts.iam.calls.length = 0;
    const res = await server.api.create('sideNotes', { text: 'With side effects' });
    expectActionEnvelope(res, { status: 201 });

    const canPerform = parts.iam.callsOf('canPerform');
    expect(canPerform).toHaveLength(1);
    expect(canPerform[0]).toMatchObject({ action: 'sideNotes.create', recordId: null });
    const doc = await readStoreFile(server.dataPath);
    const gadget = doc.gadgets.find((g) => g.name === 'Side effect');
    expect(gadget).toMatchObject({ createdByUserId: null, updatedByUserId: null });
    expect(doc.widgets[0]).toMatchObject({ updatedByUserId: null, tags: ['side-effect'], version: 2 });
    expect(doc.auditEvents.find((e) => e.action === 'widget.tagged')).toMatchObject({ actorUserId: null, actorNameSnapshot: 'System', source: 'user' });
  });
});

describe('notification requests carry the session actor', () => {
  // @spec DATA-REPO-017
  it("sets a human action's notification actorUserId from the session and refuses one sent in the body", async () => {
    const widget = buildWidget();
    const parts = assembly();
    const server = await startTestServer({ ...parts, store: buildDocument({ widgets: [widget] }) });

    const forged = await server.as(TEST_USER.qas.id).action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Forged actor', notify: 1, actorUserId: ADMIN.id });
    expectErrorEnvelope(forged, { status: 422, code: 'VALIDATION_FAILED', fields: ['actorUserId'] });
    expect(parts.notify.requests()).toEqual([]);

    const res = await server.as(TEST_USER.qas.id).action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Notified', notify: 2 });
    expect(res.status).toBe(200);
    expect(parts.notify.requests().map((r) => r.actorUserId)).toEqual([TEST_USER.qas.id, TEST_USER.qas.id]);
    expect(parts.notify.calls).toHaveLength(1);

    parts.fixture.job.setMode('notify');
    await server.runner.run('fixture.tick', { kind: 'manual' });
    const jobCall = parts.notify.calls.find((c) => c.jobName === 'fixture.tick');
    expect(jobCall.requests.map((r) => r.actorUserId)).toEqual([null]);
  });
});

describe('the interval backup after a commit', () => {
  // @spec DATA-BACKUP-003
  it.each([
    ['with jobs off', false],
    ['with jobs on', true],
  ])('writes an interval backup when a commit finds the newest backup older than the interval, %s', async (_label, jobsEnabled) => {
    const server = await startTestServer({ config: { backupIntervalMin: 10, jobsEnabled } });
    const intervalBackups = async () => (await listBackups(server.dir)).filter((b) => b.kind === 'interval');

    // Inside the interval: the commit takes no backup.
    server.clock.advance(5 * 60_000);
    expect((await server.api.create('widgets', { code: 'IBK1', name: 'Inside the interval' })).status).toBe(201);
    await sleep(50);
    expect(await intervalBackups()).toEqual([]);

    // Past the interval: the commit takes one, without any job run.
    server.clock.advance(6 * 60_000);
    const created = await server.api.create('widgets', { code: 'IBK2', name: 'Past the interval' });
    expect(created.status).toBe(201);
    const [backup] = await waitUntil(async () => {
      const found = await intervalBackups();
      return found.length > 0 ? found : null;
    }, { label: 'the interval backup' });
    expect(backup.stampIso).toBe('2026-10-05T14:11:00.000Z');
    const copy = JSON.parse(await readFile(join(server.backupsDir, backup.name), 'utf8'));
    expect(copy.storeRev).toBe(created.body.meta.storeRev);
    expect(copy.widgets.map((w) => w.code)).toEqual(['IBK1', 'IBK2']);
    expect(server.runner.status('store.backup').lastOutcome === 'changed').toBe(false);

    // The next commit inside the new interval takes none.
    server.clock.advance(60_000);
    expect((await server.api.create('widgets', { code: 'IBK3', name: 'Inside again' })).status).toBe(201);
    await sleep(50);
    expect(await intervalBackups()).toHaveLength(1);
  });
});
