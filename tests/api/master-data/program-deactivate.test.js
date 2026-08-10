// @vitest-environment node
//
// API tests for program deactivation with open work (sub-slice 10a, area
// A5): the deactivation preview query, the `confirmOpenWork` guard of the
// deactivate action recomputed inside its transaction, the deactivate body,
// what deactivation leaves unchanged (Care Navigator, flag and user program
// assignments), the master-data actions an Inactive program still accepts
// without the completeness check, and the evaluation rules of an Inactive
// program after a real deactivation (no new evaluation; in-flight work
// completes on its snapshot).
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Deactivation with open work: the preview
//     `POST /api/programs/queries/deactivationPreview` `{ programCode }`
//     answers `{ programCode, openWork }`, `openWork` being EVAL's
//     `programOpenWork(tx, programCode)`: one `{ stage, count,
//     evaluationIds }` entry per stage that has any, drafts first, then the
//     in-flight stages in EVAL's workflow order, empty when nothing is open;
//     the deactivate request needs `confirmOpenWork: true` when that list,
//     recomputed inside the deactivate transaction, is not empty, otherwise
//     `409 OPEN_WORK_CONFIRMATION_REQUIRED` with `details.openWork` in the
//     preview's shape and nothing changed;
//   - Program lifecycle table: an Inactive program keeps its assignments and
//     stays assignable; its encounter types change under field rules only;
//   - Reads and Visibility, Permission declarations: the preview is
//     Administrator only, any other actor `403 FORBIDDEN` with
//     `details.action` `programs.deactivationPreview`;
//   - Write Actions and Errors: `.../actions/deactivate` with `reason?` and
//     `confirmOpenWork?`; `setProgramAssignment` body `{ programCode, kind,
//     items: [{ flagId, baseVersion, assigned }] }`; audit code
//     `program.deactivated` with `changes` and the `reason`;
// and docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Programs Deactivated with Open Work: the open-work list, explicit
// confirmation, no new evaluations, in-flight work completes).
//
// In-flight stages, in EVAL's workflow order, are the status keys
// submitted, returned, assigned_ops, coaching_delivered (the order
// tests/server/eval/program-open-work.test.js already fixes for
// programOpenWork). The order of `evaluationIds` inside an entry is not fixed
// by the designs, so the preview is compared as sets against the expected
// evaluations, and exactly against programOpenWork run in a transaction on
// the same state.
//
// The setProgramAssignment item key is `flagId`, as the master-data design
// states (the slice-10 plan note for A7 writes `flagCode`; the design wins).
//
// The server is the pipeline server (eval-pipeline-server.js over
// eval-test-server.js prepareEvalStore and startEvalServer's assembly):
// real IAM, MDATA, SLA and EVAL, the stub RECUR and NOTIF siblings, the
// EVAL_MASTER programs HAVEN (three encounter types) and OTHER, and every
// pipeline account signed in at start. Evaluations are built through the
// real actions with driveTo.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { programOpenWork } from '../../../server/services/evaluations.js';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  driveTo,
  havenContent,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  PIPELINE_SYSTEM_TX,
  preparePipelineStore,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';

const ACC = PIPELINE_ACCOUNTS;
const DEACTIVATION_REASON = 'The pilot contract for this program ended.';

let prepared;
let server;

beforeAll(async () => {
  prepared = await preparePipelineStore();
}, 120000);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

async function start() {
  server = await startPipelineServer({ document: prepared.document });
  return server;
}

function storedProgram(h, programCode) {
  return h.repo.get('programs', programCode);
}

/** POST /api/programs/queries/deactivationPreview as an account. */
async function preview(h, programCode, key = 'admin') {
  return (await h.as(key)).query('programs', 'deactivationPreview', { programCode });
}

/** A program action as the Administrator, with `baseVersion` from the stored program unless the inputs carry one. */
async function programAction(h, programCode, name, inputs = {}) {
  const body = { baseVersion: storedProgram(h, programCode).version, ...inputs };
  return (await h.as('admin')).action('programs', programCode, name, body);
}

/** The open work EVAL's programOpenWork returns on the committed store (read-only transaction). */
async function openWorkInTx(h, programCode) {
  const { value } = await h.repo.transact(async (tx) => programOpenWork(tx, programCode), PIPELINE_SYSTEM_TX);
  return value;
}

/** The openWork list with each entry's evaluationIds sorted. */
function sortedIds(openWork) {
  return openWork.map((entry) => ({ ...entry, evaluationIds: [...entry.evaluationIds].sort() }));
}

function auditOf(h, action, entityId) {
  return h.auditEvents().filter((e) => e.action === action && e.entityId === entityId);
}

describe('POST /api/programs/queries/deactivationPreview', () => {
  // @spec MDATA-PLIFE-017
  it("lists HAVEN's open work by stage, drafts first, leaving out deleted drafts and closed evaluations, and writes nothing", async () => {
    const h = await start();
    const f = prepared.fixture;
    const draftA = (await driveTo(h, f, 'draft')).id;
    const draftB = (await driveTo(h, f, 'draft')).id;
    const deletedDraft = (await driveTo(h, f, 'draft')).id;
    h.advance(MINUTE_MS);
    expectActionEnvelope(await h.act('qas', deletedDraft, 'deleteDraft', {}), { status: 200, primary: { id: deletedDraft } });
    const submittedA = (await driveTo(h, f, 'submitted')).id;
    const submittedB = (await driveTo(h, f, 'submitted')).id;
    const returned = (await driveTo(h, f, 'returned')).id;
    const assigned = (await driveTo(h, f, 'assigned_ops')).id;
    const delivered = (await driveTo(h, f, 'coaching_delivered')).id;
    await driveTo(h, f, 'closed_not_escalated');
    await driveTo(h, f, 'closed_coaching_accepted');
    // Open work in OTHER stays out of HAVEN's list.
    await driveTo(h, f, 'draft', { authorKey: 'outsider', programCode: 'OTHER' });

    const storeRev = h.storeRev();
    const res = await preview(h, 'HAVEN');

    const body = expectReadEnvelope(res, { list: false });
    expect(Object.keys(body.data).sort()).toEqual(['openWork', 'programCode']);
    expect(body.data.programCode).toBe('HAVEN');
    expect(sortedIds(body.data.openWork)).toEqual(
      sortedIds([
        { stage: 'draft', count: 2, evaluationIds: [draftA, draftB] },
        { stage: 'submitted', count: 2, evaluationIds: [submittedA, submittedB] },
        { stage: 'returned', count: 1, evaluationIds: [returned] },
        { stage: 'assigned_ops', count: 1, evaluationIds: [assigned] },
        { stage: 'coaching_delivered', count: 1, evaluationIds: [delivered] },
      ]),
    );
    // It is EVAL's programOpenWork on the same state, entry for entry.
    expect(body.data.openWork).toEqual(await openWorkInTx(h, 'HAVEN'));
    expect(h.storeRev()).toBe(storeRev);
  }, 90000);

  // @spec MDATA-PLIFE-017
  it('answers an empty openWork for a program whose evaluations are all closed or soft-deleted drafts', async () => {
    const h = await start();
    const f = prepared.fixture;
    await driveTo(h, f, 'closed_not_escalated');
    await driveTo(h, f, 'closed_coaching_accepted');
    const deletedDraft = (await driveTo(h, f, 'draft')).id;
    h.advance(MINUTE_MS);
    expectActionEnvelope(await h.act('qas', deletedDraft, 'deleteDraft', {}), { status: 200, primary: { id: deletedDraft } });

    const res = await preview(h, 'HAVEN');

    const body = expectReadEnvelope(res, { list: false });
    expect(body.data).toEqual({ programCode: 'HAVEN', openWork: [] });
    expect(expectReadEnvelope(await preview(h, 'OTHER'), { list: false }).data).toEqual({ programCode: 'OTHER', openWork: [] });
  }, 60000);

  // @spec MDATA-READ-031, MDATA-WRITE-022
  it('answers 403 FORBIDDEN naming programs.deactivationPreview to every role other than the Administrator, in scope or not', async () => {
    const h = await start();
    await driveTo(h, prepared.fixture, 'draft');
    const storeRev = h.storeRev();

    for (const key of ['qas', 'qas2', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'multi', 'outsider']) {
      for (const programCode of ['HAVEN', 'OTHER']) {
        const res = await preview(h, programCode, key);
        const error = expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'programs.deactivationPreview' } });
        expect(error.details.openWork, `${key} on ${programCode} must not see the open work`).toBeUndefined();
      }
    }
    expect(h.storeRev()).toBe(storeRev);
  }, 60000);
});

describe('POST /api/programs/:programCode/actions/deactivate: the open-work confirmation', () => {
  // @spec MDATA-PLIFE-018, EVAL-IFACE-013
  it.each([
    ['without confirmOpenWork', { reason: DEACTIVATION_REASON }],
    ['with confirmOpenWork false', { reason: DEACTIVATION_REASON, confirmOpenWork: false }],
  ])('refuses HAVEN with a draft and a submitted evaluation %s: 409 with the open work, nothing changed', async (_label, inputs) => {
    const h = await start();
    const draft = (await driveTo(h, prepared.fixture, 'draft')).id;
    const submitted = (await driveTo(h, prepared.fixture, 'submitted')).id;
    const previewed = expectReadEnvelope(await preview(h, 'HAVEN'), { list: false }).data;
    expect(sortedIds(previewed.openWork)).toEqual([
      { stage: 'draft', count: 1, evaluationIds: [draft] },
      { stage: 'submitted', count: 1, evaluationIds: [submitted] },
    ]);
    const before = structuredClone(storedProgram(h, 'HAVEN'));
    const evaluations = structuredClone(h.repo.list('evaluations', { includeDeleted: true }));
    const storeRev = h.storeRev();
    const auditCount = h.auditEvents().length;

    h.advance(MINUTE_MS);
    const res = await programAction(h, 'HAVEN', 'deactivate', inputs);

    const error = expectErrorEnvelope(res, { status: 409, code: 'OPEN_WORK_CONFIRMATION_REQUIRED' });
    expect(error.details.openWork).toEqual(previewed.openWork);
    expect(storedProgram(h, 'HAVEN')).toEqual(before);
    expect(storedProgram(h, 'HAVEN').status).toBe('active');
    expect(h.repo.list('evaluations', { includeDeleted: true })).toEqual(evaluations);
    expect(h.storeRev()).toBe(storeRev);
    expect(h.auditEvents()).toHaveLength(auditCount);
  }, 60000);

  // The preview is advisory: the guard recomputes open work at commit.
  // @spec MDATA-PLIFE-018, EVAL-IFACE-013
  it('recomputes the open work inside the transaction: a draft created after an empty preview blocks the unconfirmed deactivate', async () => {
    const h = await start();
    expect(expectReadEnvelope(await preview(h, 'OTHER'), { list: false }).data).toEqual({ programCode: 'OTHER', openWork: [] });

    const lateDraft = (await driveTo(h, prepared.fixture, 'draft', { authorKey: 'outsider', programCode: 'OTHER' })).id;
    const before = structuredClone(storedProgram(h, 'OTHER'));
    const storeRev = h.storeRev();

    h.advance(MINUTE_MS);
    const res = await programAction(h, 'OTHER', 'deactivate', {});

    const error = expectErrorEnvelope(res, { status: 409, code: 'OPEN_WORK_CONFIRMATION_REQUIRED' });
    expect(error.details.openWork).toEqual([{ stage: 'draft', count: 1, evaluationIds: [lateDraft] }]);
    expect(storedProgram(h, 'OTHER')).toEqual(before);
    expect(h.storeRev()).toBe(storeRev);
  }, 60000);
});

describe('POST /api/programs/:programCode/actions/deactivate: success', () => {
  // @spec MDATA-PLIFE-011, MDATA-WRITE-018, MDATA-AUDIT-001, MDATA-REV-002
  it('deactivates OTHER, which has no open work, with only baseVersion in the body', async () => {
    const h = await start();
    const before = structuredClone(storedProgram(h, 'OTHER'));
    expect(before.status).toBe('active');

    h.advance(MINUTE_MS);
    const res = await programAction(h, 'OTHER', 'deactivate', {});

    const body = expectActionEnvelope(res, {
      status: 200,
      primary: { id: 'OTHER', version: before.version + 1 },
      created: [],
      changed: [{ collection: 'programs', id: 'OTHER', version: before.version + 1 }],
    });
    expect(body.data).toMatchObject({ id: 'OTHER', status: 'inactive', version: before.version + 1, revision: before.revision });
    expect(storedProgram(h, 'OTHER')).toMatchObject({ status: 'inactive', updatedAtIso: h.clock.nowIso(), updatedByUserId: ACC.admin.id });
    const events = auditOf(h, 'program.deactivated', 'OTHER');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'program', programCode: 'OTHER', actorUserId: ACC.admin.id });
    expect(events[0].changes).toEqual([{ field: 'status', from: 'active', to: 'inactive' }]);
  }, 60000);

  // @spec MDATA-PLIFE-011, MDATA-WRITE-018
  it('accepts confirmOpenWork true on a program with no open work, with a reason', async () => {
    const h = await start();
    const before = structuredClone(storedProgram(h, 'OTHER'));

    h.advance(MINUTE_MS);
    const res = await programAction(h, 'OTHER', 'deactivate', { reason: DEACTIVATION_REASON, confirmOpenWork: true });

    expectActionEnvelope(res, { status: 200, primary: { id: 'OTHER', version: before.version + 1 } });
    expect(storedProgram(h, 'OTHER').status).toBe('inactive');
    expect(auditOf(h, 'program.deactivated', 'OTHER')).toEqual([expect.objectContaining({ reason: DEACTIVATION_REASON })]);
  }, 60000);

  // @spec MDATA-PLIFE-011, MDATA-PLIFE-018, EVAL-IFACE-013
  it('deactivates HAVEN with open work when the request carries confirmOpenWork true, recording the reason', async () => {
    const h = await start();
    const draft = (await driveTo(h, prepared.fixture, 'draft')).id;
    const submitted = (await driveTo(h, prepared.fixture, 'submitted')).id;
    const before = structuredClone(storedProgram(h, 'HAVEN'));

    h.advance(MINUTE_MS);
    const res = await programAction(h, 'HAVEN', 'deactivate', { reason: DEACTIVATION_REASON, confirmOpenWork: true });

    const body = expectActionEnvelope(res, {
      status: 200,
      primary: { id: 'HAVEN', version: before.version + 1 },
      created: [],
      changed: [{ collection: 'programs', id: 'HAVEN', version: before.version + 1 }],
    });
    expect(body.data).toMatchObject({ status: 'inactive', revision: before.revision });
    const events = auditOf(h, 'program.deactivated', 'HAVEN');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: DEACTIVATION_REASON, actorUserId: ACC.admin.id });
    expect(events[0].id).toBe(body.meta.auditEventIds[0]);
    // The open work is still open, and the preview still lists it.
    expect(h.evaluation(draft).status).toBe('draft');
    expect(h.evaluation(submitted).status).toBe('submitted');
    expect(sortedIds(expectReadEnvelope(await preview(h, 'HAVEN'), { list: false }).data.openWork)).toEqual([
      { stage: 'draft', count: 1, evaluationIds: [draft] },
      { stage: 'submitted', count: 1, evaluationIds: [submitted] },
    ]);
  }, 60000);
});

describe('POST /api/programs/:programCode/actions/deactivate: the body', () => {
  // OTHER has no open work, so the field rules decide the answer.
  // @spec MDATA-WRITE-018
  it.each([
    ['a non-boolean confirmOpenWork', { confirmOpenWork: 'yes' }, 'confirmOpenWork'],
    ['a key the body does not define', { force: true }, 'force'],
  ])('refuses %s with 422 VALIDATION_FAILED at that path, changing nothing', async (_label, inputs, path) => {
    const h = await start();
    const before = structuredClone(storedProgram(h, 'OTHER'));
    const storeRev = h.storeRev();

    const res = await programAction(h, 'OTHER', 'deactivate', inputs);

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [path] });
    expect(storedProgram(h, 'OTHER')).toEqual(before);
    expect(h.storeRev()).toBe(storeRev);
  }, 60000);
});

describe('what a deactivated program keeps and still accepts', () => {
  // @spec MDATA-PLIFE-013
  it('leaves every Care Navigator, flag and user program assignment to HAVEN unchanged', async () => {
    const h = await start();
    await driveTo(h, prepared.fixture, 'draft');
    const careNavigators = structuredClone(h.repo.list('careNavigators', { includeDeleted: true }));
    const flags = structuredClone(h.repo.list('flags', { includeDeleted: true }));
    const users = structuredClone(h.repo.list('users', {}));
    expect(careNavigators.filter((cn) => cn.programCodes.includes('HAVEN')).length).toBeGreaterThan(0);
    expect(flags.filter((flag) => flag.programCodes.includes('HAVEN')).length).toBeGreaterThan(0);
    expect(users.filter((user) => (user.programCodes ?? []).includes('HAVEN')).length).toBeGreaterThan(0);

    h.advance(MINUTE_MS);
    const res = await programAction(h, 'HAVEN', 'deactivate', { reason: DEACTIVATION_REASON, confirmOpenWork: true });

    expectActionEnvelope(res, { status: 200, primary: { id: 'HAVEN' }, created: [], changed: [{ collection: 'programs', id: 'HAVEN' }] });
    expect(h.repo.list('careNavigators', { includeDeleted: true })).toEqual(careNavigators);
    expect(h.repo.list('flags', { includeDeleted: true })).toEqual(flags);
    expect(h.repo.list('users', {})).toEqual(users);
  }, 60000);

  // @spec MDATA-PLIFE-014
  it('accepts the encounter type actions and setProgramAssignment on Inactive HAVEN without the completeness check', async () => {
    const h = await start();
    const f = prepared.fixture;
    expectActionEnvelope(await programAction(h, 'HAVEN', 'deactivate', { reason: DEACTIVATION_REASON }), { status: 200, primary: { id: 'HAVEN' } });
    expect(storedProgram(h, 'HAVEN').status).toBe('inactive');

    // Contrast: on Active OTHER, deactivating its only Active encounter type is refused.
    const otherBefore = structuredClone(storedProgram(h, 'OTHER'));
    const otherOnly = otherBefore.encounterTypes.find((e) => e.status === 'active');
    const refused = await programAction(h, 'OTHER', 'updateEncounterType', { encounterTypeId: otherOnly.id, status: 'inactive' });
    expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
    expect(storedProgram(h, 'OTHER')).toEqual(otherBefore);

    h.advance(MINUTE_MS);
    const added = await programAction(h, 'HAVEN', 'addEncounterType', { label: 'Callback request' });
    expectActionEnvelope(added, { status: 200, primary: { id: 'HAVEN' } });
    const callback = storedProgram(h, 'HAVEN').encounterTypes.find((e) => e.label === 'Callback request');
    expect(callback).toMatchObject({ status: 'active' });

    // Every encounter type goes Inactive: an Inactive program may hold none Active.
    for (const entry of structuredClone(storedProgram(h, 'HAVEN').encounterTypes)) {
      h.advance(MINUTE_MS);
      const res = await programAction(h, 'HAVEN', 'updateEncounterType', { encounterTypeId: entry.id, status: 'inactive' });
      expectActionEnvelope(res, { status: 200, primary: { id: 'HAVEN' } });
    }
    expect(storedProgram(h, 'HAVEN').encounterTypes.filter((e) => e.status === 'active')).toEqual([]);

    h.advance(MINUTE_MS);
    const removed = await programAction(h, 'HAVEN', 'removeEncounterType', { encounterTypeId: callback.id });
    expectActionEnvelope(removed, { status: 200, primary: { id: 'HAVEN' } });
    expect(storedProgram(h, 'HAVEN').encounterTypes.map((e) => e.id)).not.toContain(callback.id);

    // An Inactive program can still be assigned a flag from its checklist.
    const rf09 = h.repo.get('flags', f.flags['RF-09'].id);
    expect(rf09.programCodes).toEqual(['OTHER']);
    h.advance(MINUTE_MS);
    const assigned = await (await h.as('admin')).bulk('flags', 'setProgramAssignment', {
      programCode: 'HAVEN',
      kind: 'red_flag',
      items: [{ flagId: rf09.id, baseVersion: rf09.version, assigned: true }],
    });
    expect(assigned.status, assigned.text).toBe(200);
    expect([...h.repo.get('flags', rf09.id).programCodes].sort()).toEqual(['HAVEN', 'OTHER']);
    expect(storedProgram(h, 'HAVEN').status).toBe('inactive');
  }, 90000);
});

describe('evaluations of a program deactivated through the deactivate action', () => {
  // @spec MDATA-PLIFE-021
  it('refuses a new evaluation in Inactive HAVEN on programCode, with or without submit', async () => {
    const h = await start();
    const f = prepared.fixture;
    const configRevision = await h.configRevision('HAVEN', 'qas');
    h.advance(MINUTE_MS);
    expectActionEnvelope(await programAction(h, 'HAVEN', 'deactivate', { reason: DEACTIVATION_REASON }), { status: 200, primary: { id: 'HAVEN' } });
    const count = h.repo.list('evaluations', { includeDeleted: true }).length;

    h.advance(MINUTE_MS);
    const created = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f) });
    expect(Object.keys(expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED' }).fields)).toContain('programCode');
    const createdSubmitted = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f), submit: true, configRevision });
    expect(Object.keys(expectErrorEnvelope(createdSubmitted, { status: 422, code: 'VALIDATION_FAILED' }).fields)).toContain('programCode');
    expect(h.repo.list('evaluations', { includeDeleted: true })).toHaveLength(count);

    // OTHER is still Active, so the refusal is the program's status and not the account.
    h.advance(MINUTE_MS);
    expect((await driveTo(h, f, 'draft', { authorKey: 'outsider', programCode: 'OTHER' })).record.status).toBe('draft');
  }, 60000);

  // @spec MDATA-PLIFE-022
  it('lets a submitted and a returned evaluation complete every remaining step on their configuration snapshots', async () => {
    const h = await start();
    const f = prepared.fixture;
    const submitted = (await driveTo(h, f, 'submitted')).id;
    const returned = (await driveTo(h, f, 'returned')).id;
    const draft = (await driveTo(h, f, 'draft')).id;
    const snapshots = {
      [submitted]: structuredClone(h.evaluation(submitted).configSnapshot),
      [returned]: structuredClone(h.evaluation(returned).configSnapshot),
    };
    h.advance(MINUTE_MS);
    expectActionEnvelope(await programAction(h, 'HAVEN', 'deactivate', { reason: DEACTIVATION_REASON, confirmOpenWork: true }), {
      status: 200,
      primary: { id: 'HAVEN' },
    });

    const ok = async (key, id, action, inputs, status) => {
      h.advance(MINUTE_MS);
      const res = await h.act(key, id, action, inputs);
      expectActionEnvelope(res, { status: 200, primary: { id } });
      expect(h.evaluation(id).status).toBe(status);
    };

    // The submitted evaluation: assignment, coaching and its acceptance.
    await ok('qaLead', submitted, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions }, 'assigned_ops');
    await ok('opsPersonnel', submitted, 'submitCoaching', structuredClone(COACHING_FIELDS), 'coaching_delivered');
    await ok('qaLead', submitted, 'acceptCoaching', { comment: TEXTS.acceptComment }, 'closed');

    // The returned evaluation: rework save, resubmission and a closing decision.
    await ok('qas', returned, 'update', { content: { overallComment: 'Rework finished after the program was deactivated.' } }, 'returned');
    await ok('qas', returned, 'submit', {}, 'submitted');
    await ok('qaLead', returned, 'closeNotEscalated', { comment: TEXTS.closeComment }, 'closed');

    for (const id of [submitted, returned]) {
      const record = h.evaluation(id);
      expect(record.configSnapshot).toEqual(snapshots[id]);
      for (const version of record.versions) expect(version.configSnapshot).toEqual(snapshots[id]);
    }
    // The open draft is untouched by the deactivation and is not first-submitted here (EVAL's rule for drafts).
    expect(h.evaluation(draft).status).toBe('draft');
    expect(storedProgram(h, 'HAVEN').status).toBe('inactive');
  }, 90000);
});
