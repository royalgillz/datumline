// Fixtures for the RECUR pure core tests of sub-slice 2f
// (tests/domain/recurrence-tiers.test.js, recurrence-occurrences.test.js and
// recurrence-phase1-port.test.js).
//
// Record shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (The Evaluation Record: content, flags, versions[], validation; Counting
// Rule: countedVersion returns versions[validatedVersionNumber - 1] of a live,
// counted record) and docs/intent/recurrence/recurrence-design.md (Occurrence
// fields, Policy record, Recurrence Case Record).
//
// Every evaluation is in program HAVEN unless a test names another, with the
// program calendar's zone America/New_York frozen as content.timezone.
// Encounters fall in September and October 2026 (EDT, UTC-4), so
// 2026-09-14T10:30 local is 2026-09-14T14:30:00.000Z.
//
// Offered flags and their snapshots (kind, severity, nameSnapshot):
//   CF-01 critical_failure, critical, "Unsafe advice given"
//   RF-04 red_flag,         high,     "Missed follow-up booking"
//   RF-07 red_flag,         medium,   "Hold without notice"
//
// Test data only: every MRN, name and identifier below is made up.

import { testUlid } from './seeded-random.js';

export const PROGRAM_CODE = 'HAVEN';
export const OTHER_PROGRAM_CODE = 'NOVA';
export const TIMEZONE = 'America/New_York';

export const CN_A = `CN-${testUlid(411)}`;
export const CN_B = `CN-${testUlid(412)}`;
export const QAS_USER_ID = `USR-${testUlid(611)}`;
export const QA_LEAD_USER_ID = `USR-${testUlid(612)}`;
export const ADMIN_USER_ID = `USR-${testUlid(613)}`;

/** The tier keys in rank order (recurrence design, Tiers). */
export const TIER_KEYS = Object.freeze(['targeted_coaching', 'formal_retraining', 'escalation_corrective', 'immediate_leadership']);
/** The severity keys a flag snapshot carries. */
export const SEVERITY_KEYS = Object.freeze(['critical', 'high', 'medium']);
/** Case status keys (recurrence design, Concepts). */
export const ACTIVE_STATUSES = Object.freeze(['open', 'action_logged', 'routed']);
export const RESTING_STATUSES = Object.freeze(['resolved', 'adjusted_below_threshold']);

/** Deep-freezes a value so a test can prove a function does not modify its input. */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Flags

/** The flag definitions as they stood when every fixture evaluation was submitted. */
export const FLAG_DEFINITIONS = deepFreeze({
  'CF-01': { kind: 'critical_failure', severity: 'critical', name: 'Unsafe advice given' },
  'RF-04': { kind: 'red_flag', severity: 'high', name: 'Missed follow-up booking' },
  'RF-07': { kind: 'red_flag', severity: 'medium', name: 'Hold without notice' },
});

/**
 * One `content.flags.<code>` entry with its server snapshots. `fields`
 * overrides any of them (for example a severity snapshot taken under an
 * earlier flag definition, or a missing snapshot for an unplaceable case).
 */
export function flagSnapshot(code, fields = {}) {
  const def = FLAG_DEFINITIONS[code];
  if (!def) throw new Error(`Unknown fixture flag ${code}`);
  return {
    evidenceTimestamp: null,
    comment: null,
    commentSnippet: null,
    kind: def.kind,
    severity: def.severity,
    nameSnapshot: def.name,
    ...fields,
  };
}

/** `content.flags` from a list of codes, or an object of code to entry overrides. */
function flagsObject(flags) {
  if (Array.isArray(flags)) return Object.fromEntries(flags.map((code) => [code, flagSnapshot(code)]));
  return { ...flags };
}

// ---------------------------------------------------------------------------
// Time

function zoneOffsetMs(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - ms;
}

/** The UTC instant of a `YYYY-MM-DDTHH:mm` wall-clock time in `timeZone`, as EVAL derives encounterAtIso. */
export function localInstant(local, timeZone = TIMEZONE) {
  const naive = Date.parse(`${local}:00.000Z`);
  const ms = naive - zoneOffsetMs(naive - zoneOffsetMs(naive, timeZone), timeZone);
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------
// Evaluations

/** A minimal frozen configuration snapshot carrying the offered flags as given. */
export function configSnapshot({ programCode = PROGRAM_CODE, offeredFlags = null } = {}) {
  return {
    schemaVersion: 1,
    takenAtIso: '2026-09-01T13:00:00.000Z',
    configRevision: 'cfg-7e21c4a9b03d58f6',
    program: { programCode, name: `${programCode} Navigation Pilot`, revision: 2 },
    rubrics: [],
    classificationBands: [
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ],
    offeredFlags:
      offeredFlags ??
      Object.entries(FLAG_DEFINITIONS).map(([code, def], i) => ({
        flagId: `FLG-${testUlid(311 + i)}`,
        code,
        revision: 1,
        kind: def.kind,
        name: def.name,
        description: `${def.name} (test definition).`,
        severity: def.severity,
        relatedRubricCode: null,
      })),
    organizationName: 'CARE NETWORK',
  };
}

/**
 * Version content. `encounterAtIso` defaults to the instant of
 * `encounterLocal` in New York; pass it explicitly (null included) to override.
 */
export function versionContent(opts = {}) {
  const {
    careNavigatorId = CN_A,
    careNavigatorNameSnapshot = 'Test Navigator One',
    mrn = 'TST-0100-0001',
    encounterLocal = '2026-09-14T10:30',
    timezone = TIMEZONE,
    flags = [],
    overallComment = null,
  } = opts;
  const encounterAtIso = 'encounterAtIso' in opts ? opts.encounterAtIso : encounterLocal == null ? null : localInstant(encounterLocal, timezone);
  return {
    careNavigatorId,
    careNavigatorNameSnapshot,
    mrn,
    encounterTypeId: `ENT-${testUlid(511)}`,
    encounterTypeNameSnapshot: 'Outbound follow-up',
    encounterLocal,
    timezone,
    encounterAtIso,
    sourceReference: null,
    results: {},
    flags: flagsObject(flags),
    overallComment,
  };
}

/** One element of `versions[]`. */
export function versionRecord(versionNumber, { programCode = PROGRAM_CODE, content = versionContent(), reasonKey, offeredFlags = null } = {}) {
  return {
    id: `VER-${testUlid(8000 + versionNumber)}`,
    versionNumber,
    reasonKey: reasonKey ?? (versionNumber === 1 ? 'submitted' : 'encounter_corrected'),
    createdAtIso: '2026-09-20T15:00:00.000Z',
    createdByUserId: versionNumber === 1 ? QAS_USER_ID : QA_LEAD_USER_ID,
    createdByRole: versionNumber === 1 ? 'qas' : 'qa_lead',
    programCode,
    content,
    score: 94,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    configSnapshot: configSnapshot({ programCode, offeredFlags }),
    snippetUses: [],
  };
}

/**
 * An evaluation record in EVAL's shape.
 *   - `versions`: version contents (versionContent results), numbered 1, 2, ...
 *     (or ready-made version records, used as given);
 *   - `counted` / `validatedVersionNumber`: the validation state; the
 *     validated version defaults to the latest;
 *   - `workingContent`: the record's `content` (the working copy), which the
 *     recurrence core must never read.
 */
export function evaluationRecord({
  id,
  programCode = PROGRAM_CODE,
  versions = [versionContent()],
  status = 'closed',
  counted = true,
  validatedVersionNumber,
  deleted = null,
  workingContent,
  versionProgramCode,
} = {}) {
  if (!id) throw new Error('evaluationRecord needs an id such as EV-101');
  const builtVersions = versions.map((v, i) =>
    v && typeof v.versionNumber === 'number' && 'content' in v
      ? v
      : versionRecord(i + 1, { programCode: versionProgramCode === undefined ? programCode : versionProgramCode, content: v }),
  );
  const validated = validatedVersionNumber === undefined ? (counted ? builtVersions.length : null) : validatedVersionNumber;
  return {
    id,
    version: builtVersions.length + 3,
    createdAtIso: '2026-09-14T15:00:00.000Z',
    createdByUserId: QAS_USER_ID,
    updatedAtIso: '2026-09-22T16:00:00.000Z',
    updatedByUserId: QA_LEAD_USER_ID,
    deleted,
    programCode,
    qasUserId: QAS_USER_ID,
    assignedQasUserId: QAS_USER_ID,
    status,
    currentVersionNumber: builtVersions.length,
    content: workingContent ?? (builtVersions.length > 0 ? structuredClone(builtVersions[builtVersions.length - 1].content) : versionContent()),
    versions: builtVersions,
    validation: {
      counted,
      validatedVersionNumber: validated,
      validatedAtIso: validated == null ? null : '2026-09-22T16:00:00.000Z',
      validatedByUserId: validated == null ? null : QA_LEAD_USER_ID,
      basis: validated == null ? null : 'qa_lead_decision',
    },
  };
}

/**
 * A counted evaluation with one validated version: the common case.
 * Options are those of versionContent plus `id`, `programCode`, `status`.
 */
export function countedEvaluation({ id, programCode = PROGRAM_CODE, status = 'closed', ...contentOpts } = {}) {
  return evaluationRecord({ id, programCode, status, versions: [versionContent(contentOpts)] });
}

// ---------------------------------------------------------------------------
// Occurrences

/**
 * An occurrence in the recurrence design's shape (Occurrence fields): exactly
 * evaluationId, duplicateEvaluationIds, encounterAtIso, encounterLocalDate,
 * severitySnapshot, flagKind and flagNameSnapshot.
 */
export function occurrence({
  evaluationId,
  flagCode = 'RF-04',
  encounterLocal = '2026-09-14T10:30',
  timezone = TIMEZONE,
  duplicateEvaluationIds = [],
  severitySnapshot,
  flagKind,
  flagNameSnapshot,
  encounterAtIso,
} = {}) {
  const def = FLAG_DEFINITIONS[flagCode];
  return {
    evaluationId,
    duplicateEvaluationIds,
    encounterAtIso: encounterAtIso ?? localInstant(encounterLocal, timezone),
    encounterLocalDate: encounterLocal.slice(0, 10),
    severitySnapshot: severitySnapshot ?? def.severity,
    flagKind: flagKind ?? def.kind,
    flagNameSnapshot: flagNameSnapshot ?? def.name,
  };
}

// ---------------------------------------------------------------------------
// Recurrence policy

/** The organization default revision the seed inserts (RECUR-POLICY-028, RECUR-SEED-002). */
export const DEFAULT_REVISION = deepFreeze({
  id: `RCR-${testUlid(921)}`,
  revisionNumber: 1,
  thresholds: { targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 },
  criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' },
  lookbackDays: null,
  reason: 'Organization default recurrence policy for the pilot.',
  createdAtIso: '2026-09-01T12:00:00.000Z',
  createdByUserId: ADMIN_USER_ID,
});

/** A valid revision with the given overrides (thresholds and criticalOverride merge). */
export function policyRevision({ thresholds = {}, criticalOverride = {}, ...rest } = {}) {
  return deepFreeze({
    ...structuredClone(DEFAULT_REVISION),
    thresholds: { ...DEFAULT_REVISION.thresholds, ...thresholds },
    criticalOverride: { ...DEFAULT_REVISION.criticalOverride, ...criticalOverride },
    ...rest,
  });
}

/** A recurrence policy record (recurrencePolicies), the organization default unless `programCode` is given. */
export function policyRecord({ id = `RCP-${testUlid(931)}`, programCode = null, revisions = [DEFAULT_REVISION] } = {}) {
  return {
    id,
    version: revisions.length,
    createdAtIso: '2026-09-01T12:00:00.000Z',
    createdByUserId: ADMIN_USER_ID,
    updatedAtIso: '2026-09-01T12:00:00.000Z',
    updatedByUserId: ADMIN_USER_ID,
    programCode,
    revisions: revisions.map((r) => structuredClone(r)),
  };
}

// ---------------------------------------------------------------------------
// IDs and cases

/**
 * A deterministic `newId(prefix)` callback for the prefixes RC and RCE,
 * recording every call in `newId.calls`.
 */
export function createNewId(start = 9000) {
  let n = start;
  const calls = [];
  function newId(prefix) {
    if (prefix !== 'RC' && prefix !== 'RCE') throw new Error(`Unexpected ID prefix ${prefix}`);
    n += 1;
    const id = `${prefix}-${testUlid(n)}`;
    calls.push({ prefix, id });
    return id;
  }
  newId.calls = calls;
  return newId;
}

/** A recurrence case record with the given status, episode and routings (other fields filled). */
export function recurrenceCaseRecord({ status = 'open', episode = 1, routings = [], ...overrides } = {}) {
  const occurrences = [
    occurrence({ evaluationId: 'EV-101', encounterLocal: '2026-09-02T10:00' }),
    occurrence({ evaluationId: 'EV-102', encounterLocal: '2026-09-09T11:00' }),
  ];
  return {
    id: `RC-${testUlid(941)}`,
    version: 3,
    createdAtIso: '2026-09-10T14:00:00.000Z',
    createdByUserId: null,
    updatedAtIso: '2026-09-12T14:00:00.000Z',
    updatedByUserId: null,
    identityKey: `${PROGRAM_CODE}|${CN_A}|RF-04`,
    programCode: PROGRAM_CODE,
    careNavigatorId: CN_A,
    flagCode: 'RF-04',
    flagKind: 'red_flag',
    flagNameSnapshot: 'Missed follow-up booking',
    severity: 'high',
    occurrences,
    count: occurrences.length,
    computedActionKey: 'targeted_coaching',
    requiredActionKey: 'targeted_coaching',
    requiredActionSetAtIso: '2026-09-10T14:00:00.000Z',
    policyId: `RCP-${testUlid(931)}`,
    policyRevisionNumber: 1,
    windowStartDate: null,
    status,
    episode,
    createdCause: { kind: 'reconcile_job', jobRunId: 'JOB-RUN-1' },
    statusHistory: [],
    actionLog: [],
    routings,
    resolutions: [],
    adjustments: [],
    tierChanges: [],
    ...overrides,
  };
}

/** A `routings[]` entry of the given episode. */
export function routingEntry(episode, n = 1) {
  return {
    id: `RCE-${testUlid(950 + n)}`,
    routedAtIso: '2026-09-11T14:00:00.000Z',
    routedByUserId: QA_LEAD_USER_ID,
    toRoles: ['ops_lead', 'program_director'],
    tierKey: 'formal_retraining',
    note: null,
    episode,
  };
}
