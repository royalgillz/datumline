// The app shell frame: skip link, sidebar (or the drawer below 1024 px), top
// bar, and the main region that holds the routed page. A route declared
// without chrome (the print view) renders its page alone.
import { useEffect, useRef, useState } from 'react';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { useSidebarCollapsed } from './preferences.js';
import { RoutedPage } from './RoutedPage.jsx';
import { useRouter } from './router.jsx';
import { routeById } from './routes.js';
import { Sidebar, SidebarDrawer } from './Sidebar.jsx';
import { SkipLink } from './SkipLink.jsx';
import { TopBar } from './TopBar.jsx';

const DESKTOP_QUERY = '(min-width: 1024px)';

function matchesDesktop() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia(DESKTOP_QUERY).matches;
}

/** Whether the viewport is 1024 px or wider, following changes. */
function useIsDesktop() {
  const [desktop, setDesktop] = useState(matchesDesktop);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(DESKTOP_QUERY);
    const update = () => setDesktop(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, []);
  return desktop;
}

const MAIN_CLASS = 'min-w-0 flex-1 px-4 py-6 outline-none lg:px-6';

/**
 * The shell around the routed page (`children`, or RoutedPage by default).
 * `signOut` is passed to the user menu (see UserMenu). `banners` fills the
 * banner slot between the top bar and main; `readOnly` keeps the page mounted
 * but inert (Refreshing), so its typed input stays and no action runs.
 * @spec UI-NAV-SHELL-001, UI-NAV-SHELL-011, UI-NAV-SHELL-012, UI-NAV-SHELL-013, UI-NAV-SHELL-014, UI-NAV-SHELL-019, UI-NAV-SHELL-020, UI-NAV-SHELL-024
 * @spec UI-NAV-SHELL-018, UI-NAV-BOOT-031, UI-NAV-BOOT-032
 */
export function AppShell({ children, signOut, banners = null, readOnly = false }) {
  const { match } = useRouter();
  const route = routeById(match.routeId);
  const desktop = useIsDesktop();
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const page = children ?? <RoutedPage />;

  useEffect(() => {
    if (desktop) setDrawerOpen(false);
  }, [desktop]);

  if (route?.chrome === false) {
    return (
      <main id="main-content" tabIndex={-1} className={MAIN_CLASS}>
        {page}
      </main>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex min-h-screen bg-bg text-text">
        <SkipLink />
        {desktop ? <Sidebar collapsed={collapsed} onCollapsedChange={setCollapsed} /> : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar
            showMenuButton={!desktop}
            onOpenNavigation={() => setDrawerOpen(true)}
            menuButtonRef={menuButtonRef}
            signOut={signOut}
          />
          {banners}
          <main id="main-content" tabIndex={-1} className={MAIN_CLASS} inert={readOnly} aria-busy={readOnly || undefined}>
            {page}
          </main>
        </div>
        {desktop ? null : (
          <SidebarDrawer open={drawerOpen} onOpenChange={setDrawerOpen} returnFocusRef={menuButtonRef} />
        )}
      </div>
    </TooltipProvider>
  );
}
