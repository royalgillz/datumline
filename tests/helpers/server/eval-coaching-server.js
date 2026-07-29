// In-process Groundline server with the real EVAL component (sub-slice 2e),
// for the coaching loop API tests (tests/api/evaluations/coaching.test.js and
// coaching-access.test.js).
//
// prepareCoachingStore builds a store document once per test file:
//   1. a first server (startMasterDataServer with the stub EVAL sibling, which
//      registers `evaluations`) runs at COACH_PREPARE_ISO and, through the
//      real MDATA API, creates one rubric, the program HAVEN (timezone
//      America/New_York, that rubric weighted 100, one encounter type), which
//      SLA's initializeProgramSla gives its calendar (09:00 to 18:00, Monday to
//      Friday), default SLA configuration (ops_coaching and
//      qa_lead_verification 9 business hours) and default breach categories,
//      activates HAVEN and creates one Care Navigator assigned to it;
//   2. its committed store file is read and `users` is set to COACH_ACCOUNTS.
//
// startCoachingServer starts a server on a copy of that document with the
// `data` component, the real `iam`, `mdata`, `sla` and `eval` components
// (server/components/eval.js exporting `register(platform)`; data-platform
// design, Component registration and Module Map), the stub `notif` sibling
// and a stub `recur` sibling that provides `recur.onEvaluationChanged` (a
// test that assembles part of the system passes an explicit stub for each
// sibling it leaves out), a manual clock at COACH_START_ISO (Monday
// 2026-10-05, 10:00 in New York) and scheduling off.
//
// Sessions: `session(key)` signs an account in through POST /api/auth/login
// at the current clock and reuses that session until the manual clock has
// moved 4 hours past the sign-in (IAM's absolute lifetime is 8 hours), so a
// test may move the clock days ahead and keep calling `act`.
//
// Assumptions where no design fixes the detail (EVAL design, Coaching Loop and
// Endpoints: "Body { baseVersion, ...inputs }"):
//   - the coaching inputs of saveCoachingDraft and submitCoaching are top-level
//     body keys named as the coachingResponse fields (`notes`,
//     `correctiveAction`, `expectedImprovement`, `coachingDeliveredDate`,
//     `supportingNotes`, `careNavigatorResponse: { kind, comment }`), matching
//     the field paths `notes`, `correctiveAction` and `coachingDeliveredDate`
//     the design names for the 422 responses;
//   - `coachingDeliveredDate` is a calendar date `YYYY-MM-DD`;
//   - returnCoaching takes `{ reason, nextStageOwnerUserId? }` and
//     acceptCoaching `{ comment?, breach? }`, as the transition table lists.
//
// Every server of a test file starts later than COACH_PREPARE_ISO, so the
// ULIDs it allocates with the same seeded randomness never repeat an ID the
// first server allocated (the time part differs).
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerEval } from '../../../server/components/eval.js';
import { createRegistry } from '../../../server/registry.js';

import { createStubNotify } from './fixture-component.js';
import { createStubEval, credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv, storedUserRecord } from './iam-test-server.js';
import { activateProgram, createCareNavigator, createProgram, createRubric, prepareMasterDataStore } from './mdata-store-setup.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { signIn } from './session-client.js';
import { openEventStream } from './sse-client.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** When the first server creates the master data (08:00 in New York). */
export const COACH_PREPARE_ISO = '2026-10-05T12:00:00.000Z';

/** The default clock of a coaching test server: Monday 2026-10-05, 10:00 in New York (EDT, UTC-4). */
export const COACH_START_ISO = '2026-10-05T14:00:00.000Z';

/** The program every prepared store holds, active, in America/New_York. */
export const COACH_PROGRAM_CODE = 'HAVEN';
export const COACH_TIMEZONE = 'America/New_York';

/**
 * The clock instants driveTo moves to before each step unless told otherwise:
 * create with submit at 10:00 New York time, assignToOperations at 11:00,
 * submitCoaching at 12:00 and acceptCoaching at 13:00, all on Monday
 * 2026-10-05 (business hours, nothing overdue).
 */
export const DEFAULT_STEP_ISOS = Object.freeze({
  create: '2026-10-05T14:00:00.000Z',
  assign: '2026-10-05T15:00:00.000Z',
  submit: '2026-10-05T16:00:00.000Z',
  accept: '2026-10-05T17:00:00.000Z',
});

const EXTRA_USERS_MS = Date.parse('2026-04-01T00:00:00.000Z');
const SESSION_REFRESH_MS = 4 * 60 * 60 * 1000;

/**
 * The coaching test accounts: the Administrator (no program), the QAS, QA
 * Lead and Operational Personnel test accounts of HAVEN, and a second
 * Operational Personnel user of HAVEN.
 */
export const COACH_ACCOUNTS = Object.freeze({
  admin: IAM_TEST_ACCOUNTS.admin,
  qas: IAM_TEST_ACCOUNTS.qas,
  qaLead: IAM_TEST_ACCOUNTS.qaLead,
  opsPersonnel: IAM_TEST_ACCOUNTS.opsPersonnel,
  ops2: Object.freeze({
    key: 'ops2',
    id: `USR-${testUlid(71, EXTRA_USERS_MS)}`,
    name: 'Test Second Ops Personnel',
    email: 'ops.personnel.two@test.local',
    role: 'ops_personnel',
    programCodes: Object.freeze([COACH_PROGRAM_CODE]),
    status: 'active',
    hasPassword: true,
  }),
});

/** COACH_ACCOUNTS as a list. */
export const COACH_ACCOUNT_LIST = Object.freeze(Object.values(COACH_ACCOUNTS));

/** The QA Lead's instructions on assignToOperations. */
export const ASSIGN_INSTRUCTIONS = 'Walk through the verification step with the navigator.';

/** A complete set of coaching inputs, valid for submitCoaching on Monday 2026-10-05 or later. */
export const COACHING_FIELDS = Object.freeze({
  notes: 'Reviewed the call opening with the navigator and practised the greeting.',
  correctiveAction: 'Use the two-identifier verification script on every call.',
  expectedImprovement: 'Verification completed on every audited call within two weeks.',
  coachingDeliveredDate: '2026-10-05',
  supportingNotes: 'Shared the greeting checklist after the session.',
  careNavigatorResponse: Object.freeze({ kind: 'acknowledged', comment: 'Navigator agreed to use the checklist.' }),
});

/** The comment driveTo sends with acceptCoaching. */
export const ACCEPT_COMMENT = 'Coaching covers the instructions in full.';

/** The pattern of a history element ID (EVAL design, Workflow and history collections). */
export const HIS_ID_RE = /^HIS-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** The stub RECUR sibling: provides `recur.onEvaluationChanged` and records each call. */
export function createStubRecur() {
  const calls = [];
  return {
    key: 'recur',
    calls,
    register(platform) {
      platform.provide('recur.onEvaluationChanged', (tx, before, after, cause) => {
        calls.push({ evaluationId: after?.id ?? before?.id ?? null, cause: structuredClone(cause ?? null) });
      });
    },
  };
}

/** The real EVAL component as an assembly entry. */
export const evalComponent = Object.freeze({ key: 'eval', register: registerEval });

function dataOf(res, status, what) {
  if (res.status !== status) {
    throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  }
  return res.body.data;
}

/**
 * Prepares the store document for the coaching tests.
 * @returns {Promise<object>} the document
 */
export async function prepareCoachingStore() {
  const { document } = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()], clock: createManualClock(COACH_PREPARE_ISO) },
    setup: async (server) => {
      const rubric = await createRubric(server.client, { name: 'Haven overall quality' });
      const created = await createProgram(server.client, {
        programCode: COACH_PROGRAM_CODE,
        name: 'Haven',
        timezone: COACH_TIMEZONE,
        rubrics: [{ rubricCode: rubric.code, weight: 100 }],
        encounterTypes: [{ label: 'Inbound call' }],
      });
      await activateProgram(server.client, COACH_PROGRAM_CODE, created.version);
      await createCareNavigator(server.client, { name: 'Test Navigator Alpha', programCodes: [COACH_PROGRAM_CODE] });
      return {};
    },
  });
  document.users = COACH_ACCOUNT_LIST.map(storedUserRecord);
  if (!Array.isArray(document.evaluations)) document.evaluations = [];
  return document;
}

function registeredCollectionNames(components) {
  const registry = createRegistry();
  for (const component of components) component.register(registry);
  return registry.collections().map((entry) => entry.name);
}

/**
 * Starts a server on a copy of a prepared store document.
 * @param {object} document from prepareCoachingStore
 * @param {{ clockIso?: string }} [opts]
 */
export async function startCoachingServer(document, { clockIso = COACH_START_ISO } = {}) {
  const clock = createManualClock(clockIso);
  const notify = createStubNotify();
  const recur = createStubRecur();
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    evalComponent,
    recur,
    notify.component,
  ];

  // Any collection the assembled components register that the prepared
  // document lacks starts empty. A separate IAM instance serves the throwaway
  // registry, so the assembled one is registered exactly once.
  const store = structuredClone(document);
  const probe = [dataComponent, createIamComponent({ env: iamTestEnv() }), mdataComponent, slaComponent, evalComponent, createStubRecur(), createStubNotify().component];
  for (const name of registeredCollectionNames(probe)) {
    if (!Array.isArray(store[name])) store[name] = [];
  }

  const server = await startTestServer({
    components,
    notify,
    clock,
    store,
    siblingFiles: { 'credentials.json': credentialsDocument(COACH_ACCOUNT_LIST) },
  });

  const sessions = new Map();
  const streams = [];
  let mrnSeq = 0;

  async function session(key) {
    const account = COACH_ACCOUNTS[key];
    if (!account) throw new Error(`No coaching test account with key ${key}.`);
    const nowMs = server.clock.nowMs();
    const cached = sessions.get(key);
    if (cached && nowMs >= cached.signedAtMs && nowMs - cached.signedAtMs < SESSION_REFRESH_MS) return cached;
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const entry = { ...result, account, signedAtMs: nowMs };
    sessions.set(key, entry);
    return entry;
  }

  async function clientFor(key) {
    return (await session(key)).client;
  }

  function record(id) {
    return server.repo.get('evaluations', id) ?? null;
  }

  /**
   * Sends POST /api/evaluations/:id/actions/<name> as an account, with
   * `baseVersion` the stored version unless given.
   */
  async function act(key, id, name, inputs = {}, { baseVersion } = {}) {
    const client = await clientFor(key);
    const stored = record(id);
    const version = baseVersion ?? stored?.version ?? 1;
    return client.action('evaluations', id, name, { baseVersion: version, ...inputs });
  }

  function setClock(iso) {
    if (iso) server.clock.set(iso);
  }

  /** The program's draft configuration, read by the QAS. */
  async function draftConfig() {
    const qas = await clientFor('qas');
    return dataOf(await qas.query('programs', 'draftConfig', { programCode: COACH_PROGRAM_CODE }), 200, 'Reading the HAVEN draft configuration');
  }

  /**
   * The QAS creates and submits an evaluation in one request: the one rubric
   * rated 5 (score 100, meets_standard), so no instructions or comment is
   * required later. Each call uses a new MRN, so no duplicate matches.
   * @returns {Promise<object>} the stored record
   */
  async function createSubmitted({ mrn } = {}) {
    const config = await draftConfig();
    mrnSeq += 1;
    const qas = await clientFor('qas');
    const body = {
      programCode: COACH_PROGRAM_CODE,
      submit: true,
      configRevision: config.configRevision,
      content: {
        careNavigatorId: config.careNavigators[0].careNavigatorId,
        mrn: mrn ?? `TST-2E-${String(mrnSeq).padStart(4, '0')}`,
        encounterTypeId: config.encounterTypes[0].encounterTypeId,
        encounterLocal: '2026-10-05T09:15',
        results: { [config.rubrics[0].code]: { rating: 5 } },
        overallComment: 'Clear call with a complete greeting and summary.',
      },
    };
    const data = dataOf(await qas.create('evaluations', body), 201, 'Creating a submitted evaluation');
    return record(data.id);
  }

  function expectOk(res, what) {
    if (res.status !== 200) throw new Error(`${what} answered ${res.status}, expected 200: ${res.text}`);
    return res.body.data;
  }

  /**
   * Drives a new evaluation to `target` through the real actions, moving the
   * clock to the step instants first (DEFAULT_STEP_ISOS unless overridden;
   * pass null for a step to keep the current clock).
   * @param {'submitted' | 'assigned_ops' | 'coaching_delivered' | 'closed'} target
   * @param {{ opsKey?: string, coaching?: object, at?: object, acceptComment?: string }} [opts]
   * @returns {Promise<object>} the stored record
   */
  async function driveTo(target, { opsKey = 'opsPersonnel', coaching = COACHING_FIELDS, at = {}, acceptComment = ACCEPT_COMMENT } = {}) {
    const isos = { ...DEFAULT_STEP_ISOS, ...at };
    setClock(isos.create);
    const created = await createSubmitted();
    const id = created.id;
    if (target === 'submitted') return record(id);

    setClock(isos.assign);
    expectOk(
      await act('qaLead', id, 'assignToOperations', { assignedOpsUserId: COACH_ACCOUNTS[opsKey].id, instructions: ASSIGN_INSTRUCTIONS }),
      `assignToOperations on ${id}`,
    );
    if (target === 'assigned_ops') return record(id);

    setClock(isos.submit);
    expectOk(await act(opsKey, id, 'submitCoaching', structuredClone(coaching)), `submitCoaching on ${id}`);
    if (target === 'coaching_delivered') return record(id);

    setClock(isos.accept);
    expectOk(await act('qaLead', id, 'acceptCoaching', { comment: acceptComment }), `acceptCoaching on ${id}`);
    if (target === 'closed') return record(id);
    throw new Error(`Unknown driveTo target ${target}.`);
  }

  /** The program's first active standard breach category, by order. */
  function breachCategory() {
    const categories = server.repo
      .list('breachCategories', {})
      .filter((c) => c.programCode === COACH_PROGRAM_CODE && c.active && c.kind === 'standard')
      .sort((a, b) => a.order - b.order);
    if (categories.length === 0) throw new Error('HAVEN has no active standard breach category.');
    return categories[0];
  }

  /** Opens GET /api/events as an account with its session cookie. */
  async function openStream(key) {
    const s = await session(key);
    const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(s.account.id)}`;
    const stream = await openEventStream(url, { headers: { Cookie: s.cookie } });
    streams.push(stream);
    return stream;
  }

  const handle = {
    ...server,
    accounts: COACH_ACCOUNTS,
    recur,
    session,
    clientFor,
    record,
    act,
    setClock,
    draftConfig,
    createSubmitted,
    driveTo,
    breachCategory,
    openStream,
    /** Every audit event of the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    async close() {
      for (const stream of streams) stream.close();
      await server.close();
    },
  };
  return handle;
}

/** The SLA attempts of a record with a stage type, in stored order. */
export function attemptsOf(record, stageType) {
  return (record.slaAttempts ?? []).filter((a) => a.stageType === stageType);
}

/** The one open SLA attempt of a record (closedAtIso null), or null. */
export function openAttemptOf(record) {
  const open = (record.slaAttempts ?? []).filter((a) => a.closedAtIso === null || a.closedAtIso === undefined);
  if (open.length > 1) throw new Error(`${record.id} has ${open.length} open attempts.`);
  return open[0] ?? null;
}

/** The current ownership entry of an attempt (releasedAtIso null). */
export function currentOwnerOf(attempt) {
  return (attempt.ownershipHistory ?? []).find((e) => e.releasedAtIso === null) ?? null;
}
