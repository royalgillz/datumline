// What every More actions dialog and action panel shares (evaluation-page
// design, Action Panels: Dialogs from More actions; Results, Errors, and
// Conflicts; When an action disappears while the user is typing): the record version the dialog
// is bound to, one DATA intent per send (the key reused only for the same
// inputs on the same base version after a failure), every result through the
// shared handler of actionResults.js, the error summary and messages, the
// STALE_VERSION conflict dialog, Send again after a re-authentication, Send as
// a new change after an idempotency conflict, the preserved-text state when
// the action leaves `allowedActions` while the dialog is dirty, and the
// unsaved-changes registration that holds the record while it is dirty.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { useUnsavedChanges, useUnsavedChangesGuard } from '../../shell/unsavedChanges.jsx';
import { Banner } from '../../ui/Banner.jsx';
import { Button } from '../../ui/Button.jsx';
import { RequestId } from '../../ui/EmptyState.jsx';
import { formatDateTime, formatUserName } from '../../ui/format.js';
import { PreservedText } from '../../ui/PreservedText.jsx';
import { ACTION_LABELS, label } from '../../ui/labels.js';
import { handleActionResult, reviewLatest } from '../actionResults.js';
import { ConflictDialog } from '../ConflictDialog.jsx';
import { actionNames, evaluationTimeZone } from '../RecordColumn.jsx';

/** The registry ID prefix of a More actions dialog: the page shows its text itself, not in the page's kept-text list. */
export const DIALOG_FORM_PREFIX = 'more-actions:';
/** The registry ID prefix of an action panel: like a dialog, it shows its own preserved text. */
export const PANEL_FORM_PREFIX = 'action-panel:';

const ALREADY_SENT = 'This change was already sent with different details.';
const NOTHING_SAVED = 'Nothing was saved.';
const NOT_SENT = 'This change was not sent.';
const SUMMARY_KINDS = new Set(['validation', 'breach', 'owner_ineligible']);
const noSubscribe = () => () => {};

/** The `allowedActions` entry of `action` as `{ action, requires, minLength }` (requires null for a name), or null. */
export function entryOf(record, action) {
  const entry = (record?.allowedActions ?? []).find((e) => (typeof e === 'string' ? e : e?.action) === action);
  if (entry === undefined) return null;
  return typeof entry === 'string' ? { action: entry, requires: null, minLength: null } : entry;
}

export const allows = (record, action) => actionNames(record?.allowedActions).includes(action);

const sentence = (text) => String(text).replace(/\.?$/, '.');

/**
 * @spec UI-PAGE-INTENT-001, UI-PAGE-INTENT-002, UI-PAGE-INTENT-003, UI-PAGE-INTENT-004, UI-PAGE-PANEL-036, EVAL-ACTIONS-009, UI-PAGE-ERR-048
 * @spec UI-PAGE-ERR-008, UI-PAGE-ERR-009, UI-PAGE-ERR-010, UI-PAGE-ERR-011, UI-PAGE-ERR-012, UI-PAGE-ERR-016, UI-PAGE-ERR-018, UI-PAGE-ERR-019, UI-PAGE-ERR-020, UI-PAGE-ERR-021, UI-PAGE-ERR-022
 * @spec UI-PAGE-ERR-023, UI-PAGE-ERR-025, UI-PAGE-ERR-026, UI-PAGE-ERR-027, UI-PAGE-ERR-028, UI-PAGE-ERR-029, UI-PAGE-ERR-030, UI-PAGE-ERR-031, UI-PAGE-ERR-032, UI-PAGE-ERR-033, UI-PAGE-ERR-034
 * @spec UI-PAGE-ERR-035, UI-PAGE-ERR-036, UI-PAGE-ERR-037, UI-PAGE-ERR-038, UI-PAGE-ERR-039, UI-PAGE-ERR-040, UI-PAGE-ERR-041, UI-PAGE-ERR-042, UI-PAGE-ERR-043, UI-PAGE-ERR-044
 * @spec UI-PAGE-ERR-045, UI-PAGE-ERR-046, UI-PAGE-ERR-047
 * @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-002, UI-PAGE-KEEP-003, UI-PAGE-KEEP-004, UI-PAGE-KEEP-005, UI-PAGE-KEEP-011, UI-PAGE-BANNER-007, UI-PAGE-BANNER-008, UI-NAV-SAVE-008
 * @spec UI-PAGE-ERR-004, UI-PAGE-ERR-005, UI-PAGE-ERR-006, UI-PAGE-ERR-007, UI-PAGE-ERR-015, UI-PAGE-ERR-017, UI-PAGE-ERR-024, UI-PAGE-CONFIRM-001, UI-NAV-DIRTY-003
 * @spec UI-DS-FEED-003, UI-DS-A11Y-018, UI-DS-A11Y-019, UI-PAGE-PANEL-045, UI-PAGE-ERR-049
 * `surface`: 'dialog' (a More actions dialog) or 'panel' (an action panel, G100). Both follow the same rules; the panel
 * registers as `action-panel:{action}:{id}` under "{ID} {heading} ({action label})" (`heading` the panel's), and its host freezes the page mode through `onPreservedChange` while
 * the panel shows the text of its lost action (UI-PAGE-KEEP-001), as a dialog's host does. `lead`: the primary handle of a
 * shared form (G134) when this handle sends its secondary action; the secondary's conflict choices re-bind the lead too, and
 * its results are judged by the lead's dirty state and enter the preserved-text state through the lead, so the whole form
 * follows a secondary send's outcome. `paused`: the lead's watch for a lost action waits while its secondary is sending or
 * shows a conflict, as it waits for its own, so the secondary's result decides first.
 * `recordPath` (with `caseLabel`, `guardLabel`, `actionLabel` and `role`): the same machinery bound to a recurrence case
 * (`/api/recurrence-cases/{id}`) for CaseActionPanel. The record argument `evaluation` is then the case; the guard label is
 * `guardLabel`, the action label `actionLabel` (role- and status-aware); results carry the case context, so a state code,
 * STALE_VERSION or INVALID_TRANSITION re-binds to the re-read case with the inputs kept and no conflict view; the host, not
 * this hook, decides what a lost action does (the case panel keeps its note and clears its choice).
 * @spec UI-PAGE-RECUR-018, UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-028, UI-PAGE-RECUR-029, RECUR-TIER-012
 * `recordPath` with `governanceLabel` (and `guardLabel`, `actionLabel`): the case mode bound to a governance record
 * (`/api/sla-configuration-requests/{id}` or `/api/breach-category-change-sets/{id}`) for SLA's GovernanceDecisionDialog;
 * STALE_VERSION and INVALID_TRANSITION give `governance_state` (the record re-read, the reason kept, no conflict view), and
 * the dialog holds no record copy, so a live change reaches the page while the reason is typed.
 * @spec SLA-SCREEN-027, SLA-SCREEN-029
 */
export function useActionDialog({
  evaluation,
  action,
  inputs,
  dirty,
  text,
  resetInputs,
  onClose,
  onDone,
  onResult,
  onPreservedChange,
  reviewChangesSignal,
  recordGone = null,
  surface = 'dialog',
  heading = null,
  lead = null,
  paused = false,
  recordPath = null,
  caseLabel = null,
  governanceLabel = null,
  guardLabel: caseGuardLabel = null,
  actionLabel: caseActionLabel = null,
  role = null,
}) {
  const { boot, snapshot } = useShellBoot();
  const bootstrap = snapshot?.bootstrap ?? null;
  const users = bootstrap?.users ?? [];
  const cache = boot?.cache;
  const forCase = recordPath !== null;
  const forGovernance = governanceLabel !== null;
  // A governance record is never held: the page follows every live change while the reason is typed (SLA-SCREEN-029).
  const holds = !forGovernance;
  const stateKind = forGovernance ? 'governance_state' : 'case_state';
  const entityCollection = forGovernance
    ? recordPath.startsWith('/api/breach-category-change-sets/')
      ? 'breachCategoryChangeSets'
      : 'slaConfigurationRequests'
    : forCase
      ? 'recurrenceCases'
      : 'evaluations';
  const path = recordPath ?? `/api/evaluations/${encodeURIComponent(evaluation.id)}`;
  const remote = useSyncExternalStore(cache?.subscribe ?? noSubscribe, () => cache?.changedRemotely?.(path) ?? null);
  const actionLabel = caseActionLabel ?? label(ACTION_LABELS, action);
  const formId = `${surface === 'panel' ? PANEL_FORM_PREFIX : DIALOG_FORM_PREFIX}${action}:${evaluation.id}`;

  const [bound, setBound] = useState(evaluation);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState(null);
  const [conflict, setConflict] = useState(null); // { view, latest, requestId }
  const [unavailable, setUnavailable] = useState(null);
  const [reauth, setReauth] = useState(null); // 'waiting' -> 'expired' -> 'checked'
  const [newChange, setNewChange] = useState(false);
  const [breachFromServer, setBreachFromServer] = useState(null); // { categories } after BREACH_DOCUMENTATION_REQUIRED
  const last = useRef(null); // { key, sig } of the last intent sent
  const unregister = useRef(null);
  const staleView = useRef(null); // the last STALE_VERSION conflict view, reopened from the Save status popover
  const summary = useRef(null);
  const mounted = useRef(true);
  const timeZone = evaluationTimeZone(bound, bootstrap);
  const switched = Boolean(snapshot?.userSwitched);
  const latest = remote ?? evaluation;

  const current = useRef({});
  current.current = { dirty, inputs, bound, users, timeZone, onClose, onDone, onResult, onPreservedChange, lead };

  // A panel names the record and its work in the leave dialog, its preserved text and the sign-out warning (UI-PAGE-PANEL-045).
  const guardLabel = caseGuardLabel ?? (surface === 'panel' && heading ? `${evaluation.id} ${heading} (${actionLabel})` : actionLabel);
  // While dirty and editable the record stays on the version this dialog started from (DATA-LIVE-025).
  useUnsavedChanges({ id: formId, label: guardLabel, isDirty: dirty, text, recordKey: unavailable || !holds ? undefined : path });
  const guard = useUnsavedChangesGuard();

  // Set again on each mount: StrictMode runs this cleanup once before the real mount.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      unregister.current?.();
    };
  }, []);

  useEffect(() => {
    onPreservedChange?.(Boolean(unavailable));
  }, [unavailable, onPreservedChange]);
  useEffect(() => () => onPreservedChange?.(false), [onPreservedChange]);

  // A clean dialog follows the record it is shown for; its next send is a new intent on that version. A case host
  // passes a newer case only once the user took it (Review changes, a result), so a dirty case panel follows it too.
  useEffect(() => {
    if ((dirty && !forCase) || sending || unavailable || conflict) return;
    if (evaluation !== bound && Number(evaluation.version) >= Number(bound.version)) setBound(evaluation);
  }, [evaluation, bound, dirty, forCase, sending, unavailable, conflict]);

  const leaveFor = useCallback(
    (reasonText) => {
      if (current.current.dirty) setUnavailable(reasonText);
      else current.current.onClose?.();
    },
    [],
  );

  // The action left allowedActions (a live update, a refetch) or the record is gone: a clean dialog closes,
  // a dirty one keeps its input in the read-only no-longer-available state.
  const waiting = reauth === 'waiting' || reauth === 'expired';
  useEffect(() => {
    if (forCase || sending || conflict || unavailable || waiting || paused) return;
    if (recordGone) leaveFor(`${actionLabel} is no longer available: ${sentence(recordGone)}`);
    else if (!allows(latest, action)) {
      const { users: directory, timeZone: zone, inputs: typed } = current.current;
      leaveFor(reviewLatest({ action, latest, inputs: typed, users: directory, timeZone: zone }).unavailable);
    }
  }, [forCase, latest, action, actionLabel, recordGone, sending, conflict, unavailable, waiting, paused, leaveFor]);

  /** The conflict view against `record`, built by the shared handler without a request. */
  const openConflict = useCallback(
    async (record, requestId = null) => {
      const { bound: from, users: directory, timeZone: zone } = current.current;
      const result = await handleActionResult(
        { error: { code: 'STALE_VERSION', status: 409, message: '', details: { latest: record } } },
        { evaluationId: evaluation.id, action, bound: from, users: directory, timeZone: zone, surface },
      );
      if (mounted.current) setConflict({ view: result.conflict, latest: record, requestId });
    },
    [evaluation.id, action, surface],
  );

  // After a 401 the same user signs in again; DATA re-reads the held record before Ready, and only then
  // is Send again offered: a moved version goes through the conflict flow, a lost action or record through
  // the preserved-text state (recordGone, from the page's read).
  const bootState = snapshot?.state;
  useEffect(() => {
    if (reauth === 'waiting' && bootState !== 'ready') setReauth('expired');
    else if (reauth === 'expired' && bootState === 'ready') {
      setReauth('checked');
      const fresh = cache?.changedRemotely?.(path) ?? null;
      const moved = fresh && Number(fresh.version) !== Number(current.current.bound.version);
      if (moved && forCase) {
        // A case's STALE_VERSION flow, without a request: bound to the re-read case, the host told as for a 409, so a
        // withdrawn action reaches its preserved text and a still-served one is sent again on the re-read version.
        const result = Object.freeze({ kind: stateKind, record: fresh, message: `${governanceLabel ?? caseLabel} changed while you were working.`, requestId: null, keepInputs: true });
        setBound(fresh);
        cache.releaseRecord?.(path);
        if (holds) cache.holdRecord?.(path);
        setFailure(result);
        current.current.onResult?.(result);
      } else if (moved && allows(fresh, action)) openConflict(fresh);
    }
  }, [reauth, bootState, cache, path, action, openConflict, forCase, caseLabel, governanceLabel, holds, stateKind]);

  // Review changes on the page's changed-remotely banner: the conflict view from the held copy, no request.
  const signal = useRef(reviewChangesSignal);
  useEffect(() => {
    if (forCase || reviewChangesSignal === signal.current) return;
    signal.current = reviewChangesSignal;
    if (remote) openConflict(remote);
  }, [forCase, reviewChangesSignal, remote, openConflict]);

  // The error summary takes focus when a field failure arrives.
  useEffect(() => {
    if (failure?.focusSummary) summary.current?.focus();
  }, [failure]);

  /** Bind to `record`: the next send is a new intent on its version, and the held copy becomes it. */
  const rebind = useCallback(
    (record, { keepHold }) => {
      setBound(record);
      setFailure(null);
      if (cache?.releaseRecord) {
        cache.releaseRecord(path);
        if (keepHold && holds) cache.holdRecord(path);
      }
    },
    [cache, path, holds],
  );

  /** The preserved-text state with `reason`, the host told in the same render (UI-PAGE-KEEP-001). */
  const preserve = useCallback((reason) => {
    setUnavailable(reason);
    current.current.onPreservedChange?.(true);
  }, []);

  const apply = useCallback(
    (result, key, details) => {
      const { dirty: isDirty, onDone: done, onResult: report, onClose: close, lead: primary } = current.current;
      if (result.kind === 'success') {
        boot?.intents?.markShown?.(key);
        done?.(result);
        return;
      }
      setFailure(result);
      // The host shows result.ownerNotice ("{owner} now owns this stage.") even when the dialog closes because the action is gone.
      report?.(result);
      // A case: bound to the re-read case with the inputs kept; a conflicted intent leaves the Save status (no conflict view).
      if (result.kind === 'case_state' || result.kind === 'governance_state') {
        if (boot?.intents?.get?.(key)?.state === 'conflict') boot.intents.discard(key);
        if (result.record) rebind(result.record, { keepHold: true });
        setFailure(result);
      }
      if (result.kind === 'stale' && result.record) {
        staleView.current = { view: result.conflict, latest: result.record, requestId: result.requestId };
        setConflict(staleView.current);
      }
      if (result.kind === 'breach') setBreachFromServer({ categories: Array.isArray(details?.categories) ? details.categories : null });
      if (result.kind === 'unauthenticated') setReauth('waiting');
      if (result.kind === 'idempotency_conflict') setNewChange(true);
      // A new open attempt: bound to it, the inputs kept and the message shown; the next send is a new intent (UI-PAGE-ERR-049).
      if (result.kind === 'attempt_not_active' && !result.unavailable && result.record && allows(result.record, action)) {
        rebind(result.record, { keepHold: true });
        setFailure(result);
      }
      if (result.unavailable) {
        // In the same render as the host's own reaction to the result (a record guard for 403 or 404), so the host
        // keeps the mode, and a panel its place, before it lays the page out again (UI-PAGE-KEEP-001).
        (primary?.preserve ?? preserve)(result.unavailable);
      } else if (result.kind === 'guard' && !isDirty) close?.();
    },
    [boot, preserve, rebind, action],
  );

  const settle = useCallback(
    async (promise, key, fieldPaths) => {
      setSending(true);
      setFailure(null);
      let outcome;
      try {
        outcome = { data: (await promise)?.data };
      } catch (error) {
        outcome = { error };
      }
      const { bound: from, dirty: own, lead: primary, users: directory, timeZone: zone } = current.current;
      const isDirty = primary ? primary.dirty : own;
      const result = await handleActionResult(outcome, {
        evaluationId: evaluation.id,
        action,
        bound: from,
        fieldPaths,
        dirty: isDirty,
        refetch: () => cache.fetchQuery(path, { fresh: true }).then((read) => read?.data ?? null),
        users: directory,
        timeZone: zone,
        surface,
        ...(forGovernance ? { governanceLabel } : forCase ? { caseLabel: caseLabel ?? evaluation.id, role } : {}),
      });
      if (!mounted.current) {
        if (result.kind === 'success') current.current.onDone?.(result);
        return;
      }
      setSending(false);
      apply(result, key, outcome.error?.details ?? null);
    },
    [evaluation.id, action, cache, path, apply, surface, forCase, forGovernance, governanceLabel, caseLabel, role],
  );

  const blocked = sending || switched || waiting || Boolean(unavailable);
  /** Send `body` (the inputs) on the bound version; `fieldPaths` are the request paths the dialog shows at a field. */
  const send = (body, fieldPaths = []) => {
    if (blocked || !boot?.intents) return;
    const payload = { baseVersion: bound.version, ...body };
    const sig = JSON.stringify(payload);
    const failed = last.current && boot.intents.get(last.current.key)?.state === 'failed';
    const reuse = !newChange && failed && last.current.sig === sig;
    const { key, promise } = reuse
      ? boot.intents.retry(last.current.key)
      : boot.intents.submit({ action, path: `${path}/actions/${action}`, body: payload, entityRef: { collection: entityCollection, id: evaluation.id } });
    last.current = { key, sig };
    setNewChange(false);
    setReauth(null);
    unregister.current?.();
    // A Retry from the save-status popover reports back here (G60); its conflicted entry reopens the conflict view (UI-NAV-SAVE-008).
    unregister.current = boot.intents.registerHandlers(key, {
      retry: (_key, retried) => settle(retried, key, fieldPaths),
      discard: () => {},
      review: () => mounted.current && staleView.current && setConflict(staleView.current),
    });
    settle(promise, key, fieldPaths);
  };

  /** Cancel, Escape or the close button: a dirty dialog asks the unsaved-changes guard first. @spec UI-NAV-DIRTY-013, UI-NAV-DIRTY-014 */
  const requestClose = () => guard([formId]).then((leave) => (leave ? onClose?.() : undefined));

  let confirmLabel = actionLabel;
  if (newChange) confirmLabel = 'Send as a new change';
  else if (reauth) confirmLabel = 'Send again';

  // The page's changed-remotely banner is inert behind this modal dialog, so the dialog repeats it with its own Review changes.
  const changedNotice =
    dirty && remote && !conflict && !unavailable && Number(remote.version) > Number(bound.version) ? (
      <Banner
        variant="warning"
        title={`${formatUserName(users, remote.updatedByUserId ?? null)} changed this evaluation at ${formatDateTime(remote.updatedAtIso, { timeZone, variant: 'time' })}.`}
        actions={
          <Button variant="secondary" size={32} onClick={() => openConflict(remote)}>
            Review changes
          </Button>
        }
      />
    ) : null;

  const conflictView = conflict ? (
    <ConflictDialog
      conflict={conflict.view}
      requestId={conflict.requestId}
      timeZone={timeZone}
      users={users}
      onReviewLatest={() => {
        const reviewed = reviewLatest({ action, latest: conflict.latest, inputs, users, timeZone });
        setConflict(null);
        if (reviewed.allowed) {
          rebind(conflict.latest, { keepHold: true });
          lead?.rebind(conflict.latest, { keepHold: true });
        } else if (lead) lead.preserve(reviewed.unavailable);
        else setUnavailable(reviewed.unavailable);
      }}
      onDiscard={() => {
        setConflict(null);
        // The user discarded the conflicted send: DATA drops its intent, so the Save status leaves Needs review (DATA-STATUS-010).
        if (last.current && boot?.intents?.get(last.current.key)?.state === 'conflict') boot.intents.discard(last.current.key);
        resetInputs?.(conflict.latest);
        rebind(conflict.latest, { keepHold: false });
        lead?.rebind(conflict.latest, { keepHold: false });
      }}
    />
  ) : null;

  return {
    bound,
    dirty,
    rebind,
    preserve,
    actionLabel,
    formId,
    failure,
    fieldErrors: failure?.fieldErrors ?? {},
    showNextOwner: Boolean(failure?.showNextOwner),
    unavailable,
    switched,
    sending,
    send,
    confirmLabel,
    blocked,
    breachFromServer,
    requestClose,
    summaryRef: summary,
    changedNotice,
    conflictView,
  };
}

/**
 * The top of a dialog after a failed send: the error summary (field
 * failures, focused, a link to each field), or the message with what it
 * means; the request ID with Copy request ID on every failure.
 * @spec UI-PAGE-ERR-009, UI-PAGE-ERR-010, UI-PAGE-ERR-011, UI-PAGE-ERR-043, UI-PAGE-ERR-045, UI-PAGE-ERR-047
 */
export function ActionFeedback({ failure, fieldIds = {}, fieldLabels = {}, summaryRef }) {
  if (!failure || failure.kind === 'user_changed') return null;
  const requestId = failure.requestId ? <RequestId requestId={failure.requestId} className="justify-start" /> : null;
  if (SUMMARY_KINDS.has(failure.kind)) {
    const focusField = (event, id) => {
      // An in-page link, not a route: the hash router must not see it.
      event.preventDefault();
      document.getElementById(id)?.focus();
    };
    return (
      <div
        ref={summaryRef}
        tabIndex={-1}
        data-slot="error-summary"
        className="flex flex-col gap-2 rounded-lg border border-status-danger-fg bg-status-danger-bg px-4 py-3 text-sm"
      >
        <p className="font-semibold">{failure.message}</p>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {Object.entries(failure.fieldErrors).map(([path, message]) => {
            // "{field}: {message}": the field's own message stays where it is, the summary names the field.
            const text = fieldLabels[path] ? `${fieldLabels[path]}: ${message}` : message;
            return (
              <li key={path}>
                {fieldIds[path] ? (
                  <a href={`#${fieldIds[path]}`} onClick={(event) => focusField(event, fieldIds[path])} className="text-brand underline underline-offset-2">
                    {text}
                  </a>
                ) : (
                  text
                )}
              </li>
            );
          })}
          {failure.generalErrors.map((entry) => (
            <li key={entry.path}>{entry.message}</li>
          ))}
        </ul>
        {requestId}
      </div>
    );
  }
  if (failure.kind === 'server_error') {
    return (
      <Banner variant="danger" title={failure.message}>
        {NOTHING_SAVED}
        {requestId}
      </Banner>
    );
  }
  // The re-authentication dialog carries the 401 message itself; the dialog says what happened to its send.
  let title = failure.message;
  if (failure.kind === 'idempotency_conflict') title = ALREADY_SENT;
  else if (failure.kind === 'unauthenticated') title = NOT_SENT;
  let detail = null;
  if (failure.kind === 'unauthenticated') detail = 'Your input is kept. Send again becomes available once your session is back.';
  else if (failure.kind === 'retryable' || failure.kind === 'store_unavailable') detail = 'Not saved. Your input is kept; Retry sends the same change again.';
  else if (failure.kind === 'idempotency_conflict') detail = 'Your input is kept. Send it as a new change to try again.';
  return (
    <Banner variant="warning" title={title}>
      {failure.ownerNotice ? <p>{failure.ownerNotice}</p> : null}
      {detail ? <p>{detail}</p> : null}
      {requestId}
    </Banner>
  );
}

/** The read-only no-longer-available state: the sentence and the typed values in PreservedText. */
export function UnavailableState({ sentence: text, typed, onDismiss }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">{text}</p>
      {typed ? <PreservedText title="What you typed" text={typed} onDismiss={onDismiss} /> : null}
    </div>
  );
}
