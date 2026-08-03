// The SLA, recurrence and Operations metric family (reporting design: Metric
// Catalog, SLA (attempts), Recurrence (cases) and Operations team). SLA
// figures read the SLA attempts population at `asOfIso` through SLA's own
// outcome and counting functions; recurrence figures read the visible case
// records; Operations figures restrict the review and coaching events and the
// `ops_coaching` attempts to one Operational Personnel user ID.
import { addBusinessHours, businessHoursBetween } from '../../businessHours.js';
import { isActiveCase } from '../../recurrence.js';
import { attemptElapsedBusinessHours, attemptLiveState, effectiveBreach, isCountedForCompliance, slaAttemptOutcome } from '../../sla.js';

import { attemptDateKey, caseOpeningDateKeys, caseResolutionDateKeys } from '../periods.js';
import { populationRows } from '../populations.js';
import { attemptRow, breachCategoryLabels, caseRow, closureRow, coachingReturnRow, evaluationRow, evaluatorOf, splitOf } from '../rows.js';
import { closuresInPeriod, returnsInPeriod } from './quality.js';

/** The `sla.queue_aging` buckets, Overdue first, then by remaining business hours. */
// @spec RPT-SLA-013
export const SLA_QUEUE_AGING_BUCKETS = Object.freeze(['overdue', 'under_2h', 'from_2_to_8h', 'from_8_to_24h', 'over_24h']);
/** Lower bounds (inclusive) in remaining business hours of the buckets after `under_2h`. */
export const SLA_QUEUE_AGING_BOUNDARIES_HOURS = Object.freeze([2, 8, 24]);

const MEMO = new WeakMap();

/** One computation per request context and name. */
function memo(ctx, name, compute) {
  if (!MEMO.has(ctx)) MEMO.set(ctx, new Map());
  const cache = MEMO.get(ctx);
  if (!cache.has(name)) cache.set(name, compute());
  return cache.get(name);
}

/** `{ reason: count }` of a `selectInPeriod` exclusion, without the zero counts. */
function excludedOf(excluded) {
  const n = excluded?.missing_encounter_date?.length ?? 0;
  return n > 0 ? { missing_encounter_date: n } : {};
}

function countFigure(rows, excluded = {}, extra = {}) {
  return { value: rows.length, n: rows.length, excluded, drillRows: { population: rows }, ...extra };
}

function rateFigure(numeratorRows, denominatorRows, excluded = {}, extra = {}) {
  return { numerator: numeratorRows.length, denominator: denominatorRows.length, n: denominatorRows.length, excluded, drillRows: { numerator: numeratorRows, denominator: denominatorRows }, ...extra };
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const ms = (iso) => Date.parse(iso);
const isOpen = (attempt) => attempt.closedAtIso == null;
const toAttemptRow = (ctx) => (attempt) => attemptRow(attempt, attempt.evaluation, ctx);

// ---------------------------------------------------------------------------
// SLA attempts

/** The SLA attempts dated in the period by attempt date (closedAtIso, else startedAtIso, in the attempt's zone). */
function attemptsInPeriod(ctx) {
  return memo(ctx, 'attempts', () => {
    const { included, excluded } = ctx.inPeriod(ctx.population('sla_attempts'), attemptDateKey);
    return { included, excluded: excludedOf(excluded) };
  });
}

/** The deadlines of open attempts still ahead of `asOfIso`: the instants an open attempt turns open Noncompliant. */
const openDeadlines = (attempts) => attempts.filter(isOpen).map((a) => a.deadlineIso);

// @spec RPT-SLA-002, RPT-SLA-015, SLA-RATE-007, SLA-RATE-008
function attempts(ctx) {
  const { included, excluded } = attemptsInPeriod(ctx);
  return countFigure(included.map(toAttemptRow(ctx)), excluded);
}

// @spec RPT-SLA-004, RPT-SLA-015
function repeatedAttempts(ctx) {
  const { included, excluded } = attemptsInPeriod(ctx);
  return countFigure(included.filter((a) => a.attemptNumber > 1).map(toAttemptRow(ctx)), excluded);
}

// @spec RPT-SLA-003, RPT-SLA-015
function distinctEvaluations(ctx) {
  const { included, excluded } = attemptsInPeriod(ctx);
  const evaluations = [...new Map(included.map((a) => [a.evaluation.id, a.evaluation])).values()];
  return countFigure(evaluations.map((e) => evaluationRow(e, ctx)), excluded);
}

// @spec RPT-SLA-005, RPT-SLA-006, RPT-SLA-001
function outcome(ctx, params) {
  const { included, excluded } = attemptsInPeriod(ctx);
  const chosen = included.filter((a) => slaAttemptOutcome(a, ctx.asOfIso) === params.outcome);
  const toRow = toAttemptRow(ctx);
  const extra = { nextChangeCandidates: openDeadlines(included) };
  if (params.outcome === 'noncompliant') {
    const groups = { closed: chosen.filter((a) => !isOpen(a)).map(toRow), open: chosen.filter(isOpen).map(toRow) };
    return countFigure([...groups.closed, ...groups.open], excluded, { ...extra, groups, split: splitOf(groups) });
  }
  return countFigure(chosen.map(toRow), excluded, extra);
}

/**
 * Both SLA compliance rates over a set of attempts at `asOfIso`: the
 * numerator is the closed Compliant attempts; the finalized denominator adds
 * the closed Noncompliant ones, the including-open denominator also the open
 * Noncompliant ones. Only attempts `isCountedForCompliance` enters.
 */
// @spec RPT-SLA-001, SLA-RATE-001, SLA-RATE-002, SLA-RATE-003
function complianceFigure(ctx, selected, rate, excluded) {
  const counted = selected.filter((a) => isCountedForCompliance(a, a.evaluation.slaAttempts, ctx.asOfIso));
  const numerator = counted.filter((a) => !isOpen(a) && slaAttemptOutcome(a, ctx.asOfIso) === 'compliant');
  const denominator = rate === 'including_open' ? counted : counted.filter((a) => !isOpen(a));
  const toRow = toAttemptRow(ctx);
  const extra = rate === 'including_open' ? { nextChangeCandidates: openDeadlines(selected) } : {};
  return rateFigure(numerator.map(toRow), denominator.map(toRow), excluded, extra);
}

// @spec RPT-SLA-007, RPT-SLA-015
function finalizedCompliance(ctx) {
  const { included, excluded } = attemptsInPeriod(ctx);
  return complianceFigure(ctx, included, 'finalized', excluded);
}

// @spec RPT-SLA-008, RPT-SLA-014, RPT-SLA-015, SLA-RATE-004
function complianceInclOpen(ctx) {
  const { included, excluded } = attemptsInPeriod(ctx);
  return complianceFigure(ctx, included, 'including_open', excluded);
}

// @spec RPT-SLA-009
function stageCompliance(ctx, params) {
  const { included, excluded } = attemptsInPeriod(ctx);
  return complianceFigure(ctx, included.filter((a) => a.stageType === params.stageType), params.rate, excluded);
}

/** Closed Noncompliant attempts whose effective breach (the predecessor's for `documented_on_predecessor`) names the category. */
// @spec RPT-SLA-010, RPT-SLA-015
function breachesByCategory(ctx, params) {
  const { included, excluded } = attemptsInPeriod(ctx);
  const chosen = included.filter(
    (a) => !isOpen(a) && a.outcome === 'noncompliant' && effectiveBreach(a, a.evaluation.slaAttempts)?.breachCategoryId === params.breachCategoryId,
  );
  const named = breachCategoryLabels(ctx).get(params.breachCategoryId);
  return countFigure(chosen.map(toAttemptRow(ctx)), excluded, { label: named?.label ?? null, alsoRecordedAs: named?.alsoRecordedAs ?? [] });
}

// @spec RPT-SLA-011, RPT-SLA-015
function medianDuration(ctx, params) {
  const { included, excluded } = attemptsInPeriod(ctx);
  const closed = included.filter((a) => !isOpen(a) && a.stageType === params.stageType);
  return {
    value: median(closed.map((a) => attemptElapsedBusinessHours(a, ctx.asOfIso))),
    n: closed.length,
    excluded,
    drillRows: { population: closed.map(toAttemptRow(ctx)) },
  };
}

/** The queue aging bucket of an open attempt at `asOfIso`; "under 2h" is strictly below 2 remaining business hours. */
function agingBucketOf(remaining) {
  const [two, eight, day] = SLA_QUEUE_AGING_BOUNDARIES_HOURS;
  if (remaining < two) return 'under_2h';
  if (remaining < eight) return 'from_2_to_8h';
  if (remaining < day) return 'from_8_to_24h';
  return 'over_24h';
}

/**
 * Every open attempt in scope (no period), bucketed by the business hours
 * left to its deadline at `asOfIso`; past the deadline it is Overdue. The
 * figure changes when an attempt's remaining hours fall to a boundary or its
 * deadline passes.
 */
// @spec RPT-SLA-012, RPT-SLA-013, RPT-SLA-015
function queueAging(ctx) {
  const groups = Object.fromEntries(SLA_QUEUE_AGING_BUCKETS.map((bucket) => [bucket, []]));
  const candidates = [];
  const toRow = toAttemptRow(ctx);
  for (const attempt of ctx.population('sla_attempts').filter(isOpen)) {
    if (ms(ctx.asOfIso) > ms(attempt.deadlineIso)) {
      groups.overdue.push(toRow(attempt));
      continue;
    }
    const remaining = businessHoursBetween(ctx.asOfIso, attempt.deadlineIso, attempt.calendarSnapshot, ctx.asOfIso);
    groups[agingBucketOf(remaining)].push(toRow(attempt));
    candidates.push(attempt.deadlineIso);
    for (const boundary of SLA_QUEUE_AGING_BOUNDARIES_HOURS) {
      if (remaining > boundary) candidates.push(addBusinessHours(ctx.asOfIso, remaining - boundary, attempt.calendarSnapshot, ctx.asOfIso));
    }
  }
  return countFigure(Object.values(groups).flat(), {}, { groups, split: splitOf(groups), nextChangeCandidates: candidates });
}

// ---------------------------------------------------------------------------
// Recurrence cases

// shortcut: the default policy's Critical override tier; reading each case's own policy revision needs `recurrencePolicies` in the snapshot.
const CRITICAL_OVERRIDE = Object.freeze({ severity: 'critical', tierKey: 'immediate_leadership' });

/** Active visible cases whose `requiredActionKey` is the tier, with the count of Critical override cases among them. */
// @spec RPT-CASES-001
function activeByTier(ctx, params) {
  const chosen = ctx.population('recurrence_cases').filter((c) => isActiveCase(c.status) && c.requiredActionKey === params.tierKey);
  const override = chosen.filter((c) => c.severity === CRITICAL_OVERRIDE.severity && c.requiredActionKey === CRITICAL_OVERRIDE.tierKey);
  return countFigure(
    chosen.map((c) => caseRow(c)),
    {},
    { markers: { critical_override: override.length } },
  );
}

/** Each opening of a case (its creation, episode 1, and each reopening from rest) with its date key in the program zone. */
function openingsOf(ctx, recurrenceCase) {
  const reopenings = (recurrenceCase.statusHistory ?? []).filter((h) => h.toStatus === 'open' && h.fromStatus != null && !isActiveCase(h.fromStatus));
  const events = [{ atIso: recurrenceCase.createdAtIso, episode: 1 }, ...reopenings.map((h) => ({ atIso: h.atIso, episode: h.episode }))];
  const keys = caseOpeningDateKeys(recurrenceCase, ctx.calendarFor(recurrenceCase.programCode));
  return events.map((e, i) => ({ ...e, case: recurrenceCase, dateKey: keys[i] }));
}

/** Each resolution of a case with its date key in the program zone. */
function resolutionsOf(ctx, recurrenceCase) {
  const keys = caseResolutionDateKeys(recurrenceCase, ctx.calendarFor(recurrenceCase.programCode));
  return (recurrenceCase.resolutions ?? []).map((r, i) => ({ ...r, case: recurrenceCase, dateKey: keys[i] }));
}

const byDateKey = (event) => event.dateKey;

// @spec RPT-CASES-002
function opened(ctx) {
  const { included, excluded } = ctx.inPeriod(ctx.population('recurrence_cases').flatMap((c) => openingsOf(ctx, c)), byDateKey);
  return countFigure(included.map((o) => caseRow(o.case, { episode: o.episode })), excludedOf(excluded));
}

function resolutionsInPeriod(ctx) {
  return memo(ctx, 'resolutions', () => ctx.inPeriod(ctx.population('recurrence_cases').flatMap((c) => resolutionsOf(ctx, c)), byDateKey));
}

// @spec RPT-CASES-003
function resolved(ctx) {
  const { included, excluded } = resolutionsInPeriod(ctx);
  return countFigure(included.map((r) => caseRow(r.case, { episode: r.episode })), excludedOf(excluded));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar days between two date keys. */
const daysBetween = (fromKey, toKey) => Math.round((ms(`${toKey}T00:00:00Z`) - ms(`${fromKey}T00:00:00Z`)) / DAY_MS);

/**
 * Median calendar days, in the program zone, from the opening of each
 * resolution's episode to the resolution, over the resolutions in the
 * period. No resolution rate is offered (RPT-CASES-005).
 */
// @spec RPT-CASES-004, RPT-CASES-005
function medianDaysToResolve(ctx) {
  const { included, excluded } = resolutionsInPeriod(ctx);
  const days = [];
  const rows = [];
  let unmatched = 0;
  for (const r of included) {
    const opening = openingsOf(ctx, r.case).filter((o) => o.episode === (r.episode ?? 1)).at(-1);
    if (!opening?.dateKey || !r.dateKey) {
      unmatched += 1;
      continue;
    }
    days.push(daysBetween(opening.dateKey, r.dateKey));
    rows.push(caseRow(r.case, { episode: r.episode }));
  }
  const out = excludedOf(excluded);
  if (unmatched > 0) out.invalid_record = unmatched;
  return { value: median(days), n: days.length, excluded: out, drillRows: { population: rows } };
}

// ---------------------------------------------------------------------------
// Operations team

const liveEvaluations = (ctx, test) => ctx.population('live_evaluations').filter(test);

function openCoachingOf(ctx, opsUserId) {
  return liveEvaluations(ctx, (e) => e.status === 'assigned_ops' && e.assignedOpsUserId === opsUserId);
}

const openCoachingAttempt = (evaluation) => (evaluation.slaAttempts ?? []).find((a) => a.stageType === 'ops_coaching' && isOpen(a)) ?? null;

// @spec RPT-OPS-001, RPT-OPS-007
function opsOpenCoaching(ctx, params) {
  return countFigure(openCoachingOf(ctx, params.opsUserId).map((e) => evaluationRow(e, ctx)));
}

// @spec RPT-OPS-002, RPT-OPS-007
function opsOverdue(ctx, params) {
  const rows = [];
  const candidates = [];
  for (const evaluation of openCoachingOf(ctx, params.opsUserId)) {
    const attempt = openCoachingAttempt(evaluation);
    if (!attempt) continue;
    const state = attemptLiveState(attempt, ctx.asOfIso);
    if (state === 'overdue' || state === 'overdue_follow_up') rows.push(evaluationRow(evaluation, ctx));
    else candidates.push(attempt.deadlineIso);
  }
  return countFigure(rows, {}, { nextChangeCandidates: candidates });
}

// @spec RPT-OPS-003, RPT-OPS-007
function opsAwaitingVerification(ctx, params) {
  const chosen = liveEvaluations(ctx, (e) => e.status === 'coaching_delivered' && e.coachingResponse?.submittedByUserId === params.opsUserId);
  return countFigure(chosen.map((e) => evaluationRow(e, ctx)));
}

/**
 * The user who submitted the coaching a closure accepted: the current
 * `coachingResponse` for the current closure; for a prior closure, the
 * response an Administrator reopening moved into `coachingHistory[]` after it.
 */
function acceptedCoachOf(closure) {
  const evaluation = closure.evaluation;
  if (closure.current) return evaluation.coachingResponse?.submittedByUserId ?? null;
  const at = ms(closure.atIso);
  const ended = (evaluation.coachingHistory ?? [])
    .filter((h) => h.endedKind === 'administrative_reopening' && ms(h.endedAtIso) >= at)
    .sort((a, b) => ms(a.endedAtIso) - ms(b.endedAtIso));
  return ended[0]?.submittedByUserId ?? null;
}

// @spec RPT-OPS-004, RPT-OPS-007
function opsFirstPassAcceptance(ctx, params) {
  const rows = closuresInPeriod(ctx)
    .filter(({ closure }) => acceptedCoachOf(closure) === params.opsUserId)
    .map(({ row }) => row);
  return rateFigure(rows.filter((row) => row.returnCount === 0), rows);
}

// @spec RPT-OPS-005, RPT-OPS-007
function opsReturns(ctx, params) {
  return countFigure(
    returnsInPeriod(ctx)
      .filter((h) => h.submittedByUserId === params.opsUserId)
      .map((h) => coachingReturnRow(h, h.evaluation)),
  );
}

/** The owner of an attempt at its completion (the ownership entry in effect at `closedAtIso`), or its current owner while open. */
function ownerAtCompletion(attempt) {
  const at = ms(attempt.closedAtIso ?? attempt.startedAtIso);
  const entries = attempt.ownershipHistory ?? [];
  const inEffect = attempt.closedAtIso == null ? entries : entries.filter((entry) => ms(entry.assignedAtIso) <= at);
  return inEffect.at(-1)?.ownerUserId ?? null;
}

// @spec RPT-OPS-006, RPT-OPS-007
function opsCoachingCompliance(ctx, params) {
  const { included, excluded } = attemptsInPeriod(ctx);
  const owned = included.filter((a) => a.stageType === 'ops_coaching' && ownerAtCompletion(a) === params.opsUserId);
  return complianceFigure(ctx, owned, params.rate, excluded);
}

/**
 * The Operations team for a viewer, by user ID in name order: the active
 * Operational Personnel whose programs intersect the viewer's scope, plus
 * any one, deactivated or with programs outside that scope, who still holds
 * open coaching (an `assigned_ops` evaluation assigned to them) that the
 * viewer can see.
 */
// @spec RPT-OPS-008, RPT-OPS-009
export function operationsTeam({ snapshot, actor }) {
  const inScope = (user) => actor.isAdministrator || (user.programCodes ?? []).some((code) => actor.programCodes?.has(code));
  const holdingWork = new Set(
    populationRows('live_evaluations', snapshot, actor)
      .filter((e) => e.status === 'assigned_ops' && e.assignedOpsUserId != null)
      .map((e) => e.assignedOpsUserId),
  );
  return (snapshot.users ?? [])
    .filter((user) => user.role === 'ops_personnel')
    .filter((user) => holdingWork.has(user.id) || (user.status !== 'inactive' && inScope(user)))
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || (a.id < b.id ? -1 : 1))
    .map((user) => user.id);
}

/** The SLA, recurrence and Operations evaluators. */
export const SLA_EVALUATORS = Object.freeze({
  'sla.attempts': evaluatorOf(attempts),
  'sla.repeated_attempts': evaluatorOf(repeatedAttempts),
  'sla.distinct_evaluations': evaluatorOf(distinctEvaluations),
  'sla.outcome': evaluatorOf(outcome),
  'sla.finalized_compliance': evaluatorOf(finalizedCompliance),
  'sla.compliance_incl_open': evaluatorOf(complianceInclOpen),
  'sla.stage_compliance': evaluatorOf(stageCompliance),
  'sla.breaches_by_category': evaluatorOf(breachesByCategory),
  'sla.median_duration': evaluatorOf(medianDuration),
  'sla.queue_aging': evaluatorOf(queueAging),
  'recur.active_by_tier': evaluatorOf(activeByTier),
  'recur.opened': evaluatorOf(opened),
  'recur.resolved': evaluatorOf(resolved),
  'recur.median_days_to_resolve': evaluatorOf(medianDaysToResolve),
  'ops.open_coaching': evaluatorOf(opsOpenCoaching),
  'ops.overdue': evaluatorOf(opsOverdue),
  'ops.awaiting_verification': evaluatorOf(opsAwaitingVerification),
  'ops.first_pass_acceptance': evaluatorOf(opsFirstPassAcceptance),
  'ops.returns': evaluatorOf(opsReturns),
  'ops.coaching_compliance': evaluatorOf(opsCoachingCompliance),
});
