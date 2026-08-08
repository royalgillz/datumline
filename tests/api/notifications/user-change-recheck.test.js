// @vitest-environment node
// NOTIF's recheck by recipient from IAM's user commits (sub-slice 10b, area
// B5; notifications design: Requests and producers, Work Items;
// identity-access design: Access changes, How changes reach other
// components).
//
// Expected behavior: when an Administrator's user commit (edit,
// deactivation, reactivation) changes a user's role, programCodes or status,
// IAM includes `{ kind: 'recheck', recipientUserId }` naming that user in the
// same transaction, so NOTIF re-evaluates every open action and escalation
// item addressed to the user against the new access in that commit:
//   - a QA Lead removed from the evaluation's program has their
//     evaluation_submitted action item closed as no_longer_assigned, at the
//     commit's instant, in the user commit itself (one storeRev step), while
//     the other QA Lead's item stays open;
//   - a deactivated QA Lead's item closes the same way;
//   - NOTIF reads the user record as the transaction holds it (the new
//     access), not the committed one;
//   - an edit that changes none of the three fields sends no recheck naming
//     the user.
//
// The server is startNotifServer (tests/helpers/server/notif-test-server.js:
// the real IAM, MDATA, SLA, EVAL, RECUR and NOTIF components, a manual
// clock, NOTIF_ACCOUNTS with two HAVEN QA Leads) with NOTIF wrapped by
// spyOnNotify. Steps go through the real routes: EVAL's create with submit
// (submitHigh), IAM's accessChangePreview, update, deactivate and
// reactivate. Final location: tests/api/notifications/user-change-recheck.test.js
// (Vitest project "api").
// Test data only: every name, email and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { recheckByRecipient } from '../../helpers/server/notif-fixtures.js';
import { NOTIF_ACCOUNTS as ACC, prepareNotifStore, spyOnNotify, startNotifServer } from '../../helpers/server/notif-test-server.js';
import { closedAs, itemOf, MINUTE_MS, OPEN, submitHigh, workState } from '../../helpers/server/notif-work-items.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;
const DEACTIVATION_REASON = 'Left the pilot team at the end of the quarter.';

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

async function start(spy) {
  h = await startNotifServer({ document: prepared.document, fixture: prepared.fixture, notif: spy.component });
  return h;
}

/** The open-work IDs accessChangePreview returns for a proposal (data is exactly `{ userId, openWork }`). */
async function confirmedIds(userId, proposal) {
  const user = h.records('users').find((u) => u.id === userId);
  const body = { userId, role: user.role, programCodes: [...user.programCodes], status: user.status, ...proposal };
  const res = await (await h.as('admin')).query('users', 'accessChangePreview', body);
  expect(res.status, res.text).toBe(200);
  expect(Object.keys(res.body.data).sort()).toEqual(['openWork', 'userId']);
  expect(res.body.data.userId).toBe(userId);
  expect(Array.isArray(res.body.data.openWork)).toBe(true);
  return res.body.data.openWork.map((item) => item.id);
}

/** A user action as the Administrator with the committed baseVersion. */
async function userAction(userId, name, inputs) {
  const user = h.records('users').find((u) => u.id === userId);
  return (await h.as('admin')).action('users', userId, name, { baseVersion: user.version, ...inputs });
}

/** The requests NOTIF received in the transaction of one response. */
function requestsOf(spy, res) {
  const requestId = res.headers['x-request-id'];
  expect(requestId).toBeTruthy();
  return spy.calls.filter((call) => call.requestId === requestId).flatMap((call) => call.requests);
}

/** Moves the clock a minute on and signs the Administrator in again, so the next commit has a fresh instant. */
async function nextMinute() {
  h.advance(MINUTE_MS);
  await h.as('admin');
  return h.clock.nowIso();
}

describe('recheck by recipient from IAM user commits', () => {
  // @spec NOTIF-REQ-013, IAM-ACCESS-013
  it(
    'closes a QA Lead\'s evaluation_submitted item as no_longer_assigned in the commit that removes the program, keeping the other lead\'s open',
    async () => {
      const spy = spyOnNotify();
      await start(spy);
      const record = await submitHigh(h, 1);
      const filter = (key) => ({ entityId: record.id, type: 'evaluation_submitted', recipientKey: key });
      const before = itemOf(h, filter('qaLead'));
      expect(before).toMatchObject({ priority: 'action', ...OPEN });
      expect(workState(itemOf(h, filter('qaLead2')))).toEqual(OPEN);

      const proposal = { programCodes: ['OTHER'] };
      const confirmedOpenWorkIds = await confirmedIds(ACC.qaLead.id, proposal);
      const commitAt = await nextMinute();
      spy.setInspect((tx) => ({
        txProgramCodes: tx.get('users', ACC.qaLead.id)?.programCodes ?? null,
        committedProgramCodes: h.repo.get('users', ACC.qaLead.id)?.programCodes ?? null,
      }));
      spy.reset();
      const revBefore = h.storeRev();

      const res = await userAction(ACC.qaLead.id, 'update', { ...proposal, confirmedOpenWorkIds });
      expect(res.status, res.text).toBe(200);

      // One commit: the user change and the item closure together.
      expect(h.storeRev()).toBe(revBefore + 1);
      const calls = spy.calls.filter((call) => call.requestId === res.headers['x-request-id']);
      const recheckCall = calls.find((call) => call.requests.some((r) => r.kind === 'recheck' && r.recipientUserId === ACC.qaLead.id));
      expect(recheckCall).toBeDefined();
      expect(recheckCall.requests).toContainEqual(recheckByRecipient(ACC.qaLead.id));
      // NOTIF saw the access the transaction holds, not the committed one.
      expect(recheckCall.observed).toEqual({ txProgramCodes: ['OTHER'], committedProgramCodes: ['HAVEN'] });

      const after = itemOf(h, filter('qaLead'));
      expect(after).toMatchObject({ id: before.id, version: before.version + 1, readAtIso: before.readAtIso, ...closedAs('no_longer_assigned', commitAt) });
      expect(h.records('users').find((u) => u.id === ACC.qaLead.id)).toMatchObject({ programCodes: ['OTHER'], updatedAtIso: commitAt });
      expect(workState(itemOf(h, filter('qaLead2')))).toEqual(OPEN);
    },
    TEST_MS,
  );

  // @spec NOTIF-REQ-013, IAM-ACCESS-013
  it(
    'closes a deactivated QA Lead\'s item in the deactivation commit and sends a recheck naming a reactivated user',
    async () => {
      const spy = spyOnNotify();
      await start(spy);
      const record = await submitHigh(h, 2);
      const filter = (key) => ({ entityId: record.id, type: 'evaluation_submitted', recipientKey: key });

      const confirmedOpenWorkIds = await confirmedIds(ACC.qaLead2.id, { status: 'inactive' });
      const deactivatedAt = await nextMinute();
      spy.reset();
      const deactivated = await userAction(ACC.qaLead2.id, 'deactivate', { reason: DEACTIVATION_REASON, confirmedOpenWorkIds });
      expect(deactivated.status, deactivated.text).toBe(200);
      expect(requestsOf(spy, deactivated)).toContainEqual(recheckByRecipient(ACC.qaLead2.id));
      expect(workState(itemOf(h, filter('qaLead2')))).toEqual(closedAs('no_longer_assigned', deactivatedAt));
      expect(workState(itemOf(h, filter('qaLead')))).toEqual(OPEN);

      await nextMinute();
      spy.reset();
      const reactivated = await userAction(ACC.qaLead2.id, 'reactivate', {});
      expect(reactivated.status, reactivated.text).toBe(200);
      expect(requestsOf(spy, reactivated)).toContainEqual(recheckByRecipient(ACC.qaLead2.id));
      // A closure is set once: reactivation does not reopen the item.
      expect(workState(itemOf(h, filter('qaLead2')))).toEqual(closedAs('no_longer_assigned', deactivatedAt));
    },
    TEST_MS,
  );

  // @spec NOTIF-REQ-013
  it(
    'sends no recheck naming a user whose edit leaves role, programs and status unchanged, and leaves their items open',
    async () => {
      const spy = spyOnNotify();
      await start(spy);
      const record = await submitHigh(h, 3);
      await nextMinute();
      spy.reset();
      const res = await userAction(ACC.qaLead.id, 'update', { name: 'Test QA Lead Renamed' });
      expect(res.status, res.text).toBe(200);
      expect(requestsOf(spy, res)).not.toContainEqual(recheckByRecipient(ACC.qaLead.id));
      expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead' }))).toEqual(OPEN);
    },
    TEST_MS,
  );
});
