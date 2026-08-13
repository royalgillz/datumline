// ID allocation tests (sub-slice 2a, data-platform design: ID formats,
// ID Allocation, Module Map `server/repo/ids.js`, `server/repo/ulid.js` and
// the shared `src/domain/ids.js`, Test seams > Randomness). Repository-level
// tests use buildRepoOnly (memory store, manual clock, seeded ULID randomness)
// with the fixture component and its `evaluations` stub collection.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - allocateId(document, kind, nowMs, ulid) advances the sequence in the
//     document it is given and returns the ID; createUlid(...).next(nowMs)
//     returns a bare 26-character ULID.
//   - registry.prefix throws when a prefix is already registered.
//   - ID_PREFIXES is an array (of prefixes or { prefix } entries), a Map or a
//     plain object keyed by prefix (prefixListOf below is its one reader).
//   - IntegrityViolation is thrown for a commit that breaks an invariant.
//   - store.load() on the memory store resolves to the committed document.
// Test data only: no record holds PHI.

import { beforeEach, describe, expect, it } from 'vitest';

import { createRegistry } from '../../../server/registry.js';
import { allocateId } from '../../../server/repo/ids.js';
import { IntegrityViolation } from '../../../server/repo/repository.js';
import { createUlid } from '../../../server/repo/ulid.js';
import { ID_PREFIXES, isEvaluationId, isPrefixedId, parseEvaluationNumber } from '../../../src/domain/ids.js';

import { buildStubActor, createFixtureComponent } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, resetBuilderIds, TEST_PROGRAM_CODE, TEST_USER } from '../../helpers/server/record-builders.js';
import { CROCKFORD, encodeBase32, isUlid, seededUlidRandom, ulidTimeOf } from '../../helpers/server/seeded-random.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO, START_MS } from '../../helpers/server/timings.js';

const QAS = TEST_USER.qas;
const ULID_BODY = '[0-7][0-9A-HJKMNP-TV-Z]{25}';

/** Every prefix registered in the design's ID formats table. */
const DESIGN_PREFIXES = Object.freeze([
  'USR', 'IDN', 'TKN', 'CN', 'RUB', 'FLG', 'ENT', 'SNP', 'VER', 'HIS', 'ATT', 'OWN', 'SOE', 'SLC', 'CAL',
  'BRC', 'SCR', 'BCS', 'SCH', 'RC', 'RCP', 'RCR', 'RCE', 'NOTIF', 'NLG', 'OBX', 'RPD', 'RPV', 'AUD', 'IDK',
]);

// ---------------------------------------------------------------------------
// Local helpers

function userOpts(overrides = {}) {
  return { actor: buildStubActor(QAS), source: 'user', requestId: 'req-ids-1', ...overrides };
}

function rejectionOf(promise) {
  return Promise.resolve(promise).then(
    () => null,
    (error) => error,
  );
}

function prefixedPattern(prefix) {
  return new RegExp(`^${prefix}-${ULID_BODY}$`);
}

function randomPartOf(ulid) {
  let value = 0n;
  for (const ch of ulid.slice(10)) value = value * 32n + BigInt(CROCKFORD.indexOf(ch));
  return value;
}

function zeroRandom(typedArray) {
  typedArray.fill(0);
  return typedArray;
}

function prefixListOf(prefixes) {
  if (prefixes instanceof Map) return [...prefixes.keys()];
  if (Array.isArray(prefixes)) return prefixes.map((p) => (typeof p === 'string' ? p : p.prefix));
  return Object.keys(prefixes);
}

function docWithSequence(lastNumber, extra = {}) {
  return buildDocument({ sequences: { evaluation: { lastNumber } }, ...extra }, { evaluations: true });
}

async function insertEvaluation(tx, collect) {
  const id = await tx.allocateId('evaluation');
  collect?.push(id);
  await tx.insert('evaluations', { id, status: 'draft', programCode: TEST_PROGRAM_CODE });
  return id;
}

beforeEach(() => {
  resetBuilderIds();
});

// ---------------------------------------------------------------------------

describe('evaluation IDs', () => {
  // @spec DATA-ID-001, DATA-ID-003
  it('allocateId("evaluation") sets lastNumber to lastNumber + 1 and returns EV-<new lastNumber>', () => {
    const document = docWithSequence(1000);
    const ulid = createUlid({ random: seededUlidRandom(1) });
    expect(allocateId(document, 'evaluation', START_MS, ulid)).toBe('EV-1001');
    expect(document.sequences.evaluation.lastNumber).toBe(1001);
    expect(allocateId(document, 'evaluation', START_MS, ulid)).toBe('EV-1002');
    expect(document.sequences.evaluation.lastNumber).toBe(1002);
  });

  // @spec DATA-ID-001
  it('formats the number as a decimal integer with no leading zeros', () => {
    const ulid = createUlid({ random: seededUlidRandom(1) });
    expect(allocateId(docWithSequence(99), 'evaluation', START_MS, ulid)).toBe('EV-100');
    expect(allocateId(docWithSequence(0), 'evaluation', START_MS, ulid)).toBe('EV-1');
    expect(allocateId(docWithSequence(1152), 'evaluation', START_MS, ulid)).toBe('EV-1153');
  });

  // @spec DATA-ID-001
  it('the shared ID validators accept EV-<n> and reject leading zeros and other shapes', () => {
    expect(isEvaluationId('EV-1001')).toBe(true);
    expect(isEvaluationId('EV-1')).toBe(true);
    for (const bad of ['EV-01001', 'EV-', 'EV-10a1', 'EV-1.5', 'ev-1001', 'EV1001', 'EV--1001', 'EVAL-1001']) {
      expect(isEvaluationId(bad), bad).toBe(false);
    }
    expect(parseEvaluationNumber('EV-1001')).toBe(1001);
    expect(parseEvaluationNumber('EV-1153')).toBe(1153);
  });

  // @spec DATA-ID-002, DATA-ID-003
  it('gives the first evaluation of a new store EV-1001 and commits the sequence advance with it', async () => {
    const { repo, store } = await buildRepoOnly();
    expect((await store.load()).sequences.evaluation.lastNumber).toBe(1000);
    const ids = [];
    await repo.transact((tx) => insertEvaluation(tx, ids), userOpts());
    await repo.transact((tx) => insertEvaluation(tx, ids), userOpts());
    expect(ids).toEqual(['EV-1001', 'EV-1002']);
    expect((await store.load()).sequences.evaluation.lastNumber).toBe(1002);
    expect(await repo.get('evaluations', 'EV-1001')).toMatchObject({ id: 'EV-1001', version: 1 });
    expect(await repo.get('evaluations', 'EV-1002')).toMatchObject({ id: 'EV-1002', version: 1 });
  });

  // @spec DATA-ID-004, DATA-WRITE-007
  it('discards the sequence advance of a transaction whose handler throws', async () => {
    const { repo, store } = await buildRepoOnly();
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        await insertEvaluation(tx);
        throw new Error('Simulated handler failure.');
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(Error);
    expect((await store.load()).sequences.evaluation.lastNumber).toBe(1000);
    const ids = [];
    await repo.transact((tx) => insertEvaluation(tx, ids), userOpts());
    expect(ids).toEqual(['EV-1001']);
  });

  // @spec DATA-ID-004
  it('discards the sequence advance of a create rejected by business validation', async () => {
    const { repo, registry } = await buildRepoOnly();
    const create = registry.actionFor('evaluations', 'create');
    const actor = buildStubActor(QAS);
    const error = await rejectionOf(
      repo.transact((tx) => create.handler(tx, { input: { programCode: TEST_PROGRAM_CODE, failAfterAllocate: true }, actor }), userOpts()),
    );
    expect(error).toMatchObject({ code: 'VALIDATION_FAILED', status: 422 });
    await repo.transact((tx) => create.handler(tx, { input: { programCode: TEST_PROGRAM_CODE }, actor }), userOpts());
    expect(await repo.get('evaluations', 'EV-1001')).toMatchObject({ id: 'EV-1001', status: 'draft' });
  });

  // @spec DATA-ID-004
  it('discards the sequence advance of a commit rejected by an invariant', async () => {
    const { repo, store } = await buildRepoOnly();
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        await insertEvaluation(tx);
        await tx.insert('gadgets', { id: 'GAD-not-a-ulid', name: 'Bad ID', widgetId: null });
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(IntegrityViolation);
    expect((await store.load()).sequences.evaluation.lastNumber).toBe(1000);
    expect(await repo.get('evaluations', 'EV-1001')).toBeNull();
  });

  // @spec DATA-ID-005
  it('never allocates the same EV-<n> twice under simultaneous creation', async () => {
    const { repo, store } = await buildRepoOnly({ writerWaitLimitMs: 30_000 });
    const ids = [];
    await Promise.all(Array.from({ length: 25 }, () => repo.transact((tx) => insertEvaluation(tx, ids), userOpts())));
    expect(new Set(ids).size).toBe(25);
    expect([...ids].sort((a, b) => parseInt(a.slice(3), 10) - parseInt(b.slice(3), 10))).toEqual(
      Array.from({ length: 25 }, (_, i) => `EV-${1001 + i}`),
    );
    const doc = await store.load();
    expect(doc.sequences.evaluation.lastNumber).toBe(1025);
    expect(doc.evaluations.map((e) => e.id).sort()).toEqual([...ids].sort());
  });

  // @spec DATA-ID-005
  it('continues the sequence when the store is opened again, never handing out a committed number', async () => {
    const first = await buildRepoOnly();
    for (let i = 0; i < 3; i += 1) await first.repo.transact((tx) => insertEvaluation(tx), userOpts());
    const committed = structuredClone(await first.store.load());

    const reopened = await buildRepoOnly({ document: committed, ulidRandom: seededUlidRandom(2) });
    const ids = [];
    await reopened.repo.transact((tx) => insertEvaluation(tx, ids), userOpts());
    expect(ids).toEqual(['EV-1004']);
  });
});

describe('prefixed IDs', () => {
  // @spec DATA-ID-012
  it('tx.allocateId("<PREFIX>") returns <PREFIX>-<ULID>', async () => {
    const { repo } = await buildRepoOnly();
    const ids = {};
    await repo.transact(async (tx) => {
      for (const prefix of ['WID', 'WNT', 'WST', 'GAD']) ids[prefix] = await tx.allocateId(prefix);
    }, userOpts());
    for (const [prefix, id] of Object.entries(ids)) {
      expect(id).toMatch(prefixedPattern(prefix));
      expect(isUlid(id.slice(prefix.length + 1))).toBe(true);
    }
  });

  // @spec DATA-ID-012
  it('allocateId builds <PREFIX>-<ULID> for any registered prefix', () => {
    const document = docWithSequence(1000);
    const ulid = createUlid({ random: seededUlidRandom(4) });
    for (const prefix of ['AUD', 'IDK', 'CN', 'NOTIF']) {
      expect(allocateId(document, prefix, START_MS, ulid)).toMatch(prefixedPattern(prefix));
    }
    expect(document.sequences.evaluation.lastNumber).toBe(1000);
  });

  // @spec DATA-ID-012
  it('the shared validator accepts only an upper-case prefix, a hyphen and a 26-character Crockford ULID', () => {
    const valid = '01JA4M2Q7X9K3T5V8B0C6D1E2F';
    expect(isPrefixedId(`CN-${valid}`, 'CN')).toBe(true);
    expect(isPrefixedId(`NOTIF-${valid}`, 'NOTIF')).toBe(true);
    const bad = [
      [`CN-${valid}`, 'RUB'],
      [`CN-${valid.slice(1)}`, 'CN'],
      [`CN-${valid}0`, 'CN'],
      [`CN${valid}`, 'CN'],
      [`cn-${valid}`, 'CN'],
      [`CN-01JA4M2Q7X9K3T5V8B0C6D1E2I`, 'CN'],
      [`CN-01JA4M2Q7X9K3T5V8B0C6D1E2L`, 'CN'],
      [`CN-01JA4M2Q7X9K3T5V8B0C6D1E2O`, 'CN'],
      [`CN-01JA4M2Q7X9K3T5V8B0C6D1E2U`, 'CN'],
      ['CN-', 'CN'],
    ];
    for (const [id, prefix] of bad) expect(isPrefixedId(id, prefix), `${id} as ${prefix}`).toBe(false);
  });

  // @spec DATA-ID-013
  it('builds the ULID from 48 bits of milliseconds and increments the 80 random bits within the same millisecond', () => {
    const ulid = createUlid({ random: seededUlidRandom(3) });
    const a = ulid.next(START_MS);
    const b = ulid.next(START_MS);
    const c = ulid.next(START_MS);
    for (const id of [a, b, c]) {
      expect(isUlid(id)).toBe(true);
      expect(id.slice(0, 10)).toBe(encodeBase32(START_MS, 10));
      expect(ulidTimeOf(id)).toBe(START_MS);
    }
    expect(randomPartOf(b)).toBe(randomPartOf(a) + 1n);
    expect(randomPartOf(c)).toBe(randomPartOf(b) + 1n);
    expect(a < b && b < c).toBe(true);

    const d = ulid.next(START_MS + 1);
    expect(ulidTimeOf(d)).toBe(START_MS + 1);
    expect(d > c).toBe(true);
  });

  // @spec DATA-ID-013
  it('takes the ULID milliseconds from the transaction clock and stays monotonic across transactions', async () => {
    const { repo, clock } = await buildRepoOnly();
    const ids = [];
    await repo.transact(async (tx) => {
      ids.push(await tx.allocateId('GAD'));
      ids.push(await tx.allocateId('GAD'));
    }, userOpts());
    await repo.transact(async (tx) => {
      ids.push(await tx.allocateId('GAD'));
    }, userOpts());
    clock.advance(2500);
    await repo.transact(async (tx) => {
      ids.push(await tx.allocateId('GAD'));
    }, userOpts());

    expect(ids.slice(0, 3).map(ulidTimeOf)).toEqual([START_MS, START_MS, START_MS]);
    expect(ulidTimeOf(ids[3])).toBe(START_MS + 2500);
    for (let i = 1; i < ids.length; i += 1) expect(ids[i] > ids[i - 1], `${ids[i]} after ${ids[i - 1]}`).toBe(true);
    expect(randomPartOf(ids[1].slice(4))).toBe(randomPartOf(ids[0].slice(4)) + 1n);
    expect(randomPartOf(ids[2].slice(4))).toBe(randomPartOf(ids[1].slice(4)) + 1n);
  });
});

describe('registered prefixes', () => {
  function assembledRegistry() {
    const registry = createRegistry();
    dataComponent.register(registry);
    createFixtureComponent({ evaluationsStub: true }).register(registry);
    return registry;
  }

  // @spec DATA-ID-014
  it('refuses a prefix that is already registered, whoever registers it again', () => {
    const registry = assembledRegistry();
    expect(() => registry.prefix('WID', { owner: 'OTHER', record: 'Another record type' })).toThrow();
    expect(() => registry.prefix('WID', { owner: 'FIXTURE', record: 'Fixture widget' })).toThrow();
    expect(() => registry.prefix('ZZT', { owner: 'OTHER', record: 'A new record type' })).not.toThrow();
    expect(() => registry.prefix('ZZT', { owner: 'OTHER', record: 'A new record type' })).toThrow();
  });

  // @spec DATA-ID-014
  it('lists every prefix of the design table exactly once in the shared ID module', () => {
    const prefixes = prefixListOf(ID_PREFIXES);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const prefix of DESIGN_PREFIXES) expect(prefixes, prefix).toContain(prefix);
    for (const prefix of prefixes) expect(prefix).toMatch(/^[A-Z]+$/);
  });

  // @spec DATA-ID-015
  it('registers AUD and IDK for the data platform, so no other component can take them', () => {
    const registry = assembledRegistry();
    expect(() => registry.prefix('AUD', { owner: 'FIXTURE', record: 'Not an audit event' })).toThrow();
    expect(() => registry.prefix('IDK', { owner: 'FIXTURE', record: 'Not an idempotency record' })).toThrow();
  });

  // @spec DATA-ID-015
  it('gives audit events AUD-<ULID> IDs and idempotency records IDK-<ULID> IDs', async () => {
    const { repo, store } = await buildRepoOnly();
    await repo.transact(async (tx) => {
      const id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id, name: 'Audited gadget', widgetId: null });
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
    }, userOpts());
    const [event] = (await store.load()).auditEvents;
    expect(event.id).toMatch(prefixedPattern('AUD'));

    const ulid = createUlid({ random: seededUlidRandom(5) });
    expect(allocateId(docWithSequence(1000), 'IDK', START_MS, ulid)).toMatch(prefixedPattern('IDK'));
  });
});

describe('IDs are never reused', () => {
  // @spec DATA-ID-016
  it('allocates distinct IDs across many transactions in the same millisecond', async () => {
    const { repo } = await buildRepoOnly();
    const ids = [];
    for (let t = 0; t < 30; t += 1) {
      await repo.transact(async (tx) => {
        for (let i = 0; i < 10; i += 1) ids.push(await tx.allocateId('WNT'));
      }, userOpts());
    }
    expect(new Set(ids).size).toBe(300);
  });

  // @spec DATA-ID-016
  it('keeps the ID of a soft-deleted record reserved', async () => {
    const deleted = buildWidget({ version: 2, deleted: { atIso: START_ISO, byUserId: QAS.id, reason: 'Retired' } });
    const { repo } = await buildRepoOnly({ document: buildDocument({ widgets: [deleted] }, { evaluations: true }) });
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        await tx.insert('widgets', {
          id: deleted.id,
          deleted: null,
          code: 'REUSE',
          name: 'Reuses a deleted ID',
          status: 'draft',
          programCode: TEST_PROGRAM_CODE,
          parentWidgetId: null,
          tags: [],
          notes: [],
          stages: [],
        });
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(IntegrityViolation);
    expect(await repo.get('widgets', deleted.id)).toEqual(deleted);
  });

  // @spec DATA-ID-016, DATA-ID-005
  it('never reuses a committed evaluation ID, even when inserted by hand', async () => {
    const existing = {
      id: 'EV-1001',
      version: 1,
      createdAtIso: START_ISO,
      createdByUserId: QAS.id,
      updatedAtIso: START_ISO,
      updatedByUserId: QAS.id,
      status: 'draft',
      programCode: TEST_PROGRAM_CODE,
    };
    const { repo } = await buildRepoOnly({ document: docWithSequence(1001, { evaluations: [existing] }) });
    const error = await rejectionOf(
      repo.transact(async (tx) => {
        await tx.insert('evaluations', { id: 'EV-1001', status: 'draft', programCode: TEST_PROGRAM_CODE });
      }, userOpts()),
    );
    expect(error).toBeInstanceOf(IntegrityViolation);
    const ids = [];
    await repo.transact((tx) => insertEvaluation(tx, ids), userOpts());
    expect(ids).toEqual(['EV-1002']);
  });
});

describe('ULID random source', () => {
  // @spec DATA-SEAM-006
  it('takes the random bits from the random source passed at creation', () => {
    const ulid = createUlid({ random: zeroRandom });
    const a = ulid.next(START_MS);
    const b = ulid.next(START_MS);
    expect(a).toBe(`${encodeBase32(START_MS, 10)}0000000000000000`);
    expect(b).toBe(`${encodeBase32(START_MS, 10)}0000000000000001`);
  });

  // @spec DATA-SEAM-006
  it('calls the given source with an integer typed array and is reproducible from a seed', () => {
    const seen = [];
    const seeded = seededUlidRandom(11);
    const spy = (typedArray) => {
      seen.push(ArrayBuffer.isView(typedArray) && !(typedArray instanceof DataView));
      return seeded(typedArray);
    };
    const first = createUlid({ random: spy });
    const again = createUlid({ random: seededUlidRandom(11) });
    const other = createUlid({ random: seededUlidRandom(12) });
    const times = [START_MS, START_MS + 10, START_MS + 20];
    const firstIds = times.map((ms) => first.next(ms));
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.every(Boolean)).toBe(true);
    expect(times.map((ms) => again.next(ms))).toEqual(firstIds);
    expect(times.map((ms) => other.next(ms))).not.toEqual(firstIds);
  });

  // @spec DATA-SEAM-006
  it('defaults to a cryptographic source when none is passed', () => {
    const a = createUlid({}).next(START_MS);
    const b = createUlid({}).next(START_MS);
    expect(isUlid(a)).toBe(true);
    expect(isUlid(b)).toBe(true);
    expect(a.slice(0, 10)).toBe(b.slice(0, 10));
    expect(a).not.toBe(b);
  });

  // @spec DATA-SEAM-006
  it('reaches tx.allocateId through the repository ulidRandom seam', async () => {
    const { repo } = await buildRepoOnly({ ulidRandom: zeroRandom });
    let id = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('WID');
    }, userOpts());
    expect(id).toBe(`WID-${encodeBase32(START_MS, 10)}0000000000000000`);
  });
});

// Showcase demo finding D2 and walkthrough S2: a seed and a frozen clock share one instant, so the
// server's generator must continue after the IDs already stored for ID order to mean "written later".
describe('the generator continues after the stored IDs', () => {
  // @spec DATA-ID-019
  it('allocates an ID that sorts after every stored ID in the same millisecond, even from a zero random source', async () => {
    const storedUlid = `${encodeBase32(START_MS, 10)}ZZZZZZZZZZZZZZZY`;
    const stored = buildWidget({ id: `WID-${storedUlid}` });
    const document = buildDocument({ widgets: [stored, buildWidget()] }, { evaluations: true });
    const { repo } = await buildRepoOnly({ document, ulidRandom: zeroRandom });
    let id = null;
    await repo.transact(async (tx) => {
      id = await tx.allocateId('WID');
    }, userOpts());
    expect(id.slice(4) > storedUlid, `${id} after WID-${storedUlid}`).toBe(true);
    expect(id.slice(4, 14)).toBe(encodeBase32(START_MS, 10));
  });

  // @spec DATA-ID-019
  it('reads the highest ULID among stored record IDs of any prefix, ignoring bare ULIDs such as the store epoch, evaluation IDs and other strings', async () => {
    const { highestStoredUlid } = await import('../../../server/repo/ulid.js');
    const low = `${encodeBase32(START_MS - 5, 10)}0000000000000001`;
    const high = `${encodeBase32(START_MS, 10)}00000000000000AB`;
    const document = { meta: { storeEpoch: `${encodeBase32(START_MS + 1000, 10)}0000000000000009` }, widgets: [{ id: `WID-${low}`, ref: `GAD-${high}` }], evaluations: [{ id: 'EV-1001', note: 'Plain text' }] };
    expect(highestStoredUlid(document)).toBe(high);
    expect(highestStoredUlid({ evaluations: [{ id: 'EV-1001' }] })).toBeNull();
  });
});
