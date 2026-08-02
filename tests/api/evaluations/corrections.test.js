// @vitest-environment node
//
// API tests for the evaluation corrections `correctEncounter` and
// `correctCareNavigator` (sub-slice 2e, area A8).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Corrections and Administrator Reopening; Transition table; Counting Rule;
// Pipeline and check order; Permission declarations; Versions and History
// Rules; The Evaluation Record) and its specs EVAL-CORR-*, EVAL-COUNT-007,
// 008, 014, EVAL-STATE-016 and EVAL-CHECK-010:
//   - corrections run in `submitted`, `assigned_ops`, `coaching_delivered`
//     and `closed`, never change status, and give `409 INVALID_TRANSITION`
//     in `draft` and `returned`;
//   - only QA Leads in the program and Administrators may correct
//     (capability `evaluation.correct`); every other role that can see the
//     record gets `403 FORBIDDEN` with `details.action`, and a reader outside
//     the program `404 NOT_FOUND`;
//   - each correction builds a new version from the latest version's
//     snapshot with only the corrected field changed (`reasonKey`
//     `encounter_corrected` or `care_navigator_corrected`), appends its
//     history entry with `workflowContext: correction`, leaves every SLA
//     attempt unchanged, applies the counting rule and calls RECUR's
//     `onEvaluationChanged` in the same transaction;
//   - `correctEncounter` recomputes `encounterAtIso` in the frozen
//     `content.timezone` and time to submit on the first attempt chain's
//     calendar, and appends that value to `timeToSubmitHistory[]`;
//   - on a counted record the new version is validated at once
//     (`basis: correction`, the corrector as `validatedByUserId`); on a
//     submitted record awaiting review `validation` is unchanged.
//
// The server runs in-process with the real IAM, MDATA, SLA and EVAL
// components, a stub RECUR and a stub NOTIF (eval-a8-server.js). The built
// evaluations name CN-A and the encounter Friday 2026-10-02 09:30 in New York
// and are submitted on Monday 2026-10-05 at 10:00 New York time, so time to
// submit is 9.5 business hours under the default 09:00 to 18:00 calendar;
// the corrected encounter 13:00 gives 6. Corrections run one hour later.
//
// Reading of "append the value" (EVAL-REC-028, EVAL-CORR-006): each
// `timeToSubmitHistory[]` element is the business-hours number computed.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  A8_ACCOUNTS,
  A8_LATER_ISO,
  A8_START_ISO,
  CORRECTED_AT_ISO,
  CORRECTED_LOCAL,
  CORRECTED_TIME_TO_SUBMIT,
  countedVersionOf,
  ENCOUNTER_LOCAL,
  ENCOUNTER_TIME_TO_SUBMIT,
  prepareA8Store,
  startA8Server,
} from '../../helpers/server/eval-a8-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = A8_ACCOUNTS.admin;
const QA_LEAD = A8_ACCOUNTS.qaLead;
const HIS_RE = /^HIS-[0-9A-HJKMNP-TV-Z]{26}$/;
const VER_RE = /^VER-[0-9A-HJKMNP-TV-Z]{26}$/;
const CORRECTABLE = Object.freeze(['submitted', 'assigned_ops', 'coaching_delivered', 'closed']);
const ENCOUNTER_REASON = 'The call log shows the call started at 13:00.';
const CN_REASON = 'The call was handled by Blake, not Avery.';

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareA8Store();
});

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

function encounterBody(record, overrides = {}) {
  return { baseVersion: record.version, encounterLocal: CORRECTED_LOCAL, reason: ENCOUNTER_REASON, ...overrides };
}

function careNavigatorBody(record, overrides = {}) {
  return { baseVersion: record.version, careNavigatorId: prepared.cnB.id, reason: CN_REASON, ...overrides };
}

function sortedAllowedFrom(error) {
  return [...(error.details.allowedFrom ?? [])].sort();
}

describe('correctEncounter', () => {
  // @spec EVAL-STATE-016, EVAL-CORR-004, EVAL-CORR-006, EVAL-CORR-007, EVAL-CORR-008, EVAL-CORR-009, EVAL-COUNT-007, EVAL-CHECK-010, EVAL-CREATE-021, EVAL-VERSION-001
  it('corrects a counted assigned_ops evaluation as a QA Lead: new version, recomputed instant and time to submit, history entry, validation by correction, RECUR call, SLA untouched', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);
    expect(before.timeToSubmitBusinessHours).toBe(ENCOUNTER_TIME_TO_SUBMIT);
    expect(before.timeToSubmitHistory).toEqual([ENCOUNTER_TIME_TO_SUBMIT]);
    expect(before.validation.counted).toBe(true);
    h.setClock(A8_LATER_ISO);
    h.resetCalls();

    const res = await h.act('qaLead', id, 'correctEncounter', encounterBody(before));

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(id);
    expect(res.body.data.status).toBe('assigned_ops');
    const after = h.stored(id);
    expect(after.status).toBe('assigned_ops');
    expect(after.version).toBe(before.version + 1);
    expect(after.currentVersionNumber).toBe(2);
    expect(after.versions).toHaveLength(2);
    expect(after.versions[0]).toEqual(before.versions[0]);

    const [v1, v2] = after.versions;
    expect(v2.id).toMatch(VER_RE);
    expect(v2).toMatchObject({
      versionNumber: 2,
      reasonKey: 'encounter_corrected',
      createdAtIso: A8_LATER_ISO,
      createdByUserId: QA_LEAD.id,
      createdByRole: 'qa_lead',
      programCode: 'HAVEN',
      score: v1.score,
      scoreClassification: v1.scoreClassification,
      effectiveSeverity: v1.effectiveSeverity,
    });
    expect(v2.configSnapshot).toEqual(v1.configSnapshot);
    // Built from the latest snapshot with only the encounter changed.
    expect(v2.content).toEqual({ ...v1.content, encounterLocal: CORRECTED_LOCAL, encounterAtIso: CORRECTED_AT_ISO });
    expect(after.content).toEqual(v2.content);
    expect(after.content.timezone).toBe('America/New_York');

    expect(after.timeToSubmitBusinessHours).toBe(CORRECTED_TIME_TO_SUBMIT);
    expect(after.timeToSubmitHistory).toEqual([ENCOUNTER_TIME_TO_SUBMIT, CORRECTED_TIME_TO_SUBMIT]);
    expect(after.encounterCorrectionHistory).toEqual([
      {
        id: expect.stringMatching(HIS_RE),
        priorLocal: ENCOUNTER_LOCAL,
        correctedLocal: CORRECTED_LOCAL,
        reason: ENCOUNTER_REASON,
        actorUserId: QA_LEAD.id,
        actorRole: 'qa_lead',
        correctedAtIso: A8_LATER_ISO,
        workflowContext: 'correction',
        relatedVersionNumber: 2,
        priorTimeToSubmitBusinessHours: ENCOUNTER_TIME_TO_SUBMIT,
        recalculatedTimeToSubmitBusinessHours: CORRECTED_TIME_TO_SUBMIT,
      },
    ]);

    // No SLA effect: every attempt, start and deadline as before.
    expect(after.slaAttempts).toEqual(before.slaAttempts);
    const open = after.slaAttempts.find((a) => a.closedAtIso === null);
    expect(open.stageType).toBe('ops_coaching');
    expect(open.startedAtIso).toBe(before.slaAttempts.find((a) => a.closedAtIso === null).startedAtIso);
    expect(open.deadlineIso).toBe(before.slaAttempts.find((a) => a.closedAtIso === null).deadlineIso);

    expect(after.validation).toEqual({
      counted: true,
      validatedVersionNumber: 2,
      validatedAtIso: A8_LATER_ISO,
      validatedByUserId: QA_LEAD.id,
      basis: 'correction',
    });

    const calls = h.recur.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0].cause).toEqual({ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'correctEncounter', actorUserId: QA_LEAD.id });
    expect(countedVersionOf(calls[0].before).versionNumber).toBe(1);
    expect(countedVersionOf(calls[0].after).versionNumber).toBe(2);
    expect(countedVersionOf(calls[0].after).content.encounterAtIso).toBe(CORRECTED_AT_ISO);

    expect(h.auditFor(id, 'evaluation.encounter_corrected')).toHaveLength(1);
  });

  // @spec EVAL-STATE-016, EVAL-COUNT-007, EVAL-CHECK-010, EVAL-CORR-007
  it('corrects a closed evaluation as an Administrator outside any program, keeping the closure and validating the new version', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const before = h.stored(id);
    h.setClock(A8_LATER_ISO);

    const res = await h.act('admin', id, 'correctEncounter', encounterBody(before));

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.status).toBe('closed');
    expect(after.closure).toEqual(before.closure);
    expect(after.closedAtIso).toBe(before.closedAtIso);
    expect(after.versions[1]).toMatchObject({ reasonKey: 'encounter_corrected', createdByUserId: ADMIN.id, createdByRole: 'administrator' });
    expect(after.encounterCorrectionHistory[0]).toMatchObject({ actorUserId: ADMIN.id, actorRole: 'administrator', workflowContext: 'correction' });
    expect(after.validation).toEqual({
      counted: true,
      validatedVersionNumber: 2,
      validatedAtIso: A8_LATER_ISO,
      validatedByUserId: ADMIN.id,
      basis: 'correction',
    });
    expect(after.slaAttempts).toEqual(before.slaAttempts);
  });

  // @spec EVAL-COUNT-008, EVAL-CORR-008, EVAL-CORR-009
  it('leaves validation unchanged on a submitted evaluation awaiting review and still calls RECUR with no counted version', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('submitted');
    const before = h.stored(id);
    expect(before.validation.counted).toBe(false);
    h.setClock(A8_LATER_ISO);
    h.resetCalls();

    const res = await h.act('admin', id, 'correctEncounter', encounterBody(before));

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.status).toBe('submitted');
    expect(after.versions).toHaveLength(2);
    expect(after.versions[1].reasonKey).toBe('encounter_corrected');
    expect(after.validation).toEqual(before.validation);
    const review = after.slaAttempts.find((a) => a.closedAtIso === null);
    expect(review.stageType).toBe('qa_lead_review');
    expect(after.slaAttempts).toEqual(before.slaAttempts);

    const calls = h.recur.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0].cause.evaluationAction).toBe('correctEncounter');
    expect(countedVersionOf(calls[0].before)).toBeNull();
    expect(countedVersionOf(calls[0].after)).toBeNull();
  });

  // @spec EVAL-CORR-001, EVAL-STATE-016
  it.each(CORRECTABLE)('is allowed to an Administrator in %s and leaves the status unchanged', async (state) => {
    h = await startA8Server(prepared);
    const id = await h.build(state);
    const before = h.stored(id);

    const res = await h.act('admin', id, 'correctEncounter', encounterBody(before));

    expect(res.status).toBe(200);
    expect(h.stored(id).status).toBe(before.status);
    expect(h.stored(id).content.encounterLocal).toBe(CORRECTED_LOCAL);
  });

  // @spec EVAL-CORR-005
  it.each([
    ['after now in the evaluation timezone', '2026-10-05T11:30'],
    ['before the minimum encounter date', '2019-12-31T23:00'],
    ['a wall-clock time that does not exist in New York', '2026-03-08T02:30'],
  ])('rejects an encounterLocal %s with 422 on encounterLocal and changes nothing', async (_label, encounterLocal) => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);
    h.setClock(A8_LATER_ISO);
    h.resetCalls();

    const res = await h.act('qaLead', id, 'correctEncounter', encounterBody(before, { encounterLocal }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['encounterLocal'] });
    expect(h.stored(id)).toEqual(before);
    expect(h.recur.callsFor(id)).toHaveLength(0);
  });
});

describe('correctCareNavigator', () => {
  // @spec EVAL-CORR-004, EVAL-CORR-008, EVAL-CORR-011, EVAL-CORR-012, EVAL-CORR-013, EVAL-COUNT-007, EVAL-COUNT-014, EVAL-STATE-016, EVAL-VERSION-001
  it('corrects the Care Navigator of a counted evaluation: CN-B in content and version, history entry, validation by correction, RECUR sees CN-B counted, SLA untouched', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);
    expect(before.content.careNavigatorId).toBe(prepared.cnA.id);
    h.setClock(A8_LATER_ISO);
    h.resetCalls();

    const res = await h.act('admin', id, 'correctCareNavigator', careNavigatorBody(before));

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('assigned_ops');
    const after = h.stored(id);
    expect(after.status).toBe('assigned_ops');
    expect(after.currentVersionNumber).toBe(2);
    const [v1, v2] = after.versions;
    expect(v2).toMatchObject({
      versionNumber: 2,
      reasonKey: 'care_navigator_corrected',
      createdAtIso: A8_LATER_ISO,
      createdByUserId: ADMIN.id,
      createdByRole: 'administrator',
    });
    expect(v2.content).toEqual({
      ...v1.content,
      careNavigatorId: prepared.cnB.id,
      careNavigatorNameSnapshot: 'Blake Test Navigator',
    });
    expect(after.content.careNavigatorId).toBe(prepared.cnB.id);
    expect(after.content.careNavigatorNameSnapshot).toBe('Blake Test Navigator');
    expect(after.content).toEqual(v2.content);

    expect(after.careNavigatorCorrectionHistory).toEqual([
      {
        id: expect.stringMatching(HIS_RE),
        fromCareNavigatorId: prepared.cnA.id,
        fromNameSnapshot: 'Avery Test Navigator',
        toCareNavigatorId: prepared.cnB.id,
        toNameSnapshot: 'Blake Test Navigator',
        reason: CN_REASON,
        actorUserId: ADMIN.id,
        actorRole: 'administrator',
        workflowContext: 'correction',
        atIso: A8_LATER_ISO,
        relatedVersionNumber: 2,
      },
    ]);
    expect(after.slaAttempts).toEqual(before.slaAttempts);
    expect(after.validation).toEqual({
      counted: true,
      validatedVersionNumber: 2,
      validatedAtIso: A8_LATER_ISO,
      validatedByUserId: ADMIN.id,
      basis: 'correction',
    });

    const calls = h.recur.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0].cause).toEqual({ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'correctCareNavigator', actorUserId: ADMIN.id });
    expect(countedVersionOf(calls[0].before).content.careNavigatorId).toBe(prepared.cnA.id);
    const countedAfter = countedVersionOf(calls[0].after);
    expect(countedAfter.versionNumber).toBe(2);
    expect(countedAfter.content.careNavigatorId).toBe(prepared.cnB.id);

    expect(h.auditFor(id, 'evaluation.care_navigator_corrected')).toHaveLength(1);
  });

  // @spec EVAL-CORR-001, EVAL-CORR-012, EVAL-STATE-016, EVAL-CHECK-010
  it.each(CORRECTABLE)('is allowed to a QA Lead of the program in %s and leaves the status unchanged', async (state) => {
    h = await startA8Server(prepared);
    const id = await h.build(state);
    const before = h.stored(id);

    const res = await h.act('qaLead', id, 'correctCareNavigator', careNavigatorBody(before));

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.status).toBe(before.status);
    expect(after.content.careNavigatorId).toBe(prepared.cnB.id);
    expect(after.versions.at(-1).content.careNavigatorId).toBe(prepared.cnB.id);
  });

  // @spec EVAL-COUNT-008
  it('leaves validation unchanged when correcting a submitted evaluation awaiting review', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('submitted');
    const before = h.stored(id);

    const res = await h.act('qaLead', id, 'correctCareNavigator', careNavigatorBody(before));

    expect(res.status).toBe(200);
    expect(h.stored(id).validation).toEqual(before.validation);
    expect(h.stored(id).validation.counted).toBe(false);
  });

  // @spec EVAL-CORR-010
  it.each([
    ['a Care Navigator assigned only to another program', () => prepared.cnX.id],
    ['an unknown Care Navigator', () => `CN-${testUlid(990)}`],
  ])('rejects %s with 422 on careNavigatorId and changes nothing', async (_label, cnId) => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);
    h.resetCalls();

    const res = await h.act('qaLead', id, 'correctCareNavigator', careNavigatorBody(before, { careNavigatorId: cnId() }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['careNavigatorId'] });
    expect(h.stored(id)).toEqual(before);
    expect(h.recur.callsFor(id)).toHaveLength(0);
  });
});

describe('who may correct and when', () => {
  // @spec EVAL-CORR-002, EVAL-CORR-001
  it.each([
    ['draft', 'qaLead', 'correctEncounter'],
    ['draft', 'admin', 'correctCareNavigator'],
    ['returned', 'qaLead', 'correctCareNavigator'],
    ['returned', 'admin', 'correctEncounter'],
  ])('rejects a correction of a %s evaluation by %s (%s) with 409 INVALID_TRANSITION', async (state, actorKey, action) => {
    h = await startA8Server(prepared);
    const id = await h.build(state);
    const before = h.stored(id);
    const body = action === 'correctEncounter' ? encounterBody(before) : careNavigatorBody(before);

    const res = await h.act(actorKey, id, action, body);

    const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: state, version: before.version, deleted: false } });
    expect(sortedAllowedFrom(error)).toEqual([...CORRECTABLE].sort());
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-CORR-003
  it.each([
    ['opsLead', 'correctEncounter'],
    ['opsLead', 'correctCareNavigator'],
    ['director', 'correctEncounter'],
    ['qas', 'correctCareNavigator'],
    ['opsPersonnel', 'correctEncounter'],
  ])('answers 403 FORBIDDEN to %s for %s on an assigned_ops evaluation it can see', async (actorKey, action) => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);
    const body = action === 'correctEncounter' ? encounterBody(before) : careNavigatorBody(before);

    const res = await h.act(actorKey, id, action, body);

    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: `evaluations.${action}` } });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-CORR-003
  it('answers 404 NOT_FOUND to a QA Lead of another program, who cannot see the evaluation', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const before = h.stored(id);

    const res = await h.act('otherQaLead', id, 'correctEncounter', encounterBody(before));

    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect(h.stored(id)).toEqual(before);
  });
});

describe('corrections against frozen and current references', () => {
  /** Restarts the server one hour later with the HAVEN calendar's business day starting at 10:00. */
  function laterStart(doc) {
    const calendar = doc.programCalendars.find((c) => c.programCode === 'HAVEN');
    calendar.businessStartLocal = '10:00';
    calendar.revision += 1;
    calendar.version += 1;
    calendar.updatedAtIso = A8_START_ISO;
  }

  // @spec EVAL-CORR-006, EVAL-REC-028
  it('reads the corrected encounter in the frozen timezone and recomputes time to submit on the first submission calendar basis, not the current calendar', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    h = await h.restart(laterStart, { clockIso: A8_LATER_ISO });
    const before = h.stored(id);

    const res = await h.act('qaLead', id, 'correctEncounter', encounterBody(before));

    expect(res.status, res.text).toBe(200);
    const after = h.stored(id);
    expect(after.content.encounterAtIso).toBe(CORRECTED_AT_ISO);
    // The live 10:00 start would give 5 business hours; the frozen 09:00 basis gives 6.
    expect(after.timeToSubmitHistory.at(-1)).toBe(CORRECTED_TIME_TO_SUBMIT);
    expect(after.timeToSubmitBusinessHours).toBe(CORRECTED_TIME_TO_SUBMIT);
  });

  // @spec EVAL-CORR-010
  it('rejects an inactive Care Navigator of the evaluation program with 422 on careNavigatorId and changes nothing', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    h = await h.restart(
      (doc) => {
        const cn = doc.careNavigators.find((c) => c.id === prepared.cnB.id);
        cn.status = 'inactive';
        cn.version += 1;
        cn.updatedAtIso = A8_START_ISO;
      },
      { clockIso: A8_LATER_ISO },
    );
    const before = h.stored(id);
    h.resetCalls();

    const res = await h.act('qaLead', id, 'correctCareNavigator', careNavigatorBody(before));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['careNavigatorId'] });
    expect(h.stored(id)).toEqual(before);
    expect(h.recur.callsFor(id)).toHaveLength(0);
  });
});
