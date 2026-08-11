// IAM's users endpoints (identity-access design: User Records and Lifecycle >
// User record, Actions; Setup, reset and link tokens; User CSV Import; User
// Directory; Code modules `server/routes/users.js`; data-platform design:
// Component registration, Module contracts > Standard reads, Endpoint style,
// Concurrency per-item mode, Idempotency).
//
// `registerUserRoutes(platform, handlers)` declares, for the `iam` component:
//   - the `users` collection: the shared record envelope with `USR-<ULID>`
//     IDs, the strict `userRecordSchema`, the unique natural key `email`, not
//     soft-deletable (users are never removed) and with the platform's
//     standard reads, so `GET /api/users` and `GET /api/users/:id` run the
//     session checks, `scopeFilter` and `canSee`, and pass every record
//     through IAM's `project`;
//   - the creates and actions served by the shared action entry
//     (Idempotency-Key, strict bodies, `baseVersion` on every action on a
//     user): `create` at `POST /api/users`, the record actions `update`,
//     `deactivate`, `reactivate`, `revokeSessions` and `issueSetupLink`, the
//     per-item collection action `issueSetupLinks` and the collection action
//     `importCommit`;
//   - the queries `accessChangePreview` and `importPreview`, each checking
//     `users.manage` itself;
//   - one permission rule per create and action: `users.manage`, no
//     responsibility predicate.
//
// `userLinkRoutes(router, services, deps)` serves the two link endpoints
// ahead of DATA's generic action routes (a public route builder, so it runs
// the session middleware itself) and still runs them through the shared
// action entry. The raw link leaves the server only in the first response:
//   - `issueSetupLink` answers `data: { user, link, expiresAtIso }`, `user`
//     the projection the entry returns; a replay answers the projection
//     alone with `meta.idempotentReplay`, since the idempotency record keeps
//     only the primary ref;
//   - `issueSetupLinks` takes `{ items: [{ userId, baseVersion }] }`, hands
//     DATA's per-item mode `{ id, baseVersion }` items (failing paths are
//     reported back at `items.N.userId`), refuses an actor without the
//     permission with one `403 FORBIDDEN` before any item runs, and adds
//     `link` and `expiresAtIso` to each applied result.
// No route, action or script deletes or soft-deletes a user.
// Test data only: this module holds no record and no PHI.
// @spec IAM-USER-001, IAM-USER-002, IAM-ADMIN-001, IAM-ADMIN-002, IAM-ADMIN-008, IAM-ADMIN-023, IAM-ADMIN-024, IAM-VIS-027, IAM-VIS-028

import {
  accessChangePreviewSchema,
  createUserRequestSchema,
  issueSetupLinkSchema,
  issueSetupLinksSchema,
  userDeactivateSchema,
  userRecordSchema,
  userUpdateSchema,
  userVersionSchema,
} from '../../src/domain/schemas/user.js';
import { AppError, isAppError } from '../http/errors.js';
import { declarePermissions } from '../iam/permissions.js';
import { USERS_CREATE_ACTION, USERS_MANAGE_CAPABILITY } from '../services/users.js';

/** The `users` collection registration (data-platform design, Component registration options). */
export const USERS_COLLECTION_OPTIONS = Object.freeze({
  owner: 'IAM',
  schema: userRecordSchema,
  idKind: 'USR',
  softDelete: false,
  appendOnly: false,
  appendOnlyArrays: [],
  immutableElements: {},
  embeddedArrays: [],
  // @spec IAM-USER-003, IAM-USER-006: email is the only natural key; a name need not be unique.
  naturalKeys: ['email'],
  references: {},
  reads: true,
});

/** Every create and action on users, each requiring `users.manage` (IAM-ADMIN-001). */
const USER_ACTION_NAMES = Object.freeze(['create', 'update', 'deactivate', 'reactivate', 'revokeSessions', 'issueSetupLink', 'issueSetupLinks', 'importCommit']);

/** The permission declarations of IAM's user creates and actions. */
export const USER_PERMISSIONS = Object.freeze(
  USER_ACTION_NAMES.map((name) => Object.freeze({ action: name === 'create' ? USERS_CREATE_ACTION : `users.${name}`, capability: USERS_MANAGE_CAPABILITY })),
);

/**
 * Registers the users collection, its reads, actions and queries.
 * @param {object} platform the iam component's platform object
 * @param {Record<string, Function>} handlers createUser, updateUser, deactivateUser, reactivateUser, revokeSessions,
 *   issueSetupLink, issueSetupLinksItem, accessChangePreview, importPreview, importCommit
 */
// @spec IAM-USER-001, IAM-USER-002, IAM-ADMIN-001, IAM-ADMIN-002, IAM-ADMIN-003, IAM-ADMIN-004, IAM-ADMIN-008, IAM-ADMIN-023, IAM-ADMIN-024, IAM-IMPORT-001
export function registerUserRoutes(platform, handlers) {
  if (typeof handlers?.createUser !== 'function') throw new TypeError('registerUserRoutes needs the createUser handler.');
  platform.collection('users', { ...USERS_COLLECTION_OPTIONS });
  const record = (name, schema, handler) => platform.action({ collection: 'users', name, kind: 'record', schema, handler });
  platform.action({ collection: 'users', name: 'create', kind: 'create', schema: createUserRequestSchema, handler: handlers.createUser });
  record('update', userUpdateSchema, handlers.updateUser);
  record('deactivate', userDeactivateSchema, handlers.deactivateUser);
  record('reactivate', userVersionSchema, handlers.reactivateUser);
  record('revokeSessions', userVersionSchema, handlers.revokeSessions);
  record('issueSetupLink', issueSetupLinkSchema, handlers.issueSetupLink);
  platform.action({ collection: 'users', name: 'issueSetupLinks', kind: 'collection', bulkMode: 'per_item', schema: issueSetupLinksSchema, handler: handlers.issueSetupLinksItem });
  platform.action({ collection: 'users', name: 'importCommit', kind: 'collection', schema: null, handler: handlers.importCommit });
  platform.query({ collection: 'users', name: 'accessChangePreview', schema: accessChangePreviewSchema, handler: handlers.accessChangePreview });
  platform.query({ collection: 'users', name: 'importPreview', schema: null, handler: handlers.importPreview });
  declarePermissions(USER_PERMISSIONS.map((entry) => ({ ...entry })));
}

// ---------------------------------------------------------------------------
// The link endpoints

/** Creates and actions take their input from the body alone (DATA-API-045). */
function refuseQueryString(req) {
  const names = Object.keys(req.query ?? {});
  if (names.length === 0) return;
  const fields = Object.fromEntries(names.map((name) => [`query.${name}`, 'This request takes its input from the body, not the address.']));
  throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some request parameters need attention.', fields });
}

function entryRequest(req, { name, targetId, input }) {
  const actor = req.actor ?? {};
  return {
    collection: 'users',
    name,
    targetId,
    input,
    actorUserId: actor.userId ?? null,
    sessionId: actor.sessionId ?? null,
    provider: actor.provider ?? null,
    requestId: req.requestId,
    idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined,
    headers: req.headers,
    method: req.method,
    path: req.path,
    source: 'user',
  };
}

function send(res, result) {
  for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
  if (result.idempotentReplay || result.body?.meta?.idempotentReplay) res.locals.idempotentReplay = true;
  res.status(result.status).json(result.body);
}

/** The API's bulk items `{ userId, ... }` as DATA's per-item items `{ id, ... }`. */
function toEntryItems(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.items)) return body;
  const items = body.items.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const { userId, ...rest } = item;
    return userId === undefined ? rest : { id: userId, ...rest };
  });
  return { ...body, items };
}

/** A failing path at a per-item `id` reported at the API's `userId`. */
function withApiPaths(error) {
  if (!isAppError(error) || !error.fields) return error;
  error.fields = Object.fromEntries(Object.entries(error.fields).map(([path, message]) => [path.replace(/^items\.(\d+)\.id$/, 'items.$1.userId'), message]));
  return error;
}

/**
 * The link endpoints, ahead of DATA's generic action routes.
 * @param {import('express').Router} router
 * @param {{ actionEntry: { run(request: object): Promise<object> } }} services the route services
 * @param {{ sessionMiddleware: Function, takeIssuedLinks: (requestId: string) => Map<string, object>, canPerform: Function }} deps
 */
// @spec IAM-TOKEN-002, IAM-TOKEN-016, IAM-TOKEN-017, IAM-CRED-017, IAM-ADMIN-001, IAM-TOKEN-033, DATA-IDEM-021
export function userLinkRoutes(router, services, { sessionMiddleware, takeIssuedLinks, canPerform }) {
  router.post('/api/users/:id/actions/issueSetupLink', sessionMiddleware, async (req, res) => {
    try {
      refuseQueryString(req);
      const result = await services.actionEntry.run(entryRequest(req, { name: 'issueSetupLink', targetId: req.params.id, input: req.body }));
      const issued = takeIssuedLinks(req.requestId).get(req.params.id);
      if (issued && !result.idempotentReplay) result.body = { ...result.body, data: { user: result.body.data, ...issued } };
      send(res, result);
    } finally {
      takeIssuedLinks(req.requestId);
    }
  });

  router.post('/api/users/actions/issueSetupLinks', sessionMiddleware, async (req, res) => {
    try {
      refuseQueryString(req);
      if (canPerform(req.actor, 'users.issueSetupLinks', null)) {
        throw new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role or program access does not allow this action.', details: { action: 'users.issueSetupLinks' } });
      }
      let result;
      try {
        result = await services.actionEntry.run(entryRequest(req, { name: 'issueSetupLinks', targetId: undefined, input: toEntryItems(req.body) }));
      } catch (error) {
        throw withApiPaths(error);
      }
      const issued = takeIssuedLinks(req.requestId);
      if (!result.idempotentReplay && Array.isArray(result.body?.data?.results)) {
        const results = result.body.data.results.map((item) => (item.outcome === 'applied' && issued.has(item.id) ? { ...item, ...issued.get(item.id) } : item));
        result.body = { ...result.body, data: { ...result.body.data, results } };
      }
      send(res, result);
    } finally {
      takeIssuedLinks(req.requestId);
    }
  });
}
