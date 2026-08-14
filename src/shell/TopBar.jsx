// The app shell top bar (64 px, sticky): below 1024 px the navigation menu
// button with the brand tile beside it, from 1024 px the breadcrumb trail of
// a child page; then the environment tag (below 640 px the environment strip
// beneath the bar instead), the search trigger, "+ New evaluation" for
// authors, the save status, the live status, the bell and the user menu. The
// page title is the page's own h1; the top bar repeats it only as the current
// crumb of a child page's trail. The search trigger, save status, live status
// and bell need the page's boot, so the shell preview shows none of them.
import { FlaskConical, Menu, Plus } from 'lucide-react';
import { useSession } from '../app/session.jsx';
import { BrandTile } from '../ui/BrandMark.jsx';
import { IconButton } from '../ui/Button.jsx';
import { PRODUCT_NAME } from '../ui/brand.js';
import { cn } from '../ui/cn.js';
import { CommandPalette } from './CommandPalette.jsx';
import { LiveStatus } from './LiveStatus.jsx';
import { NotificationBell, useShellBoot } from './NotificationBell.jsx';
import { navItemByKey, navItemLabel } from './nav.js';
import { Link, useRouter } from './router.jsx';
import { useCurrentRouteRecord } from './routeRecord.jsx';
import { RouteTitle } from './RouteTitle.jsx';
import { SaveStatus } from './SaveStatus.jsx';
import { canOpenRoute, matchRoute, navKeyFor, routeById } from './routes.js';
import { UserMenu } from './UserMenu.jsx';

const NEW_EVALUATION = '#/evaluations/new';

/**
 * The navigation item a route is a child page of, or null for a top-level
 * page: a route with no navKey, or whose pattern is its item's own route.
 * A route that chooses its parent by capability reads the reader's.
 */
export function parentItemOf(route, capabilities) {
  const item = navItemByKey(navKeyFor(route, capabilities));
  if (!item || item.route === route.pattern) return null;
  return item;
}

/**
 * The breadcrumb trail. A top-level page shows none: its h1 names the page.
 * A child page shows "Parent / Current": Parent is the label of the route's
 * navigation item as the reader's sidebar resolves it (navItemLabel, so a
 * QAS reads "My performance / Figure drill-down"), Current the
 * route's title, the record title on a record page, with its record ID in
 * monospace. The parent crumb links to the item's route only while the
 * user's capabilities permit both the current route and the item's route;
 * otherwise it is plain text, so no link reaches a page the user cannot open
 * (for example "Care Navigators" for a user holding careNavigator.profile.read
 * but not the directory), and the not-permitted page offers no breadcrumb
 * link.
 * @spec UI-NAV-SHELL-002, UI-NAV-MENU-014, UI-NAV-MENU-018, UI-NAV-MENU-023, UI-NAV-MENU-024, UI-NAV-MENU-025, UI-DS-PAGE-003, UI-DS-STYLE-003
 */
export function Breadcrumb({ className }) {
  const { match } = useRouter();
  const record = useCurrentRouteRecord();
  const { capabilities } = useSession();
  const route = routeById(match.routeId);
  const parent = route ? parentItemOf(route, capabilities) : null;
  if (!parent) return null;
  const parentLabel = navItemLabel(parent, capabilities);
  const parentLinked =
    canOpenRoute(route, capabilities) && canOpenRoute(routeById(matchRoute(parent.route).routeId), capabilities);
  return (
    <nav aria-label="Breadcrumb" className={cn('min-w-0', className)}>
      <ol className="flex min-w-0 items-center gap-2 text-sm">
        <li className="shrink-0">
          {parentLinked ? (
            <Link
              to={parent.route}
              className="inline-flex min-h-6 items-center text-muted underline-offset-4 hover:text-text hover:underline"
            >
              {parentLabel}
            </Link>
          ) : (
            <span className="inline-flex min-h-6 items-center text-muted">{parentLabel}</span>
          )}
        </li>
        <li className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="text-muted">
            /
          </span>
          <span aria-current="page" className="truncate font-medium text-text">
            <RouteTitle route={route} params={match.params} record={record} />
          </span>
        </li>
      </ol>
    </nav>
  );
}

/**
 * IAM's environment name (`environmentName`, from the session) as the top
 * bar's tag, from 640 px to 1023 px and from 1280 px (from 1024 px to 1279 px
 * it gives the breadcrumb its room and shows in the strip); nothing when it
 * is null.
 * @spec UI-NAV-SHELL-021, UI-NAV-SHELL-034
 */
export function EnvironmentTag({ className }) {
  const { environmentName } = useSession();
  if (!environmentName) return null;
  return (
    <span
      title={environmentName}
      className={cn(
        'inline-flex h-7 min-w-0 items-center gap-2 rounded-full border border-border bg-bg px-3 text-caption text-muted max-sm:hidden lg:max-xl:hidden',
        className,
      )}
    >
      <FlaskConical aria-hidden="true" focusable="false" className="size-4 shrink-0" />
      <span className="truncate">{environmentName}</span>
    </span>
  );
}

/**
 * Below 640 px, and from 1024 px to 1279 px (Top-bar priority), the
 * environment name in a full-width strip directly beneath the top bar, on one
 * line with no icon; it scrolls with the page while the bar stays. Nothing
 * when the name is null.
 * @spec UI-NAV-SHELL-029, UI-NAV-SHELL-034
 */
export function EnvironmentStrip() {
  const { environmentName } = useSession();
  if (!environmentName) return null;
  return (
    <p title={environmentName} className="border-b border-border bg-surface px-4 py-1 text-caption text-muted sm:max-lg:hidden xl:hidden">
      {environmentName}
    </p>
  );
}

/**
 * "+ New evaluation", shown only when the user's capabilities permit the new
 * evaluation route (evaluation.author); navigates through the router. It is a
 * link (it opens a route) carrying the Button primitive's primary look and
 * markers (`data-slot="button"`, `data-variant="primary"`), since the Button
 * primitive renders a native button only.
 * @spec UI-NAV-SHELL-004, UI-NAV-SHELL-005, UI-DS-PRIM-017
 */
export function NewEvaluationButton({ className }) {
  const { capabilities } = useSession();
  if (!canOpenRoute(routeById('evaluations.new'), capabilities)) return null;
  return (
    <Link
      to={NEW_EVALUATION}
      data-slot="button"
      data-variant="primary"
      className={cn(
        // Below 640 px the label is visually hidden (it stays the accessible
        // name) and the link is a 40 px square, so the top bar fits 320 px.
        'inline-flex size-10 shrink-0 items-center justify-center gap-2 rounded-md bg-brand text-sm font-medium whitespace-nowrap text-on-brand select-none hover:bg-brand/90',
        'sm:w-auto sm:px-4 lg:h-9',
        // Rectangular hit layer over the rounded corners (40 by 40 px target).
        "relative after:absolute after:-inset-px after:content-['']",
        className,
      )}
    >
      <Plus aria-hidden="true" focusable="false" className="size-4" />
      <span className="sr-only sm:not-sr-only">New evaluation</span>
    </Link>
  );
}

/**
 * The top bar. `showMenuButton` renders the drawer's menu button (below
 * 1024 px) with the 32 px brand tile beside it, in place of the breadcrumb;
 * `menuButtonRef` receives the button so focus returns there when the drawer
 * closes. Below 640 px, and from 1024 px to 1279 px, the environment strip
 * follows the bar. From 1024 px the items give way in the design's order
 * (Top-bar priority): the controls never shrink, the breadcrumb's parent
 * crumb keeps its width, and the search and user menu triggers drop their
 * visible words below 1536 px.
 * @spec UI-NAV-SHELL-046
 * @spec UI-NAV-SHELL-035, UI-NAV-SHELL-001, UI-NAV-SHELL-002, UI-NAV-SHELL-003, UI-NAV-SHELL-006, UI-NAV-SHELL-009, UI-NAV-SHELL-014, UI-NAV-SHELL-028, UI-NAV-SHELL-029, UI-NAV-SHELL-032, UI-DS-PAGE-003, UI-NAV-MENU-003
 */
export function TopBar({ showMenuButton = false, onOpenNavigation, menuButtonRef, signOut }) {
  const { snapshot } = useShellBoot();
  return (
    <>
      {/* 4 px gaps below 640 px keep the bar inside 320 px under the WCAG 1.4.12 text-spacing overrides. */}
      <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-1 border-b border-border bg-surface px-4 shadow-e1 sm:gap-3 lg:px-6">
        {showMenuButton ? (
          <>
            <IconButton ref={menuButtonRef} aria-label="Open navigation" size={40} onClick={onOpenNavigation}>
              <Menu aria-hidden="true" focusable="false" className="size-5" />
            </IconButton>
            <BrandTile label={PRODUCT_NAME} data-slot="topbar-brand" />
            <div className="flex-1" />
          </>
        ) : (
          // The trail, or on a top-level page nothing, fills the start of the bar.
          <div className="flex min-w-0 flex-1">
            <Breadcrumb className="flex-1" />
          </div>
        )}
        <EnvironmentTag />
        <CommandPalette />
        <NewEvaluationButton />
        {/* Below 640 px each indicator shows its icon or dot alone (SaveStatus, LiveStatus). */}
        <SaveStatus />
        {snapshot?.liveStatus ? <LiveStatus liveStatus={snapshot.liveStatus} /> : null}
        <NotificationBell />
        <UserMenu signOut={signOut} />
      </header>
      <EnvironmentStrip />
    </>
  );
}
