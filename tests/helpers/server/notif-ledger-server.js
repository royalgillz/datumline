// In-process server with the real NOTIF component for the deduplication,
// ledger and stale guard tests of sub-slice 2g, area A4
// (tests/server/notifications/dedup-ledger.test.js and
// tests/server/notifications/stale-guard.test.js).
//
// prepareNotifLedgerStore builds one store document through
// prepareSlaScanStore (sla-scan-store.js): the programs HAVEN and OTHER are
// created and activated through the real MDATA API, so each holds the stored
// default calendar (America/New_York, 09:00 to 18:00, Monday to Friday) and
// SLA configuration, and the evaluations below are made by the real SLA
// lifecycle functions with that calendar. Ownership entries that no
// lifecycle function of sub-slice 2d makes (a replaced owner) come from
// sla-owner-fixtures.js. Scenario evaluations (`built`):
//   - draftA: a HAVEN draft whose `qas_submission` (opened by the QAS's first
//     save at SCAN_OPEN_ISO) is owned by the `qas` account;
//   - routineB: a HAVEN evaluation in `qa_lead_review` (QA Lead pool owner)
//     with effective severity `meets_standard`;
//   - orphanC: an OTHER draft whose `qas_submission` owner, `otherFormerQas`,
//     is stored inactive, in a program with no QA Lead;
//   - reviewD: a HAVEN evaluation in `qa_lead_review` (severity `high`)
//     whose `qas_submission` is closed;
//   - deletedE: a soft-deleted HAVEN draft whose `qas_submission` was
//     withdrawn (`draft_deleted`) on time;
//   - replacedF: a HAVEN draft whose `qas_submission` owner entry for `qas`
//     was replaced by an entry for `qas2`, with an open missing-owner
//     episode still stored for the replaced entry;
//   - endedG: a HAVEN evaluation in `qa_lead_review` (severity `high`) whose
//     current pool entry has an ended episode (`owner_valid`);
//   - poolH: an OTHER evaluation in `qa_lead_review` whose pool entry has no
//     eligible member and an open episode started at attempt open.
//
// startNotifServer starts a server on a copy of a document with the data
// component, the real IAM, MDATA and SLA components, the real NOTIF
// component (server/components/notif.js, exporting `register(platform)`;
// data-platform design, Component registration), the stub EVAL sibling of
// iam-test-server.js (the `evaluations` collection with a loose schema), a
// manual clock, scheduling off and the credentials file of the accounts.
// reloadNotifServer reads the committed store file of a running server,
// closes it and starts a new server on that file at a later clock; the
// seeded ULID randomness restarts with each server, so the new clock must be
// later than every instant the old server used.
//
// Assumptions where no design fixes the detail:
//   - NOTIF registers exactly the collections `notifications`,
//     `notificationLedger` and `outbox` (notifications design, Data Model);
//     the prepared document gets an empty array for each;
//   - NOTIF needs no sibling beyond DATA, IAM, MDATA and SLA for SLA
//     request types (it reads evaluations through `tx`); if it uses another
//     provided name, startup names the missing provider and this assembly
//     gains an explicit stub for it;
//   - a request queued in a transaction run under the job actor
//     `{ system: true, jobName: "sla.scan" }` with `source: "job"` stands for
//     one `sla.scan` run sending it (data-platform design, Module contracts).
//
// Test data only: every name and email below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerNotif } from '../../../server/components/notif.js';

import { createStubNotify } from './fixture-component.js';
import { createStubEval, credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { currentEntryOf, prepareSlaScanStore, SCAN_OPEN_ISO, withStatus } from './sla-scan-store.js';
import { userOwner as replacementOwner } from './sla-owner-fixtures.js';
import { signIn } from './session-client.js';
import { openEventStream } from './sse-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** The real NOTIF component as an assembly entry. */
export const notifComponent = Object.freeze({ key: 'notif', register: registerNotif });

/** The collections NOTIF registers (notifications design, Data Model). */
export const NOTIF_COLLECTIONS = Object.freeze(['notifications', 'notificationLedger', 'outbox']);

/** Thursday 2026-10-08, 12:00 in New York: past every threshold of the stored attempts. */
export const NOTIF_A4_CLOCK_ISO = '2026-10-08T16:00:00.000Z';

/** One hour later than NOTIF_A4_CLOCK_ISO, for a reload. */
export const NOTIF_A4_RELOAD_ISO = '2026-10-08T17:00:00.000Z';

/** Monday 2026-10-05, 15:00 in New York: after the Due Soon of a 9-hour stage opened at SCAN_OPEN_ISO, before its deadline. */
export const NOTIF_A4_DUE_SOON_ISO = '2026-10-05T19:00:00.000Z';

/** Instants the scenario builders use (all before every server clock). */
export const REPLACED_AT_ISO = '2026-10-05T15:00:00.000Z';
export const EPISODE_SINCE_ISO = '2026-10-05T14:30:00.000Z';
export const EPISODE_ENDED_ISO = '2026-10-05T16:00:00.000Z';
export const DELETED_AT_ISO = '2026-10-05T15:00:00.000Z';

/** The job actor of `sla.scan` transactions. */
export const SCAN_ACTOR = Object.freeze({ system: true, jobName: 'sla.scan' });

/** The job actor of `system` transactions a test runs (no job). */
const SYSTEM_ACTOR = Object.freeze({ system: true, jobName: null });

/** `NLG-<ULID>`. */
export const LEDGER_ID_RE = /^NLG-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** `NOTIF-<ULID>`. */
export const NOTIFICATION_ID_RE = /^NOTIF-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const EXTRA_USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount({ key, n, name, role, programCodes, status = 'active' }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, EXTRA_USERS_MS)}`,
    name,
    email: `${key.replace(/([A-Z])/g, '.$1').toLowerCase()}@test.local`,
    role,
    programCodes: Object.freeze([...programCodes]),
    status,
    hasPassword: true,
  });
}

const QAS2 = extraAccount({ key: 'qas2', n: 81, name: 'Test Second QAS', role: 'qas', programCodes: ['HAVEN'] });
const OTHER_FORMER_QAS = extraAccount({ key: 'otherFormerQas', n: 82, name: 'Test Former Other QAS', role: 'qas', programCodes: ['OTHER'] });

/**
 * The stored accounts: the IAM test accounts (admin; qas, qaLead,
 * opsPersonnel, opsLead, director in HAVEN; outsider, a QAS in OTHER; multi,
 * an Ops Lead in HAVEN and OTHER; inactive; unset), `qas2` (a second HAVEN
 * QAS) and `otherFormerQas` (an OTHER QAS, stored inactive). No QA Lead
 * holds OTHER.
 */
export const NOTIF_A4_ACCOUNTS = Object.freeze({
  ...IAM_TEST_ACCOUNTS,
  qas2: QAS2,
  otherFormerQas: withStatus(OTHER_FORMER_QAS, 'inactive'),
});

/** The directory the lifecycle functions see while the attempts are built (otherFormerQas still active). */
const BUILD_DIRECTORY_ACCOUNTS = Object.freeze([
  ...Object.values(IAM_TEST_ACCOUNTS),
  QAS2,
  OTHER_FORMER_QAS,
]);

function withAuthor(evaluation, account) {
  return { ...evaluation, qasUserId: account.id };
}

/**
 * Prepares the store document of the A4 scenarios.
 * @returns {Promise<{ document: object, built: Record<string, object> }>}
 */
export async function prepareNotifLedgerStore() {
  const qas = NOTIF_A4_ACCOUNTS.qas;
  const qaLead = NOTIF_A4_ACCOUNTS.qaLead;
  const admin = NOTIF_A4_ACCOUNTS.admin;
  const outsider = NOTIF_A4_ACCOUNTS.outsider;

  const { document, built } = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'OTHER', name: 'Other Program' },
    ],
    accounts: Object.values(NOTIF_A4_ACCOUNTS),
    directoryAccounts: BUILD_DIRECTORY_ACCOUNTS,
    build(ctx) {
      const draftA = ctx.add(withAuthor(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: qas.id }), qas));

      const routineB = ctx.add(
        withAuthor(ctx.submittedForReview({ programCode: 'HAVEN', qasUserId: qas.id, severity: 'meets_standard' }), qas),
      );

      const orphanC = ctx.add(
        withAuthor(ctx.draftWithSubmission({ programCode: 'OTHER', qasUserId: OTHER_FORMER_QAS.id }), OTHER_FORMER_QAS),
      );

      const reviewD = ctx.add(withAuthor(ctx.submittedForReview({ programCode: 'HAVEN', qasUserId: qas.id, severity: 'high' }), qas));

      const draftE = withAuthor(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: qas.id }), qas);
      const withdrawnE = ctx.withdraw(draftE, { atIso: DELETED_AT_ISO, closureReason: 'draft_deleted', actorUserId: admin.id, breach: null });
      const deletedE = ctx.add({
        ...withdrawnE,
        deleted: { atIso: DELETED_AT_ISO, byUserId: admin.id, reason: 'Duplicate draft entered by mistake.' },
      });

      const draftF = withAuthor(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: qas.id }), qas);
      const attemptF = draftF.slaAttempts[0];
      const replacedEntry = currentEntryOf(attemptF);
      const newEntry = replacementOwner(QAS2, { assignedAtIso: REPLACED_AT_ISO, reason: 'reassigned', assignedByUserId: qaLead.id });
      const replacedF = ctx.add({
        ...draftF,
        assignedQasUserId: QAS2.id,
        slaAttempts: [
          {
            ...attemptF,
            ownershipHistory: [{ ...replacedEntry, releasedAtIso: REPLACED_AT_ISO }, newEntry],
          },
        ],
      });
      const episodeF = ctx.episode({
        evaluation: replacedF,
        attempt: replacedF.slaAttempts[0],
        ownershipEntryId: replacedEntry.id,
        missingOwnerSinceIso: EPISODE_SINCE_ISO,
        startedBy: 'scan',
        reasonAtStart: 'user_inactive',
      });

      const endedG = ctx.add(withAuthor(ctx.submittedForReview({ programCode: 'HAVEN', qasUserId: qas.id, severity: 'high' }), qas));
      const reviewG = ctx.openAttemptOf(endedG);
      const episodeG = ctx.episode({
        evaluation: endedG,
        attempt: reviewG,
        ownershipEntryId: currentEntryOf(reviewG).id,
        missingOwnerSinceIso: SCAN_OPEN_ISO,
        startedBy: 'attempt_open',
        reasonAtStart: 'pool_empty',
        endedAtIso: EPISODE_ENDED_ISO,
        endReason: 'owner_valid',
      });

      const poolH = ctx.add(withAuthor(ctx.submittedForReview({ programCode: 'OTHER', qasUserId: outsider.id, severity: 'high' }), outsider));
      const reviewH = ctx.openAttemptOf(poolH);
      const episodeH = ctx.episode({
        evaluation: poolH,
        attempt: reviewH,
        ownershipEntryId: currentEntryOf(reviewH).id,
        missingOwnerSinceIso: SCAN_OPEN_ISO,
        startedBy: 'attempt_open',
        reasonAtStart: 'pool_empty',
      });

      // reviewD's closed qas_submission attempt with a stored (ended) missing-owner episode on its last entry.
      const closedD = reviewD.slaAttempts[0];
      const closedEntryD = closedD.ownershipHistory.at(-1);
      const episodeD = ctx.episode({
        evaluation: reviewD,
        attempt: closedD,
        ownershipEntryId: closedEntryD.id,
        missingOwnerSinceIso: closedD.startedAtIso,
        startedBy: 'scan',
        reasonAtStart: 'user_inactive',
        endedAtIso: closedD.closedAtIso,
        endReason: 'superseded',
      });

      // A draft whose replaced ownership entry also has an ended episode.
      const draftI = withAuthor(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: qas.id }), qas);
      const attemptI = draftI.slaAttempts[0];
      const replacedEntryI = currentEntryOf(attemptI);
      const replacedI = ctx.add({
        ...draftI,
        assignedQasUserId: QAS2.id,
        slaAttempts: [
          {
            ...attemptI,
            ownershipHistory: [
              { ...replacedEntryI, releasedAtIso: REPLACED_AT_ISO },
              replacementOwner(QAS2, { assignedAtIso: REPLACED_AT_ISO, reason: 'reassigned', assignedByUserId: qaLead.id }),
            ],
          },
        ],
      });
      const episodeI = ctx.episode({
        evaluation: replacedI,
        attempt: replacedI.slaAttempts[0],
        ownershipEntryId: replacedEntryI.id,
        missingOwnerSinceIso: EPISODE_SINCE_ISO,
        startedBy: 'scan',
        reasonAtStart: 'user_inactive',
        endedAtIso: REPLACED_AT_ISO,
        endReason: 'superseded',
      });

      return {
        draftA,
        routineB,
        orphanC,
        reviewD,
        deletedE,
        replacedF,
        replacedEntryF: replacedEntry,
        newEntryF: newEntry,
        episodeF,
        endedG,
        episodeG,
        poolH,
        episodeH,
        closedEntryD,
        episodeD,
        replacedI,
        replacedEntryI,
        episodeI,
      };
    },
  });
  return { document, built };
}

/**
 * A copy of a prepared document that keeps only the named evaluations and
 * their `slaOwnerEpisodes` records (so an `sla.scan` run sees nothing else).
 */
export function documentWithOnly(document, evaluations) {
  const ids = new Set(evaluations.map((e) => (typeof e === 'string' ? e : e.id)));
  const copy = structuredClone(document);
  copy.evaluations = (copy.evaluations ?? []).filter((e) => ids.has(e.id));
  copy.slaOwnerEpisodes = (copy.slaOwnerEpisodes ?? []).filter((e) => ids.has(e.evaluationId));
  return copy;
}

function withNotifCollections(document) {
  const store = structuredClone(document);
  for (const name of NOTIF_COLLECTIONS) {
    if (!Array.isArray(store[name])) store[name] = [];
  }
  return store;
}

let requestSeq = 0;

/**
 * Starts a server on a copy of a document.
 * @param {{ document: object, accounts?: object, clockIso?: string }} opts
 */
export async function startNotifServer({ document, accounts = NOTIF_A4_ACCOUNTS, clockIso = NOTIF_A4_CLOCK_ISO }) {
  const accountList = Object.values(accounts);
  const clock = createManualClock(clockIso);
  // The stub only satisfies startTestServer's handle; the assembled NOTIF is the real one.
  const unusedStub = createStubNotify();
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    notifComponent,
    createStubEval(),
  ];
  const server = await startTestServer({
    components,
    notify: unusedStub,
    clock,
    store: withNotifCollections(document),
    siblingFiles: { 'credentials.json': credentialsDocument(accountList) },
  });

  const commits = [];
  server.repo.onCommit((event) => {
    commits.push({
      storeRev: event.storeRev,
      source: event.source,
      jobName: event.jobName ?? null,
      requestId: event.requestId ?? null,
      collections: (event.changes ?? []).map((c) => c.collection),
    });
  });

  const streams = [];
  const sessions = new Map();

  const handle = {
    ...server,
    accounts,
    commits,

    /** Signs in an account by key (once per server); resolves to `{ cookie, client, account }`. */
    async signInAs(key) {
      if (sessions.has(key)) return sessions.get(key);
      const account = accounts[key];
      if (!account) throw new Error(`No test account with key ${key}.`);
      const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
      const session = { cookie: result.cookie, client: result.client, account };
      sessions.set(key, session);
      return session;
    },

    /** Opens GET /api/events for a signed-in account. */
    async openStream(key) {
      const session = await handle.signInAs(key);
      const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(session.account.id)}`;
      const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
      if (stream.response.status !== 200) throw new Error(`The event stream for ${key} answered ${stream.response.status}.`);
      streams.push(stream);
      return stream;
    },

    /**
     * One `sla.scan` job transaction that queues the given requests;
     * resolves to `{ value, commit }` (commit null when nothing was written).
     */
    scanTx(requests) {
      return server.repo.transact(
        async (tx) => {
          await tx.requestNotifications(requests);
        },
        { actor: SCAN_ACTOR, source: 'job' },
      );
    },

    /**
     * One user transaction (the given account's session-less Actor) that
     * queues the given requests under request ID `requestId`.
     */
    userTx(account, requests, requestId = `req-notif-a4-${++requestSeq}`) {
      return server.repo.transact(
        async (tx) => {
          await tx.requestNotifications(requests);
        },
        { actor: actorOf(account), source: 'user', requestId },
      );
    },

    /** Runs `work(tx)` in a `system` transaction (no job). */
    systemTx(work) {
      return server.repo.transact(work, { actor: SYSTEM_ACTOR, source: 'system' });
    },

    /**
     * Tries to change a stored ledger row: `tx.update` of the row with
     * `changes` merged in, in a `system` transaction. Resolves to the error
     * the transaction rejects with, or null when it committed.
     */
    async editLedger(id, changes) {
      try {
        await handle.systemTx(async (tx) => {
          const current = await tx.get('notificationLedger', id);
          await tx.update('notificationLedger', id, { ...structuredClone(current), ...changes });
        });
      } catch (error) {
        return error;
      }
      return null;
    },

    /** Every ledger row in the committed store, optionally only those naming one entity. */
    ledger(entityId = null) {
      const rows = server.repo.list('notificationLedger', {});
      return entityId ? rows.filter((r) => r.entityId === entityId) : rows;
    },

    /** Every notification in the committed store, optionally only those linking one entity. */
    notifications(entityId = null) {
      const rows = server.repo.list('notifications', {});
      return entityId ? rows.filter((n) => n.link?.entityId === entityId) : rows;
    },

    /** Runs `sla.scan` once with the manual trigger at `iso` (when given); resolves to the run record. */
    async runScanAt(iso) {
      if (iso) server.clock.set(iso);
      return server.runner.run('sla.scan', { kind: 'manual' });
    },

    /** The store file as it is on disk now (read before close, which removes the directory). */
    readStore() {
      return readStoreFile(server.dataPath);
    },

    async close() {
      for (const stream of streams.splice(0)) stream.close();
      await server.close();
    },
  };
  return handle;
}

/**
 * Closes a running server and starts a new one on its committed store file
 * at `clockIso` (later than every instant the old server used).
 * @param {Awaited<ReturnType<typeof startNotifServer>>} server
 * @param {{ clockIso?: string }} [opts]
 */
export async function reloadNotifServer(server, { clockIso = NOTIF_A4_RELOAD_ISO } = {}) {
  const document = await server.readStore();
  const accounts = server.accounts;
  await server.close();
  return startNotifServer({ document, accounts, clockIso });
}

/** IAM's session-less Actor shape for an account (as buildActor returns it for a seed or job-free caller). */
function actorOf(account) {
  return {
    userId: account.id,
    role: account.role,
    programCodes: new Set(account.programCodes),
    isAdministrator: account.role === 'administrator',
    capabilities: new Set(),
    sessionId: null,
    provider: null,
  };
}
