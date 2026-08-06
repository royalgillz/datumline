// The Care Navigator overview and profile queries (reporting design: Care
// Navigator Views; API Summary, Query contracts and the shapes table).
//
// - `careNavigatorOverview(snapshot, actor, filter, { now, timezone })`: one
//   row per Care Navigator with a counted evaluation in the period, in the
//   "Needs support first" order; the Insights bundle embeds the same rows.
// - `careNavigatorOverviewQuery(context)`:
//   `POST /api/reports/queries/careNavigatorOverview` (`reports.read`).
// - `careNavigatorProfileQuery(context)`:
//   `POST /api/reports/queries/careNavigatorProfile` (`reports.read`, or
//   Operational Personnel under IAM-VIS-009, computed only over the
//   evaluations they can see; QAS 403 naming `careNavigator.profile.read`).
// - `careNavigatorContext(snapshot, actor, { evaluationId }, { now, timezone })`
//   and `careNavigatorContextQuery(context)`:
//   `POST /api/reports/queries/careNavigatorContext`, the slim profile form
//   behind the evaluation page's Care Navigator context strip.
// Program scope follows each evaluation and case through the reader's
// visibility, never the Care Navigator's own `programCodes`. No MRN is read
// into a result. The queries write nothing.
// Test data only: this module holds no record and no PHI.
import { localDateOf } from '../../../src/domain/dates.js';
import { chartFor, computeMetrics, drillRows, populationFor, trendFigures } from '../../../src/domain/metrics.js';
import { caseLabelFor } from '../../../src/domain/metrics/rows.js';
import { careNavigatorContextQueryRequest, careNavigatorOverviewQueryRequest, careNavigatorProfileQueryRequest } from '../../../src/domain/schemas/reports.js';
import { countedVersion } from '../../../src/domain/workflow.js';
import { AppError } from '../../http/errors.js';

import { checkBody, forbidden, minuteOf } from './metrics.js';

const SCOPE_NAMES = Object.freeze(['preset', 'fromDate', 'toDate', 'programCodes']);
const AVG = Object.freeze({ key: 'quality.avg_score', params: Object.freeze({}) });
const HALF_DAYS = 28;
/** Below this n in either half, Direction is not shown; under this many points the halves read Steady. */
const DIRECTION_MIN_N = 3;
const STEADY_POINTS = 1;
/** Strengths and Development focus use rubrics with at least this n, and need this many such rubrics. */
const RUBRIC_MIN_N = 3;
const RUBRICS_FOR_FOCUS = 4;

const scopeOf = (body) => Object.fromEntries(SCOPE_NAMES.filter((name) => body?.[name] !== undefined).map((name) => [name, body[name]]));
const addDays = (dateKey, days) => new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const hasValue = (figure) => Boolean(figure) && !figure.error && figure.value !== null && figure.value !== undefined;
/** A rating at the one decimal it displays. */
const tenth = (value) => Math.round(value * 10) / 10;
/** Whether the Care Navigator's rating, at its displayed decimal, is below the program's (RPT-PROFILE-022). */
const belowProgram = (own, program) => hasValue(own) && hasValue(program) && tenth(own.value) < tenth(program.value);

/** Up, Steady or Down from the means of the trend window's two 4-week halves; null under n of 3 in a half. */
// @spec RPT-CNAV-008, RPT-CNAV-009, RPT-CNAV-010, RPT-CNAV-011
function directionOf(first, second) {
  if (!hasValue(first) || !hasValue(second) || first.n < DIRECTION_MIN_N || second.n < DIRECTION_MIN_N) return null;
  const diff = second.value - first.value;
  if (Math.abs(diff) < STEADY_POINTS) return 'steady';
  return diff > 0 ? 'up' : 'down';
}

/** The most recent encounter date among the counted evaluations behind drill rows, or null. */
function lastEncounter(rows) {
  return rows.reduce((latest, row) => (row.encounterDate && (!latest || row.encounterDate > latest) ? row.encounterDate : latest), null);
}

/** "Needs support first": active cases desc, Critical Failure occurrences desc, average score asc, then name. */
// @spec RPT-CNAV-015, RPT-CNAV-016
function needsSupportFirst(a, b) {
  const score = (row) => (hasValue(row.avgScore) ? row.avgScore.value : Number.POSITIVE_INFINITY);
  return (
    (b.activeCases.value ?? 0) - (a.activeCases.value ?? 0) ||
    (b.criticalFailureOccurrences.value ?? 0) - (a.criticalFailureOccurrences.value ?? 0) ||
    score(a) - score(b) ||
    a.name.localeCompare(b.name) ||
    (a.careNavigatorId < b.careNavigatorId ? -1 : 1)
  );
}

/** One Care Navigator's trend, halves, active cases and last evaluated date for the overview row and the profile header. */
function navigatorFacts(snapshot, actor, scope, careNavigatorId, at) {
  const filter = { careNavigatorId };
  const trend = trendFigures({ ...scope, filter }, AVG, snapshot, actor, at);
  const { fromWeek, toWeek } = trend.window;
  const half = (fromDate, toDate) => computeMetrics({ programCodes: scope.programCodes, filter, preset: 'custom', fromDate, toDate, metrics: [AVG] }, snapshot, actor, at).values[0];
  const first = half(fromWeek, addDays(fromWeek, HALF_DAYS - 1));
  const second = half(addDays(fromWeek, HALF_DAYS), addDays(toWeek, 6));
  const rows = drillRows({ ...scope, filter, key: 'quality.evaluations', params: {}, part: 'population' }, snapshot, actor, at);
  return { trend, direction: directionOf(first, second), lastEvaluated: lastEncounter(rows) };
}

/** When a period preset's figures next change by the clock alone (the next midnight in the viewer's zone). */
const nextChangeOf = (snapshot, actor, scope, at) => computeMetrics({ ...scopeOf(scope), metrics: [] }, snapshot, actor, at).nextChangeAtIso;

const activeCasesOf = (snapshot, actor, scope, careNavigatorId, at) =>
  computeMetrics({ programCodes: scope.programCodes, filter: { careNavigatorId }, metrics: [{ key: 'queue.recurrence_active', params: {} }] }, snapshot, actor, at).values[0];

/**
 * The Care Navigator overview for a filter `{ preset?, fromDate?, toDate?,
 * programCodes? }`: `{ asOfIso, period, trendWindow: { fromWeek, toWeek }, rows }`.
 */
// @spec RPT-CNAV-002, RPT-CNAV-003, RPT-CNAV-004, RPT-CNAV-005, RPT-CNAV-006, RPT-CNAV-007, RPT-CNAV-012, RPT-CNAV-013, RPT-CNAV-014, RPT-CNAV-015, RPT-CNAV-016
export function careNavigatorOverview(snapshot, actor, filter, { now, timezone }) {
  const at = { now, timezone };
  const scope = scopeOf(filter);
  const keys = ['quality.evaluations', 'quality.avg_score', 'quality.red_flag_occurrences', 'quality.critical_failure_occurrences'];
  const grouped = computeMetrics({ ...scope, metrics: keys.map((key) => ({ key, params: {} })), groupBy: 'care_navigator' }, snapshot, actor, at);
  let trendWindow = null;
  const rows = (grouped.rows ?? [])
    .filter((group) => hasValue(group.metrics[0]) && group.metrics[0].value > 0)
    .map((group) => {
      const [evaluations, avgScore, redFlagOccurrences, criticalFailureOccurrences] = group.metrics;
      const facts = navigatorFacts(snapshot, actor, scope, group.groupKey, at);
      trendWindow ??= facts.trend.window;
      return {
        careNavigatorId: group.groupKey,
        name: group.groupLabel,
        evaluations,
        avgScore,
        trend: facts.trend.figures,
        direction: facts.direction,
        redFlagOccurrences,
        criticalFailureOccurrences,
        activeCases: activeCasesOf(snapshot, actor, scope, group.groupKey, at),
        lastEvaluated: facts.lastEvaluated,
      };
    })
    .sort(needsSupportFirst);
  trendWindow ??= trendFigures(scope, AVG, snapshot, actor, at).window;
  return { asOfIso: grouped.asOfIso, period: grouped.period, trendWindow, rows };
}

/** `POST /api/reports/queries/careNavigatorOverview`. */
// @spec RPT-API-006, RPT-CNAV-001, RPT-PERIOD-018
export async function careNavigatorOverviewQuery({ view, input, actor, meta, snapshot, timezone, cache, storeEpoch, storeRev }) {
  const body = checkBody(careNavigatorOverviewQueryRequest, input, () => ({}));
  if (!actor?.capabilities?.has?.('reports.read')) throw forbidden('careNavigatorOverview', {});
  const asOfIso = minuteOf(view.now);
  const request = scopeOf(body);
  const result = await cache.getOrCompute({ storeEpoch, storeRev, asOfIso, actorUserId: actor.userId, request: { careNavigatorOverview: request } }, async () => {
    const shared = snapshot();
    const at = { now: view.now, timezone };
    return { data: careNavigatorOverview(shared, actor, request, at), nextChangeAtIso: nextChangeOf(shared, actor, request, at) };
  });
  meta.nextChangeAtIso = result.nextChangeAtIso;
  return result.data;
}

// ---------------------------------------------------------------------------
// Profile

/** The Care Navigator IDs an evaluation names: its current record and every version. */
function namedNavigators(evaluation) {
  const ids = new Set();
  for (const content of [evaluation?.content, ...(evaluation?.versions ?? []).map((v) => v?.content)]) if (content?.careNavigatorId) ids.add(content.careNavigatorId);
  if (evaluation?.careNavigatorId) ids.add(evaluation.careNavigatorId);
  return ids;
}

/** The Care Navigator of a reader's current record. */
const currentNavigatorOf = (record) => record?.careNavigatorId ?? record?.content?.careNavigatorId ?? record?.versions?.at(-1)?.content?.careNavigatorId ?? null;

/** Each coaching round of an evaluation the reader sees, oldest first. */
function roundsOf(evaluation) {
  const focusOf = (response) => response?.notes ?? null;
  const acceptedClosures = [evaluation.closure, ...(evaluation.administrativeReopenings ?? []).map((r) => r.priorClosure)].filter((c) => c?.kind === 'coaching_accepted');
  const rounds = (evaluation.coachingHistory ?? [])
    .filter((entry) => entry.submittedAtIso)
    .map((entry) => {
      let outcome = 'submitted';
      if (entry.endedKind === 'returned_to_operations') outcome = 'returned';
      else if (acceptedClosures.some((c) => c.atIso >= entry.submittedAtIso && (!entry.endedAtIso || c.atIso <= entry.endedAtIso))) outcome = 'accepted';
      return { evaluationId: evaluation.id, attemptNumber: entry.attemptNumber ?? null, outcome, submittedAtIso: entry.submittedAtIso, focus: focusOf(entry), correctiveAction: entry.correctiveAction ?? null };
    });
  const response = evaluation.coachingResponse;
  if (response?.submittedAtIso) {
    const accepted = evaluation.status === 'closed' && evaluation.closure?.kind === 'coaching_accepted';
    rounds.push({
      evaluationId: evaluation.id,
      attemptNumber: response.attemptNumber ?? null,
      outcome: accepted ? 'accepted' : 'submitted',
      submittedAtIso: response.submittedAtIso,
      focus: focusOf(response),
      correctiveAction: response.correctiveAction ?? null,
    });
  }
  return rounds;
}

/** The rubric codes, in natural code order (L2 before L10), and their latest names on the counted versions behind drill rows. */
// @spec RPT-PROFILE-019
function rubricsOf(rows, snapshot) {
  const byId = new Map((snapshot.evaluations ?? []).map((e) => [e.id, e]));
  const names = new Map();
  for (const row of rows) {
    for (const [code, result] of Object.entries(countedVersion(byId.get(row.id))?.content?.results ?? {})) {
      if (!names.has(code) || result?.nameSnapshot) names.set(code, result?.nameSnapshot ?? names.get(code) ?? code);
    }
  }
  return [...names.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((rubricCode) => ({ rubricCode, label: names.get(rubricCode) }));
}

/** Two rubric codes from the top (or bottom) of the qualifying rubrics, ties by code. */
function pick(qualifying, direction) {
  return [...qualifying]
    .sort((a, b) => direction * (b.careNavigator.value - a.careNavigator.value) || (a.rubricCode < b.rubricCode ? -1 : 1))
    .slice(0, 2)
    .map((r) => r.rubricCode);
}

/**
 * The profile of one Care Navigator for one reader: `{ careNavigatorId,
 * asOfIso, period, basis, basisEvaluationCount?, header, trend, rubrics, strengths,
 * developmentFocus, flagsAndRecurrence?, coaching }`.
 */
// @spec RPT-PROFILE-001, RPT-PROFILE-002, RPT-PROFILE-003, RPT-PROFILE-004, RPT-PROFILE-005, RPT-PROFILE-006, RPT-PROFILE-007, RPT-PROFILE-008, RPT-PROFILE-009
// @spec RPT-PROFILE-010, RPT-PROFILE-012, RPT-PROFILE-013, RPT-PROFILE-014, RPT-PROFILE-015, RPT-PROFILE-017, MDATA-VIS-010, EVAL-VIS-020
// @spec RPT-PROFILE-021, RPT-PROFILE-022, RPT-PROFILE-023
function careNavigatorProfile(snapshot, actor, record, body, at) {
  const careNavigatorId = record.id;
  const ops = actor.role === 'ops_personnel';
  const scope = scopeOf(body);
  const filter = { careNavigatorId };
  const period = computeMetrics(
    {
      ...scope,
      filter,
      metrics: ['quality.evaluations', 'quality.avg_score', 'quality.red_flag_occurrences', 'quality.critical_failure_occurrences'].map((key) => ({ key, params: {} })),
    },
    snapshot,
    actor,
    at,
  );
  const [evaluations, avgScore, redFlagOccurrences, criticalFailureOccurrences] = period.values;
  const evaluationsAllTime = computeMetrics({ programCodes: scope.programCodes, filter, metrics: [{ key: 'quality.evaluations', params: {} }] }, snapshot, actor, at).values[0];
  const facts = navigatorFacts(snapshot, actor, scope, careNavigatorId, at);

  // Every evaluation the reader sees, current record through the reader's projection.
  const visible = populationFor('queue.critical_open', snapshot, actor).filter((e) => !scope.programCodes || scope.programCodes.includes(e.programCode));
  const programCodes = [...new Set(visible.filter((e) => namedNavigators(e).has(careNavigatorId)).map((e) => e.programCode))].sort();
  const current = visible.map((e) => (typeof snapshot.project === 'function' ? (snapshot.project(actor, 'evaluations', e) ?? e) : e)).filter((e) => currentNavigatorOf(e) === careNavigatorId);

  const countedRows = drillRows({ ...scope, filter, key: 'quality.evaluations', params: {}, part: 'population' }, snapshot, actor, at);
  const codes = rubricsOf(countedRows, snapshot);
  const own = computeMetrics({ ...scope, filter, metrics: codes.map(({ rubricCode }) => ({ key: 'rubric.avg_rating', params: { rubricCode } })) }, snapshot, actor, at).values;
  const programAverage = ops ? [] : computeMetrics({ ...scope, metrics: codes.map(({ rubricCode }) => ({ key: 'rubric.avg_rating', params: { rubricCode } })) }, snapshot, actor, at).values;
  const rubrics = codes
    .map(({ rubricCode, label }, i) => ({
      rubricCode,
      label,
      careNavigator: own[i],
      ...(ops ? {} : { programAverage: programAverage[i], belowProgramAverage: belowProgram(own[i], programAverage[i]) }),
    }))
    .filter((rubric) => rubric.careNavigator.n > 0);
  const qualifying = rubrics.filter((r) => hasValue(r.careNavigator) && r.careNavigator.n >= RUBRIC_MIN_N);
  const focusShown = qualifying.length >= RUBRICS_FOR_FOCUS;

  const scoreChangeAfter = computeMetrics({ ...scope, metrics: [{ key: 'coaching.score_change_after', params: { careNavigatorId } }] }, snapshot, actor, at).values[0];
  // Newest first, as the Evaluations table runs; ties by evaluation ID (RPT-PROFILE-023).
  const rounds = current.flatMap(roundsOf).sort((a, b) => (a.submittedAtIso > b.submittedAtIso ? -1 : a.submittedAtIso < b.submittedAtIso ? 1 : a.evaluationId < b.evaluationId ? -1 : 1));

  const profile = {
    careNavigatorId,
    asOfIso: period.asOfIso,
    period: period.period,
    basis: ops ? 'own_evaluations' : 'program',
    ...(ops ? { basisEvaluationCount: current.length } : {}),
    header: {
      name: record.name,
      programCodes,
      status: record.status ?? null,
      evaluations,
      evaluationsAllTime,
      avgScore,
      redFlagOccurrences,
      criticalFailureOccurrences,
      ...(ops ? {} : { activeCases: activeCasesOf(snapshot, actor, scope, careNavigatorId, at) }),
      lastEvaluated: facts.lastEvaluated,
    },
    trend: { window: facts.trend.window, points: facts.trend.figures },
    // The Overview's score trend chart over the profile's period and programs, for this Care Navigator (RPT-PROFILE-021).
    trendChart: chartFor('score_trend', { ...scope, filter }, snapshot, actor, at),
    rubrics,
    strengths: focusShown ? pick(qualifying, 1) : null,
    developmentFocus: focusShown ? pick(qualifying, -1) : null,
    coaching: { rounds, scoreChangeAfter },
  };
  if (!ops) {
    const occurrences = ['quality.red_flag_occurrences', 'quality.critical_failure_occurrences'].flatMap((key) =>
      drillRows({ ...scope, filter, key, params: {}, part: 'population' }, snapshot, actor, at).map(({ flagCode, flagKind, flagNameSnapshot, encounterDate, evaluationIds }) => ({
        flagCode,
        flagKind,
        flagNameSnapshot,
        encounterDate,
        evaluationIds,
      })),
    );
    const cases = populationFor('recur.opened', snapshot, actor)
      .filter((c) => c.deleted == null && c.careNavigatorId === careNavigatorId && (!scope.programCodes || scope.programCodes.includes(c.programCode)))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      // @spec RPT-PROFILE-020
      .map((c) => ({ id: c.id, label: caseLabelFor(c, snapshot, actor), flagCode: c.flagCode, flagNameSnapshot: c.flagNameSnapshot ?? null, requiredActionKey: c.requiredActionKey, status: c.status, count: c.count ?? null }));
    profile.flagsAndRecurrence = { occurrences, cases };
  }
  return profile;
}

const notFound = () => new AppError({ code: 'NOT_FOUND', status: 404, message: 'No Care Navigator profile with this ID is available to you.' });

/** `POST /api/reports/queries/careNavigatorProfile`. */
// @spec RPT-API-005, RPT-PROFILE-001, RPT-PROFILE-010, RPT-PROFILE-011, RPT-PROFILE-016, IAM-VIS-033, RPT-PERIOD-018, IAM-MRN-004
export async function careNavigatorProfileQuery({ view, input, actor, meta, snapshot, timezone, cache, storeEpoch, storeRev }) {
  const body = checkBody(careNavigatorProfileQueryRequest, input, () => ({}));
  if (!actor?.capabilities?.has?.('careNavigator.profile.read')) {
    throw new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role does not allow Care Navigator profiles.', details: { action: 'careNavigator.profile.read' } });
  }
  const asOfIso = minuteOf(view.now);
  const request = { careNavigatorId: body.careNavigatorId, ...scopeOf(body) };
  const result = await cache.getOrCompute({ storeEpoch, storeRev, asOfIso, actorUserId: actor.userId, request: { careNavigatorProfile: request } }, async () => {
    const shared = snapshot();
    const record = view.get('careNavigators', body.careNavigatorId);
    // IAM's single definition: program scope or an evaluation or case in scope; Operational Personnel by assignment history (IAM-VIS-009).
    if (!record || !shared.canSee(actor, 'careNavigators', record)) return { missing: true };
    const at = { now: view.now, timezone };
    return { data: careNavigatorProfile(shared, actor, record, request, at), nextChangeAtIso: nextChangeOf(shared, actor, scopeOf(request), at) };
  });
  if (result.missing) throw notFound();
  meta.nextChangeAtIso = result.nextChangeAtIso;
  return result.data;
}

// ---------------------------------------------------------------------------
// Context strip

/** The earlier coaching items the strip lists at most. */
const EARLIER_COACHING_LIMIT = 5;
const IN_PROGRESS_STATUSES = Object.freeze(['assigned_ops', 'coaching_delivered']);

/** The reader's current record of an evaluation: IAM's projection when the snapshot carries one. */
const projectedOf = (snapshot, actor, evaluation) => (typeof snapshot.project === 'function' ? (snapshot.project(actor, 'evaluations', evaluation) ?? evaluation) : evaluation);
const currentContentOf = (record) => record?.content ?? record?.versions?.at(-1)?.content ?? null;
/** The rubric codes a content rates 1 or 2. */
const lowRated = (content) => Object.entries(content?.results ?? {}).filter(([, result]) => result?.rating === 1 || result?.rating === 2).map(([code]) => code);

/** One earlier coaching item of an evaluation with a submitted coaching response, or null when it has none. */
// @spec RPT-CONTEXT-006
function earlierCoachingItem(evaluation, rubricCodes) {
  const history = evaluation.coachingHistory ?? [];
  const submitted = [evaluation.coachingResponse, ...history].filter((response) => response?.submittedAtIso);
  if (submitted.length === 0) return null;
  const accepted = [evaluation.closure, ...(evaluation.administrativeReopenings ?? []).map((r) => r.priorClosure)].filter((c) => c?.kind === 'coaching_accepted');
  const returnCount = history.filter((entry) => entry.endedKind === 'returned_to_operations').length;
  let outcome;
  if (IN_PROGRESS_STATUSES.includes(evaluation.status)) outcome = 'in_progress';
  else if (evaluation.status === 'closed' && evaluation.closure?.kind === 'coaching_accepted') outcome = returnCount > 0 ? 'accepted_after_return' : 'accepted_first_pass';
  // A round with a submitted response that is neither open nor accepted was ended by an Administrator reopening.
  else outcome = 'ended_by_reopening';
  const instants = [...submitted.map((r) => r.submittedAtIso), ...history.map((entry) => entry.endedAtIso), ...accepted.map((c) => c.atIso)].filter(Boolean);
  return { evaluationId: evaluation.id, rubricCodes, outcome, returnCount, lastAtIso: instants.sort().at(-1) };
}

/**
 * The Care Navigator context of one evaluation for one reader:
 * `{ careNavigatorId, programCode, asOfIso, basis, trend: { window, points,
 * coachingMarkers }, earlierCoaching, totalEarlierCoaching }`, or null when
 * the reader cannot see the evaluation. Every figure is computed over the
 * evaluations the reader can see, in the evaluation's program, for the Care
 * Navigator of its current record; the trend is the profile's.
 */
// @spec RPT-CONTEXT-001, RPT-CONTEXT-003, RPT-CONTEXT-004, RPT-CONTEXT-005, RPT-CONTEXT-006, RPT-CONTEXT-007, RPT-CONTEXT-008, RPT-CONTEXT-010
export function careNavigatorContext(snapshot, actor, { evaluationId }, { now, timezone }) {
  const at = { now, timezone };
  const evaluation = (snapshot.evaluations ?? []).find((e) => e.id === evaluationId);
  if (!evaluation || evaluation.deleted || !snapshot.canSee(actor, 'evaluations', evaluation)) return null;
  const current = projectedOf(snapshot, actor, evaluation);
  const careNavigatorId = currentNavigatorOf(current);
  const { programCode } = evaluation;
  const scope = { programCodes: [programCode] };

  const trend = trendFigures({ ...scope, filter: { careNavigatorId } }, AVG, snapshot, actor, at);
  const { fromWeek, toWeek } = trend.window;
  const lastDay = addDays(toWeek, 6);
  // Every evaluation of this Care Navigator in this program the reader sees, by its current record.
  const mine = populationFor('queue.critical_open', snapshot, actor).filter((e) => e.programCode === programCode && currentNavigatorOf(projectedOf(snapshot, actor, e)) === careNavigatorId);
  const mineIds = new Set(mine.map((e) => e.id));

  const coachingMarkers = populationFor('coaching.first_pass_acceptance', snapshot, actor)
    .filter((closure) => mineIds.has(closure.evaluationId))
    .map((closure) => ({ closureId: closure.id, evaluationId: closure.evaluationId, dateKey: localDateOf(closure.atIso, timezone) }))
    .filter((marker) => marker.dateKey >= fromWeek && marker.dateKey <= lastDay)
    .map((marker) => ({ ...marker, weekKey: weekOf(marker.dateKey) }))
    .sort((a, b) => (a.dateKey < b.dateKey ? -1 : a.dateKey > b.dateKey ? 1 : a.closureId < b.closureId ? -1 : 1));

  const focus = new Set(lowRated(currentContentOf(current)));
  const earlier =
    focus.size === 0
      ? []
      : mine
          .filter((e) => e.id !== evaluation.id)
          .map((e) => earlierCoachingItem(e, lowRated(countedVersion(e)?.content).filter((code) => focus.has(code))))
          .filter((item) => item && item.rubricCodes.length > 0)
          .sort((a, b) => (a.lastAtIso > b.lastAtIso ? -1 : a.lastAtIso < b.lastAtIso ? 1 : a.evaluationId < b.evaluationId ? -1 : 1));

  return {
    careNavigatorId,
    programCode,
    asOfIso: minuteOf(now),
    basis: actor.role === 'ops_personnel' ? 'own_evaluations' : 'program',
    trend: { window: { fromWeek, toWeek }, points: trend.figures, coachingMarkers },
    earlierCoaching: earlier.slice(0, EARLIER_COACHING_LIMIT),
    totalEarlierCoaching: earlier.length,
  };
}

/** The Monday date key of the week holding a date key: the trend bucket's `basis.fromDate`. */
function weekOf(dateKey) {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return addDays(dateKey, -((day + 6) % 7));
}

/** `POST /api/reports/queries/careNavigatorContext`. */
// @spec RPT-API-014, RPT-CONTEXT-001, RPT-CONTEXT-002
export async function careNavigatorContextQuery({ view, input, actor, meta, snapshot, timezone, cache, storeEpoch, storeRev }) {
  const body = checkBody(careNavigatorContextQueryRequest, input, () => ({}));
  const refused = () =>
    new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role does not allow Care Navigator profiles.', details: { action: 'careNavigator.profile.read' } });
  if (!actor?.capabilities?.has?.('careNavigator.profile.read')) throw refused();
  const asOfIso = minuteOf(view.now);
  const result = await cache.getOrCompute({ storeEpoch, storeRev, asOfIso, actorUserId: actor.userId, request: { careNavigatorContext: { evaluationId: body.evaluationId } } }, async () => {
    const shared = snapshot();
    const at = { now: view.now, timezone };
    const data = careNavigatorContext(shared, actor, body, at);
    if (!data) return { missing: true };
    // The profile permission for this Care Navigator: IAM's single definition (IAM-VIS-009 for Operational Personnel).
    const record = data.careNavigatorId ? view.get('careNavigators', data.careNavigatorId) : null;
    if (!record || !shared.canSee(actor, 'careNavigators', record)) return { refused: true };
    // The trend window moves with today, so the figures change at the next midnight in the viewer's zone.
    return { data, nextChangeAtIso: nextChangeOf(shared, actor, { preset: 'current_week' }, at) };
  });
  if (result.missing) throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'No evaluation with this ID is available to you.' });
  if (result.refused) throw refused();
  meta.nextChangeAtIso = result.nextChangeAtIso;
  return result.data;
}
