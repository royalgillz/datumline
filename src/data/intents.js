// The client intents module (data-platform design, Endpoint style, Status
// data and Sign-out; decisions G38, G60, G61 and G67): one Idempotency-Key
// (UUID v4) per user intent, reused unchanged when the user retries that
// intent, never resent automatically, marked failed and not retryable on a
// store epoch change, and published as DATA's saveStatus.
//
//   createIntents({ api, cache, onChange, nowMs }) -> { submit, retry, discard, markShown,
//     registerHandlers, get, pendingForSignOut, whenSettled, failAllForEpochChange, clear }
//     api: the boot (its post refuses with NOT_READY outside Ready)
//     cache: { upsert(collection, record, shape, options) } (the boot's current cache)
//     onChange(saveStatus): called with a new frozen saveStatus on each change
//   submit({ action, path, body, entityRef }) -> { key, promise }
//   retry(key) -> { key, promise }; discard(key); markShown(key)
//   registerHandlers(key, { retry(key, promise), discard(key), review?(key) }) -> unregister
//   review(key) -> true when a mounted owning surface opened its conflict view
//   get(key) -> { key, action, state: 'saving' | 'saved' | 'failed' | 'conflict', failure } | undefined
//   pendingForSignOut() -> [{ key, action, failure }] (the failed intents)
//   whenSettled() -> a promise resolved once no intent is in flight
//   checkRequest(action, body, collection = 'evaluations') -> { ok, value, fields } (exported)
//
// saveStatus = { state, lastSavedAtIso, intents: { [key]: { action, entityRef,
// state, code, httpStatus, message, requestId, atIso, retryable } } }. Only an
// intent sent with an entityRef (a record write) has an entry: the notification
// read marks carry none and stay out of the save indicator (NOTIF settles their
// failures silently).

import { evaluationRequestSchemas } from '../domain/schemas/evaluation.js';
import { markAllReadRequest, markReadSchema } from '../domain/schemas/notification.js';
import { validate } from '../domain/schemas/validate.js';
import { ApiError } from './api.js';

const EVALUATION_ACTIONS = ['create', 'update', 'submit', 'submitPreview', 'deleteDraft', 'restoreDraft'];
// Client schemas by collection, then action: an action name such as `create` or `update` means
// a different body in each collection (a report definition's `update` is not an evaluation's).
const SCHEMAS = Object.freeze({
  notifications: Object.freeze({ markRead: markReadSchema, markAllRead: markAllReadRequest }),
  evaluations: Object.freeze(Object.fromEntries(EVALUATION_ACTIONS.map((action) => [action, evaluationRequestSchemas[action]]))),
});
const EPOCH_CHANGED_MESSAGE = 'The data store was restored. Review this change and send it again.';
// Shared conventions, by code only: the three 503 codes, REQUEST_IN_PROGRESS, and no response (network error or
// timeout). Any other code is final whatever its status (data-platform design, Decisions "Retryability by code").
// @spec DATA-ERR-029, DATA-ERR-030
const RETRYABLE_CODES = new Set(['STORE_UNAVAILABLE', 'STORE_BUSY', 'STORE_WRITE_FAILED', 'REQUEST_IN_PROGRESS', 'NETWORK_ERROR', 'REQUEST_TIMEOUT']);
// The aggregate state is the most severe entry.
const SEVERITY = Object.freeze({ saved: 1, saving: 2, conflict: 3, failed: 4 });
const EMPTY = Object.freeze({});

function failureOf(error, retryable = RETRYABLE_CODES.has(error.code)) {
  return Object.freeze({
    code: error.code,
    status: error.status ?? 0,
    message: error.message,
    requestId: error.requestId ?? null,
    fields: error.fields ?? {},
    atIso: new Date().toISOString(),
    retryable,
  });
}

/** The collection an action path names: `/api/<collection>/...`. */
function collectionOf(path) {
  return String(path).split(/[?#]/)[0].split('/')[2];
}

const isRecord = (value) => Boolean(value) && typeof value.id === 'string' && value.version !== undefined;

/**
 * Check a request body with the shared schema of the action in its collection
 * (the second segment of the intent's path) before it is sent; an action with
 * no client schema in that collection passes as it is.
 * @spec DATA-DOMAIN-015
 */
export function checkRequest(action, body, collection = 'evaluations') {
  const schema = Object.hasOwn(SCHEMAS, collection) && Object.hasOwn(SCHEMAS[collection], action) ? SCHEMAS[collection][action] : undefined;
  return schema ? validate(schema, body) : { ok: true, value: body, fields: {} };
}

/**
 * @param {{ api: { post(path: string, body: unknown, options: { idempotencyKey: string }): Promise<unknown> },
 *   cache?: { upsert: Function }, onChange?: (saveStatus: object) => void }} options
 */
// @spec DATA-API-012, DATA-API-013, DATA-LOAD-022, DATA-LOAD-027, DATA-LOAD-031, DATA-LIVE-022, DATA-DOMAIN-015
// @spec DATA-STATUS-003, DATA-STATUS-005, DATA-STATUS-006, DATA-STATUS-007, DATA-STATUS-008, DATA-STATUS-009, DATA-STATUS-010
// @spec DATA-STATUS-011, DATA-STATUS-012, DATA-STATUS-013, DATA-STATUS-014, DATA-STATUS-016, DATA-STATUS-030, DATA-ERR-029, DATA-ERR-030, UI-NAV-SAVE-016
export function createIntents({ api, cache = null, onChange = () => {}, nowMs = () => Date.now() }) {
  const intents = new Map(); // key -> { key, action, path, body, entityRef, state, failure, atIso }
  const inflight = new Map(); // key -> settled-never-rejects promise of the request out
  const handlers = new Map(); // key -> { retry, discard } of the owning surface (G60)
  let lastSavedAtIso = null;
  let saveStatus = Object.freeze({ state: 'idle', lastSavedAtIso, intents: EMPTY });

  function publish() {
    const entries = {};
    let state = 'idle';
    for (const intent of intents.values()) {
      if (intent.entityRef === undefined) continue;
      const { failure } = intent;
      entries[intent.key] = Object.freeze({
        action: intent.action,
        entityRef: intent.entityRef,
        state: intent.state,
        code: failure?.code ?? null,
        httpStatus: failure ? failure.status : null,
        message: failure?.message ?? null,
        requestId: failure?.requestId ?? null,
        atIso: failure?.atIso ?? intent.atIso,
        retryable: failure?.retryable ?? false,
      });
      if (state === 'idle' || SEVERITY[intent.state] > SEVERITY[state]) state = intent.state;
    }
    saveStatus = Object.freeze({ state, lastSavedAtIso, intents: Object.freeze(entries) });
    onChange(saveStatus);
  }

  function put(key, patch) {
    const held = intents.get(key);
    if (held) intents.set(key, Object.freeze({ ...held, ...patch }));
    publish();
  }

  function remove(key) {
    if (!intents.delete(key)) return;
    handlers.delete(key);
    publish();
  }

  const epochFailed = (key) => intents.get(key)?.failure?.code === 'EPOCH_CHANGED';

  function send(key) {
    const intent = intents.get(key);
    put(key, { state: 'saving', failure: null, atIso: new Date().toISOString() });
    const promise = api.post(intent.path, intent.body, { idempotencyKey: key }).then(
      (body) => {
        // An epoch change while the request was out keeps its own final failure.
        if (!epochFailed(key)) {
          // The intent's own answer: held by a dirty form, it is withheld without a changed mark.
          // @spec DATA-LIVE-025, DATA-LOAD-030
          if (isRecord(body?.data)) cache?.upsert(collectionOf(intent.path), body.data, 'full', { own: true, storeEpoch: body.meta?.storeEpoch });
          // A per-item bulk answer (sent without entityRef, G103): each applied record is an own write too.
          // @spec DATA-STATUS-029, DATA-LIVE-025, DATA-CONC-010, DATA-CONC-011
          if (Array.isArray(body?.data?.results)) {
            for (const result of body.data.results) {
              if (result?.outcome === 'applied' && isRecord(result.record)) {
                cache?.upsert(collectionOf(intent.path), result.record, 'full', { own: true, storeEpoch: body.meta?.storeEpoch });
              }
            }
          }
          // The server's clock, as every other stored instant the UI compares with server-adjusted now.
          // @spec DATA-STATUS-028
          // The boot sampled serverOffsetMs from a non-replayed answer's record just before this.
          if (intent.entityRef !== undefined) lastSavedAtIso = new Date(nowMs()).toISOString();
          put(key, { state: 'saved', failure: null });
        }
        return body;
      },
      (error) => {
        if (!epochFailed(key)) {
          if (error.code === 'STALE_VERSION') {
            if (isRecord(error.details?.latest)) cache?.upsert(collectionOf(intent.path), error.details.latest, 'full');
            put(key, { state: 'conflict', failure: failureOf(error, false) });
          } else {
            put(key, { state: 'failed', failure: failureOf(error) });
          }
        }
        throw error;
      },
    );
    const settled = promise.then(
      () => {},
      () => {},
    );
    inflight.set(key, settled);
    settled.then(() => inflight.get(key) === settled && inflight.delete(key));
    return { key, promise };
  }

  return {
    submit({ action, path, body, entityRef }) {
      const key = crypto.randomUUID();
      const checked = checkRequest(action, body, collectionOf(path));
      if (!checked.ok) {
        const error = new ApiError({ code: 'VALIDATION_FAILED', status: 0, message: 'Check the highlighted fields.', fields: checked.fields });
        return { key, promise: Promise.reject(error) };
      }
      intents.set(key, Object.freeze({ key, action, path, body, entityRef, state: 'saving', failure: null, atIso: null }));
      return send(key);
    },

    /**
     * Send a failed intent again with its own key and body, when the user asks,
     * then run the owning surface's retry handler with the key and the retried
     * request's promise. `failure.retryable` tells
     * the UI whether to offer Retry; the module itself refuses, unsent, only an
     * intent failed by a store epoch change.
     */
    retry(key) {
      const intent = intents.get(key);
      if (!intent || intent.state !== 'failed' || intent.failure?.code === 'EPOCH_CHANGED') {
        const message = intent?.failure?.message ?? 'This change cannot be sent again. Make it again to send it.';
        return { key, promise: Promise.reject(new ApiError({ code: 'NOT_RETRYABLE', message })) };
      }
      const sent = send(key);
      // The owner learns this retry's outcome from its promise (G60): a queue follows a popover Retry too.
      handlers.get(key)?.retry?.(key, sent.promise); // @spec DATA-STATUS-027
      return sent;
    },

    /** Remove a failed or conflict intent, sending nothing, then run the owning surface's discard handler. */
    discard(key) {
      const intent = intents.get(key);
      if (!intent || (intent.state !== 'failed' && intent.state !== 'conflict')) return;
      const owner = handlers.get(key);
      remove(key);
      owner?.discard?.(key);
    },

    /** UI has shown a saved intent: remove it. Any other state stays. */
    markShown(key) {
      if (intents.get(key)?.state === 'saved') remove(key);
    },

    /**
     * Ask the owning surface to open the conflict view of a conflicted intent (a Save status entry);
     * false when no mounted surface owns it, so the record route alone shows its changed notice.
     * @spec UI-NAV-SAVE-008
     */
    review(key) {
      const owner = handlers.get(key);
      if (intents.get(key)?.state !== 'conflict' || !owner?.review) return false;
      owner.review(key);
      return true;
    },

    /** The owning surface's retry and discard handlers for one key; returns unregister. */
    registerHandlers(key, owner) {
      handlers.set(key, owner);
      return () => {
        if (handlers.get(key) === owner) handlers.delete(key);
      };
    },

    get(key) {
      const intent = intents.get(key);
      if (!intent) return undefined;
      return { key: intent.key, action: intent.action, state: intent.state, failure: intent.failure };
    },

    /** The failed intents sign-out lists for confirmation (DATA-LOAD-019). */
    pendingForSignOut() {
      return [...intents.values()]
        .filter((intent) => intent.state === 'failed')
        .map((intent) => ({ key: intent.key, action: intent.action, failure: intent.failure }));
    },

    /** Resolves once no intent is in flight, including any sent while waiting. */
    async whenSettled() {
      while (inflight.size > 0) await Promise.all([...inflight.values()]);
    },

    /** The store epoch changed: every intent not saved is failed for good and needs a new intent. */
    failAllForEpochChange() {
      for (const intent of intents.values()) {
        if (intent.state !== 'saved') {
          intents.set(intent.key, Object.freeze({
            ...intent,
            state: 'failed',
            failure: failureOf(new ApiError({ code: 'EPOCH_CHANGED', message: EPOCH_CHANGED_MESSAGE }), false),
          }));
        }
      }
      publish();
    },

    /** Discard every intent (sign-out, deactivation, another user). */
    clear() {
      intents.clear();
      handlers.clear();
      lastSavedAtIso = null;
      publish();
    },
  };
}
