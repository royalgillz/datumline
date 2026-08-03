// NOTIF's notification text renderer (notifications design, Rendering and
// Message Content Rules). Pure and shared by browser and server: the UI-DS
// label module and time formatter are passed in, never imported here, so
// every display word comes from the label maps and every time from the
// caller's formatter. Notifications store no title; this module is the only
// place one is built, from `params`, the record IDs and the program code.

const MAX_TITLE = 120;
const MAX_NAME = 40;
const ELLIPSIS = '…';

// shortcut: a title longer than 120 characters after the 40-character name
// rule is cut to 119 plus an ellipsis; no template reaches it with labels
// under 60 characters, upgrade by shortening the template if one ever does.
function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}${ELLIPSIS}` : text;
}

const name = (snapshot) => clip(String(snapshot ?? ''), MAX_NAME);

function textContext({ labels, formatDateTime }, notification) {
  const p = notification.params ?? {};
  const lookup = (map, key) => labels.label(labels[map], key);
  const stage = (key) => lookup('STAGE_LABELS', key);
  return {
    p,
    id: p.evaluationId,
    entityId: notification.link?.entityId,
    stage,
    lookup,
    severity: () => lookup('CLASSIFICATION_LABELS', p.severity),
    tier: () => lookup('REQUIRED_ACTION_LABELS', p.requiredActionKey),
    // The change by its subject, or the kind and ID on a notice stored before `params.subject` existed (NOTIF-TEXT-053).
    change: () =>
      p.subject
        ? `${lookup('GOVERNANCE_SUBJECT_LABELS', p.subject)} change`
        : `${lookup('ENTITY_TYPE_LABELS', notification.link?.entityType)} ${notification.link?.entityId}`,
    cn: () => `${name(p.careNavigatorNameSnapshot)} · ${p.flagCode}`,
    due: () => formatDateTime(p.dueAtIso, { timeZone: p.timezone, variant: 'datetime' }),
    // The escalation owner: the named owner, or the role pool when no person owns the stage.
    owner: () =>
      p.ownerUserId === null && p.ownerRole
        ? `, ${lookup('ROLE_LABELS', p.ownerRole)} pool`
        : `, assigned to ${name(p.ownerNameSnapshot)}`,
    priority: notification.priority,
  };
}

const ALREADY = { due_soon: ', already due soon', overdue: ', already overdue', overdue_follow_up: ', already overdue' };

const GOVERNANCE = {
  pending_approval: (c) => `Approval needed: ${c.change()}`,
  scheduled: (c) => `Approved and scheduled: ${c.change()}`,
  activated: (c) => `Now active: ${c.change()}`,
  rejected: (c) => `Rejected: ${c.change()}`,
  withdrawn: (c) => `Withdrawn: ${c.change()}`,
  canceled: (c) => `Activation canceled: ${c.change()}`,
  activation_failed: (c) => `Activation failed: ${c.change()}`,
};

const escalated = (c, text) => (c.priority === 'escalation' ? `${text}${c.owner()}` : text);

/** One title template per catalog type. */
const TEMPLATES = {
  evaluation_submitted: (c) => `${c.id} submitted for review: ${c.severity()}`,
  evaluation_resubmitted: (c) => `${c.id} rework resubmitted: ${c.severity()}`,
  evaluation_returned_for_rework: (c) => `${c.id} returned for rework: see the reason on the record`,
  evaluation_closed_not_escalated: (c) => `${c.id} closed, not escalated`,
  // The variant follows priority: the Ops assignee acts, everyone else is told.
  evaluation_assigned_to_operations: (c) =>
    c.priority === 'action' ? `${c.id} assigned to you for coaching` : `${c.id} assigned to Operations`,
  coaching_submitted: (c) => `Coaching delivered on ${c.id}`,
  coaching_returned: (c) => `Coaching on ${c.id} returned for revision`,
  coaching_accepted: (c) => `${c.id} coaching accepted, evaluation closed`,
  evaluation_reopened: (c) => `${c.id} reopened to ${c.stage(c.p.destination)} by an Administrator`,
  evaluation_encounter_corrected: (c) => `Encounter date/time corrected on ${c.id}`,
  evaluation_care_navigator_corrected: (c) => `Care Navigator corrected on ${c.id}`,
  evaluation_draft_deleted: (c) => `Draft ${c.id} was deleted by an Administrator`,
  evaluation_restored: (c) => `${c.id} draft restored`,

  sla_due_soon: (c) => `Due soon: ${c.id} ${c.stage(c.p.stageType)}, due ${c.due()}`,
  sla_overdue: (c) => escalated(c, `Overdue: ${c.id} ${c.stage(c.p.stageType)}`),
  sla_overdue_follow_up: (c) => escalated(c, `Still overdue: ${c.id} ${c.stage(c.p.stageType)}`),
  // The notice names no missing-owner reason; reason wording comes only from MISSING_OWNER_REASON_LABELS.
  // @spec UI-DS-LABEL-026
  sla_missing_owner: (c) => `Needs an owner: ${c.id} ${c.stage(c.p.stageType)}`,
  // The state leads; a stage moved to a role pool is no one member's, so its title names the pool.
  sla_owner_reassigned: (c) => {
    const subject = `${c.id} ${c.stage(c.p.stageType)}`;
    if (c.priority !== 'action') return `No longer assigned to you: ${subject}`;
    const lead = c.p.ownerUserId === null && c.p.ownerRole ? `Moved to the ${c.lookup('ROLE_LABELS', c.p.ownerRole)} pool` : 'Reassigned to you';
    return `${lead}: ${subject}${ALREADY[c.p.liveState] ?? ''}`;
  },

  recurrence_case_opened: (c) => `Recurrence case opened: ${c.cn()}, ${c.tier()}`,
  recurrence_case_reopened: (c) => `Recurrence case reopened: ${c.cn()}`,
  recurrence_case_requalified: (c) => `Recurrence case active again: ${c.cn()}`,
  recurrence_tier_escalated: (c) => `Required action raised to ${c.tier()}: ${c.cn()}`,
  recurrence_tier_lowered: (c) => `Required action lowered to ${c.tier()}: ${c.cn()}`,
  recurrence_count_reduced: (c) => `Recurrence count updated: ${c.cn()}, now ${c.p.count}`,
  recurrence_case_adjusted: (c) => `Recurrence case below threshold after a change: ${c.cn()}`,
  recurrence_action_logged: (c) => `Action logged on recurrence case: ${c.cn()}`,
  recurrence_evidence_logged: (c) => `Completion evidence logged: ${c.cn()}`,
  recurrence_case_routed: (c) => `Recurrence case routed to leadership: ${c.cn()}`,
  recurrence_case_resolved: (c) => `Recurrence case resolved: ${c.cn()}`,

  system_job_failing: (c) => `Background job failing: ${c.p.jobName}`,
  system_outbox_dead: () => 'Outbound messages could not be delivered',

  ...Object.fromEntries(
    ['sla_configuration_request', 'breach_category_change_set'].flatMap((family) =>
      Object.entries(GOVERNANCE).map(([status, template]) => [`${family}_${status}`, template]),
    ),
  ),
};

/**
 * The title of a notification as the read endpoints return it (`type`,
 * `priority`, `params`, `link`, `programCode`). `labels` is the UI-DS label
 * module (its maps and `label`), `formatDateTime` the UI-DS time formatter.
 * Returns `{ title }`; an unknown type reads "Notification on {entityId}".
 */
// @spec NOTIF-TEXT-001, NOTIF-TEXT-003, NOTIF-TEXT-004, NOTIF-TEXT-005, NOTIF-TEXT-006, NOTIF-TEXT-007, NOTIF-TEXT-008, NOTIF-TEXT-010, NOTIF-TEXT-011
// @spec NOTIF-TEXT-012, NOTIF-TEXT-013, NOTIF-TEXT-014, NOTIF-TEXT-015, NOTIF-TEXT-016, NOTIF-TEXT-017, NOTIF-TEXT-018, NOTIF-TEXT-019, NOTIF-TEXT-020, NOTIF-TEXT-021, NOTIF-TEXT-022, NOTIF-TEXT-023, NOTIF-TEXT-024
// @spec NOTIF-TEXT-025, NOTIF-TEXT-026, NOTIF-TEXT-027, NOTIF-TEXT-028, NOTIF-TEXT-029, NOTIF-TEXT-030, NOTIF-TEXT-031, NOTIF-TEXT-032, NOTIF-TEXT-033, NOTIF-TEXT-034, NOTIF-TEXT-035, NOTIF-TEXT-036, NOTIF-TEXT-037
// @spec NOTIF-TEXT-038, NOTIF-TEXT-039, NOTIF-TEXT-040, NOTIF-TEXT-041, NOTIF-TEXT-042, NOTIF-TEXT-043, NOTIF-TEXT-044, NOTIF-TEXT-045, NOTIF-TEXT-046, NOTIF-TEXT-047, NOTIF-TEXT-048, NOTIF-TEXT-049, NOTIF-TEXT-050
// @spec NOTIF-WF-009, NOTIF-WF-010, RECUR-NOTIF-019, UI-DS-LABEL-028, UI-DS-LABEL-029, NOTIF-TEXT-052, NOTIF-TEXT-053
export function renderNotification(notification, options) {
  const template = Object.hasOwn(TEMPLATES, notification?.type) ? TEMPLATES[notification.type] : null;
  if (!template) return { title: `Notification on ${notification?.link?.entityId}` };
  return { title: clip(template(textContext(options, notification)), MAX_TITLE) };
}
