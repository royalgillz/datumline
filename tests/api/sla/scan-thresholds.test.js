// @vitest-environment node
//
// API tests for the threshold alerts of the `sla.scan` job (sub-slice 2d):
// the notification request shape, the current-state-only rule, the QA Lead
// Due Soon suppression for routine severities, inactive programs, the
// absence of an SLA alert ledger, the one-transaction run that commits
// nothing when it finds nothing new, soft-deleted evaluations, and the rule
// that no job writes an evaluation record.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Live State, Detection, and Alerts, Live state: `due_soon` while
//     `dueSoonAtIso <= now <= deadlineIso`, `overdue` while
//     `deadlineIso < now < followUpAtIso`, `overdue_follow_up` from
//     `followUpAtIso`;
//   - SLA scan job: one run is one job transaction and a run that finds
//     nothing new commits nothing; it never writes an evaluation record;
//     step 2 emits only the current state's event, except `sla_due_soon` for a
//     `qa_lead_review` or `qa_lead_verification` attempt whose
//     `effectiveSeveritySnapshot` is `meets_standard` or `medium`; step 3
//     appends `evaluation.sla_breached` once per chain while overdue; soft-
//     deleted evaluations pass step 1 only; inactive programs are scanned as
//     active ones (Attempt Lifecycle, Inactive programs);
//   - Events emitted to NOTIF: every request is `{ kind: "notify", type,
//     entity, programCode, occurrenceRef, actorUserId, causedByUserId,
//     context }`; threshold types carry entity the evaluation,
//     `occurrenceRef` the `chainRootAttemptId` and `context: { attemptId }`;
//     `actorUserId` null for jobs, `causedByUserId` null outside activations;
//     no recipients, owners, deadlines, reasons or text;
//   - Allowances and Alert thresholds: defaults 9 business hours for
//     `qas_submission`; `qa_lead_review` critical 2, high 9, medium 18,
//     meets_standard 18; `dueSoonRemainingFraction` 0.5;
//     `followUpAfterOverdueBusinessHours` null meaning one business-day length
//     (9 hours on the default 09:00 to 18:00 window);
// and docs/intent/data-platform/data-platform-design.md: Background Job
// Runner (Writes: jobs never modify evaluation records; run records with
// `lastOutcome` `ok` or `changed`), Repository (`onCommit` events),
// Test seams (`runner.run(name, trigger)` with scheduling off).
//
// Every attempt opens at 2026-10-05T14:00Z (Monday 10:00 in New York) on the
// default HAVEN calendar and configuration, built by the real lifecycle
// functions. With the defaults above:
//   - qas_submission (9 h): Due Soon 2026-10-05T18:30Z, deadline
//     2026-10-06T14:00Z, follow-up 2026-10-07T14:00Z;
//   - qa_lead_review high (9 h): the same instants;
//   - qa_lead_review medium and meets_standard (18 h): Due Soon
//     2026-10-06T14:00Z, deadline 2026-10-07T14:00Z, follow-up
//     2026-10-08T14:00Z.
// The first test checks these instants on the built attempts before relying
// on them.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  prepareSlaScanStore,
  requestsFor,
  SCAN_ACCOUNTS,
  SCAN_OPEN_ISO,
  sortedRequests,
  thresholdRequest,
  withSlaScanServer,
} from '../../helpers/server/sla-scan-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ON_TRACK_ISO = '2026-10-05T14:30:00.000Z';
const DUE_SOON_ISO = '2026-10-05T18:30:00.000Z';
const TUE_OVERDUE_ISO = '2026-10-06T15:00:00.000Z';
const WED_FOLLOW_UP_ISO = '2026-10-07T14:00:00.000Z';
const WED_OVERDUE_ISO = '2026-10-07T15:00:00.000Z';
const THU_FOLLOW_UP_ISO = '2026-10-08T14:00:00.000Z';

const ACCOUNTS = [SCAN_ACCOUNTS.admin, SCAN_ACCOUNTS.qas, SCAN_ACCOUNTS.qaLead, SCAN_ACCOUNTS.archQas];
const REQUEST_KEYS = ['actorUserId', 'causedByUserId', 'context', 'entity', 'kind', 'occurrenceRef', 'programCode', 'type'];
const UNCHANGED_COLLECTIONS = ['evaluations', 'users', 'programs', 'programCalendars', 'programSlaConfigs', 'breachCategories', 'slaOwnerEpisodes'];

let prepared;
let E;

function attemptOf(evaluation) {
  return evaluation.slaAttempts.find((a) => a.closedAtIso === null);
}

function start(clockIso, fn) {
  return withSlaScanServer({ document: prepared.document, accounts: ACCOUNTS, clockIso }, fn);
}

function expectInstants(attempt, { dueSoon, deadline, followUp }) {
  expect(Date.parse(attempt.startedAtIso)).toBe(Date.parse(SCAN_OPEN_ISO));
  expect(Date.parse(attempt.dueSoonAtIso)).toBe(Date.parse(dueSoon));
  expect(Date.parse(attempt.deadlineIso)).toBe(Date.parse(deadline));
  expect(Date.parse(attempt.followUpAtIso)).toBe(Date.parse(followUp));
}

beforeAll(async () => {
  prepared = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'ARCH', name: 'Archive Program', active: false },
    ],
    accounts: ACCOUNTS,
    build(ctx) {
      const qas = SCAN_ACCOUNTS.qas.id;
      const a1 = ctx.add(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: qas }));
      const meets = ctx.add(ctx.submittedForReview({ programCode: 'HAVEN', qasUserId: qas, severity: 'meets_standard' }));
      const medium = ctx.add(ctx.submittedForReview({ programCode: 'HAVEN', qasUserId: qas, severity: 'medium' }));
      const high = ctx.add(ctx.submittedForReview({ programCode: 'HAVEN', qasUserId: qas, severity: 'high' }));
      const arch = ctx.add(ctx.draftWithSubmission({ programCode: 'ARCH', qasUserId: SCAN_ACCOUNTS.archQas.id }));

      // A deleted draft: its qas_submission was withdrawn at deletion, before its deadline.
      let gone = ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: qas });
      gone = ctx.withdraw(gone, { atIso: '2026-10-05T15:00:00.000Z', closureReason: 'draft_deleted', actorUserId: qas });
      gone.deleted = { atIso: '2026-10-05T15:00:00.000Z', byUserId: qas, reason: 'Duplicate draft for a test call.' };
      ctx.add(gone);
      return { a1, meets, medium, high, arch, gone };
    },
  });
  E = prepared.built;
}, 60000);

afterAll(async () => {
  await closeAllTestServers();
});

describe('sla.scan threshold alerts', () => {
  // @spec SLA-SCAN-008, SLA-EVENT-001, SLA-EVENT-002, SLA-EVENT-010
  it('sends one sla_due_soon request for the A1 attempt at 2026-10-05T18:30Z, in the declared shape and nothing else', async () => {
    expectInstants(attemptOf(E.a1), { dueSoon: DUE_SOON_ISO, deadline: '2026-10-06T14:00:00.000Z', followUp: WED_FOLLOW_UP_ISO });
    expectInstants(attemptOf(E.high), { dueSoon: DUE_SOON_ISO, deadline: '2026-10-06T14:00:00.000Z', followUp: WED_FOLLOW_UP_ISO });

    await start(DUE_SOON_ISO, async (server) => {
      const run = await server.runScanAt(DUE_SOON_ISO);
      const attempt = attemptOf(E.a1);

      expect(requestsFor(run.requests, E.a1)).toEqual([
        {
          kind: 'notify',
          type: 'sla_due_soon',
          entity: { entityType: 'evaluation', entityId: E.a1.id },
          programCode: 'HAVEN',
          occurrenceRef: attempt.chainRootAttemptId,
          actorUserId: null,
          causedByUserId: null,
          context: { attemptId: attempt.id },
        },
      ]);
      expect(attempt.chainRootAttemptId).toBe(attempt.id);

      // The whole run: the Due Soon attempts only (A1, the High review and the ARCH draft).
      expect(sortedRequests(run.requests)).toEqual(
        sortedRequests([
          thresholdRequest('sla_due_soon', E.a1, attemptOf(E.a1)),
          thresholdRequest('sla_due_soon', E.high, attemptOf(E.high)),
          thresholdRequest('sla_due_soon', E.arch, attemptOf(E.arch)),
        ]),
      );
      for (const request of run.requests) {
        expect(Object.keys(request).sort()).toEqual(REQUEST_KEYS);
        expect(Object.keys(request.context)).toEqual(['attemptId']);
      }
    });
  });

  // @spec SLA-SCAN-008
  it('sends sla_overdue for the A1 attempt once its deadline has passed (2026-10-06T15:00Z)', async () => {
    await start(TUE_OVERDUE_ISO, async (server) => {
      const run = await server.runScanAt(TUE_OVERDUE_ISO);
      expect(requestsFor(run.requests, E.a1)).toEqual([thresholdRequest('sla_overdue', E.a1, attemptOf(E.a1))]);
      expect(requestsFor(run.requests, E.high)).toEqual([thresholdRequest('sla_overdue', E.high, attemptOf(E.high))]);
    });
  });

  // @spec SLA-SCAN-008, SLA-SCAN-009
  it('sends only sla_overdue_follow_up at 2026-10-07T14:00Z after the server was down, with no stale lower thresholds', async () => {
    await start(WED_FOLLOW_UP_ISO, async (server) => {
      const run = await server.runScanAt(WED_FOLLOW_UP_ISO);

      expect(requestsFor(run.requests, E.a1)).toEqual([thresholdRequest('sla_overdue_follow_up', E.a1, attemptOf(E.a1))]);
      expect(requestsFor(run.requests, E.high)).toEqual([thresholdRequest('sla_overdue_follow_up', E.high, attemptOf(E.high))]);
      const a1Types = requestsFor(run.requests, E.a1).map((r) => r.type);
      expect(a1Types).not.toContain('sla_due_soon');
      expect(a1Types).not.toContain('sla_overdue');
    });
  });

  // @spec SLA-SCAN-018
  it('sends no sla_due_soon for meets_standard and medium qa_lead_review attempts in due_soon, while a High review gets it', async () => {
    for (const routine of [E.meets, E.medium]) {
      expectInstants(attemptOf(routine), {
        dueSoon: '2026-10-06T14:00:00.000Z',
        deadline: WED_FOLLOW_UP_ISO,
        followUp: THU_FOLLOW_UP_ISO,
      });
    }
    expect(attemptOf(E.meets).effectiveSeveritySnapshot).toBe('meets_standard');
    expect(attemptOf(E.medium).effectiveSeveritySnapshot).toBe('medium');
    expect(attemptOf(E.high).effectiveSeveritySnapshot).toBe('high');

    await start(DUE_SOON_ISO, async (server) => {
      const first = await server.runScanAt(DUE_SOON_ISO);
      expect(requestsFor(first.requests, E.high)).toEqual([thresholdRequest('sla_due_soon', E.high, attemptOf(E.high))]);

      // 2026-10-06T15:00Z: both routine reviews are due_soon; nothing is sent for them.
      const dueSoon = await server.runScanAt(TUE_OVERDUE_ISO);
      expect(requestsFor(dueSoon.requests, E.meets)).toEqual([]);
      expect(requestsFor(dueSoon.requests, E.medium)).toEqual([]);

      // At their deadline (inclusive) they are still due_soon.
      const atDeadline = await server.runScanAt(WED_FOLLOW_UP_ISO);
      expect(requestsFor(atDeadline.requests, E.meets)).toEqual([]);
      expect(requestsFor(atDeadline.requests, E.medium)).toEqual([]);
    });
  });

  // @spec SLA-SCAN-018
  it('still sends sla_overdue and sla_overdue_follow_up for meets_standard and medium qa_lead_review attempts', async () => {
    await start(WED_OVERDUE_ISO, async (server) => {
      const overdue = await server.runScanAt(WED_OVERDUE_ISO);
      expect(requestsFor(overdue.requests, E.meets)).toEqual([thresholdRequest('sla_overdue', E.meets, attemptOf(E.meets))]);
      expect(requestsFor(overdue.requests, E.medium)).toEqual([thresholdRequest('sla_overdue', E.medium, attemptOf(E.medium))]);

      const followUp = await server.runScanAt(THU_FOLLOW_UP_ISO);
      expect(requestsFor(followUp.requests, E.meets)).toEqual([thresholdRequest('sla_overdue_follow_up', E.meets, attemptOf(E.meets))]);
      expect(requestsFor(followUp.requests, E.medium)).toEqual([
        thresholdRequest('sla_overdue_follow_up', E.medium, attemptOf(E.medium)),
      ]);
    });
  });

  // @spec SLA-SCAN-019
  it('alerts on and records the breach of an attempt on an Inactive program exactly as for an Active one', async () => {
    await start(DUE_SOON_ISO, async (server) => {
      expect(server.repo.get('programs', 'ARCH').status).toBe('inactive');
      expect(server.repo.get('programs', 'HAVEN').status).toBe('active');

      const dueSoon = await server.runScanAt(DUE_SOON_ISO);
      expect(requestsFor(dueSoon.requests, E.arch)).toEqual([
        {
          kind: 'notify',
          type: 'sla_due_soon',
          entity: { entityType: 'evaluation', entityId: E.arch.id },
          programCode: 'ARCH',
          occurrenceRef: attemptOf(E.arch).chainRootAttemptId,
          actorUserId: null,
          causedByUserId: null,
          context: { attemptId: attemptOf(E.arch).id },
        },
      ]);

      const overdue = await server.runScanAt(TUE_OVERDUE_ISO);
      expect(requestsFor(overdue.requests, E.arch)).toEqual([thresholdRequest('sla_overdue', E.arch, attemptOf(E.arch))]);
      expect(requestsFor(overdue.requests, E.a1)).toEqual([thresholdRequest('sla_overdue', E.a1, attemptOf(E.a1))]);
      expect(server.breachEventsOf(E.arch)).toHaveLength(1);
      expect(server.breachEventsOf(E.a1)).toHaveLength(1);
      expect(server.breachEventsOf(E.arch)[0]).toMatchObject({ programCode: 'ARCH', actorUserId: null, source: 'job' });
    });
  });
});

describe('sla.scan runs and writes', () => {
  // @spec SLA-SCAN-014, SLA-SCAN-006
  it('sends the same request again on a second run (no SLA ledger) and commits nothing on either run', async () => {
    await start(DUE_SOON_ISO, async (server) => {
      const first = await server.runScanAt(DUE_SOON_ISO);
      const second = await server.runScanAt(DUE_SOON_ISO);

      expect(requestsFor(first.requests, E.a1)).toEqual([thresholdRequest('sla_due_soon', E.a1, attemptOf(E.a1))]);
      expect(sortedRequests(second.requests)).toEqual(sortedRequests(first.requests));

      expect(first.storeRevAfter).toBe(first.storeRevBefore);
      expect(second.storeRevAfter).toBe(second.storeRevBefore);
      expect(first.commits).toEqual([]);
      expect(second.commits).toEqual([]);
      expect(first.record.lastOutcome).toBe('ok');
      expect(second.record.lastOutcome).toBe('ok');
    });
  });

  // @spec SLA-SCAN-006
  it('commits nothing and sends nothing when every attempt is on track (2026-10-05T14:30Z)', async () => {
    await start(ON_TRACK_ISO, async (server) => {
      const run = await server.runScanAt(ON_TRACK_ISO);
      expect(run.requests).toEqual([]);
      expect(run.storeRevAfter).toBe(run.storeRevBefore);
      expect(run.commits).toEqual([]);
      expect(run.record.lastOutcome).toBe('ok');
    });
  });

  // @spec SLA-SCAN-006, SLA-SCAN-014
  it('writes every new breach record of a run in one job transaction, and a rerun finding nothing new commits nothing', async () => {
    await start(TUE_OVERDUE_ISO, async (server) => {
      const first = await server.runScanAt(TUE_OVERDUE_ISO);

      expect(first.storeRevAfter).toBe(first.storeRevBefore + 1);
      expect(first.commits).toHaveLength(1);
      expect(first.commits[0]).toMatchObject({ source: 'job', jobName: 'sla.scan' });
      expect(first.record.lastOutcome).toBe('changed');
      for (const evaluation of [E.a1, E.high, E.arch]) expect(server.breachEventsOf(evaluation)).toHaveLength(1);
      for (const evaluation of [E.meets, E.medium, E.gone]) expect(server.breachEventsOf(evaluation)).toEqual([]);

      const second = await server.runScanAt(TUE_OVERDUE_ISO);
      expect(second.storeRevAfter).toBe(second.storeRevBefore);
      expect(second.commits).toEqual([]);
      expect(second.record.lastOutcome).toBe('ok');
      expect(sortedRequests(second.requests)).toEqual(sortedRequests(first.requests));
      for (const evaluation of [E.a1, E.high, E.arch]) expect(server.breachEventsOf(evaluation)).toHaveLength(1);
    });
  });

  // @spec SLA-SCAN-005, DATA-JOB-009, SLA-INV-017
  it('never writes an evaluation: versions, attempts and every other record stay as stored across runs at each threshold', async () => {
    await start(DUE_SOON_ISO, async (server) => {
      const before = Object.fromEntries(UNCHANGED_COLLECTIONS.map((c) => [c, structuredClone(server.records(c))]));
      const auditBefore = server.records('auditEvents').map((e) => e.id);

      const runs = [];
      for (const iso of [DUE_SOON_ISO, TUE_OVERDUE_ISO, WED_OVERDUE_ISO, THU_FOLLOW_UP_ISO]) runs.push(await server.runScanAt(iso));

      for (const run of runs) expect(run.record.lastOutcome).not.toBe('failed');
      for (const collection of UNCHANGED_COLLECTIONS) expect(server.records(collection)).toEqual(before[collection]);
      for (const evaluation of server.records('evaluations')) expect(evaluation.version).toBe(1);
      for (const evaluation of Object.values(E)) {
        expect(server.repo.get('evaluations', evaluation.id).slaAttempts).toEqual(evaluation.slaAttempts);
      }
      for (const commit of server.commits) expect(commit.collections).not.toContain('evaluations');

      const added = server.records('auditEvents').filter((e) => !auditBefore.includes(e.id));
      expect(added.length).toBeGreaterThan(0);
      expect([...new Set(added.map((e) => e.action))]).toEqual(['evaluation.sla_breached']);
    });
  });

  // @spec SLA-SCAN-007
  it("skips a soft-deleted evaluation's attempts: no alert, breach record or health report, while live attempts still alert", async () => {
    expect(E.gone.deleted).not.toBeNull();
    expect(E.gone.slaAttempts.every((a) => a.closedAtIso !== null)).toBe(true);

    await start(WED_FOLLOW_UP_ISO, async (server) => {
      const run = await server.runScanAt(WED_FOLLOW_UP_ISO);

      expect(requestsFor(run.requests, E.gone)).toEqual([]);
      expect(server.breachEventsOf(E.gone)).toEqual([]);
      expect(server.episodesOf(E.gone)).toEqual([]);
      expect(server.scanIntegrityViolations().filter((v) => v.entityId === E.gone.id)).toEqual([]);
      expect(requestsFor(run.requests, E.a1)).toEqual([thresholdRequest('sla_overdue_follow_up', E.a1, attemptOf(E.a1))]);
    });
  });
});
