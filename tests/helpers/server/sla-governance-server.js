// Store setup and in-process server for the SLA configuration governance API
// tests of sub-slice 2d (tests/api/sla/config-requests-create.test.js,
// config-requests-decisions.test.js, activations.test.js, preview.test.js).
//
// prepareSlaGovernanceStore builds a store document in three steps:
//   1. a first server (startMasterDataServer with the stub EVAL sibling, which
//      registers `evaluations`) runs at PREPARE_ISO and creates the programs
//      HAVEN and OTHER through the real MDATA API create, so SLA's
//      initializeProgramSla gives each its calendar (revision 1, effective
//      from PREPARE_ISO), SLA configuration and default breach categories;
//      both programs are activated;
//   2. its committed store file is read and the `users` collection is set to
//      the governance test accounts (storedUserRecord), now that their
//      programs exist;
//   3. an optional `build(document)` adds records (for example an evaluation
//      with an open attempt, addEvaluationWithOpenSubmission below).
//
// startSlaGovernanceServer then starts a server on a copy of the document
// with the data component, the real IAM, MDATA and SLA components, the stub
// NOTIF sibling (which records every notification request with its
// transaction's source and job name) and the stub EVAL sibling, a manual
// clock at GOV_START_ISO (Monday 2026-10-05, 11:00 in New York) unless
// another instant is given, and scheduling off unless `jobsEnabled` is set.
// No session is opened: `signInAs(key)` signs an account in at the current
// clock and resolves to its session client.
//
// Every server of a test file starts later than PREPARE_ISO, so the ULIDs it
// allocates with the same seeded randomness never repeat an ID the first
// server allocated (the time part differs).
//
// Assumptions where no design fixes the detail:
//   - the `directory` argument of openAttempt is an array of user directory
//     entries `{ id, name, role, status, programCodes }` (identity-access
//     design, User Directory), as in the other 2d helpers;
//   - an evaluation record holds `slaAttempts` beside the fields the stub
//     EVAL schema requires (`status`, `programCode`, `deleted`).
//
// Test data only: every name and email below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003, DATA-SEAM-009

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { openAttempt } from '../../../src/domain/sla.js';

import { createStubNotify } from './fixture-component.js';
import { createStubEval, credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv, storedUserRecord } from './iam-test-server.js';
import { activateProgram, createProgram, createRubric, prepareMasterDataStore } from './mdata-store-setup.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** When the first server creates the programs (08:00 in New York): every initial calendar is effective from here. */
export const PREPARE_ISO = '2026-10-05T12:00:00.000Z';

/** The default clock of a governance test server: Monday 2026-10-05, 11:00 in New York (EDT, UTC-4). */
export const GOV_START_ISO = '2026-10-05T15:00:00.000Z';

/** The programs every prepared store holds, both active. */
export const GOV_PROGRAMS = Object.freeze([
  Object.freeze({ code: 'HAVEN', name: 'Haven' }),
  Object.freeze({ code: 'OTHER', name: 'Other Program' }),
]);

const EXTRA_USERS_MS = Date.parse('2026-03-01T00:00:00.000Z');

/**
 * The governance test accounts: the IAM test accounts of every role assigned
 * to HAVEN (the Administrator has no program), plus a second Program Director
 * of HAVEN.
 */
export const GOV_ACCOUNTS = Object.freeze({
  admin: IAM_TEST_ACCOUNTS.admin,
  qas: IAM_TEST_ACCOUNTS.qas,
  qaLead: IAM_TEST_ACCOUNTS.qaLead,
  opsPersonnel: IAM_TEST_ACCOUNTS.opsPersonnel,
  opsLead: IAM_TEST_ACCOUNTS.opsLead,
  director: IAM_TEST_ACCOUNTS.director,
  director2: Object.freeze({
    key: 'director2',
    id: `USR-${testUlid(61, EXTRA_USERS_MS)}`,
    name: 'Test Second Program Director',
    email: 'director.two@test.local',
    role: 'program_director',
    programCodes: Object.freeze(['HAVEN']),
    status: 'active',
    hasPassword: true,
  }),
});

/** GOV_ACCOUNTS as a list. */
export const GOV_ACCOUNT_LIST = Object.freeze(Object.values(GOV_ACCOUNTS));

/** An account with some fields changed (storedUserRecord adds the deactivation record for status `inactive`). */
export function changedAccount(account, changes) {
  return Object.freeze({ ...account, ...changes, programCodes: Object.freeze([...(changes.programCodes ?? account.programCodes)]) });
}

/** The user directory entries of the given accounts. */
export function directoryOf(accounts) {
  return accounts.map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes: [...programCodes] }));
}

/** The stored record of a program's subject (`programCalendars` or `programSlaConfigs`) in a store document. */
export function storedSubjectRecord(document, collection, programCode) {
  const record = (document[collection] ?? []).find((r) => r.programCode === programCode);
  if (!record) throw new Error(`No ${collection} record for ${programCode} in the store document.`);
  return record;
}

/**
 * Adds to a store document a draft evaluation of a program whose first save
 * opened its `qas_submission` attempt at `atIso`, built by the real
 * openAttempt with the stored calendar and SLA configuration, and advances
 * the evaluation sequence. Returns the stored evaluation.
 * @param {object} document
 * @param {{ programCode?: string, qas?: object, atIso?: string, accounts?: object[] }} [opts]
 */
export function addEvaluationWithOpenSubmission(document, { programCode = 'HAVEN', qas = GOV_ACCOUNTS.qas, atIso = '2026-10-05T14:00:00.000Z', accounts = GOV_ACCOUNT_LIST } = {}) {
  const lastNumber = document.sequences?.evaluation?.lastNumber ?? 1000;
  const number = lastNumber + 1;
  const draft = {
    id: `EV-${number}`,
    version: 1,
    createdAtIso: atIso,
    createdByUserId: qas.id,
    updatedAtIso: atIso,
    updatedByUserId: qas.id,
    deleted: null,
    status: 'draft',
    programCode,
    assignedQasUserId: qas.id,
    assignedOpsUserId: null,
    opsAssigneeUserIds: [],
    encounterFirstEnteredAtIso: atIso,
    slaAttempts: [],
  };
  const idMs = Date.parse(atIso) - 60 * 60 * 1000;
  const evaluation = openAttempt(draft, {
    stageType: 'qas_submission',
    owner: { ownerKind: 'user', ownerUserId: qas.id, chosen: false },
    atIso,
    startBasis: 'first_save',
    effectiveSeverity: null,
    calendar: storedSubjectRecord(document, 'programCalendars', programCode),
    slaConfig: storedSubjectRecord(document, 'programSlaConfigs', programCode),
    directory: directoryOf(accounts),
    ids: { attemptId: `ATT-${testUlid(700 + number, idMs)}`, ownershipEntryId: `OWN-${testUlid(800 + number, idMs)}` },
  });
  document.evaluations = [...(document.evaluations ?? []), evaluation];
  document.sequences = { ...(document.sequences ?? {}), evaluation: { ...(document.sequences?.evaluation ?? {}), lastNumber: number } };
  return evaluation;
}

/**
 * Prepares a store document for the governance tests.
 * @param {{ accounts?: object[], build?: (document: object) => void | Promise<void> }} [opts]
 * @returns {Promise<object>} the document
 */
export async function prepareSlaGovernanceStore({ accounts = GOV_ACCOUNT_LIST, build } = {}) {
  const { document } = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()], clock: createManualClock(PREPARE_ISO) },
    setup: async (server) => {
      for (const program of GOV_PROGRAMS) {
        const rubric = await createRubric(server.client, { name: `${program.name} overall quality` });
        const created = await createProgram(server.client, {
          programCode: program.code,
          name: program.name,
          rubrics: [{ rubricCode: rubric.code, weight: 100 }],
          encounterTypes: [{ label: 'Inbound call' }],
        });
        await activateProgram(server.client, program.code, created.version);
      }
      return {};
    },
  });
  document.users = accounts.map(storedUserRecord);
  if (!Array.isArray(document.evaluations)) document.evaluations = [];
  if (build) await build(document);
  return document;
}

/**
 * Starts a server on a copy of a prepared store document.
 * @param {{ document: object, accounts?: object[], clockIso?: string, jobsEnabled?: boolean }} opts
 */
export async function startSlaGovernanceServer({ document, accounts = GOV_ACCOUNT_LIST, clockIso = GOV_START_ISO, jobsEnabled = false }) {
  const clock = createManualClock(clockIso);
  const notify = createStubNotify();
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    notify.component,
    createStubEval(),
  ];
  const server = await startTestServer({
    components,
    notify,
    clock,
    store: structuredClone(document),
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    ...(jobsEnabled ? { config: { jobsEnabled: true } } : {}),
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));

  const handle = {
    ...server,
    close: server.close,
    accounts: byKey,

    /** Signs in an account by key at the current clock; resolves to its session client. */
    async signInAs(key) {
      const account = byKey[key];
      if (!account) throw new Error(`No test account with key ${key}.`);
      const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
      return result.client;
    },

    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },

    /** Every record of a collection in the committed store, in stored order. */
    records(collection) {
      return server.repo.list(collection, {});
    },

    /** One committed record, or null. */
    record(collection, id) {
      return server.repo.get(collection, id) ?? null;
    },

    /** The committed record of a program's calendar. */
    calendarOf(programCode = 'HAVEN') {
      return server.repo.list('programCalendars', {}).find((r) => r.programCode === programCode) ?? null;
    },

    /** The committed record of a program's SLA configuration. */
    slaConfigOf(programCode = 'HAVEN') {
      return server.repo.list('programSlaConfigs', {}).find((r) => r.programCode === programCode) ?? null;
    },

    /** Every audit event of the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },

    /** The number of notification calls so far (a mark for notifyCallsSince). */
    notifyMark() {
      return server.notify.calls.length;
    },

    /** Notification calls (one per transaction that requested any) from index `mark`. */
    notifyCallsSince(mark = 0) {
      return server.notify.calls.slice(mark);
    },

    /**
     * Sets the clock to `iso` (when given) and runs sla.activations once with
     * the manual trigger.
     * @returns {Promise<{ record: object, calls: object[], storeRevBefore: number, storeRevAfter: number }>}
     */
    async runActivationsAt(iso) {
      if (iso) server.clock.set(iso);
      const mark = server.notify.calls.length;
      const storeRevBefore = server.repo.storeRev();
      const record = await server.runner.run('sla.activations', { kind: 'manual' });
      return {
        record,
        calls: server.notify.calls.slice(mark),
        storeRevBefore,
        storeRevAfter: server.repo.storeRev(),
      };
    },

    /** The store file as it is on disk now (read before close, which removes the directory). */
    readStore() {
      return readStoreFile(server.dataPath);
    },
  };
  return handle;
}

/**
 * Runs fn with a started governance server and always closes it.
 * @template T
 * @param {Parameters<typeof startSlaGovernanceServer>[0]} opts
 * @param {(server: Awaited<ReturnType<typeof startSlaGovernanceServer>>) => Promise<T>} fn
 */
export async function withSlaGovernanceServer(opts, fn) {
  const server = await startSlaGovernanceServer(opts);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

/** A copy of a store document with its users replaced by the given accounts. */
export function withStoredAccounts(document, accounts) {
  const copy = structuredClone(document);
  copy.users = accounts.map(storedUserRecord);
  return copy;
}

/**
 * Polls `predicate` every 20 ms until it returns true or `timeoutMs` passes.
 * @returns {Promise<boolean>} whether the predicate became true
 */
export async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
  return predicate();
}
