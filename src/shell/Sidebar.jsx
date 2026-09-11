// The app shell sidebar: the brand header, the grouped navigation filtered by
// the user's capabilities, and the manual collapse to a 64 px icon rail.
// Below 1024 px the same navigation renders in a modal drawer built on the
// design system's Sheet.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useSession } from '../app/session.jsx';
import { BrandTile } from '../ui/BrandMark.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { PRODUCT_NAME } from '../ui/brand.js';
import { cn } from '../ui/cn.js';
import { Sheet } from '../ui/Sheet.jsx';
import { Tooltip } from '../ui/Tooltip.jsx';
import { navForCapabilities } from './nav.js';
import { Link, useRouter } from './router.jsx';
import { navKeyFor, routeById } from './routes.js';

/**
 * The brand header: the mono mark tile, then "Datumline" and the
 * organization's endorsement line as live text while expanded; the tile only
 * while collapsed. Never shows the app version.
 * @spec UI-DS-BRAND-005, UI-DS-BRAND-015, UI-DS-BRAND-016, UI-DS-BRAND-022, UI-DS-BRAND-027, MDATA-ORG-012
 */
export function SidebarHeader({ collapsed = false, className }) {
  const { branding } = useSession();
  const endorsement = branding?.endorsementLine;
  return (
    <div className={cn('flex h-16 shrink-0 items-center gap-3 px-4', collapsed && 'justify-center px-0', className)}>
      <BrandTile />
      {collapsed ? null : (
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-h3 text-text">{PRODUCT_NAME}</span>
          {endorsement ? <span className="line-clamp-2 text-caption text-muted">{endorsement}</span> : null}
        </div>
      )}
    </div>
  );
}

function NavItemLink({ item, active, collapsed, touch, onNavigate }) {
  const Icon = item.icon;
  const link = (
    <Link
      to={item.route}
      aria-current={active ? 'page' : undefined}
      onClick={onNavigate}
      className={cn(
        // Labels in the primary ink with muted icons; the active item is the
        // brand on its subtle tint with a brand bar at its leading edge.
        'group/nav relative flex items-center gap-3 rounded-md px-3 text-sm font-medium text-text hover:bg-bg',
        touch ? 'h-10' : 'h-9',
        active &&
          "bg-brand-subtle text-brand hover:bg-brand-subtle before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-brand before:content-['']",
        collapsed && 'justify-center px-0',
      )}
    >
      <Icon
        aria-hidden="true"
        focusable="false"
        className={cn('size-5 shrink-0', active ? 'text-brand' : 'text-muted group-hover/nav:text-text')}
      />
      <span className={cn('truncate', collapsed && 'sr-only')}>{item.label}</span>
    </Link>
  );
  return collapsed ? (
    <Tooltip content={item.label} side="right">
      {link}
    </Tooltip>
  ) : (
    link
  );
}

function NavGroup({ group, activeKey, collapsed, touch, onNavigate, first = false, open = true, onToggle = null }) {
  const labelId = useId();
  const listId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1">
      {/* The icon rail keeps the label for assistive technology and marks the
          group boundary with a divider instead. */}
      {collapsed && !first ? <div aria-hidden="true" className="mx-2 mb-1 border-t border-border" /> : null}
      {onToggle ? (
        // A collapsible group (UI-NAV-SHELL-041): the label is the disclosure button.
        <Button
          variant="ghost"
          size={32}
          aria-expanded={open}
          aria-controls={listId}
          onClick={onToggle}
          className="w-full justify-between text-muted hover:text-text"
        >
          <span id={labelId} className="nav-label">
            {group.label}
          </span>
          <ChevronDown aria-hidden="true" focusable="false" className={cn('size-4', !open && '-rotate-90')} />
        </Button>
      ) : (
        <p
          id={labelId}
          className={cn('nav-label px-3 pt-2 pb-1 text-muted', collapsed && 'sr-only')}
        >
          {group.label}
        </p>
      )}
      <ul id={listId} hidden={!open} className="flex flex-col gap-1">
        {group.items.map((item) => (
          <li key={item.key}>
            <NavItemLink
              item={item}
              active={item.key === activeKey}
              collapsed={collapsed}
              touch={touch}
              onNavigate={onNavigate}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The grouped navigation for the signed-in user's capabilities, with the
 * item whose key is the current route's navKey marked as the current page.
 * Only the in-page sidebar passes `collapsibleGroups` (UI-NAV-SHELL-041 to 043).
 * On every route change the active item scrolls into view inside the list,
 * and while the list overflows a fade marks each edge beyond which items lie.
 * @spec UI-NAV-SHELL-010, UI-NAV-MENU-002, UI-NAV-MENU-016, UI-NAV-MENU-017, UI-NAV-MENU-022, UI-NAV-SHELL-042, UI-NAV-SHELL-044, UI-NAV-ROUTE-044
 */
function SidebarNav({ collapsed = false, touch = false, onNavigate, className, collapsibleGroups = false }) {
  const { capabilities } = useSession();
  const { match } = useRouter();
  const activeKey = navKeyFor(routeById(match.routeId), capabilities);
  const groups = navForCapabilities(capabilities);
  const navRef = useRef(null);
  const disclosure = useLongNavigation(navRef, collapsibleGroups && !collapsed, groups.map((g) => `${g.key}:${g.items.length}`).join('|'));
  const activeGroup = groups.find((g) => g.items.some((item) => item.key === activeKey))?.key ?? null;
  // The user's own open (true) or closed (false) choice per group, for the life of the page; a group with no
  // choice is open only while it holds the current page.
  const [choices, setChoices] = useState({});
  const isOpen = (key) => choices[key] ?? key === activeGroup;
  const toggle = (key) => setChoices((prev) => ({ ...prev, [key]: !(prev[key] ?? key === activeGroup) }));
  const edges = useActiveItemInView(navRef, `${match.routeId}|${activeKey}|${disclosure}`);
  return (
    <nav
      ref={navRef}
      aria-label="Primary"
      data-fade-top={edges.top ? 'true' : undefined}
      data-fade-bottom={edges.bottom ? 'true' : undefined}
      className={cn('flex flex-col gap-4 overflow-y-auto px-3 py-2', collapsed && 'px-2', className)}
      style={edgeMask(edges)}
    >
      {groups.map((group, index) => (
        <NavGroup
          key={group.key}
          first={index === 0}
          group={group}
          activeKey={activeKey}
          collapsed={collapsed}
          touch={touch}
          onNavigate={onNavigate}
          open={!disclosure || isOpen(group.key)}
          onToggle={disclosure ? () => toggle(group.key) : null}
        />
      ))}
    </nav>
  );
}

// The height of an edge fade.
const FADE = '1.5rem';

/** A mask that fades the list at each edge beyond which items lie; none while nothing lies beyond. */
function edgeMask({ top, bottom }) {
  if (!top && !bottom) return undefined;
  const image = `linear-gradient(to bottom, ${top ? 'transparent' : 'black'}, black ${FADE}, black calc(100% - ${FADE}), ${bottom ? 'transparent' : 'black'})`;
  return { maskImage: image, WebkitMaskImage: image };
}

/**
 * Scrolls the current page's item into view inside the navigation list (only
 * the list moves, never the page) whenever `key` changes, and reports which
 * edges have items beyond them, read again on scroll and resize.
 * @spec UI-NAV-SHELL-044
 */
function useActiveItemInView(navRef, key) {
  const [edges, setEdges] = useState({ top: false, bottom: false });
  const read = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const top = nav.scrollTop > 0;
    const bottom = nav.scrollTop + nav.clientHeight < nav.scrollHeight - 1;
    setEdges((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, [navRef]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const item = nav?.querySelector('[aria-current="page"]');
    if (item) {
      const list = nav.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      if (box.top < list.top) nav.scrollTop -= list.top - box.top;
      else if (box.bottom > list.bottom) nav.scrollTop += box.bottom - list.bottom;
    }
    read();
  }, [navRef, key, read]);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return undefined;
    nav.addEventListener('scroll', read, { passive: true });
    window.addEventListener('resize', read);
    return () => {
      nav.removeEventListener('scroll', read);
      window.removeEventListener('resize', read);
    };
  }, [navRef, read]);
  return edges;
}

/**
 * True while the navigation with every group open is taller than the nav's own space (UI-NAV-SHELL-041, 043):
 * the full height is measured with every group open whenever the item set (`signature`) changes, and the space
 * (the nav fills the sidebar between header and collapse control) is read again on every window resize.
 * @spec UI-NAV-SHELL-041, UI-NAV-SHELL-043
 */
function useLongNavigation(navRef, enabled, signature) {
  const [full, setFull] = useState(null);
  const [space, setSpace] = useState(0);
  const measuring = enabled && full?.signature !== signature;
  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const read = () => setSpace(navRef.current?.clientHeight ?? 0);
    if (measuring) setFull({ signature, height: navRef.current?.scrollHeight ?? 0 });
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, [navRef, enabled, measuring, signature]);
  return enabled && !measuring && full.height > space;
}

/**
 * The in-page sidebar (1024 px and wider): full width or the 64 px icon rail,
 * changed only by the user's collapse and expand control.
 * @spec UI-NAV-SHELL-010, UI-NAV-SHELL-011, UI-NAV-SHELL-013, UI-NAV-SHELL-023, UI-NAV-SHELL-036, UI-NAV-SHELL-045
 */
export function Sidebar({ collapsed = false, onCollapsedChange }) {
  return (
    // Layout only: the "Primary" navigation inside is the landmark (UI-NAV-SHELL-045).
    <aside
      role="none"
      data-collapsed={collapsed ? 'true' : 'false'}
      className={cn(
        // Sticky at the viewport height, so a long page never scrolls the
        // navigation away; a navigation taller than the viewport (the
        // Administrator on a laptop) scrolls inside its own list.
        'sticky top-0 flex h-screen shrink-0 flex-col self-start border-r border-border bg-surface',
        collapsed ? 'w-16' : 'w-64',
      )}
    >
      {/* The header's divider continues the top bar's bottom border. */}
      <SidebarHeader collapsed={collapsed} className="border-b border-border" />
      <SidebarNav collapsed={collapsed} collapsibleGroups className="min-h-0 flex-1 pt-4" />
      <div className={cn('flex shrink-0 border-t border-border p-3', collapsed ? 'justify-center px-0' : 'justify-end')}>
        {collapsed ? (
          <IconButton aria-label="Expand sidebar" size={32} onClick={() => onCollapsedChange?.(false)}>
            <PanelLeftOpen aria-hidden="true" focusable="false" className="size-5" />
          </IconButton>
        ) : (
          <IconButton aria-label="Collapse sidebar" size={32} onClick={() => onCollapsedChange?.(true)}>
            <PanelLeftClose aria-hidden="true" focusable="false" className="size-5" />
          </IconButton>
        )}
      </div>
    </aside>
  );
}

// The Sheet panel placed at the left edge, where the menu button that opens
// it sits: it slides in from the left and rounds and borders its right edge.
// 320 px (at most 85% of the viewport) keeps the endorsement line on one line
// beside the Sheet's close button.
const DRAWER_PANEL =
  'right-auto left-0 w-80 max-w-[85vw] rounded-l-none rounded-r-xl border-l-0 border-r starting:-translate-x-full';

/**
 * The drawer's title: the brand tile, the product name and, for assistive
 * technology, what the drawer holds.
 */
function DrawerTitle() {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <BrandTile />
      <span aria-hidden="true" className="truncate">
        {PRODUCT_NAME}
      </span>
      <span className="sr-only">{`${PRODUCT_NAME} navigation`}</span>
    </span>
  );
}

/**
 * The navigation as a modal drawer below 1024 px, built on the design
 * system's Sheet: the shared scrim behind it, the raised surface, focus
 * trapped while open; Escape, the close button, a click on the scrim or a
 * navigation closes it, and focus returns to the menu button that opened it
 * (`returnFocusRef`), which sits outside the Sheet.
 * @spec UI-NAV-SHELL-014, UI-NAV-SHELL-015, UI-NAV-SHELL-016, UI-DS-PRIM-017, UI-DS-TOKEN-033, UI-DS-TOKEN-048, MDATA-ORG-012
 */
export function SidebarDrawer({ open, onOpenChange, returnFocusRef }) {
  const { branding } = useSession();
  const close = () => onOpenChange?.(false);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={<DrawerTitle />}
      description={
        branding?.endorsementLine ? (
          // Caption size, aligned with the product name: an empty 32 px
          // column under the tile and the title's 12 px gap, as in the
          // sidebar header. The row also takes the close button's column (32 px
          // plus the header's 16 px gap), which is free below the title row, so
          // the line stays on one line at 390 px.
          <span className="-mr-12 flex gap-3">
            <span aria-hidden="true" className="w-8 shrink-0" />
            <span className="min-w-0 text-caption">{branding.endorsementLine}</span>
          </span>
        ) : undefined
      }
      data-slot="navigation-drawer"
      onCloseAutoFocus={(event) => {
        const target = returnFocusRef?.current;
        if (target) {
          event.preventDefault();
          target.focus();
        }
      }}
      className={DRAWER_PANEL}
    >
      {/* The drawer is the below-1024 px (touch) layout: 40 px targets. The
          negative margin aligns the item text with the title. */}
      <SidebarNav touch onNavigate={close} className="-mx-3 flex-1" />
    </Sheet>
  );
}
