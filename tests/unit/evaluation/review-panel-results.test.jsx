// App-level tests for the sends and results of the review decision panel
// (build slice 5, sub-slice 5b, area A4): src/evaluation/ActionPanel.jsx with
// src/evaluation/panels/ReviewPanel.jsx in the right column of the evaluation
// page in `review` mode. Covered here: one intent per send with its own
// Idempotency-Key and the bound baseVersion, the key reused on Retry and
// renewed when the inputs change; the named primary button sends with no
// confirmation dialog; the 2xx result (record replaced by the response data,
// success toast naming the effect, panel cleared and clean, pageModeFor on the
// new record); 422 VALIDATION_FAILED (field messages, error summary at the top
// of the panel linking to each field and taking focus, a general error for a
// path with no field, every typed value kept); 422 DEFAULT_OWNER_INELIGIBLE
// showing the next-owner field. The conflict, refusal and record-guard results
// are review-panel-conflicts.test.jsx; the session and retryable failures are
// review-panel-session.test.jsx (A5).
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes; Action Panels items 2, 3, 5, 6 and 7, the Review row, "Each send is
// one intent", Confirmation policy; Return reason codes; Results, Errors, and
// Conflicts), the evaluation-workflow design (`POST
// /api/evaluations/:id/actions/<name>` with `{ baseVersion, ...inputs }` and
// an `Idempotency-Key`; a 422 on an action shows every field error in place),
// the design-system design (Feedback: a success toast for an explicitly
// invoked action; A11y: messages from `error.fields` and an error summary
// linking to each field) and docs/research/slice5/slice5-plan.json (5b A4)
// with decisions G120 to G125 in docs/research/slice5/decisions-5.md.
//
// Partial in slice 5: the UI-PAGE-INTENT, ERR and CONFIRM IDs cited here
// cover the review panel half (the coaching and verification panels join in
// slice 6), UI-DS-FEED-003 its review decision half, EVAL-ACTIONS-009 the QA
// Lead decision half. ERR-015 is proven on a fixture record (G125).
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in the QA Lead, serves the record reads from
// `server.records` and takes the record actions from `server.actionQueues`
// (a responder may be a function of the request). Fake timers at START_ISO
// (Thursday 2026-10-08 12:00 EDT); the open QA Lead Review attempt is on time.
// `allowedActions` entries carry the server's shape `{ action, requires,
// minLength }`; the record's effective severity is High, so Close, not
// escalated requires a comment of at least 10 characters and Assign to
// Operations requires instructions.
//
// DOM contract (with ActionPanel.test.jsx, ReviewPanel.test.jsx and
// ReturnReasonGroup.test.jsx of 5b A1 and A2):
//   - the review panel is the element carrying data-shortcut-region that
//     holds the h2 "Review decision";
//   - with several allowed actions, each is a radio whose accessible name
//     starts with its ACTION_LABELS label, and none is preselected;
//   - the primary button is named exactly the ACTION_LABELS label of the
//     chosen action ("Close, not escalated", "Return for rework", "Assign to
//     Operations");
//   - the Close, not escalated comment is the textbox named "Comment"; the
//     Return for rework reason the textbox named "Reason"; the Assign to
//     Operations instructions the textbox named "Instructions" and its
//     assignee the combobox whose name holds "Assign";
//   - the "Why is it returned?" group's first row is the multi-select combobox
//     named "Whole evaluation" (Combobox multiple, G107);
//   - the next-owner field is a combobox; its message is linked by
//     aria-describedby, with aria-invalid="true";
//   - a field message is linked to its control by aria-describedby, with
//     aria-invalid="true";
//   - the panel's error summary is the element with data-slot="error-summary"
//     at the top of the panel, holding a link (href "#{field id}") for each
//     failing field and the text of each general error; it takes focus;
//   - the success toast is in a polite live region (aria-live="polite" or
//     role="status");
//   - the page mode is the `data-page-mode` attribute in main.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { deferred, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  activeAttemptOf,
  closedRecord,
  mainRegion,
  PEOPLE,
  politeTexts,
  squash,
  storedAttempt,
  submittedForReview,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { chooseOption, closeScoringForm, EVAL_ID, guardDialog, idempotencyKey, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const CLOSE = ACTION_LABELS.closeNotEscalated;
const RETURN = ACTION_LABELS.returnForRework;
const ASSIGN = ACTION_LABELS.assignToOperations;
const COMMENT = 'Scores match the call; the gaps are minor and need no coaching.';
const INSTRUCTIONS = 'Coach on asking about missed appointments before closing the call.';
const RETURN_REASON = 'The L2 rating needs the evidence timestamp from the call.';
const OPS = PEOPLE.ops_personnel;

/** The program's Active return reasons as the read carries them (the DEFAULT_RETURN_REASONS shape of eval-review-server.js). */
const RETURN_REASON_OPTIONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'rating_too_low', label: 'Rating too low' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
]);

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** One `allowedActions` entry in the server's shape. */
function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/** The three review decisions as the server lists them for a QA Lead on a High-severity submitted evaluation. */
const REVIEW_ACTIONS = Object.freeze([
  entry('closeNotEscalated', { comment: true }, 10),
  entry('returnForRework', { reason: true, returnReasonCodes: true }),
  entry('assignToOperations', { instructions: true }),
]);

function timelineEntry(kind, atIso, actor, extra = {}) {
  return {
    key: `${kind}:${atIso}`,
    atIso,
    kind,
    actorUserId: actor.id,
    actorNameSnapshot: actor.name,
    actorRole: actor.role,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: null,
    ...extra,
  };
}

const SUBMITTED = timelineEntry('submitted', '2026-10-02T17:00:00.000Z', PEOPLE.qas, { versionNumber: 1, statusAfter: 'submitted' });

// ---------------------------------------------------------------------------
// Records and responses

/** The submitted evaluation awaiting the QA Lead's review at version 7. */
function reviewRecord(overrides = {}) {
  return submittedForReview({ version: 7, allowedActions: [...REVIEW_ACTIONS], returnReasonOptions: [...RETURN_REASON_OPTIONS], timeline: [SUBMITTED], ...overrides });
}

/** The record the server returns after Close, not escalated with `comment` (version 8, no action left). */
function closedWith(comment) {
  const closed = closedRecord({ version: 8, allowedActions: [] });
  return {
    ...closed,
    closure: { ...closed.closure, comment },
    reviewDecisions: closed.reviewDecisions.map((decision) => ({ ...decision, comment })),
  };
}

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

/** The 2xx of Close, not escalated, echoing the sent comment into the closure. */
function closedOk() {
  return (request) => actionOk(closedWith(request.body.comment));
}

function failure(status, code, message, { fields = {}, details = {}, requestId = `req-${code.toLowerCase().replace(/_/g, '-')}` } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId, ...details } } });
}

// ---------------------------------------------------------------------------
// The page and its panel

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

/** Open the page as the QA Lead on `record`; `queue` is { actionName: responder[] }. */
async function openReview(queue = {}, record = reviewRecord()) {
  app = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The review decision panel: the data-shortcut-region element holding the h2 "Review decision", or null. */
function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent) === squash('Review decision'));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function panel() {
  const found = reviewPanel();
  expect(found, 'the review decision panel').not.toBeNull();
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

/** Choose the action card whose name starts with `actionLabel`. */
async function chooseAction(actionLabel) {
  await click(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(actionLabel)}`) }));
}

function commentBox() {
  return within(panel()).getByRole('textbox', { name: /Comment/i });
}

function primaryButton(actionLabel) {
  return within(panel()).getByRole('button', { name: actionLabel });
}

async function send(actionLabel) {
  await click(primaryButton(actionLabel));
}

/** Choose Close, not escalated and type `comment`. */
async function closeWithComment(comment = COMMENT) {
  await chooseAction(CLOSE);
  await type(commentBox(), comment);
}

/** Choose Assign to Operations, pick the Operational Personnel user and type the instructions. */
async function assignWithInstructions() {
  await chooseAction(ASSIGN);
  await chooseOption(app.user, assigneeBox(), new RegExp(`^${escapeRegExp(OPS.name)}`));
  await closeOpenList();
  await type(instructionsBox(), INSTRUCTIONS);
}

function assigneeBox() {
  return within(panel()).getByRole('combobox', { name: /Assign/i });
}

function instructionsBox() {
  return within(panel()).getByRole('textbox', { name: /Instructions/i });
}

/** Close a multi-select list left open after a choice. */
async function closeOpenList() {
  if (screen.queryByRole('listbox')) {
    await app.user.keyboard('{Escape}');
    await settle(10);
  }
}

/** Choose Return for rework, type the reason and pick one whole-evaluation return reason. */
async function returnWithReason() {
  await chooseAction(RETURN);
  await type(within(panel()).getByRole('textbox', { name: /Reason/i }), RETURN_REASON);
  await chooseOption(app.user, within(panel()).getByRole('combobox', { name: /Whole evaluation/i }), 'Evidence missing');
  await closeOpenList();
}

function sendsOf(action) {
  return app.actions(EVAL_ID, action);
}

function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

function errorSummary(root = panel()) {
  return root.querySelector('[data-slot="error-summary"]');
}

function pageMode() {
  return mainRegion()?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

function openDialogs() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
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
    const retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !reviewPanel()?.contains(b));
    expect(retry, 'Retry in the save-status popover').toBeDefined();
    fireEvent.click(retry);
  }
  await settle(40);
}

// ---------------------------------------------------------------------------

describe('sends from the review panel', () => {
  // @spec UI-PAGE-INTENT-001
  it('carries the baseVersion of the record version the panel is bound to', async () => {
    await openReview({ closeNotEscalated: [closedOk()] });
    expect(pageMode()).toBe('review');
    await closeWithComment();
    await send(CLOSE);

    const [sent] = sendsOf('closeNotEscalated');
    expect(sent.body.baseVersion).toBe(7);
    expect(sent.body.comment).toBe(COMMENT);
  });

  // @spec UI-PAGE-INTENT-002
  it('sends one request per activation, carrying its own Idempotency-Key', async () => {
    await openReview({ closeNotEscalated: [closedOk()] });
    await closeWithComment();
    await send(CLOSE);

    expect(app.writes(), 'exactly one evaluation write').toHaveLength(1);
    const [sent] = sendsOf('closeNotEscalated');
    expect(idempotencyKey(sent)).toBeTruthy();
  });

  // @spec UI-PAGE-INTENT-003
  it('reuses the Idempotency-Key when Retry resends the same inputs on the same baseVersion', async () => {
    await openReview({ closeNotEscalated: [replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), closedOk()] });
    await closeWithComment();
    await send(CLOSE);
    await activateRetry();

    const [first, second] = sendsOf('closeNotEscalated');
    expect(second, 'the retried send').toBeDefined();
    expect(idempotencyKey(second)).toBe(idempotencyKey(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-INTENT-004, UI-PAGE-INTENT-002
  it('sends a new intent with a new Idempotency-Key when the inputs change after a send', async () => {
    const tooVague = 'Looks fine.';
    await openReview({
      closeNotEscalated: [failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields: { comment: 'Say why the evaluation closes without coaching.' } }), closedOk()],
    });
    await closeWithComment(tooVague);
    await send(CLOSE);
    await type(commentBox(), COMMENT);
    await send(CLOSE);

    const [first, second] = sendsOf('closeNotEscalated');
    expect(second, 'the second send').toBeDefined();
    expect(first.body.comment).toBe(tooVague);
    expect(second.body).toMatchObject({ baseVersion: 7, comment: COMMENT });
    expect(idempotencyKey(second)).toBeTruthy();
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });
});

describe('the confirmation policy', () => {
  // @spec UI-PAGE-CONFIRM-001
  it('sends the review decision on the named primary button without an extra confirmation dialog', async () => {
    const pending = deferred();
    await openReview({ closeNotEscalated: [pending] });
    await closeWithComment();
    expect(primaryButton(CLOSE)).toBeEnabled();

    await send(CLOSE);
    expect(sendsOf('closeNotEscalated'), 'sent on the first activation').toHaveLength(1);
    expect(openDialogs(), 'no confirmation dialog').toEqual([]);

    await act(async () => {
      pending.release(actionOk(closedWith(COMMENT)));
    });
    await settle(40);
    expect(openDialogs()).toEqual([]);
  });
});

describe('a 2xx result', () => {
  // @spec UI-PAGE-ERR-004
  it('replaces the displayed record with the response data, not with a later read', async () => {
    // The server's stored record stays the submitted one: only the response carries the closure.
    await openReview({ closeNotEscalated: [closedOk()] });
    await closeWithComment();
    await send(CLOSE);

    expect(sendsOf('closeNotEscalated')).toHaveLength(1);
    expect(reviewPanel(), 'no review panel for the closed record').toBeNull();
    expect(mainRegion().textContent, 'the closure comment of the returned record').toContain(COMMENT);
  });

  // @spec UI-PAGE-ERR-005
  it('shows a success toast naming the effect: "{ID} assigned to {assignee}"', async () => {
    await openReview({ assignToOperations: [actionOk(withOperations({ version: 8, allowedActions: [] }))] });
    await assignWithInstructions();
    await send(ASSIGN);

    const [sent] = sendsOf('assignToOperations');
    expect(sent.body).toMatchObject({ baseVersion: 7, assignedOpsUserId: OPS.id, instructions: INSTRUCTIONS });
    expect(politeTexts().some((text) => squash(text).includes(squash(`${EVAL_ID} assigned to ${OPS.name}`)))).toBe(true);
  });

  // @spec UI-PAGE-ERR-005
  it('names the QAS who takes the rework in the Return for rework toast: "{ID} returned to {QAS} for rework"', async () => {
    const rework = storedAttempt({ n: 3, stageType: 'qas_rework', owner: PEOPLE.qas });
    const returned = submittedForReview({ version: 8, status: 'returned', allowedActions: [], activeAttempt: activeAttemptOf(rework) });
    await openReview({ returnForRework: [actionOk(returned)] });
    await returnWithReason();
    await send(RETURN);

    expect(sendsOf('returnForRework')).toHaveLength(1);
    expect(politeTexts().some((text) => squash(text).includes(squash(`${EVAL_ID} returned to ${PEOPLE.qas.name} for rework`)))).toBe(true);
  });

  // @spec UI-DS-FEED-003
  it('confirms the explicitly invoked Close, not escalated with a success toast', async () => {
    await openReview({ closeNotEscalated: [closedOk()] });
    await closeWithComment();
    await send(CLOSE);
    expect(politeTexts().some((text) => text.includes(EVAL_ID) && /closed/i.test(text))).toBe(true);
  });

  // @spec UI-PAGE-ERR-006
  it('clears the panel that sent it and marks its form clean, so leaving asks nothing', async () => {
    await openReview({ closeNotEscalated: [closedOk()] });
    await closeWithComment();
    await send(CLOSE);

    const typed = [...document.querySelectorAll('textarea, input')].filter((el) => el.value === COMMENT);
    expect(typed, 'no control still holds the typed comment').toEqual([]);
    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes question').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: the closed record leaves review mode for read mode', async () => {
    await openReview({ closeNotEscalated: [closedOk()] });
    expect(pageMode()).toBe('review');
    await closeWithComment();
    await send(CLOSE);

    expect(pageMode()).toBe('read');
    expect(reviewPanel()).toBeNull();
  });
});

describe('422 VALIDATION_FAILED', () => {
  const MESSAGE = 'Check the highlighted fields.';
  const COMMENT_MESSAGE = 'Say why the evaluation closes without coaching, in at least 10 characters.';
  const GENERAL_MESSAGE = 'The evaluation changed its program since this panel opened.';
  const validation = () =>
    failure(422, 'VALIDATION_FAILED', MESSAGE, { fields: { comment: COMMENT_MESSAGE, 'content.programCode': GENERAL_MESSAGE }, requestId: 'req-close-validation' });

  async function refused() {
    await openReview({ closeNotEscalated: [validation()] });
    await closeWithComment();
    await send(CLOSE);
  }

  // @spec UI-PAGE-ERR-008
  it('shows the message at the field the path names', async () => {
    await refused();
    const box = commentBox();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(box)).toContain(COMMENT_MESSAGE);
  });

  // @spec UI-PAGE-ERR-009
  it('shows an error summary at the top of the panel linking to the failing field', async () => {
    await refused();
    const summary = errorSummary();
    expect(summary, 'the error summary').not.toBeNull();
    const box = commentBox();
    expect(box.id).not.toBe('');
    const link = within(summary).getByRole('link', { name: new RegExp(escapeRegExp(COMMENT_MESSAGE.slice(0, 20))) });
    expect(link.getAttribute('href')).toBe(`#${box.id}`);
    // At the top: the summary comes before the field.
    expect(summary.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-PAGE-ERR-010
  it('moves focus to the error summary', async () => {
    await refused();
    const summary = errorSummary();
    expect(summary).not.toBeNull();
    expect(summary.contains(document.activeElement)).toBe(true);
  });

  // @spec UI-PAGE-ERR-011
  it('lists a path with no field in the panel as a general error in the summary', async () => {
    await refused();
    const summary = errorSummary();
    expect(summary.textContent).toContain(GENERAL_MESSAGE);
    const links = within(summary).queryAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toEqual([`#${commentBox().id}`]);
  });

  // @spec UI-PAGE-ERR-012
  it('keeps every typed value and the chosen action', async () => {
    await refused();
    expect(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(CLOSE)}`) })).toBeChecked();
    expect(commentBox()).toHaveValue(COMMENT);
    expect(sendsOf('closeNotEscalated'), 'never resent by itself').toHaveLength(1);
  });

  describe('on Assign to Operations with two failing fields', () => {
    const ASSIGNEE_MESSAGE = 'Test Ops Personnel is not eligible for Ops Coaching in this program.';
    const INSTRUCTIONS_MESSAGE = 'Instructions are required for a High or Critical evaluation.';

    async function assignRefused() {
      await openReview({
        assignToOperations: [
          failure(422, 'VALIDATION_FAILED', MESSAGE, { fields: { assignedOpsUserId: ASSIGNEE_MESSAGE, instructions: INSTRUCTIONS_MESSAGE }, requestId: 'req-assign-validation' }),
        ],
      });
      await assignWithInstructions();
      await send(ASSIGN);
    }

    // @spec UI-DS-A11Y-018, EVAL-ACTIONS-009
    it('shows each returned field error beside its field in the panel and keeps every value entered', async () => {
      await assignRefused();
      const assignee = assigneeBox();
      const instructions = instructionsBox();
      expect(assignee).toHaveAttribute('aria-invalid', 'true');
      expect(describedText(assignee)).toContain(ASSIGNEE_MESSAGE);
      expect(instructions).toHaveAttribute('aria-invalid', 'true');
      expect(describedText(instructions)).toContain(INSTRUCTIONS_MESSAGE);

      expect(instructions).toHaveValue(INSTRUCTIONS);
      expect(assignee.textContent).toContain(OPS.name);
    });

    // @spec UI-DS-A11Y-019
    it('shows an error summary linking to each failing field', async () => {
      await assignRefused();
      const summary = errorSummary();
      expect(summary).not.toBeNull();
      const hrefs = within(summary).queryAllByRole('link').map((a) => a.getAttribute('href'));
      expect(assigneeBox().id).not.toBe('');
      expect(instructionsBox().id).not.toBe('');
      expect(hrefs).toHaveLength(2);
      expect(hrefs).toEqual(expect.arrayContaining([`#${assigneeBox().id}`, `#${instructionsBox().id}`]));
    });
  });
});

describe('422 DEFAULT_OWNER_INELIGIBLE', () => {
  // @spec UI-PAGE-ERR-015
  it('shows the next-owner field on Return for rework with the message from fields.nextStageOwnerUserId', async () => {
    const message = 'Test QAS is no longer eligible. Choose who takes the rework.';
    await openReview({
      returnForRework: [
        failure(422, 'DEFAULT_OWNER_INELIGIBLE', 'Choose who takes the rework.', {
          fields: { nextStageOwnerUserId: message },
          details: { stageType: 'qas_rework', defaultOwnerUserId: PEOPLE.qas.id, reason: 'inactive' },
        }),
      ],
    });
    await returnWithReason();
    const before = within(panel()).queryAllByRole('combobox');
    expect(before.some((box) => describedText(box).includes(message)), 'no next-owner field before the refusal').toBe(false);

    await send(RETURN);

    const owner = within(panel())
      .queryAllByRole('combobox')
      .find((box) => describedText(box).includes(message));
    expect(owner, 'the next-owner field with the server message').toBeDefined();
    expect(before).not.toContain(owner);
    expect(owner).toHaveAttribute('aria-invalid', 'true');
    expect(sendsOf('returnForRework')).toHaveLength(1);
  });
});
