// The top-bar live-status indicator (shell-and-navigation design, Save Status
// and Live Status): DATA's liveStatus as a quiet "Live" dot, "Reconnecting"
// or "Checking every minute". One polite live region that stays mounted, so
// each change is announced; it never announces assertively (UI-NAV-LIVE-008
// is the slice-4 save indicator's).

const LABELS = Object.freeze({
  live: 'Live',
  connecting: 'Reconnecting',
  reconnecting: 'Reconnecting',
  polling: 'Checking every minute',
});

/**
 * @spec UI-NAV-LIVE-001, UI-NAV-LIVE-002, UI-NAV-LIVE-003, UI-NAV-LIVE-007, UI-NAV-SHELL-032
 */
export function LiveStatus({ liveStatus }) {
  const state = liveStatus?.state ?? 'connecting';
  const text = LABELS[state] ?? LABELS.connecting;
  return (
    <span aria-live="polite" className="inline-flex shrink-0 items-center gap-2 text-sm text-muted">
      {/* Filled while live, hollow otherwise; below 640 px the dot stands alone and the label is for screen readers. */}
      <span
        aria-hidden="true"
        className={state === 'live' ? 'size-2 rounded-full bg-muted' : 'size-2 rounded-full border border-muted'}
      />
      <span className="sr-only sm:not-sr-only">{text}</span>
    </span>
  );
}
