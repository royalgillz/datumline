// EVAL's zod schemas and record invariants (evaluation-workflow design: The
// Evaluation Record, Record invariants, Transition table, Endpoints,
// Saving content: the patch, Save-time validation, Return reason codes, Bulk
// actions, Coaching response, Active-Time Measurement; Code modules:
// `src/domain/schemas/evaluation.js`, checked through DATA's
// `validate(schema, value)` wrapper over zod 4.6.7).
//
// - `evaluationRecordSchema`: the stored `evaluations` record. Shapes and
//   keys only; the cross-field rules are the record invariants below, which
//   the unit of work reports with their own codes after the schema passes.
// - `evaluationRequestSchemas`: the request bodies keyed by `create`, each
//   single action name, both bulk actions and `submitPreview`.
// - `evaluationInvariantFindings(evaluation, before)` and
//   `EVAL_INVARIANT_CODES`: record invariants 1 to 9 and 11 (invariant 10 is
//   DATA's append-only check on the arrays EVAL declares).
//
// Every object schema is strict, so an unknown key, a computed read field or
// a server-written collection in a request is a failing path of its own.
// @spec EVAL-REC-019, EVAL-REC-020, EVAL-REC-025, EVAL-REC-031, EVAL-REC-047, EVAL-REC-051, EVAL-API-011, EVAL-REC-044
import { z } from 'zod';

import { ROLE_KEYS } from '../capabilities.js';
import { classifyScore } from '../classification.js';
import { isNumericRating, NA_RATING } from '../scoring.js';
import { evaluationId, isoInstant, nullableUserId, prefixedId, programCode, recordSchema, userId } from './envelope.js';
import { isCalendarDate, SEVERITY_KEYS, SLA_STAGE_TYPES, slaAttemptSchema } from './sla.js';
import { multilineText } from './validate.js';

/** The six lifecycle status keys (EVAL-REC-043). */
// @spec EVAL-REC-043
export const EVALUATION_STATUS_KEYS = Object.freeze(['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed']);

/** EVAL's record invariant codes, `eval_inv_1` to `eval_inv_11` in the design's numbering. */
// @spec EVAL-INV-001, EVAL-INV-020
export const EVAL_INVARIANT_CODES = Object.freeze(Array.from({ length: 11 }, (_, i) => `eval_inv_${i + 1}`));

/** The counting bases of `validation.basis`: what made the evaluation count. */
// @spec UI-DS-LABEL-001
export const COUNTING_BASES = Object.freeze(['qa_lead_decision', 'correction', 'admin_reopen']);

/** The `reasonKey` values of an evaluation version. */
// @spec UI-DS-LABEL-001
export const VERSION_REASON_KEYS = Object.freeze(['submitted', 'rework_resubmitted', 'encounter_corrected', 'care_navigator_corrected', 'admin_reopened']);

/** The evaluation closure kinds (not the SLA attempt closure kinds in sla.js). */
// @spec UI-DS-LABEL-001
export const EVALUATION_CLOSURE_KINDS = Object.freeze(['not_escalated', 'coaching_accepted']);

/** The review decision kinds of `reviewDecisions[].decision`. */
// @spec UI-DS-LABEL-031
export const REVIEW_DECISION_KINDS = Object.freeze(['not_escalated', 'returned_for_rework', 'assigned_to_operations']);

/** The fields of an evaluation's `content`, the keys of rework targets and changed paths. */
// @spec UI-DS-LABEL-031
export const EVALUATION_CONTENT_FIELDS = Object.freeze([
  'careNavigatorId',
  'careNavigatorNameSnapshot',
  'mrn',
  'encounterTypeId',
  'encounterTypeNameSnapshot',
  'encounterLocal',
  'timezone',
  'encounterAtIso',
  'sourceReference',
  'results',
  'flags',
  'overallComment',
]);

/** The fields of one rubric result (`content.results.<code>`) or flag (`content.flags.<code>`). */
// @spec UI-DS-LABEL-031
export const EVALUATION_CONTENT_ITEM_FIELDS = Object.freeze([
  'rating',
  'comment',
  'commentSnippet',
  'evidenceTimestamp',
  'naJustification',
  'nameSnapshot',
  'weightSnapshot',
  'kind',
  'severity',
]);

const MAX_TEXT = 4000;
const MIN_REASON = 10;

const text = multilineText({ max: MAX_TEXT });
// @spec EVAL-CHECK-021
const reasonText = multilineText({ min: MIN_REASON, max: MAX_TEXT });
// A score classification or severity is stored only as its band key, never a label, color or tone.
// @spec MDATA-BAND-008
const severityKey = z.enum(SEVERITY_KEYS);
const roleKey = z.enum(ROLE_KEYS);
const hisId = prefixedId('HIS');
const attemptId = prefixedId('ATT');
const count = z.number().int().min(1);
const calendarDate = z.string().refine(isCalendarDate, { error: 'Must be a date in the form YYYY-MM-DD.' });
const wallTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, { error: 'Must be a date and time YYYY-MM-DDTHH:MM.' });

/** A rubric rating: an integer 1 to 5 or `"na"`. */
const rating = z.custom((value) => value === NA_RATING || isNumericRating(value), { error: 'Must be a whole number from 1 to 5 or "na".' });

/** `{ snippetId, context }`: the MDATA snippet last inserted into a comment. */
const commentSnippet = z.strictObject({
  snippetId: prefixedId('SNP'),
  context: z.strictObject({
    rubricName: z.string().optional(),
    evidenceTimestamp: z.string().optional(),
    flagName: z.string().optional(),
  }),
});

const evidenceTimestamp = z.string().max(20);
const mrn = z.string().trim().max(40);
const sourceReference = z.string().max(200);

// ---------------------------------------------------------------------------
// The stored record

const storedResult = z.strictObject({
  rating: rating.nullable(),
  comment: text.nullable(),
  commentSnippet: commentSnippet.nullable(),
  evidenceTimestamp: evidenceTimestamp.nullable(),
  naJustification: text.nullable(),
  nameSnapshot: z.string().nullable(),
  weightSnapshot: z.number().nullable(),
});

const storedFlag = z.strictObject({
  evidenceTimestamp: evidenceTimestamp.nullable(),
  comment: text.nullable(),
  commentSnippet: commentSnippet.nullable(),
  kind: z.enum(['red_flag', 'critical_failure']),
  severity: severityKey,
  nameSnapshot: z.string(),
});

/** `content`: the working copy, and every version's snapshot of it. */
const storedContent = z.strictObject({
  careNavigatorId: prefixedId('CN').nullable(),
  careNavigatorNameSnapshot: z.string().nullable(),
  mrn: mrn.nullable(),
  encounterTypeId: prefixedId('ENT').nullable(),
  encounterTypeNameSnapshot: z.string().nullable(),
  encounterLocal: wallTime.nullable(),
  timezone: z.string().min(1),
  encounterAtIso: isoInstant.nullable(),
  sourceReference: sourceReference.nullable(),
  results: z.record(z.string(), storedResult),
  flags: z.record(z.string(), storedFlag),
  overallComment: text.nullable(),
});

/** MDATA's configuration snapshot (`buildConfigSnapshot`). */
const configSnapshot = z.strictObject({
  schemaVersion: z.number().int(),
  takenAtIso: isoInstant,
  configRevision: z.string().min(1),
  program: z.strictObject({ programCode, name: z.string(), revision: z.number().int() }),
  rubrics: z.array(
    z.strictObject({
      rubricId: prefixedId('RUB'),
      code: z.string().min(1),
      revision: z.number().int(),
      name: z.string(),
      description: z.unknown(),
      category: z.unknown(),
      weight: z.number(),
      ratingGuidance: z.unknown(),
      naCriteria: z.unknown(),
    }),
  ),
  classificationBands: z.array(z.strictObject({ key: severityKey, minScore: z.number() })),
  offeredFlags: z.array(
    z.strictObject({
      flagId: prefixedId('FLG'),
      code: z.string().min(1),
      revision: z.number().int(),
      kind: z.enum(['red_flag', 'critical_failure']),
      name: z.string(),
      description: z.unknown(),
      severity: severityKey,
      relatedRubricCode: z.string().nullable(),
    }),
  ),
  organizationName: z.string(),
});

const version = z.strictObject({
  id: prefixedId('VER'),
  versionNumber: count,
  reasonKey: z.enum(VERSION_REASON_KEYS),
  createdAtIso: isoInstant,
  createdByUserId: userId,
  createdByRole: roleKey,
  programCode,
  content: storedContent,
  score: z.number(),
  scoreClassification: severityKey,
  effectiveSeverity: severityKey,
  configSnapshot,
  snippetUses: z.array(z.strictObject({ field: z.string().min(1), snippetId: prefixedId('SNP'), edited: z.boolean() })),
});

const reviewDecision = z
  .strictObject({
    id: hisId,
    decision: z.enum(REVIEW_DECISION_KINDS),
    versionNumber: count,
    decidedAtIso: isoInstant,
    decidedByUserId: userId,
    comment: text.nullable(),
    instructions: text.nullable(),
    assignedOpsUserId: nullableUserId,
    completedAttemptId: attemptId,
    returnReasonCodes: z.array(z.strictObject({ code: z.string().min(1), labelSnapshot: z.string().min(1), target: z.string().nullable() })),
  })
  .superRefine((decision, ctx) => {
    if (decision.decision !== 'returned_for_rework' && decision.returnReasonCodes.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['returnReasonCodes'], message: 'Only a return for rework records return reason codes.' });
    }
  });

const reworkEntry = z.discriminatedUnion('kind', [
  z.strictObject({
    id: hisId,
    kind: z.literal('returned'),
    round: count,
    source: z.enum(['qa_lead_return', 'administrator_reopening']),
    returnReason: reasonText,
    reworkTargets: z.array(z.string().min(1)),
    returnedByUserId: userId,
    returnedAtIso: isoInstant,
    returnedVersionNumber: count,
    qasReworkAttemptId: attemptId,
  }),
  z.strictObject({
    id: hisId,
    kind: z.literal('resubmitted'),
    round: count,
    resubmittedAtIso: isoInstant,
    resubmittedByUserId: userId,
    resubmittedVersionNumber: count,
    scoreBefore: z.number(),
    scoreAfter: z.number(),
    classificationBefore: severityKey,
    classificationAfter: severityKey,
    effectiveSeverityBefore: severityKey,
    effectiveSeverityAfter: severityKey,
    changedPaths: z.array(z.strictObject({ path: z.string().min(1), from: z.unknown(), to: z.unknown() })),
  }),
]);

const coachingShape = {
  id: hisId,
  attemptNumber: count,
  status: z.enum(['draft', 'submitted']),
  notes: text.nullable(),
  correctiveAction: text.nullable(),
  expectedImprovement: text.nullable(),
  coachingDeliveredDate: calendarDate.nullable(),
  supportingNotes: text.nullable(),
  careNavigatorResponse: z.strictObject({ kind: z.enum(['acknowledged', 'disagreed', 'not_captured']), comment: text.nullable() }).nullable(),
  savedAtIso: isoInstant.nullable(),
  submittedAtIso: isoInstant.nullable(),
  submittedByUserId: nullableUserId,
};

const closure = z.strictObject({
  id: hisId,
  kind: z.enum(EVALUATION_CLOSURE_KINDS),
  atIso: isoInstant,
  byUserId: userId,
  comment: text.nullable(),
});

const workflowContext = z.enum(['correction', 'qas_rework']);

/**
 * The stored `evaluations` record (EVAL design, The Evaluation Record),
 * `EV-<n>`, soft-deletable. `activeTime[].activeSeconds` is any number here:
 * its integer and sign rule is invariant 11, reported as `eval_inv_11`.
 * @spec EVAL-REC-019, EVAL-REC-020, EVAL-REC-025, EVAL-REC-031, EVAL-REC-033, EVAL-REC-034, EVAL-REC-035, EVAL-REC-036, EVAL-REC-037, EVAL-REC-038, EVAL-REC-039, EVAL-REC-040, EVAL-REC-041, EVAL-REC-047, EVAL-REC-051, EVAL-COACH-001, EVAL-SNIP-001
 */
export const evaluationRecordSchema = recordSchema(
  {
    programCode,
    programNameSnapshot: z.string(),
    qasUserId: userId,
    qasNameSnapshot: z.string(),
    assignedQasUserId: userId,
    assignedOpsUserId: nullableUserId,
    assignedOpsNameSnapshot: z.string().nullable(),
    opsAssigneeUserIds: z.array(userId),
    // @spec EVAL-REC-043
    status: z.enum(EVALUATION_STATUS_KEYS),
    currentVersionNumber: z.number().int().min(0),
    submittedAtIso: isoInstant.nullable(),
    closedAtIso: isoInstant.nullable(),
    content: storedContent,
    score: z.number().nullable(),
    scoreClassification: severityKey.nullable(),
    effectiveSeverity: severityKey.nullable(),
    configSnapshot: configSnapshot.nullable(),
    draftConfigRevision: z.string().min(1).nullable(),
    draftConfigBasis: z
      .strictObject({
        rubrics: z.array(z.strictObject({ code: z.string().min(1), weight: z.number() })),
        classificationBands: z.array(z.strictObject({ key: severityKey, minScore: z.number() })),
        offeredFlags: z.array(z.strictObject({ code: z.string().min(1), kind: z.enum(['red_flag', 'critical_failure']), severity: severityKey })),
      })
      .nullable(),
    encounterFirstEnteredAtIso: isoInstant.nullable(),
    timeToSubmitBusinessHours: z.number().nullable(),
    timeToSubmitHistory: z.array(z.number()),
    // @spec EVAL-REC-030
    validation: z.strictObject({
      counted: z.boolean(),
      validatedVersionNumber: count.nullable(),
      validatedAtIso: isoInstant.nullable(),
      validatedByUserId: nullableUserId,
      basis: z.enum(COUNTING_BASES).nullable(),
    }),
    activeTime: z.array(
      z.strictObject({
        attemptId,
        stageType: z.enum(SLA_STAGE_TYPES),
        userId,
        activeSeconds: z.number(),
        reportCount: count,
        firstReportedAtIso: isoInstant,
        lastReportedAtIso: isoInstant,
        methodKey: z.string().min(1),
        source: z.enum(['client', 'seed']),
      }),
    ),
    versions: z.array(version),
    reviewDecisions: z.array(reviewDecision),
    reworkHistory: z.array(reworkEntry),
    coachingResponse: z.strictObject(coachingShape).nullable(),
    coachingHistory: z.array(
      z.strictObject({
        ...coachingShape,
        endedKind: z.enum(['returned_to_operations', 'administrative_reopening']),
        endedReason: reasonText,
        endedByUserId: userId,
        endedAtIso: isoInstant,
      }),
    ),
    closure: closure.nullable(),
    administrativeReopenings: z.array(
      z.strictObject({
        id: hisId,
        sequence: count,
        reason: reasonText,
        destination: z.enum(['qa_lead_review', 'qas_rework']),
        actorUserId: userId,
        reopenedAtIso: isoInstant,
        priorStatus: z.enum(['assigned_ops', 'coaching_delivered', 'closed']),
        priorClosure: closure.nullable(),
        withdrawnAttemptId: attemptId.nullable(),
        openedAttemptId: attemptId,
        createdVersionNumber: count,
        withdrawnOpsUserId: nullableUserId,
      }),
    ),
    encounterCorrectionHistory: z.array(
      z.strictObject({
        id: hisId,
        priorLocal: wallTime,
        correctedLocal: wallTime,
        reason: reasonText,
        actorUserId: userId,
        actorRole: roleKey,
        correctedAtIso: isoInstant,
        workflowContext,
        relatedVersionNumber: count,
        priorTimeToSubmitBusinessHours: z.number().nullable(),
        recalculatedTimeToSubmitBusinessHours: z.number().nullable(),
      }),
    ),
    careNavigatorCorrectionHistory: z.array(
      z.strictObject({
        id: hisId,
        fromCareNavigatorId: prefixedId('CN'),
        fromNameSnapshot: z.string(),
        toCareNavigatorId: prefixedId('CN'),
        toNameSnapshot: z.string(),
        reason: reasonText,
        actorUserId: userId,
        actorRole: roleKey,
        workflowContext,
        atIso: isoInstant,
        relatedVersionNumber: count,
      }),
    ),
    duplicateAcknowledgements: z.array(
      z.strictObject({
        id: hisId,
        matchedEvaluationIds: z.array(evaluationId),
        reason: reasonText,
        actorUserId: userId,
        atIso: isoInstant,
        versionNumber: count,
      }),
    ),
    slaAttempts: z.array(slaAttemptSchema),
  },
  { id: evaluationId, softDelete: true },
);

// ---------------------------------------------------------------------------
// Request bodies

const baseVersion = z.number().int().min(1);
const activeSeconds = z.number().int().min(0).max(28800);
const nextStageOwnerUserId = userId.nullable();
/** Breach documentation as sent; SLA validates its content (`breach.*`) in business validation. */
const breach = z
  .strictObject({ breachCategoryId: z.string().optional(), explanation: z.string().optional(), otherReason: z.string().nullable().optional() })
  .nullable();
const duplicateAcknowledgement = z.strictObject({ matchedEvaluationIds: z.array(evaluationId), reason: reasonText });

/** The content patch of create, `update` and `submitPreview` (EVAL design, Saving content: the patch). */
const contentPatch = z.strictObject({
  careNavigatorId: prefixedId('CN').nullable().optional(),
  mrn: mrn.nullable().optional(),
  encounterTypeId: prefixedId('ENT').nullable().optional(),
  encounterLocal: z.string().nullable().optional(),
  sourceReference: sourceReference.nullable().optional(),
  overallComment: text.nullable().optional(),
  results: z
    .record(
      z.string().min(1),
      z.strictObject({
        rating: rating.nullable().optional(),
        comment: text.nullable().optional(),
        commentSnippet: commentSnippet.nullable().optional(),
        evidenceTimestamp: evidenceTimestamp.nullable().optional(),
        naJustification: text.nullable().optional(),
      }),
    )
    .optional(),
  flags: z
    .record(
      z.string().min(1),
      z
        .strictObject({
          evidenceTimestamp: evidenceTimestamp.nullable().optional(),
          comment: text.nullable().optional(),
          commentSnippet: commentSnippet.nullable().optional(),
        })
        .nullable(),
    )
    .optional(),
});

const coachingFields = {
  notes: text.nullable().optional(),
  correctiveAction: text.nullable().optional(),
  expectedImprovement: text.nullable().optional(),
  coachingDeliveredDate: calendarDate.nullable().optional(),
  supportingNotes: text.nullable().optional(),
  careNavigatorResponse: z.strictObject({ kind: z.enum(['acknowledged', 'disagreed', 'not_captured']), comment: text.nullable().optional() }).nullable().optional(),
};

// @spec EVAL-BULK-003
const bulkItems = z
  .array(z.strictObject({ id: evaluationId, baseVersion }))
  .min(1)
  .max(100)
  .superRefine((items, ctx) => {
    const seen = new Set();
    items.forEach((item, index) => {
      if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Each evaluation may be listed once.' });
      seen.add(item.id);
    });
  });

/** Runs a body rule whenever the value is an object, so its paths join the shape failures. */
const whenObject = { when: (payload) => payload.value !== null && typeof payload.value === 'object' };

/** `returnReasonCodes`: each target null or one of `reworkTargets`, no repeated `code` and `target` pair. */
function checkReturnReasonCodes(body, ctx) {
  if (!Array.isArray(body.returnReasonCodes)) return;
  const targets = new Set(Array.isArray(body.reworkTargets) ? body.reworkTargets : []);
  const pairs = new Set();
  body.returnReasonCodes.forEach((entry, index) => {
    if (entry === null || typeof entry !== 'object') return;
    if (entry.target !== null && entry.target !== undefined && !targets.has(entry.target)) {
      ctx.addIssue({ code: 'custom', path: ['returnReasonCodes', index, 'target'], message: 'Choose a target from the rework targets, or none.' });
    }
    const pair = JSON.stringify([entry.code, entry.target ?? null]);
    if (pairs.has(pair)) ctx.addIssue({ code: 'custom', path: ['returnReasonCodes', index], message: 'Each reason and target may be listed once.' });
    pairs.add(pair);
  });
}

/**
 * The request bodies, keyed by `create`, each single action name, both bulk
 * actions and `submitPreview`. `activeSeconds` is accepted only on the ten
 * actions EVAL-ACTIVE-001 names. Conditional minima (comments and
 * instructions by severity or overdue state) and eligibility are business
 * validation.
 * @spec EVAL-REC-022, EVAL-REC-023, EVAL-SAVE-004, EVAL-SAVE-005, EVAL-SAVE-006, EVAL-SAVE-007, EVAL-ACTIVE-001, EVAL-ACTIVE-002, EVAL-API-011, EVAL-REC-044, EVAL-SNIP-001
 */
// @spec EVAL-SAVE-003, EVAL-REVIEW-020, EVAL-BULK-003
export const evaluationRequestSchemas = Object.freeze({
  create: z
    .strictObject({
      programCode,
      content: contentPatch,
      submit: z.boolean().optional(),
      configRevision: z.string().min(1).optional(),
      duplicateAcknowledgement: duplicateAcknowledgement.optional(),
      activeSeconds: activeSeconds.optional(),
    })
    .superRefine((body, ctx) => {
      if (body.submit === true && body.configRevision === undefined) {
        ctx.addIssue({ code: 'custom', path: ['configRevision'], message: 'Send the configuration revision the form was scored against.' });
      }
    }, whenObject),
  update: z.strictObject({ baseVersion, content: contentPatch, activeSeconds: activeSeconds.optional() }),
  submit: z.strictObject({
    baseVersion,
    configRevision: z.string().min(1).optional(),
    breach: breach.optional(),
    duplicateAcknowledgement: duplicateAcknowledgement.optional(),
    activeSeconds: activeSeconds.optional(),
  }),
  closeNotEscalated: z.strictObject({ baseVersion, comment: text.nullable().optional(), breach: breach.optional(), activeSeconds: activeSeconds.optional() }),
  returnForRework: z
    .strictObject({
      baseVersion,
      reason: reasonText,
      returnReasonCodes: z.array(z.strictObject({ code: z.string().min(1), target: z.string().min(1).nullable() })).min(1).max(20),
      reworkTargets: z.array(z.string().min(1)).optional(),
      nextStageOwnerUserId: nextStageOwnerUserId.optional(),
      breach: breach.optional(),
      activeSeconds: activeSeconds.optional(),
    })
    .superRefine(checkReturnReasonCodes, whenObject),
  assignToOperations: z.strictObject({
    baseVersion,
    assignedOpsUserId: userId,
    instructions: text.nullable().optional(),
    breach: breach.optional(),
    activeSeconds: activeSeconds.optional(),
  }),
  saveCoachingDraft: z.strictObject({ baseVersion, ...coachingFields, activeSeconds: activeSeconds.optional() }),
  // @spec EVAL-COACH-007
  submitCoaching: z.strictObject({
    baseVersion,
    ...coachingFields,
    notes: multilineText({ min: 1, max: MAX_TEXT }),
    correctiveAction: multilineText({ min: 1, max: MAX_TEXT }),
    coachingDeliveredDate: calendarDate,
    breach: breach.optional(),
    activeSeconds: activeSeconds.optional(),
  }),
  returnCoaching: z.strictObject({
    baseVersion,
    reason: reasonText,
    nextStageOwnerUserId: nextStageOwnerUserId.optional(),
    breach: breach.optional(),
    activeSeconds: activeSeconds.optional(),
  }),
  acceptCoaching: z.strictObject({ baseVersion, comment: text.nullable().optional(), breach: breach.optional(), activeSeconds: activeSeconds.optional() }),
  // @spec EVAL-REOPEN-002
  adminReopen: z.strictObject({
    baseVersion,
    destination: z.enum(['qa_lead_review', 'qas_rework']),
    reason: reasonText,
    nextStageOwnerUserId: nextStageOwnerUserId.optional(),
    breach: breach.optional(),
  }),
  correctEncounter: z.strictObject({ baseVersion, encounterLocal: z.string(), reason: reasonText }),
  correctCareNavigator: z.strictObject({ baseVersion, careNavigatorId: prefixedId('CN'), reason: reasonText }),
  deleteDraft: z.strictObject({ baseVersion, reason: reasonText.optional(), breach: breach.optional() }),
  restoreDraft: z.strictObject({ baseVersion, nextStageOwnerUserId: nextStageOwnerUserId.optional() }),
  bulkAssignToOperations: z.strictObject({ items: bulkItems, assignedOpsUserId: userId, instructions: text.nullable().optional() }),
  bulkAcceptCoaching: z.strictObject({ items: bulkItems, comment: text.nullable().optional() }),
  submitPreview: z.strictObject({ evaluationId: evaluationId.optional(), programCode: programCode.optional(), contentPatch: contentPatch.optional() }),
});

/**
 * The body of `POST /api/settings/settings/actions/updateEvaluation`
 * (`settings.updateEvaluation`): the whole `settings.evaluation` section.
 * @spec EVAL-SETTING-002
 */
export const evaluationSettingsUpdateSchema = z.strictObject({
  baseVersion,
  evaluation: z.strictObject({
    minEncounterDate: z.string().refine(isCalendarDate, { error: 'Enter a date as YYYY-MM-DD.' }),
  }),
});

// ---------------------------------------------------------------------------
// Record invariants

/** The stage the open attempt must have for each status that has one (invariant 4). */
const STAGE_OF_STATUS = Object.freeze({
  returned: 'qas_rework',
  submitted: 'qa_lead_review',
  assigned_ops: 'ops_coaching',
  coaching_delivered: 'qa_lead_verification',
});

const isOpen = (attempt) => attempt?.closedAtIso === null || attempt?.closedAtIso === undefined;

function sameJson(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
  }
  return false;
}

/**
 * Record invariants 1 to 9 and 11 of an evaluation as it will commit,
 * `before` the record as loaded (null for an insert). Returns
 * `[{ invariant: 'eval_inv_<n>', message }]` in invariant order, `[]` when
 * the record keeps every one.
 * @spec EVAL-INV-001, EVAL-INV-003, EVAL-INV-004, EVAL-INV-005, EVAL-INV-006, EVAL-INV-007, EVAL-INV-008, EVAL-INV-009, EVAL-INV-010, EVAL-INV-011, EVAL-INV-012, EVAL-INV-013, EVAL-INV-014, EVAL-INV-015, EVAL-INV-016, EVAL-INV-017, EVAL-INV-018, EVAL-INV-021
 * @param {object} evaluation
 * @param {object | null} [before]
 * @returns {Array<{ invariant: string, message: string }>}
 */
export function evaluationInvariantFindings(evaluation, before = null) {
  const findings = [];
  const fail = (n, message) => findings.push({ invariant: `eval_inv_${n}`, message });
  const e = evaluation;
  const versions = e.versions ?? [];
  const attempts = e.slaAttempts ?? [];
  const open = attempts.filter(isOpen);
  const deleted = Boolean(e.deleted);

  // 1. Identity fields never change after creation.
  if (before && (before.programCode !== e.programCode || before.qasUserId !== e.qasUserId || before.content?.timezone !== e.content?.timezone)) {
    fail(1, 'programCode, qasUserId and content.timezone never change after creation.');
  }

  // 2. currentVersionNumber equals versions.length; numbers run 1..n.
  if (e.currentVersionNumber !== versions.length || versions.some((v, i) => v.versionNumber !== i + 1)) {
    fail(2, 'currentVersionNumber must equal versions.length, with version numbers 1..n without gaps.');
  }

  // 3. Content equals the latest version after submission; returned has a version.
  if (['submitted', 'assigned_ops', 'coaching_delivered', 'closed'].includes(e.status) && !sameJson(e.content, versions.at(-1)?.content)) {
    fail(3, `A ${e.status} evaluation's content must equal its latest version's content.`);
  } else if (e.status === 'returned' && versions.length === 0) {
    fail(3, 'A returned evaluation has at least one version.');
  }

  // 4. At most one open attempt, matching the status.
  const required = e.status === 'draft' ? (e.encounterFirstEnteredAtIso ? 'qas_submission' : null) : (STAGE_OF_STATUS[e.status] ?? null);
  if (open.length > 1) fail(4, 'An evaluation has at most one open SLA attempt.');
  else if (deleted || e.status === 'closed') {
    if (open.length > 0) fail(4, 'A closed or soft-deleted evaluation has no open SLA attempt.');
  } else if (e.status === 'draft' && !e.encounterFirstEnteredAtIso) {
    if (attempts.length > 0) fail(4, 'A draft without encounterFirstEnteredAtIso has no SLA attempt.');
  } else if (open[0]?.stageType !== required) {
    fail(4, `A ${e.status} evaluation needs exactly one open ${required} attempt.`);
  }

  // 5. A soft-deleted record is a never-submitted draft.
  if (deleted) {
    const latest = attempts.at(-1);
    if (e.status !== 'draft' || versions.length > 0 || e.submittedAtIso !== null) {
      fail(5, 'A soft-deleted evaluation is a never-submitted draft.');
    } else if (e.encounterFirstEnteredAtIso && !(latest?.stageType === 'qas_submission' && latest.closureKind === 'withdrawn')) {
      fail(5, "A soft-deleted draft with an SLA start has a withdrawn qas_submission as its latest attempt.");
    }
  }

  // 6. Once the SLA started, the encounter date-time stays set.
  if (e.encounterFirstEnteredAtIso && (e.content?.encounterLocal === null || e.content?.encounterLocal === undefined)) {
    fail(6, 'content.encounterLocal cannot be null once encounterFirstEnteredAtIso is set.');
  }

  // 7. closure is non-null exactly when closed.
  if ((e.closure !== null && e.closure !== undefined) !== (e.status === 'closed')) fail(7, 'closure is set if and only if the status is closed.');

  // 8. assignedOpsUserId exactly in assigned_ops and coaching_delivered, and a member of opsAssigneeUserIds.
  const inOps = e.status === 'assigned_ops' || e.status === 'coaching_delivered';
  const ops = e.assignedOpsUserId ?? null;
  if ((ops !== null) !== inOps || (ops !== null && !(e.opsAssigneeUserIds ?? []).includes(ops))) {
    fail(8, 'assignedOpsUserId is set exactly in assigned_ops and coaching_delivered, and is a member of opsAssigneeUserIds.');
  }

  // 9. The counting state.
  const counted = e.validation?.counted === true;
  if (counted && (e.validation.validatedVersionNumber === null || e.validation.validatedVersionNumber === undefined || deleted || e.status === 'draft' || e.status === 'returned')) {
    fail(9, 'A counted evaluation has a validated version, is live and is neither a draft nor returned.');
  } else if (!counted && ['assigned_ops', 'coaching_delivered', 'closed'].includes(e.status)) {
    fail(9, `A ${e.status} evaluation is counted.`);
  }

  // 11. activeTime[]: grows only, one element per attempt and user, frozen once its attempt closed.
  const activeTime = e.activeTime ?? [];
  const keyOf = (element) => `${element.attemptId}|${element.userId}`;
  const byKey = new Map();
  let problem = null;
  for (const element of activeTime) {
    const attempt = attempts.find((a) => a.id === element.attemptId);
    if (byKey.has(keyOf(element))) problem = 'Two activeTime elements share an attemptId and userId.';
    else if (!attempt || attempt.stageType !== element.stageType) problem = 'An activeTime element names an SLA attempt of the evaluation and repeats its stageType.';
    else if (!Number.isInteger(element.activeSeconds) || element.activeSeconds < 0) problem = 'activeSeconds is a non-negative integer.';
    byKey.set(keyOf(element), element);
  }
  for (const prior of before?.activeTime ?? []) {
    const now = byKey.get(keyOf(prior));
    const priorAttempt = (before.slaAttempts ?? []).find((a) => a.id === prior.attemptId);
    if (!now) problem = 'activeTime only grows.';
    else if (priorAttempt && !isOpen(priorAttempt) && !sameJson(now, prior)) problem = 'The activeTime element of a closed or withdrawn attempt never changes.';
  }
  if (problem) fail(11, problem);

  findings.push(...snapshotFindings(e, before));
  return findings;
}

/**
 * MDATA's configuration snapshot invariants 1 to 5 (master-data design,
 * Configuration Snapshot) over an evaluation as it will commit: codes
 * `mdata_snap_1` to `mdata_snap_5`, at most one finding per rule. Rules 2 to
 * 4 read each version against its own `configSnapshot`; rule 5 compares with
 * `before`, so it reports only at commit.
 * @spec MDATA-SNAP-008, MDATA-SNAP-009, MDATA-SNAP-010, MDATA-SNAP-011, MDATA-SNAP-012, MDATA-SNAP-013
 */
function snapshotFindings(e, before) {
  const problems = new Map();
  const fail = (n, message) => problems.has(n) || problems.set(n, message);
  const versions = e.versions ?? [];
  const snapshots = [e.configSnapshot, ...versions.map((v) => v.configSnapshot)].filter(Boolean);

  if (snapshots.some((s) => (s.rubrics ?? []).reduce((sum, r) => sum + r.weight, 0) !== 100)) {
    fail(1, "A configuration snapshot's rubric weights total exactly 100.");
  }
  for (const version of versions) {
    const snapshot = version.configSnapshot;
    if (!snapshot) continue;
    const results = version.content?.results ?? {};
    const rubrics = snapshot.rubrics ?? [];
    const codes = Object.keys(results);
    if (codes.length !== rubrics.length || rubrics.some((r) => !Object.hasOwn(results, r.code))) {
      fail(2, `Version ${version.versionNumber}'s results are exactly its snapshot's rubric codes.`);
    } else if (rubrics.some((r) => results[r.code].nameSnapshot !== r.name || results[r.code].weightSnapshot !== r.weight)) {
      fail(2, `Version ${version.versionNumber}'s result nameSnapshot and weightSnapshot equal its snapshot rubric's name and weight.`);
    }
    const offered = new Map((snapshot.offeredFlags ?? []).map((f) => [f.code, f]));
    for (const [code, flag] of Object.entries(version.content?.flags ?? {})) {
      const entry = offered.get(code);
      if (!entry || flag.kind !== entry.kind || flag.severity !== entry.severity || flag.nameSnapshot !== entry.name) {
        fail(3, `Version ${version.versionNumber}'s selected flag ${code} matches an offered flag of its snapshot in kind, severity and name.`);
      }
    }
    let classification;
    try {
      classification = classifyScore(snapshot.classificationBands, version.score);
    } catch {
      classification = undefined;
    }
    if (classification !== version.scoreClassification) {
      fail(4, `Version ${version.versionNumber}'s classification is the one its snapshot bands give its score.`);
    }
  }
  if (before?.configSnapshot && !sameJson(before.configSnapshot, e.configSnapshot)) {
    fail(5, 'A stored configuration snapshot is never modified.');
  }
  return [...problems].sort(([a], [b]) => a - b).map(([n, message]) => ({ invariant: `mdata_snap_${n}`, message }));
}
