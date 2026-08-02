// NOTIF's stale guard for SLA requests (notifications design: Processing
// contract step 2). A threshold or missing-owner request that no longer
// matches the evaluation as it stands in `tx` is a timing case, not a defect:
// it is recorded once as a `stale_event` ledger row and notifies nobody.
// Test data only: no record and no PHI here.

import { parseMissingOwnerOccurrenceRef } from '../../../src/domain/notificationRules.js';
import { openAttemptOf } from '../../../src/domain/sla.js';

const GUARDED_TYPES = new Set(['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up', 'sla_missing_owner']);

/** The current ownership entry of an attempt: the one not yet released. */
export function currentOwnershipEntry(attempt) {
  const history = Array.isArray(attempt?.ownershipHistory) ? attempt.ownershipHistory : [];
  return history.find((entry) => entry?.releasedAtIso === null || entry?.releasedAtIso === undefined) ?? null;
}

/**
 * The key of the first failing stale check, in the design's order, or null
 * (always null for a type other than the four guarded SLA types).
 * @spec NOTIF-STALE-001, NOTIF-STALE-002, NOTIF-STALE-003, NOTIF-STALE-004, NOTIF-STALE-005
 */
export async function staleReason(tx, request, nctx) {
  if (request?.kind !== 'notify' || !GUARDED_TYPES.has(request.type)) return null;
  const evaluation = tx.get('evaluations', request.entity.entityId);
  if (!evaluation || evaluation.deleted) return 'evaluation_deleted';
  const open = openAttemptOf(evaluation);
  if (!open || open.id !== request.context.attemptId) return 'attempt_not_open';
  if (request.type !== 'sla_missing_owner') return null;
  if (currentOwnershipEntry(open)?.id !== request.context.ownershipEntryId) return 'ownership_entry_not_current';
  const episode = await nctx.sla.ownerEpisodeByMarker(tx, parseMissingOwnerOccurrenceRef(request.occurrenceRef));
  if (!episode || episode.endedAtIso) return 'episode_ended';
  return null;
}
