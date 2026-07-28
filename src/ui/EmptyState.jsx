// EmptyState: what a region shows when it has nothing to list. Variants:
// all clear (positive, with the next deadline), no results (with a
// clear-filters action), no access, and error (the server's message, the
// request ID to copy, and Retry).
import { useState } from 'react';
import { CircleAlert, CircleCheck, SearchX, ShieldOff } from 'lucide-react';
import { cn } from './cn.js';
import { Button } from './Button.jsx';
import { copyToClipboard } from './PreservedText.jsx';

const VARIANTS = Object.freeze({
  'all-clear': { Icon: CircleCheck, ink: 'text-status-success-fg', title: 'All clear' },
  'no-results': { Icon: SearchX, ink: 'text-muted', title: 'No results' },
  'no-access': { Icon: ShieldOff, ink: 'text-muted', title: 'This is not available for your role' },
  error: { Icon: CircleAlert, ink: 'text-status-danger-fg', title: 'This could not be loaded' },
});

/** "Request ID {id}" with Copy request ID; shared by the error EmptyState, StaleMarker and the record guard. */
export function RequestId({ requestId, className }) {
  const [copyState, setCopyState] = useState('idle');
  const copy = async () => {
    setCopyState((await copyToClipboard(requestId)) ? 'copied' : 'failed');
  };
  return (
    <div className={cn('flex flex-wrap items-center justify-center gap-2 text-sm text-muted', className)}>
      <span>
        Request ID <span className="font-mono">{requestId}</span>
      </span>
      <Button variant="ghost" size={32} aria-label="Copy request ID" onClick={copy}>
        Copy
      </Button>
      <span role="status">
        {copyState === 'copied' ? 'Copied' : null}
        {copyState === 'failed' ? 'Could not copy. Select the ID and copy it yourself.' : null}
      </span>
    </div>
  );
}

// @spec UI-DS-FEED-007, UI-DS-FEED-008, UI-DS-FEED-009, UI-DS-FEED-010, UI-DS-A11Y-022
export function EmptyState({
  variant = 'no-results',
  title,
  description,
  nextDeadline,
  onClearFilters,
  error,
  onRetry,
  actions,
  className,
  ref,
  ...props
}) {
  const style = Object.hasOwn(VARIANTS, variant) ? VARIANTS[variant] : VARIANTS['no-results'];
  const { Icon } = style;
  const isError = variant === 'error';
  const requestId = isError ? error?.details?.requestId : undefined;
  const body = isError ? (error?.message ?? description) : description;

  return (
    <div
      ref={ref}
      role={isError ? 'alert' : undefined}
      {...props}
      className={cn('flex flex-col items-center gap-3 px-6 py-12 text-center', className)}
    >
      <Icon aria-hidden="true" focusable="false" className={cn('size-8', style.ink)} />
      <p className="text-h3">{title ?? style.title}</p>
      {body ? <p className="max-w-prose text-sm text-muted">{body}</p> : null}
      {variant === 'all-clear' && nextDeadline ? <p className="text-sm">{nextDeadline}</p> : null}
      {requestId ? <RequestId requestId={requestId} /> : null}
      {variant === 'no-results' && onClearFilters ? (
        <Button variant="secondary" onClick={onClearFilters}>
          Clear filters
        </Button>
      ) : null}
      {isError && onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
      {actions ? <div className="flex flex-wrap justify-center gap-2">{actions}</div> : null}
    </div>
  );
}
