// Fixtures for the missing-owner episode and breach record tests of
// sub-slice 2d, area A7 (tests/server/sla/owner-episodes.test.js and
// tests/server/sla/breach-record.test.js): evaluation records whose SLA
// attempts are made by the real lifecycle functions of src/domain/sla.js,
// `slaOwnerEpisodes` records, a repository on the memory store with the
// repository-level SLA assembly (data, the stub IAM with permission
// declarations, the real MDATA and SLA components, the stub NOTIF and the
// stand-in EVAL sibling of sla-invariant-server.js), and the user and job
// transaction options the tests run `repo.transact` under.
//
// Shapes follow docs/intent/sla/sla-design.md (SLA Attempt Model, Owner
// model, Missing-owner episodes, Interfaces) and
// docs/intent/data-platform/data-platform-design.md (Repository interface,
// Module contracts: the job actor `{ system: true, jobName }`).
//
// Timing (all instants hand-checked against the HAVEN calendar of
// sla-close-fixtures.js: America/New_York, 09:00 to 18:00, Monday to Friday):
//   - a `qas_submission` opened by a first save at START_ISO (Monday
//     2026-10-05 10:00 local, 14:00Z) has 9 business hours: deadline Tuesday
//     10:00 local (2026-10-06T14:00Z), follow-up Wednesday 10:00 local;
//   - a `qa_lead_review` opened at START_ISO with severity `high` (9 hours)
//     has the same deadline, 2026-10-06T14:00Z.
// The same calendar and SLA configuration serve the OTHER program (a copy
// with `programCode: OTHER`).
//
// Contract choices where no design fixes the detail:
//   - the `directory` argument is IAM's directory projection as an array of
//     `{ id, name, role, status, programCodes }` (sla-close-fixtures.js
//     DIRECTORY: the stub test users, which hold no QA Lead in OTHER and an
//     active QA Lead in HAVEN);
//   - a role-pool owner is `{ ownerKind: 'role_pool', ownerRole: 'qa_lead' }`
//     and a default user owner `{ ownerKind: 'user', ownerUserId, chosen:
//     false }` (SLA design, Owner model).
//
// Test data only: every user is a fictional stub account and no record holds
// PHI.

import { createManualClock } from '../../../server/clock.js';
import { closeOpenAttempt, openAttempt, openAttemptOf } from '../../../src/domain/sla.js';

import { buildStubActor } from './fixture-component.js';
import { TEST_USER } from './record-builders.js';
import { testUlid } from './seeded-random.js';
import { DIRECTORY, PROGRAM_CALENDAR, PROGRAM_SLA_CONFIG } from './sla-close-fixtures.js';
import { slaInvariantComponents, slaInvariantDocument } from './sla-invariant-server.js';
import { buildRepoOnly } from './test-server.js';
import { START_ISO } from './timings.js';

export { DIRECTORY };

/** The ULID time part of fixture-made IDs: two hours before START_ISO, so no server-allocated ID repeats one. */
const FIXTURE_ID_MS = Date.parse('2026-10-05T12:00:00.000Z');

/** A deterministic `ATT-<ULID>`. */
export function fixtureAttemptId(n) {
  return `ATT-${testUlid(700 + n, FIXTURE_ID_MS)}`;
}

/** A deterministic `OWN-<ULID>`. */
export function fixtureEntryId(n) {
  return `OWN-${testUlid(800 + n, FIXTURE_ID_MS)}`;
}

/** A deterministic `SOE-<ULID>`. */
export function fixtureEpisodeId(n) {
  return `SOE-${testUlid(900 + n, FIXTURE_ID_MS)}`;
}

/** `{ attemptId, ownershipEntryId }` for the n-th fixture-opened attempt. */
export function fixtureIds(n) {
  return { attemptId: fixtureAttemptId(n), ownershipEntryId: fixtureEntryId(n) };
}

/** The QA Lead role pool owner. */
export const QA_LEAD_POOL = Object.freeze({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

/** The default (not chosen) user owner. */
export function defaultUserOwner(user) {
  return { ownerKind: 'user', ownerUserId: user.id, chosen: false };
}

/** The job actor `sla.scan` writes under. */
export const SCAN_JOB_ACTOR = Object.freeze({ system: true, jobName: 'sla.scan' });

/** The IAM Actor of a stub test user (session-bound). */
export function userActor(user) {
  return buildStubActor(user, { sessionId: `test-session-${user.id}`, provider: 'test' });
}

let requestSeq = 0;

/** Options for a user transaction: the user's Actor, source `user` and a fresh request ID. */
export function userTxOptions(user) {
  requestSeq += 1;
  return { actor: userActor(user), source: 'user', requestId: `req-sla-a7-${requestSeq}` };
}

/** Options for an `sla.scan` job transaction. */
export function jobTxOptions() {
  return { actor: SCAN_JOB_ACTOR, source: 'job' };
}

/** The program calendar record of a program (the HAVEN defaults, any program code). */
export function calendarFor(programCode) {
  return { ...structuredClone(PROGRAM_CALENDAR), programCode };
}

/** The program SLA configuration record of a program (the defaults, any program code). */
export function slaConfigFor(programCode) {
  return { ...structuredClone(PROGRAM_SLA_CONFIG), programCode };
}

/** An evaluation record with no SLA attempt yet (the fields SLA reads plus the stand-in EVAL fields). */
export function baseEvaluation({ id, programCode, qas }) {
  return {
    id,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: qas.id,
    updatedAtIso: START_ISO,
    updatedByUserId: qas.id,
    deleted: null,
    programCode,
    status: 'draft',
    qasUserId: qas.id,
    assignedQasUserId: qas.id,
    assignedOpsUserId: null,
    opsAssigneeUserIds: [],
    currentVersionNumber: 0,
    submittedAtIso: null,
    closedAtIso: null,
    closure: null,
    slaAttempts: [],
  };
}

/** `openAttempt` with the program's calendar and SLA configuration. */
export function openStage(evaluation, { stageType, owner, atIso, startBasis, effectiveSeverity = null, ids, directory = DIRECTORY }) {
  return openAttempt(evaluation, {
    stageType,
    owner,
    atIso,
    startBasis,
    effectiveSeverity,
    calendar: calendarFor(evaluation.programCode),
    slaConfig: slaConfigFor(evaluation.programCode),
    directory,
    ids,
  });
}

/** A live draft whose `qas_submission` was opened by the QAS's first save at START_ISO. */
export function draftWithSubmission({ id, programCode, qas, n }) {
  return openStage(baseEvaluation({ id, programCode, qas }), {
    stageType: 'qas_submission',
    owner: defaultUserOwner(qas),
    atIso: START_ISO,
    startBasis: 'first_save',
    ids: fixtureIds(n),
  });
}

/**
 * The submit transition applied to a draft: its open `qas_submission`
 * closes (`submitted`, on time, no breach) and a `qa_lead_review` opens with
 * the QA Lead pool owner, both at `atIso`; the status becomes `submitted`.
 */
export function submitDraft(evaluation, { atIso, actorUserId, severity = 'high', ids, directory = DIRECTORY }) {
  const closed = closeOpenAttempt(evaluation, { atIso, closureReason: 'submitted', actorUserId, breach: null, activeCategories: [] });
  const opened = openStage(closed, {
    stageType: 'qa_lead_review',
    owner: QA_LEAD_POOL,
    atIso,
    startBasis: 'transition',
    effectiveSeverity: severity,
    ids,
    directory,
  });
  return { ...opened, status: 'submitted', submittedAtIso: atIso, currentVersionNumber: 1 };
}

/**
 * A submitted evaluation: a direct submit at START_ISO opened and closed its
 * `qas_submission`, and its `qa_lead_review` (pool owner, severity `high`)
 * opened at START_ISO.
 */
export function submittedForReview({ id, programCode, qas, n }) {
  const opened = openStage(baseEvaluation({ id, programCode, qas }), {
    stageType: 'qas_submission',
    owner: defaultUserOwner(qas),
    atIso: START_ISO,
    startBasis: 'submit',
    ids: fixtureIds(n),
  });
  return submitDraft(opened, { atIso: START_ISO, actorUserId: qas.id, severity: 'high', ids: fixtureIds(n + 1) });
}

/** The open attempt of an evaluation and its current ownership entry. */
export function openAttemptAndEntry(evaluation) {
  const attempt = openAttemptOf(evaluation);
  if (!attempt) throw new Error(`Evaluation ${evaluation.id} has no open attempt.`);
  const entry = attempt.ownershipHistory.find((e) => e.releasedAtIso === null);
  return { attempt, entry };
}

/**
 * The content of an `slaOwnerEpisodes` record (no envelope), as SLA inserts
 * it. `attempt` supplies `attemptId` and `chainRootAttemptId`.
 */
export function episodeContent({
  id = fixtureEpisodeId(1),
  evaluation,
  attempt,
  ownershipEntryId,
  missingOwnerSinceIso,
  startedBy = 'scan',
  reasonAtStart = 'pool_empty',
  endedAtIso = null,
  endReason = null,
}) {
  return {
    id,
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
}

/** A stored `slaOwnerEpisodes` record: episodeContent plus a job-written envelope (version 1, or 2 once ended). */
export function storedEpisode(fields) {
  const content = episodeContent(fields);
  return {
    ...content,
    version: content.endedAtIso ? 2 : 1,
    createdAtIso: content.missingOwnerSinceIso,
    createdByUserId: null,
    updatedAtIso: content.endedAtIso ?? content.missingOwnerSinceIso,
    updatedByUserId: null,
  };
}

/**
 * A repository on the memory store with the repository-level SLA assembly,
 * the given evaluations and `slaOwnerEpisodes` records stored, and a manual
 * clock at `clockIso`.
 * @param {{ evaluations?: object[], episodes?: object[], clockIso?: string }} [opts]
 */
export async function buildEpisodeRepo({ evaluations = [], episodes = [], clockIso = START_ISO } = {}) {
  const { components, iam, notify, evalFixture } = slaInvariantComponents();
  const document = slaInvariantDocument({ evaluations });
  document.slaOwnerEpisodes = structuredClone(episodes);
  const built = await buildRepoOnly({
    document,
    registryComponents: components,
    clock: createManualClock(clockIso),
    notifyHook: notify.notify,
  });
  return { ...built, iam, notify, evalFixture };
}

/** The stub users the A7 tests act as. */
export const A7_USERS = Object.freeze({
  admin: TEST_USER.admin,
  qas: TEST_USER.qas,
  qaLead: TEST_USER.qaLead,
  outsider: TEST_USER.outsider,
});

/** Resolves to the error a promise rejects with; fails when it resolves. */
export async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the transaction to be rejected, but it committed.');
}
