// Master-data record builders and a read-only repository for server tests of
// the in-transaction functions in server/services/master-data.js
// (sub-slice 2c): draftConfigFor, computeConfigRevision, programByCode,
// careNavigatorById, flagByCode, rubricByCode, isEligibleCareNavigator and
// isEligibleEncounterType.
//
// Records are shaped as the master-data design's Data Model defines them
// (Program, Rubric, Flag definition, Care Navigator), with DATA's record
// envelope (data-platform design, Record envelope). A program record's `id`
// is its program code and it is not soft-deletable; rubrics, flags and Care
// Navigators carry `deleted`.
//
// openMasterDataRepo(document) opens a real repository (memory store, empty
// registry, manual clock), so the functions under test receive a `tx` with
// the repository's own get and list semantics. The functions only read, so
// the registry needs no collection; runRead(repo, work) runs the work inside
// repo.transact as a system transaction and returns { value, commit }.
//
// Test data only: every name below is fictional and no record holds PHI.

import { createManualClock } from '../../../server/clock.js';
import { createRegistry } from '../../../server/registry.js';
import { createMemoryStore, emptyDocument } from '../../../server/repo/memory-store.js';
import { createRepository } from '../../../server/repo/repository.js';

import { TEST_STORE_EPOCH } from './record-builders.js';
import { testUlid } from './seeded-random.js';
import { START_ISO } from './timings.js';

/** The program every default record belongs to. */
export const HAVEN = 'HAVEN';
/** A second program. */
export const OTHER = 'OTHER';

/** A fictional Administrator user ID stamped on the records. */
export const MDATA_ADMIN_ID = `USR-${testUlid(1, Date.parse('2026-01-01T00:00:00.000Z'))}`;

/** The master collections the builders fill. */
export const MASTER_DATA_COLLECTIONS = Object.freeze(['programs', 'rubrics', 'flags', 'careNavigators']);

/** The default classification bands: 85, 75, 65 and 0. */
export const DEFAULT_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 85 }),
  Object.freeze({ key: 'medium', minScore: 75 }),
  Object.freeze({ key: 'high', minScore: 65 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);

const IDS_MS = Date.parse('2026-09-01T00:00:00.000Z');
let idSeq = 0;

/** A deterministic `<PREFIX>-<ULID>` ID for master records and embedded entries. */
export function nextMdataId(prefix) {
  idSeq += 1;
  return `${prefix}-${testUlid(idSeq, IDS_MS)}`;
}

function envelope(fields, { softDelete }) {
  return {
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: MDATA_ADMIN_ID,
    updatedAtIso: START_ISO,
    updatedByUserId: MDATA_ADMIN_ID,
    ...(softDelete ? { deleted: null } : {}),
    ...fields,
  };
}

/** A soft-delete marker as DATA's record envelope defines it. */
export function deletedMarker(reason = 'Retired in a master-data test.') {
  return { atIso: START_ISO, byUserId: MDATA_ADMIN_ID, reason };
}

/** Rating guidance for ratings 1 to 5. */
export function ratingGuidanceFor(topic) {
  return {
    1: `${topic}: not attempted.`,
    2: `${topic}: attempted with major gaps.`,
    3: `${topic}: adequate.`,
    4: `${topic}: clear and complete.`,
    5: `${topic}: exemplary.`,
  };
}

/**
 * A rubric library entry (collection `rubrics`).
 * @param {object} [overrides] code, name, description, category, ratingGuidance, naCriteria, status, revision, deleted
 */
export function buildRubricRecord(overrides = {}) {
  const code = overrides.code ?? 'L1';
  const name = overrides.name ?? `Rubric ${code}`;
  return envelope(
    {
      id: nextMdataId('RUB'),
      code,
      name,
      description: `What ${name} assesses.`,
      category: 'Communication',
      ratingGuidance: ratingGuidanceFor(name),
      naCriteria: 'Not applicable when the caller ends the call first.',
      status: 'active',
      revision: 1,
      ...overrides,
    },
    { softDelete: true },
  );
}

/** An encounter type list entry `{ id, label, status }`. */
export function buildEncounterType(label, status = 'active', id = nextMdataId('ENT')) {
  return { id, label, status };
}

/**
 * A program record (collection `programs`, `id` the program code).
 * @param {string} code
 * @param {object} [overrides] name, description, rubrics, classificationBands, encounterTypes, returnReasons, status, revision
 */
export function buildProgramRecord(code, overrides = {}) {
  return envelope(
    {
      id: code,
      name: `Program ${code}`,
      description: '',
      rubrics: [],
      classificationBands: DEFAULT_BANDS.map((b) => ({ ...b })),
      encounterTypes: [],
      returnReasons: [{ code: 'rating_too_high', label: 'Rating too high', status: 'active' }],
      status: 'inactive',
      revision: 1,
      ...overrides,
    },
    { softDelete: false },
  );
}

/**
 * A flag definition (collection `flags`).
 * @param {object} [overrides] code, kind, name, description, severity, relatedRubricCode, programCodes, status, revision, deleted
 */
export function buildFlagRecord(overrides = {}) {
  const code = overrides.code ?? 'RF-01';
  return envelope(
    {
      id: nextMdataId('FLG'),
      code,
      kind: 'red_flag',
      name: `Flag ${code}`,
      description: `What flag ${code} records.`,
      severity: 'high',
      relatedRubricCode: null,
      programCodes: [HAVEN],
      status: 'active',
      revision: 1,
      ...overrides,
    },
    { softDelete: true },
  );
}

/**
 * A Care Navigator record (collection `careNavigators`).
 * @param {object} [overrides] name, employeeId, programCodes, status, deleted
 */
export function buildCareNavigatorRecord(overrides = {}) {
  return envelope(
    {
      id: nextMdataId('CN'),
      name: 'Test Care Navigator',
      employeeId: null,
      programCodes: [HAVEN],
      status: 'active',
      ...overrides,
    },
    { softDelete: true },
  );
}

/**
 * A store document (emptyDocument with the master collections) holding the
 * given records.
 * @param {{ programs?: object[], rubrics?: object[], flags?: object[], careNavigators?: object[] }} records
 */
export function masterDataDocument({ programs = [], rubrics = [], flags = [], careNavigators = [] } = {}) {
  const document = structuredClone(emptyDocument({ storeEpoch: TEST_STORE_EPOCH, nowIso: START_ISO, collections: MASTER_DATA_COLLECTIONS }));
  document.programs = structuredClone(programs);
  document.rubrics = structuredClone(rubrics);
  document.flags = structuredClone(flags);
  document.careNavigators = structuredClone(careNavigators);
  return document;
}

/** Opens a repository (memory store, empty registry, manual clock at START_ISO) over a store document. */
export function openMasterDataRepo(document) {
  return createRepository({
    store: createMemoryStore(structuredClone(document)),
    registry: createRegistry(),
    clock: createManualClock(START_ISO),
  });
}

/** The transaction options the read-only work runs under. */
export const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/**
 * Runs `work(tx)` inside repo.transact as a system transaction.
 * @template T
 * @param {object} repo
 * @param {(tx: object) => T | Promise<T>} work
 * @returns {Promise<{ value: T, commit: object | null }>}
 */
export function runRead(repo, work) {
  return repo.transact(async (tx) => work(tx), SYSTEM_TX);
}

/**
 * The standard HAVEN fixture: rubrics L1 to L3 assigned in program order L3,
 * L1, L2 (weights 50, 30, 20), plus unassigned rubrics; flags CF-03, RF-04
 * and RF-07 offered in HAVEN (stored out of order), plus an Inactive, a
 * soft-deleted and an OTHER-only flag; Care Navigators in every state; an
 * encounter type list with an Inactive entry in the middle.
 */
export function buildHavenFixture() {
  const rubrics = {
    l1: buildRubricRecord({ code: 'L1', name: 'Greeting and verification', category: 'Communication', revision: 2 }),
    l2: buildRubricRecord({ code: 'L2', name: 'Needs assessment', category: 'Assessment', naCriteria: '' }),
    l3: buildRubricRecord({ code: 'L3', name: 'Call closure', category: 'Communication', revision: 3 }),
    l4: buildRubricRecord({ code: 'L4', name: 'Benefits explanation', category: 'Knowledge' }),
    l8Inactive: buildRubricRecord({ code: 'L8', name: 'Retired script check', status: 'inactive' }),
    l9Deleted: buildRubricRecord({ code: 'L9', name: 'Deleted hold etiquette', deleted: deletedMarker() }),
  };
  const encounterTypes = {
    inbound: buildEncounterType('Inbound call'),
    outbound: buildEncounterType('Outbound follow-up', 'inactive'),
    transfer: buildEncounterType('Warm transfer'),
  };
  const haven = buildProgramRecord(HAVEN, {
    name: 'Haven',
    description: 'Fictional care-navigation program for tests.',
    rubrics: [
      { rubricCode: 'L3', weight: 50 },
      { rubricCode: 'L1', weight: 30 },
      { rubricCode: 'L2', weight: 20 },
    ],
    encounterTypes: [encounterTypes.inbound, encounterTypes.outbound, encounterTypes.transfer],
    status: 'active',
    revision: 4,
  });
  const otherEncounter = buildEncounterType('Other program intake');
  const other = buildProgramRecord(OTHER, {
    name: 'Other Program',
    rubrics: [{ rubricCode: 'L4', weight: 100 }],
    encounterTypes: [otherEncounter],
    status: 'active',
  });
  const flags = {
    rf07: buildFlagRecord({ code: 'RF-07', kind: 'red_flag', name: 'Missed callback', severity: 'medium', relatedRubricCode: 'L3', revision: 2 }),
    cf03: buildFlagRecord({ code: 'CF-03', kind: 'critical_failure', name: 'Privacy breach', severity: 'critical' }),
    rf04: buildFlagRecord({ code: 'RF-04', kind: 'red_flag', name: 'Wrong referral', severity: 'critical', programCodes: [OTHER, HAVEN] }),
    rf05Inactive: buildFlagRecord({ code: 'RF-05', name: 'Inactive flag', status: 'inactive' }),
    rf06Deleted: buildFlagRecord({ code: 'RF-06', name: 'Deleted flag', status: 'active', deleted: deletedMarker() }),
    rf08Other: buildFlagRecord({ code: 'RF-08', name: 'Other program flag', programCodes: [OTHER] }),
  };
  const careNavigators = {
    avery: buildCareNavigatorRecord({ name: 'Avery Haven', programCodes: [HAVEN] }),
    blake: buildCareNavigatorRecord({ name: 'Blake Both', employeeId: 'EMP-2001', programCodes: [OTHER, HAVEN] }),
    casey: buildCareNavigatorRecord({ name: 'Casey Inactive', programCodes: [HAVEN], status: 'inactive' }),
    drew: buildCareNavigatorRecord({ name: 'Drew Deleted', programCodes: [HAVEN], deleted: deletedMarker() }),
    emery: buildCareNavigatorRecord({ name: 'Emery Other', programCodes: [OTHER] }),
    finley: buildCareNavigatorRecord({ name: 'Finley Haven', programCodes: [HAVEN] }),
  };
  const document = masterDataDocument({
    programs: [haven, other],
    rubrics: Object.values(rubrics),
    // Stored out of offered order on purpose.
    flags: [flags.rf07, flags.rf05Inactive, flags.cf03, flags.rf08Other, flags.rf06Deleted, flags.rf04],
    careNavigators: Object.values(careNavigators),
  });
  return { document, haven, other, rubrics, flags, careNavigators, encounterTypes, otherEncounter };
}
