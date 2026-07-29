// In-process Groundline server for the evaluation action pipeline, effects,
// visibility, live visibility, active time and inactive-program API tests
// and the programOpenWork server test (sub-slice 2e, area A9:
// tests/api/evaluations/pipeline.test.js, effects.test.js,
// visibility.test.js, live-visibility.test.js, active-time.test.js,
// program-inactive.test.js and tests/server/eval/program-open-work.test.js).
//
// The store document comes from eval-test-server.js (prepareEvalStore: the
// EVAL_MASTER rubrics, programs HAVEN and OTHER, flags and Care Navigators,
// created through the real MDATA API) with the users of PIPELINE_ACCOUNTS:
// every EVAL_ACCOUNTS account plus ops2, a second Operational Personnel user
// of HAVEN.
//
// startPipelineServer starts a server on a copy of that document with the
// `data` component, the real IAM, MDATA, SLA and EVAL components, a stub
// RECUR sibling that records each `recur.onEvaluationChanged(tx, before,
// after, cause)` call and can be told to throw (`failNext`), the stub NOTIF
// sibling (fixture-component.js createStubNotify, which records each
// `notify(tx, requests)` call with the transaction's request ID and can be
// told to throw), a manual clock (EVAL_START_ISO unless one is given),
// scheduling off and the given platform timings (a test that holds the
// writer passes a longer writer wait limit).
//
// Sessions: every active account with a password signs in through POST
// /api/auth/login when the server starts (a sign-in commits an audit event,
// so none happens between a test's snapshot and its request). `as(key)`
// reuses that session until the manual clock has moved 4 hours past the
// sign-in (IAM's absolute session lifetime is 8 hours) and then signs in
// again; `jumpTo(iso)` moves the clock and signs every session holder in
// again at once, so a test may move past an SLA deadline and keep acting.
//
// driveTo takes a new evaluation through the real actions to a status:
// `draft` (created with an encounter date-time, so its `qas_submission`
// attempt is open), `draft_no_encounter`, `submitted`, `returned`,
// `assigned_ops`, `coaching_delivered`, `closed_not_escalated` or
// `closed_coaching_accepted`. Each step moves the clock one minute. Every
// driven evaluation gets its own fictional MRN, so no submission meets the
// duplicate-evaluation warning of another.
//
// Shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Transition table, Endpoints, Coaching Loop) and
// docs/intent/sla/sla-design.md (Active Attempt Reassignment body, Breach
// Documentation). Assumptions where no design fixes the detail are those of
// eval-coaching-server.js: the coaching inputs are top-level body keys named
// as the coachingResponse fields, and `coachingDeliveredDate` is
// `YYYY-MM-DD`.
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';

import { EVAL_ACCOUNTS, EVAL_START_ISO, evalComponent, prepareEvalStore } from './eval-test-server.js';
import { fullContent, SOURCE_REFERENCE } from './eval-scenarios.js';
import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_PASSWORD, iamTestEnv } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { openEventStream } from './sse-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';
import { TEST_TIMINGS } from './timings.js';

export { EVAL_START_ISO };

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;

/** The transaction options of a store edit made through repo.transact. */
export const PIPELINE_SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }), requestId: null });

const EXTRA_USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');
const SESSION_REFRESH_MS = 4 * HOUR_MS;

/** Every EVAL_ACCOUNTS account plus ops2, a second Operational Personnel user of HAVEN. */
export const PIPELINE_ACCOUNTS = Object.freeze({
  ...EVAL_ACCOUNTS,
  ops2: Object.freeze({
    key: 'ops2',
    id: `USR-${testUlid(73, EXTRA_USERS_MS)}`,
    name: 'Test Second Ops Personnel',
    email: 'ops2@test.local',
    role: 'ops_personnel',
    programCodes: Object.freeze(['HAVEN']),
    status: 'active',
    hasPassword: true,
  }),
});

/** PIPELINE_ACCOUNTS as a list. */
export const PIPELINE_ACCOUNT_LIST = Object.freeze(Object.values(PIPELINE_ACCOUNTS));

/** Reason and comment texts, each at least 10 characters after trimming. */
export const TEXTS = Object.freeze({
  returnReason: 'Recheck the needs assessment rating against the recording.',
  coachingReturnReason: 'Add the corrective action agreed with the navigator.',
  closeComment: 'Reviewed the call; no escalation needed.',
  acceptComment: 'Coaching covers the instructions in full.',
  reopenReason: 'Reopened to review the closing decision again.',
  correctionReason: 'The encounter record named the wrong details.',
  deleteReason: 'Created by mistake while testing the form.',
  reassignReason: 'Rebalancing the audit queue this week.',
  breachExplanation: 'The audit queue was overloaded after the outage.',
  instructions: 'Walk through the verification step with the navigator.',
});

/** The default return reason code entry (MDATA's default list holds `rating_too_low`). */
export const RETURN_CODES = Object.freeze([Object.freeze({ code: 'rating_too_low', target: null })]);

/** Coaching inputs valid for submitCoaching on Tuesday 2026-10-06 or later. */
export const COACHING_FIELDS = Object.freeze({
  notes: 'Reviewed the call opening with the navigator and practised the greeting.',
  correctiveAction: 'Use the two-identifier verification script on every call.',
  expectedImprovement: 'Verification completed on every audited call within two weeks.',
  coachingDeliveredDate: '2026-10-06',
  supportingNotes: 'Shared the greeting checklist after the session.',
  careNavigatorResponse: Object.freeze({ kind: 'acknowledged', comment: 'Navigator agreed to use the checklist.' }),
});

let mrnCounter = 0;

/** A new fictional MRN, unique within this test process. */
export function uniqueMrn() {
  mrnCounter += 1;
  return `TEST-MRN-${String(700100 + mrnCounter)}`;
}

/**
 * A stub RECUR sibling providing `recur.onEvaluationChanged`. It records each
 * call `{ evaluationId, before, after, cause, requestId }` (deep copies) and
 * changes nothing; `failNext(n)` makes the next n calls throw, and
 * `auditNext(n)` makes the next n calls append one `recurrence_case.opened`
 * side-effect audit event in the caller's transaction, as RECUR does when a
 * counted evaluation opens a case.
 */
export function createFailableRecur() {
  const calls = [];
  let failing = 0;
  let auditing = 0;
  return {
    calls,
    failNext(count = 1) {
      failing += count;
    },
    auditNext(count = 1) {
      auditing += count;
    },
    reset() {
      calls.length = 0;
      failing = 0;
      auditing = 0;
    },
    component: {
      key: 'recur',
      register(platform) {
        platform.provide('recur.onEvaluationChanged', async (tx, before, after, cause) => {
          if (failing > 0) {
            failing -= 1;
            throw new Error('The stub recur failed on purpose.');
          }
          if (auditing > 0) {
            auditing -= 1;
            await tx.appendAudit(
              { action: 'recurrence_case.opened', entityType: 'recurrence_case', entityId: null, programCode: after?.programCode ?? null, details: {} },
              { systemEffect: true },
            );
          }
          calls.push({
            evaluationId: after?.id ?? before?.id ?? null,
            before: before ? structuredClone(before) : null,
            after: after ? structuredClone(after) : null,
            cause: cause ? structuredClone(cause) : null,
            requestId: tx?.requestId ?? null,
          });
        });
      },
    },
  };
}

/**
 * Prepares the store document (once per test file).
 * @param {{ setup?: Function, edit?: Function }} [opts] passed to prepareEvalStore
 * @returns {Promise<{ document: object, fixture: object }>}
 */
export function preparePipelineStore(opts = {}) {
  return prepareEvalStore({ accounts: [...PIPELINE_ACCOUNT_LIST], ...opts });
}

function headerOf(res, name) {
  return res?.headers?.[name.toLowerCase()] ?? null;
}

/**
 * Starts the pipeline server on a copy of a prepared store document.
 * Every active account with a password signs in at start unless `signIn`
 * names the keys, so a test's first request as an account commits no
 * sign-in audit event between a test's "before" snapshot and its request.
 * @param {{ document: object, accounts?: object[], clockIso?: string, timings?: object, signIn?: string[] }} opts
 */
export async function startPipelineServer({ document, accounts = PIPELINE_ACCOUNT_LIST, clockIso = EVAL_START_ISO, timings = TEST_TIMINGS, signIn: signInKeys }) {
  const initialKeys = signInKeys ?? accounts.filter((a) => a.status === 'active' && a.hasPassword).map((a) => a.key);
  const clock = createManualClock(clockIso);
  const notify = createStubNotify();
  const recur = createFailableRecur();
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    evalComponent,
    recur.component,
    notify.component,
  ];
  const server = await startTestServer({
    components,
    notify,
    clock,
    timings,
    store: structuredClone(document),
    siblingFiles: { 'credentials.json': credentialsDocument([...accounts]) },
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));
  const sessions = new Map();
  const streams = [];

  async function session(key) {
    const nowMs = server.clock.nowMs();
    const existing = sessions.get(key);
    if (existing && nowMs >= existing.signedInMs && nowMs - existing.signedInMs < SESSION_REFRESH_MS) return existing;
    const account = byKey[key];
    if (!account) throw new Error(`No pipeline test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const entry = { ...result, account, signedInMs: nowMs };
    sessions.set(key, entry);
    return entry;
  }

  function evaluation(id) {
    return server.repo.get('evaluations', id) ?? undefined;
  }

  const handle = {
    ...server,
    accounts: byKey,
    accountList: accounts,
    recur,
    notify,
    session,
    /** The session client of an account (signs it in on first use and after a long clock move). */
    async as(key) {
      return (await session(key)).client;
    },
    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /** Sets the manual clock. */
    setClock(iso) {
      server.clock.set(iso);
    },
    /** Moves the manual clock forward. */
    advance(ms = MINUTE_MS) {
      server.clock.advance(ms);
    },
    /**
     * Sets the manual clock and signs every account that holds a session in
     * again, so later requests need no sign-in (each sign-in commits an
     * audit event).
     */
    async jumpTo(iso) {
      server.clock.set(iso);
      for (const key of [...sessions.keys()]) {
        sessions.delete(key);
        await session(key);
      }
    },
    /** The committed evaluation record, or undefined. */
    evaluation,
    /** The open SLA attempt of an evaluation (closedAtIso null), or null. */
    openAttemptOf(id) {
      return (evaluation(id)?.slaAttempts ?? []).find((a) => a.closedAtIso === null) ?? null;
    },
    /** The committed store revision. */
    storeRev() {
      return server.repo.storeRev();
    },
    /** Every audit event of the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    /** The stored audit events with the given IDs, in the order given. */
    auditEventsById(ids) {
      const all = server.repo.list('auditEvents', {});
      return ids.map((id) => all.find((event) => event.id === id));
    },
    /** The audit events naming one entity, in stored order. */
    auditEventsFor(entityId) {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityId === entityId);
    },
    /** Every notification request the stub NOTIF received. */
    notifyRequests() {
      return notify.requests();
    },
    /** The notification requests of the transaction that answered `res` (matched by X-Request-Id). */
    notifyRequestsOf(res) {
      const requestId = headerOf(res, 'x-request-id');
      return notify.calls.filter((call) => call.requestId === requestId).flatMap((call) => call.requests);
    },
    /** The RECUR calls of the transaction that answered `res` (matched by X-Request-Id). */
    recurCallsOf(res) {
      const requestId = headerOf(res, 'x-request-id');
      return recur.calls.filter((call) => call.requestId === requestId);
    },
    /** The `slaOwnerEpisodes` records of one evaluation, in stored order. */
    episodesFor(evaluationId) {
      return server.repo.list('slaOwnerEpisodes', {}).filter((record) => record.evaluationId === evaluationId);
    },
    /** The program's active breach categories in `order`. */
    breachCategories(programCode = 'HAVEN') {
      return server.repo
        .list('breachCategories', {})
        .filter((c) => c.programCode === programCode && c.active)
        .sort((a, b) => a.order - b.order);
    },
    /** Valid breach documentation (the "Workload" category). */
    breach(programCode = 'HAVEN') {
      const workload = handle.breachCategories(programCode).find((c) => c.label === 'Workload');
      if (!workload) throw new Error(`No active Workload breach category for ${programCode}.`);
      return { breachCategoryId: workload.id, explanation: TEXTS.breachExplanation };
    },
    /** The current draft configuration revision of a program (POST /api/programs/queries/draftConfig). */
    async configRevision(programCode = 'HAVEN', key = 'qas') {
      const res = await (await handle.as(key)).query('programs', 'draftConfig', { programCode });
      if (res.status !== 200) throw new Error(`The draft configuration of ${programCode} answered ${res.status}: ${res.text}`);
      return res.body.data.configRevision;
    },
    /** POST /api/evaluations as an account. */
    async create(key, body, opts) {
      return (await handle.as(key)).create('evaluations', body, opts);
    },
    /**
     * POST /api/evaluations/:id/actions/<name> as an account, with
     * `baseVersion` taken from the stored record unless the inputs carry one.
     */
    async act(key, id, name, inputs = {}, opts) {
      const stored = evaluation(id);
      const body = { baseVersion: stored?.version ?? 1, ...inputs };
      return (await handle.as(key)).action('evaluations', id, name, body, opts);
    },
    /** POST /api/evaluations/actions/<name> (a bulk action) as an account. */
    async bulk(key, name, body, opts) {
      return (await handle.as(key)).bulk('evaluations', name, body, opts);
    },
    /**
     * A stale probe: deleteDraft with a baseVersion 100 past the stored one.
     * The answer is 404 when the account cannot see the evaluation and
     * otherwise 409 STALE_VERSION with `details.latest` projected for it.
     */
    async probe(key, id) {
      const stored = evaluation(id);
      return (await handle.as(key)).action('evaluations', id, 'deleteDraft', { baseVersion: (stored?.version ?? 1) + 100 });
    },
    /** Commits `mutate(copy)` to a stored record in a system transaction (a store edit). */
    async editRecord(collection, id, mutate) {
      await server.repo.transact(async (tx) => {
        const current = await tx.get(collection, id);
        if (!current) throw new Error(`No ${collection} record ${id} in the store.`);
        await tx.update(collection, id, mutate(structuredClone(current)));
        if (collection === 'users') {
          await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: id, programCode: null, details: {} });
        }
      }, PIPELINE_SYSTEM_TX);
    },
    /** Makes an account inactive with a store edit. */
    async deactivateUser(key) {
      const account = byKey[key];
      await handle.editRecord('users', account.id, (user) => ({
        ...user,
        status: 'inactive',
        deactivation: { atIso: server.clock.nowIso(), byUserId: byKey.admin.id, reason: 'Moved to another team.' },
      }));
      sessions.delete(key);
    },
    /** Opens GET /api/events as an account (closed with the server). */
    async openStream(key) {
      const s = await session(key);
      const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(s.account.id)}`;
      const stream = await openEventStream(url, { headers: { Cookie: s.cookie } });
      streams.push(stream);
      return stream;
    },
    async close() {
      for (const stream of streams.splice(0)) stream.close();
      await server.close();
    },
  };

  try {
    for (const key of initialKeys) await session(key);
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
  return handle;
}

/**
 * Reads a running server's committed store file, closes it, applies
 * `edit(document, { atIso })` and starts a new pipeline server on the result.
 * The new clock defaults to one hour after the old one and must be later, so
 * the restarted seeded ULIDs never repeat a stored ID; `atIso` lies halfway
 * between the two clocks.
 * @returns {Promise<{ server: object, document: object }>}
 */
export async function reloadPipelineServer(server, { edit, clockIso, timings } = {}) {
  const nextIso = clockIso ?? new Date(server.clock.nowMs() + HOUR_MS).toISOString();
  if (Date.parse(nextIso) <= server.clock.nowMs()) {
    throw new Error(`reloadPipelineServer: the new clock ${nextIso} must be later than ${server.clock.nowIso()}.`);
  }
  const document = await readStoreFile(server.dataPath);
  const atIso = new Date(Math.floor((server.clock.nowMs() + Date.parse(nextIso)) / 2)).toISOString();
  const accounts = server.accountList;
  await server.close();
  if (edit) await edit(document, { atIso });
  const next = await startPipelineServer({ document, accounts, clockIso: nextIso, ...(timings ? { timings } : {}) });
  return { server: next, document };
}

/** Throws unless the response has the given status; resolves to `data`. */
export function expectOk(res, what, status = 200) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** A HAVEN content passing the submission rules (score 96.0, meets_standard) with a new MRN. */
export function havenContent(fixture, overrides = {}) {
  return fullContent(fixture, { mrn: uniqueMrn(), ...overrides });
}

/** An OTHER program content passing the submission rules (L4 rated 5) with a new MRN. */
export function otherContent(fixture, overrides = {}) {
  return {
    careNavigatorId: fixture.careNavigators.emery.id,
    mrn: uniqueMrn(),
    encounterTypeId: fixture.encounterTypes.otherIntake.id,
    encounterLocal: '2026-10-02T09:30',
    sourceReference: SOURCE_REFERENCE,
    overallComment: 'Complete intake call with a correct referral.',
    results: { L4: { rating: 5, comment: 'Explained the benefits clearly and checked understanding.', evidenceTimestamp: '02:10' } },
    flags: {},
    ...overrides,
  };
}

const TARGETS = new Set([
  'draft',
  'draft_no_encounter',
  'submitted',
  'returned',
  'assigned_ops',
  'coaching_delivered',
  'closed_not_escalated',
  'closed_coaching_accepted',
]);

/**
 * Takes a new evaluation to `target` through the real actions, one minute
 * apart, and resolves to `{ id, record, responses }`.
 * @param {object} h a startPipelineServer handle
 * @param {object} fixture preparePipelineStore's fixture
 * @param {string} target
 * @param {{
 *   authorKey?: string, reviewerKey?: string, opsKey?: string,
 *   programCode?: string, content?: object, nextQasKey?: string,
 *   activeSeconds?: number,
 * }} [opts]
 *   nextQasKey: the `nextStageOwnerUserId` of the return (target `returned`)
 */
export async function driveTo(h, fixture, target, opts = {}) {
  if (!TARGETS.has(target)) throw new Error(`driveTo cannot reach ${target}.`);
  const { authorKey = 'qas', reviewerKey = 'qaLead', opsKey = 'opsPersonnel', programCode = 'HAVEN', nextQasKey } = opts;
  const baseContent = opts.content ?? (programCode === 'HAVEN' ? havenContent(fixture) : otherContent(fixture));
  const responses = {};
  h.advance(MINUTE_MS);

  if (target === 'draft' || target === 'draft_no_encounter') {
    const content = { ...baseContent };
    if (target === 'draft_no_encounter') delete content.encounterLocal;
    responses.create = await h.create(authorKey, { programCode, content });
    const created = expectOk(responses.create, `Creating a ${target} evaluation`, 201);
    return { id: created.id, record: h.evaluation(created.id), responses };
  }

  const configRevision = await h.configRevision(programCode, authorKey);
  responses.create = await h.create(authorKey, { programCode, content: baseContent, submit: true, configRevision });
  const id = expectOk(responses.create, `Creating a submitted ${programCode} evaluation`, 201).id;
  if (target === 'submitted') return { id, record: h.evaluation(id), responses };

  h.advance(MINUTE_MS);
  if (target === 'returned') {
    const inputs = { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) };
    if (nextQasKey) inputs.nextStageOwnerUserId = h.accounts[nextQasKey].id;
    responses.returnForRework = await h.act(reviewerKey, id, 'returnForRework', inputs);
    expectOk(responses.returnForRework, `Returning ${id} for rework`);
    return { id, record: h.evaluation(id), responses };
  }
  if (target === 'closed_not_escalated') {
    responses.closeNotEscalated = await h.act(reviewerKey, id, 'closeNotEscalated', { comment: TEXTS.closeComment });
    expectOk(responses.closeNotEscalated, `Closing ${id} as not escalated`);
    return { id, record: h.evaluation(id), responses };
  }

  responses.assignToOperations = await h.act(reviewerKey, id, 'assignToOperations', {
    assignedOpsUserId: h.accounts[opsKey].id,
    instructions: TEXTS.instructions,
  });
  expectOk(responses.assignToOperations, `Assigning ${id} to Operations`);
  if (target === 'assigned_ops') return { id, record: h.evaluation(id), responses };

  h.advance(MINUTE_MS);
  responses.submitCoaching = await h.act(opsKey, id, 'submitCoaching', structuredClone(COACHING_FIELDS));
  expectOk(responses.submitCoaching, `Submitting coaching on ${id}`);
  if (target === 'coaching_delivered') return { id, record: h.evaluation(id), responses };

  h.advance(MINUTE_MS);
  responses.acceptCoaching = await h.act(reviewerKey, id, 'acceptCoaching', { comment: TEXTS.acceptComment });
  expectOk(responses.acceptCoaching, `Accepting coaching on ${id}`);
  return { id, record: h.evaluation(id), responses };
}

/** The current ownership entry of an attempt (releasedAtIso null), or null. */
export function currentOwnerOf(attempt) {
  return (attempt?.ownershipHistory ?? []).find((entry) => entry.releasedAtIso === null) ?? null;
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
