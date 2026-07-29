// Health routes (data-platform design: System Health, Module contracts
// "Platform route bodies"; Module Map `server/routes/health.js`).
//
//   GET /api/health        public: { status, appVersion, reason } as the body
//   GET /api/admin/health  Administrators: the panel object as the body
//
// Builders for platform.routes(build, { public }):
//   routes          both paths. Mount it with { public: true }: GET /api/health
//                   then needs no session, and GET /api/admin/health still
//                   runs IAM's session middleware itself (admin-access.js).
//   publicRoutes    GET /api/health only, for { public: true }
//   adminRoutes     GET /api/admin/health only, for a session-protected mount
// Builders touch `services` only inside handlers, so a route walk may call
// them with a recording router and no services.
// @spec DATA-HEALTH-001, DATA-ROUTE-003, DATA-ROUTE-004, DATA-ROUTE-007

import { assertAvailable, requireAdministrator } from '../health/admin-access.js';

// @spec DATA-HEALTH-001, DATA-HEALTH-011, DATA-ROUTE-004
function publicHealthHandler(services) {
  return function getHealth(req, res, next) {
    try {
      res.status(200).json(services.health.publicView());
    } catch (error) {
      next(error);
    }
  };
}

// @spec DATA-HEALTH-002, DATA-HEALTH-003, DATA-ROUTE-003, DATA-ROUTE-007
function adminHealthHandler(services) {
  return async function getAdminHealth(req, res, next) {
    try {
      assertAvailable(services);
      await requireAdministrator(req, res, services, 'system.health');
      const health = services.health;
      if (typeof health.refresh === 'function') await health.refresh();
      res.status(200).json(health.adminView());
    } catch (error) {
      next(error);
    }
  };
}

/** GET /api/health only. */
export function publicRoutes(router, services) {
  router.get('/api/health', publicHealthHandler(services));
}

/** GET /api/admin/health only. */
export function adminRoutes(router, services) {
  router.get('/api/admin/health', adminHealthHandler(services));
}

/** Both health routes; safe to mount public (see the file header). */
export function routes(router, services) {
  publicRoutes(router, services);
  adminRoutes(router, services);
}
