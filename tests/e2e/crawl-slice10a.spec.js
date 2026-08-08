// The slice-10a crawl in Chromium against the seeded store on port 5174
// (build slice 10, sub-slice 10a, area A14; decisions G222 to G224 in
// docs/research/slice10/decisions-10.md). Sub-slice 10a registers the
// master-data administration screens: Program Management on #/programs with
// its Programs, Rubrics, Flags and Snippets tabs (the `tab` query parameter,
// G224), the program page #/programs/HAVEN, the settings page #/settings
// (new route `settings`, capability `masterdata.manage`, G224) and the
// Care Navigator management actions mounted on the shared directory
// #/care-navigators for `masterdata.manage` holders (G223). The crawl visits
// them in both themes, signed in through the real sign-in screen
// (helpers/sessions.js):
//
//   - Administrator: every screen above at 1280 and 1024 px (the widths of
//     the pre-flight before-screenshots);
//   - QA Lead, Operational Lead and Program Director (`careNavigator.
//     directory.read`, no `masterdata.manage`): #/care-navigators unchanged,
//     with no management control, at 1280 px; #/programs, #/programs/HAVEN
//     and #/settings show only the capability-denied state;
//   - QAS and Operational Personnel (neither capability): the same three
//     routes and #/care-navigators show only the capability-denied state.
//
// Each screen is checked for console errors and page errors (DATA-BUILD-011,
// DATA-BUILD-014), exactly one h1 (UI-DS-PAGE-001), the browser title (the
// route title, also on the denied state), no Skeleton left once the first
// load has settled (UI-DS-FEED-011), controls rendered only through the
// src/ui primitives (UI-DS-PRIM-017) and record IDs in the ID font stack
// (UI-DS-STYLE-003). The light pass of each screen is saved as an
// after-screenshot in docs/research/slice10/screens/10a/after, matching the
// pre-flight before set (Administrator on #/programs, #/programs/HAVEN,
// #/settings and #/care-navigators at 1280 and 1024 px; #/care-navigators
// for every other role at 1280 px). Axe runs on the same screens in
// a11y-slice10a.spec.js.
//
// The crawl sends no write and types nothing, so no unsaved-changes guard
// fires and the seeded store is unchanged.
//
// Route titles follow the route table (`programs` "Programs", `program`
// "{code}", `settings` "Settings", UI-NAV-ROUTE-023 and 039); the ready
// markers follow the workspace-ui administration design (UI-ADMIN).
//
// The DATA-BUILD and UI-DS specs cited here stay [ ]: DATA-BUILD-011 and 014
// close at the last slice and the switch, the UI-DS rows in slice 11 (G148);
// this file is the slice-10a share. UI-NAV-GUARD-003 and UI-NAV-ROUTE-039 are
// [x] and cited for the new routes.
//
// Staged under tests/_pending/slice10/e2e/; the 10a pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place. Test data only: the accounts are
// the fictional ones in START-HERE.txt.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT, THEMES } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1280, height: 800 };
const MEDIUM = { width: 1024, height: 768 };
const DENIED = 'This page is not available for your role';
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice10', 'screens', '10a', 'after');

const heading2 = (name) => (p) => p.getByRole('main').getByRole('heading', { level: 2, name, exact: true });
// The Program Management tabs (UI-ADMIN-TABS-001)
const selectedTab = (name) => (p) => p.getByRole('main').getByRole('tab', { name, exact: true, selected: true });
// The Care Navigator management actions (UI-ADMIN-CN-001)
const managementControls = (p) => p.getByRole('main').getByRole('button', { name: /^(Import|New Care Navigator)\b/ });

/** The Administrator's screens with their route titles and what shows once loaded. */
const ADMIN_SCREENS = [
  { slug: 'programs', hash: '#/programs', title: 'Programs', ready: [selectedTab('Programs')] },
  { slug: 'programs-rubrics', hash: '#/programs?tab=rubrics', title: 'Programs', ready: [selectedTab('Rubrics')] },
  { slug: 'programs-flags', hash: '#/programs?tab=flags', title: 'Programs', ready: [selectedTab('Flags')] },
  { slug: 'programs-snippets', hash: '#/programs?tab=snippets', title: 'Programs', ready: [selectedTab('Snippets')] },
  // The program page sections (UI-ADMIN-PAGE-001)
  { slug: 'program-haven', hash: '#/programs/HAVEN', title: 'HAVEN', ready: [heading2('Encounter types'), heading2('Return reasons')] },
  { slug: 'settings', hash: '#/settings', title: 'Settings', ready: [heading2('Organization'), heading2('Evaluation')] },
  { slug: 'care-navigators', hash: '#/care-navigators', title: 'Care Navigators', ready: [managementControls] },
];

/** The administration routes no other role may open, under their route titles. */
const ADMIN_ONLY = [
  { hash: '#/programs', title: 'Programs' },
  { hash: '#/programs/HAVEN', title: 'HAVEN' },
  { hash: '#/settings', title: 'Settings' },
];

const DIRECTORY_ROLES = ['qa_lead', 'ops_lead', 'program_director'];
const NO_DIRECTORY_ROLES = ['qas', 'ops_personnel'];

async function applyTheme(page, theme) {
  // Set both ways: a denied pass that follows a dark crawl pass on the same page starts dark.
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
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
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

async function checkScreen(page, label, watch) {
  expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
  expect.soft(await page.getByRole('main').getByText(/^Arrives in slice \d+/).count(), `${label}: not the placeholder`).toBe(0);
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
        await checkScreen(page, label, watch);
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
      await expect(main.locator('table, dl, [role="tablist"]')).toHaveCount(0);
      expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
      expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
    }
  }
}

test.describe('crawl slice 10a', () => {
  // @spec DATA-BUILD-011, DATA-BUILD-014, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003, UI-NAV-ROUTE-039
  test('Administrator: Program Management and its tabs, the HAVEN program page, Settings and Care Navigator management at 1280 and 1024 px have one h1, their route title, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error', async ({
    browser,
    browserName,
  }) => {
    test.setTimeout(360_000);
    expect(browserName).toBe('chromium');
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    try {
      await crawl(admin, 'administrator', ADMIN_SCREENS, [WIDE, MEDIUM]);
    } finally {
      await admin.context.close();
    }
  });

  for (const role of DIRECTORY_ROLES) {
    // @spec DATA-BUILD-011, DATA-BUILD-014, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003, UI-NAV-GUARD-003
    test(`${role}: the Care Navigator directory shows no management control and passes the same checks, and #/programs, #/programs/HAVEN and #/settings show only the capability-denied state`, async ({ browser }) => {
      test.setTimeout(240_000);
      const session = await signInAs(browser, role, { viewport: WIDE });
      try {
        await crawl(session, role, [{ slug: 'care-navigators', hash: '#/care-navigators', title: 'Care Navigators', ready: [(p) => p.getByRole('main').getByRole('table')] }], [WIDE]);
        await expect(managementControls(session.page)).toHaveCount(0);
        await expect(session.page.getByRole('main').getByRole('row').getByRole('button', { name: /actions/i })).toHaveCount(0);
        await crawlDenied(session, role, ADMIN_ONLY);
      } finally {
        await session.context.close();
      }
    });
  }

  for (const role of NO_DIRECTORY_ROLES) {
    // @spec DATA-BUILD-011, DATA-BUILD-014, UI-DS-PAGE-001, UI-NAV-GUARD-003
    test(`${role}: #/programs, #/programs/HAVEN, #/settings and #/care-navigators show only the capability-denied state under their route titles with no console error`, async ({ browser }) => {
      test.setTimeout(180_000);
      const session = await signInAs(browser, role, { viewport: WIDE });
      try {
        await crawlDenied(session, role, [...ADMIN_ONLY, { hash: '#/care-navigators', title: 'Care Navigators' }]);
        // The denied pass ends dark on #/care-navigators; the after-screenshot is the light one.
        await session.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
        await session.page.screenshot({ path: path.join(SHOTS_DIR, `${role}-care-navigators-1280.png`), fullPage: true });
      } finally {
        await session.context.close();
      }
    });
  }
});
