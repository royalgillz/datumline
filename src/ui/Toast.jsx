// Toast: in-house provider. Success and info toasts announce through a
// polite role="status" region; failure toasts through an assertive
// role="alert" region. Success and info leave after a few seconds (paused
// while focused or under a pointer that moved after they appeared); failures
// stay until dismissed.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, Info, OctagonAlert, X } from 'lucide-react';
import { cn } from './cn.js';
import { Button, IconButton } from './Button.jsx';

const ToastContext = createContext(null);

const DEFAULT_DURATION_MS = 5000;
const MAX_TOASTS = 5;

const VARIANT_STYLE = Object.freeze({
  success: { Icon: CircleCheck, ink: 'text-status-success-fg' },
  info: { Icon: Info, ink: 'text-status-info-fg' },
  error: { Icon: OctagonAlert, ink: 'text-status-danger-fg' },
});

function variantOf(variant) {
  return Object.hasOwn(VARIANT_STYLE, variant) ? variant : 'info';
}

let nextToastId = 0;

// @spec UI-DS-FEED-001, UI-DS-FEED-002, UI-DS-TOKEN-033, UI-DS-TOKEN-047, UI-DS-A11Y-021
export function ToastProvider({ children, duration = DEFAULT_DURATION_MS }) {
  const [toasts, setToasts] = useState([]);
  const timers = useRef(new Map());

  const clearTimer = useCallback((id) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const dismiss = useCallback(
    (id) => {
      clearTimer(id);
      setToasts((list) => list.filter((t) => t.id !== id));
    },
    [clearTimer],
  );

  const schedule = useCallback(
    (item) => {
      clearTimer(item.id);
      if (item.variant === 'error' || item.duration === Infinity) return;
      timers.current.set(
        item.id,
        setTimeout(() => dismiss(item.id), item.duration),
      );
    },
    [clearTimer, dismiss],
  );

  const toast = useCallback(
    ({ variant, title, description, action, duration: itemDuration } = {}) => {
      nextToastId += 1;
      const item = {
        id: `toast-${nextToastId}`,
        variant: variantOf(variant),
        title,
        description,
        action,
        duration: itemDuration ?? duration,
      };
      setToasts((list) => {
        const next = [...list, item];
        for (const dropped of next.slice(0, Math.max(0, next.length - MAX_TOASTS))) clearTimer(dropped.id);
        return next.slice(-MAX_TOASTS);
      });
      schedule(item);
      return item.id;
    },
    [clearTimer, duration, schedule],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) clearTimeout(timer);
      map.clear();
    };
  }, []);

  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);
  const polite = toasts.filter((t) => t.variant !== 'error');
  const assertive = toasts.filter((t) => t.variant === 'error');
  const itemProps = { dismiss, pause: clearTimer, resume: schedule };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        <div role="alert" aria-live="assertive" className="flex flex-col gap-2">
          {assertive.map((t) => (
            <ToastItem key={t.id} item={t} {...itemProps} />
          ))}
        </div>
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          {polite.map((t) => (
            <ToastItem key={t.id} item={t} {...itemProps} />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

/**
 * One toast; its timer pauses while it holds focus or while a pointer that moved over it stays over it, so a
 * pointer resting where the toast appears never holds it open.
 * @spec UI-DS-FEED-017
 */
function ToastItem({ item, dismiss, pause, resume }) {
  const { Icon, ink } = VARIANT_STYLE[item.variant];
  const holds = useRef({ pointer: false, focus: false });
  const hold = (key, on) => {
    const before = holds.current.pointer || holds.current.focus;
    holds.current = { ...holds.current, [key]: on };
    const after = holds.current.pointer || holds.current.focus;
    if (after && !before) pause(item.id);
    else if (before && !after) resume(item);
  };
  return (
    <div
      className={cn(
        'pointer-events-auto flex items-start gap-3 rounded-lg border bg-surface-raised p-4 text-sm shadow-e2',
        'transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none',
      )}
      // A pointer move, not an enter: a toast appearing under a resting pointer gets an enter without a move.
      onPointerMove={() => hold('pointer', true)}
      onPointerLeave={() => hold('pointer', false)}
      onFocus={() => hold('focus', true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hold('focus', false);
      }}
    >
      {/* A 20 px box (one text-sm line) centres the 16 px icon on the first
          line with no off-scale margin (UI-DS-STYLE-007). */}
      <span aria-hidden="true" className="flex h-5 shrink-0 items-center">
        <Icon aria-hidden="true" focusable="false" className={cn('size-4', ink)} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {item.title ? <p className="font-medium">{item.title}</p> : null}
        {item.description ? <p className="text-muted">{item.description}</p> : null}
        {item.action ? (
          <div>
            <Button
              variant="link"
              size={32}
              onClick={() => {
                item.action.onClick?.();
                dismiss(item.id);
              }}
            >
              {item.action.label}
            </Button>
          </div>
        ) : null}
      </div>
      <IconButton aria-label="Dismiss notification" size={32} className="-my-1 shrink-0" onClick={() => dismiss(item.id)}>
        <X aria-hidden="true" focusable="false" className="size-4" />
      </IconButton>
    </div>
  );
}

/** Returns `{ toast({ variant, title, description, action, duration }), dismiss(id) }`. */
export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside a ToastProvider.');
  return context;
}
