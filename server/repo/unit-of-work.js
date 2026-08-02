// The unit of work (data-platform design: Repository interface, Writer queue
// and commit steps 2 to 4, Transaction participants, Idempotency, Append-only
// enforcement, Referential integrity, Background Job Runner > Writes; Module
// Map `server/repo/unit-of-work.js`).
//
// beginTransaction builds the `tx` a handler writes through: a draft over the
// committed snapshot, copied per collection on first write, so a handler that
// throws leaves nothing behind (sequence advances included). commitTransaction
// flushes queued notification requests through NOTIF once, commits nothing
// when nothing changed, otherwise stamps every touched envelope (the only
// stamping point), appends the idempotency record, and validates the touched
// records against their schemas and the global invariants. It returns the
// next document; the repository writes it, runs the participants and swaps
// the snapshot.
//
// Write paths the transaction keeps to itself:
//   - audit events are written only through tx.appendAudit; tx.insert and
//     tx.update refuse the auditEvents collection (DATA-AUDIT-015, 016);
//   - idempotency records leave the store only through
//     tx.pruneIdempotencyRecords inside the idempotency.prune job, and only
//     when older than 24 h, checked at commit (DATA-STORE-006, 020);
//   - NOTIF's notify is reached only through tx.requestNotifications; tx.use
//     refuses notif.notify (DATA-REPO-013);
//   - tx.allocateId takes "evaluation" or a registered prefix (DATA-ID-012).
// @spec DATA-REPO-005, DATA-REPO-006, DATA-REPO-007, DATA-REPO-008, DATA-REPO-009, DATA-REPO-010, DATA-REPO-012, DATA-REPO-013, DATA-REPO-016, DATA-REPO-019, DATA-WRITE-006, DATA-WRITE-008, DATA-WRITE-009, DATA-WRITE-021, DATA-AUDIT-015, DATA-AUDIT-016

import { appendAuditEvent } from '../audit/audit-store.js';
import { AppError } from '../http/errors.js';
import { isPrefixedId } from '../../src/domain/ids.js';
import { validate } from '../../src/domain/schemas/validate.js';

import {
  collectionCatalog,
  deepEqual,
  deepFreeze,
  idMatchesKind,
  isIsoInstant,
  matchesQuery,
  STAMPED_FIELDS,
  UNPUBLISHED_COLLECTIONS,
  valuesAtPath as valuesOf,
} from './catalog.js';
import { IntegrityViolation, StaleVersion } from './errors.js';
import { allocateId as allocateFromDocument } from './ids.js';

const STATE = Symbol('groundline.unitOfWork');
const DELETED_KEYS = ['atIso', 'byUserId', 'reason'];
const AUDIT_COLLECTION = 'auditEvents';
const IDEMPOTENCY_COLLECTION = 'idempotencyRecords';
const PRUNE_JOB = 'idempotency.prune';
const PRUNE_AGE_MS = 24 * 60 * 60 * 1000;
const NOTIFY_NAME = 'notif.notify';

/**
 * True for a transaction under a job actor `{ system: true, jobName }`, whatever
 * its source (a job run, a job run inside a seed, the runner's own system
 * transactions about a job).
 */
// @spec DATA-JOB-037
function isJobTransaction(actor) {
  return Boolean(actor?.system) && typeof actor.jobName === 'string' && actor.jobName.length > 0;
}

function userIdOf(actor) {
  if (!actor || actor.system) return null;
  return typeof actor.userId === 'string' ? actor.userId : null;
}

function keyOf(collection, id) {
  return `${collection}\u0000${id}`;
}

function withoutStampedFields(record) {
  const copy = structuredClone(record);
  for (const field of STAMPED_FIELDS) delete copy[field];
  return copy;
}

/**
 * Starts a transaction over a committed snapshot.
 * @param {object} snapshot the committed, deep-frozen document
 * @param {{
 *   actor?: object | null, source: string, requestId?: string | null, idempotency?: object | null,
 *   requireAudit?: boolean (a create or action that is not audit-exempt: a change without an audit event is refused),
 *   nowIso: string, nowMs: number, ulid: { next: (ms: number) => string },
 *   registry?: object, catalog?: Map<string, object>,
 * }} options
 * @returns {object} tx
 */
// @spec DATA-REPO-005, DATA-REPO-006, DATA-REPO-007, DATA-REPO-008, DATA-REPO-009, DATA-REPO-010, DATA-REPO-016, DATA-REPO-019, DATA-WRITE-006
export function beginTransaction(snapshot, options) {
  const { actor = null, source, requestId = null, idempotency = null, requireAudit = false, nowIso, nowMs, ulid, registry = null } = options;
  const catalog = options.catalog ?? collectionCatalog(registry);
  const state = {
    snapshot,
    catalog,
    registry,
    actor,
    source,
    requestId: requestId ?? null,
    idempotency,
    requireAudit: Boolean(requireAudit),
    nowIso,
    nowMs,
    ulid,
    sequences: structuredClone(snapshot.sequences ?? {}),
    drafts: new Map(),
    readIndexes: new Map(),
    touched: new Map(),
    notifications: [],
    notificationsFlushed: false,
    participants: [],
    emitted: [],
    pruned: new Map(),
  };

  function infoOf(collection) {
    return catalog.get(collection) ?? null;
  }

  function requireCollection(collection) {
    const info = infoOf(collection);
    if (!info) {
      throw new IntegrityViolation({ invariant: 'unknown_collection', collection, id: null });
    }
    return info;
  }

  function committedArray(collection) {
    const value = snapshot[collection];
    return Array.isArray(value) ? value : [];
  }

  function readIndex(collection) {
    let index = state.readIndexes.get(collection);
    if (!index) {
      index = new Map();
      committedArray(collection).forEach((record, i) => index.set(record?.id, i));
      state.readIndexes.set(collection, index);
    }
    return index;
  }

  function draftOf(collection) {
    let draft = state.drafts.get(collection);
    if (!draft) {
      const records = [...committedArray(collection)];
      const index = new Map();
      records.forEach((record, i) => index.set(record?.id, i));
      draft = { records, index };
      state.drafts.set(collection, draft);
    }
    return draft;
  }

  function current(collection, id) {
    const draft = state.drafts.get(collection);
    if (draft) {
      const i = draft.index.get(id);
      return i === undefined ? null : draft.records[i];
    }
    const i = readIndex(collection).get(id);
    return i === undefined ? null : committedArray(collection)[i];
  }

  function currentList(collection) {
    const draft = state.drafts.get(collection);
    return draft ? draft.records : committedArray(collection);
  }

  function markTouched(collection, id, { created, systemEffect, before }) {
    const key = keyOf(collection, id);
    const entry = state.touched.get(key);
    if (!entry) {
      state.touched.set(key, {
        collection,
        id,
        op: created ? 'created' : 'updated',
        before: created ? null : before,
        insertSystemEffect: created ? Boolean(systemEffect) : false,
        allSystemEffect: Boolean(systemEffect),
      });
      return;
    }
    entry.allSystemEffect = entry.allSystemEffect && Boolean(systemEffect);
  }

  const tx = {
    now: nowIso,
    nowMs,
    storeEpoch: snapshot?.meta?.storeEpoch ?? null,
    actor,
    source,
    requestId: requestId ?? null,
    jobName: actor?.system ? (actor.jobName ?? null) : null,

    /** The record as this transaction sees it (its own writes included), deep-frozen, or null. */
    get(collection, id) {
      return current(collection, id) ?? null;
    },

    /** Records matching a named query object, as this transaction sees them. */
    list(collection, query = {}) {
      return currentList(collection).filter((record) => matchesQuery(record, query));
    },

    /**
     * Adds a record to the draft. Envelope fields the handler supplies are
     * ignored; they are stamped at commit. Returns the provisional record.
     */
    insert(collection, record, options = {}) {
      if (collection === AUDIT_COLLECTION) {
        // DATA-AUDIT-015, DATA-AUDIT-016: audit events go in only through tx.appendAudit.
        throw new IntegrityViolation({ invariant: 'audit_event', collection, id: typeof record?.id === 'string' ? record.id : null });
      }
      return insertRecord(collection, record, options);
    },

    /**
     * Replaces the whole record. Throws StaleVersion when `baseVersion` is
     * given and differs from the stored version; without it the update applies
     * to the version read inside the transaction.
     */
    update(collection, id, nextRecord, { baseVersion, systemEffect = false } = {}) {
      const info = requireCollection(collection);
      const existing = current(collection, id);
      if (!existing) throw new IntegrityViolation({ invariant: 'missing_record', collection, id });
      if (baseVersion !== undefined && baseVersion !== null && baseVersion !== existing.version) {
        throw new StaleVersion({ collection, id, baseVersion, version: existing.version });
      }
      if (info.appendOnly && !onlyMutableFieldsDiffer(info, existing, nextRecord)) {
        throw new IntegrityViolation({ invariant: 'append_only', collection, id });
      }
      if (!nextRecord || typeof nextRecord !== 'object' || Array.isArray(nextRecord)) {
        throw new IntegrityViolation({ invariant: 'record_shape', collection, id });
      }
      if (nextRecord.id !== id) throw new IntegrityViolation({ invariant: 'id_changed', collection, id });
      const content = info.envelope ? withoutStampedFields(nextRecord) : structuredClone(nextRecord);
      if (info.envelope) for (const field of STAMPED_FIELDS) if (field in existing) content[field] = existing[field];
      const stored = deepFreeze(content);
      const draft = draftOf(collection);
      const wasTouched = state.touched.has(keyOf(collection, id));
      draft.records[draft.index.get(id)] = stored;
      markTouched(collection, id, { created: false, systemEffect, before: wasTouched ? null : existing });
      return stored;
    },

    /** Allocates `EV-<n>` from the draft sequence or `<PREFIX>-<ULID>` for a registered prefix. */
    // @spec DATA-ID-012
    allocateId(kind) {
      if (kind !== 'evaluation' && registry && typeof registry.prefixFor === 'function' && !registry.prefixFor(kind)) {
        throw new TypeError(`tx.allocateId does not know the ID kind ${JSON.stringify(kind)}: use "evaluation" or a prefix registered with platform.prefix.`);
      }
      return allocateFromDocument(state, kind, nowMs, ulid);
    },

    /** Appends an audit event in this transaction (Audit Event Store): the only write path into auditEvents. */
    appendAudit(event, appendOptions) {
      return appendAuditEvent(auditWriter, event, appendOptions);
    },

    /** Queues notification requests; NOTIF receives all of them once, before stamping. */
    requestNotifications(requests) {
      if (state.notificationsFlushed) throw new Error('Notification requests arrived after they were passed to NOTIF.');
      for (const request of Array.isArray(requests) ? requests : [requests]) state.notifications.push(request);
    },

    /** Joins a store kept outside the document: { validate, write, rollback, invariant? }. */
    addParticipant(participant) {
      if (!participant || typeof participant.write !== 'function') throw new TypeError('A participant needs validate, write and rollback.');
      state.participants.push(participant);
    },

    /** Queues a change ref, published only after the write is durable. */
    emit(changeRef) {
      state.emitted.push(changeRef);
    },

    /**
     * A function another component provides (`<key>.<function>`), or null.
     * NOTIF's notify is never handed out: handlers queue requests through
     * tx.requestNotifications (DATA-REPO-013).
     */
    use(name) {
      if (name === NOTIFY_NAME) {
        throw new Error('A handler queues notification requests with tx.requestNotifications; notif.notify is not reachable through tx.use.');
      }
      const fn = typeof registry?.provided === 'function' ? registry.provided(name) : null;
      return typeof fn === 'function' ? fn : null;
    },

    /**
     * Business validation of a newly set reference (Check order step 13):
     * null when `id` names an existing record of `collection` that is
     * eligible (`eligible(record)`, by default a record that is not
     * soft-deleted), otherwise the 422 VALIDATION_FAILED AppError at `field`,
     * for the handler to throw or combine with pickWinningError. A null or
     * missing `id` sets no reference and passes.
     * @spec DATA-CHECK-010, DATA-STORE-017
     */
    referenceFailure(collection, id, { field, eligible, message } = {}) {
      if (id === null || id === undefined) return null;
      const record = typeof id === 'string' ? current(collection, id) : null;
      let ok = Boolean(record);
      if (ok) {
        try {
          ok = typeof eligible === 'function' ? eligible(record) === true : !record.deleted;
        } catch {
          ok = false;
        }
      }
      if (ok) return null;
      const text = message ?? 'Choose a record that exists and can be used here.';
      return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: text, fields: { [field ?? 'id']: text } });
    },

    /** Throws the referenceFailure when there is one (DATA-CHECK-010). */
    requireReference(collection, id, options = {}) {
      const failure = tx.referenceFailure(collection, id, options);
      if (failure) throw failure;
    },

    /**
     * Removes idempotency records created before `beforeIso`. Only the
     * idempotency.prune job may remove them, and only records older than
     * 24 h; commit validation refuses any other removal (DATA-STORE-020).
     * Returns the number removed.
     */
    pruneIdempotencyRecords(beforeIso) {
      if (!isIsoInstant(beforeIso)) throw new TypeError('pruneIdempotencyRecords needs an ISO instant.');
      const draft = draftOf(IDEMPOTENCY_COLLECTION);
      const kept = [];
      let removed = 0;
      for (const record of draft.records) {
        if (typeof record?.createdAtIso === 'string' && record.createdAtIso < beforeIso) {
          state.pruned.set(record.id, record);
          removed += 1;
        } else {
          kept.push(record);
        }
      }
      if (removed > 0) {
        draft.records = kept;
        draft.index = new Map(kept.map((record, i) => [record.id, i]));
      }
      return removed;
    },
  };

  /** The one path into auditEvents, handed only to appendAuditEvent through tx.appendAudit. */
  const auditWriter = Object.create(tx, {
    insert: { value: (collection, record, options) => insertRecord(collection, record, options), enumerable: true },
  });

  Object.defineProperty(tx, STATE, { value: state, enumerable: false });
  return tx;

  function insertRecord(collection, record, { systemEffect = false } = {}) {
    const info = requireCollection(collection);
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new IntegrityViolation({ invariant: 'record_shape', collection, id: null });
    }
    const id = record.id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new IntegrityViolation({ invariant: 'id_format', collection, id: null });
    }
    if (current(collection, id)) {
      throw new IntegrityViolation({ invariant: 'unique_id', collection, id });
    }
    const stored = deepFreeze(info.envelope ? withoutStampedFields(record) : structuredClone(record));
    const draft = draftOf(collection);
    draft.index.set(id, draft.records.length);
    draft.records.push(stored);
    markTouched(collection, id, { created: true, systemEffect });
    return stored;
  }
}

// ---------------------------------------------------------------------------
// Commit

// @spec DATA-CONC-013, EVAL-REC-002
function stampRecord(entry, stored, { nowIso, actorUserId }) {
  const { id, ...content } = stored;
  for (const field of STAMPED_FIELDS) delete content[field];
  const createdByUserId = entry.op === 'created' ? (entry.insertSystemEffect ? null : actorUserId) : (entry.before?.createdByUserId ?? stored.createdByUserId ?? null);
  const createdAtIso = entry.op === 'created' ? nowIso : (entry.before?.createdAtIso ?? stored.createdAtIso);
  const version = entry.op === 'created' ? 1 : (entry.before?.version ?? stored.version) + 1;
  return {
    id,
    version,
    createdAtIso,
    createdByUserId,
    updatedAtIso: nowIso,
    updatedByUserId: entry.allSystemEffect ? null : actorUserId,
    ...content,
  };
}

function violation(invariant, collection, id) {
  return new IntegrityViolation({ invariant, collection, id: id ?? null });
}

function checkDeleted(info, record) {
  if (!info.envelope) return true;
  if (!info.softDelete) return !Object.hasOwn(record, 'deleted');
  if (!Object.hasOwn(record, 'deleted')) return false;
  const deleted = record.deleted;
  if (deleted === null) return true;
  if (typeof deleted !== 'object' || Array.isArray(deleted)) return false;
  const keys = Object.keys(deleted).sort();
  if (keys.length !== DELETED_KEYS.length || keys.some((k, i) => k !== DELETED_KEYS[i])) return false;
  return isIsoInstant(deleted.atIso) && (deleted.byUserId === null || typeof deleted.byUserId === 'string') && typeof deleted.reason === 'string';
}

function elementsById(record, path) {
  const map = new Map();
  for (const element of valuesOf(record, path)) {
    if (element && typeof element === 'object' && typeof element.id === 'string') map.set(element.id, element);
  }
  return map;
}

function isPlainValue(value) {
  return value === null || typeof value !== 'object';
}

// @spec DATA-STORE-021, DATA-STORE-022, DATA-STORE-028
function checkAppendOnlyArrays(info, before, after) {
  for (const path of info.appendOnlyArrays) {
    const beforeValues = valuesOf(before, path);
    if (info.valueArrays.includes(path) && beforeValues.every(isPlainValue)) {
      // A plain-value array only grows: the stored list stays a prefix of the new one.
      const afterValues = valuesOf(after, path);
      if (beforeValues.some((value, i) => afterValues[i] !== value)) return false;
      continue;
    }
    const afterById = elementsById(after, path);
    for (const [id, element] of elementsById(before, path)) {
      const next = afterById.get(id);
      if (!next || !deepEqual(element, next)) return false;
    }
  }
  for (const [path, isFrozen] of Object.entries(info.immutableElements)) {
    if (typeof isFrozen !== 'function') continue;
    const afterById = elementsById(after, path);
    for (const [id, element] of elementsById(before, path)) {
      let frozen = false;
      try {
        frozen = Boolean(isFrozen(element));
      } catch {
        frozen = false;
      }
      if (!frozen) continue;
      const next = afterById.get(id);
      if (!next || !deepEqual(element, next)) return false;
    }
  }
  return true;
}

function referenceExists(state, collection, id) {
  const draft = state.drafts.get(collection);
  if (draft) return draft.index.has(id);
  const records = Array.isArray(state.snapshot[collection]) ? state.snapshot[collection] : [];
  let index = state.readIndexes.get(collection);
  if (!index) {
    index = new Map(records.map((record, i) => [record?.id, i]));
    state.readIndexes.set(collection, index);
  }
  return index.has(id);
}

function naturalKeyOf(record, key) {
  const fields = Array.isArray(key) ? key : [key];
  const values = fields.map((field) => record?.[field] ?? null);
  if (values.every((value) => value === null)) return null;
  return JSON.stringify(values);
}

/**
 * True when an update of an append-only entry changes only the fields its
 * collection declares mutable (appendOnly: { mutableFields }), the stamped
 * envelope fields aside. A plain append-only collection has none.
 */
function onlyMutableFieldsDiffer(info, before, after) {
  if (!info.appendOnlyMutableFields || info.appendOnlyMutableFields.length === 0) return false;
  if (!after || typeof after !== 'object' || Array.isArray(after)) return false;
  const free = new Set([...info.appendOnlyMutableFields, ...(info.envelope ? STAMPED_FIELDS : [])]);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (free.has(key)) continue;
    if (!deepEqual(before[key], after[key])) return false;
  }
  return true;
}

/**
 * The embedded-element rule (DATA-ENV-012): every element of an embedded
 * array the collection declares (appendOnlyArrays, immutableElements,
 * embeddedArrays) is an object whose `id` is `<PREFIX>-<ULID>` for a
 * registered prefix, and carries no `version` of its own. An appendOnlyArrays
 * path declared nowhere else may instead hold only plain values.
 */
// @spec DATA-ENV-012, DATA-ID-012
function embeddedElementsValid(state, info, record) {
  for (const path of info.embeddedArrays) {
    const elements = valuesOf(record, path);
    // An append-only array of plain values (user IDs) carries no element IDs.
    if (info.valueArrays.includes(path) && elements.every(isPlainValue)) continue;
    for (const element of elements) {
      if (!element || typeof element !== 'object' || Array.isArray(element)) return false;
      if (Object.hasOwn(element, 'version')) return false;
      const id = element.id;
      if (typeof id !== 'string') return false;
      const prefix = id.slice(0, Math.max(0, id.indexOf('-')));
      if (!isPrefixedId(id, prefix)) return false;
      if (typeof state.registry?.prefixFor === 'function' && !state.registry.prefixFor(prefix)) return false;
    }
  }
  return true;
}

/**
 * The removal rule of idempotency records (DATA-STORE-006, DATA-STORE-020):
 * only the idempotency.prune job removes them, and only entries created more
 * than 24 h before the transaction's commit time.
 */
// @spec DATA-STORE-006, DATA-STORE-008, DATA-STORE-020
function checkPruned(state) {
  if (state.pruned.size === 0) return;
  const pruneJob = isJobTransaction(state.actor) && state.actor.jobName === PRUNE_JOB && (state.source === 'job' || state.source === 'seed');
  const cutoffMs = state.nowMs - PRUNE_AGE_MS;
  for (const record of state.pruned.values()) {
    const createdMs = Date.parse(record?.createdAtIso ?? '');
    if (!pruneJob || !Number.isFinite(createdMs) || createdMs >= cutoffMs) {
      throw violation('append_only', IDEMPOTENCY_COLLECTION, record?.id ?? null);
    }
  }
}

/**
 * Commit validation of every touched record. It runs on every write,
 * including writes under a job actor and writes marked systemEffect, none of
 * which is ever passed to IAM canPerform (DATA-JOB-038). Every reference of a
 * touched record must resolve, those set earlier included: a commit that
 * touches a record whose reference is already broken is refused
 * (DATA-ERR-023); eligibility is not rechecked here (DATA-STORE-018).
 */
// @spec DATA-WRITE-009, DATA-ERR-023, DATA-STORE-019, DATA-STORE-025, DATA-ENV-012, DATA-JOB-009, DATA-JOB-037, DATA-JOB-038
function validateTouched(state, touchedByCollection) {
  const { catalog } = state;
  if (isJobTransaction(state.actor)) {
    const evaluation = touchedByCollection.get('evaluations')?.[0];
    if (evaluation) throw violation('job_wrote_evaluation', 'evaluations', evaluation.id);
  }
  checkPruned(state);

  for (const [collection, entries] of touchedByCollection) {
    const info = catalog.get(collection);
    const draft = state.drafts.get(collection);
    for (const entry of entries) {
      const record = draft.records[draft.index.get(entry.id)];
      if (!idMatchesKind(record.id, info.idKind)) throw violation('id_format', collection, record.id);
      if (!checkDeleted(info, record)) throw violation('envelope', collection, record.id);
      if (info.schema) {
        const result = validate(info.schema, record);
        if (!result.ok) throw violation('schema', collection, record.id);
      }
      if (!embeddedElementsValid(state, info, record)) throw violation('embedded_element', collection, record.id);
      if (info.appendOnly && entry.op === 'updated' && entry.before && !onlyMutableFieldsDiffer(info, entry.before, record)) {
        throw violation('append_only', collection, record.id);
      }
      if (entry.before && !checkAppendOnlyArrays(info, entry.before, record)) {
        throw violation('append_only', collection, record.id);
      }
      for (const [path, target] of Object.entries(info.references)) {
        for (const value of valuesOf(record, path)) {
          if (typeof value !== 'string' || !referenceExists(state, target, value)) {
            throw violation('reference', collection, record.id);
          }
        }
      }
    }

    if (info.naturalKeys.length > 0) {
      const touchedIds = new Set(entries.map((entry) => entry.id));
      for (const key of info.naturalKeys) {
        const seen = new Map();
        for (const record of draft.records) {
          const value = naturalKeyOf(record, key);
          if (value === null) continue;
          const other = seen.get(value);
          if (other !== undefined && (touchedIds.has(record.id) || touchedIds.has(other))) {
            throw violation('unique_key', collection, touchedIds.has(record.id) ? record.id : other);
          }
          if (other === undefined) seen.set(value, record.id);
        }
      }
    }
  }
}

/**
 * Component commit checks (Component registration > Commit checks): after the
 * global checks of validateTouched and before any participant's validate,
 * every check registered for a touched record's collection, resolved by name
 * now, gets (before, after, view); the first finding fails the commit, and a
 * result that is not an array fails it closed under the registration's code.
 */
// @spec DATA-WRITE-028, DATA-WRITE-029
function runCommitChecks(tx, state, touchedByCollection) {
  const checks = typeof state.registry?.commitChecks === 'function' ? state.registry.commitChecks() : [];
  if (checks.length === 0) return;
  const view = Object.freeze({
    get: (collection, id) => tx.get(collection, id),
    list: (collection, query) => tx.list(collection, query),
    now: state.nowIso,
  });
  for (const [collection, entries] of touchedByCollection) {
    const forCollection = checks.filter((entry) => entry.collection === collection);
    if (forCollection.length === 0) continue;
    const draft = state.drafts.get(collection);
    for (const entry of entries) {
      const after = draft.records[draft.index.get(entry.id)];
      for (const registered of forCollection) {
        const findings = registered.check(entry.before ?? null, after, view);
        if (!Array.isArray(findings)) throw violation(registered.code, collection, entry.id);
        if (findings.length > 0) throw violation(findings[0]?.code ?? registered.code, collection, entry.id);
      }
    }
  }
}

function refOf(record) {
  return { collection: record.collection, id: record.id, version: record.version };
}

/**
 * Refuses a change committed by a create or action without an audit event:
 * INTEGRITY_VIOLATION (invariant `audit_event_missing`), naming the first
 * changed record. Audit-exempt actions start their transaction without
 * requireAudit (server/audit/audit-store.js isAuditExempt).
 * @spec DATA-AUDIT-022
 */
function assertAudited(state) {
  let firstChange = null;
  for (const entry of state.touched.values()) {
    if (entry.collection === 'auditEvents') return;
    if (entry.collection !== 'idempotencyRecords') firstChange ??= entry;
  }
  if (!firstChange && state.participants.length === 0) return;
  throw new IntegrityViolation({ invariant: 'audit_event_missing', collection: firstChange?.collection ?? null, id: firstChange?.id ?? null });
}

/**
 * Finishes a transaction: NOTIF flush, the no-change check, envelope
 * stamping, the idempotency record and commit validation.
 * @param {object} tx a transaction from beginTransaction
 * @param {{ value?: unknown, notifyHook?: (tx: object, requests: object[]) => unknown }} [options]
 *   value: what the transaction's work returned (its `primary` and `data` go into the idempotency record)
 * @returns {Promise<null | { document: object, changes: object[], auditEventIds: string[], participants: object[], emitted: object[] }>}
 *   null when the transaction committed nothing
 */
// @spec DATA-REPO-012, DATA-REPO-017, DATA-WRITE-008, DATA-WRITE-009, DATA-WRITE-021, DATA-IDEM-004, DATA-IDEM-011, DATA-IDEM-019, DATA-IDEM-020, DATA-STORE-019, DATA-STORE-020, DATA-STORE-021, DATA-STORE-022, DATA-STORE-023, DATA-JOB-037
// @spec EVAL-CHECK-014
export async function commitTransaction(tx, { value, notifyHook } = {}) {
  const state = tx?.[STATE];
  if (!state) throw new TypeError('commitTransaction needs a transaction from beginTransaction.');

  // 1. Every queued notification request goes to NOTIF once, after the producer changes and before stamping.
  if (state.notifications.length > 0) {
    if (typeof notifyHook !== 'function') throw new Error('Notification requests were queued but no notify hook is assembled.');
    const requests = [...state.notifications];
    state.notificationsFlushed = true;
    await notifyHook(tx, requests);
  }
  state.notificationsFlushed = true;

  const idempotency = state.idempotency;
  const writesResults = Boolean(idempotency && Array.isArray(idempotency.results));
  if (state.touched.size === 0 && state.participants.length === 0 && state.pruned.size === 0 && !writesResults) return null;

  // A create or action that commits a change appends at least one audit event (DATA-AUDIT-022).
  if (state.requireAudit) assertAudited(state);

  // 2. Stamp every touched envelope: the only stamping point.
  const actorUserId = userIdOf(state.actor);
  const touchedByCollection = new Map();
  for (const entry of state.touched.values()) {
    const info = state.catalog.get(entry.collection);
    const draft = state.drafts.get(entry.collection);
    const i = draft.index.get(entry.id);
    if (info.envelope) draft.records[i] = deepFreeze(stampRecord(entry, draft.records[i], { nowIso: state.nowIso, actorUserId }));
    if (!touchedByCollection.has(entry.collection)) touchedByCollection.set(entry.collection, []);
    touchedByCollection.get(entry.collection).push(entry);
  }

  const changes = [];
  const auditEventIds = [];
  for (const entry of state.touched.values()) {
    const draft = state.drafts.get(entry.collection);
    const after = draft.records[draft.index.get(entry.id)];
    if (entry.collection === 'auditEvents') auditEventIds.push(entry.id);
    // Every touched record is a change; the change log, the live stream and
    // the effects leave out the unpublished collections (Repository, Live updates).
    changes.push({
      collection: entry.collection,
      id: entry.id,
      version: after.version,
      op: entry.op,
      programCode: after.programCode ?? entry.before?.programCode ?? null,
      recipientUserId: after.recipientUserId ?? entry.before?.recipientUserId ?? null,
      visibleBefore: entry.before
        ? { programCode: entry.before.programCode ?? null, recipientUserId: entry.before.recipientUserId ?? null }
        : null,
      before: entry.before ?? null,
      after,
    });
  }

  // 3. The idempotency record, in the same transaction as the change.
  if (idempotency && (state.touched.size > 0 || state.participants.length > 0 || writesResults)) {
    const record = {
      id: allocateFromDocument(state, 'IDK', state.nowMs, state.ulid),
      userId: idempotency.userId,
      key: idempotency.key,
      method: idempotency.method,
      path: idempotency.path,
      bodyHash: idempotency.bodyHash,
      status: idempotency.status,
    };
    if (writesResults) {
      record.results = structuredClone(idempotency.results);
    } else {
      const primaryRef = value?.primary ?? idempotency.primary ?? null;
      if (primaryRef && typeof primaryRef === 'object') {
        const primary = tx.get(primaryRef.collection, primaryRef.id);
        record.primary = { collection: primaryRef.collection, id: primaryRef.id, version: primary?.version ?? primaryRef.version ?? null };
      } else {
        record.primary = null;
      }
      const published = changes.filter((c) => !UNPUBLISHED_COLLECTIONS.has(c.collection));
      record.effects = {
        created: published.filter((c) => c.op === 'created').map(refOf),
        changed: published.filter((c) => c.op === 'updated').map(refOf),
      };
      if (record.primary === null) {
        const responseData = idempotency.responseData !== undefined ? idempotency.responseData : value?.data;
        if (responseData !== undefined) record.responseData = structuredClone(responseData);
      }
    }
    record.createdAtIso = state.nowIso;
    tx.insert('idempotencyRecords', record);
    const entry = state.touched.get(keyOf('idempotencyRecords', record.id));
    if (!touchedByCollection.has('idempotencyRecords')) touchedByCollection.set('idempotencyRecords', []);
    touchedByCollection.get('idempotencyRecords').push(entry);
  }

  // 4. Commit validation of every touched record, then the component commit checks.
  validateTouched(state, touchedByCollection);
  runCommitChecks(tx, state, touchedByCollection);

  // The next document: the committed snapshot with the changed collections replaced.
  const snapshot = state.snapshot;
  const document = { ...snapshot };
  for (const [collection, draft] of state.drafts) document[collection] = draft.records;
  document.sequences = state.sequences;
  document.storeRev = (Number.isInteger(snapshot.storeRev) ? snapshot.storeRev : 0) + 1;
  document.meta = { ...(snapshot.meta ?? {}), lastCommitAtIso: state.nowIso };

  return { document, changes, auditEventIds, participants: [...state.participants], emitted: [...state.emitted] };
}

/** The options a transaction was started with (for the repository). */
export function transactionStateOf(tx) {
  const state = tx?.[STATE];
  if (!state) return null;
  return { actor: state.actor, source: state.source, requestId: state.requestId, nowIso: state.nowIso };
}

export { isJobTransaction };
