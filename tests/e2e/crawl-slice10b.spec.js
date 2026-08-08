// The slice-10b crawl in Chromium against the seeded store on port 5174
// (build slice 10, sub-slice 10b, area B14; decisions G222, G228 and G250 in
// docs/research/slice10/decisions-10.md). Sub-slice 10b registers the user
// list #/users, the user page #/users/:id, audit history #/audit, System
// health #/admin/health, the evaluation print view #/evaluations/:id/print
// and the public set-password page #/set-password (G228). The crawl visits
// them in both themes, signed in through the real sign-in screen
// (helpers/sessions.js):
//
//   - Administrator: every screen above at 1280 and 1024 px (the widths of
//     the pre-flight before-screenshots), the user page on the
//     Administrator's own record and the print view on a closed evaluation;
//   - every other role: the print view of a record that role reads
//     (`evaluation.read` is every role's) at 1280 px, and the
//     capability-denied state on #/users, #/users/:id, #/audit and
//     #/admin/health (`users.manage`, `audit.read.all` and `system.health`
//     are the Administrator's only);
//   - every role: #/sign-in while signed in replace-navigates to #/work, so
//     Back returns to the page before it and never to #/sign-in (G228);
//   - signed out: #/set-password?token= with a live setup link of a fixture
//     user (helpers/admin-users.js) renders the set-password page standalone,
//     with no app chrome and no workspace load, and #/sign-in renders the
//     sign-in screen.
//
// Each screen is checked for console errors and page errors (DATA-BUILD-011,
// DATA-BUILD-014), exactly one h1 (UI-DS-PAGE-001), the browser title (the
// route title, also on the denied state), no Skeleton left once the first
// load has settled (UI-DS-FEED-011), controls rendered only through the
// src/ui primitives (UI-DS-PRIM-017) and record IDs in the ID font stack
// (UI-DS-STYLE-003). The light pass of each screen is saved as an
// after-screenshot in docs/research/slice10/screens/10b/after, matching the
// pre-flight before set. Axe runs on the same screens in
// a11y-slice10b.spec.js.
//
// The crawl types nothing into a form and sends no write except the
// Administrator's setup link for the fixture user the signed-out pass opens.
//
// Route titles follow the route table (`users` "Users", `user` "{name}",
// `audit` "Audit history", `admin.health` "System health",
// `evaluation.print` "{id} print view", `setPassword` "Set password",
// `signIn` "Sign in"). Ready markers the G222 administration design may name
// differently are marked "pre-flight: name".
//
// The DATA-BUILD and UI-DS specs cited here stay [ ] until their owning
// close: DATA-BUILD-011 and 014 at the last slice and the switch, the UI-DS
// rows in slice 11 (G148); this file is the slice-10b share. UI-NAV-ROUTE-029,
// 040 and 042 and UI-NAV-GUARD-003 are [x] and cited for the new routes.
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place. Test data only: the accounts are
// the fictional ones in START-HERE.txt.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { createFixtureUser, setupLinkFor } from './helpers/admin-users.js';
import { REPO_ROOT, THEMES, watchPage } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1280, height: 800 };
const MEDIUM = { width: 1024, height: 768 };
const DENIED = 'This page is not available for your role';
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice10', 'screens', '10b', 'after');
const OTHER_ROLES = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director'];

const heading2 = (name) => (p) => p.getByRole('main').getByRole('heading', { level: 2, name: new RegExp(`^${name}`) });
// pre-flight: name (the users table and the user page's field list, G222)
const mainTable = (p) => p.getByRole('main').getByRole('table');
const userFields = (p) => p.getByRole('main').locator('dl');
const backLink = (id) => (p) => p.getByRole('link', { name: `Back to ${id}` });

/** The Administrator's screens with their route titles and what shows once loaded. */
function adminScreens(admin, printId) {
  return [
    { slug: 'users', hash: '#/users', title: 'Users', ready: [mainTable] },
    { slug: 'user', hash: `#/users/${admin.user.id}`, title: admin.user.name, ready: [userFields] },
    { slug: 'audit', hash: '#/audit', title: 'Audit history', ready: [mainTable] },
    { slug: 'admin-health', hash: '#/admin/health', title: 'System health', ready: [heading2('Jobs')] },
    printScreen(printId),
  ];
}

function printScreen(id) {
  return { slug: 'evaluation-print', hash: `#/evaluations/${id}/print`, title: `${id} print view`, ready: [backLink(id)], chromeless: true };
}

/** The administration routes no other role may open, under their route titles. */
function adminOnly(session) {
  return [
    { hash: '#/users', title: 'Users' },
    // The capability-denied state reads no record, so the title is the route's {id} fallback.
    { hash: `#/users/${session.user.id}`, title: session.user.id },
    { hash: '#/audit', title: 'Audit history' },
    { hash: '#/admin/health', title: 'System health' },
  ];
}

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  else await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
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
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(500);
}

/** The slice-4 crawl's rule: visible controls with no data-slot and no Radix or cmdk marker, and primary-look links not rendered by Button. */
function primitiveOffenders(page) {
  return page.evaluate(() => {
    const describe = (el) =>
      `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 40)}"`;
    const hidden = (el) => el.type === 'hidden' || Boolean(el.closest('[aria-hidden="true"]')) || el.getClientRects().length === 0;
    const marked = (el) => el.hasAttribute('data-slot') || [...el.attributes].some((a) => a.name.startsWith('data-radix') || a.name.startsWith('cmdk'));
    const rawControls = [...document.querySelectorAll('button, input, select, textarea')].filter((el) => !hidden(el) && !marked(el)).map(describe);

    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--brand)';
    probe.style.color = 'var(--on-brand)';
    document.body.appendChild(probe);
    const brandFill = getComputedStyle(probe).backgroundColor;
    const onBrand = getComputedStyle(probe).color;
    probe.remove();
    const primaryLookLinks = [...document.querySelectorAll('a')]
      .filter((a) => {
        const cs = getComputedStyle(a);
        return cs.backgroundColor === brandFill && cs.color === onBrand && a.getAttribute('data-slot') !== 'button';
      })
      .map(describe);
    return { rawControls, primaryLookLinks };
  });
}

/** Text nodes whose whole text is a record ID, with the font family that renders them. */
function idFonts(page) {
  return page.evaluate(() => {
    const ID = /^(?:EV-[1-9]\d*|[A-Z]{2,4}-[0-9A-HJKMNP-TV-Z]{26})$/;
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      if (!ID.test(text) || !node.parentElement || node.parentElement.closest('[aria-hidden="true"]')) continue;
      out.push({ text, family: getComputedStyle(node.parentElement).fontFamily.replace(/\s+/g, ' ') });
    }
    return out;
  });
}

function visibleSkeletons(page) {
  return page.evaluate(() => [...document.querySelectorAll('[data-slot="skeleton"]')].filter((el) => el.getClientRects().length > 0).length);
}

async function checkScreen(page, label, watch, { chromeless = false } = {}) {
  expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
  expect.soft(await page.getByText(/^Arrives in slice \d+/).count(), `${label}: not the placeholder`).toBe(0);
  if (chromeless) {
    // The print view and the set-password page render without the app shell (G228, G250).
    expect.soft(await page.getByRole('navigation').count(), `${label}: no sidebar`).toBe(0);
    expect.soft(await page.getByRole('banner').count(), `${label}: no top bar`).toBe(0);
    expect.soft(await page.getByRole('link', { name: /skip to (main )?content/i }).count(), `${label}: no skip link`).toBe(0);
  }
  await expect.poll(() => visibleSkeletons(page), { timeout: LIVE_TIMEOUT, message: `${label}: no Skeleton after the first load` }).toBe(0);
  const offenders = await primitiveOffenders(page);
  expect.soft(offenders.rawControls, `${label}: controls not rendered by a primitive`).toEqual([]);
  expect.soft(offenders.primaryLookLinks, `${label}: primary-button links not rendered by Button`).toEqual([]);
  for (const id of await idFonts(page)) expect.soft(id.family, `${label}: ${id.text}`).toBe(ID_FONT);
  expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
}

/** Visit every screen at every width in both themes, check it, and save the light pass. */
async function crawl({ page, watch }, role, screens, widths) {
  for (const theme of THEMES) {
    for (const screen of screens) {
      for (const viewport of widths) {
        const label = `${role}/${theme}/${viewport.width}px ${screen.hash}`;
        await closeOverlays(page);
        watch.reset();
        await openRoute(page, { ...screen, viewport });
        await applyTheme(page, theme);
        await checkScreen(page, label, watch, screen);
        if (theme === 'light') await page.screenshot({ path: path.join(SHOTS_DIR, `${role}-${screen.slug}-${viewport.width}.png`), fullPage: true });
      }
    }
  }
}

/** Routes the role may not open: each shows only the capability-denied state under its route title, with no console error. */
async function crawlDenied({ page, watch }, role, routes) {
  for (const theme of THEMES) {
    for (const route of routes) {
      const label = `${role}/${theme} ${route.hash}`;
      watch.reset();
      await openRoute(page, { ...route, viewport: WIDE });
      await applyTheme(page, theme);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1 }), `${label}: the denied state`).toHaveText(DENIED);
      await expect(main.getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');
      await expect(main.locator('table, dl')).toHaveCount(0);
      expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
      expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
    }
  }
}

/** #/sign-in while signed in replaces itself with #/work: Back returns to the page before it. */
async function expectSignInReplaced({ page, watch }, role, fromHash) {
  watch.reset();
  await page.evaluate((h) => {
    window.location.hash = h;
  }, fromHash);
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
  const before = await page.evaluate(() => window.history.length);
  await page.evaluate(() => {
    window.location.hash = '#/sign-in';
  });
  await expect(page).toHaveURL(/#\/work$/, { timeout: LIVE_TIMEOUT });
  await expect(page.getByLabel('Work email', { exact: true })).toHaveCount(0);
  // One entry for the #/sign-in move, replaced by #/work.
  expect(await page.evaluate(() => window.history.length), `${role}: #/sign-in left no entry of its own`).toBe(before + 1);
  await page.goBack();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(fromHash);
  expect.soft([...watch.consoleErrors], `${role}: console errors`).toEqual([]);
}

/** Drop the 401 of a signed-out session check, which the browser logs by design; every other error stays. */
function dropSessionCheck(watch) {
  const kept = watch.consoleErrors.filter((text) => !/status of 401/.test(text));
  watch.consoleErrors.length = 0;
  watch.consoleErrors.push(...kept);
}

/** A record the session may read for the print view: a closed one first, else any. */
async function printableId(session) {
  for (const query of ['status=closed&limit=1', 'limit=1']) {
    const res = await session.page.request.get(`${BASE_URL}/api/evaluations?${query}`, { headers: { 'X-Groundline-Expected-User': session.user.id } });
    expect(res.status()).toBe(200);
    const [row] = (await res.json()).data;
    if (row) return row.id;
  }
  throw new Error(`No evaluation the ${session.account.role} may read; reseed the e2e store.`);
}

test.describe('crawl slice 10b', () => {
  // @spec DATA-BUILD-011, DATA-BUILD-014, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003, UI-NAV-ROUTE-029, UI-NAV-ROUTE-042
  test('Administrator: Users, the user page, Audit history, System health and the print view at 1280 and 1024 px have one h1, their route title, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error; #/sign-in replace-navigates to My Work', async ({
    browser,
    browserName,
  }) => {
    test.setTimeout(420_000);
    expect(browserName).toBe('chromium');
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    try {
      const printId = await printableId(admin);
      await crawl(admin, 'administrator', adminScreens(admin, printId), [WIDE, MEDIUM]);
      await admin.page.setViewportSize(WIDE);
      await expectSignInReplaced(admin, 'administrator', '#/audit');
    } finally {
      await admin.context.close();
    }
  });

  for (const role of OTHER_ROLES) {
    // @spec DATA-BUILD-011, DATA-BUILD-014, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003, UI-NAV-GUARD-003, UI-NAV-ROUTE-029, UI-NAV-ROUTE-042
    test(`${role}: the print view passes the same checks, the administration routes show only the capability-denied state, and #/sign-in replace-navigates to My Work`, async ({ browser }) => {
      test.setTimeout(240_000);
      const session = await signInAs(browser, role, { viewport: WIDE });
      try {
        const printId = await printableId(session);
        await crawl(session, role, [printScreen(printId)], [WIDE]);
        // The user page under a user ID the role knows from the directory: its own.
        await crawlDenied(session, role, adminOnly(session));
        await applyTheme(session.page, 'light');
        await session.page.screenshot({ path: path.join(SHOTS_DIR, `${role}-users-denied-1280.png`), fullPage: true });
        await expectSignInReplaced(session, role, '#/evaluations');
      } finally {
        await session.context.close();
      }
    });
  }

  // @irreversible: it creates a fixture user for a live setup link, which stays in the shared user list, so it runs in chromium-last (DATA-SEAM-021).
  // @spec DATA-BUILD-011, DATA-BUILD-014, UI-DS-PAGE-001, UI-DS-PRIM-017, UI-NAV-ROUTE-029, UI-NAV-ROUTE-040
  test('signed out: #/set-password with a live setup link renders the standalone set-password page, and #/sign-in the sign-in screen, in both themes with no console error', { tag: '@irreversible' }, async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    const context = await browser.newContext({ baseURL: BASE_URL, viewport: WIDE });
    const page = await context.newPage();
    const watch = watchPage(page);
    try {
      const fixture = await createFixtureUser(admin.page, { role: 'qas', programCodes: ['HAVEN'] });
      const { hash } = await setupLinkFor(admin.page, fixture.id);
      const workspaceReads = [];
      page.on('request', (request) => {
        const { pathname } = new URL(request.url());
        if (pathname === '/api/bootstrap' || pathname.startsWith('/api/work-items')) workspaceReads.push(pathname);
      });
      await page.goto(`/${hash}`);
      for (const theme of THEMES) {
        await expect(page).toHaveTitle(`Set password · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
        await expect(page.getByText(fixture.name)).toBeVisible({ timeout: LIVE_TIMEOUT });
        await applyTheme(page, theme);
        await page.evaluate(() => document.fonts.ready);
        // pre-flight: name (the set-password page's new-password field)
        await expect(page.getByLabel(/^New password/)).toBeVisible();
        dropSessionCheck(watch);
        await checkScreen(page, `signed out/${theme} #/set-password`, watch, { chromeless: true });
        if (theme === 'light') await page.screenshot({ path: path.join(SHOTS_DIR, 'signed-out-set-password-1280.png'), fullPage: true });
      }
      expect(workspaceReads, 'no workspace load on the public page').toEqual([]);

      // The sign-in screen; the set-password hash was never captured as `next`.
      watch.reset();
      await page.evaluate(() => {
        window.location.hash = '#/sign-in';
      });
      await expect(page).toHaveTitle(`Sign in · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
      await expect(page.getByLabel('Work email', { exact: true })).toBeVisible();
      await expect(page).not.toHaveURL(/next=/);
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        dropSessionCheck(watch);
        expect.soft(await page.locator('h1').count(), `signed out/${theme} #/sign-in: exactly one h1`).toBe(1);
        expect.soft([...watch.consoleErrors],`signed out/${theme} #/sign-in: console errors`).toEqual([]);
        if (theme === 'light') await page.screenshot({ path: path.join(SHOTS_DIR, 'signed-out-sign-in-1280.png'), fullPage: true });
      }
    } finally {
      await context.close();
      await admin.context.close();
    }
  });
});
