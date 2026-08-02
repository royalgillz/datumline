// @vitest-environment node
//
// Server tests that close the NOTIF work-item carry-overs of sub-slice 2g
// (docs/research/slice2/2g-coherence.md, carry-over table) in sub-slice 3a,
// area A6:
//   - NOTIF-REQ-012, SLA producer: when `sla.scan` ends a missing-owner
//     episode with `owner_valid`, its recheck closes the open
//     `sla_missing_owner` items in the same job transaction;
//   - NOTIF-REQ-012, RECUR producer: a reconciliation event that moves the
//     case status without a `notify` type queues a `recheck` naming the case;
//   - NOTIF-WORK-006: a `recurrence_case:<caseId>:<episode>` item closes once
//     the case is in another episode, even while the case still needs the
//     recipient role's action.
//
// Staged under tests/_pending/server/notifications/; the 3a pre-flight moves
// it unchanged to tests/server/notifications/, so the imports and the
// vi.mock path below are relative to that final place.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Work Items: the work key table, "Open while the case is still in that
// episode and still needs action from the recipient's role"; closure place 1,
// "Every producer whose transition ends or moves work without notifying anyone
// sends a `recheck` request in the same transaction"; missing-owner items
// close once `missingOwnerReason` is no longer set) with specs NOTIF-REQ-012
// and NOTIF-WORK-006; from docs/intent/sla/sla-design.md (SLA scan step 4:
// "When it is clear and the current entry has an open episode, end the
// episode (`endReason: owner_valid`) and send NOTIF a recheck request for the
// evaluation"); and from docs/intent/recurrence/recurrence-design.md
// (Recheck requests: "any other status change that requests no
// notification").
//
// Fixtures:
//   - SLA: notif-eval-server.js with notif-sla-a6.js, as in
//     tests/api/notifications/sla-missing-owner.test.js. A store edit through
//     a reload deactivates and later reactivates the draft owner; neither
//     reload sends a recheck, and scheduling is off, so only the scan the test
//     runs can close the items.
//   - RECUR: no real reconciliation moves a case status without a notify type
//     today (every status-moving event type notifies), so `reconcileKey`
//     (server/services/recurrence/reconcile.js) runs on a fake transaction with
//     `reconcileCase` replaced for that one test (vi.mock passes the real
//     function through everywhere else in this file).
//   - Episode move: real actions open a case (notif-work-items.js
//     openRecurrenceCase); a store edit through a reload of notif-test-server.js
//     moves the case to the next episode without any recheck, because real
//     flows close the items (resolve, adjusted_below_threshold) before a new
//     episode starts. The case stays `open`, so the QA Leads still have case
//     actions and only the episode differs.
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { reconcileKey } from '../../../server/services/recurrence/reconcile.js';

import { recheckByEntity } from '../../helpers/server/notif-fixtures.js';
import { prepareNotifEvalStore, startNotifServer as startEvalNotifServer } from '../../helpers/server/notif-eval-server.js';
import { createDraft, currentEntry, episodesOf, items, openAttempt, reloadWithUser, scanAt } from '../../helpers/server/notif-sla-a6.js';
import { prepareNotifStore, reloadNotifServer, startNotifServer } from '../../helpers/server/notif-test-server.js';
import { caseOf, closedAs, emitOk, itemsOn, MINUTE_MS, OPEN, openRecurrenceCase, workState } from '../../helpers/server/notif-work-items.js';
import { policyRecord, recurrenceCaseRecord } from '../../helpers/server/recur-domain-fixtures.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const recurrenceOverride = vi.hoisted(() => ({ reconcileCase: null }));

vi.mock('../../../src/domain/recurrence.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    reconcileCase: (...args) => (recurrenceOverride.reconcileCase ?? actual.reconcileCase)(...args),
  };
});

const SETUP_MS = 180_000;
const TEST_MS = 240_000;

let h = null;

afterEach(async () => {
  recurrenceOverride.reconcileCase = null;
  if (h) await h.close();
  h = null;
  await closeAllTestServers();
}, TEST_MS);

describe('sla.scan ends a missing-owner episode (SLA recheck)', () => {
  const AT = Object.freeze({
    deactivate: '2026-10-06T14:30:00.000Z',
    scan1: '2026-10-06T14:40:00.000Z',
    reactivate: '2026-10-06T15:00:00.000Z',
    scan2: '2026-10-06T15:10:00.000Z',
  });

  let prepared;

  beforeAll(async () => {
    prepared = await prepareNotifEvalStore();
  }, SETUP_MS);

  // @spec NOTIF-REQ-012
  it(
    'closes every open sla_missing_owner item as completed in the scan that ends the episode with owner_valid',
    async () => {
      h = await startEvalNotifServer({ document: prepared.document });
      const id = (await createDraft(h, prepared.fixture, { authorKey: 'qas2' })).id;
      const entry = currentEntry(openAttempt(h, id));

      h = await reloadWithUser(h, 'qas2', { status: 'inactive' }, AT.deactivate);
      await scanAt(h, AT.scan1);
      const alerts = items(h, { entityId: id, type: 'sla_missing_owner' });
      expect(alerts.length).toBeGreaterThan(0);
      for (const n of alerts) expect(n).toMatchObject({ priority: 'action', readAtIso: null, ...OPEN });

      // The owner is valid again through a store edit: no recheck yet, the items stay open.
      h = await reloadWithUser(h, 'qas2', { status: 'active' }, AT.reactivate);
      for (const n of items(h, { entityId: id, type: 'sla_missing_owner' })) expect(workState(n)).toEqual(OPEN);

      await scanAt(h, AT.scan2);

      expect(episodesOf(h, id)).toMatchObject([{ ownershipEntryId: entry.id, endedAtIso: AT.scan2, endReason: 'owner_valid' }]);
      const after = items(h, { entityId: id, type: 'sla_missing_owner' });
      expect(after.map((n) => n.id).sort()).toEqual(alerts.map((n) => n.id).sort());
      for (const n of after) {
        expect(workState(n)).toEqual(closedAs('completed', AT.scan2));
        expect(n).toMatchObject({ readAtIso: null, version: 2 });
      }
    },
    TEST_MS,
  );
});

describe('a recurrence reconciliation that moves the status without notifying (RECUR recheck)', () => {
  const NOW_ISO = '2026-10-06T14:00:00.000Z';

  /** A transaction double holding one case and the default policy; records what reconcileKey writes and queues. */
  function fakeTx(existing) {
    const policy = policyRecord();
    const tx = {
      now: NOW_ISO,
      requests: [],
      updates: [],
      audits: [],
      list(collection) {
        if (collection === 'evaluations') return [];
        if (collection === 'recurrenceCases') return [existing];
        if (collection === 'recurrencePolicies') return [policy];
        throw new Error(`Unexpected list of ${collection}.`);
      },
      get() {
        return null;
      },
      async allocateId(prefix) {
        return `${prefix}-TEST`;
      },
      async update(collection, id, record, opts) {
        tx.updates.push({ collection, id, record, opts });
        return record;
      },
      async insert() {
        throw new Error('No insert expected: the case exists.');
      },
      async appendAudit(event) {
        tx.audits.push(event);
      },
      requestNotifications(requests) {
        tx.requests.push(...requests);
      },
    };
    return tx;
  }

  function summaryOf(record) {
    return { count: record.count, computedActionKey: record.computedActionKey, requiredActionKey: record.requiredActionKey, status: record.status };
  }

  /** Replaces reconcileCase with one returning an `occurrences_changed` event that moves the case to `status`. */
  function eventMovingTo(status) {
    recurrenceOverride.reconcileCase = (existing) => {
      const next = { ...structuredClone(existing), status };
      return { next, events: [{ type: 'occurrences_changed', before: summaryOf(existing), after: summaryOf(next) }] };
    };
  }

  // @spec NOTIF-REQ-012
  it('queues exactly one recheck naming the case, and no notify request, when the status moved', async () => {
    const existing = recurrenceCaseRecord({ status: 'open' });
    eventMovingTo('action_logged');
    const tx = fakeTx(existing);

    const result = await reconcileKey(tx, existing.identityKey, { kind: 'reconcile_job', jobRunId: 'JOB-RUN-2' });

    expect(result).toMatchObject({ written: true, caseId: existing.id });
    expect(tx.updates.map((u) => u.record.status)).toEqual(['action_logged']);
    expect(tx.requests).toEqual([{ kind: 'recheck', entity: { entityType: 'recurrence_case', entityId: existing.id } }]);
  });

  // @spec NOTIF-REQ-012
  it('queues no request when the same event leaves the status unchanged', async () => {
    const existing = recurrenceCaseRecord({ status: 'open' });
    eventMovingTo('open');
    const tx = fakeTx(existing);

    await reconcileKey(tx, existing.identityKey, { kind: 'reconcile_job', jobRunId: 'JOB-RUN-3' });

    expect(tx.updates).toHaveLength(1);
    expect(tx.requests).toEqual([]);
  });
});

describe('recurrence case items across episodes', () => {
  let prepared;

  beforeAll(async () => {
    prepared = await prepareNotifStore();
  }, SETUP_MS);

  // @spec NOTIF-WORK-006
  it(
    "closes the QA Leads' case items as completed once the case is in a new episode, though it still needs QA Lead action",
    async () => {
      h = await startNotifServer({ document: prepared.document, fixture: prepared.fixture });
      const opened = await openRecurrenceCase(h);
      const workKey = `recurrence_case:${opened.id}:${opened.episode}`;
      const caseItems = itemsOn(h, { entityId: opened.id, type: 'recurrence_case_opened' });
      expect(caseItems.length).toBeGreaterThan(0);
      for (const n of caseItems) expect(n).toMatchObject({ priority: 'action', workKey, ...OPEN });

      // Control: a recheck while the case is in the same episode keeps them open.
      h.advance(MINUTE_MS);
      await emitOk(h, [recheckByEntity('recurrence_case', opened.id)]);
      for (const n of caseItems) expect(workState(h.notificationById(n.id))).toEqual(OPEN);

      // Store edit: the case moves to the next episode, still open (no recheck is sent).
      h = await reloadNotifServer(h, {
        edit: (document) => {
          const record = document.recurrenceCases.find((c) => c.id === opened.id);
          record.episode += 1;
        },
      });
      expect(caseOf(h, opened.id)).toMatchObject({ status: 'open', episode: opened.episode + 1 });
      for (const n of caseItems) expect(workState(h.notificationById(n.id))).toEqual(OPEN);

      h.advance(MINUTE_MS);
      const atIso = h.clock.nowIso();
      await emitOk(h, [recheckByEntity('recurrence_case', opened.id)]);

      for (const n of caseItems) {
        const closed = h.notificationById(n.id);
        expect(workState(closed)).toEqual(closedAs('completed', atIso));
        expect(closed.readAtIso).toBeNull();
      }
    },
    TEST_MS,
  );
});
