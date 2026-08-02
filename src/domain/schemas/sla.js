// SLA's zod schemas (SLA design: Store Collections, Program Business
// Calendar, Allowances and Alert Thresholds, Breach Category Governance, and
// Code modules: `src/domain/schemas/sla.js`, written with zod 4.6.7 and
// checked through DATA's `validate(schema, value)` wrapper).
//
// Sub-slice 2c part:
// - the SLA key sets: stage types, severity keys (least to most severe),
//   calendar timezones, working-day keys and breach category kinds;
// - the value schemas: `calendarValueSchema` (the calendar fields a
//   configuration request proposes) and `slaConfigValueSchema`
//   (`{ allowancesBusinessHours, alertPolicy }`);
// - the record schemas of the three collections `initializeProgramSla`
//   writes: `programCalendarRecordSchema`, `programSlaConfigRecordSchema` and
//   `breachCategoryRecordSchema`.
// Sub-slice 2d part:
// - the attempt key sets (start bases, closure kinds and reasons, stored
//   outcomes, breach documentation statuses, missing-owner reasons);
// - `slaAttemptSchema` (one element of `evaluation.slaAttempts[]`, with the
//   ownership entry of the Owner model) and `isClosedAttempt`, EVAL's
//   `immutableElements` predicate for `slaAttempts`;
// - the record schemas of `slaOwnerEpisodes`, `slaConfigurationRequests`,
//   `breachCategoryChangeSets` and `slaConfigurationHistory`.
// Sub-slice 2e part: `reassignSlaOwnerRequestSchema`, the reassignment
// action body.
//
// Every object schema is strict, so an unknown key is a failing path, and
// failing paths are dotted relative to the validated value
// (`allowancesBusinessHours.qa_lead_review.critical`; a configuration request
// handler prefixes `proposedValue.`).
// @spec SLA-CAL-004, SLA-CAL-005, SLA-CAL-006, SLA-CAL-007, SLA-CAL-008, SLA-CAL-009, SLA-CAL-011, SLA-CAL-017, SLA-ALLOW-006, SLA-ALLOW-013, SLA-ALLOW-014, DATA-DOMAIN-015
import { z } from 'zod';

import { evaluationId, isoInstant, nullableUserId, prefixedId, programCode, recordSchema, userId } from './envelope.js';
import { multilineText } from './validate.js';

/** The five SLA stage types, in workflow order. */
export const SLA_STAGE_TYPES = Object.freeze([
  'qas_submission',
  'qas_rework',
  'qa_lead_review',
  'ops_coaching',
  'qa_lead_verification',
]);

/** Severity keys, least to most severe; classification keys are the same set. */
export const SEVERITY_KEYS = Object.freeze(['meets_standard', 'medium', 'high', 'critical']);

/** The timezones a program calendar may use (SLA-CAL-004). */
export const SLA_TIMEZONES = Object.freeze([
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Asia/Karachi',
  'UTC',
]);

/** Working-day keys, Monday first (SLA-CAL-007). */
export const WORKING_DAY_KEYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);

/** Breach category kinds: every program has exactly one `other`. */
export const BREACH_CATEGORY_KINDS = Object.freeze(['standard', 'other']);

/** The largest allowance or follow-up offset, in business hours (SLA-ALLOW-006, SLA-ALLOW-014). */
export const MAX_ALLOWANCE_BUSINESS_HOURS = 90;

const HOUR_MINUTE_RE = /^([01]\d|2[0-3]):(00|15|30|45)$/;
const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Minutes after midnight of an `"HH:MM"` value that passed `HOUR_MINUTE_RE`. */
function minutesOf(hhmm) {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

/**
 * True for a `YYYY-MM-DD` string naming a real calendar date (no rolling of
 * 2026-02-30 into March).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isCalendarDate(value) {
  if (typeof value !== 'string') return false;
  const match = CALENDAR_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= lengths[month - 1];
}

/** A `YYYY-MM-DD` calendar date. */
const calendarDate = z.string().refine(isCalendarDate, { error: 'Must be a date in the form YYYY-MM-DD.' });

/** A 24-hour `"HH:MM"` wall-clock value in quarter-hour steps (SLA-CAL-005). */
const quarterHourTime = z.string().regex(HOUR_MINUTE_RE, {
  error: 'Must be a 24-hour time HH:MM in quarter-hour steps.',
});

/**
 * A positive number of business hours in quarter-hour steps, at most 90
 * (SLA-ALLOW-006, SLA-ALLOW-014).
 */
const businessHoursAllowance = z
  .number()
  .positive({ error: 'Must be more than 0 business hours.' })
  .max(MAX_ALLOWANCE_BUSINESS_HOURS, { error: `Must be ${MAX_ALLOWANCE_BUSINESS_HOURS} business hours or less.` })
  .refine((hours) => Number.isInteger(hours * 4), { error: 'Must be in quarter-hour steps.' });

/** A holiday: a full-day closure identified by its date (SLA-CAL-008, SLA-CAL-009). */
export const holidaySchema = z.strictObject({
  holidayDate: calendarDate,
  label: z.string().trim().min(2).max(60),
});

/** Runs a record rule whenever the value is an object, so every failing path is reported together. */
const whenObject = { when: (payload) => payload.value !== null && typeof payload.value === 'object' };

/** The calendar fields shared by the proposed value and the stored record. */
const calendarShape = {
  timezone: z.enum(SLA_TIMEZONES, { error: 'Must be one of the supported timezones.' }),
  businessStartLocal: quarterHourTime,
  businessEndLocal: quarterHourTime,
  workingDays: z.array(z.enum(WORKING_DAY_KEYS)).min(1),
  holidays: z.array(holidaySchema),
  holidaysCoveredThroughDate: calendarDate,
};

/**
 * Cross-field calendar rules: the window ends after it starts on the same
 * day (SLA-CAL-006), working days are unique (SLA-CAL-007) and holiday dates
 * are unique (SLA-CAL-008). The business-day length is derived, never stored
 * (SLA-CAL-011): the strict shape has no field for it.
 */
function checkCalendar(value, ctx) {
  const { businessStartLocal: start, businessEndLocal: end, workingDays, holidays } = value;
  if (typeof start === 'string' && typeof end === 'string' && HOUR_MINUTE_RE.test(start) && HOUR_MINUTE_RE.test(end)) {
    if (minutesOf(end) <= minutesOf(start)) {
      ctx.addIssue({ code: 'custom', path: ['businessEndLocal'], message: 'Must be later than the business start time.' });
    }
  }
  if (Array.isArray(workingDays)) {
    const seen = new Set();
    workingDays.forEach((day, index) => {
      if (seen.has(day)) ctx.addIssue({ code: 'custom', path: ['workingDays', index], message: 'Each working day may be listed once.' });
      seen.add(day);
    });
  }
  if (Array.isArray(holidays)) {
    const seen = new Set();
    holidays.forEach((holiday, index) => {
      const date = holiday?.holidayDate;
      if (typeof date !== 'string') return;
      if (seen.has(date)) {
        ctx.addIssue({ code: 'custom', path: ['holidays', index, 'holidayDate'], message: 'Each holiday date may be listed once.' });
      }
      seen.add(date);
    });
  }
}

/**
 * A program calendar value as a `calendar` configuration request proposes it:
 * `{ timezone, businessStartLocal, businessEndLocal, workingDays, holidays,
 * holidaysCoveredThroughDate }`.
 */
export const calendarValueSchema = z.strictObject(calendarShape).superRefine(checkCalendar, whenObject);

/** The allowances by stage, `qa_lead_review` keyed by effective severity (SLA-ALLOW-006). */
export const allowancesSchema = z.strictObject({
  qas_submission: businessHoursAllowance,
  qas_rework: businessHoursAllowance,
  qa_lead_review: z.strictObject({
    critical: businessHoursAllowance,
    high: businessHoursAllowance,
    medium: businessHoursAllowance,
    meets_standard: businessHoursAllowance,
  }),
  ops_coaching: businessHoursAllowance,
  qa_lead_verification: businessHoursAllowance,
});

/** The alert policy (SLA-ALLOW-013, SLA-ALLOW-014). */
export const alertPolicySchema = z.strictObject({
  dueSoonRemainingFraction: z
    .number()
    .gt(0, { error: 'Must be more than 0.' })
    .max(1, { error: 'Must be 1 or less.' }),
  followUpAfterOverdueBusinessHours: businessHoursAllowance.nullable(),
});

/** An SLA configuration value as an `sla_config` configuration request proposes it. */
export const slaConfigValueSchema = z.strictObject({
  allowancesBusinessHours: allowancesSchema,
  alertPolicy: alertPolicySchema,
});

/** A business revision: 1 at creation, +1 on every activation. */
const revision = z.number().int().min(1);

/** The configuration request that produced a revision; null for revision 1. */
const activatedByRequestId = prefixedId('SCR').nullable();

/**
 * The stored `programCalendars` record (SLA-CAL-001, SLA-CAL-003,
 * SLA-CAL-013): one per program, `CAL-<ULID>`.
 */
export const programCalendarRecordSchema = recordSchema(
  {
    programCode,
    revision,
    ...calendarShape,
    effectiveFromIso: isoInstant,
    activatedByRequestId,
  },
  { id: prefixedId('CAL') },
).superRefine(checkCalendar, whenObject);

/**
 * The stored `programSlaConfigs` record (SLA-ALLOW-001 to SLA-ALLOW-003): one
 * per program, `SLC-<ULID>`.
 */
export const programSlaConfigRecordSchema = recordSchema(
  {
    programCode,
    revision,
    allowancesBusinessHours: allowancesSchema,
    alertPolicy: alertPolicySchema,
    breachCategoriesRevision: revision,
    effectiveFromIso: isoInstant,
    activatedByRequestId,
  },
  { id: prefixedId('SLC') },
);

/**
 * The stored `breachCategories` record: `{ programCode, label, active, order,
 * kind }`, `BRC-<ULID>`, never deleted. Labels are 3 to 60 characters after
 * trimming; per-program case-insensitive uniqueness and the single `other`
 * category are list rules checked by the governance operations.
 * @spec SLA-CATEGORY-001, SLA-CATEGORY-009
 */
export const breachCategoryRecordSchema = recordSchema(
  {
    programCode,
    label: z.string().trim().min(3).max(60),
    active: z.boolean(),
    order: z.number().int().min(1),
    kind: z.enum(BREACH_CATEGORY_KINDS),
  },
  { id: prefixedId('BRC') },
);

// ---------------------------------------------------------------------------
// Sub-slice 2d: the attempt, the episode and the governance records

/** Why an attempt started (SLA Attempt Model, `startBasis`). */
export const START_BASES = Object.freeze(['first_save', 'submit', 'transition', 'restore_continuation']);

/** How an attempt ended (Closing an attempt). */
export const CLOSURE_KINDS = Object.freeze(['completed', 'withdrawn']);

/** The ten closure reason keys (SLA-ATTEMPT-011). */
export const CLOSURE_REASONS = Object.freeze([
  'submitted',
  'resubmitted',
  'closed_not_escalated',
  'returned_for_rework',
  'assigned_to_operations',
  'coaching_submitted',
  'coaching_returned',
  'coaching_accepted',
  'reopened_by_admin',
  'draft_deleted',
]);

/** The outcome stored at close; an open attempt stores null (Outcome rules). */
export const STORED_OUTCOMES = Object.freeze(['compliant', 'noncompliant', 'not_applicable']);

/** `breachDocumentationStatus`, set at close. */
export const BREACH_DOCUMENTATION_STATUSES = Object.freeze(['documented', 'documented_on_predecessor', 'not_required']);

/** `missingOwnerReason` keys, in the order they are checked (SLA-OWNER-036). */
export const MISSING_OWNER_REASONS = Object.freeze(['user_missing', 'user_inactive', 'user_unassigned', 'user_role_changed', 'pool_empty']);

/** The keys of a complete `calendarSnapshot` (SLA-ATTEMPT-007). */
export const CALENDAR_SNAPSHOT_KEYS = Object.freeze([
  'calendarId',
  'revision',
  'timezone',
  'businessStartLocal',
  'businessEndLocal',
  'workingDays',
  'holidays',
]);

/** An ownership entry, with no missing-owner field (Owner model). */
export const ownershipEntrySchema = z.strictObject({
  id: prefixedId('OWN'),
  ownerKind: z.enum(['user', 'role_pool']),
  ownerUserId: nullableUserId,
  ownerRole: z.string().min(1).nullable(),
  ownerNameSnapshot: z.string().min(1),
  assignedAtIso: isoInstant,
  releasedAtIso: isoInstant.nullable(),
  reason: z.string().nullable(),
  assignedByUserId: nullableUserId,
  alreadyDueSoonAtAssignment: z.boolean(),
  alreadyOverdueAtAssignment: z.boolean(),
});

/** The calendar frozen on an attempt at open (SLA Attempt Model, `calendarSnapshot`). */
export const calendarSnapshotSchema = z.strictObject({
  calendarId: prefixedId('CAL'),
  revision,
  timezone: calendarShape.timezone,
  businessStartLocal: quarterHourTime,
  businessEndLocal: quarterHourTime,
  workingDays: calendarShape.workingDays,
  holidays: calendarShape.holidays,
});

/** Breach documentation as stored on a closed attempt (Breach Documentation). */
export const storedBreachSchema = z.strictObject({
  breachCategoryId: prefixedId('BRC'),
  categoryLabelSnapshot: z.string().min(1),
  explanation: z.string().min(1),
  otherReason: z.string().nullable(),
  documentedByUserId: userId,
  documentedAtIso: isoInstant,
});

/**
 * One element of `evaluation.slaAttempts[]` (SLA Attempt Model). Cross-field
 * rules (timing order, one current owner, stored outcome) belong to
 * `checkSlaInvariants`, not to this schema.
 * @spec SLA-ATTEMPT-001, SLA-OWNER-001
 */
export const slaAttemptSchema = z.strictObject({
  id: prefixedId('ATT'),
  programCode,
  stageType: z.enum(SLA_STAGE_TYPES),
  attemptNumber: z.number().int().min(1),
  startedAtIso: isoInstant,
  startBasis: z.enum(START_BASES),
  allowanceBusinessHours: businessHoursAllowance,
  effectiveSeveritySnapshot: z.enum(SEVERITY_KEYS).nullable(),
  deadlineIso: isoInstant,
  dueSoonAtIso: isoInstant,
  followUpAtIso: isoInstant,
  calendarSnapshot: calendarSnapshotSchema,
  slaConfigRevisionSnapshot: revision,
  alertPolicySnapshot: alertPolicySchema,
  ownershipHistory: z.array(ownershipEntrySchema),
  closedAtIso: isoInstant.nullable(),
  closureKind: z.enum(CLOSURE_KINDS).nullable(),
  closureReason: z.enum(CLOSURE_REASONS).nullable(),
  closedByUserId: nullableUserId,
  outcome: z.enum(STORED_OUTCOMES).nullable(),
  breachedAtIso: isoInstant.nullable(),
  breach: storedBreachSchema.nullable(),
  breachDocumentationStatus: z.enum(BREACH_DOCUMENTATION_STATUSES).nullable(),
  continuesAttemptId: prefixedId('ATT').nullable(),
  chainRootAttemptId: prefixedId('ATT'),
});

/**
 * True exactly when the attempt is closed (`closedAtIso` set): EVAL's
 * `immutableElements` predicate for `slaAttempts`.
 * @spec SLA-ATTEMPT-001
 * @param {{ closedAtIso?: string | null } | null | undefined} attempt
 * @returns {boolean}
 */
export function isClosedAttempt(attempt) {
  return attempt?.closedAtIso !== null && attempt?.closedAtIso !== undefined;
}

/**
 * The stored `slaOwnerEpisodes` record, `SOE-<ULID>`, never soft-deleted
 * (Missing-owner episodes).
 * @spec SLA-EPISODE-001
 */
export const slaOwnerEpisodeRecordSchema = recordSchema(
  {
    programCode,
    evaluationId,
    attemptId: prefixedId('ATT'),
    chainRootAttemptId: prefixedId('ATT'),
    ownershipEntryId: prefixedId('OWN'),
    missingOwnerSinceIso: isoInstant,
    startedBy: z.enum(['scan', 'attempt_open']),
    reasonAtStart: z.enum(MISSING_OWNER_REASONS),
    endedAtIso: isoInstant.nullable(),
    endReason: z.enum(['owner_valid', 'superseded']).nullable(),
  },
  { id: prefixedId('SOE') },
);

/** Statuses of a configuration request (SLA Configuration Governance). */
export const CONFIGURATION_REQUEST_STATUSES = Object.freeze([
  'pending_approval',
  'scheduled',
  'activated',
  'rejected',
  'withdrawn',
  'canceled',
  'activation_failed',
]);

/** Statuses of a breach category change set (Breach Category Governance). */
export const CHANGE_SET_STATUSES = Object.freeze(['draft', ...CONFIGURATION_REQUEST_STATUSES, 'discarded']);

/** The subjects a configuration request changes. */
export const CONFIGURATION_SUBJECTS = Object.freeze(['calendar', 'sla_config']);

/** A requested activation as entered: `YYYY-MM-DDTHH:MM` wall-clock time. */
const activationLocal = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, { error: 'Must be a date and time YYYY-MM-DDTHH:MM.' });

/** An approve, reject or cancel decision; a withdrawal stores none. */
const decisionSchema = z.strictObject({ byUserId: userId, atIso: isoInstant, reason: multilineText({ min: 10 }) });

/** One `{ field, from, to }` entry of `changedFields` (built by `diffValues`). */
const changedFieldSchema = z.strictObject({ field: z.string().min(1), from: z.unknown(), to: z.unknown() });

/** The activation fields shared by requests and change sets. */
const activationShape = {
  activationLocal: activationLocal.nullable(),
  timezone: calendarShape.timezone.nullable(),
  activationAtIso: isoInstant.nullable(),
  decision: decisionSchema.nullable(),
  activatedAtIso: isoInstant.nullable(),
  effectiveFromIso: isoInstant.nullable(),
  activationError: z.string().min(1).nullable(),
};

/** Checks `priorValue` and `proposedValue` against the value schema of the request's subject. */
function checkSubjectValues(record, ctx) {
  const schema = record.subject === 'calendar' ? calendarValueSchema : record.subject === 'sla_config' ? slaConfigValueSchema : null;
  if (!schema) return;
  for (const key of ['priorValue', 'proposedValue']) {
    const result = schema.safeParse(record[key]);
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ code: 'custom', path: [key, ...issue.path], message: issue.message });
    }
  }
}

/**
 * The stored `slaConfigurationRequests` record, `SCR-<ULID>` (SLA
 * Configuration Governance field table).
 * @spec SLA-GOV-002, SLA-GOV-005
 */
export const slaConfigurationRequestRecordSchema = recordSchema(
  {
    programCode,
    subject: z.enum(CONFIGURATION_SUBJECTS),
    direct: z.boolean(),
    baseRevision: revision,
    priorValue: z.unknown(),
    proposedValue: z.unknown(),
    changedFields: z.array(changedFieldSchema),
    requestReason: multilineText({ min: 10 }),
    requestedByUserId: userId,
    requestedAtIso: isoInstant,
    status: z.enum(CONFIGURATION_REQUEST_STATUSES),
    ...activationShape,
  },
  { id: prefixedId('SCR') },
).superRefine(checkSubjectValues, whenObject);

const breachCategoryId = prefixedId('BRC');

/** A breach category as a change set lists it; a created one has no ID until activation. */
const listedCategorySchema = z.strictObject({
  id: breachCategoryId.nullable(),
  programCode,
  label: z.string().min(1),
  active: z.boolean(),
  order: z.number().int().min(1),
  kind: z.enum(BREACH_CATEGORY_KINDS),
});

/** The five breach category change set operations, the `op` keys of `categoryOperationSchema` (SLA-CHANGESET-002). */
// @spec UI-DS-LABEL-010
export const CATEGORY_OPERATIONS = Object.freeze(['create', 'rename', 'activate', 'deactivate', 'reorder']);

/** A change set operation, identified by its position (SLA-CHANGESET-002). */
export const categoryOperationSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('create'), label: z.string() }),
  z.strictObject({ op: z.literal('rename'), breachCategoryId, label: z.string() }),
  z.strictObject({ op: z.literal('activate'), breachCategoryId }),
  z.strictObject({ op: z.literal('deactivate'), breachCategoryId }),
  z.strictObject({ op: z.literal('reorder'), breachCategoryIds: z.array(breachCategoryId) }),
]);

/** One `changeSummary` entry per operation (SLA-CHANGESET-032). */
const changeSummarySchema = z.strictObject({
  op: z.enum(CATEGORY_OPERATIONS),
  breachCategoryId: breachCategoryId.nullable(),
  labelBefore: z.string().nullable(),
  labelAfter: z.string().nullable(),
});

/**
 * The stored `breachCategoryChangeSets` record, `BCS-<ULID>`. A draft has no
 * `requestReason` until it is submitted.
 * @spec SLA-CHANGESET-001
 */
export const breachCategoryChangeSetRecordSchema = recordSchema(
  {
    programCode,
    status: z.enum(CHANGE_SET_STATUSES),
    direct: z.boolean(),
    baseCategoriesRevision: revision,
    operations: z.array(categoryOperationSchema),
    priorCategories: z.array(listedCategorySchema),
    proposedCategories: z.array(listedCategorySchema),
    changeSummary: z.array(changeSummarySchema),
    requestReason: multilineText({ min: 10 }).nullable(),
    requestedByUserId: userId,
    ...activationShape,
  },
  { id: prefixedId('BCS') },
);

/**
 * The stored `slaConfigurationHistory` record, `SCH-<ULID>`: one entry per
 * activated change of any subject, append-only.
 * @spec SLA-GOV-036
 */
export const slaConfigurationHistoryRecordSchema = recordSchema(
  {
    programCode,
    subject: z.enum([...CONFIGURATION_SUBJECTS, 'breach_categories']),
    priorValue: z.unknown(),
    newValue: z.unknown(),
    priorRevision: revision,
    newRevision: revision,
    sourceCollection: z.enum(['slaConfigurationRequests', 'breachCategoryChangeSets']),
    sourceId: z.union([prefixedId('SCR'), prefixedId('BCS')]),
    activatedAtIso: isoInstant,
    effectiveFromIso: isoInstant,
  },
  { id: prefixedId('SCH') },
);

// ---------------------------------------------------------------------------
// Request bodies (SLA Configuration Governance > Request bodies and diff;
// Breach Category Governance > Request bodies). Strict: an unknown key is a
// failing path. `proposedValue` is checked against its subject's value schema
// by the handler, which reports it at `proposedValue.<path>`.

const baseVersion = z.number().int().min(1);
const requestReason = multilineText({ min: 10 });
const proposedValue = z.unknown().refine((value) => value !== undefined, { error: 'This field is required.' });
const categoryOperations = z.array(categoryOperationSchema);

/**
 * The `POST /api/sla-configuration-requests` body.
 * @spec SLA-API-006, SLA-API-008
 */
export const createConfigurationRequestSchema = z.strictObject({
  programCode,
  subject: z.enum(CONFIGURATION_SUBJECTS),
  baseRevision: revision,
  proposedValue,
  requestReason,
  activationLocal: activationLocal.nullable(),
});

/**
 * The `POST /api/sla-configuration-requests/queries/preview` body.
 * @spec SLA-GOV-052, SLA-API-008
 */
export const previewConfigurationRequestSchema = z.strictObject({
  programCode,
  subject: z.enum(CONFIGURATION_SUBJECTS),
  proposedValue,
  activationLocal: activationLocal.nullable(),
});

/**
 * The `POST /api/breach-category-change-sets` body. A Program Director sends
 * only `programCode`; an Administrator's direct set sends every field, which
 * the handler requires by the actor's capability.
 * @spec SLA-API-007, SLA-API-008, SLA-CHANGESET-003, SLA-CHANGESET-004
 */
export const createChangeSetRequestSchema = z.strictObject({
  programCode,
  baseCategoriesRevision: revision.optional(),
  operations: categoryOperations.optional(),
  requestReason: requestReason.optional(),
  activationLocal: activationLocal.nullable().optional(),
});

/** The fields a direct change set create requires beside `programCode`. */
export const DIRECT_CHANGE_SET_FIELDS = Object.freeze(['baseCategoriesRevision', 'operations', 'requestReason', 'activationLocal']);

/**
 * The bodies of the governance record actions, keyed by action name:
 * `approve`, `reject` and `cancel` of both collections, `withdraw`, and the
 * change set `update`, `submit` and `discard`.
 * @spec SLA-API-006, SLA-API-007, SLA-API-008, SLA-GOV-012, SLA-CHANGESET-006
 */
export const governanceActionSchemas = Object.freeze({
  approve: z.strictObject({ baseVersion, reason: requestReason }),
  reject: z.strictObject({ baseVersion, reason: requestReason }),
  cancel: z.strictObject({ baseVersion, reason: requestReason }),
  withdraw: z.strictObject({ baseVersion }),
  discard: z.strictObject({ baseVersion }),
  update: z.strictObject({ baseVersion, baseCategoriesRevision: revision, operations: categoryOperations }),
  submit: z.strictObject({ baseVersion, requestReason, activationLocal: activationLocal.nullable() }),
});

/**
 * The `POST /api/evaluations/:id/actions/reassignSlaOwner` body (Active
 * Attempt Reassignment). `reason` is normalized multiline text; its
 * 10-character rule is business validation, reported with the other
 * business paths in one 422.
 * @spec SLA-API-008, SLA-REASSIGN-001
 */
export const reassignSlaOwnerRequestSchema = z.strictObject({
  baseVersion,
  attemptId: z.string().min(1),
  newOwner: z.strictObject({ ownerKind: z.enum(['user', 'role_pool']), ownerUserId: z.string().min(1).nullable() }),
  reason: multilineText(),
});
