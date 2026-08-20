// The top-bar save-status indicator (shell-and-navigation design, Save Status
// and Live Status): DATA's saveStatus as "All changes saved", "Saving",
// "Saved {time}" for 4 seconds, a warning "Needs review" and a danger "Not
// saved", the last two opening a popover of their intents. Below 640 px the
// icon stands alone and the label is for screen readers, so the top bar fits
// 390 px. One polite region speaks saving, saved and needs review, and "All
// changes saved" on the return from failed or needs review (never on the
// timed return from saved); a change to failed is spoken assertively once.
// While a registered form is dirty, idle reads "Unsaved changes" instead.
// Outside the booted app it renders nothing.
import { Check, CircleAlert, CircleDot, Copy, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSession } from '../app/session.jsx';
import { serverNowMs } from '../data/status.js';
import { Button } from '../ui/Button.jsx';
import { cn } from '../ui/cn.js';
import { DateTime } from '../ui/DateTime.jsx';
import { displayTimeZone } from '../ui/format.js';
import { ACTION_LABELS, label, REPORT_DEFINITION_ACTION_LABELS } from '../ui/labels.js';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover.jsx';
import { Spinner } from '../ui/Spinner.jsx';
import { useShellBoot } from './NotificationBell.jsx';
import { Link } from './router.jsx';
import { routeFor } from './routes.js';
import { useAnyFormDirty } from './unsavedChanges.jsx';

const SAVED_SHOWN_MS = 4000;
const RELATIVE_REFRESH_MS = 30_000;
const NOT_SAVED = 'Not saved';
const NOT_REACHED = 'Not saved: Groundline could not be reached';
// No usable answer (a network failure, or a timeout: no response or a stalled body). The network copy shows
// only while every failed intent is one of these; any failure the server answered reads plain "Not saved".
const UNREACHED_CODES = new Set(['NETWORK_ERROR', 'REQUEST_TIMEOUT']);
// DATA's entityRef names a collection; routeFor takes the entity type.
const ENTITY_TYPES = Object.freeze({ evaluations: 'evaluation', reportDefinitions: 'report_definition' });
// A create is the first save of a draft: it reads as "Save draft".
const LABEL_KEYS = Object.freeze({ create: 'update' });

/**
 * An intent's action label: a report definition's from its own map, every
 * other record's from ACTION_LABELS.
 * @spec UI-NAV-SAVE-019, UI-DS-LABEL-062
 */
function actionLabel(entry, role) {
  if (entry.entityRef?.collection === 'reportDefinitions') return label(REPORT_DEFINITION_ACTION_LABELS, entry.action);
  return label(ACTION_LABELS, LABEL_KEYS[entry.action] ?? entry.action, { role });
}

/** The route of an intent's record, or null (a create not yet given an ID). */
function recordHash(entityRef) {
  if (!entityRef) return null;
  return routeFor(entityRef.type ? entityRef : { type: ENTITY_TYPES[entityRef.collection], id: entityRef.id });
}

/** Re-renders every `ms` milliseconds; no timer while `ms` is null. */
function useTick(ms) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (ms === null) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/** The request ID in monospace with a Copy control (UI-PAGE-ERR-047). */
function RequestId({ requestId }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await globalThis.navigator?.clipboard?.writeText(requestId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-caption text-muted">
      Request ID <span className="font-mono text-text">{requestId}</span>
      <Button variant="ghost" size={32} onClick={copy} aria-label="Copy request ID">
        <Copy aria-hidden="true" focusable="false" className="size-4" />
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </span>
  );
}

/** One conflicted or failed intent in the popover. */
function IntentEntry({ intentKey, entry, role, boot, onNavigate }) {
  const hash = recordHash(entry.entityRef);
  const id = entry.entityRef?.id;
  const failed = entry.state === 'failed';
  return (
    <li className="flex flex-col gap-1 border-t border-border pt-3 first:border-t-0 first:pt-0">
      <span className="font-medium text-text">{actionLabel(entry, role)}</span>
      {hash ? (
        <Link
          to={hash}
          onClick={() => {
            onNavigate();
            // A mounted owning form opens its own conflict view; otherwise the record route shows its changed notice (G61).
            if (entry.state === 'conflict') boot.intents.review?.(intentKey);
          }}
          className="w-fit font-mono text-brand underline underline-offset-4 hover:decoration-2">
          {id}
        </Link>
      ) : (
        <span className="text-muted">{entry.entityRef?.collection === 'reportDefinitions' ? 'New report' : 'New evaluation'}</span>
      )}
      {failed && entry.message ? <span className="text-text">{entry.message}</span> : null}
      {failed && entry.requestId ? <RequestId requestId={entry.requestId} /> : null}
      {failed ? (
        <span className="flex gap-2 pt-1">
          {entry.retryable ? (
            <Button variant="secondary" size={32} onClick={() => boot.intents.retry(intentKey).promise?.catch?.(() => {})}>
              Retry
            </Button>
          ) : null}
          <Button variant="ghost" size={32} onClick={() => boot.intents.discard(intentKey)}>
            Discard
          </Button>
        </span>
      ) : null}
    </li>
  );
}

/**
 * The indicator's look per presentation: icon, label and token colours. The
 * idle label shows from 1536 px only, so the breadcrumb keeps its room; every
 * other label shows from 640 px (UI-NAV-SAVE-017).
 */
function Indicator({ presentation, text }) {
  const icon = {
    saving: <Spinner />,
    saved: <Check aria-hidden="true" focusable="false" className="size-4 shrink-0" />,
    idle: <Check aria-hidden="true" focusable="false" className="size-4 shrink-0" />,
    dirty: <CircleDot aria-hidden="true" focusable="false" className="size-4 shrink-0" />,
    conflict: <TriangleAlert aria-hidden="true" focusable="false" className="size-4 shrink-0" />,
    failed: <CircleAlert aria-hidden="true" focusable="false" className="size-4 shrink-0" />,
  }[presentation];
  return (
    <>
      {icon}
      <span className={presentation === 'idle' ? 'sr-only 2xl:not-sr-only' : 'sr-only sm:not-sr-only'}>{text}</span>
    </>
  );
}

/**
 * @spec UI-NAV-SAVE-001, UI-NAV-SAVE-002, UI-NAV-SAVE-003, UI-NAV-SAVE-004, UI-NAV-SAVE-005, UI-NAV-SAVE-006
 * @spec UI-NAV-SAVE-007, UI-NAV-SAVE-008, UI-NAV-SAVE-009, UI-NAV-SAVE-010, UI-NAV-SAVE-011, UI-NAV-SAVE-012
 * @spec UI-NAV-SAVE-013, UI-NAV-SAVE-014, UI-NAV-SAVE-015, UI-NAV-SAVE-016, UI-NAV-LIVE-007, UI-NAV-LIVE-008
 * @spec UI-DS-A11Y-021, UI-DS-TZ-005, UI-PAGE-ERR-047, UI-NAV-SAVE-017, UI-NAV-SAVE-018, UI-NAV-SAVE-020
 */
export function SaveStatus() {
  const { boot, snapshot } = useShellBoot();
  const { user } = useSession();
  const anyDirty = useAnyFormDirty();
  const save = snapshot?.saveStatus;
  const state = save?.state ?? 'idle';
  const lastSavedAtIso = save?.lastSavedAtIso ?? null;
  const [shownIso, setShownIso] = useState(null); // the save time whose "Saved" is showing
  const [doneIso, setDoneIso] = useState(null); // the save time whose 4 seconds have passed
  const [open, setOpen] = useState(false);
  const [alertText, setAlertText] = useState('');
  const wasFailed = useRef(false);
  const failures = useRef(0);
  // Only the idle state's relative save time needs refreshing; an idle top bar runs no timer.
  useTick(lastSavedAtIso ? RELATIVE_REFRESH_MS : null);

  // A change to saved shows "Saved {time}" and marks the saved entries shown;
  // the 4 seconds run on even when DATA then drops them.
  const freshSave = state === 'saved' && lastSavedAtIso !== doneIso;
  useEffect(() => {
    if (!freshSave || !boot) return;
    setShownIso(lastSavedAtIso);
    for (const [key, entry] of Object.entries(save.intents)) {
      if (entry.state === 'saved') boot.intents.markShown(key);
    }
    // Keyed on the change to saved and its time, not on every snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshSave, lastSavedAtIso, boot]);
  useEffect(() => {
    if (!shownIso) return undefined;
    const id = setTimeout(() => {
      setDoneIso(shownIso);
      setShownIso(null);
    }, SAVED_SHOWN_MS);
    return () => clearTimeout(id);
  }, [shownIso]);
  const savedIso = freshSave ? lastSavedAtIso : shownIso;

  const failedEntries = Object.entries(save?.intents ?? {}).filter(([, entry]) => entry.state === 'failed');
  const unreached = failedEntries.length > 0 && failedEntries.every(([, entry]) => UNREACHED_CODES.has(entry.code));
  const failedText = unreached ? NOT_REACHED : NOT_SAVED;

  // One assertive announcement per change to failed; leaving failed clears it for the next one.
  // Successive announcements alternate a trailing zero-width space, so a second failure that
  // follows within one task still changes the region's text and is spoken again.
  useEffect(() => {
    const failed = state === 'failed';
    if (failed && !wasFailed.current) {
      failures.current += 1;
      setAlertText(failures.current % 2 === 0 ? `${failedText}​` : failedText);
    }
    if (!failed && wasFailed.current) setAlertText('');
    wasFailed.current = failed;
  }, [state, failedText]);

  const presentation = ['saving', 'conflict', 'failed'].includes(state) ? state : savedIso ? 'saved' : 'idle';
  // The return from failed or needs review to idle is spoken; the timed return from saved is not.
  const shownBefore = useRef(presentation);
  const [settledText, setSettledText] = useState('');
  useEffect(() => {
    const before = shownBefore.current;
    shownBefore.current = presentation;
    if (presentation === 'idle' && (before === 'failed' || before === 'conflict')) setSettledText('All changes saved');
    else if (presentation !== 'idle') setSettledText('');
  }, [presentation]);

  if (!boot || !save) return null;

  const timeZone = displayTimeZone(null, snapshot.bootstrap);
  const politeText = { saving: 'Saving', saved: 'Saved', conflict: 'Needs review' }[presentation] ?? settledText;
  const listed = Object.entries(save.intents).filter(([, entry]) => entry.state === 'failed' || entry.state === 'conflict');

  let body;
  if (presentation === 'conflict' || presentation === 'failed') {
    const failed = presentation === 'failed';
    const text = failed ? failedText : 'Needs review';
    body = (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size={36}
            className={cn('max-sm:px-2', failed ? 'text-status-danger-fg' : 'text-status-warning-fg')}
          >
            <Indicator presentation={presentation} text={text} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" aria-label={failed ? 'Changes not saved' : 'Changes that need review'} className="w-80">
          <ul className="flex flex-col gap-3">
            {listed.map(([key, entry]) => (
              <IntentEntry key={key} intentKey={key} entry={entry} role={user?.role} boot={boot} onNavigate={() => setOpen(false)} />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    );
  } else {
    const quiet = 'inline-flex shrink-0 items-center gap-2 text-sm text-muted';
    body =
      presentation === 'saving' ? (
        <span className={quiet}>
          <Indicator presentation="saving" text="Saving" />
        </span>
      ) : presentation === 'idle' && anyDirty ? (
        <span className={quiet}>
          <Indicator presentation="dirty" text="Unsaved changes" />
        </span>
      ) : presentation === 'saved' ? (
        <span className={quiet}>
          <Indicator presentation="saved" text="Saved" />{' '}
          <DateTime iso={savedIso} timeZone={timeZone} variant="time" className="max-sm:sr-only" />
        </span>
      ) : (
        <span className={quiet}>
          <Indicator presentation="idle" text="All changes saved" />{' '}
          {lastSavedAtIso ? (
            // Focusable so the absolute time in its title is reachable without a pointer.
            <DateTime
              iso={lastSavedAtIso}
              timeZone={timeZone}
              variant="relative"
              now={serverNowMs(snapshot.liveStatus)}
              tabIndex={0}
              className="max-sm:sr-only"
            />
          ) : null}
        </span>
      );
  }

  return (
    <span className="inline-flex shrink-0 items-center">
      {body}
      <span className="sr-only" aria-live="polite">
        {politeText}
      </span>
      <span className="sr-only" aria-live="assertive">
        {alertText}
      </span>
    </span>
  );
}
