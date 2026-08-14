// NOTIF's pure rule module in the shared domain module
// (src/domain/notificationRules.js, sub-slice 2g): the type catalog and its
// categories, the priorities, the context keys of each type, the closed set
// of params keys, the recipient rules of each type in precedence order, the
// deduplication keys, the system occurrence reference and the link builder.
//
// Expected values come from docs/intent/notifications/notifications-design.md:
//   - Notification request (the context key table);
//   - Data Model, Notification (`category` and `priority` keys, the closed
//     `params` key set, "Each type declares which keys it uses");
//   - Notification Type Catalog and Deduplication Keys (the two key forms,
//     the system `occurrenceRef` `${jobName}:${utcDate}`);
//   - Notification Matrix (every row, rules "listed in precedence order",
//     the Focus column, the SLA stage table, governance and recurrence rows);
//   - Deep Links (`link` is `{ entityType, entityId, focus }`, an entity
//     reference and never a URL; focus "none" for recurrence cases, SLA
//     configuration requests and breach-category change sets; the job name
//     for `system`);
// and the data-platform design, Module Map (slice 2), shared domain module
// files (`notificationRules.js`: "type catalog, context schemas, recipient
// rules, deduplication and work keys", owner NOTIF) and the purity rules
// (only files under `schemas/` import `zod`, so this module holds the context
// keys as plain key lists and `schemas/notification.js` builds the schemas).
//
// No design names the exports; these tests fix them as:
//   - `NOTIFICATION_TYPES`: frozen array of every catalog type key;
//   - `NOTIFICATION_CATEGORIES`: `workflow`, `sla`, `recurrence`,
//     `governance`, `system`;
//   - `NOTIFICATION_PRIORITIES`: `action`, `escalation`, `info`;
//   - `PARAM_KEYS`: the closed set of 20 params keys;
//   - `isNotificationType(type) -> boolean`;
//   - `categoryOf(type) -> category key`, null for an unknown type;
//   - `contextKeysOf(type) -> string[]`, the keys the type's context declares;
//   - `paramKeysOf(type) -> string[]`, the params keys the type declares;
//   - `recipientRules(type, situation) -> [{ rule, priority, ... }]` in
//     precedence order, where `situation` is `{ stageType }` for the SLA types
//     and `{ destination }` for `evaluation_reopened` (the matrix varies by
//     stage and by reopen destination). Conditional rules ("when routed in an
//     earlier episode", "when set", the severity condition) are listed; the
//     server evaluates their conditions. Rule keys: `assigned_qas`,
//     `authoring_qas`, `returning_qa_lead`, `review_owner`, `ops_assignee`,
//     `stage_owner`, `new_owner`, `previous_owner`, `program_qa_leads`,
//     `program_ops_leads`, `program_directors`, `admins`, `requester`. Only
//     `rule` and `priority` are asserted, so an entry may carry more fields;
//   - `deliveredDeduplicationKey({ type, entityId, occurrenceRef, recipientUserId })`;
//   - `suppressedDeduplicationKey({ type, entityId, occurrenceRef, outcome })`;
//   - `systemOccurrenceRef(jobName, commitIso)`;
//   - `linkFor(type, entity) -> { entityType, entityId, focus }`.
//
// The full params key list of each type and priority is checked exactly
// against the Data Model table "Each type declares these `params` keys", and
// the required flag against the matrix Req column. Not asserted, because no
// design pins it yet: whether `system_outbox_dead` (deferred, NOTIF-SYS-006)
// is already in the catalog.
//
// Test data only: every ID below is synthetic.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import {
  LEDGER_REASONS,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_PRIORITIES,
  NOTIFICATION_TYPES,
  PARAM_KEYS,
  attemptWorkKey,
  categoryOf,
  collectionForEntityType,
  contextKeysOf,
  deliveredDeduplicationKey,
  groupKeyFor,
  isNotificationType,
  isRequiredType,
  isSeverityGated,
  jobWorkKey,
  linkFor,
  missingOwnerOccurrenceRef,
  missingOwnerWorkKey,
  paramKeysFor,
  paramKeysOf,
  parseMissingOwnerOccurrenceRef,
  parseWorkKey,
  pendingApprovalWorkKey,
  recipientRules,
  recurrenceWorkKey,
  suppressedDeduplicationKey,
  systemOccurrenceRef,
} from '../../src/domain/notificationRules.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const QAS_USER = `USR-${testUlid(11)}`;
const ATTEMPT = `ATT-${testUlid(21)}`;
const OWNERSHIP_ENTRY = `OWN-${testUlid(22)}`;
const RETURN_ENTRY = `HIS-${testUlid(31)}`;
const SECOND_RETURN_ENTRY = `HIS-${testUlid(32)}`;
const SCR_ID = `SCR-${testUlid(41)}`;
const BCS_ID = `BCS-${testUlid(42)}`;
const CASE_ID = `RC-${testUlid(43)}`;

const WORKFLOW_TYPES = [
  'evaluation_submitted',
  'evaluation_resubmitted',
  'evaluation_returned_for_rework',
  'evaluation_closed_not_escalated',
  'evaluation_assigned_to_operations',
  'coaching_submitted',
  'coaching_returned',
  'coaching_accepted',
  'evaluation_reopened',
  'evaluation_encounter_corrected',
  'evaluation_care_navigator_corrected',
  'evaluation_draft_deleted',
  'evaluation_restored',
];

const SLA_TYPES = ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up', 'sla_missing_owner', 'sla_owner_reassigned'];

const GOVERNANCE_STATUSES = [
  'pending_approval',
  'scheduled',
  'activated',
  'rejected',
  'withdrawn',
  'canceled',
  'activation_failed',
];

const GOVERNANCE_TYPES = [
  ...GOVERNANCE_STATUSES.map((status) => `sla_configuration_request_${status}`),
  ...GOVERNANCE_STATUSES.map((status) => `breach_category_change_set_${status}`),
];

const RECURRENCE_TYPES = [
  'recurrence_case_opened',
  'recurrence_case_reopened',
  'recurrence_case_requalified',
  'recurrence_tier_escalated',
  'recurrence_tier_lowered',
  'recurrence_count_reduced',
  'recurrence_case_adjusted',
  'recurrence_action_logged',
  'recurrence_evidence_logged',
  'recurrence_case_routed',
  'recurrence_case_resolved',
];

const NON_SYSTEM_TYPES = [...WORKFLOW_TYPES, ...SLA_TYPES, ...GOVERNANCE_TYPES, ...RECURRENCE_TYPES];

const EXPECTED_CATEGORY = Object.freeze({
  ...Object.fromEntries(WORKFLOW_TYPES.map((type) => [type, 'workflow'])),
  ...Object.fromEntries(SLA_TYPES.map((type) => [type, 'sla'])),
  ...Object.fromEntries(GOVERNANCE_TYPES.map((type) => [type, 'governance'])),
  ...Object.fromEntries(RECURRENCE_TYPES.map((type) => [type, 'recurrence'])),
  system_job_failing: 'system',
});

const EXPECTED_PARAM_KEYS = [
  'evaluationId',
  'stageType',
  'severity',
  'classification',
  'destination',
  'careNavigatorId',
  'careNavigatorNameSnapshot',
  'flagCode',
  'requiredActionKey',
  'count',
  'dueAtIso',
  'timezone',
  'ownerUserId',
  'ownerRole',
  'ownerNameSnapshot',
  'liveState',
  'requestKind',
  'status',
  'subject',
  'jobName',
];

/** `[rule, priority]` pairs of a type's recipient rules, in the order returned. */
function rulePairs(type, situation) {
  return recipientRules(type, situation).map((entry) => [entry.rule, entry.priority]);
}

describe('type catalog and categories', () => {
  // @spec NOTIF-MODEL-004
  it('lists every evaluation, coaching, SLA, governance and recurrence type of the matrix, plus system_job_failing', () => {
    const catalog = [...NOTIFICATION_TYPES];
    const nonSystem = catalog.filter((type) => !type.startsWith('system_')).sort();
    expect(nonSystem).toEqual([...NON_SYSTEM_TYPES].sort());
    expect(nonSystem).toHaveLength(43);
    const system = catalog.filter((type) => type.startsWith('system_'));
    expect(system).toContain('system_job_failing');
    for (const type of system) expect(['system_job_failing', 'system_outbox_dead']).toContain(type);
    expect(new Set(catalog).size).toBe(catalog.length);
    expect(Object.isFrozen(NOTIFICATION_TYPES)).toBe(true);
  });

  // @spec NOTIF-MODEL-004, NOTIF-VAL-001
  it('recognizes catalog keys and rejects anything else, display labels included', () => {
    expect(isNotificationType('evaluation_returned_for_rework')).toBe(true);
    expect(isNotificationType('sla_overdue_follow_up')).toBe(true);
    expect(isNotificationType('breach_category_change_set_activation_failed')).toBe(true);
    expect(isNotificationType('system_job_failing')).toBe(true);
    expect(isNotificationType('evaluation_approved')).toBe(false);
    expect(isNotificationType('sla_configuration_request_draft')).toBe(false);
    expect(isNotificationType('calibration_assigned')).toBe(false);
    expect(isNotificationType('Evaluation returned for rework')).toBe(false);
    expect(isNotificationType('')).toBe(false);
    expect(isNotificationType(undefined)).toBe(false);
  });

  // @spec NOTIF-MODEL-005
  it('has exactly the five categories workflow, sla, recurrence, governance and system', () => {
    expect([...NOTIFICATION_CATEGORIES].sort()).toEqual(['governance', 'recurrence', 'sla', 'system', 'workflow']);
    expect(Object.isFrozen(NOTIFICATION_CATEGORIES)).toBe(true);
  });

  // @spec NOTIF-MODEL-028, NOTIF-MODEL-005
  it.each(Object.entries(EXPECTED_CATEGORY))('puts %s in category %s', (type, category) => {
    expect(categoryOf(type)).toBe(category);
  });

  // @spec NOTIF-MODEL-028
  it('maps every catalog type to the category of its family and an unknown type to null', () => {
    for (const type of NOTIFICATION_TYPES) {
      const expected = type.startsWith('system_') ? 'system' : EXPECTED_CATEGORY[type];
      expect(categoryOf(type)).toBe(expected);
    }
    expect(categoryOf('evaluation_approved')).toBeNull();
  });

  // @spec NOTIF-MODEL-006
  it('has exactly the three priorities action, escalation and info', () => {
    expect([...NOTIFICATION_PRIORITIES].sort()).toEqual(['action', 'escalation', 'info']);
    expect(Object.isFrozen(NOTIFICATION_PRIORITIES)).toBe(true);
  });
});

describe('context keys', () => {
  // @spec NOTIF-VAL-010
  it('declares destination for evaluation_reopened only among the workflow types', () => {
    expect([...contextKeysOf('evaluation_reopened')]).toEqual(['destination']);
    for (const type of WORKFLOW_TYPES.filter((t) => t !== 'evaluation_reopened')) {
      expect([...contextKeysOf(type)]).toEqual([]);
    }
  });

  // @spec NOTIF-VAL-010
  it('declares attemptId for the three threshold types and attemptId with ownershipEntryId for missing owner and reassignment', () => {
    for (const type of ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up']) {
      expect([...contextKeysOf(type)]).toEqual(['attemptId']);
    }
    for (const type of ['sla_missing_owner', 'sla_owner_reassigned']) {
      expect([...contextKeysOf(type)].sort()).toEqual(['attemptId', 'ownershipEntryId']);
    }
  });

  // @spec NOTIF-VAL-010
  it('declares no context keys for governance, recurrence and system types', () => {
    for (const type of [...GOVERNANCE_TYPES, ...RECURRENCE_TYPES, 'system_job_failing']) {
      expect([...contextKeysOf(type)]).toEqual([]);
    }
  });
});

describe('params keys', () => {
  // @spec NOTIF-MODEL-018
  it('is the closed set of 20 keys and holds no key that could carry free text', () => {
    expect([...PARAM_KEYS].sort()).toEqual([...EXPECTED_PARAM_KEYS].sort());
    expect(PARAM_KEYS).toHaveLength(20);
    for (const freeText of ['title', 'message', 'reason', 'comment', 'returnReason', 'missingOwnerReason', 'mrn', 'body']) {
      expect(PARAM_KEYS).not.toContain(freeText);
    }
    expect(Object.isFrozen(PARAM_KEYS)).toBe(true);
  });

  // @spec NOTIF-MODEL-019, NOTIF-MODEL-018
  it('declares for every catalog type only keys from the closed set, each once', () => {
    for (const type of NOTIFICATION_TYPES) {
      const keys = [...paramKeysOf(type)];
      for (const key of keys) expect(EXPECTED_PARAM_KEYS).toContain(key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  // @spec NOTIF-MODEL-019
  it('declares the params keys the design names for SLA, recurrence, reopen, submission and system types', () => {
    for (const type of ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up']) {
      expect(paramKeysOf(type)).toEqual(expect.arrayContaining(['dueAtIso', 'timezone']));
    }
    for (const type of ['sla_overdue', 'sla_overdue_follow_up']) {
      expect(paramKeysOf(type)).toEqual(expect.arrayContaining(['ownerUserId', 'ownerRole', 'ownerNameSnapshot']));
    }
    expect(paramKeysOf('sla_owner_reassigned')).toContain('liveState');
    expect(paramKeysOf('evaluation_submitted')).toContain('severity');
    expect(paramKeysOf('evaluation_resubmitted')).toContain('severity');
    expect(paramKeysOf('evaluation_reopened')).toContain('destination');
    expect(paramKeysOf('recurrence_case_opened')).toEqual(
      expect.arrayContaining(['careNavigatorNameSnapshot', 'flagCode', 'requiredActionKey']),
    );
    expect(paramKeysOf('recurrence_tier_escalated')).toEqual(
      expect.arrayContaining(['careNavigatorNameSnapshot', 'flagCode', 'requiredActionKey']),
    );
    expect(paramKeysOf('recurrence_tier_lowered')).toEqual(
      expect.arrayContaining(['careNavigatorNameSnapshot', 'flagCode', 'requiredActionKey']),
    );
    expect(paramKeysOf('recurrence_count_reduced')).toEqual(
      expect.arrayContaining(['careNavigatorNameSnapshot', 'flagCode', 'count']),
    );
    expect(paramKeysOf('system_job_failing')).toContain('jobName');
  });
});

describe('recipient rules in matrix precedence order', () => {
  const WORKFLOW_RULES = [
    ['evaluation_submitted', [['review_owner', 'action']]],
    ['evaluation_resubmitted', [['returning_qa_lead', 'action']]],
    ['evaluation_returned_for_rework', [['assigned_qas', 'action']]],
    ['evaluation_closed_not_escalated', [['authoring_qas', 'info']]],
    [
      'evaluation_assigned_to_operations',
      [
        ['ops_assignee', 'action'],
        ['program_ops_leads', 'info'],
        ['authoring_qas', 'info'],
      ],
    ],
    ['coaching_submitted', [['review_owner', 'action']]],
    [
      'coaching_returned',
      [
        ['ops_assignee', 'action'],
        ['program_ops_leads', 'info'],
      ],
    ],
    [
      'coaching_accepted',
      [
        ['ops_assignee', 'info'],
        ['authoring_qas', 'info'],
        ['program_ops_leads', 'info'],
      ],
    ],
    ['evaluation_encounter_corrected', [['authoring_qas', 'info']]],
    [
      'evaluation_care_navigator_corrected',
      [
        ['authoring_qas', 'info'],
        ['ops_assignee', 'info'],
      ],
    ],
    ['evaluation_draft_deleted', [['assigned_qas', 'info']]],
    ['evaluation_restored', [['assigned_qas', 'info']]],
  ];

  // @spec NOTIF-RESOLVE-001
  it.each(WORKFLOW_RULES)('orders the rules of %s as the evaluation workflow matrix lists them', (type, expected) => {
    expect(rulePairs(type, {})).toEqual(expected);
  });

  // @spec NOTIF-RESOLVE-001
  it('resolves evaluation_reopened to the destination owner: Assigned QAS for qas_rework, Review owner for qa_lead_review', () => {
    expect(rulePairs('evaluation_reopened', { destination: 'qas_rework' })).toEqual([['assigned_qas', 'action']]);
    expect(rulePairs('evaluation_reopened', { destination: 'qa_lead_review' })).toEqual([['review_owner', 'action']]);
  });

  const QAS_STAGES = ['qas_submission', 'qas_rework'];
  const QA_LEAD_STAGES = ['qa_lead_review', 'qa_lead_verification'];
  const SLA_THRESHOLD_RULES = [
    ...QAS_STAGES.flatMap((stageType) => [
      ['sla_due_soon', stageType, [['stage_owner', 'action']]],
      ['sla_overdue', stageType, [['stage_owner', 'action'], ['program_qa_leads', 'escalation']]],
      ['sla_overdue_follow_up', stageType, [['stage_owner', 'action'], ['program_qa_leads', 'escalation']]],
    ]),
    ...QA_LEAD_STAGES.flatMap((stageType) => [
      ['sla_due_soon', stageType, [['stage_owner', 'action']]],
      ['sla_overdue', stageType, [['stage_owner', 'action']]],
      ['sla_overdue_follow_up', stageType, [['stage_owner', 'action'], ['program_directors', 'escalation']]],
    ]),
    ['sla_due_soon', 'ops_coaching', [['stage_owner', 'action']]],
    ['sla_overdue', 'ops_coaching', [['stage_owner', 'action'], ['program_ops_leads', 'escalation']]],
    ['sla_overdue_follow_up', 'ops_coaching', [['stage_owner', 'action'], ['program_ops_leads', 'escalation']]],
  ];

  // @spec NOTIF-RESOLVE-001
  it.each(SLA_THRESHOLD_RULES)('orders the rules of %s on a %s attempt as the SLA stage table lists them', (type, stageType, expected) => {
    expect(rulePairs(type, { stageType })).toEqual(expected);
  });

  // @spec NOTIF-RESOLVE-001
  it('sends sla_missing_owner to Program QA Leads then Admins, adding Program Ops Leads after the QA Leads only on ops_coaching', () => {
    for (const stageType of [...QAS_STAGES, ...QA_LEAD_STAGES]) {
      expect(rulePairs('sla_missing_owner', { stageType })).toEqual([
        ['program_qa_leads', 'action'],
        ['admins', 'action'],
      ]);
    }
    const ops = rulePairs('sla_missing_owner', { stageType: 'ops_coaching' });
    expect([...ops].sort()).toEqual([
      ['admins', 'action'],
      ['program_ops_leads', 'action'],
      ['program_qa_leads', 'action'],
    ]);
    const rules = ops.map(([rule]) => rule);
    expect(rules.indexOf('program_ops_leads')).toBeGreaterThan(rules.indexOf('program_qa_leads'));
  });

  // @spec NOTIF-RESOLVE-001
  it('sends sla_owner_reassigned to the new owner as action before the previous owner as info', () => {
    expect(rulePairs('sla_owner_reassigned', { stageType: 'ops_coaching' })).toEqual([
      ['new_owner', 'action'],
      ['previous_owner', 'info'],
    ]);
  });

  const GOVERNANCE_RULES = [
    ['pending_approval', [['admins', 'action']]],
    ['scheduled', [['requester', 'info']]],
    [
      'activated',
      [
        ['program_qa_leads', 'info'],
        ['program_ops_leads', 'info'],
        ['program_directors', 'info'],
        ['admins', 'info'],
        ['requester', 'info'],
      ],
    ],
    ['rejected', [['requester', 'info']]],
    ['withdrawn', [['admins', 'info']]],
    ['canceled', [['requester', 'info']]],
    [
      'activation_failed',
      [
        ['admins', 'action'],
        ['requester', 'info'],
      ],
    ],
  ];

  // @spec NOTIF-RESOLVE-001, NOTIF-GOV-005, NOTIF-GOV-009
  it.each(GOVERNANCE_RULES)('orders the rules of status %s the same way for both governance families', (status, expected) => {
    expect(rulePairs(`sla_configuration_request_${status}`, {})).toEqual(expected);
    expect(rulePairs(`breach_category_change_set_${status}`, {})).toEqual(expected);
  });

  const LEADERSHIP_INFO = [
    ['program_ops_leads', 'info'],
    ['program_directors', 'info'],
  ];
  const RECURRENCE_RULES = [
    ['recurrence_case_opened', [['program_qa_leads', 'action']]],
    ['recurrence_case_reopened', [['program_qa_leads', 'action'], ...LEADERSHIP_INFO]],
    ['recurrence_case_requalified', [['program_qa_leads', 'action'], ...LEADERSHIP_INFO]],
    ['recurrence_tier_escalated', [['program_qa_leads', 'action'], ...LEADERSHIP_INFO]],
    ['recurrence_tier_lowered', [['program_qa_leads', 'info'], ...LEADERSHIP_INFO]],
    ['recurrence_count_reduced', [['program_qa_leads', 'info']]],
    ['recurrence_case_adjusted', [['program_qa_leads', 'info'], ...LEADERSHIP_INFO]],
    ['recurrence_action_logged', [['program_ops_leads', 'action']]],
    ['recurrence_evidence_logged', [['program_qa_leads', 'action']]],
    [
      'recurrence_case_routed',
      [
        ['program_ops_leads', 'action'],
        ['program_directors', 'info'],
      ],
    ],
    ['recurrence_case_resolved', [['program_qa_leads', 'info'], ...LEADERSHIP_INFO]],
  ];

  // @spec NOTIF-RESOLVE-001
  it.each(RECURRENCE_RULES)('orders the rules of %s as the recurrence matrix lists them', (type, expected) => {
    expect(rulePairs(type, {})).toEqual(expected);
  });

  // @spec NOTIF-RESOLVE-001
  it('sends system_job_failing to the Admins as action', () => {
    expect(rulePairs('system_job_failing', {})).toEqual([['admins', 'action']]);
  });

  // @spec NOTIF-RESOLVE-001, NOTIF-MODEL-006
  it('gives every rule of every type a priority of action, escalation or info', () => {
    const situations = [
      {},
      { stageType: 'qas_submission' },
      { stageType: 'qa_lead_review' },
      { stageType: 'ops_coaching' },
    ];
    for (const type of NOTIFICATION_TYPES.filter((t) => t !== 'evaluation_reopened')) {
      const needsStage = type.startsWith('sla_');
      for (const situation of needsStage ? situations.slice(1) : [{}]) {
        const rules = recipientRules(type, situation);
        expect(rules.length).toBeGreaterThan(0);
        for (const entry of rules) expect(['action', 'escalation', 'info']).toContain(entry.priority);
      }
    }
  });
});

describe('deduplication keys', () => {
  // @spec NOTIF-DEDUP-001
  it('builds a delivered key as type|entityId|occurrenceRef|recipientUserId', () => {
    const key = deliveredDeduplicationKey({
      type: 'evaluation_returned_for_rework',
      entityId: 'EV-1040',
      occurrenceRef: RETURN_ENTRY,
      recipientUserId: QAS_USER,
    });
    expect(key).toBe(`evaluation_returned_for_rework|EV-1040|${RETURN_ENTRY}|${QAS_USER}`);
  });

  // @spec NOTIF-DEDUP-001
  it('gives a second return for rework, a new HIS occurrence, a different key', () => {
    const first = deliveredDeduplicationKey({
      type: 'evaluation_returned_for_rework',
      entityId: 'EV-1040',
      occurrenceRef: RETURN_ENTRY,
      recipientUserId: QAS_USER,
    });
    const second = deliveredDeduplicationKey({
      type: 'evaluation_returned_for_rework',
      entityId: 'EV-1040',
      occurrenceRef: SECOND_RETURN_ENTRY,
      recipientUserId: QAS_USER,
    });
    expect(second).toBe(`evaluation_returned_for_rework|EV-1040|${SECOND_RETURN_ENTRY}|${QAS_USER}`);
    expect(second).not.toBe(first);
  });

  // @spec NOTIF-DEDUP-002
  it('builds a no_recipient key as type|entityId|occurrenceRef|#no_recipient', () => {
    const key = suppressedDeduplicationKey({
      type: 'sla_overdue',
      entityId: 'EV-1040',
      occurrenceRef: ATTEMPT,
      outcome: 'no_recipient',
    });
    expect(key).toBe(`sla_overdue|EV-1040|${ATTEMPT}|#no_recipient`);
  });

  // @spec NOTIF-DEDUP-002
  it('builds a stale_event key as type|entityId|occurrenceRef|#stale_event', () => {
    const occurrenceRef = `${ATTEMPT}#${OWNERSHIP_ENTRY}#2026-10-06T13:00:00.000Z`;
    const key = suppressedDeduplicationKey({
      type: 'sla_missing_owner',
      entityId: 'EV-1040',
      occurrenceRef,
      outcome: 'stale_event',
    });
    expect(key).toBe(`sla_missing_owner|EV-1040|${ATTEMPT}#${OWNERSHIP_ENTRY}#2026-10-06T13:00:00.000Z|#stale_event`);
  });

  // @spec NOTIF-DEDUP-001, NOTIF-DEDUP-002
  it('never lets a suppressed key equal a delivered key of the same occurrence', () => {
    const delivered = deliveredDeduplicationKey({
      type: 'sla_overdue',
      entityId: 'EV-1040',
      occurrenceRef: ATTEMPT,
      recipientUserId: QAS_USER,
    });
    const suppressed = suppressedDeduplicationKey({
      type: 'sla_overdue',
      entityId: 'EV-1040',
      occurrenceRef: ATTEMPT,
      outcome: 'no_recipient',
    });
    expect(delivered).toBe(`sla_overdue|EV-1040|${ATTEMPT}|${QAS_USER}`);
    expect(suppressed).not.toBe(delivered);
  });
});

describe('system occurrence reference', () => {
  // @spec NOTIF-DEDUP-019
  it('is jobName:YYYY-MM-DD of the commit time in UTC', () => {
    expect(systemOccurrenceRef('sla.scan', '2026-10-06T14:30:00.000Z')).toBe('sla.scan:2026-10-06');
    expect(systemOccurrenceRef('sla.scan', '2026-10-06T23:59:59.999Z')).toBe('sla.scan:2026-10-06');
    expect(systemOccurrenceRef('sla.scan', '2026-10-07T00:00:00.000Z')).toBe('sla.scan:2026-10-07');
  });

  // @spec NOTIF-DEDUP-019
  it('takes the UTC date, not a program-local date, when the two differ', () => {
    // 2026-10-07T02:30Z is 2026-10-06 22:30 in America/New_York.
    expect(systemOccurrenceRef('notifications.reconcile-work', '2026-10-07T02:30:00.000Z')).toBe(
      'notifications.reconcile-work:2026-10-07',
    );
  });

  // @spec NOTIF-DEDUP-019, NOTIF-DEDUP-001
  it('keys system_job_failing once per job per UTC day', () => {
    const morning = systemOccurrenceRef('sla.scan', '2026-10-06T09:00:00.000Z');
    const evening = systemOccurrenceRef('sla.scan', '2026-10-06T21:00:00.000Z');
    const keyOf = (occurrenceRef) =>
      deliveredDeduplicationKey({
        type: 'system_job_failing',
        entityId: 'sla.scan',
        occurrenceRef,
        recipientUserId: QAS_USER,
      });
    expect(keyOf(morning)).toBe(`system_job_failing|sla.scan|sla.scan:2026-10-06|${QAS_USER}`);
    expect(keyOf(evening)).toBe(keyOf(morning));
  });
});

describe('deep links', () => {
  const EVALUATION = Object.freeze({ entityType: 'evaluation', entityId: 'EV-1040' });
  const EVALUATION_FOCUS = [
    ['evaluation_submitted', 'decision'],
    ['evaluation_resubmitted', 'decision'],
    ['evaluation_returned_for_rework', 'rework_reason'],
    ['evaluation_closed_not_escalated', 'summary'],
    ['evaluation_assigned_to_operations', 'coaching'],
    ['coaching_submitted', 'verification'],
    ['coaching_returned', 'coaching'],
    ['coaching_accepted', 'coaching'],
    ['evaluation_reopened', 'reopening'],
    ['evaluation_encounter_corrected', 'timeline'],
    ['evaluation_care_navigator_corrected', 'timeline'],
    ['evaluation_draft_deleted', 'summary'],
    ['evaluation_restored', 'summary'],
    ...SLA_TYPES.map((type) => [type, 'sla']),
  ];

  // @spec NOTIF-LINK-001
  it.each(EVALUATION_FOCUS)('links %s to the evaluation with focus %s', (type, focus) => {
    const link = linkFor(type, EVALUATION);
    expect(link).toEqual({ entityType: 'evaluation', entityId: 'EV-1040', focus });
  });

  // @spec NOTIF-LINK-001
  it('returns an entity reference object with exactly entityType, entityId and focus, never a URL string', () => {
    const link = linkFor('evaluation_returned_for_rework', EVALUATION);
    expect(typeof link).toBe('object');
    expect(Object.keys(link).sort()).toEqual(['entityId', 'entityType', 'focus']);
    for (const value of Object.values(link)) {
      expect(value).not.toMatch(/^[#/]|:\/\//);
    }
  });

  // @spec NOTIF-LINK-014
  it('sets focus null for recurrence_case, sla_configuration_request and breach_category_change_set links', () => {
    expect(linkFor('recurrence_case_opened', { entityType: 'recurrence_case', entityId: CASE_ID })).toEqual({
      entityType: 'recurrence_case',
      entityId: CASE_ID,
      focus: null,
    });
    expect(
      linkFor('sla_configuration_request_pending_approval', { entityType: 'sla_configuration_request', entityId: SCR_ID }),
    ).toEqual({ entityType: 'sla_configuration_request', entityId: SCR_ID, focus: null });
    expect(
      linkFor('breach_category_change_set_activated', { entityType: 'breach_category_change_set', entityId: BCS_ID }),
    ).toEqual({ entityType: 'breach_category_change_set', entityId: BCS_ID, focus: null });
  });

  // @spec NOTIF-LINK-014
  it('sets focus null on every recurrence and governance type', () => {
    for (const type of RECURRENCE_TYPES) {
      expect(linkFor(type, { entityType: 'recurrence_case', entityId: CASE_ID }).focus).toBeNull();
    }
    for (const status of GOVERNANCE_STATUSES) {
      expect(
        linkFor(`sla_configuration_request_${status}`, { entityType: 'sla_configuration_request', entityId: SCR_ID })
          .focus,
      ).toBeNull();
      expect(
        linkFor(`breach_category_change_set_${status}`, { entityType: 'breach_category_change_set', entityId: BCS_ID })
          .focus,
      ).toBeNull();
    }
  });

  // @spec NOTIF-LINK-001, NOTIF-SYS-004
  it('links system_job_failing to the system entity with the job name as focus', () => {
    expect(linkFor('system_job_failing', { entityType: 'system', entityId: 'sla.scan' })).toEqual({
      entityType: 'system',
      entityId: 'sla.scan',
      focus: 'sla.scan',
    });
  });
});

// Builder additions (sub-slice 2g, build contract "B1:
// src/domain/notificationRules.js"): the per-priority params keys, the
// required and severity-gate flags, the rule entry fields, and the
// missing-owner and work key forms.
describe('rule module helpers fixed by the build contract', () => {
  // @spec NOTIF-MODEL-019
  it('gives owner keys only to escalation items and the sla_owner_reassigned action item, and liveState only to the latter', () => {
    const threshold = ['evaluationId', 'stageType', 'dueAtIso', 'timezone'];
    expect([...paramKeysFor('sla_overdue', 'action')]).toEqual(threshold);
    expect([...paramKeysFor('sla_overdue', 'escalation')]).toEqual([...threshold, 'ownerUserId', 'ownerRole', 'ownerNameSnapshot']);
    expect([...paramKeysFor('sla_owner_reassigned', 'action')]).toEqual(['evaluationId', 'stageType', 'liveState', 'ownerUserId', 'ownerRole']);
    expect([...paramKeysFor('sla_owner_reassigned', 'info')]).toEqual(['evaluationId', 'stageType']);
    expect([...paramKeysFor('sla_missing_owner', 'action')]).toEqual(['evaluationId', 'stageType']);
    expect([...paramKeysFor('sla_configuration_request_scheduled', 'info')]).toEqual(['status', 'subject']);
    expect([...paramKeysFor('recurrence_count_reduced', 'info')]).toEqual(['careNavigatorId', 'careNavigatorNameSnapshot', 'flagCode', 'count']);
    expect([...paramKeysFor('evaluation_approved', 'info')]).toEqual([]);
  });

  /** The params keys of the design's Data Model table, by type and priority. */
  function designParamKeys(type, priority) {
    const threshold = ['evaluationId', 'stageType', 'dueAtIso', 'timezone'];
    const recurrence = ['careNavigatorId', 'careNavigatorNameSnapshot', 'flagCode'];
    if (type === 'evaluation_submitted' || type === 'evaluation_resubmitted') return ['evaluationId', 'severity'];
    if (type === 'evaluation_reopened') return ['evaluationId', 'destination'];
    if (type.startsWith('evaluation_') || type.startsWith('coaching_')) return ['evaluationId'];
    if (['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up'].includes(type)) {
      return priority === 'escalation' ? [...threshold, 'ownerUserId', 'ownerRole', 'ownerNameSnapshot'] : threshold;
    }
    if (type === 'sla_missing_owner') return ['evaluationId', 'stageType'];
    if (type === 'sla_owner_reassigned') return priority === 'action' ? ['evaluationId', 'stageType', 'liveState', 'ownerUserId', 'ownerRole'] : ['evaluationId', 'stageType'];
    if (['recurrence_case_opened', 'recurrence_tier_escalated', 'recurrence_tier_lowered'].includes(type)) return [...recurrence, 'requiredActionKey'];
    if (type === 'recurrence_count_reduced') return [...recurrence, 'count'];
    if (type.startsWith('recurrence_')) return recurrence;
    if (GOVERNANCE_TYPES.includes(type)) return ['status', 'subject'];
    if (type === 'system_job_failing') return ['jobName'];
    if (type === 'system_outbox_dead') return [];
    throw new Error(`No design row for ${type}`);
  }

  /** Every priority a type's recipient rules use, across the stage and reopen-destination situations. */
  function prioritiesOf(type) {
    const stages = ['qas_submission', 'qa_lead_review', 'qas_rework', 'ops_coaching', 'qa_lead_verification'].map((stageType) => ({ stageType }));
    const situations = [{}, ...stages, { destination: 'qas_rework' }, { destination: 'qa_lead_review' }];
    return [...new Set(situations.flatMap((situation) => recipientRules(type, situation).map((entry) => entry.priority)))];
  }

  const PARAM_KEY_CASES = NOTIFICATION_TYPES.flatMap((type) => prioritiesOf(type).map((priority) => [type, priority]));

  // @spec NOTIF-MODEL-019
  it('covers every catalog type that has recipient rules, escalation and reassignment action items included', () => {
    const covered = new Set(PARAM_KEY_CASES.map(([type]) => type));
    expect([...NOTIFICATION_TYPES].filter((type) => type !== 'system_outbox_dead' && !covered.has(type))).toEqual([]);
    expect(PARAM_KEY_CASES).toContainEqual(['sla_overdue', 'escalation']);
    expect(PARAM_KEY_CASES).toContainEqual(['sla_owner_reassigned', 'action']);
  });

  // @spec NOTIF-MODEL-019
  it.each(PARAM_KEY_CASES)('declares exactly the design params keys for %s at priority %s', (type, priority) => {
    expect([...paramKeysFor(type, priority)]).toEqual(designParamKeys(type, priority));
  });

  // @spec NOTIF-MODEL-019
  it('declares exactly the design params keys of every type, the union over its priorities', () => {
    for (const type of NOTIFICATION_TYPES) {
      const union = [...new Set(['action', 'escalation', 'info'].flatMap((priority) => designParamKeys(type, priority)))];
      expect([...paramKeysOf(type)].sort()).toEqual(union.sort());
    }
  });

  // @spec NOTIF-SLA-010, NOTIF-SLA-017
  it('treats the three threshold types and sla_owner_reassigned as required types', () => {
    for (const type of ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up', 'sla_owner_reassigned']) expect(isRequiredType(type)).toBe(true);
  });

  // @spec NOTIF-GOV-003, NOTIF-GOV-005, NOTIF-GOV-007, NOTIF-GOV-009
  // @spec NOTIF-RECUR-001, NOTIF-RECUR-002, NOTIF-RECUR-004, NOTIF-RECUR-006, NOTIF-RECUR-008, NOTIF-RECUR-010, NOTIF-RECUR-011, NOTIF-RECUR-013, NOTIF-RECUR-014, NOTIF-RECUR-015, NOTIF-RECUR-016
  it('marks the governance and recurrence Req column, the same for both governance families', () => {
    for (const family of ['sla_configuration_request', 'breach_category_change_set']) {
      for (const status of ['pending_approval', 'rejected', 'activation_failed']) expect(isRequiredType(`${family}_${status}`)).toBe(true);
      for (const status of ['scheduled', 'activated', 'withdrawn', 'canceled']) expect(isRequiredType(`${family}_${status}`)).toBe(false);
    }
    const required = ['recurrence_case_opened', 'recurrence_case_reopened', 'recurrence_case_requalified', 'recurrence_tier_escalated', 'recurrence_action_logged', 'recurrence_evidence_logged', 'recurrence_case_routed'];
    for (const type of required) expect(isRequiredType(type)).toBe(true);
    for (const type of ['recurrence_tier_lowered', 'recurrence_count_reduced', 'recurrence_case_adjusted', 'recurrence_case_resolved']) expect(isRequiredType(type)).toBe(false);
  });

  // @spec NOTIF-RECUR-003, NOTIF-RECUR-005, NOTIF-RECUR-007, NOTIF-RECUR-009, NOTIF-RECUR-012, NOTIF-RECUR-017
  it('puts the episode condition of each recurrence type on its two leadership rules', () => {
    const conditions = (type) => recipientRules(type, {}).map((entry) => [entry.rule, entry.condition]);
    const leadership = (condition) => [
      ['program_qa_leads', null],
      ['program_ops_leads', condition],
      ['program_directors', condition],
    ];
    expect(conditions('recurrence_case_reopened')).toEqual(leadership('routed_in_earlier_episode'));
    expect(conditions('recurrence_case_requalified')).toEqual(leadership('routed_in_any_episode'));
    for (const type of ['recurrence_tier_escalated', 'recurrence_tier_lowered', 'recurrence_case_adjusted', 'recurrence_case_resolved']) {
      expect(conditions(type)).toEqual(leadership('routed_in_current_episode'));
    }
  });

  // @spec NOTIF-WF-003, NOTIF-WF-006
  it('marks the matrix Req column and gates submissions and QA Lead stage due-soon alerts on severity', () => {
    const required = ['evaluation_submitted', 'evaluation_returned_for_rework', 'sla_missing_owner', 'breach_category_change_set_rejected', 'recurrence_case_routed', 'system_job_failing'];
    for (const type of required) expect(isRequiredType(type)).toBe(true);
    const optional = ['coaching_accepted', 'sla_configuration_request_activated', 'recurrence_tier_lowered', 'system_outbox_dead', 'evaluation_approved'];
    for (const type of optional) expect(isRequiredType(type)).toBe(false);
    expect(isSeverityGated('evaluation_resubmitted')).toBe(true);
    expect(isSeverityGated('sla_due_soon', { stageType: 'qa_lead_verification' })).toBe(true);
    expect(isSeverityGated('sla_due_soon', { stageType: 'ops_coaching' })).toBe(false);
    expect(isSeverityGated('sla_overdue', { stageType: 'qa_lead_review' })).toBe(false);
  });

  // @spec NOTIF-RESOLVE-003, NOTIF-WORK-012
  it('carries the work-key kind and the condition on each rule entry', () => {
    expect(recipientRules('sla_missing_owner', { stageType: 'ops_coaching' }).map((e) => e.workKey)).toEqual([
      'missing_owner',
      'missing_owner',
      'missing_owner',
    ]);
    expect(recipientRules('sla_configuration_request_activation_failed', {}).map((e) => [e.rule, e.workKey])).toEqual([
      ['admins', null],
      ['requester', null],
    ]);
    expect(recipientRules('recurrence_case_reopened', {}).map((e) => [e.workKey, e.condition])).toEqual([
      ['recurrence_case', null],
      [null, 'routed_in_earlier_episode'],
      [null, 'routed_in_earlier_episode'],
    ]);
    expect(recipientRules('evaluation_care_navigator_corrected', {})[1].condition).toBe('ops_assignee_set');
    expect(recipientRules('system_job_failing', {})[0].workKey).toBe('job');
    expect(recipientRules('evaluation_reopened', {})).toEqual([]);
  });

  // @spec NOTIF-DEDUP-015
  it('builds and parses the missing-owner occurrence reference', () => {
    const since = '2026-10-06T13:00:00.000Z';
    const ref = missingOwnerOccurrenceRef(ATTEMPT, OWNERSHIP_ENTRY, since);
    expect(ref).toBe(`${ATTEMPT}#${OWNERSHIP_ENTRY}#${since}`);
    expect(parseMissingOwnerOccurrenceRef(ref)).toEqual({ attemptId: ATTEMPT, ownershipEntryId: OWNERSHIP_ENTRY, missingOwnerSinceIso: since });
    expect(parseMissingOwnerOccurrenceRef(`${ATTEMPT}#${OWNERSHIP_ENTRY}`)).toBeNull();
    expect(parseMissingOwnerOccurrenceRef(`${OWNERSHIP_ENTRY}#${ATTEMPT}#${since}`)).toBeNull();
  });

  // @spec NOTIF-WORK-003, NOTIF-WORK-005, NOTIF-WORK-006, NOTIF-WORK-007, NOTIF-WORK-008
  it('round-trips the five work key forms through parseWorkKey and rejects anything else', () => {
    expect(attemptWorkKey(ATTEMPT)).toBe(`attempt:${ATTEMPT}`);
    expect(parseWorkKey(attemptWorkKey(ATTEMPT))).toEqual({ kind: 'attempt', chainRootAttemptId: ATTEMPT });
    expect(missingOwnerWorkKey(ATTEMPT, OWNERSHIP_ENTRY)).toBe(`attempt:${ATTEMPT}#${OWNERSHIP_ENTRY}`);
    expect(parseWorkKey(missingOwnerWorkKey(ATTEMPT, OWNERSHIP_ENTRY))).toEqual({
      kind: 'missing_owner',
      attemptId: ATTEMPT,
      ownershipEntryId: OWNERSHIP_ENTRY,
    });
    expect(recurrenceWorkKey(CASE_ID, 2)).toBe(`recurrence_case:${CASE_ID}:2`);
    expect(parseWorkKey(recurrenceWorkKey(CASE_ID, 2))).toEqual({ kind: 'recurrence_case', caseId: CASE_ID, episode: 2 });
    expect(pendingApprovalWorkKey('breach_category_change_set', BCS_ID)).toBe(`breach_category_change_set:${BCS_ID}:pending_approval`);
    expect(parseWorkKey(pendingApprovalWorkKey('sla_configuration_request', SCR_ID))).toEqual({
      kind: 'pending_approval',
      entityType: 'sla_configuration_request',
      entityId: SCR_ID,
    });
    expect(jobWorkKey('sla.scan')).toBe('job:sla.scan');
    expect(parseWorkKey(jobWorkKey('notifications.reconcile-work'))).toEqual({ kind: 'job', jobName: 'notifications.reconcile-work' });
    for (const bad of [null, '', 'attempt:', `recurrence_case:${CASE_ID}:0`, 'evaluation:EV-1:pending_approval', 'job:', 'sla_overdue']) {
      expect(parseWorkKey(bad)).toBeNull();
    }
  });

  // @spec NOTIF-LINK-001
  it('names the group key and the collection of each link entity type', () => {
    expect(groupKeyFor({ entityType: 'evaluation', entityId: 'EV-1040' })).toBe('evaluation:EV-1040');
    expect(collectionForEntityType('recurrence_case')).toBe('recurrenceCases');
    expect(collectionForEntityType('breach_category_change_set')).toBe('breachCategoryChangeSets');
    expect(collectionForEntityType('system')).toBe('system');
    expect(collectionForEntityType('notif_probe')).toBeNull();
    expect(LEDGER_REASONS.stale_event).toEqual(['evaluation_deleted', 'attempt_not_open', 'ownership_entry_not_current', 'episode_ended']);
  });
});
