// The repository: the only code that touches storage (data-platform design:
// Repository interface, Writer queue and commit, Transaction participants;
// Module Map `server/repo/repository.js`, Module contracts > Repository).
//
// The committed state is one deep-frozen snapshot. Reads (get, list,
// storeRev, storeEpoch, storeOrigin) are synchronous and lock-free over it.
// Every write runs in transact() through the one FIFO writer: the
// transaction clock is read when the writer is acquired, the work runs on a
// draft, commitTransaction stamps and validates, then participants validate
// and write, and the document is written atomically. Then, still holding the
// writer, the snapshot is swapped and onDurableCommit listeners run (the
// change log append); the writer is released, and only then is the commit
// published to onCommit listeners (change events, job triggers, health). A
// failed write keeps the previous snapshot, emits nothing and records
// lastWriteError; a failed participant rollback is an INTEGRITY_VIOLATION.
// @spec DATA-REPO-001, DATA-REPO-003, DATA-REPO-004, DATA-REPO-005, DATA-REPO-011, DATA-REPO-018, DATA-WRITE-001, DATA-WRITE-002, DATA-WRITE-003, DATA-WRITE-007, DATA-WRITE-014, DATA-WRITE-015, DATA-WRITE-016, DATA-WRITE-017, DATA-WRITE-020, DATA-WRITE-022, DATA-WRITE-023, DATA-WRITE-024, DATA-WRITE-025, DATA-WRITE-026, DATA-WRITE-027

import { collectionCatalog, deepFreeze, matchesQuery, SOURCES } from './catalog.js';
import { IntegrityViolation, StaleVersion, StoreBusy, StoreWriteFailed } from './errors.js';
import { beginTransaction, commitTransaction } from './unit-of-work.js';
import { createUlid, highestStoredUlid } from './ulid.js';
import { createWriterQueue } from './writer-queue.js';

export { IntegrityViolation, StaleVersion, StoreBusy, StoreWriteFailed };

/** Where runTransaction hands the commit payload to transact for publishing. */
const PUBLISH = Symbol('groundline.publish');

function nowOf(clock) {
  if (clock && typeof clock.nowMs === 'function') {
    const ms = clock.nowMs();
    return { nowMs: ms, nowIso: new Date(ms).toISOString() };
  }
  if (clock && typeof clock.nowIso === 'function') {
    const iso = clock.nowIso();
    const ms = Date.parse(iso);
    return { nowMs: ms, nowIso: new Date(ms).toISOString() };
  }
  throw new TypeError('A transaction needs a clock with nowMs() or nowIso().');
}

function errorSummary(error) {
  return { code: typeof error?.code === 'string' ? error.code : null, message: error?.message ? String(error.message) : 'Unknown error.' };
}

/**
 * Opens the repository over a store (JSON or memory).
 * @param {{
 *   store: { load: () => Promise<object>, write: (document: object) => Promise<void> },
 *   registry: object,
 *   clock: { nowMs: () => number, nowIso: () => string },
 *   ulid?: { next: (nowMs: number) => string },
 *   writer?: { enqueue: (job: () => unknown) => Promise<unknown> },
 *   notifyHook?: (tx: object, requests: object[]) => unknown,
 *   logger?: { info?: Function, warn?: Function, error?: Function },
 * }} options
 * @returns {Promise<object>} the repository, once the store is loaded
 */
// @spec DATA-REPO-001, DATA-REPO-003, DATA-REPO-004, DATA-REPO-005, DATA-REPO-018, DATA-WRITE-001, DATA-WRITE-002, DATA-ID-019
export async function createRepository({ store, registry, clock, ulid, writer, notifyHook, logger } = {}) {
  if (!store || typeof store.load !== 'function' || typeof store.write !== 'function') {
    throw new TypeError('createRepository needs a store with load() and write(document).');
  }
  const ids = ulid ?? createUlid();
  const queue = writer ?? createWriterQueue();

  let snapshot = deepFreeze(await store.load());
  // A seed and a frozen clock can share one millisecond: new IDs continue after every stored one (DATA-ID-019).
  ids.continueAfter?.(highestStoredUlid(snapshot));
  let indexes = new Map();
  const commitListeners = new Set();
  const durableListeners = new Set();
  const violationListeners = new Set();
  const writeErrorListeners = new Set();
  const stats = {
    lastCommitAtIso: snapshot?.meta?.lastCommitAtIso ?? null,
    lastWriteDurationMs: null,
    lastWriteError: null,
  };

  function log(level, message, details) {
    try {
      logger?.[level]?.(message, details);
    } catch {
      // A failing logger never fails a commit.
    }
  }

  function committedArray(collection) {
    const value = snapshot?.[collection];
    return Array.isArray(value) ? value : [];
  }

  function indexOf(collection) {
    let index = indexes.get(collection);
    if (!index) {
      index = new Map();
      committedArray(collection).forEach((record, i) => index.set(record?.id, i));
      indexes.set(collection, index);
    }
    return index;
  }

  /** The committed, deep-frozen record, or null. */
  function get(collection, id) {
    const i = indexOf(collection).get(id);
    return i === undefined ? null : committedArray(collection)[i];
  }

  /** Committed records matching a named query object, in stored order. */
  function list(collection, query = {}) {
    return committedArray(collection).filter((record) => matchesQuery(record, query));
  }

  function notifyViolation(error, { source, requestId }) {
    const event = {
      owner: 'DATA',
      code: 'INTEGRITY_VIOLATION',
      invariant: error.details?.invariant ?? null,
      collection: error.details?.collection ?? null,
      entityType: error.details?.collection ?? null,
      entityId: error.details?.id ?? null,
      source: source ?? null,
      requestId: requestId ?? null,
      atIso: nowOf(clock).nowIso,
    };
    log('error', 'A commit was rejected because it would break a store invariant.', { requestId, details: event });
    for (const listener of violationListeners) {
      try {
        listener(event);
      } catch {
        // Health listeners never fail the request.
      }
    }
  }

  function recordWriteError(error, { requestId }) {
    stats.lastWriteError = { atIso: nowOf(clock).nowIso, ...errorSummary(error) };
    log('error', 'The store file write failed; nothing was committed.', { requestId, details: stats.lastWriteError });
    for (const listener of writeErrorListeners) {
      try {
        listener(stats.lastWriteError);
      } catch {
        // Health listeners never fail the request.
      }
    }
  }

  async function rollbackAll(wrote, context) {
    let failed = null;
    for (const participant of [...wrote].reverse()) {
      try {
        if (typeof participant.rollback === 'function') await participant.rollback();
      } catch (error) {
        failed ??= { participant, error };
      }
    }
    if (failed) {
      // The participant names its invariant and, when it can, the record its
      // write concerned (IAM's credentials: collection users, the user ID).
      const { invariant, collection, id } = failed.participant;
      const violation = new IntegrityViolation({
        invariant: invariant ?? 'participant_rollback_failed',
        collection: typeof collection === 'string' ? collection : null,
        id: typeof id === 'string' ? id : null,
      });
      notifyViolation(violation, context);
      return violation;
    }
    return null;
  }

  function callListeners(listeners, payload) {
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch (error) {
        log('error', 'A commit listener failed.', { requestId: payload?.requestId ?? null, details: errorSummary(error) });
      }
    }
  }

  /** Commit step 7, after the writer is released: change events, job triggers, health. */
  function publish(payload) {
    callListeners(commitListeners, payload);
  }

  function emittedChanges(emitted, changes) {
    const seen = new Set(changes.map((c) => `${c.collection}\u0000${c.id}`));
    const extra = [];
    for (const ref of emitted) {
      if (!ref || typeof ref.collection !== 'string' || typeof ref.id !== 'string') continue;
      const key = `${ref.collection}\u0000${ref.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const after = get(ref.collection, ref.id);
      extra.push({
        collection: ref.collection,
        id: ref.id,
        version: after?.version ?? ref.version ?? null,
        op: ref.op ?? 'updated',
        programCode: after?.programCode ?? null,
        recipientUserId: after?.recipientUserId ?? null,
        visibleBefore: null,
        before: null,
        after: after ?? null,
      });
    }
    return extra;
  }

  async function runTransaction(work, options, source) {
    const txClock = options.clock ?? clock;
    const { nowMs, nowIso } = nowOf(txClock);
    const actor = options.actor ?? null;
    const requestId = options.requestId ?? null;
    const context = { source, requestId };
    const base = snapshot;
    const tx = beginTransaction(base, {
      actor,
      source,
      requestId,
      idempotency: options.idempotency ?? null,
      requireAudit: Boolean(options.requireAudit),
      nowIso,
      nowMs,
      ulid: ids,
      registry,
      catalog: collectionCatalog(registry),
    });

    let value;
    let prepared;
    try {
      value = await work(tx);
      prepared = await commitTransaction(tx, { value, notifyHook });
    } catch (error) {
      if (error instanceof IntegrityViolation) notifyViolation(error, context);
      throw error;
    }
    if (!prepared) return { value, commit: null };

    // Participants: every validate, then every write, then the store file.
    for (const participant of prepared.participants) {
      if (typeof participant.validate === 'function') await participant.validate();
    }
    const wrote = [];
    for (const participant of prepared.participants) {
      try {
        await participant.write();
        wrote.push(participant);
      } catch (error) {
        recordWriteError(error, context);
        const rollbackFailure = await rollbackAll(wrote, context);
        throw rollbackFailure ?? new StoreWriteFailed({ cause: error });
      }
    }

    const startedAt = performance.now();
    try {
      await store.write(prepared.document);
    } catch (error) {
      recordWriteError(error, context);
      const rollbackFailure = await rollbackAll(wrote, context);
      throw rollbackFailure ?? new StoreWriteFailed({ cause: error });
    }
    stats.lastWriteDurationMs = Math.round(performance.now() - startedAt);
    stats.lastWriteError = null;
    stats.lastCommitAtIso = nowIso;

    // Durable: swap the snapshot and append the commit to the change log
    // (onDurableCommit) while the writer is held. Publishing waits for the
    // writer's release (transact).
    snapshot = deepFreeze(prepared.document);
    indexes = new Map();
    const changes = [...prepared.changes, ...emittedChanges(prepared.emitted, prepared.changes)];
    const payload = {
      storeEpoch: snapshot.meta?.storeEpoch ?? null,
      storeRev: snapshot.storeRev,
      atIso: nowIso,
      source,
      jobName: actor?.system ? (actor.jobName ?? null) : null,
      requestId,
      changes,
    };
    callListeners(durableListeners, payload);
    return {
      value,
      commit: {
        storeRev: snapshot.storeRev,
        changes: changes.map(({ collection, id, version, op }) => ({ collection, id, version, op })),
        auditEventIds: [...prepared.auditEventIds],
      },
      [PUBLISH]: payload,
    };
  }

  /**
   * Runs `work(tx)` as one transaction through the writer queue.
   * @param {(tx: object) => unknown} work
   * @param {{ actor?: object, source: 'user' | 'job' | 'seed' | 'system', requestId?: string | null, idempotency?: object, requireAudit?: boolean, clock?: object }} [options]
   * @returns {Promise<{ value: unknown, commit: { storeRev: number, changes: object[], auditEventIds: string[] } | null }>}
   */
  // @spec DATA-REPO-005, DATA-WRITE-003, DATA-WRITE-017, DATA-WRITE-022
  function transact(work, options = {}) {
    const source = options.source ?? (options.actor?.system ? 'system' : 'user');
    if (!SOURCES.has(source)) {
      return Promise.reject(new TypeError(`A transaction source is user, job, seed or system, not ${JSON.stringify(source)}.`));
    }
    if (typeof work !== 'function') return Promise.reject(new TypeError('transact needs a work function.'));
    // Commit step 7: publish once the writer is released, before the next
    // transaction starts (a writer without afterRelease publishes on resolve).
    let published = false;
    const publishOnce = (result) => {
      if (published) return;
      published = true;
      if (result?.[PUBLISH]) publish(result[PUBLISH]);
    };
    return queue.enqueue(() => runTransaction(work, options, source), { afterRelease: publishOnce }).then((result) => {
      publishOnce(result);
      return { value: result.value, commit: result.commit };
    });
  }

  return {
    get,
    list,
    storeRev: () => snapshot?.storeRev ?? 0,
    storeEpoch: () => snapshot?.meta?.storeEpoch ?? null,
    storeOrigin: () => snapshot?.meta?.origin ?? null,
    transact,
    /**
     * Calls `listener(commit)` after each durable commit, once the snapshot is
     * swapped and the writer released (commit step 7); returns a function
     * that ends the subscription.
     */
    onCommit(listener) {
      commitListeners.add(listener);
      return () => commitListeners.delete(listener);
    },
    /**
     * Calls `listener(commit)` after each durable commit, once the snapshot is
     * swapped and while the writer is still held (the change log append of
     * commit step 7). A listener here must not publish or deliver anything.
     */
    onDurableCommit(listener) {
      durableListeners.add(listener);
      return () => durableListeners.delete(listener);
    },
    /** Calls `listener(violation)` for each INTEGRITY_VIOLATION a transaction met (System Health). */
    onIntegrityViolation(listener) {
      violationListeners.add(listener);
      return () => violationListeners.delete(listener);
    },
    /** Calls `listener(lastWriteError)` for each failed store or participant write (System Health). */
    onWriteError(listener) {
      writeErrorListeners.add(listener);
      return () => writeErrorListeners.delete(listener);
    },
    /** Store facts for the Administrator health panel. */
    storeStats() {
      return {
        schemaVersion: snapshot?.schemaVersion ?? null,
        storeEpoch: snapshot?.meta?.storeEpoch ?? null,
        storeRev: snapshot?.storeRev ?? 0,
        origin: snapshot?.meta?.origin ?? null,
        lastCommitAtIso: stats.lastCommitAtIso,
        lastWriteDurationMs: stats.lastWriteDurationMs,
        lastWriteError: stats.lastWriteError,
        migrations: Array.isArray(snapshot?.migrations) ? snapshot.migrations : [],
      };
    },
  };
}
