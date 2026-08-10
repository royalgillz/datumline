// @vitest-environment node
// API tests for the Care Navigator record actions of sub-slice 10a, area A8:
// `update` (name, employeeId, programCodes and an optional reason) with the
// create field rules applied to an update, the rename audit event, the
// `activate`, `delete` and `restore` actions with their audit codes, and the
// end of the offer for new evaluations and for EVAL's Care Navigator
// correction once a Care Navigator is deactivated, while evaluations that
// already name it continue through the workflow.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Care Navigator: `name` 1 to 120 characters, not unique; `employeeId`
//     optional, at most 40 characters, trimmed, unique case-insensitively
//     across all Care Navigator records including soft-deleted ones;
//     `programCodes` at least one, no duplicates, each an existing program
//     when newly set; only Active, non-deleted Care Navigators assigned to the
//     program are offered for new evaluations and for Care Navigator
//     corrections;
//   - Write Actions and Errors: Update Care Navigator
//     `POST /api/care-navigators/:id/actions/update` with any of `name`,
//     `employeeId`, `programCodes`, `reason?`, rules as create;
//     `.../actions/activate`, `deactivate`, `delete`, `restore` with `reason`
//     required for delete (at least 10 characters); `409 DUPLICATE_KEY` only
//     when uniqueness is the sole failure, otherwise `422 VALIDATION_FAILED`
//     listing every failing path; audit codes `care_navigator.updated`,
//     `activated`, `deactivated`, `deleted`, `restored`, each carrying
//     `changes` for the fields it changed and the `reason` when given;
// and docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Corrections: `correctCareNavigator` answers 422 on `careNavigatorId` for a
// Care Navigator that is not eligible).
//
// Two stores:
//   - the master-data store (mdata-store-setup.js, stub EVAL sibling): the
//     Active program HAVEN, the Inactive program OTHER, the Care Navigators
//     Riley Morgan (E-300), Casey Brooks (E-301), the soft-deleted Robin Hale
//     (E-100) and Sam Archive (HAVEN). A stored program code always names a
//     program: programs are never deleted, and DATA refuses any commit that
//     touches a record whose stored reference no longer resolves
//     (DATA-ERR-023), so the "newly set" half of the program rule is seen on
//     the codes an update adds beside the stored ones;
//   - the A8 evaluation store (eval-a8-server.js: real IAM, MDATA, SLA and
//     EVAL components, the Care Navigators CN-A Avery and CN-B Blake in
//     HAVEN) for the deactivation offer rule.
//
// Staged under tests/_pending/slice10/api/master-data/; final location
// tests/api/master-data/ (imports below are relative to that location).
//
// Test data only: every name and employee ID below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { A8_LATER_ISO, PROGRAM as A8_PROGRAM, prepareA8Store, startA8Server } from '../../helpers/server/eval-a8-server.js';
import { createStubEval, IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  auditEventsWithAction,
  createActiveProgram,
  createCareNavigator,
  createProgram,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const HAVEN = 'HAVEN';
const OTHER = 'OTHER';
const REASON = 'Name corrected after the HR record review.';
const DELETE_REASON = 'Created twice during onboarding.';

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()] },
    setup: async (first) => {
      await createActiveProgram(first.client, { programCode: HAVEN, name: 'Haven' });
      await createProgram(first.client, { programCode: OTHER, name: 'Other Program' });
      const riley = await createCareNavigator(first.client, { name: 'Riley Morgan', employeeId: 'E-300', programCodes: [HAVEN] });
      const casey = await createCareNavigator(first.client, { name: 'Casey Brooks', employeeId: 'E-301', programCodes: [HAVEN] });
      const robin = await createCareNavigator(first.client, { name: 'Robin Hale', employeeId: 'E-100', programCodes: [HAVEN] });
      const legacy = await createCareNavigator(first.client, { name: 'Sam Archive', programCodes: [HAVEN] });
      return { riley, casey, robin, legacy };
    },
    edit: (document, context) => {
      softDeleteStored(document, 'careNavigators', context.robin.id);
    },
  });
});

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document, { extraComponents: [createStubEval()] });
}

function text(length, char = 'a') {
  return char.repeat(length);
}

function stored(server, id) {
  return server.repo.get('careNavigators', id);
}

/** POST .../actions/<name> on a Care Navigator with its stored version as baseVersion. */
function act(server, id, name, body = {}) {
  return server.client.action('careNavigators', id, name, { baseVersion: stored(server, id).version, ...body });
}

function update(server, id, fields) {
  return act(server, id, 'update', fields);
}

/** An update expected to succeed; resolves to the returned record. */
async function updateOk(server, id, fields) {
  const before = stored(server, id);
  const res = await update(server, id, fields);
  return expectActionEnvelope(res, { status: 200, primary: { id, version: before.version + 1 } }).data;
}

/** An update expected to fail with the given code on exactly the given paths, changing nothing. */
async function expectUpdateRejected(server, id, fields, paths, { status = 422, code = 'VALIDATION_FAILED', details } = {}) {
  const revBefore = server.repo.storeRev();
  const before = structuredClone(stored(server, id));
  const res = await update(server, id, fields);
  expectErrorEnvelope(res, { status, code, fields: paths, details });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(stored(server, id)).toEqual(before);
  return res;
}

describe('POST /api/care-navigators/:id/actions/update', () => {
  // @spec MDATA-WRITE-016, MDATA-CN-013, MDATA-AUDIT-005
  it('renames a Care Navigator at the next version and records the old and the new name and the reason in care_navigator.updated', async () => {
    const server = await startServer();
    const { riley } = prepared.context;
    const revBefore = server.repo.storeRev();

    const res = await update(server, riley.id, { name: 'Riley Morgan-Hale', reason: REASON });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: riley.id, version: 2 } });
    expect(body.data).toMatchObject({
      id: riley.id,
      version: 2,
      name: 'Riley Morgan-Hale',
      employeeId: 'E-300',
      programCodes: [HAVEN],
      status: 'active',
      deleted: null,
      updatedByUserId: ADMIN.id,
    });
    expect(body.effects.changed).toEqual([{ collection: 'careNavigators', id: riley.id, version: 2 }]);
    expect(body.meta.storeRev).toBe(revBefore + 1);
    expect(stored(server, riley.id)).toMatchObject({ name: 'Riley Morgan-Hale', version: 2 });

    expect(body.meta.auditEventIds).toHaveLength(1);
    const event = auditEventById(server, body.meta.auditEventIds[0]);
    expect(event).toMatchObject({
      action: 'care_navigator.updated',
      entityType: 'care_navigator',
      entityId: riley.id,
      actorUserId: ADMIN.id,
      source: 'user',
      reason: REASON,
    });
    expect(event.changes).toEqual([{ field: 'name', from: 'Riley Morgan', to: 'Riley Morgan-Hale' }]);
  });

  // @spec MDATA-WRITE-016, MDATA-AUDIT-005
  it('updates employeeId and programCodes together without a reason, with one change entry per field', async () => {
    const server = await startServer();
    const { riley } = prepared.context;

    const data = await updateOk(server, riley.id, { employeeId: 'E-310', programCodes: [HAVEN, OTHER] });
    expect(data).toMatchObject({ name: 'Riley Morgan', employeeId: 'E-310', programCodes: [HAVEN, OTHER] });

    const [event] = auditEventsWithAction(server, 'care_navigator.updated').filter((e) => e.entityId === riley.id);
    expect(event.reason ?? null).toBeNull();
    expect(event.changes).toHaveLength(2);
    expect(event.changes).toEqual(
      expect.arrayContaining([
        { field: 'employeeId', from: 'E-300', to: 'E-310' },
        { field: 'programCodes', from: [HAVEN], to: [HAVEN, OTHER] },
      ]),
    );
  });

  // @spec MDATA-WRITE-016
  it('rejects an update body without baseVersion, or with a field the action does not take, and changes nothing', async () => {
    const server = await startServer();
    const { riley } = prepared.context;
    const revBefore = server.repo.storeRev();

    const missing = await server.client.action('careNavigators', riley.id, 'update', { name: 'Riley Morgan-Hale' });
    expectErrorEnvelope(missing, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });

    await expectUpdateRejected(server, riley.id, { status: 'inactive' }, ['status']);
    await expectUpdateRejected(server, riley.id, { revision: 2 }, ['revision']);

    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-CN-003
  it('rejects a name of 0 or 121 characters on name and accepts 120', async () => {
    const server = await startServer();
    const { riley } = prepared.context;

    await expectUpdateRejected(server, riley.id, { name: '' }, ['name']);
    await expectUpdateRejected(server, riley.id, { name: text(121) }, ['name']);

    expect((await updateOk(server, riley.id, { name: text(120) })).name).toBe(text(120));
  });

  // @spec MDATA-CN-004
  it('accepts a rename to a name another Care Navigator already uses, in any case', async () => {
    const server = await startServer();
    const { riley, legacy, casey } = prepared.context;

    expect((await updateOk(server, riley.id, { name: 'Casey Brooks' })).name).toBe('Casey Brooks');
    expect((await updateOk(server, legacy.id, { name: 'CASEY BROOKS' })).name).toBe('CASEY BROOKS');

    expect(stored(server, casey.id).name).toBe('Casey Brooks');
    expect(server.repo.list('careNavigators', {}).filter((c) => c.name.toLowerCase() === 'casey brooks')).toHaveLength(3);
  });

  // @spec MDATA-CN-005
  it('trims the employee ID before validating and storing it', async () => {
    const server = await startServer();
    const { riley, casey } = prepared.context;

    expect((await updateOk(server, riley.id, { employeeId: '  E-310 ' })).employeeId).toBe('E-310');
    expect(stored(server, riley.id).employeeId).toBe('E-310');

    // 40 characters wrapped in spaces pass the 40-character rule once trimmed.
    expect((await updateOk(server, casey.id, { employeeId: `   ${text(40, '8')}  ` })).employeeId).toBe(text(40, '8'));
    expect(stored(server, casey.id).employeeId).toBe(text(40, '8'));
  });

  // @spec MDATA-CN-006
  it('rejects an employee ID of 41 characters on employeeId and accepts 40', async () => {
    const server = await startServer();
    const { riley } = prepared.context;

    await expectUpdateRejected(server, riley.id, { employeeId: text(41, '7') }, ['employeeId']);
    expect((await updateOk(server, riley.id, { employeeId: text(40, '7') })).employeeId).toBe(text(40, '7'));
  });

  // @spec MDATA-CN-007
  it('answers 409 DUPLICATE_KEY on employeeId for the ID of a live or a soft-deleted Care Navigator in another case when that is the only failure', async () => {
    const server = await startServer();
    const { riley } = prepared.context;
    const duplicate = { status: 409, code: 'DUPLICATE_KEY', details: { collection: 'careNavigators' } };

    await expectUpdateRejected(server, riley.id, { employeeId: 'e-301' }, ['employeeId'], duplicate);
    await expectUpdateRejected(server, riley.id, { employeeId: ' e-100 ' }, ['employeeId'], duplicate);
  });

  // @spec MDATA-CN-007
  it('answers 422 listing employeeId and name, with the duplicate details block, when the name also fails', async () => {
    const server = await startServer();
    const { riley } = prepared.context;

    await expectUpdateRejected(server, riley.id, { employeeId: 'E-301', name: '' }, ['employeeId', 'name'], {
      details: { collection: 'careNavigators' },
    });
  });

  // @spec MDATA-CN-007
  it("accepts the Care Navigator's own employee ID in another case, since only other records count", async () => {
    const server = await startServer();
    const { riley } = prepared.context;

    expect((await updateOk(server, riley.id, { employeeId: 'e-300' })).employeeId).toBe('e-300');
  });

  // @spec MDATA-CN-008
  it('rejects an update that would leave programCodes empty on programCodes', async () => {
    const server = await startServer();
    const { riley } = prepared.context;

    await expectUpdateRejected(server, riley.id, { programCodes: [] }, ['programCodes']);
  });

  // @spec MDATA-CN-009
  it('rejects programCodes holding the same code twice on programCodes', async () => {
    const server = await startServer();
    const { riley } = prepared.context;

    await expectUpdateRejected(server, riley.id, { programCodes: [HAVEN, HAVEN] }, ['programCodes']);
    await expectUpdateRejected(server, riley.id, { programCodes: [HAVEN, OTHER, OTHER] }, ['programCodes']);
  });

  // @spec MDATA-CN-010, MDATA-ASSIGN-014
  it('rejects a newly added code that names no program, and keeps the stored codes through an update that does not set them', async () => {
    const server = await startServer();
    const { riley, legacy } = prepared.context;

    await expectUpdateRejected(server, riley.id, { programCodes: [HAVEN, 'NOPE'] }, ['programCodes']);

    // HAVEN is already stored on Sam Archive: a rename keeps it, and adding the Inactive OTHER beside it is accepted.
    expect((await updateOk(server, legacy.id, { name: 'Sam Archivist' })).programCodes).toEqual([HAVEN]);
    expect((await updateOk(server, legacy.id, { programCodes: [HAVEN, OTHER] })).programCodes).toEqual([HAVEN, OTHER]);
    expect(server.repo.get('programs', OTHER).status).toBe('inactive');
    await expectUpdateRejected(server, legacy.id, { programCodes: [HAVEN, OTHER, 'NOPE'] }, ['programCodes']);
  });
});

describe('POST /api/care-navigators/:id/actions/activate, delete and restore', () => {
  // @spec MDATA-WRITE-016, MDATA-AUDIT-005
  it('runs deactivate, activate, delete and restore, each at the next version with its own care_navigator audit event', async () => {
    const server = await startServer();
    const { casey } = prepared.context;

    const steps = [
      ['deactivate', {}, 'care_navigator.deactivated', { status: 'inactive', deleted: null }],
      ['activate', { reason: 'Back on the inbound team.' }, 'care_navigator.activated', { status: 'active', deleted: null }],
      ['delete', { reason: DELETE_REASON }, 'care_navigator.deleted', { status: 'active' }],
      ['restore', {}, 'care_navigator.restored', { status: 'active', deleted: null }],
    ];
    let version = stored(server, casey.id).version;
    for (const [name, body, action, expected] of steps) {
      const res = await act(server, casey.id, name, body);
      const envelope = expectActionEnvelope(res, { status: 200, primary: { id: casey.id, version: version + 1 } });
      version += 1;
      expect(envelope.data, name).toMatchObject(expected);
      expect(envelope.meta.auditEventIds, name).toHaveLength(1);
      const event = auditEventById(server, envelope.meta.auditEventIds[0]);
      expect(event, name).toMatchObject({ action, entityType: 'care_navigator', entityId: casey.id, actorUserId: ADMIN.id });
      if (body.reason) expect(event.reason, name).toBe(body.reason);
    }
    expect(stored(server, casey.id).deleted).toBeNull();

    const activated = auditEventsWithAction(server, 'care_navigator.activated').find((e) => e.entityId === casey.id);
    expect(activated.changes).toEqual([{ field: 'status', from: 'inactive', to: 'active' }]);
  });
});

describe('a deactivated Care Navigator and the evaluation workflow', () => {
  let a8;
  let h;

  beforeAll(async () => {
    a8 = await prepareA8Store();
  });

  afterEach(async () => {
    await h?.close();
    h = null;
  });

  async function adminAction(id, name, body = {}) {
    const client = await h.as('admin');
    const current = h.server.repo.get('careNavigators', id);
    return client.action('careNavigators', id, name, { baseVersion: current.version, ...body });
  }

  async function offeredIds() {
    const client = await h.as('qas');
    const res = await client.query('programs', 'draftConfig', { programCode: A8_PROGRAM });
    expect(res.status, res.text).toBe(200);
    return res.body.data.careNavigators.map((cn) => cn.careNavigatorId);
  }

  // @spec MDATA-CN-015
  it('stops offering it for a new evaluation and for correctCareNavigator, while an evaluation that names it continues to closed', async () => {
    h = await startA8Server(a8);
    const { cnA, cnB } = a8;
    const namingB = await h.build('submitted', { careNavigatorId: cnB.id });
    const toCorrect = await h.build('assigned_ops');
    expect(await offeredIds()).toContain(cnB.id);

    h.setClock(A8_LATER_ISO);
    const res = await adminAction(cnB.id, 'deactivate', { reason: 'Moved to the scheduling team.' });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.status).toBe('inactive');

    // No longer offered for new evaluations.
    expect(await offeredIds()).not.toContain(cnB.id);
    expect(await offeredIds()).toContain(cnA.id);
    const qas = await h.as('qas');
    const created = await qas.create('evaluations', { programCode: A8_PROGRAM, content: { careNavigatorId: cnB.id, mrn: h.nextMrn() } });
    expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.careNavigatorId'] });

    // No longer offered for EVAL's Care Navigator correction.
    const before = h.stored(toCorrect);
    const correction = await h.act('qaLead', toCorrect, 'correctCareNavigator', {
      baseVersion: before.version,
      careNavigatorId: cnB.id,
      reason: 'The call was handled by Blake, not Avery.',
    });
    expectErrorEnvelope(correction, { status: 422, code: 'VALIDATION_FAILED', fields: ['careNavigatorId'] });
    expect(h.stored(toCorrect)).toEqual(before);

    // The evaluation that already names it continues through the workflow.
    await h.assignToOperations(namingB);
    await h.submitCoaching(namingB);
    await h.acceptCoaching(namingB);
    const closed = h.stored(namingB);
    expect(closed.status).toBe('closed');
    expect(closed.content.careNavigatorId).toBe(cnB.id);
  });

  // @spec MDATA-CN-015, MDATA-WRITE-016
  it('offers it again for a correction once it is activated', async () => {
    h = await startA8Server(a8);
    const { cnB } = a8;
    const id = await h.build('assigned_ops');
    h.setClock(A8_LATER_ISO);
    expect((await adminAction(cnB.id, 'deactivate')).status).toBe(200);
    expect(await offeredIds()).not.toContain(cnB.id);

    const activated = await adminAction(cnB.id, 'activate');
    expect(activated.status, activated.text).toBe(200);
    expect(activated.body.data.status).toBe('active');
    expect(await offeredIds()).toContain(cnB.id);

    const before = h.stored(id);
    const res = await h.act('qaLead', id, 'correctCareNavigator', {
      baseVersion: before.version,
      careNavigatorId: cnB.id,
      reason: 'The call was handled by Blake, not Avery.',
    });
    expect(res.status, res.text).toBe(200);
    expect(h.stored(id).content.careNavigatorId).toBe(cnB.id);
  });
});
