// App-level tests for the coaching panel's inputs, its "Coach on" list and
// its "Revising attempt" note (build slice 6, sub-slice 6a, area A3):
// src/evaluation/panels/CoachingPanel.jsx on the evaluation page in `coach`
// mode, rendered through the shared ActionPanel as one form (decision G134:
// Submit coaching is the primary button, Save coaching draft a secondary
// button sending the same inputs).
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it unchanged to tests/unit/evaluation/ (decision G147), so the
// imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels, the Coaching row), the evaluation-workflow design (Coaching
// response: the `coachingResponse` and `coachingHistory[]` shapes,
// `careNavigatorResponse: { kind, comment }`, `returnCoaching` copying the
// coaching fields into the next draft), the design-system design (Textarea
// for every multiline field, RadioGroup for an exclusive choice shown at
// once, read-only values as definition-list text) and decisions G134, G135
// (initial inputs are the record's `coachingResponse`) and G137 (earlier
// attempts with their return reasons in the Coach on list) in
// docs/research/slice6/decisions-6.md.
//
// Contract choices where no design fixes the detail: the panel heading
// starts "Coaching for "; the inputs carry the Record column's field labels
// ("Coaching notes", "Corrective action", "Expected improvement",
// "Coaching delivered on", "Supporting notes"); the response group is named
// "Care Navigator response" and its one comment Textarea has "comment" in
// its label; the Coach on list sits under a title reading "Coach on" and
// names each earlier attempt "Attempt {n}". "Revising attempt {n}" numbers
// the returned attempt being revised (the latest `coachingHistory[]` entry),
// not the new draft: UI-PAGE-PANEL-029 reads "revising a coaching attempt
// that the QA Lead returned"; the phase 3 spec review left the number open,
// so the 6a pre-flight confirms or flips this one assertion.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, signed in as the Operational Personnel user), fake timers
// at START_ISO (Thursday 2026-10-08 12:00 EDT); the open Ops Coaching attempt
// is due at 18:00 EDT, so no breach documentation is needed. Records are
// built on tests/helpers/ui/evaluation-projections.js `withOperations`, with
// the draft response in the server's `newCoachingResponse` shape (G138:
// `savedAtIso` and `submittedAtIso` null until saved).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, COACHING_RESPONSE_KIND_LABELS } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { result, selectedFlag } from '../../helpers/server/eval-domain-fixtures.js';
import { mainRegion, PEOPLE, precedes, scoredContent, squash, TEXT, withOperations } from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const SAVE_PATH = `/api/evaluations/${EVAL_ID}/actions/saveCoachingDraft`;
const SUBMIT_PATH = `/api/evaluations/${EVAL_ID}/actions/submitCoaching`;
const SECOND_RETURN_REASON = 'The corrective action does not name the checklist step to add.';
const FORM_CONTROLS = 'input, textarea, select, [role="combobox"], [role="radiogroup"], [contenteditable="true"]';

const TYPED = Object.freeze({
  notes: 'Reviewed the follow-up question with the navigator.',
  correctiveAction: 'Ask about missed appointments on every follow-up.',
  expectedImprovement: 'No missed follow-up bookings next week.',
  supportingNotes: 'Shared the call checklist page.',
  responseComment: 'Navigator felt the call was already long.',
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

function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/** A coaching response as the server allocates it (newCoachingResponse), then `fields`; `saved` sets savedAtIso. */
function draftResponse(attemptNumber, fields = {}, { saved = false } = {}) {
  return {
    id: ulidId('HIS', 60 + attemptNumber),
    attemptNumber,
    status: 'draft',
    notes: null,
    correctiveAction: null,
    expectedImprovement: null,
    coachingDeliveredDate: null,
    supportingNotes: null,
    careNavigatorResponse: null,
    ...fields,
    savedAtIso: saved ? '2026-10-07T17:00:00.000Z' : null,
    submittedAtIso: null,
    submittedByUserId: null,
  };
}

/** A submitted coaching attempt the QA Lead returned with `reason` on `endedAtIso`. */
function returnedAttempt(attemptNumber, notes, reason, endedAtIso) {
  return {
    id: ulidId('HIS', 40 + attemptNumber),
    attemptNumber,
    status: 'submitted',
    notes,
    correctiveAction: TEXT.coachingCorrective,
    expectedImprovement: null,
    coachingDeliveredDate: '2026-10-05',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: TEXT.careNavigatorResponse },
    savedAtIso: endedAtIso,
    submittedAtIso: endedAtIso,
    submittedByUserId: PEOPLE.ops_personnel.id,
    endedKind: 'returned_to_operations',
    endedReason: reason,
    endedByUserId: PEOPLE.qa_lead.id,
    endedAtIso,
  };
}

/**
 * An `assigned_ops` record read by its assigned Operational Personnel user, who may save and submit coaching.
 * Content: L1 rated 1, L2 rated 2, L3 rated 4, flag RF-04 (Missed follow-up booking); the QA Lead's
 * assignment carries TEXT.instructions.
 */
function coachingRecord({ coachingResponse, coachingHistory = [] } = {}) {
  return withOperations({
    content: scoredContent({
      results: {
        L1: result(1, { comment: 'Skipped the caller verification.' }),
        L2: result(2, { comment: TEXT.l2Comment }),
        L3: result(4),
      },
      flags: { 'RF-04': selectedFlag('RF-04') },
    }),
    coachingResponse: coachingResponse ?? draftResponse(coachingHistory.length + 1),
    coachingHistory,
    allowedActions: [entry('saveCoachingDraft'), entry('submitCoaching')],
  });
}

/** The revision of attempt 3 after attempts 1 and 2 were returned; the draft holds attempt 2's copied fields. */
function revisionRecord() {
  const first = returnedAttempt(1, TEXT.priorCoachingNotes, TEXT.priorCoachingReturnReason, '2026-10-06T17:00:00.000Z');
  const second = returnedAttempt(2, TEXT.coachingNotes, SECOND_RETURN_REASON, '2026-10-07T17:00:00.000Z');
  const copied = {
    notes: second.notes,
    correctiveAction: second.correctiveAction,
    expectedImprovement: second.expectedImprovement,
    coachingDeliveredDate: second.coachingDeliveredDate,
    supportingNotes: second.supportingNotes,
    careNavigatorResponse: second.careNavigatorResponse,
  };
  return coachingRecord({ coachingResponse: draftResponse(3, copied), coachingHistory: [first, second] });
}

/** The committed action: the record as its reader gets it back. */
function committed(record, changes) {
  return () => reply(200, { data: { ...record, version: 8, ...changes }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } });
}

afterEach(() => {
  closeScoringForm();
});

async function open(record) {
  const page = await openScoringForm({
    role: 'ops_personnel',
    hash: HASH,
    records: [record],
    actionResponders: {
      saveCoachingDraft: [committed(record, { coachingResponse: { ...record.coachingResponse, savedAtIso: '2026-10-08T16:00:00.000Z' } })],
      submitCoaching: [committed(record, { status: 'coaching_delivered', allowedActions: [], activeAttempt: null })],
    },
  });
  await settle(40);
  return page;
}

function coachingPanel() {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name: /^Coaching for / });
  const panel = heading?.closest('[data-shortcut-region]') ?? null;
  expect(panel, 'the coaching panel').not.toBeNull();
  return panel;
}

const textbox = (name) => within(coachingPanel()).getByRole('textbox', { name });
const field = Object.freeze({
  notes: () => textbox(/^Coaching notes/i),
  correctiveAction: () => textbox(/^Corrective action/i),
  expectedImprovement: () => textbox(/^Expected improvement/i),
  supportingNotes: () => textbox(/^Supporting notes/i),
  responseComment: () => {
    const all = within(coachingPanel()).getAllByRole('textbox', { name: /comment/i });
    expect(all, 'one Care Navigator response comment').toHaveLength(1);
    return all[0];
  },
  deliveredOn: () => within(coachingPanel()).getByLabelText(/^Coaching delivered on/i),
  response: () => within(coachingPanel()).getByRole('radiogroup', { name: /^Care Navigator response/i }),
});

/** The first form control of the coaching form (the panel's first Textarea). */
function firstFormControl() {
  return coachingPanel().querySelector('textarea');
}

/** The innermost element of the panel whose own text is exactly `text`. */
function titleElement(text) {
  return [...coachingPanel().querySelectorAll('*')].find((el) => squash(el.textContent) === squash(text) && [...el.children].every((c) => squash(c.textContent) !== squash(text))) ?? null;
}

/** The Coach on block: the largest ancestor of its title that holds a definition list and no form control. */
function coachOnBlock() {
  const title = titleElement('Coach on');
  expect(title, 'the "Coach on" title').not.toBeNull();
  let block = null;
  for (let el = title; el && el !== coachingPanel(); el = el.parentElement) {
    if (el.querySelector(FORM_CONTROLS)) break;
    if (el.querySelector('dl')) block = el;
  }
  expect(block, 'the Coach on definition list').not.toBeNull();
  return block;
}

/** The innermost element of the panel whose text holds `text` (whitespace ignored). */
function innermostWith(text, root = coachingPanel()) {
  const hits = [...root.querySelectorAll('*')].filter((el) => squash(el.textContent).includes(squash(text)));
  return hits.find((el) => ![...el.children].some((c) => squash(c.textContent).includes(squash(text)))) ?? null;
}

// The long coaching texts go in as one paste, not key by key: typed per key they take about 10 s per case, past the
// 30 s limit on a loaded machine, and a timed-out case leaves the next ones without a page.
async function typeInto(user, control, text) {
  await user.clear(control);
  await user.click(control);
  await user.paste(text);
  await settle(10);
}

async function fillEveryInput(user) {
  await typeInto(user, field.notes(), TYPED.notes);
  await typeInto(user, field.correctiveAction(), TYPED.correctiveAction);
  await typeInto(user, field.expectedImprovement(), TYPED.expectedImprovement);
  fireEvent.change(field.deliveredOn(), { target: { value: '2026-10-07' } });
  await settle(10);
  await typeInto(user, field.supportingNotes(), TYPED.supportingNotes);
  await user.click(within(field.response()).getByRole('radio', { name: COACHING_RESPONSE_KIND_LABELS.disagreed }));
  await settle(10);
  await typeInto(user, field.responseComment(), TYPED.responseComment);
}

const EXPECTED_BODY = Object.freeze({
  baseVersion: 7,
  notes: TYPED.notes,
  correctiveAction: TYPED.correctiveAction,
  expectedImprovement: TYPED.expectedImprovement,
  coachingDeliveredDate: '2026-10-07',
  supportingNotes: TYPED.supportingNotes,
  careNavigatorResponse: { kind: 'disagreed', comment: TYPED.responseComment },
});

// ---------------------------------------------------------------------------

describe('the coaching panel inputs', () => {
  // @spec UI-PAGE-PANEL-025, UI-DS-FORM-007, UI-DS-A11Y-002
  it('offers notes, corrective action, expected improvement, a delivered-on DateInput, supporting notes and the Care Navigator response with a comment', async () => {
    await open(coachingRecord());

    for (const name of ['notes', 'correctiveAction', 'expectedImprovement', 'supportingNotes', 'responseComment']) {
      expect(field[name]().tagName, `${name} is a Textarea`).toBe('TEXTAREA');
    }

    const date = field.deliveredOn();
    expect(date.tagName).toBe('INPUT');
    expect(date).toHaveAttribute('type', 'date');
    expect(date).toHaveAttribute('data-slot', 'date-input');

    const group = field.response();
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    const [acknowledged, disagreed, notCaptured] = ['acknowledged', 'disagreed', 'not_captured'].map((kind) =>
      within(group).getByRole('radio', { name: COACHING_RESPONSE_KIND_LABELS[kind] }),
    );
    expect(precedes(acknowledged, disagreed) && precedes(disagreed, notCaptured), 'Acknowledged, Disagreed, Not captured in order').toBe(true);
    expect(within(coachingPanel()).queryByRole('combobox', { name: /Care Navigator response/i })).toBeNull();
    expect(coachingPanel().querySelector('select')).toBeNull();
  });

  // @spec UI-PAGE-PANEL-025
  it('sends every input with Save coaching draft, and no breach object', async () => {
    const page = await open(coachingRecord());
    await fillEveryInput(page.user);

    await page.user.click(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.saveCoachingDraft }));
    await settle(40);
    const saved = page.fake.requestsTo('POST', SAVE_PATH);
    expect(saved).toHaveLength(1);
    expect(saved[0].body).toMatchObject(EXPECTED_BODY);
    expect(saved[0].body).not.toHaveProperty('breach');
  });

  // @spec UI-PAGE-PANEL-025
  it('sends every input with Submit coaching', async () => {
    const page = await open(coachingRecord());
    await fillEveryInput(page.user);

    await page.user.click(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.submitCoaching }));
    await settle(40);
    const sent = page.fake.requestsTo('POST', SUBMIT_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject(EXPECTED_BODY);
  });

  // @spec UI-PAGE-PANEL-025
  it('starts from the saved draft of the coaching response (decision G135)', async () => {
    const saved = draftResponse(
      1,
      {
        notes: TYPED.notes,
        correctiveAction: TYPED.correctiveAction,
        expectedImprovement: TYPED.expectedImprovement,
        coachingDeliveredDate: '2026-10-06',
        supportingNotes: TYPED.supportingNotes,
        careNavigatorResponse: { kind: 'not_captured', comment: TYPED.responseComment },
      },
      { saved: true },
    );
    await open(coachingRecord({ coachingResponse: saved }));

    expect(field.notes()).toHaveValue(TYPED.notes);
    expect(field.correctiveAction()).toHaveValue(TYPED.correctiveAction);
    expect(field.expectedImprovement()).toHaveValue(TYPED.expectedImprovement);
    expect(field.deliveredOn()).toHaveValue('2026-10-06');
    expect(field.supportingNotes()).toHaveValue(TYPED.supportingNotes);
    expect(within(field.response()).getByRole('radio', { name: COACHING_RESPONSE_KIND_LABELS.not_captured })).toHaveAttribute('aria-checked', 'true');
    expect(field.responseComment()).toHaveValue(TYPED.responseComment);
  });

  // @spec UI-PAGE-PANEL-025, EVAL-COACH-016
  it('starts a revision from the fields the server copied from the returned attempt', async () => {
    await open(revisionRecord());

    expect(field.notes()).toHaveValue(TEXT.coachingNotes);
    expect(field.correctiveAction()).toHaveValue(TEXT.coachingCorrective);
    expect(field.deliveredOn()).toHaveValue('2026-10-05');
    expect(within(field.response()).getByRole('radio', { name: COACHING_RESPONSE_KIND_LABELS.acknowledged })).toHaveAttribute('aria-checked', 'true');
    expect(field.responseComment()).toHaveValue(TEXT.careNavigatorResponse);
  });
});

describe('the Coach on list', () => {
  // @spec UI-PAGE-PANEL-028, EVAL-COACH-020, UI-DS-PAGE-007
  it('shows the QA Lead instructions, the rubrics rated 1 or 2 and the flags above the form, as definition-list text', async () => {
    await open(coachingRecord());
    const block = coachOnBlock();
    const text = squash(block.textContent);

    expect(text).toContain(squash(TEXT.instructions));
    expect(text).toContain(squash('Greeting and verification'));
    expect(text).toContain(squash('Needs assessment'));
    expect(text).not.toContain(squash('Closing summary'));
    expect(text).toContain(squash('Missed follow-up booking'));

    expect(precedes(block, firstFormControl()), 'the list sits above the form').toBe(true);

    // Read-only values are definition-list text, never a form control.
    expect(block.querySelectorAll(FORM_CONTROLS)).toHaveLength(0);
    const instructions = [...block.querySelectorAll('dd')].find((dd) => squash(dd.textContent).includes(squash(TEXT.instructions)));
    expect(instructions, 'the instructions in a dd').toBeDefined();
    const controls = [...coachingPanel().querySelectorAll('input, textarea')];
    expect(controls.some((c) => squash(c.value) === squash(TEXT.instructions))).toBe(false);
  });

  // @spec EVAL-COACH-020, UI-PAGE-PANEL-028, UI-DS-PAGE-007
  it('lists every earlier coaching attempt with its return reason (decision G137)', async () => {
    await open(revisionRecord());
    const block = coachOnBlock();
    const text = squash(block.textContent);

    expect(text).toContain(squash(TEXT.instructions));
    expect(text).toContain(squash('Attempt 1'));
    expect(text).toContain(squash(TEXT.priorCoachingReturnReason));
    expect(text).toContain(squash('Attempt 2'));
    expect(text).toContain(squash(SECOND_RETURN_REASON));
    expect(block.querySelectorAll(FORM_CONTROLS)).toHaveLength(0);
    for (const reason of [TEXT.priorCoachingReturnReason, SECOND_RETURN_REASON]) {
      const holder = innermostWith(reason, block);
      expect(holder?.closest('dd, dl'), `${reason} is definition-list text`).not.toBeNull();
    }
  });

  // @spec EVAL-COACH-020
  it('lists no earlier attempt on a first coaching attempt', async () => {
    await open(coachingRecord());
    expect(squash(coachOnBlock().textContent)).not.toMatch(/Attempt\d/);
  });
});

describe('Revising attempt', () => {
  // @spec UI-PAGE-PANEL-029, EVAL-COACH-016
  it('shows "Revising attempt {n}" and the latest return reason above the form while the latest attempt was returned', async () => {
    await open(revisionRecord());

    const note = innermostWith('Revising attempt 2');
    expect(note, '"Revising attempt 2"').not.toBeNull();
    expect(innermostWith('Revising attempt 1')).toBeNull();

    // The reason sits with the note, outside the Coach on list and the form.
    let holder = note;
    while (holder && holder !== coachingPanel() && !squash(holder.textContent).includes(squash(SECOND_RETURN_REASON))) holder = holder.parentElement;
    expect(holder, 'the return reason beside the note').not.toBe(coachingPanel());
    expect(holder.querySelector(FORM_CONTROLS)).toBeNull();
    expect(precedes(holder, firstFormControl()), 'the note and reason sit above the form').toBe(true);
  });

  // @spec UI-PAGE-PANEL-029, EVAL-COACH-016
  it('shows no revising note on a first coaching attempt', async () => {
    await open(coachingRecord({ coachingResponse: draftResponse(1, { notes: TYPED.notes }, { saved: true }) }));
    expect(squash(coachingPanel().textContent)).not.toContain(squash('Revising attempt'));
  });
});

describe('the response comment, cleared fields and the delivered-on requirement', () => {
  const unmetItems = () => [...(coachingPanel().querySelector('[data-slot="unmet-requirements"]')?.querySelectorAll('li') ?? [])].map((li) => squash(li.textContent));
  const hintOf = (control) => (control.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '');
  const FULL_DRAFT = Object.freeze({
    notes: TYPED.notes,
    correctiveAction: TYPED.correctiveAction,
    expectedImprovement: TYPED.expectedImprovement,
    coachingDeliveredDate: '2026-10-06',
    supportingNotes: TYPED.supportingNotes,
  });

  // @spec UI-PAGE-PANEL-042
  it('keeps the response comment disabled with the hint "Choose a Care Navigator response first" until a response kind is chosen', async () => {
    const page = await open(coachingRecord());

    expect(field.responseComment()).toBeDisabled();
    expect(hintOf(field.responseComment())).toContain('Choose a Care Navigator response first');

    await page.user.click(within(field.response()).getByRole('radio', { name: COACHING_RESPONSE_KIND_LABELS.acknowledged }));
    await settle(10);
    expect(field.responseComment()).toBeEnabled();
    expect(hintOf(field.responseComment())).not.toContain('Choose a Care Navigator response first');
    expect(squash(coachingPanel().textContent)).not.toContain(squash('Choose a Care Navigator response first'));
  });

  // @spec UI-PAGE-PANEL-043
  it('sends every coaching field with Save coaching draft, a cleared text as an empty string and a cleared date and no response as null', async () => {
    const page = await open(coachingRecord({ coachingResponse: draftResponse(1, FULL_DRAFT, { saved: true }) }));
    for (const name of ['notes', 'correctiveAction', 'expectedImprovement', 'supportingNotes']) await page.user.clear(field[name]());
    fireEvent.change(field.deliveredOn(), { target: { value: '' } });
    await settle(10);

    await page.user.click(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.saveCoachingDraft }));
    await settle(40);
    const saved = page.fake.requestsTo('POST', SAVE_PATH);
    expect(saved).toHaveLength(1);
    // Every coaching key present with its value; the active-time field (EVAL-ACTIVE) rides beside them.
    expect(saved[0].body).toMatchObject({
      baseVersion: 7,
      notes: '',
      correctiveAction: '',
      expectedImprovement: '',
      coachingDeliveredDate: null,
      supportingNotes: '',
      careNavigatorResponse: null,
    });
  });

  // @spec UI-PAGE-PANEL-043
  it('sends every coaching field with Submit coaching, a cleared optional text as an empty string and no response as null', async () => {
    const page = await open(coachingRecord({ coachingResponse: draftResponse(1, FULL_DRAFT, { saved: true }) }));
    await page.user.clear(field.expectedImprovement());
    await page.user.clear(field.supportingNotes());
    await settle(10);

    await page.user.click(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.submitCoaching }));
    await settle(40);
    const sent = page.fake.requestsTo('POST', SUBMIT_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({
      baseVersion: 7,
      notes: TYPED.notes,
      correctiveAction: TYPED.correctiveAction,
      expectedImprovement: '',
      coachingDeliveredDate: '2026-10-06',
      supportingNotes: '',
      careNavigatorResponse: null,
    });
  });

  // @spec UI-PAGE-PANEL-043
  it.each([
    ['Save coaching draft', 'saveCoachingDraft'],
    ['Submit coaching', 'submitCoaching'],
  ])('sends an emptied Care Navigator response comment as an empty string with %s', async (_name, action) => {
    const saved = draftResponse(1, { ...FULL_DRAFT, careNavigatorResponse: { kind: 'disagreed', comment: TYPED.responseComment } }, { saved: true });
    const page = await open(coachingRecord({ coachingResponse: saved }));
    expect(field.responseComment()).toHaveValue(TYPED.responseComment);
    await page.user.clear(field.responseComment());
    await settle(10);

    await page.user.click(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS[action] }));
    await settle(40);
    const sent = page.fake.requestsTo('POST', action === 'saveCoachingDraft' ? SAVE_PATH : SUBMIT_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.careNavigatorResponse).toEqual({ kind: 'disagreed', comment: '' });
  });

  // @spec UI-PAGE-PANEL-044
  it('lists "Coaching delivered on:Choose the date the coaching was delivered." among the unmet requirements of Submit coaching while the date is empty', async () => {
    const page = await open(coachingRecord({ coachingResponse: draftResponse(1, FULL_DRAFT, { saved: true }) }));
    expect(unmetItems()).not.toContain(squash('Coaching delivered on: Choose the date the coaching was delivered.'));

    fireEvent.change(field.deliveredOn(), { target: { value: '' } });
    await settle(10);
    expect(unmetItems()).toContain(squash('Coaching delivered on: Choose the date the coaching was delivered.'));

    await page.user.click(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.submitCoaching }));
    await settle(40);
    expect(page.fake.requestsTo('POST', SUBMIT_PATH)).toHaveLength(0);
  });
});
