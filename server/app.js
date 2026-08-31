// Express assembly (data-platform design: Module Map `server/app.js`; Check
// order; Module contracts: Session middleware, Standard reads, Query
// handlers, Routes).
//
// Middleware order: request context (with the request log, one line per
// answered request, path without query string), size limit, media type, JSON parse,
// origin, public routes, session (IAM middleware), standard reads, actions,
// queries and the other routes, the not-found handler, the error handler.
// In unavailable mode only GET /api/health answers; every other request is
// 503 STORE_UNAVAILABLE carrying the unavailable-mode message.

import express from 'express';

import { ISO_INSTANT_RE } from '../src/domain/schemas/envelope.js';
import { actionBody, bulkResultsBody, collectionPath, listBody, locationFor, metaFor, readBody } from './http/envelope.js';
import { AppError, errorHandler, isAppError } from './http/errors.js';
import { originCheck } from './http/origin.js';
import { bodyLimit, BODY_LIMIT_BYTES, parseJson, requestContext, requireJson } from './http/request-context.js';
import { validateRequest } from './http/validate.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const STANDARD_LIST_PARAMS = new Set(['ids', 'cursor', 'limit', 'includeDeleted', 'fromIso', 'toIso']);
const CURSOR_PREFIX = 'c1.';

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

function notFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
}

function routeNotFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'There is nothing at this address.' });
}

/**
 * The 503 of unavailable mode. It carries the unavailable-mode message with
 * every file path left out (`unavailable.message`); the path-bearing reason
 * stays in GET /api/health and the log.
 * @spec DATA-START-012, DATA-ERR-025, DATA-API-030, DATA-ERR-004
 */
function unavailableError(unavailable) {
  return new AppError({
    code: 'STORE_UNAVAILABLE',
    status: 503,
    message: unavailable.message ?? 'The data store is not available. Stop the server and check the store named in GET /api/health.',
    details: { reason: unavailable.reasonKey ?? 'unavailable' },
  });
}

/** Wraps an async route handler so a rejection reaches the error handler. */
function handle(fn) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
  };
}

function isIsoInstant(value) {
  return typeof value === 'string' && ISO_INSTANT_RE.test(value) && !Number.isNaN(Date.parse(value));
}

function encodeCursor(offset) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

function decodeCursor(text) {
  if (typeof text !== 'string' || !text.startsWith(CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(text.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (parsed && Number.isSafeInteger(parsed.o) && parsed.o >= 0) return parsed.o;
  } catch {
    // Not a cursor this server issued.
  }
  return null;
}

/** A query parameter as one string (repeated parameters are joined like a comma list). */
function paramText(value) {
  if (Array.isArray(value)) return value.map(String).join(',');
  if (value === undefined || value === null) return undefined;
  return String(value);
}

function topLevelFields(schema) {
  const shape = schema?.shape;
  return shape && typeof shape === 'object' ? Object.keys(shape) : [];
}

function scopeMatches(scope, record) {
  if (!scope || typeof scope !== 'object') return true;
  if (Array.isArray(scope.programCodes)) {
    if (record.programCode != null && !scope.programCodes.includes(record.programCode)) return false;
  }
  return true;
}

/**
 * Builds the Express app.
 * @param {{
 *   config: object,
 *   registry: ReturnType<typeof import('./registry.js').createRegistry>,
 *   repo: object | null,
 *   actionEntry: { run(request: object): Promise<object> } | null,
 *   health: object,
 *   live: object | null,
 *   logger: object,
 *   iam?: { sessionMiddleware: Function, canSee: Function, project: Function, scopeFilter: Function },
 *   services?: object,
 *   clock?: { nowIso(): string, nowMs(): number },
 *   unavailable?: { reason: string, message?: string, reasonKey?: string } | null,
 *   onRequestFinished?: (info: { req: object, res: object, error: unknown }) => void,
 * }} options
 */
// @spec DATA-CHECK-001, DATA-CHECK-002, DATA-API-001, DATA-API-002, DATA-API-003, DATA-API-004, DATA-API-005, DATA-API-006, DATA-API-007, DATA-API-010, DATA-API-014, DATA-API-015, DATA-API-016, DATA-API-017, DATA-API-018, DATA-API-029, DATA-API-033, DATA-API-034, DATA-API-035, DATA-API-036, DATA-API-038, DATA-START-011, DATA-START-012
export function createApp({
  config,
  registry,
  repo,
  actionEntry,
  health,
  live,
  logger,
  iam = null,
  services = {},
  clock = null,
  unavailable = null,
  onRequestFinished = null,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  // Behind a TLS proxy: the client address and protocol from that many X-Forwarded-* hops (DATA-DEPLOY-003).
  app.set('trust proxy', config.trustProxy > 0 ? config.trustProxy : false);

  app.use(requestContext({ clock: clock ?? undefined }));
  app.use((req, res, next) => {
    res.on('finish', () => {
      logRequest(logger, req, res);
      try {
        onRequestFinished?.({ req, res, error: res.locals.error ?? null });
      } catch (error) {
        logger?.warn?.('A request observer failed.', { requestId: req.requestId, details: { message: String(error?.message ?? error) } });
      }
    });
    next();
  });

  // The built client, before the store check so the sign-in page loads in unavailable mode too.
  if (config.staticDir) app.use(builtClient(config.staticDir));

  if (unavailable) {
    // Unavailable mode: health answers, everything else is 503 (DATA-START-011, DATA-START-012).
    app.get('/api/health', (req, res) => {
      res.status(200).json(health.publicView());
    });
    app.use((req, res, next) => next(unavailableError(unavailable)));
    app.use(recordingErrorHandler(logger));
    return app;
  }

  // Check order steps 1 to 4.
  app.use(bodyLimit(BODY_LIMIT_BYTES));
  app.use(requireJson());
  app.use(parseJson());
  app.use(originCheck(config.allowedOrigins));

  const routeServices = { ...services, repo, actionEntry, health, live, config, clock, logger };

  // Public routes: after the origin check, before the session.
  for (const entry of registry.routeBuilders().filter((e) => e.public)) {
    const router = express.Router();
    entry.build(router, routeServices);
    app.use(router);
  }

  // Step 5: the session (IAM).
  if (!iam?.sessionMiddleware) throw new Error('createApp needs IAM sessionMiddleware.');
  app.use((req, res, next) => iam.sessionMiddleware(req, res, next));

  app.use(standardReads({ registry, repo, iam, clock }));
  app.use(actionsAndQueries({ registry, repo, actionEntry, clock }));

  for (const entry of registry.routeBuilders().filter((e) => !e.public)) {
    const router = express.Router();
    entry.build(router, routeServices);
    app.use(router);
  }

  app.use((req, res, next) => next(routeNotFound()));
  app.use(recordingErrorHandler(logger));
  return app;
}

/** A request path with its query string (and any fragment) removed. */
function pathWithoutQuery(url) {
  const text = String(url ?? '');
  const cut = text.search(/[?#]/);
  return cut === -1 ? text : text.slice(0, cut);
}

/**
 * The request log: one info line per answered request, carrying the request
 * ID, the method, the path without its query string and the status. Query
 * strings can hold search terms such as an MRN, so they are never logged.
 * @spec IAM-MRN-026
 */
/**
 * Serves the built client outside /api/ (DATA-DEPLOY-001): `/` is index.html, sent
 * no-cache; hashed files under assets/ are cached for a year (DATA-DEPLOY-002).
 */
// @spec DATA-DEPLOY-001, DATA-DEPLOY-002
function builtClient(dir) {
  const serve = express.static(dir, {
    index: 'index.html',
    etag: true,
    setHeaders(res, filePath) {
      const assets = /[\\/]assets[\\/]/.test(filePath);
      res.setHeader('Cache-Control', assets ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path === '/api' || req.path.startsWith('/api/')) return next();
    return serve(req, res, next);
  };
}

function logRequest(logger, req, res) {
  const path = pathWithoutQuery(req.originalUrl ?? req.url);
  logger?.info?.(`${req.method} ${path} ${res.statusCode}`, {
    requestId: req.requestId,
    details: { method: req.method, path, status: res.statusCode },
  });
}

/** The shared error handler, remembering the error for the request observer. */
function recordingErrorHandler(logger) {
  const send = errorHandler({ logger });
  // Express recognizes error handlers by their four parameters.
  // eslint-disable-next-line no-unused-vars
  return function datumlineErrors(error, req, res, next) {
    res.locals.error = error;
    if (isAppError(error) && error.code === 'STORE_UNAVAILABLE') res.locals.errorCode = error.code;
    return send(error, req, res, next);
  };
}

// ---------------------------------------------------------------------------
// Standard reads (Module contracts: Standard reads)

function standardReads({ registry, repo, iam, clock }) {
  const router = express.Router();
  for (const entry of registry.collections().filter((c) => c.reads)) {
    const path = `/api/${collectionPath(entry.name)}`;
    const reader = { entry, repo, iam, registry, clock };
    router.get(path, handle((req, res) => listCollection(req, res, reader)));
    router.get(`${path}/:id`, handle((req, res) => readOne(req, res, reader)));
  }
  return router;
}

function project(iam, collection, record, actor) {
  return iam.project(collection, record, actor, {});
}

function canSee(iam, actor, collection, record) {
  return Boolean(record) && iam.canSee(actor, collection, record) === true;
}

/**
 * The read context of one request: the committed read view, the reader and
 * the server clock's instant at response time, for the collection's
 * `decorate` (Registration options: `decorate`).
 */
function readContext(req, { repo, clock }) {
  return {
    actor: req.actor,
    view: Object.freeze({ get: (collection, id) => repo.get(collection, id), list: (collection, q = {}) => repo.list(collection, q) }),
    now: clock?.nowIso?.() ?? new Date().toISOString(),
  };
}

/** A visible record as the standard reads return it: defaults, section defaults, iam.project, then decorate. */
// @spec DATA-API-039, DATA-API-041
function responseRecord(stored, { entry, iam }, context) {
  const projected = project(iam, entry.name, stored, context.actor);
  if (projected == null || !entry.decorate) return projected;
  return entry.decorate(projected, { stored, ...context });
}

// @spec DATA-API-002, DATA-STORE-016, DATA-API-039
async function readOne(req, res, reader) {
  const { entry, repo, iam, registry } = reader;
  const actor = req.actor;
  const record = await repo.get(entry.name, req.params.id);
  if (!canSee(iam, actor, entry.name, record)) throw notFound();
  const data = responseRecord(registry.withReadDefaults(entry.name, record), reader, readContext(req, reader));
  res.status(200).json(readBody(data, metaFor(repo)));
}

function splitValues(value) {
  return (value ?? '').split(',').map((s) => s.trim());
}

function parseListQuery(query, entry) {
  const fields = {};
  const fieldNames = new Set(topLevelFields(entry.schema));
  const arrayFilters = entry.filters ?? {};
  const out = { ids: null, offset: 0, limit: DEFAULT_LIMIT, includeDeleted: false, fromMs: null, toMs: null, filters: [], arrayFilters: [] };

  for (const [name, raw] of Object.entries(query ?? {})) {
    const value = paramText(raw);
    if (STANDARD_LIST_PARAMS.has(name)) {
      if (name === 'ids') {
        const ids = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        if (ids.length === 0) fields['query.ids'] = 'List one or more IDs, separated by commas.';
        else out.ids = ids;
      } else if (name === 'cursor') {
        const offset = decodeCursor(value);
        if (offset === null) fields['query.cursor'] = 'Use the nextCursor value from the previous page.';
        else out.offset = offset;
      } else if (name === 'limit') {
        const n = /^\d+$/.test(value ?? '') ? Number(value) : NaN;
        if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) fields['query.limit'] = `Use a whole number from 1 to ${MAX_LIMIT}.`;
        else out.limit = n;
      } else if (name === 'includeDeleted') {
        if (value === 'true') out.includeDeleted = true;
        else if (value === 'false') out.includeDeleted = false;
        else fields['query.includeDeleted'] = 'Use true or false.';
      } else if (name === 'fromIso' || name === 'toIso') {
        if (!isIsoInstant(value)) fields[`query.${name}`] = 'Use an ISO 8601 UTC date and time ending in Z.';
        else out[name === 'fromIso' ? 'fromMs' : 'toMs'] = Date.parse(value);
      }
    } else if (Object.hasOwn(arrayFilters, name)) {
      const values = splitValues(value).filter(Boolean);
      if (values.length === 0) fields[`query.${name}`] = 'List one or more values, separated by commas.';
      else out.arrayFilters.push({ field: arrayFilters[name].arrayField, values: new Set(values) });
    } else if (fieldNames.has(name)) {
      const values = splitValues(value).filter(Boolean);
      if (values.length === 0) fields[`query.${name}`] = 'List one or more values, separated by commas.';
      else out.filters.push({ field: name, values: new Set(values) });
    } else {
      fields[`query.${name}`] = 'This list does not accept this parameter.';
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields });
  }
  return out;
}

function fieldText(value) {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function matchesFilters(record, parsed, timeField) {
  for (const { field, values } of parsed.filters) {
    if (!values.has(fieldText(record[field]))) return false;
  }
  if (parsed.fromMs !== null || parsed.toMs !== null) {
    const ms = Date.parse(record[timeField]);
    if (Number.isNaN(ms)) return false;
    if (parsed.fromMs !== null && ms < parsed.fromMs) return false;
    if (parsed.toMs !== null && ms >= parsed.toMs) return false;
  }
  return true;
}

/** Array filters match the array the caller receives: after iam.project trims it (Registration options: `filters`). */
// @spec DATA-API-040
function matchesArrayFilters(projected, parsed) {
  return parsed.arrayFilters.every(({ field, values }) => Array.isArray(projected?.[field]) && projected[field].some((v) => values.has(v)));
}

// @spec DATA-API-001, DATA-API-003, DATA-API-014, DATA-API-015, DATA-API-016, DATA-API-017, DATA-API-018, DATA-API-020, DATA-API-021, DATA-API-034, DATA-API-035, DATA-API-039, DATA-API-044, DATA-STORE-015, IAM-APPLY-001
async function listCollection(req, res, reader) {
  const { entry, repo, iam, registry } = reader;
  const actor = req.actor;
  const collection = entry.name;
  const parsed = parseListQuery(req.query, entry);
  const meta = metaFor(repo);
  const context = readContext(req, reader);
  const read = (record) => responseRecord(registry.withReadDefaults(collection, record), reader, context);

  if (parsed.ids) {
    const data = [];
    const missing = [];
    for (const id of parsed.ids) {
      const record = await repo.get(collection, id);
      if (canSee(iam, actor, collection, record)) {
        data.push(read(record));
      } else {
        missing.push(id);
      }
    }
    res.status(200).json(listBody(data, { ...meta, nextCursor: null, missing }));
    return;
  }

  const scope = (await iam.scopeFilter(actor, collection)) ?? {};
  const records = toArray(await repo.list(collection, { ...scope, includeDeleted: true }));
  const visible = records.filter(
    (record) =>
      (parsed.includeDeleted || !record.deleted) &&
      scopeMatches(scope, record) &&
      canSee(iam, actor, collection, record) &&
      matchesFilters(record, parsed, entry.timeField ?? 'createdAtIso') &&
      (parsed.arrayFilters.length === 0 || matchesArrayFilters(project(iam, collection, record, actor), parsed)),
  );
  const page = visible.slice(parsed.offset, parsed.offset + parsed.limit);
  const nextOffset = parsed.offset + parsed.limit;
  const nextCursor = nextOffset < visible.length ? encodeCursor(nextOffset) : null;
  res.status(200).json(listBody(page.map(read), { ...meta, nextCursor }));
}

// ---------------------------------------------------------------------------
// Creates, actions and queries (Endpoint style)

function actionsAndQueries({ registry, repo, actionEntry, clock }) {
  const router = express.Router();
  const byPath = new Map();
  for (const action of registry.actions()) {
    const path = collectionPath(action.collection);
    if (!byPath.has(path)) byPath.set(path, action.collection);
  }
  for (const query of registry.queries()) {
    const path = collectionPath(query.collection);
    if (!byPath.has(path)) byPath.set(path, query.collection);
  }

  for (const [path, collection] of byPath) {
    const create = registry.actionFor(collection, 'create');
    if (create && create.kind === 'create') {
      router.post(`/api/${path}`, handle((req, res) => runAction(req, res, { actionEntry, action: create, targetId: undefined })));
    }
    router.post(
      `/api/${path}/actions/:name`,
      handle((req, res, next) => {
        const action = registry.actionFor(collection, req.params.name);
        if (!action || action.kind !== 'collection') return next(routeNotFound());
        return runAction(req, res, { actionEntry, action, targetId: undefined });
      }),
    );
    router.post(
      `/api/${path}/queries/:name`,
      handle((req, res, next) => {
        const query = registry.queryFor(collection, req.params.name);
        if (!query) return next(routeNotFound());
        return runQuery(req, res, { query, repo, clock });
      }),
    );
    router.post(
      `/api/${path}/:id/actions/:name`,
      handle((req, res, next) => {
        const action = registry.actionFor(collection, req.params.name);
        if (!action || action.kind !== 'record') return next(routeNotFound());
        return runAction(req, res, { actionEntry, action, targetId: req.params.id });
      }),
    );
  }
  return router;
}

/**
 * Creates, actions and queries take their input from the body alone: every
 * query-string parameter is refused before the action entry or the handler.
 */
// @spec DATA-API-045
function refuseQueryString(req) {
  const names = Object.keys(req.query ?? {});
  if (names.length === 0) return;
  const fields = Object.fromEntries(names.map((name) => [`query.${name}`, 'This request takes its input from the body, not the address.']));
  throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some request parameters need attention.', fields });
}

/**
 * Hands a create or action to the shared action entry and sends its result.
 */
// @spec DATA-API-004, DATA-API-005, DATA-API-006, DATA-API-022, DATA-API-023
async function runAction(req, res, { actionEntry, action, targetId }) {
  refuseQueryString(req);
  const actor = req.actor ?? {};
  const result = await actionEntry.run({
    collection: action.collection,
    name: action.name,
    targetId,
    input: req.body,
    actorUserId: actor.userId ?? null,
    sessionId: actor.sessionId ?? null,
    provider: actor.provider ?? null,
    requestId: req.requestId,
    idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined,
    headers: req.headers,
    method: req.method,
    path: req.path,
    source: 'user',
  });
  sendActionResult(res, result, action);
}

function sendActionResult(res, result, action) {
  if (result && typeof result.status === 'number' && 'body' in result) {
    for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
    if (result.status === 201 && !res.getHeader('Location')) {
      const id = result.body?.data?.id;
      if (id) res.setHeader('Location', locationFor(action.collection, id));
    }
    if (result.idempotentReplay || result.body?.meta?.idempotentReplay) res.locals.idempotentReplay = true;
    res.status(result.status).json(result.body);
    return;
  }
  // A result given as body parts.
  const isBulk = Array.isArray(result?.results) || Array.isArray(result?.data?.results);
  const body = isBulk ? bulkResultsBody({ results: result.results ?? result.data.results, meta: result.meta }) : actionBody(result);
  const status = result?.status ?? (action.kind === 'create' ? 201 : 200);
  if (status === 201 && body.data?.id) res.setHeader('Location', locationFor(action.collection, body.data.id));
  if (body.meta?.idempotentReplay) res.locals.idempotentReplay = true;
  res.status(status).json(body);
}

/** Runs a read-only query over the committed snapshot (Module contracts: Query handlers). */
// @spec DATA-API-007, DATA-API-043
async function runQuery(req, res, { query, repo, clock }) {
  refuseQueryString(req);
  const checked = validateRequest({ body: query.schema }, { body: req.body });
  if (!checked.ok) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields: checked.fields });
  }
  const view = Object.freeze({
    get: (collection, id) => repo.get(collection, id),
    list: (collection, q = {}) => repo.list(collection, q),
    now: clock.nowIso(),
    // The store's epoch, for a value that must not match across stores (MDATA-IMPORT-009's previewToken).
    storeEpoch: repo.storeEpoch(),
  });
  // A handler may add meta keys; storeEpoch and storeRev are always DATA's own.
  const meta = {};
  // @spec DATA-API-046
  const data = await query.handler(view, { input: checked.value.body, actor: req.actor, meta, requestId: req.requestId });
  res.status(200).json({ data, meta: { ...meta, ...metaFor(repo) } });
}
