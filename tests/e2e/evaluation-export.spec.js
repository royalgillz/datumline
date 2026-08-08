// Browser scenario for "Export CSV" on the evaluation tables against the
// seeded store on port 5174 (sub-slice 11b, area B3, decisions G267 to G273):
// a QA Lead filters the Evaluations list to closed evaluations, exports every
// matching row with nothing selected (the file holds the whole filtered set,
// every page of it, with every RPT-LIST-031 column whatever the table shows),
// then ticks three rows and exports the selection (the file holds exactly
// those three, and they stay selected); the control is on the pipeline table
// view and not on the board view; a QAS session sees no export control and no
// selection column on My evaluations. Each file is caught through
// page.waitForEvent("download"), its name and rows read from disk.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// seeded HAVEN store holds closed evaluations the QA Lead can read; counts and
// IDs are read from the API at run time, never assumed. An export only appends
// its audit event, so the scenario leaves the evaluations unchanged.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions and
// Export), docs/intent/reporting/reporting-design.md (All Evaluations List;
// CSV Export: Export requests, Writer: the metadata block, then one empty
// line, then the header row; file name `groundline-<slug>-<YYYYMMDD-HHmm>.csv`)
// and decisions G267 (the All Evaluations export carries every RPT-LIST-031
// column in that order, the encounter split into local date-time and zone),
// G268 (one "Export CSV" control; the dialog names "All {n} matching" or "{k}
// selected"), G269 (Evaluations list and pipeline table view, not the board),
// G270 (the dialog's result state "Exported {n} rows." with Close) and G272
// (the selection stays after an export) in docs/research/slice11/decisions-11.md.
//
// DOM contract (shared with tests/unit/work/EvaluationTable-export.test.jsx):
// the control is the button "Export CSV" in main; the export dialog is a
// dialog or alertdialog whose last button that is not Cancel or Close sends
// the export; each list row's selection control is the checkbox in that row.
//
// Test data only: the seeded store is synthetic.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs as signInThroughForm } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice11', 'screens', '11b', 'after');
const LIST_HASH = '#/evaluations?status=closed&sort=-evaluationNumber';
const FILE_NAME_RE = /^groundline-[a-z0-9-]+-\d{8}-\d{4}\.csv$/;

/** The RPT-LIST-031 columns, in order, with the encounter split into its local date-time and zone (G267). */
const COLUMN_PATTERNS = Object.freeze([
  ['id', /evaluation id/i],
  ['program', /^program/i],
  ['careNavigator', /care navigator/i],
  ['qas', /^qas\b/i],
  ['encounterLocal', /^encounter (date|local|time)(?!.*zone)/i],
  ['encounterZone', /zone/i],
  ['encounterType', /encounter type/i],
  ['score', /^score/i],
  ['classification', /classification/i],
  ['severity', /severity/i],
  ['status', /^status/i],
  ['sla', /^sla\b/i],
  ['opsPersonnel', /operational personnel/i],
  ['updated', /^updated/i],
  ['mrn', /mrn/i],
]);

test.describe.configure({ mode: 'serial' });

/** Sign in, then count console errors from the signed-in page on (the signed-out check before sign-in answers 401). */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function main(page) {
  return page.getByRole('main');
}

function exportButton(page) {
  return main(page).getByRole('button', { name: 'Export CSV', exact: true });
}

function exportDialog(page) {
  return page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: /export/i });
}

function bodyRows(page) {
  return main(page).locator('[data-slot="data-table"] table tbody tr');
}

/** RFC 4180 records of a CSV text (CRLF or LF record ends, quoted fields, doubled quotes). */
function parseCsv(text) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && body[i + 1] === '\n') i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** The header and data records of an export file: after the `Field,Value` block and its empty line when the metadata is included. */
function exportTable(text) {
  const records = parseCsv(text);
  let start = 0;
  if (records[0]?.[0] === 'Field' && records[0]?.[1] === 'Value') {
    start = records.findIndex((record) => record.length === 1 && record[0] === '') + 1;
    expect(start, 'the empty line after the metadata block').toBeGreaterThan(0);
  }
  const [header, ...rows] = records.slice(start);
  return { header, rows: rows.filter((record) => !(record.length === 1 && record[0] === '')) };
}

/** The index of each RPT-LIST-031 column in the header, in order. */
function columnsOf(header) {
  const at = {};
  let from = 0;
  for (const [name, pattern] of COLUMN_PATTERNS) {
    const index = header.findIndex((label, i) => i >= from && pattern.test(label));
    expect(index, `column ${name} in ${JSON.stringify(header)}`).toBeGreaterThanOrEqual(0);
    at[name] = index;
    from = index + 1;
  }
  return at;
}

/** Open the export dialog, check the row set it names, send it and catch the download; returns the file name, the parsed file and the dialog. */
async function exportAndDownload(page, rowSet) {
  await exportButton(page).click();
  const dialog = exportDialog(page);
  await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(dialog).toContainText(rowSet);
  const buttons = await dialog.getByRole('button').all();
  const names = await Promise.all(buttons.map(async (button) => ((await button.getAttribute('aria-label')) ?? (await button.innerText())).trim()));
  const sendAt = names.map((name, i) => (/^(cancel|close)$/i.test(name) ? -1 : i)).filter((i) => i >= 0).at(-1);
  expect(sendAt, `a send button among ${JSON.stringify(names)}`).toBeGreaterThanOrEqual(0);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: LIVE_TIMEOUT }), buttons[sendAt].click()]);
  // The browser may run remotely, where download.path() is unavailable: save a local copy in the test's output folder.
  const filePath = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(filePath);
  const text = await readFile(filePath, 'utf8');
  return { fileName: download.suggestedFilename(), file: exportTable(text), dialog };
}

async function closeDialog(page) {
  const dialog = exportDialog(page);
  await dialog.getByRole('button', { name: /^close$/i }).last().click();
  await expect(dialog).toHaveCount(0, { timeout: LIVE_TIMEOUT });
}

/**
 * Every ID GET /api/evaluations returns for the filter, across pages, with the session's cookies and the
 * expected-user header every API read carries (identity-access design, expected-user check).
 */
async function listIds(page, query, userId) {
  const ids = [];
  let cursor = null;
  let total = null;
  for (let pageNo = 0; pageNo < 50; pageNo += 1) {
    const params = new URLSearchParams({ ...query, limit: '200', ...(cursor ? { cursor } : {}) });
    const res = await page.request.get(`/api/evaluations?${params}`, { headers: { 'X-Groundline-Expected-User': userId } });
    expect(res.status()).toBe(200);
    const body = await res.json();
    total ??= body.meta.total;
    ids.push(...body.data.map((row) => row.id));
    cursor = body.meta.nextCursor;
    if (!cursor) return { ids, total };
  }
  throw new Error('The list never returned a null nextCursor.');
}

// ---------------------------------------------------------------------------

// @spec UI-WORK-EXPORT-001, UI-WORK-EXPORT-002, UI-WORK-EXPORT-003, UI-WORK-FILTER-008, UI-WORK-TABLE-023, UI-WORK-FILTER-013, RPT-LIST-031, RPT-LIST-039, RPT-LIST-040
test('a QA Lead exports every closed evaluation with nothing ticked, then exactly three ticked rows, which stay selected', async ({ browser }) => {
  const session = await signInAs(browser, 'qa_lead', { path: LIST_HASH, viewport: { width: 1280, height: 900 } });
  const { page, watch } = session;
  try {
    const expected = await listIds(page, { status: 'closed', sort: '-evaluationNumber' }, session.user.id);
    expect(expected.ids.length, 'closed evaluations in the seeded store').toBeGreaterThan(3);
    expect(expected.total).toBe(expected.ids.length);

    await expect(bodyRows(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(exportButton(page)).toBeVisible();

    // Nothing ticked: the whole filtered set, every page, every RPT-LIST-031 column (MRN and QAS hidden in the table).
    const all = await exportAndDownload(page, new RegExp(`\\bAll ${expected.total} matching\\b`));
    expect(all.fileName).toMatch(FILE_NAME_RE);
    const allAt = columnsOf(all.file.header);
    expect(all.file.rows).toHaveLength(expected.total);
    expect(all.file.rows.map((row) => row[allAt.id]).sort()).toEqual([...expected.ids].sort());
    for (const row of all.file.rows) expect(row[allAt.status], row[allAt.id]).toMatch(/closed/i);
    await expect(all.dialog).toContainText(`Exported ${expected.total} rows.`);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'evaluation-export-all-qa-lead.png'), fullPage: true });
    await closeDialog(page);

    // Three ticked rows: exactly those, and they stay ticked after the export.
    const picked = [];
    for (let i = 0; i < 3; i += 1) {
      const row = bodyRows(page).nth(i);
      picked.push((await row.getByRole('link').first().innerText()).trim());
      await row.getByRole('checkbox').click();
      await expect(row.getByRole('checkbox')).toBeChecked();
    }
    await expect(exportButton(page)).toBeVisible();
    const selected = await exportAndDownload(page, /\b3 selected\b/);
    expect(selected.fileName).toMatch(FILE_NAME_RE);
    const selectedAt = columnsOf(selected.file.header);
    expect(selected.file.rows.map((row) => row[selectedAt.id]).sort()).toEqual([...picked].sort());
    await expect(selected.dialog).toContainText('Exported 3 rows.');
    await page.screenshot({ path: path.join(SHOTS_DIR, 'evaluation-export-selected-qa-lead.png'), fullPage: true });
    await closeDialog(page);
    for (let i = 0; i < 3; i += 1) await expect(bodyRows(page).nth(i).getByRole('checkbox')).toBeChecked();

    // The pipeline table view carries the control; the board view has no table toolbar and none.
    await goToHash(page, '#/pipeline?view=table');
    await expect(bodyRows(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(exportButton(page)).toBeVisible();
    await goToHash(page, '#/pipeline?view=board');
    await expect(main(page).locator('[data-slot="board-column"]').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(exportButton(page)).toHaveCount(0);

    expect(watch.consoleErrors, 'console errors').toEqual([]);
  } finally {
    await session.context.close();
  }
});

// @spec UI-WORK-EXPORT-006, UI-WORK-TABLE-023
test('a QAS sees no export control and no selection column on My evaluations', async ({ browser }) => {
  const session = await signInAs(browser, 'qas', { path: '#/evaluations' });
  const { page, watch } = session;
  try {
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('My evaluations', { timeout: LIVE_TIMEOUT });
    await expect(bodyRows(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    for (const kind of ['button', 'link', 'menuitem']) await expect(page.getByRole(kind, { name: /export/i }), kind).toHaveCount(0);
    await expect(main(page).locator('[data-slot="data-table"] table').getByRole('checkbox')).toHaveCount(0);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'evaluation-export-none-qas.png'), fullPage: true });
    expect(watch.consoleErrors, 'console errors').toEqual([]);
  } finally {
    await session.context.close();
  }
});
