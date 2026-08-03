// GET /api/bootstrap (data-platform design: Endpoint Catalogue, Bootstrap row;
// Module Map, `server/routes/bootstrap.js`; decision F4 in
// docs/research/slice2/decisions-2f-2g-2h.md). A builder for platform.routes,
// registered by the data component behind the session middleware, so a
// request without a session is 401 and one without the expected-user header is
// 422 before this handler runs.
//
// The body is `{ data, meta: { storeEpoch, storeRev, atIso } }`, `meta.atIso` the
// server clock's instant at response time (the client's first server time sample). `data` carries the
// caller profile (GET /api/auth/me's `data.user`), the reference data in the
// caller's scope (programs, rubrics, flags, Care Navigators, IAM's user
// directory, program calendars, breach categories), `settings.organization`
// from MDATA's `organizationSettings`, `appVersion`, `schemaVersion`,
// `storeEpoch`, `storeRev` and `storeOrigin`. Every list goes through IAM's
// `scopeFilter`, `canSee` and `project` for the caller, as the standard reads
// do, so the bootstrap never carries what a read would not (E5: QAS and
// Operational Personnel receive active breach categories only), and it never
// names `programSlaConfigs`, `slaOwnerEpisodes`, credentials or notifications.
// `data.snippets` holds the non-deleted snippets of the caller's programs
// (every non-deleted snippet for an Administrator), for the slash insert.
// Test data only: this module holds no record and no PHI.
// @spec DATA-ROUTE-001, DATA-ROUTE-002, DATA-ROUTE-005, DATA-ROUTE-008, IAM-APPLY-011, IAM-DIR-004, MDATA-READ-027, SLA-READ-001, SLA-EPISODE-006

import { AppError } from '../http/errors.js';
import { CURRENT_SCHEMA_VERSION } from '../repo/migrations/index.js';
import { sessionUserOf } from './auth.js';

/** The reference collections the bootstrap lists, by the key each takes in `data`. */
const LISTS = Object.freeze({
  programs: 'programs',
  rubrics: 'rubrics',
  flags: 'flags',
  careNavigators: 'careNavigators',
  users: 'users',
  programCalendars: 'programCalendars',
  breachCategories: 'breachCategories',
  snippets: 'snippets',
});

/** The user directory entry (IAM-DIR-001); an Administrator's full projection is cut down to it. */
const DIRECTORY_FIELDS = Object.freeze(['id', 'name', 'role', 'status', 'programCodes']);

function directoryEntry(projected) {
  return Object.fromEntries(DIRECTORY_FIELDS.map((field) => [field, projected[field] ?? null]));
}

/**
 * The non-deleted records of a collection the caller can see, projected for
 * the caller: the standard list's scopeFilter, canSee and project.
 */
function visibleList(iam, repo, actor, collection) {
  const scope = iam.scopeFilter(actor, collection) ?? {};
  return repo
    .list(collection, scope)
    .filter((record) => iam.canSee(actor, collection, record) === true)
    .map((record) => iam.project(collection, record, actor, {}))
    .filter((record) => record != null);
}

/**
 * @param {import('express').Router} router
 * @param {{ repo: object, config: { appVersion?: string }, clock?: { nowIso(): string }, use: (name: string) => Function | null }} services
 */
// @spec DATA-ROUTE-001, DATA-ROUTE-002, DATA-ROUTE-005, DATA-ROUTE-008, IAM-APPLY-011, IAM-DIR-004, MDATA-READ-027, SLA-READ-001, SLA-EPISODE-006
export function routes(router, services) {
  const { repo, config } = services;
  router.get('/api/bootstrap', (req, res, next) => {
    try {
      const iam = { scopeFilter: services.use('iam.scopeFilter'), canSee: services.use('iam.canSee'), project: services.use('iam.project') };
      const organizationSettings = services.use('mdata.organizationSettings');
      const actor = req.actor;
      const user = repo.get('users', actor.userId);
      // As GET /api/auth/me answers a session whose user record is gone.
      if (!user) throw new AppError({ code: 'UNAUTHENTICATED', status: 401, message: 'Sign in to continue.', details: { reason: 'missing' } });

      // The handler is synchronous from here on, so every list, storeEpoch
      // and storeRev come from the same committed snapshot.
      const storeEpoch = repo.storeEpoch();
      const storeRev = repo.storeRev();
      const lists = Object.fromEntries(Object.entries(LISTS).map(([key, collection]) => [key, visibleList(iam, repo, actor, collection)]));
      lists.users = lists.users.map(directoryEntry);
      const origin = repo.storeOrigin();

      res.status(200).json({
        data: {
          user: sessionUserOf(user),
          ...lists,
          // shortcut: an assembly without MDATA (IAM test servers with a stub MDATA) answers null; every production assembly has MDATA.
          settings: { organization: organizationSettings ? organizationSettings(repo) : null },
          appVersion: config?.appVersion ?? null,
          schemaVersion: CURRENT_SCHEMA_VERSION,
          storeEpoch,
          storeRev,
          storeOrigin: origin ? { kind: origin.kind ?? null, anchorIso: origin.anchorIso ?? null } : null,
        },
        meta: { storeEpoch, storeRev, atIso: services.clock?.nowIso?.() ?? new Date().toISOString() },
      });
    } catch (error) {
      next(error);
    }
  });
  return router;
}

export default routes;
