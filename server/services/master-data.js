// MDATA's server service (master-data design: Code modules; data-platform
// design: Module Map, `server/services/master-data.js`, sub-slice 2c and its
// addendum).
//
// The one entry point for MDATA's server code:
//   - the handlers DATA's action entry runs: createProgram, activateProgram,
//     createRubric, createFlag, createCareNavigator, deactivateCareNavigator,
//     updateOrganization and, from the 2c addendum, createSnippet; from slice
//     10 updateProgram, deactivateProgram, the encounter type and return
//     reason actions, the shared lifecycle handlers (updateRecord,
//     activateRecord, deactivateRecord, deleteRecord, restoreRecord),
//     setProgramAssignment, bulkCareNavigatorStatus and the
//     deactivationPreviewQuery (server/services/master-data/handlers.js);
//   - the in-transaction functions other components call inside their own
//     transactions and the server-only configuration revision:
//     programByCode, careNavigatorById, flagByCode, rubricByCode,
//     draftConfigFor, computeConfigRevision, isEligibleCareNavigator,
//     isEligibleEncounterType, organizationSettings and, from the addendum,
//     snippetById, isEligibleReturnReason and activeReturnReasons
//     (server/services/master-data/queries.js);
//   - the default return reason list (the default classification bands and
//     ORGANIZATION_DEFAULTS live in src/domain/schemas/master-data.js).
// None of the functions is served as an endpoint (MDATA-FN-001); the
// component (server/components/mdata.js) provides them as `mdata.*`.
// Test data only: this module holds no record and no PHI.

export {
  activateProgram,
  activateRecord,
  addEncounterType,
  addReturnReason,
  bulkCareNavigatorStatus,
  createCareNavigator,
  createFlag,
  createProgram,
  createRubric,
  createSnippet,
  deactivateCareNavigator,
  deactivateProgram,
  deactivateRecord,
  deactivationPreviewQuery,
  deleteRecord,
  removeEncounterType,
  removeReturnReason,
  restoreRecord,
  setProgramAssignment,
  updateEncounterType,
  updateOrganization,
  updateProgram,
  updateRecord,
  updateReturnReason,
} from './master-data/handlers.js';

export {
  activeReturnReasons,
  careNavigatorById,
  completenessFailures,
  computeConfigRevision,
  DEFAULT_RETURN_REASONS,
  draftConfigFor,
  flagByCode,
  isEligibleCareNavigator,
  isEligibleEncounterType,
  isEligibleReturnReason,
  offeredFlagsFor,
  organizationSettings,
  programByCode,
  rubricByCode,
  snippetById,
} from './master-data/queries.js';

/** Every record of a collection, soft-deleted ones included, read through the caller's view. */
function everyRecord(tx, collection) {
  const listed = tx.list(collection, { includeDeleted: true });
  return Array.isArray(listed) ? listed : [];
}

/** The contents an evaluation holds: its working content and every version's content. */
function contentsOf(evaluation) {
  return [evaluation?.content, ...(evaluation?.versions ?? []).map((version) => version?.content)].filter(Boolean);
}

/** The configuration snapshots an evaluation holds: its own and every version's. */
function snapshotsOf(evaluation) {
  return [evaluation?.configSnapshot, ...(evaluation?.versions ?? []).map((version) => version?.configSnapshot)].filter(Boolean);
}

/** The number of evaluations (live and soft-deleted) for which `holds(evaluation)` is true. */
function evaluationsHolding(tx, holds) {
  return everyRecord(tx, 'evaluations').filter(holds).length;
}

const hasKey = (object, key) => object !== null && typeof object === 'object' && Object.hasOwn(object, key);

/**
 * The reference counts of each entity type MDATA counts from the store itself,
 * as `(tx, id) => byKind`. An evaluation is counted once under `evaluations`
 * whichever of its parts holds the reference (working content, a version, a
 * snapshot or the correction history).
 */
const STORE_COUNTS = Object.freeze({
  // A soft-deleted flag's relatedRubricCode is not counted: only a non-deleted flag blocks a rubric delete (MDATA-REF-003).
  rubric: (tx, code) => ({
    programs: everyRecord(tx, 'programs').filter((p) => (p.rubrics ?? []).some((entry) => entry?.rubricCode === code)).length,
    flags: everyRecord(tx, 'flags').filter((f) => !f.deleted && f.relatedRubricCode === code).length,
    evaluations: evaluationsHolding(
      tx,
      (e) => contentsOf(e).some((c) => hasKey(c.results, code)) || snapshotsOf(e).some((s) => (s.rubrics ?? []).some((r) => r?.code === code)),
    ),
  }),
  flag: (tx, code) => ({
    evaluations: flagEvaluationCount(tx, code),
    recurrenceCases: everyRecord(tx, 'recurrenceCases').filter((c) => c.flagCode === code).length,
  }),
  careNavigator: (tx, id) => ({
    evaluations: evaluationsHolding(
      tx,
      (e) =>
        contentsOf(e).some((c) => c.careNavigatorId === id) ||
        (e.careNavigatorCorrectionHistory ?? []).some((entry) => entry?.fromCareNavigatorId === id || entry?.toCareNavigatorId === id),
    ),
    recurrenceCases: everyRecord(tx, 'recurrenceCases').filter((c) => c.careNavigatorId === id).length,
  }),
  encounterType: (tx, id) => ({
    evaluations: evaluationsHolding(tx, (e) => contentsOf(e).some((c) => c.encounterTypeId === id)),
  }),
  program: (tx, code) => ({
    evaluations: everyRecord(tx, 'evaluations').filter((e) => e.programCode === code).length,
    flags: everyRecord(tx, 'flags').filter((f) => (f.programCodes ?? []).includes(code)).length,
    careNavigators: everyRecord(tx, 'careNavigators').filter((c) => (c.programCodes ?? []).includes(code)).length,
    users: everyRecord(tx, 'users').filter((u) => (u.programCodes ?? []).includes(code)).length,
  }),
});

/**
 * The number of evaluations, live and soft-deleted, that select the flag (in
 * working content or a version) or whose snapshot offers it: the references
 * that block a flag delete and a change of its `kind` (MDATA-FLAG-007,
 * MDATA-REF-005).
 * @param {object} tx
 * @param {string} code
 */
function flagEvaluationCount(tx, code) {
  return evaluationsHolding(
    tx,
    (e) => contentsOf(e).some((c) => hasKey(c.flags, code)) || snapshotsOf(e).some((s) => (s.offeredFlags ?? []).some((f) => f?.code === code)),
  );
}

/**
 * The references to one master-data record, counted across live and
 * soft-deleted records inside the caller's transaction: `{ total, byKind }`.
 * `returnReason` (id `<programCode>/<code>`, kind `returnDecisions`) and
 * `snippet` (kind `snippetUses`) are counted through EVAL's counting
 * functions; `rubric` (by code), `flag` (by code), `careNavigator`,
 * `encounterType` (by ENT ID) and `program` (by code) are counted from the
 * records the transaction reads (programs, flags, evaluations with their
 * versions, snapshots and correction history, recurrence cases, Care
 * Navigators and users). Any other entity type throws, so a caller never
 * reads an unchecked type as unreferenced.
 * @param {object} tx
 * @param {string} entityType
 * @param {string} id
 * @param {{ returnDecisionCount: Function, snippetUseCount: Function }} counts EVAL's `eval.returnDecisionCount` and `eval.snippetUseCount`
 * @returns {Promise<{ total: number, byKind: Record<string, number> }>}
 */
// @spec MDATA-FN-001, MDATA-FN-009, EVAL-SNIP-004
export async function referencesTo(tx, entityType, id, counts) {
  let byKind;
  if (entityType === 'returnReason') {
    const slash = String(id).indexOf('/');
    if (slash <= 0) throw new Error(`referencesTo returnReason takes <programCode>/<code>, not ${id}.`);
    byKind = { returnDecisions: await counts.returnDecisionCount(tx, id.slice(0, slash), id.slice(slash + 1)) };
  } else if (entityType === 'snippet') {
    byKind = { snippetUses: await counts.snippetUseCount(tx, id) };
  } else if (Object.hasOwn(STORE_COUNTS, entityType)) {
    byKind = STORE_COUNTS[entityType](tx, id);
  } else {
    throw new Error(`referencesTo does not count ${entityType} references.`);
  }
  return { total: Object.values(byKind).reduce((sum, n) => sum + n, 0), byKind };
}
