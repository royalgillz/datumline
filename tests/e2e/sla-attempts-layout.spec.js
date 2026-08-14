// Browser scenario for the evaluation page's SLA attempts table against the
// seeded store on port 5174 (build slice 7, sub-slice 7b, area B6; decisions
// G164, G165 and G166 in docs/research/slice7/decisions-7.md, slice-4
// findings C14, C18 and W14).
//
// The QA Lead and the Administrator each open a reassigned qa_lead_review
// record and a closed record at 1440 and 1024 px. In every attempt row:
//   - Opened, Deadline and Completed take at most two lines, and neither the
//     date nor the time of day wraps inside itself (G165);
//   - no owner name of the owner history wraps inside itself (G165);
//   - no duration in the Outcome cell wraps inside itself (G165);
//   - a closed attempt's Outcome cell reads the stepper's closed text with the
//     unit named ("Met: {elapsed} of {allowance} business", "Missed:
//     {overrun} over (business hours)" or "Withdrawn"), and an open attempt's is the
//     compact SlaChip, with no suffix (UI-DS-SLA-013, G164).
// The reassigned record's timeline, as GET /api/evaluations/:id returns it
// and the page renders it unchanged (UI-PAGE-TIME-001), lists the SLA entries
// that share an instant by attempt order, then opened, reassigned, breached,
// closed (G166): under the frozen clock the QAS attempt opens and closes, and
// the review attempt opens and is reassigned, at one instant.
//
// While the section's region is narrower than 42rem (390 px, and the record
// column at 1024 px) the same closed record reads as one stacked block per
// attempt: each row a block, each cell a grid pair whose ::before label is its
// column header, the pairs in header order one under another, the header row
// visually hidden and the breach documentation last; at 1440 px the table
// keeps its rows (UI-PAGE-RECORD-042, Decisions row "SLA attempts on a narrow
// region").
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor. The reassigned record is a fresh one (decision G175): the QAS
// creates and submits it through review-fixtures.js and the Administrator
// reassigns its review stage through reassign-fixtures.js, so no seeded
// owner changes. The closed record is a seeded one, only read (G130), picked
// at run time from the QA Lead's closed list, never by a hard-coded ID.
//
// Measuring a wrap: a Range over a piece of a cell's text returns one client
// rect per line fragment; the piece wraps when those rects sit on more than
// one line (tops further apart than half a line).
//
// Test data only: the seeded store and every reason here are synthetic.
import { expect, test } from '@playwright/test';

import { reassignedTo } from './helpers/reassign-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LOAD_TIMEOUT = 30000;
const WIDTHS = Object.freeze([1440, 1024]);
// Seven columns; the breach documentation in a row of its own under the attempt's row (UI-PAGE-RECORD-038).
const COLUMNS = Object.freeze(['Stage', 'Attempt', 'Owner', 'Opened', 'Deadline', 'Completed', 'Outcome']);
const CLOSED_TEXT = /^(Met: \S+( \S+)? of \S+( \S+)? business|Missed: \S+( \S+)? over \(business hours\)|Withdrawn)$/;
const PHASES = Object.freeze(['sla_opened', 'sla_reassigned', 'sla_breached', 'sla_closed']);

test.describe.configure({ mode: 'serial' });

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** A seeded closed record the QA Lead can read, preferring the one with the most attempts and a missed one. */
async function pickClosed(session) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?status=closed&limit=50`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  let best = null;
  let bestScore = -1;
  for (const summary of (await res.json()).data.slice(0, 20)) {
    const record = await readOf(session, summary.id);
    const attempts = record.slaAttempts ?? [];
    const score = attempts.length + (attempts.some((a) => a.outcome === 'noncompliant') ? 100 : 0);
    if (score > bestScore) [best, bestScore] = [record, score];
  }
  if (!best || (best.slaAttempts ?? []).length === 0) throw new Error('The seeded store has no closed record with SLA attempts');
  return best;
}

/** Load `#/evaluations/{id}?focus=sla` as a fresh document and wait for the SLA attempts table. */
async function openSla(page, id) {
  await page.goto('about:blank');
  await page.goto(`/#/evaluations/${id}?focus=sla`);
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: new RegExp(id) })).toBeVisible({ timeout: LOAD_TIMEOUT });
  const region = page.getByRole('main').getByRole('region', { name: 'SLA attempts table' });
  await expect(region).toBeVisible({ timeout: LOAD_TIMEOUT });
  return region;
}

/**
 * Every attempt row of the table, measured in the page: per column the cell
 * text, its line count, and the line count of each named piece.
 */
async function measure(region) {
  return region.evaluate((root, columns) => {
    const halfLine = (el) => (parseFloat(getComputedStyle(el).lineHeight) || 20) / 2;

    /** The text nodes of `cell` with their offsets in the cell's text. */
    function textNodes(cell) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let offset = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push({ node, start: offset, end: offset + node.data.length });
        offset += node.data.length;
      }
      return { nodes, text: nodes.map((n) => n.node.data).join('') };
    }

    /** The number of lines the characters [start, end) of the cell's text sit on. */
    function linesOf(cell, nodes, start, end) {
      const first = nodes.find((n) => start >= n.start && start < n.end);
      const last = nodes.find((n) => end > n.start && end <= n.end);
      if (!first || !last) return 0;
      const range = document.createRange();
      range.setStart(first.node, start - first.start);
      range.setEnd(last.node, end - last.start);
      const tops = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => r.top);
      const tolerance = halfLine(cell);
      const lines = [];
      for (const top of tops.sort((a, b) => a - b)) if (!lines.some((t) => Math.abs(t - top) < tolerance)) lines.push(top);
      return lines.length;
    }

    /** Each match of `pattern` in the cell's text with the lines it sits on. */
    function pieces(cell, nodes, text, pattern) {
      return [...text.matchAll(pattern)].map((m) => ({
        piece: m[0],
        lines: linesOf(cell, nodes, m.index, m.index + m[0].length),
      }));
    }

    const table = root.querySelector('table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim().toLowerCase());
    const index = Object.fromEntries(columns.map((c) => [c, headers.indexOf(c.toLowerCase())]));
    const rows = [...table.querySelectorAll('tbody tr')].filter((tr) => tr.querySelectorAll('td').length === columns.length);
    const DATE = /[A-Z][a-z]{2} \d{1,2}(?:, \d{4})?/g;
    const TIME = /\d{1,2}:\d{2}\s?[AP]M(?:\s[A-Z]{2,5})?/g;
    const DURATION = /\b\d+d(?: \d+h)?\b|\b\d+h(?: \d+m)?\b|\b\d+m\b/g;

    // The table's scroll region (UI-PAGE-RECORD-040: no horizontal scroll at 1440 and 1024 px).
    const region = table.closest('[role="region"]') ?? table.parentElement;
    return {
      headers,
      overflow: {
        scrollWidth: region.scrollWidth,
        clientWidth: region.clientWidth,
      },
      rows: rows.map((tr) => {
        const cells = tr.querySelectorAll('td');
        const read = (column) => {
          const cell = cells[index[column]];
          const { nodes, text } = textNodes(cell);
          const trimmedStart = text.length - text.trimStart().length;
          const trimmedEnd = text.trimEnd().length;
          return {
            cell,
            nodes,
            text,
            all: linesOf(cell, nodes, trimmedStart, trimmedEnd),
          };
        };
        const dates = Object.fromEntries(
          ['Opened', 'Deadline', 'Completed'].map((column) => {
            const { cell, nodes, text, all } = read(column);
            return [
              column,
              {
                text: text.replace(/\s+/g, ' ').trim(),
                lines: all,
                dates: pieces(cell, nodes, text, DATE),
                times: pieces(cell, nodes, text, TIME),
              },
            ];
          }),
        );
        // The owner history only: the open attempt's Owner cell also holds the Reassign stage owner button under it
        // (UI-PAGE-RECORD-039), whose words are not an owner name.
        const ownerTd = cells[index.Owner];
        const ownerRoot = ownerTd.querySelector('[data-slot="owner-history"]') ?? ownerTd;
        const ownerCell = { cell: ownerTd, ...textNodes(ownerRoot) };
        const names = [];
        let from = 0;
        for (const part of ownerCell.text.split(', then ')) {
          const start = ownerCell.text.indexOf(part, from);
          const trimmed = part.trim();
          const at = start + part.indexOf(trimmed);
          if (trimmed)
            names.push({
              piece: trimmed,
              lines: linesOf(ownerCell.cell, ownerCell.nodes, at, at + trimmed.length),
            });
          from = start + part.length;
        }
        const outcome = read('Outcome');
        // The Outcome cell holds the reading alone; the breach documentation is the next row (UI-PAGE-RECORD-038).
        const reading = outcome.text;
        return {
          completed: dates.Completed.text,
          dates,
          names,
          outcome: {
            breachInside: outcome.cell.querySelector('[data-slot="attempt-breach"]') !== null,
            text: reading.replace(/\s+/g, ' ').trim(),
            chips: outcome.cell.querySelectorAll('[data-slot="sla-chip"]').length,
            durations: pieces(outcome.cell, outcome.nodes, reading, DURATION),
          },
        };
      }),
    };
  }, COLUMNS);
}

function expectLayout(table, where) {
  expect(table.headers, where).toEqual(COLUMNS.map((c) => c.toLowerCase()));
  expect(table.rows.length, `${where}: attempt rows`).toBeGreaterThan(0);
  // UI-PAGE-RECORD-040: the table fits its region, with no horizontal scroll.
  expect(table.overflow.scrollWidth, `${where}: scroll width within the region (${table.overflow.clientWidth} px)`).toBeLessThanOrEqual(
    table.overflow.clientWidth,
  );
  for (const [i, row] of table.rows.entries()) {
    const at = `${where}, row ${i + 1}`;
    // G165: date on one line and time on the next at most.
    for (const [column, cell] of Object.entries(row.dates)) {
      if (cell.text === 'Open') continue;
      expect(cell.dates.length, `${at} ${column} "${cell.text}" shows a date`).toBeGreaterThan(0);
      expect(cell.lines, `${at} ${column} "${cell.text}" lines`).toBeLessThanOrEqual(2);
      for (const piece of [...cell.dates, ...cell.times]) expect(piece.lines, `${at} ${column} "${piece.piece}" wraps`).toBe(1);
    }
    // G165: no wrap inside an owner name.
    expect(row.names.length, `${at} owner history`).toBeGreaterThan(0);
    for (const name of row.names) expect(name.lines, `${at} owner "${name.piece}" wraps`).toBe(1);
    // G165: no wrap inside a duration.
    for (const duration of row.outcome.durations) expect(duration.lines, `${at} duration "${duration.piece}" wraps`).toBe(1);
    expect(row.outcome.breachInside, `${at}: no breach documentation inside the Outcome cell`).toBe(false);
    // UI-DS-SLA-013 (G164): the closed text with the suffix, or the compact chip without it.
    if (row.completed === 'Open') {
      expect(row.outcome.chips, `${at} open attempt chip`).toBe(1);
      expect(row.outcome.text, `${at} open attempt`).not.toContain('business');
    } else {
      expect(row.outcome.chips, `${at} closed attempt chip`).toBe(0);
      expect(row.outcome.text, `${at} closed attempt`).toMatch(CLOSED_TEXT);
    }
  }
}

/** Same-instant SLA entries of one record's timeline: attempt order, then opened, reassigned, breached, closed. */
function expectTimelineTies(record) {
  const order = (record.slaAttempts ?? []).map((a) => a.id);
  const entries = (record.timeline ?? []).filter((e) => e.attemptId && PHASES.includes(e.kind));
  for (let i = 1; i < entries.length; i += 1) {
    const [prev, next] = [entries[i - 1], entries[i]];
    if (prev.atIso !== next.atIso) continue;
    const [ap, an] = [order.indexOf(prev.attemptId), order.indexOf(next.attemptId)];
    expect(ap, `${prev.key} before ${next.key}`).toBeLessThanOrEqual(an);
    if (ap === an) expect(PHASES.indexOf(prev.kind), `${prev.key} before ${next.key}`).toBeLessThanOrEqual(PHASES.indexOf(next.kind));
  }
  const review = (record.slaAttempts ?? []).find((a) => a.stageType === 'qa_lead_review');
  const at = (kind) => entries.findIndex((e) => e.kind === kind && e.attemptId === review.id);
  expect(at('sla_opened'), 'the review attempt opens').toBeGreaterThanOrEqual(0);
  expect(at('sla_reassigned'), 'the reassignment follows the review attempt opening').toBeGreaterThan(at('sla_opened'));
}

// @spec UI-DS-SLA-013, EVAL-TIMELINE-013, EVAL-TIMELINE-016, UI-PAGE-RECORD-040
test('the SLA attempts table keeps dates, owner names and durations unwrapped at 1440 and 1024 px for the QA Lead and the Administrator', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead', {
    viewport: { width: WIDTHS[0], height: 900 },
  });
  const admin = await signInAs(browser, 'administrator', {
    viewport: { width: WIDTHS[0], height: 900 },
  });
  try {
    const created = await createSubmittedEvaluation(qas.page.request);
    const before = await readOf(admin, created.id);
    const current = before.activeAttempt?.currentOwner;
    const toLead = !(current?.ownerKind === 'user' && current.ownerUserId === lead.user.id);
    await reassignedTo(
      admin.page.request,
      created.id,
      toLead ? { ownerKind: 'user', ownerUserId: lead.user.id } : { ownerKind: 'role_pool', ownerUserId: null },
    );
    const reassigned = await readOf(admin, created.id);
    expect(reassigned.status).toBe('submitted');
    expectTimelineTies(reassigned);

    const closed = await pickClosed(lead);

    for (const session of [lead, admin]) {
      for (const width of WIDTHS) {
        await session.page.setViewportSize({ width, height: 900 });
        for (const record of [reassigned, closed]) {
          const where = `${session.account.label} at ${width} px on ${record.id}`;
          const table = await measure(await openSla(session.page, record.id));
          expectLayout(table, where);
          if (record === reassigned) {
            expect(
              table.rows.some((row) => row.names.length >= 2),
              `${where}: the reassigned attempt lists two owners`,
            ).toBe(true);
            expect(
              table.rows.some((row) => row.completed === 'Open'),
              `${where}: the review attempt is open`,
            ).toBe(true);
          }
        }
      }
    }
  } finally {
    await Promise.all([qas.context.close(), lead.context.close(), admin.context.close()]);
  }
});

/**
 * The stacked reading of every attempt row (UI-PAGE-RECORD-042), measured in the page: the display of each
 * row and cell, each cell's ::before label, the cell boxes, the header's box and the breach block's place.
 */
async function measureStacked(region) {
  return region.evaluate((root) => {
    const table = root.querySelector('table');
    const thead = table.querySelector('thead').getBoundingClientRect();
    const columns = table.querySelectorAll('thead th').length;
    // Attempt rows carry a cell per column; an attempt's breach documentation is the row right after it (UI-PAGE-RECORD-038).
    const rows = [...table.querySelectorAll('tbody tr')].filter((tr) => tr.querySelectorAll('td').length === columns);
    const lineCount = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top));
      return new Set(tops).size;
    };
    return {
      headers: [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim()),
      thead: { width: thead.width, height: thead.height },
      overflow: {
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
      },
      rows: rows.map((tr) => {
        const cells = [...tr.querySelectorAll('td')];
        const next = tr.nextElementSibling;
        const breach = next?.querySelector('[data-slot="attempt-breach"]') ?? null;
        // Every rendered element of the attempt's own row.
        const bottoms = [...tr.querySelectorAll('*')].filter((el) => el.getClientRects().length > 0).map((el) => el.getBoundingClientRect().bottom);
        const stage = cells[0].getBoundingClientRect();
        return {
          display: getComputedStyle(tr).display,
          cells: cells.map((td) => {
            const box = td.getBoundingClientRect();
            return {
              label: td.dataset.label,
              display: getComputedStyle(td).display,
              before: getComputedStyle(td, '::before').content,
              top: box.top,
              bottom: box.bottom,
            };
          }),
          breachInRow: tr.querySelector('[data-slot="attempt-breach"]') !== null,
          breach: breach
            ? {
                rowDisplay: getComputedStyle(next).display,
                left: breach.getBoundingClientRect().left,
                stageRight: stage.right,
                top: breach.getBoundingClientRect().top,
                othersBottom: Math.max(...bottoms),
                parts: [...breach.children].map((part) => ({
                  text: part.textContent.trim(),
                  lines: lineCount(part),
                })),
              }
            : null,
        };
      }),
    };
  });
}

// @spec UI-PAGE-RECORD-042, UI-PAGE-RECORD-040
test('the SLA attempts section shows each attempt as one stacked block of labelled pairs in header order, breach last, while its region is narrower than 42rem, and the table at 1440 px', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const lead = await signInAs(browser, 'qa_lead', {
    viewport: { width: 390, height: 844 },
  });
  const admin = await signInAs(browser, 'administrator', {
    viewport: { width: 390, height: 844 },
  });
  try {
    const closed = await pickClosed(lead);
    expect(
      (closed.slaAttempts ?? []).some((a) => a.outcome === 'noncompliant'),
      `${closed.id} has a missed attempt`,
    ).toBe(true);
    for (const session of [lead, admin]) {
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1024, height: 900 },
        { width: 1440, height: 900 },
      ]) {
        await session.page.setViewportSize(viewport);
        const where = `${session.account.label} at ${viewport.width} px on ${closed.id}`;
        const region = await openSla(session.page, closed.id);
        const narrow = await region.evaluate((r) => r.clientWidth < 42 * parseFloat(getComputedStyle(document.documentElement).fontSize));
        const table = await measureStacked(region);
        expect(table.headers, where).toEqual(COLUMNS);
        expect(table.rows.length, `${where}: attempt rows`).toBeGreaterThan(0);
        expect(table.overflow.scrollWidth, `${where}: no horizontal scroll`).toBeLessThanOrEqual(table.overflow.clientWidth);
        if (viewport.width === 1440) {
          // Above 42rem the seven-column table stays.
          expect(narrow, `${where}: region at least 42rem`).toBe(false);
          for (const row of table.rows) expect(row.display, where).toBe('table-row');
          expect(table.thead.height, `${where}: the header row is shown`).toBeGreaterThan(1);
          // The breach documentation is a row of its own under the attempt's, across the columns after Stage, so a
          // missed attempt's category and explanation are not squeezed into the Outcome column (UI-PAGE-RECORD-038).
          for (const [i, row] of table.rows.entries()) {
            const at = `${where}, attempt ${i + 1}`;
            expect(row.breachInRow, `${at}: no breach block in the attempt row`).toBe(false);
            if (!row.breach) continue;
            expect(row.breach.rowDisplay, at).toBe('table-row');
            expect(row.breach.left, `${at}: the breach starts after the Stage column`).toBeGreaterThanOrEqual(row.breach.stageRight - 0.5);
            expect(row.breach.top, `${at}: the breach under the attempt's row`).toBeGreaterThanOrEqual(row.breach.othersBottom - 0.5);
            for (const part of row.breach.parts) expect(part.lines, `${at}: "${part.text}" at most two lines`).toBeLessThanOrEqual(2);
          }
          expect(
            table.rows.some((row) => row.breach),
            `${where}: a documented breach is shown`,
          ).toBe(true);
          continue;
        }
        // A phone, and the record column beside the page's other column at 1024 px.
        expect(narrow, `${where}: region narrower than 42rem`).toBe(true);
        expect(table.thead.width <= 1 && table.thead.height <= 1, `${where}: the header row is visually hidden`).toBe(true);
        for (const [i, row] of table.rows.entries()) {
          const at = `${where}, attempt ${i + 1}`;
          expect(row.display, at).toBe('block');
          expect(
            row.cells.map((c) => c.label),
            `${at}: pairs in header order`,
          ).toEqual(COLUMNS);
          for (const [j, cell] of row.cells.entries()) {
            expect(cell.display, `${at} ${cell.label}`).toBe('grid');
            expect(cell.before, `${at} ${cell.label}: its label`).toBe(`"${cell.label}"`);
            if (j > 0) expect(cell.top, `${at}: ${cell.label} below ${row.cells[j - 1].label}`).toBeGreaterThanOrEqual(row.cells[j - 1].bottom - 0.5);
          }
          expect(row.breachInRow, `${at}: no breach block in the attempt's pairs`).toBe(false);
          if (row.breach) {
            expect(row.breach.rowDisplay, `${at}: the breach row stacks`).toBe('block');
            expect(row.breach.top, `${at}: breach documentation last`).toBeGreaterThanOrEqual(row.breach.othersBottom - 0.5);
          }
        }
        expect(
          table.rows.some((row) => row.breach),
          `${where}: a documented breach is shown`,
        ).toBe(true);
      }
    }
  } finally {
    await Promise.all([lead.context.close(), admin.context.close()]);
  }
});
