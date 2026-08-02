// @vitest-environment node
//
// Server tests for SLA's missing-owner episodes (sub-slice 2d, area A7):
// the `slaOwnerEpisodes` collection, `onAttemptOpened`, `ownerEpisodeFor`
// and `ownerEpisodeByMarker` from server/services/sla/owner-episodes.js, run
// inside `repo.transact` on a repository whose registry assembles `data`, a
// stub IAM (with permission declarations), the real MDATA and SLA
// components, the stub NOTIF and the stand-in EVAL sibling
// (createSlaEvalFixture), through buildEpisodeRepo.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Store Collections: `slaOwnerEpisodes` (`SOE-<ULID>`), versioned,
//     `endedAtIso` and `endReason` set once, never deleted, server-internal;
//   - Owner model: a `role_pool` owner with no eligible member opens
//     normally, and the same transaction starts an episode at the open time
//     through `onAttemptOpened` and emits `sla_missing_owner`;
//   - Missing-owner episodes: the field table and the rules (writers,
//     `systemEffect` inside a user transaction, no audit event of their own,
//     one open episode per entry, `(attemptId, ownershipEntryId,
//     missingOwnerSinceIso)` unique, references, never deleted);
//   - Events emitted to NOTIF: the request shape `{ kind: "notify", type,
//     entity, programCode, occurrenceRef, actorUserId, causedByUserId,
//     context }`, `occurrenceRef` `${attemptId}#${ownershipEntryId}#${marker}`,
//     null `actorUserId` for system effects;
//   - Interfaces, Server functions: `onAttemptOpened(tx, { evaluation,
//     attemptId, directory, now })`, `ownerEpisodeFor(tx, { attemptId,
//     ownershipEntryId })`, `ownerEpisodeByMarker(tx, { attemptId,
//     ownershipEntryId, missingOwnerSinceIso })`;
//   - Code modules, Registration: `slaOwnerEpisodes` without reads, natural
//     key `(attemptId, ownershipEntryId, missingOwnerSinceIso)`,
//     `evaluationId` referencing `evaluations`;
// and docs/intent/data-platform/data-platform-design.md: Component
// registration (registry entries carry their options at the top level),
// Repository interface (`systemEffect` inserts get a null
// `createdByUserId`; the transaction offers no removal), Module contracts
// (`repo.transact` resolves to `{ value, commit }` and rejects, writing
// nothing, when commit validation fails; `IntegrityViolation` is `500
// INTEGRITY_VIOLATION`), Background Job Runner (job actor `{ system: true,
// jobName }`, source `job`).
//
// Scenario. EV-1001 is a draft in OTHER, owned by the stub QAS of OTHER
// (`outsider`); the stub directory holds no QA Lead in OTHER, so the
// `qa_lead_review` its submit opens has no eligible pool member
// (`pool_empty`). EV-1002 is a draft in HAVEN, where the stub QA Lead is
// active. Each submit runs at SUBMIT_ISO (Monday 2026-10-05 12:00 in New
// York) under the submitting QAS, as EVAL's submit would.
//
// Assumptions where no design fixes the detail: `onAttemptOpened` receives
// the evaluation as it stands in `tx` after the open; a commit that breaks
// an episode rule fails with `INTEGRITY_VIOLATION` (status 500) whatever
// `details.invariant` names, except the natural key, which is DATA's
// `unique_key`.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { onAttemptOpened, ownerEpisodeByMarker, ownerEpisodeFor } from '../../../server/services/sla/owner-episodes.js';
import { closeOpenAttempt, continueWithdrawnAttempt, openAttemptOf, withdrawOpenAttempt } from '../../../src/domain/sla.js';

import {
  A7_USERS,
  buildEpisodeRepo,
  defaultUserOwner,
  DIRECTORY,
  draftWithSubmission,
  episodeContent,
  fixtureEpisodeId,
  fixtureIds,
  jobTxOptions,
  openAttemptAndEntry,
  openStage,
  QA_LEAD_POOL,
  rejectionOf,
  storedEpisode,
  submitDraft,
  submittedForReview,
  userTxOptions,
} from '../../helpers/server/sla-episode-fixtures.js';
import { TEST_USER } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { START_ISO } from '../../helpers/server/timings.js';

const SUBMIT_ISO = '2026-10-05T16:00:00.000Z';
const LATER_ISO = '2026-10-05T17:00:00.000Z';
const END_ISO = '2026-10-05T18:00:00.000Z';
const SECOND_END_ISO = '2026-10-05T19:00:00.000Z';

const SOE_RE = /^SOE-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const EPISODE_KEYS = [
  'attemptId',
  'chainRootAttemptId',
  'createdAtIso',
  'createdByUserId',
  'endReason',
  'endedAtIso',
  'evaluationId',
  'id',
  'missingOwnerSinceIso',
  'ownershipEntryId',
  'programCode',
  'reasonAtStart',
  'startedBy',
  'updatedAtIso',
  'updatedByUserId',
  'version',
];

const { outsider, qas, qaLead } = A7_USERS;

/** A directory entry for a fictional QA Lead of OTHER. */
function otherQaLead(status) {
  return { id: `USR-${testUlid(77, Date.parse('2026-02-01T00:00:00.000Z'))}`, name: 'Test Other QA Lead', role: 'qa_lead', status, programCodes: ['OTHER'] };
}

function otherDraft() {
  return draftWithSubmission({ id: 'EV-1001', programCode: 'OTHER', qas: outsider, n: 1 });
}

function havenDraft() {
  return draftWithSubmission({ id: 'EV-1002', programCode: 'HAVEN', qas, n: 3 });
}

/** A repository holding the two drafts, with the clock at SUBMIT_ISO. */
function draftsRepo() {
  return buildEpisodeRepo({ evaluations: [otherDraft(), havenDraft()], clockIso: SUBMIT_ISO });
}

/**
 * EVAL's submit, in one user transaction: closes the draft's
 * `qas_submission`, opens the pooled `qa_lead_review` (ids of fixture n),
 * appends the action's audit event and calls `onAttemptOpened`. Reads
 * `ownerEpisodeFor` and `ownerEpisodeByMarker` before and after the call.
 */
function submitInTx(repo, { evaluationId, user, n, directory = DIRECTORY, options = userTxOptions(user) }) {
  const ids = fixtureIds(n);
  return repo.transact(async (tx) => {
    const current = await tx.get('evaluations', evaluationId);
    const next = submitDraft(current, { atIso: tx.now, actorUserId: user.id, severity: 'meets_standard', ids, directory });
    await tx.update('evaluations', evaluationId, next, { baseVersion: current.version });
    await tx.appendAudit({
      action: 'evaluation.submitted',
      entityType: 'evaluation',
      entityId: evaluationId,
      programCode: current.programCode,
      details: { openedAttemptId: ids.attemptId },
    });
    const evaluation = await tx.get('evaluations', evaluationId);
    const key = { attemptId: ids.attemptId, ownershipEntryId: ids.ownershipEntryId };
    const beforeOpen = await ownerEpisodeFor(tx, key);
    await onAttemptOpened(tx, { evaluation, attemptId: ids.attemptId, directory, now: tx.now });
    const afterOpen = await ownerEpisodeFor(tx, key);
    const byMarker = await ownerEpisodeByMarker(tx, { ...key, missingOwnerSinceIso: tx.now });
    return { ids, beforeOpen, afterOpen, byMarker, now: tx.now, requestId: options.requestId };
  }, options);
}

function episodes(repo) {
  return repo.list('slaOwnerEpisodes', {});
}

function inJob(repo, work) {
  return repo.transact(work, jobTxOptions());
}

function expectIntegrityViolation(error) {
  expect(error.code).toBe('INTEGRITY_VIOLATION');
  expect(error.status).toBe(500);
}

/** The expected sla_missing_owner request (SLA design, Events emitted to NOTIF). */
function missingOwnerRequest({ evaluationId, programCode, attemptId, ownershipEntryId, marker }) {
  return {
    kind: 'notify',
    type: 'sla_missing_owner',
    entity: { entityType: 'evaluation', entityId: evaluationId },
    programCode,
    occurrenceRef: `${attemptId}#${ownershipEntryId}#${marker}`,
    actorUserId: null,
    causedByUserId: null,
    context: { attemptId, ownershipEntryId },
  };
}

// ---------------------------------------------------------------------------

describe('slaOwnerEpisodes: collection registration', () => {
  // @spec DATA-STORE-026, SLA-EPISODE-001, SLA-EPISODE-006
  it('is registered by SLA with SOE IDs, versioned, not soft-deletable, without reads, keyed by (attemptId, ownershipEntryId, missingOwnerSinceIso), evaluationId referencing evaluations', async () => {
    const { registry } = await buildEpisodeRepo();
    const entry = registry.collections().find((c) => c.name === 'slaOwnerEpisodes');

    expect(entry).toBeDefined();
    expect(entry.owner).toBe('SLA');
    expect(entry.idKind).toBe('SOE');
    expect(entry.softDelete).toBe(false);
    expect(entry.appendOnly).toBe(false);
    expect(entry.reads).toBe(false);
    expect(entry.naturalKeys).toContainEqual(['attemptId', 'ownershipEntryId', 'missingOwnerSinceIso']);
    expect(entry.references).toMatchObject({ evaluationId: 'evaluations' });
  });
});

describe('onAttemptOpened: a role pool attempt with no eligible member', () => {
  // @spec SLA-OWNER-034, SLA-EPISODE-001, SLA-EPISODE-007
  it('inserts one open episode for the new ownership entry, with the open time as marker and startedBy attempt_open', async () => {
    const { repo } = await draftsRepo();
    const { value } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });

    const stored = episodes(repo);
    expect(stored).toHaveLength(1);
    const [episode] = stored;
    expect(Object.keys(episode).sort()).toEqual(EPISODE_KEYS);
    expect(episode.id).toMatch(SOE_RE);
    expect(episode).toEqual({
      id: episode.id,
      version: 1,
      createdAtIso: SUBMIT_ISO,
      createdByUserId: null,
      updatedAtIso: SUBMIT_ISO,
      updatedByUserId: null,
      programCode: 'OTHER',
      evaluationId: 'EV-1001',
      attemptId: value.ids.attemptId,
      chainRootAttemptId: value.ids.attemptId,
      ownershipEntryId: value.ids.ownershipEntryId,
      missingOwnerSinceIso: SUBMIT_ISO,
      startedBy: 'attempt_open',
      reasonAtStart: 'pool_empty',
      endedAtIso: null,
      endReason: null,
    });
  });

  // @spec SLA-OWNER-021, SLA-EPISODE-007
  it('opens the attempt normally and queues one sla_missing_owner request, with a null actor, in the same transaction', async () => {
    const { repo, notify } = await draftsRepo();
    const { value, commit } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });

    expect(commit).not.toBeNull();
    const evaluation = repo.get('evaluations', 'EV-1001');
    expect(evaluation.status).toBe('submitted');
    const open = openAttemptOf(evaluation);
    expect(open.id).toBe(value.ids.attemptId);
    expect(open.stageType).toBe('qa_lead_review');
    expect(open.startedAtIso).toBe(SUBMIT_ISO);
    expect(open.closedAtIso).toBeNull();
    expect(open.ownershipHistory).toHaveLength(1);
    expect(open.ownershipHistory[0]).toMatchObject({
      id: value.ids.ownershipEntryId,
      ownerKind: 'role_pool',
      ownerUserId: null,
      ownerRole: 'qa_lead',
      releasedAtIso: null,
    });

    expect(notify.requests()).toEqual([
      missingOwnerRequest({
        evaluationId: 'EV-1001',
        programCode: 'OTHER',
        attemptId: value.ids.attemptId,
        ownershipEntryId: value.ids.ownershipEntryId,
        marker: SUBMIT_ISO,
      }),
    ]);
    const callsWithRequests = notify.calls.filter((c) => c.requests.length > 0);
    expect(callsWithRequests).toHaveLength(1);
    expect(callsWithRequests[0].requestId).toBe(value.requestId);
    expect(callsWithRequests[0].source).toBe('user');
  });

  // @spec SLA-EPISODE-003, SLA-RECORD-005, SLA-OWNER-034
  it('writes the episode as a systemEffect: null creator and updater, while the evaluation keeps the acting user', async () => {
    const { repo } = await draftsRepo();
    const { commit } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });

    const [episode] = episodes(repo);
    expect(episode.createdByUserId).toBeNull();
    expect(episode.updatedByUserId).toBeNull();
    expect(repo.get('evaluations', 'EV-1001').updatedByUserId).toBe(outsider.id);
    expect(commit.changes).toContainEqual({ collection: 'slaOwnerEpisodes', id: episode.id, version: 1, op: 'created' });
    expect(commit.changes).toContainEqual({ collection: 'evaluations', id: 'EV-1001', version: 2, op: 'updated' });
  });

  // @spec SLA-EPISODE-009
  it('appends no audit event for the episode start: the only event of the commit is the action\'s own', async () => {
    const { repo } = await draftsRepo();
    const { commit } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });

    expect(commit.auditEventIds).toHaveLength(1);
    const events = repo.list('auditEvents', {});
    expect(events.map((e) => e.action)).toEqual(['evaluation.submitted']);
    const [episode] = episodes(repo);
    expect(events.some((e) => e.entityId === episode.id || e.entityType === 'sla_owner_episode')).toBe(false);
  });

  // @spec SLA-EPISODE-007, SLA-OWNER-034
  it('treats an inactive QA Lead of the program as no eligible member (reasonAtStart pool_empty)', async () => {
    const { repo, notify } = await draftsRepo();
    const directory = [...DIRECTORY, otherQaLead('inactive')];
    await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2, directory });

    const stored = episodes(repo);
    expect(stored).toHaveLength(1);
    expect(stored[0].reasonAtStart).toBe('pool_empty');
    expect(stored[0].startedBy).toBe('attempt_open');
    expect(notify.requests().map((r) => r.type)).toEqual(['sla_missing_owner']);
  });

  // @spec SLA-EPISODE-007
  it('writes nothing and queues nothing for the same OTHER pool attempt when the directory holds an active QA Lead of OTHER', async () => {
    const { repo, notify } = await draftsRepo();
    const directory = [...DIRECTORY, otherQaLead('active')];
    const { value, commit } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2, directory });

    expect(episodes(repo)).toEqual([]);
    expect(notify.requests()).toEqual([]);
    expect(commit.changes.some((c) => c.collection === 'slaOwnerEpisodes')).toBe(false);
    expect(value.afterOpen).toBeNull();
  });
});

describe('onAttemptOpened: an attempt whose owner is valid', () => {
  // @spec SLA-EPISODE-007, SLA-OWNER-021
  it('writes nothing and queues nothing for a HAVEN pool attempt, where an active QA Lead is assigned', async () => {
    const { repo, notify } = await draftsRepo();
    const { value, commit } = await submitInTx(repo, { evaluationId: 'EV-1002', user: qas, n: 4 });

    expect(commit).not.toBeNull();
    expect(openAttemptOf(repo.get('evaluations', 'EV-1002')).id).toBe(value.ids.attemptId);
    expect(episodes(repo)).toEqual([]);
    expect(notify.requests()).toEqual([]);
    expect(commit.changes.map((c) => c.collection).sort()).toEqual(['auditEvents', 'evaluations']);
    expect(value.afterOpen).toBeNull();
  });

  // @spec SLA-EPISODE-007
  it('writes nothing and queues nothing for a user-owned qas_submission opened by a first save', async () => {
    const { repo, notify } = await draftsRepo();
    const ids = fixtureIds(9);
    const { commit } = await repo.transact(async (tx) => {
      const id = await tx.allocateId('evaluation');
      const opened = openStage(
        {
          id,
          deleted: null,
          programCode: 'HAVEN',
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
        },
        { stageType: 'qas_submission', owner: defaultUserOwner(qas), atIso: tx.now, startBasis: 'first_save', ids },
      );
      await tx.insert('evaluations', opened);
      await tx.appendAudit({ action: 'evaluation.created', entityType: 'evaluation', entityId: id, programCode: 'HAVEN', details: {} });
      await onAttemptOpened(tx, { evaluation: await tx.get('evaluations', id), attemptId: ids.attemptId, directory: DIRECTORY, now: tx.now });
      return id;
    }, userTxOptions(qas));

    expect(episodes(repo)).toEqual([]);
    expect(notify.requests()).toEqual([]);
    expect(commit.changes.some((c) => c.collection === 'slaOwnerEpisodes')).toBe(false);
  });
});

describe('onAttemptOpened: after a restore continuation', () => {
  // @spec SLA-EPISODE-007
  it('writes nothing and queues nothing when the continued qas_submission keeps an eligible QAS owner', async () => {
    const { repo, notify } = await draftsRepo();
    const admin = A7_USERS.admin;
    await repo.transact(async (tx) => {
      const current = await tx.get('evaluations', 'EV-1002');
      const withdrawn = withdrawOpenAttempt(current, { atIso: tx.now, closureReason: 'draft_deleted', actorUserId: admin.id, breach: null, activeCategories: [] });
      const deleted = { atIso: tx.now, byUserId: admin.id, reason: 'Duplicate draft entered by mistake.' };
      await tx.update('evaluations', 'EV-1002', { ...withdrawn, deleted }, { baseVersion: current.version });
    }, userTxOptions(admin));

    const ids = fixtureIds(31);
    const { value: continuation, commit } = await repo.transact(async (tx) => {
      const current = await tx.get('evaluations', 'EV-1002');
      const continued = continueWithdrawnAttempt({ ...current, deleted: null }, { atIso: tx.now, owner: defaultUserOwner(qas), directory: DIRECTORY, ids });
      await tx.update('evaluations', 'EV-1002', { ...continued, deleted: null }, { baseVersion: current.version });
      await tx.appendAudit({ action: 'evaluation.restored', entityType: 'evaluation', entityId: 'EV-1002', programCode: 'HAVEN', details: {} });
      const evaluation = await tx.get('evaluations', 'EV-1002');
      await onAttemptOpened(tx, { evaluation, attemptId: ids.attemptId, directory: DIRECTORY, now: tx.now });
      return openAttemptOf(evaluation);
    }, userTxOptions(admin));

    expect(continuation.id).toBe(ids.attemptId);
    expect(continuation.startBasis).toBe('restore_continuation');
    expect(continuation.continuesAttemptId).toBe(fixtureIds(3).attemptId);
    expect(episodes(repo)).toEqual([]);
    expect(notify.requests()).toEqual([]);
    expect(commit.changes.some((c) => c.collection === 'slaOwnerEpisodes')).toBe(false);
  });
});

describe('onAttemptOpened: a qa_lead_verification pool attempt with no eligible member', () => {
  // @spec SLA-OWNER-021, SLA-EPISODE-007
  it('opens the verification normally on submitCoaching and, in the same transaction, starts a pool_empty episode and queues one sla_missing_owner', async () => {
    const ops = TEST_USER.opsPersonnel;
    // Building only: the coach is assigned to OTHER when Operations is assigned.
    const buildDirectory = [...DIRECTORY.filter((u) => u.id !== ops.id), { id: ops.id, name: ops.name, role: ops.role, status: 'active', programCodes: ['OTHER'] }];
    const review = submittedForReview({ id: 'EV-1003', programCode: 'OTHER', qas: outsider, n: 11 });
    const assigned = closeOpenAttempt(review, { atIso: START_ISO, closureReason: 'assigned_to_operations', actorUserId: qaLead.id, breach: null, activeCategories: [] });
    const coaching = openStage(
      { ...assigned, status: 'assigned_ops', assignedOpsUserId: ops.id, opsAssigneeUserIds: [ops.id] },
      { stageType: 'ops_coaching', owner: defaultUserOwner(ops), atIso: START_ISO, startBasis: 'transition', ids: fixtureIds(13), directory: buildDirectory },
    );
    const { repo, notify } = await buildEpisodeRepo({ evaluations: [coaching], clockIso: SUBMIT_ISO });

    const ids = fixtureIds(14);
    const { value, commit } = await repo.transact(async (tx) => {
      const current = await tx.get('evaluations', 'EV-1003');
      const closed = closeOpenAttempt(current, { atIso: tx.now, closureReason: 'coaching_submitted', actorUserId: ops.id, breach: null, activeCategories: [] });
      const opened = openStage(closed, { stageType: 'qa_lead_verification', owner: QA_LEAD_POOL, atIso: tx.now, startBasis: 'transition', effectiveSeverity: 'high', ids });
      await tx.update('evaluations', 'EV-1003', { ...opened, status: 'coaching_delivered' }, { baseVersion: current.version });
      await tx.appendAudit({ action: 'evaluation.coaching_submitted', entityType: 'evaluation', entityId: 'EV-1003', programCode: 'OTHER', details: { openedAttemptId: ids.attemptId } });
      const evaluation = await tx.get('evaluations', 'EV-1003');
      await onAttemptOpened(tx, { evaluation, attemptId: ids.attemptId, directory: DIRECTORY, now: tx.now });
      return { open: openAttemptOf(evaluation) };
    }, userTxOptions(ops));

    expect(commit).not.toBeNull();
    expect(value.open).toMatchObject({ id: ids.attemptId, stageType: 'qa_lead_verification', startedAtIso: SUBMIT_ISO, closedAtIso: null });
    expect(value.open.ownershipHistory).toHaveLength(1);
    expect(value.open.ownershipHistory[0]).toMatchObject({ id: ids.ownershipEntryId, ownerKind: 'role_pool', ownerRole: 'qa_lead', releasedAtIso: null });

    expect(notify.requests()).toEqual([
      missingOwnerRequest({ evaluationId: 'EV-1003', programCode: 'OTHER', attemptId: ids.attemptId, ownershipEntryId: ids.ownershipEntryId, marker: SUBMIT_ISO }),
    ]);
    const stored = episodes(repo);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      evaluationId: 'EV-1003',
      attemptId: ids.attemptId,
      ownershipEntryId: ids.ownershipEntryId,
      missingOwnerSinceIso: SUBMIT_ISO,
      startedBy: 'attempt_open',
      reasonAtStart: 'pool_empty',
      endedAtIso: null,
    });
    expect(commit.changes).toContainEqual({ collection: 'slaOwnerEpisodes', id: stored[0].id, version: 1, op: 'created' });
  });
});

describe('ownerEpisodeFor', () => {
  // @spec SLA-EPISODE-008
  it('returns null before onAttemptOpened and, in the same transaction, the episode onAttemptOpened just inserted', async () => {
    const { repo } = await draftsRepo();
    const { value } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });

    expect(value.beforeOpen).toBeNull();
    expect(value.afterOpen).toMatchObject({
      programCode: 'OTHER',
      evaluationId: 'EV-1001',
      attemptId: value.ids.attemptId,
      chainRootAttemptId: value.ids.attemptId,
      ownershipEntryId: value.ids.ownershipEntryId,
      missingOwnerSinceIso: SUBMIT_ISO,
      startedBy: 'attempt_open',
      reasonAtStart: 'pool_empty',
      endedAtIso: null,
      endReason: null,
    });
    expect(value.afterOpen.id).toBe(episodes(repo)[0].id);
  });

  // @spec SLA-EPISODE-008
  it('returns the committed open episode in a later transaction, null for another entry or attempt, and commits nothing itself', async () => {
    const { repo } = await draftsRepo();
    const { value } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });
    const [stored] = episodes(repo);
    const submissionEntryId = fixtureIds(1).ownershipEntryId;

    const { value: reads, commit } = await inJob(repo, async (tx) => ({
      open: await ownerEpisodeFor(tx, { attemptId: value.ids.attemptId, ownershipEntryId: value.ids.ownershipEntryId }),
      otherEntry: await ownerEpisodeFor(tx, { attemptId: value.ids.attemptId, ownershipEntryId: submissionEntryId }),
      otherAttempt: await ownerEpisodeFor(tx, { attemptId: fixtureIds(1).attemptId, ownershipEntryId: value.ids.ownershipEntryId }),
    }));

    expect(reads.open).toEqual(stored);
    expect(reads.otherEntry).toBeNull();
    expect(reads.otherAttempt).toBeNull();
    expect(commit).toBeNull();
  });

  // @spec SLA-EPISODE-008
  it('returns null once the only episode of the entry has ended, including inside the transaction that ends it', async () => {
    const { repo, clock } = await draftsRepo();
    const { value } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });
    const key = { attemptId: value.ids.attemptId, ownershipEntryId: value.ids.ownershipEntryId };
    clock.set(END_ISO);

    const { value: insideEnd } = await inJob(repo, async (tx) => {
      const [current] = await tx.list('slaOwnerEpisodes', {});
      await tx.update('slaOwnerEpisodes', current.id, { ...current, endedAtIso: tx.now, endReason: 'owner_valid' });
      return ownerEpisodeFor(tx, key);
    });
    const { value: afterEnd } = await inJob(repo, (tx) => ownerEpisodeFor(tx, key));

    expect(insideEnd).toBeNull();
    expect(afterEnd).toBeNull();
  });
});

describe('ownerEpisodeByMarker', () => {
  // @spec SLA-EPISODE-010
  it('returns the open episode with that marker, as it stands in the transaction that inserted it', async () => {
    const { repo } = await draftsRepo();
    const { value } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });

    expect(value.byMarker).toMatchObject({
      attemptId: value.ids.attemptId,
      ownershipEntryId: value.ids.ownershipEntryId,
      missingOwnerSinceIso: SUBMIT_ISO,
      endedAtIso: null,
    });
    expect(value.byMarker.id).toBe(episodes(repo)[0].id);
  });

  // @spec SLA-EPISODE-010
  it('returns an ended episode by its marker, and null for another marker, entry or attempt', async () => {
    const { repo, clock } = await draftsRepo();
    const { value } = await submitInTx(repo, { evaluationId: 'EV-1001', user: outsider, n: 2 });
    const key = { attemptId: value.ids.attemptId, ownershipEntryId: value.ids.ownershipEntryId };
    clock.set(END_ISO);

    const { value: insideEnd } = await inJob(repo, async (tx) => {
      const [current] = await tx.list('slaOwnerEpisodes', {});
      await tx.update('slaOwnerEpisodes', current.id, { ...current, endedAtIso: tx.now, endReason: 'owner_valid' });
      return ownerEpisodeByMarker(tx, { ...key, missingOwnerSinceIso: SUBMIT_ISO });
    });
    const [ended] = episodes(repo);

    const { value: reads, commit } = await inJob(repo, async (tx) => ({
      ended: await ownerEpisodeByMarker(tx, { ...key, missingOwnerSinceIso: SUBMIT_ISO }),
      otherMarker: await ownerEpisodeByMarker(tx, { ...key, missingOwnerSinceIso: LATER_ISO }),
      otherEntry: await ownerEpisodeByMarker(tx, { attemptId: key.attemptId, ownershipEntryId: fixtureIds(1).ownershipEntryId, missingOwnerSinceIso: SUBMIT_ISO }),
      otherAttempt: await ownerEpisodeByMarker(tx, { attemptId: fixtureIds(1).attemptId, ownershipEntryId: key.ownershipEntryId, missingOwnerSinceIso: SUBMIT_ISO }),
    }));

    expect(insideEnd).toMatchObject({ missingOwnerSinceIso: SUBMIT_ISO, endedAtIso: END_ISO, endReason: 'owner_valid' });
    expect(ended).toMatchObject({ version: 2, endedAtIso: END_ISO, endReason: 'owner_valid' });
    expect(reads.ended).toEqual(ended);
    expect(reads.otherMarker).toBeNull();
    expect(reads.otherEntry).toBeNull();
    expect(reads.otherAttempt).toBeNull();
    expect(commit).toBeNull();
  });

  // @spec SLA-EPISODE-010, SLA-EPISODE-002
  it('tells two episodes of one entry apart by their markers', async () => {
    const evaluation = submittedForReview({ id: 'EV-1001', programCode: 'OTHER', qas: outsider, n: 1 });
    const { attempt, entry } = openAttemptAndEntry(evaluation);
    const first = storedEpisode({ id: fixtureEpisodeId(1), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: START_ISO, endedAtIso: SUBMIT_ISO, endReason: 'owner_valid' });
    const second = storedEpisode({ id: fixtureEpisodeId(2), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: LATER_ISO });
    const { repo } = await buildEpisodeRepo({ evaluations: [evaluation], episodes: [first, second], clockIso: END_ISO });
    const key = { attemptId: attempt.id, ownershipEntryId: entry.id };

    const { value } = await inJob(repo, async (tx) => ({
      byFirst: await ownerEpisodeByMarker(tx, { ...key, missingOwnerSinceIso: START_ISO }),
      bySecond: await ownerEpisodeByMarker(tx, { ...key, missingOwnerSinceIso: LATER_ISO }),
      open: await ownerEpisodeFor(tx, key),
    }));

    expect(value.byFirst.id).toBe(first.id);
    expect(value.byFirst.endedAtIso).toBe(SUBMIT_ISO);
    expect(value.bySecond.id).toBe(second.id);
    expect(value.bySecond.endedAtIso).toBeNull();
    expect(value.open.id).toBe(second.id);
  });
});

describe('one open episode per ownership entry, unique marker', () => {
  /** EV-1001 submitted with its pooled review open since START_ISO, and one open episode on its entry. */
  async function repoWithOpenEpisode() {
    const evaluation = submittedForReview({ id: 'EV-1001', programCode: 'OTHER', qas: outsider, n: 1 });
    const { attempt, entry } = openAttemptAndEntry(evaluation);
    const episode = storedEpisode({ id: fixtureEpisodeId(1), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: START_ISO });
    const built = await buildEpisodeRepo({ evaluations: [evaluation], episodes: [episode], clockIso: END_ISO });
    return { ...built, evaluation, attempt, entry, episode };
  }

  // @spec SLA-EPISODE-002, DATA-STORE-026
  it('rejects a second open episode for the same attempt and entry under another marker, writing nothing', async () => {
    const { repo, evaluation, attempt, entry } = await repoWithOpenEpisode();
    const revBefore = repo.storeRev();

    const error = await rejectionOf(
      inJob(repo, async (tx) => {
        await tx.insert('slaOwnerEpisodes', episodeContent({ id: fixtureEpisodeId(2), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: LATER_ISO }));
        return null;
      }),
    );

    expectIntegrityViolation(error);
    expect(episodes(repo)).toHaveLength(1);
    expect(repo.storeRev()).toBe(revBefore);
  });

  // @spec SLA-EPISODE-002, DATA-STORE-026
  it('rejects a duplicate (attemptId, ownershipEntryId, missingOwnerSinceIso) even when the duplicate is ended', async () => {
    const { repo, evaluation, attempt, entry } = await repoWithOpenEpisode();

    const error = await rejectionOf(
      inJob(repo, async (tx) => {
        await tx.insert(
          'slaOwnerEpisodes',
          episodeContent({ id: fixtureEpisodeId(2), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: START_ISO, endedAtIso: END_ISO, endReason: 'owner_valid' }),
        );
        return null;
      }),
    );

    expectIntegrityViolation(error);
    expect(error.details).toMatchObject({ invariant: 'unique_key', collection: 'slaOwnerEpisodes' });
    expect(episodes(repo)).toHaveLength(1);
  });

  // @spec SLA-EPISODE-002
  it('accepts a new episode with a later marker once the earlier one has ended, leaving two episodes and one open', async () => {
    const { repo, evaluation, attempt, entry, episode } = await repoWithOpenEpisode();

    await inJob(repo, async (tx) => {
      const current = await tx.get('slaOwnerEpisodes', episode.id);
      await tx.update('slaOwnerEpisodes', episode.id, { ...current, endedAtIso: tx.now, endReason: 'owner_valid' });
      await tx.insert('slaOwnerEpisodes', episodeContent({ id: fixtureEpisodeId(2), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: END_ISO }));
      return null;
    });

    const stored = episodes(repo);
    expect(stored).toHaveLength(2);
    expect(stored.map((e) => e.missingOwnerSinceIso).sort()).toEqual([START_ISO, END_ISO]);
    expect(stored.filter((e) => e.endedAtIso === null).map((e) => e.id)).toEqual([fixtureEpisodeId(2)]);
  });
});

describe('episode immutability', () => {
  async function repoWithOpenEpisode() {
    const evaluation = submittedForReview({ id: 'EV-1001', programCode: 'OTHER', qas: outsider, n: 1 });
    const { attempt, entry } = openAttemptAndEntry(evaluation);
    const episode = storedEpisode({ id: fixtureEpisodeId(1), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: START_ISO, startedBy: 'attempt_open' });
    const built = await buildEpisodeRepo({ evaluations: [evaluation], episodes: [episode], clockIso: END_ISO });
    return { ...built, episode };
  }

  function edit(repo, id, change) {
    return inJob(repo, async (tx) => {
      const current = await tx.get('slaOwnerEpisodes', id);
      await tx.update('slaOwnerEpisodes', id, { ...current, ...change });
      return null;
    });
  }

  // @spec SLA-EPISODE-004
  it('rejects a change to missingOwnerSinceIso and keeps the stored marker', async () => {
    const { repo, episode } = await repoWithOpenEpisode();

    const error = await rejectionOf(edit(repo, episode.id, { missingOwnerSinceIso: LATER_ISO }));

    expectIntegrityViolation(error);
    expect(repo.get('slaOwnerEpisodes', episode.id)).toEqual(episode);
  });

  // @spec SLA-EPISODE-004
  it('rejects a change to any other field fixed at insert (reasonAtStart, startedBy, ownershipEntryId)', async () => {
    const { repo, episode } = await repoWithOpenEpisode();

    for (const change of [{ reasonAtStart: 'user_missing' }, { startedBy: 'scan' }, { ownershipEntryId: fixtureIds(1).ownershipEntryId }]) {
      const error = await rejectionOf(edit(repo, episode.id, change));
      expectIntegrityViolation(error);
    }
    expect(repo.get('slaOwnerEpisodes', episode.id)).toEqual(episode);
  });

  // @spec SLA-EPISODE-004
  it('sets endedAtIso and endReason once (version 2, null updater) and rejects setting them again or reopening the episode', async () => {
    const { repo, clock, episode } = await repoWithOpenEpisode();

    await edit(repo, episode.id, { endedAtIso: END_ISO, endReason: 'owner_valid' });
    const ended = repo.get('slaOwnerEpisodes', episode.id);
    expect(ended).toEqual({ ...episode, version: 2, updatedAtIso: END_ISO, updatedByUserId: null, endedAtIso: END_ISO, endReason: 'owner_valid' });

    clock.set(SECOND_END_ISO);
    const changes = [
      { endedAtIso: SECOND_END_ISO },
      { endReason: 'superseded' },
      { endedAtIso: SECOND_END_ISO, endReason: 'superseded' },
      { endedAtIso: null, endReason: null },
    ];
    for (const change of changes) {
      const error = await rejectionOf(edit(repo, episode.id, change));
      expectIntegrityViolation(error);
    }
    expect(repo.get('slaOwnerEpisodes', episode.id)).toEqual(ended);
  });

  // @spec SLA-EPISODE-004
  it('is never deleted: the transaction offers no removal and a soft-delete marker is rejected', async () => {
    const { repo, episode } = await repoWithOpenEpisode();

    const { value: removal } = await inJob(repo, async (tx) => ({
      delete: typeof tx.delete,
      remove: typeof tx.remove,
      destroy: typeof tx.destroy,
    }));
    expect(removal).toEqual({ delete: 'undefined', remove: 'undefined', destroy: 'undefined' });

    const error = await rejectionOf(edit(repo, episode.id, { deleted: { atIso: END_ISO, byUserId: null, reason: 'Cleanup of old bookkeeping.' } }));
    expectIntegrityViolation(error);
    expect(episodes(repo)).toEqual([episode]);
  });
});

describe('episode references', () => {
  async function referenceRepo() {
    const other = submittedForReview({ id: 'EV-1001', programCode: 'OTHER', qas: outsider, n: 1 });
    const second = submittedForReview({ id: 'EV-1002', programCode: 'OTHER', qas: outsider, n: 3 });
    const built = await buildEpisodeRepo({ evaluations: [other, second], clockIso: END_ISO });
    return { ...built, other, second };
  }

  function insertEpisode(repo, content) {
    return inJob(repo, async (tx) => {
      await tx.insert('slaOwnerEpisodes', content);
      return null;
    });
  }

  // @spec SLA-EPISODE-005
  it('accepts an episode naming an attempt of its evaluation and an ownership entry of that attempt', async () => {
    const { repo, other } = await referenceRepo();
    const { attempt, entry } = openAttemptAndEntry(other);

    const { commit } = await insertEpisode(repo, episodeContent({ evaluation: other, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: END_ISO }));

    expect(commit).not.toBeNull();
    expect(episodes(repo)).toHaveLength(1);
    expect(episodes(repo)[0]).toMatchObject({ evaluationId: 'EV-1001', attemptId: attempt.id, ownershipEntryId: entry.id, createdByUserId: null });
  });

  // @spec SLA-EPISODE-005
  it('rejects with 500 INTEGRITY_VIOLATION an episode whose attemptId is not an attempt of its evaluation', async () => {
    const { repo, other } = await referenceRepo();
    const { attempt, entry } = openAttemptAndEntry(other);
    const missing = { ...attempt, id: fixtureIds(20).attemptId, chainRootAttemptId: fixtureIds(20).attemptId };

    const error = await rejectionOf(insertEpisode(repo, episodeContent({ evaluation: other, attempt: missing, ownershipEntryId: entry.id, missingOwnerSinceIso: END_ISO })));

    expectIntegrityViolation(error);
    expect(episodes(repo)).toEqual([]);
  });

  // @spec SLA-EPISODE-005
  it('rejects an episode whose ownershipEntryId is not an entry of the named attempt', async () => {
    const { repo, other } = await referenceRepo();
    const { attempt } = openAttemptAndEntry(other);
    const submissionEntryId = other.slaAttempts.find((a) => a.stageType === 'qas_submission').ownershipHistory[0].id;

    for (const ownershipEntryId of [submissionEntryId, fixtureIds(21).ownershipEntryId]) {
      const error = await rejectionOf(insertEpisode(repo, episodeContent({ evaluation: other, attempt, ownershipEntryId, missingOwnerSinceIso: END_ISO })));
      expectIntegrityViolation(error);
    }
    expect(episodes(repo)).toEqual([]);
  });

  // @spec SLA-EPISODE-005
  it('rejects an episode naming an attempt of another evaluation', async () => {
    const { repo, other, second } = await referenceRepo();
    const { attempt, entry } = openAttemptAndEntry(second);

    const error = await rejectionOf(insertEpisode(repo, episodeContent({ evaluation: other, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: END_ISO })));

    expectIntegrityViolation(error);
    expect(episodes(repo)).toEqual([]);
  });

  // @spec SLA-EPISODE-005
  it('rejects an episode whose evaluationId names no stored evaluation', async () => {
    const { repo, other } = await referenceRepo();
    const { attempt, entry } = openAttemptAndEntry(other);

    const error = await rejectionOf(
      insertEpisode(repo, { ...episodeContent({ evaluation: other, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: END_ISO }), evaluationId: 'EV-9999' }),
    );

    expectIntegrityViolation(error);
    expect(episodes(repo)).toEqual([]);
  });
});
