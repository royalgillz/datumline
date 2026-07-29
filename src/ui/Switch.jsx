// Switch (Radix) inside a Field: role switch named by the Field label,
// toggled by click and by Space. The 40 by 24 px track is its hit area.
import { Switch as SwitchPrimitive } from 'radix-ui';
import { cn } from './cn.js';
import { useFieldControl } from './Field.jsx';

// @spec UI-DS-FORM-005, UI-DS-FORM-028, UI-DS-PRIM-016, UI-DS-TOKEN-007, UI-DS-STYLE-016
export function Switch({ className, ref, ...props }) {
  const fieldProps = useFieldControl('Switch', props);
  return (
    <SwitchPrimitive.Root
      ref={ref}
      data-slot="switch"
      {...props}
      {...fieldProps}
      className={cn(
        'group relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-control bg-bg',
        // A rectangular hit area exactly over the rounded track (its border box),
        // so the track's corners count too and nothing overflows the control.
        "after:absolute after:-inset-px after:content-['']",
        'data-[state=checked]:border-brand data-[state=checked]:bg-brand',
        'aria-invalid:border-status-danger-fg',
        'disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          // The thumb moves without a transition: a control state change is
          // neither an overlay nor a highlight (UI-DS-STYLE-016).
          'pointer-events-none block size-4 translate-x-0.5 rounded-full bg-muted',
          'data-[state=checked]:translate-x-5 data-[state=checked]:bg-on-brand',
        )}
      />
    </SwitchPrimitive.Root>
  );
}
// Field lays an inline control out first, with its label beside it.
Switch.fieldLayout = 'inline';
