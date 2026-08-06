// App-level tests for the scoring form in rework mode (build slice 5,
// sub-slice 5b, area A7): src/scoring/ScoringForm.jsx hosted by
// src/evaluation/EvaluationPage.jsx for the assigned QAS on a `returned`
// evaluation (`isScoreHosted` in src/evaluation/RecordColumn.jsx includes
// `returned`). Covered here: the score layout for a returned record, the
// header "Rework of {ID} (version {n})" with the Returned for Rework
// StatusPill, the rework banner (QA Lead return with the frozen return reason
// code labels beside their targets and the rework deadline; Administrator
// reopening with the reopening reason and the deadline), the version
// comparison line under it, the main-column order with the banner at element
// ID `rework-reason` (decisions-5 G123), every field but Program editable,
// the "Flagged for rework" tags on Call details fields and rubric rows with
// the outlined row, the encounter hint, the SlaChip of the open QAS Rework
// attempt, and the Rework draft saved toast on Save draft and Ctrl+S.
//
// Staged under tests/_pending/unit/scoring/; the 5b pre-flight moves it to
// tests/unit/scoring/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Lifecycle in
// the Form, the `returned` and Save draft rows; Layout; Call Details; Rubric
// Rows; Score Panel), docs/intent/workspace-ui/evaluation-page/
// evaluation-page-design.md (Page Modes: score mode), the evaluation-workflow
// design (Rework; `reviewDecisions[].returnReasonCodes` frozen as `{ code,
// labelSnapshot, target }`), decisions-5 G123 (the banner's element ID) and
// the 5b A7 plan notes in docs/research/slice5/slice5-plan.json.
//
// Contract choices where the designs leave the detail open:
//   - "version {n}" in the header is the evaluation's current version number,
//     the version that was returned (2 in the fixtures);
//   - the rework banner is the element with ID `rework-reason` (G123); its
//     date is UI-DS's date variant ("Oct 7, 2026"); the deadline holds the
//     date and time of the open qas_rework attempt's deadline ("Oct 8" and
//     "6:00 PM", in any UI-DS variant);
//   - a return reason code label is "beside its target" when the innermost
//     banner element holding the label also holds the target's text (the
//     rubric code, the header field label, or "Whole evaluation") and no
//     other code's label;
//   - a Call details field's "Flagged for rework" tag is in its label, in its
//     accessible description, or in the field wrapper (the smallest ancestor
//     holding the control and its label and no other control);
//   - a rubric row is the element with `data-rubric-code` (as RubricRow.jsx
//     renders it); "outlined" means its class list holds an `outline` or
//     `ring` utility that an unflagged row's does not;
//   - the toast is page text (the App's toast region) read right after the
//     save returns.
//
// The App is the black box (tests/unit/helpers/rework-fixtures.js
// openReworkForm over openScoringForm), fake timers at START_ISO (Thursday
// 2026-10-08 12:00 EDT, 16:00Z).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { render, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { fieldIdForPath } from '../../../src/scoring/fieldPaths.js';
import { SlaChip } from '../../../src/ui/SlaChip.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { advance, replyError } from '../../helpers/server/boot-fake-api.js';
import { mainRegion, pageH1s, pageHeader, PEOPLE, precedes, squash, TEXT } from '../../helpers/ui/evaluation-projections.js';
import {
  COPY_REWORK,
  EARLIER_ROUND_CODES,
  openReworkForm,
  RETURN_REASON_CODES,
  returnedEvaluation,
  reworkBanner,
  WORKING_MRN,
} from '../helpers/rework-fixtures.js';
import {
  callDetails,
  closeScoringForm,
  COPY,
  EVAL_ID,
  fieldControl,
  flagCheckbox,
  rate,
  ratingGroup,
  scorePanel,
  scoringFormRoot,
  sectionHeading,
  settle,
  START_ISO,
  typeInto,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

afterEach(() => {
  vi.restoreAllMocks();
  closeScoringForm();
});

// ---------------------------------------------------------------------------
// DOM readers

/** Text with whitespace runs collapsed (JS `\s` also matches the ICU spaces before AM/PM). */
function norm(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function bodyText() {
  return norm(document.body.textContent);
}

function h1Text() {
  return pageH1s()
    .map((h) => norm(h.textContent))
    .join('|');
}

function describedText(control) {
  return (control?.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

function isDisabled(el) {
  return Boolean(el?.disabled) || el?.getAttribute('aria-disabled') === 'true' || el?.getAttribute('aria-readonly') === 'true' || Boolean(el?.readOnly);
}

const CONTROL_SELECTOR = 'input, textarea, select, [role="combobox"], [role="radiogroup"], [role="checkbox"]';

/** True when the Call details field labelled `label` carries the "Flagged for rework" tag. */
function fieldFlagged(label) {
  const control = fieldControl(label);
  if (!control) throw new Error(`No field labelled ${label}`);
  const labelEl = control.labels?.[0] ?? (control.id ? document.querySelector(`label[for="${control.id}"]`) : null);
  let wrapper = control.parentElement;
  while (wrapper && labelEl && !wrapper.contains(labelEl)) wrapper = wrapper.parentElement;
  const ownWrapper = wrapper && wrapper.querySelectorAll(CONTROL_SELECTOR).length <= 1 ? wrapper : null;
  return [describedText(control), labelEl?.textContent, ownWrapper?.textContent].some((text) => norm(text).includes(COPY_REWORK.flagged));
}

function rubricRow(code) {
  return mainRegion().querySelector(`[data-rubric-code="${code}"]`);
}

function outlineClasses(el) {
  return [...(el?.classList ?? [])].filter((name) => /(^|:)(outline|ring)(-|$)/.test(name));
}

/** The innermost element inside `root` whose text holds every one of `texts`. */
function innermostHolding(root, texts) {
  const hits = [...(root?.querySelectorAll('*') ?? [])].filter((el) => texts.every((t) => norm(el.textContent).includes(t)));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The reference SlaChip's text for `attempt` at `now`. */
function slaChipText(attempt, now) {
  const { container, unmount } = render(
    <TooltipProvider>
      <SlaChip attempt={attempt} now={now} />
    </TooltipProvider>,
  );
  const text = norm(container.querySelector('[data-slot="sla-chip"]')?.textContent);
  unmount();
  return text;
}

/** The form's main column: the child of the scoring form root that holds the Call details heading. */
function formColumn() {
  const heading = sectionHeading(COPY.callDetails);
  return [...(scoringFormRoot()?.children ?? [])].find((child) => child.contains(heading)) ?? null;
}

async function clickSaveDraft(app) {
  await app.user.click(within(scorePanel()).getByRole('button', { name: 'Save draft' }));
  await settle(40);
}

/** "due {deadline}" with the deadline Thursday 2026-10-08 18:00 EDT, in any UI-DS variant. */
const TOAST = /Rework draft saved\. Still returned for rework, due [^.]*Oct 8[^.]*6:00 PM/;

// ---------------------------------------------------------------------------

describe('the score layout for a returned evaluation', () => {
  // @spec UI-PAGE-MODE-010
  it('renders the scoring form in the left column and the score panel in the right column for the assigned QAS', async () => {
    const app = await openReworkForm();

    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('score');
    const form = formColumn();
    const panel = scorePanel();
    expect(scoringFormRoot(), 'the scoring form root').not.toBeNull();
    expect(form, 'the form column').not.toBeNull();
    expect(panel, 'the score panel aside').not.toBeNull();
    expect(form.contains(panel), 'the panel sits outside the form column').toBe(false);
    expect(precedes(form, panel), 'the form column comes first (left)').toBe(true);
    // The form holds the working copy, not the read layout's record sections.
    expect(fieldControl('MRN')).toHaveValue(WORKING_MRN);
    expect(mainRegion().querySelector('#decision'), 'no read-layout record section').toBeNull();
    expect(app.record.status).toBe('returned');
  });
});

describe('the rework header and banner', () => {
  // @spec UI-SCORE-LIFE-016
  it('reads "Rework of {evaluation ID} (version {n})" in the page header', async () => {
    const app = await openReworkForm();
    expect(pageH1s()).toHaveLength(1);
    expect(h1Text()).toBe(`Rework of ${EVAL_ID} (version ${app.record.currentVersionNumber})`);
    expect(h1Text()).toBe(`Rework of ${EVAL_ID} (version 2)`);
  });

  // @spec UI-SCORE-LIFE-017
  it('shows the StatusPill "Returned for Rework" in the header', async () => {
    await openReworkForm();
    const header = pageHeader();
    expect(header, 'the page header').not.toBeNull();
    expect(norm(header.textContent)).toContain(COPY_REWORK.statusPill);
    // The pill itself: an element reading exactly the label, with its stage icon.
    const pill = [...header.querySelectorAll('span')].find((s) => norm(s.textContent) === COPY_REWORK.statusPill && s.querySelector('svg'));
    expect(pill, 'the StatusPill element').toBeDefined();
  });

  // @spec UI-SCORE-LIFE-018, EVAL-REWORK-001, EVAL-REWORK-003
  it('shows "Returned by {QA Lead} on {date}: {reason}", then each frozen return reason label beside its target, and the rework deadline', async () => {
    await openReworkForm();
    const banner = reworkBanner();
    expect(banner, 'the rework banner #rework-reason').not.toBeNull();
    const text = norm(banner.textContent);
    expect(text).toContain(`Returned by ${PEOPLE.qa_lead.name} on Oct 7, 2026: ${TEXT.secondReturnReason}`);

    const targetText = { L2: 'L2', 'content.mrn': 'MRN', null: COPY_REWORK.wholeEvaluation };
    const otherLabels = (code) => RETURN_REASON_CODES.filter((c) => c !== code).map((c) => c.labelSnapshot);
    for (const code of RETURN_REASON_CODES) {
      const beside = innermostHolding(banner, [code.labelSnapshot, targetText[String(code.target)]]);
      expect(beside, `${code.labelSnapshot} beside ${targetText[String(code.target)]}`).not.toBeNull();
      for (const other of otherLabels(code)) expect(norm(beside.textContent), `${code.labelSnapshot} stands alone`).not.toContain(other);
      // The labels follow the reason.
      expect(text.indexOf(code.labelSnapshot)).toBeGreaterThan(text.indexOf(TEXT.secondReturnReason));
    }
    // Only this round's codes, as frozen on its decision.
    for (const earlier of EARLIER_ROUND_CODES) expect(text).not.toContain(earlier.labelSnapshot);

    // The open qas_rework attempt's deadline: Thursday 2026-10-08 18:00 EDT.
    expect(text).toMatch(/Oct 8/);
    expect(text).toMatch(/6:00 PM/);
  });

  // @spec UI-SCORE-LIFE-019, EVAL-REWORK-002, EVAL-REWORK-003
  it("shows the Administrator's reopening reason with the rework deadline when the round came from a reopening", async () => {
    await openReworkForm({ record: returnedEvaluation({ origin: 'administrator_reopening' }) });
    const banner = reworkBanner();
    expect(banner, 'the rework banner #rework-reason').not.toBeNull();
    const text = norm(banner.textContent);
    expect(text).toContain(TEXT.reopenReason);
    expect(text).toMatch(/Oct 8/);
    expect(text).toMatch(/6:00 PM/);
    // A reopening records no QA Lead judgement: no return reason labels.
    for (const code of [...RETURN_REASON_CODES, ...EARLIER_ROUND_CODES]) expect(text).not.toContain(code.labelSnapshot);
    expect(text).not.toContain(COPY_REWORK.wholeEvaluation);
  });

  // @spec UI-SCORE-LIFE-020
  it('shows "Every change you make is shown to the QA Lead in the version comparison." under the rework banner', async () => {
    await openReworkForm();
    const banner = reworkBanner();
    const line = innermostHolding(mainRegion(), [COPY_REWORK.comparisonLine]);
    expect(line, 'the comparison line').not.toBeNull();
    expect(banner.contains(line) || precedes(banner, line), 'the line is in or after the banner').toBe(true);
    expect(precedes(line, sectionHeading(COPY.callDetails)), 'the line is above Call details').toBe(true);
  });
});

describe('the main column order', () => {
  // @spec UI-SCORE-LAYOUT-001
  it('orders header, the rework banner (#rework-reason), Call details, Red Flags and Critical Failures, the rubric rows and the overall comment', async () => {
    await openReworkForm();
    const h1 = pageH1s()[0];
    const banner = reworkBanner();
    const call = sectionHeading(COPY.callDetails);
    const flags = sectionHeading(COPY.flagsHeading);
    const groups = within(mainRegion()).queryAllByRole('radiogroup', { name: /^Rating for / });
    const comment = within(mainRegion()).queryByLabelText(COPY.overallComment, { exact: true });
    expect(banner, 'the banner carries the element ID rework-reason').not.toBeNull();
    expect(mainRegion().contains(banner)).toBe(true);
    expect(groups).toHaveLength(3);
    expect(comment, 'Overall comment').not.toBeNull();

    expect(precedes(h1, banner), 'header before the banner').toBe(true);
    expect(precedes(banner, call), 'banner before Call details').toBe(true);
    expect(precedes(call, flags), 'Call details before the flags').toBe(true);
    for (const group of groups) expect(precedes(flags, group), 'flags before every rubric').toBe(true);
    expect(precedes(groups.at(-1), comment), 'the overall comment last').toBe(true);
  });
});

describe('the rework_reason focus region (G123)', () => {
  // The evaluation_returned_for_rework notification links with focus rework_reason; in score mode it lands on the banner.
  // @spec UI-SCORE-LAYOUT-007, UI-PAGE-RECORD-035, NOTIF-LINK-003
  it('lands focus=rework_reason on the rework banner, highlighted, without the earlier-step or unknown-section notice', async () => {
    const record = returnedEvaluation();
    await openReworkForm({ record, hash: `#/evaluations/${record.id}?focus=rework_reason` });
    await advance(10);
    await settle(10);

    const banner = reworkBanner();
    expect(banner, 'the rework banner #rework-reason').not.toBeNull();
    expect(mainRegion().contains(banner)).toBe(true);
    // The scoring form's banner, not the read layout's Rework rounds section of the same ID.
    expect(norm(banner.textContent)).toContain(`Returned by ${PEOPLE.qa_lead.name} on Oct 7, 2026: ${TEXT.secondReturnReason}`);
    expect(scoringFormRoot(), 'the scoring form hosts the returned record').not.toBeNull();
    expect(precedes(banner, sectionHeading(COPY.callDetails)), 'the banner sits above Call details').toBe(true);
    expect(banner.hasAttribute('data-highlighted'), '#rework-reason is highlighted').toBe(true);
    expect(mainRegion().textContent).not.toMatch(/This notification is about an earlier step/);
    expect(mainRegion().textContent).not.toContain('The link pointed to a section that does not exist.');
  });
});

describe('what rework may change', () => {
  // @spec UI-SCORE-LIFE-021
  it('allows editing of every Call details field but Program, ratings, comments, evidence, N/A justifications, flags and the overall comment', async () => {
    const app = await openReworkForm();
    for (const label of ['Care Navigator', 'MRN', 'Encounter type', 'Encounter date and time', 'Source reference']) {
      const control = fieldControl(label);
      expect(control, label).not.toBeNull();
      expect(isDisabled(control), `${label} is editable`).toBe(false);
    }
    for (const code of ['L1', 'L2', 'L3']) {
      const radios = within(ratingGroup(code)).getAllByRole('radio');
      expect(radios.some(isDisabled), `${code} ratings are editable`).toBe(false);
    }
    // L2 is rated 2: its comment and evidence are shown.
    for (const path of ['content.results.L2.comment', 'content.results.L2.evidenceTimestamp']) {
      const control = document.getElementById(fieldIdForPath(path));
      expect(control, path).not.toBeNull();
      expect(isDisabled(control), `${path} is editable`).toBe(false);
    }
    // N/A reveals the justification, editable.
    await rate(app.user, 'L1', 'N/A');
    const justification = document.getElementById(fieldIdForPath('content.results.L1.naJustification'));
    expect(justification, 'the L1 N/A justification').not.toBeNull();
    expect(isDisabled(justification)).toBe(false);
    // Flags: every offered flag's checkbox, and the selected RF-04's evidence and comment.
    for (const code of ['CF-01', 'RF-04', 'RF-07']) expect(isDisabled(flagCheckbox(code)), `${code} is selectable`).toBe(false);
    for (const path of ['content.flags.RF-04.evidenceTimestamp', 'content.flags.RF-04.comment']) {
      const control = document.getElementById(fieldIdForPath(path));
      expect(control, path).not.toBeNull();
      expect(isDisabled(control), `${path} is editable`).toBe(false);
    }
    const overall = within(mainRegion()).getByLabelText(COPY.overallComment, { exact: true });
    expect(isDisabled(overall)).toBe(false);

    // An edit reaches the server as a rework save.
    await typeInto(app.user, 'Source reference', 'REC-55117');
    await clickSaveDraft(app);
    const updates = app.actions(EVAL_ID, 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].body.content.sourceReference).toBe('REC-55117');
  });

  // @spec UI-SCORE-LIFE-022
  it('shows the Program as text with no control', async () => {
    await openReworkForm();
    expect(fieldControl('Program'), 'no control labelled Program').toBeNull();
    const term = [...callDetails().querySelectorAll('dt')].find((dt) => norm(dt.textContent) === 'Program');
    expect(term, 'a dt "Program"').toBeTruthy();
    const value = term.nextElementSibling;
    expect(value?.tagName).toBe('DD');
    expect(value.textContent).toMatch(/Haven|HAVEN/);
    expect(value.querySelector('input, select, textarea, button, [role="combobox"]'), 'no control inside the value').toBeNull();
  });
});

describe('rework targets in place', () => {
  // @spec UI-SCORE-CALL-021, EVAL-REWORK-003
  it('tags each Call details field whose header path is a rework target "Flagged for rework", and no other field', async () => {
    await openReworkForm();
    expect(fieldFlagged('MRN'), 'MRN (content.mrn) is a target').toBe(true);
    for (const label of ['Care Navigator', 'Encounter type', 'Encounter date and time', 'Source reference']) {
      expect(fieldFlagged(label), `${label} is not a target`).toBe(false);
    }
  });

  // @spec UI-SCORE-RUBRIC-022, EVAL-REWORK-003
  it('tags each rubric that is a rework target "Flagged for rework" and outlines its row', async () => {
    await openReworkForm();
    const flagged = rubricRow('L2');
    const plain = rubricRow('L1');
    expect(flagged, 'the L2 row').not.toBeNull();
    expect(plain, 'the L1 row').not.toBeNull();
    expect(norm(flagged.textContent)).toContain(COPY_REWORK.flagged);
    expect(norm(plain.textContent)).not.toContain(COPY_REWORK.flagged);
    expect(norm(rubricRow('L3').textContent)).not.toContain(COPY_REWORK.flagged);

    const extra = outlineClasses(flagged).filter((name) => !outlineClasses(plain).includes(name));
    expect(extra.length, 'the flagged row carries an outline the plain row does not').toBeGreaterThan(0);
  });

  // @spec UI-SCORE-CALL-016
  it('shows "Changing the encounter does not move the SLA deadline." on the Encounter date and time field', async () => {
    await openReworkForm();
    const encounter = fieldControl('Encounter date and time');
    expect(encounter).toHaveAccessibleDescription(expect.stringContaining(COPY_REWORK.encounterHint));
  });
});

describe('the SLA row', () => {
  // @spec UI-SCORE-PANEL-015
  it('shows a SlaChip for the open QAS Rework attempt', async () => {
    const app = await openReworkForm();
    const attempt = app.record.activeAttempt;
    expect(attempt.stageType).toBe('qas_rework');
    const chip = scorePanel()?.querySelector('[data-slot="score-panel-sla"] [data-slot="sla-chip"]');
    expect(chip, 'the panel SlaChip').not.toBeNull();
    expect(norm(chip.textContent)).toContain(slaChipText(attempt, START_ISO));
    expect(norm(scorePanel().textContent)).not.toContain(COPY.slaNotStarted);
  });
});

describe('saving a rework draft', () => {
  // @spec UI-SCORE-LIFE-024
  it('shows "Rework draft saved. Still returned for rework, due {deadline}." after Save draft succeeds', async () => {
    const app = await openReworkForm();
    await typeInto(app.user, 'Source reference', 'REC-55117');
    expect(bodyText()).not.toMatch(TOAST);

    await clickSaveDraft(app);
    expect(app.actions(EVAL_ID, 'update')).toHaveLength(1);
    expect(app.server.records.get(EVAL_ID).status, 'the server kept it returned').toBe('returned');
    expect(bodyText()).toMatch(TOAST);
    // Still in rework mode.
    expect(h1Text()).toBe(`Rework of ${EVAL_ID} (version 2)`);
  });

  // @spec UI-SCORE-LIFE-024
  it('shows the same toast after Ctrl+S succeeds', async () => {
    const app = await openReworkForm();
    const overall = within(mainRegion()).getByLabelText(COPY.overallComment, { exact: true });
    await app.user.type(overall, ' Rechecked against the call.');
    await settle(20);

    await app.user.keyboard('{Control>}s{/Control}');
    await settle(40);
    expect(app.actions(EVAL_ID, 'update')).toHaveLength(1);
    expect(bodyText()).toMatch(TOAST);
  });

  // @spec UI-SCORE-LIFE-024
  it('shows "Rework draft saved. Still returned for rework." with no deadline when no qas_rework attempt is open', async () => {
    // A scored record carries its first encounter entry, so the first edit sends no start save.
    const record = returnedEvaluation({ activeAttempt: null, encounterFirstEnteredAtIso: '2026-10-05T14:00:00.000Z' });
    const app = await openReworkForm({ record });
    await typeInto(app.user, 'Source reference', 'REC-55117');
    await clickSaveDraft(app);
    expect(app.actions(EVAL_ID, 'update')).toHaveLength(1);
    expect(squash(bodyText())).toContain(squash('Rework draft saved. Still returned for rework.'));
    expect(bodyText()).not.toMatch(/Still returned for rework, due/);
  });

  // @spec UI-SCORE-LIFE-024
  it('shows no rework toast when the save fails', async () => {
    const app = await openReworkForm({ actionResponders: { update: [replyError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {}, {})] } });
    await typeInto(app.user, 'Source reference', 'REC-55117');
    await clickSaveDraft(app);
    expect(app.actions(EVAL_ID, 'update')).toHaveLength(1);
    expect(squash(bodyText())).not.toContain(squash(COPY_REWORK.toastStart));
  });
});
