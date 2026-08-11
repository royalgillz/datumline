// Report definitions on the server (reporting design: Custom Report Builder >
// Report definition record, Lifecycle, Validation, Visibility and running,
// Report result "Needs review"; API Summary).
//
// - The create and the six record actions `update`, `publish`, `archive`,
//   `unarchive`, `delete` and `restore`, run by DATA's action entry (the
//   Idempotency-Key, the integer `baseVersion`, visibility, the stale check,
//   `canPerform` with `masterdata.manage`, and the refusal of every action
//   but `restore` on a soft-deleted record all come before the handler).
// - The server half of Validation: name uniqueness among definitions that are
//   neither deleted nor archived, case-insensitively, as `409 DUPLICATE_KEY`
//   only when it is the sole failure; every other rule is
//   `validateWorkingDraft`'s (src/domain/metrics/report.js).
// - `projectDefinitionFor(actor, record)`, the projection every read applies,
//   and the read routes `GET /api/report-definitions` and
//   `GET /api/report-definitions/:id`.
// Test data only: this module holds no record and no PHI.
import { CATALOG_VERSION, deriveDefinitionState, METRICS, reportWarnings, validateWorkingDraft } from '../../../src/domain/metrics.js';
import { workingDraftSchema } from '../../../src/domain/schemas/reports.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { listBody, metaFor, readBody } from '../../http/envelope.js';
import { AppError, invalidTransition, pickWinningError } from '../../http/errors.js';

export const REPORT_DEFINITIONS = 'reportDefinitions';
const ENTITY_TYPE = 'report_definition';
/** DATA's soft-delete marker requires a reason; a definition delete takes `{ baseVersion }` only. */
const DELETE_REASON = 'Report definition draft deleted.';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const folded = (name) => (typeof name === 'string' ? name.trim().toLowerCase() : '');
const validationFailure = (fields) => new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });

// ---------------------------------------------------------------------------
// Visibility

/**
 * The read of one definition for `actor`: the record unchanged for the
 * Administrator; for another role a copy holding the envelope and `status`,
 * `publishedVersions` narrowed to the versions whose `content.audience` is
 * the role (stored order) and no `workingDraft`; null when no version names
 * the role or the record is soft-deleted.
 */
// @spec RPT-RUN-001, RPT-RUN-005, RPT-RUN-006, IAM-VIS-025
export function projectDefinitionFor(actor, record) {
  if (!record) return null;
  if (actor?.isAdministrator) return record;
  if (record.deleted) return null;
  const versions = (record.publishedVersions ?? []).filter((version) => version?.content?.audience === actor?.role);
  if (versions.length === 0) return null;
  const { workingDraft: _workingDraft, publishedVersions: _all, ...rest } = record;
  return { ...rest, publishedVersions: versions };
}

/** The Administrator's review flag: the latest published version would raise a warning other than the scope one. */
// @spec RPT-RESULT-013
function needsReview(view, record) {
  const latest = (record.publishedVersions ?? []).at(-1);
  if (!latest) return false;
  const programs = view.list('programs', { includeDeleted: true }) ?? [];
  const warnings = reportWarnings(latest.content, {
    programs,
    encounterTypes: programs.flatMap((program) => program.encounterTypes ?? []),
    metricDefinitionVersions: latest.metricDefinitionVersions,
  });
  return warnings.length > 0;
}

/** A read row: the projection plus the derived fields (the Administrator's also `hasUnpublishedChanges` and `needsReview`). */
// @spec RPT-DEF-017, RPT-DEF-018
function readRow(view, actor, record) {
  const projected = projectDefinitionFor(actor, record);
  if (!projected) return null;
  if (!actor.isAdministrator) return { ...projected, latestPublishedVersion: projected.publishedVersions.at(-1).publishedVersion };
  return { ...projected, ...deriveDefinitionState(record), needsReview: needsReview(view, record) };
}

// ---------------------------------------------------------------------------
// Read routes

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const CURSOR_PREFIX = 'c1.';
const LIST_STATUSES = Object.freeze(['draft', 'published', 'archived']);

function handle(fn) {
  return (req, res, next) => {
    try {
      fn(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function refuseWithoutReportsRead(actor) {
  if (!actor?.capabilities?.has?.('reports.read')) {
    throw new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role cannot read report definitions.', details: { action: 'reports.read' } });
  }
}

function encodeCursor(offset, binding) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ o: offset, b: binding }), 'utf8').toString('base64url');
}

function decodeCursor(value, binding) {
  if (!value.startsWith(CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (parsed && Number.isSafeInteger(parsed.o) && parsed.o >= 0 && parsed.b === binding) return parsed.o;
  } catch {
    // Not a cursor this route issued.
  }
  return null;
}

/** `status`, `includeDeleted`, `limit` and `cursor`; any other parameter is refused on `query.<name>`. */
function parseListQuery(query, storeEpoch) {
  const fields = {};
  const out = { status: null, includeDeleted: false, limit: DEFAULT_LIMIT, cursor: null };
  for (const [name, raw] of Object.entries(query ?? {})) {
    const value = Array.isArray(raw) ? raw.join(',') : String(raw ?? '');
    if (name === 'status') {
      if (LIST_STATUSES.includes(value)) out.status = value;
      else fields['query.status'] = `Use one of: ${LIST_STATUSES.join(', ')}.`;
    } else if (name === 'includeDeleted') {
      if (value === 'true' || value === 'false') out.includeDeleted = value === 'true';
      else fields['query.includeDeleted'] = 'Use true or false.';
    } else if (name === 'limit') {
      const n = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) fields['query.limit'] = `Use a whole number from 1 to ${MAX_LIMIT}.`;
      else out.limit = n;
    } else if (name === 'cursor') {
      out.cursor = value;
    } else {
      fields[`query.${name}`] = 'This list does not accept this parameter.';
    }
  }
  out.binding = `${storeEpoch}|${out.status}|${out.includeDeleted}`;
  out.offset = 0;
  if (out.cursor !== null) {
    const offset = decodeCursor(out.cursor, out.binding);
    if (offset === null) fields['query.cursor'] = 'Use the nextCursor value from the previous page.';
    else out.offset = offset;
  }
  if (Object.keys(fields).length > 0) throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields });
  return out;
}

/**
 * Whether a record belongs on the caller's list: the Administrator's every
 * definition (deleted drafts with `includeDeleted`, `status` when given);
 * another role's the definitions, not deleted, in `status` (default
 * `published`) whose latest published version names the role.
 */
// @spec RPT-RUN-001, RPT-RUN-002, RPT-RUN-003, RPT-RUN-004
function listed(actor, record, { status, includeDeleted }) {
  if (actor.isAdministrator) return (includeDeleted || !record.deleted) && (status === null || record.status === status);
  if (record.deleted || record.status !== (status ?? 'published')) return false;
  return (record.publishedVersions ?? []).at(-1)?.content?.audience === actor.role;
}

/**
 * `GET /api/report-definitions` and `GET /api/report-definitions/:id`,
 * requiring `reports.read`; a definition the caller cannot read is
 * `404 NOT_FOUND`.
 */
// @spec RPT-API-007, RPT-RUN-001, RPT-RUN-002, RPT-RUN-003, RPT-RUN-004, RPT-RUN-005, RPT-RUN-006, RPT-RESULT-013
export function definitionRoutes(router, { repo }) {
  router.get(
    '/api/report-definitions/:id',
    handle((req, res) => {
      refuseWithoutReportsRead(req.actor);
      const row = readRow(repo, req.actor, repo.get(REPORT_DEFINITIONS, req.params.id) ?? null);
      if (!row) throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'This report definition was not found.' });
      res.status(200).json(readBody(row, metaFor(repo)));
    }),
  );
  router.get(
    '/api/report-definitions',
    handle((req, res) => {
      refuseWithoutReportsRead(req.actor);
      const meta = metaFor(repo);
      const query = parseListQuery(req.query, meta.storeEpoch);
      const records = repo.list(REPORT_DEFINITIONS, { includeDeleted: true }).filter((record) => listed(req.actor, record, query));
      const end = query.offset + query.limit;
      const data = records.slice(query.offset, end).map((record) => readRow(repo, req.actor, record));
      res.status(200).json(listBody(data, { ...meta, nextCursor: end < records.length ? encodeCursor(end, query.binding) : null }));
    }),
  );
  return router;
}

// ---------------------------------------------------------------------------
// Validation (the server half)

/** Unknown top-level body fields, and a missing working draft, refused before the status precondition. */
function checkBodyFields(input, allowed) {
  if (!isPlainObject(input)) throw validationFailure({ '': 'Send the request body as a JSON object.' });
  const fields = {};
  for (const name of Object.keys(input)) {
    if (!allowed.includes(name)) fields[name] = 'This request does not take this field.';
  }
  if (allowed.includes('workingDraft') && !isPlainObject(input.workingDraft)) fields.workingDraft = 'Send the whole working draft.';
  if (Object.keys(fields).length > 0) throw validationFailure(fields);
}

/** True when a definition other than `exceptId`, neither deleted nor archived, has the name case-insensitively. */
function nameTaken(view, exceptId, name) {
  const key = folded(name);
  if (key === '') return false;
  return view.list(REPORT_DEFINITIONS, { includeDeleted: true }).some((record) => record.id !== exceptId && !record.deleted && record.status !== 'archived' && folded(record.workingDraft?.name) === key);
}

const duplicateName = () =>
  new AppError({
    code: 'DUPLICATE_KEY',
    status: 409,
    message: 'Another report definition already has this name.',
    fields: { 'workingDraft.name': 'Another report definition already has this name.' },
    details: { collection: REPORT_DEFINITIONS, key: 'name' },
  });

/**
 * Every failure of a working draft together: `validateWorkingDraft` against
 * the current programs and encounter types, plus name uniqueness, which wins
 * as `409 DUPLICATE_KEY` only when it is the sole failure. Returns the parsed
 * working draft.
 */
// @spec RPT-VALID-001, RPT-VALID-002, RPT-VALID-003, RPT-VALID-005, RPT-VALID-011
function checkedDraft(view, recordId, draft, { forPublish }) {
  const programs = view.list('programs', { includeDeleted: true }) ?? [];
  const result = validateWorkingDraft(draft, { programs, encounterTypes: programs.flatMap((program) => program.encounterTypes ?? []), forPublish });
  const failures = [];
  if (!result.ok) failures.push(validationFailure(Object.fromEntries(result.fields.map(({ path, message }) => [path, message]))));
  if (nameTaken(view, recordId, draft?.name)) failures.push(duplicateName());
  if (failures.length > 0) throw pickWinningError(failures);
  return validate(workingDraftSchema, draft).value;
}

/** The `{ field, from, to }` audit change of one field. */
const change = (field, from, to) => [{ field, from: from ?? null, to: to ?? null }];

/** Writes `next` at the request's baseVersion and appends the `report_definition.<verb>` audit event. */
async function writeAudited(tx, record, next, baseVersion, verb, changes, details) {
  await tx.update(REPORT_DEFINITIONS, record.id, next, { baseVersion });
  await tx.appendAudit({ action: `${ENTITY_TYPE}.${verb}`, entityType: ENTITY_TYPE, entityId: record.id, programCode: null, changes, ...(details ? { details } : {}) });
  return { primary: { collection: REPORT_DEFINITIONS, id: record.id } };
}

// ---------------------------------------------------------------------------
// The create and the lifecycle actions

/** `POST /api/report-definitions` with `{ workingDraft }`: a draft holding the working draft. */
// @spec RPT-LIFE-001, RPT-API-008
export async function createDefinition(tx, { input }) {
  checkBodyFields(input, ['workingDraft']);
  const workingDraft = checkedDraft(tx, null, input.workingDraft, { forPublish: false });
  const id = await tx.allocateId('RPD');
  await tx.insert(REPORT_DEFINITIONS, { id, deleted: null, status: 'draft', workingDraft, publishedVersions: [] });
  await tx.appendAudit({ action: `${ENTITY_TYPE}.created`, entityType: ENTITY_TYPE, entityId: id, programCode: null, changes: change('workingDraft', null, workingDraft) });
  return { primary: { collection: REPORT_DEFINITIONS, id } };
}

/** `update` `{ baseVersion, workingDraft }`: replaces the working draft in any status; published versions never change. */
// @spec RPT-LIFE-002, RPT-API-009
async function updateDefinition(tx, { input, record }) {
  checkBodyFields(input, ['baseVersion', 'workingDraft']);
  const workingDraft = checkedDraft(tx, record.id, input.workingDraft, { forPublish: false });
  return writeAudited(tx, record, { ...record, workingDraft }, input.baseVersion, 'updated', change('workingDraft', record.workingDraft, workingDraft));
}

/**
 * `publish`: from `draft` or `published`, nothing to publish when the working
 * draft equals the latest published content, then the full validation, then
 * the append of the next version.
 */
// @spec RPT-LIFE-003, RPT-LIFE-004, RPT-LIFE-005, RPT-LIFE-006, RPT-API-009
async function publishDefinition(tx, { input, record, actor }) {
  checkBodyFields(input, ['baseVersion']);
  if (record.status !== 'draft' && record.status !== 'published') throw invalidTransition(record, ['draft', 'published']);
  const { latestPublishedVersion, hasUnpublishedChanges } = deriveDefinitionState(record);
  if (latestPublishedVersion !== null && !hasUnpublishedChanges) {
    throw new AppError({
      code: 'NOTHING_TO_PUBLISH',
      status: 409,
      message: `The working draft equals version ${latestPublishedVersion}, so there is nothing to publish.`,
      details: { latestPublishedVersion },
    });
  }
  checkedDraft(tx, record.id, record.workingDraft, { forPublish: true });
  const content = structuredClone(record.workingDraft);
  const entry = {
    id: await tx.allocateId('RPV'),
    publishedVersion: (latestPublishedVersion ?? 0) + 1,
    content,
    catalogVersion: CATALOG_VERSION,
    metricDefinitionVersions: Object.fromEntries(content.metrics.map((metric) => [metric.key, METRICS[metric.key].definitionVersion])),
    publishedAtIso: tx.now,
    publishedByUserId: actor.userId,
  };
  const next = { ...record, status: 'published', publishedVersions: [...record.publishedVersions, entry] };
  return writeAudited(tx, record, next, input.baseVersion, 'published', change('status', record.status, 'published'), { publishedVersion: entry.publishedVersion });
}

/** A status change from `from` to `to`, audited as `report_definition.<verb>`. */
function statusAction(from, to, verb, { recheckName = false } = {}) {
  return async (tx, { input, record }) => {
    checkBodyFields(input, ['baseVersion']);
    if (record.status !== from) throw invalidTransition(record, [from]);
    if (recheckName && nameTaken(tx, record.id, record.workingDraft?.name)) throw duplicateName();
    return writeAudited(tx, record, { ...record, status: to }, input.baseVersion, verb, change('status', from, to));
  };
}

/** `delete`: a never-published draft only; sets `deleted`. */
// @spec RPT-LIFE-009, RPT-API-009
async function deleteDefinition(tx, { input, record, actor }) {
  checkBodyFields(input, ['baseVersion']);
  if (record.status !== 'draft' || (record.publishedVersions ?? []).length > 0) throw invalidTransition(record, ['draft']);
  const deleted = { atIso: tx.now, byUserId: actor?.userId ?? null, reason: DELETE_REASON };
  return writeAudited(tx, record, { ...record, deleted }, input.baseVersion, 'deleted', change('deleted', null, deleted));
}

/** `restore`: clears `deleted`; the name is checked again, since a deleted draft's name is free. */
// @spec RPT-LIFE-010, RPT-API-009
async function restoreDefinition(tx, { input, record }) {
  checkBodyFields(input, ['baseVersion']);
  if (!record.deleted) throw invalidTransition(record, []);
  if (nameTaken(tx, record.id, record.workingDraft?.name)) throw duplicateName();
  return writeAudited(tx, record, { ...record, deleted: null }, input.baseVersion, 'restored', change('deleted', record.deleted, null));
}

/**
 * The create and the six record actions, each `{ name, kind, handler }`;
 * an action outside the lifecycle table is `409 INVALID_TRANSITION`.
 */
// @spec RPT-LIFE-007, RPT-LIFE-008, RPT-LIFE-011, RPT-LIFE-012
export const DEFINITION_ACTIONS = Object.freeze([
  Object.freeze({ name: 'create', kind: 'create', handler: createDefinition }),
  Object.freeze({ name: 'update', kind: 'record', handler: updateDefinition }),
  Object.freeze({ name: 'publish', kind: 'record', handler: publishDefinition }),
  Object.freeze({ name: 'archive', kind: 'record', handler: statusAction('published', 'archived', 'archived') }),
  // An archived definition's name is free, so unarchiving checks it again.
  Object.freeze({ name: 'unarchive', kind: 'record', handler: statusAction('archived', 'published', 'unarchived', { recheckName: true }) }),
  Object.freeze({ name: 'delete', kind: 'record', handler: deleteDefinition }),
  Object.freeze({ name: 'restore', kind: 'record', handler: restoreDefinition }),
]);
