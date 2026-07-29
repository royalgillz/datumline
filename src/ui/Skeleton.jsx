// Skeleton: a placeholder block shown only while a first load is pending,
// never in place of an error. Hidden from assistive technology; the owning
// region announces its own loading state.
import { cn } from './cn.js';

// A static block: --text at 10% reads on both --bg and --surface in either
// theme, so the --border divider token stays a divider (UI-DS-TOKEN-006),
// and nothing animates outside overlays and highlights (UI-DS-STYLE-016).
// @spec UI-DS-FEED-011, UI-DS-FEED-012, UI-DS-TOKEN-006, UI-DS-STYLE-016
export function Skeleton({ className, ref, ...props }) {
  return (
    <div
      ref={ref}
      data-slot="skeleton"
      aria-hidden="true"
      {...props}
      className={cn('h-4 w-full rounded-md bg-text/10', className)}
    />
  );
}
