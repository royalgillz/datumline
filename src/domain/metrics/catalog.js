// The metric catalog of the reporting module (reporting design: Metric
// Catalog). Each entry is plain data: `numerator`, `denominator` and
// `aggregate` name the formula the family evaluator implements, so the
// catalog lock fingerprints a definition and never code. A rate carries
// `denominator`; every other unit carries `aggregate`.
//
// `roles` lists the roles that may request a work count without
// `reports.read` (the Roles column of the work-count table); every other
// metric needs `reports.read` and lists none. An entry may also define
// `allow(actor, params)`, the one piece of code an entry holds: the
// reporting service asks it before `roles` and the `reports.read` fallback,
// and a false answer refuses the request (RPT-CAT-007). It is no part of the
// definition the catalog lock fingerprints.

/** Raised with any change of a metric's population, basis or formula. */
// @spec RPT-CAT-002
export const CATALOG_VERSION = 4;

const ALL_ROLES = Object.freeze(['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator']);

const MIN_N = Object.freeze({ count: 0, rate: 5, score: 3, rating: 3, hours: 3, minutes: 3, coefficient: 20 });

/** Period basis by population, where the population has one (null: as of asOfIso or all time). */
const BASIS = Object.freeze({
  live_evaluations: null,
  submitted_evaluations: 'encounter_date',
  counted_evaluations: 'encounter_date',
  review_decisions: 'decision_date',
  review_cycles: 'decision_date',
  coaching_closures: 'closure_date',
  coaching_returns: 'return_date',
  sla_attempts: 'attempt_date',
  recurrence_cases: null,
  workflow_transitions: 'transition_date',
  measured_attempts: 'attempt_date',
});

function entry(label, unit, population, { numerator, denominator, aggregate, params = [], periodBasis, timeDependent = false, roles = [], drill, allow, definitionVersion = 1 }) {
  const e = {
    label,
    unit,
    population,
    periodBasis: periodBasis === undefined ? BASIS[population] : periodBasis,
    numerator,
    ...(unit === 'rate' ? { denominator } : { aggregate: aggregate ?? 'count' }),
    params: Object.freeze([...params]),
    minN: MIN_N[unit],
    timeDependent,
    definitionVersion,
    roles: Object.freeze([...roles]),
    drill: Object.freeze({ parts: unit === 'rate' ? ['numerator', 'denominator'] : ['population'], ...drill }),
    ...(allow ? { allow } : {}),
  };
  return Object.freeze(e);
}

const work = (label, numerator, roles, opts = {}) =>
  entry(label, 'count', 'live_evaluations', { numerator, periodBasis: null, roles, drill: { rowType: 'evaluation' }, ...opts });

const LIVE_SPLIT = Object.freeze({ rowType: 'evaluation', groups: 'live_state' });

/** The front-line roles: they never see an aggregate of other people's active time. */
const FRONT_LINE = Object.freeze(['qas', 'ops_personnel']);

/**
 * Who may request `effort.active_minutes` (RPT-EFFORT-006): never QAS or
 * Operational Personnel, and the Operational Lead only for `ops_coaching`;
 * every other request then passes the `reports.read` rule.
 */
// @spec RPT-CAT-007, RPT-EFFORT-006
function allowActiveMinutes(actor, params) {
  if (FRONT_LINE.includes(actor?.role)) return false;
  return actor?.role !== 'ops_lead' || params?.stageType === 'ops_coaching';
}

/**
 * `effort.my_active_minutes` is refused to every request that asks `allow`
 * (RPT-EFFORT-007): only the Insights `me` bundle and its `page` `me` drill
 * serve it, and neither asks.
 */
// @spec RPT-CAT-007, RPT-EFFORT-007
const refuseOutsideMyPerformance = () => false;

const MEASURED_DRILL = Object.freeze({ rowType: 'measured_attempt', markers: ['seeded'] });

/** Every metric, keyed by base catalog key. */
// @spec RPT-CAT-001, RPT-CAT-005, RPT-POP-003, RPT-INSTANT-004, RPT-PERIOD-001, RPT-PERIOD-009, RPT-PERIOD-046, RPT-WORK-002, RPT-WORK-032
export const METRICS = Object.freeze({
  // Work counts (as of the evaluation instant)
  'queue.my_drafts': work('My drafts', { status: 'draft', assignedQasUserId: 'actor' }, ['qas']),
  'queue.my_returned': work('Returned to me for rework', { status: 'returned', assignedQasUserId: 'actor' }, ['qas']),
  'queue.awaiting_review': work('Awaiting QA Lead Review', { status: 'submitted' }, ['qa_lead', 'administrator'], { timeDependent: true, drill: LIVE_SPLIT }),
  'queue.awaiting_verification': work('Awaiting QA Lead Verification', { status: 'coaching_delivered' }, ['qa_lead', 'administrator'], { timeDependent: true, drill: LIVE_SPLIT }),
  'queue.my_coaching': work('My coaching', { status: 'assigned_ops', assignedOpsUserId: 'actor' }, ['ops_personnel'], { drill: { rowType: 'evaluation', groups: ['new', 'returned_to_me'] } }),
  // Version 2: assigned_ops only; coaching delivered waits on the QA Lead (RPT-WORK-009).
  'queue.open_operations': work('Open with Operations', { status: ['assigned_ops'] }, ['ops_lead', 'administrator'], { definitionVersion: 2 }),
  'queue.due_soon': work('Due soon', { openAttemptLiveState: ['due_soon'], stages: 'role_rule' }, ALL_ROLES, { timeDependent: true }),
  'queue.overdue': work('Overdue', { openAttemptLiveState: ['overdue', 'overdue_follow_up'], stages: 'role_rule' }, ALL_ROLES, { timeDependent: true }),
  'queue.critical_open': work('Critical open', { statusNot: ['draft', 'closed'], effectiveSeverity: 'critical', record: 'current' }, ['qa_lead', 'program_director', 'administrator']),
  'queue.recurrence_active': entry('Active recurrence cases', 'count', 'recurrence_cases', {
    numerator: { isActiveCase: true },
    periodBasis: null,
    roles: ['qa_lead', 'administrator'],
    drill: { rowType: 'case', groups: 'requiredActionKey' },
  }),
  'queue.recurrence_routed': entry('Routed recurrence cases', 'count', 'recurrence_cases', { numerator: { status: 'routed' }, periodBasis: null, roles: ['ops_lead', 'program_director', 'administrator'], drill: { rowType: 'case' } }),

  // Quality (counted evaluations, encounter date)
  'evaluations.submitted': entry('Submitted evaluations', 'count', 'submitted_evaluations', { numerator: 'submitted', drill: { rowType: 'evaluation' } }),
  'submission.time_to_submit': entry('Call to first submission', 'hours', 'submitted_evaluations', {
    numerator: 'timeToSubmitBusinessHours',
    aggregate: { statistic: 'param' },
    params: ['statistic'],
    drill: { rowType: 'evaluation' },
  }),
  'quality.awaiting_validation': entry('Awaiting validation', 'count', 'submitted_evaluations', {
    numerator: { countedVersion: null },
    drill: { rowType: 'evaluation', groups: ['awaiting_first_validation', 'awaiting_revalidation'] },
  }),
  'quality.evaluations': entry('Validated evaluations', 'count', 'counted_evaluations', { numerator: 'counted', drill: { rowType: 'evaluation' } }),
  'quality.avg_score': entry('Average score', 'score', 'counted_evaluations', { numerator: 'score', aggregate: 'mean', drill: { rowType: 'evaluation' } }),
  'quality.classification_mix': entry('Classification mix', 'rate', 'counted_evaluations', {
    numerator: { scoreClassification: 'param' },
    denominator: 'counted',
    params: ['classification'],
    drill: { rowType: 'evaluation' },
  }),
  'quality.meets_rate': entry('Meets Standard', 'rate', 'counted_evaluations', { numerator: { scoreClassification: 'meets_standard' }, denominator: 'counted', drill: { rowType: 'evaluation' } }),
  'quality.red_flag_rate': entry('Evaluations with a Red Flag', 'rate', 'counted_evaluations', { numerator: { flagKind: 'red_flag', atLeast: 1 }, denominator: 'counted', drill: { rowType: 'evaluation' } }),
  'quality.red_flag_occurrences': entry('Red Flag occurrences', 'count', 'counted_evaluations', { numerator: { occurrences: 'red_flag' }, drill: { rowType: 'occurrence' } }),
  'quality.critical_failure_rate': entry('Evaluations with a Critical Failure', 'rate', 'counted_evaluations', {
    numerator: { flagKind: 'critical_failure', atLeast: 1 },
    denominator: 'counted',
    drill: { rowType: 'evaluation' },
  }),
  'quality.critical_failure_occurrences': entry('Critical Failure occurrences', 'count', 'counted_evaluations', { numerator: { occurrences: 'critical_failure' }, drill: { rowType: 'occurrence' } }),
  'quality.flags_by_code': entry('Flag occurrences', 'count', 'counted_evaluations', { numerator: { occurrences: 'flagCode' }, params: ['flagCode'], drill: { rowType: 'occurrence' } }),
  'rubric.avg_rating': entry('Average rating', 'rating', 'counted_evaluations', { numerator: { rating: 'numeric' }, aggregate: 'mean', params: ['rubricCode'], drill: { rowType: 'rubric_result' } }),
  'rubric.rated_count': entry('Rated entries', 'count', 'counted_evaluations', { numerator: { rating: 'numeric' }, params: ['rubricCode'], drill: { rowType: 'rubric_result' } }),
  'rubric.na_count': entry('Entries rated N/A', 'count', 'counted_evaluations', { numerator: { rating: 'na' }, params: ['rubricCode'], drill: { rowType: 'rubric_result' } }),
  'rubric.care_navigator_avg_rating': entry('Average rating for one Care Navigator', 'rating', 'counted_evaluations', {
    numerator: { rating: 'numeric', careNavigatorId: 'param' },
    aggregate: 'mean',
    params: ['careNavigatorId', 'rubricCode'],
    drill: { rowType: 'rubric_result' },
  }),
  'coaching.score_change_after': entry('Score change after coaching', 'score', 'counted_evaluations', {
    numerator: { meanScore: 'after_30_days' },
    aggregate: { difference: ['after_30_days', 'before_30_days'], minEachSide: 3 },
    params: ['careNavigatorId'],
    periodBasis: 'closure_date',
    drill: { rowType: 'evaluation', groups: ['before', 'after'] },
  }),
  'groundtruth.evaluations': entry('Validated evaluations, all time', 'count', 'counted_evaluations', { numerator: 'counted', periodBasis: null, drill: { rowType: 'evaluation' } }),
  'groundtruth.evidence_coverage': entry('Low ratings with evidence timestamps', 'rate', 'counted_evaluations', {
    numerator: { rating: [1, 2], evidenceTimestamp: 'present' },
    denominator: { rating: [1, 2] },
    periodBasis: null,
    drill: { rowType: 'rubric_result' },
  }),
  'groundtruth.rated_share': entry('Results rated 1 to 5', 'rate', 'counted_evaluations', { numerator: { rating: 'numeric' }, denominator: { rating: ['numeric', 'na'] }, periodBasis: null, drill: { rowType: 'rubric_result' } }),
  'groundtruth.critical_failure_examples': entry('Critical Failure examples, all time', 'count', 'counted_evaluations', { numerator: { occurrences: 'critical_failure' }, periodBasis: null, drill: { rowType: 'occurrence' } }),

  // Review and coaching (events)
  'review.decisions': entry('Review decisions', 'count', 'review_decisions', { numerator: 'decisions', drill: { rowType: 'decision' } }),
  'review.escalation_rate': entry('Escalated to Operations', 'rate', 'review_decisions', {
    numerator: { decision: 'assigned_to_operations' },
    denominator: { decision: ['assigned_to_operations', 'not_escalated'], label: 'dispositions' },
    drill: { rowType: 'decision' },
  }),
  'review.return_rate': entry('Returned for rework', 'rate', 'review_decisions', { numerator: { decision: 'returned_for_rework' }, denominator: 'decisions', drill: { rowType: 'decision' } }),
  // @spec RPT-REVIEW-017, RPT-REVIEW-018, RPT-REVIEW-019
  'review.return_reasons': entry('Return reasons', 'count', 'review_decisions', {
    numerator: { decision: 'returned_for_rework', returnReasonCode: 'param', perDecision: 'once' },
    params: ['reasonCode'],
    drill: { rowType: 'decision', groups: 'target' },
  }),
  // @spec RPT-AGREE-004, RPT-AGREE-005, RPT-AGREE-006, RPT-POP-021
  'review.ratings_changed': entry('Ratings changed in review', 'rate', 'review_cycles', {
    numerator: { ratingPair: 'differs', na: 'own_value' },
    denominator: { ratingPair: 'any' },
    params: ['rubricCode'],
    drill: { rowType: 'rating_pair' },
  }),
  'review.rating_within_one': entry('Ratings within one point', 'rate', 'review_cycles', {
    numerator: { ratingPair: 'numeric', difference: { atMost: 1 } },
    denominator: { ratingPair: 'numeric' },
    params: ['rubricCode'],
    drill: { rowType: 'rating_pair' },
  }),
  'review.rating_kappa': entry('Rating agreement (weighted kappa)', 'coefficient', 'review_cycles', {
    numerator: { ratingPair: 'numeric' },
    aggregate: { weightedKappa: 'quadratic', categories: [1, 2, 3, 4, 5], minPairs: 20 },
    params: ['rubricCode'],
    drill: { rowType: 'rating_pair' },
  }),
  'coaching.first_pass_acceptance': entry('Coaching accepted first time', 'rate', 'coaching_closures', {
    numerator: { returnsSinceLatestAssignment: 0 },
    denominator: { kind: 'coaching_accepted' },
    drill: { rowType: 'closure' },
  }),
  'coaching.returns': entry('Coaching returns', 'count', 'coaching_returns', { numerator: { endedKind: 'returned_to_operations' }, drill: { rowType: 'coaching_return' } }),

  // SLA (attempts)
  'sla.attempts': entry('SLA attempts', 'count', 'sla_attempts', { numerator: 'attempts', drill: { rowType: 'attempt' } }),
  'sla.repeated_attempts': entry('Repeated attempts', 'count', 'sla_attempts', { numerator: { attemptNumber: { above: 1 } }, drill: { rowType: 'attempt' } }),
  'sla.distinct_evaluations': entry('Evaluations with attempts', 'count', 'sla_attempts', { numerator: 'distinct_evaluation_ids', drill: { rowType: 'evaluation' } }),
  'sla.outcome': entry('Attempts by outcome', 'count', 'sla_attempts', {
    numerator: { slaAttemptOutcome: 'param' },
    params: ['outcome'],
    timeDependent: true,
    drill: { rowType: 'attempt', groups: { noncompliant: ['closed', 'open'] } },
  }),
  'sla.finalized_compliance': entry('Finalized compliance', 'rate', 'sla_attempts', {
    numerator: { closed: true, outcome: 'compliant' },
    denominator: { closed: true, outcome: ['compliant', 'noncompliant'], countedForCompliance: true },
    drill: { rowType: 'attempt' },
  }),
  'sla.compliance_incl_open': entry('Compliance including open breaches', 'rate', 'sla_attempts', {
    numerator: { closed: true, outcome: 'compliant' },
    denominator: { outcome: ['compliant', 'noncompliant'], countedForCompliance: true, openNoncompliant: true },
    timeDependent: true,
    drill: { rowType: 'attempt' },
  }),
  'sla.stage_compliance': entry('Stage compliance', 'rate', 'sla_attempts', {
    numerator: { closed: true, outcome: 'compliant', stageType: 'param' },
    denominator: { rate: 'param', stageType: 'param', countedForCompliance: true },
    params: ['stageType', 'rate'],
    timeDependent: true,
    drill: { rowType: 'attempt' },
  }),
  'sla.breaches_by_category': entry('Breaches by category', 'count', 'sla_attempts', {
    numerator: { closed: true, outcome: 'noncompliant', breachCategoryId: 'param', breach: 'effective' },
    params: ['breachCategoryId'],
    drill: { rowType: 'attempt' },
  }),
  'sla.median_duration': entry('Median stage duration', 'hours', 'sla_attempts', {
    numerator: 'attemptElapsedBusinessHours',
    aggregate: { median: 'closed', stageType: 'param' },
    params: ['stageType'],
    drill: { rowType: 'attempt' },
  }),
  'sla.queue_aging': entry('Queue aging', 'count', 'sla_attempts', {
    numerator: { open: true, remainingBusinessHours: 'bucketed' },
    periodBasis: null,
    timeDependent: true,
    drill: { rowType: 'attempt', groups: 'queue_aging' },
  }),

  // Recurrence (cases)
  'recur.active_by_tier': entry('Active cases by tier', 'count', 'recurrence_cases', {
    numerator: { isActiveCase: true, requiredActionKey: 'param' },
    params: ['tierKey'],
    periodBasis: null,
    drill: { rowType: 'case', markers: ['critical_override'] },
  }),
  'recur.opened': entry('Cases opened', 'count', 'recurrence_cases', { numerator: { openings: 'in_period' }, periodBasis: 'case_opening_date', drill: { rowType: 'case' } }),
  'recur.resolved': entry('Cases resolved', 'count', 'recurrence_cases', { numerator: { resolutions: 'in_period' }, periodBasis: 'case_resolution_date', drill: { rowType: 'case' } }),
  'recur.median_days_to_resolve': entry('Median days to resolve', 'score', 'recurrence_cases', {
    numerator: 'calendar_days_open_to_resolution',
    aggregate: 'median',
    periodBasis: 'case_resolution_date',
    drill: { rowType: 'case' },
  }),

  // Operations team (per Operational Personnel user ID)
  'ops.open_coaching': entry('Open coaching', 'count', 'live_evaluations', { numerator: { status: 'assigned_ops', assignedOpsUserId: 'param' }, params: ['opsUserId'], drill: { rowType: 'evaluation' } }),
  'ops.overdue': entry('Overdue coaching', 'count', 'live_evaluations', {
    numerator: { status: 'assigned_ops', assignedOpsUserId: 'param', openAttemptLiveState: ['overdue', 'overdue_follow_up'] },
    params: ['opsUserId'],
    timeDependent: true,
    drill: { rowType: 'evaluation' },
  }),
  'ops.awaiting_verification': entry('Awaiting verification', 'count', 'live_evaluations', {
    numerator: { status: 'coaching_delivered', coachingSubmittedBy: 'param' },
    params: ['opsUserId'],
    drill: { rowType: 'evaluation' },
  }),
  'ops.first_pass_acceptance': entry('Coaching accepted first time', 'rate', 'coaching_closures', {
    numerator: { returnsSinceLatestAssignment: 0, acceptedCoachingSubmittedBy: 'param' },
    denominator: { kind: 'coaching_accepted', acceptedCoachingSubmittedBy: 'param' },
    params: ['opsUserId'],
    drill: { rowType: 'closure' },
  }),
  'ops.returns': entry('Coaching returns', 'count', 'coaching_returns', { numerator: { endedKind: 'returned_to_operations', submittedBy: 'param' }, params: ['opsUserId'], drill: { rowType: 'coaching_return' } }),
  'ops.coaching_compliance': entry('Coaching SLA compliance', 'rate', 'sla_attempts', {
    numerator: { stageType: 'ops_coaching', closed: true, outcome: 'compliant', ownerAtCompletion: 'param' },
    denominator: { stageType: 'ops_coaching', rate: 'param', ownerAtCompletion: 'param', countedForCompliance: true },
    params: ['opsUserId', 'rate'],
    timeDependent: true,
    drill: { rowType: 'attempt' },
  }),

  // Active time (Time to audit)
  // @spec RPT-EFFORT-001, RPT-EFFORT-004, RPT-EFFORT-009, RPT-POP-022, RPT-PERIOD-045
  'effort.active_minutes': entry('Time to audit', 'minutes', 'measured_attempts', {
    numerator: { activeSeconds: 'chain_sum', methodKey: 'current', stageType: 'param' },
    aggregate: 'median',
    params: ['stageType'],
    drill: MEASURED_DRILL,
    allow: allowActiveMinutes,
  }),
  'effort.my_active_minutes': entry('My time to audit', 'minutes', 'measured_attempts', {
    numerator: { activeSeconds: 'chain_sum', methodKey: 'current', stageType: 'param', userId: 'actor' },
    aggregate: 'median',
    params: ['stageType'],
    roles: FRONT_LINE,
    drill: MEASURED_DRILL,
    allow: refuseOutsideMyPerformance,
  }),

  // Workflow status and transitions
  'flow.status_now': entry('Evaluations by status now', 'count', 'live_evaluations', {
    numerator: { status: 'param' },
    params: ['status'],
    timeDependent: true,
    drill: { rowType: 'evaluation', groups: 'live_state_or_not_timed' },
  }),
  'flow.transitions': entry('Workflow transitions', 'count', 'workflow_transitions', { numerator: { from: 'param', to: 'param' }, params: ['from', 'to'], drill: { rowType: 'transition' } }),
});
