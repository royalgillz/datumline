// Slice-7 accessibility checks in Chromium against the seeded store on port
// 5174 (build slice 7, sub-slice 7c, area C6): axe with the WCAG 2.2 AA tags
// (helpers/dev-a11y-style.js WCAG_22_AA_TAGS), in both themes, on
//
//   - the Reassign stage owner dialog open on each of its hosts: the
//     evaluation page (from More actions) and the pipeline side panel (from
//     the panel's More actions), for the Administrator and the QA Lead on a
//     seeded submitted QA Lead Review, and for the Operational Lead on a
//     seeded assigned_ops record, whose dialog shows the empty-choice line
//     (decision G160) and opens from the Team board preset;
//   - the SLA attempts table of the evaluation page (`?focus=sla`, the
//     section `#sla`) for the Administrator, the QA Lead and the Program
//     Director.
//
// Axe runs on the whole page with the dialog open, as a11y-slice5.spec.js
// does for its confirm dialogs (the page behind a modal is aria-hidden, so
// axe reads the dialog), and on `#sla` for the table, which must be present.
// Nothing is sent: opening a dialog changes nothing, so the records are
// seeded ones picked at run time through the API, never by a hard-coded ID.
// The dark theme is applied by setting data-theme="dark" on <html> after each
// navigation, as the earlier slices do.
//
// This is the slice-7 share of UI-DS-A11Y-001 and of the slice's Playwright
// scenarios (DATA-BUILD-010); both stay [ ] (G174).
//
// Staged under tests/_pending/slice7/e2e/; the 7c pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice7/` segment (G173), so the
// imports below are relative to that final place. Test data only: the
// accounts are the fictional ones in START-HERE.txt.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const ENTRY = 'Reassign stage owner';
const TEAM_BOARD = '#/pipeline?status=assigned_ops,coaching_delivered&lanes=owner';
const DIALOG_ROLES = { administrator: 'submitted', qa_lead: 'submitted', ops_lead: 'assigned_ops' };
const TABLE_ROLES = ['administrator', 'qa_lead', 'program_director'];

async function getData(page, user, url) {
  const res = await page.request.get(`${BASE_URL}${url}`, { headers: { 'X-Groundline-Expected-User': user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const allows = (record, action) => (record.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

/** A seeded record of `status` with an open SLA attempt; with `reassign`, one the user may reassign. */
async function pick(page, user, status, { reassign = false } = {}) {
  for (const row of await getData(page, user, `/api/evaluations?status=${status}&limit=50`)) {
    const record = await getData(page, user, `/api/evaluations/${row.id}`);
    if (record.status === status && record.activeAttempt && (!reassign || allows(record, 'reassignSlaOwner'))) return record;
  }
  return null;
}

// The dialog titled "Reassign stage owner": with no eligible owner it holds no Reassign button (UI-PAGE-DIALOG-018).
const reassignDialog = (page) => page.getByRole('dialog', { name: ENTRY, exact: true });

async function openRoute(page, { hash, title, sheet = false }) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  // The side panel is a modal Sheet: while it is open the page behind it, main included, is aria-hidden.
  await expect(page.getByRole('main', { includeHidden: sheet }).getByRole('heading', { level: 1, includeHidden: sheet }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function closeOverlays(page) {
  for (let i = 0; i < 4 && (await page.locator('[role="alertdialog"], [role="dialog"], [role="menu"]').count()); i += 1) await page.keyboard.press('Escape');
}

/** The two hosts of the dialog for `record`: how to reach each and how to open the dialog there. */
function hostsOf(role, record) {
  const board = role === 'ops_lead' ? TEAM_BOARD : '#/pipeline?view=board';
  return [
    {
      name: 'evaluation page',
      route: { hash: `#/evaluations/${record.id}`, title: record.id },
      open: async (page) => {
        await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: ENTRY, exact: true }).click();
      },
    },
    {
      name: 'pipeline side panel',
      route: { hash: `${board}${board.includes('?') ? '&' : '?'}peek=${record.id}`, title: 'Pipeline', sheet: true },
      open: async (page) => {
        const panel = page.getByRole('dialog', { name: record.id, exact: true });
        await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
        await panel.getByRole('button', { name: /More actions/i }).click();
        await page.getByRole('menu').getByRole('menuitem', { name: ENTRY, exact: true }).click();
      },
    },
  ];
}

async function axeViolations(page, include = null) {
  let builder = new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS);
  if (include) builder = builder.include(include);
  const results = await builder.analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

for (const [role, status] of Object.entries(DIALOG_ROLES)) {
  for (const theme of THEMES) {
    test.describe(`slice-7 axe, Reassign stage owner dialog: ${role}, ${theme} theme`, () => {
      // @spec UI-DS-A11Y-001, DATA-BUILD-010
      test('the open dialog passes axe with the WCAG 2.2 AA tags on the evaluation page and in the pipeline side panel', async ({ browser }) => {
        test.setTimeout(240_000);
        const { context, page, user } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
        try {
          const record = await pick(page, user, status, { reassign: true });
          expect(record, `the seed has a ${status} record the ${role} may reassign`).not.toBeNull();
          for (const host of hostsOf(role, record)) {
            const label = `${role}/${theme} ${host.name} ${record.id}`;
            await closeOverlays(page);
            await openRoute(page, host.route);
            await applyTheme(page, theme);
            await host.open(page);
            const dialog = reassignDialog(page);
            await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
            if (role === 'ops_lead') await expect(dialog.getByText(/^No other eligible owner for Ops Coaching in .+\.$/)).toBeVisible();
            await page.waitForTimeout(300);
            expect.soft(await axeViolations(page), `${label}: WCAG 2.2 AA violations with the dialog open`).toEqual([]);
          }
        } finally {
          await context.close();
        }
      });
    });
  }
}

for (const role of TABLE_ROLES) {
  for (const theme of THEMES) {
    test.describe(`slice-7 axe, SLA attempts table: ${role}, ${theme} theme`, () => {
      // @spec UI-DS-A11Y-001, DATA-BUILD-010
      test('the SLA attempts section of a record with an open attempt passes axe with the WCAG 2.2 AA tags', async ({ browser }) => {
        test.setTimeout(180_000);
        const { context, page, user } = await signInAs(browser, role, { viewport: { width: 1440, height: 900 } });
        try {
          const record = await pick(page, user, 'submitted', { reassign: role !== 'program_director' });
          expect(record, `the seed has a submitted record with an open attempt for the ${role}`).not.toBeNull();
          await openRoute(page, { hash: `#/evaluations/${record.id}?focus=sla`, title: record.id });
          await applyTheme(page, theme);
          await expect(page.locator('#sla table')).toBeVisible({ timeout: LIVE_TIMEOUT });
          if (role !== 'program_director') await expect(page.locator('#sla').getByRole('button', { name: ENTRY, exact: true })).toBeVisible();
          expect.soft(await axeViolations(page, '#sla'), `${role}/${theme} #sla of ${record.id}: WCAG 2.2 AA violations`).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });
  }
}
