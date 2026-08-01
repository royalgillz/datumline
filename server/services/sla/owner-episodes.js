// SLA missing-owner episodes (SLA design: Missing-owner episodes; Interfaces,
// Server functions; Code modules `server/services/sla/owner-episodes.js`).
//
// An episode is one continuous period during which an ownership entry's
// owner is invalid, kept in the SLA-owned `slaOwnerEpisodes` collection so no
// job ever writes an evaluation. Only `sla.scan` (start, end) and the
// transaction that opens an attempt (start, through onAttemptOpened) write
// episodes; the writes carry no audit event of their own. The episode rules a
// schema cannot see (references, one open episode per entry, write-once end
// fields) are checked here for SLA's commit check and validation entry.
// Test data only: this module holds no record and no PHI.

import { missingOwnerReason } from '../../../src/domain/sla.js';

const EPISODES = 'slaOwnerEpisodes';
const ENVELOPE_FIELDS = new Set(['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']);
const END_FIELDS = new Set(['endedAtIso', 'endReason']);
const END_REASONS = new Set(['owner_valid', 'superseded']);

/** The current ownership entry of an attempt (releasedAtIso null), or null. */
export function currentEntryOf(attempt) {
  return (attempt?.ownershipHistory ?? []).find((entry) => entry?.releasedAtIso === null) ?? null;
}

/** The `sla_missing_owner` request for an episode (SLA design, Events emitted to NOTIF). */
// @spec NOTIF-ACTOR-003, NOTIF-ACTOR-005
export function missingOwnerRequest(episode) {
  return {
    kind: 'notify',
    type: 'sla_missing_owner',
    entity: { entityType: 'evaluation', entityId: episode.evaluationId },
    programCode: episode.programCode,
    occurrenceRef: `${episode.attemptId}#${episode.ownershipEntryId}#${episode.missingOwnerSinceIso}`,
    actorUserId: null,
    causedByUserId: null,
    context: { attemptId: episode.attemptId, ownershipEntryId: episode.ownershipEntryId },
  };
}

/**
 * Inserts an open episode for the attempt's current ownership entry and
 * returns the stored record. `systemEffect` marks a write inside a user's
 * transaction.
 */
// @spec SLA-SCAN-010, SLA-EPISODE-001, SLA-EPISODE-003
export async function startEpisode(tx, { evaluation, attempt, ownershipEntryId, reason, startedBy, now, systemEffect = false }) {
  const record = {
    id: await tx.allocateId('SOE'),
    programCode: evaluation.programCode,
    evaluationId: evaluation.id,
    attemptId: attempt.id,
    chainRootAttemptId: attempt.chainRootAttemptId,
    ownershipEntryId,
    missingOwnerSinceIso: now,
    startedBy,
    reasonAtStart: reason,
    endedAtIso: null,
    endReason: null,
  };
  return tx.insert(EPISODES, record, { systemEffect });
}

/** Ends an open episode once, at `now`, with `owner_valid` or `superseded`. */
// @spec SLA-SCAN-017, SLA-SCAN-020, SLA-EPISODE-004
export async function endEpisode(tx, episode, { now, endReason }) {
  return tx.update(EPISODES, episode.id, { ...structuredClone(episode), endedAtIso: now, endReason }, { baseVersion: episode.version });
}

/**
 * Starts an episode at the open time when the opened attempt's current owner
 * has a missing-owner reason (in practice a role pool with no eligible
 * member), as a systemEffect write, and queues the `sla_missing_owner`
 * request. Writes nothing otherwise. Returns the episode or null.
 * @param {object} tx
 * @param {{ evaluation: object, attemptId: string, directory: object[], now: string }} args
 */
// @spec SLA-OWNER-021, SLA-OWNER-034, SLA-EPISODE-003, SLA-EPISODE-007, SLA-EPISODE-009
export async function onAttemptOpened(tx, { evaluation, attemptId, directory, now }) {
  const attempt = (evaluation?.slaAttempts ?? []).find((a) => a.id === attemptId);
  const entry = currentEntryOf(attempt);
  if (!attempt || !entry) return null;
  const reason = missingOwnerReason(attempt, directory);
  if (!reason) return null;
  const episode = await startEpisode(tx, {
    evaluation,
    attempt,
    ownershipEntryId: entry.id,
    reason,
    startedBy: 'attempt_open',
    now,
    systemEffect: true,
  });
  tx.requestNotifications([missingOwnerRequest(episode)]);
  return episode;
}

/** The open episode of an ownership entry as `tx` sees it, or null. */
// @spec SLA-EPISODE-008
export async function ownerEpisodeFor(tx, { attemptId, ownershipEntryId }) {
  const found = await tx.list(EPISODES, { attemptId, ownershipEntryId, endedAtIso: null });
  return found[0] ?? null;
}

/** The episode of an ownership entry with that marker, open or ended, as `tx` sees it, or null. */
// @spec SLA-EPISODE-010
export async function ownerEpisodeByMarker(tx, { attemptId, ownershipEntryId, missingOwnerSinceIso }) {
  const found = await tx.list(EPISODES, { attemptId, ownershipEntryId, missingOwnerSinceIso });
  return found[0] ?? null;
}

/**
 * Why an episode does not name an attempt of its evaluation and an ownership
 * entry of that attempt, or null when it does. `evaluationOf(id)` reads the
 * evaluation (soft-deleted included).
 */
// @spec SLA-EPISODE-005
export function episodeReferenceProblem(episode, evaluationOf) {
  const evaluation = evaluationOf(episode.evaluationId);
  if (!evaluation) return `Episode ${episode.id} names evaluation ${episode.evaluationId}, which does not exist.`;
  const attempt = (evaluation.slaAttempts ?? []).find((a) => a?.id === episode.attemptId);
  if (!attempt) return `Episode ${episode.id} names attempt ${episode.attemptId}, which is not an attempt of evaluation ${evaluation.id}.`;
  if (!(attempt.ownershipHistory ?? []).some((entry) => entry?.id === episode.ownershipEntryId)) {
    return `Episode ${episode.id} names ownership entry ${episode.ownershipEntryId}, which is not an entry of attempt ${attempt.id}.`;
  }
  return null;
}

/** Whether an update changes only a null end, set once to an ending (envelope fields aside). */
function endSetOnce(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (ENVELOPE_FIELDS.has(key) || END_FIELDS.has(key)) continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) return false;
  }
  const unchanged = before.endedAtIso === after.endedAtIso && before.endReason === after.endReason;
  if (unchanged) return true;
  return before.endedAtIso === null && before.endReason === null && typeof after.endedAtIso === 'string' && END_REASONS.has(after.endReason);
}

/**
 * SLA's commit check on `slaOwnerEpisodes`: references (SLA-EPISODE-005), one
 * open episode per attempt and entry (SLA-EPISODE-002), and on an update no
 * content change except a null end set once (SLA-EPISODE-004). The natural
 * key stays DATA's `unique_key` check, which runs first.
 * @returns {Array<{ code: string, message: string }>}
 */
// @spec SLA-EPISODE-002, SLA-EPISODE-004, SLA-EPISODE-005
export function checkOwnerEpisode(before, after, view) {
  const code = 'sla_owner_episode';
  if (before && !endSetOnce(before, after)) {
    return [{ code, message: `Episode ${after.id} changed a field other than its end, or its end was already set.` }];
  }
  const problem = episodeReferenceProblem(after, (id) => view.get('evaluations', id));
  if (problem) return [{ code, message: problem }];
  if (after.endedAtIso === null) {
    const open = view.list(EPISODES, { attemptId: after.attemptId, ownershipEntryId: after.ownershipEntryId, endedAtIso: null });
    if (open.some((other) => other.id !== after.id)) {
      return [{ code, message: `Ownership entry ${after.ownershipEntryId} of attempt ${after.attemptId} already has an open episode.` }];
    }
  }
  return [];
}
