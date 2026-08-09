// The evaluation list fits its card and the SLA chip stays on one line at
// 1440, 1280 and 1024 px for every role, and the timeline's four filter chips
// fit on one line (sub-slice 3e residuals).
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// columns, "Columns by viewport width"; Decisions row "Evaluation columns at
// narrower widths"), docs/intent/workspace-ui/design-system/design-system-design.md
// (SlaChip `compact`) and docs/intent/workspace-ui/evaluation-page/
// evaluation-page-design.md (Timeline; Decisions row "Timeline Corrections
// chip label"). Layout needs a real browser, so this is the place these
// widths are proved; the unit tests check the column sets and classes.
//
// Runs against the seeded store (playwright.config.js). The timeline test
// reads an assigned_ops record it creates itself (review-fixtures.js and
// coaching-fixtures.js), since other scenarios move the seeded ones on.
// Test data only.
import { expect, test } from '@playwright/test';

import { assignedToOps } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs as signInThroughForm } from './helpers/sessions.js';

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const WIDTHS = [1440, 1280, 1024];
const TIMEOUT = 30000;

test.describe.configure({ mode: 'serial', timeout: 240000 });

async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

/** Widths of every evaluation table, its card and the document, and the line count of every SLA chip in a body cell. */
async function measure(page) {
  return page.evaluate(() => {
    const tables = [...document.querySelectorAll('#main-content [data-slot="data-table"] table')];
    return {
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      tables: tables.map((table) => ({ table: table.scrollWidth, card: table.parentElement.clientWidth })),
      chips: tables.flatMap((table) =>
        [...table.querySelectorAll('tbody [data-slot="sla-chip"]')].map((chip) => {
          const lineHeight = parseFloat(getComputedStyle(chip).lineHeight);
          const inner = chip.getBoundingClientRect().height - parseFloat(getComputedStyle(chip).paddingTop) - parseFloat(getComputedStyle(chip).paddingBottom);
          return { text: chip.textContent, lines: Math.round(inner / lineHeight) };
        }),
      ),
    };
  });
}

// @spec UI-WORK-TABLE-038, UI-WORK-TABLE-039, UI-DS-SLA-021, UI-WORK-TABLE-043
test('every role\'s evaluation list fits its card with one-line SLA chips at 1440, 1280 and 1024 px', async ({ browser }) => {
  // A record of its own carrying the program's Critical Failure flag, whose configured name is the longest, so the Flags
  // column holds a long tag whatever the run did before (UI-WORK-TABLE-043).
  const author = await signInAs(browser, 'qas');
  let flagged;
  try {
    flagged = await createSubmittedEvaluation(author.page.request, { severity: 'critical' });
  } finally {
    await author.context.close();
  }
  for (const role of ROLE_KEYS) {
    const session = await signInAs(browser, role, { path: '#/evaluations', viewport: { width: 1440, height: 900 } });
    const { page, context, watch } = session;
    try {
      await expect(page.locator('#main-content [data-slot="data-table"] table tbody tr').first()).toBeVisible({ timeout: TIMEOUT });
      if (role === 'qas') {
        // The author's list holds the flagged record, its Flags cell showing the tag at 1440 px.
        await expect(page.locator('#main-content table tbody tr', { hasText: flagged.id }).getByText(/CF-\d+/).first()).toBeVisible({ timeout: TIMEOUT });
      }
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await expect
          .poll(async () => (await measure(page)).tables.every((t) => t.table <= t.card), { timeout: TIMEOUT, message: `${role} at ${width} px: the table fits its card` })
          .toBe(true);
        // The SLA cells render their chips once the page has its server time, which may follow the first rows under load.
        await expect
          .poll(async () => (await measure(page)).chips.length, { timeout: TIMEOUT, message: `${role} at ${width} px: SLA chips in the list` })
          .toBeGreaterThan(0);
        const m = await measure(page);
        expect(m.doc, `${role} at ${width} px: no horizontal page scroll`).toBeLessThanOrEqual(m.viewport);
        expect(m.chips.length, `${role} at ${width} px: SLA chips in the list`).toBeGreaterThan(0);
        for (const chip of m.chips) expect(chip.lines, `${role} at ${width} px: "${chip.text}" on one line`).toBe(1);
      }
      expect(watch.consoleErrors, `${role}: console errors`).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

// @spec UI-PAGE-TIME-014
test('the timeline filter chips fit on one line, the corrections chip reading "Corrections"', async ({ browser }) => {
  // An assigned_ops record, which the QA Lead reads in the read layout with the timeline in the right column at its
  // 360 px minimum. A coaching_delivered record opens verify mode from slice 6 and moves the timeline onto a
  // left-column tab (evaluation-page Page Modes).
  const qas = await signInAs(browser, 'qas');
  const ops = await signInAs(browser, 'ops_personnel');
  const session = await signInAs(browser, 'qa_lead', { viewport: { width: 1440, height: 900 } });
  const { page, context, watch } = session;
  try {
    const { id } = await createSubmittedEvaluation(qas.page.request);
    await assignedToOps(page.request, id, { opsUserId: ops.user.id });
    await page.evaluate((hash) => {
      window.location.hash = hash;
    }, `#/evaluations/${id}`);
    const group = page.locator('#timeline [role="radiogroup"]');
    await expect(group).toBeVisible({ timeout: TIMEOUT });
    const chip = group.getByRole('radio', { name: 'Corrections and reopenings' });
    await expect(chip).toHaveText('Corrections');
    const tops = await group.getByRole('radio').evaluateAll((radios) => radios.map((r) => Math.round(r.getBoundingClientRect().top)));
    expect(tops).toHaveLength(4);
    expect(new Set(tops).size, 'the four chips share one row').toBe(1);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await Promise.all([context.close(), qas.context.close(), ops.context.close()]);
  }
});
