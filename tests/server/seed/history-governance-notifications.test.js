// @vitest-environment node
//
// Seed tests for the seeded SLA governance history and notifications
// (sub-slice 2h, area A6). The full seed at the defaults (PRNG seed
// 20261008, anchor 2026-10-08T16:00:00Z) is read as data. Where the master
// data itself writes the same kind of record (the Administrator direct
// calendar and breach category changes of seed step 2.4), the master-only
// seed at the same defaults (`--master-only`, DATA-SEED-006: master data
// and users, no activity) is the baseline, so the difference is what the
// plan added.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Seed generator (the
//     plan's governance and notification bullets) and DATA-SEED-047 to 049;
//   - docs/intent/sla/sla-design.md, SLA Configuration Governance (request
//     fields `subject`, `direct`, `status`, `requestedByUserId`, `decision`,
//     `changedFields[{ field }]` with `holidays` listed whole; statuses
//     `pending_approval`, `activated`, `rejected`; audit codes
//     `sla_configuration_request.approved` and `.rejected`,
//     `program_calendar.revised`) and Breach Category Governance (change set
//     `status: activated`; audit code `breach_category_change_set.activated`);
//   - docs/intent/notifications/notifications-design.md, Notification
//     (`readAtIso` null means unread, set once by the recipient) and Ledger
//     entry (one `delivered` row per notification with the same
//     `deduplicationKey`).
//
// Test data only: the seeded store is synthetic. Vitest project 'server'.

import { beforeAll, describe, expect, it } from 'vitest';

import { ANCHOR_ISO, SEED_HOOK_TIMEOUT_MS, WINDOW_START_ISO, fullSeed, masterSeed } from '../../helpers/server/seed-runner.js';
import { eventsFor, ledgerByKey, userByEmail } from '../../helpers/server/seed-history-queries.js';
import { PROGRAM_CODE } from '../../helpers/server/seed-a6-history.js';

let doc;
let master;

beforeAll(async () => {
  const [full, masterOnly] = await Promise.all([fullSeed(), masterSeed()]);
  doc = full.document;
  master = masterOnly.document;
}, SEED_HOOK_TIMEOUT_MS);

function requests(store) {
  return (store.slaConfigurationRequests ?? []).filter((request) => request.programCode === PROGRAM_CODE);
}

function holidayEdits(store) {
  return requests(store).filter((request) => request.subject === 'calendar'
    && request.status === 'activated'
    && (request.changedFields ?? []).some((change) => change.field === 'holidays'));
}

function appliedChangeSets(store) {
  return (store.breachCategoryChangeSets ?? []).filter((set) => set.programCode === PROGRAM_CODE && set.status === 'activated');
}

describe('seeded SLA configuration requests', () => {
  // @spec DATA-SEED-047
  it('holds a Program Director request approved by an Administrator and activated', () => {
    const director = userByEmail(doc, 'director@test.local');
    const approved = requests(doc).filter((request) => request.direct === false
      && request.status === 'activated'
      && request.decision !== null
      && request.requestedByUserId === director.id
      && eventsFor(doc, 'sla_configuration_request', request.id).some((event) => event.action === 'sla_configuration_request.approved'));
    expect(approved.length).toBeGreaterThanOrEqual(1);
  });

  // @spec DATA-SEED-047
  it('holds exactly one request pending approval, submitted by director@test.local', () => {
    const director = userByEmail(doc, 'director@test.local');
    expect(director).not.toBeNull();
    const pending = requests(doc).filter((request) => request.status === 'pending_approval');
    expect(pending).toHaveLength(1);
    expect(pending[0].requestedByUserId).toBe(director.id);
    expect(pending[0].direct).toBe(false);
    expect(pending[0].decision).toBeNull();
  });

  // @spec DATA-SEED-047
  it('holds a rejected request with its decision reason', () => {
    const rejected = requests(doc).filter((request) => request.status === 'rejected');
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    for (const request of rejected) {
      expect(typeof request.decision?.reason).toBe('string');
      expect(request.decision.reason.trim().length).toBeGreaterThanOrEqual(10);
      expect(eventsFor(doc, 'sla_configuration_request', request.id).map((event) => event.action)).toContain('sla_configuration_request.rejected');
    }
  });
});

describe('seeded breach category and calendar changes', () => {
  // @spec DATA-SEED-048
  it('applies one breach category change set beyond the master data', () => {
    const planApplied = appliedChangeSets(doc).length - appliedChangeSets(master).length;
    expect(planApplied).toBeGreaterThanOrEqual(1);
    const planSets = appliedChangeSets(doc).filter((set) => !appliedChangeSets(master).some((m) => m.id === set.id));
    expect(planSets.length).toBeGreaterThanOrEqual(1);
    for (const set of planSets) {
      expect(set.operations.length).toBeGreaterThan(0);
      expect(typeof set.activatedAtIso).toBe('string');
    }
  });

  // @spec DATA-SEED-048
  it('activates one calendar holiday edit beyond the master data, with its program_calendar.revised event', () => {
    const planEdits = holidayEdits(doc).length - holidayEdits(master).length;
    expect(planEdits).toBeGreaterThanOrEqual(1);
    const revisedWithHolidays = doc.auditEvents.filter((event) => event.action === 'program_calendar.revised'
      && (event.changes ?? []).some((change) => change.field === 'holidays'));
    expect(revisedWithHolidays.length).toBeGreaterThan(master.auditEvents.filter((event) => event.action === 'program_calendar.revised'
      && (event.changes ?? []).some((change) => change.field === 'holidays')).length);
  });
});

describe('seeded notifications', () => {
  // @spec DATA-SEED-049
  it('produces notifications only through the NOTIF rules: each has one delivered ledger row with its deduplication key', () => {
    const notifications = doc.notifications ?? [];
    expect(notifications.length).toBeGreaterThan(0);
    const ledger = ledgerByKey(doc);
    const unledgered = notifications.filter((n) => {
      const rows = ledger.get(n.deduplicationKey) ?? [];
      return rows.length !== 1 || rows[0].outcome !== 'delivered' || rows[0].notificationId !== n.id || rows[0].recipientUserId !== n.recipientUserId;
    }).map((n) => n.id);
    expect(unledgered).toEqual([]);
  });

  // @spec DATA-SEED-049
  it('marks a subset read inside the seeded window and leaves the rest unread', () => {
    const notifications = doc.notifications ?? [];
    const read = notifications.filter((n) => n.readAtIso !== null);
    const unread = notifications.filter((n) => n.readAtIso === null);
    expect(read.length).toBeGreaterThan(0);
    expect(unread.length).toBeGreaterThan(0);
    const start = Date.parse(WINDOW_START_ISO);
    const end = Date.parse(ANCHOR_ISO);
    const outOfWindow = read.filter((n) => {
      const at = Date.parse(n.readAtIso);
      return !(at >= start && at <= end && at >= Date.parse(n.createdAtIso));
    }).map((n) => ({ id: n.id, readAtIso: n.readAtIso, createdAtIso: n.createdAtIso }));
    expect(outOfWindow).toEqual([]);
  });
});

// Walkthrough S26: 250, 168 and about 115 unread notices put "9+" on every demo window, so no badge moved.
describe('seeded notification history read by its recipients', () => {
  // The anchor is Thursday Oct 8, 2026, 12:00 PM New York; one business day earlier is Wednesday Oct 7 at the same
  // time (no HAVEN holiday falls on Oct 7).
  const CUTOFF_ISO = '2026-10-07T16:00:00.000Z';

  // @spec NOTIF-SEED-004
  it('ends the plan with markAllRead per recipient, so only notifications of the last business day stay unread', () => {
    // The six sign-in accounts read their bells; a deactivated account signs in to no bell and is left as it is.
    const accounts = new Set(['admin@test.local', 'qas@test.local', 'qalead@test.local', 'operations@test.local', 'opslead@test.local', 'director@test.local'].map((email) => userByEmail(doc, email).id));
    const notifications = (doc.notifications ?? []).filter((n) => accounts.has(n.recipientUserId));
    const older = notifications.filter((n) => n.createdAtIso <= CUTOFF_ISO);
    const newer = notifications.filter((n) => n.createdAtIso > CUTOFF_ISO);
    expect(older.length).toBeGreaterThan(0);
    expect(newer.length).toBeGreaterThan(0);
    expect(older.filter((n) => n.readAtIso === null).map((n) => n.id), 'every older notification is read').toEqual([]);
    expect(newer.filter((n) => n.readAtIso !== null).map((n) => n.id), 'every later notification is unread').toEqual([]);

    const unreadOf = (email) => newer.filter((n) => n.recipientUserId === userByEmail(doc, email).id).length;
    for (const email of ['qalead@test.local', 'qas@test.local']) {
      expect(unreadOf(email), email).toBeGreaterThan(0);
      expect(unreadOf(email), `${email} opens under the bell's "9+"`).toBeLessThanOrEqual(9);
    }
  });
});
