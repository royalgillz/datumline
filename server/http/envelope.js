// Success bodies (data-platform design, Shared conventions: Endpoint style).
//
//   read     { data: record, meta: { storeEpoch, storeRev } }
//   list     { data: [records], meta: { storeEpoch, storeRev, nextCursor, missing?, total?, excluded? } }
//   action   { data: primary record, effects: { created, changed }, meta: { storeEpoch, storeRev, auditEventIds, idempotentReplay } }
//   per-item bulk   { data: { results }, meta: { storeEpoch, storeRev, auditEventIds, idempotentReplay } }
//
// A ref is { collection, id, version }.

/**
 * The store position every success body carries.
 * @param {{ storeEpoch(): string, storeRev(): number }} repo
 * @returns {{ storeEpoch: string, storeRev: number }}
 * @spec DATA-API-019, DATA-API-020, DATA-API-023
 */
export function metaFor(repo) {
  return { storeEpoch: repo.storeEpoch(), storeRev: repo.storeRev() };
}

function storeMeta(meta = {}) {
  return { storeEpoch: meta.storeEpoch, storeRev: meta.storeRev };
}

/**
 * A single-record read body.
 * @spec DATA-API-019
 */
export function readBody(data, meta) {
  return { data, meta: storeMeta(meta) };
}

/**
 * A list read body. The optional meta keys appear only when given.
 * @param {object[]} data
 * @param {{ storeEpoch: string, storeRev: number, nextCursor?: string | null, missing?: string[], total?: number, excluded?: number }} meta
 * @spec DATA-API-020, DATA-API-021
 */
export function listBody(data, meta = {}) {
  const out = { ...storeMeta(meta), nextCursor: meta.nextCursor ?? null };
  for (const key of ['missing', 'total', 'excluded']) {
    if (meta[key] !== undefined) out[key] = meta[key];
  }
  return { data, meta: out };
}

/** A ref with exactly { collection, id, version }. */
export function toRef(ref) {
  return { collection: ref.collection, id: ref.id, version: ref.version };
}

/**
 * A create or action body.
 * @param {{
 *   data: unknown,
 *   effects?: { created?: object[], changed?: object[] },
 *   meta?: { storeEpoch: string, storeRev: number, auditEventIds?: string[], idempotentReplay?: boolean },
 *   created?: object[], changed?: object[],
 *   storeEpoch?: string, storeRev?: number, auditEventIds?: string[], idempotentReplay?: boolean,
 * }} result
 * @spec DATA-API-023
 */
export function actionBody(result = {}) {
  const meta = result.meta ?? {};
  const effects = result.effects ?? {};
  const created = effects.created ?? result.created ?? [];
  const changed = effects.changed ?? result.changed ?? [];
  return {
    data: result.data ?? null,
    effects: { created: created.map(toRef), changed: changed.map(toRef) },
    meta: {
      storeEpoch: meta.storeEpoch ?? result.storeEpoch,
      storeRev: meta.storeRev ?? result.storeRev,
      auditEventIds: [...(meta.auditEventIds ?? result.auditEventIds ?? [])],
      idempotentReplay: Boolean(meta.idempotentReplay ?? result.idempotentReplay ?? false),
    },
  };
}

/**
 * A per-item bulk body: 200 with data.results, each
 * { id, outcome: "applied" | "failed", record?, error? }.
 * @param {{ results: object[], meta: object }} result
 * @spec DATA-CONC-010, DATA-IDEM-012
 */
export function bulkResultsBody({ results, meta = {} }) {
  return {
    data: { results },
    meta: {
      ...storeMeta(meta),
      auditEventIds: [...(meta.auditEventIds ?? [])],
      idempotentReplay: Boolean(meta.idempotentReplay ?? false),
    },
  };
}

/**
 * The URL collection name: the kebab-case of the store collection
 * (careNavigators is care-navigators).
 * @spec DATA-NAME-013
 */
export function collectionPath(collection) {
  return String(collection).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/** The store collection of a URL collection name (care-navigators is careNavigators). */
export function collectionFromPath(segment) {
  return String(segment).replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/**
 * The Location of a created record: /api/<collection path>/<id>.
 * @spec DATA-API-022
 */
export function locationFor(collection, id) {
  return `/api/${collectionPath(collection)}/${encodeURIComponent(id)}`;
}
