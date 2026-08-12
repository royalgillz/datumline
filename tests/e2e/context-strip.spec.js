// Browser scenario for the Care Navigator context strip against the seeded
// store on port 5174 (build slice 5, sub-slice 5c, area A4): the QA Lead
// opens a submitted evaluation of a Care Navigator with an open recurrence
// case, sees the strip at the top of the right column directly above the
// review decision panel (and, below 1024 px, directly before the panel
// section), sees the case in the strip's open recurrence cases row with no
// MRN, follows the case link to the read-mode case page, and finds no strip
// in the pipeline side panel that hosts the same review panel. Each page is
// checked for console errors and screenshotted to the test output.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// seed's recurrence stories open active cases for Care Navigators who also
// have submitted evaluations awaiting review; the scenario picks one such
// pair at run time from the QA Lead's own reads (GET /api/recurrence-cases
// with active=true and GET /api/evaluations with status=submitted). It only
// reads: it makes no decision and changes no record (decision G130:
// read-only scenarios may use seeded records).
//
// Expected behavior comes from the evaluation-page design (Care Navigator
// context strip; Layout), the recurrence design (Care Navigator context
// strip: Read, Row content, Roles) and decision G131 in
// docs/research/slice5/decisions-5.md (only the QA Lead branch is reachable
// in the browser in slice 5).
//
// DOM contract (shared with tests/unit/evaluation/ContextStrip.test.jsx): the
// strip is a `section` named "{Care Navigator name}: recent context"; its
// rows are `section`s named "Score trend", "Open recurrence cases" and
// "Earlier coaching on these rubrics"; each case is a list item with one
// link to #/recurrence/{id}; the review panel root carries
// `data-shortcut-region` and holds the h2 "Review decision"; the case page
// has #summary (5a).
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const STRIP_NAME = /: recent context$/;

test.describe.configure({ mode: 'serial' });

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

/** Every item of a paged list read. */
async function listAll(page, user, path, params) {
  const items = [];
  let cursor = null;
  do {
    const res = await page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(user), params: cursor ? { ...params, cursor } : params });
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    items.push(...body.data);
    cursor = body.meta?.nextCursor ?? null;
  } while (cursor);
  return items;
}

/** A submitted evaluation the QA Lead may decide whose Care Navigator has an active case in its program. */
async function pickEvaluationWithCase(page, user) {
  const cases = await listAll(page, user, '/api/recurrence-cases', { active: 'true', limit: '50' });
  const submitted = await listAll(page, user, '/api/evaluations', { status: 'submitted', limit: '50' });
  for (const evaluation of submitted) {
    const match = cases.find((c) => c.careNavigatorId === evaluation.careNavigatorId && c.programCode === evaluation.programCode);
    if (match) return { evaluation, kase: match };
  }
  return null;
}

function stripOf(page) {
  return page.locator('#main-content').getByRole('region', { name: STRIP_NAME });
}

function reviewPanelOf(page) {
  return page.locator('#main-content [data-shortcut-region]').filter({ has: page.getByRole('heading', { level: 2, name: 'Review decision', exact: true }) });
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

// @spec UI-PAGE-CONTEXT-001, UI-PAGE-CONTEXT-003, UI-PAGE-CONTEXT-009, UI-PAGE-CONTEXT-016, RECUR-UI-026, RECUR-UI-027, DATA-BUILD-023
test('the QA Lead sees the context strip above the review panel and follows an open case to the case page', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead');
  const { page, user, watch } = lead;
  try {
    // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
    watch.reset();
    const pick = await pickEvaluationWithCase(page, user);
    expect(pick, 'the seed has a submitted evaluation of a Care Navigator with an active case').not.toBeNull();
    const { evaluation, kase } = pick;

    await goToHash(page, `#/evaluations/${evaluation.id}`);
    const main = page.locator('#main-content');
    await expect(main.getByRole('heading', { level: 1 })).toContainText(evaluation.id, { timeout: LIVE_TIMEOUT });
    const strip = stripOf(page);
    const panel = reviewPanelOf(page);
    await expect(strip).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel).toBeVisible();

    // At 1280 px: in the right column, above the panel, beside the record.
    const stripBox = await strip.boundingBox();
    const panelBox = await panel.boundingBox();
    const summaryBox = await main.locator('#summary').boundingBox();
    expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(panelBox.y + 1);
    expect(Math.abs(stripBox.x - panelBox.x)).toBeLessThanOrEqual(24);
    expect(stripBox.x).toBeGreaterThan(summaryBox.x + summaryBox.width - 1);
    await expect(panel.getByRole('region', { name: STRIP_NAME })).toHaveCount(0);

    // Heading with the profile link.
    const profileLink = strip.getByRole('heading').first().getByRole('link');
    await expect(profileLink).toHaveAttribute('href', `#/care-navigators/${evaluation.careNavigatorId}`);

    // The open recurrence cases row lists the case, linked to its page, with no MRN.
    const casesRow = strip.getByRole('region', { name: 'Open recurrence cases' });
    const caseLink = casesRow.locator(`a[href="#/recurrence/${kase.id}"]`);
    await expect(caseLink).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    // `has` is queried inside each list item, so it takes the link selector relative to the item.
    await expect(casesRow.getByRole('listitem').filter({ has: page.locator(`a[href="#/recurrence/${kase.id}"]`) })).toContainText(kase.flagCode);
    const stripText = await strip.innerText();
    expect(stripText).not.toMatch(/\bMRN\b/i);
    if (evaluation.mrnMasked) expect(stripText).not.toContain(evaluation.mrnMasked);
    expect(stripText).not.toMatch(/\brank/i);

    // The score trend row shows the sparkline or its empty text, never an error.
    const trendRow = strip.getByRole('region', { name: 'Score trend' });
    await expect(trendRow.getByRole('img', { name: /^Weekly average score, 8 weeks to the week of / }).or(trendRow.getByText(/^No counted evaluations for .+ in these 8 weeks\.$/))).toBeVisible({
      timeout: LIVE_TIMEOUT,
    });
    await expect(strip.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('qa-lead-context-strip.png'), fullPage: true });

    await caseLink.click();
    await expect(page).toHaveURL(new RegExp(`#/recurrence/${kase.id}$`), { timeout: LIVE_TIMEOUT });
    await expect(main.locator('#summary')).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(main.getByRole('heading', { level: 1 })).toContainText(kase.flagCode);
    await expect(main).not.toContainText('This record is not available to you');
    await page.screenshot({ path: test.info().outputPath('qa-lead-case-from-strip.png'), fullPage: true });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-CONTEXT-001
test('below 1024 px the strip comes directly before the review panel section', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead', { viewport: { width: 900, height: 1000 } });
  const { page, user, watch } = lead;
  try {
    watch.reset();
    const pick = await pickEvaluationWithCase(page, user);
    expect(pick).not.toBeNull();
    await goToHash(page, `#/evaluations/${pick.evaluation.id}`);
    const strip = stripOf(page);
    const panel = reviewPanelOf(page);
    await expect(strip).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel).toBeVisible();
    const stripBox = await strip.boundingBox();
    const panelBox = await panel.boundingBox();
    const summaryBox = await page.locator('#main-content #summary').boundingBox();
    expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(panelBox.y + 1);
    // Nothing between the strip and the panel: the gap is layout spacing only.
    expect(panelBox.y - (stripBox.y + stripBox.height)).toBeLessThanOrEqual(48);
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(summaryBox.y + 1);
    await page.screenshot({ path: test.info().outputPath('qa-lead-context-strip-narrow.png'), fullPage: true });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-CONTEXT-002
test('the pipeline side panel hosting the review panel shows no context strip', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead');
  const { page, user, watch } = lead;
  try {
    watch.reset();
    const pick = await pickEvaluationWithCase(page, user);
    expect(pick).not.toBeNull();
    await goToHash(page, `#/pipeline?peek=${pick.evaluation.id}`);
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(sheet).toContainText(pick.evaluation.id);
    await expect(sheet.getByRole('heading', { level: 2, name: 'Review decision', exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(sheet).not.toContainText('recent context');
    await expect(sheet.getByRole('region', { name: STRIP_NAME })).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: /^(Hide|Show) context$/ })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('qa-lead-side-panel-no-strip.png') });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await lead.context.close();
  }
});
