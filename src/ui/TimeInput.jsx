// TimeInput: a time of day in a program calendar's zone (the business window
// of the SLA calendar proposal). A native time input in quarter-hour steps
// holding a wall-clock "HH:mm" value, with the visible zone suffix of
// DateTimeInput joined to its description.
import { useId } from 'react';
import { cn } from './cn.js';
import { wallClockInZone } from './DateTimeInput.jsx';
import { useFieldControl } from './Field.jsx';
import { CONTROL_CLASSES } from './Input.jsx';

// @spec UI-DS-FORM-005, UI-DS-FORM-049
export function TimeInput({ timeZone, className, onChange, ref, ...props }) {
  const suffixId = useId();
  const fieldProps = useFieldControl('TimeInput', props, [suffixId]);
  const zone = wallClockInZone(undefined, timeZone)?.zone ?? timeZone;
  return (
    <div data-slot="time-input" className="flex items-center gap-2">
      <input
        ref={ref}
        data-slot="time-input-control"
        type="time"
        step="900"
        {...props}
        {...fieldProps}
        onChange={onChange}
        className={cn(CONTROL_CLASSES, 'h-9 tabular-nums', className)}
      />
      <span id={suffixId} title={timeZone} className="shrink-0 text-sm whitespace-nowrap text-muted">
        <span className="sr-only">Time zone</span> {zone}
      </span>
    </div>
  );
}
