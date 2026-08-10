// @vitest-environment node
// API tests for the shared record lifecycle of the soft-deletable master
// collections (sub-slice 10a, area A2): soft delete and restore of rubrics,
// flags, Care Navigators and snippets, activate and deactivate of every
// master record, the soft-deleted refusal of every other action, envelope
// versions against content revisions, and the Administrator's Care Navigator
// reads around a delete and a restore.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Data Model: `status` is independent of `deleted`; a soft delete keeps
//     the status the record had, and a restore returns it with that status;
//   - Lifecycles: soft delete and restore are in-place, versioned changes
//     that keep the ID and every reference resolving; restore any time; every
//     action other than restore on a soft-deleted record is
//     `409 INVALID_TRANSITION` with `details.deleted: true`; activating an
//     Active record or deactivating an Inactive one is `409 INVALID_TRANSITION`;
//   - Configuration Changes and Revisions: `status` and `deleted` (and a
//     flag's `programCodes`, a program's `description`) are not
//     revision-bearing;
//   - Write Actions and Errors: `.../actions/activate`, `deactivate`,
//     `delete`, `restore` with `reason` required for delete (at least 10
//     characters) and optional otherwise; the status precondition sub-order
//     puts the soft-deleted refusal before any wrong-status refusal; audit
//     codes `<entity>.deleted` and `<entity>.restored`;
//   - Reads and Visibility: an Administrator's Care Navigator list leaves
//     soft-deleted records out unless `includeDeleted=true`;
// and docs/intent/data-platform/data-platform-design.md (Record envelope:
// `deleted` is `{ atIso, byUserId, reason }`; Soft delete and restore;
// Error envelope: INVALID_TRANSITION details `status`, `version`,
// `allowedFrom`, `deleted`).
//
// Store setup (mdata-store-setup.js): a first server creates, through the
// real API as the Administrator, the Active program HAVEN (one rubric
// weighted 100, one encounter type), the Inactive program SPARE, and one
// unreferenced record of each soft-deletable kind (rubric "Hold etiquette",
// flag RF-21 in HAVEN, Care Navigator Riley Morgan in HAVEN, a HAVEN
// snippet), plus the Care Navigators Casey Brooks (SPARE) and Taylor Quinn
// (HAVEN, then deactivated). Each test starts its own server on a copy of
// that store, with the stub EVAL sibling so the `evaluations` collection
// exists for the referential checks.
//
// Test data only: every name and code below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { careNavigatorById, flagByCode, rubricByCode, snippetById } from '../../../server/services/master-data.js';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createStubEval, IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createActiveProgram,
  createCareNavigator,
  createFlag,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  RELOAD_ISO,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const DELETE_REASON = 'Created twice by mistake.';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The four soft-deletable kinds: collection, audit entity type, the context key of the setup record and an update body. */
const KINDS = Object.freeze([
  { kind: 'rubric', collection: 'rubrics', entityType: 'rubric', key: 'rubric', update: { name: 'Hold etiquette and pacing' } },
  { kind: 'flag', collection: 'flags', entityType: 'flag', key: 'flag', update: { name: 'Callback never scheduled' } },
  { kind: 'Care Navigator', collection: 'careNavigators', entityType: 'care_navigator', key: 'riley', update: { name: 'Riley Morgan-Hale' } },
  { kind: 'snippet', collection: 'snippets', entityType: 'snippet', key: 'snippet', update: { title: 'Callback not confirmed today' } },
]);

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()] },
    setup: async (first) => {
      const { program } = await createActiveProgram(first.client, { programCode: 'HAVEN', name: 'Haven' });
      const spare = await createProgram(first.client, { programCode: 'SPARE', name: 'Spare Program' });
      const rubric = await createRubric(first.client, { name: 'Hold etiquette' });
      const flag = await createFlag(first.client, {
        code: 'RF-21',
        kind: 'red_flag',
        name: 'Missed callback',
        description: 'The navigator did not schedule the promised callback.',
        severity: 'high',
        programCodes: ['HAVEN'],
      });
      const riley = await createCareNavigator(first.client, { name: 'Riley Morgan', employeeId: 'E-410', programCodes: ['HAVEN'] });
      const casey = await createCareNavigator(first.client, { name: 'Casey Brooks', programCodes: ['SPARE'] });
      const taylor = await createCareNavigator(first.client, { name: 'Taylor Quinn', programCodes: ['HAVEN'] });
      const taylorRes = await first.client.action('careNavigators', taylor.id, 'deactivate', { baseVersion: taylor.version });
      if (taylorRes.status !== 200) throw new Error(`Deactivating Taylor Quinn answered ${taylorRes.status}: ${taylorRes.text}`);
      const snippetRes = await first.client.create('snippets', {
        programCode: 'HAVEN',
        fieldKind: 'rubric_comment',
        title: 'Callback not confirmed',
        body: 'The navigator did not confirm the callback time.',
      });
      if (snippetRes.status !== 201) throw new Error(`Creating the snippet answered ${snippetRes.status}: ${snippetRes.text}`);
      return { program, spare, rubric, flag, riley, casey, taylor: taylorRes.body.data, snippet: snippetRes.body.data };
    },
  });
  expect(prepared.context.program.status).toBe('active');
  expect(prepared.context.spare.status).toBe('inactive');
  expect(prepared.context.taylor.status).toBe('inactive');
});

afterEach(async () => {
  await closeAllTestServers();
});

function startServer(clock) {
  return startFromDocument(prepared.document, { extraComponents: [createStubEval()], ...(clock ? { clock } : {}) });
}

function idOf(spec) {
  return prepared.context[spec.key].id;
}

function stored(server, spec) {
  return server.repo.list(spec.collection, { includeDeleted: true }).find((r) => r.id === idOf(spec));
}

/** Sends a lifecycle action with the record's current version as baseVersion. */
function act(server, spec, name, extra = {}) {
  return server.client.action(spec.collection, idOf(spec), name, { baseVersion: stored(server, spec).version, ...extra });
}

/** Sends a lifecycle action and expects it to succeed; resolves to the returned record. */
async function actOk(server, spec, name, extra = {}) {
  const before = stored(server, spec).version;
  const res = await act(server, spec, name, extra);
  return expectActionEnvelope(res, { status: 200, primary: { id: idOf(spec), version: before + 1 } }).data;
}

/** The record as the in-transaction display-name resolvers return it. */
async function resolved(server, spec) {
  const record = stored(server, spec);
  const { value } = await server.repo.transact(
    async (tx) => {
      if (spec.collection === 'rubrics') return rubricByCode(tx, record.code);
      if (spec.collection === 'flags') return flagByCode(tx, record.code);
      if (spec.collection === 'careNavigators') return careNavigatorById(tx, record.id);
      return snippetById(tx, record.id);
    },
    { actor: { system: true, jobName: null } },
  );
  return value;
}

async function careNavigatorIds(server, query) {
  const res = await server.client.get('/api/care-navigators', query ? { query } : {});
  expectReadEnvelope(res, { list: true });
  return res.body.data.map((c) => c.id).sort();
}

describe('soft delete', () => {
  // @spec MDATA-LIFE-001, MDATA-REC-004, IAM-USER-015
  it.each(KINDS)('sets deleted in place on an unreferenced $kind with a new version, keeping the ID, the status and every reference', async (spec) => {
    const server = await startServer();
    const before = structuredClone(stored(server, spec));
    expect(before.deleted).toBeNull();
    const countBefore = server.repo.list(spec.collection, { includeDeleted: true }).length;

    const res = await act(server, spec, 'delete', { reason: DELETE_REASON });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: before.id, version: before.version + 1 } });
    expect(body.effects.created).toEqual([]);
    expect(body.effects.changed).toContainEqual({ collection: spec.collection, id: before.id, version: before.version + 1 });

    expect(body.data.deleted).toEqual({ atIso: body.data.updatedAtIso, byUserId: ADMIN.id, reason: DELETE_REASON });
    expect(body.data.deleted.byUserId).toMatch(/^USR-/);
    expect(body.data.updatedByUserId).toBe(ADMIN.id);
    expect(body.data.status).toBe(before.status);
    const { version, updatedAtIso, updatedByUserId, deleted, ...content } = body.data;
    const { version: v0, updatedAtIso: u0, updatedByUserId: b0, deleted: d0, ...contentBefore } = before;
    expect(content).toEqual(contentBefore);

    // In place: the same record, not a copy elsewhere, and it still resolves by its ID or code.
    expect(server.repo.list(spec.collection, { includeDeleted: true })).toHaveLength(countBefore);
    expect(stored(server, spec)).toEqual(body.data);
    expect(await resolved(server, spec)).toMatchObject({ id: before.id, deleted: body.data.deleted });

    const event = auditEventById(server, body.meta.auditEventIds[0]);
    expect(event).toMatchObject({ action: `${spec.entityType}.deleted`, entityType: spec.entityType, entityId: before.id, actorUserId: ADMIN.id, reason: DELETE_REASON });
  });

  // @spec MDATA-REC-004
  it.each(KINDS)('keeps the Inactive status of a $kind deactivated before the delete', async (spec) => {
    const server = await startServer();
    await actOk(server, spec, 'deactivate');
    const data = await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    expect(data.status).toBe('inactive');
    expect(data.deleted).not.toBeNull();
    expect(stored(server, spec).status).toBe('inactive');
  });

  // @spec MDATA-LIFE-002
  it.each(KINDS)('answers 422 VALIDATION_FAILED on reason when a $kind delete reason is missing or under 10 characters after trimming', async (spec) => {
    const server = await startServer();
    const before = structuredClone(stored(server, spec));
    const revBefore = server.repo.storeRev();
    for (const reason of [undefined, '', '          ', '  Too short  ', '123456789', ' 123456789 \n']) {
      const res = await act(server, spec, 'delete', reason === undefined ? {} : { reason });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    }
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(stored(server, spec)).toEqual(before);

    // Exactly 10 characters after trimming is enough.
    const data = await actOk(server, spec, 'delete', { reason: '  Duplicate!  ' });
    expect(data.deleted).not.toBeNull();
  });
});

describe('activate, deactivate and restore reasons', () => {
  // @spec MDATA-LIFE-003
  it.each(KINDS)('accepts activate, deactivate and restore of a $kind with and without a reason', async (spec) => {
    const server = await startServer();
    expect((await actOk(server, spec, 'deactivate')).status).toBe('inactive');
    expect((await actOk(server, spec, 'activate', { reason: 'Back in use for the spring pilot.' })).status).toBe('active');
    expect((await actOk(server, spec, 'deactivate', { reason: 'Paused while the script is reviewed.' })).status).toBe('inactive');
    expect((await actOk(server, spec, 'activate')).status).toBe('active');

    await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    expect((await actOk(server, spec, 'restore')).deleted).toBeNull();
    await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    expect((await actOk(server, spec, 'restore', { reason: 'Deleted by mistake.' })).deleted).toBeNull();
  });
});

describe('restore', () => {
  // @spec MDATA-LIFE-004, MDATA-REC-005
  it.each(KINDS)('clears deleted on a $kind in place with a new version, long after the delete, and returns the status it had while deleted', async (spec) => {
    const clock = createManualClock(RELOAD_ISO);
    const server = await startServer(clock);
    await actOk(server, spec, 'deactivate');
    const deletedRecord = await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    expect(deletedRecord.status).toBe('inactive');

    clock.advance(400 * DAY_MS);
    // 400 days outlast any session, so the Administrator signs in again before restoring.
    server.client = (await server.signInAs('admin')).client;
    const res = await act(server, spec, 'restore');
    const body = expectActionEnvelope(res, { status: 200, primary: { id: deletedRecord.id, version: deletedRecord.version + 1 } });
    expect(body.data.deleted).toBeNull();
    expect(body.data.status).toBe('inactive');
    expect(body.data.updatedAtIso).toBe(clock.nowIso());
    expect(body.effects.changed).toContainEqual({ collection: spec.collection, id: deletedRecord.id, version: deletedRecord.version + 1 });
    expect(stored(server, spec)).toEqual(body.data);
    expect(server.repo.list(spec.collection, {}).map((r) => r.id)).toContain(deletedRecord.id);

    const event = auditEventById(server, body.meta.auditEventIds[0]);
    expect(event).toMatchObject({ action: `${spec.entityType}.restored`, entityType: spec.entityType, entityId: deletedRecord.id, actorUserId: ADMIN.id });
  });

  // @spec MDATA-REC-005
  it.each(KINDS)('returns an Active $kind as Active after a restore', async (spec) => {
    const server = await startServer();
    await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    const data = await actOk(server, spec, 'restore');
    expect(data).toMatchObject({ status: 'active', deleted: null });
  });
});

describe('actions on a soft-deleted record', () => {
  // @spec MDATA-LIFE-005
  it.each(KINDS)('answers 409 INVALID_TRANSITION with details.deleted true to update, activate, deactivate and delete of a soft-deleted $kind', async (spec) => {
    const server = await startServer();
    await actOk(server, spec, 'deactivate');
    await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    const before = structuredClone(stored(server, spec));
    const revBefore = server.repo.storeRev();

    const attempts = [
      ['update', { ...spec.update }],
      ['activate', {}],
      ['deactivate', {}],
      ['delete', { reason: DELETE_REASON }],
    ];
    for (const [name, extra] of attempts) {
      const res = await act(server, spec, name, extra);
      expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true, status: 'inactive', version: before.version } });
    }
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(stored(server, spec)).toEqual(before);
  });

  // @spec MDATA-LIFE-005
  it.each(['bulkActivate', 'bulkDeactivate'])('answers 409 INVALID_TRANSITION with details.deleted true when a %s item is a soft-deleted Care Navigator, and changes no item', async (name) => {
    const server = await startServer();
    const riley = KINDS.find((k) => k.key === 'riley');
    await actOk(server, riley, 'delete', { reason: DELETE_REASON });
    const { casey, taylor } = prepared.context;
    const other = name === 'bulkActivate' ? server.repo.get('careNavigators', taylor.id) : server.repo.get('careNavigators', casey.id);
    const before = structuredClone(server.repo.list('careNavigators', { includeDeleted: true }));
    const revBefore = server.repo.storeRev();

    const res = await server.client.bulk('careNavigators', name, {
      items: [
        { careNavigatorId: other.id, baseVersion: other.version },
        { careNavigatorId: idOf(riley), baseVersion: stored(server, riley).version },
      ],
    });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('careNavigators', { includeDeleted: true })).toEqual(before);
  });

  // @spec MDATA-ERR-006
  it.each(KINDS)('reports a soft-deleted $kind that is also in the wrong status as deleted, not as a wrong-status transition', async (spec) => {
    const server = await startServer();
    // Active and deleted: activate is wrong-status too.
    await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    expectErrorEnvelope(await act(server, spec, 'activate'), { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true, status: 'active' } });

    // Inactive and deleted: deactivate is wrong-status too.
    await actOk(server, spec, 'restore');
    await actOk(server, spec, 'deactivate');
    await actOk(server, spec, 'delete', { reason: DELETE_REASON });
    expectErrorEnvelope(await act(server, spec, 'deactivate'), { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true, status: 'inactive' } });
  });
});

describe('activate and deactivate in the current status', () => {
  const PROGRAM = Object.freeze({ kind: 'program', collection: 'programs', entityType: 'program', key: 'program' });
  const SPARE = Object.freeze({ kind: 'program', collection: 'programs', entityType: 'program', key: 'spare' });

  // @spec MDATA-LIFE-006
  it.each([PROGRAM, ...KINDS])('answers 409 INVALID_TRANSITION to activating an Active $kind and changes nothing', async (spec) => {
    const server = await startServer();
    const before = structuredClone(stored(server, spec));
    expect(before.status).toBe('active');
    const revBefore = server.repo.storeRev();

    expectErrorEnvelope(await act(server, spec, 'activate'), {
      status: 409,
      code: 'INVALID_TRANSITION',
      details: { status: 'active', version: before.version, allowedFrom: ['inactive'] },
    });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(stored(server, spec)).toEqual(before);
  });

  // @spec MDATA-LIFE-007
  it.each([SPARE, ...KINDS])('answers 409 INVALID_TRANSITION to deactivating an Inactive $kind and changes nothing', async (spec) => {
    const server = await startServer();
    if (stored(server, spec).status === 'active') await actOk(server, spec, 'deactivate');
    const before = structuredClone(stored(server, spec));
    expect(before.status).toBe('inactive');
    const revBefore = server.repo.storeRev();

    expectErrorEnvelope(await act(server, spec, 'deactivate'), {
      status: 409,
      code: 'INVALID_TRANSITION',
      details: { status: 'inactive', version: before.version, allowedFrom: ['active'] },
    });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(stored(server, spec)).toEqual(before);
  });
});

describe('envelope version and content revision', () => {
  /** Applies an action and returns the version and revision steps it made. */
  async function step(server, spec, name, extra) {
    const before = stored(server, spec);
    const res = await act(server, spec, name, extra);
    expectActionEnvelope(res, { status: 200 });
    const after = stored(server, spec);
    return { version: after.version - before.version, revision: after.revision - before.revision };
  }

  // @spec MDATA-REC-007
  it('raises a rubric version on every write and its revision only on a revision-bearing change', async () => {
    const server = await startServer();
    const rubric = KINDS.find((k) => k.key === 'rubric');
    expect(await step(server, rubric, 'deactivate')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, rubric, 'activate')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, rubric, 'delete', { reason: DELETE_REASON })).toEqual({ version: 1, revision: 0 });
    expect(await step(server, rubric, 'restore')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, rubric, 'update', { name: 'Hold etiquette and pacing' })).toEqual({ version: 1, revision: 1 });
    expect(await step(server, rubric, 'update', { description: 'Whether the navigator asks before placing a hold.' })).toEqual({ version: 1, revision: 1 });
    expect(await step(server, rubric, 'update', { category: 'Etiquette' })).toEqual({ version: 1, revision: 1 });
  });

  // @spec MDATA-REC-007
  it('raises a flag version on every write and its revision only on a revision-bearing change', async () => {
    const server = await startServer();
    const flag = KINDS.find((k) => k.key === 'flag');
    expect(await step(server, flag, 'update', { programCodes: ['HAVEN', 'SPARE'] })).toEqual({ version: 1, revision: 0 });
    expect(await step(server, flag, 'deactivate')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, flag, 'activate')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, flag, 'delete', { reason: DELETE_REASON })).toEqual({ version: 1, revision: 0 });
    expect(await step(server, flag, 'restore')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, flag, 'update', { severity: 'critical' })).toEqual({ version: 1, revision: 1 });
    expect(await step(server, flag, 'update', { name: 'Callback never scheduled' })).toEqual({ version: 1, revision: 1 });
  });

  // @spec MDATA-REC-007
  it('raises a program version on every write and its revision only on a revision-bearing change', async () => {
    const server = await startServer();
    const program = { collection: 'programs', key: 'program' };
    expect(await step(server, program, 'update', { description: 'Fictional care-navigation program.' })).toEqual({ version: 1, revision: 0 });
    expect(await step(server, program, 'addEncounterType', { label: 'Warm transfer' })).toEqual({ version: 1, revision: 0 });
    expect(await step(server, program, 'deactivate')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, program, 'activate')).toEqual({ version: 1, revision: 0 });
    expect(await step(server, program, 'update', { name: 'Haven Care Navigation' })).toEqual({ version: 1, revision: 1 });
  });
});

describe('Administrator Care Navigator reads around a delete and a restore', () => {
  // @spec MDATA-VIS-001
  it('lists every Care Navigator that is not soft-deleted, Active and Inactive in every program, and shows the deleted one only with includeDeleted=true', async () => {
    const server = await startServer();
    const { riley, casey, taylor } = prepared.context;
    const live = [riley.id, casey.id, taylor.id].sort();
    expect(await careNavigatorIds(server)).toEqual(live);

    const rileySpec = KINDS.find((k) => k.key === 'riley');
    await actOk(server, rileySpec, 'delete', { reason: DELETE_REASON });
    expect(await careNavigatorIds(server)).toEqual([casey.id, taylor.id].sort());
    expect(await careNavigatorIds(server, { includeDeleted: 'false' })).toEqual([casey.id, taylor.id].sort());
    expect(await careNavigatorIds(server, { includeDeleted: 'true' })).toEqual(live);

    // Read by ID of the remaining Active (SPARE) and Inactive (HAVEN) Care Navigators.
    for (const [id, status] of [
      [casey.id, 'active'],
      [taylor.id, 'inactive'],
    ]) {
      const res = await server.client.get(`/api/care-navigators/${id}`);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data).toMatchObject({ id, status, deleted: null });
    }

    await actOk(server, rileySpec, 'restore');
    expect(await careNavigatorIds(server)).toEqual(live);
  });
});
