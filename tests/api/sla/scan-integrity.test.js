// @vitest-environment node
//
// API tests for what the `sla.scan` job reports to system health
// (sub-slice 2d): stored SLA invariant violations found by the scan,
// arithmetic defects on single attempts, and the holiday calendar coverage
// warning.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Invariants: INV-2 (a soft-deleted evaluation has no open attempt,
//     `sla_inv_2`) and INV-3 (a live `returned` evaluation has an open
//     `qas_rework`, `sla_inv_3`);
//   - SLA scan job, step 1 (Invariants first): every evaluation, soft-deleted
//     included, is checked with `checkSlaInvariants`; a violating evaluation
//     is recorded through `health.recordIntegrityViolation` (listed under
//     `store.integrityViolations`, health `degraded`) at most once per
//     evaluation and invariant per server process, excluded from alerting,
//     breach recording and owner-episode writes, never repaired, and never
//     reported through `ctx.warn`; each attempt's arithmetic runs in its own
//     guard, an error on one attempt (`SlaTimeRangeError` or any other) is
//     recorded the same way at most once per attempt and the scan continues;
//     step 6 (Calendar coverage): one `ctx.warn("sla_holiday_coverage",
//     "<programCode> holiday calendar ends <holidaysCoveredThroughDate>")`
//     per program whose coverage ends within 90 days or has ended;
//   - Program Business Calendar, Holidays: a new program's holidays are
//     covered through December 31 of the next year (2027-12-31 for a program
//     created in 2026); job warnings never change the health status;
//   - Business-hour arithmetic, Input bounds: an instant more than two years
//     after the current time raises `SlaTimeRangeError`;
//   - Interfaces, Needed from siblings (DATA): `health.recordIntegrityViolation({
//     owner: "SLA", code, entityType, entityId, source: "sla.scan" })`;
// and docs/intent/data-platform/data-platform-design.md: System Health
// (`recordIntegrityViolation` appends `{ owner, code, entityType, entityId,
// source, atIso }`; `jobWarnings` entries `{ jobName, code, message, atIso }`;
// `GET /api/health` answers `{ status, appVersion, reason }`), Background Job
// Runner (Warnings: each run replaces the job's previous warnings).
//
// These assertions read `store.integrityViolations`, which the scan can only
// reach once DATA gives the job a way to call `health.recordIntegrityViolation`
// (the job context lists no health handle today).
//
// An arithmetic defect is recorded as `{ owner: "SLA", code:
// "sla_arithmetic_defect", entityType: "evaluation", entityId: <evaluation
// ID>, source: "sla.scan" }` (SLA scan job, the paragraph after step 4, and
// the Decisions row "Scan arithmetic defect code"): a stored attempt whose
// four timing instants all lie three years after the scan time passes INV-8
// (ordered, `followUpAtIso` within two years of its own `startedAtIso`) and
// fails in the guard's `businessHoursBetween`, whose bound is the scan time.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  currentEntryOf,
  prepareSlaScanStore,
  requestsFor,
  SCAN_ACCOUNTS,
  startSlaScanServer,
  thresholdRequest,
  withSlaScanServer,
} from '../../helpers/server/sla-scan-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SCAN_ISO = '2026-10-05T18:30:00.000Z';
const FAR_START_ISO = '2029-10-05T14:00:00.000Z';
const FAR_DUE_SOON_ISO = '2029-10-05T18:30:00.000Z';
const FAR_DEADLINE_ISO = '2029-10-08T14:00:00.000Z';
const FAR_FOLLOW_UP_ISO = '2029-10-09T14:00:00.000Z';

const ACCOUNTS = [SCAN_ACCOUNTS.admin, SCAN_ACCOUNTS.qas, SCAN_ACCOUNTS.qaLead, SCAN_ACCOUNTS.outsider];
const COVERAGE_ACCOUNTS = [SCAN_ACCOUNTS.admin];

let E;
let server;
let run1;
let run2;

function attemptOf(evaluation) {
  return evaluation.slaAttempts.find((a) => a.closedAtIso === null);
}

function entriesFor(violations, evaluation) {
  const ids = new Set([evaluation.id, ...evaluation.slaAttempts.map((a) => a.id)]);
  return violations.filter((v) => ids.has(v.entityId));
}

beforeAll(async () => {
  const prepared = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'OTHER', name: 'Other Program' },
    ],
    accounts: ACCOUNTS,
    build(ctx) {
      // INV-3: `returned` with an open qa_lead_review (it needs qas_rework). The Critical review
      // (2 h) is overdue at the scan time and its OTHER pool has no QA Lead, so without the
      // exclusion it would alert, record a breach and start an episode.
      const inv3 = ctx.submittedForReview({ programCode: 'OTHER', qasUserId: SCAN_ACCOUNTS.outsider.id, severity: 'critical' });
      inv3.status = 'returned';
      ctx.add(inv3);

      // INV-2: a soft-deleted draft that still has an open qas_submission (Due Soon at the scan time).
      const inv2 = ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.qas.id });
      inv2.deleted = { atIso: '2026-10-05T15:00:00.000Z', byUserId: SCAN_ACCOUNTS.qas.id, reason: 'Duplicate draft for a test call.' };
      ctx.add(inv2);

      // A valid draft in the same run: Due Soon at the scan time.
      const healthy = ctx.add(ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.qas.id }));

      // Two drafts whose stored attempt instants all lie three years ahead.
      const farOff = [];
      for (let i = 0; i < 2; i += 1) {
        const draft = ctx.draftWithSubmission({ programCode: 'HAVEN', qasUserId: SCAN_ACCOUNTS.qas.id });
        const attempt = draft.slaAttempts[draft.slaAttempts.length - 1];
        attempt.startedAtIso = FAR_START_ISO;
        attempt.dueSoonAtIso = FAR_DUE_SOON_ISO;
        attempt.deadlineIso = FAR_DEADLINE_ISO;
        attempt.followUpAtIso = FAR_FOLLOW_UP_ISO;
        farOff.push(ctx.add(draft));
      }
      return { inv3, inv2, healthy, farA: farOff[0], farB: farOff[1] };
    },
  });
  E = prepared.built;

  server = await startSlaScanServer({ document: prepared.document, accounts: ACCOUNTS, clockIso: SCAN_ISO });
  run1 = await server.runScanAt(SCAN_ISO);
  run2 = await server.runScanAt(SCAN_ISO);
}, 60000);

afterAll(async () => {
  await closeAllTestServers();
});

describe('sla.scan invariant violations', () => {
  // @spec SLA-SCAN-012, SLA-SCAN-015
  it('records a stored INV-3 violation once, after two runs, as { owner SLA, code sla_inv_3, evaluation, source sla.scan }', () => {
    expect(entriesFor(server.scanIntegrityViolations(), E.inv3)).toEqual([
      { owner: 'SLA', code: 'sla_inv_3', entityType: 'evaluation', entityId: E.inv3.id, source: 'sla.scan', atIso: SCAN_ISO },
    ]);
  });

  // @spec SLA-SCAN-015
  it('excludes the violating evaluation from alerts, breach records and owner episodes, and leaves it unrepaired', () => {
    const attempt = attemptOf(E.inv3);
    expect(attempt.stageType).toBe('qa_lead_review');
    expect(Date.parse(attempt.deadlineIso)).toBeLessThan(Date.parse(SCAN_ISO));
    expect(currentEntryOf(attempt).ownerKind).toBe('role_pool');

    expect(requestsFor(run1.requests, E.inv3)).toEqual([]);
    expect(requestsFor(run2.requests, E.inv3)).toEqual([]);
    expect(server.breachEventsOf(E.inv3)).toEqual([]);
    expect(server.episodesOf(E.inv3)).toEqual([]);

    const stored = server.repo.get('evaluations', E.inv3.id);
    expect(stored.version).toBe(1);
    expect(stored.status).toBe('returned');
    expect(stored.slaAttempts).toEqual(E.inv3.slaAttempts);
  });

  // @spec SLA-SCAN-012
  it('does not report invariant violations through ctx.warn: the scan raised no job warning', async () => {
    expect(server.runner.status('sla.scan').warnings).toEqual([]);

    const admin = await server.signInAs('admin');
    const res = await admin.get('/api/admin/health');
    expect(res.status).toBe(200);
    expect(res.body.jobWarnings.filter((w) => w.jobName === 'sla.scan')).toEqual([]);
    expect(res.body.store.integrityViolations).toContainEqual({
      owner: 'SLA',
      code: 'sla_inv_3',
      entityType: 'evaluation',
      entityId: E.inv3.id,
      source: 'sla.scan',
      atIso: SCAN_ISO,
    });

    const health = await server.anonymous().get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('degraded');
    // Only store.integrityViolations gives this cause; startup validation warnings give another.
    expect(health.body.reason).toContain('A data integrity problem was recorded since the server started.');
  });

  // @spec SLA-INV-002, SLA-SCAN-012
  it('checks soft-deleted evaluations too: a deleted draft with an open attempt is recorded once as sla_inv_2', () => {
    expect(entriesFor(server.scanIntegrityViolations(), E.inv2)).toEqual([
      { owner: 'SLA', code: 'sla_inv_2', entityType: 'evaluation', entityId: E.inv2.id, source: 'sla.scan', atIso: SCAN_ISO },
    ]);
    expect(requestsFor(run1.requests, E.inv2)).toEqual([]);
    expect(requestsFor(run2.requests, E.inv2)).toEqual([]);
  });

  // @spec SLA-SCAN-015, SLA-SCAN-007
  it('still alerts on a valid evaluation examined in the same runs', () => {
    expect(requestsFor(run1.requests, E.healthy)).toEqual([thresholdRequest('sla_due_soon', E.healthy, attemptOf(E.healthy))]);
    expect(requestsFor(run2.requests, E.healthy)).toEqual([thresholdRequest('sla_due_soon', E.healthy, attemptOf(E.healthy))]);
    expect(entriesFor(server.scanIntegrityViolations(), E.healthy)).toEqual([]);
  });
});

describe('sla.scan arithmetic defects', () => {
  // @spec SLA-SCAN-016, SLA-HOURS-008
  it('records one defect per attempt whose instants lie three years ahead, sends nothing for it and continues with the others', () => {
    for (const evaluation of [E.farA, E.farB]) {
      expect(attemptOf(evaluation).deadlineIso).toBe(FAR_DEADLINE_ISO);
      const entries = entriesFor(server.scanIntegrityViolations(), evaluation);
      expect(entries).toEqual([
        { owner: 'SLA', code: 'sla_arithmetic_defect', entityType: 'evaluation', entityId: evaluation.id, source: 'sla.scan', atIso: SCAN_ISO },
      ]);
      expect(requestsFor(run1.requests, evaluation)).toEqual([]);
      expect(requestsFor(run2.requests, evaluation)).toEqual([]);
      expect(server.breachEventsOf(evaluation)).toEqual([]);
    }

    // The run did not fail, and the valid draft examined after them still alerted.
    expect(run1.record.lastOutcome).not.toBe('failed');
    expect(run2.record.lastOutcome).not.toBe('failed');
    expect(requestsFor(run1.requests, E.healthy)).toHaveLength(1);
  });
});

describe('sla.scan holiday calendar coverage', () => {
  let coverageDocument;

  beforeAll(async () => {
    const prepared = await prepareSlaScanStore({ programs: [{ code: 'HAVEN', name: 'Haven' }], accounts: COVERAGE_ACCOUNTS });
    coverageDocument = prepared.document;
    expect(coverageDocument.programCalendars.find((c) => c.programCode === 'HAVEN').holidaysCoveredThroughDate).toBe('2027-12-31');
  }, 60000);

  async function coverageAt(iso, fn) {
    return withSlaScanServer({ document: coverageDocument, accounts: COVERAGE_ACCOUNTS, clockIso: iso }, fn);
  }

  // @spec SLA-CAL-016, SLA-SCAN-013
  it('adds "HAVEN holiday calendar ends 2027-12-31" to jobWarnings at 2027-10-02T12:00Z (90 days before), once per run, without changing the status', async () => {
    const iso = '2027-10-02T12:00:00.000Z';
    await coverageAt(iso, async (s) => {
      const statusBefore = (await s.anonymous().get('/api/health')).body.status;

      await s.runScanAt(iso);
      await s.runScanAt(iso);

      const admin = await s.signInAs('admin');
      const res = await admin.get('/api/admin/health');
      expect(res.status).toBe(200);
      expect(res.body.jobWarnings.filter((w) => w.jobName === 'sla.scan')).toEqual([
        { jobName: 'sla.scan', code: 'sla_holiday_coverage', message: 'HAVEN holiday calendar ends 2027-12-31', atIso: iso },
      ]);
      expect(s.runner.status('sla.scan').warnings).toEqual([
        { code: 'sla_holiday_coverage', message: 'HAVEN holiday calendar ends 2027-12-31', atIso: iso },
      ]);

      const statusAfter = (await s.anonymous().get('/api/health')).body.status;
      expect(statusAfter).toBe(statusBefore);
    });
  });

  // @spec SLA-CAL-016, SLA-SCAN-013
  it('raises no coverage warning at 2027-10-01T12:00Z (91 days before)', async () => {
    const iso = '2027-10-01T12:00:00.000Z';
    await coverageAt(iso, async (s) => {
      const run = await s.runScanAt(iso);
      expect(run.record.lastOutcome).not.toBe('failed');
      expect(s.runner.status('sla.scan').warnings).toEqual([]);

      const admin = await s.signInAs('admin');
      const res = await admin.get('/api/admin/health');
      expect(res.body.jobWarnings.filter((w) => w.jobName === 'sla.scan')).toEqual([]);
    });
  });

  // @spec SLA-CAL-016
  it('keeps the coverage warning after the coverage date has passed (2028-01-03T12:00Z)', async () => {
    const iso = '2028-01-03T12:00:00.000Z';
    await coverageAt(iso, async (s) => {
      const statusBefore = (await s.anonymous().get('/api/health')).body.status;
      await s.runScanAt(iso);

      expect(s.runner.status('sla.scan').warnings).toEqual([
        { code: 'sla_holiday_coverage', message: 'HAVEN holiday calendar ends 2027-12-31', atIso: iso },
      ]);
      expect((await s.anonymous().get('/api/health')).body.status).toBe(statusBefore);
    });
  });
});
