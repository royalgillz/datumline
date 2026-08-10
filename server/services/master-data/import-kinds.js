// MDATA's two CSV import kinds on the shared mechanism (master-data design:
// Shared CSV Import Mechanism, Import kinds; Write Actions and Errors,
// Permission declarations).
//
//   - The Care Navigator kind (`careNavigators`): columns `name`, `programs`
//     and the optional `employeeId`, matched by employee ID and then by name
//     per the design's matching table.
//   - The flag kind (`flags`): columns `code`, `name`, `description`, `kind`,
//     `severity`, `programs` and the optional `relatedRubric`, matched by
//     the trimmed, upper-cased code.
//   - The four handlers MDATA's component registers: the preview queries
//     `careNavigators.importPreview` and `flags.importPreview` (each checks
//     `masterdata.manage` itself, as queries are not declared) and the
//     collection actions `careNavigators.importCommit` and
//     `flags.importCommit` (declared to IAM by the component).
//   - registerMasterDataImportKinds() registers both kinds once per process;
//     every assembly of the component may call it.
// Merges only add programs (and, for a Care Navigator, an employee ID to a
// record that has none); they never rename, remove a program or change
// status. A token naming an Inactive program is never assigned.
// Test data only: this module holds no record and no PHI.

import { createCareNavigatorRequestSchema, createFlagRequestSchema } from '../../../src/domain/schemas/master-data.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { AppError } from '../../http/errors.js';

import { hasImportKind, registerImportKind, runImportCommit, runImportPreview } from './import.js';
import { allRecords, flagByCode, resolveProgramTokens, rubricByCode } from './queries.js';

const MASTERDATA_MANAGE = 'masterdata.manage';
const CARE_NAVIGATORS = 'careNavigators';
const FLAGS = 'flags';

const lower = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

function outcome(fields) {
  return { matchedId: null, matchedVersion: null, values: null, notes: [], unresolvedProgramTokens: [], ...fields };
}

function skip(reason, unresolvedProgramTokens = []) {
  return outcome({ outcome: 'skip', reason, unresolvedProgramTokens });
}

/** The first failing field of a request schema as a row reason, or null. */
function firstProblem(result) {
  const [path, message] = Object.entries(result.fields ?? {})[0] ?? [];
  return path === undefined ? null : `${path}: ${message}`;
}

function union(base, added) {
  return [...base, ...added.filter((code) => !base.includes(code))];
}

/** The `{ field, from, to }` list of the fields that differ between two records. */
function changesOf(before, after, fields) {
  return fields
    .filter((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null))
    .map((field) => ({ field, from: before[field] ?? null, to: after[field] ?? null }));
}

// ---------------------------------------------------------------------------
// Care Navigators

/** The values an earlier row of the file already merges into this record, or the record's own. */
function mergeBase(record, earlierRows) {
  const earlier = [...earlierRows].reverse().find((r) => r.result?.matchedId === record.id && r.result.outcome === 'merge');
  return earlier ? earlier.result.values : { name: record.name, employeeId: record.employeeId ?? null, programCodes: [...(record.programCodes ?? [])] };
}

function careNavigatorMerge(record, resolved, unresolvedProgramTokens, earlierRows, { attachEmployeeId = null, matchedBy }) {
  const base = mergeBase(record, earlierRows);
  const programCodes = union(base.programCodes, resolved);
  const attach = attachEmployeeId && !base.employeeId ? attachEmployeeId : null;
  const adds = programCodes.length > base.programCodes.length || attach !== null;
  const notes = [];
  if (attach) notes.push(`Adds the employee ID ${attach}`);
  if (record.status !== 'active') notes.push('Inactive; status not changed');
  return outcome({
    outcome: adds ? 'merge' : 'unchanged',
    reason: adds ? `Matches ${matchedBy}` : 'Nothing to add',
    matchedId: record.id,
    matchedVersion: record.version,
    values: { name: record.name, employeeId: attach ?? base.employeeId ?? null, programCodes },
    notes,
    unresolvedProgramTokens,
  });
}

function careNavigatorCreate(name, employeeId, resolved, unresolvedProgramTokens, notes = []) {
  if (resolved.length === 0) return skip('No program resolved; a new Care Navigator needs at least one Active program', unresolvedProgramTokens);
  const checked = validate(createCareNavigatorRequestSchema, { name, employeeId: employeeId || null, programCodes: resolved });
  if (!checked.ok) return skip(firstProblem(checked), unresolvedProgramTokens);
  const { value } = checked;
  return outcome({
    outcome: 'create',
    reason: 'New Care Navigator',
    values: { name: value.name, employeeId: value.employeeId ?? null, programCodes: [...value.programCodes] },
    notes,
    unresolvedProgramTokens,
  });
}

/**
 * One Care Navigator row, per the design's matching table.
 * @spec MDATA-CNIMP-002, MDATA-CNIMP-003, MDATA-CNIMP-004, MDATA-CNIMP-005, MDATA-CNIMP-006, MDATA-CNIMP-007, MDATA-CNIMP-008, MDATA-CNIMP-009, MDATA-CNIMP-010, MDATA-CNIMP-011, MDATA-CNIMP-012, MDATA-CNIMP-013, MDATA-CNIMP-014, MDATA-CNIMP-015
 * @spec MDATA-IMPORT-004, MDATA-IMPORT-005, MDATA-IMPORT-006, MDATA-IMPORT-022
 */
function evaluateCareNavigatorRow(view, { values }, { earlierRows = [] } = {}) {
  const { name, employeeId } = values;
  if (name === '') return skip('Name is required');
  if (employeeId !== '') {
    const earlier = earlierRows.find((r) => lower(r.values?.employeeId) === lower(employeeId));
    if (earlier) return skip(`Duplicate of line ${earlier.line}`);
  }
  const { resolved, unresolved } = resolveProgramTokens(view, values.programs);
  const all = allRecords(view, CARE_NAVIGATORS);
  const sameName = all.filter((r) => !r.deleted && lower(r.name) === lower(name));

  if (employeeId !== '') {
    const owner = all.find((r) => lower(r.employeeId) === lower(employeeId));
    if (owner?.deleted) return skip('Employee ID belongs to a deleted Care Navigator. Restore it first.', unresolved);
    if (owner) {
      if (lower(owner.name) !== lower(name)) return skip(`Employee ID belongs to ${owner.name}`, unresolved);
      return careNavigatorMerge(owner, resolved, unresolved, earlierRows, { matchedBy: 'employee ID' });
    }
    const withoutId = sameName.filter((r) => !r.employeeId);
    if (withoutId.length > 1) return skip('Ambiguous name; several Care Navigators without an employee ID have this name', unresolved);
    if (withoutId.length === 1) {
      const checked = validate(createCareNavigatorRequestSchema.shape.employeeId, employeeId);
      if (!checked.ok) return skip(`employeeId: ${Object.values(checked.fields)[0]}`, unresolved);
      return careNavigatorMerge(withoutId[0], resolved, unresolved, earlierRows, { attachEmployeeId: employeeId, matchedBy: 'by name; attaches the employee ID' });
    }
    const others = sameName.map((r) => r.employeeId).filter(Boolean);
    const notes = others.length > 0 ? [`Other Care Navigators with this name have the employee IDs ${others.join(', ')}`] : [];
    return careNavigatorCreate(name, employeeId, resolved, unresolved, notes);
  }

  if (sameName.length > 1) return skip('Ambiguous name; add employeeId', unresolved);
  if (sameName.length === 1) return careNavigatorMerge(sameName[0], resolved, unresolved, earlierRows, { matchedBy: 'by name' });
  return careNavigatorCreate(name, null, resolved, unresolved);
}

/** Applies one Care Navigator create or merge row. */
// @spec MDATA-IMPORT-014, MDATA-IMPORT-017, MDATA-IMPORT-018
async function commitCareNavigatorRow(tx, row, { importDetails }) {
  const fields = ['name', 'employeeId', 'programCodes', 'status'];
  if (row.outcome === 'create') {
    const id = await tx.allocateId('CN');
    const record = { id, ...row.values, status: 'active', deleted: null };
    await tx.insert(CARE_NAVIGATORS, record);
    await tx.appendAudit({
      action: 'care_navigator.created',
      entityType: 'care_navigator',
      entityId: id,
      programCode: null,
      changes: fields.map((field) => ({ field, from: null, to: record[field] ?? null })),
      details: { import: importDetails },
    });
    return id;
  }
  const current = tx.get(CARE_NAVIGATORS, row.matchedId);
  const next = { ...current, employeeId: current.employeeId ?? row.values.employeeId ?? null, programCodes: union(current.programCodes ?? [], row.values.programCodes) };
  await tx.update(CARE_NAVIGATORS, current.id, next);
  await tx.appendAudit({
    action: 'care_navigator.updated',
    entityType: 'care_navigator',
    entityId: current.id,
    programCode: null,
    changes: changesOf(current, next, ['employeeId', 'programCodes']),
    details: { import: importDetails },
  });
  return current.id;
}

/** The Care Navigator import kind. */
export const careNavigatorImportKind = Object.freeze({
  name: CARE_NAVIGATORS,
  collection: CARE_NAVIGATORS,
  // @spec MDATA-CNIMP-001
  columns: Object.freeze([
    Object.freeze({ name: 'name', aliases: Object.freeze(['care navigator', 'care navigator name']), required: true }),
    Object.freeze({ name: 'programs', aliases: Object.freeze(['program']), required: true }),
    Object.freeze({ name: 'employeeId', aliases: Object.freeze(['employee id', 'agent id']), required: false }),
  ]),
  evaluateRow: evaluateCareNavigatorRow,
  commitRow: commitCareNavigatorRow,
});

// ---------------------------------------------------------------------------
// Flags

const KIND_SPELLINGS = Object.freeze({
  red_flag: 'red_flag',
  'red flag': 'red_flag',
  rf: 'red_flag',
  critical_failure: 'critical_failure',
  'critical failure': 'critical_failure',
  cf: 'critical_failure',
});
const KIND_NAMES = Object.freeze({ red_flag: 'Red Flag', critical_failure: 'Critical Failure' });
const SEVERITIES = Object.freeze(['critical', 'high', 'medium']);
const FLAG_FIELDS = Object.freeze(['code', 'kind', 'name', 'description', 'severity', 'relatedRubricCode', 'programCodes', 'status', 'revision']);

/**
 * One flag row, per the design's flag table.
 * @spec MDATA-FLIMP-002, MDATA-FLIMP-003, MDATA-FLIMP-004, MDATA-FLIMP-005, MDATA-FLIMP-006, MDATA-FLIMP-007, MDATA-FLIMP-008, MDATA-FLIMP-009, MDATA-FLIMP-010, MDATA-FLIMP-011, MDATA-FLIMP-012, MDATA-FLIMP-013
 * @spec MDATA-IMPORT-004, MDATA-IMPORT-005, MDATA-IMPORT-006, MDATA-IMPORT-022
 */
function evaluateFlagRow(view, { values }, { earlierRows = [] } = {}) {
  const code = values.code.toUpperCase();
  if (code === '') return skip('Code is required');
  const earlier = earlierRows.find((r) => typeof r.values?.code === 'string' && r.values.code.toUpperCase() === code);
  if (earlier) return skip(`Duplicate of line ${earlier.line}`);
  const { resolved, unresolved } = resolveProgramTokens(view, values.programs);
  const existing = flagByCode(view, code);
  if (existing?.deleted) return skip('Code belongs to a deleted flag. Restore it first.', unresolved);

  // Own keys only: an inherited name such as `constructor` is not a kind.
  const kind = Object.hasOwn(KIND_SPELLINGS, lower(values.kind)) ? KIND_SPELLINGS[lower(values.kind)] : undefined;
  if (!kind) return skip(`Kind "${values.kind}" is not Red Flag (red_flag, RF) or Critical Failure (critical_failure, CF)`, unresolved);
  const severity = SEVERITIES.find((s) => s === lower(values.severity));
  if (!severity) return skip(`Severity "${values.severity}" is not critical, high or medium`, unresolved);
  if (kind === 'critical_failure' && severity !== 'critical') return skip(`A Critical Failure always has critical severity, not ${severity}`, unresolved);
  let relatedRubricCode = null;
  if (values.relatedRubric !== '') {
    const rubric = rubricByCode(view, values.relatedRubric.toUpperCase());
    if (!rubric || rubric.deleted) return skip(`Rubric ${values.relatedRubric} not found`, unresolved);
    relatedRubricCode = rubric.code;
  }

  if (existing) {
    if (existing.kind !== kind) return skip(`Code ${code} belongs to a ${KIND_NAMES[existing.kind]}, not a ${KIND_NAMES[kind]}`, unresolved);
    const programCodes = union(existing.programCodes ?? [], resolved);
    const adds = programCodes.length > (existing.programCodes ?? []).length;
    const notes = [];
    if (values.name !== existing.name) notes.push(`Not imported: name "${values.name}" (kept "${existing.name}")`);
    if (values.description !== existing.description) notes.push('Not imported: a different description (the current one is kept)');
    if (severity !== existing.severity) notes.push(`Not imported: severity ${severity} (kept ${existing.severity})`);
    return outcome({
      outcome: adds ? 'merge' : 'unchanged',
      reason: adds ? 'Matches by code; adds programs' : 'Nothing to add',
      matchedId: existing.id,
      matchedVersion: existing.version,
      values: {
        code: existing.code,
        kind: existing.kind,
        name: existing.name,
        description: existing.description,
        severity: existing.severity,
        relatedRubricCode: existing.relatedRubricCode ?? null,
        programCodes,
      },
      notes,
      unresolvedProgramTokens: unresolved,
    });
  }

  if (resolved.length === 0) return skip('No program resolved; a new flag needs at least one Active program', unresolved);
  const checked = validate(createFlagRequestSchema, { code, kind, name: values.name, description: values.description, severity, relatedRubricCode, programCodes: resolved });
  if (!checked.ok) return skip(firstProblem(checked), unresolved);
  const { value } = checked;
  return outcome({
    outcome: 'create',
    reason: 'New flag',
    values: {
      code: value.code,
      kind: value.kind,
      name: value.name,
      description: value.description,
      severity: value.severity,
      relatedRubricCode: value.relatedRubricCode ?? null,
      programCodes: [...value.programCodes],
    },
    unresolvedProgramTokens: unresolved,
  });
}

/** Applies one flag create or merge row. */
// @spec MDATA-IMPORT-014, MDATA-IMPORT-017, MDATA-IMPORT-018
async function commitFlagRow(tx, row, { importDetails }) {
  if (row.outcome === 'create') {
    const id = await tx.allocateId('FLG');
    const record = { id, ...row.values, status: 'active', revision: 1, deleted: null };
    await tx.insert(FLAGS, record);
    await tx.appendAudit({
      action: 'flag.created',
      entityType: 'flag',
      entityId: id,
      programCode: null,
      changes: FLAG_FIELDS.map((field) => ({ field, from: null, to: record[field] ?? null })),
      details: { import: importDetails },
    });
    return id;
  }
  const current = tx.get(FLAGS, row.matchedId);
  const next = { ...current, programCodes: union(current.programCodes ?? [], row.values.programCodes) };
  await tx.update(FLAGS, current.id, next);
  await tx.appendAudit({
    action: 'flag.updated',
    entityType: 'flag',
    entityId: current.id,
    programCode: null,
    changes: changesOf(current, next, ['programCodes']),
    details: { import: importDetails },
  });
  return current.id;
}

/** The flag import kind. */
export const flagImportKind = Object.freeze({
  name: FLAGS,
  collection: FLAGS,
  // @spec MDATA-FLIMP-001
  columns: Object.freeze([
    Object.freeze({ name: 'code', aliases: Object.freeze([]), required: true }),
    Object.freeze({ name: 'name', aliases: Object.freeze([]), required: true }),
    Object.freeze({ name: 'description', aliases: Object.freeze([]), required: true }),
    Object.freeze({ name: 'kind', aliases: Object.freeze(['type']), required: true }),
    Object.freeze({ name: 'severity', aliases: Object.freeze([]), required: true }),
    Object.freeze({ name: 'programs', aliases: Object.freeze(['program']), required: true }),
    Object.freeze({ name: 'relatedRubric', aliases: Object.freeze(['rubric']), required: false }),
  ]),
  evaluateRow: evaluateFlagRow,
  commitRow: commitFlagRow,
});

// ---------------------------------------------------------------------------
// Registration and handlers

/**
 * Registers the Care Navigator and flag kinds once per process.
 * @spec MDATA-CSV-001, MDATA-IMPORT-001
 */
export function registerMasterDataImportKinds() {
  for (const kind of [careNavigatorImportKind, flagImportKind]) if (!hasImportKind(kind.name)) registerImportKind(kind);
}

function requireManage(actor, action) {
  if (actor?.capabilities?.has?.(MASTERDATA_MANAGE)) return;
  throw new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role or program access does not allow this action.', details: { action } });
}

/**
 * `POST /api/care-navigators/queries/importPreview` (Administrators only).
 * @spec MDATA-IMPORT-001, MDATA-IMPORT-002, MDATA-WRITE-022
 */
export function careNavigatorImportPreview(view, { input, actor }) {
  requireManage(actor, 'careNavigators.importPreview');
  registerMasterDataImportKinds();
  return runImportPreview(view, CARE_NAVIGATORS, input, actor);
}

/**
 * `POST /api/care-navigators/actions/importCommit` (declared with `masterdata.manage`).
 * @spec MDATA-IMPORT-001, MDATA-IMPORT-010
 */
export function careNavigatorImportCommit(tx, { input, actor }) {
  registerMasterDataImportKinds();
  return runImportCommit(tx, CARE_NAVIGATORS, input, actor);
}

/**
 * `POST /api/flags/queries/importPreview` (Administrators only).
 * @spec MDATA-IMPORT-001, MDATA-IMPORT-002, MDATA-WRITE-022
 */
export function flagImportPreview(view, { input, actor }) {
  requireManage(actor, 'flags.importPreview');
  registerMasterDataImportKinds();
  return runImportPreview(view, FLAGS, input, actor);
}

/**
 * `POST /api/flags/actions/importCommit` (declared with `masterdata.manage`).
 * @spec MDATA-IMPORT-001, MDATA-IMPORT-010
 */
export function flagImportCommit(tx, { input, actor }) {
  registerMasterDataImportKinds();
  return runImportCommit(tx, FLAGS, input, actor);
}
