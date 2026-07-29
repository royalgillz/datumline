// Spinner: an indeterminate progress glyph. Decorative (aria-hidden) unless a
// label is given, in which case it is a polite status with that label. Never
// shown in place of an error (UI-DS-FEED-012). It rotates continuously, the
// one animation outside overlays and highlights; under
// prefers-reduced-motion: reduce the glyph is static (motion-reduce:
// animate-none) and the role and label stay as they are.
import { LoaderCircle } from 'lucide-react';
import { cn } from './cn.js';

// @spec UI-DS-PRIM-008, UI-DS-FEED-012, UI-DS-STYLE-016, UI-DS-STYLE-020
export function Spinner({ label, className, ref, ...props }) {
  const announced = typeof label === 'string' && label !== '';
  return (
    <span
      ref={ref}
      data-slot="spinner"
      role={announced ? 'status' : undefined}
      aria-hidden={announced ? undefined : 'true'}
      {...props}
      className={cn('inline-flex size-4 shrink-0 items-center justify-center', className)}
    >
      <LoaderCircle aria-hidden="true" focusable="false" className="size-full animate-spin motion-reduce:animate-none" />
      {announced ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}
