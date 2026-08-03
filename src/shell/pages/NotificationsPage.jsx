// The notification center at #/notifications (shell-and-navigation design,
// Notification Bell and Center): the signed-in user's notifications from
// GET /api/notifications, newest first, grouped by day in each item's display
// timezone, with the filter chips Unread, the categories and Action needed,
// consecutive items of one groupKey collapsed into one expandable row, and
// cursor paging through "Load more". Each row is held in the client cache as
// a summary-shape record, so a `notifications` change ref refetches the rows
// in view (`?ids=`) and the row shows its new state.
import { useEffect, useState } from 'react';
import { useRecord } from '../../data/cache.js';
import { serverNowMs } from '../../data/status.js';
import { Button } from '../../ui/Button.jsx';
import { Checkbox } from '../../ui/Checkbox.jsx';
import { EmptyState } from '../../ui/EmptyState.jsx';
import { Field } from '../../ui/Field.jsx';
import { displayTimeZone, formatDateTime } from '../../ui/format.js';
import { NOTIFICATION_CATEGORY_LABELS } from '../../ui/labels.js';
import { PageHeader } from '../../ui/PageHeader.jsx';
import { Skeleton } from '../../ui/Skeleton.jsx';
import { NotificationItem, useShellBoot } from '../NotificationBell.jsx';
import { buildQuery } from '../routes.js';
import { localDateOf } from '../../domain/dates.js';

const LIST_PATH = '/api/notifications';
const COLLECTION = 'notifications';

/**
 * Day groups in first-appearance order, each a list of entries; an entry is
 * the run of consecutive items (within the day) that share one groupKey.
 */
export function groupNotifications(items, bootstrap) {
  const days = new Map();
  for (const item of items) {
    const zone = displayTimeZone({ notification: item }, bootstrap);
    const key = localDateOf(item.createdAtIso, zone ?? 'UTC') ?? String(item.createdAtIso).slice(0, 10);
    if (!days.has(key)) days.set(key, { key, iso: item.createdAtIso, zone, entries: [] });
    const { entries } = days.get(key);
    const last = entries.at(-1);
    if (last && item.groupKey && last[0].groupKey === item.groupKey) last.push(item);
    else entries.push([item]);
  }
  return [...days.values()];
}

/** One row, kept current from the cache (a refetched copy replaces the listed one). */
function LiveItem({ boot, item, now }) {
  const cached = useRecord(boot.cache, COLLECTION, item.id, 'summary');
  return <NotificationItem notification={cached ?? item} boot={boot} now={now} />;
}

function Entry({ boot, entry, now }) {
  const [expanded, setExpanded] = useState(false);
  const [first, ...rest] = entry;
  return (
    <li className="flex flex-col">
      <LiveItem boot={boot} item={first} now={now} />
      {rest.length > 0 ? (
        <>
          <Button variant="link" size={32} aria-expanded={expanded} className="ml-8 self-start" onClick={() => setExpanded((v) => !v)}>
            {expanded ? `Hide ${rest.length} earlier` : `Show ${rest.length} earlier`}
          </Button>
          {expanded ? (
            <ul className="ml-6 flex flex-col border-l border-border pl-2">
              {rest.map((item) => (
                <li key={item.id}>
                  <LiveItem boot={boot} item={item} now={now} />
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

/** One filter: the filters combine, so each is a checkbox (UI-DS-A11Y-002 keeps pressed-button groups out). */
function FilterChip({ checked, onToggle, children }) {
  return (
    <Field label={children} className="rounded-md border border-control bg-surface px-2 py-1">
      <Checkbox checked={checked} onCheckedChange={onToggle} />
    </Field>
  );
}

/**
 * The notification center.
 * @spec UI-NAV-ROUTE-027, UI-NAV-CENTER-001, UI-NAV-CENTER-002, UI-NAV-CENTER-003, UI-NAV-CENTER-004, UI-NAV-NLIVE-002, NOTIF-LIVE-005, NOTIF-BELL-009, UI-NAV-BELL-011, UI-NAV-BELL-015
 */
export function NotificationsPage() {
  const { boot, snapshot } = useShellBoot();
  const [filters, setFilters] = useState({ unread: false, action: false, categories: [] });
  const [list, setList] = useState({ state: 'loading', items: [], nextCursor: null, failure: null, more: false });
  // 'loading' is the first page of the current filters; Load more keeps the list and sets `more` instead.
  const firstLoadPending = list.state === 'loading';
  const [attempt, setAttempt] = useState(0);

  function pathFor(cursor) {
    return `${LIST_PATH}${buildQuery({
      unread: filters.unread ? 'true' : undefined,
      priority: filters.action ? 'action' : undefined,
      category: filters.categories.length > 0 ? filters.categories.join(',') : undefined,
      cursor: cursor ?? undefined,
    })}`;
  }

  function hold(items) {
    for (const item of items) boot.cache.upsert(COLLECTION, item, 'summary');
  }

  useEffect(() => {
    if (!boot) return undefined;
    let current = true;
    setList({ state: 'loading', items: [], nextCursor: null, failure: null, more: false });
    boot.get(pathFor(null)).then(
      (body) => {
        if (!current) return;
        hold(body?.data ?? []);
        setList({ state: 'ready', items: body?.data ?? [], nextCursor: body?.meta?.nextCursor ?? null, failure: null, more: false });
      },
      (failure) => current && setList({ state: 'error', items: [], nextCursor: null, failure, more: false }),
    );
    return () => {
      current = false;
    };
    // pathFor reads only `filters`.
  }, [boot, filters, attempt]);

  function loadMore() {
    const cursor = list.nextCursor;
    setList((held) => ({ ...held, more: true }));
    boot.get(pathFor(cursor)).then(
      (body) => {
        hold(body?.data ?? []);
        setList((held) => ({ ...held, items: [...held.items, ...(body?.data ?? [])], nextCursor: body?.meta?.nextCursor ?? null, more: false }));
      },
      () => setList((held) => ({ ...held, more: false })),
    );
  }

  const toggle = (key) => setFilters((held) => ({ ...held, [key]: !held[key] }));
  const toggleCategory = (category) =>
    setFilters((held) => ({
      ...held,
      categories: held.categories.includes(category) ? held.categories.filter((c) => c !== category) : [...held.categories, category],
    }));

  const now = new Date(serverNowMs(snapshot?.liveStatus ?? { serverOffsetMs: 0 })).toISOString();
  const days = groupNotifications(list.items, snapshot?.bootstrap);

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title="Notifications" />
      <div role="group" aria-label="Filters" className="flex flex-wrap gap-2">
        <FilterChip checked={filters.unread} onToggle={() => toggle('unread')}>
          Unread
        </FilterChip>
        {Object.entries(NOTIFICATION_CATEGORY_LABELS).map(([category, text]) => (
          <FilterChip key={category} checked={filters.categories.includes(category)} onToggle={() => toggleCategory(category)}>
            {text}
          </FilterChip>
        ))}
        <FilterChip checked={filters.action} onToggle={() => toggle('action')}>
          Action needed
        </FilterChip>
      </div>
      {!boot ? null : firstLoadPending ? (
        <Skeleton className="h-24 w-full" />
      ) : list.state === 'error' ? (
        <EmptyState
          variant="error"
          title="Notifications could not be loaded"
          error={{ message: list.failure?.message, details: { requestId: list.failure?.requestId } }}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      ) : days.length === 0 ? (
        <EmptyState variant="no-results" title="No notifications" description="Nothing matches these filters." />
      ) : (
        <>
          {days.map((day) => (
            <section key={day.key} aria-labelledby={`notifications-day-${day.key}`} className="flex flex-col gap-1">
              <h2 id={`notifications-day-${day.key}`} className="text-h3">
                {formatDateTime(day.iso, { timeZone: day.zone ?? undefined, variant: 'date' })}
              </h2>
              <ul className="flex flex-col divide-y divide-border">
                {day.entries.map((entry) => (
                  <Entry key={entry[0].id} boot={boot} entry={entry} now={now} />
                ))}
              </ul>
            </section>
          ))}
          {list.nextCursor ? (
            <Button variant="secondary" className="self-start" loading={list.more} onClick={loadMore}>
              Load more
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
