// <DateTime iso timeZone variant recordKey />: a formatted instant in a
// <time> element whose title carries the absolute value (UI-DS, Formatting).
import { useEffect, useState } from 'react';
import { cn } from './cn.js';
import { formatDateTime } from './format.js';

const MISSING_MARKER = '(timezone missing)';
const RELATIVE_REFRESH_MS = 30_000;

// Re-renders a relative value on a timer so "3 min ago" stays true.
function useRelativeTick(active) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), RELATIVE_REFRESH_MS);
    return () => clearInterval(id);
  }, [active]);
}

// @spec UI-DS-FMT-022, UI-DS-FMT-008, UI-DS-FMT-011, UI-DS-TZ-001, UI-DS-TZ-007, UI-DS-LABEL-021
export function DateTime({ iso, timeZone, variant = 'datetime', recordKey, now, className, ref, ...props }) {
  useRelativeTick(variant === 'relative' && now === undefined);

  if (iso === null || iso === undefined || iso === '') {
    return (
      <span ref={ref} className={cn('text-muted', className)} {...props}>
        Not recorded
      </span>
    );
  }

  const value = formatDateTime(iso, { timeZone, variant, recordKey, now });
  const absolute = variant === 'datetime' ? value : formatDateTime(iso, { timeZone, variant: 'datetime', recordKey });
  const suffix = ` ${MISSING_MARKER}`;
  const zoneMissing = value.endsWith(suffix);
  const text = zoneMissing ? value.slice(0, -suffix.length) : value;

  const time = (
    <time ref={ref} dateTime={iso} title={absolute} className={cn('tabular-nums', className)} {...props}>
      {text}
    </time>
  );
  if (!zoneMissing) return time;
  return (
    <>
      {time} <span className="text-muted">{MISSING_MARKER}</span>
    </>
  );
}
