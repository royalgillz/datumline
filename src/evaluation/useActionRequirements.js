// The client run of SLA's actionRequirements (evaluation-page design, Action
// Panels item 4): the session actor, the server-corrected now and the
// bootstrap user directory, re-run every 30 seconds, on window focus and just
// after the open attempt's deadlineIso. `newlyRequired` turns true when
// `breach` turns from false to true while mounted; `recheck()` is the
// send-time run.
import { useCallback, useEffect, useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { serverNowMs } from '../data/status.js';
import { actionRequirements, openAttemptOf } from '../domain/sla.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';

const RERUN_MS = 30_000;

function sameRequirements(a, b) {
  return a.breach === b.breach && a.comment === b.comment && a.nextStageOwner === b.nextStageOwner && a.minLength === b.minLength;
}

/**
 * @spec SLA-CLOCK-002, SLA-CLOCK-003, SLA-CLOCK-004, SLA-CLOCK-009, SLA-CLOCK-011, EVAL-ACTIONS-005, UI-PAGE-PANEL-012, UI-PAGE-PANEL-013, UI-PAGE-PANEL-014, UI-PAGE-PANEL-038
 * @param {object} evaluation
 * @param {string} action
 * @param {{ destination?: 'qas_rework' | 'qa_lead_review' }} [options]
 * @returns {{ breach: boolean, comment: boolean, nextStageOwner: boolean, minLength: number | null, newlyRequired: boolean, recheck: () => object }}
 */
export function useActionRequirements(evaluation, action, { destination } = {}) {
  const actor = useSession().user;
  const { snapshot } = useShellBoot();
  const offsetMs = snapshot?.liveStatus?.serverOffsetMs ?? 0;
  const directory = snapshot?.bootstrap?.users;

  const evaluate = () => {
    const now = new Date(serverNowMs({ serverOffsetMs: offsetMs })).toISOString();
    return actionRequirements(evaluation, action, actor, now, directory ?? [], { destination });
  };
  const evaluateRef = useRef(evaluate);
  evaluateRef.current = evaluate;

  const [state, setState] = useState(() => ({ ...evaluate(), newlyRequired: false }));

  const run = useCallback(() => {
    const fresh = evaluateRef.current();
    setState((prev) => {
      if (sameRequirements(prev, fresh)) return prev;
      return { ...fresh, newlyRequired: prev.newlyRequired || (!prev.breach && fresh.breach) };
    });
    return fresh;
  }, []);

  // A new record, action or clock source runs again at once.
  useEffect(() => {
    run();
  }, [run, evaluation, action, actor, offsetMs, directory, destination]);

  useEffect(() => {
    const timer = setInterval(run, RERUN_MS);
    window.addEventListener('focus', run);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', run);
    };
  }, [run]);

  // A run exactly at the deadline still reads compliant, so this one lands 1 ms after it.
  const deadlineIso = openAttemptOf(evaluation)?.deadlineIso ?? null;
  useEffect(() => {
    if (!deadlineIso) return undefined;
    const delay = Date.parse(deadlineIso) - serverNowMs({ serverOffsetMs: offsetMs }) + 1;
    // Beyond setTimeout's 32-bit range the 30-second runs reach the deadline first.
    if (!(delay > 0) || delay > 2 ** 31 - 1) return undefined;
    const timer = setTimeout(run, delay);
    return () => clearTimeout(timer);
  }, [run, deadlineIso, offsetMs]);

  return { ...state, recheck: run };
}
