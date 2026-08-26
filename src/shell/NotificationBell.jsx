// The top bar's notification bell and its popover (shell-and-navigation
// design, Notification Bell and Center), and the notification row, opening
// and mark-read behaviour the notification center shares. Data comes only
// from the boot: the summary store (`boot.notifications`), the intents
// (`boot.intents`) and the snapshot's liveStatus; titles come only from the
// shared renderNotification.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bell, ClipboardList, Clock, Repeat, Scale, Server, TriangleAlert } from 'lucide-react';
import { useSession } from '../app/session.jsx';
import { serverNowMs } from '../data/status.js';
import { renderNotification } from '../domain/notificationText.js';
import { Button, IconButton } from '../ui/Button.jsx';
import { cn } from '../ui/cn.js';
import { DateTime } from '../ui/DateTime.jsx';
import { displayTimeZone, formatDateTime } from '../ui/format.js';
import * as labels from '../ui/labels.js';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { useToast } from '../ui/Toast.jsx';
import { Link, useRouter } from './router.jsx';
import { useUnsavedChangesGuard } from './unsavedChanges.jsx';
import { resolveEntityHref } from './routes.js';

const POPOVER_LIMIT = 8;
const NOTIFICATIONS_ROUTE = '#/notifications';
const UNAVAILABLE_NOTE = 'No longer available to you';
const CATEGORY_ICONS = Object.freeze({ workflow: ClipboardList, sla: Clock, recurrence: Repeat, governance: Scale, system: Server });

const noSubscribe = () => () => {};
const noSnapshot = () => null;

// The states in which App keeps (DETACHED_STATES) or shows (REAUTH_STATES) the same user's shell while
// DATA's snapshot carries no bootstrap; App's other shown states, ready and refreshing, carry one.
const KEPT_STATES = new Set(['store_unavailable', 'booting', 'load_failed', 'session_expired', 'revalidating']);
// Per boot: the last bootstrap read and the user it was read for; per snapshot: its kept copy.
const heldBootstraps = new WeakMap();
const keptSnapshots = new WeakMap();
// Boots whose sign-out drops the hold; the shell is gone then, so the boot itself is watched.
const watchedBoots = new WeakSet();

/**
 * The snapshot the shell reads: as given, except that while the same user's
 * shell is kept in StoreUnavailable, Booting or LoadFailed, or shown in
 * SessionExpired or Revalidating, with no bootstrap (DATA carries one only in
 * Ready and Refreshing), it carries the last bootstrap read from this boot
 * for that user.
 * @spec UI-NAV-BOOT-047
 */
export function keptShellSnapshot(boot, snapshot) {
  if (!boot || !snapshot) return snapshot;
  const userId = snapshot.user?.id ?? null;
  if (snapshot.bootstrap) {
    if (!watchedBoots.has(boot) && boot.subscribe) {
      watchedBoots.add(boot);
      boot.subscribe(() => {
        if (!boot.getSnapshot()?.user) heldBootstraps.delete(boot);
      });
    }
    heldBootstraps.set(boot, { userId, bootstrap: snapshot.bootstrap });
    return snapshot;
  }
  const held = heldBootstraps.get(boot);
  if (!held || held.userId !== userId || !userId || snapshot.userSwitched || !KEPT_STATES.has(snapshot.state)) return snapshot;
  let kept = keptSnapshots.get(snapshot);
  if (!kept) {
    kept = { ...snapshot, bootstrap: held.bootstrap };
    keptSnapshots.set(snapshot, kept);
  }
  return kept;
}

/**
 * The page's boot as the shell reads it: `{ boot, snapshot }` from the
 * session (`useSession().boot`), both null outside the booted app (the shell
 * preview, component tests), where the bell, palette search and pages that
 * need the server render without data. The snapshot is keptShellSnapshot's.
 * @spec UI-NAV-BOOT-047
 */
export function useShellBoot() {
  const boot = useSession().boot ?? null;
  const snapshot = useSyncExternalStore(boot?.subscribe ?? noSubscribe, boot?.getSnapshot ?? noSnapshot);
  return { boot, snapshot: keptShellSnapshot(boot, snapshot) };
}

/** A store with getSnapshot and subscribe (the notification summary store), or null. */
function useStore(store) {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? noSnapshot);
}

/** The toast function, or null where no ToastProvider is mounted. */
export function useOptionalToast() {
  try {
    return useToast().toast;
  } catch {
    return null;
  }
}

/**
 * The title of a notification, only through the shared renderer with the
 * UI-DS label module and formatter.
 * @spec NOTIF-TEXT-002
 */
export function notificationTitle(notification) {
  return renderNotification(notification, { labels, formatDateTime }).title;
}

/**
 * Mark one notification read through the intents. A 409 STALE_VERSION is
 * settled silently (NOTIF): done when the latest copy is read, otherwise sent
 * once more with the latest version under a new key. Every other failure
 * leaves the item unread; nothing is shown.
 * @spec UI-NAV-OPEN-006, UI-NAV-OPEN-007, NOTIF-ERR-003, NOTIF-ERR-004, NOTIF-ERR-005
 */
export function sendMarkRead(boot, id, baseVersion, settling = false) {
  if (!boot?.intents) return;
  const { promise } = boot.intents.submit({
    action: 'markRead',
    path: `/api/notifications/${encodeURIComponent(id)}/actions/markRead`,
    body: { baseVersion },
  });
  promise.catch((error) => {
    const latest = error?.details?.latest;
    if (settling || error?.code !== 'STALE_VERSION' || !latest || latest.readAtIso) return;
    sendMarkRead(boot, id, latest.version, true);
  });
}

/**
 * Mark every notification up to `upToNotificationId` read as one intent, and
 * confirm it with the success toast when it commits.
 * @spec UI-NAV-BELL-013, UI-DS-FEED-003
 */
export function markAllRead(boot, toast, upToNotificationId) {
  if (!boot?.intents || !upToNotificationId) return;
  const { promise } = boot.intents.submit({
    action: 'markAllRead',
    path: '/api/notifications/actions/markAllRead',
    body: { upToNotificationId },
  });
  promise.then(
    () => {
      toast?.({ variant: 'success', title: 'All notifications marked as read' });
      boot.notifications?.refetch?.();
    },
    (error) => toast?.({ variant: 'error', title: 'Notifications were not marked as read', description: error?.message }),
  );
}

/** The route a notification opens, or null when it renders without a link. */
export function notificationHref(notification, capabilities) {
  if (notification?.linkAvailable === false) return null;
  const link = notification?.link ?? {};
  return resolveEntityHref({ type: link.entityType, id: link.entityId, focus: link.focus }, capabilities);
}

function isPlainLeftClick(event) {
  return event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
}

/**
 * One notification: category icon, title wrapped to two lines, entity chip (none
 * for a recurrence case notice, whose title names the case),
 * relative time, unread dot, the closed-work label, and, when its link is not
 * available to the reader, plain text with the note "No longer available to
 * you". Opening an available item asks the unsaved-changes guard first; once
 * it passes it marks the item read when unread (no toast) and navigates
 * without waiting; Stay sends nothing. Activating an unavailable one marks it read and
 * navigates nowhere. With `readOnly` (the shell outside Ready) the row is a
 * disabled button that neither marks read nor navigates. Rendered inside the
 * caller's `li`.
 * @spec UI-NAV-BELL-018, UI-NAV-BELL-002, UI-NAV-BELL-010, UI-NAV-BELL-016, UI-NAV-BELL-011, UI-NAV-BELL-017, UI-NAV-BELL-015, UI-NAV-OPEN-001, UI-NAV-OPEN-002, UI-NAV-OPEN-003, UI-NAV-OPEN-004, UI-NAV-OPEN-005, UI-NAV-OPEN-008, UI-NAV-OPEN-009
 * @spec NOTIF-BELL-008, NOTIF-LINK-002, NOTIF-LINK-004, NOTIF-LINK-005, NOTIF-LINK-006, NOTIF-LINK-007, NOTIF-LINK-008, NOTIF-LINK-009, NOTIF-LINK-015, UI-DS-LABEL-019, UI-DS-LABEL-020, SLA-REASSIGN-026, EVAL-VIS-026
 */
export function NotificationItem({ notification, boot, now, onOpened, readOnly = false }) {
  const { capabilities } = useSession();
  const { navigate, hrefFor } = useRouter();
  const confirmLeave = useUnsavedChangesGuard();
  const href = notificationHref(notification, capabilities);
  const unread = notification.readAtIso == null;
  const Icon = CATEGORY_ICONS[notification.category] ?? Bell;
  // The display timezone rule for a notification (UI-DS-TZ-009), for the absolute time in the tooltip.
  const timeZone = displayTimeZone({ notification }, keptShellSnapshot(boot, boot?.getSnapshot?.())?.bootstrap) ?? undefined;
  const closed = notification.workClosedReason ? labels.label(labels.WORK_CLOSED_REASON_LABELS, notification.workClosedReason) : undefined;
  // Closed work reads muted with its reason and no unread dot, read or not (UI-NAV-BELL-017).
  const workClosed = Boolean(notification.workClosedAtIso);

  function markIfUnread() {
    if (unread) sendMarkRead(boot, notification.id, notification.version);
  }

  const body = (
    <>
      <Icon aria-hidden="true" focusable="false" className="size-4 shrink-0 translate-y-0.5 text-muted" />
      <span className="flex min-w-0 flex-1 flex-col gap-1 text-left">
        <span className={cn('line-clamp-2 text-sm', workClosed ? 'text-muted' : 'text-text')}>{notificationTitle(notification)}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
          {notification.link?.entityType === 'recurrence_case' ? null : (
            <span className="rounded-sm border border-border bg-bg px-1 font-mono text-text">{notification.link?.entityId}</span>
          )}
          <DateTime iso={notification.createdAtIso} variant="relative" now={now} timeZone={timeZone} className="text-muted" />
          {closed ? <span className="text-muted">{closed}</span> : null}
          {href ? null : <span className="text-muted">{UNAVAILABLE_NOTE}</span>}
        </span>
      </span>
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        {unread && !workClosed ? (
          <>
            <span aria-hidden="true" className="size-2 rounded-full bg-brand" />
            <span className="sr-only">Unread</span>
          </>
        ) : null}
      </span>
    </>
  );

  const rowClass = 'flex w-full items-start gap-3 rounded-md px-2 py-2 hover:bg-bg';
  if (!href || readOnly) {
    return (
      <Button
        variant="ghost"
        className={cn(rowClass, 'h-auto justify-start whitespace-normal font-normal')}
        disabled={readOnly}
        onClick={markIfUnread}
      >
        {body}
      </Button>
    );
  }
  return (
    <a
      href={hrefFor(href)}
      className={rowClass}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        onOpened?.();
        // The unsaved-changes guard first: Stay sends nothing; markRead goes out only once it passes.
        confirmLeave().then((leave) => {
          if (!leave) return;
          markIfUnread();
          navigate(href);
        });
      }}
    >
      {body}
    </a>
  );
}

/** "Notifications, {n} unread" while ready or paused; "Notifications" while loading or in error. */
function bellState(summary, liveStatus) {
  if (!summary || summary.state === 'loading') return 'loading';
  if (summary.state === 'error') return 'error';
  return liveStatus?.stale || liveStatus?.state === 'polling' ? 'paused' : 'ready';
}

/**
 * Announces "New notification" politely, only when unreadActionCount rises.
 * Each rise gets a new key, so the live region gets a new text node and a
 * second rise in a row is announced again.
 */
function useNewNotificationAnnouncement(unreadActionCount) {
  const previous = useRef(null);
  const [announcement, setAnnouncement] = useState({ key: 0, text: '' });
  useEffect(() => {
    const before = previous.current;
    previous.current = unreadActionCount ?? before;
    if (before !== null && unreadActionCount != null && unreadActionCount > before) {
      setAnnouncement((current) => ({ key: current.key + 1, text: 'New notification' }));
    } else if (unreadActionCount != null) {
      setAnnouncement((current) => (current.text ? { ...current, text: '' } : current));
    }
  }, [unreadActionCount]);
  return announcement;
}

/**
 * The bell: an icon button with the unread count (9+ above 9; the danger
 * token while an unread item needs action), the loading, error and paused
 * states, and a popover with the 8 latest items, Mark all read, View all and
 * Retry.
 * @spec UI-NAV-BELL-001, UI-NAV-BELL-003, UI-NAV-BELL-004, UI-NAV-BELL-005, UI-NAV-BELL-006, UI-NAV-BELL-007, UI-NAV-BELL-008, UI-NAV-BELL-009, UI-NAV-BELL-012, UI-NAV-BELL-013, UI-NAV-BELL-014, UI-NAV-BELL-018
 * @spec UI-NAV-NLIVE-001, UI-NAV-NLIVE-006, UI-NAV-MENU-003, NOTIF-BELL-001, NOTIF-BELL-002, NOTIF-BELL-003, NOTIF-BELL-004, NOTIF-BELL-005, NOTIF-BELL-006, NOTIF-BELL-007, NOTIF-LIVE-006, UI-DS-FEED-003
 */
export function NotificationBell() {
  const { boot, snapshot } = useShellBoot();
  // Outside Ready (Refreshing) the bell's actions are disabled; reading and navigating stay.
  const sessionState = useSession().state;
  const readOnly = Boolean(sessionState) && sessionState !== 'ready';
  const summary = useStore(boot?.notifications ?? null);
  const toast = useOptionalToast();
  const [open, setOpen] = useState(false);
  const announcement = useNewNotificationAnnouncement(summary?.state === 'ready' ? summary.unreadActionCount : null);
  if (!boot) return null;

  const liveStatus = snapshot?.liveStatus;
  const state = bellState(summary, liveStatus);
  const counted = state === 'ready' || state === 'paused';
  // The summary store is 'loading' only until its first answer, so this is the first load.
  const loadingFirst = state === 'loading';
  const unreadCount = summary?.unreadCount ?? 0;
  const latest = (summary?.latest ?? []).slice(0, POPOVER_LIMIT);
  // Relative times compare with browser time plus the server offset.
  // @spec DATA-STATUS-021
  const now = new Date(serverNowMs(liveStatus ?? { serverOffsetMs: 0 })).toISOString();
  const asOf =
    state === 'paused'
      ? formatDateTime(liveStatus?.lastConfirmedAtIso ?? now, { timeZone: displayTimeZone({}, snapshot?.bootstrap) ?? undefined, variant: 'time' })
      : '';

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <IconButton aria-label={counted ? `Notifications, ${unreadCount} unread` : 'Notifications'} size={40}>
            <Bell aria-hidden="true" focusable="false" className="size-5" />
            {counted && unreadCount > 0 ? (
              <span
                className={cn(
                  'absolute -top-0.5 -right-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-caption font-semibold tabular-nums',
                  (summary?.unreadActionCount ?? 0) > 0 ? 'bg-status-danger-fg text-on-danger' : 'bg-brand text-on-brand',
                )}
              >
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            ) : null}
            {state === 'error' ? (
              <TriangleAlert aria-hidden="true" focusable="false" className="absolute -top-0.5 -right-0.5 size-4 text-status-warning-fg" />
            ) : null}
          </IconButton>
        </PopoverTrigger>
        <PopoverContent align="end" aria-label="Notifications" className="flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2 p-2">
          <div className="flex items-center justify-between gap-2 px-2 pt-1">
            <h2 className="text-h3">Notifications</h2>
            {counted && latest.length > 0 && unreadCount > 0 ? (
              <Button variant="link" size={32} disabled={readOnly} onClick={() => markAllRead(boot, toast, latest[0].id)}>
                Mark all read
              </Button>
            ) : null}
          </div>
          {state === 'paused' ? (
            <p className="px-2 text-caption text-muted">Live updates paused. Showing notifications as of {asOf}.</p>
          ) : null}
          {loadingFirst ? (
            <>
              <Skeleton className="mx-2 h-10" />
              <span aria-busy="true" className="px-2 pb-2 text-caption text-muted">
                Loading notifications
              </span>
            </>
          ) : null}
          {state === 'error' ? (
            <div className="flex flex-col items-start gap-2 px-2 py-2">
              <p className="text-sm">Notifications could not be loaded</p>
              {summary?.failure?.requestId ? (
                <p className="text-caption text-muted">
                  Request ID <span className="font-mono">{summary.failure.requestId}</span>
                </p>
              ) : null}
              <Button variant="secondary" size={32} onClick={() => boot.notifications?.retry()}>
                Retry
              </Button>
            </div>
          ) : null}
          {counted ? (
            latest.length > 0 ? (
              <ul className="flex max-h-[60vh] flex-col overflow-y-auto">
                {latest.map((item) => (
                  <li key={item.id}>
                    <NotificationItem notification={item} boot={boot} now={now} readOnly={readOnly} onOpened={() => setOpen(false)} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-2 py-4 text-sm text-muted">No notifications</p>
            )
          ) : null}
          <div className="border-t border-border px-2 pt-2 pb-1">
            <Link to={NOTIFICATIONS_ROUTE} onClick={() => setOpen(false)} className="text-sm text-brand underline underline-offset-4">
              View all
            </Link>
          </div>
        </PopoverContent>
      </Popover>
      <span aria-live="polite" className="sr-only">
        <span key={announcement.key}>{announcement.text}</span>
      </span>
    </>
  );
}
