// @vitest-environment node
//
// API tests for the evaluation timeline in the record read,
// GET /api/evaluations/:id (sub-slice 3a, area A3).
//
// Expected behavior comes from:
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md,
//     Evaluation Timeline Data (the server includes the entries
//     buildEvaluationTimeline returns in GET /api/evaluations/:id; sources,
//     sort rule, no patient identifiers, kind keys only) and Endpoints (the
//     read row: the record projection plus `timeline`);
//   - docs/research/slice3/decisions-3.md G43: the server reads the
//     evaluation's audit events with queryAudit(repo, { entityType:
//     'evaluation', entityId }) from server/audit/audit-store.js and passes
//     them, with the stored record, to buildEvaluationTimeline in
//     src/domain/timeline.js;
//   - docs/intent/data-platform/data-platform-design.md, the response
//     envelope (`data` holds the record).
//
// Setup: the whole assembly on a copy of the default full seed (PRNG seed
// 20261008, anchor 2026-10-08T16:00:00Z) through startSeededAppServer, read
// as the seeded Administrator, who can see every evaluation. Records are
// picked by query over the committed store, never by a hard-coded ID: one
// with a rework round (a return decision and a resubmission), one with a
// coaching return, every one with an Administrator reopening, one deleted
// and restored, and one with a breached SLA attempt.
//
// Contract choices where no design fixes the detail:
//   - The expected timeline is buildEvaluationTimeline(stored record, the
//     committed audit events queryAudit returns for it); the read leaves the
//     store unchanged, so the server sees the same inputs.
//   - The resubmitted entry carries the rework entry's paths as strings or
//     `{ path }` objects.
//
// Final location: tests/api/evaluations/timeline-read.test.js (imports are
// relative to that location).
//
// Test data only: the seeded store is synthetic. Vitest project 'api'.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { queryAudit } from '../../../server/audit/audit-store.js';
import { buildEvaluationTimeline, TIMELINE_KINDS } from '../../../src/domain/timeline.js';

import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

let server;
let admin;
/** Picked evaluations, by feature: { label: stored record }. */
const picked = {};
/** The timeline each picked evaluation's read answered, by evaluation ID. */
const timelines = new Map();

function pick(label, predicate) {
  const found = server.records('evaluations').find(predicate);
  if (!found) throw new Error(`The full seed has no evaluation ${label}.`);
  return found;
}

async function auditOf(evaluationId) {
  return queryAudit(server.repo, { entityType: 'evaluation', entityId: evaluationId });
}

/** Every MRN the stored record holds: the working copy and every version. */
function mrnsOf(evaluation) {
  return [evaluation.content?.mrn, ...(evaluation.versions ?? []).map((v) => v.content?.mrn)].filter((mrn) => typeof mrn === 'string' && mrn.length > 0);
}

const ofKind = (entries, kind) => entries.filter((e) => e.kind === kind);
const pathOf = (p) => (typeof p === 'string' ? p : p.path);

beforeAll(async () => {
  server = await startSeededAppServer({ run: await fullSeed() });
  admin = await server.signInAs('administrator');

  picked.rework = pick('with a returned and resubmitted rework round', (e) =>
    (e.reviewDecisions ?? []).some((d) => d.decision === 'returned_for_rework')
    && (e.reworkHistory ?? []).some((r) => r.kind === 'resubmitted' && (r.changedPaths ?? []).length > 0));
  picked.coachingReturn = pick('with a coaching return', (e) => (e.coachingHistory ?? []).some((c) => c.endedKind === 'returned_to_operations'));
  const restoredEvent = (await queryAudit(server.repo, { action: 'evaluation.restored' }))[0];
  if (!restoredEvent) throw new Error('The full seed has no restored evaluation.');
  picked.restored = pick('that was restored', (e) => e.id === restoredEvent.entityId);
  picked.breached = pick('with a breached SLA attempt', (e) => (e.slaAttempts ?? []).some((a) => a.breachedAtIso));
  const reopened = server.records('evaluations').filter((e) => (e.administrativeReopenings ?? []).length > 0);
  if (reopened.length === 0) throw new Error('The full seed has no reopened evaluation.');
  reopened.forEach((e, i) => {
    picked[`reopened${i}`] = e;
  });

  for (const evaluation of Object.values(picked)) {
    if (timelines.has(evaluation.id)) continue;
    const res = await admin.client.get(`/api/evaluations/${evaluation.id}`);
    if (res.status !== 200) throw new Error(`GET /api/evaluations/${evaluation.id} answered ${res.status}: ${res.text}`);
    timelines.set(evaluation.id, res.body.data.timeline);
  }
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('GET /api/evaluations/:id includes the timeline', () => {
  // @spec EVAL-TIMELINE-001
  it('answers timeline as the entries buildEvaluationTimeline builds from the stored record and its audit events', async () => {
    for (const evaluation of Object.values(picked)) {
      const timeline = timelines.get(evaluation.id);
      expect(Array.isArray(timeline), evaluation.id).toBe(true);
      expect(timeline.length).toBeGreaterThan(0);
      const stored = server.records('evaluations').find((e) => e.id === evaluation.id);
      expect(timeline, evaluation.id).toEqual(buildEvaluationTimeline(stored, await auditOf(evaluation.id)));
    }
  });

  // @spec EVAL-TIMELINE-002, EVAL-TIMELINE-003, EVAL-TIMELINE-013, EVAL-TIMELINE-015
  it('answers unique keys, the actor fields on every entry, kind keys only and entries in atIso order', () => {
    for (const [id, timeline] of timelines) {
      expect(new Set(timeline.map((e) => e.key)).size, id).toBe(timeline.length);
      for (const entry of timeline) {
        expect(entry.key).toMatch(/^[^:\s]+:[^:\s]+:[^:\s]+$/);
        expect(TIMELINE_KINDS).toContain(entry.kind);
        expect(entry).toHaveProperty('actorUserId');
        expect(entry).toHaveProperty('actorNameSnapshot');
        expect(entry).toHaveProperty('actorRole');
        expect(entry).not.toHaveProperty('label');
      }
      const times = timeline.map((e) => Date.parse(e.atIso));
      expect(times, id).toEqual([...times].sort((x, y) => x - y));
    }
  });

  // @spec EVAL-TIMELINE-014
  it('answers no MRN of the record in any timeline entry', () => {
    let checked = 0;
    for (const evaluation of Object.values(picked)) {
      const text = JSON.stringify(timelines.get(evaluation.id));
      for (const mrn of mrnsOf(evaluation)) {
        expect(text, evaluation.id).not.toContain(mrn);
        checked += 1;
      }
      expect(text).not.toMatch(/"(mrn|patient[A-Za-z]*)"\s*:/i);
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('the seeded history in the timeline', () => {
  // @spec EVAL-TIMELINE-004
  it('starts with created at the record creation and sla_started at the first encounter save', () => {
    const evaluation = picked.rework;
    const timeline = timelines.get(evaluation.id);
    expect(ofKind(timeline, 'created')).toHaveLength(1);
    expect(ofKind(timeline, 'created')[0].atIso).toBe(evaluation.createdAtIso);
    expect(ofKind(timeline, 'sla_started').map((e) => e.atIso)).toEqual([evaluation.encounterFirstEnteredAtIso]);
  });

  // @spec EVAL-TIMELINE-005, EVAL-TIMELINE-006, EVAL-TIMELINE-007
  it('shows each rework round as one return entry with its reason and one resubmission entry with its changed paths', () => {
    const evaluation = picked.rework;
    const timeline = timelines.get(evaluation.id);
    const returns = evaluation.reworkHistory.filter((r) => r.kind === 'returned' && r.source === 'qa_lead_return');
    const decisions = evaluation.reviewDecisions.filter((d) => d.decision === 'returned_for_rework');
    expect(ofKind(timeline, 'returned_for_rework')).toHaveLength(decisions.length);
    for (const entry of returns) {
      expect(ofKind(timeline, 'returned_for_rework').filter((e) => e.atIso === entry.returnedAtIso && e.reason === entry.returnReason)).toHaveLength(1);
    }
    const resubmissions = evaluation.reworkHistory.filter((r) => r.kind === 'resubmitted');
    expect(ofKind(timeline, 'resubmitted')).toHaveLength(resubmissions.length);
    for (const entry of resubmissions) {
      const [found] = ofKind(timeline, 'resubmitted').filter((e) => e.versionNumber === entry.resubmittedVersionNumber);
      expect(found.atIso).toBe(entry.resubmittedAtIso);
      expect(found.changedPaths.map(pathOf)).toEqual(entry.changedPaths.map(pathOf));
    }
    const submissions = evaluation.versions.filter((v) => v.reasonKey === 'submitted');
    expect(ofKind(timeline, 'submitted')).toHaveLength(submissions.length);
  });

  // @spec EVAL-TIMELINE-008
  it('shows each returned coaching attempt as coaching_returned with its reason', () => {
    const evaluation = picked.coachingReturn;
    const timeline = timelines.get(evaluation.id);
    const returned = evaluation.coachingHistory.filter((c) => c.endedKind === 'returned_to_operations');
    expect(ofKind(timeline, 'coaching_returned')).toHaveLength(returned.length);
    for (const entry of returned) {
      expect(ofKind(timeline, 'coaching_returned').filter((e) => e.atIso === entry.endedAtIso && e.reason === entry.endedReason)).toHaveLength(1);
    }
    const submittedAttempts = [...evaluation.coachingHistory, evaluation.coachingResponse].filter((c) => c?.submittedAtIso);
    expect(ofKind(timeline, 'coaching_submitted')).toHaveLength(submittedAttempts.length);
    if (evaluation.closure?.kind === 'coaching_accepted') {
      expect(ofKind(timeline, 'coaching_accepted').map((e) => e.atIso)).toEqual([evaluation.closure.atIso]);
    }
  });

  // @spec EVAL-TIMELINE-009, EVAL-REOPEN-013
  it('shows each Administrator reopening once, with its reason, at the version it created', () => {
    const reopened = Object.entries(picked).filter(([label]) => label.startsWith('reopened')).map(([, e]) => e);
    expect(reopened.length).toBeGreaterThan(0);
    for (const evaluation of reopened) {
      const timeline = timelines.get(evaluation.id);
      expect(ofKind(timeline, 'reopened'), evaluation.id).toHaveLength(evaluation.administrativeReopenings.length);
      for (const reopening of evaluation.administrativeReopenings) {
        const [entry] = ofKind(timeline, 'reopened').filter((e) => e.atIso === reopening.reopenedAtIso);
        expect(entry.reason).toBe(reopening.reason);
        expect(entry.versionNumber).toBe(reopening.createdVersionNumber);
        expect(entry.destination).toBe(reopening.destination);
        expect(entry.actorUserId).toBe(reopening.actorUserId);
      }
    }
  });

  // @spec EVAL-TIMELINE-011
  it('shows sla_opened for every attempt, sla_closed with its outcome for every closed one and sla_breached at breachedAtIso', () => {
    for (const evaluation of [picked.rework, picked.breached]) {
      const timeline = timelines.get(evaluation.id);
      for (const attempt of evaluation.slaAttempts) {
        const opened = ofKind(timeline, 'sla_opened').filter((e) => e.attemptId === attempt.id);
        expect(opened).toHaveLength(1);
        expect(opened[0]).toMatchObject({ atIso: attempt.startedAtIso, stageType: attempt.stageType });
        const closed = ofKind(timeline, 'sla_closed').filter((e) => e.attemptId === attempt.id);
        expect(closed).toHaveLength(attempt.closedAtIso ? 1 : 0);
        if (attempt.closedAtIso) {
          expect(closed[0]).toMatchObject({ atIso: attempt.closedAtIso, outcome: attempt.outcome });
          if (attempt.breach) expect(closed[0].breachCategoryLabelSnapshot).toBe(attempt.breach.categoryLabelSnapshot);
        }
        const breached = ofKind(timeline, 'sla_breached').filter((e) => e.attemptId === attempt.id);
        expect(breached.map((e) => e.atIso)).toEqual(attempt.breachedAtIso ? [attempt.breachedAtIso] : []);
      }
    }
  });

  // @spec EVAL-TIMELINE-012
  it('shows the deletion and the restore of a restored draft from its audit events', async () => {
    const evaluation = picked.restored;
    const timeline = timelines.get(evaluation.id);
    const events = await auditOf(evaluation.id);
    for (const action of ['deleted', 'restored']) {
      const expected = events.filter((e) => e.action === `evaluation.${action}`);
      expect(expected.length).toBeGreaterThan(0);
      expect(ofKind(timeline, action).map((e) => [e.atIso, e.actorUserId])).toEqual(expected.map((e) => [e.atIso, e.actorUserId]));
    }
  });
});
