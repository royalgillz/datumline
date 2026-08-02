// @vitest-environment node
//
// Server tests for SLA's breach audit record (sub-slice 2d, area A7):
// `recordBreach(tx, { evaluation, attempt, systemEffect })` from
// server/services/sla/breach-record.js, called inside the user transaction
// that closes an attempt as noncompliant, and the `sla.scan` job's breach
// record step.
//
// Two assemblies:
//   - the action-side tests run `repo.transact` on a repository built by
//     buildEpisodeRepo (data, a stub IAM with permission declarations, the
//     real MDATA and SLA components, the stub NOTIF and the stand-in EVAL
//     sibling createSlaEvalFixture), under the QA Lead's Actor, as EVAL's
//     Close (not escalated) would;
//   - the scan tests start the in-process server of sla-scan-store.js (the
//     real IAM, MDATA and SLA components, HAVEN created through the API so
//     its calendar, SLA configuration and breach categories are SLA's own)
//     and run `runner.run('sla.scan', { kind: 'manual' })` at chosen clock
//     instants (runScanAt), with user transactions on the same repository
//     for the draft deletion and restore EVAL would perform.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Live State, Detection, and Alerts, SLA scan job step 3: when the live
//     state is `overdue` or `overdue_follow_up` and no
//     `evaluation.sla_breached` event exists for the attempt's
//     `chainRootAttemptId`, append one (system actor) with `details: {
//     attemptId, chainRootAttemptId, stageType, deadlineIso, breachedAtIso }`;
//   - Missing-owner episodes, breach record paragraph: any transaction that
//     closes an attempt as noncompliant appends the event in the same commit
//     when none exists for its chain, so every noncompliant chain has exactly
//     one; `atIso` is when the breach was recorded and `details.breachedAtIso`
//     the breach instant; written inside a user transaction it is a
//     `systemEffect` (null actor, the transaction's source kept);
//   - Interfaces, Server functions: `recordBreach` returns the new audit
//     event's ID, or null when one already exists;
//   - SLA Attempt Model: `breachedAtIso` is `deadlineIso` for a noncompliant
//     attempt; Restore continuation: a continuation keeps its predecessor's
//     `deadlineIso` and `chainRootAttemptId`;
// and docs/intent/data-platform/data-platform-design.md, Audit Event Store:
// `atIso` the commit time; null actor, null role and `actorNameSnapshot`
// `System` for jobs and system effects; `source` always the transaction's;
// the audit query by `details.chainRootAttemptId` sees the transaction's own
// appends.
//
// Timing (America/New_York, 09:00 to 18:00, Monday to Friday): every attempt
// below opens on Monday 2026-10-05 at 10:00 local (14:00Z) with 9 business
// hours, so its deadline is Tuesday 10:00 local (2026-10-06T14:00Z) and its
// follow-up Wednesday 10:00 local (2026-10-07T14:00Z).
//
// Test data only. Vitest project 'server' (node environment).

import { afterEach, describe, expect, it } from 'vitest';

import { recordBreach } from '../../../server/services/sla/breach-record.js';
import { closeOpenAttempt, continueWithdrawnAttempt, openAttemptOf, withdrawOpenAttempt } from '../../../src/domain/sla.js';

import { buildStubActor } from '../../helpers/server/fixture-component.js';
import { ACTIVE_CATEGORIES, validBreach } from '../../helpers/server/sla-close-fixtures.js';
import {
  A7_USERS,
  buildEpisodeRepo,
  defaultUserOwner,
  fixtureIds,
  jobTxOptions,
  submittedForReview,
  userTxOptions,
} from '../../helpers/server/sla-episode-fixtures.js';
import { directoryOf, prepareSlaScanStore, SCAN_ACCOUNTS, startSlaScanServer } from '../../helpers/server/sla-scan-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const DEADLINE_ISO = '2026-10-06T14:00:00.000Z';
const DUE_SOON_SCAN_ISO = '2026-10-05T19:00:00.000Z';
const OVERDUE_EARLY_ISO = '2026-10-06T14:30:00.000Z';
const LATE_ISO = '2026-10-06T15:00:00.000Z';
const RESTORE_ISO = '2026-10-06T15:30:00.000Z';
const OVERDUE_SCAN_ISO = '2026-10-06T16:00:00.000Z';
const FOLLOW_UP_SCAN_ISO = '2026-10-07T15:00:00.000Z';
const MUCH_LATER_ISO = '2026-10-08T15:00:00.000Z';

const AUD_RE = /^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const { qaLead } = A7_USERS;

afterEach(async () => {
  await closeAllTestServers();
});

function breachEvents(repo, evaluationId) {
  return repo.list('auditEvents', {}).filter((e) => e.action === 'evaluation.sla_breached' && (!evaluationId || e.entityId === evaluationId));
}

// ---------------------------------------------------------------------------
// recordBreach inside the user transaction that closes the attempt

/** Two submitted HAVEN evaluations whose pooled reviews opened at 2026-10-05T14:00Z (deadline 2026-10-06T14:00Z). */
function reviewRepo(clockIso) {
  return buildEpisodeRepo({
    evaluations: [
      submittedForReview({ id: 'EV-1001', programCode: 'HAVEN', qas: A7_USERS.qas, n: 1 }),
      submittedForReview({ id: 'EV-1002', programCode: 'HAVEN', qas: A7_USERS.qas, n: 3 }),
    ],
    clockIso,
  });
}

/**
 * The QA Lead's Close (not escalated) of an overdue review, in one user
 * transaction: closes the review with breach documentation, appends the
 * action's audit event, then calls recordBreach `calls` times.
 */
function closeLateAndRecord(repo, { evaluationId = 'EV-1001', calls = 1, options = userTxOptions(qaLead) } = {}) {
  return repo.transact(async (tx) => {
    const current = await tx.get('evaluations', evaluationId);
    const review = openAttemptOf(current);
    const closed = closeOpenAttempt(current, {
      atIso: tx.now,
      closureReason: 'closed_not_escalated',
      actorUserId: qaLead.id,
      breach: validBreach(),
      activeCategories: ACTIVE_CATEGORIES,
    });
    await tx.update('evaluations', evaluationId, { ...closed, status: 'closed', closedAtIso: tx.now }, { baseVersion: current.version });
    await tx.appendAudit({
      action: 'evaluation.closed',
      entityType: 'evaluation',
      entityId: evaluationId,
      programCode: current.programCode,
      details: { closedAttemptId: review.id },
    });
    const evaluation = await tx.get('evaluations', evaluationId);
    const attempt = evaluation.slaAttempts.find((a) => a.id === review.id);
    const results = [];
    for (let i = 0; i < calls; i += 1) results.push(await recordBreach(tx, { evaluation, attempt, systemEffect: true }));
    return { attempt, results, requestId: options.requestId };
  }, options);
}

describe('recordBreach in the transaction that closes an attempt as noncompliant', () => {
  // @spec SLA-RECORD-002, SLA-RECORD-005
  it('appends evaluation.sla_breached as a system effect (null actor, System, source user) with the chain details, and returns its ID', async () => {
    const { repo } = await reviewRepo(LATE_ISO);
    const { value, commit } = await closeLateAndRecord(repo);

    expect(value.attempt.outcome).toBe('noncompliant');
    const [eventId] = value.results;
    expect(eventId).toMatch(AUD_RE);
    expect(commit.auditEventIds).toContain(eventId);

    const events = breachEvents(repo, 'EV-1001');
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.id).toBe(eventId);
    expect(event).toMatchObject({
      atIso: LATE_ISO,
      actorUserId: null,
      actorRole: null,
      actorNameSnapshot: 'System',
      source: 'user',
      jobName: null,
      requestId: value.requestId,
      action: 'evaluation.sla_breached',
      entityType: 'evaluation',
      entityId: 'EV-1001',
      programCode: 'HAVEN',
    });
    expect(event.details).toEqual({
      attemptId: value.attempt.id,
      chainRootAttemptId: value.attempt.id,
      stageType: 'qa_lead_review',
      deadlineIso: DEADLINE_ISO,
      breachedAtIso: DEADLINE_ISO,
    });
  });

  // @spec SLA-RECORD-005
  it('leaves the acting QA Lead on the action\'s own audit event and on the evaluation, only the breach record being a system effect', async () => {
    const { repo } = await reviewRepo(LATE_ISO);
    await closeLateAndRecord(repo);

    const actionEvent = repo.list('auditEvents', {}).find((e) => e.action === 'evaluation.closed' && e.entityId === 'EV-1001');
    expect(actionEvent.actorUserId).toBe(qaLead.id);
    expect(actionEvent.actorRole).toBe('qa_lead');
    expect(actionEvent.source).toBe('user');
    expect(repo.get('evaluations', 'EV-1001').updatedByUserId).toBe(qaLead.id);
    expect(breachEvents(repo, 'EV-1001')[0].actorUserId).toBeNull();
  });

  // @spec SLA-RECORD-004
  it('sets atIso to when the breach is recorded and details.breachedAtIso to the deadline, however late the close', async () => {
    const { repo } = await reviewRepo(MUCH_LATER_ISO);
    const { value } = await closeLateAndRecord(repo);

    const [event] = breachEvents(repo, 'EV-1001');
    expect(event.atIso).toBe(MUCH_LATER_ISO);
    expect(event.details.breachedAtIso).toBe(DEADLINE_ISO);
    expect(event.details.deadlineIso).toBe(DEADLINE_ISO);
    expect(value.attempt.breachedAtIso).toBe(DEADLINE_ISO);
    expect(value.attempt.deadlineIso).toBe(DEADLINE_ISO);
  });

  // @spec SLA-RECORD-003, SLA-RECORD-002
  it('returns null on a second call for the same chain in the same transaction, which already sees its own append', async () => {
    const { repo } = await reviewRepo(LATE_ISO);
    const { value, commit } = await closeLateAndRecord(repo, { calls: 2 });

    expect(value.results[0]).toMatch(AUD_RE);
    expect(value.results[1]).toBeNull();
    expect(breachEvents(repo, 'EV-1001')).toHaveLength(1);
    expect(commit.auditEventIds).toHaveLength(2);
  });

  // @spec SLA-RECORD-003
  it('returns null in a later transaction for a chain that already has its event, and commits nothing', async () => {
    const { repo, clock } = await reviewRepo(LATE_ISO);
    await closeLateAndRecord(repo);
    clock.set(MUCH_LATER_ISO);
    const revBefore = repo.storeRev();

    const { value: fromUser, commit: userCommit } = await repo.transact(async (tx) => {
      const evaluation = await tx.get('evaluations', 'EV-1001');
      const attempt = evaluation.slaAttempts.find((a) => a.stageType === 'qa_lead_review');
      return recordBreach(tx, { evaluation, attempt, systemEffect: true });
    }, userTxOptions(qaLead));
    const { value: fromJob, commit: jobCommit } = await repo.transact(async (tx) => {
      const evaluation = await tx.get('evaluations', 'EV-1001');
      const attempt = evaluation.slaAttempts.find((a) => a.stageType === 'qa_lead_review');
      return recordBreach(tx, { evaluation, attempt, systemEffect: false });
    }, jobTxOptions());

    expect(fromUser).toBeNull();
    expect(fromJob).toBeNull();
    expect(userCommit).toBeNull();
    expect(jobCommit).toBeNull();
    expect(repo.storeRev()).toBe(revBefore);
    expect(breachEvents(repo, 'EV-1001')).toHaveLength(1);
  });

  // @spec SLA-RECORD-003
  it('records each chain once: an event for another evaluation\'s chain does not block this one', async () => {
    const { repo } = await reviewRepo(LATE_ISO);
    const first = await closeLateAndRecord(repo, { evaluationId: 'EV-1002' });
    const second = await closeLateAndRecord(repo, { evaluationId: 'EV-1001' });

    expect(first.value.results[0]).toMatch(AUD_RE);
    expect(second.value.results[0]).toMatch(AUD_RE);
    expect(second.value.results[0]).not.toBe(first.value.results[0]);
    expect(breachEvents(repo).map((e) => e.details.chainRootAttemptId).sort()).toEqual(
      [first.value.attempt.chainRootAttemptId, second.value.attempt.chainRootAttemptId].sort(),
    );
  });
});

// ---------------------------------------------------------------------------
// The sla.scan breach record, and one event per chain across scan, action and continuation

const ACCOUNTS = [SCAN_ACCOUNTS.admin, SCAN_ACCOUNTS.qas, SCAN_ACCOUNTS.qaLead];
const DELETE_REASON = 'Duplicate draft entered by mistake.';

/** A HAVEN draft whose qas_submission opened at 2026-10-05T14:00Z (first save by the QAS). */
async function startDraftServer() {
  const { document, built } = await prepareSlaScanStore({
    programs: [{ code: 'HAVEN', name: 'Haven' }],
    accounts: ACCOUNTS,
    build: (ctx) => ({ draft: ctx.add(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.qas.id })) }),
  });
  const server = await startSlaScanServer({ document, accounts: ACCOUNTS, clockIso: '2026-10-05T14:00:00.000Z' });
  return { server, draft: built.draft, submission: openAttemptOf(built.draft) };
}

let scanRequestSeq = 0;

function adminTxOptions() {
  scanRequestSeq += 1;
  return {
    actor: buildStubActor(SCAN_ACCOUNTS.admin, { sessionId: 'test-session-admin', provider: 'test' }),
    source: 'user',
    requestId: `req-sla-a7-scan-${scanRequestSeq}`,
  };
}

/**
 * EVAL's Administrator draft deletion after the deadline, in one user
 * transaction: the open qas_submission is withdrawn (`draft_deleted`) with
 * breach documentation in one of HAVEN's active standard categories, the
 * draft is soft-deleted, and recordBreach runs as a system effect.
 */
function deleteDraftLate(server, evaluationId, atIso) {
  server.clock.set(atIso);
  const options = adminTxOptions();
  return server.repo.transact(async (tx) => {
    const current = await tx.get('evaluations', evaluationId);
    const open = openAttemptOf(current);
    const active = (await tx.list('breachCategories', {})).filter((c) => c.programCode === current.programCode && c.active === true);
    const standard = active.find((c) => c.kind === 'standard');
    const withdrawn = withdrawOpenAttempt(current, {
      atIso: tx.now,
      closureReason: 'draft_deleted',
      actorUserId: SCAN_ACCOUNTS.admin.id,
      breach: { breachCategoryId: standard.id, explanation: 'Queue volume exceeded capacity for the day.', otherReason: '' },
      activeCategories: active,
    });
    await tx.update(
      'evaluations',
      evaluationId,
      { ...withdrawn, deleted: { atIso: tx.now, byUserId: SCAN_ACCOUNTS.admin.id, reason: DELETE_REASON } },
      { baseVersion: current.version },
    );
    await tx.appendAudit({
      action: 'evaluation.deleted',
      entityType: 'evaluation',
      entityId: evaluationId,
      programCode: current.programCode,
      reason: DELETE_REASON,
      details: { closedAttemptId: open.id },
    });
    const evaluation = await tx.get('evaluations', evaluationId);
    const attempt = evaluation.slaAttempts.find((a) => a.id === open.id);
    const breachEventId = await recordBreach(tx, { evaluation, attempt, systemEffect: true });
    return { attempt, breachEventId, requestId: options.requestId };
  }, options);
}

/** EVAL's restore of the deleted draft: the withdrawn qas_submission continues, owned by the QAS again. */
function restoreDraft(server, evaluationId, atIso) {
  server.clock.set(atIso);
  const ids = fixtureIds(30);
  return server.repo.transact(async (tx) => {
    const current = await tx.get('evaluations', evaluationId);
    const continued = continueWithdrawnAttempt(
      { ...current, deleted: null },
      { atIso: tx.now, owner: defaultUserOwner(SCAN_ACCOUNTS.qas), directory: directoryOf(ACCOUNTS), ids },
    );
    await tx.update('evaluations', evaluationId, { ...continued, deleted: null }, { baseVersion: current.version });
    await tx.appendAudit({ action: 'evaluation.restored', entityType: 'evaluation', entityId: evaluationId, programCode: current.programCode, details: {} });
    return openAttemptOf(await tx.get('evaluations', evaluationId));
  }, adminTxOptions());
}

describe('sla.scan breach record', () => {
  // @spec SLA-RECORD-001, SLA-RECORD-004
  it('appends nothing while the attempt is due soon, then at overdue appends one event with the system actor and source job', async () => {
    const { server, draft, submission } = await startDraftServer();

    await server.runScanAt(DUE_SOON_SCAN_ISO);
    expect(server.breachEventsOf(draft)).toEqual([]);

    await server.runScanAt(OVERDUE_SCAN_ISO);
    const events = server.breachEventsOf(draft);
    expect(events).toHaveLength(1);
    expect(events[0].id).toMatch(AUD_RE);
    expect(events[0]).toMatchObject({
      atIso: OVERDUE_SCAN_ISO,
      actorUserId: null,
      actorRole: null,
      actorNameSnapshot: 'System',
      source: 'job',
      jobName: 'sla.scan',
      requestId: null,
      action: 'evaluation.sla_breached',
      entityType: 'evaluation',
      entityId: draft.id,
      programCode: 'HAVEN',
    });
    expect(events[0].details).toEqual({
      attemptId: submission.id,
      chainRootAttemptId: submission.id,
      stageType: 'qas_submission',
      deadlineIso: DEADLINE_ISO,
      breachedAtIso: DEADLINE_ISO,
    });
    expect(submission.deadlineIso).toBe(DEADLINE_ISO);
  });

  // @spec SLA-RECORD-001, SLA-RECORD-003
  it('appends no second event on later scans, overdue or at follow-up', async () => {
    const { server, draft } = await startDraftServer();

    await server.runScanAt(OVERDUE_SCAN_ISO);
    const [first] = server.breachEventsOf(draft);
    await server.runScanAt('2026-10-06T17:00:00.000Z');
    await server.runScanAt(FOLLOW_UP_SCAN_ISO);

    expect(server.breachEventsOf(draft)).toEqual([first]);
  });

  // @spec SLA-RECORD-001
  it('appends the event when the first scan to see the attempt runs at overdue_follow_up, as after the server was down', async () => {
    const { server, draft, submission } = await startDraftServer();
    expect(Date.parse(FOLLOW_UP_SCAN_ISO)).toBeGreaterThanOrEqual(Date.parse(submission.followUpAtIso));

    await server.runScanAt(FOLLOW_UP_SCAN_ISO);
    const events = server.breachEventsOf(draft);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      atIso: FOLLOW_UP_SCAN_ISO,
      actorUserId: null,
      source: 'job',
      jobName: 'sla.scan',
      action: 'evaluation.sla_breached',
      entityId: draft.id,
    });
    expect(events[0].details).toEqual({
      attemptId: submission.id,
      chainRootAttemptId: submission.id,
      stageType: 'qas_submission',
      deadlineIso: DEADLINE_ISO,
      breachedAtIso: DEADLINE_ISO,
    });
  });
});

describe('one breach event per attempt chain across scan, action and continuation', () => {
  // @spec SLA-RECORD-003, SLA-RECORD-002
  it('keeps the scan\'s event when the draft is later deleted late (recordBreach returns null) and restored, and the continuation is scanned overdue', async () => {
    const { server, draft, submission } = await startDraftServer();

    await server.runScanAt(OVERDUE_EARLY_ISO);
    const [scanEvent] = server.breachEventsOf(draft);
    expect(scanEvent.source).toBe('job');

    const { value: deleted } = await deleteDraftLate(server, draft.id, LATE_ISO);
    expect(deleted.attempt.outcome).toBe('noncompliant');
    expect(deleted.breachEventId).toBeNull();

    const { value: continuation } = await restoreDraft(server, draft.id, RESTORE_ISO);
    expect(continuation.chainRootAttemptId).toBe(submission.id);
    expect(continuation.deadlineIso).toBe(DEADLINE_ISO);

    await server.runScanAt(FOLLOW_UP_SCAN_ISO);
    expect(server.breachEventsOf(draft)).toEqual([scanEvent]);
  });

  // @spec SLA-RECORD-002, SLA-RECORD-003, SLA-RECORD-005
  it('records the late deletion as a user-source system effect, and neither recordBreach for the continuation nor the scan adds another', async () => {
    const { server, draft, submission } = await startDraftServer();

    const { value: deleted, commit } = await deleteDraftLate(server, draft.id, LATE_ISO);
    expect(deleted.breachEventId).toMatch(AUD_RE);
    expect(commit.auditEventIds).toContain(deleted.breachEventId);
    const [actionEvent] = server.breachEventsOf(draft);
    expect(actionEvent).toMatchObject({
      id: deleted.breachEventId,
      atIso: LATE_ISO,
      actorUserId: null,
      actorNameSnapshot: 'System',
      source: 'user',
      requestId: deleted.requestId,
    });
    expect(actionEvent.details).toEqual({
      attemptId: submission.id,
      chainRootAttemptId: submission.id,
      stageType: 'qas_submission',
      deadlineIso: DEADLINE_ISO,
      breachedAtIso: DEADLINE_ISO,
    });

    const { value: continuation } = await restoreDraft(server, draft.id, RESTORE_ISO);
    const { value: again, commit: againCommit } = await server.repo.transact(async (tx) => {
      const evaluation = await tx.get('evaluations', draft.id);
      return recordBreach(tx, { evaluation, attempt: evaluation.slaAttempts.find((a) => a.id === continuation.id), systemEffect: true });
    }, adminTxOptions());
    expect(again).toBeNull();
    expect(againCommit).toBeNull();

    await server.runScanAt(OVERDUE_SCAN_ISO);
    await server.runScanAt(FOLLOW_UP_SCAN_ISO);
    expect(server.breachEventsOf(draft)).toEqual([actionEvent]);
  });
});
