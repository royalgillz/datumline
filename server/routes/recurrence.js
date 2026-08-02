// RECUR's own read routes (recurrence design: Human Actions and API,
// Allowed actions, Care Navigator context strip; Code modules, Registration:
// both collections have no standard reads, because `allowedActions` and the
// `active` filter are computed from RECUR's rules, not stored fields).
//
//   GET /api/recurrence-cases?programCode=&status=&active=&requiredActionKey=&careNavigatorId=&flagCode=&ids=&cursor=&limit=
//   GET /api/recurrence-cases/:id
//   GET /api/recurrence-policies?programCode=&ids=&cursor=&limit=
//
// DATA's list conventions for standard reads apply: `ids` returns the visible
// named records in the order named with the rest in `meta.missing`; `cursor`
// and `limit` (1 to 200, default 50) page the visible set in stored order,
// except that cases are listed by last update, newest first, then by ID;
// an unknown parameter or an invalid value is 422 VALIDATION_FAILED at
// `query.<name>`. IAM's `scopeFilter` and `canSee` decide the visible set
// before pagination, so a role with no visibility reads an empty list and a
// 404 from a single read; IAM's `project` shapes each record. Each case
// carries `allowedActions` for the reader, from the same rule the actions run,
// and `policyRevision` (`thresholds`, `criticalOverride`, `lookbackDays` of
// the policy revision the case records), read from the stored policy and
// never stored on the case.
// Test data only: this module holds no record and no PHI.

import { CASE_STATUSES, isActiveCase, TIER_KEYS } from '../../src/domain/recurrence.js';
// decorateCase is a function declaration, so the import cycle with the component is safe.
import { decorateCase } from '../components/recur.js';
import { listBody, metaFor, readBody } from '../http/envelope.js';
import { AppError } from '../http/errors.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
// DATA's cursor format (server/app.js), so a client pages every list alike.
const CURSOR_PREFIX = 'c1.';

const CASE_FILTERS = Object.freeze({
  programCode: null,
  status: CASE_STATUSES,
  requiredActionKey: TIER_KEYS,
  careNavigatorId: null,
  flagCode: null,
});

function handle(fn) {
  return (req, res, next) => {
    try {
      fn(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function notFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
}

/** The values of a query parameter, given as a comma list or repeated. */
function values(raw) {
  return (Array.isArray(raw) ? raw : [raw])
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim())
    .filter(Boolean);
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

function encodeCursor(offset) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

/**
 * Parses a list query: `ids`, `cursor`, `limit`, DATA's `includeDeleted`
 * (accepted and ignored: no recurrence record is soft-deleted), and the named
 * `filters` (null: any value; an array: the enumerated keys), plus `active`
 * when `withActive`. Every failing parameter is reported at `query.<name>`.
 */
function parseQuery(query, filters, { withActive = false } = {}) {
  const out = { ids: null, offset: 0, limit: DEFAULT_LIMIT, active: null, filters: {} };
  const fields = {};
  for (const [name, raw] of Object.entries(query ?? {})) {
    const list = values(raw);
    if (name === 'ids') {
      if (list.length === 0) fields['query.ids'] = 'List one or more IDs, separated by commas.';
      else out.ids = list;
    } else if (name === 'cursor') {
      const offset = decodeCursor(Array.isArray(raw) ? raw.join(',') : raw);
      if (offset === null) fields['query.cursor'] = 'Use the nextCursor value from the previous page.';
      else out.offset = offset;
    } else if (name === 'limit') {
      const text = Array.isArray(raw) ? raw.join(',') : String(raw);
      const n = /^\d+$/.test(text) ? Number(text) : NaN;
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) fields['query.limit'] = `Use a whole number from 1 to ${MAX_LIMIT}.`;
      else out.limit = n;
    } else if (name === 'includeDeleted') {
      if (!(list.length === 1 && (list[0] === 'true' || list[0] === 'false'))) fields['query.includeDeleted'] = 'Use true or false.';
    } else if (name === 'active' && withActive) {
      if (list.length === 1 && (list[0] === 'true' || list[0] === 'false')) out.active = list[0] === 'true';
      else fields['query.active'] = 'Use true or false.';
    } else if (Object.hasOwn(filters, name)) {
      const allowed = filters[name];
      if (list.length === 0 || (allowed && list.some((value) => !allowed.includes(value)))) {
        fields[`query.${name}`] = allowed ? `Use one or more of: ${allowed.join(', ')}.` : 'Give one or more values, separated by commas.';
      } else out.filters[name] = new Set(list);
    } else {
      fields[`query.${name}`] = 'This list does not accept this parameter.';
    }
  }
  if (Object.keys(fields).length > 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields });
  }
  return out;
}

/**
 * The case list order: the envelope's `updatedAtIso`, newest first, then ID,
 * so an offset cursor keeps one total order across pages.
 * @spec RECUR-API-029
 */
function byLastUpdate(a, b) {
  if (a.updatedAtIso !== b.updatedAtIso) return a.updatedAtIso < b.updatedAtIso ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Builds RECUR's read routes.
 * @param {import('express').Router} router
 * @param {{ repo: object, use(name: string): Function }} services
 */
// @spec RECUR-API-001, RECUR-API-002, RECUR-API-003, RECUR-API-010, RECUR-API-011, RECUR-API-013, RECUR-API-024, RECUR-API-026
// @spec RECUR-VIS-001, RECUR-VIS-002, RECUR-VIS-007, RECUR-ERR-003, RECUR-ERR-004, RECUR-ERR-005, RECUR-TIER-003, RECUR-CASE-037, RECUR-CORE-021
// @spec RECUR-API-027, RECUR-API-028
export function recurrenceRoutes(router, services) {
  const { repo } = services;
  const iam = (name) => services.use(`iam.${name}`);
  const canSee = (actor, collection, record) => Boolean(record) && iam('canSee')(actor, collection, record) === true;

  const view = Object.freeze({ get: (collection, id) => repo.get(collection, id) });

  /** The record as the reader may see it; a case goes through the same `decorate` as an action response (RECUR-API-028). */
  const shape = (actor, collection, record) => {
    const projected = iam('project')(collection, record, actor, {});
    return collection === 'recurrenceCases' ? decorateCase(projected, { stored: record, actor, view }) : projected;
  };

  /** One list read: ids, or the visible set filtered by `keep`, put in `order` when given, then paged. */
  function sendList(req, res, collection, parsed, keep, order = null) {
    const actor = req.actor;
    const meta = metaFor(repo);
    if (parsed.ids) {
      const data = [];
      const missing = [];
      for (const id of parsed.ids) {
        const record = repo.get(collection, id);
        if (canSee(actor, collection, record)) data.push(shape(actor, collection, record));
        else missing.push(id);
      }
      res.status(200).json(listBody(data, { ...meta, nextCursor: null, missing }));
      return;
    }
    const scope = iam('scopeFilter')(actor, collection) ?? {};
    const visible = repo.list(collection, { ...scope, includeDeleted: true }).filter((record) => canSee(actor, collection, record) && keep(record));
    if (order) visible.sort(order);
    const page = visible.slice(parsed.offset, parsed.offset + parsed.limit);
    const nextOffset = parsed.offset + parsed.limit;
    const nextCursor = nextOffset < visible.length ? encodeCursor(nextOffset) : null;
    res.status(200).json(listBody(page.map((record) => shape(actor, collection, record)), { ...meta, nextCursor }));
  }

  router.get(
    '/api/recurrence-cases',
    handle((req, res) => {
      const parsed = parseQuery(req.query, CASE_FILTERS, { withActive: true });
      const keep = (record) =>
        Object.entries(parsed.filters).every(([name, wanted]) => wanted.has(String(record[name]))) &&
        (parsed.active === null || isActiveCase(record.status) === parsed.active);
      sendList(req, res, 'recurrenceCases', parsed, keep, byLastUpdate);
    }),
  );

  router.get(
    '/api/recurrence-cases/:id',
    handle((req, res) => {
      const record = repo.get('recurrenceCases', req.params.id);
      if (!canSee(req.actor, 'recurrenceCases', record)) throw notFound();
      res.status(200).json(readBody(shape(req.actor, 'recurrenceCases', record), metaFor(repo)));
    }),
  );

  // The organization default stays in every reader's list, a programCode filter included.
  router.get(
    '/api/recurrence-policies',
    handle((req, res) => {
      const parsed = parseQuery(req.query, { programCode: null });
      const programCodes = parsed.filters.programCode ?? null;
      sendList(req, res, 'recurrencePolicies', parsed, (record) => record.programCode === null || programCodes === null || programCodes.has(record.programCode));
    }),
  );

  return router;
}
