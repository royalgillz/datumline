// The pipeline page for the `pipeline` route (work-queues design, Evaluation
// Pipeline Board: Columns, Column health bar, Card, Side panel, Swimlanes and
// presets, Keyboard, Small screens; Loading, Empty, Error, and Stale States:
// the Board column row).
//
//   PipelinePage(props)   the route: placeholder without a boot, the
//                         no-program state, the FilterBar, the Board and
//                         Table switch and the `peek` side panel
//   PipelineBoard(props)  the columns, cards, health bars, swimlanes and keys
//
// Each column is its own cached list query, so a column fails, loads and goes
// stale on its own. Card live states are recomputed at server-adjusted now
// from the loaded rows; nothing is refetched for time to pass.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronRight, Ellipsis } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { serverNowMs } from '../data/status.js';
import { attemptLiveState } from '../domain/sla.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Banner } from '../ui/Banner.jsx';
import { Button, buttonLinkProps, IconButton } from '../ui/Button.jsx';
import { SegmentedControl } from '../ui/RadioGroup.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { cn } from '../ui/cn.js';
import { DateTime } from '../ui/DateTime.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/DropdownMenu.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { FlagTag } from '../ui/FlagTag.jsx';
import { displayTimeZone, evaluationZone, formatDateTime, formatUserName, programLabel } from '../ui/format.js';
import { ACTION_LABELS, label, poolLabel, STATUS_LABELS, WORK_VERB_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Score } from '../ui/Score.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { LIVE_STATE_FILLS, SlaChip } from '../ui/SlaChip.jsx';
import { DensityControl, DensityProvider } from './DataTable.jsx';
import { EvaluationTable, filterOptions, useEvaluationListCount } from './EvaluationTable.jsx';
import { FilterBar } from './FilterBar.jsx';
import { MRN_NOTICE, pipelineViewFor, useListUrlState } from './listUrl.js';
import { NoProgramState, useNoProgram } from './NoProgramState.jsx';
import { useServerNow } from './useServerNow.js';
import { groupWorkItems } from './workGroups.js';
import { ownerOf, PIPELINE_ACTIONS_HOSTED, PipelineSidePanel } from './PipelineSidePanel.jsx';
import { DECISION_ACTIONS_HOSTED } from '../evaluation/ActionPanel.jsx';
import { useUnsavedChangesGuard, useUnsavedChangesRegistry } from '../shell/unsavedChanges.jsx';

const LIST_PATH = '/api/evaluations';
const CARD_CAP = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
const NONE = Object.freeze([]);
const EMPTY_VIEW = Object.freeze({
  data: undefined,
  meta: undefined,
  status: Object.freeze({
    state: 'idle',
    lastLoadedAtIso: null,
    lastFailure: null,
  }),
});
const DRAFT_ROLES = new Set(['qa_lead', 'administrator']);
const TEAM_BOARD = '#/pipeline?lanes=owner&status=assigned_ops,coaching_delivered';

/** The columns in board order (Columns table). */
const COLUMNS = Object.freeze([
  { status: 'draft', label: 'Draft', collapsible: true },
  { status: 'submitted', label: label(STATUS_LABELS, 'submitted', { short: true }) },
  { status: 'returned', label: label(STATUS_LABELS, 'returned', { short: true }) },
  { status: 'assigned_ops', label: label(STATUS_LABELS, 'assigned_ops', { short: true }) },
  { status: 'coaching_delivered', label: label(STATUS_LABELS, 'coaching_delivered', { short: true }) },
  { status: 'closed', label: 'Closed (last 7 days)', collapsible: true },
]);

const HEALTH_STATES = Object.freeze([
  { state: 'overdue', words: 'overdue', fill: LIVE_STATE_FILLS.overdue },
  { state: 'due_soon', words: 'due soon', fill: LIVE_STATE_FILLS.due_soon },
  { state: 'on_track', words: 'on track', fill: LIVE_STATE_FILLS.on_track },
  // The boundary of the "SLA not started" chip: --viz-grid, the meter track, is invisible on --bg.
  { state: 'not_started', words: 'not started', fill: 'bg-(--border-control)' },
]);

const EDGE_TONES = Object.freeze({
  neutral: 'bg-(--viz-grid)',
  warning: 'bg-status-warning-fg',
  danger: 'bg-status-danger-fg',
});

function toneOf(liveState) {
  if (liveState === 'overdue' || liveState === 'overdue_follow_up') return 'danger';
  if (liveState === 'due_soon') return 'warning';
  return 'neutral';
}

function healthStateOf(card) {
  if (!card.activeAttempt) return 'not_started';
  return card.liveState === 'overdue_follow_up' ? 'overdue' : card.liveState;
}

/**
 * One column's list read through the client cache: mounted while shown, re-read in the background on a
 * return. A failed refresh keeps the loaded cards and count; a failed first load shows no skeleton.
 * @spec UI-WORK-STATE-020, UI-WORK-STATE-021
 */
function useColumnQuery(cache, key) {
  useEffect(() => {
    if (!key) return undefined;
    const release = cache.mount(key);
    const loaded = cache.queryStatus(key).state === 'loaded';
    cache.fetchQuery(key, loaded ? { fresh: true, background: true } : {}).catch(() => {}); // the failure is in the query status
    return release;
  }, [cache, key]);
  return useSyncExternalStore(cache.subscribe, () => (key ? cache.queryView(key) : EMPTY_VIEW));
}

/**
 * The `pipeline` route.
 * @spec UI-NAV-DEV-014, UI-WORK-BOARD-001, UI-WORK-BOARD-020, UI-WORK-LANE-005, UI-WORK-PANEL-003, UI-WORK-PANEL-004, UI-WORK-PANEL-009, UI-WORK-PANEL-012
 * @spec IAM-SCOPE-009, UI-NAV-BOOT-018, UI-WORK-TABLE-001, UI-WORK-TABLE-045, UI-WORK-EXPORT-012
 */
export function PipelinePage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <PipelineScreen boot={boot} />
    </DensityProvider>
  );
}

function ViewSwitch({ view, onChange }) {
  return (
    <SegmentedControl
      label="View"
      labelHidden
      value={view}
      onValueChange={onChange}
      options={[
        { value: 'board', label: 'Board' },
        { value: 'table', label: 'Table' },
      ]}
    />
  );
}

/**
 * The side panel's unsaved-changes guard over the page's own moves: `guarded(move)` runs `move` at once
 * while no form is dirty, otherwise after the user leaves. A query change made outside the page (a typed
 * URL, Back or Forward; the router asks only when the route path changes) while a form is dirty is put
 * back first, asked, and replayed on leave, so nothing changes while the question is open.
 * `route` is the router context's location (UI-NAV-ROUTE-032: only the router reads the browser hash).
 * @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-015
 */
function usePanelGuard(route, navigate) {
  const registry = useUnsavedChangesRegistry();
  const confirmLeave = useUnsavedChangesGuard();
  const accepted = useRef(route.hash);
  useLayoutEffect(() => {
    const prev = accepted.current;
    const next = route.hash;
    if (prev === next) return;
    if (!registry?.hasDirty()) {
      accepted.current = next;
      return;
    }
    navigate(prev, { replace: true });
    confirmLeave().then((leave) => {
      if (!leave) return;
      accepted.current = next;
      navigate(next, { replace: true });
    });
  }, [route.hash, registry, confirmLeave, navigate]);
  return (move) => (registry?.hasDirty() ? confirmLeave().then((leave) => leave && move()) : move());
}

function PipelineScreen({ boot }) {
  const { snapshot } = useShellBoot();
  const session = useSession();
  const role = session.user?.role;
  const noProgram = useNoProgram();
  const { location, navigate } = useRouter();
  const { state, requestQuery, update, mrnDropped } = useListUrlState();
  const tableCount = useEvaluationListCount();
  const [boardCount, setBoardCount] = useState(null);
  const [peekInSet, setPeekInSet] = useState(true);
  const [showNotice, setShowNotice] = useState(mrnDropped);
  // The action chosen from a card menu, for the side panel that opens on that card.
  const [chosen, setChosen] = useState(null);
  const guarded = usePanelGuard(location, navigate);
  const guardedUpdate = (patch) => guarded(() => update(patch));
  const view = pipelineViewFor(location.query, window.innerWidth);

  const header = (
    <PageHeader
      title="Pipeline"
      actions={
        noProgram ? null : (
          <div className="flex flex-wrap items-center gap-3">
            {role === 'ops_lead' ? (
              <Link to={TEAM_BOARD} {...buttonLinkProps({ variant: 'secondary', size: 32 })}>
                Team board
              </Link>
            ) : null}
            <ViewSwitch view={view} onChange={(next) => guardedUpdate({ view: next })} />
          </div>
        )
      }
    />
  );
  if (noProgram) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <NoProgramState />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {header}
      {showNotice ? (
        <Banner
          variant="info"
          actions={
            <Button variant="ghost" size={32} onClick={() => setShowNotice(false)}>
              Dismiss
            </Button>
          }
        >
          {MRN_NOTICE}
        </Banner>
      ) : null}
      <FilterBar
        filters={state.filters}
        onChange={(filters) => guardedUpdate({ filters })}
        resultCount={view === 'board' ? boardCount : tableCount}
        invalidParams={state.invalidParams}
        options={filterOptions(snapshot?.bootstrap)}
        actions={view === 'board' ? null : <DensityControl />}
      />
      {view === 'board' ? (
        <PipelineBoard
          boot={boot}
          role={role}
          requestQuery={requestQuery}
          lanes={state.lanes}
          peek={state.peek}
          onOpen={(id, { action } = {}) =>
            guarded(() => {
              setChosen(action ? { id, action } : null);
              update({ peek: id });
            })
          }
          onShowAll={(status, closedFromIso) =>
            guardedUpdate({
              view: 'table',
              filters: [
                ...state.filters.filter((f) => f.field !== 'status' && f.field !== 'closedFromIso'),
                { field: 'status', op: 'in', values: [status] },
                ...(closedFromIso
                  ? [
                      {
                        field: 'closedFromIso',
                        op: 'is',
                        values: [closedFromIso],
                      },
                    ]
                  : []),
              ],
            })
          }
          onCount={setBoardCount}
          onPeekInSet={setPeekInSet}
        />
      ) : (
        // A bulk result's Open opens the side panel with the single-record action preselected (G128).
        // @spec UI-WORK-BULK-022
        <EvaluationTable
          label="Pipeline"
          onBulkOpen={(id, { action } = {}) =>
            guarded(() => {
              setChosen(action ? { id, action } : null);
              update({ peek: id });
            })
          }
        />
      )}
      {state.peek ? (
        <PipelineSidePanel
          key={state.peek}
          evaluationId={state.peek}
          onClose={() => {
            setChosen(null);
            update({ peek: null });
          }}
          inFilteredSet={view !== 'board' || peekInSet}
          action={chosen?.id === state.peek ? chosen.action : undefined}
        />
      ) : null}
    </div>
  );
}

/** "SLA: 2 overdue, 1 due soon, 9 on track", ending "of the 50 shown" when the query reports more. */
function healthName(counts, loaded, total) {
  const parts = HEALTH_STATES.filter(({ state }) => counts[state] > 0).map(({ state, words }) => `${counts[state]} ${words}`);
  const name = `SLA: ${parts.join(', ')}`;
  return total > loaded ? `${name} of the ${loaded} shown` : name;
}

/**
 * The column health bar: the loaded cards stacked by live state.
 * @spec UI-WORK-BOARD-023, UI-WORK-BOARD-024, UI-WORK-BOARD-025, UI-WORK-BOARD-026, DATA-BUILD-021
 */
function HealthBar({ cards, total }) {
  if (cards.length === 0) return null;
  const counts = { overdue: 0, due_soon: 0, on_track: 0, not_started: 0 };
  for (const card of cards) counts[healthStateOf(card)] += 1;
  return (
    <div
      role="img"
      aria-label={healthName(counts, cards.length, total)}
      data-slot="column-health"
      className="flex h-1 w-full overflow-hidden rounded-full"
    >
      {HEALTH_STATES.map(({ state, fill }) =>
        counts[state] > 0 ? (
          <span key={state} data-slot="health-segment" data-state={state} className={cn('h-full', fill)} style={{ flexGrow: counts[state] }} />
        ) : null,
      )}
    </div>
  );
}

/**
 * The card's actions in the reader's `allowedActions` whose panel or dialog the side panel hosts, as two
 * groups: the decision-panel actions in `allowedActions` order (the order of the hosted panel's cards), then the
 * More actions in hosted order; none for a Program Director. Bulk keys are never hosted, so they never appear.
 * Reassign stage owner is listed only while `allowedActions` holds `reassignSlaOwner` (the card menu half of SLA-UI-005).
 * @spec UI-WORK-CARD-011, SLA-UI-005
 */
function hostedActionsOf(card, role) {
  if (role === 'program_director') return { decisions: NONE, more: NONE };
  const listed = (card.allowedActions ?? NONE).map((entry) => (typeof entry === 'string' ? entry : entry?.action));
  const keys = new Set(listed);
  return { decisions: [...new Set(listed)].filter((key) => DECISION_ACTIONS_HOSTED.includes(key)), more: PIPELINE_ACTIONS_HOSTED.filter((key) => keys.has(key)) };
}

/**
 * The card actions button and its menu: the hosted decisions first, then the hosted More actions under
 * "More actions". Choosing a decision opens the side panel with it preselected in the hosted decision
 * panel, a More actions entry with its dialog; the panel takes focus, so the menu does not return it.
 * @spec UI-WORK-CARD-005, UI-WORK-CARD-006, UI-WORK-CARD-007, UI-WORK-KEY-007, EVAL-ACTIONS-008, EVAL-ACTIONS-012, UI-PAGE-MODE-017
 */
function CardActions({ id, actions, tabbable, open, onOpenChange, onOpen }) {
  const chosen = useRef(false);
  const item = (action) => (
    <DropdownMenuItem
      key={action}
      onSelect={() => {
        chosen.current = true;
        onOpen(id, { action });
      }}
    >
      {label(ACTION_LABELS, action)}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <IconButton aria-label={`Actions for ${id}`} size={32} tabIndex={tabbable ? 0 : -1} className="absolute top-1.5 right-1.5">
          <Ellipsis aria-hidden="true" focusable="false" className="size-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={(event) => {
          if (chosen.current) event.preventDefault();
          chosen.current = false;
        }}
      >
        {actions.decisions.length > 0 ? <DropdownMenuGroup>{actions.decisions.map(item)}</DropdownMenuGroup> : null}
        {actions.decisions.length > 0 && actions.more.length > 0 ? <DropdownMenuSeparator /> : null}
        {actions.more.length > 0 ? (
          <DropdownMenuGroup>
            <DropdownMenuLabel>More actions</DropdownMenuLabel>
            {actions.more.map(item)}
          </DropdownMenuGroup>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One card: the 4 px live-state edge, the ID link, the summary and the SLA chip with its meter.
 * @spec UI-WORK-CARD-001, UI-WORK-CARD-002, UI-WORK-CARD-003, UI-WORK-CARD-004, UI-WORK-CARD-008, UI-WORK-CARD-009, UI-WORK-CARD-010
 * @spec UI-WORK-BOARD-017, UI-WORK-BOARD-018, UI-DS-STYLE-012, EVAL-COACH-006, UI-WORK-CARD-005, UI-WORK-KEY-002, UI-WORK-KEY-008, UI-WORK-TABLE-044
 * @spec UI-WORK-CARD-012, UI-WORK-CARD-013
 */
function BoardCard({ card, now, context, role, tabbable, onFocus, onOpen }) {
  const draft = card.status === 'draft';
  const careNavigatorName = context.careNavigators.find((cn) => cn.id === card.careNavigatorId)?.name ?? card.careNavigatorNameSnapshot;
  const qasName = formatUserName(context.users, card.assignedQasUserId);
  const actions = hostedActionsOf(card, role);
  const hasActions = actions.decisions.length + actions.more.length > 0;
  const [menuOpen, setMenuOpen] = useState(false);
  // A link inside a button is nested interactive content, so the ID link and the actions button sit beside
  // the card button in the same list item, laid over the row the button reserves for them. The link is no
  // Tab stop (Shift+Enter on the card is its keyboard path); the actions button follows its card in Tab
  // order while that card is the column's active one, so Tab then leaves for the next column.
  return (
    <div className="relative">
      <div
        role="button"
        tabIndex={tabbable ? 0 : -1}
        data-slot="board-card"
        data-evaluation-id={card.id}
        onFocus={onFocus}
        onClick={() => onOpen(card.id)}
        onKeyDown={(event) => {
          if (event.key !== 'F10' || !event.shiftKey || !hasActions) return;
          event.preventDefault();
          event.stopPropagation();
          setMenuOpen(true);
        }}
        className="relative flex cursor-pointer flex-col gap-2 overflow-hidden rounded-md border border-border bg-surface py-3 pr-3 pl-4 text-sm hover:shadow-e1 focus-visible:ring-2 focus-visible:ring-(--focus-ring) focus-visible:outline-none"
      >
        <span
          aria-hidden="true"
          data-slot="card-edge"
          data-tone={toneOf(card.liveState)}
          className={cn('absolute inset-y-0 left-0 w-1', EDGE_TONES[toneOf(card.liveState)])}
        />
        <span className="sr-only font-mono">{card.id}</span>
        <span aria-hidden="true" className="invisible self-start font-mono font-medium">
          {card.id}
        </span>
        {draft ? (
          <>
            <span>{qasName}</span>
            <SlaChip attempt={card.activeAttempt} now={now} variant="meter" tabIndex={-1} className="max-w-full self-start whitespace-normal" />
            <span className="text-xs text-muted">
              Created <DateTime iso={card.createdAtIso} timeZone={evaluationZone(card, context.bootstrap)} variant="compact" now={now} />
            </span>
          </>
        ) : (
          <>
            <span className="text-muted">{[careNavigatorName, card.programCode ? programLabel(card.programCode, context.programs) : null].filter(Boolean).join(' · ')}</span>
            <span className="flex flex-wrap items-center gap-2">
              <ClassificationBadge classification={card.scoreClassification} score={card.score} />
              <Score value={card.score} />
              {(card.flags ?? NONE).map((flag) => (
                <FlagTag key={flag.code} code={flag.code} kind={flag.kind} />
              ))}
            </span>
            {card.activeAttempt ? (
              <SlaChip attempt={card.activeAttempt} now={now} variant="meter" tabIndex={-1} className="max-w-full self-start whitespace-normal" />
            ) : (
              <span className="text-xs text-muted">No open stage</span>
            )}
            {card.coachingDraftSavedAtIso ? <span className="text-xs text-muted">{label(WORK_VERB_LABELS, 'coaching_draft_in_progress')}</span> : null}
            {card.activeAttempt ? <span className="text-xs text-muted">Owner: {ownerOf(card.activeAttempt, context.users).text}</span> : null}
          </>
        )}
      </div>
      {/* 24 px tall (WCAG 2.2 SC 2.5.8), its text still on the card's first row. */}
      <EntityLink type="evaluation" id={card.id} tabIndex={-1} className="absolute top-2.5 left-4 inline-flex min-h-6 items-center font-medium" />
      {hasActions ? (
        <CardActions id={card.id} actions={actions} tabbable={tabbable} open={menuOpen} onOpenChange={setMenuOpen} onOpen={onOpen} />
      ) : null}
    </div>
  );
}

function CardList({ column, cards, now, context, role, activeId, onFocusCard, onOpen }) {
  const shown = cards.slice(0, CARD_CAP);
  const active = shown.some((card) => card.id === activeId) ? activeId : shown[0]?.id;
  return (
    <ul role="list" aria-label={column.label} data-board-list={column.status} className="flex flex-col gap-2">
      {shown.map((card) => (
        <li key={card.id}>
          <BoardCard card={card} now={now} context={context} role={role} tabbable={card.id === active} onFocus={() => onFocusCard(card.id)} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** Arrow keys move between cards; Enter opens the side panel, Shift+Enter the full record. */
function moveFocus(event, { onOpen, navigate }) {
  const card = event.target;
  if (!(card instanceof Element) || card.getAttribute('data-slot') !== 'board-card') return;
  const id = card.getAttribute('data-evaluation-id');
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (event.key === 'Enter' && event.shiftKey) navigate(routeFor({ type: 'evaluation', id }));
    else onOpen(id);
    return;
  }
  const list = card.closest('[data-board-list]');
  const cardsIn = (el) => [...el.querySelectorAll('[data-slot="board-card"]')];
  const items = cardsIn(list);
  const at = items.indexOf(card);
  let target = null;
  if (event.key === 'ArrowDown') target = items[at + 1];
  else if (event.key === 'ArrowUp') target = items[at - 1];
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const lists = [...list.closest('[data-board-row]').querySelectorAll('[data-board-list]')];
    const step = event.key === 'ArrowRight' ? 1 : -1;
    for (let i = lists.indexOf(list) + step; i >= 0 && i < lists.length; i += step) {
      const next = cardsIn(lists[i]);
      if (next.length > 0) {
        target = next[Math.min(at, next.length - 1)];
        break;
      }
    }
  }
  if (target) {
    event.preventDefault();
    target.focus();
  }
}

/** The 48 px edge fades of the board's scroll region, by the edges columns run past. */
const FADE_MASKS = Object.freeze({
  left: '[mask-image:linear-gradient(to_right,transparent,black_48px)]',
  right: '[mask-image:linear-gradient(to_left,transparent,black_48px)]',
  both: '[mask-image:linear-gradient(to_right,transparent,black_48px,black_calc(100%-48px),transparent)]',
});

/** Which edges of a scroll region have content past them: 'left', 'right', 'both' or null. */
function fadeOf(region) {
  if (!region) return null;
  const left = region.scrollLeft > 1;
  const right = region.scrollLeft + region.clientWidth < region.scrollWidth - 1;
  if (left && right) return 'both';
  return left ? 'left' : right ? 'right' : null;
}

/**
 * The board's horizontal scroll region, fading each edge that columns run past.
 * @spec UI-WORK-BOARD-029
 */
function BoardScroller({ children, onKeyDown }) {
  const ref = useRef(null);
  const [fade, setFade] = useState(null);
  const update = () => setFade(fadeOf(ref.current));
  useLayoutEffect(() => {
    update();
    if (typeof ResizeObserver === 'undefined' || !ref.current) return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(ref.current);
    if (ref.current.firstElementChild) observer.observe(ref.current.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      data-slot="pipeline-board"
      data-fade={fade ?? undefined}
      className={cn('max-w-full overflow-x-auto pb-2 max-lg:snap-x max-lg:snap-mandatory', fade ? FADE_MASKS[fade] : null)}
      onScroll={update}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

const overdueCount = (cards) => cards.filter((card) => card.liveState === 'overdue' || card.liveState === 'overdue_follow_up').length;

/** A column or lane header's count and, when any card is overdue, its overdue chip. */
function CountAndOverdue({ count, overdue }) {
  return (
    <>
      {/* Spaces keep the label, count and chip separate words in the header's text. */}
      <span className="text-sm font-normal tabular-nums text-muted">{` ${count} `}</span>
      {overdue > 0 ? (
        <span className="rounded-md bg-status-danger-bg px-2 text-xs leading-5 font-medium text-status-danger-fg">{`${overdue} overdue`}</span>
      ) : null}
    </>
  );
}

/**
 * The board: one list request per column, the column states, the cards in
 * My Work order, the health bars, swimlanes and the keyboard.
 * @spec UI-WORK-BOARD-002, UI-WORK-BOARD-003, UI-WORK-BOARD-004, UI-WORK-BOARD-005, UI-WORK-BOARD-006, UI-WORK-BOARD-007, UI-WORK-BOARD-008
 * @spec UI-WORK-BOARD-009, UI-WORK-BOARD-010, UI-WORK-BOARD-011, UI-WORK-BOARD-012, UI-WORK-BOARD-013, UI-WORK-BOARD-014, UI-WORK-BOARD-015
 * @spec UI-WORK-BOARD-016, UI-WORK-BOARD-019, UI-WORK-BOARD-022, UI-WORK-BOARD-029, SLA-LIVE-007, SLA-LIVE-008
 * @spec UI-WORK-STATE-011, UI-WORK-STATE-012, UI-WORK-STATE-013, UI-WORK-STATE-014, UI-WORK-BOARD-027, UI-WORK-BOARD-028
 * @spec UI-WORK-LANE-001, UI-WORK-LANE-002, UI-WORK-LANE-003, UI-WORK-LANE-004
 * @spec UI-WORK-KEY-001, UI-WORK-KEY-002, UI-WORK-KEY-003, UI-WORK-KEY-004, UI-WORK-KEY-005, UI-WORK-KEY-006, UI-WORK-PANEL-010
 */
export function PipelineBoard({ boot, role, requestQuery, lanes, peek, onOpen, onShowAll, onCount, onPeekInSet }) {
  const { snapshot } = useShellBoot();
  const { navigate } = useRouter();
  const cache = boot.cache;
  const bootstrap = snapshot?.bootstrap;
  const context = {
    users: bootstrap?.users ?? NONE,
    careNavigators: bootstrap?.careNavigators ?? NONE,
    programs: bootstrap?.programs ?? NONE,
    bootstrap,
    timeZone: displayTimeZone({}, bootstrap) ?? undefined,
  };
  const [expanded, setExpanded] = useState({ draft: false, closed: false });
  const [activeByList, setActiveByList] = useState({});

  // The active filters without paging or status; a status filter narrows the columns shown.
  const { cursor, limit, status: statusFilter, ...filters } = requestQuery;
  const filterKey = buildQuery(filters);
  const wanted = statusFilter ? statusFilter.split(',') : null;
  // The Closed window is fixed when the filters are (re)applied, so the passing minutes never change its query;
  // it moves again when the first heartbeat (or a clock correction) shifts the server offset by more than a minute.
  const offsetMs = snapshot?.liveStatus?.serverOffsetMs ?? 0;
  const closedFrom = useRef({ key: null, offsetMs: 0, iso: null });
  if (closedFrom.current.key !== filterKey || Math.abs(closedFrom.current.offsetMs - offsetMs) > 60_000) {
    closedFrom.current = {
      key: filterKey,
      offsetMs,
      iso: new Date(serverNowMs({ serverOffsetMs: offsetMs }) - 7 * DAY_MS).toISOString(),
    };
  }
  const closedFromIso = closedFrom.current.iso;

  const shownColumn = (column) => (column.status !== 'draft' || DRAFT_ROLES.has(role)) && (!wanted || wanted.includes(column.status));
  const keyOf = (column) =>
    shownColumn(column)
      ? `${LIST_PATH}${buildQuery({ ...filters, status: column.status, limit: String(CARD_CAP), ...(column.status === 'closed' ? { closedFromIso } : {}) })}`
      : null;
  // One query per possible column, always in the same order (hooks).
  const views = COLUMNS.map((column) => {
    const key = keyOf(column);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- COLUMNS is fixed, so the hook order never changes
    return { column, key, view: useColumnQuery(cache, key) };
  });
  const visible = views.filter((entry) => entry.key !== null);

  const keys = useRef([]);
  keys.current = visible.map((entry) => entry.key);
  // A change to any evaluation re-reads every column in the background: a server-filtered column cannot tell which records enter it.
  // This re-read is also how a card moves to its new column after a side panel action succeeds.
  // @spec UI-WORK-PANEL-017
  useEffect(
    () =>
      boot.onLiveEvent((type, payload) => {
        if (type !== 'change' || !(payload?.changes ?? NONE).some((ref) => ref.collection === 'evaluations')) return;
        for (const key of keys.current) boot.cache.fetchQuery(key, { fresh: true, background: true }).catch(() => {});
      }),
    [boot],
  );

  const loadedRows = visible.flatMap(({ view }) => view.data ?? NONE);
  const now = useServerNow(
    loadedRows.flatMap((row) => (row.activeAttempt ? [row.activeAttempt.dueSoonAtIso, row.activeAttempt.deadlineIso, row.activeAttempt.followUpAtIso] : NONE)),
  );

  // Cards in My Work order at `now`, each carrying its live state.
  const columns = visible.map(({ column, key, view }) => {
    const items = (view.data ?? NONE).map((row) => ({
      ...row,
      key: row.id,
      sla: row.activeAttempt ?? null,
      waiting: false,
    }));
    const cards = groupWorkItems(items, now).flatMap((group) => group.items);
    return {
      column,
      key,
      view,
      cards,
      total: view.meta?.total ?? cards.length,
      open: !column.collapsible || expanded[column.status],
    };
  });

  const total = visible.every(({ view }) => view.data !== undefined) ? columns.reduce((sum, c) => sum + c.total, 0) : null;
  useEffect(() => onCount?.(total), [total, onCount]);

  // The peeked record "leaves the filtered set" only once it was in it under these filters.
  const membership = useRef({ key: null, seen: false });
  if (membership.current.key !== `${filterKey}|${wanted}|${peek}`) membership.current = { key: `${filterKey}|${wanted}|${peek}`, seen: false };
  const inSet = Boolean(peek) && loadedRows.some((row) => row.id === peek);
  if (inSet) membership.current.seen = true;
  const peekInSet = inSet || !membership.current.seen;
  useEffect(() => onPeekInSet?.(peekInSet), [peekInSet, onPeekInSet]);

  const laneMode = lanes === 'program' || lanes === 'owner' ? lanes : null;
  const laneOf = (card) => {
    if (laneMode === 'program') {
      return {
        key: `program:${card.programCode}`,
        text: programLabel(card.programCode, bootstrap?.programs),
      };
    }
    return ownerOf(card.activeAttempt, context.users);
  };
  const laneList = [];
  if (laneMode) {
    const seen = new Map();
    for (const { cards, open } of columns) {
      if (!open) continue;
      for (const card of cards.slice(0, CARD_CAP)) {
        const lane = laneOf(card);
        if (!seen.has(lane.key)) seen.set(lane.key, lane);
      }
    }
    laneList.push(...[...seen.values()].sort((a, b) => a.text.localeCompare(b.text)));
  }

  const listProps = (listKey) => ({
    now,
    context,
    role,
    onOpen,
    activeId: activeByList[listKey],
    onFocusCard: (id) => setActiveByList((held) => (held[listKey] === id ? held : { ...held, [listKey]: id })),
  });
  const columnClass = (open) => cn('flex shrink-0 snap-start flex-col gap-2', open ? 'w-72' : 'w-56');

  return (
    <BoardScroller onKeyDown={(event) => moveFocus(event, { onOpen, navigate })}>
      <div className="flex w-max min-w-full flex-col gap-6">
        <div data-board-row="columns" className="flex items-start gap-3">
          {columns.map(({ column, key, view, cards, total: count, open }) => {
            const loaded = view.data !== undefined;
            const failed = view.status.state === 'failed';
            const pending = !loaded && !failed;
            const overdue = overdueCount(cards);
            const headingId = `board-column-${column.status}`;
            return (
              <section
                key={column.status}
                data-slot="board-column"
                data-status={column.status}
                aria-labelledby={headingId}
                className={cn(columnClass(open), 'rounded-lg bg-bg p-2')}
              >
                <div data-slot="board-column-header" className="flex flex-col gap-1 px-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 id={headingId} className="text-sm font-semibold">
                      {column.collapsible ? (
                        <Button
                          variant="ghost"
                          size={32}
                          aria-expanded={open}
                          onClick={() =>
                            setExpanded((held) => ({
                              ...held,
                              [column.status]: !held[column.status],
                            }))
                          }
                          className="gap-1 rounded-sm px-0 text-sm font-semibold text-text hover:bg-transparent hover:text-brand"
                        >
                          {column.label}
                          {open ? <ChevronDown aria-hidden="true" className="size-4" /> : <ChevronRight aria-hidden="true" className="size-4" />}
                        </Button>
                      ) : (
                        column.label
                      )}
                    </h2>
                    {loaded ? <CountAndOverdue count={count} overdue={overdue} /> : null}
                  </div>
                  {loaded && failed ? (
                    <span role="status" className="text-xs text-status-warning-fg">
                      Not up to date since{' '}
                      {formatDateTime(view.status.lastLoadedAtIso, {
                        timeZone: context.timeZone,
                      })}
                    </span>
                  ) : null}
                </div>
                {column.status !== 'closed' ? <HealthBar cards={cards} total={count} /> : null}
                {!loaded && failed ? (
                  // @spec UI-DS-A11Y-022
                  <div role="alert" className="flex flex-col items-start gap-2 px-1 text-sm">
                    <span>{view.status.lastFailure?.message ?? 'This column could not be loaded.'}</span>
                    <Button variant="secondary" size={32} onClick={() => cache.fetchQuery(key, { fresh: true }).catch(() => {})}>
                      Retry
                    </Button>
                  </div>
                ) : null}
                {pending ? (
                  <div className="flex flex-col gap-2">
                    {[0, 1, 2].map((n) => (
                      <Fragment key={n}>{pending ? <Skeleton className="h-24" /> : null}</Fragment>
                    ))}
                  </div>
                ) : null}
                {loaded && open && cards.length === 0 ? <p className="px-1 text-sm text-muted">No evaluations</p> : null}
                {loaded && open && !laneMode && cards.length > 0 ? <CardList column={column} cards={cards} {...listProps(column.status)} /> : null}
                {loaded && open && count > Math.min(cards.length, CARD_CAP) ? (
                  <Button
                    variant="link"
                    size={32}
                    className="self-start"
                    onClick={() => onShowAll(column.status, column.status === 'closed' ? closedFromIso : null)}
                  >
                    {`Show all ${count} in table`}
                  </Button>
                ) : null}
              </section>
            );
          })}
        </div>
        {laneList.map((lane) => {
          const perColumn = columns.map(({ column, cards, open }) => ({
            column,
            open,
            cards: open ? cards.slice(0, CARD_CAP).filter((card) => laneOf(card).key === lane.key) : [],
          }));
          const laneCards = perColumn.flatMap((c) => c.cards);
          // @spec UI-WORK-LANE-006
          return (
            <section key={lane.key} data-slot="board-lane" aria-label={lane.text} data-board-row={lane.key} className="flex flex-col gap-2">
              <h3 className="flex flex-wrap items-center gap-2 px-3 text-sm font-semibold">
                {lane.text}
                <CountAndOverdue count={laneCards.length} overdue={overdueCount(laneCards)} />
              </h3>
              <div className="flex items-start gap-3">
                {perColumn.map(({ column, cards, open }) => (
                  // px-2 puts the lane's cards on the column's grid, under its header and health bar.
                  <div key={column.status} className={cn(columnClass(open), 'px-2')}>
                    {open ? <CardList column={column} cards={cards} {...listProps(`${lane.key}|${column.status}`)} /> : null}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </BoardScroller>
  );
}
