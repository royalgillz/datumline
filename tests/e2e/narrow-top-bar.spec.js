// The signed-in top bar at phone widths, in Chromium against the seeded store
// on port 5174 (shell-and-navigation design, App Shell: the environment strip
// below 640 px; Save Status and Live Status: the dot alone below 640 px;
// Decisions rows "Environment name on narrow screens" and "Live indicator on
// narrow screens").
//
// Every role signs in once (helpers/sessions.js) and is checked at 360 and
// 390 px wide, where the signed-in bar carries the search trigger, the live
// indicator and the bell that the shell preview leaves out. Test data only.
import { expect, test } from '@playwright/test';

import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const ENVIRONMENT_NAME = 'Local pilot · synthetic data only';
const LIVE_LABELS = /^(Live|Reconnecting|Checking every minute)$/;

/** Console errors other than the browser's log line for the designed 401 of the signed-out session check. */
function unexpectedErrors(errors) {
  return errors.filter((text) => !/status of 401/.test(text));
}

/** The environment strip: the element below the bar whose title is the environment name. */
function environmentStrip(page) {
  return page.locator(`[title="${ENVIRONMENT_NAME}"]`).filter({ visible: true });
}

for (const roleKey of ROLE_KEYS) {
  // @spec UI-NAV-SHELL-029, UI-NAV-SHELL-032
  test(`fits the signed-in top bar at 360 and 390 px for the ${roleKey} role`, async ({ browser }) => {
    const { context, page, user, watch } = await signInAs(browser, roleKey, { viewport: { width: 360, height: 740 } });
    try {
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 740 });
        const banner = page.getByRole('banner');
        const bannerBox = await banner.boundingBox();
        expect(Math.round(bannerBox.height), `${width} px bar height`).toBe(64);

        // The name shows in full, on one line, in a full-width strip directly beneath the bar, with no icon.
        await expect(banner.locator(`[title="${ENVIRONMENT_NAME}"]`).filter({ visible: true })).toHaveCount(0);
        const strip = environmentStrip(page);
        await expect(strip).toHaveCount(1);
        await expect(strip).toHaveText(ENVIRONMENT_NAME);
        const shown = await strip.evaluate((el) => {
          const style = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          const content = box.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
          return {
            clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
            lines: Math.round(content / parseFloat(style.lineHeight)),
            icon: el.querySelector('svg') !== null,
            left: box.left,
            width: box.width,
            top: box.top,
          };
        });
        expect(shown.clipped, `${width} px name clipped`).toBe(false);
        expect(shown.lines, `${width} px name lines`).toBe(1);
        expect(shown.icon).toBe(false);
        expect(Math.round(shown.left)).toBe(0);
        expect(Math.round(shown.width)).toBe(width);
        expect(Math.round(shown.top)).toBe(Math.round(bannerBox.y + bannerBox.height));
        // The user menu trigger is the avatar alone, still named for the user.
        const trigger = banner.getByRole('button', { name: user.name, exact: true });
        await expect(trigger).toBeVisible();
        const triggerIcons = await trigger.evaluate(
          (el) => [...el.querySelectorAll('svg')].filter((svg) => getComputedStyle(svg).display !== 'none').length,
        );
        expect(triggerIcons).toBe(0);

        // The live indicator shows its dot alone; its label stays for screen readers.
        const indicator = banner.locator('[aria-live="polite"]').filter({ hasText: LIVE_LABELS });
        await expect(indicator).toHaveCount(1);
        const live = await indicator.evaluate((el) => {
          const dot = el.querySelector('[aria-hidden="true"]');
          const label = [...el.children].find((child) => child !== dot);
          const dotBox = dot.getBoundingClientRect();
          const labelBox = label.getBoundingClientRect();
          const bar = el.closest('header').getBoundingClientRect();
          return {
            dot: { width: dotBox.width, height: dotBox.height, inBar: dotBox.left >= bar.left && dotBox.right <= bar.right && dotBox.top >= bar.top && dotBox.bottom <= bar.bottom },
            dotVisible: getComputedStyle(dot).visibility !== 'hidden' && getComputedStyle(dot).display !== 'none',
            labelText: label.textContent,
            dotFill: getComputedStyle(dot).backgroundColor,
            labelVisuallyHidden: labelBox.width <= 1 && labelBox.height <= 1,
          };
        });
        expect(live.dotVisible, `${width} px dot visible`).toBe(true);
        expect(live.dot.width).toBe(8);
        expect(live.dot.height).toBe(8);
        expect(live.dot.inBar, `${width} px dot inside the bar`).toBe(true);
        expect(live.labelText).toMatch(LIVE_LABELS);
        expect(live.labelVisuallyHidden).toBe(true);
        // Filled while live (UI-NAV-SHELL-032).
        if (live.labelText === 'Live') expect(live.dotFill, `${width} px dot filled while live`).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
        // Every control of the bar fits the viewport, with no horizontal scrolling.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${width} px horizontal overflow`).toBeLessThanOrEqual(0);
        const outside = await banner.evaluate((header) =>
          [...header.querySelectorAll('button, a[href], [aria-live]')]
            .map((el) => el.getBoundingClientRect())
            .filter((box) => box.width > 1 && (box.left < 0 || box.right > window.innerWidth)).length,
        );
        expect(outside, `${width} px controls outside the viewport`).toBe(0);
      }

      // From 640 px the tag is back in the bar with its icon and the strip is gone.
      await page.setViewportSize({ width: 640, height: 740 });
      const banner = page.getByRole('banner');
      await expect(banner.locator(`[title="${ENVIRONMENT_NAME}"] svg`)).toBeVisible();
      await expect(environmentStrip(page)).toHaveCount(1);
      expect(await environmentStrip(page).evaluate((el) => el.closest('header') !== null)).toBe(true);
      expect(unexpectedErrors(watch.consoleErrors)).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
