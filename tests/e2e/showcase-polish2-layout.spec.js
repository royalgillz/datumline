// Browser checks of the showcase polish round 2 layout fixes that jsdom cannot lay out (WCAG 2.2 AA review A12;
// walkthrough S8, S17; critique C17). Shell-and-navigation design, Save Status and Live Status (the top bar below
// 640 px); design-system design, SlaChip and small multiples; reporting design, Row layout and Care Navigator profile;
// scoring-form design, the evidence timestamp. Against the seeded store on port 5174.
//
// Reads only: every test leaves the store as it found it. Test data only: the fictional accounts of START-HERE.txt.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const LOAD_TIMEOUT = 30000;
// The WCAG 1.4.12 text-spacing overrides, as the manual review applied them.
const SPACING = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

async function go(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page.locator('#main-content h1').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
}

/** The page's width with the text-spacing overrides applied, after a frame to lay out. */
async function widthWithSpacing(page) {
  await page.addStyleTag({ content: SPACING });
  await page.waitForTimeout(300);
  return page.evaluate(() => document.documentElement.scrollWidth);
}

/** The heights of the cards in `locators`, rounded. */
const heightsOf = (locators) => Promise.all(locators.map(async (l) => Math.round((await l.boundingBox()).height)));

// WCAG review A12: with text spacing at 320 px the QAS top bar was 341 px and the full SLA chip reached 424 px.
// @spec UI-NAV-SHELL-046, UI-DS-SLA-024
test('the QAS top bar and Evaluations cards fit 320 px with the text-spacing overrides', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'qas', { viewport: { width: 320, height: 800 } });
  // The signed-out session check before sign-in answers 401, which the browser logs.
  watch.reset();
  try {
    expect(await widthWithSpacing(page), 'My Work').toBeLessThanOrEqual(320);
    await go(page, '#/evaluations');
    const chips = page.locator('#main-content [data-slot="sla-chip"]');
    await expect(chips.first()).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(chips.filter({ hasText: 'escalated to Program Director' }).first()).toBeVisible();
    expect(await widthWithSpacing(page), 'Evaluations').toBeLessThanOrEqual(320);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// WCAG review A12 and walkthrough S8: the team board phone card's value column broke one word per line.
// @spec RPT-PAGE-032
test('the team board phone card puts each name above its value and fits 390 px, and 320 px with text spacing', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'ops_lead', { path: '#/insights', viewport: { width: 390, height: 844 } });
  watch.reset();
  try {
    const board = page.locator('[data-section="team-board"]');
    await expect(board.locator('dl').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const pairs = await board.locator('dl').first().evaluate((dl) =>
      [...dl.querySelectorAll('dt')].map((dt) => {
        const dd = dt.nextElementSibling;
        const a = dt.getBoundingClientRect();
        const b = dd.getBoundingClientRect();
        return { name: dt.textContent, nameBottom: a.bottom, valueTop: b.top, valueLines: Math.round(b.height / parseFloat(getComputedStyle(dd).lineHeight)) };
      }),
    );
    expect(pairs.length).toBeGreaterThan(0);
    for (const pair of pairs) {
      expect(pair.valueTop, `${pair.name}: the value under its name`).toBeGreaterThanOrEqual(pair.nameBottom - 1);
      expect(pair.valueLines, `${pair.name}: the value on one line`).toBe(1);
    }
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
  // At 320 px with text spacing, opened at that width as the review measured it.
  const narrow = await signInAs(browser, 'ops_lead', { path: '#/insights', viewport: { width: 320, height: 800 } });
  narrow.watch.reset();
  try {
    await expect(narrow.page.locator('[data-section="team-board"] dl').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(narrow.page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
    expect(await widthWithSpacing(narrow.page)).toBeLessThanOrEqual(320);
    expect(narrow.watch.consoleErrors).toEqual([]);
  } finally {
    await narrow.context.close();
  }
});

// WCAG review A12: the profile's tables reached 442 to 463 px at 320 px with text spacing.
// @spec RPT-PROFILE-026
test('the Care Navigator profile scrolls its tables, never the page, at 320 px with text spacing', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'qa_lead', { path: '#/care-navigators', viewport: { width: 320, height: 800 } });
  watch.reset();
  try {
    await page.getByRole('main').getByRole('link', { name: 'Zelda Glenhallow' }).first().click();
    await expect(page.getByRole('table', { name: 'Rubric ratings' })).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
    expect(await widthWithSpacing(page)).toBeLessThanOrEqual(320);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// Critique C17: cards in one Overview row are as tall as the row.
// @spec RPT-PAGE-031
test('the Overview cards in a row share the row height for the Program Director, QA Lead and Operational Lead', async ({ browser }) => {
  for (const role of ['program_director', 'qa_lead', 'ops_lead']) {
    const { context, page, watch } = await signInAs(browser, role, { path: '#/insights', viewport: { width: 1440, height: 900 } });
    watch.reset();
    try {
      await expect(page.locator('[data-chart-key]').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
      await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
      if (role === 'program_director') {
        const strip = page.locator('[data-section="summary-strip"]');
        const tile = page.locator('[data-tile-row="one"] [data-metric-key="quality.awaiting_validation"] > *').first();
        const [stripHeight, tileHeight] = await heightsOf([strip, tile]);
        expect(Math.abs(stripHeight - tileHeight), `strip ${stripHeight}, tile ${tileHeight}`).toBeLessThanOrEqual(2);
        const tiers = page.locator('[data-chart-key="recurrence_tiers"] > *').first();
        const routed = page.locator('[data-metric-key="queue.recurrence_routed"] > *').first();
        const [tiersHeight, routedHeight] = await heightsOf([tiers, routed]);
        expect(Math.abs(tiersHeight - routedHeight), `tiers ${tiersHeight}, routed ${routedHeight}`).toBeLessThanOrEqual(2);
      }
      if (role === 'qa_lead') {
        const [trend, tiers] = await heightsOf([page.locator('[data-chart-key="score_trend"] > *').first(), page.locator('[data-chart-key="recurrence_tiers"] > *').first()]);
        expect(Math.abs(trend - tiers), `score trend ${trend}, recurrence tiers ${tiers}`).toBeLessThanOrEqual(2);
      }
      if (role === 'ops_lead') {
        const load = page.locator('[data-chart-key="ops_team_load"] > *').first();
        const column = page.locator('[data-chart-key="ops_team_load"]').locator('xpath=following-sibling::*[1]');
        const [loadHeight, columnHeight] = await heightsOf([load, column]);
        expect(Math.abs(loadHeight - columnHeight), `team load ${loadHeight}, tiles ${columnHeight}`).toBeLessThanOrEqual(2);
      }
      expect(watch.consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

// Critique C17: five Time to audit stages at three a row left an empty third cell.
// @spec UI-DS-CHART-037
test('the Time to audit small multiples leave no empty cell in their last row', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'qa_lead', { path: '#/insights', viewport: { width: 1440, height: 900 } });
  watch.reset();
  try {
    const panels = page.locator('[data-chart-key="time_to_audit"] [data-slot="chart-panel"]');
    await expect(panels.first()).toBeVisible({ timeout: LOAD_TIMEOUT });
    const boxes = await panels.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), left: r.left, right: r.right, width: r.width })));
    expect(boxes.length).toBeGreaterThan(3);
    const rows = [...new Set(boxes.map((b) => b.top))];
    expect(rows.length, 'the stages take more than one row').toBeGreaterThan(1);
    const rightOf = (top) => Math.max(...boxes.filter((b) => b.top === top).map((b) => b.right));
    const leftOf = (top) => Math.min(...boxes.filter((b) => b.top === top).map((b) => b.left));
    for (const top of rows) {
      expect(Math.abs(rightOf(top) - rightOf(rows[0])), `row at ${top} reaches the right edge`).toBeLessThanOrEqual(2);
      expect(Math.abs(leftOf(top) - leftOf(rows[0])), `row at ${top} starts at the left edge`).toBeLessThanOrEqual(2);
    }
    for (const box of boxes) expect(box.width).toBeGreaterThanOrEqual(219);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// Walkthrough S17: the evidence timestamp example was cut off at 12rem.
// @spec UI-SCORE-RUBRIC-027
test('the evidence timestamp field shows its whole example', async ({ browser }) => {
  // A new evaluation's form: "+ Add note" reveals a rubric's evidence timestamp without saving anything.
  const { context, page, watch } = await signInAs(browser, 'qas', { path: '#/evaluations/new', viewport: { width: 1440, height: 900 } });
  watch.reset();
  try {
    await page.getByRole('main').getByRole('button', { name: /Add note/ }).first().click({ timeout: LOAD_TIMEOUT });
    const field = page.getByLabel('Evidence timestamp').first();
    await expect(field).toBeVisible({ timeout: LOAD_TIMEOUT });
    const fit = await field.evaluate((input) => {
      const style = getComputedStyle(input);
      const canvas = document.createElement('canvas').getContext('2d');
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { text: canvas.measureText(input.placeholder).width, room };
    });
    expect(fit.text).toBeLessThanOrEqual(fit.room);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});
