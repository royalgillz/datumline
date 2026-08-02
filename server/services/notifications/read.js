// NOTIF's read side (notifications design: Read API, Deep Links, Work Items).
//
// createNotificationReads({ canSee, project, scopeFilter }) returns:
//   - linkAvailableFor(notification, actor, view): the derived flag, IAM
//     `canSee` on the linked record (`system` links answer with the actor's
//     `isAdministrator`); computed per response, never stored;
//   - present(notification, actor, view): the notification as every endpoint
//     returns it, IAM's projection plus `linkAvailable`;
//   - ownNotifications(view, actor): the caller's notifications, newest first;
//   - summary(view, { actor }): the `notifications.summary` query handler.
// The read routes, the summary and the `notifications` collection's
// `decorate` (so `markRead` responses carry the flag) all use this one
// `linkAvailableFor`.
// Test data only: no record and no PHI here.

import { collectionForEntityType } from '../../../src/domain/notificationRules.js';

/** The number of newest notifications the summary carries for the bell. */
export const SUMMARY_LATEST = 8;

/** `(createdAtIso, id)` descending. */
export function newestFirst(a, b) {
  if (a.createdAtIso !== b.createdAtIso) return a.createdAtIso < b.createdAtIso ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * @param {{ canSee: Function, project: Function, scopeFilter: Function }} iam the IAM handles NOTIF reads through
 */
export function createNotificationReads({ canSee, project, scopeFilter }) {
  /**
   * @spec NOTIF-API-020, NOTIF-LINK-013, NOTIF-MODEL-026
   */
  function linkAvailableFor(notification, actor, view) {
    const { entityType, entityId } = notification?.link ?? {};
    const collection = collectionForEntityType(entityType);
    if (collection === null) return false;
    if (collection === 'system') return canSee(actor, 'system', { entityType: 'system', entityId }, view) === true;
    const target = view.get(collection, entityId);
    return Boolean(target) && canSee(actor, collection, target, view) === true;
  }

  function present(notification, actor, view) {
    return { ...project('notifications', notification, actor, {}), linkAvailable: linkAvailableFor(notification, actor, view) };
  }

  /** Visibility first: IAM's scope filter, then canSee (only the recipient). */
  function ownNotifications(view, actor) {
    const scope = scopeFilter(actor, 'notifications') ?? {};
    return [...(view.list('notifications', scope) ?? [])].filter((n) => canSee(actor, 'notifications', n, view) === true).sort(newestFirst);
  }

  /**
   * @spec NOTIF-API-009, NOTIF-API-001, NOTIF-WORK-013, NOTIF-WORK-016
   */
  function summary(view, { actor }) {
    const mine = ownNotifications(view, actor);
    const unread = mine.filter((n) => n.readAtIso === null);
    return {
      recipientUserId: actor.userId,
      unreadCount: unread.length,
      unreadActionCount: unread.filter((n) => n.priority === 'action' && n.workClosedAtIso === null).length,
      latest: mine.slice(0, SUMMARY_LATEST).map((n) => present(n, actor, view)),
    };
  }

  return { linkAvailableFor, present, ownNotifications, summary };
}
