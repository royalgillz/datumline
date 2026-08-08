// The slice-6 crawl in Chromium against the seeded store on port 5174 (build
// slice 6, sub-slice 6c, area C6). Slice 6 adds no route; it adds two page
// modes, the pipeline host of the verification panel and the coaching
// figures, so the crawl visits each of them for the role that reaches it, in
// both themes, signed in through the real sign-in screen
// (helpers/sessions.js):
//
//   - Operational Personnel: #/evaluations/{id} in coach mode (the coaching
//     panel "Coaching for {Care Navigator name}" with the Care Navigator
//     context strip above it) at 1280 and 390 px, My coaching
//     (#/evaluations) and My performance (#/insights) with the ops_coaching
//     active-time tile (`effort.my_active_minutes`);
//   - QA Lead: #/evaluations/{id} in verify mode (the "Verify coaching"
//     panel) at 1280 and 390 px, and the pipeline board with the side panel
//     open on that record, hosting the verification panel (decision G140);
//   - Operational Lead: the Overview with the Time to audit chart
//     (`time_to_audit`, one ops_coaching panel, decisions G143 and G144).
//
// Each screen is checked for console errors and page errors (DATA-BUILD-011),
// exactly one h1, the browser title, no Skeleton left once the first load has
// settled (UI-DS-FEED-011), controls rendered only through the src/ui
// primitives (UI-DS-PRIM-017) and record IDs in the ID font stack
// (UI-DS-STYLE-003). Axe runs on the same screens in a11y-slice6.spec.js.
//
// The coach-mode and verify-mode records are fresh: the QAS submits an
// evaluation through the API and the QA Lead assigns it to the seeded
// Operational Personnel user; for verify mode that user also submits the
// coaching (decision G146, helpers/coaching-fixtures.js). The crawl itself
// sends no write: opening a page or the side panel without acting changes
// nothing, and no input is typed, so no unsaved-changes guard fires.
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, as the slice-5
// crawl does.
//
// DATA-BUILD-011 stays [ ] until slice 11: this file is the slice-6 share of
// the zero-console-error crawl, and every spec cited here is partial.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (decision G147), so
// the imports below are relative to that final place. Test data only: the
// accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { THEMES } from './helpers/dev-a11y-style.js';
import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 390, height: 844 };

const heading2 = (name) => (p) => p.getByRole('heading', { level: 2, name, exact: true });
const contextStrip = (p) => p.getByRole('region', { name: /: recent context$/ });
const chart = (key) => (p) => p.locator(`#main-content [data-chart-key="${key}"]`);
const tile = (key) => (p) => p.locator(`#main-content [data-metric-key="${key}"]`);

/** The Operational Personnel visits: coach mode at both widths, My coaching and My performance. */
function opsVisits(assigned) {
  const coach = { hash: `#/evaluations/${assigned.id}`, title: assigned.id, ready: [heading2(`Coaching for ${assigned.careNavigatorName}`), contextStrip] };
  return [
    { ...coach, viewport: WIDE },
    { hash: '#/evaluations', title: 'My coaching', viewport: WIDE },
    { ...coach, viewport: NARROW },
    { hash: '#/insights', title: 'My performance', viewport: WIDE, ready: [tile('effort.my_active_minutes')] },
  ];
}

/** The QA Lead visits: verify mode at both widths and the pipeline side panel hosting the verification panel. */
function leadVisits(delivered) {
  const verify = { hash: `#/evaluations/${delivered.id}`, title: delivered.id, ready: [heading2('Verify coaching')] };
  return [
    { ...verify, viewport: WIDE },
    { ...verify, viewport: NARROW },
    { hash: `#/pipeline?view=board&peek=${delivered.id}`, title: 'Pipeline', viewport: WIDE, sheet: true, ready: [(p) => p.getByRole('dialog').first(), heading2('Verify coaching')] },
  ];
}

const OPS_LEAD_VISITS = [{ hash: '#/insights', title: 'Overview', viewport: WIDE, ready: [chart('time_to_audit')] }];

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
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(500);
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

/** Visit every screen in both themes and check each one. */
async function crawl({ page, watch }, role, visits) {
  for (const theme of THEMES) {
    for (const visit of visits) {
      const label = `${role}/${theme}/${visit.viewport.width}px ${visit.hash}`;
      await closeOverlays(page);
      watch.reset();
      await openRoute(page, visit);
      await applyTheme(page, theme);
      await checkScreen(page, label, watch);
    }
  }
}

test.describe('crawl slice 6', () => {
  // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('Operational Personnel: coach mode at 1280 and 390 px, My coaching and My performance have one h1, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error', async ({
    browser,
    browserName,
  }) => {
    test.setTimeout(360_000);
    expect(browserName).toBe('chromium');
    const qas = await signInAs(browser, 'qas');
    const lead = await signInAs(browser, 'qa_lead');
    const ops = await signInAs(browser, 'ops_personnel', { viewport: WIDE });
    try {
      const submitted = await createSubmittedEvaluation(qas.page.request);
      await assignedToOps(lead.page.request, submitted.id, { opsUserId: ops.user.id });
      await crawl(ops, 'ops_personnel', opsVisits(submitted));
    } finally {
      await ops.context.close();
      await lead.context.close();
      await qas.context.close();
    }
  });

  // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('QA Lead: verify mode at 1280 and 390 px and the pipeline side panel hosting the verification panel have one h1, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error', async ({
    browser,
  }) => {
    test.setTimeout(360_000);
    const qas = await signInAs(browser, 'qas');
    const ops = await signInAs(browser, 'ops_personnel');
    const lead = await signInAs(browser, 'qa_lead', { viewport: WIDE });
    try {
      const submitted = await createSubmittedEvaluation(qas.page.request);
      await assignedToOps(lead.page.request, submitted.id, { opsUserId: ops.user.id });
      await coachingSubmitted(ops.page.request, submitted.id);
      await crawl(lead, 'qa_lead', leadVisits(submitted));
    } finally {
      await lead.context.close();
      await ops.context.close();
      await qas.context.close();
    }
  });

  // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('Operational Lead: the Overview with the Time to audit chart has one h1, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error', async ({ browser }) => {
    test.setTimeout(180_000);
    const opsLead = await signInAs(browser, 'ops_lead', { viewport: WIDE });
    try {
      await crawl(opsLead, 'ops_lead', OPS_LEAD_VISITS);
    } finally {
      await opsLead.context.close();
    }
  });
});
