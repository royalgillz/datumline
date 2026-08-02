// NOTIF's request and record schemas in the shared domain module
// (src/domain/schemas/notification.js, sub-slice 2g), checked through DATA's
// `validate(schema, value) -> { ok, value, fields }` wrapper.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md:
//   - Notification request (the `notify` shape `{ kind, type, entity,
//     programCode, occurrenceRef, actorUserId, causedByUserId, context }`;
//     the two `recheck` shapes, by entity and by recipient; "A `notify`
//     request ... never carries recipient IDs, display names, reasons,
//     comments or any other free text"; "`context` carries exactly the
//     declared keys, each non-null"; the context key table);
//   - Processing contract, step 1 (a request with a type outside the catalog
//     or a context that does not match its type's schema is invalid);
//   - Data Model, Notification (the field table; `category`, `priority`;
//     the closed `params` key set: "There is no key that can hold free text.
//     Values are keys and IDs, plus two name snapshots"; `timezone` is the
//     attempt's `calendarSnapshot.timezone`);
//   - Deep Links (`link` is an entity reference `{ entityType, entityId,
//     focus }`, not a stored URL);
// and the data-platform design: Shared conventions, Naming (enumerated
// values are lower_snake_case keys, never display labels; `...AtIso` fields
// are ISO 8601 UTC with `Z`), Record envelope, ID formats (`NOTIF`, `USR`,
// `ATT`, `OWN`, `HIS`, `VER`, `SCR`, `BCS`, `RC`, `CN`), and Shared Domain
// Module "Schema validation" (strict schemas: an unknown key is a failing
// path; `fields` keys are dotted paths).
//
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`schemas/notification.js`, owner NOTIF); NOTIF design, Code
// Modules ("schemas of `notifications`, `notificationLedger` and `outbox`").
// No design names the exports; these tests fix them as:
//   - `notificationRequestSchema`: one request queued through
//     `tx.requestNotifications`, of kind `notify` or `recheck`;
//   - `notificationParamsSchema`: the `params` object of a notification;
//   - `notificationRecordSchema`: the stored `notifications` record.
// Failing paths are asserted only on the params and record schemas, whose
// shape is a plain strict object; on the request schema (a union of kinds)
// only `ok` is asserted.
//
// The record samples below carry exactly the params keys the design's Data
// Model table declares for their type and priority. Not asserted, because no
// design pins it yet: the value set of `requestKind` (only its key form); the
// display messages; the ledger and outbox schemas (covered with the ledger
// specs).
//
// Test data only: every ID and name below is synthetic.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import {
  markReadSchema,
  notificationLedgerRecordSchema,
  notificationParamsSchema,
  notificationRecordSchema,
  notificationRequestSchema,
} from '../../../src/domain/schemas/notification.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const QAS_USER = `USR-${testUlid(11)}`;
const QA_LEAD_USER = `USR-${testUlid(12)}`;
const OPS_USER = `USR-${testUlid(13)}`;
const OPS_LEAD_USER = `USR-${testUlid(14)}`;
const ADMIN_USER = `USR-${testUlid(15)}`;
const ATTEMPT = `ATT-${testUlid(21)}`;
const OWNERSHIP_ENTRY = `OWN-${testUlid(22)}`;
const HISTORY_ENTRY = `HIS-${testUlid(31)}`;
const VERSION = `VER-${testUlid(33)}`;
const SCR_ID = `SCR-${testUlid(41)}`;
const BCS_ID = `BCS-${testUlid(42)}`;
const CASE_ID = `RC-${testUlid(43)}`;
const CASE_ENTRY = `RCE-${testUlid(44)}`;
const CARE_NAVIGATOR = `CN-${testUlid(51)}`;
const NOTIFICATION_ID = `NOTIF-${testUlid(61)}`;
const REQUEST_ID = testUlid(71);

const MISSING_OWNER_SINCE = '2026-10-06T13:00:00.000Z';
const DELETED_AT = '2026-10-05T15:00:00.000Z';
const NOW = '2026-10-06T19:05:00.000Z';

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
const THRESHOLD_TYPES = ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up'];
const OWNERSHIP_TYPES = ['sla_missing_owner', 'sla_owner_reassigned'];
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
const ALL_TYPES = [
  ...WORKFLOW_TYPES,
  ...THRESHOLD_TYPES,
  ...OWNERSHIP_TYPES,
  ...GOVERNANCE_TYPES,
  ...RECURRENCE_TYPES,
  'system_job_failing',
];
const EMPTY_CONTEXT_TYPES = ALL_TYPES.filter(
  (type) => type !== 'evaluation_reopened' && !THRESHOLD_TYPES.includes(type) && !OWNERSHIP_TYPES.includes(type),
);

/** The context the type's context schema declares, with valid values. */
function contextFor(type) {
  if (type === 'evaluation_reopened') return { destination: 'qas_rework' };
  if (THRESHOLD_TYPES.includes(type)) return { attemptId: ATTEMPT };
  if (OWNERSHIP_TYPES.includes(type)) return { attemptId: ATTEMPT, ownershipEntryId: OWNERSHIP_ENTRY };
  return {};
}

/** The entity a request of the type names. */
function entityFor(type) {
  if (type.startsWith('system_')) return { entityType: 'system', entityId: 'sla.scan' };
  if (type.startsWith('sla_configuration_request_')) return { entityType: 'sla_configuration_request', entityId: SCR_ID };
  if (type.startsWith('breach_category_change_set_')) {
    return { entityType: 'breach_category_change_set', entityId: BCS_ID };
  }
  if (type.startsWith('recurrence_')) return { entityType: 'recurrence_case', entityId: CASE_ID };
  return { entityType: 'evaluation', entityId: 'EV-1040' };
}

/** The occurrenceRef form the Type Catalog gives the type. */
function occurrenceRefFor(type) {
  if (type === 'evaluation_submitted' || type === 'evaluation_resubmitted') return VERSION;
  if (type === 'evaluation_draft_deleted') return `deleted@${DELETED_AT}`;
  if (type === 'evaluation_restored') return `restore@${DELETED_AT}`;
  if (WORKFLOW_TYPES.includes(type)) return HISTORY_ENTRY;
  if (THRESHOLD_TYPES.includes(type)) return ATTEMPT;
  if (type === 'sla_missing_owner') return `${ATTEMPT}#${OWNERSHIP_ENTRY}#${MISSING_OWNER_SINCE}`;
  if (type === 'sla_owner_reassigned') return `${ATTEMPT}#${OWNERSHIP_ENTRY}`;
  if (type.startsWith('recurrence_')) return CASE_ENTRY;
  if (type.startsWith('system_')) return 'sla.scan:2026-10-06';
  const status = GOVERNANCE_STATUSES.find((s) => type.endsWith(`_${s}`));
  return `${entityFor(type).entityId}:${status}`;
}

/** The actor a producer supplies for the type: null for jobs, scans and system effects. */
function actorFor(type) {
  if (WORKFLOW_TYPES.includes(type) || type === 'sla_owner_reassigned') return QA_LEAD_USER;
  if (GOVERNANCE_TYPES.includes(type)) return ADMIN_USER;
  return null;
}

/** A valid `notify` request of the type. */
function notifyRequest(type, overrides = {}) {
  return {
    kind: 'notify',
    type,
    entity: entityFor(type),
    programCode: type.startsWith('system_') ? null : 'HAVEN',
    occurrenceRef: occurrenceRefFor(type),
    actorUserId: actorFor(type),
    causedByUserId: null,
    context: contextFor(type),
    ...overrides,
  };
}

function without(object, key) {
  const copy = { ...object };
  delete copy[key];
  return copy;
}

describe('notify requests', () => {
  // @spec NOTIF-REQ-001
  it('accepts a notify request carrying type, entity, programCode, occurrenceRef, actorUserId, causedByUserId and context', () => {
    const request = notifyRequest('evaluation_returned_for_rework');
    const result = validate(notificationRequestSchema, request);
    expect(result.ok).toBe(true);
    expect(result.fields).toEqual({});
    expect(result.value).toEqual({
      kind: 'notify',
      type: 'evaluation_returned_for_rework',
      entity: { entityType: 'evaluation', entityId: 'EV-1040' },
      programCode: 'HAVEN',
      occurrenceRef: HISTORY_ENTRY,
      actorUserId: QA_LEAD_USER,
      causedByUserId: null,
      context: {},
    });
  });

  // @spec NOTIF-REQ-001, NOTIF-VAL-010
  it.each(ALL_TYPES)('accepts a %s request with its declared context', (type) => {
    const request = notifyRequest(type);
    const result = validate(notificationRequestSchema, request);
    expect(result.ok).toBe(true);
    expect(result.value).toEqual(request);
  });

  // @spec NOTIF-REQ-001
  it('accepts a scheduled activation request whose causedByUserId names the approving Administrator', () => {
    const request = notifyRequest('sla_configuration_request_activated', { actorUserId: null, causedByUserId: ADMIN_USER });
    expect(validate(notificationRequestSchema, request).ok).toBe(true);
  });

  // @spec NOTIF-REQ-001
  it.each(['type', 'entity', 'programCode', 'occurrenceRef', 'actorUserId', 'causedByUserId', 'context'])(
    'rejects a notify request without %s',
    (key) => {
      const result = validate(notificationRequestSchema, without(notifyRequest('evaluation_returned_for_rework'), key));
      expect(result.ok).toBe(false);
      expect(result.value).toBeUndefined();
    },
  );

  // @spec NOTIF-REQ-003
  it.each([
    ['recipientUserId', QAS_USER],
    ['recipientUserIds', [QAS_USER]],
    ['recipients', [QAS_USER]],
    ['recipientName', 'Jordan Lee'],
    ['actorName', 'Jordan Lee'],
    ['reason', 'Score on L3 needs another look.'],
    ['comment', 'Please review today.'],
    ['title', 'EV-1040 returned for rework'],
    ['message', 'EV-1040 returned for rework'],
  ])('has no %s field: a notify request carrying it is invalid', (key, value) => {
    const request = { ...notifyRequest('evaluation_returned_for_rework'), [key]: value };
    const result = validate(notificationRequestSchema, request);
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
  });

  // @spec NOTIF-REQ-003, NOTIF-VAL-005
  it('carries no free text in context: a reason in the context of evaluation_reopened is invalid', () => {
    const request = notifyRequest('evaluation_reopened', {
      context: { destination: 'qas_rework', reason: 'Reopened after a calibration session.' },
    });
    expect(validate(notificationRequestSchema, request).ok).toBe(false);
  });

  // @spec NOTIF-VAL-001
  it.each(['evaluation_approved', 'calibration_assigned', 'Evaluation returned for rework', ''])(
    'rejects a notify request whose type %j is not a catalog key',
    (type) => {
      const request = notifyRequest('evaluation_closed_not_escalated', { type });
      const result = validate(notificationRequestSchema, request);
      expect(result.ok).toBe(false);
      expect(result.value).toBeUndefined();
    },
  );
});

describe('context schemas', () => {
  // @spec NOTIF-VAL-010
  it('accepts evaluation_reopened with destination qas_rework or qa_lead_review', () => {
    for (const destination of ['qas_rework', 'qa_lead_review']) {
      const request = notifyRequest('evaluation_reopened', { context: { destination } });
      expect(validate(notificationRequestSchema, request).ok).toBe(true);
    }
  });

  // @spec NOTIF-VAL-005, NOTIF-VAL-010
  it.each([
    ['evaluation_reopened', 'destination'],
    ...THRESHOLD_TYPES.map((type) => [type, 'attemptId']),
    ...OWNERSHIP_TYPES.flatMap((type) => [
      [type, 'attemptId'],
      [type, 'ownershipEntryId'],
    ]),
  ])('rejects %s whose context lacks %s', (type, key) => {
    const request = notifyRequest(type, { context: without(contextFor(type), key) });
    expect(validate(notificationRequestSchema, request).ok).toBe(false);
  });

  // @spec NOTIF-VAL-005, NOTIF-VAL-010
  it.each([
    ['evaluation_reopened', 'destination'],
    ...THRESHOLD_TYPES.map((type) => [type, 'attemptId']),
    ...OWNERSHIP_TYPES.flatMap((type) => [
      [type, 'attemptId'],
      [type, 'ownershipEntryId'],
    ]),
  ])('rejects %s whose context sets %s to null', (type, key) => {
    const request = notifyRequest(type, { context: { ...contextFor(type), [key]: null } });
    expect(validate(notificationRequestSchema, request).ok).toBe(false);
  });

  // @spec NOTIF-VAL-005, NOTIF-VAL-010
  it.each([
    ['evaluation_reopened', { destination: 'qas_rework', attemptId: ATTEMPT }],
    ['sla_due_soon', { attemptId: ATTEMPT, ownershipEntryId: OWNERSHIP_ENTRY }],
    ['sla_overdue', { attemptId: ATTEMPT, stageType: 'ops_coaching' }],
    ['sla_overdue_follow_up', { attemptId: ATTEMPT, ownerUserId: OPS_USER }],
    ['sla_missing_owner', { attemptId: ATTEMPT, ownershipEntryId: OWNERSHIP_ENTRY, missingOwnerReason: 'user_inactive' }],
    ['sla_owner_reassigned', { attemptId: ATTEMPT, ownershipEntryId: OWNERSHIP_ENTRY, previousOwnerUserId: OPS_USER }],
  ])('rejects %s whose context carries an undeclared key', (type, context) => {
    expect(validate(notificationRequestSchema, notifyRequest(type, { context })).ok).toBe(false);
  });

  // @spec NOTIF-VAL-005, NOTIF-VAL-010
  it.each(EMPTY_CONTEXT_TYPES)('rejects %s with any context key, since its context declares none', (type) => {
    expect(validate(notificationRequestSchema, notifyRequest(type, { context: { attemptId: ATTEMPT } })).ok).toBe(false);
    expect(
      validate(notificationRequestSchema, notifyRequest(type, { context: { destination: 'qas_rework' } })).ok,
    ).toBe(false);
  });

  // @spec NOTIF-VAL-010
  it('rejects a threshold context that carries the ownership entry, and an ownership context that carries only the attempt', () => {
    const threshold = notifyRequest('sla_overdue', { context: { attemptId: ATTEMPT, ownershipEntryId: OWNERSHIP_ENTRY } });
    const ownership = notifyRequest('sla_missing_owner', { context: { attemptId: ATTEMPT } });
    expect(validate(notificationRequestSchema, threshold).ok).toBe(false);
    expect(validate(notificationRequestSchema, ownership).ok).toBe(false);
  });
});

describe('recheck requests', () => {
  // @spec NOTIF-REQ-002
  it('accepts a recheck by entity', () => {
    const request = { kind: 'recheck', entity: { entityType: 'evaluation', entityId: 'EV-1040' } };
    const result = validate(notificationRequestSchema, request);
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ kind: 'recheck', entity: { entityType: 'evaluation', entityId: 'EV-1040' } });
  });

  // @spec NOTIF-REQ-002
  it('accepts a recheck by recipient', () => {
    const result = validate(notificationRequestSchema, { kind: 'recheck', recipientUserId: OPS_USER });
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ kind: 'recheck', recipientUserId: OPS_USER });
  });

  // @spec NOTIF-REQ-002
  it('accepts a recheck naming a recurrence case and one naming a system job', () => {
    expect(
      validate(notificationRequestSchema, { kind: 'recheck', entity: { entityType: 'recurrence_case', entityId: CASE_ID } })
        .ok,
    ).toBe(true);
    expect(
      validate(notificationRequestSchema, { kind: 'recheck', entity: { entityType: 'system', entityId: 'sla.scan' } }).ok,
    ).toBe(true);
  });

  // @spec NOTIF-VAL-011, NOTIF-REQ-002
  it('rejects a recheck carrying both entity and recipientUserId', () => {
    const request = {
      kind: 'recheck',
      entity: { entityType: 'evaluation', entityId: 'EV-1040' },
      recipientUserId: OPS_USER,
    };
    const result = validate(notificationRequestSchema, request);
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
  });

  // @spec NOTIF-VAL-011, NOTIF-REQ-002
  it('rejects a recheck carrying neither entity nor recipientUserId', () => {
    const result = validate(notificationRequestSchema, { kind: 'recheck' });
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
  });
});

describe('request kind', () => {
  // @spec NOTIF-VAL-009
  it.each(['notify_all', 'delete', 'Notify', 'RECHECK', '', null])('rejects a request of kind %j', (kind) => {
    const notifyShaped = { ...notifyRequest('evaluation_closed_not_escalated'), kind };
    const recheckShaped = { kind, entity: { entityType: 'evaluation', entityId: 'EV-1040' } };
    expect(validate(notificationRequestSchema, notifyShaped).ok).toBe(false);
    expect(validate(notificationRequestSchema, recheckShaped).ok).toBe(false);
  });

  // @spec NOTIF-VAL-009
  it('rejects a request with no kind', () => {
    const request = without(notifyRequest('evaluation_closed_not_escalated'), 'kind');
    expect(validate(notificationRequestSchema, request).ok).toBe(false);
  });
});

describe('params', () => {
  /** Every closed-set key with a valid value. */
  const FULL_PARAMS = Object.freeze({
    evaluationId: 'EV-1040',
    stageType: 'ops_coaching',
    severity: 'high',
    classification: 'meets_standard',
    destination: 'qas_rework',
    careNavigatorId: CARE_NAVIGATOR,
    careNavigatorNameSnapshot: 'Test CN One',
    flagCode: 'RF-04',
    requiredActionKey: 'targeted_coaching',
    count: 3,
    dueAtIso: '2026-10-06T19:00:00.000Z',
    timezone: 'America/New_York',
    ownerUserId: OPS_USER,
    ownerRole: 'ops_personnel',
    ownerNameSnapshot: 'Jordan Lee',
    liveState: 'overdue',
    requestKind: 'sla_configuration_request',
    status: 'pending_approval',
    subject: 'sla_config',
    jobName: 'sla.scan',
  });

  // @spec NOTIF-MODEL-018, NOTIF-MODEL-020
  it('accepts all 20 closed-set keys holding keys, IDs, an integer count, an ISO due time, an IANA timezone and two name snapshots', () => {
    expect(Object.keys(FULL_PARAMS)).toHaveLength(20);
    const result = validate(notificationParamsSchema, { ...FULL_PARAMS });
    expect(result.ok).toBe(true);
    expect(result.fields).toEqual({});
    expect(result.value).toEqual(FULL_PARAMS);
  });

  // @spec NOTIF-MODEL-018
  it('accepts empty params', () => {
    expect(validate(notificationParamsSchema, {})).toEqual({ ok: true, value: {}, fields: {} });
  });

  // @spec NOTIF-MODEL-018
  it.each([
    ['reason', 'Score on L3 needs another look.'],
    ['comment', 'Please review today.'],
    ['title', 'EV-1040 returned for rework'],
    ['message', 'Overdue'],
    ['missingOwnerReason', 'user_inactive'],
    ['mrn', '****1234'],
    ['patientName', 'Test Patient'],
    ['recipientUserId', QAS_USER],
    ['attemptId', ATTEMPT],
  ])('rejects the key %s, which is outside the closed set', (key, value) => {
    const result = validate(notificationParamsSchema, { evaluationId: 'EV-1040', [key]: value });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual([key]);
  });

  // @spec NOTIF-MODEL-020
  it.each([
    ['stageType', 'QA Lead Review'],
    ['severity', 'High'],
    ['classification', 'Meets Standard'],
    ['destination', 'QAS Rework'],
    ['requiredActionKey', 'Targeted coaching'],
    ['ownerRole', 'QA Lead'],
    ['liveState', 'already overdue'],
    ['requestKind', 'Change the deadline please'],
    ['status', 'Pending approval'],
  ])('rejects display text in the key-typed field %s', (key, value) => {
    const result = validate(notificationParamsSchema, { [key]: value });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual([key]);
  });

  // @spec NOTIF-MODEL-020
  it.each([
    ['evaluationId', 'evaluation 1040'],
    ['careNavigatorId', 'Test CN One'],
    ['ownerUserId', 'Jordan Lee'],
  ])('rejects a name in the ID field %s', (key, value) => {
    const result = validate(notificationParamsSchema, { [key]: value });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual([key]);
  });

  // @spec NOTIF-MODEL-020
  it.each([2.5, '3', 'three'])('rejects count %j, which is not an integer', (count) => {
    const result = validate(notificationParamsSchema, { count });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['count']);
  });

  // @spec NOTIF-MODEL-020
  it.each(['tomorrow at 3:00 PM', '2026-10-06 3:00 PM', '10/06/2026'])('rejects dueAtIso %j, which is not ISO 8601', (dueAtIso) => {
    const result = validate(notificationParamsSchema, { dueAtIso });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['dueAtIso']);
  });

  // @spec NOTIF-MODEL-020
  it('accepts IANA timezone identifiers and rejects a zone written as text', () => {
    expect(validate(notificationParamsSchema, { timezone: 'America/Chicago' }).ok).toBe(true);
    expect(validate(notificationParamsSchema, { timezone: 'America/Los_Angeles' }).ok).toBe(true);
    const result = validate(notificationParamsSchema, { timezone: 'Eastern Time' });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['timezone']);
  });

  // @spec NOTIF-MODEL-020
  it('accepts a role-pool escalation with ownerUserId and ownerNameSnapshot null and ownerRole set', () => {
    const params = {
      evaluationId: 'EV-1040',
      stageType: 'qa_lead_review',
      dueAtIso: '2026-10-06T19:00:00.000Z',
      timezone: 'America/New_York',
      ownerUserId: null,
      ownerRole: 'qa_lead',
      ownerNameSnapshot: null,
    };
    const result = validate(notificationParamsSchema, params);
    expect(result.ok).toBe(true);
    expect(result.value).toEqual(params);
  });

  // @spec NOTIF-MODEL-020
  it.each([
    ['careNavigatorNameSnapshot', ''],
    ['careNavigatorNameSnapshot', 'Test CN\nOne'],
    ['careNavigatorNameSnapshot', 'C'.repeat(201)],
    ['ownerNameSnapshot', ''],
    ['ownerNameSnapshot', 'Jordan\r\nLee'],
    ['ownerNameSnapshot', 'J'.repeat(201)],
  ])('rejects %s %j, which is not a single line of 1 to 200 characters', (key, value) => {
    const result = validate(notificationParamsSchema, { [key]: value });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual([key]);
  });

  // @spec NOTIF-MODEL-020
  it('accepts name snapshots of 1 and 200 characters', () => {
    expect(validate(notificationParamsSchema, { careNavigatorNameSnapshot: 'C', ownerNameSnapshot: 'J'.repeat(200) }).ok).toBe(true);
  });

  // @spec NOTIF-MODEL-020
  it('rejects a sentence in jobName', () => {
    const result = validate(notificationParamsSchema, { jobName: 'The scan job failed three times' });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['jobName']);
  });
});

describe('notification record', () => {
  /** A Program Ops Lead's escalation on an overdue ops_coaching attempt, written by sla.scan. */
  function escalationRecord(overrides = {}) {
    return {
      id: NOTIFICATION_ID,
      version: 1,
      createdAtIso: NOW,
      createdByUserId: null,
      updatedAtIso: NOW,
      updatedByUserId: null,
      recipientUserId: OPS_LEAD_USER,
      type: 'sla_overdue',
      category: 'sla',
      priority: 'escalation',
      params: {
        evaluationId: 'EV-1040',
        stageType: 'ops_coaching',
        dueAtIso: '2026-10-06T19:00:00.000Z',
        timezone: 'America/New_York',
        ownerUserId: OPS_USER,
        ownerRole: 'ops_personnel',
        ownerNameSnapshot: 'Jordan Lee',
      },
      link: { entityType: 'evaluation', entityId: 'EV-1040', focus: 'sla' },
      programCode: 'HAVEN',
      groupKey: 'evaluation:EV-1040',
      actorUserId: null,
      causedByUserId: null,
      sourceRequestId: null,
      sourceJobName: 'sla.scan',
      deduplicationKey: `sla_overdue|EV-1040|${ATTEMPT}|${OPS_LEAD_USER}`,
      workKey: `attempt:${ATTEMPT}`,
      workClosedAtIso: null,
      workClosedReason: null,
      readAtIso: null,
      ...overrides,
    };
  }

  /** The stage owner's own action item on the same overdue attempt. */
  const ACTION_RECORD = escalationRecord({
    recipientUserId: OPS_USER,
    priority: 'action',
    params: { evaluationId: 'EV-1040', stageType: 'ops_coaching', dueAtIso: '2026-10-06T19:00:00.000Z', timezone: 'America/New_York' },
    deduplicationKey: `sla_overdue|EV-1040|${ATTEMPT}|${OPS_USER}`,
  });

  /** The authoring QAS's outcome notice, written by the QA Lead's action. */
  const INFO_RECORD = escalationRecord({
    recipientUserId: QAS_USER,
    type: 'evaluation_closed_not_escalated',
    category: 'workflow',
    priority: 'info',
    params: { evaluationId: 'EV-1040' },
    link: { entityType: 'evaluation', entityId: 'EV-1040', focus: 'summary' },
    actorUserId: QA_LEAD_USER,
    createdByUserId: QA_LEAD_USER,
    updatedByUserId: QA_LEAD_USER,
    sourceRequestId: REQUEST_ID,
    sourceJobName: null,
    deduplicationKey: `evaluation_closed_not_escalated|EV-1040|${HISTORY_ENTRY}|${QAS_USER}`,
    workKey: null,
  });

  const RECURRENCE_RECORD = escalationRecord({
    recipientUserId: QA_LEAD_USER,
    type: 'recurrence_case_opened',
    category: 'recurrence',
    priority: 'action',
    params: { careNavigatorId: CARE_NAVIGATOR, careNavigatorNameSnapshot: 'Test CN One', flagCode: 'RF-04', requiredActionKey: 'targeted_coaching' },
    link: { entityType: 'recurrence_case', entityId: CASE_ID, focus: null },
    groupKey: `recurrence_case:${CASE_ID}`,
    sourceJobName: 'recurrence.reconcile',
    deduplicationKey: `recurrence_case_opened|${CASE_ID}|${CASE_ENTRY}|${QA_LEAD_USER}`,
    workKey: `recurrence_case:${CASE_ID}:1`,
  });

  const GOVERNANCE_RECORD = escalationRecord({
    recipientUserId: ADMIN_USER,
    type: 'sla_configuration_request_pending_approval',
    category: 'governance',
    priority: 'action',
    params: { status: 'pending_approval' },
    link: { entityType: 'sla_configuration_request', entityId: SCR_ID, focus: null },
    groupKey: `sla_configuration_request:${SCR_ID}`,
    actorUserId: QA_LEAD_USER,
    createdByUserId: QA_LEAD_USER,
    updatedByUserId: QA_LEAD_USER,
    sourceRequestId: REQUEST_ID,
    sourceJobName: null,
    deduplicationKey: `sla_configuration_request_pending_approval|${SCR_ID}|${SCR_ID}:pending_approval|${ADMIN_USER}`,
    workKey: `sla_configuration_request:${SCR_ID}:pending_approval`,
  });

  const SYSTEM_RECORD = escalationRecord({
    recipientUserId: ADMIN_USER,
    type: 'system_job_failing',
    category: 'system',
    priority: 'action',
    params: { jobName: 'sla.scan' },
    link: { entityType: 'system', entityId: 'sla.scan', focus: 'sla.scan' },
    programCode: null,
    groupKey: 'system:sla.scan',
    sourceJobName: 'sla.scan',
    deduplicationKey: `system_job_failing|sla.scan|sla.scan:2026-10-06|${ADMIN_USER}`,
    workKey: 'job:sla.scan',
  });

  // @spec NOTIF-MODEL-004, NOTIF-MODEL-005, NOTIF-MODEL-006, NOTIF-LINK-001
  it('accepts an escalation record with a catalog type, its category, a priority key and an entity-reference link', () => {
    const record = escalationRecord();
    const result = validate(notificationRecordSchema, record);
    expect(result.ok).toBe(true);
    expect(result.fields).toEqual({});
    expect(result.value).toEqual(record);
  });

  // @spec NOTIF-MODEL-005
  it.each([
    ['workflow', INFO_RECORD],
    ['sla', escalationRecord()],
    ['recurrence', RECURRENCE_RECORD],
    ['governance', GOVERNANCE_RECORD],
    ['system', SYSTEM_RECORD],
  ])('accepts a record in category %s', (category, record) => {
    expect(record.category).toBe(category);
    const result = validate(notificationRecordSchema, record);
    expect(result.ok).toBe(true);
    expect(result.value).toEqual(record);
  });

  // @spec NOTIF-MODEL-006
  it.each([
    ['action', ACTION_RECORD],
    ['escalation', escalationRecord()],
    ['info', INFO_RECORD],
  ])('accepts a record with priority %s', (priority, record) => {
    expect(record.priority).toBe(priority);
    expect(validate(notificationRecordSchema, record).ok).toBe(true);
  });

  // @spec NOTIF-MODEL-005
  it.each(['billing', 'Workflow', 'calibration'])('rejects category %j at the category path', (category) => {
    const result = validate(notificationRecordSchema, escalationRecord({ category }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('category');
  });

  // @spec NOTIF-MODEL-006
  it.each(['urgent', 'Action', 'warning'])('rejects priority %j at the priority path', (priority) => {
    const result = validate(notificationRecordSchema, escalationRecord({ priority }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('priority');
  });

  // @spec NOTIF-MODEL-004
  it.each(['evaluation_approved', 'Overdue', 'sla_late'])('rejects type %j, which is not a catalog key, at the type path', (type) => {
    const result = validate(notificationRecordSchema, escalationRecord({ type }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('type');
  });

  // @spec NOTIF-MODEL-018, NOTIF-MODEL-020
  it('rejects a free-text key in params at params.<key>', () => {
    const record = escalationRecord({
      params: { ...escalationRecord().params, reason: 'Coach was out sick.' },
    });
    const result = validate(notificationRecordSchema, record);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('params.reason');
  });

  // @spec NOTIF-MODEL-020
  it('rejects display text in a key-typed params field at params.<key>', () => {
    const record = escalationRecord({
      params: { ...escalationRecord().params, ownerRole: 'Operational Personnel' },
    });
    const result = validate(notificationRecordSchema, record);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('params.ownerRole');
  });

  // @spec NOTIF-LINK-001
  it.each(['#/evaluations/EV-1040?focus=sla', '/evaluations/EV-1040', 'http://localhost:5173/#/evaluations/EV-1040'])(
    'rejects the URL string %j as a link',
    (link) => {
      const result = validate(notificationRecordSchema, escalationRecord({ link }));
      expect(result.ok).toBe(false);
      expect(Object.keys(result.fields)).toContain('link');
    },
  );

  // @spec NOTIF-LINK-001
  it('rejects a url key inside the link entity reference', () => {
    const link = { entityType: 'evaluation', entityId: 'EV-1040', focus: 'sla', url: '#/evaluations/EV-1040' };
    const result = validate(notificationRecordSchema, escalationRecord({ link }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('link.url');
  });

  // @spec NOTIF-LINK-001, NOTIF-LINK-014
  it('accepts a link with focus null for a recurrence case', () => {
    const result = validate(notificationRecordSchema, RECURRENCE_RECORD);
    expect(result.ok).toBe(true);
    expect(result.value.link).toEqual({ entityType: 'recurrence_case', entityId: CASE_ID, focus: null });
  });

  // Builder additions (sub-slice 2g, build contract "B1:
  // src/domain/schemas/notification.js"): the cross-field rules of the record.

  // @spec NOTIF-MODEL-028
  it('rejects a category that is not the category of the type at the category path', () => {
    const result = validate(notificationRecordSchema, escalationRecord({ category: 'workflow' }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['category']);
  });

  // @spec NOTIF-MODEL-019
  it('rejects a params key the type declares only for another priority at params.<key>', () => {
    const result = validate(notificationRecordSchema, { ...ACTION_RECORD, params: { ...ACTION_RECORD.params, ownerRole: 'ops_personnel' } });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['params.ownerRole']);
  });

  // @spec NOTIF-MODEL-013
  it('rejects a work key on an info notification', () => {
    const result = validate(notificationRecordSchema, { ...INFO_RECORD, workKey: `attempt:${ATTEMPT}` });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['workKey']);
  });

  // @spec NOTIF-MODEL-031
  it('rejects a record with both or neither of sourceRequestId and sourceJobName', () => {
    expect(validate(notificationRecordSchema, escalationRecord({ sourceRequestId: REQUEST_ID })).ok).toBe(false);
    expect(validate(notificationRecordSchema, escalationRecord({ sourceJobName: null })).ok).toBe(false);
  });
});

describe('ledger row', () => {
  function ledgerRow(overrides = {}) {
    return {
      id: `NLG-${testUlid(81)}`,
      version: 1,
      createdAtIso: NOW,
      createdByUserId: null,
      updatedAtIso: NOW,
      updatedByUserId: null,
      deduplicationKey: `sla_overdue|EV-1040|${ATTEMPT}|#stale_event`,
      type: 'sla_overdue',
      category: 'sla',
      outcome: 'stale_event',
      recipientUserId: null,
      notificationId: null,
      entityType: 'evaluation',
      entityId: 'EV-1040',
      programCode: 'HAVEN',
      occurrenceRef: ATTEMPT,
      attemptId: ATTEMPT,
      actorUserId: null,
      causedByUserId: null,
      sourceRequestId: null,
      sourceJobName: 'sla.scan',
      reason: 'attempt_not_open',
      ...overrides,
    };
  }

  // @spec NOTIF-LEDGER-004, NOTIF-LEDGER-005, NOTIF-LEDGER-006
  it('accepts a stale_event, a no_recipient and a delivered row with the reason of their outcome', () => {
    expect(validate(notificationLedgerRecordSchema, ledgerRow()).ok).toBe(true);
    const noRecipient = ledgerRow({ outcome: 'no_recipient', reason: 'no_eligible_recipient', deduplicationKey: `sla_overdue|EV-1040|${ATTEMPT}|#no_recipient` });
    expect(validate(notificationLedgerRecordSchema, noRecipient).ok).toBe(true);
    const delivered = ledgerRow({
      outcome: 'delivered',
      reason: null,
      recipientUserId: OPS_USER,
      notificationId: NOTIFICATION_ID,
      deduplicationKey: `sla_overdue|EV-1040|${ATTEMPT}|${OPS_USER}`,
    });
    expect(validate(notificationLedgerRecordSchema, delivered).ok).toBe(true);
  });

  // @spec NOTIF-LEDGER-006
  it.each([
    ['stale_event', 'no_eligible_recipient'],
    ['stale_event', null],
    ['no_recipient', 'attempt_not_open'],
    ['stale_event', 'The attempt is no longer open.'],
  ])('rejects a %s row with reason %j at the reason path', (outcome, reason) => {
    const result = validate(notificationLedgerRecordSchema, ledgerRow({ outcome, reason }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['reason']);
  });

  // @spec NOTIF-LEDGER-005
  it('rejects a suppressed row naming a recipient and a delivered row without one', () => {
    expect(validate(notificationLedgerRecordSchema, ledgerRow({ recipientUserId: OPS_USER })).ok).toBe(false);
    const delivered = ledgerRow({ outcome: 'delivered', reason: null, notificationId: NOTIFICATION_ID });
    expect(Object.keys(validate(notificationLedgerRecordSchema, delivered).fields)).toEqual(['recipientUserId']);
  });
});

describe('markRead body', () => {
  // @spec NOTIF-API-010
  it('accepts only baseVersion, an integer of at least 1', () => {
    expect(validate(markReadSchema, { baseVersion: 2 })).toEqual({ ok: true, value: { baseVersion: 2 }, fields: {} });
    expect(Object.keys(validate(markReadSchema, { baseVersion: 2, recipientUserId: QAS_USER }).fields)).toEqual(['recipientUserId']);
    expect(validate(markReadSchema, { baseVersion: 0 }).ok).toBe(false);
    expect(validate(markReadSchema, {}).ok).toBe(false);
  });
});
