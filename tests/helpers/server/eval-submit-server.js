// In-process server for the evaluation submission, resubmission, duplicate
// and snippet-use API tests (sub-slice 2e, area A5:
// tests/api/evaluations/submit.test.js, resubmit.test.js, duplicates.test.js
// and snippet-use.test.js).
//
// prepareSubmitStore builds one store document through the real APIs on a
// first server (startMasterDataServer with the real EVAL component and a
// RECUR recorder, signed in as the Administrator, clock at PREP_ISO, the
// Sunday before the tests):
//   - rubrics L1 "Greeting and verification", L2 "Needs assessment" and
//     L3 "Closing summary", assigned to HAVEN with weights 40, 30 and 30, and
//     L4 "Other overall quality" for OTHER (weight 100); default
//     classification bands (85, 75, 65, 0) and MDATA's default return reason
//     list on both programs; HAVEN's encounter types "Outbound follow-up" and
//     "Inbound call", OTHER's "Inbound call"; both programs activated;
//   - flags CF-03 (critical_failure, critical, "Unsafe advice given") and
//     RF-04 (red_flag, high, "Missed follow-up booking"), offered on HAVEN;
//   - Care Navigators "Test Navigator One" and "Test Navigator Two" (HAVEN).
// Its committed store file is read, the `users` collection is set to
// SUBMIT_ACCOUNTS, and, when asked, two snippet records are added to the
// `snippets` collection (MDATA's Snippet record; the slice-2 API has no
// snippet create, so they are store records like the seed's).
//
// startSubmitServer starts a server on a copy of that document (data, real
// IAM, MDATA, SLA and EVAL, the RECUR recorder, stub NOTIF) with the manual
// clock at T0, Monday 2026-10-05 10:00 in New York (EDT, UTC-4). PREP_ISO is
// a day earlier, so no ULID the test server allocates repeats one the first
// server allocated with the same seeded randomness.
//
// Times every test file relies on (SLA design defaults: the HAVEN calendar is
// 09:00 to 18:00 New York, Monday to Friday, no holiday in the week of
// 2026-09-28 or 2026-10-05; allowances qas_submission 9, qas_rework 9,
// qa_lead_review critical 2, high 9, medium 18, meets_standard 18):
//   - a qas_submission opened at T0 is due Tuesday 10:00 (2026-10-06T14:00Z);
//   - a qa_lead_review opened at T0 is due Monday 12:00 (critical), Tuesday
//     10:00 (high) or Wednesday 10:00 (meets_standard, medium);
//   - business hours from Friday 2026-10-02 09:30 to T0 are 9.5.
//
// makeOverdue moves the clock past the deadline of an evaluation's open
// attempt and signs every account in again, because a session does not
// survive a jump of a business day (IAM: absolute lifetime 8 hours).
//
// driveTo takes a new evaluation to `draft`, `submitted` or `returned`
// through the real actions: create (with `submit: true` for the last two)
// as the QAS, then, for `returned`, one hour later, `returnForRework` as the
// QA Lead with a reason and one return reason code.
//
// Assumptions where no design fixes the detail:
//   - the EVAL component is `server/components/eval.js` exporting
//     `register(platform)` (data-platform design, Component registration);
//   - EVAL uses only `recur.onEvaluationChanged` from RECUR in sub-slice 2e;
//   - the draft configuration query answers `data.configRevision`
//     (master-data design, Configuration revision).
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { register as registerEval } from '../../../server/components/eval.js';

import { IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, storedUserRecord } from './iam-test-server.js';
import {
  activateProgram,
  createCareNavigator,
  createFlag,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  startFromDocument,
} from './mdata-store-setup.js';
import { testUlid } from './seeded-random.js';
import { signIn } from './session-client.js';
import { TEST_ORIGIN } from './test-server.js';

/** The first (preparing) server's clock: Sunday 2026-10-04, 10:00 in New York. */
export const PREP_ISO = '2026-10-04T14:00:00.000Z';

/** Every test server's clock at start: Monday 2026-10-05, 10:00 in New York. */
export const T0 = '2026-10-05T14:00:00.000Z';

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;

/** T0 plus the given number of milliseconds, as an ISO instant. */
export function atT0Plus(ms) {
  return new Date(Date.parse(T0) + ms).toISOString();
}

/** A system transaction for store edits the slice-2 API has no action for. */
export const SUBMIT_SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/** The real EVAL component as an assembly entry. */
export const evalComponent = Object.freeze({ key: 'eval', register: registerEval });

export const HAVEN_NAME = 'Haven Navigation Pilot';

/** HAVEN's rubrics in program order. */
export const HAVEN_RUBRICS = Object.freeze([
  Object.freeze({ code: 'L1', name: 'Greeting and verification', weight: 40 }),
  Object.freeze({ code: 'L2', name: 'Needs assessment', weight: 30 }),
  Object.freeze({ code: 'L3', name: 'Closing summary', weight: 30 }),
]);

export const CF03 = Object.freeze({
  code: 'CF-03',
  kind: 'critical_failure',
  name: 'Unsafe advice given',
  description: 'The navigator gave advice outside the approved scripts.',
  severity: 'critical',
});

export const RF04 = Object.freeze({
  code: 'RF-04',
  kind: 'red_flag',
  name: 'Missed follow-up booking',
  description: 'A needed follow-up was identified but not booked.',
  severity: 'high',
});

export const CN_ONE_NAME = 'Test Navigator One';
export const CN_TWO_NAME = 'Test Navigator Two';

/** The default MRN of the content builder (normalized MRN55121234, masked "•••• 1234"). */
export const DEFAULT_MRN = 'MRN-5512-1234';
export const DEFAULT_MRN_MASKED = '•••• 1234';

/** Reasons and comments of at least 10 characters. */
export const RETURN_REASON = 'Recheck the needs assessment rating against the recording.';
export const OVERALL_COMMENT = 'The call needs follow-up on the issues noted above.';
export const BREACH_EXPLANATION = 'The audit queue was overloaded after the outage.';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');
const SNIPPETS_MS = Date.parse('2026-09-01T00:00:00.000Z');

function extraAccount({ key, n, name, role, programCodes }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, USERS_MS)}`,
    name,
    email: `${key.replace(/([A-Z0-9])/g, (m) => `.${m.toLowerCase()}`)}@test.local`,
    role,
    programCodes: Object.freeze([...programCodes]),
    status: 'active',
    hasPassword: true,
  });
}

/** Every stored account, keyed by `key`. `outsider` is a QAS in OTHER only. */
export const SUBMIT_ACCOUNTS = Object.freeze({
  admin: IAM_TEST_ACCOUNTS.admin,
  qas: IAM_TEST_ACCOUNTS.qas,
  qaLead: IAM_TEST_ACCOUNTS.qaLead,
  outsider: IAM_TEST_ACCOUNTS.outsider,
  qas2: extraAccount({ key: 'qas2', n: 91, name: 'Test Second Submitting QAS', role: 'qas', programCodes: ['HAVEN'] }),
});

/** The snippet IDs of the stored snippets (store records, test data). */
export const SNIPPET_IDS = Object.freeze({
  rubric: `SNP-${testUlid(1, SNIPPETS_MS)}`,
  flag: `SNP-${testUlid(2, SNIPPETS_MS)}`,
});

/** The rubric-comment snippet: rendered with RUBRIC_SNIPPET_CONTEXT it is RUBRIC_SNIPPET_TEXT. */
export const RUBRIC_SNIPPET_BODY = 'Navigator skipped the {rubric} step; see {timestamp}.';
export const RUBRIC_SNIPPET_CONTEXT = Object.freeze({ rubricName: 'Closing summary', evidenceTimestamp: '04:35' });
export const RUBRIC_SNIPPET_TEXT = 'Navigator skipped the Closing summary step; see 04:35.';

/** The flag-comment snippet: rendered with FLAG_SNIPPET_CONTEXT it is FLAG_SNIPPET_TEXT. */
export const FLAG_SNIPPET_BODY = 'The {flag} issue was heard at {timestamp}.';
export const FLAG_SNIPPET_CONTEXT = Object.freeze({ flagName: 'Missed follow-up booking', evidenceTimestamp: '06:20' });
export const FLAG_SNIPPET_TEXT = 'The Missed follow-up booking issue was heard at 06:20.';

function snippetRecord({ id, fieldKind, title, body, rubricCode = null, flagCode = null }) {
  return {
    id,
    version: 1,
    createdAtIso: PREP_ISO,
    createdByUserId: SUBMIT_ACCOUNTS.admin.id,
    updatedAtIso: PREP_ISO,
    updatedByUserId: SUBMIT_ACCOUNTS.admin.id,
    deleted: null,
    programCode: 'HAVEN',
    fieldKind,
    title,
    body,
    rubricCode,
    ratingBand: null,
    flagCode,
    status: 'active',
  };
}

/** The two stored snippet records. */
export function snippetRecords() {
  return [
    snippetRecord({ id: SNIPPET_IDS.rubric, fieldKind: 'rubric_comment', title: 'Summary skipped', body: RUBRIC_SNIPPET_BODY, rubricCode: 'L3' }),
    snippetRecord({ id: SNIPPET_IDS.flag, fieldKind: 'flag_comment', title: 'Follow-up flag heard', body: FLAG_SNIPPET_BODY, flagCode: 'RF-04' }),
  ];
}

/** The RECUR recorder: provides `recur.onEvaluationChanged` and records each call. */
export function createRecurRecorder() {
  const calls = [];
  return {
    key: 'recur',
    calls,
    register(platform) {
      platform.provide('recur.onEvaluationChanged', (tx, before, after, cause) => {
        calls.push({ evaluationId: after?.id ?? before?.id ?? null, cause: cause ? structuredClone(cause) : cause });
      });
    },
  };
}

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

const prepared = new Map();

/**
 * Prepares (once per test file and option set) the store document described
 * above.
 * @param {{ snippets?: boolean }} [opts]
 * @returns {Promise<{ document: object, ids: { cn1: string, cn2: string, ent1: string, ent2: string, cf03: string, rf04: string } }>}
 *   callers never change the document (startSubmitServer copies it)
 */
export async function prepareSubmitStore({ snippets = false } = {}) {
  const cacheKey = snippets ? 'snippets' : 'plain';
  if (prepared.has(cacheKey)) return prepared.get(cacheKey);
  const { document, context } = await prepareMasterDataStore({
    serverOptions: { clock: createManualClock(PREP_ISO), extraComponents: [evalComponent, createRecurRecorder()] },
    setup: async (server) => {
      const c = server.client;
      const rubrics = [];
      for (const rubric of HAVEN_RUBRICS) {
        const created = await createRubric(c, { name: rubric.name });
        if (created.code !== rubric.code) throw new Error(`Rubric ${rubric.name} got code ${created.code}, expected ${rubric.code}.`);
        rubrics.push({ rubricCode: created.code, weight: rubric.weight });
      }
      const haven = await createProgram(c, {
        programCode: 'HAVEN',
        name: HAVEN_NAME,
        rubrics,
        encounterTypes: [{ label: 'Outbound follow-up' }, { label: 'Inbound call' }],
      });
      const otherRubric = await createRubric(c, { name: 'Other overall quality' });
      const other = await createProgram(c, {
        programCode: 'OTHER',
        name: 'Other Program',
        rubrics: [{ rubricCode: otherRubric.code, weight: 100 }],
        encounterTypes: [{ label: 'Inbound call' }],
      });
      const cf03 = await createFlag(c, { ...CF03, programCodes: ['HAVEN'] });
      const rf04 = await createFlag(c, { ...RF04, programCodes: ['HAVEN'] });
      const cn1 = await createCareNavigator(c, { name: CN_ONE_NAME, programCodes: ['HAVEN'] });
      const cn2 = await createCareNavigator(c, { name: CN_TWO_NAME, programCodes: ['HAVEN'] });
      await activateProgram(c, 'HAVEN', haven.version);
      await activateProgram(c, 'OTHER', other.version);
      return {
        ids: {
          cn1: cn1.id,
          cn2: cn2.id,
          ent1: haven.encounterTypes[0].id,
          ent2: haven.encounterTypes[1].id,
          cf03: cf03.id,
          rf04: rf04.id,
        },
      };
    },
  });
  document.users = Object.values(SUBMIT_ACCOUNTS).map(storedUserRecord);
  if (snippets) document.snippets = [...(document.snippets ?? []), ...snippetRecords()];
  const result = { document, ids: context.ids };
  prepared.set(cacheKey, result);
  return result;
}

/**
 * Create content for HAVEN. `results` defaults to L1 5, L2 5, L3 4 (score
 * 94.0, meets_standard); any field may be overridden; `flags` defaults to {}.
 * @param {{ cn1: string, ent1: string }} ids
 * @param {object} [overrides]
 */
export function havenContent(ids, overrides = {}) {
  return {
    careNavigatorId: ids.cn1,
    mrn: DEFAULT_MRN,
    encounterTypeId: ids.ent1,
    encounterLocal: '2026-10-02T09:30',
    results: { L1: { rating: 5 }, L2: { rating: 5 }, L3: { rating: 4 } },
    flags: {},
    overallComment: null,
    ...overrides,
  };
}

/**
 * Starts a submission server on a copy of the prepared document.
 * @param {{ snippets?: boolean, clockIso?: string }} [opts]
 */
export async function startSubmitServer({ snippets = false, clockIso = T0 } = {}) {
  const { document, ids } = await prepareSubmitStore({ snippets });
  const recur = createRecurRecorder();
  const server = await startFromDocument(document, {
    accounts: Object.values(SUBMIT_ACCOUNTS),
    extraComponents: [evalComponent, recur],
    clock: createManualClock(clockIso),
  });

  const sessions = new Map();

  async function client(key) {
    if (sessions.has(key)) return sessions.get(key);
    const account = SUBMIT_ACCOUNTS[key];
    if (!account) throw new Error(`No submission test account with key ${key}.`);
    const { client: signedIn } = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    sessions.set(key, signedIn);
    return signedIn;
  }

  function evaluation(id) {
    return server.repo.get('evaluations', id);
  }

  const handle = {
    ...server,
    close: server.close,
    ids,
    recur,
    accounts: SUBMIT_ACCOUNTS,
    client,
    evaluation,

    /** Moves the clock and drops every session (each account signs in again on its next request). */
    setClock(iso) {
      server.clock.set(iso);
      sessions.clear();
    },

    /** Moves the clock forward by `ms` and drops every session. */
    advance(ms) {
      handle.setClock(new Date(server.clock.nowMs() + ms).toISOString());
    },

    /** The open SLA attempt of an evaluation, or null. */
    openAttemptOf(id) {
      return (evaluation(id)?.slaAttempts ?? []).find((a) => a.closedAtIso === null) ?? null;
    },

    /** The current draft configuration revision of a program (POST /api/programs/queries/draftConfig). */
    async configRevision(programCode = 'HAVEN', key = 'qas') {
      const res = await (await client(key)).query('programs', 'draftConfig', { programCode });
      return dataOf(res, 200, `The draft configuration of ${programCode}`).configRevision;
    },

    /** POST /api/evaluations as an account. */
    async create(key, body, opts) {
      return (await client(key)).create('evaluations', body, opts);
    },

    /**
     * POST /api/evaluations/:id/actions/<name> as an account, with
     * `baseVersion` taken from the stored record unless the inputs carry one.
     */
    async act(key, id, name, inputs = {}, opts) {
      const stored = evaluation(id);
      const body = { baseVersion: stored?.version ?? 1, ...inputs };
      return (await client(key)).action('evaluations', id, name, body, opts);
    },

    /** The stored audit events of one entity, in stored order. */
    auditEventsOf(entityId) {
      return server.repo.list('auditEvents', {}).filter((e) => e.entityId === entityId);
    },

    /** The stored audit events with the given IDs, in the order given. */
    auditEventsById(auditEventIds) {
      const all = server.repo.list('auditEvents', {});
      return auditEventIds.map((id) => all.find((e) => e.id === id));
    },

    /** Every notification request the stub NOTIF received, with the request ID of its transaction. */
    notificationRequests() {
      return server.notify.calls.flatMap((call) => call.requests.map((request) => ({ request, requestId: call.requestId })));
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
      return { breachCategoryId: workload.id, explanation: BREACH_EXPLANATION };
    },

    /** Applies `mutate(copy)` to a stored record in a system transaction (a store edit). */
    async editRecord(collection, id, mutate) {
      await server.repo.transact(async (tx) => {
        const current = await tx.get(collection, id);
        if (!current) throw new Error(`No ${collection} record ${id} in the store.`);
        await tx.update(collection, id, mutate(structuredClone(current)));
      }, SUBMIT_SYSTEM_TX);
    },
  };
  return handle;
}

/**
 * Moves the clock `afterMs` past the deadline of the evaluation's open
 * attempt and drops every session, so the next request of each account signs
 * in again at the new time.
 * @returns {{ attempt: object, nowIso: string }} the attempt as it was before the move
 */
export function makeOverdue(server, evaluationId, { afterMs = MINUTE_MS } = {}) {
  const attempt = server.openAttemptOf(evaluationId);
  if (!attempt) throw new Error(`${evaluationId} has no open SLA attempt to make overdue.`);
  const nowIso = new Date(Date.parse(attempt.deadlineIso) + afterMs).toISOString();
  server.setClock(nowIso);
  return { attempt, nowIso };
}

/**
 * Takes a new evaluation to `draft`, `submitted` or `returned` through the
 * real actions and resolves to its ID and stored record.
 * @param {object} server a startSubmitServer handle
 * @param {'draft' | 'submitted' | 'returned'} target
 * @param {{ content: object, authorKey?: string, reviewerKey?: string, stepMs?: number, returnInput?: object }} opts
 */
export async function driveTo(server, target, { content, authorKey = 'qas', reviewerKey = 'qaLead', stepMs = HOUR_MS, returnInput = {} }) {
  if (!['draft', 'submitted', 'returned'].includes(target)) throw new Error(`driveTo cannot reach ${target}.`);
  const body = { programCode: 'HAVEN', content };
  if (target !== 'draft') {
    body.submit = true;
    body.configRevision = await server.configRevision('HAVEN', authorKey);
  }
  const created = dataOf(await server.create(authorKey, body), 201, `Creating a ${target} evaluation`);
  const id = created.id;
  if (target === 'returned') {
    server.advance(stepMs);
    const res = await server.act(reviewerKey, id, 'returnForRework', {
      reason: RETURN_REASON,
      returnReasonCodes: [{ code: 'rating_too_low', target: null }],
      ...returnInput,
    });
    dataOf(res, 200, `Returning ${id} for rework`);
  }
  return { id, record: server.evaluation(id) };
}

/** A changedPaths element's path, whether the element is a path or a { path, from, to } entry. */
export function pathOf(entry) {
  return typeof entry === 'string' ? entry : entry?.path;
}

/**
 * The hours value of a timeToSubmitHistory[] element, whether the element is
 * a number or an object whose hours field ends in "BusinessHours".
 */
export function historyHours(entry) {
  if (typeof entry === 'number') return entry;
  const match = Object.entries(entry ?? {}).find(([key, value]) => typeof value === 'number' && /BusinessHours$/.test(key));
  return match ? match[1] : undefined;
}
