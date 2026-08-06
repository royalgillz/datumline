// The WebKit and Firefox passes over the slice-5 screens (build slice 5,
// sub-slice 5c, area A8), joining the slice-3 and slice-4 passes of
// browsers-slice3.spec.js and browsers-slice4.spec.js so that the
// zero-console-error rule of the crawl (DATA-BUILD-011) and the engine passes
// over the evaluation page (UI-DS-BUILD-016) hold for the slice-5 modes.
// Signed in through the real sign-in screen (helpers/sessions.js), each
// engine opens:
//
//   - as the QA Lead, a seeded submitted evaluation in `review` mode (the
//     review decision panel and the Care Navigator context strip), the same
//     record on its Versions tab, a reworked closed record's read-mode
//     versions section at `?compare=1..n`, a recurrence case page, the
//     pipeline side panel hosting the review panel, and the Overview with the
//     Why work is returned and Ratings changed in review charts;
//   - as the QAS, a returned evaluation of their own in rework score mode
//     (the rework banner `#rework-reason`, decision G123);
//
// with no console error or page error.
//
// No write reaches the store: every screen is only opened, and choosing a
// decision card sends nothing.
//
// The suite's Chromium project connects to the one shared Chromium browser
// server, so each test launches its own WebKit or Firefox browser through
// Playwright's browser types and closes it at the end. The engines must be
// installed (`npx playwright install webkit firefox`, an owner-approved
// install); a missing engine fails the launch, which is the intended signal.
//
// Every spec cited here is partial: this file is the slice-5 share.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, firefox, test, webkit } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const REVIEW_ACTION = 'closeNotEscalated';
const ENGINES = [
  { name: 'webkit', type: webkit },
  { name: 'firefox', type: firefox },
];

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function getData(page, user, url) {
  const res = await page.request.get(`${BASE_URL}${url}`, { headers: apiHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const allows = (record, action) => (record.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

async function reviewable(page, user) {
  for (const row of await getData(page, user, '/api/evaluations?status=submitted&limit=50')) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if (record.status === 'submitted' && allows(record, REVIEW_ACTION)) return record;
  }
  return null;
}

async function reworkedClosed(page, user) {
  for (const row of await getData(page, user, '/api/evaluations?status=closed&limit=50')) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if ((record.reworkHistory ?? []).some((entry) => entry.kind === 'resubmitted') && record.currentVersionNumber >= 2) return record;
  }
  return null;
}

async function goto(page, hash, title, { sheet = false } = {}) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  // A rework form may title itself "Rework of {ID} (version n)", so its visit passes a RegExp.
  await expect(page).toHaveTitle(title instanceof RegExp ? title : `${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  // The side panel is a modal Sheet: while it is open the page behind it, main included, is aria-hidden.
  await expect(page.getByRole('main', { includeHidden: sheet }).getByRole('heading', { level: 1, includeHidden: sheet }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
}

const reviewPanel = (page) => page.getByRole('heading', { level: 2, name: 'Review decision' });

for (const engine of ENGINES) {
  test.describe(`${engine.name} pass: the slice-5 screens`, () => {
    // @spec DATA-BUILD-011, UI-DS-BUILD-016
    test('the QA Lead opens review mode with the context strip, the Versions tab, a version comparison, a recurrence case, the side panel review and the Overview charts, and logs no console error', async () => {
      test.setTimeout(300_000);
      const browser = await engine.type.launch();
      try {
        const { page, user, watch } = await signInAs(browser, 'qa_lead', { viewport: { width: 1440, height: 900 } });
        // The signed-out session check before sign-in answers 401, which WebKit logs; watch the screens only.
        watch.reset();

        const record = await reviewable(page, user);
        expect(record, 'the seed has a submitted evaluation the QA Lead may decide').not.toBeNull();

        // Review mode: the panel, its decision cards and the context strip.
        await goto(page, `#/evaluations/${record.id}`, record.id);
        await expect(reviewPanel(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(page.getByRole('region', { name: /: recent context$/ })).toBeVisible({ timeout: LIVE_TIMEOUT });
        const panel = page.getByRole('main').locator('[data-shortcut-region]').filter({ has: reviewPanel(page) });
        const card = panel.getByRole('radio', { name: /^Return for rework/ });
        await card.click();
        await expect(card).toBeChecked();

        // The Versions tab.
        await goto(page, `#/evaluations/${record.id}?tab=versions`, record.id);
        await expect(page.getByRole('main').getByRole('tab', { name: 'Versions', selected: true })).toBeVisible({ timeout: LIVE_TIMEOUT });

        // The read-mode versions section.
        const closed = await reworkedClosed(page, user);
        expect(closed, 'the seed has a reworked closed record').not.toBeNull();
        await goto(page, `#/evaluations/${closed.id}?compare=1..${closed.currentVersionNumber}`, closed.id);
        await expect(page.locator('#versions')).toContainText('Version 1:', { timeout: LIVE_TIMEOUT });

        // A recurrence case page.
        const [caseRow] = await getData(page, user, '/api/recurrence-cases?limit=1');
        expect(caseRow, 'the seed gives the QA Lead a recurrence case').toBeTruthy();
        // The case page is titled by the case display label "{Care Navigator} · {flag code}" (UI-NAV-ROUTE-013, G180).
        await goto(page, `#/recurrence/${caseRow.id}`, new RegExp(` · ${caseRow.flagCode}( · [A-Z0-9_]+)? · ${PRODUCT}$`));
        await expect(page.locator('#occurrences')).toBeVisible({ timeout: LIVE_TIMEOUT });

        // The pipeline side panel hosting the review panel.
        await goto(page, `#/pipeline?view=board&peek=${record.id}`, 'Pipeline', { sheet: true });
        await expect(page.getByRole('dialog').first().getByRole('heading', { level: 2, name: 'Review decision' })).toBeVisible({ timeout: LIVE_TIMEOUT });
        await page.keyboard.press('Escape');

        // The Overview with the two slice-5 charts.
        await goto(page, '#/insights', 'Overview');
        await expect(page.locator('[data-chart-key="return_reasons"]')).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(page.locator('[data-chart-key="ratings_changed"]')).toBeVisible({ timeout: LIVE_TIMEOUT });
        await page.waitForTimeout(500);

        expect([...watch.consoleErrors], `${engine.name}: console errors`).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    // @spec DATA-BUILD-011, UI-DS-BUILD-016
    test('the QAS opens a returned evaluation of their own in rework score mode and logs no console error', async () => {
      test.setTimeout(180_000);
      const browser = await engine.type.launch();
      try {
        const { page, user, watch } = await signInAs(browser, 'qas', { viewport: { width: 1440, height: 900 } });
        watch.reset();

        const rows = await getData(page, user, '/api/evaluations?status=returned&limit=50');
        const returned = rows.find((row) => row.assignedQasUserId === user.id && !row.deleted)?.id;
        expect(returned, 'the seeded QAS holds a returned evaluation').toBeTruthy();

        await goto(page, `#/evaluations/${returned}`, new RegExp(`${returned}(?!\\d).* · ${PRODUCT}$`));
        await expect(page.locator('[data-page-mode="score"]')).toHaveCount(1, { timeout: LIVE_TIMEOUT });
        await expect(page.locator('#rework-reason')).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toContainText('Rework of');
        await page.waitForTimeout(500);

        expect([...watch.consoleErrors], `${engine.name}: console errors`).toEqual([]);
      } finally {
        await browser.close();
      }
    });
  });
}
