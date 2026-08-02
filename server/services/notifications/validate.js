// NOTIF's request validation (notifications design: Notification request;
// Processing contract step 1). A malformed request is a producer defect:
// `validateRequests` throws a plain Error naming the first invalid request
// before anything is written, so the transaction aborts and DATA answers
// `500 INTERNAL_ERROR` logged with the request ID.
//
// The request schema (B1) checks the shape: kind, catalog type, entity,
// context keys. This module adds the checks that read `tx`: the entity's
// program, the element an `occurrenceRef` names, and the missing-owner
// episode marker. The error message carries IDs and keys only.
// Test data only: no record and no PHI here.

import { categoryOf, collectionForEntityType, parseMissingOwnerOccurrenceRef } from '../../../src/domain/notificationRules.js';
import { notificationRequestSchema } from '../../../src/domain/schemas/notification.js';
import { validate } from '../../../src/domain/schemas/validate.js';

/** Types whose `occurrenceRef` is the `id` of an element the transition appended or set (NOTIF-VAL-006). */
function keyedByElement(type) {
  const category = categoryOf(type);
  if (category === 'recurrence') return true;
  return category === 'workflow' && type !== 'evaluation_draft_deleted' && type !== 'evaluation_restored';
}

/** True when some element nested in `record` (not the record itself) has `id === ref`. */
function holdsElement(record, ref) {
  const stack = Object.values(record);
  while (stack.length > 0) {
    const value = stack.pop();
    if (value === null || typeof value !== 'object') continue;
    if (!Array.isArray(value) && value.id === ref) return true;
    stack.push(...Object.values(value));
  }
  return false;
}

/** Why one request is invalid, or null. */
async function problemOf(tx, request, nctx) {
  const checked = validate(notificationRequestSchema, request);
  if (!checked.ok) return `it fails the request schema at ${Object.keys(checked.fields).join(', ') || 'kind'}`;
  if (request.kind === 'recheck') return null;

  const { type, entity, programCode, occurrenceRef, context } = request;
  if (programCode === null && categoryOf(type) !== 'system') return 'its programCode is null on a type that is not system_*';

  const collection = collectionForEntityType(entity.entityType);
  const record = collection === 'system' ? null : tx.get(collection, entity.entityId);
  if (collection !== 'system' && !record) return `it names ${entity.entityType} ${entity.entityId}, which does not exist`;
  const entityProgram = record ? (record.programCode ?? null) : null;
  if (programCode !== entityProgram) return `its programCode ${programCode} differs from the program of ${entity.entityId}`;

  if (keyedByElement(type) && !holdsElement(record, occurrenceRef)) return `its occurrenceRef ${occurrenceRef} names no element of ${entity.entityId}`;

  if (type === 'sla_missing_owner') {
    const marker = parseMissingOwnerOccurrenceRef(occurrenceRef);
    if (!marker || marker.attemptId !== context.attemptId || marker.ownershipEntryId !== context.ownershipEntryId) {
      return `its occurrenceRef ${occurrenceRef} is not of the form attemptId#ownershipEntryId#missingOwnerSinceIso for its context`;
    }
    if (!(await nctx.sla.ownerEpisodeByMarker(tx, marker))) return `its occurrenceRef ${occurrenceRef} names no missing-owner episode`;
  }
  return null;
}

/**
 * Throws for the first invalid request of the call (NOTIF-VAL-007).
 * @spec NOTIF-VAL-002, NOTIF-VAL-003, NOTIF-VAL-004, NOTIF-VAL-006, NOTIF-VAL-007, NOTIF-VAL-008, NOTIF-VAL-012
 */
export async function validateRequests(tx, requests, nctx) {
  if (!Array.isArray(requests)) throw new Error('notify received no list of notification requests.');
  for (const [index, request] of requests.entries()) {
    const problem = await problemOf(tx, request, nctx);
    if (problem) {
      const name = `${request?.kind ?? 'unknown'} ${request?.type ?? ''} on ${request?.entity?.entityId ?? request?.recipientUserId ?? 'nothing'}`.replace(/\s+/g, ' ');
      throw new Error(`Notification request ${index + 1} (${name}) is invalid: ${problem}.`);
    }
  }
}
