// Helpers for the shell layout browser tests (UI-NAV area 5) against the
// development-only shell preview `#/dev/shell?role=&theme=&path=`.
import { expect } from '@playwright/test';

/** The shell preview URL for a role, route hash and theme. */
export function shellUrl({ role = 'qa_lead', path = '#/work', theme = 'light' } = {}) {
  const params = new URLSearchParams({ role, theme, path });
  return `/#/dev/shell?${params.toString()}`;
}

/** Open the preview and wait for the routed page's h1. */
export async function openShell(page, options) {
  await page.goto(shellUrl(options));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

/**
 * The persistent sidebar navigation (the landmark holding "My Work", shown or inside a closed group of a long
 * navigation, UI-NAV-SHELL-041), outside any dialog.
 */
export function sidebarNav(page) {
  return page
    .getByRole('navigation', { name: /^(?![\s\S]*breadcrumb)/i })
    .filter({ has: page.getByRole('link', { name: 'My Work', exact: true, includeHidden: true }) })
    .first();
}

/** Width of the sidebar column: the enclosing aside, or the navigation itself. */
export async function sidebarWidth(page) {
  return sidebarNav(page).evaluate((nav) => {
    const column = nav.closest('aside') ?? nav;
    return Math.round(column.getBoundingClientRect().width);
  });
}

export function collapseButton(page) {
  return page.getByRole('button', { name: /collapse/i });
}

export function expandButton(page) {
  return page.getByRole('button', { name: /expand/i });
}

export function drawerButton(page) {
  return page.getByRole('button', { name: /open (navigation|menu)|navigation menu/i });
}

/** "#rrggbb" or "#rgb" as the "rgb(r, g, b)" string computed styles report. */
export function hexToRgb(hex) {
  let value = hex.trim().replace('#', '');
  if (value.length === 3) value = [...value].map((c) => c + c).join('');
  const n = Number.parseInt(value, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/**
 * The sidebar link `name` inside `nav`, first opening its group when the sidebar groups are
 * collapsible and that group is closed (UI-NAV-SHELL-041: a long navigation shows the open
 * groups' items only).
 */
export async function revealNavLink(nav, name) {
  const page = nav.page();
  const closed = nav.locator('ul[hidden]').filter({ has: page.getByRole('link', { name, exact: true, includeHidden: true }) });
  if ((await closed.count()) > 0) {
    const id = await closed.first().getAttribute('id');
    await nav.locator(`button[aria-controls="${id}"]`).click();
  }
  return nav.getByRole('link', { name, exact: true });
}
