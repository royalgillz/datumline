// The app shell frame (UI-NAV App Shell): skip link and main region, top bar,
// sidebar drawer below 1024 px, routed page changes, and the print route
// without chrome. Rendered by the real App on the development-only shell
// preview, the Ready-equivalent screen of slice 1.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import {
  getDrawerButton,
  getSidebarNav,
  renderShell,
  resetBrowserState,
  setViewportWidth,
} from '../helpers/shell.jsx';
import { REPO_ROOT } from '../helpers/formatting.js';

beforeEach(() => {
  resetBrowserState();
});

describe('frame', () => {
  // @spec UI-NAV-SHELL-001
  it('renders the top bar, sidebar and main region together on a routed page', async () => {
    await renderShell({ role: 'qa_lead', path: '#/work' });
    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(getSidebarNav()).toBeInTheDocument();
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(within(main).getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
  });

  // @spec UI-NAV-SHELL-019
  it('gives the main region id="main-content" and makes it the skip link target', async () => {
    const { user } = await renderShell({ role: 'qas', path: '#/work' });
    const main = screen.getByRole('main');
    expect(main.id).toBe('main-content');
    expect(document.querySelectorAll('#main-content')).toHaveLength(1);

    // The skip link is the first stop in the tab order.
    document.body.focus();
    await user.tab();
    const skip = screen.getByRole('link', { name: /skip to (the )?(main )?content/i });
    expect(skip).toHaveFocus();
    const href = skip.getAttribute('href') ?? '';
    const controls = skip.getAttribute('aria-controls') ?? '';
    expect(href.endsWith('#main-content') || controls === 'main-content').toBe(true);

    await user.keyboard('{Enter}');
    await waitFor(() => expect(main).toHaveFocus());
    // Following the skip link does not leave the routed page.
    expect(within(main).getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
  });
});

describe('routed page changes', () => {
  // @spec UI-NAV-SHELL-020
  it('swaps the routed page with no transition: the old page never coexists with the new one', async () => {
    const { user } = await renderShell({ role: 'qa_lead', path: '#/work' });
    const main = screen.getByRole('main');
    let maxHeadings = main.querySelectorAll('h1').length;
    const observer = new MutationObserver(() => {
      maxHeadings = Math.max(maxHeadings, main.querySelectorAll('h1').length);
    });
    observer.observe(main, { childList: true, subtree: true });

    await user.click(within(getSidebarNav()).getByRole('link', { name: 'Pipeline' }));
    await screen.findByRole('heading', { level: 1, name: 'Pipeline' });
    observer.disconnect();

    expect(maxHeadings).toBe(1);
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
    // No element in the main region carries an inline transition or animation.
    for (const el of [main, ...main.querySelectorAll('*')]) {
      const style = el.getAttribute('style') ?? '';
      expect(style).not.toMatch(/transition|animation|opacity:\s*0/i);
    }
  });
});

describe('sidebar drawer below 1024 px', () => {
  // @spec UI-NAV-SHELL-014
  it('opens the navigation as a modal drawer from a menu button', async () => {
    const { user } = await renderShell({ role: 'qa_lead', width: 800 });
    const menuButton = getDrawerButton();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(menuButton);
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('link', { name: 'My Work' })).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: 'Pipeline' })).toBeInTheDocument();
    // Modal: the page behind the drawer is covered (scrim) and inert to assistive technology.
    const isModal =
      drawer.getAttribute('aria-modal') === 'true' ||
      document.querySelector('#main-content')?.closest('[aria-hidden="true"], [inert]') != null;
    expect(isModal).toBe(true);
  });

  // @spec UI-NAV-SHELL-015, UI-NAV-SHELL-016
  it('closes the drawer on Escape and returns focus to the menu button', async () => {
    const { user } = await renderShell({ role: 'administrator', width: 800 });
    const menuButton = getDrawerButton();
    await user.click(menuButton);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(menuButton).toHaveFocus());
  });

  // @spec UI-NAV-SHELL-014
  it('uses the drawer only below 1024 px: at 1024 px the sidebar is in the page', async () => {
    await renderShell({ role: 'qa_lead', width: 1024 });
    expect(getSidebarNav()).toBeInTheDocument();
    expect(getSidebarNav().closest('[role="dialog"]')).toBeNull();
    setViewportWidth(1280);
    expect(getSidebarNav()).toBeInTheDocument();
  });
});

describe('print route', () => {
  // @spec UI-NAV-SHELL-024, UI-NAV-ROUTE-010
  it('renders #/evaluations/:id/print with no top bar, sidebar or banner slot', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034/print' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByRole('banner')).toBeNull();
    expect(screen.queryAllByRole('navigation')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /collapse|expand|open (navigation|menu)/i })).toBeNull();
    expect(screen.queryByRole('link', { name: 'My Work' })).toBeNull();
    expect(screen.queryByText('Local pilot · synthetic data only')).toBeNull();
    // No shell banner region (status or alert) around the page either.
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
  });

  // @spec UI-NAV-SHELL-001, UI-NAV-SHELL-024
  it('keeps the top bar on the evaluation route itself', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034' });
    expect(screen.getAllByRole('banner')).toHaveLength(1);
  });
});

describe('drawer built on the Sheet primitive', () => {
  async function openDrawer(role = 'qa_lead') {
    const view = await renderShell({ role, path: '#/work', width: 800 });
    const menuButton = getDrawerButton();
    await view.user.click(menuButton);
    const drawer = await screen.findByRole('dialog');
    return { ...view, menuButton, drawer };
  }

  // @spec UI-DS-PRIM-017
  it('builds the drawer on the src/ui Sheet, not on radix-ui directly', async () => {
    const source = readFileSync(path.join(REPO_ROOT, 'src/shell/Sidebar.jsx'), 'utf8');
    expect(source).not.toMatch(/from\s+['"]radix-ui['"]/);
    expect(source).toMatch(/import\s*\{[^}]*\bSheet\b[^}]*\}\s*from\s*['"]\.\.\/ui\/Sheet\.jsx['"]/);
    const { drawer } = await openDrawer();
    // The Sheet panel: its raised surface and e3 elevation, placed at the left edge.
    expect(drawer.className.split(/\s+/)).toEqual(expect.arrayContaining(['bg-surface-raised', 'shadow-e3', 'left-0']));
    expect(drawer.className.split(/\s+/)).not.toContain('right-0');
    expect(within(drawer).getByRole('link', { name: 'My Work' })).toBeInTheDocument();
  });

  // @spec UI-DS-TOKEN-048
  it('puts the shared --scrim backdrop behind the drawer, with no other scrim colour', async () => {
    await openDrawer();
    const scrims = [...document.querySelectorAll('.bg-scrim')];
    expect(scrims).toHaveLength(1);
    expect(scrims[0].className).toMatch(/(^|\s)fixed(\s|$)/);
    expect(scrims[0].className).toMatch(/(^|\s)inset-0(\s|$)/);
    expect(document.querySelector('[class*="bg-text/"], [class*="bg-black/"], [class*="bg-bg/"]')).toBeNull();
    const source = readFileSync(path.join(REPO_ROOT, 'src/shell/Sidebar.jsx'), 'utf8');
    expect(source).not.toMatch(/bg-(text|black|bg)\/\d+/);
  });

  // @spec UI-DS-TOKEN-033
  it('paints the drawer on the raised surface, lighter than --surface in the dark theme', async () => {
    const { drawer } = await openDrawer('administrator');
    expect(drawer.className.split(/\s+/)).toContain('bg-surface-raised');
    expect(drawer.className.split(/\s+/)).not.toContain('bg-surface');
  });

  // @spec UI-NAV-SHELL-014, UI-NAV-SHELL-016
  it('closes from its close button and returns focus to the menu button', async () => {
    const { user, menuButton, drawer } = await openDrawer();
    await user.click(within(drawer).getByRole('button', { name: /^close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(menuButton).toHaveFocus());
  });

  // @spec UI-NAV-SHELL-014, UI-NAV-SHELL-016
  it('closes when the user follows a navigation item and returns focus to the menu button', async () => {
    const { user, menuButton, drawer } = await openDrawer();
    await user.click(within(drawer).getByRole('link', { name: 'Pipeline' }));
    await screen.findByRole('heading', { level: 1, name: 'Pipeline' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(menuButton).toHaveFocus());
  });

  // @spec UI-NAV-SHELL-014
  it('names the drawer as the Groundline navigation and keeps 40 px touch targets for its items', async () => {
    const { drawer } = await openDrawer();
    expect(drawer).toHaveAccessibleName('Groundline navigation');
    for (const link of within(drawer).getAllByRole('link')) {
      expect(link.className, link.textContent).toMatch(/(^|\s)h-10(\s|$)/);
    }
  });
});
