// @vitest-environment node
//
// Server test that active time is never an SLA input to the `sla.scan` job
// (sub-slice 2d).
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Allowance
// usage: "Active-time measurements that forms record on versions, review
// decisions or coaching responses are workforce measurements, not SLA
// inputs. Deadlines, outcomes, live states, alerts, usage and compliance are
// computed only from attempt records, their calendar snapshots and server
// time." EVAL stores those measurements in `evaluation.activeTime[]`
// (evaluation-workflow design, `activeTime[]`); this test carries both
// shapes, the EVAL array and per-version, per-decision and coaching
// `activeSeconds`.
//
// Scenario: two submitted OTHER evaluations with the same Critical
// `qa_lead_review` (pooled, no QA Lead in OTHER), opened at the same instant.
// One carries active-time fields and one does not. Each scan at an overdue
// time and then at the follow-up time must treat both the same: the same
// request kinds and types, the same episodes and the same breach records,
// once evaluation, attempt and ownership-entry IDs are set aside.
//
// Test data only. Vitest project 'server' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  prepareSlaScanStore,
  requestsFor,
  SCAN_ACCOUNTS,
  startSlaScanServer,
} from '../../helpers/server/sla-scan-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const OPEN_ISO = '2026-10-05T14:00:00.000Z';
// Critical: 2 business hours, deadline 2026-10-05T16:00Z; follow-up 9 business hours later.
const OVERDUE_ISO = '2026-10-05T17:00:00.000Z';
const FOLLOW_UP_ISO = '2026-10-06T19:00:00.000Z';

const ACCOUNTS = [SCAN_ACCOUNTS.admin, SCAN_ACCOUNTS.qas, SCAN_ACCOUNTS.qaLead, SCAN_ACCOUNTS.outsider];

let server;
let plain;
let measured;
let runs;

/** Adds active-time fields of both shapes, with large values, to an evaluation. */
function withActiveTime(evaluation) {
  const [submission, review] = evaluation.slaAttempts;
  return {
    ...evaluation,
    activeTime: [
      { attemptId: submission.id, stageType: 'qas_submission', userId: SCAN_ACCOUNTS.outsider.id, activeSeconds: 86_400, reportCount: 12, firstReportedAtIso: OPEN_ISO, lastReportedAtIso: OPEN_ISO, methodKey: 'focus', source: 'client' },
      { attemptId: review.id, stageType: 'qa_lead_review', userId: SCAN_ACCOUNTS.qaLead.id, activeSeconds: 1, reportCount: 1, firstReportedAtIso: OPEN_ISO, lastReportedAtIso: OPEN_ISO, methodKey: 'focus', source: 'client' },
    ],
    versions: [{ versionNumber: 1, activeSeconds: 86_400 }],
    reviewDecisions: [{ decision: 'returned', activeSeconds: 3_600 }],
    coachingResponse: { activeSeconds: 7_200 },
  };
}

/** A run's result for one evaluation with its own IDs replaced by placeholders. */
function normalized(value, evaluation) {
  let text = JSON.stringify(value);
  const ids = [evaluation.id, ...evaluation.slaAttempts.flatMap((a) => [a.id, ...a.ownershipHistory.map((e) => e.id)])];
  ids.forEach((id, index) => {
    text = text.split(id).join(`<id${index}>`);
  });
  return JSON.parse(text);
}

/** What a scan run did for one evaluation: its requests, its episodes and its breach records. */
function effectsOf(run, evaluation) {
  const episodes = server.episodesOf(evaluation).map(({ id, ...rest }) => rest);
  const breaches = server.breachEventsOf(evaluation).map(({ id, ...rest }) => rest);
  return normalized({ requests: requestsFor(run.requests, evaluation), episodes, breaches }, evaluation);
}

beforeAll(async () => {
  const prepared = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'OTHER', name: 'Other Program' },
    ],
    accounts: ACCOUNTS,
    build(ctx) {
      const a = ctx.add(ctx.submittedForReview({ programCode: 'OTHER', qasUserId: SCAN_ACCOUNTS.outsider.id, severity: 'critical', atIso: OPEN_ISO }));
      const b = ctx.add(withActiveTime(ctx.submittedForReview({ programCode: 'OTHER', qasUserId: SCAN_ACCOUNTS.outsider.id, severity: 'critical', atIso: OPEN_ISO })));
      return { plain: a, measured: b };
    },
  });
  ({ plain, measured } = prepared.built);
  server = await startSlaScanServer({ document: prepared.document, accounts: ACCOUNTS, clockIso: OPEN_ISO });
  runs = [];
  for (const iso of [OVERDUE_ISO, FOLLOW_UP_ISO]) {
    const run = await server.runScanAt(iso);
    runs.push({ iso, plain: effectsOf(run, plain), measured: effectsOf(run, measured) });
  }
}, 60000);

afterAll(async () => {
  await closeAllTestServers();
});

describe('sla.scan ignores active time', () => {
  // @spec SLA-OUTCOME-012
  it('emits the same requests and writes the same episodes and breach records for evaluations that differ only in active-time fields', () => {
    expect(server.repo.get('evaluations', measured.id).activeTime).toHaveLength(2);
    for (const run of runs) {
      // The scenario exercises every scan effect: alerts, an episode and the breach record.
      expect(run.plain.requests.map((r) => r.type)).toContain('sla_missing_owner');
      expect(run.plain.requests.some((r) => r.type === 'sla_overdue' || r.type === 'sla_overdue_follow_up')).toBe(true);
      expect(run.plain.episodes).toHaveLength(1);
      expect(run.plain.breaches).toHaveLength(1);
      expect(run.measured).toEqual(run.plain);
    }
  });
});
