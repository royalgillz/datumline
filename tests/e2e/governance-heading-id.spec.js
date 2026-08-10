// The heading and record ID of the two governance detail pages (SLA
// configuration request, breach category change set) in Chromium against the
// seeded store on port 5174.
//
// The SLA design (Governance Screens, Detail pages; walkthrough S3): once the
// record is loaded, the h1 names it by its subject ("Business calendar
// change", "Breach categories change"), and the record type with the whole ID
// in the ID font sits on a line under it, the ID never breaking inside
// itself; the page never scrolls sideways. Checked at 1440, 1024 and 390 px
// for the Administrator (Approve and Reject beside the h1) and the QA Lead (no
// decision), on the seeded `scr-pending` request and `bcs-training` change set
// (helpers/governance-flow.js; the request is an allowances and alerts change). The page is only read.
//
// Test data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { seededGovernanceIds } from './helpers/governance-flow.js';
import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const WIDTHS = [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }];

/** The ID's line boxes under the h1 and the page's sideways overflow. */
function idLayout(page, id) {
  return page.evaluate((recordId) => {
    const node = [...document.querySelectorAll('#main-content .font-mono')].find((el) => el.textContent.trim() === recordId);
    const range = document.createRange();
    range.selectNodeContents(node);
    const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top));
    const h1 = document.querySelector('#main-content h1');
    return {
      idLines: new Set(tops).size,
      inH1: h1.contains(node),
      belowH1: node.getBoundingClientRect().top >= h1.getBoundingClientRect().bottom - 1,
      sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  }, id);
}

let ids;

test.describe('governance detail: the subject heading and the record ID under it', () => {
  for (const role of ['administrator', 'qa_lead']) {
    // @spec SLA-SCREEN-020, SLA-SCREEN-048
    test(`as ${role}, the h1 names the change by its subject and the whole ID sits unbroken under it`, async ({ browser }) => {
      test.setTimeout(180_000);
      const session = await signInAs(browser, role, { viewport: WIDTHS[0] });
      const { page } = session;
      ids ??= await seededGovernanceIds(page);
      const pages = [
        [`#/governance/sla-configuration-requests/${ids.scrPending}`, ids.scrPending, 'Allowances and alerts change'],
        [`#/governance/breach-category-change-sets/${ids.bcsTraining}`, ids.bcsTraining, 'Breach categories change'],
      ];
      for (const [hash, id, title] of pages) {
        await page.evaluate((h) => {
          window.location.hash = h;
        }, hash);
        const h1 = page.getByRole('main').getByRole('heading', { level: 1 });
        await expect(h1).toHaveText(title, { timeout: LIVE_TIMEOUT });
        await expect(page).toHaveTitle(new RegExp(`^${title} · `));
        for (const viewport of WIDTHS) {
          const label = `${role} ${viewport.width}px ${hash}`;
          await page.setViewportSize(viewport);
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(200);
          const layout = await idLayout(page, id);
          expect.soft(layout.idLines, `${label}: the ID on one line`).toBe(1);
          expect.soft(layout.inH1, `${label}: the ID is not in the h1`).toBe(false);
          expect.soft(layout.belowH1, `${label}: the ID under the h1`).toBe(true);
          expect.soft(layout.sideways, `${label}: no sideways scroll`).toBe(false);
        }
      }
      await session.context.close();
    });
  }
});
