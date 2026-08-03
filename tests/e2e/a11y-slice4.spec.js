// Slice-4 accessibility checks in Chromium against the seeded store on port
// 5174 (build slice 4, sub-slice 4c, area C10), the slice-4 share of
// UI-DS-A11Y-001, UI-DS-A11Y-022 and UI-DS-FEED-012:
//
//   - axe with the WCAG 2.2 AA tags, in both themes, on the slice-4 screens
//     of the crawl: #/evaluations/new, a seeded QAS draft in score mode and
//     at ?step=review, #/deleted, the pipeline side panel (with the Delete
//     draft dialog open for the Administrator), and the Insights Overview
//     and My performance, for the QAS, QA Lead, Administrator and Program
//     Director;
//   - text spacing (the slice-4 share of UI-DS-A11Y-006): with the WCAG
//     1.4.12 overrides applied, no text container on those screens clips its
//     text and every control keeps a 32, 36 or 40 px height (the check of
//     tests/e2e/a11y-slice3.spec.js);
//   - failure announcements: when a slice-4 screen's read fails, or the
//     scoring form's first save fails, the failure is announced through an
//     assertive live region (role="alert" or aria-live="assertive"), and no
//     Skeleton or Spinner stands in place of that error.
//
// Failures are injected with page.route answering 500 INTERNAL_ERROR in the
// error envelope src/data/api.js parses, on the request each screen sends:
// the deleted-only list (GET /api/evaluations with includeDeleted=only,
// decision G69), the record read (GET /api/evaluations/{id}), the review
// step's submitPreview query, the new form's draftConfig query, and the new
// form's create (POST /api/evaluations, so no write reaches the store).
// Chromium logs the 500 responses as console errors, so the failure
// scenarios do not check the console; the crawl does.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt, and the
// MRN below is made up.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const LEAVE_ALONE = 'EV-1150';
const FAILURE_MESSAGE = 'Synthetic failure for the slice-4 announcement check.';
const ROLES = ['qas', 'qa_lead', 'administrator', 'program_director'];

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function getData(page, user, url) {
  const res = await page.request.get(`${BASE_URL}${url}`, { headers: apiHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const allows = (record, action) => (record.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

/** A seeded open draft the user may act on with `action`, EV-1150 last. */
async function seededDraft(page, user, action) {
  const rows = await getData(page, user, '/api/evaluations?status=draft&limit=200');
  const ordered = [...rows.filter((row) => row.id !== LEAVE_ALONE), ...rows.filter((row) => row.id === LEAVE_ALONE)];
  for (const row of ordered) {
    if (row.deleted) continue;
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if (record.status === 'draft' && !record.deleted && allows(record, action)) return record.id;
  }
  return null;
}

/** The slice-4 screens of the role, as in crawl-slice4.spec.js. */
async function visitsFor(page, user, role) {
  const caps = user.capabilities ?? [];
  // The tab reads the sidebar label (UI-NAV-URL-013).
  const visits = [{ hash: '#/insights', title: caps.includes('reports.read') ? 'Overview' : 'My performance' }];
  if (caps.includes('evaluation.author')) visits.push({ hash: '#/evaluations/new', title: 'New evaluation' });
  if (role === 'qas') {
    const draft = await seededDraft(page, user, 'update');
    expect(draft, 'the seeded QAS holds an open draft').not.toBeNull();
    visits.push({ hash: `#/evaluations/${draft}`, title: draft }, { hash: `#/evaluations/${draft}?step=review`, title: draft, ready: '[data-slot="review-step"]' });
  }
  if (caps.includes('evaluation.author') || caps.includes('evaluation.administer')) visits.push({ hash: '#/deleted', title: 'Recently deleted' });
  if (caps.includes('reports.read')) {
    const adminDraft = role === 'administrator' ? await seededDraft(page, user, 'deleteDraft') : null;
    const peek = adminDraft ?? (await getData(page, user, '/api/evaluations?limit=1'))[0]?.id;
    if (peek) visits.push({ hash: `#/pipeline?view=board&peek=${peek}`, title: 'Pipeline', ready: '[role="dialog"]', deleteDialog: Boolean(adminDraft) });
  }
  return visits;
}

async function openRoute(page, { hash, title, ready }) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  // The side panel is a modal Sheet: while it is open the page behind it, main included, is aria-hidden.
  const includeHidden = ready === '[role="dialog"]';
  await expect(page.getByRole('main', { includeHidden }).getByRole('heading', { level: 1, includeHidden }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  if (ready) await expect(page.locator(ready).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
}

async function openDeleteDialog(page) {
  const sheet = page.getByRole('dialog').first();
  const more = sheet.getByRole('button', { name: 'More actions' });
  if (await more.count()) {
    await more.first().click();
    await page.getByRole('menuitem', { name: 'Delete draft' }).click();
  } else {
    await sheet.getByRole('button', { name: 'Delete draft' }).first().click();
  }
  await expect(page.getByRole('alertdialog').or(page.getByRole('dialog', { name: /Delete draft/ })).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.waitForTimeout(300);
}

async function axeViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

for (const role of ROLES) {
  for (const theme of THEMES) {
    test.describe(`slice-4 axe: ${role}, ${theme} theme`, () => {
      // @spec UI-DS-A11Y-001
      test('every slice-4 screen the role can reach, and the Delete draft dialog in the side panel, passes axe with the WCAG 2.2 AA tags', async ({ browser }) => {
        test.setTimeout(420_000);
        const { context, page, user } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
        try {
          const visits = await visitsFor(page, user, role);
          expect(visits.length).toBeGreaterThan(0);
          for (const visit of visits) {
            const label = `${role}/${theme} ${visit.hash}`;
            await closeOverlays(page);
            await openRoute(page, visit);
            await applyTheme(page, theme);
            expect.soft(await axeViolations(page), `${label}: WCAG 2.2 AA violations`).toEqual([]);
            if (visit.deleteDialog) {
              await openDeleteDialog(page);
              expect.soft(await axeViolations(page), `${label} Delete draft dialog: WCAG 2.2 AA violations`).toEqual([]);
              await closeOverlays(page);
            }
          }
        } finally {
          await context.close();
        }
      });
    });
  }
}

const CONTROL_HEIGHTS = [32, 36, 40];
const TEXT_SPACING_CSS =
  '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

/**
 * Under the text-spacing overrides: text containers whose content overflows
 * their box, and controls whose height is not 32, 36 or 40 px (the slice-3
 * check, applied to the slice-4 screens).
 */
function textSpacingFailures(page) {
  return page.evaluate((heights) => {
    const clipped = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const checked = new Set();
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent.trim()) continue;
      let el = node.parentElement;
      if (!el || el.closest('[aria-hidden="true"], script, style')) continue;
      const own = el.getBoundingClientRect();
      if (own.width <= 1 || own.height <= 1) continue; // visually hidden
      for (; el && el !== document.body; el = el.parentElement) {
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
    const controls = [
      ...document.querySelectorAll(
        '[data-slot="button"]:not([data-variant="link"]), [data-slot="input"], [data-slot="select-trigger"], [data-slot="combobox-trigger"]',
      ),
    ].filter((el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]'));
    const offHeight = controls
      .map((el) => ({ el, h: Math.round(el.getBoundingClientRect().height) }))
      .filter(({ h }) => !heights.includes(h))
      .map(({ el, h }) => `${el.getAttribute('data-slot')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}" ${h}px`);
    return { clipped, offHeight };
  }, CONTROL_HEIGHTS);
}

for (const role of ROLES) {
  test.describe(`slice-4 text spacing: ${role}`, () => {
    // @spec UI-DS-A11Y-006
    test('no slice-4 screen the role can reach clips text under the WCAG 1.4.12 overrides, and controls keep their heights', async ({ browser }) => {
      test.setTimeout(420_000);
      const { context, page, user } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
      try {
        const visits = await visitsFor(page, user, role);
        expect(visits.length).toBeGreaterThan(0);
        for (const visit of visits) {
          const label = `${role} ${visit.hash}`;
          await closeOverlays(page);
          await openRoute(page, visit);
          const style = await page.addStyleTag({ content: TEXT_SPACING_CSS });
          await page.waitForTimeout(300);
          const { clipped, offHeight } = await textSpacingFailures(page);
          expect.soft(clipped, `${label}: text clipped under the text-spacing overrides`).toEqual([]);
          expect.soft(offHeight, `${label}: controls off the 32, 36 and 40 px heights`).toEqual([]);
          await style.evaluate((el) => el.remove());
        }
      } finally {
        await context.close();
      }
    });
  });
}

/** A 500 INTERNAL_ERROR in the server's error envelope. */
function fail(route) {
  return route.fulfill({
    status: 500,
    contentType: 'application/json',
    headers: { 'x-request-id': 'req-a11y-slice4' },
    body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: FAILURE_MESSAGE, fields: {}, details: { requestId: 'req-a11y-slice4' } } }),
  });
}

function assertiveFailure(page, extra) {
  const text = new RegExp(`${FAILURE_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|could not be loaded|${extra ?? 'could not be loaded'}`, 'i');
  return page.locator('[role="alert"], [aria-live="assertive"]').filter({ hasText: text });
}

/** The alert is assertive (not polite) and no Skeleton or Spinner is visible in main in its place. */
async function expectAnnouncedWithoutPlaceholder(page, extra) {
  const alert = assertiveFailure(page, extra).first();
  await expect(alert).toBeAttached({ timeout: LIVE_TIMEOUT });
  expect(await alert.evaluate((el) => el.getAttribute('aria-live') === 'polite')).toBe(false);
  await page.waitForTimeout(500);
  const placeholders = await page
    .getByRole('main')
    .evaluate((main) => [...main.querySelectorAll('[data-slot="skeleton"], [data-slot="spinner"]')].filter((el) => el.getClientRects().length > 0).length);
  expect(placeholders, 'no Skeleton or Spinner in place of the error').toBe(0);
}

async function goto(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

const READ_FAILURES = [
  { name: 'Recently deleted list', role: 'qas', hash: () => '#/deleted', matches: (url) => url.pathname === '/api/evaluations' && url.searchParams.get('includeDeleted') === 'only' },
  { name: 'Recently deleted list', role: 'administrator', hash: () => '#/deleted', matches: (url) => url.pathname === '/api/evaluations' && url.searchParams.get('includeDeleted') === 'only' },
  { name: 'draft in score mode', role: 'qas', draft: true, hash: (id) => `#/evaluations/${id}`, matches: (url, id) => url.pathname === `/api/evaluations/${id}` },
  { name: 'review step preview', role: 'qas', draft: true, hash: (id) => `#/evaluations/${id}?step=review`, matches: (url) => url.pathname === '/api/evaluations/queries/submitPreview' },
  { name: 'new form configuration', role: 'qas', hash: () => '#/evaluations/new', matches: (url) => url.pathname === '/api/programs/queries/draftConfig' },
];

for (const failure of READ_FAILURES) {
  test.describe(`slice-4 failure announcement: ${failure.role}, ${failure.name}`, () => {
    // @spec UI-DS-A11Y-022, UI-DS-FEED-012
    test('announces the failed read through an assertive live region with no Skeleton or Spinner in its place', async ({ browser }) => {
      test.setTimeout(180_000);
      const { context, page, user } = await signInAs(browser, failure.role);
      try {
        const id = failure.draft ? await seededDraft(page, user, 'update') : null;
        if (failure.draft) expect(id, 'the seeded QAS holds an open draft').not.toBeNull();
        await page.route(
          (url) => failure.matches(url, id),
          (route) => fail(route),
        );
        await goto(page, failure.hash(id));
        await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expectAnnouncedWithoutPlaceholder(page);
      } finally {
        await context.close();
      }
    });
  });
}

test.describe('slice-4 failure announcement: the scoring form first save', () => {
  // @spec UI-DS-A11Y-022, UI-DS-FEED-012
  test('a failed create is announced assertively as Not saved, with no Skeleton or Spinner in place of the error', async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page } = await signInAs(browser, 'qas');
    try {
      await page.route(
        (url) => url.pathname === '/api/evaluations',
        (route) => (route.request().method() === 'POST' ? fail(route) : route.continue()),
      );
      await goto(page, '#/evaluations/new');
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1 })).toHaveText('New evaluation', { timeout: LIVE_TIMEOUT });
      const details = main.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'Call details', exact: true }) }).last();
      for (const name of ['Care Navigator', 'Encounter type']) {
        await details.getByLabel(name, { exact: true }).click();
        await page.getByRole('option').first().click();
      }
      await details.getByLabel('MRN', { exact: true }).fill('TST-A11Y-4C01');
      const encounter = details.getByLabel('Encounter date and time', { exact: true });
      await encounter.fill('2026-10-07T10:15');
      await encounter.blur();
      await expectAnnouncedWithoutPlaceholder(page, 'Not saved');
    } finally {
      await context.close();
    }
  });
});
