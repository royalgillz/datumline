// The `mdata` component: Master Data's part of the assembly, contributed
// through register(platform) like every other component (master-data design:
// Code modules, Write Actions and Errors > Permission declarations, Server-side
// functions for other components; data-platform design: Module Map,
// Component registration).
//
// register(platform):
//   - registers MDATA's ID prefixes (CN, RUB, FLG, ENT, SNP) and its
//     collections: programs (ID the program code, never deleted, encounter
//     type entries embedded with ENT IDs), rubrics, flags, careNavigators and
//     snippets (soft-deletable) and the settings singleton (ID `settings`,
//     sections owned by several components, unknown keys kept), each with
//     the record schema exported by src/domain/schemas/master-data.js.
//     Programs, rubrics, flags, careNavigators, snippets and settings have
//     DATA's standard reads, with the array
//     filter `programCode=` on flags and careNavigators, and the settings
//     reads default `organization` to ORGANIZATION_DEFAULTS while it has
//     never been saved (DATA's section defaults);
//   - registers MDATA's error codes, ranked in the order the design lists
//     them;
//   - registers the creates and actions of sub-slice 2c and its addendum,
//     served by the platform at their endpoint-style paths: programs.create,
//     programs.activate, rubrics.create, flags.create, careNavigators.create,
//     careNavigators.deactivate, settings.updateOrganization and
//     snippets.create. Each handler applies the whole body's field rules
//     itself, so one response lists an unknown field, a field rule, a
//     reference and a uniqueness failure together (MDATA-ERR-005,
//     MDATA-REC-014); the platform's own body rules still run first;
//   - registers the slice-10 actions of the Permission declarations table:
//     the program update, deactivation, encounter type and return reason
//     actions; update, activate, deactivate, delete and restore of rubrics,
//     flags and snippets (`restore` is each soft-deletable collection's
//     restoreAction); the Care Navigator update, activate, delete, restore
//     and bulk status actions; flags.setProgramAssignment; and the two import
//     commits, whose handlers come from
//     server/services/master-data/import-kinds.js;
//   - declares each of those actions to IAM with the capability
//     `masterdata.manage` and no responsibility predicate (IAM-IFACE-009);
//   - registers the draft configuration query, served by the platform at
//     POST /api/programs/queries/draftConfig (body `{ programCode }`), the
//     deactivation preview query (`programs.deactivationPreview`) and the
//     two import preview queries, each checking `masterdata.manage` itself;
//   - registers the public GET /api/public/branding;
//   - provides the in-transaction functions as `mdata.*`,
//     `mdata.referencesTo(tx, entityType, id)` over EVAL's
//     `eval.returnDecisionCount` and `eval.snippetUseCount` (never an
//     endpoint), `mdata.resolveProgramTokens` and `mdata.importMechanism`
//     (`{ registerImportKind, runImportPreview, runImportCommit }`).
// It uses SLA's `sla.initializeProgramSla`, run inside the program create.
// Test data only: this module holds no record and no PHI.
// @spec MDATA-WRITE-001, MDATA-WRITE-021, MDATA-FN-001, DATA-DOMAIN-015, DATA-ID-018, DATA-STORE-026

import { z } from 'zod';

import * as masterDataSchemas from '../../src/domain/schemas/master-data.js';
import { ORGANIZATION_DEFAULTS } from '../../src/domain/schemas/master-data.js';
import { publicRoutes as masterDataPublicRoutes } from '../routes/master-data.js';
import { programOpenWork as evalProgramOpenWork, returnDecisionCount, snippetUseCount } from '../services/evaluations.js';
import { registerImportKind, runImportCommit, runImportPreview } from '../services/master-data/import.js';
import {
  careNavigatorImportCommit,
  careNavigatorImportPreview,
  flagImportCommit,
  flagImportPreview,
} from '../services/master-data/import-kinds.js';
import { draftConfigQuery, resolveProgramTokens } from '../services/master-data/queries.js';
import {
  activateProgram,
  activateRecord,
  activeReturnReasons,
  addEncounterType,
  addReturnReason,
  bulkCareNavigatorStatus,
  careNavigatorById,
  computeConfigRevision,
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
  draftConfigFor,
  flagByCode,
  isEligibleCareNavigator,
  isEligibleEncounterType,
  isEligibleReturnReason,
  organizationSettings,
  programByCode,
  referencesTo,
  removeEncounterType,
  removeReturnReason,
  restoreRecord,
  rubricByCode,
  setProgramAssignment,
  snippetById,
  updateEncounterType,
  updateOrganization,
  updateProgram,
  updateRecord,
  updateReturnReason,
} from '../services/master-data.js';

/** The owner name MDATA registers under. */
export const MDATA_OWNER = 'MDATA';

/** The capability every master-data create and action requires (IAM's matrix: Administrators only). */
export const MASTERDATA_MANAGE_CAPABILITY = 'masterdata.manage';

/** MDATA's ID prefixes (data-platform design, ID formats). */
export const MDATA_PREFIXES = Object.freeze([
  Object.freeze({ prefix: 'CN', record: 'Care Navigator' }),
  Object.freeze({ prefix: 'RUB', record: 'Rubric' }),
  Object.freeze({ prefix: 'FLG', record: 'Flag' }),
  Object.freeze({ prefix: 'ENT', record: 'Encounter type list entry' }),
  Object.freeze({ prefix: 'SNP', record: 'Snippet (reusable comment text)' }),
]);

/**
 * MDATA's error codes, in rank order (master-data design, Write Actions and
 * Errors): the 409 codes after DATA's named state conflicts in the order
 * ENTITY_REFERENCED, OPEN_WORK_CONFIRMATION_REQUIRED, IMPORT_STALE;
 * PROGRAM_INCOMPLETE immediately before VALIDATION_FAILED; CONFIG_CHANGED
 * (raised by EVAL's submit) has its named place in DATA's table.
 */
// @spec MDATA-ERR-007
export const MDATA_ERROR_CODES = Object.freeze(
  [
    ['ENTITY_REFERENCED', 409],
    ['OPEN_WORK_CONFIRMATION_REQUIRED', 409],
    ['IMPORT_STALE', 409],
    ['PROGRAM_INCOMPLETE', 422],
    ['CONFIG_CHANGED', 409],
  ].map(([code, status]) => Object.freeze({ code, status })),
);

/**
 * The record schema of each MDATA collection, read from
 * src/domain/schemas/master-data.js by its export name (`<record>RecordSchema`,
 * the convention of src/domain/schemas/user.js), with the shorter
 * `<record>Schema` accepted as well. A collection whose schema is not
 * exported is registered without one, and the store then checks only the
 * envelope, natural keys and references.
 */
const SCHEMA_EXPORTS = Object.freeze({
  programs: ['programRecordSchema', 'programSchema'],
  rubrics: ['rubricRecordSchema', 'rubricSchema'],
  flags: ['flagRecordSchema', 'flagSchema'],
  careNavigators: ['careNavigatorRecordSchema', 'careNavigatorSchema'],
  snippets: ['snippetRecordSchema', 'snippetSchema'],
  settings: ['settingsRecordSchema', 'settingsSchema'],
});

function schemaFor(collection) {
  for (const name of SCHEMA_EXPORTS[collection] ?? []) {
    const schema = masterDataSchemas[name];
    if (schema && typeof schema.safeParse === 'function') return schema;
  }
  return null;
}

/** `programCode=` on flags and Care Navigators matches the `programCodes` array the caller receives (master-data design, Reads and Visibility). */
const PROGRAM_CODES_FILTER = Object.freeze({ programCode: Object.freeze({ arrayField: 'programCodes' }) });

/** The registration options of MDATA's collections (data-platform design, Registration options). */
// Visibility and trimming of these reads are IAM's (scopeFilter, canSee, project); `reads: true` is MDATA's entry to them.
// @spec MDATA-READ-001, MDATA-READ-002, MDATA-READ-003, MDATA-READ-004, MDATA-READ-005, MDATA-READ-006, MDATA-READ-007, MDATA-READ-008, MDATA-READ-009, MDATA-READ-010, MDATA-READ-011, MDATA-READ-012, MDATA-READ-030
// `restoreAction: 'restore'` on the four soft-deletable collections is how DATA's step 12.1 refuses every other action on a soft-deleted record with `details.deleted: true`, ranked before a wrong status.
// @spec MDATA-VIS-001, MDATA-VIS-002, MDATA-VIS-003, MDATA-VIS-004, MDATA-VIS-005, MDATA-VIS-009, RECUR-CASE-037, MDATA-LIFE-005, MDATA-ERR-006
function collectionOptions() {
  const base = { owner: MDATA_OWNER, appendOnly: false, appendOnlyArrays: [], immutableElements: {}, reads: true };
  return [
    ['programs', { ...base, schema: schemaFor('programs'), idKind: null, softDelete: false, embeddedArrays: ['encounterTypes'], naturalKeys: [], references: {} }],
    ['rubrics', { ...base, schema: schemaFor('rubrics'), idKind: 'RUB', softDelete: true, restoreAction: 'restore', embeddedArrays: [], naturalKeys: ['code'], references: {} }],
    [
      'flags',
      {
        ...base,
        schema: schemaFor('flags'),
        idKind: 'FLG',
        softDelete: true,
        restoreAction: 'restore',
        embeddedArrays: [],
        naturalKeys: ['code'],
        references: { 'programCodes[]': 'programs' },
        filters: PROGRAM_CODES_FILTER,
      },
    ],
    [
      'careNavigators',
      {
        ...base,
        schema: schemaFor('careNavigators'),
        idKind: 'CN',
        softDelete: true,
        restoreAction: 'restore',
        embeddedArrays: [],
        naturalKeys: ['employeeId'],
        references: { 'programCodes[]': 'programs' },
        filters: PROGRAM_CODES_FILTER,
      },
    ],
    // GET /api/snippets and /api/snippets/:id with IAM's snippet visibility.
    // @spec MDATA-SNIP-019, MDATA-SNIP-020, MDATA-SNIP-021
    ['snippets', { ...base, schema: schemaFor('snippets'), idKind: 'SNP', softDelete: true, restoreAction: 'restore', embeddedArrays: [], naturalKeys: [], references: { programCode: 'programs' } }],
    ['settings', { ...base, schema: schemaFor('settings'), idKind: null, softDelete: false, embeddedArrays: [], naturalKeys: [], references: {} }],
  ];
}

/** The record collections whose records share the slice-10 lifecycle handlers. */
const LIFECYCLE_COLLECTIONS = Object.freeze(['rubrics', 'flags', 'careNavigators', 'snippets']);

/**
 * The creates and actions MDATA registers: those of sub-slice 2c and its
 * addendum, then slice 10 (master-data design, Permission declarations). The
 * body is checked by the handler, so no body schema is registered; the
 * platform still refuses envelope fields and requires an integer baseVersion
 * on the record actions at check order step 7. The collection actions
 * (`setProgramAssignment`, the bulk Care Navigator status actions and the
 * import commits) carry their own per-item `baseVersion` or `previewToken`.
 * `deps` binds `initializeProgramSla`, `referencesTo` and `programOpenWork`;
 * MDATA_PERMISSIONS reads only the names. The import handlers check the
 * Administrator capability on the previews and register the two kinds once
 * per process (server/services/master-data/import-kinds.js).
 */
// @spec MDATA-WRITE-012
function actionEntries(deps = {}) {
  const { initializeProgramSla = null, referencesTo: references = null, programOpenWork = null } = deps;
  const lifecycle = LIFECYCLE_COLLECTIONS.flatMap((collection) => {
    const bound = { collection, referencesTo: references };
    const names = collection === 'careNavigators' ? ['update', 'activate', 'delete', 'restore'] : ['update', 'activate', 'deactivate', 'delete', 'restore'];
    const handlers = { update: updateRecord, activate: activateRecord, deactivate: deactivateRecord, delete: deleteRecord, restore: restoreRecord };
    return names.map((name) => ({ collection, name, kind: 'record', handler: (tx, ctx) => handlers[name](tx, ctx, bound) }));
  });
  const withReferences = (handler) => (tx, ctx) => handler(tx, ctx, { referencesTo: references });
  return [
    { collection: 'programs', name: 'create', kind: 'create', handler: (tx, ctx) => createProgram(tx, ctx, { initializeProgramSla }) },
    { collection: 'programs', name: 'activate', kind: 'record', handler: activateProgram },
    { collection: 'rubrics', name: 'create', kind: 'create', handler: createRubric },
    { collection: 'flags', name: 'create', kind: 'create', handler: createFlag },
    { collection: 'careNavigators', name: 'create', kind: 'create', handler: createCareNavigator },
    { collection: 'careNavigators', name: 'deactivate', kind: 'record', handler: deactivateCareNavigator },
    { collection: 'settings', name: 'updateOrganization', kind: 'record', handler: updateOrganization },
    { collection: 'snippets', name: 'create', kind: 'create', handler: createSnippet },
    // Slice 10.
    { collection: 'programs', name: 'update', kind: 'record', handler: updateProgram },
    { collection: 'programs', name: 'deactivate', kind: 'record', handler: (tx, ctx) => deactivateProgram(tx, ctx, { programOpenWork }) },
    { collection: 'programs', name: 'addEncounterType', kind: 'record', handler: addEncounterType },
    { collection: 'programs', name: 'updateEncounterType', kind: 'record', handler: updateEncounterType },
    { collection: 'programs', name: 'removeEncounterType', kind: 'record', handler: withReferences(removeEncounterType) },
    { collection: 'programs', name: 'addReturnReason', kind: 'record', handler: addReturnReason },
    { collection: 'programs', name: 'updateReturnReason', kind: 'record', handler: updateReturnReason },
    { collection: 'programs', name: 'removeReturnReason', kind: 'record', handler: withReferences(removeReturnReason) },
    ...lifecycle,
    { collection: 'careNavigators', name: 'bulkActivate', kind: 'collection', handler: (tx, ctx) => bulkCareNavigatorStatus(tx, ctx, { target: 'active' }) },
    { collection: 'careNavigators', name: 'bulkDeactivate', kind: 'collection', handler: (tx, ctx) => bulkCareNavigatorStatus(tx, ctx, { target: 'inactive' }) },
    { collection: 'flags', name: 'setProgramAssignment', kind: 'collection', handler: setProgramAssignment },
    { collection: 'careNavigators', name: 'importCommit', kind: 'collection', handler: careNavigatorImportCommit },
    { collection: 'flags', name: 'importCommit', kind: 'collection', handler: flagImportCommit },
  ];
}

/** The body of the draft configuration query (master-data design, Reads and Visibility). */
export const draftConfigQuerySchema = z.strictObject({ programCode: z.string().min(1) });

/** The body of the deactivation preview query (master-data design, Deactivation with open work). */
export const deactivationPreviewQuerySchema = z.strictObject({ programCode: z.string().min(1) });

/** The permission declaration of every registered create and action. */
// @spec MDATA-WRITE-001, MDATA-WRITE-021, IAM-IFACE-009
export const MDATA_PERMISSIONS = Object.freeze(
  actionEntries().map(({ collection, name }) => Object.freeze({ action: `${collection}.${name}`, capability: MASTERDATA_MANAGE_CAPABILITY })),
);

/** The `mdata.*` functions MDATA provides to its siblings. */
export const MDATA_PROVIDED = Object.freeze({
  programByCode,
  careNavigatorById,
  flagByCode,
  rubricByCode,
  draftConfigFor,
  computeConfigRevision,
  isEligibleCareNavigator,
  isEligibleEncounterType,
  organizationSettings,
  snippetById,
  isEligibleReturnReason,
  activeReturnReasons,
});

/**
 * The shared CSV import mechanism other components register their kinds with
 * (MDATA-IMPORT-023). `platform.provide` takes functions only, so the
 * provided `mdata.importMechanism` is a function returning
 * `{ registerImportKind, runImportPreview, runImportCommit }` that also
 * carries the three functions as its own properties.
 */
export const MDATA_IMPORT_MECHANISM = Object.freeze(
  Object.assign(() => MDATA_IMPORT_MECHANISM, { registerImportKind, runImportPreview, runImportCommit }),
);

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 */
// @spec MDATA-WRITE-001, MDATA-WRITE-021, MDATA-FN-001, MDATA-ORG-019, DATA-DOMAIN-015, DATA-ID-018, DATA-STORE-026, MDATA-READ-014
export function register(platform) {
  const initializeProgramSla = platform.use('sla.initializeProgramSla');
  const declarePermissions = platform.use('iam.declarePermissions');

  for (const { prefix, record } of MDATA_PREFIXES) platform.prefix(prefix, { owner: MDATA_OWNER, record });
  for (const [name, options] of collectionOptions()) platform.collection(name, options);
  // @spec MDATA-READ-013
  platform.sectionDefaults('settings', 'organization', () => ({ ...ORGANIZATION_DEFAULTS }));
  platform.errorCodes(MDATA_OWNER, MDATA_ERROR_CODES.map((entry) => ({ ...entry })));
  // EVAL's functions are looked up at call time, not declared with platform.use:
  // assemblies without EVAL (MDATA's own test servers, with a stub EVAL or
  // none) use EVAL's exported functions over the same `evaluations` records.
  // @spec MDATA-FN-001, MDATA-FN-009
  const evalFunction = (name, fallback) => (...args) => (platform.provided?.(name) ?? fallback)(...args);
  const counts = { returnDecisionCount: evalFunction('eval.returnDecisionCount', returnDecisionCount), snippetUseCount: evalFunction('eval.snippetUseCount', snippetUseCount) };
  const boundReferencesTo = (tx, entityType, id) => referencesTo(tx, entityType, id, counts);
  const programOpenWork = evalFunction('eval.programOpenWork', evalProgramOpenWork);

  for (const entry of actionEntries({ initializeProgramSla, referencesTo: boundReferencesTo, programOpenWork })) {
    platform.action({ ...entry, schema: null });
  }
  platform.query({ collection: 'programs', name: 'draftConfig', schema: draftConfigQuerySchema, handler: draftConfigQuery });
  platform.query({
    collection: 'programs',
    name: 'deactivationPreview',
    schema: deactivationPreviewQuerySchema,
    handler: (view, ctx) => deactivationPreviewQuery(view, ctx, { programOpenWork }),
  });
  platform.query({ collection: 'careNavigators', name: 'importPreview', schema: null, handler: careNavigatorImportPreview });
  platform.query({ collection: 'flags', name: 'importPreview', schema: null, handler: flagImportPreview });

  // IAM registers before MDATA in every assembly, so its declarePermissions
  // is normally there now. A registry built without IAM (a registration
  // test) declares when the routes are built, once IAM's function exists.
  let declared = false;
  const declare = () => {
    if (declared) return;
    if (typeof platform.provided === 'function' && !platform.provided('iam.declarePermissions')) return;
    declarePermissions(MDATA_PERMISSIONS.map((entry) => ({ ...entry })));
    declared = true;
  };
  declare();

  platform.routes(
    (router, services) => {
      declare();
      return masterDataPublicRoutes(router, services);
    },
    { public: true },
  );

  for (const [name, fn] of Object.entries(MDATA_PROVIDED)) platform.provide(`mdata.${name}`, fn);
  // @spec MDATA-IMPORT-023, MDATA-FN-006, MDATA-FN-007, MDATA-FN-008
  platform.provide('mdata.importMechanism', MDATA_IMPORT_MECHANISM);
  platform.provide('mdata.resolveProgramTokens', resolveProgramTokens);
  platform.provide('mdata.referencesTo', boundReferencesTo);
}
