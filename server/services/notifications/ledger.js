// NOTIF's ledger and notification writes (notifications design: Data Model,
// Notification and Ledger entry; Processing contract steps 7 and 8).
//
// - createDedupIndex(): the in-memory set of committed `deduplicationKey`
//   values. `bind(repo)` loads it from the committed ledger and extends it
//   after every durable commit that created ledger rows, so a key computed in
//   a transaction that then fails to commit never enters the set.
// - insertNotification / insertLedgerRow: one record each, as a system effect,
//   with an ID from the registered NOTIF and NLG prefixes. Envelope fields are
//   stamped by DATA at commit.
// Test data only: no record and no PHI here.

const LEDGER = 'notificationLedger';

/**
 * The deduplication set (NOTIF-DEDUP-008). Before `bind`, `bound` is false and
 * the caller falls back to reading the ledger through its transaction.
 * @spec NOTIF-DEDUP-008
 */
export function createDedupIndex() {
  const keys = new Set();
  let bound = false;
  const index = {
    get bound() {
      return bound;
    },
    load(rows) {
      for (const row of rows ?? []) if (typeof row?.deduplicationKey === 'string') keys.add(row.deduplicationKey);
    },
    has: (key) => keys.has(key),
    add: (key) => {
      keys.add(key);
    },
    bind(repo) {
      if (bound) return;
      bound = true;
      index.load(repo.list(LEDGER, {}));
      repo.onDurableCommit((commit) => {
        for (const change of commit?.changes ?? []) {
          if (change.collection === LEDGER && change.op === 'created') index.add(change.after?.deduplicationKey);
        }
      });
    },
  };
  return index;
}

/** Inserts one notification (NOTIF-MODEL-001, 002, 003); `fields` holds every NOTIF-MODEL-003 field. */
// @spec NOTIF-MODEL-001, NOTIF-MODEL-002
export function insertNotification(tx, fields) {
  return tx.insert('notifications', { id: tx.allocateId('NOTIF'), ...fields }, { systemEffect: true });
}

/** Inserts one ledger row, never changed afterwards (NOTIF-LEDGER-001, 002). */
// @spec NOTIF-LEDGER-001, NOTIF-LEDGER-002
export function insertLedgerRow(tx, fields) {
  return tx.insert(LEDGER, { id: tx.allocateId('NLG'), ...fields }, { systemEffect: true });
}
