// DATA's audit events read (data-platform design: Audit Event Store, Module
// Map, API table; Shared conventions: list bodies, opaque cursors, `limit`
// 1 to 200 with a default of 50).
//
// `auditRoutes(router, services, { canSee })` serves `GET /api/audit-events`
// behind the session (the data component registers it as a session route):
//   - filters `entityType`, `entityId`, `actorUserId`, `programCode`,
//     `action`, `fromIso`, `toIso`, plus `cursor` and `limit`; an unknown
//     parameter or an invalid value is `422 VALIDATION_FAILED` at
//     `query.<name>`;
//   - open to every signed-in user: each event passes IAM's `canSee` for the
//     caller before the page is cut (IAM-VIS-030 gives a non-Administrator
//     only events of entities they can see and no `user.*` event); the
//     `#/audit` screen stays Administrator-only;
//   - `{ data: events newest first by (atIso, id), meta: { storeEpoch,
//     storeRev, nextCursor } }`, the stored events unchanged.
// Test data only: this module holds no record and no PHI.
// @spec DATA-AUDIT-019, DATA-AUDIT-020

import { isIsoInstant } from '../../src/domain/dates.js';
import { AUDIT_COLLECTION, AUDIT_PAGE_FILTERS, queryAuditPage } from '../audit/audit-store.js';
import { listBody, metaFor } from '../http/envelope.js';
import { AppError } from '../http/errors.js';

/** The page size without `limit`, and the largest one (Shared conventions). */
export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 200;

const PARAMS = new Set([...AUDIT_PAGE_FILTERS, 'fromIso', 'toIso', 'cursor', 'limit']);

/** The filters, cursor and limit of one request, every failing parameter at `query.<name>`. */
function parseQuery(query) {
  const fields = {};
  const filters = {};
  let cursor = null;
  let limit = AUDIT_DEFAULT_LIMIT;
  for (const [name, value] of Object.entries(query ?? {})) {
    if (!PARAMS.has(name)) {
      fields[`query.${name}`] = 'This list does not accept this parameter.';
      continue;
    }
    if (typeof value !== 'string' || value === '') {
      fields[`query.${name}`] = 'Give one value.';
      continue;
    }
    if (name === 'limit') {
      const n = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isInteger(n) || n < 1 || n > AUDIT_MAX_LIMIT) fields['query.limit'] = `Use a whole number from 1 to ${AUDIT_MAX_LIMIT}.`;
      else limit = n;
    } else if (name === 'cursor') {
      cursor = value;
    } else if (name === 'fromIso' || name === 'toIso') {
      if (!isIsoInstant(value)) fields[`query.${name}`] = 'Use an ISO 8601 UTC date and time ending in Z.';
      else filters[name] = value;
    } else {
      filters[name] = value;
    }
  }
  if (Object.keys(fields).length > 0) throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields });
  return { filters, cursor, limit };
}

/**
 * @param {import('express').Router} router
 * @param {{ repo: object }} services the route services
 * @param {{ canSee: (actor: object, collection: string, record: object) => boolean }} deps IAM's provided canSee
 */
// @spec DATA-AUDIT-019, DATA-AUDIT-020
export function auditRoutes(router, services, { canSee }) {
  router.get('/api/audit-events', (req, res) => {
    const { filters, cursor, limit } = parseQuery(req.query);
    const { events, nextCursor } = queryAuditPage(services.repo, filters, {
      cursor,
      limit,
      canSee: (event) => canSee(req.actor, AUDIT_COLLECTION, event) === true,
    });
    res.status(200).json(listBody(events, { ...metaFor(services.repo), nextCursor }));
  });
}
