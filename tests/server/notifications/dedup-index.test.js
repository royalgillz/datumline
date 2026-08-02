// @vitest-environment node
//
// NOTIF's deduplication set (sub-slice 2g, area A4): the in-memory set of
// ledger `deduplicationKey` values, built at startup from the committed
// ledger, extended on each durable commit that creates ledger rows, and used
// for the deduplication lookup instead of reading the ledger through the
// transaction (docs/intent/notifications/notifications-design.md, Processing
// contract step 7 and Decisions "Deduplication authority"; NOTIF-DEDUP-008).
//
// The unit tests drive `createDedupIndex` (server/services/notifications/ledger.js)
// with a fake repository `{ list, onDurableCommit }`. The server test counts
// reads of `notificationLedger` through the transaction while a bound NOTIF
// deduplicates a repeated request.
//
// Test data only: every key and ID below is synthetic.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createDedupIndex } from '../../../server/services/notifications/ledger.js';
import { NOTIF_A4_ACCOUNTS, prepareNotifLedgerStore, SCAN_ACTOR, startNotifServer } from '../../helpers/server/notif-ledger-server.js';
import { thresholdRequest } from '../../helpers/server/sla-scan-store.js';

const KEY_A = 'sla_due_soon|EV-1|ATT-1|USR-1';
const KEY_B = 'sla_overdue|EV-1|ATT-1|#no_recipient';
const KEY_C = 'sla_overdue|EV-2|ATT-2|USR-2';

/** A fake repository: a stored ledger and the durable-commit listeners. */
function fakeRepo(rows) {
  const listeners = [];
  const lists = [];
  return {
    lists,
    listeners,
    list(collection, filter) {
      lists.push(collection);
      return collection === 'notificationLedger' ? rows : [];
    },
    onDurableCommit(listener) {
      listeners.push(listener);
      return () => {};
    },
    commit(changes) {
      for (const listener of listeners) listener({ changes });
    },
  };
}

describe('createDedupIndex', () => {
  // @spec NOTIF-DEDUP-008
  it('is unbound and empty until bind, then holds every stored ledger key', () => {
    const index = createDedupIndex();
    expect(index.bound).toBe(false);
    expect(index.has(KEY_A)).toBe(false);

    const repo = fakeRepo([{ deduplicationKey: KEY_A }, { deduplicationKey: KEY_B }]);
    index.bind(repo);

    expect(index.bound).toBe(true);
    expect(index.has(KEY_A)).toBe(true);
    expect(index.has(KEY_B)).toBe(true);
    expect(index.has(KEY_C)).toBe(false);
    expect(repo.lists).toEqual(['notificationLedger']);
  });

  // @spec NOTIF-DEDUP-008
  it('adds the key of each ledger row a durable commit created, and nothing for other collections or updates', () => {
    const index = createDedupIndex();
    const repo = fakeRepo([]);
    index.bind(repo);

    repo.commit([
      { collection: 'notifications', op: 'created', after: { deduplicationKey: 'notifications-key' } },
      { collection: 'notificationLedger', op: 'updated', after: { deduplicationKey: 'updated-key' } },
      { collection: 'notificationLedger', op: 'created', after: { deduplicationKey: KEY_C } },
    ]);

    expect(index.has(KEY_C)).toBe(true);
    expect(index.has('notifications-key')).toBe(false);
    expect(index.has('updated-key')).toBe(false);
  });

  // @spec NOTIF-DEDUP-008
  it('binds once: a second bind neither reloads the ledger nor subscribes again', () => {
    const index = createDedupIndex();
    const repo = fakeRepo([{ deduplicationKey: KEY_A }]);
    index.bind(repo);
    index.bind(repo);

    expect(repo.lists).toEqual(['notificationLedger']);
    expect(repo.listeners).toHaveLength(1);
  });
});

describe('the deduplication lookup of a started server', () => {
  let prepared;
  let server = null;

  beforeAll(async () => {
    prepared = await prepareNotifLedgerStore();
  }, 180_000);

  afterEach(async () => {
    if (server) await server.close();
    server = null;
  });

  // @spec NOTIF-DEDUP-008
  it('deduplicates against the in-memory set, never reading notificationLedger through the transaction', async () => {
    server = await startNotifServer({ document: prepared.document });
    const a = prepared.built.draftA;
    const attempt = a.slaAttempts.find((x) => x.closedAtIso === null);
    const request = () => thresholdRequest('sla_due_soon', a, attempt);

    /** One scan transaction that counts its notificationLedger reads. */
    async function countedScanTx() {
      let ledgerReads = 0;
      const result = await server.repo.transact(
        async (tx) => {
          const list = tx.list.bind(tx);
          tx.list = (collection, filter) => {
            if (collection === 'notificationLedger') ledgerReads += 1;
            return list(collection, filter);
          };
          await tx.requestNotifications([request()]);
        },
        { actor: SCAN_ACTOR, source: 'job' },
      );
      return { ...result, ledgerReads };
    }

    const first = await countedScanTx();
    expect(first.commit).not.toBeNull();
    expect(first.ledgerReads).toBe(0);
    expect(server.ledger(a.id).map((r) => r.recipientUserId)).toEqual([NOTIF_A4_ACCOUNTS.qas.id]);

    const second = await countedScanTx();
    expect(second.commit).toBeNull();
    expect(second.ledgerReads).toBe(0);
    expect(server.ledger(a.id)).toHaveLength(1);
  }, 60_000);
});
