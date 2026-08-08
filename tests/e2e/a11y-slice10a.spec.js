// Slice-10a axe checks in Chromium against the seeded store on port 5174
// (build slice 10, sub-slice 10a, area A14): axe with the WCAG 2.2 AA tags,
// in both themes, on the screens crawl-slice10a.spec.js visits:
//
//   - Administrator: Program Management with its Programs, Rubrics, Flags
//     and Snippets tabs, the program page #/programs/HAVEN, #/settings and
//     Care Navigator management on #/care-navigators, at 1280 and 1024 px;
//     plus the two new overlays opened without acting: the Care Navigator
//     import Sheet before a file is chosen, and the program deactivation
//     preview (opening it sends only the read-only deactivationPreview
//     query; Escape closes it, nothing is deactivated);
//   - QA Lead, Operational Lead and Program Director: the directory without
//     management controls, and the capability-denied state on #/programs,
//     #/programs/HAVEN and #/settings;
//   - QAS and Operational Personnel: the capability-denied state on those
//     three routes and #/care-navigators.
//
// UI-DS-A11Y-001 is cited partially: this file is the slice-10a share of a
// per-slice rule; the cross-page UI-DS rules stay with slice 11 (G148).
//
// Route titles follow the route table (UI-NAV-ROUTE-023 and 039); locators
// follow the workspace-ui administration design (UI-ADMIN).
//
// Staged under tests/_pending/slice10/e2e/; the 10a pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place. Test data only: the accounts are
// the fictional ones in START-HERE.txt.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1280, height: 800 };
const MEDIUM = { width: 1024, height: 768 };
const DENIED = 'This page is not available for your role';

const heading2 = (name) => (p) => p.getByRole('main').getByRole('heading', { level: 2, name, exact: true });
// The Program Management tabs (UI-ADMIN-TABS-001)
const selectedTab = (name) => (p) => p.getByRole('main').getByRole('tab', { name, exact: true, selected: true });
// The Care Navigator management actions (UI-ADMIN-CN-001)
const importButton = (p) => p.getByRole('main').getByRole('button', { name: /^Import\b/ });
// The program page's Deactivate button (UI-ADMIN-PAGE-001)
const deactivateButton = (p) => p.getByRole('main').getByRole('button', { name: 'Deactivate', exact: true });

const ADMIN_SCREENS = [
  { hash: '#/programs', title: 'Programs', ready: [selectedTab('Programs')] },
  { hash: '#/programs?tab=rubrics', title: 'Programs', ready: [selectedTab('Rubrics')] },
  { hash: '#/programs?tab=flags', title: 'Programs', ready: [selectedTab('Flags')] },
  { hash: '#/programs?tab=snippets', title: 'Programs', ready: [selectedTab('Snippets')] },
  // The program page sections (UI-ADMIN-PAGE-001)
  { hash: '#/programs/HAVEN', title: 'HAVEN', ready: [heading2('Encounter types'), heading2('Return reasons')] },
  { hash: '#/settings', title: 'Settings', ready: [heading2('Organization'), heading2('Evaluation')] },
  { hash: '#/care-navigators', title: 'Care Navigators', ready: [importButton] },
];

const ADMIN_ONLY = [
  { hash: '#/programs', title: 'Programs' },
  { hash: '#/programs/HAVEN', title: 'HAVEN' },
  { hash: '#/settings', title: 'Settings' },
];

const DIRECTORY_ROLES = ['qa_lead', 'ops_lead', 'program_director'];
const NO_DIRECTORY_ROLES = ['qas', 'ops_personnel'];

async function applyTheme(page, theme) {
  // Set both ways: a pass that follows a dark pass on the same page starts dark.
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

/** Open an overlay from `screen` with `open(page)`, run axe on it in both themes, then close it with Escape. */
async function auditOverlay(page, label, screen, open) {
  for (const theme of THEMES) {
    await closeOverlays(page);
    await openRoute(page, { ...screen, viewport: WIDE });
    await applyTheme(page, theme);
    await open(page);
    const overlay = page.getByRole('dialog').or(page.getByRole('alertdialog')).last();
    await expect(overlay).toBeVisible({ timeout: LIVE_TIMEOUT });
    await page.waitForTimeout(300);
    expect.soft(await axeViolations(page), `administrator/${theme} ${label}: WCAG 2.2 AA violations`).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(overlay).toBeHidden();
  }
}

const denied = (routes) => routes.map((route) => ({ ...route, denied: true }));

test.describe('slice-10a axe', () => {
  // @spec UI-DS-A11Y-001
  test('Administrator: Program Management and its tabs, the HAVEN program page, Settings and Care Navigator management at 1280 and 1024 px pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(360_000);
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    try {
      await audit(admin.page, 'administrator', ADMIN_SCREENS, [WIDE, MEDIUM]);
    } finally {
      await admin.context.close();
    }
  });

  // @spec UI-DS-A11Y-001
  test('Administrator: the Care Navigator import Sheet and the program deactivation preview pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(240_000);
    const admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    try {
      await auditOverlay(admin.page, 'import Sheet', ADMIN_SCREENS.at(-1), async (page) => {
        await importButton(page).click();
      });
      await auditOverlay(admin.page, 'deactivation preview', ADMIN_SCREENS[4], async (page) => {
        const previewed = page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/programs/queries/deactivationPreview');
        await deactivateButton(page).click();
        expect((await previewed).status()).toBe(200);
      });
      // Nothing was deactivated.
      const res = await admin.page.request.get('/api/programs/HAVEN', { headers: { 'X-Groundline-Expected-User': admin.user.id } });
      expect(res.status()).toBe(200);
      expect((await res.json()).data.status).toBe('active');
    } finally {
      await admin.context.close();
    }
  });

  for (const role of DIRECTORY_ROLES) {
    // @spec UI-DS-A11Y-001
    test(`${role}: the Care Navigator directory and the capability-denied state on the administration routes pass axe with the WCAG 2.2 AA tags in both themes`, async ({ browser }) => {
      test.setTimeout(240_000);
      const session = await signInAs(browser, role, { viewport: WIDE });
      try {
        const directory = { hash: '#/care-navigators', title: 'Care Navigators', ready: [(p) => p.getByRole('main').getByRole('table')] };
        await audit(session.page, role, [directory, ...denied(ADMIN_ONLY)], [WIDE]);
      } finally {
        await session.context.close();
      }
    });
  }

  for (const role of NO_DIRECTORY_ROLES) {
    // @spec UI-DS-A11Y-001
    test(`${role}: the capability-denied state on the administration routes and #/care-navigators passes axe with the WCAG 2.2 AA tags in both themes`, async ({ browser }) => {
      test.setTimeout(180_000);
      const session = await signInAs(browser, role, { viewport: WIDE });
      try {
        await audit(session.page, role, denied([...ADMIN_ONLY, { hash: '#/care-navigators', title: 'Care Navigators' }]), [WIDE]);
      } finally {
        await session.context.close();
      }
    });
  }
});
