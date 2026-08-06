// Rework fixtures for the client tests of the scoring form in rework mode
// (build slice 5, sub-slice 5b, area A7): tests/unit/scoring/
// rework-mode.test.jsx, rework-snapshot.test.jsx and
// rework-review-step.test.jsx.
//
//   RETURN_REASON_CODES        the frozen `returnReasonCodes` of the round's
//                              `returned_for_rework` decision: one per target
//                              (`L2`, `content.mrn`) and one about the whole
//                              evaluation. Each `labelSnapshot` differs from
//                              MDATA's default label of its code, so a test
//                              can tell a frozen label from a live one.
//   EARLIER_ROUND_CODES        the codes of round 1's decision, which the
//                              round-2 banner never shows.
//   REWORK_TARGETS             the round's `reworkTargets[]`: a rubric code
//                              and a header path (evaluation-workflow design,
//                              `returnForRework`: "rubric codes or header
//                              paths").
//   CHANGED_PATHS              submitPreview `rework.changedPaths`, with the
//                              MRN entry masked as EVAL-PREVIEW-009 sends it.
//   REWORK_DEADLINE_ISO        the open `qas_rework` attempt's deadline:
//                              Thursday 2026-10-08 18:00 EDT.
//   reworkSnapshot()           the evaluation's frozen `configSnapshot`
//                              (eval-domain-fixtures configSnapshot(): L1
//                              40, L2 30, L3 30 "Closing summary"; CF-01,
//                              RF-04, RF-07; SNAPSHOT_CONFIG_REVISION).
//   returnedEvaluation(o)      the assigned QAS's working copy of a
//                              `returned` evaluation, full projection, read
//                              in score mode: version 2 returned in round 2
//                              by the QA Lead (origin `qa_lead_return`), or
//                              reopened to QAS Rework by an Administrator
//                              (origin `administrator_reopening`).
//   reviewableContent()        a working copy that passes the client
//                              submission validation, for the review step.
//   reworkPreview(o)           a submitPreview `data` body for that record
//                              with `rework` set (EVAL-PREVIEW-009 shape).
//   openReworkForm(o)          openScoringForm at #/evaluations/{id} with the
//                              returned record, a submitPreview that answers
//                              reworkPreview for the server's current record,
//                              and an `update` that keeps the record
//                              `returned` (EVAL-REWORK-004: the patch merged,
//                              version + 1, the qas_rework attempt unchanged).
//   COPY_REWORK                the rework copy the tests look for.
//   reworkBanner()             the rework banner: the element with ID
//                              `rework-reason` (decisions-5 G123).
//
// Shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Record fields: `configSnapshot`, `reviewDecisions[]` with
// `returnReasonCodes[]`, `reworkHistory[]`; Pre-submission review: the
// `rework` block of submitPreview; Rework), the master-data design (Return
// reason list: codes and labels; Configuration Snapshot) and the scoring-form
// design (Lifecycle in the Form, the `returned` row; Pre-Submission Review,
// the Resubmission row).
//
// Built on openScoringForm (./scoring-fixtures.js) and reworkInProgress and
// reopenedToRework (tests/helpers/ui/evaluation-projections.js).
//
// Test data only: every name, MRN, label and ID is fictional.

import { maskMrn } from '../../../src/domain/masking.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { configSnapshot, SNAPSHOT_CONFIG_REVISION, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { EVAL_ID, OPEN_TIMES, PEOPLE, reopenedToRework, reworkInProgress, TEXT } from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { applyPatch, openScoringForm } from './scoring-fixtures.js';

export { SNAPSHOT_CONFIG_REVISION };

export const COPY_REWORK = Object.freeze({
  statusPill: 'Returned for Rework',
  comparisonLine: 'Every change you make is shown to the QA Lead in the version comparison.',
  flagged: 'Flagged for rework',
  wholeEvaluation: 'Whole evaluation',
  encounterHint: 'Changing the encounter does not move the SLA deadline.',
  toastStart: 'Rework draft saved. Still returned for rework, due',
  resubmission: 'Resubmission',
  reviewLine: 'The QA Lead sees these changes in the version comparison.',
  mrnChanged: 'MRN changed',
});

/** The open qas_rework attempt's deadline (Thursday 2026-10-08 18:00 EDT). */
export const REWORK_DEADLINE_ISO = OPEN_TIMES.deadlineIso;

/** Round 2's return: when the QA Lead returned version 2 (17:00Z, the same date in every US zone). */
export const ROUND_TWO_RETURNED_AT_ISO = '2026-10-07T17:00:00.000Z';

export const REWORK_TARGETS = Object.freeze(['L2', 'content.mrn']);

export const RETURN_REASON_CODES = Object.freeze([
  Object.freeze({ code: 'evidence_missing', labelSnapshot: 'Evidence not cited', target: 'L2' }),
  Object.freeze({ code: 'encounter_details_wrong', labelSnapshot: 'Header details wrong', target: 'content.mrn' }),
  Object.freeze({ code: 'rating_too_low', labelSnapshot: 'Rating set too low', target: null }),
]);

export const EARLIER_ROUND_CODES = Object.freeze([Object.freeze({ code: 'rubric_ambiguous', labelSnapshot: 'Rubric read unclearly', target: null })]);

/** The working copy's MRN and the one version 2 held (both fictional). */
export const WORKING_MRN = 'TST-0042-0315';
export const SUBMITTED_MRN = 'TST-0042-7781';

export const CHANGED_PATHS = Object.freeze([
  Object.freeze({ path: 'content.results.L2.evidenceTimestamp', from: '03:10', to: '03:55' }),
  Object.freeze({ path: 'content.results.L2.comment', from: TEXT.l2Comment, to: 'Asked about the missed appointment at 03:55.' }),
  Object.freeze({ path: 'content.sourceReference', from: 'REC-55102', to: 'REC-55117' }),
  Object.freeze({ path: 'content.mrn', from: maskMrn(SUBMITTED_MRN), to: maskMrn(WORKING_MRN) }),
]);

/**
 * Working-copy content that passes the client submission validation (L1 5,
 * L2 5, L3 4, no flags, the working MRN), so Review and submit enters the
 * step. The default working copy (L2 rated 2 without evidence, RF-04 without
 * evidence or comment) does not.
 */
export function reviewableContent() {
  return { ...validContent(), mrn: WORKING_MRN, mrnMasked: maskMrn(WORKING_MRN) };
}

/** The evaluation's frozen configuration snapshot. */
export function reworkSnapshot() {
  return configSnapshot();
}

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function returnDecision({ id, versionNumber, decidedAtIso, attemptN, codes }) {
  return {
    id,
    decision: 'returned_for_rework',
    versionNumber,
    decidedAtIso,
    decidedByUserId: PEOPLE.qa_lead.id,
    comment: null,
    instructions: null,
    assignedOpsUserId: null,
    completedAttemptId: ulidId('ATT', attemptN),
    returnReasonCodes: copy(codes),
  };
}

/**
 * The assigned QAS's working copy of a `returned` evaluation (EVAL's full
 * projection: no `reworkInProgress`), with `allowedActions` ['update',
 * 'submit'] so pageModeFor gives `score`.
 *   origin             'qa_lead_return' (default): round 2, returned by the
 *                      QA Lead on Oct 7, 2026 with TEXT.secondReturnReason,
 *                      `reworkTargets` and the decision's `returnReasonCodes`
 *                      (round 1's decision carries EARLIER_ROUND_CODES);
 *                      'administrator_reopening': round 1 opened by an
 *                      Administrator reopening to QAS Rework with
 *                      TEXT.reopenReason, no targets and no codes.
 *   configSnapshot     the frozen snapshot, on the record and on every version.
 *   reworkTargets, returnReasonCodes   the latest round's.
 */
export function returnedEvaluation({
  configSnapshot: snapshot = reworkSnapshot(),
  reworkTargets = REWORK_TARGETS,
  returnReasonCodes = RETURN_REASON_CODES,
  origin = 'qa_lead_return',
  allowedActions = ['update', 'submit'],
  ...overrides
} = {}) {
  let base;
  if (origin === 'administrator_reopening') {
    base = reopenedToRework({ allowedActions, reworkInProgress: false });
  } else {
    const shell = reworkInProgress();
    const history = shell.reworkHistory.map((entry, i, all) => (i === all.length - 1 ? { ...entry, reworkTargets: [...reworkTargets], returnedAtIso: ROUND_TWO_RETURNED_AT_ISO } : entry));
    base = reworkInProgress({
      allowedActions,
      reworkInProgress: false,
      reworkHistory: history,
      reviewDecisions: [
        returnDecision({ id: ulidId('HIS', 10), versionNumber: 1, decidedAtIso: history[0].returnedAtIso, attemptN: 2, codes: EARLIER_ROUND_CODES }),
        returnDecision({ id: ulidId('HIS', 12), versionNumber: 2, decidedAtIso: ROUND_TWO_RETURNED_AT_ISO, attemptN: 5, codes: returnReasonCodes }),
      ],
    });
  }
  const content = overrides.content ?? { ...base.content, mrn: WORKING_MRN, mrnMasked: maskMrn(WORKING_MRN) };
  return {
    ...base,
    content,
    configSnapshot: copy(snapshot),
    versions: base.versions.map((v) => ({ ...v, configSnapshot: copy(snapshot) })),
    ...overrides,
  };
}

/** The `rework` block of reworkPreview for `record`. */
function reworkBlock(record) {
  const returned = [...(record.reworkHistory ?? [])].reverse().find((entry) => entry.kind === 'returned');
  const byLead = returned?.source === 'qa_lead_return';
  const decision = byLead ? (record.reviewDecisions ?? []).find((d) => d.decision === 'returned_for_rework' && d.decidedAtIso === returned.returnedAtIso) : null;
  return {
    round: returned?.round ?? 1,
    returnReason: returned?.returnReason ?? null,
    returnReasonCodes: copy(decision?.returnReasonCodes ?? []),
    reworkTargets: [...(returned?.reworkTargets ?? [])],
    changedPaths: copy(CHANGED_PATHS),
  };
}

/**
 * A submitPreview `data` body for a returned evaluation.
 *   record    the previewed record (default returnedEvaluation()).
 *   rework    merged over the record's rework block; null sends `rework: null`.
 *   other keys replace the top-level fields.
 */
export function reworkPreview({ record = returnedEvaluation(), rework, ...overrides } = {}) {
  const content = record.content ?? {};
  return {
    evaluationId: record.id,
    version: record.version,
    header: {
      programCode: record.programCode ?? 'HAVEN',
      careNavigatorId: content.careNavigatorId ?? null,
      careNavigatorNameSnapshot: content.careNavigatorNameSnapshot ?? null,
      mrnMasked: content.mrnMasked ?? null,
      encounterTypeNameSnapshot: content.encounterTypeNameSnapshot ?? null,
      encounterLocal: content.encounterLocal ?? null,
      timezone: content.timezone ?? 'America/New_York',
      sourceReference: content.sourceReference ?? null,
    },
    completion: { rated: 3, total: 3 },
    score: record.score ?? null,
    scoreClassification: record.scoreClassification ?? null,
    effectiveSeverity: record.effectiveSeverity ?? null,
    flags: [],
    fields: {},
    duplicateMatches: [],
    breachRequirement: null,
    attempt: null,
    configRevision: record.configSnapshot?.configRevision ?? SNAPSHOT_CONFIG_REVISION,
    rework: rework === null ? null : { ...reworkBlock(record), ...(rework ?? {}) },
    canSubmit: true,
    ...overrides,
  };
}

/**
 * openScoringForm at the returned record's page as its assigned QAS.
 *   record             default returnedEvaluation().
 *   preview            overrides passed to reworkPreview for every preview
 *                      (the server's current record is the previewed one).
 *   actionResponders   as openScoringForm; `update` defaults to a save that
 *                      keeps the record `returned`.
 * Every other option goes to openScoringForm (draftConfigs, width, ...).
 * Returns openScoringForm's controls plus `record` and `setPreview(next)`.
 */
export async function openReworkForm({ record = returnedEvaluation(), preview = {}, actionResponders = {}, ...options } = {}) {
  const state = { app: null, preview };
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: state.app?.server.storeRev ?? 42 });

  const previewResponder = (request) => {
    const id = request.body?.evaluationId ?? record.id;
    const current = state.app?.server.records.get(id) ?? record;
    return reply(200, { data: reworkPreview({ record: current, ...state.preview }), meta: meta() });
  };

  // EVAL-REWORK-004: a save of a returned evaluation merges the patch and keeps it returned.
  const keepReturned = (request) => {
    const id = decodeURIComponent(/^\/api\/evaluations\/([^/]+)\/actions\/update$/.exec(request.path)?.[1] ?? record.id);
    const server = state.app.server;
    const current = server.records.get(id);
    const { mrnMasked: _dropped, ...merged } = applyPatch(current.content, request.body?.content);
    const content = typeof merged.mrn === 'string' && merged.mrn !== '' ? { ...merged, mrnMasked: maskMrn(merged.mrn) } : merged;
    const next = { ...current, version: current.version + 1, content, updatedAtIso: new Date().toISOString() };
    server.records.set(id, next);
    server.storeRev += 1;
    return reply(200, { data: next, meta: meta() });
  };

  state.app = await openScoringForm({
    hash: `#/evaluations/${record.id}`,
    records: [record],
    previewResponder,
    actionResponders: { update: Array.from({ length: 25 }, () => keepReturned), ...actionResponders },
    ...options,
  });
  return Object.assign(state.app, {
    record,
    setPreview(next) {
      state.preview = next;
    },
  });
}

/** The rework banner: the element with ID `rework-reason` (G123), or null. */
export function reworkBanner() {
  return document.getElementById('rework-reason');
}

export { EVAL_ID };
