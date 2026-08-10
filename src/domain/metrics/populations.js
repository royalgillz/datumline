// Reporting populations (reporting design: Populations; The counting rule).
// `populationFor` returns the rows of a catalog metric's population after
// visibility and before any period, program, formula or bucket filter. IAM's
// `canSee` arrives in the snapshot; RECUR's `canSeeRecurrenceCase` decides
// case visibility, as for every other reader of cases.
//
// Rows: evaluation populations return the stored evaluation records; event
// populations return the event fields with `id`, `evaluationId` and the
// owning `evaluation`; attempts add `evaluationId` and `evaluation`;
// transitions are `workflowTransitions` rows; cases are the case records.
import { canSeeRecurrenceCase, deriveOccurrences } from '../recurrence.js';
import { countedVersion } from '../workflow.js';

import { METRICS } from './catalog.js';
import { encounterDateKey, workflowTransitions } from './periods.js';

/** The version a quality figure reads: exactly what EVAL's `countedVersion` returns. */
// @spec RPT-COUNT-001
export function countedVersionOf(evaluation) {
  return countedVersion(evaluation);
}

const isLive = (evaluation) => evaluation?.deleted == null;

/** The program calendar record of a program code in the snapshot: its current revision, whose zone dates every event, past ones included. */
// @spec RPT-PERIOD-047
export function calendarOf(snapshot, programCode) {
  return (snapshot.programCalendars ?? []).find((c) => c.programCode === programCode) ?? null;
}

/**
 * The live evaluations the actor may see under IAM's record rules: for
 * Operational Personnel only those currently assigned to them or closed with
 * coaching they submitted accepted, never one only in their assignment history.
 * @spec IAM-VIS-033
 */
function visibleEvaluations(snapshot, actor) {
  return (snapshot.evaluations ?? []).filter((e) => isLive(e) && snapshot.canSee(actor, 'evaluations', e));
}

/**
 * The SLA attempts scope. A lead role (QA Lead, Operational Lead, Program
 * Director, Administrator) takes its program scope, so the attempts of drafts
 * it may not open still count in its SLA figures. A front-line role (QAS,
 * Operational Personnel) keeps IAM's record rules, applied as if the
 * evaluation were not soft-deleted.
 */
// @spec RPT-POP-013, RPT-POP-023
function inAttemptScope(snapshot, actor, evaluation) {
  if (!FRONT_LINE_ROLES.has(actor.role)) return Boolean(actor.isAdministrator) || actor.programCodes.has(evaluation.programCode);
  return snapshot.canSee(actor, 'evaluations', isLive(evaluation) ? evaluation : { ...evaluation, deleted: null });
}
const FRONT_LINE_ROLES = new Set(['qas', 'ops_personnel']);

const ownedBy = (attempt, userId) => (attempt.ownershipHistory ?? []).some((entry) => entry.ownerUserId === userId);

/** Each withdrawn attempt with a restore continuation is left out (a restore chain counts once). */
function attemptsCountedOnce(evaluation) {
  const attempts = evaluation.slaAttempts ?? [];
  const continued = new Set(attempts.map((a) => a.continuesAttemptId).filter((id) => id != null));
  return attempts.filter((a) => !(a.closureKind === 'withdrawn' && continued.has(a.id)));
}

const closuresOf = (evaluation) =>
  [
    evaluation.closure ? { closure: evaluation.closure, current: true } : null,
    ...(evaluation.administrativeReopenings ?? []).map((r) => (r.priorClosure ? { closure: r.priorClosure, current: false } : null)),
  ].filter((c) => c && c.closure.kind === 'coaching_accepted');

/**
 * The rows of one named population for the actor. `params.page === 'me'`
 * gives the My performance exception: every SLA attempt whose ownership
 * history names the actor, whether or not the actor can still see the
 * evaluation.
 */
// @spec RPT-POP-001, RPT-POP-003, RPT-POP-004, RPT-POP-005, RPT-POP-006, RPT-POP-007, RPT-POP-008, RPT-POP-009, RPT-POP-010, RPT-POP-011, RPT-POP-012, RPT-POP-013, RPT-POP-014, RPT-POP-015, RPT-POP-016, RPT-POP-017, RPT-POP-018, RPT-POP-019, RPT-POP-020, RPT-POP-021, RECUR-VIS-002, RECUR-VIS-011
export function populationRows(name, snapshot, actor, params = {}) {
  switch (name) {
    case 'live_evaluations':
      return visibleEvaluations(snapshot, actor);
    case 'submitted_evaluations':
      return visibleEvaluations(snapshot, actor).filter((e) => e.submittedAtIso != null);
    case 'counted_evaluations':
      return visibleEvaluations(snapshot, actor).filter((e) => e.submittedAtIso != null && countedVersion(e) != null);
    case 'review_decisions':
      return visibleEvaluations(snapshot, actor).flatMap((e) =>
        (e.reviewDecisions ?? []).map((d, i) => ({ ...d, round: i + 1, evaluationId: e.id, evaluation: e })),
      );
    case 'review_cycles':
      return visibleEvaluations(snapshot, actor).flatMap(reworkedCycles);
    case 'coaching_closures':
      return visibleEvaluations(snapshot, actor).flatMap((e) => closuresOf(e).map(({ closure, current }) => ({ ...closure, current, evaluationId: e.id, evaluation: e })));
    case 'coaching_returns':
      return visibleEvaluations(snapshot, actor).flatMap((e) =>
        (e.coachingHistory ?? []).filter((h) => h.endedKind === 'returned_to_operations').map((h) => ({ ...h, evaluationId: e.id, evaluation: e })),
      );
    case 'sla_attempts': {
      const me = params.page === 'me';
      return (snapshot.evaluations ?? []).flatMap((e) => {
        if (!me && !inAttemptScope(snapshot, actor, e)) return [];
        return attemptsCountedOnce(e)
          .filter((a) => !me || ownedBy(a, actor.userId))
          .map((a) => ({ ...a, evaluationId: e.id, evaluation: e }));
      });
    }
    case 'workflow_transitions':
      return visibleEvaluations(snapshot, actor).flatMap((e) => workflowTransitions(e, calendarOf(snapshot, e.programCode)).map((t) => ({ ...t, evaluation: e })));
    case 'recurrence_cases':
      return (snapshot.recurrenceCases ?? []).filter((c) => canSeeRecurrenceCase(actor, c));
    case 'measured_attempts':
      return measuredAttempts(populationRows('sla_attempts', snapshot, actor, params));
    case 'own_measured_attempts':
      return ownMeasuredAttempts(snapshot, actor);
    default:
      throw new Error(`Unknown reporting population ${name}`);
  }
}

const VALIDATING_DECISIONS = new Set(['not_escalated', 'assigned_to_operations']);

/**
 * The reworked review cycles of one evaluation: a cycle ends at a validating
 * decision and covers the decisions since the previous one; it is reworked
 * when it holds a `returned_for_rework`. Each row is the validating decision
 * with `evaluationId`, `evaluation`, `returnDecisionId` (the cycle's first
 * return), `submittedVersionNumber` (the version that return decided) and
 * `validatedVersionNumber` (the version the validating decision decided).
 */
// @spec RPT-POP-021, RPT-AGREE-001, RPT-AGREE-003
function reworkedCycles(evaluation) {
  const rows = [];
  let firstReturn = null;
  (evaluation.reviewDecisions ?? []).forEach((decision, i) => {
    if (decision.decision === 'returned_for_rework') {
      firstReturn ??= decision;
      return;
    }
    if (!VALIDATING_DECISIONS.has(decision.decision)) return;
    if (firstReturn) {
      rows.push({
        ...decision,
        round: i + 1,
        evaluationId: evaluation.id,
        evaluation,
        returnDecisionId: firstReturn.id,
        submittedVersionNumber: firstReturn.versionNumber,
        validatedVersionNumber: decision.versionNumber,
      });
    }
    firstReturn = null;
  });
  return rows;
}

/** The population an entry's family reads: the actor's own measured attempts for a figure over the actor's own elements. */
export function populationNameOf(entry) {
  return entry.population === 'measured_attempts' && entry.numerator?.userId === 'actor' ? 'own_measured_attempts' : entry.population;
}

/** The rows of the population of a catalog metric key. */
// @spec RPT-POP-003
export function populationFor(key, snapshot, actor, params = {}) {
  const entry = METRICS[key];
  if (!entry) throw new Error(`Unknown metric key ${key}`);
  return populationRows(populationNameOf(entry), snapshot, actor, params);
}

const chainOf = (attempt) => attempt.chainRootAttemptId ?? attempt.id;

/**
 * Each completed attempt of `attemptRows` with `activeTime`, EVAL's
 * `activeTime[]` elements of its whole chain (every attempt of its
 * evaluation sharing its `chainRootAttemptId`), kept to `userId`'s when given.
 * Only reporting's server-side computation reads these elements.
 */
function withChainElements(attemptRows, userId = null) {
  return attemptRows
    .filter((a) => a.closureKind === 'completed' && a.closedAtIso != null)
    .map((a) => {
      const chain = new Set((a.evaluation.slaAttempts ?? []).filter((other) => chainOf(other) === chainOf(a)).map((other) => other.id));
      const activeTime = (a.evaluation.activeTime ?? []).filter((e) => chain.has(e.attemptId) && (userId === null || e.userId === userId));
      return { ...a, activeTime };
    });
}

/** Measured attempts: the completed attempts of the SLA attempts population, each joined with its chain's elements. */
// @spec RPT-POP-022, RPT-EFFORT-010
function measuredAttempts(slaAttemptRows) {
  return withChainElements(slaAttemptRows);
}

/**
 * The actor's own measured attempts: every completed attempt, on any
 * evaluation, whose chain holds an element of the actor's, joined with the
 * actor's elements only, whether or not the actor can still see the evaluation.
 */
// @spec RPT-EFFORT-004
function ownMeasuredAttempts(snapshot, actor) {
  const rows = (snapshot.evaluations ?? []).flatMap((e) => attemptsCountedOnce(e).map((a) => ({ ...a, evaluationId: e.id, evaluation: e })));
  return withChainElements(rows, actor.userId).filter((a) => a.activeTime.length > 0);
}

/**
 * Flag occurrences of counted evaluations through RECUR's
 * `deriveOccurrences`: one per call and identity key, listing every
 * contributing evaluation. `unplaceable` counts flag entries RECUR could not
 * place (a counted version missing its Care Navigator, program, encounter or
 * flag snapshot).
 */
// @spec RPT-COUNT-013, RPT-QUAL-010, RPT-QUAL-012, RPT-QUAL-013
export function occurrencesOf(evaluations) {
  const byId = new Map(evaluations.map((e) => [e.id, e]));
  const { groups, unplaceable } = deriveOccurrences(evaluations);
  const occurrences = [];
  for (const [identityKey, group] of groups) {
    const flagCode = identityKey.split('|').at(-1);
    for (const o of group) {
      const members = [o.evaluationId, ...o.duplicateEvaluationIds].map((id) => byId.get(id));
      const names = members.map((e) => countedVersion(e)?.content?.flags?.[flagCode]?.nameSnapshot ?? null);
      occurrences.push({
        identityKey,
        flagCode,
        flagKind: o.flagKind,
        flagNameSnapshot: o.flagNameSnapshot,
        names: names.filter((n) => n != null),
        encounterDate: encounterDateKey(countedVersion(byId.get(o.evaluationId))?.content),
        encounterAtIso: o.encounterAtIso,
        evaluationIds: [o.evaluationId, ...o.duplicateEvaluationIds],
        evaluations: members,
      });
    }
  }
  return { occurrences, unplaceable: unplaceable.length };
}
