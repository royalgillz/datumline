// Shared guards of DATA's Administrator routes (GET /api/admin/health,
// GET /api/jobs, POST /api/jobs/:jobName/actions/run): unavailable mode, the
// session, and the Administrator restriction.
//
// A route builder may be mounted public (before IAM's session middleware) or
// not. When a request reaches an Administrator route without `req.actor`,
// the guard runs IAM's session middleware itself through services.use, so the
// route requires a session either way.
// @spec DATA-ROUTE-003, DATA-START-012

import { AppError } from '../http/errors.js';

const DEFAULT_UNAVAILABLE_MESSAGE = 'The data store is not loaded. Stop the server, check the store, then start it again.';

/** Throws 503 STORE_UNAVAILABLE when system health reports unavailable mode. */
// @spec DATA-START-012
export function assertAvailable(services) {
  const health = services?.health;
  if (!health || typeof health.status !== 'function') return;
  const state = health.status();
  const key = typeof state === 'string' ? state : state?.status;
  if (key !== 'unavailable') return;
  const reason = typeof health.publicView === 'function' ? health.publicView()?.reason : null;
  const message = typeof reason === 'string' && reason.length > 0 ? reason : DEFAULT_UNAVAILABLE_MESSAGE;
  throw new AppError({ code: 'STORE_UNAVAILABLE', status: 503, message, details: { reason: message } });
}

function sessionMiddlewareOf(services) {
  if (typeof services?.use !== 'function') return null;
  try {
    const middleware = services.use('iam.sessionMiddleware');
    return typeof middleware === 'function' ? middleware : null;
  } catch {
    return null;
  }
}

/** Resolves to the session Actor, running IAM's session middleware when the router was mounted public. */
export async function sessionActor(req, res, services) {
  if (req.actor) return req.actor;
  const middleware = sessionMiddlewareOf(services);
  if (!middleware) {
    throw new AppError({ code: 'UNAUTHENTICATED', status: 401, message: 'Sign in to continue.', details: { reason: 'missing' } });
  }
  await new Promise((resolve, reject) => {
    try {
      middleware(req, res, (error) => (error ? reject(error) : resolve()));
    } catch (error) {
      reject(error);
    }
  });
  if (!req.actor) {
    throw new AppError({ code: 'UNAUTHENTICATED', status: 401, message: 'Sign in to continue.', details: { reason: 'missing' } });
  }
  return req.actor;
}

/** Whether an Actor holds the `system.health` capability (never decided from the role name). */
// @spec DATA-ROUTE-003, IAM-ROLE-006
export function holdsSystemHealth(actor) {
  const capabilities = actor?.capabilities;
  return Boolean(capabilities) && typeof capabilities.has === 'function' && capabilities.has('system.health') === true;
}

/**
 * Resolves to the session Actor when it holds `system.health`, or throws 403
 * FORBIDDEN naming the action. The decision tests the capability only, never
 * the role name (IAM-ROLE-006).
 */
// @spec DATA-ROUTE-003, IAM-ROLE-006
export async function requireAdministrator(req, res, services, action) {
  const actor = await sessionActor(req, res, services);
  if (holdsSystemHealth(actor)) return actor;
  throw new AppError({
    code: 'FORBIDDEN',
    status: 403,
    message: 'Only an Administrator can open this page.',
    details: { action },
  });
}
