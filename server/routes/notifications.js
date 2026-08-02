// NOTIF's read routes (notifications design: Read API, Deep Links; decision
// N6 of the slice-2 decisions: the slice-3 notifications route file).
//
//   GET /api/notifications        the caller's notifications, newest first
//   GET /api/notifications?ids=   the caller's named records, `meta.missing` for the rest
//   GET /api/notifications/:id    the caller's record, or 404; it takes no parameter
//
// The recipient is always the session user. Parameters: `unread`
// (`true`|`false`), `category` and `priority` (comma-separated keys, any one
// matches), `cursor`, `limit` (1 to 200, default 50) and `ids`. Any other
// parameter, `recipientUserId` included, is `422 VALIDATION_FAILED` at
// `query.<name>`, every failing parameter listed at once. The cursor encodes
// the last `(createdAtIso, id)` pair of the page, so items sharing a
// timestamp are never skipped or repeated. Every returned notification
// carries the derived `linkAvailable` flag.
// Test data only: this module holds no record and no PHI.

import { NOTIFICATION_CATEGORIES, NOTIFICATION_PRIORITIES } from '../../src/domain/notificationRules.js';
import { listBody, metaFor, readBody } from '../http/envelope.js';
import { AppError } from '../http/errors.js';
import { createNotificationReads } from '../services/notifications/read.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const CURSOR_PREFIX = 'n1.';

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

const text = (raw) => (Array.isArray(raw) ? raw.map(String).join(',') : raw === undefined || raw === null ? '' : String(raw));

function encodeCursor(n) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify([n.createdAtIso, n.id]), 'utf8').toString('base64url');
}

/** The `(createdAtIso, id)` pair a cursor carries, or null when it is not one this route issued. */
function decodeCursor(value) {
  if (!value.startsWith(CURSOR_PREFIX)) return null;
  try {
    const pair = JSON.parse(Buffer.from(value.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (Array.isArray(pair) && pair.length === 2 && pair.every((s) => typeof s === 'string' && s.length > 0)) return { createdAtIso: pair[0], id: pair[1] };
  } catch {
    // Not a cursor this route issued.
  }
  return null;
}

/** A comma-separated list of keys, every one in `allowed`; null when any is not. */
function keySet(value, allowed) {
  const keys = value.split(',').map((s) => s.trim());
  return keys.every((k) => allowed.includes(k)) ? new Set(keys) : null;
}

/** @spec NOTIF-API-001, NOTIF-API-003, NOTIF-API-004, NOTIF-ERR-007 */
function parseQuery(query) {
  const fields = {};
  const out = { ids: null, unread: null, categories: null, priorities: null, after: null, limit: DEFAULT_LIMIT };
  for (const [name, raw] of Object.entries(query ?? {})) {
    const value = text(raw);
    if (name === 'ids') {
      const ids = value.split(',').map((s) => s.trim()).filter(Boolean);
      if (ids.length === 0) fields['query.ids'] = 'List one or more IDs, separated by commas.';
      else out.ids = ids;
    } else if (name === 'unread') {
      if (value === 'true' || value === 'false') out.unread = value === 'true';
      else fields['query.unread'] = 'Use true or false.';
    } else if (name === 'category') {
      out.categories = keySet(value, NOTIFICATION_CATEGORIES);
      if (!out.categories) fields['query.category'] = `Use one or more of: ${NOTIFICATION_CATEGORIES.join(', ')}.`;
    } else if (name === 'priority') {
      out.priorities = keySet(value, NOTIFICATION_PRIORITIES);
      if (!out.priorities) fields['query.priority'] = `Use one or more of: ${NOTIFICATION_PRIORITIES.join(', ')}.`;
    } else if (name === 'cursor') {
      out.after = decodeCursor(value);
      if (!out.after) fields['query.cursor'] = 'Use the nextCursor value from the previous page.';
    } else if (name === 'limit') {
      const n = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) fields['query.limit'] = `Use a whole number from 1 to ${MAX_LIMIT}.`;
      else out.limit = n;
    } else {
      fields[`query.${name}`] = 'This list does not accept this parameter.';
    }
  }
  if (Object.keys(fields).length > 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields });
  }
  return out;
}

/** The record read takes no query parameter: each one, `recipientUserId` included, is refused at `query.<name>`. */
// @spec NOTIF-API-001
function refuseQuery(query) {
  const fields = Object.fromEntries(Object.keys(query ?? {}).map((name) => [`query.${name}`, 'This read does not accept this parameter.']));
  if (Object.keys(fields).length > 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some read parameters need attention.', fields });
  }
}

/** Strictly after the cursor pair in `(createdAtIso, id)` descending order. */
function isAfter(n, after) {
  return n.createdAtIso < after.createdAtIso || (n.createdAtIso === after.createdAtIso && n.id < after.id);
}

/**
 * Builds NOTIF's read routes.
 * @param {import('express').Router} router
 * @param {{ repo: object, use(name: string): Function }} services
 */
// @spec NOTIF-API-001, NOTIF-API-002, NOTIF-API-003, NOTIF-API-004, NOTIF-API-005, NOTIF-API-006, NOTIF-API-007, NOTIF-API-008, NOTIF-API-020, NOTIF-ERR-007, NOTIF-LINK-013
export function routes(router, services) {
  const { repo } = services;
  const canSee = services.use('iam.canSee');
  const reads = createNotificationReads({ canSee, project: services.use('iam.project'), scopeFilter: services.use('iam.scopeFilter') });
  const own = (actor, record) => Boolean(record) && canSee(actor, 'notifications', record, repo) === true;

  router.get(
    '/api/notifications/:id',
    handle((req, res) => {
      refuseQuery(req.query);
      const record = repo.get('notifications', req.params.id);
      if (!own(req.actor, record)) throw notFound();
      res.status(200).json(readBody(reads.present(record, req.actor, repo), metaFor(repo)));
    }),
  );

  router.get(
    '/api/notifications',
    handle((req, res) => {
      const actor = req.actor;
      const meta = metaFor(repo);
      const q = parseQuery(req.query);

      if (q.ids) {
        const data = [];
        const missing = [];
        for (const id of q.ids) {
          const record = repo.get('notifications', id);
          if (own(actor, record)) data.push(reads.present(record, actor, repo));
          else missing.push(id);
        }
        res.status(200).json(listBody(data, { ...meta, nextCursor: null, missing }));
        return;
      }

      const matching = reads
        .ownNotifications(repo, actor)
        .filter(
          (n) =>
            (q.unread === null || (n.readAtIso === null) === q.unread) &&
            (q.categories === null || q.categories.has(n.category)) &&
            (q.priorities === null || q.priorities.has(n.priority)) &&
            (q.after === null || isAfter(n, q.after)),
        );
      const page = matching.slice(0, q.limit);
      const nextCursor = matching.length > q.limit ? encodeCursor(page.at(-1)) : null;
      res.status(200).json(listBody(page.map((n) => reads.present(n, actor, repo)), { ...meta, nextCursor }));
    }),
  );
}
