// Browser scenarios for the pipeline side panel against the seeded store on
// port 5174 (sub-slice 3d, area D3): the Sheet is 480 px wide at desktop
// width and full screen below 768 px, `peek` is mirrored in the URL and
// reopens the panel on load, the header carries the ID link and "Open full
// record", Escape returns focus to the card, an unknown `peek` shows the
// record guard message, the Program Director's panel is read-only, and, with
// two role sessions, the QA Lead keeps a peek open while a QAS change arrives
// and sees the "changed by" notice.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed anchor.
// The QAS change is an `update` (a working-copy save) of one of the QAS's own
// returned records or drafts, picked at run time from the QAS's list by its
// `allowedActions`; EV-1150 is left alone because
// tests/e2e/notifications.spec.js submits it. The save changes the store, so
// the scenarios run in order in one worker and the store is reseeded by the
// next Playwright webServer start.
//
// Expected behavior comes from the work-queues design (Evaluation Pipeline
// Board: Card, Side panel, Keyboard), the evaluation workflow design
// (POST /api/evaluations/:id/actions/update with `{ baseVersion, content }`)
// and the shell-and-navigation design (record guard message; "{actor} changed
// this evaluation at {time}."). Test data only.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const GUARD_MESSAGE = 'This record is not available to you';
const LIVE_TIMEOUT = 30000;
const EVALUATION_ID = /EV-\d+/;
const NOTIFICATIONS_DRAFT_ID = 'EV-1150';

test.describe.configure({ mode: 'serial' });

function panel(page) {
  return page.getByRole('dialog');
}

/** The first card on the board: the first button of the first list item in main that names an evaluation. */
function firstCard(page) {
  return page.getByRole('main').getByRole('listitem').filter({ hasText: EVALUATION_ID }).first().getByRole('button').first();
}

function peekOf(page) {
  const hash = new URL(page.url()).hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '').get('peek');
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function apiHeaders(user, extra = {}) {
  return { 'X-Groundline-Expected-User': user.id, ...extra };
}

/** The IDs of the evaluations `session` can read with the given status filter. */
async function listIds(session, status) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?status=${status}&limit=50`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** Wait until the open panel's box is `width` by `height` at the right edge of a `viewportWidth` page. */
async function expectPanelBox(page, { width, height, viewportWidth }) {
  await expect
    .poll(
      async () => {
        const box = await panel(page).boundingBox();
        return box && { width: Math.round(box.width), right: Math.round(box.x + box.width), height: height === undefined ? undefined : Math.round(box.height) };
      },
      { timeout: LIVE_TIMEOUT },
    )
    .toEqual({ width, right: viewportWidth, height });
}

// @spec UI-WORK-PANEL-001, UI-WORK-PANEL-003, UI-WORK-PANEL-004, UI-WORK-PANEL-005, UI-WORK-PANEL-019
test('the QA Lead opens a card in a 480 px panel mirrored as peek, Escape returns focus to the card, and the peek URL reopens it', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
    watch.reset();
    await goToHash(page, '#/pipeline');
    const card = firstCard(page);
    await expect(card).toBeVisible({ timeout: LIVE_TIMEOUT });
    const id = EVALUATION_ID.exec((await card.textContent()) ?? '')[0];

    await card.click();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page)).toContainText(id);
    await expect.poll(() => peekOf(page)).toBe(id);
    await expectPanelBox(page, { width: 480, viewportWidth: 1280 });

    const idLink = panel(page).getByRole('link', { name: id, exact: true }).first();
    await expect(idLink).toHaveAttribute('href', `#/evaluations/${id}`);
    await expect(panel(page).getByRole('link', { name: 'Open full record' })).toHaveAttribute('href', `#/evaluations/${id}`);
    await expect(panel(page).locator('[data-slot="sla-chip"]').first()).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(card).toBeFocused();
    await expect.poll(() => peekOf(page)).toBeNull();

    await goToHash(page, `#/pipeline?peek=${id}`);
    await page.reload();
    await expect(panel(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel(page)).toContainText(id);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-WORK-PANEL-002, UI-WORK-PANEL-005, UI-WORK-PANEL-006
test('below 768 px the Program Director sees the panel full screen and read-only', async ({ browser }) => {
  const director = await signInAs(browser, 'program_director', { viewport: { width: 390, height: 844 } });
  const { page, watch } = director;
  try {
    // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
    watch.reset();
    const rows = await listIds(director, 'assigned_ops,coaching_delivered,submitted');
    expect(rows.length, 'the seeded store has evaluations the Program Director can read').toBeGreaterThan(0);
    const id = rows[0].id;

    await goToHash(page, `#/pipeline?peek=${id}`);
    await expect(panel(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel(page)).toContainText(id);
    await expectPanelBox(page, { width: 390, height: 844, viewportWidth: 390 });

    await expect(panel(page).getByRole('link', { name: 'Open full record' })).toHaveAttribute('href', `#/evaluations/${id}`);
    await expect(panel(page)).toContainText(rows[0].careNavigatorNameSnapshot);
    await expect(panel(page).getByRole('button', { name: /More actions/i })).toHaveCount(0);
    await expect(panel(page).getByRole('textbox')).toHaveCount(0);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await director.context.close();
  }
});

// @spec UI-WORK-PANEL-013
test('a peek ID that is not found shows the record guard message with Close inside the panel', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
    watch.reset();
    await goToHash(page, '#/pipeline?peek=EV-999999');
    await expect(panel(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel(page)).toContainText(GUARD_MESSAGE);

    await panel(page).getByRole('button', { name: 'Close' }).first().click();
    await expect(panel(page)).toHaveCount(0);
    // The browser itself logs the expected 404 of the record read; nothing else may reach the console.
    expect(watch.consoleErrors.filter((m) => !/Failed to load resource: the server responded with a status of 404/.test(m))).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-WORK-PANEL-018
test('the QA Lead keeps a peek open while the QAS saves the record and sees the changed-by notice', async ({ browser }) => {
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead');
  try {
    // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
    lead.watch.reset();
    const own = await listIds(qas, 'returned,draft');
    const target = own
      .filter((row) => row.id !== NOTIFICATIONS_DRAFT_ID && (row.allowedActions ?? []).includes('update'))
      .sort((a, b) => (a.status === 'returned' ? 0 : 1) - (b.status === 'returned' ? 0 : 1))[0];
    expect(target, 'the seeded QAS has a returned record or draft it can save').toBeDefined();

    await goToHash(lead.page, `#/pipeline?peek=${target.id}`);
    await expect(panel(lead.page)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel(lead.page)).toContainText(target.id);
    await expect(panel(lead.page)).not.toContainText(/changed this evaluation at/);

    const read = await qas.page.request.get(`${BASE_URL}/api/evaluations/${target.id}`, { headers: apiHeaders(qas.user) });
    expect(read.status()).toBe(200);
    const record = (await read.json()).data;
    const save = await qas.page.request.post(`${BASE_URL}/api/evaluations/${target.id}/actions/update`, {
      headers: apiHeaders(qas.user, { Origin: BASE_URL, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }),
      data: { baseVersion: record.version, content: { overallComment: 'Side panel scenario: overall comment saved by the QAS.' } },
    });
    expect(save.status(), await save.text()).toBeLessThan(300);

    await expect(panel(lead.page)).toContainText(new RegExp(`${qas.user.name} changed this evaluation at`), { timeout: LIVE_TIMEOUT });
    await expect(panel(lead.page)).toContainText(target.id);
    expect(lead.watch.consoleErrors).toEqual([]);
  } finally {
    await lead.context.close();
    await qas.context.close();
  }
});
