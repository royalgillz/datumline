// @vitest-environment node
//
// API tests for the encounter type actions of a program (slice 10, sub-slice
// 10a, area A4): `addEncounterType`, `updateEncounterType` and
// `removeEncounterType` at POST /api/programs/:programCode/actions/<name>,
// served by the platform from MDATA's registration with the handlers in
// server/services/master-data/handlers.js.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Data Model, Program: `encounterTypes: [{ id, label, status }]` in
//     display order, `id` `ENT-<ULID>` allocated by the server, `label` 1 to
//     60 characters, unique within the program case-insensitively after
//     collapsing runs of whitespace, `status` `active` or `inactive`, at most
//     50 entries;
//   - Lifecycles: an entry is added `active`, removed only when no
//     evaluation has ever referenced it, never restored (add a new entry);
//   - Referential rules: an encounter type entry is referenced by
//     evaluations (`encounterTypeId` in content and versions, including
//     soft-deleted drafts); removal of a referenced entry is
//     `409 ENTITY_REFERENCED` ("Deactivate it instead");
//   - Write Actions and Errors: the three actions and their bodies; the last
//     Active entry of an Active program can be neither deactivated nor
//     removed; `409 DUPLICATE_KEY` only when uniqueness is the sole failure;
//   - Configuration changes and revisions: `encounterTypes` is not
//     revision-bearing;
//   - Audit action codes `program.encounter_type_added`, `_updated`,
//     `_removed`.
//
// Fixtures: startMasterDataServer (real IAM, MDATA and SLA, a signed-in
// Administrator) with programs made by createActiveProgram or createProgram
// (mdata-store-setup.js); the referenced-removal cases run on
// startSubmitServer (eval-submit-server.js: HAVEN Active with the entries
// "Outbound follow-up" (ids.ent1) and "Inbound call" (ids.ent2), the real
// EVAL actions), because they need evaluations built by the real drafting,
// submission, rework and delete actions.
//
// Read where no design names more:
//   - `position` is a zero-based index into the list after the change, as
//     the field paths of a list (`encounterTypes.0.label`) index from 0;
//   - in an action body the label's path is `label` and the entry's path is
//     `encounterTypeId`; `409 DUPLICATE_KEY` carries `details.collection`
//     `programs` and `details.key` `encounterTypes.label`, as the program
//     create reports it (program-create.test.js);
//   - every refused action changes nothing and writes no audit event.
//
// Test data only: every label below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { driveTo, havenContent, startSubmitServer } from '../../helpers/server/eval-submit-server.js';
import { createActiveProgram, createProgram } from '../../helpers/server/mdata-store-setup.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ENT_RE = /^ENT-[0-9A-HJKMNP-TV-Z]{26}$/;
const HAVEN = 'HAVEN';

afterEach(async () => {
  await closeAllTestServers();
});

function stored(server, programCode = HAVEN) {
  return server.repo.get('programs', programCode);
}

function labels(server, programCode = HAVEN) {
  return stored(server, programCode).encounterTypes.map((e) => e.label);
}

function entryByLabel(server, label, programCode = HAVEN) {
  return stored(server, programCode).encounterTypes.find((e) => e.label === label);
}

/** POST /api/programs/:programCode/actions/<name> with the stored version as baseVersion. */
function act(server, name, body, { programCode = HAVEN, client = server.client } = {}) {
  return client.action('programs', programCode, name, { baseVersion: stored(server, programCode).version, ...body });
}

async function expectApplied(server, name, body, opts) {
  const res = await act(server, name, body, opts);
  expectActionEnvelope(res, { primary: { collection: 'programs', id: opts?.programCode ?? HAVEN } });
  return res;
}

async function expectRefused(server, name, body, { status = 422, code = 'VALIDATION_FAILED', fields, details, programCode = HAVEN, client } = {}) {
  const before = structuredClone(stored(server, programCode));
  const storeRev = server.repo.storeRev();
  const audits = server.repo.list('auditEvents', {}).length;
  const res = await act(server, name, body, { programCode, client });
  const error = expectErrorEnvelope(res, { status, code, fields, details });
  expect(server.repo.storeRev()).toBe(storeRev);
  expect(server.repo.list('auditEvents', {})).toHaveLength(audits);
  expect(stored(server, programCode)).toEqual(before);
  return error;
}

/** HAVEN Active with "Inbound call", "Outbound follow-up" and "Warm transfer", each Active. */
async function activeHavenWithThree() {
  const server = await startMasterDataServer();
  await createActiveProgram(server.client, { programCode: HAVEN, name: 'Haven' });
  await expectApplied(server, 'addEncounterType', { label: 'Outbound follow-up' });
  await expectApplied(server, 'addEncounterType', { label: 'Warm transfer' });
  expect(labels(server)).toEqual(['Inbound call', 'Outbound follow-up', 'Warm transfer']);
  return server;
}

function auditActions(server, res) {
  const ids = res.body.meta.auditEventIds;
  const all = server.repo.list('auditEvents', {});
  return ids.map((id) => all.find((e) => e.id === id)?.action);
}

describe('addEncounterType', () => {
  // @spec MDATA-ENC-001, MDATA-WRITE-010
  it('allocates an ENT-<ULID> ID, sets status active and returns the updated program', async () => {
    const server = await startMasterDataServer();
    await createActiveProgram(server.client, { programCode: HAVEN, name: 'Haven' });
    const existing = stored(server).encounterTypes.map((e) => e.id);

    const res = await expectApplied(server, 'addEncounterType', { label: 'Outbound follow-up' });

    const added = entryByLabel(server, 'Outbound follow-up');
    expect(added.id).toMatch(ENT_RE);
    expect(existing).not.toContain(added.id);
    expect(added).toEqual({ id: added.id, label: 'Outbound follow-up', status: 'active' });
    expect(res.body.data.encounterTypes).toEqual(stored(server).encounterTypes);
  });

  // @spec MDATA-ENC-002
  it('rejects an empty and a 61-character label at label, and accepts 60 characters', async () => {
    const server = await startMasterDataServer();
    await createActiveProgram(server.client, { programCode: HAVEN, name: 'Haven' });
    await expectRefused(server, 'addEncounterType', { label: '' }, { fields: ['label'] });
    await expectRefused(server, 'addEncounterType', { label: '   ' }, { fields: ['label'] });
    await expectRefused(server, 'addEncounterType', { label: 'E'.repeat(61) }, { fields: ['label'] });
    await expectApplied(server, 'addEncounterType', { label: 'E'.repeat(60) });
    expect(entryByLabel(server, 'E'.repeat(60))).toBeDefined();
  });

  // @spec MDATA-ENC-003, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY at label for a label equal case-insensitively after collapsing whitespace', async () => {
    const server = await activeHavenWithThree();
    await expectRefused(server, 'addEncounterType', { label: '  warm   TRANSFER ' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['label'],
      details: { collection: 'programs', key: 'encounterTypes.label' },
    });
  });

  // @spec MDATA-ENC-003
  it('counts an Inactive entry as taken and a removed entry as free', async () => {
    const server = await activeHavenWithThree();
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Warm transfer').id, status: 'inactive' });
    await expectRefused(server, 'addEncounterType', { label: 'Warm Transfer' }, { status: 409, code: 'DUPLICATE_KEY', fields: ['label'] });

    await expectApplied(server, 'removeEncounterType', { encounterTypeId: entryByLabel(server, 'Outbound follow-up').id });
    await expectApplied(server, 'addEncounterType', { label: 'OUTBOUND follow-up' });
    expect(entryByLabel(server, 'OUTBOUND follow-up')).toMatchObject({ status: 'active' });
  });

  // @spec MDATA-ENC-003, MDATA-ENC-004, MDATA-ERR-005
  it('answers 422 listing label and encounterTypes when a duplicate label meets the 50-entry cap', async () => {
    const server = await startMasterDataServer();
    const fifty = Array.from({ length: 50 }, (_, i) => ({ label: `Encounter type ${i + 1}` }));
    await createProgram(server.client, { programCode: HAVEN, name: 'Haven', encounterTypes: fifty });
    const error = await expectRefused(server, 'addEncounterType', { label: 'encounter TYPE 7' }, {
      fields: ['encounterTypes', 'label'],
      details: { collection: 'programs' },
    });
    expect(error.details.key).toBeDefined();
  });

  // @spec MDATA-ENC-004
  it('rejects the 51st entry at encounterTypes and accepts the 50th', async () => {
    const server = await startMasterDataServer();
    const fortyNine = Array.from({ length: 49 }, (_, i) => ({ label: `Encounter type ${i + 1}` }));
    await createProgram(server.client, { programCode: HAVEN, name: 'Haven', encounterTypes: fortyNine });
    await expectApplied(server, 'addEncounterType', { label: 'Encounter type 50' });
    expect(stored(server).encounterTypes).toHaveLength(50);
    await expectRefused(server, 'addEncounterType', { label: 'Encounter type 51' }, { fields: ['encounterTypes'] });
  });

  // @spec MDATA-ENC-005
  it('places the new entry at the given position', async () => {
    const server = await activeHavenWithThree();
    await expectApplied(server, 'addEncounterType', { label: 'Callback request', position: 0 });
    expect(labels(server)).toEqual(['Callback request', 'Inbound call', 'Outbound follow-up', 'Warm transfer']);
    await expectApplied(server, 'addEncounterType', { label: 'Voicemail', position: 2 });
    expect(labels(server)).toEqual(['Callback request', 'Inbound call', 'Voicemail', 'Outbound follow-up', 'Warm transfer']);
  });
});

describe('updateEncounterType', () => {
  // @spec MDATA-ENC-006, MDATA-WRITE-010
  it('keeps the ENT- ID when the label, the status or the position changes', async () => {
    const server = await activeHavenWithThree();
    const { id } = entryByLabel(server, 'Warm transfer');

    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, label: 'Warm transfer to nurse line' });
    expect(stored(server).encounterTypes[2]).toEqual({ id, label: 'Warm transfer to nurse line', status: 'active' });

    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, status: 'inactive' });
    expect(stored(server).encounterTypes[2]).toEqual({ id, label: 'Warm transfer to nurse line', status: 'inactive' });

    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, position: 0 });
    expect(stored(server).encounterTypes[0]).toEqual({ id, label: 'Warm transfer to nurse line', status: 'inactive' });
    expect(stored(server).encounterTypes).toHaveLength(3);
  });

  // @spec MDATA-ENC-005
  it('moves the entry to the given position and keeps the order of the others', async () => {
    const server = await activeHavenWithThree();
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Inbound call').id, position: 2 });
    expect(labels(server)).toEqual(['Outbound follow-up', 'Warm transfer', 'Inbound call']);
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Inbound call').id, position: 1 });
    expect(labels(server)).toEqual(['Outbound follow-up', 'Inbound call', 'Warm transfer']);
  });

  // @spec MDATA-ENC-002
  it('rejects an empty and a 61-character label at label', async () => {
    const server = await activeHavenWithThree();
    const { id } = entryByLabel(server, 'Warm transfer');
    await expectRefused(server, 'updateEncounterType', { encounterTypeId: id, label: '' }, { fields: ['label'] });
    await expectRefused(server, 'updateEncounterType', { encounterTypeId: id, label: 'E'.repeat(61) }, { fields: ['label'] });
  });

  // @spec MDATA-ENC-003, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY for another entry\'s label and accepts a new spelling of the entry\'s own label', async () => {
    const server = await activeHavenWithThree();
    const { id } = entryByLabel(server, 'Warm transfer');
    await expectRefused(server, 'updateEncounterType', { encounterTypeId: id, label: ' inbound   CALL' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['label'],
      details: { collection: 'programs', key: 'encounterTypes.label' },
    });
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, label: 'WARM transfer' });
    expect(stored(server).encounterTypes[2]).toEqual({ id, label: 'WARM transfer', status: 'active' });
  });

  // @spec MDATA-ENC-007
  it('refuses to deactivate the last Active entry of an Active program at status, and allows it while another stays Active', async () => {
    const server = await activeHavenWithThree();
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Outbound follow-up').id, status: 'inactive' });
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Warm transfer').id, status: 'inactive' });
    await expectRefused(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Inbound call').id, status: 'inactive' }, {
      fields: ['status'],
    });
    expect(entryByLabel(server, 'Inbound call').status).toBe('active');
  });

  // @spec MDATA-ENC-012
  it.each([['archived'], ['ACTIVE'], [''], [null], [true]])('rejects status %j at status', async (status) => {
    const server = await activeHavenWithThree();
    await expectRefused(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Warm transfer').id, status }, {
      fields: ['status'],
    });
  });

  // @spec MDATA-ENC-012
  it('accepts status inactive and then active', async () => {
    const server = await activeHavenWithThree();
    const { id } = entryByLabel(server, 'Warm transfer');
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, status: 'inactive' });
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, status: 'active' });
    expect(entryByLabel(server, 'Warm transfer').status).toBe('active');
  });
});

describe('removeEncounterType', () => {
  // @spec MDATA-ENC-010, MDATA-WRITE-010
  it('removes an unreferenced entry that is not the last Active one from the list', async () => {
    const server = await activeHavenWithThree();
    const { id } = entryByLabel(server, 'Outbound follow-up');
    const res = await expectApplied(server, 'removeEncounterType', { encounterTypeId: id });
    expect(labels(server)).toEqual(['Inbound call', 'Warm transfer']);
    expect(stored(server).encounterTypes.map((e) => e.id)).not.toContain(id);
    expect(res.body.data.encounterTypes).toEqual(stored(server).encounterTypes);
  });

  // @spec MDATA-ENC-010
  it('removes an unreferenced Inactive entry', async () => {
    const server = await activeHavenWithThree();
    const { id } = entryByLabel(server, 'Warm transfer');
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, status: 'inactive' });
    await expectApplied(server, 'removeEncounterType', { encounterTypeId: id });
    expect(labels(server)).toEqual(['Inbound call', 'Outbound follow-up']);
  });

  // @spec MDATA-ENC-009
  it('refuses to remove the last Active entry of an Active program at encounterTypeId, even beside an Inactive entry', async () => {
    const server = await startMasterDataServer();
    await createActiveProgram(server.client, { programCode: HAVEN, name: 'Haven' });
    await expectApplied(server, 'addEncounterType', { label: 'Warm transfer' });
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: entryByLabel(server, 'Warm transfer').id, status: 'inactive' });
    await expectRefused(server, 'removeEncounterType', { encounterTypeId: entryByLabel(server, 'Inbound call').id }, {
      fields: ['encounterTypeId'],
    });
  });

  // @spec MDATA-ENC-011
  it('offers no restore: restoreEncounterType is 404 NOT_FOUND and the removed ID cannot be brought back', async () => {
    const server = await activeHavenWithThree();
    const { id } = entryByLabel(server, 'Warm transfer');
    await expectApplied(server, 'removeEncounterType', { encounterTypeId: id });

    for (const name of ['restoreEncounterType', 'restore']) {
      const error = await expectRefused(server, name, { encounterTypeId: id }, { status: 404, code: 'NOT_FOUND' });
      expect(error.fields).toEqual({});
    }
    const before = structuredClone(stored(server));
    const res = await act(server, 'updateEncounterType', { encounterTypeId: id, status: 'active' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(stored(server)).toEqual(before);

    await expectApplied(server, 'addEncounterType', { label: 'Warm transfer' });
    const readded = entryByLabel(server, 'Warm transfer');
    expect(readded.id).toMatch(ENT_RE);
    expect(readded.id).not.toBe(id);
  });
});

describe('removeEncounterType on a referenced entry', () => {
  async function adminRemove(server, encounterTypeId) {
    const admin = await server.client('admin');
    const before = structuredClone(stored(server));
    const storeRev = server.repo.storeRev();
    const res = await act(server, 'removeEncounterType', { encounterTypeId }, { client: admin });
    const error = expectErrorEnvelope(res, { status: 409, code: 'ENTITY_REFERENCED' });
    expect(error.message).toContain('Deactivate it instead');
    // The one referencing evaluation, counted once, and no programCodes (MDATA-REF-008).
    expect(error.details.references.evaluations).toBe(1);
    expect(error.details).not.toHaveProperty('programCodes');
    expect(server.repo.storeRev()).toBe(storeRev);
    expect(stored(server)).toEqual(before);
  }

  // @spec MDATA-ENC-008, MDATA-REF-008
  it('answers 409 ENTITY_REFERENCED "Deactivate it instead" for an entry a draft names in its content', async () => {
    const server = await startSubmitServer();
    const qas = await server.client('qas');
    const res = await qas.create('evaluations', { programCode: HAVEN, content: { encounterTypeId: server.ids.ent2 } });
    expectActionEnvelope(res, { status: 201 });
    await adminRemove(server, server.ids.ent2);
  });

  // @spec MDATA-ENC-008
  it('answers 409 for an entry only a soft-deleted draft names', async () => {
    const server = await startSubmitServer();
    const qas = await server.client('qas');
    const created = await qas.create('evaluations', { programCode: HAVEN, content: { encounterTypeId: server.ids.ent2 } });
    expectActionEnvelope(created, { status: 201 });
    const id = created.body.data.id;
    expectActionEnvelope(await server.act('qas', id, 'deleteDraft', {}), { primary: { id } });
    expect(server.evaluation(id).deleted).not.toBeNull();
    await adminRemove(server, server.ids.ent2);
  });

  // @spec MDATA-ENC-008
  it('answers 409 for an entry only an earlier evaluation version names', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'returned', {
      content: havenContent(server.ids, { encounterTypeId: server.ids.ent2 }),
    });
    expectActionEnvelope(await server.act('qas', id, 'update', { content: { encounterTypeId: server.ids.ent1 } }), { primary: { id } });
    expectActionEnvelope(await server.act('qas', id, 'submit', {}), { primary: { id } });
    const record = server.evaluation(id);
    expect(record.content.encounterTypeId).toBe(server.ids.ent1);
    expect(record.versions.map((v) => v.content.encounterTypeId)).toEqual([server.ids.ent2, server.ids.ent1]);
    await adminRemove(server, server.ids.ent2);
  });

  // @spec MDATA-ENC-008, MDATA-ENC-010
  it('removes an entry no evaluation names while another entry of the program is referenced', async () => {
    const server = await startSubmitServer();
    const qas = await server.client('qas');
    expectActionEnvelope(await qas.create('evaluations', { programCode: HAVEN, content: { encounterTypeId: server.ids.ent1 } }), { status: 201 });
    const admin = await server.client('admin');
    expectActionEnvelope(await act(server, 'addEncounterType', { label: 'Warm transfer' }, { client: admin }));
    const added = entryByLabel(server, 'Warm transfer');
    expectActionEnvelope(await act(server, 'removeEncounterType', { encounterTypeId: added.id }, { client: admin }));
    expect(stored(server).encounterTypes.map((e) => e.id)).toEqual([server.ids.ent1, server.ids.ent2]);
  });
});

describe('revision and audit of encounter type changes', () => {
  // @spec MDATA-REV-002
  it('leaves the program revision unchanged through add, update and remove while version moves', async () => {
    const server = await activeHavenWithThree();
    const { revision, version } = stored(server);
    const { id } = entryByLabel(server, 'Warm transfer');
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, label: 'Warm handoff', position: 0 });
    await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, status: 'inactive' });
    await expectApplied(server, 'removeEncounterType', { encounterTypeId: id });
    await expectApplied(server, 'addEncounterType', { label: 'Voicemail' });
    expect(stored(server).revision).toBe(revision);
    expect(stored(server).version).toBe(version + 4);
  });

  // @spec MDATA-AUDIT-002
  it('writes program.encounter_type_added, program.encounter_type_updated and program.encounter_type_removed', async () => {
    const server = await startMasterDataServer();
    await createActiveProgram(server.client, { programCode: HAVEN, name: 'Haven' });

    const added = await expectApplied(server, 'addEncounterType', { label: 'Warm transfer' });
    expect(auditActions(server, added)).toEqual(['program.encounter_type_added']);
    const { id } = entryByLabel(server, 'Warm transfer');

    const updated = await expectApplied(server, 'updateEncounterType', { encounterTypeId: id, label: 'Warm handoff' });
    expect(auditActions(server, updated)).toEqual(['program.encounter_type_updated']);

    const removed = await expectApplied(server, 'removeEncounterType', { encounterTypeId: id });
    expect(auditActions(server, removed)).toEqual(['program.encounter_type_removed']);

    for (const res of [added, updated, removed]) {
      const event = server.repo.list('auditEvents', {}).find((e) => e.id === res.body.meta.auditEventIds[0]);
      expect(event.programCode).toBe(HAVEN);
    }
  });
});
