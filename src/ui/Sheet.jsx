// Sheet (Radix Dialog): a full-height side panel that slides in from the
// right edge, for side panels and editing. Modal: focus trapped while open,
// Escape closes, focus returns to the trigger.
import { X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { cn } from './cn.js';
import { IconButton } from './Button.jsx';
import { OVERLAY_DESCRIPTION, OVERLAY_SCRIM, OVERLAY_TITLE, useFocusReturn, useOverlayOpenState } from './Dialog.jsx';

const SHEET_PANEL =
  'fixed inset-y-0 right-0 z-50 flex h-full w-full max-w-lg flex-col rounded-l-xl border-l bg-surface-raised shadow-e3 outline-none ' +
  'translate-x-0 transition-transform duration-180 ease-out starting:translate-x-full motion-reduce:transition-none';

// @spec UI-DS-OVERLAY-001, UI-DS-OVERLAY-002, UI-DS-OVERLAY-003, UI-DS-OVERLAY-004, UI-DS-OVERLAY-011, UI-DS-TOKEN-033, UI-DS-TOKEN-047, UI-DS-STYLE-012
export function Sheet({
  trigger,
  title,
  description,
  children,
  footer,
  open,
  defaultOpen,
  onOpenChange,
  onBeforeClose,
  className,
  ref,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}) {
  const [isOpen, setOpen] = useOverlayOpenState({ open, defaultOpen, onOpenChange, onBeforeClose });
  const focusReturn = useFocusReturn({ onOpenAutoFocus, onCloseAutoFocus });
  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={OVERLAY_SCRIM} />
        <DialogPrimitive.Content
          ref={ref}
          {...(description ? {} : { 'aria-describedby': undefined })}
          {...props}
          {...focusReturn}
          className={cn(SHEET_PANEL, className)}
        >
          <div className="flex items-start justify-between gap-4 border-b px-6 py-4">
            <div className="flex min-w-0 flex-col gap-1">
              <DialogPrimitive.Title className={OVERLAY_TITLE}>{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className={OVERLAY_DESCRIPTION}>{description}</DialogPrimitive.Description>
              ) : null}
            </div>
            <DialogPrimitive.Close asChild>
              <IconButton aria-label="Close" size={32} className="shrink-0 after:absolute after:-inset-1 after:content-['']">
                <X aria-hidden="true" focusable="false" className="size-4" />
              </IconButton>
            </DialogPrimitive.Close>
          </div>
          {/* relative: absolutely positioned descendants (sr-only text) stay inside the scrolling body instead of overflowing the panel. */}
          <div className="relative flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t px-6 py-4">{footer}</div> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
