// Build slice 1 screenshots (UI-DS Build Setup): the design-system gallery
// and the shell preview for every role, in the light theme and in the dark
// theme through the routes' theme parameter. Captures are evidence for human
// review, written under docs/research/shots/groundline/slice-1/; they are
// never compared against the V1.103 captures in docs/research/shots/before.
import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, ROLE_KEYS, THEMES, gotoGallery, gotoPreview } from './helpers/dev-a11y-style.js';

const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'shots', 'groundline', 'slice-1');
const BEFORE_DIR = path.join(REPO_ROOT, 'docs', 'research', 'shots', 'before');
const VIEWPORT = { width: 1280, height: 800 };

/** Reads the width and height from a PNG header, after checking its signature. */
function pngSize(file) {
  const buf = readFileSync(file);
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  expect([...buf.subarray(0, 8)]).toEqual(signature);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function capture(page, name, theme) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${name}.png`);
  expect(path.relative(BEFORE_DIR, file).startsWith('..'), 'never written into the V1.103 captures').toBe(true);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  expect(statSync(file).size).toBeGreaterThan(1000);
  const size = pngSize(file);
  expect(size.width).toBe(VIEWPORT.width);
  expect(size.height).toBeGreaterThanOrEqual(VIEWPORT.height);
  return file;
}

test.describe('slice 1 screenshots', () => {
  test.use({ viewport: VIEWPORT });

  for (const theme of THEMES) {
    // @spec UI-DS-BUILD-012
    test(`captures the design-system gallery in the ${theme} theme`, async ({ page }) => {
      await gotoGallery(page, theme);
      await capture(page, `gallery-${theme}`, theme);
    });

    // @spec UI-DS-BUILD-012
    test(`captures the shell preview role picker in the ${theme} theme`, async ({ page }) => {
      await gotoPreview(page, { theme });
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Shell preview');
      await capture(page, `shell-picker-${theme}`, theme);
    });

    for (const role of ROLE_KEYS) {
      // @spec UI-DS-BUILD-012
      test(`captures the shell preview for ${role} in the ${theme} theme`, async ({ page }) => {
        await gotoPreview(page, { role, theme, path: '#/work' });
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work');
        await expect(page.getByRole('banner')).toBeVisible();
        await capture(page, `shell-${role}-work-${theme}`, theme);

        await gotoPreview(page, { role, theme, path: '#/evaluations/EV-1034' });
        await capture(page, `shell-${role}-evaluation-${theme}`, theme);
      });
    }
  }
});
