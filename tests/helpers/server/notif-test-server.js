// In-process Groundline server with the real NOTIF component (sub-slice 2g),
// for the notification pipeline tests (area A2) under
// tests/server/notifications/ and tests/api/notifications/.
//
// prepareNotifStore builds a store document on prepareEvalStore
// (eval-test-server.js: the master data of EVAL_MASTER created through the
// real MDATA API, programs HAVEN and OTHER active) with the accounts of
// NOTIF_ACCOUNTS stored as users, then adds the recurrence collections with
// the organization default policy (recur-store-setup.js
// addRecurrenceCollections), because this assembly includes the real RECUR
// component, whose startup validation requires that policy.
//
// startNotifServer starts a server on a copy of that document with the data
// component, the real IAM (createIamComponent(iamTestEnv())), MDATA, SLA,
// EVAL, RECUR and NOTIF components (server/components/notif.js exports
// `register(platform)`; data-platform design, Component registration) and,
// unless `probe: false`, the `notifprobe` test component
// (notif-probe-component.js), on startTestServer: a temporary store, the
// manual clock (NOTIF_START_ISO unless one is given), seeded ULIDs,
// scheduling off unless `jobsEnabled`, and the credentials file of the
// accounts. Every collection the assembly registers and the document lacks
// (the NOTIF collections, the probe's) is added empty. NOTIFY_CHANNELS is
// removed from the process environment first, so NOTIF runs with its default
// (in-app only, NOTIF-OUT-001).
//
// Accounts sign in on demand through POST /api/auth/login (`as(key)`); the
// keys in `signIn` (default ['admin']) sign in at start. Moving the clock
// drops every session, so the next request of each account signs in again
// at the new time.
//
// reloadNotifServer(handle, { edit, clockIso }) reads the committed store file
// of a running server, closes it, applies `edit(document, { atIso })` and
// starts a new server on the result with the same accounts, fixture, probe
// and NOTIF entry. The new clock defaults to one hour after the old one and
// must be later than every instant the old server used: the seeded ULID
// randomness restarts with each server, so an ID allocated at an earlier or
// equal millisecond could repeat one already stored.
//
// spyOnNotify(entry) wraps the NOTIF component so every call of its provided
// `notif.notify` is recorded before it runs (with an optional `inspect(tx,
// requests)` reading the transaction at call time). recordRegistrations(entry)
// wraps a component so the registry calls it makes are recorded.
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003, DATA-SEAM-009

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerNotif } from '../../../server/components/notif.js';
import { createRegistry } from '../../../server/registry.js';

import { currentOwnerOf, openAttemptOf } from './eval-scenarios.js';
import { EVAL_ACCOUNTS, evalComponent, prepareEvalStore } from './eval-test-server.js';
import { credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { criticalOtherContent, highHavenContent, NOTIF_START_ISO } from './notif-fixtures.js';
import {
  createNotifProbeComponent,
  NOTIF_PROBE_COLLECTION,
  NOTIF_PROBE_JOBS,
  NOTIF_PROBE_PREFIX,
  probeEditLedger,
  probeEditNotification,
  probeEmit,
  probeSeedStep,
} from './notif-probe-component.js';
import { addRecurrenceCollections } from './recur-store-setup.js';
import { recurComponent } from './recur-test-server.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** The real NOTIF component as an assembly entry. */
export const notifComponent = Object.freeze({ key: 'notif', register: registerNotif });

/** A system transaction for store edits on a running server (no notification requests). */
export const NOTIF_SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/** A job transaction under the probe's job name, for direct `repo.transact` calls. */
export const NOTIF_PROBE_JOB_TX = Object.freeze({ source: 'job', actor: Object.freeze({ system: true, jobName: NOTIF_PROBE_JOBS.emit }), requestId: null });

const EXTRA_USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount(key, n, name, email, role, programCodes) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, EXTRA_USERS_MS)}`,
    name,
    email,
    role,
    programCodes: Object.freeze([...programCodes]),
    status: 'active',
    hasPassword: true,
  });
}

/**
 * Every stored account, keyed by `key`: the IAM test accounts (admin, qas,
 * qaLead, opsPersonnel, opsLead, director in HAVEN; outsider, a QAS in OTHER;
 * multi, an Ops Lead in HAVEN and OTHER; inactive and unset stored but unable
 * to sign in), EVAL's qas2 (a second HAVEN QAS), and a second QA Lead, Ops
 * Lead, Program Director, Administrator and Operational Personnel user in
 * HAVEN, plus a second QAS and an Operational Personnel user in OTHER. OTHER
 * has no QA Lead, so a High or Critical submission there finds no reviewer.
 */
export const NOTIF_ACCOUNTS = Object.freeze({
  ...IAM_TEST_ACCOUNTS,
  qas2: EVAL_ACCOUNTS.qas2,
  qaLead2: extraAccount('qaLead2', 201, 'Test Second QA Lead', 'qa.lead2@test.local', 'qa_lead', ['HAVEN']),
  opsLead2: extraAccount('opsLead2', 202, 'Test Second Ops Lead', 'ops.lead2@test.local', 'ops_lead', ['HAVEN']),
  programDirector: extraAccount('programDirector', 203, 'Test Second Program Director', 'program.director2@test.local', 'program_director', ['HAVEN']),
  admin2: extraAccount('admin2', 204, 'Test Second Administrator', 'admin2@test.local', 'administrator', []),
  ops2: extraAccount('ops2', 205, 'Test Second Ops Personnel', 'ops.personnel2@test.local', 'ops_personnel', ['HAVEN']),
  qasOther: extraAccount('qasOther', 206, 'Test Second Outside QAS', 'qas.other@test.local', 'qas', ['OTHER']),
  opsOther: extraAccount('opsOther', 207, 'Test Outside Ops Personnel', 'ops.other@test.local', 'ops_personnel', ['OTHER']),
});

/** NOTIF_ACCOUNTS as a list. */
export const NOTIF_ACCOUNT_LIST = Object.freeze(Object.values(NOTIF_ACCOUNTS));

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** The collection names a set of components registers (on a throwaway registry). */
export function registeredCollectionNames(components) {
  const registry = createRegistry();
  for (const component of components) component.register(registry);
  return registry.collections().map((entry) => entry.name);
}

function assembly({ notif, probe }) {
  return [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    evalComponent,
    recurComponent,
    notif,
    ...(probe ? [probe] : []),
  ];
}

/**
 * Prepares the store document of a notification test file.
 * @param {{ accounts?: object[], setup?: Function, edit?: (document: object, fixture: object) => void | Promise<void> }} [opts]
 *   setup: more API calls on the first server (as the Administrator), merged into the fixture
 * @returns {Promise<{ document: object, fixture: object }>}
 */
export async function prepareNotifStore({ accounts = NOTIF_ACCOUNT_LIST, setup, edit } = {}) {
  return prepareEvalStore({
    accounts,
    ...(setup ? { setup } : {}),
    edit: async (document, fixture) => {
      addRecurrenceCollections(document);
      if (edit) await edit(document, fixture);
    },
  });
}

/**
 * Starts the notification server on a copy of a prepared document (one is
 * prepared when none is given).
 * @param {{
 *   document?: object,
 *   fixture?: object,
 *   accounts?: object[],
 *   clockIso?: string,
 *   signIn?: string[],
 *   jobsEnabled?: boolean,
 *   probe?: boolean | object,
 *   notif?: { key: 'notif', register: Function },
 * }} [opts]
 *   probe: true (default) assembles a new probe component, an object assembles that probe, false none;
 *   notif: the NOTIF assembly entry (default the real component; spyOnNotify(...).component to spy)
 */
export async function startNotifServer({
  document,
  fixture = null,
  accounts = NOTIF_ACCOUNT_LIST,
  clockIso = NOTIF_START_ISO,
  signIn: signInKeys = ['admin'],
  jobsEnabled = false,
  probe = true,
  notif = notifComponent,
} = {}) {
  if (!document) ({ document, fixture } = await prepareNotifStore({ accounts }));
  delete process.env.NOTIFY_CHANNELS;

  const probeComponent = probe === true ? createNotifProbeComponent() : probe || null;
  const components = assembly({ notif, probe: probeComponent });
  const store = structuredClone(document);
  for (const name of registeredCollectionNames(assembly({ notif, probe: probeComponent ? createNotifProbeComponent() : null }))) {
    if (!Array.isArray(store[name])) store[name] = [];
  }

  const server = await startTestServer({
    components,
    clock: createManualClock(clockIso),
    store,
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    ...(jobsEnabled ? { config: { jobsEnabled: true } } : {}),
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));
  const sessions = new Map();

  function account(key) {
    const found = byKey[key];
    if (!found) throw new Error(`No notification test account with key ${key}.`);
    return found;
  }

  async function signInAs(key) {
    if (sessions.has(key)) return sessions.get(key);
    const result = await signIn(server, { email: account(key).email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const session = { ...result, account: account(key) };
    sessions.set(key, session);
    return session;
  }

  async function as(key) {
    return (await signInAs(key)).client;
  }

  function list(collection) {
    return server.repo.list(collection, {}).map((record) => structuredClone(record));
  }

  function matches(record, filter) {
    if (typeof filter === 'function') return filter(record);
    return Object.entries(filter ?? {}).every(([field, value]) => record[field] === value);
  }

  function evaluation(id) {
    const record = server.repo.get('evaluations', id);
    return record ? structuredClone(record) : undefined;
  }

  async function configRevision(key, programCode) {
    const res = await (await as(key)).query('programs', 'draftConfig', { programCode });
    return dataOf(res, 200, `The draft configuration of ${programCode}`).configRevision;
  }

  const handle = {
    ...server,
    close: server.close,
    fixture,
    accounts: byKey,
    accountList: accounts,
    probe: probeComponent,
    notifEntry: notif,
    signInAs,
    as,
    /** The account with a key. */
    account,
    /** The user ID of an account. */
    userId(key) {
      return account(key).id;
    },
    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /** Sets the manual clock and drops every session. */
    setClock(iso) {
      server.clock.set(iso);
      sessions.clear();
    },
    /** Moves the manual clock forward by `ms` and drops every session. */
    advance(ms) {
      handle.setClock(new Date(server.clock.nowMs() + ms).toISOString());
    },
    /** The committed storeRev. */
    storeRev() {
      return server.repo.storeRev();
    },
    /** The committed storeEpoch. */
    storeEpoch() {
      return server.repo.storeEpoch();
    },
    /** Every committed record of a collection (deep copies), in stored order. */
    records: list,
    /** Every committed notification (deep copies), in stored order. */
    notifications() {
      return list('notifications');
    },
    /** The committed notifications addressed to an account, in stored order. */
    notificationsFor(key) {
      const id = account(key).id;
      return list('notifications').filter((n) => n.recipientUserId === id);
    },
    /** The committed notification with an ID (a deep copy), or undefined. */
    notificationById(id) {
      const record = server.repo.get('notifications', id);
      return record ? structuredClone(record) : undefined;
    },
    /** The committed ledger rows matching a field filter object or a predicate, in stored order. */
    ledgerRows(filter = {}) {
      return list('notificationLedger').filter((row) => matches(row, filter));
    },
    /** Every committed outbox entry. */
    outbox() {
      return list('outbox');
    },
    /** Every committed probe record, in stored order. */
    probeRecords() {
      return list(NOTIF_PROBE_COLLECTION);
    },
    /** Every committed audit event, in stored order. */
    auditEvents() {
      return list('auditEvents');
    },
    /** The committed audit events with the given IDs, in the order given. */
    auditEventsById(ids) {
      const all = list('auditEvents');
      return ids.map((id) => all.find((event) => event.id === id));
    },
    /** The committed evaluation (a deep copy), or undefined. */
    evaluation,
    /** The open SLA attempt of a committed evaluation, or null. */
    openAttempt(id) {
      return openAttemptOf(evaluation(id));
    },
    /** The current ownership entry of a committed evaluation's open attempt, or null. */
    currentOwnership(id) {
      return currentOwnerOf(openAttemptOf(evaluation(id)));
    },
    /** POST /api/evaluations/:id/actions/<name> as an account, `baseVersion` defaulting to the stored version. */
    async act(key, id, name, inputs = {}, opts) {
      const body = { baseVersion: evaluation(id)?.version ?? 1, ...inputs };
      return (await as(key)).action('evaluations', id, name, body, opts);
    },
    /** Creates a HAVEN draft as an account (no submission); resolves to the committed record. */
    async createDraftEvaluation(key, n) {
      const content = highHavenContent(fixture, n);
      const created = dataOf(await (await as(key)).create('evaluations', { programCode: 'HAVEN', content }), 201, 'Creating a draft evaluation');
      return evaluation(created.id);
    },
    /**
     * Creates and submits an evaluation in one create (EVAL's create with
     * `submit: true`) as an account: High HAVEN content, or Critical OTHER
     * content for `programCode: 'OTHER'`. Resolves to `{ res, record }`.
     */
    async submitEvaluation(key, n, { programCode = 'HAVEN' } = {}) {
      const content = programCode === 'OTHER' ? criticalOtherContent(fixture, n) : highHavenContent(fixture, n);
      const body = { programCode, content, submit: true, configRevision: await configRevision(key, programCode) };
      const res = await (await as(key)).create('evaluations', body);
      return { res, record: res.status === 201 ? evaluation(res.body.data.id) : undefined };
    },
    /** POST /api/notif-probes/actions/emit as an account. */
    async emit(key, requests, { requestId, label, invalidRecord, idempotencyKey } = {}) {
      const body = { requests, ...(label ? { label } : {}), ...(invalidRecord ? { invalidRecord: true } : {}) };
      return probeEmit(await as(key), body, { requestId, idempotencyKey });
    },
    /** POST /api/notif-probes/actions/editNotification as an account (default the Administrator). */
    async editNotification(id, changes, { key = 'admin', requestId } = {}) {
      return probeEditNotification(await as(key), id, changes, { requestId });
    },
    /** POST /api/notif-probes/actions/editLedger as an account (default the Administrator). */
    async editLedger(id, changes, { key = 'admin', requestId } = {}) {
      return probeEditLedger(await as(key), id, changes, { requestId });
    },
    /** One probe emit replayed as seed step `stepNumber`, acting as `actorKey`, sent through a signed-in account. */
    async seedStep({ stepNumber, actorKey, requests, callerKey = 'admin' }) {
      return probeSeedStep(await as(callerKey), { stepNumber, actorUserId: account(actorKey).id, requests });
    },
    /** Runs a job now (`runner.run`) and resolves to its run record. */
    runJob(name, trigger = { kind: 'manual' }) {
      return server.runner.run(name, trigger);
    },
    /** Moves the clock to `iso` (dropping every session) and runs `sla.scan` as a scheduled tick. */
    scanAt(iso) {
      handle.setClock(iso);
      return server.runner.run('sla.scan', { kind: 'schedule' });
    },
    /** A direct transaction under the probe's job actor (NOTIF_PROBE_JOB_TX), for pipeline checks without HTTP. */
    probeTransaction(work) {
      return server.repo.transact(work, NOTIF_PROBE_JOB_TX);
    },
    /** Inserts a probe record inside a transaction; resolves to its ID. */
    async insertProbeRecord(tx, label, { requestCount = 0 } = {}) {
      const id = await tx.allocateId(NOTIF_PROBE_PREFIX);
      await tx.insert(NOTIF_PROBE_COLLECTION, { id, label, action: 'job', requestCount, targetId: null });
      return id;
    },
    /**
     * Changes a stored user in a system transaction that queues no
     * notification request (a store edit, so no recheck is sent).
     */
    async updateUser(key, changes) {
      const id = account(key).id;
      await server.repo.transact(async (tx) => {
        const current = await tx.get('users', id);
        if (!current) throw new Error(`No users record ${id} in the store.`);
        await tx.update('users', id, { ...structuredClone(current), ...structuredClone(changes) });
      }, NOTIF_SYSTEM_TX);
      return structuredClone(server.repo.get('users', id));
    },
    /** The committed store file, parsed. */
    readDocument() {
      return readStoreFile(server.dataPath);
    },
  };

  try {
    for (const key of signInKeys) await signInAs(key);
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
  return handle;
}

/**
 * Reads a running server's committed store file, closes it, applies
 * `edit(document, { atIso })` and starts a new server on the result.
 * @param {object} handle a startNotifServer handle
 * @param {{ edit?: (document: object, context: { atIso: string }) => void | Promise<void>, clockIso?: string, signIn?: string[], jobsEnabled?: boolean }} [opts]
 * @returns {Promise<object>} the new handle
 */
export async function reloadNotifServer(handle, { edit, clockIso, signIn: signInKeys, jobsEnabled } = {}) {
  const nextIso = clockIso ?? new Date(handle.clock.nowMs() + 60 * 60 * 1000).toISOString();
  if (Date.parse(nextIso) <= handle.clock.nowMs()) {
    throw new Error(`reloadNotifServer: the new clock ${nextIso} must be later than the old one ${handle.clock.nowIso()}.`);
  }
  const document = await readStoreFile(handle.dataPath);
  const atIso = new Date(Math.floor((handle.clock.nowMs() + Date.parse(nextIso)) / 2)).toISOString();
  await handle.close();
  if (edit) await edit(document, { atIso });
  return startNotifServer({
    document,
    fixture: handle.fixture,
    accounts: handle.accountList,
    clockIso: nextIso,
    probe: handle.probe ?? false,
    notif: handle.notifEntry,
    ...(signInKeys ? { signIn: signInKeys } : {}),
    ...(jobsEnabled ? { jobsEnabled } : {}),
  });
}

/** A Proxy over a registry that hands every call through, except the calls `intercept` replaces. */
function proxiedPlatform(platform, intercept) {
  // The Proxy target is an empty object, so the trap may answer freely even
  // when the registry hands components a frozen platform object.
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (Object.prototype.hasOwnProperty.call(intercept, prop)) return intercept[prop];
        const value = Reflect.get(platform, prop);
        return typeof value === 'function' ? value.bind(platform) : value;
      },
      has(_target, prop) {
        return Object.prototype.hasOwnProperty.call(intercept, prop) || prop in platform;
      },
    },
  );
}

/**
 * Wraps the NOTIF component so every call of its provided `notif.notify` is
 * recorded before it runs.
 * @param {{ key: 'notif', register: Function }} [entry]
 * @returns {{ component: object, calls: object[], setInspect: (fn: ((tx: object, requests: object[]) => unknown) | null) => void, reset: () => void }}
 *   each call: { requests, requestId, jobName, source, observed }
 */
export function spyOnNotify(entry = notifComponent) {
  const calls = [];
  let inspect = null;

  function wrap(fn) {
    return async function spiedNotify(tx, requests) {
      calls.push({
        requests: structuredClone(requests),
        requestId: tx?.requestId ?? null,
        jobName: tx?.jobName ?? null,
        source: tx?.source ?? null,
        observed: inspect ? inspect(tx, requests) : null,
      });
      return fn(tx, requests);
    };
  }

  const component = {
    key: entry.key,
    register(platform) {
      return entry.register(
        proxiedPlatform(platform, {
          provide: (name, fn) => platform.provide(name, name === 'notif.notify' ? wrap(fn) : fn),
        }),
      );
    },
  };
  return {
    component,
    calls,
    setInspect(fn) {
      inspect = fn ?? null;
    },
    reset() {
      calls.length = 0;
    },
  };
}

/**
 * Wraps a component so the registry calls it makes during `register` are
 * recorded (each call's first argument, or `[name, options]` for collection,
 * prefix and healthSection).
 * @returns {{ component: object, recorded: { actions: object[], queries: object[], collections: object[], jobs: object[], routes: number, provided: string[] } }}
 */
export function recordRegistrations(entry) {
  const recorded = { actions: [], queries: [], collections: [], jobs: [], routes: 0, provided: [] };
  const component = {
    key: entry.key,
    register(platform) {
      return entry.register(
        proxiedPlatform(platform, {
          action: (options) => {
            recorded.actions.push(options);
            return platform.action(options);
          },
          query: (options) => {
            recorded.queries.push(options);
            return platform.query(options);
          },
          collection: (name, options) => {
            recorded.collections.push({ name, ...options });
            return platform.collection(name, options);
          },
          job: (options) => {
            recorded.jobs.push(options);
            return platform.job(options);
          },
          routes: (build, options) => {
            recorded.routes += 1;
            return platform.routes(build, options);
          },
          provide: (name, fn) => {
            recorded.provided.push(name);
            return platform.provide(name, fn);
          },
        }),
      );
    },
  };
  return { component, recorded };
}

/** The production assembly entries in order, for registry checks without a server. */
export function productionAssembly({ notif = notifComponent } = {}) {
  return assembly({ notif, probe: null });
}
