// In-process Groundline server with the real RECUR component, for the
// recurrence API tests that drive inline reconciliation through real
// evaluation actions (sub-slice 2f, area A3: tests/api/recurrence/inline-*.test.js).
//
// startRecurServer copies startEvalServer's assembly (eval-test-server.js):
// the data component, the real IAM, MDATA, SLA and EVAL components, the stub
// NOTIF sibling, a manual clock (EVAL_START_ISO unless one is given),
// scheduling off, and the credentials file of the accounts. In place of
// createStubRecur it assembles the real RECUR component
// (server/components/recur.js exports `register(platform)`; data-platform
// design, Component registration), so EVAL's call to
// `recur.onEvaluationChanged` reconciles cases inside each action's
// transaction. It starts on a copy of a document from prepareRecurStore
// (recur-store-setup.js), which holds the organization default policy.
//
// The handle adds, besides the session clients:
//   - casesFor(identityKey): the committed recurrence cases with that key;
//   - recurRequests(): the requests the transactions sent to the stub NOTIF
//     whose `entity.entityType` is `recurrence_case`, in send order;
//   - recurAudit(): the committed audit events whose `entityType` is
//     `recurrence_case`, in stored order;
//   - act(key, id, name, inputs): an evaluation action with `baseVersion`
//     defaulting to the stored version;
//   - openStream(key): GET /api/events for a signed-in account.
//
// reloadRecurServer(handle, { edit, clockIso }) reads the committed store file
// of a running server, closes it, applies `edit(document, { atIso })` and
// starts a new server on the result. The new clock defaults to one hour after
// the old one and must be later than every instant the old server used: the
// seeded ULID randomness restarts with each server, so an ID allocated at an
// earlier or equal millisecond could repeat one already stored. `atIso` is the
// instant halfway between the two clocks, for the edit's envelope stamps.
//
// Test data only: every name, email and MRN is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerRecur } from '../../../server/components/recur.js';

import { EVAL_ACCOUNTS, EVAL_START_ISO, evalComponent } from './eval-test-server.js';
import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_PASSWORD, iamTestEnv } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { createSessionClient, signIn } from './session-client.js';
import { openEventStream } from './sse-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** The real RECUR component as an assembly entry. */
export const recurComponent = Object.freeze({ key: 'recur', register: registerRecur });

/** The identity key `<programCode>|<careNavigatorId>|<flagCode>` (RECUR-OCC-001). */
export function identityKey(careNavigatorId, flagCode, programCode = 'HAVEN') {
  return `${programCode}|${careNavigatorId}|${flagCode}`;
}

/**
 * Starts the recurrence server on a copy of a prepared store document.
 * @param {{
 *   document: object,
 *   fixture?: object,
 *   policy?: object,
 *   accounts?: object[],
 *   clockIso?: string,
 *   signIn?: string[],
 *   extraComponents?: object[],
 * }} opts
 *   fixture and policy are kept on the handle for the scenario steps
 */
export async function startRecurServer({
  document,
  fixture = null,
  policy = null,
  accounts = Object.values(EVAL_ACCOUNTS),
  clockIso = EVAL_START_ISO,
  signIn: signInKeys = ['qas', 'qaLead', 'admin'],
  extraComponents = [],
}) {
  const clock = createManualClock(clockIso);
  const notify = createStubNotify();
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    evalComponent,
    recurComponent,
    notify.component,
    ...extraComponents,
  ];
  const server = await startTestServer({
    components,
    notify,
    clock,
    store: structuredClone(document),
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));
  const sessions = new Map();
  const streams = [];

  async function signInAs(key) {
    if (sessions.has(key)) return sessions.get(key);
    const account = byKey[key];
    if (!account) throw new Error(`No test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const session = { ...result, account };
    sessions.set(key, session);
    return session;
  }

  function evaluation(id) {
    const record = server.repo.get('evaluations', id);
    return record ? structuredClone(record) : undefined;
  }

  function allCases() {
    return server.repo.list('recurrenceCases', {}).map((c) => structuredClone(c));
  }

  const handle = {
    ...server,
    fixture,
    policy,
    accounts: byKey,
    accountList: accounts,
    notify,
    signInAs,
    /** The session client of an account (signs it in on first use). */
    async as(key) {
      return (await signInAs(key)).client;
    },
    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /** Moves the manual clock forward. */
    advance(ms) {
      server.clock.advance(ms);
    },
    /** The committed storeRev. */
    storeRev() {
      return server.repo.storeRev();
    },
    /** The committed evaluation record (a deep copy), or undefined. */
    evaluation,
    /** The committed Care Navigator record (a deep copy), or undefined. */
    careNavigator(id) {
      const record = server.repo.get('careNavigators', id);
      return record ? structuredClone(record) : undefined;
    },
    /**
     * POST /api/evaluations/:id/actions/<name> as an account, with
     * `baseVersion` defaulting to the stored version; resolves to the raw response.
     */
    async act(key, id, name, inputs = {}, opts) {
      const body = { baseVersion: evaluation(id)?.version ?? 1, ...inputs };
      return (await handle.as(key)).action('evaluations', id, name, body, opts);
    },
    /** POST /api/recurrence-cases/:id/actions/<name> as an account; resolves to the raw response. */
    async caseAction(key, caseId, name, inputs = {}, opts) {
      const body = { baseVersion: handle.caseById(caseId)?.version ?? 1, ...inputs };
      return (await handle.as(key)).action('recurrenceCases', caseId, name, body, opts);
    },
    /** Every committed recurrence case (deep copies), in stored order. */
    cases: allCases,
    /** The committed recurrence cases with the identity key. */
    casesFor(key) {
      return allCases().filter((c) => c.identityKey === key);
    },
    /** The committed recurrence case with the ID, or undefined. */
    caseById(caseId) {
      const record = server.repo.get('recurrenceCases', caseId);
      return record ? structuredClone(record) : undefined;
    },
    /** Every committed audit event, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    /** The committed audit events with the given IDs, in the order given. */
    auditEventsById(ids) {
      const all = server.repo.list('auditEvents', {});
      return ids.map((id) => all.find((event) => event.id === id));
    },
    /** The committed audit events naming one entity, in stored order. */
    auditEventsFor(entityId) {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityId === entityId);
    },
    /** The committed audit events of recurrence cases, in stored order. */
    recurAudit() {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityType === 'recurrence_case');
    },
    /** Every notification request the transactions sent to the stub NOTIF. */
    notifyRequests() {
      return notify.requests();
    },
    /** The notification requests naming a recurrence case, in send order. */
    recurRequests() {
      return notify.requests().filter((r) => r?.entity?.entityType === 'recurrence_case');
    },
    /** The stub NOTIF calls (one per transaction that sent requests). */
    notifyCalls() {
      return notify.calls;
    },
    /** The committed store file, parsed. */
    readDocument() {
      return readStoreFile(server.dataPath);
    },
    /** Opens GET /api/events for a signed-in account. */
    async openStream(key) {
      const session = await signInAs(key);
      const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(session.account.id)}`;
      const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
      if (stream.response.status !== 200) throw new Error(`The event stream for ${key} answered ${stream.response.status}.`);
      streams.push(stream);
      return stream;
    },
    async close() {
      for (const stream of streams.splice(0)) stream.close();
      await server.close();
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
 * Reads a running server's committed store file, closes the server, applies
 * `edit(document, { atIso })` and starts a new server on the result.
 * @param {object} handle a startRecurServer handle
 * @param {{ edit?: (document: object, context: { atIso: string }) => void | Promise<void>, clockIso?: string, signIn?: string[] }} [opts]
 * @returns {Promise<object>} the new handle
 */
export async function reloadRecurServer(handle, { edit, clockIso, signIn: signInKeys } = {}) {
  const nextIso = clockIso ?? new Date(handle.clock.nowMs() + 60 * 60 * 1000).toISOString();
  if (Date.parse(nextIso) <= handle.clock.nowMs()) {
    throw new Error(`reloadRecurServer: the new clock ${nextIso} must be later than the old one ${handle.clock.nowIso()}.`);
  }
  const document = await readStoreFile(handle.dataPath);
  const atIso = new Date(Math.floor((handle.clock.nowMs() + Date.parse(nextIso)) / 2)).toISOString();
  await handle.close();
  if (edit) await edit(document, { atIso });
  return startRecurServer({
    document,
    fixture: handle.fixture,
    policy: handle.policy,
    accounts: handle.accountList,
    clockIso: nextIso,
    ...(signInKeys ? { signIn: signInKeys } : {}),
  });
}
