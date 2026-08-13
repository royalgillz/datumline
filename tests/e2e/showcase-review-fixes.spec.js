// Browser checks of the showcase review fixes that jsdom cannot paint or lay out (showcase WCAG
// 2.2 AA review A1 to A10; work-queues design, Card and Export dialog; design-system design,
// Page header behaviour and ChartArea; shell-and-navigation design, Sign-in Screen; reporting
// design, SLA compliance "Table on a phone"). Against the seeded store on port 5174.
//
// Reads only, plus validation-only submits that the server refuses before writing: every test
// leaves the store as it found it. Test data only: the fictional accounts of START-HERE.txt.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const LOAD_TIMEOUT = 30000;
const PHONE = Object.freeze({ width: 320, height: 800 });

async function go(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page.locator('#main-content h1').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
}

async function apiData(page, user, path) {
  const res = await page.request.get(path, { headers: { 'X-Groundline-Expected-User': user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const pageWidth = (page) => page.evaluate(() => document.documentElement.scrollWidth);

// @spec UI-WORK-CARD-012
test('a keyboard-focused pipeline card paints its focus ring', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'qa_lead', { path: '#/pipeline' });
  // The signed-out session check before sign-in answers 401, which the browser logs.
  watch.reset();
  try {
    await expect(page.locator('[data-slot="board-card"]').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
    await page.getByRole('radio', { name: 'Table' }).focus();
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      if (await page.evaluate(() => document.activeElement?.dataset?.slot === 'board-card')) break;
    }
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      return { slot: el.dataset.slot, focusVisible: el.matches(':focus-visible'), shadow: getComputedStyle(el).boxShadow };
    });
    expect(focused.slot).toBe('board-card');
    expect(focused.focusVisible).toBe(true);
    expect(focused.shadow).not.toBe('none');
    const link = page.locator('[data-slot="board-card"]').first().locator('xpath=..').locator(':scope > a');
    expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(24);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-WORK-EXPORT-015
test('Escape on the Export CSV dialog returns focus to its button', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'qa_lead', { path: '#/evaluations' });
  // The signed-out session check before sign-in answers 401, which the browser logs.
  watch.reset();
  try {
    const button = page.getByRole('button', { name: 'Export CSV' });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-DS-CHART-035
test('no Insights chart is an unnamed application Tab stop', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'program_director', { path: '#/insights' });
  // The signed-out session check before sign-in answers 401, which the browser logs.
  watch.reset();
  try {
    await expect(page.locator('svg.recharts-surface').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
    expect(await page.locator('svg[role="application"]').count()).toBe(0);
    expect(await page.locator('svg.recharts-surface[tabindex]').count()).toBe(0);
    const hidden = await page.locator('svg.recharts-surface').evaluateAll((svgs) => svgs.every((svg) => svg.getAttribute('aria-hidden') === 'true'));
    expect(hidden).toBe(true);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-NAV-SIGNIN-024
test('an empty sign-in names each field and sends nothing', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    const logins = [];
    page.on('request', (r) => r.url().includes('/api/auth/login') && logins.push(r.url()));
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const email = page.getByLabel('Work email', { exact: true });
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(email).toBeFocused();
    await expect(page.getByText('Enter your work email.')).toBeVisible();
    await expect(page.getByText('Enter your password.')).toBeVisible();
    expect(logins).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-DS-PAGE-017, UI-DS-A11Y-005, RPT-COMPLY-017
test('the user page, a recurrence case, an evaluation page, the builder and SLA compliance reflow at 320 px', async ({ browser }) => {
  test.setTimeout(240_000);
  const admin = await signInAs(browser, 'administrator', { viewport: PHONE });
  try {
    const users = await apiData(admin.page, admin.user, '/api/users');
    const qas = users.find((u) => u.role === 'qas');
    await go(admin.page, `#/users/${qas.id}`);
    expect(await pageWidth(admin.page), 'user page').toBeLessThanOrEqual(320);
    await go(admin.page, '#/reports/builder');
    expect(await pageWidth(admin.page), 'report builder').toBeLessThanOrEqual(320);
  } finally {
    await admin.context.close();
  }
  const lead = await signInAs(browser, 'qa_lead', { viewport: PHONE });
  try {
    const cases = await apiData(lead.page, lead.user, '/api/recurrence-cases?status=open');
    await go(lead.page, `#/recurrence/${cases[0].id}`);
    expect(await pageWidth(lead.page), 'recurrence case').toBeLessThanOrEqual(320);
    await go(lead.page, '#/sla/compliance');
    await expect(lead.page.locator('ul[aria-label="SLA attempts"]')).toBeVisible({ timeout: LOAD_TIMEOUT });
    expect(await pageWidth(lead.page), 'SLA compliance').toBeLessThanOrEqual(320);
  } finally {
    await lead.context.close();
  }
  const ops = await signInAs(browser, 'ops_lead', { viewport: PHONE });
  try {
    const assigned = await apiData(ops.page, ops.user, '/api/evaluations?status=assigned_ops');
    await go(ops.page, `#/evaluations/${assigned[0].id}`);
    expect(await pageWidth(ops.page), 'evaluation page').toBeLessThanOrEqual(320);
  } finally {
    await ops.context.close();
  }
});
