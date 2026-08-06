// Browser scenario for the evaluation page in `review` mode against the
// seeded store on port 5174 (build slice 5, sub-slice 5b, area A6): the QA
// Lead opens a seeded submitted evaluation; at 1440 px the left column shows
// the Record, Timeline and Versions tabs beside the review decision panel
// and no bottom bar; the `tab` parameter opens its tab and any other value
// opens Record; `focus=timeline` selects the Timeline tab first and
// `focus=decision` lands on the review panel; at 1023 and 390 px the page is
// one column with the action panel before the record and a sticky bottom
// bar whose height is the page's scroll-padding-bottom, and the bar's button
// scrolls to the panel while its inputs are incomplete, sending nothing.
//
// Staged under tests/_pending/e2e/; the 5b pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor. The scenario only reads (decision G130: read-only scenarios may use
// seeded records): it chooses an action but never completes one. The record
// is picked at run time from the QA Lead's submitted list by its read's
// `allowedActions`, never by a hard-coded ID.
//
// Expected behavior comes from the evaluation-page design (Page Modes: the
// tabs beside an action panel; Layout: below 1024 px one column and the
// sticky bottom bar; Record Column: the NOTIF focus key mapping; Deep-Link
// Parameters: the `tab` and `focus` rows) and the design-system design
// (UI-DS-A11Y-016: scroll-padding-bottom under a sticky bottom bar).
//
// DOM contract shared with tests/unit/evaluation/review-mode-layout.test.jsx:
// the review panel root carries `data-shortcut-region` and holds the h2
// "Review decision"; action cards are radios named by their action label;
// the tabs are a tablist in main; the sticky bottom bar is
// `[data-slot="sticky-action-bar"]` and its button is named by the chosen
// action's label.
//
// Partial in 5b: UI-PAGE-LAYOUT-004 (the context strip slot fills in 5c),
// UI-DS-A11Y-016 (the coaching and verification bars, slice 6).
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LOAD_TIMEOUT = 30000;
const BAR = '[data-slot="sticky-action-bar"]';
const REVIEW_ACTIONS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

/** The summaries of the evaluations `session` can read with `status`. */
async function listOf(session, status) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?status=${status}&limit=50`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The full read of one evaluation. */
async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const actionNames = (record) => (record.allowedActions ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.action));

/** A submitted record the QA Lead can decide, preferring one whose review attempt is not overdue. */
async function pickReviewable(session) {
  const candidates = [];
  for (const summary of await listOf(session, 'submitted')) {
    const record = await readOf(session, summary.id);
    if (REVIEW_ACTIONS.every((action) => actionNames(record).includes(action))) candidates.push(record);
  }
  const onTime = candidates.find((record) => record.activeAttempt?.liveState !== 'overdue');
  const record = onTime ?? candidates[0];
  if (!record) throw new Error('The seeded store has no submitted record the QA Lead can decide');
  return record;
}

function main(page) {
  return page.getByRole('main');
}

function panelHeading(page) {
  return main(page).getByRole('heading', { level: 2, name: 'Review decision' });
}

function panel(page) {
  // A `has` locator is queried inside each candidate, so it names the heading without the main landmark.
  return main(page).locator('[data-shortcut-region]').filter({ has: page.getByRole('heading', { level: 2, name: 'Review decision' }) });
}

function tab(page, name) {
  return main(page).getByRole('tablist').getByRole('tab', { name, exact: true });
}

/** Load `#/evaluations/{id}{query}` as a fresh document and wait for its h1 and the review panel. */
async function openRecord(page, id, query = '') {
  await page.goto('about:blank');
  await page.goto(`/#/evaluations/${id}${query}`);
  await expect(main(page).getByRole('heading', { level: 1, name: new RegExp(id) })).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect(panelHeading(page)).toBeVisible({ timeout: LOAD_TIMEOUT });
}

async function expectSelected(page, name) {
  await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true', { timeout: LOAD_TIMEOUT });
}

async function top(locator) {
  const box = await locator.boundingBox();
  expect(box, 'the element is laid out').not.toBeNull();
  return box.y;
}

// @spec UI-PAGE-MODE-020, UI-PAGE-LINK-016, UI-PAGE-LINK-017, UI-PAGE-LINK-020, UI-PAGE-RECORD-027, NOTIF-LINK-003, UI-PAGE-LAYOUT-004, UI-PAGE-LAYOUT-005, UI-PAGE-LAYOUT-006, UI-PAGE-LAYOUT-009, UI-DS-A11Y-016
test('the QA Lead reviews a seeded submitted evaluation: tabs and deep links at 1440 px, one column with the sticky action bar at 1023 and 390 px', async ({ browser }) => {
  test.setTimeout(240_000);
  const lead = await signInAs(browser, 'qa_lead', { viewport: { width: 1440, height: 900 } });
  const { page, watch } = lead;
  const actionPosts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/evaluations\/[^/]+\/actions\//.test(new URL(request.url()).pathname)) actionPosts.push(request.url());
  });
  try {
    const record = await pickReviewable(lead);
    watch.reset();

    // 1440 px: the tabs on the left, the panel on the right, no bottom bar.
    await openRecord(page, record.id);
    const tabs = main(page).getByRole('tablist').getByRole('tab');
    await expect(tabs).toHaveText(['Record', 'Timeline', 'Versions']);
    await expectSelected(page, 'Record');
    await expect(page.locator('#summary')).toBeVisible();
    const tabsBox = await main(page).getByRole('tablist').boundingBox();
    const panelBox = await panel(page).boundingBox();
    expect(panelBox.x, 'the panel is right of the tabs').toBeGreaterThan(tabsBox.x + tabsBox.width / 2);
    await expect(page.locator(BAR)).toBeHidden();

    // The tab parameter.
    for (const [value, name] of [['timeline', 'Timeline'], ['versions', 'Versions'], ['record', 'Record'], ['bogus', 'Record']]) {
      await openRecord(page, record.id, `?tab=${value}`);
      await expectSelected(page, name);
    }
    await openRecord(page, record.id, '?tab=timeline');
    await expect(page.locator('#timeline')).toBeVisible();

    // focus=timeline selects the Timeline tab before landing; focus=decision lands on the panel.
    await openRecord(page, record.id, '?focus=timeline');
    await expectSelected(page, 'Timeline');
    await expect(page.locator('#timeline h2')).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(page.locator('#timeline h2')).toBeInViewport();

    await openRecord(page, record.id, '?focus=decision');
    await expect(panelHeading(page)).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(panelHeading(page)).toBeInViewport();
    await expect(main(page)).not.toContainText('This notification is about an earlier step');

    // 1023 px: one column and the bar.
    await page.setViewportSize({ width: 1023, height: 800 });
    await openRecord(page, record.id);
    await expect(page.locator(BAR)).toBeVisible();

    // 390 px: header, stepper, the action panel section, then the record; the bar fixed at the bottom.
    await page.setViewportSize({ width: 390, height: 844 });
    await openRecord(page, record.id);
    const h1Top = await top(main(page).getByRole('heading', { level: 1 }));
    const stepperTop = await top(main(page).locator('ol').filter({ hasText: /QAS scoring/i }).first());
    const panelTop = await top(panel(page));
    const recordTop = await top(page.locator('#summary'));
    expect(h1Top).toBeLessThan(stepperTop);
    expect(stepperTop).toBeLessThan(panelTop);
    expect(panelTop).toBeLessThan(recordTop);

    const bar = page.locator(BAR);
    await expect(bar).toBeVisible();
    const metrics = await page.evaluate((selector) => {
      const el = document.querySelector(selector);
      const rect = el.getBoundingClientRect();
      let node = el;
      let position = '';
      while (node && node !== document.body) {
        const value = getComputedStyle(node).position;
        if (value === 'fixed' || value === 'sticky') {
          position = value;
          break;
        }
        node = node.parentElement;
      }
      return {
        position,
        bottom: rect.bottom,
        height: rect.height,
        innerHeight: window.innerHeight,
        padding: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0,
      };
    }, BAR);
    expect(['fixed', 'sticky']).toContain(metrics.position);
    expect(Math.abs(metrics.bottom - metrics.innerHeight), 'the bar sits on the viewport bottom').toBeLessThanOrEqual(1);
    expect(metrics.height).toBeGreaterThan(0);
    expect(Math.abs(metrics.padding - metrics.height), `scroll-padding-bottom ${metrics.padding} for a ${metrics.height} px bar`).toBeLessThanOrEqual(1);

    // An incomplete Return for rework: the bar's button scrolls back to the panel and sends nothing.
    await panel(page).getByRole('radio', { name: 'Return for rework', exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(panelHeading(page)).not.toBeInViewport();
    // UI-PAGE-LAYOUT-009: the bar's button reads aria-disabled while the panel's is disabled, yet stays focusable and
    // activatable. Playwright will not click an aria-disabled button, so it is activated from the keyboard.
    const barButton = bar.getByRole('button', { name: 'Return for rework', exact: true });
    await expect(barButton).toHaveAttribute('aria-disabled', 'true');
    await barButton.focus();
    await expect(barButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panelHeading(page)).toBeInViewport({ timeout: LOAD_TIMEOUT });
    expect(actionPosts, 'no action sent').toEqual([]);

    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await lead.context.close();
  }
});
