// Dialog and ConfirmDialog (Radix Dialog and AlertDialog): modal, focus
// trapped while open, Escape closes, focus returns to the trigger.
// ConfirmDialog names the effect in its confirm button, never "OK".
import { useCallback, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { AlertDialog as AlertPrimitive, Dialog as DialogPrimitive } from 'radix-ui';
import { cn } from './cn.js';
import { Button, IconButton } from './Button.jsx';

// The scrim behind every modal overlay is the declared --scrim token
// (Tailwind colour `scrim`), the same in both themes.
// @spec UI-DS-TOKEN-003, UI-DS-TOKEN-048
export const OVERLAY_SCRIM = 'fixed inset-0 z-50 bg-scrim transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none';
export const OVERLAY_TITLE = 'text-h2';
export const OVERLAY_DESCRIPTION = 'text-sm text-muted';

const CENTERED_PANEL =
  'fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 ' +
  'flex-col gap-4 overflow-y-auto rounded-xl border bg-surface-raised p-6 shadow-e3 outline-none ' +
  'transition-[opacity,scale] duration-150 ease-out starting:scale-95 starting:opacity-0 motion-reduce:transition-none';

/**
 * Open state for an overlay, controlled (`open` + `onOpenChange`) or not
 * (`defaultOpen`). `onBeforeClose`, when given, is asked before every close
 * (Escape, close button, scrim click); it returns true, false or a promise of
 * either. This is where a hosted registered form asks the unsaved-changes
 * guard (UI-NAV `useUnsavedChangesGuard`) before the overlay closes.
 * @spec UI-DS-OVERLAY-006
 */
export function useOverlayOpenState({ open, defaultOpen = false, onOpenChange, onBeforeClose }) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const controlled = open !== undefined;
  const current = controlled ? open : innerOpen;

  const apply = useCallback(
    (next) => {
      if (!controlled) setInnerOpen(next);
      if (onOpenChange) onOpenChange(next);
    },
    [controlled, onOpenChange],
  );

  const setOpen = useCallback(
    (next) => {
      if (!next && onBeforeClose) {
        Promise.resolve(onBeforeClose()).then((allowed) => {
          if (allowed) apply(false);
        });
        return;
      }
      apply(next);
    },
    [apply, onBeforeClose],
  );

  return [current, setOpen, apply];
}

// The close button sits in the title row in DOM order (no absolute
// positioning), so Tab reaches it where it is seen: after the title, before
// the body and the footer.
export function OverlayCloseButton({ className }) {
  return (
    <DialogPrimitive.Close asChild>
      <IconButton aria-label="Close" size={32} className={cn('shrink-0', className)}>
        <X aria-hidden="true" focusable="false" className="size-4" />
      </IconButton>
    </DialogPrimitive.Close>
  );
}

const refuseClose = () => false;

/**
 * Focus return when the opener is gone. Radix returns focus to the element focused before the overlay opened; when
 * that element has left the page (the overlay's own action removed its card or the bulk bar), focus moves to the
 * page's main region (`#main-content`) instead of falling to `<body>`. A host's own `onCloseAutoFocus` that
 * prevents the default keeps the choice. Only on the page the overlay opened on: an overlay unmounted by leaving the
 * page (another main region, or another routed page, whose top element in the main region replaces the one that held
 * the opener) moves no focus. Read from the DOM, since the router context is the only reader of the location.
 * @spec UI-DS-OVERLAY-011
 */
export function useFocusReturn({ onOpenAutoFocus, onCloseAutoFocus }) {
  const opened = useRef(null);
  return {
    onOpenAutoFocus: (event) => {
      const opener = document.activeElement;
      const self = event.target instanceof Element ? event.target : null;
      // The page's top element above the opener: a move to another route mounts a new one.
      opened.current = { opener, self, main: document.getElementById('main-content'), page: opener?.parentElement?.closest('#main-content > *') ?? null };
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event) => {
      onCloseAutoFocus?.(event);
      const { opener, self, main, page } = opened.current ?? {};
      const gone = opener && (opener === document.body || !opener.isConnected);
      if (event.defaultPrevented) return;
      // An overlay still open beneath this one (a dialog hosted by the pipeline side panel, opened from inside it or
      // together with it): the main region behind a modal overlay cannot take focus, so focus returns to the opener
      // when it is still in that overlay, otherwise to the overlay itself.
      const beneath = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => el !== self && !self?.contains(el) && !el.contains(self)).at(-1);
      if (beneath && (gone || beneath.contains(opener))) {
        event.preventDefault();
        if (!gone) return opener.focus();
        if (!beneath.hasAttribute('tabindex')) beneath.setAttribute('tabindex', '-1');
        beneath.focus();
        return;
      }
      if (!gone) return;
      if (!main || document.getElementById('main-content') !== main || (page && !page.isConnected)) return;
      event.preventDefault();
      main.focus();
    },
  };
}

// @spec UI-DS-OVERLAY-001, UI-DS-OVERLAY-002, UI-DS-OVERLAY-003, UI-DS-OVERLAY-011, UI-DS-A11Y-013, UI-DS-TOKEN-033, UI-DS-TOKEN-047, UI-DS-STYLE-012
export function Dialog({
  trigger,
  title,
  description,
  children,
  footer,
  open,
  defaultOpen,
  onOpenChange,
  onBeforeClose,
  dismissible = true,
  className,
  ref,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}) {
  const focusReturn = useFocusReturn({ onOpenAutoFocus, onCloseAutoFocus });
  // A dialog that is not dismissible has no Close button and refuses Escape and outside clicks.
  const [isOpen, setOpen] = useOverlayOpenState({
    open,
    defaultOpen,
    onOpenChange,
    onBeforeClose: dismissible ? onBeforeClose : refuseClose,
  });
  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={OVERLAY_SCRIM} />
        <DialogPrimitive.Content ref={ref} {...(description ? {} : { 'aria-describedby': undefined })} {...props} {...focusReturn} className={cn(CENTERED_PANEL, className)}>
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <DialogPrimitive.Title className={OVERLAY_TITLE}>{title}</DialogPrimitive.Title>
              {description ? <DialogPrimitive.Description className={OVERLAY_DESCRIPTION}>{description}</DialogPrimitive.Description> : null}
            </div>
            {dismissible ? <OverlayCloseButton /> : null}
          </div>
          {children}
          {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// @spec UI-DS-OVERLAY-001, UI-DS-OVERLAY-002, UI-DS-OVERLAY-003, UI-DS-OVERLAY-005, UI-DS-OVERLAY-010
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  confirmVariant = 'primary',
  unavailable = false,
  onConfirm,
  children,
  open,
  defaultOpen,
  onOpenChange,
  className,
  ref,
  ...props
}) {
  if (typeof confirmLabel !== 'string' || !confirmLabel.trim() || /^(ok|okay)$/i.test(confirmLabel.trim())) {
    throw new Error(`ConfirmDialog "${title}": confirmLabel must name the effect (for example "Delete draft"), never "OK".`);
  }
  const [isOpen, setOpen, apply] = useOverlayOpenState({
    open,
    defaultOpen,
    onOpenChange,
  });
  const [busy, setBusy] = useState(false);

  // onConfirm may return a promise; the dialog stays open while it runs and
  // when it resolves to false or rejects, so the caller can report the failure.
  const confirm = async () => {
    if (unavailable) return;
    setBusy(true);
    try {
      const result = await onConfirm?.();
      if (result !== false) apply(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertPrimitive.Root open={isOpen} onOpenChange={(next) => (busy && !next ? undefined : setOpen(next))}>
      {trigger ? <AlertPrimitive.Trigger asChild>{trigger}</AlertPrimitive.Trigger> : null}
      <AlertPrimitive.Portal>
        <AlertPrimitive.Overlay className={OVERLAY_SCRIM} />
        <AlertPrimitive.Content ref={ref} {...(description ? {} : { 'aria-describedby': undefined })} {...props} className={cn(CENTERED_PANEL, className)}>
          <div className="flex flex-col gap-1">
            <AlertPrimitive.Title className={OVERLAY_TITLE}>{title}</AlertPrimitive.Title>
            {description ? <AlertPrimitive.Description className={OVERLAY_DESCRIPTION}>{description}</AlertPrimitive.Description> : null}
          </div>
          {children}
          <div className="flex flex-wrap justify-end gap-2">
            <AlertPrimitive.Cancel asChild>
              <Button variant="secondary" disabled={busy}>
                {cancelLabel}
              </Button>
            </AlertPrimitive.Cancel>
            {/* aria-disabled, not disabled: an unavailable confirm stays focusable, so the reason above it is reachable. */}
            <Button variant={confirmVariant} loading={busy} aria-disabled={unavailable ? 'true' : undefined} onClick={confirm}>
              {confirmLabel}
            </Button>
          </div>
        </AlertPrimitive.Content>
      </AlertPrimitive.Portal>
    </AlertPrimitive.Root>
  );
}
