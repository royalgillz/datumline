// Browser scenarios for the slice-5 Overview rows against the seeded store on
// port 5174 (sub-slice 5c, area A6): the QA Lead sees row 6 (Why work is
// returned, Ratings changed in review by rubric, and Time to audit with the
// QA Lead Review panel beside a review.return_rate tile) after the Care
// Navigator overview; the Program Director and the Administrator see the same
// charts in row 5 after the ground-truth readiness panel; each role drills a
// Why work is returned bar into its decision rows and a Ratings changed row
// into its rating pairs; the axes of both charts are quiet in light and dark.
// Zero console errors throughout.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it to tests/e2e/,
// so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the server clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z. The scenarios open a custom period over the whole
// seeded history (2026-07-01 to 2026-10-08), which holds the seeded returns
// with reason codes and the validated reworked cycles (sub-slice 2h). Expected
// values are read through the page's own session from POST
// /api/reports/queries/insights, as tests/e2e/time-to-audit.spec.js does.
// Nothing here writes to the store (read-only scenarios may use seeded
// records, decision G130).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts: the Overview rows; Why work is returned;
// Ratings changed in review; Charts: the chart table rows of the two charts),
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// ChartArea, the quiet axis) and decisions G110 and G116 of
// docs/research/slice5/decisions-5.md. The dark pass sets data-theme="dark"
// on <html>, as tests/e2e/crawl-slice4.spec.js does.
//
// DOM contract (as tests/unit/insights/overview-slice5.test.jsx): tiles carry
// data-metric-key, charts data-chart-key, page sections data-section; a bar
// is a [data-drill-target] holding a rect; a data-table cell links to the
// drill route.
//
// Test data only: the seeded store and its accounts are synthetic.
import { expect, test } from '@playwright/test';

import { hexToRgbString, rootToken } from './helpers/dev-a11y-style.js';
import { signInAs as signInThroughForm } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PERIOD = Object.freeze({ fromDate: '2026-07-01', toDate: '2026-10-08' });
const PATH = `#/insights?preset=custom&fromDate=${PERIOD.fromDate}&toDate=${PERIOD.toDate}`;
const BODY = Object.freeze({ page: 'overview', preset: 'custom', ...PERIOD });
const WIDE = Object.freeze({ width: 1440, height: 900 });
// Time to audit draws every SLA stage from slice 6 (reporting design, Decisions row "Time to audit stages and axis"; G144).
const STAGE_TITLES = Object.freeze(['QAS Submission', 'QAS Rework', 'QA Lead Review', 'Ops Coaching', 'QA Lead Verification']);
const DRILL_PATH = '/api/reports/queries/drilldown';

test.describe.configure({ mode: 'serial' });

/** Sign in, then clear the console watch: the signed-out sign-in page's own 401 from /api/auth/me is expected. */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

function apiHeaders(user) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id };
}

/** The page's bundle as the server computes it, through the page's own session. */
async function bundleOf(page, user) {
  const res = await page.request.post(`${BASE_URL}/api/reports/queries/insights`, { headers: apiHeaders(user), data: BODY });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const squash = (text) => String(text ?? '').replace(/\s+/g, '');
const chartLocator = (page, key) => page.locator(`#main-content [data-chart-key="${key}"]`);

async function waitForTiles(page) {
  await expect(page.locator('#main-content [data-metric-key]').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: 30000 });
}

/** The two review charts and Time to audit, in page order, each titled from the bundle, below `above`; the return rate tile beside Time to audit. */
async function expectReviewRow(page, data, above, role) {
  const keys = ['return_reasons', 'ratings_changed', 'time_to_audit'];
  const boxes = [];
  for (const key of keys) {
    const chart = chartLocator(page, key);
    await expect(chart, `${role} ${key}`).toBeVisible();
    const expected = data.charts[key];
    await expect(chart.getByRole('heading', { level: 2 }).first(), `${role} ${key}`).toHaveText(expected.headline ?? expected.name);
    await expect(chart, `${role} ${key}`).toContainText(expected.subtitle);
    boxes.push(await chart.boundingBox());
  }
  const aboveBox = await above.boundingBox();
  for (const [i, box] of boxes.entries()) expect(aboveBox.y + aboveBox.height, `${role}: ${keys[i]} sits below the row before`).toBeLessThanOrEqual(box.y + 1);
  // Reading order: left to right in a row, then top to bottom.
  for (let i = 1; i < boxes.length; i += 1) {
    const [a, b] = [boxes[i - 1], boxes[i]];
    expect(b.y > a.y + 1 || (Math.abs(b.y - a.y) <= 1 && b.x >= a.x + a.width - 1), `${role}: ${keys[i]} after ${keys[i - 1]}`).toBe(true);
  }

  // Time to audit draws every SLA stage in stage order.
  await expect(chartLocator(page, 'time_to_audit').locator('[data-slot="chart-panel"] h3')).toHaveText([...STAGE_TITLES]);

  const tile = page.locator('#main-content [data-metric-key="review.return_rate"]');
  await expect(tile).toHaveCount(1);
  const figure = data.metrics.find((f) => f.key === 'review.return_rate');
  expect(figure, `${role}: the bundle carries review.return_rate`).toBeDefined();
  expect(squash(await tile.textContent())).toContain(squash(figure.error ? figure.error.details.requestId : figure.display));
  const [c, t] = [boxes[2], await tile.boundingBox()];
  expect(aboveBox.y + aboveBox.height, `${role}: the tile sits below the row before`).toBeLessThanOrEqual(t.y + 1);
  expect(Math.abs(c.y - t.y), `${role}: Time to audit and the tile share a row`).toBeLessThan(8);
  expect(t.x >= c.x + c.width - 1 || t.x + t.width <= c.x + 1, `${role}: the tile sits beside Time to audit`).toBe(true);
}

/** Click the first Why work is returned bar; the drill route lists the decisions citing its code. */
async function drillFirstReasonBar(page, data, role) {
  const chart = data.charts.return_reasons;
  expect(chart.rows.length, `${role}: the seed cites return reasons in the period`).toBeGreaterThan(0);
  const first = chart.rows[0];
  const bar = chartLocator(page, 'return_reasons').locator('[data-drill-target]:has(rect)').first();
  await bar.scrollIntoViewIfNeeded();
  const drill = page.waitForResponse((res) => new URL(res.url()).pathname === DRILL_PATH && res.request().method() === 'POST', { timeout: 30000 });
  await bar.locator('rect').first().click();
  await expect(page).toHaveURL(/#\/insights\/drill\?key=review\.return_reasons&/);
  const body = await (await drill).json();
  expect(body.meta.total, `${role}: one decision row per return citing ${first.reasonCode}`).toBe(first.figure.value);
  await expect(page.locator('#main-content tbody tr').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#main-content tbody tr')).toHaveCount(Math.min(first.figure.value, body.data.length));
}

/** Open the Ratings changed data table and follow the first rubric's link to its drill. */
async function drillFirstRatingsRow(page, data, role) {
  const chart = data.charts.ratings_changed;
  expect(chart.rows.length, `${role}: the seed validates reworked cycles in the period`).toBeGreaterThan(0);
  const slot = chartLocator(page, 'ratings_changed');
  await slot.getByRole('button', { name: /show data table/i }).click();
  const link = slot.getByRole('table').first().locator('tbody tr').first().locator('a[href^="#/insights/drill?"]').first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/#\/insights\/drill\?key=review\.(ratings_changed|rating_within_one|rating_kappa)&/);
  expect(decodeURIComponent(page.url()), role).toContain(chart.rows[0].rubricCode);
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
}

// @spec RPT-PAGE-024, RPT-REVIEW-021, RPT-REVIEW-022, RPT-AGREE-011, RPT-EFFORT-011, DATA-BUILD-023
test('the QA Lead sees row 6 after the Care Navigator overview and drills a return reason bar and a rubric into their rows', async ({ browser }) => {
  const session = await signInAs(browser, 'qa_lead', { path: PATH, viewport: WIDE });
  const { page, user, watch } = session;
  try {
    await waitForTiles(page);
    const data = await bundleOf(page, user);
    expect(data.metrics.at(-1).key, 'review.return_rate is the last tile').toBe('review.return_rate');
    const careNavigators = page.locator('#main-content [data-section="care-navigator-overview"]');
    await expect(careNavigators).toBeVisible();
    await expectReviewRow(page, data, careNavigators, 'qa_lead');

    await drillFirstReasonBar(page, data, 'qa_lead');
    await page.goBack();
    await waitForTiles(page);
    await drillFirstRatingsRow(page, data, 'qa_lead');
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await session.context.close();
  }
});

// @spec RPT-PAGE-026, RPT-REVIEW-021, RPT-AGREE-011, DATA-BUILD-023
test('the Program Director and the Administrator see the review charts in row 5 after the ground-truth panel and drill them into rows', async ({ browser }) => {
  for (const role of ['program_director', 'administrator']) {
    const session = await signInAs(browser, role, { path: PATH, viewport: WIDE });
    const { page, user, watch } = session;
    try {
      await waitForTiles(page);
      const data = await bundleOf(page, user);
      const groundTruth = page.locator('#main-content [data-section="ground-truth"]');
      await expect(groundTruth).toBeVisible();
      await expectReviewRow(page, data, groundTruth, role);

      await drillFirstReasonBar(page, data, role);
      await page.goBack();
      await waitForTiles(page);
      await drillFirstRatingsRow(page, data, role);
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  }
});

// @spec UI-DS-VIZ-009
test('the two review charts draw muted caption tabular ticks and a 1 px --border-control zero baseline in light and dark', async ({ browser }) => {
  const session = await signInAs(browser, 'qa_lead', { path: PATH, viewport: WIDE });
  const { page, watch } = session;
  try {
    await waitForTiles(page);
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      const muted = hexToRgbString(await rootToken(page, '--text-muted'));
      const control = hexToRgbString(await rootToken(page, '--border-control'));
      for (const key of ['return_reasons', 'ratings_changed']) {
        const surface = chartLocator(page, key).locator('.recharts-surface').first();
        await surface.scrollIntoViewIfNeeded();
        const read = await surface.evaluate((svg) => {
          const style = (el) => getComputedStyle(el);
          const ticks = [...svg.querySelectorAll('.recharts-cartesian-axis-tick-value')].map((t) => {
            const r = t.getBoundingClientRect();
            return {
              text: t.textContent.trim(),
              fill: style(t).fill,
              size: style(t).fontSize,
              numeric: style(t).fontVariantNumeric,
              x: (r.left + r.right) / 2,
              y: (r.top + r.bottom) / 2,
              axis: t.closest('.recharts-yAxis, .recharts-yAxis-tick-labels') ? 'y' : 'x',
            };
          });
          const lines = [...svg.querySelectorAll('line')].map((l) => {
            const r = l.getBoundingClientRect();
            return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, width: r.width, height: r.height, stroke: style(l).stroke, strokeWidth: style(l).strokeWidth };
          });
          return { ticks, lines };
        });
        expect(read.ticks.length, `${theme} ${key} ticks`).toBeGreaterThan(0);
        for (const tick of read.ticks) {
          expect(tick.fill, `${theme} ${key} tick ${tick.text}`).toBe(muted);
          expect(tick.size, `${theme} ${key} tick ${tick.text}`).toBe('12px');
          expect(tick.numeric, `${theme} ${key} tick ${tick.text}`).toContain('tabular-nums');
        }
        // The value axis includes zero: a 1 px --border-control line runs through its zero tick, across the bars' base.
        const zero = read.ticks.find((t) => /^0(?:\.0+)?%?$/.test(t.text));
        expect(zero, `${theme} ${key}: the value axis starts at zero`).toBeDefined();
        const baseline =
          zero.axis === 'y'
            ? read.lines.find((l) => l.height <= 1.5 && l.width > 20 && Math.abs(l.y - zero.y) <= 2 && l.stroke === control)
            : read.lines.find((l) => l.width <= 1.5 && l.height > 20 && Math.abs(l.x - zero.x) <= 2 && l.stroke === control);
        expect(baseline, `${theme} ${key}: zero baseline in --border-control`).toBeDefined();
        expect(baseline.strokeWidth, `${theme} ${key}`).toBe('1px');
      }
    }
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await session.context.close();
  }
});
