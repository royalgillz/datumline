// Slice-6 axe checks in Chromium against the seeded store on port 5174
// (build slice 6, sub-slice 6c, area C6): axe with the WCAG 2.2 AA tags, in
// both themes, on the screens crawl-slice6.spec.js visits:
//
//   - Operational Personnel: #/evaluations/{id} in coach mode (the coaching
//     panel with the Care Navigator context strip) at 1280 and 390 px, My
//     coaching and My performance with the ops_coaching active-time tile;
//   - QA Lead: #/evaluations/{id} in verify mode at 1280 and 390 px, and the
//     pipeline side panel hosting the verification panel (decision G140);
//   - Operational Lead: the Overview with the Time to audit chart (decisions
//     G143 and G144).
//
// The coach-mode and verify-mode records are fresh, driven through the API
// (decision G146, helpers/coaching-fixtures.js); the checks themselves send
// no write and type nothing.
//
// UI-DS-A11Y-001 is cited partially: this file is the slice-6 share of a
// per-slice rule.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (decision G147), so
// the imports below are relative to that final place. Test data only: the
// accounts are the fictional ones in START-HERE.txt.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 390, height: 844 };

const heading2 = (name) => (p) => p.getByRole('heading', { level: 2, name, exact: true });
const contextStrip = (p) => p.getByRole('region', { name: /: recent context$/ });

function opsVisits(assigned) {
  const coach = { hash: `#/evaluations/${assigned.id}`, title: assigned.id, ready: [heading2(`Coaching for ${assigned.careNavigatorName}`), contextStrip] };
  return [
    { ...coach, viewport: WIDE },
    { hash: '#/evaluations', title: 'My coaching', viewport: WIDE },
    { ...coach, viewport: NARROW },
    { hash: '#/insights', title: 'My performance', viewport: WIDE, ready: [(p) => p.locator('#main-content [data-metric-key="effort.my_active_minutes"]')] },
  ];
}

function leadVisits(delivered) {
  const verify = { hash: `#/evaluations/${delivered.id}`, title: delivered.id, ready: [heading2('Verify coaching')] };
  return [
    { ...verify, viewport: WIDE },
    { ...verify, viewport: NARROW },
    { hash: `#/pipeline?view=board&peek=${delivered.id}`, title: 'Pipeline', viewport: WIDE, sheet: true, ready: [(p) => p.getByRole('dialog').first(), heading2('Verify coaching')] },
  ];
}

const OPS_LEAD_VISITS = [{ hash: '#/insights', title: 'Overview', viewport: WIDE, ready: [(p) => p.locator('#main-content [data-chart-key="time_to_audit"]')] }];

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
}

async function openRoute(page, { hash, title, viewport, ready = [], sheet = false }) {
  await page.setViewportSize(viewport);
  // The same hash twice in a row (one record at two widths) fires no hashchange, so reload instead.
  if ((await page.evaluate(() => window.location.hash)) === hash) await page.reload();
  else
    await page.evaluate((h) => {
      window.location.hash = h;
    }, hash);
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  // The side panel is a modal Sheet: while it is open the page behind it, main included, is aria-hidden.
  await expect(page.getByRole('main', { includeHidden: sheet }).getByRole('heading', { level: 1, includeHidden: sheet }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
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

test.describe('slice-6 axe', () => {
  // @spec UI-DS-A11Y-001
  test('Operational Personnel: coach mode at 1280 and 390 px, My coaching and My performance pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(360_000);
    const qas = await signInAs(browser, 'qas');
    const lead = await signInAs(browser, 'qa_lead');
    const ops = await signInAs(browser, 'ops_personnel', { viewport: WIDE });
    try {
      const submitted = await createSubmittedEvaluation(qas.page.request);
      await assignedToOps(lead.page.request, submitted.id, { opsUserId: ops.user.id });
      await audit(ops.page, 'ops_personnel', opsVisits(submitted));
    } finally {
      await ops.context.close();
      await lead.context.close();
      await qas.context.close();
    }
  });

  // @spec UI-DS-A11Y-001
  test('QA Lead: verify mode at 1280 and 390 px and the pipeline side panel hosting the verification panel pass axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(360_000);
    const qas = await signInAs(browser, 'qas');
    const ops = await signInAs(browser, 'ops_personnel');
    const lead = await signInAs(browser, 'qa_lead', { viewport: WIDE });
    try {
      const submitted = await createSubmittedEvaluation(qas.page.request);
      await assignedToOps(lead.page.request, submitted.id, { opsUserId: ops.user.id });
      await coachingSubmitted(ops.page.request, submitted.id);
      await audit(lead.page, 'qa_lead', leadVisits(submitted));
    } finally {
      await lead.context.close();
      await ops.context.close();
      await qas.context.close();
    }
  });

  // @spec UI-DS-A11Y-001
  test('Operational Lead: the Overview with the Time to audit chart passes axe with the WCAG 2.2 AA tags in both themes', async ({ browser }) => {
    test.setTimeout(180_000);
    const opsLead = await signInAs(browser, 'ops_lead', { viewport: WIDE });
    try {
      await audit(opsLead.page, 'ops_lead', OPS_LEAD_VISITS);
    } finally {
      await opsLead.context.close();
    }
  });
});
