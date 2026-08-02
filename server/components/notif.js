// The `notif` component: NOTIF's part of the assembly, contributed through
// register(platform) like every other component (notifications design: Code
// Modules, Data Model, Read API, Background Jobs, Health Data; data-platform
// design: Component registration, Commit checks).
//
// register(platform):
//   - registers NOTIF's ID prefixes NOTIF, NLG and OBX;
//   - registers `notifications` (versioned for read and work state, guarded
//     by the `notification_immutable` commit check), `notificationLedger`
//     (append-only, natural key `deduplicationKey`) and `outbox` (append-only
//     with its delivery fields mutable), none soft-deletable and none with
//     the platform's standard reads (NOTIF serves its own read routes);
//     `notifications` has a `decorate` that adds the derived `linkAvailable`
//     flag, so `markRead` responses carry it;
//   - registers the `markRead` record action and the `markAllRead` collection
//     action, and declares both to IAM with the capability
//     `notifications.read` and no responsibility predicate;
//   - registers the `summary` query on `notifications` (the bell);
//   - registers the `notifications.reconcile-work` job (every 15 minutes,
//     plus the runner's startup run). No outbox drain is registered: the
//     pilot enables no outbound channel (NOTIFY_CHANNELS empty or unset);
//   - registers the `notifications` health section;
//   - registers the routes builder: binds the route services and mounts the
//     read routes of server/routes/notifications.js;
//   - provides `notif.notify`, which DATA calls once per transaction.
// Test data only: this module holds no record and no PHI.

import { isDeepStrictEqual } from 'node:util';

import {
  markAllReadRequest,
  markReadSchema,
  notificationLedgerRecordSchema,
  notificationRecordSchema,
  notificationSummaryRequest,
  outboxRecordSchema,
} from '../../src/domain/schemas/notification.js';
import { routes as notificationRoutes } from '../routes/notifications.js';
import { createNotificationService } from '../services/notifications.js';

/** The owner name NOTIF registers under. */
export const NOTIF_OWNER = 'NOTIF';

const PREFIXES = Object.freeze([
  ['NOTIF', 'Notification'],
  ['NLG', 'Notification ledger entry'],
  ['OBX', 'Outbox entry'],
]);

/** The notification fields that may change, each once from null to a value (NOTIF-MODEL-015). */
const SET_ONCE_FIELDS = Object.freeze(['readAtIso', 'workClosedAtIso', 'workClosedReason']);
/** Envelope stamps every update changes. */
const STAMPED_FIELDS = Object.freeze(['version', 'updatedAtIso', 'updatedByUserId']);

const OUTBOX_MUTABLE_FIELDS = Object.freeze(['status', 'attempts', 'nextAttemptAtIso', 'lastError', 'skipReason', 'sentAtIso', 'providerMessageId']);

const sameValue = (a, b) => isDeepStrictEqual(a ?? null, b ?? null);

/**
 * The `notification_immutable` commit check: an update may set only the three
 * set-once fields, each from null to a value (NOTIF-MODEL-015, 016).
 * @spec NOTIF-MODEL-015, NOTIF-MODEL-016
 */
export function checkNotificationCommit(before, after) {
  if (!before) return [];
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const field of fields) {
    if (STAMPED_FIELDS.includes(field) || SET_ONCE_FIELDS.includes(field)) continue;
    if (!sameValue(before[field], after[field])) return [{ code: 'notification_immutable', message: `Notification field ${field} cannot change.` }];
  }
  for (const field of SET_ONCE_FIELDS) {
    if (before[field] !== null && before[field] !== undefined && before[field] !== after[field]) {
      return [{ code: 'notification_immutable', message: `Notification field ${field} is set once and cannot change again.` }];
    }
  }
  return [];
}

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 */
// @spec NOTIF-MODEL-023, NOTIF-MODEL-024, NOTIF-MODEL-029, NOTIF-LEDGER-002, NOTIF-DEDUP-003, NOTIF-OUT-001, NOTIF-API-016, NOTIF-API-017, NOTIF-API-021, NOTIF-LIVE-001, NOTIF-LIVE-002, NOTIF-LIVE-003, NOTIF-LEDGER-008
export function register(platform) {
  for (const [prefix, record] of PREFIXES) platform.prefix(prefix, { owner: NOTIF_OWNER, record });

  // Resolved lazily through platform.use, so a handle is called only at run time.
  const service = createNotificationService({
    iam: {
      canSee: platform.use('iam.canSee'),
      project: platform.use('iam.project'),
      scopeFilter: platform.use('iam.scopeFilter'),
      buildActor: platform.use('iam.buildActor'),
      activeUsersWithRole: platform.use('iam.activeUsersWithRole'),
      userById: platform.use('iam.userById'),
      directory: platform.use('iam.directory'),
    },
    sla: { ownerEpisodeFor: platform.use('sla.ownerEpisodeFor'), ownerEpisodeByMarker: platform.use('sla.ownerEpisodeByMarker') },
    mdata: { careNavigatorById: platform.use('mdata.careNavigatorById') },
  });

  const base = { owner: NOTIF_OWNER, softDelete: false, restoreAction: null, reads: false };
  // @spec NOTIF-API-020
  const decorate = (projected, { stored, actor, view }) => ({ ...projected, linkAvailable: service.linkAvailableFor(stored, actor, view) });
  platform.collection('notifications', { ...base, schema: notificationRecordSchema, idKind: 'NOTIF', appendOnly: false, decorate });
  platform.collection('notificationLedger', { ...base, schema: notificationLedgerRecordSchema, idKind: 'NLG', appendOnly: true, naturalKeys: ['deduplicationKey'] });
  platform.collection('outbox', { ...base, schema: outboxRecordSchema, idKind: 'OBX', appendOnly: { mutableFields: [...OUTBOX_MUTABLE_FIELDS] } });
  platform.commitCheck({ code: 'notification_immutable', owner: NOTIF_OWNER, collection: 'notifications', check: checkNotificationCommit });

  // @spec NOTIF-API-001, NOTIF-API-010, NOTIF-API-011, NOTIF-API-021, NOTIF-ERR-001, NOTIF-ERR-002
  platform.action({ collection: 'notifications', name: 'markRead', kind: 'record', schema: markReadSchema, handler: service.markRead });
  // @spec NOTIF-API-012, NOTIF-API-013, NOTIF-API-016, NOTIF-API-017, NOTIF-API-018, NOTIF-API-019, NOTIF-API-021, NOTIF-ERR-006
  platform.action({ collection: 'notifications', name: 'markAllRead', kind: 'collection', schema: markAllReadRequest, handler: service.markAllRead });
  platform.use('iam.declarePermissions')([
    { action: 'notifications.markRead', capability: 'notifications.read', responsibility: null },
    { action: 'notifications.markAllRead', capability: 'notifications.read', responsibility: null },
  ]);
  // @spec NOTIF-API-009, NOTIF-WORK-013, NOTIF-WORK-016
  platform.query({ collection: 'notifications', name: 'summary', schema: notificationSummaryRequest, handler: service.summary });

  // @spec NOTIF-JOB-001, NOTIF-JOB-005, DATA-JOB-022, DATA-JOB-023
  // No outbox drain is registered: NOTIFY_CHANNELS is empty in slice 2.
  platform.job({ name: 'notifications.reconcile-work', owner: NOTIF_OWNER, everyMs: 900_000, triggers: [], run: (ctx) => service.reconcileWork(ctx) });

  platform.healthSection('notifications', () => service.readHealth());

  platform.routes(
    (router, services) => {
      service.bind(services);
      notificationRoutes(router, services);
    },
    { public: false },
  );

  // @spec NOTIF-REQ-011
  platform.provide('notif.notify', service.notify);
}
