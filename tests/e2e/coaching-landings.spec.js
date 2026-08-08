// Browser scenarios for the coaching and verification landings and the
// coaching and verification sticky bars against the seeded store on port
// 5174 (build slice 6, sub-slice 6b, area B5), with the QAS, the QA Lead and
// the seeded Operational Personnel user in sessions of their own. The QAS
// submits a fresh evaluation and the QA Lead assigns it to the Operational
// Personnel user through the API (decision G146).
//
//   1. The landings: the coach submits through the API; the QA Lead opens
//      the "Coaching delivered on {id}" bell item and lands on the
//      "Verify coaching" panel, then returns the coaching from that panel;
//      the coach opens the "Coaching on {id} returned for revision" item
//      and lands on the coaching panel; the coach submits again through the
//      API and the QA Lead accepts and closes from the panel; the coach
//      opens the "{id} coaching accepted, evaluation closed" item and lands
//      on the read-only Coaching record section, with no coaching panel.
//   2. The bars at 390 px: in coach mode the sticky bottom bar carries
//      Submit coaching, its height is the page's scroll-padding-bottom, and
//      on the empty form it scrolls back to the coaching panel and sends
//      nothing; in verify mode the bar carries the chosen action, its height
//      is the scroll-padding-bottom, and Accept and close on the bar sends
//      acceptCoaching.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (G147), so the
// imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. Each
// scenario creates and consumes its own record through
// tests/e2e/helpers/review-fixtures.js and tests/e2e/helpers/coaching-
// fixtures.js; no seeded coaching record is touched. With the clock frozen,
// every stage opened here is on track, so no breach documentation is
// needed.
//
// Expected behavior comes from the evaluation-page design (Record Column:
// `verification` and `coaching` address the panel of their own mode and the
// record section otherwise; Layout: the sticky bottom bar below 1024 px),
// the notifications design (Type Catalog rows coaching_submitted,
// coaching_returned and coaching_accepted with their texts and focus keys;
// Deep Links), the design-system design (UI-DS-A11Y-016) and decisions G134,
// G138 and G146 in docs/research/slice6/decisions-6.md. The NOTIF slice-6
// flows the scenario exercises (NOTIF-WF-013, 014 and 017, NOTIF-TEXT-017 to
// 019, NOTIF-RESOLVE-008 for the coach) are cited; WF-015, 016 and 018 (Ops
// Leads, required type, bulk) are not exercised here. All are [x] and
// their markers do not change.
//
// DOM contract shared with tests/unit/evaluation/coach-verify-layout.test.jsx:
// each panel root carries `data-shortcut-region` and holds its h2; the
// verification cards are radios whose names start with their action label;
// the Return to Operations reason is the Textarea labelled "Reason"; a
// primary button is named by its action label; record regions keep their
// element IDs; the sticky bottom bar is `[data-slot="sticky-action-bar"]`.
// The bell is the top bar's button named "Notifications, {n} unread"; its
// popover is a dialog whose items are list items holding a link.
//
// NOTIF-LINK-003 is [x]; this file covers its coaching and verification
// landings.
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const LOAD_TIMEOUT = 30000;
const VIEWPORT = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const BAR = '[data-slot="sticky-action-bar"]';
const VERIFY_HEADING = 'Verify coaching';
const EARLIER_STEP = 'This notification is about an earlier step';
const RETURN_REASON = 'Name the checklist step the navigator will add to the follow-up call.';

function main(page) {
  return page.getByRole('main');
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

function panelHeading(page, heading) {
  return main(page).getByRole('heading', { level: 2, name: heading, exact: true });
}

function panel(page, heading) {
  // A `has` locator is queried inside each candidate, so it names the heading without the main landmark.
  return main(page).locator('[data-shortcut-region]').filter({ has: page.getByRole('heading', { level: 2, name: heading, exact: true }) });
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

/** Load `#/evaluations/{id}` as a fresh document and wait for its h1. */
async function openRecord(page, id) {
  await page.goto('about:blank');
  await page.goto(`/#/evaluations/${id}`);
  await expect(main(page).getByRole('heading', { level: 1, name: new RegExp(id) })).toBeVisible({ timeout: LOAD_TIMEOUT });
}

/** Load My Work as a fresh document, open the bell, and follow the item whose text is `text`. */
async function openBellItem(page, text) {
  await page.goto('about:blank');
  await page.goto('/#/work');
  await expect(bell(page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LOAD_TIMEOUT });
  await bell(page).click();
  const item = page.getByRole('dialog').locator('li').filter({ hasText: text }).first();
  await expect(item, `the bell item "${text}"`).toBeVisible({ timeout: LOAD_TIMEOUT });
  await item.locator('a[href]').first().click();
}

/** The bar's position, height and the page's scroll-padding-bottom. */
async function barMetrics(page) {
  return page.evaluate((selector) => {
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
}

async function expectBarPadsThePage(page) {
  const metrics = await barMetrics(page);
  expect(['fixed', 'sticky']).toContain(metrics.position);
  expect(Math.abs(metrics.bottom - metrics.innerHeight), 'the bar sits on the viewport bottom').toBeLessThanOrEqual(1);
  expect(metrics.height).toBeGreaterThan(0);
  expect(Math.abs(metrics.padding - metrics.height), `scroll-padding-bottom ${metrics.padding} for a ${metrics.height} px bar`).toBeLessThanOrEqual(1);
}

/** A fresh evaluation assigned to the seeded Operational Personnel user. */
async function assignedRecord(qas, lead, ops) {
  const created = await createSubmittedEvaluation(qas.page.request);
  await assignedToOps(lead.page.request, created.id, { opsUserId: ops.user.id });
  return created;
}

// @spec UI-PAGE-RECORD-027, NOTIF-LINK-003, UI-PAGE-RECORD-034, NOTIF-WF-013, NOTIF-WF-014, NOTIF-WF-017, NOTIF-TEXT-017, NOTIF-TEXT-018, NOTIF-TEXT-019, NOTIF-RESOLVE-008
test('the coaching notices land the QA Lead on Verify coaching and the coach on the coaching panel, then on the read-only Coaching section once accepted', async ({ browser }) => {
  test.setTimeout(300_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  try {
    const created = await assignedRecord(qas, lead, ops);
    const id = created.id;
    const coachHeading = `Coaching for ${created.careNavigatorName}`;

    // Fresh assignment (G138): the record shows no Coaching section before any coaching is saved.
    await openRecord(ops.page, id);
    await expect(panelHeading(ops.page, coachHeading)).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(ops.page.locator('#coaching')).toHaveCount(0);

    await coachingSubmitted(ops.page.request, id);
    lead.watch.reset();
    ops.watch.reset();

    // coaching_submitted (focus verification): the QA Lead lands on the verification panel.
    await openBellItem(lead.page, `Coaching delivered on ${id}`);
    await expect(lead.page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=verification$`), { timeout: LOAD_TIMEOUT });
    await expect(panelHeading(lead.page, VERIFY_HEADING)).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(panelHeading(lead.page, VERIFY_HEADING)).toBeInViewport();
    await expect(main(lead.page)).not.toContainText(EARLIER_STEP);

    // The QA Lead returns the coaching from the panel.
    const verification = panel(lead.page, VERIFY_HEADING);
    await verification.getByRole('radio', { name: /^Return to Operations/ }).click();
    await verification.getByRole('textbox', { name: /^Reason/ }).fill(RETURN_REASON);
    const returned = lead.page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/returnCoaching`));
    await verification.getByRole('button', { name: 'Return to Operations', exact: true }).click();
    const returnRes = await returned;
    expect(returnRes.status(), await returnRes.text()).toBe(200);
    expect((await returnRes.json()).data.status).toBe('assigned_ops');

    // coaching_returned (focus coaching): the coach lands on the coaching panel, not the Coaching record section.
    await openBellItem(ops.page, `Coaching on ${id} returned for revision`);
    await expect(ops.page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=coaching$`), { timeout: LOAD_TIMEOUT });
    await expect(panelHeading(ops.page, coachHeading)).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(panelHeading(ops.page, coachHeading)).toBeInViewport();
    await expect(ops.page.locator('#coaching')).toHaveCount(1);
    await expect(main(ops.page)).not.toContainText(EARLIER_STEP);

    // The coach submits again; the QA Lead accepts and closes from the panel.
    await coachingSubmitted(ops.page.request, id);
    await openRecord(lead.page, id);
    const again = panel(lead.page, VERIFY_HEADING);
    await expect(again).toBeVisible({ timeout: LOAD_TIMEOUT });
    await again.getByRole('radio', { name: /^Accept and close/ }).click();
    const accepted = lead.page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/acceptCoaching`));
    await again.getByRole('button', { name: 'Accept and close', exact: true }).click();
    const acceptRes = await accepted;
    expect(acceptRes.status(), await acceptRes.text()).toBe(200);
    expect((await acceptRes.json()).data.status).toBe('closed');

    // coaching_accepted (focus coaching): read mode, so the coach lands on the Coaching record section.
    await openBellItem(ops.page, `${id} coaching accepted, evaluation closed`);
    await expect(ops.page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=coaching$`), { timeout: LOAD_TIMEOUT });
    await expect(ops.page.locator('#coaching h2')).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(ops.page.locator('#coaching h2')).toBeInViewport();
    await expect(panel(ops.page, coachHeading)).toHaveCount(0);
    await expect(main(ops.page)).not.toContainText(EARLIER_STEP);

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
  } finally {
    await ops.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});

// @spec UI-PAGE-LAYOUT-005, UI-PAGE-LAYOUT-006, UI-PAGE-LAYOUT-008, UI-DS-A11Y-016
test('at 390 px the coaching and verification panels carry their primary button in a sticky bar that pads the page', async ({ browser }) => {
  test.setTimeout(240_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead', { viewport: PHONE });
  const ops = await signInAs(browser, 'ops_personnel', { viewport: PHONE });
  const actionPosts = [];
  ops.page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/evaluations\/[^/]+\/actions\//.test(new URL(request.url()).pathname)) actionPosts.push(request.url());
  });
  try {
    const created = await assignedRecord(qas, lead, ops);
    const id = created.id;
    const coachHeading = `Coaching for ${created.careNavigatorName}`;
    // The sign-in page's session check answers 401 before anyone signs in; the scenario's own errors count from here.
    lead.watch.reset();
    ops.watch.reset();

    // Coach mode: the bar carries Submit coaching only.
    await openRecord(ops.page, id);
    await expect(panelHeading(ops.page, coachHeading)).toBeVisible({ timeout: LOAD_TIMEOUT });
    const coachBar = ops.page.locator(BAR);
    await expect(coachBar).toBeVisible();
    await expect(coachBar.getByRole('button')).toHaveText(['Submit coaching']);
    await expectBarPadsThePage(ops.page);

    // The empty form: the bar scrolls back to the coaching panel and sends nothing.
    await ops.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(panelHeading(ops.page, coachHeading)).not.toBeInViewport();
    // The bar's button is aria-disabled but activatable while the inputs are incomplete (evaluation-page Layout and its
    // Decisions row "Sticky bar button while the inputs are incomplete"); Playwright's actionability check reads
    // aria-disabled as disabled and would wait forever, so the click skips that check.
    await coachBar.getByRole('button', { name: 'Submit coaching', exact: true }).click({ force: true });
    await expect(panelHeading(ops.page, coachHeading)).toBeInViewport({ timeout: LOAD_TIMEOUT });
    expect(actionPosts, 'no coaching action sent').toEqual([]);

    // The panel's own Submit coaching in view: the bar hides and clears the html padding, so one action never shows two
    // primary buttons; out of view again, the bar is back.
    const ownSubmit = panel(ops.page, coachHeading).getByRole('button', { name: 'Submit coaching', exact: true });
    await ownSubmit.scrollIntoViewIfNeeded();
    await expect(ownSubmit).toBeInViewport();
    await expect(coachBar).toBeHidden();
    const cleared = await ops.page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { scroll: parseFloat(style.scrollPaddingBottom) || 0, padding: parseFloat(style.paddingBottom) || 0 };
    });
    expect(cleared, 'html scroll-padding-bottom and padding-bottom cleared').toEqual({ scroll: 0, padding: 0 });
    await ops.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(ownSubmit).not.toBeInViewport();
    await expect(coachBar).toBeVisible();

    // Verify mode: the bar follows the chosen card and sends Accept and close.
    await coachingSubmitted(ops.page.request, id);
    await openRecord(lead.page, id);
    const verification = panel(lead.page, VERIFY_HEADING);
    await expect(verification).toBeVisible({ timeout: LOAD_TIMEOUT });
    const verifyBar = lead.page.locator(BAR);
    await expect(verifyBar).toBeVisible();
    await expectBarPadsThePage(lead.page);
    await verification.getByRole('radio', { name: /^Accept and close/ }).click();
    // The bar stands in for the panel's own Accept and close only while that button is out of view.
    await lead.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(verification.getByRole('button', { name: 'Accept and close', exact: true })).not.toBeInViewport();
    await expect(verifyBar.getByRole('button', { name: 'Accept and close', exact: true })).toBeVisible();
    const accepted = lead.page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/acceptCoaching`));
    await verifyBar.getByRole('button', { name: 'Accept and close', exact: true }).click();
    const res = await accepted;
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).data.status).toBe('closed');

    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await ops.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});
