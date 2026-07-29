// Store document edits for the evaluation API tests (sub-slice 2e, areas A4
// to A10). Each function changes a parsed store document in place, between
// two servers (prepareEvalStore's `edit`, reloadEvalServer's `edit`), where
// the slice-2 API has no action for the state a test needs: a program made
// Inactive, an encounter type entry deactivated, a program's rubric list or
// weights changed, a flag's severity, name or status changed, a Care
// Navigator deactivated, a program calendar's timezone changed, the
// `settings.evaluation` section saved, or a stored evaluation changed.
//
// Every edit follows DATA's record envelope as a committed change would
// leave it: `version` + 1 and the update stamps moved to the edit instant
// and actor (data-platform design, Record envelope). Edits to a
// revision-bearing field also add 1 to the record's `revision`
// (master-data design, Configuration Changes and Revisions: program `name`,
// `rubrics`, `classificationBands`; flag `kind`, `name`, `description`,
// `severity`, `relatedRubricCode`). The program calendar's business
// `revision` grows by 1 as an activation would (SLA design, Program Business
// Calendar).
//
// The edit instant defaults to EDIT_ISO, after every instant the prepared
// store's first server uses (2026-10-05) and before EVAL_START_ISO, which
// suits an edit made before the first evaluation server starts. An edit made
// through reloadEvalServer receives `{ atIso }`, an instant between the old
// and the new server clocks, and passes it on (`{ atIso }` as the last
// argument of every function here), so no stored `updatedAtIso` lies before
// a record's own history or in the new server's future.
//
// Test data only: every value below is fictional.

import { IAM_TEST_ACCOUNTS } from './iam-test-server.js';

/** The default instant of a store edit: Tuesday 2026-10-06T12:00Z, before EVAL_START_ISO. */
export const EDIT_ISO = '2026-10-06T12:00:00.000Z';

const ADMIN_ID = IAM_TEST_ACCOUNTS.admin.id;

function touch(record, { atIso = EDIT_ISO, byUserId = ADMIN_ID } = {}) {
  record.version += 1;
  record.updatedAtIso = atIso;
  record.updatedByUserId = byUserId;
  return record;
}

function findIn(document, collection, predicate, what) {
  const record = (document[collection] ?? []).find(predicate);
  if (!record) throw new Error(`No ${what} in the store document's ${collection}.`);
  return record;
}

/** The stored program record (its `id` is the program code). */
export function storedProgram(document, programCode) {
  return findIn(document, 'programs', (r) => r.id === programCode, `program ${programCode}`);
}

/** The stored flag record with the given code. */
export function storedFlag(document, code) {
  return findIn(document, 'flags', (r) => r.code === code, `flag ${code}`);
}

/** The stored Care Navigator record. */
export function storedCareNavigator(document, id) {
  return findIn(document, 'careNavigators', (r) => r.id === id, `Care Navigator ${id}`);
}

/** The stored program calendar of a program. */
export function storedCalendar(document, programCode) {
  return findIn(document, 'programCalendars', (r) => r.programCode === programCode, `calendar of ${programCode}`);
}

/** The stored evaluation record. */
export function storedEvaluation(document, id) {
  return findIn(document, 'evaluations', (r) => r.id === id, `evaluation ${id}`);
}

/** The settings singleton record. */
export function storedSettings(document) {
  return findIn(document, 'settings', (r) => r.id === 'settings', 'settings singleton');
}

/** Sets a program's `status` (`active` or `inactive`). */
export function setProgramStatus(document, programCode, status, opts) {
  const program = storedProgram(document, programCode);
  program.status = status;
  return touch(program, opts);
}

/**
 * Replaces a program's rubric list `[{ rubricCode, weight }]` (revision + 1).
 * Keep the weights at 100 for an Active program.
 */
export function setProgramRubrics(document, programCode, rubrics, opts) {
  const program = storedProgram(document, programCode);
  program.rubrics = rubrics.map((r) => ({ ...r }));
  program.revision += 1;
  return touch(program, opts);
}

/** Replaces a program's classification bands (revision + 1). */
export function setProgramBands(document, programCode, bands, opts) {
  const program = storedProgram(document, programCode);
  program.classificationBands = bands.map((b) => ({ ...b }));
  program.revision += 1;
  return touch(program, opts);
}

/** Sets the `status` of one entry of a program's encounter type list (no revision change). */
export function setEncounterTypeStatus(document, programCode, encounterTypeId, status, opts) {
  const program = storedProgram(document, programCode);
  const entry = program.encounterTypes.find((e) => e.id === encounterTypeId);
  if (!entry) throw new Error(`Program ${programCode} lists no encounter type ${encounterTypeId}.`);
  entry.status = status;
  return touch(program, opts);
}

const FLAG_REVISION_FIELDS = new Set(['kind', 'name', 'description', 'severity', 'relatedRubricCode']);

/**
 * Changes stored flag fields; revision + 1 when a revision-bearing field
 * changes. `fields` may hold kind, name, description, severity,
 * relatedRubricCode, programCodes and status.
 */
export function setFlagFields(document, code, fields, opts) {
  const flag = storedFlag(document, code);
  let revisionBearing = false;
  for (const [key, value] of Object.entries(fields)) {
    if (FLAG_REVISION_FIELDS.has(key) && flag[key] !== value) revisionBearing = true;
    flag[key] = Array.isArray(value) ? [...value] : value;
  }
  if (revisionBearing) flag.revision += 1;
  return touch(flag, opts);
}

/** Sets a flag's `status` (no revision change). */
export function setFlagStatus(document, code, status, opts) {
  return setFlagFields(document, code, { status }, opts);
}

/** Sets a Care Navigator's `status`. */
export function setCareNavigatorStatus(document, id, status, opts) {
  const record = storedCareNavigator(document, id);
  record.status = status;
  return touch(record, opts);
}

/** Sets a program calendar's `timezone` (calendar revision + 1). */
export function setCalendarTimezone(document, programCode, timezone, opts) {
  const calendar = storedCalendar(document, programCode);
  calendar.timezone = timezone;
  calendar.revision += 1;
  return touch(calendar, opts);
}

/**
 * Saves the `settings.evaluation` section of the settings singleton
 * (EVAL owns it; other sections are kept).
 * @param {object} document
 * @param {{ minEncounterDate: string }} section
 */
export function setEvaluationSettings(document, section, opts) {
  const settings = storedSettings(document);
  settings.evaluation = { ...(settings.evaluation ?? {}), ...section };
  return touch(settings, opts);
}

/**
 * Changes a stored evaluation through `mutate(record)` and stamps the
 * envelope. For edits of server-written fields a test needs as a starting
 * state (a spoofed name snapshot, a moved timestamp).
 */
export function editEvaluation(document, id, mutate, opts) {
  const record = storedEvaluation(document, id);
  mutate(record);
  return touch(record, opts);
}

/** Composes several `(document, context)` edits into one `edit` callback. */
export function edits(...steps) {
  return (document, context) => {
    for (const step of steps) step(document, context);
  };
}
