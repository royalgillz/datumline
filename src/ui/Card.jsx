// Card: a section element with header, title, description, content and
// footer parts. Each part carries a data-slot attribute. Elevation e0: a
// border only, no shadow.
import { cn } from './cn.js';

// @spec UI-DS-PRIM-010, UI-DS-STYLE-008, UI-DS-STYLE-011, UI-DS-STYLE-012
export function Card({ className, ref, ...props }) {
  return (
    <section
      ref={ref}
      data-slot="card"
      {...props}
      className={cn('rounded-lg border border-border bg-surface text-text', className)}
    />
  );
}

// @spec UI-DS-PRIM-011
export function CardHeader({ className, ref, ...props }) {
  return (
    <div
      ref={ref}
      data-slot="card-header"
      {...props}
      className={cn('flex flex-col gap-1 border-b border-border px-5 py-4', className)}
    />
  );
}

// @spec UI-DS-PRIM-012
export function CardTitle({ as = 'h2', className, ref, ...props }) {
  const Heading = as === 'h3' ? 'h3' : 'h2';
  return (
    <Heading
      ref={ref}
      data-slot="card-title"
      {...props}
      className={cn('text-lg leading-7 font-semibold text-text', className)}
    />
  );
}

export function CardDescription({ className, ref, ...props }) {
  return <p ref={ref} data-slot="card-description" {...props} className={cn('text-sm text-muted', className)} />;
}

// @spec UI-DS-PRIM-013
export function CardContent({ className, ref, ...props }) {
  return <div ref={ref} data-slot="card-content" {...props} className={cn('p-5', className)} />;
}

export function CardFooter({ className, ref, ...props }) {
  return (
    <div
      ref={ref}
      data-slot="card-footer"
      {...props}
      className={cn('flex flex-wrap items-center gap-2 border-t border-border px-5 py-4', className)}
    />
  );
}
