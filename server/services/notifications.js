// NOTIF's server service (notifications design: Processing contract for one
// notify call; Work Items; Background Jobs; Health Data; Code Modules).
//
// createNotificationService({ iam, sla, mdata }) returns:
//   - notify(tx, requests): provided as `notif.notify`; DATA calls it once per
//     transaction with every queued request, after the producer changes and
//     before envelopes are stamped;
//   - markRead: the `notifications.markRead` record action handler;
//   - markAllRead: the `notifications.markAllRead` collection action handler;
//   - summary: the `notifications.summary` query handler;
//   - linkAvailableFor(notification, actor, view): the derived deep-link flag,
//     also the `notifications` collection's `decorate` (Read API, Deep Links);
//   - reconcileWork(ctx): the `notifications.reconcile-work` job body;
//   - readHealth(): the `notifications` health section;
//   - bind(services): keeps the repository, job runner and clock DATA hands
//     every routes builder at start (the read routes are server/routes/notifications.js).
//
// State per service (one per assembly): the deduplication index, the closure
// log of reconcile closures, and the bound route services. Before `bind` (an
// assembly that never builds the app) `notify` reads the ledger keys through
// its transaction, `readHealth` returns the zero section and no job status is
// known.
// Test data only: no record and no PHI here.

import {
  categoryOf,
  deliveredDeduplicationKey,
  groupKeyFor,
  linkFor,
  suppressedDeduplicationKey,
} from '../../src/domain/notificationRules.js';
import { createClosureLog, readNotificationsHealth } from './notifications/health.js';
import { createDedupIndex, insertLedgerRow, insertNotification } from './notifications/ledger.js';
import { markAllReadHandler, markReadHandler } from './notifications/mark-read.js';
import { createNotificationReads } from './notifications/read.js';
import { resolveRecipients } from './notifications/recipients.js';
import { runReconcileWork } from './notifications/reconcile.js';
import { staleReason } from './notifications/stale.js';
import { validateRequests } from './notifications/validate.js';
import { recheckWork } from './notifications/work.js';

const ZERO_HEALTH = Object.freeze({ noRecipientLast24h: Object.freeze({ count: 0, reasons: Object.freeze([]) }), staleEventsLast24h: 0, workClosedByReconcileLast24h: 0 });

/**
 * Exactly one source: the job's name in a job transaction, the request ID otherwise.
 * @spec NOTIF-MODEL-011, NOTIF-MODEL-031, NOTIF-MODEL-032
 */
function sourceOf(tx) {
  return tx.jobName ? { sourceRequestId: null, sourceJobName: tx.jobName } : { sourceRequestId: tx.requestId ?? null, sourceJobName: null };
}

/** The request reference and origin every ledger row of a request carries (NOTIF-LEDGER-007). */
function ledgerBase(request, source) {
  const { type, entity, programCode, occurrenceRef, actorUserId, causedByUserId, context } = request;
  return {
    type,
    category: categoryOf(type),
    entityType: entity.entityType,
    entityId: entity.entityId,
    programCode,
    occurrenceRef,
    attemptId: context?.attemptId ?? null,
    actorUserId,
    causedByUserId,
    ...source,
  };
}

/**
 * @param {{ iam: object, sla: object, mdata: object }} handles the `platform.use` handles NOTIF reads through
 */
export function createNotificationService({ iam, sla, mdata }) {
  const index = createDedupIndex();
  const closureLog = createClosureLog();
  const reads = createNotificationReads({ canSee: iam.canSee, project: iam.project, scopeFilter: iam.scopeFilter });
  let bound = null;

  function jobStatus(jobName) {
    const runner = bound?.runner;
    if (!runner || (typeof runner.has === 'function' && !runner.has(jobName))) return null;
    return runner.status(jobName) ?? null;
  }

  const nctxFor = (tx) => ({ iam, sla, mdata, nowIso: tx.now, jobStatus });

  /**
   * One notify call: validate, then per notify request the stale guard,
   * recipient resolution, the no-recipient decision, actor exclusion,
   * deduplication and the writes; finally the work recheck.
   * @spec NOTIF-REQ-002, NOTIF-REQ-004, NOTIF-REQ-005, NOTIF-REQ-006, NOTIF-REQ-007, NOTIF-REQ-008, NOTIF-REQ-009, NOTIF-REQ-010, NOTIF-REQ-011
   * @spec NOTIF-MODEL-003, NOTIF-MODEL-007, NOTIF-MODEL-008, NOTIF-MODEL-009, NOTIF-MODEL-010, NOTIF-MODEL-011, NOTIF-MODEL-012, NOTIF-MODEL-013, NOTIF-MODEL-014, NOTIF-MODEL-029, NOTIF-MODEL-030, NOTIF-MODEL-031, NOTIF-MODEL-032, NOTIF-MODEL-027
   * @spec NOTIF-RESOLVE-009, NOTIF-RESOLVE-010, NOTIF-RESOLVE-011, NOTIF-RESOLVE-012, NOTIF-RESOLVE-013, NOTIF-ACTOR-001, NOTIF-ACTOR-002, NOTIF-ACTOR-006, NOTIF-ACTOR-007, NOTIF-OUT-002
   * @spec NOTIF-DEDUP-003, NOTIF-DEDUP-004, NOTIF-DEDUP-005, NOTIF-DEDUP-006, NOTIF-DEDUP-007, NOTIF-LEDGER-003, NOTIF-LEDGER-004, NOTIF-LEDGER-005, NOTIF-LEDGER-006, NOTIF-LEDGER-007
   */
  async function notify(tx, queued) {
    const nctx = nctxFor(tx);
    // An absent `context` carries no key, which is exactly what a type without context keys
    // declares (RECUR's requests omit it); a type that declares keys still fails validation.
    const requests = Array.isArray(queued) ? queued.map((r) => (r?.kind === 'notify' && r.context === undefined ? { ...r, context: {} } : r)) : queued;
    await validateRequests(tx, requests, nctx);

    const produced = new Set();
    let txKeys = null;
    const known = (key) => {
      if (produced.has(key)) return true;
      if (index.bound) return index.has(key);
      txKeys ??= new Set(tx.list('notificationLedger', {}).map((row) => row.deduplicationKey));
      return txKeys.has(key);
    };
    const source = sourceOf(tx);

    async function suppressed(request, outcome, reason) {
      const deduplicationKey = suppressedDeduplicationKey({ type: request.type, entityId: request.entity.entityId, occurrenceRef: request.occurrenceRef, outcome });
      if (known(deduplicationKey)) return;
      produced.add(deduplicationKey);
      await insertLedgerRow(tx, { deduplicationKey, ...ledgerBase(request, source), outcome, recipientUserId: null, notificationId: null, reason });
    }

    for (const request of requests) {
      if (request.kind !== 'notify') continue;
      const stale = await staleReason(tx, request, nctx);
      if (stale) {
        await suppressed(request, 'stale_event', stale);
        continue;
      }
      const result = await resolveRecipients(tx, request, nctx);
      if (result.kind === 'silent') continue;
      if (result.recipients.length === 0) {
        if (result.required && !result.reassignmentSkipOnly) await suppressed(request, 'no_recipient', 'no_eligible_recipient');
        continue;
      }
      const excluded = new Set([request.actorUserId, request.causedByUserId].filter(Boolean));
      for (const recipient of result.recipients) {
        if (excluded.has(recipient.userId)) continue;
        const deduplicationKey = deliveredDeduplicationKey({ type: request.type, entityId: request.entity.entityId, occurrenceRef: request.occurrenceRef, recipientUserId: recipient.userId });
        if (known(deduplicationKey)) continue;
        produced.add(deduplicationKey);
        const notification = await insertNotification(tx, {
          recipientUserId: recipient.userId,
          type: request.type,
          category: categoryOf(request.type),
          priority: recipient.priority,
          params: recipient.params,
          link: linkFor(request.type, request.entity),
          programCode: request.programCode,
          groupKey: groupKeyFor(request.entity),
          actorUserId: request.actorUserId,
          causedByUserId: request.causedByUserId,
          ...source,
          deduplicationKey,
          workKey: recipient.workKey,
          workClosedAtIso: null,
          workClosedReason: null,
          readAtIso: null,
        });
        await insertLedgerRow(tx, {
          deduplicationKey,
          ...ledgerBase(request, source),
          outcome: 'delivered',
          recipientUserId: recipient.userId,
          notificationId: notification.id,
          reason: null,
        });
      }
    }

    const entities = new Map();
    const recipientUserIds = new Set();
    for (const request of requests) {
      if (request.entity) entities.set(groupKeyFor(request.entity), request.entity);
      else recipientUserIds.add(request.recipientUserId);
    }
    await recheckWork(tx, { entities: [...entities.values()], recipientUserIds: [...recipientUserIds] }, nctx);
  }

  return {
    notify,
    markRead: markReadHandler,
    markAllRead: markAllReadHandler,
    summary: reads.summary,
    linkAvailableFor: reads.linkAvailableFor,
    reconcileWork: (ctx) => runReconcileWork(ctx, { nctxFor, closureLog }),
    readHealth: () => (bound ? readNotificationsHealth({ view: bound.repo, nowIso: bound.clock.nowIso(), closureLog }) : ZERO_HEALTH),
    /** Keeps the route services and builds the deduplication index; mounts no route. */
    bind(services) {
      if (bound) return;
      bound = { repo: services.repo, runner: services.runner ?? null, clock: services.clock };
      index.bind(services.repo);
    },
  };
}
