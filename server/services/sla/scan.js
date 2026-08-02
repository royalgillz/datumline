// The `sla.scan` job body (SLA design: Live State, Detection, and Alerts >
// SLA scan job, steps 1 to 6; Missing-owner episodes; Events emitted to
// NOTIF; Code modules `server/services/sla/scan.js`).
//
// One run is one job transaction: its writes are `slaOwnerEpisodes` records
// and `evaluation.sla_breached` audit events, plus notification and recheck
// requests; it never writes an evaluation, and a run that finds nothing new
// commits nothing (the requests still go to NOTIF, whose ledger
// deduplicates). Invariant violations and arithmetic defects go to system
// health through ctx.recordIntegrityViolation, each at most once per server
// process: the `reported` set is created per registration, so every server
// instance keeps its own memory.
// Test data only: this module holds no record and no PHI.

import { businessHoursBetween } from '../../../src/domain/businessHours.js';
import { localDateOf } from '../../../src/domain/dates.js';
import { attemptLiveState, checkSlaInvariants, missingOwnerReason, openAttemptOf } from '../../../src/domain/sla.js';

import { recordBreach } from './breach-record.js';

// A committed evaluation is deep-frozen and never changes, so its invariant
// findings are computed once per record object: the scan reads every
// evaluation on each run (every simulated 15 minutes in the seed).
const invariantMemo = new WeakMap();
function invariantsOf(evaluation) {
  if (!evaluation || typeof evaluation !== 'object' || !Object.isFrozen(evaluation)) return checkSlaInvariants(evaluation);
  let findings = invariantMemo.get(evaluation);
  if (!findings) {
    findings = checkSlaInvariants(evaluation);
    invariantMemo.set(evaluation, findings);
  }
  return findings;
}
import { currentEntryOf, endEpisode, missingOwnerRequest, ownerEpisodeFor, startEpisode } from './owner-episodes.js';

const MS_DAY = 24 * 60 * 60 * 1000;
const COVERAGE_WARNING_DAYS = 90;
const QA_LEAD_STAGES = new Set(['qa_lead_review', 'qa_lead_verification']);
const ROUTINE_SEVERITIES = new Set(['meets_standard', 'medium']);
const THRESHOLD_TYPES = Object.freeze({ due_soon: 'sla_due_soon', overdue: 'sla_overdue', overdue_follow_up: 'sla_overdue_follow_up' });
/** The health code of an arithmetic defect on one attempt (the design names none). */
export const SLA_ARITHMETIC_DEFECT = 'sla_arithmetic_defect';

/** The threshold request for an attempt's live state, or null (Alert thresholds, Events emitted to NOTIF). */
// @spec NOTIF-ACTOR-003, NOTIF-ACTOR-005
function thresholdRequest(evaluation, attempt, liveState) {
  const type = THRESHOLD_TYPES[liveState];
  if (!type) return null;
  if (liveState === 'due_soon' && QA_LEAD_STAGES.has(attempt.stageType) && ROUTINE_SEVERITIES.has(attempt.effectiveSeveritySnapshot)) return null;
  return {
    kind: 'notify',
    type,
    entity: { entityType: 'evaluation', entityId: evaluation.id },
    programCode: evaluation.programCode,
    occurrenceRef: attempt.chainRootAttemptId,
    actorUserId: null,
    causedByUserId: null,
    context: { attemptId: attempt.id },
  };
}

/** Days from the local date of `now` in the calendar's timezone to `holidaysCoveredThroughDate`. */
function coverageDaysLeft(calendar, now) {
  const today = localDateOf(now, calendar.timezone);
  return (Date.parse(`${calendar.holidaysCoveredThroughDate}T00:00:00.000Z`) - Date.parse(`${today}T00:00:00.000Z`)) / MS_DAY;
}

/**
 * The `sla.scan` job body.
 * @param {object} ctx the job context (now, repo, transact, warn, recordIntegrityViolation)
 * @param {Set<string>} reported what this server process already recorded in system health
 * @param {(tx: object) => Array<object>} directoryOf IAM's `iam.directory(tx)`, the user directory as the transaction sees it
 */
// @spec SLA-SCAN-005, SLA-SCAN-006, SLA-SCAN-007, SLA-SCAN-008, SLA-SCAN-009, SLA-SCAN-010, SLA-SCAN-011, SLA-SCAN-012, SLA-SCAN-013
// @spec SLA-SCAN-014, SLA-SCAN-015, SLA-SCAN-016, SLA-SCAN-017, SLA-SCAN-018, SLA-SCAN-019, SLA-SCAN-020, SLA-CAL-016, SLA-RECORD-001, SLA-INV-002, SLA-INV-028, SLA-EVENT-001, SLA-EVENT-002, SLA-EVENT-003, SLA-EVENT-004, SLA-EVENT-010, SLA-OUTCOME-012
// @spec SLA-HOURS-008, EVAL-IFACE-007, EVAL-STATE-021, NOTIF-SLA-018, NOTIF-REQ-012
export async function runScan(ctx, reported, directoryOf) {
  const now = ctx.now;
  const reportOnce = (key, violation) => {
    if (reported.has(key)) return;
    reported.add(key);
    ctx.recordIntegrityViolation({ owner: 'SLA', ...violation });
  };

  await ctx.transact(async (tx) => {
    const directory = directoryOf(tx);
    const evaluations = tx.list('evaluations', { includeDeleted: true });
    const passed = new Map();
    const requests = [];

    for (const evaluation of evaluations) {
      // Step 1: invariants first; a violating evaluation is reported and left alone.
      const findings = invariantsOf(evaluation);
      if (findings.length > 0) {
        for (const { invariant } of findings) {
          reportOnce(`${evaluation.id}|${invariant}`, { code: invariant, entityType: 'evaluation', entityId: evaluation.id });
        }
        continue;
      }
      passed.set(evaluation.id, evaluation);
      if (evaluation.deleted) continue;
      const attempt = openAttemptOf(evaluation);
      if (!attempt) continue;

      // Steps 2 to 4 compute inside a guard, so one bad attempt never blocks the rest.
      let liveState;
      let reason;
      try {
        // The span start..follow-up holds every stored instant (INV-8 passed), so this bounds-checks them all.
        businessHoursBetween(attempt.startedAtIso, attempt.followUpAtIso, attempt.calendarSnapshot, now);
        liveState = attemptLiveState(attempt, now);
        reason = missingOwnerReason(attempt, directory);
      } catch {
        reportOnce(`attempt|${attempt.id}`, { code: SLA_ARITHMETIC_DEFECT, entityType: 'evaluation', entityId: evaluation.id });
        continue;
      }

      // Step 2: the current threshold only.
      const threshold = thresholdRequest(evaluation, attempt, liveState);
      if (threshold) requests.push(threshold);

      // Step 3: one breach record per chain.
      if (liveState === 'overdue' || liveState === 'overdue_follow_up') await recordBreach(tx, { evaluation, attempt, systemEffect: false });

      // Step 4: missing-owner episodes of the current ownership entry.
      const entry = currentEntryOf(attempt);
      if (!entry) continue;
      const open = await ownerEpisodeFor(tx, { attemptId: attempt.id, ownershipEntryId: entry.id });
      if (reason) {
        const episode = open ?? (await startEpisode(tx, { evaluation, attempt, ownershipEntryId: entry.id, reason, startedBy: 'scan', now }));
        requests.push(missingOwnerRequest(episode));
      } else if (open) {
        await endEpisode(tx, open, { now, endReason: 'owner_valid' });
        requests.push({ kind: 'recheck', entity: { entityType: 'evaluation', entityId: evaluation.id } });
      }
    }

    // Step 5: end open episodes whose entry is no longer the current entry of an open attempt on a live evaluation.
    for (const episode of tx.list('slaOwnerEpisodes', { endedAtIso: null })) {
      const evaluation = passed.get(episode.evaluationId);
      if (!evaluation) continue;
      const attempt = evaluation.deleted ? null : openAttemptOf(evaluation);
      const stillCurrent = attempt?.id === episode.attemptId && currentEntryOf(attempt)?.id === episode.ownershipEntryId;
      if (!stillCurrent) await endEpisode(tx, episode, { now, endReason: 'superseded' });
    }

    if (requests.length > 0) tx.requestNotifications(requests);
  });

  // Step 6: holiday calendar coverage, one warning per program.
  const calendars = [...ctx.repo.list('programCalendars', {})].sort((a, b) => a.programCode.localeCompare(b.programCode));
  for (const calendar of calendars) {
    if (coverageDaysLeft(calendar, now) <= COVERAGE_WARNING_DAYS) {
      ctx.warn('sla_holiday_coverage', `${calendar.programCode} holiday calendar ends ${calendar.holidaysCoveredThroughDate}`);
    }
  }
}
