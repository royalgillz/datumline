// The one evaluation action panel (evaluation-page design, Action Panels;
// decisions G100, G120, G121): the heading, the action cards of the allowed
// actions the panel hosts, the chosen action's inputs, the breach fields
// whenever SLA's actionRequirements (or the server) asks for them, the effect
// summary, one primary button enabled through the request schema, the unmet
// requirements beneath it, Cancel, and the keyboard rules (action-card
// letters, Ctrl+Enter). The review panel renders it on the evaluation page;
// the pipeline side panel (5c) and the coaching and verification panels
// (slice 6) render the same component. A panel whose two actions are steps
// of one task (the coaching panel, G134) passes `sharedForm`: one form, no
// action cards, a primary and a secondary button. `Summary` is read-only
// content between the heading and the cards or form. Sends go through the shared action
// dialog machinery, one intent per send, and carry the panel's active seconds
// (UI-SCORE's counter, never shown).
import { useCallback, useEffect, useRef, useState } from 'react';

import { useQuery } from '../data/cache.js';
import { evaluationRequestSchemas } from '../domain/schemas/evaluation.js';
import { validate } from '../domain/schemas/validate.js';
import { allowanceFor, validateBreachDocumentation } from '../domain/sla.js';
import { createActiveTime, step } from '../scoring/activeTime.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useShortcutsEnabled } from '../shell/preferences.js';
import { SHORTCUT_REGION_ATTR } from '../shell/shortcuts.js';
import { Button } from '../ui/Button.jsx';
import { formatUserName } from '../ui/format.js';
import { ACTION_LABELS, label } from '../ui/labels.js';
import { Kbd } from '../ui/Kbd.jsx';
import { RadioGroup, RadioGroupItem } from '../ui/RadioGroup.jsx';
import { BreachFields } from './BreachFields.jsx';
import { ActionFeedback, allows, entryOf, UnavailableState, useActionDialog } from './dialogs/actionDialog.jsx';
import { actionNames } from './RecordColumn.jsx';
import { StickyActionBar, useIsWide } from './StickyActionBar.jsx';
import { useActionRequirements } from './useActionRequirements.js';

/** The element ID of the panel field for request path `path`, so the error summary can link to it. */
export const panelFieldId = (evaluationId, path) => `panel-${evaluationId}-${String(path).replace(/\./g, '-')}`;

/** The decision actions the action panels host (review, coaching, verification); UI-WORK's card menu reads it. */
export const DECISION_ACTIONS_HOSTED = Object.freeze([
  'closeNotEscalated',
  'returnForRework',
  'assignToOperations',
  'saveCoachingDraft',
  'submitCoaching',
  'acceptCoaching',
  'returnCoaching',
]);

const EMPTY_BREACH = Object.freeze({ breachCategoryId: null, explanation: '', otherReason: '' });
const NO_ACTION_LABEL = 'Confirm';
const CHOOSE_ACTION = 'Choose an action.';
const BREACH_LABELS = Object.freeze({
  breach: 'Breach documentation',
  'breach.breachCategoryId': 'Breach category',
  'breach.explanation': 'Explanation',
  'breach.otherReason': 'Other reason',
});
const NO_FIELDS = Object.freeze({});
// Without a boot (the shell preview) the configuration read never starts and the summary has no hours.
const NO_VIEW = Object.freeze({ data: undefined, status: Object.freeze({ state: 'loading' }) });
const NO_CACHE = Object.freeze({ mount: () => () => {}, fetchQuery: () => new Promise(() => {}), subscribe: () => () => {}, queryView: () => NO_VIEW });

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const noop = () => {};
// `initialInputs` is an object, or a function of the record the form starts from (G135).
const inputsFor = (initialInputs, record) => (typeof initialInputs === 'function' ? initialInputs(record) : initialInputs);
// The typed text of the inputs: string values other than user IDs (the choices are selections, not text);
// an action definition's own `texts(inputs)` replaces it where a choice must read as its label.
const textsOf = (inputs) => Object.entries(inputs).filter(([key, value]) => typeof value === 'string' && !key.endsWith('UserId')).map(([, value]) => value);

/**
 * The typed breach values in the preserved text: bare beside bare inputs, or, where the action definition lists its
 * own inputs as "{field}: {value}" lines (`texts`), the same lines with the category by its label (UI-PAGE-KEEP-012).
 * @spec UI-PAGE-KEEP-012
 */
function breachTexts(breach, labelled, categories) {
  if (!labelled) return [breach.explanation, breach.otherReason];
  const category = (categories ?? []).find((c) => c.id === breach.breachCategoryId)?.label;
  return [
    category && `${label(BREACH_LABELS, 'breach.breachCategoryId')}: ${category}`,
    breach.explanation && `${label(BREACH_LABELS, 'breach.explanation')}: ${breach.explanation}`,
    breach.otherReason && `${label(BREACH_LABELS, 'breach.otherReason')}: ${breach.otherReason}`,
  ];
}

function isTextField(el) {
  const tag = el?.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes((el.getAttribute('type') || 'text').toLowerCase());
  return Boolean(el?.isContentEditable);
}

/** The program's SLA configuration row, or null while the read is pending or failed (G121). */
function useSlaConfig(programCode) {
  const { boot } = useShellBoot();
  const view = useQuery(boot?.cache ?? NO_CACHE, `/api/program-sla-configs?programCode=${encodeURIComponent(programCode ?? '')}`);
  return view.status.state === 'loaded' && Array.isArray(view.data) ? (view.data[0] ?? null) : null;
}

// Failures DATA keeps for a Retry of the same request: their seconds stay held for that resend (EVAL-ACTIVE-013).
const KEPT_KINDS = new Set(['retryable', 'store_unavailable', 'unauthenticated']);

/**
 * The panel's active-time counter (Active-time counter): a 1 s tick, the page's input, visibility and focus,
 * discarded on unload, on an attempt change and while the panel offers none of its stage actions. `take()`
 * gives the seconds a send carries (the same held seconds again while a kept failure waits for its Retry);
 * `settle(result)` follows the send's outcome (`result.action` the sent key). Nothing is ever shown.
 * @spec UI-PAGE-ACTIVE-001, UI-PAGE-ACTIVE-002, UI-PAGE-ACTIVE-003, UI-PAGE-ACTIVE-004, DATA-BUILD-023, DATA-BUILD-024
 * @spec EVAL-ACTIVE-012, EVAL-ACTIVE-013, EVAL-ACTIVE-014, EVAL-ACTIVE-015, EVAL-ACTIVE-016
 */
function usePanelActiveTime({ stageTypes, counting, attemptId, draftAction = null }) {
  const counter = useRef(null);
  const held = useRef(null); // { ref, seconds } of the send whose outcome is pending or kept for a Retry
  const seq = useRef(0);
  if (counter.current === null) {
    counter.current = createActiveTime({
      stageTypes,
      visible: typeof document === 'undefined' || document.visibilityState !== 'hidden',
      focused: typeof document === 'undefined' || document.hasFocus(),
      counting,
    });
  }
  const feed = (event) => {
    counter.current = step(counter.current, event);
  };

  useEffect(() => {
    const input = () => feed({ type: 'input', nowMs: Date.now() });
    const visibility = () => feed({ type: 'visibility', visible: document.visibilityState !== 'hidden' });
    const focus = () => feed({ type: 'focus', focused: true });
    const blur = () => feed({ type: 'focus', focused: false });
    const end = () => feed({ type: 'end' });
    const kinds = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input'];
    for (const kind of kinds) document.addEventListener(kind, input, { capture: true, passive: true });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    window.addEventListener('pagehide', end);
    const timer = setInterval(() => feed({ type: 'tick', nowMs: Date.now() }), 1000);
    return () => {
      clearInterval(timer);
      for (const kind of kinds) document.removeEventListener(kind, input, { capture: true });
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pagehide', end);
      feed({ type: 'end' });
    };
  }, []);
  useEffect(() => feed({ type: 'attempt', attemptId }), [attemptId]);
  useEffect(() => feed({ type: 'counting', counting }), [counting]);

  return useRef({
    take() {
      if (!held.current) {
        const ref = `a${(seq.current += 1)}`;
        feed({ type: 'send', ref });
        held.current = { ref, seconds: counter.current.held[ref] ?? 0 };
      }
      return held.current.seconds;
    },
    settle(result) {
      const ref = held.current?.ref;
      if (!ref) return;
      if (result.kind === 'success') {
        // Every decision the panel sends completes its stage, a draft save never: its seconds clear only through the
        // returned activeAttempt, still of the panel's stage (EVAL-ACTIVE-014).
        feed({ type: 'succeeded', ref, completesStage: result.action !== draftAction, activeAttempt: result.record?.activeAttempt ?? null });
      } else if (KEPT_KINDS.has(result.kind)) {
        feed({ type: 'blocked', ref });
        return;
      } else feed({ type: 'failed', ref });
      held.current = null;
    },
  }).current;
}

/**
 * What the primary send of a form needs, bound through `dialog` for `action`: the requirement run, the breach
 * need and its categories, the unmet requirements, the send with its send-time run, and the field labels.
 */
function usePrimarySend({ dialog, action, definition, inputs, breach, activeTime }) {
  const { snapshot } = useShellBoot();
  const bound = dialog.bound;
  const entry = entryOf(bound, action);
  const latest = useActionRequirements(bound, action);
  const requirements = { ...latest, nextStageOwner: latest.nextStageOwner || Boolean(entry?.requires?.nextStageOwner) || dialog.showNextOwner };

  // Breach documentation: the client run, the read's requires, or a 422 BREACH_DOCUMENTATION_REQUIRED with its categories.
  const fromServer = dialog.breachFromServer;
  const needBreach = latest.breach || Boolean(entry?.requires?.breach) || Boolean(fromServer);
  const bootCategories = (snapshot?.bootstrap?.breachCategories ?? []).filter((c) => c.active !== false && c.programCode === bound.programCode);
  const categories = fromServer?.categories ?? bootCategories;
  const breachBody = { breachCategoryId: breach.breachCategoryId ?? undefined, explanation: breach.explanation, otherReason: breach.otherReason || null };

  const body = definition.request(inputs, bound);
  const checked = validate(evaluationRequestSchemas[action], { baseVersion: bound.version, ...body, ...(needBreach ? { breach: breachBody } : {}) });
  const unmetOf = (reqs, withBreach) => {
    const own = definition.unmet?.(inputs, { evaluation: bound, entry, requirements: reqs }) ?? NO_FIELDS;
    const breachFields = withBreach ? validateBreachDocumentation(breach, categories).fields : NO_FIELDS;
    return { ...checked.fields, ...own, ...breachFields };
  };
  const unmet = unmetOf(requirements, needBreach);

  // The send-time run (UI-PAGE-PANEL-038): a stage that just went overdue holds the send until its breach fields are filled.
  const send = () => {
    const fresh = latest.recheck();
    const withBreach = fresh.breach || needBreach;
    if (Object.keys(unmetOf({ ...requirements, ...fresh }, withBreach)).length > 0) return;
    const paths = definition.fieldPaths?.(inputs) ?? Object.keys(body);
    const activeSeconds = activeTime.take();
    // Always carried, 0 included: a stage decision states its unsent seconds (UI-PAGE-ACTIVE-002).
    dialog.send({ ...body, ...(withBreach ? { breach: breachBody } : {}), activeSeconds }, paths);
  };

  const labels = { ...BREACH_LABELS, ...(definition.fieldLabels ?? NO_FIELDS) };
  return {
    bound,
    entry,
    latest,
    requirements,
    needBreach,
    categories,
    fromServer,
    ready: Object.keys(unmet).length === 0,
    send,
    labels,
    fieldIds: Object.fromEntries(Object.keys(definition.fieldLabels ?? NO_FIELDS).map((path) => [path, panelFieldId(bound.id, path)])),
    unmetLines: [...new Set(Object.entries(unmet).map(([path, message]) => (labels[path] ? `${labels[path]}: ${message}` : message)))],
  };
}

/**
 * Whether `element` is inside the viewport, watched with an IntersectionObserver: the sticky bar stands in for the
 * panel's own primary button only while that button is out of view, so one action never shows two primary buttons.
 * Without an IntersectionObserver (or a button) the button counts as out of view and the bar stays.
 * @spec UI-PAGE-LAYOUT-005
 */
function useInView(element) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    setInView(false);
    if (!element || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setInView(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return inView;
}

/** The sticky bar draws its button as the panel's own primary button stands (UI-PAGE-LAYOUT-009). */
function useReport(value, report) {
  useEffect(() => {
    report(value);
    return () => report(false);
  }, [value, report]);
}

/** The inputs and, when needed, the breach fields of a form; the breach errors come from `fieldErrors`. */
function FormFields({ definition, form, inputs, setInputs, breach, setBreach, fieldErrors, locked, users }) {
  const { bound, entry, requirements, needBreach, categories, fromServer, latest } = form;
  const breachErrors = Object.fromEntries(Object.entries(fieldErrors).filter(([path]) => path === 'breach' || path.startsWith('breach.')));
  const Inputs = definition.Inputs;
  return (
    <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4">
      <Inputs evaluation={bound} entry={entry} inputs={inputs} setInputs={setInputs} errors={fieldErrors} requirements={requirements} users={users} />
      {needBreach ? (
        <BreachFields
          programCode={bound.programCode}
          categories={fromServer?.categories ?? undefined}
          value={breach}
          // A hidden other reason is never kept: it would hold the send for a category that is not Other.
          onChange={(next) => setBreach(categories.find((c) => c.id === next.breachCategoryId)?.kind === 'other' ? next : { ...next, otherReason: '' })}
          errors={breachErrors}
          notice={latest.newlyRequired}
        />
      ) : null}
    </fieldset>
  );
}

function EffectSummary({ definition, inputs, evaluation, allowanceHours, users }) {
  return (
    <p data-slot="effect-summary" className="text-sm text-text">
      {definition.effect({ inputs, evaluation, allowanceFor: allowanceHours, userName: (id) => formatUserName(users, id), users })}
    </p>
  );
}

/**
 * The chosen action's inputs, breach fields, summary, primary button and unmet list, bound through one
 * action dialog; remounted (keyed) for each choice and after each 2xx, so it starts from its initial inputs
 * resolved against `record` (the returned record after a 2xx) and binds to `evaluation`.
 */
function ChosenAction({ evaluation, record, panel, action, primaryRef, onClear, onSucceeded, onDone, onResult, users, allowanceHours, onLocked, onSendable, activeTime, hostProps }) {
  const definition = panel.actions[action];
  const [initial, setInitial] = useState(() => inputsFor(definition.initialInputs, record));
  const [inputs, setInputs] = useState(initial);
  const [breach, setBreach] = useState(EMPTY_BREACH);

  const dirty = !sameValue(inputs, initial) || !sameValue(breach, EMPTY_BREACH);
  const categories = useShellBoot().snapshot?.bootstrap?.breachCategories;
  const text = useCallback(
    () => [...(definition.texts?.(inputs) ?? textsOf(inputs)), ...breachTexts(breach, Boolean(definition.texts), categories)].filter(Boolean).join('\n\n'),
    [definition, inputs, breach, categories],
  );
  // Discard my input passes the latest record: the form starts again from it, as after a 2xx (UI-PAGE-ERR-022).
  const reset = useCallback(
    (latest) => {
      const next = latest ? inputsFor(definition.initialInputs, latest) : initial;
      setInitial(next);
      setInputs(next);
      setBreach(EMPTY_BREACH);
    },
    [definition, initial],
  );
  const done = (outcome) => {
    const result = { ...outcome, action };
    activeTime.settle(result);
    onSucceeded(result, null);
    onDone?.(result.record, result);
  };
  const reported = (result) => {
    activeTime.settle(result);
    onResult?.(result);
  };

  const dialog = useActionDialog({ evaluation, action, inputs, dirty, text, resetInputs: reset, onClose: onClear, onDone: done, onResult: reported, surface: 'panel', heading: panel.heading, ...hostProps });
  // The action cards follow the send state: no other action can be chosen while this one is locked or preserved.
  const locked = dialog.blocked;
  useReport(locked, onLocked);
  const form = usePrimarySend({ dialog, action, definition, inputs, breach, activeTime });
  useReport(form.ready && !locked, onSendable);

  if (dialog.unavailable) {
    return (
      <>
        <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onClear} />
        {dialog.conflictView}
      </>
    );
  }

  return (
    <>
      {dialog.changedNotice}
      <ActionFeedback failure={dialog.failure} fieldIds={form.fieldIds} fieldLabels={form.labels} summaryRef={dialog.summaryRef} />
      <FormFields
        definition={definition}
        form={form}
        inputs={inputs}
        setInputs={setInputs}
        breach={breach}
        setBreach={setBreach}
        fieldErrors={dialog.fieldErrors}
        locked={locked}
        users={users}
      />
      <EffectSummary definition={definition} inputs={inputs} evaluation={form.bound} allowanceHours={allowanceHours} users={users} />
      <div className="flex flex-wrap gap-2">
        <Button ref={primaryRef} loading={dialog.sending} disabled={locked || !form.ready} onClick={form.send}>
          {dialog.confirmLabel}
        </Button>
        <Button variant="secondary" disabled={dialog.sending} onClick={onClear}>
          Cancel
        </Button>
      </div>
      {form.ready ? null : <UnmetList lines={form.unmetLines} />}
      {dialog.conflictView}
    </>
  );
}

/**
 * The shared form of a panel whose two actions are steps of one task (G134, G135): one set of inputs from the
 * primary action's `initialInputs` and `Inputs`, the primary button (requirement run, breach fields, send-time
 * run and unmet list all serve it) and a secondary button sending the same inputs as its own intent, never with
 * breach, enabled through its own request schema. Each button shows only while its action is allowed. Remounted
 * after each 2xx from the returned record; breach values typed before a secondary 2xx come back as `keptBreach`.
 */
function SharedForm({ evaluation, record, panel, keptBreach, primaryRef, onReset, onSucceeded, onDone, onResult, users, allowanceHours, onSendable, activeTime, hostProps }) {
  const { primary, secondary } = panel.sharedForm;
  const definition = panel.actions[primary];
  const second = panel.actions[secondary];
  const [initial, setInitial] = useState(() => inputsFor(definition.initialInputs, record));
  const [inputs, setInputs] = useState(initial);
  const [breach, setBreach] = useState(keptBreach ?? EMPTY_BREACH);
  const [lastSent, setLastSent] = useState(primary);

  // Kept breach values keep the form dirty while non-empty (G135).
  const dirty = !sameValue(inputs, initial) || !sameValue(breach, EMPTY_BREACH);
  const categories = useShellBoot().snapshot?.bootstrap?.breachCategories;
  const text = useCallback(
    () => [...(definition.texts?.(inputs) ?? textsOf(inputs)), ...breachTexts(breach, Boolean(definition.texts), categories)].filter(Boolean).join('\n\n'),
    [definition, inputs, breach, categories],
  );
  // Discard my input passes the latest record: the form starts again from it, as after a 2xx (UI-PAGE-ERR-022).
  const reset = useCallback(
    (latest) => {
      const next = latest ? inputsFor(definition.initialInputs, latest) : initial;
      setInitial(next);
      setInputs(next);
      setBreach(EMPTY_BREACH);
    },
    [definition, initial],
  );
  const finish = (outcome, sent, kept) => {
    const result = { ...outcome, action: sent };
    activeTime.settle(result);
    onSucceeded(result, kept);
    onDone?.(result.record, result);
  };
  const reported = (result) => {
    activeTime.settle(result);
    onResult?.(result);
  };

  // No choice to clear: an action that leaves allowedActions while the form is clean just loses its button.
  const { onPreservedChange, reviewChangesSignal, recordGone } = hostProps;
  const [secondaryBusy, setSecondaryBusy] = useState(false);
  const dialog = useActionDialog({ evaluation, action: primary, inputs, dirty, text, resetInputs: reset, onClose: noop, onDone: (r) => finish(r, primary, null), onResult: reported, surface: 'panel', heading: panel.heading, onPreservedChange, reviewChangesSignal, recordGone, paused: secondaryBusy });
  // The secondary sends on the version the form is bound to; the primary alone registers the form as dirty and holds the record,
  // and a secondary conflict or refusal re-binds or preserves the whole form through it (`lead`).
  const draft = useActionDialog({ evaluation: dialog.bound, action: secondary, inputs, dirty: false, text, resetInputs: reset, onClose: noop, onDone: (r) => finish(r, secondary, breach), onResult: reported, surface: 'panel', lead: dialog });
  useReport(draft.sending || Boolean(draft.conflictView), setSecondaryBusy);
  const locked = dialog.blocked || draft.blocked;
  const form = usePrimarySend({ dialog, action: primary, definition, inputs, breach, activeTime });
  const bound = form.bound;
  const showPrimary = allows(bound, primary);
  const showSecondary = allows(bound, secondary);
  useReport(showPrimary && form.ready && !locked, onSendable);

  const draftBody = second.request(inputs, bound);
  const draftReady = validate(evaluationRequestSchemas[secondary], { baseVersion: bound.version, ...draftBody }).ok;
  const saveDraft = () => {
    setLastSent(secondary);
    const paths = second.fieldPaths?.(inputs) ?? Object.keys(draftBody);
    draft.send({ ...draftBody, activeSeconds: activeTime.take() }, paths);
  };
  const submit = () => {
    setLastSent(primary);
    form.send();
  };
  const shown = lastSent === secondary ? draft : dialog;

  if (dialog.unavailable) {
    return (
      <>
        <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onReset} />
        {dialog.conflictView}
      </>
    );
  }

  return (
    <>
      {dialog.changedNotice}
      <ActionFeedback failure={shown.failure} fieldIds={form.fieldIds} fieldLabels={form.labels} summaryRef={shown.summaryRef} />
      <FormFields
        definition={definition}
        form={form}
        inputs={inputs}
        setInputs={setInputs}
        breach={breach}
        setBreach={setBreach}
        fieldErrors={shown.fieldErrors}
        locked={locked}
        users={users}
      />
      {showSecondary ? <EffectSummary definition={second} inputs={inputs} evaluation={bound} allowanceHours={allowanceHours} users={users} /> : null}
      {showPrimary ? <EffectSummary definition={definition} inputs={inputs} evaluation={bound} allowanceHours={allowanceHours} users={users} /> : null}
      <div className="flex flex-wrap gap-2">
        {showPrimary ? (
          <Button ref={primaryRef} loading={dialog.sending} disabled={locked || !form.ready} onClick={submit}>
            {dialog.confirmLabel}
          </Button>
        ) : null}
        {showSecondary ? (
          <Button variant="secondary" loading={draft.sending} disabled={locked || !draftReady} onClick={saveDraft}>
            {draft.confirmLabel}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={dialog.sending || draft.sending} onClick={onReset}>
          Cancel
        </Button>
      </div>
      {showPrimary && !form.ready ? <UnmetList lines={form.unmetLines} /> : null}
      {dialog.conflictView}
      {draft.conflictView}
    </>
  );
}

/**
 * An action card; while shortcuts are on its letter shows in a Kbd after the label, hidden from the accessible name and
 * exposed as the card's aria-keyshortcuts.
 * @spec UI-PAGE-PANEL-046
 */
function ActionCard({ action, definition, shortcutsOn, disabled }) {
  const letter = shortcutsOn ? definition.letter?.toUpperCase() : null;
  const name = label(ACTION_LABELS, action);
  return (
    <RadioGroupItem
      value={action}
      label={
        letter ? (
          <>
            {name}
            <Kbd aria-hidden="true" className="ml-2">
              {letter}
            </Kbd>
          </>
        ) : (
          name
        )
      }
      description={definition.description}
      disabled={disabled}
      aria-keyshortcuts={letter || undefined}
    />
  );
}

function UnmetList({ lines }) {
  return (
    <ul data-slot="unmet-requirements" className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** Scroll the panel into view and move focus to its first incomplete input (UI-PAGE-LAYOUT-006). */
function showIncomplete(root) {
  if (!root) return;
  root.scrollIntoView?.({ block: 'start' });
  const empty = [...root.querySelectorAll('[aria-required="true"]')].find((el) => (el.tagName === 'TEXTAREA' ? el.value.trim() === '' : el.hasAttribute('data-placeholder')));
  const target = empty ?? root.querySelector('[data-slot="radio-option"] button[data-state="checked"]') ?? root.querySelector('[data-slot="radio-option"] button') ?? root.querySelector('h2');
  target?.focus({ preventScroll: true });
}

/**
 * @spec UI-PAGE-PANEL-001, UI-PAGE-PANEL-002, UI-PAGE-PANEL-003, UI-PAGE-PANEL-004, UI-PAGE-PANEL-005, UI-PAGE-PANEL-006, UI-PAGE-PANEL-007, UI-PAGE-PANEL-008
 * @spec UI-PAGE-PANEL-009, UI-PAGE-PANEL-010, UI-PAGE-PANEL-011, UI-PAGE-PANEL-012, UI-PAGE-PANEL-013, UI-PAGE-PANEL-014, UI-PAGE-PANEL-016, UI-PAGE-PANEL-017
 * @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-019, UI-PAGE-PANEL-020, UI-PAGE-PANEL-034, UI-PAGE-PANEL-035, UI-PAGE-PANEL-037, UI-PAGE-PANEL-038, UI-PAGE-PANEL-039, UI-PAGE-PANEL-040
 * @spec UI-PAGE-MODE-018, UI-PAGE-MODE-019, UI-PAGE-BANNER-010, UI-PAGE-ERR-013, UI-PAGE-ERR-014, UI-DS-LABEL-001, UI-DS-LABEL-017, UI-DS-LABEL-018, UI-DS-A11Y-002
 * @spec UI-DS-FORM-007, EVAL-ACTIONS-005, EVAL-ACTIONS-006, EVAL-ACTIONS-007, SLA-BREACH-017, SLA-BREACH-019, SLA-CLOCK-002, SLA-CLOCK-003, SLA-CLOCK-004
 * @spec SLA-CLOCK-009, SLA-CLOCK-011, SLA-CATEGORY-010, DATA-DOMAIN-009, UI-PAGE-ACTIVE-001
 * @spec UI-PAGE-PANEL-030, UI-PAGE-CONFIRM-001
 * @param {{ evaluation: object, panel: { key: string, heading: string, actions: Record<string, object>, stageTypes?: string[],
 *   sharedForm?: { primary: string, secondary: string }, Summary?: (props: { evaluation: object }) => any }, action?: string | null,
 *   host?: 'page' | 'sidePanel', onDone?: (record: object, result: object) => void (`result.action` the sent action key),
 *   onResult?: (result: object) => void }} props (`onResult`: every other send result, as a dialog reports it)
 */
export function ActionPanel({ evaluation, panel, action = null, host = 'page', onDone, onResult, onPreservedChange, reviewChangesSignal, recordGone = null }) {
  const users = useShellBoot().snapshot?.bootstrap?.users ?? [];
  const [shortcutsOn] = useShortcutsEnabled();
  const wide = useIsWide();
  const config = useSlaConfig(evaluation.programCode);
  // After a 2xx the form starts again from the returned record (G135) and binds to the newer of it and the host's record.
  const [done, setDone] = useState(null); // { record, breach }: the last 2xx's record and the breach values it kept
  const returned = done?.record?.id === evaluation.id ? done.record : null;
  const current = returned && Number(returned.version) > Number(evaluation.version) ? returned : evaluation;
  const names = actionNames(current.allowedActions);
  const offered = names.filter((name) => Object.hasOwn(panel.actions, name));
  const unknown = names.filter((name) => !Object.hasOwn(ACTION_LABELS, name));
  const shared = panel.sharedForm ?? null;
  const preselect = () => (shared ? null : action && offered.includes(action) ? action : offered.length === 1 ? offered[0] : null);
  const [chosen, setChosen] = useState(preselect);
  const [round, setRound] = useState(0);
  const [cardsLocked, setCardsLocked] = useState(false);
  const [sendable, setSendable] = useState(false);
  const root = useRef(null);
  const primary = useRef(null);
  // The panel's own primary button changes with the choice, the round and its action's presence; a callback ref follows it.
  const [primaryButton, setPrimaryButton] = useState(null);
  const primaryRef = useCallback((element) => {
    primary.current = element;
    setPrimaryButton(element);
  }, []);
  const primaryInView = useInView(primaryButton);
  const activeTime = usePanelActiveTime({ stageTypes: panel.stageTypes ?? [], counting: offered.length > 0, attemptId: current.activeAttempt?.attemptId ?? null, draftAction: shared?.secondary ?? null });

  const clear = () => {
    if (!shared) setChosen(offered.length === 1 ? offered[0] : null);
    setRound((n) => n + 1);
  };
  const succeeded = (result, keptBreach) => {
    setDone({ record: result.record ?? null, breach: keptBreach && !sameValue(keptBreach, EMPTY_BREACH) ? keptBreach : null });
    clear();
  };
  const cancel = () => {
    setDone((d) => d && { ...d, breach: null });
    clear();
  };

  if (offered.length === 0) return null;

  // Hours of the stage the action opens, or null while the configuration read is pending or failed (G121).
  const allowanceHours = (stageType) => {
    try {
      const hours = config ? allowanceFor(stageType, current.effectiveSeverity, config) : null;
      return typeof hours === 'number' ? hours : null;
    } catch {
      return null;
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      const button = primary.current;
      if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
        event.preventDefault();
        button.click();
      }
      return;
    }
    // Action-card letters exist only where the actions are alternatives (G134).
    if (shared || !shortcutsOn || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1 || isTextField(event.target)) return;
    const hit = offered.find((key) => panel.actions[key].letter?.toLowerCase() === event.key.toLowerCase());
    if (hit && offered.length > 1) {
      event.preventDefault();
      setChosen(hit);
    }
  };

  const activateBar = () => {
    const button = primary.current;
    if (button && !button.disabled) button.click();
    else showIncomplete(root.current);
  };

  const showCards = !shared && offered.length > 1;
  const barAction = shared ? shared.primary : chosen;
  const barLabel = barAction ? label(ACTION_LABELS, barAction) : NO_ACTION_LABEL;
  const Summary = panel.Summary ?? null;
  const hostProps = { onPreservedChange, reviewChangesSignal, recordGone };
  const formProps = {
    evaluation: current,
    record: returned ?? evaluation,
    panel,
    primaryRef,
    onSucceeded: succeeded,
    onDone,
    onResult,
    users,
    allowanceHours,
    onSendable: setSendable,
    activeTime,
    hostProps,
  };

  let form;
  if (shared) form = <SharedForm key={round} {...formProps} keptBreach={done?.breach ?? null} onReset={cancel} />;
  else if (chosen) form = <ChosenAction key={`${chosen}:${round}`} {...formProps} action={chosen} onClear={clear} onLocked={setCardsLocked} />;
  else {
    form = (
      <>
        <div>
          <Button ref={primaryRef} disabled>
            {NO_ACTION_LABEL}
          </Button>
        </div>
        <UnmetList lines={[CHOOSE_ACTION]} />
      </>
    );
  }

  return (
    <>
      <section
        ref={root}
        {...{ [SHORTCUT_REGION_ATTR]: '' }}
        aria-labelledby={`${panel.key}-panel-heading`}
        onKeyDown={onKeyDown}
        className="flex min-w-0 scroll-mt-24 flex-col gap-4 rounded-lg border border-border bg-surface p-4"
      >
        <h2 id={`${panel.key}-panel-heading`} tabIndex={-1} className="text-lg leading-7 font-semibold outline-none">
          {panel.heading}
        </h2>
        {Summary ? <Summary evaluation={current} /> : null}
        {showCards ? (
          <RadioGroup label="Action" labelHidden value={chosen && offered.includes(chosen) ? chosen : ''} onValueChange={setChosen}>
            {offered.map((key) => (
              <ActionCard key={key} action={key} definition={panel.actions[key]} shortcutsOn={shortcutsOn} disabled={cardsLocked} />
            ))}
          </RadioGroup>
        ) : null}
        {unknown.map((key) => (
          <p key={key} className="text-sm text-muted">{`An action this version of Groundline does not support: ${key}. Reload to update.`}</p>
        ))}
        {form}
      </section>
      {host === 'page' && !wide && !primaryInView ? <StickyActionBar label={barLabel} onActivate={activateBar} unavailable={!sendable} /> : null}
    </>
  );
}
