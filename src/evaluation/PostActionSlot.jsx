// The evaluation page's post-action notice slot (evaluation-page design,
// Action Panels, Next in My Work): at the top of the main column, it mounts
// UI-WORK's NextInMyWork while `entry` is set and takes focus when it fills.
// Opening the suggestion goes through the router inside NextInMyWork; this
// module never moves the browser location itself.
import { useEffect, useRef } from 'react';

import { NextInMyWork } from '../work/NextInMyWork.jsx';

/**
 * @spec UI-PAGE-NEXT-003, UI-PAGE-NEXT-004, UI-PAGE-NEXT-005, UI-PAGE-NEXT-006, UI-PAGE-NEXT-007, UI-PAGE-NEXT-008, UI-PAGE-NEXT-009
 * @spec UI-PAGE-NEXT-010, UI-PAGE-NEXT-011, UI-PAGE-NEXT-012, UI-PAGE-NEXT-014, UI-SCORE-NEXT-002, UI-SCORE-NEXT-003, UI-SCORE-NEXT-006, UI-SCORE-NEXT-007
 * @spec UI-SCORE-NEXT-008, UI-SCORE-NEXT-009, UI-PAGE-NEXT-015
 * @param {{ entry: { excludeEntityId: string } | null, onDismiss: () => void }} props
 */
export function PostActionSlot({ entry, onDismiss }) {
  const root = useRef(null);
  useEffect(() => {
    if (entry) root.current?.focus();
  }, [entry]);
  if (!entry) return null;
  return (
    <div ref={root} tabIndex={-1} data-slot="post-action-slot" className="outline-none">
      <NextInMyWork excludeEntityId={entry.excludeEntityId} onDismiss={onDismiss} />
    </div>
  );
}
