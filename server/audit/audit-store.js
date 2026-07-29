// Audit event store: append inside a transaction, and the named audit query
// (data-platform design: Audit Event Store; Shared conventions, Audit action
// codes; Module Map: server/audit/audit-store.js).
//
// auditEvents is append-only and written in the same transaction as the change
// it describes. This module offers only append and query: no update or delete
// path exists. The actor, source, job name, request ID, ID and commit time of
// each event come from the transaction, never from the event a handler passes;
// the one per-event option is `systemEffect`.
//
// Transaction interface used (Repository interface): tx.now, tx.actor,
// tx.source, tx.jobName, tx.requestId, tx.allocateId('AUD'),
// tx.insert('auditEvents', event) and tx.list('auditEvents', {}). The stored
// event carries exactly the audit fields below, without a record envelope.
//
// queryAuditPage(view, filters, { cursor, limit, canSee }) serves
// `GET /api/audit-events` (server/routes/audit.js): the events matching every
// given filter (`entityType`, `entityId`, `actorUserId`, `programCode`,
// `action`, and `atIso` from `fromIso` to `toIso`, both inclusive) that
// `canSee(event)` allows, newest first by (`atIso`, `id`), one page of
// `limit` after the opaque `cursor`, with `nextCursor` null on the last page.
// The scope is applied before the page is cut, so a scoped caller's pages
// are full.
// @spec DATA-AUDIT-001, DATA-AUDIT-002, DATA-AUDIT-004, DATA-AUDIT-005, DATA-AUDIT-006, DATA-AUDIT-007, DATA-AUDIT-008, DATA-AUDIT-009, DATA-AUDIT-010, DATA-AUDIT-011, DATA-AUDIT-012, DATA-AUDIT-013, DATA-AUDIT-014, DATA-AUDIT-015, DATA-AUDIT-016, DATA-AUDIT-017, DATA-AUDIT-018, DATA-AUDIT-024

import { AppError } from '../http/errors.js';

/** The audit event collection. */
export const AUDIT_COLLECTION = 'auditEvents';

/** The actor name recorded for jobs, the system and system effects. */
export const SYSTEM_ACTOR_NAME = 'System';

/**
 * DATA's registry of audit-exempt actions: only actions that set notification
 * read state and change nothing else. Frozen; no component can add to it.
 * @spec DATA-AUDIT-024
 */
export const AUDIT_EXEMPT_ACTIONS = Object.freeze([
  Object.freeze({ collection: 'notifications', name: 'markRead' }),
  Object.freeze({ collection: 'notifications', name: 'markAllRead' }),
]);

/**
 * Whether the action `<collection>.<name>` may commit a change without an
 * audit event. Only the entries of AUDIT_EXEMPT_ACTIONS are exempt.
 * @spec DATA-AUDIT-022, DATA-AUDIT-024
 */
export function isAuditExempt(collection, name) {
  return AUDIT_EXEMPT_ACTIONS.some((entry) => entry.collection === collection && entry.name === name);
}

const ACTION_CODE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const EVENT_KEYS = new Set(['action', 'entityType', 'entityId', 'programCode', 'reason', 'changes', 'details']);
const OPTION_KEYS = new Set(['systemEffect']);
const QUERY_KEYS = new Set(['entityType', 'entityId', 'action', 'chainRootAttemptId']);
/**
 * Field paths and keys that would carry an MRN (any spelling of medical
 * record number) or a patient identity, matched at any depth.
 */
const MRN_KEY_RE = /mrn|medical[\s_.-]*record/i;
const PHI_DETAIL_KEY_RE = /mrn|medical[\s_.-]*record|patient/i;

/**
 * A handler defect in an audit append: INTEGRITY_VIOLATION, which aborts the
 * transaction. The developer-facing reason travels as `cause`, never in the
 * response body.
 */
function defect(reason) {
  const error = new AppError({
    code: 'INTEGRITY_VIOLATION',
    status: 500,
    message: 'The change could not be recorded. Nothing was saved.',
    details: { invariant: 'audit_event', collection: AUDIT_COLLECTION, id: null },
  });
  Object.defineProperty(error, 'cause', { value: new Error(reason), enumerable: false, configurable: true, writable: true });
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isoOf(now) {
  if (typeof now === 'number') return new Date(now).toISOString();
  if (now instanceof Date) return now.toISOString();
  if (typeof now === 'string') return new Date(Date.parse(now)).toISOString();
  throw defect('The transaction has no clock reading.');
}

/** A JSON copy with every key matching `keyRe` removed at any depth. */
function withoutKeys(value, keyRe) {
  if (Array.isArray(value)) return value.map((item) => withoutKeys(item, keyRe));
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (keyRe.test(key)) continue;
    if (child === undefined) continue;
    out[key] = withoutKeys(child, keyRe);
  }
  return out;
}

/** Details keep summary data only: every MRN or patient key is removed at any depth (DATA-AUDIT-013). */
// @spec DATA-AUDIT-013
function scrubDetails(value) {
  return withoutKeys(value, PHI_DETAIL_KEY_RE);
}

/**
 * A change of an MRN field is recorded as the field name only (IAM: Audit
 * events): its `from` and `to` are null, never the values. Inside an
 * object-valued `from` or `to`, every MRN key is removed at any depth, so no
 * MRN value reaches `changes` (DATA-AUDIT-012).
 */
// @spec DATA-AUDIT-011, DATA-AUDIT-012
// @spec IAM-MRN-013
function normalizeChanges(changes) {
  if (!Array.isArray(changes)) throw defect('Audit changes must be a list of { field, from, to }.');
  return changes.map((change) => {
    if (!isPlainObject(change) || typeof change.field !== 'string' || change.field.length === 0) {
      throw defect('Each audit change needs a field name.');
    }
    if (MRN_KEY_RE.test(change.field)) return { field: change.field, from: null, to: null };
    return {
      field: change.field,
      from: withoutKeys(structuredClone(change.from ?? null), MRN_KEY_RE),
      to: withoutKeys(structuredClone(change.to ?? null), MRN_KEY_RE),
    };
  });
}

function actorUserIdOf(actor) {
  return actor && !actor.system && typeof actor.userId === 'string' ? actor.userId : null;
}

/**
 * The display name of the acting user at the time of the event. Looked up in
 * this order: a name the transaction carries (tx.actorName, actor.name), IAM's
 * userById reached through the transaction (tx.userById or tx.use), then the
 * users collection; the user ID when none of them names the user.
 */
function actorNameOf(tx, actor) {
  const userId = actor.userId;
  const candidates = [
    () => tx.actorName,
    () => actor.name,
    () => actor.displayName,
    () => tx.userById?.(userId)?.name,
    () => tx.use?.('iam.userById')?.(tx, userId)?.name,
    () => tx.get?.('users', userId)?.name,
  ];
  for (const candidate of candidates) {
    let name;
    try {
      name = candidate();
    } catch {
      name = undefined;
    }
    if (typeof name === 'string' && name.length > 0) return name;
  }
  // No name reachable: the user ID keeps the snapshot non-empty and traceable.
  return userId;
}

/**
 * Builds the stored audit event from what a handler passes and what the
 * transaction holds.
 */
function buildStoredEvent(tx, event, { systemEffect }) {
  const actor = tx.actor ?? null;
  const userId = systemEffect ? null : actorUserIdOf(actor);
  // A job actor's name: from tx.jobName, or the job actor itself. A user
  // request carries none, except a pre-action activation, which carries both
  // the job name and the triggering request ID.
  const jobName = typeof tx.jobName === 'string' ? tx.jobName : actor?.system === true && typeof actor.jobName === 'string' ? actor.jobName : null;

  const stored = {
    id: null,
    atIso: isoOf(tx.now),
    actorUserId: userId,
    actorRole: userId ? (typeof actor.role === 'string' ? actor.role : null) : null,
    actorNameSnapshot: userId ? actorNameOf(tx, actor) : SYSTEM_ACTOR_NAME,
    source: tx.source,
    jobName,
    requestId: typeof tx.requestId === 'string' && tx.requestId.length > 0 ? tx.requestId : null,
    action: event.action,
    entityType: event.entityType,
    entityId: event.entityId ?? null,
    programCode: event.programCode ?? null,
    reason: event.reason ?? null,
  };
  if (event.changes !== undefined && event.changes !== null) stored.changes = normalizeChanges(event.changes);
  stored.details = event.details === undefined || event.details === null ? {} : scrubDetails(structuredClone(event.details));
  return stored;
}

function checkEvent(event, options) {
  if (!isPlainObject(event)) throw defect('An audit event must be an object.');
  const unknownKeys = Object.keys(event).filter((key) => !EVENT_KEYS.has(key));
  if (unknownKeys.length > 0) {
    throw defect(`An audit event may not set ${unknownKeys.join(', ')}; the transaction supplies the actor, source, IDs and time.`);
  }
  if (options !== undefined && options !== null) {
    if (!isPlainObject(options)) throw defect('Audit append options must be an object.');
    const unknownOptions = Object.keys(options).filter((key) => !OPTION_KEYS.has(key));
    if (unknownOptions.length > 0) throw defect(`The only audit append option is systemEffect, not ${unknownOptions.join(', ')}.`);
  }
  if (typeof event.action !== 'string' || !ACTION_CODE_RE.test(event.action)) {
    throw defect(`The audit action ${JSON.stringify(event.action)} is not a <entity>.<verb_past> code.`);
  }
  const entity = event.action.slice(0, event.action.indexOf('.'));
  if (event.entityType !== entity) {
    throw defect(`The audit entityType ${JSON.stringify(event.entityType)} differs from the entity of ${event.action}.`);
  }
  if (event.entityId !== undefined && event.entityId !== null && (typeof event.entityId !== 'string' || event.entityId.length === 0)) {
    throw defect('The audit entityId must be a record ID or null.');
  }
  if (event.programCode !== undefined && event.programCode !== null && typeof event.programCode !== 'string') {
    throw defect('The audit programCode must be a program code or null.');
  }
  if (event.reason !== undefined && event.reason !== null && typeof event.reason !== 'string') {
    throw defect('The audit reason must be text or null.');
  }
  if (event.details !== undefined && event.details !== null && !isPlainObject(event.details)) {
    throw defect('The audit details must be an object.');
  }
}

/**
 * Appends one audit event inside the transaction `tx` (behind
 * tx.appendAudit). Throws an INTEGRITY_VIOLATION AppError, which aborts the
 * transaction, for an event a handler built wrongly.
 * @param {object} tx the transaction
 * @param {{ action: string, entityType: string, entityId?: string | null, programCode?: string | null, reason?: string | null, changes?: { field: string, from: unknown, to: unknown }[], details?: object }} event
 * @param {{ systemEffect?: boolean }} [options]
 * @returns {Promise<object> | object} the stored event (its `id` is the AUD ID)
 */
export function appendAuditEvent(tx, event, options = {}) {
  if (!tx || typeof tx.insert !== 'function' || typeof tx.allocateId !== 'function') {
    throw new TypeError('appendAuditEvent needs a transaction.');
  }
  checkEvent(event, options);
  const stored = buildStoredEvent(tx, event, { systemEffect: options?.systemEffect === true });
  const insert = (id) => {
    stored.id = id;
    const inserted = tx.insert(AUDIT_COLLECTION, stored);
    return isThenable(inserted) ? inserted.then(() => stored) : stored;
  };
  const id = tx.allocateId('AUD');
  return isThenable(id) ? id.then(insert) : insert(id);
}

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}

function matches(event, filter) {
  if (filter.entityType !== undefined && event.entityType !== filter.entityType) return false;
  if (filter.entityId !== undefined && event.entityId !== filter.entityId) return false;
  if (filter.action !== undefined && event.action !== filter.action) return false;
  if (filter.chainRootAttemptId !== undefined && event.details?.chainRootAttemptId !== filter.chainRootAttemptId) return false;
  return true;
}

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

/**
 * The named audit query. `view` is a transaction (whose own appends are
 * included) or the repository (the committed snapshot). Every filter field is
 * optional; `chainRootAttemptId` matches `details.chainRootAttemptId`.
 * @param {{ list: (collection: string, query: object) => unknown }} view
 * @param {{ entityType?: string, entityId?: string, action?: string, chainRootAttemptId?: string }} [filter]
 * @returns {object[] | Promise<object[]>} the matching events in stored order
 */
export function queryAudit(view, filter = {}) {
  if (!view || typeof view.list !== 'function') throw new TypeError('queryAudit needs a transaction or the repository.');
  const unknownKeys = Object.keys(filter ?? {}).filter((key) => !QUERY_KEYS.has(key));
  if (unknownKeys.length > 0) throw new TypeError(`The audit query has no filter ${unknownKeys.join(', ')}.`);
  const select = (result) => toArray(result).filter((event) => matches(event, filter ?? {}));
  const listed = view.list(AUDIT_COLLECTION, {});
  return isThenable(listed) ? listed.then(select) : select(listed);
}

/** The filters of `GET /api/audit-events` that match an event field exactly. */
export const AUDIT_PAGE_FILTERS = Object.freeze(['entityType', 'entityId', 'actorUserId', 'programCode', 'action']);

const CURSOR_PREFIX = 'aud1.';

function encodeAuditCursor(event) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ a: event.atIso, i: event.id }), 'utf8').toString('base64url');
}

/** The (atIso, id) position a cursor names, or null for a cursor this server did not issue. */
function decodeAuditCursor(text) {
  if (typeof text !== 'string' || !text.startsWith(CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(text.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    return typeof parsed?.a === 'string' && typeof parsed?.i === 'string' ? { atIso: parsed.a, id: parsed.i } : null;
  } catch {
    return null;
  }
}

/** Newest first by (atIso, id). */
function newestFirst(a, b) {
  if (a.atIso !== b.atIso) return a.atIso < b.atIso ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * One page of audit events, newest first, scoped before pagination.
 * @param {{ list: (collection: string, query: object) => object[] }} view the committed snapshot
 * @param {{ entityType?: string, entityId?: string, actorUserId?: string, programCode?: string, action?: string, fromIso?: string, toIso?: string }} filters
 * @param {{ cursor?: string | null, limit: number, canSee: (event: object) => boolean }} page
 * @returns {{ events: object[], nextCursor: string | null }}
 */
// @spec DATA-AUDIT-019, DATA-AUDIT-020
export function queryAuditPage(view, filters = {}, { cursor = null, limit, canSee }) {
  if (!view || typeof view.list !== 'function') throw new TypeError('queryAuditPage needs a read view.');
  if (typeof canSee !== 'function') throw new TypeError('queryAuditPage needs canSee(event).');
  let after = null;
  if (cursor !== null && cursor !== undefined) {
    after = decodeAuditCursor(cursor);
    if (!after) {
      throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields: { 'query.cursor': 'Use the nextCursor value from the previous page.' } });
    }
  }
  const matching = toArray(view.list(AUDIT_COLLECTION, {}))
    .filter((event) => AUDIT_PAGE_FILTERS.every((key) => filters[key] === undefined || event[key] === filters[key]))
    .filter((event) => {
      const atMs = Date.parse(event.atIso);
      return (filters.fromIso === undefined || atMs >= Date.parse(filters.fromIso)) && (filters.toIso === undefined || atMs <= Date.parse(filters.toIso));
    })
    .filter((event) => canSee(event) === true)
    .sort(newestFirst)
    .filter((event) => !after || newestFirst(event, after) > 0);
  const events = matching.slice(0, limit);
  const nextCursor = matching.length > limit ? encodeAuditCursor(events.at(-1)) : null;
  return { events, nextCursor };
}
