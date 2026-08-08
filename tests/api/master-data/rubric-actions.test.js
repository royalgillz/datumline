// @vitest-environment node
// HTTP tests for the rubric library actions (slice 10, sub-slice 10a):
// POST /api/rubrics/:id/actions/update, activate, deactivate, delete and
// restore. They cover the update body, the field rules and name uniqueness on
// update, category spelling on update, the uniqueness recheck on activate and
// restore, the content `revision` (raised by a text change, kept by a status
// or delete change) and the rubric.* audit event of every action.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Rubric (library entry): `name` 1 to 80 characters, unique
//     case-insensitively among rubrics that are not soft-deleted;
//     `description` at most 1,000; `category` at most 40, stored with an
//     existing category's spelling; `ratingGuidance` keys "1" to "5", each at
//     most 500; `naCriteria` at most 500;
//   - Configuration Changes and Revisions: rubric revision-bearing fields
//     `name`, `description`, `category`, `ratingGuidance`, `naCriteria`; not
//     revision-bearing `status`, `deleted`; each change writes one audit
//     event with `changes: [{ field, from, to }]` and the optional `reason`;
//   - Write Actions and Errors: Update rubric `.../actions/update` with any
//     text field and `reason?`; activate, deactivate, delete, restore with
//     `reason` (required for delete, at least 10 characters); restore and
//     activate recheck name uniqueness (`409 DUPLICATE_KEY` on `name`);
//     uniqueness ranked last (MDATA-ERR-005); audit codes `rubric.created`,
//     `rubric.updated`, `rubric.activated`, `rubric.deactivated`,
//     `rubric.deleted`, `rubric.restored`;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style
// (action path and success body), Optimistic concurrency (`baseVersion`),
// Soft delete and restore (in place, `version` + 1, an audit event each).
//
// The deactivation and delete refusals of a referenced rubric (MDATA-REF-002,
// 003) are proven with referencesTo in referential-refusals.test.js; every
// rubric here is unassigned, so no referential rule blocks an action.
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator
// (startMasterDataServer). The store for the activate recheck is the
// committed store of a first server whose second rubric was edited to
// Inactive with the first rubric's name in other case, a state no action can
// reach, loaded by a second server (mdata-store-setup.js).
//
// Test data only: every name below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createRubric,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const DELETE_REASON = 'Merged into the empathy rubric.';
const UPDATE_REASON = 'Clarified after calibration.';

afterEach(async () => {
  await closeAllTestServers();
});

function text(length, char = 'a') {
  return char.repeat(length);
}

function act(server, id, name, body) {
  return server.client.action('rubrics', id, name, body);
}

/** Runs an action expected to succeed with 200 and returns its body. */
async function ok(server, id, name, body) {
  return expectActionEnvelope(await act(server, id, name, body), { status: 200, primary: { id } });
}

/** Sends a rubric update expected to fail with 422 on exactly the given paths, and checks nothing was written. */
async function expectUpdateRejected(server, rubric, fields, paths) {
  const revBefore = server.repo.storeRev();
  const storedBefore = structuredClone(server.repo.get('rubrics', rubric.id));
  const res = await act(server, rubric.id, 'update', { baseVersion: storedBefore.version, ...fields });
  expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: paths });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(server.repo.get('rubrics', rubric.id)).toEqual(storedBefore);
  return res;
}

describe('rubric actions: the endpoints and the update body', () => {
  // @spec MDATA-WRITE-012
  it('serves update, deactivate, activate, delete and restore at /api/rubrics/:id/actions/<name>, each answering the updated record', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });

    const updated = await ok(server, rubric.id, 'update', {
      baseVersion: 1,
      name: 'Empathy and rapport',
      description: 'Whether the Care Navigator acknowledges the caller.',
      category: 'Communication',
      ratingGuidance: { 1: 'No acknowledgement.', 5: 'Consistent acknowledgement.' },
      naCriteria: 'Not applicable on a wrong-number call.',
      reason: UPDATE_REASON,
    });
    expect(updated.data).toMatchObject({
      id: rubric.id,
      version: 2,
      code: rubric.code,
      name: 'Empathy and rapport',
      description: 'Whether the Care Navigator acknowledges the caller.',
      category: 'Communication',
      ratingGuidance: { 1: 'No acknowledgement.', 5: 'Consistent acknowledgement.' },
      naCriteria: 'Not applicable on a wrong-number call.',
      status: 'active',
      deleted: null,
      updatedByUserId: ADMIN.id,
    });
    expect(updated.effects.changed).toContainEqual({ collection: 'rubrics', id: rubric.id, version: 2 });

    // A partial update replaces only the fields it sends.
    const partial = await ok(server, rubric.id, 'update', { baseVersion: 2, naCriteria: 'Not applicable when the caller hangs up at once.' });
    expect(partial.data).toMatchObject({ version: 3, name: 'Empathy and rapport', category: 'Communication', naCriteria: 'Not applicable when the caller hangs up at once.' });

    expect((await ok(server, rubric.id, 'deactivate', { baseVersion: 3 })).data).toMatchObject({ version: 4, status: 'inactive' });
    expect((await ok(server, rubric.id, 'activate', { baseVersion: 4 })).data).toMatchObject({ version: 5, status: 'active' });

    const deleted = await ok(server, rubric.id, 'delete', { baseVersion: 5, reason: DELETE_REASON });
    expect(deleted.data).toMatchObject({ version: 6, deleted: { byUserId: ADMIN.id, reason: DELETE_REASON } });
    expect(server.repo.get('rubrics', rubric.id).deleted).toMatchObject({ reason: DELETE_REASON });

    const restored = await ok(server, rubric.id, 'restore', { baseVersion: 6 });
    expect(restored.data).toMatchObject({ version: 7, deleted: null, code: rubric.code, name: 'Empathy and rapport' });
    expect(server.repo.get('rubrics', rubric.id)).toMatchObject({ version: 7, deleted: null });
  });

  // @spec MDATA-WRITE-012
  it('rejects an update body carrying code, status or weight on each such path, and changes nothing', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });

    await expectUpdateRejected(server, rubric, { code: 'L9' }, ['code']);
    await expectUpdateRejected(server, rubric, { status: 'inactive' }, ['status']);
    await expectUpdateRejected(server, rubric, { weight: 10 }, ['weight']);
    await expectUpdateRejected(server, rubric, { name: 'Empathy', programCodes: ['HAVEN'] }, ['programCodes']);
  });
});

describe('rubric update: field rules', () => {
  // @spec MDATA-RUB-004
  it('rejects a name of 0 or 81 characters on name and accepts 80', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    await expectUpdateRejected(server, rubric, { name: '' }, ['name']);
    await expectUpdateRejected(server, rubric, { name: text(81, 'N') }, ['name']);

    const body = await ok(server, rubric.id, 'update', { baseVersion: 1, name: text(80, 'N') });
    expect(body.data.name).toBe(text(80, 'N'));
  });

  // @spec MDATA-RUB-006
  it('rejects a description of 1,001 characters on description and accepts 1,000', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    await expectUpdateRejected(server, rubric, { description: text(1001) }, ['description']);

    const body = await ok(server, rubric.id, 'update', { baseVersion: 1, description: text(1000) });
    expect(body.data.description).toBe(text(1000));
  });

  // @spec MDATA-RUB-007
  it('rejects a category of 41 characters on category and accepts 40', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    await expectUpdateRejected(server, rubric, { category: text(41, 'C') }, ['category']);

    const body = await ok(server, rubric.id, 'update', { baseVersion: 1, category: text(40, 'C') });
    expect(body.data.category).toBe(text(40, 'C'));
  });

  // @spec MDATA-RUB-008
  it('stores an updated category matching another rubric category case-insensitively with the existing spelling', async () => {
    const server = await startMasterDataServer();
    await createRubric(server.client, { name: 'Greeting and verification', category: 'Communication' });
    const rubric = await createRubric(server.client, { name: 'Active listening', category: 'Listening' });

    const lower = await ok(server, rubric.id, 'update', { baseVersion: 1, category: 'communication' });
    expect(lower.data.category).toBe('Communication');
    expect(server.repo.get('rubrics', rubric.id).category).toBe('Communication');

    // A category nobody uses yet is stored as given.
    const fresh = await ok(server, rubric.id, 'update', { baseVersion: 2, category: 'Compliance' });
    expect(fresh.data.category).toBe('Compliance');
  });

  // @spec MDATA-RUB-009
  it('rejects rating guidance with a key outside "1" to "5", or that is not an object, on ratingGuidance', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    await expectUpdateRejected(server, rubric, { ratingGuidance: { 6: 'Beyond the scale.' } }, ['ratingGuidance']);
    await expectUpdateRejected(server, rubric, { ratingGuidance: { 0: 'Below the scale.' } }, ['ratingGuidance']);
    await expectUpdateRejected(server, rubric, { ratingGuidance: 'Be kind on every call.' }, ['ratingGuidance']);
    await expectUpdateRejected(server, rubric, { ratingGuidance: ['Be kind on every call.'] }, ['ratingGuidance']);

    const body = await ok(server, rubric.id, 'update', { baseVersion: 1, ratingGuidance: { 2: 'Some empathy shown.', 4: 'Consistent empathy.' } });
    expect(body.data.ratingGuidance).toEqual({ 2: 'Some empathy shown.', 4: 'Consistent empathy.' });
  });

  // @spec MDATA-RUB-010
  it('rejects a rating guidance entry of 501 characters on that rating path and accepts 500', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    await expectUpdateRejected(server, rubric, { ratingGuidance: { 1: 'Short.', 4: text(501) } }, ['ratingGuidance.4']);

    const body = await ok(server, rubric.id, 'update', { baseVersion: 1, ratingGuidance: { 4: text(500) } });
    expect(body.data.ratingGuidance).toEqual({ 4: text(500) });
  });

  // @spec MDATA-RUB-011
  it('rejects N/A criteria of 501 characters on naCriteria and accepts 500', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    await expectUpdateRejected(server, rubric, { naCriteria: text(501) }, ['naCriteria']);

    const body = await ok(server, rubric.id, 'update', { baseVersion: 1, naCriteria: text(500) });
    expect(body.data.naCriteria).toBe(text(500));
  });
});

describe('rubric update: name uniqueness', () => {
  // @spec MDATA-RUB-005
  it('answers 409 DUPLICATE_KEY on name for a case-insensitive duplicate of another Active or Inactive rubric when that is the only failure', async () => {
    const server = await startMasterDataServer();
    await createRubric(server.client, { name: 'Greeting and verification' });
    const inactive = await createRubric(server.client, { name: 'Call closure' });
    await ok(server, inactive.id, 'deactivate', { baseVersion: 1 });
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    const revBefore = server.repo.storeRev();
    const storedBefore = structuredClone(server.repo.get('rubrics', rubric.id));

    const active = await act(server, rubric.id, 'update', { baseVersion: 1, name: 'GREETING AND VERIFICATION' });
    expectErrorEnvelope(active, { status: 409, code: 'DUPLICATE_KEY', fields: ['name'], details: { collection: 'rubrics' } });

    const toInactive = await act(server, rubric.id, 'update', { baseVersion: 1, name: 'call closure' });
    expectErrorEnvelope(toInactive, { status: 409, code: 'DUPLICATE_KEY', fields: ['name'], details: { collection: 'rubrics' } });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('rubrics', rubric.id)).toEqual(storedBefore);
  });

  // @spec MDATA-RUB-005
  it('answers 422 listing description and name, with the duplicate details block, when another rule also fails', async () => {
    const server = await startMasterDataServer();
    await createRubric(server.client, { name: 'Greeting and verification' });
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    const revBefore = server.repo.storeRev();

    const res = await act(server, rubric.id, 'update', { baseVersion: 1, name: 'greeting and verification', description: text(1001) });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['description', 'name'],
      details: { collection: 'rubrics' },
    });
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-RUB-005
  it('accepts a rename to the rubric own name in other case and to the name of a soft-deleted rubric', async () => {
    const { document, context } = await prepareMasterDataStore({
      setup: async (first) => ({
        retired: await createRubric(first.client, { name: 'Retired rubric' }),
        rubric: await createRubric(first.client, { name: 'Empathy' }),
      }),
      edit: (doc, ctx) => {
        softDeleteStored(doc, 'rubrics', ctx.retired.id);
      },
    });
    const server = await startFromDocument(document);
    const { rubric, retired } = context;

    const recased = await ok(server, rubric.id, 'update', { baseVersion: 1, name: 'EMPATHY' });
    expect(recased.data.name).toBe('EMPATHY');

    const reused = await ok(server, rubric.id, 'update', { baseVersion: 2, name: 'retired rubric' });
    expect(reused.data).toMatchObject({ name: 'retired rubric', code: rubric.code });
    expect(server.repo.get('rubrics', retired.id)).toMatchObject({ name: 'Retired rubric' });
  });
});

describe('rubric activate and restore: name uniqueness recheck', () => {
  // @spec MDATA-RUB-013
  it('refuses to restore a rubric whose name a live rubric took while it was deleted, with 409 DUPLICATE_KEY on name', async () => {
    const server = await startMasterDataServer();
    const original = await createRubric(server.client, { name: 'Empathy' });
    await ok(server, original.id, 'delete', { baseVersion: 1, reason: DELETE_REASON });
    await createRubric(server.client, { name: 'EMPATHY' });
    const revBefore = server.repo.storeRev();
    const storedBefore = structuredClone(server.repo.get('rubrics', original.id));

    const res = await act(server, original.id, 'restore', { baseVersion: 2 });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['name'], details: { collection: 'rubrics' } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('rubrics', original.id)).toEqual(storedBefore);
    expect(storedBefore.deleted).toMatchObject({ reason: DELETE_REASON });
  });

  // @spec MDATA-RUB-013
  it('restores a deleted rubric once no live rubric holds its name', async () => {
    const server = await startMasterDataServer();
    const original = await createRubric(server.client, { name: 'Empathy' });
    await ok(server, original.id, 'delete', { baseVersion: 1, reason: DELETE_REASON });
    const taker = await createRubric(server.client, { name: 'EMPATHY' });
    await ok(server, taker.id, 'update', { baseVersion: 1, name: 'Empathy on escalations' });

    const body = await ok(server, original.id, 'restore', { baseVersion: 2 });
    expect(body.data).toMatchObject({ name: 'Empathy', deleted: null, version: 3 });
  });

  // @spec MDATA-RUB-013
  it('refuses to activate an Inactive rubric whose name equals another live rubric name case-insensitively, with 409 DUPLICATE_KEY on name', async () => {
    const { document, context } = await prepareMasterDataStore({
      setup: async (first) => ({
        live: await createRubric(first.client, { name: 'Empathy' }),
        twin: await createRubric(first.client, { name: 'Rapport' }),
      }),
      edit: (doc, ctx) => {
        // A state no action reaches: an Inactive rubric sharing a live name.
        const twin = storedRecord(doc, 'rubrics', ctx.twin.id);
        twin.name = 'EMPATHY';
        twin.status = 'inactive';
      },
    });
    const server = await startFromDocument(document);
    const { twin } = context;
    const revBefore = server.repo.storeRev();
    const storedBefore = structuredClone(server.repo.get('rubrics', twin.id));

    const res = await act(server, twin.id, 'activate', { baseVersion: storedBefore.version });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['name'], details: { collection: 'rubrics' } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('rubrics', twin.id)).toEqual(storedBefore);
  });
});

describe('rubric revision', () => {
  // @spec MDATA-REV-003
  it('raises revision by 1 for a change to each of name, description, category, ratingGuidance and naCriteria, and by 1 for one update changing all five', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    expect(rubric.revision).toBe(1);

    const steps = [
      { name: 'Empathy and rapport' },
      { description: 'Whether the Care Navigator acknowledges the caller.' },
      { category: 'Communication' },
      { ratingGuidance: { 3: 'Some acknowledgement.' } },
      { naCriteria: 'Not applicable on a wrong-number call.' },
    ];
    let version = 1;
    let revision = 1;
    for (const fields of steps) {
      const body = await ok(server, rubric.id, 'update', { baseVersion: version, ...fields });
      version += 1;
      revision += 1;
      expect(body.data).toMatchObject({ version, revision, ...fields });
    }
    expect(server.repo.get('rubrics', rubric.id).revision).toBe(6);

    const all = await ok(server, rubric.id, 'update', {
      baseVersion: version,
      name: 'Empathy',
      description: 'Acknowledgement of the caller.',
      category: 'Rapport',
      ratingGuidance: { 5: 'Consistent acknowledgement.' },
      naCriteria: 'Not applicable when the call drops.',
    });
    expect(all.data).toMatchObject({ version: version + 1, revision: 7 });
  });

  // @spec MDATA-REV-004
  it('keeps revision through deactivate, activate, delete and restore while each raises version', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    const edited = await ok(server, rubric.id, 'update', { baseVersion: 1, description: 'Acknowledgement of the caller.' });
    expect(edited.data).toMatchObject({ version: 2, revision: 2 });

    const sequence = [
      ['deactivate', {}],
      ['activate', {}],
      ['delete', { reason: DELETE_REASON }],
      ['restore', {}],
    ];
    let version = 2;
    for (const [name, extra] of sequence) {
      const body = await ok(server, rubric.id, name, { baseVersion: version, ...extra });
      version += 1;
      expect(body.data).toMatchObject({ version, revision: 2 });
    }
    expect(server.repo.get('rubrics', rubric.id)).toMatchObject({ version: 6, revision: 2, status: 'active', deleted: null });
  });
});

describe('rubric audit events', () => {
  // @spec MDATA-AUDIT-003
  it('writes rubric.created, rubric.updated, rubric.deactivated, rubric.activated, rubric.deleted and rubric.restored, one per action, with changes and the reason', async () => {
    const server = await startMasterDataServer();
    const createdRes = await server.client.create('rubrics', { name: 'Empathy' });
    const created = expectActionEnvelope(createdRes, { status: 201 });
    const id = created.data.id;
    expect(created.meta.auditEventIds).toHaveLength(1);
    expect(auditEventById(server, created.meta.auditEventIds[0])).toMatchObject({
      action: 'rubric.created',
      entityType: 'rubric',
      entityId: id,
      actorUserId: ADMIN.id,
      source: 'user',
    });

    /** Runs an action and returns its one audit event. */
    async function eventOf(name, body) {
      const res = await ok(server, id, name, body);
      expect(res.meta.auditEventIds).toHaveLength(1);
      const event = auditEventById(server, res.meta.auditEventIds[0]);
      expect(event).toMatchObject({ action: `rubric.${name === 'update' ? 'updated' : `${name}d`}`, entityType: 'rubric', entityId: id, actorUserId: ADMIN.id });
      return event;
    }

    const updated = await eventOf('update', { baseVersion: 1, name: 'Empathy and rapport', reason: UPDATE_REASON });
    expect(updated.action).toBe('rubric.updated');
    expect(updated.reason).toBe(UPDATE_REASON);
    expect(updated.changes).toContainEqual({ field: 'name', from: 'Empathy', to: 'Empathy and rapport' });

    const deactivated = await eventOf('deactivate', { baseVersion: 2, reason: 'Paused for calibration.' });
    expect(deactivated.action).toBe('rubric.deactivated');
    expect(deactivated.reason).toBe('Paused for calibration.');
    expect(deactivated.changes).toContainEqual({ field: 'status', from: 'active', to: 'inactive' });

    const activated = await eventOf('activate', { baseVersion: 3 });
    expect(activated.action).toBe('rubric.activated');
    expect(activated.reason ?? null).toBeNull();
    expect(activated.changes).toContainEqual({ field: 'status', from: 'inactive', to: 'active' });

    const deleted = await eventOf('delete', { baseVersion: 4, reason: DELETE_REASON });
    expect(deleted.action).toBe('rubric.deleted');
    expect(deleted.reason).toBe(DELETE_REASON);
    expect(deleted.changes.map((c) => c.field)).toContain('deleted');

    const restored = await eventOf('restore', { baseVersion: 5 });
    expect(restored.action).toBe('rubric.restored');
    expect(restored.changes.map((c) => c.field)).toContain('deleted');

    const rubricActions = server
      .auditEvents()
      .filter((e) => e.entityId === id)
      .map((e) => e.action);
    expect(rubricActions).toEqual(['rubric.created', 'rubric.updated', 'rubric.deactivated', 'rubric.activated', 'rubric.deleted', 'rubric.restored']);
  });

  // @spec MDATA-AUDIT-003
  it('writes no rubric event for a refused action', async () => {
    const server = await startMasterDataServer();
    await createRubric(server.client, { name: 'Greeting and verification' });
    const rubric = await createRubric(server.client, { name: 'Empathy' });
    const countBefore = server.auditEvents().length;

    expectErrorEnvelope(await act(server, rubric.id, 'update', { baseVersion: 1, name: 'greeting and verification' }), { status: 409, code: 'DUPLICATE_KEY' });
    expectErrorEnvelope(await act(server, rubric.id, 'update', { baseVersion: 1, naCriteria: text(501) }), { status: 422, code: 'VALIDATION_FAILED' });
    expect(server.auditEvents()).toHaveLength(countBefore);
  });
});
