// IAM's session middleware and the live-update stream expiry timers
// (identity-access design: Request Pipeline and Session Checks, Expected-user
// header, Sessions, Sessions and the live-update stream, Inactivity Timeout;
// Code modules `server/iam/session-middleware.js`; data-platform design:
// Module contracts "Session middleware", Session events and stream closing).
//
// Step 5 of DATA's check order, for every route not registered public (the
// platform mounts public routes before this middleware). It refuses, in this
// order, returning the first failure:
//   1. no live session record for the cookie        401 UNAUTHENTICATED missing
//   2. the absolute deadline passed                  401 UNAUTHENTICATED expired (destroyed, user.session_expired absolute)
//   3. the idle deadline passed (when enabled)       401 UNAUTHENTICATED idle_expired (destroyed, user.session_expired idle)
//   4. user record or credentials entry gone, or the
//      session's epoch is not the current sessionEpoch 401 UNAUTHENTICATED missing (destroyed)
//   5. the user is not active                        401 UNAUTHENTICATED deactivated (destroyed)
//   6. the expected user: the X-Groundline-Expected-User header (the
//      `expectedUserId` query parameter on GET /api/events; not required on
//      GET /api/auth/me): absent 422 VALIDATION_FAILED, different
//      409 SESSION_USER_CHANGED with details.sessionUser { id, name, role }
// and then sets `req.actor` through buildActor, rebuilt from the committed
// user record on every request. An interactive request (not marked
// `X-Groundline-Background: 1`, not the event stream; POST /api/auth/activity
// always) moves the session's lastActivityAtIso.
//
// The session cookie is express-session's signed form `s:<sid>.<signature>`
// (base64 HMAC-SHA256 of the sid, padding removed), signed with the first
// GL_SESSION_SECRET value and verified against every listed value. Sessions
// are stored only by the SHA-256 of the sid (session-store.js); the Actor's
// `sessionId` is that hash, so the raw ID never leaves the cookie.
//
// Streams: when GET /api/events passes the checks, a timer is set for the
// session's absolute deadline, or the earlier of it and the idle deadline
// where the idle timeout is enabled; activity recomputes it; when it fires,
// the session's streams are closed through the live hub's
// closeStreams({ sessionId }). Session events (`role_changed`,
// `programs_changed`, `deactivated`) raised by commits to `users` are sent
// with the hub's sendToUser, and a deactivation then closes the user's
// streams with closeStreams({ userId }). IAM keeps no stream list.
//
// Exports: createSessionMiddleware({ config, store, credentialFor, repo,
// clock, live, logger, buildActor }) returning
//   middleware(req, res, next)       iam.sessionMiddleware
//   attach({ repo, clock, live, logger })  late binding of the route services;
//                                    with a repo it subscribes handleCommit to repo.onCommit
//   startSession(req, res, { userId, provider, epoch })
//                                    -> Promise<{ sessionId, record, session }>; new session ID
//                                    (any session of the request's cookie is destroyed), stored
//                                    record, Set-Cookie; `session` is the SessionInfo
//   endSession(req, res)             -> Promise<{ sessionId, userId, provider } | null>; destroys the
//                                    request's session, closes its streams, clears the cookie
//   sessionOf(req)                   the checked session record of a request (with `sessionId`), or null
//   reissueSession(req, epoch)       -> Promise<sessionId | null>; the request's session at a new epoch
//   sessionInfo(record)              SessionInfo { provider, absoluteExpiresAtIso, idleTimeoutMinutes, idleExpiresAtIso }
//   handleCommit(commit)             session events for a repository onCommit payload
//   revokeUserSessions(userId, { exceptSessionId, reason })
//                                    after a revocation commit: `session` event, stream closing, record deletion
//   close()                          stops the stream timers and the commit subscription
// @spec IAM-PIPE-001, IAM-PIPE-003, IAM-PIPE-008, IAM-PIPE-009, IAM-PIPE-010, IAM-PIPE-011, IAM-PIPE-012, IAM-PIPE-013, IAM-PIPE-014, IAM-PIPE-015, IAM-PIPE-016, IAM-PIPE-017, IAM-PIPE-019, IAM-PIPE-020, IAM-PIPE-022, IAM-PIPE-023, IAM-PIPE-024

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { AppError } from '../http/errors.js';

import { buildActor as defaultBuildActor } from './actor.js';
import { hashSessionId } from './session-store.js';

const EXPECTED_USER_HEADER = 'X-Groundline-Expected-User';
const BACKGROUND_HEADER = 'X-Groundline-Background';
const EVENTS_PATH = '/api/events';
const ME_PATH = '/api/auth/me';
const ACTIVITY_PATH = '/api/auth/activity';
const SESSION_REASONS = new Set(['role_changed', 'programs_changed', 'deactivated', 'signed_out']);
const SYSTEM_ACTOR = Object.freeze({ system: true, jobName: null });
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** setTimeout's largest delay; a later deadline is reached in steps. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const MESSAGES = Object.freeze({
  missing: 'Sign in to continue.',
  expired: 'Your session has ended. Sign in again to continue.',
  deactivated: 'Your access was turned off. Contact your Administrator.',
  reload: 'Reload the page to continue.',
});

// --- cookie signing (express-session's signed cookie format) -----------------------------

function signatureOf(sid, secret) {
  return createHmac('sha256', secret).update(sid).digest('base64').replace(/=+$/, '');
}

function sameText(a, b) {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The session ID inside a signed cookie value, or null when the value is not
 * signed with one of the secrets.
 * @param {string} raw the cookie value as sent (URL-encoded)
 * @param {string[]} secrets
 */
// @spec IAM-CONFIG-004, IAM-CONFIG-005
function unsign(raw, secrets) {
  let value;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!value.startsWith('s:')) return null;
  const body = value.slice(2);
  const dot = body.lastIndexOf('.');
  if (dot <= 0) return null;
  const sid = body.slice(0, dot);
  const signature = body.slice(dot + 1);
  for (const secret of secrets) {
    if (sameText(signature, signatureOf(sid, secret))) return sid;
  }
  return null;
}

/** The value of one cookie in the request's Cookie header, or null. */
function cookieValue(req, name) {
  const header = req.headers?.cookie;
  if (typeof header !== 'string' || header.length === 0) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    return value;
  }
  return null;
}

function headerOf(req, name) {
  const value = typeof req.get === 'function' ? req.get(name) : req.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function pathOf(req) {
  if (typeof req.path === 'string') return req.path;
  return new URL(req.originalUrl ?? req.url ?? '/', 'http://groundline.invalid').pathname;
}

function queryText(req, name) {
  const value = req.query?.[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return null;
}

function sameMembers(a, b) {
  const left = new Set(Array.isArray(a) ? a : []);
  const right = new Set(Array.isArray(b) ? b : []);
  if (left.size !== right.size) return false;
  for (const item of left) if (!right.has(item)) return false;
  return true;
}

function unauthenticated(reason, message) {
  return new AppError({ code: 'UNAUTHENTICATED', status: 401, message: message ?? MESSAGES[reason] ?? MESSAGES.missing, details: { reason } });
}

/**
 * Creates IAM's session middleware.
 * @param {{
 *   config: ReturnType<typeof import('./config.js').loadIamConfig>,
 *   store: ReturnType<typeof import('./session-store.js').createSessionStore>,
 *   credentialFor: (userId: string) => object | null | Promise<object | null>,
 *   repo?: object,
 *   clock?: { nowMs: () => number, nowIso: () => string },
 *   live?: { sendToUser: Function, sendToSession?: Function, closeStreams: Function } | null,
 *   logger?: { info?: Function, warn?: Function, error?: Function },
 *   buildActor?: Function,
 * }} options
 */
// @spec IAM-PIPE-001, IAM-PIPE-019, IAM-STREAM-009
export function createSessionMiddleware({ config, store, credentialFor, repo = null, clock = null, live = null, logger = null, buildActor = defaultBuildActor } = {}) {
  if (!config || !Array.isArray(config.sessionSecrets) || config.sessionSecrets.length === 0) {
    throw new TypeError('createSessionMiddleware needs the IAM config with its session secrets.');
  }
  if (!store || typeof store.peek !== 'function') throw new TypeError('createSessionMiddleware needs the session store.');
  if (typeof credentialFor !== 'function') throw new TypeError('createSessionMiddleware needs credentialFor(userId).');

  const deps = { repo, clock, live, logger };
  const secrets = [...config.sessionSecrets];
  const cookieName = config.cookie?.name ?? 'groundline.sid';
  const lifetimeMs = Number.isFinite(config.absoluteLifetimeMs) ? config.absoluteLifetimeMs : Math.round((config.absoluteHours ?? 8) * HOUR_MS);
  const idleMinutes = Number.isFinite(config.idleTimeoutMinutes) && config.idleTimeoutMinutes > 0 ? config.idleTimeoutMinutes : null;
  const idleMs = idleMinutes === null ? null : idleMinutes * MINUTE_MS;
  const idleMessage = idleMinutes === null ? null : `You were signed out after ${idleMinutes} minutes of inactivity.`;

  /** The session ID and hash a checked request carries (kept off the request object). */
  const contexts = new WeakMap();
  /** sessionId (hash) -> { timer, open, dueAtRealMs }: one expiry timer per session with open streams. */
  const streamTimers = new Map();
  let unsubscribeCommits = null;

  function now() {
    if (!deps.clock) throw new Error('The IAM session middleware has no clock yet; call attach(services) first.');
    return { ms: deps.clock.nowMs(), iso: deps.clock.nowIso() };
  }

  // --- deadlines and SessionInfo ------------------------------------------------------

  function absoluteDeadlineMs(record) {
    return Date.parse(record.absoluteExpiresAtIso);
  }

  function idleDeadlineMs(record) {
    return idleMs === null ? null : Date.parse(record.lastActivityAtIso) + idleMs;
  }

  /**
   * SessionInfo for a session record.
   * @param {object} record
   */
  // @spec IAM-LOGIN-019, IAM-IDLE-001, IAM-IDLE-002, IAM-PIPE-026
  function sessionInfo(record) {
    const idle = idleDeadlineMs(record);
    return {
      provider: record.provider,
      absoluteExpiresAtIso: record.absoluteExpiresAtIso,
      idleTimeoutMinutes: idleMinutes,
      idleExpiresAtIso: idle === null ? null : new Date(idle).toISOString(),
    };
  }

  // --- side effects of a refusal ----------------------------------------------------------

  function destroyQuietly(sessionId) {
    store.destroyByHash(sessionId).catch((error) => {
      deps.logger?.warn?.('A session record could not be removed from the session file.', { details: { message: String(error?.message ?? error) } });
    });
  }

  /** Writes `user.session_expired` after the response; a failure is logged, never reported to the caller. */
  // @spec IAM-SESS-002
  function recordExpiry(record, expiry, requestId) {
    if (!deps.repo || typeof deps.repo.transact !== 'function') return;
    const user = deps.repo.get('users', record.userId);
    const actor = user ? buildActor(user, { sessionId: record.sidHash, provider: record.provider }) : SYSTEM_ACTOR;
    deps.repo
      .transact(
        async (tx) => {
          await tx.appendAudit({ action: 'user.session_expired', entityType: 'user', entityId: record.userId, details: { expiry } });
        },
        { source: user ? 'user' : 'system', actor, requestId: requestId ?? null },
      )
      .catch((error) => {
        deps.logger?.warn?.('The user.session_expired audit event could not be written.', {
          requestId: requestId ?? null,
          details: { expiry, message: String(error?.message ?? error) },
        });
      });
  }

  // --- the checks -------------------------------------------------------------------------

  function sidFromRequest(req) {
    const raw = cookieValue(req, cookieName);
    return raw ? unsign(raw, secrets) : null;
  }

  /**
   * Runs the session checks for one request and resolves to the Actor, or
   * throws the first failing check's AppError.
   */
  // @spec IAM-PIPE-008, IAM-PIPE-009, IAM-PIPE-010, IAM-PIPE-011, IAM-PIPE-012, IAM-PIPE-023, IAM-PIPE-024, IAM-IDLE-006, IAM-CONFIG-013, DATA-ERR-010
  async function check(req, res) {
    if (!deps.repo) throw new Error('The IAM session middleware has no repository yet; call attach(services) first.');
    const sid = sidFromRequest(req);
    const record = sid ? store.peek(sid) : null;
    if (!record) throw unauthenticated('missing');
    const sessionId = record.sidHash;
    const requestId = req.requestId ?? null;
    const { ms: nowMs, iso: nowIso } = now();

    if (nowMs > absoluteDeadlineMs(record)) {
      destroyQuietly(sessionId);
      recordExpiry(record, 'absolute', requestId);
      throw unauthenticated('expired');
    }
    const idleDeadline = idleDeadlineMs(record);
    if (idleDeadline !== null && nowMs > idleDeadline) {
      destroyQuietly(sessionId);
      recordExpiry(record, 'idle', requestId);
      throw unauthenticated('idle_expired', idleMessage);
    }

    const user = deps.repo.get('users', record.userId) ?? null;
    const credential = user ? await credentialFor(record.userId) : null;
    if (!user || !credential || credential.sessionEpoch !== record.epoch) {
      destroyQuietly(sessionId);
      throw unauthenticated('missing');
    }
    if (user.status !== 'active') {
      destroyQuietly(sessionId);
      throw unauthenticated('deactivated');
    }

    checkExpectedUser(req, user);

    // @spec IAM-IDLE-003, IAM-IDLE-005, IAM-STORE-008
    const path = pathOf(req);
    const isEvents = req.method === 'GET' && path === EVENTS_PATH;
    const isActivity = req.method === 'POST' && path === ACTIVITY_PATH;
    const interactive = isActivity || (!isEvents && headerOf(req, BACKGROUND_HEADER) !== '1');
    if (interactive) {
      void store.recordActivity(sid, nowIso);
      if (streamTimers.has(sessionId)) scheduleStreamTimer(sessionId);
    }

    contexts.set(req, { sid, sessionId });
    const current = store.peekByHash(sessionId) ?? record;
    req.iamSession = { ...current, sessionId };
    if (isEvents) {
      openStream(sessionId, res);
      return streamActor(user, { sessionId, provider: record.provider });
    }
    return buildActor(user, { sessionId, provider: record.provider });
  }

  /**
   * The Actor of a live-update stream. The live hub keeps the Actor of the
   * request that opened the stream and filters every later event with it, so
   * this Actor resolves its fields from the repository's committed user
   * record each time they are read: a role or program change applies to the
   * very next event without reopening the stream. `userId`, `sessionId` and
   * `provider` never change.
   */
  // @spec IAM-PIPE-021
  function streamActor(user, { sessionId, provider }) {
    const userId = user.id;
    let source = user;
    let built = buildActor(user, { sessionId, provider });
    const current = () => {
      const latest = deps.repo?.get?.('users', userId) ?? null;
      if (latest && latest !== source) {
        source = latest;
        built = buildActor(latest, { sessionId, provider });
      }
      return built;
    };
    const actor = {};
    for (const key of Object.keys(built)) {
      if (key === 'userId' || key === 'sessionId' || key === 'provider') {
        Object.defineProperty(actor, key, { value: built[key], enumerable: true });
      } else {
        Object.defineProperty(actor, key, { get: () => current()[key], enumerable: true });
      }
    }
    return actor;
  }

  /** The expected-user check (header; query on GET /api/events; not on GET /api/auth/me). */
  // @spec IAM-PIPE-013, IAM-PIPE-014, IAM-PIPE-015, IAM-PIPE-016, IAM-PIPE-017, DATA-CHECK-003, DATA-CHECK-004, DATA-CHECK-005
  function checkExpectedUser(req, user) {
    const path = pathOf(req);
    if (req.method === 'GET' && path === ME_PATH) return;
    const isEvents = req.method === 'GET' && path === EVENTS_PATH;
    const expected = isEvents ? queryText(req, 'expectedUserId') : headerOf(req, EXPECTED_USER_HEADER);
    if (typeof expected !== 'string' || expected.trim().length === 0) {
      const field = isEvents ? 'expectedUserId' : `header.${EXPECTED_USER_HEADER}`;
      throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: MESSAGES.reload, fields: { [field]: MESSAGES.reload } });
    }
    if (expected.trim() !== user.id) {
      throw new AppError({
        code: 'SESSION_USER_CHANGED',
        status: 409,
        message: `This browser is now signed in as ${user.name}. Reload to continue as ${user.name}.`,
        details: { sessionUser: { id: user.id, name: user.name, role: user.role } },
      });
    }
  }

  /** iam.sessionMiddleware(req, res, next). */
  // @spec IAM-PIPE-001, IAM-PIPE-003, IAM-PIPE-019, IAM-PIPE-020, IAM-PIPE-022
  function middleware(req, res, next) {
    let result;
    try {
      result = check(req, res);
    } catch (error) {
      next(error);
      return;
    }
    result.then(
      (actor) => {
        req.actor = actor;
        next();
      },
      (error) => next(error),
    );
  }

  // --- stream expiry timers -------------------------------------------------------------------

  function streamDeadlineMs(record) {
    const absolute = absoluteDeadlineMs(record);
    const idle = idleDeadlineMs(record);
    return idle === null ? absolute : Math.min(absolute, idle);
  }

  function armTimer(sessionId, entry, delayMs) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.dueAtRealMs = Date.now() + delayMs;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      const remaining = entry.dueAtRealMs - Date.now();
      if (remaining > 5) armTimer(sessionId, entry, remaining);
      else expireStreams(sessionId);
    }, Math.min(delayMs, MAX_TIMER_MS));
    entry.timer.unref?.();
  }

  /** Sets, or recomputes, the expiry timer of one session's open streams. */
  // @spec IAM-STREAM-001, IAM-STREAM-002
  function scheduleStreamTimer(sessionId) {
    const entry = streamTimers.get(sessionId);
    if (!entry) return;
    const record = store.peekByHash(sessionId);
    if (!record) {
      expireStreams(sessionId);
      return;
    }
    const delay = Math.max(0, streamDeadlineMs(record) - now().ms);
    armTimer(sessionId, entry, delay);
  }

  /** Closes one session's streams through the live hub. */
  // @spec IAM-STREAM-003, IAM-STREAM-009
  function expireStreams(sessionId) {
    const entry = streamTimers.get(sessionId);
    if (entry?.timer) clearTimeout(entry.timer);
    streamTimers.delete(sessionId);
    closeThroughHub({ sessionId });
  }

  function openStream(sessionId, res) {
    let entry = streamTimers.get(sessionId);
    if (!entry) {
      entry = { timer: null, open: 0, dueAtRealMs: 0 };
      streamTimers.set(sessionId, entry);
    }
    entry.open += 1;
    scheduleStreamTimer(sessionId);
    let counted = true;
    res?.once?.('close', () => {
      if (!counted) return;
      counted = false;
      const current = streamTimers.get(sessionId);
      if (current !== entry) return;
      entry.open -= 1;
      if (entry.open <= 0) {
        if (entry.timer) clearTimeout(entry.timer);
        streamTimers.delete(sessionId);
      }
    });
  }

  // --- live hub -------------------------------------------------------------------------------

  function sendThroughHub(userId, reason) {
    if (!SESSION_REASONS.has(reason)) return;
    try {
      deps.live?.sendToUser?.(userId, { event: 'session', data: { reason } });
    } catch (error) {
      deps.logger?.warn?.('A session event could not be sent.', { details: { reason, message: String(error?.message ?? error) } });
    }
  }

  function sendToSessionThroughHub(sessionId, reason) {
    if (!SESSION_REASONS.has(reason)) return;
    try {
      deps.live?.sendToSession?.(sessionId, { event: 'session', data: { reason } });
    } catch (error) {
      deps.logger?.warn?.('A session event could not be sent.', { details: { reason, message: String(error?.message ?? error) } });
    }
  }

  function closeThroughHub(target) {
    if (!deps.live || typeof deps.live.closeStreams !== 'function') {
      deps.logger?.warn?.('No live hub is attached to IAM; streams were not closed.', { details: { target: Object.keys(target) } });
      return Promise.resolve(0);
    }
    return Promise.resolve()
      .then(() => deps.live.closeStreams(target))
      .catch((error) => {
        deps.logger?.warn?.('Live-update streams could not be closed.', { details: { message: String(error?.message ?? error) } });
        return 0;
      });
  }

  /**
   * Session events for a repository onCommit payload: a role change sends
   * `role_changed`, a change of programs only `programs_changed` (streams stay
   * open); a change to inactive sends `deactivated`, then closes the user's
   * streams. A reactivation or any other change sends nothing.
   * @param {{ changes?: object[] }} commit
   */
  // @spec IAM-STREAM-005, IAM-STREAM-006, IAM-STREAM-007, IAM-STREAM-008, IAM-STREAM-009, DATA-LIVE-008, NOTIF-LIVE-010
  function handleCommit(commit) {
    for (const change of commit?.changes ?? []) {
      if (change?.collection !== 'users' || !change.before || !change.after) continue;
      const { before, after } = change;
      const userId = after.id ?? change.id;
      if (before.status === 'active' && after.status !== 'active') {
        sendThroughHub(userId, 'deactivated');
        void closeThroughHub({ userId });
        continue;
      }
      if (after.status !== 'active' || before.status !== 'active') continue;
      if (before.role !== after.role) sendThroughHub(userId, 'role_changed');
      else if (!sameMembers(before.programCodes, after.programCodes)) sendThroughHub(userId, 'programs_changed');
    }
  }

  /**
   * After a committed revocation (password set, reset or change, sign out
   * everywhere, identity unlink) or deactivation: sends the `session` event,
   * closes the streams and deletes the revoked session records. With
   * `exceptSessionId` (an own-password change), that session keeps its
   * record and streams, and each other session gets the event through the
   * hub's sendToSession and then has its streams closed (G231).
   * Best effort: the epoch and status checks already refuse those sessions.
   * @param {string} userId
   * @param {{ exceptSessionId?: string | null, reason?: 'signed_out' | 'deactivated' }} [options]
   * @returns {Promise<number>} the number of session records deleted
   */
  // @spec IAM-TXN-006, IAM-TXN-007, IAM-SESS-004, IAM-STREAM-004, IAM-STREAM-005, IAM-STREAM-009, NOTIF-LIVE-010
  async function revokeUserSessions(userId, { exceptSessionId = null, reason = 'signed_out' } = {}) {
    try {
      if (exceptSessionId) {
        const others = (store.sessionsOfUser(userId) ?? []).map((r) => r.sidHash).filter((id) => id !== exceptSessionId);
        for (const sessionId of others) sendToSessionThroughHub(sessionId, reason);
        await Promise.all(others.map((sessionId) => closeThroughHub({ sessionId })));
      } else {
        sendThroughHub(userId, reason);
        await closeThroughHub({ userId });
      }
      return await store.destroyUserSessions(userId, { exceptSessionId });
    } catch (error) {
      deps.logger?.warn?.('Revoked sessions could not be cleaned up; the epoch and status checks still refuse them.', {
        details: { message: String(error?.message ?? error) },
      });
      return 0;
    }
  }

  // --- sign-in and sign-out ---------------------------------------------------------------------

  function setCookie(res, sid) {
    res.cookie(cookieName, `s:${sid}.${signatureOf(sid, secrets[0])}`, {
      maxAge: lifetimeMs,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: Boolean(config.cookie?.secure),
    });
  }

  /**
   * Starts a signed-in session after the sign-in commit: a new session ID
   * (any session the request's cookie names is destroyed, as express-session's
   * regenerate does), the stored record, and the signed cookie.
   * @param {object} req
   * @param {object} res
   * @param {{ userId: string, provider: string, epoch: number }} identity
   */
  // @spec IAM-LOGIN-014, IAM-LOGIN-016, IAM-CONFIG-007, IAM-CONFIG-008, IAM-CONFIG-009, IAM-CONFIG-010, IAM-CONFIG-012, IAM-CONFIG-014, IAM-STORE-005, IAM-STORE-007, NOTIF-LIVE-010
  async function startSession(req, res, { userId, provider, epoch }) {
    const previous = sidFromRequest(req);
    if (previous) {
      const previousId = hashSessionId(previous);
      if (store.peekByHash(previousId)) {
        await store.destroyByHash(previousId);
        void closeThroughHub({ sessionId: previousId });
      }
    }
    const { ms: nowMs, iso: nowIso } = now();
    const sid = randomBytes(24).toString('base64url');
    const absoluteExpiresAtIso = new Date(nowMs + lifetimeMs).toISOString();
    const data = {
      cookie: { originalMaxAge: lifetimeMs, expires: absoluteExpiresAtIso, httpOnly: true, path: '/', sameSite: 'lax', secure: Boolean(config.cookie?.secure) },
      userId,
      provider,
      epoch,
      createdAtIso: nowIso,
      absoluteExpiresAtIso,
      lastActivityAtIso: nowIso,
      userAgent: String(headerOf(req, 'User-Agent') ?? ''),
    };
    await new Promise((resolve, reject) => store.set(sid, data, (error) => (error ? reject(error) : resolve())));
    setCookie(res, sid);
    const record = store.peek(sid);
    const sessionId = record.sidHash;
    contexts.set(req, { sid, sessionId });
    return { sessionId, record: { ...record, sessionId }, session: sessionInfo(record) };
  }

  /**
   * Ends the request's session (sign-out): destroys its record, closes its
   * streams and clears the cookie.
   */
  // @spec IAM-SESS-001, NOTIF-LIVE-010
  async function endSession(req, res) {
    const context = contexts.get(req);
    const sid = context?.sid ?? sidFromRequest(req);
    res?.clearCookie?.(cookieName, { path: '/', httpOnly: true, sameSite: 'lax', secure: Boolean(config.cookie?.secure) });
    if (!sid) return null;
    const record = store.peek(sid);
    if (!record) return null;
    await store.destroyByHash(record.sidHash);
    void closeThroughHub({ sessionId: record.sidHash });
    return { sessionId: record.sidHash, userId: record.userId, provider: record.provider };
  }

  /**
   * Reissues the request's own session at a new epoch after an own-password
   * change commits, so the caller stays signed in with the same session ID
   * (its streams stay open). Resolves to the session ID, or null.
   * @param {object} req
   * @param {number} epoch the user's new sessionEpoch
   */
  // @spec IAM-PWD-014
  async function reissueSession(req, epoch) {
    const context = contexts.get(req);
    if (!context) return null;
    return (await store.setEpoch(context.sessionId, epoch)) ? context.sessionId : null;
  }

  /** The checked session of a request, with its current lastActivityAtIso, or null. */
  function sessionOf(req) {
    const context = contexts.get(req);
    if (!context) return null;
    const record = store.peekByHash(context.sessionId);
    return record ? { ...record, sessionId: context.sessionId } : null;
  }

  // --- wiring -----------------------------------------------------------------------------------

  /**
   * Late binding of the route services (repo, clock, live, logger). With a
   * repository that offers onCommit, subscribes handleCommit once.
   */
  function attach(services = {}) {
    for (const key of ['repo', 'clock', 'live', 'logger']) {
      if (services[key]) deps[key] = services[key];
    }
    if (!unsubscribeCommits && typeof deps.repo?.onCommit === 'function') {
      unsubscribeCommits = deps.repo.onCommit((commit) => handleCommit(commit));
    }
  }

  /** Stops every stream timer and the commit subscription. */
  function close() {
    for (const entry of streamTimers.values()) if (entry.timer) clearTimeout(entry.timer);
    streamTimers.clear();
    if (typeof unsubscribeCommits === 'function') unsubscribeCommits();
    unsubscribeCommits = null;
  }

  if (repo) attach({ repo, clock, live, logger });

  return {
    middleware,
    attach,
    startSession,
    endSession,
    sessionOf,
    reissueSession,
    sessionInfo,
    handleCommit,
    revokeUserSessions,
    close,
    cookieName,
  };
}
