// MrnText: a patient identifier, rendered only through formatMrn (UI-DS), in
// the ID font stack like every other identifier.
import { cn } from './cn.js';
import { formatMrn } from './format.js';

// @spec UI-DS-FMT-023, UI-DS-STYLE-003
export function MrnText({ view, className, ref, ...props }) {
  return (
    <span ref={ref} className={cn('font-mono tabular-nums', className)} {...props}>
      {formatMrn(view)}
    </span>
  );
}
