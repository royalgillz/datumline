// The slice-7 crawl in Chromium against the seeded store on port 5174 (build
// slice 7, sub-slice 7c, area C6). Slice 7 adds no route, so the crawl visits
// every slice-7 state of an existing route, for every role that reaches it,
// in both themes, signed in through the real sign-in screen
// (helpers/sessions.js):
//
//   - the Reassign stage owner dialog open on the evaluation page from More
//     actions and in the pipeline side panel from the panel's More actions,
//     for the Administrator and the QA Lead (a seeded submitted QA Lead
//     Review) and the Operational Lead (a seeded assigned_ops record, whose
//     dialog shows the empty-choice line "No other eligible owner for ...",
//     decision G160; the Operational Lead's panel opens on the Team board
//     preset);
//   - for the QA Lead, a seeded draft through EVAL's draft summary, its More
//     actions menu and the Reassign stage owner dialog opened from it;
//   - the SLA attempts section (`?focus=sla`) of the reassignable record, its
//     open attempt row holding "Reassign stage owner" (decision G158), and
//     the `focus=sla` landing for the Program Director;
//   - `#/sla/compliance` with an attempt detail open, and the Overdue figure
//     drill page whose SLA cells render `SlaChip` (decision G167), for every
//     role whose route table entry opens them.
//
// A second test runs three role sessions side by side (DATA-BUILD-010): the
// QAS submits a fresh evaluation through the API, the Administrator
// reassigns its open QA Lead Review from the QA Lead pool to the named QA
// Lead through the API (helpers/reassign-fixtures.js, decision G175), and the
// QA Lead's My Work, owner-lane pipeline, notification center and the
// record's SLA attempts section, and the Administrator's view of the same
// record, are crawled after the reassignment.
//
// Each screen and each opened dialog is checked for console errors and page
// errors (DATA-BUILD-011), exactly one h1, no Skeleton left once the first
// load has settled, controls rendered only through the src/ui primitives and
// record IDs in the ID font stack, the checks of crawl-slice5.spec.js. The
// signed-out session checks before sign-in answer 401, which Chromium logs, so
// each visit resets the watch first, as crawl-slice5.spec.js does. Axe runs in
// a11y-slice7.spec.js. The crawl writes after-screenshots to
// docs/research/slice7/screens/7/after/.
//
// The role crawl sends no write: opening a page, a menu, the side panel or a
// dialog without sending changes nothing, so it may use seeded records
// picked at run time through the API, never by a hard-coded ID. The dark
// theme is applied by setting data-theme="dark" on <html> after each
// navigation, as the slice-4 and slice-5 crawls do.
//
// DATA-BUILD-010 and 011 stay [ ] until the last slice (G174): this file is
// the slice-7 share.
//
// Staged under tests/_pending/slice7/e2e/; the 7c pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice7/` segment (G173), so the
// imports below are relative to that final place. Test data only: the
// accounts are the fictional ones in START-HERE.txt and every reason is
// invented.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT, THEMES } from './helpers/dev-a11y-style.js';
import { reassignedTo } from './helpers/reassign-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice7', 'screens', '7', 'after');
const LIVE_TIMEOUT = 30000;
const ENTRY = 'Reassign stage owner';
const ROLES = ['administrator', 'qa_lead', 'ops_lead', 'program_director'];
const TEAM_BOARD = '#/pipeline?status=assigned_ops,coaching_delivered&lanes=owner';

// src/shell/routes.js imports src/ui/brand.js, whose __APP_VERSION__ only Vite defines, so the route
// table is read in the browser, as crawl-slice5.spec.js does.
const canOpen = (page, user, id) =>
  page.evaluate(
    async ({ caps, routeId }) => {
      const mod = await import('/src/shell/routes.js');
      return mod.canOpenRoute(mod.routeById(routeId), caps);
    },
    { caps: user.capabilities ?? [], routeId: id },
  );

async function getData(page, user, url) {
  const res = await page.request.get(`${BASE_URL}${url}`, { headers: { 'X-Groundline-Expected-User': user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const allows = (record, action) => (record.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

/** A seeded record of `status` with an open attempt the user may reassign (read only here). */
async function reassignable(page, user, status) {
  for (const row of await getData(page, user, `/api/evaluations?status=${status}&limit=50`)) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if (record.status === status && record.activeAttempt && allows(record, 'reassignSlaOwner')) return record;
  }
  return null;
}

/** A seeded record with an open SLA attempt the user reads. */
async function withOpenAttempt(page, user) {
  for (const row of await getData(page, user, '/api/evaluations?status=submitted&limit=50')) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if (record.activeAttempt) return record;
  }
  return null;
}

/** The Overdue figure's drill hash from the My Work KPI rail (the page signInAs lands on). */
async function overdueDrillHash(page) {
  const card = page.locator('[data-slot="kpi-rail"] a[href^="#/insights/drill?key=queue.overdue&"]');
  await expect(card).toHaveCount(1, { timeout: LIVE_TIMEOUT });
  return card.getAttribute('href');
}

const mainOf = (page, sheet = false) => page.getByRole('main', { includeHidden: sheet });
// The dialog titled "Reassign stage owner": with no eligible owner it holds no Reassign button (UI-PAGE-DIALOG-018).
const reassignDialog = (page) => page.getByRole('dialog', { name: ENTRY, exact: true });
const panelOf = (page, id) => page.getByRole('dialog', { name: id, exact: true });
const slaRowButton = (page) => page.locator('#sla').getByRole('button', { name: ENTRY, exact: true });

async function openReassignFromPage(page) {
  await mainOf(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: ENTRY, exact: true }).click();
  await expect(reassignDialog(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
}

const openReassignFromPanel = (id) => async (page) => {
  await panelOf(page, id).getByRole('button', { name: /More actions/i }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: ENTRY, exact: true }).click();
  await expect(reassignDialog(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
};

async function openAttemptDetail(page) {
  // The "Details" opener in the last column; the detail is titled "{evaluation ID}, {stage}, attempt {n}" (RPT-COMPLY-016).
  const attempt = page.locator('[data-section="attempts"]').getByRole('button', { name: /^Details, attempt / }).first();
  await expect(attempt).toBeVisible({ timeout: LIVE_TIMEOUT });
  await attempt.click();
  await expect(page.getByRole('dialog', { name: /^EV-\d+, .+, attempt \d+$/ })).toBeVisible({ timeout: LIVE_TIMEOUT });
}

/**
 * The slice-7 visits of the signed-in user. `ready` lists locator factories
 * that must be visible; `open` opens the slice-7 overlay checked after the
 * screen itself; `extra` is a further check of the open overlay; `shot` names
 * an after-screenshot.
 */
async function visitsFor(page, user, role) {
  const visits = [];
  // Read before any navigation: signInAs leaves the page on My Work.
  const drill = (await canOpen(page, user, 'insights.drill')) ? await overdueDrillHash(page) : null;

  if (role === 'administrator' || role === 'qa_lead' || role === 'ops_lead') {
    const status = role === 'ops_lead' ? 'assigned_ops' : 'submitted';
    const record = await reassignable(page, user, status);
    expect.soft(record, `${role}: the seed has a ${status} record the role may reassign`).not.toBeNull();
    if (record) {
      const empty = role === 'ops_lead' ? (p) => reassignDialog(p).getByText(/^No other eligible owner for Ops Coaching in .+\.$/) : null;
      visits.push({ hash: `#/evaluations/${record.id}`, title: record.id, open: openReassignFromPage, extra: empty, shot: 'reassign-dialog-page' });
      const board = role === 'ops_lead' ? TEAM_BOARD : '#/pipeline?view=board';
      visits.push({
        hash: `${board}${board.includes('?') ? '&' : '?'}peek=${record.id}`,
        title: 'Pipeline',
        sheet: true,
        ready: [(p) => panelOf(p, record.id)],
        open: openReassignFromPanel(record.id),
        extra: empty,
        shot: 'reassign-dialog-side-panel',
      });
      if (role !== 'ops_lead') {
        visits.push({ hash: `#/evaluations/${record.id}?focus=sla`, title: record.id, ready: [(p) => p.locator('#sla table'), slaRowButton], shot: 'sla-attempts' });
      }
    }
  }

  if (role === 'qa_lead') {
    const draft = await reassignable(page, user, 'draft');
    expect.soft(draft, 'the seed has a draft the QA Lead may reassign through the draft summary').not.toBeNull();
    if (draft) visits.push({ hash: `#/evaluations/${draft.id}`, title: draft.id, ready: [(p) => mainOf(p).locator('[data-slot="sla-chip"]')], open: openReassignFromPage, shot: 'draft-summary-reassign' });
  }

  if (role === 'program_director') {
    const record = await withOpenAttempt(page, user);
    expect.soft(record, 'the seed has a record with an open SLA attempt the Program Director reads').not.toBeNull();
    if (record) visits.push({ hash: `#/evaluations/${record.id}?focus=sla`, title: record.id, ready: [(p) => p.locator('#sla table')], shot: 'focus-sla' });
  }

  if (await canOpen(page, user, 'sla.compliance')) {
    visits.push({ hash: '#/sla/compliance', title: 'SLA compliance', ready: [(p) => p.locator('[data-section="attempts"] table')], open: openAttemptDetail, shot: 'sla-compliance-attempt' });
  }
  if (drill) {
    visits.push({ hash: drill, title: 'Figure drill-down', ready: [(p) => mainOf(p).locator('table [data-slot="sla-chip"]')], shot: 'drill-overdue' });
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
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  // The side panel is a modal Sheet: while it is open the page behind it, main included, is aria-hidden.
  await expect(mainOf(page, sheet).getByRole('heading', { level: 1, includeHidden: sheet }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  for (const locate of ready) await expect(locate(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.evaluate(() => document.fonts.ready);
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(500);
}

async function closeOverlays(page) {
  for (let i = 0; i < 4 && (await page.locator('[role="alertdialog"], [role="dialog"], [role="menu"]').count()); i += 1) await page.keyboard.press('Escape');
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
  await expect.poll(() => visibleSkeletons(page), { timeout: LIVE_TIMEOUT, message: `${label}: no Skeleton after the first load` }).toBe(0);
  const offenders = await primitiveOffenders(page);
  expect.soft(offenders.rawControls, `${label}: controls not rendered by a primitive`).toEqual([]);
  expect.soft(offenders.primaryLookLinks, `${label}: primary-button links not rendered by Button`).toEqual([]);
  for (const id of await idFonts(page)) expect.soft(id.family, `${label}: ${id.text}`).toBe(ID_FONT);
  expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
}

const shotPath = (name, role, theme) => path.join(SHOTS_DIR, `${name}-${role}-${theme}-1440.png`);

for (const role of ROLES) {
  for (const theme of THEMES) {
    test.describe(`crawl slice 7: ${role}, ${theme} theme`, () => {
      // @spec DATA-BUILD-011
      test('every slice-7 state the role reaches, with its Reassign dialog, attempt detail or menu open, has one h1, no Skeleton after loading, only primitive controls, IDs in the ID font, and no console error', async ({
        browser,
        browserName,
      }) => {
        test.setTimeout(480_000);
        expect(browserName).toBe('chromium');
        const { context, page, user, watch } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
        try {
          const visits = await visitsFor(page, user, role);
          expect(visits.length, `${role}: slice-7 states to crawl`).toBeGreaterThan(0);
          for (const visit of visits) {
            const label = `${role}/${theme} ${visit.hash}`;
            await closeOverlays(page);
            watch.reset();
            await openRoute(page, visit);
            await applyTheme(page, theme);
            await checkScreen(page, label, watch);
            if (!visit.open) {
              if (visit.shot) await page.screenshot({ path: shotPath(visit.shot, role, theme), fullPage: true });
              continue;
            }
            await visit.open(page);
            if (visit.extra) await expect(visit.extra(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
            await page.waitForTimeout(300);
            await checkScreen(page, `${label} overlay`, watch);
            if (visit.shot) await page.screenshot({ path: shotPath(visit.shot, role, theme), fullPage: false });
            await closeOverlays(page);
          }
        } finally {
          await context.close();
        }
      });
    });
  }
}

test.describe('crawl slice 7: after a reassignment, three role sessions', () => {
  // @spec DATA-BUILD-010, DATA-BUILD-011
  test('after the Administrator reassigns a fresh QA Lead Review to the QA Lead, the QA Lead and Administrator slice-7 screens show no console error', async ({ browser }) => {
    test.setTimeout(300_000);
    const qas = await signInAs(browser, 'qas');
    const admin = await signInAs(browser, 'administrator', { viewport: { width: 1440, height: 900 } });
    const lead = await signInAs(browser, 'qa_lead', { viewport: { width: 1440, height: 900 } });
    try {
      const { id } = await createSubmittedEvaluation(qas.page.request);
      const moved = await reassignedTo(admin.page.request, id, { ownerKind: 'user', ownerUserId: lead.user.id });
      expect(moved.activeAttempt.currentOwner.ownerUserId).toBe(lead.user.id);

      const leadVisits = [
        { hash: '#/work', title: 'My Work', ready: [(p) => mainOf(p).locator(`a[href^="#/evaluations/${id}"]`)], shot: 'my-work-after-reassign' },
        { hash: '#/pipeline?lanes=owner', title: 'Pipeline', ready: [(p) => mainOf(p).locator(`[data-slot="board-card"][data-evaluation-id="${id}"]`)], shot: 'pipeline-owner-lanes-after-reassign' },
        { hash: '#/notifications', title: 'Notifications', ready: [(p) => mainOf(p).locator('li').filter({ hasText: id })], shot: 'notifications-after-reassign' },
        { hash: `#/evaluations/${id}?focus=sla`, title: id, ready: [(p) => p.locator('#sla table')], shot: 'sla-attempts-after-reassign' },
      ];
      for (const [session, role, visits] of [
        [lead, 'qa_lead', leadVisits],
        [admin, 'administrator', [{ hash: `#/evaluations/${id}?focus=sla`, title: id, ready: [(p) => p.locator('#sla table'), slaRowButton] }]],
      ]) {
        // Light first for every visit, then dark: the dark pass sets data-theme after each navigation.
        for (const theme of THEMES) {
          for (const visit of visits) {
            session.watch.reset();
            await openRoute(session.page, visit);
            await applyTheme(session.page, theme);
            await checkScreen(session.page, `${role}/${theme} ${visit.hash} after the reassignment`, session.watch);
            if (visit.shot) await session.page.screenshot({ path: shotPath(visit.shot, role, theme), fullPage: true });
          }
        }
      }
    } finally {
      await lead.context.close();
      await admin.context.close();
      await qas.context.close();
    }
  });
});
