// @vitest-environment node
//
// API tests for the SLA compliance query after a real reassignment (build
// slice 7, sub-slice 7c, area C3): an Administrator reassigns the open QA
// Lead Review attempt of seeded submitted evaluations through the evaluation
// action `reassignSlaOwner`, then POST /api/reports/queries/slaAttempts
// (server/services/reports/slaAttempts.js) returns the attempt row whose
// stored attempt carries the new ownership entry: its owner, reason,
// reassigning user and instant, its `alreadyDueSoonAtAssignment` and
// `alreadyOverdueAtAssignment` flags, the prior entry released at the same
// instant, and the deadline instants unchanged. These are the fields the
// attempt detail shows as the attempt's ownership periods and reassignment
// history.
//
// Staged under tests/_pending/slice7/api/reports/; the 7c pre-flight moves it
// to tests/api/reports/ (decision G173), so the imports below are relative to
// that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md (SLA
// Compliance Reporting, Attempt detail: every attempt field SLA defines,
// including ownership periods and reassignment history; Decisions row
// "Attempt detail history": the ownership entries with their flags),
// docs/intent/sla/sla-design.md (Owner model: the ownership entry fields;
// Active Attempt Reassignment, Effects in one transaction: release the
// current entry, append the new one with a new `OWN-` ID,
// `alreadyDueSoonAtAssignment` true when the live state is `due_soon`,
// `overdue` or `overdue_follow_up`, `alreadyOverdueAtAssignment` true when it
// is `overdue` or `overdue_follow_up`, keep `deadlineIso`, `dueSoonAtIso` and
// `followUpAtIso`) and decision G175 of docs/research/slice7/decisions-7.md
// (QA Lead stages moved between the QA Lead pool and the named QA Lead).
// The response contract is the one tests/api/reports/sla-attempts.test.js
// fixes: `data.rows[i]` is `{ attemptId, evaluationId, outcome, liveState,
// breach, attempt }`, `attempt` the stored SLA attempt.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (Thursday 2026-10-08, 12:00 in New York). The seed's
// submitted evaluations with an open QA Lead Review are picked at run time by
// their stored state, never by a hard-coded ID; the test reassigns the first
// overdue one and the first one that is not overdue, so both flag rules run
// when the seed holds both.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { attemptLiveState } from '../../../src/domain/sla.js';

import { minuteOf, SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const REASON = 'Moved to cover the review backlog while the pool is short.';
const OWN_ID = /^OWN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const OVERDUE_STATES = Object.freeze(['overdue', 'overdue_follow_up']);

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Store reads

const openReviewOf = (evaluation) => (evaluation.slaAttempts ?? []).find((a) => a.closedAtIso == null && a.stageType === 'qa_lead_review') ?? null;

function storedEvaluation(id) {
  return structuredClone(server.records('evaluations').find((e) => e.id === id) ?? null);
}

/** Every live submitted evaluation with an open QA Lead Review, with that attempt's live state now. */
function reviewCandidates() {
  const now = server.nowIso();
  return server
    .records('evaluations')
    .filter((e) => !e.deleted && e.status === 'submitted' && openReviewOf(e))
    .map((e) => ({ id: e.id, liveState: attemptLiveState(openReviewOf(e), now) }));
}

/** The first overdue candidate and the first that is not overdue, whichever exist. */
function picks() {
  const candidates = reviewCandidates();
  return [candidates.find((c) => OVERDUE_STATES.includes(c.liveState)), candidates.find((c) => !OVERDUE_STATES.includes(c.liveState))].filter(Boolean);
}

// ---------------------------------------------------------------------------
// Actions and queries

/** The QA Lead pool when a named user owns the attempt now, else the seeded QA Lead. */
async function nextOwnerFor(attempt) {
  const current = attempt.ownershipHistory.at(-1);
  if (current.ownerKind === 'user') return { ownerKind: 'role_pool', ownerUserId: null };
  const lead = await server.sessionFor('qa_lead');
  return { ownerKind: 'user', ownerUserId: lead.user.id };
}

async function reassign(id, newOwner) {
  const admin = await server.sessionFor('administrator');
  const before = storedEvaluation(id);
  const attempt = openReviewOf(before);
  const res = await admin.client.action('evaluations', id, 'reassignSlaOwner', { baseVersion: before.version, attemptId: attempt.id, newOwner, reason: REASON });
  expect(res.status, `reassigning ${id}: ${res.text}`).toBe(200);
  return { before, attempt, admin };
}

/** The slaAttempts row of `attemptId` as `roleKey`, paging through every QA Lead Review row of the seeded period. */
async function rowAs(roleKey, attemptId) {
  let cursor;
  let first = null;
  for (let pages = 0; pages < 100; pages += 1) {
    const res = await server.queryAs(roleKey, 'slaAttempts', { ...SEEDED_PERIOD, stageTypes: ['qa_lead_review'], limit: 200, ...(cursor ? { cursor } : {}) });
    expect(res.status, `slaAttempts as ${roleKey}: ${res.text}`).toBe(200);
    first ??= res.body;
    const row = res.body.data.rows.find((r) => r.attemptId === attemptId);
    if (row) return { row, data: first.data };
    cursor = res.body.meta.nextCursor;
    if (!cursor) break;
  }
  throw new Error(`slaAttempts as ${roleKey} returned no row for ${attemptId}.`);
}

// ---------------------------------------------------------------------------

describe('slaAttempts after a reassignment', () => {
  it('the seed holds submitted evaluations with an open QA Lead Review, at least one of them overdue (G175)', () => {
    const candidates = reviewCandidates();
    expect(candidates.length, 'a submitted evaluation with an open QA Lead Review').toBeGreaterThan(0);
    expect(candidates.some((c) => OVERDUE_STATES.includes(c.liveState)), 'an overdue QA Lead Review').toBe(true);
  });

  // @spec RPT-COMPLY-011
  it("returns the reassigned attempt with the new ownership entry, its reason, reassigning user and instant, the prior entry released then, and the deadline unchanged", async () => {
    const chosen = picks();
    expect(chosen.length).toBeGreaterThan(0);
    for (const { id, liveState } of chosen) {
      const newOwner = await nextOwnerFor(openReviewOf(storedEvaluation(id)));
      const { attempt: prior, admin } = await reassign(id, newOwner);
      const reassignedAt = server.nowIso();

      for (const roleKey of ['qa_lead', 'program_director', 'administrator']) {
        const { row, data } = await rowAs(roleKey, prior.id);
        const label = `${roleKey} ${id} (${liveState})`;
        expect(data.asOfIso, label).toBe(minuteOf(server.nowIso()));
        expect(row.evaluationId, label).toBe(id);

        // The row's stored attempt is the attempt as the store now holds it.
        const stored = openReviewOf(storedEvaluation(id));
        expect(stored.id, label).toBe(prior.id);
        expect(row.attempt, label).toEqual(stored);

        const history = row.attempt.ownershipHistory;
        expect(history, label).toHaveLength(prior.ownershipHistory.length + 1);
        const added = history.at(-1);
        const released = history.at(-2);
        const priorCurrent = prior.ownershipHistory.at(-1);

        // Earlier periods are kept; the one current before the reassignment is released at its instant.
        expect(history.slice(0, -2), label).toEqual(prior.ownershipHistory.slice(0, -1));
        expect({ ...released, releasedAtIso: null }, label).toEqual({ ...priorCurrent, releasedAtIso: null });
        expect(Date.parse(released.releasedAtIso), label).toBe(Date.parse(reassignedAt));

        // The new period: its own ID, owner, reason, reassigning user and instant, still current.
        expect(added.id, label).toMatch(OWN_ID);
        expect(prior.ownershipHistory.map((e) => e.id), label).not.toContain(added.id);
        expect(added.ownerKind, label).toBe(newOwner.ownerKind);
        expect(added.ownerUserId ?? null, label).toBe(newOwner.ownerUserId);
        expect(added.ownerRole, label).toBe('qa_lead');
        expect(added.reason, label).toBe(REASON);
        expect(added.assignedByUserId, label).toBe(admin.user.id);
        expect(Date.parse(added.assignedAtIso), label).toBe(Date.parse(reassignedAt));
        expect(added.releasedAtIso ?? null, label).toBeNull();

        // The deadline and its alert instants stay; so do the live state and outcome the row reports.
        for (const field of ['startedAtIso', 'dueSoonAtIso', 'deadlineIso', 'followUpAtIso', 'allowanceBusinessHours']) {
          expect(row.attempt[field], `${label} ${field}`).toEqual(prior[field]);
        }
        expect(row.liveState, label).toBe(liveState);
        expect(row.attempt.closedAtIso ?? null, label).toBeNull();
      }
    }
  });

  // @spec RPT-COMPLY-011
  it('carries alreadyDueSoonAtAssignment and alreadyOverdueAtAssignment as the live state at the reassignment instant sets them', async () => {
    const chosen = picks();
    expect(chosen.length).toBeGreaterThan(0);
    for (const { id, liveState } of chosen) {
      const newOwner = await nextOwnerFor(openReviewOf(storedEvaluation(id)));
      const { attempt: prior } = await reassign(id, newOwner);
      const { row } = await rowAs('administrator', prior.id);
      const added = row.attempt.ownershipHistory.at(-1);
      const label = `${id} (${liveState})`;
      expect(added.alreadyDueSoonAtAssignment, label).toBe(liveState !== 'on_track');
      expect(added.alreadyOverdueAtAssignment, label).toBe(OVERDUE_STATES.includes(liveState));
      // The entry the attempt opened with keeps both flags false.
      expect(row.attempt.ownershipHistory[0].alreadyDueSoonAtAssignment, label).toBe(false);
      expect(row.attempt.ownershipHistory[0].alreadyOverdueAtAssignment, label).toBe(false);
    }
  });
});
