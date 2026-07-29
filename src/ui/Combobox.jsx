// Combobox (cmdk inside a Radix Popover) inside a Field: a searchable
// single-choice list for long lists (Care Navigators, users, breach
// categories). The trigger shows the selected item's label; the search
// matches labels; the value handed to onValueChange and submitted with the
// owning form (when `name` is set) is the item's ID. With `multiple`, the
// value is an array of IDs: choosing an option toggles it, each option shows
// its checked state, the chosen values show beside the trigger as removable
// chips, and the form submits one value per chosen ID.
import { useState } from 'react';
import { Command } from 'cmdk';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { Check, ChevronsUpDown, Search, X } from 'lucide-react';
import { cn } from './cn.js';
import { useField, useFieldControl } from './Field.jsx';

// Case-insensitive substring match on the item's label (its keywords), never
// on its ID.
function matchLabel(_value, search, keywords = []) {
  const needle = String(search).trim().toLowerCase();
  if (!needle) return 1;
  return keywords.join(' ').toLowerCase().includes(needle) ? 1 : 0;
}

// @spec UI-DS-FORM-005, UI-DS-FORM-023, UI-DS-FORM-024, UI-DS-PRIM-016, UI-DS-TOKEN-006, UI-DS-TOKEN-007, UI-DS-TOKEN-033, UI-DS-TOKEN-047, UI-DS-TOKEN-051
export function Combobox(allProps) {
  const {
    options = [],
    value,
    defaultValue,
    onValueChange,
    multiple = false,
    placeholder = 'Choose an option',
    searchPlaceholder = 'Search',
    emptyText = 'No matches',
    name,
    disabled,
    className,
    contentClassName,
    ref,
    ...props
  } = allProps;
  const fieldProps = useFieldControl('Combobox', props);
  const field = useField();
  const controlled = Object.hasOwn(allProps, 'value');
  const [innerValue, setInnerValue] = useState(defaultValue ?? (multiple ? [] : null));
  const [open, setOpen] = useState(false);
  const current = controlled ? (value ?? (multiple ? [] : null)) : innerValue;
  const chosen = multiple ? options.filter((option) => current.includes(option.value)) : [];
  const selected = multiple ? null : (options.find((option) => option.value === current) ?? null);
  const isChecked = (option) => (multiple ? current.includes(option.value) : option.value === current);
  const searchLabel = typeof field?.label === 'string' ? `Search ${field.label}` : 'Search options';

  function change(next) {
    if (!controlled) setInnerValue(next);
    if (onValueChange) onValueChange(next);
  }

  // Multiple mode toggles the option and keeps the list open for the next choice.
  function choose(next) {
    if (!multiple) {
      change(next);
      setOpen(false);
      return;
    }
    change(current.includes(next) ? current.filter((v) => v !== next) : [...current, next]);
  }

  return (
    <>
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
        <PopoverPrimitive.Trigger asChild>
          <button
            ref={ref}
            type="button"
            role="combobox"
            data-slot="combobox-trigger"
            data-placeholder={selected || chosen.length > 0 ? undefined : ''}
            disabled={disabled}
            {...props}
            {...fieldProps}
            className={cn(
              'inline-flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-control bg-surface px-3 text-left text-sm text-text',
              'data-placeholder:text-muted aria-invalid:border-status-danger-fg',
              'disabled:cursor-not-allowed disabled:bg-bg disabled:text-disabled',
              className,
            )}
          >
            <span className="min-w-0 truncate">{selected ? selected.label : chosen.length > 0 ? `${chosen.length} chosen` : placeholder}</span>
            <ChevronsUpDown aria-hidden="true" focusable="false" className="size-4 shrink-0 text-muted" />
          </button>
        </PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            align="start"
            sideOffset={4}
            collisionPadding={8}
            className={cn(
              'z-50 w-(--radix-popover-trigger-width) min-w-64 overflow-hidden rounded-lg border border-border bg-surface-raised text-sm text-text shadow-e2',
              contentClassName,
            )}
          >
            <Command label={searchLabel} filter={matchLabel} className="flex flex-col">
              {/* The search field is a control: its own --border-control
                  boundary; the --border line below the row is a divider. */}
              <div className="border-b border-border p-2">
                <div
                  data-slot="combobox-search"
                  className="flex h-9 items-center gap-2 rounded-md border border-control bg-surface px-3"
                >
                  <Search aria-hidden="true" focusable="false" className="size-4 shrink-0 text-muted" />
                  <Command.Input
                    placeholder={searchPlaceholder}
                    className="h-full w-full min-w-0 bg-transparent text-sm text-text placeholder:text-muted focus-visible:-outline-offset-2"
                  />
                </div>
              </div>
              <Command.List
                label={typeof field?.label === 'string' ? field.label : 'Options'}
                aria-multiselectable={multiple ? 'true' : undefined}
                className="max-h-72 overflow-y-auto p-1"
              >
                <Command.Empty className="px-3 py-2 text-sm text-muted">{emptyText}</Command.Empty>
                {options.map((option) => (
                  <Command.Item
                    key={option.value}
                    value={String(option.value)}
                    keywords={[String(option.label)]}
                    disabled={option.disabled}
                    aria-checked={multiple ? String(isChecked(option)) : undefined}
                    onSelect={() => choose(option.value)}
                    className={cn(
                      'relative flex min-h-9 cursor-default items-center rounded-md py-2 pr-3 pl-8 select-none',
                      'data-[selected=true]:bg-brand-subtle data-[disabled=true]:text-disabled',
                    )}
                  >
                    {isChecked(option) ? (
                      <Check aria-hidden="true" focusable="false" className="absolute left-2 size-4 text-brand" />
                    ) : null}
                    {option.label}
                  </Command.Item>
                ))}
              </Command.List>
            </Command>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
      {multiple && chosen.length > 0 ? (
        <ul data-slot="combobox-chips" className="mt-2 flex flex-wrap gap-2">
          {chosen.map((option) => (
            <li key={option.value} className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-bg py-1 pr-1 pl-2 text-sm text-text">
              <span className="min-w-0 truncate">{option.label}</span>
              <button
                type="button"
                data-slot="combobox-chip-remove"
                aria-label={`Remove ${option.label}`}
                disabled={disabled}
                onClick={() => change(current.filter((v) => v !== option.value))}
                className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted after:absolute after:-inset-px after:content-[''] hover:bg-surface hover:text-text disabled:cursor-not-allowed disabled:text-disabled"
              >
                <X aria-hidden="true" focusable="false" className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {name && multiple ? current.map((id) => <input key={id} type="hidden" name={name} value={id} />) : null}
      {name && !multiple ? <input type="hidden" name={name} value={current ?? ''} /> : null}
    </>
  );
}
