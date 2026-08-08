// App-level tests for the 422 results of the coaching and verification panels
// (build slice 6, sub-slice 6b, area B2): src/evaluation/panels/CoachingPanel.jsx
// on the evaluation page in `coach` mode (the assigned Operational Personnel
// user) and src/evaluation/panels/VerificationPanel.jsx in `verify` mode (a QA
// Lead), both rendered through the shared src/evaluation/ActionPanel.jsx and
// its results through `handleActionResult`. Covered here: 422
// VALIDATION_FAILED from the coaching handlers (`notes`, `correctiveAction`,
// `coachingDeliveredDate`, `expectedImprovement` on the coaching panel;
// `comment` on Accept and close, `reason` on Return to Operations) shown at
// their fields, an error summary at the top of the panel linking to each
// failing field and taking focus, a path with no field listed as a general
// error, every typed value kept; 422 BREACH_DOCUMENTATION_REQUIRED on
// submitCoaching, acceptCoaching and returnCoaching rendering the breach
// fields in place with the categories from `error.details` and the other
// field messages, every typed value kept; 422 DEFAULT_OWNER_INELIGIBLE on
// returnCoaching showing the next-owner field with its message.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight moves
// it by removing the `_pending/slice6/` segment (G147), so the imports below
// are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels items 2, 4 and 7, the Coaching and Verification rows; Results,
// Errors, and Conflicts: the 422 rows), the evaluation-workflow design (a 422
// on an action shows every field error in place; EVAL-COACH-007 to 009, 012
// and 017 name the paths), the SLA design (Breach Documentation: a stage-
// closing surface renders the breach fields in place on
// BREACH_DOCUMENTATION_REQUIRED), the design-system design (A11y: messages
// from `error.fields` and an error summary linking to each field) and
// docs/research/slice6/slice6-plan.json (6b B2) with decisions G134, G135
// and G150 in docs/research/slice6/decisions-6.md.
//
// Partial in slice 6 (G148): every ID cited here also names a More actions
// dialog or another stage-closing surface (Reassign in slice 7, Reopen and
// the corrections in slice 10); these tests cover the coaching and
// verification halves. ERR-015 is proven on a fixture record (G150).
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in the role, serves the record read from
// `server.records` and takes the record actions from `server.actionQueues`.
// Fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). The open Ops
// Coaching and QA Lead Verification attempts are on time in the browser, so
// no breach field shows before a send unless a test says otherwise; the
// server's judgement wins when it answers BREACH_DOCUMENTATION_REQUIRED.
// Records come from tests/helpers/ui/coaching-projections.js (6a A2).
//
// DOM contract (with the 6a A2 to A5 tests):
//   - the coaching panel is the data-shortcut-region element holding the h2
//     "Coaching for {Care Navigator}", with no action cards, the primary
//     button "Submit coaching" and the secondary button "Save coaching
//     draft" (G134);
//   - its inputs are labelled "Coaching notes", "Corrective action",
//     "Expected improvement", "Coaching delivered on" (a DateInput) and
//     "Supporting notes" (each label may carry a required marker after it);
//   - the verification panel is the data-shortcut-region element holding the
//     h2 "Verify coaching", its decisions radios named by their
//     ACTION_LABELS label ("Accept and close", "Return to Operations") and its
//     primary button named the chosen label; Accept and close has the Textarea
//     "Comment", Return to Operations the Textarea "Reason";
//   - the breach fields are the combobox "Breach category", the Textarea
//     "Explanation" and, for a category of kind `other`, "Other reason";
//   - a field message is linked to its control by aria-describedby, with
//     aria-invalid="true"; the next-owner field is a combobox whose message is
//     linked the same way;
//   - the panel's error summary is the element with data-slot="error-summary"
//     at the top of the panel, holding a link (href "#{field id}") for each
//     failing field and the text of each general error; it takes focus.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { BREACH_REQUIRED_MESSAGE, CATEGORY, SHORT_EXPLANATION_MESSAGE } from '../../helpers/server/sla-close-fixtures.js';
import { coachEntries, coachingAssigned, coachingDelivered, coachingRevision, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import { closedRecord, mainRegion, PEOPLE } from '../../helpers/ui/evaluation-projections.js';
import { chooseOption, closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const SUBMIT = ACTION_LABELS.submitCoaching;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const OPS = PEOPLE.ops_personnel;

const TYPED = Object.freeze({
  notes: 'Went through the missed appointment question on two recorded calls.',
  correctiveAction: 'Ask about missed appointments before closing every follow-up call.',
  expectedImprovement: 'The question appears on the next five follow-up calls.',
  coachingDeliveredDate: '2026-10-07',
  comment: 'Fine.',
  reason: 'The coaching notes leave out the closing summary practice.',
});

const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const EXPLANATION = 'Coaching session moved twice by the site schedule.';
const STAFFING = Object.freeze({ id: 'BRC-01JZZZZZZZZZZZZZZZZZZZZZZZ', label: 'Staffing gap', order: 1, kind: 'standard' });
const OTHER = Object.freeze({ id: CATEGORY.other.id, label: 'Other', order: 4, kind: 'other' });

// ---------------------------------------------------------------------------
// Records and responses

/** `assigned_ops` read by the assigned Operational Personnel user at version 7: nothing saved yet. */
function coachRecord() {
  return coachingAssigned({ version: 7, allowedActions: coachEntries() });
}

/** `coaching_delivered` read by a QA Lead at version 7: QA Lead Verification on time, comment optional. */
function verifyRecord() {
  return coachingDelivered({ version: 7, allowedActions: verifyEntries() });
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false };
}

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: meta() });
}

function failure(status, code, message, { fields = {}, details = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}`, ...details } } });
}

/** A 422 BREACH_DOCUMENTATION_REQUIRED for the record's open attempt, offering `categories`. */
function breachRequired(record, { fields, categories = [STAFFING, OTHER] }) {
  const attempt = record.slaAttempts.at(-1);
  return failure(422, 'BREACH_DOCUMENTATION_REQUIRED', BREACH_REQUIRED_MESSAGE, {
    fields,
    details: { attemptId: attempt.id, stageType: attempt.stageType, deadlineIso: attempt.deadlineIso, breachedAtIso: attempt.deadlineIso, categories },
  });
}

// ---------------------------------------------------------------------------
// The page and its panels

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

/** Open the page as `role` on `record`; `queue` is { actionName: responder[] }. */
async function openAs(role, record, queue = {}) {
  app = await openScoringForm({ role, hash: HASH, records: [record], actionResponders: queue });
  await settle(40);
  return app;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The data-shortcut-region panel holding the h2 whose text, whitespace collapsed, matches `heading`. */
function panelHeaded(heading) {
  const h2 = within(mainRegion())
    .queryAllByRole('heading', { level: 2 })
    .find((h) => heading.test(h.textContent.replace(/\s+/g, ' ').trim()));
  const found = h2?.closest('[data-shortcut-region]') ?? null;
  expect(found, `the panel headed ${heading}`).not.toBeNull();
  return found;
}

const coachingPanel = () => panelHeaded(/^Coaching for /);
const verificationPanel = () => panelHeaded(/^Verify coaching$/);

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

const field = (root, label) => within(root).getByLabelText(new RegExp(`^${label}`, 'i'));
const notesBox = () => field(coachingPanel(), 'Coaching notes');
const correctiveBox = () => field(coachingPanel(), 'Corrective action');
const improvementBox = () => field(coachingPanel(), 'Expected improvement');
const deliveredOn = () => field(coachingPanel(), 'Coaching delivered on');
const commentBox = () => within(verificationPanel()).getByRole('textbox', { name: /^Comment/i });
const reasonBox = () => within(verificationPanel()).getByRole('textbox', { name: /^Reason/i });

function breachCategory(root) {
  return within(root).queryByRole('combobox', { name: /Breach category/i });
}

function explanationBox(root) {
  return within(root).queryByLabelText(/^Explanation/i);
}

/** Fill the coaching fields the submit requires, plus the expected improvement. */
async function fillCoaching() {
  await type(notesBox(), TYPED.notes);
  await type(correctiveBox(), TYPED.correctiveAction);
  await type(improvementBox(), TYPED.expectedImprovement);
  await type(deliveredOn(), TYPED.coachingDeliveredDate);
}

function expectCoachingKept() {
  expect(notesBox()).toHaveValue(TYPED.notes);
  expect(correctiveBox()).toHaveValue(TYPED.correctiveAction);
  expect(improvementBox()).toHaveValue(TYPED.expectedImprovement);
  expect(deliveredOn()).toHaveValue(TYPED.coachingDeliveredDate);
}

/** Choose the verification decision card whose name starts with `label`. */
async function chooseDecision(label) {
  await click(within(verificationPanel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(label)}`) }));
}

async function send(root, label) {
  await click(within(root).getByRole('button', { name: label }));
}

async function chooseCategory(root, label) {
  await chooseOption(app.user, breachCategory(root), label);
  if (screen.queryByRole('listbox')) {
    await app.user.keyboard('{Escape}');
    await settle(10);
  }
}

async function optionLabels(control) {
  await app.user.click(control);
  await settle(5);
  const labels = screen.getAllByRole('option').map((o) => o.textContent.trim());
  await app.user.keyboard('{Escape}');
  await settle(5);
  return labels;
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

function expectMessageAt(control, message) {
  expect(control).toHaveAttribute('aria-invalid', 'true');
  expect(describedText(control)).toContain(message);
}

function errorSummary(root) {
  return root.querySelector('[data-slot="error-summary"]');
}

function summaryHrefs(root) {
  return within(errorSummary(root))
    .queryAllByRole('link')
    .map((a) => a.getAttribute('href'));
}

// ---------------------------------------------------------------------------
// 422 VALIDATION_FAILED

describe('422 VALIDATION_FAILED on Submit coaching', () => {
  const NOTES_MESSAGE = 'Coaching notes must name the rubric the session covered.';
  const DATE_MESSAGE = 'The coaching date cannot be in the future.';
  const GENERAL_MESSAGE = 'The evaluation is now assigned to another coach.';

  async function refused() {
    await openAs('ops_personnel', coachRecord(), {
      submitCoaching: [
        failure(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, {
          fields: { notes: NOTES_MESSAGE, coachingDeliveredDate: DATE_MESSAGE, assignedOpsUserId: GENERAL_MESSAGE },
        }),
      ],
    });
    await fillCoaching();
    await send(coachingPanel(), SUBMIT);
    expect(sendsOf('submitCoaching'), 'one send').toHaveLength(1);
  }

  // @spec UI-PAGE-ERR-008, UI-DS-A11Y-018, EVAL-ACTIONS-009
  it('shows each returned field error beside its field: the notes and the coaching delivered date', async () => {
    await refused();
    expectMessageAt(notesBox(), NOTES_MESSAGE);
    expectMessageAt(deliveredOn(), DATE_MESSAGE);
    expect(correctiveBox()).not.toHaveAttribute('aria-invalid', 'true');
  });

  // @spec UI-PAGE-ERR-009, UI-DS-A11Y-019
  it('shows an error summary at the top of the panel linking to each failing field', async () => {
    await refused();
    const root = coachingPanel();
    const summary = errorSummary(root);
    expect(summary, 'the error summary').not.toBeNull();
    expect(notesBox().id).not.toBe('');
    expect(deliveredOn().id).not.toBe('');
    const hrefs = summaryHrefs(root);
    expect(hrefs).toHaveLength(2);
    expect(hrefs).toEqual(expect.arrayContaining([`#${notesBox().id}`, `#${deliveredOn().id}`]));
    // At the top: the summary comes before every field of the form.
    expect(summary.compareDocumentPosition(notesBox()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-PAGE-ERR-010
  it('moves focus to the error summary', async () => {
    await refused();
    const summary = errorSummary(coachingPanel());
    expect(summary).not.toBeNull();
    expect(summary.contains(document.activeElement)).toBe(true);
  });

  // @spec UI-PAGE-ERR-011
  it('lists a path with no field in the coaching panel as a general error in the summary', async () => {
    await refused();
    const root = coachingPanel();
    const summary = errorSummary(root);
    expect(summary.textContent).toContain(GENERAL_MESSAGE);
    const general = within(summary).queryAllByRole('link').find((a) => a.textContent.includes(GENERAL_MESSAGE));
    expect(general, 'the general error is text, not a link').toBeUndefined();
    expect(summaryHrefs(root)).not.toContain('#assignedOpsUserId');
  });

  // @spec UI-PAGE-ERR-012, EVAL-ACTIONS-009
  it('keeps every typed value and sends nothing again by itself', async () => {
    await refused();
    expectCoachingKept();
    expect(within(coachingPanel()).getByRole('button', { name: SUBMIT })).toBeInTheDocument();
    expect(sendsOf('submitCoaching'), 'never resent by itself').toHaveLength(1);
    expect(sendsOf('saveCoachingDraft')).toHaveLength(0);
  });
});

describe('422 VALIDATION_FAILED on Save coaching draft', () => {
  // @spec UI-PAGE-ERR-008, UI-PAGE-ERR-012, EVAL-ACTIONS-009
  it('shows the message at the expected improvement field and keeps every typed value, staying in coach mode', async () => {
    const message = 'Expected improvement must be 4000 characters or fewer.';
    await openAs('ops_personnel', coachRecord(), {
      saveCoachingDraft: [failure(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields: { expectedImprovement: message } })],
    });
    await fillCoaching();
    await send(coachingPanel(), SAVE);

    expect(sendsOf('saveCoachingDraft')).toHaveLength(1);
    expectMessageAt(improvementBox(), message);
    expect(errorSummary(coachingPanel()), 'the error summary').not.toBeNull();
    expectCoachingKept();
    expect(sendsOf('submitCoaching')).toHaveLength(0);
  });
});

describe('422 VALIDATION_FAILED on the verification panel', () => {
  const COMMENT_MESSAGE = 'Enter a comment of at least 10 characters.';
  const REASON_MESSAGE = 'Enter a reason of at least 10 characters.';

  // @spec UI-PAGE-ERR-008, UI-PAGE-ERR-009, UI-PAGE-ERR-010, UI-PAGE-ERR-012, EVAL-ACTIONS-009, UI-DS-A11Y-018, UI-DS-A11Y-019
  it('Accept and close: the comment message at its field, a summary linking to it and taking focus, the comment and decision kept', async () => {
    // The browser sees the verification on time (comment optional); the server judged it overdue (EVAL-COACH-017).
    await openAs('qa_lead', verifyRecord(), {
      acceptCoaching: [failure(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields: { comment: COMMENT_MESSAGE } })],
    });
    await chooseDecision(ACCEPT);
    await type(commentBox(), TYPED.comment);
    await send(verificationPanel(), ACCEPT);

    expect(sendsOf('acceptCoaching')).toHaveLength(1);
    expectMessageAt(commentBox(), COMMENT_MESSAGE);
    const root = verificationPanel();
    const summary = errorSummary(root);
    expect(summary, 'the error summary').not.toBeNull();
    expect(summaryHrefs(root)).toEqual([`#${commentBox().id}`]);
    expect(summary.compareDocumentPosition(commentBox()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summary.contains(document.activeElement)).toBe(true);
    expect(within(root).getByRole('radio', { name: new RegExp(`^${escapeRegExp(ACCEPT)}`) })).toBeChecked();
    expect(commentBox()).toHaveValue(TYPED.comment);
    expect(sendsOf('acceptCoaching'), 'never resent by itself').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-008, UI-PAGE-ERR-009, UI-PAGE-ERR-012, EVAL-ACTIONS-009, UI-DS-A11Y-018, UI-DS-A11Y-019
  it('Return to Operations: the reason message at its field, a summary linking to it, the reason and decision kept', async () => {
    await openAs('qa_lead', verifyRecord(), {
      returnCoaching: [failure(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields: { reason: REASON_MESSAGE } })],
    });
    await chooseDecision(RETURN);
    await type(reasonBox(), TYPED.reason);
    await send(verificationPanel(), RETURN);

    expect(sendsOf('returnCoaching')).toHaveLength(1);
    expectMessageAt(reasonBox(), REASON_MESSAGE);
    const root = verificationPanel();
    expect(summaryHrefs(root)).toEqual([`#${reasonBox().id}`]);
    expect(within(root).getByRole('radio', { name: new RegExp(`^${escapeRegExp(RETURN)}`) })).toBeChecked();
    expect(reasonBox()).toHaveValue(TYPED.reason);
  });
});

// ---------------------------------------------------------------------------
// 422 BREACH_DOCUMENTATION_REQUIRED

describe('422 BREACH_DOCUMENTATION_REQUIRED', () => {
  const CATEGORY_MESSAGE = 'Choose one of the active breach categories.';

  // @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014, EVAL-ACTIONS-007, SLA-BREACH-017
  it('Submit coaching: the breach fields in place with the categories from details and every field message, the coaching kept, then breach sent', async () => {
    const record = coachRecord();
    const notesMessage = 'Coaching notes must name the rubric the session covered.';
    await openAs('ops_personnel', record, {
      submitCoaching: [
        breachRequired(record, { fields: { 'breach.breachCategoryId': CATEGORY_MESSAGE, 'breach.explanation': SHORT_EXPLANATION_MESSAGE, notes: notesMessage } }),
        actionOk(coachingDelivered({ version: 8 })),
      ],
    });
    await fillCoaching();
    expect(breachCategory(coachingPanel()), 'no breach fields while on time').toBeNull();

    await send(coachingPanel(), SUBMIT);

    const root = coachingPanel();
    expect(breachCategory(root), 'breach category in place').not.toBeNull();
    expect(explanationBox(root), 'explanation in place').not.toBeNull();
    expect(within(root).getAllByText(CATEGORY_MESSAGE).length).toBeGreaterThan(0);
    expect(within(root).getAllByText(SHORT_EXPLANATION_MESSAGE).length).toBeGreaterThan(0);
    expectMessageAt(notesBox(), notesMessage);
    expectCoachingKept();
    expect(await optionLabels(breachCategory(coachingPanel())), 'the categories from details, in order').toEqual(['Staffing gap', 'Other']);

    await chooseCategory(coachingPanel(), 'Staffing gap');
    await type(explanationBox(coachingPanel()), EXPLANATION);
    await send(coachingPanel(), SUBMIT);

    const [, second] = sendsOf('submitCoaching');
    expect(second, 'the second send').toBeDefined();
    expect(second.body.breach).toEqual(expect.objectContaining({ breachCategoryId: STAFFING.id, explanation: EXPLANATION }));
    expect(second.body).toMatchObject({
      notes: TYPED.notes,
      correctiveAction: TYPED.correctiveAction,
      expectedImprovement: TYPED.expectedImprovement,
      coachingDeliveredDate: TYPED.coachingDeliveredDate,
    });
  });

  // @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014, EVAL-ACTIONS-007, SLA-BREACH-017
  it('Accept and close: the breach fields in place with the comment message, the comment kept, then breach sent', async () => {
    const record = verifyRecord();
    const commentMessage = 'Enter a comment of at least 10 characters.';
    await openAs('qa_lead', record, {
      acceptCoaching: [
        breachRequired(record, { fields: { 'breach.breachCategoryId': CATEGORY_MESSAGE, comment: commentMessage } }),
        actionOk(closedRecord({ kind: 'coaching_accepted', version: 8 })),
      ],
    });
    await chooseDecision(ACCEPT);
    await type(commentBox(), TYPED.comment);
    expect(breachCategory(verificationPanel())).toBeNull();

    await send(verificationPanel(), ACCEPT);

    const root = verificationPanel();
    expect(breachCategory(root), 'breach category in place').not.toBeNull();
    expect(explanationBox(root), 'explanation in place').not.toBeNull();
    expect(within(root).getAllByText(CATEGORY_MESSAGE).length).toBeGreaterThan(0);
    expectMessageAt(commentBox(), commentMessage);
    expect(commentBox()).toHaveValue(TYPED.comment);
    expect(within(root).getByRole('radio', { name: new RegExp(`^${escapeRegExp(ACCEPT)}`) })).toBeChecked();

    const comment = 'Coaching checked against the next two calls.';
    await chooseCategory(verificationPanel(), 'Staffing gap');
    await type(explanationBox(verificationPanel()), EXPLANATION);
    await type(commentBox(), comment);
    await send(verificationPanel(), ACCEPT);

    const [, second] = sendsOf('acceptCoaching');
    expect(second, 'the second send').toBeDefined();
    expect(second.body.breach).toEqual(expect.objectContaining({ breachCategoryId: STAFFING.id, explanation: EXPLANATION }));
    expect(second.body.comment).toBe(comment);
  });

  // @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014, EVAL-ACTIONS-007, SLA-BREACH-017
  it('Return to Operations: the breach fields in place, the reason kept, then breach sent with the same reason', async () => {
    const record = verifyRecord();
    await openAs('qa_lead', record, {
      returnCoaching: [
        breachRequired(record, { fields: { 'breach.breachCategoryId': CATEGORY_MESSAGE } }),
        actionOk(coachingRevision({ version: 8 })),
      ],
    });
    await chooseDecision(RETURN);
    await type(reasonBox(), TYPED.reason);
    await send(verificationPanel(), RETURN);

    const root = verificationPanel();
    expect(breachCategory(root), 'breach category in place').not.toBeNull();
    expect(explanationBox(root), 'explanation in place').not.toBeNull();
    expect(within(root).getAllByText(CATEGORY_MESSAGE).length).toBeGreaterThan(0);
    expect(reasonBox()).toHaveValue(TYPED.reason);
    expect(within(root).getByRole('radio', { name: new RegExp(`^${escapeRegExp(RETURN)}`) })).toBeChecked();

    await chooseCategory(verificationPanel(), 'Staffing gap');
    await type(explanationBox(verificationPanel()), EXPLANATION);
    await send(verificationPanel(), RETURN);

    const [, second] = sendsOf('returnCoaching');
    expect(second, 'the second send').toBeDefined();
    expect(second.body.breach).toEqual(expect.objectContaining({ breachCategoryId: STAFFING.id, explanation: EXPLANATION }));
    expect(second.body.reason).toBe(TYPED.reason);
  });

  // @spec UI-PAGE-ERR-013, EVAL-ACTIONS-007, SLA-BREACH-017
  it('shows the messages at the breach fields already shown on the coaching panel, keeping the chosen category, the explanation and the coaching', async () => {
    const record = coachRecord();
    await openAs('ops_personnel', record, {
      submitCoaching: [
        breachRequired(record, { fields: { 'breach.breachCategoryId': CATEGORY_MESSAGE } }),
        breachRequired(record, { fields: { 'breach.explanation': SHORT_EXPLANATION_MESSAGE } }),
      ],
    });
    await fillCoaching();
    await send(coachingPanel(), SUBMIT);
    await chooseCategory(coachingPanel(), 'Staffing gap');
    await type(explanationBox(coachingPanel()), EXPLANATION);
    await send(coachingPanel(), SUBMIT);

    expect(sendsOf('submitCoaching')).toHaveLength(2);
    const root = coachingPanel();
    const explanation = explanationBox(root);
    expect(explanation, 'the explanation field stays').not.toBeNull();
    expectMessageAt(explanation, SHORT_EXPLANATION_MESSAGE);
    expect(explanation).toHaveValue(EXPLANATION);
    expect(breachCategory(root).textContent).toContain('Staffing gap');
    expectCoachingKept();
  });
});

// ---------------------------------------------------------------------------
// 422 DEFAULT_OWNER_INELIGIBLE

describe('422 DEFAULT_OWNER_INELIGIBLE', () => {
  // @spec UI-PAGE-ERR-015
  it('shows the next-owner field on Return to Operations with the message from fields.nextStageOwnerUserId', async () => {
    const message = `${OPS.name} is no longer eligible. Choose who takes the coaching.`;
    await openAs('qa_lead', verifyRecord(), {
      returnCoaching: [
        failure(422, 'DEFAULT_OWNER_INELIGIBLE', 'Choose who takes the coaching.', {
          fields: { nextStageOwnerUserId: message },
          details: { stageType: 'ops_coaching', defaultOwnerUserId: OPS.id, reason: 'inactive' },
        }),
      ],
    });
    await chooseDecision(RETURN);
    await type(reasonBox(), TYPED.reason);
    const before = within(verificationPanel()).queryAllByRole('combobox');
    expect(before.some((box) => describedText(box).includes(message)), 'no next-owner field before the refusal').toBe(false);

    await send(verificationPanel(), RETURN);

    const owner = within(verificationPanel())
      .queryAllByRole('combobox')
      .find((box) => describedText(box).includes(message));
    expect(owner, 'the next-owner field with the server message').toBeDefined();
    expect(before).not.toContain(owner);
    expect(owner).toHaveAttribute('aria-invalid', 'true');
    expect(reasonBox()).toHaveValue(TYPED.reason);
    expect(sendsOf('returnCoaching')).toHaveLength(1);
  });
});
