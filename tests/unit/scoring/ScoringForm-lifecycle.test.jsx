// App-level tests for the scoring form's lifecycle (build slice 4, sub-slice
// 4b, area B1): src/scoring/ScoringForm.jsx hosted by
// src/evaluation/EvaluationPage.jsx, which PAGE_COMPONENTS registers for both
// `evaluations.new` and `evaluation` (decisions G62, G84). Covered here:
// entering #/evaluations/new ("New evaluation", no ID, a fresh instance that
// sends nothing and reserves nothing), the Call details order and the
// one-program preselection, the start-save hint and the start save, the
// "SLA started" hint in the attempt's calendar zone, the first committed
// save (history replace, the ID in the header, the same form instance
// without guards), the program change dialog and the locked Program, the
// create intent's Idempotency-Key, Save draft, the unsaved-changes
// registration and dirty rule, and no periodic autosave.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it to
// tests/unit/scoring/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Lifecycle in
// the Form; Write Queue rules 3 and 4; Call Details; Score Panel: the Save
// draft button and "Not saved" with Retry), the evaluation workflow design
// (Creation and ID reservation: no ID until the first committed save, the
// start save, one key per create intent, a fresh instance per visit; Saving
// content: the patch, `update` takes `{ baseVersion, content }`), the
// data-platform design (DATA-ID-007; `Idempotency-Key`), the
// shell-and-navigation design (Unsaved-Changes Guard: "Leave without
// saving?" with Stay, Save and leave, Leave without saving; the same-form
// option of G62) and the design-system design (read-only values as
// definition-list text, UI-DS-PAGE-007).
//
// Partial in slice 4: UI-DS-PAGE-007 (the slice-4 pages).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { EvaluationPage } from '../../../src/evaluation/EvaluationPage.jsx';
import { PAGE_COMPONENTS } from '../../../src/shell/RoutedPage.jsx';
import { advance, deferred, networkError, replyError } from '../../helpers/server/boot-fake-api.js';
import { mainRegion, pageH1s } from '../../helpers/ui/evaluation-projections.js';
import {
  callDetails,
  checkedRatings,
  chooseOption,
  closeScoringForm,
  COPY,
  ENCOUNTER_LOCAL,
  fieldControl,
  flagCheckbox,
  guardDialog,
  idempotencyKey,
  NEW_FORM_HASH,
  NEW_ID,
  neverSubmittedDraft,
  openScoringForm,
  PROGRAMS,
  rate,
  ratingGroup,
  scorePanel,
  setEncounter,
  settle,
  typeInto,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

const ID_PATTERN = /\bEV-\d+\b/;

// Transform the App's module graph once before the first test, outside any test's time limit
// (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await import('@/app/App.jsx');
}, 120000);

afterEach(() => {
  vi.restoreAllMocks();
  closeScoringForm();
});

function h1Text() {
  return pageH1s()
    .map((h) => h.textContent.trim())
    .join('|');
}

function describedText(control) {
  return (control?.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

/** The first link named `name` (the sidebar's My Work, the top bar's + New evaluation). */
function appLink(name) {
  return within(document.body).getAllByRole('link', { name })[0];
}

async function clickButton(app, root, name) {
  await app.user.click(within(root).getByRole('button', { name }));
  await settle(20);
}

/** The program change dialog, or null. */
function programDialog() {
  return [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => (d.textContent ?? '').includes(COPY.programChange)) ?? null;
}

// ---------------------------------------------------------------------------

describe('entering New evaluation', () => {
  // @spec UI-SCORE-LIFE-002, EVAL-CREATE-001, DATA-ID-007
  it('shows the heading "New evaluation" with no evaluation number when entered from another route', async () => {
    const app = await openScoringForm({ hash: '#/work' });
    await app.user.click(appLink(/New evaluation/));
    await settle(40);

    expect(window.location.hash).toBe(NEW_FORM_HASH);
    expect(h1Text()).toBe(COPY.newHeading);
    expect(mainRegion().textContent).not.toMatch(ID_PATTERN);
  });

  // @spec UI-SCORE-LIFE-005, EVAL-CREATE-002
  it('sends no write request and reserves no evaluation ID when the form opens', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await advance(5 * 60_000);
    await settle(20);

    expect(app.writes()).toEqual([]);
    // Only reads: GETs and the POST queries (the draft configuration, the shell's summaries).
    const nonReads = app.fake.requests.filter((r) => r.method !== 'GET' && !/\/queries\//.test(r.path) && !r.path.startsWith('/api/auth/'));
    expect(nonReads.map((r) => `${r.method} ${r.path}`)).toEqual([]);
    expect(mainRegion().textContent).not.toMatch(ID_PATTERN);
  });

  // @spec UI-SCORE-LIFE-003, EVAL-CREATE-017
  it('starts a fresh instance that carries no other draft state when entered from an open draft', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    expect(fieldControl('MRN')).toHaveValue(draft.content.mrn);
    expect(checkedRatings().length).toBeGreaterThan(0);

    await app.user.click(appLink(/New evaluation/));
    await settle(40);

    expect(window.location.hash).toBe(NEW_FORM_HASH);
    expect(h1Text()).toBe(COPY.newHeading);
    expect(fieldControl('MRN')).toHaveValue('');
    expect(fieldControl('Source reference')).toHaveValue('');
    expect(checkedRatings()).toEqual([]);
  });

  // @spec UI-SCORE-LIFE-003, EVAL-CREATE-017
  it('carries no content from an earlier visit to #/evaluations/new that was left without saving', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await typeInto(app.user, 'MRN', 'TST-FIRST-VISIT');
    await rate(app.user, 'L1', 4);

    await app.user.click(appLink('My Work'));
    await settle(20);
    const dialog = guardDialog();
    expect(dialog, 'the unsaved-changes guard asks first').not.toBeNull();
    await clickButton(app, dialog, 'Leave without saving');
    await settle(20);
    expect(window.location.hash).toBe('#/work');

    await app.user.click(appLink(/New evaluation/));
    await settle(40);
    expect(fieldControl('MRN')).toHaveValue('');
    expect(checkedRatings()).toEqual([]);
    expect(app.writes()).toEqual([]);
  });
});

describe('Call details on a new form', () => {
  // @spec UI-SCORE-LIFE-006
  it('places Program first, then Care Navigator, MRN, Encounter type, Encounter date and time and Source reference', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const labels = ['Program', 'Care Navigator', 'MRN', 'Encounter type', 'Encounter date and time', 'Source reference'];
    const controls = labels.map((name) => fieldControl(name));
    controls.forEach((control, i) => expect(control, labels[i]).not.toBeNull());
    const all = [...callDetails().querySelectorAll('*')];
    const order = controls.map((control) => all.indexOf(control));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  // @spec UI-SCORE-LIFE-007
  it('preselects the program when the QAS has exactly one active program', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH, programCodes: ['HAVEN'] });
    const program = fieldControl('Program');
    expect(program.textContent).toContain(PROGRAMS.HAVEN.name);
    expect(program.hasAttribute('data-placeholder')).toBe(false);
    expect(app.draftConfigRequests().map((r) => r.body?.programCode)).toContain('HAVEN');
    expect(ratingGroup('L1'), 'the rubric rows of the preselected program').not.toBeNull();
  });

  // @spec UI-SCORE-LIFE-007
  it('preselects nothing when the QAS has two active programs', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH, programCodes: ['HAVEN', 'NORTH'] });
    const program = fieldControl('Program');
    expect(program.textContent).not.toContain(PROGRAMS.HAVEN.name);
    expect(program.textContent).not.toContain(PROGRAMS.NORTH.name);
  });
});

describe('the encounter hint and the start save', () => {
  // @spec UI-SCORE-LIFE-008
  it('shows the start hint beside the encounter field on a new form and on a draft whose SLA has not started', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(describedText(fieldControl('Encounter date and time'))).toContain(COPY.startHint);
    closeScoringForm();

    const draft = neverSubmittedDraft({ sla: false });
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    expect(describedText(fieldControl('Encounter date and time'))).toContain(COPY.startHint);
  });

  // @spec UI-SCORE-LIFE-009
  it('queues the start save (a create) when a new form first holds a Program and a valid encounter, and not before', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await typeInto(app.user, 'MRN', 'TST-0042-1001');
    await advance(60_000);
    expect(app.creates(), 'a Program alone queues nothing').toHaveLength(0);

    await setEncounter(ENCOUNTER_LOCAL);
    await settle(20);
    const creates = app.creates();
    expect(creates).toHaveLength(1);
    expect(creates[0].body.programCode).toBe('HAVEN');
    expect(creates[0].body.content.encounterLocal).toBe(ENCOUNTER_LOCAL);
    expect(creates[0].body.content.mrn).toBe('TST-0042-1001');
    expect(creates[0].body.submit ?? false).toBe(false);
  });

  // @spec UI-SCORE-LIFE-009
  it('queues the start save (an update) when a draft without an SLA first holds a valid encounter', async () => {
    const draft = neverSubmittedDraft({ sla: false });
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    expect(app.writes()).toHaveLength(0);

    await setEncounter(ENCOUNTER_LOCAL);
    await settle(20);
    const updates = app.actions(draft.id, 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].body.baseVersion).toBe(draft.version);
    expect(updates[0].body.content.encounterLocal).toBe(ENCOUNTER_LOCAL);
    expect(app.creates()).toHaveLength(0);
  });

  // @spec UI-SCORE-LIFE-010
  it('shows "SLA started {time}: due {deadline}" beside the encounter field in the attempt calendar zone', async () => {
    // The attempt's calendar is in Chicago while the organization is in New York: started 13:00Z, due 22:00Z.
    const draft = neverSubmittedDraft({ calendarTimeZone: 'America/Chicago' });
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    const hint = describedText(fieldControl('Encounter date and time'));
    const match = /SLA started (.+?): due (.+?)(?:$|\.|\s{2})/.exec(hint);
    expect(match, `hint: ${hint}`).not.toBeNull();
    expect(match[1]).toMatch(/8:00\sAM/);
    expect(match[1]).toContain('CDT');
    expect(match[2]).toMatch(/5:00\sPM/);
    expect(match[2]).toContain('CDT');
    // The field's own time-zone suffix reads the evaluation's zone (EDT, Call Details); the SLA hint never does.
    expect(match[0]).not.toContain('EDT');
    expect(hint).not.toContain(COPY.startHint);
  });
});

describe('the first committed save', () => {
  // @spec UI-SCORE-LIFE-011, UI-SCORE-LIFE-012, EVAL-CREATE-001, DATA-ID-007
  it('replaces the URL with #/evaluations/{id} by history replace and shows the returned ID in the header', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await typeInto(app.user, 'MRN', 'TST-0042-1002');
    const lengthBefore = window.history.length;
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    expect(h1Text()).toBe(COPY.newHeading);

    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);

    expect(window.location.hash).toBe(`#/evaluations/${NEW_ID}`);
    expect(window.history.length).toBe(lengthBefore);
    expect(push.mock.calls.some((call) => String(call[2] ?? '').includes(NEW_ID)), 'no history push').toBe(false);
    expect(replace.mock.calls.some((call) => String(call[2] ?? '').endsWith(`#/evaluations/${NEW_ID}`)), 'a history replace').toBe(true);
    expect(pageH1s()).toHaveLength(1);
    expect(h1Text()).toContain(NEW_ID);
    expect(h1Text()).not.toContain(COPY.newHeading);
  });

  // @spec UI-SCORE-LIFE-029
  it('keeps the same form instance through the replace, without remounting or running the guards', async () => {
    expect(PAGE_COMPONENTS['evaluations.new'], 'both routes render the evaluation page (G62)').toBe(EvaluationPage);
    expect(PAGE_COMPONENTS.evaluation).toBe(EvaluationPage);

    const pending = deferred();
    const app = await openScoringForm({ hash: NEW_FORM_HASH, createResponders: [pending] });
    await typeInto(app.user, 'MRN', 'TST-0042-1003');
    const mrnBefore = fieldControl('MRN');
    await setEncounter(ENCOUNTER_LOCAL);
    expect(app.creates()).toHaveLength(1);

    // Typed while the create is in flight: not part of the create, so the form stays dirty afterwards.
    await typeInto(app.user, 'Source reference', 'REC-77310');
    await act(async () => pending.release(app.acceptCreate));
    await settle(40);

    expect(window.location.hash).toBe(`#/evaluations/${NEW_ID}`);
    expect(fieldControl('MRN'), 'the same input element: no remount').toBe(mrnBefore);
    expect(fieldControl('MRN')).toHaveValue('TST-0042-1003');
    expect(fieldControl('Source reference')).toHaveValue('REC-77310');
    expect(guardDialog(), 'no unsaved-changes guard on the same-form replace').toBeNull();
    // Still the same instance and queue: the created record is never created a second time.
    await settle(40);
    expect(app.creates()).toHaveLength(1);
  });

  // @spec UI-SCORE-LIFE-029
  it('keeps the instance and its unsaved input when step is added and removed, without the unsaved-changes guard', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await typeInto(app.user, 'Source reference', 'REC-55120');

    await app.navigateTo(`#/evaluations/${draft.id}?step=review`);
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe(`#/evaluations/${draft.id}?step=review`);

    await app.navigateTo(`#/evaluations/${draft.id}`);
    expect(guardDialog()).toBeNull();
    expect(fieldControl('Source reference')).toHaveValue('REC-55120');
    expect(fieldControl('MRN')).toHaveValue(draft.content.mrn);
  });
});

describe('changing the program before creation', () => {
  async function ratedTwoProgramForm() {
    const app = await openScoringForm({ hash: NEW_FORM_HASH, programCodes: ['HAVEN', 'NORTH'] });
    await chooseOption(app.user, fieldControl('Program'), PROGRAMS.HAVEN.name);
    await rate(app.user, 'L1', 5);
    await app.user.click(flagCheckbox('RF-04'));
    await settle(10);
    expect(checkedRatings()).toHaveLength(1);
    expect(flagCheckbox('RF-04')).toBeChecked();
    await chooseOption(app.user, fieldControl('Program'), PROGRAMS.NORTH.name);
    return app;
  }

  // @spec UI-SCORE-LIFE-013
  it('opens a ConfirmDialog: "Changing the program clears all ratings and flags."', async () => {
    const app = await ratedTwoProgramForm();
    const dialog = programDialog();
    expect(dialog, 'the program change dialog').not.toBeNull();
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.textContent).toContain(COPY.programChange);
    expect(app.writes()).toEqual([]);
  });

  // @spec UI-SCORE-LIFE-014
  it('clears every rating and flag when the change is confirmed', async () => {
    const app = await ratedTwoProgramForm();
    const dialog = programDialog();
    const confirm = within(dialog)
      .getAllByRole('button')
      .find((b) => b.textContent.trim() !== 'Cancel');
    await app.user.click(confirm);
    await settle(40);

    expect(programDialog()).toBeNull();
    expect(fieldControl('Program').textContent).toContain(PROGRAMS.NORTH.name);
    expect(app.draftConfigRequests().map((r) => r.body?.programCode)).toContain('NORTH');
    // L1 and RF-04 are offered by both programs, so a kept value would still show.
    expect(ratingGroup('L1')).not.toBeNull();
    expect(checkedRatings()).toEqual([]);
    expect(flagCheckbox('RF-04')).not.toBeChecked();
  });

  // @spec UI-SCORE-LIFE-028
  it('keeps the previous program, ratings and flags when the change is cancelled', async () => {
    const app = await ratedTwoProgramForm();
    await clickButton(app, programDialog(), 'Cancel');

    expect(programDialog()).toBeNull();
    expect(fieldControl('Program').textContent).toContain(PROGRAMS.HAVEN.name);
    expect(checkedRatings()).toHaveLength(1);
    expect(within(ratingGroup('L1')).getByRole('radio', { name: /^5(\b|:)/ })).toBeChecked();
    expect(flagCheckbox('RF-04')).toBeChecked();
  });
});

describe('the first program choice', () => {
  // @spec UI-SCORE-LIFE-030
  it('applies the first Program choice on a form that holds no program without a confirmation', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH, programCodes: ['HAVEN', 'NORTH'] });
    await chooseOption(app.user, fieldControl('Program'), PROGRAMS.HAVEN.name);
    await settle(20);

    expect(programDialog(), 'no confirmation for the first choice').toBeNull();
    expect(fieldControl('Program').textContent).toContain(PROGRAMS.HAVEN.name);
    expect(app.draftConfigRequests().map((r) => r.body?.programCode)).toContain('HAVEN');
    expect(ratingGroup('L1'), 'the rubric rows of the chosen program').not.toBeNull();
    expect(app.writes()).toEqual([]);
  });
});

describe('the Program once the evaluation exists', () => {
  // @spec UI-SCORE-LIFE-015, UI-DS-PAGE-007
  it('shows the Program of a draft as definition-list text with the hint "Program cannot change after the first save"', async () => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    expect(fieldControl('Program'), 'no control labelled Program').toBeNull();
    const term = [...callDetails().querySelectorAll('dt')].find((dt) => dt.textContent.trim() === 'Program');
    expect(term, 'a dt "Program"').toBeTruthy();
    const value = term.nextElementSibling;
    expect(value?.tagName).toBe('DD');
    expect(value.textContent).toMatch(/Haven|HAVEN/);
    expect(value.querySelector('input, select, textarea, button, [role="combobox"]'), 'no control inside the value').toBeNull();
    expect(callDetails().textContent).toContain(COPY.programLocked);
  });

  // @spec UI-SCORE-LIFE-015, UI-DS-PAGE-007
  it('locks the Program to text after the first committed save of a new form', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    expect(fieldControl('Program')).not.toBeNull();
    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);
    expect(app.creates()).toHaveLength(1);
    expect(fieldControl('Program')).toBeNull();
    expect(callDetails().textContent).toContain(COPY.programLocked);
  });
});

describe('the create intent key', () => {
  // @spec UI-SCORE-LIFE-004
  it('sends each create with an Idempotency-Key and generates a new key for a create after a final failure', async () => {
    const app = await openScoringForm({
      hash: NEW_FORM_HASH,
      createResponders: [replyError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {}, {})],
    });
    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);
    const [first] = app.creates();
    expect(idempotencyKey(first), 'the first create carries a key').toBeTruthy();

    await clickButton(app, scorePanel(), 'Save draft');
    await settle(40);
    const creates = app.creates();
    expect(creates).toHaveLength(2);
    expect(idempotencyKey(creates[1])).toBeTruthy();
    expect(idempotencyKey(creates[1])).not.toBe(idempotencyKey(first));
  });

  // @spec UI-SCORE-LIFE-004
  it('generates a new key for a create carrying changed content after a final failure', async () => {
    const app = await openScoringForm({
      hash: NEW_FORM_HASH,
      createResponders: [replyError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.')],
    });
    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);
    await typeInto(app.user, 'MRN', 'TST-0042-1004');
    await clickButton(app, scorePanel(), 'Save draft');
    await settle(40);
    const [first, second] = app.creates();
    expect(second.body.content.mrn).toBe('TST-0042-1004');
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });

  // @spec UI-SCORE-LIFE-004
  it('reuses the key only for a retry of the unsettled create with the identical body', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH, createResponders: [networkError()] });
    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);
    const [first] = app.creates();

    await clickButton(app, scorePanel(), 'Retry');
    await settle(40);
    const creates = app.creates();
    expect(creates).toHaveLength(2);
    expect(idempotencyKey(creates[1])).toBe(idempotencyKey(first));
    expect(creates[1].body).toEqual(first.body);
    expect(window.location.hash).toBe(`#/evaluations/${NEW_ID}`);
  });
});

describe('Save draft and the unsaved-changes guard', () => {
  // @spec UI-SCORE-LIFE-023
  it('queues a save when Save draft in the score panel is selected', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await typeInto(app.user, 'MRN', 'TST-0042-2001');
    expect(app.writes()).toHaveLength(0);

    await clickButton(app, scorePanel(), 'Save draft');
    await settle(40);
    const updates = app.actions(draft.id, 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].body.baseVersion).toBe(draft.version);
    expect(updates[0].body.content.mrn).toBe('TST-0042-2001');
    expect(idempotencyKey(updates[0])).toBeTruthy();
  });

  // @spec UI-SCORE-LIFE-025, UI-SCORE-LIFE-026, UI-NAV-DIRTY-003
  it('registers with the unsaved-changes guard: a dirty form asks before an in-app navigation, and Stay keeps the input', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await typeInto(app.user, 'MRN', 'TST-0042-2002');

    await app.user.click(appLink('My Work'));
    await settle(20);
    const dialog = guardDialog();
    expect(dialog, 'the guard dialog').not.toBeNull();
    await clickButton(app, dialog, 'Stay');
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe(`#/evaluations/${draft.id}`);
    expect(fieldControl('MRN')).toHaveValue('TST-0042-2002');
  });

  // @spec UI-SCORE-LIFE-026
  it('is clean again when the content returns to the confirmed content', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await typeInto(app.user, 'MRN', 'TST-0042-2003');
    await typeInto(app.user, 'MRN', draft.content.mrn);

    await app.user.click(appLink('My Work'));
    await settle(20);
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // The confirmed state is the new baseline: an edit after the save is dirty, and typing the saved value back is clean.
  // @spec UI-SCORE-LIFE-026, UI-NAV-DIRTY-021
  it('is clean after a save the server confirms, and dirty for an edit made after it', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await typeInto(app.user, 'MRN', 'TST-0042-2004');
    await clickButton(app, scorePanel(), 'Save draft');
    await settle(40);
    expect(app.actions(draft.id, 'update')).toHaveLength(1);

    await typeInto(app.user, 'MRN', 'TST-0042-2099');
    await app.user.click(appLink('My Work'));
    await settle(20);
    const dialog = guardDialog();
    expect(dialog, 'an edit after the confirmed save is dirty').not.toBeNull();
    await app.user.click(within(dialog).getByRole('button', { name: 'Stay' }));
    await settle(20);
    expect(window.location.hash).toBe(`#/evaluations/${draft.id}`);

    await typeInto(app.user, 'MRN', 'TST-0042-2004');
    await app.user.click(appLink('My Work'));
    await settle(20);
    expect(guardDialog(), 'nothing differs from the confirmed state').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-SCORE-QUEUE-037
  it('stores a field cleared to empty text as null: clearing a saved value is dirty and saves null, and text typed into an empty field and deleted is clean', async () => {
    const draft = neverSubmittedDraft();
    expect(draft.content.sourceReference ?? null, 'the fixture draft has no source reference').toBeNull();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    await app.user.clear(fieldControl('MRN'));
    await settle(10);
    await clickButton(app, scorePanel(), 'Save draft');
    await settle(40);
    const updates = app.actions(draft.id, 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].body.content).toEqual({ mrn: null });

    await app.user.type(fieldControl('Source reference'), 'R');
    await app.user.clear(fieldControl('Source reference'));
    await settle(10);
    await app.user.click(appLink('My Work'));
    await settle(20);
    expect(guardDialog(), 'an emptied field equals the stored null').toBeNull();
    expect(window.location.hash).toBe('#/work');
    expect(app.actions(draft.id, 'update')).toHaveLength(1);
  });

  // @spec UI-SCORE-LIFE-027
  it('performs no periodic autosave: a dirty draft sends nothing until the user saves', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await typeInto(app.user, 'MRN', 'TST-0042-2005');
    await rate(app.user, 'L3', 4);

    await advance(15 * 60_000);
    await settle(20);
    expect(app.writes()).toEqual([]);

    await clickButton(app, scorePanel(), 'Save draft');
    await settle(40);
    expect(app.writes()).toHaveLength(1);
    await advance(15 * 60_000);
    expect(app.writes()).toHaveLength(1);
  });

  // @spec UI-SCORE-LIFE-027
  it('sends the start save once on a new form and nothing more while later edits wait for an explicit save', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);
    expect(app.writes()).toHaveLength(1);

    await typeInto(app.user, 'Source reference', 'REC-90021');
    await advance(15 * 60_000);
    await settle(20);
    expect(app.writes()).toHaveLength(1);
  });
});
