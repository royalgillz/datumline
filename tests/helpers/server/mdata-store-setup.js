// Store setup for the master-data create and Care Navigator deactivation API
// tests (sub-slice 2c). It builds on startMasterDataServer
// (mdata-test-server.js: the data component, the real IAM, MDATA and SLA
// components, a stub NOTIF, a temporary store, the manual clock and a
// signed-in Administrator).
//
// Records are created through the real API creates on a first server. Its
// committed store file is read, edited where the slice-2c API has no action
// for the state a test needs (a soft-deleted rubric, flag or Care Navigator,
// a rubric code moved up to L7, an evaluation stub naming a Care Navigator),
// and loaded by every later server of the test file. Soft delete follows
// DATA's record envelope: `deleted` is `{ atIso, byUserId, reason }` and the
// change bumps `version` (data-platform design, Record envelope; Store Model,
// Soft delete and restore).
//
// Later servers start with the manual clock at RELOAD_ISO, one hour after the
// first server's clock, so the ULIDs they allocate never repeat an ID the
// first server allocated with the same seeded randomness.
//
// Test data only: every name below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';

import { IAM_TEST_ACCOUNTS } from './iam-test-server.js';
import { startMasterDataServer } from './mdata-test-server.js';
import { readStoreFile } from './temp-store.js';

/** When the test store edits happen: after the first server's records, before RELOAD_ISO. */
export const EDIT_ISO = '2026-10-05T14:30:00.000Z';

/** The manual clock start of every server loaded from a prepared store. */
export const RELOAD_ISO = '2026-10-05T15:00:00.000Z';

const ADMIN_ID = IAM_TEST_ACCOUNTS.admin.id;

function dataOf(res, status, what) {
  if (res.status !== status) {
    throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  }
  return res.body.data;
}

/** POST /api/rubrics; resolves to the created rubric. */
export async function createRubric(client, body) {
  return dataOf(await client.create('rubrics', body), 201, `Creating rubric ${JSON.stringify(body.name)}`);
}

/** POST /api/programs; resolves to the created (Inactive) program. */
export async function createProgram(client, body) {
  return dataOf(await client.create('programs', body), 201, `Creating program ${JSON.stringify(body.programCode)}`);
}

/** POST /api/programs/:programCode/actions/activate; resolves to the program. */
export async function activateProgram(client, programCode, baseVersion) {
  return dataOf(await client.action('programs', programCode, 'activate', { baseVersion }), 200, `Activating program ${programCode}`);
}

/**
 * Creates a complete program (one rubric weighted 100, one Active encounter
 * type, default bands) and activates it.
 * @returns {Promise<{ rubric: object, program: object }>}
 */
export async function createActiveProgram(client, { programCode, name, rubricName = `${name} overall quality`, encounterLabel = 'Inbound call' }) {
  const rubric = await createRubric(client, { name: rubricName });
  const created = await createProgram(client, {
    programCode,
    name,
    rubrics: [{ rubricCode: rubric.code, weight: 100 }],
    encounterTypes: [{ label: encounterLabel }],
  });
  const program = await activateProgram(client, programCode, created.version);
  return { rubric, program };
}

/** POST /api/flags; resolves to the created flag. */
export async function createFlag(client, body) {
  return dataOf(await client.create('flags', body), 201, `Creating flag ${JSON.stringify(body.code)}`);
}

/** POST /api/care-navigators; resolves to the created Care Navigator. */
export async function createCareNavigator(client, body) {
  return dataOf(await client.create('careNavigators', body), 201, `Creating Care Navigator ${JSON.stringify(body.name)}`);
}

/** The stored record of a collection in a store document, by ID. */
export function storedRecord(document, collection, id) {
  const record = (document[collection] ?? []).find((r) => r.id === id);
  if (!record) throw new Error(`No ${collection} record ${id} in the store document.`);
  return record;
}

/**
 * Soft-deletes a stored record in place in a store document, as DATA's soft
 * delete leaves it: `deleted` set, `version` + 1, the update stamps moved.
 * @returns {object} the edited record
 */
export function softDeleteStored(document, collection, id, { reason = 'Retired during test setup.', atIso = EDIT_ISO, byUserId = ADMIN_ID } = {}) {
  const record = storedRecord(document, collection, id);
  record.deleted = { atIso, byUserId, reason };
  record.version += 1;
  record.updatedAtIso = atIso;
  record.updatedByUserId = byUserId;
  return record;
}

/**
 * Appends an evaluation stub record (collection `evaluations`, registered by
 * the stub EVAL sibling) with the next `EV-<n>` ID and advances the store's
 * evaluation sequence to it.
 * @param {object} document
 * @param {object} fields e.g. { programCode, careNavigatorId, status }
 * @returns {object} the appended record
 */
export function addStoredEvaluation(document, fields) {
  if (!Array.isArray(document.evaluations)) throw new Error('The store document has no evaluations collection. Assemble the stub EVAL sibling.');
  const lastNumber = document.sequences?.evaluation?.lastNumber ?? 1000;
  const number = lastNumber + 1;
  const record = {
    id: `EV-${number}`,
    version: 1,
    createdAtIso: EDIT_ISO,
    createdByUserId: ADMIN_ID,
    updatedAtIso: EDIT_ISO,
    updatedByUserId: ADMIN_ID,
    deleted: null,
    status: 'submitted',
    ...fields,
  };
  document.evaluations.push(record);
  document.sequences = { ...(document.sequences ?? {}), evaluation: { ...(document.sequences?.evaluation ?? {}), lastNumber: number } };
  return record;
}

/**
 * Starts a first server, runs `setup(server)` (API creates), reads the
 * committed store file, closes the server and applies `edit(document,
 * context)`.
 * @param {{ setup?: (server: object) => Promise<object>, edit?: (document: object, context: object) => void | Promise<void>, serverOptions?: object }} [opts]
 *   serverOptions: options for startMasterDataServer (for example extraComponents)
 * @returns {Promise<{ document: object, context: object }>}
 */
export async function prepareMasterDataStore({ setup, edit, serverOptions = {} } = {}) {
  const server = await startMasterDataServer(serverOptions);
  let context = {};
  try {
    if (setup) context = (await setup(server)) ?? {};
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
  const document = await readStoreFile(server.dataPath);
  await server.close();
  if (edit) await edit(document, context);
  return { document, context };
}

/**
 * Starts a server on a copy of a prepared store document, with the manual
 * clock at RELOAD_ISO unless a clock is given.
 * @param {object} document
 * @param {object} [opts] options for startMasterDataServer (for example extraComponents)
 */
export function startFromDocument(document, opts = {}) {
  return startMasterDataServer({
    ...opts,
    clock: opts.clock ?? createManualClock(RELOAD_ISO),
    collections: structuredClone(document),
  });
}

/** Every audit event of the committed store with the given action, in stored order. */
export function auditEventsWithAction(server, action) {
  return server.repo.list('auditEvents', {}).filter((event) => event.action === action);
}

/** The audit event with the given ID, or undefined. */
export function auditEventById(server, id) {
  return server.repo.list('auditEvents', {}).find((event) => event.id === id);
}
