// Client tests of the scoring form's Call details section, its early
// duplicate warning and the "SLA not started" state (sub-slice 4b, area B3).
// Each test renders the real App as the QAS at #/evaluations/new or on the
// QAS's own draft (score mode) through openScoringForm, with a fake server
// answering MDATA's draft configuration, the record reads, the create, the
// `update` action and submitPreview.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Lifecycle in
// the Form: Program first, the program change ConfirmDialog, the locked
// Program; Call Details; Early duplicate check; Score Panel),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Evaluation
// timezone: every wall-clock parse and bound in the frozen
// `content.timezone`, the program calendar's zone only for an uncreated form;
// the create body `{ programCode, content }`, `update` `{ baseVersion,
// content }`; Pre-submission review: `duplicateMatches`; Early duplicate
// check), docs/intent/master-data/master-data-design.md (Draft
// configuration: `careNavigators: [{ careNavigatorId, name }]` and
// `encounterTypes: [{ encounterTypeId, label }]`, Active entries only),
// docs/intent/sla/sla-design.md with decisions-4 G83 (SLA-UI-001: "SLA not
// started" while a draft has no open SLA attempt), and the design system
// (Field, Select, Combobox, DateTimeInput, Banner).
//
// Contract choices where the designs leave the detail open (the DOM contract
// of tests/unit/helpers/scoring-fixtures.js applies too):
//   - the program-change confirmation is a dialog holding "Changing the
//     program clears all ratings and flags." whose confirm button's name
//     contains "Change", "Continue" or "Clear";
//   - "(inactive)" may sit in the control or beside it inside the same Field;
//   - the early duplicate warning is a status or alert element outside any
//     visually hidden live region; "directly under Call details" means after
//     the last Call details control and before the "Red Flags and Critical
//     Failures" heading;
//   - the status label in a warning line is the evaluation status label
//     (the fixtures use `draft` and `closed`, whose long and short labels
//     agree: "Draft", "Closed").
//
// Test data only: every name, MRN, program and ID is fictional.
import '../helpers/primitives-part1.jsx';

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { deferred, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { result, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { precedes, squash } from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import {
  callDetails,
  checkedRatings,
  chooseOption,
  closeScoringForm,
  CN_ID,
  CN_TWO_ID,
  COPY,
  DRAFT_CONFIG_REVISION,
  draftConfig,
  ENCOUNTER_LOCAL,
  ENT_INBOUND_ID,
  EVAL_ID,
  fieldControl,
  flagCheckbox,
  guardDialog,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  scorePanel,
  sectionHeading,
  setEncounter,
  settle,
  typeInto,
} from '../helpers/scoring-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const MRN = 'TST-0042-7781';
const OTHER_MRN = 'TST-0042-7790';
const MRN_HINT = 'Patient identifier. Do not type it into comments or evidence.';
const DEADLINE_HINT = 'Changing the encounter does not move the SLA deadline.';
const CONFIRM_LINE = 'You will be asked to confirm before you submit.';
const UNAVAILABLE_NOTE = 'Duplicate check unavailable. It runs again before you submit.';
const LABELS = ['Program', 'Care Navigator', 'MRN', 'Encounter type', 'Encounter date and time', 'Source reference'];

const MATCH_OPEN = Object.freeze({ id: 'EV-1031', status: 'draft', mrnMasked: maskMrn(MRN), qasNameSnapshot: 'A. Diaz', canOpen: true });
const MATCH_HIDDEN = Object.freeze({ id: 'EV-1052', status: 'closed', mrnMasked: maskMrn(MRN), qasNameSnapshot: 'B. Okafor', canOpen: false });
// A status whose long and short UI-DS labels differ ("Submitted for QA Lead Review", "QA Lead Review").
const MATCH_SUBMITTED = Object.freeze({ id: 'EV-1060', status: 'submitted', mrnMasked: maskMrn(MRN), qasNameSnapshot: 'C. Ruiz', canOpen: false });

/** "Possible duplicate: {ID}, {status label}, MRN ending {last four of mrnMasked}, scored by {QAS name}". */
function warningLine(match, statusLabel) {
  return `Possible duplicate: ${match.id}, ${statusLabel}, MRN ending ${match.mrnMasked.slice(-4)}, scored by ${match.qasNameSnapshot}`;
}

/** Fourteen active Care Navigators (more than 12, so the field is a Combobox). */
const MANY_NAVIGATORS = Object.freeze(
  ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen'].map((word, i) =>
    Object.freeze({ careNavigatorId: i === 0 ? CN_ID : i === 1 ? CN_TWO_ID : ulidId('CN', i + 1), name: `Test Navigator ${word}` }),
  ),
);

/** A HAVEN draft configuration in which the draft's Care Navigator and encounter type are no longer active. */
function configWithoutStoredChoices() {
  return draftConfig('HAVEN', {
    careNavigators: [
      { careNavigatorId: CN_TWO_ID, name: 'Test Navigator Two' },
      { careNavigatorId: ulidId('CN', 3), name: 'Test Navigator Three' },
    ],
    encounterTypes: [{ encounterTypeId: ENT_INBOUND_ID, label: 'Inbound call' }],
  });
}

/** The submitPreview response `data` for `request`, with these duplicate matches. */
function previewBody(request, matches = []) {
  return {
    data: {
      evaluationId: request.body?.evaluationId ?? null,
      version: null,
      header: null,
      completion: { rated: 0, total: 3 },
      score: null,
      scoreClassification: null,
      effectiveSeverity: null,
      flags: [],
      fields: {},
      duplicateMatches: matches,
      breachRequirement: null,
      attempt: null,
      configRevision: DRAFT_CONFIG_REVISION,
      rework: null,
      canSubmit: true,
    },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
  };
}

/** A preview responder answering with whatever `state.matches` holds when each request arrives. */
function matchesResponder(state) {
  return (request) => reply(200, previewBody(request, state.matches));
}

let form = null;
let observer = null;

async function open(options = {}) {
  form = await openScoringForm(options);
  return form;
}

/** Close the current form (unmounting its App) and open another one in the same test. */
async function reopen(options = {}) {
  form?.view.unmount();
  closeScoringForm();
  return open(options);
}

// Transform the App's module graph once before the first test, outside any test's time limit
// (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await import('@/app/App.jsx');
}, 120000);

afterEach(() => {
  observer?.disconnect();
  observer = null;
  form = null;
  closeScoringForm();
});

/** Move the fake clock by `ms`, letting React and the fake server settle. */
async function wait(ms) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle(10);
}

function previews() {
  return form.fake.requestsTo('POST', PREVIEW_PATH);
}

/** The Field container of a control. */
function fieldOf(control) {
  return control?.closest('[data-slot="field"]') ?? control?.parentElement ?? null;
}

function textOf(el) {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** True when `el` is inside a visually hidden element. */
function visuallyHidden(el) {
  return Boolean(el.closest('.sr-only'));
}

/** The visible early duplicate warning: the innermost status or alert element holding "Possible duplicate:". */
function duplicateWarning() {
  const hits = [...document.querySelectorAll('[role="status"], [role="alert"]')].filter(
    (el) => !visuallyHidden(el) && (el.textContent ?? '').includes('Possible duplicate:'),
  );
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The innermost visible element whose text holds `text`, or null. */
function visibleElementWithText(text) {
  const wanted = squash(text);
  const hits = [...(document.getElementById('main-content')?.querySelectorAll('*') ?? [])].filter(
    (el) => !visuallyHidden(el) && squash(el.textContent).includes(wanted),
  );
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The option names of an open Select or Combobox list, then close it. */
async function optionNames(control) {
  await form.user.click(control);
  await settle(10);
  const names = screen.queryAllByRole('option').map((option) => textOf(option));
  await form.user.keyboard('{Escape}');
  await settle(10);
  return names;
}

async function clickSaveDraft() {
  await form.user.click(within(scorePanel()).getByRole('button', { name: 'Save draft' }));
  await settle(30);
}

/** Fill the key fields of a new HAVEN form (Program preselected); the encounter last. */
async function fillKeyFields({ careNavigator = 'Test Navigator One', mrn = MRN, encounter = ENCOUNTER_LOCAL } = {}) {
  await chooseOption(form.user, fieldControl('Care Navigator'), careNavigator);
  await typeInto(form.user, 'MRN', mrn);
  await setEncounter(encounter);
}

/**
 * Count the moments a polite live region starts to show `marker`: snapshots
 * of every polite region's text (aria-live polite or role status), one per
 * DOM change that alters them.
 */
function recordPolite() {
  const read = () =>
    // A status element with aria-live="off" is not live (the explicit value overrides the role's implicit one).
    [...document.querySelectorAll('[aria-live="polite"], [role="status"]:not([aria-live="off"])')].map((el) => el.textContent ?? '').join(' | ');
  const snapshots = [read()];
  observer = new MutationObserver(() => {
    const now = read();
    if (now !== snapshots[snapshots.length - 1]) snapshots.push(now);
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  return {
    count(marker) {
      let n = 0;
      for (let i = 1; i < snapshots.length; i += 1) if (snapshots[i].includes(marker) && !snapshots[i - 1].includes(marker)) n += 1;
      return n;
    },
  };
}

// ---------------------------------------------------------------------------

describe('Call details fields', () => {
  // @spec UI-SCORE-CALL-001
  it('gives every Call details control its visible label', async () => {
    await open();
    expect(sectionHeading(COPY.callDetails)).not.toBeNull();
    for (const label of LABELS) {
      const control = fieldControl(label);
      expect(control, `a control labelled ${label}`).not.toBeNull();
      const labelEl = callDetails().querySelector(`label[for="${control.id}"]`);
      expect(labelEl, `a visible label element for ${label}`).not.toBeNull();
      expect(textOf(labelEl)).toBe(label);
    }
  });

  // @spec UI-SCORE-CALL-002, UI-SCORE-CALL-020, UI-DS-FORM-023, EVAL-FORM-003
  it('renders Program as a Select of the QAS programs by name before the evaluation is created', async () => {
    await open({ programCodes: ['HAVEN', 'NORTH'] });
    const program = fieldControl('Program');
    expect(program.getAttribute('data-slot')).toBe('select-trigger');

    const names = await optionNames(program);
    expect([...names].sort()).toEqual(['Haven', 'Northside Outreach']);
    expect(names.some((name) => /\bNORTH\b|\bHAVEN\b/.test(name))).toBe(false);

    await chooseOption(form.user, fieldControl('Program'), 'Northside Outreach');
    expect(textOf(fieldControl('Program'))).toBe('Northside Outreach');
    expect(textOf(callDetails())).not.toMatch(/\bNORTH\b/);
  });

  // @spec EVAL-FORM-003, UI-SCORE-CALL-020
  it('shows the Program of a created evaluation as text by name, with no control to change it', async () => {
    await open({
      programCodes: ['HAVEN', 'NORTH'],
      hash: `#/evaluations/${EVAL_ID}`,
      records: [neverSubmittedDraft({ programCode: 'NORTH', programNameSnapshot: 'Northside Outreach' })],
    });
    expect(fieldControl('Program')).toBeNull();
    expect(within(callDetails()).queryByRole('combobox', { name: 'Program' })).toBeNull();
    const term = [...callDetails().querySelectorAll('dt')].find((dt) => textOf(dt) === 'Program');
    expect(term, 'the Program term').toBeTruthy();
    expect(textOf(term.nextElementSibling)).toBe('Northside Outreach');
    expect(textOf(callDetails())).not.toMatch(/\bNORTH\b/);
  });

  // @spec EVAL-FORM-004, EVAL-FORM-003
  it('asks before a program change on an uncreated form and then clears every rating and flag', async () => {
    await open({ programCodes: ['HAVEN', 'NORTH'] });
    await chooseOption(form.user, fieldControl('Program'), 'Haven');
    await rate(form.user, 'L1', 5);
    await form.user.click(flagCheckbox('RF-04'));
    await settle(10);
    expect(checkedRatings()).toHaveLength(1);
    expect(flagCheckbox('RF-04')).toBeChecked();

    await chooseOption(form.user, fieldControl('Program'), 'Northside Outreach');
    const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(COPY.programChange));
    expect(dialog, 'the program change confirmation').toBeTruthy();
    const confirm = within(dialog)
      .getAllByRole('button')
      .find((b) => /change|continue|clear/i.test(b.textContent ?? '') && !/cancel|keep/i.test(b.textContent ?? ''));
    await form.user.click(confirm);
    await settle(40);

    expect(textOf(fieldControl('Program'))).toBe('Northside Outreach');
    expect(checkedRatings()).toHaveLength(0);
    expect(flagCheckbox('RF-04')).not.toBeChecked();
    expect(form.writes()).toHaveLength(0);
  });

  // A dropdown's empty-choice prompt names the action and is the only static placeholder on the form
  // (design-system Decisions row "Rating guidance and empty placeholders"; scoring-form Decisions row
  // "Empty-field placeholders").
  // @spec UI-DS-FORM-030
  it('shows the empty-choice prompts of the Program, Care Navigator and Encounter type dropdowns and no placeholder on a Call details text input', async () => {
    await open({ programCodes: ['HAVEN', 'NORTH'] });
    expect(textOf(fieldControl('Program'))).toBe('Choose a program');
    await chooseOption(form.user, fieldControl('Program'), 'Haven');
    expect(textOf(fieldControl('Care Navigator'))).toBe('Choose a Care Navigator');
    expect(textOf(fieldControl('Encounter type'))).toBe('Choose an encounter type');
    for (const label of ['MRN', 'Encounter date and time', 'Source reference']) {
      expect(fieldControl(label).getAttribute('placeholder'), `${label} has no placeholder`).toBeNull();
    }
  });

  // @spec UI-SCORE-CALL-003, UI-SCORE-CALL-004, UI-DS-FORM-023
  it('offers the active Care Navigators of the draft configuration by name in a searchable Combobox', async () => {
    await open({ draftConfigs: { HAVEN: draftConfig('HAVEN', { careNavigators: MANY_NAVIGATORS.slice(1) }) } });
    const control = fieldControl('Care Navigator');
    expect(control.getAttribute('data-slot')).toBe('combobox-trigger');

    await form.user.click(control);
    await settle(10);
    const search = screen.getAllByRole('combobox').find((el) => el.tagName === 'INPUT');
    expect(search, 'the Combobox search box').toBeTruthy();
    const names = screen.queryAllByRole('option').map((option) => textOf(option));
    // The bootstrap still lists "Test Navigator One"; the field reads the draft configuration.
    expect([...names].sort()).toEqual(MANY_NAVIGATORS.slice(1).map((cn) => cn.name).sort());
    expect(names.some((name) => /CN-/.test(name))).toBe(false);
    await form.user.keyboard('{Escape}');
    await settle(10);

    await chooseOption(form.user, fieldControl('Care Navigator'), 'Test Navigator Two');
    expect(textOf(fieldControl('Care Navigator'))).toContain('Test Navigator Two');
    expect(textOf(fieldControl('Care Navigator'))).not.toContain(CN_TWO_ID);
  });

  // @spec UI-SCORE-CALL-004, UI-SCORE-CALL-007, UI-SCORE-CALL-017
  it('sends the chosen careNavigatorId, encounterTypeId and the optional source reference in the create', async () => {
    await open();
    await chooseOption(form.user, fieldControl('Care Navigator'), 'Test Navigator Two');
    await chooseOption(form.user, fieldControl('Encounter type'), 'Inbound call');
    await typeInto(form.user, 'Source reference', 'REC-55102');
    await typeInto(form.user, 'MRN', MRN);
    await setEncounter(ENCOUNTER_LOCAL);
    await wait(50);

    const creates = form.creates();
    expect(creates).toHaveLength(1);
    const { content } = creates[0].body;
    expect(content.careNavigatorId).toBe(CN_TWO_ID);
    expect(content.encounterTypeId).toBe(ENT_INBOUND_ID);
    expect(content.sourceReference).toBe('REC-55102');
    expect(JSON.stringify(creates[0].body)).not.toContain('"careNavigatorId":"Test Navigator Two"');
  });

  // @spec UI-SCORE-CALL-005, UI-SCORE-CALL-008, UI-SCORE-CALL-018, UI-SCORE-CALL-024
  it('keeps a deactivated Care Navigator and encounter type selected with "(inactive)" and offers only active replacements', async () => {
    await open({
      hash: `#/evaluations/${EVAL_ID}`,
      records: [neverSubmittedDraft()],
      draftConfigs: { HAVEN: configWithoutStoredChoices() },
    });
    const navigatorField = fieldOf(fieldControl('Care Navigator'));
    expect(textOf(navigatorField)).toContain('Test Navigator One');
    expect(textOf(navigatorField)).toContain('(inactive)');
    const typeField = fieldOf(fieldControl('Encounter type'));
    expect(textOf(typeField)).toContain('Outbound follow-up');
    expect(textOf(typeField)).toContain('(inactive)');

    const offered = await optionNames(fieldControl('Care Navigator'));
    const replacements = offered.filter((name) => !name.includes('Test Navigator One'));
    expect([...replacements].sort()).toEqual(['Test Navigator Three', 'Test Navigator Two']);

    await chooseOption(form.user, fieldControl('Care Navigator'), 'Test Navigator Two');
    expect(textOf(fieldOf(fieldControl('Care Navigator')))).not.toContain('(inactive)');
    const after = await optionNames(fieldControl('Care Navigator'));
    expect(after.some((name) => name.includes('Test Navigator One'))).toBe(false);
    expect([...after].sort()).toEqual(['Test Navigator Three', 'Test Navigator Two']);
  });

  // @spec UI-SCORE-CALL-007
  it('offers the active encounter types of the draft configuration by label', async () => {
    await open({ draftConfigs: { HAVEN: configWithoutStoredChoices() } });
    // The bootstrap program still lists "Outbound follow-up"; the field reads the draft configuration.
    expect(await optionNames(fieldControl('Encounter type'))).toEqual(['Inbound call']);
  });

  // @spec UI-SCORE-CALL-006, EVAL-FORM-005, IAM-MRN-024
  it('renders MRN as a text input whose visible hint says not to type it into comments or evidence', async () => {
    await open();
    const mrn = fieldControl('MRN');
    expect(mrn.tagName).toBe('INPUT');
    expect(['text', null]).toContain(mrn.getAttribute('type'));
    expect(mrn).toHaveAccessibleDescription(expect.stringContaining(MRN_HINT));
    const hint = visibleElementWithText(MRN_HINT);
    expect(hint, 'the hint is visible text').not.toBeNull();
  });

  // @spec UI-SCORE-CALL-017
  it('renders Source reference as an optional text input', async () => {
    await open();
    const source = fieldControl('Source reference');
    expect(source.tagName).toBe('INPUT');
    expect(source).not.toBeRequired();
    expect(source.getAttribute('aria-required')).not.toBe('true');
  });
});

describe('Encounter date and time', () => {
  // @spec UI-SCORE-CALL-009, UI-SCORE-CALL-010, UI-SCORE-CALL-011, UI-DS-FORM-016, EVAL-REC-050
  it('on a form not yet created, bounds and suffixes the value in the program zone', async () => {
    await open();
    const input = fieldControl('Encounter date and time');
    expect(input.getAttribute('type')).toBe('datetime-local');
    expect(input.getAttribute('min')).toBe('2026-01-01T00:00');
    // START_ISO is 2026-10-08 16:00Z: 12:00 EDT in the HAVEN program zone.
    expect(input.getAttribute('max')).toBe('2026-10-08T12:00');
    expect(input).toHaveAccessibleDescription(expect.stringMatching(/\bEDT\b/));
  });

  // @spec UI-SCORE-CALL-009, UI-SCORE-CALL-011, UI-DS-FORM-016, EVAL-REC-050
  it('on an existing evaluation, reads, bounds and suffixes encounterLocal in its frozen content.timezone', async () => {
    const content = validContent({
      timezone: 'America/Los_Angeles',
      encounterLocal: '2026-10-02T09:30',
      encounterAtIso: '2026-10-02T16:30:00.000Z',
      results: { L1: result(5) },
      flags: {},
      overallComment: null,
    });
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft({ content })] });
    const input = fieldControl('Encounter date and time');
    expect(input.value).toBe('2026-10-02T09:30');
    // The program zone is New York; the frozen zone wins: 09:00 PDT at START_ISO.
    expect(input.getAttribute('max')).toBe('2026-10-08T09:00');
    expect(input.getAttribute('min')).toBe('2026-01-01T00:00');
    expect(input).toHaveAccessibleDescription(expect.stringMatching(/\bPDT\b/));
    // The field's own zone suffix names the frozen zone; the SLA hint beside it
    // names the attempt's calendarSnapshot.timezone (UI-SCORE-LIFE-010), here EDT.
    const suffix = (input.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .find((el) => el && /^\s*Time zone/.test(el.textContent));
    expect(suffix?.textContent).toMatch(/\bPDT\b/);
    expect(suffix?.textContent).not.toMatch(/\bEDT\b/);
  });

  // @spec UI-SCORE-CALL-012
  it.each([
    ['after the current time', '2062-10-07T10:15'],
    ['before the minimum encounter date', '2025-12-31T23:00'],
  ])('flags a value %s as invalid when the field loses focus', async (_label, value) => {
    await open();
    await setEncounter(value);
    expect(fieldControl('Encounter date and time')).toHaveAttribute('aria-invalid', 'true');

    await setEncounter('2026-10-07T10:15');
    expect(fieldControl('Encounter date and time')).not.toHaveAttribute('aria-invalid', 'true');
  });

  // @spec UI-SCORE-CALL-013, UI-SCORE-CALL-023
  it('does not queue the start save for an out-of-bounds encounter, and does for a valid one', async () => {
    await open({ createResponders: [deferred()] });
    await setEncounter('2062-10-07T10:15');
    await wait(2000);
    expect(form.creates()).toHaveLength(0);

    await setEncounter('2025-12-31T23:00');
    await wait(2000);
    expect(form.creates()).toHaveLength(0);

    await setEncounter(ENCOUNTER_LOCAL);
    await wait(50);
    expect(form.creates()).toHaveLength(1);
    expect(form.creates()[0].body.content.encounterLocal).toBe(ENCOUNTER_LOCAL);
  });

  // @spec UI-SCORE-CALL-019, UI-SCORE-CALL-023
  it('never sends an out-of-bounds value in a save and keeps the field flagged', async () => {
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    await typeInto(form.user, 'MRN', OTHER_MRN);
    await setEncounter('2062-10-07T10:15');
    await clickSaveDraft();
    await wait(50);

    const updates = form.actions(EVAL_ID, 'update');
    expect(updates.length).toBeGreaterThan(0);
    expect(updates[0].body.content.mrn).toBe(OTHER_MRN);
    for (const write of form.writes()) expect(JSON.stringify(write.body)).not.toContain('2062-10-07');
    expect(fieldControl('Encounter date and time')).toHaveAttribute('aria-invalid', 'true');
  });

  // @spec UI-SCORE-CALL-023
  it('keeps an out-of-bounds or cleared encounter out of the form content, so a clean draft stays clean', async () => {
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    await setEncounter('2062-10-07T10:15');
    expect(fieldControl('Encounter date and time')).toHaveAttribute('aria-invalid', 'true');
    await setEncounter('');

    await form.user.click(screen.getAllByRole('link', { name: 'My Work' })[0]);
    await settle(20);
    expect(guardDialog(), 'no unsaved changes').toBeNull();
    expect(window.location.hash).toBe('#/work');
    expect(form.writes()).toHaveLength(0);
  });

  // @spec UI-SCORE-CALL-014
  it('lets the encounter change once the QAS Submission SLA has started', async () => {
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    const input = fieldControl('Encounter date and time');
    expect(input).not.toBeDisabled();
    expect(input).not.toHaveAttribute('readonly');

    await setEncounter('2026-10-05T10:00');
    await clickSaveDraft();
    await wait(50);
    const updates = form.actions(EVAL_ID, 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].body.content.encounterLocal).toBe('2026-10-05T10:00');
  });

  // @spec UI-SCORE-CALL-015, UI-SCORE-CALL-023
  it('does not let the encounter be cleared once the QAS Submission SLA has started', async () => {
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    await setEncounter('');
    await typeInto(form.user, 'Source reference', 'REC-55102');
    await clickSaveDraft();
    await wait(50);

    for (const write of form.writes()) {
      expect(write.body.content ?? {}).not.toHaveProperty('encounterLocal', null);
    }
    const input = fieldControl('Encounter date and time');
    expect(input.value !== '' || input.getAttribute('aria-invalid') === 'true').toBe(true);
  });

  // @spec UI-SCORE-CALL-016
  it('adds "Changing the encounter does not move the SLA deadline." once the SLA has started, and not before', async () => {
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    expect(fieldControl('Encounter date and time')).toHaveAccessibleDescription(expect.stringContaining(DEADLINE_HINT));

    await reopen();
    expect(fieldControl('Encounter date and time')).not.toHaveAccessibleDescription(expect.stringContaining(DEADLINE_HINT));
    expect(textOf(callDetails())).not.toContain(DEADLINE_HINT);
  });
});

describe('SLA not started', () => {
  // @spec EVAL-CREATE-023, SLA-UI-001
  it('shows "SLA not started" on a new form, also while a typed encounter is not yet saved', async () => {
    await open({ createResponders: [deferred()] });
    expect(textOf(scorePanel())).toContain(COPY.slaNotStarted);

    await fillKeyFields();
    await wait(50);
    expect(form.creates()).toHaveLength(1);
    expect(textOf(scorePanel())).toContain(COPY.slaNotStarted);
  });

  // @spec EVAL-CREATE-023, SLA-UI-001
  it('shows "SLA not started" on a draft saved without an encounter, and not on a draft whose SLA is open', async () => {
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft({ sla: false })] });
    expect(fieldControl('Encounter date and time').value).toBe('');
    expect(textOf(scorePanel())).toContain(COPY.slaNotStarted);

    await reopen({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    expect(textOf(scorePanel())).not.toContain(COPY.slaNotStarted);
  });
});

describe('early duplicate check on the form', () => {
  // @spec UI-SCORE-DUP-001, EVAL-DUP-007
  it('on a new form, sends { programCode, contentPatch } with the whole content 800 ms after the last key change', async () => {
    const state = { matches: [] };
    await open({ createResponders: [deferred()], previewResponder: matchesResponder(state) });
    await fillKeyFields();

    await wait(799);
    expect(previews()).toHaveLength(0);
    await wait(1);
    expect(previews()).toHaveLength(1);

    const { body } = previews()[0];
    expect(Object.keys(body).sort()).toEqual(['contentPatch', 'programCode']);
    expect(body.programCode).toBe('HAVEN');
    expect(body.contentPatch).toEqual(expect.objectContaining({ careNavigatorId: CN_ID, mrn: MRN, encounterLocal: ENCOUNTER_LOCAL }));
  });

  // @spec UI-SCORE-DUP-001, EVAL-DUP-007
  it('on a draft, sends { evaluationId, contentPatch } with the unsaved patch only', async () => {
    const state = { matches: [] };
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()], previewResponder: matchesResponder(state) });
    await wait(1000);
    const before = previews().length;

    await typeInto(form.user, 'MRN', OTHER_MRN);
    await wait(800);

    expect(previews()).toHaveLength(before + 1);
    expect(previews()[before].body).toEqual({ evaluationId: EVAL_ID, contentPatch: { mrn: OTHER_MRN } });
  });

  // @spec UI-SCORE-DUP-001, UI-SCORE-CALL-023
  it('sends no check while the encounter is outside its bounds', async () => {
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()], previewResponder: matchesResponder({ matches: [] }) });
    await wait(1000);
    const before = previews().length;

    await typeInto(form.user, 'MRN', OTHER_MRN);
    await setEncounter('2062-10-07T10:15');
    await wait(3000);

    expect(previews()).toHaveLength(before);
  });

  // @spec UI-SCORE-DUP-004, UI-SCORE-DUP-005, EVAL-DUP-008
  it('shows the matches in a warning Banner directly under Call details, linking only those the QAS can open', async () => {
    const state = { matches: [MATCH_OPEN, MATCH_HIDDEN, MATCH_SUBMITTED] };
    await open({ createResponders: [deferred()], previewResponder: matchesResponder(state) });
    await fillKeyFields();
    await wait(800);

    const warning = duplicateWarning();
    expect(warning, 'the duplicate warning').not.toBeNull();
    expect(warning.getAttribute('role')).toBe('status');
    const text = textOf(warning);
    const first = text.indexOf(warningLine(MATCH_OPEN, 'Draft'));
    const second = text.indexOf(warningLine(MATCH_HIDDEN, 'Closed'));
    const confirm = text.indexOf(CONFIRM_LINE);
    const third = text.indexOf(warningLine(MATCH_SUBMITTED, 'Submitted for QA Lead Review'));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    // UI-DS's long status label, never the short one.
    expect(third).toBeGreaterThan(second);
    expect(text).not.toContain(`${MATCH_SUBMITTED.id}, QA Lead Review`);
    expect(confirm).toBeGreaterThan(third);
    // Only ID, status, masked MRN and QAS name: never the full MRN typed on this form.
    expect(text).not.toContain(MRN);

    // Directly under Call details: after its last control, before the next section.
    expect(precedes(fieldControl('Source reference'), warning)).toBe(true);
    expect(precedes(warning, sectionHeading(COPY.flagsHeading))).toBe(true);

    const link = within(warning).getByRole('link', { name: MATCH_OPEN.id });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('href')).toContain(`#/evaluations/${MATCH_OPEN.id}`);
    expect(within(warning).queryByRole('link', { name: MATCH_HIDDEN.id })).toBeNull();
    expect(text).toContain(MATCH_HIDDEN.id);
  });

  // @spec UI-SCORE-DUP-008, EVAL-DUP-008
  it('collects nothing, sends no write, leaves the form dirty as it was and never sends activeSeconds', async () => {
    const state = { matches: [MATCH_OPEN] };
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()], previewResponder: matchesResponder(state) });
    await wait(1000);

    await typeInto(form.user, 'MRN', OTHER_MRN);
    expect(textOf(scorePanel())).toContain('Unsaved changes');
    // Long enough for the active-time counter to hold unsent seconds.
    await wait(5000);

    const warning = duplicateWarning();
    expect(warning).not.toBeNull();
    expect(within(warning).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(warning).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(warning).queryAllByRole('button')).toHaveLength(0);
    expect(form.writes()).toHaveLength(0);
    expect(textOf(scorePanel())).toContain('Unsaved changes');
    expect(previews().length).toBeGreaterThan(0);
    for (const request of previews()) expect(JSON.stringify(request.body)).not.toContain('activeSeconds');
  });

  // @spec UI-SCORE-DUP-006
  it('removes the warning when the key changes or becomes incomplete, until the next check responds', async () => {
    const answers = [];
    const previewResponder = (request) => {
      const d = deferred();
      answers.push({ request, d });
      return d;
    };
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()], previewResponder });
    await wait(1000);
    for (const pending of answers.splice(0)) pending.d.release(reply(200, previewBody(pending.request, [])));
    await settle(20);

    await typeInto(form.user, 'MRN', OTHER_MRN);
    await wait(800);
    expect(answers).toHaveLength(1);
    answers[0].d.release(reply(200, previewBody(answers[0].request, [MATCH_OPEN])));
    await settle(20);
    expect(duplicateWarning()).not.toBeNull();

    // A key change removes it at once, and it stays away while the new check is in flight.
    await typeInto(form.user, 'MRN', 'TST-0042-7799');
    expect(duplicateWarning()).toBeNull();
    await wait(800);
    expect(answers).toHaveLength(2);
    expect(duplicateWarning()).toBeNull();
    answers[1].d.release(reply(200, previewBody(answers[1].request, [MATCH_OPEN])));
    await settle(20);
    expect(duplicateWarning()).not.toBeNull();

    // An incomplete key removes it too.
    await typeInto(form.user, 'MRN', '');
    expect(duplicateWarning()).toBeNull();
    await wait(2000);
    expect(duplicateWarning()).toBeNull();
  });

  // @spec UI-SCORE-DUP-007
  it('shows the unavailable note under Call details when the check fails and does not repeat it until the key changes', async () => {
    let fail = true;
    const previewResponder = (request) =>
      fail ? replyError(500, 'INTERNAL_ERROR', 'Something went wrong.') : reply(200, previewBody(request, []));
    await open({ createResponders: [deferred()], previewResponder });
    await fillKeyFields();
    await wait(800);
    expect(previews()).toHaveLength(1);

    const note = visibleElementWithText(UNAVAILABLE_NOTE);
    expect(note, 'the unavailable note').not.toBeNull();
    expect(precedes(fieldControl('Source reference'), note)).toBe(true);
    expect(precedes(note, sectionHeading(COPY.flagsHeading))).toBe(true);

    await typeInto(form.user, 'Source reference', 'REC-55102');
    await wait(5000);
    expect(previews()).toHaveLength(1);

    fail = false;
    await typeInto(form.user, 'MRN', OTHER_MRN);
    expect(visibleElementWithText(UNAVAILABLE_NOTE)).toBeNull();
    await wait(800);
    expect(previews()).toHaveLength(2);
    expect(visibleElementWithText(UNAVAILABLE_NOTE)).toBeNull();
  });

  // @spec UI-SCORE-DUP-009
  it('announces a new set of matches once through a polite live region', async () => {
    const state = { matches: [MATCH_OPEN] };
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()], previewResponder: matchesResponder(state) });
    await wait(1000);
    // The warning at load is announced through the polite region; the warning Banner itself is not live.
    const announced = () => [...document.querySelectorAll('[aria-live="polite"]')].some((el) => (el.textContent ?? '').includes(`Possible duplicate: ${MATCH_OPEN.id}`));
    expect(announced(), 'the set at load announced').toBe(true);
    expect(duplicateWarning()?.getAttribute('aria-live')).toBe('off');
    const polite = recordPolite();

    // A key change removes the warning; the response brings back the same set the warning last showed: no new announcement.
    await typeInto(form.user, 'MRN', OTHER_MRN);
    await wait(800);
    expect(duplicateWarning(), 'the warning shown again').not.toBeNull();
    expect(polite.count(`Possible duplicate: ${MATCH_OPEN.id}`)).toBe(0);

    // Edits outside the key re-render the form without announcing again.
    await typeInto(form.user, 'Source reference', 'REC-55102');
    await wait(2000);
    expect(polite.count(`Possible duplicate: ${MATCH_OPEN.id}`)).toBe(0);

    // A different set of matches is announced once.
    state.matches = [MATCH_OPEN, MATCH_HIDDEN];
    await typeInto(form.user, 'MRN', 'TST-0042-7799');
    await wait(800);
    expect(polite.count(`Possible duplicate: ${MATCH_HIDDEN.id}`)).toBe(1);
    await wait(2000);
    expect(polite.count(`Possible duplicate: ${MATCH_HIDDEN.id}`)).toBe(1);
  });
});

