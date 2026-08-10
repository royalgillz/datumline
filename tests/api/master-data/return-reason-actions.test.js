// @vitest-environment node
//
// API tests for the return reason actions of a program (slice 10, sub-slice
// 10a, area A4): `addReturnReason`, `updateReturnReason` and
// `removeReturnReason` at POST /api/programs/:programCode/actions/<name>,
// served by the platform from MDATA's registration with the handlers in
// server/services/master-data/handlers.js, and the refusal of
// `returnReasons` in a program `update` body. The create-time list (default
// list, code and label rules at create, the 30-entry cap at create) is
// covered by tests/api/master-data/program-return-reasons.test.js.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Return reason list: `returnReasons: [{ code, label, status }]` in
//     display order; `code` trimmed and lower-cased, 2 to 40 characters of
//     lower-case letters, digits and `_` starting with a letter, unique within
//     the program and never changed; `label` 1 to 60 characters, unique
//     case-insensitively after collapsing runs of whitespace; at most 30
//     entries; an Active program always keeps at least one Active entry;
//     removal only while no `returned_for_rework` review decision in that
//     program has recorded the code;
//   - Write Actions and Errors: the three actions and their bodies
//     (`code` identifies the entry on update and remove); `409 DUPLICATE_KEY`
//     only when uniqueness is the sole failure, otherwise `422` listing every
//     path; a program `update` never carries `returnReasons`;
//   - Configuration changes and revisions: `returnReasons` is not
//     revision-bearing and is not part of `configRevision`;
//   - Audit action codes `program.return_reason_added`, `_updated`,
//     `_removed`.
//
// Fixtures: startMasterDataServer (real IAM, MDATA and SLA, a signed-in
// Administrator) with programs made through the real creates and activation
// (mdata-store-setup.js); the referenced-removal cases run on
// startSubmitServer (eval-submit-server.js: HAVEN and OTHER Active with the
// default list; driveTo 'returned' records `rating_too_low` on a
// `returned_for_rework` decision of a HAVEN evaluation through the real
// returnForRework action).
//
// Read where no design names more:
//   - `position` is a zero-based index into the list after the change, as
//     the field paths of a list (`returnReasons.0.code`) index from 0;
//   - in an action body the paths are `code`, `label` and `status`;
//     `409 DUPLICATE_KEY` carries `details.collection` `programs` and
//     `details.key` `returnReasons.code` or `returnReasons.label`, as the
//     program create reports it;
//   - every refused action changes nothing and writes no audit event.
//
// The soft-deleted half of MDATA-RTN-016: a valid store never holds a
// soft-deleted evaluation with review decisions (EVAL invariant 5: only a
// never-submitted draft is deleted, and its commit check refuses the edit),
// so that test edits the store file of a first server and loads it into a
// second.
//
// Test data only: every code and label below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createRecurRecorder, driveTo, evalComponent, havenContent, startSubmitServer, SUBMIT_ACCOUNTS } from '../../helpers/server/eval-submit-server.js';
import { activateProgram, createProgram, createRubric, startFromDocument } from '../../helpers/server/mdata-store-setup.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const HAVEN = 'HAVEN';

const DEFAULT_CODES = Object.freeze([
  'rating_too_high',
  'rating_too_low',
  'evidence_missing',
  'flag_wrong_or_missing',
  'na_misapplied',
  'rubric_ambiguous',
  'encounter_details_wrong',
]);

afterEach(async () => {
  await closeAllTestServers();
});

function stored(server, programCode = HAVEN) {
  return server.repo.get('programs', programCode);
}

function codes(server, programCode = HAVEN) {
  return stored(server, programCode).returnReasons.map((r) => r.code);
}

function entry(server, code, programCode = HAVEN) {
  return stored(server, programCode).returnReasons.find((r) => r.code === code);
}

/** POST /api/programs/:programCode/actions/<name> with the stored version as baseVersion. */
function act(server, name, body, { programCode = HAVEN, client = server.client } = {}) {
  return client.action('programs', programCode, name, { baseVersion: stored(server, programCode).version, ...body });
}

async function expectApplied(server, name, body, opts = {}) {
  const res = await act(server, name, body, opts);
  expectActionEnvelope(res, { primary: { collection: 'programs', id: opts.programCode ?? HAVEN } });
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

/** A complete program (one rubric weighted 100, one encounter type), activated; `returnReasons` as given or the default list. */
async function activeProgram(server, { programCode = HAVEN, returnReasons } = {}) {
  const rubric = await createRubric(server.client, { name: `${programCode} overall quality` });
  const created = await createProgram(server.client, {
    programCode,
    name: programCode === HAVEN ? 'Haven' : `Program ${programCode}`,
    rubrics: [{ rubricCode: rubric.code, weight: 100 }],
    encounterTypes: [{ label: 'Inbound call' }],
    ...(returnReasons ? { returnReasons } : {}),
  });
  return activateProgram(server.client, programCode, created.version);
}

async function activeHaven(opts) {
  const server = await startMasterDataServer();
  await activeProgram(server, opts);
  return server;
}

const THREE = Object.freeze([
  { code: 'tone_concern', label: 'Tone concern' },
  { code: 'script_skipped', label: 'Script skipped' },
  { code: 'evidence_missing', label: 'Evidence missing' },
]);

function auditActions(server, res) {
  const all = server.repo.list('auditEvents', {});
  return res.body.meta.auditEventIds.map((id) => all.find((e) => e.id === id)?.action);
}

describe('addReturnReason', () => {
  // @spec MDATA-WRITE-019, MDATA-RTN-004
  it('adds an Active entry with the code trimmed and lower-cased and returns the updated program', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    const res = await expectApplied(server, 'addReturnReason', { code: '  Wrong_Queue ', label: 'Wrong queue' });
    expect(entry(server, 'wrong_queue')).toEqual({ code: 'wrong_queue', label: 'Wrong queue', status: 'active' });
    expect(codes(server)).not.toContain('  Wrong_Queue ');
    expect(res.body.data.returnReasons).toEqual(stored(server).returnReasons);
  });

  // @spec MDATA-RTN-005
  it.each([
    ['one character', 'a'],
    ['41 characters', `r${'x'.repeat(40)}`],
    ['a leading digit', '1st_reason'],
    ['a leading underscore', '_reason'],
    ['a hyphen', 'wrong-queue'],
    ['an inner space', 'wrong queue'],
    ['an empty code', ''],
    ['only spaces', '   '],
  ])('rejects a code with %s at code', async (_what, code) => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'addReturnReason', { code, label: 'Wrong queue' }, { fields: ['code'] });
  });

  // @spec MDATA-RTN-005
  it('accepts codes of 2 and 40 characters with digits and underscores after the first letter', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    const forty = `r${'x'.repeat(39)}`;
    await expectApplied(server, 'addReturnReason', { code: 'ab', label: 'Two characters' });
    await expectApplied(server, 'addReturnReason', { code: forty, label: 'Forty characters' });
    await expectApplied(server, 'addReturnReason', { code: 'Step_2_Missed', label: 'Step two missed' });
    expect(codes(server).slice(3)).toEqual(['ab', forty, 'step_2_missed']);
  });

  // @spec MDATA-RTN-006, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY at code for a code equal after trimming and lower-casing', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'addReturnReason', { code: ' TONE_CONCERN ', label: 'Tone issue' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['code'],
      details: { collection: 'programs', key: 'returnReasons.code' },
    });
  });

  // @spec MDATA-RTN-006, MDATA-ERR-005
  it('answers 422 listing code and label when a duplicate code meets an invalid label', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    const error = await expectRefused(server, 'addReturnReason', { code: 'tone_concern', label: '' }, {
      fields: ['code', 'label'],
      details: { collection: 'programs' },
    });
    expect(error.details.key).toBeDefined();
  });

  // @spec MDATA-RTN-006
  it('accepts the code of a removed entry again', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectApplied(server, 'removeReturnReason', { code: 'script_skipped' });
    await expectApplied(server, 'addReturnReason', { code: 'script_skipped', label: 'Script not followed' });
    expect(entry(server, 'script_skipped')).toEqual({ code: 'script_skipped', label: 'Script not followed', status: 'active' });
  });

  // @spec MDATA-RTN-007
  it('rejects an empty and a 61-character label at label, and accepts 60 characters', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'addReturnReason', { code: 'wrong_queue', label: '' }, { fields: ['label'] });
    await expectRefused(server, 'addReturnReason', { code: 'wrong_queue', label: 'L'.repeat(61) }, { fields: ['label'] });
    await expectApplied(server, 'addReturnReason', { code: 'wrong_queue', label: 'L'.repeat(60) });
    expect(entry(server, 'wrong_queue').label).toBe('L'.repeat(60));
  });

  // @spec MDATA-RTN-008, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY at label for a label equal case-insensitively after collapsing whitespace, Inactive entries included', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'addReturnReason', { code: 'tone_issue', label: '  tone   CONCERN ' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['label'],
      details: { collection: 'programs', key: 'returnReasons.label' },
    });
    await expectApplied(server, 'updateReturnReason', { code: 'script_skipped', status: 'inactive' });
    await expectRefused(server, 'addReturnReason', { code: 'script_missed', label: 'SCRIPT skipped' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['label'],
    });
  });

  // @spec MDATA-RTN-009
  it('rejects the 31st entry at returnReasons and accepts the 30th', async () => {
    const server = await activeHaven({
      returnReasons: Array.from({ length: 29 }, (_, i) => ({ code: `reason_${i + 1}`, label: `Reason ${i + 1}` })),
    });
    await expectApplied(server, 'addReturnReason', { code: 'reason_30', label: 'Reason 30' });
    expect(stored(server).returnReasons).toHaveLength(30);
    await expectRefused(server, 'addReturnReason', { code: 'reason_31', label: 'Reason 31' }, { fields: ['returnReasons'] });
  });

  // @spec MDATA-RTN-013
  it('places the new entry at the given position', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectApplied(server, 'addReturnReason', { code: 'wrong_queue', label: 'Wrong queue', position: 0 });
    expect(codes(server)).toEqual(['wrong_queue', 'tone_concern', 'script_skipped', 'evidence_missing']);
    await expectApplied(server, 'addReturnReason', { code: 'late_callback', label: 'Late callback', position: 2 });
    expect(codes(server)).toEqual(['wrong_queue', 'tone_concern', 'late_callback', 'script_skipped', 'evidence_missing']);
  });
});

describe('updateReturnReason', () => {
  // @spec MDATA-RTN-012, MDATA-WRITE-019
  it('keeps the code when the label, the status or the position changes', async () => {
    const server = await activeHaven({ returnReasons: THREE });

    await expectApplied(server, 'updateReturnReason', { code: 'script_skipped', label: 'Script not followed' });
    expect(stored(server).returnReasons[1]).toEqual({ code: 'script_skipped', label: 'Script not followed', status: 'active' });

    await expectApplied(server, 'updateReturnReason', { code: 'script_skipped', status: 'inactive' });
    expect(stored(server).returnReasons[1]).toEqual({ code: 'script_skipped', label: 'Script not followed', status: 'inactive' });

    await expectApplied(server, 'updateReturnReason', { code: 'script_skipped', position: 0 });
    expect(stored(server).returnReasons[0]).toEqual({ code: 'script_skipped', label: 'Script not followed', status: 'inactive' });
    expect(codes(server)).toEqual(['script_skipped', 'tone_concern', 'evidence_missing']);
  });

  // @spec MDATA-RTN-013
  it('moves the entry to the given position and keeps the order of the others', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', position: 2 });
    expect(codes(server)).toEqual(['script_skipped', 'evidence_missing', 'tone_concern']);
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', position: 1 });
    expect(codes(server)).toEqual(['script_skipped', 'tone_concern', 'evidence_missing']);
  });

  // @spec MDATA-RTN-007
  it('rejects an empty and a 61-character label at label', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'updateReturnReason', { code: 'tone_concern', label: '' }, { fields: ['label'] });
    await expectRefused(server, 'updateReturnReason', { code: 'tone_concern', label: 'L'.repeat(61) }, { fields: ['label'] });
  });

  // @spec MDATA-RTN-008, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY for another entry\'s label and accepts a new spelling of the entry\'s own label', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'updateReturnReason', { code: 'tone_concern', label: 'evidence   MISSING' }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['label'],
      details: { collection: 'programs', key: 'returnReasons.label' },
    });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', label: 'TONE concern' });
    expect(entry(server, 'tone_concern').label).toBe('TONE concern');
  });

  // @spec MDATA-RTN-014
  it('refuses to deactivate the last Active entry of an Active program at status, and allows it while another stays Active', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', status: 'inactive' });
    await expectApplied(server, 'updateReturnReason', { code: 'script_skipped', status: 'inactive' });
    await expectRefused(server, 'updateReturnReason', { code: 'evidence_missing', status: 'inactive' }, { fields: ['status'] });
    expect(entry(server, 'evidence_missing').status).toBe('active');
  });

  // @spec MDATA-RTN-015
  it.each([['archived'], ['INACTIVE'], [''], [null], [false]])('rejects status %j at status', async (status) => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'updateReturnReason', { code: 'tone_concern', status }, { fields: ['status'] });
  });

  // @spec MDATA-RTN-015
  it('accepts status inactive and then active', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', status: 'inactive' });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', status: 'active' });
    expect(entry(server, 'tone_concern').status).toBe('active');
  });
});

describe('removeReturnReason', () => {
  // @spec MDATA-RTN-018, MDATA-WRITE-019
  it('removes an unreferenced entry that is not the last Active one from the list', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    const res = await expectApplied(server, 'removeReturnReason', { code: 'script_skipped' });
    expect(codes(server)).toEqual(['tone_concern', 'evidence_missing']);
    expect(res.body.data.returnReasons).toEqual(stored(server).returnReasons);
  });

  // @spec MDATA-RTN-018
  it('removes an unreferenced Inactive entry', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', status: 'inactive' });
    await expectApplied(server, 'removeReturnReason', { code: 'tone_concern' });
    expect(codes(server)).toEqual(['script_skipped', 'evidence_missing']);
  });

  // @spec MDATA-RTN-017
  it('refuses to remove the last Active entry of an Active program at code, even beside an Inactive entry', async () => {
    const server = await activeHaven({ returnReasons: THREE.slice(0, 2) });
    await expectApplied(server, 'updateReturnReason', { code: 'script_skipped', status: 'inactive' });
    await expectRefused(server, 'removeReturnReason', { code: 'tone_concern' }, { fields: ['code'] });
  });
});

describe('removeReturnReason on a code a review decision recorded', () => {
  // @spec MDATA-RTN-016, MDATA-REF-008
  it('answers 409 ENTITY_REFERENCED "Deactivate it instead" for a code a returned_for_rework decision of the program recorded', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'returned', { content: havenContent(server.ids) });
    expect(server.evaluation(id).reviewDecisions.at(-1)).toMatchObject({ decision: 'returned_for_rework' });
    expect(server.evaluation(id).reviewDecisions.at(-1).returnReasonCodes.map((r) => r.code)).toEqual(['rating_too_low']);

    const admin = await server.client('admin');
    const error = await expectRefused(server, 'removeReturnReason', { code: 'rating_too_low' }, {
      status: 409,
      code: 'ENTITY_REFERENCED',
      client: admin,
    });
    expect(error.message).toContain('Deactivate it instead');
    expect(entry(server, 'rating_too_low')).toEqual({ code: 'rating_too_low', label: 'Rating too low', status: 'active' });
    // MDATA-REF-008: the refusal carries the referencing counts by kind, and no programCodes.
    expect(error.details.references.returnDecisions).toBeGreaterThanOrEqual(1);
    expect(error.details).not.toHaveProperty('programCodes');
  });

  // A soft-deleted evaluation's decisions still count (MDATA-FN-009 counts live and soft-deleted
  // records). EVAL's invariant 5 keeps a valid store from holding one, and its commit check refuses
  // the edit, so the case is built in the store file and loaded by a second server.
  // @spec MDATA-RTN-016
  it('answers 409 ENTITY_REFERENCED "Deactivate it instead" when the only decision recording the code is on a soft-deleted evaluation', async () => {
    const first = await startSubmitServer();
    const { id } = await driveTo(first, 'returned', { content: havenContent(first.ids) });
    const document = await readStoreFile(first.dataPath);
    const nowIso = first.clock.nowIso();
    await first.close();
    const evaluation = document.evaluations.find((e) => e.id === id);
    expect(evaluation.reviewDecisions.at(-1).returnReasonCodes.map((r) => r.code)).toEqual(['rating_too_low']);
    evaluation.deleted = { atIso: nowIso, byUserId: SUBMIT_ACCOUNTS.admin.id, reason: 'Store edit for the soft-deleted decision case.' };

    const server = await startFromDocument(document, {
      accounts: Object.values(SUBMIT_ACCOUNTS),
      extraComponents: [evalComponent, createRecurRecorder()],
      clock: createManualClock(nowIso),
      signInAs: 'admin',
    });
    expect(server.repo.get('evaluations', id).deleted).not.toBeNull();

    const error = await expectRefused(server, 'removeReturnReason', { code: 'rating_too_low' }, { status: 409, code: 'ENTITY_REFERENCED' });
    expect(error.message).toContain('Deactivate it instead');
    expect(error.details.references.returnDecisions).toBe(1);
  });

  // @spec MDATA-RTN-016, MDATA-RTN-018
  it('removes an unrecorded code of the same program and the same code in another program', async () => {
    const server = await startSubmitServer();
    await driveTo(server, 'returned', { content: havenContent(server.ids) });
    const admin = await server.client('admin');

    await expectApplied(server, 'removeReturnReason', { code: 'na_misapplied' }, { client: admin });
    expect(codes(server)).toEqual(DEFAULT_CODES.filter((c) => c !== 'na_misapplied'));

    await expectApplied(server, 'removeReturnReason', { code: 'rating_too_low' }, { client: admin, programCode: 'OTHER' });
    expect(codes(server, 'OTHER')).toEqual(DEFAULT_CODES.filter((c) => c !== 'rating_too_low'));
  });
});

describe('return reasons on an Inactive program', () => {
  // @spec MDATA-RTN-022
  it('accepts add, deactivating every entry and removing the last Active entry of an incomplete Inactive program', async () => {
    const server = await startMasterDataServer();
    await createProgram(server.client, { programCode: HAVEN, name: 'Haven', returnReasons: THREE.slice(0, 2) });
    expect(stored(server)).toMatchObject({ status: 'inactive', rubrics: [] });

    await expectApplied(server, 'addReturnReason', { code: 'wrong_queue', label: 'Wrong queue' });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', status: 'inactive' });
    await expectApplied(server, 'updateReturnReason', { code: 'wrong_queue', status: 'inactive' });
    await expectApplied(server, 'removeReturnReason', { code: 'script_skipped' });
    expect(stored(server).returnReasons).toEqual([
      { code: 'tone_concern', label: 'Tone concern', status: 'inactive' },
      { code: 'wrong_queue', label: 'Wrong queue', status: 'inactive' },
    ]);
    expect(stored(server).status).toBe('inactive');
  });

  // @spec MDATA-RTN-022, MDATA-RTN-016
  it('still applies the referential rule on an Inactive program: a recorded code is not removed', async () => {
    const server = await startSubmitServer();
    await driveTo(server, 'returned', { content: havenContent(server.ids) });
    const admin = await server.client('admin');
    const res = await admin.action('programs', HAVEN, 'deactivate', {
      baseVersion: stored(server).version,
      reason: 'Pausing the program for the test.',
      confirmOpenWork: true,
    });
    expectActionEnvelope(res, { primary: { collection: 'programs', id: HAVEN } });
    expect(stored(server).status).toBe('inactive');

    const error = await expectRefused(server, 'removeReturnReason', { code: 'rating_too_low' }, { status: 409, code: 'ENTITY_REFERENCED', client: admin });
    expect(error.message).toContain('Deactivate it instead');
  });

  // @spec MDATA-RTN-022
  it('still applies the field and uniqueness rules on an Inactive program', async () => {
    const server = await startMasterDataServer();
    await createProgram(server.client, { programCode: HAVEN, name: 'Haven', returnReasons: THREE });
    await expectRefused(server, 'addReturnReason', { code: '1bad', label: 'Bad code' }, { fields: ['code'] });
    await expectRefused(server, 'addReturnReason', { code: 'tone_concern', label: 'Tone issue' }, { status: 409, code: 'DUPLICATE_KEY', fields: ['code'] });
    await expectRefused(server, 'updateReturnReason', { code: 'tone_concern', status: 'retired' }, { fields: ['status'] });
  });
});

describe('program update never carries returnReasons', () => {
  // @spec MDATA-RTN-020
  it('rejects an update body with returnReasons at returnReasons and applies none of the body', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    await expectRefused(server, 'update', {
      description: 'A fictional navigation program.',
      returnReasons: [{ code: 'wrong_queue', label: 'Wrong queue' }],
    }, { fields: ['returnReasons'] });
    expect(codes(server)).toEqual(THREE.map((r) => r.code));
  });
});

describe('revision, configRevision and audit of return reason changes', () => {
  async function configRevision(server) {
    const res = await server.client.query('programs', 'draftConfig', { programCode: HAVEN });
    expect(res.status).toBe(200);
    return res.body.data.configRevision;
  }

  // @spec MDATA-RTN-019, MDATA-REV-002
  it('leaves revision and configRevision unchanged through add, update and remove while version moves', async () => {
    const server = await activeHaven({ returnReasons: THREE });
    const { revision, version } = stored(server);
    const cfg = await configRevision(server);

    await expectApplied(server, 'addReturnReason', { code: 'wrong_queue', label: 'Wrong queue', position: 0 });
    await expectApplied(server, 'updateReturnReason', { code: 'wrong_queue', label: 'Routed to wrong queue', position: 3 });
    await expectApplied(server, 'updateReturnReason', { code: 'tone_concern', status: 'inactive' });
    await expectApplied(server, 'removeReturnReason', { code: 'tone_concern' });

    expect(stored(server).revision).toBe(revision);
    expect(stored(server).version).toBe(version + 4);
    expect(await configRevision(server)).toBe(cfg);
  });

  // @spec MDATA-AUDIT-009
  it('writes program.return_reason_added, program.return_reason_updated and program.return_reason_removed', async () => {
    const server = await activeHaven({ returnReasons: THREE });

    const added = await expectApplied(server, 'addReturnReason', { code: 'wrong_queue', label: 'Wrong queue' });
    expect(auditActions(server, added)).toEqual(['program.return_reason_added']);

    const updated = await expectApplied(server, 'updateReturnReason', { code: 'wrong_queue', label: 'Routed to wrong queue' });
    expect(auditActions(server, updated)).toEqual(['program.return_reason_updated']);

    const removed = await expectApplied(server, 'removeReturnReason', { code: 'wrong_queue' });
    expect(auditActions(server, removed)).toEqual(['program.return_reason_removed']);

    for (const res of [added, updated, removed]) {
      const event = server.repo.list('auditEvents', {}).find((e) => e.id === res.body.meta.auditEventIds[0]);
      expect(event.programCode).toBe(HAVEN);
    }
  });
});
