// The bulk Accept and close Open link (build slice 6, sub-slice 6c, area C2):
// BulkResultDialog in src/work/BulkBar.jsx after a bulkAcceptCoaching
// response, and where its Open link goes. Covered here: an item refused with
// BREACH_DOCUMENTATION_REQUIRED is listed with its reason and an Open link for
// completion one at a time; on the pipeline table view, Open opens the side
// panel (`peek`) with the hosted verification panel and Accept and close
// preselected (the bulk key `bulkAcceptCoaching` mapped to `acceptCoaching`);
// on the Evaluations list, Open navigates through
// `routeFor({ type: "evaluation", id, focus: "verification" })` and the
// verify-mode panel shows its action cards with none preselected.
//
// Staged under tests/_pending/slice6/unit/work/; the 6b pre-flight (6c merged into 6b, G152) moves it
// unchanged to tests/unit/work/ (G147), so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions
// and Export: Result, the Open link per list), the evaluation-page design
// (Confirmation policy: the bulk result list; Page Modes: a bulk key
// preselects its single action), the evaluation-workflow design (Bulk
// actions: the per-item error codes), the SLA design (bulk items overdue at
// their turn fail with BREACH_DOCUMENTATION_REQUIRED and are completed one at
// a time) and decisions G140 and G142 in docs/research/slice6/decisions-6.md.
//
// The slice-5 half (bulk Assign to Operations, focus `decision` on the
// Evaluations list) is tests/unit/work/BulkResultDialog.test.jsx; this file
// is the Accept and close half. UI-PAGE-CONFIRM-007 and EVAL-BULK-013 also
// name BULK_ITEM_NOT_ELIGIBLE, which only bulkAssignToOperations returns
// (high_or_critical, EVAL-BULK-008); the slice-5 file covers that code.
//
// Module contract (G129, G139, G142):
//   BulkResultDialog({ action, results, onOpen, onRetry }) from
//   src/work/BulkBar.jsx, open while mounted; activating a not-applied row's
//   Open control calls onOpen with that row (its ID, or an object carrying
//   `id`). Through the App, the bulk bar's host routes onOpen per list.
//
// DOM contract (shared with BulkResultDialog.test.jsx and the 6a
// verification panel tests): the not-applied rows are the items of the list
// whose name starts with "Not applied", each with an Open control whose name
// starts with "Open"; the verification panel is the element marked
// `data-shortcut-region` holding the h2 "Verify coaching", its action cards
// radios named from "Accept and close" and "Return to Operations"; on the
// table each row's selection control is the checkbox in that row, the bulk
// bar button and the confirm button are named from "Accept and close".
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { maskMrn } from '../../../src/domain/masking.js';
import { PreviewRouterProvider } from '../../../src/shell/router.jsx';
import { routeFor } from '../../../src/shell/routes.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { BulkResultDialog } from '../../../src/work/BulkBar.jsx';
import { createFakeApi, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { coachingDelivered, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, DIRECTORY_USERS, MY_WORK_PATH, myWorkBody, openAttempt } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const FIND = { timeout: 15000 };
const BULK_ACCEPT = ACTION_LABELS.bulkAcceptCoaching;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const LIST_PATH = '/api/evaluations';
const ACCEPT_PATH = '/api/evaluations/actions/bulkAcceptCoaching';
const OPS = DIRECTORY_USERS.opsPersonnel;
const BREACH_REASON = 'Overdue: needs breach documentation';
const REFUSED = 'EV-1106';

// ---------------------------------------------------------------------------
// Fixtures shaped as tests/api/evaluations/bulk.test.js receives them

function itemError(code, message, details = {}, fields = {}) {
  return { code, message, fields, details };
}

const HOUR_MS = 60 * 60 * 1000;

/** An open QA Lead Verification attempt on track at the wall clock. */
const VERIFYING = () =>
  openAttempt({
    n: 4,
    stageType: 'qa_lead_verification',
    // On track at the wall clock: these App cases run on real timers, and the confirm dialog leaves out a row it
    // computes as overdue at server-adjusted now (UI-WORK-BULK-018), so fixed October deadlines would send nothing.
    dueSoonAtIso: new Date(Date.now() + 24 * HOUR_MS).toISOString(),
    deadlineIso: new Date(Date.now() + 25 * HOUR_MS).toISOString(),
    followUpAtIso: new Date(Date.now() + 49 * HOUR_MS).toISOString(),
  });

/** A coaching_delivered EvaluationSummary row (EVAL design EvaluationSummary; the list columns). */
function deliveredRow(n, overrides = {}) {
  return {
    id: `EV-${1100 + n}`,
    version: 6,
    status: 'coaching_delivered',
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000007',
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
    assignedOpsUserId: OPS.id,
    score: 78,
    scoreClassification: 'medium',
    effectiveSeverity: 'medium',
    flags: [],
    mrnMasked: maskMrn(`SYN-${700100 + n}`),
    encounterTypeId: null,
    encounterLocal: '2026-10-02T09:30',
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    timezone: 'America/New_York',
    createdAtIso: '2026-10-02T14:00:00.000Z',
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    allowedActions: [],
    activeAttempt: VERIFYING(),
    ...overrides,
  };
}

const applied = (n) => ({ id: `EV-${1100 + n}`, outcome: 'applied', record: deliveredRow(n, { status: 'closed', version: 7, activeAttempt: null }) });
const failed = (n, error) => ({ id: `EV-${1100 + n}`, outcome: 'failed', error });

const BREACH = itemError(
  'BREACH_DOCUMENTATION_REQUIRED',
  'This verification is overdue; document the breach.',
  { attemptId: 'ATT-01JA4M3Z8K0000000000000004', stageType: 'qa_lead_verification', deadlineIso: '2026-10-07T22:00:00.000Z' },
  { breach: 'Required' },
);
const STALE = itemError('STALE_VERSION', 'This evaluation changed since you loaded it.', { baseVersion: 6, version: 7 });

// ---------------------------------------------------------------------------
// Queries

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

function resultDialog() {
  const found = [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')].find((d) => d.textContent.includes('Not applied'));
  if (!found) throw new Error('No bulk result dialog is open');
  return found;
}

function notAppliedItem(id, root = resultDialog()) {
  const item = within(within(root).getByRole('list', { name: /^Not applied/ }))
    .getAllByRole('listitem')
    .find((li) => li.textContent.includes(id));
  if (!item) throw new Error(`${id} is not listed as not applied`);
  return item;
}

function openControl(item) {
  return [...within(item).queryAllByRole('link'), ...within(item).queryAllByRole('button')].find((el) => /^Open/.test(squash(el.textContent) || el.getAttribute('aria-label') || ''));
}

const isChecked = (radio) => radio.checked === true || radio.getAttribute('aria-checked') === 'true';

/** The verification panel: the shortcut region holding the h2 "Verify coaching". */
async function verificationPanel() {
  const heading = await screen.findByRole('heading', { level: 2, name: 'Verify coaching' }, FIND);
  const panel = heading.closest('[data-shortcut-region]');
  expect(panel, 'the verification panel region').not.toBeNull();
  return panel;
}

// ---------------------------------------------------------------------------
// The dialog on its own

function testBoot() {
  const snapshot = Object.freeze({ state: 'ready', liveStatus: Object.freeze({ serverOffsetMs: 0 }), bootstrap: Object.freeze({ users: Object.values(DIRECTORY_USERS) }) });
  return { getSnapshot: () => snapshot, subscribe: () => () => {}, onLiveEvent: () => () => {} };
}

function renderResult(results) {
  const onOpen = vi.fn();
  const onRetry = vi.fn();
  const user = authMeFor('qa_lead').data.user;
  render(
    <SessionProvider user={user} capabilities={user.capabilities} boot={testBoot()} state="ready">
      <PreviewRouterProvider initialPath="#/pipeline?view=table">
        <TooltipProvider>
          <BulkResultDialog action="bulkAcceptCoaching" results={results} onOpen={onOpen} onRetry={onRetry} />
        </TooltipProvider>
      </PreviewRouterProvider>
    </SessionProvider>,
  );
  return { onOpen, user: userEvent.setup() };
}

describe('BulkResultDialog after bulk Accept and close', () => {
  afterEach(() => {
    cleanup();
  });

  // @spec EVAL-BULK-013, SLA-BREACH-022, DATA-ERR-033, UI-PAGE-CONFIRM-007
  it('lists the overdue item with its breach reason and an Open link that hands that item on for completion one at a time', async () => {
    const { onOpen, user } = renderResult([applied(1), failed(3, STALE), failed(6, BREACH)]);
    const text = squash(resultDialog().textContent);
    expect(text).toContain('Applied: 1');
    expect(text).toContain('Not applied: 2');
    expect(squash(notAppliedItem(REFUSED).textContent)).toContain(BREACH_REASON);

    const open = openControl(notAppliedItem(REFUSED));
    expect(open, `Open for ${REFUSED}`).toBeTruthy();
    await user.click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
    const arg = onOpen.mock.calls[0][0];
    expect(typeof arg === 'string' ? arg : arg?.id).toBe(REFUSED);
  });
});

// ---------------------------------------------------------------------------
// Through the App

let live;

function listBody(rows) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: rows.length, excluded: {} } };
}

function listOf(rows) {
  return (request) => {
    const q = new URLSearchParams(request.query ?? '');
    if (q.has('ids')) return reply(200, listBody(rows.filter((row) => q.get('ids').split(',').includes(row.id))));
    return reply(200, listBody(rows));
  };
}

function bulkBody(results) {
  return { data: { results }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [] } };
}

const ROWS = Object.freeze([deliveredRow(1), deliveredRow(6)]);

/** The refused record as its single read returns it to the QA Lead: coaching_delivered, Accept and close and Return to Operations allowed. */
const REFUSED_RECORD = () => coachingDelivered({ id: REFUSED, version: 6, allowedActions: verifyEntries() });

/** The App signed in as the QA Lead at `hash`; bulkAcceptCoaching answers one applied item and the refused one. */
async function openApp(hash) {
  setViewportWidth(1600);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const authMe = authMeFor('qa_lead');
  const bootstrap = bootstrapWithDirectory(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('GET', LIST_PATH, listOf(ROWS));
  fake.on('GET', `${LIST_PATH}/${REFUSED}`, () => reply(200, { data: REFUSED_RECORD(), meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', ACCEPT_PATH, reply(200, bulkBody([applied(1), failed(6, BREACH)])));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash });
  await screen.findByRole('banner', {}, FIND);
  await within(screen.getByRole('main')).findByRole('table', {}, FIND);
  return { fake, user: userEvent.setup() };
}

/** Let pending promise reactions and React work settle; these App cases run on real timers (flush needs fake ones). */
async function settleApp() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Select both rows, start bulk Accept and close, confirm, then activate the refused row's Open link. */
async function acceptAllThenOpen(user, fake) {
  const table = within(screen.getByRole('main')).getByRole('table');
  for (const row of ROWS) {
    const tr = within(table).getByRole('link', { name: row.id }).closest('tr');
    await user.click(within(tr).getByRole('checkbox'));
  }
  await user.click(await within(screen.getByRole('main')).findByRole('button', { name: new RegExp(`^${BULK_ACCEPT}`) }, FIND));
  const confirm = await screen.findByRole('alertdialog', {}, FIND);
  await user.click(within(confirm).getByRole('button', { name: new RegExp(`^${BULK_ACCEPT}`) }));
  await settleApp();

  const sent = fake.requestsTo('POST', ACCEPT_PATH);
  expect(sent).toHaveLength(1);
  expect(sent[0].body.items.map((item) => item.id)).toEqual(['EV-1101', REFUSED]);

  await waitFor(() => expect(squash(resultDialog().textContent)).toContain('Not applied: 1'), FIND);
  expect(squash(notAppliedItem(REFUSED).textContent)).toContain(BREACH_REASON);
  await user.click(openControl(notAppliedItem(REFUSED)));
  await settleApp();
}

describe('the bulk Accept and close Open link through the App', () => {
  beforeAll(async () => {
    await import('../../../src/app/App.jsx');
  }, 120000);

  beforeEach(() => {
    resetBrowserState();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    live?.restore();
    live = undefined;
    resetAppGlobals();
    resetBrowserState();
    vi.restoreAllMocks();
  });

  // @spec UI-WORK-BULK-022, UI-PAGE-MODE-022, EVAL-BULK-013, EVAL-BULK-014, SLA-BREACH-022, DATA-ERR-033, UI-PAGE-CONFIRM-007
  it('on the pipeline table, Open opens the side panel with the verification panel and Accept and close preselected', async () => {
    const { fake, user } = await openApp('#/pipeline?view=table');
    await acceptAllThenOpen(user, fake);

    expect(new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('peek')).toBe(REFUSED);
    const panel = await verificationPanel();
    expect(panel.closest('[role="dialog"]'), 'the verification panel is hosted in the side panel').not.toBeNull();

    const accept = await within(panel).findByRole('radio', { name: new RegExp(`^${ACCEPT}`) }, FIND);
    await waitFor(() => expect(isChecked(accept)).toBe(true), FIND);
    expect(isChecked(within(panel).getByRole('radio', { name: new RegExp(`^${RETURN}`) }))).toBe(false);
    // The bulk key never reaches the panel as an action of its own.
    expect(within(panel).getAllByRole('radio')).toHaveLength(2);
  });

  // @spec UI-WORK-BULK-022, UI-PAGE-CONFIRM-007, EVAL-BULK-013
  it('on the Evaluations list, Open goes to the evaluation page at the verification panel with no action preselected', async () => {
    const { fake, user } = await openApp('#/evaluations');
    await acceptAllThenOpen(user, fake);

    expect(window.location.hash).toBe(routeFor({ type: 'evaluation', id: REFUSED, focus: 'verification' }));
    const panel = await verificationPanel();
    expect(panel.closest('[role="dialog"]'), 'the evaluation page, not a side panel').toBeNull();

    const radios = await within(panel).findAllByRole('radio', {}, FIND);
    expect(radios).toHaveLength(2);
    expect(within(panel).getByRole('radio', { name: new RegExp(`^${ACCEPT}`) })).toBeTruthy();
    expect(within(panel).getByRole('radio', { name: new RegExp(`^${RETURN}`) })).toBeTruthy();
    for (const radio of radios) expect(isChecked(radio)).toBe(false);
  });
});
