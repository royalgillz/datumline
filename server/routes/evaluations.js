// EVAL's read routes (evaluation-workflow design: Endpoints, Visibility;
// reporting design: All Evaluations List and Filters; decisions G29, G44).
//
//   GET /api/evaluations/:id   the record projection for the reader
//   GET /api/evaluations       EvaluationSummary rows
//
// The list keeps DATA's list conventions (`ids` with `meta.missing`,
// `cursor`, `limit` 1 to 200 default 50, 422 VALIDATION_FAILED at
// `query.<name>`) and parses every other parameter with RPT's
// `decodeEvaluationFilter`, then pages the rows of the one list pipeline,
// `listEvaluationRows` (server/services/evaluations/list.js), which the
// evaluations export also reads. A cursor carries the offset, a fingerprint of the sort and
// filter, and the store epoch, so one issued for another sort, filter or
// epoch is refused at `query.cursor`.
// Test data only: this module holds no record and no PHI.
import { createHash } from 'node:crypto';

import { decodeEvaluationFilter, encodeEvaluationFilter } from '../../src/domain/evaluationFilter.js';
import { listBody, metaFor, readBody } from '../http/envelope.js';
import { AppError } from '../http/errors.js';
import { DEFAULT_SORT, listEvaluationRows } from '../services/evaluations/list.js';
import { evaluationProjection, evaluationSummary } from '../services/evaluations/read.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const CURSOR_PREFIX = 'c1.';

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

function invalid(fields) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields });
}

const text = (raw) => (Array.isArray(raw) ? raw.map(String).join(',') : raw === undefined || raw === null ? '' : String(raw));

/** The sort and filter a cursor is bound to, hashed so no filter value (an MRN in `q`) travels in the URL. */
function fingerprint(filter) {
  const { includeDeleted, ...rest } = filter;
  const encoded = encodeEvaluationFilter({ ...rest, includeDeleted: includeDeleted ?? false, sort: filter.sort ?? DEFAULT_SORT });
  const canonical = Object.keys(encoded)
    .sort()
    .map((key) => `${key}=${encoded[key]}`)
    .join('&');
  return createHash('sha256').update(canonical).digest('base64url').slice(0, 22);
}

function encodeCursor(offset, binding) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ o: offset, ...binding }), 'utf8').toString('base64url');
}

function decodeCursor(value, binding) {
  if (!value.startsWith(CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (parsed && Number.isSafeInteger(parsed.o) && parsed.o >= 0 && parsed.f === binding.f && parsed.e === binding.e) return parsed.o;
  } catch {
    // Not a cursor this route issued.
  }
  return null;
}

/** The list query: DATA's paging parameters, and the rest through `decodeEvaluationFilter`. */
// @spec EVAL-API-010, RPT-LIST-006, RPT-LIST-027, RPT-LIST-028, RPT-LIST-029, RPT-LIST-048
function parseQuery(query, storeEpoch, meUserId) {
  const fields = {};
  const rest = {};
  let ids = null;
  let limit = DEFAULT_LIMIT;
  let cursor = null;
  for (const [name, raw] of Object.entries(query ?? {})) {
    const value = text(raw);
    if (name === 'ids') {
      ids = value.split(',').map((s) => s.trim()).filter(Boolean);
      if (ids.length === 0) fields['query.ids'] = 'List one or more IDs, separated by commas.';
    } else if (name === 'limit') {
      limit = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) fields['query.limit'] = `Use a whole number from 1 to ${MAX_LIMIT}.`;
    } else if (name === 'cursor') {
      cursor = value;
    } else {
      rest[name] = value;
    }
  }
  const { filter, errors } = decodeEvaluationFilter(rest, { meUserId });
  for (const [name, message] of Object.entries(errors)) fields[`query.${name}`] = message;
  const binding = { f: fingerprint(filter), e: storeEpoch };
  let offset = 0;
  if (cursor !== null) {
    offset = decodeCursor(cursor, binding);
    if (offset === null) fields['query.cursor'] = 'Use the nextCursor value from the previous page of this list.';
  }
  if (Object.keys(fields).length > 0) throw invalid(fields);
  return { ids, limit, offset, filter, binding };
}

/**
 * Builds EVAL's read routes.
 * @param {import('express').Router} router
 * @param {{ repo: object, clock?: { nowIso(): string }, use(name: string): Function }} services
 */
// @spec EVAL-API-007, EVAL-API-010, EVAL-VIS-002, EVAL-VIS-015, EVAL-VIS-016, EVAL-VIS-030, RPT-LIST-025, RPT-LIST-041, RPT-LIST-045
export function routes(router, services) {
  const { repo } = services;
  const iam = {
    canSee: services.use('iam.canSee'),
    canPerform: services.use('iam.canPerform'),
    project: services.use('iam.project'),
    directory: services.use('iam.directory'),
    scopeFilter: services.use('iam.scopeFilter'),
  };
  const mdata = { activeReturnReasons: services.use('mdata.activeReturnReasons'), draftConfigFor: services.use('mdata.draftConfigFor') };
  const readContext = () => ({ view: repo, now: services.clock?.nowIso?.() ?? new Date().toISOString(), iam, mdata });

  router.get(
    '/api/evaluations/:id',
    handle((req, res) => {
      const data = evaluationProjection(repo.get('evaluations', req.params.id), req.actor, readContext());
      if (data === null) throw notFound();
      res.status(200).json(readBody(data, metaFor(repo)));
    }),
  );

  router.get(
    '/api/evaluations',
    handle((req, res) => {
      const actor = req.actor;
      const meta = metaFor(repo);
      const parsed = parseQuery(req.query, meta.storeEpoch, actor.userId);
      const ctx = readContext();

      if (parsed.ids) {
        const data = [];
        const missing = [];
        for (const id of parsed.ids) {
          const row = evaluationSummary(repo.get('evaluations', id), actor, ctx);
          if (row) data.push(row);
          else missing.push(id);
        }
        res.status(200).json(listBody(data, { ...meta, nextCursor: null, missing }));
        return;
      }

      const { rows, total, excluded } = listEvaluationRows(repo, actor, parsed.filter, ctx);
      const nextOffset = parsed.offset + parsed.limit;
      const nextCursor = nextOffset < total ? encodeCursor(nextOffset, parsed.binding) : null;
      res.status(200).json(listBody(rows.slice(parsed.offset, nextOffset), { ...meta, nextCursor, total, excluded }));
    }),
  );

  return router;
}
