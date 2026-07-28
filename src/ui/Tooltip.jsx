// Tooltip (Radix): opens on hover and keyboard focus, dismissible with
// Escape, hoverable, and never the only place essential information appears:
// the trigger keeps its own visible content and accessible name, and the
// tooltip only adds a description.
import { createContext, useContext, useState } from 'react';
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import { cn } from './cn.js';

const InsideProvider = createContext(false);

// Radix closes an open tooltip on any scroll that contains its trigger. The
// scroll a browser makes to bring a newly focused trigger into view would then
// dismiss the tooltip at once, although focus never left the trigger. WCAG
// 1.4.13 asks content on hover or focus to persist until that hover or focus
// ends or the user dismisses it, so close requests made while a scroll event
// is being dispatched are ignored.
function isScrollDispatch() {
  return typeof window !== 'undefined' && window.event?.type === 'scroll';
}

export function TooltipProvider({ delayDuration = 300, skipDelayDuration = 300, children, ...props }) {
  return (
    <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration} {...props}>
      <InsideProvider.Provider value>{children}</InsideProvider.Provider>
    </TooltipPrimitive.Provider>
  );
}

// @spec UI-DS-OVERLAY-007, UI-DS-OVERLAY-008, UI-DS-OVERLAY-009
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  sideOffset = 4,
  open,
  defaultOpen,
  onOpenChange,
  delayDuration,
  className,
  ref,
  ...props
}) {
  const insideProvider = useContext(InsideProvider);
  const [innerOpen, setInnerOpen] = useState(defaultOpen ?? false);
  const controlled = open !== undefined;
  if (content === null || content === undefined || content === false || content === '') return children;

  const tooltip = (
    <TooltipPrimitive.Root
      open={controlled ? open : innerOpen}
      onOpenChange={(next) => {
        if (!next && isScrollDispatch()) return;
        if (!controlled) setInnerOpen(next);
        onOpenChange?.(next);
      }}
      delayDuration={delayDuration}
    >
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          ref={ref}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          {...props}
          className={cn(
            'z-50 max-w-xs rounded-md px-2 py-1 text-xs leading-4 font-medium',
            'bg-text text-surface shadow-e2',
            'transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none',
            className,
          )}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );

  // A tooltip outside a TooltipProvider still works, with its own provider.
  return insideProvider ? tooltip : <TooltipPrimitive.Provider>{tooltip}</TooltipPrimitive.Provider>;
}
