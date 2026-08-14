// The My Work page for the `work` route (work-queues design, My Work: Layout,
// Groups and ordering, Row and keyboard behaviour, Live updates; Loading,
// Empty, Error, and Stale States). The first boot fills the `myWork` query;
// this page reads it from the boot's cache, groups it at server-adjusted now
// and keeps it current from the live stream and `meta.nextChangeAtIso`.
// Without a boot (the shell preview) it is the route's placeholder page.
// The KPI rail sits beside the list from 1024 px and under it below that.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { formatterFor } from '../domain/dates.js';
import { useSession } from '../app/session.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { useShortcutsEnabled } from '../shell/preferences.js';
import { Button } from '../ui/Button.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { cn } from '../ui/cn.js';
import { EmptyState } from '../ui/EmptyState.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { displayTimeZone, formatDateTime, formatUserName, programLabel } from '../ui/format.js';
import { GOVERNANCE_SUBJECT_LABELS, label, poolLabel, STAGE_LABELS, WORK_GROUP_LABELS, WORK_VERB_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { SlaChip } from '../ui/SlaChip.jsx';
import { StaleMarker } from '../ui/StaleMarker.jsx';
import { useServerNow } from './useServerNow.js';
import { groupWorkItems } from './workGroups.js';
import { KpiRail } from './KpiRail.jsx';
import { NoProgramState, useNoProgram } from './NoProgramState.jsx';

const QUERY = 'myWork';
const DEBOUNCE_MS = 500;
const HIGHLIGHT_MS = 2000;
const FADE_MS = 150;
const REVISIT_STALE_MS = 60000;
const LEAD_ROLES = new Set(['qa_lead', 'ops_lead', 'program_director', 'administrator']);
const ALWAYS_REFETCH = new Set(['evaluations', 'recurrenceCases', 'slaConfigurationRequests', 'breachCategoryChangeSets']);
const USERS_REFETCH_ROLES = new Set(['qa_lead', 'ops_lead', 'administrator']);
const NO_EMPTY_ITEMS = Object.freeze([]);

// Caches this page has shown My Work from: the first view of a cache shows what the boot just loaded.
const shownCaches = new WeakSet();

function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

/** "ET", "CT", "PT": the generic short name of a zone, or the zone itself. */
function zoneShortName(zone) {
  const part = formatterFor(zone, { timeZoneName: 'shortGeneric' })?.formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
  return part?.value ?? zone;
}

/** The item with the earliest deadline still ahead of `now`, or null. */
function nextDeadlineItem(items, now) {
  const nowMs = Date.parse(now);
  let best = null;
  for (const item of items) {
    const ms = Date.parse(item.sla?.deadlineIso);
    if (ms >= nowMs && (best === null || ms < Date.parse(best.sla.deadlineIso))) best = item;
  }
  return best;
}

const deadlineText = (sla, now) => formatDateTime(sla.deadlineIso, { timeZone: displayTimeZone({ attempt: sla }), variant: 'compact', now });

/**
 * "2 overdue, 1 due soon, 2 due today (ET), 1 due today (CT). Next deadline: EV-1041, Oct 8, 2:00 PM EDT."
 * Zero counts are left out; with nothing to count or name the line is empty.
 * @spec UI-WORK-GROUP-015, UI-WORK-GROUP-016, UI-WORK-GROUP-017, UI-WORK-GROUP-018, UI-WORK-GROUP-021
 */
function summaryLine(groups, now) {
  const items = (key) => groups.find((g) => g.key === key)?.items ?? NO_EMPTY_ITEMS;
  const parts = [];
  if (items('overdue').length) parts.push(`${items('overdue').length} overdue`);
  if (items('due_soon').length) parts.push(`${items('due_soon').length} due soon`);
  const byZone = new Map();
  for (const item of items('due_today')) {
    const zone = item.sla.calendarSnapshot?.timezone ?? '';
    byZone.set(zone, (byZone.get(zone) ?? 0) + 1);
  }
  if (byZone.size === 1) parts.push(`${items('due_today').length} due today`);
  else for (const [zone, count] of byZone) parts.push(`${count} due today (${zoneShortName(zone)})`);
  const sentences = parts.length ? [`${parts.join(', ')}.`] : [];
  const active = groups.filter((g) => g.key !== 'waiting').flatMap((g) => g.items);
  const next = nextDeadlineItem(active, now);
  if (next) sentences.push(`Next deadline: ${next.title}, ${deadlineText(next.sla, now)}.`);
  return sentences.join(' ');
}

/**
 * The stage owner shown to leads, from the open attempt's current owner (the server maps it to `item.owner`):
 * the pool, the directory name ("(inactive)" marked) or "Unassigned".
 * @spec SLA-OWNER-028, IAM-DIR-005, IAM-DIR-006
 */
function ownerText(item, users) {
  if (item.sla?.missingOwnerReason) return 'Unassigned';
  const owner = item.owner;
  if (owner?.kind === 'role_pool') return poolLabel(owner.role);
  if (owner?.kind === 'user') return formatUserName(users, owner.userId, owner.nameSnapshot);
  return item.sla ? 'Unassigned' : null;
}

const GOVERNANCE_KINDS = new Set(['sla_configuration_request', 'breach_category_change_set']);

/**
 * A governance row's title subject: the item's subject, or "breach_categories" for a change set,
 * whose only subject that is.
 */
function governanceSubject(item) {
  return item.context?.subject ?? (item.entity.type === 'breach_category_change_set' ? 'breach_categories' : null);
}

/**
 * "Requested by {name}, {requested time}" of a governance row; the time is the request's
 * `requestedAtIso`, or its `createdAtIso` (a change set records no request time).
 * @spec UI-WORK-ROW-020
 */
function requestedLine(item, users, bootstrap, now) {
  const context = item.context ?? {};
  const iso = context.requestedAtIso ?? item.createdAtIso;
  const when = formatDateTime(iso, { timeZone: displayTimeZone({ programCode: context.programCode }, bootstrap) ?? undefined, variant: 'compact', now });
  const who = context.requestedByUserId ? formatUserName(users, context.requestedByUserId) : null;
  if (!who && !when) return null;
  return who ? `Requested by ${who}${when ? `, ${when}` : ''}` : `Requested ${when}`;
}

function Row({ item, now, showOwner, users, careNavigators, programs = NO_EMPTY_ITEMS, bootstrap, highlighted, leaving, active, onFocus }) {
  const context = item.context ?? {};
  const governance = GOVERNANCE_KINDS.has(item.entity.type);
  const subject = governance ? governanceSubject(item) : null;
  const verb = label(WORK_VERB_LABELS, item.verb);
  const named = careNavigators.find((cn) => cn.id === context.careNavigatorId)?.name ?? context.careNavigatorNameSnapshot;
  // A row has no column header, so an evaluation row says why its Care Navigator slot is empty (UI-WORK-ROW-018).
  const withheld = context.contentWithheld ? 'Care Navigator hidden until submitted' : 'Care Navigator not recorded';
  // A case row's title (the case label) already names the Care Navigator (UI-WORK-ROW-019).
  const careNavigatorName = item.entity.type === 'recurrence_case' ? null : named ?? (item.entity.type === 'evaluation' ? withheld : null);
  const owner = showOwner ? ownerText(item, users) : null;
  const sla = item.sla;
  return (
    <li
      data-work-row={item.key}
      data-highlighted={highlighted ? '' : undefined}
      data-leaving={leaving ? '' : undefined}
      className={cn(
        'relative flex flex-col gap-1 rounded-md border border-border bg-surface px-4 py-3 transition-[opacity,background-color] duration-150 motion-reduce:transition-none',
        'focus-within:ring-2 focus-within:ring-(--focus-ring) data-highlighted:bg-brand-subtle',
        leaving && 'opacity-0',
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {governance && subject ? null : <span className="text-sm font-semibold">{verb}</span>}
        <EntityLink
          type={item.entity.type}
          id={item.entity.id}
          focus={item.entity.focus ?? undefined}
          label={governance && subject ? `${verb}: ${label(GOVERNANCE_SUBJECT_LABELS, subject)}` : item.title === item.entity.id ? undefined : item.title}
          tabIndex={active ? 0 : -1}
          onFocus={onFocus}
          className="no-underline after:absolute after:inset-0 after:content-[''] focus-visible:outline-none"
        />
        <span className="text-sm text-muted">{[careNavigatorName, context.programCode ? programLabel(context.programCode, programs) : null].filter(Boolean).join(' · ')}</span>
        {context.scoreClassification ? <ClassificationBadge classification={context.scoreClassification} score={context.score ?? null} /> : null}
        {owner ? <span className="ml-auto text-sm text-muted">{owner}</span> : null}
      </div>
      {item.waiting ? (
        <p className="text-sm text-muted">
          {sla ? `${label(STAGE_LABELS, sla.stageType)}, expected by ${deadlineText(sla, now)}` : 'No deadline'}
        </p>
      ) : null}
      {sla ? (
        <div className="max-w-64">
          {/* Not separately focusable: the row link is the one target (UI-WORK-ROW-005). */}
          <SlaChip attempt={sla} now={now} variant="meter" tabIndex={-1} />
        </div>
      ) : null}
      {governance ? <p className="text-sm text-muted">{requestedLine(item, users, bootstrap, now)}</p> : null}
      {item.reason ? <p className="text-sm">{item.reason}</p> : null}
    </li>
  );
}

/**
 * The `myWork` query view, held across a dropped cache: a refresh (resync,
 * access change) empties the cache while the boot re-reads, and the page keeps
 * the last list and its load time meanwhile.
 * @spec UI-WORK-STATE-003, UI-WORK-STATE-004, UI-WORK-STATE-005, UI-WORK-STATE-020, UI-WORK-SYNC-003
 */
function useMyWorkQuery(boot) {
  const cache = boot.cache;
  const view = useSyncExternalStore(cache.subscribe, () => cache.queryView(QUERY));
  const held = useRef({ data: undefined, meta: undefined, lastLoadedAtIso: null });
  if (view.data !== undefined && view.status.lastLoadedAtIso) {
    held.current = { data: view.data, meta: view.meta, lastLoadedAtIso: view.status.lastLoadedAtIso };
  }

  useEffect(() => {
    const release = cache.mount(QUERY);
    const status = cache.queryStatus(QUERY);
    const seen = shownCaches.has(cache);
    shownCaches.add(cache);
    // A later visit (or an old first view) refetches in the background; a cache the
    // boot is still filling (Refreshing) is left to the boot.
    const old = status.lastLoadedAtIso && Date.now() - Date.parse(status.lastLoadedAtIso) > REVISIT_STALE_MS;
    if ((seen && status.lastLoadedAtIso) || old) cache.fetchQuery(QUERY, { fresh: true, background: true }).catch(() => {});
    return release;
  }, [cache]);

  return {
    data: view.data ?? held.current.data,
    meta: view.data !== undefined ? view.meta : held.current.meta,
    status: { ...view.status, lastLoadedAtIso: view.status.lastLoadedAtIso ?? held.current.lastLoadedAtIso },
  };
}

/**
 * Refetch triggers: change refs, users refs for leads, system events for
 * Administrators, debounced by 500 ms. (A resync re-reads through the boot.)
 * @spec UI-WORK-SYNC-001, UI-WORK-SYNC-002, UI-WORK-SYNC-008, UI-WORK-SYNC-010
 */
function useLiveRefetch(boot, role, refetch) {
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  useEffect(() => {
    let timer = null;
    const soon = () => {
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          refetchRef.current();
        }, DEBOUNCE_MS);
      }
    };
    const unsubscribe = boot.onLiveEvent((type, payload) => {
      if (type === 'system' && role === 'administrator') soon();
      if (type !== 'change') return;
      const hit = (payload?.changes ?? []).some(
        (ref) => ALWAYS_REFETCH.has(ref.collection) || (ref.collection === 'users' && USERS_REFETCH_ROLES.has(role)),
      );
      if (hit) soon();
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [boot, role]);
}

/**
 * New rows highlighted for 2 seconds and announced; departing rows kept for a
 * 150 ms fade (none under reduced motion). Rows of the first list are neither.
 * @spec UI-WORK-SYNC-004, UI-WORK-SYNC-005, UI-WORK-SYNC-006, UI-WORK-SYNC-007, UI-DS-A11Y-021
 */
function useRowChanges(items) {
  const previous = useRef(null);
  const [highlighted, setHighlighted] = useState(() => new Set());
  const [leaving, setLeaving] = useState(() => []);
  const [announcement, setAnnouncement] = useState('');
  const timers = useRef(new Set());

  // Layout effect: a departing row stays on screen without a frame of absence.
  useLayoutEffect(() => {
    if (!items) return;
    const before = previous.current;
    previous.current = new Map(items.map((item) => [item.key, item]));
    if (!before) return;
    const added = items.filter((item) => !before.has(item.key));
    const removed = [...before.values()].filter((item) => !previous.current.has(item.key));
    const later = (fn, ms) => {
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        fn();
      }, ms);
      timers.current.add(timer);
    };
    if (added.length) {
      const keys = added.map((item) => item.key);
      setHighlighted((held) => new Set([...held, ...keys]));
      setAnnouncement(added.map((item) => `New work item: ${label(WORK_VERB_LABELS, item.verb)} ${item.title}`).join('. '));
      later(() => setHighlighted((held) => new Set([...held].filter((key) => !keys.includes(key)))), HIGHLIGHT_MS);
    }
    if (removed.length && !prefersReducedMotion()) {
      const keys = new Set(removed.map((item) => item.key));
      setLeaving((held) => [...held.filter((item) => !keys.has(item.key)), ...removed]);
      later(() => setLeaving((held) => held.filter((item) => !keys.has(item.key))), FADE_MS);
    }
  }, [items]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const current = previous.current;
  return { highlighted, leaving: current ? leaving.filter((item) => !current.has(item.key)) : leaving, announcement };
}

/**
 * Roving focus over the visible row links: Up and Down (J and K while
 * shortcuts are on), Home and End. Enter is the link's own.
 * @spec UI-WORK-ROW-007, UI-WORK-ROW-008, UI-WORK-ROW-009, UI-WORK-ROW-010
 */
function onListKeyDown(event, shortcutsOn) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const keys = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
  if (shortcutsOn) Object.assign(keys, { j: 1, k: -1 });
  const move = keys[event.key];
  if (move === undefined) return;
  const links = [...event.currentTarget.querySelectorAll('li[data-work-row]:not([data-leaving]) a[href]')].filter(
    (a) => !a.closest('[hidden]'),
  );
  if (links.length === 0) return;
  const at = links.findIndex((a) => a === document.activeElement || a.contains(document.activeElement));
  let target;
  if (move === 'first') target = 0;
  else if (move === 'last') target = links.length - 1;
  else target = Math.min(Math.max((at < 0 ? -1 : at) + move, 0), links.length - 1);
  event.preventDefault();
  links[target].focus();
}

/**
 * @spec UI-NAV-DEV-014, UI-WORK-ROW-001, UI-WORK-ROW-002, UI-WORK-ROW-003, UI-WORK-ROW-004, UI-WORK-ROW-005, UI-WORK-ROW-006
 * @spec UI-WORK-ROW-011, UI-WORK-ROW-014, UI-WORK-ROW-015, UI-WORK-ROW-016, UI-WORK-ROW-017, UI-WORK-ROW-018, UI-WORK-ROW-019, DATA-BUILD-021
 * @spec UI-WORK-GROUP-012, UI-WORK-GROUP-014, UI-WORK-GROUP-019, UI-WORK-GROUP-020, UI-WORK-ROW-020, UI-WORK-TABLE-044
 * @spec UI-WORK-LIVE-002, UI-WORK-LIVE-003, UI-WORK-LIVE-004, UI-WORK-LIVE-005, UI-WORK-STATE-006, UI-WORK-SYNC-009
 * @spec UI-WORK-ROW-012, UI-WORK-ROW-013, RECUR-UI-021
 */
export function MyWork(props) {
  const { boot } = useShellBoot();
  const noProgram = useNoProgram();
  if (!boot) return <PlaceholderPage {...props} />;
  if (noProgram) return <NoProgramWork />;
  return <MyWorkScreen boot={boot} />;
}

/**
 * A program-scoped user with no programs: the My Work heading over IAM's no-program state.
 * @spec UI-NAV-BOOT-018, IAM-SCOPE-009
 */
function NoProgramWork() {
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="My Work" />
      <NoProgramState />
    </div>
  );
}

function MyWorkScreen({ boot }) {
  const { snapshot } = useShellBoot();
  const session = useSession();
  const role = session.user?.role;
  const [shortcutsOn] = useShortcutsEnabled();
  const { data, meta, status } = useMyWorkQuery(boot);
  const items = data?.items;
  const refetch = () => boot.cache.fetchQuery(QUERY, { fresh: true, background: true }).catch(() => {});
  useLiveRefetch(boot, role, refetch);
  const { highlighted, leaving, announcement } = useRowChanges(items);
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [activeKey, setActiveKey] = useState(null);

  const list = items ?? NO_EMPTY_ITEMS;
  const nextChangeAtIso = meta?.nextChangeAtIso ?? null;
  const now = useServerNow([nextChangeAtIso, ...list.flatMap((item) => [item.sla?.dueSoonAtIso, item.sla?.deadlineIso, item.sla?.followUpAtIso])]);

  // Refetch once when meta.nextChangeAtIso is reached at server-adjusted now.
  const firedFor = useRef(null);
  useEffect(() => {
    if (nextChangeAtIso && Date.parse(now) >= Date.parse(nextChangeAtIso) && firedFor.current !== nextChangeAtIso) {
      firedFor.current = nextChangeAtIso;
      refetch();
    }
  });

  const groups = groupWorkItems(list, now);
  const shown = leaving.length ? groupWorkItems([...list, ...leaving], now) : groups;
  const leavingKeys = new Set(leaving.map((item) => item.key));
  const users = snapshot?.bootstrap?.users ?? NO_EMPTY_ITEMS;
  const careNavigators = snapshot?.bootstrap?.careNavigators ?? NO_EMPTY_ITEMS;
  const showOwner = LEAD_ROLES.has(role);
  const active = groups.filter((g) => g.key !== 'waiting').flatMap((g) => g.items);
  const waiting = groups.find((g) => g.key === 'waiting')?.items ?? NO_EMPTY_ITEMS;
  const visibleKeys = shown.flatMap((g) => (g.key === 'waiting' && !waitingOpen ? [] : g.items.map((item) => item.key)));
  const rovingKey = visibleKeys.includes(activeKey) ? activeKey : visibleKeys[0];
  const timeZone = displayTimeZone({}, snapshot?.bootstrap) ?? undefined;

  const summary = items && active.length > 0 ? summaryLine(groups, now) : '';
  let allClear = null;
  if (items && active.length === 0) {
    const next = nextDeadlineItem(waiting, now);
    // Leading space: the title and this line read as one sentence.
    allClear = next ? ` Next deadline: ${next.title} ${label(STAGE_LABELS, next.sla.stageType)}, ${deadlineText(next.sla, now)}` : null;
  }

  return (
    <div className="flex flex-col gap-6">
      {/* No "+ New evaluation" here: the top bar holds the screen's one (UI-WORK-ROW-002). */}
      <PageHeader title="My Work" />
      {summary ? (
        // Its own line, never truncated (per-zone counts can run long); the leading space keeps it a separate word in the page text.
        <p className="-mt-4 text-sm text-muted">
          {' '}
          {summary}
        </p>
      ) : null}
      <StaleMarker status={status} timeZone={timeZone} onRetry={refetch} />
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
      {/* The rail sits beside the list from 1024 px and under it below that, as it follows the list in the DOM (UI-WORK-ROW-013, UI-DS-A11Y-013). */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-start lg:gap-8">
        <div className="flex min-w-0 flex-col gap-6">
          {items && active.length === 0 ? (
            // The title speaks of the reader's own work only: the rail beside it can count program-wide work (UI-WORK-GROUP-019, 020).
            <EmptyState variant="all-clear" title="Nothing assigned to you." nextDeadline={allClear} className="py-8" />
          ) : null}
          <div className="flex max-w-4xl flex-col gap-6" onKeyDown={(event) => onListKeyDown(event, shortcutsOn)}>
            {shown.map((group) => {
              const count = groups.find((g) => g.key === group.key)?.items.length ?? 0;
              if (group.items.length === 0) return null;
              const isWaiting = group.key === 'waiting';
              const open = !isWaiting || waitingOpen;
              const heading = `${label(WORK_GROUP_LABELS, group.key)} (${count})`;
              return (
                <section key={group.key} className="flex flex-col gap-2">
                  <h2 className="text-overline text-muted uppercase">
                    {isWaiting ? (
                      <Button
                        variant="ghost"
                        size={32}
                        aria-expanded={waitingOpen}
                        onClick={() => setWaitingOpen((v) => !v)}
                        className="gap-1 rounded-sm px-0 text-overline font-semibold text-muted hover:bg-transparent uppercase hover:text-text"
                      >
                        {waitingOpen ? <ChevronDown aria-hidden="true" className="size-4" /> : <ChevronRight aria-hidden="true" className="size-4" />}
                        {heading}
                      </Button>
                    ) : (
                      heading
                    )}
                  </h2>
                  {open ? (
                    <ul className="flex flex-col gap-2">
                      {group.items.map((item) => (
                        <Row
                          key={item.key}
                          item={item}
                          now={now}
                          showOwner={showOwner}
                          users={users}
                          careNavigators={careNavigators}
                          programs={snapshot?.bootstrap?.programs ?? NO_EMPTY_ITEMS}
                          bootstrap={snapshot?.bootstrap}
                          highlighted={highlighted.has(item.key)}
                          leaving={leavingKeys.has(item.key)}
                          active={item.key === rovingKey}
                          onFocus={() => setActiveKey(item.key)}
                        />
                      ))}
                    </ul>
                  ) : null}
                </section>
              );
            })}
          </div>
        </div>
        <KpiRail />
      </div>
    </div>
  );
}
