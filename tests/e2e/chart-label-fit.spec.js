// Chart label fitting in a real layout (design-system design, Charts: Label fitting; reporting design,
// the chart table row "SLA by stage"): with the WCAG 1.4.12 text-spacing overrides on at 1280 px, and
// at 390 px with and without them, no SVG text of any chart on the Insights Overview, SLA compliance
// and the line report runs outside its SVG box or overlaps another chart text; and the
// Classification mix names its segments by shape. Against the seeded store on port 5174.
//
// Reads only. Test data only: the fictional accounts of START-HERE.txt.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const LOAD_TIMEOUT = 60000;
const SPACING = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

async function go(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page.locator('#main-content h1').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
  await expect(page.locator('#main-content figure').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
}

/** Every chart text its SVG cuts, and every pair of chart texts that overlap, as readable lines. */
function chartTextFaults() {
  const faults = [];
  const nameOf = (svg) => (svg.closest('figure')?.querySelector('h2, h3')?.textContent ?? 'chart').slice(0, 50);
  for (const svg of document.querySelectorAll('#main-content figure svg')) {
    const box = svg.getBoundingClientRect();
    if (box.width < 40 || box.height === 0) continue;
    const clips = getComputedStyle(svg).overflow !== 'visible';
    const texts = [...svg.querySelectorAll('text')]
      .filter((t) => t.textContent.trim() && t.getClientRects().length)
      .map((t) => ({ t, r: t.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0);
    for (const { t, r } of texts) {
      const by = Math.max(box.left - r.left, r.right - box.right, box.top - r.top, r.bottom - box.bottom);
      if (clips && by > 0.5) faults.push(`${nameOf(svg)}: "${t.textContent.slice(0, 40)}" cut by ${Math.round(by)} px`);
    }
    for (let i = 0; i < texts.length; i += 1) {
      for (let j = i + 1; j < texts.length; j += 1) {
        const [a, b] = [texts[i], texts[j]];
        if (a.t.contains(b.t) || b.t.contains(a.t)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 1 && h > 3) faults.push(`${nameOf(svg)}: "${a.t.textContent.slice(0, 30)}" overlaps "${b.t.textContent.slice(0, 30)}"`);
      }
    }
  }
  return faults;
}

const CASES = [
  ['program_director', '#/insights'],
  ['qa_lead', '#/insights'],
  ['ops_lead', '#/insights'],
  ['qa_lead', '#/sla/compliance'],
];

for (const [role, hash] of CASES) {
  // @spec UI-DS-CHART-042, UI-DS-CHART-043, UI-DS-CHART-044, UI-DS-CHART-045, RPT-CHART-068, UI-DS-A11Y-006, UI-DS-A11Y-001
  test(`no chart text is cut or overlapping on ${hash} for ${role}, under text spacing and at 390 px`, async ({ browser }) => {
    test.setTimeout(240000);
    const { context, page } = await signInAs(browser, role, { path: hash });
    try {
      // The charts measure again once the overrides resize their text, so each check waits for the layout to settle.
      const settled = (message) => expect.poll(() => page.evaluate(chartTextFaults), { message, timeout: 20000 }).toEqual([]);
      await page.setViewportSize({ width: 1280, height: 900 });
      await go(page, hash);
      await page.addStyleTag({ content: SPACING });
      await settled('text spacing at 1280 px');
      await page.reload();
      await page.setViewportSize({ width: 390, height: 844 });
      await go(page, hash);
      await settled('plain at 390 px');
      await page.addStyleTag({ content: SPACING });
      await settled('text spacing at 390 px');
    } finally {
      await context.close();
    }
  });
}

// @spec UI-DS-CHART-041
test('the Classification mix names its segments by shape in a real layout, at 1440 and 390 px', async ({ browser }) => {
  test.setTimeout(180000);
  const { context, page } = await signInAs(browser, 'program_director', { path: '#/insights' });
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await go(page, '#/insights');
      const mix = page.locator('figure').filter({ has: page.locator('[data-slot="segment-glyph"]') });
      await expect(mix).toHaveCount(1, { timeout: LOAD_TIMEOUT });
      const glyphs = await mix.locator('[data-slot="segment-glyph"]').evaluateAll((nodes) => nodes.map((n) => ({ cls: n.getAttribute('data-classification'), fill: n.getAttribute('fill') })));
      expect(new Set(glyphs.map((g) => g.cls)).size, `${width} px`).toBeGreaterThanOrEqual(2);
      for (const glyph of glyphs) expect(glyph.fill).toBe('var(--surface)');
    }
  } finally {
    await context.close();
  }
});
