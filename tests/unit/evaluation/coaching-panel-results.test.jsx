// App-level tests for the sends and 2xx results of the coaching panel (build
// slice 6, sub-slice 6b, area B1): src/evaluation/panels/CoachingPanel.jsx
// through the shared src/evaluation/ActionPanel.jsx in the right column of
// the evaluation page in `coach` mode, read by the assigned Operational
// Personnel user. Covered here: one intent per send with its own
// Idempotency-Key and the bound baseVersion, for Submit coaching and Save
// coaching draft; the key reused on Retry and renewed when the inputs or the
// baseVersion change; the 2xx result (record replaced by the response data,
// panel re-initialized from the new record and clean, pageModeFor on the new
// record); breach fields cleared when the server says no breach was needed.
// The verification panel half is verification-panel-results.test.jsx; the
// 422, conflict and session results are the B2 to B4 files.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// and vi.mock paths below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: `coach` for saveCoachingDraft or submitCoaching; Action Panels, the
// Coaching row, "Each send is one intent"; Results, Errors, and Conflicts,
// the 2xx row), the evaluation-workflow design (`POST
// /api/evaluations/:id/actions/<name>` with `{ baseVersion, ...inputs }` and
// an `Idempotency-Key`), the SLA design (Breach Documentation: the server's
// result is authoritative; a closed attempt with `breach: null` clears the
// client's breach fields) and docs/research/slice6/slice6-plan.json (6b B1)
// with decisions G134 (one form, Submit coaching primary, Save coaching draft
// secondary from the same inputs) and G135 (inputs start from the record's
// `coachingResponse`; after a 2xx the panel re-initializes from the returned
// record and is clean, so a saved draft shows its saved values) in
// docs/research/slice6/decisions-6.md.
//
// Partial in slice 6 (G148): UI-PAGE-INTENT-001 to 004 and UI-PAGE-ERR-004,
// 006 and 007 also name the review panel (slice 5) and the More actions
// dialogs (Reassign in slice 7, Reopen and corrections in slice 10);
// SLA-BREACH-019 also names the Reopen dialog. This file covers the coaching
// panel half; the markers are [x].
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in the Operational Personnel user, serves the record
// reads from `server.records` and takes the record actions from
// `server.actionQueues` (a responder may be a function of the request). The
// stored record never changes, so anything the page shows after a 2xx came
// from the response. Fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT); the open Ops Coaching attempt is on time unless a test makes it
// overdue. The bootstrap's breach categories are HAVEN's (vi.mock below).
//
// DOM contract (with the 6a A2 to A5 tests):
//   - the coaching panel is the data-shortcut-region element holding the h2
//     "Coaching for {Care Navigator}", with no action cards, the primary
//     button "Submit coaching" and the secondary button "Save coaching
//     draft";
//   - its inputs are the Textareas labelled "Coaching notes" and "Corrective
//     action" and the DateInput labelled "Coaching delivered on";
//   - the breach fields are the combobox "Breach category" and the Textarea
//     "Explanation";
//   - the panel's own Retry, or the top bar's "Not saved" status with Retry
//     in its popover, retries a failed intent;
//   - the page mode is the `data-page-mode` attribute in main.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, replyError, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  actionEntry,
  COACHING_TEXT,
  coachEntries,
  coachingAssigned,
  coachingDelivered,
  draftResponse,
  submittedResponse,
} from '../../helpers/ui/coaching-projections.js';
import { activeAttemptOf, mainRegion, PEOPLE, squash, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import { chooseOption, closeScoringForm, EVAL_ID, guardDialog, idempotencyKey, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { CATEGORY: C } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    bootstrapWithDirectory(...args) {
      const body = actual.bootstrapWithDirectory(...args);
      body.data.breachCategories = [C.workload, C.awaitingInformation, C.other].map((c) => ({ ...c }));
      return body;
    },
  };
});

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const SUBMIT = ACTION_LABELS.submitCoaching;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const NOTES = COACHING_TEXT.notes;
const CORRECTIVE = COACHING_TEXT.correctiveAction;
const DELIVERED = '2026-10-07';
const EXPLANATION = 'Coaching session moved twice because of call volume.';
const T0 = Date.parse(START_ISO);
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Records and responses

/** `assigned_ops` read by the assigned Operational Personnel user at version 7, nothing saved yet (G138 shape). */
function coachRecord(overrides = {}) {
  return coachingAssigned({ version: 7, allowedActions: coachEntries(), ...overrides });
}

/** The same record with its Ops Coaching attempt an hour overdue, so the browser run asks for breach documentation. */
function overdueCoachRecord() {
  const base = coachRecord();
  const overdue = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: PEOPLE.ops_personnel,
    startedAtIso: iso(T0 - 10 * HOUR),
    dueSoonAtIso: iso(T0 - 2 * HOUR),
    deadlineIso: iso(T0 - HOUR),
    followUpAtIso: iso(T0 + 23 * HOUR),
  });
  return coachRecord({
    slaAttempts: [...base.slaAttempts.slice(0, -1), overdue],
    activeAttempt: activeAttemptOf(overdue),
    allowedActions: [actionEntry('saveCoachingDraft'), actionEntry('submitCoaching', { breach: true })],
  });
}

/** The fields a request carries, as the server stores them (trimmed text, DATA-NAME-011). */
function storedFields(body) {
  const trim = (value) => (typeof value === 'string' ? value.trim() : (value ?? null));
  return {
    notes: trim(body.notes),
    correctiveAction: trim(body.correctiveAction),
    coachingDeliveredDate: body.coachingDeliveredDate ?? null,
  };
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false };
}

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: meta() });
}

/** The 2xx of saveCoachingDraft: still `assigned_ops` at version 8, the draft saved with the sent fields. */
function draftSavedOk() {
  return (request) =>
    actionOk(
      coachingAssigned({
        version: 8,
        coachingResponse: draftResponse(1, storedFields(request.body), { savedAtIso: START_ISO }),
        allowedActions: coachEntries(),
      }),
    );
}

/** The 2xx of submitCoaching: `coaching_delivered` at version `version`, no action left for the coach. */
function submittedOk(version = 8) {
  return (request) =>
    actionOk(coachingDelivered({ version, coachingResponse: submittedResponse(1, storedFields(request.body)), allowedActions: [] }));
}

function failure(status, code, message, { fields = {}, details = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}`, ...details } } });
}

// ---------------------------------------------------------------------------
// The page and its panel

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

/** Open the page as the Operational Personnel user on `record`; `queue` is { actionName: responder[] }. */
async function openCoach(queue = {}, record = coachRecord()) {
  app = await openScoringForm({ role: 'ops_personnel', hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

/** The coaching panel: the data-shortcut-region element holding the h2 "Coaching for ...", or null. */
function coachingPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent).startsWith(squash('Coaching for ')));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function panel() {
  const found = coachingPanel();
  expect(found, 'the coaching panel').not.toBeNull();
  return found;
}

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

const notesBox = () => within(panel()).getByRole('textbox', { name: /^Coaching notes/i });
const correctiveBox = () => within(panel()).getByRole('textbox', { name: /^Corrective action/i });
const deliveredInput = () => within(panel()).getByLabelText(/^Coaching delivered on/i);
const breachCategory = () => within(panel()).queryByRole('combobox', { name: /Breach category/i });
const explanationBox = () => within(panel()).queryByLabelText(/^Explanation/i);

/** Fill the three fields Submit coaching requires. */
async function fillCoaching({ notes = NOTES, corrective = CORRECTIVE, delivered = DELIVERED } = {}) {
  await type(notesBox(), notes);
  await type(correctiveBox(), corrective);
  await type(deliveredInput(), delivered);
}

async function send(label) {
  await click(within(panel()).getByRole('button', { name: label }));
}

function sendsOf(action) {
  return app.actions(EVAL_ID, action);
}

function pageMode() {
  return mainRegion()?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

/** The top bar's save-status control while it reads "Not saved", or null. */
function notSavedStatus() {
  return screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
}

/** The Retry the page offers for the failed intent: the panel's own, or the save-status popover's. */
async function activateRetry() {
  const own = within(panel()).queryAllByRole('button', { name: /^Retry\b/ })[0] ?? null;
  if (own) {
    fireEvent.click(own);
  } else {
    const status = notSavedStatus();
    expect(status, 'the "Not saved" save status').not.toBeNull();
    fireEvent.click(status);
    await settle(20);
    const retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !coachingPanel()?.contains(b));
    expect(retry, 'Retry in the save-status popover').toBeDefined();
    fireEvent.click(retry);
  }
  await settle(40);
}

/** Every text control on the page whose value is `text`. */
function controlsHolding(text) {
  return [...document.querySelectorAll('textarea, input')].filter((el) => el.value === text);
}

// ---------------------------------------------------------------------------

describe('sends from the coaching panel', () => {
  // @spec UI-PAGE-INTENT-001
  it('carries the baseVersion of the bound record version on Submit coaching, with the typed coaching fields', async () => {
    await openCoach({ submitCoaching: [submittedOk()] });
    expect(pageMode()).toBe('coach');
    await fillCoaching();
    await send(SUBMIT);

    const [sent] = sendsOf('submitCoaching');
    expect(sent, 'the submitCoaching send').toBeDefined();
    expect(sent.body).toMatchObject({ baseVersion: 7, notes: NOTES, correctiveAction: CORRECTIVE, coachingDeliveredDate: DELIVERED });
  });

  // @spec UI-PAGE-INTENT-001
  it('carries the same baseVersion and inputs on Save coaching draft, the secondary button of the same form', async () => {
    await openCoach({ saveCoachingDraft: [draftSavedOk()] });
    await fillCoaching();
    await send(SAVE);

    const [sent] = sendsOf('saveCoachingDraft');
    expect(sent, 'the saveCoachingDraft send').toBeDefined();
    expect(sent.body).toMatchObject({ baseVersion: 7, notes: NOTES, correctiveAction: CORRECTIVE, coachingDeliveredDate: DELIVERED });
    expect(sendsOf('submitCoaching'), 'nothing submitted').toHaveLength(0);
  });

  // @spec UI-PAGE-INTENT-002
  it('sends one request per activation, carrying its own Idempotency-Key', async () => {
    await openCoach({ submitCoaching: [submittedOk()] });
    await fillCoaching();
    await send(SUBMIT);

    expect(app.writes(), 'exactly one evaluation write').toHaveLength(1);
    const [sent] = sendsOf('submitCoaching');
    expect(idempotencyKey(sent)).toBeTruthy();
  });

  // @spec UI-PAGE-INTENT-003
  it('reuses the Idempotency-Key when Retry resends the same inputs on the same baseVersion', async () => {
    await openCoach({ submitCoaching: [replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), submittedOk()] });
    await fillCoaching();
    await send(SUBMIT);
    await activateRetry();

    const [first, second] = sendsOf('submitCoaching');
    expect(second, 'the retried send').toBeDefined();
    expect(idempotencyKey(second)).toBe(idempotencyKey(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-INTENT-004, UI-PAGE-INTENT-002
  it('sends a new intent with a new Idempotency-Key when the inputs change after a send', async () => {
    const tooThin = 'Talked.';
    await openCoach({
      submitCoaching: [failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields: { notes: 'Describe the coaching you delivered.' } }), submittedOk()],
    });
    await fillCoaching({ notes: tooThin });
    await send(SUBMIT);
    await type(notesBox(), NOTES);
    await send(SUBMIT);

    const [first, second] = sendsOf('submitCoaching');
    expect(second, 'the second send').toBeDefined();
    expect(first.body.notes).toBe(tooThin);
    expect(second.body).toMatchObject({ baseVersion: 7, notes: NOTES });
    expect(idempotencyKey(second)).toBeTruthy();
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });

  // @spec UI-PAGE-INTENT-004, UI-PAGE-INTENT-001, UI-PAGE-ERR-004
  it('after a draft save, Submit coaching is a new intent on the returned version with a new Idempotency-Key', async () => {
    await openCoach({ saveCoachingDraft: [draftSavedOk()], submitCoaching: [submittedOk(9)] });
    await fillCoaching();
    await send(SAVE);
    await send(SUBMIT);

    const [draft] = sendsOf('saveCoachingDraft');
    const [submit] = sendsOf('submitCoaching');
    expect(submit, 'the submitCoaching send').toBeDefined();
    // The stored record is still version 7: version 8 can only come from the draft save's response data.
    expect(app.server.records.get(EVAL_ID).version).toBe(7);
    expect(submit.body).toMatchObject({ baseVersion: 8, notes: NOTES, correctiveAction: CORRECTIVE, coachingDeliveredDate: DELIVERED });
    expect(idempotencyKey(submit)).toBeTruthy();
    expect(idempotencyKey(submit)).not.toBe(idempotencyKey(draft));
  });
});

describe('a 2xx result', () => {
  // @spec UI-PAGE-ERR-004
  it('replaces the displayed record with the submitCoaching response data, not with a later read', async () => {
    // The server's stored record stays assigned_ops: only the response carries the submitted coaching.
    await openCoach({ submitCoaching: [submittedOk()] });
    await fillCoaching();
    await send(SUBMIT);

    expect(sendsOf('submitCoaching')).toHaveLength(1);
    expect(coachingPanel(), 'no coaching panel for the coaching_delivered record').toBeNull();
    expect(squash(mainRegion().textContent), 'the submitted coaching of the returned record').toContain(squash(NOTES));
  });

  // @spec UI-PAGE-ERR-006
  it('after Save coaching draft, re-initializes the panel from the returned record (the saved values) and marks it clean', async () => {
    // The server stores trimmed text; the panel shows what was saved, not what was typed.
    await openCoach({ saveCoachingDraft: [draftSavedOk()] });
    await fillCoaching({ notes: `  ${NOTES}   `, corrective: `${CORRECTIVE}  ` });
    await send(SAVE);

    expect(pageMode()).toBe('coach');
    expect(notesBox()).toHaveValue(NOTES);
    expect(correctiveBox()).toHaveValue(CORRECTIVE);
    expect(deliveredInput()).toHaveValue(DELIVERED);

    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes question').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-006
  it('after Submit coaching, clears the panel and marks its form clean, so leaving asks nothing', async () => {
    await openCoach({ submitCoaching: [submittedOk()] });
    await fillCoaching();
    await send(SUBMIT);

    expect(controlsHolding(NOTES), 'no control still holds the typed notes').toEqual([]);
    expect(controlsHolding(CORRECTIVE), 'no control still holds the typed corrective action').toEqual([]);
    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes question').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: Submit coaching takes the Operational Personnel user to read mode', async () => {
    await openCoach({ submitCoaching: [submittedOk()] });
    expect(pageMode()).toBe('coach');
    await fillCoaching();
    await send(SUBMIT);

    expect(pageMode()).toBe('read');
    expect(coachingPanel()).toBeNull();
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: after Save coaching draft the record still offers coaching, so coach mode stays', async () => {
    await openCoach({ saveCoachingDraft: [draftSavedOk()] });
    await fillCoaching();
    await send(SAVE);

    expect(pageMode()).toBe('coach');
    expect(coachingPanel()).not.toBeNull();
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: a saved draft whose response offers no action leaves coach mode for read mode', async () => {
    const noActions = (request) =>
      actionOk(coachingAssigned({ version: 8, coachingResponse: draftResponse(1, storedFields(request.body), { savedAtIso: START_ISO }), allowedActions: [] }));
    await openCoach({ saveCoachingDraft: [noActions] });
    await fillCoaching();
    await send(SAVE);

    expect(pageMode()).toBe('read');
    expect(coachingPanel()).toBeNull();
  });
});

describe('breach documentation the server did not need', () => {
  // @spec SLA-BREACH-019
  it('takes the submitCoaching result with breach null: the record is replaced, the breach fields cleared and Ops Coaching shown compliant', async () => {
    // The browser run judged Ops Coaching overdue; the server closed it compliant with breach null.
    await openCoach({ submitCoaching: [submittedOk()] }, overdueCoachRecord());
    expect(breachCategory(), 'the breach fields while the browser judges the stage overdue').not.toBeNull();
    await fillCoaching();
    await chooseOption(app.user, breachCategory(), 'Workload');
    await settle(20);
    await type(explanationBox(), EXPLANATION);
    await send(SUBMIT);

    const [sent] = sendsOf('submitCoaching');
    expect(sent.body.breach, 'breach documentation sent').toMatchObject({ explanation: EXPLANATION });
    expect(pageMode()).toBe('read');
    expect(screen.queryByRole('combobox', { name: /Breach category/i })).toBeNull();
    expect(screen.queryByLabelText(/^Explanation/i)).toBeNull();
    expect(document.body.textContent, 'the typed explanation is not kept anywhere').not.toContain(EXPLANATION);

    const sla = mainRegion().querySelector('#sla');
    expect(sla, 'the SLA attempts section').not.toBeNull();
    const coachingRow = [...sla.querySelectorAll('tbody tr')].find((row) => (row.textContent ?? '').includes('Ops Coaching'));
    expect(coachingRow?.textContent, 'the stored outcome of the server result').toMatch(/Met: .* business/);
    expect(sla.textContent).not.toMatch(/Missed:/);
  });
});
