// @vitest-environment node
//
// API tests for the missing-owner part of the `sla.scan` job (sub-slice 2d):
// episodes started by the scan, the `sla_missing_owner` request and its
// episode marker, the end of an episode once staffing is repaired (with a
// recheck request), a later episode on the same ownership entry, and the
// end of episodes whose ownership entry is no longer current.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Owner model, Missing-owner reasons: `missingOwnerReason(attempt,
//     directory)` returns `user_missing`, `user_inactive`, `user_unassigned`,
//     `user_role_changed` or `pool_empty` (a role pool with no active
//     eligible member in the program), checked in that order;
//   - SLA scan job, step 4 (Missing owner): when the reason is set and the
//     current ownership entry has no open episode, insert one with
//     `missingOwnerSinceIso` the scan time; while set, emit
//     `sla_missing_owner` with the entry's `id` and the open episode's marker;
//     when clear and the entry has an open episode, end it (`endReason:
//     owner_valid`) and send NOTIF a recheck request for the evaluation;
//     step 5 (Superseded episodes): end every open episode whose entry is no
//     longer the current entry of an open attempt on a live evaluation
//     (`endReason: superseded`), with no notification request;
//   - Missing-owner episodes: the record fields (`id` `SOE-<ULID>`,
//     `programCode`, `evaluationId`, `attemptId`, `chainRootAttemptId`,
//     `ownershipEntryId`, `missingOwnerSinceIso`, `startedBy` `scan` or
//     `attempt_open`, `reasonAtStart`, `endedAtIso`, `endReason`); a scan
//     that starts or ends one never changes the evaluation's `version`;
//   - Events emitted to NOTIF: `sla_missing_owner` with entity the
//     evaluation, `occurrenceRef` `${attemptId}#${ownershipEntryId}#${missingOwnerSinceIso}`,
//     `context: { attemptId, ownershipEntryId }` and the system actor
//     (`actorUserId: null`); Recheck requests: the end of a missing-owner
//     episode sends a recheck request for the evaluation in the same
//     transaction;
// and docs/intent/data-platform/data-platform-design.md: Background Job
// Runner (one run's writes go through `transact`; `ctx.now` is the clock
// read when the run starts), Test seams (`runner.run`, the manual clock).
//
// The store holds the programs HAVEN (staffed: a QA Lead) and OTHER (no QA
// Lead), evaluations whose attempts are built by the real lifecycle
// functions, and two open episodes stored for entries that are no longer
// current. "Staffing is repaired" stores a QA Lead for OTHER in the
// committed store file of one server and loads it in the next; "staffing
// breaks again" stores that QA Lead as inactive the same way.
//
// Assumption where no design fixes the detail: the episode's `programCode` is
// the evaluation's program.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  currentEntryOf,
  missingOwnerRequest,
  prepareSlaScanStore,
  recheckRequest,
  requestsFor,
  SCAN_ACCOUNTS,
  startSlaScanServer,
  thresholdRequest,
  withSlaScanServer,
  withStatus,
  withStoredAccounts,
} from '../../helpers/server/sla-scan-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SCAN_ISO = '2026-10-05T18:30:00.000Z';
const RERUN_ISO = '2026-10-05T18:31:00.000Z';
const REPAIRED_ISO = '2026-10-05T19:00:00.000Z';
const BROKEN_AGAIN_ISO = '2026-10-05T19:30:00.000Z';
const EPISODE_SINCE_ISO = '2026-10-05T14:30:00.000Z';
const CLOSED_AT_ISO = '2026-10-05T15:00:00.000Z';

const SOE_RE = /^SOE-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const BASE_ACCOUNTS = [SCAN_ACCOUNTS.admin, SCAN_ACCOUNTS.qas, SCAN_ACCOUNTS.qaLead, SCAN_ACCOUNTS.outsider];
// The second HAVEN QAS owned a draft while active and is stored as inactive.
const STORED_ACCOUNTS = [...BASE_ACCOUNTS, withStatus(SCAN_ACCOUNTS.havenQas2, 'inactive')];
const BUILD_ACCOUNTS = [...BASE_ACCOUNTS, SCAN_ACCOUNTS.havenQas2];
const REPAIRED_ACCOUNTS = [...STORED_ACCOUNTS, SCAN_ACCOUNTS.otherQaLead];
const BROKEN_AGAIN_ACCOUNTS = [...STORED_ACCOUNTS, withStatus(SCAN_ACCOUNTS.otherQaLead, 'inactive')];

let prepared;
let E;
let server1;
let run1;
let run2;
let afterRun1;
let evaluationsBefore;

function attemptOf(evaluation) {
  return evaluation.slaAttempts.find((a) => a.closedAtIso === null);
}

function lastAttemptOf(evaluation, stageType) {
  return evaluation.slaAttempts.filter((a) => a.stageType === stageType).at(-1);
}

beforeAll(async () => {
  prepared = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'OTHER', name: 'Other Program' },
    ],
    accounts: STORED_ACCOUNTS,
    directoryAccounts: BUILD_ACCOUNTS,
    build(ctx) {
      const admin = SCAN_ACCOUNTS.admin.id;
      // OTHER has no QA Lead: the review pool is empty. meets_standard keeps it on track at the scan time.
      const m1 = ctx.add(ctx.submittedForReview({ programCode: 'OTHER', qasUserId: SCAN_ACCOUNTS.outsider.id, severity: 'meets_standard' }));
      // HAVEN's review pool has an active QA Lead.
      const staffed = ctx.add(ctx.submittedForReview({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.qas.id, severity: 'meets_standard' }));
      // A HAVEN draft owned by a QAS who has since been deactivated.
      const inactiveOwner = ctx.add(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.havenQas2.id }));

      // A closed evaluation with an open episode on its review's (released by closing) entry.
      let closed = ctx.submittedForReview({ programCode: 'OTHER', qasUserId: SCAN_ACCOUNTS.outsider.id, severity: 'high' });
      const closedReview = ctx.openAttemptOf(closed);
      const closedEntryId = currentEntryOf(closedReview).id;
      closed = ctx.close(closed, { atIso: CLOSED_AT_ISO, closureReason: 'closed_not_escalated', actorUserId: admin });
      closed.status = 'closed';
      ctx.add(closed);
      const closedEpisode = ctx.episode({
        evaluation: closed,
        attempt: closedReview,
        ownershipEntryId: closedEntryId,
        missingOwnerSinceIso: EPISODE_SINCE_ISO,
        reasonAtStart: 'pool_empty',
      });

      // A soft-deleted draft with an open episode on its withdrawn attempt's entry.
      let deleted = ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.havenQas2.id });
      const deletedAttempt = ctx.openAttemptOf(deleted);
      const deletedEntryId = currentEntryOf(deletedAttempt).id;
      deleted = ctx.withdraw(deleted, { atIso: CLOSED_AT_ISO, closureReason: 'draft_deleted', actorUserId: admin });
      deleted.deleted = { atIso: CLOSED_AT_ISO, byUserId: admin, reason: 'Duplicate draft for a test call.' };
      ctx.add(deleted);
      const deletedEpisode = ctx.episode({
        evaluation: deleted,
        attempt: deletedAttempt,
        ownershipEntryId: deletedEntryId,
        missingOwnerSinceIso: EPISODE_SINCE_ISO,
        reasonAtStart: 'user_inactive',
      });

      return { m1, staffed, inactiveOwner, closed, deleted, closedEpisode, deletedEpisode };
    },
  });
  E = prepared.built;

  server1 = await startSlaScanServer({ document: prepared.document, accounts: STORED_ACCOUNTS, clockIso: SCAN_ISO });
  evaluationsBefore = structuredClone(server1.records('evaluations'));
  run1 = await server1.runScanAt(SCAN_ISO);
  afterRun1 = await server1.readStore();
  run2 = await server1.runScanAt(RERUN_ISO);
}, 60000);

afterAll(async () => {
  await closeAllTestServers();
});

describe('sla.scan missing-owner episodes', () => {
  // @spec SLA-SCAN-010
  it('starts one episode for an OTHER review pool with no QA Lead: startedBy scan, reasonAtStart pool_empty, missingOwnerSinceIso the scan time', () => {
    const attempt = attemptOf(E.m1);
    const entry = currentEntryOf(attempt);
    expect(attempt.stageType).toBe('qa_lead_review');
    expect(entry).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead' });

    const episodes = server1.episodesOf(E.m1);
    expect(episodes).toHaveLength(1);
    const [episode] = episodes;
    expect(episode.id).toMatch(SOE_RE);
    expect(episode).toMatchObject({
      programCode: 'OTHER',
      evaluationId: E.m1.id,
      attemptId: attempt.id,
      chainRootAttemptId: attempt.chainRootAttemptId,
      ownershipEntryId: entry.id,
      missingOwnerSinceIso: SCAN_ISO,
      startedBy: 'scan',
      reasonAtStart: 'pool_empty',
      endedAtIso: null,
      endReason: null,
    });
  });

  // @spec SLA-SCAN-011, SLA-EVENT-001, SLA-EVENT-003, SLA-EVENT-004, SLA-EVENT-010
  it('sends sla_missing_owner with the entry and the episode marker, the system actor and no other field', () => {
    const attempt = attemptOf(E.m1);
    const entry = currentEntryOf(attempt);

    expect(requestsFor(run1.requests, E.m1)).toEqual([
      {
        kind: 'notify',
        type: 'sla_missing_owner',
        entity: { entityType: 'evaluation', entityId: E.m1.id },
        programCode: 'OTHER',
        occurrenceRef: `${attempt.id}#${entry.id}#${SCAN_ISO}`,
        actorUserId: null,
        causedByUserId: null,
        context: { attemptId: attempt.id, ownershipEntryId: entry.id },
      },
    ]);
  });

  // @spec SLA-SCAN-010
  it("starts a user_inactive episode for a draft whose owner was deactivated, alongside the attempt's threshold alert", () => {
    const attempt = attemptOf(E.inactiveOwner);
    const entry = currentEntryOf(attempt);
    expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: SCAN_ACCOUNTS.havenQas2.id });

    const episodes = server1.episodesOf(E.inactiveOwner);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({
      programCode: 'HAVEN',
      attemptId: attempt.id,
      ownershipEntryId: entry.id,
      missingOwnerSinceIso: SCAN_ISO,
      startedBy: 'scan',
      reasonAtStart: 'user_inactive',
      endedAtIso: null,
      endReason: null,
    });
    // requestsFor sorts by kind and type: sla_due_soon before sla_missing_owner.
    expect(requestsFor(run1.requests, E.inactiveOwner)).toEqual([
      thresholdRequest('sla_due_soon', E.inactiveOwner, attempt),
      missingOwnerRequest(E.inactiveOwner, attempt, entry.id, SCAN_ISO),
    ]);
  });

  // @spec SLA-SCAN-010, SLA-SCAN-011
  it('starts no episode and sends no request for a review pool that has an active QA Lead', () => {
    expect(server1.episodesOf(E.staffed)).toEqual([]);
    expect(requestsFor(run1.requests, E.staffed)).toEqual([]);
    expect(requestsFor(run2.requests, E.staffed)).toEqual([]);
  });

  // @spec SLA-SCAN-011, SLA-SCAN-006
  it('keeps the same episode and marker on a later run, sends the same request again and commits nothing new', () => {
    const attempt = attemptOf(E.m1);
    const entry = currentEntryOf(attempt);
    const [episode] = afterRun1.slaOwnerEpisodes.filter((e) => e.evaluationId === E.m1.id);

    const now = server1.episodesOf(E.m1);
    expect(now).toHaveLength(1);
    expect(now[0].id).toBe(episode.id);
    expect(now[0].missingOwnerSinceIso).toBe(SCAN_ISO);
    expect(now[0].endedAtIso).toBeNull();

    expect(requestsFor(run2.requests, E.m1)).toEqual([missingOwnerRequest(E.m1, attempt, entry.id, SCAN_ISO)]);
    expect(run2.storeRevAfter).toBe(run2.storeRevBefore);
    expect(run2.commits).toEqual([]);
  });

  // @spec SLA-SCAN-020
  it('ends open episodes whose entry is no longer current (closed review, deleted draft) as superseded, with no request', () => {
    for (const [evaluation, stored, stageType] of [
      [E.closed, E.closedEpisode, 'qa_lead_review'],
      [E.deleted, E.deletedEpisode, 'qas_submission'],
    ]) {
      expect(lastAttemptOf(evaluation, stageType).closedAtIso).not.toBeNull();
      const episodes = server1.episodesOf(evaluation);
      expect(episodes).toHaveLength(1);
      expect(episodes[0]).toMatchObject({
        id: stored.id,
        attemptId: stored.attemptId,
        ownershipEntryId: stored.ownershipEntryId,
        missingOwnerSinceIso: EPISODE_SINCE_ISO,
        startedBy: 'scan',
        reasonAtStart: stored.reasonAtStart,
        endedAtIso: SCAN_ISO,
        endReason: 'superseded',
      });
      expect(requestsFor(run1.requests, evaluation)).toEqual([]);
      expect(requestsFor(run2.requests, evaluation)).toEqual([]);
    }
  });

  // @spec SLA-SCAN-005, SLA-SCAN-006, DATA-JOB-009, SLA-EPISODE-009
  it('writes the episode starts and ends of a run in one job transaction and never changes an evaluation', () => {
    expect(run1.storeRevAfter).toBe(run1.storeRevBefore + 1);
    expect(run1.commits).toHaveLength(1);
    expect(run1.commits[0]).toMatchObject({ source: 'job', jobName: 'sla.scan' });
    expect(run1.commits[0].collections).not.toContain('evaluations');
    expect(run1.calls).toHaveLength(1);

    expect(server1.records('evaluations')).toEqual(evaluationsBefore);
    for (const evaluation of server1.records('evaluations')) expect(evaluation.version).toBe(1);
    expect(server1.records('auditEvents').filter((e) => e.source === 'job')).toEqual([]);
  });
});

describe('sla.scan when staffing changes', () => {
  // @spec SLA-SCAN-017, SLA-EPISODE-009
  it('ends the episode with owner_valid at the scan time and sends a recheck request in the same transaction once OTHER has a QA Lead', async () => {
    const document = withStoredAccounts(afterRun1, REPAIRED_ACCOUNTS);
    await withSlaScanServer({ document, accounts: REPAIRED_ACCOUNTS, clockIso: REPAIRED_ISO }, async (server) => {
      const [before] = server.episodesOf(E.m1);
      const auditBefore = server.records('auditEvents');
      const run = await server.runScanAt(REPAIRED_ISO);
      // The episode end appends no audit event of its own.
      expect(server.records('auditEvents')).toEqual(auditBefore);

      const episodes = server.episodesOf(E.m1);
      expect(episodes).toHaveLength(1);
      expect(episodes[0]).toEqual({
        ...before,
        version: episodes[0].version,
        updatedAtIso: episodes[0].updatedAtIso,
        updatedByUserId: episodes[0].updatedByUserId,
        endedAtIso: REPAIRED_ISO,
        endReason: 'owner_valid',
      });
      expect(episodes[0].missingOwnerSinceIso).toBe(SCAN_ISO);

      expect(requestsFor(run.requests, E.m1)).toEqual([recheckRequest(E.m1)]);
      expect(run.calls).toHaveLength(1);
      expect(run.storeRevAfter).toBe(run.storeRevBefore + 1);
      expect(server.repo.get('evaluations', E.m1.id).version).toBe(1);
    });
  });

  // @spec SLA-SCAN-011, SLA-SCAN-010
  it('starts a second episode on the same entry when the pool empties again, alerting with the new marker', async () => {
    const attempt = attemptOf(E.m1);
    const entry = currentEntryOf(attempt);

    const repaired = await withSlaScanServer(
      { document: withStoredAccounts(afterRun1, REPAIRED_ACCOUNTS), accounts: REPAIRED_ACCOUNTS, clockIso: REPAIRED_ISO },
      async (server) => {
        await server.runScanAt(REPAIRED_ISO);
        return server.readStore();
      },
    );

    await withSlaScanServer(
      { document: withStoredAccounts(repaired, BROKEN_AGAIN_ACCOUNTS), accounts: BROKEN_AGAIN_ACCOUNTS, clockIso: BROKEN_AGAIN_ISO },
      async (server) => {
        const run = await server.runScanAt(BROKEN_AGAIN_ISO);

        const episodes = server.episodesOf(E.m1).sort((a, b) => a.missingOwnerSinceIso.localeCompare(b.missingOwnerSinceIso));
        expect(episodes).toHaveLength(2);
        expect(episodes[0]).toMatchObject({ missingOwnerSinceIso: SCAN_ISO, endedAtIso: REPAIRED_ISO, endReason: 'owner_valid' });
        expect(episodes[1]).toMatchObject({
          attemptId: attempt.id,
          ownershipEntryId: entry.id,
          missingOwnerSinceIso: BROKEN_AGAIN_ISO,
          startedBy: 'scan',
          reasonAtStart: 'pool_empty',
          endedAtIso: null,
          endReason: null,
        });
        expect(episodes[1].id).not.toBe(episodes[0].id);

        expect(requestsFor(run.requests, E.m1)).toEqual([missingOwnerRequest(E.m1, attempt, entry.id, BROKEN_AGAIN_ISO)]);
      },
    );
  });
});
