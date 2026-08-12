// Report flows in the browser against the seeded store on port 5174 (build
// slice 11, sub-slice 11b, area B14): the steps the slice-11 Playwright
// scenarios share, driven through the real report screens and the real
// export dialog.
//
//   seededDefinitions(request)      the seeded report definitions, read
//                                   through the Administrator's session
//                                   (`request` is that page's
//                                   `page.request`): { all, byAudience,
//                                   archived, dirty }. The report seed steps
//                                   create one published definition per
//                                   audience role, one archived and one
//                                   published with unpublished working-draft
//                                   changes (RPT-SEED-002 to 004); their
//                                   IDs are ULIDs, so they are read, never
//                                   assumed.
//   buildDraft(page, draft)         opens #/reports/builder and fills a new
//                                   working draft: name, description,
//                                   audience, grouping, metrics, chart type
//                                   and the "Preview as" user.
//   publishFromBuilder(page)        saves a new draft first (the address
//                                   becomes #/reports/builder?id=RPD-...,
//                                   G278), then publishes it; resolves to
//                                   { id, record } from the publish answer.
//   definitionAction(page, button, action)
//                                   clicks a builder lifecycle button (Save
//                                   draft, Publish, Archive, ...), confirms
//                                   its dialog when one opens, and resolves
//                                   to the action's 200 answer body.
//   openReport(page, name)          opens #/reports and follows the link
//                                   named `name` to its report page.
//   exportFromDialog(page, { full, reason })
//                                   opens "Export CSV" in main, ticks
//                                   "Include full MRNs" and types the reason
//                                   when `full`, sends, and resolves to
//                                   { dialog, fileName, text, body } with the
//                                   downloaded file's text and the export
//                                   answer's body; the dialog is left open in
//                                   its result state.
//   closeExportDialog(page)         closes that result state.
//   slice11Visits(role, seeded)     the slice-11 screens a role reaches, for
//                                   the crawl, the axe run and the engine
//                                   passes; openVisit(page, visit) opens one
//                                   and waits for it to settle.
//
// DOM contract, shared with the 11b unit tests (B2, B5, B6, B7):
//   - builder fields: "Name" (textbox), "Description" (textarea),
//     "Audience", "Group by" and "Chart type" (a radiogroup, or a Select or
//     Combobox trigger), "Add metric" and "Preview as" (Combobox or Select
//     triggers whose options are named by catalog labels and user names);
//     radio and option names come from the G280 label maps; the preview pane
//     is a region named "Preview"; the lifecycle buttons are "Save draft",
//     "Publish", "Archive", "Unarchive" and "Delete", and a confirming dialog
//     button starts with the same word;
//   - the report list's rows link to #/reports/{id} by the definition name;
//   - the export dialog is the open dialog holding "export" in its text; its
//     send button's name starts with "Export" or "Download"; the result state
//     holds "Exported {n} rows." and a "Close" button.
//
// Final location: tests/e2e/helpers/report-flow.js, so the imports below are relative to that place.
//
// Test data only: the seeded store is synthetic and every definition name a
// scenario creates is fictional.

import { expect } from '@playwright/test';

import { METRICS } from '../../../src/domain/metrics/catalog.js';
import { label, REPORT_AUDIENCE_LABELS, REPORT_CHART_TYPE_LABELS, REPORT_GROUP_BY_LABELS } from '../../../src/ui/labels.js';

export const PRODUCT = 'Groundline';
export const LIVE_TIMEOUT = 30000;
export const DEFINITIONS_API = '/api/report-definitions';
export const AUDIENCE_ROLES = Object.freeze(['qa_lead', 'ops_lead', 'program_director']);
/** The export file name: `groundline-<slug>-<YYYYMMDD-HHmm>.csv` (RPT CSV Export, Writer). */
export const EXPORT_FILE_RE = /^groundline-[a-z0-9-]+-\d{8}-\d{4}\.csv$/;
export const WIDE = Object.freeze({ width: 1280, height: 800 });
export const NARROW = Object.freeze({ width: 390, height: 844 });

const RPD_IN_URL = /[?&]id=(RPD-[0-9A-HJKMNP-TV-Z]{26})\b/;

const main = (page) => page.getByRole('main');
const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Move the hash in the page (a same-document navigation, as the router expects). */
export async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

/** The highest published version of a definition, or null. */
export function latestVersion(definition) {
  const versions = definition?.publishedVersions ?? [];
  return versions.length ? versions.reduce((a, b) => (b.publishedVersion > a.publishedVersion ? b : a)) : null;
}

/** Published version `n` of a definition, or null. */
export function versionOf(definition, n) {
  return (definition?.publishedVersions ?? []).find((v) => v.publishedVersion === n) ?? null;
}

/** The audience of a definition's latest published version (the working draft's when none). */
export function audienceOf(definition) {
  return latestVersion(definition)?.content.audience ?? definition.workingDraft?.audience ?? null;
}

/** The name a report page shows for version `n` (the latest when omitted). */
export function reportName(definition, n) {
  return (n === undefined ? latestVersion(definition) : versionOf(definition, n))?.content.name ?? definition.workingDraft?.name;
}

/**
 * The request options of an authenticated API read: the expected-user header with the session's own user ID,
 * read from GET /api/auth/me (the one route without the expected-user check), as the client sends it
 * (identity-access design, expected-user check).
 * @param {import('@playwright/test').APIRequestContext} request a signed-in page's `page.request`
 */
export async function asSignedInUser(request) {
  const me = await request.get('/api/auth/me');
  expect(me.status(), 'the session reads its own user').toBe(200);
  return { headers: { 'X-Groundline-Expected-User': (await me.json()).data.user.id } };
}

/**
 * The seeded report definitions, each read in full through the Administrator's session.
 * @param {import('@playwright/test').APIRequestContext} request the Administrator page's `page.request`
 */
export async function seededDefinitions(request) {
  const asUser = await asSignedInUser(request);
  const listed = await request.get(`${DEFINITIONS_API}?limit=200`, asUser);
  expect(listed.status(), 'the Administrator lists the report definitions').toBe(200);
  const all = [];
  for (const row of (await listed.json()).data) {
    const read = await request.get(`${DEFINITIONS_API}/${encodeURIComponent(row.id)}`, asUser);
    expect(read.status(), `the Administrator reads ${row.id}`).toBe(200);
    all.push((await read.json()).data);
  }
  const published = all.filter((d) => d.status === 'published' && !d.deleted);
  const byAudience = Object.fromEntries(AUDIENCE_ROLES.map((role) => [role, published.find((d) => !d.hasUnpublishedChanges && audienceOf(d) === role)]));
  const archived = all.find((d) => d.status === 'archived' && !d.deleted);
  const dirty = published.find((d) => d.hasUnpublishedChanges);
  for (const role of AUDIENCE_ROLES) expect(byAudience[role], `a seeded published definition for ${role}`).toBeTruthy();
  expect(archived, 'a seeded archived definition').toBeTruthy();
  expect(dirty, 'a seeded definition with unpublished changes').toBeTruthy();
  return { all, byAudience, archived, dirty };
}

/** A field that is a radiogroup, or a Select or Combobox trigger, named `name` in main. */
function choiceControl(page, name) {
  return main(page).getByRole('radiogroup', { name }).or(main(page).getByRole('combobox', { name })).first();
}

/** Choose the option or radio named `optionName` in a choice control. */
export async function choose(page, control, optionName) {
  await expect(control).toBeVisible({ timeout: LIVE_TIMEOUT });
  if ((await control.getAttribute('role')) === 'radiogroup') {
    const radio = control.getByRole('radio', { name: optionName, exact: true });
    await radio.click();
    await expect(radio).toBeChecked();
    return;
  }
  await control.click();
  await page.getByRole('option', { name: optionName, exact: true }).click();
}

/**
 * Open #/reports/builder and fill a new working draft.
 * @param {import('@playwright/test').Page} page an Administrator page
 * @param {{ name: string, description?: string, audience?: string, groupBy?: string, metrics?: string[], chartType?: string, previewAs?: string }} draft
 *   keys are the domain keys (audience role, grouping, metric catalog keys, chart type); `previewAs` is a user's name
 */
export async function buildDraft(page, { name, description = '', audience = 'qa_lead', groupBy = 'program', metrics = ['quality.evaluations'], chartType = 'table', previewAs } = {}) {
  await goToHash(page, '#/reports/builder');
  await expect(page).toHaveTitle(`Report builder · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  const m = main(page);
  await m.getByRole('textbox', { name: /^Name/ }).fill(name);
  if (description) await m.getByLabel(/^Description/).fill(description);
  await choose(page, choiceControl(page, /^Audience/), label(REPORT_AUDIENCE_LABELS, audience));
  await choose(page, choiceControl(page, /^Group by/), label(REPORT_GROUP_BY_LABELS, groupBy));
  for (const key of metrics) await choose(page, m.getByRole('combobox', { name: /^Add metric/ }), METRICS[key].label);
  await choose(page, choiceControl(page, /^Chart type/), label(REPORT_CHART_TYPE_LABELS, chartType));
  if (previewAs) await choose(page, m.getByRole('combobox', { name: /^Preview as/ }), previewAs);
  await expect(m.getByRole('region', { name: /^Preview/ })).toBeVisible({ timeout: LIVE_TIMEOUT });
}

/**
 * Click a builder lifecycle button and confirm its dialog when one opens; resolves to the action's answer body.
 * @param {import('@playwright/test').Page} page
 * @param {string} button the button name ("Save draft", "Publish", "Archive", ...)
 * @param {string} action the API action or `create` (POST /api/report-definitions)
 */
export async function definitionAction(page, button, action) {
  const matches = (response) => {
    if (response.request().method() !== 'POST') return false;
    const path = new URL(response.url()).pathname;
    return action === 'create' ? path === DEFINITIONS_API : new RegExp(`^${DEFINITIONS_API}/RPD-[^/]+/actions/${action}$`).test(path);
  };
  const answered = page.waitForResponse(matches, { timeout: LIVE_TIMEOUT });
  await main(page).getByRole('button', { name: new RegExp(`^${escapeRe(button)}\\b`) }).click();
  const confirm = page
    .getByRole('alertdialog')
    .or(page.getByRole('dialog'))
    .last()
    .getByRole('button', { name: new RegExp(`^${escapeRe(button.split(' ')[0])}\\b`) });
  // A confirming dialog is optional (Archive and Delete ask; Save draft and Publish may not).
  const response = await Promise.race([answered, confirm.waitFor({ timeout: 3000 }).then(() => null, () => answered)]);
  const settled = response ?? (await Promise.all([answered, confirm.click()]))[0];
  expect(settled.status(), `${button}: ${await settled.text()}`).toBe(action === 'create' ? 201 : 200);
  return settled.json();
}

/**
 * Publish the working draft open in the builder, saving a new draft first.
 * @returns {Promise<{ id: string, record: object }>}
 */
export async function publishFromBuilder(page) {
  if (!RPD_IN_URL.test(page.url())) {
    await definitionAction(page, 'Save draft', 'create');
    await expect(page).toHaveURL(RPD_IN_URL, { timeout: LIVE_TIMEOUT });
  }
  const id = page.url().match(RPD_IN_URL)[1];
  const body = await definitionAction(page, 'Publish', 'publish');
  expect(body.data.id).toBe(id);
  expect(body.data.status).toBe('published');
  return { id, record: body.data };
}

/** Open #/reports and follow the link named `name` to its report page. */
export async function openReport(page, name) {
  await goToHash(page, '#/reports');
  await expect(page).toHaveTitle(`Reports · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  const link = main(page).getByRole('link', { name, exact: true });
  await expect(link).toBeVisible({ timeout: LIVE_TIMEOUT });
  await link.click({ timeout: LIVE_TIMEOUT });
  await expect(page).toHaveURL(/#\/reports\/RPD-[0-9A-HJKMNP-TV-Z]{26}/, { timeout: LIVE_TIMEOUT });
  await expect(page).toHaveTitle(`${name} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
}

/** The open export dialog. */
export function exportDialog(page) {
  return page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: /export/i }).last();
}

/**
 * Export through the "Export CSV" control in main and catch the download.
 * @param {import('@playwright/test').Page} page
 * @param {{ full?: boolean, reason?: string }} [options] full: tick "Include full MRNs" and type `reason`
 * @returns {Promise<{ dialog: import('@playwright/test').Locator, fileName: string, text: string, body: object }>}
 */
export async function exportFromDialog(page, { full = false, reason } = {}) {
  await main(page).getByRole('button', { name: 'Export CSV', exact: true }).click();
  const dialog = exportDialog(page);
  await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
  if (full) {
    await dialog.getByRole('checkbox', { name: /^Include full MRNs/ }).check();
    await dialog.getByRole('textbox', { name: /reason/i }).fill(reason);
  }
  const isExport = (response) => response.request().method() === 'POST' && new URL(response.url()).pathname.startsWith('/api/exports/');
  const [download, response] = await Promise.all([
    page.waitForEvent('download', { timeout: LIVE_TIMEOUT }),
    page.waitForResponse(isExport, { timeout: LIVE_TIMEOUT }),
    dialog.getByRole('button', { name: /^(Export|Download)\b/ }).click(),
  ]);
  expect(response.status(), await response.text()).toBe(200);
  const body = await response.json();
  // The shared browser runs remotely, so the file is read through its stream, never by a local path.
  const text = await new Promise((resolve, reject) => {
    download.createReadStream().then((stream) => {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      stream.on('error', reject);
    }, reject);
  });
  await expect(dialog).toContainText(new RegExp(`Exported ${body.data.rowCount} rows?\\.`));
  return { dialog, fileName: download.suggestedFilename(), text, body };
}

/** Close the export dialog's result state. */
export async function closeExportDialog(page) {
  const dialog = exportDialog(page);
  await dialog.getByRole('button', { name: /^Close$/ }).last().click();
  await expect(dialog).toHaveCount(0, { timeout: LIVE_TIMEOUT });
}

/**
 * The slice-11 screens `role` reaches: the Reports list, report pages (the
 * latest version at 1280 and 390 px, and version 1), the builder for the
 * Administrator, and the export dialogs. A visit is
 * { hash, title?, viewport, ready?, dialog?: 'export' | 'export-full', drillFrom?: true }:
 *   - `title` the expected document title before " · Groundline" (none: any);
 *   - `ready` locators that must show before checking;
 *   - `dialog` opens the export dialog on the page (export-full ticks
 *     "Include full MRNs" without typing a reason, so no form turns dirty);
 *   - `drillFrom` opens the first drill link of the report page's figures.
 * @param {string} role
 * @param {{ byAudience: object, archived: object, dirty: object, all: object[] }} seeded
 */
export function slice11Visits(role, seeded) {
  const reportTable = (p) => p.locator('#main-content table, #main-content [data-metric-key]');
  const reportVisits = (definition) => [
    { hash: `#/reports/${definition.id}`, title: reportName(definition), viewport: WIDE, ready: [reportTable] },
    { hash: `#/reports/${definition.id}?version=1`, title: reportName(definition, 1), viewport: WIDE, ready: [reportTable] },
  ];
  if (role === 'administrator') {
    const own = seeded.byAudience.program_director;
    return [
      { hash: '#/reports', title: 'Reports', viewport: WIDE },
      { hash: '#/reports', title: 'Reports', viewport: NARROW },
      ...seeded.all.filter((d) => !d.deleted && latestVersion(d)).flatMap(reportVisits),
      { hash: `#/reports/${own.id}`, title: reportName(own), viewport: NARROW, ready: [reportTable] },
      { hash: '#/reports/builder', title: 'Report builder', viewport: WIDE },
      { hash: `#/reports/builder?id=${seeded.dirty.id}`, title: 'Report builder', viewport: WIDE, ready: [(p) => p.getByRole('main').getByRole('region', { name: /^Preview/ })] },
      { hash: `#/reports/builder?id=${seeded.dirty.id}`, title: 'Report builder', viewport: NARROW },
      { hash: `#/reports/${own.id}`, title: reportName(own), viewport: WIDE, ready: [reportTable], dialog: 'export-full' },
      { hash: '#/evaluations', viewport: WIDE, ready: [(p) => p.locator('#main-content [data-slot="data-table"] tbody tr')], dialog: 'export' },
      { hash: '#/sla/compliance', title: 'SLA compliance', viewport: WIDE, dialog: 'export' },
    ];
  }
  const own = seeded.byAudience[role];
  const visits = [
    { hash: '#/reports', title: 'Reports', viewport: WIDE },
    ...reportVisits(own),
    { hash: `#/reports/${own.id}`, title: reportName(own), viewport: NARROW, ready: [reportTable] },
    { hash: `#/reports/${own.id}`, title: reportName(own), viewport: WIDE, ready: [reportTable], dialog: 'export' },
    { hash: `#/reports/${own.id}`, title: 'Figure drill-down', viewport: WIDE, drillFrom: true, dialog: 'export' },
  ];
  for (const extra of [seeded.archived, seeded.dirty]) if (audienceOf(extra) === role) visits.push(...reportVisits(extra));
  return visits;
}

/**
 * Follow the report page's first drill link to the drill page. A bar or line chart draws its figures as marks; their
 * drill links are in the data table it shows on request, so the table is opened when no link shows.
 */
export async function followDrillLink(page) {
  const link = main(page).locator('a[href^="#/insights/drill?"]').first();
  const showTable = main(page).getByRole('button', { name: 'Show data table' }).first();
  await expect(link.or(showTable), 'a report figure').toBeVisible({ timeout: LIVE_TIMEOUT });
  if (!(await link.isVisible())) await showTable.click();
  await expect(link, 'a drillable report figure').toBeVisible({ timeout: LIVE_TIMEOUT });
  await link.click({ timeout: LIVE_TIMEOUT });
  await expect(page).toHaveURL(/#\/insights\/drill\?/, { timeout: LIVE_TIMEOUT });
}

/** Open a visit, wait for its page (and the drill page or dialog it asks for) to settle. */
export async function openVisit(page, { hash, title, viewport, ready = [], dialog, drillFrom = false }) {
  await page.setViewportSize(viewport);
  // The same hash twice in a row fires no hashchange, so reload instead.
  if ((await page.evaluate(() => window.location.hash)) === hash) await page.reload();
  else await goToHash(page, hash);
  await expect(main(page).getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  for (const locate of ready) await expect(locate(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  if (drillFrom) {
    await followDrillLink(page);
    await expect(main(page).getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  }
  if (title) await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  if (dialog) {
    await main(page).getByRole('button', { name: 'Export CSV', exact: true }).click();
    await expect(exportDialog(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
    if (dialog === 'export-full') {
      await exportDialog(page).getByRole('checkbox', { name: /^Include full MRNs/ }).check();
      await expect(exportDialog(page).getByRole('textbox', { name: /reason/i })).toBeVisible();
    }
  }
  await page.evaluate(() => document.fonts.ready);
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(500);
}

/** Close every open overlay (export dialogs hold no typed text, so Escape closes them). */
export async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
}
