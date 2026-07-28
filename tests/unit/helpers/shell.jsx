// Shared helpers for the app shell, sidebar navigation, user menu and
// preference tests (UI-NAV area 5). Test data only.
//
// Shell-level tests render the real App on the development-only shell
// preview route, `#/dev/shell?role=<role key>&theme=<light|dark>&path=<hash>`
// (UI-NAV Shell Preview), which is the Ready-equivalent screen of slice 1:
// the real AppShell, navigation definition, route table and capability guard
// for a fixture signed-in user of each role.
//
// DOM contract these helpers rely on (accessible names and roles only):
// - the sidebar is a `navigation` landmark that holds the "My Work" link; each
//   navigation group is a container named by its group label ("Work",
//   "Records", "Insights", "Configuration") through aria-label or
//   aria-labelledby (role group, list or region);
// - the sidebar collapse control is a button whose name contains "Collapse"
//   while the sidebar is expanded, and "Expand" while it is collapsed;
// - below 1024 px the drawer opens from a button named "Open navigation" (or
//   "Open menu" / "Navigation menu") and renders as a dialog;
// - the breadcrumb is a `navigation` landmark named "Breadcrumb";
// - the user menu trigger is a button whose name contains the user's name
//   (or "User menu" / "Account menu").
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';

vi.setConfig({ testTimeout: 30000 });

export {
  EXPECTED_MENUS,
  GROUP_LABELS,
  ITEM_ROUTES,
  ROLE_KEYS,
  capsLike,
  escapeRegExp,
  orderedEntries,
} from './shell-nav.js';
import { GROUP_LABELS, escapeRegExp } from './shell-nav.js';

export const FIXTURE_ENDORSEMENT = 'CARE NETWORK · CALL QUALITY';
export const FIXTURE_ENVIRONMENT = 'Local pilot · synthetic data only';

/** The development-only shell preview hash for a role, theme and route. */
export function previewHash({ role, path = '#/work', theme } = {}) {
  const params = new URLSearchParams();
  if (role) params.set('role', role);
  if (theme) params.set('theme', theme);
  if (path) params.set('path', path);
  return `#/dev/shell?${params.toString()}`;
}

/**
 * The route hash an href opens: inside the shell preview the href carries the
 * route in its `path` parameter; in the app it is the hash itself.
 */
export function routeTargetOf(href) {
  if (!href) return null;
  const hashIndex = href.indexOf('#');
  const hash = hashIndex >= 0 ? href.slice(hashIndex) : href;
  if (hash.startsWith('#/dev/shell')) {
    const query = hash.split('?')[1] ?? '';
    return new URLSearchParams(query).get('path') ?? '#/work';
  }
  return hash;
}

// ---------------------------------------------------------------------------
// jsdom shims: Radix pointer capture, scrollIntoView, ResizeObserver, and a
// matchMedia that answers width queries from window.innerWidth.

const mediaListeners = new Set();

function evaluateMediaQuery(query, width) {
  return String(query)
    .split(/\s*,\s*/)
    .some((alternative) =>
      alternative.split(/\band\b/i).every((part) => {
        const size = part.match(/(min|max)-width:\s*([\d.]+)(px|rem|em)/i);
        if (size) {
          const px = Number(size[2]) * (size[3].toLowerCase() === 'px' ? 1 : 16);
          return size[1].toLowerCase() === 'min' ? width >= px : width <= px;
        }
        if (/prefers-color-scheme:\s*dark/i.test(part)) return false;
        if (/prefers-reduced-motion:\s*reduce/i.test(part)) return false;
        return true;
      }),
    );
}

export function installShellDomShims() {
  const proto = globalThis.Element && globalThis.Element.prototype;
  if (proto) {
    if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
    if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
    if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
    if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  window.matchMedia = (query) => {
    const list = {
      media: query,
      get matches() {
        return evaluateMediaQuery(query, window.innerWidth);
      },
      onchange: null,
      addEventListener: (_type, listener) => mediaListeners.add({ list, listener }),
      removeEventListener: (_type, listener) => {
        for (const entry of mediaListeners) if (entry.listener === listener) mediaListeners.delete(entry);
      },
      addListener: (listener) => mediaListeners.add({ list, listener }),
      removeListener: (listener) => {
        for (const entry of mediaListeners) if (entry.listener === listener) mediaListeners.delete(entry);
      },
      dispatchEvent: () => true,
    };
    return list;
  };
}

installShellDomShims();

/** Set the jsdom viewport width and notify resize and media listeners. */
export function setViewportWidth(width) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event('resize'));
  for (const { list, listener } of [...mediaListeners]) {
    const event = { matches: list.matches, media: list.media };
    if (typeof listener === 'function') listener(event);
    else if (listener && typeof listener.handleEvent === 'function') listener.handleEvent(event);
  }
}

/** Clear per-test browser state: storage, hash, theme attributes, title. */
export function resetBrowserState() {
  try {
    window.localStorage.clear();
  } catch {
    // storage may be replaced by a throwing stub in a test
  }
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-dark-theme-gate');
  document.title = '';
}

/**
 * Render the real App on the shell preview for `role` at `path`, at a viewport
 * `width` (1280 by default), and wait until the routed page's h1 is shown.
 */
export async function renderShell({ role = 'qa_lead', path = '#/work', theme, width = 1280 } = {}) {
  setViewportWidth(width);
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${window.location.search}${previewHash({ role, path, theme })}`,
  );
  const { App } = await import('@/app/App.jsx');
  const user = userEvent.setup();
  const view = render(<App />);
  await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
  return { user, ...view };
}

// ---------------------------------------------------------------------------
// Queries

function nameOf(element) {
  const label = element.getAttribute('aria-label');
  if (label) return label.trim();
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) {
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export { nameOf as accessibleNameOf };

/** The sidebar navigation landmark (the one holding the "My Work" link). */
export function getSidebarNav() {
  const navs = screen
    .queryAllByRole('navigation')
    .filter((nav) => !/breadcrumb/i.test(nameOf(nav)))
    .filter((nav) => [...nav.querySelectorAll('a')].some((a) => nameOf(a) === 'My Work'))
    .filter((nav) => !nav.closest('[role="dialog"]'));
  if (navs.length === 0) throw new Error('No sidebar navigation landmark with a "My Work" link');
  return navs[0];
}

/** The container that holds the sidebar header and navigation. */
export function getSidebarRegion() {
  const nav = getSidebarNav();
  return nav.closest('aside') ?? nav.parentElement;
}

/**
 * The navigation groups inside a navigation element, in DOM order, as
 * [groupLabel, [itemLabel, ...]].
 */
export function readNavGroups(nav) {
  const candidates = [...nav.querySelectorAll('[aria-label], [aria-labelledby]')].filter(
    (el) => el.tagName !== 'A' && GROUP_LABELS.includes(nameOf(el)) && el.querySelector('a'),
  );
  // Keep the innermost container per group label.
  const groups = candidates.filter(
    (el) => !candidates.some((other) => other !== el && el.contains(other) && nameOf(other) === nameOf(el)),
  );
  return groups.map((group) => [nameOf(group), [...group.querySelectorAll('a')].map((a) => nameOf(a))]);
}

/** The links of the sidebar as { name, target, element }. */
export function sidebarLinks(nav = getSidebarNav()) {
  return [...nav.querySelectorAll('a')].map((a) => ({
    name: nameOf(a),
    target: routeTargetOf(a.getAttribute('href')),
    element: a,
  }));
}

export function queryCollapseButton() {
  return screen.queryByRole('button', { name: /collapse/i });
}

export function queryExpandButton() {
  return screen.queryByRole('button', { name: /expand/i });
}

export function getDrawerButton() {
  return screen.getByRole('button', { name: /open (navigation|menu)|navigation menu/i });
}

/** Buttons and links whose name matches. */
export function queryControls(name) {
  return [...screen.queryAllByRole('button', { name }), ...screen.queryAllByRole('link', { name })];
}

/** The fixture user the preview signs in for a role. */
export async function fixtureUserFor(role) {
  const { SHELL_FIXTURE_USERS } = await import('@/shell/dev/fixtures.js');
  const users = Array.isArray(SHELL_FIXTURE_USERS) ? SHELL_FIXTURE_USERS : Object.values(SHELL_FIXTURE_USERS);
  const keyed = !Array.isArray(SHELL_FIXTURE_USERS) ? SHELL_FIXTURE_USERS[role] : undefined;
  const user = keyed ?? users.find((u) => u.role === role);
  if (!user) throw new Error(`No shell fixture user for ${role}`);
  return user;
}

/** Open the user menu with the keyboard and return its popup element. */
export async function openUserMenu(user, fixtureUser) {
  const trigger = screen.getByRole('button', {
    name: new RegExp(`${escapeRegExp(fixtureUser.name)}|user menu|account menu`, 'i'),
  });
  trigger.focus();
  await user.keyboard('{Enter}');
  let popup = null;
  await waitFor(() => {
    popup = screen.queryByRole('menu') ?? screen.queryByRole('dialog');
    if (!popup) throw new Error('User menu did not open');
  });
  return { trigger, popup };
}

/**
 * Theme choice options in an open menu (menuitemradio or radio), in DOM order,
 * as { name, element, checked }.
 */
export function queryThemeOptions(container) {
  const options = [];
  for (const role of ['menuitemradio', 'radio']) {
    for (const name of ['System', 'Light', 'Dark']) {
      for (const element of within(container).queryAllByRole(role, { name })) {
        const checked = within(container)
          .queryAllByRole(role, { name, checked: true })
          .includes(element);
        options.push({ name, element, checked });
      }
    }
  }
  return options.sort((a, b) =>
    a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
}

/** The theme option element named `name` in an open menu. */
export function getThemeOption(container, name) {
  const option = queryThemeOptions(container).find((o) => o.name === name);
  if (!option) throw new Error(`No theme option ${name}`);
  return option.element;
}
