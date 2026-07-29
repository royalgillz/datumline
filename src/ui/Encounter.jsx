// <Encounter content recordKey />: an evaluation's encounter date and time,
// formatted by formatEncounter (UI-DS, Formatting). When formatEncounter
// finds no encounterLocal, the "Not recorded" text renders muted.
import { cn } from './cn.js';
import { formatEncounter, NOT_RECORDED } from './format.js';

// @spec UI-DS-FMT-014
export function Encounter({ content, recordKey, className, ref, ...props }) {
  const value = formatEncounter(content, { recordKey });
  const empty = value === NOT_RECORDED;
  return (
    <span ref={ref} className={cn(empty ? 'text-muted' : 'tabular-nums', className)} {...props}>
      {value}
    </span>
  );
}
