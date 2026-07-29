// @vitest-environment node
//
// API tests for the `sla_missing_owner` notifications of sub-slice 2g, area
// A6: the real `sla.scan` job finds an open attempt whose owner is no longer
// valid (the owner user deactivated through a store edit, since slice 2 has
// no user-deactivation action), starts a missing-owner episode in SLA's
// `slaOwnerEpisodes` collection and emits `sla_missing_owner`, which the real
// NOTIF pipeline resolves and writes.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md:
//   - SLA timing and overdue escalation, missing-owner row: every stage goes
//     to Program QA Leads and Admins (`action`, work key
//     `attempt:<attemptId>#<ownershipEntryId>`, evaluation link with focus
//     `sla`); `ops_coaching` attempts also to Program Ops Leads (same key),
//     and Ops Leads receive nothing for other stages; required type; null
//     actor, so nobody is excluded;
//   - Type Catalog: `occurrenceRef`
//     `${attemptId}#${ownershipEntryId}#${missingOwnerSinceIso}`, the episode
//     marker of the entry's episode, so a second episode on the same entry
//     alerts again while repeated scans of one episode do not;
//   - Message Content Rules 5 and NOTIF-MODEL-033: no missing-owner reason
//     is stored on the notification, neither as wording nor as SLA's key;
//   - Actor Exclusion: missing-owner detection runs with a null actor;
// and docs/intent/sla/sla-design.md (SLA scan job step 4, Missing-owner
// episodes: `missingOwnerSinceIso` is the scan time at which the scan first
// observed the invalidity; an episode ends with `endReason: owner_valid`
// once the owner is valid again).
//
// Timeline: the stages open at START_ISO (Tuesday 2026-10-06 10:00 in New
// York, 14:00Z); every scan here runs before the stage's Due Soon instant
// (18:30Z), so no threshold notification is involved. Each store edit is a
// reload of the server at a later clock (notif-eval-server.js
// reloadNotifServer, editUser).
//
// Program HAVEN recipients in NOTIF_EVAL_ACCOUNTS: QA Leads qaLead and
// qaLead2, Ops Leads opsLead and multi, Program Director director,
// Administrators admin and admin2 (adminInactive and qaLeadInactive are
// inactive; qaLeadOther and opsLeadOther are in OTHER only).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { prepareNotifEvalStore, startNotifServer } from '../../helpers/server/notif-eval-server.js';
import {
  ACC,
  assignToOps,
  createDraft,
  createSubmitted,
  currentEntry,
  episodesOf,
  items,
  ledgerRow,
  ledgerRows,
  MISSING_OWNER_REASON_KEYS,
  NINE_HOUR,
  NOTIF_ID,
  openAttempt,
  priorities,
  recipientKeys,
  reloadWithUser,
  scanAt,
  slaItems,
} from '../../helpers/server/notif-sla-a6.js';

const AT = Object.freeze({
  deactivate1: '2026-10-06T14:30:00.000Z',
  scan1: '2026-10-06T14:40:00.000Z',
  scan2: '2026-10-06T14:50:00.000Z',
  reactivate: '2026-10-06T15:00:00.000Z',
  scan3: '2026-10-06T15:10:00.000Z',
  deactivate2: '2026-10-06T15:20:00.000Z',
  scan4: '2026-10-06T15:30:00.000Z',
});

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareNotifEvalStore();
}, 180_000);

afterEach(async () => {
  await h?.close();
  h = null;
});

async function start() {
  h = await startNotifServer({ document: prepared.document });
  return h;
}

/**
 * Asserts one sla_missing_owner notification and its delivered ledger row:
 * recipient, action priority, entity link with focus `sla`, null actors, job
 * source, episode-marker occurrence in the deduplication key, the
 * attempt-and-entry work key, and no reason anywhere on the record.
 */
function expectMissingOwnerItem(n, { key, evaluationId, attempt, ownershipEntryId, sinceIso }) {
  const recipientUserId = ACC[key].id;
  const occurrenceRef = `${attempt.id}#${ownershipEntryId}#${sinceIso}`;
  expect(n.id).toMatch(NOTIF_ID);
  expect(n).toMatchObject({
    recipientUserId,
    type: 'sla_missing_owner',
    category: 'sla',
    priority: 'action',
    programCode: 'HAVEN',
    groupKey: `evaluation:${evaluationId}`,
    link: { entityType: 'evaluation', entityId: evaluationId, focus: 'sla' },
    actorUserId: null,
    causedByUserId: null,
    sourceRequestId: null,
    sourceJobName: 'sla.scan',
    deduplicationKey: `sla_missing_owner|${evaluationId}|${occurrenceRef}|${recipientUserId}`,
    workKey: `attempt:${attempt.id}#${ownershipEntryId}`,
    readAtIso: null,
  });
  expect(n.params).not.toHaveProperty('missingOwnerReason');
  const text = JSON.stringify(n);
  for (const reasonKey of MISSING_OWNER_REASON_KEYS) expect(text).not.toContain(reasonKey);

  expect(ledgerRow(h, n.deduplicationKey)).toMatchObject({
    outcome: 'delivered',
    type: 'sla_missing_owner',
    category: 'sla',
    recipientUserId,
    notificationId: n.id,
    entityType: 'evaluation',
    entityId: evaluationId,
    programCode: 'HAVEN',
    occurrenceRef,
    attemptId: attempt.id,
    actorUserId: null,
    causedByUserId: null,
    sourceRequestId: null,
    sourceJobName: 'sla.scan',
  });
}

describe('sla_missing_owner on a QAS stage', () => {
  // @spec NOTIF-SLA-014, NOTIF-SLA-021, NOTIF-DEDUP-015, NOTIF-MODEL-033, NOTIF-ACTOR-008
  it('tells the HAVEN QA Leads and Administrators once per episode (not the Ops Leads), with the episode marker in the key and no reason stored, and alerts again on a second episode', async () => {
    await start();
    const id = (await createDraft(h, prepared.fixture, { authorKey: 'qas2' })).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qas_submission', ...NINE_HOUR });
    const entry = currentEntry(attempt);
    expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });

    // First episode: the owner is deactivated, the next scan observes it.
    h = await reloadWithUser(h, 'qas2', { status: 'inactive' }, AT.deactivate1);
    await scanAt(h, AT.scan1);
    expect(episodesOf(h, id)).toMatchObject([
      { attemptId: attempt.id, ownershipEntryId: entry.id, missingOwnerSinceIso: AT.scan1, endedAtIso: null, reasonAtStart: 'user_inactive' },
    ]);
    const first = items(h, { entityId: id, type: 'sla_missing_owner' });
    expect(priorities(first)).toEqual({ admin: 'action', admin2: 'action', qaLead: 'action', qaLead2: 'action' });
    for (const n of first) {
      const key = recipientKeys([n])[0];
      expectMissingOwnerItem(n, { key, evaluationId: id, attempt, ownershipEntryId: entry.id, sinceIso: AT.scan1 });
    }

    // The same episode on the next scan: nothing new.
    await scanAt(h, AT.scan2);
    expect(items(h, { entityId: id, type: 'sla_missing_owner' })).toHaveLength(4);
    expect(ledgerRows(h, { entityId: id, type: 'sla_missing_owner' })).toHaveLength(4);

    // The owner is valid again: the episode ends and nobody is told anything new.
    h = await reloadWithUser(h, 'qas2', { status: 'active' }, AT.reactivate);
    await scanAt(h, AT.scan3);
    expect(episodesOf(h, id)).toMatchObject([{ missingOwnerSinceIso: AT.scan1, endedAtIso: AT.scan3, endReason: 'owner_valid' }]);
    expect(items(h, { entityId: id, type: 'sla_missing_owner' })).toHaveLength(4);

    // Second episode on the same ownership entry: a new marker, a new item per recipient.
    h = await reloadWithUser(h, 'qas2', { status: 'inactive' }, AT.deactivate2);
    await scanAt(h, AT.scan4);
    const episodes = episodesOf(h, id);
    expect(episodes).toHaveLength(2);
    expect(episodes[1]).toMatchObject({ ownershipEntryId: entry.id, missingOwnerSinceIso: AT.scan4, endedAtIso: null });
    const all = items(h, { entityId: id, type: 'sla_missing_owner' });
    expect(all).toHaveLength(8);
    const second = all.filter((n) => n.deduplicationKey.includes(`#${AT.scan4}|`));
    expect(priorities(second)).toEqual({ admin: 'action', admin2: 'action', qaLead: 'action', qaLead2: 'action' });
    for (const n of second) {
      const key = recipientKeys([n])[0];
      expectMissingOwnerItem(n, { key, evaluationId: id, attempt, ownershipEntryId: entry.id, sinceIso: AT.scan4 });
    }

    // Nobody outside the row: no Ops Lead (not an ops_coaching stage), Program Director, QAS, inactive or other-program user.
    expect(recipientKeys(slaItems(h, id))).toEqual(['admin', 'admin2', 'qaLead', 'qaLead2']);
  }, 240_000);
});

describe('sla_missing_owner on ops_coaching', () => {
  // @spec NOTIF-SLA-014, NOTIF-SLA-021, NOTIF-DEDUP-015, NOTIF-MODEL-033, NOTIF-ACTOR-008
  it('also tells the HAVEN Ops Leads opsLead and multi, with the same attempt-and-entry work key', async () => {
    await start();
    const submitted = await createSubmitted(h, prepared.fixture);
    const id = (await assignToOps(h, submitted.id)).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'ops_coaching', ...NINE_HOUR });
    const entry = currentEntry(attempt);
    expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });

    h = await reloadWithUser(h, 'opsPersonnel', { status: 'inactive' }, AT.deactivate1);
    await scanAt(h, AT.scan1);
    expect(episodesOf(h, id)).toMatchObject([{ attemptId: attempt.id, ownershipEntryId: entry.id, missingOwnerSinceIso: AT.scan1, endedAtIso: null }]);

    const list = items(h, { entityId: id, type: 'sla_missing_owner' });
    expect(priorities(list)).toEqual({
      admin: 'action',
      admin2: 'action',
      multi: 'action',
      opsLead: 'action',
      qaLead: 'action',
      qaLead2: 'action',
    });
    for (const n of list) {
      const key = recipientKeys([n])[0];
      expectMissingOwnerItem(n, { key, evaluationId: id, attempt, ownershipEntryId: entry.id, sinceIso: AT.scan1 });
    }
    expect(recipientKeys(slaItems(h, id))).toEqual(['admin', 'admin2', 'multi', 'opsLead', 'qaLead', 'qaLead2']);
  }, 240_000);
});
