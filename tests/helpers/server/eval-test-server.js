// In-process Groundline server with the real EVAL component (sub-slice 2e),
// for the evaluation workflow API tests under tests/api/evaluations/ (areas
// A4 to A10).
//
// prepareEvalStore builds a store document in three steps:
//   1. a first server (startMasterDataServer with the real EVAL component and
//      the stub RECUR sibling, so the document holds every collection EVAL
//      registers) creates the master data through the real MDATA API as the
//      Administrator: the rubric library, the programs HAVEN and OTHER (each
//      created, so SLA's initializeProgramSla gives it its calendar, SLA
//      configuration and default breach categories, then activated), the
//      flags and the Care Navigators listed under EVAL_MASTER below, and the
//      deactivation of Casey Inactive through the real deactivate action;
//   2. its committed store file is read and the `users` collection is set to
//      the test accounts (storedUserRecord), now that their programs exist;
//   3. an optional `edit(document, fixture)` changes the document where the
//      API of slice 2 has no action for the state a test needs (see
//      eval-store-edits.js).
//
// startEvalServer then starts a server on a copy of the document with the
// data component, the real IAM, MDATA, SLA and EVAL components
// (server/components/eval.js exports `register(platform)`; data-platform
// design, Component registration), the stub RECUR sibling (provides
// `recur.onEvaluationChanged`, records each call and changes nothing), the
// stub NOTIF sibling, a manual clock (EVAL_START_ISO unless one is given),
// scheduling off unless `jobsEnabled` is set, and the credentials file of the
// accounts. Accounts sign in on demand through POST /api/auth/login
// (`server.as(key)` resolves to a session client); the keys in `signIn`
// (default ['qas']) sign in at start, and `server.client` is the first one.
//
// reloadEvalServer(server, { edit, clockIso }) reads the committed store file
// of a running server, closes it, applies `edit(document, { atIso })` and
// starts a new server on the result; `atIso` is the instant halfway between
// the old and the new clocks, for the edit's envelope stamps. The new clock defaults to one hour after the old
// one, and must be later than every instant the old server used: the seeded
// ULID randomness restarts with each server, so an ID allocated at an
// earlier or equal millisecond could repeat one already stored.
//
// Timeline (UTC; New York is UTC-4 in October 2026, the HAVEN calendar is
// 09:00 to 18:00, Monday to Friday, America/New_York):
//   - PREPARE (the first server): Monday 2026-10-05T14:00Z;
//   - EVAL_START_ISO: Tuesday 2026-10-06T14:00Z (10:00 in New York).
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerEval } from '../../../server/components/eval.js';
import { draftConfigFor } from '../../../server/services/master-data.js';

import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv, storedUserRecord } from './iam-test-server.js';
import { activateProgram, createCareNavigator, createFlag, createProgram, createRubric, prepareMasterDataStore } from './mdata-store-setup.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** The first evaluation server's clock: Tuesday 2026-10-06, 10:00 in New York. */
export const EVAL_START_ISO = '2026-10-06T14:00:00.000Z';

/** The timezone of the HAVEN and OTHER program calendars (the SLA default). */
export const EVAL_TIMEZONE = 'America/New_York';

/** The real EVAL component as an assembly entry. */
export const evalComponent = Object.freeze({ key: 'eval', register: registerEval });

const EXTRA_USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

/**
 * Every stored account, keyed by `key`: the IAM test accounts (admin, qas,
 * qaLead, opsPersonnel, opsLead, director in HAVEN; outsider in OTHER; multi
 * in HAVEN and OTHER; inactive and unset stored but unable to sign in) plus
 * qas2, a second HAVEN QAS.
 */
export const EVAL_ACCOUNTS = Object.freeze({
  ...IAM_TEST_ACCOUNTS,
  qas2: Object.freeze({
    key: 'qas2',
    id: `USR-${testUlid(71, EXTRA_USERS_MS)}`,
    name: 'Test Second QAS',
    email: 'qas2@test.local',
    role: 'qas',
    programCodes: Object.freeze(['HAVEN']),
    status: 'active',
    hasPassword: true,
  }),
});

/**
 * The master data prepareEvalStore creates, in creation order. Rubric codes
 * are allocated L1, L2, L3, L4 in that order (master-data design, Rubric).
 */
export const EVAL_MASTER = Object.freeze({
  rubrics: Object.freeze([
    Object.freeze({ key: 'L1', name: 'Greeting and verification', category: 'Communication' }),
    Object.freeze({ key: 'L2', name: 'Needs assessment', category: 'Assessment' }),
    Object.freeze({ key: 'L3', name: 'Call closure', category: 'Communication' }),
    Object.freeze({ key: 'L4', name: 'Benefits explanation', category: 'Knowledge' }),
  ]),
  programs: Object.freeze([
    Object.freeze({
      programCode: 'HAVEN',
      name: 'Haven',
      rubrics: Object.freeze([
        Object.freeze({ rubricCode: 'L1', weight: 50 }),
        Object.freeze({ rubricCode: 'L2', weight: 30 }),
        Object.freeze({ rubricCode: 'L3', weight: 20 }),
      ]),
      encounterTypes: Object.freeze(['Inbound call', 'Outbound follow-up', 'Warm transfer']),
    }),
    Object.freeze({
      programCode: 'OTHER',
      name: 'Other Program',
      rubrics: Object.freeze([Object.freeze({ rubricCode: 'L4', weight: 100 })]),
      encounterTypes: Object.freeze(['Other intake']),
    }),
  ]),
  flags: Object.freeze([
    Object.freeze({ code: 'CF-01', kind: 'critical_failure', name: 'Privacy breach', severity: 'critical', programCodes: Object.freeze(['HAVEN']) }),
    Object.freeze({ code: 'RF-02', kind: 'red_flag', name: 'Wrong referral', severity: 'high', programCodes: Object.freeze(['HAVEN']) }),
    Object.freeze({ code: 'RF-03', kind: 'red_flag', name: 'Missed callback', severity: 'medium', programCodes: Object.freeze(['HAVEN']) }),
    Object.freeze({ code: 'RF-09', kind: 'red_flag', name: 'Other program flag', severity: 'high', programCodes: Object.freeze(['OTHER']) }),
  ]),
  careNavigators: Object.freeze([
    Object.freeze({ key: 'avery', name: 'Avery Haven', employeeId: 'E-401', programCodes: Object.freeze(['HAVEN']) }),
    Object.freeze({ key: 'blake', name: 'Blake Both', employeeId: 'E-402', programCodes: Object.freeze(['HAVEN', 'OTHER']) }),
    Object.freeze({ key: 'casey', name: 'Casey Inactive', employeeId: 'E-403', programCodes: Object.freeze(['HAVEN']), deactivate: true }),
    Object.freeze({ key: 'emery', name: 'Emery Other', employeeId: 'E-404', programCodes: Object.freeze(['OTHER']) }),
    Object.freeze({ key: 'jordanA', name: 'Jordan Lee', employeeId: 'E-405', programCodes: Object.freeze(['HAVEN']) }),
    Object.freeze({ key: 'jordanB', name: 'Jordan Lee', employeeId: 'E-406', programCodes: Object.freeze(['HAVEN']) }),
  ]),
});

/** The encounter type keys of EVAL_MASTER, by label. */
const ENCOUNTER_KEYS = Object.freeze({
  'Inbound call': 'inbound',
  'Outbound follow-up': 'outbound',
  'Warm transfer': 'transfer',
  'Other intake': 'otherIntake',
});

/**
 * A stub RECUR sibling providing `recur.onEvaluationChanged`. It records
 * each call `{ before, after, cause }` (deep copies) and changes nothing.
 */
export function createStubRecur() {
  const calls = [];
  return {
    calls,
    component: {
      key: 'recur',
      register(platform) {
        platform.provide('recur.onEvaluationChanged', (tx, before, after, cause) => {
          calls.push({
            evaluationId: after?.id ?? before?.id ?? null,
            before: before ? structuredClone(before) : null,
            after: after ? structuredClone(after) : null,
            cause: cause ? structuredClone(cause) : null,
          });
        });
      },
    },
    reset() {
      calls.length = 0;
    },
  };
}

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** Creates the EVAL_MASTER records through the real MDATA API; resolves to the fixture. */
async function createMasterData(client) {
  const rubrics = {};
  for (const rubric of EVAL_MASTER.rubrics) {
    const created = await createRubric(client, { name: rubric.name, category: rubric.category });
    if (created.code !== rubric.key) throw new Error(`Rubric ${rubric.name} got code ${created.code}, expected ${rubric.key}.`);
    rubrics[rubric.key] = created;
  }
  const programs = {};
  const encounterTypes = {};
  for (const program of EVAL_MASTER.programs) {
    const created = await createProgram(client, {
      programCode: program.programCode,
      name: program.name,
      rubrics: program.rubrics.map((r) => ({ ...r })),
      encounterTypes: program.encounterTypes.map((label) => ({ label })),
    });
    programs[program.programCode] = await activateProgram(client, program.programCode, created.version);
    for (const entry of programs[program.programCode].encounterTypes) {
      encounterTypes[ENCOUNTER_KEYS[entry.label]] = { ...entry, programCode: program.programCode };
    }
  }
  const flags = {};
  for (const flag of EVAL_MASTER.flags) {
    flags[flag.code] = await createFlag(client, {
      code: flag.code,
      kind: flag.kind,
      name: flag.name,
      description: `Test flag ${flag.code}: ${flag.name}.`,
      severity: flag.severity,
      programCodes: [...flag.programCodes],
    });
  }
  const careNavigators = {};
  for (const cn of EVAL_MASTER.careNavigators) {
    let created = await createCareNavigator(client, { name: cn.name, employeeId: cn.employeeId, programCodes: [...cn.programCodes] });
    if (cn.deactivate) {
      created = dataOf(
        await client.action('careNavigators', created.id, 'deactivate', { baseVersion: created.version, reason: 'Left the contact center team.' }),
        200,
        `Deactivating Care Navigator ${cn.name}`,
      );
    }
    careNavigators[cn.key] = created;
  }
  return { rubrics, programs, encounterTypes, flags, careNavigators };
}

/**
 * Prepares the store document of an evaluation API test file.
 * @param {{
 *   accounts?: object[],
 *   setup?: (server: object, fixture: object) => Promise<object | void>,
 *   edit?: (document: object, fixture: object) => void | Promise<void>,
 * }} [opts]
 *   accounts: the stored users (default every EVAL_ACCOUNTS account);
 *   setup: more API calls on the first server (as the Administrator), whose
 *   result is merged into the fixture
 * @returns {Promise<{ document: object, fixture: object }>}
 *   fixture: { rubrics, programs, encounterTypes, flags, careNavigators } as
 *   the API created them (encounterTypes keyed inbound, outbound, transfer,
 *   otherIntake; careNavigators keyed as EVAL_MASTER), plus `setup`'s result
 */
export async function prepareEvalStore({ accounts = Object.values(EVAL_ACCOUNTS), setup, edit } = {}) {
  const recur = createStubRecur();
  const { document, context } = await prepareMasterDataStore({
    serverOptions: { extraComponents: [evalComponent, recur.component] },
    setup: async (server) => {
      const fixture = await createMasterData(server.client);
      const extra = setup ? ((await setup(server, fixture)) ?? {}) : {};
      return { ...fixture, ...extra };
    },
  });
  document.users = accounts.map(storedUserRecord);
  if (edit) await edit(document, context);
  return { document, fixture: context };
}

/**
 * Starts the evaluation server on a copy of a prepared store document.
 * @param {{
 *   document: object,
 *   accounts?: object[],
 *   clockIso?: string,
 *   clock?: object,
 *   signIn?: string[],
 *   jobsEnabled?: boolean,
 *   extraComponents?: object[],
 * }} opts
 */
export async function startEvalServer({
  document,
  accounts = Object.values(EVAL_ACCOUNTS),
  clockIso = EVAL_START_ISO,
  clock,
  signIn: signInKeys = ['qas'],
  jobsEnabled = false,
  extraComponents = [],
}) {
  const theClock = clock ?? createManualClock(clockIso);
  const notify = createStubNotify();
  const recur = createStubRecur();
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    evalComponent,
    recur.component,
    notify.component,
    ...extraComponents,
  ];
  const server = await startTestServer({
    components,
    notify,
    clock: theClock,
    store: structuredClone(document),
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    ...(jobsEnabled ? { config: { jobsEnabled: true } } : {}),
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));
  const sessions = new Map();

  async function signInAs(key) {
    if (sessions.has(key)) return sessions.get(key);
    const account = byKey[key];
    if (!account) throw new Error(`No test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const session = { ...result, account };
    sessions.set(key, session);
    return session;
  }

  const handle = {
    ...server,
    close: server.close,
    accounts: byKey,
    accountList: accounts,
    recur,
    signInAs,
    /** The session client of an account (signs it in on first use). */
    async as(key) {
      return (await signInAs(key)).client;
    },
    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /** The committed evaluation record, or undefined. */
    evaluation(id) {
      return server.repo.get('evaluations', id) ?? undefined;
    },
    /** Every committed evaluation record, in stored order. */
    evaluations() {
      return server.repo.list('evaluations', { includeDeleted: true });
    },
    /** Every audit event of the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    /** The audit event with the given ID, or undefined. */
    auditEventById(id) {
      return server.repo.list('auditEvents', {}).find((event) => event.id === id);
    },
    /** The audit events naming one entity, in stored order. */
    auditEventsFor(entityId) {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityId === entityId);
    },
    /** The committed store file, parsed. */
    readDocument() {
      return readStoreFile(server.dataPath);
    },
    /** The program's current draft configuration (MDATA's draftConfigFor in a read-only transaction). */
    async draftConfig(programCode) {
      const { value } = await server.repo.transact(async (tx) => draftConfigFor(tx, programCode), {
        source: 'system',
        actor: { system: true, jobName: null },
      });
      return value;
    },
    /** Every notification request the transactions sent to the stub NOTIF. */
    notifyRequests() {
      return notify.requests();
    },
  };

  try {
    for (const key of signInKeys) await signInAs(key);
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
  if (signInKeys.length > 0) {
    handle.session = sessions.get(signInKeys[0]);
    handle.client = handle.session.client;
  }
  return handle;
}

/**
 * Reads a running server's committed store file, closes the server, applies
 * `edit(document)` and starts a new server on the result.
 * @param {object} server a startEvalServer handle
 * @param {{ edit?: (document: object, context: { atIso: string }) => void | Promise<void>, clockIso?: string, signIn?: string[], jobsEnabled?: boolean, extraComponents?: object[] }} [opts]
 * @returns {Promise<{ server: object, document: object }>} the new server and the edited document it started on
 */
export async function reloadEvalServer(server, { edit, clockIso, signIn: signInKeys, jobsEnabled, extraComponents } = {}) {
  const nextIso = clockIso ?? new Date(server.clock.nowMs() + 60 * 60 * 1000).toISOString();
  if (Date.parse(nextIso) <= server.clock.nowMs()) {
    throw new Error(`reloadEvalServer: the new clock ${nextIso} must be later than the old one ${server.clock.nowIso()}.`);
  }
  const document = await readStoreFile(server.dataPath);
  const accounts = server.accountList;
  const atIso = new Date(Math.floor((server.clock.nowMs() + Date.parse(nextIso)) / 2)).toISOString();
  await server.close();
  if (edit) await edit(document, { atIso });
  const next = await startEvalServer({
    document,
    accounts,
    clockIso: nextIso,
    ...(signInKeys ? { signIn: signInKeys } : {}),
    ...(jobsEnabled ? { jobsEnabled } : {}),
    ...(extraComponents ? { extraComponents } : {}),
  });
  return { server: next, document };
}
