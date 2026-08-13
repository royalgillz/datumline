// Reload data for a screen that reads outside DATA's cache (shell-and-navigation
// design, Live updates): the paused banner's Reload data makes the boot send
// every `onLiveEvent` listener the event `reload`; this hook calls the screen's
// own read on it. The latest `read` is used, so callers need not memoize it.
import { useEffect, useRef } from 'react';

import { useShellBoot } from './NotificationBell.jsx';

/** @spec UI-NAV-LIVE-005 */
export function useReloadData(read) {
  const { boot } = useShellBoot();
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (!boot?.onLiveEvent) return undefined;
    return boot.onLiveEvent((type) => {
      if (type === 'reload') latest.current?.();
    });
  }, [boot]);
}
