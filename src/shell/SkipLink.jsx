import { useRouter } from './router.jsx';

const MAIN_ID = 'main-content';

// Visually hidden (a 1 by 1 px sr-only box holding the text directly) until
// focused; the focused state is spelled out property by property, so no
// utility competes with its padding. Focused, it floats over the top bar on
// the raised surface (lighter than the page surface in the dark theme) at
// elevation e2.
const SKIP_LINK_CLASS = [
  'sr-only rounded-md bg-surface-raised font-medium text-brand shadow-e2',
  'focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:m-0 focus:h-auto focus:w-auto focus:overflow-visible',
  'focus:px-4 focus:py-2 focus:whitespace-normal focus:[clip-path:none]',
].join(' ');

/**
 * The first stop in the tab order: moves focus to the main region without
 * changing the route. The hash belongs to the router, so the href is the
 * current route's own address (never "#main-content"): opened in a new tab,
 * copied or middle-clicked, it opens the same route. Every click, modified
 * or not, and Enter only move focus.
 * @spec UI-NAV-SHELL-019, UI-NAV-SHELL-025, UI-NAV-SHELL-026, UI-DS-STYLE-012, UI-DS-TOKEN-003, UI-DS-TOKEN-033, UI-DS-A11Y-024
 */
export function SkipLink() {
  const { location: here, hrefFor } = useRouter();
  const handleClick = (event) => {
    event.preventDefault();
    const main = document.getElementById(MAIN_ID);
    if (!main) return;
    main.focus();
    main.scrollIntoView?.({ block: 'start' });
  };
  return (
    <a href={hrefFor(here.hash)} aria-controls={MAIN_ID} onClick={handleClick} className={SKIP_LINK_CLASS}>
      Skip to main content
    </a>
  );
}
