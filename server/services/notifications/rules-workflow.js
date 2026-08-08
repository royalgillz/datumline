// NOTIF recipient rules of the evaluation workflow family (notifications
// design: Notification Matrix, recipient rules and the Evaluation workflow
// table). Owners of the stage an action opened are read from the open
// attempt's current ownership entry; info rows read the stored assignee
// fields; nothing reads `opsAssigneeUserIds`.

import { attemptWorkKey, isSeverityGated, recipientRules } from '../../../src/domain/notificationRules.js';
import { openAttemptOf } from '../../../src/domain/sla.js';
import { currentEntryOf, isEligibleRecipient, ownersOf, resolveByRules, SILENT } from './recipients.js';

const QAS_STAGES = ['qas_submission', 'qas_rework'];
const QA_LEAD_STAGES = ['qa_lead_review', 'qa_lead_verification'];
const GATE_SEVERITIES = ['high', 'critical'];

const one = (userId) => ({ userIds: userId ? [userId] : [], roleKey: null });

/** The submitted version a submission request names (its `occurrenceRef`), else the latest version. */
export function submittedVersionOf(evaluation, occurrenceRef) {
  const versions = evaluation?.versions ?? [];
  return versions.find((v) => v?.id === occurrenceRef) ?? versions.at(-1) ?? null;
}

/** The open attempt when it is of one of `stages`, else null. */
function openStage(evaluation, stages) {
  const open = openAttemptOf(evaluation);
  return open && stages.includes(open.stageType) ? open : null;
}

/** @spec NOTIF-RULE-006, NOTIF-RULE-007 */
function reviewOwner(tx, evaluation, nctx) {
  const entry = currentEntryOf(openStage(evaluation, QA_LEAD_STAGES));
  if (entry?.ownerKind === 'role_pool') return ownersOf(tx, { ...entry, ownerRole: 'qa_lead' }, evaluation.programCode, nctx);
  return one(entry?.ownerUserId);
}

/** @spec NOTIF-RULE-003, NOTIF-RULE-004, NOTIF-RULE-005 */
function returningQaLead(tx, request, evaluation, nctx) {
  const returned = (evaluation.reworkHistory ?? []).filter((e) => e?.kind === 'returned').at(-1);
  const userId = returned?.source === 'qa_lead_return' ? returned.returnedByUserId : null;
  // The role check in the program is part of the eligibility check with roleKey qa_lead.
  const options = { entity: request.entity, programCode: request.programCode, roleKey: 'qa_lead', record: evaluation };
  if (userId && isEligibleRecipient(tx, userId, options, nctx)) return one(userId);
  return reviewOwner(tx, evaluation, nctx);
}

/**
 * Resolves an `evaluation_*` or `coaching_*` request.
 * @spec NOTIF-WF-001, NOTIF-WF-002, NOTIF-WF-003, NOTIF-WF-004, NOTIF-WF-005, NOTIF-WF-006, NOTIF-WF-007, NOTIF-WF-008, NOTIF-WF-009, NOTIF-WF-010, NOTIF-WF-011, NOTIF-WF-012, NOTIF-WF-013, NOTIF-WF-014, NOTIF-WF-015, NOTIF-WF-016, NOTIF-WF-017, NOTIF-WF-018, NOTIF-WF-019, NOTIF-WF-020, NOTIF-WF-022, NOTIF-WF-023, NOTIF-WF-024, NOTIF-WF-025, NOTIF-WF-026, NOTIF-WF-027, NOTIF-WF-028, NOTIF-WF-029
 * @spec NOTIF-RULE-001, NOTIF-RULE-002, NOTIF-RULE-008, NOTIF-RULE-015, NOTIF-RULE-016, NOTIF-RULE-017, NOTIF-RESOLVE-014, NOTIF-DEDUP-009, NOTIF-DEDUP-010, NOTIF-DEDUP-011, SLA-OWNER-028
 */
export function resolveWorkflow(tx, request, nctx) {
  const { type } = request;
  const evaluation = tx.get('evaluations', request.entity.entityId);
  if (isSeverityGated(type) && !GATE_SEVERITIES.includes(submittedVersionOf(evaluation, request.occurrenceRef)?.effectiveSeverity)) return SILENT;

  const rules = recipientRules(type, { destination: request.context?.destination });
  const open = openAttemptOf(evaluation);
  const usersFor = (entry) => {
    const action = entry.priority === 'action';
    switch (entry.rule) {
      case 'assigned_qas':
        return action ? ownersOf(tx, currentEntryOf(openStage(evaluation, QAS_STAGES)), evaluation.programCode, nctx) : one(evaluation.assignedQasUserId);
      case 'authoring_qas':
        return one(evaluation.qasUserId);
      case 'review_owner':
        return reviewOwner(tx, evaluation, nctx);
      case 'returning_qa_lead':
        return returningQaLead(tx, request, evaluation, nctx);
      case 'ops_assignee':
        if (action) return ownersOf(tx, currentEntryOf(openStage(evaluation, ['ops_coaching'])), evaluation.programCode, nctx);
        return one(type === 'coaching_accepted' ? evaluation.coachingResponse?.submittedByUserId : evaluation.assignedOpsUserId);
      default:
        return undefined;
    }
  };
  return resolveByRules(tx, request, nctx, { rules, usersFor, workKeyFor: () => (open ? attemptWorkKey(open.chainRootAttemptId ?? open.id) : null) });
}
