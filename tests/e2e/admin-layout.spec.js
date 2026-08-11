// Layout of two administration screens in Chromium against the seeded store on
// port 5174 (administration design: Users, the Email column; Audit History, the
// filter grid; Decisions rows "Email wrapping" and "Audit filter layout").
// Read only: nothing is written. Test data only: the fictional accounts of
// START-HERE.txt.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const FILTERS = ['Record type', 'Action', 'Actor', 'Program', 'From', 'To'];

/** The left and top of each audit filter field, by its label. */
async function filterBoxes(page) {
  const main = page.getByRole('main');
  await expect(main.getByRole('table')).toBeVisible({ timeout: LIVE_TIMEOUT });
  const boxes = {};
  for (const name of FILTERS) {
    const box = await main.getByText(name, { exact: true }).first().boundingBox();
    boxes[name] = { left: Math.round(box.x), top: Math.round(box.y) };
  }
  return boxes;
}

// @spec UI-ADMIN-AUDIT-004
test('lays the six audit filters on one row at 1440 px and in aligned columns at 1024 px', async ({ browser }) => {
  const { context, page } = await signInAs(browser, 'administrator', { path: '#/audit', viewport: { width: 1440, height: 900 } });
  try {
    const wide = await filterBoxes(page);
    expect(new Set(FILTERS.map((name) => wide[name].top)).size, JSON.stringify(wide)).toBe(1);

    await page.setViewportSize({ width: 1024, height: 768 });
    const narrow = await filterBoxes(page);
    const rows = [...new Set(FILTERS.map((name) => narrow[name].top))].sort((a, b) => a - b);
    expect(rows.length, JSON.stringify(narrow)).toBeGreaterThan(1);
    // Every field on a later row starts at the left edge of a first-row column.
    const columns = new Set(FILTERS.filter((name) => narrow[name].top === rows[0]).map((name) => narrow[name].left));
    for (const name of FILTERS) expect(columns.has(narrow[name].left), `${name} aligns with a column: ${JSON.stringify(narrow)}`).toBe(true);
  } finally {
    await context.close();
  }
});

// @spec UI-ADMIN-USER-014
test('wraps an email in the Users list only after the "@" or before a "." at 1024 px', async ({ browser }) => {
  const { context, page } = await signInAs(browser, 'administrator', { path: '#/users', viewport: { width: 1024, height: 768 } });
  try {
    const main = page.getByRole('main');
    await expect(main.getByRole('table')).toBeVisible({ timeout: LIVE_TIMEOUT });
    const emails = ['admin@test.local', 'qalead@test.local', 'operations@test.local', 'director@test.local'];
    for (const email of emails) {
      const cell = main.getByRole('cell', { name: email, exact: true });
      // The rendered lines of the cell: characters grouped by the top of their box.
      const lines = await cell.evaluate((td) => {
        const tops = [];
        const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let i = 0; i < node.textContent.length; i += 1) {
            const range = document.createRange();
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            tops.push([Math.round(range.getBoundingClientRect().top), node.textContent[i]]);
          }
        }
        const out = [];
        let last = null;
        for (const [top, ch] of tops) {
          if (top !== last) out.push('');
          out[out.length - 1] += ch;
          last = top;
        }
        return out;
      });
      expect(lines.join(''), email).toBe(email);
      for (let i = 1; i < lines.length; i += 1) {
        const ok = lines[i - 1].endsWith('@') || lines[i].startsWith('.');
        expect(ok, `${email} breaks as ${JSON.stringify(lines)}`).toBe(true);
      }
    }
  } finally {
    await context.close();
  }
});
