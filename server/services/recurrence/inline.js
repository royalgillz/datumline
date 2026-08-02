// Inline recurrence reconciliation inside an evaluation action's transaction
// (recurrence design, Server wrapper and triggers, item 1).

import { IntegrityViolation } from '../../repo/errors.js';
import { callIdentityKey, countedVersion } from '../../../src/domain/workflow.js';
import { deriveOccurrences } from '../../../src/domain/recurrence.js';
import { reconcileKey } from './reconcile.js';

/** The recurrence-relevant reading of one evaluation: its occurrences by key, unplaceable entries and call identity. */
function relevant(evaluation) {
  const version = evaluation ? countedVersion(evaluation) : null;
  if (!version) return null;
  const { groups, unplaceable } = deriveOccurrences([evaluation]);
  return { groups: [...groups], unplaceable, call: callIdentityKey(version) ?? null };
}

function placeableOrThrow(reading, evaluationId) {
  if (reading?.unplaceable.length) {
    throw new IntegrityViolation({ invariant: 'recurrence_placeable', collection: 'evaluations', id: reading.unplaceable[0].evaluationId ?? evaluationId });
  }
}

/**
 * EVAL's `afterChange` hook: compares the counted versions before and after
 * the action and, when their recurrence-relevant content differs, reconciles
 * every identity key of both inside the action's transaction. An unplaceable
 * counted evaluation fails the action with `recurrence_placeable`. Case
 * writes are system effects with no `baseVersion` from the caller, so they
 * never answer `STALE_VERSION` to the evaluation action.
 * @spec RECUR-INLINE-001, RECUR-INLINE-002, RECUR-INLINE-003, RECUR-INLINE-006, RECUR-INLINE-007, RECUR-INLINE-008, RECUR-INLINE-009, RECUR-INLINE-010
 * @spec RECUR-COUNT-004, RECUR-COUNT-005, RECUR-COUNT-006, RECUR-COUNT-007, RECUR-COUNT-008, RECUR-COUNT-009, RECUR-COUNT-011, RECUR-COUNT-012, RECUR-COUNT-013, RECUR-COUNT-014
 * @spec RECUR-OCC-014, RECUR-OCC-025, RECUR-CASE-033
 * @param {object} tx the evaluation action's transaction
 * @param {object | null} before the evaluation before the action (null for a create)
 * @param {object} after the evaluation as the action leaves it
 * @param {{ kind: 'evaluation_action', evaluationId: string, evaluationAction: string, actorUserId: string | null }} cause
 */
export async function onEvaluationChanged(tx, before, after, cause, _deps) {
  const was = relevant(before);
  const now = relevant(after);
  if (JSON.stringify(was) === JSON.stringify(now)) return;
  placeableOrThrow(was, before?.id);
  placeableOrThrow(now, after?.id);

  const keys = new Set([...(was?.groups ?? []), ...(now?.groups ?? [])].map(([key]) => key));
  for (const key of keys) {
    const { unplaceable } = await reconcileKey(tx, key, cause);
    if (unplaceable.length > 0) {
      throw new IntegrityViolation({ invariant: 'recurrence_placeable', collection: 'evaluations', id: unplaceable[0].evaluationId });
    }
  }
}
