// In-memory change log ring buffer (data-platform design: Live Updates,
// Change log and Stream behavior; Module Map: server/live/change-log.js).
//
// Every durable commit appends one entry { storeRev, atIso, changes }. Each
// change carries { collection, id, version, programCode, recipientUserId,
// visibleBefore } and, when the server appends it, the deep-frozen records
// `before` and `after` (plus `op`) that the live hub evaluates IAM canSee
// against. The kept records stay in this process and are never sent.
//
// Retention: the last `maxCommits` commits or the commits of the last
// `minMinutes` minutes, whichever holds more.
// @spec DATA-LIVE-014, DATA-LIVE-015, DATA-LIVE-017, DATA-LIVE-018, DATA-LIVE-019, DATA-LIVE-039

const MINUTE_MS = 60 * 1000;

/**
 * Collections whose writes are never published as change refs (DATA-LIVE-016).
 * Their changes are dropped when a commit is appended.
 */
export const UNPUBLISHED_COLLECTIONS = Object.freeze(['idempotencyRecords', 'auditEvents', 'notificationLedger', 'slaOwnerEpisodes']);

const UNPUBLISHED = new Set(UNPUBLISHED_COLLECTIONS);

function atMsOf(entry) {
  const ms = Date.parse(entry.atIso);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Creates the change log.
 * @param {{ maxCommits?: number, minMinutes?: number, clock: { nowMs: () => number }, storeEpoch: string, storeRev?: number }} options
 *   storeEpoch and storeRev are the epoch and the storeRev the store was loaded at.
 */
export function createChangeLog({ maxCommits = 5000, minMinutes = 60, clock, storeEpoch, storeRev = 0 } = {}) {
  if (!clock || typeof clock.nowMs !== 'function') throw new TypeError('createChangeLog needs a clock with nowMs().');
  if (typeof storeEpoch !== 'string' || storeEpoch.length === 0) throw new TypeError('createChangeLog needs the store epoch.');
  if (!Number.isInteger(storeRev) || storeRev < 0) throw new TypeError('createChangeLog needs the loaded storeRev as a non-negative integer.');

  const retentionMs = minMinutes * MINUTE_MS;
  // Entries live in `buffer` from index `head`; dropping the oldest moves head.
  let buffer = [];
  let head = 0;
  let currentRev = storeRev;
  const appendListeners = new Set();

  function size() {
    return buffer.length - head;
  }

  function compact() {
    if (head > 1024 && head * 2 > buffer.length) {
      buffer = buffer.slice(head);
      head = 0;
    }
  }

  function prune() {
    const cutoffMs = clock.nowMs() - retentionMs;
    while (size() > maxCommits && atMsOf(buffer[head]) < cutoffMs) {
      buffer[head] = undefined;
      head += 1;
    }
    compact();
  }

  /**
   * Appends one commit. Changes to unpublished collections are left out; a
   * commit with no other change still takes its place in storeRev order. A
   * commit already appended (storeRev not after the latest) is ignored, so the
   * commit path and the live hub may both offer the same commit.
   * @param {{ storeRev: number, atIso: string, changes: object[] }} entry
   * @returns {boolean} whether the entry was appended
   */
  function append(entry) {
    if (!entry || !Number.isInteger(entry.storeRev)) throw new TypeError('A change log entry needs an integer storeRev.');
    if (entry.storeRev <= currentRev) return false;
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    const published = changes.every((c) => !UNPUBLISHED.has(c?.collection)) ? changes : changes.filter((c) => !UNPUBLISHED.has(c?.collection));
    const kept = published === entry.changes ? entry : { ...entry, changes: published };
    buffer.push(kept);
    currentRev = entry.storeRev;
    prune();
    for (const listener of [...appendListeners]) {
      try {
        listener(kept);
      } catch {
        // A failing listener never undoes or blocks an append.
      }
    }
    return true;
  }

  /** Index in `buffer` of the first entry whose storeRev is greater than rev. */
  function firstAfter(rev) {
    let lo = head;
    let hi = buffer.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (buffer[mid].storeRev <= rev) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * The buffered commits after `rev` in storeRev order, or a resync.
   * @param {string} epoch
   * @param {number} rev
   * @returns {{ entries: object[] } | { resync: true, reason: 'epoch_changed' | 'buffer_exceeded' }}
   */
  function since(epoch, rev) {
    if (epoch !== storeEpoch || !Number.isInteger(rev) || rev > currentRev) return { resync: true, reason: 'epoch_changed' };
    // The oldest rev a caller may hold and still be replayed: the commit
    // before the oldest buffered one, or the current rev when nothing is buffered.
    const replayableFrom = size() === 0 ? currentRev : buffer[head].storeRev - 1;
    if (rev < replayableFrom) return { resync: true, reason: 'buffer_exceeded' };
    return { entries: buffer.slice(firstAfter(rev)) };
  }

  /** storeRev of the oldest buffered commit, or null when nothing is buffered. */
  function oldestRev() {
    return size() === 0 ? null : buffer[head].storeRev;
  }

  return {
    append,
    since,
    size,
    oldestRev,
    /** The storeRev of the latest commit this log knows (the loaded rev before any append). */
    storeRev: () => currentRev,
    /** The store epoch the log was created for. */
    storeEpoch: () => storeEpoch,
    /**
     * Calls `listener(entry)` after each append (the live hub delivers from it).
     * @returns {() => void} ends the subscription
     */
    onAppend(listener) {
      appendListeners.add(listener);
      return () => appendListeners.delete(listener);
    },
  };
}
