// Same-instant order of an evaluation's SLA timeline entries in
// src/domain/timeline.js (build slice 7, sub-slice 7b, area B6; decision G166
// in docs/research/slice7/decisions-7.md, slice-4 finding W14).
//
// Expected behavior comes from the evaluation workflow design (Evaluation
// Timeline Data: entries sort by `atIso`, then a fixed kind order so that a
// decision precedes the SLA attempt it opens) as G166 refines it: non-SLA
// kinds keep the kind order; between two `sla_*` entries at one instant the
// order is the attempts' order first, then the phase within an attempt:
// opened, reassigned, breached, closed; every `sla_*` entry still follows
// every decision at that instant, so the order stays total. The page renders
// `timeline` as EVAL builds it (UI-PAGE-TIME-001), so this order is the order
// the reader sees.
//
// Contract choices where no design fixes the detail:
//   - "Attempt order" is the attempts' position in `slaAttempts`, the order
//     the server appends them (each new attempt opens after the previous one
//     closes). Two attempts of one test may start at the same instant (the
//     frozen e2e clock), so the order cannot come from `startedAtIso`.
//   - Attempt IDs are chosen so that the later attempt's ID sorts first as
//     text, and the reassignment's ownership entry ID sorts before its
//     attempt's ID, so an order that falls back to `key` fails here.
//   - `sla_started` carries no attempt and is not an attempt entry; the
//     records below give it no same-instant neighbour.
//
// Staged under tests/_pending/slice7/domain/; the 7b pre-flight moves it to
// tests/domain/, beside evaluation-timeline.test.js, so the imports below are
// relative to that place.
//
// Vitest project 'server' (node environment). Test data only: every ID and
// name is synthetic.
import { describe, expect, it } from 'vitest';

import { buildEvaluationTimeline } from '../../src/domain/timeline.js';

const QAS_ID = 'USR-01JA0000000000000000000Q01';
const LEAD_ID = 'USR-01JA0000000000000000000L01';
const ADMIN_ID = 'USR-01JA0000000000000000000A01';

// The later attempt's ID sorts before the earlier one's.
const FIRST = 'ATT-01JA00000000000000000000Z9';
const SECOND = 'ATT-01JA00000000000000000000A1';

/** Day 5 of October 2026, 10:00 in New York: the instant every tie below happens at. */
const T = '2026-10-05T14:00:00.000Z';
const EARLIER = '2026-10-02T14:00:00.000Z';
const CREATED = '2026-10-01T14:00:00.000Z';

function owner(id, { kind = 'user', userId = LEAD_ID, assignedAtIso, releasedAtIso = null, reason = 'attempt_opened', assignedByUserId = null }) {
  return {
    id,
    ownerKind: kind,
    ownerUserId: kind === 'user' ? userId : null,
    ownerRole: kind === 'role_pool' ? 'qa_lead' : null,
    ownerNameSnapshot: kind === 'user' ? 'Test QA Lead One' : 'qa_lead',
    assignedAtIso,
    releasedAtIso,
    reason,
    assignedByUserId,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

/** A stored SLA attempt with the fields the timeline reads. */
function attempt(id, stageType, startedAtIso, { ownershipHistory, closedAtIso = null, breachedAtIso = null, outcome = null, closureKind = null, closedByUserId = null, breach = null }) {
  return {
    id,
    programCode: 'HAVEN',
    stageType,
    attemptNumber: 1,
    startedAtIso,
    deadlineIso: '2026-10-06T14:00:00.000Z',
    ownershipHistory,
    closedAtIso,
    closureKind,
    closedByUserId,
    outcome,
    breachedAtIso,
    breach,
    breachDocumentationStatus: breach ? 'documented' : null,
  };
}

/** A pool-opened attempt reassigned to the QA Lead at `atIso` by the Administrator. */
function reassignedAt(atIso, startedAtIso) {
  return [
    owner('OWN-01JA00000000000000000000P1', { kind: 'role_pool', assignedAtIso: startedAtIso, releasedAtIso: atIso }),
    owner('OWN-01JA00000000000000000000A0', { assignedAtIso: atIso, reason: 'reassigned', assignedByUserId: ADMIN_ID }),
  ];
}

function evaluation(slaAttempts, extra = {}) {
  return {
    id: 'EV-1090',
    programCode: 'HAVEN',
    status: 'submitted',
    createdAtIso: CREATED,
    createdByUserId: QAS_ID,
    versions: [],
    reviewDecisions: [],
    slaAttempts,
    ...extra,
  };
}

function submittedVersion(atIso) {
  return { id: 'VER-01JA0000000000000000000001', versionNumber: 1, reasonKey: 'submitted', createdAtIso: atIso, createdByUserId: QAS_ID, createdByRole: 'qas' };
}

/** The attempt entries at `atIso`, as `{kind}:{attemptId}` in timeline order. */
function slaAt(record, atIso = T) {
  return buildEvaluationTimeline(record, [])
    .filter((e) => e.atIso === atIso && e.attemptId)
    .map((e) => `${e.kind}:${e.attemptId}`);
}

// G166's spec ID joins EVAL-TIMELINE-013 on these tests once the evaluation workflow specs carry it.
describe('same-instant order of SLA attempt entries', () => {
  // @spec EVAL-TIMELINE-013, EVAL-TIMELINE-016
  it('lists an attempt opened and closed at one instant as opened, then closed', () => {
    const record = evaluation([
      attempt(FIRST, 'qas_submission', T, {
        ownershipHistory: [owner('OWN-01JA00000000000000000000Q1', { userId: QAS_ID, assignedAtIso: T, releasedAtIso: T })],
        closedAtIso: T,
        closureKind: 'completed',
        closedByUserId: QAS_ID,
        outcome: 'compliant',
      }),
    ]);
    expect(slaAt(record)).toEqual([`sla_opened:${FIRST}`, `sla_closed:${FIRST}`]);
  });

  // @spec EVAL-TIMELINE-013, EVAL-TIMELINE-016
  it('lists an attempt opened and reassigned at one instant as opened, then reassigned', () => {
    const record = evaluation([attempt(FIRST, 'qa_lead_review', T, { ownershipHistory: reassignedAt(T, T) })]);
    expect(slaAt(record)).toEqual([`sla_opened:${FIRST}`, `sla_reassigned:${FIRST}`]);
  });

  // @spec EVAL-TIMELINE-013, EVAL-TIMELINE-016
  it('lists one attempt reassigned, breached and closed at one instant in that phase order', () => {
    const record = evaluation([
      attempt(FIRST, 'qa_lead_review', EARLIER, {
        ownershipHistory: reassignedAt(T, EARLIER),
        breachedAtIso: T,
        closedAtIso: T,
        closureKind: 'completed',
        closedByUserId: LEAD_ID,
        outcome: 'noncompliant',
        breach: { breachCategoryId: 'BRC-01JA0000000000000000000001', categoryLabelSnapshot: 'Workload', explanation: 'Queue backlog.', otherReason: null, documentedByUserId: LEAD_ID, documentedAtIso: T },
      }),
    ]);
    expect(slaAt(record)).toEqual([`sla_reassigned:${FIRST}`, `sla_breached:${FIRST}`, `sla_closed:${FIRST}`]);
    expect(slaAt(record, EARLIER)).toEqual([`sla_opened:${FIRST}`]);
  });

  // @spec EVAL-TIMELINE-013, EVAL-TIMELINE-016
  it("lists every entry of an earlier attempt before a later attempt's entries at the same instant", () => {
    const record = evaluation([
      attempt(FIRST, 'qas_submission', EARLIER, {
        ownershipHistory: [owner('OWN-01JA00000000000000000000Q1', { userId: QAS_ID, assignedAtIso: EARLIER, releasedAtIso: T })],
        closedAtIso: T,
        closureKind: 'completed',
        closedByUserId: QAS_ID,
        outcome: 'noncompliant',
        breachedAtIso: T,
      }),
      attempt(SECOND, 'qa_lead_review', T, { ownershipHistory: reassignedAt(T, T) }),
    ]);
    expect(slaAt(record)).toEqual([`sla_breached:${FIRST}`, `sla_closed:${FIRST}`, `sla_opened:${SECOND}`, `sla_reassigned:${SECOND}`]);
  });

  // The frozen-clock shape of the slice-7 browser scenarios: created and submitted in one request, then reassigned.
  // @spec EVAL-TIMELINE-013, EVAL-TIMELINE-016
  it('keeps the kind order for non-SLA entries and puts the decision before every SLA entry at one instant', () => {
    const record = evaluation(
      [
        attempt(FIRST, 'qas_submission', T, {
          ownershipHistory: [owner('OWN-01JA00000000000000000000Q1', { userId: QAS_ID, assignedAtIso: T, releasedAtIso: T })],
          closedAtIso: T,
          closureKind: 'completed',
          closedByUserId: QAS_ID,
          outcome: 'compliant',
        }),
        attempt(SECOND, 'qa_lead_review', T, { ownershipHistory: reassignedAt(T, T) }),
      ],
      { createdAtIso: T, versions: [submittedVersion(T)] },
    );
    const entries = buildEvaluationTimeline(record, []).filter((e) => e.atIso === T);
    expect(entries.map((e) => (e.attemptId ? `${e.kind}:${e.attemptId}` : e.kind))).toEqual([
      'created',
      'submitted',
      `sla_opened:${FIRST}`,
      `sla_closed:${FIRST}`,
      `sla_opened:${SECOND}`,
      `sla_reassigned:${SECOND}`,
    ]);
  });

  // @spec EVAL-TIMELINE-013, EVAL-TIMELINE-016
  it('gives the same order on every build of the same record', () => {
    const record = evaluation([
      attempt(FIRST, 'qas_submission', T, {
        ownershipHistory: [owner('OWN-01JA00000000000000000000Q1', { userId: QAS_ID, assignedAtIso: T, releasedAtIso: T })],
        closedAtIso: T,
        closureKind: 'completed',
        closedByUserId: QAS_ID,
        outcome: 'compliant',
      }),
      attempt(SECOND, 'qa_lead_review', T, { ownershipHistory: reassignedAt(T, T) }),
    ]);
    const keys = () => buildEvaluationTimeline(record, []).map((e) => e.key);
    expect(keys()).toEqual(keys());
  });
});
