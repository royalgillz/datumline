// @vitest-environment node
// Platform guards of the repository, the unit of work, the registry, the
// audit store, the error envelope and the validation severity table (Data
// Platform, sub-slice 2a). Each test shows that the rule is held by platform
// code: the components registered here are minimal and permissive, so a
// rejection can only come from the platform.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - buildRepoOnly assembles the data component and the fixture component
//     (with the evaluations stub) on the memory store, with the manual clock;
//   - repo.transact(work, { actor, source, requestId }) rejects with the
//     thrown error and commits nothing when work throws or commit validation
//     fails; repo.onDurableCommit and repo.onCommit take listeners;
//   - writer.busy() is true while a job holds the writer.
// Test data only: the MRN-like values and the patient name below are invented.

import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { register as registerData } from '../../../server/components/data.js';
import { AppError, invalidTransition, pickWinningError, toErrorBody } from '../../../server/http/errors.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { acquireLock, releaseLock } from '../../../server/repo/lockfile.js';
import { collectionCatalog } from '../../../server/repo/catalog.js';
import { createMemoryStore } from '../../../server/repo/memory-store.js';
import { IntegrityViolation, StaleVersion } from '../../../server/repo/repository.js';
import { runValidation, STRUCTURAL_FINDING_CODES } from '../../../server/repo/validate-store.js';
import { createManualClock } from '../../../server/clock.js';

import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { buildStubActor, createFixtureComponent } from '../../helpers/server/fixture-component.js';
import {
  buildDocument,
  buildIdempotencyRecord,
  buildWidget,
  CORRUPTION_KINDS,
  corruptDocument,
  nextTestId,
  resetBuilderIds,
  TEST_PROGRAM_CODE,
  TEST_USER,
} from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import { buildRepoOnly, closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO, START_MS } from '../../helpers/server/timings.js';

const QAS = TEST_USER.qas;
const ADMIN = TEST_USER.admin;
const HOUR_MS = 60 * 60 * 1000;

const temps = [];

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await closeAllTestServers();
  while (temps.length > 0) await temps.pop().cleanup();
});

function userOpts(overrides = {}) {
  return { actor: buildStubActor(QAS), source: 'user', requestId: 'req-guard-1', ...overrides };
}

function rejectionOf(promise) {
  return Promise.resolve(promise).then(
    () => null,
    (error) => error,
  );
}

async function expectViolation(promise, details) {
  const error = await rejectionOf(promise);
  expect(error, 'the transaction should be refused').toBeInstanceOf(IntegrityViolation);
  expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
  expect(error.details).toMatchObject(details);
  return error;
}

function docWith(extra = {}) {
  return buildDocument(extra, { evaluations: true });
}

/** A permissive test component: no schema, so only platform rules can refuse a write. */
function looseComponent({ key = 'loose', collections = [], prefixes = {} } = {}) {
  return {
    key,
    register(platform) {
      for (const [prefix, record] of Object.entries(prefixes)) platform.prefix(prefix, { owner: 'LOOSE', record });
      for (const [name, options] of collections) platform.collection(name, { owner: 'LOOSE', schema: null, ...options });
    },
  };
}

function gadget(id, extra = {}) {
  return { id, name: 'Guard gadget', widgetId: null, ...extra };
}

// ---------------------------------------------------------------------------

describe('audit events have one write path', () => {
  const forged = () => ({
    id: nextTestId('AUD'),
    atIso: START_ISO,
    actorUserId: ADMIN.id,
    actorRole: 'administrator',
    actorNameSnapshot: 'Forged',
    source: 'job',
    jobName: 'forged.job',
    requestId: 'forged-request',
    action: 'widget.updated',
    entityType: 'widget',
    entityId: null,
    programCode: TEST_PROGRAM_CODE,
    reason: null,
    details: {},
  });

  // @spec DATA-AUDIT-015, DATA-AUDIT-016
  it('refuses tx.insert into auditEvents with a forged actor and source, and commits nothing', async () => {
    const { repo, store } = await buildRepoOnly();
    const revBefore = repo.storeRev();
    await expectViolation(
      repo.transact(async (tx) => {
        const id = await tx.allocateId('GAD');
        await tx.insert('gadgets', gadget(id));
        await tx.insert('auditEvents', forged());
      }, userOpts()),
      { invariant: 'audit_event', collection: 'auditEvents' },
    );
    expect(repo.storeRev()).toBe(revBefore);
    expect((await store.load()).auditEvents).toEqual([]);
    expect((await store.load()).gadgets).toEqual([]);
  });

  // @spec DATA-AUDIT-016
  it('refuses tx.insert and tx.update on auditEvents in every source, so appendAudit and query are the only operations', async () => {
    const { repo } = await buildRepoOnly();
    await repo.transact(async (tx) => {
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: null, programCode: null, details: {} });
    }, userOpts());
    const [stored] = repo.list('auditEvents', {});
    for (const options of [userOpts(), { actor: { system: true, jobName: 'fixture.tick' }, source: 'job' }, { actor: { system: true, jobName: null }, source: 'system' }]) {
      await expectViolation(
        repo.transact((tx) => tx.insert('auditEvents', forged()), options),
        { invariant: 'audit_event', collection: 'auditEvents' },
      );
      await expectViolation(
        repo.transact((tx) => tx.update('auditEvents', stored.id, { ...structuredClone(stored), actorNameSnapshot: 'Forged' }), options),
        { invariant: 'append_only', collection: 'auditEvents' },
      );
    }
    expect(repo.list('auditEvents', {})).toEqual([stored]);
  });

  // @spec DATA-AUDIT-015
  it('stamps the actor and source from the transaction on every event tx.appendAudit writes', async () => {
    const { repo } = await buildRepoOnly();
    await repo.transact(async (tx) => {
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: null, programCode: null, details: {} });
    }, userOpts());
    const [event] = repo.list('auditEvents', {});
    expect(event).toMatchObject({ actorUserId: QAS.id, actorRole: QAS.role, source: 'user', jobName: null, requestId: 'req-guard-1' });
  });
});

describe('audit changes and details carry no PHI', () => {
  // @spec DATA-AUDIT-012
  it('drops MRN keys at any depth inside an object-valued change, so no MRN value is committed', async () => {
    const { repo, store } = await buildRepoOnly();
    await repo.transact(async (tx) => {
      await tx.appendAudit({
        action: 'widget.updated',
        entityType: 'widget',
        entityId: null,
        programCode: TEST_PROGRAM_CODE,
        changes: [
          { field: 'content', from: { mrn: 'MRN0001111', rating: 3 }, to: { mrn: 'MRN0002222', rating: 4 } },
          { field: 'header', from: { call: { medicalRecordNumber: 'MRN0004444', encounter: 'phone' } }, to: { call: { MRN: 'MRN0005555', encounter: 'video' } } },
          { field: 'rows', from: [{ patientMrn: 'MRN0006666', n: 1 }], to: [{ n: 2 }] },
        ],
        details: {},
      });
    }, userOpts());
    const text = JSON.stringify((await store.load()).auditEvents);
    expect(text).not.toMatch(/MRN000/);
    const [event] = (await store.load()).auditEvents;
    expect(event.changes).toEqual([
      { field: 'content', from: { rating: 3 }, to: { rating: 4 } },
      { field: 'header', from: { call: { encounter: 'phone' } }, to: { call: { encounter: 'video' } } },
      { field: 'rows', from: [{ n: 1 }], to: [{ n: 2 }] },
    ]);
  });

  // @spec DATA-AUDIT-013
  it('drops medical record number spellings and nested patient-name keys from details', async () => {
    const { repo, store } = await buildRepoOnly();
    await repo.transact(async (tx) => {
      await tx.appendAudit({
        action: 'widget.updated',
        entityType: 'widget',
        entityId: null,
        programCode: TEST_PROGRAM_CODE,
        details: {
          medicalRecordNumber: 'MRN0003333',
          medical_record: 'MRN0007777',
          call: { patient: { name: 'Pat Example' }, patientName: 'Pat Example', count: 2 },
          summary: 'Two ratings changed.',
        },
      });
    }, userOpts());
    const [event] = (await store.load()).auditEvents;
    expect(event.details).toEqual({ call: { count: 2 }, summary: 'Two ratings changed.' });
    expect(JSON.stringify(event)).not.toMatch(/MRN000|Pat Example/);
  });
});

describe('ID allocation takes registered prefixes only', () => {
  // @spec DATA-ID-012
  it('refuses tx.allocateId for an unregistered prefix and allocates nothing', async () => {
    const { repo, registry } = await buildRepoOnly();
    expect(registry.prefixFor('ZZZ')).toBeNull();
    const revBefore = repo.storeRev();
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        const id = tx.allocateId('ZZZ');
        await tx.insert('gadgets', gadget(id));
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/ZZZ/);
    expect(repo.storeRev()).toBe(revBefore);
    expect(repo.list('gadgets', {})).toEqual([]);

    let allocated = null;
    await repo.transact(async (tx) => {
      allocated = tx.allocateId('GAD');
      await tx.insert('gadgets', gadget(allocated));
    }, userOpts());
    expect(allocated).toMatch(/^GAD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  });

  // @spec DATA-ID-012
  it('registers only prefixes of upper-case letters, as the shared ID validator requires', () => {
    const registry = createRegistry();
    for (const bad of ['AB1', 'A1', 'ab', 'AB-C', '']) expect(() => registry.prefix(bad, { owner: 'PROBE', record: 'Probe' }), bad).toThrow();
    expect(() => registry.prefix('ABC', { owner: 'PROBE', record: 'Probe' })).not.toThrow();
  });
});

describe('embedded elements', () => {
  const ENTRY_PREFIX = 'LBE';
  const component = () =>
    looseComponent({
      prefixes: { LOG: 'Test logbook', [ENTRY_PREFIX]: 'Test logbook entry' },
      collections: [['logbooks', { idKind: 'LOG', embeddedArrays: ['entries'] }]],
    });

  async function repoWithLogbooks() {
    return buildRepoOnly({
      registryComponents: [dataComponent, createFixtureComponent({ evaluationsStub: true }), component()],
      document: docWith({ logbooks: [] }),
    });
  }

  function insertLogbook(repo, entries) {
    return repo.transact(async (tx) => {
      const id = tx.allocateId('LOG');
      await tx.insert('logbooks', { id, entries: typeof entries === 'function' ? entries(tx) : entries });
      return id;
    }, userOpts());
  }

  // @spec DATA-ENV-012
  it('commits embedded elements whose IDs follow the ID format and carry no version', async () => {
    const { repo } = await repoWithLogbooks();
    const { value: id } = await insertLogbook(repo, (tx) => [{ id: tx.allocateId(ENTRY_PREFIX), text: 'First' }]);
    expect(repo.get('logbooks', id).entries).toHaveLength(1);
  });

  // @spec DATA-ENV-012
  it.each([
    ['an element ID that is not <PREFIX>-<ULID>', () => [{ id: 'entry-1', text: 'Bad ID' }]],
    ['an element ID with an unregistered prefix', () => [{ id: `QQQ-${testUlid(7)}`, text: 'Unknown prefix' }]],
    ['an element without an ID', () => [{ text: 'No ID' }]],
    ['an element with a version of its own', (tx) => [{ id: tx.allocateId(ENTRY_PREFIX), text: 'Versioned', version: 1 }]],
  ])('refuses %s, though the collection schema accepts anything', async (_label, entries) => {
    const { repo } = await repoWithLogbooks();
    await expectViolation(insertLogbook(repo, entries), { invariant: 'embedded_element', collection: 'logbooks' });
    expect(repo.list('logbooks', {})).toEqual([]);
  });
});

describe('append-only arrays of plain values', () => {
  const component = () =>
    looseComponent({ prefixes: { ROS: 'Test roster' }, collections: [['rosters', { idKind: 'ROS', appendOnlyArrays: ['userIds'] }]] });

  async function repoWithRoster(userIds) {
    const built = await buildRepoOnly({
      registryComponents: [dataComponent, createFixtureComponent({ evaluationsStub: true }), component()],
      document: docWith({ rosters: [] }),
    });
    const { value: id } = await built.repo.transact(async (tx) => {
      const rosterId = tx.allocateId('ROS');
      await tx.insert('rosters', { id: rosterId, userIds });
      return rosterId;
    }, userOpts());
    return { ...built, id };
  }

  function setUserIds(repo, id, userIds) {
    return repo.transact(async (tx) => {
      const current = structuredClone(tx.get('rosters', id));
      await tx.update('rosters', id, { ...current, userIds });
    }, userOpts());
  }

  // @spec DATA-STORE-028
  it('commits plain user IDs with no element IDs and lets the array grow', async () => {
    const { repo, id } = await repoWithRoster(['USR-1']);
    await setUserIds(repo, id, ['USR-1', 'USR-2']);
    expect(repo.get('rosters', id).userIds).toEqual(['USR-1', 'USR-2']);
  });

  // @spec DATA-STORE-028
  it.each([
    ['a removed value', ['USR-2']],
    ['a replaced value', ['USR-9', 'USR-2']],
    ['a reordered list', ['USR-2', 'USR-1']],
  ])('refuses %s as append_only', async (_label, next) => {
    const { repo, id } = await repoWithRoster(['USR-1', 'USR-2']);
    await expectViolation(setUserIds(repo, id, next), { invariant: 'append_only', collection: 'rosters' });
    expect(repo.get('rosters', id).userIds).toEqual(['USR-1', 'USR-2']);
  });

  // @spec DATA-STORE-028, DATA-ENV-012
  it('still refuses an object element without an ID in that array', async () => {
    const { repo, id } = await repoWithRoster([]);
    await expectViolation(setUserIds(repo, id, [{ name: 'No ID' }]), { invariant: 'embedded_element', collection: 'rosters' });
  });
});

describe('idempotency records leave the store only through idempotency.prune', () => {
  const PRUNE = Object.freeze({ actor: { system: true, jobName: 'idempotency.prune' }, source: 'job' });

  async function repoWithRecords() {
    const old = buildIdempotencyRecord({ createdAtIso: new Date(START_MS - 25 * HOUR_MS).toISOString() });
    const fresh = buildIdempotencyRecord({ createdAtIso: START_ISO });
    const ctx = await buildRepoOnly({ document: docWith({ idempotencyRecords: [old, fresh] }) });
    return { ...ctx, old, fresh };
  }

  // @spec DATA-STORE-020, DATA-STORE-006
  it('refuses a prune by a user transaction', async () => {
    const { repo, old, fresh } = await repoWithRecords();
    await expectViolation(
      repo.transact((tx) => tx.pruneIdempotencyRecords('2030-01-01T00:00:00.000Z'), userOpts()),
      { invariant: 'append_only', collection: 'idempotencyRecords' },
    );
    expect(repo.list('idempotencyRecords', {}).map((r) => r.id)).toEqual([old.id, fresh.id]);
  });

  // @spec DATA-STORE-020, DATA-STORE-006
  it('refuses a prune by another job, even of records older than 24 h', async () => {
    const { repo, old, fresh } = await repoWithRecords();
    await expectViolation(
      repo.transact((tx) => tx.pruneIdempotencyRecords(new Date(START_MS - 24 * HOUR_MS).toISOString()), { actor: { system: true, jobName: 'fixture.tick' }, source: 'job' }),
      { invariant: 'append_only', collection: 'idempotencyRecords' },
    );
    expect(repo.list('idempotencyRecords', {}).map((r) => r.id)).toEqual([old.id, fresh.id]);
  });

  // @spec DATA-STORE-020, DATA-STORE-006
  it('refuses the idempotency.prune job removing a record 24 h old or newer', async () => {
    const { repo, old, fresh } = await repoWithRecords();
    await expectViolation(
      repo.transact((tx) => tx.pruneIdempotencyRecords('2030-01-01T00:00:00.000Z'), PRUNE),
      { invariant: 'append_only', collection: 'idempotencyRecords', id: fresh.id },
    );
    expect(repo.list('idempotencyRecords', {}).map((r) => r.id)).toEqual([old.id, fresh.id]);
  });

  // @spec DATA-STORE-020, DATA-STORE-006, DATA-STORE-008
  it('lets the idempotency.prune job remove records older than 24 h', async () => {
    const { repo, fresh } = await repoWithRecords();
    const { value: removed, commit } = await repo.transact((tx) => tx.pruneIdempotencyRecords(new Date(START_MS - 24 * HOUR_MS).toISOString()), PRUNE);
    expect(removed).toBe(1);
    expect(commit).not.toBeNull();
    expect(repo.list('idempotencyRecords', {}).map((r) => r.id)).toEqual([fresh.id]);
  });
});

describe('append-only collections', () => {
  // @spec DATA-STORE-008, DATA-STORE-020
  it('refuses a change to a migrations entry', async () => {
    const entry = { id: 'm0001-initial', appliedAtIso: START_ISO, fromSchemaVersion: 0, toSchemaVersion: 1 };
    const { repo } = await buildRepoOnly({ document: docWith({ migrations: [entry] }) });
    await expectViolation(
      repo.transact((tx) => tx.update('migrations', entry.id, { ...entry, toSchemaVersion: 2 }), { actor: { system: true, jobName: null }, source: 'system' }),
      { invariant: 'append_only', collection: 'migrations', id: entry.id },
    );
    expect(repo.get('migrations', entry.id)).toEqual(entry);
  });

  // @spec DATA-STORE-008
  it('accepts a change to the declared delivery-state fields of an append-only collection and refuses any other change', async () => {
    const component = looseComponent({
      prefixes: { DLV: 'Test delivery' },
      collections: [['deliveries', { idKind: 'DLV', appendOnly: { mutableFields: ['deliveryState', 'attempts'] } }]],
    });
    const { repo } = await buildRepoOnly({
      registryComponents: [dataComponent, createFixtureComponent({ evaluationsStub: true }), component],
      document: docWith({ deliveries: [] }),
    });
    const { value: id } = await repo.transact(async (tx) => {
      const deliveryId = tx.allocateId('DLV');
      await tx.insert('deliveries', { id: deliveryId, recipient: QAS.id, body: 'Queued', deliveryState: 'queued', attempts: 0 });
      return deliveryId;
    }, userOpts());

    await repo.transact(async (tx) => {
      const current = structuredClone(tx.get('deliveries', id));
      await tx.update('deliveries', id, { ...current, deliveryState: 'sent', attempts: 1 });
    }, { actor: { system: true, jobName: 'notifications.outbox-drain' }, source: 'job' });
    expect(repo.get('deliveries', id)).toMatchObject({ deliveryState: 'sent', attempts: 1, body: 'Queued', version: 2 });

    await expectViolation(
      repo.transact(async (tx) => {
        const current = structuredClone(tx.get('deliveries', id));
        await tx.update('deliveries', id, { ...current, body: 'Rewritten', deliveryState: 'failed' });
      }, { actor: { system: true, jobName: 'notifications.outbox-drain' }, source: 'job' }),
      { invariant: 'append_only', collection: 'deliveries', id },
    );
    expect(repo.get('deliveries', id)).toMatchObject({ body: 'Queued', deliveryState: 'sent' });
  });

  // @spec DATA-STORE-021, DATA-STORE-022
  it("treats an evaluation's versions[] as append-only although the owner registers no appendOnlyArrays", async () => {
    const registry = createRegistry();
    for (const c of [dataComponent, createFixtureComponent({ evaluationsStub: true })]) c.register(registry);
    expect(registry.collectionFor('evaluations').appendOnlyArrays).toEqual([]);
    expect(collectionCatalog(registry).get('evaluations').appendOnlyArrays).toContain('versions');

    const v1 = { id: nextTestId('VER'), versionNumber: 1, note: 'First' };
    const evaluation = {
      id: 'EV-1001',
      version: 1,
      createdAtIso: START_ISO,
      createdByUserId: QAS.id,
      updatedAtIso: START_ISO,
      updatedByUserId: QAS.id,
      status: 'draft',
      programCode: TEST_PROGRAM_CODE,
      versions: [v1],
    };
    const { repo } = await buildRepoOnly({ document: docWith({ evaluations: [evaluation] }) });
    const change = (edit) =>
      repo.transact(async (tx) => {
        const next = structuredClone(tx.get('evaluations', 'EV-1001'));
        edit(next, tx);
        await tx.update('evaluations', 'EV-1001', next, { baseVersion: next.version });
      }, userOpts());

    await expectViolation(change((next) => (next.versions[0].note = 'Edited')), { invariant: 'append_only', collection: 'evaluations', id: 'EV-1001' });
    await expectViolation(change((next) => next.versions.splice(0, 1)), { invariant: 'append_only', collection: 'evaluations', id: 'EV-1001' });
    expect(repo.get('evaluations', 'EV-1001').versions).toEqual([v1]);

    await change((next, tx) => next.versions.push({ id: tx.allocateId('VER'), versionNumber: 2, note: 'Second' }));
    expect(repo.get('evaluations', 'EV-1001').versions.map((v) => v.versionNumber)).toEqual([1, 2]);
  });
});

describe('references set by a handler', () => {
  // @spec DATA-CHECK-010, DATA-STORE-017
  it('answers a newly set reference that does not resolve, is deleted or is not eligible with 422 VALIDATION_FAILED at the field', async () => {
    const live = buildWidget();
    const deleted = buildWidget({ deleted: { atIso: START_ISO, byUserId: null, reason: 'Removed' }, version: 2 });
    const archived = buildWidget({ status: 'archived' });
    const { repo } = await buildRepoOnly({ document: docWith({ widgets: [live, deleted, archived] }) });
    const results = {};
    await repo.transact(async (tx) => {
      results.live = tx.referenceFailure('widgets', live.id, { field: 'parentWidgetId' });
      results.none = tx.referenceFailure('widgets', null, { field: 'parentWidgetId' });
      results.missing = tx.referenceFailure('widgets', nextTestId('WID'), { field: 'parentWidgetId' });
      results.deleted = tx.referenceFailure('widgets', deleted.id, { field: 'parentWidgetId' });
      results.ineligible = tx.referenceFailure('widgets', archived.id, { field: 'items.0.parentWidgetId', eligible: (w) => w.status !== 'archived', message: 'Choose a widget that is not archived.' });
      results.thrown = (() => {
        try {
          tx.requireReference('widgets', nextTestId('WID'), { field: 'widgetId' });
          return null;
        } catch (error) {
          return error;
        }
      })();
    }, userOpts());
    expect(results.live).toBeNull();
    expect(results.none).toBeNull();
    for (const key of ['missing', 'deleted']) {
      expect(results[key], key).toBeInstanceOf(AppError);
      expect(results[key]).toMatchObject({ code: 'VALIDATION_FAILED', status: 422 });
      expect(Object.keys(results[key].fields)).toEqual(['parentWidgetId']);
    }
    expect(results.ineligible).toMatchObject({ code: 'VALIDATION_FAILED', status: 422, fields: { 'items.0.parentWidgetId': 'Choose a widget that is not archived.' } });
    expect(results.thrown).toMatchObject({ code: 'VALIDATION_FAILED', status: 422, fields: { widgetId: expect.any(String) } });
  });
});

describe('NOTIF notify is reachable only by the platform', () => {
  // @spec DATA-REPO-013
  it('refuses tx.use("notif.notify") inside a transaction', async () => {
    const { repo } = await buildRepoOnly();
    const error = await rejectionOf(repo.transact((tx) => tx.use('notif.notify')(tx, []), userOpts()));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/requestNotifications/);
  });

  // @spec DATA-REPO-013
  it('refuses platform.use("notif.notify") for every component but data and notif, and hides it from their provided()', () => {
    const registry = createRegistry();
    expect(() => registry.forComponent('eval').use('notif.notify')).toThrow(/requestNotifications/);
    expect(() => registry.forComponent('fixture').use('notif.notify')).toThrow(/requestNotifications/);
    expect(() => registry.forComponent('data').use('notif.notify')).not.toThrow();
    registry.forComponent('notif').provide('notif.notify', () => undefined);
    expect(registry.forComponent('sla').provided('notif.notify')).toBeNull();
    expect(typeof registry.forComponent('data').provided('notif.notify')).toBe('function');
  });
});

describe('action registration', () => {
  function registry() {
    const r = createRegistry();
    for (const c of [dataComponent, createFixtureComponent()]) c.register(r);
    return r;
  }
  const noop = async () => ({ primary: null });
  const items = z.array(z.strictObject({ id: z.string(), baseVersion: z.number().int() })).min(1);

  // @spec DATA-CONC-006
  it('refuses a collection action whose body is a list of { id, baseVersion } items unless it declares a bulkMode', () => {
    const r = registry();
    expect(() => r.action({ collection: 'widgets', name: 'tagMany', kind: 'collection', schema: z.strictObject({ items, tag: z.string() }), handler: noop })).toThrow(/bulkMode/);
    expect(() => r.action({ collection: 'widgets', name: 'tagMany', kind: 'collection', bulkMode: 'per_item', schema: z.strictObject({ items, tag: z.string() }), handler: noop })).not.toThrow();
    expect(() => r.action({ collection: 'widgets', name: 'tagAll', kind: 'collection', bulkMode: 'all_or_nothing', schema: z.strictObject({ tag: z.string() }), handler: noop })).toThrow(/items/);
  });

  // @spec DATA-CONC-001
  it('refuses a record action whose body schema declares no baseVersion', () => {
    const r = registry();
    expect(() => r.action({ collection: 'widgets', name: 'rename', kind: 'record', schema: z.strictObject({ name: z.string() }), handler: noop })).toThrow(/baseVersion/);
    expect(() => r.action({ collection: 'widgets', name: 'rename', kind: 'record', schema: z.strictObject({ baseVersion: z.number().int(), name: z.string() }), handler: noop })).not.toThrow();
  });

  // @spec DATA-STORE-024, DATA-ENV-002
  it.each(['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId', 'deleted'])(
    'refuses a create or action schema that takes the envelope field %s as record content',
    (field) => {
      const r = registry();
      const extra = { [field]: z.any() };
      expect(() => r.action({ collection: 'widgets', name: 'importOne', kind: 'create', schema: z.strictObject({ name: z.string(), ...extra }), handler: noop })).toThrow(/envelope/);
      expect(() => r.action({ collection: 'widgets', name: 'replace', kind: 'record', schema: z.strictObject({ baseVersion: z.number().int(), ...extra }), handler: noop })).toThrow(/envelope/);
      if (field !== 'id') {
        const bulkItems = z.array(z.strictObject({ id: z.string(), baseVersion: z.number().int(), ...extra }));
        expect(() => r.action({ collection: 'widgets', name: 'replaceMany', kind: 'collection', bulkMode: 'per_item', schema: z.strictObject({ items: bulkItems }), handler: noop })).toThrow(/envelope/);
      }
    },
  );
});

describe('status precondition ranking', () => {
  const wrongStatus = () => invalidTransition({ status: 'archived', version: 3, deleted: null }, ['draft'], { message: 'Wrong status.' });
  const softDeleted = () => invalidTransition({ status: 'archived', version: 3, deleted: { atIso: START_ISO, byUserId: null, reason: 'Removed' } }, []);

  // @spec DATA-CHECK-011, DATA-ERR-015
  it('ranks a soft-deleted INVALID_TRANSITION before a wrong-status one, in either input order', () => {
    for (const failures of [[wrongStatus(), softDeleted()], [softDeleted(), wrongStatus()]]) {
      const winner = pickWinningError(failures);
      expect(winner.code).toBe('INVALID_TRANSITION');
      expect(winner.status).toBe(409);
      expect(winner.details.deleted).toBe(true);
      expect(winner.message).toBe(softDeleted().message);
      expect(winner.details).toMatchObject({ status: 'archived', version: 3, allowedFrom: [] });
    }
  });

  // @spec DATA-ERR-015
  it('builds INVALID_TRANSITION with details.status, version, allowedFrom and the boolean deleted', () => {
    expect(wrongStatus()).toMatchObject({ code: 'INVALID_TRANSITION', status: 409, details: { status: 'archived', version: 3, allowedFrom: ['draft'], deleted: false } });
    expect(softDeleted().details.deleted).toBe(true);
  });
});

describe('error bodies never carry file paths or stack traces', () => {
  // @spec DATA-ERR-004, DATA-API-030
  it.each([
    ['a Windows path', 'Could not read D:\\Projects\\QA-Test\\server\\store\\data.json.'],
    ['a POSIX path', 'Could not open /home/groundline/store/data.json.'],
    ['a relative source path', 'Failed in ./server/repo/unit-of-work.js.'],
    ['a stack frame', 'Boom.\n    at commitTransaction (file:///x/unit-of-work.js:10:5)'],
  ])('replaces a message that carries %s with the code default sentence', (_label, message) => {
    const body = toErrorBody(new AppError({ code: 'VALIDATION_FAILED', status: 422, message, fields: { name: message }, details: { file: message, kept: 'Two values.' } }), 'req-1');
    expect(body.error.message).toBe('Some values need attention.');
    expect(body.error.fields.name).toBe('This value needs attention.');
    expect(body.error.details).toEqual({ kept: 'Two values.', requestId: 'req-1' });
    expect(JSON.stringify(body)).not.toMatch(/data\.json|unit-of-work|home\/groundline|QA-Test/);
  });

  // @spec DATA-ERR-004
  it('keeps an ordinary display sentence as it is', () => {
    expect(toErrorBody(new AppError({ code: 'NOT_FOUND', status: 404, message: 'There is no update action on widgets.' }), 'r').error.message).toBe(
      'There is no update action on widgets.',
    );
  });
});

describe('the validation severity table', () => {
  // @spec DATA-START-015, DATA-SEAM-007
  it('holds one DATA entry per structural finding code, each with its startup severity', () => {
    const registry = createRegistry();
    dataComponent.register(registry);
    const entries = registry.validations().filter((e) => e.owner === 'DATA');
    expect(entries.map((e) => e.code).sort()).toEqual([...STRUCTURAL_FINDING_CODES].sort());
    const severity = Object.fromEntries(entries.map((e) => [e.code, e.startupSeverity]));
    expect(severity).toMatchObject({ DATA_DANGLING_REFERENCE: 'warning', DATA_UNKNOWN_KEY: 'warning', DATA_DUPLICATE_ID: 'blocking', DATA_INVALID_ID: 'blocking' });
  });

  // @spec DATA-START-015
  it('gives every DATA finding the startup severity registered for its code', async () => {
    const registry = createRegistry();
    for (const c of [dataComponent, createFixtureComponent()]) c.register(registry);
    const registered = Object.fromEntries(registry.validations().map((e) => [e.code, e.startupSeverity]));
    const seenCodes = new Set();
    for (const kind of CORRUPTION_KINDS) {
      const { blocking, warnings } = await runValidation(corruptDocument(kind), registry, { mode: 'startup', readSiblingFile: async () => ({ ok: true }) });
      const found = [...blocking, ...warnings].filter((x) => x.owner === 'DATA');
      expect(found.length, kind).toBeGreaterThan(0);
      for (const f of found) {
        seenCodes.add(f.code);
        expect(f.severity, `${kind}: ${f.code}`).toBe(registered[f.code]);
      }
    }
    expect([...seenCodes].sort()).toEqual(
      ['DATA_DANGLING_REFERENCE', 'DATA_DUPLICATE_ID', 'DATA_INVALID_ENVELOPE', 'DATA_INVALID_ID', 'DATA_MISSING_COLLECTION', 'DATA_SCHEMA_VERSION', 'DATA_STORE_SHAPE', 'DATA_UNKNOWN_KEY'].sort(),
    );
  });

  // @spec DATA-START-015, DATA-SEAM-007
  it('changes a DATA finding severity only through the registered table', async () => {
    const dangling = buildWidget({ parentWidgetId: nextTestId('WID') });
    const document = buildDocument({ widgets: [dangling] });
    const asRegistered = createRegistry();
    for (const c of [dataComponent, createFixtureComponent()]) c.register(asRegistered);
    const normal = await runValidation(document, asRegistered, { readSiblingFile: async () => ({ ok: true }) });
    expect(normal.warnings.map((f) => f.code)).toContain('DATA_DANGLING_REFERENCE');

    // The same check registered as blocking makes the finding blocking: no second table decides.
    const stricter = createRegistry();
    const strictData = {
      key: 'data',
      register(platform) {
        registerData(new Proxy(platform, {
          get(target, prop) {
            if (prop === 'validation') return (spec) => target.validation(spec.code === 'DATA_DANGLING_REFERENCE' ? { ...spec, startupSeverity: 'blocking' } : spec);
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }));
      },
    };
    for (const c of [strictData, createFixtureComponent()]) c.register(stricter);
    const strictResult = await runValidation(document, stricter, { readSiblingFile: async () => ({ ok: true }) });
    expect(strictResult.blocking.map((f) => f.code)).toContain('DATA_DANGLING_REFERENCE');
    expect(strictResult.warnings.map((f) => f.code)).not.toContain('DATA_DANGLING_REFERENCE');
  });

  // @spec DATA-SEAM-007
  it('knows no DATA collection or DATA check that the data component did not register', async () => {
    const registry = createRegistry();
    createFixtureComponent().register(registry);
    const catalog = collectionCatalog(registry);
    for (const name of ['auditEvents', 'idempotencyRecords', 'migrations']) expect(catalog.has(name), name).toBe(false);
    const result = await runValidation(buildDocument({ widgets: [buildWidget({ id: 'not-an-id' })] }), registry, { readSiblingFile: async () => ({ ok: true }) });
    expect([...result.blocking, ...result.warnings].filter((f) => f.owner === 'DATA')).toEqual([]);

    const withData = createRegistry();
    dataComponent.register(withData);
    const dataCatalog = collectionCatalog(withData);
    expect(dataCatalog.get('migrations')).toMatchObject({ owner: 'DATA', appendOnly: true, envelope: false });
    expect(dataCatalog.get('auditEvents')).toMatchObject({ owner: 'DATA', appendOnly: true, envelope: false, idKind: 'AUD' });
  });
});

describe('the lockfile through the file system adapter', () => {
  // @spec DATA-SEAM-004
  it('creates the lock with an exclusive writeFile and removes it with unlink, both through the adapter', async () => {
    const temp = await makeTempStoreDir();
    temps.push(temp);
    const fs = createFaultyFs();
    await acquireLock({ lockPath: temp.lockPath, pid: 4242, host: 'probe-host', nowIso: START_ISO, fs });
    const create = fs.calls.find((c) => c.op === 'writeFile' && c.path === temp.lockPath);
    expect(create).toBeTruthy();
    expect(JSON.parse(await readFile(temp.lockPath, 'utf8'))).toEqual({ pid: 4242, host: 'probe-host', startedAtIso: START_ISO });
    await releaseLock(temp.lockPath, { fs });
    expect(fs.calls.some((c) => c.op === 'unlink' && c.path === temp.lockPath)).toBe(true);
  });

  // @spec DATA-SEAM-004
  it('passes the exclusive-create flag to the adapter and fails when the adapter write fails', async () => {
    const temp = await makeTempStoreDir();
    temps.push(temp);
    const seen = [];
    const base = await import('node:fs/promises');
    const recording = {
      ...base,
      async writeFile(path, data, options) {
        seen.push({ path, flag: options?.flag });
        return base.writeFile(path, data, options);
      },
    };
    const fs = createFaultyFs({ base: recording });
    await acquireLock({ lockPath: temp.lockPath, pid: 4242, host: 'probe-host', nowIso: START_ISO, fs });
    expect(seen).toContainEqual({ path: temp.lockPath, flag: 'wx' });
    await releaseLock(temp.lockPath, { fs });

    fs.setFail('writeFile', { code: 'EACCES', times: 1, match: (path) => path === temp.lockPath });
    const error = await rejectionOf(acquireLock({ lockPath: temp.lockPath, pid: 4242, host: 'probe-host', nowIso: START_ISO, fs }));
    expect(error).toMatchObject({ code: 'EACCES' });
  });
});

describe('the server clock in log lines', () => {
  // @spec DATA-SEAM-002
  it('stamps log lines with the clock the logger is given', () => {
    const clock = createManualClock('2031-02-03T04:05:06.000Z');
    const lines = [];
    const logger = createLogger({ sink: (line) => lines.push(line), clock });
    logger.info('First.');
    clock.advance(1500);
    logger.warn('Second.');
    expect(lines.map((l) => l.atIso)).toEqual(['2031-02-03T04:05:06.000Z', '2031-02-03T04:05:07.500Z']);
  });

  // @spec DATA-SEAM-002
  it('builds its own logger on options.clock when createServer gets no logger', async () => {
    const written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const clock = createManualClock('2031-02-03T04:05:06.000Z');
    await startTestServer({ clock, serverLogger: 'default' });
    vi.restoreAllMocks();
    const lines = written
      .flatMap((text) => text.split('\n'))
      .filter((text) => text.startsWith('{'))
      .map((text) => JSON.parse(text))
      .filter((line) => typeof line.atIso === 'string' && typeof line.message === 'string');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line.atIso).toBe('2031-02-03T04:05:06.000Z');
  });
});

describe('publishing after the writer is released', () => {
  // @spec DATA-WRITE-017
  it('appends to the change log while the writer is held and publishes only once it is released', async () => {
    const { repo, writer } = await buildRepoOnly();
    const order = [];
    let startedAtOnce = null;
    repo.onDurableCommit((commit) => order.push({ at: 'durable', storeRev: commit.storeRev, busy: writer.busy(), snapshotRev: repo.storeRev() }));
    repo.onCommit((commit) => {
      order.push({ at: 'publish', storeRev: commit.storeRev, busy: writer.busy() });
      if (startedAtOnce === null) {
        let started = false;
        repo.transact(async () => {
          started = true;
        }, { actor: { system: true, jobName: null }, source: 'system' });
        startedAtOnce = started;
      }
    });
    const rev0 = repo.storeRev();
    await repo.transact(async (tx) => {
      await tx.insert('gadgets', gadget(tx.allocateId('GAD')));
    }, userOpts());
    expect(order).toEqual([
      { at: 'durable', storeRev: rev0 + 1, busy: true, snapshotRev: rev0 + 1 },
      { at: 'publish', storeRev: rev0 + 1, busy: false },
    ]);
    expect(startedAtOnce).toBe(true);
  });

  // @spec DATA-WRITE-017, DATA-LIVE-014
  it('has the commit in the change log by the time change events and job triggers go out', async () => {
    const server = await startTestServer();
    const seen = [];
    server.repo.onCommit((commit) => {
      const live = server.health.adminView().live;
      seen.push({ storeRev: commit.storeRev, changeLogSize: live.changeLogSize, oldestBufferedRev: live.oldestBufferedRev });
    });
    const first = await server.api.create('widgets', { code: 'WRL1', name: 'Release first' });
    const second = await server.api.create('widgets', { code: 'WRL2', name: 'Release second' });
    expect(seen).toEqual([
      { storeRev: first.body.meta.storeRev, changeLogSize: 1, oldestBufferedRev: first.body.meta.storeRev },
      { storeRev: second.body.meta.storeRev, changeLogSize: 2, oldestBufferedRev: first.body.meta.storeRev },
    ]);
  });
});

describe('change refs a transaction emits', () => {
  // @spec DATA-REPO-011
  it('publishes an emitted ref for a record the transaction did not write only after the store write is durable', async () => {
    const existing = buildWidget({ version: 3 });
    let releaseWrite;
    const writeHeld = new Promise((resolve) => {
      releaseWrite = resolve;
    });
    const inner = createMemoryStore(docWith({ widgets: [existing] }));
    const store = {
      load: () => inner.load(),
      async write(document) {
        await writeHeld;
        return inner.write(document);
      },
    };
    const { createRepository } = await import('../../../server/repo/repository.js');
    const { createUlid } = await import('../../../server/repo/ulid.js');
    const { createWriterQueue } = await import('../../../server/repo/writer-queue.js');
    const registry = createRegistry();
    for (const c of [dataComponent, createFixtureComponent({ evaluationsStub: true })]) c.register(registry);
    const repo = await createRepository({
      store,
      registry,
      clock: createManualClock(START_ISO),
      ulid: createUlid(),
      writer: createWriterQueue({ waitLimitMs: 5000 }),
      notifyHook: () => undefined,
      logger: createLogger({ sink: () => {} }),
    });
    const published = [];
    repo.onCommit((commit) => published.push(commit));

    const running = repo.transact(async (tx) => {
      tx.emit({ collection: 'widgets', id: existing.id, op: 'updated' });
      await tx.insert('gadgets', gadget(tx.allocateId('GAD')));
    }, userOpts());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(published).toEqual([]);

    releaseWrite();
    await running;
    expect(published).toHaveLength(1);
    const refs = published[0].changes.map(({ collection, id, version, op }) => ({ collection, id, version, op }));
    expect(refs).toContainEqual({ collection: 'widgets', id: existing.id, version: 3, op: 'updated' });
    expect(refs.filter((r) => r.collection === 'gadgets')).toHaveLength(1);
  });
});

describe('route conformance of record actions', () => {
  // A conformance rule each component's handlers keep (DATA-REPO-014): every
  // registered record action passes the request's baseVersion to tx.update of
  // the primary record, so a stale baseVersion fails with StaleVersion even
  // when the handler is called directly. In 2a the fixture is the only
  // component with record actions; each later component adds its inputs here.
  const VALID_INPUTS = {
    'widgets.update': { name: 'Renamed by the conformance check' },
    'widgets.addNote': { text: 'Conformance note.' },
    'widgets.softDelete': { reason: 'Conformance check.' },
    'widgets.transition': { to: 'active' },
  };
  const RECORD_FOR = {
    'widgets.restore': (w) => ({ ...w, deleted: { atIso: START_ISO, byUserId: null, reason: 'Deleted for the check' } }),
  };

  // @spec DATA-REPO-014
  it('every registered record action of the assembled components passes baseVersion for the primary record', async () => {
    const registry = createRegistry();
    for (const c of [dataComponent, createFixtureComponent({ evaluationsStub: true })]) c.register(registry);
    const recordActions = registry.actions().filter((a) => a.kind === 'record');
    const covered = recordActions.map((a) => `${a.collection}.${a.name}`);
    expect(covered.sort()).toEqual([...Object.keys(VALID_INPUTS), 'widgets.restore'].sort());

    for (const action of recordActions) {
      const label = `${action.collection}.${action.name}`;
      const stored = buildWidget({ version: 4 });
      const record = (RECORD_FOR[label] ?? ((w) => w))(stored);
      const { repo } = await buildRepoOnly({ document: docWith({ widgets: [record] }) });
      const input = { ...(VALID_INPUTS[label] ?? {}), baseVersion: 3 };
      const error = await rejectionOf(
        repo.transact((tx) => action.handler(tx, { input, record: tx.get('widgets', record.id), targetId: record.id, actor: buildStubActor(ADMIN) }), userOpts({ actor: buildStubActor(ADMIN) })),
      );
      expect(error, `${label} must pass the stale baseVersion to tx.update`).toBeInstanceOf(StaleVersion);
      expect(repo.get('widgets', record.id).version).toBe(4);
    }
  });
});
