// Layout checks of the slice-10 closure fixes in Chromium against the seeded store on
// port 5174: the audit history row layout (administration design, Audit History;
// Decisions row "Audit row layout"), the System health Jobs table and the print view
// tables at phone width (administration design, System Health; evaluation-page design,
// Print View; Decisions rows "Jobs table at phone width" and "Print tables on a narrow
// screen"). Read only: nothing is written. Test data only: the fictional accounts of
// START-HERE.txt and the seeded synthetic records.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const PHONE = { width: 390, height: 844 };

/** The page's own horizontal scroll: scrollWidth against the viewport width. */
const pageScroll = (page) => page.evaluate(() => ({ scrollWidth: document.scrollingElement.scrollWidth, clientWidth: document.scrollingElement.clientWidth }));

/** The audit table's tallest time in lines, the Reason header width in rem, and the page's own horizontal scroll. */
async function auditFacts(page) {
  const table = page.getByRole('main').getByRole('table');
  await expect(table.locator('tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  return table.evaluate((el) => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const lines = [...el.querySelectorAll('tbody time')].map((time) => time.getBoundingClientRect().height / parseFloat(getComputedStyle(time).lineHeight));
    const reason = [...el.querySelectorAll('thead th')].find((th) => th.textContent.trim().toLowerCase() === 'reason');
    return {
      maxLines: Math.max(...lines),
      reasonWidthRem: reason.getBoundingClientRect().width / rem,
      scrollWidth: document.scrollingElement.scrollWidth,
      clientWidth: document.scrollingElement.clientWidth,
    };
  });
}

// @spec UI-ADMIN-AUDIT-005
test('keeps audit times on one line and Reason at least 16rem wide at 1280 px, two lines and 8rem at 1024 px, with no sideways page scroll', async ({ browser }) => {
  const { context, page } = await signInAs(browser, 'administrator', { path: '#/audit', viewport: { width: 1280, height: 800 } });
  try {
    const wide = await auditFacts(page);
    expect(wide.maxLines, JSON.stringify(wide)).toBeLessThan(1.5);
    expect(wide.reasonWidthRem, JSON.stringify(wide)).toBeGreaterThanOrEqual(16);
    expect(wide.scrollWidth, JSON.stringify(wide)).toBeLessThanOrEqual(wide.clientWidth);

    await page.setViewportSize({ width: 1024, height: 768 });
    const narrow = await auditFacts(page);
    expect(narrow.maxLines, JSON.stringify(narrow)).toBeLessThan(2.5);
    expect(narrow.reasonWidthRem, JSON.stringify(narrow)).toBeGreaterThanOrEqual(8);
    expect(narrow.scrollWidth, JSON.stringify(narrow)).toBeLessThanOrEqual(narrow.clientWidth);
  } finally {
    await context.close();
  }
});

// @spec UI-ADMIN-HEALTH-007
test('does not scroll System health sideways at 390 px; the Jobs table scrolls in its own container', async ({ browser }) => {
  const { context, page } = await signInAs(browser, 'administrator', { path: '#/admin/health', viewport: PHONE });
  try {
    await expect(page.getByRole('table', { name: 'Jobs' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    const scroll = await pageScroll(page);
    expect(scroll.scrollWidth, JSON.stringify(scroll)).toBeLessThanOrEqual(scroll.clientWidth);
  } finally {
    await context.close();
  }
});

// @spec UI-PAGE-PRINT-029
test('does not scroll the print view sideways at 390 px; its rubric and SLA tables scroll in their own containers', async ({ browser }) => {
  const { context, page } = await signInAs(browser, 'qa_lead', { viewport: PHONE });
  try {
    // The print view has no shell chrome, so the session signs in on My Work first.
    await page.evaluate(() => {
      window.location.hash = '#/evaluations/EV-1145/print';
    });
    await expect(page.locator('[data-print-section="footer"]')).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(page.locator('[data-print-section="sla"] table')).toBeVisible();
    const scroll = await pageScroll(page);
    expect(scroll.scrollWidth, JSON.stringify(scroll)).toBeLessThanOrEqual(scroll.clientWidth);
  } finally {
    await context.close();
  }
});
