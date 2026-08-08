// Typed drill rows of the reporting module (reporting design: Drill rows,
// Row fields). Every row carries `rowType`, `id`, `version` (the stored
// record version behind it, so a fingerprint pair is `<id>:<version>`) and,
// when it belongs to an evaluation, `evaluationId`. An evaluation row
// carries `mrnMasked` and never `mrn`.
import { isLeadOf } from '../capabilities.js';
import { maskMrn } from '../masking.js';
import { caseDisplayLabel } from '../recurrence.js';
import { attemptLiveState, attemptView, effectiveBreach } from '../sla.js';
import { countedVersion } from '../workflow.js';

import { attemptDateKey, encounterDateKey } from './periods.js';

/** The live-state split buckets: SLA's four live states, then the two Data issue buckets. */
// @spec RPT-WORK-021
export const LIVE_STATE_BUCKETS = Object.freeze(['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts']);

/** The SLA live-state key of an evaluation's open attempts at `now`, or null when closed. */
export function liveStateOf(evaluation, now) {
  if (evaluation.status === 'closed') return null;
  const open = (evaluation.slaAttempts ?? []).filter((a) => a.closedAtIso == null);
  if (open.length === 0) return 'no_open_attempt';
  if (open.length > 1) return 'multiple_open_attempts';
  return attemptLiveState(open[0], now);
}

/** SLA's view of the one open attempt at `ctx.asOfIso`, or null when the row has no single open attempt. */
// @spec RPT-DRILL-035
function slaOf(evaluation, slaLiveState, ctx) {
  if (!LIVE_STATE_BUCKETS.slice(0, 4).includes(slaLiveState)) return null;
  const open = evaluation.slaAttempts.find((a) => a.closedAtIso == null);
  return attemptView(open, ctx.asOfIso, ctx.snapshot.users);
}

function nameOf(list, id) {
  return (list ?? []).find((record) => record.id === id)?.name ?? null;
}

const SUMMARY_KEEP = ['status', 'assignedQasUserId', 'createdAtIso'];

/**
 * An evaluation row. `counted` reads the counted version ("as validated"):
 * its ID, program, Care Navigator, encounter date, score, classification and
 * flags; otherwise the reader's current record. A draft seen through the
 * summary projection keeps only the summary fields.
 */
// @spec RPT-DRILL-026, RPT-DRILL-035
export function evaluationRow(evaluation, ctx, { counted = false } = {}) {
  // One row per snapshot, reader, instant and record: the same row serves every figure and drill of a request.
  if (!ROW_CACHE.has(ctx.snapshot)) ROW_CACHE.set(ctx.snapshot, new Map());
  const cache = ROW_CACHE.get(ctx.snapshot);
  const key = `${evaluation.id}|${evaluation.version}|${ctx.actor?.userId}|${ctx.asOfIso}|${counted}`;
  if (!cache.has(key)) cache.set(key, Object.freeze(buildEvaluationRow(evaluation, ctx, counted)));
  return cache.get(key);
}

const ROW_CACHE = new WeakMap();

function buildEvaluationRow(evaluation, ctx, counted) {
  const current = ctx.current(evaluation);
  const base = { rowType: 'evaluation', id: evaluation.id, version: evaluation.version, evaluationId: evaluation.id };
  const slaLiveState = liveStateOf(evaluation, ctx.asOfIso);
  const sla = slaOf(evaluation, slaLiveState, ctx);
  if (!counted && current && !('content' in current)) {
    return { ...base, ...Object.fromEntries(SUMMARY_KEEP.map((field) => [field, current[field] ?? null])), slaLiveState, sla };
  }
  const version = counted ? countedVersion(evaluation) : null;
  const source = version ?? current ?? evaluation;
  const content = source.content ?? {};
  const careNavigatorName = nameOf(ctx.snapshot.careNavigators, content.careNavigatorId);
  const recordedName = content.careNavigatorNameSnapshot ?? null;
  return {
    ...base,
    countedVersionNumber: version?.versionNumber ?? null,
    countedVersionId: version?.id ?? null,
    programCode: source.programCode ?? evaluation.programCode,
    careNavigatorId: content.careNavigatorId ?? null,
    careNavigatorName,
    careNavigatorRecordedAs: recordedName && recordedName !== careNavigatorName ? recordedName : null,
    qasUserId: evaluation.qasUserId ?? null,
    qasName: nameOf(ctx.snapshot.users, evaluation.qasUserId),
    encounterDate: encounterDateKey(content),
    score: source.score ?? null,
    scoreClassification: source.scoreClassification ?? null,
    flags: Object.keys(content.flags ?? {}).sort(),
    status: evaluation.status,
    slaLiveState,
    sla,
    mrnMasked: content.mrnMasked ?? (content.mrn == null ? null : maskMrn(content.mrn)),
  };
}

const BREACH_NAMES_BY_CONTEXT = new WeakMap();

/**
 * The most recent `categoryLabelSnapshot` of each breach category among the
 * effective breaches of the attempts in the period, with the other labels.
 * @returns {Map<string, { label: string, alsoRecordedAs: string[] }>}
 */
export function breachCategoryLabels(ctx) {
  if (BREACH_NAMES_BY_CONTEXT.has(ctx)) return BREACH_NAMES_BY_CONTEXT.get(ctx);
  const seen = new Map();
  const { included } = ctx.inPeriod(ctx.population('sla_attempts'), attemptDateKey);
  for (const attempt of included) {
    const breach = effectiveBreach(attempt, attempt.evaluation.slaAttempts);
    if (!breach?.breachCategoryId || !breach.categoryLabelSnapshot) continue;
    if (!seen.has(breach.breachCategoryId)) seen.set(breach.breachCategoryId, []);
    seen.get(breach.breachCategoryId).push({ label: breach.categoryLabelSnapshot, at: breach.documentedAtIso ?? attempt.closedAtIso ?? '' });
  }
  const labels = new Map();
  for (const [categoryId, entries] of seen) {
    entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const label = entries[0].label;
    labels.set(categoryId, { label, alsoRecordedAs: [...new Set(entries.map((e) => e.label))].filter((l) => l !== label).sort() });
  }
  BREACH_NAMES_BY_CONTEXT.set(ctx, labels);
  return labels;
}

/** An attempt row; the breach of a `documented_on_predecessor` attempt comes from its predecessor. */
// @spec RPT-DRILL-026, RPT-POP-013
export function attemptRow(attempt, evaluation, ctx) {
  const breach = effectiveBreach(attempt, evaluation.slaAttempts);
  const named = breach?.breachCategoryId ? breachCategoryLabels(ctx).get(breach.breachCategoryId) : null;
  return {
    rowType: 'attempt',
    id: attempt.id,
    version: evaluation.version,
    evaluationId: evaluation.id,
    programCode: attempt.programCode ?? evaluation.programCode,
    stageType: attempt.stageType,
    attemptNumber: attempt.attemptNumber,
    startedAtIso: attempt.startedAtIso,
    deadlineIso: attempt.deadlineIso,
    closedAtIso: attempt.closedAtIso ?? null,
    outcome: attempt.closedAtIso == null ? null : (attempt.outcome ?? null),
    breachCategoryId: breach?.breachCategoryId ?? null,
    breachCategoryLabel: named?.label ?? breach?.categoryLabelSnapshot ?? null,
    breachCategoryAlsoRecordedAs: named?.alsoRecordedAs ?? [],
    breachExplanation: breach?.explanation ?? null,
    deletedDraft: evaluation.deleted != null,
  };
}

/**
 * The people who may be named in measured attempt rows for this reader
 * (RPT-EFFORT-008): every worker for an Administrator, else only the workers
 * the reader leads in the attempt's program (IAM `isLeadOf`), read from the
 * full user records of the snapshot.
 */
function namedWorkers(ctx, userIds, programCode) {
  const users = new Map((ctx.snapshot.users ?? []).map((user) => [user.id, user]));
  const viewer = users.get(ctx.actor.userId);
  return userIds
    .filter((userId) => ctx.actor.isAdministrator || isLeadOf(viewer, users.get(userId), programCode))
    .map((userId) => ({ userId, name: users.get(userId)?.name ?? userId }));
}

/**
 * A measured attempt row: the attempt row fields plus `activeMinutes` (the
 * current-method seconds of the attempt's elements over 60), `reportCount`
 * (the count of those elements) and `workers`, each named only under the
 * active-time rule. `elements` are the summed elements, already kept to the
 * current method; no element and no per-person seconds leave the row builder.
 */
// @spec RPT-DRILL-015, RPT-DRILL-025, RPT-EFFORT-008, RPT-EFFORT-010
export function measuredAttemptRow(attempt, elements, ctx) {
  const programCode = attempt.programCode ?? attempt.evaluation.programCode;
  const userIds = [...new Set(elements.map((e) => e.userId))].sort();
  return {
    ...attemptRow(attempt, attempt.evaluation, ctx),
    rowType: 'measured_attempt',
    activeMinutes: elements.reduce((sum, e) => sum + e.activeSeconds, 0) / 60,
    reportCount: elements.length,
    workers: namedWorkers(ctx, userIds, programCode),
  };
}

/** A review decision row; `round` is the decision's position on the evaluation. */
// @spec RPT-DRILL-026, RPT-REVIEW-001
export function decisionRow(decision, evaluation) {
  return {
    rowType: 'decision',
    id: decision.id,
    version: evaluation.version,
    evaluationId: evaluation.id,
    round: decision.round ?? (evaluation.reviewDecisions ?? []).findIndex((d) => d.id === decision.id) + 1,
    decision: decision.decision,
    decidedAtIso: decision.decidedAtIso,
    decidedByUserId: decision.decidedByUserId ?? null,
  };
}

/** The version of an evaluation with the given number. */
export function versionOf(evaluation, versionNumber) {
  return (evaluation.versions ?? []).find((v) => v.versionNumber === versionNumber) ?? null;
}

/**
 * A decision row of `review.return_reasons` (and of its `no_reason_code`
 * exclusion): the decision row plus `returnReasons`, the decision's frozen
 * entries, each with the rubric's `nameSnapshot` in the returned version for
 * a rubric target and null for a header path or the whole evaluation.
 */
// @spec RPT-DRILL-015, RPT-REVIEW-017
export function returnDecisionRow(decision, evaluation) {
  const results = versionOf(evaluation, decision.versionNumber)?.content?.results ?? {};
  const returnReasons = (decision.returnReasonCodes ?? []).map(({ code, labelSnapshot, target }) => {
    const rubricTarget = typeof target === 'string' && Object.hasOwn(results, target);
    return { code, labelSnapshot: labelSnapshot ?? null, target: typeof target === 'string' ? target : null, nameSnapshot: rubricTarget ? (results[target]?.nameSnapshot ?? null) : null };
  });
  return { ...decisionRow(decision, evaluation), returnReasons };
}

/**
 * A rating pair row: one rubric code of one reworked review cycle (a
 * `review_cycles` row), with the validated version's `nameSnapshot`, the two
 * ratings and version numbers and the validating decision's time. It names
 * no QAS, so the agreement figures never read by person.
 */
// @spec RPT-DRILL-015, RPT-DRILL-025, RPT-AGREE-010
export function ratingPairRow(cycle, rubricCode, submitted, validated) {
  return {
    rowType: 'rating_pair',
    id: `${cycle.evaluationId}:${cycle.id}:${rubricCode}`,
    version: cycle.evaluation.version,
    evaluationId: cycle.evaluationId,
    rubricCode,
    nameSnapshot: validated.nameSnapshot ?? null,
    submittedRating: submitted.rating ?? null,
    validatedRating: validated.rating ?? null,
    submittedVersionNumber: cycle.submittedVersionNumber,
    validatedVersionNumber: cycle.validatedVersionNumber,
    decidedAtIso: cycle.decidedAtIso,
  };
}

/** A coaching closure row with its return count. */
// @spec RPT-DRILL-026, RPT-REVIEW-009
export function closureRow(closure, evaluation, { returnCount = 0 } = {}) {
  return { rowType: 'closure', id: closure.id, version: evaluation.version, evaluationId: evaluation.id, kind: closure.kind, atIso: closure.atIso, returnCount };
}

/** A coaching return row (one `coachingHistory[]` entry). */
// @spec RPT-DRILL-026, RPT-REVIEW-010
export function coachingReturnRow(entry, evaluation) {
  return { rowType: 'coaching_return', id: entry.id, version: evaluation.version, evaluationId: evaluation.id, endedAtIso: entry.endedAtIso, endedReason: entry.endedReason ?? null };
}

/**
 * An occurrence row (one call carrying one flag). Its `id` is the
 * representative evaluation and the flag code, which names the occurrence
 * without the MRN its call identity key holds; `version` joins every
 * contributing `<evaluationId>:<version>`.
 */
// @spec RPT-DRILL-026, RPT-QUAL-010
export function occurrenceRow(occurrence) {
  return {
    rowType: 'occurrence',
    id: `${occurrence.evaluationIds[0]}:${occurrence.flagCode}`,
    version: occurrence.evaluations.map((e) => `${e.id}:${e.version}`).join(','),
    evaluationId: occurrence.evaluationIds[0],
    flagCode: occurrence.flagCode,
    flagKind: occurrence.flagKind,
    flagNameSnapshot: occurrence.flagNameSnapshot,
    encounterDate: occurrence.encounterDate,
    evaluationIds: [...occurrence.evaluationIds],
  };
}

/**
 * The case display label of a case for its reader (UI-DS Case display label):
 * the Care Navigator's current name (the ID when the directory has none) and
 * the flag code, plus the program code when the reader holds more than one
 * program (an Administrator: more than one program in `programs`). Shared by
 * every server read model that names a case.
 * @param {{ careNavigatorId: string, flagCode: string, programCode: string }} recurrenceCase
 * @param {{ careNavigators?: object[], programs?: object[] }} directory
 */
// @spec UI-DS-LABEL-044, RPT-DRILL-037, RPT-PROFILE-020, UI-WORK-API-011, UI-NAV-SEARCH-005
export function caseLabelFor(recurrenceCase, { careNavigators, programs }, actor) {
  // IAM's Actor holds programCodes as a Set.
  const withProgram = actor?.isAdministrator ? (programs ?? []).length > 1 : new Set(actor?.programCodes ?? []).size > 1;
  const careNavigatorName = nameOf(careNavigators, recurrenceCase.careNavigatorId) ?? recurrenceCase.careNavigatorId;
  return caseDisplayLabel({ careNavigatorName, flagCode: recurrenceCase.flagCode, programCode: recurrenceCase.programCode }, { withProgram });
}

/** A recurrence case row. */
// @spec RPT-DRILL-026
export function caseRow(recurrenceCase, { episode } = {}) {
  return {
    rowType: 'case',
    id: recurrenceCase.id,
    version: recurrenceCase.version,
    episode: episode ?? recurrenceCase.episode ?? null,
    programCode: recurrenceCase.programCode,
    careNavigatorId: recurrenceCase.careNavigatorId ?? null,
    flagCode: recurrenceCase.flagCode ?? null,
    status: recurrenceCase.status,
    requiredActionKey: recurrenceCase.requiredActionKey ?? null,
  };
}

/**
 * A workflow transition row. One coaching history entry records two
 * transitions (its submission and its return), so the row `id` adds the
 * evaluation and the destination to the history entry ID.
 */
// @spec RPT-DRILL-026
export function transitionRow(transition, evaluation) {
  return {
    rowType: 'transition',
    id: `${evaluation.id}:${transition.historyEntryId}:${transition.to}`,
    historyEntryId: transition.historyEntryId,
    version: evaluation.version,
    evaluationId: evaluation.id,
    from: transition.from,
    to: transition.to,
    atIso: transition.atIso,
    byUserId: transition.byUserId ?? null,
  };
}

/** A rubric result row: one `content.results.<code>` entry of a version. */
// @spec RPT-DRILL-026, RPT-RUBRIC-007
export function rubricResultRow(evaluation, version, code) {
  const result = version.content?.results?.[code] ?? {};
  return {
    rowType: 'rubric_result',
    id: `${evaluation.id}:${code}`,
    version: evaluation.version,
    evaluationId: evaluation.id,
    encounterDate: encounterDateKey(version.content),
    careNavigatorId: version.content?.careNavigatorId ?? null,
    rubricCode: code,
    nameSnapshot: result.nameSnapshot ?? null,
    weightSnapshot: result.weightSnapshot ?? null,
    rating: result.rating ?? null,
    comment: result.comment ?? null,
    evidenceTimestampPresent: typeof result.evidenceTimestamp === 'string' && result.evidenceTimestamp.trim() !== '',
  };
}

/**
 * An evaluator from one `build(ctx, params)` that returns the figure fields,
 * `drillRows` by part and, for a split figure, `groups` (bucket key to rows):
 * `figure` is the build itself and `rows` reads one part, or one bucket
 * when a group is named.
 */
export function evaluatorOf(build) {
  return Object.freeze({
    figure: build,
    rows(ctx, params, part, group) {
      const built = build(ctx, params);
      if (group !== undefined && group !== null) return built.groups?.[group] ?? [];
      return built.drillRows[part] ?? [];
    },
  });
}

/** `{ group: count }` of the groups of a build, every key present. */
export function splitOf(groups) {
  return Object.fromEntries(Object.entries(groups).map(([key, rows]) => [key, rows.length]));
}
