// The slice 9 specimens of the design-system gallery (#/dev/gallery) in
// Chromium, in both themes (slice 9 plan, area A3, decision G212): the
// TimeInput in each of its states (default, disabled with a reason, in error,
// required), each with step 900 and a visible zone suffix, and a DateTimeInput
// bounded for a future activation (min now, max later than today), with no
// console error and no /api request.
//
// Staged under tests/_pending/slice9/e2e/; the slice 9 pre-flight moves it
// unchanged to tests/e2e/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Development
// Gallery: the Primitives row, every primitive in each of its variants and
// states), UI-DS-DEV-009 and decision G212 in
// docs/research/slice9/decisions-9.md. Behavior and wiring are covered in
// tests/unit/primitives/TimeInput.test.jsx and date-input-bounds.test.jsx;
// this file checks the specimens exist in the real gallery and render visibly.
//
// Contract assumed:
//   - The TimeInput specimens sit in the Primitives section as
//     <input type="time" step="900">, each inside a Field (label, hint as the
//     disabled reason, error), with its zone suffix named in aria-describedby.
//   - The bounded DateTimeInput specimen is an <input type="datetime-local">
//     in the Primitives section whose max lies after the current time; no
//     specimen name is assumed, so the tests find both by their inputs.
//
// UI-DS-DEV-009 is partial here and keeps its [ ] marker (slice 11).
//
// Roles affected: none (the gallery is development-only and sends no /api
// request). Screenshots are written per theme under
// docs/research/slice9/screens/9/after/, the "after" half of the gallery
// Primitives captures (the pre-flight writes the "before" half); they are
// evidence for human review, never compared.
//
// Vitest is not involved: Playwright project 'chromium' on port 5174. Test
// data only.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT, THEMES, gallerySection, gotoGallery, watchPage } from './helpers/dev-a11y-style.js';

const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice9', 'screens', '9', 'after');

/** For each matching input: its state and the text of everything it is described by. */
async function describeInputs(locator) {
  return locator.evaluateAll((inputs) =>
    inputs.map((input) => {
      const described = (input.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id))
        .filter(Boolean);
      return {
        disabled: input.disabled,
        invalid: input.getAttribute('aria-invalid') === 'true',
        required: input.getAttribute('aria-required') === 'true',
        step: input.getAttribute('step'),
        min: input.getAttribute('min'),
        max: input.getAttribute('max'),
        labelled: Boolean(input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`)),
        describedText: described.map((el) => el.textContent.trim()).join(' | '),
        zoneSuffixVisible: described.some((el) => {
          const box = el.getBoundingClientRect();
          return /\b[A-Z]{2,5}\b|America\//.test(el.textContent) && box.width > 0 && box.height > 0;
        }),
      };
    }),
  );
}

async function shoot(page, locator, name) {
  mkdirSync(SHOTS_DIR, { recursive: true });
  await locator.scrollIntoViewIfNeeded();
  await locator.screenshot({ path: path.join(SHOTS_DIR, name) });
}

for (const theme of THEMES) {
  test.describe(`gallery slice 9 specimens (${theme})`, () => {
    let watch;

    test.beforeEach(async ({ page }) => {
      watch = watchPage(page);
      await gotoGallery(page, theme);
    });

    test.afterEach(() => {
      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });

    // @spec UI-DS-FORM-049, UI-DS-DEV-017, UI-DS-DEV-009
    test('the Primitives section shows the TimeInput default, disabled with a reason, in error and required', async ({ page }) => {
      const section = gallerySection(page, 'Primitives');
      const inputs = section.locator('input[type="time"]');
      expect(await inputs.count(), 'TimeInput specimens').toBeGreaterThanOrEqual(4);
      await expect(inputs.first()).toBeVisible();

      const states = await describeInputs(inputs);
      for (const [i, s] of states.entries()) {
        expect(s.step, `time input ${i}: quarter-hour step`).toBe('900');
        expect(s.labelled, `time input ${i}: labelled by its Field`).toBe(true);
        expect(s.zoneSuffixVisible, `time input ${i}: visible zone suffix`).toBe(true);
      }
      expect(
        states.some((s) => !s.disabled && !s.invalid && !s.required),
        'a default TimeInput',
      ).toBe(true);
      expect(
        states.some((s) => s.disabled && s.describedText.replace(/\b[A-Z]{2,5}\b|Time zone|\|/g, '').trim().length > 0),
        'a disabled TimeInput with its reason',
      ).toBe(true);
      expect(
        states.some((s) => s.invalid && s.describedText.replace(/\b[A-Z]{2,5}\b|Time zone|\|/g, '').trim().length > 0),
        'a TimeInput in error with its message',
      ).toBe(true);
      expect(states.some((s) => s.required), 'a required TimeInput').toBe(true);

      // The default specimen takes a quarter-hour value as typed.
      const editable = section.locator('input[type="time"]:not([disabled])').first();
      await editable.fill('08:45');
      await expect(editable).toHaveValue('08:45');

      // The nearest specimen block (a div holding its h3) around the input.
      const specimen = inputs.first().locator('xpath=ancestor::div[h3][1]');
      await shoot(page, specimen, `gallery-timeinput-${theme}.png`);
    });

    // @spec UI-DS-FORM-050, UI-DS-DEV-017, UI-DS-DEV-009
    test('the Primitives section shows a DateTimeInput bounded for a future time', async ({ page }) => {
      const section = gallerySection(page, 'Primitives');
      const inputs = section.locator('input[type="datetime-local"]');
      // Wall-clock strings compare in order; two days either side covers any zone offset.
      const { later, earlier } = await page.evaluate(() => ({
        later: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16),
        earlier: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 16),
      }));
      const states = await describeInputs(inputs);
      const index = states.findIndex((s) => s.max && s.max > later && s.min && s.min > earlier);
      expect(index, 'a DateTimeInput with min near now and max in the future').toBeGreaterThanOrEqual(0);
      expect(states[index].zoneSuffixVisible, 'its zone suffix is visible').toBe(true);

      const bounded = inputs.nth(index);
      await expect(bounded).toBeVisible();
      // The nearest specimen block (a div holding its h3) around the input.
      const specimen = bounded.locator('xpath=ancestor::div[h3][1]');
      await shoot(page, specimen, `gallery-datetimeinput-bounded-${theme}.png`);
    });
  });
}
