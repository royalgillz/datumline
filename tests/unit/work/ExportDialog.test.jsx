// The export control and its dialog, src/work/ExportCsv.jsx (build slice 11,
// sub-slice 11b, area B2): ExportCsvButton opens ExportDialog, which names
// the row set, offers "Data only" and, for holders of
// `identifiers.exportFull`, "Include full MRNs" with IAM's reason prompt;
// Confirm sends the export through the client data layer; the dialog then
// shows its result (row count, the not-available count, Open in new tab,
// Copy to clipboard, Close) or the failure, and saves the file from a Blob.
// The last part renders every export host in the App for QAS and Operational
// Personnel and finds no export control.
//
// //
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions
// and Export: Export, MRN masking, Ownership), docs/intent/reporting/
// reporting-design.md (CSV Export: Export requests, "Every export body also
// carries includeMetadata ..., identifiers (masked by default, or full) and,
// with full, reason", the 10-character reason rule, EXPORT_TOO_LARGE, the
// confirmation "Exported 48 rows. 2 selected evaluations were not
// available."; Writer: Delivery), the identity-access design (CSV export:
// `data.export`, `identifiers.exportFull` with a reason of at least 10
// characters; the client shows QAS and Operational Personnel no export
// control), the design-system design (failures in assertive live regions),
// the shell-and-navigation design (Unsaved-Changes Guard) and decisions
// G268 to G272 in docs/research/slice11/decisions-11.md.
//
// Module contract (G270 and the 11b B2 plan notes):
//   ExportCsvButton({ kind, body, rowSetLabel }) from src/work/ExportCsv.jsx
//   reads the session (user, capabilities, boot). Without `data.export` it
//   renders nothing. With it, a button "Export CSV" opens the export dialog,
//   which shows `rowSetLabel`, sends `{ ...body, includeMetadata,
//   identifiers, reason? }` to `POST /api/exports/<kind>` through the boot
//   (src/data/exports.js requestExport) and saves the answer with saveCsv.
//
// DOM contract where the decisions leave the detail open:
//   - the export dialog is the open dialog (role dialog or alertdialog) that
//     is not the unsaved-changes dialog; its send button is the dialog's
//     button whose name starts with "Export" or "Download";
//   - "Data only" and "Include full MRNs" are checkboxes with those names;
//     the reason is the dialog's textbox whose name holds "reason" (any
//     case), and a field message is part of its accessible description;
//   - the result state holds "Exported {n} rows." and, with unavailable
//     selected rows, "{k} selected evaluations were not available.", the
//     controls "Open in new tab" (a button calling window.open, or a link
//     with target _blank) and "Copy to clipboard", and a "Close" button;
//   - a failure shows inside the dialog in an element with role="alert" or
//     aria-live="assertive" holding the server's message and request ID;
//   - the unsaved-changes dialog reads "Leave without saving?" with "Stay".
//
// Partial: UI-NAV-DIRTY-003 (the export dialog's entry in the registered
// forms), UI-DS-A11Y-022 (the export dialog's failures) and IAM-CLIENT-010
// (Open in new tab) are close-only markers cited per G256. The 5,000-ID
// limit, the selection rules and the row-set wording per list are area B3's.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.
import '../helpers/primitives-part1.jsx';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { maskMrn } from '../../../src/domain/masking.js';
import { encodeDrillTarget } from '../../../src/domain/metrics.js';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { UnsavedChangesProvider } from '../../../src/shell/unsavedChanges.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { ExportCsvButton } from '../../../src/work/ExportCsv.jsx';
import { createFakeApi, deferred, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import { capabilitiesFor, exportPath, exportResponse, fakeExportBoot, stubBlobUrls } from '../../helpers/ui/export-fixtures.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const FIND = { timeout: 15000 };
const EXPORT_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const OWN_ROLES = ['qas', 'ops_personnel'];
const LEAVE_QUESTION = 'Leave without saving?';

const FILTER_BODY = Object.freeze({ kind: 'filter', filter: { status: ['submitted'], programCode: ['HAVEN'] }, sort: '-updatedAtIso' });
const IDS_BODY = Object.freeze({ kind: 'ids', ids: Array.from({ length: 50 }, (_, i) => `EV-${1001 + i}`) });
const ALL_MATCHING = 'All 48 matching';
const FIFTY_SELECTED = '50 selected';

const REASON_MESSAGE = 'Describe why full MRNs are needed for this file.';

let blobs;
let clipboard;

// ---------------------------------------------------------------------------
// Rendering the control

/**
 * Render ExportCsvButton for `role` beside a small list (the host's content,
 * which an export must leave unchanged), in the session, unsaved-changes
 * registry and router the App provides. `responses` answer the export route.
 */
function renderExport({ role = 'qa_lead', responses, kind = 'evaluations', body = FILTER_BODY, rowSetLabel = ALL_MATCHING } = {}) {
  const account = authMeFor(role).data.user;
  const boot = fakeExportBoot({ responses, userId: account.id });
  const view = render(
    <SessionProvider user={account} capabilities={capabilitiesFor(role)} boot={boot} state="ready">
      <UnsavedChangesProvider>
        <HashRouterProvider>
          <TooltipProvider>
            <ul aria-label="Host list">
              <li>EV-1001 Submitted for QA Lead Review</li>
              <li>EV-1002 Coaching delivered</li>
            </ul>
            <ExportCsvButton kind={kind} body={body} rowSetLabel={rowSetLabel} />
          </TooltipProvider>
        </HashRouterProvider>
      </UnsavedChangesProvider>
    </SessionProvider>,
  );
  return { view, boot, user: userEvent.setup() };
}

function openDialogs() {
  return [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')];
}

/** The open export dialog (not the unsaved-changes dialog), or undefined. */
function exportDialog() {
  return openDialogs().find((d) => !(d.textContent ?? '').includes(LEAVE_QUESTION));
}

async function findExportDialog() {
  return waitFor(() => {
    const dialog = exportDialog();
    expect(dialog, 'the export dialog is open').toBeDefined();
    return dialog;
  }, FIND);
}

function sendButton(dialog) {
  const button = within(dialog)
    .getAllByRole('button')
    .find((b) => /^\s*(Export|Download)\b/i.test(b.textContent ?? ''));
  expect(button, 'the dialog has a send button named Export or Download').toBeDefined();
  return button;
}

function textOf(el) {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The assertive regions inside `root` that carry text. */
function assertiveText(root) {
  return [...root.querySelectorAll('[role="alert"], [aria-live="assertive"]')].map(textOf).filter(Boolean).join(' ');
}

async function openExport(user) {
  await user.click(screen.getByRole('button', { name: 'Export CSV' }));
  return findExportDialog();
}

/** The body of the one export request sent so far. */
function sentBody(boot) {
  const requests = boot.exportRequests();
  expect(requests).toHaveLength(1);
  return requests[0].body;
}

beforeEach(() => {
  resetBrowserState();
  blobs = stubBlobUrls();
});

afterEach(() => {
  clipboard?.restore();
  clipboard = undefined;
  blobs.restore();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the export roles', () => {
  // @spec UI-WORK-EXPORT-005, UI-WORK-EXPORT-009, RPT-CSV-022
  it.each(EXPORT_ROLES)('lets a %s export the named row set with masked MRNs, through the data layer, saved from a Blob', async (role) => {
    const response = exportResponse({ rowCount: 48 });
    const { boot, user } = renderExport({ role, responses: [reply(200, response)] });

    const dialog = await openExport(user);
    expect(textOf(dialog)).toContain(ALL_MATCHING);
    expect(within(dialog).getByRole('checkbox', { name: /^Data only/ })).not.toBeChecked();
    // Only identifiers.exportFull holders (the Administrator) are offered full MRNs.
    const fullMrns = within(dialog).queryByRole('checkbox', { name: /^Include full MRNs/ });
    if (role === 'administrator') expect(fullMrns).not.toBeChecked();
    else expect(fullMrns).toBeNull();

    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 48 rows\./, {}, FIND);

    expect(sentBody(boot)).toEqual({ ...FILTER_BODY, includeMetadata: true, identifiers: 'masked' });
    expect(boot.post).toHaveBeenCalledTimes(1);
    expect(boot.post.mock.calls[0][0]).toBe(exportPath('evaluations'));
    expect(boot.post.mock.calls[0][2]?.idempotencyKey, 'an export is not an intent').toBeUndefined();

    expect(blobs.created).toHaveLength(1);
    const [{ url, blob }] = blobs.created;
    expect(blob.type).toBe('text/csv;charset=utf-8');
    expect(await blobs.bytesOf(blob)).toEqual(new TextEncoder().encode(response.data.csv));
    expect(blobs.downloads).toEqual([{ href: url, download: response.data.fileName }]);
  });

  // @spec UI-WORK-EXPORT-010
  it('sends includeMetadata false when "Data only" is ticked', async () => {
    const { boot, user } = renderExport();
    const dialog = await openExport(user);
    await user.click(within(dialog).getByRole('checkbox', { name: /^Data only/ }));
    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 3 rows\./, {}, FIND);
    expect(sentBody(boot)).toEqual({ ...FILTER_BODY, includeMetadata: false, identifiers: 'masked' });
  });
});

describe('full MRNs through the reason prompt', () => {
  async function tickFullMrns(user, dialog) {
    await user.click(within(dialog).getByRole('checkbox', { name: /^Include full MRNs/ }));
    return within(dialog).findByRole('textbox', { name: /reason/i }, FIND);
  }

  // @spec UI-WORK-EXPORT-004, UI-WORK-EXPORT-009
  it('asks the Administrator for a required reason of at least 10 characters after trimming before sending full MRNs', async () => {
    const { boot, user } = renderExport({ role: 'administrator' });
    const dialog = await openExport(user);
    expect(within(dialog).queryByRole('textbox', { name: /reason/i }), 'no reason field before full MRNs are asked for').toBeNull();

    const reason = await tickFullMrns(user, dialog);
    expect(reason).toBeRequired();

    // Empty: refused in place, nothing sent.
    await user.click(sendButton(dialog));
    await waitFor(() => expect(reason).toHaveAttribute('aria-invalid', 'true'), FIND);
    expect(reason).toHaveAccessibleDescription(/\S/);
    expect(boot.exportRequests()).toEqual([]);

    // Nine characters once trimmed: still refused.
    await user.type(reason, '   Too short   ');
    await user.click(sendButton(dialog));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(boot.exportRequests()).toEqual([]);

    // Exactly ten characters: sent with full identifiers and the reason.
    await user.clear(reason);
    await user.type(reason, 'Audit 2026');
    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 3 rows\./, {}, FIND);
    expect(sentBody(boot)).toEqual({ ...FILTER_BODY, includeMetadata: true, identifiers: 'full', reason: 'Audit 2026' });
  });

  // @spec UI-WORK-EXPORT-004
  it('shows the server\'s 422 message on the reason field, keeps the dialog and saves no file', async () => {
    const refused = reply(422, {
      error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields: { reason: REASON_MESSAGE }, details: { requestId: 'req-export-reason' } },
    });
    const { boot, user } = renderExport({ role: 'administrator', responses: [refused] });
    const dialog = await openExport(user);
    const reason = await tickFullMrns(user, dialog);
    await user.type(reason, 'Quarterly payer reconciliation');
    await user.click(sendButton(dialog));

    await waitFor(() => expect(reason).toHaveAccessibleDescription(expect.stringContaining(REASON_MESSAGE)), FIND);
    expect(reason).toHaveValue('Quarterly payer reconciliation');
    expect(boot.exportRequests()).toHaveLength(1);
    expect(blobs.created).toEqual([]);
    expect(blobs.downloads).toEqual([]);
    expect(exportDialog()).toBeDefined();
  });

  // @spec UI-WORK-EXPORT-009
  it('goes back to masked MRNs, with no reason, when "Include full MRNs" is unticked', async () => {
    const { boot, user } = renderExport({ role: 'administrator' });
    const dialog = await openExport(user);
    const reason = await tickFullMrns(user, dialog);
    await user.type(reason, 'Quarterly payer reconciliation');
    await user.click(within(dialog).getByRole('checkbox', { name: /^Include full MRNs/ }));
    await waitFor(() => expect(within(dialog).queryByRole('textbox', { name: /reason/i })).toBeNull(), FIND);
    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 3 rows\./, {}, FIND);
    expect(sentBody(boot)).toEqual({ ...FILTER_BODY, includeMetadata: true, identifiers: 'masked' });
  });

  // @spec UI-NAV-DIRTY-003
  it('asks before closing while a reason is typed, and closes without asking while it is empty', async () => {
    const { user } = renderExport({ role: 'administrator' });
    let dialog = await openExport(user);
    const reason = await tickFullMrns(user, dialog);
    await user.type(reason, 'Quarterly payer reconciliation');

    await user.keyboard('{Escape}');
    const prompt = await waitFor(() => {
      const found = openDialogs().find((d) => (d.textContent ?? '').includes(LEAVE_QUESTION));
      expect(found, 'the unsaved-changes dialog').toBeDefined();
      return found;
    }, FIND);
    await user.click(within(prompt).getByRole('button', { name: 'Stay' }));
    await waitFor(() => expect(openDialogs().some((d) => (d.textContent ?? '').includes(LEAVE_QUESTION))).toBe(false), FIND);
    dialog = exportDialog();
    expect(dialog, 'Stay keeps the export dialog').toBeDefined();
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toHaveValue('Quarterly payer reconciliation');

    await user.clear(within(dialog).getByRole('textbox', { name: /reason/i }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(exportDialog()).toBeUndefined(), FIND);
    expect(screen.queryByText(LEAVE_QUESTION)).toBeNull();
  });
});

describe('the result state', () => {
  // @spec RPT-EXPORT-009
  it('states the exported row count and the unavailable count of a selection', async () => {
    const response = exportResponse({ rowCount: 48, excluded: { not_available: 2 } });
    const { boot, user } = renderExport({ body: IDS_BODY, rowSetLabel: FIFTY_SELECTED, responses: [reply(200, response)] });
    const dialog = await openExport(user);
    expect(textOf(dialog)).toContain(FIFTY_SELECTED);
    await user.click(sendButton(dialog));

    await within(dialog).findByText(/Exported 48 rows\./, {}, FIND);
    expect(textOf(dialog)).toContain('Exported 48 rows. 2 selected evaluations were not available.');
    expect(sentBody(boot)).toEqual({ ...IDS_BODY, includeMetadata: true, identifiers: 'masked' });
  });

  // @spec RPT-EXPORT-009
  it('names no unavailable count when every selected evaluation was exported', async () => {
    const { user } = renderExport({ body: IDS_BODY, rowSetLabel: FIFTY_SELECTED, responses: [reply(200, exportResponse({ rowCount: 50 }))] });
    const dialog = await openExport(user);
    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 50 rows\./, {}, FIND);
    expect(textOf(dialog)).not.toMatch(/not available/i);
  });

  // @spec RPT-CSV-023, IAM-CLIENT-010
  it('always offers "Open in new tab" on the blob URL and "Copy to clipboard" with the file text, then Close', async () => {
    const response = exportResponse({ rowCount: 2 });
    const { user } = renderExport({ responses: [reply(200, response)] });
    // After userEvent.setup(), which installs its own clipboard.
    clipboard = stubClipboard();
    const dialog = await openExport(user);
    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 2 rows\./, {}, FIND);
    const [{ url }] = blobs.created;

    const openControl =
      within(dialog).queryByRole('button', { name: /^Open in new tab/ }) ?? within(dialog).getByRole('link', { name: /^Open in new tab/ });
    if (openControl.tagName === 'A') {
      expect(openControl.getAttribute('href')).toBe(url);
      expect(openControl.getAttribute('target')).toBe('_blank');
    }
    const before = window.location.href;
    await user.click(openControl);
    expect(blobs.opened).toEqual([url]);
    expect(blobs.opened[0]).not.toMatch(/\/api\//);
    expect(window.location.href).toBe(before);

    await user.click(within(dialog).getByRole('button', { name: /^Copy to clipboard/ }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(1), FIND);
    expect(clipboard.writeText.mock.calls[0][0].replace(/^﻿/, '')).toBe(response.data.csv.replace(/^﻿/, ''));

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(exportDialog()).toBeUndefined(), FIND);
  });
});

describe('refusals and failures', () => {
  // @spec UI-WORK-EXPORT-008, UI-DS-A11Y-022
  it('shows the server\'s message for a 403, saves no file and leaves the list unchanged', async () => {
    const message = 'Your role cannot export data.';
    const { user } = renderExport({ responses: [replyError(403, 'FORBIDDEN', message, { action: 'data.export', requestId: 'req-export-403' })] });
    const list = screen.getByRole('list', { name: 'Host list' });
    const listBefore = list.innerHTML;

    const dialog = await openExport(user);
    await user.click(sendButton(dialog));

    await waitFor(() => expect(assertiveText(exportDialog())).toContain(message), FIND);
    expect(textOf(exportDialog())).not.toMatch(/Exported \d+ rows/);
    expect(within(exportDialog()).queryByRole('button', { name: /^Copy to clipboard/ })).toBeNull();
    expect(blobs.created).toEqual([]);
    expect(blobs.downloads).toEqual([]);
    expect(blobs.opened).toEqual([]);
    // The modal export dialog is still open, so the page behind it is outside the accessibility tree.
    expect(screen.getByRole('list', { name: 'Host list', hidden: true }).innerHTML).toBe(listBefore);
  });

  // @spec UI-DS-A11Y-022
  it.each([
    [
      'EXPORT_TOO_LARGE',
      replyError(422, 'EXPORT_TOO_LARGE', 'More than 50,000 rows match. Narrow the filters and export again.', {
        limitRows: 50000,
        rowCount: 61234,
        requestId: 'req-export-too-large',
      }),
      'More than 50,000 rows match. Narrow the filters and export again.',
      'req-export-too-large',
    ],
    [
      'a server failure',
      replyError(503, 'STORE_BUSY', 'The server is busy. Try again in a moment.', { requestId: 'req-export-busy' }),
      'The server is busy. Try again in a moment.',
      'req-export-busy',
    ],
  ])('shows %s inside the dialog in an assertive region with the request ID, and saves no file', async (_label, responder, message, requestId) => {
    const { user } = renderExport({ responses: [responder] });
    const dialog = await openExport(user);
    await user.click(sendButton(dialog));

    await waitFor(() => expect(assertiveText(exportDialog())).toContain(message), FIND);
    expect(assertiveText(exportDialog())).toContain(requestId);
    expect(blobs.created).toEqual([]);
    expect(blobs.downloads).toEqual([]);
  });

  // @spec UI-WORK-EXPORT-011
  it('sends one request while the export is out', async () => {
    const pending = deferred();
    const { boot, user } = renderExport({ responses: [pending] });
    const dialog = await openExport(user);
    await user.click(sendButton(dialog));
    await waitFor(() => expect(boot.exportRequests()).toHaveLength(1), FIND);
    const again = within(dialog)
      .queryAllByRole('button')
      .find((b) => /^\s*(Export|Download)\b/i.test(b.textContent ?? ''));
    if (again) await user.click(again);
    expect(boot.exportRequests()).toHaveLength(1);
    pending.release(reply(200, exportResponse()));
    await within(dialog).findByText(/Exported 3 rows\./, {}, FIND);
  });
});

describe('the 5,000-row limit of a selection', () => {
  const ids = (n) => Array.from({ length: n }, (_, i) => `EV-${String(10001 + i)}`);

  // @spec UI-WORK-EXPORT-013
  it('sends nothing for 5,001 selected rows and states the limit in the dialog', async () => {
    const { boot, user } = renderExport({ body: { kind: 'ids', ids: ids(5001) }, rowSetLabel: '5,001 selected evaluations' });
    const dialog = await openExport(user);
    await user.click(sendButton(dialog));
    await waitFor(() => expect(textOf(exportDialog())).toContain('Choose 5,000 evaluations or fewer to export.'), FIND);
    expect(assertiveText(exportDialog())).toContain('5,000');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(boot.exportRequests()).toEqual([]);
    expect(blobs.created).toEqual([]);
  });

  // @spec UI-WORK-EXPORT-013
  it('sends exactly 5,000 selected rows', async () => {
    const { boot, user } = renderExport({ body: { kind: 'ids', ids: ids(5000) }, rowSetLabel: '5,000 selected evaluations', responses: [reply(200, exportResponse({ rowCount: 5000 }))] });
    const dialog = await openExport(user);
    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 5,000 rows\./, {}, FIND);
    expect(sentBody(boot).ids).toHaveLength(5000);
  });
});

describe('QAS and Operational Personnel', () => {
  // @spec RPT-EXPORT-017, IAM-ROLE-032
  it.each(OWN_ROLES)('renders no export control for a %s', (role) => {
    const { boot } = renderExport({ role });
    expect(screen.queryByRole('button', { name: /export/i })).toBeNull();
    expect(screen.queryByText(/Export CSV/i)).toBeNull();
    expect(boot.exportRequests()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Every export host in the App (G269): the Evaluations list (My evaluations,
// My coaching), My performance and its drill-down, and the routes a QAS or
// Operational Personnel user cannot open (the SLA compliance view and the
// report pages). A QA Lead on the same harness sees the control, so the
// absence is not a page that never rendered.

const LIST_PATH = '/api/evaluations';
const INSIGHTS_PATH = '/api/reports/queries/insights';
const METRICS_PATH = '/api/reports/queries/metrics';
const DRILL_PATH = '/api/reports/queries/drilldown';
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });
const META = Object.freeze({ storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null });

function summaryRow(n) {
  return {
    id: `EV-${1040 + n}`,
    version: 3,
    status: 'submitted',
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000007',
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: authMeFor('qas').data.user.id,
    assignedQasUserId: authMeFor('qas').data.user.id,
    assignedOpsUserId: null,
    score: 92,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    mrnMasked: maskMrn(`SYN-${700100 + n}`),
    encounterTypeId: null,
    encounterLocal: '2026-10-02T09:30',
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    timezone: 'America/New_York',
    createdAtIso: '2026-10-02T14:00:00.000Z',
    updatedAtIso: '2026-10-07T14:00:00.000Z',
    allowedActions: [],
    activeAttempt: null,
  };
}

function drillRow(id) {
  return {
    rowType: 'evaluation',
    id,
    countedVersionNumber: null,
    startedAtIso: '2026-10-01T13:00:00.000Z',
    deadlineIso: '2026-10-02T13:00:00.000Z',
    closedAtIso: '2026-10-01T18:00:00.000Z',
    outcome: 'compliant',
    breachCategoryId: null,
    breachCategoryLabel: null,
    breachCategoryAlsoRecordedAs: [],
    breachExplanation: null,
    deletedDraft: false,
    evaluationVisible: true,
  };
}

function drillHash(key, page) {
  return `#/insights/drill?${encodeDrillTarget({ key, params: {}, part: 'population', page, asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: 'a1b2c3d4e5f60718' })}`;
}

const OWN_DRILL_KEY = Object.freeze({ qas: 'queue.my_drafts', ops_personnel: 'queue.my_coaching' });

/** Every export host, as the route a reader opens. */
function hostsFor(role) {
  const drill = drillHash(OWN_DRILL_KEY[role] ?? 'queue.awaiting_review', OWN_DRILL_KEY[role] ? 'me' : undefined);
  return [
    ['the evaluation list', '#/evaluations'],
    ['the Insights home (My performance)', '#/insights'],
    ['a drill-down', drill],
    ['the SLA compliance view', '#/sla/compliance'],
    ['the reports list', '#/reports'],
    ['a report', '#/reports/RPT-01JA4M3Z8K0000000000000001'],
    ['the report builder', '#/reports/builder'],
  ];
}

let live;

async function openAppAt(role, hash) {
  setViewportWidth(1280);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('GET', LIST_PATH, reply(200, { data: [summaryRow(1), summaryRow(2)], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: 2, excluded: {} } }));
  fake.on('POST', INSIGHTS_PATH, (request) => reply(200, { data: { page: request.body?.page, asOfIso: START_ISO, period: PERIOD, metrics: [], charts: {} }, meta: META }));
  fake.on('POST', METRICS_PATH, reply(200, { data: { values: [] }, meta: META }));
  fake.on('POST', DRILL_PATH, reply(200, { data: [drillRow('EV-1041')], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, total: 1, nextCursor: null, changedSinceFigure: false } }));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash });
  await screen.findByRole('banner', {}, FIND);
  await screen.findByRole('heading', { level: 1 }, FIND);
  // The list and the drill-down show their rows before the check (a row ID may show more than once).
  if (hash === '#/evaluations' || hash.startsWith('#/insights/drill')) await screen.findAllByText('EV-1041', {}, FIND);
  // Let the page finish its reads.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  return { fake };
}

/** Controls anywhere in the document (menus included) whose name or text mentions export. */
function exportControls() {
  return [...document.querySelectorAll('button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="checkbox"]')].filter((el) =>
    /export/i.test(`${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`),
  );
}

describe('every export host in the App', () => {
  beforeAll(async () => {
    await import('../../../src/app/App.jsx');
  }, 120000);

  afterEach(() => {
    live?.restore();
    live = undefined;
    resetAppGlobals();
  });

  // @spec RPT-EXPORT-017, IAM-ROLE-032
  describe.each(OWN_ROLES)('for a %s', (role) => {
    // @spec RPT-EXPORT-017, IAM-ROLE-032, UI-WORK-EXPORT-006
    it.each(hostsFor(role))('shows no export control on %s', async (_label, hash) => {
      const { fake } = await openAppAt(role, hash);
      expect(exportControls().map((el) => el.outerHTML)).toEqual([]);
      expect(document.body.textContent).not.toMatch(/Export CSV/i);
      expect(fake.requests.filter((r) => r.path.startsWith('/api/exports/'))).toEqual([]);
    });
  });

  // The control the absence above is measured against (UI-WORK-EXPORT-001 and the drill placement are areas B3 and B4).
  // @spec UI-WORK-EXPORT-001, UI-WORK-EXPORT-012
  it.each([
    ['the evaluation list', '#/evaluations'],
    ['a drill-down', drillHash('queue.awaiting_review')],
  ])('shows "Export CSV" to a QA Lead on %s of the same harness', async (_label, hash) => {
    await openAppAt('qa_lead', hash);
    expect(screen.getAllByRole('button', { name: /Export CSV/ }).length).toBeGreaterThan(0);
  });
});

// Showcase WCAG review A2 (SC 2.4.3): the dialog mounts only while open, so the button refocuses itself.
describe('focus after the export dialog closes', () => {
  const exportButton = () => screen.getByRole('button', { name: 'Export CSV' });

  // @spec UI-WORK-EXPORT-015
  it('returns focus to "Export CSV" after Escape on the form', async () => {
    const { user } = renderExport({ responses: [] });
    await openExport(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(exportDialog()).toBeUndefined(), FIND);
    await waitFor(() => expect(document.activeElement).toBe(exportButton()), FIND);
  });

  // @spec UI-WORK-EXPORT-015
  it('returns focus to "Export CSV" after Close on the result', async () => {
    const { user } = renderExport({ responses: [reply(200, exportResponse({ rowCount: 2 }))] });
    const dialog = await openExport(user);
    await user.click(sendButton(dialog));
    await within(dialog).findByText(/Exported 2 rows\./, {}, FIND);
    await user.click(within(exportDialog()).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(exportDialog()).toBeUndefined(), FIND);
    await waitFor(() => expect(document.activeElement).toBe(exportButton()), FIND);
  });
});
