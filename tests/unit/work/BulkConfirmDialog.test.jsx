// The bulk confirmation step (build slice 5, sub-slice 5c, area A3):
// BulkConfirmDialog in src/work/BulkBar.jsx, the ConfirmDialog a QA Lead
// passes before a bulk Assign to Operations or bulk Accept and close is sent
// from a selection in the evaluation table. Covered here: the dialog restates
// the effect with the number of evaluations it will send; bulk assign collects
// the assignee through a Combobox of the program's eligible Operational
// Personnel and optional instructions; bulk accept collects an optional
// comment; selected rows the client already knows are ineligible (wrong
// status, High or Critical for bulk assign, live state overdue or
// overdue_follow_up) are listed as "Not included" with their reason and are
// never sent; and, through the real App on #/evaluations, the bulk bar offers
// each action for its status, no request leaves before the confirmation, and
// the confirmed request carries explicit items with the versions seen.
//
// Staged under tests/_pending/unit/work/; the 5c pre-flight moves it unchanged
// to tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions
// and Export: "What is sent", "Confirmation"), the evaluation-page design
// (Confirmation policy: a ConfirmDialog for bulk actions started only from
// the evaluation table's selection), the evaluation-workflow design (Bulk
// actions: bodies `{ items: [{ id, baseVersion }], assignedOpsUserId,
// instructions? }` and `{ items: [{ id, baseVersion }], comment? }`; the
// endpoints POST /api/evaluations/actions/bulkAssignToOperations and
// bulkAcceptCoaching), docs/research/slice5/slice5-plan.json (5c A3) and
// decisions G103, G127 and G129 of docs/research/slice5/decisions-5.md.
//
// Module contract (G129 and the 5c A3 plan notes):
//   BulkConfirmDialog({ action, rows, onConfirm, onCancel }) from
//   src/work/BulkBar.jsx, open while mounted. `action` is the bulk key
//   (`bulkAssignToOperations` or `bulkAcceptCoaching`); `rows` are the
//   selected EvaluationSummary rows as seen at selection, so `row.version` is
//   the baseVersion sent. onConfirm receives the request body:
//   `{ items: [{ id, baseVersion }], assignedOpsUserId, instructions? }` or
//   `{ items: [{ id, baseVersion }], comment? }`. onCancel runs on Cancel.
//
// Contract choices where no design fixes the detail:
//   - the assignee choices are the active Operational Personnel of the rows'
//     program in the bootstrap user directory (SLA's eligibleOwnersFor for
//     `ops_coaching`, the same list the single Assign to Operations panel
//     offers);
//   - the bulk assign effect reads "Assign {n} evaluations to {assignee name}
//     and start Ops Coaching" (the design's example) once an assignee is
//     chosen, {n} counting only the rows that will be sent; the bulk accept
//     effect names the count ("{n} evaluations") and closing;
//   - the confirm button's accessible name starts with the action's
//     ACTION_LABELS label ("Assign to Operations", "Accept and close");
//   - the "Not included" rows are the items of a list named "Not included"
//     (aria-label, or aria-labelledby its heading), each item holding the
//     row's ID and its reason:
//     a wrong status names the row's status label (long or short), High or
//     Critical reads "High or Critical", an overdue live state names its
//     LIVE_STATE_LABELS label;
//   - the dialog is the ConfirmDialog alertdialog; its instructions field is
//     the textbox named "Instructions" and the comment the textbox named
//     "Comment"; the assignee is the dialog's only combobox;
//   - on the table, each row's selection control is the checkbox in that row,
//     and the bulk bar's buttons are named from the action label (the count
//     may follow).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { maskMrn } from '../../../src/domain/masking.js';
import { PreviewRouterProvider } from '../../../src/shell/router.jsx';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS, LIVE_STATE_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { BulkConfirmDialog } from '../../../src/work/BulkBar.jsx';
import { createFakeApi, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, DIRECTORY_USERS, MY_WORK_PATH, myWorkBody, openAttempt, START_ISO } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const FIND = { timeout: 15000 };
const ASSIGN = ACTION_LABELS.bulkAssignToOperations;
const ACCEPT = ACTION_LABELS.bulkAcceptCoaching;
const LIST_PATH = '/api/evaluations';
const ASSIGN_PATH = '/api/evaluations/actions/bulkAssignToOperations';
const ACCEPT_PATH = '/api/evaluations/actions/bulkAcceptCoaching';
const INSTRUCTIONS = 'Coach on the safety screening script before the next shift.';
const COMMENT = 'Coaching confirmed on the two follow-up calls.';

/** The program's Operational Personnel in the bootstrap directory: two eligible, three not. */
const OPS_ONE = DIRECTORY_USERS.opsPersonnel;
const OPS_TWO = Object.freeze({ id: userId(11), name: 'Test Ops Personnel Two', role: 'ops_personnel', status: 'active', programCodes: ['HAVEN'] });
const OPS_OTHER_PROGRAM = Object.freeze({ id: userId(12), name: 'Test Ops Personnel Nova', role: 'ops_personnel', status: 'active', programCodes: ['NOVA'] });
const OPS_INACTIVE = Object.freeze({ id: userId(13), name: 'Test Ops Personnel Former', role: 'ops_personnel', status: 'inactive', programCodes: ['HAVEN'] });
const DIRECTORY = Object.freeze([...Object.values(DIRECTORY_USERS), OPS_TWO, OPS_OTHER_PROGRAM, OPS_INACTIVE]);

// ---------------------------------------------------------------------------
// Rows

/** An EvaluationSummary row (EVAL design EvaluationSummary; the list columns). */
function summaryRow(n, overrides = {}) {
  return {
    id: `EV-${1100 + n}`,
    version: 3,
    status: 'submitted',
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000007',
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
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
    ...overrides,
  };
}

/** An open QA Lead Review attempt on track at START_ISO (Thursday 12:00 EDT). */
const ON_TRACK = () =>
  openAttempt({ n: 1, dueSoonAtIso: '2026-10-08T21:00:00.000Z', deadlineIso: '2026-10-08T22:00:00.000Z', followUpAtIso: '2026-10-09T22:00:00.000Z' });
/** Overdue since Wednesday 10:00 EDT, follow-up not yet reached. */
const OVERDUE = (stageType = 'qa_lead_review') =>
  openAttempt({
    n: 2,
    stageType,
    startedAtIso: '2026-10-06T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T13:00:00.000Z',
    deadlineIso: '2026-10-07T14:00:00.000Z',
    followUpAtIso: '2026-10-09T14:00:00.000Z',
  });
/** Past its follow-up instant too. */
const OVERDUE_FOLLOW_UP = () =>
  openAttempt({
    n: 3,
    startedAtIso: '2026-10-05T13:00:00.000Z',
    dueSoonAtIso: '2026-10-06T13:00:00.000Z',
    deadlineIso: '2026-10-06T14:00:00.000Z',
    followUpAtIso: '2026-10-07T14:00:00.000Z',
  });

const submitted = (n, extra = {}) => summaryRow(n, { activeAttempt: ON_TRACK(), ...extra });
const delivered = (n, extra = {}) =>
  summaryRow(n, { status: 'coaching_delivered', assignedOpsUserId: OPS_ONE.id, activeAttempt: { ...ON_TRACK(), stageType: 'qa_lead_verification' }, ...extra });
const severe = (n, key) => submitted(n, { scoreClassification: key, effectiveSeverity: key, score: key === 'critical' ? 40 : 61 });

// ---------------------------------------------------------------------------
// The dialog on its own

function testBoot() {
  const snapshot = Object.freeze({
    state: 'ready',
    liveStatus: Object.freeze({ serverOffsetMs: 0 }),
    bootstrap: Object.freeze({ users: DIRECTORY }),
  });
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    onLiveEvent: () => () => {},
  };
}

function renderDialog({ action, rows, onConfirm = vi.fn(), onCancel = vi.fn() }) {
  const user = authMeFor('qa_lead').data.user;
  render(
    <SessionProvider user={user} capabilities={user.capabilities} boot={testBoot()} state="ready">
      <PreviewRouterProvider initialPath="#/evaluations">
        <TooltipProvider>
          <BulkConfirmDialog action={action} rows={rows} onConfirm={onConfirm} onCancel={onCancel} />
        </TooltipProvider>
      </PreviewRouterProvider>
    </SessionProvider>,
  );
  return { onConfirm, onCancel, user: userEvent.setup() };
}

const dialog = () => screen.getByRole('alertdialog');
const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const dialogText = () => squash(dialog().textContent);

function confirmButton(label) {
  return within(dialog()).getByRole('button', { name: new RegExp(`^${label}`) });
}

async function chooseAssignee(user, name) {
  await user.click(within(dialog()).getByRole('combobox'));
  await user.click(within(document.body).getByRole('option', { name }));
}

/** The "Not included" entry for `id`, or null. */
function notIncludedEntry(id) {
  const list = within(dialog()).queryByRole('list', { name: 'Not included' });
  if (!list) return null;
  return within(list).queryAllByRole('listitem').find((li) => li.textContent.includes(id)) ?? null;
}

describe('BulkConfirmDialog on its own', () => {
  beforeEach(() => {
    // Only Date is faked: the live state of a row is judged at START_ISO, while the dialog's own timers run.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(START_ISO));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  // @spec UI-WORK-BULK-015, UI-WORK-BULK-016, UI-PAGE-CONFIRM-004
  it('restates the bulk assign effect with the count it will send and the chosen assignee', async () => {
    const { user } = renderDialog({ action: 'bulkAssignToOperations', rows: [submitted(1), submitted(2)] });
    expect(dialog()).toBeTruthy();
    await chooseAssignee(user, OPS_TWO.name);
    expect(dialogText()).toContain(`Assign 2 evaluations to ${OPS_TWO.name} and start Ops Coaching`);
  });

  // @spec UI-WORK-BULK-016
  it('offers as assignees only the active Operational Personnel of the program', async () => {
    const { user } = renderDialog({ action: 'bulkAssignToOperations', rows: [submitted(1)] });
    await user.click(within(dialog()).getByRole('combobox'));
    const names = within(document.body).getAllByRole('option').map((option) => squash(option.textContent));
    expect(names.sort()).toEqual([OPS_ONE.name, OPS_TWO.name].sort());
  });

  // @spec UI-WORK-BULK-016, UI-WORK-BULK-019
  it('sends explicit items with the versions seen, the assignee and the typed instructions', async () => {
    const rows = [submitted(1, { version: 4 }), submitted(2, { version: 9 })];
    const { user, onConfirm } = renderDialog({ action: 'bulkAssignToOperations', rows });
    await chooseAssignee(user, OPS_ONE.name);
    await user.type(within(dialog()).getByRole('textbox', { name: /Instructions/ }), INSTRUCTIONS);
    await user.click(confirmButton(ASSIGN));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const body = onConfirm.mock.calls[0][0];
    expect(body.items).toEqual([
      { id: 'EV-1101', baseVersion: 4 },
      { id: 'EV-1102', baseVersion: 9 },
    ]);
    expect(body.assignedOpsUserId).toBe(OPS_ONE.id);
    expect(body.instructions).toBe(INSTRUCTIONS);
  });

  // @spec UI-WORK-BULK-016
  it('lets the instructions stay empty for bulk assign', async () => {
    const { user, onConfirm } = renderDialog({ action: 'bulkAssignToOperations', rows: [submitted(1)] });
    await chooseAssignee(user, OPS_ONE.name);
    await user.click(confirmButton(ASSIGN));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const body = onConfirm.mock.calls[0][0];
    expect(body).toMatchObject({ items: [{ id: 'EV-1101', baseVersion: 3 }], assignedOpsUserId: OPS_ONE.id });
    expect(body.instructions ?? null).toBeNull();
  });

  // @spec UI-WORK-BULK-017, UI-WORK-BULK-015
  it('collects an optional comment for bulk Accept and close, with no assignee, and restates the effect', async () => {
    const rows = [delivered(1), delivered(2, { version: 6 })];
    const { user, onConfirm } = renderDialog({ action: 'bulkAcceptCoaching', rows });
    expect(within(dialog()).queryByRole('combobox')).toBeNull();
    expect(dialogText()).toMatch(/\b2 evaluations\b/);
    expect(dialogText()).toMatch(/close/i);
    await user.type(within(dialog()).getByRole('textbox', { name: /Comment/ }), COMMENT);
    await user.click(confirmButton(ACCEPT));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0]).toEqual({
      items: [
        { id: 'EV-1101', baseVersion: 3 },
        { id: 'EV-1102', baseVersion: 6 },
      ],
      comment: COMMENT,
    });
  });

  // @spec UI-WORK-BULK-017
  it('sends bulk Accept and close with the comment left empty', async () => {
    const { user, onConfirm } = renderDialog({ action: 'bulkAcceptCoaching', rows: [delivered(1)] });
    await user.click(confirmButton(ACCEPT));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const body = onConfirm.mock.calls[0][0];
    expect(body.items).toEqual([{ id: 'EV-1101', baseVersion: 3 }]);
    expect(body.comment ?? null).toBeNull();
  });

  // @spec UI-WORK-BULK-018, UI-WORK-BULK-019
  it('lists wrong-status, High, Critical and overdue rows as "Not included" with their reasons and never sends them', async () => {
    const rows = [
      submitted(1),
      summaryRow(2, { status: 'returned' }),
      severe(3, 'high'),
      severe(4, 'critical'),
      submitted(5, { activeAttempt: OVERDUE() }),
      submitted(6, { activeAttempt: OVERDUE_FOLLOW_UP() }),
      submitted(7),
    ];
    const { user, onConfirm } = renderDialog({ action: 'bulkAssignToOperations', rows });

    expect(dialogText()).toContain('Not included');
    const returned = notIncludedEntry('EV-1102');
    expect(returned, 'the returned row is listed').toBeTruthy();
    expect(squash(returned.textContent)).toMatch(new RegExp(`${STATUS_LABELS.returned.long}|${STATUS_LABELS.returned.short}`));
    for (const id of ['EV-1103', 'EV-1104']) {
      const entry = notIncludedEntry(id);
      expect(entry, `${id} is listed`).toBeTruthy();
      expect(squash(entry.textContent)).toContain('High or Critical');
    }
    expect(squash(notIncludedEntry('EV-1105')?.textContent)).toContain(LIVE_STATE_LABELS.overdue);
    expect(squash(notIncludedEntry('EV-1106')?.textContent)).toMatch(/Overdue/);
    expect(notIncludedEntry('EV-1101')).toBeNull();
    expect(notIncludedEntry('EV-1107')).toBeNull();

    await chooseAssignee(user, OPS_ONE.name);
    expect(dialogText()).toContain(`Assign 2 evaluations to ${OPS_ONE.name} and start Ops Coaching`);
    await user.click(confirmButton(ASSIGN));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].items.map((item) => item.id)).toEqual(['EV-1101', 'EV-1107']);
  });

  // @spec UI-WORK-BULK-018, UI-WORK-BULK-019
  it('includes a High coaching_delivered row in bulk Accept and close but leaves out an overdue one', async () => {
    const rows = [delivered(1, { scoreClassification: 'high', effectiveSeverity: 'high', score: 61 }), delivered(2, { activeAttempt: OVERDUE('qa_lead_verification') }), submitted(3)];
    const { user, onConfirm } = renderDialog({ action: 'bulkAcceptCoaching', rows });
    expect(notIncludedEntry('EV-1101')).toBeNull();
    expect(squash(notIncludedEntry('EV-1102')?.textContent)).toMatch(/Overdue/);
    expect(squash(notIncludedEntry('EV-1103')?.textContent)).toMatch(new RegExp(`${STATUS_LABELS.submitted.long}|${STATUS_LABELS.submitted.short}`));
    await user.click(confirmButton(ACCEPT));
    expect(onConfirm.mock.calls[0][0].items).toEqual([{ id: 'EV-1101', baseVersion: 3 }]);
  });

  // The confirm used to look available here and did nothing when activated (walkthrough W5, critique C1).
  // @spec UI-WORK-BULK-033, UI-DS-OVERLAY-010
  it('draws the confirm unavailable (aria-disabled, still focusable) when no selected row can be sent, and sends nothing on it', async () => {
    const rows = [delivered(1, { activeAttempt: OVERDUE('qa_lead_verification') }), submitted(2)];
    const { user, onConfirm } = renderDialog({ action: 'bulkAcceptCoaching', rows });
    expect(dialogText()).toContain('None of the selected evaluations can be sent with this action.');
    const confirm = confirmButton(ACCEPT);
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm.disabled, 'focusable, not natively disabled').toBe(false);
    await user.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(dialog()).toBeTruthy();
    // "Not included" follows the effect line directly, before any input (critique C8).
    const effect = within(dialog()).getByText('None of the selected evaluations can be sent with this action.');
    const list = within(dialog()).getByRole('list', { name: 'Not included' });
    expect(effect.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-WORK-BULK-033
  it('keeps the confirm available while some row can be sent, and lists "Not included" before the inputs', async () => {
    const rows = [submitted(1), severe(2, 'high')];
    renderDialog({ action: 'bulkAssignToOperations', rows });
    expect(confirmButton(ASSIGN)).not.toHaveAttribute('aria-disabled', 'true');
    const list = within(dialog()).getByRole('list', { name: 'Not included' });
    const field = within(dialog()).getByRole('combobox');
    expect(list.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING, '"Not included" before the assignee field').toBeTruthy();
  });

  // @spec UI-PAGE-CONFIRM-004, EVAL-BULK-012
  it('sends nothing on Cancel', async () => {
    const { user, onConfirm, onCancel } = renderDialog({ action: 'bulkAcceptCoaching', rows: [delivered(1)] });
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Through the App on #/evaluations

let live;

function listBody(rows) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: rows.length, excluded: {} } };
}

/** GET /api/evaluations over `rows`; `?ids=` reads answer the named rows. */
function listOf(rows) {
  return (request) => {
    const q = new URLSearchParams(request.query ?? '');
    if (q.has('ids')) return reply(200, listBody(rows.filter((row) => q.get('ids').split(',').includes(row.id))));
    return reply(200, listBody(rows));
  };
}

function appliedBody(items, status) {
  return {
    data: { results: items.map((item) => ({ id: item.id, outcome: 'applied', record: summaryRow(Number(item.id.slice(3)) - 1100, { status, version: item.baseVersion + 1 }) })) },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [] },
  };
}

async function openList(rows) {
  setViewportWidth(1600);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const authMe = authMeFor('qa_lead');
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.appVersion = APP_VERSION;
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('GET', LIST_PATH, listOf(rows));
  fake.on('POST', ASSIGN_PATH, (request) => reply(200, appliedBody(request.body.items, 'assigned_ops')));
  fake.on('POST', ACCEPT_PATH, (request) => reply(200, appliedBody(request.body.items, 'closed')));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash: '#/evaluations' });
  await screen.findByRole('banner', {}, FIND);
  await within(screen.getByRole('main')).findByRole('table', {}, FIND);
  return { fake, user: userEvent.setup() };
}

async function selectRows(user, ids) {
  const table = within(screen.getByRole('main')).getByRole('table');
  for (const id of ids) {
    const row = within(table).getByRole('link', { name: id }).closest('tr');
    await user.click(within(row).getByRole('checkbox'));
  }
}

const bulkButton = (label) => within(screen.getByRole('main')).findByRole('button', { name: new RegExp(`^${label}`) }, FIND);

/** Let pending promise reactions and React work settle; these App cases run on real timers (flush needs fake ones). */
async function settleApp() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('the bulk confirmation through the App', () => {
  beforeAll(async () => {
    await import('../../../src/app/App.jsx');
  }, 120000);

  beforeEach(() => {
    resetBrowserState();
    window.sessionStorage.clear();
    // As in the block above: the client judges each row's live state at now, so the clock reads START_ISO.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(START_ISO));
  });

  afterEach(() => {
    vi.useRealTimers();
    live?.restore();
    live = undefined;
    resetAppGlobals();
    resetBrowserState();
    vi.restoreAllMocks();
  });

  // @spec UI-WORK-BULK-002, UI-WORK-BULK-015, UI-WORK-BULK-016, UI-WORK-BULK-019, UI-PAGE-CONFIRM-004, EVAL-BULK-014
  it('offers Assign to Operations for submitted rows, confirms first, and sends only the eligible rows with their seen versions', async () => {
    const rows = [submitted(1), submitted(2, { version: 5 }), severe(3, 'high')];
    const { fake, user } = await openList(rows);
    await selectRows(user, ['EV-1101', 'EV-1102', 'EV-1103']);
    await user.click(await bulkButton(ASSIGN));

    const confirm = await screen.findByRole('alertdialog', {}, FIND);
    expect(fake.requestsTo('POST', ASSIGN_PATH)).toHaveLength(0);
    expect(squash(confirm.textContent)).toContain('Not included');

    await chooseAssignee(user, OPS_ONE.name);
    expect(fake.requestsTo('POST', ASSIGN_PATH)).toHaveLength(0);
    await user.type(within(confirm).getByRole('textbox', { name: /Instructions/ }), INSTRUCTIONS);
    await user.click(confirmButton(ASSIGN));
    await settleApp();

    const sent = fake.requestsTo('POST', ASSIGN_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({
      items: [
        { id: 'EV-1101', baseVersion: 3 },
        { id: 'EV-1102', baseVersion: 5 },
      ],
      assignedOpsUserId: OPS_ONE.id,
      instructions: INSTRUCTIONS,
    });
    expect(sent[0].body.items.some((item) => item.id === 'EV-1103')).toBe(false);
    expect(sent[0].headers['idempotency-key']).toBeTruthy();
  });

  // @spec UI-WORK-BULK-003, UI-WORK-BULK-017, UI-PAGE-CONFIRM-004, EVAL-BULK-012
  it('offers Accept and close for coaching_delivered rows and sends nothing until the confirmation, nothing at all on Cancel', async () => {
    const rows = [delivered(1), delivered(2)];
    const { fake, user } = await openList(rows);
    await selectRows(user, ['EV-1101', 'EV-1102']);

    await user.click(await bulkButton(ACCEPT));
    let confirm = await screen.findByRole('alertdialog', {}, FIND);
    expect(fake.requestsTo('POST', ACCEPT_PATH)).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await settleApp();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fake.requestsTo('POST', ACCEPT_PATH)).toHaveLength(0);

    await user.click(await bulkButton(ACCEPT));
    confirm = await screen.findByRole('alertdialog', {}, FIND);
    await user.type(within(confirm).getByRole('textbox', { name: /Comment/ }), COMMENT);
    await user.click(confirmButton(ACCEPT));
    await settleApp();

    const sent = fake.requestsTo('POST', ACCEPT_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({
      items: [
        { id: 'EV-1101', baseVersion: 3 },
        { id: 'EV-1102', baseVersion: 3 },
      ],
      comment: COMMENT,
    });
  });
});
