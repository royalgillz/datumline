// Workflow steps and expected values for the recurrence API tests that drive
// inline reconciliation through real evaluation actions (sub-slice 2f, area
// A3: tests/api/recurrence/inline-*.test.js), over the master data of
// eval-test-server.js (EVAL_MASTER): program HAVEN (rubrics L1, L2, L3; the
// calendar America/New_York), the flags RF-03 (red_flag, medium, "Missed
// callback"), RF-02 (red_flag, high, "Wrong referral") and CF-01
// (critical_failure, critical, "Privacy breach"), and the Care Navigators
// Avery Haven and Blake Both.
//
// Steps follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Transition table, Counting Rule, Endpoints): create with `submit: true`
// and `configRevision`; `closeNotEscalated` with a comment; `assignToOperations`
// with `assignedOpsUserId`; `returnForRework` with a reason and
// `returnReasonCodes`; `adminReopen` with `destination` and a reason;
// `submit` for a resubmission; `correctCareNavigator` and `correctEncounter`
// with a reason; `deleteDraft` and `restoreDraft`. The recurrence case steps
// follow docs/intent/recurrence/recurrence-design.md (Human Actions and API).
// Each step takes a startRecurServer handle `h` (recur-test-server.js),
// answers the raw response and throws unless the action succeeded, except
// submitWithFlags, which takes the QAS session client as its first argument.
//
// Encounters fall on Friday 2026-10-02 and Thursday 2026-10-01, when New York
// is UTC-4, so a local wall time `T` is the instant `T + 4 h` in UTC.
//
// Test data only: every MRN (TEST-MRN-0001nn), comment and reason is made up.

import { EVAL_ACCOUNTS } from './eval-test-server.js';
import { fullContent } from './eval-scenarios.js';

/** Snapshot values of the EVAL_MASTER flags the scenarios select. */
export const FLAG_META = Object.freeze({
  'RF-03': Object.freeze({ kind: 'red_flag', severity: 'medium', name: 'Missed callback' }),
  'RF-02': Object.freeze({ kind: 'red_flag', severity: 'high', name: 'Wrong referral' }),
  'CF-01': Object.freeze({ kind: 'critical_failure', severity: 'critical', name: 'Privacy breach' }),
});

/** A flag selection (`{ evidenceTimestamp, comment }`) per flag code. */
export const FLAG_SELECTIONS = Object.freeze({
  'RF-03': Object.freeze({ evidenceTimestamp: '02:10', comment: 'The callback promised to the member was not scheduled.' }),
  'RF-02': Object.freeze({ evidenceTimestamp: '04:05', comment: 'The member was referred to the wrong service line.' }),
  'CF-01': Object.freeze({ evidenceTimestamp: '01:40', comment: 'Plan details were read out before the caller was verified.' }),
});

/** Texts of at least 10 characters for the actions that need one. */
export const TEXTS = Object.freeze({
  closeComment: 'Reviewed the call; no escalation is needed.',
  instructions: 'Coach on the callback script and confirm next steps.',
  returnReason: 'Evidence timestamps do not match the recording.',
  reopenReason: 'Reopened after an audit of the review decisions.',
  cnReason: 'The call log shows another Care Navigator took this call.',
  encounterReason: 'The call log shows a different start time for this call.',
  caseNote: 'Held a coaching session on callback scheduling.',
  resolveNote: 'Coaching delivered and verified on two later calls.',
});

/** A fictional MRN TEST-MRN-0001nn for n from 0 to 99. */
export function mrn(n) {
  return `TEST-MRN-0001${String(n).padStart(2, '0')}`;
}

/** A local encounter wall time on Friday 2026-10-02: 09:00 plus n times 10 minutes. */
export function encounterLocal(n) {
  const minutes = 9 * 60 + n * 10;
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `2026-10-02T${hh}:${mm}`;
}

/** The UTC instant of a New York wall time in early October 2026 (UTC-4). */
export function encounterAtIso(local) {
  return new Date(Date.parse(`${local}:00.000Z`) + 4 * 60 * 60 * 1000).toISOString();
}

/**
 * The occurrence a counted evaluation contributes (recurrence design,
 * Occurrence fields), from concrete inputs.
 * @param {{ evaluationId: string, encounterLocal: string, flagCode?: string, duplicateEvaluationIds?: string[], severity?: string }} opts
 */
export function occurrence({ evaluationId, encounterLocal: local, flagCode = 'RF-03', duplicateEvaluationIds = [], severity }) {
  const meta = FLAG_META[flagCode];
  return {
    evaluationId,
    duplicateEvaluationIds,
    encounterAtIso: encounterAtIso(local),
    encounterLocalDate: local.slice(0, 10),
    severitySnapshot: severity ?? meta.severity,
    flagKind: meta.kind,
    flagNameSnapshot: meta.name,
  };
}

/** The cause RECUR records for a change made inline by an evaluation action (RECUR-CASE-033). */
export function evaluationCause(evaluationId, evaluationAction, actorUserId) {
  return { kind: 'evaluation_action', evaluationId, evaluationAction, actorUserId };
}

function careNavigatorIdOf(fixture, cn) {
  if (typeof cn !== 'string') return cn.id;
  return fixture.careNavigators[cn]?.id ?? cn;
}

function flagsOf(flags) {
  if (!Array.isArray(flags)) return flags;
  return Object.fromEntries(flags.map((code) => [code, { ...FLAG_SELECTIONS[code] }]));
}

function expectStatus(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res;
}

/** The current configRevision of a program's draft configuration. */
export async function configRevisionOf(client, programCode = 'HAVEN') {
  const res = expectStatus(await client.query('programs', 'draftConfig', { programCode }), 200, `The draft configuration of ${programCode}`);
  return res.body.data.configRevision;
}

/**
 * Creates and submits an evaluation (create with `submit: true`) as a QAS.
 * @param {object} qas the QAS session client
 * @param {object} fixture prepareRecurStore's fixture
 * @param {{ cn?: string | object, flags?: string[] | object, mrn: string, encounterLocal: string, programCode?: string }} opts
 *   cn: a fixture Care Navigator key (avery, blake), a record or an ID;
 *   flags: flag codes (selections from FLAG_SELECTIONS) or a flags object
 * @returns {Promise<object>} the created evaluation projection (`data`)
 */
export async function submitWithFlags(qas, fixture, { cn = 'avery', flags = ['RF-03'], mrn: theMrn, encounterLocal: local, programCode = 'HAVEN' }) {
  const content = fullContent(fixture, {
    careNavigatorId: careNavigatorIdOf(fixture, cn),
    mrn: theMrn,
    encounterLocal: local,
    flags: flagsOf(flags),
  });
  const configRevision = await configRevisionOf(qas, programCode);
  const res = await qas.create('evaluations', { programCode, content, submit: true, configRevision });
  return expectStatus(res, 201, `Submitting an evaluation for ${theMrn}`).body.data;
}

/** Creates a never-submitted draft as a QAS; resolves to the projection (`data`). */
export async function createDraftWithFlags(qas, fixture, { cn = 'avery', flags = ['RF-03'], mrn: theMrn, encounterLocal: local, programCode = 'HAVEN' }) {
  const content = fullContent(fixture, {
    careNavigatorId: careNavigatorIdOf(fixture, cn),
    mrn: theMrn,
    encounterLocal: local,
    flags: flagsOf(flags),
  });
  const res = await qas.create('evaluations', { programCode, content });
  return expectStatus(res, 201, `Creating a draft for ${theMrn}`).body.data;
}

/**
 * A QA Lead review decision that validates the current version:
 * `closeNotEscalated` (with its comment) or `assignToOperations`.
 */
export async function validate(h, id, { decision = 'closeNotEscalated', as = 'qaLead', assignedOpsUserId = EVAL_ACCOUNTS.opsPersonnel.id } = {}) {
  const inputs =
    decision === 'assignToOperations'
      ? { assignedOpsUserId, instructions: TEXTS.instructions }
      : { comment: TEXTS.closeComment };
  return expectStatus(await h.act(as, id, decision, inputs), 200, `${decision} on ${id}`);
}

/** Submits as the QAS and validates as the QA Lead; resolves to `{ id, submitted, res }` (res: the validation). */
export async function submitAndValidate(h, opts, { decision } = {}) {
  const submitted = await submitWithFlags(await h.as('qas'), h.fixture, opts);
  const res = await validate(h, submitted.id, decision ? { decision } : {});
  return { id: submitted.id, submitted, res };
}

/** A QA Lead return for rework. */
export async function returnForRework(h, id, { as = 'qaLead' } = {}) {
  const inputs = { reason: TEXTS.returnReason, returnReasonCodes: [{ code: 'evidence_missing', target: null }] };
  return expectStatus(await h.act(as, id, 'returnForRework', inputs), 200, `returnForRework on ${id}`);
}

/** An Administrator reopening to `qa_lead_review` or `qas_rework`. */
export async function adminReopen(h, id, destination, { reason = TEXTS.reopenReason } = {}) {
  return expectStatus(await h.act('admin', id, 'adminReopen', { destination, reason }), 200, `adminReopen to ${destination} on ${id}`);
}

/** A resubmission of a returned evaluation by its QAS. */
export async function resubmit(h, id, { as = 'qas' } = {}) {
  return expectStatus(await h.act(as, id, 'submit', {}), 200, `Resubmitting ${id}`);
}

/** A Care Navigator correction (QA Lead by default). */
export async function correctCareNavigator(h, id, careNavigatorId, { as = 'qaLead', reason = TEXTS.cnReason } = {}) {
  return expectStatus(await h.act(as, id, 'correctCareNavigator', { careNavigatorId, reason }), 200, `correctCareNavigator on ${id}`);
}

/** An encounter date-time correction (Administrator by default). */
export async function correctEncounter(h, id, local, { as = 'admin', reason = TEXTS.encounterReason } = {}) {
  return expectStatus(await h.act(as, id, 'correctEncounter', { encounterLocal: local, reason }), 200, `correctEncounter on ${id}`);
}

/** Soft-deletes a never-submitted draft as its QAS. */
export async function deleteDraft(h, id, { as = 'qas' } = {}) {
  return expectStatus(await h.act(as, id, 'deleteDraft', {}), 200, `deleteDraft on ${id}`);
}

/** Restores a soft-deleted draft as its QAS. */
export async function restoreDraft(h, id, { as = 'qas' } = {}) {
  return expectStatus(await h.act(as, id, 'restoreDraft', {}), 200, `restoreDraft on ${id}`);
}

/** A QA Lead `logAction` with a note on a recurrence case. */
export async function logCaseAction(h, caseId, { as = 'qaLead', note = TEXTS.caseNote } = {}) {
  return expectStatus(await h.caseAction(as, caseId, 'logAction', { note }), 200, `logAction on ${caseId}`);
}

/** A QA Lead `resolve` with a note on a recurrence case. */
export async function resolveCase(h, caseId, { as = 'qaLead', note = TEXTS.resolveNote } = {}) {
  return expectStatus(await h.caseAction(as, caseId, 'resolve', { note }), 200, `resolve on ${caseId}`);
}
