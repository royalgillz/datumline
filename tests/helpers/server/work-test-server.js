// In-process Groundline servers with the My Work read model (sub-slice 3a,
// area A7) for tests/api/work-items/my-work.test.js and
// tests/server/work/my-work-sources.test.js.
//
// Two servers, both the production assembly plus `work`
// (server/components/work.js exports `register(platform)` and registers the
// `myWork` query on collection `work-items` through `platform.query`; it is
// assembled after `notif`, as server/components/index.js lists it):
//
//   - startSeededWorkServer(options) wraps startSeededAppServer
//     (seeded-server.js) with the `work` entry as its extra component: a copy
//     of a seed run's store (masterSeed() by default; fullSeed() for the
//     per-role tests over the seeded store), the START-HERE.txt accounts and
//     the manual clock at the seed's anchor. It adds `myWorkAs(roleKey,
//     body)`, POST /api/work-items/queries/myWork as the seeded account of
//     that role key (the session is signed in once and reused), and the
//     readers the per-role checks compare against: `projectionAs` (EVAL's
//     GET /api/evaluations/:id), `caseAs` (RECUR's GET
//     /api/recurrence-cases/:id), `health()` (GET /api/health) and
//     `directory()`.
//
//   - startWorkServer(options) starts the focused fixture server: the store of
//     prepareNotifStore (notif-test-server.js: EVAL_MASTER master data made
//     through the real MDATA API, programs HAVEN and OTHER active, the
//     recurrence collections with the organization default policy, and the
//     NOTIF_ACCOUNTS users), the real IAM, MDATA, SLA, EVAL, RECUR and NOTIF
//     components, `work`, and `workhealth`, a test component whose one health
//     condition a test switches (`setDegraded`) so DATA reports system health
//     `degraded` (data-platform design, System Health: a degraded health
//     condition is a cause). The manual clock starts at NOTIF_START_ISO
//     (Tuesday 2026-10-06, 10:00 in New York) and scheduling is off. The
//     handle has the members the step helpers of notif-work-items.js,
//     recur-scenarios.js and sla-governance-steps.js use (`as`, `act`,
//     `fixture`, `advance`, `setClock`, `records`, `evaluation`,
//     `submitEvaluation`, `updateUser`, `runJob`, `clock`), plus `myWork`,
//     `itemsFor`, `projection`, `caseRead` and `setDegraded`. Moving the
//     clock drops every session, so the next request of each account signs
//     in again at the new time.
//
// Shared checks used by both test files are exported below: the WorkItem
// shape (UI-WORK-API-006 to 018), the expected `sla` of an evaluation item
// (SLA's attemptView over the stored open attempt and the user directory at
// the request time, the open-attempt shape EVAL uses), and the MRN strings
// of a store.
//
// Shapes follow docs/intent/workspace-ui/work-queues/work-queues-design.md
// (Work item read model, Sources per role) and decision G2 of
// docs/research/slice3/decisions-3.md (the work-verb keys).
//
// Final location: tests/helpers/server/work-test-server.js (imports below are
// relative to that location).
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { register as registerWork } from '../../../server/components/work.js';
import { maskMrn, normalizeMrn } from '../../../src/domain/masking.js';
import { WORK_ITEM_KINDS, WORK_VERBS } from '../../../src/domain/schemas/workItems.js';
import { attemptView, openAttemptOf } from '../../../src/domain/sla.js';
import { routeFor } from '../../../src/shell/routes.js';

import { credentialsDocument, IAM_TEST_PASSWORD } from './iam-test-server.js';
import { criticalOtherContent, highHavenContent, NOTIF_START_ISO } from './notif-fixtures.js';
import { NOTIF_ACCOUNT_LIST, NOTIF_ACCOUNTS, prepareNotifStore, productionAssembly, registeredCollectionNames } from './notif-test-server.js';
import { startSeededAppServer } from './seeded-server.js';
import { createSessionClient, signIn } from './session-client.js';
import { readStoreFile } from './temp-store.js';
import { startTestServer, TEST_ORIGIN } from './test-server.js';

export { NOTIF_ACCOUNTS, NOTIF_START_ISO };

/** The `work` component as an assembly entry. */
export const workComponent = Object.freeze({ key: 'work', register: registerWork });

/** The My Work query route (Shared conventions query endpoint). */
export const MY_WORK_PATH = '/api/work-items/queries/myWork';

export const MINUTE_MS = 60 * 1000;

/** The evaluation actions that are a QA Lead review decision. */
export const REVIEW_DECISIONS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);

/** The evaluation actions that are a QA Lead verification decision. */
export const VERIFICATION_DECISIONS = Object.freeze(['acceptCoaching', 'returnCoaching']);

/**
 * For each verb of a non-waiting item: the owner actions, any one of which
 * the caller's allowedActions on the item's record must hold (Sources per
 * role, "Every item that is not `waiting` offers an action the server allows
 * the actor now"). The Program Director's escalated and routed-case verbs
 * ask for attention only, so they have no entry.
 */
export const ACTIONS_FOR_VERB = Object.freeze({
  continue_draft: Object.freeze(['update', 'submit']),
  rework: Object.freeze(['update', 'submit']),
  review: REVIEW_DECISIONS,
  verify_coaching: VERIFICATION_DECISIONS,
  coach: Object.freeze(['saveCoachingDraft', 'submitCoaching']),
  revise_coaching: Object.freeze(['saveCoachingDraft', 'submitCoaching']),
  coaching_draft_in_progress: Object.freeze(['saveCoachingDraft', 'submitCoaching']),
  follow_up: Object.freeze(['reassignSlaOwner']),
  assign_owner: Object.freeze(['reassignSlaOwner']),
  log_completion_evidence: Object.freeze(['logAction']),
});

/** The verbs of waiting items (Sources per role, the "(waiting)" rows). */
export const WAITING_VERBS = Object.freeze(['awaiting_qa_review', 'with_operations', 'awaiting_verification', 'awaiting_decision']);

/** The fields a WorkItem.context may carry (work-queues design, Work item read model; the last three on governance items, UI-WORK-ROW-020). */
export const CONTEXT_FIELDS = Object.freeze(['careNavigatorId', 'careNavigatorNameSnapshot', 'programCode', 'scoreClassification', 'score', 'effectiveSeverity', 'contentWithheld', 'subject', 'requestedByUserId', 'requestedAtIso']);

/** The keys of EVAL's shared open-attempt shape (WorkItem.sla, EvaluationSummary, activeAttempt). */
export const OPEN_ATTEMPT_KEYS = Object.freeze([
  'attemptId',
  'stageType',
  'liveState',
  'startedAtIso',
  'deadlineIso',
  'dueSoonAtIso',
  'followUpAtIso',
  'allowanceBusinessHours',
  'calendarSnapshot',
  'currentOwner',
  'missingOwnerReason',
]);

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** IAM's user directory shape `{ id, name, role, status, programCodes }` of stored users records. */
export function directoryOf(users) {
  return users.map((u) => ({ id: u.id, name: u.name, role: u.role, status: u.status, programCodes: [...u.programCodes] }));
}

/**
 * The WorkItem.sla the server must send for an evaluation at `nowIso`: SLA's
 * attemptView of its open attempt against the directory, or null when the
 * evaluation has no open attempt.
 */
export function expectedSlaOf(evaluation, nowIso, directory) {
  const open = openAttemptOf(evaluation);
  return open ? attemptView(open, nowIso, directory) : null;
}

/** Every MRN string stored anywhere in a list of records (any `mrn` key), as entered, normalized and masked. */
export function mrnStringsOf(records) {
  const found = new Set();
  (function walk(value) {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (key === 'mrn' && typeof child === 'string' && child.trim().length > 0) {
          found.add(child);
          found.add(normalizeMrn(child));
          found.add(maskMrn(child));
        } else walk(child);
      }
    }
  })(records);
  return [...found];
}

/** Every object key anywhere inside a value (arrays and objects walked). */
export function keysDeep(value) {
  const keys = new Set();
  (function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      for (const [key, child] of Object.entries(v)) {
        keys.add(key);
        walk(child);
      }
    }
  })(value);
  return keys;
}

/** The items matching every given field (`verb`, `kind`, `entityId`, `waiting`). */
export function itemsWith(items, { verb, kind, entityId, waiting } = {}) {
  return items.filter(
    (item) =>
      (verb === undefined || item.verb === verb) &&
      (kind === undefined || item.kind === kind) &&
      (entityId === undefined || item.entity?.id === entityId) &&
      (waiting === undefined || item.waiting === waiting),
  );
}

/** The sorted entity IDs of the items with a verb. */
export function idsWithVerb(items, verb) {
  return itemsWith(items, { verb })
    .map((item) => item.entity.id)
    .sort();
}

/**
 * Checks one WorkItem against the read-model contract and returns a list of
 * problems (empty when it conforms): the key form, kind and verb enums, the
 * entity reference resolving through UI-NAV's route table, a single-line
 * reason, the open-attempt shape or null, the owner shape or null, the two
 * instants and a boolean `waiting`.
 */
export function workItemProblems(item) {
  const problems = [];
  const fail = (message) => problems.push(`${item?.key ?? '(no key)'}: ${message}`);
  if (!item || typeof item !== 'object') return ['The item is not an object.'];

  if (!WORK_ITEM_KINDS.includes(item.kind)) fail(`kind ${item.kind} is not a WORK_ITEM_KINDS value`);
  if (!WORK_VERBS.includes(item.verb)) fail(`verb ${item.verb} is not a WORK_VERBS value`);

  const entity = item.entity;
  if (!entity || typeof entity !== 'object') fail('entity is missing');
  else {
    const keys = Object.keys(entity).sort();
    if (JSON.stringify(keys) !== JSON.stringify(['focus', 'id', 'type'])) fail(`entity keys are ${keys.join(', ')}`);
    if (routeFor(entity) === null) fail(`entity ${JSON.stringify(entity)} does not resolve through routeFor`);
  }

  if (typeof item.key !== 'string') fail('key is not a string');
  else {
    const prefix = `${item.kind}:${entity?.id}:`;
    if (!item.key.startsWith(prefix) || item.key.length === prefix.length) fail(`key ${item.key} is not <kind>:<entity id>:<stage or step>`);
  }

  if (typeof item.title !== 'string' || item.title.trim().length === 0) fail('title is empty');

  if (!item.context || typeof item.context !== 'object' || Array.isArray(item.context)) fail('context is not an object');
  else {
    for (const [key, value] of Object.entries(item.context)) {
      if (!CONTEXT_FIELDS.includes(key)) fail(`context carries ${key}`);
      if (value === undefined || value === null) fail(`context.${key} is present without a value`);
    }
  }

  if (item.reason !== null && (typeof item.reason !== 'string' || item.reason.trim().length === 0 || /[\r\n]/.test(item.reason))) {
    fail(`reason ${JSON.stringify(item.reason)} is not one line or null`);
  }

  if (item.sla !== null) {
    const keys = Object.keys(item.sla ?? {}).sort();
    if (JSON.stringify(keys) !== JSON.stringify([...OPEN_ATTEMPT_KEYS].sort())) fail(`sla keys are ${keys.join(', ')}`);
  }

  if (item.owner !== null) {
    const owner = item.owner ?? {};
    const keys = Object.keys(owner).sort();
    if (JSON.stringify(keys) !== JSON.stringify(['kind', 'nameSnapshot', 'role', 'userId'])) fail(`owner keys are ${keys.join(', ')}`);
    if (!['user', 'role_pool'].includes(owner.kind)) fail(`owner.kind ${owner.kind}`);
    if (owner.kind === 'user' && typeof owner.userId !== 'string') fail('a user owner has no userId');
  }

  if (typeof item.createdAtIso !== 'string' || !ISO_RE.test(item.createdAtIso)) fail('createdAtIso is not an instant');
  if (typeof item.updatedAtIso !== 'string' || !ISO_RE.test(item.updatedAtIso)) fail('updatedAtIso is not an instant');
  if (typeof item.waiting !== 'boolean') fail('waiting is not a boolean');
  else if (item.waiting !== WAITING_VERBS.includes(item.verb)) fail(`waiting ${item.waiting} does not match verb ${item.verb}`);
  return problems;
}

/** The owner a WorkItem shows for an evaluation's open attempt, or null without one. */
export function expectedOwnerOf(evaluation) {
  const open = openAttemptOf(evaluation);
  const entry = (open?.ownershipHistory ?? []).find((e) => e.releasedAtIso === null);
  if (!entry) return null;
  return { kind: entry.ownerKind, userId: entry.ownerUserId, nameSnapshot: entry.ownerNameSnapshot, role: entry.ownerRole };
}

// ---------------------------------------------------------------------------
// The seeded server

/**
 * The production assembly plus `work` on a copy of a seed run's store.
 * @param {{ run?: object, clockIso?: string }} [options] run: masterSeed() (default) or fullSeed()
 */
export async function startSeededWorkServer({ run, clockIso } = {}) {
  const server = await startSeededAppServer({ ...(run ? { run } : {}), ...(clockIso ? { clockIso } : {}), extra: [workComponent] });
  const sessions = new Map();

  async function sessionFor(roleKey) {
    if (!sessions.has(roleKey)) sessions.set(roleKey, await server.signInAs(roleKey));
    return sessions.get(roleKey);
  }

  return {
    ...server,
    sessionFor,
    /** POST /api/work-items/queries/myWork as the seeded account of a role key. */
    async myWorkAs(roleKey, body = {}) {
      return (await sessionFor(roleKey)).client.query('work-items', 'myWork', body);
    },
    /** GET /api/evaluations/:id as the seeded account of a role key. */
    async projectionAs(roleKey, id) {
      return (await sessionFor(roleKey)).client.get(`/api/evaluations/${encodeURIComponent(id)}`);
    },
    /** GET /api/recurrence-cases/:id as the seeded account of a role key. */
    async caseAs(roleKey, id) {
      return (await sessionFor(roleKey)).client.get(`/api/recurrence-cases/${encodeURIComponent(id)}`);
    },
    /** GET /api/health (public). */
    health() {
      return server.anonymous().get('/api/health');
    },
    /** IAM's directory shape of the committed users. */
    directory() {
      return directoryOf(server.records('users'));
    },
    nowIso() {
      return server.clock.nowIso();
    },
  };
}

// ---------------------------------------------------------------------------
// The focused fixture server

/** A test component with one switchable health condition, owned by WORKHEALTH. */
export function createHealthSwitch() {
  let degraded = false;
  return {
    component: Object.freeze({
      key: 'workhealth',
      register(platform) {
        platform.healthCondition('workhealth.switch', () =>
          degraded ? { degraded: true, message: 'The work test health switch reports a problem.', details: {} } : { degraded: false, message: null, details: {} },
        );
      },
    }),
    set(value) {
      degraded = Boolean(value);
    },
  };
}

/** The store document of a My Work fixture file (prepareNotifStore with every NOTIF_ACCOUNTS user). */
export function prepareWorkStore(opts = {}) {
  return prepareNotifStore({ accounts: NOTIF_ACCOUNT_LIST, ...opts });
}

/**
 * Starts the focused fixture server on a copy of a prepared document.
 * @param {{ document: object, fixture: object, clockIso?: string, signIn?: string[] }} options
 */
export async function startWorkServer({ document, fixture, clockIso = NOTIF_START_ISO, signIn: signInKeys = ['admin'] }) {
  delete process.env.NOTIFY_CHANNELS;
  const healthSwitch = createHealthSwitch();
  const components = [...productionAssembly(), workComponent, healthSwitch.component];
  const store = structuredClone(document);
  for (const name of registeredCollectionNames([...productionAssembly(), workComponent])) {
    if (!Array.isArray(store[name])) store[name] = [];
  }

  const server = await startTestServer({
    components,
    clock: createManualClock(clockIso),
    store,
    siblingFiles: { 'credentials.json': credentialsDocument(NOTIF_ACCOUNT_LIST) },
  });

  const sessions = new Map();

  function account(key) {
    const found = NOTIF_ACCOUNTS[key];
    if (!found) throw new Error(`No work test account with key ${key}.`);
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
    accounts: NOTIF_ACCOUNTS,
    healthSwitch,
    signInAs,
    as,
    account,
    userId(key) {
      return account(key).id;
    },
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
    nowIso() {
      return server.clock.nowIso();
    },
    storeRev() {
      return server.repo.storeRev();
    },
    storeEpoch() {
      return server.repo.storeEpoch();
    },
    records: list,
    evaluation,
    /** IAM's directory shape of the committed users. */
    directory() {
      return directoryOf(list('users'));
    },
    /** The open SLA attempt of a committed evaluation, or null. */
    openAttempt(id) {
      return openAttemptOf(evaluation(id));
    },
    /** POST /api/evaluations/:id/actions/<name> as an account, `baseVersion` defaulting to the stored version. */
    async act(key, id, name, inputs = {}, opts) {
      const body = { baseVersion: evaluation(id)?.version ?? 1, ...inputs };
      return (await as(key)).action('evaluations', id, name, body, opts);
    },
    configRevision,
    /**
     * Creates a HAVEN draft as an account (High content `n`, 0 to 8); without
     * `encounter` the encounter date-time is left out, so no SLA attempt opens.
     * Resolves to the committed record.
     */
    async createDraftEvaluation(key, n, { encounter = true } = {}) {
      const content = highHavenContent(fixture, n);
      if (!encounter) delete content.encounterLocal;
      const res = await (await as(key)).create('evaluations', { programCode: 'HAVEN', content });
      return evaluation(dataOf(res, 201, 'Creating a draft evaluation').id);
    },
    /**
     * Creates and submits an evaluation as an account: High HAVEN content, or
     * Critical OTHER content for `programCode: 'OTHER'`. Resolves to `{ res, record }`.
     */
    async submitEvaluation(key, n, { programCode = 'HAVEN' } = {}) {
      const content = programCode === 'OTHER' ? criticalOtherContent(fixture, n) : highHavenContent(fixture, n);
      const body = { programCode, content, submit: true, configRevision: await configRevision(key, programCode) };
      const res = await (await as(key)).create('evaluations', body);
      return { res, record: res.status === 201 ? evaluation(res.body.data.id) : undefined };
    },
    /** Changes a stored user in a system transaction (a store edit: no action, no recheck). */
    async updateUser(key, changes) {
      const id = account(key).id;
      await server.repo.transact(
        async (tx) => {
          const current = await tx.get('users', id);
          if (!current) throw new Error(`No users record ${id} in the store.`);
          await tx.update('users', id, { ...structuredClone(current), ...structuredClone(changes) });
        },
        { source: 'system', actor: { system: true, jobName: null }, requestId: null },
      );
      return structuredClone(server.repo.get('users', id));
    },
    /** Runs a job now (`runner.run`) and resolves to its run record. */
    runJob(name, trigger = { kind: 'manual' }) {
      return server.runner.run(name, trigger);
    },
    /** Switches the workhealth condition, so DATA reports `degraded` (true) or not (false). */
    setDegraded(value) {
      healthSwitch.set(value);
    },
    /** POST /api/work-items/queries/myWork as an account. */
    async myWork(key, body = {}, opts) {
      return (await as(key)).query('work-items', 'myWork', body, opts);
    },
    /** The My Work items of an account; throws unless the query answers 200. */
    async itemsFor(key) {
      return dataOf(await handle.myWork(key), 200, `My Work of ${key}`).items;
    },
    /** GET /api/evaluations/:id as an account. */
    async projection(key, id) {
      return (await as(key)).get(`/api/evaluations/${encodeURIComponent(id)}`);
    },
    /** The action keys of an account's allowedActions on an evaluation ([] when it cannot read it). */
    async allowedActionKeys(key, id) {
      const res = await handle.projection(key, id);
      return res.status === 200 ? res.body.data.allowedActions.map((entry) => entry.action) : [];
    },
    /** GET /api/recurrence-cases/:id as an account. */
    async caseRead(key, id) {
      return (await as(key)).get(`/api/recurrence-cases/${encodeURIComponent(id)}`);
    },
    /** GET /api/health (public). */
    health() {
      return handle.anonymous().get('/api/health');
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
