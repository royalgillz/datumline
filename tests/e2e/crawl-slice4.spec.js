// The slice-4 crawl in Chromium against the seeded store on port 5174 (build
// slice 4, sub-slice 4c, area C10): every new or changed slice-4 screen for
// every role that can reach it, in both themes, signed in through the real
// sign-in screen (helpers/sessions.js):
//
//   - My Work and the Insights page (Overview, or My performance for the QAS
//     and Operational Personnel), which carry the slice-4 top bar with the
//     save-status indicator, for all six roles;
//   - #/evaluations/new for the roles holding evaluation.author;
//   - a seeded draft of the QAS's own in score mode, and the same draft at
//     ?step=review;
//   - a seeded draft for the Administrator (the page with More actions);
//   - #/deleted (Recently deleted) for the roles that may open it;
//   - the pipeline board with the side panel open (peek) for the roles
//     holding reports.read, and for the Administrator the Delete draft
//     dialog open inside the side panel on a Draft card.
//
// Each screen is checked for console errors and page errors, exactly one h1,
// the browser title, no Skeleton left once the first load has settled
// (UI-DS-FEED-011), controls rendered only through the src/ui primitives
// (UI-DS-PRIM-017, the 3d crawl's rule) and record IDs in the ID font stack
// (UI-DS-STYLE-003). Axe runs in a11y-slice4.spec.js. In the light theme the
// crawl also takes screenshots of the 4c screens into test-results/crawl-slice4/
// (ignored, emptied by each Playwright run), so a run never overwrites the
// sub-slice evidence in docs/research/slice4/screens/4c/after/.
//
// The crawl sends no write: opening a form, the review step (a read-only
// submitPreview query) and a dialog without confirming change nothing.
// Drafts are picked at run time, leaving EV-1150 (submitted by
// notifications.spec.js) alone.
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, as the 3d crawl
// does.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT, THEMES } from './helpers/dev-a11y-style.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const SHOTS_DIR = path.join(REPO_ROOT, 'test-results', 'crawl-slice4');
const LEAVE_ALONE = 'EV-1150';
const LIVE_TIMEOUT = 30000;

// src/shell/routes.js imports src/ui/brand.js, whose __APP_VERSION__ only Vite defines, so the route
// table is read in the browser, as crawl-slice3.spec.js does.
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

/** A seeded open draft the user may act on with `action` (QAS: their own; Administrator: deleteDraft). */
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

async function firstEvaluationId(page, user) {
  const [row] = await getData(page, user, '/api/evaluations?limit=1');
  return row?.id ?? null;
}

/** The slice-4 visits of the signed-in user. `shot` names the after-screenshot of the 4c before set. */
async function visitsFor(page, user, role) {
  const visits = [
    { hash: '#/work', title: 'My Work' },
    // The tab reads the sidebar label (UI-NAV-URL-013).
    { hash: '#/insights', title: (user.capabilities ?? []).includes('reports.read') ? 'Overview' : 'My performance', shot: ['program_director', 'administrator', 'qas'].includes(role) ? 'insights' : null },
  ];
  if (await canOpen(page, user, 'evaluations.new')) visits.push({ hash: '#/evaluations/new', title: 'New evaluation' });
  if (role === 'qas') {
    const draft = await seededDraft(page, user, 'update');
    expect.soft(draft, 'the seeded QAS holds an open draft').not.toBeNull();
    if (draft) {
      visits.push(
        { hash: `#/evaluations/${draft}`, title: draft, shot: 'draft-more-actions' },
        { hash: `#/evaluations/${draft}?step=review`, title: draft, shot: 'review-step', ready: '[data-slot="review-step"]' },
      );
    }
  }
  let adminDraft = null;
  if (role === 'administrator') {
    adminDraft = await seededDraft(page, user, 'deleteDraft');
    expect.soft(adminDraft, 'the Administrator can delete a seeded draft').not.toBeNull();
    if (adminDraft) visits.push({ hash: `#/evaluations/${adminDraft}`, title: adminDraft, shot: 'draft-more-actions' });
  }
  if (await canOpen(page, user, 'deleted')) visits.push({ hash: '#/deleted', title: 'Recently deleted', shot: 'deleted' });
  if ((user.capabilities ?? []).includes('reports.read')) {
    visits.push({ hash: '#/pipeline?view=board', title: 'Pipeline', shot: ['administrator', 'qa_lead'].includes(role) ? 'pipeline-board' : null });
    const peek = adminDraft ?? (await firstEvaluationId(page, user));
    if (peek) {
      visits.push({
        hash: `#/pipeline?view=board&peek=${peek}`,
        title: 'Pipeline',
        ready: '[role="dialog"]',
        shot: ['administrator', 'qa_lead'].includes(role) ? 'pipeline-side-panel' : null,
        deleteDialog: role === 'administrator' && Boolean(adminDraft),
      });
    }
  }
  return visits;
}

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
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
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(500);
}

/** Open the Delete draft dialog inside the open side panel, from its More actions menu or card action. */
async function openDeleteDialog(page) {
  const sheet = page.getByRole('dialog').first();
  const more = sheet.getByRole('button', { name: 'More actions' });
  if (await more.count()) {
    await more.first().click();
    await page.getByRole('menuitem', { name: 'Delete draft' }).click();
  } else {
    await sheet.getByRole('button', { name: 'Delete draft' }).first().click();
  }
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: /Delete draft/ }));
  await expect(dialog.first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.waitForTimeout(300);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
}

/** The 3d crawl's rule: visible controls with no data-slot and no Radix or cmdk marker, and primary-look links not rendered by Button. */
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

for (const role of ROLE_KEYS) {
  for (const theme of THEMES) {
    test.describe(`crawl slice 4: ${role}, ${theme} theme`, () => {
      // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
      test('every slice-4 screen the role can reach has one h1, no Skeleton after loading, only primitive controls, IDs in the ID font, and no console error', async ({
        browser,
        browserName,
      }) => {
        test.setTimeout(420_000);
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
            if (theme === 'light' && visit.shot) await page.screenshot({ path: path.join(SHOTS_DIR, `${visit.shot}-${role}-1440.png`), fullPage: true });

            if (visit.deleteDialog) {
              const dialogLabel = `${label} Delete draft dialog`;
              watch.reset();
              await openDeleteDialog(page);
              await checkScreen(page, dialogLabel, watch);
              if (theme === 'light') await page.screenshot({ path: path.join(SHOTS_DIR, `pipeline-delete-dialog-${role}-1440.png`), fullPage: true });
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
