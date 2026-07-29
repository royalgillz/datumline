// Stale guard tests for NOTIF's notify(tx, requests), sub-slice 2g, area A4
// (docs/intent/notifications/notifications-design.md, Processing contract
// step 2, Data Model: Ledger entry; Decisions: "Episode check on
// missing-owner requests").
//
// Each case sends an SLA request that no longer matches the evaluation as it
// stands in `tx`, in the shape SLA emits it (sla-scan-store.js
// thresholdRequest and missingOwnerRequest), from two `sla.scan` job
// transactions (two scan runs). Each case must end with exactly one
// `stale_event` ledger row, keyed `${type}|${entityId}|${occurrenceRef}|#stale_event`,
// and no notification. Scenarios (notif-ledger-server.js):
//   - reviewD: the named `qas_submission` attempt is closed;
//   - deletedE: the evaluation is soft-deleted (its attempt was withdrawn);
//   - replacedF: the named ownership entry was replaced by another owner;
//   - endedG: the episode the occurrenceRef names has `endedAtIso` set.
//
// Each row's `reason` is the key of the first failing stale check, in the
// order evaluation_deleted, attempt_not_open, ownership_entry_not_current,
// episode_ended (notifications design, processing step 2).
//
// Test data only: every account and record is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  EPISODE_SINCE_ISO,
  NOTIF_A4_ACCOUNTS,
  prepareNotifLedgerStore,
  reloadNotifServer,
  startNotifServer,
} from '../../helpers/server/notif-ledger-server.js';
import { currentEntryOf, missingOwnerRequest, SCAN_OPEN_ISO, thresholdRequest } from '../../helpers/server/sla-scan-store.js';

const PREPARE_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 60_000;

const THRESHOLD_TYPES = Object.freeze(['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up']);

let prepared;
let server = null;

beforeAll(async () => {
  prepared = await prepareNotifLedgerStore();
}, PREPARE_TIMEOUT_MS);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

function built() {
  return prepared.built;
}

function openAttempt(evaluation) {
  return evaluation.slaAttempts.find((a) => a.closedAtIso === null);
}

function staleKey(request) {
  return `${request.type}|${request.entity.entityId}|${request.occurrenceRef}|#stale_event`;
}

async function startFull() {
  server = await startNotifServer({ document: prepared.document });
  return server;
}

/**
 * Sends `request` from two scan runs and checks the common stale outcome:
 * the second run commits nothing, the evaluation has exactly one ledger row,
 * a `stale_event` row with the stale key, no recipient, no notification and a
 * `reason` key, and no notification links the evaluation.
 */
async function expectOneStaleRow(s, request, reason) {
  const first = await s.scanTx([request]);
  expect(first.commit).not.toBeNull();
  const second = await s.scanTx([request]);
  expect(second.commit).toBeNull();

  const entityId = request.entity.entityId;
  const rows = s.ledger(entityId);
  expect(rows).toHaveLength(1);
  const [row] = rows;
  expect(row).toMatchObject({
    outcome: 'stale_event',
    type: request.type,
    category: 'sla',
    entityType: 'evaluation',
    entityId,
    programCode: request.programCode,
    occurrenceRef: request.occurrenceRef,
    attemptId: request.context.attemptId,
    recipientUserId: null,
    notificationId: null,
    actorUserId: null,
    causedByUserId: null,
    sourceRequestId: null,
    sourceJobName: 'sla.scan',
    deduplicationKey: staleKey(request),
  });
  expect(row.deduplicationKey.endsWith('|#stale_event')).toBe(true);
  expect(row.reason).toBe(reason);
  expect(s.notifications(entityId)).toEqual([]);
  return row;
}

describe('stale SLA requests', () => {
  // @spec NOTIF-STALE-001, NOTIF-STALE-004, NOTIF-DEDUP-007, NOTIF-DEDUP-004
  it.each(THRESHOLD_TYPES)(
    'writes one stale_event row and no notification for %s naming an attempt that is no longer open',
    async (type) => {
      const s = await startFull();
      const d = built().reviewD;
      const closed = d.slaAttempts[0];
      expect(closed.closedAtIso).not.toBeNull();
      expect(openAttempt(d).id).not.toBe(closed.id);

      await expectOneStaleRow(s, thresholdRequest(type, d, closed), 'attempt_not_open');
    },
    TEST_TIMEOUT_MS,
  );

  // @spec NOTIF-STALE-002, NOTIF-STALE-004, NOTIF-DEDUP-007, NOTIF-DEDUP-004
  it('writes one stale_event row and no notification for a request naming an attempt of a soft-deleted evaluation', async () => {
    const s = await startFull();
    const e = built().deletedE;
    expect(s.repo.get('evaluations', e.id).deleted).toMatchObject({ byUserId: NOTIF_A4_ACCOUNTS.admin.id });

    await expectOneStaleRow(s, thresholdRequest('sla_overdue', e, e.slaAttempts[0]), 'evaluation_deleted');
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-STALE-003, NOTIF-STALE-004, NOTIF-DEDUP-007, NOTIF-DEDUP-004
  it('writes one stale_event row and no notification for a missing-owner request naming a replaced ownership entry', async () => {
    const s = await startFull();
    const { replacedF, replacedEntryF } = built();
    const attempt = openAttempt(replacedF);
    expect(currentEntryOf(attempt).id).not.toBe(replacedEntryF.id);

    const request = missingOwnerRequest(replacedF, attempt, replacedEntryF.id, EPISODE_SINCE_ISO);
    const row = await expectOneStaleRow(s, request, 'ownership_entry_not_current');

    expect(row.deduplicationKey).toBe(`sla_missing_owner|${replacedF.id}|${attempt.id}#${replacedEntryF.id}#${EPISODE_SINCE_ISO}|#stale_event`);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-STALE-001, NOTIF-STALE-004, NOTIF-DEDUP-007
  it('writes one stale_event row (attempt_not_open) for a missing-owner request naming a closed attempt whose episode is stored', async () => {
    const s = await startFull();
    const { reviewD, closedEntryD, episodeD } = built();
    const closed = reviewD.slaAttempts[0];
    expect(closed.closedAtIso).not.toBeNull();
    expect(s.repo.get('slaOwnerEpisodes', episodeD.id)).toMatchObject({ attemptId: closed.id, ownershipEntryId: closedEntryD.id });

    // The episode has also ended, so attempt_not_open must come before episode_ended.
    expect(episodeD.endedAtIso).not.toBeNull();
    await expectOneStaleRow(s, missingOwnerRequest(reviewD, closed, closedEntryD.id, episodeD.missingOwnerSinceIso), 'attempt_not_open');
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-STALE-004, NOTIF-STALE-003
  it('names ownership_entry_not_current, not episode_ended, for a replaced entry whose episode has also ended', async () => {
    const s = await startFull();
    const { replacedI, replacedEntryI, episodeI } = built();
    const attempt = openAttempt(replacedI);
    expect(currentEntryOf(attempt).id).not.toBe(replacedEntryI.id);
    expect(s.repo.get('slaOwnerEpisodes', episodeI.id)).toMatchObject({ ownershipEntryId: replacedEntryI.id, endReason: 'superseded' });

    await expectOneStaleRow(s, missingOwnerRequest(replacedI, attempt, replacedEntryI.id, EPISODE_SINCE_ISO), 'ownership_entry_not_current');
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-STALE-003
  it('still delivers a threshold request on the same open attempt to its current owner', async () => {
    const s = await startFull();
    const { replacedF } = built();
    const attempt = openAttempt(replacedF);

    await s.scanTx([thresholdRequest('sla_due_soon', replacedF, attempt)]);

    expect(s.ledger(replacedF.id).map((r) => [r.outcome, r.recipientUserId])).toEqual([['delivered', NOTIF_A4_ACCOUNTS.qas2.id]]);
    expect(s.notifications(replacedF.id).map((n) => [n.type, n.recipientUserId])).toEqual([['sla_due_soon', NOTIF_A4_ACCOUNTS.qas2.id]]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-STALE-005, NOTIF-STALE-004, NOTIF-DEDUP-007, NOTIF-DEDUP-004
  it('writes one stale_event row and no notification for a missing-owner request whose episode has ended', async () => {
    const s = await startFull();
    const { endedG, episodeG } = built();
    const review = openAttempt(endedG);
    const entry = currentEntryOf(review);
    expect(episodeG).toMatchObject({ ownershipEntryId: entry.id, missingOwnerSinceIso: SCAN_OPEN_ISO, endReason: 'owner_valid' });
    expect(episodeG.endedAtIso).not.toBeNull();

    const request = missingOwnerRequest(endedG, review, entry.id, SCAN_OPEN_ISO);
    const row = await expectOneStaleRow(s, request, 'episode_ended');

    expect(row.deduplicationKey).toBe(`sla_missing_owner|${endedG.id}|${review.id}#${entry.id}#${SCAN_OPEN_ISO}|#stale_event`);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-STALE-005
  it('delivers a missing-owner request whose episode is open on the current entry of the open attempt', async () => {
    const s = await startFull();
    const { poolH } = built();
    const review = openAttempt(poolH);
    const entry = currentEntryOf(review);

    await s.scanTx([missingOwnerRequest(poolH, review, entry.id, SCAN_OPEN_ISO)]);

    expect(s.ledger(poolH.id).map((r) => [r.outcome, r.recipientUserId])).toEqual([['delivered', NOTIF_A4_ACCOUNTS.admin.id]]);
    expect(s.notifications(poolH.id).map((n) => [n.type, n.recipientUserId, n.priority])).toEqual([
      ['sla_missing_owner', NOTIF_A4_ACCOUNTS.admin.id, 'action'],
    ]);
  }, TEST_TIMEOUT_MS);
});

describe('stale rows across calls and restarts', () => {
  // @spec NOTIF-STALE-004, NOTIF-DEDUP-007
  it('records a reason on every stale_event row when several stale requests arrive in one call', async () => {
    const s = await startFull();
    const { reviewD, deletedE, replacedF, replacedEntryF, endedG } = built();
    const reviewG = openAttempt(endedG);
    const requests = [
      thresholdRequest('sla_overdue', reviewD, reviewD.slaAttempts[0]),
      thresholdRequest('sla_overdue', deletedE, deletedE.slaAttempts[0]),
      missingOwnerRequest(replacedF, openAttempt(replacedF), replacedEntryF.id, EPISODE_SINCE_ISO),
      missingOwnerRequest(endedG, reviewG, currentEntryOf(reviewG).id, SCAN_OPEN_ISO),
    ];

    await s.scanTx(requests);
    await s.scanTx(requests);

    const rows = s.ledger().filter((r) => r.outcome === 'stale_event');
    expect(rows.map((r) => r.deduplicationKey).sort()).toEqual(requests.map(staleKey).sort());
    const reasonByKey = Object.fromEntries(rows.map((row) => [row.deduplicationKey, row.reason]));
    expect(requests.map((request) => reasonByKey[staleKey(request)])).toEqual([
      'attempt_not_open',
      'evaluation_deleted',
      'ownership_entry_not_current',
      'episode_ended',
    ]);
    expect(s.notifications()).toEqual([]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-DEDUP-007, NOTIF-DEDUP-008
  it('adds no second stale_event row for the same occurrence after a restart', async () => {
    const first = await startFull();
    const d = built().reviewD;
    const request = thresholdRequest('sla_overdue', d, d.slaAttempts[0]);
    await first.scanTx([request]);
    const rowsBefore = first.ledger(d.id);
    expect(rowsBefore.map((r) => r.deduplicationKey)).toEqual([staleKey(request)]);

    server = await reloadNotifServer(first);
    const s = server;
    const again = await s.scanTx([request]);

    expect(again.commit).toBeNull();
    expect(s.ledger(d.id)).toEqual(rowsBefore);
    expect(s.notifications(d.id)).toEqual([]);
  }, TEST_TIMEOUT_MS);
});
