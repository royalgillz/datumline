// The Origin allowlist on mutating requests (data-platform design, Shared
// conventions: mutating request; API Conventions; Check order step 4).
//
// A mutating request is any request whose method is not GET, HEAD or
// OPTIONS, which includes queries, exports and IAM's POST /api/auth/* routes.
// It needs an Origin header that is exactly one of the allowed origins.
// There is no Referer fallback, and the literal Origin "null" never passes.

import { AppError } from './errors.js';

const NON_MUTATING = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * True when the method makes the request a mutating request.
 * @param {string} method
 * @spec DATA-ERR-031
 */
export function isMutating(method) {
  return !NON_MUTATING.has(String(method ?? '').toUpperCase());
}

function normalizeOrigin(origin) {
  return String(origin).trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * Middleware rejecting a mutating request whose Origin is missing or not in
 * the allowlist with 403 ORIGIN_REJECTED. It runs on every route, public or
 * not, and never reads Referer.
 * @param {Iterable<string>} allowedOrigins
 * @spec DATA-ERR-013, DATA-ERR-031, DATA-API-027, IAM-PIPE-004, IAM-PIPE-006, IAM-PIPE-007
 */
export function originCheck(allowedOrigins) {
  const allowed = new Set([...(allowedOrigins ?? [])].map(normalizeOrigin).filter((o) => o && o !== 'null'));
  return function originAllowlist(req, res, next) {
    if (!isMutating(req.method)) return next();
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !origin.trim() || !allowed.has(normalizeOrigin(origin)) || normalizeOrigin(origin) === 'null') {
      return next(
        new AppError({
          code: 'ORIGIN_REJECTED',
          status: 403,
          message: 'This request came from a page the server does not accept changes from.',
        }),
      );
    }
    return next();
  };
}
