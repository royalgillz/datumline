// RadioGroup and SegmentedControl (Radix RadioGroup): role="radiogroup"
// named by a visible group label, a single tab stop, arrow keys that move
// focus to and select the adjacent option, and the selected state exposed
// through aria-checked. Each refuses to render without a group label.
import { useId } from 'react';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import { cn } from './cn.js';
import { FieldError, FieldHint } from './Field.jsx';

function hasContent(value) {
  return value !== undefined && value !== null && value !== false && value !== '';
}

function joinIds(...ids) {
  const joined = ids.filter(Boolean).join(' ');
  return joined || undefined;
}

function requireGroupLabel(component, label, props) {
  if (hasContent(label) || hasContent(props['aria-label']) || hasContent(props['aria-labelledby'])) return;
  throw new Error(`${component} requires a group label (the label prop).`);
}

// Shared frame: the group label, an optional hint and error, and the Radix root.
function GroupFrame({
  component,
  label,
  labelHidden = false,
  hint,
  error,
  required = false,
  className,
  rootClassName,
  children,
  ref,
  ...props
}) {
  requireGroupLabel(component, label, props);
  const baseId = useId();
  const labelId = hasContent(label) ? `${baseId}-label` : undefined;
  const hintId = hasContent(hint) ? `${baseId}-hint` : undefined;
  const errorId = hasContent(error) ? `${baseId}-error` : undefined;
  return (
    <div data-slot="radio-group-field" className={cn('flex flex-col gap-2', className)}>
      {labelId ? (
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span id={labelId} className={cn('text-sm font-medium text-muted', labelHidden && 'sr-only')}>
            {label}
          </span>
          {required && !labelHidden ? (
            <span aria-hidden="true" className="text-xs leading-4 font-medium text-muted">
              Required
            </span>
          ) : null}
        </div>
      ) : null}
      {hintId ? <FieldHint id={hintId}>{hint}</FieldHint> : null}
      <RadioGroupPrimitive.Root
        ref={ref}
        aria-labelledby={labelId}
        required={required}
        {...props}
        aria-describedby={joinIds(hintId, props['aria-describedby'], errorId)}
        aria-invalid={errorId ? true : props['aria-invalid']}
        className={rootClassName}
      >
        {children}
      </RadioGroupPrimitive.Root>
      {errorId ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}

// @spec UI-DS-FORM-005, UI-DS-FORM-025, UI-DS-FORM-026, UI-DS-FORM-027, UI-DS-A11Y-002, UI-DS-PRIM-016
export function RadioGroup({ className, groupClassName, children, ...props }) {
  return (
    <GroupFrame
      component="RadioGroup"
      className={className}
      rootClassName={cn('flex flex-col gap-4', groupClassName)}
      {...props}
    >
      {children}
    </GroupFrame>
  );
}

export function RadioGroupItem({ value, label, description, disabled, className, id: idProp, ref, ...props }) {
  const generated = useId();
  const id = idProp || `radio${generated}`;
  const descriptionId = hasContent(description) ? `${id}-description` : undefined;
  return (
    <div data-slot="radio-option" className="flex items-start gap-2">
      <RadioGroupPrimitive.Item
        ref={ref}
        id={id}
        value={value}
        disabled={disabled}
        aria-describedby={descriptionId}
        {...props}
        className={cn(
          // The 24 px item is the hit area; it draws the 20 px circle inside it,
          // so the hit area never overflows the option row.
          'group/radio relative inline-flex size-6 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed',
          // A rectangular layer over the whole item, so its rounded corners still hit.
          "after:absolute after:inset-0 after:content-['']",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex size-5 items-center justify-center rounded-full border border-control bg-surface',
            // Disabled: the boundary stays --border-control; the fill dims.
            'group-data-[state=checked]/radio:border-brand group-disabled/radio:bg-bg',
          )}
        >
          <RadioGroupPrimitive.Indicator className="block size-2.5 rounded-full bg-brand" />
        </span>
      </RadioGroupPrimitive.Item>
      <div className="flex min-w-0 flex-col">
        <label htmlFor={id} className={cn('flex min-h-6 items-center text-sm text-text', disabled && 'text-disabled')}>
          {label}
        </label>
        {descriptionId ? (
          <span id={descriptionId} className="text-sm text-muted">
            {description}
          </span>
        ) : null}
      </div>
    </div>
  );
}

// @spec UI-DS-FORM-005, UI-DS-FORM-025, UI-DS-FORM-026, UI-DS-FORM-027, UI-DS-A11Y-002, UI-DS-PRIM-016
export function SegmentedControl({ options = [], className, groupClassName, ...props }) {
  return (
    <GroupFrame
      component="SegmentedControl"
      className={className}
      rootClassName={cn('inline-flex w-fit flex-wrap gap-1 rounded-lg border border-control bg-bg p-1', groupClassName)}
      {...props}
    >
      {options.map((option) => (
        <RadioGroupPrimitive.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          aria-label={option.ariaLabel}
          className={cn(
            'inline-flex h-8 items-center justify-center rounded-md px-3 text-sm font-medium whitespace-nowrap text-muted',
            'data-[state=checked]:bg-surface data-[state=checked]:font-semibold data-[state=checked]:text-text data-[state=checked]:shadow-e1',
            'data-[state=checked]:ring-1 data-[state=checked]:ring-control',
            'disabled:cursor-not-allowed disabled:text-disabled',
          )}
        >
          {option.label}
        </RadioGroupPrimitive.Item>
      ))}
    </GroupFrame>
  );
}
