// In-process server for the QA Lead review decision, return reason code and
// bulk action API tests (sub-slice 2e, area A6:
// tests/api/evaluations/review-decisions.test.js, return-reasons.test.js and
// bulk.test.js).
//
// prepareReviewStore builds one store document through the real APIs on a
// first server (startMasterDataServer with the real EVAL component and a stub
// RECUR sibling, signed in as the Administrator):
//   - rubrics L1 "Greeting and verification" and L2 "Needs assessment" for
//     HAVEN (weights 60 and 40) and L3 "Other overall quality" for OTHER
//     (weight 100), each program with one encounter type "Inbound call",
//     both activated; neither create carries `returnReasons`, so each program
//     holds MDATA's default return reason list (MDATA-RTN-002);
//   - flags RF-04 (red_flag, high) and CF-01 (critical_failure, critical)
//     offered on HAVEN;
//   - Care Navigators "Test Navigator Avery" (HAVEN) and "Test Navigator
//     Quinn" (OTHER).
// Its committed store file is read and the `users` collection set to
// REVIEW_ACCOUNTS (storedUserRecord), now that their programs exist.
//
// startReviewServer starts a server on a copy of that document (data, real
// IAM, MDATA, SLA and EVAL, stub RECUR, stub NOTIF) with the manual clock at
// REVIEW_START_ISO, Monday 2026-10-05 11:00 in New York (RELOAD_ISO of
// mdata-store-setup.js, one hour after the first server's clock, so no ULID
// repeats one the first server allocated). Clients sign in lazily per account
// and are dropped whenever the clock moves, because a session does not
// survive a jump of days.
//
// submitEvaluation creates an evaluation with `submit: true` as a QAS through
// POST /api/evaluations, using the program's draft configuration from
// POST /api/programs/queries/draftConfig: every rubric rated 5 (score 100, so
// the classification is meets_standard under any valid bands), a unique MRN
// and encounter minute (no duplicate matches), and for `severity: 'high'` the
// RF-04 flag, for `severity: 'critical'` the CF-01 flag (effective severity is
// the higher of classification and flag severity, SLA's
// computeEffectiveSeverity). The submit opens and completes qas_submission in
// one transaction and opens qa_lead_review with the QA Lead pool owner
// (EVAL design, Submit effects).
//
// Allowances (SLA design defaults, HAVEN calendar 09:00 to 18:00 New York,
// Monday to Friday): qa_lead_review `meets_standard` 18 business hours (a
// review opened Monday 11:00 is due Wednesday 11:00), `high` 9 (due Tuesday
// 11:00), `critical` 2. At OVERDUE_ISO (Thursday 2026-10-08 11:00 in New
// York) every review opened on Monday is overdue.
//
// Assumptions where no design fixes the detail:
//   - the EVAL component is `server/components/eval.js` exporting
//     `register(platform)` (data-platform design, Component registration);
//   - EVAL uses only `recur.onEvaluationChanged` from RECUR in sub-slice 2e,
//     so the stub RECUR provides that one function and records each call's
//     `cause` and counted state; it returns nothing (RECUR design: nothing
//     alters the evaluation action except an integrity failure);
//   - the breach category labelled "Workload" is one of SLA's default
//     categories that needs no `otherReason`.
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
  RELOAD_ISO,
  startFromDocument,
} from './mdata-store-setup.js';
import { testUlid } from './seeded-random.js';
import { signIn } from './session-client.js';
import { TEST_ORIGIN } from './test-server.js';

/** The clock of every review server at start: Monday 2026-10-05, 11:00 in New York. */
export const REVIEW_START_ISO = RELOAD_ISO;

/** Thursday 2026-10-08, 11:00 in New York: every review opened on Monday is overdue. */
export const OVERDUE_ISO = '2026-10-08T15:00:00.000Z';

/** A system transaction for store edits the slice-2 API has no action for. */
export const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/** The real EVAL component as an assembly entry. */
export const evalComponent = Object.freeze({ key: 'eval', register: registerEval });

/** MDATA's default return reason list (MDATA-RTN-002), in order. */
export const DEFAULT_RETURN_REASONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'rating_too_low', label: 'Rating too low' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
  Object.freeze({ code: 'flag_wrong_or_missing', label: 'Wrong or missing flag' }),
  Object.freeze({ code: 'na_misapplied', label: 'N/A misapplied' }),
  Object.freeze({ code: 'rubric_ambiguous', label: 'Rubric ambiguous' }),
  Object.freeze({ code: 'encounter_details_wrong', label: 'Encounter details wrong' }),
]);

/** Valid breach explanation text. */
export const BREACH_EXPLANATION = 'The review queue was overloaded this week.';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount({ key, n, name, role, programCodes, status = 'active' }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, USERS_MS)}`,
    name,
    email: `${key.replace(/([A-Z0-9])/g, (m) => `.${m.toLowerCase()}`)}@test.local`,
    role,
    programCodes: Object.freeze([...programCodes]),
    status,
    hasPassword: true,
  });
}

/** Every stored account, keyed by `key`. */
export const REVIEW_ACCOUNTS = Object.freeze({
  admin: IAM_TEST_ACCOUNTS.admin,
  qas: IAM_TEST_ACCOUNTS.qas,
  qaLead: IAM_TEST_ACCOUNTS.qaLead,
  opsPersonnel: IAM_TEST_ACCOUNTS.opsPersonnel,
  opsLead: IAM_TEST_ACCOUNTS.opsLead,
  outsider: IAM_TEST_ACCOUNTS.outsider,
  qas2: extraAccount({ key: 'qas2', n: 81, name: 'Test Second QAS', role: 'qas', programCodes: ['HAVEN'] }),
  qasLeaving: extraAccount({ key: 'qasLeaving', n: 82, name: 'Test Leaving QAS', role: 'qas', programCodes: ['HAVEN'] }),
  qaLead2: extraAccount({ key: 'qaLead2', n: 83, name: 'Test Second QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] }),
  opsInactive: extraAccount({ key: 'opsInactive', n: 84, name: 'Test Inactive Ops Personnel', role: 'ops_personnel', programCodes: ['HAVEN'], status: 'inactive' }),
  opsOtherProgram: extraAccount({ key: 'opsOtherProgram', n: 85, name: 'Test Other Program Ops Personnel', role: 'ops_personnel', programCodes: ['OTHER'] }),
  ops2: extraAccount({ key: 'ops2', n: 86, name: 'Test Second Ops Personnel', role: 'ops_personnel', programCodes: ['HAVEN'] }),
});

/** The stub RECUR sibling: `recur.onEvaluationChanged` recording each call. */
export function createStubRecur() {
  const calls = [];
  return {
    key: 'recur',
    calls,
    register(platform) {
      platform.provide('recur.onEvaluationChanged', (tx, before, after, cause) => {
        calls.push({
          evaluationId: after?.id ?? before?.id ?? null,
          cause: cause ? structuredClone(cause) : cause,
          countedBefore: Boolean(before?.validation?.counted) && !before?.deleted,
          countedAfter: Boolean(after?.validation?.counted) && !after?.deleted,
        });
      });
    },
  };
}

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

let preparedDocument = null;

/**
 * Prepares (once per test file) the store document described above.
 * @returns {Promise<object>} the document; callers never change it (startReviewServer copies it)
 */
export async function prepareReviewStore() {
  if (preparedDocument) return preparedDocument;
  const { document } = await prepareMasterDataStore({
    serverOptions: { extraComponents: [evalComponent, createStubRecur()] },
    setup: async (server) => {
      const l1 = await createRubric(server.client, { name: 'Greeting and verification' });
      const l2 = await createRubric(server.client, { name: 'Needs assessment' });
      const haven = await createProgram(server.client, {
        programCode: 'HAVEN',
        name: 'Haven',
        rubrics: [
          { rubricCode: l1.code, weight: 60 },
          { rubricCode: l2.code, weight: 40 },
        ],
        encounterTypes: [{ label: 'Inbound call' }],
      });
      await activateProgram(server.client, 'HAVEN', haven.version);

      const l3 = await createRubric(server.client, { name: 'Other overall quality' });
      const other = await createProgram(server.client, {
        programCode: 'OTHER',
        name: 'Other Program',
        rubrics: [{ rubricCode: l3.code, weight: 100 }],
        encounterTypes: [{ label: 'Inbound call' }],
      });
      await activateProgram(server.client, 'OTHER', other.version);

      await createFlag(server.client, {
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed safety screen',
        description: 'The safety screening question was not asked.',
        severity: 'high',
        programCodes: ['HAVEN'],
      });
      await createFlag(server.client, {
        code: 'CF-01',
        kind: 'critical_failure',
        name: 'Wrong caller verified',
        description: 'The call continued without verifying the caller.',
        severity: 'critical',
        programCodes: ['HAVEN'],
      });
      await createCareNavigator(server.client, { name: 'Test Navigator Avery', programCodes: ['HAVEN'] });
      await createCareNavigator(server.client, { name: 'Test Navigator Quinn', programCodes: ['OTHER'] });
      return {};
    },
  });
  document.users = Object.values(REVIEW_ACCOUNTS).map(storedUserRecord);
  preparedDocument = document;
  return document;
}

/**
 * Starts a review server on a copy of the prepared document.
 * @param {{ clockIso?: string }} [opts]
 */
export async function startReviewServer({ clockIso = REVIEW_START_ISO } = {}) {
  const document = await prepareReviewStore();
  const recur = createStubRecur();
  const server = await startFromDocument(document, {
    accounts: Object.values(REVIEW_ACCOUNTS),
    extraComponents: [evalComponent, recur],
    clock: createManualClock(clockIso),
  });

  const sessions = new Map();
  let mrnCounter = 0;

  async function clientFor(key) {
    if (sessions.has(key)) return sessions.get(key);
    const account = REVIEW_ACCOUNTS[key];
    if (!account) throw new Error(`No review account with key ${key}.`);
    const { client } = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    sessions.set(key, client);
    return client;
  }

  function record(id) {
    return server.repo.get('evaluations', id);
  }

  function openAttempt(id) {
    return (record(id)?.slaAttempts ?? []).find((a) => a.closedAtIso === null) ?? null;
  }

  function currentOwner(attempt) {
    return attempt?.ownershipHistory?.find((entry) => entry.releasedAtIso === null) ?? null;
  }

  const handle = {
    ...server,
    close: server.close,
    recur,
    accounts: REVIEW_ACCOUNTS,
    clientFor,
    record,
    openAttempt,
    currentOwner,

    /** Moves the clock and drops every session (each account signs in again on its next request). */
    setClock(iso) {
      server.clock.set(iso);
      sessions.clear();
    },

    /** POST /api/evaluations/:id/actions/<name> as an account. */
    async act(key, id, name, body, opts) {
      return (await clientFor(key)).action('evaluations', id, name, body, opts);
    },

    /** POST /api/evaluations/actions/<name> as an account. */
    async bulk(key, name, body, opts) {
      return (await clientFor(key)).bulk('evaluations', name, body, opts);
    },

    /** GET /api/evaluations/:id as an account. */
    async read(key, id) {
      return (await clientFor(key)).get(`/api/evaluations/${encodeURIComponent(id)}`);
    },

    /** The stored `version` of an evaluation. */
    versionOf(id) {
      return record(id).version;
    },

    /** Valid breach documentation for the program (the "Workload" category). */
    breach(programCode = 'HAVEN') {
      const category = server.repo
        .list('breachCategories', {})
        .find((c) => c.programCode === programCode && c.active && c.label === 'Workload');
      if (!category) throw new Error(`No active Workload breach category for ${programCode}.`);
      return { breachCategoryId: category.id, explanation: BREACH_EXPLANATION };
    },

    /**
     * Creates and submits an evaluation as a QAS; resolves to the stored record.
     * @param {{ qasKey?: string, programCode?: string, severity?: 'meets_standard' | 'high' | 'critical' }} [opts]
     */
    async submitEvaluation({ qasKey = 'qas', programCode = 'HAVEN', severity = 'meets_standard' } = {}) {
      const client = await clientFor(qasKey);
      const config = dataOf(await client.query('programs', 'draftConfig', { programCode }), 200, `Draft configuration of ${programCode}`);
      mrnCounter += 1;
      const minute = mrnCounter % 60;
      const hour = 9 + Math.floor(mrnCounter / 60);
      const results = Object.fromEntries(config.rubrics.map((r) => [r.code, { rating: 5 }]));
      const flags = {};
      if (severity === 'high') flags['RF-04'] = { evidenceTimestamp: '04:35', comment: 'The safety screening question was skipped.' };
      if (severity === 'critical') flags['CF-01'] = { evidenceTimestamp: '01:10', comment: 'The caller was not verified before details were shared.' };
      const content = {
        careNavigatorId: config.careNavigators[0].careNavigatorId,
        mrn: `TEST-${String(700000 + mrnCounter)}`,
        encounterTypeId: config.encounterTypes[0].encounterTypeId,
        encounterLocal: `2026-10-02T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
        results,
        flags,
        overallComment: 'A clear call with a complete needs assessment.',
      };
      const res = await client.create('evaluations', { programCode, submit: true, configRevision: config.configRevision, content });
      const created = dataOf(res, 201, `Submitting a ${severity} evaluation in ${programCode}`);
      return record(created.id);
    },

    /** Applies `mutate(copy)` to a stored record in a system transaction (a store edit). */
    async editRecord(collection, id, mutate, auditAction) {
      await server.repo.transact(async (tx) => {
        const current = await tx.get(collection, id);
        if (!current) throw new Error(`No ${collection} record ${id} in the store.`);
        await tx.update(collection, id, mutate(structuredClone(current)));
        await tx.appendAudit({
          action: auditAction,
          entityType: collection === 'programs' ? 'program' : collection === 'users' ? 'user' : 'evaluation',
          entityId: id,
          programCode: collection === 'programs' ? id : current.programCode ?? null,
          details: {},
        });
      }, SYSTEM_TX);
    },

    /** Deactivates a user by store edit (the deactivate action ships in slice 10). */
    async deactivateUser(key) {
      const account = REVIEW_ACCOUNTS[key];
      await handle.editRecord(
        'users',
        account.id,
        (user) => ({
          ...user,
          status: 'inactive',
          deactivation: { atIso: server.clock.nowIso(), byUserId: REVIEW_ACCOUNTS.admin.id, reason: 'Left the team during the test.' },
        }),
        'user.deactivated',
      );
    },
  };
  return handle;
}

/**
 * Runs fn with a started review server and always closes it.
 * @template T
 * @param {Parameters<typeof startReviewServer>[0]} opts
 * @param {(server: Awaited<ReturnType<typeof startReviewServer>>) => Promise<T>} fn
 */
export async function withReviewServer(opts, fn) {
  const server = await startReviewServer(opts);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}
