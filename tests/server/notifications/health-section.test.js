// @vitest-environment node
//
// Unit tests for NOTIF's health section read and its in-memory closure log
// (server/services/notifications/health.js), over an in-memory ledger view.
// Expected behavior: docs/intent/notifications/notifications-design.md,
// Health Data Provided to DATA, with specs NOTIF-HEALTH-001 to 004.
//
// Test data only: no record holds PHI.

import { describe, expect, it } from 'vitest';

import { createClosureLog, readNotificationsHealth } from '../../../server/services/notifications/health.js';

const NOW = '2026-10-07T14:00:00.000Z';
const DAY_AGO = '2026-10-06T14:00:00.000Z';
const JUST_OUTSIDE = '2026-10-06T13:59:59.999Z';

function row(id, outcome, createdAtIso, extra = {}) {
  return {
    id,
    outcome,
    createdAtIso,
    reason: outcome === 'delivered' ? null : outcome === 'no_recipient' ? 'no_eligible_recipient' : 'attempt_not_open',
    type: 'evaluation_submitted',
    entityType: 'evaluation',
    entityId: `EV-${id}`,
    programCode: 'OTHER',
    deduplicationKey: `k-${id}`,
    recipientUserId: null,
    ...extra,
  };
}

function viewOf(rows) {
  return { list: (collection) => (collection === 'notificationLedger' ? rows : []) };
}

describe('readNotificationsHealth', () => {
  // @spec NOTIF-HEALTH-002, NOTIF-HEALTH-003
  it('counts rows created at or after now minus 24 hours and orders reasons newest first, then by id descending', () => {
    const rows = [
      row('NLG-01', 'no_recipient', JUST_OUTSIDE),
      row('NLG-02', 'no_recipient', DAY_AGO),
      row('NLG-03', 'no_recipient', '2026-10-07T10:00:00.000Z'),
      row('NLG-05', 'no_recipient', '2026-10-07T12:00:00.000Z'),
      row('NLG-04', 'no_recipient', '2026-10-07T12:00:00.000Z'),
      row('NLG-06', 'no_recipient', '2026-10-07T11:00:00.000Z'),
      row('NLG-07', 'no_recipient', '2026-10-07T09:00:00.000Z'),
      row('NLG-08', 'stale_event', JUST_OUTSIDE),
      row('NLG-09', 'stale_event', '2026-10-07T13:00:00.000Z'),
      row('NLG-10', 'delivered', '2026-10-07T13:00:00.000Z', { recipientUserId: 'USR-1' }),
    ];
    const section = readNotificationsHealth({ view: viewOf(rows), nowIso: NOW, closureLog: createClosureLog() });

    expect(section.noRecipientLast24h.count).toBe(6);
    expect(section.noRecipientLast24h.reasons.map((r) => r.entityId)).toEqual(['EV-NLG-05', 'EV-NLG-04', 'EV-NLG-06', 'EV-NLG-03', 'EV-NLG-07']);
    expect(section.noRecipientLast24h.reasons[0]).toEqual({
      reason: 'no_eligible_recipient',
      type: 'evaluation_submitted',
      entityType: 'evaluation',
      entityId: 'EV-NLG-05',
      programCode: 'OTHER',
      createdAtIso: '2026-10-07T12:00:00.000Z',
    });
    expect(section.staleEventsLast24h).toBe(1);
    expect(section.workClosedByReconcileLast24h).toBe(0);
  });

  // @spec NOTIF-HEALTH-001
  it('reads as the zero section with no bound view and no closure log', () => {
    expect(readNotificationsHealth({ view: null, nowIso: NOW, closureLog: null })).toEqual({
      noRecipientLast24h: { count: 0, reasons: [] },
      staleEventsLast24h: 0,
      workClosedByReconcileLast24h: 0,
    });
  });
});

describe('createClosureLog', () => {
  // @spec NOTIF-HEALTH-004
  it('sums the closures recorded at or after the window start and ignores empty runs', () => {
    const log = createClosureLog();
    log.record(JUST_OUTSIDE, 4);
    log.record(DAY_AGO, 2);
    log.record('2026-10-07T13:45:00.000Z', 0);
    log.record('2026-10-07T13:50:00.000Z', 1);
    expect(log.countSince(DAY_AGO)).toBe(3);
    expect(readNotificationsHealth({ view: viewOf([]), nowIso: NOW, closureLog: log }).workClosedByReconcileLast24h).toBe(3);
  });
});
