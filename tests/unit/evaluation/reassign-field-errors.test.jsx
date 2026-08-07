// App-level tests for the field errors of the Reassign stage owner dialog
// (build slice 7, sub-slice 7b, area B1): a Reassign send answered
// `422 VALIDATION_FAILED` by server/services/sla/reassignment.js shows each
// field message beside its input, an error summary at the top of the dialog
// linking to each failing field and taking focus, any path with no field in
// the dialog as a general error, and keeps the chosen owner and the typed
// reason. The dialog is src/evaluation/dialogs/ReassignStageOwnerDialog.jsx
// (decision G155), opened from the header's More actions menu; its feedback
// is the shared `ActionFeedback` of src/evaluation/dialogs/actionDialog.jsx.
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7b pre-flight
// moves it to tests/unit/evaluation/ (decision G173), so the imports below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts: the 422 row; Dialogs from More actions: Reassign
// stage owner), the SLA design (Active Attempt Reassignment: one 422
// VALIDATION_FAILED over `newOwner`, `newOwner.ownerKind`,
// `newOwner.ownerUserId` and `reason`, SLA-REASSIGN-010 to 013), the
// design-system design (A11y: field messages from `error.fields`, an error
// summary linking to each field) and decisions G155, G156 and G177 in
// docs/research/slice7/decisions-7.md. The 422 bodies carry the paths
// tests/api/evaluations/sla-reassign.test.js asserts and the messages
// server/services/sla/reassignment.js and server/http/idempotency.js write.
//
// Partial in slice 7: every UI-PAGE-ERR ID cited here (the Reassign half;
// the Reopen and correction dialogs join in slice 10, G174). ERR-013 to 015,
// 026 and 027 are not here: `reassignSlaOwner` never answers those codes.
//
// The App is the black box, as in dialog-errors.test.jsx:
// tests/unit/helpers/scoring-fixtures.js openScoringForm serves the record
// read from `server.records` and takes the record actions from
// `server.actionQueues`. Fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT). The record is a submitted evaluation whose open QA Lead Review
// attempt is owned by the QA Lead pool; the client directory holds one QA
// Lead, so the dialog's only owner choice is that QA Lead (the pool, the
// current owner, is left out, G156). Roles: the QA Lead and the
// Administrator.
//
// DOM contract (with the 7a dialog tests and dialog-errors.test.jsx):
//   - the header More actions menu item "Reassign stage owner" opens a dialog
//     whose primary button is "Reassign" (G156);
//   - the dialog's owner field is its only combobox (UI-DS Combobox, options
//     role option, labelled by name); its reason field is the textbox whose
//     name holds "Reason";
//   - a field message is linked to its control by aria-describedby, with
//     aria-invalid="true";
//   - the error summary is the element with data-slot="error-summary" at the
//     top of the dialog, holding a link (href "#{field id}") for each failing
//     field and the text of each general error; it takes focus.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { pageHeader, PEOPLE, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const REASSIGN = ACTION_LABELS.reassignSlaOwner;
const SEND = 'Reassign';
const REASON = 'Covering the review while the pool is short this week.';

/** The server's words (server/services/sla/reassignment.js, server/http/idempotency.js). */
const MESSAGES = Object.freeze({
  top: 'Some values need attention.',
  sameOwner: 'Choose an owner other than the current one.',
  poolKind: 'Only a QA Lead stage can be given to the QA Lead pool.',
  ineligibleUser: 'Choose an active user assigned to this program who can take this stage.',
  reason: 'Explain the reassignment in at least 10 characters.',
  idempotencyKey: 'Use a UUID as the Idempotency-Key.',
});

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** The submitted record with its pool-owned QA Lead Review open, as the reader with Reassign reads it at version 7. */
function poolOwnedReview() {
  return submittedForReview({ version: 7, allowedActions: [{ action: 'reassignSlaOwner', requires: { ...BLANK_REQUIRES, reason: true }, minLength: null }] });
}

/** A 422 VALIDATION_FAILED answer over `fields`. */
function validation(fields, requestId = 'req-reassign-validation') {
  return reply(422, { error: { code: 'VALIDATION_FAILED', message: MESSAGES.top, fields, details: { requestId } } });
}

/** A 2xx answer carrying `record`. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

// ---------------------------------------------------------------------------
// The page and the dialog

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

/** The open dialog holding a button named exactly `name`, or null. */
function dialogWithButton(name) {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name })) ?? null;
}

function reassignDialog() {
  return dialogWithButton(SEND);
}

function ownerBox(dialog = reassignDialog()) {
  return within(dialog).getByRole('combobox');
}

function reasonBox(dialog = reassignDialog()) {
  return within(dialog).getByRole('textbox', { name: /Reason/i });
}

function errorSummary(dialog = reassignDialog()) {
  return dialog.querySelector('[data-slot="error-summary"]');
}

function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

function reassignSends() {
  return app.actions(EVAL_ID, 'reassignSlaOwner');
}

/**
 * Open the page as `role` with `answers` queued for reassignSlaOwner, open
 * the Reassign stage owner dialog, choose the named QA Lead, type REASON and
 * send. Returns the dialog.
 */
async function sendReassign(role, answers) {
  app = await openScoringForm({ role, hash: HASH, records: [poolOwnedReview()] });
  app.server.actionQueues.reassignSlaOwner = [...answers];
  await settle(40);

  await click(within(pageHeader()).getByRole('button', { name: 'More actions' }));
  await click(screen.getByRole('menuitem', { name: REASSIGN }));
  const dialog = reassignDialog();
  expect(dialog, 'the Reassign stage owner dialog').not.toBeNull();

  await click(ownerBox(dialog));
  await click(within(document.body).getByRole('option', { name: PEOPLE.qa_lead.name }));
  await act(async () => {
    fireEvent.change(reasonBox(dialog), { target: { value: REASON } });
  });
  await settle(10);

  await click(within(reassignDialog()).getByRole('button', { name: SEND }));
  expect(reassignSends(), 'one Reassign send').toHaveLength(1);
  return reassignDialog();
}

// ---------------------------------------------------------------------------

describe.each([
  ['the QA Lead', 'qa_lead'],
  ['the Administrator', 'administrator'],
])('a Reassign send answered 422 VALIDATION_FAILED, read by %s', (_who, role) => {
  // @spec UI-PAGE-ERR-008
  it.each([
    ['newOwner', MESSAGES.sameOwner],
    ['newOwner.ownerKind', MESSAGES.poolKind],
    ['newOwner.ownerUserId', MESSAGES.ineligibleUser],
  ])('shows the message of %s at the owner field', async (path, message) => {
    const dialog = await sendReassign(role, [validation({ [path]: message })]);
    expect(dialog, 'the dialog stays open').not.toBeNull();

    const owner = ownerBox(dialog);
    expect(owner).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(owner)).toContain(message);
    const reason = reasonBox(dialog);
    expect(reason).not.toHaveAttribute('aria-invalid', 'true');
    expect(describedText(reason)).not.toContain(message);
  });

  // @spec UI-PAGE-ERR-008
  it('shows each message at its own field when the owner and the reason fail together', async () => {
    const dialog = await sendReassign(role, [validation({ 'newOwner.ownerUserId': MESSAGES.ineligibleUser, reason: MESSAGES.reason })]);

    const owner = ownerBox(dialog);
    expect(owner).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(owner)).toContain(MESSAGES.ineligibleUser);
    expect(describedText(owner)).not.toContain(MESSAGES.reason);

    const reason = reasonBox(dialog);
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(reason)).toContain(MESSAGES.reason);
    expect(describedText(reason)).not.toContain(MESSAGES.ineligibleUser);
  });

  // @spec UI-PAGE-ERR-009
  it('shows an error summary at the top of the dialog linking to each failing field', async () => {
    const dialog = await sendReassign(role, [validation({ 'newOwner.ownerUserId': MESSAGES.ineligibleUser, reason: MESSAGES.reason })]);

    const summary = errorSummary(dialog);
    expect(summary, 'the error summary').not.toBeNull();
    expect(summary.textContent).toContain(MESSAGES.top);
    const owner = ownerBox(dialog);
    const reason = reasonBox(dialog);
    expect(owner.id).not.toBe('');
    expect(reason.id).not.toBe('');

    const ownerLink = within(summary).getByRole('link', { name: new RegExp(MESSAGES.ineligibleUser.slice(0, 30)) });
    expect(ownerLink.getAttribute('href')).toBe(`#${owner.id}`);
    const reasonLink = within(summary).getByRole('link', { name: new RegExp(MESSAGES.reason.slice(0, 30)) });
    expect(reasonLink.getAttribute('href')).toBe(`#${reason.id}`);

    // At the top: the summary comes before both fields.
    expect(summary.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summary.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // A link leads to its field.
    await click(reasonLink);
    expect(document.activeElement).toBe(reasonBox());
  });

  // @spec UI-PAGE-ERR-009
  it('links the summary entry of newOwner to the owner field', async () => {
    const dialog = await sendReassign(role, [validation({ newOwner: MESSAGES.sameOwner })]);
    const summary = errorSummary(dialog);
    expect(summary, 'the error summary').not.toBeNull();
    const links = within(summary).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`#${ownerBox(dialog).id}`]);
    expect(links[0].textContent).toContain(MESSAGES.sameOwner);
  });

  // @spec UI-PAGE-ERR-010
  it('moves focus to the error summary', async () => {
    const dialog = await sendReassign(role, [validation({ reason: MESSAGES.reason })]);
    const summary = errorSummary(dialog);
    expect(summary, 'the error summary').not.toBeNull();
    expect(summary.contains(document.activeElement)).toBe(true);
  });

  // @spec UI-PAGE-ERR-011
  it('lists a path with no field in the dialog as a general error in the summary', async () => {
    const dialog = await sendReassign(role, [validation({ 'header.Idempotency-Key': MESSAGES.idempotencyKey }, 'req-reassign-key')]);

    const summary = errorSummary(dialog);
    expect(summary, 'the error summary').not.toBeNull();
    expect(summary.textContent).toContain(MESSAGES.idempotencyKey);
    expect(within(summary).queryAllByRole('link'), 'a general error links to no field').toHaveLength(0);
    expect(ownerBox(dialog)).not.toHaveAttribute('aria-invalid', 'true');
    expect(reasonBox(dialog)).not.toHaveAttribute('aria-invalid', 'true');
  });

  // @spec UI-PAGE-ERR-011
  it('keeps the newOwner path on the owner field and only the unmatched path general', async () => {
    const dialog = await sendReassign(role, [validation({ newOwner: MESSAGES.sameOwner, 'header.Idempotency-Key': MESSAGES.idempotencyKey })]);

    const summary = errorSummary(dialog);
    expect(summary, 'the error summary').not.toBeNull();
    const links = within(summary).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`#${ownerBox(dialog).id}`]);
    const general = [...summary.querySelectorAll('li')].filter((li) => li.querySelector('a') === null).map((li) => li.textContent);
    expect(general).toEqual([MESSAGES.idempotencyKey]);
  });

  // @spec UI-PAGE-ERR-012
  it('keeps the chosen owner and the typed reason, and the next send carries them unchanged', async () => {
    const dialog = await sendReassign(role, [validation({ 'newOwner.ownerUserId': MESSAGES.ineligibleUser, reason: MESSAGES.reason }), actionOk(poolOwnedReview())]);

    expect(reassignDialog(), 'the same dialog stays open').toBe(dialog);
    expect(ownerBox(dialog)).toHaveTextContent(PEOPLE.qa_lead.name);
    expect(reasonBox(dialog)).toHaveValue(REASON);

    await click(within(reassignDialog()).getByRole('button', { name: SEND }));
    const [first, second] = reassignSends();
    expect(second, 'a second send').toBeTruthy();
    expect(first.body.newOwner).toEqual({ ownerKind: 'user', ownerUserId: PEOPLE.qa_lead.id });
    expect(second.body.newOwner).toEqual(first.body.newOwner);
    expect(second.body.reason).toBe(REASON);
  });
});
