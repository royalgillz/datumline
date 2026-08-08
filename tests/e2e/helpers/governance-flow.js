// Shared steps of the slice-9 two-role governance flows against the seeded
// store on port 5174 (build slice 9, area A10; decision G217 in
// docs/research/slice9/decisions-9.md). Used by
// tests/e2e/governance-config-flow.spec.js,
// tests/e2e/governance-categories-flow.spec.js and the slice-9 crawl and
// accessibility specs (area A11).
//
//   ANCHOR_ISO, PROGRAM_CODE     the frozen server clock (GL_CLOCK_FROZEN_ISO in
//                                playwright.config.js) and the seeded program.
//   SHOTS_DIR                    docs/research/slice9/screens/9/after.
//   apiHeaders(user, extra)      Origin, JSON and X-Groundline-Expected-User.
//   listAll(page, path, query)   every record of a standard list read, through
//                                the page's session, following nextCursor.
//   seededGovernanceIds(page)    { scrPending, scrHoliday, bcsTraining } read
//                                through the API by a governance.read session:
//                                the seeded pending SLA configuration request
//                                (sla_config, the QA Lead review allowances
//                                patch, status pending_approval: the seed also
//                                holds an older rejected request with the same
//                                high and meets_standard values), the seeded calendar holiday request
//                                ("Company closure day") and the seeded change
//                                set that created "Training Day".
//   farHolidayDate(calendar, { minDays, nth })  a working day of `calendar`
//                                at least `minDays` (default 300) days after
//                                the anchor, not already a holiday: the
//                                `nth` (default 0) such day. A holiday that far
//                                out moves no seeded or test deadline.
//   detailHash(id)               the governance detail route of an SCR- or
//                                BCS- ID.
//   openDecideItem(page, id)     opens My Work, clicks the row naming `id`
//                                (Decide or Awaiting decision) and waits for
//                                its detail page.
//   bell(page), unreadCountOf(page), openNotice(page, text)  the bell; the
//                                notice whose row contains `text` is clicked
//                                in the bell, or in the notification center
//                                when the bell's latest items do not hold it.
//   shot(page, name)             a full-page screenshot into SHOTS_DIR.
//
// Final location: tests/e2e/helpers/governance-flow.js (imports below are
// relative to that location).
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect } from '@playwright/test';

import { REPO_ROOT } from './dev-a11y-style.js';

export const BASE_URL = 'http://localhost:5174';
export const ANCHOR_ISO = '2026-10-08T16:00:00.000Z';
export const PROGRAM_CODE = 'HAVEN';
export const LIVE_TIMEOUT = 30000;
export const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice9', 'screens', '9', 'after');

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

async function userOf(page) {
  const res = await page.request.get(`${BASE_URL}/api/auth/me`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.user;
}

/** Every record of GET `listPath` with `query`, following `meta.nextCursor`. */
export async function listAll(page, listPath, query = {}) {
  const user = await userOf(page);
  const out = [];
  let cursor = null;
  for (let guard = 0; guard < 50; guard += 1) {
    const params = new URLSearchParams(query);
    if (cursor) params.set('cursor', cursor);
    const res = await page.request.get(`${BASE_URL}${listPath}?${params}`, { headers: apiHeaders(user) });
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    out.push(...body.data);
    cursor = body.meta?.nextCursor ?? null;
    if (!cursor) return out;
  }
  throw new Error(`${listPath} did not finish paging`);
}

/** The seeded governance record IDs (DATA-SEED-047, 048; scripts/seed/plan.js). */
export async function seededGovernanceIds(page) {
  const requests = await listAll(page, '/api/sla-configuration-requests', { programCode: PROGRAM_CODE });
  const changeSets = await listAll(page, '/api/breach-category-change-sets', { programCode: PROGRAM_CODE });
  const byAge = (a, b) => String(a.createdAtIso).localeCompare(String(b.createdAtIso));

  const scrPending = requests
    .filter((r) => r.subject === 'sla_config' && !r.direct && r.status === 'pending_approval')
    .filter((r) => r.proposedValue?.allowancesBusinessHours?.qa_lead_review?.high === 9 && r.proposedValue?.allowancesBusinessHours?.qa_lead_review?.meets_standard === 18)
    .sort(byAge)[0];
  const scrHoliday = requests
    .filter((r) => r.subject === 'calendar' && !r.direct)
    .filter((r) => (r.proposedValue?.holidays ?? []).some((h) => h.label === 'Company closure day'))
    .sort(byAge)[0];
  const bcsTraining = changeSets
    .filter((s) => (s.operations ?? []).some((op) => op.op === 'create' && op.label === 'Training Day'))
    .sort(byAge)[0];

  expect(scrPending, 'the seeded scr-pending request').toBeTruthy();
  expect(scrHoliday, 'the seeded scr-holiday request').toBeTruthy();
  expect(bcsTraining, 'the seeded bcs-training change set').toBeTruthy();
  return { scrPending: scrPending.id, scrHoliday: scrHoliday.id, bcsTraining: bcsTraining.id };
}

/** "YYYY-MM-DD" `days` after the anchor date (UTC calendar arithmetic). */
export function anchorDatePlus(days) {
  const d = new Date(`${ANCHOR_ISO.slice(0, 10)}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The `nth` working day of `calendar`, at least `minDays` after the anchor, that is not a holiday yet. */
export function farHolidayDate(calendar, { minDays = 300, nth = 0 } = {}) {
  const taken = new Set((calendar.holidays ?? []).map((h) => h.holidayDate));
  const working = new Set(calendar.workingDays ?? ['mon', 'tue', 'wed', 'thu', 'fri']);
  let found = -1;
  for (let days = minDays; days < minDays + 60; days += 1) {
    const date = anchorDatePlus(days);
    const weekday = WEEKDAYS[new Date(`${date}T12:00:00.000Z`).getUTCDay()];
    if (!working.has(weekday) || taken.has(date)) continue;
    found += 1;
    if (found === nth) return date;
  }
  throw new Error(`No free working day ${minDays} days after the anchor`);
}

/** The detail route of a governance record ID. */
export function detailHash(id) {
  if (id.startsWith('SCR-')) return `#/governance/sla-configuration-requests/${id}`;
  if (id.startsWith('BCS-')) return `#/governance/breach-category-change-sets/${id}`;
  throw new Error(`Not a governance record ID: ${id}`);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A URL matcher for the detail page of `id`. */
export function detailUrl(id) {
  return new RegExp(`${escapeRegExp(detailHash(id))}$`);
}

/** Open the Waiting on others group of My Work when it is shown collapsed. */
async function expandWaiting(page) {
  const toggle = page.locator('#main-content h2').filter({ hasText: /^\s*Waiting on others/i }).getByRole('button');
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click();
}

/** The My Work row (an `li` with one link) naming `id`. */
export function myWorkRow(page, id) {
  return page.locator('#main-content li').filter({ hasText: id }).filter({ has: page.locator('a[href]') }).last();
}

/** Open My Work, click the row naming `id` and wait for the governance detail page. */
export async function openDecideItem(page, id) {
  if (!/#\/work$/.test(page.url())) {
    await page.evaluate(() => {
      window.location.hash = '#/work';
    });
  }
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expandWaiting(page);
  const row = myWorkRow(page, id);
  await expect(row, `the My Work row of ${id}`).toBeVisible({ timeout: LIVE_TIMEOUT });
  await row.locator('a[href]').first().click();
  await expect(page).toHaveURL(detailUrl(id), { timeout: LIVE_TIMEOUT });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
}

export function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

/** The unread count in the bell's accessible name "Notifications, {n} unread" (0 when no count is named). */
export async function unreadCountOf(page) {
  const name = (await bell(page).getAttribute('aria-label')) ?? (await bell(page).textContent()) ?? '';
  const match = /^Notifications, (\d+) unread$/.exec(name.trim());
  return match ? Number(match[1]) : 0;
}

/**
 * Click the notice whose row contains `text` (and `also`, when given): in
 * the bell first, else in the notification center (#/notifications).
 */
export async function openNotice(page, text, { also } = {}) {
  await bell(page).click();
  let rows = page.getByRole('dialog').locator('li').filter({ hasText: text });
  if (also) rows = rows.filter({ hasText: also });
  await page.waitForTimeout(500);
  if ((await rows.count()) === 0) {
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.location.hash = '#/notifications';
    });
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
    rows = page.locator('#main-content li').filter({ hasText: text });
    if (also) rows = rows.filter({ hasText: also });
  }
  const row = rows.first();
  await expect(row, `a notice naming ${text}`).toBeVisible({ timeout: LIVE_TIMEOUT });
  await row.locator('a[href]').first().click();
}

/** A full-page screenshot into SHOTS_DIR. */
export async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true });
}
