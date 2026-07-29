// Request builders, key builders, field lists and time constants for the
// notification pipeline tests of sub-slice 2g (area A2: validation, record
// shape, sources, transactionality, immutability).
//
// Shapes follow docs/intent/notifications/notifications-design.md:
//   - Notification request: `{ kind: "notify", type, entity: { entityType,
//     entityId }, programCode, occurrenceRef, actorUserId, causedByUserId,
//     context }`; `{ kind: "recheck", entity }`; `{ kind: "recheck",
//     recipientUserId }`;
//   - Notification Type Catalog and Deduplication Keys: a delivered key is
//     `${type}|${entityId}|${occurrenceRef}|${recipientUserId}`, a suppressed
//     key `${type}|${entityId}|${occurrenceRef}|#${outcome}`; a system type's
//     occurrenceRef is `${jobName}:${utcDate}` with the UTC date of the commit;
//     a governance type's is `${id}:${status}`;
//   - Data Model, Notification: the stored fields of NOTIF-MODEL-003 inside
//     DATA's record envelope (no `deleted`: the collection is not
//     soft-deletable, NOTIF-MODEL-023).
//
// Evaluation content follows eval-scenarios.js over the master data of
// eval-test-server.js (HAVEN: rubrics L1 50, L2 30, L3 20 with the default
// bands meets_standard >= 85, medium >= 75, high >= 65, critical >= 0;
// OTHER: rubric L4 100). Ratings 3, 4, 4 score 70.0 under HAVEN's weights, a
// `high` classification; rating 3 on L4 scores 60.0 under OTHER's, `critical`.
//
// Test data only: every MRN and comment below is made up.

import { fullContent, rated } from './eval-scenarios.js';

/** The notification servers' clock: Tuesday 2026-10-06, 10:00 in New York (EVAL_START_ISO). */
export const NOTIF_START_ISO = '2026-10-06T14:00:00.000Z';

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** An ISO instant `ms` after `iso`. */
export function isoPlus(iso, ms) {
  return new Date(Date.parse(iso) + ms).toISOString();
}

/** The `YYYY-MM-DD` UTC date of an ISO instant. */
export function utcDateOf(iso) {
  return new Date(Date.parse(iso)).toISOString().slice(0, 10);
}

/** `NOTIF-<ULID>` (NOTIF-MODEL-002). */
export const NOTIF_ID_RE = /^NOTIF-[0-9A-HJKMNP-TV-Z]{26}$/;

/** `NLG-<ULID>` (NOTIF-LEDGER-001). */
export const NLG_ID_RE = /^NLG-[0-9A-HJKMNP-TV-Z]{26}$/;

/** `USR-<ULID>`, a user ID (IAM). */
export const USR_ID_RE = /^USR-[0-9A-HJKMNP-TV-Z]{26}$/;

/** DATA's record envelope fields of a collection that is not soft-deletable. */
export const ENVELOPE_FIELDS = Object.freeze(['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']);

/** The stored notification fields of NOTIF-MODEL-003, in the spec's order. */
export const NOTIFICATION_FIELDS = Object.freeze([
  'recipientUserId',
  'type',
  'category',
  'priority',
  'params',
  'link',
  'programCode',
  'groupKey',
  'actorUserId',
  'causedByUserId',
  'sourceRequestId',
  'sourceJobName',
  'deduplicationKey',
  'workKey',
  'workClosedAtIso',
  'workClosedReason',
  'readAtIso',
]);

/** The three notification fields that may change, each once, from null to a value (NOTIF-MODEL-015). */
export const MUTABLE_NOTIFICATION_FIELDS = Object.freeze(['readAtIso', 'workClosedAtIso', 'workClosedReason']);

/**
 * A `notify` request. `context` defaults to `{}` (the types used here declare
 * no context keys); actor and caused-by default to null.
 */
export function notifyRequest({ type, entity, programCode, occurrenceRef, actorUserId = null, causedByUserId = null, context = {} }) {
  return { kind: 'notify', type, entity, programCode, occurrenceRef, actorUserId, causedByUserId, context };
}

/**
 * A `system_job_failing` request for a job, keyed by the UTC date of
 * `dateIso` (the commit time of the transaction that will carry it).
 */
export function systemJobFailing(jobName, { dateIso, actorUserId = null, causedByUserId = null } = {}) {
  if (!dateIso) throw new Error('systemJobFailing needs the dateIso of the commit that carries it.');
  return notifyRequest({
    type: 'system_job_failing',
    entity: { entityType: 'system', entityId: jobName },
    programCode: null,
    occurrenceRef: `${jobName}:${utcDateOf(dateIso)}`,
    actorUserId,
    causedByUserId,
  });
}

/** A `notify` request about an evaluation record, with the evaluation's program unless one is given. */
export function evaluationRequest(type, evaluation, occurrenceRef, { programCode = evaluation.programCode, actorUserId = null, causedByUserId = null, context = {} } = {}) {
  return notifyRequest({
    type,
    entity: { entityType: 'evaluation', entityId: evaluation.id },
    programCode,
    occurrenceRef,
    actorUserId,
    causedByUserId,
    context,
  });
}

/** A `sla_configuration_request_<status>` request about an SLA configuration request record. */
export function governanceRequest(status, request, { actorUserId = null, causedByUserId = null } = {}) {
  return notifyRequest({
    type: `sla_configuration_request_${status}`,
    entity: { entityType: 'sla_configuration_request', entityId: request.id },
    programCode: request.programCode,
    occurrenceRef: `${request.id}:${status}`,
    actorUserId,
    causedByUserId,
  });
}

/** A `recheck` request by entity. */
export function recheckByEntity(entityType, entityId) {
  return { kind: 'recheck', entity: { entityType, entityId } };
}

/** A `recheck` request by recipient. */
export function recheckByRecipient(recipientUserId) {
  return { kind: 'recheck', recipientUserId };
}

/**
 * The deduplication key of a ledger row (NOTIF-DEDUP-001, NOTIF-DEDUP-002):
 * pass `recipientUserId` for a delivered row, `outcome` for a suppressed one.
 */
export function dedupKey({ type, entityId, occurrenceRef, recipientUserId, outcome }) {
  if (outcome) return `${type}|${entityId}|${occurrenceRef}|#${outcome}`;
  return `${type}|${entityId}|${occurrenceRef}|${recipientUserId}`;
}

/** Every string inside a value (arrays and objects walked, keys excluded). */
export function stringsOf(value) {
  const out = [];
  (function walk(v) {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  })(value);
  return out;
}

/** An `X-Request-Id` value the server echoes (it matches `^[A-Za-z0-9._:-]{1,128}$`). */
export function requestIdFor(label) {
  const id = `notif-a2-${label}`;
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new Error(`Request ID ${id} would not be echoed.`);
  return id;
}

/** A fictional MRN, distinct per `n`. */
export function mrnFor(n) {
  return `TEST-MRN-7${String(n).padStart(5, '0')}`;
}

/** An encounter wall-clock time on Friday 2026-10-02 in New York, distinct per `n` (0 to 8). */
export function encounterLocalFor(n) {
  if (n < 0 || n > 8) throw new Error('encounterLocalFor takes 0 to 8.');
  return `2026-10-02T${String(9 + n).padStart(2, '0')}:30`;
}

/**
 * HAVEN content that classifies `high` (L1 3, L2 4, L3 4: score 70.0), with a
 * distinct MRN and encounter time per `n` so no two calls are duplicates.
 * @param {object} fixture prepareEvalStore's fixture
 */
export function highHavenContent(fixture, n) {
  return fullContent(fixture, {
    mrn: mrnFor(n),
    encounterLocal: encounterLocalFor(n),
    overallComment: 'The referral was right; the verification and summary steps need practice.',
    results: {
      L1: rated(3, 'Rated 3: identity was verified with one identifier only.'),
      L2: rated(4, 'Rated 4: the main need was confirmed after a prompt.'),
      L3: rated(4, 'Rated 4: next steps were summarized without the callback window.'),
    },
  });
}

/**
 * OTHER content that classifies `critical` (L4 3: score 60.0), for a QAS of
 * the OTHER program, with a distinct MRN and encounter time per `n`.
 * @param {object} fixture prepareEvalStore's fixture
 */
export function criticalOtherContent(fixture, n) {
  return {
    careNavigatorId: fixture.careNavigators.emery.id,
    mrn: mrnFor(100 + n),
    encounterTypeId: fixture.encounterTypes.otherIntake.id,
    encounterLocal: encounterLocalFor(n),
    sourceReference: `REC-TEST-OTHER-${String(n).padStart(4, '0')}`,
    overallComment: 'Benefits were explained in part; the coverage limits need review.',
    results: { L4: rated(3, 'Rated 3: coverage limits were explained only after a prompt.') },
    flags: {},
  };
}
