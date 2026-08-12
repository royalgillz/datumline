// The Textarea slash insert in the design-system gallery (#/dev/gallery,
// Primitives section) in Chromium, in both themes (sub-slice 4a, area A10):
// the gallery shows a Textarea with slashInsert over fixture snippets,
// including one that leaves a placeholder unfilled; the list sits beneath the
// field on the raised layer, aligned with its left edge and showing at most 8
// options before it scrolls; option type styles; focus never leaves the
// field; and no console error.
//
// Staged under tests/_pending/e2e/; the 4a pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Slash
// insert; Type scale: body-strong 14/20/500, small 13/18/400; Development
// Gallery: Primitives row, "From slice 4, a Textarea with slashInsert over
// fixture snippets, including one whose text leaves a placeholder
// unfilled"). Key handling and callbacks are covered in
// tests/unit/primitives/Textarea-slashInsert.test.jsx; this file measures
// what jsdom cannot.
//
// Contract assumed: the gallery's slash-insert Textarea is the one carrying
// aria-autocomplete="list" in the Primitives section (UI-DS-FORM-046); its
// list is role="listbox" named "Snippets" with role="option" children
// (UI-DS-FORM-047). The fixture snippets are the gallery's own, so the tests
// read titles and texts from the page rather than naming them.
//
// Roles affected: none (the gallery is development-only and sends no /api
// request). Screenshots of the open list are written per theme under
// docs/research/slice4/screens/4a/after/, the "after" half of the sub-slice
// 4a gallery captures (the pre-flight wrote the "before" half); they are
// evidence for human review, never compared.
//
// Vitest is not involved: Playwright project 'chromium' on port 5174. Test
// data only.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT, THEMES, gallerySection, gotoGallery, hexToRgbString, rootToken, watchPage } from './helpers/dev-a11y-style.js';

const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice4', 'screens', '4a', 'after');
const HINT_TEXT = 'Type / to insert a snippet.';

function slashField(page) {
  return gallerySection(page, 'Primitives').locator('textarea[aria-autocomplete="list"]').first();
}

function snippetList(page) {
  return page.getByRole('listbox', { name: 'Snippets' });
}

/** Empty the field, focus it and type `/` (keyboard input, which opens the list). */
async function openList(page) {
  const field = slashField(page);
  await field.scrollIntoViewIfNeeded();
  await field.fill('');
  await field.focus();
  await page.keyboard.type('/');
  await expect(snippetList(page)).toBeVisible();
  return field;
}

const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement);

for (const theme of THEMES) {
  test.describe(`gallery slash insert (${theme})`, () => {
    let watch;

    test.beforeEach(async ({ page }) => {
      watch = watchPage(page);
      await gotoGallery(page, theme);
    });

    test.afterEach(() => {
      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });

    // @spec UI-DS-DEV-016, UI-DS-DEV-009
    test('the Primitives section shows a slash-insert Textarea over fixture snippets, one leaving a placeholder unfilled', async ({ page }) => {
      await expect(slashField(page)).toHaveCount(1);
      await openList(page);
      const count = await snippetList(page).getByRole('option').count();
      expect(count).toBeGreaterThan(0);

      // Choose each option in turn; at least one selects an unfilled placeholder inside its inserted text.
      let unfilledSeen = false;
      for (let i = 0; i < count; i += 1) {
        const field = await openList(page);
        await snippetList(page).getByRole('option').nth(i).click();
        await expect(snippetList(page)).toBeHidden();
        const state = await field.evaluate((el) => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd }));
        expect(state.value.length).toBeGreaterThan(0);
        expect(state.value.startsWith('/')).toBe(false);
        if (state.end > state.start) {
          unfilledSeen = true;
          const placeholder = state.value.slice(state.start, state.end);
          // Typing replaces the selected placeholder.
          await page.keyboard.type('Test value');
          const after = await field.inputValue();
          expect(after).toBe(`${state.value.slice(0, state.start)}Test value${state.value.slice(state.end)}`);
          expect(placeholder.length).toBeGreaterThan(0);
        } else {
          expect(state.start).toBe(state.value.length);
        }
      }
      expect(unfilledSeen, 'a fixture snippet whose inserted text leaves a placeholder unfilled').toBe(true);
    });

    // The hint is rendered and described only while the field has focus (design-system design, "Slash hint on focus").
    // @spec UI-DS-FORM-046, UI-DS-FORM-053
    test('the field keeps its textbox role and shows the slash hint in its Field hint while it has focus', async ({ page }) => {
      const field = slashField(page);
      await expect(field).toHaveAttribute('aria-autocomplete', 'list');
      const label = await field.evaluate((el) => el.labels?.[0]?.textContent?.trim() ?? '');
      expect(label).not.toBe('');
      await expect(gallerySection(page, 'Primitives').getByRole('textbox', { name: label })).toHaveAttribute('aria-autocomplete', 'list');
      const hintPattern = new RegExp(HINT_TEXT.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
      await field.focus();
      await expect(field).toHaveAccessibleDescription(hintPattern);
      await expect(gallerySection(page, 'Primitives').getByText(HINT_TEXT, { exact: false }).first()).toBeVisible();
      await field.blur();
      await expect(field).not.toHaveAccessibleDescription(hintPattern);
      await expect(gallerySection(page, 'Primitives').getByText(HINT_TEXT, { exact: false })).toHaveCount(0);
    });

    // @spec UI-DS-FORM-034
    test('the list sits beneath the field on the raised e2 layer, aligned with its left edge, at most 8 options before it scrolls', async ({ page }) => {
      const field = await openList(page);
      const list = snippetList(page);
      const fieldBox = await field.boundingBox();
      const listBox = await list.boundingBox();
      expect(listBox.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height - 1);
      expect(Math.abs(listBox.x - fieldBox.x)).toBeLessThanOrEqual(1);

      // The nearest painted layer of the list (itself or an ancestor) is --surface-raised, with the e2 shadow in light.
      const layer = await list.evaluate((el) => {
        let node = el;
        while (node && node.nodeType === 1) {
          const cs = getComputedStyle(node);
          if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') return { background: cs.backgroundColor, shadow: cs.boxShadow };
          node = node.parentElement;
        }
        return null;
      });
      expect(layer).not.toBeNull();
      expect(layer.background).toBe(hexToRgbString(await rootToken(page, '--surface-raised')));
      if (theme === 'light') expect(layer.shadow).not.toBe('none');

      const fit = await list.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const rows = [...el.querySelectorAll('[role="option"]')].map((o) => o.getBoundingClientRect());
        const fullyVisible = rows.filter((r) => r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5).length;
        return { total: rows.length, fullyVisible, scrolls: el.scrollHeight > el.clientHeight + 1 };
      });
      // The specimen lists more than 8 snippets, so the cap shows: exactly 8 whole rows, and the rest by scrolling.
      expect(fit.total).toBeGreaterThan(8);
      expect(fit.fullyVisible).toBe(8);
      expect(fit.scrolls).toBe(true);

      mkdirSync(SHOTS_DIR, { recursive: true });
      const pad = 16;
      const top = Math.max(0, fieldBox.y - pad);
      await page.screenshot({
        path: path.join(SHOTS_DIR, `gallery-textarea-slash-${theme}.png`),
        clip: {
          x: Math.max(0, Math.min(fieldBox.x, listBox.x) - pad),
          y: top,
          width: Math.max(fieldBox.width, listBox.width) + 2 * pad,
          height: listBox.y + listBox.height + pad - top,
        },
      });
    });

    // @spec UI-DS-FORM-035
    test('each option shows its title in body-strong and its preview in small muted text clamped to two lines, the first active', async ({ page }) => {
      const field = await openList(page);
      const muted = hexToRgbString(await rootToken(page, '--text-muted'));
      const first = snippetList(page).getByRole('option').first();
      await expect(first).toHaveAttribute('aria-selected', 'true');
      const options = await snippetList(page)
        .getByRole('option')
        .evaluateAll((els) =>
          els.map((option) => {
            const leaves = [...option.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent.trim() !== '');
            const style = (el) => {
              const cs = getComputedStyle(el);
              return { fontSize: cs.fontSize, fontWeight: cs.fontWeight, color: cs.color, lineHeight: parseFloat(cs.lineHeight), height: el.getBoundingClientRect().height };
            };
            return { leaves: leaves.length, title: style(leaves[0]), preview: style(leaves[leaves.length - 1]) };
          }),
        );
      expect(options.length).toBeGreaterThan(0);
      for (const option of options) {
        expect(option.leaves).toBeGreaterThanOrEqual(2);
        expect(option.title.fontSize).toBe('14px');
        expect(option.title.fontWeight).toBe('500');
        expect(option.preview.fontSize).toBe('13px');
        expect(option.preview.color).toBe(muted);
        expect(option.preview.height).toBeLessThanOrEqual(2 * option.preview.lineHeight + 1);
      }
      expect(await isFocused(field)).toBe(true);
    });

    // @spec UI-DS-FORM-041, UI-DS-FORM-047
    test('focus stays in the field while the list is open and through a pointer press on an option', async ({ page }) => {
      const field = await openList(page);
      const list = snippetList(page);
      const listId = await list.getAttribute('id');
      expect(listId).toBeTruthy();
      await expect(field).toHaveAttribute('aria-controls', listId);
      const firstId = await list.getByRole('option').first().getAttribute('id');
      await expect(field).toHaveAttribute('aria-activedescendant', firstId);
      expect(await isFocused(field)).toBe(true);

      const count = await list.getByRole('option').count();
      if (count > 1) {
        await page.keyboard.press('ArrowDown');
        const secondId = await list.getByRole('option').nth(1).getAttribute('id');
        await expect(field).toHaveAttribute('aria-activedescendant', secondId);
        await expect(list.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
      }

      await field.evaluate((el) => {
        window.__slashBlurs = 0;
        el.addEventListener('blur', () => {
          window.__slashBlurs += 1;
        });
      });
      await list.getByRole('option').last().click();
      await expect(list).toBeHidden();
      expect(await isFocused(field)).toBe(true);
      expect(await page.evaluate(() => window.__slashBlurs)).toBe(0);
      expect((await field.inputValue()).length).toBeGreaterThan(0);
    });

    // @spec UI-DS-FORM-039
    test('Escape closes the list and keeps the typed text', async ({ page }) => {
      const field = await openList(page);
      await page.keyboard.type('zz');
      await page.keyboard.press('Escape');
      await expect(snippetList(page)).toBeHidden();
      await expect(field).toHaveValue('/zz');
      expect(await isFocused(field)).toBe(true);
    });
  });
}
