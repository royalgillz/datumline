// @vitest-environment node
//
// API tests for MDATA's configuration revision rules on the submit and drift
// path (sub-slice 4a, area A2; decision G70): the draft configuration read
// answering the current `configRevision`, `409 CONFIG_CHANGED` at first
// submission for a stale revision or a stored code the configuration no
// longer offers, the `details` of that refusal computed against the basis
// stored at the draft's last acknowledged save, nothing dropped or rescored
// by the refusal, the save that drops codes and lists them in its audit
// event, and the configuration snapshot built from the draft configuration
// the submit was checked against.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Configuration revision, rules for drafts; Configuration Snapshot; Reads
// and Visibility, the draftConfig query) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Configuration drift on drafts: `changedWeights` `[{ code, from, to }]`,
// `changedBands` `[{ key, from, to }]`; Pipeline and check order:
// CONFIG_CHANGED is a status precondition, before business validation).
//
// The store, accounts and clock are those of
// tests/helpers/server/eval-submit-server.js: HAVEN offers L1, L2 and L3
// weighing 40, 30 and 30 under the default bands (85, 75, 65, 0) and the
// flags CF-03 (critical_failure, critical) and RF-04 (red_flag, high); the
// rubric "Other overall quality" (OTHER's only rubric) is not on HAVEN.
// Slice 4 has no program or flag update action, so master-data changes are
// store edits in a system transaction (editRecord), and a new offered flag
// is the Administrator's flag create.
//
// The rules exist in code from sub-slice 2e (server/services/evaluations/
// drafting.js, server/services/master-data/queries.js); these tests cite
// them, and no behavior change is expected.
//
// Test data only: every name, MRN and comment below is fictional.

import { createHash } from 'node:crypto';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { canonicalJson } from '../../../server/http/idempotency.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  CF03,
  driveTo,
  HAVEN_NAME,
  havenContent,
  OVERALL_COMMENT,
  prepareSubmitStore,
  RF04,
  startSubmitServer,
} from '../../helpers/server/eval-submit-server.js';
import { stringsIn } from '../../helpers/server/eval-scenarios.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const RF04_SELECTION = Object.freeze({ evidenceTimestamp: '06:20', comment: 'A follow-up was needed and was not booked.' });

beforeAll(async () => {
  await prepareSubmitStore();
});

afterEach(async () => {
  await closeAllTestServers();
});

/** The full draft configuration of a program, read through the query as an account. */
async function readDraftConfig(server, key = 'qas', programCode = 'HAVEN') {
  const res = await (await server.client(key)).query('programs', 'draftConfig', { programCode });
  expect(res.status, res.text).toBe(200);
  return res.body.data;
}

/** The revision MDATA-CFG-001 defines, computed from the fields of a draft configuration. */
function revisionOf(config) {
  const basis = {
    programCode: config.programCode,
    rubrics: config.rubrics.map(({ code, weight }) => ({ code, weight })),
    classificationBands: config.classificationBands.map(({ key, minScore }) => ({ key, minScore })),
    offeredFlags: config.offeredFlags.map(({ code, kind, severity }) => ({ code, kind, severity })),
  };
  return `cfg-${createHash('sha256').update(canonicalJson(basis), 'utf8').digest('hex').slice(0, 16)}`;
}

/** Sets HAVEN's rubric weights by code; a code left out is removed, a new code is appended. */
function setHavenRubrics(server, weights) {
  return server.editRecord('programs', 'HAVEN', (program) => ({
    ...program,
    rubrics: Object.entries(weights).map(([rubricCode, weight]) => ({
      ...(program.rubrics.find((r) => r.rubricCode === rubricCode) ?? { rubricCode }),
      weight,
    })),
    revision: program.revision + 1,
  }));
}

/** Sets one of HAVEN's classification band thresholds. */
function setHavenBand(server, key, minScore) {
  return server.editRecord('programs', 'HAVEN', (program) => ({
    ...program,
    classificationBands: program.classificationBands.map((b) => (b.key === key ? { ...b, minScore } : { ...b })),
    revision: program.revision + 1,
  }));
}

function setFlag(server, id, fields) {
  return server.editRecord('flags', id, (flag) => ({ ...flag, ...fields, revision: flag.revision + 1 }));
}

/** The code of the rubric that is not on HAVEN ("Other overall quality"). */
function otherRubricCode(server) {
  const rubric = server.repo.list('rubrics', {}).find((r) => r.name === 'Other overall quality');
  if (!rubric) throw new Error('The prepared store has no "Other overall quality" rubric.');
  return rubric.code;
}

/** A HAVEN draft rating L1 5, L2 5, L3 4 with RF-04 selected. */
async function draftWithL3AndRf04(server) {
  return driveTo(server, 'draft', {
    content: havenContent(server.ids, { flags: { 'RF-04': { ...RF04_SELECTION } }, overallComment: OVERALL_COMMENT }),
  });
}

describe('the draft configuration read', () => {
  // @spec MDATA-CFG-007
  it('answers the program current configRevision, for the QAS and the Administrator, and a new one after the configuration changes', async () => {
    const server = await startSubmitServer();

    const before = await readDraftConfig(server);
    expect(before.programCode).toBe('HAVEN');
    expect(before.configRevision).toMatch(/^cfg-[0-9a-f]{16}$/);
    expect(before.configRevision).toBe(revisionOf(before));
    expect((await readDraftConfig(server, 'admin')).configRevision).toBe(before.configRevision);

    await setHavenRubrics(server, { L1: 50, L2: 25, L3: 25 });

    const after = await readDraftConfig(server);
    expect(after.rubrics.map(({ code, weight }) => ({ code, weight }))).toEqual([
      { code: 'L1', weight: 50 },
      { code: 'L2', weight: 25 },
      { code: 'L3', weight: 25 },
    ]);
    expect(after.configRevision).toBe(revisionOf(after));
    expect(after.configRevision).not.toBe(before.configRevision);
    expect((await readDraftConfig(server, 'admin')).configRevision).toBe(after.configRevision);
  });
});

describe('submit of a never-submitted draft with a stale configRevision', () => {
  // @spec MDATA-CFG-008
  it('refuses a configRevision that differs from the current one with 409 CONFIG_CHANGED, though every stored code is still offered, and accepts the current one', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const loaded = await server.configRevision();

    // Only weights change: the draft holds no code outside the configuration.
    await setHavenRubrics(server, { L1: 50, L2: 25, L3: 25 });
    const current = await server.configRevision();
    expect(current).not.toBe(loaded);

    const refused = await server.act('qas', id, 'submit', { configRevision: loaded });
    const error = expectErrorEnvelope(refused, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.configRevision).toBe(current);
    expect(server.evaluation(id).status).toBe('draft');

    const accepted = await server.act('qas', id, 'submit', { configRevision: current });
    expectActionEnvelope(accepted, { primary: { id } });
    expect(server.evaluation(id).status).toBe('submitted');
  });
});

describe('submit of a never-submitted draft holding a code the configuration no longer offers', () => {
  // @spec MDATA-CFG-009
  it('refuses a stored rubric result whose rubric left the program, even with the current configRevision', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });

    await setHavenRubrics(server, { L1: 60, L2: 40 });
    const current = await server.configRevision();

    const res = await server.act('qas', id, 'submit', { configRevision: current });

    const error = expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.configRevision).toBe(current);
    expect(error.details.drift.removedRubricCodes).toEqual(['L3']);
    expect(server.evaluation(id).status).toBe('draft');
  });

  // @spec MDATA-CFG-009
  it('refuses a selected flag code the program no longer offers, even with the current configRevision', async () => {
    const server = await startSubmitServer();
    const { id } = await draftWithL3AndRf04(server);

    await setFlag(server, server.ids.rf04, { status: 'inactive' });
    const current = await server.configRevision();

    const res = await server.act('qas', id, 'submit', { configRevision: current });

    const error = expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.drift.removedFlagCodes).toEqual(['RF-04']);
    expect(server.evaluation(id).status).toBe('draft');
  });

  // @spec MDATA-CFG-009
  it('refuses with 409 CONFIG_CHANGED rather than a validation error when the submit sends no configRevision', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    await setHavenRubrics(server, { L1: 60, L2: 40 });

    const res = await server.act('qas', id, 'submit', {});

    const error = expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.drift.removedRubricCodes).toEqual(['L3']);
  });

  // @spec MDATA-CFG-009
  it('accepts the submission once a save has dropped the codes that left the configuration', async () => {
    const server = await startSubmitServer();
    const { id } = await draftWithL3AndRf04(server);
    await setHavenRubrics(server, { L1: 60, L2: 40 });
    await setFlag(server, server.ids.rf04, { status: 'inactive' });
    const current = await server.configRevision();

    expectActionEnvelope(await server.act('qas', id, 'update', { content: {} }), { primary: { id } });
    const res = await server.act('qas', id, 'submit', { configRevision: current });

    expectActionEnvelope(res, { primary: { id } });
    const record = server.evaluation(id);
    expect(record.status).toBe('submitted');
    expect(Object.keys(record.content.results).sort()).toEqual(['L1', 'L2']);
    expect(record.content.flags).toEqual({});
  });
});

describe('the details of a 409 CONFIG_CHANGED', () => {
  // @spec MDATA-CFG-010
  it('carries the current configRevision and the drift of every kind between the stored basis and the current draft configuration', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const loaded = await server.configRevision();
    const l4 = otherRubricCode(server);

    await setHavenRubrics(server, { L1: 50, L2: 30, [l4]: 20 });
    await setHavenBand(server, 'meets_standard', 90);
    await setFlag(server, server.ids.cf03, { status: 'inactive' });
    // A severity change on a flag still offered is not an added or removed code.
    await setFlag(server, server.ids.rf04, { severity: 'medium' });
    const admin = await server.client('admin');
    const created = await admin.create('flags', {
      code: 'RF-09',
      kind: 'red_flag',
      name: 'Hold without notice',
      description: 'The caller was placed on hold without being told.',
      severity: 'medium',
      programCodes: ['HAVEN'],
    });
    expect(created.status, created.text).toBe(201);
    const current = await server.configRevision();

    const res = await server.act('qas', id, 'submit', { configRevision: loaded });

    const error = expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.configRevision).toBe(current);
    expect(error.details.drift).toEqual({
      removedRubricCodes: ['L3'],
      addedRubricCodes: [l4],
      removedFlagCodes: [CF03.code],
      addedFlagCodes: ['RF-09'],
      changedWeights: [{ code: 'L1', from: 40, to: 50 }],
      changedBands: [{ key: 'meets_standard', from: 85, to: 90 }],
    });
  });

  // @spec MDATA-CFG-010
  it('computes the drift against the basis of the last acknowledged save, which each save overwrites', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });

    await setHavenRubrics(server, { L1: 50, L2: 20, L3: 30 });
    const acknowledged = await server.configRevision();
    // The QAS acknowledges the weight change with an empty save: the basis now holds 50, 20, 30.
    expectActionEnvelope(await server.act('qas', id, 'update', { content: {} }), { primary: { id } });
    expect(server.evaluation(id).draftConfigRevision).toBe(acknowledged);

    await setHavenBand(server, 'meets_standard', 90);
    const current = await server.configRevision();

    const res = await server.act('qas', id, 'submit', { configRevision: acknowledged });

    const error = expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.configRevision).toBe(current);
    expect(error.details.drift).toEqual({
      removedRubricCodes: [],
      addedRubricCodes: [],
      removedFlagCodes: [],
      addedFlagCodes: [],
      changedWeights: [],
      changedBands: [{ key: 'meets_standard', from: 85, to: 90 }],
    });
  });
});

describe('a refused submission changes nothing', () => {
  // @spec MDATA-CFG-011
  it('drops no result or flag selection, rescores nothing and writes nothing when the submit is refused with 409 CONFIG_CHANGED', async () => {
    const server = await startSubmitServer();
    const { id } = await draftWithL3AndRf04(server);
    const loaded = await server.configRevision();
    await setHavenRubrics(server, { L1: 60, L2: 40 });
    await setFlag(server, server.ids.rf04, { status: 'inactive' });
    const before = structuredClone(server.evaluation(id));
    const auditBefore = server.auditEventsOf(id).length;
    const revBefore = server.repo.storeRev();

    for (const inputs of [{ configRevision: loaded }, { configRevision: await server.configRevision() }]) {
      const res = await server.act('qas', id, 'submit', inputs);
      expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    }

    const after = server.evaluation(id);
    expect(after).toEqual(before);
    expect(Object.keys(after.content.results).sort()).toEqual(['L1', 'L2', 'L3']);
    expect(Object.keys(after.content.flags)).toEqual(['RF-04']);
    expect(after.content.flags['RF-04']).toMatchObject({ ...RF04_SELECTION, severity: RF04.severity });
    expect(after.score ?? null).toBe(before.score ?? null);
    expect(after.draftConfigBasis).toEqual(before.draftConfigBasis);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.auditEventsOf(id)).toHaveLength(auditBefore);
  });
});

describe('the save of a never-submitted draft after codes left the configuration', () => {
  // @spec MDATA-CFG-018
  it('drops the results and flag selections whose codes left and lists exactly the dropped codes in the save audit event details', async () => {
    const server = await startSubmitServer();
    const { id } = await draftWithL3AndRf04(server);
    await setHavenRubrics(server, { L1: 60, L2: 40 });
    await setFlag(server, server.ids.rf04, { status: 'inactive' });

    const res = await server.act('qas', id, 'update', { content: { overallComment: 'Reviewed again after the program update.' } });

    const body = expectActionEnvelope(res, { primary: { id } });
    const stored = server.evaluation(id);
    expect(stored.status).toBe('draft');
    expect(Object.keys(stored.content.results).sort()).toEqual(['L1', 'L2']);
    expect(stored.content.flags).toEqual({});
    expect(stored.content.overallComment).toBe('Reviewed again after the program update.');

    const [event] = server.auditEventsById(body.meta.auditEventIds);
    expect(event).toMatchObject({ action: 'evaluation.draft_saved', entityId: id });
    const listed = stringsIn(event.details);
    expect(listed).toEqual(expect.arrayContaining(['L3', 'RF-04']));
    for (const kept of ['L1', 'L2']) expect(listed).not.toContain(kept);
  });

  // @spec MDATA-CFG-018
  it('lists no dropped code on a save while every stored code is still offered', async () => {
    const server = await startSubmitServer();
    const { id } = await draftWithL3AndRf04(server);
    await setHavenRubrics(server, { L1: 50, L2: 25, L3: 25 });

    const res = await server.act('qas', id, 'update', { content: {} });

    const body = expectActionEnvelope(res, { primary: { id } });
    expect(Object.keys(server.evaluation(id).content.results).sort()).toEqual(['L1', 'L2', 'L3']);
    const [event] = server.auditEventsById(body.meta.auditEventIds);
    const listed = stringsIn(event.details);
    for (const code of ['L1', 'L2', 'L3', 'RF-04']) expect(listed).not.toContain(code);
  });
});

describe('the configuration snapshot of a first submission', () => {
  // @spec MDATA-SNAP-002
  it('is built from the draft configuration whose configRevision the accepted submit was checked against', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const loaded = await server.configRevision();

    await setHavenRubrics(server, { L1: 50, L2: 25, L3: 25 });
    await setHavenBand(server, 'meets_standard', 90);
    await setFlag(server, server.ids.rf04, { severity: 'medium' });
    const config = await readDraftConfig(server);
    expect(config.configRevision).not.toBe(loaded);

    expectErrorEnvelope(await server.act('qas', id, 'submit', { configRevision: loaded }), { status: 409, code: 'CONFIG_CHANGED' });
    const res = await server.act('qas', id, 'submit', { configRevision: config.configRevision });

    expectActionEnvelope(res, { primary: { id } });
    const snapshot = server.evaluation(id).configSnapshot;
    expect(snapshot.configRevision).toBe(config.configRevision);
    expect(snapshot.program).toEqual({ programCode: 'HAVEN', name: HAVEN_NAME, revision: config.programRevision });
    expect(snapshot.rubrics.map(({ code, weight }) => ({ code, weight }))).toEqual(config.rubrics.map(({ code, weight }) => ({ code, weight })));
    expect(snapshot.classificationBands.map(({ key, minScore }) => ({ key, minScore }))).toEqual(
      config.classificationBands.map(({ key, minScore }) => ({ key, minScore })),
    );
    expect(snapshot.offeredFlags.map(({ code, kind, severity }) => ({ code, kind, severity }))).toEqual(
      config.offeredFlags.map(({ code, kind, severity }) => ({ code, kind, severity })),
    );
    expect(snapshot.offeredFlags.find((f) => f.code === 'RF-04').severity).toBe('medium');
    expect(server.evaluation(id).versions[0].configSnapshot.configRevision).toBe(config.configRevision);
  });
});
