// Browser scenarios for the notification bell and center against the seeded
// store on port 5174 (sub-slice 3b, area B7), with two role sessions: the QAS
// submits the seeded High draft through the API, the QA Lead's bell count
// rises live and the new item opens the evaluation route; the center groups
// the QA Lead's notifications by day; Mark all read empties the count. Every
// role's top bar carries the bell and no sidebar item leads to notifications.
//
// Staged under tests/_pending/e2e/; the 3b pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z (decision G26), so the seeded QAS draft of the
// "open-draft-b" story (High band, full content, its qas_submission deadline
// 2026-10-08T21:40Z still ahead) can be submitted without a breach
// explanation. In the seeded store (seed 20261008, plan version 1) that draft
// is EV-1150. The submission notifies the HAVEN QA Lead
// (`evaluation_submitted`, action, focus `decision`).
//
// These scenarios change the shared store (one submission, the QA Lead's
// notifications marked read), so they run in order in one worker and the
// store is reseeded by the next Playwright webServer start.
//
// `signInAs(browser, roleKey)` (tests/e2e/helpers/sessions.js, area B2)
// returns `{ context, page, ... }`: a page in its own browser context, signed in with the START-HERE.txt
// account of that role and showing My Work.
//
// Expected behavior comes from the shell-and-navigation design (Notification
// Bell and Center), the notifications design (Read API, live delivery, Deep
// Links, the Slices row 3 Playwright scope) and decision G55 (Mark all read
// toast). Test data only.
import { expect, test } from '@playwright/test';

import { watchPage } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const BASE_URL = 'http://localhost:5174';
const HIGH_DRAFT_ID = 'EV-1150';
const LIVE_TIMEOUT = 30000;

test.describe.configure({ mode: 'serial' });

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

/** The unread count in the bell's accessible name "Notifications, {n} unread". */
async function unreadCountOf(page) {
  const name = (await bell(page).getAttribute('aria-label')) ?? (await bell(page).textContent()) ?? '';
  const match = /^Notifications, (\d+) unread$/.exec(name.trim());
  return match ? Number(match[1]) : null;
}

/** The signed-in user's ID, read through the page's session. */
async function sessionUserId(page) {
  const res = await page.request.get(`${BASE_URL}/api/auth/me`);
  expect(res.status()).toBe(200);
  return (await res.json()).data.user.id;
}

async function closeAll(pages) {
  for (const page of pages) await page.context().close();
}

// @spec UI-NAV-BELL-001, UI-NAV-MENU-003
test('every role has the bell in the top bar and no Notifications item in the sidebar', async ({ browser }) => {
  for (const role of ROLE_KEYS) {
    const { page } = await signInAs(browser, role);
    const watch = watchPage(page);
    try {
      await expect(bell(page), `${role} sees the bell`).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
      const primary = page.getByRole('navigation', { name: 'Primary' });
      await expect(primary.getByText('Notifications', { exact: true })).toHaveCount(0);
      await expect(primary.locator('a[href="#/notifications"]')).toHaveCount(0);
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await closeAll([page]);
    }
  }
});

// @spec UI-NAV-NLIVE-001, NOTIF-LIVE-006, NOTIF-LINK-008, UI-NAV-OPEN-002, UI-NAV-OPEN-004
test('the QA Lead bell rises live when the QAS submits a High draft, and the new item opens the evaluation', async ({ browser }) => {
  const { page: lead } = await signInAs(browser, 'qa_lead');
  const { page: qas } = await signInAs(browser, 'qas');
  const watch = watchPage(lead);
  try {
    await expect(bell(lead)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
    const before = await unreadCountOf(lead);
    expect(before).not.toBeNull();

    const qasId = await sessionUserId(qas);
    const read = await qas.request.get(`${BASE_URL}/api/evaluations/${HIGH_DRAFT_ID}`, { headers: { 'X-Groundline-Expected-User': qasId } });
    expect(read.status(), `${HIGH_DRAFT_ID} is readable by the QAS`).toBe(200);
    const draft = (await read.json()).data;
    expect(draft.status, `${HIGH_DRAFT_ID} is still the seeded draft; reseed the e2e store (restart the Playwright webServer)`).toBe('draft');

    // A never-submitted draft is submitted with the configuration revision the
    // form scores against (evaluation-workflow design, Actions: submit; MDATA's
    // draftConfig query).
    const config = await qas.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, {
      headers: { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': qasId },
      data: { programCode: draft.programCode },
    });
    expect(config.status(), await config.text()).toBe(200);
    const { configRevision } = (await config.json()).data;

    const submit = await qas.request.post(`${BASE_URL}/api/evaluations/${HIGH_DRAFT_ID}/actions/submit`, {
      headers: {
        Origin: BASE_URL,
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        'X-Groundline-Expected-User': qasId,
      },
      data: { baseVersion: draft.version, configRevision },
    });
    expect(submit.status(), await submit.text()).toBeLessThan(300);

    await expect.poll(() => unreadCountOf(lead), { timeout: LIVE_TIMEOUT }).toBe(before + 1);

    await bell(lead).click();
    const popover = lead.getByRole('dialog');
    const item = popover.locator('li').filter({ hasText: HIGH_DRAFT_ID }).first();
    await expect(item).toBeVisible();
    await item.locator('a[href]').first().click();

    await expect(lead).toHaveURL(new RegExp(`#/evaluations/${HIGH_DRAFT_ID}(\\?focus=decision)?$`), { timeout: LIVE_TIMEOUT });
    await expect.poll(() => unreadCountOf(lead), { timeout: LIVE_TIMEOUT }).toBe(before);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([lead, qas]);
  }
});

// @spec UI-NAV-ROUTE-027, UI-NAV-CENTER-001, UI-NAV-CENTER-004
test('the notification center lists the QA Lead notifications grouped by day', async ({ browser }) => {
  const { page: lead } = await signInAs(browser, 'qa_lead');
  const watch = watchPage(lead);
  try {
    await lead.goto('/#/notifications');
    await expect(lead.getByRole('heading', { level: 1 })).toHaveText('Notifications', { timeout: LIVE_TIMEOUT });
    await expect(lead).toHaveTitle(/Notifications/);
    const main = lead.locator('#main-content');
    await expect(main.locator('li').first()).toBeVisible({ timeout: LIVE_TIMEOUT });

    const dayHeadings = main.locator('section h2, section h3, [role="group"] h2, [role="region"] h2');
    await expect.poll(() => dayHeadings.count(), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(1);
    const texts = await dayHeadings.allTextContents();
    expect(new Set(texts).size, 'each day appears once').toBe(texts.length);
    await expect(main.getByRole('button', { name: 'Load more' })).toBeVisible();
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([lead]);
  }
});

// @spec UI-NAV-BELL-013, UI-DS-FEED-003
test('Mark all read empties the QA Lead count and confirms it with a toast', async ({ browser }) => {
  const { page: lead } = await signInAs(browser, 'qa_lead');
  const watch = watchPage(lead);
  try {
    await expect(bell(lead)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
    expect(await unreadCountOf(lead)).toBeGreaterThan(0);

    await bell(lead).click();
    await lead.getByRole('dialog').getByRole('button', { name: 'Mark all read' }).click();

    await expect(bell(lead)).toHaveAccessibleName('Notifications, 0 unread', { timeout: LIVE_TIMEOUT });
    await expect(lead.locator('[role="status"] .text-status-success-fg').first()).toBeVisible();
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([lead]);
  }
});
