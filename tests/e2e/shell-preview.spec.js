// The development-only shell preview (#/dev/shell?role=&theme=&path=) in
// Chromium: the real app shell per role, the role picker, theme and path
// parameters, navigation that keeps role and theme, placeholder pages, the
// unavailable Sign out, what the preview leaves out, and keyboard access
// (Tab reachability, Enter and Space, focus order, the skip link).
import { test, expect } from '@playwright/test';
import {
  ROLE_KEYS,
  SKIP_LINK_NAME,
  gotoPreview,
  previewQuery,
  previewUrl,
  rootToken,
  tabStops,
  watchPage,
} from './helpers/dev-a11y-style.js';
import { revealNavLink } from './helpers/shell.js';
import { SHELL_FIXTURE_USERS } from '../../src/shell/dev/fixtures.js';

const ROLE_LABEL_TEXT = {
  qas: /QAS|Quality Assurance Specialist/i,
  qa_lead: /QA Lead/i,
  ops_personnel: /Operational Personnel/i,
  ops_lead: /Operational Lead/i,
  program_director: /Program Director/i,
  administrator: /Administrator/i,
};

function sidebar(page) {
  return page
    .getByRole('navigation')
    .filter({ has: page.getByRole('link', { name: 'My Work', exact: true, includeHidden: true }) })
    .first();
}

test.describe('availability per role', () => {
  for (const role of ROLE_KEYS) {
    // @spec UI-NAV-DEV-001, UI-NAV-DEV-004, UI-NAV-DEV-005
    test(`renders the real app shell for the ${role} fixture user`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoPreview(page, { role, theme: 'light' });
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work');
      await expect(page.getByRole('banner')).toBeVisible();
      await expect(sidebar(page)).toBeVisible();
      await expect(page.locator('main#main-content')).toBeVisible();
      // Fixture user (the seed's staff name for the role) in the user menu trigger; fixture branding and environment.
      await expect(page.getByRole('button', { name: new RegExp(SHELL_FIXTURE_USERS[role].name) }).first()).toBeVisible();
      await expect(page.getByText('CARE NETWORK · CALL QUALITY', { exact: true }).first()).toBeVisible();
      await expect(page.getByRole('banner').getByText('Local pilot · synthetic data only', { exact: true })).toBeVisible();
      await expect(page).toHaveTitle('My Work · Datumline');
    });
  }

  // @spec UI-NAV-DEV-004
  test('derives what the shell offers from the role capabilities: "+ New evaluation" only for evaluation.author', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoPreview(page, { role: 'qas' });
    const banner = page.getByRole('banner');
    await expect(banner.getByRole('button', { name: /New evaluation/i }).or(banner.getByRole('link', { name: /New evaluation/i }))).toBeVisible();
    await gotoPreview(page, { role: 'qa_lead', path: '#/evaluations' });
    await expect(page.getByRole('banner').getByText(/New evaluation/i)).toHaveCount(0);
    await expect(sidebar(page).getByRole('link', { name: 'Evaluations', exact: true })).toBeVisible();
    await gotoPreview(page, { role: 'administrator' });
    await expect(await revealNavLink(sidebar(page), 'Users')).toBeVisible();
  });
});

test.describe('role picker', () => {
  for (const query of [{}, { role: 'nurse' }]) {
    // @spec UI-NAV-DEV-006
    test(`shows "Shell preview" with one link per role key when role is ${query.role ?? 'missing'}`, async ({ page }) => {
      await gotoPreview(page, { ...query, theme: 'light' });
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Shell preview');
      const main = page.locator('body');
      for (const role of ROLE_KEYS) {
        const link = main.getByRole('link', { name: ROLE_LABEL_TEXT[role] }).filter({ hasNot: page.locator('[aria-hidden="true"]') });
        await expect(link.first(), role).toBeVisible();
      }
      const hrefs = await page.getByRole('link').evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
      for (const role of ROLE_KEYS) {
        expect(hrefs.some((href) => new URLSearchParams(href.split('?')[1] ?? '').get('role') === role), role).toBe(true);
      }
    });
  }

  // @spec UI-NAV-DEV-006
  test('following a role link opens the shell for that role', async ({ page }) => {
    await gotoPreview(page, {});
    await page.getByRole('link', { name: ROLE_LABEL_TEXT.program_director }).first().click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work');
    expect((await previewQuery(page)).role).toBe('program_director');
    await expect(await revealNavLink(sidebar(page), 'SLA governance')).toBeVisible();
  });
});

test.describe('theme parameter', () => {
  // @spec UI-NAV-DEV-007
  test('theme=dark applies dark tokens whatever the gate, without writing datumline:theme', async ({ page }) => {
    await gotoPreview(page, { role: 'qa_lead', theme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await rootToken(page, '--surface')).toMatch(/^#1c2c38$/i);
    expect(await page.evaluate(() => localStorage.getItem('datumline:theme'))).toBeNull();
  });

  // @spec UI-NAV-DEV-007
  test('applies the light theme without a theme parameter, even with a stored dark choice', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('datumline:theme', 'dark');
        sessionStorage.setItem('seeded', '1');
      }
    });
    await page.emulateMedia({ colorScheme: 'dark' });
    await gotoPreview(page, { role: 'qa_lead' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await rootToken(page, '--bg')).toMatch(/^#f5f7f8$/i);
    expect(await page.evaluate(() => localStorage.getItem('datumline:theme'))).toBe('dark');
  });
});

test.describe('path parameter', () => {
  // @spec UI-NAV-DEV-008
  test('defaults to #/work and resolves #/ to #/work', async ({ page }) => {
    await gotoPreview(page, { role: 'qas' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work');
    await gotoPreview(page, { role: 'qas', path: '#/' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work');
  });

  // @spec UI-NAV-DEV-008
  test('resolves routes through the real route table and capability guard', async ({ page }) => {
    await gotoPreview(page, { role: 'qa_lead', path: '#/evaluations/EV-1034' });
    await expect(page.getByRole('heading', { level: 1 })).toContainText('EV-1034');
    await expect(page).toHaveTitle(/EV-1034 · Datumline$/);

    await gotoPreview(page, { role: 'qas', path: '#/users' });
    await expect(page.getByText('This page is not available for your role')).toBeVisible();
    await expect(page.getByRole('link', { name: /My Work/ }).last()).toBeVisible();

    await gotoPreview(page, { role: 'qas', path: '#/no-such-page' });
    await expect(page.getByText('This page does not exist')).toBeVisible();

    // The print view renders without the shell chrome.
    await gotoPreview(page, { role: 'qa_lead', path: '#/evaluations/EV-1034/print' });
    await expect(page.getByRole('banner')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'My Work', exact: true })).toHaveCount(0);
  });
});

test.describe('navigation inside the preview', () => {
  // @spec UI-NAV-DEV-009
  test('sidebar, breadcrumb, "+ New evaluation" and page links change only the path parameter', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoPreview(page, { role: 'qas', theme: 'dark', path: '#/work' });

    await sidebar(page).getByRole('link', { name: 'My evaluations', exact: true }).click();
    await expect.poll(async () => (await previewQuery(page)).path).toBe('#/evaluations');
    let query = await previewQuery(page);
    expect(query).toMatchObject({ route: '#/dev/shell', role: 'qas', theme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.getByRole('banner').getByText(/New evaluation/i).first().click();
    await expect.poll(async () => (await previewQuery(page)).path).toBe('#/evaluations/new');
    expect(await previewQuery(page)).toMatchObject({ role: 'qas', theme: 'dark' });

    await gotoPreview(page, { role: 'qas', theme: 'dark', path: '#/evaluations/EV-1034' });
    const crumb = page.getByRole('navigation', { name: /breadcrumb/i });
    await crumb.getByRole('link').first().click();
    await expect.poll(async () => (await previewQuery(page)).path).toBe('#/evaluations');
    expect(await previewQuery(page)).toMatchObject({ role: 'qas', theme: 'dark' });

    await gotoPreview(page, { role: 'qas', theme: 'dark', path: '#/no-such-page' });
    await page.getByRole('main').getByRole('link', { name: /My Work/ }).click();
    await expect.poll(async () => (await previewQuery(page)).path).toBe('#/work');
    query = await previewQuery(page);
    expect(query).toMatchObject({ route: '#/dev/shell', role: 'qas', theme: 'dark' });

    // Browser Back stays inside the preview.
    await page.goBack();
    await expect.poll(async () => (await previewQuery(page)).route).toBe('#/dev/shell');
  });
});

test.describe('pages and user menu', () => {
  // @spec UI-NAV-DEV-010
  test('renders an unshipped route as PlaceholderPage with its title, notice and a definition list', async ({ page }) => {
    await gotoPreview(page, { role: 'qa_lead', path: '#/evaluations/EV-1034?focus=sla' });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toContainText('EV-1034');
    await expect(main.getByText('Arrives in slice 3: Evaluation page', { exact: true })).toBeVisible();
    const dl = main.locator('dl');
    await expect(dl).toHaveCount(1);
    await expect(dl).toContainText('EV-1034');
    await expect(dl).toContainText('focus');
    await expect(dl).toContainText('sla');
    expect(await dl.locator('dt').count()).toBeGreaterThanOrEqual(3);
  });

  // @spec UI-NAV-DEV-011
  test('renders Sign out unavailable with the reason "Sign-out is not available in the shell preview"', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoPreview(page, { role: 'qa_lead' });
    await page.getByRole('banner').getByRole('button', { name: /Renee Castellano|user menu|account menu/i }).click();
    const signOut = page.getByRole('menuitem', { name: /sign out/i }).or(page.getByRole('button', { name: /sign out/i })).first();
    await expect(signOut).toBeVisible();
    await expect(signOut).toHaveAttribute('aria-disabled', 'true');
    await expect(signOut).toHaveAccessibleDescription(/Sign-out is not available in the shell preview/);
    await signOut.click({ force: true });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work');
    expect((await previewQuery(page)).route).toBe('#/dev/shell');
  });

  for (const role of ['qas', 'administrator']) {
    // @spec UI-NAV-DEV-012
    test(`leaves out boot states, banners, save and live status, the bell and the search trigger (${role})`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await gotoPreview(page, { role });
      for (const text of ['Opening Datumline', 'Loading your workspace', 'Still loading', 'Updating your workspace', 'All changes saved', 'Saving', 'Not saved', 'Reconnecting', 'Checking every minute', 'Live updates paused']) {
        await expect(page.getByText(text), text).toHaveCount(0);
      }
      await expect(page.getByText('Live', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /notifications/i })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /search/i })).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: /search/i })).toHaveCount(0);
    });
  }

  // @spec UI-NAV-DEV-003
  test('sends no /api request while every sidebar item of every role is followed', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    const watch = watchPage(page);
    for (const role of ROLE_KEYS) {
      await gotoPreview(page, { role });
      const names = await sidebar(page).getByRole('link').evaluateAll((links) => links.map((a) => a.textContent.trim()));
      for (const name of names) {
        await sidebar(page).getByRole('link', { name, exact: true }).click();
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      }
    }
    expect(watch.apiRequests).toEqual([]);
    expect(watch.consoleErrors).toEqual([]);
  });
});

test.describe('keyboard access', () => {
  // @spec UI-DS-A11Y-008
  test('every action in the shell is reachable by Tab', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoPreview(page, { role: 'administrator', path: '#/work' });
    // Open every closed sidebar group of the long navigation (UI-NAV-SHELL-041), so every action is on the page.
    const closedGroups = sidebar(page).locator('button[aria-expanded="false"]');
    while ((await closedGroups.count()) > 0) await closedGroups.first().click();
    // Move the sequential focus starting point back to the top of the document after those clicks.
    await page.evaluate(() => {
      document.body.setAttribute('tabindex', '-1');
      document.body.focus();
      document.body.removeAttribute('tabindex');
    });
    const stops = await tabStops(page);
    const reached = new Set(stops.map((s) => s.index));
    const actions = await page.evaluate(() => {
      const all = [...document.querySelectorAll('*')];
      const sel = 'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"]';
      return [...document.querySelectorAll(sel)]
        .filter((el) => {
          if (el.closest('[aria-hidden="true"], [inert]')) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          // The skip link is visually hidden until focused; it is still an action.
          return r.width > 0 && r.height > 0 && el.getAttribute('tabindex') !== '-1';
        })
        .map((el) => ({ index: all.indexOf(el), name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40) }));
    });
    expect(actions.length).toBeGreaterThan(10);
    const missed = actions.filter((a) => !reached.has(a.index)).map((a) => a.name);
    expect(missed).toEqual([]);
  });

  // @spec UI-DS-A11Y-008
  test('actions are operable by Enter and Space', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoPreview(page, { role: 'qa_lead', path: '#/work' });

    // Enter on a sidebar link navigates; the link's group is opened first when the navigation is too long to show every group.
    await (await revealNavLink(sidebar(page), 'Evaluations')).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Evaluations');

    // Space on the collapse button collapses the sidebar; Enter expands it again.
    await page.getByRole('button', { name: /collapse/i }).focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: /expand/i })).toBeVisible();
    await page.getByRole('button', { name: /expand/i }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /collapse/i })).toBeVisible();

    // Enter opens the user menu; Escape closes it.
    await page.getByRole('banner').getByRole('button', { name: /Renee Castellano|user menu|account menu/i }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
  });

  // @spec UI-DS-A11Y-013
  test('DOM order matches visual order: no positive tabindex, and focus moves forward within each region', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const target of [
      { role: 'administrator', path: '#/work' },
      { role: 'qas', path: '#/evaluations/EV-1034' },
    ]) {
      await gotoPreview(page, target);
      const positive = await page.evaluate(() =>
        [...document.querySelectorAll('[tabindex]')].filter((el) => Number(el.getAttribute('tabindex')) > 0).length,
      );
      expect(positive).toBe(0);
      const reordered = await page.evaluate(() =>
        [...document.querySelectorAll('body *')]
          .filter((el) => {
            const cs = getComputedStyle(el);
            const reversed = /reverse/.test(cs.flexDirection) || /reverse/.test(cs.flexWrap);
            const flexChild = el.parentElement && /flex|grid/.test(getComputedStyle(el.parentElement).display);
            return reversed || (flexChild && cs.order !== '0');
          })
          .filter((el) => el.querySelector('a[href], button, input, select, textarea, [tabindex]') || el.matches('a[href], button, input, select, textarea'))
          .map((el) => el.tagName.toLowerCase()),
      );
      expect(reordered).toEqual([]);

      const stops = await tabStops(page);
      expect(stops.length).toBeGreaterThan(3);
      // Regions are visited as contiguous runs.
      const runs = [];
      for (const stop of stops) if (runs.at(-1) !== stop.landmark) runs.push(stop.landmark);
      expect(new Set(runs).size, `regions in tab order: ${runs.join(' > ')}`).toBe(runs.length);
      // Within a region, each stop is below the previous one, or on the same row to its right.
      for (let i = 1; i < stops.length; i += 1) {
        const [a, b] = [stops[i - 1], stops[i]];
        if (a.landmark !== b.landmark) continue;
        // Within one scrolling container by content position, across containers by their laid-out boxes.
        const [ra, rb] = a.scroller === b.scroller ? [a.rect, b.rect] : [a.outer, b.outer];
        const sameRow = Math.abs(ra.top - rb.top) < Math.max(8, Math.min(ra.height, rb.height) / 2);
        const forward = sameRow ? rb.left >= ra.left - 2 : rb.top > ra.top;
        expect(forward, `"${a.name}" then "${b.name}" in ${a.landmark}`).toBe(true);
      }
    }
  });

  // @spec UI-DS-A11Y-024
  test('the first Tab stop is a skip link that moves focus to #main-content and keeps the preview route', async ({ page }) => {
    await gotoPreview(page, { role: 'ops_personnel', theme: 'light', path: '#/work' });
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: SKIP_LINK_NAME });
    await expect(skip).toBeFocused();
    const box = await skip.boundingBox();
    expect(box.width).toBeGreaterThan(1);
    expect(box.height).toBeGreaterThan(1);
    await page.keyboard.press('Enter');
    await expect
      .poll(() => page.evaluate(() => Boolean(document.getElementById('main-content')?.contains(document.activeElement))))
      .toBe(true);
    expect(await previewQuery(page)).toMatchObject({ route: '#/dev/shell', role: 'ops_personnel', path: '#/work' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work');
  });
});
