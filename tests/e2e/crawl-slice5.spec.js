// The slice-5 crawl in Chromium against the seeded store on port 5174 (build
// slice 5, sub-slice 5c, area A8): every new or changed slice-5 screen for
// every role that can reach it, in both themes, signed in through the real
// sign-in screen (helpers/sessions.js):
//
//   - the read-mode recurrence case page #/recurrence/:id for the QA Lead,
//     Operational Lead, Program Director and Administrator (the roles whose
//     route table entry `recurrenceCase` opens);
//   - for the QA Lead, a seeded submitted evaluation in `review` mode with
//     the review decision panel and the Care Navigator context strip, the
//     same record on its Versions tab, and on its Versions tab with a typed
//     `?compare=` pair;
//   - the read-mode versions section of a reworked closed record at
//     `?compare=1..n`, for every role that reads one;
//   - for the QAS, a returned evaluation of their own in rework score mode
//     (the rework banner `#rework-reason`, decision G123);
//   - for the QA Lead, the pipeline board and table, the board with the side
//     panel open on a submitted card (the hosted review panel), and the bulk
//     confirm dialogs (Assign to Operations on a submitted row and Accept and
//     close on a coaching_delivered row of the Evaluations list);
//   - the Overview pages of the QA Lead, Program Director and Administrator
//     with the Why work is returned (`return_reasons`) and Ratings changed in
//     review (`ratings_changed`) charts (decision G116);
//   - the bulk result dialog, in a separate test that writes: the QAS submits
//     two evaluations of its own through the API (decision G130,
//     helpers/review-fixtures.js) and the QA Lead bulk-assigns them.
//
// Each screen is checked for console errors and page errors (DATA-BUILD-011),
// exactly one h1, the browser title, no Skeleton left once the first load has
// settled (UI-DS-FEED-011), controls rendered only through the src/ui
// primitives (UI-DS-PRIM-017) and record IDs in the ID font stack
// (UI-DS-STYLE-003). Axe, table headers, text spacing and failure
// announcements run in a11y-slice5.spec.js. In the light and dark themes the
// crawl also writes the after-screenshots of the 5c before set (the pipeline
// board and table and the side panel as QA Lead, #/evaluations as QA Lead,
// the Overview pages as QA Lead, Program Director and Administrator) to
// docs/research/slice5/screens/5c/after/.
//
// The role crawl sends no write: opening a page, a tab, the side panel or a
// confirm dialog without confirming changes nothing (decision G130:
// read-only scenarios may use seeded records). Records are picked at run time
// through the API, never by a hard-coded ID.
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, as the slice-4
// crawl does.
//
// Every spec cited here is partial: this file is the slice-5 share of
// per-slice rules.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT, THEMES } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice5', 'screens', '5c', 'after');
const LIVE_TIMEOUT = 30000;
const REVIEW_ACTION = 'closeNotEscalated';
const OVERVIEW_CHART_ROLES = ['qa_lead', 'program_director', 'administrator'];
const BULK_LIST_HASH = '#/evaluations?status=submitted&sort=-evaluationNumber';

// src/shell/routes.js imports src/ui/brand.js, whose __APP_VERSION__ only Vite defines, so the route
// table is read in the browser, as crawl-slice4.spec.js does.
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

/** A seeded submitted evaluation the QA Lead may decide (read only here). */
async function reviewable(page, user) {
  for (const row of await getData(page, user, '/api/evaluations?status=submitted&limit=50')) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if (record.status === 'submitted' && allows(record, REVIEW_ACTION)) return record;
  }
  return null;
}

/** A closed record the user reads that was resubmitted after rework, so it has two or more versions. */
async function reworkedClosed(page, user) {
  for (const row of await getData(page, user, '/api/evaluations?status=closed&limit=50')) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if ((record.reworkHistory ?? []).some((entry) => entry.kind === 'resubmitted') && record.currentVersionNumber >= 2) return record;
  }
  return null;
}

/** A returned evaluation assigned to the QAS. */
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

/**
 * The slice-5 visits of the signed-in user. `ready` lists locator factories
 * that must be visible; `shot` names an after-screenshot of the 5c before
 * set; `bulk` opens a bulk confirm dialog after the screen is checked.
 */
async function visitsFor(page, user, role) {
  const visits = [];

  if (OVERVIEW_CHART_ROLES.includes(role)) {
    visits.push({
      hash: '#/insights',
      title: 'Overview',
      ready: [(p) => p.locator('[data-chart-key="return_reasons"]'), (p) => p.locator('[data-chart-key="ratings_changed"]')],
      shot: 'insights',
    });
  }

  if (await canOpen(page, user, 'recurrenceCase')) {
    const kase = await firstCase(page, user);
    expect.soft(kase, `${role}: the seed gives the role a recurrence case it can read`).not.toBeNull();
    // The case page is titled by the case display label "{Care Navigator} · {flag code}" (UI-NAV-ROUTE-013, G180).
    if (kase) visits.push({ hash: `#/recurrence/${kase.id}`, title: new RegExp(` · ${kase.flagCode}( · [A-Z0-9_]+)? · ${PRODUCT}$`), ready: [(p) => p.locator('#occurrences')] });
  }

  const closed = await reworkedClosed(page, user);
  if (['qa_lead', 'program_director', 'administrator', 'qas'].includes(role)) {
    expect.soft(closed, `${role}: the seed has a reworked closed record the role reads`).not.toBeNull();
  }
  if (closed) {
    visits.push({ hash: `#/evaluations/${closed.id}?compare=1..${closed.currentVersionNumber}`, title: closed.id, ready: [(p) => p.locator('#versions')] });
  }

  if (role === 'qas') {
    const returned = await ownReturned(page, user);
    expect.soft(returned, 'the seeded QAS holds a returned evaluation').not.toBeNull();
    if (returned) visits.push({ hash: `#/evaluations/${returned}`, title: new RegExp(`${returned}(?!\\d).* · ${PRODUCT}$`), ready: [(p) => p.locator('#rework-reason')] });
  }

  if (role === 'qa_lead') {
    const record = await reviewable(page, user);
    expect.soft(record, 'the seed has a submitted evaluation the QA Lead may decide').not.toBeNull();
    if (record) {
      const n = record.currentVersionNumber ?? 1;
      const pair = n >= 2 ? `${n - 1}..${n}` : '1..2';
      visits.push(
        { hash: `#/evaluations/${record.id}`, title: record.id, ready: [reviewPanel, contextStrip] },
        { hash: `#/evaluations/${record.id}?tab=versions`, title: record.id, ready: [reviewPanel, versionsTab] },
        { hash: `#/evaluations/${record.id}?tab=versions&compare=${pair}`, title: record.id, ready: [reviewPanel, versionsTab] },
      );
    }
    visits.push(
      { hash: '#/pipeline?view=board', title: 'Pipeline', shot: 'pipeline-board' },
      { hash: '#/pipeline?view=table', title: 'Pipeline', shot: 'pipeline-table' },
    );
    if (record) {
      visits.push({ hash: `#/pipeline?view=board&peek=${record.id}`, title: 'Pipeline', sheet: true, ready: [(p) => p.getByRole('dialog').first(), reviewPanel], shot: 'pipeline-side-panel' });
    }
    visits.push(
      { hash: '#/evaluations?status=submitted', title: 'Evaluations', shot: 'evaluations', bulk: 'Assign to Operations' },
      { hash: '#/evaluations?status=coaching_delivered', title: 'Evaluations', bulk: 'Accept and close' },
    );
  }

  return visits;
}

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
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
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(500);
}

/** Select the first evaluation row of the list and open the bulk confirm dialog named `action`. */
async function openBulkConfirm(page, action) {
  const main = page.getByRole('main');
  const row = main.getByRole('row').filter({ has: page.getByRole('link', { name: /^EV-\d+$/ }) }).first();
  await expect(row, `a row to select for ${action}`).toBeVisible({ timeout: LIVE_TIMEOUT });
  await row.getByRole('checkbox').check();
  await main.getByRole('button', { name: new RegExp(`^${action}`) }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.waitForTimeout(300);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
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

/** Visible Skeletons on the page. */
function visibleSkeletons(page) {
  return page.evaluate(() => [...document.querySelectorAll('[data-slot="skeleton"]')].filter((el) => el.getClientRects().length > 0).length);
}

async function checkScreen(page, label, watch) {
  expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
  await expect.poll(() => visibleSkeletons(page), { timeout: LIVE_TIMEOUT, message: `${label}: no Skeleton after the first load` }).toBe(0);
  const offenders = await primitiveOffenders(page);
  expect.soft(offenders.rawControls, `${label}: controls not rendered by a primitive`).toEqual([]);
  expect.soft(offenders.primaryLookLinks, `${label}: primary-button links not rendered by Button`).toEqual([]);
  for (const id of await idFonts(page)) expect.soft(id.family, `${label}: ${id.text}`).toBe(ID_FONT);
  expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
}

const shotPath = (name, role, theme) => path.join(SHOTS_DIR, `${name}-${role}-${theme}-1440.png`);

for (const role of ROLE_KEYS) {
  for (const theme of THEMES) {
    test.describe(`crawl slice 5: ${role}, ${theme} theme`, () => {
      // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
      test('every slice-5 screen the role can reach has one h1, no Skeleton after loading, only primitive controls, IDs in the ID font, and no console error', async ({
        browser,
        browserName,
      }) => {
        test.setTimeout(480_000);
        expect(browserName).toBe('chromium');
        const { context, page, user, watch } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
        try {
          for (const visit of await visitsFor(page, user, role)) {
            const label = `${role}/${theme} ${visit.hash}`;
            await closeOverlays(page);
            watch.reset();
            await openRoute(page, visit);
            await applyTheme(page, theme);
            await checkScreen(page, label, watch);
            if (visit.shot) await page.screenshot({ path: shotPath(visit.shot, role, theme), fullPage: true });

            if (visit.bulk) {
              const dialogLabel = `${label} ${visit.bulk} confirm dialog`;
              watch.reset();
              await openBulkConfirm(page, visit.bulk);
              await checkScreen(page, dialogLabel, watch);
              await page.screenshot({ path: shotPath(`bulk-confirm-${visit.bulk.toLowerCase().replace(/\s+/g, '-')}`, role, theme), fullPage: false });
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

test.describe('crawl slice 5: the bulk result dialog', () => {
  // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('the bulk result dialog after a bulk Assign to Operations of two fresh evaluations, in both themes, has one h1, only primitive controls and no console error', async ({ browser }) => {
    test.setTimeout(240_000);
    const qas = await signInAs(browser, 'qas');
    const lead = await signInAs(browser, 'qa_lead', { viewport: { width: 1440, height: 900 } });
    try {
      const ids = [];
      for (let i = 0; i < 2; i += 1) ids.push((await createSubmittedEvaluation(qas.page.request)).id);

      const { page, watch } = lead;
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
      watch.reset();
      await confirm.getByRole('button', { name: /^Assign to Operations/ }).click();

      const result = page.getByRole('dialog').filter({ hasText: 'Not applied' });
      await expect(result).toBeVisible({ timeout: LIVE_TIMEOUT });
      await page.waitForTimeout(500);
      for (const theme of THEMES) {
        await applyTheme(page, theme);
        await checkScreen(page, `qa_lead/${theme} bulk result dialog`, watch);
        await page.screenshot({ path: shotPath('bulk-result', 'qa_lead', theme), fullPage: false });
      }
    } finally {
      await lead.context.close();
      await qas.context.close();
    }
  });
});
