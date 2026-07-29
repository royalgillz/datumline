// <Score value />: an evaluation score formatted by formatScore ("77.4%"),
// in tabular numbers so digits line up in lists and summaries. A missing
// score reads "Not scored" in muted text.
import { cn } from './cn.js';
import { formatScore } from './format.js';

// @spec UI-DS-STYLE-002
export function Score({ value, className, ref, ...props }) {
  const text = formatScore(value);
  const scored = text.endsWith('%');
  return (
    <span ref={ref} data-slot="score" className={cn(scored ? 'tabular-nums' : 'text-muted', className)} {...props}>
      {text}
    </span>
  );
}
