// Component commit check tests (sub-slice 2d, data-platform design: Component
// registration > Commit checks; Writer queue and commit step 4; Module Map
// `server/registry.js` and `server/repo/unit-of-work.js`; decision E1 of
// docs/research/slice2-decisions-2b-2c.md).
//
// Every test builds a repository on buildRepoOnly (memory store, manual
// clock, seeded ULID randomness) with the data component, the fixture
// component (collections `widgets` and `gadgets`) and a test component that
// registers its commit checks through `platform.commitCheck`.
//
// Contract details pinned by docs/research/slice2/2d-build-contract.md (B1):
// the registry also throws for a commit check without `code`, `collection` or
// `check`; registry.commitChecks() lists frozen entries
// `{ code, owner, collection, check, component }` in registration order.
// Test data only: no record holds PHI.

import { beforeEach, describe, expect, it } from 'vitest';

import { IntegrityViolation } from '../../../server/repo/repository.js';
import { createRegistry } from '../../../server/registry.js';

import { buildStubActor, createFixtureComponent } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildGadget, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const QAS = TEST_USER.qas;

function userOpts(overrides = {}) {
  return { actor: buildStubActor(QAS), source: 'user', requestId: 'req-check-1', ...overrides };
}

function rejectionOf(promise) {
  return Promise.resolve(promise).then(
    () => null,
    (error) => error,
  );
}

/** A component registering the given commit checks (and nothing else). */
function checksComponent(checks, key = 'checks') {
  return { key, register: (platform) => checks.forEach((entry) => platform.commitCheck(entry)) };
}

/** A repository whose assembly adds `checks` after (or, with `first`, before) the fixture's collections. */
async function repoWithChecks(checks, { first = false, gadgets = [] } = {}) {
  const fixture = createFixtureComponent({ evaluationsStub: true });
  const extra = checksComponent(checks);
  const registryComponents = first ? [dataComponent, extra, fixture] : [dataComponent, fixture, extra];
  const document = buildDocument({ gadgets }, { evaluations: true });
  return buildRepoOnly({ registryComponents, document });
}

async function insertGadget(tx, name = 'Gadget') {
  const id = await tx.allocateId('GAD');
  await tx.insert('gadgets', { id, name, widgetId: null });
  return id;
}

beforeEach(() => {
  resetBuilderIds();
});

// ---------------------------------------------------------------------------

describe('platform.commitCheck registration', () => {
  // @spec DATA-SEAM-013
  it('lists registered commit checks in registration order as frozen entries naming their component', () => {
    const registry = createRegistry();
    const first = () => [];
    const second = () => [];
    checksComponent([{ code: 'first_rule', owner: 'TEST', collection: 'gadgets', check: first }], 'alpha').register(registry.forComponent('alpha'));
    checksComponent([{ code: 'second_rule', owner: 'TEST', collection: 'widgets', check: second }], 'beta').register(registry.forComponent('beta'));

    const entries = registry.commitChecks();
    expect(entries).toEqual([
      { code: 'first_rule', owner: 'TEST', collection: 'gadgets', check: first, component: 'alpha' },
      { code: 'second_rule', owner: 'TEST', collection: 'widgets', check: second, component: 'beta' },
    ]);
    expect(Object.isFrozen(entries[0])).toBe(true);
  });

  // @spec DATA-SEAM-013
  it('throws, naming the component and the code, for a commit check code already registered', () => {
    const registry = createRegistry();
    registry.forComponent('alpha').commitCheck({ code: 'same_rule', owner: 'TEST', collection: 'gadgets', check: () => [] });
    let error = null;
    try {
      registry.forComponent('beta').commitCheck({ code: 'same_rule', owner: 'TEST', collection: 'widgets', check: () => [] });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('beta');
    expect(error.message).toContain('same_rule');
    expect(registry.commitChecks()).toHaveLength(1);
  });

  // @spec DATA-SEAM-013
  it.each([
    ['a code', { owner: 'TEST', collection: 'gadgets', check: () => [] }],
    ['a collection', { code: 'no_collection', owner: 'TEST', check: () => [] }],
    ['a check function', { code: 'no_check', owner: 'TEST', collection: 'gadgets', check: 'not a function' }],
  ])('throws, naming the component, for a commit check without %s', (_label, entry) => {
    const registry = createRegistry();
    expect(() => registry.forComponent('alpha').commitCheck(entry)).toThrow(/alpha/);
    expect(registry.commitChecks()).toHaveLength(0);
  });
});

describe('commit checks at commit step 4', () => {
  // @spec DATA-WRITE-028
  it('calls the check once per inserted record with before null, the stamped after record and a read view of the transaction', async () => {
    const calls = [];
    const { repo } = await repoWithChecks([
      {
        code: 'gadget_rule',
        owner: 'TEST',
        collection: 'gadgets',
        check(before, after, view) {
          calls.push({ before, after, keys: Object.keys(view).sort(), now: view.now, seenByView: view.get('gadgets', after.id), listed: view.list('gadgets', {}).length, canInsert: typeof view.insert });
          return [];
        },
      },
    ]);
    let ids = [];
    await repo.transact(async (tx) => {
      ids = [await insertGadget(tx, 'One'), await insertGadget(tx, 'Two')];
    }, userOpts());

    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.after.id)).toEqual(ids);
    for (const call of calls) {
      expect(call.before).toBeNull();
      expect(call.after).toMatchObject({ version: 1, createdAtIso: START_ISO, createdByUserId: QAS.id, updatedAtIso: START_ISO });
      expect(call.keys).toEqual(['get', 'list', 'now']);
      expect(call.now).toBe(START_ISO);
      expect(call.seenByView).toEqual(call.after);
      expect(call.listed).toBe(2);
      expect(call.canInsert).toBe('undefined');
    }
    expect(await repo.get('gadgets', ids[0])).toMatchObject({ name: 'One' });
  });

  // @spec DATA-WRITE-028
  it('passes the committed record as before for an update and calls no check for untouched records or other collections', async () => {
    const stored = buildGadget({ name: 'Before' });
    const untouched = buildGadget({ name: 'Untouched' });
    const calls = [];
    const widgetCalls = [];
    const { repo } = await repoWithChecks(
      [
        { code: 'gadget_rule', owner: 'TEST', collection: 'gadgets', check: (before, after) => (calls.push({ before, after }), []) },
        { code: 'widget_rule', owner: 'TEST', collection: 'widgets', check: () => (widgetCalls.push(1), []) },
      ],
      { gadgets: [stored, untouched] },
    );
    await repo.transact(async (tx) => {
      const next = structuredClone(await tx.get('gadgets', stored.id));
      next.name = 'After';
      await tx.update('gadgets', stored.id, next, { baseVersion: 1 });
    }, userOpts());

    expect(calls).toHaveLength(1);
    expect(calls[0].before).toMatchObject({ id: stored.id, name: 'Before', version: 1 });
    expect(calls[0].after).toMatchObject({ id: stored.id, name: 'After', version: 2 });
    expect(widgetCalls).toHaveLength(0);
  });

  // @spec DATA-WRITE-028
  it('fails the commit with 500 INTEGRITY_VIOLATION naming the finding code, writes nothing and records the violation', async () => {
    const { repo, store } = await repoWithChecks([
      { code: 'gadget_rule', owner: 'TEST', collection: 'gadgets', check: (_b, after) => (after.name === 'Bad' ? [{ code: 'gadget_named_bad', message: 'A gadget is never named Bad.' }, { code: 'second_finding', message: 'Ignored.' }] : []) },
    ]);
    const recorded = [];
    repo.onIntegrityViolation((event) => recorded.push(event));
    const revBefore = await repo.storeRev();
    const docBefore = structuredClone(await store.load());
    let badId = null;

    const error = await rejectionOf(
      repo.transact(async (tx) => {
        await insertGadget(tx, 'Good');
        badId = await insertGadget(tx, 'Bad');
      }, userOpts()),
    );

    expect(error).toBeInstanceOf(IntegrityViolation);
    expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
    expect(error.details).toEqual({ invariant: 'gadget_named_bad', collection: 'gadgets', id: badId });
    expect(await repo.storeRev()).toBe(revBefore);
    expect(await store.load()).toEqual(docBefore);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ invariant: 'gadget_named_bad', entityType: 'gadgets', entityId: badId, requestId: 'req-check-1' });
  });

  // @spec DATA-WRITE-028
  it('uses the registration code when a finding names none', async () => {
    const { repo } = await repoWithChecks([{ code: 'gadget_rule', owner: 'TEST', collection: 'gadgets', check: () => [{ message: 'Always fails.' }] }]);
    const error = await rejectionOf(repo.transact((tx) => insertGadget(tx), userOpts()));
    expect(error).toBeInstanceOf(IntegrityViolation);
    expect(error.details.invariant).toBe('gadget_rule');
  });

  // Data-platform design, Commit checks: a result that is not an array fails closed under the registration's code.
  // @spec DATA-WRITE-029
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an object', { code: 'looks_like_a_finding' }],
    ['a string', 'ok'],
    ['true', true],
  ])('fails the commit with 500 INTEGRITY_VIOLATION under the registration code when the check returns %s', async (_label, value) => {
    const { repo, store } = await repoWithChecks([{ code: 'gadget_rule', owner: 'TEST', collection: 'gadgets', check: () => value }]);
    const recorded = [];
    repo.onIntegrityViolation((event) => recorded.push(event));
    const docBefore = structuredClone(await store.load());
    let id = null;

    const error = await rejectionOf(
      repo.transact(async (tx) => {
        id = await insertGadget(tx);
      }, userOpts()),
    );

    expect(error).toBeInstanceOf(IntegrityViolation);
    expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
    expect(error.details).toEqual({ invariant: 'gadget_rule', collection: 'gadgets', id });
    expect(await store.load()).toEqual(docBefore);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ invariant: 'gadget_rule', entityType: 'gadgets', entityId: id });
  });

  // @spec DATA-WRITE-028
  it('resolves checks by collection name at commit: a check registered before its collection runs, and one on an unregistered collection never does', async () => {
    const calls = [];
    const { repo } = await repoWithChecks(
      [
        { code: 'early_rule', owner: 'TEST', collection: 'gadgets', check: () => (calls.push('early'), []) },
        { code: 'absent_rule', owner: 'TEST', collection: 'sprockets', check: () => [{ message: 'Never reached.' }] },
      ],
      { first: true },
    );
    await repo.transact((tx) => insertGadget(tx), userOpts());
    expect(calls).toEqual(['early']);
  });

  // @spec DATA-WRITE-028
  it('runs after the schema and global checks and before any participant validate', async () => {
    const checked = [];
    const { repo } = await repoWithChecks([{ code: 'gadget_rule', owner: 'TEST', collection: 'gadgets', check: () => (checked.push(1), [{ message: 'Fails.' }]) }]);

    // A schema failure answers with the global invariant; the check never sees the record.
    const schemaError = await rejectionOf(
      repo.transact(async (tx) => {
        const id = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id, name: 42, widgetId: null });
      }, userOpts()),
    );
    expect(schemaError.details.invariant).toBe('schema');
    expect(checked).toHaveLength(0);

    // A check finding fails before any participant validates.
    const validated = [];
    const checkError = await rejectionOf(
      repo.transact(async (tx) => {
        tx.addParticipant({ validate: () => validated.push(1), write: () => {}, rollback: () => {} });
        await insertGadget(tx);
      }, userOpts()),
    );
    expect(checkError.details.invariant).toBe('gadget_rule');
    expect(checked).toHaveLength(1);
    expect(validated).toHaveLength(0);
  });
});
