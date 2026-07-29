// Repository interface tests (sub-slice 2a, data-platform design: Repository
// interface, Writer queue and commit). Built on buildRepoOnly (memory store,
// manual clock, seeded ULID randomness) with the fixture component's
// `widgets`, `gadgets` and `evaluations` stub collections.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - repo.get, repo.list, repo.storeRev, repo.storeOrigin may be sync or
//     async; every call is awaited.
//   - repo.list and tx.list resolve to arrays.
//   - repo.onCommit(listener) calls listener with the commit's published
//     payload; tests only look for the record ID in it.
//   - a user actor is IAM's Actor shape (buildStubActor); a job actor is
//     { system: true, jobName }.
//   - registry.actionFor(collection, name) returns the registered action with
//     its `handler`.
// Test data only: no record holds PHI.

import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { createMemoryStore } from '../../../server/repo/memory-store.js';
import { createRepository, StaleVersion } from '../../../server/repo/repository.js';
import { createUlid } from '../../../server/repo/ulid.js';
import { createWriterQueue } from '../../../server/repo/writer-queue.js';

import { expectDeepFrozen } from '../../helpers/server/assertions.js';
import { buildStubActor, createFixtureComponent, createStubNotify } from '../../helpers/server/fixture-component.js';
import {
  buildDocument,
  buildWidget,
  nextTestId,
  resetBuilderIds,
  TEST_PROGRAM_CODE,
  TEST_USER,
} from '../../helpers/server/record-builders.js';
import { seededUlidRandom, ulidTimeOf } from '../../helpers/server/seeded-random.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO, START_MS } from '../../helpers/server/timings.js';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const QAS = TEST_USER.qas;
const QA_LEAD = TEST_USER.qaLead;
const JOB_ACTOR = Object.freeze({ system: true, jobName: 'fixture.tick' });

// ---------------------------------------------------------------------------
// Local helpers

function userOpts(overrides = {}) {
  return { actor: buildStubActor(QAS), source: 'user', requestId: 'req-repo-1', ...overrides };
}

function jobOpts(overrides = {}) {
  return { actor: JOB_ACTOR, source: 'job', ...overrides };
}

function isoOf(now) {
  if (typeof now === 'number') return new Date(now).toISOString();
  if (now instanceof Date) return now.toISOString();
  return String(now);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function rejectionOf(promise) {
  return Promise.resolve(promise).then(
    () => null,
    (error) => error,
  );
}

function docWith(widgets = [], extra = {}) {
  return buildDocument({ widgets, ...extra }, { evaluations: true });
}

let codeSeq = 0;

/** Inserts a valid widget through tx and returns its ID. */
async function insertWidget(tx, overrides = {}, options = undefined) {
  codeSeq += 1;
  const id = await tx.allocateId('WID');
  await tx.insert(
    'widgets',
    {
      id,
      deleted: null,
      code: `C${String(codeSeq).padStart(3, '0')}`,
      name: `Repository widget ${codeSeq}`,
      status: 'draft',
      programCode: TEST_PROGRAM_CODE,
      parentWidgetId: null,
      tags: [],
      notes: [],
      stages: [],
      ...overrides,
    },
    options,
  );
  return id;
}

/** Reads a record in tx and returns a mutable copy. */
async function editable(tx, collection, id) {
  return structuredClone(await tx.get(collection, id));
}

function idsOf(records) {
  return records.map((r) => r.id).sort();
}

/**
 * A store that behaves like `inner` except for `write`, whatever the shape of
 * the memory store object (closure factory or class instance).
 */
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
 * A repository on a wrapped memory store, for tests that need to observe or
 * hold the store write. wrapStore(inner) returns the store passed to
 * createRepository.
 */
async function buildRepoOnStore(wrapStore, { document } = {}) {
  const fixture = createFixtureComponent({ evaluationsStub: true });
  const notify = createStubNotify();
  const registry = createRegistry();
  for (const component of [dataComponent, fixture]) component.register(registry);
  const inner = createMemoryStore(document ?? docWith());
  const store = wrapStore(inner);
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
  return { repo, registry, clock, inner, store, notify };
}

async function serverSourceFiles() {
  const serverDir = join(PROJECT_ROOT, 'server');
  const entries = await readdir(serverDir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /\.(c|m)?js$/.test(e.name))
    .map((e) => relative(serverDir, join(e.parentPath ?? e.path, e.name)).split(sep).join('/'))
    .filter((rel) => !rel.startsWith('archive/') && rel !== 'index.cjs')
    .sort();
}

beforeEach(() => {
  resetBuilderIds();
});

// ---------------------------------------------------------------------------

describe('repository as the only store access', () => {
  // @spec DATA-REPO-001
  it('no server module outside server/repo/ and the server.js wiring creates a store or runs a unit of work', async () => {
    const files = await serverSourceFiles();
    expect(files).toContain('repo/repository.js');
    const offenders = [];
    for (const rel of files) {
      if (rel.startsWith('repo/') || rel === 'server.js') continue;
      const text = await readFile(join(PROJECT_ROOT, 'server', rel), 'utf8');
      if (/\b(createJsonStore|createMemoryStore|beginTransaction|commitTransaction)\b/.test(text)) offenders.push(rel);
      if (/from\s+['"][^'"]*repo\/(unit-of-work|memory-store)\.js['"]/.test(text)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  // @spec DATA-REPO-001, DATA-REPO-003
  it('hands out committed records that callers cannot write through', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    const got = await repo.get('widgets', w.id);
    expect(() => {
      got.name = 'Written around the repository';
    }).toThrow(TypeError);
    expect((await repo.get('widgets', w.id)).name).toBe(w.name);
  });
});

describe('repo.get', () => {
  // @spec DATA-REPO-003
  it('returns the committed record deep-frozen, or null when it does not exist', async () => {
    const w = buildWidget({
      notes: [{ id: nextTestId('WNT'), text: 'First note', atIso: START_ISO, byUserId: null }],
      tags: ['alpha'],
    });
    const { repo } = await buildRepoOnly({ document: docWith([w]) });

    const got = await repo.get('widgets', w.id);
    expect(got).toEqual(w);
    expectDeepFrozen(got);
    expect(await repo.get('widgets', nextTestId('WID'))).toBeNull();
  });

  // @spec DATA-REPO-003, DATA-WRITE-006
  it('returns the committed record, never a running transaction draft', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    const entered = deferred();
    const gate = deferred();
    const running = repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.name = 'Draft only';
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
      entered.resolve();
      await gate.promise;
    }, userOpts());

    await entered.promise;
    const during = await repo.get('widgets', w.id);
    expect(during.name).toBe(w.name);
    expect(during.version).toBe(1);

    gate.resolve();
    await running;
    const after = await repo.get('widgets', w.id);
    expect(after.name).toBe('Draft only');
    expect(after.version).toBe(2);
  });
});

describe('committed snapshot and lock-free reads', () => {
  // @spec DATA-WRITE-001
  it('holds the committed state as an immutable snapshot that a later commit replaces, never mutates', async () => {
    const w = buildWidget({ tags: ['one'] });
    const { repo } = await buildRepoOnly({ document: docWith([w]) });

    const before = await repo.get('widgets', w.id);
    expect(() => {
      before.name = 'Mutated';
    }).toThrow(TypeError);
    expect(() => {
      before.tags.push('two');
    }).toThrow(TypeError);

    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.name = 'Renamed';
      next.tags = ['one', 'two'];
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
    }, userOpts());

    expect(before.name).toBe(w.name);
    expect(before.tags).toEqual(['one']);
    expect(before.version).toBe(1);
    const after = await repo.get('widgets', w.id);
    expect(after).not.toBe(before);
    expect(after).toMatchObject({ name: 'Renamed', tags: ['one', 'two'], version: 2 });
  });

  // @spec DATA-WRITE-002
  it('serves get and list from the committed snapshot while a transaction holds the writer', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    const entered = deferred();
    const gate = deferred();
    const running = repo.transact(async (tx) => {
      await insertWidget(tx);
      entered.resolve();
      await gate.promise;
    }, userOpts());

    await entered.promise;
    const readWhileHeld = Promise.all([repo.get('widgets', w.id), repo.list('widgets', {})]);
    const timeout = new Promise((resolve) => setTimeout(() => resolve('blocked'), 1000));
    const outcome = await Promise.race([readWhileHeld, timeout]);
    expect(outcome).not.toBe('blocked');
    const [one, list] = outcome;
    expect(one.id).toBe(w.id);
    expect(idsOf(list)).toEqual([w.id]);

    gate.resolve();
    await running;
    expect(await repo.list('widgets', {})).toHaveLength(2);
  });

  // @spec DATA-WRITE-006
  it('runs the handler against a draft copied from the committed snapshot', async () => {
    const w = buildWidget({ tags: ['committed'] });
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    let seenInTx = null;
    await repo.transact(async (tx) => {
      seenInTx = structuredClone(await tx.get('widgets', w.id));
    }, userOpts());
    expect(seenInTx).toEqual(w);
  });
});

describe('repo.list and tx.list with named query objects', () => {
  function listFixture() {
    const a = buildWidget({ status: 'draft', programCode: 'HAVEN' });
    const b = buildWidget({ status: 'active', programCode: 'HAVEN' });
    const c = buildWidget({ status: 'active', programCode: 'OTHER' });
    const d = buildWidget({
      status: 'draft',
      programCode: 'HAVEN',
      version: 2,
      deleted: { atIso: START_ISO, byUserId: QAS.id, reason: 'Entered twice' },
    });
    return { a, b, c, d, document: docWith([a, b, c, d]) };
  }

  // @spec DATA-REPO-004
  it('filters by ids, programCodes, status and includeDeleted', async () => {
    const { a, b, c, d, document } = listFixture();
    const { repo } = await buildRepoOnly({ document });

    expect(idsOf(await repo.list('widgets', {}))).toEqual(idsOf([a, b, c]));
    expect(idsOf(await repo.list('widgets', { includeDeleted: true }))).toEqual(idsOf([a, b, c, d]));
    expect(idsOf(await repo.list('widgets', { ids: [a.id, c.id] }))).toEqual(idsOf([a, c]));
    expect(idsOf(await repo.list('widgets', { programCodes: ['OTHER'] }))).toEqual([c.id]);
    expect(idsOf(await repo.list('widgets', { status: 'active' }))).toEqual(idsOf([b, c]));
    expect(idsOf(await repo.list('widgets', { programCodes: ['HAVEN'], status: 'draft', includeDeleted: true }))).toEqual(
      idsOf([a, d]),
    );
  });

  // @spec DATA-REPO-004
  it('serves tx.list through the same named query objects', async () => {
    const { a, b, c, d, document } = listFixture();
    const { repo } = await buildRepoOnly({ document });
    const seen = {};
    await repo.transact(async (tx) => {
      seen.all = idsOf(await tx.list('widgets', {}));
      seen.withDeleted = idsOf(await tx.list('widgets', { includeDeleted: true }));
      seen.byIds = idsOf(await tx.list('widgets', { ids: [b.id, d.id], includeDeleted: true }));
      seen.byProgram = idsOf(await tx.list('widgets', { programCodes: ['HAVEN'] }));
    }, userOpts());
    expect(seen.all).toEqual(idsOf([a, b, c]));
    expect(seen.withDeleted).toEqual(idsOf([a, b, c, d]));
    expect(seen.byIds).toEqual(idsOf([b, d]));
    expect(seen.byProgram).toEqual(idsOf([a, b]));
  });
});

describe('repo.transact options and the transaction clock', () => {
  // @spec DATA-REPO-005, DATA-WRITE-022
  it('reads tx.now when the transaction acquires the writer, never when it is queued', async () => {
    const { repo, clock } = await buildRepoOnly({ writerWaitLimitMs: 5000 });
    const entered = deferred();
    const gate = deferred();
    const seen = {};

    const first = repo.transact(async (tx) => {
      seen.firstNow = isoOf(tx.now);
      seen.firstId = await insertWidget(tx);
      entered.resolve();
      await gate.promise;
    }, userOpts());
    await entered.promise;

    const second = repo.transact(async (tx) => {
      seen.secondNow = isoOf(tx.now);
      seen.secondId = await insertWidget(tx);
    }, userOpts());
    clock.advance(5000);
    gate.resolve();
    await Promise.all([first, second]);

    const laterIso = new Date(START_MS + 5000).toISOString();
    expect(seen.firstNow).toBe(START_ISO);
    expect(seen.secondNow).toBe(laterIso);
    expect((await repo.get('widgets', seen.firstId)).createdAtIso).toBe(START_ISO);
    expect((await repo.get('widgets', seen.secondId)).createdAtIso).toBe(laterIso);
    expect(ulidTimeOf(seen.firstId)).toBe(START_MS);
    expect(ulidTimeOf(seen.secondId)).toBe(START_MS + 5000);
    expect(seen.secondId > seen.firstId).toBe(true);
  });

  // @spec DATA-WRITE-022
  it('keeps commit times and ULIDs non-decreasing in storeRev order across queued transactions', async () => {
    const { repo, clock } = await buildRepoOnly({ writerWaitLimitMs: 5000 });
    const order = [];
    const runs = [];
    for (let i = 0; i < 5; i += 1) {
      runs.push(
        repo.transact(async (tx) => {
          const id = await insertWidget(tx);
          order.push({ id, nowIso: isoOf(tx.now) });
          clock.advance(250);
        }, userOpts()),
      );
    }
    await Promise.all(runs);
    expect(await repo.storeRev()).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i].nowIso >= order[i - 1].nowIso).toBe(true);
      expect(order[i].id > order[i - 1].id).toBe(true);
      expect(ulidTimeOf(order[i].id)).toBeGreaterThanOrEqual(ulidTimeOf(order[i - 1].id));
    }
  });

  // @spec DATA-REPO-005
  it('takes tx.now from the clock passed to transact, such as the seed simulated clock', async () => {
    const { repo } = await buildRepoOnly();
    const seedClock = createManualClock('2026-07-01T09:30:00.000Z');
    let id = null;
    let nowIso = null;
    await repo.transact(async (tx) => {
      nowIso = isoOf(tx.now);
      id = await insertWidget(tx);
    }, userOpts({ source: 'seed', requestId: 'seed-1-1', clock: seedClock }));
    expect(nowIso).toBe('2026-07-01T09:30:00.000Z');
    const record = await repo.get('widgets', id);
    expect(record.createdAtIso).toBe('2026-07-01T09:30:00.000Z');
    expect(record.updatedAtIso).toBe('2026-07-01T09:30:00.000Z');
  });

  // @spec DATA-REPO-005
  it('accepts the sources user, job, seed and system and refuses any other', async () => {
    const { repo } = await buildRepoOnly();
    const sources = [];
    await repo.transact(async (tx) => sources.push(tx.source), userOpts());
    await repo.transact(async (tx) => sources.push(tx.source), jobOpts());
    await repo.transact(async (tx) => sources.push(tx.source), userOpts({ source: 'seed', requestId: 'seed-1-2' }));
    await repo.transact(async (tx) => sources.push(tx.source), { actor: { system: true, jobName: null }, source: 'system' });
    expect(sources).toEqual(['user', 'job', 'seed', 'system']);

    let ran = false;
    const error = await rejectionOf(
      repo.transact(async () => {
        ran = true;
      }, userOpts({ source: 'robot' })),
    );
    expect(error).toBeInstanceOf(Error);
    expect(ran).toBe(false);
  });
});

describe('transaction context fields', () => {
  // @spec DATA-REPO-019
  it('exposes tx.actor, tx.source and tx.requestId as given, with tx.jobName null for a user transaction', async () => {
    const { repo } = await buildRepoOnly();
    const actor = buildStubActor(QA_LEAD);
    let seen = null;
    await repo.transact(async (tx) => {
      seen = { actor: tx.actor, source: tx.source, requestId: tx.requestId, jobName: tx.jobName };
    }, { actor, source: 'user', requestId: 'req-ctx-7' });
    expect(seen.actor).toEqual(actor);
    expect(seen.source).toBe('user');
    expect(seen.requestId).toBe('req-ctx-7');
    expect(seen.jobName).toBeNull();
  });

  // @spec DATA-REPO-019
  it('sets tx.jobName from the job actor and tx.requestId to null when a job transaction has none', async () => {
    const { repo } = await buildRepoOnly();
    let seen = null;
    await repo.transact(async (tx) => {
      seen = { actor: tx.actor, source: tx.source, requestId: tx.requestId, jobName: tx.jobName };
    }, jobOpts());
    expect(seen).toEqual({ actor: JOB_ACTOR, source: 'job', requestId: null, jobName: 'fixture.tick' });
  });

  // @spec DATA-REPO-019
  it('carries the triggering request ID on a pre-action activation and the seed step ID on a seed transaction', async () => {
    const { repo } = await buildRepoOnly();
    const seen = [];
    await repo.transact(async (tx) => {
      seen.push({ requestId: tx.requestId, jobName: tx.jobName, source: tx.source });
    }, { actor: { system: true, jobName: 'sla.activations' }, source: 'job', requestId: 'req-trigger-9' });
    await repo.transact(async (tx) => {
      seen.push({ requestId: tx.requestId, jobName: tx.jobName, source: tx.source });
    }, { actor: buildStubActor(QAS), source: 'seed', requestId: 'seed-1-12' });
    expect(seen).toEqual([
      { requestId: 'req-trigger-9', jobName: 'sla.activations', source: 'job' },
      { requestId: 'seed-1-12', jobName: null, source: 'seed' },
    ]);
  });
});

describe('reads inside a transaction', () => {
  // @spec DATA-REPO-006
  it('tx.get and tx.list return the transaction own uncommitted inserts and updates', async () => {
    const w = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    const seen = {};
    await repo.transact(async (tx) => {
      const newId = await insertWidget(tx, { name: 'Inserted in this transaction' });
      seen.newId = newId;
      seen.getNew = (await tx.get('widgets', newId))?.name ?? null;
      seen.listIds = idsOf(await tx.list('widgets', {}));
      seen.byIds = idsOf(await tx.list('widgets', { ids: [newId] }));

      const next = await editable(tx, 'widgets', w.id);
      next.name = 'Updated in this transaction';
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
      seen.getUpdated = (await tx.get('widgets', w.id)).name;
      seen.listNames = (await tx.list('widgets', { ids: [w.id] })).map((r) => r.name);
    }, userOpts());

    expect(seen.getNew).toBe('Inserted in this transaction');
    expect(seen.listIds).toEqual([seen.newId, w.id].sort());
    expect(seen.byIds).toEqual([seen.newId]);
    expect(seen.getUpdated).toBe('Updated in this transaction');
    expect(seen.listNames).toEqual(['Updated in this transaction']);
  });
});

describe('tx.insert', () => {
  // @spec DATA-REPO-007
  it('returns a provisional record with the handler content and no envelope stamped until commit', async () => {
    const { repo } = await buildRepoOnly();
    let provisional = null;
    let id = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('GAD');
      provisional = structuredClone(await tx.insert('gadgets', { id, name: 'Provisional gadget', widgetId: null }));
    }, userOpts());

    expect(provisional).toMatchObject({ id, name: 'Provisional gadget', widgetId: null });
    expect(provisional.version).toBeUndefined();
    expect(provisional.createdAtIso).toBeUndefined();
    expect(provisional.createdByUserId).toBeUndefined();
    expect(provisional.updatedAtIso).toBeUndefined();
    expect(provisional.updatedByUserId).toBeUndefined();

    expect(await repo.get('gadgets', id)).toEqual({
      id,
      name: 'Provisional gadget',
      widgetId: null,
      version: 1,
      createdAtIso: START_ISO,
      createdByUserId: QAS.id,
      updatedAtIso: START_ISO,
      updatedByUserId: QAS.id,
    });
  });
});

describe('tx.update', () => {
  // @spec DATA-REPO-008
  it('replaces the whole record with nextRecord, so a key left out of nextRecord is gone', async () => {
    const { repo } = await buildRepoOnly();
    let id = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('evaluation');
      await tx.insert('evaluations', { id, status: 'draft', programCode: TEST_PROGRAM_CODE, scratchNote: 'Removed by the next update' });
    }, userOpts());
    expect((await repo.get('evaluations', id)).scratchNote).toBe('Removed by the next update');

    await repo.transact(async (tx) => {
      const { scratchNote, ...rest } = await editable(tx, 'evaluations', id);
      await tx.update('evaluations', id, { ...rest, status: 'submitted' }, { baseVersion: 1 });
    }, userOpts());

    const after = await repo.get('evaluations', id);
    expect(after).not.toHaveProperty('scratchNote');
    expect(after).toMatchObject({ id, status: 'submitted', programCode: TEST_PROGRAM_CODE, version: 2 });
  });

  // @spec DATA-REPO-009
  it('throws StaleVersion when baseVersion differs from the stored version, and nothing is committed', async () => {
    const w = buildWidget({ version: 2 });
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    const revBefore = await repo.storeRev();

    const error = await rejectionOf(
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.name = 'Stale rename';
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(StaleVersion);
    expect(await repo.storeRev()).toBe(revBefore);
    expect(await repo.get('widgets', w.id)).toEqual(w);
  });

  // @spec DATA-REPO-009
  it('accepts a baseVersion equal to the stored version', async () => {
    const w = buildWidget({ version: 4 });
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.name = 'Current rename';
      await tx.update('widgets', w.id, next, { baseVersion: 4 });
    }, userOpts());
    expect(await repo.get('widgets', w.id)).toMatchObject({ name: 'Current rename', version: 5 });
  });

  // @spec DATA-REPO-010
  it('applies an update without baseVersion to the version read inside the transaction', async () => {
    const w = buildWidget({ version: 3 });
    const g = buildWidget({ version: 7 });
    const { repo } = await buildRepoOnly({ document: docWith([w, g]) });
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.tags = ['side-effect'];
      await tx.update('widgets', w.id, next);
      const other = await editable(tx, 'widgets', g.id);
      other.tags = ['side-effect-empty-options'];
      await tx.update('widgets', g.id, other, {});
    }, userOpts());
    expect(await repo.get('widgets', w.id)).toMatchObject({ tags: ['side-effect'], version: 4 });
    expect(await repo.get('widgets', g.id)).toMatchObject({ tags: ['side-effect-empty-options'], version: 8 });
  });

  // @spec DATA-CONC-005, DATA-REPO-010
  it('writes a side-effect record at its current version, without STALE_VERSION, after another commit changed it', async () => {
    const primary = buildWidget({ name: 'Primary' });
    const sideEffect = buildWidget({ name: 'Side effect', tags: [] });
    const { repo } = await buildRepoOnly({ document: docWith([primary, sideEffect]), writerWaitLimitMs: 5000 });
    const entered = deferred();
    const gate = deferred();

    // Another user's commit to the side-effect record holds the writer.
    const other = repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', sideEffect.id);
      next.tags = ['from-other-user'];
      await tx.update('widgets', sideEffect.id, next, { baseVersion: 1 });
      entered.resolve();
      await gate.promise;
    }, userOpts({ actor: buildStubActor(QA_LEAD), requestId: 'req-other' }));
    await entered.promise;

    // The action was sent when the side-effect record was at version 1.
    const action = repo.transact(async (tx) => {
      const p = await editable(tx, 'widgets', primary.id);
      p.name = 'Primary changed';
      await tx.update('widgets', primary.id, p, { baseVersion: 1 });
      const s = await editable(tx, 'widgets', sideEffect.id);
      s.tags = [...s.tags, 'from-action'];
      await tx.update('widgets', sideEffect.id, s);
    }, userOpts({ requestId: 'req-action' }));
    gate.resolve();

    await other;
    expect(await rejectionOf(action)).toBeNull();
    expect(await repo.get('widgets', primary.id)).toMatchObject({ name: 'Primary changed', version: 2 });
    expect(await repo.get('widgets', sideEffect.id)).toMatchObject({ tags: ['from-other-user', 'from-action'], version: 3 });
  });

  // @spec DATA-REPO-014, DATA-REPO-009
  it('a route handler passes the primary record baseVersion to tx.update, so a stale request fails', async () => {
    const w = buildWidget({ version: 2 });
    const { repo, registry } = await buildRepoOnly({ document: docWith([w]) });
    const update = registry.actionFor('widgets', 'update');
    const actor = buildStubActor(QAS);

    const stale = await rejectionOf(
      repo.transact((tx) => update.handler(tx, { input: { baseVersion: 1, name: 'Stale rename' }, targetId: w.id, actor }), userOpts()),
    );
    expect(stale).toBeInstanceOf(StaleVersion);
    expect((await repo.get('widgets', w.id)).name).toBe(w.name);

    await repo.transact((tx) => update.handler(tx, { input: { baseVersion: 2, name: 'Fresh rename' }, targetId: w.id, actor }), userOpts());
    expect(await repo.get('widgets', w.id)).toMatchObject({ name: 'Fresh rename', version: 3 });
  });
});

describe('a handler that throws', () => {
  // @spec DATA-WRITE-007
  it('aborts the transaction, writes nothing and discards the draft with its sequence advance', async () => {
    const w = buildWidget();
    let writes = 0;
    let armed = false;
    const { repo, inner } = await buildRepoOnStore(
      (store) =>
        withWrite(store, async (document) => {
          if (armed) writes += 1;
          return store.write(document);
        }),
      { document: docWith([w]) },
    );
    const published = [];
    repo.onCommit((payload) => published.push(payload));
    const revBefore = await repo.storeRev();
    const docBefore = structuredClone(await inner.load());
    armed = true;

    const failure = new Error('Simulated handler failure.');
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.name = 'Never committed';
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
        await insertWidget(tx);
        const id = await tx.allocateId('evaluation');
        await tx.insert('evaluations', { id, status: 'draft', programCode: TEST_PROGRAM_CODE });
        throw failure;
      }, userOpts()),
    );

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Simulated handler failure.');
    expect(writes).toBe(0);
    expect(published).toEqual([]);
    expect(await repo.storeRev()).toBe(revBefore);
    expect(await inner.load()).toEqual(docBefore);
    expect(await repo.get('widgets', w.id)).toEqual(w);

    let nextEvaluationId = null;
    await repo.transact(async (tx) => {
      nextEvaluationId = await tx.allocateId('evaluation');
      await tx.insert('evaluations', { id: nextEvaluationId, status: 'draft', programCode: TEST_PROGRAM_CODE });
    }, userOpts());
    expect(nextEvaluationId).toBe('EV-1001');
  });
});

describe('tx.emit and commit publication', () => {
  // @spec DATA-REPO-011
  it('publishes an emitted change ref only after the store write is durable', async () => {
    let armed = false;
    const writeStarted = deferred();
    const writeGate = deferred();
    const { repo } = await buildRepoOnStore((inner) =>
      withWrite(inner, async (document) => {
        if (armed) {
          writeStarted.resolve();
          await writeGate.promise;
        }
        return inner.write(document);
      }),
    );
    const published = [];
    repo.onCommit((payload) => published.push(payload));

    let id = null;
    let publishedInsideHandler = null;
    armed = true;
    const running = repo.transact(async (tx) => {
      id = await insertWidget(tx);
      tx.emit({ collection: 'widgets', id, version: 1 });
      publishedInsideHandler = published.length;
    }, userOpts());

    await writeStarted.promise;
    expect(publishedInsideHandler).toBe(0);
    expect(published).toHaveLength(0);

    writeGate.resolve();
    await running;
    expect(published).toHaveLength(1);
    expect(JSON.stringify(published[0])).toContain(id);
  });

  // @spec DATA-REPO-011
  it('never publishes a change ref from a transaction that aborts or whose store write fails', async () => {
    let failWrites = false;
    const { repo } = await buildRepoOnStore((inner) =>
      withWrite(inner, async (document) => {
        if (failWrites) throw Object.assign(new Error('Simulated disk failure.'), { code: 'ENOSPC' });
        return inner.write(document);
      }),
    );
    const published = [];
    repo.onCommit((payload) => published.push(payload));

    const aborted = await rejectionOf(
      repo.transact(async (tx) => {
        const id = await insertWidget(tx);
        tx.emit({ collection: 'widgets', id, version: 1 });
        throw new Error('Simulated handler failure.');
      }, userOpts()),
    );
    expect(aborted).toBeInstanceOf(Error);

    failWrites = true;
    const failed = await rejectionOf(
      repo.transact(async (tx) => {
        const id = await insertWidget(tx);
        tx.emit({ collection: 'widgets', id, version: 1 });
      }, userOpts()),
    );
    expect(failed).toBeInstanceOf(Error);
    expect(published).toEqual([]);
    expect(await repo.list('widgets', { includeDeleted: true })).toEqual([]);
  });
});

describe('repo.storeOrigin', () => {
  // @spec DATA-REPO-018
  it('returns meta.origin of a seeded store', async () => {
    const origin = { kind: 'seed', seed: 20261008, anchorIso: '2026-10-08T16:00:00.000Z', planVersion: 1 };
    const { repo } = await buildRepoOnly({ document: docWith([], { meta: { origin } }) });
    expect(await repo.storeOrigin()).toEqual(origin);
  });

  // @spec DATA-REPO-018
  it('returns null when the store has no origin', async () => {
    const { repo } = await buildRepoOnly({ document: docWith([], { meta: { origin: null } }) });
    expect(await repo.storeOrigin()).toBeNull();
    const { repo: fresh } = await buildRepoOnly();
    expect(await fresh.storeOrigin()).toBeNull();
  });
});
