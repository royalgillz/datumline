// EVAL's drafting and submission handlers (evaluation-workflow design:
// Creating an Evaluation and Reserving Its ID; Scoring Form Behavior: the
// patch, save-time validation, configuration drift on drafts, submission
// validation; Saving Drafts, Including Returned Rework; Submission and
// Pre-Submission Review: duplicate warning, submit effects; Active-Time
// Measurement).
//
// Each handler is `(tx, { input, record, actor }, deps)`: DATA's action
// entry has run the body schema, visibility, baseVersion, permission and
// responsibility checks, and `deps` holds the sibling functions
// (`createEvalDeps` plus `iam.canSee`). Inside the handler the order is the
// status precondition (INVALID_TRANSITION, then CONFIG_CHANGED), then
// business validation with every failing path at once, then the effects.
// No handler reads the ambient clock: every instant is `tx.now`.
// Test data only: this module holds no record and no PHI.
import { isDeepStrictEqual } from 'node:util';

import { buildConfigSnapshot, formConfigFromSnapshot } from '../../../src/domain/configSnapshot.js';
import { parseLocalWallTime } from '../../../src/domain/dates.js';
import { maskMrn } from '../../../src/domain/masking.js';
import { closeOpenAttempt, openAttemptOf } from '../../../src/domain/sla.js';
import {
  callIdentityKey,
  DEFAULT_MIN_ENCOUNTER_DATE,
  diffEvaluationVersions,
  encounterLocalProblem,
  mergeContentPatch,
  refreshFlagSnapshots,
  scoreContent,
  snippetUsesOf,
  timeToSubmitBusinessHours as timeToSubmitOf,
  TRANSITIONS,
  validateEvaluationForSubmit,
} from '../../../src/domain/workflow.js';
import { AppError, invalidTransition, pickWinningError } from '../../http/errors.js';
import { afterChange, endStage, lifecycleAudit, notifyRequest, openStage, programContext, toAppError, withActiveTime } from './kit.js';

const QAS_STAGES = Object.freeze(['qas_submission', 'qas_rework']);
const QA_LEAD_POOL = Object.freeze({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

export const PROGRAM_MESSAGE = 'Choose an active program you are assigned to.';
const NOT_REMOVABLE_MESSAGE = 'The encounter date and time can be changed but not removed once the SLA has started.';

// @spec EVAL-ERR-001, EVAL-API-012
export function validationFailed(fields, details = {}) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields, details });
}

function hasProblems(fields) {
  return Object.keys(fields).length > 0;
}

/** The QAS-stage attempt open on the evaluation, or null. */
function openQasAttempt(evaluation) {
  const open = openAttemptOf(evaluation);
  return open && QAS_STAGES.includes(open.stageType) ? open : null;
}

/** `settings.evaluation.minEncounterDate`, or the default while the section was never saved. */
// @spec EVAL-SETTING-005
function minEncounterDate(tx) {
  return tx.get('settings', 'settings')?.evaluation?.minEncounterDate ?? DEFAULT_MIN_ENCOUNTER_DATE;
}

// ---------------------------------------------------------------------------
// The record and its content

function emptyContent(timezone) {
  return {
    careNavigatorId: null,
    careNavigatorNameSnapshot: null,
    mrn: null,
    encounterTypeId: null,
    encounterTypeNameSnapshot: null,
    encounterLocal: null,
    timezone,
    encounterAtIso: null,
    sourceReference: null,
    results: {},
    flags: {},
    overallComment: null,
  };
}

/** A new never-submitted draft (EVAL design, The Evaluation Record); envelope stamps come at commit. */
function newEvaluation({ id, program, actor, qasName, timezone }) {
  return {
    id,
    deleted: null,
    programCode: program.id,
    programNameSnapshot: program.name,
    qasUserId: actor.userId,
    qasNameSnapshot: qasName,
    assignedQasUserId: actor.userId,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    status: 'draft',
    currentVersionNumber: 0,
    submittedAtIso: null,
    closedAtIso: null,
    content: emptyContent(timezone),
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    configSnapshot: null,
    draftConfigRevision: null,
    draftConfigBasis: null,
    encounterFirstEnteredAtIso: null,
    timeToSubmitBusinessHours: null,
    timeToSubmitHistory: [],
    validation: { counted: false, validatedVersionNumber: null, validatedAtIso: null, validatedByUserId: null, basis: null },
    activeTime: [],
    versions: [],
    reviewDecisions: [],
    reworkHistory: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    administrativeReopenings: [],
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
    slaAttempts: [],
  };
}

/**
 * Save-time validation of a content patch (EVAL design, Save-time
 * validation): rubric and flag codes of the applicable configuration, the
 * encounter bounds in the evaluation timezone, the encounter that cannot be
 * removed once the SLA started, and eligibility of newly set references.
 * @returns {Record<string, string>} failing paths
 */
// @spec EVAL-PATCH-009, EVAL-PATCH-011, EVAL-SAVE-001, EVAL-SAVE-002, EVAL-SAVE-008, EVAL-SAVE-009, EVAL-SAVE-010, EVAL-SAVE-011, EVAL-SAVE-012, EVAL-SAVE-013, EVAL-SAVE-014, EVAL-SETTING-001, EVAL-REC-050
function saveProblems(tx, deps, { programCode, stored, encounterStarted, patch, config, timezone }) {
  const fields = {};
  const rubricCodes = new Set(config.rubrics.map((r) => r.code));
  const flagCodes = new Set(config.offeredFlags.map((f) => f.code));
  for (const code of Object.keys(patch.results ?? {})) {
    if (!rubricCodes.has(code)) fields[`content.results.${code}`] = 'This rubric is not part of the program configuration.';
  }
  for (const [code, value] of Object.entries(patch.flags ?? {})) {
    if (value !== null && !flagCodes.has(code)) fields[`content.flags.${code}`] = 'This flag is not offered in the program configuration.';
  }
  if (patch.encounterLocal === null) {
    if (encounterStarted) fields['content.encounterLocal'] = NOT_REMOVABLE_MESSAGE;
  } else if (patch.encounterLocal !== undefined) {
    const problem = encounterLocalProblem(patch.encounterLocal, timezone, tx.now, minEncounterDate(tx));
    if (problem) fields['content.encounterLocal'] = problem;
  }
  const cn = patch.careNavigatorId;
  if (cn != null && cn !== stored.careNavigatorId && !deps.mdata.isEligibleCareNavigator(tx, programCode, cn)) {
    fields['content.careNavigatorId'] = 'Choose an active Care Navigator assigned to this program.';
  }
  const ent = patch.encounterTypeId;
  if (ent != null && ent !== stored.encounterTypeId && !deps.mdata.isEligibleEncounterType(tx, programCode, ent)) {
    fields['content.encounterTypeId'] = 'Choose an active encounter type of this program.';
  }
  return fields;
}

/** Merges the patch and fills the server fields it touches (name snapshots, the UTC encounter instant). */
function applyPatch(tx, deps, program, content, patch) {
  const next = mergeContentPatch(content, patch);
  if (patch.careNavigatorId !== undefined) {
    next.careNavigatorNameSnapshot = patch.careNavigatorId === null ? null : (deps.mdata.careNavigatorById(tx, patch.careNavigatorId)?.name ?? null);
  }
  if (patch.encounterTypeId !== undefined) {
    next.encounterTypeNameSnapshot =
      patch.encounterTypeId === null ? null : ((program?.encounterTypes ?? []).find((e) => e.id === patch.encounterTypeId)?.label ?? null);
  }
  if (patch.encounterLocal !== undefined) {
    next.encounterAtIso = patch.encounterLocal === null ? null : parseLocalWallTime(patch.encounterLocal, next.timezone);
  }
  return next;
}

/** The compact drift basis of a draft configuration (EVAL-REC-049). */
function basisOf(config) {
  return {
    rubrics: config.rubrics.map(({ code, weight }) => ({ code, weight })),
    classificationBands: config.classificationBands.map(({ key, minScore }) => ({ key, minScore })),
    offeredFlags: config.offeredFlags.map(({ code, kind, severity }) => ({ code, kind, severity })),
  };
}

/** The result and flag codes of `content` that `config` does not offer. */
function codesOutside(content, config) {
  const rubricCodes = new Set(config.rubrics.map((r) => r.code));
  const flagCodes = new Set(config.offeredFlags.map((f) => f.code));
  return {
    rubricCodes: Object.keys(content.results ?? {}).filter((code) => !rubricCodes.has(code)),
    flagCodes: Object.keys(content.flags ?? {}).filter((code) => !flagCodes.has(code)),
  };
}

/**
 * Applies the current draft configuration to a never-submitted draft: drops
 * results and flag selections whose codes left it and refreshes every
 * selected flag's kind, severity and name snapshot.
 */
// @spec EVAL-DRIFT-003, EVAL-DRIFT-004, EVAL-DRIFT-006, EVAL-DRIFT-007, EVAL-REC-049, EVAL-REC-020, MDATA-CFG-018
function applyDraftConfig(content, config) {
  const outside = codesOutside(content, config);
  const results = Object.fromEntries(Object.entries(content.results).filter(([code]) => !outside.rubricCodes.includes(code)));
  const flags = Object.fromEntries(Object.entries(content.flags).filter(([code]) => !outside.flagCodes.includes(code)));
  return {
    content: refreshFlagSnapshots({ ...content, results, flags }, config.offeredFlags),
    droppedRubricCodes: outside.rubricCodes,
    droppedFlagCodes: outside.flagCodes,
  };
}

/**
 * The drift between the basis a draft stored and the current configuration
 * (master-data design, Configuration revision, rules for drafts). Without a
 * stored basis (an uncreated form) only the content's codes outside the
 * configuration are reported.
 */
function driftOf(basis, config, content) {
  if (!basis) {
    const outside = codesOutside(content, config);
    return { removedRubricCodes: outside.rubricCodes, addedRubricCodes: [], removedFlagCodes: outside.flagCodes, addedFlagCodes: [], changedWeights: [], changedBands: [] };
  }
  const now = basisOf(config);
  const codes = (list) => list.map((entry) => entry.code);
  const minus = (a, b) => a.filter((code) => !b.includes(code));
  const weightOf = new Map(now.rubrics.map((r) => [r.code, r.weight]));
  const bandOf = new Map(now.classificationBands.map((b) => [b.key, b.minScore]));
  return {
    removedRubricCodes: minus(codes(basis.rubrics), codes(now.rubrics)),
    addedRubricCodes: minus(codes(now.rubrics), codes(basis.rubrics)),
    removedFlagCodes: minus(codes(basis.offeredFlags), codes(now.offeredFlags)),
    addedFlagCodes: minus(codes(now.offeredFlags), codes(basis.offeredFlags)),
    changedWeights: basis.rubrics
      .filter((r) => weightOf.has(r.code) && weightOf.get(r.code) !== r.weight)
      .map((r) => ({ code: r.code, from: r.weight, to: weightOf.get(r.code) })),
    changedBands: basis.classificationBands
      .filter((b) => bandOf.get(b.key) !== b.minScore)
      .map((b) => ({ key: b.key, from: b.minScore, to: bandOf.get(b.key) ?? null })),
  };
}

/**
 * The read projection's `configDrift` of a never-submitted draft: null while
 * the active configuration matches the stored basis (or, without a basis,
 * while the content holds no code outside it), else the current revision and
 * the drift. Reads nothing beyond its arguments.
 */
// @spec EVAL-API-009, EVAL-DRIFT-001
export function draftConfigDrift(basis, config, content) {
  const drift = driftOf(basis, config, content ?? {});
  const matches = basis ? isDeepStrictEqual(basis, basisOf(config)) : Object.values(drift).every((list) => list.length === 0);
  return matches ? null : { configRevision: config.configRevision, ...drift };
}

/** MDATA's `409 CONFIG_CHANGED` with the current revision and the drift. */
// @spec EVAL-ERR-007, EVAL-SUBMIT-026, MDATA-CFG-010
function configChanged(basis, config, content) {
  return new AppError({
    code: 'CONFIG_CHANGED',
    status: 409,
    message: 'The program configuration changed after this form loaded. Review the changes, save the draft and submit again.',
    details: { configRevision: config.configRevision, drift: driftOf(basis, config, content) },
  });
}

/** The audit `changes` of a content change: each changed path, never its values (EVAL design, Decisions row 'Lifecycle audit details'). */
// @spec EVAL-VERSION-005
function contentChanges(before, after) {
  return diffEvaluationVersions({ content: before }, { content: after }).map(({ path }) => ({ field: path, from: null, to: null }));
}

// ---------------------------------------------------------------------------
// Submission

/**
 * The other non-deleted evaluations of the program with the same duplicate
 * key, each `{ id, status, mrnMasked, qasNameSnapshot, canOpen }`.
 */
// @spec EVAL-DUP-003, EVAL-DUP-004, EVAL-DUP-009, IAM-MRN-015
export function duplicateMatches(tx, deps, evaluation, content, actor) {
  const key = callIdentityKey({ programCode: evaluation.programCode, content });
  if (!key) return [];
  return tx
    .list('evaluations', { programCode: evaluation.programCode })
    .filter((e) => e.id !== evaluation.id && !e.deleted && callIdentityKey({ programCode: e.programCode, content: e.content }) === key)
    .map((e) => ({
      id: e.id,
      status: e.status,
      mrnMasked: maskMrn(e.content?.mrn),
      qasNameSnapshot: e.qasNameSnapshot,
      canOpen: deps.iam.canSee(actor, 'evaluations', e, tx) === true,
    }));
}

/** The duplicate acknowledgement rule: every match listed (the reason length is the body schema's). */
// @spec EVAL-DUP-005, EVAL-DUP-006
function acknowledgementProblems(matches, acknowledgement) {
  if (matches.length === 0) return {};
  if (!acknowledgement) return { duplicateAcknowledgement: 'This call may already be audited. Review the possible duplicates and give a reason to submit.' };
  const listed = new Set(acknowledgement.matchedEvaluationIds);
  if (matches.some((m) => !listed.has(m.id))) {
    return { 'duplicateAcknowledgement.matchedEvaluationIds': 'More possible duplicates were found. Review them and acknowledge each one to submit.' };
  }
  return {};
}

/**
 * The breach documentation check of completing the open QAS-stage attempt
 * now, without writing anything: SLA's `BREACH_DOCUMENTATION_REQUIRED` as
 * an AppError, or null.
 */
// @spec SLA-CLOCK-005, SLA-BREACH-003, SLA-BREACH-012, SLA-BREACH-013, SLA-BREACH-014, SLA-BREACH-025
// @spec EVAL-ERR-003, EVAL-ERR-004, SLA-BREACH-027
function breachFailure(evaluation, { now, breach, activeCategories, actorUserId }) {
  if (!openQasAttempt(evaluation)) return null;
  try {
    closeOpenAttempt(evaluation, { atIso: now, closureReason: 'submitted', actorUserId, breach: breach ?? null, activeCategories });
    return null;
  } catch (error) {
    const appError = toAppError(error);
    if (appError?.code === 'BREACH_DOCUMENTATION_REQUIRED') return appError;
    throw appError;
  }
}

/**
 * The program and content rules of a submission, every failing path at once,
 * after the save-time `saveFields`: what submit and `submitPreview` report in
 * `fields` (the configuration revision, duplicate acknowledgement and breach
 * inputs are the caller's).
 */
// @spec EVAL-SUBMIT-001, EVAL-SUBMIT-028, EVAL-SNIP-003, EVAL-PREVIEW-007
function submissionFields(tx, deps, { content, formConfig, program, firstSubmission, saveFields }) {
  const fields = { ...saveFields };
  if (firstSubmission && program?.status !== 'active') fields.programCode = 'The program is inactive. Submit once it is reactivated.';
  const snippets = (id) => deps.mdata.snippetById(tx, id);
  const contentFields = validateEvaluationForSubmit(content, { ...formConfig, minEncounterDate: minEncounterDate(tx) }, tx.now, snippets);
  for (const [path, message] of Object.entries(contentFields)) if (!fields[path]) fields[path] = message;
  return fields;
}

/**
 * What saving `patch` and then submitting would check, writing nothing: the
 * content a save would leave (the stored draft or rework, or an empty form
 * when `record` is null), the configuration it is checked against (the
 * active draft configuration before the first submission, the frozen
 * snapshot after it) and `fields`, every failing save and submit path except
 * the configuration revision, duplicate acknowledgement and breach inputs.
 * @param {{ get: Function, list: Function, now: string }} tx a read view
 */
// @spec EVAL-PREVIEW-002, EVAL-PREVIEW-003, EVAL-PREVIEW-004, EVAL-PREVIEW-007, EVAL-SNIP-001
export function previewSubmission(tx, deps, { record, program, patch, timezone }) {
  const firstSubmission = !(record?.versions?.length > 0);
  const stored = record?.content ?? emptyContent(timezone);
  const config = firstSubmission ? deps.mdata.draftConfigFor(tx, program.id) : formConfigFromSnapshot(record.configSnapshot);
  const saveFields = saveProblems(tx, deps, {
    programCode: program.id,
    stored,
    encounterStarted: Boolean(record?.encounterFirstEnteredAtIso),
    patch,
    config,
    timezone: stored.timezone,
  });
  const merged = applyPatch(tx, deps, program, stored, patch);
  const content = firstSubmission ? applyDraftConfig(merged, config).content : refreshFlagSnapshots(merged, config.offeredFlags);
  const fields = submissionFields(tx, deps, { content, formConfig: config, program, firstSubmission, saveFields });
  return { content, config, fields };
}

/**
 * Every submission rule at once (EVAL design, Submission validation; Pipeline
 * and check order, business validation): the program and configuration
 * revision of a first submission, the content rules, duplicates and breach
 * documentation. Throws the winning code carrying every failing path and
 * details block; returns the duplicate matches.
 */
// @spec EVAL-SUBMIT-002, EVAL-SUBMIT-013, EVAL-SUBMIT-026, EVAL-ERR-002, EVAL-ERR-005, SLA-BREACH-016, EVAL-CHECK-024, MDATA-PLIFE-022
async function checkSubmission(tx, deps, evaluation, { content, formConfig, program, firstSubmission, input, actor, saveFields = {} }) {
  const fields = submissionFields(tx, deps, { content, formConfig, program, firstSubmission, saveFields });
  if (firstSubmission && input.configRevision === undefined) fields.configRevision = 'Send the configuration revision the form was scored against.';
  const matches = duplicateMatches(tx, deps, evaluation, content, actor);
  const ackFields = acknowledgementProblems(matches, input.duplicateAcknowledgement);
  Object.assign(fields, ackFields);

  // pickWinningError keeps the winner's code and merges every failure's fields and details.
  const failures = [];
  if (hasProblems(fields)) failures.push(validationFailed(fields, hasProblems(ackFields) ? { duplicateMatches: matches } : {}));
  const { activeCategories } = await programContext(tx, deps, evaluation.programCode);
  const breach = breachFailure(evaluation, { now: tx.now, breach: input.breach, activeCategories, actorUserId: actor.userId });
  if (breach) failures.push(breach);
  if (failures.length > 0) throw pickWinningError(failures);
  return matches;
}

/** Content with each result's `nameSnapshot` and `weightSnapshot` from the configuration snapshot. */
function withResultSnapshots(content, configSnapshot) {
  const byCode = new Map(configSnapshot.rubrics.map((r) => [r.code, r]));
  const results = Object.fromEntries(
    Object.entries(content.results).map(([code, result]) => {
      const rubric = byCode.get(code);
      return [code, rubric ? { ...result, nameSnapshot: rubric.name, weightSnapshot: rubric.weight } : result];
    }),
  );
  return { ...content, results };
}

/**
 * The submit effects of EVAL design, Submit effects, steps 1 to 6, on an
 * evaluation already checked: active time on the QAS-stage attempt, its
 * completion (breach documented when required), the snapshot and server
 * fields of a first submission, the version, the rework and correction
 * entries of a resubmission, the duplicate acknowledgement, and the
 * `qa_lead_review` attempt sized by the new effective severity. Writes
 * nothing to the store itself.
 */
// @spec EVAL-SUBMIT-014, EVAL-SUBMIT-015, EVAL-SUBMIT-016, EVAL-SUBMIT-017, EVAL-SUBMIT-018, EVAL-SUBMIT-019, EVAL-SUBMIT-020, EVAL-SUBMIT-021, EVAL-SUBMIT-022, EVAL-SUBMIT-023, EVAL-SUBMIT-025, EVAL-SUBMIT-027
// @spec EVAL-REC-011, EVAL-REC-021, EVAL-REC-024, EVAL-REC-026, EVAL-REC-028, EVAL-REC-029, EVAL-REC-032, EVAL-REC-046, EVAL-REC-048, EVAL-SNIP-002, EVAL-VERSION-001, EVAL-REWORK-007, EVAL-REWORK-008
// @spec SLA-ALLOW-007, SLA-ATTEMPT-002, SLA-ATTEMPT-004, SLA-CAL-002, SLA-HOURS-009, SLA-BREACH-010, SLA-INV-017, SLA-STAGE-024
// @spec EVAL-REC-035, EVAL-CHECK-009, SLA-STAGE-004, SLA-STAGE-005, SLA-STAGE-006, EVAL-COUNT-002, MDATA-SNAP-020, MDATA-SNAP-021
async function completeSubmission(tx, deps, evaluation, { content, draftConfig, firstSubmission, matches, input, actor }) {
  const now = tx.now;
  let next = withActiveTime(evaluation, { input, attemptId: openQasAttempt(evaluation)?.id ?? null, actor, tx });
  const ended = await endStage(tx, deps, next, {
    kind: 'complete',
    closureReason: firstSubmission ? 'submitted' : 'resubmitted',
    actorUserId: actor.userId,
    breach: input.breach ?? null,
  });
  next = ended.evaluation;

  const configSnapshot = firstSubmission ? buildConfigSnapshot(draftConfig, deps.mdata.organizationSettings(tx).name, now) : next.configSnapshot;
  const formConfig = formConfigFromSnapshot(configSnapshot);
  let submitted = refreshFlagSnapshots(content, formConfig.offeredFlags);
  if (firstSubmission) submitted = withResultSnapshots(submitted, configSnapshot);
  const scores = scoreContent(submitted, formConfig);
  const versionNumber = next.versions.length + 1;
  const version = {
    id: tx.allocateId('VER'),
    versionNumber,
    reasonKey: firstSubmission ? 'submitted' : 'rework_resubmitted',
    createdAtIso: now,
    createdByUserId: actor.userId,
    createdByRole: actor.role,
    programCode: next.programCode,
    content: structuredClone(submitted),
    score: scores.score,
    scoreClassification: scores.scoreClassification,
    effectiveSeverity: scores.effectiveSeverity,
    configSnapshot: structuredClone(configSnapshot),
    snippetUses: snippetUsesOf(submitted, (id) => deps.mdata.snippetById(tx, id)),
  };

  // Time to submit: business hours from the encounter to the first submission,
  // under the calendar snapshot of the first qas_submission attempt chain.
  const submittedAtIso = firstSubmission ? now : next.submittedAtIso;
  const hoursToSubmit = (encounterAtIso) => timeToSubmitOf({ ...next, submittedAtIso }, encounterAtIso);
  let timeToSubmitBusinessHours = next.timeToSubmitBusinessHours;
  const timeToSubmitHistory = [...next.timeToSubmitHistory];
  const reworkHistory = [...next.reworkHistory];
  const encounterCorrectionHistory = [...next.encounterCorrectionHistory];
  const careNavigatorCorrectionHistory = [...next.careNavigatorCorrectionHistory];
  let changedPaths = [];

  if (firstSubmission) {
    timeToSubmitBusinessHours = hoursToSubmit(submitted.encounterAtIso);
    timeToSubmitHistory.push(timeToSubmitBusinessHours);
  } else {
    const previous = next.versions.at(-1);
    const returned = next.reworkHistory.filter((entry) => entry.kind === 'returned').at(-1);
    const context = { actorUserId: actor.userId, actorRole: actor.role, workflowContext: 'qas_rework', relatedVersionNumber: versionNumber };
    if (previous.content.encounterLocal !== submitted.encounterLocal) {
      const recalculated = hoursToSubmit(submitted.encounterAtIso);
      encounterCorrectionHistory.push({
        id: tx.allocateId('HIS'),
        priorLocal: previous.content.encounterLocal,
        correctedLocal: submitted.encounterLocal,
        reason: returned.returnReason,
        actorUserId: context.actorUserId,
        actorRole: context.actorRole,
        correctedAtIso: now,
        workflowContext: context.workflowContext,
        relatedVersionNumber: versionNumber,
        priorTimeToSubmitBusinessHours: timeToSubmitBusinessHours,
        recalculatedTimeToSubmitBusinessHours: recalculated,
      });
      timeToSubmitBusinessHours = recalculated;
      timeToSubmitHistory.push(recalculated);
    }
    if (previous.content.careNavigatorId !== submitted.careNavigatorId) {
      careNavigatorCorrectionHistory.push({
        id: tx.allocateId('HIS'),
        fromCareNavigatorId: previous.content.careNavigatorId,
        fromNameSnapshot: previous.content.careNavigatorNameSnapshot,
        toCareNavigatorId: submitted.careNavigatorId,
        toNameSnapshot: submitted.careNavigatorNameSnapshot,
        reason: returned.returnReason,
        actorUserId: context.actorUserId,
        actorRole: context.actorRole,
        workflowContext: context.workflowContext,
        atIso: now,
        relatedVersionNumber: versionNumber,
      });
    }
    changedPaths = diffEvaluationVersions(previous, version);
    reworkHistory.push({
      id: tx.allocateId('HIS'),
      kind: 'resubmitted',
      round: returned.round,
      resubmittedAtIso: now,
      resubmittedByUserId: actor.userId,
      resubmittedVersionNumber: versionNumber,
      scoreBefore: next.score,
      scoreAfter: scores.score,
      classificationBefore: next.scoreClassification,
      classificationAfter: scores.scoreClassification,
      effectiveSeverityBefore: next.effectiveSeverity,
      effectiveSeverityAfter: scores.effectiveSeverity,
      changedPaths,
    });
  }

  const acknowledgement = matches.length > 0 ? input.duplicateAcknowledgement : null;
  const duplicateAcknowledgements = acknowledgement
    ? [
        ...next.duplicateAcknowledgements,
        {
          id: tx.allocateId('HIS'),
          matchedEvaluationIds: [...acknowledgement.matchedEvaluationIds],
          reason: acknowledgement.reason,
          actorUserId: actor.userId,
          atIso: now,
          versionNumber,
        },
      ]
    : next.duplicateAcknowledgements;

  next = {
    ...next,
    status: 'submitted',
    content: submitted,
    configSnapshot,
    currentVersionNumber: versionNumber,
    versions: [...next.versions, version],
    score: scores.score,
    scoreClassification: scores.scoreClassification,
    effectiveSeverity: scores.effectiveSeverity,
    submittedAtIso,
    timeToSubmitBusinessHours,
    timeToSubmitHistory,
    reworkHistory,
    encounterCorrectionHistory,
    careNavigatorCorrectionHistory,
    duplicateAcknowledgements,
  };
  const opened = await openStage(tx, deps, next, {
    stageType: 'qa_lead_review',
    owner: QA_LEAD_POOL,
    startBasis: 'transition',
    effectiveSeverity: scores.effectiveSeverity,
  });
  return { evaluation: opened.evaluation, closed: ended.closed, openedAttemptId: opened.attemptId, version, changedPaths, acknowledgement };
}

/** The lifecycle audit event and the notification request of a submission. */
// @spec EVAL-SUBMIT-024, EVAL-CHECK-019, EVAL-CHECK-022, EVAL-CHECK-025, EVAL-IFACE-003, EVAL-IFACE-004, EVAL-IFACE-005, EVAL-VERSION-005
async function recordSubmission(tx, done, { firstSubmission, actor }) {
  const details = {
    closedAttemptId: done.closed?.attemptId ?? null,
    outcome: done.closed?.outcome ?? null,
    openedAttemptId: done.openedAttemptId,
    versionNumber: done.version.versionNumber,
  };
  if (!firstSubmission) details.changedPaths = done.changedPaths.map((change) => change.path);
  if (done.acknowledgement) {
    details.duplicateAcknowledgement = { matchedEvaluationIds: [...done.acknowledgement.matchedEvaluationIds], reason: done.acknowledgement.reason };
  }
  await lifecycleAudit(tx, { action: firstSubmission ? 'submitted' : 'resubmitted', evaluation: done.evaluation, details });
  tx.requestNotifications(
    notifyRequest(done.evaluation, {
      type: firstSubmission ? 'evaluation_submitted' : 'evaluation_resubmitted',
      occurrenceRef: done.version.id,
      actorUserId: actor.userId,
    }),
  );
}

// ---------------------------------------------------------------------------
// Handlers

/**
 * `create`: a draft (or, with `submit: true`, a submitted evaluation) in a
 * program that is active and in the actor's programs, `EV-<n>` allocated in
 * this transaction, the QAS Submission SLA started when the content holds a
 * valid encounter date-time.
 */
// @spec EVAL-API-001, EVAL-API-002, EVAL-API-003, EVAL-STATE-001, EVAL-STATE-002, EVAL-CREATE-003, EVAL-CREATE-008, EVAL-CREATE-011, EVAL-CREATE-018, EVAL-CREATE-019, EVAL-CREATE-020, EVAL-CREATE-021
// @spec EVAL-REC-004, EVAL-REC-005, EVAL-REC-006, EVAL-REC-007, EVAL-REC-014, EVAL-REC-015, EVAL-REC-016, EVAL-REC-017, EVAL-REC-018, EVAL-REC-027, EVAL-CHECK-018, EVAL-SNIP-001, IAM-APPLY-010, DATA-CHECK-007, DATA-ID-006
// @spec EVAL-CREATE-010, EVAL-ERR-009, EVAL-REC-003, SLA-STAGE-001, SLA-STAGE-003, SLA-STAGE-026, EVAL-COUNT-002, MDATA-PLIFE-021
export async function create(tx, { input, actor }, deps) {
  const program = deps.mdata.programByCode(tx, input.programCode);
  const inScope = actor.isAdministrator === true || actor.programCodes?.has?.(input.programCode) === true;
  if (!program || program.deleted || program.status !== 'active' || !inScope) throw validationFailed({ programCode: PROGRAM_MESSAGE });

  const { calendar } = await programContext(tx, deps, program.id);
  const config = deps.mdata.draftConfigFor(tx, program.id);
  const submitting = input.submit === true;
  if (submitting && input.configRevision !== config.configRevision) throw configChanged(null, config, input.content);

  const directory = await deps.iam.directory(tx);
  const qasName = directory.find((user) => user.id === actor.userId)?.name ?? '';
  let evaluation = newEvaluation({ id: tx.allocateId('evaluation'), program, actor, qasName, timezone: calendar.timezone });
  const patch = input.content;
  const saveFields = saveProblems(tx, deps, {
    programCode: program.id,
    stored: evaluation.content,
    encounterStarted: false,
    patch,
    config,
    timezone: calendar.timezone,
  });
  const { content } = applyDraftConfig(applyPatch(tx, deps, program, evaluation.content, patch), config);
  evaluation = { ...evaluation, content, draftConfigRevision: config.configRevision, draftConfigBasis: basisOf(config) };

  let matches = [];
  if (submitting) {
    matches = await checkSubmission(tx, deps, evaluation, { content, formConfig: config, program, firstSubmission: true, input, actor, saveFields });
  } else if (hasProblems(saveFields)) {
    throw validationFailed(saveFields);
  }

  let openedAttemptId = null;
  if (content.encounterLocal) {
    const opened = await openStage(tx, deps, { ...evaluation, encounterFirstEnteredAtIso: tx.now }, {
      stageType: 'qas_submission',
      owner: { ownerKind: 'user', ownerUserId: actor.userId, chosen: false },
      startBasis: submitting ? 'submit' : 'first_save',
      directory,
    });
    evaluation = opened.evaluation;
    openedAttemptId = opened.attemptId;
  }
  const createdEvaluation = evaluation;
  let done = null;
  if (submitting) {
    done = await completeSubmission(tx, deps, evaluation, { content, draftConfig: config, firstSubmission: true, matches, input, actor });
    evaluation = done.evaluation;
  } else {
    evaluation = withActiveTime(evaluation, { input, attemptId: openedAttemptId, actor, tx });
  }

  tx.insert('evaluations', evaluation);
  await lifecycleAudit(tx, { action: 'created', evaluation: createdEvaluation, details: { openedAttemptId } });
  if (done) await recordSubmission(tx, done, { firstSubmission: true, actor });
  await afterChange(tx, deps, null, evaluation, { action: 'create', actorUserId: actor.userId });
  return { primary: { collection: 'evaluations', id: evaluation.id } };
}

/**
 * `update`: merges a content patch into a draft or a returned evaluation's
 * working copy, keeps the status, opens `qas_submission` on a draft's first
 * save holding a valid encounter, and on a never-submitted draft applies the
 * current draft configuration and stores the drift basis.
 */
// @spec EVAL-STATE-003, EVAL-PATCH-001, EVAL-PATCH-002, EVAL-PATCH-010, EVAL-CHECK-016, EVAL-SAVE-015, EVAL-SAVE-016, EVAL-REWORK-004, EVAL-REWORK-005, EVAL-REWORK-006
// @spec EVAL-CREATE-018, EVAL-CREATE-020, EVAL-REC-027, EVAL-REC-015, EVAL-REC-016, EVAL-SNIP-001, EVAL-DRIFT-007, IAM-MRN-014
// @spec EVAL-REC-003, SLA-STAGE-001, SLA-STAGE-002, EVAL-COUNT-002, EVAL-ERR-008, MDATA-SNAP-016
export async function update(tx, { input, record, actor }, deps) {
  const allowedFrom = TRANSITIONS.update.from;
  if (!allowedFrom.includes(record.status)) throw invalidTransition(record, allowedFrom);
  const program = deps.mdata.programByCode(tx, record.programCode);
  const config = record.configSnapshot ? formConfigFromSnapshot(record.configSnapshot) : deps.mdata.draftConfigFor(tx, record.programCode);
  const patch = input.content;
  const fields = saveProblems(tx, deps, {
    programCode: record.programCode,
    stored: record.content,
    encounterStarted: Boolean(record.encounterFirstEnteredAtIso),
    patch,
    config,
    timezone: record.content.timezone,
  });
  if (hasProblems(fields)) throw validationFailed(fields);

  let next = { ...record };
  const merged = applyPatch(tx, deps, program, record.content, patch);
  const details = { openedAttemptId: null };
  if (record.configSnapshot) {
    next.content = refreshFlagSnapshots(merged, config.offeredFlags);
  } else {
    const applied = applyDraftConfig(merged, config);
    next = { ...next, content: applied.content, draftConfigRevision: config.configRevision, draftConfigBasis: basisOf(config) };
    details.droppedRubricCodes = applied.droppedRubricCodes;
    details.droppedFlagCodes = applied.droppedFlagCodes;
  }
  if (record.status === 'draft' && !record.encounterFirstEnteredAtIso && next.content.encounterLocal) {
    const opened = await openStage(tx, deps, { ...next, encounterFirstEnteredAtIso: tx.now }, {
      stageType: 'qas_submission',
      owner: { ownerKind: 'user', ownerUserId: record.assignedQasUserId, chosen: false },
      startBasis: 'first_save',
    });
    next = opened.evaluation;
    details.openedAttemptId = opened.attemptId;
  }
  next = withActiveTime(next, { input, attemptId: openQasAttempt(next)?.id ?? null, actor, tx });

  tx.update('evaluations', record.id, next);
  await lifecycleAudit(tx, { action: 'draft_saved', evaluation: next, changes: contentChanges(record.content, next.content), details });
  await afterChange(tx, deps, record, next, { action: 'update', actorUserId: actor.userId });
  return { primary: { collection: 'evaluations', id: record.id } };
}

/**
 * `submit`: first submission of a never-submitted draft (configuration
 * revision and active program required) or resubmission of a returned
 * evaluation (validated against its frozen snapshot).
 */
// @spec EVAL-STATE-004, EVAL-SUBMIT-002, EVAL-SUBMIT-003, EVAL-SUBMIT-013, EVAL-SUBMIT-026, EVAL-ERR-007, EVAL-DRIFT-009, EVAL-PREVIEW-014, EVAL-PREVIEW-015, EVAL-REWORK-006, EVAL-CHECK-024
// @spec EVAL-COUNT-002, EVAL-ERR-008, MDATA-CFG-008, MDATA-CFG-009, MDATA-CFG-011, MDATA-SNAP-002, MDATA-CFG-012, MDATA-PLIFE-022
export async function submit(tx, { input, record, actor }, deps) {
  const allowedFrom = TRANSITIONS.submit.from;
  if (!allowedFrom.includes(record.status)) throw invalidTransition(record, allowedFrom);
  const firstSubmission = record.versions.length === 0;
  const program = deps.mdata.programByCode(tx, record.programCode);
  let draftConfig = null;
  let formConfig;
  if (firstSubmission) {
    draftConfig = deps.mdata.draftConfigFor(tx, record.programCode);
    const outside = codesOutside(record.content, draftConfig);
    const revisionChanged = input.configRevision !== undefined && input.configRevision !== draftConfig.configRevision;
    if (revisionChanged || outside.rubricCodes.length > 0 || outside.flagCodes.length > 0) {
      throw configChanged(record.draftConfigBasis, draftConfig, record.content);
    }
    formConfig = draftConfig;
  } else {
    formConfig = formConfigFromSnapshot(record.configSnapshot);
  }
  const content = refreshFlagSnapshots(record.content, formConfig.offeredFlags);
  const matches = await checkSubmission(tx, deps, record, { content, formConfig, program, firstSubmission, input, actor });

  const done = await completeSubmission(tx, deps, record, { content, draftConfig, firstSubmission, matches, input, actor });
  tx.update('evaluations', record.id, done.evaluation);
  await recordSubmission(tx, done, { firstSubmission, actor });
  await afterChange(tx, deps, record, done.evaluation, { action: 'submit', actorUserId: actor.userId });
  return { primary: { collection: 'evaluations', id: record.id } };
}
