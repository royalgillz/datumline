// Tabs (Radix Tabs). With `queryKey`, the selected tab is mirrored into the
// route's query state through the router context: the tab named in the query
// is selected, and picking a tab replaces the current history entry with the
// same path and query plus `{queryKey}={value}` (serialized by buildQuery).
// Without `queryKey`, Tabs never touches the location.
import { Tabs as TabsPrimitive } from 'radix-ui';
import { cn } from './cn.js';
import { useRouter } from '../shell/router.jsx';
import { buildQuery } from '../shell/routes.js';

const ROOT_CLASSES = 'flex flex-col gap-4';

function RouterMirroredTabs({ queryKey, defaultValue, value: _ignored, onValueChange, className, ref, ...props }) {
  const { location, navigate } = useRouter();
  const query = location?.query ?? {};
  const fromQuery = query[queryKey];
  const current = typeof fromQuery === 'string' && fromQuery !== '' ? fromQuery : defaultValue;

  function handleValueChange(next) {
    const path = String(location?.path ?? '#/');
    const hashPath = path.startsWith('#') ? path : `#${path}`;
    navigate(`${hashPath}${buildQuery({ ...query, [queryKey]: next })}`, { replace: true });
    if (onValueChange) onValueChange(next);
  }

  return (
    <TabsPrimitive.Root
      ref={ref}
      data-slot="tabs"
      {...props}
      value={current}
      onValueChange={handleValueChange}
      className={cn(ROOT_CLASSES, className)}
    />
  );
}

// @spec UI-DS-FORM-029, UI-DS-PRIM-016
export function Tabs({ queryKey, className, ref, ...props }) {
  if (typeof queryKey === 'string' && queryKey !== '') {
    return <RouterMirroredTabs ref={ref} queryKey={queryKey} className={className} {...props} />;
  }
  return <TabsPrimitive.Root ref={ref} data-slot="tabs" {...props} className={cn(ROOT_CLASSES, className)} />;
}

export function TabsList({ className, ref, ...props }) {
  return (
    <TabsPrimitive.List
      ref={ref}
      data-slot="tabs-list"
      {...props}
      className={cn('flex flex-wrap items-end gap-1 border-b border-border', className)}
    />
  );
}

export function TabsTrigger({ className, ref, ...props }) {
  return (
    <TabsPrimitive.Trigger
      ref={ref}
      data-slot="tabs-trigger"
      {...props}
      className={cn(
        'inline-flex h-9 items-center gap-2 border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap text-muted',
        'hover:text-text data-[state=active]:border-brand data-[state=active]:font-semibold data-[state=active]:text-text',
        'disabled:cursor-not-allowed disabled:text-disabled focus-visible:-outline-offset-2',
        className,
      )}
    />
  );
}

export function TabsContent({ className, ref, ...props }) {
  return <TabsPrimitive.Content ref={ref} data-slot="tabs-content" {...props} className={cn('min-w-0', className)} />;
}
