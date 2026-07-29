// MDATA's in-transaction functions for other components (master-data design:
// Reads and Visibility, Server-side functions for other components; Data
// Model, Program and its completeness; Configuration Changes and Revisions,
// Configuration revision; Organization settings, Defaults; Return reason
// list; Snippet).
//
// `draftConfigQuery` is the handler of the draft configuration query
// (`POST /api/programs/queries/draftConfig`), a thin wrapper over
// `draftConfigFor` with the query's scope and capability checks.
//
// Every function takes a read view first: a transaction (`tx.get`, `tx.list`,
// seeing the transaction's own writes) or any object with the same `get` and
// `list` (the repository's committed snapshot). None of them writes, and none
// is exposed as an endpoint (MDATA-FN-001). Lookups return Inactive and
// soft-deleted records, because callers resolve display names of historical
// references (MDATA-FN-002).
// Test data only: this module holds no record and no PHI.

import { createHash } from 'node:crypto';

import { classificationBandsProblem } from '../../../src/domain/classification.js';
import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';
import { AppError } from '../../http/errors.js';
import { canonicalJson } from '../../http/idempotency.js';

/** The default return reason list a program receives at create (master-data design, Return reason list). */
export const DEFAULT_RETURN_REASONS = Object.freeze(
  [
    ['rating_too_high', 'Rating too high'],
    ['rating_too_low', 'Rating too low'],
    ['evidence_missing', 'Evidence missing'],
    ['flag_wrong_or_missing', 'Wrong or missing flag'],
    ['na_misapplied', 'N/A misapplied'],
    ['rubric_ambiguous', 'Rubric ambiguous'],
    ['encounter_details_wrong', 'Encounter details wrong'],
  ].map(([code, label]) => Object.freeze({ code, label })),
);

/** Every record of a collection, soft-deleted ones included, in stored order. */
export function allRecords(view, collection) {
  const listed = view.list(collection, { includeDeleted: true });
  return Array.isArray(listed) ? listed : [];
}

function byCode(view, collection, code) {
  if (typeof code !== 'string') return null;
  return allRecords(view, collection).find((record) => record?.code === code) ?? null;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * The program record with that code, Active or Inactive, or null.
 * @spec MDATA-FN-001, MDATA-FN-002
 */
export function programByCode(view, code) {
  if (typeof code !== 'string') return null;
  return view.get('programs', code) ?? null;
}

/**
 * The Care Navigator record, Inactive and soft-deleted included, or null.
 * @spec MDATA-FN-002
 */
export function careNavigatorById(view, id) {
  if (typeof id !== 'string') return null;
  return view.get('careNavigators', id) ?? null;
}

/**
 * The flag record with that code, Inactive and soft-deleted included, or null.
 * @spec MDATA-FN-002
 */
export function flagByCode(view, code) {
  return byCode(view, 'flags', code);
}

/**
 * The rubric record with that code, Inactive and soft-deleted included, or null.
 * @spec MDATA-FN-002
 */
export function rubricByCode(view, code) {
  return byCode(view, 'rubrics', code);
}

/**
 * The snippet, Inactive and soft-deleted included, or null.
 * @spec MDATA-SNIP-024
 */
export function snippetById(view, id) {
  if (typeof id !== 'string') return null;
  return view.get('snippets', id) ?? null;
}

/**
 * The saved `settings.organization`, or a copy of ORGANIZATION_DEFAULTS while
 * the section has never been saved (provided as `mdata.organizationSettings`).
 * @spec MDATA-ORG-019, MDATA-ORG-018, MDATA-ORG-017, MDATA-ORG-007
 */
export function organizationSettings(view) {
  const settings = view.get('settings', 'settings') ?? null;
  const saved = settings && Object.hasOwn(settings, 'organization') ? settings.organization : null;
  if (saved && typeof saved === 'object') return { ...saved };
  return { ...ORGANIZATION_DEFAULTS };
}

/**
 * Whether a newly set Care Navigator reference is Active, not deleted and
 * assigned to the program.
 * @spec MDATA-FN-004, MDATA-CN-015
 */
export function isEligibleCareNavigator(view, programCode, careNavigatorId) {
  const careNavigator = careNavigatorById(view, careNavigatorId);
  return Boolean(careNavigator && !careNavigator.deleted && careNavigator.status === 'active' && listOf(careNavigator.programCodes).includes(programCode));
}

/**
 * Whether a newly set encounter type reference is an Active entry listed in the program.
 * @spec MDATA-FN-005
 */
export function isEligibleEncounterType(view, programCode, encounterTypeId) {
  const program = programByCode(view, programCode);
  if (!program || typeof encounterTypeId !== 'string') return false;
  return listOf(program.encounterTypes).some((entry) => entry?.id === encounterTypeId && entry.status === 'active');
}

/**
 * The entry `{ code, label }` when the code is listed in the program and Active, otherwise null.
 * @spec MDATA-RTN-021
 */
export function isEligibleReturnReason(view, programCode, code) {
  const program = programByCode(view, programCode);
  if (!program || typeof code !== 'string') return null;
  const entry = listOf(program.returnReasons).find((r) => r?.code === code && r.status === 'active');
  return entry ? { code: entry.code, label: entry.label } : null;
}

/**
 * The program's Active return reason entries `[{ code, label }]` in list order.
 * @spec MDATA-RTN-024
 */
export function activeReturnReasons(view, programCode) {
  const program = programByCode(view, programCode);
  if (!program) return [];
  return listOf(program.returnReasons)
    .filter((r) => r?.status === 'active')
    .map(({ code, label }) => ({ code, label }));
}

/**
 * The flags offered in a program: Active, not deleted, and whose
 * `programCodes` contains the code, Critical Failures first, then by code.
 * The set is derived, never stored on the program.
 * @spec MDATA-PROG-018, MDATA-PROG-019, MDATA-READ-019
 */
export function offeredFlagsFor(view, programCode) {
  const kindRank = (flag) => (flag.kind === 'critical_failure' ? 0 : 1);
  return allRecords(view, 'flags')
    .filter((flag) => flag && !flag.deleted && flag.status === 'active' && listOf(flag.programCodes).includes(programCode))
    .sort((a, b) => kindRank(a) - kindRank(b) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/**
 * The completeness failures of a program as `fields` (path to message), empty
 * when the program is complete: at least one rubric; every assigned rubric
 * Active and not deleted; weights totalling exactly 100; valid bands; at
 * least one Active encounter type; at least one Active return reason.
 * @spec MDATA-PLIFE-006, MDATA-PLIFE-007, MDATA-PLIFE-008, MDATA-PLIFE-009, MDATA-PROG-014, MDATA-RTN-010, MDATA-RTN-011
 */
export function completenessFailures(view, program) {
  const fields = {};
  const rubrics = listOf(program?.rubrics);
  if (rubrics.length === 0) {
    fields.rubrics = 'Add at least one rubric.';
  } else {
    const total = rubrics.reduce((sum, entry) => sum + (Number.isFinite(entry?.weight) ? entry.weight : 0), 0);
    if (total !== 100) fields.rubrics = `Weights total ${total}. They must total exactly 100.`;
    rubrics.forEach((entry, i) => {
      const rubric = rubricByCode(view, entry?.rubricCode);
      if (!rubric) fields[`rubrics.${i}`] = `No rubric has the code ${entry?.rubricCode}. Remove it from the program.`;
      else if (rubric.deleted) fields[`rubrics.${i}`] = `Rubric ${rubric.code} is deleted. Remove it from the program.`;
      else if (rubric.status !== 'active') fields[`rubrics.${i}`] = `Rubric ${rubric.code} is inactive. Activate it or remove it from the program.`;
    });
  }
  const bands = classificationBandsProblem(program?.classificationBands);
  if (bands) fields.classificationBands = bands;
  if (!listOf(program?.encounterTypes).some((entry) => entry?.status === 'active')) {
    fields.encounterTypes = 'Add at least one active encounter type.';
  }
  if (!listOf(program?.returnReasons).some((entry) => entry?.status === 'active')) {
    fields.returnReasons = 'Add at least one active return reason.';
  }
  return fields;
}

/** The compact basis the configuration revision hashes. */
function revisionBasis(program, offeredFlags) {
  return {
    programCode: program.id,
    rubrics: listOf(program.rubrics).map((entry) => ({ code: entry.rubricCode, weight: entry.weight })),
    classificationBands: listOf(program.classificationBands).map((band) => ({ key: band.key, minScore: band.minScore })),
    offeredFlags: offeredFlags.map((flag) => ({ code: flag.code, kind: flag.kind, severity: flag.severity })),
  };
}

function revisionOf(basis) {
  return `cfg-${createHash('sha256').update(canonicalJson(basis), 'utf8').digest('hex').slice(0, 16)}`;
}

/**
 * The program's configuration revision: `cfg-` and the first 16 hexadecimal
 * characters of the SHA-256 of the canonical JSON of `{ programCode, rubrics:
 * [{ code, weight }], classificationBands, offeredFlags: [{ code, kind,
 * severity }] }`, computed on read and never stored; null for an unknown
 * program.
 * @spec MDATA-CFG-001, MDATA-CFG-002, MDATA-CFG-003, MDATA-CFG-004, MDATA-CFG-005, MDATA-CFG-006, MDATA-RTN-019
 */
export function computeConfigRevision(view, programCode) {
  const program = programByCode(view, programCode);
  if (!program) return null;
  return revisionOf(revisionBasis(program, offeredFlagsFor(view, programCode)));
}

/**
 * The draft configuration of a program, null for an unknown program:
 * `{ programCode, programName, programStatus, programRevision, complete,
 * configRevision, rubrics, classificationBands, offeredFlags,
 * careNavigators, encounterTypes }`. Each rubric carries the library record's
 * `rubricId` and each offered flag its `flagId`, which buildConfigSnapshot
 * copies into the snapshot (MDATA-SNAP-005, 006). `complete` is false only
 * for an Inactive program that fails the completeness check.
 * @spec MDATA-READ-017, MDATA-READ-018, MDATA-READ-019, MDATA-READ-020, MDATA-READ-021, MDATA-READ-022, MDATA-FN-003, MDATA-REV-007, MDATA-SNAP-005, MDATA-SNAP-006
 */
export function draftConfigFor(view, programCode) {
  const program = programByCode(view, programCode);
  if (!program) return null;
  const offered = offeredFlagsFor(view, programCode);
  const rubrics = listOf(program.rubrics).map((entry) => {
    const rubric = rubricByCode(view, entry.rubricCode);
    return {
      rubricId: rubric?.id ?? null,
      code: entry.rubricCode,
      name: rubric?.name ?? null,
      description: rubric?.description ?? '',
      category: rubric?.category ?? '',
      weight: entry.weight,
      ratingGuidance: rubric?.ratingGuidance ? { ...rubric.ratingGuidance } : {},
      naCriteria: rubric?.naCriteria ?? '',
      revision: rubric?.revision ?? null,
    };
  });
  const careNavigators = allRecords(view, 'careNavigators')
    .filter((cn) => cn && !cn.deleted && cn.status === 'active' && listOf(cn.programCodes).includes(programCode))
    .map((cn) => ({ careNavigatorId: cn.id, name: cn.name }));
  const encounterTypes = listOf(program.encounterTypes)
    .filter((entry) => entry?.status === 'active')
    .map((entry) => ({ encounterTypeId: entry.id, label: entry.label }));
  const complete = program.status === 'active' || Object.keys(completenessFailures(view, program)).length === 0;
  return {
    programCode: program.id,
    programName: program.name,
    programStatus: program.status,
    programRevision: program.revision,
    complete,
    configRevision: revisionOf(revisionBasis(program, offered)),
    rubrics,
    classificationBands: listOf(program.classificationBands).map((band) => ({ key: band.key, minScore: band.minScore })),
    offeredFlags: offered.map((flag) => ({
      flagId: flag.id,
      code: flag.code,
      kind: flag.kind,
      name: flag.name,
      description: flag.description,
      severity: flag.severity,
      relatedRubricCode: flag.relatedRubricCode ?? null,
      revision: flag.revision,
    })),
    careNavigators,
    encounterTypes,
  };
}

/** The capabilities the draft configuration query accepts (QAS and Administrator). */
const DRAFT_CONFIG_CAPABILITIES = Object.freeze(['evaluation.author', 'masterdata.manage']);

/**
 * The draft configuration query: `{ programCode }` to the program's draft
 * configuration. A program that does not exist or is outside the actor's
 * scope is `404 NOT_FOUND` first, so the answer never tells which programs
 * exist; an actor in scope holding neither `evaluation.author` nor
 * `masterdata.manage` is `403 FORBIDDEN` naming `programs.draftConfig`.
 * @spec MDATA-READ-014, MDATA-READ-015, MDATA-READ-016, MDATA-WRITE-022, MDATA-CFG-007
 * @param {{ get: Function, list: Function }} view
 * @param {{ input: { programCode: string }, actor: object }} context
 */
export function draftConfigQuery(view, { input, actor }) {
  const { programCode } = input;
  const inScope = actor?.isAdministrator === true || actor?.programCodes?.has?.(programCode) === true;
  if (!inScope || !programByCode(view, programCode)) {
    throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
  }
  if (!DRAFT_CONFIG_CAPABILITIES.some((capability) => actor.capabilities?.has?.(capability))) {
    throw new AppError({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Your role or program access does not allow this action.',
      details: { action: 'programs.draftConfig' },
    });
  }
  return draftConfigFor(view, programCode);
}

/**
 * The program codes a raw CSV `programs` value names: the value splits on
 * `;` or `|`, each token is trimmed and each distinct token (compared
 * case-insensitively) is resolved once, first against program codes and then
 * against program names, both case-insensitively. A token naming an Inactive
 * program is unresolved with reason `inactive` (a CSV import never assigns
 * one, MDATA-IMPORT-022); a token naming no program is `unknown`.
 * Synchronous over any read view (provided as `mdata.resolveProgramTokens`).
 * @param {{ list: Function }} view
 * @param {unknown} raw
 * @returns {{ resolved: string[], unresolved: { token: string, reason: 'unknown' | 'inactive' }[] }}
 * @spec MDATA-FN-006, MDATA-FN-007, MDATA-FN-008, MDATA-IMPORT-022
 */
export function resolveProgramTokens(view, raw) {
  const programs = allRecords(view, 'programs');
  const resolved = [];
  const unresolved = [];
  const seen = new Set();
  for (const token of String(raw ?? '').split(/[;|]/).map((t) => t.trim())) {
    const folded = token.toLowerCase();
    if (token === '' || seen.has(folded)) continue;
    seen.add(folded);
    const program =
      programs.find((p) => String(p?.id).toLowerCase() === folded) ?? programs.find((p) => typeof p?.name === 'string' && p.name.trim().toLowerCase() === folded);
    if (!program) unresolved.push({ token, reason: 'unknown' });
    else if (program.status !== 'active') unresolved.push({ token, reason: 'inactive' });
    else if (!resolved.includes(program.id)) resolved.push(program.id);
  }
  return { resolved, unresolved };
}
