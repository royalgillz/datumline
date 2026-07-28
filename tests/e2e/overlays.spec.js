// Overlay behaviour in a real browser, on the design-system gallery:
// focus trap and focus return, Escape, the Sheet entering from the right edge,
// and the hoverable, Escape-dismissible tooltip.
import { test, expect } from '@playwright/test';
import { openGallery, focusIsInside, TRIGGERS } from './helpers/primitives-part2.js';

test.describe('overlays on the design-system gallery', () => {
  test.beforeEach(async ({ page }) => {
    await openGallery(page);
  });

  // @spec UI-DS-OVERLAY-001, UI-DS-OVERLAY-002, UI-DS-OVERLAY-003
  test('Dialog traps focus, closes on Escape and returns focus to its trigger', async ({ page }) => {
    const trigger = page.getByRole('button', { name: TRIGGERS.dialog, exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(await focusIsInside(page, dialog)).toBe(true);

    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Tab');
      expect(await focusIsInside(page, dialog)).toBe(true);
    }
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Shift+Tab');
      expect(await focusIsInside(page, dialog)).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  // @spec UI-DS-OVERLAY-002, UI-DS-OVERLAY-003, UI-DS-OVERLAY-005
  test('ConfirmDialog names its effect, closes on Escape and returns focus', async ({ page }) => {
    const trigger = page.getByRole('button', { name: TRIGGERS.confirmDialog, exact: true });
    await trigger.click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^ok$/i })).toHaveCount(0);
    // The confirm control names an effect: more than one word, never "OK" or "Confirm".
    const buttons = await dialog.getByRole('button').allInnerTexts();
    const effect = buttons.map((t) => t.trim()).filter((t) => t && !/^(cancel|close)$/i.test(t));
    expect(effect.length).toBeGreaterThan(0);
    for (const name of effect) {
      expect(name).not.toMatch(/^(ok|confirm|yes)$/i);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  // @spec UI-DS-OVERLAY-001, UI-DS-OVERLAY-003, UI-DS-OVERLAY-004
  test('Sheet enters from the right edge, traps focus and returns focus to its trigger', async ({ page }) => {
    const viewport = page.viewportSize();
    const trigger = page.getByRole('button', { name: TRIGGERS.sheet, exact: true });
    await trigger.click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();

    // Wait for the entry animation to settle, then measure the panel.
    await expect
      .poll(async () => {
        const box = await sheet.boundingBox();
        return box ? Math.round(box.x + box.width) : -1;
      })
      .toBe(viewport.width);
    const box = await sheet.boundingBox();
    expect(box.x).toBeGreaterThan(viewport.width / 3);
    expect(Math.round(box.y)).toBe(0);
    expect(Math.round(box.height)).toBe(viewport.height);

    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(await focusIsInside(page, sheet)).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  // @spec UI-DS-OVERLAY-004
  test('Sheet slides in from the right: its first frame starts further right than where it settles', async ({ page }) => {
    const viewport = page.viewportSize();
    const trigger = page.getByRole('button', { name: TRIGGERS.sheet, exact: true });
    // Record the panel's left edge on every frame from the click until it settles.
    await page.evaluate(() => {
      window.__sheetXs = [];
      const sample = () => {
        const el = document.querySelector('[role="dialog"]');
        if (el) window.__sheetXs.push(el.getBoundingClientRect().x);
        if (window.__sheetXs.length < 40) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await trigger.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__sheetXs.length), { timeout: 5000 }).toBeGreaterThanOrEqual(10);
    const xs = await page.evaluate(() => window.__sheetXs);
    const first = xs[0];
    const last = xs[xs.length - 1];
    expect(first).toBeGreaterThan(last);
    expect(last + 1).toBeGreaterThan(viewport.width / 3);
    // Never enters from the left: no frame places the panel left of where it settles.
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(last - 1);
  });

  // @spec UI-DS-OVERLAY-008
  test('Tooltip stays visible while the pointer hovers over the tooltip itself', async ({ page }) => {
    const trigger = page.getByRole('button', { name: TRIGGERS.tooltip, exact: true });
    await trigger.hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toBeAttached();
    const text = (await tooltip.textContent()).trim();
    expect(text.length).toBeGreaterThan(0);

    // The visible tooltip surface (Radix popper wrapper) holding that text.
    const surface = page.locator('[data-radix-popper-content-wrapper]').filter({ hasText: text });
    await expect(surface).toBeVisible();
    const box = await surface.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
    await page.waitForTimeout(600);
    await expect(surface).toBeVisible();
    await expect(page.getByRole('tooltip')).toBeAttached();
  });

  // @spec UI-DS-OVERLAY-007
  test('Tooltip opened by hover is dismissed with Escape', async ({ page }) => {
    const trigger = page.getByRole('button', { name: TRIGGERS.tooltip, exact: true });
    await trigger.hover();
    await expect(page.getByRole('tooltip')).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
  });

  // @spec UI-DS-OVERLAY-007
  test('Tooltip opened by keyboard focus is dismissed with Escape and focus stays on the trigger', async ({ page }) => {
    const trigger = page.getByRole('button', { name: TRIGGERS.tooltip, exact: true });
    await trigger.focus();
    await expect(page.getByRole('tooltip')).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  // @spec UI-DS-A11Y-013
  test('inside an open Dialog and Sheet, Tab order follows visual order, including the Close button', async ({ page }) => {
    for (const name of [TRIGGERS.dialog, TRIGGERS.sheet]) {
      const trigger = page.getByRole('button', { name, exact: true });
      await trigger.click();
      const panel = page.getByRole('dialog');
      await expect(panel).toBeVisible();
      // Let the entry transition settle before measuring.
      await page.waitForTimeout(400);
      const { stops, misplaced } = await page.evaluate(() => {
        const root = document.querySelector('[role="dialog"]');
        const focusable = [
          ...root.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        ].filter((el) => !el.disabled && el.tabIndex >= 0 && !el.closest('[aria-hidden="true"]') && el.getClientRects().length > 0);
        const list = focusable.map((el) => {
          const r = el.getBoundingClientRect();
          return {
            name: (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40),
            rect: { top: r.top, left: r.left, height: r.height },
          };
        });
        // A focusable element taken out of flow (absolute or fixed) can sit
        // anywhere visually while keeping its DOM place; flag every one.
        const outOfFlow = focusable
          .filter((el) => {
            for (let n = el; n && n !== root; n = n.parentElement) {
              if (/absolute|fixed/.test(getComputedStyle(n).position)) return true;
            }
            return false;
          })
          .map((el) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim());
        return { stops: list, misplaced: outOfFlow };
      });
      expect(misplaced, `${name}: focusable elements positioned out of flow`).toEqual([]);
      expect(stops.length, name).toBeGreaterThan(1);
      expect(stops.some((s) => s.name === 'Close'), `${name}: Close button is a stop`).toBe(true);
      for (let i = 1; i < stops.length; i += 1) {
        const [a, b] = [stops[i - 1], stops[i]];
        const sameRow = Math.abs(a.rect.top - b.rect.top) < Math.max(8, Math.min(a.rect.height, b.rect.height) / 2);
        const forward = sameRow ? b.rect.left >= a.rect.left - 2 : b.rect.top > a.rect.top;
        expect(forward, `${name}: "${a.name}" then "${b.name}"`).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
    }
  });
});
