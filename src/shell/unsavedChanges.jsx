// The unsaved-changes registry (shell-and-navigation design, Unsaved-Changes
// Guard): forms register while mounted; the router, overlays, side panels,
// sign-out and forced navigation ask it before they move away from a dirty
// form. The provider renders its dialogs itself: the unsaved-changes dialog,
// the sign-out warning, the pending-intent confirmation and the
// forced-navigation dialog. It sits outside the router, so the router's
// navigate and hash listener reach it; a form reaches the boot (for the record
// hold) through its own session.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../app/session.jsx';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { ACTION_LABELS, label } from '../ui/labels.js';
import { ForcedNavigationDialog } from './ForcedNavigationDialog.jsx';

const RegistryContext = createContext(null);
// Whether any registered form is dirty, for the top-bar save indicator (UI-NAV-SAVE-018).
const AnyDirtyContext = createContext(false);

// Intents that carry no evaluation action label (the notification intents).
const INTENT_LABELS = Object.freeze({ markRead: 'Mark notification as read', markAllRead: 'Mark all notifications as read' });

const listFormat = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

function intentLabel(action) {
  if (Object.hasOwn(INTENT_LABELS, action)) return label(INTENT_LABELS, action);
  return label(ACTION_LABELS, action === 'create' ? 'update' : action);
}

/** Focus `ref` instead of the dialog's first control when it opens (the default-focus rule). */
function focusOn(ref) {
  return (event) => {
    event.preventDefault();
    ref.current?.focus();
  };
}

/**
 * Return focus where it was when the dialog opened (Stay keeps a hosting
 * sheet open with focus where it was); these dialogs have no trigger.
 */
function useReturnFocus() {
  const [previous] = useState(() => (typeof document === 'undefined' ? null : document.activeElement));
  return (event) => {
    event.preventDefault();
    if (previous?.isConnected) previous.focus();
  };
}

/**
 * "Leave without saving?" naming each dirty form: Stay (default focus), Save
 * and leave only when every dirty form has `save` (it completes only after
 * every save is confirmed; a failed save keeps the dialog and the form
 * dirty), and Leave without saving. Escape and the close button are Stay.
 * @spec UI-NAV-DIRTY-004, UI-NAV-DIRTY-006, UI-NAV-DIRTY-007, UI-NAV-DIRTY-008, UI-NAV-DIRTY-009, UI-NAV-DIRTY-010, UI-NAV-DIRTY-021, UI-NAV-DIRTY-022, UI-NAV-DIRTY-023
 */
export function UnsavedChangesDialog({ forms, onStay, onLeave, onSaved = onLeave }) {
  const stay = useRef(null);
  const returnFocus = useReturnFocus();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const canSave = forms.every((form) => typeof form.entry.current.save === 'function');

  const saveAndLeave = async () => {
    setSaving(true);
    setFailed(false);
    const results = await Promise.allSettled(forms.map((form) => form.entry.current.save()));
    if (results.every((result) => result.status === 'fulfilled')) {
      onSaved();
      return;
    }
    setSaving(false);
    setFailed(true);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => (!open && !saving ? onStay() : undefined)}
      title="Leave without saving?"
      description={`You have unsaved changes in ${listFormat.format(forms.map((form) => form.entry.current.label))}.`}
      onOpenAutoFocus={focusOn(stay)}
      onCloseAutoFocus={returnFocus}
      footer={
        <>
          <Button ref={stay} variant="secondary" disabled={saving} onClick={onStay}>
            Stay
          </Button>
          {canSave ? (
            <Button variant="secondary" loading={saving} onClick={saveAndLeave}>
              Save and leave
            </Button>
          ) : null}
          <Button variant="danger" disabled={saving} onClick={onLeave}>
            Leave without saving
          </Button>
        </>
      }
    >
      {failed ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          Not every change was saved. Stay to review them, or leave without saving.
        </p>
      ) : null}
    </Dialog>
  );
}

/**
 * The sign-out warning before DATA's pending-intent check and IAM's sign-out
 * call: each dirty form by label, Stay signed in (default focus) and Sign out
 * and discard.
 * @spec UI-NAV-DIRTY-016, UI-NAV-DIRTY-024, UI-NAV-SESSION-008
 */
export function SignOutWarning({ forms, onStay, onDiscard }) {
  const stay = useRef(null);
  const returnFocus = useReturnFocus();
  return (
    <Dialog
      open
      onOpenChange={(open) => (!open ? onStay() : undefined)}
      title={
        <>
          {/* The trailing space keeps the title and the description one sentence pair in the dialog's text. */}
          Sign out without saving?{' '}
        </>
      }
      description="These forms have unsaved changes:"
      onOpenAutoFocus={focusOn(stay)}
      onCloseAutoFocus={returnFocus}
      footer={
        <>
          <Button ref={stay} variant="secondary" onClick={onStay}>
            Stay signed in
          </Button>
          <Button variant="danger" onClick={onDiscard}>
            Sign out and discard
          </Button>
        </>
      }
    >
      <ul className="list-disc pl-6 text-sm">
        {forms.map((form) => (
          <li key={form.id}>{form.entry.current.label}</li>
        ))}
      </ul>
    </Dialog>
  );
}

/**
 * DATA's pending-intent rule at sign-out: the failed, unsent intents listed,
 * Stay signed in (default focus) and Sign out and discard changes.
 * @spec UI-NAV-SESSION-008
 */
function PendingIntentsDialog({ intents, onStay, onDiscard }) {
  const stay = useRef(null);
  const returnFocus = useReturnFocus();
  return (
    <Dialog
      open
      onOpenChange={(open) => (!open ? onStay() : undefined)}
      title="Sign out and discard changes that were not saved?"
      description="These changes failed and were not sent. Signing out discards them:"
      onOpenAutoFocus={focusOn(stay)}
      onCloseAutoFocus={returnFocus}
      footer={
        <>
          <Button ref={stay} variant="secondary" onClick={onStay}>
            Stay signed in
          </Button>
          <Button variant="danger" onClick={onDiscard}>
            Sign out and discard changes
          </Button>
        </>
      }
    >
      <ul className="list-disc pl-6 text-sm">
        {intents.map((intent) => (
          <li key={intent.key}>
            {intentLabel(intent.action)}
            {intent.failure?.message ? <span className="text-muted">{`: ${intent.failure.message}`}</span> : null}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/**
 * The registry and its dialogs. Inside the SessionProvider's reach of the
 * forms, outside the router. Blocks `beforeunload` while any form is dirty,
 * except after `discardAll()` (the confirmed new-version Reload, the
 * UserSwitched Reload, a different-user sign-in).
 * @spec UI-NAV-DIRTY-001, UI-NAV-DIRTY-002, UI-NAV-DIRTY-017, UI-NAV-DIRTY-018, UI-NAV-DIRTY-019, UI-NAV-FORCED-005, UI-NAV-FORCED-009, UI-NAV-BOOT-044
 * @spec UI-NAV-DIRTY-025
 */
export function UnsavedChangesProvider({ children }) {
  const forms = useRef(new Map()); // id -> ref of { label, isDirty, save, text }
  const discarded = useRef(new Set()); // ids whose input was discarded unshown
  const [prompt, setPrompt] = useState(null);
  const [dirtyIds, setDirtyIds] = useState(() => new Set());
  const current = useRef(null);

  const dirtyForms = useCallback((ids) => {
    const list = [];
    for (const [id, entry] of forms.current) {
      if (ids && !ids.includes(id)) continue;
      // A form holding typed input outside its dirty state counts as dirty here (UI-NAV-DIRTY-025), never for the
      // save indicator (markDirty). A discarded form counts again once it is clean and then edited anew.
      if (!entry.current.isDirty && !entry.current.holdsInput) discarded.current.delete(id);
      else if (!discarded.current.has(id)) list.push({ id, entry });
    }
    return list;
  }, []);

  // One prompt at a time: a newer one answers the open one with its cancel value.
  const ask = useCallback((next) => {
    current.current?.resolve(current.current.cancel);
    return new Promise((resolve) => {
      const entry = {
        ...next,
        resolve: (value) => {
          if (current.current !== entry) return;
          current.current = null;
          setPrompt(null);
          resolve(value);
        },
      };
      current.current = entry;
      // Shown in an update of its own, never inside the commit whose effect asked (a forced move
      // after Refreshing asks from a layout effect), so its focus move runs outside that commit.
      queueMicrotask(() => {
        if (current.current === entry) setPrompt(entry);
      });
    });
  }, []);

  const api = useMemo(
    () => ({
      register(id, entry) {
        forms.current.set(id, entry);
        return () => {
          if (forms.current.get(id) === entry) forms.current.delete(id);
          discarded.current.delete(id);
        };
      },
      /** A registered form reports a change to dirty; the returned function reports it clean again. */
      markDirty(id) {
        setDirtyIds((old) => new Set(old).add(id));
        return () =>
          setDirtyIds((old) => {
            const next = new Set(old);
            next.delete(id);
            return next;
          });
      },
      hasDirty: (ids) => dirtyForms(ids).length > 0,
      /** @spec UI-NAV-DIRTY-005, UI-NAV-DIRTY-013, UI-NAV-DIRTY-014, UI-NAV-DIRTY-015, UI-DS-OVERLAY-006 */
      confirm(ids) {
        const dirty = dirtyForms(ids);
        if (dirty.length === 0) return Promise.resolve(true);
        // A leave question already open keeps its own answer; a second move waits for none.
        if (current.current) return Promise.resolve(false);
        // Leaving without saving discards the input, so the move that asked is not asked again;
        // a confirmed save made the saved state the baseline, so nothing is masked.
        return ask({ kind: 'leave', forms: dirty, cancel: false }).then((answer) => {
          if (answer === true) for (const { id } of dirty) discarded.current.add(id);
          return answer !== false;
        });
      },
      confirmSignOut() {
        const dirty = dirtyForms();
        if (dirty.length === 0) return Promise.resolve(true);
        return ask({ kind: 'signOut', forms: dirty, cancel: false });
      },
      confirmDiscardIntents(intents) {
        if (!intents?.length) return Promise.resolve(true);
        return ask({ kind: 'intents', intents, cancel: false });
      },
      /** A forced move: with dirty forms, the dialog with their typed text; resolves on Continue. */
      forcedMove(reason) {
        const dirty = dirtyForms();
        if (dirty.length === 0) return Promise.resolve(true);
        const shown = dirty.map(({ id, entry }) => {
          const { label: formLabel, text, preservedText } = entry.current;
          return { id, label: formLabel, text: String((text ?? preservedText)?.() ?? '') };
        });
        return ask({ kind: 'forced', reason, forms: shown, cancel: true }).then(() => {
          for (const { id } of dirty) discarded.current.add(id);
          return true;
        });
      },
      /** The typed text of every dirty form, for a page that keeps it on screen once the form is gone (UI-NAV-GUARD-008). */
      dirtyTexts() {
        return dirtyForms().map(({ id, entry }) => {
          const { label: formLabel, text, preservedText } = entry.current;
          return { id, label: formLabel, text: String((text ?? preservedText)?.() ?? '') };
        });
      },
      /** Every dirty form's label and its own save action (null when it has none), for the inactivity dialog (IAM-IDLE-011). */
      dirtySaves() {
        return dirtyForms().map(({ id, entry }) => ({
          id,
          label: entry.current.label,
          save: typeof entry.current.save === 'function' ? () => entry.current.save() : null,
        }));
      },
      /** Discard every registered form's input unshown: no prompt and no beforeunload for them. */
      discardAll() {
        for (const id of forms.current.keys()) discarded.current.add(id);
      },
    }),
    [ask, dirtyForms],
  );

  useEffect(() => {
    const onBeforeUnload = (event) => {
      if (dirtyForms().length === 0) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirtyForms]);

  let dialog = null;
  if (prompt?.kind === 'leave') {
    dialog = (
      <UnsavedChangesDialog
        forms={prompt.forms}
        onStay={() => prompt.resolve(false)}
        onLeave={() => prompt.resolve(true)}
        onSaved={() => prompt.resolve('saved')}
      />
    );
  } else if (prompt?.kind === 'signOut') {
    dialog = <SignOutWarning forms={prompt.forms} onStay={() => prompt.resolve(false)} onDiscard={() => prompt.resolve(true)} />;
  } else if (prompt?.kind === 'intents') {
    dialog = <PendingIntentsDialog intents={prompt.intents} onStay={() => prompt.resolve(false)} onDiscard={() => prompt.resolve(true)} />;
  } else if (prompt?.kind === 'forced') {
    dialog = <ForcedNavigationDialog reason={prompt.reason} forms={prompt.forms} onContinue={() => prompt.resolve(true)} />;
  }

  return (
    <RegistryContext.Provider value={api}>
      <AnyDirtyContext.Provider value={dirtyIds.size > 0}>
        {children}
        {dialog}
      </AnyDirtyContext.Provider>
    </RegistryContext.Provider>
  );
}

/** The registry, or null outside an UnsavedChangesProvider (the shell preview, component tests). */
export function useUnsavedChangesRegistry() {
  return useContext(RegistryContext);
}

/** Whether any form registered in the enclosing registry is dirty; false outside one. */
export function useAnyFormDirty() {
  return useContext(AnyDirtyContext);
}

/**
 * Register a form while it is mounted. `isDirty` is given on every render
 * (its input differs from the last state the server confirmed); `save()`
 * resolves on a 2xx and rejects otherwise; `text()` returns the typed values
 * (`preservedText` is accepted as the same function). While dirty, or while
 * `holdsRecord` is true when given (typed input outside the dirty state, such
 * as the scoring form's review step), the record at `recordKey` (its read
 * path) is held in the boot's cache.
 * @spec UI-NAV-DIRTY-001, UI-NAV-DIRTY-002, UI-NAV-DIRTY-020, DATA-LOAD-009, DATA-LOAD-010, IAM-CLIENT-019
 */
export function useUnsavedChanges({ id, label: formLabel, isDirty, save, text, preservedText, recordKey, holdsRecord }) {
  const registry = useContext(RegistryContext);
  const { boot } = useSession();
  const entry = useRef(null);
  entry.current = { label: formLabel, isDirty: Boolean(isDirty), holdsInput: Boolean(holdsRecord), save, text: text ?? preservedText };

  useEffect(() => registry?.register(id, entry), [registry, id]);

  const dirty = Boolean(isDirty);
  useEffect(() => (dirty ? registry?.markDirty(id) : undefined), [registry, id, dirty]);
  const holding = Boolean(holdsRecord ?? isDirty);
  useEffect(() => {
    const cache = boot?.cache;
    if (!holding || !recordKey || !cache?.holdRecord) return undefined;
    cache.holdRecord(recordKey);
    return () => cache.releaseRecord?.(recordKey);
  }, [boot, recordKey, holding]);
}

/**
 * `confirm(ids?)`: a promise of true when the named forms (every registered
 * form when omitted) are clean or the user leaves, false on Stay. A Sheet or
 * Dialog hosting a registered form passes it to `onBeforeClose`; a side panel
 * calls it before its content changes.
 * @spec UI-NAV-DIRTY-013, UI-NAV-DIRTY-014, UI-NAV-DIRTY-015, UI-DS-OVERLAY-006
 */
export function useUnsavedChangesGuard() {
  const registry = useContext(RegistryContext);
  return useCallback((ids) => (registry ? registry.confirm(ids) : Promise.resolve(true)), [registry]);
}
