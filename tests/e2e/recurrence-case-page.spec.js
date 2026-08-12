// Browser scenarios for the read-mode recurrence case page against the
// seeded store on port 5174 (sub-slice 5a, area A7), with two role sessions:
// a QA Lead opens a seeded recurrence case notification from the bell and
// lands on the case page (decision G118), while a Program Director opens a
// "Review routed case" item from My Work and lands on the case page; both see
// the case with no MRN and evaluation links that open. From slice 8 the QA
// Lead sees the case action panel exactly when the case serves an action to
// the QA Lead (evaluation-page design, Recurrence Case Page), and the Program
// Director sees the case read-only with no panel. Each page is checked for console errors and screenshotted to the test
// output.
//
// Staged under tests/_pending/e2e/; the 5a pre-flight moves it to tests/e2e/,
// so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor 2026-10-08T16:00:00.000Z)
// and Vite on 5174. The seed's recurrence stories (scripts/seed/plan.js,
// RECUR-SEED-005 to 009) open cases that notify the HAVEN QA Lead
// (`recurrence_case_opened` and others, link entity type `recurrence_case`)
// and route two cases (CN1 RF-07 without evidence, CN2 RF-04 with evidence),
// so the Program Director's My Work lists "Review routed case" items
// (UI-WORK-SOURCE-016). The scenarios read and open only; they change no
// store record except notification read state.
//
// The bell shows the 8 newest notifications (NOTIF, Read API: the summary's
// `latest`). When no recurrence case notification is among them (an earlier
// spec in the run may have added newer ones), the QA Lead opens it from the
// notification center instead, which lists every notification; both are the
// client opening a notification whose link names a recurrence case.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Deep Links: `recurrence_case` opens the recurrence case view),
// docs/intent/workspace-ui/work-queues/work-queues-design.md (the Program
// Director's "Review routed case" source), the evaluation-page design
// (Recurrence Case Page) and decisions G104 and G118 in
// docs/research/slice5/decisions-5.md.
//
// DOM contract (shared with tests/unit/recurrence/RecurrenceCasePage.test.jsx
// through tests/helpers/ui/recurrence-case-fixtures.js): the case page is in
// #main-content with the record sections #summary, #tier-ladder, #occurrences
// and #action-log and the right column section #timeline; My Work rows are
// `li[data-work-row]` holding a link.
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const CASE_ACTION_NAMES = ['Log action', 'Log completion evidence', 'Route to leadership', 'Resolve', 'Lower requirement', 'Add note'];
const CASE_URL = /#\/recurrence\/RC-[0-9A-HJKMNP-TV-Z]{26}$/;

test.describe.configure({ mode: 'serial' });

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

function apiHeaders(user) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id };
}

/** Checks shared by both readers: the case page, named by its display label, with no MRN. */
async function expectCasePage(page) {
  const main = page.locator('#main-content');
  await expect(main.locator('#summary')).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(main.locator('#timeline')).toBeVisible();
  await expect(main.locator('#occurrences')).toBeVisible();
  await expect(main.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(main.getByRole('heading', { level: 1 })).toContainText(/ · (RF|CF)-\d{2}/);
  await expect(main).not.toContainText('Arrives in slice');
  expect(await page.locator('body').innerText()).not.toMatch(/\bMRN\b/i);
}

/** A reader the case serves no action: the read-only case page with no case action panel and no form control. */
async function expectReadOnlyCasePage(page) {
  await expectCasePage(page);
  const main = page.locator('#main-content');
  await expect(main.locator('#case-actions')).toHaveCount(0);
  for (const name of CASE_ACTION_NAMES) {
    await expect(main.getByRole('button', { name, exact: true }), name).toHaveCount(0);
  }
  await expect(main.locator('textarea, input, select')).toHaveCount(0);
}

// @spec NOTIF-LINK-004, UI-PAGE-RECUR-001
test('a QA Lead opens a recurrence case notification and lands on the case page, with the action panel only when the case serves an action', async ({ browser }) => {
  const { page, user, watch } = await signInAs(browser, 'qa_lead');
  // The signed-out session check before sign-in answers 401 by design; the checks start once signed in, as the other role-session specs do.
  watch.reset();
  try {
    // The seeded QA Lead has recurrence case notifications.
    const caseNotes = [];
    let cursor = null;
    do {
      const params = cursor ? { limit: '200', cursor } : { limit: '200' };
      const listed = await page.request.get(`${BASE_URL}/api/notifications`, { headers: apiHeaders(user), params });
      expect(listed.status(), await listed.text()).toBe(200);
      const body = await listed.json();
      caseNotes.push(...body.data.filter((n) => n.link?.entityType === 'recurrence_case' && n.linkAvailable !== false));
      cursor = body.meta.nextCursor;
    } while (cursor && caseNotes.length === 0);
    expect(caseNotes.length, 'the seed gives the QA Lead recurrence case notifications').toBeGreaterThan(0);

    await expect(bell(page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
    await bell(page).click();
    const popover = page.getByRole('dialog');
    const fromBell = popover.locator('a[href^="#/recurrence/"]');
    await expect(popover.locator('li').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    let expectedHref;
    if ((await fromBell.count()) > 0) {
      expectedHref = await fromBell.first().getAttribute('href');
      await fromBell.first().click();
    } else {
      await page.keyboard.press('Escape');
      await page.goto('/#/notifications');
      const main = page.locator('#main-content');
      const fromCenter = main.locator('a[href^="#/recurrence/"]');
      const more = main.getByRole('button', { name: 'Load more' });
      while ((await fromCenter.count()) === 0 && (await more.count()) > 0) await more.click();
      expectedHref = await fromCenter.first().getAttribute('href');
      await fromCenter.first().click();
    }

    await expect(page).toHaveURL(CASE_URL, { timeout: LIVE_TIMEOUT });
    expect(page.url().endsWith(expectedHref)).toBe(true);
    await expectCasePage(page);
    const caseId = /#\/recurrence\/([^?]+)$/.exec(page.url())[1];
    const read = await page.request.get(`${BASE_URL}/api/recurrence-cases/${caseId}`, { headers: apiHeaders(user) });
    expect(read.status(), await read.text()).toBe(200);
    const served = (await read.json()).data.allowedActions ?? [];
    await expect(page.locator('#main-content #case-actions'), 'the panel shows exactly when the case serves an action').toHaveCount(served.length > 0 ? 1 : 0);
    await page.screenshot({ path: test.info().outputPath('qa-lead-case-page.png'), fullPage: true });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await page.context().close();
  }
});

// @spec UI-WORK-SOURCE-023, UI-PAGE-RECUR-015, RECUR-UI-025, RECUR-VIS-009, RECUR-VIS-010
test('a Program Director opens Review routed case from My Work, sees no case actions, and opens a named evaluation', async ({ browser }) => {
  const { page, watch } = await signInAs(browser, 'program_director');
  watch.reset();
  try {
    const main = page.locator('#main-content');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
    // Open any collapsed group so every row is in the DOM.
    const collapsed = main.locator('h2 button[aria-expanded="false"]');
    while ((await collapsed.count()) > 0) await collapsed.first().click();

    const row = main.locator('li[data-work-row]').filter({ hasText: 'Review routed case' }).first();
    await expect(row, 'the seed routes cases to leadership').toBeVisible({ timeout: LIVE_TIMEOUT });
    const link = row.locator('a[href^="#/recurrence/"]').first();
    await expect(link).toHaveCount(1);
    await link.click();

    await expect(page).toHaveURL(CASE_URL, { timeout: LIVE_TIMEOUT });
    await expectReadOnlyCasePage(page);
    await page.screenshot({ path: test.info().outputPath('program-director-case-page.png'), fullPage: true });

    // Every evaluation the case names opens for a Program Director who sees the case.
    const evaluationLink = main.locator('#occurrences a[href^="#/evaluations/"]').first();
    const href = await evaluationLink.getAttribute('href');
    const evaluationId = /#\/evaluations\/([^?]+)/.exec(href)[1];
    await evaluationLink.click();
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${evaluationId}$`), { timeout: LIVE_TIMEOUT });
    await expect(main.getByRole('heading', { level: 1 })).toContainText(evaluationId, { timeout: LIVE_TIMEOUT });
    await expect(main).not.toContainText('This record is not available to you');
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await page.context().close();
  }
});
