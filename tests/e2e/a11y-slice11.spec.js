// Slice-11 accessibility checks in Chromium against the seeded store on port
// 5174 (build slice 11, sub-slice 11b, area B14), on the screens
// crawl-slice11.spec.js visits (helpers/report-flow.js slice11Visits): the
// Reports list, the report pages (latest version at 1280 and 390 px and
// version 1), the Report builder for the Administrator, and the export
// dialogs on a report page, a drill page, the Evaluations list and SLA
// compliance, for each role allowed:
//
//   - axe with the WCAG 2.2 AA tags in both themes (UI-DS-A11Y-001);
//   - every visible table (the report tables, the drill rows, the builder
//     preview) renders its header cells as `th` with a scope and no `td` in
//     its `thead` (UI-DS-A11Y-004);
//   - under the WCAG 1.4.12 text-spacing overrides no text container clips
//     its text and the controls keep their 32, 36 and 40 px heights
//     (UI-DS-A11Y-006).
//
// The checks send no write and type nothing; the export dialog for the
// Administrator ticks "Include full MRNs" (the reason field shown, empty).
//
// These are close-only citations (G256, the G148 rules for every screen):
// UI-DS-A11Y-001, 004 and 006 close at the 11b marker pass when this file
// passes and their owning slices left only the slice-11 half open.
//
// The dark-theme gate is closed in the development build, so the dark pass
// sets data-theme="dark" on <html> after each navigation;
// theme-crawl-slice11.spec.js repeats axe through the gate-open test build.
//
// Test data only: the accounts are the fictional ones in START-HERE.txt.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { AUDIENCE_ROLES, closeOverlays, openVisit, seededDefinitions, slice11Visits } from './helpers/report-flow.js';
import { signInAs } from './helpers/sessions.js';

const ROLES = Object.freeze([...AUDIENCE_ROLES, 'administrator']);
const CONTROL_HEIGHTS = [32, 36, 40];
const TEXT_SPACING_CSS =
  '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function axeViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

/** Visible tables whose header cells are not `th` with a scope, or whose thead holds a td. */
function tableHeaderFailures(page) {
  return page.evaluate(() => {
    const tables = [...document.querySelectorAll('table')].filter((t) => t.getClientRects().length > 0 && !t.closest('[aria-hidden="true"]'));
    const failures = [];
    const SCOPES = ['col', 'row', 'colgroup', 'rowgroup'];
    tables.forEach((table, i) => {
      const name = `table ${i + 1} "${(table.getAttribute('aria-label') ?? table.caption?.textContent ?? '').trim().slice(0, 30)}"`;
      const ths = [...table.querySelectorAll('th')];
      if (ths.length === 0) failures.push(`${name}: no th header cell`);
      for (const td of table.querySelectorAll('thead td')) failures.push(`${name}: td "${td.textContent.trim().slice(0, 20)}" in thead`);
      for (const th of ths) if (!SCOPES.includes(th.getAttribute('scope'))) failures.push(`${name}: th "${th.textContent.trim().slice(0, 20)}" scope=${th.getAttribute('scope')}`);
    });
    return { tables: tables.length, failures };
  });
}

/**
 * Under the text-spacing overrides: text that reaches outside the box of an element holding it, and controls off the
 * 32, 36 and 40 px heights. The text's own line boxes are measured, so a sibling that overflows on purpose (a 32 px
 * row menu on a text line) is not taken for clipped text.
 */
function textSpacingFailures(page) {
  return page.evaluate((heights) => {
    const clipped = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent.trim()) continue;
      let el = node.parentElement;
      if (!el || el.closest('[aria-hidden="true"], script, style')) continue;
      const own = el.getBoundingClientRect();
      if (own.width <= 1 || own.height <= 1) continue; // visually hidden
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = [...range.getClientRects()].filter((r) => r.height > 0);
      if (lines.length === 0) continue;
      const top = Math.min(...lines.map((r) => r.top));
      const bottom = Math.max(...lines.map((r) => r.bottom));
      for (; el && el !== document.body; el = el.parentElement) {
        // An element inside an svg (text, tspan, g) is no box; the outer svg and the HTML boxes are checked.
        if (el instanceof SVGElement && el.ownerSVGElement) continue;
        const cs = getComputedStyle(el);
        if (/(auto|scroll)/.test(cs.overflowY) || el.matches('textarea, input, select')) break;
        if (el.clientHeight === 0) continue; // an inline element has no box of its own
        const boxTop = el.getBoundingClientRect().top + el.clientTop;
        const boxBottom = boxTop + el.clientHeight;
        if (top < boxTop - 1 || bottom > boxBottom + 1) {
          clipped.push(`${el.tagName.toLowerCase()} "${node.textContent.trim().slice(0, 30)}" ${el.clientHeight}px < ${Math.round(bottom - top)}px of text`);
          break;
        }
      }
    }
    const controls = [
      ...document.querySelectorAll('[data-slot="button"]:not([data-variant="link"]), [data-slot="input"], [data-slot="select-trigger"], [data-slot="combobox-trigger"]'),
    ].filter((el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]'));
    const offHeight = controls
      .map((el) => ({ el, h: Math.round(el.getBoundingClientRect().height) }))
      .filter(({ h }) => !heights.includes(h))
      .map(({ el, h }) => `${el.getAttribute('data-slot')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}" ${h}px`);
    return { clipped, offHeight };
  }, CONTROL_HEIGHTS);
}

const labelOf = (role, visit, theme) =>
  `${role}/${theme ?? 'light'}/${visit.viewport.width}px ${visit.hash}${visit.drillFrom ? ' > drill' : ''}${visit.dialog ? ` + ${visit.dialog} dialog` : ''}`;

test.describe('slice-11 accessibility', () => {
  let seeded;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await signInAs(browser, 'administrator');
    try {
      seeded = await seededDefinitions(admin.page.request);
    } finally {
      await admin.context.close();
    }
  });

  for (const role of ROLES) {
    // @spec UI-DS-A11Y-001
    test(`${role}: the report routes and export dialogs pass axe with the WCAG 2.2 AA tags in both themes`, async ({ browser }) => {
      test.setTimeout(600_000);
      const { page, context } = await signInAs(browser, role);
      try {
        for (const theme of THEMES) {
          for (const visit of slice11Visits(role, seeded)) {
            await closeOverlays(page);
            await openVisit(page, visit);
            await applyTheme(page, theme);
            expect.soft(await axeViolations(page), `${labelOf(role, visit, theme)}: WCAG 2.2 AA violations`).toEqual([]);
          }
        }
      } finally {
        await context.close();
      }
    });

    // @spec UI-DS-A11Y-004
    test(`${role}: every table on the report pages, drill pages and builder preview renders header cells as th with a scope`, async ({ browser }) => {
      test.setTimeout(420_000);
      const { page, context } = await signInAs(browser, role);
      try {
        let tables = 0;
        for (const visit of slice11Visits(role, seeded).filter((v) => !v.dialog || v.drillFrom)) {
          await closeOverlays(page);
          await openVisit(page, { ...visit, dialog: undefined });
          const result = await tableHeaderFailures(page);
          tables += result.tables;
          expect.soft(result.failures, `${labelOf(role, visit)}: table header cells`).toEqual([]);
        }
        expect(tables, 'tables checked').toBeGreaterThan(0);
      } finally {
        await context.close();
      }
    });

    // @spec UI-DS-A11Y-006
    test(`${role}: no report screen or export dialog clips text under the WCAG 1.4.12 overrides, and controls keep their heights`, async ({ browser }) => {
      test.setTimeout(420_000);
      const { page, context } = await signInAs(browser, role);
      try {
        for (const visit of slice11Visits(role, seeded)) {
          await closeOverlays(page);
          await openVisit(page, visit);
          const style = await page.addStyleTag({ content: TEXT_SPACING_CSS });
          await page.waitForTimeout(300);
          const { clipped, offHeight } = await textSpacingFailures(page);
          expect.soft(clipped, `${labelOf(role, visit)}: text clipped under the text-spacing overrides`).toEqual([]);
          expect.soft(offHeight, `${labelOf(role, visit)}: controls off the 32, 36 and 40 px heights`).toEqual([]);
          await style.evaluate((el) => el.remove());
        }
      } finally {
        await context.close();
      }
    });
  }
});
