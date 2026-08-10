// SLA timing core in the shared domain module (SLA design: Allowances and
// Alert Thresholds, Interfaces > Shared domain functions, Code modules).
//
// Sub-slice 2c part: the allowance and alert policy defaults, the default
// breach category list, `allowanceFor(stageType, severity, slaConfig)`,
// `computeEffectiveSeverity(versionSnapshot)`, `validateSlaConfig(value)` and
// `SlaError`.
//
// Sub-slice 2d part: the attempt lifecycle (`openAttempt`, `closeOpenAttempt`,
// `withdrawOpenAttempt`, `continueWithdrawnAttempt`, `openAttemptOf`),
// outcomes and breach documentation (`slaAttemptOutcome`,
// `breachRequirement`, `validateBreachDocumentation`, `effectiveBreach`),
// ownership (`defaultOwnerFor`, `eligibleOwnersFor`, `missingOwnerReason`,
// `canActOnStage`, `actionRequirements`), live state and counting
// (`attemptLiveState`, `attemptView`, `allowanceUsage`,
// `isCountedForCompliance`, `attemptElapsedBusinessHours`), the invariants
// (`checkSlaInvariants`) and the governance helpers (`diffValues`,
// `applyCategoryOperations`).
//
// Sub-slice 2e part: `canReassign` and `reassignOwner` (Active Attempt
// Reassignment), and the optional `{ destination }` of `actionRequirements`.
//
// Slice 9 part: the governance offer `governanceActionsFor` and its
// status-independent half `governanceActorPermits` (Registration: Decorate).
//
// The `directory` argument is IAM's user directory: an array of
// `{ id, name, role, status, programCodes }`. Eligibility reads `status`,
// `role` and `programCodes`, never a name.
//
// Pure module: no ambient clock, no randomness, no I/O; IDs and time arrive
// from the caller. Ported from the Phase-1 `slaEngine.js`
// (docs/reference/phase1-libs/lib) with the SLA design's changes: severity
// keys instead of display labels, the EVAL version snapshot as input, and no
// fallback for a missing classification or an unknown severity.
// @spec DATA-DOMAIN-011
import { addBusinessHours, businessHoursBetween } from './businessHours.js';
import { localDateOf, parseIso, toIso } from './dates.js';
import {
  CALENDAR_SNAPSHOT_KEYS,
  CLOSURE_REASONS,
  MISSING_OWNER_REASONS,
  SEVERITY_KEYS,
  SLA_STAGE_TYPES,
  slaConfigValueSchema,
} from './schemas/sla.js';
import { normalizeMultilineText, validate } from './schemas/validate.js';

export { CLOSURE_REASONS, MISSING_OWNER_REASONS, SEVERITY_KEYS, SLA_STAGE_TYPES };

/**
 * An SLA rule failure: the error envelope's parts without the HTTP status.
 * The handler that catches it raises the matching `AppError`, whose status
 * comes from the component error code table (`INTEGRITY_VIOLATION` 500).
 */
export class SlaError extends Error {
  /**
   * @param {{ code: string, message: string, fields?: Record<string, string>, details?: Record<string, unknown> }} init
   */
  constructor({ code, message, fields = {}, details = {} }) {
    super(message);
    this.name = 'SlaError';
    this.code = code;
    this.fields = fields;
    this.details = details;
  }
}

/** Rank of each severity key, least severe first. */
const SEVERITY_RANK = Object.freeze(Object.fromEntries(SEVERITY_KEYS.map((key, index) => [key, index])));

function isSeverityKey(value) {
  return typeof value === 'string' && Object.hasOwn(SEVERITY_RANK, value);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * The default allowances in business hours, `qa_lead_review` keyed by
 * effective severity.
 * @spec SLA-ALLOW-004, SLA-ALLOW-005
 */
export const DEFAULT_ALLOWANCES = deepFreeze({
  qas_submission: 9,
  qas_rework: 9,
  qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
  ops_coaching: 9,
  qa_lead_verification: 9,
});

/**
 * The default alert policy: Due Soon at half the allowance remaining, and the
 * follow-up one business-day length after the deadline (null).
 * @spec SLA-ALLOW-019
 */
export const DEFAULT_ALERT_POLICY = deepFreeze({
  dueSoonRemainingFraction: 0.5,
  followUpAfterOverdueBusinessHours: null,
});

/**
 * A fresh, mutable copy of the default SLA configuration value
 * `{ allowancesBusinessHours, alertPolicy }`.
 * @spec SLA-ALLOW-004, SLA-ALLOW-005, SLA-ALLOW-019
 * @returns {{ allowancesBusinessHours: object, alertPolicy: object }}
 */
export function defaultSlaConfig() {
  return {
    allowancesBusinessHours: structuredClone(DEFAULT_ALLOWANCES),
    alertPolicy: structuredClone(DEFAULT_ALERT_POLICY),
  };
}

/**
 * The breach categories a new program starts with, in order; only `Other`
 * is mandatory.
 * @spec SLA-INIT-004
 */
export const DEFAULT_BREACH_CATEGORIES = deepFreeze([
  { label: 'Workload', order: 1, kind: 'standard', active: true },
  { label: 'Awaiting information', order: 2, kind: 'standard', active: true },
  { label: 'System issue', order: 3, kind: 'standard', active: true },
  { label: 'Other', order: 4, kind: 'other', active: true },
]);

/**
 * The allowance in business hours of a stage. For `qa_lead_review` it is the
 * allowance keyed by `severity`, and a severity outside the four keys is a
 * defect that throws `SlaError` `INTEGRITY_VIOLATION` (no fallback). Every
 * other stage returns its single allowance whatever `severity` is.
 * @spec SLA-ALLOW-007, SLA-ALLOW-022, SLA-ALLOW-023
 * @param {string} stageType
 * @param {string | null | undefined} severity
 * @param {{ allowancesBusinessHours: object }} slaConfig
 * @returns {number}
 */
export function allowanceFor(stageType, severity, slaConfig) {
  const allowances = slaConfig?.allowancesBusinessHours;
  if (stageType === 'qa_lead_review') {
    if (!isSeverityKey(severity)) {
      throw new SlaError({
        code: 'INTEGRITY_VIOLATION',
        message: `No qa_lead_review allowance exists for severity ${JSON.stringify(severity ?? null)}.`,
        details: { stageType, severity: severity ?? null },
      });
    }
    return allowances.qa_lead_review[severity];
  }
  return allowances[stageType];
}

/**
 * The effective severity of a content version: the worse of its score
 * classification and its highest selected flag severity, forced to
 * `critical` when any Critical Failure flag is selected. A version without a
 * classification, or with a classification or Red Flag severity outside the
 * severity keys, is a defect: `SlaError` `INTEGRITY_VIOLATION`, never a
 * guessed severity.
 * @spec SLA-ALLOW-008, SLA-ALLOW-009, SLA-ALLOW-021
 * @param {{ scoreClassification?: string | null, content?: { flags?: Record<string, { kind: string, severity: string | null }> } }} versionSnapshot
 * @returns {'meets_standard' | 'medium' | 'high' | 'critical'}
 */
export function computeEffectiveSeverity(versionSnapshot) {
  const classification = versionSnapshot?.scoreClassification;
  if (!isSeverityKey(classification)) {
    throw new SlaError({
      code: 'INTEGRITY_VIOLATION',
      message: 'The content version has no valid score classification, so its effective severity cannot be computed.',
      details: { versionId: versionSnapshot?.id ?? null, scoreClassification: classification ?? null },
    });
  }
  const flags = versionSnapshot?.content?.flags;
  const selected = flags && typeof flags === 'object' ? Object.entries(flags) : [];
  let worst = classification;
  let criticalFailure = false;
  for (const [code, flag] of selected) {
    if (flag?.kind === 'critical_failure') {
      criticalFailure = true;
      continue;
    }
    if (!isSeverityKey(flag?.severity)) {
      throw new SlaError({
        code: 'INTEGRITY_VIOLATION',
        message: `The selected flag ${code} has no valid severity, so the effective severity cannot be computed.`,
        details: { versionId: versionSnapshot?.id ?? null, flagCode: code, severity: flag?.severity ?? null },
      });
    }
    if (SEVERITY_RANK[flag.severity] > SEVERITY_RANK[worst]) worst = flag.severity;
  }
  return criticalFailure ? 'critical' : worst;
}

/**
 * Validates an SLA configuration value `{ allowancesBusinessHours,
 * alertPolicy }` through DATA's `validate`: `{ ok, value, fields }`, with
 * `fields` keyed by dotted paths relative to the value.
 * @spec SLA-ALLOW-006, SLA-ALLOW-013, SLA-ALLOW-014
 * @param {unknown} value
 * @returns {{ ok: boolean, value: unknown, fields: Record<string, string> }}
 */
export function validateSlaConfig(value) {
  return validate(slaConfigValueSchema, value);
}

// ---------------------------------------------------------------------------
// Sub-slice 2d: shared helpers

const MS_DAY = 24 * 60 * 60 * 1000;
/** 2000-01-01T00:00:00.000Z, the lower bound of the business-hour arithmetic (rule 5). */
const LOWER_BOUND_MS = 946684800000;
/** Minimum length, after trimming, of every explanation and overdue comment. */
const MIN_TEXT_LENGTH = 10;
/** Snapshot holidays run from the start date to this many days after it (SLA Attempt Model). */
const SNAPSHOT_HOLIDAY_DAYS = 366;

const BREACH_REQUIRED_MESSAGE = 'This stage passed its deadline. Choose a breach category and explain the delay to continue.';
const SHORT_EXPLANATION_MESSAGE = 'Explain the delay in at least 10 characters.';

/** The role that owns each stage (Owner model, eligible owner column). */
const STAGE_OWNER_ROLE = Object.freeze({
  qas_submission: 'qas',
  qas_rework: 'qas',
  qa_lead_review: 'qa_lead',
  ops_coaching: 'ops_personnel',
  qa_lead_verification: 'qa_lead',
});
const POOL_STAGES = Object.freeze(['qa_lead_review', 'qa_lead_verification']);
const QAS_STAGES = Object.freeze(['qas_submission', 'qas_rework']);
const OPENING_BASES = Object.freeze(['first_save', 'submit', 'transition']);

/** The closure fields of an open attempt (SLA Attempt Model). */
const OPEN_CLOSURE = Object.freeze({
  closedAtIso: null,
  closureKind: null,
  closureReason: null,
  closedByUserId: null,
  outcome: null,
  breachedAtIso: null,
  breach: null,
  breachDocumentationStatus: null,
});
const CLOSURE_FIELDS = Object.freeze(Object.keys(OPEN_CLOSURE));

/** A defect in the caller's input: the handler maps it to 500 INTEGRITY_VIOLATION. */
function defect(message, details = {}) {
  return new SlaError({ code: 'INTEGRITY_VIOLATION', message, details });
}

/** Epoch ms of an ISO instant; a defect otherwise (no ambient clock, no host parsing). */
function instantOf(value, name) {
  const ms = parseIso(value);
  if (ms === null) throw defect(`${name} must be an ISO UTC instant.`, { [name]: value ?? null });
  return ms;
}

/** Epoch ms of the caller's `now`: an ISO UTC instant or a finite epoch-ms number (DATA-DOMAIN-004). */
// @spec DATA-DOMAIN-004
function nowOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : instantOf(value, 'now');
}

const attemptsOf = (evaluation) => (Array.isArray(evaluation?.slaAttempts) ? evaluation.slaAttempts : []);
const isOpen = (attempt) => attempt?.closedAtIso === null || attempt?.closedAtIso === undefined;
const historyOf = (attempt) => (Array.isArray(attempt?.ownershipHistory) ? attempt.ownershipHistory : []);

/** The current ownership entry: the one with `releasedAtIso` null. */
function currentEntryOf(attempt) {
  return historyOf(attempt).find((entry) => entry?.releasedAtIso === null || entry?.releasedAtIso === undefined) ?? null;
}

/** The current entry, or the last one when every entry was released. */
function lastOwnerOf(attempt) {
  const history = historyOf(attempt);
  return currentEntryOf(attempt) ?? history[history.length - 1] ?? null;
}

function userIn(directory, userId) {
  if (!Array.isArray(directory) || typeof userId !== 'string') return null;
  return directory.find((user) => user?.id === userId) ?? null;
}

/**
 * Why a directory user cannot hold `role` in `programCode`, as a
 * missing-owner reason key, or null when the user is eligible.
 */
function ineligibilityOf(user, role, programCode) {
  if (!user) return 'user_missing';
  if (user.status !== 'active') return 'user_inactive';
  if (!Array.isArray(user.programCodes) || !user.programCodes.includes(programCode)) return 'user_unassigned';
  if (user.role !== role) return 'user_role_changed';
  return null;
}

/** Deep equality of JSON-shaped values, ignoring key order. */
function sameValue(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

/** Business hours between two instants; an uncomputable span is a defect. */
function hoursBetween(fromIso, toIsoValue, calendar, now) {
  const hours = businessHoursBetween(fromIso, toIsoValue, calendar, now);
  if (hours === null) throw defect('The attempt timing cannot be computed.', { fromIso: fromIso ?? null, toIso: toIsoValue ?? null });
  return hours;
}

// ---------------------------------------------------------------------------
// Ownership

/** A new ownership entry (Owner model); both `already...` flags are false at open. */
function ownershipEntry({ id, ownerKind, ownerUserId, ownerRole, ownerNameSnapshot, atIso }) {
  return {
    id,
    ownerKind,
    ownerUserId,
    ownerRole,
    ownerNameSnapshot,
    assignedAtIso: atIso,
    releasedAtIso: null,
    reason: null,
    assignedByUserId: null,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

/**
 * The first ownership entry of an opening attempt. A pool always opens; an
 * ineligible user throws `VALIDATION_FAILED` when chosen and
 * `DEFAULT_OWNER_INELIGIBLE` when it is the default (Eligibility at open).
 */
function openingEntry(owner, { stageType, programCode, directory, atIso, id }) {
  if (owner?.ownerKind === 'role_pool') {
    return ownershipEntry({ id, ownerKind: 'role_pool', ownerUserId: null, ownerRole: owner.ownerRole, ownerNameSnapshot: owner.ownerRole, atIso });
  }
  if (owner?.ownerKind !== 'user') throw defect('The stage owner must be a user or a role pool.', { ownerKind: owner?.ownerKind ?? null });
  const user = userIn(directory, owner.ownerUserId);
  const reason = ineligibilityOf(user, STAGE_OWNER_ROLE[stageType], programCode);
  if (reason !== null && owner.chosen) {
    throw new SlaError({
      code: 'VALIDATION_FAILED',
      message: 'Choose an owner who can take this stage.',
      fields: { nextStageOwnerUserId: 'Choose an active user assigned to this program who can take this stage.' },
    });
  }
  if (reason !== null) {
    const text = `${user?.name ?? 'The previous owner'} can no longer take this stage. Choose another owner.`;
    throw new SlaError({
      code: 'DEFAULT_OWNER_INELIGIBLE',
      message: text,
      fields: { nextStageOwnerUserId: text },
      details: { stageType, defaultOwnerUserId: owner.ownerUserId ?? null, reason },
    });
  }
  return ownershipEntry({ id, ownerKind: 'user', ownerUserId: user.id, ownerRole: user.role, ownerNameSnapshot: user.name, atIso });
}

/**
 * The default owner of `stageType` on the evaluation (Owner model table):
 * the `qa_lead` pool for QA Lead stages; for QAS stages the current owner of
 * the latest QAS-stage attempt (the draft's QAS before any); for
 * `ops_coaching` the current owner of the latest `ops_coaching` attempt.
 * An ineligible default is returned as is, never replaced.
 * @spec SLA-OWNER-007, SLA-OWNER-008, SLA-OWNER-009, SLA-OWNER-011, SLA-OWNER-012, SLA-OWNER-020
 * @param {object} evaluation
 * @param {string} stageType
 * @param {Array<{ id: string, name: string }>} directory
 * @returns {{ ownerKind: string, ownerUserId: string | null, ownerRole: string, ownerNameSnapshot: string | null }}
 */
export function defaultOwnerFor(evaluation, stageType, directory) {
  if (POOL_STAGES.includes(stageType)) return { ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'qa_lead' };
  if (!Object.hasOwn(STAGE_OWNER_ROLE, stageType)) throw defect(`Unknown stage type ${JSON.stringify(stageType ?? null)}.`);
  const isQasStage = QAS_STAGES.includes(stageType);
  const stages = isQasStage ? QAS_STAGES : ['ops_coaching'];
  const latest = attemptsOf(evaluation).filter((attempt) => stages.includes(attempt?.stageType)).at(-1);
  const fallback = isQasStage ? evaluation?.assignedQasUserId : evaluation?.assignedOpsUserId;
  const ownerUserId = (latest ? lastOwnerOf(latest)?.ownerUserId : null) ?? fallback ?? null;
  return { ownerKind: 'user', ownerUserId, ownerRole: STAGE_OWNER_ROLE[stageType], ownerNameSnapshot: userIn(directory, ownerUserId)?.name ?? null };
}

/**
 * The owners eligible for `stageType` on the evaluation: active users of the
 * stage's role assigned to the evaluation's program (by `programCode`), plus
 * the `qa_lead` pool for QA Lead stages. Order is the directory's.
 * @spec SLA-OWNER-013, SLA-OWNER-014, SLA-OWNER-015, SLA-OWNER-016, SLA-OWNER-029, DATA-DOMAIN-012
 * @param {object} evaluation
 * @param {string} stageType
 * @param {Array<object>} directory
 * @returns {Array<{ ownerKind: string, ownerUserId: string | null, ownerRole: string, ownerNameSnapshot: string }>}
 */
export function eligibleOwnersFor(evaluation, stageType, directory) {
  const role = STAGE_OWNER_ROLE[stageType];
  const users = (Array.isArray(directory) ? directory : [])
    .filter((user) => role !== undefined && ineligibilityOf(user, role, evaluation?.programCode) === null)
    .map((user) => ({ ownerKind: 'user', ownerUserId: user.id, ownerRole: user.role, ownerNameSnapshot: user.name }));
  if (!POOL_STAGES.includes(stageType)) return users;
  return [...users, { ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'qa_lead' }];
}

/**
 * Null while the attempt's current owner is valid, otherwise the first of
 * `user_missing`, `user_inactive`, `user_unassigned`, `user_role_changed`
 * (a user owner) or `pool_empty` (a role pool with no active eligible member
 * in the program).
 * @spec SLA-OWNER-036, DATA-DOMAIN-012
 * @param {object} attempt
 * @param {Array<object>} directory
 * @returns {string | null}
 */
export function missingOwnerReason(attempt, directory) {
  const entry = currentEntryOf(attempt);
  if (!entry) return null;
  if (entry.ownerKind === 'role_pool') {
    const staffed = (Array.isArray(directory) ? directory : []).some((user) => ineligibilityOf(user, entry.ownerRole, attempt.programCode) === null);
    return staffed ? null : 'pool_empty';
  }
  return ineligibilityOf(userIn(directory, entry.ownerUserId), STAGE_OWNER_ROLE[attempt.stageType], attempt.programCode);
}

/**
 * Whether `actor` may end the stage: the user owner by `actor.userId`, or for
 * a pool an active directory user holding `ownerRole` and assigned to the
 * attempt's program, read from the directory as it stands now.
 * @spec SLA-OWNER-004, SLA-OWNER-006, SLA-OWNER-022, SLA-OWNER-023, SLA-OWNER-024
 * @param {object} attempt
 * @param {{ userId: string }} actor
 * @param {Array<object>} directory
 * @returns {boolean}
 */
export function canActOnStage(attempt, actor, directory) {
  const entry = currentEntryOf(attempt);
  if (!entry || typeof actor?.userId !== 'string') return false;
  if (entry.ownerKind === 'user') return entry.ownerUserId === actor.userId;
  return ineligibilityOf(userIn(directory, actor.userId), entry.ownerRole, attempt.programCode) === null;
}

// ---------------------------------------------------------------------------
// Attempt lifecycle

/** One business-day length of a calendar, in hours (derived, SLA-CAL-011). */
function businessDayHours(calendar) {
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  return (minutes(calendar.businessEndLocal) - minutes(calendar.businessStartLocal)) / 60;
}

/** The calendar frozen on an attempt opened at `atIso`: holidays from the start date to 366 days after it. */
function calendarSnapshotOf(calendar, atIso) {
  const firstDate = localDateOf(atIso, calendar.timezone);
  const lastDate = toIso(parseIso(`${firstDate}T00:00:00.000Z`) + SNAPSHOT_HOLIDAY_DAYS * MS_DAY).slice(0, 10);
  return {
    calendarId: calendar.id,
    revision: calendar.revision,
    timezone: calendar.timezone,
    businessStartLocal: calendar.businessStartLocal,
    businessEndLocal: calendar.businessEndLocal,
    workingDays: [...calendar.workingDays],
    holidays: (calendar.holidays ?? [])
      .filter((holiday) => holiday.holidayDate >= firstDate && holiday.holidayDate <= lastDate)
      .map(({ holidayDate, label }) => ({ holidayDate, label })),
  };
}

/**
 * Opens an attempt and returns a new evaluation holding it. The allowance
 * comes from `slaConfig` (`qa_lead_review` keyed by `effectiveSeverity`);
 * the deadline, Due Soon and follow-up instants, the calendar (holidays from
 * the start date to 366 days after it), the configuration revision and the
 * alert policy are frozen at `atIso`. The owner is checked against
 * `directory` (Eligibility at open). An unusable `atIso` throws and nothing
 * is opened.
 * @spec SLA-ATTEMPT-001, SLA-ATTEMPT-002, SLA-ATTEMPT-003, SLA-ATTEMPT-004, SLA-ATTEMPT-005, SLA-ATTEMPT-006, SLA-ATTEMPT-007, SLA-ATTEMPT-008, SLA-ATTEMPT-009, SLA-ATTEMPT-012, SLA-ATTEMPT-016, SLA-ATTEMPT-018
 * @spec SLA-ALLOW-007, SLA-ALLOW-010, SLA-ALLOW-011, SLA-ALLOW-012, SLA-ALLOW-015, SLA-ALLOW-016, SLA-ALLOW-017, SLA-ALLOW-020, SLA-HOURS-009, SLA-HOURS-015, SLA-CAL-002
 * @spec SLA-OWNER-001, SLA-OWNER-002, SLA-OWNER-003, SLA-OWNER-010, SLA-OWNER-017, SLA-OWNER-019, SLA-OWNER-020, SLA-OWNER-035, SLA-OWNER-037, DATA-DOMAIN-011
 * @param {object} evaluation
 * @param {{ stageType: string, owner: object, atIso: string, startBasis: string, effectiveSeverity: string | null, calendar: object, slaConfig: object, directory: Array<object>, ids: { attemptId: string, ownershipEntryId: string } }} options
 * @returns {object} the new evaluation
 */
export function openAttempt(evaluation, { stageType, owner, atIso, startBasis, effectiveSeverity, calendar, slaConfig, directory, ids }) {
  instantOf(atIso, 'atIso');
  if (!Object.hasOwn(STAGE_OWNER_ROLE, stageType)) throw defect(`Unknown stage type ${JSON.stringify(stageType ?? null)}.`);
  if (!OPENING_BASES.includes(startBasis)) throw defect(`Unknown start basis ${JSON.stringify(startBasis ?? null)}.`);
  const severity = POOL_STAGES.includes(stageType) ? effectiveSeverity : null;
  if (severity !== null && !isSeverityKey(severity)) {
    throw defect(`No effective severity ${JSON.stringify(severity ?? null)} exists.`, { stageType, severity: severity ?? null });
  }
  const allowance = allowanceFor(stageType, severity, slaConfig);
  const policy = slaConfig.alertPolicy;
  const deadlineIso = addBusinessHours(atIso, allowance, calendar, atIso);
  const dueSoonAtIso = addBusinessHours(atIso, allowance * (1 - policy.dueSoonRemainingFraction), calendar, atIso);
  const followUpHours = policy.followUpAfterOverdueBusinessHours ?? businessDayHours(calendar);
  const followUpAtIso = addBusinessHours(deadlineIso, followUpHours, calendar, atIso);
  const calendarSnapshot = calendarSnapshotOf(calendar, atIso);
  const entry = openingEntry(owner, { stageType, programCode: evaluation.programCode, directory, atIso, id: ids.ownershipEntryId });
  const attempts = attemptsOf(evaluation);
  // A restore chain counts once: number by distinct chain roots of the stage.
  const chains = new Set(attempts.filter((a) => a?.stageType === stageType).map((a) => a.chainRootAttemptId ?? a.id));
  const attempt = {
    id: ids.attemptId,
    programCode: evaluation.programCode,
    stageType,
    attemptNumber: chains.size + 1,
    startedAtIso: atIso,
    startBasis,
    allowanceBusinessHours: allowance,
    effectiveSeveritySnapshot: severity,
    deadlineIso,
    dueSoonAtIso,
    followUpAtIso,
    calendarSnapshot,
    slaConfigRevisionSnapshot: slaConfig.revision,
    alertPolicySnapshot: {
      dueSoonRemainingFraction: policy.dueSoonRemainingFraction,
      followUpAfterOverdueBusinessHours: policy.followUpAfterOverdueBusinessHours,
    },
    ownershipHistory: [entry],
    ...OPEN_CLOSURE,
    continuesAttemptId: null,
    chainRootAttemptId: ids.attemptId,
  };
  return { ...evaluation, slaAttempts: [...attempts, attempt] };
}

/**
 * Appends a restore continuation of the latest withdrawn attempt: a new ID,
 * the predecessor's stage, number, chain root and frozen timing, calendar and
 * policy, `startBasis: restore_continuation`, and one ownership entry for
 * `owner`, checked as `openAttempt` checks it.
 * @spec SLA-BREACH-002, SLA-BREACH-026, SLA-INV-022, SLA-INV-023, SLA-OWNER-017, SLA-OWNER-019, SLA-OWNER-037
 * @param {object} evaluation
 * @param {{ atIso: string, owner: object, directory: Array<object>, ids: { attemptId: string, ownershipEntryId: string } }} options
 * @returns {object} the new evaluation
 */
// @spec SLA-RESTORE-002, SLA-RESTORE-003, SLA-RESTORE-004, SLA-RESTORE-008
export function continueWithdrawnAttempt(evaluation, { atIso, owner, directory, ids }) {
  instantOf(atIso, 'atIso');
  const attempts = attemptsOf(evaluation);
  const withdrawn = attempts.filter((a) => !isOpen(a) && a.closureKind === 'withdrawn').at(-1);
  if (!withdrawn) throw defect('The evaluation has no withdrawn SLA attempt to continue.', { evaluationId: evaluation?.id ?? null });
  const entry = openingEntry(owner, { stageType: withdrawn.stageType, programCode: withdrawn.programCode, directory, atIso, id: ids.ownershipEntryId });
  const snapshot = withdrawn.calendarSnapshot;
  const continuation = {
    id: ids.attemptId,
    programCode: withdrawn.programCode,
    stageType: withdrawn.stageType,
    attemptNumber: withdrawn.attemptNumber,
    startedAtIso: withdrawn.startedAtIso,
    startBasis: 'restore_continuation',
    allowanceBusinessHours: withdrawn.allowanceBusinessHours,
    effectiveSeveritySnapshot: withdrawn.effectiveSeveritySnapshot,
    deadlineIso: withdrawn.deadlineIso,
    dueSoonAtIso: withdrawn.dueSoonAtIso,
    followUpAtIso: withdrawn.followUpAtIso,
    calendarSnapshot: { ...snapshot, workingDays: [...snapshot.workingDays], holidays: snapshot.holidays.map((h) => ({ ...h })) },
    slaConfigRevisionSnapshot: withdrawn.slaConfigRevisionSnapshot,
    alertPolicySnapshot: { ...withdrawn.alertPolicySnapshot },
    ownershipHistory: [entry],
    ...OPEN_CLOSURE,
    continuesAttemptId: withdrawn.id,
    chainRootAttemptId: withdrawn.chainRootAttemptId,
  };
  return { ...evaluation, slaAttempts: [...attempts, continuation] };
}

/**
 * The evaluation's one attempt whose `closedAtIso` is null, or null.
 * @spec SLA-ATTEMPT-021
 * @param {{ slaAttempts?: Array<object> }} evaluation
 * @returns {object | null}
 */
export function openAttemptOf(evaluation) {
  return attemptsOf(evaluation).find(isOpen) ?? null;
}

/** True when `attempt` continues a predecessor whose miss is already documented (noncompliant). */
function documentedOnPredecessor(attempt, attempts) {
  if (!attempt?.continuesAttemptId) return false;
  return attempts.find((a) => a?.id === attempt.continuesAttemptId)?.outcome === 'noncompliant';
}

/**
 * Truthy when closing or withdrawing the open attempt at `now` needs breach
 * documentation (open, past its deadline, and not a continuation of a
 * documented noncompliant predecessor): `{ attemptId, stageType,
 * deadlineIso, breachedAtIso }`. Null otherwise.
 * @spec SLA-CLOCK-005, SLA-BREACH-001, SLA-BREACH-002
 * @param {object} evaluation
 * @param {string} now
 * @returns {{ attemptId: string, stageType: string, deadlineIso: string, breachedAtIso: string } | null}
 */
export function breachRequirement(evaluation, now) {
  const open = openAttemptOf(evaluation);
  if (!open || nowOf(now) <= instantOf(open.deadlineIso, 'deadlineIso')) return null;
  if (documentedOnPredecessor(open, attemptsOf(evaluation))) return null;
  return { attemptId: open.id, stageType: open.stageType, deadlineIso: open.deadlineIso, breachedAtIso: open.deadlineIso };
}

/** Multiline text as stored; '' when absent; null when not text. */
function textOf(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? normalizeMultilineText(value) : null;
}

/** `details.categories`: the active categories `{ id, label, order, kind }` in `order`. */
function categoryDetails(activeCategories) {
  return (Array.isArray(activeCategories) ? activeCategories : [])
    .filter((category) => category?.active !== false)
    .map(({ id, label, order, kind }) => ({ id, label, order, kind }))
    .sort((a, b) => a.order - b.order);
}

/**
 * Validates breach documentation against the program's active categories at
 * action time: `{ ok, value, fields }`, `fields` keyed `breach.*` exactly as
 * the close reports them, `value` the normalized breach with its
 * `categoryLabelSnapshot`.
 * @spec SLA-BREACH-003, SLA-BREACH-004, SLA-BREACH-005, SLA-BREACH-006, SLA-BREACH-007, SLA-BREACH-008, SLA-BREACH-015, SLA-BREACH-023
 * @param {{ breachCategoryId?: string, explanation?: string, otherReason?: string } | null | undefined} breach
 * @param {Array<{ id: string, label: string, order: number, kind: string }>} activeCategories
 * @returns {{ ok: boolean, value: object | undefined, fields: Record<string, string> }}
 */
export function validateBreachDocumentation(breach, activeCategories) {
  const input = breach !== null && typeof breach === 'object' ? breach : {};
  const fields = {};
  const category =
    typeof input.breachCategoryId === 'string'
      ? ((Array.isArray(activeCategories) ? activeCategories : []).find((c) => c?.active !== false && c.id === input.breachCategoryId) ?? null)
      : null;
  if (!category) fields['breach.breachCategoryId'] = 'Choose one of the active breach categories.';
  const explanation = textOf(input.explanation);
  if (explanation === null || explanation.length < MIN_TEXT_LENGTH) fields['breach.explanation'] = SHORT_EXPLANATION_MESSAGE;
  const otherReason = textOf(input.otherReason);
  if (category?.kind === 'other' && (otherReason === null || otherReason.length < MIN_TEXT_LENGTH)) {
    fields['breach.otherReason'] = 'Explain the Other reason in at least 10 characters.';
  } else if (category && category.kind !== 'other' && otherReason !== '') {
    fields['breach.otherReason'] = 'Leave the other reason empty unless the category is Other.';
  }
  if (Object.keys(fields).length > 0) return { ok: false, value: undefined, fields };
  return {
    ok: true,
    value: {
      breachCategoryId: category.id,
      categoryLabelSnapshot: category.label,
      explanation,
      otherReason: category.kind === 'other' ? otherReason : null,
    },
    fields,
  };
}

/** Closes the open attempt with `closureKind` (Closing an attempt; Outcome rules; Breach Documentation). */
// @spec SLA-RESTORE-010, SLA-RESTORE-011
function closeWith(evaluation, { atIso, closureReason, actorUserId, breach, activeCategories }, closureKind) {
  const open = openAttemptOf(evaluation);
  if (!open) throw defect('The evaluation has no open SLA attempt to close.', { evaluationId: evaluation?.id ?? null });
  if (!CLOSURE_REASONS.includes(closureReason)) throw defect(`Unknown closure reason ${JSON.stringify(closureReason ?? null)}.`);
  const late = instantOf(atIso, 'atIso') > instantOf(open.deadlineIso, 'deadlineIso');
  let storedBreach = null;
  let status = late ? 'documented_on_predecessor' : 'not_required';
  if (breachRequirement(evaluation, atIso)) {
    const result = validateBreachDocumentation(breach, activeCategories);
    if (!result.ok) {
      throw new SlaError({
        code: 'BREACH_DOCUMENTATION_REQUIRED',
        message: BREACH_REQUIRED_MESSAGE,
        fields: result.fields,
        details: {
          attemptId: open.id,
          stageType: open.stageType,
          deadlineIso: open.deadlineIso,
          breachedAtIso: open.deadlineIso,
          categories: categoryDetails(activeCategories),
        },
      });
    }
    storedBreach = { ...result.value, documentedByUserId: actorUserId, documentedAtIso: atIso };
    status = 'documented';
  }
  const closed = {
    ...open,
    closedAtIso: atIso,
    closureKind,
    closureReason,
    closedByUserId: actorUserId,
    outcome: late ? 'noncompliant' : closureKind === 'completed' ? 'compliant' : 'not_applicable',
    breachedAtIso: late ? open.deadlineIso : null,
    breach: storedBreach,
    breachDocumentationStatus: status,
  };
  return { ...evaluation, slaAttempts: attemptsOf(evaluation).map((attempt) => (attempt === open ? closed : attempt)) };
}

/**
 * Closes the open attempt `completed` at `atIso` and returns a new
 * evaluation: `compliant` at or before the deadline, otherwise `noncompliant`
 * with `breachedAtIso` the deadline and the breach documentation validated
 * and stored (or inherited from a documented predecessor). Documentation
 * supplied when none is required is not stored.
 * @spec SLA-ATTEMPT-010, SLA-ATTEMPT-011, SLA-ATTEMPT-012, SLA-ATTEMPT-013, SLA-ATTEMPT-014, SLA-ATTEMPT-015, SLA-ATTEMPT-019
 * @spec SLA-OUTCOME-004, SLA-OUTCOME-006, SLA-OUTCOME-007, SLA-OUTCOME-010
 * @spec SLA-BREACH-001, SLA-BREACH-002, SLA-BREACH-009, SLA-BREACH-010, SLA-BREACH-011, SLA-BREACH-012, SLA-BREACH-013, SLA-BREACH-014, SLA-BREACH-016, SLA-BREACH-018, SLA-BREACH-024, SLA-BREACH-025, DATA-DOMAIN-011
 * @param {object} evaluation
 * @param {{ atIso: string, closureReason: string, actorUserId: string, breach: object | null, activeCategories: Array<object> }} options
 * @returns {object} the new evaluation
 */
export function closeOpenAttempt(evaluation, options) {
  return closeWith(evaluation, options, 'completed');
}

/**
 * Withdraws the open attempt at `atIso` and returns a new evaluation:
 * `not_applicable` at or before the deadline, otherwise `noncompliant` with
 * breach documentation required as for a completion.
 * @spec SLA-ATTEMPT-011, SLA-OUTCOME-005, SLA-OUTCOME-008, SLA-BREACH-001
 * @param {object} evaluation
 * @param {{ atIso: string, closureReason: string, actorUserId: string, breach: object | null, activeCategories: Array<object> }} options
 * @returns {object} the new evaluation
 */
export function withdrawOpenAttempt(evaluation, options) {
  return closeWith(evaluation, options, 'withdrawn');
}

/**
 * The breach that applies to an attempt: its own, or for
 * `documented_on_predecessor` the one of the attempt it continues.
 * @spec SLA-BREACH-026
 * @param {object} attempt
 * @param {Array<object>} attempts
 * @returns {object | null}
 */
export function effectiveBreach(attempt, attempts) {
  if (attempt?.breachDocumentationStatus !== 'documented_on_predecessor') return attempt?.breach ?? null;
  const predecessor = (Array.isArray(attempts) ? attempts : []).find((a) => a?.id === attempt.continuesAttemptId);
  return predecessor && predecessor !== attempt ? effectiveBreach(predecessor, attempts) : null;
}

// ---------------------------------------------------------------------------
// Outcomes, live state and counting

/**
 * The outcome of an attempt at `now`: the stored outcome once closed; while
 * open, `noncompliant` after `deadlineIso` and `pending` up to it.
 * @spec SLA-OUTCOME-001, SLA-OUTCOME-002, SLA-OUTCOME-003, SLA-OUTCOME-009, SLA-OUTCOME-011, SLA-INV-029
 * @param {object} attempt
 * @param {string} now
 * @returns {'pending' | 'compliant' | 'noncompliant' | 'not_applicable'}
 */
export function slaAttemptOutcome(attempt, now) {
  if (!isOpen(attempt)) return attempt.outcome;
  return nowOf(now) > instantOf(attempt.deadlineIso, 'deadlineIso') ? 'noncompliant' : 'pending';
}

/**
 * The live state at `now`, from the stored instants only: `closed`,
 * `on_track`, `due_soon`, `overdue` or `overdue_follow_up`.
 * @spec SLA-LIVE-001, SLA-LIVE-002, SLA-LIVE-003, SLA-LIVE-004, SLA-LIVE-005, SLA-ALLOW-018
 * @param {object} attempt
 * @param {string} now
 * @returns {'closed' | 'on_track' | 'due_soon' | 'overdue' | 'overdue_follow_up'}
 */
export function attemptLiveState(attempt, now) {
  if (!isOpen(attempt)) return 'closed';
  const at = nowOf(now);
  if (at < instantOf(attempt.dueSoonAtIso, 'dueSoonAtIso')) return 'on_track';
  if (at <= instantOf(attempt.deadlineIso, 'deadlineIso')) return 'due_soon';
  if (at < instantOf(attempt.followUpAtIso, 'followUpAtIso')) return 'overdue';
  return 'overdue_follow_up';
}

/**
 * The one open-attempt shape (Read Access): `{ attemptId, stageType,
 * liveState, startedAtIso, deadlineIso, dueSoonAtIso, followUpAtIso,
 * allowanceBusinessHours, calendarSnapshot, currentOwner,
 * missingOwnerReason }`.
 * @spec SLA-LIVE-009, SLA-LIVE-013
 * @param {object} attempt
 * @param {string} now
 * @param {Array<object>} directory
 * @returns {object}
 */
export function attemptView(attempt, now, directory) {
  const entry = lastOwnerOf(attempt);
  return {
    attemptId: attempt.id,
    stageType: attempt.stageType,
    liveState: attemptLiveState(attempt, now),
    startedAtIso: attempt.startedAtIso,
    deadlineIso: attempt.deadlineIso,
    dueSoonAtIso: attempt.dueSoonAtIso,
    followUpAtIso: attempt.followUpAtIso,
    allowanceBusinessHours: attempt.allowanceBusinessHours,
    calendarSnapshot: attempt.calendarSnapshot,
    currentOwner: entry
      ? {
          ownershipEntryId: entry.id,
          ownerKind: entry.ownerKind,
          ownerUserId: entry.ownerUserId,
          ownerRole: entry.ownerRole,
          ownerNameSnapshot: entry.ownerNameSnapshot,
        }
      : null,
    missingOwnerReason: missingOwnerReason(attempt, directory),
  };
}

/**
 * Business hours from `startedAtIso` to `closedAtIso`, or to `now` while
 * open, under the attempt's calendar snapshot; negative when that end
 * precedes the start, as businessHoursBetween gives.
 * @spec SLA-RATE-010, DATA-DOMAIN-011
 * @param {object} attempt a stored attempt or the attemptView shape
 * @param {string} now
 * @returns {number}
 */
export function attemptElapsedBusinessHours(attempt, now) {
  const end = attempt.closedAtIso ?? now;
  return hoursBetween(attempt.startedAtIso, end, attempt.calendarSnapshot, now);
}

/**
 * How much of the allowance is used at `now`, from a stored attempt or the
 * `attemptView` shape: `{ elapsedBusinessHours, allowanceBusinessHours,
 * usedFraction, dueSoonFraction }`, unrounded, `usedFraction` at least 0 and
 * uncapped, `dueSoonFraction` read from the stored Due Soon instant.
 * @spec SLA-LIVE-010, SLA-LIVE-011, SLA-LIVE-012
 * @param {object} attemptOrView
 * @param {string} now
 * @returns {{ elapsedBusinessHours: number, allowanceBusinessHours: number, usedFraction: number, dueSoonFraction: number }}
 */
export function allowanceUsage(attemptOrView, now) {
  const allowance = attemptOrView.allowanceBusinessHours;
  const elapsedBusinessHours = attemptElapsedBusinessHours(attemptOrView, now);
  const dueSoonHours = hoursBetween(attemptOrView.startedAtIso, attemptOrView.dueSoonAtIso, attemptOrView.calendarSnapshot, now);
  return {
    elapsedBusinessHours,
    allowanceBusinessHours: allowance,
    usedFraction: Math.max(0, elapsedBusinessHours / allowance),
    dueSoonFraction: dueSoonHours / allowance,
  };
}

/**
 * Whether an attempt counts toward the compliance rates: its outcome at
 * `now` (Outcome rules: stored when closed, `pending` or `noncompliant` by
 * the deadline when open) is `compliant` or `noncompliant`, and it is not a
 * withdrawn attempt that has a continuation in `attempts`.
 * @spec SLA-RATE-005, SLA-RATE-006, SLA-RATE-009
 * @param {object} attempt
 * @param {Array<object>} attempts
 * @param {string} now the time the rate is computed at
 * @returns {boolean}
 */
export function isCountedForCompliance(attempt, attempts, now) {
  const outcome = slaAttemptOutcome(attempt, now);
  if (outcome !== 'compliant' && outcome !== 'noncompliant') return false;
  if (attempt.closureKind !== 'withdrawn') return true;
  return !(Array.isArray(attempts) ? attempts : []).some((a) => a?.continuesAttemptId === attempt.id);
}

// ---------------------------------------------------------------------------
// Action requirements

/** Which open stage each EVAL action closes (`any` for adminReopen) and which user-owned stage it opens by default. */
const ACTION_EFFECTS = Object.freeze({
  submit: { closes: QAS_STAGES },
  closeNotEscalated: { closes: ['qa_lead_review'] },
  returnForRework: { closes: ['qa_lead_review'], opens: 'qas_rework' },
  assignToOperations: { closes: ['qa_lead_review'] },
  saveCoachingDraft: {},
  submitCoaching: { closes: ['ops_coaching'] },
  returnCoaching: { closes: ['qa_lead_verification'], opens: 'ops_coaching' },
  acceptCoaching: { closes: ['qa_lead_verification'] },
  adminReopen: { closes: 'any' },
  deleteDraft: { closes: ['qas_submission'] },
  restoreDraft: { opens: 'qas_submission' },
});

/**
 * What an action needs at `now`: `{ breach, comment, nextStageOwner,
 * minLength }`. `breach` when the action closes or withdraws an attempt
 * whose `breachRequirement` holds; `comment` (with `minLength` 10) for
 * `closeNotEscalated` on a `high` or `critical` review or past the deadline,
 * and for `acceptCoaching` past the deadline; `nextStageOwner` when the
 * action opens a user-owned stage whose default owner is ineligible. For
 * `adminReopen` that stage is `destination`, or `qas_rework` when none is
 * given; `qa_lead_review` is a pool stage and never needs a next owner
 * (evaluation-workflow design, Interfaces). An unknown action needs nothing.
 * @spec SLA-CLOCK-006, SLA-CLOCK-007, SLA-CLOCK-010, SLA-CLOCK-012
 * @param {object} evaluation
 * @param {string} action the EVAL action key
 * @param {object} actor IAM's Actor
 * @param {string} now
 * @param {Array<object>} directory
 * @param {{ destination?: 'qas_rework' | 'qa_lead_review' }} [options] read only for adminReopen
 * @returns {{ breach: boolean, comment: boolean, nextStageOwner: boolean, minLength: number | null }}
 */
export function actionRequirements(evaluation, action, actor, now, directory, { destination } = {}) {
  const effect = Object.hasOwn(ACTION_EFFECTS, action) ? ACTION_EFFECTS[action] : {};
  const open = openAttemptOf(evaluation);
  const closing = open && effect.closes && (effect.closes === 'any' || effect.closes.includes(open.stageType)) ? open : null;
  const breach = Boolean(closing && breachRequirement(evaluation, now));
  const overdue = Boolean(closing) && nowOf(now) > instantOf(closing.deadlineIso, 'deadlineIso');
  let comment = false;
  if (action === 'closeNotEscalated') comment = overdue || ['high', 'critical'].includes(closing?.effectiveSeveritySnapshot);
  if (action === 'acceptCoaching') comment = overdue;
  const opens = action === 'adminReopen' ? destination ?? 'qas_rework' : effect.opens;
  let nextStageOwner = false;
  if (opens && !POOL_STAGES.includes(opens)) {
    const owner = defaultOwnerFor(evaluation, opens, directory);
    nextStageOwner = ineligibilityOf(userIn(directory, owner.ownerUserId), STAGE_OWNER_ROLE[opens], evaluation?.programCode) !== null;
  }
  return { breach, comment, nextStageOwner, minLength: comment ? MIN_TEXT_LENGTH : null };
}

// ---------------------------------------------------------------------------
// Active attempt reassignment (sub-slice 2e)

/**
 * Whether `actor` may reassign the evaluation's open attempt: false with no
 * open attempt; an Administrator any stage; a QA Lead any stage, and an
 * Operational Lead only `ops_coaching`, in a program assigned to them.
 * `actor.programCodes` may be the server Actor's Set or the client's array.
 * @spec SLA-REASSIGN-005, SLA-REASSIGN-006, SLA-REASSIGN-007, SLA-REASSIGN-023
 * @param {object} evaluation
 * @param {{ role: string, programCodes: Iterable<string> }} actor
 * @returns {boolean}
 */
export function canReassign(evaluation, actor) {
  const open = openAttemptOf(evaluation);
  if (!open) return false;
  if (actor?.role === 'administrator') return true;
  if (!new Set(actor?.programCodes ?? []).has(evaluation.programCode)) return false;
  return actor.role === 'qa_lead' || (actor.role === 'ops_lead' && open.stageType === 'ops_coaching');
}

/**
 * Moves the open attempt to `newOwner` at `atIso` and returns a new
 * evaluation: the current entry released, a new entry (`ids.ownershipEntryId`,
 * the owner, `reason`, `actorUserId` as assigner, the Due Soon and overdue
 * flags from the live state at `atIso`) appended, the attempt's instants
 * unchanged; `assignedQasUserId` follows on a QAS stage, `assignedOpsUserId`
 * and `opsAssigneeUserIds` on `ops_coaching`. `newOwner` is an element of
 * `eligibleOwnersFor` (`{ ownerKind, ownerUserId, ownerRole,
 * ownerNameSnapshot }`); the caller has checked it. Throws `SlaError`
 * `ATTEMPT_NOT_ACTIVE` `{ attemptId, activeAttemptId }` when `attemptId` is
 * not the open attempt.
 * @spec SLA-REASSIGN-009, SLA-REASSIGN-014, SLA-REASSIGN-015, SLA-REASSIGN-016, SLA-REASSIGN-017, SLA-REASSIGN-018, SLA-REASSIGN-019, SLA-REASSIGN-025
 * @param {object} evaluation
 * @param {{ attemptId: string, newOwner: object, reason: string, actorUserId: string, atIso: string, ids: { ownershipEntryId: string } }} options
 * @returns {object} the new evaluation
 */
// @spec EVAL-REC-009, EVAL-REWORK-011, EVAL-IFACE-001
export function reassignOwner(evaluation, { attemptId, newOwner, reason, actorUserId, atIso, ids }) {
  const open = openAttemptOf(evaluation);
  if (!open || open.id !== attemptId) {
    throw new SlaError({
      code: 'ATTEMPT_NOT_ACTIVE',
      message: 'This stage is no longer active. Reload to see the current stage.',
      details: { attemptId: attemptId ?? null, activeAttemptId: open?.id ?? null },
    });
  }
  const liveState = attemptLiveState(open, atIso);
  const entry = {
    ...ownershipEntry({ ...newOwner, id: ids.ownershipEntryId, atIso }),
    reason,
    assignedByUserId: actorUserId,
    alreadyDueSoonAtAssignment: liveState !== 'on_track',
    alreadyOverdueAtAssignment: liveState === 'overdue' || liveState === 'overdue_follow_up',
  };
  const history = historyOf(open).map((e) => (e === currentEntryOf(open) ? { ...e, releasedAtIso: atIso } : e));
  const attempt = { ...open, ownershipHistory: [...history, entry] };
  const next = { ...evaluation, slaAttempts: attemptsOf(evaluation).map((a) => (a === open ? attempt : a)) };
  if (QAS_STAGES.includes(open.stageType)) next.assignedQasUserId = newOwner.ownerUserId;
  if (open.stageType === 'ops_coaching') {
    const prior = evaluation.opsAssigneeUserIds ?? [];
    next.assignedOpsUserId = newOwner.ownerUserId;
    next.opsAssigneeUserIds = prior.includes(newOwner.ownerUserId) ? [...prior] : [...prior, newOwner.ownerUserId];
  }
  return next;
}

// ---------------------------------------------------------------------------
// Invariants

/** The open stage a live evaluation's status implies (INV-3); undefined for a status INV-3 does not cover. */
function expectedOpenStage(status, attempts) {
  if (status === 'draft') return attempts.some((a) => a?.stageType === 'qas_submission') ? 'qas_submission' : null;
  const byStatus = { returned: 'qas_rework', submitted: 'qa_lead_review', assigned_ops: 'ops_coaching', coaching_delivered: 'qa_lead_verification' };
  return Object.hasOwn(byStatus, status) ? byStatus[status] : undefined;
}

/** INV-6: the stored outcome equals the one the close's timestamps and kind give. Unparseable instants are INV-8's. */
function storedOutcomeHolds(attempt) {
  const closedMs = parseIso(attempt.closedAtIso);
  const deadlineMs = parseIso(attempt.deadlineIso);
  if (closedMs === null || deadlineMs === null) return true;
  if (attempt.closureKind !== 'completed' && attempt.closureKind !== 'withdrawn') return false;
  const expected = closedMs > deadlineMs ? 'noncompliant' : attempt.closureKind === 'completed' ? 'compliant' : 'not_applicable';
  return attempt.outcome === expected;
}

/**
 * INV-8: ordered instants from 2000-01-01 on, `followUpAtIso` at most two
 * calendar years after `startedAtIso` (the open-time `now`), and a complete
 * calendar snapshot.
 */
function timingHolds(attempt) {
  const instants = [attempt.startedAtIso, attempt.dueSoonAtIso, attempt.deadlineIso, attempt.followUpAtIso].map(parseIso);
  if (!isOpen(attempt)) instants.push(parseIso(attempt.closedAtIso));
  if (instants.some((ms) => ms === null || ms < LOWER_BOUND_MS)) return false;
  const [started, dueSoon, deadline, followUp] = instants;
  if (!(started <= dueSoon && dueSoon <= deadline && deadline < followUp)) return false;
  const upper = new Date(started);
  upper.setUTCFullYear(upper.getUTCFullYear() + 2);
  if (followUp > upper.getTime()) return false;
  const snapshot = attempt.calendarSnapshot;
  return snapshot !== null && typeof snapshot === 'object' && CALENDAR_SNAPSHOT_KEYS.every((key) => snapshot[key] !== undefined && snapshot[key] !== null);
}

/** INV-10: a continuation names a withdrawn attempt of this evaluation with the same stage, number, chain and timing. */
function continuationHolds(attempt, attempts) {
  const predecessor = attempts.find((a) => a !== attempt && a?.id === attempt.continuesAttemptId);
  if (!predecessor || isOpen(predecessor) || predecessor.closureKind !== 'withdrawn') return false;
  return ['stageType', 'startedAtIso', 'deadlineIso', 'attemptNumber', 'chainRootAttemptId'].every((key) => predecessor[key] === attempt[key]);
}

/** INV-5 for an ownership history: earlier entries unchanged except the current one's release; new entries appended. */
function ownershipAppended(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || after.length < before.length) return false;
  return before.every((entry, index) => {
    const next = after[index];
    if (sameValue(entry, next)) return true;
    const released = entry?.releasedAtIso === null && typeof next?.releasedAtIso === 'string';
    return released && sameValue({ ...entry, releasedAtIso: null }, { ...next, releasedAtIso: null });
  });
}

/** INV-5: a closed attempt never changes; an open one changes only by an ownership append and release, or by its close. */
function changeAllowed(prior, next) {
  if (!next) return false;
  if (!isOpen(prior)) return sameValue(prior, next);
  const closing = !isOpen(next);
  const keys = new Set([...Object.keys(prior), ...Object.keys(next)]);
  for (const key of keys) {
    if (key === 'ownershipHistory' || (closing && CLOSURE_FIELDS.includes(key))) continue;
    if (!sameValue(prior[key], next[key])) return false;
  }
  return ownershipAppended(prior.ownershipHistory, next.ownershipHistory);
}

/**
 * The SLA invariants INV-1 to INV-10 on one evaluation: `[{ invariant,
 * message }]`, `invariant` `sla_inv_1` to `sla_inv_10`, messages naming only
 * record IDs; empty when every invariant holds. INV-5 and the permanence half
 * of INV-6 compare with `before`, the committed record, and run only when it
 * is given; INV-6 findings come before INV-5 findings. INV-7 is a property of
 * EVAL's transactions and is not checkable on one record.
 * @spec SLA-INV-004, SLA-INV-005, SLA-INV-006, SLA-INV-007, SLA-INV-008, SLA-INV-009, SLA-INV-010, SLA-INV-011, SLA-INV-012, SLA-INV-013, SLA-INV-014, SLA-INV-015, SLA-INV-016
 * @spec SLA-INV-018, SLA-INV-019, SLA-INV-020, SLA-INV-021, SLA-INV-022, SLA-INV-023, SLA-INV-029, SLA-OWNER-005
 * @param {object} evaluation
 * @param {object | null} [before]
 * @returns {Array<{ invariant: string, message: string }>}
 */
export function checkSlaInvariants(evaluation, before = null) {
  const findings = [];
  const add = (n, message) => findings.push({ invariant: `sla_inv_${n}`, message });
  const ref = `Evaluation ${evaluation?.id ?? '(no ID)'}`;
  const attempts = attemptsOf(evaluation);
  const open = attempts.filter(isOpen);
  const deleted = Boolean(evaluation?.deleted);
  const status = evaluation?.status;

  if (open.length > 1) add(1, `${ref} has ${open.length} open SLA attempts; at most one may be open.`);
  if ((status === 'closed' || deleted) && open.length > 0) {
    add(2, `${ref} is ${deleted ? 'soft-deleted' : 'closed'} but has open SLA attempt ${open[0]?.id}.`);
  }
  if (!deleted && status !== 'closed' && open.length <= 1) {
    const expected = expectedOpenStage(status, attempts);
    const actual = open[0]?.stageType ?? null;
    if (expected !== undefined && actual !== expected) {
      add(3, `${ref} in status ${status} has ${actual ? `an open ${actual} attempt` : 'no open attempt'}; expected ${expected ? `an open ${expected} attempt` : 'none'}.`);
    }
  }
  if (evaluation?.submittedAtIso != null && !attempts.some((a) => a?.stageType === 'qas_submission')) {
    add(4, `${ref} was submitted but has no qas_submission attempt.`);
  }
  for (const attempt of attempts) {
    if (!isOpen(attempt) && !storedOutcomeHolds(attempt)) {
      add(6, `Attempt ${attempt.id} of ${ref} stores outcome ${JSON.stringify(attempt.outcome ?? null)}, which its close does not give.`);
    }
  }
  if (before) {
    const after = new Map(attempts.map((attempt) => [attempt?.id, attempt]));
    const priorAttempts = attemptsOf(before);
    for (const prior of priorAttempts) {
      const next = after.get(prior?.id);
      if (!isOpen(prior) && prior.outcome === 'noncompliant' && next && next.outcome !== 'noncompliant') {
        add(6, `Attempt ${prior.id} of ${ref} was noncompliant; noncompliant is permanent.`);
      }
    }
    for (const prior of priorAttempts) {
      if (!changeAllowed(prior, after.get(prior?.id))) {
        add(5, `Attempt ${prior?.id} of ${ref} changed in a way that is not an ownership append, a release or its close.`);
      }
    }
  }
  for (const attempt of attempts) {
    if (!timingHolds(attempt)) add(8, `Attempt ${attempt?.id} of ${ref} has invalid timing or an incomplete calendar snapshot.`);
  }
  for (const attempt of open) {
    const current = historyOf(attempt).filter((entry) => entry?.releasedAtIso === null || entry?.releasedAtIso === undefined).length;
    if (current !== 1) add(9, `Open attempt ${attempt?.id} of ${ref} has ${current} current ownership entries; exactly one is required.`);
  }
  for (const attempt of attempts) {
    if (attempt?.continuesAttemptId != null && !continuationHolds(attempt, attempts)) {
      add(10, `Continuation ${attempt.id} of ${ref} does not resume a withdrawn attempt of its stage with the same start, deadline, number and chain.`);
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Governance helpers

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The changed leaves of a configuration value: one `{ field, from, to }` per
 * changed leaf, `field` a dotted path; arrays (`workingDays`, `holidays`)
 * are compared and listed whole. Empty when the values are equal.
 * @spec SLA-GOV-005, SLA-GOV-057
 * @param {object} prior
 * @param {object} proposed
 * @returns {Array<{ field: string, from: unknown, to: unknown }>}
 */
export function diffValues(prior, proposed) {
  const changes = [];
  const walk = (from, to, path) => {
    if (isRecord(from) && isRecord(to)) {
      for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) walk(from[key], to[key], path ? `${path}.${key}` : key);
    } else if (!sameValue(from, to)) {
      changes.push({ field: path, from: from ?? null, to: to ?? null });
    }
  };
  walk(prior, proposed, '');
  return changes;
}

const LABEL_MESSAGE = 'Enter a label of 3 to 60 characters.';

/** A trimmed category label, or the reason it fails: 3 to 60 characters, unique in the list ignoring case. */
function checkedLabel(raw, list, self) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value.length < 3 || value.length > 60) return { error: LABEL_MESSAGE };
  const key = value.toLowerCase();
  if (list.some((category) => category !== self && String(category.label).toLowerCase() === key)) {
    return { error: 'Another category of this program already uses this label.' };
  }
  return { value };
}

/**
 * Applies breach category change set operations, each identified by its
 * position, to a copy of the program's list: `{ ok, value, fields }`, `value`
 * the proposed list, `fields` every failing `operations.<n>.*` path. A
 * created category is `standard`, active, last in order, and has `id: null`
 * until the set activates. Nothing is deleted; Other is never renamed or
 * deactivated.
 * @spec SLA-CHANGESET-002, SLA-CATEGORY-001, SLA-CATEGORY-003, SLA-CATEGORY-004, SLA-CATEGORY-005, SLA-CATEGORY-006, SLA-CATEGORY-007, SLA-CATEGORY-008, SLA-CATEGORY-009, SLA-GOV-053
 * @param {Array<{ id: string, programCode: string, label: string, active: boolean, order: number, kind: string }>} categories
 * @param {Array<object>} operations
 * @returns {{ ok: boolean, value: Array<object> | undefined, fields: Record<string, string> }}
 */
export function applyCategoryOperations(categories, operations) {
  if (!Array.isArray(operations)) return { ok: false, value: undefined, fields: { operations: 'Must be a list of operations.' } };
  const list = (Array.isArray(categories) ? categories : []).map((category) => ({ ...category }));
  const programCode = list[0]?.programCode ?? null;
  const fields = {};
  const fail = (path, message) => {
    if (!Object.hasOwn(fields, path)) fields[path] = message;
  };
  operations.forEach((operation, n) => {
    const at = `operations.${n}`;
    const op = operation?.op;
    const target = typeof operation?.breachCategoryId === 'string' ? list.find((c) => c.id === operation.breachCategoryId) : undefined;
    if (op === 'create') {
      const label = checkedLabel(operation.label, list, null);
      if (label.error) return fail(`${at}.label`, label.error);
      const order = Math.max(0, ...list.map((c) => c.order)) + 1;
      list.push({ id: null, programCode, label: label.value, active: true, order, kind: 'standard' });
    } else if (op === 'rename' || op === 'activate' || op === 'deactivate') {
      if (!target) return fail(`${at}.breachCategoryId`, 'Choose a breach category of this program.');
      if (target.kind === 'other' && op !== 'activate') fail(`${at}.breachCategoryId`, op === 'rename' ? 'The Other category cannot be renamed.' : 'The Other category cannot be deactivated.');
      if (op !== 'rename') {
        if (target.kind !== 'other' || op === 'activate') target.active = op === 'activate';
        return undefined;
      }
      const label = checkedLabel(operation.label, list, target);
      if (label.error) fail(`${at}.label`, label.error);
      else if (target.kind !== 'other') target.label = label.value;
    } else if (op === 'reorder') {
      const ids = operation.breachCategoryIds;
      const listed = Array.isArray(ids) ? ids.map((id) => list.find((c) => typeof id === 'string' && c.id === id)) : [];
      if (!Array.isArray(ids) || listed.some((c) => !c) || new Set(ids).size !== ids.length) {
        return fail(`${at}.breachCategoryIds`, 'List each breach category of this program at most once.');
      }
      const rest = list.filter((c) => !listed.includes(c)).sort((a, b) => a.order - b.order);
      [...listed, ...rest].forEach((category, index) => {
        category.order = index + 1;
      });
    } else {
      fail(`${at}.op`, 'Use create, rename, activate, deactivate or reorder.');
    }
    return undefined;
  });
  if (Object.keys(fields).length > 0) return { ok: false, value: undefined, fields };
  return { ok: true, value: list, fields };
}

// ---------------------------------------------------------------------------
// Governance offer (Registration: Decorate; slice 9)

/** The actions each governance status allows, whoever acts. */
const GOVERNANCE_STATUS_ACTIONS = Object.freeze({
  draft: Object.freeze(['update', 'submit', 'discard']),
  pending_approval: Object.freeze(['approve', 'reject', 'withdraw']),
  scheduled: Object.freeze(['cancel']),
});
const DECISION_ACTIONS = new Set(['approve', 'reject', 'cancel']);
const REQUESTER_ACTIONS = new Set(['withdraw', 'update', 'submit', 'discard']);

/**
 * The status-independent half of the governance offer: whether `actor` may
 * take `action` on `item` by role, requester or owner, program scope and the
 * orphaned-draft rule. An Administrator (`governance.approve`) decides and
 * discards drafts; the requester or owner holding `governance.propose` acts
 * only while active and assigned to the item's program in both the actor
 * and the directory (an orphaned draft is left to an Administrator's
 * discard). Pure.
 * @spec SLA-API-010, SLA-API-011
 * @param {{ userId: string, programCodes?: Set<string>, capabilities?: Set<string> }} actor
 * @param {{ programCode: string, requestedByUserId: string }} item
 * @param {string} action
 * @param {Array<{ id: string, status: string, programCodes?: string[] }>} directory
 * @returns {boolean}
 */
export function governanceActorPermits(actor, item, action, directory) {
  if (!actor || !item) return false;
  const approver = actor.capabilities?.has('governance.approve') === true;
  if (DECISION_ACTIONS.has(action)) return approver;
  if (!REQUESTER_ACTIONS.has(action)) return false;
  if (action === 'discard' && approver) return true;
  if (item.requestedByUserId !== actor.userId || actor.capabilities?.has('governance.propose') !== true) return false;
  const entry = (directory ?? []).find((user) => user.id === actor.userId);
  return entry?.status === 'active' && (entry.programCodes ?? []).includes(item.programCode) && actor.programCodes?.has(item.programCode) === true;
}

/**
 * The governance actions `actor` may take on a configuration request or a
 * change set now: the actions `item.status` allows that pass
 * `governanceActorPermits`. Empty in every final status. Pure.
 * @spec SLA-API-010
 * @param {object} actor IAM's buildActor shape
 * @param {object} item a stored `slaConfigurationRequests` or `breachCategoryChangeSets` record
 * @param {Array<object>} directory IAM's user directory
 * @returns {string[]}
 */
export function governanceActionsFor(actor, item, directory) {
  const candidates = GOVERNANCE_STATUS_ACTIONS[item?.status] ?? [];
  return candidates.filter((action) => governanceActorPermits(actor, item, action, directory));
}
