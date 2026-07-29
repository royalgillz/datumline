// The repository's view of the registered collections and the small pure
// helpers commit validation and startup validation share (data-platform
// design: Component registration options, Store Model, Append-only
// enforcement, Referential integrity). Private to server/repo/.
// @spec DATA-STORE-008, DATA-STORE-019, DATA-STORE-022

import { isEvaluationId, isPrefixedId } from '../../src/domain/ids.js';

/** Envelope fields the server stamps; a handler's values for them are ignored. */
export const STAMPED_FIELDS = Object.freeze(['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']);

/** Collections whose writes are never published as change refs (Live Updates > Change log). */
export const UNPUBLISHED_COLLECTIONS = Object.freeze(
  new Set(['auditEvents', 'idempotencyRecords', 'notificationLedger', 'slaOwnerEpisodes', 'migrations']),
);

/** The transaction sources (Repository interface). */
export const SOURCES = Object.freeze(new Set(['user', 'job', 'seed', 'system']));

/**
 * Embedded arrays DATA treats as append-only whatever the owner registers:
 * an evaluation's content versions (Append-only enforcement, DATA-STORE-021).
 */
const DATA_APPEND_ONLY_ARRAYS = Object.freeze({ evaluations: Object.freeze(['versions']) });

/** Top-level document keys that are not collections (Document layout). */
export const DOCUMENT_FIELDS = Object.freeze(['schemaVersion', 'storeRev', 'meta', 'sequences']);

/** Collections every store holds, whatever is registered (Document layout, DATA-STORE-027). */
export const REQUIRED_COLLECTIONS = Object.freeze(['migrations', 'idempotencyRecords', 'auditEvents', 'settings']);

const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** True for an ISO 8601 UTC instant ending in Z that parses. */
export function isIsoInstant(value) {
  return typeof value === 'string' && ISO_Z.test(value) && !Number.isNaN(Date.parse(value));
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

// A registration entry never changes after assembly, so its catalogue entry is
// built once and reused by every transaction (the seed replays thousands).
const infoCache = new WeakMap();

function info(name, entry) {
  if (entry && typeof entry === 'object') {
    const cached = infoCache.get(entry);
    if (cached?.name === name) return cached;
    const built = buildInfo(name, entry);
    infoCache.set(entry, built);
    return built;
  }
  return buildInfo(name, entry);
}

function buildInfo(name, entry) {
  const appendOnlyArrays = [...new Set([...listOf(entry?.appendOnlyArrays), ...(DATA_APPEND_ONLY_ARRAYS[name] ?? [])])];
  const immutableElements = entry?.immutableElements && typeof entry.immutableElements === 'object' ? entry.immutableElements : {};
  const appendOnly = entry?.appendOnly;
  return Object.freeze({
    name,
    owner: entry?.owner ?? null,
    schema: entry?.schema ?? null,
    idKind: entry?.idKind ?? null,
    softDelete: Boolean(entry?.softDelete),
    appendOnly: Boolean(appendOnly),
    // An append-only collection with delivery-state-like fields that may change (NOTIF's outbox).
    appendOnlyMutableFields: Object.freeze(listOf(appendOnly?.mutableFields)),
    envelope: entry?.envelope !== false,
    appendOnlyArrays: Object.freeze(appendOnlyArrays),
    immutableElements,
    // Every embedded array whose elements carry their own IDs (DATA-ENV-012).
    embeddedArrays: Object.freeze([...new Set([...listOf(entry?.embeddedArrays), ...appendOnlyArrays, ...Object.keys(immutableElements)])]),
    // Append-only paths that may instead hold plain values (EVAL's opsAssigneeUserIds), checked by prefix.
    valueArrays: Object.freeze(
      appendOnlyArrays.filter((path) => !listOf(entry?.embeddedArrays).includes(path) && !Object.hasOwn(immutableElements, path)),
    ),
    naturalKeys: listOf(entry?.naturalKeys),
    references: entry?.references && typeof entry.references === 'object' ? entry.references : {},
    restoreAction: typeof entry?.restoreAction === 'string' ? entry.restoreAction : null,
    registered: Boolean(entry),
  });
}

/**
 * The collection catalogue: the registered collections, each with the rules
 * its registration declares (and DATA's own rules for an evaluation's
 * versions[]). Nothing is added for a collection no component registered.
 * @param {{ collections?: () => object[] } | null | undefined} registry
 * @returns {Map<string, ReturnType<typeof info>>}
 */
// @spec DATA-SEAM-007, DATA-STORE-008, DATA-STORE-021
export function collectionCatalog(registry) {
  const catalog = new Map();
  const entries = typeof registry?.collections === 'function' ? registry.collections() : [];
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') continue;
    catalog.set(entry.name, info(entry.name, entry));
  }
  return catalog;
}

/**
 * True when `id` has the format of the collection's ID kind. A collection
 * without an ID kind (its owner chooses and validates its IDs) accepts any
 * non-empty string.
 */
export function idMatchesKind(id, idKind) {
  if (typeof id !== 'string' || id.length === 0) return false;
  if (idKind === null || idKind === undefined) return true;
  if (idKind === 'evaluation') return isEvaluationId(id);
  return isPrefixedId(id, idKind);
}

/**
 * Every value at a field path: dotted from the record root, `[]` after a
 * segment that is an array. Arrays found at the end of the path are
 * flattened, and null or missing values are left out.
 * @param {object} record
 * @param {string} path
 * @returns {unknown[]}
 */
export function valuesAtPath(record, path) {
  let current = [record];
  for (const raw of String(path).split('.')) {
    const isArray = raw.endsWith('[]');
    const name = isArray ? raw.slice(0, -2) : raw;
    const next = [];
    for (const value of current) {
      if (value === null || typeof value !== 'object') continue;
      const child = value[name];
      if (child === undefined || child === null) continue;
      if (isArray) {
        if (Array.isArray(child)) next.push(...child);
      } else {
        next.push(child);
      }
    }
    current = next;
  }
  const out = [];
  for (const value of current) {
    if (Array.isArray(value)) {
      for (const item of value) if (item !== null && item !== undefined) out.push(item);
    } else if (value !== null && value !== undefined) {
      out.push(value);
    }
  }
  return out;
}

/** Structural deep equality of JSON-shaped values. */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key)) return false;
    if (!deepEqual(a[key], b[key])) return false;
  }
  return true;
}

/** Freezes a JSON-shaped value and everything inside it; already-frozen parts are skipped. */
export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

/**
 * True when `record` matches a named query object such as
 * `{ ids, programCodes, status, includeDeleted }`. `ids` and `programCodes`
 * match `id` and `programCode` (or a record's `programCodes` array); any other
 * key matches the field of that name, an array value meaning "one of" and an
 * array field matching when it holds one of the values. Soft-deleted records
 * match only with `includeDeleted: true`.
 */
export function matchesQuery(record, query) {
  const q = query ?? {};
  if (q.includeDeleted !== true && record?.deleted) return false;
  for (const [key, value] of Object.entries(q)) {
    if (value === undefined || key === 'includeDeleted') continue;
    if (key === 'ids') {
      const ids = Array.isArray(value) ? value : String(value).split(',');
      if (!ids.includes(record.id)) return false;
      continue;
    }
    let field = key;
    if (key === 'programCodes') {
      // A record scoped to one program has `programCode`; one spanning several (a user) has `programCodes`.
      field = record && !Object.hasOwn(record, 'programCode') && Array.isArray(record.programCodes) ? 'programCodes' : 'programCode';
    }
    const actual = record?.[field];
    if (Array.isArray(actual)) {
      const wanted = Array.isArray(value) ? value : [value];
      if (!actual.some((item) => wanted.includes(item))) return false;
    } else if (Array.isArray(value)) {
      if (!value.includes(actual)) return false;
    } else if (actual !== value) {
      return false;
    }
  }
  return true;
}
