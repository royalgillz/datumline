// NOTIF's zod schemas (notifications design: Notification request, Data
// Model, Work Items, Deep Links, Code Modules), checked through DATA's
// `validate(schema, value)` wrapper. Every object schema is strict, so an
// unknown key is a failing path of its own.
//
// - `notificationRequestSchema`: one request queued with
//   `tx.requestNotifications`, of kind `notify` or `recheck`. The cross-record
//   checks (entity exists, program matches, `occurrenceRef` resolves, episode
//   marker) belong to the notify pipeline, not to this schema.
// - `notificationParamsSchema`: the closed params key set with its value types.
// - `notificationRecordSchema`, `notificationLedgerRecordSchema`,
//   `outboxRecordSchema`: the stored records of `notifications`,
//   `notificationLedger` and `outbox`.
// - `markReadSchema`: the body of the `markRead` record action.
// - `markAllReadRequest` and `notificationSummaryRequest`: the bodies of the
//   `markAllRead` collection action and the `summary` query (slice 3).
// @spec NOTIF-MODEL-018, NOTIF-MODEL-020, NOTIF-REQ-001, NOTIF-REQ-002, NOTIF-REQ-003, NOTIF-LINK-001
import { z } from 'zod';

import { SEVERITIES, CLASSIFICATION_KEYS, SLA_LIVE_STATES, SLA_STAGE_TYPES } from '../constants.js';
import { ROLE_KEYS } from '../capabilities.js';
import { TIER_KEYS } from '../recurrence.js';
import {
  LEDGER_OUTCOMES,
  LEDGER_REASONS,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_PRIORITIES,
  NOTIFICATION_TYPES,
  WORK_CLOSED_REASONS,
  categoryOf,
  collectionForEntityType,
  contextKeysOf,
  paramKeysFor,
  parseWorkKey,
} from '../notificationRules.js';
import { evaluationId, isoInstant, nullableUserId, prefixedId, programCode, recordSchema, userId } from './envelope.js';
import { isTimeZoneName } from './master-data.js';
import { CONFIGURATION_SUBJECTS } from './sla.js';

const KEY_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
/** `<owner>.<name>`, for example `sla.scan` or `notifications.reconcile-work`. */
const JOB_NAME_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*\.[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;
const FLAG_CODE_RE = /^[A-Z0-9-]{2,16}$/;
const LINE_BREAK_RE = /[\r\n]/;

const key = z.string().regex(KEY_RE, { error: 'Must be a lower_snake_case key.' });
const jobName = z.string().regex(JOB_NAME_RE, { error: 'Must be a job name such as sla.scan.' });
const nameSnapshot = z
  .string()
  .min(1)
  .max(200)
  .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' });
const nonEmpty = z.string().min(1);
const entityType = z.string().refine((type) => collectionForEntityType(type) !== null, { error: 'Must be a notification entity type.' });
const entitySchema = z.strictObject({ entityType, entityId: nonEmpty });
const notificationType = z.enum(NOTIFICATION_TYPES);
const nullableString = nonEmpty.nullable();

// ---------------------------------------------------------------------------
// Requests

/** Every context key any type declares; which ones a type takes is checked against `contextKeysOf`. */
const contextSchema = z.strictObject({
  destination: z.enum(['qas_rework', 'qa_lead_review']).optional(),
  attemptId: prefixedId('ATT').optional(),
  ownershipEntryId: prefixedId('OWN').optional(),
});

const notifyRequestSchema = z
  .strictObject({
    kind: z.literal('notify'),
    type: notificationType,
    entity: entitySchema,
    programCode: programCode.nullable(),
    occurrenceRef: nonEmpty,
    actorUserId: nullableUserId,
    causedByUserId: nullableUserId,
    context: contextSchema,
  })
  .superRefine((request, ctx) => {
    const declared = contextKeysOf(request.type);
    for (const name of declared) {
      if (request.context[name] === undefined) ctx.addIssue({ code: 'custom', path: ['context', name], message: 'This field is required.' });
    }
    for (const name of Object.keys(request.context)) {
      if (!declared.includes(name)) ctx.addIssue({ code: 'custom', path: ['context', name], message: 'This field is not allowed.' });
    }
  });

const recheckRequestSchema = z
  .strictObject({ kind: z.literal('recheck'), entity: entitySchema.optional(), recipientUserId: userId.optional() })
  .refine((request) => (request.entity === undefined) !== (request.recipientUserId === undefined), {
    error: 'A recheck names exactly one of entity and recipientUserId.',
  });

/**
 * One notification request, `notify` or `recheck`; any other kind is invalid.
 * @spec NOTIF-REQ-001, NOTIF-REQ-002, NOTIF-REQ-003, NOTIF-VAL-001, NOTIF-VAL-005, NOTIF-VAL-009, NOTIF-VAL-010, NOTIF-VAL-011
 */
export const notificationRequestSchema = z.discriminatedUnion('kind', [notifyRequestSchema, recheckRequestSchema]);

// ---------------------------------------------------------------------------
// Params

/**
 * The closed params key set, every key optional; values are keys, IDs, an integer count, an ISO due time,
 * an IANA timezone and two name snapshots, never free text.
 * @spec NOTIF-MODEL-018, NOTIF-MODEL-020, NOTIF-MODEL-034
 */
export const notificationParamsSchema = z.strictObject({
  evaluationId: evaluationId.optional(),
  stageType: z.enum(SLA_STAGE_TYPES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  classification: z.enum(CLASSIFICATION_KEYS).optional(),
  destination: z.enum(['qas_rework', 'qa_lead_review']).optional(),
  careNavigatorId: prefixedId('CN').optional(),
  careNavigatorNameSnapshot: nameSnapshot.optional(),
  flagCode: z.string().regex(FLAG_CODE_RE, { error: 'Must be a flag code such as RF-04.' }).optional(),
  requiredActionKey: z.enum(TIER_KEYS).optional(),
  count: z.number().int().min(0).optional(),
  dueAtIso: isoInstant.optional(),
  timezone: z.string().refine(isTimeZoneName, { error: 'Must be an IANA time zone such as America/New_York.' }).optional(),
  ownerUserId: nullableUserId.optional(),
  ownerRole: z.enum(ROLE_KEYS).optional(),
  ownerNameSnapshot: nameSnapshot.nullable().optional(),
  liveState: z.enum(SLA_LIVE_STATES).optional(),
  requestKind: key.optional(),
  status: key.optional(),
  subject: z.enum([...CONFIGURATION_SUBJECTS, 'breach_categories']).optional(),
  jobName: jobName.optional(),
});

// ---------------------------------------------------------------------------
// Stored records

/** Exactly one of `sourceRequestId` and `sourceJobName` is set (NOTIF-MODEL-031). */
function checkSource(record, ctx) {
  if ((record.sourceRequestId === null) === (record.sourceJobName === null)) {
    ctx.addIssue({ code: 'custom', path: ['sourceJobName'], message: 'Exactly one of sourceRequestId and sourceJobName is set.' });
  }
}

const linkSchema = z.strictObject({
  entityType,
  entityId: nonEmpty,
  focus: z.union([key, jobName]).nullable(),
});

/**
 * The stored `notifications` record: DATA's envelope plus exactly the NOTIF-MODEL-003 fields.
 * @spec NOTIF-MODEL-004, NOTIF-MODEL-005, NOTIF-MODEL-006, NOTIF-MODEL-013, NOTIF-MODEL-019, NOTIF-MODEL-028, NOTIF-MODEL-031, NOTIF-LINK-001
 */
export const notificationRecordSchema = recordSchema(
  {
    recipientUserId: userId,
    type: notificationType,
    category: z.enum(NOTIFICATION_CATEGORIES),
    priority: z.enum(NOTIFICATION_PRIORITIES),
    params: notificationParamsSchema,
    link: linkSchema,
    programCode: programCode.nullable(),
    groupKey: nonEmpty,
    actorUserId: nullableUserId,
    causedByUserId: nullableUserId,
    sourceRequestId: nullableString,
    sourceJobName: jobName.nullable(),
    deduplicationKey: nonEmpty,
    workKey: z.string().refine((workKey) => parseWorkKey(workKey) !== null, { error: 'Must be a work key.' }).nullable(),
    workClosedAtIso: isoInstant.nullable(),
    workClosedReason: z.enum(WORK_CLOSED_REASONS).nullable(),
    readAtIso: isoInstant.nullable(),
  },
  { id: prefixedId('NOTIF') },
).superRefine((record, ctx) => {
  if (record.category !== categoryOf(record.type)) {
    ctx.addIssue({ code: 'custom', path: ['category'], message: 'Must be the category of the notification type.' });
  }
  if (record.priority === 'info' && record.workKey !== null) {
    ctx.addIssue({ code: 'custom', path: ['workKey'], message: 'An info notification has no work key.' });
  }
  const allowed = paramKeysFor(record.type, record.priority);
  for (const name of Object.keys(record.params)) {
    if (!allowed.includes(name)) ctx.addIssue({ code: 'custom', path: ['params', name], message: 'This type and priority do not declare this key.' });
  }
  checkSource(record, ctx);
});

/**
 * The stored ledger row: `reason` is a key of `LEDGER_REASONS[outcome]`, null on `delivered`; the recipient and
 * notification are set on `delivered` only.
 * @spec NOTIF-LEDGER-004, NOTIF-LEDGER-005, NOTIF-LEDGER-006, NOTIF-MODEL-031
 */
export const notificationLedgerRecordSchema = recordSchema(
  {
    deduplicationKey: nonEmpty,
    type: notificationType,
    category: z.enum(NOTIFICATION_CATEGORIES),
    outcome: z.enum(LEDGER_OUTCOMES),
    recipientUserId: nullableUserId,
    notificationId: prefixedId('NOTIF').nullable(),
    entityType,
    entityId: nonEmpty,
    programCode: programCode.nullable(),
    occurrenceRef: nonEmpty,
    attemptId: prefixedId('ATT').nullable(),
    actorUserId: nullableUserId,
    causedByUserId: nullableUserId,
    sourceRequestId: nullableString,
    sourceJobName: jobName.nullable(),
    reason: key.nullable(),
  },
  { id: prefixedId('NLG') },
).superRefine((row, ctx) => {
  const delivered = row.outcome === 'delivered';
  const reasonOk = delivered ? row.reason === null : (LEDGER_REASONS[row.outcome] ?? []).includes(row.reason);
  if (!reasonOk) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Must be a reason key of the outcome, or null when delivered.' });
  for (const name of ['recipientUserId', 'notificationId']) {
    if ((row[name] !== null) !== delivered) ctx.addIssue({ code: 'custom', path: [name], message: 'Set on delivered rows only.' });
  }
  if (row.category !== categoryOf(row.type)) {
    ctx.addIssue({ code: 'custom', path: ['category'], message: 'Must be the category of the notification type.' });
  }
  checkSource(row, ctx);
});

/** The stored outbox entry; unused in the pilot (no channel enabled) but registered. */
export const outboxRecordSchema = recordSchema(
  {
    notificationId: prefixedId('NOTIF'),
    recipientUserId: userId,
    channel: z.enum(['email_smtp', 'email_graph', 'teams_workflow']),
    status: z.enum(['pending', 'sending', 'sent', 'failed', 'dead', 'skipped']),
    attempts: z.number().int().min(0),
    nextAttemptAtIso: isoInstant.nullable(),
    lastError: z.string().nullable(),
    skipReason: key.nullable(),
    sentAtIso: isoInstant.nullable(),
    providerMessageId: z.string().nullable(),
  },
  { id: prefixedId('OBX') },
);

/** The `markRead` body: only `baseVersion`; a `recipientUserId` or any other key is invalid. */
export const markReadSchema = z.strictObject({ baseVersion: z.number().int().min(1) });

/**
 * The `markAllRead` body: the newest notification the client has shown, the ID watermark; a
 * `recipientUserId` or any other key is invalid.
 * @spec NOTIF-API-001, NOTIF-API-012, NOTIF-ERR-006
 */
export const markAllReadRequest = z.strictObject({ upToNotificationId: prefixedId('NOTIF') });

/**
 * The bell summary query body: `{}` only; naming a recipient is invalid.
 * @spec NOTIF-API-001, NOTIF-API-009
 */
export const notificationSummaryRequest = z.strictObject({});
