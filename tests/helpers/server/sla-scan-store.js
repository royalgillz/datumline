// Store setup and in-process server for the `sla.scan` job tests
// (sub-slice 2d, tests/server/sla/scan-registration.test.js and
// tests/api/sla/scan-*.test.js).
//
// prepareSlaScanStore builds a store document in three steps:
//   1. a first server (startMasterDataServer with the stub EVAL sibling,
//      which registers `evaluations`) creates each program through the real
//      MDATA API create, so SLA's initializeProgramSla gives it its calendar,
//      SLA configuration and default breach categories; programs are
//      activated unless `active: false` (a program stays Inactive after
//      create, master-data design, Program lifecycle);
//   2. its committed store file is read and the `users` collection is set to
//      the test accounts (storedUserRecord), now that their programs exist;
//   3. `build(context)` adds evaluation records whose SLA attempts are made by
//      the real lifecycle functions of src/domain/sla.js (openAttempt,
//      closeOpenAttempt, withdrawOpenAttempt), with the stored program
//      calendar and SLA configuration, and any stored `slaOwnerEpisodes`.
//
// startSlaScanServer then starts a server on a copy of the document with the
// data component, the real IAM, MDATA and SLA components, the stub NOTIF
// sibling and the stub EVAL sibling, a manual clock at the given instant,
// scheduling off unless `jobsEnabled` is set, and no session unless
// `signInAs` names an account. `runScanAt(iso)` moves the clock and runs
// `runner.run('sla.scan', { kind: 'manual' })` (data-platform design, Test
// seams, Jobs), returning the notification requests the scan's own job
// transactions sent to NOTIF (stub calls with `source: "job"` and
// `jobName: "sla.scan"`; the runner's own recheck after a first success runs
// with `source: "system"` and is left out).
//
// Assumptions where no design fixes the detail:
//   - the `directory` argument of the SLA domain functions is an array of
//     user directory entries `{ id, name, role, status, programCodes }`
//     (identity-access design, User Directory);
//   - an evaluation record holds `slaAttempts` (SLA design, SLA Attempt
//     Model) beside the EVAL fields the stub EVAL schema requires (`status`,
//     `programCode`, `deleted`); the lifecycle functions never set `status`,
//     which the builders set as EVAL's action would;
//   - attempt and ownership entry IDs come from the caller (`ATT-<ULID>`,
//     `OWN-<ULID>`), with a ULID time part one hour before the scan instants,
//     so no server-allocated ID can repeat one.
//
// Test data only: every name and email below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003, DATA-SEAM-009

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { closeOpenAttempt, openAttempt, openAttemptOf, withdrawOpenAttempt } from '../../../src/domain/sla.js';

import { createStubNotify } from './fixture-component.js';
import { createStubEval, credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv, storedUserRecord } from './iam-test-server.js';
import { activateProgram, createProgram, createRubric, prepareMasterDataStore } from './mdata-store-setup.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { readStoreFile } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** When the stored attempts open: Monday 2026-10-05, 10:00 in New York (the first server's clock). */
export const SCAN_OPEN_ISO = '2026-10-05T14:00:00.000Z';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');
const BUILD_MS = Date.parse('2026-10-05T13:00:00.000Z');

function extraAccount({ key, n, name, role, programCodes, status = 'active' }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, USERS_MS)}`,
    name,
    email: `${key.replace(/([A-Z])/g, '.$1').toLowerCase()}@test.local`,
    role,
    programCodes: Object.freeze([...programCodes]),
    status,
    hasPassword: true,
  });
}

/**
 * The accounts the scan tests store: the IAM test accounts plus fictional
 * accounts for the programs ARCH (Inactive) and OTHER.
 */
export const SCAN_ACCOUNTS = Object.freeze({
  admin: IAM_TEST_ACCOUNTS.admin,
  qas: IAM_TEST_ACCOUNTS.qas,
  qaLead: IAM_TEST_ACCOUNTS.qaLead,
  outsider: IAM_TEST_ACCOUNTS.outsider,
  archQas: extraAccount({ key: 'archQas', n: 41, name: 'Test Archive QAS', role: 'qas', programCodes: ['ARCH'] }),
  otherQaLead: extraAccount({ key: 'otherQaLead', n: 42, name: 'Test Other QA Lead', role: 'qa_lead', programCodes: ['OTHER'] }),
  havenQas2: extraAccount({ key: 'havenQas2', n: 43, name: 'Test Second QAS', role: 'qas', programCodes: ['HAVEN'] }),
});

/** An account with another status (storedUserRecord adds the deactivation record for `inactive`). */
export function withStatus(account, status) {
  return Object.freeze({ ...account, status });
}

/** The user directory entries of the given accounts. */
export function directoryOf(accounts) {
  return accounts.map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes: [...programCodes] }));
}

/** A `user` owner the system chose (the default owner). */
export function userOwner(ownerUserId) {
  return { ownerKind: 'user', ownerUserId, chosen: false };
}

/** The QA Lead role pool owner. */
export const QA_LEAD_POOL = Object.freeze({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

/** The current ownership entry of an attempt (the one with releasedAtIso null). */
export function currentEntryOf(attempt) {
  return attempt.ownershipHistory.find((entry) => entry.releasedAtIso === null) ?? null;
}

/** The expected threshold request (SLA design, Events emitted to NOTIF). */
export function thresholdRequest(type, evaluation, attempt) {
  return {
    kind: 'notify',
    type,
    entity: { entityType: 'evaluation', entityId: evaluation.id },
    programCode: evaluation.programCode,
    occurrenceRef: attempt.chainRootAttemptId,
    actorUserId: null,
    causedByUserId: null,
    context: { attemptId: attempt.id },
  };
}

/** The expected sla_missing_owner request for an ownership entry and episode marker. */
export function missingOwnerRequest(evaluation, attempt, ownershipEntryId, missingOwnerSinceIso) {
  return {
    kind: 'notify',
    type: 'sla_missing_owner',
    entity: { entityType: 'evaluation', entityId: evaluation.id },
    programCode: evaluation.programCode,
    occurrenceRef: `${attempt.id}#${ownershipEntryId}#${missingOwnerSinceIso}`,
    actorUserId: null,
    causedByUserId: null,
    context: { attemptId: attempt.id, ownershipEntryId },
  };
}

/** The expected recheck request for an evaluation. */
export function recheckRequest(evaluation) {
  return { kind: 'recheck', entity: { entityType: 'evaluation', entityId: evaluation.id } };
}

/** The requests naming one evaluation, sorted by kind and type. */
export function requestsFor(requests, evaluationOrId) {
  const id = typeof evaluationOrId === 'string' ? evaluationOrId : evaluationOrId.id;
  return requests
    .filter((r) => r?.entity?.entityType === 'evaluation' && r.entity.entityId === id)
    .sort((a, b) => `${a.kind}:${a.type ?? ''}`.localeCompare(`${b.kind}:${b.type ?? ''}`));
}

/** Every request sorted by entity ID, then kind and type, for whole-run comparisons. */
export function sortedRequests(requests) {
  return [...requests].sort((a, b) =>
    `${a?.entity?.entityId ?? ''}|${a.kind}|${a.type ?? ''}`.localeCompare(`${b?.entity?.entityId ?? ''}|${b.kind}|${b.type ?? ''}`),
  );
}

function byProgram(records) {
  return Object.fromEntries((records ?? []).map((r) => [r.programCode, r]));
}

function createBuildContext(document, directoryAccounts) {
  const calendars = byProgram(document.programCalendars);
  const slaConfigs = byProgram(document.programSlaConfigs);
  const categories = (document.breachCategories ?? []).filter((c) => c.active);
  const directory = directoryOf(directoryAccounts);
  const evaluations = [];
  const episodes = [];
  let idSeq = 0;
  let lastNumber = document.sequences?.evaluation?.lastNumber ?? 1000;

  function nextId(prefix) {
    idSeq += 1;
    return `${prefix}-${testUlid(500 + idSeq, BUILD_MS)}`;
  }

  function calendarFor(programCode) {
    const calendar = calendars[programCode];
    if (!calendar) throw new Error(`No program calendar for ${programCode} in the prepared store.`);
    return calendar;
  }

  function slaConfigFor(programCode) {
    const config = slaConfigs[programCode];
    if (!config) throw new Error(`No SLA configuration for ${programCode} in the prepared store.`);
    return config;
  }

  const context = {
    calendars,
    slaConfigs,
    directory,
    evaluations,
    episodes,
    nextId,

    /** A new evaluation record (not yet stored) with the next EV-<n> ID and no attempt. */
    newEvaluation({ programCode, status = 'draft', atIso = SCAN_OPEN_ISO, qasUserId = null }) {
      lastNumber += 1;
      return {
        id: `EV-${lastNumber}`,
        version: 1,
        createdAtIso: atIso,
        createdByUserId: qasUserId,
        updatedAtIso: atIso,
        updatedByUserId: qasUserId,
        deleted: null,
        status,
        programCode,
        assignedQasUserId: qasUserId,
        assignedOpsUserId: null,
        opsAssigneeUserIds: [],
        slaAttempts: [],
      };
    },

    /** openAttempt with the program's stored calendar and SLA configuration. */
    open(evaluation, { stageType, owner, atIso = SCAN_OPEN_ISO, startBasis, effectiveSeverity = null }) {
      return openAttempt(evaluation, {
        stageType,
        owner,
        atIso,
        startBasis,
        effectiveSeverity,
        calendar: calendarFor(evaluation.programCode),
        slaConfig: slaConfigFor(evaluation.programCode),
        directory,
        ids: { attemptId: nextId('ATT'), ownershipEntryId: nextId('OWN') },
      });
    },

    /** closeOpenAttempt (completed) with the program's active breach categories. */
    close(evaluation, { atIso, closureReason, actorUserId, breach = null }) {
      return closeOpenAttempt(evaluation, {
        atIso,
        closureReason,
        actorUserId,
        breach,
        activeCategories: categories.filter((c) => c.programCode === evaluation.programCode),
      });
    },

    /** withdrawOpenAttempt with the program's active breach categories. */
    withdraw(evaluation, { atIso, closureReason, actorUserId, breach = null }) {
      return withdrawOpenAttempt(evaluation, {
        atIso,
        closureReason,
        actorUserId,
        breach,
        activeCategories: categories.filter((c) => c.programCode === evaluation.programCode),
      });
    },

    /** The evaluation's open attempt (openAttemptOf). */
    openAttemptOf(evaluation) {
      return openAttemptOf(evaluation);
    },

    /** A draft whose first save opened its qas_submission attempt, owned by the saving QAS. */
    draftWithSubmission({ programCode, qasUserId, atIso = SCAN_OPEN_ISO }) {
      const draft = context.newEvaluation({ programCode, status: 'draft', atIso, qasUserId });
      return context.open(draft, { stageType: 'qas_submission', owner: userOwner(qasUserId), atIso, startBasis: 'first_save' });
    },

    /**
     * A submitted evaluation: its qas_submission opened and completed by a
     * direct submit, and its qa_lead_review open with the QA Lead pool owner.
     */
    submittedForReview({ programCode, qasUserId, severity, atIso = SCAN_OPEN_ISO }) {
      let evaluation = context.newEvaluation({ programCode, status: 'submitted', atIso, qasUserId });
      evaluation = context.open(evaluation, { stageType: 'qas_submission', owner: userOwner(qasUserId), atIso, startBasis: 'submit' });
      evaluation = context.close(evaluation, { atIso, closureReason: 'submitted', actorUserId: qasUserId });
      return context.open(evaluation, {
        stageType: 'qa_lead_review',
        owner: QA_LEAD_POOL,
        atIso,
        startBasis: 'transition',
        effectiveSeverity: severity,
      });
    },

    /** Stores an evaluation record and returns it. */
    add(evaluation) {
      evaluations.push(evaluation);
      return evaluation;
    },

    /** Stores an slaOwnerEpisodes record and returns it. */
    episode({ evaluation, attempt, ownershipEntryId, missingOwnerSinceIso, startedBy = 'scan', reasonAtStart, endedAtIso = null, endReason = null }) {
      const record = {
        id: nextId('SOE'),
        version: 1,
        createdAtIso: missingOwnerSinceIso,
        createdByUserId: null,
        updatedAtIso: endedAtIso ?? missingOwnerSinceIso,
        updatedByUserId: null,
        programCode: evaluation.programCode,
        evaluationId: evaluation.id,
        attemptId: attempt.id,
        chainRootAttemptId: attempt.chainRootAttemptId,
        ownershipEntryId,
        missingOwnerSinceIso,
        startedBy,
        reasonAtStart,
        endedAtIso,
        endReason,
      };
      episodes.push(record);
      return record;
    },

    lastEvaluationNumber() {
      return lastNumber;
    },
  };
  return context;
}

/**
 * Prepares a store document for the scan tests.
 * @param {{
 *   programs: { code: string, name: string, active?: boolean }[],
 *   accounts: object[],
 *   directoryAccounts?: object[],
 *   build?: (context: object) => object | Promise<object>,
 * }} opts
 *   accounts: the stored users; directoryAccounts: the directory the lifecycle
 *   functions see while the attempts are built (default: accounts)
 * @returns {Promise<{ document: object, built: object }>}
 */
export async function prepareSlaScanStore({ programs, accounts, directoryAccounts = accounts, build }) {
  const { document } = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()] },
    setup: async (server) => {
      for (const program of programs) {
        const rubric = await createRubric(server.client, { name: `${program.name} overall quality` });
        const created = await createProgram(server.client, {
          programCode: program.code,
          name: program.name,
          rubrics: [{ rubricCode: rubric.code, weight: 100 }],
          encounterTypes: [{ label: 'Inbound call' }],
        });
        if (program.active !== false) await activateProgram(server.client, program.code, created.version);
      }
      return {};
    },
  });

  document.users = accounts.map(storedUserRecord);
  const context = createBuildContext(document, directoryAccounts);
  const built = (build ? await build(context) : null) ?? {};
  document.evaluations = [...(document.evaluations ?? []), ...context.evaluations];
  document.slaOwnerEpisodes = [...(document.slaOwnerEpisodes ?? []), ...context.episodes];
  document.sequences = {
    ...(document.sequences ?? {}),
    evaluation: { ...(document.sequences?.evaluation ?? {}), lastNumber: context.lastEvaluationNumber() },
  };
  return { document, built };
}

/**
 * Starts a server on a copy of a prepared store document.
 * @param {{ document: object, accounts: object[], clockIso: string, jobsEnabled?: boolean, signInAs?: string | null }} opts
 */
export async function startSlaScanServer({ document, accounts, clockIso, jobsEnabled = false, signInAs = null }) {
  const clock = createManualClock(clockIso);
  const notify = createStubNotify();
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    mdataComponent,
    slaComponent,
    notify.component,
    createStubEval(),
  ];
  const server = await startTestServer({
    components,
    notify,
    clock,
    store: structuredClone(document),
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    ...(jobsEnabled ? { config: { jobsEnabled: true } } : {}),
  });

  const commits = [];
  server.repo.onCommit((event) => {
    commits.push({
      storeRev: event.storeRev,
      source: event.source,
      jobName: event.jobName ?? null,
      collections: (event.changes ?? []).map((c) => c.collection),
    });
  });

  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));

  const handle = {
    ...server,
    close: server.close,
    commits,
    accounts: byKey,

    /** Signs in an account by key at the current clock; resolves to its session client. */
    async signInAs(key) {
      const account = byKey[key];
      if (!account) throw new Error(`No test account with key ${key}.`);
      const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
      return result.client;
    },

    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },

    /** Notification calls the scan's own job transactions made, from call index `from`. */
    scanCalls(from = 0) {
      return server.notify.calls.slice(from).filter((c) => c.source === 'job' && c.jobName === 'sla.scan');
    },

    /**
     * Sets the clock to `iso` (when given) and runs sla.scan once with the
     * manual trigger.
     * @returns {Promise<{ record: object, calls: object[], requests: object[], storeRevBefore: number, storeRevAfter: number, commits: object[] }>}
     */
    async runScanAt(iso) {
      if (iso) server.clock.set(iso);
      const callMark = server.notify.calls.length;
      const commitMark = commits.length;
      const storeRevBefore = server.repo.storeRev();
      const record = await server.runner.run('sla.scan', { kind: 'manual' });
      const calls = handle.scanCalls(callMark);
      return {
        record,
        calls,
        requests: calls.flatMap((c) => c.requests),
        storeRevBefore,
        storeRevAfter: server.repo.storeRev(),
        commits: commits.slice(commitMark),
      };
    },

    /** Every record of a collection in the committed store, in stored order. */
    records(collection) {
      return server.repo.list(collection, {});
    },

    /** The slaOwnerEpisodes records of one evaluation. */
    episodesOf(evaluation) {
      return server.repo.list('slaOwnerEpisodes', {}).filter((e) => e.evaluationId === evaluation.id);
    },

    /** The evaluation.sla_breached audit events of one evaluation. */
    breachEventsOf(evaluation) {
      return server.repo
        .list('auditEvents', {})
        .filter((e) => e.action === 'evaluation.sla_breached' && e.entityId === evaluation.id);
    },

    /** store.integrityViolations recorded by sla.scan, from the Administrator health view. */
    scanIntegrityViolations() {
      return server.health.adminView().store.integrityViolations.filter((v) => v.source === 'sla.scan');
    },

    /** The store file as it is on disk now (read before close, which removes the directory). */
    readStore() {
      return readStoreFile(server.dataPath);
    },
  };
  return handle;
}

/**
 * Runs fn with a started scan server and always closes it.
 * @template T
 * @param {Parameters<typeof startSlaScanServer>[0]} opts
 * @param {(server: Awaited<ReturnType<typeof startSlaScanServer>>) => Promise<T>} fn
 */
export async function withSlaScanServer(opts, fn) {
  const server = await startSlaScanServer(opts);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

/** A copy of a store document with its users replaced by the given accounts. */
export function withStoredAccounts(document, accounts) {
  const copy = structuredClone(document);
  copy.users = accounts.map(storedUserRecord);
  return copy;
}
