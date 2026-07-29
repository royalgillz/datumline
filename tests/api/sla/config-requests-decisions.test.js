// @vitest-environment node
//
// API tests for the decisions and withdrawals on SLA configuration requests
// (sub-slice 2d): POST /api/sla-configuration-requests/:id/actions/{approve,
// reject,withdraw,cancel}, the stored decision, the decision reason rule, the
// version and status checks, the requester-only withdrawal, the decision and
// read rights of each role, a requester who has left, and the rule that the
// calendar and SLA configuration records change only by activation.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Configuration Governance: the lifecycle diagram (pending_approval to
//     scheduled, activated, rejected or withdrawn; scheduled to activated,
//     canceled or activation_failed); the role table (Administrator approves,
//     rejects and cancels; a Program Director withdraws their own pending
//     item; QA Lead and Operational Lead read requests and history; QAS and
//     Operational Personnel read only the calendar and active categories);
//     Decisions (a multiline `reason` of at least 10 characters, `baseVersion`
//     of the request record, `409 STALE_VERSION`, `409 INVALID_TRANSITION`);
//     Activation (an immediate approval activates inside the approving
//     transaction, `effectiveFromIso` the approval commit time); Requester
//     leaves; Events (one event per transition, an immediate approval emits
//     only `activated`); request bodies (`approve`, `reject` and `cancel`
//     take `{ baseVersion, reason }`, `withdraw` takes `{ baseVersion }`);
//     `decision` `{ byUserId, atIso, reason }`, null before, separate from
//     `requestReason`; the audit codes;
//   - Code modules, Registration, Permission declarations: withdrawing an item
//     someone else requested is `403 FORBIDDEN` with `details.action`;
//   - Read Access: a role with no visibility gets an empty list and `404` on a
//     single read;
// docs/intent/data-platform/data-platform-design.md: Shared conventions
// (check order: visibility 9 `404`, `baseVersion` 10 `409 STALE_VERSION`
// with `details.baseVersion` and `details.version`, permission 11 `403
// FORBIDDEN` with `details.action` `<collection>.<actionName>`, status 12);
// Endpoint style (a request that matches no route is `404 NOT_FOUND`).
//
// Times: each server starts at 2026-10-05T15:00Z (Monday 11:00 in New York,
// EDT, UTC-4); decisions run after the clock is moved a few minutes on.
//
// Assumptions where no design fixes the detail: "no context" on a governance
// notification request is accepted as an absent, null or empty `context`; a
// withdrawal stores no `decision`.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  changedAccount,
  GOV_ACCOUNTS,
  GOV_ACCOUNT_LIST,
  GOV_START_ISO,
  prepareSlaGovernanceStore,
  startSlaGovernanceServer,
  withSlaGovernanceServer,
  withStoredAccounts,
} from '../../helpers/server/sla-governance-server.js';
import {
  actedRequest,
  auditActionsFor,
  auditFor,
  closeAtFive,
  createdRequest,
  DECISION_REASON,
  expectedGovernanceRequest,
  governanceRequestsOf,
  hasNoContext,
  REQUEST_REASON,
  requestAction,
  SHORT_REASON,
  slaConfigProposal,
  withoutContext,
} from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = GOV_ACCOUNTS.admin;
const DIRECTOR = GOV_ACCOUNTS.director;
const DIRECTOR2 = GOV_ACCOUNTS.director2;

const DECIDE_ISO = '2026-10-05T15:10:00.000Z';

let document;

beforeAll(async () => {
  document = await prepareSlaGovernanceStore();
}, 60_000);

afterAll(async () => {
  await closeAllTestServers();
});

function withServer(fn) {
  return withSlaGovernanceServer({ document }, fn);
}

/** A director's pending calendar request (17:00 close), activating on approval or at `activationLocal`. */
async function pendingCalendarRequest(server, director, { activationLocal = null } = {}) {
  return createdRequest(director, { proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal });
}

/** A director's calendar request approved for 2026-10-07 09:00 local (13:00Z): scheduled. */
async function scheduledCalendarRequest(server, director, admin) {
  const pending = await pendingCalendarRequest(server, director, { activationLocal: '2026-10-07T09:00' });
  const scheduled = await actedRequest(admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });
  expect(scheduled.status).toBe('scheduled');
  return scheduled;
}

describe('approve', () => {
  // @spec SLA-GOV-012, SLA-GOV-030, SLA-GOV-044, SLA-GOV-042, SLA-EVENT-006, SLA-EVENT-008
  it('schedules a request with a future activation, stores the decision apart from the rationale and emits only scheduled', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');
      const pending = await pendingCalendarRequest(server, director, { activationLocal: '2026-10-07T09:00' });
      server.clock.set(DECIDE_ISO);
      const mark = server.notifyMark();

      const res = await requestAction(admin, pending.id, 'approve', { baseVersion: pending.version, reason: `  ${DECISION_REASON}  ` });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: pending.id,
        status: 'scheduled',
        activationAtIso: '2026-10-07T13:00:00.000Z',
        requestReason: REQUEST_REASON,
        decision: { byUserId: ADMIN.id, atIso: DECIDE_ISO, reason: DECISION_REASON },
      });
      expect(server.calendarOf('HAVEN')).toEqual(calendar);
      expect(server.records('slaConfigurationHistory')).toEqual([]);

      const governance = governanceRequestsOf(server.notifyCallsSince(mark));
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(pending.id, 'scheduled', { actorUserId: ADMIN.id })]);
      expect(hasNoContext(governance[0])).toBe(true);
      const approved = auditFor(server.auditEvents(), 'sla_configuration_request.approved', pending.id);
      expect(approved).toHaveLength(1);
      expect(approved[0]).toMatchObject({ entityType: 'sla_configuration_request', programCode: 'HAVEN', actorUserId: ADMIN.id, atIso: DECIDE_ISO });
    });
  });

  // @spec SLA-GOV-013, SLA-GOV-035, SLA-GOV-036, SLA-GOV-037, SLA-GOV-043, SLA-GOV-042, SLA-GOV-044, SLA-GOV-045
  it('activates a request with no activation time inside the approving transaction, effective from the approval commit time, emitting only activated', async () => {
    await withServer(async (server) => {
      const before = server.calendarOf('HAVEN');
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');
      const pending = await pendingCalendarRequest(server, director);
      server.clock.set(DECIDE_ISO);
      const mark = server.notifyMark();
      const revBefore = server.repo.storeRev();

      const res = await requestAction(admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

      expect(res.status).toBe(200);
      expect(server.repo.storeRev()).toBe(revBefore + 1);
      expect(res.body.data).toMatchObject({
        status: 'activated',
        activatedAtIso: DECIDE_ISO,
        effectiveFromIso: DECIDE_ISO,
        decision: { byUserId: ADMIN.id, atIso: DECIDE_ISO, reason: DECISION_REASON },
      });
      expect(server.calendarOf('HAVEN')).toMatchObject({ revision: 2, businessEndLocal: '17:00', effectiveFromIso: DECIDE_ISO, activatedByRequestId: pending.id });
      expect(server.records('slaConfigurationHistory')).toMatchObject([
        { subject: 'calendar', priorRevision: 1, newRevision: 2, sourceId: pending.id, activatedAtIso: DECIDE_ISO, effectiveFromIso: DECIDE_ISO },
      ]);

      const governance = governanceRequestsOf(server.notifyCallsSince(mark));
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(pending.id, 'activated', { actorUserId: ADMIN.id })]);
      const actions = auditActionsFor(server.auditEvents(), pending.id);
      expect(actions).toContain('sla_configuration_request.activated');
      expect(auditFor(server.auditEvents(), 'program_calendar.revised', before.id).filter((e) => e.atIso === DECIDE_ISO)).toHaveLength(1);
    });
  });
});

describe('reject', () => {
  // @spec SLA-GOV-014, SLA-GOV-030, SLA-GOV-044, SLA-GOV-042, SLA-EVENT-006
  it('rejects a pending request, stores the decision, writes sla_configuration_request.rejected and emits one rejected event', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');
      const pending = await pendingCalendarRequest(server, director);
      server.clock.set(DECIDE_ISO);
      const mark = server.notifyMark();

      const rejected = await actedRequest(admin, pending.id, 'reject', { baseVersion: pending.version, reason: 'The current window matches the contract terms.' });

      expect(rejected).toMatchObject({
        status: 'rejected',
        requestReason: REQUEST_REASON,
        decision: { byUserId: ADMIN.id, atIso: DECIDE_ISO, reason: 'The current window matches the contract terms.' },
      });
      expect(server.calendarOf('HAVEN')).toEqual(calendar);
      const governance = governanceRequestsOf(server.notifyCallsSince(mark));
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(pending.id, 'rejected', { actorUserId: ADMIN.id })]);
      expect(hasNoContext(governance[0])).toBe(true);
      expect(auditFor(server.auditEvents(), 'sla_configuration_request.rejected', pending.id)).toHaveLength(1);
    });
  });
});

describe('withdraw', () => {
  // @spec SLA-GOV-015, SLA-GOV-044, SLA-GOV-042, SLA-EVENT-006, SLA-EVENT-008
  it('lets the requesting director withdraw their pending request', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const pending = await pendingCalendarRequest(server, director);
      server.clock.set(DECIDE_ISO);
      const mark = server.notifyMark();

      const withdrawn = await actedRequest(director, pending.id, 'withdraw', { baseVersion: pending.version });

      expect(withdrawn).toMatchObject({ status: 'withdrawn', decision: null, requestedByUserId: DIRECTOR.id });
      const governance = governanceRequestsOf(server.notifyCallsSince(mark));
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(pending.id, 'withdrawn', { actorUserId: DIRECTOR.id })]);
      expect(hasNoContext(governance[0])).toBe(true);
      const audit = auditFor(server.auditEvents(), 'sla_configuration_request.withdrawn', pending.id);
      expect(audit).toHaveLength(1);
      expect(audit[0].actorUserId).toBe(DIRECTOR.id);
    });
  });

  // @spec SLA-GOV-016
  it('answers another Program Director of the program 403 FORBIDDEN with details.action slaConfigurationRequests.withdraw', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const pending = await pendingCalendarRequest(server, director);
      const director2 = await server.signInAs('director2');

      const res = await requestAction(director2, pending.id, 'withdraw', { baseVersion: pending.version });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.details.action).toBe('slaConfigurationRequests.withdraw');
      expect(server.record('slaConfigurationRequests', pending.id)).toMatchObject({ status: 'pending_approval', version: pending.version });
    });
  });

  // @spec SLA-GOV-016, SLA-GOV-019
  it('gives an Administrator no withdraw right (withdrawal needs governance.propose)', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const pending = await pendingCalendarRequest(server, director);
      const admin = await server.signInAs('admin');

      const res = await requestAction(admin, pending.id, 'withdraw', { baseVersion: pending.version });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.details.action).toBe('slaConfigurationRequests.withdraw');
    });
  });
});

describe('cancel', () => {
  // @spec SLA-GOV-017, SLA-GOV-030, SLA-GOV-044, SLA-GOV-042, SLA-EVENT-006
  it('cancels a scheduled request, stores the cancel decision, and the job then activates nothing', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');
      const scheduled = await scheduledCalendarRequest(server, director, admin);
      server.clock.set('2026-10-05T15:20:00.000Z');
      const mark = server.notifyMark();

      const canceled = await actedRequest(admin, scheduled.id, 'cancel', { baseVersion: scheduled.version, reason: 'Superseded by the holiday rota review.' });

      expect(canceled).toMatchObject({
        status: 'canceled',
        decision: { byUserId: ADMIN.id, atIso: '2026-10-05T15:20:00.000Z', reason: 'Superseded by the holiday rota review.' },
      });
      const governance = governanceRequestsOf(server.notifyCallsSince(mark));
      expect(governance.map(withoutContext)).toEqual([expectedGovernanceRequest(scheduled.id, 'canceled', { actorUserId: ADMIN.id })]);
      expect(hasNoContext(governance[0])).toBe(true);
      expect(auditFor(server.auditEvents(), 'sla_configuration_request.canceled', scheduled.id)).toHaveLength(1);

      const run = await server.runActivationsAt('2026-10-07T14:00:00.000Z');
      expect(run.storeRevAfter).toBe(run.storeRevBefore);
      expect(server.record('slaConfigurationRequests', scheduled.id).status).toBe('canceled');
      expect(server.calendarOf('HAVEN')).toEqual(calendar);
    });
  });
});

describe('decision checks', () => {
  // @spec SLA-GOV-029
  it('requires a decision reason of at least 10 characters after trimming for approve, reject and cancel', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');
      const pending = await pendingCalendarRequest(server, director);

      for (const name of ['approve', 'reject']) {
        const res = await requestAction(admin, pending.id, name, { baseVersion: pending.version, reason: SHORT_REASON });
        expect(res.status, name).toBe(422);
        expect(res.body.error.code, name).toBe('VALIDATION_FAILED');
        expect(Object.keys(res.body.error.fields), name).toEqual(['reason']);
      }
      expect(server.record('slaConfigurationRequests', pending.id)).toMatchObject({ status: 'pending_approval', decision: null });

      const scheduled = await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.ops_coaching': 12 }),
        activationLocal: '2026-10-08T09:00',
      });
      const cancel = await requestAction(admin, scheduled.id, 'cancel', { baseVersion: scheduled.version, reason: SHORT_REASON });
      expect(cancel.status).toBe(422);
      expect(Object.keys(cancel.body.error.fields)).toEqual(['reason']);
      expect(server.record('slaConfigurationRequests', scheduled.id).status).toBe('scheduled');
    });
  });

  // @spec SLA-GOV-031
  it('answers 409 STALE_VERSION to a decision or withdrawal carrying another baseVersion, changing nothing', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');
      const pending = await pendingCalendarRequest(server, director);
      const stale = pending.version + 1;

      const approve = await requestAction(admin, pending.id, 'approve', { baseVersion: stale, reason: DECISION_REASON });
      const withdraw = await requestAction(director, pending.id, 'withdraw', { baseVersion: stale });

      for (const res of [approve, withdraw]) {
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('STALE_VERSION');
        expect(res.body.error.details).toMatchObject({ baseVersion: stale, version: pending.version });
      }
      expect(server.record('slaConfigurationRequests', pending.id)).toMatchObject({ status: 'pending_approval', version: pending.version });
    });
  });

  // @spec SLA-GOV-032
  it('answers 409 INVALID_TRANSITION to a decision or withdrawal the status does not allow', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');

      const pending = await pendingCalendarRequest(server, director);
      const cancelPending = await requestAction(admin, pending.id, 'cancel', { baseVersion: pending.version, reason: DECISION_REASON });
      expect(cancelPending.status).toBe(409);
      expect(cancelPending.body.error.code).toBe('INVALID_TRANSITION');

      const rejected = await actedRequest(admin, pending.id, 'reject', { baseVersion: pending.version, reason: DECISION_REASON });
      for (const [client, name, body] of [
        [admin, 'approve', { baseVersion: rejected.version, reason: DECISION_REASON }],
        [admin, 'reject', { baseVersion: rejected.version, reason: DECISION_REASON }],
        [director, 'withdraw', { baseVersion: rejected.version }],
      ]) {
        const res = await requestAction(client, rejected.id, name, body);
        expect(res.status, name).toBe(409);
        expect(res.body.error.code, name).toBe('INVALID_TRANSITION');
      }

      const scheduled = await scheduledCalendarRequest(server, director, admin);
      const withdrawScheduled = await requestAction(director, scheduled.id, 'withdraw', { baseVersion: scheduled.version });
      expect(withdrawScheduled.status).toBe(409);
      expect(withdrawScheduled.body.error.code).toBe('INVALID_TRANSITION');
      expect(server.record('slaConfigurationRequests', scheduled.id).status).toBe('scheduled');
    });
  });
});

describe('decision rights by role', () => {
  // @spec SLA-GOV-019, SLA-GOV-021, SLA-GOV-023
  it('answers 403 FORBIDDEN with the action name to a director, a QA Lead and an Operational Lead deciding a request they can see', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const pending = await pendingCalendarRequest(server, director);

      for (const key of ['director', 'qaLead', 'opsLead']) {
        const client = await server.signInAs(key);
        for (const name of ['approve', 'reject']) {
          const res = await requestAction(client, pending.id, name, { baseVersion: pending.version, reason: DECISION_REASON });
          expect(res.status, `${key} ${name}`).toBe(403);
          expect(res.body.error.code, `${key} ${name}`).toBe('FORBIDDEN');
          expect(res.body.error.details.action, `${key} ${name}`).toBe(`slaConfigurationRequests.${name}`);
        }
      }
      expect(server.record('slaConfigurationRequests', pending.id)).toMatchObject({ status: 'pending_approval', decision: null });
    });
  });

  // @spec SLA-GOV-019, SLA-GOV-023
  it('lets only an Administrator cancel a scheduled request', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');
      const scheduled = await scheduledCalendarRequest(server, director, admin);

      const res = await requestAction(director, scheduled.id, 'cancel', { baseVersion: scheduled.version, reason: DECISION_REASON });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.details.action).toBe('slaConfigurationRequests.cancel');
    });
  });

  // @spec SLA-GOV-022
  it('answers QAS and Operational Personnel 404 NOT_FOUND on a decision, since they cannot see requests', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const pending = await pendingCalendarRequest(server, director);

      for (const key of ['qas', 'opsPersonnel']) {
        const client = await server.signInAs(key);
        const res = await requestAction(client, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });
        expect(res.status, key).toBe(404);
        expect(res.body.error.code, key).toBe('NOT_FOUND');
      }
    });
  });
});

describe('reading requests and history', () => {
  /** A pending calendar request and an activated sla_config change, so both lists have content. */
  async function requestAndHistory(server) {
    const director = await server.signInAs('director');
    const admin = await server.signInAs('admin');
    const pending = await pendingCalendarRequest(server, director);
    await createdRequest(admin, {
      subject: 'sla_config',
      proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.ops_coaching': 12 }),
    });
    const history = server.records('slaConfigurationHistory');
    expect(history).toHaveLength(1);
    return { pending, historyEntry: history[0] };
  }

  // @spec SLA-GOV-021
  it('lets a QA Lead and an Operational Lead of the program read requests and configuration history', async () => {
    await withServer(async (server) => {
      const { pending, historyEntry } = await requestAndHistory(server);

      for (const key of ['qaLead', 'opsLead']) {
        const client = await server.signInAs(key);
        const list = await client.get('/api/sla-configuration-requests', { query: { programCode: 'HAVEN' } });
        expect(list.status, key).toBe(200);
        expect(list.body.data.map((r) => r.id), key).toContain(pending.id);
        const one = await client.get(`/api/sla-configuration-requests/${pending.id}`);
        expect(one.status, key).toBe(200);
        expect(one.body.data, key).toMatchObject({ id: pending.id, status: 'pending_approval' });
        const history = await client.get('/api/sla-configuration-history', { query: { programCode: 'HAVEN' } });
        expect(history.status, key).toBe(200);
        expect(history.body.data.map((h) => h.id), key).toEqual([historyEntry.id]);
      }
    });
  });

  // @spec SLA-GOV-022
  it('gives QAS and Operational Personnel an empty list and 404 for requests and history', async () => {
    await withServer(async (server) => {
      const { pending } = await requestAndHistory(server);

      for (const key of ['qas', 'opsPersonnel']) {
        const client = await server.signInAs(key);
        const list = await client.get('/api/sla-configuration-requests', { query: { programCode: 'HAVEN' } });
        expect(list.status, key).toBe(200);
        expect(list.body.data, key).toEqual([]);
        const one = await client.get(`/api/sla-configuration-requests/${pending.id}`);
        expect(one.status, key).toBe(404);
        expect(one.body.error.code, key).toBe('NOT_FOUND');
        const history = await client.get('/api/sla-configuration-history', { query: { programCode: 'HAVEN' } });
        expect(history.status, key).toBe(200);
        expect(history.body.data, key).toEqual([]);
      }
    });
  });
});

describe('a requester who has left', () => {
  // @spec SLA-GOV-041
  it('keeps a deactivated or unassigned requester\'s pending and scheduled requests decidable by an Administrator', async () => {
    let stored;
    let pendingId;
    let scheduledId;
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const director2 = await server.signInAs('director2');
      const admin = await server.signInAs('admin');
      pendingId = (await pendingCalendarRequest(server, director)).id;
      const proposal = await createdRequest(director2, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.ops_coaching': 12 }),
        activationLocal: '2026-10-08T09:00',
      });
      const scheduled = await actedRequest(admin, proposal.id, 'approve', { baseVersion: proposal.version, reason: DECISION_REASON });
      expect(scheduled.status).toBe('scheduled');
      scheduledId = scheduled.id;
      stored = await server.readStore();
    });

    // The director is deactivated and the second director loses HAVEN.
    const accounts = GOV_ACCOUNT_LIST.map((account) => {
      if (account.id === DIRECTOR.id) return changedAccount(account, { status: 'inactive' });
      if (account.id === DIRECTOR2.id) return changedAccount(account, { programCodes: ['OTHER'] });
      return account;
    });
    const server = await startSlaGovernanceServer({ document: withStoredAccounts(stored, accounts), accounts, clockIso: '2026-10-05T16:00:00.000Z' });
    try {
      const admin = await server.signInAs('admin');
      const pending = server.record('slaConfigurationRequests', pendingId);
      const scheduled = server.record('slaConfigurationRequests', scheduledId);

      const approved = await actedRequest(admin, pendingId, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });
      const canceled = await actedRequest(admin, scheduledId, 'cancel', { baseVersion: scheduled.version, reason: DECISION_REASON });

      expect(approved).toMatchObject({ status: 'activated', requestedByUserId: DIRECTOR.id, effectiveFromIso: '2026-10-05T16:00:00.000Z' });
      expect(canceled).toMatchObject({ status: 'canceled', requestedByUserId: DIRECTOR2.id });
      expect(server.calendarOf('HAVEN')).toMatchObject({ revision: 2, businessEndLocal: '17:00' });
    } finally {
      await server.close();
    }
  });
});

describe('records change only through activation', () => {
  // @spec SLA-GOV-001
  it('leaves the calendar and SLA configuration untouched through proposals, rejections, withdrawals, scheduling and cancellation', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const config = server.slaConfigOf('HAVEN');
      const director = await server.signInAs('director');
      const admin = await server.signInAs('admin');

      const first = await pendingCalendarRequest(server, director);
      await actedRequest(admin, first.id, 'reject', { baseVersion: first.version, reason: DECISION_REASON });
      const second = await pendingCalendarRequest(server, director);
      await actedRequest(director, second.id, 'withdraw', { baseVersion: second.version });
      const scheduled = await scheduledCalendarRequest(server, director, admin);
      await actedRequest(admin, scheduled.id, 'cancel', { baseVersion: scheduled.version, reason: DECISION_REASON });
      const configItem = await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(config, { 'allowancesBusinessHours.ops_coaching': 12 }),
        activationLocal: '2026-10-08T09:00',
      });
      await actedRequest(admin, configItem.id, 'cancel', { baseVersion: configItem.version, reason: DECISION_REASON });

      expect(server.calendarOf('HAVEN')).toEqual(calendar);
      expect(server.slaConfigOf('HAVEN')).toEqual(config);
      expect(server.records('slaConfigurationHistory')).toEqual([]);
    });
  });

  // @spec SLA-GOV-001
  it('offers no action that edits a calendar or SLA configuration record', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const config = server.slaConfigOf('HAVEN');
      const admin = await server.signInAs('admin');

      const calendarEdit = await admin.action('programCalendars', calendar.id, 'update', { baseVersion: calendar.version, businessEndLocal: '17:00' });
      const configEdit = await admin.action('programSlaConfigs', config.id, 'update', { baseVersion: config.version, alertPolicy: { dueSoonRemainingFraction: 0.25, followUpAfterOverdueBusinessHours: null } });

      expect(calendarEdit.status).toBe(404);
      expect(calendarEdit.body.error.code).toBe('NOT_FOUND');
      expect(configEdit.status).toBe(404);
      expect(configEdit.body.error.code).toBe('NOT_FOUND');
      expect(server.calendarOf('HAVEN')).toEqual(calendar);
      expect(server.slaConfigOf('HAVEN')).toEqual(config);
    });
  });

  // @spec SLA-GOV-001, SLA-CAL-013
  it('changes the calendar only by an activation, which names the activated request', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const request = await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')) });

      const writes = server.auditEvents().filter((e) => e.entityType === 'program_calendar' && e.atIso === GOV_START_ISO);
      expect(writes.map((e) => e.action)).toEqual(['program_calendar.revised']);
      expect(server.calendarOf('HAVEN').activatedByRequestId).toBe(request.id);
    });
  });
});
