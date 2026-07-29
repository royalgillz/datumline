// Store setup, in-process server and request helpers for the breach category
// change set API tests (sub-slice 2d, area A9: tests/api/sla/change-sets-*.test.js).
//
// It builds on the staged SLA scan helpers (sla-scan-store.js), which build on
// startMasterDataServer and the 2b IAM helpers:
//   - prepareChangeSetStore creates the programs HAVEN and OTHER through the
//     real MDATA API create (so SLA's initializeProgramSla gives each its
//     calendar, SLA configuration with `breachCategoriesRevision` 1 and the
//     default breach categories), activates them, and stores the change set
//     test accounts as users;
//   - startChangeSetServer starts a server on a copy of that document with
//     the data component, the real IAM, MDATA and SLA components, the stub
//     NOTIF sibling and the stub EVAL sibling, a manual clock (default
//     CS_START_ISO, one hour after the preparing server, so no seeded ULID
//     repeats one the preparing server allocated), scheduling off and no
//     session; tests sign in with `signIn(key)`.
//
// Request bodies follow docs/intent/sla/sla-design.md, Breach Category
// Governance, Request bodies: a Program Director's create is
// `{ programCode }`; an Administrator's create is `{ programCode,
// baseCategoriesRevision, operations, requestReason, activationLocal }`;
// `update` takes `{ baseVersion, baseCategoriesRevision, operations }`;
// `submit` takes `{ baseVersion, requestReason, activationLocal }`;
// `withdraw` and `discard` take `{ baseVersion }`; `approve`, `reject` and
// `cancel` take `{ baseVersion, reason }`. Routes: `POST
// /api/breach-category-change-sets` and `POST
// /api/breach-category-change-sets/:id/actions/<name>` (SLA design, Routes).
//
// Test data only: every account below is fictional and no record holds PHI.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { IAM_TEST_ACCOUNTS } from './iam-test-server.js';
import { prepareSlaScanStore, startSlaScanServer, withStoredAccounts } from './sla-scan-store.js';
import { testUlid } from './seeded-random.js';

/** The manual clock start of every change set server: Monday 2026-10-05, 11:00 in New York (EDT, UTC-4). */
export const CS_START_ISO = '2026-10-05T15:00:00.000Z';

/** A future activation as entered: Tuesday 2026-10-06 09:00 in the HAVEN calendar's timezone. */
export const CS_ACTIVATION_LOCAL = '2026-10-06T09:00';

/** CS_ACTIVATION_LOCAL resolved in America/New_York (EDT, UTC-4). */
export const CS_ACTIVATION_ISO = '2026-10-06T13:00:00.000Z';

/** The timezone of the HAVEN calendar created by initializeProgramSla (the MDATA create default). */
export const CS_TIMEZONE = 'America/New_York';

/** The default breach category labels in order (SLA design, Breach Category Governance). */
export const DEFAULT_LABELS = Object.freeze(['Workload', 'Awaiting information', 'System issue', 'Other']);

/** A request reason of at least 10 characters (SLA-CHANGESET-028). */
export const REQUEST_REASON = 'Align the breach categories with the pilot review findings.';

/** A decision reason of at least 10 characters. */
export const DECISION_REASON = 'Reviewed with the program team for the pilot.';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

/** A second, fictional Program Director assigned to HAVEN. */
const DIRECTOR_TWO = Object.freeze({
  key: 'directorTwo',
  id: `USR-${testUlid(61, USERS_MS)}`,
  name: 'Test Second Program Director',
  email: 'director.two@test.local',
  role: 'program_director',
  programCodes: Object.freeze(['HAVEN']),
  status: 'active',
  hasPassword: true,
});

/** The accounts the change set tests store. */
export const CS_ACCOUNTS = Object.freeze({
  admin: IAM_TEST_ACCOUNTS.admin,
  director: IAM_TEST_ACCOUNTS.director,
  directorTwo: DIRECTOR_TWO,
  qaLead: IAM_TEST_ACCOUNTS.qaLead,
});

/** The stored accounts as a list. */
export const CS_ACCOUNT_LIST = Object.freeze(Object.values(CS_ACCOUNTS));

/**
 * A copy of an account with other fields (for example `status: 'inactive'`
 * or `programCodes: ['OTHER']`); storedUserRecord adds the deactivation
 * record for `inactive`.
 */
export function accountWith(account, changes) {
  return Object.freeze({ ...account, ...changes, programCodes: Object.freeze([...(changes.programCodes ?? account.programCodes)]) });
}

/** The store document every change set test starts from: HAVEN and OTHER created and active. */
export async function prepareChangeSetStore() {
  const { document } = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'OTHER', name: 'Other Program' },
    ],
    accounts: CS_ACCOUNT_LIST,
  });
  return document;
}

function byOrder(a, b) {
  return a.order - b.order;
}

/**
 * Starts a change set server.
 * @param {{ document: object, accounts?: object[], clockIso?: string }} opts
 *   accounts: the stored users (default CS_ACCOUNT_LIST); the document's users are replaced by them
 */
export async function startChangeSetServer({ document, accounts = CS_ACCOUNT_LIST, clockIso = CS_START_ISO }) {
  const server = await startSlaScanServer({
    document: withStoredAccounts(document, accounts),
    accounts,
    clockIso,
  });
  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));

  return Object.assign(server, {
    /** Signs in an account by key and returns its session client. */
    signIn(key) {
      if (!byKey[key]) throw new Error(`No change set test account ${key}.`);
      return server.signInAs(key);
    },

    /** The stored breach categories of a program, in `order`. */
    categories(programCode = 'HAVEN') {
      return server.records('breachCategories').filter((c) => c.programCode === programCode).sort(byOrder);
    },

    /** The stored breach category of a program with the given label. */
    categoryByLabel(label, programCode = 'HAVEN') {
      const found = server.categories(programCode).find((c) => c.label === label);
      if (!found) throw new Error(`No ${programCode} breach category labelled ${label}.`);
      return found;
    },

    /** The stored programSlaConfigs record of a program. */
    slaConfig(programCode = 'HAVEN') {
      return server.records('programSlaConfigs').find((c) => c.programCode === programCode);
    },

    /** The stored change set with the given ID. */
    changeSet(id) {
      return server.records('breachCategoryChangeSets').find((c) => c.id === id);
    },

    /** The slaConfigurationHistory entries of a program with subject `breach_categories`. */
    categoryHistory(programCode = 'HAVEN') {
      return server.records('slaConfigurationHistory').filter((h) => h.programCode === programCode && h.subject === 'breach_categories');
    },

    /** The audit events of one entity, in stored order. */
    auditOf(entityId) {
      return server.records('auditEvents').filter((e) => e.entityId === entityId);
    },

    /** The audit `action` codes of one entity, in stored order. */
    auditActionsOf(entityId) {
      return server.auditOf(entityId).map((e) => e.action);
    },

    /** Every breach_category_change_set_<status> notification request sent to NOTIF, from call index `from`. */
    changeSetEvents(from = 0) {
      return server.notify.calls
        .slice(from)
        .flatMap((call) => call.requests.map((request) => ({ ...request, _call: { source: call.source, jobName: call.jobName } })))
        .filter((r) => typeof r.type === 'string' && r.type.startsWith('breach_category_change_set_'));
    },

    /** The number of notify calls so far (a mark for changeSetEvents). */
    notifyMark() {
      return server.notify.calls.length;
    },

    /** Sets the clock and runs the sla.activations job once with the manual trigger. */
    async runActivationsAt(iso) {
      server.clock.set(iso);
      return server.runner.run('sla.activations', { kind: 'manual' });
    },
  });
}

/**
 * Runs fn with a started change set server and always closes it.
 * @template T
 * @param {Parameters<typeof startChangeSetServer>[0]} opts
 * @param {(server: Awaited<ReturnType<typeof startChangeSetServer>>) => Promise<T>} fn
 */
export async function withChangeSetServer(opts, fn) {
  const server = await startChangeSetServer(opts);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

// ---------------------------------------------------------------------------
// Requests (each resolves to the raw response { status, headers, body, text })

const COLLECTION = 'breachCategoryChangeSets';

/** A Program Director's create: `{ programCode }` starts a draft. */
export function createDraft(client, programCode = 'HAVEN') {
  return client.create(COLLECTION, { programCode });
}

/** An Administrator's direct create. */
export function createDirect(client, { programCode = 'HAVEN', baseCategoriesRevision = 1, operations, requestReason = REQUEST_REASON, activationLocal = null }) {
  return client.create(COLLECTION, { programCode, baseCategoriesRevision, operations, requestReason, activationLocal });
}

/** `update` of a draft: replaces its operations. */
export function updateDraft(client, id, { baseVersion, baseCategoriesRevision = 1, operations }) {
  return client.action(COLLECTION, id, 'update', { baseVersion, baseCategoriesRevision, operations });
}

/** `submit` of a draft. */
export function submitDraft(client, id, { baseVersion, requestReason = REQUEST_REASON, activationLocal = null }) {
  return client.action(COLLECTION, id, 'submit', { baseVersion, requestReason, activationLocal });
}

/** `approve`, `reject` or `cancel` with a decision reason. */
export function decide(client, id, name, { baseVersion, reason = DECISION_REASON }) {
  return client.action(COLLECTION, id, name, { baseVersion, reason });
}

/** `withdraw` or `discard`. */
export function settle(client, id, name, { baseVersion }) {
  return client.action(COLLECTION, id, name, { baseVersion });
}

/** GET /api/breach-category-change-sets/:id. */
export function readChangeSet(client, id) {
  return client.get(`/api/breach-category-change-sets/${encodeURIComponent(id)}`);
}

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/**
 * Creates a draft and saves the given operations into it; resolves to the
 * stored-shape draft returned by `update`.
 */
export async function draftWith(client, operations, { programCode = 'HAVEN', baseCategoriesRevision = 1 } = {}) {
  const draft = dataOf(await createDraft(client, programCode), 201, 'Creating a draft change set');
  return dataOf(await updateDraft(client, draft.id, { baseVersion: draft.version, baseCategoriesRevision, operations }), 200, 'Updating a draft change set');
}

/** Creates, fills and submits a draft; resolves to the `pending_approval` change set. */
export async function submittedWith(client, operations, { activationLocal = null, requestReason = REQUEST_REASON } = {}) {
  const draft = await draftWith(client, operations);
  return dataOf(await submitDraft(client, draft.id, { baseVersion: draft.version, requestReason, activationLocal }), 200, 'Submitting a draft change set');
}

/** A direct Administrator create that must succeed; resolves to the change set. */
export async function directWith(client, operations, opts = {}) {
  return dataOf(await createDirect(client, { operations, ...opts }), 201, 'Creating a direct change set');
}

/** Approves a change set that must accept the decision; resolves to the change set. */
export async function approved(client, changeSet) {
  return dataOf(await decide(client, changeSet.id, 'approve', { baseVersion: changeSet.version }), 200, 'Approving a change set');
}

/** The labels of a category list in `order`. */
export function labelsOf(categories) {
  return [...categories].sort(byOrder).map((c) => c.label);
}

/**
 * Asserts nothing about Vitest; returns true when a notification request
 * carries the empty context `{}`: the key is present (NOTIF's request shape
 * always has `context`) and declares no field (SLA design, Events emitted to
 * NOTIF: `{}` for the governance types).
 */
export function hasNoContext(request) {
  const context = request.context;
  return Object.hasOwn(request, 'context') && context !== null && typeof context === 'object' && !Array.isArray(context) && Object.keys(context).length === 0;
}
