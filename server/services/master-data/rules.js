// MDATA's request body checks in its handlers (master-data design: Data
// Model and the text rules under it; Write Actions and Errors; data-platform
// design: Error envelope, Check order step 13).
//
// Every MDATA create and action checks its whole body in its handler, so one
// response lists every failing path at once: an unknown field, a field rule,
// a reference the request newly sets and a uniqueness rule together
// (MDATA-WRITE-006, MDATA-ERR-005, MDATA-REC-014). The field rules are the
// request schemas of src/domain/schemas/master-data.js, run through DATA's
// `validate` wrapper; the rules that read the store are added here and in
// the handlers. The platform's own body rules (no record envelope field, an
// integer baseVersion) still run at check order step 7, before the handler.
// Test data only: this module holds no record and no PHI.

import { isDeepStrictEqual } from 'node:util';

import { AppError, pickWinningError } from '../../http/errors.js';
import { validate } from '../../../src/domain/schemas/validate.js';

/** True for a plain object (not null, not an array). */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The trimmed text of a raw body value, or null when it is not text. */
export function trimmedText(value) {
  return typeof value === 'string' ? value.trim() : null;
}

/**
 * The failing paths of one request: the first message per path is kept, as
 * DATA's validate wrapper does.
 */
export function createFieldErrors() {
  const fields = {};
  return {
    fields,
    add(path, message) {
      if (!Object.hasOwn(fields, path)) fields[path] = message;
    },
    has(path) {
      return Object.hasOwn(fields, path);
    },
    get count() {
      return Object.keys(fields).length;
    },
  };
}

/** The 422 VALIDATION_FAILED of a set of failing paths. */
export function validationFailure(fields, message = 'Some values need attention.') {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message, fields: { ...fields } });
}

/**
 * The 409 DUPLICATE_KEY of one uniqueness rule (MDATA-ERR-001): the path in
 * `fields`, `details.collection` and `details.key`.
 */
export function duplicateKey({ collection, key, path, message }) {
  return new AppError({ code: 'DUPLICATE_KEY', status: 409, message, fields: { [path]: message }, details: { collection, key } });
}

/**
 * Runs a request schema over the body. Returns the failing paths so far and
 * the parsed body (trimmed and normalized text, defaults applied), which is
 * null while any field rule fails. A body that is not an object is refused at
 * once.
 * @param {import('zod').ZodType} schema
 * @param {unknown} input
 */
// @spec MDATA-REC-014, MDATA-WRITE-006
export function checkBody(schema, input) {
  if (!isPlainObject(input)) throw validationFailure({ '': 'Send the request body as a JSON object.' });
  const result = validate(schema, input);
  const errors = createFieldErrors();
  for (const [path, message] of Object.entries(result.fields)) errors.add(path, message);
  return { errors, value: result.ok ? result.value : null };
}

/** Throws the winning error of the collected failures, if any (Check order step 13: uniqueness last). */
export function throwFailures(errors, failures = []) {
  const all = [];
  if (errors.count > 0) all.push(validationFailure(errors.fields));
  all.push(...failures);
  if (all.length > 0) throw pickWinningError(all);
}

/**
 * The program codes of a raw list that name no program, read through `tx`
 * (an Inactive program counts as existing; MDATA-ASSIGN-014, MDATA-REF-001).
 * Each entry is looked up trimmed, as the request schema stores it
 * (MDATA-REC-008).
 * @param {object} tx
 * @param {unknown[]} codes
 */
export function unknownProgramCodes(tx, codes) {
  return codes.filter((code) => typeof code !== 'string' || !tx.get('programs', code.trim()));
}

// ---------------------------------------------------------------------------
// Slice-10 shared rules: the referential refusal, audit `changes`, and the
// per-collection rules of the shared lifecycle handlers (master-data design:
// Lifecycles; Referential Rules; Configuration Changes and Revisions; Write
// Actions and Errors).

/**
 * The 409 ENTITY_REFERENCED of a delete, removal or rubric deactivation:
 * `details.references` holds the `byKind` counts and `details.programCodes`
 * the blocking programs when programs block (MDATA-REF-008, MDATA-REF-009).
 */
// @spec MDATA-REF-008, MDATA-REF-009
export function entityReferenced({ message, byKind, programCodes = [] }) {
  const details = { references: { ...byKind } };
  if (programCodes.length > 0) details.programCodes = [...programCodes];
  return new AppError({ code: 'ENTITY_REFERENCED', status: 409, message, details });
}

/** Throws the winning error of every collected failure (DATA's check order and MDATA's ranking), if any. */
export function throwAll(failures) {
  const list = failures.filter(Boolean);
  if (list.length > 0) throw pickWinningError(list);
}

/** Audit `changes` `[{ field, from, to }]` of every listed field whose value differs between two records. */
export function changesOf(before, after, fields) {
  return fields
    .filter((field) => !isDeepStrictEqual(before[field] ?? null, after[field] ?? null))
    .map((field) => ({ field, from: before[field] ?? null, to: after[field] ?? null }));
}

/** The codes of the programs, Active and Inactive, whose rubric list assigns the rubric code. */
export function programsAssigningRubric(view, code) {
  return view
    .list('programs', { includeDeleted: true })
    .filter((program) => (program.rubrics ?? []).some((entry) => entry?.rubricCode === code))
    .map((program) => program.id);
}

const folded = (text) => String(text ?? '').trim().toLowerCase();

/**
 * The per-collection rules of the shared lifecycle handlers:
 *   - `entityType`: the audit entity type (`<entityType>.<verb>`);
 *   - `referenceType` and `referenceId(record)`: how `referencesTo` names the record;
 *   - `noun(record)`: the record as a message names it;
 *   - `revisionFields`: the revision-bearing fields (none for Care Navigators and snippets);
 *   - `contentFields`: the fields an update may change;
 *   - `duplicateOf(view, record)`: the 409 DUPLICATE_KEY a record would meet among the others, or null
 *     (rubric name and snippet title, rechecked on update, activate and restore; Care Navigator
 *     employee ID, checked on update only);
 *   - `programCodeOf(record)`: the audit event's `programCode`.
 * @spec MDATA-RUB-005, MDATA-RUB-013, MDATA-SNIP-007, MDATA-CN-007, MDATA-REC-007
 */
export const LIFECYCLE_RULES = Object.freeze({
  rubrics: Object.freeze({
    entityType: 'rubric',
    referenceType: 'rubric',
    referenceId: (record) => record.code,
    noun: (record) => `Rubric ${record.code}`,
    revisionFields: Object.freeze(['name', 'description', 'category', 'ratingGuidance', 'naCriteria']),
    contentFields: Object.freeze(['name', 'description', 'category', 'ratingGuidance', 'naCriteria']),
    recheckOnActivate: true,
    duplicateOf: (view, record) =>
      view.list('rubrics', {}).some((other) => other.id !== record.id && folded(other.name) === folded(record.name))
        ? duplicateKey({ collection: 'rubrics', key: 'name', path: 'name', message: 'Another rubric already has this name.' })
        : null,
    programCodeOf: () => null,
  }),
  flags: Object.freeze({
    entityType: 'flag',
    referenceType: 'flag',
    referenceId: (record) => record.code,
    noun: (record) => `Flag ${record.code}`,
    revisionFields: Object.freeze(['kind', 'name', 'description', 'severity', 'relatedRubricCode']),
    contentFields: Object.freeze(['kind', 'name', 'description', 'severity', 'relatedRubricCode', 'programCodes']),
    recheckOnActivate: false,
    duplicateOf: () => null,
    programCodeOf: () => null,
  }),
  careNavigators: Object.freeze({
    entityType: 'care_navigator',
    referenceType: 'careNavigator',
    referenceId: (record) => record.id,
    noun: (record) => `Care Navigator ${record.name}`,
    revisionFields: null,
    contentFields: Object.freeze(['name', 'employeeId', 'programCodes']),
    recheckOnActivate: false,
    duplicateOf: (view, record) =>
      typeof record.employeeId === 'string' &&
      view.list('careNavigators', { includeDeleted: true }).some((other) => other.id !== record.id && typeof other.employeeId === 'string' && folded(other.employeeId) === folded(record.employeeId))
        ? duplicateKey({ collection: 'careNavigators', key: 'employeeId', path: 'employeeId', message: 'Another Care Navigator already has this employee ID.' })
        : null,
    programCodeOf: () => null,
  }),
  snippets: Object.freeze({
    entityType: 'snippet',
    referenceType: 'snippet',
    referenceId: (record) => record.id,
    noun: (record) => `Snippet "${record.title}"`,
    revisionFields: null,
    contentFields: Object.freeze(['programCode', 'fieldKind', 'title', 'body', 'rubricCode', 'ratingBand', 'flagCode']),
    recheckOnActivate: true,
    duplicateOf: (view, record) =>
      view
        .list('snippets', {})
        .some((other) => other.id !== record.id && other.programCode === record.programCode && other.fieldKind === record.fieldKind && folded(other.title) === folded(record.title))
        ? duplicateKey({ collection: 'snippets', key: 'title', path: 'title', message: 'Another snippet of this program and field kind already has this title.' })
        : null,
    programCodeOf: (record) => record.programCode ?? null,
  }),
});
