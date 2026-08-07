// Browser scenarios for Time to audit against the seeded store on port 5174
// (sub-slice 4c, area C9): the Program Director and the Administrator open
// the Overview for the previous quarter and see, after the ground-truth
// readiness panel, the Time to audit chart as one line panel per default
// stage (QAS Submission, QAS Rework, QA Lead Review) on one shared minutes axis, its tooltip stating n
// and the measured share, its data table labelling the seeded weeks, and a
// review.return_rate tile beside it; the QAS opens My performance and sees
// effort.my_active_minutes for both QAS stages, the submission tile drilling
// to its measured attempts. Zero console errors throughout.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it to tests/e2e/,
// so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the server clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z, so previous_quarter (2026-07-01 to 2026-09-30)
// lies inside the seeded history, whose active times carry source "seed".
// Expected values are read through the page's own session from POST
// /api/reports/queries/insights, as tests/e2e/insights.spec.js does. Nothing
// here writes to the store.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Active time (Time to audit); Charts: the chart table row "Time to audit";
// Insights Pages and Work Counts: the page table rows My performance (QAS)
// and Overview (Program Director)) and decisions G74, G75, G95 and G96 of
// docs/research/slice4/decisions-4.md.
//
// DOM contract (as tests/unit/insights/TimeToAudit.test.jsx): tiles carry
// data-metric-key, charts data-chart-key, page sections data-section; each
// Time to audit panel is a [data-slot="chart-panel"] titled by an h3 with the
// stage label; the tooltip text holds "n = {n}" and "measured {m} of {t}
// attempts". The bundle holds the chart under `data.charts.time_to_audit`
// and the figures anywhere inside `data` (tests/api/reports/effort.test.js).
//
// Test data only: the seeded store and its accounts are synthetic.
import { expect, test } from '@playwright/test';

import { signInAs as signInThroughForm } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRESET = 'previous_quarter';
const PATH = `#/insights?preset=${PRESET}`;
// The QAS stages: the QAS's own active-minutes tiles on My performance.
const QAS_STAGES = Object.freeze([
  Object.freeze({ stageType: 'qas_submission', label: 'QAS Submission' }),
  Object.freeze({ stageType: 'qas_rework', label: 'QAS Rework' }),
]);
// The chart's default stages: every SLA stage, in stage order (reporting
// design, Decisions row "Time to audit stages and axis": every stage form
// reports active time from slice 6).
const STAGES = Object.freeze([
  ...QAS_STAGES,
  Object.freeze({ stageType: 'qa_lead_review', label: 'QA Lead Review' }),
  Object.freeze({ stageType: 'ops_coaching', label: 'Ops Coaching' }),
  Object.freeze({ stageType: 'qa_lead_verification', label: 'QA Lead Verification' }),
]);
const WIDE = Object.freeze({ width: 1440, height: 900 });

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

const isFigure = (o) => o && typeof o === 'object' && !Array.isArray(o) && typeof o.key === 'string' && 'params' in o && ('drill' in o || 'error' in o);

/** Every MetricValue and MetricError anywhere inside `node`. */
function figuresIn(node, out = []) {
  if (Array.isArray(node)) for (const item of node) figuresIn(item, out);
  else if (node && typeof node === 'object') {
    if (isFigure(node)) out.push(node);
    else for (const value of Object.values(node)) figuresIn(value, out);
  }
  return out;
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
  for (let i = 1; i < 12; i += 1) {
    await page.mouse.move(box.x + (box.width * i) / 12, box.y + box.height / 2);
    const tooltip = panel.locator('.recharts-tooltip-wrapper');
    if (await tooltip.count()) texts.push(((await tooltip.first().textContent()) ?? '').trim());
  }
  await page.mouse.move(0, 0);
  return texts.filter(Boolean);
}

// @spec RPT-PAGE-026, RPT-EFFORT-011, RPT-EFFORT-005
test('the Program Director and the Administrator see Time to audit after the ground-truth panel, one panel per stage on one axis, beside a return rate tile', async ({ browser }) => {
  for (const role of ['program_director', 'administrator']) {
    const session = await signInAs(browser, role, { path: PATH, viewport: WIDE });
    const { page, user, watch } = session;
    try {
      await waitForTiles(page);
      const data = await bundleOf(page, user, { page: 'overview', preset: PRESET });
      const expected = data.charts?.time_to_audit;
      expect(expected, `${role}: the bundle carries the chart`).toBeDefined();

      const chart = page.locator('#main-content [data-chart-key="time_to_audit"]');
      await expect(chart).toBeVisible();
      await expect(chart.getByRole('heading', { level: 2 })).toHaveText(expected.headline ?? expected.name);
      await expect(chart).toContainText(expected.subtitle);

      // One line panel per stage, in stage order, on one shared axis.
      const panels = chart.locator('[data-slot="chart-panel"]');
      await expect(panels).toHaveCount(STAGES.length);
      await expect(panels.locator('h3')).toHaveText(STAGES.map((s) => s.label));
      for (let i = 0; i < STAGES.length; i += 1) await expect(panels.nth(i).locator('.recharts-line')).toHaveCount(1);
      const ticks = await panels.evaluateAll((els) =>
        els.map((el) => [...el.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((t) => t.textContent.trim())),
      );
      expect(ticks[0].length, `${role}: y ticks`).toBeGreaterThan(1);
      for (let i = 1; i < STAGES.length; i += 1) expect(ticks[i], `${role}: the ${STAGES[i].label} panel uses the submission panel axis`).toEqual(ticks[0]);
      const panelBoxes = await Promise.all(STAGES.map((_, i) => panels.nth(i).boundingBox()));
      for (let i = 1; i < STAGES.length; i += 1) expect(Math.abs(panelBoxes[i].height - panelBoxes[0].height), `${role}: panels the same height`).toBeLessThan(2);

      // The tooltip of a measured week states n and the measured share.
      const texts = await tooltipSweep(page, panels.first());
      expect(
        texts.some((text) => /n = [1-9]\d*/.test(text) && /measured \d+ of \d+ attempts/.test(text)),
        `${role}: tooltip texts ${JSON.stringify(texts)}`,
      ).toBe(true);

      // The data table lists every week and labels the seeded ones.
      await chart.getByRole('button', { name: /show data table/i }).click();
      const rows = chart.getByRole('table').locator('tbody tr');
      await expect(rows).toHaveCount(expected.rows.length);
      for (let i = 0; i < expected.rows.length; i += 1) {
        const seeded = STAGES.some(({ stageType }) => expected.rows[i].seeded?.[stageType]);
        if (seeded) await expect(rows.nth(i)).toContainText(/synthetic/i);
      }

      // Row 5: the ground-truth panel above, the return rate tile beside the chart.
      const groundTruth = page.locator('#main-content [data-section="ground-truth"]');
      const tile = page.locator('#main-content [data-metric-key="review.return_rate"]');
      await expect(tile).toHaveCount(1);
      const figure = figuresIn(data).find((f) => f.key === 'review.return_rate');
      expect(figure, `${role}: the bundle carries review.return_rate`).toBeDefined();
      expect(squash(await tile.textContent())).toContain(squash(figure.error ? figure.error.details.requestId : figure.display));
      const [gt, c, t] = [await groundTruth.boundingBox(), await chart.boundingBox(), await tile.boundingBox()];
      expect(gt.y + gt.height, `${role}: ground truth above the chart`).toBeLessThanOrEqual(c.y + 1);
      expect(Math.abs(c.y - t.y), `${role}: chart and tile share a row`).toBeLessThan(8);
      expect(t.x >= c.x + c.width - 1 || t.x + t.width <= c.x + 1, `${role}: the tile sits beside the chart`).toBe(true);

      // Row 5 also holds the two review charts (slice 5); insights-slice5.spec.js checks their content.
      await expect(page.locator('#main-content [data-chart-key="return_reasons"]')).toBeVisible();
      await expect(page.locator('#main-content [data-chart-key="ratings_changed"]')).toBeVisible();
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  }
});

// @spec RPT-PAGE-022
test('the QAS sees own active minutes for both QAS stages on My performance, and the submission tile drills to its measured attempts', async ({ browser }) => {
  const session = await signInAs(browser, 'qas', { path: PATH });
  const { page, user, watch } = session;
  try {
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(/^My performance/);
    await waitForTiles(page);
    const data = await bundleOf(page, user, { page: 'me', preset: PRESET });
    const own = figuresIn(data).filter((f) => f.key === 'effort.my_active_minutes');
    expect(own.map((f) => f.params.stageType).sort()).toEqual(QAS_STAGES.map((s) => s.stageType).sort());

    const tiles = page.locator('#main-content [data-metric-key="effort.my_active_minutes"]');
    await expect(tiles).toHaveCount(QAS_STAGES.length);
    for (const { stageType, label } of QAS_STAGES) {
      const tile = tiles.filter({ hasText: label });
      await expect(tile, label).toHaveCount(1);
      const figure = own.find((f) => f.params.stageType === stageType);
      expect(squash(await tile.textContent()), label).toContain(squash(figure.error ? figure.error.details.requestId : figure.display));
    }
    await expect(page.locator('#main-content [data-metric-key="effort.active_minutes"]')).toHaveCount(0);
    await expect(page.locator('#main-content [data-chart-key="time_to_audit"]')).toHaveCount(0);

    const submission = own.find((f) => f.params.stageType === 'qas_submission');
    expect(submission.n, 'the seeded QAS has measured submissions in the quarter').toBeGreaterThan(0);
    await tiles.filter({ hasText: 'QAS Submission' }).locator('a[href^="#/insights/drill?key=effort.my_active_minutes&"]').first().click();
    await expect(page).toHaveURL(/#\/insights\/drill\?key=effort\.my_active_minutes&/);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('#main-content tbody tr').first()).toBeVisible({ timeout: 30000 });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await session.context.close();
  }
});
