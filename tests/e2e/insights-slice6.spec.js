// Browser scenarios for the slice-6 Time to audit against the seeded store on
// port 5174 (sub-slice 6c, area C3): the QA Lead, the Program Director and
// the Administrator see Time to audit as five line panels, one per SLA stage
// in stage order, on one shared minutes axis, the Ops Coaching and QA Lead
// Verification panels' tooltips stating n and the measured share; the
// Operational Lead sees Time to audit with the Ops Coaching panel only, at
// full width after the team load row, with no tile beside it; Operational
// Personnel see effort.my_active_minutes for ops_coaching on My performance,
// drilling to their measured attempts. Zero console errors throughout.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the server clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z. The seed reports active time on every coaching
// save and submit and every verification decision, so previous_quarter
// (2026-07-01 to 2026-09-30) holds measured attempts of all five stages, and
// last_30_days (2026-09-09 to 2026-10-08) compares coaching minutes with a
// previous 30 days that also holds them, so the Operational Lead chart has a
// headline. Expected values are read through the page's own session from
// POST /api/reports/queries/insights, as tests/e2e/time-to-audit.spec.js
// does. Nothing here writes to the store (read-only scenarios may use seeded
// records, decision G130).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts: the page table rows My performance
// (Operational Personnel) and Overview (Operational Lead), and the row
// layout; Active time (Time to audit)) and decisions G143 and G144 of
// docs/research/slice6/decisions-6.md.
//
// DOM contract (as tests/unit/insights/overview-slice6.test.jsx): tiles carry
// data-metric-key, charts data-chart-key, page sections data-section; each
// Time to audit panel is a [data-slot="chart-panel"] titled by an h3 with the
// stage label; the tooltip text holds "n = {n}" and "measured {m} of {t}
// attempts".
//
// Test data only: the seeded store and its accounts are synthetic.
import { expect, test } from '@playwright/test';

import { signInAs as signInThroughForm } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const QUARTER = 'previous_quarter';
const LAST_30 = 'last_30_days';
const WIDE = Object.freeze({ width: 1440, height: 900 });
// Every SLA stage in stage order, with its panel title (src/ui/labels.js STAGE_LABELS).
const STAGES = Object.freeze([
  Object.freeze({ stageType: 'qas_submission', label: 'QAS Submission' }),
  Object.freeze({ stageType: 'qas_rework', label: 'QAS Rework' }),
  Object.freeze({ stageType: 'qa_lead_review', label: 'QA Lead Review' }),
  Object.freeze({ stageType: 'ops_coaching', label: 'Ops Coaching' }),
  Object.freeze({ stageType: 'qa_lead_verification', label: 'QA Lead Verification' }),
]);
const COACHING_LABEL = 'Ops Coaching';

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
async function bundleOf(page, user, body) {
  const res = await page.request.post(`${BASE_URL}/api/reports/queries/insights`, { headers: apiHeaders(user), data: body });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const squash = (text) => String(text ?? '').replace(/\s+/g, '');

async function waitForTiles(page) {
  await expect(page.locator('#main-content [data-metric-key]').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: 30000 });
}

/** The tooltip texts a pointer sweep across a panel's plot shows. */
async function tooltipSweep(page, panel) {
  const wrapper = panel.locator('.recharts-wrapper');
  await wrapper.scrollIntoViewIfNeeded();
  const box = await wrapper.boundingBox();
  expect(box, 'the panel draws a chart').not.toBeNull();
  const texts = [];
  for (let i = 1; i < 14; i += 1) {
    await page.mouse.move(box.x + (box.width * i) / 14, box.y + box.height / 2);
    const tooltip = panel.locator('.recharts-tooltip-wrapper');
    if (await tooltip.count()) texts.push(((await tooltip.first().textContent()) ?? '').trim());
  }
  await page.mouse.move(0, 0);
  return texts.filter(Boolean);
}

const overlapsVertically = (a, b) => a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;

// @spec RPT-EFFORT-011
test('the QA Lead, the Program Director and the Administrator see Time to audit for all five stages, one panel each on one axis, with n and the measured share in the coaching and verification tooltips', async ({ browser }) => {
  // Three sign-ins and two tooltip sweeps each: about 1.4 min alone, so the 90 s default is too tight under load.
  test.setTimeout(240000);
  for (const role of ['qa_lead', 'program_director', 'administrator']) {
    const session = await signInAs(browser, role, { path: `#/insights?preset=${QUARTER}`, viewport: WIDE });
    const { page, user, watch } = session;
    try {
      await waitForTiles(page);
      const data = await bundleOf(page, user, { page: 'overview', preset: QUARTER });
      const expected = data.charts?.time_to_audit;
      expect(expected, `${role}: the bundle carries the chart`).toBeDefined();
      expect(expected.stages, role).toEqual(STAGES.map((s) => s.stageType));

      const chart = page.locator('#main-content [data-chart-key="time_to_audit"]');
      await expect(chart).toBeVisible();
      await expect(chart.getByRole('heading', { level: 2 })).toHaveText(expected.headline ?? expected.name);
      await expect(chart).toContainText(expected.subtitle);

      const panels = chart.locator('[data-slot="chart-panel"]');
      await expect(panels).toHaveCount(STAGES.length);
      await expect(panels.locator('h3')).toHaveText(STAGES.map((s) => s.label));
      for (let i = 0; i < STAGES.length; i += 1) await expect(panels.nth(i).locator('.recharts-line')).toHaveCount(1);
      const ticks = await panels.evaluateAll((els) =>
        els.map((el) => [...el.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((t) => t.textContent.trim())),
      );
      expect(ticks[0].length, `${role}: y ticks`).toBeGreaterThan(1);
      for (let i = 1; i < STAGES.length; i += 1) expect(ticks[i], `${role}: the ${STAGES[i].label} panel uses the shared axis`).toEqual(ticks[0]);

      for (const label of [COACHING_LABEL, 'QA Lead Verification']) {
        const index = STAGES.findIndex((s) => s.label === label);
        const texts = await tooltipSweep(page, panels.nth(index));
        expect(
          texts.some((text) => /n = [1-9]\d*/.test(text) && /measured \d+ of \d+ attempts/.test(text)),
          `${role} ${label}: tooltip texts ${JSON.stringify(texts)}`,
        ).toBe(true);
      }
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  }
});

// @spec RPT-PAGE-025
test('the Operational Lead sees Time to audit for ops_coaching only, at full width after the team load row, with no tile beside it', async ({ browser }) => {
  const session = await signInAs(browser, 'ops_lead', { path: `#/insights?preset=${LAST_30}`, viewport: WIDE });
  const { page, user, watch } = session;
  try {
    await waitForTiles(page);
    const data = await bundleOf(page, user, { page: 'overview', preset: LAST_30 });
    const expected = data.charts?.time_to_audit;
    expect(expected, 'the bundle carries the chart').toBeDefined();
    expect(expected.stages).toEqual(['ops_coaching']);
    expect(expected.headline, 'last_30_days compares coaching minutes with the previous 30 days').toMatch(/^Median time to audit for Ops Coaching \d/);

    const chart = page.locator('#main-content [data-chart-key="time_to_audit"]');
    await expect(chart).toBeVisible();
    await expect(chart.getByRole('heading', { level: 2 })).toHaveText(expected.headline);
    await expect(chart).toContainText(expected.subtitle);
    const panels = chart.locator('[data-slot="chart-panel"]');
    await expect(panels).toHaveCount(1);
    await expect(panels.locator('h3')).toHaveText([COACHING_LABEL]);
    await expect(panels.first().locator('.recharts-line')).toHaveCount(1);

    // After the team load row, as wide as the team board above it.
    const board = page.locator('#main-content [data-section="team-board"]');
    const load = page.locator('#main-content [data-chart-key="ops_team_load"]');
    await chart.scrollIntoViewIfNeeded();
    const [b, l, c] = [await board.boundingBox(), await load.boundingBox(), await chart.boundingBox()];
    expect(c.y, 'Time to audit below the team load chart').toBeGreaterThanOrEqual(l.y + l.height - 1);
    expect(Math.abs(c.width - b.width), `chart width ${c.width} against the team board width ${b.width}`).toBeLessThan(2);
    expect(Math.abs(c.x - b.x)).toBeLessThan(2);

    // No KPI tile shares its row; the three tiles stay beside the team load chart.
    // Viewport coordinates throughout, read at the same scroll position as the boxes above.
    const tileBoxes = await page.locator('#main-content [data-metric-key]').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { key: el.getAttribute('data-metric-key'), x: r.x, y: r.y, width: r.width, height: r.height };
      }),
    );
    const beside = tileBoxes.filter((t) => t.width > 0 && overlapsVertically(t, c));
    expect(beside.map((t) => t.key), 'tiles in the Time to audit row').toEqual([]);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await session.context.close();
  }
});

// @spec RPT-PAGE-023, RPT-EFFORT-007
test('Operational Personnel see their own ops_coaching active minutes on My performance, and the tile drills to their measured attempts', async ({ browser }) => {
  const session = await signInAs(browser, 'ops_personnel', { path: `#/insights?preset=${QUARTER}` });
  const { page, user, watch } = session;
  try {
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(/^My performance/);
    await waitForTiles(page);
    const data = await bundleOf(page, user, { page: 'me', preset: QUARTER });
    const own = (data.metrics ?? []).filter((f) => f.key === 'effort.my_active_minutes');
    expect(own.map((f) => f.params)).toEqual([{ stageType: 'ops_coaching' }]);
    const [figure] = own;
    expect(figure.n, 'the seeded Operational Personnel user reported coaching time in the quarter').toBeGreaterThan(0);

    const tiles = page.locator('#main-content [data-metric-key="effort.my_active_minutes"]');
    await expect(tiles).toHaveCount(1);
    await expect(tiles.first()).toContainText(COACHING_LABEL);
    expect(squash(await tiles.first().textContent())).toContain(squash(figure.error ? figure.error.details.requestId : figure.display));
    await expect(page.locator('#main-content [data-metric-key="effort.active_minutes"]')).toHaveCount(0);
    await expect(page.locator('#main-content [data-chart-key="time_to_audit"]')).toHaveCount(0);

    await tiles.first().locator('a[href^="#/insights/drill?key=effort.my_active_minutes&"]').first().click();
    await expect(page).toHaveURL(/#\/insights\/drill\?key=effort\.my_active_minutes&/);
    await expect(page).toHaveURL(/[?&]page=me(&|$)/);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('#main-content tbody tr').first()).toBeVisible({ timeout: 30000 });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await session.context.close();
  }
});
