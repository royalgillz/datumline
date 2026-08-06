// @vitest-environment node
//
// API tests for the configuration snapshot of an evaluation that is worked
// on again after its first submission (sub-slice 5a, area A4): a
// resubmission after rework or after an Administrator reopening is never
// checked against `configRevision`; every version EVAL writes copies the
// stored `configSnapshot` unchanged; the classification of a submitted
// evaluation is never derived or backfilled from live program
// configuration; and the server side of the review screen's drift rule,
// which skips the drift comparison for an evaluation that has a snapshot.
//
// Expected behavior comes from
// docs/intent/master-data/master-data-design.md:
//   - Configuration revision, rule 5: rework, corrections and reopenings
//     never consult the draft configuration, so `configRevision` is not
//     checked on resubmission; for an evaluation that has a snapshot the
//     revision the client sees (from EVAL's `submitPreview`) is
//     `configSnapshot.configRevision`, and the review screen skips the drift
//     comparison (MDATA-CFG-012, EVAL-PREVIEW-012);
//   - Configuration Snapshot: the snapshot is stored as
//     `evaluation.configSnapshot` and copied into every version (rule 1,
//     MDATA-SNAP-021); `classifyScore(configSnapshot.classificationBands,
//     score)` reproduces `scoreClassification` exactly (rule 4), and a change
//     to the program applies to new evaluations and never-submitted drafts
//     only: submitted evaluations are scored against their own snapshot and
//     never change (MDATA-SNAP-020);
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Rework;
// Submission and Pre-Submission Review: `submitPreview` answers the
// snapshot `configRevision` for a rework; `configDrift` on the read is null
// on every record but a never-submitted draft).
//
// Each test starts a fresh server (tests/helpers/server/eval-submit-server.js)
// at T0, Monday 2026-10-05 10:00 in New York. HAVEN rubrics L1 40, L2 30,
// L3 30 under the default bands (85, 75, 65, 0); the default content rates
// L1 5, L2 5, L3 4 (score 94, meets_standard). The live configuration
// changes are store edits in a system transaction (the program and flag
// update actions ship in slice 10): RF-04's severity (as
// submit-preview.test.js changes it) and HAVEN's classification bands.
//
// Assumptions where no design fixes the detail:
//   - a resubmission body may carry a `configRevision` (the scoring form
//     sends the one it loaded); the server ignores it for an evaluation that
//     has a snapshot rather than refusing the key;
//   - the never-submitted draft in each test is the control that shows the
//     edit really changed the live configuration.
//
// EVAL-PREVIEW-012 is a review screen rule; the screen's statement of the
// drift is a client test of workspace-ui/scoring-form. This file covers its
// server half: the inputs that make the screen skip the comparison.
//
// Test data only: every name, MRN and comment below is fictional.
// Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { driveTo, HOUR_MS, havenContent, prepareSubmitStore, startSubmitServer } from '../../helpers/server/eval-submit-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const REOPEN_REASON = 'Reopened to recheck the ratings against the recording.';

/** Bands under which the default score 94 classifies as medium, not meets_standard. */
const STRICT_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 96 }),
  Object.freeze({ key: 'medium', minScore: 90 }),
  Object.freeze({ key: 'high', minScore: 80 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);

let mrnCounter = 0;

beforeAll(async () => {
  await prepareSubmitStore();
});

afterEach(async () => {
  await closeAllTestServers();
});

/** Default HAVEN content with a unique MRN, so no two evaluations are duplicates. */
function content(server, overrides = {}) {
  mrnCounter += 1;
  return havenContent(server.ids, { mrn: `MRN-5520-${String(1000 + mrnCounter)}`, ...overrides });
}

/** Moves RF-04 to severity medium: a new live configRevision. Resolves to it. */
async function changeFlagSeverity(server) {
  const before = await server.configRevision();
  await server.editRecord('flags', server.ids.rf04, (flag) => ({ ...flag, severity: 'medium' }));
  const after = await server.configRevision();
  expect(after).not.toBe(before);
  return after;
}

/** Sets HAVEN's live classification bands to STRICT_BANDS. Resolves to the new live configRevision. */
async function tightenBands(server) {
  const before = await server.configRevision();
  await server.editRecord('programs', 'HAVEN', (program) => ({ ...program, classificationBands: STRICT_BANDS.map((band) => ({ ...band })) }));
  const after = await server.configRevision();
  expect(after).not.toBe(before);
  return after;
}

/** Submit as the assigned QAS one hour later; the raw response. */
async function submitLater(server, id, inputs = {}) {
  server.advance(HOUR_MS);
  return server.act('qas', id, 'submit', inputs);
}

/** A never-submitted draft (the control) and the revision its form loaded. */
async function controlDraft(server) {
  const loaded = await server.configRevision();
  const { id } = await driveTo(server, 'draft', { content: content(server) });
  return { id, loaded };
}

/** An evaluation reopened by an Administrator into QAS Rework after a closure. */
async function reopenedEvaluation(server) {
  const { id } = await driveTo(server, 'submitted', { content: content(server) });
  server.advance(HOUR_MS);
  expectActionEnvelope(await server.act('qaLead', id, 'closeNotEscalated', {}), { primary: { id } });
  server.advance(HOUR_MS);
  expectActionEnvelope(await server.act('admin', id, 'adminReopen', { destination: 'qas_rework', reason: REOPEN_REASON }), { primary: { id } });
  expect(server.evaluation(id).status).toBe('returned');
  return id;
}

describe('no configRevision check on a resubmission', () => {
  // @spec MDATA-CFG-012
  it('accepts a resubmission after rework with the stale configRevision the form loaded, or with none, after the live configuration changed', async () => {
    const server = await startSubmitServer();
    const draft = await controlDraft(server);
    const withStale = await driveTo(server, 'returned', { content: content(server) });
    const withNone = await driveTo(server, 'returned', { content: content(server) });
    await changeFlagSeverity(server);

    const refused = await submitLater(server, draft.id, { configRevision: draft.loaded });
    expectErrorEnvelope(refused, { status: 409, code: 'CONFIG_CHANGED' });

    const stale = await submitLater(server, withStale.id, { configRevision: draft.loaded });
    expectActionEnvelope(stale, { primary: { id: withStale.id } });
    expect(server.evaluation(withStale.id)).toMatchObject({ status: 'submitted', currentVersionNumber: 2 });

    const none = await submitLater(server, withNone.id, {});
    expectActionEnvelope(none, { primary: { id: withNone.id } });
    expect(server.evaluation(withNone.id)).toMatchObject({ status: 'submitted', currentVersionNumber: 2 });
  });

  // @spec MDATA-CFG-012
  it('accepts a resubmission after an Administrator reopening with a stale configRevision', async () => {
    const server = await startSubmitServer();
    const loaded = await server.configRevision();
    const id = await reopenedEvaluation(server);
    await changeFlagSeverity(server);

    const res = await submitLater(server, id, { configRevision: loaded });

    expectActionEnvelope(res, { primary: { id } });
    expect(server.evaluation(id).status).toBe('submitted');
  });
});

describe('every version copies the stored configSnapshot', () => {
  // @spec MDATA-SNAP-021
  it('copies the first submission snapshot unchanged into the rework version after the live flags and bands changed', async () => {
    const server = await startSubmitServer();
    const { id, record } = await driveTo(server, 'returned', { content: content(server) });
    const snapshot = structuredClone(record.configSnapshot);
    await changeFlagSeverity(server);
    await tightenBands(server);
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('qas', id, 'update', { content: { results: { L2: { rating: 4 } } } }), { primary: { id } });

    expectActionEnvelope(await submitLater(server, id), { primary: { id } });

    const after = server.evaluation(id);
    expect(after.configSnapshot).toEqual(snapshot);
    expect(after.versions).toHaveLength(2);
    for (const version of after.versions) expect(version.configSnapshot, `version ${version.versionNumber}`).toEqual(snapshot);
    expect(after.versions[1].configSnapshot.offeredFlags.find((f) => f.code === 'RF-04')).toMatchObject({ severity: 'high' });
  });

  // @spec MDATA-SNAP-021
  it('copies the snapshot unchanged into the version written after an Administrator reopening', async () => {
    const server = await startSubmitServer();
    const id = await reopenedEvaluation(server);
    const snapshot = structuredClone(server.evaluation(id).configSnapshot);
    await tightenBands(server);

    expectActionEnvelope(await submitLater(server, id), { primary: { id } });

    const after = server.evaluation(id);
    expect(after.configSnapshot).toEqual(snapshot);
    expect(after.versions.length).toBeGreaterThanOrEqual(2);
    for (const version of after.versions) expect(version.configSnapshot, `version ${version.versionNumber}`).toEqual(snapshot);
  });
});

describe('a snapshot flag stays selectable after it leaves the live configuration', () => {
  // @spec MDATA-SNAP-019
  it.each([
    ['deactivated', (flag) => ({ ...flag, status: 'inactive' })],
    ['unassigned from HAVEN', (flag) => ({ ...flag, programCodes: ['OTHER'] })],
  ])('accepts a rework update and resubmission selecting RF-04 after it was %s', async (_label, change) => {
    const server = await startSubmitServer();
    const { id, record } = await driveTo(server, 'returned', { content: content(server) });
    expect(record.configSnapshot.offeredFlags.map((f) => f.code)).toContain('RF-04');
    expect(record.content.flags['RF-04']).toBeUndefined();
    await server.editRecord('flags', server.ids.rf04, change);

    const selection = { evidenceTimestamp: '06:20', comment: 'A follow-up was needed and was not booked.' };
    server.advance(HOUR_MS);
    // RF-04 makes the evaluation High, which needs an overall comment to submit.
    const overallComment = 'The call needs follow-up on the issues noted above.';
    const saved = await server.act('qas', id, 'update', { content: { flags: { 'RF-04': selection }, overallComment } });
    expectActionEnvelope(saved, { primary: { id } });
    expect(server.evaluation(id).content.flags['RF-04']).toMatchObject(selection);

    expectActionEnvelope(await submitLater(server, id), { primary: { id } });
    const after = server.evaluation(id);
    expect(after.status).toBe('submitted');
    expect(after.content.flags['RF-04']).toMatchObject(selection);
    expect(after.versions.at(-1).content.flags['RF-04']).toMatchObject(selection);
  });
});

describe('every correction version copies the stored configSnapshot', () => {
  // @spec MDATA-SNAP-021
  it('copies the stored snapshot unchanged into the correctEncounter and correctCareNavigator versions after the live flags and bands changed', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'submitted', { content: content(server) });
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('qaLead', id, 'closeNotEscalated', {}), { primary: { id } });
    const snapshot = structuredClone(server.evaluation(id).configSnapshot);
    await changeFlagSeverity(server);
    await tightenBands(server);

    server.advance(HOUR_MS);
    const encounter = { baseVersion: server.evaluation(id).version, encounterLocal: '2026-10-02T10:30', reason: 'The call log shows the call started at 10:30.' };
    expectActionEnvelope(await server.act('qaLead', id, 'correctEncounter', encounter), { primary: { id } });
    server.advance(HOUR_MS);
    const navigator = { baseVersion: server.evaluation(id).version, careNavigatorId: server.ids.cn2, reason: 'The call was handled by the second navigator.' };
    expectActionEnvelope(await server.act('admin', id, 'correctCareNavigator', navigator), { primary: { id } });

    const after = server.evaluation(id);
    expect(after.versions.map((v) => v.reasonKey).slice(-2)).toEqual(['encounter_corrected', 'care_navigator_corrected']);
    expect(after.configSnapshot).toEqual(snapshot);
    for (const version of after.versions) expect(version.configSnapshot, `version ${version.versionNumber}`).toEqual(snapshot);
  });
});

describe('classification never comes from live configuration once submitted', () => {
  // @spec MDATA-SNAP-020
  it('classifies a resubmission under the snapshot bands while a first submission takes the new live bands', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'returned', { content: content(server) });
    expect(server.evaluation(id)).toMatchObject({ score: 94, scoreClassification: 'meets_standard' });
    await tightenBands(server);

    // Control: a first submission after the change is classified by the live bands.
    const { record: fresh } = await driveTo(server, 'submitted', { content: content(server) });
    expect(fresh).toMatchObject({ score: 94, scoreClassification: 'medium' });

    expectActionEnvelope(await submitLater(server, id), { primary: { id } });

    const after = server.evaluation(id);
    expect(after).toMatchObject({ score: 94, scoreClassification: 'meets_standard' });
    expect(after.versions.map((v) => v.scoreClassification)).toEqual(['meets_standard', 'meets_standard']);
  });

  // @spec MDATA-SNAP-020
  it('leaves the stored and read classification of a closed evaluation unchanged after the live bands change', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'submitted', { content: content(server) });
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('qaLead', id, 'closeNotEscalated', {}), { primary: { id } });
    const before = structuredClone(server.evaluation(id));
    await tightenBands(server);
    server.advance(HOUR_MS);

    for (const key of ['qaLead', 'qas', 'admin']) {
      const res = await (await server.client(key)).get(`/api/evaluations/${encodeURIComponent(id)}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.scoreClassification, key).toBe('meets_standard');
    }

    const after = server.evaluation(id);
    expect(after.scoreClassification).toBe('meets_standard');
    expect(after.versions.map((v) => v.scoreClassification)).toEqual(before.versions.map((v) => v.scoreClassification));
    expect(after.version).toBe(before.version);
  });
});

describe('the drift comparison is skipped for an evaluation that has a snapshot', () => {
  // @spec EVAL-PREVIEW-012
  it('gives a returned evaluation the snapshot configRevision in submitPreview and no configDrift, while a never-submitted draft shows the drift', async () => {
    const server = await startSubmitServer();
    const draft = await controlDraft(server);
    const { id, record } = await driveTo(server, 'returned', { content: content(server) });
    const snapshotRevision = record.configSnapshot.configRevision;
    const live = await changeFlagSeverity(server);
    expect(live).not.toBe(snapshotRevision);
    const qas = await server.client('qas');

    const reworkPreview = await qas.query('evaluations', 'submitPreview', { evaluationId: id, contentPatch: {} });
    expect(reworkPreview.status, JSON.stringify(reworkPreview.body)).toBe(200);
    expect(reworkPreview.body.data.configRevision).toBe(snapshotRevision);
    const reworkRead = await qas.get(`/api/evaluations/${encodeURIComponent(id)}`);
    expect(reworkRead.status, JSON.stringify(reworkRead.body)).toBe(200);
    expect(reworkRead.body.data.configDrift).toBeNull();

    // Control: the never-submitted draft compares against the live configuration.
    const draftPreview = await qas.query('evaluations', 'submitPreview', { evaluationId: draft.id, contentPatch: {} });
    expect(draftPreview.status, JSON.stringify(draftPreview.body)).toBe(200);
    expect(draftPreview.body.data.configRevision).toBe(live);
    expect(draftPreview.body.data.configRevision).not.toBe(draft.loaded);
    const draftRead = await qas.get(`/api/evaluations/${encodeURIComponent(draft.id)}`);
    expect(draftRead.status, JSON.stringify(draftRead.body)).toBe(200);
    expect(draftRead.body.data.configDrift).not.toBeNull();
  });
});
