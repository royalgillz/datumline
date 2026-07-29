// Browser checks for area 3 (primitives part 1) on the design-system gallery
// (#/dev/gallery): interactions and measurements that jsdom cannot make.
//
// Contract assumed by these tests: the gallery Primitives section (a section
// holding the heading "Primitives") shows every primitive of src/ui/index.js
// in its variants, sizes and states (UI-DS-DEV-009), and Card parts carry
// data-slot attributes (card-header, card-title, card-content).
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { gotoGallery, primitivesSection, rgbOf, hexToRgb } from './helpers/primitives-part1.js';

const WCAG_22_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test.describe('form controls and primitives in the gallery', () => {
  test.beforeEach(async ({ page }) => {
    await gotoGallery(page, 'light');
  });

  // @spec UI-DS-FORM-008
  test('Textarea starts at 3 lines, grows with its content up to 8 lines, then scrolls', async ({ page }) => {
    const textarea = primitivesSection(page)
      .locator('textarea:not([disabled]):not([readonly])')
      .first();
    await textarea.scrollIntoViewIfNeeded();
    await textarea.fill('');

    const measure = () =>
      textarea.evaluate((el) => {
        const cs = getComputedStyle(el);
        const lineHeight = parseFloat(cs.lineHeight);
        const padding = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
        return {
          lineHeight,
          lines: (el.clientHeight - padding) / lineHeight,
          scrolls: el.scrollHeight > el.clientHeight + 1,
          overflowY: cs.overflowY,
        };
      });

    const empty = await measure();
    expect(empty.lineHeight).toBeGreaterThan(0);
    expect(Math.abs(empty.lines - 3)).toBeLessThan(0.5);

    const lines = (n) => Array.from({ length: n }, (_, i) => `L${i + 1}`).join('\n');

    await textarea.fill(lines(5));
    await expect.poll(async () => Math.round((await measure()).lines)).toBe(5);
    expect((await measure()).scrolls).toBe(false);

    await textarea.fill(lines(12));
    await expect.poll(async () => Math.round((await measure()).lines)).toBe(8);
    const full = await measure();
    expect(full.scrolls).toBe(true);
    expect(['auto', 'scroll']).toContain(full.overflowY);
  });

  // @spec UI-DS-FORM-028
  test('Checkbox and Switch have a hit area of at least 24 by 24 CSS px', async ({ page }) => {
    const section = primitivesSection(page);
    const checkboxes = section.getByRole('checkbox');
    const switches = section.getByRole('switch');
    expect(await checkboxes.count()).toBeGreaterThan(0);
    expect(await switches.count()).toBeGreaterThan(0);

    const controls = section.locator('[role="checkbox"], [role="switch"]');
    const count = await controls.count();
    for (let i = 0; i < count; i += 1) {
      const control = controls.nth(i);
      if (!(await control.isVisible())) continue;
      await control.scrollIntoViewIfNeeded();
      // Probe a 24 by 24 square centred on the control: every point must hit
      // the control itself (or a pseudo-element of it), or the label bound to it.
      const misses = await control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const half = 11.5;
        const points = [
          [cx - half, cy - half],
          [cx + half, cy - half],
          [cx - half, cy + half],
          [cx + half, cy + half],
          [cx, cy - half],
          [cx, cy + half],
          [cx - half, cy],
          [cx + half, cy],
        ];
        return points
          .filter(([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            if (!hit) return true;
            if (el.contains(hit)) return false;
            const label = hit.closest('label');
            return !(label && el.id && label.htmlFor === el.id);
          })
          .map(([x, y]) => `${Math.round(x)},${Math.round(y)}`);
      });
      const name = (await control.getAttribute('aria-label')) || (await control.getAttribute('id'));
      expect(misses, `hit area of ${name}`).toEqual([]);
    }
  });

  // @spec UI-DS-FORM-020
  test('an open Select closes on a real outside click', async ({ page }) => {
    const candidate = primitivesSection(page)
      .locator('[role="combobox"][aria-autocomplete="none"]:not([disabled]):not([aria-disabled="true"])')
      .first();
    await candidate.scrollIntoViewIfNeeded();
    // Pin the trigger by its id: while a Radix Select (UI-DS-PRIM-016) is open
    // it hides the rest of the page from the accessibility tree, so the
    // role-based section locator cannot resolve until the list closes.
    const triggerId = await candidate.getAttribute('id');
    expect(triggerId, 'the Select trigger has an id').toBeTruthy();
    const trigger = page.locator(`[id="${triggerId}"]`);
    await trigger.click();
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // Click a point outside both the list and the trigger, as a pointer user would.
    const listBox = await listbox.boundingBox();
    const viewport = page.viewportSize();
    const x = listBox.x > viewport.width / 2 ? 8 : viewport.width - 8;
    const y = 8;
    await page.mouse.click(x, y);

    await expect(listbox).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  // @spec UI-DS-FORM-020
  test('an open Select closes on Escape', async ({ page }) => {
    const trigger = primitivesSection(page)
      .locator('[role="combobox"][aria-autocomplete="none"]:not([disabled]):not([aria-disabled="true"])')
      .first();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  // @spec UI-DS-FORM-006
  test('Input draws a --border-control boundary (#7C8798) and a 2 px brand focus ring with a 2 px offset', async ({ page }) => {
    const input = primitivesSection(page)
      .locator('input:is([type="text"], :not([type])):not([disabled]):not([readonly]):not([aria-invalid="true"])')
      .first();
    await input.scrollIntoViewIfNeeded();
    const border = await input.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        top: cs.borderTopColor,
        bottom: cs.borderBottomColor,
        left: cs.borderLeftColor,
        right: cs.borderRightColor,
        width: parseFloat(cs.borderTopWidth),
      };
    });
    const control = hexToRgb('#7C8798');
    expect(rgbOf(border.top)).toEqual(control);
    expect(rgbOf(border.bottom)).toEqual(control);
    expect(rgbOf(border.left)).toEqual(control);
    expect(rgbOf(border.right)).toEqual(control);
    expect(border.width).toBeGreaterThanOrEqual(1);

    await input.focus();
    const ring = await input.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        style: cs.outlineStyle,
        width: cs.outlineWidth,
        color: cs.outlineColor,
        offset: cs.outlineOffset,
      };
    });
    expect(ring.style).toBe('solid');
    expect(ring.width).toBe('2px');
    expect(rgbOf(ring.color)).toEqual(hexToRgb('#0F5E6E'));
    expect(ring.offset).toBe('2px');
  });

  // @spec UI-DS-PRIM-005
  test('Button and IconButton render at the heights 32, 36 and 40 px', async ({ page }) => {
    const buttons = primitivesSection(page).getByRole('button');
    const measured = await buttons.evaluateAll((els) =>
      els
        .filter((el) => el.tagName === 'BUTTON' && el.getClientRects().length > 0)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            height: Math.round(r.height),
            width: Math.round(r.width),
            iconOnly: el.textContent.trim() === '' && Boolean(el.getAttribute('aria-label')),
          };
        }),
    );
    const heights = measured.filter((m) => !m.iconOnly).map((m) => m.height);
    expect(heights).toEqual(expect.arrayContaining([32, 36, 40]));
    const icons = measured.filter((m) => m.iconOnly && [32, 36, 40].includes(m.height));
    expect(icons.map((m) => m.height)).toEqual(expect.arrayContaining([32, 36, 40]));
    for (const icon of icons) {
      expect(icon.width).toBe(icon.height);
    }
  });

  // @spec UI-DS-PRIM-011
  test('CardHeader has 16 px top and bottom padding, 20 px side padding and a divider below it', async ({ page }) => {
    const header = primitivesSection(page).locator('[data-slot="card-header"]').first();
    await header.scrollIntoViewIfNeeded();
    const style = await header.evaluate((el) => {
      const cs = getComputedStyle(el);
      const next = el.nextElementSibling;
      const borderDivider = parseFloat(cs.borderBottomWidth) >= 1 && cs.borderBottomStyle !== 'none';
      const elementDivider = Boolean(
        next && (next.tagName === 'HR' || next.getAttribute('role') === 'separator'),
      );
      return {
        top: cs.paddingTop,
        bottom: cs.paddingBottom,
        left: cs.paddingLeft,
        right: cs.paddingRight,
        divider: borderDivider || elementDivider,
        dividerColor: borderDivider ? cs.borderBottomColor : null,
      };
    });
    expect(style.top).toBe('16px');
    expect(style.bottom).toBe('16px');
    expect(style.left).toBe('20px');
    expect(style.right).toBe('20px');
    expect(style.divider).toBe(true);
    if (style.dividerColor) {
      // Decorative divider: the --border token (#E2E8EB in the light theme).
      expect(rgbOf(style.dividerColor)).toEqual(hexToRgb('#E2E8EB'));
    }
  });

  // @spec UI-DS-PRIM-012
  test('CardTitle uses the h2 size and weight (18/28/600)', async ({ page }) => {
    const title = primitivesSection(page).locator('[data-slot="card-title"]').first();
    await title.scrollIntoViewIfNeeded();
    const style = await title.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { tag: el.tagName, size: cs.fontSize, line: cs.lineHeight, weight: cs.fontWeight };
    });
    expect(['H2', 'H3']).toContain(style.tag);
    expect(style.size).toBe('18px');
    expect(style.line).toBe('28px');
    expect(style.weight).toBe('600');
  });

  // @spec UI-DS-PRIM-013
  test('CardContent has 20 px padding on every side', async ({ page }) => {
    const content = primitivesSection(page).locator('[data-slot="card-content"]').first();
    await content.scrollIntoViewIfNeeded();
    const padding = await content.evaluate((el) => {
      const cs = getComputedStyle(el);
      return [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft];
    });
    expect(padding).toEqual(['20px', '20px', '20px', '20px']);
  });

  // @spec UI-DS-TOKEN-051
  test('paints every placeholder-like text in --text-muted', async ({ page }) => {
    const muted = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim();
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    });
    expect(rgbOf(muted)).toEqual(hexToRgb('#5A6872'));
    const section = primitivesSection(page);

    // Input and Textarea placeholders. Chromium resolves ::placeholder only on
    // a control that has a placeholder; on any other control it returns the
    // control's own text colour, so only controls with a placeholder are read.
    const placeholderColours = await section
      .locator('input[placeholder]:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea[placeholder]')
      .evaluateAll((els) => els.map((el) => getComputedStyle(el, '::placeholder').color));
    expect(placeholderColours.length).toBeGreaterThan(0);
    for (const colour of placeholderColours) expect(colour).toBe(muted);

    // The empty Select and Combobox triggers show their placeholder.
    for (const name of ['Encounter type', 'Care Navigator']) {
      const trigger = section.getByRole('combobox', { name, exact: true });
      await trigger.scrollIntoViewIfNeeded();
      await expect(trigger).toHaveAttribute('data-placeholder', /.*/);
      expect(await trigger.evaluate((el) => getComputedStyle(el).color), name).toBe(muted);
    }

    // The Combobox search-field placeholder and empty-list text.
    await section.getByRole('combobox', { name: 'Care Navigator', exact: true }).click();
    const search = page.locator('[data-slot="combobox-search"] input');
    await expect(search).toBeVisible();
    expect(await search.evaluate((el) => getComputedStyle(el, '::placeholder').color)).toBe(muted);
    await search.fill('zzzz');
    const empty = page.getByText('No matches', { exact: true });
    await expect(empty).toBeVisible();
    expect(await empty.evaluate((el) => getComputedStyle(el).color)).toBe(muted);
    await page.keyboard.press('Escape');
  });

  // @spec UI-DS-FORM-005, UI-DS-PRIM-007
  test('every form control and button in the gallery has an accessible name (axe, WCAG 2.2 AA)', async ({ page }) => {
    const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
    const nameRules = new Set([
      'label',
      'button-name',
      'select-name',
      'aria-input-field-name',
      'aria-toggle-field-name',
      'aria-command-name',
      'input-button-name',
    ]);
    const violations = results.violations
      .filter((v) => nameRules.has(v.id))
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    expect(violations).toEqual([]);
  });
});
