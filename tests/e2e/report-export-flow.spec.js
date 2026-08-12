// Browser scenario for report and drill-down exports across role sessions
// against the seeded store on port 5174 (build slice 11, sub-slice 11b, area
// B14; decisions G226, G269 and G270):
//
//   1. a Program Director opens the seeded report for the Program Director
//      audience from #/reports and exports it through "Export CSV": the file
//      is named groundline-<slug>-<YYYYMMDD-HHmm>.csv with the report name as
//      its slug, its metadata names the definition, and the dialog confirms
//      "Exported {n} rows."; the Program Director is offered no "Include full
//      MRNs" choice;
//   2. the Program Director follows a report figure to its drill page and
//      exports the drill-down;
//   3. the Administrator opens the same report, follows the same kind of
//      figure to its drill page and exports it with full MRNs and a reason;
//   4. the Administrator's audit history, filtered to exports
//      (#/audit?entityType=export&action=export.generated), lists the three
//      export.generated events under their label from AUDIT_ACTION_LABELS
//      (never the raw code), and the audit store holds them with their kind,
//      definition, identifier mode and, for the full export, the reason.
//
// No session logs a console error once signed in (DATA-BUILD-011). Two role
// sessions side by side (DATA-BUILD-010). Both are close-only citations
// (G256), and so are IAM-CLIENT-009 (exports fetched by the data layer and
// saved from a Blob: the download is a blob URL, never /api) and
// IAM-CLIENT-010 (no API resource opened by navigation: no page in either
// session ever navigates to /api).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md (CSV
// Export: Export requests, Writer: metadata, file name, Audit, Delivery) and
// the data-platform design (Audit Event Store; GET /api/audit-events).
//
// Exports only append audit events, so the scenario leaves every record as it
// was. Test
// data only: the seeded store is synthetic and the reason is fictional.
import { expect, test } from '@playwright/test';

import { AUDIT_ACTION_LABELS, label } from '../../src/ui/labels.js';
import {
  asSignedInUser,
  closeExportDialog,
  EXPORT_FILE_RE,
  exportDialog,
  exportFromDialog,
  followDrillLink,
  LIVE_TIMEOUT,
  openReport,
  reportName,
  seededDefinitions,
} from './helpers/report-flow.js';
import { signInAs as signInThroughForm } from './helpers/sessions.js';

const FULL_REASON = 'Reconciling the pilot report with the program office.';

test.describe.configure({ mode: 'serial' });

/** Sign in, then count console errors from the signed-in page on (the signed-out check before sign-in answers 401). */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

const main = (page) => page.getByRole('main');
// The slug is the lower-case name with anything other than letters, digits and hyphens removed (RPT Writer, File name).
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9-]/g, '');

/** Record every top-level navigation and every download URL of a page. */
function watchDelivery(page) {
  const seen = { navigations: [], downloads: [] };
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) seen.navigations.push(frame.url());
  });
  page.on('download', (download) => seen.downloads.push(download.url()));
  return seen;
}

/** Follow the first drillable figure of the open report page to the drill page. */
async function drillFromReport(page) {
  await followDrillLink(page);
  await expect(main(page).getByRole('button', { name: 'Export CSV', exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
}

// @spec DATA-BUILD-010, DATA-BUILD-011, IAM-CLIENT-009, IAM-CLIENT-010
test('a Program Director exports a report and a drill-down, the Administrator exports a drill-down with full MRNs and a reason, and the audit history lists the three exports by label', async ({
  browser,
}) => {
  test.setTimeout(360_000);
  const admin = await signInAs(browser, 'administrator');
  const director = await signInAs(browser, 'program_director');
  const delivery = { admin: watchDelivery(admin.page), director: watchDelivery(director.page) };
  try {
    const seeded = await seededDefinitions(admin.page.request);
    const definition = seeded.byAudience.program_director;
    const name = reportName(definition);

    // 1. The report export, masked, with its metadata.
    await openReport(director.page, name);
    await main(director.page).getByRole('button', { name: 'Export CSV', exact: true }).click();
    await expect(exportDialog(director.page)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(exportDialog(director.page).getByRole('checkbox', { name: /full MRNs/i }), 'no full-identifier choice without identifiers.exportFull').toHaveCount(0);
    await director.page.keyboard.press('Escape');
    await expect(exportDialog(director.page)).toHaveCount(0);
    const report = await exportFromDialog(director.page);
    expect(report.fileName).toMatch(EXPORT_FILE_RE);
    expect(report.fileName.startsWith(`groundline-${slugOf(name)}-`), report.fileName).toBe(true);
    expect(report.text).toContain(definition.id);
    expect(report.text).toContain(name);
    expect(report.body.meta.auditEventIds).toHaveLength(1);
    await closeExportDialog(director.page);

    // 2. The drill-down export from a report figure.
    await drillFromReport(director.page);
    const drill = await exportFromDialog(director.page);
    expect(drill.fileName).toMatch(EXPORT_FILE_RE);
    expect(drill.body.meta.auditEventIds).toHaveLength(1);
    await closeExportDialog(director.page);

    // 3. The Administrator's full-identifier drill-down export.
    await openReport(admin.page, name);
    await drillFromReport(admin.page);
    const full = await exportFromDialog(admin.page, { full: true, reason: FULL_REASON });
    expect(full.fileName).toMatch(EXPORT_FILE_RE);
    expect(full.body.meta.auditEventIds).toHaveLength(1);
    await closeExportDialog(admin.page);

    // 4. The audit store and the audit history screen.
    const auditRes = await admin.page.request.get('/api/audit-events?entityType=export&limit=200', await asSignedInUser(admin.page.request));
    expect(auditRes.status()).toBe(200);
    const events = (await auditRes.json()).data;
    const byId = (eventId) => events.find((e) => e.id === eventId);
    const [reportEvent, drillEvent, fullEvent] = [report, drill, full].map((x) => byId(x.body.meta.auditEventIds[0]));
    expect(reportEvent).toMatchObject({ action: 'export.generated', entityType: 'export', actorUserId: director.user.id, details: { kind: 'report', definitionId: definition.id, identifiers: 'masked' } });
    expect(drillEvent).toMatchObject({ action: 'export.generated', actorUserId: director.user.id, details: { kind: 'drilldown', identifiers: 'masked' } });
    expect(fullEvent).toMatchObject({ action: 'export.generated', actorUserId: admin.user.id, reason: FULL_REASON, details: { kind: 'drilldown', identifiers: 'full' } });

    const exportLabel = label(AUDIT_ACTION_LABELS, 'export.generated');
    expect(exportLabel).not.toBe('export.generated');
    await admin.page.evaluate(() => {
      window.location.hash = '#/audit?entityType=export&action=export.generated';
    });
    await expect(admin.page).toHaveURL(/#\/audit\?/, { timeout: LIVE_TIMEOUT });
    const rows = main(admin.page).locator('tbody tr, [role="row"]').filter({ hasText: exportLabel });
    await expect.poll(() => rows.count(), { timeout: LIVE_TIMEOUT, message: 'export rows on the audit history' }).toBeGreaterThanOrEqual(3);
    await expect(rows.filter({ hasText: director.user.name }).first()).toBeVisible();
    await expect(rows.filter({ hasText: admin.user.name }).first()).toBeVisible();
    await expect(main(admin.page).getByText('export.generated', { exact: true })).toHaveCount(0);

    // Delivery: every file came from a Blob, and no page ever navigated to /api.
    for (const [role, seen] of Object.entries(delivery)) {
      for (const url of seen.downloads) expect(url, `${role}: download source`).toMatch(/^blob:/);
      for (const url of seen.navigations) expect(new URL(url).pathname.startsWith('/api'), `${role}: navigated to ${url}`).toBe(false);
    }
    expect(delivery.director.downloads).toHaveLength(2);
    expect(delivery.admin.downloads).toHaveLength(1);

    expect([...director.watch.consoleErrors], 'program_director: console errors').toEqual([]);
    expect([...admin.watch.consoleErrors], 'administrator: console errors').toEqual([]);
  } finally {
    await director.context.close();
    await admin.context.close();
  }
});
