// DropdownMenu (Radix): menu button pattern with arrow keys, typeahead,
// Escape to close and focus return to the trigger.
import { Check } from 'lucide-react';
import { DropdownMenu as MenuPrimitive } from 'radix-ui';
import { cn } from './cn.js';

const ITEM_BASE =
  'relative flex cursor-default select-none items-center gap-2 rounded-md px-3 py-2 text-sm outline-none ' +
  'data-[highlighted]:bg-brand-subtle data-[disabled]:pointer-events-none data-[disabled]:text-disabled';

// @spec UI-DS-PRIM-016
export function DropdownMenu(props) {
  return <MenuPrimitive.Root {...props} />;
}

export function DropdownMenuTrigger(props) {
  return <MenuPrimitive.Trigger {...props} />;
}

// The menu paints the raised surface (elevation e2).
// @spec UI-DS-TOKEN-033, UI-DS-TOKEN-047, UI-DS-STYLE-012
export function DropdownMenuContent({ className, align = 'end', sideOffset = 4, ref, ...props }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        {...props}
        className={cn(
          'z-50 min-w-48 rounded-lg border bg-surface-raised p-1 shadow-e2 outline-none',
          'transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none',
          className,
        )}
      />
    </MenuPrimitive.Portal>
  );
}

// `variant="danger"` marks a destructive item; its text still names the effect.
export function DropdownMenuItem({ className, variant = 'default', ref, ...props }) {
  return (
    <MenuPrimitive.Item
      ref={ref}
      {...props}
      className={cn(ITEM_BASE, variant === 'danger' && 'text-status-danger-fg', className)}
    />
  );
}

export function DropdownMenuLabel({ className, ref, ...props }) {
  return (
    <MenuPrimitive.Label
      ref={ref}
      {...props}
      className={cn('px-3 py-2 text-xs leading-4 font-medium text-muted', className)}
    />
  );
}

export function DropdownMenuSeparator({ className, ref, ...props }) {
  return <MenuPrimitive.Separator ref={ref} {...props} className={cn('-mx-1 my-1 h-px bg-border', className)} />;
}

export function DropdownMenuGroup(props) {
  return <MenuPrimitive.Group {...props} />;
}

export function DropdownMenuRadioGroup(props) {
  return <MenuPrimitive.RadioGroup {...props} />;
}

export function DropdownMenuRadioItem({ className, children, ref, ...props }) {
  return (
    <MenuPrimitive.RadioItem ref={ref} {...props} className={cn(ITEM_BASE, 'pl-8', className)}>
      <span className="absolute left-2 flex size-4 items-center justify-center">
        <MenuPrimitive.ItemIndicator>
          <Check aria-hidden="true" focusable="false" className="size-4" />
        </MenuPrimitive.ItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}
