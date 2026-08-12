// The active sidebar item in view (sub-slice 11b, shell carry-overs; shell
// design, Decisions row "Active sidebar item in view"; slice-9 C23): on
// every route change the sidebar scrolls the current page's item into view
// inside its own list, and while the list overflows it fades each edge
// beyond which items lie.
//
// jsdom lays nothing out, so the geometry is stubbed: the Primary navigation
// list is 400 px tall from y 100 with 1200 px of content, and the current
// page's link sits at y 700 to 736 before the list scrolls, below the fold.
//
// DOM contract: the navigation list carries data-fade-top and
// data-fade-bottom ("true" while items lie beyond that edge) and paints the
// fade as a mask on the list.
//
// Spec citation: UI-NAV-SHELL-044.
//
// Vitest project 'ui' (jsdom). Test data only.
import { waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getSidebarNav, renderShell, resetBrowserState } from '../helpers/shell.jsx';

beforeAll(async () => {
  await Promise.all([import('@/app/App.jsx'), import('@/shell/dev/ShellPreview.jsx')]);
}, 120000);

const isList = (el) => el?.tagName === 'NAV' && el.getAttribute('aria-label') === 'Primary' && !el.closest('[role="dialog"]');

beforeEach(() => {
  resetBrowserState();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function box() {
    if (isList(this)) return { x: 0, y: 100, left: 0, right: 256, top: 100, bottom: 500, width: 256, height: 400, toJSON: () => ({}) };
    if (this.getAttribute?.('aria-current') === 'page' && isList(this.closest('nav'))) {
      // The item moves up as the list scrolls.
      const top = 700 - this.closest('nav').scrollTop;
      return { x: 0, y: top, left: 0, right: 256, top, bottom: top + 36, width: 256, height: 36, toJSON: () => ({}) };
    }
    return { x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function height() {
    return isList(this) ? 400 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function height() {
    return isList(this) ? 1200 : 0;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  resetBrowserState();
});

describe('the active sidebar item in view', () => {
  // @spec UI-NAV-SHELL-044
  it('scrolls the list, not the page, so the current item shows, and fades both edges while items lie beyond them', async () => {
    const pageScroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    await renderShell({ role: 'administrator', path: '#/admin/health', width: 1280 });
    const nav = getSidebarNav();
    // The item's bottom (736) meets the list's bottom (500): the list scrolls by 236.
    await waitFor(() => expect(nav.scrollTop).toBe(236));
    expect(pageScroll).not.toHaveBeenCalled();
    expect(nav.getAttribute('data-fade-top')).toBe('true');
    expect(nav.getAttribute('data-fade-bottom')).toBe('true');
    expect(nav.style.maskImage || nav.style.webkitMaskImage).toMatch(/linear-gradient/);
  });

  // @spec UI-NAV-SHELL-044
  it('shows no fade at an edge with nothing beyond it', async () => {
    await renderShell({ role: 'administrator', path: '#/admin/health', width: 1280 });
    const nav = getSidebarNav();
    await waitFor(() => expect(nav.scrollTop).toBe(236));
    nav.scrollTop = 0;
    nav.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(nav.getAttribute('data-fade-top')).toBeNull());
    expect(nav.getAttribute('data-fade-bottom')).toBe('true');
    nav.scrollTop = 800;
    nav.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(nav.getAttribute('data-fade-bottom')).toBeNull());
    expect(nav.getAttribute('data-fade-top')).toBe('true');
  });
});
