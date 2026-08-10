// Slice-9 accessibility checks in Chromium against the seeded store on port
// 5174 (build slice 9, sub-slice 9, area A11), the slice-9 share of
// UI-DS-A11Y-001 and UI-DS-A11Y-006, following a11y-slice5.spec.js and
// a11y-slice6.spec.js:
//
//   - axe with the WCAG 2.2 AA tags, in both themes, at 1440 and 390 px, on
//     the screens of crawl-slice9.spec.js: SLA settings, the governance inbox,
//     the detail pages of the seeded `scr-pending` request and `bcs-training`
//     change set, and Breach categories for each role that may open them, and
//     the capability-denied page the other roles get on those routes;
//   - axe on the three slice-9 overlays, each opened and closed with nothing
//     typed and nothing sent: the calendar proposal Sheet a Program Director
//     opens from SLA settings with "Request change" (G204; the calendar is
//     the first subject on the page, so the first such button is its), the
//     Approve decision dialog an Administrator opens on `scr-pending` (G208;
//     G217: `scr-pending` is never decided in the browser) and the category
//     Sheet "New category" opens on Breach categories (G210);
//   - text spacing (UI-DS-A11Y-006): with the WCAG 1.4.12 overrides applied,
//     no text in the approval DiffCards of both detail pages or in the
//     definition lists of SLA settings (long field labels such as "QA Lead
//     Review, Critical") is clipped, and every control on those pages keeps a
//     32, 36 or 40 px height (the check of a11y-slice4 and a11y-slice5).
//
// Both UI-DS specs stay [ ]: they close across every route in slice 11
// (G148).
//
// Run length: each role signs in once and its session serves every test of
// that role; a screen is opened once per width (width first, so no two visits
// in a row share a hash and none needs a reload) and checked in both themes
// in place; an overlay is opened and closed once per width and theme on a
// page opened once per width.
//
// Staged under tests/_pending/slice9/e2e/; the sub-slice 9 pre-flight moves
// it to tests/e2e/ by removing the `_pending/slice9/` segment, so the imports
// below are relative to that final place. helpers/governance-flow.js is
// written by area A10 (final path tests/e2e/helpers/governance-flow.js); this
// file assumes seededGovernanceIds(page) resolves to { scrPending,
// scrHoliday, bcsTraining } record IDs, and the pre-flight re-checks that
// shape. Test data only: the accounts are the fictional ones in
// START-HERE.txt.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { seededGovernanceIds } from './helpers/governance-flow.js';
import { signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const VIEWPORTS = [WIDE, NARROW];
const DENIED = 'This page is not available for your role';
const GOVERNANCE_WRITES = /\/api\/(sla-configuration-requests|breach-category-change-sets)/;

test.describe.configure({ mode: 'serial' });

/** The signed-in session per role, opened once and shared by that role's tests; the seeded IDs. */
const sessions = new Map();
let ids;

async function sessionFor(browser, role) {
  if (!sessions.has(role)) sessions.set(role, await signInAs(browser, role, { viewport: WIDE }));
  return sessions.get(role);
}

const diffCard = (p) => p.locator('#main-content [data-slot="diff-card"]');
const definitionList = (p) => p.locator('#main-content dl');
const section = (name) => (p) => p.getByRole('main').getByRole('heading', { name, exact: true });
const overlay = (p) => p.locator('[role="dialog"], [role="alertdialog"]').last();

/** The five slice-9 routes with their route titles (src/shell/routes.js) and what shows once loaded. */
function governanceRoutes({ scrPending, bcsTraining }) {
  return {
    settings: { hash: '#/sla/settings', title: 'SLA settings', ready: [definitionList] },
    inbox: { hash: '#/governance', title: 'SLA governance', ready: [section('SLA configuration requests'), section('Breach category change sets')] },
    // A loaded record is titled by its subject; a denied reader sees the route title with the ID (SLA-SCREEN-020, 048).
    request: { hash: `#/governance/sla-configuration-requests/${scrPending}`, title: 'Allowances and alerts change', fallback: `SLA configuration request ${scrPending}`, ready: [diffCard] },
    changeSet: { hash: `#/governance/breach-category-change-sets/${bcsTraining}`, title: 'Breach categories change', fallback: `Breach category change set ${bcsTraining}`, ready: [diffCard] },
    categories: { hash: '#/breach-categories', title: 'Breach categories' },
  };
}

// Width first: consecutive visits then never share a hash, so each opens by a hash change and none reloads.
const atBothWidths = (routes) => VIEWPORTS.flatMap((viewport) => routes.map((route) => ({ ...route, viewport })));
const deniedState = (route) => ({ hash: route.hash, title: route.fallback ?? route.title, ready: [(p) => p.getByRole('main').getByRole('heading', { level: 1, name: DENIED })] });

async function applyTheme(page, theme) {
  // Set both ways: the shared Administrator page keeps an earlier test's dark theme across hash navigations.
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
}

async function openRoute(page, { hash, title, viewport, ready = [] }) {
  await page.setViewportSize(viewport);
  // The same hash twice in a row fires no hashchange, so reload instead.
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

/** Run axe on every screen in both themes, opening each screen once and switching the theme in place. */
async function audit(page, role, visits) {
  for (const visit of visits) {
    await closeOverlays(page);
    await openRoute(page, visit);
    for (const theme of THEMES) {
      await applyTheme(page, theme);
      expect.soft(await axeViolations(page), `${role}/${theme}/${visit.viewport.width}px ${visit.hash}: WCAG 2.2 AA violations`).toEqual([]);
    }
  }
}

/**
 * Open an overlay from a page at both widths and in both themes, run axe on it
 * and close it; nothing is typed, and no governance write may leave the page.
 */
async function auditOverlay(page, role, name, route, openOverlay, closeOverlay) {
  const sent = [];
  const onRequest = (req) => {
    // A named query (POST .../queries/preview, sent by the pending request page, SLA-SCREEN-023) is a read, not a write.
    if (req.method() !== 'GET' && GOVERNANCE_WRITES.test(req.url()) && !/\/queries\//.test(req.url())) sent.push(`${req.method()} ${req.url()}`);
  };
  page.on('request', onRequest);
  try {
    for (const viewport of VIEWPORTS) {
      await closeOverlays(page);
      await openRoute(page, { ...route, viewport });
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        const dialog = await openOverlay(page);
        await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
        await page.waitForTimeout(300);
        expect.soft(await axeViolations(page), `${role}/${theme}/${viewport.width}px ${name}: WCAG 2.2 AA violations`).toEqual([]);
        await closeOverlay(page, dialog);
        await expect(page.locator('[role="dialog"], [role="alertdialog"]')).toHaveCount(0);
      }
    }
    expect(sent, `opening and closing the ${name} sends no governance write`).toEqual([]);
  } finally {
    page.off('request', onRequest);
  }
}

const CONTROL_HEIGHTS = [32, 36, 40];
const TEXT_SPACING_CSS =
  '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';
const SPACING_ROOTS = '#main-content [data-slot="diff-card"], #main-content dl';

/**
 * Under the text-spacing overrides: text inside the DiffCards and definition
 * lists whose container (up to that root) overflows its box, and controls on
 * the page whose height is not 32, 36 or 40 px.
 */
function textSpacingFailures(page) {
  return page.evaluate(
    ({ heights, rootsSelector }) => {
      const roots = [...document.querySelectorAll(rootsSelector)].filter((el) => el.getClientRects().length > 0);
      const clipped = [];
      const checked = new Set();
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.textContent.trim()) continue;
          let el = node.parentElement;
          if (!el || el.closest('[aria-hidden="true"], script, style')) continue;
          const own = el.getBoundingClientRect();
          if (own.width <= 1 || own.height <= 1) continue; // visually hidden
          for (; el && el !== root.parentElement; el = el.parentElement) {
            if (checked.has(el)) break;
            checked.add(el);
            const cs = getComputedStyle(el);
            if (/(auto|scroll)/.test(cs.overflowY) || el.matches('textarea, input, select')) break;
            if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1) {
              clipped.push(`${el.tagName.toLowerCase()} "${node.textContent.trim().slice(0, 30)}" ${el.clientHeight}px < ${el.scrollHeight}px`);
              break;
            }
          }
        }
      }
      const controls = [
        ...document.querySelectorAll(
          '[data-slot="button"]:not([data-variant="link"]), [data-slot="input"], [data-slot="select-trigger"], [data-slot="combobox-trigger"]',
        ),
      ].filter((el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]'));
      const offHeight = controls
        .map((el) => ({ el, h: Math.round(el.getBoundingClientRect().height) }))
        .filter(({ h }) => !heights.includes(h))
        .map(({ el, h }) => `${el.getAttribute('data-slot')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}" ${h}px`);
      return { roots: roots.length, clipped, offHeight };
    },
    { heights: CONTROL_HEIGHTS, rootsSelector: SPACING_ROOTS },
  );
}

async function expectTextSpacing(page, label) {
  const style = await page.addStyleTag({ content: TEXT_SPACING_CSS });
  await page.waitForTimeout(300);
  const { roots, clipped, offHeight } = await textSpacingFailures(page);
  expect(roots, `${label}: a DiffCard or definition list to check`).toBeGreaterThan(0);
  expect.soft(clipped, `${label}: text clipped under the text-spacing overrides`).toEqual([]);
  expect.soft(offHeight, `${label}: controls off the 32, 36 and 40 px heights`).toEqual([]);
  await style.evaluate((el) => el.remove());
}

test.describe('slice-9 axe and text spacing', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    ids = await seededGovernanceIds((await sessionFor(browser, 'administrator')).page);
    expect(ids.scrPending, 'the seeded pending SLA configuration request').toMatch(/^SCR-/);
    expect(ids.bcsTraining, 'the seeded breach category change set').toMatch(/^BCS-/);
  });

  test.afterAll(async () => {
    for (const session of sessions.values()) await session.context.close();
    sessions.clear();
  });

  // @spec UI-DS-A11Y-001
  test('Administrator: SLA settings, the governance inbox, both detail pages and Breach categories at 1440 and 390 px pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(480_000);
    await audit((await sessionFor(browser, 'administrator')).page, 'administrator', atBothWidths(Object.values(governanceRoutes(ids))));
  });

  // @spec UI-DS-A11Y-001
  test('Program Director: the same five pages at 1440 and 390 px pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(480_000);
    const director = await sessionFor(browser, 'program_director');
    await audit(director.page, 'program_director', atBothWidths(Object.values(governanceRoutes(ids))));
  });

  for (const role of ['qa_lead', 'ops_lead']) {
    // @spec UI-DS-A11Y-001
    test(`${role}: SLA settings, both detail pages and Breach categories read only, and the capability-denied #/governance, at 1440 and 390 px pass axe with the WCAG 2.2 AA tags in both themes`, async ({ browser }) => {
      test.setTimeout(480_000);
      const reader = await sessionFor(browser, role);
      const { inbox, ...readable } = governanceRoutes(ids);
      await audit(reader.page, role, atBothWidths([...Object.values(readable), deniedState(inbox)]));
    });
  }

  for (const role of ['qas', 'ops_personnel']) {
    // @spec UI-DS-A11Y-001
    test(`${role}: the capability-denied page on each of the five governance routes at 1440 and 390 px passes axe with the WCAG 2.2 AA tags in both themes`, async ({ browser }) => {
      test.setTimeout(480_000);
      const denied = await sessionFor(browser, role);
      await audit(denied.page, role, atBothWidths(Object.values(governanceRoutes(ids)).map(deniedState)));
    });
  }

  // @spec UI-DS-A11Y-001
  test('Program Director: the calendar proposal Sheet opened from SLA settings with "Request change" passes axe in both themes at 1440 and 390 px and closes with nothing sent', async ({ browser }) => {
    test.setTimeout(240_000);
    await auditOverlay(
      (await sessionFor(browser, 'program_director')).page,
      'program_director',
      'calendar proposal Sheet',
      governanceRoutes(ids).settings,
      async (page) => {
        await page.getByRole('main').getByRole('button', { name: /^Request change\b/ }).first().click();
        return overlay(page);
      },
      (page) => page.keyboard.press('Escape'),
    );
  });

  // @spec UI-DS-A11Y-001
  test('Administrator: the Approve decision dialog on the pending request passes axe in both themes at 1440 and 390 px and is cancelled with nothing sent', async ({ browser }) => {
    test.setTimeout(240_000);
    await auditOverlay(
      (await sessionFor(browser, 'administrator')).page,
      'administrator',
      'Approve decision dialog',
      governanceRoutes(ids).request,
      async (page) => {
        await page.getByRole('main').getByRole('button', { name: 'Approve', exact: true }).click();
        return overlay(page);
      },
      (_page, dialog) => dialog.getByRole('button', { name: 'Cancel', exact: true }).click(),
    );
  });

  // @spec UI-DS-A11Y-001
  test('Administrator: the category Sheet opened with "New category" on Breach categories passes axe in both themes at 1440 and 390 px and closes with nothing sent', async ({ browser }) => {
    test.setTimeout(240_000);
    await auditOverlay(
      (await sessionFor(browser, 'administrator')).page,
      'administrator',
      'category Sheet',
      governanceRoutes(ids).categories,
      async (page) => {
        await page.getByRole('main').getByRole('button', { name: 'New category', exact: true }).click();
        return overlay(page);
      },
      (page) => page.keyboard.press('Escape'),
    );
  });

  for (const role of ['administrator', 'program_director', 'qa_lead', 'ops_lead']) {
    // @spec UI-DS-A11Y-006
    test(`${role}: under the WCAG 1.4.12 overrides no text in the DiffCards of both detail pages or the SLA settings definition lists is clipped, and controls keep their heights, at 1440 and 390 px`, async ({ browser }) => {
      test.setTimeout(300_000);
      const session = await sessionFor(browser, role);
      const { settings, request, changeSet } = governanceRoutes(ids);
      for (const visit of atBothWidths([settings, request, changeSet])) {
        await closeOverlays(session.page);
        await openRoute(session.page, visit);
        await expectTextSpacing(session.page, `${role}/${visit.viewport.width}px ${visit.hash}`);
      }
    });
  }
});
