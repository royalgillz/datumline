// The reporting result cache (reporting design: Computation and Delivery).
// One process-wide cache serves the metrics and drill-down queries. An entry
// is keyed by (storeEpoch, storeRev, asOfIso, actorUserId, normalized
// request): keying by user means two users never share an entry, keying by
// minute means time-dependent figures refresh at least once a minute. At
// most RESULT_CACHE_MAX_ENTRIES entries are held, the least recently used
// evicted first (a hit counts as a use), and the first access under another
// storeEpoch drops every entry.
// Test data only: this module holds no record and no PHI.

/** The most entries the cache holds. */
export const RESULT_CACHE_MAX_ENTRIES = 500;

/** JSON text of a value with every object's keys sorted, so key order never splits an entry. */
function normalized(value) {
  if (Array.isArray(value)) return `[${value.map(normalized).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${normalized(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * @param {{ maxEntries?: number }} [options]
 * @returns {{ getOrCompute(key: { storeEpoch, storeRev, asOfIso, actorUserId, request }, compute: () => unknown): unknown, readonly size: number, clear(): void }}
 */
// @spec RPT-CALC-004, RPT-CALC-005, RPT-CALC-006, RPT-CALC-007
export function createResultCache({ maxEntries = RESULT_CACHE_MAX_ENTRIES } = {}) {
  // A Map keeps insertion order: re-inserting on a hit makes the first key the least recently used.
  const entries = new Map();
  let epoch = null;
  return {
    getOrCompute(key, compute) {
      if (key.storeEpoch !== epoch) {
        entries.clear();
        epoch = key.storeEpoch;
      }
      const text = normalized([key.storeRev, key.asOfIso, key.actorUserId, key.request]);
      if (entries.has(text)) {
        const hit = entries.get(text);
        entries.delete(text);
        entries.set(text, hit);
        return hit;
      }
      const value = compute();
      entries.set(text, value);
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      return value;
    },
    get size() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
  };
}
