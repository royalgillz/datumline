// Tests for the "Why is it returned?" group of the review decision panel
// (build slice 5, sub-slice 5b, area A2): src/evaluation/ReturnReasonGroup.jsx
// on its own, and the group inside the review panel
// (src/evaluation/panels/ReviewPanel.jsx) on the evaluation page of a
// submitted evaluation read by its QA Lead.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels items 3, 6 and 7 and the Review row; Return reason codes; Results,
// Errors, and Conflicts), the evaluation-workflow design (`returnForRework`
// input `returnReasonCodes: [{ code, target }]`, 1 to 20 entries, `target`
// null or one of the request's `reworkTargets[]`; the read's
// `returnReasonOptions: [{ code, label }]`), decision G107 (the multi-select
// Combobox) and G121 (effect summary) in docs/research/slice5/decisions-5.md,
// and the 5b A2 plan notes in docs/research/slice5/slice5-plan.json.
//
// Module contract under test (plan notes of 5b A2; the shapes of `targets`,
// `value` and `errors` are fixed here):
//   ReturnReasonGroup({ targets, options, value, onChange, errors })
//     targets  the chosen rework targets in the targets' order, as
//              [{ path, label }]: `path` is the rework target value the
//              request sends in `reworkTargets[]` (a rubric code or a header
//              path) and `label` the row label ("L3 Closing summary", or the
//              header field label).
//     options  the record's `returnReasonOptions` [{ code, label }], in list
//              order. Labels come from here, never from master data.
//     value    the chosen entries [{ code, target }] in the send order of
//              UI-PAGE-REASON-003 (`target` null for the "Whole evaluation"
//              row, else the target's `path`).
//     onChange (nextEntries) => void, the whole next list, always in that
//              send order.
//     errors   field messages keyed by the server's paths
//              `returnReasonCodes.{i}.code` and `returnReasonCodes.{i}.target`,
//              `i` indexing `value`.
//
// DOM contract (with the A1 ReviewPanel tests):
//   - the group is a `role="group"` element (a fieldset or equivalent) named
//     "Why is it returned?";
//   - each row is a UI-DS Field holding a multiple-mode Combobox (G107) whose
//     accessible name is the row label; a row message is linked to that
//     control by aria-describedby (UI-DS-FORM-005);
//   - the review panel is the element with UI-NAV's `data-shortcut-region`
//     marker holding the h2 "Review decision"; its action cards are radios
//     labelled from ACTION_LABELS; the Return for rework inputs are the
//     Textarea "Reason", the multiple-mode Combobox "Rework targets" and
//     this group; the primary button is named "Return for rework" and the
//     unmet requirements are listed in the panel while it is disabled;
//   - the effect summary is the panel text beginning "Returns {ID} to".
//
// The page tests run the real App through openScoringForm
// (tests/unit/helpers/scoring-fixtures.js): fake timers at START_ISO, the
// record read answered from `server.records`, record actions taken from
// `server.actionQueues` (an unscripted action hangs, so its request can be
// read). The open QA Lead Review attempt is on track at START_ISO, so no
// breach documentation is involved.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import '../helpers/primitives-part1.jsx';

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { evaluationRequestSchemas } from '../../../src/domain/schemas/evaluation.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { ReturnReasonGroup } from '../../../src/evaluation/ReturnReasonGroup.jsx';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply } from '../../helpers/server/boot-fake-api.js';
import { EVAL_ID, precedes, squash, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const GROUP = 'Why is it returned?';
const WHOLE = 'Whole evaluation';
const RETURN = ACTION_LABELS.returnForRework;
const CLOSE = ACTION_LABELS.closeNotEscalated;
const REASON = 'The L3 rating needs the evidence timestamp from the call.';
const NO_OPTIONS = /^No return reasons are available for (Haven|HAVEN)\. An Administrator must add one before work can be returned\.$/;

// The program's Active return reasons in list order: DEFAULT_RETURN_REASONS of
// tests/helpers/server/eval-review-server.js, copied (that helper is node-only).
const RETURN_REASONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'rating_too_low', label: 'Rating too low' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
  Object.freeze({ code: 'flag_wrong_or_missing', label: 'Wrong or missing flag' }),
  Object.freeze({ code: 'na_misapplied', label: 'N/A misapplied' }),
  Object.freeze({ code: 'rubric_ambiguous', label: 'Rubric ambiguous' }),
  Object.freeze({ code: 'encounter_details_wrong', label: 'Encounter details wrong' }),
]);
const LABELS = RETURN_REASONS.map((r) => r.label);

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

const REVIEW_ACTIONS = Object.freeze([
  entry('closeNotEscalated', { comment: true }, 10),
  entry('returnForRework', { reason: true, returnReasonCodes: true }, 10),
  entry('assignToOperations', { instructions: true }),
]);

/** The submitted evaluation as its QA Lead reads it: the three review actions and the return reasons. */
function reviewRecord(overrides = {}) {
  return submittedForReview({ allowedActions: REVIEW_ACTIONS, returnReasonOptions: RETURN_REASONS.map((r) => ({ ...r })), ...overrides });
}

function failure(status, code, message, { fields = {}, details = {}, requestId = `req-${code.toLowerCase().replace(/_/g, '-')}` } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId, ...details } } });
}

function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isDisabled = (button) => button.disabled || button.getAttribute('aria-disabled') === 'true';
const triggersIn = (root) => within(root).queryAllByRole('combobox').filter((el) => el.tagName === 'BUTTON');

// ---------------------------------------------------------------------------
// The component on its own

/** Renders the group controlled by local state; `onChange` is spied. */
function renderGroup({ targets, value = [], errors = {}, options = RETURN_REASONS } = {}) {
  const onChange = vi.fn();
  function Host() {
    const [entries, setEntries] = useState(value);
    return (
      <ReturnReasonGroup
        targets={targets}
        options={options}
        value={entries}
        errors={errors}
        onChange={(next) => {
          onChange(next);
          setEntries(next);
        }}
      />
    );
  }
  render(<Host />);
  return { onChange, user: userEvent.setup(), group: screen.getByRole('group', { name: GROUP }) };
}

/** Opens `control`'s list when closed, chooses `optionName`, and closes the list again. */
async function choose(user, control, optionName) {
  if (!screen.queryByRole('listbox')) await user.click(control);
  await user.click(screen.getByRole('option', { name: optionName }));
  if (screen.queryByRole('listbox')) await user.keyboard('{Escape}');
}

const L3 = Object.freeze({ path: 'L3', label: 'L3 Closing summary' });
const L1 = Object.freeze({ path: 'L1', label: 'L1 Greeting and verification' });
const ENCOUNTER = Object.freeze({ path: 'content.encounterLocal', label: 'Encounter date and time' });

describe('ReturnReasonGroup', () => {
  // @spec UI-PAGE-REASON-001
  it('shows the "Whole evaluation" row first, then one row per rework target in the targets\' order, labelled with its label', () => {
    const { group } = renderGroup({ targets: [ENCOUNTER, L3, L1] });
    const names = [WHOLE, ENCOUNTER.label, L3.label, L1.label];
    const rows = names.map((name) => within(group).getByRole('combobox', { name }));
    expect(triggersIn(group)).toHaveLength(names.length);
    for (let i = 1; i < rows.length; i += 1) expect(precedes(rows[i - 1], rows[i]), `${names[i - 1]} before ${names[i]}`).toBe(true);
  });

  // @spec UI-PAGE-REASON-001
  it('shows only the "Whole evaluation" row while no rework target is chosen', () => {
    const { group } = renderGroup({ targets: [] });
    expect(triggersIn(group)).toHaveLength(1);
    expect(within(group).getByRole('combobox', { name: WHOLE })).toBeInTheDocument();
  });

  // @spec UI-PAGE-REASON-002
  it('offers in every row a multi-select of the returnReasonOptions labels, in list order', async () => {
    const { group, user } = renderGroup({ targets: [L3] });
    for (const name of [WHOLE, L3.label]) {
      await user.click(within(group).getByRole('combobox', { name }));
      const list = await screen.findByRole('listbox');
      expect(list).toHaveAttribute('aria-multiselectable', 'true');
      expect(within(list).getAllByRole('option').map((o) => o.textContent.trim())).toEqual(LABELS);
      await user.keyboard('{Escape}');
    }
  });

  // @spec UI-PAGE-REASON-003
  it('hands onChange the entries in send order: whole-evaluation entries, then each target row in the targets\' order, each row in option order', async () => {
    const { group, onChange, user } = renderGroup({ targets: [L3, ENCOUNTER] });
    // Chosen out of order on purpose: rows interleaved, options against list order.
    await choose(user, within(group).getByRole('combobox', { name: L3.label }), 'Evidence missing');
    await choose(user, within(group).getByRole('combobox', { name: ENCOUNTER.label }), 'Encounter details wrong');
    await choose(user, within(group).getByRole('combobox', { name: WHOLE }), 'N/A misapplied');
    await choose(user, within(group).getByRole('combobox', { name: L3.label }), 'Rating too high');
    await choose(user, within(group).getByRole('combobox', { name: WHOLE }), 'Rating too low');
    expect(onChange.mock.calls.at(-1)[0]).toEqual([
      { code: 'rating_too_low', target: null },
      { code: 'na_misapplied', target: null },
      { code: 'rating_too_high', target: 'L3' },
      { code: 'evidence_missing', target: 'L3' },
      { code: 'encounter_details_wrong', target: 'content.encounterLocal' },
    ]);
  });

  // @spec UI-PAGE-REASON-007
  it('shows a returnReasonCodes.{i} message at the row that produced entry i of the send order', () => {
    const value = [
      { code: 'evidence_missing', target: null },
      { code: 'rating_too_high', target: 'L3' },
      { code: 'rating_too_low', target: 'L1' },
    ];
    const atL1 = 'Choose an active return reason of this program.';
    const atL3 = 'Choose a target from the rework targets, or none.';
    const { group } = renderGroup({
      targets: [L3, L1],
      value,
      errors: { 'returnReasonCodes.2.code': atL1, 'returnReasonCodes.1.target': atL3 },
    });
    const whole = within(group).getByRole('combobox', { name: WHOLE });
    const l3 = within(group).getByRole('combobox', { name: L3.label });
    const l1 = within(group).getByRole('combobox', { name: L1.label });
    expect(describedText(l1)).toContain(atL1);
    expect(l1).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(l3)).toContain(atL3);
    expect(describedText(l3)).not.toContain(atL1);
    expect(describedText(l1)).not.toContain(atL3);
    expect(describedText(whole)).not.toContain(atL1);
    expect(describedText(whole)).not.toContain(atL3);
  });
});

// ---------------------------------------------------------------------------
// The group in the review panel on the evaluation page

let app = null;

afterEach(() => {
  if (app) closeScoringForm();
  app = null;
});

async function openReview(record = reviewRecord(), queue = {}) {
  app = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(20);
}

function reviewPanel() {
  const heading = screen.getByRole('heading', { name: 'Review decision' });
  const root = heading.closest('[data-shortcut-region]');
  expect(root, 'the review panel root').not.toBeNull();
  return root;
}

async function chooseAction(label) {
  await click(within(reviewPanel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(label)}`) }));
}

async function typeReason(text = REASON) {
  const box = within(reviewPanel()).getByRole('textbox', { name: /^Reason/ });
  await act(async () => {
    fireEvent.change(box, { target: { value: text } });
  });
  await settle(10);
}

const targetsControl = () => within(reviewPanel()).getByRole('combobox', { name: /rework targets/i });
const reasonGroup = () => within(reviewPanel()).queryByRole('group', { name: GROUP });
const rowControl = (name) => within(reasonGroup()).getByRole('combobox', { name });
const primaryButton = () => within(reviewPanel()).getByRole('button', { name: RETURN });
const sends = () => app.actions(EVAL_ID, 'returnForRework');

/** Opens `control`'s list when closed, chooses `optionName`, and closes the list again. */
async function pick(control, optionName) {
  if (!screen.queryByRole('listbox')) await click(control);
  await click(screen.getByRole('option', { name: optionName }));
  if (screen.queryByRole('listbox')) {
    await app.user.keyboard('{Escape}');
    await settle(10);
  }
}

/** Chooses the rubric target `code` in the Rework targets control and returns its row name pattern. */
async function addRubricTarget(code) {
  await pick(targetsControl(), new RegExp(`^${code}\\b`));
  return new RegExp(`^${code}\\b`);
}

/** Return for rework chosen, the reason typed. */
async function startReturn(record) {
  await openReview(record);
  await chooseAction(RETURN);
  await typeReason();
}

/** The innermost panel element whose text begins "Returns {ID} to". */
function effectSummary() {
  const start = squash(`Returns ${EVAL_ID} to`);
  const hits = [...reviewPanel().querySelectorAll('*')].filter((el) => squash(el.textContent).startsWith(start));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

describe('"Why is it returned?" in the review panel', () => {
  // @spec UI-PAGE-REASON-001
  it('shows the group under the rework targets only while Return for rework is the chosen action', async () => {
    await openReview();
    await chooseAction(CLOSE);
    expect(reasonGroup()).toBeNull();

    await chooseAction(RETURN);
    const group = reasonGroup();
    expect(group).not.toBeNull();
    expect(precedes(targetsControl(), group)).toBe(true);
    expect(triggersIn(group)).toHaveLength(1);
    expect(within(group).getByRole('combobox', { name: WHOLE })).toBeInTheDocument();

    await chooseAction(CLOSE);
    expect(reasonGroup()).toBeNull();
  });

  // @spec UI-PAGE-REASON-001
  it('adds one row per chosen rework target after "Whole evaluation", labelled with the rubric code and name or the header field label', async () => {
    await startReturn();
    await addRubricTarget('L3');

    // A header field target: the Rework targets option that is not a rubric code.
    await click(targetsControl());
    const header = within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .find((o) => !/^L\d+\b/.test(o.textContent.trim()));
    expect(header, 'a header field among the rework targets').toBeTruthy();
    const headerLabel = header.textContent.trim();
    await click(header);
    if (screen.queryByRole('listbox')) await app.user.keyboard('{Escape}');
    await settle(10);

    const group = reasonGroup();
    const whole = within(group).getByRole('combobox', { name: WHOLE });
    const l3 = within(group).getByRole('combobox', { name: /^L3\b.*Closing summary/ });
    const headerRow = within(group).getByRole('combobox', { name: headerLabel });
    expect(triggersIn(group)).toHaveLength(3);
    expect(precedes(whole, l3)).toBe(true);
    expect(precedes(whole, headerRow)).toBe(true);
  });

  // @spec UI-PAGE-REASON-002
  it('offers in each row the record\'s returnReasonOptions labels in list order, with the same multi-select control as the rework targets', async () => {
    await startReturn();
    await addRubricTarget('L3');
    const targetSlot = targetsControl().getAttribute('data-slot');

    for (const name of [WHOLE, /^L3\b/]) {
      const control = rowControl(name);
      expect(control.getAttribute('data-slot')).toBe(targetSlot);
      await click(control);
      const list = screen.getByRole('listbox');
      expect(list).toHaveAttribute('aria-multiselectable', 'true');
      expect(within(list).getAllByRole('option').map((o) => o.textContent.trim())).toEqual(LABELS);
      await app.user.keyboard('{Escape}');
      await settle(10);
    }
  });

  // @spec UI-PAGE-REASON-001, UI-PAGE-REASON-003
  it('sends returnReasonCodes with null targets first, then each target row in the targets\' order, each row in option order', async () => {
    await startReturn();
    await addRubricTarget('L3');
    await addRubricTarget('L1');
    // Chosen out of order on purpose.
    await pick(rowControl(/^L1\b/), 'Rating too low');
    await pick(rowControl(/^L3\b/), 'Evidence missing');
    await pick(rowControl(WHOLE), 'Rubric ambiguous');
    await pick(rowControl(/^L3\b/), 'Rating too high');
    await pick(rowControl(WHOLE), 'Wrong or missing flag');

    await click(primaryButton());
    expect(sends()).toHaveLength(1);
    const body = sends()[0].body;
    expect(body.reason).toBe(REASON);
    expect(body.reworkTargets).toHaveLength(2);
    const pathOf = (code) => body.reworkTargets.find((t) => new RegExp(`(^|\\.)${code}($|\\.)`).test(t));
    expect(pathOf('L3')).toBeTruthy();
    expect(pathOf('L1')).toBeTruthy();

    const rows = { [pathOf('L3')]: ['rating_too_high', 'evidence_missing'], [pathOf('L1')]: ['rating_too_low'] };
    const expected = [
      { code: 'flag_wrong_or_missing', target: null },
      { code: 'rubric_ambiguous', target: null },
      ...body.reworkTargets.flatMap((path) => rows[path].map((code) => ({ code, target: path }))),
    ];
    expect(body.returnReasonCodes).toEqual(expected);

    // The rows on screen follow the same targets' order.
    const first = rowControl(new RegExp(`^${body.reworkTargets[0] === pathOf('L3') ? 'L3' : 'L1'}\\b`));
    const second = rowControl(new RegExp(`^${body.reworkTargets[0] === pathOf('L3') ? 'L1' : 'L3'}\\b`));
    expect(precedes(rowControl(WHOLE), first)).toBe(true);
    expect(precedes(first, second)).toBe(true);
  });

  // @spec UI-PAGE-REASON-004
  it('removes a deselected target\'s row and its chosen codes without a confirmation', async () => {
    await startReturn();
    await addRubricTarget('L3');
    await addRubricTarget('L1');
    await pick(rowControl(WHOLE), 'Evidence missing');
    await pick(rowControl(/^L3\b/), 'Rating too high');
    await pick(rowControl(/^L1\b/), 'Rating too low');

    await click(within(reviewPanel()).getByRole('button', { name: /^Remove L3\b/ }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(reasonGroup()).queryByRole('combobox', { name: /^L3\b/ })).toBeNull();
    expect(triggersIn(reasonGroup())).toHaveLength(2);

    // Choosing L3 again brings back an empty row: its codes went with the row.
    await addRubricTarget('L3');
    expect(rowControl(/^L3\b/)).toBeInTheDocument();
    await click(primaryButton());
    expect(sends()).toHaveLength(1);
    const body = sends()[0].body;
    const l1Path = body.reworkTargets.find((t) => /(^|\.)L1($|\.)/.test(t));
    expect(body.returnReasonCodes).toEqual([
      { code: 'evidence_missing', target: null },
      { code: 'rating_too_low', target: l1Path },
    ]);
  });

  // @spec UI-PAGE-REASON-005
  it('keeps the primary button disabled and lists the missing return reason among the unmet requirements while no code is chosen', async () => {
    await startReturn();
    await addRubricTarget('L3');
    const missing = validate(evaluationRequestSchemas.returnForRework, {
      baseVersion: 7,
      reason: REASON,
      returnReasonCodes: [],
      reworkTargets: ['L3'],
    }).fields.returnReasonCodes;
    expect(missing).toBeTruthy();

    const unmetLines = () =>
      [...(reviewPanel().querySelector('[data-slot="unmet-requirements"]')?.querySelectorAll('li') ?? [])].map((li) => squash(li.textContent));
    const line = squash(`Why is it returned?: ${missing}`);

    expect(isDisabled(primaryButton())).toBe(true);
    expect(unmetLines(), 'the unmet requirements list names the group').toContain(line);
    await click(primaryButton());
    expect(sends()).toHaveLength(0);

    // A code in any row, here a target row, meets the requirement.
    await pick(rowControl(/^L3\b/), 'Rating too high');
    expect(isDisabled(primaryButton())).toBe(false);
    expect(unmetLines()).not.toContain(line);
    expect(squash(reviewPanel().textContent)).not.toContain(squash(missing));
  });

  // @spec UI-PAGE-REASON-006
  it.each([
    ['empty', (record) => record],
    [
      'absent',
      (record) => {
        delete record.returnReasonOptions;
        return record;
      },
    ],
  ])('shows the no-reasons message and keeps Return for rework disabled when returnReasonOptions is %s', async (_kind, shape) => {
    await startReturn(shape(reviewRecord({ returnReasonOptions: [] })));
    await addRubricTarget('L3');
    const group = reasonGroup();
    expect(group).not.toBeNull();
    const message = within(group).getByText(NO_OPTIONS);
    expect(message).toBeInTheDocument();
    expect(isDisabled(primaryButton())).toBe(true);
    await click(primaryButton());
    expect(sends()).toHaveLength(0);
  });

  // @spec UI-PAGE-REASON-007
  it('shows a 422 returnReasonCodes.{i}.code or .target message at the row that produced entry i', async () => {
    const atL3 = 'Choose an active return reason of this program.';
    const atWhole = 'Choose a target from the rework targets, or none.';
    await openReview(reviewRecord(), {
      returnForRework: [
        failure(422, 'VALIDATION_FAILED', 'The request has invalid fields.', {
          fields: { 'returnReasonCodes.2.code': atL3, 'returnReasonCodes.0.target': atWhole },
        }),
      ],
    });
    await chooseAction(RETURN);
    await typeReason();
    await addRubricTarget('L3');
    await pick(rowControl(WHOLE), 'Evidence missing');
    await pick(rowControl(/^L3\b/), 'Rating too high');
    await pick(rowControl(/^L3\b/), 'Rating too low');

    await click(primaryButton());
    expect(sends()).toHaveLength(1);
    // Entry 0 is the whole-evaluation code; entries 1 and 2 come from the L3 row.
    expect(sends()[0].body.returnReasonCodes.map((e) => e.code)).toEqual(['evidence_missing', 'rating_too_high', 'rating_too_low']);

    const whole = rowControl(WHOLE);
    const l3 = rowControl(/^L3\b/);
    expect(describedText(l3)).toContain(atL3);
    expect(describedText(l3)).not.toContain(atWhole);
    expect(describedText(whole)).toContain(atWhole);
    expect(describedText(whole)).not.toContain(atL3);
    // Typed and chosen values stay.
    expect(within(reviewPanel()).getByRole('textbox', { name: /^Reason/ })).toHaveValue(REASON);
    expect(within(reviewPanel()).getByRole('button', { name: 'Remove Rating too low' })).toBeInTheDocument();
  });

  // @spec UI-PAGE-REASON-008
  it('names the chosen return reason labels with their targets in the effect summary', async () => {
    await startReturn();
    await addRubricTarget('L3');
    await pick(rowControl(/^L3\b/), 'Rating too high');
    await pick(rowControl(WHOLE), 'Evidence missing');

    const summary = effectSummary();
    expect(summary, 'the effect summary').not.toBeNull();
    const text = summary.textContent.replace(/\s+/g, ' ').trim();
    const named = /for rework \((.+)\)/.exec(text);
    expect(named, text).not.toBeNull();
    // The request's entry order: whole-evaluation entries first, then the target rows.
    expect(named[1]).toBe('Evidence missing; Rating too high on L3');
    expect(named[1]).not.toMatch(/Evidence missing on /);
    for (const label of LABELS.filter((l) => l !== 'Rating too high' && l !== 'Evidence missing')) expect(named[1]).not.toContain(label);
    expect(text).not.toContain('rating_too_high');
    expect(text).not.toContain('evidence_missing');
  });
});
