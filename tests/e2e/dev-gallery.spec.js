// The development-only design-system gallery (#/dev/gallery) in Chromium:
// availability, theme parameter, swatch values as painted, every overlay
// openable from a trigger, content-on-hover behaviour, the link to the shell
// preview, and no console error or /api request while it is used.
//
// Contract assumed (accessible names and roles only): the gallery sections
// are `section` elements headed "Tokens", "Typography and spacing", "Brand",
// "Status encodings", "Primitives" and "Formatting and labels"; overlay
// triggers carry aria-haspopup (Radix triggers do) and the tooltip trigger is
// the button "Show tooltip" (area 4 overlay tests).
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  THEMES,
  gallerySection,
  galleryUrl,
  gotoGallery,
  hexToRgbString,
  rootToken,
  watchPage,
} from './helpers/dev-a11y-style.js';

const SECTIONS = ['Tokens', 'Typography and spacing', 'Brand', 'Status encodings', 'Primitives', 'Formatting and labels'];
const POPUP_ROLES = ['dialog', 'alertdialog', 'menu', 'listbox'];
// Radix triggers carry aria-haspopup; the Radix Select trigger is a combobox.
const OVERLAY_TRIGGERS = ['[aria-haspopup]:not([aria-haspopup="false"])', 'button[role="combobox"]']
  .map((s) => `${s}:not([disabled]):not([aria-disabled="true"])`)
  .join(', ');

/** Colour token names declared (with a hex value) in a tokens.css block. */
function declaredColourTokens(theme) {
  const css = readFileSync(path.join(REPO_ROOT, 'src/ui/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const darkBlock = css.match(/:root\[data-theme=["']?dark["']?\]\s*\{([^}]*)\}/);
  const lightBlock = css.match(/(?:^|[\s,}]):root\s*\{([^}]*)\}/);
  const names = (block) =>
    block ? [...block[1].matchAll(/(--[\w-]+)\s*:\s*#[0-9a-f]{3,8}\b/gi)].map((m) => m[1]) : [];
  const light = names(lightBlock);
  return theme === 'dark' ? [...new Set([...light, ...names(darkBlock)])] : light;
}

async function visiblePopups(page) {
  let count = 0;
  for (const role of POPUP_ROLES) {
    const all = page.getByRole(role);
    const n = await all.count();
    for (let i = 0; i < n; i += 1) if (await all.nth(i).isVisible()) count += 1;
  }
  return count;
}

test.describe('availability', () => {
  // @spec UI-DS-DEV-001, UI-DS-DEV-011
  test('serves the gallery at #/dev/gallery in the dev server with its h1, title and sections', async ({ page }) => {
    await gotoGallery(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Design system gallery');
    await expect(page).toHaveTitle('Design system gallery · Groundline');
    for (const name of SECTIONS) {
      await expect(page.getByRole('heading', { name, exact: true }), name).toBeVisible();
    }
  });

  // @spec UI-DS-DEV-011
  test('links to the shell preview, which opens inside the same dev server', async ({ page }) => {
    await gotoGallery(page);
    const link = page.getByRole('link', { name: /shell preview/i });
    await expect(link).toBeVisible();
    expect(await link.getAttribute('href')).toMatch(/#\/dev\/shell(\?|$)/);
    await link.click();
    await expect.poll(() => page.evaluate(() => window.location.hash)).toMatch(/^#\/dev\/shell/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});

test.describe('theme parameter', () => {
  // @spec UI-DS-DEV-004
  test('theme=dark applies the dark theme while the gate is closed, and never writes groundline:theme', async ({ page }) => {
    await gotoGallery(page, 'dark');
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    // The dev server's HTML transform writes the gate; slice 1 keeps it closed.
    expect(await html.getAttribute('data-dark-theme-gate')).toMatch(/^(open|closed)$/);
    expect(await rootToken(page, '--bg')).toMatch(/^#13212b$/i);
    expect(await page.evaluate(() => localStorage.getItem('groundline:theme'))).toBeNull();
  });

  // @spec UI-DS-DEV-004
  test('keeps a stored groundline:theme value untouched, and applies light without a theme parameter', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('groundline:theme', 'dark');
        sessionStorage.setItem('seeded', '1');
      }
    });
    await page.emulateMedia({ colorScheme: 'dark' });
    await gotoGallery(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await rootToken(page, '--bg')).toMatch(/^#f5f7f8$/i);
    expect(await page.evaluate(() => localStorage.getItem('groundline:theme'))).toBe('dark');

    await gotoGallery(page, 'light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.goto(galleryUrl('dark'));
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => localStorage.getItem('groundline:theme'))).toBe('dark');
  });
});

test.describe('Tokens section', () => {
  for (const theme of THEMES) {
    // @spec UI-DS-DEV-005
    test(`shows every colour token of the ${theme} theme with the value the browser paints`, async ({ page }) => {
      await gotoGallery(page, theme);
      const section = gallerySection(page, 'Tokens');
      await expect(section).toBeVisible();
      const text = (await section.innerText()).toLowerCase();
      const names = declaredColourTokens(theme);
      expect(names.length).toBeGreaterThan(10);
      for (const name of names) {
        const painted = (await rootToken(page, name)).toLowerCase();
        // A token is opaque #RRGGBB, or #RRGGBBAA where its spec sets an opacity (UI-DS-TOKEN-048, --scrim).
        expect(painted, `${name} resolves to a hex value`).toMatch(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/);
        expect(text, `${name} swatch`).toContain(name.toLowerCase());
        expect(text, `${name} value ${painted}`).toContain(painted);
      }
      // A swatch paints its colour: some element in the section has each brand value as its background.
      const brand = await rootToken(page, '--brand');
      const painted = await section.evaluate(
        (el, rgb) => [...el.querySelectorAll('*')].some((n) => getComputedStyle(n).backgroundColor === rgb),
        hexToRgbString(brand),
      );
      expect(painted).toBe(true);
    });
  }
});

test.describe('overlays and content on hover', () => {
  // @spec UI-DS-DEV-009
  test('opens every overlay of the Primitives section from its trigger and closes it with Escape', async ({ page }) => {
    await gotoGallery(page);
    const section = gallerySection(page, 'Primitives');
    const triggers = section.locator(OVERLAY_TRIGGERS);
    const count = await triggers.count();
    expect(count).toBeGreaterThanOrEqual(5);
    const opened = new Set();
    for (let i = 0; i < count; i += 1) {
      const trigger = triggers.nth(i);
      if (!(await trigger.isVisible())) continue;
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      await expect.poll(() => visiblePopups(page), `overlay ${i} opens`).toBeGreaterThan(0);
      for (const role of POPUP_ROLES) if (await page.getByRole(role).first().isVisible().catch(() => false)) opened.add(role);
      await page.keyboard.press('Escape');
      await expect.poll(() => visiblePopups(page), `overlay ${i} closes`).toBe(0);
    }
    // Dialog, sheet and confirm dialog (dialog or alertdialog), a menu and a listbox.
    expect(opened.has('dialog') || opened.has('alertdialog')).toBe(true);
    expect(opened.has('menu')).toBe(true);
    expect(opened.has('listbox')).toBe(true);

    for (const name of ['Open dialog', 'Open confirm dialog', 'Open sheet']) {
      const trigger = section.getByRole('button', { name, exact: true });
      await trigger.click();
      await expect(page.getByRole('dialog').or(page.getByRole('alertdialog')).first(), name).toBeVisible();
      await page.keyboard.press('Escape');
      await expect.poll(() => visiblePopups(page)).toBe(0);
    }
    await section.getByRole('button', { name: 'Show tooltip', exact: true }).hover();
    await expect(page.getByRole('tooltip')).toBeVisible();
  });

  // @spec UI-DS-A11Y-007
  test('tooltips are hoverable, persistent and dismissible with Escape', async ({ page }) => {
    await gotoGallery(page);
    const trigger = gallerySection(page, 'Primitives').getByRole('button', { name: 'Show tooltip', exact: true });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toBeVisible();

    // Hoverable: moving the pointer from the trigger onto the tooltip keeps it open.
    const content = page.locator('[data-radix-popper-content-wrapper]').filter({ has: page.locator('[data-state]') }).last();
    const box = (await content.boundingBox()) ?? (await tooltip.boundingBox());
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
    await page.waitForTimeout(400);
    await expect(tooltip).toBeVisible();

    // Persistent: it stays while hovered, with no timeout.
    await page.waitForTimeout(2500);
    await expect(tooltip).toBeVisible();

    // Dismissible: Escape closes it without moving the pointer.
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
  });

  // @spec UI-DS-A11Y-007
  test('popovers stay open until dismissed, and Escape or an outside click dismisses them', async ({ page }) => {
    await gotoGallery(page);
    const section = gallerySection(page, 'Primitives');
    const excluded = ['Open dialog', 'Open confirm dialog', 'Open sheet'];
    const candidates = section.locator('button[aria-haspopup="dialog"]');
    let trigger = null;
    for (let i = 0; i < (await candidates.count()); i += 1) {
      const name = ((await candidates.nth(i).getAttribute('aria-label')) || (await candidates.nth(i).innerText())).trim();
      if (!excluded.includes(name) && (await candidates.nth(i).isVisible())) {
        trigger = candidates.nth(i);
        break;
      }
    }
    expect(trigger, 'a popover trigger in the Primitives section').not.toBeNull();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const popover = page.getByRole('dialog').last();
    await expect(popover).toBeVisible();
    await page.waitForTimeout(2500);
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();

    await trigger.click();
    await expect(popover).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(popover).toBeHidden();
  });
});

test.describe('quiet by construction', () => {
  for (const theme of THEMES) {
    // @spec UI-DS-DEV-003, UI-DS-DEV-012
    test(`the ${theme} gallery sends no /api request and logs no console error while every overlay is used`, async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const section = gallerySection(page, 'Primitives');
      const triggers = section.locator(OVERLAY_TRIGGERS);
      for (let i = 0; i < (await triggers.count()); i += 1) {
        const trigger = triggers.nth(i);
        if (!(await trigger.isVisible())) continue;
        await trigger.scrollIntoViewIfNeeded();
        await trigger.click();
        await page.keyboard.press('Escape');
      }
      await section.getByRole('button', { name: 'Show tooltip', exact: true }).hover();
      await page.waitForTimeout(300);
      await expect(page.getByText(/Unknown \(/)).toHaveCount(0);
      await expect(page.getByText('(timezone missing)')).toHaveCount(0);
      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });
  }
});

test.describe('page header', () => {
  for (const width of [1280, 375]) {
    // @spec UI-DS-PAGE-002, UI-DS-PAGE-017
    test(`at ${width} px the description wraps whole beneath the h1 and the actions sit at the header's right edge or as one group under the title`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await gotoGallery(page);
      const m = await page.evaluate(() => {
        const header = document.querySelector('[data-slot="page-header"]');
        const h1 = header.querySelector('h1');
        const p = header.querySelector('p');
        const link = header.querySelector('a[href]');
        const actions = link.parentElement;
        const r = (el) => el.getBoundingClientRect();
        const style = getComputedStyle(p);
        return {
          header: r(header),
          h1: r(h1),
          p: r(p),
          lineHeight: parseFloat(style.lineHeight),
          clipped: p.scrollWidth > p.clientWidth + 1 || style.whiteSpace === 'nowrap' || style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none',
          actions: r(actions),
          link: r(link),
        };
      });
      expect(m.p.top).toBeGreaterThanOrEqual(m.h1.bottom - 1);
      // The description wraps to as many whole lines as it needs and is never cut (UI-DS-PAGE-017).
      const lines = Math.round(m.p.height / m.lineHeight);
      expect(lines).toBeGreaterThanOrEqual(1);
      expect(Math.abs(m.p.height - lines * m.lineHeight)).toBeLessThanOrEqual(1);
      expect(m.clipped).toBe(false);
      // At 1280 px the gallery description fits on one line.
      if (width === 1280) expect(lines).toBe(1);
      if (m.actions.top < m.h1.bottom - 1) {
        // Beside the title, the actions end at the header's right edge (UI-DS-PAGE-002).
        expect(Math.abs(m.link.right - m.header.right)).toBeLessThanOrEqual(1);
        expect(Math.abs(m.actions.right - m.header.right)).toBeLessThanOrEqual(1);
      } else {
        // Moved as one group onto a line under the title, inside the header (UI-DS-PAGE-017).
        expect(m.actions.left).toBeGreaterThanOrEqual(m.header.left - 1);
        expect(m.actions.right).toBeLessThanOrEqual(m.header.right + 1);
        expect(m.link.top).toBeGreaterThanOrEqual(m.actions.top - 1);
      }
    });
  }
});
