// App-level tests for the decisions on an SLA configuration request (build
// slice 9, area A5; decisions G206, G208, G209 and G216 in
// docs/research/slice9/decisions-9.md): src/governance/GovernanceDecisionDialog.jsx
// on src/governance/SlaConfigurationRequestPage.jsx at
// #/governance/sla-configuration-requests/:id, sending through
// useActionDialog (src/evaluation/dialogs/actionDialog.jsx) and
// handleActionResult (src/evaluation/actionResults.js) with the governance
// record path. Covered here:
//   - G206: the actions offered come from the record's `allowedActions`
//     only: Approve and Reject for an Administrator on a pending request,
//     Cancel activation on a scheduled one, Withdraw for the requesting
//     Program Director, nothing for a QA Lead or an Operational Lead; an
//     action key with no label is never an enabled control;
//   - the dialogs: Approve, Reject and Cancel activation take a reason of at
//     least 10 characters after trimming in a Textarea and send `{
//     baseVersion, reason }`; Withdraw takes no text and sends `{
//     baseVersion }`; a shorter reason sends nothing;
//   - G209: a reason dialog with typed text registers with the unsaved-
//     changes guard (a move asks first; Stay keeps the reason); Withdraw does
//     not register;
//   - G208 with DATA-API-041: `409 STALE_VERSION` and `409 INVALID_TRANSITION`
//     re-read the request (`details.latest` is never decorated and
//     INVALID_TRANSITION carries no record), keep the typed reason, show the
//     actions now valid and never retry by themselves;
//   - G216: a `404` or `403` read shows the record-unavailable message.
//
// Not covered here: `GOVERNANCE_ITEM_OPEN` (G208, "links to details.id")
// arises only on a create or a change set submit, never on a decision of an
// existing request, so the proposal forms (area A7) and the draft editor
// (area A8) prove it. A live change while a dialog is open (G216,
// SLA-SCREEN-029) is proven at the end of this file on the fake stream, and
// again in the two-role flows (area A10).
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (SLA
// Configuration Governance: Decisions, request bodies, the role table),
// the shell-and-navigation design (Unsaved-Changes Guard: "Leave without
// saving?" with Stay and Leave without saving; the record guard message),
// the design-system design (Textarea for every multiline reason; label
// maps) and decisions G206 to G209 and G216.
//
// Fixtures: the plan names the area A4 fixtures
// (tests/helpers/ui/governance-fixtures.js). They did not exist when this
// file was written, so the request record and the App harness are built
// here on the shared fake API; the pre-flight may switch to the A4 fixtures
// once they exist. `allowedActions` entries use RECUR's `{ action, requires,
// minLength }` shape (G206 follows RECUR G187); the client reads names too.
//
// Not asserted, because no design fixes it: the dialog titles, the inline
// message wording of a conflict, the success toast wording, and the label
// the decision dialog registers under (G209 names labels only for the
// proposal Sheets).
//
// Specs: SLA-SCREEN-025 (the offer from allowedActions, G206), 026 (send
// bodies and the reason rule, G208), 027 (STALE_VERSION and
// INVALID_TRANSITION: the record re-read, G208 with DATA-API-041), 028 (the
// record-unavailable message, G216) and 018 (the registered reason, G209).
// UI-NAV-DIRTY-003 (G209 rewords it to "governance proposals and decision
// dialogs"), UI-DS-FORM-007 and UI-DS-LABEL-017 are cited without a marker
// change.
//
// Vitest project 'ui' (jsdom). Test data only: every name, reason and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GOVERNANCE_ACTION_LABELS, GOVERNANCE_STATUS_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { guardDialog, topBar } from '../helpers/scoring-fixtures.js';
import { createFakeApi, reply, replyError, STORE_EPOCH, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { PROGRAM_CALENDAR } from '../../helpers/server/sla-close-fixtures.js';
import { enabledButtons, renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { DIRECTORY, GUARD_MESSAGE, MY_WORK_PATH, PEOPLE, squash } from '../../helpers/ui/evaluation-projections.js';
import { changeEvent, createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// ---------------------------------------------------------------------------
// The request

const REQUEST_ID = ulidId('SCR', 911);
const REQUEST_PATH = `/api/sla-configuration-requests/${REQUEST_ID}`;
const PAGE_HASH = `#/governance/sla-configuration-requests/${REQUEST_ID}`;
const actionPath = (action) => `${REQUEST_PATH}/actions/${action}`;

const REQUESTED_AT = '2026-10-07T17:30:00.000Z';
const DECIDED_AT = '2026-10-08T15:30:00.000Z';
const REASON = 'Reviewed with the operations team and agreed.';
/** Nine characters after trimming: one short of the minimum. */
const SHORT_REASON = '  Too short  ';
const UNSAVED = 'Unsaved changes';

const PRIOR_VALUE = Object.freeze({
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [],
  holidaysCoveredThroughDate: '2027-12-31',
});
const PROPOSED_VALUE = Object.freeze({ ...PRIOR_VALUE, businessEndLocal: '17:00' });

/** One `allowedActions` entry; approve, reject and cancel need a reason. */
function allowed(action) {
  const reason = ['approve', 'reject', 'cancel'].includes(action);
  return { action, requires: reason ? { reason: true } : {}, minLength: reason ? 10 : null };
}

/** A GET /api/sla-configuration-requests/:id `data` body with the reader's `allowedActions` (action names). */
function requestRecord({ status = 'pending_approval', allowedActions = [], version = 2, ...overrides } = {}) {
  return {
    id: REQUEST_ID,
    version,
    createdAtIso: REQUESTED_AT,
    createdByUserId: PEOPLE.program_director.id,
    updatedAtIso: REQUESTED_AT,
    updatedByUserId: PEOPLE.program_director.id,
    programCode: 'HAVEN',
    subject: 'calendar',
    direct: false,
    baseRevision: 1,
    priorValue: structuredClone(PRIOR_VALUE),
    proposedValue: structuredClone(PROPOSED_VALUE),
    changedFields: [{ field: 'businessEndLocal', from: '18:00', to: '17:00' }],
    requestReason: 'Close at five to match the new staffing rota.',
    requestedByUserId: PEOPLE.program_director.id,
    requestedAtIso: REQUESTED_AT,
    activationLocal: '2026-10-20T09:00',
    timezone: 'America/New_York',
    activationAtIso: '2026-10-20T13:00:00.000Z',
    decision: null,
    status,
    activatedAtIso: null,
    effectiveFromIso: null,
    activationError: null,
    ...overrides,
    allowedActions: allowedActions.map(allowed),
  };
}

/** A record as `details.latest` carries it: the stored record, never decorated with `allowedActions` (DATA-API-041). */
function undecorated(record) {
  const { allowedActions: _omitted, ...stored } = record;
  return stored;
}

/** The request after an Administrator's decision: status, version + 1, the decision and the new offer. */
function decided(base, status, allowedActions, reason = REASON) {
  return requestRecord({
    status,
    version: base.version + 1,
    updatedAtIso: DECIDED_AT,
    updatedByUserId: PEOPLE.administrator.id,
    decision: reason === null ? null : { byUserId: PEOPLE.administrator.id, atIso: DECIDED_AT, reason },
    allowedActions,
  });
}

// ---------------------------------------------------------------------------
// The App at #/governance/sla-configuration-requests/{id}

let live = null;
let page = null;

/**
 * Render the App signed in as `role` at the request page. GET answers the
 * mutable `server.record` (or `read`, a responder, when given); each POST
 * action answers from `actions[name]` (a responder function of the request).
 */
async function openRequestPage({ role, record, read, actions = {} }) {
  useBootClock();
  const authMe = authMeFor(role);
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  const server = { record };
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.programCalendars = [{ ...PROGRAM_CALENDAR }];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { ...meta, nextCursor: null } });

  fake.on('GET', REQUEST_PATH, read ?? (() => reply(200, { data: server.record, meta })));
  fake.on('POST', '/api/sla-configuration-requests/queries/preview', () => reply(200, { data: { changedFields: [], exampleDeadlines: [] }, meta }));
  for (const [name, responder] of Object.entries(actions)) fake.on('POST', actionPath(name), responder);
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }),
  );
  scriptLiveRoutes(fake);

  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: PAGE_HASH });
  await settle(40);
  page = { fake, server, meta };
  return page;
}

function closeRequestPage() {
  live?.restore();
  live = null;
  page = null;
  resetAppGlobals();
  vi.useRealTimers();
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeRequestPage();
});

/** A 200 action body for `record`. */
function actionReply(record) {
  return reply(200, {
    data: record,
    effects: { created: [], changed: [{ collection: 'slaConfigurationRequests', id: record.id, version: record.version }] },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false },
  });
}

// ---------------------------------------------------------------------------
// Projections and driving

const actionLabel = (action) => label(GOVERNANCE_ACTION_LABELS, action);
const statusLabel = (status) => label(GOVERNANCE_STATUS_LABELS, status);
const DECISIONS = ['approve', 'reject', 'cancel', 'withdraw'];

function main() {
  return document.getElementById('main-content');
}

function mainText() {
  return squash(main()?.textContent);
}

/** Enabled buttons and links in main whose accessible text is exactly `text`. */
function enabledControls(text) {
  const root = main();
  if (!root) return [];
  const links = [...root.querySelectorAll('a[href]')].filter((a) => a.getAttribute('aria-disabled') !== 'true');
  return [...enabledButtons(root), ...links].filter((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim() === text);
}

/** The decision actions offered as enabled controls in main, sorted. */
function offeredDecisions() {
  return DECISIONS.filter((action) => enabledControls(actionLabel(action)).length > 0).sort();
}

/** The open decision dialog (a dialog that is not the unsaved-changes guard), or null. */
function decisionDialog() {
  const guard = guardDialog();
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => d !== guard).at(-1) ?? null;
}

function reasonBox() {
  const dialog = decisionDialog();
  return dialog ? within(dialog).queryByRole('textbox', { name: /^Decision reason/ }) : null;
}

async function click(element) {
  expect(element, 'the control to press').toBeTruthy();
  await act(async () => {
    fireEvent.click(element);
  });
  await settle(40);
}

/** Press the page control of `action`, opening its dialog. */
async function openDialog(action) {
  await click(enabledControls(actionLabel(action))[0]);
  expect(decisionDialog(), `the ${action} dialog`).not.toBeNull();
}

async function typeReason(text) {
  const box = reasonBox();
  expect(box, 'the Reason textbox').toBeTruthy();
  await act(async () => {
    fireEvent.change(box, { target: { value: text } });
  });
  await settle(10);
}

/** Press the dialog's confirm button: the one named by the action label. */
async function confirm(action) {
  const dialog = decisionDialog();
  const button = within(dialog)
    .getAllByRole('button')
    .find((b) => b.textContent.trim() === actionLabel(action) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  if (button) await click(button);
  return Boolean(button);
}

const posts = (action) => page.fake.requestsTo('POST', actionPath(action));

/** True when the typed reason is still on screen: in a textbox or as preserved text. */
function reasonKept(text) {
  const inBox = [...document.querySelectorAll('textarea')].some((t) => t.value === text);
  return inBox || squash(document.body.textContent).includes(squash(text));
}

async function navigateTo(next) {
  const oldURL = window.location.href;
  await act(async () => {
    window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${next}`);
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
  });
  await settle(40);
}

// ---------------------------------------------------------------------------

describe('the actions offered come from allowedActions', () => {
  // @spec UI-DS-LABEL-017, SLA-SCREEN-025
  it.each([
    ['administrator', 'pending_approval', ['approve', 'reject']],
    ['administrator', 'scheduled', ['cancel']],
    ['program_director', 'pending_approval', ['withdraw']],
    ['qa_lead', 'pending_approval', []],
    ['ops_lead', 'scheduled', []],
  ])('offers a %s on a %s request exactly %j', async (role, status, actions) => {
    await openRequestPage({ role, record: requestRecord({ status, allowedActions: actions }) });

    expect(offeredDecisions()).toEqual([...actions].sort());
  });

  // @spec UI-DS-LABEL-017, SLA-SCREEN-025
  it('offers nothing an Administrator\'s allowedActions leaves out, whatever the status allows', async () => {
    await openRequestPage({ role: 'administrator', record: requestRecord({ status: 'pending_approval', allowedActions: [] }) });

    expect(offeredDecisions()).toEqual([]);
  });

  // @spec UI-DS-LABEL-017
  it('never renders an action key with no label as an enabled control', async () => {
    const record = requestRecord({ allowedActions: ['approve'] });
    record.allowedActions.push({ action: 'escalateToBoard', requires: {}, minLength: null });
    await openRequestPage({ role: 'administrator', record });

    const unknown = enabledButtons(main()).filter((b) => /escalateToBoard|Unknown \(/.test(b.textContent));
    expect(unknown).toHaveLength(0);
    expect(offeredDecisions()).toEqual(['approve']);
  });
});

describe('the decision dialogs and what they send', () => {
  // @spec UI-DS-FORM-007, SLA-SCREEN-026
  it.each([
    ['approve', 'pending_approval', ['approve', 'reject'], 'scheduled', ['cancel']],
    ['reject', 'pending_approval', ['approve', 'reject'], 'rejected', []],
    ['cancel', 'scheduled', ['cancel'], 'canceled', []],
  ])('%s asks for a reason in a Textarea and sends { baseVersion, reason }, then shows the new status and offer', async (action, status, offer, nextStatus, nextOffer) => {
    const before = requestRecord({ status, allowedActions: offer });
    const after = decided(before, nextStatus, nextOffer);
    await openRequestPage({ role: 'administrator', record: before, actions: { [action]: () => actionReply(after) } });

    await openDialog(action);
    const box = reasonBox();
    expect(box, 'a Reason field').toBeTruthy();
    expect(box.tagName, 'a native textarea').toBe('TEXTAREA');
    await typeReason(`  ${REASON}  `);
    page.server.record = after;
    await confirm(action);

    expect(posts(action)).toHaveLength(1);
    const body = posts(action)[0].body;
    expect(body.baseVersion).toBe(before.version);
    expect(String(body.reason).trim()).toBe(REASON);
    expect(Object.keys(body).sort()).toEqual(['baseVersion', 'reason']);

    expect(mainText(), 'the new status').toContain(squash(statusLabel(nextStatus)));
    expect(offeredDecisions(), 'the new offer').toEqual([...nextOffer].sort());
  });

  // @spec UI-DS-FORM-007, SLA-SCREEN-026
  it.each(['approve', 'reject'])('%s sends nothing while the reason is shorter than 10 characters after trimming', async (action) => {
    await openRequestPage({ role: 'administrator', record: requestRecord({ allowedActions: ['approve', 'reject'] }), actions: { [action]: () => actionReply(requestRecord()) } });

    await openDialog(action);
    await typeReason(SHORT_REASON);
    await confirm(action);

    expect(posts(action), 'no request for a short reason').toHaveLength(0);
    expect(decisionDialog(), 'the dialog stays open').not.toBeNull();
    expect(reasonBox()).toHaveValue(SHORT_REASON);
  });

  // @spec SLA-GOV-015, SLA-SCREEN-026
  it('withdraw asks for no text and sends exactly { baseVersion }', async () => {
    const before = requestRecord({ allowedActions: ['withdraw'] });
    const after = decided(before, 'withdrawn', [], null);
    await openRequestPage({ role: 'program_director', record: before, actions: { withdraw: () => actionReply(after) } });

    await openDialog('withdraw');
    expect(reasonBox(), 'no Reason field').toBeNull();
    expect(decisionDialog().querySelectorAll('textarea, input[type="text"]')).toHaveLength(0);
    page.server.record = after;
    await confirm('withdraw');

    expect(posts('withdraw')).toHaveLength(1);
    expect(posts('withdraw')[0].body).toEqual({ baseVersion: before.version });
    expect(mainText()).toContain(squash(statusLabel('withdrawn')));
    expect(offeredDecisions()).toEqual([]);
  });
});

describe('the reason dialog in the unsaved-changes guard', () => {
  // @spec UI-NAV-DIRTY-003, SLA-SCREEN-018
  it('registers a typed reason: the top bar reads Unsaved changes, a move asks first, Stay keeps the reason and Leave sends nothing', async () => {
    await openRequestPage({ role: 'administrator', record: requestRecord({ allowedActions: ['approve', 'reject'] }) });

    await openDialog('reject');
    expect(topBar()?.textContent ?? '', 'an empty reason is clean').not.toContain(UNSAVED);
    await typeReason(REASON);
    expect(topBar()?.textContent ?? '').toContain(UNSAVED);

    await navigateTo('#/work');
    expect(guardDialog(), 'the unsaved-changes dialog').not.toBeNull();
    await click(within(guardDialog()).getByRole('button', { name: 'Stay' }));
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe(PAGE_HASH);
    expect(reasonBox()).toHaveValue(REASON);

    await navigateTo('#/work');
    await click(within(guardDialog()).getByRole('button', { name: 'Leave without saving' }));
    expect(window.location.hash).toBe('#/work');
    expect(posts('reject'), 'leaving sends nothing').toHaveLength(0);
  });

  // @spec UI-NAV-DIRTY-003, SLA-SCREEN-018
  it('does not register the Withdraw dialog, which holds no text', async () => {
    await openRequestPage({ role: 'program_director', record: requestRecord({ allowedActions: ['withdraw'] }) });

    await openDialog('withdraw');
    expect(topBar()?.textContent ?? '').not.toContain(UNSAVED);
    await navigateTo('#/work');

    expect(guardDialog(), 'no unsaved-changes dialog').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});

describe('conflicts on a decision', () => {
  // @spec SLA-GOV-031, SLA-SCREEN-027
  it('on 409 STALE_VERSION re-reads the request, keeps the typed reason, shows the actions now valid and does not retry', async () => {
    const before = requestRecord({ allowedActions: ['approve', 'reject'] });
    // Another Administrator approved it for a later activation meanwhile.
    const latest = decided(before, 'scheduled', ['cancel'], 'Approved by another Administrator today.');
    await openRequestPage({
      role: 'administrator',
      record: before,
      actions: {
        reject: () => {
          // The server now holds `latest`; details.latest is never decorated (DATA-API-041).
          page.server.record = latest;
          return replyError(409, 'STALE_VERSION', 'This request changed while you were working.', { baseVersion: before.version, version: latest.version, latest: undecorated(latest) });
        },
      },
    });

    await openDialog('reject');
    await typeReason(REASON);
    await confirm('reject');

    expect(posts('reject'), 'never retried').toHaveLength(1);
    expect(reasonKept(REASON), 'the typed reason is kept').toBe(true);
    expect(mainText(), 'the latest status').toContain(squash(statusLabel('scheduled')));
    expect(enabledControls(actionLabel('reject')).filter((el) => !decisionDialog()?.contains(el)), 'Reject is no longer offered on the page').toHaveLength(0);
    expect(squash(document.body.textContent), 'the action now valid').toContain(squash(actionLabel('cancel')));
  });

  // @spec SLA-GOV-032, SLA-SCREEN-027
  it('on 409 INVALID_TRANSITION re-reads the request, keeps the typed reason and offers nothing when nothing is valid', async () => {
    const before = requestRecord({ allowedActions: ['approve', 'reject'] });
    // The requester withdrew it meanwhile.
    const latest = decided(before, 'withdrawn', [], null);
    await openRequestPage({
      role: 'administrator',
      record: before,
      actions: {
        approve: () => {
          // The server now holds `latest`; INVALID_TRANSITION carries status, version, allowedFrom and deleted, no record.
          page.server.record = latest;
          return replyError(409, 'INVALID_TRANSITION', 'This action is not available from the request status now.', { status: 'withdrawn', version: latest.version, allowedFrom: ['pending_approval'], deleted: false });
        },
      },
    });

    await openDialog('approve');
    await typeReason(REASON);
    await confirm('approve');

    expect(posts('approve'), 'never retried').toHaveLength(1);
    expect(reasonKept(REASON), 'the typed reason is kept').toBe(true);
    expect(mainText(), 'the latest status').toContain(squash(statusLabel('withdrawn')));
    const pageControls = DECISIONS.flatMap((a) => enabledControls(actionLabel(a))).filter((el) => !decisionDialog()?.contains(el));
    expect(pageControls, 'no decision offered on the page').toHaveLength(0);
  });
});

describe('a request the reader can no longer read', () => {
  // @spec UI-NAV-GUARD-005, SLA-SCREEN-028
  it('shows the record-unavailable message for a 404 read, not the approval view', async () => {
    await openRequestPage({ role: 'program_director', record: null, read: () => replyError(404, 'NOT_FOUND', 'SLA configuration request not found.') });

    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect([...document.querySelectorAll('h1')].map((h) => h.textContent.trim())).not.toContain('SLA configuration request');
    expect(offeredDecisions()).toEqual([]);
    expect(within(main()).getByRole('link', { name: 'Go back' }), 'Go back').toBeTruthy();
    expect(mainText()).toContain(squash('Request ID req-not-found'));
  });

  // @spec UI-NAV-GUARD-006, SLA-SCREEN-028
  it('shows the record-unavailable message for a 403 read, not the approval view', async () => {
    await openRequestPage({ role: 'program_director', record: null, read: () => replyError(403, 'FORBIDDEN', 'Your role or program access does not allow this action.', { action: 'slaConfigurationRequests.read' }) });

    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect([...document.querySelectorAll('h1')].map((h) => h.textContent.trim())).not.toContain('SLA configuration request');
    expect(within(main()).getByRole('link', { name: 'Go back' }), 'Go back').toBeTruthy();
    expect(mainText()).toContain(squash('Request ID req-forbidden'));
  });
});

/** Open the page's live stream and confirm it with a heartbeat; returns the fake EventSource. */
async function openStream() {
  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events');
  expect(source, 'the live stream').toBeTruthy();
  await act(async () => {
    source.open();
    source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  await settle(20);
  return source;
}

describe('a live change while a decision dialog is open', () => {
  // @spec SLA-SCREEN-029
  it('re-reads the request on a change ref naming it, keeps the dialog with the typed reason and offers the actions now valid', async () => {
    const before = requestRecord({ allowedActions: ['approve', 'reject'] });
    // Another Administrator approved it for a later activation meanwhile.
    const latest = decided(before, 'scheduled', ['cancel'], 'Approved by another Administrator today.');
    await openRequestPage({ role: 'administrator', record: before, actions: { reject: () => actionReply(decided(before, 'rejected', [])) } });
    const source = await openStream();

    await openDialog('reject');
    await typeReason(REASON);
    const reads = page.fake.requestsTo('GET', REQUEST_PATH).length;
    page.server.record = latest;
    const { payload, id } = changeEvent(43, [{ collection: 'slaConfigurationRequests', id: REQUEST_ID, version: latest.version, op: 'updated' }]);
    await act(async () => {
      source.emit('change', payload, { id });
    });
    await settle(40);

    expect(page.fake.requestsTo('GET', REQUEST_PATH).length, 'the request is read again').toBeGreaterThan(reads);
    expect(decisionDialog(), 'the dialog stays open').not.toBeNull();
    expect(reasonBox(), 'the typed reason is kept').toHaveValue(REASON);
    expect(mainText(), 'the latest status').toContain(squash(statusLabel('scheduled')));
    const onPage = (action) => enabledControls(actionLabel(action)).filter((el) => !decisionDialog()?.contains(el));
    expect(onPage('reject'), 'Reject is no longer offered on the page').toHaveLength(0);
    expect(onPage('cancel'), 'the action now valid').toHaveLength(1);
    expect(posts('reject'), 'nothing is sent by itself').toHaveLength(0);
  });
});

// Slice 9 closure (walkthrough W8; critique C16): the dialog's unavailable
// message and its title (SLA design, Governance Screens: Detail pages).
describe('the decision dialog after its action goes away', () => {
  // @spec SLA-SCREEN-042
  it('says "{action} is no longer available." in a polite warning banner and keeps the ID one unit in the ID font in the title', async () => {
    const before = requestRecord({ allowedActions: ['approve', 'reject'] });
    const latest = decided(before, 'scheduled', ['cancel'], 'Approved by another Administrator today.');
    await openRequestPage({
      role: 'administrator',
      record: before,
      actions: {
        reject: () => {
          page.server.record = latest;
          return replyError(409, 'STALE_VERSION', 'This request changed while you were working.', { baseVersion: before.version, version: latest.version, latest: undecorated(latest) });
        },
      },
    });

    await openDialog('reject');
    const title = decisionDialog().querySelector('h2');
    const id = title?.querySelector('.font-mono');
    expect(id?.textContent, 'the ID in the ID font').toBe(REQUEST_ID);
    expect(id.className, 'the ID is one inline unit').toMatch(/\binline-block\b/);

    await typeReason(REASON);
    await confirm('reject');
    const sentence = squash(`${actionLabel('reject')} is no longer available.`);
    const banner = [...decisionDialog().querySelectorAll('[role="status"]')].find((el) => squash(el.textContent).includes(sentence));
    expect(banner, 'the sentence in a polite status banner').toBeTruthy();
    expect(reasonKept(REASON), 'the typed reason is kept').toBe(true);
  });
});
