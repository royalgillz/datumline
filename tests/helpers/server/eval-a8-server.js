// In-process server and workflow steps for the EVAL API tests of sub-slice
// 2e, area A8: corrections, administrator reopening, soft delete and
// restore, and the derived Care Navigator live refs
// (tests/api/evaluations/corrections.test.js, reopen.test.js,
// delete-restore.test.js and care-navigator-refs.test.js).
//
// prepareA8Store builds one store document per test file:
//   1. a first server (startMasterDataServer: data, real IAM, MDATA, SLA and
//      EVAL, stub RECUR and NOTIF, the Administrator signed in) at
//      A8_PREPARE_ISO creates,
//      through the real MDATA API, the Active programs HAVEN and OTHER (one
//      rubric weighted 100, one encounter type, default bands, default return
//      reasons; SLA's initializeProgramSla gives each the default New York
//      calendar, 09:00 to 18:00 Monday to Friday, and the default SLA
//      configuration and breach categories) and three Care Navigators:
//      Avery (CN-A, HAVEN), Blake (CN-B, HAVEN) and Casey (CN-X, OTHER only,
//      so never eligible in HAVEN);
//   2. its committed store file is read and `users` is set to A8_ACCOUNTS.
//
// startA8Server starts a server on a copy of that document (or of an edited
// later document) with the data component, the real IAM, MDATA, SLA and EVAL
// components (server/components/eval.js, `register(platform)`; data-platform
// design, Component registration), a stub RECUR sibling that provides
// `recur.onEvaluationChanged(tx, before, after, cause)` and records every
// call (RECUR arrives in sub-slice 2f), the stub NOTIF sibling (its
// `requests()` are the notification requests DATA passed to `notif.notify`),
// the manual clock at A8_START_ISO (Monday 2026-10-05, 10:00 in New York)
// unless another instant is given, scheduling off, and no session: each
// account signs in on first use through `as(key)`.
//
// Evaluations are built only through the real EVAL API, as their actors
// would: the QAS creates with `submit: true` (the encounter is Friday
// 2026-10-02 09:30 in New York, rating 5 on the one rubric, so the score is
// 100, `meets_standard`, and no comment or instructions are required), the
// QA Lead assigns to Operations, closes not escalated or accepts coaching,
// Operations submits coaching, and an Administrator reopens. Every
// evaluation gets its own fictional MRN, so no duplicate warning applies.
//
// restart(edit) stops the server, applies `edit(document)` to its committed
// store file (for example a user made inactive, a state no slice-2 API can
// produce) and starts a new server on it at a later instant, so the ULIDs
// the new server allocates never repeat one already stored.
//
// Assumptions where no design fixes the detail (named so the build can
// confirm them): the projection in an action response carries the envelope
// `version`; draftConfig answers `{ data: { configRevision, ... } }`;
// `coachingDeliveredDate` is a `YYYY-MM-DD` date.
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { register as registerEval } from '../../../server/components/eval.js';

import { IAM_TEST_ACCOUNTS, storedUserRecord } from './iam-test-server.js';
import { createActiveProgram, createCareNavigator, prepareMasterDataStore } from './mdata-store-setup.js';
import { startMasterDataServer } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { openEventStream } from './sse-client.js';
import { readStoreFile } from './temp-store.js';

/** The first server's clock: Monday 2026-10-05, 08:00 in New York. */
export const A8_PREPARE_ISO = '2026-10-05T12:00:00.000Z';

/** The test servers' clock: Monday 2026-10-05, 10:00 in New York. */
export const A8_START_ISO = '2026-10-05T14:00:00.000Z';

/** One hour later: Monday 2026-10-05, 11:00 in New York. */
export const A8_LATER_ISO = '2026-10-05T15:00:00.000Z';

/** The default stage deadline of a 9-hour stage opened at A8_START_ISO: Tuesday 10:00 in New York. */
export const NINE_HOUR_DEADLINE_ISO = '2026-10-06T14:00:00.000Z';

/** Past that deadline: Tuesday 2026-10-06, 12:00 in New York. */
export const AFTER_DEADLINE_ISO = '2026-10-06T16:00:00.000Z';

/** The encounter every built evaluation names: Friday 2026-10-02 09:30 in New York. */
export const ENCOUNTER_LOCAL = '2026-10-02T09:30';
export const ENCOUNTER_AT_ISO = '2026-10-02T13:30:00.000Z';

/**
 * Business hours from ENCOUNTER_AT_ISO to a submission at A8_START_ISO under
 * the default calendar: Friday 09:30 to 18:00 (8.5) plus Monday 09:00 to
 * 10:00 (1).
 */
export const ENCOUNTER_TIME_TO_SUBMIT = 9.5;

/** The corrected encounter: Friday 2026-10-02 13:00 in New York. */
export const CORRECTED_LOCAL = '2026-10-02T13:00';
export const CORRECTED_AT_ISO = '2026-10-02T17:00:00.000Z';

/** Friday 13:00 to 18:00 (5) plus Monday 09:00 to 10:00 (1). */
export const CORRECTED_TIME_TO_SUBMIT = 6;

export const PROGRAM = 'HAVEN';
export const OTHER_PROGRAM = 'OTHER';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount({ key, n, name, email, role, programCodes }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, USERS_MS)}`,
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
 * qaLead, opsPersonnel, opsLead, director in HAVEN; outsider in OTHER; multi
 * in both; inactive and unset stored but never signed in) plus a second HAVEN
 * QAS, a second HAVEN Operational Personnel user and a QA Lead of OTHER only.
 */
export const A8_ACCOUNTS = Object.freeze({
  ...IAM_TEST_ACCOUNTS,
  qasTwo: extraAccount({ key: 'qasTwo', n: 81, name: 'Test Second QAS', email: 'qas.two@test.local', role: 'qas', programCodes: [PROGRAM] }),
  opsOther: extraAccount({ key: 'opsOther', n: 82, name: 'Test Other Ops Personnel', email: 'ops.other@test.local', role: 'ops_personnel', programCodes: [PROGRAM] }),
  otherQaLead: extraAccount({ key: 'otherQaLead', n: 83, name: 'Test Other QA Lead', email: 'other.qa.lead@test.local', role: 'qa_lead', programCodes: [OTHER_PROGRAM] }),
});

export const A8_ACCOUNT_LIST = Object.freeze(Object.values(A8_ACCOUNTS));

/** The real EVAL component as an assembly entry. */
export const evalComponent = Object.freeze({ key: 'eval', register: registerEval });

/**
 * A stub RECUR sibling providing `recur.onEvaluationChanged` and recording
 * each call as deep copies of `before`, `after` and `cause`.
 */
export function createStubRecur() {
  const calls = [];
  function onEvaluationChanged(tx, before, after, cause) {
    calls.push({
      before: before === null || before === undefined ? null : structuredClone(before),
      after: after === null || after === undefined ? null : structuredClone(after),
      cause: structuredClone(cause),
    });
  }
  return {
    calls,
    component: {
      key: 'recur',
      register(platform) {
        platform.provide('recur.onEvaluationChanged', onEvaluationChanged);
      },
    },
    /** The calls whose `after` (or `before`) record is the given evaluation. */
    callsFor(id) {
      return calls.filter((c) => (c.after?.id ?? c.before?.id) === id);
    },
    reset() {
      calls.length = 0;
    },
  };
}

/**
 * The counted version of an evaluation record as EVAL's countedVersion
 * defines it: null when deleted or not counted, otherwise
 * versions[validatedVersionNumber - 1].
 */
export function countedVersionOf(record) {
  if (!record || record.deleted || !record.validation?.counted) return null;
  return record.versions[record.validation.validatedVersionNumber - 1] ?? null;
}

/**
 * Builds the shared store document of a test file.
 * @returns {Promise<{ document: object, rubricCode: string, encounterTypeId: string, cnA: object, cnB: object, cnX: object }>}
 */
export async function prepareA8Store() {
  const { document, context } = await prepareMasterDataStore({
    // EVAL and the stub RECUR are assembled here too, so every name a
    // component uses is provided and the document holds EVAL's collections.
    serverOptions: { clock: createManualClock(A8_PREPARE_ISO), extraComponents: [evalComponent, createStubRecur().component] },
    setup: async (server) => {
      const client = server.client;
      const haven = await createActiveProgram(client, { programCode: PROGRAM, name: 'Haven Navigation Pilot' });
      await createActiveProgram(client, { programCode: OTHER_PROGRAM, name: 'Other Program' });
      const cnA = await createCareNavigator(client, { name: 'Avery Test Navigator', programCodes: [PROGRAM] });
      const cnB = await createCareNavigator(client, { name: 'Blake Test Navigator', programCodes: [PROGRAM] });
      const cnX = await createCareNavigator(client, { name: 'Casey Other Navigator', programCodes: [OTHER_PROGRAM] });
      return {
        rubricCode: haven.rubric.code,
        encounterTypeId: haven.program.encounterTypes[0].id,
        cnA,
        cnB,
        cnX,
      };
    },
    edit: (doc) => {
      doc.users = A8_ACCOUNT_LIST.map(storedUserRecord);
    },
  });
  return { document, ...context };
}

/**
 * Edits a stored user in a store document as an Administrator's change
 * would leave it (version + 1, update stamps moved); `status: 'inactive'`
 * adds the deactivation record.
 */
export function editStoredUser(doc, userId, changes, { atIso = A8_START_ISO } = {}) {
  const user = (doc.users ?? []).find((u) => u.id === userId);
  if (!user) throw new Error(`No user ${userId} in the store document.`);
  Object.assign(user, changes);
  if (changes.status === 'inactive') {
    user.deactivation = { atIso, byUserId: A8_ACCOUNTS.admin.id, reason: 'Left the program during the test.' };
  }
  user.version += 1;
  user.updatedAtIso = atIso;
  user.updatedByUserId = A8_ACCOUNTS.admin.id;
  return user;
}

/** Breach documentation built from a 422 BREACH_DOCUMENTATION_REQUIRED body (a category that needs no other reason). */
export function breachFrom(errorBody, explanation = 'The assigned person was out of office for two days.') {
  const categories = errorBody?.error?.details?.categories ?? [];
  const category = categories.find((c) => c.kind !== 'other');
  if (!category) throw new Error(`No usable breach category in ${JSON.stringify(errorBody)}`);
  return { breachCategoryId: category.id, explanation };
}

const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/** How long a cached sign-in is reused, in manual-clock milliseconds (half IAM's 8-hour absolute lifetime). */
const SESSION_REUSE_MS = 4 * 60 * 60 * 1000;

/**
 * Starts a server for one test.
 * @param {Awaited<ReturnType<typeof prepareA8Store>>} prepared
 * @param {{ clockIso?: string, document?: object }} [opts] document: a later store document to start from
 */
export async function startA8Server(prepared, { clockIso = A8_START_ISO, document } = {}) {
  const recur = createStubRecur();
  const server = await startMasterDataServer({
    accounts: [...A8_ACCOUNT_LIST],
    collections: structuredClone(document ?? prepared.document),
    extraComponents: [evalComponent, recur.component],
    clock: createManualClock(clockIso),
    signInAs: null,
  });

  const clients = new Map();
  const streams = [];
  let mrnSeq = 0;
  let configRevision = null;

  // A session signed in more than 4 hours of manual-clock time ago is replaced
  // (IAM's absolute session lifetime is 8 hours), so a test may move the
  // clock past a deadline a day later and keep acting.
  async function as(key) {
    const nowMs = Date.parse(server.clock.nowIso());
    const cached = clients.get(key);
    if (!cached || nowMs - cached.signedInAtMs >= SESSION_REUSE_MS) {
      const session = await server.signInAs(key);
      clients.set(key, { ...session, signedInAtMs: nowMs });
    }
    return clients.get(key).client;
  }

  async function sessionOf(key) {
    await as(key);
    return clients.get(key);
  }

  function dataOf(res, status, what) {
    if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
    return res.body.data;
  }

  async function currentConfigRevision() {
    if (configRevision) return configRevision;
    const client = await as('qas');
    const res = await client.query('programs', 'draftConfig', { programCode: PROGRAM });
    configRevision = dataOf(res, 200, 'The draft configuration query').configRevision;
    return configRevision;
  }

  function nextMrn() {
    mrnSeq += 1;
    return `TST-A8-${String(mrnSeq).padStart(4, '0')}`;
  }

  /** Submittable content naming CN-A (or the given Care Navigator) and the shared encounter. */
  function content({ careNavigatorId = prepared.cnA.id, encounterLocal = ENCOUNTER_LOCAL, mrn = nextMrn() } = {}) {
    return {
      careNavigatorId,
      mrn,
      encounterTypeId: prepared.encounterTypeId,
      encounterLocal,
      results: { [prepared.rubricCode]: { rating: 5 } },
    };
  }

  /** POST /api/evaluations/:id/actions/<name> as the account `key`; resolves to the raw response. */
  async function act(key, id, name, body) {
    const client = await as(key);
    return client.action('evaluations', id, name, body);
  }

  /** The committed evaluation record (a deep copy). */
  function stored(id) {
    const record = server.repo.get('evaluations', id);
    return record ? structuredClone(record) : null;
  }

  async function step(key, id, name, body) {
    const res = await act(key, id, name, { baseVersion: stored(id).version, ...body });
    return dataOf(res, 200, `${name} on ${id} as ${key}`);
  }

  const flows = {
    /** Create with submit: true as the QAS; resolves to the projection. */
    async createSubmitted(opts = {}) {
      const client = await as(opts.qasKey ?? 'qas');
      const res = await client.create('evaluations', {
        programCode: PROGRAM,
        content: content(opts),
        submit: true,
        configRevision: await currentConfigRevision(),
      });
      return dataOf(res, 201, 'Creating a submitted evaluation');
    },
    /** Create without submit as the QAS; with no encounter unless withEncounter is true. */
    async createDraft({ withEncounter = true, qasKey = 'qas', ...opts } = {}) {
      const client = await as(qasKey);
      const draftContent = withEncounter
        ? content(opts)
        : { careNavigatorId: opts.careNavigatorId ?? prepared.cnA.id, mrn: opts.mrn ?? nextMrn() };
      const res = await client.create('evaluations', { programCode: PROGRAM, content: draftContent });
      return dataOf(res, 201, 'Creating a draft evaluation');
    },
    assignToOperations(id, opsKey = 'opsPersonnel') {
      return step('qaLead', id, 'assignToOperations', { assignedOpsUserId: A8_ACCOUNTS[opsKey].id });
    },
    submitCoaching(id, opsKey = 'opsPersonnel') {
      return step(opsKey, id, 'submitCoaching', {
        notes: 'Reviewed the call recording together and agreed next steps.',
        correctiveAction: 'Use the verification script on every inbound call.',
        coachingDeliveredDate: '2026-10-05',
      });
    },
    acceptCoaching(id) {
      return step('qaLead', id, 'acceptCoaching', {});
    },
    closeNotEscalated(id) {
      return step('qaLead', id, 'closeNotEscalated', { comment: 'Meets the standard; no follow-up needed.' });
    },
    adminReopen(id, destination, reason = 'Reopened to review the coaching record again.', extra = {}) {
      return step('admin', id, 'adminReopen', { destination, reason, ...extra });
    },
    /**
     * Builds an evaluation in a state: submitted, assigned_ops,
     * coaching_delivered, closed (coaching accepted), closed_not_escalated,
     * returned (closed not escalated, then reopened to QAS Rework) or draft.
     * Resolves to the evaluation ID.
     */
    async build(state, opts = {}) {
      if (state === 'draft') return (await flows.createDraft(opts)).id;
      const { id } = await flows.createSubmitted(opts);
      if (state === 'submitted') return id;
      if (state === 'closed_not_escalated' || state === 'returned') {
        await flows.closeNotEscalated(id);
        if (state === 'returned') await flows.adminReopen(id, 'qas_rework', 'Reopened so the QAS can rework the scores.');
        return id;
      }
      await flows.assignToOperations(id, opts.opsKey);
      if (state === 'assigned_ops') return id;
      await flows.submitCoaching(id, opts.opsKey);
      if (state === 'coaching_delivered') return id;
      await flows.acceptCoaching(id);
      if (state === 'closed') return id;
      throw new Error(`Unknown evaluation state ${state}.`);
    },
  };

  const handle = {
    server,
    prepared,
    recur,
    notify: server.notify,
    clock: server.clock,
    accounts: A8_ACCOUNTS,
    as,
    sessionOf,
    act,
    stored,
    content,
    nextMrn,
    currentConfigRevision,
    ...flows,
    /** Moves the manual clock to an instant. */
    setClock(iso) {
      server.clock.set(iso);
    },
    /** Every lifecycle audit event with this action for the evaluation. */
    auditFor(id, action) {
      return server.repo.list('auditEvents', {}).filter((e) => e.entityId === id && e.action === action);
    },
    /** The notification requests naming the evaluation since the last reset. */
    requestsFor(id) {
      return server.notify.requests().filter((r) => r?.entity?.entityType === 'evaluation' && r.entity.entityId === id);
    },
    /** Clears the recorded RECUR calls and notification requests. */
    resetCalls() {
      recur.reset();
      server.notify.reset();
    },
    /** Opens GET /api/events for a signed-in account. */
    async openStream(key) {
      const session = await sessionOf(key);
      const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(session.account.id)}`;
      const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
      if (stream.response.status !== 200) throw new Error(`The event stream for ${key} answered ${stream.response.status}.`);
      streams.push(stream);
      return stream;
    },
    /**
     * Commits a change every subscriber sees (a rename of the `unset`
     * account, which nobody signs in as); resolves to its storeRev.
     */
    async commitMarker() {
      const userId = A8_ACCOUNTS.unset.id;
      const { commit } = await server.repo.transact(async (tx) => {
        const current = await tx.get('users', userId);
        await tx.update('users', userId, { ...structuredClone(current), name: `${current.name} M${current.version}` });
        await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, details: {} });
      }, SYSTEM_TX);
      return commit.storeRev;
    },
    /**
     * Closes this server, applies edit(document) to its committed store file
     * and starts a new server on it at clockIso (later than every instant this
     * server used).
     */
    async restart(edit, { clockIso } = {}) {
      if (!clockIso) throw new Error('restart needs a later clockIso.');
      const doc = await readStoreFile(server.dataPath);
      await handle.close();
      if (edit) await edit(doc);
      return startA8Server(prepared, { clockIso, document: doc });
    },
    async close() {
      for (const stream of streams.splice(0)) stream.close();
      await server.close();
    },
  };
  return handle;
}
