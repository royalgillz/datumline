// Select (Radix Select) inside a Field: shows the selected item's label (never
// its value), the placeholder while empty, typeahead and arrow keys, Escape
// and outside click close, and a check mark on the selected item.
import { Select as SelectPrimitive } from 'radix-ui';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from './cn.js';
import { useFieldControl } from './Field.jsx';

// @spec UI-DS-FORM-005, UI-DS-FORM-018, UI-DS-FORM-019, UI-DS-FORM-020, UI-DS-FORM-021, UI-DS-FORM-022, UI-DS-PRIM-016, UI-DS-TOKEN-033, UI-DS-TOKEN-047, UI-DS-TOKEN-051
export function Select(allProps) {
  const {
    options = [],
    value,
    defaultValue,
    onValueChange,
    placeholder,
    name,
    disabled,
    className,
    contentClassName,
    ref,
    ...props
  } = allProps;
  const fieldProps = useFieldControl('Select', props);
  // A caller that passes `value` (even undefined) controls the select; an
  // empty value shows the placeholder.
  const controlled = Object.hasOwn(allProps, 'value');
  const rootValue = controlled ? { value: value ?? '' } : { defaultValue };

  return (
    <SelectPrimitive.Root {...rootValue} onValueChange={onValueChange} name={name} disabled={disabled}>
      <SelectPrimitive.Trigger
        ref={ref}
        data-slot="select-trigger"
        {...props}
        {...fieldProps}
        className={cn(
          'inline-flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-control bg-surface px-3 text-left text-sm text-text',
          'data-placeholder:text-muted aria-invalid:border-status-danger-fg',
          'disabled:cursor-not-allowed disabled:bg-bg disabled:text-disabled',
          className,
        )}
      >
        <span className="min-w-0 truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDown aria-hidden="true" focusable="false" className="size-4 shrink-0 text-muted" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            'z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden',
            'rounded-lg border border-border bg-surface-raised text-sm text-text shadow-e2',
            contentClassName,
          )}
        >
          <SelectPrimitive.Viewport className="p-1">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className={cn(
                  'relative flex min-h-9 cursor-default items-center rounded-md py-2 pr-3 pl-8 select-none focus-visible:-outline-offset-2',
                  'data-highlighted:bg-brand-subtle data-highlighted:text-text data-disabled:text-disabled',
                )}
              >
                <span className="absolute left-2 inline-flex size-4 items-center justify-center">
                  <SelectPrimitive.ItemIndicator>
                    <Check aria-hidden="true" focusable="false" className="size-4 text-brand" />
                  </SelectPrimitive.ItemIndicator>
                </span>
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
