// App-level tests for the scoring form's flags section (build slice 4,
// sub-slice 4b, area B4): src/scoring/FlagsSection.jsx inside
// src/scoring/ScoringForm.jsx. The flags offered by the pinned draft
// configuration, titled "Red Flags and Critical Failures" and grouped by
// kind; each a checkbox showing code, name, severity and linked rubric code;
// selecting any flag reveals its Required evidence timestamp and comment
// Textarea; deselecting a flag whose fields hold text asks "Remove {code} and
// its evidence?" and confirm or cancel act on it; the score panel's
// effective severity follows the selection at once, matching the shared
// computeEffectiveSeverity; the overall comment's Required styling follows
// the flags too.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Flags,
// Overall Comment, Score Panel: effective severity, Validation and Errors:
// `fieldIdForPath` gives `flag-<code>-evidence` and `flag-<code>-comment`),
// the evaluation-workflow design (selected flags and effective severity),
// the design-system design (Field: `aria-required` and the visible
// "Required" marker; Textarea for every multiline field) and
// docs/research/slice4/decisions-4.md G78 (src/scoring/FlagsSection.jsx).
//
// Partial in slice 4: UI-DS-FORM-007 (the coaching and instructions fields
// arrive later).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm): the QAS on #/evaluations/new or on a never-submitted
// HAVEN draft, fake timers at START_ISO. HAVEN offers CF-01 (Critical
// Failure, critical), RF-04 (Red Flag, high, linked to L2) and RF-07 (Red
// Flag, medium); NORTH offers RF-04 only.
//
// DOM contract beyond scoring-fixtures.js: a selected flag's fields are the
// controls with the IDs `flag-<code>-evidence` and `flag-<code>-comment`
// (the scoring-form design's `fieldIdForPath`); the kind groups are a group
// or a heading named "Red Flags" and "Critical Failures" inside the section;
// the remove confirmation is a dialog (or alertdialog) whose text holds its
// question, with a "Remove" button and a "Cancel" button.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { classifyScore } from '../../../src/domain/classification.js';
import { computeWeightedScore } from '../../../src/domain/scoring.js';
import { computeEffectiveSeverity } from '../../../src/domain/sla.js';
import { CLASSIFICATION_LABELS } from '../../../src/ui/labels.js';
import { formConfig, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  closeScoringForm,
  COPY,
  draftConfig,
  flagCheckbox,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  scorePanel,
  sectionHeading,
  settle,
} from '../helpers/scoring-fixtures.js';

const REQUIRED_FLAG_HINT = 'Required for every selected flag.';
const RF04_COMMENT = 'Follow-up was agreed on the call but never booked.';

afterEach(() => {
  closeScoringForm();
});

// ---------------------------------------------------------------------------
// Local readers

/** The flags section: the section (or parent) of the "Red Flags and Critical Failures" h2. */
function flagsSection() {
  const heading = sectionHeading(COPY.flagsHeading);
  return heading?.closest('section') ?? heading?.parentElement ?? null;
}

/** The largest ancestor of `el` that holds no other element matching `selector`. */
function ownContainer(el, selector) {
  let node = el;
  while (node.parentElement && node.parentElement.querySelectorAll(selector).length === 1) node = node.parentElement;
  return node;
}

/** The item of flag `code`: everything around its checkbox that belongs to no other flag. */
function flagItem(code) {
  const box = flagCheckbox(code);
  if (!box) throw new Error(`No checkbox for ${code}`);
  return ownContainer(box, '[role="checkbox"], input[type="checkbox"]');
}

/** The element of the kind group `name` ("Red Flags" or "Critical Failures") inside the section. */
function kindGroup(name, otherName) {
  const section = flagsSection();
  const byRole = within(section).queryAllByRole('group', { name })[0];
  if (byRole) return byRole;
  const leaf = (text) => [...section.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent.trim() === text) ?? null;
  const label = leaf(name);
  const other = leaf(otherName);
  if (!label) return null;
  let node = label;
  while (node.parentElement && node.parentElement !== section && !(other && node.parentElement.contains(other))) node = node.parentElement;
  return node;
}

const evidenceOf = (code) => document.getElementById(`flag-${code}-evidence`);
const commentOf = (code) => document.getElementById(`flag-${code}-comment`);

/** The text of every element the control's aria-describedby names. */
function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

function showsRequiredMarker(control) {
  const field = control.closest('[data-slot="field"]') ?? control.parentElement;
  return [...field.querySelectorAll('*')].some((el) => el.children.length === 0 && el.textContent.trim() === 'Required');
}

function expectRequired(control, hint) {
  expect(control).toHaveAttribute('aria-required', 'true');
  expect(showsRequiredMarker(control), 'the visible Required marker').toBe(true);
  if (hint) expect(describedText(control)).toContain(hint);
}

function removeDialog(code) {
  const question = `Remove ${code} and its evidence?`;
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(question)) ?? null;
}

function overallComment() {
  return within(mainRegion()).getByLabelText(COPY.overallComment, { exact: true });
}

/** The panel's "Severity: ..." text, whitespace removed ("" when none). */
function panelSeverity() {
  const badge = within(scorePanel()).queryAllByText(/^Severity:/)[0];
  return squash(badge?.textContent ?? '');
}

/** The panel text computeEffectiveSeverity gives validContent()'s ratings with `codes` selected. */
function expectedPanelSeverity(codes) {
  const config = formConfig();
  const { score } = computeWeightedScore(config.rubrics, validContent().results);
  const scoreClassification = classifyScore(config.classificationBands, score);
  const flags = Object.fromEntries(codes.map((code) => [code, selectedFlag(code)]));
  const severity = computeEffectiveSeverity({ scoreClassification, content: { flags } });
  const forced = codes.some((code) => flags[code].kind === 'critical_failure');
  // The panel shows the severity only while it differs from the classification or a Critical Failure forces it (UI-SCORE-PANEL-011).
  if (severity === scoreClassification && !forced) return '';
  return squash(`Severity: ${CLASSIFICATION_LABELS[severity]}${forced ? ' (Critical Failure override)' : ''}`);
}

async function openDraft(content = validContent()) {
  const draft = neverSubmittedDraft({ content });
  const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
  return { app, draft };
}

async function toggle(user, code) {
  await user.click(flagCheckbox(code));
  await settle(10);
}

async function typeText(user, control, text) {
  await user.clear(control);
  if (text) await user.type(control, text);
  await settle(10);
}

// ---------------------------------------------------------------------------

describe('which flags are offered', () => {
  // @spec UI-SCORE-FLAG-001
  it('lists the flags the pinned draft configuration offers for the program on a new form', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH, programCodes: ['NORTH'] });
    const boxes = within(flagsSection()).getAllByRole('checkbox');
    expect(boxes).toHaveLength(draftConfig('NORTH').offeredFlags.length);
    expect(flagCheckbox('RF-04')).not.toBeNull();
    expect(flagCheckbox('CF-01'), 'not offered by NORTH').toBeNull();
    expect(flagCheckbox('RF-07'), 'not offered by NORTH').toBeNull();
  });

  // @spec UI-SCORE-FLAG-001
  it('lists every flag the pinned draft configuration offers on a never-submitted draft', async () => {
    const config = draftConfig('HAVEN');
    await openDraft();
    const boxes = within(flagsSection()).getAllByRole('checkbox');
    expect(boxes).toHaveLength(config.offeredFlags.length);
    for (const flag of config.offeredFlags) expect(flagCheckbox(flag.code), flag.code).not.toBeNull();
  });
});

describe('the section and each flag', () => {
  // @spec UI-SCORE-FLAG-003
  it('titles the section "Red Flags and Critical Failures" and groups the flags as Red Flags and Critical Failures', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(sectionHeading(COPY.flagsHeading), 'the section h2').not.toBeNull();
    const red = kindGroup('Red Flags', 'Critical Failures');
    const critical = kindGroup('Critical Failures', 'Red Flags');
    expect(red, 'a Red Flags group').not.toBeNull();
    expect(critical, 'a Critical Failures group').not.toBeNull();
    expect(critical.contains(flagCheckbox('CF-01'))).toBe(true);
    expect(critical.contains(flagCheckbox('RF-04'))).toBe(false);
    expect(red.contains(flagCheckbox('RF-04'))).toBe(true);
    expect(red.contains(flagCheckbox('RF-07'))).toBe(true);
    expect(red.contains(flagCheckbox('CF-01'))).toBe(false);
  });

  // @spec UI-SCORE-FLAG-004
  it('renders each offered flag as a checkbox showing its code, name, severity and linked rubric code', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    for (const flag of draftConfig('HAVEN').offeredFlags) {
      expect(flagCheckbox(flag.code)).toHaveAttribute('role', 'checkbox');
      const text = squash(flagItem(flag.code).textContent);
      expect(text, `${flag.code} code`).toContain(squash(flag.code));
      expect(text, `${flag.code} name`).toContain(squash(flag.name));
      expect(text, `${flag.code} severity`).toContain(squash(CLASSIFICATION_LABELS[flag.severity]));
      if (flag.relatedRubricCode) expect(text, `${flag.code} linked rubric`).toContain(flag.relatedRubricCode);
    }
  });
});

describe('selecting a flag', () => {
  // @spec UI-SCORE-FLAG-005, UI-SCORE-FLAG-006, UI-DS-FORM-007
  it('reveals a Required evidence timestamp and comment Textarea for a Critical Failure and for a Red Flag', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    for (const code of ['CF-01', 'RF-07']) {
      expect(evidenceOf(code), `${code} evidence hidden before selection`).toBeNull();
      expect(commentOf(code), `${code} comment hidden before selection`).toBeNull();
      await toggle(app.user, code);
      expect(flagCheckbox(code)).toBeChecked();
      const evidence = evidenceOf(code);
      const comment = commentOf(code);
      expect(evidence, `${code} evidence`).not.toBeNull();
      expect(comment, `${code} comment`).not.toBeNull();
      expect(comment.tagName).toBe('TEXTAREA');
      expect(flagItem(code).contains(evidence), 'the fields sit with their flag').toBe(true);
      expectRequired(evidence, REQUIRED_FLAG_HINT);
      expectRequired(comment, REQUIRED_FLAG_HINT);
    }
  });

  // @spec UI-SCORE-FLAG-008
  it('updates the effective severity in the score panel at once, as computeEffectiveSeverity gives it', async () => {
    const { app } = await openDraft();
    expect(panelSeverity()).toBe(expectedPanelSeverity([]));

    await toggle(app.user, 'RF-07');
    expect(panelSeverity()).toBe(expectedPanelSeverity(['RF-07']));
    await toggle(app.user, 'RF-04');
    expect(panelSeverity()).toBe(expectedPanelSeverity(['RF-07', 'RF-04']));
    await toggle(app.user, 'CF-01');
    expect(panelSeverity()).toBe(expectedPanelSeverity(['RF-07', 'RF-04', 'CF-01']));

    // Deselecting flags with empty fields needs no confirmation and updates at once.
    await toggle(app.user, 'CF-01');
    expect(panelSeverity()).toBe(expectedPanelSeverity(['RF-07', 'RF-04']));
    await toggle(app.user, 'RF-04');
    expect(panelSeverity()).toBe(expectedPanelSeverity(['RF-07']));

    // Computed in the browser: nothing was saved or previewed on the way.
    expect(app.writes()).toHaveLength(0);
    expect(app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview')).toHaveLength(0);
  });

  // @spec UI-SCORE-COMMENT-002
  it('switches the overall comment hint to Required styling when a flag lifts the severity to High, and back when it is removed', async () => {
    const { app } = await openDraft();
    expect(overallComment().getAttribute('aria-required')).not.toBe('true');
    expect(showsRequiredMarker(overallComment())).toBe(false);
    await toggle(app.user, 'RF-04');
    expectRequired(overallComment());
    await toggle(app.user, 'RF-04');
    expect(overallComment().getAttribute('aria-required')).not.toBe('true');
    expect(showsRequiredMarker(overallComment())).toBe(false);
  });
});

describe('deselecting a flag whose fields hold text', () => {
  function draftWithRf04() {
    return validContent({ flags: { 'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '02:40', comment: RF04_COMMENT }) } });
  }

  // @spec UI-SCORE-FLAG-007
  it('asks "Remove RF-04 and its evidence?" before deselecting it', async () => {
    const { app } = await openDraft(draftWithRf04());
    expect(flagCheckbox('RF-04')).toBeChecked();
    expect(commentOf('RF-04')).toHaveValue(RF04_COMMENT);
    await toggle(app.user, 'RF-04');
    expect(removeDialog('RF-04'), 'the confirmation').not.toBeNull();
    // The modal confirmation hides the page from the accessibility tree while it is open, so read the checkbox with hidden elements.
    const box = screen.queryAllByRole('checkbox', { name: /RF-04/, hidden: true })[0];
    expect(box, 'still selected while asking').toBeChecked();
  });

  // @spec UI-SCORE-FLAG-007
  it('asks too when only the evidence timestamp of a new selection holds text', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await toggle(app.user, 'RF-07');
    await typeText(app.user, evidenceOf('RF-07'), '05:02');
    await toggle(app.user, 'RF-07');
    expect(removeDialog('RF-07')).not.toBeNull();
  });

  // @spec UI-SCORE-FLAG-007
  it('deselects a flag with empty fields without asking', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await toggle(app.user, 'RF-07');
    await toggle(app.user, 'RF-07');
    expect(removeDialog('RF-07')).toBeNull();
    expect(flagCheckbox('RF-07')).not.toBeChecked();
  });

  // @spec UI-SCORE-FLAG-009
  it('keeps the flag selected with its fields unchanged on Cancel', async () => {
    const { app } = await openDraft(draftWithRf04());
    await toggle(app.user, 'RF-04');
    await app.user.click(within(removeDialog('RF-04')).getByRole('button', { name: /^Cancel/ }));
    await settle(10);
    expect(removeDialog('RF-04')).toBeNull();
    expect(flagCheckbox('RF-04')).toBeChecked();
    expect(evidenceOf('RF-04')).toHaveValue('02:40');
    expect(commentOf('RF-04')).toHaveValue(RF04_COMMENT);
  });

  // @spec UI-SCORE-FLAG-009
  it('deselects the flag and clears its evidence timestamp and comment on confirm', async () => {
    const { app, draft } = await openDraft(draftWithRf04());
    await toggle(app.user, 'RF-04');
    await app.user.click(within(removeDialog('RF-04')).getByRole('button', { name: /^Remove/ }));
    await settle(10);
    expect(removeDialog('RF-04')).toBeNull();
    expect(flagCheckbox('RF-04')).not.toBeChecked();
    expect(evidenceOf('RF-04')).toBeNull();
    expect(commentOf('RF-04')).toBeNull();
    expect(screen.queryByDisplayValue(RF04_COMMENT), 'the comment text is gone').toBeNull();

    // Selecting it again starts from empty fields.
    await toggle(app.user, 'RF-04');
    expect(evidenceOf('RF-04')).toHaveValue('');
    expect(commentOf('RF-04')).toHaveValue('');
    expect(app.actions(draft.id, 'update'), 'nothing is saved by the dialog').toHaveLength(0);
  });
});
