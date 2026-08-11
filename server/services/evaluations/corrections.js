// EVAL's correction and Administrator reopening handlers (evaluation-workflow
// design: Corrections and Administrator Reopening, Versions and History
// Rules, Counting Rule; SLA design: Stage transitions driven by EVAL
// actions). Each handler is `(tx, { input, record, targetId, item, actor })`
// and follows the order described in review.js. A correction or reopening
// builds its version from the latest version's snapshot.
// Test data only: this module holds no record and no PHI.

import { parseLocalWallTime } from '../../../src/domain/dates.js';
import { encounterLocalProblem, timeToSubmitBusinessHours } from '../../../src/domain/workflow.js';
import { endStage, notifyRequest, openStage } from './kit.js';
import { attemptDetails, checkBusiness, commitAction, handler, nextOwner, ownerArg, requireStatus } from './review.js';

/**
 * The record with a new version built from the latest snapshot with
 * `content`: score, classification, severity, configuration snapshot and
 * snippet uses carried over unchanged. Every version holds the evaluation's
 * stored configSnapshot, so the latest version's copy is that snapshot.
 */
// @spec MDATA-SNAP-021, MDATA-SNAP-016
function withVersion(tx, record, actor, { reasonKey, content }) {
  const latest = record.versions.at(-1);
  const version = {
    ...latest,
    id: tx.allocateId('VER'),
    versionNumber: latest.versionNumber + 1,
    reasonKey,
    createdAtIso: tx.now,
    createdByUserId: actor.userId,
    createdByRole: actor.role,
    content,
  };
  return { ...record, content, versions: [...record.versions, version], currentVersionNumber: version.versionNumber };
}

/** A correction's validation: the new version counts at once on a counted record (Counting Rule). */
function correctedValidation(record, versionNumber, actor, now, basis) {
  if (!record.validation.counted) return record.validation;
  return { counted: true, validatedVersionNumber: versionNumber, validatedAtIso: now, validatedByUserId: actor.userId, basis };
}

/**
 * `correctEncounter`: a new `encounter_corrected` version with the encounter
 * re-read in the frozen timezone, time to submit recomputed on the basis of
 * the first `qas_submission` attempt's calendar and appended, a history
 * entry, the counting rule and RECUR's call. No SLA effect.
 * @spec EVAL-STATE-016, EVAL-CORR-001, EVAL-CORR-004, EVAL-CORR-005, EVAL-CORR-006, EVAL-CORR-007, EVAL-CORR-008, EVAL-CORR-009, EVAL-COUNT-007, EVAL-COUNT-008
 * @spec SLA-STAGE-018
 */
// @spec EVAL-CREATE-021, EVAL-VERSION-001, EVAL-CORR-002
export const correctEncounter = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'correctEncounter');
  const timezone = record.content.timezone;
  // @spec EVAL-SETTING-005
  const minEncounterDate = tx.get('settings', 'settings')?.evaluation?.minEncounterDate ?? undefined;
  const problem = encounterLocalProblem(input.encounterLocal, timezone, tx.now, minEncounterDate);
  await checkBusiness(tx, deps, record, { fields: problem ? { encounterLocal: problem } : {} });

  const encounterAtIso = parseLocalWallTime(input.encounterLocal, timezone);
  const hours = timeToSubmitBusinessHours(record, encounterAtIso);
  const content = { ...record.versions.at(-1).content, encounterLocal: input.encounterLocal, encounterAtIso };
  const versioned = withVersion(tx, record, actor, { reasonKey: 'encounter_corrected', content });
  const entry = {
    id: tx.allocateId('HIS'),
    priorLocal: record.content.encounterLocal,
    correctedLocal: input.encounterLocal,
    reason: input.reason,
    actorUserId: actor.userId,
    actorRole: actor.role,
    correctedAtIso: tx.now,
    workflowContext: 'correction',
    relatedVersionNumber: versioned.currentVersionNumber,
    priorTimeToSubmitBusinessHours: record.timeToSubmitBusinessHours,
    recalculatedTimeToSubmitBusinessHours: hours,
  };
  const after = {
    ...versioned,
    timeToSubmitBusinessHours: hours,
    timeToSubmitHistory: hours === null ? record.timeToSubmitHistory : [...record.timeToSubmitHistory, hours],
    encounterCorrectionHistory: [...record.encounterCorrectionHistory, entry],
    validation: correctedValidation(record, versioned.currentVersionNumber, actor, tx.now, 'correction'),
  };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'correctEncounter',
    actor,
    audit: {
      action: 'encounter_corrected',
      changes: [{ field: 'content.encounterLocal', from: record.content.encounterLocal, to: input.encounterLocal }],
      reason: input.reason,
      details: attemptDetails(null),
    },
    notify: notifyRequest(after, { type: 'evaluation_encounter_corrected', occurrenceRef: entry.id, actorUserId: actor.userId }),
  });
});

/**
 * `correctCareNavigator`: an active Care Navigator of the program, a new
 * `care_navigator_corrected` version and record content naming it, a history
 * entry, the counting rule and RECUR's call. No SLA effect.
 * @spec EVAL-STATE-016, EVAL-CORR-001, EVAL-CORR-004, EVAL-CORR-008, EVAL-CORR-010, EVAL-CORR-011, EVAL-CORR-012, EVAL-CORR-013, EVAL-COUNT-007, EVAL-COUNT-008, EVAL-COUNT-014
 * @spec SLA-STAGE-018
 */
// @spec EVAL-VERSION-001, EVAL-CORR-002
export const correctCareNavigator = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'correctCareNavigator');
  const eligible = deps.mdata.isEligibleCareNavigator(tx, record.programCode, input.careNavigatorId);
  await checkBusiness(tx, deps, record, { fields: eligible ? {} : { careNavigatorId: 'Choose an active Care Navigator assigned to this program.' } });

  const careNavigator = deps.mdata.careNavigatorById(tx, input.careNavigatorId);
  const latest = record.versions.at(-1).content;
  const content = { ...latest, careNavigatorId: careNavigator.id, careNavigatorNameSnapshot: careNavigator.name };
  const versioned = withVersion(tx, record, actor, { reasonKey: 'care_navigator_corrected', content });
  const entry = {
    id: tx.allocateId('HIS'),
    fromCareNavigatorId: latest.careNavigatorId,
    fromNameSnapshot: latest.careNavigatorNameSnapshot,
    toCareNavigatorId: careNavigator.id,
    toNameSnapshot: careNavigator.name,
    reason: input.reason,
    actorUserId: actor.userId,
    actorRole: actor.role,
    workflowContext: 'correction',
    atIso: tx.now,
    relatedVersionNumber: versioned.currentVersionNumber,
  };
  const after = {
    ...versioned,
    careNavigatorCorrectionHistory: [...record.careNavigatorCorrectionHistory, entry],
    validation: correctedValidation(record, versioned.currentVersionNumber, actor, tx.now, 'correction'),
  };
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'correctCareNavigator',
    actor,
    audit: {
      action: 'care_navigator_corrected',
      changes: [{ field: 'content.careNavigatorId', from: latest.careNavigatorId, to: careNavigator.id }],
      reason: input.reason,
      details: attemptDetails(null),
    },
    notify: notifyRequest(after, { type: 'evaluation_care_navigator_corrected', occurrenceRef: entry.id, actorUserId: actor.userId }),
  });
});

/**
 * `adminReopen`: withdraws the open attempt (none from `closed`), ends any
 * coaching response and the Ops assignment, keeps the prior closure, appends
 * the reopening entry and an `admin_reopened` version, then opens
 * `qa_lead_review` (pool, current effective severity, counted on the new
 * version) or `qas_rework` (returned rework entry, out of counts). Authorized
 * by the `evaluation.administer` capability, never by `canActOnStage`.
 * @spec EVAL-STATE-012, EVAL-STATE-013, EVAL-REOPEN-001, EVAL-REOPEN-003, EVAL-REOPEN-004, EVAL-REOPEN-005, EVAL-REOPEN-006, EVAL-REOPEN-007, EVAL-REOPEN-008, EVAL-REOPEN-009, EVAL-REOPEN-010, EVAL-REOPEN-012, EVAL-REOPEN-014
 * @spec EVAL-COUNT-009, EVAL-COUNT-010, EVAL-REC-008, SLA-STAGE-014, SLA-STAGE-015, SLA-STAGE-016, SLA-STAGE-017, SLA-STAGE-027, SLA-OUTCOME-008, SLA-OWNER-026
 */
// @spec EVAL-REC-036, EVAL-VERSION-001, EVAL-CHECK-009, EVAL-REWORK-010, EVAL-CHECK-020, SLA-ALLOW-007
export const adminReopen = handler(async (tx, { input, record, actor, deps }) => {
  requireStatus(record, 'adminReopen');
  const toRework = input.destination === 'qas_rework';
  const directory = await deps.iam.directory(tx);
  const fields = {};
  if (!toRework && typeof input.nextStageOwnerUserId === 'string') fields.nextStageOwnerUserId = 'A reopening to QA Lead Review opens the QA Lead pool; leave the owner empty.';
  const owner = toRework ? nextOwner(record, 'qas_rework', input.nextStageOwnerUserId, directory) : null;
  await checkBusiness(tx, deps, record, { fields, closes: true, breach: input.breach, owner, directory });

  const { evaluation: withdrawnRecord, closed } = await endStage(tx, deps, record, {
    kind: 'withdraw',
    closureReason: 'reopened_by_admin',
    actorUserId: actor.userId,
    breach: input.breach ?? null,
  });
  const versioned = withVersion(tx, withdrawnRecord, actor, { reasonKey: 'admin_reopened', content: record.versions.at(-1).content });
  const opened = await openStage(tx, deps, versioned, {
    stageType: input.destination,
    owner: toRework ? ownerArg(owner) : { ownerKind: 'role_pool', ownerRole: 'qa_lead' },
    startBasis: 'transition',
    effectiveSeverity: toRework ? null : record.effectiveSeverity,
    directory,
  });
  const reopening = {
    id: tx.allocateId('HIS'),
    sequence: record.administrativeReopenings.length + 1,
    reason: input.reason,
    destination: input.destination,
    actorUserId: actor.userId,
    reopenedAtIso: tx.now,
    priorStatus: record.status,
    priorClosure: record.closure,
    withdrawnAttemptId: closed?.attemptId ?? null,
    openedAttemptId: opened.attemptId,
    createdVersionNumber: versioned.currentVersionNumber,
    withdrawnOpsUserId: record.assignedOpsUserId,
  };
  const ended = record.coachingResponse
    ? [{ ...record.coachingResponse, endedKind: 'administrative_reopening', endedReason: input.reason, endedByUserId: actor.userId, endedAtIso: tx.now }]
    : [];
  const after = {
    ...opened.evaluation,
    status: toRework ? 'returned' : 'submitted',
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    coachingResponse: null,
    coachingHistory: [...record.coachingHistory, ...ended],
    closure: null,
    administrativeReopenings: [...record.administrativeReopenings, reopening],
    validation: toRework
      ? { ...record.validation, counted: false }
      : { counted: true, validatedVersionNumber: versioned.currentVersionNumber, validatedAtIso: tx.now, validatedByUserId: actor.userId, basis: 'admin_reopen' },
  };
  if (toRework) {
    after.assignedQasUserId = owner.userId;
    after.reworkHistory = [
      ...record.reworkHistory,
      {
        id: tx.allocateId('HIS'),
        kind: 'returned',
        round: record.reworkHistory.filter((r) => r.kind === 'returned').length + 1,
        source: 'administrator_reopening',
        returnReason: input.reason,
        reworkTargets: [],
        returnedByUserId: actor.userId,
        returnedAtIso: tx.now,
        returnedVersionNumber: versioned.currentVersionNumber,
        qasReworkAttemptId: opened.attemptId,
      },
    ];
  }
  return commitAction(tx, deps, record, after, {
    evaluationAction: 'adminReopen',
    actor,
    audit: {
      action: 'reopened',
      changes: [{ field: 'status', from: record.status, to: after.status }],
      reason: input.reason,
      details: { ...attemptDetails(closed, opened.attemptId), destination: input.destination },
    },
    notify: notifyRequest(after, { type: 'evaluation_reopened', occurrenceRef: reopening.id, actorUserId: actor.userId, context: { destination: input.destination } }),
  });
});
