// PageHeader: the page's one h1 (title plus an optional count), an optional
// description beneath it that wraps to as many lines as it needs, and the page
// actions at its right edge; when they do not fit beside the title the actions
// move as one group onto their own line under it, aligned to the start; the
// group wraps inside itself only when it is wider than the header (320 px).
import { cn } from './cn.js';

// @spec UI-DS-PAGE-001, UI-DS-PAGE-002, UI-DS-PAGE-017, UI-DS-A11Y-005
export function PageHeader({ title, count, description, actions, className, ref, ...props }) {
  const hasCount = count !== undefined && count !== null && count !== '';
  return (
    <div
      ref={ref}
      data-slot="page-header"
      {...props}
      className={cn('flex flex-wrap items-start justify-between gap-x-6 gap-y-3', className)}
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <h1 className="text-2xl leading-8 font-semibold text-text">
          {title}
          {hasCount ? (
            <>
              {' '}
              <span className="font-normal text-muted tabular-nums">{count}</span>
            </>
          ) : null}
        </h1>
        {description ? <p className="text-sm text-muted">{description}</p> : null}
      </div>
      {/* One group: beside the title justify-between holds it at the right edge; once it wraps onto its own
          line under the title it starts at the left, and only a group wider than the header wraps inside. */}
      {actions ? <div data-slot="page-header-actions" className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
