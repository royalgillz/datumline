// Slice-5 accessibility checks in Chromium against the seeded store on port
// 5174 (build slice 5, sub-slice 5c, area A8), the slice-5 share of
// UI-DS-A11Y-001, 004, 006 and 022 and UI-DS-FEED-012:
//
//   - axe with the WCAG 2.2 AA tags, in both themes, on the slice-5 screens
//     of crawl-slice5.spec.js: the recurrence case page, review mode on a
//     submitted evaluation with the context strip, its Versions tab and a
//     `?compare=` pair, the read-mode versions section, the QAS's rework
//     score mode, the pipeline side panel hosting the review panel, the bulk
//     confirm dialogs, the Overview pages with the Why work is returned and
//     Ratings changed in review charts, and the bulk result dialog (on two
//     evaluations the QAS submits for the test, decision G130);
//   - table headers (UI-DS-A11Y-004): every table on those screens, the case
//     occurrences, the version diff card and the bulk result dialog among
//     them, renders its header cells as `th` with a `scope`; the diff card is
//     a table (as tests/unit/primitives/DiffCard.test.jsx fixes), so a
//     comparison must hold one;
//   - text spacing (UI-DS-A11Y-006): with the WCAG 1.4.12 overrides applied,
//     no text container on those screens clips its text and every control
//     keeps a 32, 36 or 40 px height (the check of a11y-slice4.spec.js);
//   - failure announcements (UI-DS-A11Y-022, UI-DS-FEED-012): when a slice-5
//     read fails (the recurrence case, the record in review mode, in rework
//     score mode and in the side panel, the context strip's
//     careNavigatorContext query) or a slice-5 write fails (a review
//     decision, a bulk request), the failure is announced through an
//     assertive live region (role="alert" or aria-live="assertive"), and no
//     Skeleton or Spinner stands in place of that error.
//
// Failures are injected with page.route answering 500 INTERNAL_ERROR in the
// error envelope src/data/api.js parses, on the one request each scenario
// targets, so no failed write reaches the store. The write scenarios act on
// evaluations the QAS submits for the test through
// helpers/review-fixtures.js (decision G130). Chromium logs the 500
// responses as console errors, so the failure scenarios do not check the
// console; the crawl does.
//
// Every spec cited here is partial: this file is the slice-5 share of
// per-slice rules.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const FAILURE_MESSAGE = 'Synthetic failure for the slice-5 announcement check.';
const ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator', 'qas'];
const OVERVIEW_CHART_ROLES = ['qa_lead', 'program_director', 'administrator'];
const REVIEW_ACTION = 'closeNotEscalated';
const BULK_LIST_HASH = '#/evaluations?status=submitted&sort=-evaluationNumber';
const COMMENT = 'Scores match the call; the gaps are minor and need no coaching.';

const canOpen = (page, user, id) =>
  page.evaluate(
    async ({ caps, routeId }) => {
      const mod = await import('/src/shell/routes.js');
      return mod.canOpenRoute(mod.routeById(routeId), caps);
    },
    { caps: user.capabilities ?? [], routeId: id },
  );

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function getData(page, user, url) {
  const res = await page.request.get(`${BASE_URL}${url}`, { headers: apiHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const allows = (record, action) => (record.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

async function reviewable(page, user) {
  for (const row of await getData(page, user, '/api/evaluations?status=submitted&limit=50')) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if (record.status === 'submitted' && allows(record, REVIEW_ACTION)) return record;
  }
  return null;
}

async function reworkedClosed(page, user) {
  for (const row of await getData(page, user, '/api/evaluations?status=closed&limit=50')) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if ((record.reworkHistory ?? []).some((entry) => entry.kind === 'resubmitted') && record.currentVersionNumber >= 2) return record;
  }
  return null;
}

async function ownReturned(page, user) {
  const rows = await getData(page, user, '/api/evaluations?status=returned&limit=50');
  return rows.find((row) => row.assignedQasUserId === user.id && !row.deleted)?.id ?? null;
}

async function firstCase(page, user) {
  const [row] = await getData(page, user, '/api/recurrence-cases?limit=1');
  return row ?? null;
}

const reviewPanel = (page) => page.getByRole('heading', { level: 2, name: 'Review decision' });
const contextStrip = (page) => page.getByRole('region', { name: /: recent context$/ });
const versionsTab = (page) => page.getByRole('main').getByRole('tab', { name: 'Versions', selected: true });

/** The slice-5 screens of the role, as in crawl-slice5.spec.js. `diff` marks a visit whose #versions must hold the diff table. */
async function visitsFor(page, user, role) {
  const visits = [];
  if (OVERVIEW_CHART_ROLES.includes(role)) {
    visits.push({
      hash: '#/insights',
      title: 'Overview',
      ready: [(p) => p.locator('[data-chart-key="return_reasons"]'), (p) => p.locator('[data-chart-key="ratings_changed"]')],
    });
  }
  if (await canOpen(page, user, 'recurrenceCase')) {
    const kase = await firstCase(page, user);
    expect(kase, `${role}: the seed gives the role a recurrence case it can read`).not.toBeNull();
    // The case page is titled by the case display label "{Care Navigator} · {flag code}" (UI-NAV-ROUTE-013, G180).
    visits.push({ hash: `#/recurrence/${kase.id}`, title: new RegExp(` · ${kase.flagCode}( · [A-Z0-9_]+)? · ${PRODUCT}$`), ready: [(p) => p.locator('#occurrences')] });
  }
  const closed = await reworkedClosed(page, user);
  if (role !== 'ops_lead') expect(closed, `${role}: the seed has a reworked closed record the role reads`).not.toBeNull();
  if (closed) {
    visits.push({ hash: `#/evaluations/${closed.id}?compare=1..${closed.currentVersionNumber}`, title: closed.id, ready: [(p) => p.locator('#versions')], diff: true });
  }
  if (role === 'qas') {
    const returned = await ownReturned(page, user);
    expect(returned, 'the seeded QAS holds a returned evaluation').not.toBeNull();
    visits.push({ hash: `#/evaluations/${returned}`, title: new RegExp(`${returned}(?!\\d).* · ${PRODUCT}$`), ready: [(p) => p.locator('#rework-reason')] });
  }
  if (role === 'qa_lead') {
    const record = await reviewable(page, user);
    expect(record, 'the seed has a submitted evaluation the QA Lead may decide').not.toBeNull();
    const n = record.currentVersionNumber ?? 1;
    visits.push(
      { hash: `#/evaluations/${record.id}`, title: record.id, ready: [reviewPanel, contextStrip] },
      { hash: `#/evaluations/${record.id}?tab=versions`, title: record.id, ready: [reviewPanel, versionsTab] },
      { hash: `#/pipeline?view=board&peek=${record.id}`, title: 'Pipeline', sheet: true, ready: [(p) => p.getByRole('dialog').first(), reviewPanel] },
      { hash: '#/evaluations?status=submitted', title: 'Evaluations', bulk: 'Assign to Operations' },
      { hash: '#/evaluations?status=coaching_delivered', title: 'Evaluations', bulk: 'Accept and close' },
    );
    if (n >= 2) visits.push({ hash: `#/evaluations/${record.id}?tab=versions&compare=${n - 1}..${n}`, title: record.id, ready: [reviewPanel, versionsTab], diff: true });
  }
  return visits;
}

async function openRoute(page, { hash, title, ready = [], sheet = false }) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  // A rework form may title itself "Rework of {ID} (version n)", so its visit passes a RegExp.
  await expect(page).toHaveTitle(title instanceof RegExp ? title : `${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  // The side panel is a modal Sheet: while it is open the page behind it, main included, is aria-hidden.
  await expect(page.getByRole('main', { includeHidden: sheet }).getByRole('heading', { level: 1, includeHidden: sheet }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  for (const locate of ready) await expect(locate(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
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

async function openBulkConfirm(page, action) {
  const main = page.getByRole('main');
  const row = main.getByRole('row').filter({ has: page.getByRole('link', { name: /^EV-\d+$/ }) }).first();
  await expect(row, `a row to select for ${action}`).toBeVisible({ timeout: LIVE_TIMEOUT });
  await row.getByRole('checkbox').check();
  await main.getByRole('button', { name: new RegExp(`^${action}`) }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.waitForTimeout(300);
}

/** Bulk-assign two evaluations the QAS submits for the test, leaving the result dialog open. */
async function openBulkResult(qasRequest, page) {
  const ids = [];
  for (let i = 0; i < 2; i += 1) ids.push((await createSubmittedEvaluation(qasRequest)).id);
  await openRoute(page, { hash: BULK_LIST_HASH, title: 'Evaluations' });
  const main = page.getByRole('main');
  for (const id of ids) {
    const row = main.getByRole('row').filter({ has: page.getByRole('link', { name: id, exact: true }) });
    await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
    await row.getByRole('checkbox').check();
  }
  await main.getByRole('button', { name: /^Assign to Operations/ }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible({ timeout: LIVE_TIMEOUT });
  await confirm.getByRole('combobox').click();
  await page.getByRole('option').first().click();
  await confirm.getByRole('button', { name: /^Assign to Operations/ }).click();
  const result = page.getByRole('dialog').filter({ hasText: 'Not applied' });
  await expect(result).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.waitForTimeout(500);
  return result;
}

async function axeViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

for (const role of ROLES) {
  for (const theme of THEMES) {
    test.describe(`slice-5 axe: ${role}, ${theme} theme`, () => {
      // @spec UI-DS-A11Y-001
      test('every slice-5 screen the role can reach, and the bulk confirm dialogs, pass axe with the WCAG 2.2 AA tags', async ({ browser }) => {
        test.setTimeout(480_000);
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
            if (visit.bulk) {
              await openBulkConfirm(page, visit.bulk);
              expect.soft(await axeViolations(page), `${label} ${visit.bulk} confirm dialog: WCAG 2.2 AA violations`).toEqual([]);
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

/**
 * Tables under `root` (visible ones) whose header cells break UI-DS-A11Y-004:
 * a table with no `th`, a `td` in a `thead`, or a `th` without a `scope` of
 * col, row, colgroup or rowgroup. Also returns the number of tables checked.
 */
function tableHeaderFailures(page, root = 'body') {
  return page.evaluate((selector) => {
    const scope = document.querySelector(selector);
    if (!scope) return { tables: 0, failures: [`no ${selector}`] };
    const tables = [...scope.querySelectorAll('table')].filter((t) => t.getClientRects().length > 0 && !t.closest('[aria-hidden="true"]'));
    const failures = [];
    const SCOPES = ['col', 'row', 'colgroup', 'rowgroup'];
    tables.forEach((table, i) => {
      const name = `table ${i + 1} "${(table.getAttribute('aria-label') ?? table.caption?.textContent ?? '').trim().slice(0, 30)}"`;
      const ths = [...table.querySelectorAll('th')];
      if (ths.length === 0) failures.push(`${name}: no th header cell`);
      for (const td of table.querySelectorAll('thead td')) failures.push(`${name}: td "${td.textContent.trim().slice(0, 20)}" in thead`);
      for (const th of ths) {
        if (!SCOPES.includes(th.getAttribute('scope'))) failures.push(`${name}: th "${th.textContent.trim().slice(0, 20)}" scope=${th.getAttribute('scope')}`);
      }
    });
    return { tables: tables.length, failures };
  }, root);
}

for (const role of ROLES) {
  test.describe(`slice-5 table headers: ${role}`, () => {
    // @spec UI-DS-A11Y-004
    test('every table on the slice-5 screens the role can reach (case occurrences, version diff) renders header cells as th with a scope', async ({ browser }) => {
      test.setTimeout(420_000);
      const { context, page, user } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
      try {
        for (const visit of await visitsFor(page, user, role)) {
          const label = `${role} ${visit.hash}`;
          await closeOverlays(page);
          await openRoute(page, visit);
          const { failures } = await tableHeaderFailures(page);
          expect.soft(failures, `${label}: table header cells`).toEqual([]);
          if (visit.diff) {
            const diff = await tableHeaderFailures(page, '#versions');
            expect.soft(diff.tables, `${label}: the version diff card is a table`).toBeGreaterThan(0);
          }
        }
      } finally {
        await context.close();
      }
    });
  });
}

test.describe('slice-5 bulk result dialog: axe and table headers', () => {
  // @spec UI-DS-A11Y-001, UI-DS-A11Y-004
  test('the bulk result dialog passes axe in both themes and renders any table header cells as th with a scope', async ({ browser }) => {
    test.setTimeout(240_000);
    const qas = await signInAs(browser, 'qas');
    const lead = await signInAs(browser, 'qa_lead', { viewport: { width: 1440, height: 900 } });
    try {
      const { page } = lead;
      await openBulkResult(qas.page.request, page);
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        expect.soft(await axeViolations(page), `bulk result dialog, ${theme}: WCAG 2.2 AA violations`).toEqual([]);
      }
      const { failures } = await tableHeaderFailures(page, '[role="dialog"]');
      expect(failures, 'bulk result dialog: table header cells').toEqual([]);
    } finally {
      await lead.context.close();
      await qas.context.close();
    }
  });
});

const CONTROL_HEIGHTS = [32, 36, 40];
const TEXT_SPACING_CSS =
  '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

/**
 * Under the text-spacing overrides: text containers whose content overflows
 * their box, and controls whose height is not 32, 36 or 40 px (the slice-3
 * and slice-4 check, applied to the slice-5 screens).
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

async function expectTextSpacing(page, label) {
  const style = await page.addStyleTag({ content: TEXT_SPACING_CSS });
  await page.waitForTimeout(300);
  const { clipped, offHeight } = await textSpacingFailures(page);
  expect.soft(clipped, `${label}: text clipped under the text-spacing overrides`).toEqual([]);
  expect.soft(offHeight, `${label}: controls off the 32, 36 and 40 px heights`).toEqual([]);
  await style.evaluate((el) => el.remove());
}

for (const role of ROLES) {
  test.describe(`slice-5 text spacing: ${role}`, () => {
    // @spec UI-DS-A11Y-006
    test('no slice-5 screen or bulk confirm dialog the role can reach clips text under the WCAG 1.4.12 overrides, and controls keep their heights', async ({ browser }) => {
      test.setTimeout(420_000);
      const { context, page, user } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
      try {
        const visits = await visitsFor(page, user, role);
        expect(visits.length).toBeGreaterThan(0);
        for (const visit of visits) {
          const label = `${role} ${visit.hash}`;
          await closeOverlays(page);
          await openRoute(page, visit);
          await expectTextSpacing(page, label);
          if (visit.bulk) {
            await openBulkConfirm(page, visit.bulk);
            await expectTextSpacing(page, `${label} ${visit.bulk} confirm dialog`);
            await closeOverlays(page);
          }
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
    headers: { 'x-request-id': 'req-a11y-slice5' },
    body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: FAILURE_MESSAGE, fields: {}, details: { requestId: 'req-a11y-slice5' } } }),
  });
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The failure is announced in `within` (default the page) by an assertive
 * live region (not polite), and no Skeleton or Spinner is visible in
 * `placeholderRoot` (default main) in its place.
 */
async function expectAnnouncedWithoutPlaceholder(page, { within = page, extra, placeholderRoot = page.locator('main') } = {}) {
  const text = new RegExp(`${escapeRe(FAILURE_MESSAGE)}|could not be loaded${extra ? `|${extra}` : ''}`, 'i');
  const alert = within.locator('[role="alert"], [aria-live="assertive"]').filter({ hasText: text }).first();
  await expect(alert).toBeAttached({ timeout: LIVE_TIMEOUT });
  expect(await alert.evaluate((el) => el.getAttribute('aria-live') === 'polite')).toBe(false);
  await page.waitForTimeout(500);
  const placeholders = await placeholderRoot.evaluateAll(
    (roots) =>
      roots.flatMap((root) => [...root.querySelectorAll('[data-slot="skeleton"], [data-slot="spinner"]')].filter((el) => el.getClientRects().length > 0)).length,
  );
  expect(placeholders, 'no Skeleton or Spinner in place of the error').toBe(0);
}

async function goto(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

/** The read failures: `pick` finds the record or case, `matches` the request to fail. */
const READ_FAILURES = [
  {
    name: 'recurrence case page',
    role: 'qa_lead',
    pick: async (page, user) => (await firstCase(page, user))?.id ?? null,
    hash: (id) => `#/recurrence/${id}`,
    matches: (url, id) => url.pathname === `/api/recurrence-cases/${id}`,
  },
  {
    name: 'record in review mode',
    role: 'qa_lead',
    pick: async (page, user) => (await reviewable(page, user))?.id ?? null,
    hash: (id) => `#/evaluations/${id}`,
    matches: (url, id) => url.pathname === `/api/evaluations/${id}`,
  },
  {
    name: 'record in rework score mode',
    role: 'qas',
    pick: ownReturned,
    hash: (id) => `#/evaluations/${id}`,
    matches: (url, id) => url.pathname === `/api/evaluations/${id}`,
  },
  {
    name: 'record in the pipeline side panel',
    role: 'qa_lead',
    sheet: true,
    pick: async (page, user) => (await reviewable(page, user))?.id ?? null,
    hash: (id) => `#/pipeline?view=board&peek=${id}`,
    matches: (url, id) => url.pathname === `/api/evaluations/${id}`,
  },
];

for (const failure of READ_FAILURES) {
  test.describe(`slice-5 failure announcement: ${failure.role}, ${failure.name}`, () => {
    // @spec UI-DS-A11Y-022, UI-DS-FEED-012
    test('announces the failed read through an assertive live region with no Skeleton or Spinner in its place', async ({ browser }) => {
      test.setTimeout(180_000);
      const { context, page, user } = await signInAs(browser, failure.role);
      try {
        const id = await failure.pick(page, user);
        expect(id, `the seed has a ${failure.name} for ${failure.role}`).not.toBeNull();
        await page.route(
          (url) => failure.matches(url, id),
          (route) => fail(route),
        );
        await goto(page, failure.hash(id));
        await expect(page.getByRole('main', { includeHidden: Boolean(failure.sheet) }).getByRole('heading', { level: 1, includeHidden: Boolean(failure.sheet) }).first()).toBeVisible({
          timeout: LIVE_TIMEOUT,
        });
        if (failure.sheet) {
          const sheet = page.getByRole('dialog').first();
          await expect(sheet).toBeVisible({ timeout: LIVE_TIMEOUT });
          await expectAnnouncedWithoutPlaceholder(page, { within: sheet, placeholderRoot: sheet });
        } else {
          await expectAnnouncedWithoutPlaceholder(page);
        }
      } finally {
        await context.close();
      }
    });
  });
}

test.describe('slice-5 failure announcement: qa_lead, the context strip query', () => {
  // @spec UI-DS-A11Y-022, UI-DS-FEED-012
  test('a failed careNavigatorContext query is announced assertively in the strip, with no Skeleton or Spinner in the strip in place of the error, while the review panel stays', async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const { context, page, user } = await signInAs(browser, 'qa_lead');
    try {
      const record = await reviewable(page, user);
      expect(record, 'the seed has a submitted evaluation the QA Lead may decide').not.toBeNull();
      await page.route(
        (url) => url.pathname === '/api/reports/queries/careNavigatorContext',
        (route) => fail(route),
      );
      await goto(page, `#/evaluations/${record.id}`);
      await expect(reviewPanel(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
      const strip = contextStrip(page);
      await expect(strip).toBeVisible({ timeout: LIVE_TIMEOUT });
      await expectAnnouncedWithoutPlaceholder(page, { within: strip, placeholderRoot: strip });
      await expect(strip.getByRole('button', { name: 'Retry' }).first()).toBeVisible();
      await expect(reviewPanel(page)).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

test.describe('slice-5 failure announcement: qa_lead, a review decision', () => {
  // @spec UI-DS-A11Y-022, UI-DS-FEED-012
  test('a failed Close, not escalated is announced assertively in the page, with no Skeleton or Spinner in place of the error', async ({ browser }) => {
    test.setTimeout(180_000);
    const qas = await signInAs(browser, 'qas');
    const lead = await signInAs(browser, 'qa_lead');
    try {
      const { id } = await createSubmittedEvaluation(qas.page.request, { severity: 'medium' });
      const { page } = lead;
      await page.route(
        (url) => url.pathname === `/api/evaluations/${id}/actions/${REVIEW_ACTION}`,
        (route) => (route.request().method() === 'POST' ? fail(route) : route.continue()),
      );
      await goto(page, `#/evaluations/${id}`);
      await expect(reviewPanel(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
      const panel = page.getByRole('main').locator('[data-shortcut-region]').filter({ has: reviewPanel(page) });
      await panel.getByRole('radio', { name: /^Close, not escalated/ }).click();
      await panel.getByRole('textbox', { name: /^Comment/i }).fill(COMMENT);
      await panel.getByRole('button', { name: 'Close, not escalated', exact: true }).click();
      await expectAnnouncedWithoutPlaceholder(page, { extra: 'Not saved|could not be (saved|applied|completed)' });
    } finally {
      await lead.context.close();
      await qas.context.close();
    }
  });
});

test.describe('slice-5 failure announcement: qa_lead, a bulk request', () => {
  // @spec UI-DS-A11Y-022, UI-DS-FEED-012
  test('a failed bulk Assign to Operations is announced assertively in the result dialog as nothing applied, with no Skeleton or Spinner in place of the error', async ({ browser }) => {
    test.setTimeout(180_000);
    const qas = await signInAs(browser, 'qas');
    const lead = await signInAs(browser, 'qa_lead');
    try {
      const { id } = await createSubmittedEvaluation(qas.page.request);
      const { page } = lead;
      await page.route(
        (url) => url.pathname === '/api/evaluations/actions/bulkAssignToOperations',
        (route) => (route.request().method() === 'POST' ? fail(route) : route.continue()),
      );
      await goto(page, BULK_LIST_HASH);
      const main = page.getByRole('main');
      const row = main.getByRole('row').filter({ has: page.getByRole('link', { name: id, exact: true }) });
      await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
      await row.getByRole('checkbox').check();
      await main.getByRole('button', { name: /^Assign to Operations/ }).click();
      const confirm = page.getByRole('alertdialog');
      await expect(confirm).toBeVisible({ timeout: LIVE_TIMEOUT });
      await confirm.getByRole('combobox').click();
      await page.getByRole('option').first().click();
      await confirm.getByRole('button', { name: /^Assign to Operations/ }).click();
      const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: /Nothing was applied/i }).first();
      await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
      await expectAnnouncedWithoutPlaceholder(page, { within: dialog, extra: 'Nothing was applied', placeholderRoot: dialog });
    } finally {
      await lead.context.close();
      await qas.context.close();
    }
  });
});
