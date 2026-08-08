// @vitest-environment node
//
// API tests for the evaluation settings action (slice 10, sub-slice 10a, area
// A9): POST /api/settings/settings/actions/updateEvaluation with header
// Idempotency-Key and body { baseVersion, evaluation: { minEncounterDate } }.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Save-time
// validation: Evaluation settings; Routes) and the slice-10 decision G242
// (docs/research/slice10/decisions-10.md: the action is registered by
// server/components/eval.js on the settings collection, declared with
// `evaluation.administer`, handled by `updateEvaluationSettings(tx, body,
// actor)` in server/services/evaluations/settings.js):
//   - only Administrators may change `settings.evaluation`; any other role
//     gets `403 FORBIDDEN` (with `details.action` naming the action, as for
//     every declared action);
//   - the action changes only `settings.evaluation`: the organization
//     section and any other section of the settings singleton are kept;
//   - it writes the audit event `settings.evaluation_updated` with the
//     changed fields;
//   - a new `minEncounterDate` applies to later saves and corrections and
//     never invalidates stored records;
// and docs/intent/data-platform/data-platform-design.md (Idempotency: a
// replay with the same key answers the first result and writes nothing).
//
// The server is the A8 evaluation server (tests/helpers/server/
// eval-a8-server.js): data, the real IAM, MDATA, SLA and EVAL components, a
// stub RECUR and NOTIF, the Active programs HAVEN and OTHER, the Care
// Navigators Avery (CN-A) and Blake (CN-B) in HAVEN, the manual clock at
// Monday 2026-10-05 10:00 in New York, and evaluations built through the real
// EVAL API with the encounter Friday 2026-10-02 09:30.
//
// Read where no design names more: the `field` of an audit `changes` entry
// names the setting as `minEncounterDate` or `evaluation.minEncounterDate`
// (both accepted, as the organization tests read MDATA's event); the first
// save's `from` is not asserted.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { A8_ACCOUNTS, A8_LATER_ISO, A8_START_ISO, CORRECTED_LOCAL, ENCOUNTER_LOCAL, prepareA8Store, startA8Server } from '../../helpers/server/eval-a8-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = A8_ACCOUNTS.admin;
const ACTION = 'updateEvaluation';
const NEW_MIN = '2026-10-03';

const ORGANIZATION = Object.freeze({
  name: 'Northwind Health',
  endorsementLine: 'NORTHWIND · CALL QUALITY',
  supportContact: 'help@northwind.test',
  timezone: 'America/New_York',
});
const FUTURE_SECTION = Object.freeze({ enabled: true, note: 'Kept for a later Groundline version.' });

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareA8Store();
}, 60000);

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

/** The prepared store with a saved organization section and an unknown section on the settings singleton. */
function documentWithOtherSections() {
  const document = structuredClone(prepared.document);
  const settings = document.settings.find((s) => s.id === 'settings');
  settings.organization = { ...ORGANIZATION };
  settings.futureSection = { ...FUTURE_SECTION };
  return document;
}

function settingsRecord() {
  return structuredClone(h.server.repo.get('settings', 'settings'));
}

async function updateEvaluation(key, minEncounterDate, { baseVersion = settingsRecord().version, idempotencyKey } = {}) {
  const client = await h.as(key);
  return client.action('settings', 'settings', ACTION, { baseVersion, evaluation: { minEncounterDate } }, idempotencyKey ? { idempotencyKey } : undefined);
}

function changeFor(changes, leaf) {
  return (changes ?? []).find((c) => c.field === leaf || c.field === `evaluation.${leaf}`);
}

function eventsOf(body) {
  return h.server.auditEvents().filter((e) => body.meta.auditEventIds.includes(e.id));
}

describe('updateEvaluation: what it changes', () => {
  // @spec EVAL-SETTING-002
  it('lets an Administrator set settings.evaluation.minEncounterDate and changes nothing else on the settings singleton', async () => {
    h = await startA8Server(prepared, { document: documentWithOtherSections() });
    const before = settingsRecord();
    expect(before.evaluation).toBeUndefined();

    const res = await updateEvaluation('admin', NEW_MIN, { idempotencyKey: '0e5a1c2d-7b3f-4e8a-9c10-000000000001' });
    const body = expectActionEnvelope(res, {
      primary: { id: 'settings', version: before.version + 1 },
      changed: [{ collection: 'settings', id: 'settings', version: before.version + 1 }],
    });
    expect(res.idempotencyKey).toBe('0e5a1c2d-7b3f-4e8a-9c10-000000000001');
    expect(body.data.evaluation).toEqual({ minEncounterDate: NEW_MIN });

    const after = settingsRecord();
    expect(after.evaluation).toEqual({ minEncounterDate: NEW_MIN });
    expect(after.organization).toEqual({ ...ORGANIZATION });
    expect(after.futureSection).toEqual({ ...FUTURE_SECTION });
    const untouched = (record) => {
      const { evaluation, version, updatedAtIso, updatedByUserId, ...rest } = record;
      return rest;
    };
    expect(untouched(after)).toEqual(untouched(before));
    expect(after).toMatchObject({ version: before.version + 1, updatedAtIso: A8_START_ISO, updatedByUserId: ADMIN.id });

    const read = await (await h.as('qas')).get('/api/settings/settings');
    expectReadEnvelope(read, { list: false });
    expect(read.body.data.evaluation).toEqual({ minEncounterDate: NEW_MIN });
  });

  // @spec EVAL-SETTING-002
  it('answers a replay of the same Idempotency-Key with the first result and writes nothing more', async () => {
    h = await startA8Server(prepared);
    const baseVersion = settingsRecord().version;
    const first = expectActionEnvelope(await updateEvaluation('admin', NEW_MIN, { baseVersion, idempotencyKey: '0e5a1c2d-7b3f-4e8a-9c10-000000000002' }), { primary: { version: baseVersion + 1 } });
    const revAfterFirst = h.server.repo.storeRev();
    const auditsAfterFirst = h.server.auditEvents().length;

    const replay = await updateEvaluation('admin', NEW_MIN, { baseVersion, idempotencyKey: '0e5a1c2d-7b3f-4e8a-9c10-000000000002' });
    const body = expectActionEnvelope(replay, { primary: { id: 'settings', version: baseVersion + 1 }, replay: true });
    expect(body.data.evaluation).toEqual(first.data.evaluation);
    // auditEventIds lists the events this response's commit appended; a replay commits nothing (data-platform design, Shared conventions).
    expect(first.meta.auditEventIds).toHaveLength(1);
    expect(body.meta.auditEventIds).toEqual([]);
    expect(h.server.repo.storeRev()).toBe(revAfterFirst);
    expect(h.server.auditEvents()).toHaveLength(auditsAfterFirst);
    expect(settingsRecord().version).toBe(baseVersion + 1);
  });

  // @spec EVAL-SETTING-007
  it('refuses a later save that changes no value with 422 "Nothing to change." and writes nothing', async () => {
    h = await startA8Server(prepared);
    expectActionEnvelope(await updateEvaluation('admin', NEW_MIN), { primary: { id: 'settings' } });
    const saved = settingsRecord();
    const rev = h.server.repo.storeRev();
    const audits = h.server.auditEvents().length;

    const res = await updateEvaluation('admin', NEW_MIN, { baseVersion: saved.version });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['evaluation'] });
    expect(res.body.error.message).toBe('Nothing to change.');
    expect(h.server.repo.storeRev()).toBe(rev);
    expect(h.server.auditEvents()).toHaveLength(audits);
    expect(settingsRecord()).toEqual(saved);
  });
});

describe('updateEvaluation: who may call it', () => {
  // @spec EVAL-SETTING-003
  it.each(['qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'multi'])('answers 403 FORBIDDEN to %s and changes nothing', async (key) => {
    h = await startA8Server(prepared);
    // Signing in on first use commits the account's sign-in, so it happens before the counts are taken.
    await h.as(key);
    const before = settingsRecord();
    const revBefore = h.server.repo.storeRev();
    const auditsBefore = h.server.auditEvents().length;

    const res = await updateEvaluation(key, NEW_MIN, { baseVersion: before.version });

    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: `settings.${ACTION}` } });
    expect(h.server.repo.storeRev()).toBe(revBefore);
    expect(h.server.auditEvents()).toHaveLength(auditsBefore);
    expect(settingsRecord()).toEqual(before);
  });
});

describe('updateEvaluation: the audit event', () => {
  // @spec EVAL-SETTING-004
  it('writes one settings.evaluation_updated event for the settings record listing the changed minEncounterDate', async () => {
    h = await startA8Server(prepared);
    const first = expectActionEnvelope(await updateEvaluation('admin', NEW_MIN), { primary: { id: 'settings' } });
    const [firstEvent, ...extra] = eventsOf(first);
    expect(extra).toEqual([]);
    expect(firstEvent).toMatchObject({
      action: 'settings.evaluation_updated',
      entityType: 'settings',
      entityId: 'settings',
      actorUserId: ADMIN.id,
      source: 'user',
      atIso: A8_START_ISO,
    });
    expect(changeFor(firstEvent.changes, 'minEncounterDate')).toMatchObject({ to: NEW_MIN });

    h.setClock(A8_LATER_ISO);
    const second = expectActionEnvelope(await updateEvaluation('admin', '2025-01-01'), { primary: { id: 'settings' } });
    const events = eventsOf(second);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'settings.evaluation_updated', atIso: A8_LATER_ISO });
    expect(events[0].changes).toHaveLength(1);
    expect(changeFor(events[0].changes, 'minEncounterDate')).toMatchObject({ from: NEW_MIN, to: '2025-01-01' });
  });
});

describe('updateEvaluation: later saves and corrections, stored records', () => {
  // @spec EVAL-SETTING-005
  it('applies a new minEncounterDate to later saves and corrections only and leaves stored evaluations valid and unchanged', async () => {
    h = await startA8Server(prepared);
    const closedId = await h.build('closed');
    const submittedId = await h.build('submitted');
    const draftId = await h.build('draft');
    const ids = [closedId, submittedId, draftId];
    for (const id of ids) expect(h.stored(id).content.encounterLocal).toBe(ENCOUNTER_LOCAL);
    const storedBefore = Object.fromEntries(ids.map((id) => [id, h.stored(id)]));

    // The stored encounter (2026-10-02) now falls before the earliest allowed date.
    expectActionEnvelope(await updateEvaluation('admin', NEW_MIN), { primary: { id: 'settings' } });

    // Stored records are neither rewritten nor made unreadable.
    for (const id of ids) {
      expect(h.stored(id), id).toEqual(storedBefore[id]);
      const read = await (await h.as('admin')).get(`/api/evaluations/${id}`);
      expect(read.status, id).toBe(200);
    }

    // A later create applies the new date.
    const qas = await h.as('qas');
    const early = await qas.create('evaluations', { programCode: 'HAVEN', content: h.content({ encounterLocal: '2026-10-02T16:00' }) });
    expectErrorEnvelope(early, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    const onTheDate = await qas.create('evaluations', { programCode: 'HAVEN', content: h.content({ encounterLocal: '2026-10-03T00:00' }) });
    expectActionEnvelope(onTheDate, { status: 201 });

    // A later draft save applies it to the encounter it sets, and a save that leaves the stored encounter alone still succeeds.
    const draftEarly = await h.act('qas', draftId, 'update', { baseVersion: storedBefore[draftId].version, content: { encounterLocal: '2026-10-02T11:00' } });
    expectErrorEnvelope(draftEarly, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    const draftMrn = await h.act('qas', draftId, 'update', { baseVersion: storedBefore[draftId].version, content: { mrn: h.nextMrn() } });
    expectActionEnvelope(draftMrn, { primary: { id: draftId } });
    expect(h.stored(draftId).content.encounterLocal).toBe(ENCOUNTER_LOCAL);

    h.setClock(A8_LATER_ISO);

    // A later encounter correction applies the new date.
    const correctionBefore = h.stored(submittedId);
    const earlyCorrection = await h.act('admin', submittedId, 'correctEncounter', {
      baseVersion: correctionBefore.version,
      encounterLocal: CORRECTED_LOCAL,
      reason: 'The call log shows the call started at 13:00.',
    });
    expectErrorEnvelope(earlyCorrection, { status: 422, code: 'VALIDATION_FAILED', fields: ['encounterLocal'] });
    expect(h.stored(submittedId)).toEqual(correctionBefore);
    const lateCorrection = await h.act('admin', submittedId, 'correctEncounter', {
      baseVersion: correctionBefore.version,
      encounterLocal: '2026-10-05T09:15',
      reason: 'The call log shows the call started on Monday morning.',
    });
    expectActionEnvelope(lateCorrection, { primary: { id: submittedId } });
    expect(h.stored(submittedId).content.encounterLocal).toBe('2026-10-05T09:15');

    // A correction that leaves the stored encounter alone is not refused by the new date.
    const closedBefore = h.stored(closedId);
    const cnCorrection = await h.act('admin', closedId, 'correctCareNavigator', {
      baseVersion: closedBefore.version,
      careNavigatorId: prepared.cnB.id,
      reason: 'The call was handled by Blake, not Avery.',
    });
    expectActionEnvelope(cnCorrection, { primary: { id: closedId } });
    const closedAfter = h.stored(closedId);
    expect(closedAfter.content.careNavigatorId).toBe(prepared.cnB.id);
    expect(closedAfter.content.encounterLocal).toBe(ENCOUNTER_LOCAL);
  });
});
