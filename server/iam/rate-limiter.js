// IAM's in-memory rolling-window rate limits (identity-access design:
// Sign-in > Local accounts "Rate limiting", Setup, reset and link tokens,
// Change own password; Code modules `server/iam/rate-limiter.js`).
//
// Each limiter counts failures per key over a rolling window and answers
// whether a key has reached its limit and, when it has, the whole seconds
// until enough of its oldest failures leave the window. Counters live in
// memory only (a restart clears them) and nothing locks permanently: once
// failures age out, the key is evaluated normally again. Time is read only
// from the clock it is given.
//
//   - createSignInLimiter: failed sign-ins (INVALID_CREDENTIALS only) per
//     normalized email (10) and per client IP (30) in 15 minutes; a
//     successful sign-in clears the email's counter.
//   - createPasswordChangeLimiter: wrong current passwords per user (5) in
//     15 minutes (slice 10).
//   - createTokenLimiter: invalid token uses per client IP (30) in 15
//     minutes (slice 10).
// @spec IAM-RATE-001, IAM-RATE-002, IAM-RATE-003, IAM-RATE-004, IAM-RATE-005, IAM-RATE-007, IAM-RATE-008

/** The rolling window of every IAM limit: 15 minutes. */
export const RATE_WINDOW_MS = 15 * 60 * 1000;

/** The designed limits inside one window. */
export const RATE_LIMITS = Object.freeze({
  signInPerEmail: 10,
  signInPerIp: 30,
  passwordChangePerUser: 5,
  tokenPerIp: 30,
});

function nowMsOf(clock) {
  if (clock && typeof clock.nowMs === 'function') return clock.nowMs();
  throw new TypeError('A rate limiter needs a clock with nowMs().');
}

/**
 * One rolling-window counter keyed by string.
 * @param {{ clock: { nowMs: () => number }, limit: number, windowMs?: number }} options
 * @returns {{ check: (key: string) => { limited: false } | { limited: true, retryAfterSec: number }, recordFailure: (key: string) => void, clear: (key: string) => void, size: () => number }}
 */
// @spec IAM-RATE-007, IAM-RATE-008
export function createRollingLimiter({ clock, limit, windowMs = RATE_WINDOW_MS }) {
  if (!Number.isInteger(limit) || limit < 1) throw new TypeError('A rate limit is a positive integer.');
  if (!Number.isFinite(windowMs) || windowMs <= 0) throw new TypeError('A rate-limit window is a positive number of milliseconds.');
  const failures = new Map();

  /** The key's failures still inside the window ending now, oldest first; drops the rest. */
  function live(key, now) {
    const list = failures.get(key);
    if (!list) return [];
    const kept = list.filter((at) => now - at < windowMs);
    if (kept.length === 0) failures.delete(key);
    else if (kept.length !== list.length) failures.set(key, kept);
    return kept;
  }

  function check(key) {
    if (typeof key !== 'string' || key.length === 0) return { limited: false };
    const now = nowMsOf(clock);
    const list = live(key, now);
    if (list.length < limit) return { limited: false };
    // Allowed again once list.length - limit + 1 of the oldest have left the window.
    const leavesAt = list[list.length - limit] + windowMs;
    return { limited: true, retryAfterSec: Math.max(1, Math.ceil((leavesAt - now) / 1000)) };
  }

  function recordFailure(key) {
    if (typeof key !== 'string' || key.length === 0) return;
    const now = nowMsOf(clock);
    const list = live(key, now);
    list.push(now);
    failures.set(key, list);
  }

  function clear(key) {
    failures.delete(key);
  }

  return Object.freeze({ check, recordFailure, clear, size: () => failures.size });
}

function combine(...results) {
  const limited = results.filter((r) => r.limited);
  if (limited.length === 0) return { limited: false };
  return { limited: true, retryAfterSec: Math.max(...limited.map((r) => r.retryAfterSec)) };
}

/**
 * The sign-in limiter: failures per normalized email and per client IP.
 * Callers pass the email already trimmed and lower-cased, and record only
 * INVALID_CREDENTIALS outcomes (ACCOUNT_INACTIVE and NO_PROFILE are not
 * failures, IAM-RATE-006).
 * @param {{ clock: { nowMs: () => number }, windowMs?: number, perEmail?: number, perIp?: number }} options
 */
// @spec IAM-RATE-001, IAM-RATE-002, IAM-RATE-003, IAM-RATE-004, IAM-RATE-005, IAM-RATE-007, IAM-RATE-008
export function createSignInLimiter({ clock, windowMs = RATE_WINDOW_MS, perEmail = RATE_LIMITS.signInPerEmail, perIp = RATE_LIMITS.signInPerIp } = {}) {
  const byEmail = createRollingLimiter({ clock, limit: perEmail, windowMs });
  const byIp = createRollingLimiter({ clock, limit: perIp, windowMs });

  return Object.freeze({
    /** `{ limited: false }`, or `{ limited: true, retryAfterSec }` when the email or the IP is at its limit. */
    check({ ip, email } = {}) {
      return combine(byEmail.check(email), byIp.check(ip));
    },
    /** Counts one failed sign-in against both the email and the IP. */
    recordFailure({ ip, email } = {}) {
      byEmail.recordFailure(email);
      byIp.recordFailure(ip);
    },
    /** Forgets the failures of one email (a successful sign-in); the IP counter is kept. */
    clear(email) {
      byEmail.clear(email);
    },
  });
}

/**
 * The own-password-change limiter: wrong current passwords per user ID.
 * @param {{ clock: { nowMs: () => number }, windowMs?: number, perUser?: number }} options
 */
// @spec IAM-RATE-007, IAM-RATE-008
export function createPasswordChangeLimiter({ clock, windowMs = RATE_WINDOW_MS, perUser = RATE_LIMITS.passwordChangePerUser } = {}) {
  const byUser = createRollingLimiter({ clock, limit: perUser, windowMs });
  return Object.freeze({
    check: ({ userId } = {}) => byUser.check(userId),
    recordFailure: ({ userId } = {}) => byUser.recordFailure(userId),
    clear: (userId) => byUser.clear(userId),
  });
}

/**
 * The token-use limiter: invalid setup, reset or link token uses per client IP.
 * @param {{ clock: { nowMs: () => number }, windowMs?: number, perIp?: number }} options
 */
// @spec IAM-RATE-007, IAM-RATE-008
export function createTokenLimiter({ clock, windowMs = RATE_WINDOW_MS, perIp = RATE_LIMITS.tokenPerIp } = {}) {
  const byIp = createRollingLimiter({ clock, limit: perIp, windowMs });
  return Object.freeze({
    check: ({ ip } = {}) => byIp.check(ip),
    recordFailure: ({ ip } = {}) => byIp.recordFailure(ip),
  });
}
