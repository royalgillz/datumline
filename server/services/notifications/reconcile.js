// The `notifications.reconcile-work` job body (notifications design,
// Background Jobs; Work Items, closure place 3). A safety net: it closes every
// open `action` and `escalation` item whose work key is no longer open, with
// the same work-key rules as the in-transaction recheck (work.js), and writes
// notifications only. Closures other than `sla_missing_owner` ones are counted
// in health, after the transaction commits.

import { workItemState, closeWorkItem } from './work.js';

const MISSING_OWNER_TYPE = 'sla_missing_owner';

/**
 * Every open work item in `view`, gathered over every recipient that holds a
 * notification: the items of each recipient in stored order, recipients in
 * the order they first appear. One pass over the notifications, the same
 * items and order as openWorkItems per recipient.
 */
function allOpenWorkItems(view) {
  const byRecipient = new Map();
  for (const n of view.list('notifications')) {
    if (!byRecipient.has(n.recipientUserId)) byRecipient.set(n.recipientUserId, []);
    if (n.workClosedAtIso === null && n.priority !== 'info' && n.workKey !== null) byRecipient.get(n.recipientUserId).push(n);
  }
  return [...byRecipient.values()].flat();
}

/**
 * Runs one reconcile pass. No open item means no transaction; a pass that
 * closes nothing commits nothing, so the run's outcome is `ok`.
 * @param {{ now: string, repo: object, transact: Function }} ctx the job runner's ctx
 * @param {{ nctxFor: (tx: object) => object, closureLog: { record: Function } }} deps
 * @spec NOTIF-JOB-002, NOTIF-JOB-003, NOTIF-JOB-004, NOTIF-JOB-007, NOTIF-HEALTH-004
 */
export async function runReconcileWork(ctx, { nctxFor, closureLog }) {
  if (allOpenWorkItems(ctx.repo).length === 0) return;
  let counted = 0;
  await ctx.transact(async (tx) => {
    const nctx = nctxFor(tx);
    counted = 0;
    // Read inside the transaction, so an item closed since the committed read is not closed twice.
    for (const item of allOpenWorkItems(tx)) {
      const state = await workItemState(tx, item, nctx);
      if (state.open) continue;
      await closeWorkItem(tx, item, state.reason, nctx.nowIso);
      if (item.type !== MISSING_OWNER_TYPE) counted += 1;
    }
  });
  closureLog.record(ctx.now, counted);
}
