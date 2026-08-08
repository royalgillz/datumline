// @vitest-environment node
//
// API tests for the configuration snapshot of an evaluation edited after its
// first submission by a correction or an Administrator reopening (sub-slice
// 10b, area B8), and for the snapshot rules the server enforces when an
// evaluation write commits:
//   - an encounter correction, a Care Navigator correction and an
//     administrator reopening offer exactly `configSnapshot.rubrics` and
//     `configSnapshot.offeredFlags`, whatever the live program configuration
//     became after the first submission: a rubric or flag added later is not
//     offered, a flag deactivated later stays selectable, and every selected
//     flag keeps the snapshot's kind, severity and name;
//   - an evaluation write that stores a snapshot whose weights do not total
//     100, a version whose results or selected flags disagree with its
//     snapshot, a version whose classification the snapshot bands do not
//     reproduce, or a change to a stored snapshot, is aborted with
//     `500 INTEGRITY_VIOLATION` and writes nothing.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Configuration Snapshot, invariants 1 to 6: "checked by EVAL's record
// schema at commit; a violation is 500 INTEGRITY_VIOLATION"; rule 6: every
// edit after first submission "(rework, encounter or Care Navigator
// correction, administrator reopening) offers exactly configSnapshot.rubrics
// and configSnapshot.offeredFlags ... a rubric added to the program later is
// not offered, a flag assigned later is not offered, and a flag deactivated
// or unassigned later remains selectable"), the evaluation-workflow design
// (Corrections and Administrator Reopening; Save-time validation: rubric and
// flag codes of the applicable configuration, `422 VALIDATION_FAILED` on the
// failing path) and docs/intent/data-platform/data-platform-design.md
// (Errors: `IntegrityViolation`, `500 INTEGRITY_VIOLATION` with
// `details: { invariant, collection, id }`; nothing is written).
//
// Each test starts a fresh server (tests/helpers/server/eval-submit-server.js)
// at T0, Monday 2026-10-05 10:00 in New York: HAVEN rubrics L1 40, L2 30,
// L3 30, default bands, flags CF-03 (critical_failure, critical) and RF-04
// (red_flag, high), both offered on HAVEN. The live configuration changes
// after the first submission are real creates where the API has them (a new
// rubric, the flag RF-09) and store edits in a system transaction where the
// program and flag update actions ship in this slice's sibling areas (the
// new rubric joins HAVEN's weights, CF-03 is deactivated, RF-04 changes
// severity and name), as tests/api/evaluations/rework-snapshot.test.js does.
// The commit-check cases insert a copy of a stored submitted evaluation in a
// system transaction, or edit the stored one, the way only a handler defect
// could; the unedited copy is the control that commits.
//
// Assumptions where no design fixes the detail:
//   - the `details.invariant` code of each snapshot rule is not pinned (the
//     rules may be the record schema's or the `eval_invariants` commit
//     check's; a change to a stored version may answer DATA's
//     `append_only`);
//   - a correction does not take a patch of results or flags, so what it
//     "offers" is the rubric and flag set its new version is built and
//     validated against: the version's results and selected flags.
//
// Test data only: every name, MRN and comment below is fictional.
// Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { IntegrityViolation } from '../../../server/repo/errors.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { driveTo, HOUR_MS, havenContent, OVERALL_COMMENT, prepareSubmitStore, startSubmitServer, SUBMIT_SYSTEM_TX } from '../../helpers/server/eval-submit-server.js';
import { createRubric } from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const CLOSE_COMMENT = 'Closed after checking the follow-up booking with the navigator.';
const ENCOUNTER_REASON = 'The call log shows the call started at 10:30.';
const NAVIGATOR_REASON = 'The call was handled by the second navigator.';
const REOPEN_REASON = 'Reopened to recheck the ratings against the recording.';
const RF04_SELECTION = Object.freeze({ evidenceTimestamp: '06:20', comment: 'A follow-up was needed and was not booked.' });

let mrnCounter = 0;

beforeAll(async () => {
  await prepareSubmitStore();
});

afterEach(async () => {
  await closeAllTestServers();
});

/** HAVEN content with a unique MRN and RF-04 selected (High, so an overall comment is given). */
function contentWithFlag(server) {
  mrnCounter += 1;
  return havenContent(server.ids, { mrn: `MRN-5530-${String(1000 + mrnCounter)}`, flags: { 'RF-04': { ...RF04_SELECTION } }, overallComment: OVERALL_COMMENT });
}

/** A submitted evaluation with RF-04 selected, closed not escalated by the QA Lead one hour later. Resolves to its ID. */
async function closedEvaluation(server) {
  const { id } = await driveTo(server, 'submitted', { content: contentWithFlag(server) });
  server.advance(HOUR_MS);
  expectActionEnvelope(await server.act('qaLead', id, 'closeNotEscalated', { comment: CLOSE_COMMENT }), { primary: { id } });
  return id;
}

/**
 * Changes HAVEN's live configuration after a first submission: a new rubric
 * joins it (L1 30, L2 30, L3 20, new 20), RF-09 is created for it, CF-03 is
 * deactivated and RF-04 moves to severity medium under a new name. Resolves
 * to the new rubric's code, after checking the live draft configuration
 * really offers the new set.
 */
async function changeLiveConfiguration(server) {
  const before = await server.configRevision();
  const admin = await server.client('admin');
  const rubric = await createRubric(admin, { name: 'Hold etiquette' });
  const weights = { L1: 30, L2: 30, L3: 20, [rubric.code]: 20 };
  await server.editRecord('programs', 'HAVEN', (program) => ({
    ...program,
    rubrics: Object.entries(weights).map(([rubricCode, weight]) => ({ rubricCode, weight })),
  }));
  const created = await admin.create('flags', {
    code: 'RF-09',
    kind: 'red_flag',
    name: 'Hold without notice',
    description: 'The caller was placed on hold without being told.',
    severity: 'medium',
    programCodes: ['HAVEN'],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  await server.editRecord('flags', server.ids.cf03, (flag) => ({ ...flag, status: 'inactive', revision: flag.revision + 1 }));
  await server.editRecord('flags', server.ids.rf04, (flag) => ({ ...flag, severity: 'medium', name: 'Follow-up not booked', revision: flag.revision + 1 }));

  const res = await (await server.client('qas')).query('programs', 'draftConfig', { programCode: 'HAVEN' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const live = res.body.data;
  expect(live.configRevision).not.toBe(before);
  expect(live.rubrics.map((r) => r.code)).toContain(rubric.code);
  expect(live.offeredFlags.map((f) => f.code)).toContain('RF-09');
  expect(live.offeredFlags.map((f) => f.code)).not.toContain('CF-03');
  expect(live.offeredFlags.find((f) => f.code === 'RF-04')).toMatchObject({ severity: 'medium', name: 'Follow-up not booked' });
  return rubric.code;
}

/**
 * Expects `content` to hold exactly the snapshot's rubrics, with the
 * snapshot's names and weights, and only snapshot flags carrying the
 * snapshot's kind, severity and name.
 */
function expectSnapshotConfiguration(content, snapshot, label) {
  expect(Object.keys(content.results).sort(), label).toEqual(snapshot.rubrics.map((r) => r.code).sort());
  for (const rubric of snapshot.rubrics) {
    expect(content.results[rubric.code], `${label} ${rubric.code}`).toMatchObject({ nameSnapshot: rubric.name, weightSnapshot: rubric.weight });
  }
  const offered = new Map(snapshot.offeredFlags.map((f) => [f.code, f]));
  for (const [code, flag] of Object.entries(content.flags)) {
    expect(offered.has(code), `${label} flag ${code}`).toBe(true);
    const entry = offered.get(code);
    expect(flag, `${label} flag ${code}`).toMatchObject({ kind: entry.kind, severity: entry.severity, nameSnapshot: entry.name });
  }
}

/** Resolves to the error a promise rejects with, or fails the test when it resolves. */
async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the write to be rejected, but it committed.');
}

function expectIntegrityViolation(error) {
  expect(error).toBeInstanceOf(IntegrityViolation);
  expect(error.code).toBe('INTEGRITY_VIOLATION');
  expect(error.status).toBe(500);
  expect(error.details.collection).toBe('evaluations');
  expect(typeof error.details.invariant).toBe('string');
}

// ---------------------------------------------------------------------------

describe('corrections and reopenings offer exactly the snapshot rubrics and flags', () => {
  // @spec MDATA-SNAP-016
  it('builds the encounter correction, Care Navigator correction and reopening versions from the snapshot after the live configuration changed', async () => {
    const server = await startSubmitServer();
    const id = await closedEvaluation(server);
    const snapshot = structuredClone(server.evaluation(id).configSnapshot);
    expect(snapshot.rubrics.map((r) => r.code)).toEqual(['L1', 'L2', 'L3']);
    expect(snapshot.offeredFlags.map((f) => f.code)).toEqual(['CF-03', 'RF-04']);
    const newRubric = await changeLiveConfiguration(server);

    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('qaLead', id, 'correctEncounter', { encounterLocal: '2026-10-02T10:30', reason: ENCOUNTER_REASON }), { primary: { id } });
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('admin', id, 'correctCareNavigator', { careNavigatorId: server.ids.cn2, reason: NAVIGATOR_REASON }), { primary: { id } });
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: REOPEN_REASON }), { primary: { id } });

    const after = server.evaluation(id);
    const edits = after.versions.slice(-3);
    expect(edits.map((v) => v.reasonKey)).toEqual(['encounter_corrected', 'care_navigator_corrected', 'admin_reopened']);
    for (const version of edits) {
      const label = `version ${version.versionNumber} (${version.reasonKey})`;
      expectSnapshotConfiguration(version.content, snapshot, label);
      expect(version.content.results[newRubric], label).toBeUndefined();
      expect(version.content.flags['RF-09'], label).toBeUndefined();
      expect(version.content.flags['RF-04'], label).toMatchObject({ ...RF04_SELECTION, severity: 'high', nameSnapshot: 'Missed follow-up booking' });
      expect(version.configSnapshot, label).toEqual(snapshot);
    }
    expectSnapshotConfiguration(after.content, snapshot, 'content');
    expect(after.configSnapshot).toEqual(snapshot);
  });

  // @spec MDATA-SNAP-016
  it('validates the QAS edits of an evaluation reopened into QAS Rework against the snapshot, while a never-submitted draft takes the live configuration', async () => {
    const server = await startSubmitServer();
    const id = await closedEvaluation(server);
    const snapshot = structuredClone(server.evaluation(id).configSnapshot);
    const newRubric = await changeLiveConfiguration(server);
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('admin', id, 'adminReopen', { destination: 'qas_rework', reason: REOPEN_REASON }), { primary: { id } });
    expect(server.evaluation(id).status).toBe('returned');

    // Sign in first: a sign-in writes to the store, and only the refused requests are measured.
    await server.client('qas');
    const revBefore = server.repo.storeRev();

    const addedRubric = await server.act('qas', id, 'update', { content: { results: { [newRubric]: { rating: 4 } } } });
    expectErrorEnvelope(addedRubric, { status: 422, code: 'VALIDATION_FAILED', fields: [`content.results.${newRubric}`] });

    const addedFlag = await server.act('qas', id, 'update', {
      content: { flags: { 'RF-09': { evidenceTimestamp: '02:05', comment: 'The caller was held without notice.' } } },
    });
    expectErrorEnvelope(addedFlag, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.flags.RF-09'] });
    expect(server.repo.storeRev()).toBe(revBefore);

    // CF-03 was deactivated after the first submission and stays selectable from the snapshot.
    const cf03 = { evidenceTimestamp: '01:15', comment: 'Advice outside the approved scripts at 01:15.' };
    const kept = await server.act('qas', id, 'update', { content: { flags: { 'CF-03': cf03 } } });
    expectActionEnvelope(kept, { primary: { id } });
    const saved = server.evaluation(id);
    expectSnapshotConfiguration(saved.content, snapshot, 'rework content');
    expect(saved.content.flags['CF-03']).toMatchObject({ ...cf03, kind: 'critical_failure', severity: 'critical', nameSnapshot: 'Unsafe advice given' });
    expect(saved.content.flags['RF-04']).toMatchObject({ severity: 'high', nameSnapshot: 'Missed follow-up booking' });

    // Control: a never-submitted draft is offered the live rubric and RF-09.
    mrnCounter += 1;
    const { id: draftId } = await driveTo(server, 'draft', { content: havenContent(server.ids, { mrn: `MRN-5530-${String(1000 + mrnCounter)}` }) });
    const draftSave = await server.act('qas', draftId, 'update', {
      content: { results: { [newRubric]: { rating: 4 } }, flags: { 'RF-09': { evidenceTimestamp: '02:05', comment: 'The caller was held without notice.' } } },
    });
    expectActionEnvelope(draftSave, { primary: { id: draftId } });
    expect(Object.keys(server.evaluation(draftId).content.results)).toContain(newRubric);
  });
});

// ---------------------------------------------------------------------------
// Snapshot rules at commit

/** The stored submitted evaluation with RF-04 selected (score 94, meets_standard, one version). */
async function submittedWithFlag(server) {
  const { id } = await driveTo(server, 'submitted', { content: contentWithFlag(server) });
  const record = server.evaluation(id);
  expect(record.versions).toHaveLength(1);
  expect(record.content.flags['RF-04']).toBeDefined();
  return record;
}

/** Inserts a copy of `record` edited by `edit` as a new evaluation in a system transaction. */
function insertCopy(server, record, edit = () => {}) {
  const copy = structuredClone(record);
  edit(copy);
  return server.repo.transact(async (tx) => {
    const id = await tx.allocateId('evaluation');
    await tx.insert('evaluations', { ...copy, id });
    return id;
  }, SUBMIT_SYSTEM_TX);
}

/** Applies `edit` to the record's content and every version's content (they are equal once submitted). */
function editAllContent(record, edit) {
  edit(record.content);
  for (const version of record.versions) edit(version.content);
}

/** Applies `edit` to the record's snapshot and every version's copy. */
function editAllSnapshots(record, edit) {
  edit(record.configSnapshot);
  for (const version of record.versions) edit(version.configSnapshot);
}

/** Expects the insert of an edited copy to be aborted with INTEGRITY_VIOLATION, writing nothing. */
async function expectInsertRefused(server, record, edit) {
  const revBefore = server.repo.storeRev();
  const countBefore = server.repo.list('evaluations', {}).length;
  const error = await rejectionOf(insertCopy(server, record, edit));
  expectIntegrityViolation(error);
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(server.repo.list('evaluations', {})).toHaveLength(countBefore);
}

describe('an evaluation write that breaks a snapshot rule is aborted with 500 INTEGRITY_VIOLATION', () => {
  // @spec MDATA-SNAP-008, MDATA-SNAP-009, MDATA-SNAP-010, MDATA-SNAP-011, MDATA-SNAP-012
  it('commits an unedited copy of a stored submitted evaluation (the control)', async () => {
    const server = await startSubmitServer();
    const record = await submittedWithFlag(server);
    const { value: copyId, commit } = await insertCopy(server, record);
    expect(commit).not.toBeNull();
    expect(server.evaluation(copyId).configSnapshot).toEqual(record.configSnapshot);
  });

  // @spec MDATA-SNAP-008
  it('aborts a write storing a snapshot whose rubric weights total 90', async () => {
    const server = await startSubmitServer();
    const record = await submittedWithFlag(server);
    await expectInsertRefused(server, record, (e) => {
      editAllSnapshots(e, (s) => (s.rubrics.find((r) => r.code === 'L3').weight = 20));
      editAllContent(e, (c) => (c.results.L3.weightSnapshot = 20));
    });
  });

  // @spec MDATA-SNAP-009
  it.each([
    ['lack a snapshot rubric', (c) => delete c.results.L3],
    ['carry a rubric code the snapshot does not hold', (c) => (c.results.L9 = { ...structuredClone(c.results.L3), nameSnapshot: 'Hold etiquette', weightSnapshot: 0 })],
  ])('aborts a write storing a version whose results %s', async (_label, change) => {
    const server = await startSubmitServer();
    const record = await submittedWithFlag(server);
    await expectInsertRefused(server, record, (e) => editAllContent(e, change));
  });

  // @spec MDATA-SNAP-010
  it.each([
    ['nameSnapshot', (r) => (r.nameSnapshot = 'Greeting')],
    ['weightSnapshot', (r) => (r.weightSnapshot = 35)],
  ])('aborts a write storing a result whose %s differs from the snapshot rubric', async (_field, change) => {
    const server = await startSubmitServer();
    const record = await submittedWithFlag(server);
    await expectInsertRefused(server, record, (e) => editAllContent(e, (c) => change(c.results.L1)));
  });

  // @spec MDATA-SNAP-011
  it.each([
    ['a flag code the snapshot does not offer', (c) => (c.flags['RF-77'] = { ...structuredClone(c.flags['RF-04']), nameSnapshot: 'Not offered' })],
    ['a kind other than the snapshot entry', (c) => (c.flags['RF-04'].kind = 'critical_failure')],
    ['a severity other than the snapshot entry', (c) => (c.flags['RF-04'].severity = 'medium')],
    ['a nameSnapshot other than the snapshot entry', (c) => (c.flags['RF-04'].nameSnapshot = 'Follow-up not booked')],
  ])('aborts a write storing a selected flag with %s', async (_label, change) => {
    const server = await startSubmitServer();
    const record = await submittedWithFlag(server);
    await expectInsertRefused(server, record, (e) => editAllContent(e, change));
  });

  // @spec MDATA-SNAP-012
  it('aborts a write storing a version whose scoreClassification the snapshot bands do not reproduce', async () => {
    const server = await startSubmitServer();
    const record = await submittedWithFlag(server);
    expect(record.versions[0]).toMatchObject({ score: 94, scoreClassification: 'meets_standard' });
    await expectInsertRefused(server, record, (e) => (e.versions[0].scoreClassification = 'critical'));
  });

  // @spec MDATA-SNAP-013
  it.each([
    ['its organizationName', (e) => (e.configSnapshot.organizationName = 'Another Organization')],
    ['a rubric description', (e) => (e.configSnapshot.rubrics[0].description = 'Reworded after submission.')],
    ['an offered flag severity', (e) => (e.configSnapshot.offeredFlags.find((f) => f.code === 'RF-04').severity = 'medium')],
    ['its removal', (e) => (e.configSnapshot = null)],
    ["version 1's copy", (e) => (e.versions[0].configSnapshot.organizationName = 'Another Organization')],
  ])('aborts a write that modifies the stored snapshot: %s', async (_label, change) => {
    const server = await startSubmitServer();
    const record = await submittedWithFlag(server);
    const revBefore = server.repo.storeRev();

    const error = await rejectionOf(server.editRecord('evaluations', record.id, (e) => (change(e), e)));

    expectIntegrityViolation(error);
    expect(error.details.id).toBe(record.id);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(record.id)).toEqual(record);
  });
});
