// In-process Groundline server with the real RECUR component (sub-slice 2f),
// for the `recurrence.reconcile` job tests (area A6):
// tests/server/recur/job-registration.test.js and
// tests/api/recurrence/reconcile-job*.test.js.
//
// Store preparation (once per test file):
//   1. prepareEvalStore (eval-test-server.js) builds the master data through
//      the real MDATA API on a server with the stub RECUR sibling: programs
//      HAVEN and OTHER, the flags CF-01 (critical), RF-02 (high), RF-03
//      (medium) and RF-09, and the Care Navigators of EVAL_MASTER;
//   2. withRecurrence adds the RECUR collections the stub never registered:
//      `recurrenceCases` (empty) and `recurrencePolicies` holding the
//      organization default policy of the recurrence design (Policy record;
//      RECUR-POLICY-028 values: thresholds 2, 3, 4, Critical override at 2 to
//      immediate_leadership, lookbackDays null). Startup validation requires
//      exactly one valid organization default (RECUR-POLICY-018), and no API
//      writes a policy in slice 2, so the record is written into the
//      document the way `insertDefaultPolicy` would leave it;
//   3. buildRecurDocument starts a server with the real RECUR component and
//      runs a `build(h)` step that drives counted evaluations through the
//      real EVAL actions (create with submit as the QAS, closeNotEscalated as
//      the QA Lead), so inline reconciliation opens the cases it should; the
//      committed store file is read back and the server closed.
//
// Drift is made with store edits between servers, following
// reloadEvalServer's contract (eval-test-server.js): the edits below change
// the parsed document of a stopped server (eval-store-edits.js
// editEvaluation stamps the envelope), and the next server starts on a clock
// later than every instant the previous one used, so the restarted seeded
// ULIDs never repeat a stored ID. startRecurServer takes `edit(document,
// { atIso })` with `atIso` halfway between the build clock and the new one.
//
// startRecurServer assembles the `data` component, the real IAM, MDATA, SLA,
// EVAL and RECUR components (server/components/recur.js exports
// `register(platform)`; data-platform design, Component registration) and
// the stub NOTIF, with a manual clock, scheduling off unless `jobsEnabled`,
// the trigger debounce of TEST_TIMINGS (50 ms) and a writer wait limit of
// 10 s, so a job transaction queued behind a held writer (blockWriter) is
// not dropped with STORE_BUSY. Log lines are captured (test-server.js), so
// the job result written through `ctx.log` is read from them
// (reconcileRuns).
//
// Readings where no design fixes the detail:
//   - the result of RECUR-JOB-015 is the `details` of the run's `ctx.log`
//     line (the runner writes `ctx.log(message, details)` as one info line
//     carrying the run's `runId`); a result nested as `details.result` is
//     accepted too;
//   - a counted version is `versions[validation.validatedVersionNumber - 1]`
//     (EVAL Counting Rule), and a store edit of its `content.flags` changes
//     what the job derives without changing `validation`.
//
// Test data only: every name and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerRecur } from '../../../server/components/recur.js';

import { EVAL_ACCOUNTS, EVAL_START_ISO, evalComponent, prepareEvalStore } from './eval-test-server.js';
import { editEvaluation } from './eval-store-edits.js';
import { fullContent } from './eval-scenarios.js';
import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_PASSWORD, iamTestEnv } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { signIn } from './session-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';
import { TEST_TIMINGS } from './timings.js';

/** The job name RECUR registers (RECUR-JOB-001). */
export const RECUR_JOB = 'recurrence.reconcile';

/** The real RECUR component as an assembly entry. */
export const recurComponent = Object.freeze({ key: 'recur', register: registerRecur });

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;

/** The first RECUR server's clock (EVAL_START_ISO: Tuesday 2026-10-06, 10:00 in New York). */
export const RECUR_START_ISO = EVAL_START_ISO;

/** The instant stamped on the default policy record: before RECUR_START_ISO, after the prepare server. */
export const POLICY_ISO = '2026-10-06T12:00:00.000Z';

/** TEST_TIMINGS with a 10 s writer wait limit (a held writer must not drop queued job transactions). */
export const RECUR_TIMINGS = Object.freeze({ ...TEST_TIMINGS, writerWaitLimitMs: 10000 });

/** The transaction options of a store change made by a test through repo.transact. */
export const RECUR_SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }), requestId: null });

/** The default policy values of the recurrence design (Policy record; RECUR-SEED-002). */
export const DEFAULT_THRESHOLDS = Object.freeze({ targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 });
export const DEFAULT_CRITICAL_OVERRIDE = Object.freeze({ severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' });

/** The comment of every closeNotEscalated decision (RF-02 is High, so a comment is required). */
export const CLOSE_COMMENT = 'Reviewed the call; no escalation needed.';

/** Flag inputs on a create content, per flag code (evidence and comment are required for a selected flag). */
export const FLAG_INPUTS = Object.freeze({
  'CF-01': Object.freeze({ evidenceTimestamp: '02:40', comment: 'The navigator read out the member record to a caller who was not verified.' }),
  'RF-02': Object.freeze({ evidenceTimestamp: '03:10', comment: 'The referral named the wrong clinic for this member.' }),
  'RF-03': Object.freeze({ evidenceTimestamp: '05:45', comment: 'The promised callback was not booked before the call ended.' }),
});

const ADMIN_ID = EVAL_ACCOUNTS.admin.id;
const DEFAULT_SIGN_IN = Object.freeze(['admin', 'qas', 'qaLead']);

let mrnCounter = 0;

/** A new fictional MRN, unique within this test process. */
export function recurMrn() {
  mrnCounter += 1;
  return `TEST-MRN-${String(810000 + mrnCounter)}`;
}

/** `<programCode>|<careNavigatorId>|<flagCode>` (RECUR-OCC-001). */
export function identityKeyOf(programCode, careNavigatorId, flagCode) {
  return `${programCode}|${careNavigatorId}|${flagCode}`;
}

/** The organization default policy record as insertDefaultPolicy would leave it (RECUR-POLICY-028). */
export function defaultPolicyRecord({ atIso = POLICY_ISO, createdByUserId = ADMIN_ID } = {}) {
  const ms = Date.parse(atIso);
  return {
    id: `RCP-${testUlid(951, ms)}`,
    version: 1,
    createdAtIso: atIso,
    createdByUserId,
    updatedAtIso: atIso,
    updatedByUserId: createdByUserId,
    programCode: null,
    revisions: [
      {
        id: `RCR-${testUlid(952, ms)}`,
        revisionNumber: 1,
        thresholds: { ...DEFAULT_THRESHOLDS },
        criticalOverride: { ...DEFAULT_CRITICAL_OVERRIDE },
        lookbackDays: null,
        reason: 'Organization default recurrence policy for the pilot.',
        createdAtIso: atIso,
        createdByUserId,
      },
    ],
  };
}

/** Adds the RECUR collections (and the default policy) to a document that lacks them; returns the document. */
export function withRecurrence(document) {
  if (!Array.isArray(document.recurrencePolicies)) document.recurrencePolicies = [defaultPolicyRecord()];
  if (!Array.isArray(document.recurrenceCases)) document.recurrenceCases = [];
  return document;
}

/** Prepares the master-data store document (once per test file); resolves to { document, fixture }. */
export async function prepareRecurStore() {
  const { document, fixture } = await prepareEvalStore();
  return { document: withRecurrence(document), fixture };
}

function expectStatus(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** Resolves when `predicate()` is truthy; rejects after `timeoutMs`. */
export async function waitUntil(predicate, { timeoutMs = 10000, intervalMs = 20, what = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Waits `ms` of real time. */
export function realDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resultOf(line) {
  const details = line.details;
  if (details && typeof details === 'object' && 'keysScanned' in details) return details;
  if (details?.result && typeof details.result === 'object' && 'keysScanned' in details.result) return details.result;
  return null;
}

/**
 * Starts a server with the real RECUR component on a copy of `document`.
 * @param {{
 *   document: object,
 *   edit?: (document: object, context: { atIso: string }) => void | Promise<void>,
 *   editAtIso?: string,
 *   clockIso?: string,
 *   jobsEnabled?: boolean,
 *   timings?: object,
 *   signIn?: string[],
 *   accounts?: object[],
 * }} opts
 *   edit runs on the copy before the server starts, with `atIso` (default
 *   one minute before `clockIso`) for the envelope stamps
 */
export async function startRecurServer({
  document,
  edit,
  editAtIso,
  clockIso = RECUR_START_ISO,
  jobsEnabled = false,
  timings = RECUR_TIMINGS,
  signIn: signInKeys = DEFAULT_SIGN_IN,
  accounts = Object.values(EVAL_ACCOUNTS),
}) {
  const store = withRecurrence(structuredClone(document));
  if (edit) await edit(store, { atIso: editAtIso ?? new Date(Date.parse(clockIso) - MINUTE_MS).toISOString() });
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
  ];
  const server = await startTestServer({
    components,
    notify,
    clock,
    timings,
    store,
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    ...(jobsEnabled ? { config: { jobsEnabled: true } } : {}),
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));
  const sessions = new Map();

  async function session(key) {
    if (sessions.has(key)) return sessions.get(key);
    const account = byKey[key];
    if (!account) throw new Error(`No test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    const entry = { ...result, account };
    sessions.set(key, entry);
    return entry;
  }

  const handle = {
    ...server,
    accounts: byKey,
    notify,
    /** The session client of an account (signed in at start or on first use). */
    async as(key) {
      return (await session(key)).client;
    },
    /** Moves the manual clock forward. */
    advance(ms = MINUTE_MS) {
      server.clock.advance(ms);
    },
    /** The committed evaluation record, or undefined. */
    evaluation(id) {
      return server.repo.get('evaluations', id) ?? undefined;
    },
    /** Every committed recurrence case, in stored order. */
    cases() {
      return server.repo.list('recurrenceCases', {});
    },
    /** The committed recurrence cases of one identity key. */
    casesFor(identityKey) {
      return server.repo.list('recurrenceCases', {}).filter((c) => c.identityKey === identityKey);
    },
    /** The one committed recurrence case of an identity key, or undefined. */
    caseFor(identityKey) {
      return server.repo.list('recurrenceCases', {}).find((c) => c.identityKey === identityKey);
    },
    /** The organization default policy record. */
    defaultPolicy() {
      return server.repo.list('recurrencePolicies', {}).find((p) => p.programCode === null);
    },
    /** Every audit event of the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    /** The audit events naming one entity, in stored order. */
    auditEventsFor(entityId) {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityId === entityId);
    },
    /** The committed store revision. */
    storeRev() {
      return server.repo.storeRev();
    },
    /** Every notification request the stub NOTIF received. */
    notifyRequests() {
      return notify.requests();
    },
    /** The committed store file, parsed. */
    readDocument() {
      return readStoreFile(server.dataPath);
    },
    /** The current draft configuration revision of a program. */
    async configRevision(programCode = 'HAVEN') {
      const res = await (await handle.as('qas')).query('programs', 'draftConfig', { programCode });
      return expectStatus(res, 200, `The draft configuration of ${programCode}`).configRevision;
    },
    /** POST /api/evaluations/:id/actions/<name> as an account, baseVersion from the stored record. */
    async act(key, id, name, inputs = {}, opts) {
      const stored = handle.evaluation(id);
      return (await handle.as(key)).action('evaluations', id, name, { baseVersion: stored?.version ?? 1, ...inputs }, opts);
    },
    /** Runs the job through the runner (overlap guard applies); resolves to the run record. */
    runJob(trigger = { kind: 'manual' }, options = undefined) {
      return server.runner.run(RECUR_JOB, trigger, options);
    },
    /** The job's run record. */
    jobStatus() {
      return server.runner.status(RECUR_JOB);
    },
    /**
     * The job results written through ctx.log, in run order:
     * [{ runId, atIso, message, result }].
     */
    reconcileRuns() {
      return server.logs
        .filter((line) => line.level === 'info' && typeof line.runId === 'string' && String(line.message).startsWith(`Job ${RECUR_JOB} run`))
        .map((line) => ({ runId: line.runId, atIso: line.atIso, message: line.message, result: resultOf(line) }))
        .filter((entry) => entry.result !== null);
    },
    /** The last job result written through ctx.log, or undefined. */
    lastReconcileRun() {
      return handle.reconcileRuns().at(-1);
    },
    /** Waits until the job's run record counts `runs` finished runs. */
    async waitForRuns(runs, { timeoutMs = 10000 } = {}) {
      await waitUntil(() => server.runner.status(RECUR_JOB)?.runs >= runs, { timeoutMs, what: `${runs} ${RECUR_JOB} runs` });
      return server.runner.status(RECUR_JOB);
    },
    /** GET /api/admin/health as the Administrator; resolves to the panel body. */
    async adminHealth() {
      const res = await (await handle.as('admin')).get('/api/admin/health');
      if (res.status !== 200) throw new Error(`GET /api/admin/health answered ${res.status}: ${res.text}`);
      return res.body;
    },
    /**
     * Appends a revision to the organization default policy in a store
     * transaction (a commit to `recurrencePolicies`; the policy editor is
     * deferred). Resolves to { policyId, revisionNumber, version }.
     */
    async commitPolicyRevision({ thresholds = DEFAULT_THRESHOLDS, reason = 'Confirmed the default thresholds for the pilot.' } = {}) {
      const nowIso = server.clock.nowIso();
      const { value } = await server.repo.transact(async (tx) => {
        const policy = tx.list('recurrencePolicies', {}).find((p) => p.programCode === null);
        const next = structuredClone(policy);
        const revisionNumber = next.revisions.length + 1;
        next.revisions.push({
          id: `RCR-${testUlid(952 + revisionNumber, Date.parse(nowIso))}`,
          revisionNumber,
          thresholds: { ...thresholds },
          criticalOverride: { ...DEFAULT_CRITICAL_OVERRIDE },
          lookbackDays: null,
          reason,
          createdAtIso: nowIso,
          createdByUserId: ADMIN_ID,
        });
        await tx.update('recurrencePolicies', policy.id, next, { baseVersion: policy.version });
        return { policyId: policy.id, revisionNumber, version: policy.version + 1 };
      }, RECUR_SYSTEM_TX);
      return value;
    },
  };

  try {
    for (const key of signInKeys) await session(key);
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
  return handle;
}

/** The flags object of a create content for the given codes. */
export function flagSelection(codes = []) {
  return Object.fromEntries(codes.map((code) => [code, { ...FLAG_INPUTS[code] }]));
}

/**
 * Takes a new HAVEN evaluation to `closed` through the real actions (create
 * with submit as the QAS, closeNotEscalated as the QA Lead), so it counts
 * from its first version. Each step moves the clock one minute.
 * @param {object} h a startRecurServer handle
 * @param {object} fixture prepareRecurStore's fixture
 * @param {{ careNavigator?: string, flags?: string[], encounterLocal?: string }} [opts]
 * @returns {Promise<object>} the committed evaluation record
 */
export async function driveCounted(h, fixture, { careNavigator = 'avery', flags = [], encounterLocal = '2026-10-02T09:30' } = {}) {
  h.advance(MINUTE_MS);
  const configRevision = await h.configRevision('HAVEN');
  const content = fullContent(fixture, {
    careNavigatorId: fixture.careNavigators[careNavigator].id,
    mrn: recurMrn(),
    encounterLocal,
    flags: flagSelection(flags),
  });
  const created = expectStatus(
    await (await h.as('qas')).create('evaluations', { programCode: 'HAVEN', content, submit: true, configRevision }),
    201,
    `Creating a submitted evaluation for ${careNavigator}`,
  );
  h.advance(MINUTE_MS);
  expectStatus(await h.act('qaLead', created.id, 'closeNotEscalated', { comment: CLOSE_COMMENT }), 200, `Closing ${created.id} as not escalated`);
  return h.evaluation(created.id);
}

/**
 * Starts a RECUR server on `document`, runs `build(h)` and reads the
 * committed store back.
 * @returns {Promise<{ document: object, built: any, nextIso: string, editIso: string }>}
 *   nextIso: a clock one hour after the last instant the build used, for the
 *   next server; editIso: the instant halfway between, for store edits
 */
export async function buildRecurDocument({ document, build, clockIso = RECUR_START_ISO }) {
  const h = await startRecurServer({ document, clockIso });
  try {
    const built = await build(h);
    const nowMs = h.clock.nowMs();
    const saved = await h.readDocument();
    return {
      document: saved,
      built,
      nextIso: new Date(nowMs + HOUR_MS).toISOString(),
      editIso: new Date(nowMs + HOUR_MS / 2).toISOString(),
    };
  } finally {
    await h.close();
  }
}

/** The counted version of a stored evaluation record (EVAL Counting Rule). */
export function countedVersionIn(record) {
  if (!record?.validation?.counted) throw new Error(`Evaluation ${record?.id} is not counted.`);
  return record.versions[record.validation.validatedVersionNumber - 1];
}

/** Deletes a flag from a stored evaluation's counted version (and its working content, when present). */
export function removeCountedFlag(document, evaluationId, code, opts) {
  return editEvaluation(
    document,
    evaluationId,
    (record) => {
      const version = countedVersionIn(record);
      if (!version.content?.flags?.[code]) throw new Error(`The counted version of ${evaluationId} carries no flag ${code}.`);
      delete version.content.flags[code];
      if (record.content?.flags?.[code]) delete record.content.flags[code];
    },
    opts,
  );
}

/**
 * Adds a flag to a stored evaluation's counted version (and its working
 * content, when present), copying the flag entry, snapshots included, from
 * another stored evaluation's counted version.
 */
export function addCountedFlag(document, evaluationId, code, fromEvaluationId, opts) {
  const source = (document.evaluations ?? []).find((r) => r.id === fromEvaluationId);
  const entry = countedVersionIn(source).content?.flags?.[code];
  if (!entry) throw new Error(`The counted version of ${fromEvaluationId} carries no flag ${code}.`);
  return editEvaluation(
    document,
    evaluationId,
    (record) => {
      const version = countedVersionIn(record);
      version.content.flags = { ...(version.content.flags ?? {}), [code]: structuredClone(entry) };
      if (record.content && typeof record.content === 'object') {
        record.content.flags = { ...(record.content.flags ?? {}), [code]: structuredClone(entry) };
      }
    },
    opts,
  );
}

/** Deletes the `severity` snapshot of one flag on a stored evaluation's counted version (an unplaceable version). */
export function dropFlagSeverity(document, evaluationId, code, opts) {
  return editEvaluation(
    document,
    evaluationId,
    (record) => {
      const flag = countedVersionIn(record).content?.flags?.[code];
      if (!flag) throw new Error(`The counted version of ${evaluationId} carries no flag ${code}.`);
      delete flag.severity;
    },
    opts,
  );
}

/** Adds a second stored recurrence case with the same identity key as `caseId` (breaks invariant 1); returns the new ID. */
export function duplicateCase(document, caseId, { atIso }) {
  const original = (document.recurrenceCases ?? []).find((c) => c.id === caseId);
  if (!original) throw new Error(`No recurrence case ${caseId} in the store document.`);
  const copy = structuredClone(original);
  copy.id = `RC-${testUlid(961, Date.parse(atIso))}`;
  document.recurrenceCases.push(copy);
  return copy.id;
}

/**
 * Holds the writer with an empty test transaction until `release()`.
 * `held` resolves once the transaction is running in the writer; `release()`
 * lets it finish (it commits nothing) and resolves when it has.
 * @param {object} h a startRecurServer handle
 */
export function blockWriter(h) {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  let entered;
  const held = new Promise((resolve) => {
    entered = resolve;
  });
  const done = h.repo.transact(async () => {
    entered();
    await gate;
    return null;
  }, RECUR_SYSTEM_TX);
  return {
    held,
    done,
    async release() {
      open();
      await done;
    },
  };
}
