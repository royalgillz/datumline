// The audit action codes and entity types every component writes, defined
// once in the shared domain module so the server and the client key on the
// same values (data-platform design: Audit Event Store, Audit action codes;
// each owning component's audit code table; design-system Labels,
// `AUDIT_ACTION_LABELS` and `AUDIT_ENTITY_LABELS` key on these lists).
//
// A code is `<entity>.<verb_past>` in lower_snake_case; the entity is the
// audit event's `entityType`. Codes built at run time (EVAL's lifecycle
// events, SLA's governance verbs) are listed here by their final value.
// Test data only: this module holds no record and no PHI.
// @spec DATA-AUDIT-019

/** Every audit event `entityType` the components write. */
export const AUDIT_ENTITY_TYPES = Object.freeze([
  'user',
  'evaluation',
  'program',
  'program_calendar',
  'program_sla_config',
  'rubric',
  'flag',
  'care_navigator',
  'snippet',
  'settings',
  'breach_category',
  'breach_category_change_set',
  'sla_configuration_request',
  'recurrence_case',
  'recurrence_policy',
  'report_definition',
  'export',
  'job',
  'demo_clock',
  'store',
]);

const GOVERNANCE_VERBS = ['submitted', 'approved', 'rejected', 'canceled', 'withdrawn', 'activated', 'activation_failed'];
const MASTER_DATA_VERBS = ['created', 'updated', 'activated', 'deactivated', 'deleted', 'restored'];

/** Every audit action code, grouped by entity in AUDIT_ENTITY_TYPES order. */
export const AUDIT_ACTION_CODES = Object.freeze([
  // IAM (identity-access design, Error Codes and Audit Action Codes)
  'user.created',
  'user.updated',
  'user.deactivated',
  'user.reactivated',
  'user.setup_link_issued',
  'user.password_set',
  'user.password_changed',
  'user.password_change_failed',
  'user.sessions_revoked',
  'user.identity_linked',
  'user.identity_unlinked',
  'user.signed_in',
  'user.signed_out',
  'user.sign_in_failed',
  'user.session_expired',
  // EVAL (evaluation-workflow design) and SLA's events on an evaluation
  'evaluation.created',
  'evaluation.draft_saved',
  'evaluation.submitted',
  'evaluation.resubmitted',
  'evaluation.returned_for_rework',
  'evaluation.closed_not_escalated',
  'evaluation.assigned_to_operations',
  'evaluation.coaching_draft_saved',
  'evaluation.coaching_submitted',
  'evaluation.coaching_returned',
  'evaluation.coaching_accepted',
  'evaluation.deleted',
  'evaluation.restored',
  'evaluation.reopened',
  'evaluation.encounter_corrected',
  'evaluation.care_navigator_corrected',
  'evaluation.mrn_viewed',
  'evaluation.sla_breached',
  'evaluation.sla_owner_reassigned',
  // MDATA (master-data design)
  'program.created',
  'program.updated',
  'program.activated',
  'program.deactivated',
  'program.encounter_type_added',
  'program.encounter_type_updated',
  'program.encounter_type_removed',
  'program.return_reason_added',
  'program.return_reason_updated',
  'program.return_reason_removed',
  'program_calendar.revised',
  'program_sla_config.revised',
  ...MASTER_DATA_VERBS.map((verb) => `rubric.${verb}`),
  ...MASTER_DATA_VERBS.map((verb) => `flag.${verb}`),
  ...MASTER_DATA_VERBS.map((verb) => `care_navigator.${verb}`),
  ...MASTER_DATA_VERBS.map((verb) => `snippet.${verb}`),
  'settings.organization_updated',
  'settings.evaluation_updated',
  // SLA (sla design: governance and breach categories)
  'breach_category.created',
  'breach_category.updated',
  'breach_category_change_set.created',
  'breach_category_change_set.updated',
  'breach_category_change_set.discarded',
  ...GOVERNANCE_VERBS.map((verb) => `breach_category_change_set.${verb}`),
  ...GOVERNANCE_VERBS.map((verb) => `sla_configuration_request.${verb}`),
  // RECUR (recurrence design)
  'recurrence_case.opened',
  'recurrence_case.routed',
  'recurrence_case.action_logged',
  'recurrence_case.completion_evidence_logged',
  'recurrence_case.resolved',
  'recurrence_case.reopened',
  'recurrence_case.requalified',
  'recurrence_case.occurrences_changed',
  'recurrence_case.count_reduced',
  'recurrence_case.adjusted_below_threshold',
  'recurrence_case.policy_recomputed',
  'recurrence_case.required_action_raised',
  'recurrence_case.required_action_lowered',
  'recurrence_policy.created',
  'recurrence_policy.revised',
  // RPT (reporting design)
  'report_definition.created',
  'report_definition.updated',
  'report_definition.published',
  'report_definition.archived',
  'report_definition.unarchived',
  'report_definition.deleted',
  'report_definition.restored',
  'export.generated',
  // DATA (data-platform design: jobs, seed, restore, migrate)
  'job.run_requested',
  'demo_clock.advanced',
  'store.seeded',
  'store.restored',
  'store.migrated',
]);
