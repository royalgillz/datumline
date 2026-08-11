// UI-WORK's My Work read model (work-queues design: Work item read model,
// Sources per role, Module Map). `myWork(ctx, actor)` computes the caller's
// items inside DATA's request pipeline from the owners' read functions:
//   - evaluations: EVAL's read projection (`evaluationSummary`, so
//     `allowedActions` and `activeAttempt` are EVAL's and SLA's, never a
//     second implementation), visibility included;
//   - recurrence cases: IAM's `canSee` and RECUR's `allowedCaseActions`;
//   - governance requests and change sets: SLA's records in `pending_approval`;
//   - users: IAM's user records (`credentialState`, role, programs);
//   - system: DATA's health status.
// A non-waiting item is listed only when the caller's allowed actions on the
// record include one its verb offers (the Program Director's attention-only verbs
// and the Administrator's Check system health excepted; Finish setup asks
// IAM's canPerform), so My Work never offers work the server would refuse.
// No MRN is read into an item.
//
//   ctx = { view, now, iam: { canSee, canPerform, project, directory }, health, repo }
//
// Test data only: this module holds no record and no PHI.
import { isProgramScoped } from '../../src/domain/capabilities.js';
import { caseLabelFor } from '../../src/domain/metrics/rows.js';
import { allowedCaseActions } from '../../src/domain/recurrence.js';
import { evaluationSummary } from '../services/evaluations/read.js';

/** Statuses with work in some role's list; closed evaluations never are (UI-WORK-SOURCE-026). */
const WORK_STATUSES = new Set(['draft', 'returned', 'submitted', 'assigned_ops', 'coaching_delivered']);
const OVERDUE = new Set(['overdue', 'overdue_follow_up']);
const QAS_STAGES = new Set(['qas_submission', 'qas_rework']);
const QA_LEAD_STAGES = new Set(['qa_lead_review', 'qa_lead_verification']);
const MISSING_OWNER_ROLES = new Set(['qa_lead', 'ops_lead', 'administrator']);
const COACHING = ['saveCoachingDraft', 'submitCoaching'];

/** The actions a non-waiting verb offers; a verb absent here asks for attention only. */
const VERB_ACTIONS = Object.freeze({
  continue_draft: ['update', 'submit'],
  rework: ['update', 'submit'],
  review: ['closeNotEscalated', 'returnForRework', 'assignToOperations'],
  verify_coaching: ['acceptCoaching', 'returnCoaching'],
  follow_up: ['reassignSlaOwner'],
  assign_owner: ['reassignSlaOwner'],
  coach: COACHING,
  revise_coaching: COACHING,
  coaching_draft_in_progress: COACHING,
});

const GOVERNANCE = Object.freeze([
  ['slaConfigurationRequests', 'sla_configuration_request'],
  ['breachCategoryChangeSets', 'breach_category_change_set'],
]);

/** One line of text, or null. */
function oneLine(text) {
  if (typeof text !== 'string') return null;
  const line = text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return line.length > 0 ? line : null;
}

/** The object without its null and undefined values (a context field that does not apply is omitted). */
function present(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined));
}

function item({ kind, verb, entity, title = entity.id, context = {}, reason = null, sla = null, owner = null, record, step, waiting = false }) {
  return {
    key: `${kind}:${entity.id}:${step}`,
    kind,
    verb,
    entity,
    title,
    context: present(context),
    reason: oneLine(reason),
    sla,
    owner,
    createdAtIso: record.createdAtIso,
    updatedAtIso: record.updatedAtIso,
    waiting,
  };
}

/** An item about an evaluation, every field from the reader's summary row; `owner` is the open attempt's current owner. */
// @spec SLA-OWNER-028, UI-WORK-API-022
function evaluationItem(kind, verb, summary, { focus = null, reason = null, waiting = false } = {}) {
  const sla = summary.activeAttempt;
  const o = sla?.currentOwner;
  return item({
    kind,
    verb,
    entity: { type: 'evaluation', id: summary.id, focus },
    context: {
      careNavigatorId: summary.careNavigatorId,
      careNavigatorNameSnapshot: summary.careNavigatorNameSnapshot,
      programCode: summary.programCode,
      scoreClassification: summary.scoreClassification,
      score: summary.score,
      effectiveSeverity: summary.effectiveSeverity,
      // A summary served without content (the QA Lead draft summary) has no careNavigatorId key at all.
      contentWithheld: Object.hasOwn(summary, 'careNavigatorId') ? null : true,
    },
    reason,
    sla,
    owner: o ? { kind: o.ownerKind, userId: o.ownerUserId, nameSnapshot: o.ownerNameSnapshot, role: o.ownerRole } : null,
    record: summary,
    step: sla?.stageType ?? summary.status,
    waiting,
  });
}

/** True when the open attempt follows a QA Lead return of coaching (the attempt before it closed as `coaching_returned`). */
function followsCoachingReturn(evaluation) {
  const attempts = evaluation.slaAttempts ?? [];
  const open = attempts.findIndex((attempt) => attempt.closedAtIso === null);
  return open > 0 && attempts[open - 1].closureReason === 'coaching_returned';
}

/** The verb and reason of an owned coaching stage (UI-WORK-SOURCE-009 to 011). */
function coachingWork(evaluation) {
  const returned = followsCoachingReturn(evaluation);
  const verb = evaluation.coachingResponse?.savedAtIso ? 'coaching_draft_in_progress' : returned ? 'revise_coaching' : 'coach';
  const reason = returned
    ? evaluation.coachingHistory?.at(-1)?.endedReason
    : evaluation.reviewDecisions?.findLast((d) => d.decision === 'assigned_to_operations')?.instructions;
  return { verb, reason };
}

/** The items one evaluation gives the caller (Sources per role, evaluation rows). */
// @spec UI-WORK-SOURCE-001, UI-WORK-SOURCE-002, UI-WORK-SOURCE-003, UI-WORK-SOURCE-004, UI-WORK-SOURCE-005, UI-WORK-SOURCE-007, UI-WORK-SOURCE-008, UI-WORK-SOURCE-009, UI-WORK-SOURCE-010, UI-WORK-SOURCE-011, UI-WORK-SOURCE-012, UI-WORK-SOURCE-014, UI-WORK-SOURCE-015, UI-WORK-SOURCE-025, UI-WORK-API-019
function evaluationItems(evaluation, summary, actor) {
  const me = actor.userId;
  const sla = summary.activeAttempt;
  const stage = sla?.stageType;
  const live = sla?.liveState;
  const ownerId = sla?.currentOwner?.ownerUserId ?? null;
  const out = [];
  const add = (verb, options) => out.push(evaluationItem('evaluation', verb, summary, options));
  const { status } = evaluation;

  switch (actor.role) {
    case 'qas':
      if (status === 'draft' && evaluation.assignedQasUserId === me) add('continue_draft');
      if (status === 'returned' && stage === 'qas_rework' && ownerId === me) {
        add('rework', { reason: evaluation.reworkHistory?.findLast((entry) => entry.kind === 'returned')?.returnReason });
      }
      if (status === 'submitted' && (evaluation.qasUserId === me || evaluation.assignedQasUserId === me)) add('awaiting_qa_review', { waiting: true });
      break;
    case 'qa_lead':
      if (status === 'submitted') add('review', { focus: 'decision' });
      if (status === 'coaching_delivered') add('verify_coaching', { focus: 'verification' });
      if (QAS_STAGES.has(stage) && OVERDUE.has(live)) add('follow_up', { focus: 'sla' });
      if (status === 'assigned_ops') add('with_operations', { waiting: true });
      break;
    case 'ops_personnel':
      if (status === 'assigned_ops' && stage === 'ops_coaching' && ownerId === me) {
        const { verb, reason } = coachingWork(evaluation);
        add(verb, { focus: 'coaching', reason });
      }
      if (status === 'coaching_delivered' && evaluation.assignedOpsUserId === me) add('awaiting_verification', { waiting: true });
      break;
    case 'ops_lead':
      if (status === 'assigned_ops' && OVERDUE.has(live)) add('follow_up', { focus: 'sla' });
      break;
    case 'program_director':
      // The escalated item lands at focus=sla, where the Program Director has no actions.
      // @spec UI-WORK-SOURCE-022
      if (QA_LEAD_STAGES.has(stage) && live === 'overdue_follow_up') add('escalated_follow_up', { focus: 'sla' });
      break;
    default:
      break;
  }
  if (MISSING_OWNER_ROLES.has(actor.role) && sla?.missingOwnerReason) {
    out.push(evaluationItem('sla_missing_owner', 'assign_owner', summary, { focus: 'sla' }));
  }
  const allowed = new Set(summary.allowedActions);
  return out.filter((entry) => entry.waiting || !VERB_ACTIONS[entry.verb] || VERB_ACTIONS[entry.verb].some((action) => allowed.has(action)));
}

/**
 * The instant at which one of the caller's items about this evaluation would
 * enter the list (a Follow up at the deadline, an escalation at the
 * follow-up point), or null when none is pending.
 */
function pendingChangeAt(evaluation, summary, actor) {
  const sla = summary.activeAttempt;
  if (!sla) return null;
  const reassign = summary.allowedActions.includes('reassignSlaOwner');
  const beforeDeadline = !OVERDUE.has(sla.liveState);
  if (actor.role === 'qa_lead' && reassign && QAS_STAGES.has(sla.stageType) && beforeDeadline) return sla.deadlineIso;
  if (actor.role === 'ops_lead' && reassign && evaluation.status === 'assigned_ops' && beforeDeadline) return sla.deadlineIso;
  if (actor.role === 'program_director' && QA_LEAD_STAGES.has(sla.stageType) && sla.liveState !== 'overdue_follow_up') return sla.followUpAtIso;
  return null;
}

/** Recurrence case items (QA Lead, Operational Lead, Program Director), each titled by the case display label. */
// @spec UI-WORK-SOURCE-006, UI-WORK-SOURCE-013, UI-WORK-SOURCE-016, RECUR-UI-021, UI-WORK-API-011
function caseItems(ctx, actor) {
  const out = [];
  const directory = { careNavigators: ctx.view.list('careNavigators', {}), programs: ctx.view.list('programs', {}).filter((p) => !p.deleted) };
  for (const record of ctx.view.list('recurrenceCases', {})) {
    if (!ctx.iam.canSee(actor, 'recurrenceCases', record, ctx.view)) continue;
    const actions = allowedCaseActions(actor, record).map((entry) => entry.action);
    const routed = record.status === 'routed';
    let verb = null;
    if (actor.role === 'qa_lead' && actions.length > 0) verb = 'act_on_case';
    if (actor.role === 'ops_lead' && routed && actions.includes('logAction')) verb = 'log_completion_evidence';
    if (actor.role === 'program_director' && routed) verb = 'review_routed_case';
    if (!verb) continue;
    out.push(
      item({
        kind: 'recurrence_case',
        verb,
        entity: { type: 'recurrence_case', id: record.id, focus: null },
        title: caseLabelFor(record, directory, actor),
        context: { careNavigatorId: record.careNavigatorId, programCode: record.programCode },
        record,
        step: record.status,
      }),
    );
  }
  return out;
}

/**
 * Pending governance items: Decide for Administrators, Awaiting decision for the proposing Program Director.
 * The context names the request's subject (a change set has none: its subject is always the breach
 * categories), the requester and the request time (a change set records none), for the row's title and
 * "Requested by" line.
 */
// @spec UI-WORK-SOURCE-017, UI-WORK-SOURCE-018, UI-WORK-ROW-020
function governanceItems(ctx, actor) {
  const out = [];
  for (const [collection, kind] of GOVERNANCE) {
    for (const record of ctx.view.list(collection, {})) {
      if (record.status !== 'pending_approval' || !ctx.iam.canSee(actor, collection, record, ctx.view)) continue;
      const decide = actor.isAdministrator && ctx.iam.canPerform(actor, `${collection}.approve`, record) === null;
      const proposed = actor.role === 'program_director' && record.requestedByUserId === actor.userId;
      if (!decide && !proposed) continue;
      out.push(
        item({
          kind,
          verb: decide ? 'decide' : 'awaiting_decision',
          entity: { type: kind, id: record.id, focus: null },
          context: { programCode: record.programCode, subject: record.subject, requestedByUserId: record.requestedByUserId, requestedAtIso: record.requestedAtIso },
          reason: record.requestReason,
          record,
          step: record.status,
          waiting: !decide,
        }),
      );
    }
  }
  return out;
}

/**
 * Finish setup items for active users, titled with the user's name: listed
 * while IAM allows `users.issueSetupLink` on a user with no credential, or
 * `users.update` on a program-scoped user with no programs (IAM-SCOPE-010).
 */
// @spec UI-WORK-SOURCE-019, UI-WORK-SOURCE-021, UI-WORK-SOURCE-027, IAM-SCOPE-010
function userItems(ctx, actor) {
  const allows = (action, user) => ctx.iam.canPerform(actor, action, user) === null;
  const out = [];
  for (const user of ctx.view.list('users', {})) {
    if (user.status !== 'active') continue;
    const credentials = user.credentialState ?? {};
    const noCredential = credentials.hasPassword !== true && !(credentials.linkedProviders?.length > 0);
    const unscoped = isProgramScoped(user.role) && (user.programCodes ?? []).length === 0;
    if (!(noCredential && allows('users.issueSetupLink', user)) && !(unscoped && allows('users.update', user))) continue;
    out.push(item({ kind: 'user_setup', verb: 'finish_setup', entity: { type: 'user', id: user.id, focus: null }, title: user.name, record: user, step: 'setup' }));
  }
  return out;
}

/**
 * The system health item while DATA reports `degraded`. It is attention-only:
 * no action clears it (the status clears when its cause does). UI-NAV's
 * `routeFor` builds `#/admin/health?job={focus}` for a `system` reference and
 * needs a focus, so the item names the health panel itself (`job=health`,
 * which System health opens at the page top).
 */
// @spec UI-WORK-SOURCE-020, UI-WORK-SOURCE-021
function healthItems(ctx) {
  if (ctx.health?.status() !== 'degraded') return [];
  const at = ctx.now;
  return [
    item({
      kind: 'system_health',
      verb: 'check_system_health',
      entity: { type: 'system', id: 'health', focus: 'health' },
      record: { createdAtIso: at, updatedAtIso: at },
      step: 'degraded',
    }),
  ];
}

/**
 * The caller's My Work items and the instant the list would next change.
 * @param {{ view: object, now: string, iam: object, health?: object, repo?: object }} ctx
 * @param {object} actor IAM Actor
 * @returns {{ items: object[], meta: { storeEpoch?: string, storeRev?: number, nextChangeAtIso: string | null } }}
 */
// @spec UI-WORK-API-001, UI-WORK-API-003, UI-WORK-API-004, UI-WORK-API-005, IAM-MRN-004, UI-WORK-API-006, UI-WORK-API-007, UI-WORK-API-008, UI-WORK-API-010, UI-WORK-API-011, UI-WORK-API-012, UI-WORK-API-013, UI-WORK-API-014, UI-WORK-API-015, UI-WORK-API-016, UI-WORK-API-017, UI-WORK-API-018, UI-WORK-API-020, UI-WORK-SOURCE-021, UI-WORK-SOURCE-024, UI-WORK-SOURCE-026
export function myWork(ctx, actor) {
  const items = [];
  const changes = [];
  for (const evaluation of ctx.view.list('evaluations', {})) {
    if (evaluation.deleted || !WORK_STATUSES.has(evaluation.status)) continue;
    const summary = evaluationSummary(evaluation, actor, ctx);
    if (!summary) continue;
    items.push(...evaluationItems(evaluation, summary, actor));
    const at = pendingChangeAt(evaluation, summary, actor);
    if (at) changes.push(at);
  }
  items.push(...caseItems(ctx, actor), ...governanceItems(ctx, actor));
  if (actor.isAdministrator) items.push(...userItems(ctx, actor), ...healthItems(ctx));

  const nextChangeAtIso = changes.length > 0 ? changes.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : null;
  const meta = ctx.repo ? { storeEpoch: ctx.repo.storeEpoch(), storeRev: ctx.repo.storeRev() } : {};
  return { items, meta: { ...meta, nextChangeAtIso } };
}
