// In-process servers with the real NOTIF component for the governance and
// recurrence matrix tests of sub-slice 2g, area A7
// (tests/api/notifications/governance-matrix.test.js and
// tests/api/notifications/recurrence-matrix.test.js).
//
// Governance (SLA producer):
//   - NOTIF_GOV_ACCOUNTS are the 2d governance accounts (GOV_ACCOUNTS of
//     sla-governance-server.js: admin; qas, qaLead, opsPersonnel, opsLead,
//     director and director2 in HAVEN) plus admin2, a second Administrator,
//     and qaLeadOther, the QA Lead of OTHER;
//   - prepareNotifGovStore runs prepareSlaGovernanceStore with those
//     accounts (HAVEN and OTHER created through the real MDATA API, so each
//     holds its calendar revision 1, SLA configuration and default breach
//     categories, both active);
//   - startNotifGovServer starts A4's startNotifServer (notif-ledger-server.js:
//     data, real IAM, MDATA, SLA and NOTIF, stub EVAL, manual clock,
//     scheduling off) on a copy of that document at GOV_START_ISO and adds
//     governance reads and the manual `sla.activations` run;
//   - restartNotifGovServer reads the committed store file of a running
//     server, closes it, applies `edit(document, { atIso })` and starts a
//     new server at a later clock (the seeded ULID randomness restarts with
//     each server, so the new clock must be later than every instant the old
//     one used).
//
// Recurrence (RECUR producer):
//   - startNotifCaseServer starts a server on a copy of A4's case store
//     (recur-case-states.js prepareCaseStore: the EVAL_MASTER master data,
//     the organization default recurrence policy and the RECUR_ACCOUNTS
//     users) with the data component, the real IAM, MDATA, SLA, EVAL, RECUR
//     and NOTIF components, a manual clock and scheduling off. Its handle
//     offers the same evaluation steps, case reads and case actions as
//     startCaseServer, so the case-state builders of recur-case-states.js
//     (openTargetedCoaching, routedCase, heldCase, adjustedCase, ...) run on
//     it unchanged; every step first advances the clock by one second.
//   - In HAVEN the recipients the matrix resolves are: Program QA Leads
//     qaLead and qaLead2; Program Ops Leads opsLead and multi; Program
//     Director director; Administrator admin.
//
// Assumptions where no design fixes the detail:
//   - an assembly with the real NOTIF passes startTestServer an unused stub
//     NOTIF handle and leaves the stub component out, as A4's
//     startNotifServer does;
//   - the prepared case store lacks the NOTIF collections (its first server
//     assembled the stub NOTIF), so they are added as empty arrays.
//
// Test data only: every name and email below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';

import { evalComponent } from './eval-test-server.js';
import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_PASSWORD, iamTestEnv } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { NOTIF_COLLECTIONS, notifComponent, startNotifServer } from './notif-ledger-server.js';
import { CASE_START_ISO, prepareCaseStore, RECUR_ACCOUNTS, REOPEN_REASON, VALIDATION_COMMENT } from './recur-case-states.js';
import { recurComponent } from './recur-test-server.js';
import { testUlid } from './seeded-random.js';
import { signIn } from './session-client.js';
import { GOV_ACCOUNTS, GOV_START_ISO, prepareSlaGovernanceStore } from './sla-governance-server.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

const HOUR_MS = 60 * 60 * 1000;

/** The job names the matrix tests run. */
export const ACTIVATIONS_JOB = 'sla.activations';
export const RECONCILE_JOB = 'recurrence.reconcile';

// ---------------------------------------------------------------------------
// Governance

const GOV_EXTRA_MS = Date.parse('2026-04-01T00:00:00.000Z');

function govAccount({ key, n, name, email, role, programCodes }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, GOV_EXTRA_MS)}`,
    name,
    email,
    role,
    programCodes: Object.freeze([...programCodes]),
    status: 'active',
    hasPassword: true,
  });
}

/**
 * The governance matrix accounts: GOV_ACCOUNTS plus admin2 (a second
 * Administrator) and qaLeadOther (the QA Lead of OTHER).
 */
export const NOTIF_GOV_ACCOUNTS = Object.freeze({
  ...GOV_ACCOUNTS,
  admin2: govAccount({ key: 'admin2', n: 171, name: 'Test Second Administrator', email: 'admin.two@test.local', role: 'administrator', programCodes: [] }),
  qaLeadOther: govAccount({ key: 'qaLeadOther', n: 172, name: 'Test Other Program QA Lead', email: 'qa.lead.other@test.local', role: 'qa_lead', programCodes: ['OTHER'] }),
});

/** Prepares the governance matrix store document (once per test file). */
export function prepareNotifGovStore() {
  return prepareSlaGovernanceStore({ accounts: Object.values(NOTIF_GOV_ACCOUNTS) });
}

function governancePrefix(entityType) {
  if (entityType === 'sla_configuration_request') return 'sla_configuration_request_';
  if (entityType === 'breach_category_change_set') return 'breach_category_change_set_';
  throw new Error(`Not a governance entity type: ${entityType}.`);
}

/**
 * Starts a governance server with the real NOTIF on a copy of a document.
 * @param {{ document: object, accounts?: object, clockIso?: string }} opts
 */
export async function startNotifGovServer({ document, accounts = NOTIF_GOV_ACCOUNTS, clockIso = GOV_START_ISO }) {
  const server = await startNotifServer({ document, accounts, clockIso });
  return Object.assign(server, {
    /** The session client of an account (signed in on first use). */
    async client(key) {
      return (await server.signInAs(key)).client;
    },
    /** One committed record, or null. */
    record(collection, id) {
      return server.repo.get(collection, id) ?? null;
    },
    /** The committed calendar record of a program. */
    calendarOf(programCode = 'HAVEN') {
      return server.repo.list('programCalendars', {}).find((r) => r.programCode === programCode) ?? null;
    },
    /** The committed SLA configuration record of a program. */
    slaConfigOf(programCode = 'HAVEN') {
      return server.repo.list('programSlaConfigs', {}).find((r) => r.programCode === programCode) ?? null;
    },
    /** The committed breach categories revision of a program. */
    categoriesRevisionOf(programCode = 'HAVEN') {
      return server.slaConfigOf(programCode)?.breachCategoriesRevision ?? null;
    },
    /** The notifications linking one governance entity whose type is `<prefix><status>`. */
    governanceNotifications(entityType, entityId, status) {
      const type = `${governancePrefix(entityType)}${status}`;
      return server.notifications(entityId).filter((n) => n.type === type);
    },
    /** The ledger rows naming one governance entity whose type is `<prefix><status>`. */
    governanceLedger(entityType, entityId, status) {
      const type = `${governancePrefix(entityType)}${status}`;
      return server.ledger(entityId).filter((r) => r.type === type);
    },
    /** Sets the clock (when given) and runs `sla.activations` once with the manual trigger. */
    async runActivationsAt(iso) {
      if (iso) server.clock.set(iso);
      return server.runner.run(ACTIVATIONS_JOB, { kind: 'manual' });
    },
  });
}

/**
 * Reads the committed store of a running governance server, closes it,
 * applies `edit(document, { atIso })` and starts a new one at `clockIso`
 * (default one hour later; it must be later than every instant the old
 * server used). `atIso` is halfway between the two clocks.
 */
export async function restartNotifGovServer(server, { edit, clockIso, accounts = server.accounts } = {}) {
  const oldMs = server.clock.nowMs();
  const nextIso = clockIso ?? new Date(oldMs + HOUR_MS).toISOString();
  if (Date.parse(nextIso) <= oldMs) throw new Error(`restartNotifGovServer: ${nextIso} is not later than ${server.clock.nowIso()}.`);
  const document = await server.readStore();
  await server.close();
  const atIso = new Date(Math.floor((oldMs + Date.parse(nextIso)) / 2)).toISOString();
  if (edit) await edit(document, { atIso });
  return startNotifGovServer({ document, accounts, clockIso: nextIso });
}

/**
 * Marks a stored user inactive in a store document, with the deactivation
 * record IAM keeps (`{ atIso, byUserId, reason }`) and a bumped envelope.
 */
export function deactivateStoredUser(document, userId, { atIso, byUserId }) {
  const user = (document.users ?? []).find((u) => u.id === userId);
  if (!user) throw new Error(`No stored user ${userId}.`);
  Object.assign(user, {
    status: 'inactive',
    deactivation: { atIso, byUserId, reason: 'Moved to another team.' },
    version: (user.version ?? 1) + 1,
    updatedAtIso: atIso,
    updatedByUserId: byUserId,
  });
  return user;
}

// ---------------------------------------------------------------------------
// Recurrence

/** The QAS and QA Lead who create and validate evaluations per program (as in recur-case-states.js). */
const PROGRAM_STAFF = Object.freeze({
  HAVEN: Object.freeze({ qas: 'qas', qaLead: 'qaLead' }),
  OTHER: Object.freeze({ qas: 'outsider', qaLead: 'qaLeadOther' }),
});

const DEFAULT_FLAG = Object.freeze({ HAVEN: 'RF-03', OTHER: 'RF-09' });

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/**
 * Starts the recurrence matrix server (real EVAL, RECUR and NOTIF) on a copy
 * of the prepared case store.
 * @param {{ clockIso?: string }} [opts]
 */
export async function startNotifCaseServer({ clockIso = CASE_START_ISO } = {}) {
  const { document, fixture } = await prepareCaseStore();
  const accounts = Object.values(RECUR_ACCOUNTS);
  const store = structuredClone(document);
  for (const name of NOTIF_COLLECTIONS) {
    if (!Array.isArray(store[name])) store[name] = [];
  }
  const clock = createManualClock(clockIso);
  // The stub only satisfies startTestServer's handle; the assembled NOTIF is the real one.
  const unusedStub = createStubNotify();
  const server = await startTestServer({
    components: [
      dataComponent,
      createIamComponent({ env: iamTestEnv() }),
      mdataComponent,
      slaComponent,
      evalComponent,
      recurComponent,
      notifComponent,
    ],
    notify: unusedStub,
    clock,
    store,
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
  });

  const sessions = new Map();
  const configs = new Map();
  const calls = new Map();
  let callNumber = 0;

  async function as(key) {
    if (!sessions.has(key)) {
      const account = RECUR_ACCOUNTS[key];
      if (!account) throw new Error(`No test account with key ${key}.`);
      const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
      sessions.set(key, result.client);
    }
    return sessions.get(key);
  }

  function tick(ms = 1000) {
    server.clock.advance(ms);
  }

  function careNavigatorId(key) {
    const careNavigator = fixture.careNavigators[key];
    if (!careNavigator) throw new Error(`No Care Navigator with key ${key} in the fixture.`);
    return careNavigator.id;
  }

  async function draftConfig(client, programCode) {
    if (!configs.has(programCode)) {
      configs.set(programCode, dataOf(await client.query('programs', 'draftConfig', { programCode }), 200, `Draft configuration of ${programCode}`));
    }
    return configs.get(programCode);
  }

  function nextCall() {
    callNumber += 1;
    const hour = 9 + Math.floor(callNumber / 60);
    const minute = callNumber % 60;
    return {
      mrn: `TEST-${String(830000 + callNumber)}`,
      encounterLocal: `2026-10-01T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    };
  }

  const handle = {
    ...server,
    fixture,
    accounts: RECUR_ACCOUNTS,
    tick,
    careNavigatorId,
    as,

    // ---- Store reads (committed snapshot) ----

    evaluation(id) {
      return server.repo.get('evaluations', id) ?? undefined;
    },
    stored(caseId) {
      return server.repo.get('recurrenceCases', caseId) ?? undefined;
    },
    cases() {
      return server.repo.list('recurrenceCases', {});
    },
    identityKey(careNavigator, flagCode, programCode = 'HAVEN') {
      return `${programCode}|${careNavigatorId(careNavigator)}|${flagCode}`;
    },
    caseFor(careNavigator, flagCode, programCode = 'HAVEN') {
      const key = handle.identityKey(careNavigator, flagCode, programCode);
      return server.repo.list('recurrenceCases', {}).find((c) => c.identityKey === key);
    },
    defaultPolicy() {
      return server.repo.list('recurrencePolicies', {}).find((p) => p.programCode === null);
    },
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    auditEventsFor(entityId) {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityId === entityId);
    },

    // ---- NOTIF reads (committed snapshot) ----

    /** Every notification, optionally only those linking one entity. */
    notifications(entityId = null) {
      const rows = server.repo.list('notifications', {});
      return entityId ? rows.filter((n) => n.link?.entityId === entityId) : rows;
    },
    /** Every ledger row, optionally only those naming one entity. */
    ledger(entityId = null) {
      const rows = server.repo.list('notificationLedger', {});
      return entityId ? rows.filter((r) => r.entityId === entityId) : rows;
    },
    /** The notifications of one type linking a recurrence case. */
    caseNotifications(caseId, type) {
      return handle.notifications(caseId).filter((n) => n.type === type);
    },
    /** The ledger rows of one type naming a recurrence case. */
    caseLedger(caseId, type) {
      return handle.ledger(caseId).filter((r) => r.type === type);
    },

    // ---- Evaluation steps ----

    async submitEvaluation({ careNavigator = 'avery', flags, programCode = 'HAVEN' } = {}) {
      tick();
      const flagCodes = flags ?? [DEFAULT_FLAG[programCode]];
      const client = await as(PROGRAM_STAFF[programCode].qas);
      const config = await draftConfig(client, programCode);
      const call = nextCall();
      const content = {
        careNavigatorId: careNavigatorId(careNavigator),
        mrn: call.mrn,
        encounterTypeId: config.encounterTypes[0].encounterTypeId,
        encounterLocal: call.encounterLocal,
        results: Object.fromEntries(config.rubrics.map((r) => [r.code, { rating: 5 }])),
        flags: Object.fromEntries(flagCodes.map((code) => [code, { evidenceTimestamp: '02:15', comment: `The recording shows ${code} at 02:15.` }])),
        overallComment: 'A clear call with one flagged behavior.',
      };
      const body = { programCode, submit: true, configRevision: config.configRevision, content };
      const created = dataOf(await client.create('evaluations', body), 201, `Submitting an evaluation of ${careNavigator} with ${flagCodes.join(', ')}`);
      calls.set(created.id, call);
      return created.id;
    },

    async validate(evaluationId, { as: key } = {}) {
      tick();
      const record = handle.evaluation(evaluationId);
      const client = await as(key ?? PROGRAM_STAFF[record.programCode].qaLead);
      dataOf(
        await client.action('evaluations', evaluationId, 'closeNotEscalated', { baseVersion: record.version, comment: VALIDATION_COMMENT }),
        200,
        `Validating ${evaluationId}`,
      );
      return evaluationId;
    },

    async countedEvaluation(opts = {}) {
      return handle.validate(await handle.submitEvaluation(opts));
    },

    async reopenToRework(evaluationId) {
      tick();
      const record = handle.evaluation(evaluationId);
      const client = await as('admin');
      dataOf(
        await client.action('evaluations', evaluationId, 'adminReopen', { baseVersion: record.version, destination: 'qas_rework', reason: REOPEN_REASON }),
        200,
        `Reopening ${evaluationId} to QAS Rework`,
      );
      return evaluationId;
    },

    // ---- Recurrence case actions ----

    async caseAction(key, caseId, name, fields = {}, { baseVersion } = {}) {
      tick();
      const client = await as(key);
      const version = baseVersion ?? handle.stored(caseId)?.version ?? 1;
      return client.action('recurrenceCases', caseId, name, { baseVersion: version, ...fields });
    },

    async mustAct(key, caseId, name, fields = {}) {
      const res = await handle.caseAction(key, caseId, name, fields);
      if (res.status !== 200) throw new Error(`${name} on ${caseId} as ${key} answered ${res.status}: ${res.text}`);
      return handle.stored(caseId);
    },

    // ---- Jobs ----

    /** Runs `recurrence.reconcile` through the runner with a trigger; resolves to the run record. */
    runReconcile(trigger = { kind: 'manual' }) {
      return server.runner.run(RECONCILE_JOB, trigger);
    },

    /** The committed store file, parsed. */
    readDocument() {
      return readStoreFile(server.dataPath);
    },
  };
  return handle;
}
