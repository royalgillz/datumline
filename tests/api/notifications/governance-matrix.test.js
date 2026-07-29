// @vitest-environment node
//
// End-to-end tests of NOTIF's governance matrix (sub-slice 2g, area A7):
// every status an SLA configuration request or a breach category change set
// reaches, through the real SLA governance API and the real `sla.activations`
// job, and the notifications and ledger rows the real NOTIF component writes
// for it.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md:
//   - Notification Matrix, Governance (producer: SLA): one rule set for both
//     families, types `sla_configuration_request_<status>` and
//     `breach_category_change_set_<status>`; recipients resolve within the
//     record's one program; pending_approval to Admins (`action`, work key
//     `<entityType>:<id>:pending_approval`, required); scheduled to the
//     Requester (`info`); activated to Program QA Leads, Program Ops Leads,
//     Program Directors, Admins and Requester (`info`); rejected to the
//     Requester (`info`, required); withdrawn to Admins (`info`); canceled to
//     the Requester (`info`); activation_failed to Admins (`action`, no work
//     key) and the Requester (`info`), required; an immediate approval emits
//     only `activated`; the activation job carries `causedByUserId` = the
//     approving Administrator; an `activation_failed` request carries
//     `causedByUserId` null; an Administrator's direct change never notifies
//     that Administrator;
//   - Recipient rules: Requester is `requestedByUserId`;
//   - Type Catalog: governance `occurrenceRef` is `${id}:${status}`; the
//     delivered key is `${type}|${entityId}|${occurrenceRef}|${recipientUserId}`
//     and a suppressed one `${type}|${entityId}|${occurrenceRef}|#${outcome}`;
//   - Data Model: `category` `governance`, `groupKey`
//     `${entityType}:${entityId}`, `workKey` null on `info` items;
//   - Deep Links: `sla_configuration_request` and `breach_category_change_set`
//     links carry no focus;
// docs/intent/sla/sla-design.md, SLA Configuration Governance and Breach
// Category Governance (state machines, roles, request bodies, Activation and
// Job rules).
//
// Servers: notif-matrix-server.js startNotifGovServer (A4's startNotifServer:
// data, real IAM, MDATA, SLA and NOTIF, stub EVAL, manual clock at
// 2026-10-05T15:00Z, Monday 11:00 in New York, scheduling off). Accounts in
// HAVEN: qaLead (QA Lead), opsLead (Ops Lead), director and director2
// (Program Directors), qas and opsPersonnel; admin and admin2
// (Administrators); qaLeadOther is the QA Lead of OTHER.
//
// Readings where no design fixes the detail:
//   - "no focus" on a governance link is stored as `focus: null`;
//   - a deactivated requester stands for a requester who left: the store file
//     is edited between two servers (no IAM action is part of these tests);
//   - the `reason` of a `no_recipient` row is the key `no_eligible_recipient`
//     (notifications design, Ledger entry and processing step 5).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  deactivateStoredUser,
  NOTIF_GOV_ACCOUNTS,
  prepareNotifGovStore,
  restartNotifGovServer,
  startNotifGovServer,
} from '../../helpers/server/notif-matrix-server.js';
import { approved, decide, directWith, settle, submittedWith } from '../../helpers/server/sla-changeset-server.js';
import { actedRequest, calendarProposal, closeAtFive, createdRequest, DECISION_REASON, slaConfigProposal } from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PREPARE_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 90_000;

const A = NOTIF_GOV_ACCOUNTS;

const SCR = 'sla_configuration_request';
const BCS = 'breach_category_change_set';

/** 2026-10-06 09:00 in New York (EDT, UTC-4). */
const TUESDAY_NINE_LOCAL = '2026-10-06T09:00';
const TUESDAY_NINE_ISO = '2026-10-06T13:00:00.000Z';

let document;
let server = null;

beforeAll(async () => {
  document = await prepareNotifGovStore();
}, PREPARE_TIMEOUT_MS);

afterEach(async () => {
  if (server) await server.close();
  server = null;
  await closeAllTestServers();
});

async function start() {
  server = await startNotifGovServer({ document });
  return server;
}

function typeOf(entityType, status) {
  return `${entityType}_${status}`;
}

function byRecipient(rows) {
  return [...rows].sort((a, b) => (a.recipientUserId < b.recipientUserId ? -1 : a.recipientUserId > b.recipientUserId ? 1 : 0));
}

/**
 * The stored fields of one governance notification.
 * @param {{ entityType: string, id: string, status: string, recipient: object, priority: 'action' | 'info', actorUserId: string | null, causedByUserId?: string | null, workKey?: string | null, programCode?: string }} opts
 */
function governanceNotification({ entityType, id, status, recipient, priority, actorUserId, causedByUserId = null, workKey = null, programCode = 'HAVEN' }) {
  const type = typeOf(entityType, status);
  const expected = {
    recipientUserId: recipient.id,
    type,
    category: 'governance',
    priority,
    link: { entityType, entityId: id, focus: null },
    programCode,
    groupKey: `${entityType}:${id}`,
    actorUserId,
    causedByUserId,
    deduplicationKey: `${type}|${id}|${id}:${status}|${recipient.id}`,
    workKey,
    readAtIso: null,
  };
  return expected;
}

/** The expected notifications of one status, sorted by recipient. */
function expectedFor({ entityType, id, status, recipients, actorUserId, causedByUserId = null, programCode = 'HAVEN' }) {
  return byRecipient(
    recipients.map(({ account, priority, workKey = null }) =>
      governanceNotification({ entityType, id, status, recipient: account, priority, actorUserId, causedByUserId, workKey, programCode }),
    ),
  );
}

/** The `activated` recipients in HAVEN for an actor and a cause (both excluded). */
function activatedRecipients({ requester, excluded }) {
  const rules = [A.qaLead, A.opsLead, A.director, A.director2, A.admin, A.admin2, requester];
  const seen = new Set();
  const list = [];
  for (const account of rules) {
    if (seen.has(account.id)) continue;
    seen.add(account.id);
    if (excluded.some((e) => e && e.id === account.id)) continue;
    list.push({ account, priority: 'info' });
  }
  return list;
}

/** A Program Director's pending calendar request (17:00 close). */
async function pendingCalendarRequest(s, { activationLocal = null, proposedValue } = {}) {
  const director = await s.client('director');
  return createdRequest(director, { proposedValue: proposedValue ?? closeAtFive(s.calendarOf('HAVEN')), activationLocal });
}

describe('pending_approval', () => {
  // @spec NOTIF-GOV-001, NOTIF-GOV-003, NOTIF-GOV-013, NOTIF-DEDUP-018
  it('sends sla_configuration_request_pending_approval to every Administrator as action with the pending_approval work key and a focus-less request link', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s);

    expect(pending.id).toMatch(/^SCR-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(pending.status).toBe('pending_approval');
    expect(byRecipient(s.governanceNotifications(SCR, pending.id, 'pending_approval'))).toMatchObject(
      expectedFor({
        entityType: SCR,
        id: pending.id,
        status: 'pending_approval',
        actorUserId: A.director.id,
        recipients: [
          { account: A.admin, priority: 'action', workKey: `${SCR}:${pending.id}:pending_approval` },
          { account: A.admin2, priority: 'action', workKey: `${SCR}:${pending.id}:pending_approval` },
        ],
      }),
    );
    expect(s.notifications(pending.id)).toHaveLength(2);
    const rows = byRecipient(s.governanceLedger(SCR, pending.id, 'pending_approval'));
    expect(rows.map((r) => [r.outcome, r.entityType, r.entityId, r.occurrenceRef, r.recipientUserId])).toEqual(
      byRecipient([A.admin, A.admin2].map((a) => ({ recipientUserId: a.id }))).map((r) => [
        'delivered',
        SCR,
        pending.id,
        `${pending.id}:pending_approval`,
        r.recipientUserId,
      ]),
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-001, NOTIF-GOV-003, NOTIF-GOV-013, NOTIF-DEDUP-018
  it('sends breach_category_change_set_pending_approval to every Administrator as action with the change set work key and a focus-less change set link', async () => {
    const s = await start();
    const set = await submittedWith(await s.client('director'), [{ op: 'create', label: 'Vendor delay' }]);

    expect(set.id).toMatch(/^BCS-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(set.status).toBe('pending_approval');
    expect(byRecipient(s.governanceNotifications(BCS, set.id, 'pending_approval'))).toMatchObject(
      expectedFor({
        entityType: BCS,
        id: set.id,
        status: 'pending_approval',
        actorUserId: A.director.id,
        recipients: [
          { account: A.admin, priority: 'action', workKey: `${BCS}:${set.id}:pending_approval` },
          { account: A.admin2, priority: 'action', workKey: `${BCS}:${set.id}:pending_approval` },
        ],
      }),
    );
    expect(s.notifications(set.id).map((n) => n.type)).toEqual([typeOf(BCS, 'pending_approval'), typeOf(BCS, 'pending_approval')]);
    expect(s.governanceLedger(BCS, set.id, 'pending_approval').map((r) => r.occurrenceRef)).toEqual([
      `${set.id}:pending_approval`,
      `${set.id}:pending_approval`,
    ]);
  }, TEST_TIMEOUT_MS);
});

describe('approval with immediate activation', () => {
  // @spec NOTIF-GOV-005, NOTIF-GOV-010, NOTIF-GOV-002, NOTIF-RULE-014, NOTIF-DEDUP-018
  it('produces only activated, once per HAVEN QA Lead, Ops Lead, Program Director and other Administrator, and nothing for the approving Administrator', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s);
    const admin = await s.client('admin');

    const activated = await actedRequest(admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

    expect(activated.status).toBe('activated');
    expect(byRecipient(s.governanceNotifications(SCR, pending.id, 'activated'))).toMatchObject(
      expectedFor({
        entityType: SCR,
        id: pending.id,
        status: 'activated',
        actorUserId: A.admin.id,
        recipients: activatedRecipients({ requester: A.director, excluded: [A.admin] }),
      }),
    );
    // The requester is matched by Program Directors first and kept once.
    expect(s.notifications(pending.id).filter((n) => n.recipientUserId === A.director.id).map((n) => n.type)).toEqual([typeOf(SCR, 'activated')]);
    // Only activated: no scheduled notification or ledger row for this approval.
    expect(s.governanceLedger(SCR, pending.id, 'scheduled')).toEqual([]);
    expect(s.governanceNotifications(SCR, pending.id, 'scheduled')).toEqual([]);
    expect(s.notifications(pending.id).filter((n) => n.recipientUserId === A.admin.id).map((n) => n.type)).toEqual([typeOf(SCR, 'pending_approval')]);
    expect(s.governanceLedger(SCR, pending.id, 'activated').some((r) => r.recipientUserId === A.admin.id)).toBe(false);
    // Program scope: neither OTHER's QA Lead nor the roles outside the rule set.
    const recipients = new Set(s.notifications(pending.id).map((n) => n.recipientUserId));
    expect(recipients.has(A.qaLeadOther.id)).toBe(false);
    expect(recipients.has(A.qas.id)).toBe(false);
    expect(recipients.has(A.opsPersonnel.id)).toBe(false);
    for (const n of s.governanceNotifications(SCR, pending.id, 'activated')) {
      expect(typeof n.sourceRequestId).toBe('string');
      expect(n.sourceRequestId.length).toBeGreaterThan(0);
      expect(n.sourceJobName).toBeNull();
    }
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-001, NOTIF-GOV-005, NOTIF-GOV-010, NOTIF-GOV-013
  it('applies the same activated rule set to an immediately approved breach category change set', async () => {
    const s = await start();
    const set = await submittedWith(await s.client('director'), [{ op: 'create', label: 'Vendor delay' }]);

    const activated = await approved(await s.client('admin'), set);

    expect(activated.status).toBe('activated');
    expect(byRecipient(s.governanceNotifications(BCS, set.id, 'activated'))).toMatchObject(
      expectedFor({
        entityType: BCS,
        id: set.id,
        status: 'activated',
        actorUserId: A.admin.id,
        recipients: activatedRecipients({ requester: A.director, excluded: [A.admin] }),
      }),
    );
    expect(s.governanceLedger(BCS, set.id, 'scheduled')).toEqual([]);
    expect(s.notifications(set.id).every((n) => n.link.entityType === BCS && n.link.entityId === set.id && n.link.focus === null)).toBe(true);
  }, TEST_TIMEOUT_MS);
});

describe('program scope', () => {
  // @spec NOTIF-GOV-002, NOTIF-GOV-012
  it('resolves an OTHER request\'s activated recipients within OTHER only: its QA Lead and the other Administrator', async () => {
    const s = await start();
    const admin = await s.client('admin');

    const direct = await createdRequest(admin, { programCode: 'OTHER', proposedValue: closeAtFive(s.calendarOf('OTHER')) });

    expect(direct).toMatchObject({ status: 'activated', direct: true, requestedByUserId: A.admin.id, programCode: 'OTHER' });
    expect(byRecipient(s.notifications(direct.id))).toMatchObject(
      expectedFor({
        entityType: SCR,
        id: direct.id,
        status: 'activated',
        actorUserId: A.admin.id,
        programCode: 'OTHER',
        recipients: [
          { account: A.qaLeadOther, priority: 'info' },
          { account: A.admin2, priority: 'info' },
        ],
      }),
    );
  }, TEST_TIMEOUT_MS);
});

describe('scheduled activation by the job', () => {
  // @spec NOTIF-GOV-004, NOTIF-RULE-014
  it('sends scheduled to the requesting Program Director only, as info with no work key', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s, { activationLocal: TUESDAY_NINE_LOCAL });

    const scheduled = await actedRequest(await s.client('admin'), pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

    expect(scheduled.status).toBe('scheduled');
    expect(scheduled.requestedByUserId).toBe(A.director.id);
    expect(s.governanceNotifications(SCR, pending.id, 'scheduled')).toMatchObject(
      expectedFor({ entityType: SCR, id: pending.id, status: 'scheduled', actorUserId: A.admin.id, recipients: [{ account: A.director, priority: 'info' }] }),
    );
    expect(s.governanceLedger(SCR, pending.id, 'scheduled').map((r) => [r.outcome, r.recipientUserId, r.occurrenceRef])).toEqual([
      ['delivered', A.director.id, `${pending.id}:scheduled`],
    ]);
    expect(s.governanceNotifications(SCR, pending.id, 'activated')).toEqual([]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-011, NOTIF-ACTOR-004, NOTIF-ACTOR-006, NOTIF-GOV-005
  it('activates through sla.activations with causedByUserId the approving Administrator, who receives nothing', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s, { activationLocal: TUESDAY_NINE_LOCAL });
    await actedRequest(await s.client('admin'), pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

    await s.runActivationsAt(TUESDAY_NINE_ISO);

    expect(s.record('slaConfigurationRequests', pending.id).status).toBe('activated');
    const activated = s.governanceNotifications(SCR, pending.id, 'activated');
    expect(byRecipient(activated)).toMatchObject(
      expectedFor({
        entityType: SCR,
        id: pending.id,
        status: 'activated',
        actorUserId: null,
        causedByUserId: A.admin.id,
        recipients: activatedRecipients({ requester: A.director, excluded: [A.admin] }),
      }),
    );
    for (const n of activated) {
      expect(n.sourceJobName).toBe('sla.activations');
      expect(n.sourceRequestId).toBeNull();
    }
    expect(s.governanceLedger(SCR, pending.id, 'activated').map((r) => r.causedByUserId)).toEqual(activated.map(() => A.admin.id));
    expect(s.governanceLedger(SCR, pending.id, 'activated').some((r) => r.recipientUserId === A.admin.id)).toBe(false);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-011, NOTIF-ACTOR-004, NOTIF-GOV-001
  it('activates a scheduled breach category change set through the job with the approver as cause and no notification to that approver', async () => {
    const s = await start();
    const set = await submittedWith(await s.client('director'), [{ op: 'create', label: 'Vendor delay' }], { activationLocal: TUESDAY_NINE_LOCAL });
    const scheduled = await approved(await s.client('admin2'), set);
    expect(scheduled.status).toBe('scheduled');

    await s.runActivationsAt(TUESDAY_NINE_ISO);

    expect(s.record('breachCategoryChangeSets', set.id).status).toBe('activated');
    expect(byRecipient(s.governanceNotifications(BCS, set.id, 'activated'))).toMatchObject(
      expectedFor({
        entityType: BCS,
        id: set.id,
        status: 'activated',
        actorUserId: null,
        causedByUserId: A.admin2.id,
        recipients: activatedRecipients({ requester: A.director, excluded: [A.admin2] }),
      }),
    );
  }, TEST_TIMEOUT_MS);
});

describe('rejected, withdrawn and canceled', () => {
  // @spec NOTIF-GOV-006, NOTIF-RULE-014
  it('sends rejected to the requesting Program Director as info', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s);

    await actedRequest(await s.client('admin'), pending.id, 'reject', { baseVersion: pending.version, reason: DECISION_REASON });

    expect(s.governanceNotifications(SCR, pending.id, 'rejected')).toMatchObject(
      expectedFor({ entityType: SCR, id: pending.id, status: 'rejected', actorUserId: A.admin.id, recipients: [{ account: A.director, priority: 'info' }] }),
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-007
  it('sends withdrawn to every Administrator as info and nothing to the withdrawing Program Director', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s);

    const withdrawn = await actedRequest(await s.client('director'), pending.id, 'withdraw', { baseVersion: pending.version });

    expect(withdrawn.status).toBe('withdrawn');
    expect(byRecipient(s.governanceNotifications(SCR, pending.id, 'withdrawn'))).toMatchObject(
      expectedFor({
        entityType: SCR,
        id: pending.id,
        status: 'withdrawn',
        actorUserId: A.director.id,
        recipients: [
          { account: A.admin, priority: 'info' },
          { account: A.admin2, priority: 'info' },
        ],
      }),
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-007, NOTIF-GOV-001
  it('sends breach_category_change_set_withdrawn to every Administrator as info', async () => {
    const s = await start();
    const set = await submittedWith(await s.client('director'), [{ op: 'create', label: 'Vendor delay' }]);

    const res = await settle(await s.client('director'), set.id, 'withdraw', { baseVersion: set.version });

    expect(res.status).toBe(200);
    expect(byRecipient(s.governanceNotifications(BCS, set.id, 'withdrawn'))).toMatchObject(
      expectedFor({
        entityType: BCS,
        id: set.id,
        status: 'withdrawn',
        actorUserId: A.director.id,
        recipients: [
          { account: A.admin, priority: 'info' },
          { account: A.admin2, priority: 'info' },
        ],
      }),
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-008, NOTIF-RULE-014
  it('sends canceled to the requesting Program Director as info', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s, { activationLocal: TUESDAY_NINE_LOCAL });
    const admin = await s.client('admin');
    const scheduled = await actedRequest(admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

    const canceled = await actedRequest(admin, pending.id, 'cancel', { baseVersion: scheduled.version, reason: DECISION_REASON });

    expect(canceled.status).toBe('canceled');
    expect(s.governanceNotifications(SCR, pending.id, 'canceled')).toMatchObject(
      expectedFor({ entityType: SCR, id: pending.id, status: 'canceled', actorUserId: A.admin.id, recipients: [{ account: A.director, priority: 'info' }] }),
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-006, NOTIF-GOV-004, NOTIF-GOV-008, NOTIF-RULE-014
  it('writes one no_recipient row for rejected and nothing for scheduled or canceled when the requester is inactive', async () => {
    let s = await start();
    const toReject = await pendingCalendarRequest(s);
    const director = await s.client('director');
    const toCancel = await createdRequest(director, {
      subject: 'sla_config',
      proposedValue: slaConfigProposal(s.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qas_submission': 8 }),
      activationLocal: TUESDAY_NINE_LOCAL,
    });

    s = await restartNotifGovServer(s, {
      edit: (doc, { atIso }) => {
        deactivateStoredUser(doc, A.director.id, { atIso, byUserId: A.admin.id });
      },
    });
    server = s;
    const admin = await s.client('admin');

    await actedRequest(admin, toReject.id, 'reject', { baseVersion: toReject.version, reason: DECISION_REASON });
    const scheduled = await actedRequest(admin, toCancel.id, 'approve', { baseVersion: toCancel.version, reason: DECISION_REASON });
    expect(scheduled.status).toBe('scheduled');
    await actedRequest(admin, toCancel.id, 'cancel', { baseVersion: scheduled.version, reason: DECISION_REASON });

    const rejectedRows = s.governanceLedger(SCR, toReject.id, 'rejected');
    expect(rejectedRows).toHaveLength(1);
    expect(rejectedRows[0]).toMatchObject({
      outcome: 'no_recipient',
      type: typeOf(SCR, 'rejected'),
      category: 'governance',
      entityType: SCR,
      entityId: toReject.id,
      programCode: 'HAVEN',
      occurrenceRef: `${toReject.id}:rejected`,
      deduplicationKey: `${typeOf(SCR, 'rejected')}|${toReject.id}|${toReject.id}:rejected|#no_recipient`,
      recipientUserId: null,
      notificationId: null,
      actorUserId: A.admin.id,
      causedByUserId: null,
    });
    expect(rejectedRows[0].reason).toBe('no_eligible_recipient');
    expect(s.governanceNotifications(SCR, toReject.id, 'rejected')).toEqual([]);

    expect(s.governanceLedger(SCR, toCancel.id, 'scheduled')).toEqual([]);
    expect(s.governanceLedger(SCR, toCancel.id, 'canceled')).toEqual([]);
    expect(s.governanceNotifications(SCR, toCancel.id, 'scheduled')).toEqual([]);
    expect(s.governanceNotifications(SCR, toCancel.id, 'canceled')).toEqual([]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-008, NOTIF-GOV-001
  it('sends breach_category_change_set_canceled to the requesting Program Director as info', async () => {
    const s = await start();
    const set = await submittedWith(await s.client('director'), [{ op: 'create', label: 'Vendor delay' }], { activationLocal: TUESDAY_NINE_LOCAL });
    const admin = await s.client('admin');
    const scheduled = await approved(admin, set);

    const res = await decide(admin, set.id, 'cancel', { baseVersion: scheduled.version });

    expect(res.status).toBe(200);
    expect(s.governanceNotifications(BCS, set.id, 'canceled')).toMatchObject(
      expectedFor({ entityType: BCS, id: set.id, status: 'canceled', actorUserId: A.admin.id, recipients: [{ account: A.director, priority: 'info' }] }),
    );
  }, TEST_TIMEOUT_MS);
});

describe('activation_failed', () => {
  // @spec NOTIF-GOV-009, NOTIF-RULE-014, NOTIF-DEDUP-018
  it('sends activation_failed to every Administrator, the approver included, as action with no work key and to the requester as info', async () => {
    const s = await start();
    // Sunday only, 09:00 to 09:15: valid while the largest allowance is 18 hours.
    const sundayOnly = calendarProposal(s.calendarOf('HAVEN'), { workingDays: ['sun'], businessStartLocal: '09:00', businessEndLocal: '09:15' });
    const pending = await pendingCalendarRequest(s, { activationLocal: TUESDAY_NINE_LOCAL, proposedValue: sundayOnly });
    const admin = await s.client('admin');
    const scheduled = await actedRequest(admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });
    expect(scheduled.status).toBe('scheduled');
    // An allowance of 90 hours would need 360 weeks under that calendar.
    const raised = await createdRequest(admin, {
      subject: 'sla_config',
      proposedValue: slaConfigProposal(s.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qa_lead_review.medium': 90 }),
    });
    expect(raised.status).toBe('activated');

    await s.runActivationsAt(TUESDAY_NINE_ISO);

    expect(s.record('slaConfigurationRequests', pending.id).status).toBe('activation_failed');
    const failed = s.governanceNotifications(SCR, pending.id, 'activation_failed');
    expect(byRecipient(failed)).toMatchObject(
      expectedFor({
        entityType: SCR,
        id: pending.id,
        status: 'activation_failed',
        actorUserId: null,
        causedByUserId: null,
        recipients: [
          { account: A.admin, priority: 'action', workKey: null },
          { account: A.admin2, priority: 'action', workKey: null },
          { account: A.director, priority: 'info', workKey: null },
        ],
      }),
    );
    for (const n of failed) {
      expect(n.sourceJobName).toBe('sla.activations');
      expect(n.workClosedAtIso).toBeNull();
    }
    expect(s.governanceLedger(SCR, pending.id, 'activation_failed').map((r) => r.occurrenceRef)).toEqual(failed.map(() => `${pending.id}:activation_failed`));
    expect(s.governanceNotifications(SCR, pending.id, 'activated')).toEqual([]);
  }, TEST_TIMEOUT_MS);
});

describe('Administrator direct changes', () => {
  // @spec NOTIF-GOV-012, NOTIF-GOV-005
  it('notifies the program leads and the other Administrator about a direct immediate SLA configuration change, never the Administrator who made it', async () => {
    const s = await start();
    const admin = await s.client('admin');

    const direct = await createdRequest(admin, {
      subject: 'sla_config',
      proposedValue: slaConfigProposal(s.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qas_submission': 8 }),
    });

    expect(direct).toMatchObject({ status: 'activated', direct: true, requestedByUserId: A.admin.id });
    expect(byRecipient(s.notifications(direct.id))).toMatchObject(
      expectedFor({
        entityType: SCR,
        id: direct.id,
        status: 'activated',
        actorUserId: A.admin.id,
        recipients: activatedRecipients({ requester: A.admin, excluded: [A.admin] }),
      }),
    );
    expect(s.ledger(direct.id).some((r) => r.recipientUserId === A.admin.id)).toBe(false);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-GOV-012, NOTIF-GOV-004, NOTIF-ACTOR-004
  it('does not notify the Administrator about their own direct change set, scheduled or activated by the job', async () => {
    const s = await start();
    const admin = await s.client('admin');

    const direct = await directWith(admin, [{ op: 'create', label: 'Vendor delay' }], {
      baseCategoriesRevision: s.categoriesRevisionOf('HAVEN'),
      activationLocal: TUESDAY_NINE_LOCAL,
    });
    expect(direct).toMatchObject({ status: 'scheduled', direct: true, requestedByUserId: A.admin.id });
    // The requester is the actor, so the scheduled item has nobody to tell.
    expect(s.governanceNotifications(BCS, direct.id, 'scheduled')).toEqual([]);
    expect(s.governanceLedger(BCS, direct.id, 'scheduled')).toEqual([]);

    await s.runActivationsAt(TUESDAY_NINE_ISO);

    expect(s.record('breachCategoryChangeSets', direct.id).status).toBe('activated');
    expect(byRecipient(s.notifications(direct.id))).toMatchObject(
      expectedFor({
        entityType: BCS,
        id: direct.id,
        status: 'activated',
        actorUserId: null,
        // SLA-EVENT-009: for an Administrator's direct item, the Administrator who made it (requestedByUserId).
        causedByUserId: A.admin.id,
        recipients: activatedRecipients({ requester: A.admin, excluded: [A.admin] }),
      }),
    );
    expect(s.notifications(direct.id).some((n) => n.recipientUserId === A.admin.id)).toBe(false);
  }, TEST_TIMEOUT_MS);
});

// Walkthrough S3: a governance title names the change by its subject, so the producer stores the subject key.
describe('governance params', () => {
  // @spec NOTIF-MODEL-034
  it('stores the status and the subject key on a request notice, and breach_categories on a change set notice', async () => {
    const s = await start();
    const pending = await pendingCalendarRequest(s);
    const requestNotices = s.governanceNotifications(SCR, pending.id, 'pending_approval');
    expect(requestNotices.length).toBeGreaterThan(0);
    for (const notice of requestNotices) expect(notice.params).toEqual({ status: 'pending_approval', subject: 'calendar' });
    const set = await submittedWith(await s.client('director'), [{ op: 'create', label: 'Vendor delay' }]);
    const setNotices = s.governanceNotifications(BCS, set.id, 'pending_approval');
    expect(setNotices.length).toBeGreaterThan(0);
    for (const notice of setNotices) expect(notice.params).toEqual({ status: 'pending_approval', subject: 'breach_categories' });
  }, TEST_TIMEOUT_MS);
});
