// Every domain key's display text (UI-DS, Formatting and Labels). Each map is
// keyed by an enum declared in the shared domain module src/domain; the
// enum-coverage test (UI-DS-LABEL-010) fails when a key lacks its text. Read
// every map through label(map, key, { role, short, status }).

/** The case display label (UI-DS, Case display label): one rule shared with the server read models. */
// @spec UI-DS-LABEL-044
export { caseDisplayLabel as caseLabel } from '../domain/recurrence.js';

/** Evaluation statuses, each with a long and a short form. */
// @spec UI-DS-LABEL-002
export const STATUS_LABELS = Object.freeze({
  draft: Object.freeze({ long: 'Draft', short: 'Draft' }),
  submitted: Object.freeze({ long: 'Submitted for QA Lead Review', short: 'QA Lead Review' }),
  returned: Object.freeze({ long: 'Returned for Rework', short: 'Rework' }),
  assigned_ops: Object.freeze({ long: 'Assigned to Operations', short: 'With Operations' }),
  coaching_delivered: Object.freeze({ long: 'Coaching Delivered', short: 'Coaching to verify' }),
  closed: Object.freeze({ long: 'Closed', short: 'Closed' }),
});

/** SLA stages. */
// @spec UI-DS-LABEL-003
export const STAGE_LABELS = Object.freeze({
  qas_submission: 'QAS Submission',
  qas_rework: 'QAS Rework',
  qa_lead_review: 'QA Lead Review',
  ops_coaching: 'Ops Coaching',
  qa_lead_verification: 'QA Lead Verification',
});

/** Evaluation classifications. */
// @spec UI-DS-LABEL-004
export const CLASSIFICATION_LABELS = Object.freeze({
  meets_standard: 'Meets Standard',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
});

/** SLA attempt outcomes. */
// @spec UI-DS-LABEL-005
export const OUTCOME_LABELS = Object.freeze({
  pending: 'Pending',
  compliant: 'Compliant',
  noncompliant: 'Noncompliant',
  not_applicable: 'Not Applicable',
});

/** SLA live states. */
// @spec UI-DS-LABEL-006
export const LIVE_STATE_LABELS = Object.freeze({
  on_track: 'On track',
  due_soon: 'Due soon',
  overdue: 'Overdue',
  overdue_follow_up: 'Overdue follow-up',
  closed: 'Closed',
});

/** RPT live-state buckets (LIVE_STATE_BUCKETS of src/domain/metrics.js): the four SLA states, then the two data defects. */
// @spec UI-DS-LABEL-032
export const LIVE_STATE_BUCKET_LABELS = Object.freeze({
  on_track: LIVE_STATE_LABELS.on_track,
  due_soon: LIVE_STATE_LABELS.due_soon,
  overdue: LIVE_STATE_LABELS.overdue,
  overdue_follow_up: LIVE_STATE_LABELS.overdue_follow_up,
  no_open_attempt: 'Data issue: no open attempt',
  multiple_open_attempts: 'Data issue: several open attempts',
});

/** flow.status_now buckets: the live-state buckets plus `not_timed` (a status with no SLA attempt, the Draft node). */
// @spec UI-DS-LABEL-034
export const FLOW_BUCKET_LABELS = Object.freeze({
  ...LIVE_STATE_BUCKET_LABELS,
  not_timed: 'Not timed',
});

/** sla.queue_aging buckets (SLA_QUEUE_AGING_BUCKETS of src/domain/metrics/families/sla.js), by business hours left. */
// @spec UI-DS-LABEL-035
export const QUEUE_AGING_BUCKET_LABELS = Object.freeze({
  overdue: LIVE_STATE_LABELS.overdue,
  under_2h: 'Under 2 business hours left',
  from_2_to_8h: '2 to 8 business hours left',
  from_8_to_24h: '8 to 24 business hours left',
  over_24h: '24 business hours or more left',
});

/** The short axis names of the same buckets, under a chart axis caption that carries the unit ("Business hours left"). */
// @spec UI-DS-LABEL-041
export const QUEUE_AGING_AXIS_LABELS = Object.freeze({
  overdue: 'Overdue',
  under_2h: 'Under 2h',
  from_2_to_8h: '2 to 8h',
  from_8_to_24h: '8 to 24h',
  over_24h: '24h or more',
});

/** The named drill groups of the RPT catalog (each `drill.groups` list), the split lines of their tiles and the drill page's group line. */
// @spec UI-DS-LABEL-036
export const METRIC_SPLIT_LABELS = Object.freeze({
  new: 'New',
  returned_to_me: 'Returned to me',
  awaiting_first_validation: 'Awaiting first validation',
  awaiting_revalidation: 'Awaiting revalidation',
  before: 'Before coaching',
  after: 'After coaching',
  closed: 'Closed',
  open: 'Open',
});

/** RPT period presets (PERIOD_PRESETS of src/domain/metrics/periods.js), as the Insights filter bar names them. */
/** The My Work KPI rail's queue.overdue card, by role: the stages its count covers (UI-WORK KPI rail). */
// @spec UI-DS-LABEL-042
export const KPI_OVERDUE_LABELS = Object.freeze({
  qa_lead: 'Overdue in QA Lead stages',
  ops_lead: 'Overdue coaching',
  program_director: 'Overdue, escalated to you',
  administrator: 'Overdue, every stage',
});

// @spec UI-DS-LABEL-033
export const PERIOD_PRESET_LABELS = Object.freeze({
  last_7_days: 'Last 7 days',
  last_30_days: 'Last 30 days',
  current_week: 'This week',
  current_month: 'This month',
  current_quarter: 'This quarter',
  current_year: 'This year',
  previous_week: 'Previous week',
  previous_month: 'Previous month',
  previous_quarter: 'Previous quarter',
  custom: 'Custom dates',
});

/**
 * Endpoint action names used as `allowedActions` keys. A role-aware entry is
 * `{ byRole: { [role]: text }, other: text }`.
 */
// @spec UI-DS-LABEL-007, UI-DS-LABEL-008, UI-DS-LABEL-012, UI-DS-LABEL-043
export const ACTION_LABELS = Object.freeze({
  update: 'Save draft',
  submit: 'Submit for QA Lead review',
  closeNotEscalated: 'Close, not escalated',
  returnForRework: 'Return for rework',
  assignToOperations: 'Assign to Operations',
  saveCoachingDraft: 'Save coaching draft',
  submitCoaching: 'Submit coaching',
  returnCoaching: 'Return to Operations',
  acceptCoaching: 'Accept and close',
  bulkAssignToOperations: 'Assign to Operations',
  bulkAcceptCoaching: 'Accept and close',
  adminReopen: 'Reopen',
  correctEncounter: 'Correct encounter date and time',
  correctCareNavigator: 'Correct Care Navigator',
  reassignSlaOwner: 'Reassign stage owner',
  deleteDraft: 'Delete draft',
  restoreDraft: 'Restore',
  logAction: Object.freeze({
    byRole: Object.freeze({ ops_lead: 'Log completion evidence' }),
    other: 'Log action',
    // With a case status: "Log action" while open, "Add note" in any other status.
    byStatus: Object.freeze({ open: 'Log action' }),
    otherStatus: 'Add note',
  }),
  route: 'Route to leadership',
  resolve: 'Resolve',
  confirmLowerTier: 'Lower requirement',
});

/** IAM's six role keys. */
// @spec UI-DS-LABEL-009
export const ROLE_LABELS = Object.freeze({
  qas: 'QAS',
  qa_lead: 'QA Lead',
  ops_personnel: 'Operational Personnel',
  ops_lead: 'Operational Lead',
  program_director: 'Program Director',
  administrator: 'Administrator',
});

/** Flag kinds, the severity word a FlagTag states beside its code. */
// @spec UI-DS-LABEL-012, UI-DS-LABEL-023, UI-DS-STATUS-013
export const FLAG_KIND_LABELS = Object.freeze({
  critical_failure: 'Critical Failure',
  red_flag: 'Red Flag',
});

/** My Work verbs, one per UI-WORK `WORK_VERBS` key. */
// @spec UI-DS-LABEL-009
export const WORK_VERB_LABELS = Object.freeze({
  continue_draft: 'Continue draft',
  rework: 'Rework',
  awaiting_qa_review: 'Awaiting QA Lead Review',
  review: 'Review',
  verify_coaching: 'Verify coaching',
  follow_up: 'Follow up',
  act_on_case: 'Act on case',
  assign_owner: 'Assign owner',
  with_operations: 'With Operations',
  coach: 'Coach',
  revise_coaching: 'Revise coaching',
  coaching_draft_in_progress: 'Draft in progress',
  awaiting_verification: 'Awaiting verification',
  log_completion_evidence: 'Log completion evidence',
  escalated_follow_up: 'Escalated: follow up with QA Leads',
  review_routed_case: 'Review routed case',
  awaiting_decision: 'Awaiting decision',
  decide: 'Decide',
  finish_setup: 'Finish setup',
  check_system_health: 'Check system health',
});

/** The basis of a counted evaluation version, one per EVAL `COUNTING_BASES` key. */
// @spec UI-DS-LABEL-009
export const COUNTING_BASIS_LABELS = Object.freeze({
  qa_lead_decision: 'QA Lead decision',
  correction: 'correction',
  admin_reopen: 'administrator reopening',
});

/** Evaluation version reasons, one per EVAL `VERSION_REASON_KEYS` key. */
// @spec UI-DS-LABEL-009
export const VERSION_REASON_LABELS = Object.freeze({
  submitted: 'Submitted',
  rework_resubmitted: 'Resubmitted after rework',
  encounter_corrected: 'Encounter corrected',
  care_navigator_corrected: 'Care Navigator corrected',
  admin_reopened: 'Administrator reopening to QAS Rework',
});

/** Evaluation timeline entry kinds, one per EVAL `TIMELINE_KINDS` key. */
// @spec UI-DS-LABEL-009
export const TIMELINE_KIND_LABELS = Object.freeze({
  created: 'Created',
  audit_event: 'Recorded',
  sla_started: 'SLA stage started',
  submitted: 'Submitted',
  resubmitted: 'Resubmitted',
  corrected: 'Corrected',
  encounter_corrected: 'Encounter corrected',
  care_navigator_corrected: 'Care Navigator corrected',
  reopened: 'Reopened',
  duplicate_acknowledged: 'Possible duplicate acknowledged',
  closed_not_escalated: 'Closed, not escalated',
  returned_for_rework: 'Returned for rework',
  assigned_to_operations: 'Assigned to Operations',
  coaching_draft_saved: 'Coaching draft saved',
  coaching_submitted: 'Coaching submitted',
  coaching_returned: 'Coaching returned',
  coaching_withdrawn: 'Coaching withdrawn',
  coaching_accepted: 'Coaching accepted',
  deleted: 'Draft deleted',
  restored: 'Draft restored',
  sla_breached: 'SLA stage missed',
  sla_closed: 'SLA stage closed',
  sla_reassigned: 'SLA stage reassigned',
  sla_opened: 'SLA stage opened',
});

/** Notification categories, one per NOTIF `NOTIFICATION_CATEGORIES` key. */
// @spec UI-DS-LABEL-009
export const NOTIFICATION_CATEGORY_LABELS = Object.freeze({
  workflow: 'Workflow',
  sla: 'SLA',
  recurrence: 'Recurrence',
  governance: 'Governance',
  system: 'System',
});

/** The evaluation's `closure.kind`, one per EVAL `EVALUATION_CLOSURE_KINDS` key (never SLA attempt closures). */
// @spec UI-DS-LABEL-009
export const CLOSURE_KIND_LABELS = Object.freeze({
  // The short form names the kind after the word "Closed" (the stage stepper's Closed step).
  not_escalated: Object.freeze({ long: 'Closed, not escalated', short: 'Not escalated' }),
  coaching_accepted: 'Coaching accepted',
});

/** Required-action tiers, one per RECUR `REQUIRED_ACTIONS` key. */
// @spec RECUR-UI-023, UI-DS-LABEL-009
export const REQUIRED_ACTION_LABELS = Object.freeze({
  targeted_coaching: 'Targeted Coaching',
  formal_retraining: 'Formal Retraining & Performance Review',
  escalation_corrective: 'Escalation to Ops Leadership for Corrective Action Plan',
  immediate_leadership: 'Immediate Leadership Review',
});

/** Recurrence case statuses, one per RECUR `CASE_STATUSES` key. */
// @spec RECUR-UI-001, UI-DS-LABEL-009
export const CASE_STATUS_LABELS = Object.freeze({
  open: 'Open',
  action_logged: 'Action Logged',
  routed: 'Routed to Leadership',
  resolved: 'Resolved',
  adjusted_below_threshold: 'Adjusted Below Threshold',
});

/** Recurrence case statuses phrased as the event that entered each, for the case timeline. */
// @spec UI-DS-LABEL-045
export const CASE_STATUS_EVENT_LABELS = Object.freeze({
  open: 'Case opened',
  action_logged: 'Action logged',
  routed: 'Routed to leadership',
  resolved: 'Resolved',
  adjusted_below_threshold: 'Adjusted below threshold',
});

/** The case timeline's phrasing of an entry into `open` from `resolved` or `adjusted_below_threshold`. */
// @spec UI-DS-LABEL-046
export const CASE_REOPENED_EVENT_LABEL = 'Case reopened';

/** Recurrence case action log entry types, one per RECUR `ACTION_LOG_TYPES` key. */
// @spec UI-DS-LABEL-009, UI-DS-LABEL-010
export const ACTION_LOG_TYPE_LABELS = Object.freeze({
  action: 'QA Lead action',
  completion_evidence: 'Completion evidence',
  system: 'System',
});

/** Recurrence case tier change directions, one per RECUR `TIER_CHANGE_DIRECTIONS` key. */
// @spec UI-DS-LABEL-009, UI-DS-LABEL-010
export const TIER_CHANGE_DIRECTION_LABELS = Object.freeze({
  up: 'Escalated',
  held: 'Requirement held',
  reset: 'New episode',
  down_confirmed: 'Requirement lowered',
});

/** Why an occurrence left a recurrence case, one per RECUR `REMOVAL_REASONS` key. */
// @spec UI-DS-LABEL-009, UI-DS-LABEL-010
export const REMOVAL_REASON_LABELS = Object.freeze({
  no_longer_counted: 'No longer counted',
  flag_removed: 'Flag removed',
  care_navigator_changed: 'Care Navigator changed',
  outside_lookback: 'Outside the lookback window',
  merged_as_duplicate: 'Merged as a duplicate call',
});

/**
 * The status explanation of a recurrence case (recurrence design, States the
 * UI Must Represent), one per RECUR `CASE_STATUSES` key. A fixed sentence is a
 * string; a sentence with a value or a variant is a function of
 * `{ tier, date, routingTier, awaitingEvidence, role }` (`tier` the required
 * action's label, `date` the formatted resolution date) returning the sentence,
 * or null when the status shows none in that variant. Read directly, not
 * through label().
 */
// The reader variant (recurrence design, Reader explanations): pass
// `readerOnly: true` when the viewer holds no allowed case action, and the
// entry states who acts instead of giving an instruction.
// @spec UI-DS-LABEL-009, UI-DS-LABEL-010, UI-DS-LABEL-065
export const CASE_STATUS_EXPLANATIONS = Object.freeze({
  open: ({ tier, readerOnly }) => (readerOnly ? 'Waiting for a QA Lead to log the action taken.' : `${tier} is required. Log the action taken.`),
  action_logged: ({ routingTier, readerOnly }) => {
    if (readerOnly) return routingTier ? 'Waiting for a QA Lead to route this case to Operations leadership.' : 'Waiting for a QA Lead to resolve this case.';
    return routingTier ? 'This tier requires routing to Operations leadership before it can be resolved.' : null;
  },
  routed: ({ awaitingEvidence, role, readerOnly }) => {
    if (!awaitingEvidence) return null;
    return role === 'ops_lead' && !readerOnly ? 'Log completion evidence.' : 'Waiting for completion evidence from an Operational Lead.';
  },
  resolved: ({ date }) => `Resolved on ${date}. Reopens automatically if a new validated occurrence qualifies.`,
  adjusted_below_threshold: 'Below threshold after a change to validated evaluations; no action is required. Reopens automatically if the pattern recurs.',
});

/** Why an open SLA stage has no valid owner, one per SLA `MISSING_OWNER_REASONS` key: the only source of this wording. */
// @spec UI-DS-LABEL-025, UI-DS-LABEL-026
export const MISSING_OWNER_REASON_LABELS = Object.freeze({
  user_missing: 'User not found',
  user_inactive: 'User inactive',
  user_unassigned: 'Not assigned to this program',
  user_role_changed: 'Role changed',
  pool_empty: 'No eligible users',
});

/** Why a notification occurrence had no recipient, one per reason in NOTIF `LEDGER_REASONS`. */
// @spec UI-DS-LABEL-027
export const NOTIFICATION_LEDGER_REASON_LABELS = Object.freeze({
  no_eligible_recipient: 'No eligible recipient',
  evaluation_deleted: 'Evaluation deleted',
  attempt_not_open: 'Stage no longer open',
  ownership_entry_not_current: 'Owner already changed',
  episode_ended: 'Owner already valid',
});

/** A notification link's entity type, one per NOTIF `LINK_ENTITY_TYPES` key. */
// @spec UI-DS-LABEL-028
export const ENTITY_TYPE_LABELS = Object.freeze({
  evaluation: 'Evaluation',
  recurrence_case: 'Recurrence case',
  sla_configuration_request: 'SLA configuration request',
  breach_category_change_set: 'Breach category change set',
  system: 'System',
});

/** Earlier-coaching outcomes, one per RPT `EARLIER_COACHING_OUTCOMES` key. */
// @spec UI-DS-LABEL-024, RPT-CONTEXT-011
export const EARLIER_COACHING_OUTCOME_LABELS = Object.freeze({
  accepted_first_pass: 'Accepted first time',
  accepted_after_return: 'Accepted after return',
  in_progress: 'In progress',
  ended_by_reopening: 'Ended by reopening',
});

/** Search result types, plural, one per `SEARCH_TYPES` key (`src/domain/schemas/search.js`). */
// @spec UI-NAV-SPAGE-001
export const SEARCH_TYPE_LABELS = Object.freeze({
  evaluation: 'Evaluations',
  care_navigator: 'Care Navigators',
  recurrence_case: 'Recurrence cases',
  program: 'Programs',
  flag: 'Flags',
  user: 'Users',
});

/** Why a notification's work is closed, one per NOTIF `WORK_CLOSED_REASONS` key. */
// @spec UI-NAV-BELL-011, NOTIF-BELL-008
export const WORK_CLOSED_REASON_LABELS = Object.freeze({
  completed: 'Done',
  no_longer_assigned: 'No longer assigned to you',
  withdrawn: 'No longer needed',
});

/** Why the sign-in screen is shown, one per DATA boot `signedOutReason` value. */
// @spec UI-NAV-SESSION-006, UI-NAV-SESSION-007
export const SIGNED_OUT_REASON_LABELS = Object.freeze({
  deactivated: 'Your account was deactivated',
  signed_out: 'You were signed out',
  idle_expired: 'You were signed out after a period of inactivity',
});

/** The My Work groups, one per UI-WORK `WORK_GROUP_KEYS` key (`src/work/workGroups.js`). */
// @spec UI-WORK-ROW-011, UI-DS-LABEL-030
export const WORK_GROUP_LABELS = Object.freeze({
  overdue: 'Overdue',
  due_soon: 'Due soon',
  due_today: 'Due today',
  upcoming: 'Upcoming',
  no_deadline: 'No deadline',
  waiting: 'Waiting on others',
});

/** The stage stepper's steps, one per UI-PAGE `STAGE_STEPS` key (`src/evaluation/stageSteps.js`). */
// @spec UI-PAGE-STEP-004, UI-DS-LABEL-030, UI-DS-LABEL-067
export const STAGE_STEP_LABELS = Object.freeze({
  qas_scoring: 'QAS scoring',
  qa_lead_review: 'QA Lead Review',
  ops_coaching: 'Ops Coaching',
  qa_lead_verification: 'QA Lead Verification',
  closed: 'Closed',
});

/** The Care Navigator's response to coaching, one per EVAL `careNavigatorResponse.kind` value. */
export const COACHING_RESPONSE_KIND_LABELS = Object.freeze({
  acknowledged: 'Acknowledged',
  disagreed: 'Disagreed',
  not_captured: 'Not captured',
});

/** A review decision, one per EVAL `REVIEW_DECISION_KINDS` key. */
// @spec UI-DS-LABEL-031
export const REVIEW_DECISION_LABELS = Object.freeze({
  not_escalated: 'Closed, not escalated',
  returned_for_rework: 'Returned for rework',
  assigned_to_operations: 'Assigned to Operations',
});

/** An evaluation content field, one per EVAL `EVALUATION_CONTENT_FIELDS` key (rework targets, changed fields). */
// @spec UI-DS-LABEL-031
export const CONTENT_FIELD_LABELS = Object.freeze({
  careNavigatorId: 'Care Navigator',
  careNavigatorNameSnapshot: 'Care Navigator name',
  mrn: 'MRN',
  encounterTypeId: 'Encounter type',
  encounterTypeNameSnapshot: 'Encounter type name',
  encounterLocal: 'Encounter date and time',
  timezone: 'Time zone',
  encounterAtIso: 'Encounter instant',
  sourceReference: 'Source reference',
  results: 'Rubric results',
  flags: 'Flags',
  overallComment: 'Overall comment',
});

/** A field of one rubric result or flag, one per EVAL `EVALUATION_CONTENT_ITEM_FIELDS` key, after the code ("L3 rating"). */
// @spec UI-DS-LABEL-031
export const CONTENT_ITEM_FIELD_LABELS = Object.freeze({
  rating: 'rating',
  comment: 'comment',
  commentSnippet: 'comment snippet',
  evidenceTimestamp: 'evidence timestamp',
  naJustification: 'N/A justification',
  nameSnapshot: 'name',
  weightSnapshot: 'weight',
  kind: 'kind',
  severity: 'severity',
});

/** How an earlier coaching attempt ended, one per EVAL `coachingHistory[].endedKind` value. */
export const COACHING_ENDED_KIND_LABELS = Object.freeze({
  returned_to_operations: 'Returned to Operations',
  administrative_reopening: 'Withdrawn by an administrator reopening',
});

/** Why an SLA attempt started, one per SLA `START_BASES` key. */
// @spec UI-DS-LABEL-037
export const SLA_START_BASIS_LABELS = Object.freeze({
  first_save: 'First save of the draft',
  submit: 'Submitted with no earlier save',
  transition: 'Previous stage ended',
  restore_continuation: "Restored draft, continuing the deleted draft's attempt",
});

/** How an SLA attempt ended, one per SLA `CLOSURE_KINDS` key (never the evaluation's closure). */
// @spec UI-DS-LABEL-038
export const SLA_CLOSURE_KIND_LABELS = Object.freeze({
  completed: 'Completed',
  withdrawn: 'Withdrawn',
});

/** Why an SLA attempt closed, one per SLA `CLOSURE_REASONS` key. */
// @spec UI-DS-LABEL-039
export const SLA_CLOSURE_REASON_LABELS = Object.freeze({
  submitted: 'Submitted',
  resubmitted: 'Resubmitted',
  closed_not_escalated: 'Closed, not escalated',
  returned_for_rework: 'Returned for rework',
  assigned_to_operations: 'Assigned to Operations',
  coaching_submitted: 'Coaching submitted',
  coaching_returned: 'Coaching returned',
  coaching_accepted: 'Coaching accepted',
  reopened_by_admin: 'Reopened by an Administrator',
  draft_deleted: 'Draft deleted',
});

/** An SLA attempt's breach documentation status, one per SLA `BREACH_DOCUMENTATION_STATUSES` key. */
// @spec UI-DS-LABEL-040
export const BREACH_DOCUMENTATION_STATUS_LABELS = Object.freeze({
  documented: 'Documented',
  documented_on_predecessor: "Documented on the deleted draft's attempt",
  not_required: 'Not required',
});

/** Governance record statuses, one per SLA `CHANGE_SET_STATUSES` key (a superset of the request statuses). */
// @spec UI-DS-LABEL-047
export const GOVERNANCE_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  pending_approval: 'Pending approval',
  scheduled: 'Scheduled',
  activated: 'Activated',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  canceled: 'Canceled',
  activation_failed: 'Activation failed',
  discarded: 'Discarded',
});

/** Governance subjects, one per SLA `CONFIGURATION_SUBJECTS` key plus `breach_categories`. */
// @spec UI-DS-LABEL-047
export const GOVERNANCE_SUBJECT_LABELS = Object.freeze({
  calendar: 'Business calendar',
  sla_config: 'Allowances and alerts',
  breach_categories: 'Breach categories',
});

/** Governance action names as `allowedActions` keys; separate from ACTION_LABELS, whose update and submit are evaluation actions. */
// @spec UI-DS-LABEL-048
export const GOVERNANCE_ACTION_LABELS = Object.freeze({
  approve: 'Approve',
  reject: 'Reject',
  cancel: 'Cancel activation',
  withdraw: 'Withdraw',
  discard: 'Discard draft',
  update: 'Save changes',
  submit: 'Submit for approval',
  create: 'Apply change',
});

/** Working days, one per SLA `WORKING_DAY_KEYS` key. */
// @spec UI-DS-LABEL-049
export const WEEKDAY_LABELS = Object.freeze({
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
});

/** Breach category kinds, one per SLA `BREACH_CATEGORY_KINDS` key. */
// @spec UI-DS-LABEL-049
export const BREACH_CATEGORY_KIND_LABELS = Object.freeze({
  standard: 'Standard',
  other: 'Other (asks for a reason)',
});

/** Breach category change set operations, one per SLA `CATEGORY_OPERATIONS` key. */
// @spec UI-DS-LABEL-049
export const CATEGORY_OPERATION_LABELS = Object.freeze({
  create: 'Add category',
  rename: 'Rename',
  activate: 'Activate',
  deactivate: 'Deactivate',
  reorder: 'Reorder',
});

/** Alert policy fields, one per field of SLA's `alertPolicySchema`. */
// @spec UI-DS-LABEL-049
export const ALERT_POLICY_FIELD_LABELS = Object.freeze({
  dueSoonRemainingFraction: 'Due soon at remaining share of allowance',
  followUpAfterOverdueBusinessHours: 'Follow-up after overdue',
});

/** Master record statuses, one per MDATA `MASTER_STATUSES` key; `inactive` is the Inactive tag. */
// @spec UI-DS-LABEL-051
export const RECORD_STATUS_LABELS = Object.freeze({
  active: 'Active',
  inactive: 'Inactive',
});

/** The status word of a soft-deleted record in a list, drawn struck through by `RecordStatusTag`. */
// @spec UI-DS-PAGE-019
export const DELETED_RECORD_LABEL = 'Deleted';

/** Master-data record kinds, one per MDATA `MASTER_DATA_ENTITY_TYPES` key. */
// @spec UI-DS-LABEL-052
export const MASTER_DATA_ENTITY_LABELS = Object.freeze({
  program: 'Program',
  rubric: 'Rubric',
  flag: 'Flag',
  care_navigator: 'Care Navigator',
  snippet: 'Snippet',
});

/** CSV import row outcomes, one per MDATA `IMPORT_ROW_OUTCOMES` key. */
// @spec UI-DS-LABEL-053
export const IMPORT_ROW_OUTCOME_LABELS = Object.freeze({
  create: 'Create',
  merge: 'Merge',
  unchanged: 'Unchanged',
  skip: 'Skip',
});

/** Snippet field kinds, one per MDATA `SNIPPET_FIELD_KINDS` key: the evaluation field a snippet fills. */
// @spec UI-DS-LABEL-054
export const SNIPPET_FIELD_KIND_LABELS = Object.freeze({
  rubric_comment: 'Rubric comment',
  flag_comment: 'Flag comment',
  return_reason: 'Return reason',
  ops_instructions: 'Operations instructions',
  coaching_notes: 'Coaching notes',
});

/** User statuses, one per IAM `USER_STATUSES` key. */
// @spec UI-DS-LABEL-055
export const USER_STATUS_LABELS = Object.freeze({
  active: 'Active',
  inactive: 'Inactive',
});

/** The kinds of a user's open work, one per IAM `OPEN_WORK_KINDS` key. */
// @spec UI-DS-LABEL-060
export const OPEN_WORK_KIND_LABELS = Object.freeze({
  draft: 'Draft',
  returned: 'Returned for rework',
  coaching: 'Coaching',
  sla_owner: 'Stage owner',
});

/** DATA's health statuses, one per `HEALTH_STATUSES` key of src/domain/health.js. */
// @spec UI-DS-LABEL-056
export const HEALTH_STATUS_LABELS = Object.freeze({
  ok: 'Healthy',
  degraded: 'Degraded',
  unavailable: 'Unavailable',
});

/** DATA's job outcomes, one per `JOB_OUTCOMES` key of src/domain/health.js. */
// @spec UI-DS-LABEL-057
export const JOB_OUTCOME_LABELS = Object.freeze({
  ok: 'Succeeded',
  changed: 'Succeeded with changes',
  failed: 'Failed',
});

/** Audit event entity types, one per `AUDIT_ENTITY_TYPES` key of src/domain/audit.js. */
// @spec UI-DS-LABEL-058
export const AUDIT_ENTITY_LABELS = Object.freeze({
  user: 'User',
  evaluation: 'Evaluation',
  program: 'Program',
  program_calendar: 'Program calendar',
  program_sla_config: 'Program SLA configuration',
  rubric: 'Rubric',
  flag: 'Flag',
  care_navigator: 'Care Navigator',
  snippet: 'Snippet',
  settings: 'Settings',
  breach_category: 'Breach category',
  breach_category_change_set: 'Breach category change set',
  sla_configuration_request: 'SLA configuration request',
  recurrence_case: 'Recurrence case',
  recurrence_policy: 'Recurrence policy',
  report_definition: 'Report',
  export: 'Export',
  job: 'Job',
  demo_clock: 'Demo clock',
  store: 'Data store',
});

/** Audit action codes, one per `AUDIT_ACTION_CODES` entry of src/domain/audit.js, each naming the change. */
// @spec UI-DS-LABEL-059
export const AUDIT_ACTION_LABELS = Object.freeze({
  'user.created': 'User created',
  'user.updated': 'User updated',
  'user.deactivated': 'User deactivated',
  'user.reactivated': 'User reactivated',
  'user.setup_link_issued': 'Setup link issued',
  'user.password_set': 'Password set',
  'user.password_changed': 'Password changed',
  'user.password_change_failed': 'Password change failed',
  'user.sessions_revoked': 'Signed out everywhere',
  'user.identity_linked': 'Sign-in identity linked',
  'user.identity_unlinked': 'Sign-in identity unlinked',
  'user.signed_in': 'Signed in',
  'user.signed_out': 'Signed out',
  'user.sign_in_failed': 'Sign-in failed',
  'user.session_expired': 'Session expired',
  'evaluation.created': 'Evaluation created',
  'evaluation.draft_saved': 'Draft saved',
  'evaluation.submitted': 'Evaluation submitted',
  'evaluation.resubmitted': 'Evaluation resubmitted',
  'evaluation.returned_for_rework': 'Returned for rework',
  'evaluation.closed_not_escalated': 'Closed without escalation',
  'evaluation.assigned_to_operations': 'Assigned to Operations',
  'evaluation.coaching_draft_saved': 'Coaching draft saved',
  'evaluation.coaching_submitted': 'Coaching submitted',
  'evaluation.coaching_returned': 'Coaching returned',
  'evaluation.coaching_accepted': 'Coaching accepted',
  'evaluation.deleted': 'Evaluation deleted',
  'evaluation.restored': 'Evaluation restored',
  'evaluation.reopened': 'Evaluation reopened',
  'evaluation.encounter_corrected': 'Encounter corrected',
  'evaluation.care_navigator_corrected': 'Care Navigator corrected',
  'evaluation.mrn_viewed': 'MRN viewed',
  'evaluation.sla_breached': 'SLA breached',
  'evaluation.sla_owner_reassigned': 'Stage owner reassigned',
  'program.created': 'Program created',
  'program.updated': 'Program updated',
  'program.activated': 'Program activated',
  'program.deactivated': 'Program deactivated',
  'program.encounter_type_added': 'Encounter type added',
  'program.encounter_type_updated': 'Encounter type updated',
  'program.encounter_type_removed': 'Encounter type removed',
  'program.return_reason_added': 'Return reason added',
  'program.return_reason_updated': 'Return reason updated',
  'program.return_reason_removed': 'Return reason removed',
  'program_calendar.revised': 'Program calendar revised',
  'program_sla_config.revised': 'Program SLA configuration revised',
  'rubric.created': 'Rubric created',
  'rubric.updated': 'Rubric updated',
  'rubric.activated': 'Rubric activated',
  'rubric.deactivated': 'Rubric deactivated',
  'rubric.deleted': 'Rubric deleted',
  'rubric.restored': 'Rubric restored',
  'flag.created': 'Flag created',
  'flag.updated': 'Flag updated',
  'flag.activated': 'Flag activated',
  'flag.deactivated': 'Flag deactivated',
  'flag.deleted': 'Flag deleted',
  'flag.restored': 'Flag restored',
  'care_navigator.created': 'Care Navigator created',
  'care_navigator.updated': 'Care Navigator updated',
  'care_navigator.activated': 'Care Navigator activated',
  'care_navigator.deactivated': 'Care Navigator deactivated',
  'care_navigator.deleted': 'Care Navigator deleted',
  'care_navigator.restored': 'Care Navigator restored',
  'snippet.created': 'Snippet created',
  'snippet.updated': 'Snippet updated',
  'snippet.activated': 'Snippet activated',
  'snippet.deactivated': 'Snippet deactivated',
  'snippet.deleted': 'Snippet deleted',
  'snippet.restored': 'Snippet restored',
  'settings.organization_updated': 'Organization settings updated',
  'settings.evaluation_updated': 'Evaluation settings updated',
  'breach_category.created': 'Breach category created',
  'breach_category.updated': 'Breach category updated',
  'breach_category_change_set.created': 'Breach category draft created',
  'breach_category_change_set.updated': 'Breach category draft updated',
  'breach_category_change_set.discarded': 'Breach category draft discarded',
  'breach_category_change_set.submitted': 'Breach category changes submitted',
  'breach_category_change_set.approved': 'Breach category changes approved',
  'breach_category_change_set.rejected': 'Breach category changes rejected',
  'breach_category_change_set.canceled': 'Breach category activation canceled',
  'breach_category_change_set.withdrawn': 'Breach category changes withdrawn',
  'breach_category_change_set.activated': 'Breach category changes activated',
  'breach_category_change_set.activation_failed': 'Breach category activation failed',
  'sla_configuration_request.submitted': 'SLA configuration request submitted',
  'sla_configuration_request.approved': 'SLA configuration request approved',
  'sla_configuration_request.rejected': 'SLA configuration request rejected',
  'sla_configuration_request.canceled': 'SLA configuration activation canceled',
  'sla_configuration_request.withdrawn': 'SLA configuration request withdrawn',
  'sla_configuration_request.activated': 'SLA configuration activated',
  'sla_configuration_request.activation_failed': 'SLA configuration activation failed',
  'recurrence_case.opened': 'Recurrence case opened',
  'recurrence_case.routed': 'Recurrence case routed',
  'recurrence_case.action_logged': 'Case action logged',
  'recurrence_case.completion_evidence_logged': 'Completion evidence logged',
  'recurrence_case.resolved': 'Recurrence case resolved',
  'recurrence_case.reopened': 'Recurrence case reopened',
  'recurrence_case.requalified': 'Recurrence case requalified',
  'recurrence_case.occurrences_changed': 'Case occurrences changed',
  'recurrence_case.count_reduced': 'Case count reduced',
  'recurrence_case.adjusted_below_threshold': 'Case adjusted below threshold',
  'recurrence_case.policy_recomputed': 'Case recomputed for a new policy',
  'recurrence_case.required_action_raised': 'Required action raised',
  'recurrence_case.required_action_lowered': 'Required action lowered',
  'recurrence_policy.created': 'Recurrence policy created',
  'recurrence_policy.revised': 'Recurrence policy revised',
  'report_definition.created': 'Report created',
  'report_definition.updated': 'Report updated',
  'report_definition.published': 'Report published',
  'report_definition.archived': 'Report archived',
  'report_definition.unarchived': 'Report unarchived',
  'report_definition.deleted': 'Report deleted',
  'report_definition.restored': 'Report restored',
  'export.generated': 'Export generated',
  'job.run_requested': 'Job run requested',
  'demo_clock.advanced': 'Demo clock moved forward',
  'store.seeded': 'Data store seeded',
  'store.restored': 'Data store restored',
  'store.migrated': 'Data store migrated',
});

/** RPT report definition statuses, one per `REPORT_DEFINITION_STATUSES` key of src/domain/schemas/reports.js. */
// @spec UI-DS-LABEL-061
export const REPORT_DEFINITION_STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived',
});

/** RPT report groupings, one per `REPORT_GROUP_BYS` key. */
// @spec UI-DS-LABEL-061
export const REPORT_GROUP_BY_LABELS = Object.freeze({
  none: 'No grouping',
  program: 'Program',
  care_navigator: 'Care Navigator',
  qas: 'QAS',
  status: 'Status',
  classification: 'Classification',
  encounter_type: 'Encounter type',
  rubric: 'Rubric',
  week: 'Week',
  month: 'Month',
});

/** RPT report chart types, one per `REPORT_CHART_TYPES` key. */
// @spec UI-DS-LABEL-061
export const REPORT_CHART_TYPE_LABELS = Object.freeze({
  table: 'Table',
  metric_cards: 'Metric cards',
  classification_bar: 'Classification bar',
  bar: 'Bar chart',
  line: 'Line chart',
});

/** RPT report period kinds, one per `REPORT_PERIOD_KINDS` key. */
// @spec UI-DS-LABEL-061
export const REPORT_PERIOD_KIND_LABELS = Object.freeze({
  fixed: 'Fixed dates',
  relative: 'Relative period',
});

/** RPT report audiences, one per `REPORT_AUDIENCES` key, each as `ROLE_LABELS` names the role. */
// @spec UI-DS-LABEL-061
export const REPORT_AUDIENCE_LABELS = Object.freeze({
  qa_lead: 'QA Lead',
  ops_lead: 'Operational Lead',
  program_director: 'Program Director',
});

/** RPT export kinds, one per `EXPORT_KINDS` key. */
// @spec UI-DS-LABEL-061
export const EXPORT_KIND_LABELS = Object.freeze({
  evaluations: 'All Evaluations',
  drilldown: 'Drill-down',
  report: 'Report',
  'sla-attempts': 'SLA attempts',
});

/** An export body's `identifiers` mode (RPT-EXPORT-006). */
// @spec UI-DS-LABEL-061
export const EXPORT_IDENTIFIER_LABELS = Object.freeze({
  masked: 'Masked MRNs',
  full: 'Full MRNs',
});

/** Every export and report `excluded` reason: `not_available` and RPT's exclusion reasons, the drill reasons of src/domain/metrics.js included. */
// @spec UI-DS-LABEL-061
export const EXCLUDED_REASON_LABELS = Object.freeze({
  not_available: 'Not available to you',
  missing_encounter_date: 'No encounter date',
  no_score: 'No score',
  invalid_record: 'Invalid record',
  no_reason_code: 'No reason code',
  other_method: 'Other method',
  not_measured: 'Not measured',
  rubric_not_in_both: 'Rubric not in both periods',
});

/** The report definition actions, read when an intent's `entityRef.collection` is `reportDefinitions`. */
// @spec UI-DS-LABEL-062
export const REPORT_DEFINITION_ACTION_LABELS = Object.freeze({
  create: 'Create report',
  update: 'Save report draft',
  publish: 'Publish report',
  archive: 'Archive report',
  unarchive: 'Unarchive report',
  delete: 'Delete report draft',
  restore: 'Restore report draft',
});

/** DATA's jobs by name, shown on System health with the job name beneath in the ID font. */
// @spec UI-DS-LABEL-063
export const JOB_LABELS = Object.freeze({
  'sla.scan': 'SLA deadline scan',
  'sla.activations': 'SLA configuration activations',
  'notifications.reconcile-work': 'Notification work reconciliation',
  'recurrence.reconcile': 'Recurrence reconciliation',
  'store.backup': 'Data store backup',
  'idempotency.prune': 'Idempotency record cleanup',
  'iam.prune': 'Expired session and token cleanup',
  'health.check': 'Health check',
});

/**
 * The field names of an import preview, one map per import kind keyed by the
 * kind's CSV columns and by the value fields the preview returns
 * (`programCodes`, `relatedRubricCode`).
 */
// @spec UI-DS-LABEL-064
export const IMPORT_COLUMN_LABELS = Object.freeze({
  careNavigators: Object.freeze({
    name: 'Name',
    programs: 'Programs',
    programCodes: 'Programs',
    employeeId: 'Employee ID',
  }),
  flags: Object.freeze({
    code: 'Code',
    name: 'Name',
    description: 'Description',
    kind: 'Kind',
    severity: 'Severity',
    programs: 'Programs',
    programCodes: 'Programs',
    relatedRubric: 'Related rubric',
    relatedRubricCode: 'Related rubric',
  }),
  users: Object.freeze({
    name: 'Name',
    email: 'Email',
    role: 'Role',
    programs: 'Programs',
    programCodes: 'Programs',
    status: 'Status',
  }),
});

/** The calendar fields of a calendar configuration request, as governanceFieldLabel names them. */
const CALENDAR_FIELD_LABELS = Object.freeze({
  timezone: 'Time zone',
  businessStartLocal: 'Business day starts',
  businessEndLocal: 'Business day ends',
  workingDays: 'Working days',
  holidays: 'Holidays',
  holidaysCoveredThroughDate: 'Holidays listed through',
});

const MAP_NAMES = new Map([
  [GOVERNANCE_STATUS_LABELS, 'GOVERNANCE_STATUS_LABELS'],
  [GOVERNANCE_SUBJECT_LABELS, 'GOVERNANCE_SUBJECT_LABELS'],
  [GOVERNANCE_ACTION_LABELS, 'GOVERNANCE_ACTION_LABELS'],
  [WEEKDAY_LABELS, 'WEEKDAY_LABELS'],
  [BREACH_CATEGORY_KIND_LABELS, 'BREACH_CATEGORY_KIND_LABELS'],
  [CATEGORY_OPERATION_LABELS, 'CATEGORY_OPERATION_LABELS'],
  [ALERT_POLICY_FIELD_LABELS, 'ALERT_POLICY_FIELD_LABELS'],
  [CALENDAR_FIELD_LABELS, 'CALENDAR_FIELD_LABELS'],
  [RECORD_STATUS_LABELS, 'RECORD_STATUS_LABELS'],
  [USER_STATUS_LABELS, 'USER_STATUS_LABELS'],
  [OPEN_WORK_KIND_LABELS, 'OPEN_WORK_KIND_LABELS'],
  [HEALTH_STATUS_LABELS, 'HEALTH_STATUS_LABELS'],
  [JOB_OUTCOME_LABELS, 'JOB_OUTCOME_LABELS'],
  [AUDIT_ENTITY_LABELS, 'AUDIT_ENTITY_LABELS'],
  [AUDIT_ACTION_LABELS, 'AUDIT_ACTION_LABELS'],
  [REPORT_DEFINITION_STATUS_LABELS, 'REPORT_DEFINITION_STATUS_LABELS'],
  [REPORT_GROUP_BY_LABELS, 'REPORT_GROUP_BY_LABELS'],
  [REPORT_CHART_TYPE_LABELS, 'REPORT_CHART_TYPE_LABELS'],
  [REPORT_PERIOD_KIND_LABELS, 'REPORT_PERIOD_KIND_LABELS'],
  [REPORT_AUDIENCE_LABELS, 'REPORT_AUDIENCE_LABELS'],
  [EXPORT_KIND_LABELS, 'EXPORT_KIND_LABELS'],
  [EXPORT_IDENTIFIER_LABELS, 'EXPORT_IDENTIFIER_LABELS'],
  [EXCLUDED_REASON_LABELS, 'EXCLUDED_REASON_LABELS'],
  [REPORT_DEFINITION_ACTION_LABELS, 'REPORT_DEFINITION_ACTION_LABELS'],
  [JOB_LABELS, 'JOB_LABELS'],
  [MASTER_DATA_ENTITY_LABELS, 'MASTER_DATA_ENTITY_LABELS'],
  [IMPORT_ROW_OUTCOME_LABELS, 'IMPORT_ROW_OUTCOME_LABELS'],
  [SNIPPET_FIELD_KIND_LABELS, 'SNIPPET_FIELD_KIND_LABELS'],
  [STATUS_LABELS, 'STATUS_LABELS'],
  [STAGE_LABELS, 'STAGE_LABELS'],
  [CLASSIFICATION_LABELS, 'CLASSIFICATION_LABELS'],
  [OUTCOME_LABELS, 'OUTCOME_LABELS'],
  [LIVE_STATE_LABELS, 'LIVE_STATE_LABELS'],
  [LIVE_STATE_BUCKET_LABELS, 'LIVE_STATE_BUCKET_LABELS'],
  [PERIOD_PRESET_LABELS, 'PERIOD_PRESET_LABELS'],
  [FLOW_BUCKET_LABELS, 'FLOW_BUCKET_LABELS'],
  [QUEUE_AGING_BUCKET_LABELS, 'QUEUE_AGING_BUCKET_LABELS'],
  [QUEUE_AGING_AXIS_LABELS, 'QUEUE_AGING_AXIS_LABELS'],
  [METRIC_SPLIT_LABELS, 'METRIC_SPLIT_LABELS'],
  [KPI_OVERDUE_LABELS, 'KPI_OVERDUE_LABELS'],
  [ACTION_LABELS, 'ACTION_LABELS'],
  [ROLE_LABELS, 'ROLE_LABELS'],
  [FLAG_KIND_LABELS, 'FLAG_KIND_LABELS'],
  [WORK_VERB_LABELS, 'WORK_VERB_LABELS'],
  [COUNTING_BASIS_LABELS, 'COUNTING_BASIS_LABELS'],
  [VERSION_REASON_LABELS, 'VERSION_REASON_LABELS'],
  [TIMELINE_KIND_LABELS, 'TIMELINE_KIND_LABELS'],
  [NOTIFICATION_CATEGORY_LABELS, 'NOTIFICATION_CATEGORY_LABELS'],
  [CLOSURE_KIND_LABELS, 'CLOSURE_KIND_LABELS'],
  [REQUIRED_ACTION_LABELS, 'REQUIRED_ACTION_LABELS'],
  [CASE_STATUS_LABELS, 'CASE_STATUS_LABELS'],
  [CASE_STATUS_EVENT_LABELS, 'CASE_STATUS_EVENT_LABELS'],
  [CASE_STATUS_EXPLANATIONS, 'CASE_STATUS_EXPLANATIONS'],
  [ACTION_LOG_TYPE_LABELS, 'ACTION_LOG_TYPE_LABELS'],
  [TIER_CHANGE_DIRECTION_LABELS, 'TIER_CHANGE_DIRECTION_LABELS'],
  [REMOVAL_REASON_LABELS, 'REMOVAL_REASON_LABELS'],
  [MISSING_OWNER_REASON_LABELS, 'MISSING_OWNER_REASON_LABELS'],
  [NOTIFICATION_LEDGER_REASON_LABELS, 'NOTIFICATION_LEDGER_REASON_LABELS'],
  [ENTITY_TYPE_LABELS, 'ENTITY_TYPE_LABELS'],
  [EARLIER_COACHING_OUTCOME_LABELS, 'EARLIER_COACHING_OUTCOME_LABELS'],
  [SEARCH_TYPE_LABELS, 'SEARCH_TYPE_LABELS'],
  [WORK_CLOSED_REASON_LABELS, 'WORK_CLOSED_REASON_LABELS'],
  [SIGNED_OUT_REASON_LABELS, 'SIGNED_OUT_REASON_LABELS'],
  [WORK_GROUP_LABELS, 'WORK_GROUP_LABELS'],
  [STAGE_STEP_LABELS, 'STAGE_STEP_LABELS'],
  [COACHING_RESPONSE_KIND_LABELS, 'COACHING_RESPONSE_KIND_LABELS'],
  [COACHING_ENDED_KIND_LABELS, 'COACHING_ENDED_KIND_LABELS'],
  [SLA_START_BASIS_LABELS, 'SLA_START_BASIS_LABELS'],
  [SLA_CLOSURE_KIND_LABELS, 'SLA_CLOSURE_KIND_LABELS'],
  [SLA_CLOSURE_REASON_LABELS, 'SLA_CLOSURE_REASON_LABELS'],
  [BREACH_DOCUMENTATION_STATUS_LABELS, 'BREACH_DOCUMENTATION_STATUS_LABELS'],
  [REVIEW_DECISION_LABELS, 'REVIEW_DECISION_LABELS'],
  [CONTENT_FIELD_LABELS, 'CONTENT_FIELD_LABELS'],
  [CONTENT_ITEM_FIELD_LABELS, 'CONTENT_ITEM_FIELD_LABELS'],
]);

// Unknown keys already reported, per map.
const reportedUnknownKeys = new WeakMap();

function reportUnknown(map, key) {
  const target = map !== null && typeof map === 'object' ? map : reportUnknown;
  let reported = reportedUnknownKeys.get(target);
  if (!reported) {
    reported = new Set();
    reportedUnknownKeys.set(target, reported);
  }
  if (reported.has(key)) return;
  reported.add(key);
  console.error(`Datumline: no label for key "${key}" in ${MAP_NAMES.get(map) ?? 'a label map'}.`);
}

function resolveEntry(entry, { role, short, status }) {
  if (typeof entry === 'string') return entry;
  if ('long' in entry) return short && entry.short ? entry.short : entry.long;
  if ('byRole' in entry) {
    if (Object.hasOwn(entry.byRole, role)) return entry.byRole[role];
    if (status !== undefined && entry.byStatus) return Object.hasOwn(entry.byStatus, status) ? entry.byStatus[status] : entry.otherStatus;
    return entry.other;
  }
  return undefined;
}

/**
 * The single label lookup. `role` resolves role-aware entries (pass the
 * viewer's role on every action lookup); `status` (a recurrence case status)
 * resolves status-aware entries; `short: true` selects the short status form. An unknown key returns "Unknown ({key})" and is reported to
 * console.error once per map and key.
 */
// @spec UI-DS-LABEL-012, UI-DS-LABEL-013, UI-DS-LABEL-014, UI-DS-LABEL-043
export function label(map, key, { role, short = false, status } = {}) {
  const entry = map && Object.hasOwn(map, key) ? map[key] : undefined;
  const text = entry === undefined || entry === null ? undefined : resolveEntry(entry, { role, short, status });
  if (typeof text === 'string') return text;
  reportUnknown(map, key);
  return `Unknown (${key})`;
}

/**
 * The label of a changed-field path of an SLA configuration request
 * (`changedFields[].field`): "QA Lead Review, Critical" for
 * `allowancesBusinessHours.qa_lead_review.critical`. An unknown path goes
 * through label()'s unknown-key rule.
 */
// @spec UI-DS-LABEL-050
export function governanceFieldLabel(path) {
  const [head, second, third, ...rest] = String(path).split('.');
  if (rest.length === 0) {
    if (head === 'allowancesBusinessHours' && second === 'qa_lead_review' && third !== undefined) {
      return `${label(STAGE_LABELS, second)}, ${label(CLASSIFICATION_LABELS, third)}`;
    }
    if (head === 'allowancesBusinessHours' && second !== undefined && third === undefined) return label(STAGE_LABELS, second);
    if (head === 'alertPolicy' && second !== undefined && third === undefined) return label(ALERT_POLICY_FIELD_LABELS, second);
  }
  return label(CALENDAR_FIELD_LABELS, path);
}

/** The name of an import preview field: its import kind's IMPORT_COLUMN_LABELS entry ("Employee ID"). */
// @spec UI-DS-LABEL-064
export function importColumnLabel(kind, column) {
  return label(Object.hasOwn(IMPORT_COLUMN_LABELS, kind) ? IMPORT_COLUMN_LABELS[kind] : undefined, column);
}

/** The name of a role pool: the role's label followed by "pool", e.g. "QA Lead pool". */
// @spec UI-DS-LABEL-029
export function poolLabel(role) {
  return `${label(ROLE_LABELS, role)} pool`;
}

/** The AI scorer kinds, keyed by SCORER_KINDS (AI scoring design, Scorer Interface): neutral words, never a vendor name. */
// @spec AI-UI-003
export const SCORER_LABELS = Object.freeze({
  built_in: 'Built-in scorer',
  hosted: 'Hosted scorer',
});
