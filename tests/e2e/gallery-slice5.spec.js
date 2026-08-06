// The slice 5 specimens of the design-system gallery (#/dev/gallery) in
// Chromium, in both themes (sub-slice 5a, area A5, decisions G107 and G108):
// the multi-select Combobox (value an array, checked options, chosen values as
// removable chips) and the DiffCard (before and after columns per changed
// field, unchanged fields collapsed), with no console error and no /api
// request.
//
// Staged under tests/_pending/e2e/; the 5a pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Development
// Gallery: the Primitives row, every primitive in each of its variants and
// states; Page patterns: the diff card), UI-DS-DEV-009, UI-DS-PAGE-008 and
// 009, and decisions G107 and G108 in docs/research/slice5/decisions-5.md.
// Behavior and wiring are covered in
// tests/unit/primitives/Combobox-multiple.test.jsx and DiffCard.test.jsx;
// this file checks the specimens exist and measures what jsdom cannot (the
// before and after columns side by side, the chips beside the control).
//
// Contract assumed (the same choices as the unit tests):
//   - The multi-select specimen sits in the Primitives section; its trigger
//     is a button with role combobox whose listbox carries
//     aria-multiselectable="true", whose options carry aria-checked, and whose
//     chips carry a remove button named "Remove {label}". The fixture options
//     are the gallery's own, so the tests read them from the page.
//   - The DiffCard specimen sits under an h3 whose name contains "DiffCard";
//     its changed fields are a table (cells: label, before, after) and its
//     unchanged fields sit behind one disclosure button with aria-expanded.
//
// Roles affected: none (the gallery is development-only and sends no /api
// request). Screenshots are written per theme under
// docs/research/slice5/screens/5a/after/, the "after" half of the 5a gallery
// captures (the pre-flight writes the "before" half); they are evidence for
// human review, never compared.
//
// Vitest is not involved: Playwright project 'chromium' on port 5174. Test
// data only.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT, THEMES, gallerySection, gotoGallery, watchPage } from './helpers/dev-a11y-style.js';

const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice5', 'screens', '5a', 'after');

/** The innermost element holding the h3 specimen heading whose name matches. */
function specimen(page, name) {
  return page.locator('div', { has: page.getByRole('heading', { level: 3, name }) }).last();
}

/** Opens each Combobox trigger of the Primitives section until one opens a multi-select listbox; returns that trigger. */
async function multiSelectTrigger(page) {
  const triggers = gallerySection(page, 'Primitives').locator('button[role="combobox"]');
  const count = await triggers.count();
  for (let i = 0; i < count; i += 1) {
    const trigger = triggers.nth(i);
    // The gallery also shows each control disabled (UI-DS-DEV-009); a disabled trigger opens no list.
    if (await trigger.isDisabled()) continue;
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const list = page.getByRole('listbox');
    await expect(list).toBeVisible();
    const multi = (await list.getAttribute('aria-multiselectable')) === 'true';
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    if (multi) return trigger;
  }
  return null;
}

async function ensureOpen(page, trigger) {
  const list = page.getByRole('listbox');
  if (!(await list.isVisible())) await trigger.click();
  await expect(list).toBeVisible();
  return list;
}

async function shoot(page, locator, name) {
  mkdirSync(SHOTS_DIR, { recursive: true });
  await locator.scrollIntoViewIfNeeded();
  await locator.screenshot({ path: path.join(SHOTS_DIR, name) });
}

for (const theme of THEMES) {
  test.describe(`gallery slice 5 specimens (${theme})`, () => {
    let watch;

    test.beforeEach(async ({ page }) => {
      watch = watchPage(page);
      await gotoGallery(page, theme);
    });

    test.afterEach(() => {
      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });

    // @spec UI-DS-DEV-009, UI-DS-FORM-024
    test('the Primitives section shows a multi-select Combobox: chosen options are checked and shown as removable chips', async ({ page }) => {
      const trigger = await multiSelectTrigger(page);
      expect(trigger, 'a Combobox in multiple mode in the Primitives section').not.toBeNull();
      const section = gallerySection(page, 'Primitives');

      // Uncheck any value the specimen starts with, so the two choices below are the whole value.
      let list = await ensureOpen(page, trigger);
      while ((await list.locator('[role="option"][aria-checked="true"]').count()) > 0) {
        await list.locator('[role="option"][aria-checked="true"]').first().click();
        list = await ensureOpen(page, trigger);
      }
      const options = list.getByRole('option');
      expect(await options.count()).toBeGreaterThanOrEqual(2);
      const firstName = (await options.nth(0).textContent()).trim();
      const secondName = (await options.nth(1).textContent()).trim();
      await options.nth(0).click();
      list = await ensureOpen(page, trigger);
      await list.getByRole('option', { name: secondName }).click();

      list = await ensureOpen(page, trigger);
      await expect(list.getByRole('option', { name: firstName })).toHaveAttribute('aria-checked', 'true');
      await expect(list.getByRole('option', { name: secondName })).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
      await expect(list).toBeHidden();

      const removeFirst = section.getByRole('button', { name: `Remove ${firstName}` });
      const removeSecond = section.getByRole('button', { name: `Remove ${secondName}` });
      await expect(removeFirst).toBeVisible();
      await expect(removeSecond).toBeVisible();
      // Each chip sits beside the control, never inside the trigger button.
      expect(await trigger.locator('button').count()).toBe(0);
      const triggerBox = await trigger.boundingBox();
      const chipBox = await removeFirst.boundingBox();
      const overlaps = chipBox.x < triggerBox.x + triggerBox.width && chipBox.x + chipBox.width > triggerBox.x && chipBox.y < triggerBox.y + triggerBox.height && chipBox.y + chipBox.height > triggerBox.y;
      expect(overlaps, 'a chip never covers the trigger').toBe(false);

      await shoot(page, specimen(page, /Combobox/), `gallery-combobox-multiple-${theme}.png`);

      await removeFirst.click();
      await expect(removeFirst).toHaveCount(0);
      await expect(removeSecond).toBeVisible();
      list = await ensureOpen(page, trigger);
      await expect(list.getByRole('option', { name: firstName })).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('Escape');
    });

    // @spec UI-DS-DEV-009, UI-DS-PAGE-008
    test('the gallery shows a DiffCard with before and after columns side by side for each changed field', async ({ page }) => {
      const card = specimen(page, /DiffCard/);
      await expect(card).toHaveCount(1);
      const table = card.getByRole('table').first();
      await expect(table).toBeVisible();
      await expect(table.getByRole('columnheader')).toHaveCount(3);

      const rows = table.getByRole('row').filter({ hasNot: page.getByRole('columnheader') });
      const rowCount = await rows.count();
      expect(rowCount).toBeGreaterThan(0);
      for (let i = 0; i < rowCount; i += 1) {
        const cells = rows.nth(i).getByRole('cell');
        const all = rows.nth(i).locator('th, td');
        expect(await all.count(), `row ${i}`).toBe(3);
        const [labelBox, beforeBox, afterBox] = await Promise.all([0, 1, 2].map((n) => all.nth(n).boundingBox()));
        // Label, before and after read left to right on one line of columns.
        expect(beforeBox.x, `row ${i}`).toBeGreaterThan(labelBox.x);
        expect(afterBox.x, `row ${i}`).toBeGreaterThan(beforeBox.x + beforeBox.width - 1);
        expect(Math.abs(afterBox.y - beforeBox.y), `row ${i}`).toBeLessThanOrEqual(1);
        expect(await cells.count(), `row ${i}`).toBeGreaterThanOrEqual(2);
      }

      // The before column lines up down the table, as does the after column.
      if (rowCount > 1) {
        const xs = await rows.evaluateAll((els) => els.map((row) => [...row.querySelectorAll('th, td')].map((c) => Math.round(c.getBoundingClientRect().x))));
        for (const cellXs of xs) expect(cellXs).toEqual(xs[0]);
      }
      await shoot(page, card, `gallery-diffcard-${theme}.png`);
    });

    // @spec UI-DS-DEV-009, UI-DS-PAGE-009
    test('the DiffCard specimen collapses its unchanged fields behind a disclosure that opens and closes', async ({ page }) => {
      const card = specimen(page, /DiffCard/);
      const toggle = card.locator('button[aria-expanded]').first();
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      const textClosed = (await card.innerText()).length;

      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const textOpen = (await card.innerText()).length;
      expect(textOpen, 'opening shows the unchanged fields').toBeGreaterThan(textClosed);
      await shoot(page, card, `gallery-diffcard-expanded-${theme}.png`);

      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect((await card.innerText()).length).toBe(textClosed);
    });
  });
}
