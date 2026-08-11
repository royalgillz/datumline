// Memory store and new-store tests (sub-slice 2a, data-platform design:
// Repository interface, Document layout, Module Map `server/repo/memory-store.js`
// and `server/repo/migrations/index.js`).
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - a store's load() resolves to the store document and write(document)
//     replaces it; both stores offer the same functions.
//   - the settings singleton is the only element of an array under
//     `settings`, or the object under `settings` (settingsRecordOf below is
//     its one reader); the design does not fix which.
// Test data only: no record holds PHI.

import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { createJsonStore } from '../../../server/repo/json-store.js';
import { createMemoryStore, emptyDocument } from '../../../server/repo/memory-store.js';
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from '../../../server/repo/migrations/index.js';
import { createRepository } from '../../../server/repo/repository.js';
import { createUlid } from '../../../server/repo/ulid.js';
import { createWriterQueue } from '../../../server/repo/writer-queue.js';

import { buildStubActor, createFixtureComponent, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument, TEST_PROGRAM_CODE, TEST_STORE_EPOCH, TEST_USER } from '../../helpers/server/record-builders.js';
import { seededUlidRandom } from '../../helpers/server/seeded-random.js';
import { makeTempStoreDir, readStoreFile, writeStoreFile } from '../../helpers/server/temp-store.js';
import { dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const ENVELOPE_KEYS = ['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId'];
const META_KEYS = ['storeEpoch', 'createdAtIso', 'lastCommitAtIso', 'organizationId', 'origin'];

// ---------------------------------------------------------------------------
// Local helpers

function freshEmpty() {
  return emptyDocument({ storeEpoch: TEST_STORE_EPOCH, nowIso: START_ISO });
}

function settingsRecordOf(document) {
  const value = document.settings;
  if (Array.isArray(value)) {
    expect(value).toHaveLength(1);
    return value[0];
  }
  return value;
}

function functionNamesOf(store) {
  const names = new Set();
  for (let o = store; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const name of Object.getOwnPropertyNames(o)) {
      if (name !== 'constructor' && typeof store[name] === 'function') names.add(name);
    }
  }
  return [...names].sort();
}

async function repositoryOn(store) {
  const registry = createRegistry();
  for (const component of [dataComponent, createFixtureComponent({ evaluationsStub: true })]) component.register(registry);
  return createRepository({
    store,
    registry,
    clock: createManualClock(START_ISO),
    ulid: createUlid({ random: seededUlidRandom(1) }),
    writer: createWriterQueue({ waitLimitMs: 5000 }),
    notifyHook: createStubNotify().notify,
    logger: createLogger({ sink: () => {} }),
  });
}

async function commitSampleWidget(repo) {
  let id = null;
  await repo.transact(async (tx) => {
    id = await tx.allocateId('WID');
    await tx.insert('widgets', {
      id,
      deleted: null,
      code: 'SAMPLE',
      name: 'Sample widget',
      status: 'draft',
      programCode: TEST_PROGRAM_CODE,
      parentWidgetId: null,
      tags: ['sample'],
      notes: [],
      stages: [],
    });
  }, { actor: buildStubActor(TEST_USER.qas), source: 'user', requestId: 'req-memory-1' });
  return id;
}

const cleanups = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()();
});

// ---------------------------------------------------------------------------

describe('memory store', () => {
  // @spec DATA-REPO-002
  it('offers the same functions as the JSON store', () => {
    const jsonStore = createJsonStore({ path: join(tmpdir(), 'groundline-never-written', 'data.json') });
    const memoryStore = createMemoryStore(buildDocument());
    const jsonNames = functionNamesOf(jsonStore);
    expect(jsonNames).toEqual(expect.arrayContaining(['load', 'write']));
    expect(functionNamesOf(memoryStore)).toEqual(expect.arrayContaining(jsonNames));
  });

  // @spec DATA-REPO-002
  it('loads the document it was created with and loads what was last written', async () => {
    const original = buildDocument();
    const store = createMemoryStore(structuredClone(original));
    expect(await store.load()).toEqual(original);

    const next = { ...structuredClone(original), storeRev: original.storeRev + 1 };
    await store.write(next);
    expect(await store.load()).toEqual(next);
  });

  // @spec DATA-REPO-002
  it('backs a repository exactly as the JSON store does', async () => {
    const temp = await makeTempStoreDir();
    cleanups.push(() => temp.cleanup());
    const start = buildDocument({}, { evaluations: true });
    await writeStoreFile(temp.dataPath, start);

    const memoryStore = createMemoryStore(structuredClone(start));
    const jsonStore = createJsonStore({ path: temp.dataPath });
    const memoryRepo = await repositoryOn(memoryStore);
    const jsonRepo = await repositoryOn(jsonStore);

    const memoryId = await commitSampleWidget(memoryRepo);
    const jsonId = await commitSampleWidget(jsonRepo);

    expect(memoryId).toBe(jsonId);
    expect(await memoryRepo.get('widgets', memoryId)).toEqual(await jsonRepo.get('widgets', jsonId));
    expect(await memoryRepo.storeRev()).toBe(await jsonRepo.storeRev());
    const fromMemory = await memoryStore.load();
    expect(fromMemory).toEqual(await readStoreFile(temp.dataPath));
    expect(fromMemory.storeRev).toBe(start.storeRev + 1);
    expect(fromMemory.widgets.map((w) => w.id)).toEqual([memoryId]);
  });
});

describe('emptyDocument', () => {
  // @spec DATA-STORE-002, DATA-MIGRATE-001
  it('creates a store at the current schemaVersion holding storeRev, meta, sequences, migrations and idempotencyRecords', () => {
    const doc = freshEmpty();
    expect(CURRENT_SCHEMA_VERSION).toBe(2); // slice 11 adds reportDefinitions (G274)
    expect(MIGRATIONS).toEqual([]);
    expect(doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(Number.isInteger(doc.storeRev) && doc.storeRev >= 0).toBe(true);
    expect(Object.keys(doc.meta).sort()).toEqual([...META_KEYS].sort());
    expect(doc.meta.storeEpoch).toBe(TEST_STORE_EPOCH);
    expect(doc.meta.createdAtIso).toBe(START_ISO);
    expect([null, START_ISO]).toContain(doc.meta.lastCommitAtIso);
    expect(doc.migrations).toEqual([]);
    expect(doc.idempotencyRecords).toEqual([]);
    expect(doc.auditEvents).toEqual([]);
  });

  // @spec DATA-STORE-010
  it('carries meta.organizationId', () => {
    const doc = freshEmpty();
    expect(typeof doc.meta.organizationId).toBe('string');
    expect(doc.meta.organizationId.length).toBeGreaterThan(0);
  });

  // @spec DATA-STORE-002, DATA-REPO-018
  it('has no origin, since only the seed generator gives a store one', () => {
    expect(freshEmpty().meta.origin).toBeNull();
  });

  // @spec DATA-ID-002
  it('starts the evaluation sequence at lastNumber 1000', () => {
    expect(freshEmpty().sequences).toEqual({ evaluation: { lastNumber: 1000 } });
  });

  // @spec DATA-STORE-027, DATA-ID-011
  it('inserts the settings singleton with ID settings, version 1 and no section saved', () => {
    const settings = settingsRecordOf(freshEmpty());
    expect(settings.id).toBe('settings');
    expect(settings.version).toBe(1);
    expect(Object.keys(settings).sort()).toEqual([...ENVELOPE_KEYS].sort());
    expect(settings).toEqual({
      id: 'settings',
      version: 1,
      createdAtIso: START_ISO,
      createdByUserId: null,
      updatedAtIso: START_ISO,
      updatedByUserId: null,
    });
  });

  // @spec DATA-STORE-005
  it('stores every instant as ISO 8601 UTC ending in Z', () => {
    const doc = emptyDocument({ storeEpoch: TEST_STORE_EPOCH, nowIso: '2026-12-31T23:59:59.999Z' });
    const settings = settingsRecordOf(doc);
    const instants = [doc.meta.createdAtIso, settings.createdAtIso, settings.updatedAtIso];
    if (doc.meta.lastCommitAtIso !== null) instants.push(doc.meta.lastCommitAtIso);
    for (const value of instants) expect(value).toMatch(ISO_Z);
    expect(doc.meta.createdAtIso).toBe('2026-12-31T23:59:59.999Z');
  });

  // @spec DATA-STORE-005
  it('stamps committed records with ISO 8601 UTC instants ending in Z', async () => {
    const repo = await repositoryOn(createMemoryStore(buildDocument({}, { evaluations: true })));
    const id = await commitSampleWidget(repo);
    const record = await repo.get('widgets', id);
    expect(record.createdAtIso).toMatch(ISO_Z);
    expect(record.updatedAtIso).toMatch(ISO_Z);
    expect(record.createdAtIso).toBe(START_ISO);
  });

  // @spec DATA-STORE-002
  it('returns a fresh document on every call', () => {
    const a = freshEmpty();
    const b = freshEmpty();
    expect(a).toEqual(b);
    a.sequences.evaluation.lastNumber = 5000;
    expect(freshEmpty().sequences.evaluation.lastNumber).toBe(1000);
  });
});
