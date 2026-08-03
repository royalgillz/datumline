// Browser scenario for Next in My Work in the evaluation page's post-action
// notice slot after a scoring form submit, against the seeded store on port
// 5174 (build slice 4, sub-slice 4c, area C4): the QAS creates a draft
// through the API, opens it at the review step, submits it, stays on the submitted
// record, sees the prompt in the slot with focus moved to it and the key hint
// N, sees the item My Work suggests (the submitted record excluded), presses
// N and lands on that item. The page is checked for console errors and
// screenshotted to the test output.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor 2026-10-08T16:00:00.000Z)
// and Vite on 5174. The browser clock is real; the client judges SLA state at
// browser time plus liveStatus.serverOffsetMs, so the expected suggestion is
// computed with the client's own pure selection (nextWorkItem) over the
// server's items at the anchor. The test creates its own draft through the
// API first (a unique MRN, every rubric rated 5), so it passes in any order
// within a full run: a draft whose submitPreview reports canSubmit with no
// breach requirement and no duplicate matches (those steps belong to areas
// C1 and C2).
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Pre-submission
// Review: the 2xx row; After Submit: Next in My Work), the evaluation-page
// design (Action Panels: the post-action notice slot) and the work-queues
// design (Next in My Work: Source, Prompt, Shortcut).
//
// DOM contract (shared with tests/unit/evaluation/PostActionSlot.test.jsx):
// the slot is `[data-slot="post-action-slot"]` inside main; the review step's
// send button is "Submit for QA Lead review"; the key hint is a `kbd` "N".
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { nextWorkItem } from '../../src/work/workGroups.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const ANCHOR_ISO = '2026-10-08T16:00:00.000Z';
const LIVE_TIMEOUT = 30000;
const SLOT = '[data-slot="post-action-slot"]';
const SUBMIT = 'Submit for QA Lead review';
const EMPTY_TEXT = 'Nothing else needs you right now.';

test.describe.configure({ mode: 'serial' });

function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

/** The signed-in user's My Work items, read through the page's session. */
async function myWorkItems(page, user) {
  const res = await page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, { headers: apiHeaders(user), data: {} });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.items;
}

const allows = (record, action) => (record.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

/**
 * A fresh QAS draft the review step can submit without breach or duplicate inputs, created through the API so
 * the scenario never depends on which seeded drafts earlier files submitted; returns its ID.
 */
async function submittableDraft(qas) {
  const me = await qas.page.request.get(`${BASE_URL}/api/auth/me`, { headers: apiHeaders(qas.user) });
  expect(me.status(), await me.text()).toBe(200);
  const programCode = (await me.json()).data.user.programCodes[0];
  expect(programCode, 'the QAS holds a program').toBeTruthy();
  const configRes = await qas.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(qas.user), data: { programCode } });
  expect(configRes.status(), await configRes.text()).toBe(200);
  const config = (await configRes.json()).data;
  expect(config.careNavigators.length, 'an active Care Navigator in the program').toBeGreaterThan(0);
  expect(config.encounterTypes.length, 'an active encounter type in the program').toBeGreaterThan(0);

  // A unique MRN keeps the draft clear of duplicate matches; every rubric rated 5 needs no comment or evidence.
  const content = {
    careNavigatorId: config.careNavigators[0].careNavigatorId,
    mrn: `TST-NEXT-${Date.now()}`,
    encounterTypeId: config.encounterTypes[0].encounterTypeId,
    encounterLocal: '2026-10-08T09:30',
    results: Object.fromEntries(config.rubrics.map((rubric) => [rubric.code, { rating: 5 }])),
  };
  const created = await qas.page.request.post(`${BASE_URL}/api/evaluations`, {
    headers: apiHeaders(qas.user, { 'Idempotency-Key': crypto.randomUUID() }),
    data: { programCode, content },
  });
  expect(created.status(), await created.text()).toBe(201);
  const record = (await created.json()).data;
  expect(record.status).toBe('draft');
  expect(allows(record, 'submit'), 'the new draft allows submit').toBe(true);

  const res = await qas.page.request.post(`${BASE_URL}/api/evaluations/queries/submitPreview`, { headers: apiHeaders(qas.user), data: { evaluationId: record.id } });
  expect(res.status(), await res.text()).toBe(200);
  const preview = (await res.json()).data;
  expect(preview.canSubmit, `preview fields: ${JSON.stringify(preview.fields)}`).toBe(true);
  expect(preview.breachRequirement ?? null, 'no breach requirement').toBeNull();
  expect(preview.duplicateMatches ?? [], 'no duplicate matches').toEqual([]);
  return record.id;
}

async function slotHoldsFocus(page) {
  return page.evaluate((selector) => {
    const slot = document.querySelector(selector);
    return Boolean(slot && document.activeElement && document.activeElement !== document.body && slot.contains(document.activeElement));
  }, SLOT);
}

const currentHash = (page) => page.evaluate(() => window.location.hash);

// ---------------------------------------------------------------------------

// @spec UI-SCORE-NEXT-001, UI-SCORE-NEXT-002, UI-SCORE-NEXT-003, UI-SCORE-NEXT-006, UI-SCORE-NEXT-007, UI-SCORE-NEXT-008, UI-PAGE-NEXT-003, UI-PAGE-NEXT-005, UI-PAGE-NEXT-006, UI-PAGE-NEXT-008, UI-PAGE-NEXT-009, UI-PAGE-NEXT-010, UI-PAGE-NEXT-011, UI-PAGE-NEXT-012, UI-PAGE-NEXT-014
test('the QAS submits a draft, stays on it, sees Next in My Work in the focused slot and opens the suggestion with N', async ({ browser }, testInfo) => {
  const qas = await signInAs(browser, 'qas');
  const { page, watch } = qas;
  try {
    watch.reset();
    const id = await submittableDraft(qas);
    const recordHash = `#/evaluations/${id}`;

    await page.evaluate((hash) => {
      window.location.hash = hash;
    }, `${recordHash}?step=review`);
    const submit = page.getByRole('button', { name: SUBMIT, exact: true });
    await expect(submit).toBeEnabled({ timeout: LIVE_TIMEOUT });
    await expect(page.locator(SLOT)).toHaveCount(0);

    // Every myWork read sent after the submit's response, in order.
    let submitAnswered = false;
    let readsAfterSubmit = 0;
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (response.request().method() === 'POST' && url.pathname === `/api/evaluations/${id}/actions/submit` && response.status() < 300) submitAnswered = true;
    });
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (submitAnswered && request.method() === 'POST' && url.pathname === '/api/work-items/queries/myWork') readsAfterSubmit += 1;
    });

    await submit.click();

    const slot = page.locator(SLOT);
    await expect(slot).toContainText(/Next in My Work:|Nothing else needs you right now\./, { timeout: LIVE_TIMEOUT });
    expect(submitAnswered, 'the submit returned 2xx').toBe(true);
    expect(readsAfterSubmit, 'a fresh myWork read after the submit').toBeGreaterThanOrEqual(1);
    // The page stays on the submitted record, step removed, and gives the slot focus.
    await expect.poll(() => currentHash(page), { timeout: LIVE_TIMEOUT }).toBe(recordHash);
    await expect.poll(() => slotHoldsFocus(page), { timeout: LIVE_TIMEOUT, message: 'focus moves to the slot' }).toBe(true);
    await expect(page.getByRole('button', { name: SUBMIT, exact: true })).toHaveCount(0);

    const items = await myWorkItems(page, qas.user);
    const expected = nextWorkItem(items, ANCHOR_ISO, { excludeEntityId: id });
    await page.screenshot({ path: testInfo.outputPath('next-in-my-work-after-submit.png'), fullPage: true });

    if (!expected) {
      await expect(slot).toContainText(EMPTY_TEXT);
      await expect(slot.getByRole('button', { name: 'Start a new evaluation' }).or(slot.getByRole('link', { name: 'Start a new evaluation' }))).toBeVisible();
      testInfo.annotations.push({ type: 'note', description: 'My Work held no other item for the QAS; the N step was not run.' });
    } else {
      await expect(slot).toContainText('Next in My Work:');
      await expect(slot).toContainText(expected.title);
      await expect(slot).not.toContainText(id);
      const open = slot.getByRole('button', { name: `Open ${expected.title}`, exact: true }).or(slot.getByRole('link', { name: `Open ${expected.title}`, exact: true }));
      await expect(open).toBeVisible();
      await expect(slot.locator('kbd', { hasText: /^N$/ })).toBeVisible();

      // The page never moves on its own.
      await page.waitForTimeout(2000);
      expect(await currentHash(page)).toBe(recordHash);

      expect(await slotHoldsFocus(page)).toBe(true);
      // routeFor is read in the browser: src/shell/routes.js imports src/ui/brand.js, whose
      // __APP_VERSION__ only Vite defines (crawl-slice3.spec.js reads the routes the same way).
      const expectedHash = await page.evaluate(async (entity) => (await import('/src/shell/routes.js')).routeFor(entity), expected.entity);
      await page.keyboard.press('n');
      await expect.poll(() => currentHash(page), { timeout: LIVE_TIMEOUT }).toBe(expectedHash);
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
      await page.screenshot({ path: testInfo.outputPath('next-in-my-work-opened.png'), fullPage: true });
    }

    expect(watch.consoleErrors, 'QAS console errors').toEqual([]);
  } finally {
    await qas.context.close();
  }
});
