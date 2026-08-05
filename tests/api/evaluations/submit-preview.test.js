// @vitest-environment node
//
// API tests for the read-only pre-submission review
// `POST /api/evaluations/queries/submitPreview` (slice 4, sub-slice 4a, area
// A1): the merge of an unsaved `contentPatch` onto a stored draft or rework,
// the uncreated form, the whole response shape, every submit check reported
// in `fields` under the paths submit uses, `canSubmit`, the breach and
// duplicate inputs that do not affect it, the duplicate matches with
// `canOpen` (also while other fields fail), the null score of an unrated or
// all-N/A form, the masked MRN, `activeTime[]` left out, `activeSeconds`
// refused, the unedited-snippet rule, the `configRevision` of a draft and of
// a rework, and the `rework` field with `changedPaths`. Also the all-N/A and
// unedited-snippet rules at submit (the 2e carry-over of EVAL-SUBMIT-028 and
// EVAL-SNIP-003).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md: Endpoints,
// Submission and Pre-Submission Review (Pre-submission review: request,
// response `data`, rules; Duplicate-evaluation warning; Early duplicate
// check), the submit rules table (Rubric set as a whole; Rating 1 or 2 with
// an unedited `commentSnippet`), Live score preview (null score, never 0),
// Active-Time Measurement (the request input; Never projected) and Rework;
// docs/intent/master-data/master-data-design.md (Configuration revision,
// rule 5: a rework's revision is `configSnapshot.configRevision`); decisions
// G68 and G72 in docs/research/slice4/decisions-4.md (the query registered
// with `platform.query` in server/components/eval.js, its handler in
// server/services/evaluations/preview.js; the rework field built against a
// seeded returned evaluation).
//
// Each test starts a fresh server (tests/helpers/server/eval-submit-server.js,
// with the two stored snippets) at T0, Monday 2026-10-05 10:00 in New York.
// HAVEN rubrics L1 40, L2 30, L3 30 under the default bands; the default
// content rates L1 5, L2 5, L3 4 (score 94.0, meets_standard).
//
// Assumptions where no design fixes the detail:
//   - the query answers 200 with the preview as `data`, like every platform
//     query; the endpoint is called without an Idempotency-Key;
//   - `submitPreview` with the `evaluationId` of a draft the caller cannot
//     see answers 404 NOT_FOUND, as submit does (EVAL-SUBMIT-003);
//   - `duplicateMatches` and `changedPaths` order is not fixed, so entries
//     are compared sorted.
//
// Test data only: every name, MRN and comment below is fictional.
// Vitest project 'api' (node environment).

import { readFile } from 'node:fs/promises';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectNoEmDash } from '../../helpers/server/assertions.js';
import {
  CN_ONE_NAME,
  DEFAULT_MRN,
  DEFAULT_MRN_MASKED,
  driveTo,
  HOUR_MS,
  havenContent,
  makeOverdue,
  OVERALL_COMMENT,
  prepareSubmitStore,
  RETURN_REASON,
  RF04,
  RUBRIC_SNIPPET_CONTEXT,
  RUBRIC_SNIPPET_TEXT,
  SNIPPET_IDS,
  startSubmitServer,
  SUBMIT_ACCOUNTS,
} from '../../helpers/server/eval-submit-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PREVIEW_KEYS = [
  'attempt',
  'breachRequirement',
  'canSubmit',
  'completion',
  'configRevision',
  'duplicateMatches',
  'effectiveSeverity',
  'evaluationId',
  'fields',
  'flags',
  'header',
  'rework',
  'score',
  'scoreClassification',
  'version',
];

const SOURCE_REFERENCE = 'REC-TEST-2026-0042';
const ALL_NA_MESSAGE = 'Rate at least one rubric; all rubrics are N/A.';
const UNEDITED_MESSAGE = 'Edit the inserted text to describe this call.';
const NA_JUSTIFICATION = 'Not applicable to this call type.';
const REOPEN_REASON = 'Reopened to recheck the call details against the recording.';
const RUBRIC_SNIPPET = Object.freeze({ snippetId: SNIPPET_IDS.rubric, context: RUBRIC_SNIPPET_CONTEXT });
const RF04_SELECTION = Object.freeze({ evidenceTimestamp: '06:20', comment: 'A follow-up was needed and was not booked.' });

beforeAll(async () => {
  await prepareSubmitStore({ snippets: true });
});

afterEach(async () => {
  await closeAllTestServers();
});

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function byPath(a, b) {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** POST /api/evaluations/queries/submitPreview as an account; the raw response. */
async function preview(server, key, body) {
  return (await server.client(key)).query('evaluations', 'submitPreview', body);
}

/** The preview `data` of a 200 response (no em dash anywhere in the body). */
function previewData(res) {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expectNoEmDash(res.body);
  return res.body.data;
}

/** The stored state a read-only call must leave unchanged. */
async function storedState(server) {
  return {
    storeRev: server.repo.storeRev(),
    file: await readFile(server.dataPath, 'utf8'),
    evaluations: structuredClone(server.repo.list('evaluations', { includeDeleted: true })),
    auditEvents: server.repo.list('auditEvents', {}).length,
    notifications: server.notificationRequests().length,
  };
}

/** Runs `call` and asserts it wrote nothing (EVAL-API-006, EVAL-PREVIEW-002). */
async function expectWritesNothing(server, call) {
  const before = await storedState(server);
  const res = await call();
  expect(await storedState(server)).toEqual(before);
  return res;
}

/** The QAS's GET read of an evaluation (`data`). */
async function readAs(server, key, id) {
  const res = await (await server.client(key)).get(`/api/evaluations/${encodeURIComponent(id)}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
}

/** The header the preview gives HAVEN content built by havenContent with SOURCE_REFERENCE. */
function expectedHeader(server, overrides = {}) {
  return {
    programCode: 'HAVEN',
    careNavigatorId: server.ids.cn1,
    careNavigatorNameSnapshot: CN_ONE_NAME,
    mrnMasked: DEFAULT_MRN_MASKED,
    encounterTypeNameSnapshot: 'Outbound follow-up',
    encounterLocal: '2026-10-02T09:30',
    timezone: 'America/New_York',
    sourceReference: SOURCE_REFERENCE,
    ...overrides,
  };
}

/** Asserts that no form of the full default MRN appears in a response body (EVAL-VIS-017). */
function expectNoFullMrn(res) {
  const text = JSON.stringify(res.body);
  expect(text).not.toContain(DEFAULT_MRN);
  expect(text).not.toContain('MRN55121234');
  expect(text).not.toContain('5512');
}

describe('submitPreview on a stored draft', () => {
  // @spec EVAL-API-006, EVAL-PREVIEW-002, EVAL-PREVIEW-003, EVAL-PREVIEW-005, EVAL-PREVIEW-006, EVAL-PREVIEW-008, EVAL-PREVIEW-010, EVAL-VIS-017
  it('merges the unsaved patch onto the stored draft, returns the whole preview shape and writes nothing', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids, { sourceReference: SOURCE_REFERENCE }) });
    const stored = server.evaluation(id);
    const configRevision = await server.configRevision();
    const read = await readAs(server, 'qas', id);

    const res = await expectWritesNothing(server, () =>
      preview(server, 'qas', { evaluationId: id, contentPatch: { results: { L2: { rating: 3 } } } }),
    );

    const data = previewData(res);
    expect(Object.keys(data).sort()).toEqual(PREVIEW_KEYS);
    expect(data.evaluationId).toBe(id);
    expect(data.version).toBe(stored.version);
    expect(data.header).toEqual(expectedHeader(server));
    expect(data.completion).toEqual({ rated: 3, total: 3 });
    // L1 5, L2 3 (the unsaved patch), L3 4 under 40, 30, 30: (200 + 90 + 120) / 5 = 82.0, medium.
    expect(data.score).toBe(82);
    expect(data.scoreClassification).toBe('medium');
    expect(data.effectiveSeverity).toBe('medium');
    expect(data.flags).toEqual([]);
    expect(data.fields).toEqual({});
    expect(data.duplicateMatches).toEqual([]);
    expect(data.breachRequirement).toBeNull();
    expect(data.attempt).toEqual({
      stageType: read.activeAttempt.stageType,
      liveState: read.activeAttempt.liveState,
      deadlineIso: read.activeAttempt.deadlineIso,
    });
    expect(data.attempt.stageType).toBe('qas_submission');
    expect(data.configRevision).toBe(configRevision);
    expect(data.rework).toBeNull();
    expect(data.canSubmit).toBe(true);
    expectNoFullMrn(res);

    // The stored draft still holds the saved rating.
    expect(server.evaluation(id).content.results.L2.rating).toBe(5);
  });

  // @spec EVAL-PREVIEW-003, EVAL-PREVIEW-006, EVAL-VIS-017
  it('takes header fields from the patch over the stored content and masks the patched MRN', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids, { sourceReference: SOURCE_REFERENCE }) });

    const res = await preview(server, 'qas', {
      evaluationId: id,
      contentPatch: { mrn: 'MRN-7731-9046', careNavigatorId: server.ids.cn2, encounterTypeId: server.ids.ent2 },
    });

    const data = previewData(res);
    expect(data.header).toEqual(
      expectedHeader(server, {
        careNavigatorId: server.ids.cn2,
        careNavigatorNameSnapshot: 'Test Navigator Two',
        mrnMasked: '•••• 9046',
        encounterTypeNameSnapshot: 'Inbound call',
      }),
    );
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('MRN-7731-9046');
    expect(text).not.toContain('7731');
    expectNoFullMrn(res);
  });

  // @spec EVAL-PREVIEW-003
  it('answers 404 NOT_FOUND for a draft the caller cannot see and writes nothing', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    await server.client('qas2'); // signs in before the state is captured

    const res = await expectWritesNothing(server, () => preview(server, 'qas2', { evaluationId: id, contentPatch: {} }));

    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expectNoFullMrn(res);
  });
});

describe('submitPreview on an uncreated form', () => {
  // @spec EVAL-PREVIEW-004, EVAL-PREVIEW-005, EVAL-PREVIEW-006, EVAL-PREVIEW-008, EVAL-PREVIEW-017, EVAL-API-006, EVAL-VIS-017
  it('evaluates programCode and contentPatch with null evaluationId and version, and creates nothing', async () => {
    const server = await startSubmitServer({ snippets: true });
    const configRevision = await server.configRevision();
    const content = havenContent(server.ids, {
      sourceReference: SOURCE_REFERENCE,
      flags: { 'RF-04': { ...RF04_SELECTION } },
      overallComment: OVERALL_COMMENT,
    });

    const res = await expectWritesNothing(server, () => preview(server, 'qas', { programCode: 'HAVEN', contentPatch: content }));

    const data = previewData(res);
    expect(Object.keys(data).sort()).toEqual(PREVIEW_KEYS);
    expect(data.evaluationId).toBeNull();
    expect(data.version).toBeNull();
    expect(data.header).toEqual(expectedHeader(server));
    expect(data.completion).toEqual({ rated: 3, total: 3 });
    expect(data.score).toBe(94);
    expect(data.scoreClassification).toBe('meets_standard');
    expect(data.effectiveSeverity).toBe('high');
    expect(data.flags).toEqual([{ code: 'RF-04', kind: 'red_flag', severity: 'high', nameSnapshot: RF04.name }]);
    expect(data.fields).toEqual({});
    expect(data.duplicateMatches).toEqual([]);
    expect(data.breachRequirement).toBeNull();
    expect(data.attempt).toBeNull();
    expect(data.configRevision).toBe(configRevision);
    expect(data.rework).toBeNull();
    expect(data.canSubmit).toBe(true);
    expect(server.repo.list('evaluations', { includeDeleted: true })).toHaveLength(0);
    expectNoFullMrn(res);
  });
});

describe('refusals in the order submit gives them', () => {
  /** The submit refusal of the same record, for comparison with the preview's. */
  async function submitRefusal(server, key, id) {
    const configRevision = await server.configRevision();
    return expectErrorEnvelope(await server.act(key, id, 'submit', { configRevision }));
  }

  /** Error details without the per-request `requestId`. */
  function withoutRequestId({ requestId, ...details }) {
    expect(typeof requestId).toBe('string');
    return details;
  }

  /** The preview of a stored record as `key`, asserted to write nothing. */
  async function refusedPreview(server, key, body) {
    await server.client(key); // signs in before the state is captured
    return expectWritesNothing(server, () => preview(server, key, body));
  }

  // @spec EVAL-PREVIEW-002
  it('answers 403 FORBIDDEN with details.action evaluations.submitPreview to a role without submit, as submit refuses it', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'submitted', { content: havenContent(server.ids) });

    const res = await refusedPreview(server, 'qaLead', { evaluationId: id, contentPatch: {} });

    const error = expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
    expect(error.details.action).toBe('evaluations.submitPreview');
    const submitted = await submitRefusal(server, 'qaLead', id);
    expect([submitted.code, submitted.fields]).toEqual([error.code, error.fields]);
  });

  // An Administrator sees every draft but holds no evaluation.author. NOT_CURRENT_OWNER needs a visible QAS-stage record
  // whose stage another user owns; reassignment moves the assigned QAS (and so visibility) with the stage, so no action sequence reaches it.
  // @spec EVAL-PREVIEW-002
  it('answers 403 FORBIDDEN with details.action evaluations.submitPreview to an Administrator on a visible draft, as submit refuses it', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });

    const res = await refusedPreview(server, 'admin', { evaluationId: id, contentPatch: {} });

    const error = expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
    expect(error.details.action).toBe('evaluations.submitPreview');
    const submitted = await submitRefusal(server, 'admin', id);
    expect([submitted.code, submitted.fields]).toEqual([error.code, error.fields]);
  });

  // @spec EVAL-PREVIEW-002
  it('answers 409 INVALID_TRANSITION for a submitted evaluation and a deleted draft, as submit does', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id: submittedId } = await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    const { id: deletedId } = await driveTo(server, 'draft', { content: havenContent(server.ids, { mrn: 'MRN-9034-5521' }) });
    expectActionEnvelope(await server.act('qas', deletedId, 'deleteDraft', {}), { primary: { id: deletedId } });
    expect(server.evaluation(deletedId).deleted).not.toBeNull();

    for (const id of [submittedId, deletedId]) {
      const res = await refusedPreview(server, 'qas', { evaluationId: id, contentPatch: {} });
      const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
      const submitted = await submitRefusal(server, 'qas', id);
      expect([submitted.code, submitted.fields, withoutRequestId(submitted.details)]).toEqual([error.code, error.fields, withoutRequestId(error.details)]);
    }
  });

  // @spec EVAL-PREVIEW-002
  it('answers 422 at programCode for a missing or mismatched program, and for an unknown, inactive or unassigned one with the message create gives', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const content = havenContent(server.ids);

    const missing = await refusedPreview(server, 'qas', { contentPatch: content });
    expectErrorEnvelope(missing, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });

    const mismatched = await refusedPreview(server, 'qas', { evaluationId: id, programCode: 'OTHER', contentPatch: {} });
    expectErrorEnvelope(mismatched, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });

    // OTHER is active but not among the QAS's programs; NOPE does not exist.
    for (const programCode of ['NOPE', 'OTHER']) {
      const res = await refusedPreview(server, 'qas', { programCode, contentPatch: content });
      const created = await server.create('qas', { programCode, content, submit: true, configRevision: 'any' });
      const createError = expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: createError.fields });
    }

    await server.editRecord('programs', 'HAVEN', (program) => ({ ...program, status: 'inactive' }));
    const inactive = await refusedPreview(server, 'qas', { programCode: 'HAVEN', contentPatch: content });
    const created = await server.create('qas', { programCode: 'HAVEN', content, submit: true, configRevision: 'any' });
    const createError = expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });
    expectErrorEnvelope(inactive, { status: 422, code: 'VALIDATION_FAILED', fields: createError.fields });
  });
});

describe('save-time problems of the unsaved patch', () => {
  // @spec EVAL-PREVIEW-007
  it('reports an unknown rubric, a flag not offered and an ineligible Care Navigator in fields with the messages update gives, merged with the submit errors', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    await server.editRecord('careNavigators', server.ids.cn2, (cn) => ({ ...cn, status: 'inactive' }));
    const patch = {
      careNavigatorId: server.ids.cn2,
      results: { ZZ: { rating: 4 }, L2: { rating: 1 } },
      flags: { 'RF-99': { evidenceTimestamp: '01:00', comment: 'A flag outside the configuration.' } },
    };

    const data = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: patch }));

    const updated = await server.act('qas', id, 'update', { content: patch });
    const saveError = expectErrorEnvelope(updated, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(saveError.fields).sort()).toEqual(['content.careNavigatorId', 'content.flags.RF-99', 'content.results.ZZ']);
    expect(data.fields).toMatchObject(saveError.fields);
    expect(data.fields).toHaveProperty('content.results.L2.comment');
    expect(data.canSubmit).toBe(false);
  });

  // @spec EVAL-PREVIEW-007, EVAL-PREVIEW-004
  it('reports for an uncreated form the same save-time and submit problems a create with submit reports', async () => {
    const server = await startSubmitServer({ snippets: true });
    const configRevision = await server.configRevision();
    await server.editRecord('careNavigators', server.ids.cn2, (cn) => ({ ...cn, status: 'inactive' }));
    const content = havenContent(server.ids, {
      careNavigatorId: server.ids.cn2,
      results: { ZZ: { rating: 4 }, L1: { rating: 5 }, L2: { rating: 1 }, L3: { rating: 4 } },
      flags: { 'RF-99': { evidenceTimestamp: '01:00', comment: 'A flag outside the configuration.' } },
    });

    const data = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: content }));

    const created = await server.create('qas', { programCode: 'HAVEN', content, submit: true, configRevision });
    const error = expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED' });
    expect(error.fields).toHaveProperty('content.results.ZZ');
    expect(error.fields).toHaveProperty('content.flags.RF-99');
    expect(error.fields).toHaveProperty('content.careNavigatorId');
    expect(error.fields).toHaveProperty('content.results.L2.comment');
    expect(data.fields).toEqual(error.fields);
    expect(data.canSubmit).toBe(false);
  });
});

describe('submit checks in the preview', () => {
  // @spec EVAL-PREVIEW-002, EVAL-PREVIEW-004, EVAL-PREVIEW-007, EVAL-PREVIEW-010
  it('reports for an uncreated form exactly the failing paths and messages a create with submit reports, with canSubmit false', async () => {
    const server = await startSubmitServer({ snippets: true });
    const configRevision = await server.configRevision();
    const content = havenContent(server.ids, {
      mrn: '   ',
      results: { L1: { rating: 2 }, L3: { rating: 4 } },
    });

    const data = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: content }));
    const submitted = await server.create('qas', { programCode: 'HAVEN', content, submit: true, configRevision });

    const error = expectErrorEnvelope(submitted, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields).length).toBeGreaterThan(0);
    expect(error.fields).toHaveProperty('content.mrn');
    expect(error.fields).toHaveProperty('content.results.L1.comment');
    expect(error.fields).toHaveProperty('content.results.L1.evidenceTimestamp');
    expect(data.fields).toEqual(error.fields);
    expect(data.completion).toEqual({ rated: 2, total: 3 });
    expect(data.canSubmit).toBe(false);
  });

  // @spec EVAL-PREVIEW-002, EVAL-PREVIEW-003, EVAL-PREVIEW-007, EVAL-PREVIEW-010
  it('reports for a draft with an unsaved patch the same fields that submit reports once that patch is saved', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const configRevision = await server.configRevision();
    const patch = { results: { L2: { rating: 1 }, L3: { rating: 'na' } } };

    const data = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: patch }));

    const saved = await server.act('qas', id, 'update', { content: patch });
    expectActionEnvelope(saved, { primary: { id } });
    const submitted = await server.act('qas', id, 'submit', { configRevision });
    const error = expectErrorEnvelope(submitted, { status: 422, code: 'VALIDATION_FAILED' });
    expect(error.fields).toHaveProperty('content.results.L2.comment');
    expect(error.fields).toHaveProperty('content.results.L3.naJustification');
    expect(data.fields).toEqual(error.fields);
    expect(data.canSubmit).toBe(false);
  });

  // @spec EVAL-PREVIEW-010, EVAL-PREVIEW-017, EVAL-PREVIEW-005
  it('keeps canSubmit true with empty fields while breach documentation and a duplicate acknowledgement are still to collect', async () => {
    const server = await startSubmitServer({ snippets: true });
    const own = await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const { attempt } = makeOverdue(server, id);
    const categories = server
      .breachCategories('HAVEN')
      .map(({ id: categoryId, label, order, kind }) => ({ id: categoryId, label, order, kind }));
    expect(categories.length).toBeGreaterThan(0);

    const data = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: {} }));

    expect(data.fields).toEqual({});
    expect(data.canSubmit).toBe(true);
    expect(data.breachRequirement).toEqual({
      attemptId: attempt.id,
      stageType: 'qas_submission',
      deadlineIso: attempt.deadlineIso,
      categories,
    });
    expect(data.attempt).toMatchObject({ stageType: 'qas_submission', deadlineIso: attempt.deadlineIso });
    expect(data.duplicateMatches).toEqual([
      { id: own.id, status: 'submitted', mrnMasked: DEFAULT_MRN_MASKED, qasNameSnapshot: SUBMIT_ACCOUNTS.qas.name, canOpen: true },
    ]);
  });
});

describe('duplicate matches in the preview', () => {
  /** own (submitted by the QAS) and other (a draft of the second QAS) share the default key. */
  async function buildMatches(server) {
    const own = await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    await driveTo(server, 'submitted', { content: havenContent(server.ids, { mrn: 'MRN-9034-5521' }) });
    const other = await driveTo(server, 'draft', { content: havenContent(server.ids), authorKey: 'qas2' });
    return [
      { id: own.id, status: 'submitted', mrnMasked: DEFAULT_MRN_MASKED, qasNameSnapshot: SUBMIT_ACCOUNTS.qas.name, canOpen: true },
      { id: other.id, status: 'draft', mrnMasked: DEFAULT_MRN_MASKED, qasNameSnapshot: SUBMIT_ACCOUNTS.qas2.name, canOpen: false },
    ].sort(byId);
  }

  // @spec EVAL-PREVIEW-017, EVAL-DUP-009, EVAL-VIS-017
  it('lists each match as { id, status, mrnMasked, qasNameSnapshot, canOpen } with canOpen from the caller visibility, excluding the previewed draft', async () => {
    const server = await startSubmitServer({ snippets: true });
    const matches = await buildMatches(server);
    const subject = await driveTo(server, 'draft', { content: havenContent(server.ids) });

    const uncreated = await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: havenContent(server.ids) });
    const draft = await preview(server, 'qas', { evaluationId: subject.id, contentPatch: {} });

    // The uncreated form has no record to exclude, so the subject draft (same key, created first) is one of its matches.
    const subjectMatch = { id: subject.id, status: 'draft', mrnMasked: DEFAULT_MRN_MASKED, qasNameSnapshot: SUBMIT_ACCOUNTS.qas.name, canOpen: true };
    expect([...previewData(uncreated).duplicateMatches].sort(byId)).toEqual([...matches, subjectMatch].sort(byId));
    const draftMatches = [...previewData(draft).duplicateMatches].sort(byId);
    expect(draftMatches).toEqual(matches);
    expect(draftMatches.map((m) => m.id)).not.toContain(subject.id);
    expectNoFullMrn(uncreated);
    expectNoFullMrn(draft);
  });

  // @spec EVAL-PREVIEW-020, EVAL-PREVIEW-010
  it('computes duplicateMatches once the key is complete whatever other fields fail', async () => {
    const server = await startSubmitServer({ snippets: true });
    const matches = await buildMatches(server);

    const content = havenContent(server.ids, { results: {}, encounterTypeId: null });
    const data = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: content }));

    expect(Object.keys(data.fields).length).toBeGreaterThan(0);
    expect(data.canSubmit).toBe(false);
    expect([...data.duplicateMatches].sort(byId)).toEqual(matches);
  });

  // @spec EVAL-PREVIEW-020
  it('returns duplicateMatches empty while the key lacks the Care Navigator, the MRN or the encounter date-time', async () => {
    const server = await startSubmitServer({ snippets: true });
    await buildMatches(server);
    const { encounterLocal, ...withoutEncounter } = havenContent(server.ids);
    expect(encounterLocal).toBe('2026-10-02T09:30');

    const incomplete = [
      havenContent(server.ids, { careNavigatorId: null }),
      havenContent(server.ids, { mrn: '   ' }),
      havenContent(server.ids, { mrn: null }),
      withoutEncounter,
    ];
    for (const contentPatch of incomplete) {
      const data = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch }));
      expect(data.duplicateMatches).toEqual([]);
    }
  });

  // Read where the design names no more: a valid encounter date-time is a real one (EVAL design, Decisions row "Duplicate key in the preview").
  // @spec EVAL-PREVIEW-020
  it('returns duplicateMatches empty while the encounter date-time is not a real one', async () => {
    const server = await startSubmitServer({ snippets: true });
    await buildMatches(server);

    for (const encounterLocal of ['2026-10-02T09:30:45', '2026-10-02T09:30Z', '2026-02-30T09:30']) {
      const data = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: havenContent(server.ids, { encounterLocal }) }));
      expect(data.fields['content.encounterLocal']).toBe('Enter a real date and time for the encounter.');
      expect(data.duplicateMatches).toEqual([]);
    }
  });
});

describe('the score of an unrated or all-N/A form', () => {
  // @spec EVAL-PREVIEW-021
  it('returns score and scoreClassification null, not 0 and critical, while no rubric is rated 1 to 5', async () => {
    const server = await startSubmitServer({ snippets: true });

    const unrated = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: havenContent(server.ids, { results: {} }) }));
    expect(unrated.score).toBeNull();
    expect(unrated.scoreClassification).toBeNull();
    expect(unrated.completion).toEqual({ rated: 0, total: 3 });

    const allNa = havenContent(server.ids, {
      results: {
        L1: { rating: 'na', naJustification: NA_JUSTIFICATION },
        L2: { rating: 'na', naJustification: NA_JUSTIFICATION },
        L3: { rating: 'na', naJustification: NA_JUSTIFICATION },
      },
    });
    const na = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: allNa }));
    expect(na.score).toBeNull();
    expect(na.scoreClassification).toBeNull();
    expect(na.effectiveSeverity).not.toBe('critical');
  });

  // @spec EVAL-SUBMIT-028, EVAL-PREVIEW-007, EVAL-PREVIEW-021
  it('reports "Rate at least one rubric; all rubrics are N/A." on content.results in the preview, at create with submit and at submit, and stores no null score', async () => {
    const server = await startSubmitServer({ snippets: true });
    const configRevision = await server.configRevision();
    const allNa = havenContent(server.ids, {
      results: {
        L1: { rating: 'na', naJustification: NA_JUSTIFICATION },
        L2: { rating: 'na', naJustification: NA_JUSTIFICATION },
        L3: { rating: 'na', naJustification: NA_JUSTIFICATION },
      },
    });

    const data = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: allNa }));
    expect(data.fields).toEqual({ 'content.results': ALL_NA_MESSAGE });
    expect(data.canSubmit).toBe(false);

    const created = await server.create('qas', { programCode: 'HAVEN', content: allNa, submit: true, configRevision });
    expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED', fields: { 'content.results': ALL_NA_MESSAGE } });
    expect(server.repo.list('evaluations', { includeDeleted: true })).toHaveLength(0);

    const { id } = await driveTo(server, 'draft', { content: allNa });
    const submitted = await server.act('qas', id, 'submit', { configRevision });
    expectErrorEnvelope(submitted, { status: 422, code: 'VALIDATION_FAILED', fields: { 'content.results': ALL_NA_MESSAGE } });
    expect(server.evaluation(id)).toMatchObject({ status: 'draft', score: null, versions: [] });
  });
});

describe('activeSeconds and activeTime', () => {
  // @spec EVAL-ACTIVE-002
  it('refuses activeSeconds on submitPreview with 422 VALIDATION_FAILED on activeSeconds and writes nothing', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });

    const forDraft = await expectWritesNothing(server, () => preview(server, 'qas', { evaluationId: id, contentPatch: {}, activeSeconds: 60 }));
    expectErrorEnvelope(forDraft, { status: 422, code: 'VALIDATION_FAILED', fields: ['activeSeconds'] });

    const forNew = await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: havenContent(server.ids), activeSeconds: 0 });
    expectErrorEnvelope(forNew, { status: 422, code: 'VALIDATION_FAILED', fields: ['activeSeconds'] });
  });

  // The store refuses a body that fails the shared request schema (evaluationRequestSchemas), as the client does before sending.
  // @spec EVAL-ACTIVE-002, DATA-DOMAIN-015
  it('refuses a bad or misplaced activeSeconds at the body schema step, before visibility, state and ownership, and writes nothing', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const { id: submittedId } = await driveTo(server, 'submitted', { content: havenContent(server.ids, { mrn: 'MRN-9034-5521' }) });
    const baseVersion = server.evaluation(submittedId).version;
    for (const key of ['qas', 'qas2', 'qaLead', 'admin']) await server.client(key);

    const requests = [
      ['update -1', () => server.act('qas', id, 'update', { content: {}, activeSeconds: -1 })],
      ['update 28801', () => server.act('qas', id, 'update', { content: {}, activeSeconds: 28801 })],
      ['update 1.5', () => server.act('qas', id, 'update', { content: {}, activeSeconds: 1.5 })],
      ['deleteDraft (not listed)', () => server.act('qas', id, 'deleteDraft', { activeSeconds: 0 })],
      ['adminReopen of a draft (not listed)', () => server.act('admin', id, 'adminReopen', { destination: 'qas_rework', reason: REOPEN_REASON, activeSeconds: 0 })],
      [
        'bulkAcceptCoaching (bulk)',
        async () => (await server.client('qaLead')).bulk('evaluations', 'bulkAcceptCoaching', { items: [{ id: submittedId, baseVersion }], activeSeconds: 0 }),
      ],
      ['submitPreview of a draft the caller cannot see', () => preview(server, 'qas2', { evaluationId: id, contentPatch: {}, activeSeconds: 60 })],
    ];
    for (const [label, call] of requests) {
      const res = await expectWritesNothing(server, call);
      expect(res.status, label).toBe(422);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['activeSeconds'] });
    }
  }, 60_000);

  // @spec EVAL-ACTIVE-010
  it('leaves activeTime out of the preview of a draft that has recorded active time', async () => {
    const server = await startSubmitServer({ snippets: true });
    const created = await server.create('qas', { programCode: 'HAVEN', content: havenContent(server.ids), activeSeconds: 600 });
    const id = expectActionEnvelope(created, { status: 201 }).data.id;
    expect(server.evaluation(id).activeTime.length).toBeGreaterThan(0);

    const res = await preview(server, 'qas', { evaluationId: id, contentPatch: { results: { L3: { rating: 5 } } } });

    const data = previewData(res);
    expect(Object.keys(data).sort()).toEqual(PREVIEW_KEYS);
    expect(JSON.stringify(res.body)).not.toContain('activeTime');
    expect(JSON.stringify(res.body)).not.toContain('activeSeconds');
  });
});

describe('snippet comments', () => {
  /** HAVEN content whose L3 comment is the unedited rubric snippet at the given rating. */
  function snippetContent(server, rating) {
    return havenContent(server.ids, {
      results: {
        L1: { rating: 5 },
        L2: { rating: 5 },
        L3: { rating, comment: RUBRIC_SNIPPET_TEXT, evidenceTimestamp: '04:35', commentSnippet: { ...RUBRIC_SNIPPET } },
      },
    });
  }

  // @spec EVAL-SNIP-001
  it('accepts commentSnippet in create content, update patches and the preview patch, with set, clear and leave-unchanged semantics', async () => {
    const server = await startSubmitServer({ snippets: true });
    const created = await server.create('qas', { programCode: 'HAVEN', content: snippetContent(server, 4) });
    const body = expectActionEnvelope(created, { status: 201 });
    const id = body.data.id;
    expect(body.data.content.results.L3.commentSnippet).toEqual(RUBRIC_SNIPPET);

    // Leave unchanged: rating L3 2 keeps the stored snippet, whose text is unedited.
    const kept = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: { results: { L3: { rating: 2 } } } }));
    expect(kept.fields).toEqual({ 'content.results.L3.comment': UNEDITED_MESSAGE });

    // Clear: the same text without a snippet record is the QAS's own comment.
    const cleared = previewData(
      await preview(server, 'qas', { evaluationId: id, contentPatch: { results: { L3: { rating: 2, commentSnippet: null } } } }),
    );
    expect(cleared.fields).toEqual({});
    expect(cleared.canSubmit).toBe(true);

    // Set: an uncreated form whose patch sets the snippet on a rubric rated 2.
    const set = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: snippetContent(server, 2) }));
    expect(set.fields).toEqual({ 'content.results.L3.comment': UNEDITED_MESSAGE });

    // Update: clearing and setting through the update patch, returned in the working copy.
    const clearedSave = await server.act('qas', id, 'update', { content: { results: { L3: { commentSnippet: null } } } });
    expect(expectActionEnvelope(clearedSave, { primary: { id } }).data.content.results.L3.commentSnippet).toBeNull();
    const setSave = await server.act('qas', id, 'update', { content: { results: { L3: { commentSnippet: { ...RUBRIC_SNIPPET } } } } });
    expect(expectActionEnvelope(setSave, { primary: { id } }).data.content.results.L3.commentSnippet).toEqual(RUBRIC_SNIPPET);
    expect((await readAs(server, 'qas', id)).content.results.L3.commentSnippet).toEqual(RUBRIC_SNIPPET);
  });

  // @spec EVAL-SNIP-003, EVAL-PREVIEW-007
  it('reports an unedited snippet comment on a rubric rated 1 or 2 in the preview, at create with submit and at submit, and accepts it once edited', async () => {
    const server = await startSubmitServer({ snippets: true });
    const configRevision = await server.configRevision();
    const expected = { 'content.results.L3.comment': UNEDITED_MESSAGE };

    for (const rating of [1, 2]) {
      const data = previewData(await preview(server, 'qas', { programCode: 'HAVEN', contentPatch: snippetContent(server, rating) }));
      expect(data.fields).toEqual(expected);
      expect(data.canSubmit).toBe(false);
    }

    const created = await server.create('qas', { programCode: 'HAVEN', content: snippetContent(server, 2), submit: true, configRevision });
    expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED', fields: expected });

    const { id } = await driveTo(server, 'draft', { content: snippetContent(server, 2) });
    const submitted = await server.act('qas', id, 'submit', { configRevision });
    expectErrorEnvelope(submitted, { status: 422, code: 'VALIDATION_FAILED', fields: expected });

    const edited = { results: { L3: { comment: `${RUBRIC_SNIPPET_TEXT} The caller had to ask twice for the summary.` } } };
    const editedPreview = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: edited }));
    expect(editedPreview.fields).toEqual({});
    const saved = await server.act('qas', id, 'update', { content: edited });
    expectActionEnvelope(saved, { primary: { id } });
    const accepted = await server.act('qas', id, 'submit', { configRevision });
    expectActionEnvelope(accepted, { primary: { id } });
    expect(server.evaluation(id).status).toBe('submitted');
  });
});

describe('submitPreview on a rework', () => {
  // @spec EVAL-PREVIEW-009, EVAL-REWORK-008, EVAL-PREVIEW-008, EVAL-PREVIEW-003, EVAL-API-006
  it('returns the rework round, return reason, frozen reason codes, targets and every changed path with from and to, and the snapshot configRevision', async () => {
    const server = await startSubmitServer({ snippets: true });
    const content = havenContent(server.ids, {
      sourceReference: SOURCE_REFERENCE,
      results: { L1: { rating: 4 }, L2: { rating: 3 }, L3: { rating: 4 } },
      overallComment: OVERALL_COMMENT,
    });
    const { id } = await driveTo(server, 'returned', {
      content,
      returnInput: { reworkTargets: ['L2'], returnReasonCodes: [{ code: 'rating_too_low', target: 'L2' }] },
    });
    server.advance(HOUR_MS);
    const saved = await server.act('qas', id, 'update', { content: { results: { L2: { rating: 4 } } } });
    expectActionEnvelope(saved, { primary: { id } });

    // The draft configuration moves on after the first submission; the rework keeps its snapshot.
    await server.editRecord('flags', server.ids.rf04, (flag) => ({ ...flag, severity: 'medium' }));
    const stored = server.evaluation(id);
    const snapshotRevision = stored.configSnapshot.configRevision;
    expect(await server.configRevision()).not.toBe(snapshotRevision);
    const returnedEntry = stored.reworkHistory.find((entry) => entry.kind === 'returned');
    const decision = stored.reviewDecisions.find((entry) => entry.decision === 'returned_for_rework');
    expect(decision.returnReasonCodes).toEqual([{ code: 'rating_too_low', labelSnapshot: expect.any(String), target: 'L2' }]);
    expect(decision.returnReasonCodes[0].labelSnapshot.length).toBeGreaterThan(0);

    const res = await expectWritesNothing(server, () =>
      preview(server, 'qas', { evaluationId: id, contentPatch: { results: { L3: { rating: 5 } } } }),
    );

    const data = previewData(res);
    expect(data.evaluationId).toBe(id);
    expect(data.version).toBe(stored.version);
    expect(data.configRevision).toBe(snapshotRevision);
    expect(data.attempt).toMatchObject({ stageType: 'qas_rework' });
    expect(data.fields).toEqual({});
    expect(data.canSubmit).toBe(true);
    expect({ ...data.rework, changedPaths: [...data.rework.changedPaths].sort(byPath) }).toEqual({
      round: returnedEntry.round,
      returnReason: RETURN_REASON,
      returnReasonCodes: decision.returnReasonCodes,
      reworkTargets: ['L2'],
      changedPaths: [
        { path: 'content.results.L2.rating', from: 3, to: 4 },
        { path: 'content.results.L3.rating', from: 4, to: 5 },
      ],
    });
    expectNoFullMrn(res);
  });

  // Read where the design names no more: a changed MRN is listed masked, as the header masks it (EVAL-VIS-017).
  // @spec EVAL-PREVIEW-009, EVAL-VIS-017
  it('lists a changed MRN in changedPaths with both values masked', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'returned', { content: havenContent(server.ids) });

    const res = await preview(server, 'qas', { evaluationId: id, contentPatch: { mrn: 'MRN-7731-9046' } });

    const data = previewData(res);
    expect(data.rework.changedPaths).toContainEqual({ path: 'content.mrn', from: DEFAULT_MRN_MASKED, to: '•••• 9046' });
    expect(JSON.stringify(res.body)).not.toContain('7731');
    expectNoFullMrn(res);
  });

  // @spec EVAL-PREVIEW-009
  it('returns empty returnReasonCodes for a round opened by an Administrator reopening, with its reason', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('qaLead', id, 'closeNotEscalated', {}), { primary: { id } });
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('admin', id, 'adminReopen', { destination: 'qas_rework', reason: REOPEN_REASON }), { primary: { id } });
    const stored = server.evaluation(id);
    expect(stored.status).toBe('returned');
    const opened = stored.reworkHistory.filter((entry) => entry.kind === 'returned').at(-1);

    const data = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: {} }));

    expect(data.rework).toEqual({
      round: opened.round,
      returnReason: REOPEN_REASON,
      returnReasonCodes: [],
      reworkTargets: [],
      changedPaths: [],
    });
  });
  // Round 2's codes, not round 1's: the decision is the one whose decidedAtIso equals the open round's returnedAtIso.
  // @spec EVAL-PREVIEW-009
  it("returns the open round's frozen codes after a second QA Lead return with other codes", async () => {
    const server = await startSubmitServer({ snippets: true });
    const roundOne = [{ code: 'rating_too_low', target: 'L2' }];
    const roundTwo = [{ code: 'evidence_missing', target: null }, { code: 'rating_too_high', target: 'L3' }];
    const secondReason = 'The evidence for the closing summary rating is still missing.';
    const { id } = await driveTo(server, 'returned', {
      content: havenContent(server.ids),
      returnInput: { reworkTargets: ['L2'], returnReasonCodes: roundOne },
    });
    server.advance(HOUR_MS);
    expectActionEnvelope(await server.act('qas', id, 'submit', {}), { primary: { id } });
    server.advance(HOUR_MS);
    const returned = await server.act('qaLead', id, 'returnForRework', { reason: secondReason, reworkTargets: ['L3'], returnReasonCodes: roundTwo });
    expectActionEnvelope(returned, { primary: { id } });

    const stored = server.evaluation(id);
    const opened = stored.reworkHistory.filter((entry) => entry.kind === 'returned').at(-1);
    expect(opened.round).toBe(2);
    const decisions = stored.reviewDecisions.filter((d) => d.decision === 'returned_for_rework');
    expect(decisions).toHaveLength(2);
    const frozen = decisions.find((d) => d.decidedAtIso === opened.returnedAtIso);
    expect(frozen.returnReasonCodes.map(({ code, target }) => ({ code, target }))).toEqual(roundTwo);

    const data = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: {} }));

    expect(data.rework.round).toBe(2);
    expect(data.rework.returnReason).toBe(secondReason);
    expect(data.rework.reworkTargets).toEqual(['L3']);
    expect(data.rework.returnReasonCodes).toEqual(frozen.returnReasonCodes.map(({ code, labelSnapshot, target }) => ({ code, labelSnapshot, target })));
    expect(data.rework.returnReasonCodes.map((c) => c.code)).not.toContain('rating_too_low');
  });

  // An earlier QA Lead return at the same instant as the reopening: only the source tells the rounds apart.
  // @spec EVAL-PREVIEW-009
  it('returns empty returnReasonCodes for an Administrator reopening after an earlier QA Lead return', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'returned', {
      content: havenContent(server.ids),
      returnInput: { reworkTargets: ['L2'], returnReasonCodes: [{ code: 'rating_too_low', target: 'L2' }] },
    });
    // No clock move: the reopening's returnedAtIso equals the QA Lead return's decidedAtIso.
    expectActionEnvelope(await server.act('qas', id, 'submit', {}), { primary: { id } });
    expectActionEnvelope(await server.act('qaLead', id, 'closeNotEscalated', {}), { primary: { id } });
    expectActionEnvelope(await server.act('admin', id, 'adminReopen', { destination: 'qas_rework', reason: REOPEN_REASON }), { primary: { id } });
    const stored = server.evaluation(id);
    expect(stored.status).toBe('returned');
    const opened = stored.reworkHistory.filter((entry) => entry.kind === 'returned').at(-1);
    expect(opened.source).not.toBe('qa_lead_return');
    const earlier = stored.reviewDecisions.filter((d) => d.decision === 'returned_for_rework');
    expect(earlier).toHaveLength(1);
    expect(earlier[0].decidedAtIso).toBe(opened.returnedAtIso);

    const data = previewData(await preview(server, 'qas', { evaluationId: id, contentPatch: {} }));

    expect(data.rework).toMatchObject({ round: opened.round, returnReason: REOPEN_REASON, returnReasonCodes: [] });
  });
});
