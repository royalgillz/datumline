// NOTIF's title templates (src/domain/notificationText.js, sub-slice 3b,
// area B6): one exact title per catalog type and variant, and the template
// test that renders every catalog type with maximum-length parameters.
//
// Expected behavior comes from:
//   - docs/intent/notifications/notifications-specs.md NOTIF-TEXT-004, 006,
//     012 to 050, NOTIF-WF-009 and 010 (the templates), and
//     notifications-design.md, Notification Matrix and SLA and governance
//     sections (the example titles; `{kind}` is "SLA configuration request"
//     or "Breach category change set"; the pool title "QA Lead pool");
//   - the type catalog, priorities and declared params keys of each type and
//     priority as src/domain/notificationRules.js exports them
//     (NOTIFICATION_TYPES, recipientRules, paramKeysFor, linkFor);
//   - docs/research/slice3/decisions-3.md G31 (ENTITY_TYPE_LABELS and the
//     pool rule '{ROLE_LABELS[role]} pool'), G32 (tier text verbatim from
//     REQUIRED_ACTION_LABELS), G33 (the assign-to-Operations variant follows
//     priority: action reads "assigned to you", info reads "assigned to
//     Operations") and G34 (`{ title }` only);
//   - docs/research/slice3/slice3-plan.json, 3b area B6: the signature
//     `renderNotification(notification, { labels, formatDateTime })`.
//
// Contract choices where no design fixes the detail:
//   - The severity key is labelled through CLASSIFICATION_LABELS.
//   - "Maximum-length parameters": name snapshots at the schema maximum of
//     200 characters, a 16-character flag code, a 13-character evaluation ID,
//     a long job name, a four-digit count, and for every keyed parameter the
//     key whose label is longest.
//   - `system_outbox_dead` (its own template deferred, NOTIF-TEXT-051) is a
//     catalog type, so the walk requires a non-fallback title of 120
//     characters or fewer for it; its wording is not asserted here.
//
// Test data only: every ID and name below is synthetic.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { renderNotification } from '../../src/domain/notificationText.js';
import {
  NOTIFICATION_PRIORITIES,
  NOTIFICATION_TYPES,
  categoryOf,
  linkFor,
  paramKeysFor,
  recipientRules,
} from '../../src/domain/notificationRules.js';
import { SLA_STAGE_TYPES } from '../../src/domain/constants.js';
import * as uiLabels from '../../src/ui/labels.js';
import { formatDateTime } from '../../src/ui/format.js';

const { label } = uiLabels;
const OPTIONS = Object.freeze({ labels: uiLabels, formatDateTime });

const ULID_A = '01JB0000000000000000000000';
const CN_ID = `CN-${ULID_A}`;
const RC_ID = `RC-${ULID_A}`;
const SCR_ID = `SCR-${ULID_A}`;
const BCS_ID = `BCS-${ULID_A}`;
const OWNER_ID = `USR-${ULID_A}`;
const ELLIPSIS = '…';

const GOVERNANCE_STATUSES = ['pending_approval', 'scheduled', 'activated', 'rejected', 'withdrawn', 'canceled', 'activation_failed'];

function entityFor(type, params) {
  const category = categoryOf(type);
  if (category === 'recurrence') return { entityType: 'recurrence_case', entityId: RC_ID };
  if (category === 'system') return { entityType: 'system', entityId: params.jobName ?? 'notifications.outbox' };
  if (category === 'governance') {
    return type.startsWith('breach_category_change_set_')
      ? { entityType: 'breach_category_change_set', entityId: BCS_ID }
      : { entityType: 'sla_configuration_request', entityId: SCR_ID };
  }
  return { entityType: 'evaluation', entityId: params.evaluationId };
}

/** A notification record as the read endpoints return it. */
function note(type, priority, params) {
  return {
    id: `NOTIF-${ULID_A}`,
    type,
    category: categoryOf(type),
    priority,
    params,
    link: linkFor(type, entityFor(type, params)),
    programCode: 'PRG1',
    readAtIso: null,
    workClosedAtIso: null,
    workClosedReason: null,
  };
}

const titleOf = (type, priority, params) => {
  const result = renderNotification(note(type, priority, params), OPTIONS);
  expect(result).toEqual({ title: expect.any(String) });
  return result.title;
};

const tierLabel = (key) => label(uiLabels.REQUIRED_ACTION_LABELS, key);

// ---------------------------------------------------------------------------
// The catalog walk

/** The key of a label map whose label is longest. */
function longestKey(map, keys = Object.keys(map)) {
  return [...keys].sort((a, b) => label(map, b).length - label(map, a).length)[0];
}

const LONG_NAME = 'Test CN '.concat('W'.repeat(192));
const LONG_OWNER = 'Test Owner '.concat('W'.repeat(189));
const LONG_JOB = 'notifications.reconcile-work-items-for-every-program-and-every-stage';

function maxParams(type, priority, variant) {
  const values = {
    evaluationId: 'EV-9999999999',
    stageType: longestKey(uiLabels.STAGE_LABELS, SLA_STAGE_TYPES),
    severity: longestKey(uiLabels.CLASSIFICATION_LABELS),
    classification: longestKey(uiLabels.CLASSIFICATION_LABELS),
    destination: longestKey(uiLabels.STAGE_LABELS, ['qas_rework', 'qa_lead_review']),
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: LONG_NAME,
    flagCode: 'RF-0123456789ABC',
    requiredActionKey: longestKey(uiLabels.REQUIRED_ACTION_LABELS),
    count: 9999,
    dueAtIso: '2026-12-31T22:59:00.000Z',
    timezone: 'America/Los_Angeles',
    ownerUserId: variant === 'pool' ? null : OWNER_ID,
    ownerRole: variant === 'pool' ? longestKey(uiLabels.ROLE_LABELS) : 'ops_personnel',
    ownerNameSnapshot: variant === 'pool' ? null : LONG_OWNER,
    liveState: 'overdue_follow_up',
    status: type.replace(/^(sla_configuration_request|breach_category_change_set)_/, ''),
    subject: type.startsWith('breach_category_change_set_') ? 'breach_categories' : longestKey(uiLabels.GOVERNANCE_SUBJECT_LABELS, ['calendar', 'sla_config']),
    jobName: LONG_JOB,
  };
  return Object.fromEntries(paramKeysFor(type, priority).map((key) => [key, values[key]]));
}

/** Every priority the matrix gives a type, over every stage and reopen destination. */
function prioritiesOf(type) {
  const situations = [{}, ...SLA_STAGE_TYPES.map((stageType) => ({ stageType })), { destination: 'qas_rework' }, { destination: 'qa_lead_review' }];
  const found = new Set(situations.flatMap((situation) => recipientRules(type, situation).map((r) => r.priority)));
  return NOTIFICATION_PRIORITIES.filter((priority) => found.has(priority));
}

describe('template test: every catalog type with maximum-length parameters', () => {
  const cases = NOTIFICATION_TYPES.flatMap((type) => {
    const priorities = prioritiesOf(type);
    return (priorities.length ? priorities : ['info']).flatMap((priority) =>
      priority === 'escalation' ? [[type, priority, 'owner'], [type, priority, 'pool']] : [[type, priority, 'owner']],
    );
  });

  // @spec NOTIF-TEXT-006, NOTIF-TEXT-004
  it('covers every catalog type', () => {
    expect(new Set(cases.map(([type]) => type))).toEqual(new Set(NOTIFICATION_TYPES));
  });

  // @spec NOTIF-TEXT-006, NOTIF-TEXT-004
  it.each(cases)('%s (%s, %s) renders its own title of 120 characters or fewer', (type, priority, variant) => {
    const params = maxParams(type, priority, variant);
    const notification = note(type, priority, params);
    const { title } = renderNotification(notification, OPTIONS);
    expect(typeof title).toBe('string');
    expect(title.trim().length).toBeGreaterThan(0);
    expect(title, 'rendered through the unknown-type fallback').not.toBe(`Notification on ${notification.link.entityId}`);
    expect(title.length, title).toBeLessThanOrEqual(120);
    expect(title).not.toContain('undefined');
    expect(title).not.toContain('null');
    expect(title).not.toContain('Unknown (');
    expect(title).not.toContain(LONG_NAME);
    expect(title).not.toContain(LONG_OWNER);
  });

  // @spec NOTIF-TEXT-010
  it.each(cases)('%s (%s, %s) shows no raw key', (type, priority, variant) => {
    const params = maxParams(type, priority, variant);
    const title = renderNotification(note(type, priority, params), OPTIONS).title.replace(LONG_JOB, '');
    expect(title).not.toMatch(/\b[a-z]+(?:_[a-z0-9]+)+\b/);
  });
});

// ---------------------------------------------------------------------------
// Workflow templates

describe('workflow templates', () => {
  const ev = { evaluationId: 'EV-1040' };

  // @spec NOTIF-TEXT-012
  it('evaluation_submitted', () => {
    expect(titleOf('evaluation_submitted', 'action', { ...ev, severity: 'high' })).toBe('EV-1040 submitted for review: High');
    expect(titleOf('evaluation_submitted', 'action', { ...ev, severity: 'critical' })).toBe('EV-1040 submitted for review: Critical');
  });

  // @spec NOTIF-TEXT-013
  it('evaluation_resubmitted', () => {
    expect(titleOf('evaluation_resubmitted', 'action', { ...ev, severity: 'critical' })).toBe('EV-1040 rework resubmitted: Critical');
    expect(titleOf('evaluation_resubmitted', 'action', { ...ev, severity: 'high' })).toBe('EV-1040 rework resubmitted: High');
  });

  // @spec NOTIF-TEXT-014
  it('evaluation_returned_for_rework', () => {
    expect(titleOf('evaluation_returned_for_rework', 'action', ev)).toBe('EV-1040 returned for rework: see the reason on the record');
  });

  // @spec NOTIF-TEXT-015
  it('evaluation_closed_not_escalated', () => {
    expect(titleOf('evaluation_closed_not_escalated', 'info', ev)).toBe('EV-1040 closed, not escalated');
  });

  // @spec NOTIF-TEXT-016, NOTIF-WF-009, NOTIF-WF-010
  it('evaluation_assigned_to_operations: the variant follows priority (decision G33)', () => {
    // Ops assignee: action, "assigned to you".
    expect(titleOf('evaluation_assigned_to_operations', 'action', ev)).toBe('EV-1040 assigned to you for coaching');
    // Program Ops Leads and the Authoring QAS: info, "assigned to Operations".
    expect(titleOf('evaluation_assigned_to_operations', 'info', ev)).toBe('EV-1040 assigned to Operations');
  });

  // @spec NOTIF-WF-009, NOTIF-WF-010
  it('evaluation_assigned_to_operations: the matrix gives the Ops assignee action and the Program Ops Leads info, each with focus coaching', () => {
    const rules = recipientRules('evaluation_assigned_to_operations');
    expect(rules.find((r) => r.rule === 'ops_assignee')?.priority).toBe('action');
    expect(rules.find((r) => r.rule === 'program_ops_leads')?.priority).toBe('info');
    expect(linkFor('evaluation_assigned_to_operations', { entityType: 'evaluation', entityId: 'EV-1040' }).focus).toBe('coaching');
  });

  // @spec NOTIF-TEXT-017
  it('coaching_submitted', () => {
    expect(titleOf('coaching_submitted', 'action', ev)).toBe('Coaching delivered on EV-1040');
  });

  // @spec NOTIF-TEXT-018
  it('coaching_returned', () => {
    expect(titleOf('coaching_returned', 'action', ev)).toBe('Coaching on EV-1040 returned for revision');
    expect(titleOf('coaching_returned', 'info', ev)).toBe('Coaching on EV-1040 returned for revision');
  });

  // @spec NOTIF-TEXT-019
  it('coaching_accepted', () => {
    expect(titleOf('coaching_accepted', 'info', ev)).toBe('EV-1040 coaching accepted, evaluation closed');
  });

  // @spec NOTIF-TEXT-020
  it('evaluation_reopened names the destination stage label', () => {
    expect(titleOf('evaluation_reopened', 'action', { ...ev, destination: 'qas_rework' })).toBe('EV-1040 reopened to QAS Rework by an Administrator');
    expect(titleOf('evaluation_reopened', 'action', { ...ev, destination: 'qa_lead_review' })).toBe(
      'EV-1040 reopened to QA Lead Review by an Administrator',
    );
  });

  // @spec NOTIF-TEXT-021
  it('evaluation_encounter_corrected', () => {
    expect(titleOf('evaluation_encounter_corrected', 'info', ev)).toBe('Encounter date/time corrected on EV-1040');
  });

  // @spec NOTIF-TEXT-022
  it('evaluation_care_navigator_corrected', () => {
    expect(titleOf('evaluation_care_navigator_corrected', 'info', ev)).toBe('Care Navigator corrected on EV-1040');
  });

  // @spec NOTIF-TEXT-023
  it('evaluation_draft_deleted', () => {
    expect(titleOf('evaluation_draft_deleted', 'info', ev)).toBe('Draft EV-1040 was deleted by an Administrator');
  });

  // @spec NOTIF-TEXT-024
  it('evaluation_restored', () => {
    expect(titleOf('evaluation_restored', 'info', ev)).toBe('EV-1040 draft restored');
  });
});

// ---------------------------------------------------------------------------
// SLA templates

describe('SLA templates', () => {
  const threshold = (stageType, extra = {}) => ({
    evaluationId: 'EV-1040',
    stageType,
    dueAtIso: '2026-10-06T19:00:00.000Z',
    timezone: 'America/New_York',
    ...extra,
  });
  const named = { ownerUserId: OWNER_ID, ownerRole: 'ops_personnel', ownerNameSnapshot: 'Jordan Lee' };
  const pool = (ownerRole) => ({ ownerUserId: null, ownerRole, ownerNameSnapshot: null });

  // @spec NOTIF-TEXT-025
  it('sla_due_soon names the stage and the due time with its zone', () => {
    const due = formatDateTime('2026-10-06T19:00:00.000Z', { timeZone: 'America/New_York', variant: 'time' });
    expect(due).toBe('3:00 PM EDT');
    const title = titleOf('sla_due_soon', 'action', threshold('qa_lead_review'));
    expect(title).toMatch(/^Due soon: EV-1040 QA Lead Review, due .*3:00\sPM\sEDT$/);
  });

  // @spec NOTIF-TEXT-026
  it('a Stage owner sla_overdue', () => {
    expect(titleOf('sla_overdue', 'action', threshold('ops_coaching'))).toBe('Overdue: EV-1040 Ops Coaching');
    expect(titleOf('sla_overdue', 'action', threshold('qas_submission'))).toBe('Overdue: EV-1040 QAS Submission');
  });

  // @spec NOTIF-TEXT-027
  it('a Stage owner sla_overdue_follow_up', () => {
    expect(titleOf('sla_overdue_follow_up', 'action', threshold('ops_coaching'))).toBe('Still overdue: EV-1040 Ops Coaching');
    expect(titleOf('sla_overdue_follow_up', 'action', threshold('qa_lead_verification'))).toBe('Still overdue: EV-1040 QA Lead Verification');
  });

  // @spec NOTIF-TEXT-028
  it('escalation items name the owner, or the pool when the owner is a role pool', () => {
    expect(titleOf('sla_overdue', 'escalation', threshold('ops_coaching', named))).toBe('Overdue: EV-1040 Ops Coaching, assigned to Jordan Lee');
    expect(titleOf('sla_overdue_follow_up', 'escalation', threshold('ops_coaching', named))).toBe(
      'Still overdue: EV-1040 Ops Coaching, assigned to Jordan Lee',
    );
    expect(titleOf('sla_overdue_follow_up', 'escalation', threshold('qa_lead_review', pool('qa_lead')))).toBe(
      'Still overdue: EV-1040 QA Lead Review, QA Lead pool',
    );
    expect(titleOf('sla_overdue', 'escalation', threshold('qas_rework', pool('qas')))).toBe('Overdue: EV-1040 QAS Rework, QAS pool');
    expect(titleOf('sla_overdue', 'escalation', threshold('ops_coaching', pool('ops_personnel')))).toBe(
      `Overdue: EV-1040 Ops Coaching, ${label(uiLabels.ROLE_LABELS, 'ops_personnel')} pool`,
    );
  });

  // @spec NOTIF-TEXT-028, UI-DS-LABEL-029
  it('the pool label comes from ROLE_LABELS through the pool rule (decision G31)', () => {
    const labels = { ...uiLabels, ROLE_LABELS: { ...uiLabels.ROLE_LABELS, qa_lead: 'Role Sentinel' } };
    const { title } = renderNotification(note('sla_overdue_follow_up', 'escalation', threshold('qa_lead_review', pool('qa_lead'))), {
      labels,
      formatDateTime,
    });
    expect(title).toBe('Still overdue: EV-1040 QA Lead Review, Role Sentinel pool');
  });

  // @spec NOTIF-TEXT-028
  it('an escalation owner name over 40 characters is truncated', () => {
    const long = 'Test Owner '.concat('W'.repeat(40));
    expect(titleOf('sla_overdue', 'escalation', threshold('ops_coaching', { ...named, ownerNameSnapshot: long }))).toBe(
      `Overdue: EV-1040 Ops Coaching, assigned to ${long.slice(0, 39)}${ELLIPSIS}`,
    );
  });

  // @spec NOTIF-TEXT-040
  it('sla_missing_owner', () => {
    expect(titleOf('sla_missing_owner', 'action', { evaluationId: 'EV-1040', stageType: 'ops_coaching' })).toBe('Needs an owner: EV-1040 Ops Coaching');
  });

  // @spec NOTIF-TEXT-041
  it('an action sla_owner_reassigned to a named owner leads with "Reassigned to you" and adds the live state the new owner inherits', () => {
    const reassigned = (liveState) =>
      titleOf('sla_owner_reassigned', 'action', { evaluationId: 'EV-1040', stageType: 'ops_coaching', liveState, ownerUserId: 'USR-OPS-2', ownerRole: 'ops_personnel' });
    expect(reassigned('on_track')).toBe('Reassigned to you: EV-1040 Ops Coaching');
    expect(reassigned('due_soon')).toBe('Reassigned to you: EV-1040 Ops Coaching, already due soon');
    expect(reassigned('overdue')).toBe('Reassigned to you: EV-1040 Ops Coaching, already overdue');
    expect(reassigned('overdue_follow_up')).toBe('Reassigned to you: EV-1040 Ops Coaching, already overdue');
  });

  // @spec NOTIF-TEXT-052
  it('an action sla_owner_reassigned to a role pool says the stage moved to the pool, with the live state', () => {
    const toPool = (liveState) =>
      titleOf('sla_owner_reassigned', 'action', { evaluationId: 'EV-1146', stageType: 'qa_lead_review', liveState, ownerUserId: null, ownerRole: 'qa_lead' });
    expect(toPool('on_track')).toBe('Moved to the QA Lead pool: EV-1146 QA Lead Review');
    expect(toPool('due_soon')).toBe('Moved to the QA Lead pool: EV-1146 QA Lead Review, already due soon');
    expect(toPool('overdue')).toBe('Moved to the QA Lead pool: EV-1146 QA Lead Review, already overdue');
    expect(toPool('overdue_follow_up')).toBe('Moved to the QA Lead pool: EV-1146 QA Lead Review, already overdue');
    expect(toPool('due_soon')).not.toMatch(/to you/);
  });

  // @spec NOTIF-TEXT-042
  it('an info sla_owner_reassigned tells the previous owner, the state first', () => {
    expect(titleOf('sla_owner_reassigned', 'info', { evaluationId: 'EV-1040', stageType: 'ops_coaching' })).toBe(
      'No longer assigned to you: EV-1040 Ops Coaching',
    );
  });
});

// ---------------------------------------------------------------------------
// Recurrence templates

describe('recurrence templates', () => {
  const base = { careNavigatorId: CN_ID, careNavigatorNameSnapshot: 'Test CN One', flagCode: 'RF-04' };

  // @spec NOTIF-TEXT-029
  it('recurrence_case_opened names the required action label verbatim (decision G32)', () => {
    for (const key of Object.keys(uiLabels.REQUIRED_ACTION_LABELS)) {
      expect(titleOf('recurrence_case_opened', 'action', { ...base, requiredActionKey: key })).toBe(
        `Recurrence case opened: Test CN One · RF-04, ${tierLabel(key)}`,
      );
    }
  });

  // @spec NOTIF-TEXT-030
  it('recurrence_case_reopened', () => {
    expect(titleOf('recurrence_case_reopened', 'action', base)).toBe('Recurrence case reopened: Test CN One · RF-04');
    expect(titleOf('recurrence_case_reopened', 'info', base)).toBe('Recurrence case reopened: Test CN One · RF-04');
  });

  // @spec NOTIF-TEXT-031
  it('recurrence_case_requalified', () => {
    expect(titleOf('recurrence_case_requalified', 'action', base)).toBe('Recurrence case active again: Test CN One · RF-04');
  });

  // @spec NOTIF-TEXT-032
  it('recurrence_tier_escalated', () => {
    expect(titleOf('recurrence_tier_escalated', 'action', { ...base, requiredActionKey: 'formal_retraining' })).toBe(
      `Required action raised to ${tierLabel('formal_retraining')}: Test CN One · RF-04`,
    );
  });

  // @spec NOTIF-TEXT-033
  it('recurrence_tier_lowered', () => {
    expect(titleOf('recurrence_tier_lowered', 'info', { ...base, requiredActionKey: 'targeted_coaching' })).toBe(
      `Required action lowered to ${tierLabel('targeted_coaching')}: Test CN One · RF-04`,
    );
  });

  // @spec NOTIF-TEXT-034
  it('recurrence_count_reduced', () => {
    expect(titleOf('recurrence_count_reduced', 'info', { ...base, count: 3 })).toBe('Recurrence count updated: Test CN One · RF-04, now 3');
    expect(titleOf('recurrence_count_reduced', 'info', { ...base, count: 0 })).toBe('Recurrence count updated: Test CN One · RF-04, now 0');
  });

  // @spec NOTIF-TEXT-035
  it('recurrence_case_adjusted', () => {
    expect(titleOf('recurrence_case_adjusted', 'info', base)).toBe('Recurrence case below threshold after a change: Test CN One · RF-04');
  });

  // @spec NOTIF-TEXT-036
  it('recurrence_action_logged', () => {
    expect(titleOf('recurrence_action_logged', 'action', base)).toBe('Action logged on recurrence case: Test CN One · RF-04');
  });

  // @spec NOTIF-TEXT-037
  it('recurrence_evidence_logged', () => {
    expect(titleOf('recurrence_evidence_logged', 'action', base)).toBe('Completion evidence logged: Test CN One · RF-04');
  });

  // @spec NOTIF-TEXT-038
  it('recurrence_case_routed', () => {
    expect(titleOf('recurrence_case_routed', 'action', base)).toBe('Recurrence case routed to leadership: Test CN One · RF-04');
    expect(titleOf('recurrence_case_routed', 'info', base)).toBe('Recurrence case routed to leadership: Test CN One · RF-04');
  });

  // @spec NOTIF-TEXT-039
  it('recurrence_case_resolved', () => {
    expect(titleOf('recurrence_case_resolved', 'info', base)).toBe('Recurrence case resolved: Test CN One · RF-04');
  });
});

// ---------------------------------------------------------------------------
// Governance and system templates

describe('governance templates', () => {
  const families = [
    ['sla_configuration_request', 'SLA configuration request', SCR_ID],
    ['breach_category_change_set', 'Breach category change set', BCS_ID],
  ];
  const lead = {
    pending_approval: 'Approval needed',
    scheduled: 'Approved and scheduled',
    activated: 'Now active',
    rejected: 'Rejected',
    withdrawn: 'Withdrawn',
    canceled: 'Activation canceled',
    activation_failed: 'Activation failed',
  };
  const SUBJECTS = [
    ['sla_configuration_request', 'calendar', 'Business calendar change'],
    ['sla_configuration_request', 'sla_config', 'Allowances and alerts change'],
    ['breach_category_change_set', 'breach_categories', 'Breach categories change'],
  ];

  // Walkthrough S3: the outcome, then the change by its subject; the ID is the entity chip's, never the title's.
  // @spec NOTIF-TEXT-043, NOTIF-TEXT-044, NOTIF-TEXT-045, NOTIF-TEXT-046, NOTIF-TEXT-047, NOTIF-TEXT-048, NOTIF-TEXT-049
  it.each(SUBJECTS.flatMap(([family, subject, words]) => GOVERNANCE_STATUSES.map((status) => [family, status, subject, words])))(
    '%s_%s names the change by its subject (%s)',
    (family, status, subject, words) => {
      const type = `${family}_${status}`;
      for (const priority of prioritiesOf(type)) {
        const title = titleOf(type, priority, { status, subject });
        expect(title).toBe(`${lead[status]}: ${words}`);
        expect(title).not.toMatch(/SCR-|BCS-/);
      }
    },
  );

  // @spec NOTIF-TEXT-043, UI-DS-LABEL-028
  it('the subject label comes from GOVERNANCE_SUBJECT_LABELS', () => {
    const labels = { ...uiLabels, GOVERNANCE_SUBJECT_LABELS: { ...uiLabels.GOVERNANCE_SUBJECT_LABELS, sla_config: 'Subject Sentinel' } };
    const pending = renderNotification(note('sla_configuration_request_pending_approval', 'action', { status: 'pending_approval', subject: 'sla_config' }), { labels, formatDateTime });
    expect(pending.title).toBe('Approval needed: Subject Sentinel change');
  });

  // A notice stored before the subject key existed keeps the kind and ID.
  // @spec NOTIF-TEXT-053
  it.each(families.flatMap(([family, kind, id]) => GOVERNANCE_STATUSES.map((status) => [family, status, kind, id])))(
    '%s_%s without a subject names the entity type label and the record ID',
    (family, status, kind, id) => {
      const type = `${family}_${status}`;
      for (const priority of prioritiesOf(type)) {
        expect(renderNotification(note(type, priority, { status }), { labels: uiLabels, formatDateTime }).title).toBe(`${lead[status]}: ${kind} ${id}`);
      }
    },
  );

  // @spec NOTIF-TEXT-053, UI-DS-LABEL-028
  it('the fallback entity type label comes from ENTITY_TYPE_LABELS (decision G31)', () => {
    expect(label(uiLabels.ENTITY_TYPE_LABELS, 'sla_configuration_request')).toBe('SLA configuration request');
    expect(label(uiLabels.ENTITY_TYPE_LABELS, 'breach_category_change_set')).toBe('Breach category change set');
    const labels = { ...uiLabels, ENTITY_TYPE_LABELS: { ...uiLabels.ENTITY_TYPE_LABELS, breach_category_change_set: 'Kind Sentinel' } };
    const pending = renderNotification(note('breach_category_change_set_pending_approval', 'action', { status: 'pending_approval' }), { labels, formatDateTime });
    expect(pending.title).toBe(`Approval needed: Kind Sentinel ${BCS_ID}`);
    const failed = renderNotification(note('breach_category_change_set_activation_failed', 'action', { status: 'activation_failed' }), { labels, formatDateTime });
    expect(failed.title).toBe(`Activation failed: Kind Sentinel ${BCS_ID}`);
  });
});

describe('system templates', () => {
  // @spec NOTIF-TEXT-050
  it('system_job_failing names the job', () => {
    expect(titleOf('system_job_failing', 'action', { jobName: 'sla.scan' })).toBe('Background job failing: sla.scan');
    expect(titleOf('system_job_failing', 'action', { jobName: 'notifications.reconcile-work' })).toBe(
      'Background job failing: notifications.reconcile-work',
    );
  });
});
