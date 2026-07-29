// @vitest-environment node
//
// API and job tests for the `sla.activations` job (sub-slice 2d): its
// registration, the activation of due scheduled SLA configuration requests
// on the manual clock (in `activationAtIso` order, late after downtime, once
// at startup), the job's actor and the approving Administrator as the cause
// of the activated event, the two activation checks (base revision still
// live, value still valid) with `activation_failed`, the frozen snapshot of
// attempts opened before an activation, and the append-only history.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Configuration Governance: Activation (check that the live revision
//     still equals `baseRevision` and that the value still validates, then
//     write the subject record with `revision + 1`, `effectiveFromIso =
//     activationAtIso` and `activatedByRequestId`, append the history entry
//     and set the request `activated`; on a failed check apply nothing, set
//     `activation_failed` with `activationError` and emit
//     `sla_configuration_request_activation_failed`); Job (`sla.activations`
//     every 60 seconds and once when the store becomes available, due
//     `scheduled` items in `activationAtIso` order; an item activated late
//     keeps `effectiveFromIso` equal to its `activationAtIso` while
//     `activatedAtIso` records when it was applied); Events; audit codes;
//   - Events emitted to NOTIF: `actorUserId` null for jobs; `causedByUserId`
//     the approving Administrator when the activation job applies a scheduled
//     item;
//   - History is append-only; a configuration change affects only attempts
//     opened after it activates (SLA Attempt Model: `calendarSnapshot`,
//     `allowanceBusinessHours`, `deadlineIso` frozen at open);
//   - Business-hour arithmetic rule 5: `SlaTimeRangeError` beyond two years
//     after the current time, a `422 VALIDATION_FAILED` at a field path for a
//     governance handler;
//   - Code modules, Registration: `sla.activations` (`everyMs` 60 000);
//     `slaConfigurationHistory` is `appendOnly`;
// docs/intent/data-platform/data-platform-design.md: Background Job Runner
// (jobs write with `source: "job"` and the job actor; run records with
// `lastOutcome` `changed` or `ok`; every job runs once when the store becomes
// available), the job table (`sla.activations` 60 s), Test seams
// (`runner.run(name, trigger)`), Append-only enforcement (`500
// INTEGRITY_VIOLATION`, `details.invariant: "append_only"`).
//
// Times: servers start at 2026-10-05T15:00Z (Monday 11:00 in New York, EDT,
// UTC-4) unless a test says otherwise; activation local times are New York
// wall-clock times.
//
// Assumptions where no design fixes the detail:
//   - a stored calendar record edited between two servers stands for a base
//     revision that moved (no API path can move it while the request is the
//     open item of its subject);
//   - "the value still validates" at activation includes the arithmetic
//     bound under the live SLA configuration, the same check a create runs
//     (SLA-HOURS-007), so a Sunday-only quarter-hour calendar proposed while
//     the largest allowance is 18 hours (72 weeks) no longer validates once an
//     allowance of 90 hours (360 weeks) is live;
//   - `activationError` is a non-empty string.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';
import { createRegistry } from '../../../server/registry.js';

import { createStubNotify } from '../../helpers/server/fixture-component.js';
import { createStubEval, iamTestEnv } from '../../helpers/server/iam-test-server.js';
import { mdataComponent, slaComponent } from '../../helpers/server/mdata-test-server.js';
import {
  addEvaluationWithOpenSubmission,
  GOV_ACCOUNTS,
  prepareSlaGovernanceStore,
  startSlaGovernanceServer,
  waitFor,
  withSlaGovernanceServer,
} from '../../helpers/server/sla-governance-server.js';
import {
  actedRequest,
  auditFor,
  calendarProposal,
  calendarValueOf,
  closeAtFive,
  createdRequest,
  DECISION_REASON,
  expectedGovernanceRequest,
  governanceRequestsOf,
  hasNoContext,
  slaConfigProposal,
  withoutContext,
} from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers, dataComponent } from '../../helpers/server/test-server.js';

const ADMIN = GOV_ACCOUNTS.admin;

/** 2026-10-06 09:00 in New York. */
const TUESDAY_NINE_LOCAL = '2026-10-06T09:00';
const TUESDAY_NINE_ISO = '2026-10-06T13:00:00.000Z';

let document;

beforeAll(async () => {
  document = await prepareSlaGovernanceStore();
}, 60_000);

afterAll(async () => {
  await closeAllTestServers();
});

function withServer(fn, opts = {}) {
  return withSlaGovernanceServer({ document, ...opts }, fn);
}

/** A director's calendar request (17:00 close) approved for `activationLocal`: scheduled. */
async function approvedCalendarRequest(server, activationLocal = TUESDAY_NINE_LOCAL, proposedValue = closeAtFive(server.calendarOf('HAVEN'))) {
  const director = await server.signInAs('director');
  const admin = await server.signInAs('admin');
  const pending = await createdRequest(director, { proposedValue, activationLocal });
  const scheduled = await actedRequest(admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });
  expect(scheduled.status).toBe('scheduled');
  return scheduled;
}

describe('registration', () => {
  // @spec SLA-GOV-039, DATA-JOB-018
  it('registers sla.activations, owned by SLA, every 60 000 ms', async () => {
    const registry = createRegistry();
    for (const component of [
      dataComponent,
      createIamComponent({ env: iamTestEnv() }),
      mdataComponent,
      slaComponent,
      createStubNotify().component,
      createStubEval(),
    ]) {
      component.register(registry);
    }

    const job = registry.jobs().find((entry) => entry.name === 'sla.activations');

    expect(job).toBeDefined();
    expect(job.owner).toBe('SLA');
    expect(job.everyMs).toBe(60_000);
    expect(typeof job.run).toBe('function');

    await withServer(async (server) => {
      expect(server.runner.status('sla.activations')).toMatchObject({ name: 'sla.activations' });
    });
  });

  // @spec SLA-GOV-051
  it('keeps slaConfigurationHistory append-only: an update of an entry is refused and the entry stays as written', async () => {
    const registry = createRegistry();
    for (const component of [dataComponent, createIamComponent({ env: iamTestEnv() }), mdataComponent, slaComponent, createStubNotify().component, createStubEval()]) {
      component.register(registry);
    }
    expect(registry.collections().find((entry) => entry.name === 'slaConfigurationHistory')).toMatchObject({ appendOnly: true });

    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')) });
      const [entry] = server.records('slaConfigurationHistory');

      const rejection = await server.repo
        .transact((tx) => tx.update('slaConfigurationHistory', entry.id, { ...entry, newRevision: 3 }), { actor: { system: true, jobName: null }, source: 'system' })
        .then(
          () => null,
          (error) => error,
        );

      expect(rejection).not.toBeNull();
      expect(rejection.code).toBe('INTEGRITY_VIOLATION');
      expect(rejection.details.invariant).toBe('append_only');
      expect(server.records('slaConfigurationHistory')).toEqual([entry]);
    });
  });
});

describe('scheduled activation by the job', () => {
  // @spec SLA-GOV-018, SLA-GOV-035, SLA-GOV-036, SLA-GOV-037, SLA-GOV-044, SLA-GOV-045, SLA-EVENT-006, SLA-EVENT-008, SLA-EVENT-009
  it('activates a scheduled request once the clock reaches activationAtIso, as the job, caused by the approving Administrator', async () => {
    await withServer(async (server) => {
      const before = server.calendarOf('HAVEN');
      const scheduled = await approvedCalendarRequest(server);
      expect(scheduled.activationAtIso).toBe(TUESDAY_NINE_ISO);

      const early = await server.runActivationsAt('2026-10-06T12:59:59.999Z');
      expect(early.storeRevAfter).toBe(early.storeRevBefore);
      expect(early.record.lastOutcome).toBe('ok');
      expect(server.record('slaConfigurationRequests', scheduled.id).status).toBe('scheduled');
      expect(server.calendarOf('HAVEN')).toEqual(before);

      const due = await server.runActivationsAt(TUESDAY_NINE_ISO);

      expect(due.record.lastOutcome).toBe('changed');
      expect(server.record('slaConfigurationRequests', scheduled.id)).toMatchObject({
        status: 'activated',
        activatedAtIso: TUESDAY_NINE_ISO,
        effectiveFromIso: TUESDAY_NINE_ISO,
      });
      expect(server.calendarOf('HAVEN')).toMatchObject({
        revision: 2,
        businessEndLocal: '17:00',
        effectiveFromIso: TUESDAY_NINE_ISO,
        activatedByRequestId: scheduled.id,
      });
      expect(server.records('slaConfigurationHistory')).toMatchObject([
        {
          programCode: 'HAVEN',
          subject: 'calendar',
          priorValue: calendarValueOf(before),
          newValue: closeAtFive(before),
          priorRevision: 1,
          newRevision: 2,
          sourceCollection: 'slaConfigurationRequests',
          sourceId: scheduled.id,
          activatedAtIso: TUESDAY_NINE_ISO,
          effectiveFromIso: TUESDAY_NINE_ISO,
        },
      ]);

      const activated = auditFor(server.auditEvents(), 'sla_configuration_request.activated', scheduled.id);
      expect(activated).toHaveLength(1);
      expect(activated[0]).toMatchObject({ actorUserId: null, source: 'job', jobName: 'sla.activations', atIso: TUESDAY_NINE_ISO });
      const revised = auditFor(server.auditEvents(), 'program_calendar.revised', before.id).filter((e) => e.atIso === TUESDAY_NINE_ISO);
      expect(revised).toHaveLength(1);
      expect(revised[0]).toMatchObject({ source: 'job', actorUserId: null });

      expect(due.calls.every((c) => c.source === 'job' && c.jobName === 'sla.activations')).toBe(true);
      const governance = governanceRequestsOf(due.calls);
      expect(governance.map(withoutContext)).toEqual([
        expectedGovernanceRequest(scheduled.id, 'activated', { actorUserId: null, causedByUserId: ADMIN.id }),
      ]);
      expect(hasNoContext(governance[0])).toBe(true);

      const again = await server.runActivationsAt('2026-10-06T13:01:00.000Z');
      expect(again.storeRevAfter).toBe(again.storeRevBefore);
      expect(governanceRequestsOf(again.calls)).toEqual([]);
    });
  });

  // An Administrator's direct item has no approval; the Administrator who made it is the causer (SLA design, Events emitted to NOTIF).
  // @spec SLA-EVENT-001, SLA-EVENT-006, SLA-EVENT-008, SLA-EVENT-009
  it('activates an Administrator direct scheduled request as the job, caused by the Administrator who made it', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const direct = await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: TUESDAY_NINE_LOCAL });
      expect(direct).toMatchObject({ direct: true, status: 'scheduled', decision: null, requestedByUserId: ADMIN.id, activationAtIso: TUESDAY_NINE_ISO });

      const due = await server.runActivationsAt(TUESDAY_NINE_ISO);

      expect(server.record('slaConfigurationRequests', direct.id).status).toBe('activated');
      const governance = governanceRequestsOf(due.calls);
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(direct.id, 'activated', { actorUserId: null, causedByUserId: ADMIN.id })]);
      expect(governance[0].context).toEqual({});
    });
  });

  // @spec SLA-GOV-040, SLA-GOV-035
  it('keeps effectiveFromIso at the scheduled instant and records the late application time in activatedAtIso', async () => {
    await withServer(async (server) => {
      const scheduled = await approvedCalendarRequest(server);
      const lateIso = '2026-10-07T15:00:00.000Z';

      await server.runActivationsAt(lateIso);

      expect(server.record('slaConfigurationRequests', scheduled.id)).toMatchObject({
        status: 'activated',
        effectiveFromIso: TUESDAY_NINE_ISO,
        activatedAtIso: lateIso,
      });
      expect(server.calendarOf('HAVEN')).toMatchObject({ revision: 2, effectiveFromIso: TUESDAY_NINE_ISO });
      expect(server.records('slaConfigurationHistory')).toMatchObject([{ effectiveFromIso: TUESDAY_NINE_ISO, activatedAtIso: lateIso }]);
    });
  });

  // @spec SLA-GOV-039, SLA-ALLOW-002
  it('activates due items in activationAtIso order', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const configItem = await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.ops_coaching': 12 }),
        activationLocal: '2026-10-06T10:00',
      });
      const calendarItem = await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: '2026-10-06T09:30' });
      expect([configItem.status, calendarItem.status]).toEqual(['scheduled', 'scheduled']);

      await server.runActivationsAt('2026-10-06T15:00:00.000Z');

      expect(server.records('slaConfigurationHistory').map((h) => [h.sourceId, h.effectiveFromIso])).toEqual([
        [calendarItem.id, '2026-10-06T13:30:00.000Z'],
        [configItem.id, '2026-10-06T14:00:00.000Z'],
      ]);
      expect(server.slaConfigOf('HAVEN')).toMatchObject({ revision: 2, effectiveFromIso: '2026-10-06T14:00:00.000Z', activatedByRequestId: configItem.id });
      expect(server.calendarOf('HAVEN')).toMatchObject({ revision: 2, effectiveFromIso: '2026-10-06T13:30:00.000Z', activatedByRequestId: calendarItem.id });
    });
  });

  // @spec SLA-GOV-039, SLA-GOV-040
  it('runs once when the store becomes available and applies an item that fell due while the server was down', async () => {
    let stored;
    let requestId;
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      // 12:00 in New York on the same day: 16:00Z, one hour after the clock.
      const scheduled = await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: '2026-10-05T12:00' });
      expect(scheduled).toMatchObject({ status: 'scheduled', activationAtIso: '2026-10-05T16:00:00.000Z' });
      requestId = scheduled.id;
      stored = await server.readStore();
    });

    const restartIso = '2026-10-05T18:00:00.000Z';
    const server = await startSlaGovernanceServer({ document: stored, clockIso: restartIso, jobsEnabled: true });
    try {
      const ran = await waitFor(() => server.runner.status('sla.activations')?.ranSinceStartup === true);
      expect(ran).toBe(true);

      expect(server.record('slaConfigurationRequests', requestId)).toMatchObject({
        status: 'activated',
        effectiveFromIso: '2026-10-05T16:00:00.000Z',
        activatedAtIso: restartIso,
      });
      expect(server.calendarOf('HAVEN')).toMatchObject({ revision: 2, businessEndLocal: '17:00', effectiveFromIso: '2026-10-05T16:00:00.000Z' });
    } finally {
      await server.close();
    }
  });
});

describe('activation checks', () => {
  // @spec SLA-GOV-033, SLA-GOV-038, SLA-GOV-044, SLA-EVENT-006, SLA-EVENT-009
  it('fails the activation, applies nothing and emits activation_failed when the live revision no longer equals baseRevision', async () => {
    let stored;
    let requestId;
    await withServer(async (server) => {
      requestId = (await approvedCalendarRequest(server)).id;
      stored = await server.readStore();
    });
    // The calendar moved to revision 2 (08:30 to 18:00) while the request waited.
    const calendar = stored.programCalendars.find((r) => r.programCode === 'HAVEN');
    Object.assign(calendar, {
      revision: 2,
      businessStartLocal: '08:30',
      version: calendar.version + 1,
      updatedAtIso: '2026-10-05T20:00:00.000Z',
      updatedByUserId: null,
    });

    const server = await startSlaGovernanceServer({ document: stored, clockIso: '2026-10-06T12:00:00.000Z' });
    try {
      const calendarBefore = server.calendarOf('HAVEN');
      const run = await server.runActivationsAt(TUESDAY_NINE_ISO);

      const request = server.record('slaConfigurationRequests', requestId);
      expect(request.status).toBe('activation_failed');
      expect(typeof request.activationError).toBe('string');
      expect(request.activationError.length).toBeGreaterThan(0);
      expect(server.calendarOf('HAVEN')).toEqual(calendarBefore);
      expect(server.records('slaConfigurationHistory')).toEqual([]);

      const governance = governanceRequestsOf(run.calls);
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(requestId, 'activation_failed', { actorUserId: null, causedByUserId: null })]);
      expect(hasNoContext(governance[0])).toBe(true);
      expect(auditFor(server.auditEvents(), 'sla_configuration_request.activation_failed', requestId)).toHaveLength(1);
      expect(auditFor(server.auditEvents(), 'sla_configuration_request.activated', requestId)).toEqual([]);
    } finally {
      await server.close();
    }
  });

  // @spec SLA-GOV-034, SLA-GOV-038, SLA-HOURS-007, SLA-EVENT-006, SLA-EVENT-009
  it('fails the activation when the proposed calendar no longer validates under the live SLA configuration', async () => {
    await withServer(async (server) => {
      const before = server.calendarOf('HAVEN');
      // Sunday only, 09:00 to 09:15: valid while the largest allowance is 18 hours (72 weeks).
      const sundayOnly = calendarProposal(before, { workingDays: ['sun'], businessStartLocal: '09:00', businessEndLocal: '09:15' });
      const scheduled = await approvedCalendarRequest(server, TUESDAY_NINE_LOCAL, sundayOnly);

      // An allowance of 90 hours would need 360 weeks under that calendar.
      const admin = await server.signInAs('admin');
      const raised = await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qa_lead_review.medium': 90 }),
      });
      expect(raised.status).toBe('activated');

      const run = await server.runActivationsAt(TUESDAY_NINE_ISO);

      const request = server.record('slaConfigurationRequests', scheduled.id);
      expect(request.status).toBe('activation_failed');
      expect(typeof request.activationError).toBe('string');
      expect(request.activationError.length).toBeGreaterThan(0);
      // The changed weekly-time fields of the calendar are named (SLA design, Business-hour arithmetic rule 5).
      expect(request.activationError).toContain('businessEndLocal');
      expect(request.activationError).toContain('workingDays');
      expect(server.calendarOf('HAVEN')).toEqual(before);
      expect(server.records('slaConfigurationHistory').map((h) => h.sourceId)).toEqual([raised.id]);
      const governance = governanceRequestsOf(run.calls);
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(scheduled.id, 'activation_failed', { actorUserId: null, causedByUserId: null })]);
      expect(hasNoContext(governance[0])).toBe(true);
    });
  });
});

describe('attempts opened before an activation', () => {
  // @spec SLA-GOV-046
  it('keep their frozen calendar, allowance, deadlines and alert policy after calendar and SLA configuration changes', async () => {
    let evaluationId;
    const withEvaluation = await prepareSlaGovernanceStore({
      build: (doc) => {
        evaluationId = addEvaluationWithOpenSubmission(doc).id;
      },
    });

    await withSlaGovernanceServer({ document: withEvaluation }, async (server) => {
      const evaluation = server.record('evaluations', evaluationId);
      const [attempt] = evaluation.slaAttempts;
      // Opened Monday 10:00 New York with 9 business hours on the 09:00 to 18:00 calendar.
      expect(attempt).toMatchObject({
        stageType: 'qas_submission',
        allowanceBusinessHours: 9,
        deadlineIso: '2026-10-06T14:00:00.000Z',
        dueSoonAtIso: '2026-10-05T18:30:00.000Z',
        followUpAtIso: '2026-10-07T14:00:00.000Z',
        slaConfigRevisionSnapshot: 1,
      });
      expect(attempt.calendarSnapshot).toMatchObject({ revision: 1, businessStartLocal: '09:00', businessEndLocal: '18:00' });

      const admin = await server.signInAs('admin');
      await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')) });
      await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), {
          'allowancesBusinessHours.qas_submission': 4,
          'alertPolicy.dueSoonRemainingFraction': 0.25,
        }),
      });
      expect(server.calendarOf('HAVEN').revision).toBe(2);
      expect(server.slaConfigOf('HAVEN').revision).toBe(2);

      expect(server.record('evaluations', evaluationId)).toEqual(evaluation);
    });
  });
});

