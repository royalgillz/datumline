// MDATA's create and action handlers of sub-slice 2c and its addendum
// (master-data design: Data Model; Lifecycles; Write Actions and Errors;
// Organization settings; Snippet; data-platform design: Module contracts >
// Action handlers, Check order steps 12 and 13).
//
// Each handler runs inside the action's writer transaction as
// `handler(tx, { input, record, targetId, actor })`. DATA's action entry has
// already applied the platform body rules, rebuilt the Actor, checked the
// target's visibility and baseVersion and asked IAM's canPerform for the
// declared action; the handler then:
//   1. runs the action's request schema (src/domain/schemas/master-data.js):
//      for a record action a failure ends the request here, before the
//      status precondition, as a body schema would;
//   2. checks the status precondition of a record action (409
//      INVALID_TRANSITION);
//   3. adds the rules that read the store: the references the request newly
//      sets (read through `tx`, MDATA-REF-001), the program calendar time
//      zones SLA supports, and the uniqueness rules, each checked on the raw
//      body where its field passed its own rule, and throws the winning error
//      of every failure at once (pickWinningError: DUPLICATE_KEY only when
//      uniqueness is the sole failure, MDATA-ERR-005);
//   4. writes through `tx` only, appends the audit event with `changes` and
//      the `reason`, and returns `{ primary }`.
// Test data only: this module holds no record and no PHI.

import { isDeepStrictEqual } from 'node:util';

import { AppError, invalidTransition } from '../../http/errors.js';
import { DEFAULT_CALENDAR, validateCalendar } from '../../../src/domain/calendars.js';
import {
  activateProgramRequestSchema,
  addEncounterTypeSchema,
  addReturnReasonSchema,
  bulkCareNavigatorStatusSchema,
  careNavigatorUpdateSchema,
  createCareNavigatorRequestSchema,
  createFlagRequestSchema,
  createProgramRequestSchema,
  createRubricRequestSchema,
  createSnippetRequestSchema,
  deactivateCareNavigatorRequestSchema,
  deactivateProgramRequestSchema,
  DEFAULT_CLASSIFICATION_BANDS,
  deleteRequestSchema,
  flagUpdateSchema,
  labelKey,
  LIMITS,
  lifecycleRequestSchema,
  programUpdateSchema,
  removeEncounterTypeSchema,
  removeReturnReasonSchema,
  rubricUpdateSchema,
  setProgramAssignmentSchema,
  snippetUpdateSchema,
  updateEncounterTypeSchema,
  updateOrganizationRequestSchema,
  updateReturnReasonSchema,
} from '../../../src/domain/schemas/master-data.js';

import { allRecords, completenessFailures, DEFAULT_RETURN_REASONS, flagByCode, programByCode, rubricByCode } from './queries.js';
import {
  changesOf,
  checkBody,
  duplicateKey,
  entityReferenced,
  isPlainObject,
  LIFECYCLE_RULES,
  programsAssigningRubric,
  throwAll,
  throwFailures,
  trimmedText,
  unknownProgramCodes,
  validationFailure,
} from './rules.js';

/** The organization section's fields, in the order a save lists them. */
const ORGANIZATION_FIELDS = Object.freeze(['name', 'endorsementLine', 'supportContact', 'timezone']);

const RUBRIC_CODE_RE = /^L(\d+)$/;

// ---------------------------------------------------------------------------
// Shared steps

/** Step 1 of a record action: a body failing its schema ends the request before the status precondition. */
function refuseInvalidBody(schema, input) {
  const { errors, value } = checkBody(schema, input);
  if (errors.count > 0) throw validationFailure(errors.fields);
  return value;
}

/** Audit `changes` of a newly created record: every content field, from null. */
function creationChanges(record, fields) {
  return fields.map((field) => ({ field, from: null, to: record[field] ?? null }));
}

/** The raw entries of a list field, or an empty list when the field is not a list. */
function rawList(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Whether SLA's calendar rules accept `timezone` for a program calendar
 * (SLA-CAL-004), judged by SLA's validateCalendar on the default calendar in
 * that zone.
 */
function isProgramCalendarTimezone(timezone) {
  const result = validateCalendar({ ...DEFAULT_CALENDAR, workingDays: [...DEFAULT_CALENDAR.workingDays], timezone, holidays: [] });
  return !Object.keys(result?.fields ?? {}).some((path) => path === 'timezone' || path.startsWith('timezone.'));
}

/** Reports the program codes of a raw list that name no program, at `path`, unless the list already failed its rule. */
function checkProgramCodes(tx, raw, path, errors) {
  if (errors.has(path) || !Array.isArray(raw)) return;
  const unknown = unknownProgramCodes(tx, raw);
  if (unknown.length > 0) errors.add(path, `No program has the code ${unknown.join(', ')}. Choose existing programs by their code.`);
}

/** Reports a rubric code tag or reference that names no rubric, or only a soft-deleted one. */
function checkRubricReference(tx, raw, path, errors) {
  const code = trimmedText(raw);
  if (errors.has(path) || !code) return;
  const rubric = rubricByCode(tx, code);
  if (!rubric || rubric.deleted) errors.add(path, `No rubric has the code ${code}. Choose a rubric that is not deleted.`);
}

/** Reports a flag code tag that names no flag, or only a soft-deleted one. */
function checkFlagReference(tx, raw, path, errors) {
  const code = trimmedText(raw);
  if (errors.has(path) || !code) return;
  const flag = flagByCode(tx, code);
  if (!flag || flag.deleted) errors.add(path, `No flag has the code ${code}. Choose a flag that is not deleted.`);
}

// ---------------------------------------------------------------------------
// Program create and activation

/**
 * The store rules of a program create: assigned rubrics Active and not
 * deleted, a time zone SLA's calendars support, the code and the name not yet
 * taken, and labels and codes unique inside the given lists.
 */
function programStoreRules(tx, input, errors) {
  const duplicates = [];

  rawList(input.rubrics).forEach((entry, i) => {
    const path = `rubrics.${i}.rubricCode`;
    const code = trimmedText(entry?.rubricCode);
    if (errors.has(path) || !code) return;
    const rubric = rubricByCode(tx, code);
    if (!rubric) errors.add(path, `No rubric has the code ${code}.`);
    else if (rubric.deleted) errors.add(path, `Rubric ${code} is deleted. Choose an active rubric.`);
    else if (rubric.status !== 'active') errors.add(path, `Rubric ${code} is inactive. Choose an active rubric.`);
  });

  const timezone = trimmedText(input.timezone);
  if (!errors.has('timezone') && timezone !== null && !isProgramCalendarTimezone(timezone)) {
    errors.add('timezone', 'Choose a time zone that program calendars support: America/New_York, America/Chicago, America/Denver, America/Los_Angeles, Asia/Karachi or UTC.');
  }

  const labels = new Set();
  rawList(input.encounterTypes).forEach((entry, i) => {
    const path = `encounterTypes.${i}.label`;
    const label = trimmedText(entry?.label);
    if (errors.has(path) || !label) return;
    const key = labelKey(label);
    if (labels.has(key)) {
      duplicates.push(duplicateKey({ collection: 'programs', key: 'encounterTypes.label', path, message: 'Another encounter type in this program has this label.' }));
    }
    labels.add(key);
  });

  const reasonCodes = new Set();
  const reasonLabels = new Set();
  rawList(input.returnReasons).forEach((entry, i) => {
    const codePath = `returnReasons.${i}.code`;
    const code = trimmedText(entry?.code)?.toLowerCase();
    if (!errors.has(codePath) && code) {
      if (reasonCodes.has(code)) {
        duplicates.push(duplicateKey({ collection: 'programs', key: 'returnReasons.code', path: codePath, message: 'Another return reason in this program has this code.' }));
      }
      reasonCodes.add(code);
    }
    const labelPath = `returnReasons.${i}.label`;
    const label = trimmedText(entry?.label);
    if (!errors.has(labelPath) && label) {
      const key = labelKey(label);
      if (reasonLabels.has(key)) {
        duplicates.push(duplicateKey({ collection: 'programs', key: 'returnReasons.label', path: labelPath, message: 'Another return reason in this program has this label.' }));
      }
      reasonLabels.add(key);
    }
  });

  // Uniqueness against the store last (Check order step 13.5).
  const code = trimmedText(input.programCode)?.toUpperCase();
  if (!errors.has('programCode') && code && programByCode(tx, code)) {
    duplicates.push(
      duplicateKey({ collection: 'programs', key: 'programCode', path: 'programCode', message: `A program with the code ${code} already exists. Program codes are never reused.` }),
    );
  }
  const name = trimmedText(input.name);
  if (!errors.has('name') && name && allRecords(tx, 'programs').some((program) => String(program?.name ?? '').trim().toLowerCase() === name.toLowerCase())) {
    duplicates.push(duplicateKey({ collection: 'programs', key: 'name', path: 'name', message: 'Another program already has this name.' }));
  }
  return duplicates;
}

/**
 * POST /api/programs: creates an Inactive program and, in the same
 * transaction, runs SLA's program initialization (calendar, SLA
 * configuration, breach categories), so a program never exists without a
 * calendar.
 * @param {object} tx
 * @param {{ input: object, actor: object }} ctx
 * @param {{ initializeProgramSla?: Function }} [deps] SLA's initializeProgramSla (default: through tx.use)
 */
// @spec MDATA-PROG-001, MDATA-PROG-002, MDATA-PROG-003, MDATA-PROG-004, MDATA-PROG-005, MDATA-PROG-006, MDATA-PROG-007, MDATA-PROG-008, MDATA-PROG-009, MDATA-PROG-010, MDATA-PROG-011, MDATA-PROG-012, MDATA-PROG-013, MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003, MDATA-BAND-004, MDATA-BAND-007, MDATA-PLIFE-001, MDATA-PLIFE-002, MDATA-PLIFE-003, MDATA-PLIFE-004, MDATA-PLIFE-005, MDATA-PLIFE-023, MDATA-ENC-002, MDATA-ENC-003, MDATA-ENC-004, MDATA-RTN-001, MDATA-RTN-002, MDATA-RTN-003, MDATA-RTN-004, MDATA-RTN-005, MDATA-RTN-006, MDATA-RTN-007, MDATA-RTN-008, MDATA-RTN-009, MDATA-WRITE-007, MDATA-AUDIT-001
export async function createProgram(tx, { input, actor }, deps = {}) {
  const { errors, value } = checkBody(createProgramRequestSchema, input);
  const duplicates = programStoreRules(tx, input, errors);
  throwFailures(errors, duplicates);

  const encounterTypes = [];
  for (const { label } of value.encounterTypes ?? []) encounterTypes.push({ id: await tx.allocateId('ENT'), label, status: 'active' });
  const timezone = value.timezone ?? DEFAULT_CALENDAR.timezone;
  const program = {
    id: value.programCode,
    name: value.name,
    description: value.description ?? '',
    rubrics: (value.rubrics ?? []).map(({ rubricCode, weight }) => ({ rubricCode, weight })),
    classificationBands: (value.classificationBands ?? DEFAULT_CLASSIFICATION_BANDS).map(({ key, minScore }) => ({ key, minScore })),
    encounterTypes,
    returnReasons: (value.returnReasons ?? DEFAULT_RETURN_REASONS).map(({ code, label }) => ({ code, label, status: 'active' })),
    status: 'inactive',
    revision: 1,
  };
  await tx.insert('programs', program);
  await tx.appendAudit({
    action: 'program.created',
    entityType: 'program',
    entityId: program.id,
    programCode: program.id,
    // The program code is the program's `id`, chosen by the Administrator, so
    // it is listed like the other content fields (MDATA-AUDIT-007).
    changes: creationChanges(program, ['id', 'name', 'description', 'rubrics', 'classificationBands', 'encounterTypes', 'returnReasons', 'status', 'revision']),
    details: { timezone },
  });

  const initializeProgramSla = deps.initializeProgramSla ?? tx.use?.('sla.initializeProgramSla');
  if (typeof initializeProgramSla !== 'function') {
    throw new Error("The program create needs SLA's initializeProgramSla; assemble the sla component.");
  }
  await initializeProgramSla(tx, { programCode: program.id, timezone, actorUserId: actor?.userId ?? null, now: tx.now });

  return { primary: { collection: 'programs', id: program.id } };
}

/**
 * POST /api/programs/:programCode/actions/activate: a complete Inactive
 * program becomes Active; `status` is not revision-bearing, so only
 * `version` moves.
 */
// @spec MDATA-PLIFE-006, MDATA-PLIFE-007, MDATA-PLIFE-008, MDATA-PLIFE-009, MDATA-PLIFE-010, MDATA-PROG-014, MDATA-RTN-010, MDATA-RTN-011, MDATA-LIFE-006, MDATA-REV-002, MDATA-REC-007, MDATA-WRITE-008, MDATA-ERR-002, MDATA-ERR-007, MDATA-AUDIT-001
// @spec MDATA-PLIFE-020, EVAL-IFACE-014, SLA-ATTEMPT-020
export async function activateProgram(tx, { input, record }) {
  const { errors, value } = checkBody(activateProgramRequestSchema, input);
  const failures = [];
  if (record.status !== 'inactive') {
    failures.push(invalidTransition(record, ['inactive'], { message: `Program ${record.id} is already active.` }));
  } else {
    const incomplete = completenessFailures(tx, record);
    if (Object.keys(incomplete).length > 0) {
      failures.push(
        new AppError({
          code: 'PROGRAM_INCOMPLETE',
          status: 422,
          message: `Program ${record.id} is not complete yet. Fix the listed items, then activate it.`,
          fields: incomplete,
        }),
      );
    }
  }
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);

  await tx.update('programs', record.id, { ...record, status: 'active' }, { baseVersion: value.baseVersion });
  await tx.appendAudit({
    action: 'program.activated',
    entityType: 'program',
    entityId: record.id,
    programCode: record.id,
    reason: value.reason || null,
    changes: [{ field: 'status', from: 'inactive', to: 'active' }],
  });
  return { primary: { collection: 'programs', id: record.id } };
}

// ---------------------------------------------------------------------------
// Rubric create

/**
 * POST /api/rubrics: creates an Active library rubric with the next code
 * `L<n>` (one more than the highest among every rubric record, soft-deleted
 * ones included, so a code is never reused). A category matching an existing
 * one case-insensitively is stored with the existing spelling.
 */
// @spec MDATA-RUB-001, MDATA-RUB-002, MDATA-RUB-003, MDATA-RUB-004, MDATA-RUB-005, MDATA-RUB-006, MDATA-RUB-007, MDATA-RUB-008, MDATA-RUB-009, MDATA-RUB-010, MDATA-RUB-011, MDATA-RUB-012, MDATA-WRITE-011, MDATA-AUDIT-003
export async function createRubric(tx, { input }) {
  const { errors, value } = checkBody(createRubricRequestSchema, input);
  const rubrics = allRecords(tx, 'rubrics');
  const duplicates = [];
  const name = trimmedText(input.name);
  if (!errors.has('name') && name && rubrics.some((rubric) => rubric && !rubric.deleted && String(rubric.name ?? '').trim().toLowerCase() === name.toLowerCase())) {
    duplicates.push(duplicateKey({ collection: 'rubrics', key: 'name', path: 'name', message: 'Another rubric already has this name.' }));
  }
  throwFailures(errors, duplicates);

  let category = value.category ?? '';
  if (category.length > 0) {
    const existing = rubrics.find((rubric) => typeof rubric?.category === 'string' && rubric.category.length > 0 && rubric.category.toLowerCase() === category.toLowerCase());
    if (existing) category = existing.category;
  }
  const highest = rubrics.reduce((max, rubric) => {
    const match = RUBRIC_CODE_RE.exec(String(rubric?.code ?? ''));
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);

  const id = await tx.allocateId('RUB');
  const rubric = {
    id,
    code: `L${highest + 1}`,
    name: value.name,
    description: value.description ?? '',
    category,
    ratingGuidance: { ...(value.ratingGuidance ?? {}) },
    naCriteria: value.naCriteria ?? '',
    status: 'active',
    revision: 1,
    deleted: null,
  };
  await tx.insert('rubrics', rubric);
  await tx.appendAudit({
    action: 'rubric.created',
    entityType: 'rubric',
    entityId: id,
    programCode: null,
    changes: creationChanges(rubric, ['code', 'name', 'description', 'category', 'ratingGuidance', 'naCriteria', 'status', 'revision']),
  });
  return { primary: { collection: 'rubrics', id } };
}

// ---------------------------------------------------------------------------
// Flag create

/**
 * POST /api/flags: creates an Active flag. The code is unique across both
 * kinds and every flag record, soft-deleted ones included; a related rubric
 * must not be soft-deleted; every program must exist (an Inactive program
 * included). The flag-to-program association is stored only on
 * `programCodes`.
 */
// @spec MDATA-FLAG-001, MDATA-FLAG-002, MDATA-FLAG-003, MDATA-FLAG-004, MDATA-FLAG-005, MDATA-FLAG-006, MDATA-FLAG-008, MDATA-FLAG-009, MDATA-FLAG-010, MDATA-FLAG-011, MDATA-FLAG-012, MDATA-FLAG-013, MDATA-FLAG-015, MDATA-FLAG-016, MDATA-FLAG-017, MDATA-FLAG-020, MDATA-FLAG-021, MDATA-ASSIGN-001, MDATA-ASSIGN-014, MDATA-REC-015, MDATA-REF-001, MDATA-WRITE-013, MDATA-AUDIT-004
export async function createFlag(tx, { input }) {
  const { errors, value } = checkBody(createFlagRequestSchema, input);
  checkRubricReference(tx, input.relatedRubricCode, 'relatedRubricCode', errors);
  checkProgramCodes(tx, input.programCodes, 'programCodes', errors);
  const duplicates = [];
  const code = trimmedText(input.code)?.toUpperCase();
  if (!errors.has('code') && code && flagByCode(tx, code)) {
    duplicates.push(duplicateKey({ collection: 'flags', key: 'code', path: 'code', message: `A flag with the code ${code} already exists. Flag codes are never reused.` }));
  }
  throwFailures(errors, duplicates);

  const id = await tx.allocateId('FLG');
  const flag = {
    id,
    code: value.code,
    kind: value.kind,
    name: value.name,
    description: value.description,
    severity: value.severity,
    relatedRubricCode: value.relatedRubricCode ?? null,
    programCodes: [...value.programCodes],
    status: 'active',
    revision: 1,
    deleted: null,
  };
  await tx.insert('flags', flag);
  await tx.appendAudit({
    action: 'flag.created',
    entityType: 'flag',
    entityId: id,
    programCode: null,
    changes: creationChanges(flag, ['code', 'kind', 'name', 'description', 'severity', 'relatedRubricCode', 'programCodes', 'status', 'revision']),
  });
  return { primary: { collection: 'flags', id } };
}

// ---------------------------------------------------------------------------
// Care Navigator create and deactivate

/**
 * POST /api/care-navigators: creates an Active Care Navigator holding only
 * name, employeeId, programCodes and status. Names need not be unique; the
 * employee ID is unique case-insensitively across every record, soft-deleted
 * ones included.
 */
// @spec MDATA-CN-001, MDATA-CN-002, MDATA-CN-003, MDATA-CN-004, MDATA-CN-005, MDATA-CN-006, MDATA-CN-007, MDATA-CN-008, MDATA-CN-009, MDATA-CN-010, MDATA-CN-011, MDATA-CN-012, MDATA-ASSIGN-014, MDATA-REC-015, MDATA-WRITE-015, MDATA-AUDIT-005
export async function createCareNavigator(tx, { input }) {
  const { errors, value } = checkBody(createCareNavigatorRequestSchema, input);
  checkProgramCodes(tx, input.programCodes, 'programCodes', errors);
  const duplicates = [];
  const employeeId = trimmedText(input.employeeId);
  if (!errors.has('employeeId') && employeeId) {
    const folded = employeeId.toLowerCase();
    if (allRecords(tx, 'careNavigators').some((cn) => typeof cn?.employeeId === 'string' && cn.employeeId.toLowerCase() === folded)) {
      duplicates.push(duplicateKey({ collection: 'careNavigators', key: 'employeeId', path: 'employeeId', message: 'Another Care Navigator already has this employee ID.' }));
    }
  }
  throwFailures(errors, duplicates);

  const id = await tx.allocateId('CN');
  const careNavigator = { id, name: value.name, employeeId: value.employeeId ?? null, programCodes: [...value.programCodes], status: 'active', deleted: null };
  await tx.insert('careNavigators', careNavigator);
  await tx.appendAudit({
    action: 'care_navigator.created',
    entityType: 'care_navigator',
    entityId: id,
    programCode: null,
    changes: creationChanges(careNavigator, ['name', 'employeeId', 'programCodes', 'status']),
  });
  return { primary: { collection: 'careNavigators', id } };
}

/**
 * POST /api/care-navigators/:id/actions/deactivate: an Active Care
 * Navigator becomes Inactive, with or without a reason, whether or not an
 * evaluation names them; they stop being offered for new evaluations.
 */
// @spec MDATA-LIFE-003, MDATA-LIFE-007, MDATA-REF-006, MDATA-CN-015, MDATA-WRITE-016, MDATA-AUDIT-005
export async function deactivateCareNavigator(tx, { input, record }) {
  const value = refuseInvalidBody(deactivateCareNavigatorRequestSchema, input);
  if (record.status !== 'active') throw invalidTransition(record, ['active'], { message: 'This Care Navigator is already inactive.' });

  await tx.update('careNavigators', record.id, { ...record, status: 'inactive' }, { baseVersion: value.baseVersion });
  await tx.appendAudit({
    action: 'care_navigator.deactivated',
    entityType: 'care_navigator',
    entityId: record.id,
    programCode: null,
    reason: value.reason || null,
    changes: [{ field: 'status', from: 'active', to: 'inactive' }],
  });
  return { primary: { collection: 'careNavigators', id: record.id } };
}

// ---------------------------------------------------------------------------
// Organization settings

/**
 * POST /api/settings/settings/actions/updateOrganization: saves the whole
 * `settings.organization` section and keeps every other section, known or
 * not. The first save of a never-saved section is always a change, listing
 * every field from null; a later save equal to the saved values after
 * trimming is refused with "Nothing to change.".
 */
// @spec MDATA-ORG-001, MDATA-ORG-002, MDATA-ORG-003, MDATA-ORG-004, MDATA-ORG-005, MDATA-ORG-006, MDATA-ORG-008, MDATA-ORG-017, MDATA-ORG-020, MDATA-ORG-021, MDATA-WRITE-017, MDATA-AUDIT-006, MDATA-AUDIT-007, MDATA-AUDIT-008
export async function updateOrganization(tx, { input, record }) {
  const value = refuseInvalidBody(updateOrganizationRequestSchema, input);
  const next = Object.fromEntries(ORGANIZATION_FIELDS.map((field) => [field, value.organization[field]]));
  const saved = Object.hasOwn(record, 'organization') && isPlainObject(record.organization) ? record.organization : null;
  const changes = ORGANIZATION_FIELDS.filter((field) => !saved || saved[field] !== next[field]).map((field) => ({
    field: `organization.${field}`,
    from: saved ? (saved[field] ?? null) : null,
    to: next[field],
  }));
  if (changes.length === 0) throw validationFailure({ organization: 'Nothing to change.' }, 'Nothing to change.');

  await tx.update('settings', record.id, { ...record, organization: next }, { baseVersion: value.baseVersion });
  await tx.appendAudit({
    action: 'settings.organization_updated',
    entityType: 'settings',
    entityId: record.id,
    programCode: null,
    changes,
  });
  return { primary: { collection: 'settings', id: record.id } };
}

// ---------------------------------------------------------------------------
// Snippet create (sub-slice 2c addendum)

/**
 * POST /api/snippets (`snippets.create`, the create the seed calls): an
 * Active program-scoped snippet. The request schema refuses placeholders
 * other than {rubric}, {timestamp} and {flag} and any MRN-like digit run; the
 * handler requires an existing program and tags naming a rubric or flag that
 * is not soft-deleted, and a title unique case-insensitively among
 * non-deleted snippets of the same program and field kind.
 */
// @spec MDATA-SNIP-001, MDATA-SNIP-002, MDATA-SNIP-003, MDATA-SNIP-004, MDATA-SNIP-005, MDATA-SNIP-006, MDATA-SNIP-007, MDATA-SNIP-008, MDATA-SNIP-009, MDATA-SNIP-010, MDATA-SNIP-011, MDATA-SNIP-012, MDATA-SNIP-013, MDATA-SNIP-014, MDATA-WRITE-021, MDATA-AUDIT-010
export async function createSnippet(tx, { input }) {
  const { errors, value } = checkBody(createSnippetRequestSchema, input);
  const programCode = trimmedText(input.programCode);
  if (!errors.has('programCode') && programCode && !programByCode(tx, programCode)) {
    errors.add('programCode', `No program has the code ${programCode}.`);
  }
  checkRubricReference(tx, input.rubricCode, 'rubricCode', errors);
  checkFlagReference(tx, input.flagCode, 'flagCode', errors);

  const duplicates = [];
  const title = trimmedText(input.title);
  if (!errors.has('title') && title && programCode && typeof input.fieldKind === 'string') {
    const folded = title.toLowerCase();
    const taken = allRecords(tx, 'snippets').some(
      (snippet) => snippet && !snippet.deleted && snippet.programCode === programCode && snippet.fieldKind === input.fieldKind && String(snippet.title ?? '').trim().toLowerCase() === folded,
    );
    if (taken) {
      duplicates.push(duplicateKey({ collection: 'snippets', key: 'title', path: 'title', message: 'Another snippet of this program and field kind already has this title.' }));
    }
  }
  throwFailures(errors, duplicates);

  const id = await tx.allocateId('SNP');
  const snippet = {
    id,
    programCode: value.programCode,
    fieldKind: value.fieldKind,
    title: value.title,
    body: value.body,
    rubricCode: value.rubricCode ?? null,
    ratingBand: value.ratingBand ?? null,
    flagCode: value.flagCode ?? null,
    status: 'active',
    deleted: null,
  };
  await tx.insert('snippets', snippet);
  await tx.appendAudit({
    action: 'snippet.created',
    entityType: 'snippet',
    entityId: id,
    programCode: snippet.programCode,
    changes: creationChanges(snippet, ['programCode', 'fieldKind', 'title', 'body', 'rubricCode', 'ratingBand', 'flagCode', 'status']),
  });
  return { primary: { collection: 'snippets', id } };
}

// ---------------------------------------------------------------------------
// Slice 10: updates, lifecycle, list entries, flag assignment, bulk status
// and program deactivation (master-data design: Write Actions and Errors;
// Lifecycles; Referential Rules; Configuration Changes and Revisions;
// Flag-to-program association; Deactivation with open work).
//
// The slice-10 handlers take a third argument `deps`, bound by
// server/components/mdata.js: `referencesTo(tx, entityType, id)` (the
// in-transaction reference count), `programOpenWork(tx, programCode)` (EVAL's
// open-work list) and, for the shared lifecycle handlers, `collection`.
// Every failure of one request is collected and the winner picked by DATA's
// check order and MDATA's ranking (status precondition, ENTITY_REFERENCED,
// OPEN_WORK_CONFIRMATION_REQUIRED, then VALIDATION_FAILED, uniqueness last),
// so the response lists every failing path.

const PROGRAM_CONTENT_FIELDS = Object.freeze(['name', 'description', 'rubrics', 'classificationBands']);
const PROGRAM_REVISION_FIELDS = Object.freeze(['name', 'rubrics', 'classificationBands']);
const FLAG_KIND_LABELS = Object.freeze({ red_flag: 'Red Flag', critical_failure: 'Critical Failure' });

function primaryOf(collection, record) {
  return { primary: { collection, id: record.id } };
}

/** Writes `next` over `record` with the request's baseVersion and appends one audit event. */
async function writeAudited(tx, { collection, record, next, baseVersion, audit }) {
  await tx.update(collection, record.id, next, { baseVersion });
  await tx.appendAudit(audit);
  return primaryOf(collection, record);
}

/** A rubric code the request newly adds to a program must name an Active, non-deleted rubric (MDATA-PROG-011). */
function checkAddedRubrics(tx, rawRubrics, storedCodes, errors) {
  rawList(rawRubrics).forEach((entry, i) => {
    const path = `rubrics.${i}.rubricCode`;
    const code = trimmedText(entry?.rubricCode);
    // An entry already assigned is a historical reference and is not rechecked (MDATA-REF-010).
    if (errors.has(path) || !code || storedCodes.has(code)) return;
    const rubric = rubricByCode(tx, code);
    if (!rubric) errors.add(path, `No rubric has the code ${code}.`);
    else if (rubric.deleted) errors.add(path, `Rubric ${code} is deleted. Choose an active rubric.`);
    else if (rubric.status !== 'active') errors.add(path, `Rubric ${code} is inactive. Choose an active rubric.`);
  });
}

const failedUnder = (errors, field) => Object.keys(errors.fields).some((path) => path === field || path.startsWith(`${field}.`));

/**
 * When an Active program's update already fails another rule, adds the
 * completeness failures of the program the fields that passed their rules
 * would leave, so the one response lists every failing path (master-data
 * design, Write Actions and Errors). A path under a field that already failed
 * is not added.
 */
function addCompletenessOfPassingFields(tx, input, record, errors) {
  const next = { ...record };
  for (const field of PROGRAM_CONTENT_FIELDS) {
    if (input[field] === undefined || failedUnder(errors, field)) continue;
    const parsed = programUpdateSchema.shape[field].safeParse(input[field]);
    if (parsed.success) next[field] = parsed.data;
  }
  for (const [path, message] of Object.entries(completenessFailures(tx, next))) {
    if (!failedUnder(errors, path.split('.')[0])) errors.add(path, message);
  }
}

/**
 * POST /api/programs/:programCode/actions/update: replaces each present
 * content field; an Active program must stay complete; `revision` rises by
 * one when a revision-bearing field changes; a request that changes nothing
 * writes nothing.
 */
// @spec MDATA-PROG-005, MDATA-PROG-006, MDATA-PROG-007, MDATA-PROG-008, MDATA-PROG-010, MDATA-PROG-011, MDATA-PROG-012, MDATA-PROG-015, MDATA-PROG-016, MDATA-PROG-017, MDATA-PROG-020, MDATA-RTN-020, MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003, MDATA-REV-001, MDATA-REV-002, MDATA-REV-007, MDATA-REV-008, MDATA-REV-009, MDATA-REF-010, MDATA-WRITE-009, MDATA-AUDIT-001
export async function updateProgram(tx, { input, record }) {
  const { errors, value } = checkBody(programUpdateSchema, input);
  checkAddedRubrics(tx, input.rubrics, new Set(rawList(record.rubrics).map((entry) => entry?.rubricCode)), errors);
  const duplicates = [];
  const name = trimmedText(input.name);
  if (!errors.has('name') && name && allRecords(tx, 'programs').some((p) => p.id !== record.id && String(p?.name ?? '').trim().toLowerCase() === name.toLowerCase())) {
    duplicates.push(duplicateKey({ collection: 'programs', key: 'name', path: 'name', message: 'Another program already has this name.' }));
  }
  if (record.status === 'active' && (errors.count > 0 || duplicates.length > 0)) addCompletenessOfPassingFields(tx, input, record, errors);
  throwFailures(errors, duplicates);

  const next = { ...record };
  if (value.name !== undefined) next.name = value.name;
  if (value.description !== undefined) next.description = value.description;
  if (value.rubrics !== undefined) next.rubrics = value.rubrics.map(({ rubricCode, weight }) => ({ rubricCode, weight }));
  if (value.classificationBands !== undefined) next.classificationBands = value.classificationBands.map(({ key, minScore }) => ({ key, minScore }));
  const changes = changesOf(record, next, PROGRAM_CONTENT_FIELDS);
  if (changes.length === 0) return primaryOf('programs', record);

  if (record.status === 'active') {
    const incomplete = completenessFailures(tx, next);
    if (Object.keys(incomplete).length > 0) {
      throw validationFailure(incomplete, `Program ${record.id} is active and must stay complete. Fix the listed items.`);
    }
  }
  if (changes.some((change) => PROGRAM_REVISION_FIELDS.includes(change.field))) next.revision = record.revision + 1;
  return writeAudited(tx, {
    collection: 'programs',
    record,
    next,
    baseVersion: value.baseVersion,
    audit: { action: 'program.updated', entityType: 'program', entityId: record.id, programCode: record.id, reason: value.reason || null, changes },
  });
}

/**
 * POST /api/programs/:programCode/actions/deactivate: an Active program
 * becomes Inactive. EVAL's open work is recomputed inside the transaction;
 * while it is not empty the request needs `confirmOpenWork: true`. Nothing
 * else changes: no evaluation, SLA attempt or assignment.
 * @param {{ programOpenWork: Function }} deps
 */
// @spec MDATA-PLIFE-011, MDATA-PLIFE-012, MDATA-PLIFE-013, MDATA-PLIFE-018, MDATA-PLIFE-020, MDATA-LIFE-007, MDATA-REV-002, MDATA-WRITE-018, MDATA-ERR-007, MDATA-AUDIT-001, EVAL-IFACE-013, EVAL-IFACE-014, SLA-ATTEMPT-020
export async function deactivateProgram(tx, { input, record }, { programOpenWork }) {
  const { errors, value } = checkBody(deactivateProgramRequestSchema, input);
  const failures = [];
  if (record.status !== 'active') {
    failures.push(invalidTransition(record, ['active'], { message: `Program ${record.id} is already inactive.` }));
  } else {
    const openWork = await programOpenWork(tx, record.id);
    if (openWork.length > 0 && input.confirmOpenWork !== true) {
      failures.push(
        new AppError({
          code: 'OPEN_WORK_CONFIRMATION_REQUIRED',
          status: 409,
          message: `Program ${record.id} has open work. Confirm that the open work stays open, then deactivate it.`,
          details: { openWork },
        }),
      );
    }
  }
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);

  return writeAudited(tx, {
    collection: 'programs',
    record,
    next: { ...record, status: 'inactive' },
    baseVersion: value.baseVersion,
    audit: {
      action: 'program.deactivated',
      entityType: 'program',
      entityId: record.id,
      programCode: record.id,
      reason: value.reason || null,
      changes: [{ field: 'status', from: 'active', to: 'inactive' }],
    },
  });
}

/**
 * POST /api/programs/queries/deactivationPreview `{ programCode }`:
 * `{ programCode, openWork }` from EVAL's `programOpenWork`; Administrators
 * only, an unknown program `404 NOT_FOUND`.
 * @param {{ programOpenWork: Function }} deps
 */
// @spec MDATA-PLIFE-017, MDATA-READ-031, MDATA-WRITE-022
export async function deactivationPreviewQuery(view, { input, actor }, { programOpenWork }) {
  if (actor?.capabilities?.has?.('masterdata.manage') !== true) {
    throw new AppError({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Your role or program access does not allow this action.',
      details: { action: 'programs.deactivationPreview' },
    });
  }
  const program = programByCode(view, input.programCode);
  if (!program) throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
  return { programCode: program.id, openWork: await programOpenWork(view, program.id) };
}

// ---------------------------------------------------------------------------
// Encounter type and return reason entries

/** Moves the entry at `from` to `to` in a copy of the list. */
function moved(list, from, to) {
  const next = [...list];
  const [entry] = next.splice(from, 1);
  next.splice(to, 0, entry);
  return next;
}

/** Reports a `position` beyond the last place the entry can take. */
function checkPosition(raw, last, errors) {
  if (errors.has('position') || !Number.isInteger(raw) || raw <= last) return;
  errors.add('position', `Choose a position from 0 to ${last}.`);
}

/** The list-entry audit event of a program. */
function entryAudit(record, action, field, next, reason) {
  return { action, entityType: 'program', entityId: record.id, programCode: record.id, reason: reason || null, changes: changesOf(record, { ...record, [field]: next }, [field]) };
}

const encounterTypeDuplicate = () =>
  duplicateKey({ collection: 'programs', key: 'encounterTypes.label', path: 'label', message: 'Another encounter type in this program has this label.' });

/** A label equal, after collapsing whitespace and case, to another entry's label in the list. */
function labelTaken(list, raw, exceptIndex = -1) {
  const label = trimmedText(raw);
  return Boolean(label) && list.some((entry, i) => i !== exceptIndex && labelKey(entry?.label ?? '') === labelKey(label));
}

/** True when the entry at `index` is the last Active entry of an Active program. */
function isLastActive(record, list, index) {
  return record.status === 'active' && list[index]?.status === 'active' && !list.some((entry, i) => i !== index && entry?.status === 'active');
}

/** The entry after an update: label and status as sent, then moved to `position`. */
function updatedList(list, index, value) {
  const entry = { ...list[index] };
  if (value.label !== undefined) entry.label = value.label;
  if (value.status !== undefined) entry.status = value.status;
  const next = list.map((e, i) => (i === index ? entry : e));
  return value.position === undefined ? next : moved(next, index, value.position);
}

/** POST /api/programs/:programCode/actions/addEncounterType. */
// @spec MDATA-ENC-001, MDATA-ENC-002, MDATA-ENC-003, MDATA-ENC-004, MDATA-ENC-005, MDATA-PLIFE-014, MDATA-REV-002, MDATA-WRITE-010, MDATA-AUDIT-002
export async function addEncounterType(tx, { input, record }) {
  const { errors, value } = checkBody(addEncounterTypeSchema, input);
  const list = rawList(record.encounterTypes);
  if (list.length >= LIMITS.encounterTypes) errors.add('encounterTypes', `A program holds at most ${LIMITS.encounterTypes} encounter types. Remove one first.`);
  checkPosition(input.position, list.length, errors);
  const duplicates = !errors.has('label') && labelTaken(list, input.label) ? [encounterTypeDuplicate()] : [];
  throwFailures(errors, duplicates);

  const next = [...list];
  next.splice(value.position ?? list.length, 0, { id: await tx.allocateId('ENT'), label: value.label, status: 'active' });
  return writeAudited(tx, {
    collection: 'programs',
    record,
    next: { ...record, encounterTypes: next },
    baseVersion: value.baseVersion,
    audit: entryAudit(record, 'program.encounter_type_added', 'encounterTypes', next),
  });
}

/** POST /api/programs/:programCode/actions/updateEncounterType: label, status or position; the ENT- ID is kept. */
// @spec MDATA-ENC-002, MDATA-ENC-003, MDATA-ENC-005, MDATA-ENC-006, MDATA-ENC-007, MDATA-ENC-012, MDATA-PLIFE-014, MDATA-REV-002, MDATA-WRITE-010, MDATA-AUDIT-002
export async function updateEncounterType(tx, { input, record }) {
  const { errors, value } = checkBody(updateEncounterTypeSchema, input);
  const list = rawList(record.encounterTypes);
  const index = list.findIndex((entry) => entry?.id === input.encounterTypeId);
  if (!errors.has('encounterTypeId') && index < 0) errors.add('encounterTypeId', 'No encounter type with this ID is listed in the program.');
  const duplicates = index >= 0 && !errors.has('label') && labelTaken(list, input.label, index) ? [encounterTypeDuplicate()] : [];
  if (index >= 0 && !errors.has('status') && input.status === 'inactive' && isLastActive(record, list, index)) {
    errors.add('status', 'Keep at least one active encounter type while the program is active.');
  }
  checkPosition(input.position, list.length - 1, errors);
  throwFailures(errors, duplicates);

  const next = updatedList(list, index, value);
  if (isDeepStrictEqual(next, list)) return primaryOf('programs', record);
  return writeAudited(tx, {
    collection: 'programs',
    record,
    next: { ...record, encounterTypes: next },
    baseVersion: value.baseVersion,
    audit: entryAudit(record, 'program.encounter_type_updated', 'encounterTypes', next),
  });
}

/** POST /api/programs/:programCode/actions/removeEncounterType: only an unreferenced entry that is not the last Active one of an Active program. */
// @spec MDATA-ENC-008, MDATA-ENC-009, MDATA-ENC-010, MDATA-ENC-011, MDATA-PLIFE-014, MDATA-REF-008, MDATA-WRITE-010, MDATA-AUDIT-002
export async function removeEncounterType(tx, { input, record }, { referencesTo }) {
  const { errors, value } = checkBody(removeEncounterTypeSchema, input);
  const list = rawList(record.encounterTypes);
  const index = list.findIndex((entry) => entry?.id === input.encounterTypeId);
  const failures = [];
  if (!errors.has('encounterTypeId') && index < 0) errors.add('encounterTypeId', 'No encounter type with this ID is listed in the program.');
  if (index >= 0) {
    if (isLastActive(record, list, index)) errors.add('encounterTypeId', 'Keep at least one active encounter type while the program is active.');
    const { total, byKind } = await referencesTo(tx, 'encounterType', list[index].id);
    if (total > 0) failures.push(entityReferenced({ message: `Evaluations record the encounter type ${list[index].label}. Deactivate it instead.`, byKind }));
  }
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);

  const next = list.filter((_, i) => i !== index);
  return writeAudited(tx, {
    collection: 'programs',
    record,
    next: { ...record, encounterTypes: next },
    baseVersion: value.baseVersion,
    audit: entryAudit(record, 'program.encounter_type_removed', 'encounterTypes', next),
  });
}

const returnReasonCodeDuplicate = () =>
  duplicateKey({ collection: 'programs', key: 'returnReasons.code', path: 'code', message: 'Another return reason in this program has this code.' });
const returnReasonLabelDuplicate = () =>
  duplicateKey({ collection: 'programs', key: 'returnReasons.label', path: 'label', message: 'Another return reason in this program has this label.' });

/** The index of the entry a raw code names (trimmed and lower-cased), or -1. */
function returnReasonIndex(list, raw) {
  const code = trimmedText(raw)?.toLowerCase();
  return code ? list.findIndex((entry) => entry?.code === code) : -1;
}

/** POST /api/programs/:programCode/actions/addReturnReason. */
// @spec MDATA-RTN-004, MDATA-RTN-005, MDATA-RTN-006, MDATA-RTN-007, MDATA-RTN-008, MDATA-RTN-009, MDATA-RTN-013, MDATA-RTN-019, MDATA-RTN-022, MDATA-WRITE-019, MDATA-AUDIT-009
export async function addReturnReason(tx, { input, record }) {
  const { errors, value } = checkBody(addReturnReasonSchema, input);
  const list = rawList(record.returnReasons);
  if (list.length >= LIMITS.returnReasons) errors.add('returnReasons', `A program holds at most ${LIMITS.returnReasons} return reasons. Remove one first.`);
  checkPosition(input.position, list.length, errors);
  const duplicates = [];
  if (!errors.has('code') && returnReasonIndex(list, input.code) >= 0) duplicates.push(returnReasonCodeDuplicate());
  if (!errors.has('label') && labelTaken(list, input.label)) duplicates.push(returnReasonLabelDuplicate());
  throwFailures(errors, duplicates);

  const next = [...list];
  next.splice(value.position ?? list.length, 0, { code: value.code, label: value.label, status: 'active' });
  return writeAudited(tx, {
    collection: 'programs',
    record,
    next: { ...record, returnReasons: next },
    baseVersion: value.baseVersion,
    audit: entryAudit(record, 'program.return_reason_added', 'returnReasons', next),
  });
}

/** POST /api/programs/:programCode/actions/updateReturnReason: label, status or position; the code is kept. */
// @spec MDATA-RTN-007, MDATA-RTN-008, MDATA-RTN-012, MDATA-RTN-013, MDATA-RTN-014, MDATA-RTN-015, MDATA-RTN-019, MDATA-RTN-022, MDATA-WRITE-019, MDATA-AUDIT-009
export async function updateReturnReason(tx, { input, record }) {
  const { errors, value } = checkBody(updateReturnReasonSchema, input);
  const list = rawList(record.returnReasons);
  const index = returnReasonIndex(list, input.code);
  if (!errors.has('code') && index < 0) errors.add('code', 'No return reason with this code is listed in the program.');
  const duplicates = index >= 0 && !errors.has('label') && labelTaken(list, input.label, index) ? [returnReasonLabelDuplicate()] : [];
  if (index >= 0 && !errors.has('status') && input.status === 'inactive' && isLastActive(record, list, index)) {
    errors.add('status', 'Keep at least one active return reason while the program is active.');
  }
  checkPosition(input.position, list.length - 1, errors);
  throwFailures(errors, duplicates);

  const next = updatedList(list, index, value);
  if (isDeepStrictEqual(next, list)) return primaryOf('programs', record);
  return writeAudited(tx, {
    collection: 'programs',
    record,
    next: { ...record, returnReasons: next },
    baseVersion: value.baseVersion,
    audit: entryAudit(record, 'program.return_reason_updated', 'returnReasons', next),
  });
}

/** POST /api/programs/:programCode/actions/removeReturnReason: only a code no return decision recorded, and not the last Active entry of an Active program. */
// @spec MDATA-RTN-016, MDATA-RTN-017, MDATA-RTN-018, MDATA-RTN-019, MDATA-RTN-022, MDATA-REF-008, MDATA-WRITE-019, MDATA-AUDIT-009
export async function removeReturnReason(tx, { input, record }, { referencesTo }) {
  const { errors, value } = checkBody(removeReturnReasonSchema, input);
  const list = rawList(record.returnReasons);
  const index = returnReasonIndex(list, input.code);
  const failures = [];
  if (!errors.has('code') && index < 0) errors.add('code', 'No return reason with this code is listed in the program.');
  if (index >= 0) {
    if (isLastActive(record, list, index)) errors.add('code', 'Keep at least one active return reason while the program is active.');
    const { total, byKind } = await referencesTo(tx, 'returnReason', `${record.id}/${list[index].code}`);
    if (total > 0) failures.push(entityReferenced({ message: `Review decisions record the return reason ${list[index].label}. Deactivate it instead.`, byKind }));
  }
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);

  const next = list.filter((_, i) => i !== index);
  return writeAudited(tx, {
    collection: 'programs',
    record,
    next: { ...record, returnReasons: next },
    baseVersion: value.baseVersion,
    audit: entryAudit(record, 'program.return_reason_removed', 'returnReasons', next),
  });
}

// ---------------------------------------------------------------------------
// Record updates (rubrics, flags, Care Navigators, snippets)

/** Reports the program codes a raw list newly adds that name no program; stored codes are not rechecked (MDATA-REC-015, MDATA-REF-010). */
function checkAddedProgramCodes(tx, raw, storedCodes, errors) {
  if (errors.has('programCodes') || !Array.isArray(raw)) return;
  const added = raw.filter((code) => typeof code !== 'string' || !storedCodes.includes(code.trim()));
  const unknown = unknownProgramCodes(tx, added);
  if (unknown.length > 0) errors.add('programCodes', `No program has the code ${unknown.join(', ')}. Choose existing programs by their code.`);
}

/** True when a raw code tag or reference is set to a value other than the stored one (only those are checked, MDATA-REF-010). */
function newlySet(raw, stored) {
  const code = trimmedText(raw);
  return code !== null && code !== '' && code !== stored;
}

/** The present fields of a parsed update body, copied over the record. */
function applyPresent(record, value, fields) {
  const next = { ...record };
  for (const field of fields) if (value[field] !== undefined) next[field] = Array.isArray(value[field]) ? [...value[field]] : value[field];
  return next;
}

/** The rubric update: the field rules, name uniqueness and the category spelling. */
function prepareRubricUpdate(tx, input, record) {
  const { errors, value } = checkBody(rubricUpdateSchema, input);
  const name = trimmedText(input.name);
  const duplicates = !errors.has('name') && name ? [LIFECYCLE_RULES.rubrics.duplicateOf(tx, { ...record, name })].filter(Boolean) : [];
  throwFailures(errors, duplicates);
  const next = applyPresent(record, value, LIFECYCLE_RULES.rubrics.contentFields);
  if (value.ratingGuidance !== undefined) next.ratingGuidance = { ...value.ratingGuidance };
  if (typeof value.category === 'string' && value.category.length > 0) {
    const existing = allRecords(tx, 'rubrics').find((r) => r.id !== record.id && typeof r?.category === 'string' && r.category.toLowerCase() === value.category.toLowerCase());
    if (existing) next.category = existing.category;
  }
  return { value, next };
}

/** The flag update: field rules, newly set references, the kind rule and the rules on the resulting flag. */
async function prepareFlagUpdate(tx, input, record, referencesTo) {
  const { errors, value } = checkBody(flagUpdateSchema, input);
  if (newlySet(input.relatedRubricCode, record.relatedRubricCode)) checkRubricReference(tx, input.relatedRubricCode, 'relatedRubricCode', errors);
  checkAddedProgramCodes(tx, input.programCodes, rawList(record.programCodes), errors);
  const kind = !errors.has('kind') && input.kind !== undefined ? input.kind : record.kind;
  const severity = !errors.has('severity') && input.severity !== undefined ? input.severity : record.severity;
  if (!errors.has('kind') && !errors.has('severity') && kind === 'critical_failure' && severity !== 'critical') {
    errors.add('severity', 'A Critical Failure always has critical severity.');
  }
  if (!errors.has('programCodes') && Array.isArray(input.programCodes) && input.programCodes.length === 0 && record.status === 'active') {
    errors.add('programCodes', 'An active flag must be assigned to at least one program. Deactivate it first.');
  }
  if (!errors.has('kind') && kind !== record.kind) {
    const { byKind } = await referencesTo(tx, 'flag', record.code);
    if ((byKind.evaluations ?? 0) > 0) errors.add('kind', `Evaluations select or offer ${record.code}, so its kind cannot change.`);
  }
  throwFailures(errors);
  return { value, next: applyPresent(record, value, LIFECYCLE_RULES.flags.contentFields) };
}

/** The Care Navigator update: field rules, newly added programs and employee ID uniqueness. */
function prepareCareNavigatorUpdate(tx, input, record) {
  const { errors, value } = checkBody(careNavigatorUpdateSchema, input);
  checkAddedProgramCodes(tx, input.programCodes, rawList(record.programCodes), errors);
  const employeeId = trimmedText(input.employeeId);
  const duplicates = !errors.has('employeeId') && employeeId ? [LIFECYCLE_RULES.careNavigators.duplicateOf(tx, { ...record, employeeId })].filter(Boolean) : [];
  throwFailures(errors, duplicates);
  return { value, next: applyPresent(record, value, LIFECYCLE_RULES.careNavigators.contentFields) };
}

/** The snippet update: the create's field rules, newly set references and title uniqueness on the resulting snippet. */
function prepareSnippetUpdate(tx, input, record) {
  const { errors, value } = checkBody(snippetUpdateSchema, input);
  const programCode = trimmedText(input.programCode);
  if (!errors.has('programCode') && programCode && programCode !== record.programCode && !programByCode(tx, programCode)) {
    errors.add('programCode', `No program has the code ${programCode}.`);
  }
  if (newlySet(input.rubricCode, record.rubricCode)) checkRubricReference(tx, input.rubricCode, 'rubricCode', errors);
  if (newlySet(input.flagCode, record.flagCode)) checkFlagReference(tx, input.flagCode, 'flagCode', errors);
  const duplicates = [];
  const keyFields = ['title', 'programCode', 'fieldKind'];
  if (keyFields.some((field) => input[field] !== undefined) && !keyFields.some((field) => errors.has(field))) {
    const candidate = { ...record, title: trimmedText(input.title) ?? record.title, programCode: programCode ?? record.programCode, fieldKind: input.fieldKind ?? record.fieldKind };
    const duplicate = LIFECYCLE_RULES.snippets.duplicateOf(tx, candidate);
    if (duplicate) duplicates.push(duplicate);
  }
  throwFailures(errors, duplicates);
  return { value, next: applyPresent(record, value, LIFECYCLE_RULES.snippets.contentFields) };
}

/**
 * POST /api/<rubrics|flags|care-navigators|snippets>/:id/actions/update:
 * replaces the present fields; a rubric's or flag's `revision` rises by one
 * when a revision-bearing field changes; one `<entity>.updated` event lists
 * every changed field. A request that changes nothing writes nothing.
 * @param {{ collection: string, referencesTo: Function }} deps
 */
// @spec MDATA-WRITE-012, MDATA-WRITE-014, MDATA-WRITE-016, MDATA-WRITE-020
// @spec MDATA-RUB-004, MDATA-RUB-005, MDATA-RUB-006, MDATA-RUB-007, MDATA-RUB-008, MDATA-RUB-009, MDATA-RUB-010, MDATA-RUB-011
// @spec MDATA-FLAG-005, MDATA-FLAG-006, MDATA-FLAG-007, MDATA-FLAG-008, MDATA-FLAG-009, MDATA-FLAG-010, MDATA-FLAG-011, MDATA-FLAG-012, MDATA-FLAG-013, MDATA-FLAG-014, MDATA-FLAG-015, MDATA-FLAG-016, MDATA-FLAG-018, MDATA-ASSIGN-002, MDATA-ASSIGN-014, MDATA-ASSIGN-015
// @spec MDATA-CN-003, MDATA-CN-004, MDATA-CN-005, MDATA-CN-006, MDATA-CN-007, MDATA-CN-008, MDATA-CN-009, MDATA-CN-010, MDATA-CN-013, MDATA-CN-014, MDATA-VIS-009
// @spec MDATA-SNIP-004, MDATA-SNIP-005, MDATA-SNIP-006, MDATA-SNIP-007, MDATA-SNIP-008, MDATA-SNIP-009, MDATA-SNIP-010, MDATA-SNIP-011, MDATA-SNIP-012, MDATA-SNIP-013
// @spec MDATA-REC-007, MDATA-REV-003, MDATA-REV-005, MDATA-REV-006, MDATA-REV-007, MDATA-REV-008, MDATA-REF-010, MDATA-AUDIT-003, MDATA-AUDIT-004, MDATA-AUDIT-005, MDATA-AUDIT-011
export async function updateRecord(tx, { input, record }, { collection, referencesTo }) {
  const rules = LIFECYCLE_RULES[collection];
  let prepared;
  if (collection === 'rubrics') prepared = prepareRubricUpdate(tx, input, record);
  else if (collection === 'flags') prepared = await prepareFlagUpdate(tx, input, record, referencesTo);
  else if (collection === 'careNavigators') prepared = prepareCareNavigatorUpdate(tx, input, record);
  else prepared = prepareSnippetUpdate(tx, input, record);
  const { value, next } = prepared;

  const changes = changesOf(record, next, rules.contentFields);
  if (changes.length === 0) return primaryOf(collection, record);
  if (rules.revisionFields && changes.some((change) => rules.revisionFields.includes(change.field))) next.revision = record.revision + 1;
  return writeAudited(tx, {
    collection,
    record,
    next,
    baseVersion: value.baseVersion,
    audit: { action: `${rules.entityType}.updated`, entityType: rules.entityType, entityId: record.id, programCode: rules.programCodeOf(next), reason: value.reason || null, changes },
  });
}

// ---------------------------------------------------------------------------
// The shared lifecycle: activate, deactivate, delete, restore

/** The status change of a lifecycle action, audited as `<entity>.<verb>`. */
function statusChange(tx, collection, record, value, to, verb) {
  const rules = LIFECYCLE_RULES[collection];
  return writeAudited(tx, {
    collection,
    record,
    next: { ...record, status: to },
    baseVersion: value.baseVersion,
    audit: {
      action: `${rules.entityType}.${verb}`,
      entityType: rules.entityType,
      entityId: record.id,
      programCode: rules.programCodeOf(record),
      reason: value.reason || null,
      changes: [{ field: 'status', from: record.status, to }],
    },
  });
}

/**
 * POST .../:id/actions/activate on a rubric, flag, Care Navigator or snippet:
 * Inactive to Active; a rubric's name and a snippet's title are rechecked; a
 * flag needs at least one program.
 * @param {{ collection: string }} deps
 */
// @spec MDATA-LIFE-003, MDATA-LIFE-006, MDATA-RUB-013, MDATA-SNIP-007, MDATA-FLAG-019, MDATA-REV-004, MDATA-REV-006, MDATA-AUDIT-003, MDATA-AUDIT-004, MDATA-AUDIT-005, MDATA-AUDIT-011
export async function activateRecord(tx, { input, record }, { collection }) {
  const rules = LIFECYCLE_RULES[collection];
  const { errors, value } = checkBody(lifecycleRequestSchema, input);
  const failures = [];
  if (record.status !== 'inactive') {
    failures.push(invalidTransition(record, ['inactive'], { message: `${rules.noun(record)} is already active.` }));
  } else {
    if (collection === 'flags' && rawList(record.programCodes).length === 0) {
      errors.add('programCodes', 'Assign the flag to at least one program, then activate it.');
    }
    if (rules.recheckOnActivate) failures.push(rules.duplicateOf(tx, record));
  }
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);
  return statusChange(tx, collection, record, value, 'active', 'activated');
}

/**
 * POST .../:id/actions/deactivate on a rubric, flag or snippet: Active to
 * Inactive; a rubric any program assigns is refused with
 * `409 ENTITY_REFERENCED` naming the programs; a flag is deactivated whatever
 * refers to it.
 * @param {{ collection: string, referencesTo: Function }} deps
 */
// @spec MDATA-LIFE-003, MDATA-LIFE-007, MDATA-REF-002, MDATA-REF-004, MDATA-REF-008, MDATA-REF-009, MDATA-FLAG-014, MDATA-FLAG-022, MDATA-SNIP-023, MDATA-REV-004, MDATA-REV-006, MDATA-AUDIT-003, MDATA-AUDIT-004, MDATA-AUDIT-011
export async function deactivateRecord(tx, { input, record }, { collection, referencesTo }) {
  const rules = LIFECYCLE_RULES[collection];
  const { errors, value } = checkBody(lifecycleRequestSchema, input);
  const failures = [];
  if (record.status !== 'active') {
    failures.push(invalidTransition(record, ['active'], { message: `${rules.noun(record)} is already inactive.` }));
  } else if (collection === 'rubrics') {
    const { byKind } = await referencesTo(tx, 'rubric', record.code);
    if ((byKind.programs ?? 0) > 0) {
      const programCodes = programsAssigningRubric(tx, record.code);
      failures.push(
        entityReferenced({
          message: `Rubric ${record.code} is assigned to ${programCodes.join(', ')}. Remove it from those programs first, rebalancing the weights.`,
          byKind,
          programCodes,
        }),
      );
    }
  }
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);
  return statusChange(tx, collection, record, value, 'inactive', 'deactivated');
}

/**
 * POST .../:id/actions/delete on a rubric, flag, Care Navigator or snippet:
 * sets `deleted: { atIso, byUserId, reason }` in place and keeps `status`,
 * only while `referencesTo` finds nothing; the reason is at least 10
 * characters.
 * @param {{ collection: string, referencesTo: Function }} deps
 */
// @spec MDATA-LIFE-001, MDATA-LIFE-002, MDATA-REC-004, MDATA-REF-003, MDATA-REF-005, MDATA-REF-007, MDATA-REF-008, MDATA-REF-009, MDATA-SNIP-022, MDATA-SNIP-023, MDATA-ERR-007, MDATA-REV-004, MDATA-REV-006, MDATA-AUDIT-003, MDATA-AUDIT-004, MDATA-AUDIT-005, MDATA-AUDIT-011
export async function deleteRecord(tx, { input, record, actor }, { collection, referencesTo }) {
  const rules = LIFECYCLE_RULES[collection];
  const { errors, value } = checkBody(deleteRequestSchema, input);
  const failures = [];
  const { total, byKind } = await referencesTo(tx, rules.referenceType, rules.referenceId(record));
  if (total > 0) {
    const programCodes = collection === 'rubrics' && (byKind.programs ?? 0) > 0 ? programsAssigningRubric(tx, record.code) : [];
    failures.push(entityReferenced({ message: `${rules.noun(record)} is in use, so it cannot be deleted. Deactivate it instead.`, byKind, programCodes }));
  }
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);

  const deleted = { atIso: tx.now, byUserId: actor?.userId ?? null, reason: value.reason };
  return writeAudited(tx, {
    collection,
    record,
    next: { ...record, deleted },
    baseVersion: value.baseVersion,
    audit: {
      action: `${rules.entityType}.deleted`,
      entityType: rules.entityType,
      entityId: record.id,
      programCode: rules.programCodeOf(record),
      reason: value.reason,
      changes: [{ field: 'deleted', from: null, to: deleted }],
    },
  });
}

/**
 * POST .../:id/actions/restore: clears `deleted` in place, any time after the
 * delete, returning the status the record had; a rubric's name and a
 * snippet's title are rechecked.
 * @param {{ collection: string }} deps
 */
// @spec MDATA-LIFE-003, MDATA-LIFE-004, MDATA-REC-005, MDATA-RUB-013, MDATA-SNIP-007, MDATA-REV-004, MDATA-REV-006, MDATA-AUDIT-003, MDATA-AUDIT-004, MDATA-AUDIT-005, MDATA-AUDIT-011
export async function restoreRecord(tx, { input, record }, { collection }) {
  const rules = LIFECYCLE_RULES[collection];
  const { errors, value } = checkBody(lifecycleRequestSchema, input);
  const failures = [];
  if (!record.deleted) failures.push(invalidTransition(record, [], { message: `${rules.noun(record)} is not deleted.` }));
  else if (rules.recheckOnActivate) failures.push(rules.duplicateOf(tx, record));
  if (errors.count > 0) failures.push(validationFailure(errors.fields));
  throwAll(failures);
  return writeAudited(tx, {
    collection,
    record,
    next: { ...record, deleted: null },
    baseVersion: value.baseVersion,
    audit: {
      action: `${rules.entityType}.restored`,
      entityType: rules.entityType,
      entityId: record.id,
      programCode: rules.programCodeOf(record),
      reason: value.reason || null,
      changes: [{ field: 'deleted', from: record.deleted, to: null }],
    },
  });
}

// ---------------------------------------------------------------------------
// Collection actions: flag assignment from a program, bulk Care Navigator status

/** The 409 STALE_VERSION of every stale item, with `details.latest` keyed by record ID, or null. */
function staleItems(collection, pairs) {
  const stale = pairs.filter(({ record, baseVersion }) => record && record.version !== baseVersion);
  if (stale.length === 0) return null;
  return new AppError({
    code: 'STALE_VERSION',
    status: 409,
    message:
      stale.length === 1
        ? `${stale[0].record.id} was changed by someone else. Reload to see the latest version.`
        : `${stale.length} of the selected records were changed by someone else. Reload to see the latest versions.`,
    details: {
      stale: stale.map(({ record }) => ({ collection, id: record.id, version: record.version })),
      // The actions are Administrator-only, and an Administrator reads every field, so the stored record is the projection.
      latest: Object.fromEntries(stale.map(({ record }) => [record.id, structuredClone(record)])),
    },
  });
}

/**
 * POST /api/flags/actions/setProgramAssignment `{ programCode, kind, items:
 * [{ flagId, baseVersion, assigned }] }`: all or nothing in one transaction;
 * every stale item first (409 STALE_VERSION), then every failing item and the
 * program in one 422; each changed flag gets its `programCodes`, a new
 * version and one `flag.updated` event.
 */
// @spec MDATA-ASSIGN-005, MDATA-ASSIGN-006, MDATA-ASSIGN-007, MDATA-ASSIGN-008, MDATA-ASSIGN-009, MDATA-ASSIGN-010, MDATA-ASSIGN-011, MDATA-ASSIGN-012, MDATA-ASSIGN-013, MDATA-ASSIGN-014, MDATA-ASSIGN-015, MDATA-PLIFE-014, MDATA-REV-006, MDATA-WRITE-003, MDATA-AUDIT-004
export async function setProgramAssignment(tx, { input }) {
  const { errors, value } = checkBody(setProgramAssignmentSchema, input);
  throwFailures(errors);
  const pairs = value.items.map((item) => ({ item, record: tx.get('flags', item.flagId), baseVersion: item.baseVersion }));
  throwAll([staleItems('flags', pairs)]);

  if (!programByCode(tx, value.programCode)) errors.add('programCode', `No program has the code ${value.programCode}.`);
  const updates = [];
  pairs.forEach(({ item, record }, n) => {
    if (!record || record.deleted) {
      errors.add(`items.${n}.flagId`, 'No flag has this ID. Reload the list and try again.');
      return;
    }
    if (record.kind !== value.kind) {
      const label = FLAG_KIND_LABELS[record.kind];
      errors.add(`items.${n}.flagId`, `${record.code} is a ${label}. Use the ${label} list.`);
      return;
    }
    const codes = rawList(record.programCodes);
    const next = item.assigned ? [...new Set([...codes, value.programCode])] : codes.filter((code) => code !== value.programCode);
    if (!item.assigned && record.status === 'active' && next.length === 0) {
      errors.add(`items.${n}.assigned`, `${record.code} would have no programs. Assign it to another program first, or deactivate it.`);
      return;
    }
    if (!isDeepStrictEqual(next, codes)) updates.push({ record, next, baseVersion: item.baseVersion });
  });
  throwFailures(errors);

  for (const { record, next, baseVersion } of updates) {
    await writeAudited(tx, {
      collection: 'flags',
      record,
      next: { ...record, programCodes: next },
      baseVersion,
      audit: { action: 'flag.updated', entityType: 'flag', entityId: record.id, programCode: null, changes: [{ field: 'programCodes', from: record.programCodes, to: next }] },
    });
  }
  return { data: null };
}

/**
 * POST /api/care-navigators/actions/bulkActivate and bulkDeactivate `{ items:
 * [{ careNavigatorId, baseVersion }], reason? }`: all or nothing in one
 * transaction; every stale item (409 STALE_VERSION), then a soft-deleted item
 * and every item already in the target status (409 INVALID_TRANSITION naming
 * the item's path); one audit event per Care Navigator.
 * @param {{ target: 'active' | 'inactive' }} deps
 */
// @spec MDATA-CN-016, MDATA-CN-017, MDATA-CN-018, MDATA-CN-019, MDATA-LIFE-005, MDATA-ERR-006, MDATA-WRITE-003, MDATA-AUDIT-005
export async function bulkCareNavigatorStatus(tx, { input }, { target }) {
  const { errors, value } = checkBody(bulkCareNavigatorStatusSchema, input);
  throwFailures(errors);
  const pairs = value.items.map((item) => ({ item, record: tx.get('careNavigators', item.careNavigatorId), baseVersion: item.baseVersion }));
  if (pairs.some(({ record }) => !record)) throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
  throwAll([staleItems('careNavigators', pairs)]);

  // The status precondition sub-order: a soft-deleted item before a wrong-status one (DATA's Shared conventions).
  const deletedAt = pairs.map(({ record }, n) => (record.deleted ? n : -1)).filter((n) => n >= 0);
  const blocked = deletedAt.length > 0 ? deletedAt : pairs.map(({ record }, n) => (record.status === target ? n : -1)).filter((n) => n >= 0);
  if (blocked.length > 0) {
    const from = target === 'active' ? 'inactive' : 'active';
    const first = invalidTransition(pairs[blocked[0]].record, [from], {
      message: deletedAt.length > 0 ? 'A selected Care Navigator is deleted. Restore it before changing its status.' : `A selected Care Navigator is already ${target}. Leave it out and try again.`,
    });
    const fields = Object.fromEntries(
      blocked.map((n) => [`items.${n}.careNavigatorId`, `${pairs[n].record.name} is ${pairs[n].record.deleted ? 'deleted' : `already ${target}`}.`]),
    );
    throw new AppError({ code: first.code, status: first.status, message: first.message, fields, details: first.details });
  }

  for (const { record, baseVersion } of pairs) {
    await writeAudited(tx, {
      collection: 'careNavigators',
      record,
      next: { ...record, status: target },
      baseVersion,
      audit: {
        action: `care_navigator.${target === 'active' ? 'activated' : 'deactivated'}`,
        entityType: 'care_navigator',
        entityId: record.id,
        programCode: null,
        reason: value.reason || null,
        changes: [{ field: 'status', from: record.status, to: target }],
      },
    });
  }
  return { data: null };
}
