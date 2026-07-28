// Browser-test helpers for area 3 (primitives part 1) against the
// development-only design-system gallery (#/dev/gallery).
import { expect } from '@playwright/test';

export async function gotoGallery(page, theme = 'light') {
  await page.goto(`/#/dev/gallery?theme=${theme}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
}

// The gallery "Primitives" section: the innermost section element that holds
// the heading "Primitives".
export function primitivesSection(page) {
  return page
    .locator('section', { has: page.getByRole('heading', { name: 'Primitives', exact: true }) })
    .last();
}

// Parse "rgb(r, g, b)" / "rgba(r, g, b, a)" into [r, g, b].
export function rgbOf(cssColor) {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(cssColor);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
