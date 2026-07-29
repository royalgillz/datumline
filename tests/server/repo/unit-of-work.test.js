// Unit of work tests (sub-slice 2a, data-platform design: Record envelope,
// Repository interface, Writer queue and commit, Transaction participants,
// Soft delete and restore, Background Job Runner > Writes and System actor).
// Built on buildRepoOnly (memory store, manual clock, seeded ULID randomness)
// with the fixture component, the stub NOTIF notify hook and, where IAM calls
// are observed, the stub IAM.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - store.load() on the memory store resolves to the committed document.
//   - repo.onCommit(listener) receives { changes: [{ collection, id, version, op }] }
//     (changeRefsOf below is the one reader of that shape).
//   - IntegrityViolation carries code, status and details like AppError
//     (expectIntegrityViolation below).
//   - the notify hook is called as notifyHook(tx, requests) and awaited.
//   - validateRequest may be sync or async; it is awaited.
// Test data only: no record holds PHI.

import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { validateRequest } from '../../../server/http/validate.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { createMemoryStore } from '../../../server/repo/memory-store.js';
import { createRepository, IntegrityViolation, StoreWriteFailed } from '../../../server/repo/repository.js';
import { createUlid } from '../../../server/repo/ulid.js';
import { createWriterQueue } from '../../../server/repo/writer-queue.js';

import {
  buildStubActor,
  createFakeParticipant,
  createFixtureComponent,
  createStubIam,
  createStubNotify,
} from '../../helpers/server/fixture-component.js';
import {
  buildDocument,
  buildWidget,
  nextTestId,
  resetBuilderIds,
  TEST_PROGRAM_CODE,
  TEST_USER,
} from '../../helpers/server/record-builders.js';
import { isUlid, seededUlidRandom } from '../../helpers/server/seeded-random.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO, START_MS } from '../../helpers/server/timings.js';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const QAS = TEST_USER.qas;
const QA_LEAD = TEST_USER.qaLead;
const JOB_ACTOR = Object.freeze({ system: true, jobName: 'fixture.tick' });
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const ENVELOPE_KEYS = ['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId'];

// ---------------------------------------------------------------------------
// Local helpers

function userOpts(overrides = {}) {
  return { actor: buildStubActor(QAS), source: 'user', requestId: 'req-uow-1', ...overrides };
}

function jobOpts(overrides = {}) {
  return { actor: JOB_ACTOR, source: 'job', ...overrides };
}

function systemOpts() {
  return { actor: { system: true, jobName: null }, source: 'system' };
}

function isoAt(offsetMs) {
  return new Date(START_MS + offsetMs).toISOString();
}

function rejectionOf(promise) {
  return Promise.resolve(promise).then(
    () => null,
    (error) => error,
  );
}

async function expectIntegrityViolation(promise, expected = {}) {
  const error = await rejectionOf(promise);
  expect(error, 'the commit should be rejected').toBeInstanceOf(IntegrityViolation);
  expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
  const details = {};
  for (const key of ['invariant', 'collection', 'id']) if (expected[key] !== undefined) details[key] = expected[key];
  expect(error.details).toMatchObject(details);
  return error;
}

function changeRefsOf(commit) {
  return commit.changes;
}

function docWith(widgets = [], extra = {}) {
  return buildDocument({ widgets, ...extra }, { evaluations: true });
}

async function committedDocument(store) {
  return store.load();
}

let codeSeq = 0;

function widgetContent(id, overrides = {}) {
  codeSeq += 1;
  return {
    id,
    deleted: null,
    code: `U${String(codeSeq).padStart(3, '0')}`,
    name: `Unit widget ${codeSeq}`,
    status: 'draft',
    programCode: TEST_PROGRAM_CODE,
    parentWidgetId: null,
    tags: [],
    notes: [],
    stages: [],
    ...overrides,
  };
}

async function insertWidget(tx, overrides = {}, options = undefined) {
  const id = await tx.allocateId('WID');
  await tx.insert('widgets', widgetContent(id, overrides), options);
  return id;
}

async function editable(tx, collection, id) {
  return structuredClone(await tx.get(collection, id));
}

function withWrite(inner, write) {
  return new Proxy(inner, {
    get(target, prop) {
      if (prop === 'write') return write;
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * A repository on a memory store whose writes are logged into `order` (as
 * "store.write") and can be made to fail.
 */
async function buildRepoWithLoggedWrites({ document, order = [] } = {}) {
  const fixture = createFixtureComponent({ evaluationsStub: true });
  const notify = createStubNotify();
  const registry = createRegistry();
  for (const component of [dataComponent, fixture]) component.register(registry);
  const inner = createMemoryStore(document ?? docWith());
  const control = { failNext: 0, writes: 0 };
  const store = withWrite(inner, async (doc) => {
    order.push('store.write');
    control.writes += 1;
    if (control.failNext > 0) {
      control.failNext -= 1;
      throw Object.assign(new Error('Simulated disk failure.'), { code: 'ENOSPC' });
    }
    return inner.write(doc);
  });
  const clock = createManualClock(START_ISO);
  const repo = await createRepository({
    store,
    registry,
    clock,
    ulid: createUlid({ random: seededUlidRandom(1) }),
    writer: createWriterQueue({ waitLimitMs: 5000 }),
    notifyHook: notify.notify,
    logger: createLogger({ sink: () => {} }),
  });
  // Only writes made by the test's own transactions are of interest.
  order.length = 0;
  control.writes = 0;
  return { repo, registry, clock, inner, store, notify, control, order };
}

function orderedParticipant(name, order, { failValidate = false } = {}) {
  return {
    invariant: `${name}_out_of_step`,
    async validate() {
      order.push(`${name}.validate`);
      if (failValidate) throw new Error(`${name} rejected the change.`);
    },
    async write() {
      order.push(`${name}.write`);
    },
    async rollback() {
      order.push(`${name}.rollback`);
    },
  };
}

function notificationRequest(n, actorUserId, entityId) {
  return {
    kind: 'notify',
    type: 'fixture_widget_updated',
    entity: { entityType: 'widget', entityId },
    programCode: TEST_PROGRAM_CODE,
    occurrenceRef: `occurrence-${n}`,
    actorUserId,
    causedByUserId: null,
    context: {},
  };
}

function evaluationRecord(overrides = {}) {
  return {
    id: 'EV-1001',
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: QAS.id,
    updatedAtIso: START_ISO,
    updatedByUserId: QAS.id,
    status: 'draft',
    programCode: TEST_PROGRAM_CODE,
    ...overrides,
  };
}

beforeEach(() => {
  resetBuilderIds();
});

// ---------------------------------------------------------------------------

describe('envelope stamping on insert', () => {
  // @spec DATA-ENV-001, DATA-ENV-003, DATA-ENV-006, DATA-ENV-007, DATA-ENV-008, DATA-ENV-009, DATA-WRITE-008
  it('stamps id, version 1, commit time and the acting user on an inserted record', async () => {
    const { repo, clock } = await buildRepoOnly();
    clock.advance(90_000);
    let id = null;
    let content = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('WID');
      content = widgetContent(id);
      await tx.insert('widgets', content);
    }, userOpts());

    expect(await repo.get('widgets', id)).toEqual({
      ...content,
      id,
      version: 1,
      createdAtIso: isoAt(90_000),
      createdByUserId: QAS.id,
      updatedAtIso: isoAt(90_000),
      updatedByUserId: QAS.id,
    });
  });

  // @spec DATA-ENV-003, DATA-ENV-007
  it('ignores envelope values a handler supplies on insert', async () => {
    const { repo } = await buildRepoOnly();
    let id = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('GAD');
      await tx.insert('gadgets', {
        id,
        name: 'Forged envelope',
        widgetId: null,
        version: 7,
        createdAtIso: '2020-01-01T00:00:00.000Z',
        createdByUserId: TEST_USER.outsider.id,
        updatedAtIso: '2020-01-01T00:00:00.000Z',
        updatedByUserId: TEST_USER.outsider.id,
      });
    }, userOpts());
    expect(await repo.get('gadgets', id)).toMatchObject({
      version: 1,
      createdAtIso: START_ISO,
      createdByUserId: QAS.id,
      updatedAtIso: START_ISO,
      updatedByUserId: QAS.id,
    });
  });

  // @spec DATA-ENV-006, DATA-ENV-008
  it('stores createdAtIso and updatedAtIso as ISO 8601 UTC strings ending in Z', async () => {
    const { repo } = await buildRepoOnly({ clock: createManualClock('2026-11-01T06:30:15.250Z') });
    let id = null;
    await repo.transact(async (tx) => {
      id = await insertWidget(tx);
    }, userOpts());
    const record = await repo.get('widgets', id);
    expect(record.createdAtIso).toBe('2026-11-01T06:30:15.250Z');
    expect(record.createdAtIso).toMatch(ISO_Z);
    expect(record.updatedAtIso).toMatch(ISO_Z);
  });

  // @spec DATA-ENV-007, DATA-ENV-009
  it('stamps null createdByUserId and updatedByUserId when a job or the system inserts', async () => {
    const { repo } = await buildRepoOnly();
    let jobId = null;
    let systemId = null;
    await repo.transact(async (tx) => {
      jobId = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: jobId, name: 'Job gadget', widgetId: null });
    }, jobOpts());
    await repo.transact(async (tx) => {
      systemId = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: systemId, name: 'System gadget', widgetId: null });
    }, systemOpts());
    expect(await repo.get('gadgets', jobId)).toMatchObject({ createdByUserId: null, updatedByUserId: null, version: 1 });
    expect(await repo.get('gadgets', systemId)).toMatchObject({ createdByUserId: null, updatedByUserId: null, version: 1 });
  });

  // @spec DATA-ENV-001, DATA-ENV-015
  it('stores a record of a collection that is not soft-deletable without a deleted field', async () => {
    const { repo } = await buildRepoOnly();
    let id = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id, name: 'Plain gadget', widgetId: null });
    }, userOpts());
    const gadget = await repo.get('gadgets', id);
    expect(Object.keys(gadget).sort()).toEqual([...ENVELOPE_KEYS, 'name', 'widgetId'].sort());
    expect('deleted' in gadget).toBe(false);
  });

  // @spec DATA-ENV-015
  it('rejects a deleted field on a record of a collection that is not soft-deletable', async () => {
    const { repo } = await buildRepoOnly();
    let id = null;
    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        id = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id, name: 'Deletable gadget', widgetId: null, deleted: null });
      }, userOpts()),
      { collection: 'gadgets' },
    );
    expect(await repo.get('gadgets', id)).toBeNull();
  });
});

describe('envelope stamping on change', () => {
  // @spec DATA-ENV-004, DATA-ENV-008, DATA-ENV-009, DATA-WRITE-008
  it('increments version by 1 and stamps the commit time and the changing user', async () => {
    const w = buildWidget({ createdByUserId: QAS.id, updatedByUserId: QAS.id });
    const { repo, clock } = await buildRepoOnly({ document: docWith([w]) });
    clock.advance(60_000);
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.name = 'Changed by the QA Lead';
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
    }, userOpts({ actor: buildStubActor(QA_LEAD) }));

    expect(await repo.get('widgets', w.id)).toEqual({
      ...w,
      name: 'Changed by the QA Lead',
      version: 2,
      createdAtIso: START_ISO,
      createdByUserId: QAS.id,
      updatedAtIso: isoAt(60_000),
      updatedByUserId: QA_LEAD.id,
    });
  });

  // @spec DATA-ENV-004, DATA-WRITE-008, DATA-STORE-003
  it('increments version once per touched record and storeRev once per commit, however many updates ran', async () => {
    const a = buildWidget();
    const b = buildWidget({ version: 5 });
    const { repo, store } = await buildRepoOnly({ document: docWith([a, b]) });
    const revBefore = await repo.storeRev();
    await repo.transact(async (tx) => {
      for (const tag of ['one', 'two', 'three']) {
        const next = await editable(tx, 'widgets', a.id);
        next.tags = [...next.tags, tag];
        await tx.update('widgets', a.id, next);
      }
      const nb = await editable(tx, 'widgets', b.id);
      nb.name = 'Second record';
      await tx.update('widgets', b.id, nb, { baseVersion: 5 });
      await tx.appendAudit({ action: 'widget.updated', entityType: 'widget', entityId: a.id, programCode: TEST_PROGRAM_CODE, details: {} });
    }, userOpts());

    expect(await repo.get('widgets', a.id)).toMatchObject({ tags: ['one', 'two', 'three'], version: 2 });
    expect(await repo.get('widgets', b.id)).toMatchObject({ name: 'Second record', version: 6 });
    expect(await repo.storeRev()).toBe(revBefore + 1);
    expect((await committedDocument(store)).storeRev).toBe(revBefore + 1);
  });

  // @spec DATA-STORE-003
  it('increments storeRev exactly once for each committed transaction', async () => {
    const { repo, store } = await buildRepoOnly();
    const revBefore = await repo.storeRev();
    for (let i = 0; i < 3; i += 1) {
      await repo.transact(async (tx) => {
        await insertWidget(tx);
        await insertWidget(tx);
      }, userOpts());
    }
    expect(await repo.storeRev()).toBe(revBefore + 3);
    expect((await committedDocument(store)).storeRev).toBe(revBefore + 3);
  });

  // @spec DATA-ENV-005
  it('never resets or decrements version, whatever version the handler puts in nextRecord', async () => {
    const w = buildWidget({ version: 5 });
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.name = 'Reset attempt';
      next.version = 1;
      await tx.update('widgets', w.id, next, { baseVersion: 5 });
    }, userOpts());
    expect((await repo.get('widgets', w.id)).version).toBe(6);

    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.name = 'Jump attempt';
      next.version = 99;
      await tx.update('widgets', w.id, next, { baseVersion: 6 });
    }, userOpts());
    expect((await repo.get('widgets', w.id)).version).toBe(7);
  });

  // @spec DATA-ENV-005, DATA-ENV-011, DATA-STORE-011, DATA-STORE-012
  it('keeps counting version across soft delete and restore', async () => {
    const w = buildWidget();
    const { repo, registry } = await buildRepoOnly({ document: docWith([w]) });
    const actor = buildStubActor(QAS);
    const softDelete = registry.actionFor('widgets', 'softDelete');
    const restore = registry.actionFor('widgets', 'restore');

    await repo.transact((tx) => softDelete.handler(tx, { input: { baseVersion: 1, reason: 'Entered twice' }, targetId: w.id, actor }), userOpts());
    expect(await repo.get('widgets', w.id)).toMatchObject({ version: 2, deleted: { atIso: START_ISO, byUserId: QAS.id, reason: 'Entered twice' } });

    await repo.transact((tx) => restore.handler(tx, { input: { baseVersion: 2 }, targetId: w.id, actor }), userOpts());
    expect(await repo.get('widgets', w.id)).toMatchObject({ version: 3, deleted: null });
  });

  // @spec DATA-ENV-010
  it('never changes a record id after insert', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    const otherId = nextTestId('WID');
    await rejectionOf(
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.id = otherId;
        next.name = 'Renamed with a new id';
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      }, userOpts()),
    );
    const stored = await repo.get('widgets', w.id);
    expect(stored).not.toBeNull();
    expect(stored.id).toBe(w.id);
    expect(await repo.get('widgets', otherId)).toBeNull();
    expect(await repo.list('widgets', { includeDeleted: true })).toHaveLength(1);
  });

  // @spec DATA-ENV-006, DATA-ENV-007
  it('keeps createdAtIso and createdByUserId from the insert when a later change supplies others', async () => {
    const w = buildWidget({ createdByUserId: QAS.id, updatedByUserId: QAS.id });
    const { repo, clock } = await buildRepoOnly({ document: docWith([w]) });
    clock.advance(1000);
    await rejectionOf(
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.name = 'Forged creation';
        next.createdAtIso = '2020-01-01T00:00:00.000Z';
        next.createdByUserId = TEST_USER.outsider.id;
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      }, userOpts()),
    );
    expect(await repo.get('widgets', w.id)).toMatchObject({ createdAtIso: START_ISO, createdByUserId: QAS.id });
  });

  // @spec DATA-ENV-009
  it('stamps a null updatedByUserId when a job changes a user-created record, keeping createdByUserId', async () => {
    const w = buildWidget({ createdByUserId: QAS.id, updatedByUserId: QAS.id });
    const { repo, clock } = await buildRepoOnly({ document: docWith([w]) });
    clock.advance(5000);
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.tags = ['tick-1'];
      await tx.update('widgets', w.id, next, {});
    }, jobOpts());
    expect(await repo.get('widgets', w.id)).toMatchObject({
      version: 2,
      createdByUserId: QAS.id,
      updatedByUserId: null,
      updatedAtIso: isoAt(5000),
    });
  });
});

describe('request bodies carrying envelope fields', () => {
  const envelopeValues = () => ({
    id: nextTestId('WID'),
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: QAS.id,
    updatedAtIso: START_ISO,
    updatedByUserId: QAS.id,
    deleted: null,
  });

  function fixtureRegistry() {
    const registry = createRegistry();
    for (const component of [dataComponent, createFixtureComponent({ evaluationsStub: true })]) component.register(registry);
    return registry;
  }

  // @spec DATA-ENV-002
  it('a create body that supplies any envelope field fails validation at that field path', async () => {
    const schema = fixtureRegistry().actionFor('widgets', 'create').schema;
    const clean = await validateRequest(schema, { body: { code: 'W900', name: 'Widget nine hundred' }, query: {}, headers: {} });
    expect(clean.ok).toBe(true);
    for (const [field, value] of Object.entries(envelopeValues())) {
      const result = await validateRequest(schema, {
        body: { code: 'W900', name: 'Widget nine hundred', [field]: value },
        query: {},
        headers: {},
      });
      expect(result.ok, `${field} must be rejected`).toBe(false);
      expect(Object.keys(result.fields), `${field} must be a failing path`).toContain(field);
    }
  });

  // @spec DATA-ENV-002
  it('an action body that supplies any envelope field fails validation at that field path', async () => {
    const schema = fixtureRegistry().actionFor('widgets', 'update').schema;
    const clean = await validateRequest(schema, { body: { baseVersion: 1, name: 'Renamed' }, query: {}, headers: {} });
    expect(clean.ok).toBe(true);
    for (const [field, value] of Object.entries(envelopeValues())) {
      const result = await validateRequest(schema, { body: { baseVersion: 1, name: 'Renamed', [field]: value }, query: {}, headers: {} });
      expect(result.ok, `${field} must be rejected`).toBe(false);
      expect(Object.keys(result.fields), `${field} must be a failing path`).toContain(field);
    }
  });
});

describe('soft delete and restore', () => {
  // @spec DATA-STORE-011, DATA-ENV-011
  it('a soft delete sets deleted in place, bumps version, writes an audit event and emits an updated change ref', async () => {
    const w = buildWidget();
    const { repo, registry, store, clock } = await buildRepoOnly({ document: docWith([w]) });
    const commits = [];
    repo.onCommit((commit) => commits.push(commit));
    clock.advance(30_000);

    await repo.transact(
      (tx) => registry.actionFor('widgets', 'softDelete').handler(tx, { input: { baseVersion: 1, reason: 'Entered twice' }, targetId: w.id, actor: buildStubActor(QAS) }),
      userOpts(),
    );

    expect(await repo.get('widgets', w.id)).toEqual({
      ...w,
      version: 2,
      deleted: { atIso: isoAt(30_000), byUserId: QAS.id, reason: 'Entered twice' },
      updatedAtIso: isoAt(30_000),
      updatedByUserId: QAS.id,
    });
    const doc = await committedDocument(store);
    expect(doc.widgets).toHaveLength(1);
    expect(doc.auditEvents.filter((e) => e.action === 'widget.deleted' && e.entityId === w.id)).toHaveLength(1);
    expect(commits).toHaveLength(1);
    expect(changeRefsOf(commits[0])).toContainEqual(expect.objectContaining({ collection: 'widgets', id: w.id, version: 2, op: 'updated' }));
  });

  // @spec DATA-STORE-012, DATA-ENV-011
  it('a restore sets deleted back to null in place, bumps version, writes an audit event and emits an updated change ref', async () => {
    const w = buildWidget({ version: 2, deleted: { atIso: START_ISO, byUserId: QAS.id, reason: 'Entered twice' } });
    const { repo, registry, store } = await buildRepoOnly({ document: docWith([w]) });
    const commits = [];
    repo.onCommit((commit) => commits.push(commit));

    await repo.transact(
      (tx) => registry.actionFor('widgets', 'restore').handler(tx, { input: { baseVersion: 2 }, targetId: w.id, actor: buildStubActor(QAS) }),
      userOpts(),
    );

    expect(await repo.get('widgets', w.id)).toMatchObject({ id: w.id, version: 3, deleted: null, updatedByUserId: QAS.id });
    const doc = await committedDocument(store);
    expect(doc.widgets).toHaveLength(1);
    expect(doc.auditEvents.filter((e) => e.action === 'widget.restored' && e.entityId === w.id)).toHaveLength(1);
    expect(changeRefsOf(commits[0])).toContainEqual(expect.objectContaining({ collection: 'widgets', id: w.id, version: 3, op: 'updated' }));
  });

  // @spec DATA-ENV-011
  it('rejects a deleted value that is not { atIso, byUserId, reason } or null', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.deleted = { atIso: START_ISO, byUserId: QAS.id };
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      }, userOpts()),
      { collection: 'widgets', id: w.id },
    );
    expect(await repo.get('widgets', w.id)).toEqual(w);
  });

  // @spec DATA-STORE-013
  it('keeps a soft-deleted record in its collection with its id reserved and references to it resolving', async () => {
    const deleted = buildWidget({ version: 2, deleted: { atIso: START_ISO, byUserId: QAS.id, reason: 'Retired' } });
    const { repo } = await buildRepoOnly({ document: docWith([deleted]) });

    expect(await repo.get('widgets', deleted.id)).toEqual(deleted);
    expect((await repo.list('widgets', { includeDeleted: true })).map((r) => r.id)).toEqual([deleted.id]);

    let gadgetId = null;
    await repo.transact(async (tx) => {
      gadgetId = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: gadgetId, name: 'Points at a deleted widget', widgetId: deleted.id });
    }, userOpts());
    expect(await repo.get('gadgets', gadgetId)).toMatchObject({ widgetId: deleted.id, version: 1 });

    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        await tx.insert('widgets', widgetContent(deleted.id));
      }, userOpts()),
      { collection: 'widgets' },
    );
    expect(await repo.get('widgets', deleted.id)).toEqual(deleted);
  });

  // @spec DATA-STORE-006
  it('offers no way to physically remove a record from a keyed collection', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    const removalNames = ['delete', 'remove', 'destroy', 'purge', 'deleteRecord', 'removeRecord'];
    let txRemovals = null;
    await repo.transact(async (tx) => {
      txRemovals = removalNames.filter((name) => typeof tx[name] === 'function');
    }, userOpts());
    expect(txRemovals).toEqual([]);
    expect(removalNames.filter((name) => typeof repo[name] === 'function')).toEqual([]);
  });
});

describe('embedded elements', () => {
  // @spec DATA-ENV-012, DATA-ENV-013
  it('gives an embedded element a formatted id and no version, and covers its change with the parent version', async () => {
    const w = buildWidget();
    const { repo, registry, clock } = await buildRepoOnly({ document: docWith([w]) });
    clock.advance(2000);
    await repo.transact(
      (tx) => registry.actionFor('widgets', 'addNote').handler(tx, { input: { baseVersion: 1, text: 'Checked the call notes.' }, targetId: w.id, actor: buildStubActor(QAS) }),
      userOpts(),
    );
    const after = await repo.get('widgets', w.id);
    expect(after.version).toBe(2);
    expect(after.updatedAtIso).toBe(isoAt(2000));
    expect(after.notes).toHaveLength(1);
    const [note] = after.notes;
    expect(note.id).toMatch(/^WNT-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(isUlid(note.id.slice(4))).toBe(true);
    expect(note).not.toHaveProperty('version');
    expect(note).toEqual({ id: note.id, text: 'Checked the call notes.', atIso: isoAt(2000), byUserId: QAS.id });
  });

  // @spec DATA-ENV-012
  it('rejects an embedded element that carries a version field', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.notes.push({ id: await tx.allocateId('WNT'), text: 'Versioned note', atIso: START_ISO, byUserId: null, version: 1 });
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      }, userOpts()),
      { collection: 'widgets', id: w.id },
    );
    expect((await repo.get('widgets', w.id)).notes).toEqual([]);
  });
});

describe('systemEffect writes', () => {
  // @spec DATA-REPO-016, DATA-ENV-007, DATA-ENV-009
  it('stamps a null actor on a systemEffect insert in a user transaction and keeps the transaction source', async () => {
    const { repo, store } = await buildRepoOnly();
    const ids = {};
    let sourceAfter = null;
    await repo.transact(async (tx) => {
      ids.userGadget = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: ids.userGadget, name: 'By the user', widgetId: null });
      ids.effectGadget = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: ids.effectGadget, name: 'By a system effect', widgetId: null }, { systemEffect: true });
      sourceAfter = tx.source;
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: ids.userGadget, programCode: null, details: {} });
    }, userOpts());

    expect(sourceAfter).toBe('user');
    expect(await repo.get('gadgets', ids.userGadget)).toMatchObject({ createdByUserId: QAS.id, updatedByUserId: QAS.id });
    expect(await repo.get('gadgets', ids.effectGadget)).toMatchObject({ createdByUserId: null, updatedByUserId: null });
    const doc = await committedDocument(store);
    expect(doc.auditEvents.every((e) => e.source === 'user')).toBe(true);
  });

  // @spec DATA-REPO-016, DATA-ENV-009
  it('stamps a null updatedByUserId on a systemEffect update and keeps createdByUserId', async () => {
    const w = buildWidget({ createdByUserId: QA_LEAD.id, updatedByUserId: QA_LEAD.id });
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.tags = ['inline-effect'];
      await tx.update('widgets', w.id, next, { systemEffect: true });
    }, userOpts());
    expect(await repo.get('widgets', w.id)).toMatchObject({ version: 2, createdByUserId: QA_LEAD.id, updatedByUserId: null });
  });

  // @spec DATA-REPO-016
  it('keeps source seed for a systemEffect write in a seed transaction', async () => {
    const { repo, store } = await buildRepoOnly();
    let id = null;
    let source = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id, name: 'Seed effect', widgetId: null }, { systemEffect: true });
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} }, { systemEffect: true });
      source = tx.source;
    }, userOpts({ source: 'seed', requestId: 'seed-1-3' }));
    expect(source).toBe('seed');
    expect(await repo.get('gadgets', id)).toMatchObject({ createdByUserId: null, updatedByUserId: null });
    const doc = await committedDocument(store);
    expect(doc.auditEvents.map((e) => e.source)).toEqual(['seed']);
  });
});

describe('a transaction that changes nothing', () => {
  // @spec DATA-WRITE-021
  it('commits nothing: no store write, no storeRev bump, no published change', async () => {
    const w = buildWidget();
    const { repo, control } = await buildRepoWithLoggedWrites({ document: docWith([w]) });
    const commits = [];
    repo.onCommit((commit) => commits.push(commit));
    const revBefore = await repo.storeRev();
    const writesBefore = control.writes;

    const outcome = await rejectionOf(
      repo.transact(async (tx) => {
        await tx.get('widgets', w.id);
        await tx.list('widgets', {});
      }, userOpts()),
    );
    expect(outcome).toBeNull();
    expect(control.writes).toBe(writesBefore);
    expect(await repo.storeRev()).toBe(revBefore);
    expect(commits).toEqual([]);
  });

  // @spec DATA-WRITE-021, DATA-ID-004
  it('discards an evaluation number allocated by a transaction that changed no record', async () => {
    const { repo, control } = await buildRepoWithLoggedWrites();
    const writesBefore = control.writes;
    await repo.transact(async (tx) => {
      await tx.allocateId('evaluation');
    }, userOpts());
    expect(control.writes).toBe(writesBefore);
    let id = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('evaluation');
      await tx.insert('evaluations', { id, status: 'draft', programCode: TEST_PROGRAM_CODE });
    }, userOpts());
    expect(id).toBe('EV-1001');
  });
});

describe('notification requests', () => {
  // @spec DATA-REPO-012
  it('passes every queued request to notify exactly once, after the producer changes and before stamping', async () => {
    const w = buildWidget();
    const seen = [];
    let notifyGadgetId = null;
    const notifyHook = async (tx, requests) => {
      const current = await tx.get('widgets', w.id);
      seen.push({
        occurrenceRefs: requests.map((r) => r.occurrenceRef),
        tags: [...current.tags],
        version: current.version,
        updatedAtIso: current.updatedAtIso,
      });
      notifyGadgetId = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: notifyGadgetId, name: 'Inserted by notify', widgetId: null });
    };
    const { repo, clock } = await buildRepoOnly({ document: docWith([w]), notifyHook });
    clock.advance(60_000);

    await repo.transact(async (tx) => {
      tx.requestNotifications([notificationRequest(1, QAS.id, w.id)]);
      tx.requestNotifications([notificationRequest(2, QAS.id, w.id), notificationRequest(3, QAS.id, w.id)]);
      const next = await editable(tx, 'widgets', w.id);
      next.tags = ['changed-after-queueing'];
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
    }, userOpts());

    expect(seen).toEqual([
      {
        occurrenceRefs: ['occurrence-1', 'occurrence-2', 'occurrence-3'],
        tags: ['changed-after-queueing'],
        version: 1,
        updatedAtIso: START_ISO,
      },
    ]);
    expect(await repo.get('widgets', w.id)).toMatchObject({ version: 2, updatedAtIso: isoAt(60_000) });
    expect(await repo.get('gadgets', notifyGadgetId)).toMatchObject({ version: 1, createdAtIso: isoAt(60_000), updatedAtIso: isoAt(60_000) });
  });

  // @spec DATA-REPO-013
  it('holds queued requests until commit and never delivers those of an aborted transaction', async () => {
    const w = buildWidget();
    const notify = createStubNotify();
    const { repo } = await buildRepoOnly({ document: docWith([w]), notifyHook: notify.notify });

    let callsWhileQueued = null;
    await repo.transact(async (tx) => {
      tx.requestNotifications([notificationRequest(1, QAS.id, w.id)]);
      callsWhileQueued = notify.calls.length;
      const next = await editable(tx, 'widgets', w.id);
      next.tags = ['queued'];
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
    }, userOpts());
    expect(callsWhileQueued).toBe(0);
    expect(notify.calls).toHaveLength(1);

    notify.reset();
    await rejectionOf(
      repo.transact(async (tx) => {
        tx.requestNotifications([notificationRequest(2, QAS.id, w.id)]);
        throw new Error('Simulated handler failure.');
      }, userOpts()),
    );
    expect(notify.calls).toEqual([]);
  });

  // @spec DATA-REPO-013
  it('no service, route or component module calls NOTIF notify directly', async () => {
    const serverDir = join(PROJECT_ROOT, 'server');
    const entries = await readdir(serverDir, { recursive: true, withFileTypes: true });
    // NOTIF's own modules provide notify; the data component wires it as the
    // unit of work's notify hook (the one caller, once per transaction).
    const allowed = new Set(['services/notifications.js', 'routes/notifications.js', 'components/notif.js', 'components/data.js']);
    const files = entries
      .filter((e) => e.isFile() && e.name.endsWith('.js'))
      .map((e) => relative(serverDir, join(e.parentPath ?? e.path, e.name)).split(sep).join('/'))
      .filter((rel) => /^(services|routes|components)\//.test(rel) && !allowed.has(rel));
    expect(files).toEqual(expect.arrayContaining(['components/index.js', 'services/action-entry.js']));
    const offenders = [];
    for (const rel of files) {
      const text = await readFile(join(serverDir, rel), 'utf8');
      if (/['"]notif\.notify['"]/.test(text) || /import\s*\{[^}]*\bnotify\b[^}]*\}\s*from\s*['"][^'"]*notifications\.js['"]/.test(text)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  // @spec DATA-REPO-017
  it('passes each request actorUserId to notify unchanged, from the session or null', async () => {
    const w = buildWidget();
    const notify = createStubNotify();
    const { repo } = await buildRepoOnly({ document: docWith([w]), notifyHook: notify.notify });

    await repo.transact(async (tx) => {
      tx.requestNotifications([
        notificationRequest(1, QAS.id, w.id),
        notificationRequest(2, null, w.id),
        notificationRequest(3, QA_LEAD.id, w.id),
      ]);
      const next = await editable(tx, 'widgets', w.id);
      next.tags = ['human-action'];
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
    }, userOpts());

    await repo.transact(async (tx) => {
      tx.requestNotifications([notificationRequest(4, null, w.id)]);
      const next = await editable(tx, 'widgets', w.id);
      next.tags = ['job-effect'];
      await tx.update('widgets', w.id, next, {});
    }, jobOpts());

    expect(notify.calls).toHaveLength(2);
    expect(notify.calls[0].requests.map((r) => r.actorUserId)).toEqual([QAS.id, null, QA_LEAD.id]);
    expect(notify.calls[0].requests).toEqual([
      notificationRequest(1, QAS.id, w.id),
      notificationRequest(2, null, w.id),
      notificationRequest(3, QA_LEAD.id, w.id),
    ]);
    expect(notify.calls[1]).toMatchObject({ jobName: 'fixture.tick', source: 'job' });
    expect(notify.calls[1].requests.map((r) => r.actorUserId)).toEqual([null]);
  });
});

describe('transaction participants', () => {
  // @spec DATA-WRITE-023
  it('lets a store outside the document join a transaction through tx.addParticipant', async () => {
    const fake = createFakeParticipant();
    const { repo, store } = await buildRepoOnly();
    await repo.transact(async (tx) => {
      tx.addParticipant(fake.participantFor('new-fixture-secret'));
      await tx.appendAudit({ action: 'fixture_secret.changed', entityType: 'fixture_secret', entityId: null, programCode: null, details: {} });
    }, userOpts());
    expect(fake.state.value).toBe('new-fixture-secret');
    expect(fake.log.map((e) => e.op)).toEqual(['validate', 'write']);
    expect((await committedDocument(store)).auditEvents.map((e) => e.action)).toEqual(['fixture_secret.changed']);
  });

  // @spec DATA-WRITE-023, DATA-WRITE-021
  it('runs a participant even when the transaction changed no record in the document', async () => {
    const fake = createFakeParticipant();
    const { repo } = await buildRepoOnly();
    await repo.transact(async (tx) => {
      tx.addParticipant(fake.participantFor('participant-only'));
    }, userOpts());
    expect(fake.log.map((e) => e.op)).toEqual(['validate', 'write']);
    expect(fake.state.value).toBe('participant-only');
  });

  // @spec DATA-WRITE-024
  it('runs every participant validate, then every participant write, then the store file write', async () => {
    const order = [];
    const { repo } = await buildRepoWithLoggedWrites({ order });
    await repo.transact(async (tx) => {
      tx.addParticipant(orderedParticipant('first', order));
      tx.addParticipant(orderedParticipant('second', order));
      await insertWidget(tx);
    }, userOpts());
    expect(order).toEqual(['first.validate', 'second.validate', 'first.write', 'second.write', 'store.write']);
  });

  // @spec DATA-WRITE-024
  it('runs commit validation before any participant validate', async () => {
    const order = [];
    const { repo } = await buildRepoWithLoggedWrites({ order });
    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        tx.addParticipant(orderedParticipant('first', order));
        const id = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id, name: 42, widgetId: null });
      }, userOpts()),
      { collection: 'gadgets' },
    );
    expect(order).toEqual([]);
  });

  // @spec DATA-WRITE-025
  it('aborts before any participant or store write when a participant validate fails, committing nothing', async () => {
    const order = [];
    const { repo, control } = await buildRepoWithLoggedWrites({ order });
    const revBefore = await repo.storeRev();
    const writesBefore = control.writes;
    let widgetId = null;
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        tx.addParticipant(orderedParticipant('first', order));
        tx.addParticipant(orderedParticipant('second', order, { failValidate: true }));
        widgetId = await insertWidget(tx);
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(Error);
    expect(order).toEqual(['first.validate', 'second.validate']);
    expect(control.writes).toBe(writesBefore);
    expect(await repo.storeRev()).toBe(revBefore);
    expect(await repo.get('widgets', widgetId)).toBeNull();
  });

  // @spec DATA-WRITE-025
  it('leaves the participant store untouched when its own validate fails', async () => {
    const fake = createFakeParticipant({ failValidate: true });
    const { repo, store } = await buildRepoOnly();
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        tx.addParticipant(fake.participantFor('never-written'));
        await tx.appendAudit({ action: 'fixture_secret.changed', entityType: 'fixture_secret', entityId: null, programCode: null, details: {} });
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(Error);
    expect(fake.log.map((e) => e.op)).toEqual(['validate']);
    expect(fake.state.value).toBeNull();
    expect((await committedDocument(store)).auditEvents).toEqual([]);
  });
});

describe('job actor writes', () => {
  // @spec DATA-JOB-037, DATA-JOB-009
  it('rejects a job-actor insert into evaluations with job_wrote_evaluation and commits nothing', async () => {
    const { repo, store } = await buildRepoOnly();
    const revBefore = await repo.storeRev();
    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        const id = await tx.allocateId('evaluation');
        await tx.insert('evaluations', { id, status: 'draft', programCode: TEST_PROGRAM_CODE });
      }, jobOpts()),
      { invariant: 'job_wrote_evaluation', collection: 'evaluations' },
    );
    expect(await repo.storeRev()).toBe(revBefore);
    expect(await repo.list('evaluations', {})).toEqual([]);
    expect((await committedDocument(store)).sequences.evaluation.lastNumber).toBe(1000);
  });

  // @spec DATA-JOB-037, DATA-JOB-009
  it('rejects a job-actor update of an evaluation, also when a seed transaction runs the job', async () => {
    const evaluation = evaluationRecord();
    const document = docWith([], { evaluations: [evaluation], sequences: { evaluation: { lastNumber: 1001 } } });
    const { repo } = await buildRepoOnly({ document });

    for (const opts of [jobOpts(), jobOpts({ source: 'seed', requestId: 'seed-1-40' })]) {
      await expectIntegrityViolation(
        repo.transact(async (tx) => {
          const next = await editable(tx, 'evaluations', evaluation.id);
          next.status = 'touched_by_job';
          await tx.update('evaluations', evaluation.id, next, {});
        }, opts),
        { invariant: 'job_wrote_evaluation', collection: 'evaluations', id: evaluation.id },
      );
    }
    expect(await repo.get('evaluations', evaluation.id)).toEqual(evaluation);
  });

  // @spec DATA-JOB-037
  it('lets a job read evaluations and a user write them', async () => {
    const evaluation = evaluationRecord();
    const document = docWith([], { evaluations: [evaluation], sequences: { evaluation: { lastNumber: 1001 } } });
    const { repo } = await buildRepoOnly({ document });
    let read = null;
    await repo.transact(async (tx) => {
      read = (await tx.list('evaluations', {})).map((e) => e.id);
    }, jobOpts());
    expect(read).toEqual([evaluation.id]);

    await repo.transact(async (tx) => {
      const next = await editable(tx, 'evaluations', evaluation.id);
      next.status = 'submitted';
      await tx.update('evaluations', evaluation.id, next, { baseVersion: 1 });
    }, userOpts());
    expect(await repo.get('evaluations', evaluation.id)).toMatchObject({ status: 'submitted', version: 2 });
  });

  describe('system effects and IAM', () => {
    async function buildWithStubIam(widgets) {
      const iam = createStubIam({
        canPerform: () => 'FORBIDDEN',
        scopeFilter: () => ({ programCodes: ['NOWHERE'] }),
        canSee: () => false,
      });
      const notify = createStubNotify();
      const fixture = createFixtureComponent({ evaluationsStub: true });
      const built = await buildRepoOnly({
        registryComponents: [dataComponent, iam.component, notify.component, fixture],
        document: docWith(widgets),
        notifyHook: notify.notify,
      });
      return { ...built, iam };
    }

    // @spec DATA-JOB-038
    it('runs commit validation on job writes and systemEffect writes', async () => {
      const w = buildWidget();
      const { repo, iam } = await buildWithStubIam([w]);
      const missingWidgetId = nextTestId('WID');

      await expectIntegrityViolation(
        repo.transact(async (tx) => {
          const id = await tx.allocateId('GAD');
          await tx.insert('gadgets', { id, name: 'Dangling from a job', widgetId: missingWidgetId });
        }, jobOpts()),
        { collection: 'gadgets' },
      );
      await expectIntegrityViolation(
        repo.transact(async (tx) => {
          const next = await editable(tx, 'widgets', w.id);
          next.name = 42;
          await tx.update('widgets', w.id, next, {});
        }, jobOpts()),
        { collection: 'widgets', id: w.id },
      );
      await expectIntegrityViolation(
        repo.transact(async (tx) => {
          const id = await tx.allocateId('GAD');
          await tx.insert('gadgets', { id, name: 'Dangling system effect', widgetId: missingWidgetId }, { systemEffect: true });
        }, userOpts()),
        { collection: 'gadgets' },
      );
      expect(await repo.list('gadgets', {})).toEqual([]);
      expect(iam.callsOf('canPerform')).toEqual([]);
    });

    // @spec DATA-JOB-038
    it('never asks IAM canPerform about a job write and never scope-filters a job read through tx', async () => {
      const inScope = buildWidget({ programCode: 'HAVEN' });
      const outOfScope = buildWidget({ programCode: 'OTHER' });
      const { repo, iam } = await buildWithStubIam([inScope, outOfScope]);
      let readIds = null;
      let gadgetId = null;
      await repo.transact(async (tx) => {
        readIds = (await tx.list('widgets', {})).map((r) => r.id).sort();
        gadgetId = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id: gadgetId, name: 'Job gadget', widgetId: outOfScope.id });
        const next = await editable(tx, 'widgets', inScope.id);
        next.tags = ['tick-1'];
        await tx.update('widgets', inScope.id, next, {});
      }, jobOpts());

      expect(readIds).toEqual([inScope.id, outOfScope.id].sort());
      expect(await repo.get('gadgets', gadgetId)).toMatchObject({ widgetId: outOfScope.id, version: 1 });
      expect(await repo.get('widgets', inScope.id)).toMatchObject({ tags: ['tick-1'], version: 2 });
      expect(iam.callsOf('canPerform')).toEqual([]);
      expect(iam.callsOf('scopeFilter')).toEqual([]);
    });

    // @spec DATA-JOB-038
    it('never asks IAM canPerform about a systemEffect write in a user transaction', async () => {
      const w = buildWidget();
      const { repo, iam } = await buildWithStubIam([w]);
      await repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.tags = ['inline-effect'];
        await tx.update('widgets', w.id, next, { systemEffect: true });
      }, userOpts());
      expect(await repo.get('widgets', w.id)).toMatchObject({ tags: ['inline-effect'], updatedByUserId: null });
      expect(iam.callsOf('canPerform')).toEqual([]);
    });
  });
});

describe('one content per stored version', () => {
  // @spec DATA-CONC-014
  it('never stores two different contents under the same (storeEpoch, collection, id, version)', async () => {
    const w = buildWidget({ name: 'Content A' });
    const { repo, store, control } = await buildRepoWithLoggedWrites({ document: docWith([w]) });
    const byVersion = new Map();
    const record = async () => {
      const current = await repo.get('widgets', w.id);
      const doc = await committedDocument(store);
      const stored = doc.widgets.find((r) => r.id === w.id);
      expect(stored).toEqual(current);
      const key = `${doc.meta.storeEpoch}|widgets|${w.id}|${current.version}`;
      const content = JSON.stringify(current);
      if (byVersion.has(key)) expect(byVersion.get(key)).toBe(content);
      byVersion.set(key, content);
      return current;
    };
    const rename = (name, baseVersion, extra = async () => {}) =>
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.name = name;
        await tx.update('widgets', w.id, next, { baseVersion });
        await extra(tx);
      }, userOpts());

    expect((await record()).version).toBe(1);

    // A handler that throws after its update leaves version 1 as it was.
    await rejectionOf(
      rename('Content B', 1, async () => {
        throw new Error('Simulated handler failure.');
      }),
    );
    expect(await record()).toMatchObject({ version: 1, name: 'Content A' });

    // A commit rejected by an invariant leaves version 1 as it was.
    await rejectionOf(
      rename('Content C', 1, async (tx) => {
        const id = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id, name: 'Dangling', widgetId: nextTestId('WID') });
      }),
    );
    expect(await record()).toMatchObject({ version: 1, name: 'Content A' });

    // A failed store write leaves version 1 as it was.
    control.failNext = 1;
    const writeError = await rejectionOf(rename('Content D', 1));
    expect(writeError).toBeInstanceOf(StoreWriteFailed);
    expect(await record()).toMatchObject({ version: 1, name: 'Content A' });

    await rename('Content E', 1);
    expect(await record()).toMatchObject({ version: 2, name: 'Content E' });
    await rename('Content F', 2);
    expect(await record()).toMatchObject({ version: 3, name: 'Content F' });
    expect(byVersion.size).toBe(3);
  });
});
