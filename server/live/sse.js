// Live hub: GET /api/events (Server-Sent Events) and GET /api/changes
// (fallback poll), per-subscriber change filtering through IAM canSee, replay
// from Last-Event-ID, resync, heartbeat, system and session events
// (data-platform design: Shared conventions, Live update events; Live
// Updates; Module Map: server/live/sse.js).
//
// How commits reach the hub. The hub delivers every commit appended to the
// change log, in storeRev order, exactly once per subscriber:
//   - the server appends each commit to the change log while the writer is
//     held, and calls deliver() once the writer is released (repo.onCommit),
//     so change events are published only after the release (commit step 7);
//     appending to the change log alone sends nothing;
//   - it also accepts commit events on the bus ({ kind: "commit", storeRev,
//     atIso, changes } or the repository's onCommit payload as is), appends
//     any commit the change log does not hold yet and delivers.
// Every log line written while filtering for a request (GET /api/changes, or
// a subscriber's GET /api/events stream) carries that request's ID.
// System state changes arrive through publishSystem(state), a bus event
// { kind: "system", state }, or a status reader given to watchStatus(read),
// which the hub checks after each commit and at each heartbeat tick. Session
// events arrive through publishSession(userId, reason) or a bus event
// { kind: "session", userId, reason } (raised by IAM).
// @spec DATA-LIVE-001, DATA-LIVE-002, DATA-LIVE-003, DATA-LIVE-004, DATA-LIVE-005, DATA-LIVE-006, DATA-LIVE-007, DATA-LIVE-008, DATA-LIVE-009, DATA-LIVE-010, DATA-LIVE-011, DATA-LIVE-012, DATA-LIVE-013, DATA-LIVE-016, DATA-LIVE-017, DATA-LIVE-018, DATA-LIVE-019, DATA-LIVE-020, DATA-LIVE-034, DATA-LIVE-038, DATA-LIVE-039

import { readFileSync } from 'node:fs';

import { AppError } from '../http/errors.js';
import { UNPUBLISHED_COLLECTIONS } from './change-log.js';

const DESIGN_HEARTBEAT_MS = 25000;
const CLOSE_WAIT_MS = 1000;
const UNPUBLISHED = new Set(UNPUBLISHED_COLLECTIONS);
const SYSTEM_STATES = new Set(['ok', 'degraded', 'shutting_down']);
const SESSION_REASONS = new Set(['role_changed', 'programs_changed', 'deactivated', 'signed_out']);
const LAST_EVENT_ID_RE = /^(.+):(\d+)$/;
const INTEGER_RE = /^-?\d+$/;

function packageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

function frame(event, data, id) {
  const idLine = id ? `id: ${id}\n` : '';
  return `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function stateKeyOf(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.status === 'string') return value.status;
  return null;
}

function fail(next, error) {
  if (typeof next === 'function') return next(error);
  throw error;
}

/**
 * Creates the live hub.
 * @param {{
 *   changeLog: ReturnType<typeof import('./change-log.js').createChangeLog>,
 *   bus: ReturnType<typeof import('./event-bus.js').createEventBus>,
 *   canSee: (actor: object, collection: string, record: object) => boolean,
 *   clock: { nowIso: () => string },
 *   timings?: { heartbeatMs?: number },
 *   appVersion?: string,
 *   logger?: { warn: Function },
 * }} options
 *   timings are taken as given: the caller applies the NODE_ENV=test gate.
 */
export function createLiveHub({ changeLog, bus, canSee, clock, timings, appVersion, logger } = {}) {
  if (!changeLog) throw new TypeError('createLiveHub needs the change log.');
  if (typeof canSee !== 'function') throw new TypeError('createLiveHub needs IAM canSee.');
  if (!clock || typeof clock.nowIso !== 'function') throw new TypeError('createLiveHub needs a clock with nowIso().');

  const heartbeatMs = Number.isInteger(timings?.heartbeatMs) && timings.heartbeatMs > 0 ? timings.heartbeatMs : DESIGN_HEARTBEAT_MS;
  const version = typeof appVersion === 'string' && appVersion.length > 0 ? appVersion : packageVersion();
  const subscribers = new Set();
  const derivedSources = new Set();
  let timer = null;
  let closing = false;
  let deliveredRev = changeLog.storeRev();
  let lastState = 'ok';
  let readStatus = null;

  const storeEpoch = () => changeLog.storeEpoch();

  // --- per-subscriber filtering ------------------------------------------------

  // @spec DATA-API-025
  function sees(actor, collection, record, requestId) {
    if (record == null) return false;
    try {
      return canSee(actor, collection, record) === true;
    } catch (error) {
      logger?.warn?.('IAM canSee failed while filtering a live change; the change was withheld.', {
        requestId: requestId ?? null,
        details: { collection, error: String(error?.message ?? error) },
      });
      return false;
    }
  }

  /**
   * The refs of one change log entry the actor may receive: created or
   * updated (with version) when visible after the commit, revoked (no
   * version) when visible only before it, nothing otherwise. No record
   * content leaves the server: a ref holds only collection, id, version and op.
   * @spec IAM-MRN-009, IAM-VIS-037
   */
  // @spec EVAL-VIS-021
  function refsFor(entry, actor, requestId) {
    const refs = [];
    for (const change of entry.changes ?? []) {
      const { collection, id } = change;
      if (UNPUBLISHED.has(collection)) continue;
      const before = 'before' in change ? change.before : change.visibleBefore ? { id, ...change.visibleBefore } : null;
      const after = 'after' in change ? change.after : { id, version: change.version, programCode: change.programCode ?? null, recipientUserId: change.recipientUserId ?? null };
      if (sees(actor, collection, after, requestId)) {
        const op = change.op === 'created' || change.op === 'updated' ? change.op : before || change.visibleBefore ? 'updated' : 'created';
        refs.push({ collection, id, version: change.version, op });
      } else if (sees(actor, collection, before, requestId)) {
        refs.push({ collection, id, op: 'revoked' });
      }
    }
    for (const source of derivedSources) {
      try {
        refs.push(...source(actor, entry));
      } catch (error) {
        logger?.warn?.('Derived live refs failed while filtering a live change; they were withheld.', {
          requestId: requestId ?? null,
          details: { error: String(error?.message ?? error) },
        });
      }
    }
    return refs;
  }

  /**
   * Adds a source of refs a commit implies beyond the records it touched:
   * `source(actor, entry)` returns refs for one subscriber and one change log
   * entry (IAM's derived Care Navigator refs, IAM-VIS-035, IAM-VIS-043).
   * @returns {() => void} removes the source
   */
  function addDerivedRefs(source) {
    if (typeof source !== 'function') throw new TypeError('addDerivedRefs needs a function (actor, entry) => refs.');
    derivedSources.add(source);
    return () => derivedSources.delete(source);
  }

  function changeEvent(entry, refs) {
    return frame('change', { storeEpoch: storeEpoch(), storeRev: entry.storeRev, changes: refs }, `${storeEpoch()}:${entry.storeRev}`);
  }

  // --- writing -------------------------------------------------------------------

  function write(sub, text) {
    if (sub.res.writableEnded || sub.res.destroyed) return;
    try {
      sub.res.write(text);
    } catch {
      drop(sub);
    }
  }

  function sendEntry(sub, entry) {
    if (entry.storeRev <= sub.lastRev) return;
    sub.lastRev = entry.storeRev;
    const refs = refsFor(entry, sub.actor, sub.requestId);
    if (refs.length > 0) write(sub, changeEvent(entry, refs));
  }

  function systemPayload(state) {
    return { state, appVersion: version, storeEpoch: storeEpoch() };
  }

  // --- commits -------------------------------------------------------------------

  /** Sends every commit appended since the last delivery to every subscriber. */
  function flush() {
    const current = changeLog.storeRev();
    if (current <= deliveredRev) return;
    const result = changeLog.since(storeEpoch(), deliveredRev);
    deliveredRev = current;
    if (result.resync) return;
    for (const entry of result.entries) {
      for (const sub of [...subscribers]) sendEntry(sub, entry);
    }
    checkStatus();
  }

  function acceptCommit(event) {
    if (Number.isInteger(event.storeRev) && Array.isArray(event.changes) && event.storeRev > changeLog.storeRev()) {
      changeLog.append({ storeRev: event.storeRev, atIso: event.atIso ?? clock.nowIso(), changes: event.changes });
    }
    flush();
  }

  // --- system and session events ---------------------------------------------------

  /**
   * Sends `system` with the new state to every subscriber when the reported
   * state changes. `unavailable` is never sent (DATA-LIVE-009).
   * @param {'ok' | 'degraded' | 'shutting_down'} state
   */
  function publishSystem(state) {
    if (!SYSTEM_STATES.has(state) || state === lastState) return;
    lastState = state;
    const text = frame('system', systemPayload(state));
    for (const sub of [...subscribers]) write(sub, text);
  }

  function checkStatus() {
    if (!readStatus || closing) return;
    let state;
    try {
      state = stateKeyOf(readStatus());
    } catch {
      return;
    }
    if (state === 'ok' || state === 'degraded') publishSystem(state);
  }

  /**
   * Follows the server's health state: `read()` returns the state key (or an
   * object holding it in `status`). The state read now is the baseline.
   */
  function watchStatus(read) {
    readStatus = typeof read === 'function' ? read : null;
    if (!readStatus) return;
    try {
      const state = stateKeyOf(readStatus());
      if (state === 'ok' || state === 'degraded') lastState = state;
    } catch {
      // A status reader that fails now is checked again at the next tick.
    }
  }

  /** Sends `session` { reason } to every stream of one user (raised by IAM). */
  function publishSession(userId, reason) {
    if (!SESSION_REASONS.has(reason)) return;
    const text = frame('session', { reason });
    for (const sub of [...subscribers]) if (sub.actor?.userId === userId) write(sub, text);
  }

  // --- session delivery (IAM) --------------------------------------------------------

  /**
   * Sends one event to every open stream of one user, in every session, and
   * to no other stream. Each stream keeps the userId and sessionId of the
   * session Actor that opened it. Writes nothing to the store; a user with no
   * open stream is a no-op.
   * @param {string} userId
   * @param {{ event: string, data: unknown }} event the SSE event name and its JSON payload
   * @returns {number} the number of streams written to
   */
  // @spec DATA-LIVE-040, DATA-LIVE-008
  function sendToUser(userId, event) {
    if (typeof userId !== 'string' || userId.length === 0) return 0;
    if (!event || typeof event.event !== 'string' || event.event.length === 0) {
      throw new TypeError('sendToUser needs an event { event, data } with the SSE event name.');
    }
    const text = frame(event.event, event.data ?? null);
    let sent = 0;
    for (const sub of [...subscribers]) {
      if (sub.actor?.userId !== userId) continue;
      write(sub, text);
      sent += 1;
    }
    return sent;
  }

  /**
   * Sends one event to every open stream of one session and to no other
   * stream (not the same user's other sessions). Writes nothing to the store;
   * a session with no open stream is a no-op (G231).
   * @param {string} sessionId the session Actor's sessionId (the sid hash)
   * @param {{ event: string, data: unknown }} event the SSE event name and its JSON payload
   * @returns {number} the number of streams written to
   */
  // @spec IAM-STREAM-009, IAM-STREAM-004, DATA-LIVE-044
  function sendToSession(sessionId, event) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return 0;
    if (!event || typeof event.event !== 'string' || event.event.length === 0) {
      throw new TypeError('sendToSession needs an event { event, data } with the SSE event name.');
    }
    const text = frame(event.event, event.data ?? null);
    let sent = 0;
    for (const sub of [...subscribers]) {
      if (sub.actor?.sessionId !== sessionId) continue;
      write(sub, text);
      sent += 1;
    }
    return sent;
  }

  /**
   * Closes every open stream of one user ({ userId }) or of one session
   * ({ sessionId }), leaving every other stream open. Writes nothing to the
   * store; a user or session with no open stream is a no-op. Resolves once
   * the closed streams have ended (or after a short wait).
   * @param {{ userId?: string, sessionId?: string }} target
   * @returns {Promise<number>} the number of streams closed
   */
  // @spec DATA-LIVE-041
  function closeStreams(target = {}) {
    const userId = typeof target?.userId === 'string' && target.userId.length > 0 ? target.userId : null;
    const sessionId = typeof target?.sessionId === 'string' && target.sessionId.length > 0 ? target.sessionId : null;
    if (!userId && !sessionId) return Promise.resolve(0);
    const matches = [...subscribers].filter((sub) =>
      userId ? sub.actor?.userId === userId : sub.actor?.sessionId === sessionId,
    );
    for (const sub of matches) drop(sub);
    const done = matches.map(
      (sub) =>
        new Promise((resolve) => {
          if (sub.res.writableEnded || sub.res.destroyed) return resolve();
          const wait = setTimeout(resolve, CLOSE_WAIT_MS);
          wait.unref?.();
          const finish = () => {
            clearTimeout(wait);
            resolve();
          };
          sub.res.once('finish', finish);
          sub.res.once('close', finish);
          try {
            sub.res.end();
          } catch {
            finish();
          }
          return undefined;
        }),
    );
    return Promise.all(done).then(() => matches.length);
  }

  const unsubscribeBus = bus?.subscribe?.((event) => {
    if (!event || typeof event !== 'object') return;
    const kind = event.kind ?? (Array.isArray(event.changes) && Number.isInteger(event.storeRev) ? 'commit' : null);
    if (kind === 'commit') acceptCommit(event);
    else if (kind === 'system') publishSystem(event.state);
    else if (kind === 'session') publishSession(event.userId, event.reason);
  });
  const unsubscribeLog = null;

  // --- heartbeat -------------------------------------------------------------------

  function tick() {
    checkStatus();
    const text = frame('heartbeat', { storeEpoch: storeEpoch(), storeRev: changeLog.storeRev(), atIso: clock.nowIso() });
    for (const sub of [...subscribers]) write(sub, text);
  }

  function startTimer() {
    if (timer || closing) return;
    timer = setInterval(tick, heartbeatMs);
    timer.unref?.();
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function drop(sub) {
    if (!subscribers.delete(sub)) return;
    if (subscribers.size === 0) stopTimer();
  }

  // --- handlers --------------------------------------------------------------------

  /**
   * GET /api/events, after the session middleware (req.actor). The response
   * sets no Connection header: Node answers the request's own Connection, so
   * a pooling proxy never reuses a connection the server will close.
   */
  // @spec DATA-LIVE-042
  function eventsHandler(req, res, next) {
    const actor = req.actor;
    if (!actor) {
      return fail(next, new AppError({ code: 'UNAUTHENTICATED', status: 401, message: 'Sign in to continue.', details: { reason: 'missing' } }));
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    // An opening comment: a proxy that holds the headers until the first body byte (Vite's
    // development proxy) passes them on now instead of at the first heartbeat. EventSource ignores it.
    // @spec DATA-LIVE-002
    res.write(': open\n\n');
    req.socket?.setTimeout?.(0);
    req.socket?.setNoDelay?.(true);

    const sub = { actor, res, lastRev: deliveredRev, requestId: req.requestId ?? null };
    if (closing) {
      write(sub, frame('system', systemPayload('shutting_down')));
      res.end();
      return undefined;
    }

    // A new leader tab names the last event in the lastEventId query parameter, since EventSource cannot set
    // headers; the browser's own Last-Event-ID header on a reconnect is newer and wins.
    // @spec DATA-LIVE-032
    const queryLastEventId = typeof req.query?.lastEventId === 'string' ? req.query.lastEventId : undefined;
    const lastEventId = req.get?.('Last-Event-ID') ?? req.headers?.['last-event-id'] ?? queryLastEventId;
    if (typeof lastEventId === 'string' && lastEventId.length > 0) {
      const match = LAST_EVENT_ID_RE.exec(lastEventId);
      const result = match ? changeLog.since(match[1], Number(match[2])) : { resync: true, reason: 'epoch_changed' };
      if (result.resync) {
        write(sub, frame('resync', { storeEpoch: storeEpoch(), storeRev: changeLog.storeRev(), reason: result.reason }));
        sub.lastRev = changeLog.storeRev();
      } else {
        sub.lastRev = Number(match[2]);
        for (const entry of result.entries) sendEntry(sub, entry);
        sub.lastRev = Math.max(sub.lastRev, deliveredRev);
      }
    }

    subscribers.add(sub);
    startTimer();
    // The response's close marks the end of the stream: the request's own
    // close fires as soon as its (empty) body has been read.
    res.on('close', () => drop(sub));
    return undefined;
  }

  /** GET /api/changes?epoch=&sinceRev=, after the session middleware (req.actor). */
  function changesHandler(req, res, next) {
    const actor = req.actor;
    if (!actor) {
      return fail(next, new AppError({ code: 'UNAUTHENTICATED', status: 401, message: 'Sign in to continue.', details: { reason: 'missing' } }));
    }
    const query = req.query ?? {};
    const fields = {};
    const epoch = query.epoch;
    if (typeof epoch !== 'string' || epoch.length === 0) fields['query.epoch'] = 'Send the store epoch this client holds.';
    const sinceRaw = query.sinceRev;
    const sinceRev = typeof sinceRaw === 'string' && INTEGER_RE.test(sinceRaw) ? Number(sinceRaw) : NaN;
    if (!Number.isSafeInteger(sinceRev)) fields['query.sinceRev'] = 'Send the last storeRev this client holds as a whole number.';
    if (Object.keys(fields).length > 0) {
      return fail(next, new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Check the change request and try again.', fields }));
    }

    const result = changeLog.since(epoch, sinceRev);
    if (result.resync) {
      res.status(200).json({ data: { resync: true, reason: result.reason } });
      return undefined;
    }
    const changes = result.entries.flatMap((entry) => refsFor(entry, actor, req.requestId ?? null));
    res.status(200).json({ data: { storeEpoch: storeEpoch(), storeRev: changeLog.storeRev(), changes } });
    return undefined;
  }

  // --- shutdown --------------------------------------------------------------------

  /**
   * Sends `system` with `state` (default `shutting_down`) to every stream,
   * ends every stream and stops the heartbeat. Resolves once the streams
   * have ended (or after a short wait).
   * @param {'shutting_down' | 'ok' | 'degraded'} [state]
   */
  function closeAll(state = 'shutting_down') {
    closing = true;
    stopTimer();
    const ending = [...subscribers];
    subscribers.clear();
    if (SYSTEM_STATES.has(state)) lastState = state;
    const text = SYSTEM_STATES.has(state) ? frame('system', systemPayload(state)) : null;
    const done = ending.map(
      (sub) =>
        new Promise((resolve) => {
          if (sub.res.writableEnded || sub.res.destroyed) return resolve();
          const finish = () => resolve();
          const wait = setTimeout(finish, CLOSE_WAIT_MS);
          wait.unref?.();
          sub.res.once('finish', () => {
            clearTimeout(wait);
            finish();
          });
          sub.res.once('close', () => {
            clearTimeout(wait);
            finish();
          });
          if (text) write(sub, text);
          sub.res.end();
          return undefined;
        }),
    );
    unsubscribeBus?.();
    unsubscribeLog?.();
    return Promise.all(done).then(() => undefined);
  }

  return {
    eventsHandler,
    changesHandler,
    /** Sends every commit appended to the change log since the last delivery (called after the writer's release). */
    deliver: () => flush(),
    connectionCount: () => subscribers.size,
    /** Sends a heartbeat on every open stream now (after the demo clock moves). */
    heartbeat: () => tick(),
    closeAll,
    publishSystem,
    publishSession,
    sendToUser,
    sendToSession,
    closeStreams,
    addDerivedRefs,
    watchStatus,
    /** The change log this hub reads. */
    changeLog,
    changeLogSize: () => changeLog.size(),
    oldestBufferedRev: () => changeLog.oldestRev(),
    /** The `live` section of Administrator health. */
    liveSection: () => ({ sseConnections: subscribers.size, changeLogSize: changeLog.size(), oldestBufferedRev: changeLog.oldestRev() }),
  };
}
