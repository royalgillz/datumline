// @vitest-environment node
// API tests for a Care Navigator renamed or moved to another program through
// `careNavigators.update` (sub-slice 10a, area A8): the readers of the old
// program who still see the Care Navigator because it appears on an
// evaluation or a recurrence case in their scope get its current name with
// `programCodes` trimmed to their programs, a moved Care Navigator that
// appears on nothing in the old program is no longer readable there, and a
// rename leaves evaluation history and recurrence cases unchanged while reads
// show the current name.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Reads and Visibility, Care Navigator visibility: QAS, QA Lead,
//     Operational Lead and Program Director see Care Navigators whose
//     `programCodes` intersect their programs, plus any Care Navigator that
//     appears on an evaluation or recurrence case in their program scope,
//     with `programCodes` trimmed to their programs;
//   - Care Navigator: evaluations, recurrence cases and corrections reference
//     a Care Navigator by `careNavigatorId`; evaluation versions keep
//     `careNavigatorNameSnapshot` (EVAL); lists, profiles and recurrence
//     cases resolve the current name at read time;
//   - Write Actions and Errors: Update Care Navigator; audit code
//     `care_navigator.updated` with `changes`;
// and docs/intent/identity-access/identity-access-design.md (Visibility by
// collection: IAM's canSee applies the Care Navigator rule).
//
// Store setup: recur-reads-scenario.js builds, through the real EVAL and
// RECUR actions, the counted HAVEN evaluations and the recurrence cases of
// Avery Haven (cases A1 to A3), Jordan Lee, Blake Both and the OTHER case of
// Emery Other. Each test starts its own server on a copy of that store; the
// Administrator renames or moves Care Navigators through the real
// `careNavigators.update` action.
//
// Staged under tests/_pending/slice10/api/master-data/; final location
// tests/api/master-data/ (imports below are relative to that location).
//
// Test data only: every name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { prepareRecurReadsStore, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';

const HAVEN = 'HAVEN';
const OTHER = 'OTHER';
const SCENARIO_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 60_000;
/** The HAVEN readers the visibility rule names (QAS, QA Lead, Operational Lead, Program Director). */
const HAVEN_READERS = Object.freeze(['qas', 'qaLead', 'opsLead', 'director']);

let store;
let server;

beforeAll(async () => {
  store = await prepareRecurReadsStore();
}, SCENARIO_TIMEOUT_MS);

afterEach(async () => {
  await server?.close();
  server = null;
});

/** The Administrator's update of a Care Navigator at its stored version; resolves to the success body. */
async function adminUpdate(id, fields) {
  const client = await server.as('admin');
  const current = server.careNavigator(id);
  const res = await client.action('careNavigators', id, 'update', { baseVersion: current.version, ...fields });
  return expectActionEnvelope(res, { status: 200, primary: { id, version: current.version + 1 } });
}

async function readOne(key, id) {
  return (await server.as(key)).get(`/api/care-navigators/${encodeURIComponent(id)}`);
}

async function listed(key) {
  const res = await (await server.as(key)).get('/api/care-navigators');
  expectReadEnvelope(res, { list: true });
  return res.body.data;
}

describe('a Care Navigator moved to another program through update', () => {
  // @spec MDATA-VIS-009, MDATA-WRITE-016
  it('returns its current name with programCodes trimmed to the caller, to every HAVEN reader whose scope holds its evaluations and cases', async () => {
    server = await startRecurReadsServer();
    const avery = store.fixture.careNavigators.avery.id;
    const body = await adminUpdate(avery, { name: 'Avery Hart', programCodes: [OTHER] });
    expect(body.data).toMatchObject({ name: 'Avery Hart', programCodes: [OTHER] });
    expect(server.careNavigator(avery).programCodes).toEqual([OTHER]);

    for (const key of HAVEN_READERS) {
      const res = await readOne(key, avery);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data, key).toMatchObject({ id: avery, name: 'Avery Hart', programCodes: [] });

      const row = (await listed(key)).find((c) => c.id === avery);
      expect(row, key).toMatchObject({ name: 'Avery Hart', programCodes: [] });
    }

    // A reader in both programs keeps the program it shares with the Care Navigator.
    const multi = await readOne('multi', avery);
    expectReadEnvelope(multi, { list: false });
    expect(multi.body.data).toMatchObject({ name: 'Avery Hart', programCodes: [OTHER] });
    // A reader of the new program sees it through the program rule.
    const otherLead = await readOne('qaLeadOther', avery);
    expectReadEnvelope(otherLead, { list: false });
    expect(otherLead.body.data).toMatchObject({ name: 'Avery Hart', programCodes: [OTHER] });
  }, TEST_TIMEOUT_MS);

  // @spec MDATA-VIS-009
  it('is no longer readable by the HAVEN readers when it appears on no HAVEN evaluation or case', async () => {
    server = await startRecurReadsServer();
    const admin = await server.as('admin');
    const created = await admin.create('careNavigators', { name: 'Quinn Mover', programCodes: [HAVEN] });
    expect(created.status, created.text).toBe(201);
    const id = created.body.data.id;
    for (const key of HAVEN_READERS) expect((await readOne(key, id)).status, key).toBe(200);

    await adminUpdate(id, { programCodes: [OTHER] });

    for (const key of HAVEN_READERS) {
      expectErrorEnvelope(await readOne(key, id), { status: 404, code: 'NOT_FOUND' });
      expect((await listed(key)).map((c) => c.id), key).not.toContain(id);
    }
    const otherLead = await readOne('qaLeadOther', id);
    expectReadEnvelope(otherLead, { list: false });
    expect(otherLead.body.data).toMatchObject({ name: 'Quinn Mover', programCodes: [OTHER] });
  }, TEST_TIMEOUT_MS);
});

describe('a Care Navigator renamed through update', () => {
  // @spec MDATA-CN-013, MDATA-CN-014, MDATA-READ-028
  it('leaves evaluations and recurrence cases unchanged, keeps the submitted name on evaluation versions and shows the current name in reads', async () => {
    server = await startRecurReadsServer();
    const avery = store.fixture.careNavigators.avery.id;
    const oldName = server.careNavigator(avery).name;
    const evaluationsBefore = structuredClone(server.repo.list('evaluations', { includeDeleted: true }));
    const casesBefore = server.cases();
    const namingAvery = evaluationsBefore.filter((e) => e.content?.careNavigatorId === avery);
    expect(namingAvery.length).toBeGreaterThan(0);

    const body = await adminUpdate(avery, { name: 'Avery Hart', reason: 'Name changed after marriage.' });
    expect(body.effects.changed).toEqual([{ collection: 'careNavigators', id: avery, version: body.data.version }]);

    const [event] = server.auditEventsById(body.meta.auditEventIds);
    expect(event).toMatchObject({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: avery });
    expect(event.changes).toEqual([{ field: 'name', from: oldName, to: 'Avery Hart' }]);

    // History is referenced by careNavigatorId and stays as it was.
    expect(server.repo.list('evaluations', { includeDeleted: true })).toEqual(evaluationsBefore);
    expect(server.cases()).toEqual(casesBefore);
    for (const evaluation of namingAvery) {
      for (const version of evaluation.versions ?? []) {
        if (version.content?.careNavigatorId === avery) expect(version.content.careNavigatorNameSnapshot).toBe(oldName);
      }
    }

    // Reads resolve the current name by ID.
    const qaLead = await server.as('qaLead');
    const caseRes = await qaLead.get(`/api/recurrence-cases/${encodeURIComponent(store.cases.A2)}`);
    expectReadEnvelope(caseRes, { list: false });
    expect(caseRes.body.data).toMatchObject({ careNavigatorId: avery });
    const one = await readOne('qaLead', avery);
    expectReadEnvelope(one, { list: false });
    expect(one.body.data).toMatchObject({ id: avery, name: 'Avery Hart', programCodes: [HAVEN] });
    expect((await listed('qaLead')).find((c) => c.id === avery)).toMatchObject({ name: 'Avery Hart' });
  }, TEST_TIMEOUT_MS);
});
