// Checkbox (Radix) inside a Field: role checkbox named by the Field label,
// toggled by click, by its label and by Space, with a hit area of at least
// 24 by 24 CSS px. The Radix root is the 24 px hit area itself and draws the
// 20 px box inside it, so the hit area never overflows its layout box.
import { Checkbox as CheckboxPrimitive } from 'radix-ui';
import { Check, Minus } from 'lucide-react';
import { cn } from './cn.js';
import { useFieldControl } from './Field.jsx';

// @spec UI-DS-FORM-005, UI-DS-FORM-028, UI-DS-PRIM-016, UI-DS-TOKEN-006, UI-DS-TOKEN-007
export function Checkbox({ className, ref, ...props }) {
  const fieldProps = useFieldControl('Checkbox', props);
  return (
    <CheckboxPrimitive.Root
      ref={ref}
      data-slot="checkbox"
      {...props}
      {...fieldProps}
      className={cn(
        'peer group/checkbox relative inline-flex size-6 shrink-0 items-center justify-center rounded-sm',
        // A rectangular layer over the whole root, so its rounded corners still hit.
        "after:absolute after:inset-0 after:content-['']",
        'disabled:cursor-not-allowed',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          // The --on-brand ink is set only with the --brand fill it is paired
          // with (UI-DS-TOKEN-040); unchecked, the box shows no glyph.
          'inline-flex size-5 items-center justify-center rounded-sm border border-control bg-surface',
          'group-data-[state=checked]/checkbox:border-brand group-data-[state=checked]/checkbox:bg-brand group-data-[state=checked]/checkbox:text-on-brand',
          'group-data-[state=indeterminate]/checkbox:border-brand group-data-[state=indeterminate]/checkbox:bg-brand group-data-[state=indeterminate]/checkbox:text-on-brand',
          'group-aria-invalid/checkbox:border-status-danger-fg',
          // Disabled: the boundary stays --border-control (UI-DS-TOKEN-007); the
          // fill and ink dim.
          'group-disabled/checkbox:bg-bg group-disabled/checkbox:text-disabled',
        )}
      >
        <CheckboxPrimitive.Indicator className="group inline-flex items-center justify-center">
          <Check aria-hidden="true" focusable="false" className="size-4 group-data-[state=indeterminate]:hidden" strokeWidth={3} />
          <Minus aria-hidden="true" focusable="false" className="hidden size-4 group-data-[state=indeterminate]:block" strokeWidth={3} />
        </CheckboxPrimitive.Indicator>
      </span>
    </CheckboxPrimitive.Root>
  );
}
// Field lays an inline control out first, with its label beside it.
Checkbox.fieldLayout = 'inline';
