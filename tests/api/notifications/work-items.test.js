// API tests for NOTIF's work items: when an `action` or `escalation`
// notification stops counting as pending, and with which reason (sub-slice
// 2g, area A8).
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Work Items: the work key table, the closure reasons and closure place 1,
// "inside notify"; Processing contract step 9; Governance and Recurrence
// matrices) and its specs NOTIF-WORK-001 to 012, 014, 015, 017 and
// NOTIF-REQ-012, plus docs/intent/recurrence/recurrence-design.md (Recheck
// requests: `logAction` from `open` to `action_logged` sends a `recheck`
// naming the case).
//
// Every scenario runs on a fresh server with the production assembly and the
// `notifprobe` component (notif-test-server.js) and is driven by real
// producers: EVAL's actions, SLA's reassignment, `sla.scan` and governance
// actions, RECUR's case actions. A "probe recheck" is a `recheck` request
// handed to NOTIF by the probe's `emit` action. A "store edit" changes a user
// record without any recheck (notif-test-server updateUser).
//
// Accounts (NOTIF_ACCOUNTS): qas and qas2 (HAVEN QAS), qaLead and qaLead2
// (the only active HAVEN QA Leads), director (HAVEN Program Director),
// admin and admin2 (the only active Administrators).
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { recheckByEntity, recheckByRecipient } from '../../helpers/server/notif-fixtures.js';
import { NOTIF_ACCOUNTS as ACC, prepareNotifStore, spyOnNotify, startNotifServer } from '../../helpers/server/notif-test-server.js';
import {
  activationFailedRequest,
  actOk,
  approveScheduled,
  attemptsOf,
  CASE_NOTES,
  caseActionOk,
  caseOf,
  closedAs,
  deactivateByStoreEdit,
  emitOk,
  expectStatus,
  itemOf,
  itemsOn,
  markReadAs,
  MINUTE_MS,
  moveOutOfHavenByStoreEdit,
  OPEN,
  openRecurrenceCase,
  pendingCalendarRequest,
  reactivateByStoreEdit,
  reassignToUser,
  recipientKeys,
  returnForRework,
  scanAt,
  submitHigh,
  TEXTS,
  workState,
} from '../../helpers/server/notif-work-items.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareNotifStore();
}, SETUP_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
  await closeAllTestServers();
});

async function start(opts = {}) {
  h = await startNotifServer({ document: prepared.document, fixture: prepared.fixture, ...opts });
  return h;
}

function nowIso() {
  return h.clock.nowIso();
}

/** The current ownership entry of an attempt (releasedAtIso null). */
function currentEntryOf(attempt) {
  return attempt.ownershipHistory.find((e) => e.releasedAtIso === null);
}

describe('closure inside the producer transaction', () => {
  // @spec NOTIF-WORK-001, NOTIF-WORK-002, NOTIF-WORK-003, NOTIF-WORK-010, NOTIF-WORK-014
  it(
    'closes another QA Lead\'s evaluation_submitted item as completed when one QA Lead closes the evaluation, keeping its read state and bumping its version once',
    async () => {
      await start();
      const record = await submitHigh(h, 1);
      const review = h.openAttempt(record.id);
      expect(review.stageType).toBe('qa_lead_review');
      const workKey = `attempt:${review.id}`;
      expect(recipientKeys(itemsOn(h, { entityId: record.id, type: 'evaluation_submitted' }))).toEqual(['qaLead', 'qaLead2']);

      // qaLead2 reads the item first; its work stays open.
      h.advance(MINUTE_MS);
      const unread = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });
      expect(unread).toMatchObject({ priority: 'action', workKey, readAtIso: null, ...OPEN });
      const readAt = nowIso();
      expectStatus(await markReadAs(h, 'qaLead2', unread), 200, 'markRead');
      const read = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });
      expect(read).toMatchObject({ readAtIso: readAt, ...OPEN });

      h.advance(MINUTE_MS);
      const closedAt = nowIso();
      await actOk(h, 'qaLead', record.id, 'closeNotEscalated', { comment: TEXTS.closeComment });
      expect(h.evaluation(record.id)).toMatchObject({ status: 'closed', updatedAtIso: closedAt });

      const closedForB = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });
      expect(closedForB).toMatchObject({
        id: read.id,
        workKey,
        readAtIso: readAt,
        version: read.version + 1,
        updatedAtIso: closedAt,
        ...closedAs('completed', closedAt),
      });
      // The acting QA Lead's own item closes in the same commit, still unread.
      const closedForA = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead' });
      expect(closedForA).toMatchObject({ readAtIso: null, version: 2, ...closedAs('completed', closedAt) });
      // Both stay in the store (and so in each recipient's list).
      expect(itemsOn(h, { entityId: record.id, type: 'evaluation_submitted' })).toHaveLength(2);
    },
    TEST_MS,
  );

  // @spec NOTIF-WORK-001, NOTIF-WORK-014
  it(
    'sets the closure once: a later recheck of the evaluation changes neither the closure nor the version',
    async () => {
      await start();
      const record = await submitHigh(h, 2);
      h.advance(MINUTE_MS);
      const closedAt = nowIso();
      await actOk(h, 'qaLead', record.id, 'closeNotEscalated', { comment: TEXTS.closeComment });
      const before = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });
      expect(workState(before)).toEqual(closedAs('completed', closedAt));

      h.advance(MINUTE_MS);
      await emitOk(h, [recheckByEntity('evaluation', record.id)]);

      const after = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });
      expect(after).toEqual(before);
    },
    TEST_MS,
  );

  // @spec NOTIF-WORK-015, NOTIF-WORK-010, NOTIF-REQ-012
  it(
    'closes the QAS\'s open SLA item on qas_submission as withdrawn when the QAS deletes their own draft, in the deletion commit',
    async () => {
      const spy = spyOnNotify();
      await start({ notif: spy.component });
      const draft = await h.createDraftEvaluation('qas', 3);
      const [submission] = attemptsOf(draft, 'qas_submission');
      expect(submission.closedAtIso).toBeNull();

      await scanAt(h, new Date(Date.parse(submission.dueSoonAtIso) + MINUTE_MS).toISOString());
      const dueSoon = itemOf(h, { entityId: draft.id, type: 'sla_due_soon', recipientKey: 'qas' });
      expect(dueSoon).toMatchObject({ priority: 'action', workKey: `attempt:${submission.chainRootAttemptId}`, ...OPEN });

      h.advance(MINUTE_MS);
      await h.as('qas');
      spy.reset();
      const deletedAt = nowIso();
      await actOk(h, 'qas', draft.id, 'deleteDraft', {});

      const deleted = h.evaluation(draft.id);
      expect(deleted.deleted).toMatchObject({ atIso: deletedAt, byUserId: ACC.qas.id });
      expect(attemptsOf(deleted, 'qas_submission')[0].closedAtIso).toBe(deletedAt);
      expect(itemOf(h, { entityId: draft.id, type: 'sla_due_soon', recipientKey: 'qas' })).toMatchObject({
        readAtIso: null,
        version: dueSoon.version + 1,
        ...closedAs('withdrawn', deletedAt),
      });
      // EVAL's deletion transaction sent a recheck naming the evaluation, and no notify request for it.
      const requests = spy.calls.flatMap((c) => c.requests);
      expect(requests).toContainEqual({ kind: 'recheck', entity: { entityType: 'evaluation', entityId: draft.id } });
      expect(requests.filter((r) => r.kind === 'notify' && r.entity?.entityId === draft.id)).toEqual([]);
    },
    TEST_MS,
  );
});

describe('work that moves to someone else', () => {
  // @spec NOTIF-WORK-011, NOTIF-WORK-009, NOTIF-WORK-003
  it(
    'closes the previous owner\'s rework item as no_longer_assigned when the qas_rework attempt is reassigned, and opens the new owner\'s item',
    async () => {
      await start();
      const record = await submitHigh(h, 4);
      h.advance(MINUTE_MS);
      await returnForRework(h, record.id);
      const rework = h.openAttempt(record.id);
      expect(rework.stageType).toBe('qas_rework');
      const reworkItem = itemOf(h, { entityId: record.id, type: 'evaluation_returned_for_rework', recipientKey: 'qas' });
      expect(reworkItem).toMatchObject({ priority: 'action', workKey: `attempt:${rework.id}`, ...OPEN });

      h.advance(MINUTE_MS);
      const movedAt = nowIso();
      await reassignToUser(h, 'qaLead', record.id, rework.id, 'qas2');
      expect(currentEntryOf(h.openAttempt(record.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });

      expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_returned_for_rework', recipientKey: 'qas' }))).toEqual(
        closedAs('no_longer_assigned', movedAt),
      );
      expect(itemOf(h, { entityId: record.id, type: 'sla_owner_reassigned', recipientKey: 'qas2', priority: 'action' })).toMatchObject({
        workKey: `attempt:${rework.chainRootAttemptId}`,
        ...OPEN,
      });
    },
    TEST_MS,
  );

  // @spec NOTIF-WORK-009, NOTIF-WORK-003
  it(
    'closes the other QA Leads\' evaluation_submitted items as no_longer_assigned when the review pool is narrowed to one named QA Lead',
    async () => {
      await start();
      const record = await submitHigh(h, 5);
      const review = h.openAttempt(record.id);
      expect(currentEntryOf(review)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

      h.advance(MINUTE_MS);
      const movedAt = nowIso();
      await reassignToUser(h, 'admin', record.id, review.id, 'qaLead2');

      expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead' }))).toEqual(
        closedAs('no_longer_assigned', movedAt),
      );
      expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' }))).toEqual(OPEN);
    },
    TEST_MS,
  );

  // @spec NOTIF-WORK-004, NOTIF-WORK-009, NOTIF-WORK-014
  it(
    'keeps an overdue escalation open only while the lead holds the escalation role in the program: a QA Lead moved out of HAVEN loses it on the next recheck',
    async () => {
      await start();
      const draft = await h.createDraftEvaluation('qas', 6);
      const [submission] = attemptsOf(draft, 'qas_submission');
      const workKey = `attempt:${submission.chainRootAttemptId}`;

      await scanAt(h, new Date(Date.parse(submission.deadlineIso) + MINUTE_MS).toISOString());
      const overdue = itemsOn(h, { entityId: draft.id, type: 'sla_overdue' });
      expect(overdue.map((n) => [n.recipientUserId, n.priority, n.workKey]).sort()).toEqual(
        [
          [ACC.qas.id, 'action', workKey],
          [ACC.qaLead.id, 'escalation', workKey],
          [ACC.qaLead2.id, 'escalation', workKey],
        ].sort(),
      );

      // A store edit sends no recheck: the escalation stays open until something names the work.
      await moveOutOfHavenByStoreEdit(h, 'qaLead2');
      expect(workState(itemOf(h, { entityId: draft.id, type: 'sla_overdue', recipientKey: 'qaLead2' }))).toEqual(OPEN);

      h.advance(MINUTE_MS);
      const recheckedAt = nowIso();
      await emitOk(h, [recheckByEntity('evaluation', draft.id)]);

      expect(workState(itemOf(h, { entityId: draft.id, type: 'sla_overdue', recipientKey: 'qaLead2' }))).toEqual(
        closedAs('no_longer_assigned', recheckedAt),
      );
      expect(workState(itemOf(h, { entityId: draft.id, type: 'sla_overdue', recipientKey: 'qaLead' }))).toEqual(OPEN);
      expect(workState(itemOf(h, { entityId: draft.id, type: 'sla_overdue', recipientKey: 'qas' }))).toEqual(OPEN);
    },
    TEST_MS,
  );
});

describe('recurrence case items', () => {
  // @spec NOTIF-WORK-006, NOTIF-REQ-012, NOTIF-WORK-014, NOTIF-WORK-010
  it(
    'keeps the QA Leads\' case items open through logAction (open to action_logged, a recheck only) and closes them as completed when the case is resolved',
    async () => {
      const spy = spyOnNotify();
      await start({ notif: spy.component });
      const opened = await openRecurrenceCase(h);
      const workKey = `recurrence_case:${opened.id}:${opened.episode}`;
      const items = itemsOn(h, { entityId: opened.id, type: 'recurrence_case_opened' });
      expect(recipientKeys(items)).toEqual(['qaLead', 'qaLead2']);
      for (const n of items) expect(n).toMatchObject({ priority: 'action', workKey, ...OPEN });

      h.advance(MINUTE_MS);
      await h.as('qaLead');
      spy.reset();
      await caseActionOk(h, 'qaLead', opened.id, 'logAction', { note: CASE_NOTES.action });
      expect(caseOf(h, opened.id)).toMatchObject({ status: 'action_logged', episode: opened.episode });

      const requests = spy.calls.flatMap((c) => c.requests);
      expect(requests).toContainEqual({ kind: 'recheck', entity: { entityType: 'recurrence_case', entityId: opened.id } });
      expect(requests.filter((r) => r.kind === 'notify')).toEqual([]);
      for (const key of ['qaLead', 'qaLead2']) {
        expect(workState(itemOf(h, { entityId: opened.id, type: 'recurrence_case_opened', recipientKey: key }))).toEqual(OPEN);
      }

      h.advance(MINUTE_MS);
      const resolvedAt = nowIso();
      await caseActionOk(h, 'qaLead', opened.id, 'resolve', { note: CASE_NOTES.resolve });
      expect(caseOf(h, opened.id).status).toBe('resolved');
      for (const key of ['qaLead', 'qaLead2']) {
        expect(workState(itemOf(h, { entityId: opened.id, type: 'recurrence_case_opened', recipientKey: key }))).toEqual(
          closedAs('completed', resolvedAt),
        );
      }
    },
    TEST_MS,
  );
});

describe('governance items', () => {
  // @spec NOTIF-WORK-007, NOTIF-WORK-010
  it(
    'closes every Administrator\'s pending_approval item as completed when one Administrator approves the request',
    async () => {
      await start();
      h.advance(MINUTE_MS);
      const pending = await pendingCalendarRequest(h);
      const workKey = `sla_configuration_request:${pending.id}:pending_approval`;
      const items = itemsOn(h, { entityId: pending.id, type: 'sla_configuration_request_pending_approval' });
      expect(recipientKeys(items)).toEqual(['admin', 'admin2']);
      for (const n of items) expect(n).toMatchObject({ priority: 'action', workKey, ...OPEN });

      h.advance(MINUTE_MS);
      const approvedAt = nowIso();
      await approveScheduled(h, pending);

      for (const key of ['admin', 'admin2']) {
        expect(workState(itemOf(h, { entityId: pending.id, type: 'sla_configuration_request_pending_approval', recipientKey: key }))).toEqual(
          closedAs('completed', approvedAt),
        );
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-WORK-012
  it(
    'keeps the Administrators\' activation_failed action item (no work key) open through rechecks until it is read',
    async () => {
      await start();
      h.advance(MINUTE_MS);
      const pending = await pendingCalendarRequest(h);
      h.advance(MINUTE_MS);
      const scheduled = await approveScheduled(h, pending);

      h.advance(MINUTE_MS);
      await emitOk(h, [activationFailedRequest(scheduled)]);
      const failed = itemsOn(h, { entityId: scheduled.id, type: 'sla_configuration_request_activation_failed', priority: 'action' });
      expect(recipientKeys(failed)).toEqual(['admin', 'admin2']);
      for (const n of failed) expect(n).toMatchObject({ workKey: null, readAtIso: null, ...OPEN });
      expect(itemOf(h, { entityId: scheduled.id, type: 'sla_configuration_request_activation_failed', recipientKey: 'director' })).toMatchObject({
        priority: 'info',
        workKey: null,
      });

      h.advance(MINUTE_MS);
      await emitOk(h, [recheckByEntity('sla_configuration_request', scheduled.id), recheckByRecipient(ACC.admin.id)]);
      for (const key of ['admin', 'admin2']) {
        expect(workState(itemOf(h, { entityId: scheduled.id, type: 'sla_configuration_request_activation_failed', recipientKey: key }))).toEqual(OPEN);
      }

      h.advance(MINUTE_MS);
      const readAt = nowIso();
      const item = itemOf(h, { entityId: scheduled.id, type: 'sla_configuration_request_activation_failed', recipientKey: 'admin' });
      expectStatus(await markReadAs(h, 'admin', item), 200, 'markRead');
      expect(itemOf(h, { entityId: scheduled.id, type: 'sla_configuration_request_activation_failed', recipientKey: 'admin' })).toMatchObject({
        readAtIso: readAt,
        ...OPEN,
      });
    },
    TEST_MS,
  );
});

describe('missing-owner items', () => {
  // @spec NOTIF-WORK-005, NOTIF-WORK-014
  it(
    'keeps sla_missing_owner items open while the owner is invalid and closes them as completed on the first recheck after the owner is valid again',
    async () => {
      await start();
      const draft = await h.createDraftEvaluation('qas', 7);
      const [submission] = attemptsOf(draft, 'qas_submission');
      const entry = currentEntryOf(submission);
      expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas.id });

      h.advance(MINUTE_MS);
      await deactivateByStoreEdit(h, 'qas');
      await scanAt(h, new Date(h.clock.nowMs() + MINUTE_MS).toISOString());
      const workKey = `attempt:${submission.id}#${entry.id}`;
      const items = itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' });
      expect(recipientKeys(items)).toEqual(['admin', 'admin2', 'qaLead', 'qaLead2']);
      for (const n of items) expect(n).toMatchObject({ priority: 'action', workKey, ...OPEN });

      // Still invalid: a recheck keeps them open.
      h.advance(MINUTE_MS);
      await emitOk(h, [recheckByEntity('evaluation', draft.id)]);
      for (const n of itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' })) expect(workState(n)).toEqual(OPEN);

      // Valid again through a store edit (no recheck), then a probe recheck.
      await reactivateByStoreEdit(h, 'qas');
      for (const n of itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' })) expect(workState(n)).toEqual(OPEN);
      h.advance(MINUTE_MS);
      const recheckedAt = nowIso();
      await emitOk(h, [recheckByEntity('evaluation', draft.id)]);
      for (const n of itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' })) {
        expect(workState(n)).toEqual(closedAs('completed', recheckedAt));
      }
    },
    TEST_MS,
  );
});

describe('missing-owner items whose entry or attempt ends', () => {
  /** A draft whose QAS is made inactive, scanned so sla_missing_owner items are open; resolves to the parts. */
  async function missingOwnerDraft(n) {
    const draft = await h.createDraftEvaluation('qas', n);
    const [submission] = attemptsOf(draft, 'qas_submission');
    const entry = currentEntryOf(submission);
    h.advance(MINUTE_MS);
    await deactivateByStoreEdit(h, 'qas');
    await scanAt(h, new Date(h.clock.nowMs() + MINUTE_MS).toISOString());
    const items = itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' });
    expect(recipientKeys(items)).toEqual(['admin', 'admin2', 'qaLead', 'qaLead2']);
    for (const n of items) expect(n).toMatchObject({ workKey: `attempt:${submission.id}#${entry.id}`, ...OPEN });
    return { draft, submission };
  }

  // @spec NOTIF-WORK-005, NOTIF-WORK-014
  it(
    'closes the sla_missing_owner items as completed in the reassignment commit, once their ownership entry is no longer current',
    async () => {
      await start();
      const { draft, submission } = await missingOwnerDraft(5);

      h.advance(MINUTE_MS);
      const reassignedAt = nowIso();
      await reassignToUser(h, 'qaLead', draft.id, submission.id, 'qas2');

      expect(currentEntryOf(attemptsOf(h.evaluation(draft.id), 'qas_submission')[0])).toMatchObject({ ownerUserId: ACC.qas2.id });
      for (const n of itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' })) {
        expect(workState(n)).toEqual(closedAs('completed', reassignedAt));
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-WORK-005, NOTIF-WORK-010, NOTIF-WORK-014
  it(
    'closes the sla_missing_owner items as withdrawn in the deletion commit when an Administrator deletes the draft',
    async () => {
      await start();
      const { draft } = await missingOwnerDraft(6);

      h.advance(MINUTE_MS);
      const deletedAt = nowIso();
      await actOk(h, 'admin', draft.id, 'deleteDraft', { reason: TEXTS.deleteReason });

      const deleted = h.evaluation(draft.id);
      expect(deleted.deleted).toMatchObject({ atIso: deletedAt, byUserId: ACC.admin.id });
      expect(attemptsOf(deleted, 'qas_submission')[0]).toMatchObject({ closedAtIso: deletedAt, closureKind: 'withdrawn' });
      for (const n of itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' })) {
        expect(workState(n)).toEqual(closedAs('withdrawn', deletedAt));
      }
    },
    TEST_MS,
  );
});

describe('recheck by recipient', () => {
  // @spec NOTIF-WORK-017, NOTIF-WORK-009
  it(
    'closes the open items of a QA Lead removed from HAVEN as no_longer_assigned on a recheck naming that user, leaving other recipients\' items open',
    async () => {
      await start();
      const first = await submitHigh(h, 8);
      const second = await submitHigh(h, 0);
      for (const record of [first, second]) {
        expect(recipientKeys(itemsOn(h, { entityId: record.id, type: 'evaluation_submitted' }))).toEqual(['qaLead', 'qaLead2']);
      }

      await moveOutOfHavenByStoreEdit(h, 'qaLead2');
      // A recheck naming another user leaves qaLead2's items alone.
      h.advance(MINUTE_MS);
      await emitOk(h, [recheckByRecipient(ACC.qaLead.id)]);
      for (const record of [first, second]) {
        expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' }))).toEqual(OPEN);
      }

      h.advance(MINUTE_MS);
      const recheckedAt = nowIso();
      await emitOk(h, [recheckByRecipient(ACC.qaLead2.id)]);
      for (const record of [first, second]) {
        expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' }))).toEqual(
          closedAs('no_longer_assigned', recheckedAt),
        );
        expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead' }))).toEqual(OPEN);
      }
    },
    TEST_MS,
  );
});
