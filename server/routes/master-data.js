// MDATA's routes outside the action shape (master-data design: Reads and
// Visibility, Endpoints; Code modules `server/routes/master-data.js`;
// data-platform design: Module contracts > Routes).
//
//   GET /api/public/branding   public: { organizationName, endorsementLine,
//                              supportContact }, the one unauthenticated
//                              master-data read, used by the sign-in and
//                              error screens before a session exists.
//
// `publicRoutes(router, services)` is a builder for
// `platform.routes(build, { public: true })`, mounted after the origin check
// and before the session middleware, so neither a session cookie nor the
// expected-user header is needed or read. In unavailable mode the platform
// answers every route but GET /api/health with 503 STORE_UNAVAILABLE before
// any builder runs. The builder touches `services` only inside the handler,
// so a route walk may call it with a recording router and no services.
// Creates and actions are served by the platform from their registration.
// Test data only: this module holds no record and no PHI.

import { metaFor, readBody } from '../http/envelope.js';
import { organizationSettings } from '../services/master-data.js';

/** The public branding path. */
export const BRANDING_PATH = '/api/public/branding';

/**
 * The branding the sign-in and error screens show: the saved organization
 * section, or the defaults while it has never been saved, and no other
 * setting.
 * @param {{ get(collection: string, id: string): object | null }} view
 */
// @spec MDATA-ORG-007, MDATA-READ-023, MDATA-READ-024, MDATA-READ-032
export function brandingOf(view) {
  const organization = organizationSettings(view);
  return {
    organizationName: organization.name,
    endorsementLine: organization.endorsementLine,
    supportContact: organization.supportContact,
  };
}

/**
 * GET /api/public/branding.
 * @param {import('express').Router} router
 * @param {{ repo: object }} services
 */
// @spec MDATA-ORG-007, MDATA-READ-023, MDATA-READ-024, MDATA-READ-025, MDATA-READ-032
export function publicRoutes(router, services) {
  router.get(BRANDING_PATH, (req, res, next) => {
    try {
      const { repo } = services;
      res.status(200).json(readBody(brandingOf(repo), metaFor(repo)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
