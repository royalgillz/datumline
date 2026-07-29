// Commit validation tests (sub-slice 2a, data-platform design: Writer queue
// and commit step 4, Referential integrity, Append-only enforcement). Every
// test commits through repo.transact on buildRepoOnly (memory store, manual
// clock, seeded ULID randomness) with the fixture component, whose `widgets`
// collection declares the append-only `notes` array, the `stages` elements
// immutable once completed, the natural key `code` and the reference
// `parentWidgetId`, and whose `gadgets` collection references `widgets`.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - IntegrityViolation carries code, status and details like AppError
//     (expectIntegrityViolation below); handler errors are AppError.
//   - store.load() on the memory store resolves to the committed document.
//   - registry.actionFor(collection, name) returns the action with `handler`.
// Test data only: no record holds PHI.

import { beforeEach, describe, expect, it } from 'vitest';

import { IntegrityViolation } from '../../../server/repo/repository.js';

import { buildStubActor } from '../../helpers/server/fixture-component.js';
import {
  buildDocument,
  buildIdempotencyRecord,
  buildWidget,
  buildGadget,
  nextTestId,
  resetBuilderIds,
  TEST_PROGRAM_CODE,
  TEST_USER,
} from '../../helpers/server/record-builders.js';
import { buildRepoOnly } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const QAS = TEST_USER.qas;
const COMPLETED_ISO = '2026-10-05T14:00:30.000Z';

// ---------------------------------------------------------------------------
// Local helpers

function userOpts(overrides = {}) {
  return { actor: buildStubActor(QAS), source: 'user', requestId: 'req-commit-1', ...overrides };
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

function docWith(widgets = [], extra = {}) {
  return buildDocument({ widgets, ...extra }, { evaluations: true });
}

async function editable(tx, collection, id) {
  return structuredClone(await tx.get(collection, id));
}

/**
 * Builds a repository on `document`, runs `fn` in a user transaction and
 * asserts the commit is rejected with INTEGRITY_VIOLATION and wrote nothing.
 */
async function expectRejectedCommit(document, fn, expected) {
  const built = await buildRepoOnly({ document });
  const { repo, store } = built;
  const revBefore = await repo.storeRev();
  const docBefore = structuredClone(await store.load());
  const error = await expectIntegrityViolation(repo.transact(fn, userOpts()), expected);
  expect(await repo.storeRev()).toBe(revBefore);
  expect(await store.load()).toEqual(docBefore);
  return { ...built, error };
}

function note(text, overrides = {}) {
  return { id: nextTestId('WNT'), text, atIso: START_ISO, byUserId: QAS.id, ...overrides };
}

function stage(name, completedAtIso = null) {
  return { id: nextTestId('WST'), name, startedAtIso: START_ISO, completedAtIso };
}

beforeEach(() => {
  resetBuilderIds();
});

// ---------------------------------------------------------------------------

describe('schema and identity checks on touched records', () => {
  // @spec DATA-WRITE-009
  it('rejects a touched record that fails its collection schema', async () => {
    const w = buildWidget();
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.name = 42;
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { collection: 'widgets', id: w.id },
    );
  });

  // @spec DATA-WRITE-009
  it('rejects a touched record that carries a key its strict schema does not know', async () => {
    const w = buildWidget();
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.legacyLabel = 'Not in the schema';
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { collection: 'widgets', id: w.id },
    );
  });

  // @spec DATA-WRITE-009
  it('rejects an ID that is not <PREFIX>-<ULID> with the collection prefix', async () => {
    for (const badId of ['GAD-not-a-ulid', 'GAD-01JA4M2Q7X9K3T5V8B0C6D1E2', 'GAD-01JA4M2Q7X9K3T5V8B0C6D1E2FX', 'gad-01JA4M2Q7X9K3T5V8B0C6D1E2F', 'GAD01JA4M2Q7X9K3T5V8B0C6D1E2F']) {
      await expectRejectedCommit(
        docWith(),
        async (tx) => {
          await tx.insert('gadgets', { id: badId, name: 'Bad ID', widgetId: null });
        },
        { collection: 'gadgets' },
      );
    }
    await expectRejectedCommit(
      docWith(),
      async (tx) => {
        const id = await tx.allocateId('WID');
        await tx.insert('gadgets', { id, name: 'Widget prefix in gadgets', widgetId: null });
      },
      { collection: 'gadgets' },
    );
  });

  // @spec DATA-WRITE-009
  it('rejects an evaluation ID that is not EV-<n> without leading zeros', async () => {
    for (const badId of ['EV-01001', 'EV-', 'EV-10a1', 'EVAL-1001']) {
      await expectRejectedCommit(
        docWith(),
        async (tx) => {
          await tx.insert('evaluations', { id: badId, status: 'draft', programCode: TEST_PROGRAM_CODE });
        },
        { collection: 'evaluations' },
      );
    }
  });

  // @spec DATA-WRITE-009
  it('rejects an insert that reuses an existing ID', async () => {
    const g = buildGadget();
    await expectRejectedCommit(
      docWith([], { gadgets: [g] }),
      async (tx) => {
        await tx.insert('gadgets', { id: g.id, name: 'Same ID again', widgetId: null });
      },
      { collection: 'gadgets' },
    );
  });

  // @spec DATA-WRITE-009
  it('rejects a change that takes a natural key another record holds', async () => {
    const a = buildWidget({ code: 'ALPHA' });
    const b = buildWidget({ code: 'BRAVO' });
    await expectRejectedCommit(
      docWith([a, b]),
      async (tx) => {
        const next = await editable(tx, 'widgets', b.id);
        next.code = 'ALPHA';
        await tx.update('widgets', b.id, next, { baseVersion: 1 });
      },
      { collection: 'widgets' },
    );
    await expectRejectedCommit(
      docWith([a, b]),
      async (tx) => {
        const id = await tx.allocateId('WID');
        const stageId = await tx.allocateId('WST');
        await tx.insert('widgets', {
          id,
          deleted: null,
          code: 'BRAVO',
          name: 'Second bravo',
          status: 'draft',
          programCode: TEST_PROGRAM_CODE,
          parentWidgetId: null,
          tags: [],
          notes: [],
          stages: [{ id: stageId, name: 'draft', startedAtIso: START_ISO, completedAtIso: null }],
        });
      },
      { collection: 'widgets' },
    );
  });

  // @spec DATA-WRITE-009
  it('rejects the whole commit when one of several touched records is invalid', async () => {
    const a = buildWidget();
    const b = buildWidget();
    await expectRejectedCommit(
      docWith([a, b]),
      async (tx) => {
        const first = await editable(tx, 'widgets', a.id);
        first.name = 'Valid change';
        await tx.update('widgets', a.id, first, { baseVersion: 1 });
        const second = await editable(tx, 'widgets', b.id);
        second.status = 'not_a_status';
        await tx.update('widgets', b.id, second, { baseVersion: 1 });
      },
      { collection: 'widgets', id: b.id },
    );
  });

  // @spec DATA-WRITE-009
  it('commits a transaction whose touched records satisfy every check', async () => {
    const parent = buildWidget();
    const { repo } = await buildRepoOnly({ document: docWith([parent]) });
    let gadgetId = null;
    await repo.transact(async (tx) => {
      gadgetId = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: gadgetId, name: 'Valid gadget', widgetId: parent.id });
    }, userOpts());
    expect(await repo.get('gadgets', gadgetId)).toMatchObject({ widgetId: parent.id, version: 1 });
  });
});

describe('references', () => {
  // @spec DATA-STORE-017
  it('a handler that sets a reference checks it resolves to an eligible record before committing', async () => {
    const child = buildWidget();
    const active = buildWidget();
    const retired = buildWidget({ version: 2, deleted: { atIso: START_ISO, byUserId: QAS.id, reason: 'Retired' } });
    const { repo, registry } = await buildRepoOnly({ document: docWith([child, active, retired]) });
    const update = registry.actionFor('widgets', 'update');
    const actor = buildStubActor(QAS);
    const setParent = (parentWidgetId, baseVersion) =>
      repo.transact((tx) => update.handler(tx, { input: { baseVersion, parentWidgetId }, targetId: child.id, actor }), userOpts());

    for (const parentWidgetId of [nextTestId('WID'), retired.id]) {
      const error = await rejectionOf(setParent(parentWidgetId, 1));
      expect(error).toMatchObject({ code: 'VALIDATION_FAILED', status: 422, fields: { parentWidgetId: expect.any(String) } });
      expect(await repo.get('widgets', child.id)).toEqual(child);
    }

    await setParent(active.id, 1);
    expect(await repo.get('widgets', child.id)).toMatchObject({ parentWidgetId: active.id, version: 2 });
  });

  // @spec DATA-STORE-018
  it('does not recheck a historical reference whose target became ineligible', async () => {
    const parent = buildWidget({ version: 2, deleted: { atIso: START_ISO, byUserId: QAS.id, reason: 'Retired' } });
    const child = buildWidget({ parentWidgetId: parent.id });
    const { repo, registry } = await buildRepoOnly({ document: docWith([parent, child]) });
    await repo.transact(
      (tx) =>
        registry.actionFor('widgets', 'update').handler(tx, {
          input: { baseVersion: 1, name: 'Renamed under a retired parent' },
          targetId: child.id,
          actor: buildStubActor(QAS),
        }),
      userOpts(),
    );
    expect(await repo.get('widgets', child.id)).toMatchObject({
      name: 'Renamed under a retired parent',
      parentWidgetId: parent.id,
      version: 2,
    });
  });

  // @spec DATA-STORE-019, DATA-STORE-025
  it('rejects a commit whose touched reference does not resolve and writes nothing', async () => {
    const w = buildWidget();
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.parentWidgetId = nextTestId('WID');
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { collection: 'widgets', id: w.id },
    );
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const id = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id, name: 'Points nowhere', widgetId: nextTestId('WID') });
      },
      { collection: 'gadgets' },
    );
  });

  // @spec DATA-STORE-019
  it('resolves a touched reference against records inserted in the same transaction', async () => {
    const { repo } = await buildRepoOnly();
    const ids = {};
    await repo.transact(async (tx) => {
      ids.widget = await tx.allocateId('WID');
      await tx.insert('widgets', {
        id: ids.widget,
        deleted: null,
        code: 'SAMETX',
        name: 'Inserted first',
        status: 'draft',
        programCode: TEST_PROGRAM_CODE,
        parentWidgetId: null,
        tags: [],
        notes: [],
        stages: [],
      });
      ids.gadget = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: ids.gadget, name: 'Inserted second', widgetId: ids.widget });
    }, userOpts());
    expect(await repo.get('gadgets', ids.gadget)).toMatchObject({ widgetId: ids.widget });
  });

  // @spec DATA-STORE-019, DATA-STORE-018
  it('checks only the references the transaction touched, so a stored dangling reference elsewhere does not block commits', async () => {
    const dangling = buildWidget({ parentWidgetId: nextTestId('WID') });
    const { repo } = await buildRepoOnly({ document: docWith([dangling]) });
    let gadgetId = null;
    await repo.transact(async (tx) => {
      gadgetId = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: gadgetId, name: 'Unrelated gadget', widgetId: null });
    }, userOpts());
    expect(await repo.get('gadgets', gadgetId)).toMatchObject({ version: 1 });
  });
});

describe('append-only collections', () => {
  // @spec DATA-STORE-008, DATA-STORE-020
  it('accepts inserts into auditEvents and rejects any change to an existing audit event', async () => {
    const w = buildWidget();
    const { repo, store } = await buildRepoOnly({ document: docWith([w]) });
    await repo.transact(async (tx) => {
      await tx.appendAudit({ action: 'widget.updated', entityType: 'widget', entityId: w.id, programCode: TEST_PROGRAM_CODE, details: {} });
    }, userOpts());
    const doc = await store.load();
    expect(doc.auditEvents).toHaveLength(1);
    const event = doc.auditEvents[0];
    const revBefore = await repo.storeRev();

    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        await tx.update('auditEvents', event.id, { ...structuredClone(event), details: { edited: true } }, {});
      }, userOpts()),
      { invariant: 'append_only', collection: 'auditEvents', id: event.id },
    );
    expect(await repo.storeRev()).toBe(revBefore);
    expect((await store.load()).auditEvents).toEqual([event]);
  });

  // @spec DATA-STORE-008, DATA-STORE-020
  it('rejects any change to an existing idempotency record', async () => {
    const record = buildIdempotencyRecord();
    await expectRejectedCommit(
      docWith([], { idempotencyRecords: [record] }),
      async (tx) => {
        await tx.update('idempotencyRecords', record.id, { ...structuredClone(record), status: 200 }, {});
      },
      { invariant: 'append_only', collection: 'idempotencyRecords', id: record.id },
    );
  });
});

describe('append-only arrays and immutable elements', () => {
  function widgetWithNotes() {
    return buildWidget({ notes: [note('First note'), note('Second note')] });
  }

  // @spec DATA-STORE-021
  it('accepts appending an element to an append-only array', async () => {
    const w = widgetWithNotes();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.notes.push({ id: await tx.allocateId('WNT'), text: 'Third note', atIso: START_ISO, byUserId: QAS.id });
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
    }, userOpts());
    const after = await repo.get('widgets', w.id);
    expect(after.notes.map((n) => n.text)).toEqual(['First note', 'Second note', 'Third note']);
    expect(after.version).toBe(2);
  });

  // @spec DATA-STORE-021
  it('rejects changing an existing element of an append-only array', async () => {
    const w = widgetWithNotes();
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.notes[0].text = 'First note (edited)';
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { invariant: 'append_only', collection: 'widgets', id: w.id },
    );
  });

  // @spec DATA-STORE-021
  it('rejects removing an existing element of an append-only array', async () => {
    const w = widgetWithNotes();
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.notes = next.notes.slice(1);
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { invariant: 'append_only', collection: 'widgets', id: w.id },
    );
  });

  // @spec DATA-STORE-022
  it('identifies elements by id, so reordering unchanged elements passes', async () => {
    const w = widgetWithNotes();
    const { repo } = await buildRepoOnly({ document: docWith([w]) });
    await repo.transact(async (tx) => {
      const next = await editable(tx, 'widgets', w.id);
      next.notes = [next.notes[1], next.notes[0]];
      next.name = 'Notes reordered';
      await tx.update('widgets', w.id, next, { baseVersion: 1 });
    }, userOpts());
    const after = await repo.get('widgets', w.id);
    expect(after.notes.map((n) => n.id)).toEqual([w.notes[1].id, w.notes[0].id]);
  });

  // @spec DATA-STORE-022
  it('requires each existing element to stay deep-equal, down to a single nested value', async () => {
    const w = widgetWithNotes();
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.notes[1].byUserId = null;
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { invariant: 'append_only', collection: 'widgets', id: w.id },
    );
  });

  // @spec DATA-STORE-022
  it('treats an element replaced under a new id as a removal of the old one', async () => {
    const w = widgetWithNotes();
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.notes[0] = { ...next.notes[0], id: await tx.allocateId('WNT') };
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { invariant: 'append_only', collection: 'widgets', id: w.id },
    );
  });

  // @spec DATA-STORE-023
  it('rejects changing an embedded element that its condition made immutable', async () => {
    const w = buildWidget({ status: 'active', stages: [stage('draft', COMPLETED_ISO), stage('active')] });
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.stages[0].name = 'draft (edited)';
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { invariant: 'append_only', collection: 'widgets', id: w.id },
    );
    await expectRejectedCommit(
      docWith([w]),
      async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.stages = next.stages.slice(1);
        await tx.update('widgets', w.id, next, { baseVersion: 1 });
      },
      { invariant: 'append_only', collection: 'widgets', id: w.id },
    );
  });

  // @spec DATA-STORE-023
  it('allows changing an embedded element until its condition holds, then freezes it', async () => {
    const w = buildWidget({ stages: [stage('draft')] });
    const { repo, registry, clock } = await buildRepoOnly({ document: docWith([w]) });
    clock.advance(60_000);
    await repo.transact(
      (tx) => registry.actionFor('widgets', 'transition').handler(tx, { input: { baseVersion: 1, to: 'active' }, targetId: w.id, actor: buildStubActor(QAS) }),
      userOpts(),
    );
    const after = await repo.get('widgets', w.id);
    expect(after.status).toBe('active');
    expect(after.stages).toHaveLength(2);
    expect(after.stages[0]).toEqual({ ...w.stages[0], completedAtIso: '2026-10-05T14:01:00.000Z' });
    expect(after.stages[1]).toMatchObject({ name: 'active', completedAtIso: null });

    await expectIntegrityViolation(
      repo.transact(async (tx) => {
        const next = await editable(tx, 'widgets', w.id);
        next.stages[0].completedAtIso = '2026-10-05T14:02:00.000Z';
        await tx.update('widgets', w.id, next, { baseVersion: 2 });
      }, userOpts()),
      { invariant: 'append_only', collection: 'widgets', id: w.id },
    );
    expect((await repo.get('widgets', w.id)).stages[0].completedAtIso).toBe('2026-10-05T14:01:00.000Z');
  });
});
