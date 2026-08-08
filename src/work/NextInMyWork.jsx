// The Next in My Work prompt (work-queues design, Next in My Work: Source,
// Prompt, Shortcut, Hosts). A host mounts it after an action's 2xx response
// (the evaluation page's post-action notice slot; never the pipeline side
// panel). It runs one fresh myWork read, which replaces the cached My Work
// entry, and suggests the first row My Work would show for that response at
// server-adjusted now, skipping waiting items and the record just acted on.
//
//   NextInMyWork({ excludeEntityId, className })
//
// @spec UI-WORK-NEXT-016 (hosted by the evaluation page only; PipelineSidePanel never imports it)
import { useCallback, useEffect, useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { serverNowMs } from '../data/status.js';
import { useShortcutsEnabled } from '../shell/preferences.js';
import { Link, useRouter } from '../shell/router.jsx';
import { canOpenRoute, routeById, routeFor } from '../shell/routes.js';
import { isPageShortcutTarget } from '../shell/shortcuts.js';
import { Button, buttonLinkProps } from '../ui/Button.jsx';
import { cn } from '../ui/cn.js';
import { Kbd } from '../ui/Kbd.jsx';
import { label, WORK_VERB_LABELS } from '../ui/labels.js';
import { SlaChip } from '../ui/SlaChip.jsx';
import { useServerNow } from './useServerNow.js';
import { nextWorkItem } from './workGroups.js';

const QUERY = 'myWork';
const DEBOUNCE_MS = 500;
const LOADING_TEXT = 'Finding your next item';
const EMPTY_TEXT = 'Nothing else needs you right now.';
const FAILED_TEXT = 'Your next item could not be loaded.';
const NO_BOUNDARIES = Object.freeze([]);

const suggestionText = (item) => `Next in My Work: ${label(WORK_VERB_LABELS, item.verb)} ${item.title}`;

/**
 * The prompt's read: `{ state: 'loading' | 'item' | 'empty' | 'failed', item }`,
 * from a fresh myWork read (the cache replaces its entry on success), and
 * `load(background)`. The suggestion is chosen once per response, at the
 * server-adjusted now of its arrival.
 * @spec UI-WORK-NEXT-001, UI-WORK-NEXT-002, UI-WORK-NEXT-003, UI-WORK-NEXT-011, DATA-BUILD-022
 */
function useNextRead(boot, excludeEntityId) {
  const [result, setResult] = useState({ state: 'loading', item: null });
  const latest = useRef(0);
  const load = useCallback(
    (background = false) => {
      const ticket = ++latest.current;
      if (!background) setResult({ state: 'loading', item: null });
      boot.cache.fetchQuery(QUERY, { fresh: true, background }).then(
        (body) => {
          if (ticket !== latest.current) return;
          const now = new Date(serverNowMs(boot.getSnapshot()?.liveStatus ?? {})).toISOString();
          const item = nextWorkItem(body?.data?.items ?? [], now, { excludeEntityId });
          setResult(item ? { state: 'item', item } : { state: 'empty', item: null });
        },
        () => {
          // Never a suggestion from the cached list: a failed read shows the failure only.
          if (ticket === latest.current) setResult({ state: 'failed', item: null });
        },
      );
    },
    [boot, excludeEntityId],
  );
  useEffect(() => {
    load();
    return () => {
      latest.current += 1; // a late answer after unmount is ignored
    };
  }, [load]);
  return { result, load };
}

/**
 * A change ref for the suggested record reads again 500 ms later; refs inside
 * the window share that one read.
 * @spec UI-WORK-NEXT-012
 */
function useSuggestionRefresh(boot, entityId, reload) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (!entityId || typeof boot.onLiveEvent !== 'function') return undefined;
    let timer = null;
    const unsubscribe = boot.onLiveEvent((type, payload) => {
      if (type !== 'change' || timer !== null) return;
      if (!(payload?.changes ?? []).some((ref) => ref?.id === entityId)) return;
      timer = setTimeout(() => {
        timer = null;
        reloadRef.current(true);
      }, DEBOUNCE_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [boot, entityId]);
}

/**
 * N opens the suggested item while shortcuts are on and the key event's target
 * is a page-level shortcut target.
 * @spec UI-WORK-NEXT-013, UI-NAV-KEY-002, UI-DS-A11Y-011
 */
function useNextShortcut(enabled, open) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!enabled) return undefined;
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.key?.toLowerCase() !== 'n') return;
      if (!isPageShortcutTarget(event.target)) return;
      event.preventDefault();
      openRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}

/**
 * @spec UI-WORK-NEXT-001, UI-WORK-NEXT-005, UI-WORK-NEXT-006, UI-WORK-NEXT-007, UI-WORK-NEXT-008, UI-WORK-NEXT-009
 * @spec UI-WORK-NEXT-010, UI-WORK-NEXT-011, UI-WORK-NEXT-014, UI-WORK-NEXT-015, UI-WORK-NEXT-017
 */
export function NextInMyWork({ excludeEntityId = null, className, onDismiss = null }) {
  const { boot, capabilities } = useSession();
  if (!boot?.cache) return null;
  return <NextPrompt boot={boot} capabilities={capabilities} excludeEntityId={excludeEntityId} className={className} onDismiss={onDismiss} />;
}

function NextPrompt({ boot, capabilities, excludeEntityId, className, onDismiss }) {
  const { navigate } = useRouter();
  const [shortcutsOn] = useShortcutsEnabled();
  const { result, load } = useNextRead(boot, excludeEntityId);
  const item = result.state === 'item' ? result.item : null;
  const sla = item?.sla ?? null;
  const now = useServerNow(sla ? [sla.dueSoonAtIso, sla.deadlineIso, sla.followUpAtIso] : NO_BOUNDARIES);
  const href = item ? routeFor(item.entity) : null;
  // Through the router's navigate, so the unsaved-changes guard runs first; the page never navigates on its own.
  const openItem = () => {
    if (href) navigate(href);
  };
  useSuggestionRefresh(boot, item?.entity?.id ?? null, load);
  useNextShortcut(shortcutsOn && Boolean(href), openItem);
  const canAuthor = canOpenRoute(routeById('evaluations.new'), capabilities);

  let announcement = '';
  if (result.state === 'item') announcement = suggestionText(item);
  else if (result.state === 'empty') announcement = EMPTY_TEXT;
  else if (result.state === 'failed') announcement = FAILED_TEXT;

  const goToMyWork = (
    <Link to="#/work" className="text-sm font-medium text-brand underline underline-offset-4 hover:decoration-2">
      Go to My Work
    </Link>
  );
  // A host that can clear the prompt (the evaluation page's post-action slot) puts Dismiss in the card's action row.
  const dismiss = onDismiss ? (
    <Button variant="ghost" size={32} onClick={onDismiss}>
      Dismiss
    </Button>
  ) : null;

  return (
    <section aria-label="Next in My Work" className={cn('flex flex-col gap-3 rounded-md border border-border bg-surface px-4 py-3', className)}>
      {/* One polite announcement per result: its text changes only when the result does. The visible copy of the
          result is aria-hidden, so a screen reader in browse mode reads it once (UI-WORK-NEXT-015). */}
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
      {result.state === 'loading' ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="text-sm text-muted">{LOADING_TEXT}</p>
          {dismiss}
        </div>
      ) : null}
      {item ? (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p aria-hidden="true" className="text-sm font-semibold">
              {suggestionText(item)}
            </p>
            {sla ? <SlaChip attempt={sla} now={now} variant="meter" /> : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="inline-flex items-center gap-2">
              <Link to={href} aria-keyshortcuts={shortcutsOn ? 'N' : undefined} {...buttonLinkProps({ variant: 'primary' })}>
                {`Open ${item.title}`}
              </Link>
              {shortcutsOn ? <Kbd aria-hidden="true">N</Kbd> : null}
            </span>
            {goToMyWork}
            {dismiss}
          </div>
        </>
      ) : null}
      {result.state === 'empty' ? (
        <>
          <p aria-hidden="true" className="text-sm font-semibold">
            {EMPTY_TEXT}
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {canAuthor ? (
              <Link to="#/evaluations/new" {...buttonLinkProps({ variant: 'secondary' })}>
                Start a new evaluation
              </Link>
            ) : null}
            {goToMyWork}
            {dismiss}
          </div>
        </>
      ) : null}
      {result.state === 'failed' ? (
        <>
          <p aria-hidden="true" className="text-sm font-semibold">
            {FAILED_TEXT}
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button variant="secondary" size={32} onClick={() => load()}>
              Retry
            </Button>
            {goToMyWork}
            {dismiss}
          </div>
        </>
      ) : null}
    </section>
  );
}
