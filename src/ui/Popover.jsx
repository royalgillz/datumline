// Popover (Radix): a floating panel anchored to its trigger. Escape and an
// outside click close it and focus returns to the trigger.
import { Popover as PopoverPrimitive } from 'radix-ui';
import { cn } from './cn.js';

// @spec UI-DS-PRIM-016
export function Popover(props) {
  return <PopoverPrimitive.Root {...props} />;
}

export function PopoverTrigger(props) {
  return <PopoverPrimitive.Trigger {...props} />;
}

export function PopoverAnchor(props) {
  return <PopoverPrimitive.Anchor {...props} />;
}

export function PopoverClose(props) {
  return <PopoverPrimitive.Close {...props} />;
}

// The panel paints the raised surface (elevation e2).
// @spec UI-DS-TOKEN-033, UI-DS-TOKEN-047, UI-DS-STYLE-012
export function PopoverContent({ className, align = 'center', sideOffset = 4, portal = true, ref, ...props }) {
  const content = (
    <PopoverPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={8}
      {...props}
      className={cn(
        'z-50 w-72 rounded-lg border bg-surface-raised p-4 text-sm shadow-e2 outline-none',
        'transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none',
        className,
      )}
    />
  );
  return portal ? <PopoverPrimitive.Portal>{content}</PopoverPrimitive.Portal> : content;
}
