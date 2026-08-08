// Slice-10b axe checks in Chromium against the seeded store on port 5174
// (build slice 10, sub-slice 10b, area B14): axe with the WCAG 2.2 AA tags,
// in both themes, on the screens crawl-slice10b.spec.js visits:
//
//   - Administrator: Users, the user page (the Administrator's own record),
//     Audit history, System health and the print view of a closed
//     evaluation, at 1280 and 1024 px; plus the New user Sheet opened
//     without acting (Escape closes it, nothing is created);
//   - every other role: the print view of a record that role reads, and the
//     capability-denied state on #/users, #/users/:id, #/audit and
//     #/admin/health, at 1280 px;
//   - signed out: the set-password page with a live setup link of a fixture
//     user (helpers/admin-users.js) and the sign-in screen.
//
// UI-DS-A11Y-001 is cited partially: this file is the slice-10b share of a
// per-slice rule; the cross-page UI-DS rules stay with slice 11 (G148).
//
// Route titles follow the route table; locators the administration design
// (G222, 10b pre-flight) may name differently are marked "pre-flight: name".
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place. Test data only: the accounts are
// the fictional ones in START-HERE.txt.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { createFixtureUser, setupLinkFor } from './helpers/admin-users.js';
import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1280, height: 800 };
const MEDIUM = { width: 1024, height: 768 };
const DENIED = 'This page is not available for your role';
const OTHER_ROLES = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director'];

const heading2 = (name) => (p) => p.getByRole('main').getByRole('heading', { level: 2, name: new RegExp(`^${name}`) });
// pre-flight: name (the users table, the user page's field list and the New user action, G222)
const mainTable = (p) => p.getByRole('main').getByRole('table');
const userFields = (p) => p.getByRole('main').locator('dl');
const newUserButton = (p) => p.getByRole('main').getByRole('button', { name: 'New user', exact: true });
const backLink = (id) => (p) => p.getByRole('link', { name: `Back to ${id}` });

function printScreen(id) {
  return { hash: `#/evaluations/${id}/print`, title: `${id} print view`, ready: [backLink(id)] };
}

function adminScreens(admin, printId) {
  return [
    { hash: '#/users', title: 'Users', ready: [mainTable] },
    { hash: `#/users/${admin.user.id}`, title: admin.user.name, ready: [userFields] },
    { hash: '#/audit', title: 'Audit history', ready: [mainTable] },
    { hash: '#/admin/health', title: 'System health', ready: [heading2('Jobs')] },
    printScreen(printId),
  ];
}

function denied(session) {
  return [
    { hash: '#/users', title: 'Users' },
    { hash: `#/users/${session.user.id}`, title: session.user.id },
    { hash: '#/audit', title: 'Audit history' },
    { hash: '#/admin/health', title: 'System health' },
  ].map((route) => ({ ...route, denied: true }));
}

async function applyTheme(page, theme) {
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
}

async function openRoute(page, { hash, title, viewport, ready = [] }) {
  await page.setViewportSize(viewport);
  // The same hash twice in a row (one screen at two widths) fires no hashchange, so reload instead.
  if ((await page.evaluate(() => window.location.hash)) === hash) await page.reload();
  else
    await page.evaluate((h) => {
      window.location.hash = h;
    }, hash);
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  for (const locate of ready) await expect(locate(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

async function axeViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

/** Run axe on every screen at every width in both themes. */
async function audit(page, role, screens, widths) {
  for (const theme of THEMES) {
    for (const screen of screens) {
      for (const viewport of widths) {
        await closeOverlays(page);
        await openRoute(page, { ...screen, viewport });
        await applyTheme(page, theme);
        if (screen.denied) await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(DENIED);
        expect.soft(await axeViolations(page), `${role}/${theme}/${viewport.width}px ${screen.hash}: WCAG 2.2 AA violations`).toEqual([]);
      }
    }
  }
}

async function printableId(session) {
  for (const query of ['status=closed&limit=1', 'limit=1']) {
    const res = await session.page.request.get(`${BASE_URL}/api/evaluations?${query}`, { headers: { 'X-Groundline-Expected-User': session.user.id } });
    expect(res.status()).toBe(200);
    const [row] = (await res.json()).data;
    if (row) return row.id;
  }
  throw new Error(`No evaluation the ${session.account.role} may read; reseed the e2e store.`);
}

test.describe('slice-10b axe', () => {
  // @spec UI-DS-A11Y-001
  test('Administrator: Users, the user page, Audit history, System health and the print view at 1280 and 1024 px pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(360_000);
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    try {
      await audit(admin.page, 'administrator', adminScreens(admin, await printableId(admin)), [WIDE, MEDIUM]);
    } finally {
      await admin.context.close();
    }
  });

  // @spec UI-DS-A11Y-001
  test('Administrator: the New user Sheet passes axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    const writes = [];
    admin.page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/users') writes.push(request.url());
    });
    try {
      for (const theme of THEMES) {
        await closeOverlays(admin.page);
        await openRoute(admin.page, { hash: '#/users', title: 'Users', viewport: WIDE, ready: [newUserButton] });
        await applyTheme(admin.page, theme);
        await newUserButton(admin.page).click();
        const sheet = admin.page.getByRole('dialog').last();
        await expect(sheet).toBeVisible({ timeout: LIVE_TIMEOUT });
        await admin.page.waitForTimeout(300);
        expect.soft(await axeViolations(admin.page), `administrator/${theme} New user Sheet: WCAG 2.2 AA violations`).toEqual([]);
        await admin.page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
      }
      expect(writes, 'nothing was created').toEqual([]);
    } finally {
      await admin.context.close();
    }
  });

  for (const role of OTHER_ROLES) {
    // @spec UI-DS-A11Y-001
    test(`${role}: the print view and the capability-denied state on the administration routes pass axe with the WCAG 2.2 AA tags in both themes`, async ({ browser }) => {
      test.setTimeout(240_000);
      const session = await signInAs(browser, role, { viewport: WIDE });
      try {
        await audit(session.page, role, [printScreen(await printableId(session)), ...denied(session)], [WIDE]);
      } finally {
        await session.context.close();
      }
    });
  }

  // @irreversible: it creates a fixture user for a live setup link, which stays in the shared user list, so it runs in chromium-last (DATA-SEAM-021).
  // @spec UI-DS-A11Y-001
  test('signed out: the set-password page and the sign-in screen pass axe with the WCAG 2.2 AA tags in both themes', { tag: '@irreversible' }, async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    const context = await browser.newContext({ baseURL: BASE_URL, viewport: WIDE });
    const page = await context.newPage();
    try {
      const fixture = await createFixtureUser(admin.page, { role: 'qas', programCodes: ['HAVEN'] });
      const { hash } = await setupLinkFor(admin.page, fixture.id);
      await page.goto(`/${hash}`);
      await expect(page).toHaveTitle(`Set password · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
      await expect(page.getByText(fixture.name)).toBeVisible({ timeout: LIVE_TIMEOUT });
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        expect.soft(await axeViolations(page), `signed out/${theme} #/set-password: WCAG 2.2 AA violations`).toEqual([]);
      }
      await page.evaluate(() => {
        window.location.hash = '#/sign-in';
      });
      await expect(page).toHaveTitle(`Sign in · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
      await expect(page.getByLabel('Work email', { exact: true })).toBeVisible();
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        expect.soft(await axeViolations(page), `signed out/${theme} #/sign-in: WCAG 2.2 AA violations`).toEqual([]);
      }
    } finally {
      await context.close();
      await admin.context.close();
    }
  });
});
