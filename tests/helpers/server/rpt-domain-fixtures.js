// Fixtures for the shared reporting module tests of sub-slice 3c
// (tests/domain/metrics-catalog.test.js, metrics-populations.test.js,
// metrics-counting.test.js, and the metric family tests that build on the
// same records).
//
// Record shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (The Evaluation Record: versions[], validation, reviewDecisions[],
// coachingResponse, coachingHistory[], closure, administrativeReopenings[],
// slaAttempts[]; Counting Rule), docs/intent/sla/sla-design.md (the attempt
// field table and the ownership entry, as src/domain/sla.js openAttempt
// writes them) and docs/intent/recurrence/recurrence-design.md (Recurrence
// Case Record). Contents, configuration snapshots and cases are built on
// recur-domain-fixtures.js, so RECUR's deriveOccurrences reads the same
// records the reporting module reads.
//
// Every evaluation is in program HAVEN (calendar zone America/New_York)
// unless a fixture names NOVA. Encounters fall in September and early
// October 2026 (EDT, UTC-4). The evaluation instant of every test is
// AS_OF_ISO, Monday 2026-10-05 10:00 in New York.
//
// Contract the reporting tests fix where the reporting design leaves the
// shape open (each test file repeats the parts it relies on). Module:
// src/domain/metrics.js (decision G22 of docs/research/slice3/decisions-3.md).
//   - The snapshot a pure reporting function takes is a plain object
//     `{ storeEpoch, storeRev, evaluations, recurrenceCases, users,
//     programCalendars, rubrics, auditEvents, canSee }`: the committed records
//     of the collections reporting reads, by collection name (soft-deleted
//     evaluations included; `users` for names and the Operations team,
//     `programCalendars` for program time zones and business-day lengths,
//     `rubrics` for the library label fallback), the audit events (which
//     reporting never reads), and IAM's `canSee(actor, collection, record)`,
//     which the server passes in because the shared domain module never
//     imports IAM. snapshotOf() builds it with the real
//     server/iam/visibility.js canSee, the fixture users and one calendar per
//     fixture program.
//   - `populationFor(key, snapshot, actor, params)` takes a catalog metric key
//     and returns the rows of that metric's population (RPT-POP-003), after
//     visibility and before any period, program, formula or bucket filter.
//     Rows of an evaluation population carry the evaluation `id`; every other
//     row carries its own `id` (decision, closure, coaching history entry,
//     attempt, case) and `evaluationId`; transition rows carry
//     `{ evaluationId, from, to, atIso }`; closure rows carry `atIso`.
//     `params.page === 'me'` selects the My performance exception of
//     RPT-POP-004.
//   - `computeMetrics(request, snapshot, actor, { now, timezone })` returns
//     `{ asOfIso, storeEpoch, storeRev, nextChangeAtIso, values }`: `asOfIso`
//     is `now` truncated down to the whole minute, `timezone` is the viewer's
//     display zone (settings.organization.timezone, decision G20), and
//     `values[i]` is the MetricValue (or MetricError) of `request.metrics[i]`.
//     `request` is `{ metrics: [{ key, params }], preset?, fromDate?, toDate?,
//     programCodes?, filter? }` with the drill-target names (decision G23);
//     no period field means no period bound; `filter` is a decoded
//     EvaluationFilter.
//   - `drillRows(target, snapshot, actor, { now, timezone })` returns the
//     array of drill rows behind one part of a figure, `target` being the
//     drill request `{ key, params, part, group?, preset?, fromDate?, toDate?,
//     programCodes?, filter? }` and `now` the figure's `asOfIso`. Bucket rows
//     of a split are selected by `group` (for example
//     `awaiting_first_validation`). Evaluation rows carry `id`, occurrence
//     rows `flagNameSnapshot`.
// Every call goes through the adapters at the end of this file, so a change
// of signature is made in one place.
//
// Final location: tests/helpers/server/rpt-domain-fixtures.js (imports below
// are relative to that location).
//
// Test data only: every name, MRN and identifier below is made up.

import { buildActor } from '../../../server/iam/actor.js';
import { canSee } from '../../../server/iam/visibility.js';
import { decodeEvaluationFilter } from '../../../src/domain/evaluationFilter.js';
import * as metrics from '../../../src/domain/metrics.js';
import { NA_RATING } from '../../../src/domain/scoring.js';

import {
  CN_A,
  CN_B,
  configSnapshot as recurConfigSnapshot,
  deepFreeze,
  flagSnapshot,
  localInstant,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  recurrenceCaseRecord,
  routingEntry,
  TIMEZONE,
  versionContent,
} from './recur-domain-fixtures.js';
import { testUlid } from './seeded-random.js';

export { CN_A, CN_B, deepFreeze, flagSnapshot, localInstant, OTHER_PROGRAM_CODE, PROGRAM_CODE, TIMEZONE };

/** The evaluation instant of every reporting test: Monday 2026-10-05 10:00 in New York. */
export const AS_OF_ISO = '2026-10-05T14:00:00.000Z';
export const STORE_EPOCH = 'EPOCH-RPT-01JA4M2Q7X';
export const STORE_REV = 412;

const USER_MS = Date.parse('2026-04-01T00:00:00.000Z');
const HIS_MS = Date.parse('2026-09-01T00:00:00.000Z');

/** A deterministic `HIS-<ULID>` (decisions, closures, coaching responses, reopenings). */
export function his(n) {
  return `HIS-${testUlid(n, HIS_MS)}`;
}

/** A deterministic `ATT-<ULID>`. */
export function att(n) {
  return `ATT-${testUlid(n, HIS_MS)}`;
}

function own(n) {
  return `OWN-${testUlid(n, HIS_MS)}`;
}

// ---------------------------------------------------------------------------
// Users and actors

function user(n, key, role, programCodes) {
  return { id: `USR-${testUlid(n, USER_MS)}`, key, name: `Test ${key}`, email: `${key.toLowerCase()}@test.local`, role, programCodes, status: 'active' };
}

/** The user records of the reporting fixtures (HAVEN unless the key says otherwise). */
export const USERS = deepFreeze({
  admin: user(31, 'admin', 'administrator', []),
  qas: user(32, 'qas', 'qas', [PROGRAM_CODE]),
  qasOther: user(33, 'qasOther', 'qas', [PROGRAM_CODE]),
  qaLead: user(34, 'qaLead', 'qa_lead', [PROGRAM_CODE]),
  qaLeadNova: user(35, 'qaLeadNova', 'qa_lead', [OTHER_PROGRAM_CODE]),
  opsA: user(36, 'opsA', 'ops_personnel', [PROGRAM_CODE]),
  opsB: user(37, 'opsB', 'ops_personnel', [PROGRAM_CODE]),
  opsLead: user(38, 'opsLead', 'ops_lead', [PROGRAM_CODE]),
  director: user(39, 'director', 'program_director', [PROGRAM_CODE]),
});

/** IAM's Actor for a fixture user key. */
export function actorOf(key) {
  if (!USERS[key]) throw new Error(`Unknown fixture user ${key}`);
  return buildActor(USERS[key]);
}

// ---------------------------------------------------------------------------
// Content, versions and evaluations

/** One `content.results.<code>` entry with its server snapshots. */
export function resultEntry(rating, { nameSnapshot = 'Greeting and verification', weightSnapshot = 50, evidenceTimestamp = null } = {}) {
  return { rating, comment: null, commentSnippet: null, evidenceTimestamp, naJustification: null, nameSnapshot, weightSnapshot };
}

const DEFAULT_RESULTS = Object.freeze({
  L1: resultEntry(5, { nameSnapshot: 'Greeting and verification', weightSnapshot: 50 }),
  L2: resultEntry(4, { nameSnapshot: 'Needs assessment', weightSnapshot: 50 }),
});

/**
 * Version content: recur-domain-fixtures' versionContent (Care Navigator,
 * MRN, encounter, flags) plus rubric results, L1 5 and L2 4 by default.
 */
export function rptContent({ results = DEFAULT_RESULTS, ...opts } = {}) {
  return { ...versionContent(opts), results: structuredClone(results) };
}

/** A configuration snapshot with rubrics L1 and L2 (weights 50 and 50) and the offered flags. */
export function rptConfigSnapshot({ programCode = PROGRAM_CODE, rubrics } = {}) {
  return {
    ...recurConfigSnapshot({ programCode }),
    rubrics: rubrics ?? [
      { rubricId: `RUB-${testUlid(221)}`, code: 'L1', revision: 1, name: 'Greeting and verification', description: 'Verifies the caller.', category: 'Communication', weight: 50, ratingGuidance: {}, naCriteria: null },
      { rubricId: `RUB-${testUlid(222)}`, code: 'L2', revision: 1, name: 'Needs assessment', description: 'Finds the need.', category: 'Navigation', weight: 50, ratingGuidance: {}, naCriteria: null },
    ],
  };
}

const VERSION_ROLE = Object.freeze({
  submitted: 'qas',
  rework_resubmitted: 'qas',
  encounter_corrected: 'qa_lead',
  care_navigator_corrected: 'qa_lead',
  admin_reopened: 'administrator',
});

/** One element of `versions[]`; `content` defaults to rptContent(). */
export function rptVersion(
  versionNumber,
  {
    content = rptContent(),
    reasonKey = versionNumber === 1 ? 'submitted' : 'rework_resubmitted',
    createdAtIso = `2026-09-2${Math.min(versionNumber, 9)}T15:00:00.000Z`,
    programCode = PROGRAM_CODE,
    score = 94,
    scoreClassification = 'meets_standard',
    effectiveSeverity = 'meets_standard',
    config,
  } = {},
) {
  const role = VERSION_ROLE[reasonKey] ?? 'qas';
  return {
    id: `VER-${testUlid(9000 + versionNumber)}`,
    versionNumber,
    reasonKey,
    createdAtIso,
    createdByUserId: role === 'qas' ? USERS.qas.id : role === 'qa_lead' ? USERS.qaLead.id : USERS.admin.id,
    createdByRole: role,
    programCode,
    content,
    score,
    scoreClassification,
    effectiveSeverity,
    configSnapshot: config ?? rptConfigSnapshot({ programCode }),
    snippetUses: [],
  };
}

const VALIDATED_STATUSES = new Set(['assigned_ops', 'coaching_delivered', 'closed']);

/**
 * An evaluation record in EVAL's shape.
 *   - `versions`: version records (rptVersion) or contents, numbered 1, 2, ...;
 *   - `counted` defaults to true in assigned_ops, coaching_delivered and
 *     closed; `validatedVersionNumber` defaults to the latest version when
 *     counted and to null otherwise (pass a number with counted false for a
 *     validation removed by a rework return);
 *   - `workingContent` replaces the record's `content`, which otherwise
 *     equals the latest version's content (EVAL invariant 3);
 *   - `score`, `scoreClassification` and `effectiveSeverity` default to the
 *     latest version's, or null on a never-submitted draft.
 */
export function rptEvaluation({
  id,
  programCode = PROGRAM_CODE,
  status = 'closed',
  versions = [rptContent()],
  counted,
  validatedVersionNumber,
  validationBasis = 'qa_lead_decision',
  submittedAtIso,
  qasUserId = USERS.qas.id,
  assignedQasUserId = qasUserId,
  assignedOpsUserId = null,
  opsAssigneeUserIds = [],
  reviewDecisions = [],
  coachingResponse = null,
  coachingHistory = [],
  closure = null,
  administrativeReopenings = [],
  slaAttempts = [],
  deleted = null,
  workingContent,
  score,
  scoreClassification,
  effectiveSeverity,
  timeToSubmitBusinessHours = null,
} = {}) {
  if (!id) throw new Error('rptEvaluation needs an id such as EV-1201');
  const built = versions.map((v, i) => (v && typeof v.versionNumber === 'number' && 'content' in v ? v : rptVersion(i + 1, { programCode, content: v })));
  const latest = built.at(-1) ?? null;
  const isCounted = counted ?? VALIDATED_STATUSES.has(status);
  const validated = validatedVersionNumber === undefined ? (isCounted ? built.length : null) : validatedVersionNumber;
  return {
    id,
    version: built.length + 4,
    createdAtIso: '2026-09-14T15:00:00.000Z',
    createdByUserId: qasUserId,
    updatedAtIso: '2026-09-30T16:00:00.000Z',
    updatedByUserId: USERS.qaLead.id,
    deleted,
    programCode,
    programNameSnapshot: `${programCode} Navigation Pilot`,
    qasUserId,
    qasNameSnapshot: 'Test qas',
    assignedQasUserId,
    assignedOpsUserId,
    assignedOpsNameSnapshot: assignedOpsUserId ? 'Test ops' : null,
    opsAssigneeUserIds,
    status,
    currentVersionNumber: built.length,
    submittedAtIso: submittedAtIso === undefined ? (built[0]?.createdAtIso ?? null) : submittedAtIso,
    closedAtIso: closure?.atIso ?? null,
    content: workingContent ?? (latest ? structuredClone(latest.content) : rptContent()),
    score: score === undefined ? (latest?.score ?? null) : score,
    scoreClassification: scoreClassification === undefined ? (latest?.scoreClassification ?? null) : scoreClassification,
    effectiveSeverity: effectiveSeverity === undefined ? (latest?.effectiveSeverity ?? null) : effectiveSeverity,
    configSnapshot: latest?.configSnapshot ?? null,
    timeToSubmitBusinessHours,
    validation: {
      counted: isCounted,
      validatedVersionNumber: validated,
      validatedAtIso: validated == null ? null : '2026-09-30T16:00:00.000Z',
      validatedByUserId: validated == null ? null : USERS.qaLead.id,
      basis: validated == null ? null : validationBasis,
    },
    versions: built,
    reviewDecisions,
    reworkHistory: [],
    coachingResponse,
    coachingHistory,
    closure,
    administrativeReopenings,
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
    activeTime: [],
    slaAttempts,
  };
}

/** A `reviewDecisions[]` entry. */
export function reviewDecision(n, decision, { versionNumber = 1, decidedAtIso = '2026-09-22T14:00:00.000Z', assignedOpsUserId = null } = {}) {
  return {
    id: his(n),
    decision,
    versionNumber,
    decidedAtIso,
    decidedByUserId: USERS.qaLead.id,
    comment: decision === 'not_escalated' ? 'Reviewed and closed without escalation.' : null,
    instructions: decision === 'assigned_to_operations' ? 'Coach the navigator on the closing summary.' : null,
    assignedOpsUserId,
    completedAttemptId: null,
    returnReasonCodes: decision === 'returned_for_rework' ? [{ code: 'rubric_ambiguous', labelSnapshot: 'Rubric ambiguous', target: { kind: 'whole' } }] : [],
  };
}

/** A `closure` (current, or kept as a reopening's `priorClosure`). */
export function closureEntry(n, kind, atIso) {
  return { id: his(n), kind, atIso, byUserId: USERS.qaLead.id, comment: kind === 'coaching_accepted' ? 'Coaching accepted after review.' : 'Closed without escalation.' };
}

/** A coaching response, submitted by `submittedByUserId` at `submittedAtIso` (a draft when null). */
export function coachingResponseEntry(n, { attemptNumber = 1, submittedByUserId = null, submittedAtIso = null } = {}) {
  return {
    id: his(n),
    attemptNumber,
    status: submittedAtIso ? 'submitted' : 'draft',
    notes: 'Reviewed the call with the navigator.',
    correctiveAction: 'Read back the agreed actions before ending the call.',
    expectedImprovement: 'Closing summary on every call.',
    coachingDeliveredDate: submittedAtIso ? submittedAtIso.slice(0, 10) : null,
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: null },
    savedAtIso: submittedAtIso ?? '2026-09-23T15:00:00.000Z',
    submittedAtIso,
    submittedByUserId,
  };
}

/** A `coachingHistory[]` entry: the response as it stood plus how it ended. */
export function coachingHistoryEntry(response, endedKind, endedAtIso) {
  return {
    ...response,
    endedKind,
    endedReason: endedKind === 'returned_to_operations' ? 'Add the corrective action agreed with the navigator.' : 'Reopened to correct the review.',
    endedByUserId: endedKind === 'returned_to_operations' ? USERS.qaLead.id : USERS.admin.id,
    endedAtIso,
  };
}

/** An `administrativeReopenings[]` entry. */
export function reopeningEntry(n, { sequence = 1, destination = 'qa_lead_review', reopenedAtIso, priorStatus, priorClosure = null, withdrawnOpsUserId = null, createdVersionNumber = 2 } = {}) {
  return {
    id: his(n),
    sequence,
    reason: 'Reopened to correct the review outcome.',
    destination,
    actorUserId: USERS.admin.id,
    reopenedAtIso,
    priorStatus,
    priorClosure,
    withdrawnAttemptId: null,
    openedAttemptId: null,
    createdVersionNumber,
    withdrawnOpsUserId,
  };
}

// ---------------------------------------------------------------------------
// SLA attempts

const STAGE_ROLE = Object.freeze({
  qas_submission: 'qas',
  qas_rework: 'qas',
  qa_lead_review: 'qa_lead',
  qa_lead_verification: 'qa_lead',
  ops_coaching: 'ops_personnel',
});

const CALENDAR_SNAPSHOT = Object.freeze({
  calendarId: `CAL-${testUlid(1)}`,
  revision: 1,
  timezone: TIMEZONE,
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [],
});

/**
 * An SLA attempt in SLA's stored shape. `owners` lists the owning user IDs
 * in order (each later entry a reassignment); an empty list means the QA
 * Lead pool. Open unless `closedAtIso` is given; `closureKind` is
 * `completed` or `withdrawn`, `outcome` the stored outcome of a closed attempt.
 * The default instants are after AS_OF_ISO, so an open attempt is on track.
 */
export function rptAttempt({
  n,
  programCode = PROGRAM_CODE,
  stageType,
  attemptNumber = 1,
  owners = [],
  startedAtIso = '2026-10-01T14:00:00.000Z',
  dueSoonAtIso = '2026-10-06T14:00:00.000Z',
  deadlineIso = '2026-10-07T14:00:00.000Z',
  followUpAtIso = '2026-10-08T14:00:00.000Z',
  closedAtIso = null,
  closureKind = closedAtIso ? 'completed' : null,
  outcome = closedAtIso ? (closureKind === 'withdrawn' ? 'not_applicable' : 'compliant') : null,
  continuesAttemptId = null,
  chainRootAttemptId,
  startBasis = continuesAttemptId ? 'restore_continuation' : 'decision',
} = {}) {
  if (!Object.hasOwn(STAGE_ROLE, stageType)) throw new Error(`Unknown stage type ${stageType}`);
  const id = att(n);
  const entries = owners.length
    ? owners.map((ownerUserId, i) => ({
        id: own(n * 10 + i),
        ownerKind: 'user',
        ownerUserId,
        ownerRole: STAGE_ROLE[stageType],
        ownerNameSnapshot: 'Test owner',
        assignedAtIso: startedAtIso,
        releasedAtIso: i < owners.length - 1 ? startedAtIso : null,
        reason: i === 0 ? null : 'Workload rebalanced.',
        assignedByUserId: i === 0 ? null : USERS.qaLead.id,
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      }))
    : [
        {
          id: own(n * 10),
          ownerKind: 'role_pool',
          ownerUserId: null,
          ownerRole: STAGE_ROLE[stageType],
          ownerNameSnapshot: STAGE_ROLE[stageType],
          assignedAtIso: startedAtIso,
          releasedAtIso: null,
          reason: null,
          assignedByUserId: null,
          alreadyDueSoonAtAssignment: false,
          alreadyOverdueAtAssignment: false,
        },
      ];
  return {
    id,
    programCode,
    stageType,
    attemptNumber,
    startedAtIso,
    startBasis,
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: stageType.startsWith('qa_lead') ? 'medium' : null,
    deadlineIso,
    dueSoonAtIso,
    followUpAtIso,
    calendarSnapshot: { ...CALENDAR_SNAPSHOT, workingDays: [...CALENDAR_SNAPSHOT.workingDays], holidays: [] },
    slaConfigRevisionSnapshot: 1,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    ownershipHistory: entries,
    closedAtIso,
    closureKind,
    closureReason: closedAtIso ? (closureKind === 'withdrawn' ? 'draft_deleted' : 'submitted') : null,
    closedByUserId: closedAtIso ? (owners.at(-1) ?? USERS.qaLead.id) : null,
    outcome,
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: null,
    continuesAttemptId,
    chainRootAttemptId: chainRootAttemptId ?? id,
  };
}

/** The user IDs named in an attempt's ownership history. */
export function attemptOwnerIds(attempt) {
  return attempt.ownershipHistory.map((entry) => entry.ownerUserId).filter((idValue) => idValue != null);
}

// ---------------------------------------------------------------------------
// Snapshot and adapters

/** The stored `programCalendars` record of a fixture program, under CALENDAR_SNAPSHOT. */
function programCalendar(programCode, n) {
  const { calendarId, ...calendar } = CALENDAR_SNAPSHOT;
  return { ...calendar, id: n === 1 ? calendarId : `CAL-${testUlid(n)}`, version: 1, programCode, workingDays: [...calendar.workingDays], holidays: [] };
}

/** The program calendars of HAVEN and NOVA (both America/New_York). */
export const PROGRAM_CALENDARS = deepFreeze([programCalendar(PROGRAM_CODE, 1), programCalendar(OTHER_PROGRAM_CODE, 2)]);

/** The snapshot a pure reporting function reads (see the contract above). */
export function snapshotOf({
  evaluations = [],
  recurrenceCases = [],
  auditEvents = [],
  users = Object.values(USERS),
  programCalendars = PROGRAM_CALENDARS,
  rubrics = [],
  storeEpoch = STORE_EPOCH,
  storeRev = STORE_REV,
} = {}) {
  return { storeEpoch, storeRev, evaluations, recurrenceCases, users, programCalendars, rubrics, auditEvents, canSee };
}

/** metrics.populationFor through the contract above. */
export function populationOf(key, snapshot, actor, params = {}) {
  return metrics.populationFor(key, snapshot, actor, params);
}

/** metrics.computeMetrics at `now` (AS_OF_ISO by default) in the viewer zone. */
export function computeAt(request, snapshot, actor, { now = AS_OF_ISO, timezone = TIMEZONE } = {}) {
  return metrics.computeMetrics(request, snapshot, actor, { now, timezone });
}

/**
 * The MetricValue of one metric. `period` holds `preset` or `fromDate` and
 * `toDate`; `filter` is a decoded EvaluationFilter; `programCodes` narrows scope.
 */
export function valueOf(key, snapshot, actor, { params = {}, period = {}, filter, programCodes, now, timezone } = {}) {
  const request = { metrics: [{ key, params }], ...period };
  if (filter !== undefined) request.filter = filter;
  if (programCodes !== undefined) request.programCodes = programCodes;
  return computeAt(request, snapshot, actor, { now, timezone }).values[0];
}

/** metrics.drillRows for one part of a figure, at the figure's instant. */
export function drillAt(target, snapshot, actor, { now = AS_OF_ISO, timezone = TIMEZONE } = {}) {
  return metrics.drillRows({ params: {}, ...target }, snapshot, actor, { now, timezone });
}

/** Sample values for every parameter name the slice-3 catalog uses. */
export const PARAM_SAMPLES = Object.freeze({
  classification: 'meets_standard',
  flagCode: 'RF-04',
  rubricCode: 'L1',
  careNavigatorId: CN_A,
  tierKey: 'formal_retraining',
  reasonCode: 'rubric_ambiguous',
  stageType: 'qa_lead_review',
  outcome: 'compliant',
  status: 'submitted',
  from: 'submitted',
  to: 'assigned_ops',
  opsUserId: USERS.opsA.id,
  breachCategoryId: 'BRC-01JA4M2Q7X9K3T5V8B0C6D1E2F',
  rate: 'finalized',
  statistic: 'median',
});

/** The parameter names of a catalog entry (`params` is an object or an array of names). */
export function paramNamesOf(entry) {
  if (Array.isArray(entry.params)) return entry.params.map((p) => (typeof p === 'string' ? p : p.name));
  return Object.keys(entry.params ?? {});
}

/** Sample params for a catalog key, one PARAM_SAMPLES value per parameter it names. */
export function sampleParamsFor(key) {
  const entry = metrics.METRICS[key];
  if (!entry) throw new Error(`No catalog entry ${key}`);
  return Object.fromEntries(
    paramNamesOf(entry).map((name) => {
      if (!(name in PARAM_SAMPLES)) throw new Error(`Add a sample value for the parameter ${name} of ${key}.`);
      return [name, PARAM_SAMPLES[name]];
    }),
  );
}

/** The decoded EvaluationFilter that names one Care Navigator. */
export function careNavigatorFilter(careNavigatorId) {
  const { filter, errors } = decodeEvaluationFilter({ careNavigatorId });
  if (errors && Object.keys(errors).length > 0) throw new Error(`Fixture filter rejected: ${JSON.stringify(errors)}`);
  return filter;
}

/** The sorted `id`s of population or drill rows. */
export function idsOf(rows) {
  return rows.map((row) => row.id).sort();
}

/** The sorted distinct evaluation IDs behind population rows. */
export function evaluationIdsOf(rows) {
  return [...new Set(rows.map((row) => row.evaluationId ?? row.id))].sort();
}

// ---------------------------------------------------------------------------
// Counting-rule situations (RPT-COUNT-013): one evaluation each, every one
// carrying the Red Flag RF-04 on a call of its own. `countedVersionNumber`
// is the version reported (null when not counted), `encounterDate` the date
// key reporting and RECUR use (the counted version's, else the latest
// version's), `otherDate` an earlier version's date that must not be used,
// and `awaiting` the quality.awaiting_validation bucket (null when outside it).

function situationContent(mrn, encounterLocal, opts = {}) {
  return rptContent({ mrn, encounterLocal, flags: ['RF-04'], ...opts });
}

/** The counting-rule situations, built fresh on each call. */
export function countingSituations() {
  const situations = [];
  const add = (situation) => situations.push(situation);

  add({
    name: 'draft',
    evaluation: rptEvaluation({
      id: 'EV-1101',
      status: 'draft',
      versions: [],
      submittedAtIso: null,
      workingContent: situationContent('TST-1101-0001', '2026-09-14T10:30'),
      slaAttempts: [rptAttempt({ n: 1101, stageType: 'qas_submission', owners: [USERS.qas.id] })],
    }),
    countedVersionNumber: null,
    encounterDate: '2026-09-14',
    awaiting: null,
  });

  add({
    name: 'submitted and awaiting its first QA Lead decision',
    evaluation: rptEvaluation({
      id: 'EV-1102',
      status: 'submitted',
      versions: [rptVersion(1, { content: situationContent('TST-1102-0001', '2026-09-15T10:30') })],
      slaAttempts: [rptAttempt({ n: 1102, stageType: 'qa_lead_review' })],
    }),
    countedVersionNumber: null,
    encounterDate: '2026-09-15',
    awaiting: 'awaiting_first_validation',
  });

  add({
    name: 'Not Escalated (closed)',
    evaluation: rptEvaluation({
      id: 'EV-1103',
      status: 'closed',
      versions: [rptVersion(1, { content: situationContent('TST-1103-0001', '2026-09-16T10:30') })],
      reviewDecisions: [reviewDecision(1103, 'not_escalated')],
      closure: closureEntry(11031, 'not_escalated', '2026-09-22T14:00:00.000Z'),
    }),
    countedVersionNumber: 1,
    encounterDate: '2026-09-16',
    awaiting: null,
  });

  add({
    name: 'Assigned to Operations, validated on its resubmitted version',
    evaluation: rptEvaluation({
      id: 'EV-1104',
      status: 'assigned_ops',
      versions: [
        rptVersion(1, { content: situationContent('TST-1104-0001', '2026-09-17T10:30') }),
        rptVersion(2, { reasonKey: 'rework_resubmitted', content: situationContent('TST-1104-0001', '2026-09-18T10:30') }),
      ],
      reviewDecisions: [
        reviewDecision(11041, 'returned_for_rework', { versionNumber: 1 }),
        reviewDecision(11042, 'assigned_to_operations', { versionNumber: 2, assignedOpsUserId: USERS.opsA.id }),
      ],
      assignedOpsUserId: USERS.opsA.id,
      opsAssigneeUserIds: [USERS.opsA.id],
      slaAttempts: [rptAttempt({ n: 1104, stageType: 'ops_coaching', owners: [USERS.opsA.id] })],
    }),
    countedVersionNumber: 2,
    encounterDate: '2026-09-18',
    otherDate: '2026-09-17',
    awaiting: null,
  });

  add({
    name: 'Coaching Delivered',
    evaluation: rptEvaluation({
      id: 'EV-1105',
      status: 'coaching_delivered',
      versions: [rptVersion(1, { content: situationContent('TST-1105-0001', '2026-09-21T10:30') })],
      reviewDecisions: [reviewDecision(1105, 'assigned_to_operations', { assignedOpsUserId: USERS.opsA.id })],
      assignedOpsUserId: USERS.opsA.id,
      opsAssigneeUserIds: [USERS.opsA.id],
      coachingResponse: coachingResponseEntry(11051, { submittedByUserId: USERS.opsA.id, submittedAtIso: '2026-09-24T15:00:00.000Z' }),
      slaAttempts: [rptAttempt({ n: 1105, stageType: 'qa_lead_verification' })],
    }),
    countedVersionNumber: 1,
    encounterDate: '2026-09-21',
    awaiting: null,
  });

  add({
    name: 'Closed with coaching accepted',
    evaluation: rptEvaluation({
      id: 'EV-1106',
      status: 'closed',
      versions: [rptVersion(1, { content: situationContent('TST-1106-0001', '2026-09-22T10:30') })],
      reviewDecisions: [reviewDecision(1106, 'assigned_to_operations', { assignedOpsUserId: USERS.opsA.id })],
      opsAssigneeUserIds: [USERS.opsA.id],
      coachingResponse: coachingResponseEntry(11061, { submittedByUserId: USERS.opsA.id, submittedAtIso: '2026-09-24T15:00:00.000Z' }),
      closure: closureEntry(11062, 'coaching_accepted', '2026-09-25T15:00:00.000Z'),
    }),
    countedVersionNumber: 1,
    encounterDate: '2026-09-22',
    awaiting: null,
  });

  add({
    name: 'returned for rework by a QA Lead after an Administrator reopening to QA Lead Review',
    evaluation: rptEvaluation({
      id: 'EV-1107',
      status: 'returned',
      versions: [
        rptVersion(1, { content: situationContent('TST-1107-0001', '2026-09-23T10:30') }),
        rptVersion(2, { reasonKey: 'admin_reopened', content: situationContent('TST-1107-0001', '2026-09-23T10:30') }),
      ],
      counted: false,
      validatedVersionNumber: 2,
      reviewDecisions: [reviewDecision(11071, 'not_escalated'), reviewDecision(11072, 'returned_for_rework', { versionNumber: 2, decidedAtIso: '2026-09-29T14:00:00.000Z' })],
      administrativeReopenings: [reopeningEntry(11073, { reopenedAtIso: '2026-09-28T14:00:00.000Z', priorStatus: 'closed', priorClosure: closureEntry(11074, 'not_escalated', '2026-09-24T14:00:00.000Z') })],
      slaAttempts: [rptAttempt({ n: 1107, stageType: 'qas_rework', owners: [USERS.qas.id] })],
    }),
    countedVersionNumber: null,
    encounterDate: '2026-09-23',
    awaiting: 'awaiting_revalidation',
  });

  add({
    name: 'reopened by an Administrator to QAS Rework',
    evaluation: rptEvaluation({
      id: 'EV-1108',
      status: 'returned',
      versions: [
        rptVersion(1, { content: situationContent('TST-1108-0001', '2026-09-24T10:30') }),
        rptVersion(2, { reasonKey: 'admin_reopened', content: situationContent('TST-1108-0001', '2026-09-24T10:30') }),
      ],
      counted: false,
      validatedVersionNumber: 1,
      reviewDecisions: [reviewDecision(11081, 'not_escalated')],
      administrativeReopenings: [
        reopeningEntry(11082, { destination: 'qas_rework', reopenedAtIso: '2026-09-29T14:00:00.000Z', priorStatus: 'closed', priorClosure: closureEntry(11083, 'not_escalated', '2026-09-25T14:00:00.000Z') }),
      ],
      slaAttempts: [rptAttempt({ n: 1108, stageType: 'qas_rework', owners: [USERS.qas.id] })],
    }),
    countedVersionNumber: null,
    encounterDate: '2026-09-24',
    awaiting: 'awaiting_revalidation',
  });

  add({
    name: 'resubmitted after a rework return and awaiting revalidation',
    evaluation: rptEvaluation({
      id: 'EV-1109',
      status: 'submitted',
      versions: [
        rptVersion(1, { content: situationContent('TST-1109-0001', '2026-09-25T10:30') }),
        rptVersion(2, { reasonKey: 'admin_reopened', content: situationContent('TST-1109-0001', '2026-09-25T10:30') }),
        rptVersion(3, { reasonKey: 'rework_resubmitted', content: situationContent('TST-1109-0001', '2026-09-28T10:30') }),
      ],
      counted: false,
      validatedVersionNumber: 1,
      reviewDecisions: [reviewDecision(11091, 'not_escalated')],
      administrativeReopenings: [
        reopeningEntry(11092, { destination: 'qas_rework', reopenedAtIso: '2026-09-29T14:00:00.000Z', priorStatus: 'closed', priorClosure: closureEntry(11093, 'not_escalated', '2026-09-26T14:00:00.000Z') }),
      ],
      slaAttempts: [rptAttempt({ n: 1109, stageType: 'qa_lead_review' })],
    }),
    countedVersionNumber: null,
    encounterDate: '2026-09-28',
    awaiting: 'awaiting_revalidation',
  });

  add({
    name: 'reopened by an Administrator to QA Lead Review from a counted state',
    evaluation: rptEvaluation({
      id: 'EV-1110',
      status: 'submitted',
      versions: [
        rptVersion(1, { content: situationContent('TST-1110-0001', '2026-09-29T10:30') }),
        rptVersion(2, { reasonKey: 'admin_reopened', content: situationContent('TST-1110-0001', '2026-09-29T10:30') }),
      ],
      counted: true,
      validatedVersionNumber: 2,
      validationBasis: 'admin_reopen',
      reviewDecisions: [reviewDecision(11101, 'not_escalated')],
      administrativeReopenings: [reopeningEntry(11102, { reopenedAtIso: '2026-10-01T14:00:00.000Z', priorStatus: 'closed', priorClosure: closureEntry(11103, 'not_escalated', '2026-09-30T14:00:00.000Z') })],
      slaAttempts: [rptAttempt({ n: 1110, stageType: 'qa_lead_review' })],
    }),
    countedVersionNumber: 2,
    encounterDate: '2026-09-29',
    awaiting: null,
  });

  add({
    name: 'encounter corrected while counted',
    evaluation: rptEvaluation({
      id: 'EV-1111',
      status: 'closed',
      versions: [
        rptVersion(1, { content: situationContent('TST-1111-0001', '2026-09-30T10:30') }),
        rptVersion(2, { reasonKey: 'encounter_corrected', content: situationContent('TST-1111-0001', '2026-10-01T10:30') }),
      ],
      counted: true,
      validatedVersionNumber: 2,
      validationBasis: 'correction',
      reviewDecisions: [reviewDecision(11111, 'not_escalated')],
      closure: closureEntry(11112, 'not_escalated', '2026-10-01T15:00:00.000Z'),
    }),
    countedVersionNumber: 2,
    encounterDate: '2026-10-01',
    otherDate: '2026-09-30',
    awaiting: null,
  });

  add({
    name: 'encounter corrected while not counted',
    evaluation: rptEvaluation({
      id: 'EV-1112',
      status: 'submitted',
      versions: [
        rptVersion(1, { content: situationContent('TST-1112-0001', '2026-10-02T10:30') }),
        rptVersion(2, { reasonKey: 'encounter_corrected', content: situationContent('TST-1112-0001', '2026-10-03T10:30') }),
      ],
      counted: false,
      validatedVersionNumber: null,
      slaAttempts: [rptAttempt({ n: 1112, stageType: 'qa_lead_review' })],
    }),
    countedVersionNumber: null,
    encounterDate: '2026-10-03',
    awaiting: 'awaiting_first_validation',
  });

  add({
    name: 'encounter corrected while not counted, then validated by a QA Lead',
    evaluation: rptEvaluation({
      id: 'EV-1113',
      status: 'closed',
      versions: [
        rptVersion(1, { content: situationContent('TST-1113-0001', '2026-09-08T10:30') }),
        rptVersion(2, { reasonKey: 'encounter_corrected', content: situationContent('TST-1113-0001', '2026-09-09T10:30') }),
      ],
      counted: true,
      validatedVersionNumber: 2,
      reviewDecisions: [reviewDecision(11131, 'not_escalated', { versionNumber: 2 })],
      closure: closureEntry(11132, 'not_escalated', '2026-09-20T15:00:00.000Z'),
    }),
    countedVersionNumber: 2,
    encounterDate: '2026-09-09',
    otherDate: '2026-09-08',
    awaiting: null,
  });

  situations.forEach((situation, i) => {
    situation.careNavigatorId = CN_A;
    const { evaluation } = situation;
    // Every submitted evaluation completed its qas_submission attempt at first submission.
    if (evaluation.submittedAtIso) {
      evaluation.slaAttempts.unshift(
        rptAttempt({
          n: 11900 + i,
          stageType: 'qas_submission',
          owners: [USERS.qas.id],
          startedAtIso: '2026-09-14T15:00:00.000Z',
          dueSoonAtIso: '2026-09-15T14:00:00.000Z',
          deadlineIso: '2026-09-16T14:00:00.000Z',
          followUpAtIso: '2026-09-17T14:00:00.000Z',
          closedAtIso: evaluation.submittedAtIso,
          outcome: evaluation.submittedAtIso > '2026-09-16T14:00:00.000Z' ? 'noncompliant' : 'compliant',
        }),
      );
    }
  });
  return situations;
}

/**
 * A counted evaluation carrying RF-04 for CN_A on version 1, corrected to
 * CN_B by a QA Lead while counted (version 2 counts at once).
 */
export function careNavigatorCorrectionFixture() {
  return rptEvaluation({
    id: 'EV-1121',
    status: 'closed',
    versions: [
      rptVersion(1, { content: rptContent({ careNavigatorId: CN_A, mrn: 'TST-1121-0001', encounterLocal: '2026-09-10T10:30', flags: ['RF-04'] }) }),
      rptVersion(2, {
        reasonKey: 'care_navigator_corrected',
        content: rptContent({ careNavigatorId: CN_B, careNavigatorNameSnapshot: 'Test Navigator Two', mrn: 'TST-1121-0001', encounterLocal: '2026-09-10T10:30', flags: ['RF-04'] }),
      }),
    ],
    counted: true,
    validatedVersionNumber: 2,
    validationBasis: 'correction',
    reviewDecisions: [reviewDecision(11211, 'not_escalated')],
    closure: closureEntry(11212, 'not_escalated', '2026-09-12T15:00:00.000Z'),
  });
}

/** Two counted evaluations auditing the same call (program, Care Navigator, MRN, encounter minute), both carrying RF-07. */
export function duplicateAuditFixture() {
  const content = () => rptContent({ careNavigatorId: CN_A, mrn: 'TST-1131-0001', encounterLocal: '2026-09-11T09:15', flags: ['RF-07'] });
  return [
    rptEvaluation({ id: 'EV-1131', status: 'closed', versions: [rptVersion(1, { content: content() })], closure: closureEntry(11311, 'not_escalated', '2026-09-12T15:00:00.000Z') }),
    rptEvaluation({ id: 'EV-1132', status: 'closed', versions: [rptVersion(1, { content: content() })], closure: closureEntry(11321, 'not_escalated', '2026-09-13T15:00:00.000Z') }),
  ];
}

// ---------------------------------------------------------------------------
// Population world: one store holding every visibility and history case the
// population tests read. IDs of the elements the tests name are in `ids`.

/** The population world, built fresh on each call. */
export function populationWorld() {
  const A = USERS.opsA.id;
  const B = USERS.opsB.id;
  const QAS = USERS.qas.id;
  const QAS2 = USERS.qasOther.id;
  const c = (n, encounterLocal, opts = {}) => rptContent({ mrn: `TST-${n}-0001`, encounterLocal, ...opts });
  const v1 = (n, encounterLocal, opts) => rptVersion(1, { content: c(n, encounterLocal, opts), createdAtIso: '2026-09-21T15:00:00.000Z' });
  const reopenV2 = (n, encounterLocal, opts) => rptVersion(2, { reasonKey: 'admin_reopened', content: c(n, encounterLocal, opts), createdAtIso: '2026-09-26T14:00:00.000Z' });
  const doneQas = (n) => rptAttempt({ n, stageType: 'qas_submission', owners: [QAS], closedAtIso: '2026-09-21T15:00:00.000Z' });
  const doneReview = (n) => rptAttempt({ n, stageType: 'qa_lead_review', closedAtIso: '2026-09-22T14:00:00.000Z' });

  const ids = {
    closures: {},
    reopenings: {},
    decisions: {},
    returns: {},
    attempts: {},
  };

  // EV-1201: currently assigned to opsA.
  const ev1201 = rptEvaluation({
    id: 'EV-1201',
    status: 'assigned_ops',
    versions: [v1(1201, '2026-09-14T10:30', { flags: ['RF-04'] })],
    reviewDecisions: [reviewDecision(12011, 'assigned_to_operations', { assignedOpsUserId: A })],
    assignedOpsUserId: A,
    opsAssigneeUserIds: [A],
    slaAttempts: [doneQas(12011), doneReview(12012), rptAttempt({ n: 12013, stageType: 'ops_coaching', owners: [A] })],
  });

  // EV-1202: closed with coaching opsA submitted, accepted.
  const ev1202Closure = closureEntry(12022, 'coaching_accepted', '2026-09-25T15:00:00.000Z');
  const ev1202 = rptEvaluation({
    id: 'EV-1202',
    status: 'closed',
    versions: [v1(1202, '2026-09-15T10:30')],
    reviewDecisions: [reviewDecision(12021, 'assigned_to_operations', { assignedOpsUserId: A })],
    opsAssigneeUserIds: [A],
    coachingResponse: coachingResponseEntry(12023, { submittedByUserId: A, submittedAtIso: '2026-09-24T15:00:00.000Z' }),
    closure: ev1202Closure,
    slaAttempts: [
      doneQas(12021),
      doneReview(12022),
      rptAttempt({ n: 12023, stageType: 'ops_coaching', owners: [A], closedAtIso: '2026-09-24T15:00:00.000Z' }),
      rptAttempt({ n: 12024, stageType: 'qa_lead_verification', closedAtIso: '2026-09-25T15:00:00.000Z' }),
    ],
  });
  ids.closures.ev1202 = ev1202Closure.id;

  // EV-1203: reassigned from opsA to opsB.
  const ev1203 = rptEvaluation({
    id: 'EV-1203',
    status: 'assigned_ops',
    versions: [v1(1203, '2026-09-16T10:30')],
    reviewDecisions: [reviewDecision(12031, 'assigned_to_operations', { assignedOpsUserId: A })],
    assignedOpsUserId: B,
    opsAssigneeUserIds: [A, B],
    slaAttempts: [doneQas(12031), doneReview(12032), rptAttempt({ n: 12033, stageType: 'ops_coaching', owners: [A, B] })],
  });

  // EV-1204: coaching opsA submitted returned by the QA Lead with opsB named as the next owner.
  const ev1204Returned = coachingHistoryEntry(coachingResponseEntry(12043, { submittedByUserId: A, submittedAtIso: '2026-09-24T15:00:00.000Z' }), 'returned_to_operations', '2026-09-26T15:00:00.000Z');
  const ev1204 = rptEvaluation({
    id: 'EV-1204',
    status: 'assigned_ops',
    versions: [v1(1204, '2026-09-17T10:30')],
    reviewDecisions: [reviewDecision(12041, 'assigned_to_operations', { assignedOpsUserId: A })],
    assignedOpsUserId: B,
    opsAssigneeUserIds: [A, B],
    coachingHistory: [ev1204Returned],
    coachingResponse: coachingResponseEntry(12044, { attemptNumber: 2 }),
    slaAttempts: [
      doneQas(12041),
      doneReview(12042),
      rptAttempt({ n: 12043, stageType: 'ops_coaching', owners: [A], closedAtIso: '2026-09-24T15:00:00.000Z' }),
      rptAttempt({ n: 12044, stageType: 'qa_lead_verification', closedAtIso: '2026-09-26T15:00:00.000Z' }),
      rptAttempt({ n: 12045, stageType: 'ops_coaching', attemptNumber: 2, owners: [B] }),
    ],
  });
  ids.returns.ev1204 = ev1204Returned.id;

  // EV-1205: assigned to opsA, reopened by an Administrator to QA Lead Review.
  const ev1205 = rptEvaluation({
    id: 'EV-1205',
    status: 'submitted',
    versions: [v1(1205, '2026-09-18T10:30'), reopenV2(1205, '2026-09-18T10:30')],
    counted: true,
    validatedVersionNumber: 2,
    validationBasis: 'admin_reopen',
    reviewDecisions: [reviewDecision(12051, 'assigned_to_operations', { assignedOpsUserId: A })],
    opsAssigneeUserIds: [A],
    coachingHistory: [coachingHistoryEntry(coachingResponseEntry(12052), 'administrative_reopening', '2026-09-26T14:00:00.000Z')],
    administrativeReopenings: [reopeningEntry(12053, { reopenedAtIso: '2026-09-26T14:00:00.000Z', priorStatus: 'assigned_ops', withdrawnOpsUserId: A })],
    slaAttempts: [
      doneQas(12051),
      doneReview(12052),
      rptAttempt({ n: 12053, stageType: 'ops_coaching', owners: [A], closedAtIso: '2026-09-26T14:00:00.000Z', closureKind: 'withdrawn' }),
      rptAttempt({ n: 12054, stageType: 'qa_lead_review', attemptNumber: 2 }),
    ],
  });

  // Accepted coaching by opsA, reopened by an Administrator to QA Lead Review;
  // `then` decides what happened after the reopening.
  function acceptedThenReopened(num, encounterLocal, then) {
    const firstClosure = closureEntry(num * 10 + 1, 'coaching_accepted', '2026-09-25T15:00:00.000Z');
    const firstResponse = coachingResponseEntry(num * 10 + 2, { submittedByUserId: A, submittedAtIso: '2026-09-24T15:00:00.000Z' });
    const reopening = reopeningEntry(num * 10 + 3, { reopenedAtIso: '2026-09-26T14:00:00.000Z', priorStatus: 'closed', priorClosure: firstClosure });
    const base = {
      id: `EV-${num}`,
      versions: [v1(num, encounterLocal), reopenV2(num, encounterLocal)],
      reviewDecisions: [reviewDecision(num * 10 + 4, 'assigned_to_operations', { assignedOpsUserId: A })],
      opsAssigneeUserIds: [A],
      coachingHistory: [coachingHistoryEntry(firstResponse, 'administrative_reopening', '2026-09-26T14:00:00.000Z')],
      administrativeReopenings: [reopening],
      slaAttempts: [
        doneQas(num * 10 + 1),
        doneReview(num * 10 + 2),
        rptAttempt({ n: num * 10 + 3, stageType: 'ops_coaching', owners: [A], closedAtIso: '2026-09-24T15:00:00.000Z' }),
        rptAttempt({ n: num * 10 + 4, stageType: 'qa_lead_verification', closedAtIso: '2026-09-25T15:00:00.000Z' }),
      ],
    };
    if (!then) {
      return {
        firstClosure,
        evaluation: rptEvaluation({
          ...base,
          status: 'submitted',
          counted: true,
          validatedVersionNumber: 2,
          validationBasis: 'admin_reopen',
          slaAttempts: [...base.slaAttempts, rptAttempt({ n: num * 10 + 5, stageType: 'qa_lead_review', attemptNumber: 2 })],
        }),
      };
    }
    const secondClosure = closureEntry(num * 10 + 6, 'coaching_accepted', '2026-09-30T15:00:00.000Z');
    return {
      firstClosure,
      secondClosure,
      evaluation: rptEvaluation({
        ...base,
        status: 'closed',
        counted: true,
        validatedVersionNumber: 2,
        reviewDecisions: [...base.reviewDecisions, reviewDecision(num * 10 + 7, 'assigned_to_operations', { versionNumber: 2, decidedAtIso: '2026-09-27T14:00:00.000Z', assignedOpsUserId: then })],
        opsAssigneeUserIds: then === A ? [A] : [A, then],
        coachingResponse: coachingResponseEntry(num * 10 + 8, { attemptNumber: 2, submittedByUserId: then, submittedAtIso: '2026-09-29T15:00:00.000Z' }),
        closure: secondClosure,
        slaAttempts: [
          ...base.slaAttempts,
          rptAttempt({ n: num * 10 + 5, stageType: 'qa_lead_review', attemptNumber: 2, closedAtIso: '2026-09-27T14:00:00.000Z' }),
          rptAttempt({ n: num * 10 + 6, stageType: 'ops_coaching', attemptNumber: 2, owners: [then], closedAtIso: '2026-09-29T15:00:00.000Z' }),
          rptAttempt({ n: num * 10 + 7, stageType: 'qa_lead_verification', attemptNumber: 2, closedAtIso: '2026-09-30T15:00:00.000Z' }),
        ],
      }),
    };
  }

  // EV-1206: accepted (opsA), reopened, awaiting the QA Lead.
  const ev1206 = acceptedThenReopened(1206, '2026-09-19T10:30', null);
  // EV-1207: accepted (opsA), reopened, accepted again with a response opsA submitted.
  const ev1207 = acceptedThenReopened(1207, '2026-09-20T10:30', A);
  // EV-1208: accepted (opsA), reopened, accepted again with a response opsB submitted.
  const ev1208 = acceptedThenReopened(1208, '2026-09-21T10:30', B);
  ids.closures.ev1206Prior = ev1206.firstClosure.id;
  ids.closures.ev1207Prior = ev1207.firstClosure.id;
  ids.closures.ev1207Current = ev1207.secondClosure.id;
  ids.closures.ev1208Prior = ev1208.firstClosure.id;
  ids.closures.ev1208Current = ev1208.secondClosure.id;

  // EV-1209: closed Not Escalated, reopened, closed Not Escalated again (no coaching closure).
  const ev1209Prior = closureEntry(12091, 'not_escalated', '2026-09-23T14:00:00.000Z');
  const ev1209 = rptEvaluation({
    id: 'EV-1209',
    status: 'closed',
    versions: [v1(1209, '2026-09-22T10:30'), reopenV2(1209, '2026-09-22T10:30')],
    reviewDecisions: [reviewDecision(12092, 'not_escalated'), reviewDecision(12093, 'not_escalated', { versionNumber: 2, decidedAtIso: '2026-09-27T14:00:00.000Z' })],
    administrativeReopenings: [reopeningEntry(12094, { reopenedAtIso: '2026-09-26T14:00:00.000Z', priorStatus: 'closed', priorClosure: ev1209Prior })],
    closure: closureEntry(12095, 'not_escalated', '2026-09-27T14:00:00.000Z'),
    slaAttempts: [doneQas(12091), doneReview(12092), rptAttempt({ n: 12093, stageType: 'qa_lead_review', attemptNumber: 2, closedAtIso: '2026-09-27T14:00:00.000Z' })],
  });

  // EV-1210: a live draft of the QAS.
  const ev1210 = rptEvaluation({
    id: 'EV-1210',
    status: 'draft',
    versions: [],
    submittedAtIso: null,
    workingContent: c(1210, '2026-10-02T10:30'),
    slaAttempts: [rptAttempt({ n: 12101, stageType: 'qas_submission', owners: [QAS] })],
  });

  // EV-1211: a soft-deleted draft whose withdrawn attempt has no continuation.
  const ev1211Attempt = rptAttempt({ n: 12111, stageType: 'qas_submission', owners: [QAS], closedAtIso: '2026-10-02T15:00:00.000Z', closureKind: 'withdrawn', outcome: 'noncompliant', dueSoonAtIso: '2026-10-01T18:30:00.000Z', deadlineIso: '2026-10-02T14:00:00.000Z', followUpAtIso: '2026-10-05T14:00:00.000Z' });
  const ev1211 = rptEvaluation({
    id: 'EV-1211',
    status: 'draft',
    versions: [],
    submittedAtIso: null,
    deleted: { atIso: '2026-10-02T15:00:00.000Z', byUserId: QAS, reason: 'Duplicate draft entered by mistake.' },
    workingContent: c(1211, '2026-10-01T10:30'),
    slaAttempts: [ev1211Attempt],
  });
  ids.attempts.deletedDraft = ev1211Attempt.id;

  // EV-1212: a restored draft: the withdrawn attempt and its restore continuation.
  const withdrawn = rptAttempt({ n: 12121, stageType: 'qas_submission', owners: [QAS], closedAtIso: '2026-10-01T15:00:00.000Z', closureKind: 'withdrawn' });
  const continuation = rptAttempt({ n: 12122, stageType: 'qas_submission', owners: [QAS], continuesAttemptId: withdrawn.id, chainRootAttemptId: withdrawn.id, startedAtIso: withdrawn.startedAtIso });
  const ev1212 = rptEvaluation({ id: 'EV-1212', status: 'draft', versions: [], submittedAtIso: null, workingContent: c(1212, '2026-10-01T11:30'), slaAttempts: [withdrawn, continuation] });
  ids.attempts.withdrawnWithContinuation = withdrawn.id;
  ids.attempts.continuation = continuation.id;

  // EV-1213: submitted and awaiting its first QA Lead decision.
  const ev1213 = rptEvaluation({ id: 'EV-1213', status: 'submitted', versions: [v1(1213, '2026-09-23T10:30')], slaAttempts: [doneQas(12131), rptAttempt({ n: 12132, stageType: 'qa_lead_review' })] });

  // EV-1214: a counted evaluation of program NOVA, authored by a QAS of that program.
  const NOVA_QAS = `USR-${testUlid(40, USER_MS)}`;
  const ev1214 = rptEvaluation({
    id: 'EV-1214',
    programCode: OTHER_PROGRAM_CODE,
    qasUserId: NOVA_QAS,
    status: 'closed',
    versions: [rptVersion(1, { programCode: OTHER_PROGRAM_CODE, content: c(1214, '2026-09-24T10:30', { careNavigatorId: CN_B }) })],
    reviewDecisions: [reviewDecision(12141, 'not_escalated')],
    closure: closureEntry(12142, 'not_escalated', '2026-09-25T14:00:00.000Z'),
    slaAttempts: [
      rptAttempt({ n: 12142, programCode: OTHER_PROGRAM_CODE, stageType: 'qas_submission', owners: [NOVA_QAS], closedAtIso: '2026-09-21T15:00:00.000Z' }),
      rptAttempt({ n: 12141, programCode: OTHER_PROGRAM_CODE, stageType: 'qa_lead_review', closedAtIso: '2026-09-25T14:00:00.000Z' }),
    ],
  });

  // EV-1215: a draft of the QAS reassigned to a colleague (no longer visible to the QAS).
  const ev1215Attempt = rptAttempt({ n: 12151, stageType: 'qas_submission', owners: [QAS, QAS2] });
  const ev1215 = rptEvaluation({ id: 'EV-1215', status: 'draft', versions: [], submittedAtIso: null, assignedQasUserId: QAS2, workingContent: c(1215, '2026-10-02T11:30'), slaAttempts: [ev1215Attempt] });
  ids.attempts.reassignedDraft = ev1215Attempt.id;

  // EV-1216: returned for rework by a QA Lead before any validation.
  const ev1216 = rptEvaluation({
    id: 'EV-1216',
    status: 'returned',
    versions: [v1(1216, '2026-09-25T10:30')],
    counted: false,
    reviewDecisions: [reviewDecision(12161, 'returned_for_rework')],
    slaAttempts: [doneQas(12161), doneReview(12162), rptAttempt({ n: 12163, stageType: 'qas_rework', owners: [QAS] })],
  });

  const evaluations = [ev1201, ev1202, ev1203, ev1204, ev1205, ev1206.evaluation, ev1207.evaluation, ev1208.evaluation, ev1209, ev1210, ev1211, ev1212, ev1213, ev1214, ev1215, ev1216];

  const recurrenceCases = [
    recurrenceCaseRecord({ id: `RC-${testUlid(1301)}`, status: 'routed', requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', routings: [routingEntry(1, 1)] }),
    recurrenceCaseRecord({ id: `RC-${testUlid(1302)}`, status: 'open', requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', careNavigatorId: CN_B, identityKey: `${PROGRAM_CODE}|${CN_B}|RF-04`, routings: [] }),
    recurrenceCaseRecord({ id: `RC-${testUlid(1303)}`, status: 'open', requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', flagCode: 'RF-07', identityKey: `${PROGRAM_CODE}|${CN_A}|RF-07`, routings: [] }),
    recurrenceCaseRecord({ id: `RC-${testUlid(1304)}`, programCode: OTHER_PROGRAM_CODE, status: 'routed', requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', identityKey: `${OTHER_PROGRAM_CODE}|${CN_B}|RF-04`, routings: [routingEntry(1, 2)] }),
  ];

  return { evaluations, recurrenceCases, ids };
}

/**
 * The population world plus the records that give every slice-3 catalog
 * figure a non-zero `n` or denominator for at least one fixture actor at
 * AS_OF_ISO over September 2026 to 2026-10-05 (the drill-row invariant,
 * RPT-CAT-006, is then never 0 rows against 0):
 *   - EV-1217: coaching delivered by opsA (verification open), with a
 *     completed ops_coaching attempt owned by opsA and a time to submit;
 *   - EV-1218: assigned to opsA, current effective severity critical, a
 *     counted Critical Failure CF-01, an N/A rating on L1 and a rating of 2
 *     with an evidence timestamp on L2, and an overdue ops_coaching attempt;
 *   - EV-1219: awaiting review with a due-soon qa_lead_review attempt, after
 *     a closed Noncompliant qas_submission attempt documented under
 *     PARAM_SAMPLES.breachCategoryId;
 *   - a recurrence case resolved on 2026-09-28.
 */
export function drillWorld() {
  const world = populationWorld();
  const A = USERS.opsA.id;
  const QAS = USERS.qas.id;
  const c = (n, encounterLocal, opts = {}) => rptContent({ mrn: `TST-${n}-0001`, encounterLocal, ...opts });
  const v1 = (n, encounterLocal, opts, fields = {}) => rptVersion(1, { content: c(n, encounterLocal, opts), createdAtIso: '2026-09-21T15:00:00.000Z', ...fields });
  const doneQas = (n) => rptAttempt({ n, stageType: 'qas_submission', owners: [QAS], startedAtIso: '2026-09-18T14:00:00.000Z', closedAtIso: '2026-09-21T15:00:00.000Z' });
  const doneReview = (n) => rptAttempt({ n, stageType: 'qa_lead_review', startedAtIso: '2026-09-21T15:00:00.000Z', closedAtIso: '2026-09-22T14:00:00.000Z' });

  const ev1217 = rptEvaluation({
    id: 'EV-1217',
    status: 'coaching_delivered',
    versions: [v1(1217, '2026-09-21T10:30')],
    reviewDecisions: [reviewDecision(12171, 'assigned_to_operations', { assignedOpsUserId: A })],
    assignedOpsUserId: A,
    opsAssigneeUserIds: [A],
    coachingResponse: coachingResponseEntry(12172, { submittedByUserId: A, submittedAtIso: '2026-09-29T15:00:00.000Z' }),
    timeToSubmitBusinessHours: 6.5,
    slaAttempts: [
      doneQas(12171),
      doneReview(12172),
      rptAttempt({ n: 12173, stageType: 'ops_coaching', owners: [A], startedAtIso: '2026-09-22T14:00:00.000Z', deadlineIso: '2026-09-30T14:00:00.000Z', closedAtIso: '2026-09-29T15:00:00.000Z' }),
      rptAttempt({ n: 12174, stageType: 'qa_lead_verification', startedAtIso: '2026-09-29T15:00:00.000Z' }),
    ],
  });

  const criticalResults = {
    L1: resultEntry(NA_RATING, { nameSnapshot: 'Greeting and verification', weightSnapshot: 50 }),
    L2: resultEntry(2, { nameSnapshot: 'Needs assessment', weightSnapshot: 50, evidenceTimestamp: '00:03:15' }),
  };
  const ev1218 = rptEvaluation({
    id: 'EV-1218',
    status: 'assigned_ops',
    versions: [v1(1218, '2026-09-22T10:30', { flags: ['CF-01'], results: criticalResults }, { score: 40, scoreClassification: 'critical', effectiveSeverity: 'critical' })],
    reviewDecisions: [reviewDecision(12181, 'assigned_to_operations', { assignedOpsUserId: A })],
    assignedOpsUserId: A,
    opsAssigneeUserIds: [A],
    timeToSubmitBusinessHours: 3,
    slaAttempts: [
      doneQas(12181),
      doneReview(12182),
      rptAttempt({ n: 12183, stageType: 'ops_coaching', owners: [A], startedAtIso: '2026-09-28T14:00:00.000Z', dueSoonAtIso: '2026-09-30T14:00:00.000Z', deadlineIso: '2026-10-01T14:00:00.000Z', followUpAtIso: '2026-10-08T14:00:00.000Z' }),
    ],
  });

  const breached = {
    ...rptAttempt({ n: 12191, stageType: 'qas_submission', owners: [QAS], startedAtIso: '2026-09-30T14:00:00.000Z', dueSoonAtIso: '2026-09-30T18:30:00.000Z', deadlineIso: '2026-10-01T14:00:00.000Z', closedAtIso: '2026-10-02T14:00:00.000Z', outcome: 'noncompliant' }),
    breachedAtIso: '2026-10-01T14:00:00.000Z',
    breachDocumentationStatus: 'documented',
    breach: {
      breachCategoryId: PARAM_SAMPLES.breachCategoryId,
      categoryLabelSnapshot: 'Staffing and workload',
      explanation: 'Two analysts were out and the queue backed up.',
      otherReason: null,
      documentedByUserId: QAS,
      documentedAtIso: '2026-10-02T14:00:00.000Z',
    },
  };
  const ev1219 = rptEvaluation({
    id: 'EV-1219',
    status: 'submitted',
    versions: [rptVersion(1, { content: c(1219, '2026-09-29T10:30'), createdAtIso: '2026-10-02T14:00:00.000Z' })],
    slaAttempts: [breached, rptAttempt({ n: 12192, stageType: 'qa_lead_review', startedAtIso: '2026-10-02T14:00:00.000Z', dueSoonAtIso: '2026-10-05T13:00:00.000Z', deadlineIso: '2026-10-05T18:00:00.000Z', followUpAtIso: '2026-10-06T18:00:00.000Z' })],
  });

  const resolvedCase = recurrenceCaseRecord({
    id: `RC-${testUlid(1305)}`,
    status: 'resolved',
    requiredActionKey: 'targeted_coaching',
    computedActionKey: 'targeted_coaching',
    flagCode: 'RF-07',
    careNavigatorId: CN_B,
    identityKey: `${PROGRAM_CODE}|${CN_B}|RF-07`,
    resolutions: [{ id: his(13051), resolvedAtIso: '2026-09-28T14:00:00.000Z', resolvedByUserId: USERS.qaLead.id, note: 'Verified that the required action was completed.', countAtResolution: 2, episode: 1 }],
  });

  return {
    evaluations: [...world.evaluations, ev1217, ev1218, ev1219],
    recurrenceCases: [...world.recurrenceCases, resolvedCase],
    ids: world.ids,
  };
}

/** Every attempt of the given evaluations whose ownership history names the user. */
export function attemptsOwnedBy(evaluations, userId) {
  return evaluations.flatMap((evaluation) => evaluation.slaAttempts.filter((attempt) => attemptOwnerIds(attempt).includes(userId)));
}
