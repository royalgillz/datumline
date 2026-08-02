// NOTIF's `notifications` section of GET /api/admin/health (notifications
// design, Health Data Provided to DATA). The ledger counters come from the
// committed snapshot; reconcile closures are not recorded on the closed
// notification, so the closure log keeps their times in memory for this
// server run only and restarts from zero after a restart.
// Test data only: the section carries IDs, keys and times, never PHI.

const DAY_MS = 24 * 60 * 60 * 1000;
const REASONS_SHOWN = 5;

/**
 * The in-memory log of `notifications.reconcile-work` closures.
 * @spec NOTIF-HEALTH-004
 */
export function createClosureLog() {
  // shortcut: entries are never pruned; at most one per reconcile run (96 a day), prune if runs get far more frequent.
  const entries = [];
  return {
    record(atIso, count) {
      if (count > 0) entries.push({ atMs: Date.parse(atIso), count });
    },
    countSince(sinceIso) {
      const sinceMs = Date.parse(sinceIso);
      return entries.reduce((sum, entry) => (entry.atMs >= sinceMs ? sum + entry.count : sum), 0);
    },
  };
}

/** Newest first by `createdAtIso`, then `id`. */
function newestFirst(a, b) {
  if (a.createdAtIso !== b.createdAtIso) return Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso);
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The health section over the last 24 hours back from `nowIso`. A null view
 * (an assembly that never bound the repository) reads as an empty ledger.
 * @param {{ view: { list: Function } | null, nowIso: string, closureLog: { countSince: Function } | null }} options
 * @spec NOTIF-HEALTH-001, NOTIF-HEALTH-002, NOTIF-HEALTH-003, NOTIF-HEALTH-004
 */
export function readNotificationsHealth({ view, nowIso, closureLog }) {
  const sinceMs = Date.parse(nowIso) - DAY_MS;
  const recent = (view ? view.list('notificationLedger') : []).filter((row) => Date.parse(row.createdAtIso) >= sinceMs);
  const noRecipient = recent.filter((row) => row.outcome === 'no_recipient').sort(newestFirst);
  return {
    noRecipientLast24h: {
      count: noRecipient.length,
      reasons: noRecipient
        .slice(0, REASONS_SHOWN)
        .map(({ reason, type, entityType, entityId, programCode, createdAtIso }) => ({ reason, type, entityType, entityId, programCode, createdAtIso })),
    },
    staleEventsLast24h: recent.filter((row) => row.outcome === 'stale_event').length,
    workClosedByReconcileLast24h: closureLog ? closureLog.countSince(new Date(sinceMs).toISOString()) : 0,
  };
}
