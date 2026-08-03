// The server-adjusted now for screens that judge SLA instants (work-queues
// design, Module Map; Work item read model: recompute every 60 seconds and at
// the next dueSoonAtIso, deadlineIso or followUpAtIso).
//
//   useServerNow(boundaryIsos = []) -> nowIso

import { useEffect, useState } from 'react';

import { serverNowMs } from '../data/status.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';

const TICK_MS = 60000;

/**
 * @spec UI-WORK-LIVE-001, UI-WORK-LIVE-003, UI-WORK-LIVE-004, UI-WORK-LIVE-005, UI-WORK-STATE-006
 * @param {Array<string | null | undefined>} [boundaryIsos]
 * @returns {string}
 */
export function useServerNow(boundaryIsos = []) {
  const offsetMs = useShellBoot().snapshot?.liveStatus?.serverOffsetMs ?? 0;
  const [tick, setTick] = useState(0);
  const nowMs = serverNowMs({ serverOffsetMs: offsetMs });
  // The earliest boundary not yet passed. One reached exactly is kept for a re-render 1 ms later, because
  // a deadline still reads due_soon at its own instant and overdue only after it.
  const next = boundaryIsos.map((iso) => (iso ? Date.parse(iso) : NaN)).filter((ms) => ms >= nowMs).sort((a, b) => a - b)[0];
  const nextMs = Number.isFinite(next) ? next : null;

  useEffect(() => {
    const delay = nextMs === null ? TICK_MS : Math.min(TICK_MS, nextMs - serverNowMs({ serverOffsetMs: offsetMs }));
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(1, delay));
    return () => clearTimeout(timer);
  }, [tick, nextMs, offsetMs]);

  return new Date(nowMs).toISOString();
}
