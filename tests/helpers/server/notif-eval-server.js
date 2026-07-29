// In-process Groundline server with the real NOTIF component driven by real
// evaluation actions, for the recipient resolution, eligibility filter,
// actor exclusion and no-recipient tests of sub-slice 2g, area A3
// (tests/api/notifications/recipients.test.js and eligibility.test.js).
//
// prepareNotifEvalStore runs prepareEvalStore (eval-test-server.js: the
// EVAL_MASTER rubrics, programs HAVEN and OTHER, flags and Care Navigators
// created through the real MDATA API) with the users of NOTIF_EVAL_ACCOUNTS,
// then adds the collections the first server did not register: the
// recurrence collections with the organization default policy
// (recur-store-setup.js addRecurrenceCollections) and an empty array for each
// collection NOTIF registers (`notifications`, `notificationLedger`,
// `outbox`; notifications design, Data Model).
//
// startNotifServer starts a server on a copy of that document with the
// production assembly order: the data component, the real IAM, MDATA, SLA,
// EVAL, RECUR and NOTIF components (server/components/notif.js exports
// `register(platform)`; data-platform design, Component registration), plus
// the `notifprobe` test component below. EVAL's transactions therefore queue
// their requests with `tx.requestNotifications` and DATA hands them to the
// real `notify(tx, requests)`. The clock is a manual clock (EVAL_START_ISO,
// Tuesday 2026-10-06 10:00 in New York, unless one is given), scheduling is
// off, and accounts sign in on first use through POST /api/auth/login.
//
// The `notifprobe` component serves POST /api/notiffix/seed-step (not
// public): it replays one action through the shared service-layer action
// entry exactly as DATA's seed generator does (`services.actionEntry.run`
// with `source: "seed"`, the plan step's request ID, the acting test user as
// `actorUserId`, `sessionId` null and `provider` "seed"; data-platform design,
// Module Map `server/services/action-entry.js` and Seed generator), and
// answers with the entry's status and body.
//
// reloadNotifServer(handle, { edit, clockIso }) reads the committed store
// file of a running server, closes it, applies `edit(document, { atIso })`
// and starts a new server on the result. The new clock defaults to one hour
// after the old one and must be later than every instant the old server
// used: the seeded ULID randomness restarts with each server, so an ID
// allocated at an earlier or equal millisecond could repeat one already
// stored. `atIso` lies halfway between the two clocks, for the edit's
// envelope stamps. editUser and dropNotificationsOf are such edits (the same
// approach as eval-store-edits.js): a user made inactive, given another role
// or moved out of HAVEN, where the slice-2 API has no user-update action.
//
// replayNotify queues one `notify` request in a user transaction of the
// given account (IAM's session-less Actor from the stored user record), for
// the two states no real action of slice 2 reaches: a Review owner whose
// current ownership entry names one user at the moment a notification is
// requested, and an Ops assignee who also holds `ops_lead`. The request is
// built from the ledger row NOTIF wrote for the real action (requestFromLedger),
// so it is the request EVAL sent, replayed after a store edit.
//
// Assumptions where no design fixes the detail:
//   - NOTIF registers exactly `notifications`, `notificationLedger` and
//     `outbox`, and its read of a removed ledger row starts from the store
//     as loaded (the in-memory deduplication set is built at startup,
//     notifications design, Ledger entry);
//   - the action body shapes are those of eval-pipeline-server.js (TEXTS,
//     RETURN_CODES, COACHING_FIELDS).
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerNotif } from '../../../server/components/notif.js';
import { buildActor } from '../../../server/iam/actor.js';

import { EVAL_ACCOUNTS, EVAL_START_ISO, evalComponent, prepareEvalStore } from './eval-test-server.js';
import { COACHING_FIELDS, havenContent, RETURN_CODES, TEXTS } from './eval-pipeline-server.js';
import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_PASSWORD, iamTestEnv } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { addRecurrenceCollections } from './recur-store-setup.js';
import { recurComponent } from './recur-test-server.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

export { COACHING_FIELDS, EVAL_START_ISO, RETURN_CODES, TEXTS };

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;

/** The real NOTIF component as an assembly entry. */
export const notifComponent = Object.freeze({ key: 'notif', register: registerNotif });

/** The collections NOTIF registers (notifications design, Data Model). */
export const NOTIF_COLLECTIONS = Object.freeze(['notifications', 'notificationLedger', 'outbox']);

/** The probe route that replays one seed plan step through the action entry. */
export const SEED_STEP_PATH = '/api/notiffix/seed-step';

const EXTRA_USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount({ key, n, name, role, programCodes, status = 'active' }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, EXTRA_USERS_MS)}`,
    name,
    email: `${key.replace(/([A-Z0-9])/g, (m) => `.${m.toLowerCase()}`)}.notif@test.local`,
    role,
    programCodes: Object.freeze([...programCodes]),
    status,
    hasPassword: true,
  });
}

/**
 * Every stored account, keyed by `key`: the EVAL_ACCOUNTS (admin; qas,
 * qaLead, opsPersonnel, opsLead, director in HAVEN; outsider, a QAS in
 * OTHER; multi, an Ops Lead in HAVEN and OTHER; inactive; unset; qas2, a
 * second HAVEN QAS) plus:
 *   - qaLead2, a second HAVEN QA Lead;
 *   - qaLeadOther, a QA Lead of OTHER only;
 *   - qaLeadInactive, a HAVEN QA Lead stored inactive;
 *   - ops2, a second HAVEN Operational Personnel user;
 *   - opsLeadOther, an Ops Lead of OTHER only;
 *   - admin2, a second Administrator;
 *   - adminInactive, an Administrator stored inactive.
 */
export const NOTIF_EVAL_ACCOUNTS = Object.freeze({
  ...EVAL_ACCOUNTS,
  qaLead2: extraAccount({ key: 'qaLead2', n: 601, name: 'Test Second QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] }),
  qaLeadOther: extraAccount({ key: 'qaLeadOther', n: 602, name: 'Test Other QA Lead', role: 'qa_lead', programCodes: ['OTHER'] }),
  qaLeadInactive: extraAccount({ key: 'qaLeadInactive', n: 603, name: 'Test Inactive QA Lead', role: 'qa_lead', programCodes: ['HAVEN'], status: 'inactive' }),
  ops2: extraAccount({ key: 'ops2', n: 604, name: 'Test Second Ops Personnel', role: 'ops_personnel', programCodes: ['HAVEN'] }),
  opsLeadOther: extraAccount({ key: 'opsLeadOther', n: 605, name: 'Test Other Ops Lead', role: 'ops_lead', programCodes: ['OTHER'] }),
  admin2: extraAccount({ key: 'admin2', n: 606, name: 'Test Second Administrator', role: 'administrator', programCodes: [] }),
  adminInactive: extraAccount({ key: 'adminInactive', n: 607, name: 'Test Inactive Administrator', role: 'administrator', programCodes: [], status: 'inactive' }),
});

/** NOTIF_EVAL_ACCOUNTS as a list. */
export const NOTIF_EVAL_ACCOUNT_LIST = Object.freeze(Object.values(NOTIF_EVAL_ACCOUNTS));

/** The account key of a stored user ID (the ID itself when no account has it). */
export function accountKeyOf(userId) {
  return NOTIF_EVAL_ACCOUNT_LIST.find((a) => a.id === userId)?.key ?? userId;
}

/** The RF-02 selection (red_flag, high): effective severity high on any score. */
export const RF02_SELECTION = Object.freeze({ evidenceTimestamp: '03:10', comment: 'Referred the caller to the wrong service line.' });

/** A HAVEN content passing the submission rules (score 96.0) with RF-02 selected: effective severity high. */
export function highContent(fixture, overrides = {}) {
  return havenContent(fixture, { flags: { 'RF-02': { ...RF02_SELECTION } }, ...overrides });
}

/**
 * Prepares the store document (once per test file).
 * @returns {Promise<{ document: object, fixture: object }>}
 */
export function prepareNotifEvalStore() {
  return prepareEvalStore({
    accounts: [...NOTIF_EVAL_ACCOUNT_LIST],
    edit: (document) => {
      addRecurrenceCollections(document);
      for (const name of NOTIF_COLLECTIONS) document[name] = [];
    },
  });
}

/**
 * The `notifprobe` test component: POST SEED_STEP_PATH with body
 * `{ collection, name, targetId, input, actorUserId, requestId }` replays one
 * action as a seed plan step and answers with the action entry's status and body.
 */
export function createSeedStepProbe() {
  const steps = [];
  return {
    steps,
    component: {
      key: 'notifprobe',
      register(platform) {
        platform.routes((router, services) => {
          router.post(SEED_STEP_PATH, async (req, res, next) => {
            try {
              const { collection, name, targetId, input, actorUserId, requestId } = req.body ?? {};
              steps.push({ collection, name, targetId, actorUserId, requestId });
              const result = await services.actionEntry.run({
                collection,
                name,
                targetId,
                input,
                actorUserId,
                sessionId: null,
                provider: 'seed',
                requestId,
                source: 'seed',
              });
              res.status(result.status).json(result.body);
            } catch (error) {
              next(error);
            }
          });
        });
      },
    },
  };
}

/** Throws unless the response has the given status; resolves to `data`. */
export function expectOk(res, what, status = 200) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** The current ownership entry of an attempt (releasedAtIso null), or null. */
export function currentOwnerOf(attempt) {
  return (attempt?.ownershipHistory ?? []).find((entry) => entry.releasedAtIso === null) ?? null;
}

/**
 * Starts the server on a copy of a prepared store document.
 * @param {{ document: object, accounts?: object[], clockIso?: string }} opts
 */
export async function startNotifServer({ document, accounts = NOTIF_EVAL_ACCOUNT_LIST, clockIso = EVAL_START_ISO }) {
  const clock = createManualClock(clockIso);
  // The stub only satisfies startTestServer's handle; the assembled NOTIF is the real one.
  const unusedStub = createStubNotify();
  const probe = createSeedStepProbe();
  const store = structuredClone(document);
  for (const name of NOTIF_COLLECTIONS) {
    if (!Array.isArray(store[name])) store[name] = [];
  }
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    evalComponent,
    recurComponent,
    notifComponent,
    probe.component,
  ];
  const server = await startTestServer({
    components,
    notify: unusedStub,
    clock,
    store,
    siblingFiles: { 'credentials.json': credentialsDocument([...accounts]) },
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));
  const sessions = new Map();
  let replaySeq = 0;

  async function session(key) {
    if (sessions.has(key)) return sessions.get(key);
    const account = byKey[key];
    if (!account) throw new Error(`No notification test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const entry = { ...result, account };
    sessions.set(key, entry);
    return entry;
  }

  function evaluation(id) {
    const record = server.repo.get('evaluations', id);
    return record ? structuredClone(record) : undefined;
  }

  function matches(row, entityId, type, entityOf) {
    if (entityId != null && entityOf(row) !== entityId) return false;
    if (type != null && row.type !== type) return false;
    return true;
  }

  const handle = {
    ...server,
    accounts: byKey,
    accountList: accounts,
    probe,
    session,
    /** The session client of an account (signs it in on first use). */
    async as(key) {
      return (await session(key)).client;
    },
    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /** Moves the manual clock forward. */
    advance(ms = MINUTE_MS) {
      server.clock.advance(ms);
    },
    /** The committed evaluation record (a deep copy), or undefined. */
    evaluation,
    /** The open SLA attempt of an evaluation (closedAtIso null), or null. */
    openAttemptOf(id) {
      return (evaluation(id)?.slaAttempts ?? []).find((a) => a.closedAtIso === null) ?? null;
    },
    /** The committed user record (a deep copy), or undefined. */
    user(key) {
      const record = server.repo.get('users', byKey[key].id);
      return record ? structuredClone(record) : undefined;
    },
    /** The current draft configuration revision of a program. */
    async configRevision(programCode = 'HAVEN', key = 'qas') {
      const res = await (await handle.as(key)).query('programs', 'draftConfig', { programCode });
      return expectOk(res, `The draft configuration of ${programCode}`).configRevision;
    },
    /** POST /api/evaluations as an account; resolves to the raw response. */
    async create(key, body, opts) {
      return (await handle.as(key)).create('evaluations', body, opts);
    },
    /**
     * POST /api/evaluations/:id/actions/<name> as an account, with
     * `baseVersion` taken from the stored record unless the inputs carry one;
     * resolves to the raw response.
     */
    async act(key, id, name, inputs = {}, opts) {
      const body = { baseVersion: evaluation(id)?.version ?? 1, ...inputs };
      return (await handle.as(key)).action('evaluations', id, name, body, opts);
    },
    /** Moves the clock one minute and runs an evaluation action that must answer 200; resolves to `data`. */
    async step(key, id, name, inputs = {}) {
      handle.advance(MINUTE_MS);
      return expectOk(await handle.act(key, id, name, inputs), `${name} on ${id} as ${key}`);
    },
    /** POST /api/notifications/:id/actions/markRead as an account; resolves to the raw response. */
    async markRead(key, notificationId, baseVersion) {
      const stored = server.repo.get('notifications', notificationId);
      const body = { baseVersion: baseVersion ?? stored?.version ?? 1 };
      return (await handle.as(key)).action('notifications', notificationId, 'markRead', body);
    },
    /**
     * Committed notifications (deep copies) in stored order, optionally only
     * those linking `entityId` and of `type`.
     */
    notifications({ entityId = null, type = null } = {}) {
      return server.repo
        .list('notifications', {})
        .filter((n) => matches(n, entityId, type, (r) => r.link?.entityId))
        .map((n) => structuredClone(n));
    },
    /** Committed ledger rows (deep copies) in stored order, optionally only those naming `entityId` and of `type`. */
    ledger({ entityId = null, type = null } = {}) {
      return server.repo
        .list('notificationLedger', {})
        .filter((r) => matches(r, entityId, type, (row) => row.entityId))
        .map((r) => structuredClone(r));
    },
    /** The IDs of every committed notification and ledger row, for notificationsSince. */
    mark() {
      return {
        notifications: new Set(server.repo.list('notifications', {}).map((n) => n.id)),
        ledger: new Set(server.repo.list('notificationLedger', {}).map((r) => r.id)),
      };
    },
    /** The notifications committed after `marked` (from mark()), filtered as notifications(). */
    notificationsSince(marked, filter = {}) {
      return handle.notifications(filter).filter((n) => !marked.notifications.has(n.id));
    },
    /** The ledger rows committed after `marked` (from mark()), filtered as ledger(). */
    ledgerSince(marked, filter = {}) {
      return handle.ledger(filter).filter((r) => !marked.ledger.has(r.id));
    },
    /** Every committed recurrence case (deep copies), in stored order. */
    recurrenceCases() {
      return server.repo.list('recurrenceCases', {}).map((c) => structuredClone(c));
    },
    /**
     * Replays one seed plan step through the probe route: `actorKey`'s user
     * acts with request ID `requestId`. Resolves to the raw response.
     */
    async seedStep({ actorKey, collection = 'evaluations', name, targetId, input, requestId }) {
      const client = await handle.as('admin');
      return client.post(SEED_STEP_PATH, { collection, name, targetId, input, actorUserId: byKey[actorKey].id, requestId });
    },
    /**
     * Queues one `notify` request in a user transaction of `actorKey`'s
     * account (IAM's session-less Actor from the stored user record);
     * resolves to `{ value, commit }`.
     */
    replayNotify(request, { actorKey }) {
      const user = server.repo.get('users', byKey[actorKey].id);
      replaySeq += 1;
      return server.repo.transact(
        async (tx) => {
          await tx.requestNotifications([request]);
        },
        { actor: buildActor(user, { sessionId: null, provider: null }), source: 'user', requestId: `req-notif-a3-replay-${replaySeq}` },
      );
    },
    /** The committed store file, parsed. */
    readDocument() {
      return readStoreFile(server.dataPath);
    },
  };
  return handle;
}

/**
 * Reads a running server's committed store file, closes it, applies
 * `edit(document, { atIso })` and starts a new server on the result.
 * @param {object} handle a startNotifServer handle
 * @param {{ edit?: (document: object, context: { atIso: string }) => void | Promise<void>, clockIso?: string }} [opts]
 * @returns {Promise<object>} the new handle
 */
export async function reloadNotifServer(handle, { edit, clockIso } = {}) {
  const nextIso = clockIso ?? new Date(handle.clock.nowMs() + HOUR_MS).toISOString();
  if (Date.parse(nextIso) <= handle.clock.nowMs()) {
    throw new Error(`reloadNotifServer: the new clock ${nextIso} must be later than ${handle.clock.nowIso()}.`);
  }
  const document = await readStoreFile(handle.dataPath);
  const atIso = new Date(Math.floor((handle.clock.nowMs() + Date.parse(nextIso)) / 2)).toISOString();
  const accounts = handle.accountList;
  await handle.close();
  if (edit) await edit(document, { atIso });
  return startNotifServer({ document, accounts, clockIso: nextIso });
}

/**
 * Store edit: changes a stored user record (`status`, `role`,
 * `programCodes`) and stamps the envelope as a committed change would. A
 * user made inactive gets a `deactivation` entry; one made active again
 * loses it.
 */
export function editUser(document, userId, fields, { atIso }) {
  const user = (document.users ?? []).find((u) => u.id === userId);
  if (!user) throw new Error(`No user ${userId} in the store document.`);
  for (const [key, value] of Object.entries(fields)) user[key] = Array.isArray(value) ? [...value] : value;
  if (fields.status === 'inactive') {
    user.deactivation = { atIso, byUserId: NOTIF_EVAL_ACCOUNTS.admin.id, reason: 'Moved to another team.' };
  } else if (fields.status === 'active') {
    user.deactivation = null;
  }
  user.version += 1;
  user.updatedAtIso = atIso;
  user.updatedByUserId = NOTIF_EVAL_ACCOUNTS.admin.id;
  return user;
}

/** Store edit: removes the notifications and ledger rows of one type on one entity (so a replay is not deduplicated). */
export function dropNotificationsOf(document, { entityId, type }) {
  document.notifications = (document.notifications ?? []).filter((n) => !(n.type === type && n.link?.entityId === entityId));
  document.notificationLedger = (document.notificationLedger ?? []).filter((r) => !(r.type === type && r.entityId === entityId));
  return document;
}

/** The `notify` request a ledger row records (the request EVAL sent for that occurrence). */
export function requestFromLedger(row, context = {}) {
  return {
    kind: 'notify',
    type: row.type,
    entity: { entityType: row.entityType, entityId: row.entityId },
    programCode: row.programCode,
    occurrenceRef: row.occurrenceRef,
    actorUserId: row.actorUserId,
    causedByUserId: row.causedByUserId,
    context,
  };
}

/**
 * Submits a new High HAVEN evaluation (create with `submit: true`) as an
 * account, one minute after the last step; resolves to its ID.
 */
export async function submitHigh(h, fixture, { authorKey = 'qas', content } = {}) {
  h.advance(MINUTE_MS);
  const configRevision = await h.configRevision('HAVEN', authorKey);
  const res = await h.create(authorKey, { programCode: 'HAVEN', content: content ?? highContent(fixture), submit: true, configRevision });
  return expectOk(res, 'Submitting a High HAVEN evaluation', 201).id;
}

/** Creates a HAVEN draft (its qas_submission attempt opens) as an account; resolves to its ID. */
export async function createDraft(h, fixture, { authorKey = 'qas', content } = {}) {
  h.advance(MINUTE_MS);
  const res = await h.create(authorKey, { programCode: 'HAVEN', content: content ?? highContent(fixture) });
  return expectOk(res, 'Creating a HAVEN draft', 201).id;
}

/** Assigns a submitted evaluation to Operations. */
export function assignToOps(h, id, { reviewerKey = 'qaLead', opsKey = 'opsPersonnel' } = {}) {
  return h.step(reviewerKey, id, 'assignToOperations', { assignedOpsUserId: h.accounts[opsKey].id, instructions: TEXTS.instructions });
}

/** Returns a submitted evaluation for rework (optionally naming the next QAS). */
export function returnForRework(h, id, { reviewerKey = 'qaLead', nextQasKey } = {}) {
  const inputs = { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) };
  if (nextQasKey) inputs.nextStageOwnerUserId = h.accounts[nextQasKey].id;
  return h.step(reviewerKey, id, 'returnForRework', inputs);
}

/** Submits coaching as the assigned coach. */
export function submitCoaching(h, id, { opsKey = 'opsPersonnel' } = {}) {
  return h.step(opsKey, id, 'submitCoaching', structuredClone(COACHING_FIELDS));
}
