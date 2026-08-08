// @vitest-environment node
// HTTP tests for the flag library actions (slice 10, sub-slice 10a, area A7):
// POST /api/flags/:id/actions/update, activate, deactivate, delete and
// restore. They cover the update body, the immutable code, the kind, name,
// description and severity rules on update (a Critical Failure is always
// Critical, also when an update changes only the kind), the kind change
// refused while an evaluation selects the flag or a configuration snapshot
// offers it, the related rubric and program references on update, at least
// one program while Active (on update and on activate), Inactive programs
// accepted, the content `revision` (raised by a definition change, kept by a
// program, status or delete change), the flag.* audit event of every action,
// and a deactivated flag no longer offered on never-submitted drafts.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Flag definition: `code` immutable; `kind` `red_flag` or
//     `critical_failure`, changeable only while unreferenced; `name` 1 to 80;
//     `description` 1 to 1,000; `severity` required, `critical`, `high` or
//     `medium`, always `critical` on a Critical Failure; `relatedRubricCode`
//     when newly set names a rubric that exists and is not soft-deleted, kept
//     if that rubric is later deactivated; `programCodes` no duplicates, each
//     an existing program when newly set, at least one while Active; only
//     Active, non-deleted flags are offered on never-submitted drafts;
//   - Configuration Changes and Revisions: flag revision-bearing fields
//     `kind`, `name`, `description`, `severity`, `relatedRubricCode`; not
//     revision-bearing `programCodes`, `status`, `deleted`;
//   - Referential Rules, Flag row: `kind` only while no evaluation (draft
//     content or versions, soft-deleted drafts included) selects it and no
//     snapshot offers it; deactivation stops it being offered on
//     never-submitted drafts; an Inactive program may be assigned through
//     the update action; adding or removing a program is allowed while
//     evaluations exist;
//   - Write Actions and Errors: Update flag `.../actions/update` with any of
//     `kind`, `name`, `description`, `severity`, `relatedRubricCode`,
//     `programCodes`, `reason?`; activate, deactivate, delete, restore with
//     `reason` (required for delete, at least 10 characters); activation
//     requires at least one program; audit codes `flag.updated`,
//     `flag.activated`, `flag.deactivated`, `flag.deleted`, `flag.restored`;
//   - Configuration revision, rules for drafts: EVAL's next save of a
//     never-submitted draft drops flag selections whose codes left the
//     draft configuration;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style,
// Optimistic concurrency (`baseVersion`), Soft delete and restore (in place,
// `version` + 1), Shared Domain Module (strict schemas: an unknown key is a
// failing path).
//
// Two servers are used. Most tests run the in-process server with the real
// IAM, MDATA and SLA components and a signed-in Administrator
// (mdata-store-setup.js) on a store prepared once through the API: the
// Inactive programs HAVEN, OTHER and DORMANT, the rubrics L1, L2 (soft-deleted
// in the committed store file) and L3, the Red Flags RF-04 (high, related to
// L1), RF-05 (medium, related to L3) and RF-06 (critical) and the Critical
// Failure CF-03, every flag offered on HAVEN. The tests that need evaluations
// run the evaluation server (eval-test-server.js: real IAM, MDATA, SLA and
// EVAL, HAVEN offering CF-01, RF-02 and RF-03, OTHER offering RF-09), with the
// QAS authoring and the Administrator acting on the flags.
//
// Test data only: every name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createBody, createDraft, deleteDraft, draftContent, fullContent, postCreate, postUpdate } from '../../helpers/server/eval-scenarios.js';
import { prepareEvalStore, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createFlag,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const DELETE_REASON = 'Merged into the referral flag.';
const UPDATE_REASON = 'Clarified after calibration.';
const RF02_SELECTION = Object.freeze({ evidenceTimestamp: '03:10', comment: 'Referred the caller to the wrong service line.' });

let prepared;
let evalPrepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (first) => {
      await createProgram(first.client, { programCode: 'HAVEN', name: 'Haven' });
      await createProgram(first.client, { programCode: 'OTHER', name: 'Other Program' });
      await createProgram(first.client, { programCode: 'DORMANT', name: 'Dormant Program' });
      const l1 = await createRubric(first.client, { name: 'Greeting and verification' });
      const l2 = await createRubric(first.client, { name: 'Retired rubric' });
      const l3 = await createRubric(first.client, { name: 'Referral accuracy' });
      const rf04 = await createFlag(first.client, {
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed safety screen',
        description: 'The Care Navigator skipped the required safety screening question.',
        severity: 'high',
        relatedRubricCode: 'L1',
        programCodes: ['HAVEN'],
      });
      const rf05 = await createFlag(first.client, {
        code: 'RF-05',
        kind: 'red_flag',
        name: 'Wrong referral',
        description: 'The caller was referred to the wrong service.',
        severity: 'medium',
        relatedRubricCode: 'L3',
        programCodes: ['HAVEN'],
      });
      const rf06 = await createFlag(first.client, {
        code: 'RF-06',
        kind: 'red_flag',
        name: 'Unsafe advice',
        description: 'The Care Navigator gave advice outside the approved script.',
        severity: 'critical',
        programCodes: ['HAVEN'],
      });
      const cf03 = await createFlag(first.client, {
        code: 'CF-03',
        kind: 'critical_failure',
        name: 'Disclosed protected details',
        description: 'Protected details were shared with a caller who was not verified.',
        severity: 'critical',
        programCodes: ['HAVEN'],
      });
      return { l1, l2, l3, rf04, rf05, rf06, cf03 };
    },
    edit: (document, context) => {
      softDeleteStored(document, 'rubrics', context.l2.id);
    },
  });
  expect([prepared.context.l1.code, prepared.context.l2.code, prepared.context.l3.code]).toEqual(['L1', 'L2', 'L3']);
  evalPrepared = await prepareEvalStore();
}, 60000);

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document);
}

function flagIds() {
  const { rf04, rf05, rf06, cf03 } = prepared.context;
  return { rf04: rf04.id, rf05: rf05.id, rf06: rf06.id, cf03: cf03.id };
}

function text(length, char = 'a') {
  return char.repeat(length);
}

/** POST /api/flags/:id/actions/<name> with `baseVersion` from the stored record unless the body carries one. */
function act(server, id, name, body = {}) {
  const stored = server.repo.get('flags', id);
  return server.client.action('flags', id, name, { baseVersion: stored?.version ?? 1, ...body });
}

/** Runs a flag action expected to succeed with 200 and returns its body. */
async function ok(server, id, name, body) {
  return expectActionEnvelope(await act(server, id, name, body), { status: 200, primary: { id } });
}

/** Sends a flag update expected to fail with 422 on exactly the given paths, and checks nothing was written. */
async function expectUpdateRejected(server, id, fields, paths) {
  const revBefore = server.repo.storeRev();
  const storedBefore = structuredClone(server.repo.get('flags', id));
  const res = await act(server, id, 'update', fields);
  const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: paths });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(server.repo.get('flags', id)).toEqual(storedBefore);
  return error;
}

/** The action names of the audit events an action body lists. */
function auditActions(server, body) {
  return body.meta.auditEventIds.map((id) => auditEventById(server, id).action);
}

describe('flag actions: the endpoints and the update body', () => {
  // @spec MDATA-WRITE-014, MDATA-AUDIT-004
  it('serves update, deactivate, activate, delete and restore at /api/flags/:id/actions/<name>, each answering the record with one flag.* event', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();

    const updated = await ok(server, rf04, 'update', {
      kind: 'red_flag',
      name: 'Missed safety screening',
      description: 'The safety screening question was never asked.',
      severity: 'medium',
      relatedRubricCode: 'L3',
      programCodes: ['HAVEN', 'OTHER'],
      reason: UPDATE_REASON,
    });
    expect(updated.data).toMatchObject({
      id: rf04,
      version: 2,
      code: 'RF-04',
      kind: 'red_flag',
      name: 'Missed safety screening',
      description: 'The safety screening question was never asked.',
      severity: 'medium',
      relatedRubricCode: 'L3',
      programCodes: ['HAVEN', 'OTHER'],
      status: 'active',
      deleted: null,
      updatedByUserId: ADMIN.id,
    });
    expect(updated.effects.changed).toContainEqual({ collection: 'flags', id: rf04, version: 2 });
    expect(auditActions(server, updated)).toEqual(['flag.updated']);
    expect(auditEventById(server, updated.meta.auditEventIds[0])).toMatchObject({
      entityType: 'flag',
      entityId: rf04,
      actorUserId: ADMIN.id,
      source: 'user',
    });

    // A partial update replaces only the fields it sends.
    const partial = await ok(server, rf04, 'update', { name: 'Missed safety screen' });
    expect(partial.data).toMatchObject({ version: 3, name: 'Missed safety screen', severity: 'medium', programCodes: ['HAVEN', 'OTHER'] });

    const deactivated = await ok(server, rf04, 'deactivate', {});
    expect(deactivated.data).toMatchObject({ version: 4, status: 'inactive' });
    expect(auditActions(server, deactivated)).toEqual(['flag.deactivated']);

    const activated = await ok(server, rf04, 'activate', {});
    expect(activated.data).toMatchObject({ version: 5, status: 'active' });
    expect(auditActions(server, activated)).toEqual(['flag.activated']);

    const deleted = await ok(server, rf04, 'delete', { reason: DELETE_REASON });
    expect(deleted.data).toMatchObject({ version: 6, deleted: { byUserId: ADMIN.id, reason: DELETE_REASON } });
    expect(auditActions(server, deleted)).toEqual(['flag.deleted']);
    expect(server.repo.list('flags', { includeDeleted: true }).find((f) => f.id === rf04).deleted).toMatchObject({ reason: DELETE_REASON });

    const restored = await ok(server, rf04, 'restore', {});
    expect(restored.data).toMatchObject({ version: 7, deleted: null, code: 'RF-04', name: 'Missed safety screen' });
    expect(auditActions(server, restored)).toEqual(['flag.restored']);
    for (const body of [updated, partial, deactivated, activated, deleted, restored]) {
      expect(auditEventById(server, body.meta.auditEventIds[0]).entityId).toBe(rf04);
    }
  });

  // @spec MDATA-WRITE-014
  it('rejects an update body carrying status, id or an unknown key on each such path, and changes nothing', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { status: 'inactive' }, ['status']);
    await expectUpdateRejected(server, rf04, { id: 'FLG-01JA4M2Q7X9K3T5V8B0C6D1E2F' }, ['id']);
    await expectUpdateRejected(server, rf04, { name: 'Missed screen', evidenceOptional: true }, ['evidenceOptional']);
  });
});

describe('flag update: code and kind', () => {
  // @spec MDATA-FLAG-005
  it('rejects an update carrying code, in any case, on code and keeps the stored code through every later action', async () => {
    const server = await startServer();
    const { rf06 } = flagIds();
    await expectUpdateRejected(server, rf06, { code: 'RF-60' }, ['code']);
    await expectUpdateRejected(server, rf06, { code: 'rf-06', name: 'Unsafe advice given' }, ['code']);

    await ok(server, rf06, 'update', { kind: 'critical_failure', name: 'Unsafe advice given', programCodes: ['HAVEN', 'OTHER'] });
    await ok(server, rf06, 'deactivate', {});
    await ok(server, rf06, 'delete', { reason: DELETE_REASON });
    await ok(server, rf06, 'restore', {});
    expect(server.repo.get('flags', rf06)).toMatchObject({ code: 'RF-06', kind: 'critical_failure', version: 5 });
  });

  // @spec MDATA-FLAG-006
  it('rejects kind other, a display label and null on kind', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { kind: 'other' }, ['kind']);
    await expectUpdateRejected(server, rf04, { kind: 'Red Flag' }, ['kind']);
    await expectUpdateRejected(server, rf04, { kind: null }, ['kind']);
  });
});

describe('flag update: name, description and severity', () => {
  // @spec MDATA-FLAG-008
  it('rejects a name of 0 or 81 characters on name and accepts 80', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { name: '' }, ['name']);
    await expectUpdateRejected(server, rf04, { name: text(81, 'N') }, ['name']);
    expect((await ok(server, rf04, 'update', { name: text(80, 'N') })).data.name).toBe(text(80, 'N'));
  });

  // @spec MDATA-FLAG-009
  it('rejects an empty, blank or 1,001-character description on description and accepts 1,000', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { description: '' }, ['description']);
    await expectUpdateRejected(server, rf04, { description: '  \n ' }, ['description']);
    await expectUpdateRejected(server, rf04, { description: text(1001) }, ['description']);
    expect((await ok(server, rf04, 'update', { description: text(1000) })).data.description).toBe(text(1000));
  });

  // @spec MDATA-FLAG-010
  it('rejects severity null, low and a display label on severity', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { severity: null }, ['severity']);
    await expectUpdateRejected(server, rf04, { severity: 'low' }, ['severity']);
    await expectUpdateRejected(server, rf04, { severity: 'High' }, ['severity']);
    expect(server.repo.get('flags', rf04).severity).toBe('high');
  });

  // @spec MDATA-FLAG-011
  it('rejects a Critical Failure severity of high or medium, and a kind change to critical_failure that keeps severity high, on severity', async () => {
    const server = await startServer();
    const { cf03, rf04 } = flagIds();
    await expectUpdateRejected(server, cf03, { severity: 'high' }, ['severity']);
    await expectUpdateRejected(server, cf03, { severity: 'medium' }, ['severity']);

    // The stored severity high would result in a Critical Failure that is not Critical.
    await expectUpdateRejected(server, rf04, { kind: 'critical_failure' }, ['severity']);
    await expectUpdateRejected(server, rf04, { kind: 'critical_failure', severity: 'medium' }, ['severity']);

    const res = await ok(server, rf04, 'update', { kind: 'critical_failure', severity: 'critical' });
    expect(res.data).toMatchObject({ kind: 'critical_failure', severity: 'critical' });
  });

  // @spec MDATA-FLAG-012
  it('accepts a Red Flag update to severity critical, medium and high and stores each', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    for (const severity of ['critical', 'medium', 'high']) {
      const res = await ok(server, rf04, 'update', { severity });
      expect(res.data).toMatchObject({ kind: 'red_flag', severity });
      expect(server.repo.get('flags', rf04).severity).toBe(severity);
    }
  });
});

describe('flag update: references', () => {
  // @spec MDATA-FLAG-013
  it('rejects a related rubric code naming no rubric or only the soft-deleted L2 on relatedRubricCode and accepts L3', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { relatedRubricCode: 'L99' }, ['relatedRubricCode']);
    await expectUpdateRejected(server, rf04, { relatedRubricCode: 'L2' }, ['relatedRubricCode']);

    expect((await ok(server, rf04, 'update', { relatedRubricCode: 'L3' })).data.relatedRubricCode).toBe('L3');
    expect(server.repo.get('flags', rf04).relatedRubricCode).toBe('L3');
  });

  // @spec MDATA-FLAG-014
  it('keeps RF-05 relatedRubricCode L3 when the rubric L3 is deactivated, and keeps it through a later update of the flag', async () => {
    const server = await startServer();
    const { rf05 } = flagIds();
    const l3 = server.repo.list('rubrics', {}).find((r) => r.code === 'L3');
    const flagBefore = structuredClone(server.repo.get('flags', rf05));

    const res = await server.client.action('rubrics', l3.id, 'deactivate', { baseVersion: l3.version });
    expectActionEnvelope(res, { status: 200, primary: { id: l3.id } });
    expect(server.repo.get('rubrics', l3.id).status).toBe('inactive');
    expect(server.repo.get('flags', rf05)).toEqual(flagBefore);

    // The kept reference is historical, not newly set, so it is not rechecked.
    const updated = await ok(server, rf05, 'update', { name: 'Wrong referral destination' });
    expect(updated.data).toMatchObject({ relatedRubricCode: 'L3', name: 'Wrong referral destination' });
  });

  // @spec MDATA-FLAG-015
  it('rejects programCodes holding the same code twice on programCodes', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { programCodes: ['HAVEN', 'HAVEN'] }, ['programCodes']);
    await expectUpdateRejected(server, rf04, { programCodes: ['HAVEN', 'OTHER', 'OTHER'] }, ['programCodes']);
  });

  // @spec MDATA-FLAG-016
  it('rejects an update adding a code that names no program on programCodes and accepts adding OTHER', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { programCodes: ['HAVEN', 'NOPE'] }, ['programCodes']);
    await expectUpdateRejected(server, rf04, { programCodes: ['HAVEN', 'other'] }, ['programCodes']);
    expect((await ok(server, rf04, 'update', { programCodes: ['HAVEN', 'OTHER'] })).data.programCodes).toEqual(['HAVEN', 'OTHER']);
  });

  // @spec MDATA-ASSIGN-014
  it('accepts an update adding the Inactive program DORMANT, which stays Inactive', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');

    const res = await ok(server, rf04, 'update', { programCodes: ['HAVEN', 'DORMANT'] });
    expect(res.data).toMatchObject({ programCodes: ['HAVEN', 'DORMANT'], status: 'active' });
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');

    // An Inactive program may also be the only one.
    expect((await ok(server, rf04, 'update', { programCodes: ['DORMANT'] })).data.programCodes).toEqual(['DORMANT']);
  });
});

describe('at least one program while Active', () => {
  // @spec MDATA-FLAG-018
  it('rejects emptying the programCodes of an Active flag on programCodes and accepts it once the flag is Inactive', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await expectUpdateRejected(server, rf04, { programCodes: [] }, ['programCodes']);

    await ok(server, rf04, 'deactivate', {});
    const res = await ok(server, rf04, 'update', { programCodes: [] });
    expect(res.data).toMatchObject({ programCodes: [], status: 'inactive' });
  });

  // @spec MDATA-FLAG-019
  it('rejects activating a flag with no programs on programCodes, then activates it once a program is assigned', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    await ok(server, rf04, 'deactivate', {});
    await ok(server, rf04, 'update', { programCodes: [] });
    const before = structuredClone(server.repo.get('flags', rf04));
    const revBefore = server.repo.storeRev();

    const res = await act(server, rf04, 'activate', {});
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCodes'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('flags', rf04)).toEqual(before);

    await ok(server, rf04, 'update', { programCodes: ['OTHER'] });
    expect((await ok(server, rf04, 'activate', {})).data).toMatchObject({ status: 'active', programCodes: ['OTHER'] });
  });
});

describe('flag revision', () => {
  // @spec MDATA-REV-005
  it('raises revision by 1 for each change of kind, name, description, severity and relatedRubricCode', async () => {
    const server = await startServer();
    const { rf04, rf06 } = flagIds();
    const changes = [
      [rf06, { kind: 'critical_failure' }],
      [rf04, { name: 'Missed safety screening' }],
      [rf04, { description: 'The safety screening question was never asked.' }],
      [rf04, { severity: 'medium' }],
      [rf04, { relatedRubricCode: 'L3' }],
      [rf04, { relatedRubricCode: null }],
    ];
    for (const [id, fields] of changes) {
      const before = server.repo.get('flags', id);
      const res = await ok(server, id, 'update', fields);
      expect(res.data.revision, JSON.stringify(fields)).toBe(before.revision + 1);
      expect(server.repo.get('flags', id).revision).toBe(before.revision + 1);
    }
    expect(server.repo.get('flags', rf04).revision).toBe(6);
    expect(server.repo.get('flags', rf06).revision).toBe(2);
  });

  // @spec MDATA-REV-006
  it('keeps revision when only programCodes, status or deleted changes, while version rises each time', async () => {
    const server = await startServer();
    const { rf04 } = flagIds();
    const start = server.repo.get('flags', rf04);
    expect(start.revision).toBe(1);

    const steps = [
      ['update', { programCodes: ['HAVEN', 'OTHER'] }],
      ['deactivate', {}],
      ['activate', {}],
      ['delete', { reason: DELETE_REASON }],
      ['restore', {}],
    ];
    let version = start.version;
    for (const [name, body] of steps) {
      const res = await ok(server, rf04, name, body);
      version += 1;
      expect(res.data.version, name).toBe(version);
      expect(res.data.revision, name).toBe(1);
    }
    expect(server.repo.get('flags', rf04)).toMatchObject({ revision: 1, version, programCodes: ['HAVEN', 'OTHER'], status: 'active', deleted: null });
  });
});

describe('flags and evaluations', () => {
  async function startWithEvaluations() {
    const server = await startEvalServer({ document: evalPrepared.document });
    const admin = await server.as('admin');
    return { server, admin, fixture: evalPrepared.fixture };
  }

  function flagId(fixture, code) {
    return fixture.flags[code].id;
  }

  async function adminUpdate(server, admin, id, fields) {
    const stored = server.repo.get('flags', id);
    return admin.action('flags', id, 'update', { baseVersion: stored.version, ...fields });
  }

  async function expectKindRefused(server, admin, id, fields) {
    const before = structuredClone(server.repo.get('flags', id));
    const revBefore = server.repo.storeRev();
    const res = await adminUpdate(server, admin, id, fields);
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['kind'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('flags', id)).toEqual(before);
  }

  // @spec MDATA-FLAG-007
  it('refuses a kind change of RF-02 while a draft selects it, and of RF-03 while only a soft-deleted draft selects it', async () => {
    const { server, admin, fixture } = await startWithEvaluations();
    await createDraft(server.client, draftContent(fixture, { flags: { 'RF-02': { ...RF02_SELECTION } } }));
    const second = await createDraft(
      server.client,
      draftContent(fixture, { flags: { 'RF-03': { evidenceTimestamp: '05:00', comment: 'The promised callback was not scheduled.' } } }),
    );
    await deleteDraft(server.client, second.id, second.version);
    expect(server.evaluation(second.id).deleted).not.toBeNull();

    await expectKindRefused(server, admin, flagId(fixture, 'RF-02'), { kind: 'critical_failure', severity: 'critical' });
    await expectKindRefused(server, admin, flagId(fixture, 'RF-03'), { kind: 'critical_failure', severity: 'critical' });

    // Text and severity stay free on a referenced flag.
    const res = await adminUpdate(server, admin, flagId(fixture, 'RF-02'), { name: 'Wrong referral destination', severity: 'medium' });
    expect(expectActionEnvelope(res, { status: 200 }).data).toMatchObject({ kind: 'red_flag', severity: 'medium' });
  });

  // @spec MDATA-FLAG-007
  it('refuses a kind change of RF-03 while a submitted evaluation snapshot offers it without selecting it', async () => {
    const { server, admin, fixture } = await startWithEvaluations();
    const { configRevision } = await server.draftConfig('HAVEN');
    const created = await postCreate(server.client, createBody(fullContent(fixture), { submit: true, configRevision }));
    const id = expectActionEnvelope(created, { status: 201 }).data.id;
    const record = server.evaluation(id);
    expect(record.configSnapshot.offeredFlags.map((f) => f.code)).toContain('RF-03');
    expect(Object.keys(record.content.flags ?? {})).toEqual([]);

    await expectKindRefused(server, admin, flagId(fixture, 'RF-03'), { kind: 'critical_failure', severity: 'critical' });
    await expectKindRefused(server, admin, flagId(fixture, 'CF-01'), { kind: 'red_flag' });
  });

  // @spec MDATA-FLAG-007
  it('accepts a kind change of RF-03 while a never-submitted draft only has it in its drift basis, and of RF-09 that nothing references', async () => {
    const { server, admin, fixture } = await startWithEvaluations();
    const draft = await createDraft(server.client, draftContent(fixture));
    expect(server.evaluation(draft.id).draftConfigBasis.offeredFlags.map((f) => f.code)).toContain('RF-03');

    for (const code of ['RF-03', 'RF-09']) {
      const res = await adminUpdate(server, admin, flagId(fixture, code), { kind: 'critical_failure', severity: 'critical' });
      expect(expectActionEnvelope(res, { status: 200 }).data, code).toMatchObject({ code, kind: 'critical_failure', severity: 'critical' });
    }
  });

  // @spec MDATA-FLAG-022
  it('stops offering a deactivated flag on never-submitted drafts in every program it names', async () => {
    const { server, admin, fixture } = await startWithEvaluations();
    const rf02 = flagId(fixture, 'RF-02');
    expectActionEnvelope(await adminUpdate(server, admin, rf02, { programCodes: ['HAVEN', 'OTHER'] }), { status: 200 });
    const draft = await createDraft(server.client, draftContent(fixture, { flags: { 'RF-02': { ...RF02_SELECTION } } }));
    for (const programCode of ['HAVEN', 'OTHER']) {
      expect((await server.draftConfig(programCode)).offeredFlags.map((f) => f.code), programCode).toContain('RF-02');
    }

    const stored = server.repo.get('flags', rf02);
    expectActionEnvelope(await admin.action('flags', rf02, 'deactivate', { baseVersion: stored.version }), { status: 200 });

    for (const programCode of ['HAVEN', 'OTHER']) {
      expect((await server.draftConfig(programCode)).offeredFlags.map((f) => f.code), programCode).not.toContain('RF-02');
    }
    const query = await server.client.query('programs', 'draftConfig', { programCode: 'HAVEN' });
    expect(query.status).toBe(200);
    expect(query.body.data.offeredFlags.map((f) => f.code)).toEqual(['CF-01', 'RF-03']);

    // The QAS's next save of the never-submitted draft drops the selection.
    const before = server.evaluation(draft.id);
    expect(Object.keys(before.content.flags)).toEqual(['RF-02']);
    expectActionEnvelope(await postUpdate(server.client, draft.id, before.version, {}), { status: 200 });
    expect(Object.keys(server.evaluation(draft.id).content.flags)).toEqual([]);
  });
});
