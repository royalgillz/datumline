// Slice-8 axe checks in Chromium against the seeded store on port 5174 (build
// slice 8, sub-slice 8, area A10): axe with the WCAG 2.2 AA tags, in both
// themes, at 1440 and 390 px, on the slice-8 screens of crawl-slice8.spec.js,
// following a11y-slice5.spec.js and a11y-slice6.spec.js:
//
//   - the Recurrence case list at #/recurrence (decision G188), for the QA
//     Lead and the Operational Lead, whose visible sets differ;
//   - the recurrence case page with the case action panel open (G184): the
//     QA Lead on a fresh `action_logged` case (Add note, Route to leadership)
//     and the Operational Lead on the same case once routed (Log completion
//     evidence);
//   - the Route to leadership ConfirmDialog (G182, G183), opened from the QA
//     Lead's panel and cancelled, so nothing is sent from the page.
//
// The case is fresh (decision G197): helpers/recurrence-fixtures.js picks a
// Care Navigator 8 or 9 and flag pair with no case and opens a case with
// three occurrences (a routing tier); logAction and route go through the API
// as the QA Lead, as RECUR's action endpoints take them. No note is typed
// (Route takes an optional note), so no unsaved-changes guard fires.
//
// UI-DS-A11Y-001 is cited partially: this file is the slice-8 share of a
// per-slice rule. The area's own spec, DATA-BUILD-011, is cited by
// crawl-slice8.spec.js.
//
// Staged under tests/_pending/slice8/e2e/; the sub-slice 8 pre-flight moves it
// to tests/e2e/ by removing the `_pending/slice8/` segment, so the imports
// below are relative to that final place. helpers/recurrence-fixtures.js is
// written by area A9 at its live path; the pre-flight re-checks the calls
// below against its final signatures. Test data only: the accounts are the
// fictional ones in START-HERE.txt.
import crypto from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { freeCasePair, openCaseWith } from './helpers/recurrence-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const VIEWPORTS = [WIDE, NARROW];
const ROUTE = 'Route to leadership';
const ACTION_NOTE = 'Formal retraining booked with the Care Navigator for next week.';
const ROUTE_NOTE = 'Routed to Operations leadership for the retraining session.';

test.describe.configure({ mode: 'serial' });

let lead;
let kase;

const casePanel = (p) => p.locator('#main-content #case-actions');
// The panel offers an action as a radio card named by its label (G184).
const panelOffers = (label) => (p) => casePanel(p).getByRole('radio', { name: new RegExp(`^${label}`) });

/** One RECUR case action through the API as the QA Lead, with the bound version and an Idempotency-Key. */
async function caseAction(session, record, action, body) {
  const res = await session.page.request.post(`${BASE_URL}/api/recurrence-cases/${record.id}/actions/${action}`, {
    headers: {
      Origin: BASE_URL,
      'Content-Type': 'application/json',
      'X-Groundline-Expected-User': session.user.id,
      'Idempotency-Key': crypto.randomUUID(),
    },
    data: { baseVersion: record.version, ...body },
  });
  const text = await res.text();
  expect(res.status(), `${action} on ${record.id}: ${text}`).toBe(200);
  return JSON.parse(text).data;
}

const listVisits = () => VIEWPORTS.map((viewport) => ({ hash: '#/recurrence', title: 'Recurrence cases', viewport }));

function caseVisits(record, offers) {
  return VIEWPORTS.map((viewport) => ({
    hash: `#/recurrence/${record.id}`,
    title: new RegExp(` · ${record.flagCode}( · [A-Z0-9_]+)? · ${PRODUCT}$`),
    viewport,
    ready: [casePanel, panelOffers(offers)],
  }));
}

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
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
  await expect(page).toHaveTitle(title instanceof RegExp ? title : `${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  for (const locate of ready) await expect(locate(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

async function axeViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

/** Run axe on every screen in both themes. */
async function audit(page, role, visits) {
  for (const theme of THEMES) {
    for (const visit of visits) {
      await closeOverlays(page);
      await openRoute(page, visit);
      await applyTheme(page, theme);
      expect.soft(await axeViolations(page), `${role}/${theme}/${visit.viewport.width}px ${visit.hash}: WCAG 2.2 AA violations`).toEqual([]);
    }
  }
}

/** Choose Route to leadership in the panel and press its button, leaving the ConfirmDialog open. */
async function openRouteConfirm(page) {
  const panel = casePanel(page);
  const card = panel.getByRole('radio', { name: new RegExp(`^${ROUTE}`) });
  if ((await card.getAttribute('aria-checked')) !== 'true') await card.click();
  await panel.getByRole('button', { name: ROUTE, exact: true }).click();
  // Titled by the action and the case label, "Route {case label} to leadership?" (UI-PAGE-RECUR-040).
  const dialog = page.getByRole('alertdialog', { name: /^Route .+ to leadership\?$/ });
  await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.waitForTimeout(300);
  return dialog;
}

// @irreversible: its setup closes three new evaluations and opens and routes a recurrence case, which no later scenario can restore, so it runs in chromium-last (DATA-SEAM-021, G197).
test.describe('slice-8 axe', { tag: '@irreversible' }, () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    lead = await signInAs(browser, 'qa_lead', { viewport: WIDE });
    // CF-03 like crawl-slice8.spec.js, which may run at the same time: nth 1 takes another Care Navigator (G197).
    const pair = await freeCasePair(lead.page.request, { flagCode: 'CF-03', nth: 1 });
    const opened = await openCaseWith(lead.page.request, { careNavigator: pair.careNavigatorId, flagCode: pair.flagCode, count: 3 });
    kase = await caseAction(lead, opened, 'logAction', { note: ACTION_NOTE });
    expect(kase.status, 'the fresh case has its action logged').toBe('action_logged');
  });

  test.afterAll(async () => {
    await lead?.context.close();
  });

  // @spec UI-DS-A11Y-001
  test('QA Lead: the case list and the action_logged case with the action panel open, at 1440 and 390 px, pass axe with the WCAG 2.2 AA tags in both themes', async () => {
    test.setTimeout(360_000);
    await audit(lead.page, 'qa_lead', [...listVisits(), ...caseVisits(kase, ROUTE)]);
  });

  // @spec UI-DS-A11Y-001
  test('QA Lead: the Route to leadership ConfirmDialog passes axe with the WCAG 2.2 AA tags in both themes and is cancelled with nothing sent', async () => {
    test.setTimeout(240_000);
    const { page } = lead;
    const sent = [];
    const onRequest = (req) => {
      if (req.method() === 'POST' && req.url().includes('/api/recurrence-cases/')) sent.push(req.url());
    };
    page.on('request', onRequest);
    try {
      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          await closeOverlays(page);
          await openRoute(page, caseVisits(kase, ROUTE).find((v) => v.viewport === viewport));
          await applyTheme(page, theme);
          const dialog = await openRouteConfirm(page);
          expect.soft(await axeViolations(page), `qa_lead/${theme}/${viewport.width}px Route confirm dialog: WCAG 2.2 AA violations`).toEqual([]);
          await dialog.getByRole('button', { name: 'Cancel' }).click();
          await expect(page.getByRole('alertdialog')).toHaveCount(0);
        }
      }
      expect(sent, 'opening and cancelling the confirmation sends no case action').toEqual([]);
    } finally {
      page.off('request', onRequest);
    }
  });

  // @spec UI-DS-A11Y-001
  test('Operational Lead: the case list and the routed case with the action panel open, at 1440 and 390 px, pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(360_000);
    kase = await caseAction(lead, kase, 'route', { note: ROUTE_NOTE });
    expect(kase.status).toBe('routed');
    const opsLead = await signInAs(browser, 'ops_lead', { viewport: WIDE });
    try {
      await audit(opsLead.page, 'ops_lead', [...listVisits(), ...caseVisits(kase, 'Log completion evidence')]);
    } finally {
      await opsLead.context.close();
    }
  });
});
