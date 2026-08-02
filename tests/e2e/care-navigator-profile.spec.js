// Browser scenarios for the Care Navigator views against the seeded store on
// port 5174 (sub-slice 3e, area E5): two role sessions side by side, a QA
// Lead and Operational Personnel, open the same Care Navigator profile; the
// QA Lead sees the full profile (program average, Flags and recurrence) and
// the breadcrumb "Care Navigators / {name}" with a parent link, while
// Operational Personnel see the own-evaluations basis line, only the
// evaluations they can see, no program average, no Flags and recurrence
// section and the parent crumb as plain text. The QA Lead reaches the
// profile from a name in the Overview's Care Navigator table, which has no
// rank column; a QAS cannot open the route. No page shows an MRN, and no
// session logs a console error.
//
// Staged under tests/_pending/e2e/; the 3e pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor (decision G26). The scenarios only read, so they leave the store
// as seeded. The Care Navigator is picked at run time through the API: the
// first row of the QA Lead's overview (last_30_days, the Insights default of
// decision G24) whose profile Operational Personnel may open and for whom
// GET /api/evaluations returns them at least one evaluation.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Care Navigator Views), the shell-and-navigation design (Route table row
// careNavigator; Breadcrumb; "This page is not available for your role")
// and the identity-access design (IAM-VIS-009, IAM-VIS-033). The DOM
// contract is the one tests/unit/insights/CareNavigatorProfile.test.jsx
// states: section regions named "Overview", "Evaluations", "Flags and
// recurrence" and "Coaching history"; the rubric table's "Program average"
// column header; the basis line "Based on {n} evaluation(s): assigned to
// you now or closed with your accepted coaching".
//
// Test data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const NOT_PERMITTED = 'This page is not available for your role';
const BASIS = /Based on (\d+) evaluations?: assigned to you now or closed with your accepted coaching/;

test.describe.configure({ mode: 'serial' });

// A query is a POST, which the server accepts only from its own origin (as drill.spec.js sends it).
function apiHeaders(user) {
  return { Origin: BASE_URL, 'X-Groundline-Expected-User': user.id, 'Content-Type': 'application/json' };
}

async function postQuery(session, name, body) {
  return session.page.request.post(`${BASE_URL}/api/reports/queries/${name}`, { headers: apiHeaders(session.user), data: body });
}

/** The IDs of every evaluation of the Care Navigator that `session` can list. */
async function listedIds(session, careNavigatorId) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?careNavigatorId=${encodeURIComponent(careNavigatorId)}&limit=200`, {
    headers: apiHeaders(session.user),
  });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.map((row) => row.id);
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

const main = (page) => page.locator('#main-content');
const region = (page, name) => main(page).getByRole('region', { name, exact: true });

let lead;
let ops;
let target;

test.beforeAll(async ({ browser }) => {
  lead = await signInAs(browser, 'qa_lead');
  ops = await signInAs(browser, 'ops_personnel');

  const overview = await postQuery(lead, 'careNavigatorOverview', { preset: 'last_30_days' });
  expect(overview.status(), await overview.text()).toBe(200);
  const rows = (await overview.json()).data.rows;
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    const res = await postQuery(ops, 'careNavigatorProfile', { careNavigatorId: row.careNavigatorId, preset: 'last_30_days' });
    if (res.status() !== 200) continue;
    const opsIds = await listedIds(ops, row.careNavigatorId);
    if (opsIds.length === 0) continue;
    target = { id: row.careNavigatorId, name: row.name, opsIds, leadIds: await listedIds(lead, row.careNavigatorId) };
    break;
  }
  expect(target, 'a Care Navigator both sessions can open, with an evaluation Operational Personnel can see').toBeDefined();
});

test.afterAll(async () => {
  await lead?.context.close();
  await ops?.context.close();
});

test.beforeEach(() => {
  lead.watch.reset();
  ops.watch.reset();
});

test.afterEach(() => {
  expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
});

// @spec RPT-API-005, RPT-PROFILE-010, RPT-PROFILE-002, RPT-PROFILE-003, RPT-PROFILE-004, RPT-PROFILE-008, RPT-PROFILE-009, UI-NAV-ROUTE-012, UI-NAV-MENU-025
test('a QA Lead opens the full profile titled with the Care Navigator name', async () => {
  const { page } = lead;
  await goToHash(page, `#/care-navigators/${target.id}`);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(target.name, { timeout: LIVE_TIMEOUT });
  await expect(page).toHaveTitle(`${target.name} · Groundline`);

  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs).toHaveText(new RegExp(`^\\s*Care Navigators\\s*/\\s*${target.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`));
  await expect(crumbs.getByRole('link', { name: 'Care Navigators' })).toHaveAttribute('href', '#/care-navigators');

  for (const name of ['Overview', 'Evaluations', 'Flags and recurrence', 'Coaching history']) await expect(region(page, name)).toBeVisible();
  await expect(region(page, 'Overview')).toContainText('Score trend');
  await expect(region(page, 'Overview').getByRole('columnheader', { name: 'Program average' })).toBeVisible();
  await expect(main(page)).not.toContainText(BASIS);
});

// @spec RPT-PROFILE-007, RPT-PROFILE-017
test('the QA Lead profile lists the Care Navigator\'s evaluations and no MRN', async () => {
  const { page } = lead;
  await goToHash(page, `#/care-navigators/${target.id}`);
  const evaluations = region(page, 'Evaluations');
  await expect(evaluations).toContainText(target.leadIds[0], { timeout: LIVE_TIMEOUT });
  for (const id of target.leadIds.slice(0, 10)) await expect(evaluations).toContainText(id);
  await expect(main(page)).not.toContainText(/\bMRN\b/);
});

// @spec RPT-PROFILE-012, RPT-PROFILE-013, RPT-PROFILE-014, RPT-PROFILE-015, RPT-PROFILE-017, IAM-VIS-033, EVAL-VIS-020, MDATA-VIS-010, UI-NAV-MENU-025
test('Operational Personnel open the same profile and see only their visible evaluations, the basis line and no team comparison', async () => {
  const { page } = ops;
  await goToHash(page, `#/care-navigators/${target.id}`);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(target.name, { timeout: LIVE_TIMEOUT });
  await expect(page).toHaveTitle(`${target.name} · Groundline`);

  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs).toContainText('Care Navigators');
  await expect(crumbs).toContainText(target.name);
  await expect(crumbs.getByRole('link', { name: 'Care Navigators' })).toHaveCount(0);

  const basis = main(page).getByText(BASIS);
  await expect(basis).toBeVisible();
  const count = Number(BASIS.exec(await basis.textContent())[1]);
  expect(count).toBe(target.opsIds.length);

  const evaluations = region(page, 'Evaluations');
  for (const id of target.opsIds) await expect(evaluations).toContainText(id);
  const hidden = target.leadIds.filter((id) => !target.opsIds.includes(id));
  for (const id of hidden.slice(0, 10)) await expect(evaluations).not.toContainText(id);

  await expect(region(page, 'Flags and recurrence')).toHaveCount(0);
  await expect(main(page).getByRole('columnheader', { name: 'Program average' })).toHaveCount(0);
  await expect(main(page)).not.toContainText(/\bMRN\b/);
});

// @spec RPT-PROFILE-018, RPT-CNAV-001, RPT-CNAV-016, RPT-CNAV-017, RECUR-UI-022
test('the QA Lead reaches the profile from a name in the Overview table, which has no rank column', async () => {
  const { page } = lead;
  await goToHash(page, '#/insights');
  const table = main(page).getByRole('table').filter({ has: page.getByRole('columnheader', { name: /^Care Navigator/ }) });
  await expect(table).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(table.getByRole('columnheader', { name: /rank|position|tier/i })).toHaveCount(0);
  // The default order is named beside the table, in the table's own container (reporting design,
  // Care Navigator overview: 'Default order is "Needs support first"').
  const overviewTable = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: /^Care Navigator/ }) });
  await expect(main(page).locator('div').filter({ has: overviewTable }).filter({ hasText: 'Needs support first' }).last()).toBeVisible();

  const before = await table.getByRole('row').allTextContents();
  await table.getByRole('columnheader', { name: /^Average score/ }).getByRole('button').click();
  await expect(table.getByRole('columnheader', { name: /^Average score/ })).toHaveAttribute('aria-sort', /ascending|descending/);
  const after = await table.getByRole('row').allTextContents();
  expect(new Set(after)).toEqual(new Set(before));

  const link = table.getByRole('link', { name: target.name, exact: true });
  await expect(link).toHaveAttribute('href', `#/care-navigators/${target.id}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`#/care-navigators/${target.id}$`));
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(target.name, { timeout: LIVE_TIMEOUT });
});

// @spec UI-NAV-ROUTE-012, RPT-PROFILE-016
test('a QAS cannot open a Care Navigator profile', async ({ browser }) => {
  const qas = await signInAs(browser, 'qas');
  // The signed-out session check before sign-in answers 401, which the browser logs.
  qas.watch.reset();
  try {
    await goToHash(qas.page, `#/care-navigators/${target.id}`);
    await expect(main(qas.page)).toContainText(NOT_PERMITTED, { timeout: LIVE_TIMEOUT });
    await expect(main(qas.page)).not.toContainText(target.name);
    const res = await postQuery(qas, 'careNavigatorProfile', { careNavigatorId: target.id, preset: 'last_30_days' });
    expect(res.status()).toBe(403);
    expect(qas.watch.consoleErrors).toEqual([]);
  } finally {
    await qas.context.close();
  }
});
