// Kbd: a keyboard key or shortcut hint, for example "Ctrl+K" beside the
// search trigger (UI-DS Primitives, UI-NAV palette shortcut).
import { cn } from './cn.js';

// @spec UI-DS-PRIM-001
export function Kbd({ className, ref, ...props }) {
  return (
    <kbd
      ref={ref}
      className={cn(
        'inline-flex min-w-5 items-center justify-center rounded border border-border bg-bg px-1 font-mono text-xs font-medium text-muted',
        className,
      )}
      {...props}
    />
  );
}
