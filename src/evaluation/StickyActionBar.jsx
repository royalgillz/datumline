// The sticky bottom bar of the evaluation page below 1024 px (evaluation-page
// design, Layout): the action panel's primary button carried to the viewport
// bottom. The page's scroll padding follows the bar's height, so a focused
// control is never scrolled under it (UI-DS-A11Y-016).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Button } from '../ui/Button.jsx';

const WIDE_QUERY = '(min-width: 1024px)';

/** Whether the viewport is 1024 px or wider right now. */
export function matchesWide() {
  return typeof window === 'undefined' || typeof window.matchMedia !== 'function' ? true : window.matchMedia(WIDE_QUERY).matches;
}

/** Whether the viewport is 1024 px or wider, following changes (the page's two-column breakpoint). */
export function useIsWide() {
  const [wide, setWide] = useState(matchesWide);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(WIDE_QUERY);
    const update = () => setWide(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, []);
  return wide;
}

/**
 * @spec UI-PAGE-LAYOUT-005, UI-PAGE-LAYOUT-006, UI-PAGE-LAYOUT-008, UI-PAGE-LAYOUT-009, UI-DS-A11Y-016
 * @param {{ label: string, onActivate: () => void, unavailable?: boolean }} props
 */
export function StickyActionBar({ label, onActivate, unavailable = false }) {
  const bar = useRef(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const height = `${bar.current?.getBoundingClientRect().height ?? 0}px`;
      // The padding lets the page scroll its last content above the bar.
      root.style.scrollPaddingBottom = height;
      root.style.paddingBottom = height;
    };
    apply();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(apply) : null;
    if (observer && bar.current) observer.observe(bar.current);
    return () => {
      observer?.disconnect();
      root.style.scrollPaddingBottom = '';
      root.style.paddingBottom = '';
    };
  }, []);

  return (
    <div ref={bar} data-slot="sticky-action-bar" className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface px-4 py-3 shadow-e2">
      {/* aria-disabled, not disabled: it must stay activatable to scroll to the panel's unmet list. */}
      <Button className="w-full" aria-disabled={unavailable ? 'true' : undefined} onClick={onActivate}>
        {label}
      </Button>
    </div>
  );
}
