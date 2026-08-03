// EVAL's read-only pre-submission review (evaluation-workflow design:
// Submission and Pre-Submission Review, Pre-submission review; Duplicate-
// evaluation warning; Live score preview; Active-Time Measurement, Never
// projected; Code modules; Decisions row "Where `submitPreview` lives").
//
// `submitPreviewQuery(view, { input, actor }, deps)` is the handler of
// `POST /api/evaluations/queries/submitPreview`, registered with DATA's
// `platform.query` by server/components/eval.js, which binds `deps` (EVAL's
// sibling functions with IAM's `canSee` and `canPerform`). The body schema
// (`evaluationRequestSchemas.submitPreview`) has already refused unknown keys,
// `activeSeconds` among them. With `evaluationId` it merges the unsaved
// `contentPatch` onto the stored draft or rework the caller may see and
// submit; without it, `programCode` and `contentPatch` describe a form not yet
// created. It runs the submit checks of drafting.js and writes nothing.
// The response carries the MRN masked only and never `activeTime`.
// Test data only: this module holds no record and no PHI.
import { maskMrn } from '../../../src/domain/masking.js';
import { attemptLiveState, openAttemptOf } from '../../../src/domain/sla.js';
import { diffEvaluationVersions, isRealWallTime, scoreContent, TRANSITIONS } from '../../../src/domain/workflow.js';
import { AppError, invalidTransition } from '../../http/errors.js';
import { duplicateMatches, PROGRAM_MESSAGE, previewSubmission, validationFailed } from './drafting.js';
import { programContext } from './kit.js';
import { breachRequirementOf } from './read.js';

const PREVIEW_ACTION = 'evaluations.submitPreview';
const RATED = new Set([1, 2, 3, 4, 5, 'na']);

function notFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
}

/** The submit (or create) permission and responsibility, refused as the action entry refuses them. */
function assertPermitted(deps, actor, action, record) {
  const refusal = deps.iam.canPerform(actor, action, record);
  if (!refusal) return;
  const owner = refusal === 'NOT_CURRENT_OWNER';
  throw new AppError({
    code: owner ? 'NOT_CURRENT_OWNER' : 'FORBIDDEN',
    status: 403,
    message: owner ? 'Only the current owner can take this action.' : 'Your role or program access does not allow this action.',
    details: { action: PREVIEW_ACTION },
  });
}

/** The stored draft or rework the caller may submit, or the refusal submit would give. */
function storedRecord(view, deps, actor, input) {
  const record = view.get('evaluations', input.evaluationId);
  if (!record || deps.iam.canSee(actor, 'evaluations', record, view) !== true) throw notFound();
  assertPermitted(deps, actor, 'evaluations.submit', record);
  // A deleted record is refused as the action entry refuses it (step 12.1), before the status check.
  if (record.deleted) throw invalidTransition(record, []);
  const allowedFrom = TRANSITIONS.submit.from;
  if (!allowedFrom.includes(record.status)) throw invalidTransition(record, allowedFrom);
  if (input.programCode !== undefined && input.programCode !== record.programCode) {
    throw validationFailed({ programCode: 'Leave the program out, or send the program of this evaluation.' });
  }
  return record;
}

/** The program of an uncreated form, refused as create refuses it. */
function newFormProgram(view, deps, actor, programCode) {
  if (programCode === undefined) throw validationFailed({ programCode: 'Choose a program, or send the evaluation ID.' });
  assertPermitted(deps, actor, 'evaluations.create', null);
  const program = deps.mdata.programByCode(view, programCode);
  const inScope = actor.isAdministrator === true || actor.programCodes?.has?.(programCode) === true;
  if (!program || program.deleted || program.status !== 'active' || !inScope) throw validationFailed({ programCode: PROGRAM_MESSAGE });
  return program;
}

/**
 * The open round of a rework: `{ round, returnReason, returnReasonCodes,
 * reworkTargets, changedPaths }`, the codes from the `returned_for_rework`
 * decision that opened it (none for an Administrator reopening), the changed
 * paths against the latest version with the MRN masked.
 */
// @spec EVAL-PREVIEW-009, EVAL-REWORK-008
function reworkOf(record, content) {
  const opened = record.reworkHistory.filter((entry) => entry.kind === 'returned').at(-1);
  if (record.status !== 'returned' || !opened) return null;
  const decision =
    opened.source === 'qa_lead_return'
      ? record.reviewDecisions.findLast((d) => d.decision === 'returned_for_rework' && d.decidedAtIso === opened.returnedAtIso)
      : null;
  const changedPaths = diffEvaluationVersions(record.versions.at(-1), { content }).map(({ path, from, to }) =>
    path === 'content.mrn' ? { path, from: maskMrn(from), to: maskMrn(to) } : { path, from, to },
  );
  return {
    round: opened.round,
    returnReason: opened.returnReason,
    returnReasonCodes: (decision?.returnReasonCodes ?? []).map(({ code, labelSnapshot, target }) => ({ code, labelSnapshot, target })),
    reworkTargets: [...(opened.reworkTargets ?? [])],
    changedPaths,
  };
}

/**
 * The pre-submission review `data` (EVAL design, Pre-submission review).
 * @param {{ get: Function, list: Function, now: string }} view
 * @param {{ input: { evaluationId?: string, programCode?: string, contentPatch?: object }, actor: object }} context
 * @param {object} deps EVAL's sibling functions plus IAM's `canSee` and `canPerform`
 */
// @spec EVAL-API-006, EVAL-PREVIEW-002, EVAL-PREVIEW-003, EVAL-PREVIEW-004, EVAL-PREVIEW-005, EVAL-PREVIEW-006, EVAL-PREVIEW-007, EVAL-PREVIEW-008
// @spec EVAL-PREVIEW-010, EVAL-PREVIEW-017, EVAL-PREVIEW-020, EVAL-PREVIEW-021, EVAL-DUP-009, EVAL-VIS-017, EVAL-ACTIVE-002, EVAL-ACTIVE-010, EVAL-PREVIEW-012
export async function submitPreviewQuery(view, { input, actor }, deps) {
  const record = input.evaluationId !== undefined ? storedRecord(view, deps, actor, input) : null;
  let program;
  let timezone = null;
  if (record) {
    program = deps.mdata.programByCode(view, record.programCode);
  } else {
    program = newFormProgram(view, deps, actor, input.programCode);
    timezone = (await programContext(view, deps, program.id)).calendar?.timezone ?? null;
  }

  const { content, config, fields } = previewSubmission(view, deps, { record, program, patch: input.contentPatch ?? {}, timezone });
  const scores = scoreContent(content, config);
  const rubricCodes = config.rubrics.map((rubric) => rubric.code);
  const open = record ? openAttemptOf(record) : null;

  return {
    evaluationId: record?.id ?? null,
    version: record?.version ?? null,
    header: {
      programCode: program.id,
      careNavigatorId: content.careNavigatorId ?? null,
      careNavigatorNameSnapshot: content.careNavigatorNameSnapshot ?? null,
      mrnMasked: maskMrn(content.mrn),
      encounterTypeNameSnapshot: content.encounterTypeNameSnapshot ?? null,
      encounterLocal: content.encounterLocal ?? null,
      timezone: content.timezone ?? null,
      sourceReference: content.sourceReference ?? null,
    },
    completion: { rated: rubricCodes.filter((code) => RATED.has(content.results?.[code]?.rating)).length, total: rubricCodes.length },
    score: scores.score,
    scoreClassification: scores.scoreClassification,
    effectiveSeverity: scores.effectiveSeverity,
    flags: Object.entries(content.flags ?? {})
      .filter(([, flag]) => flag)
      .map(([code, flag]) => ({ code, kind: flag.kind ?? null, severity: flag.severity ?? null, nameSnapshot: flag.nameSnapshot ?? null })),
    fields,
    // The key needs a real encounter date-time (Decisions row "Duplicate key in the preview").
    duplicateMatches: isRealWallTime(content.encounterLocal, content.timezone)
      ? duplicateMatches(view, deps, record ?? { id: null, programCode: program.id }, content, actor)
      : [],
    breachRequirement: record ? breachRequirementOf(record, { view, now: view.now }) : null,
    attempt: open ? { stageType: open.stageType, liveState: attemptLiveState(open, view.now), deadlineIso: open.deadlineIso } : null,
    configRevision: config.configRevision,
    rework: record ? reworkOf(record, content) : null,
    canSubmit: Object.keys(fields).length === 0,
  };
}
