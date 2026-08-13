// The order and grouping of the evaluation page's version comparison (build
// slice 11, sub-slice 11b, area B9; decision G293 in
// docs/research/slice11/decisions-11.md; slice-5 finding C13): the
// comparison leads with Score, Classification and Severity in a pinned
// summary group of the DiffCard; the other rows are grouped by rubric under
// the rubric's snapshot name, so no row reads "L2 rating" without its name;
// and the unchanged rows, once expanded, sit in the same table with the same
// Before and After columns.
//
// Spec citations: UI-PAGE-DIFF-013 (the pinned Outcome group),
// UI-PAGE-DIFF-014 (rubric groups by snapshot name), UI-PAGE-DIFF-015
// (unchanged rows in the same table) and UI-DS-PAGE-016 (the DiffCard pinned
// group and groups). UI-PAGE-DIFF-004 and UI-PAGE-DIFF-007 keep their [x]
// markers and are re-verified here. UI-DS-PAGE-008 and 009 (DiffCard) belong
// to the slice 9 plan and are not cited.
//
// DOM contract these tests read beside the design text (G293):
//   - the comparison is the `versions` section (UI-PAGE-DIFF-011); the
//     summary group holds one row each for "Score", "Classification" and
//     "Severity", each with its before and after value, shown whether or not
//     the value changed and without opening the unchanged-fields disclosure;
//   - a rubric group is labelled "{code} {snapshot name}" ("L2 Needs
//     assessment", the name from the compared versions' configSnapshot), and
//     its changed rows follow the label and come before the next group;
//   - the unchanged-fields disclosure is the button whose name starts with
//     "Unchanged fields"; once open, every unchanged row is a `tr` of a
//     table whose header names "Before" and "After" columns, the row's
//     cells holding the field label, the before value and the after value.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO through
// openEvaluationPage. Test data only: every name, MRN and ID is fictional.

import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { formatScore } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { buildVersion, result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { closedRecord, closeEvaluationPage, openEvaluationPage, PEOPLE, precedes, squash, TEXT } from '../../helpers/ui/evaluation-projections.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Testing Library's waitFor drives the clock only through a `jest` global under Vitest fake timers.
globalThis.jest = { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) };

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const MRN = 'TST-0042-7781';
const L2_COMMENT_AFTER = 'Asked about the missed appointment late in the call.';
const L3_JUSTIFICATION = 'Not applicable: the call was transferred before the close.';
const SOURCE_REFERENCE = 'CALL-REF-2231';

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
});

// ---------------------------------------------------------------------------
// Records

/** Version 1: L1 5, L2 2 with a comment, L3 4, RF-04, the first overall comment. */
function contentOne(overrides = {}) {
  return validContent({
    mrn: MRN,
    results: { L1: result(5), L2: result(2, { comment: TEXT.l2Comment }), L3: result(4) },
    flags: { 'RF-04': selectedFlag('RF-04') },
    overallComment: TEXT.overallComment,
    ...overrides,
  });
}

/** Version 2: the source reference, L2 (rating and comment) and L3 (N/A) changed; L1, RF-04 and the overall comment kept. */
function contentTwo() {
  return contentOne({
    sourceReference: SOURCE_REFERENCE,
    results: {
      L1: result(5),
      L2: result(3, { comment: L2_COMMENT_AFTER }),
      L3: result('na', { naJustification: L3_JUSTIFICATION }),
    },
  });
}

const shown = (content) => ({ ...content, mrnMasked: maskMrn(content.mrn) });

/** A closed record whose two versions hold `first` and `second`, each `[content, scored]`. */
function twoVersions([firstContent, firstScored], [secondContent, secondScored]) {
  const versions = [
    buildVersion(1, { reasonKey: 'submitted', content: shown(firstContent), createdAtIso: '2026-10-02T17:00:00.000Z', createdByUserId: PEOPLE.qas.id, ...firstScored }),
    buildVersion(2, { reasonKey: 'rework_resubmitted', content: shown(secondContent), createdAtIso: '2026-10-03T17:00:00.000Z', createdByUserId: PEOPLE.qas.id, ...secondScored }),
  ];
  return closedRecord({
    versionCount: 2,
    versions,
    content: secondContent,
    score: secondScored.score,
    scoreClassification: secondScored.scoreClassification,
    effectiveSeverity: secondScored.effectiveSeverity,
    validation: { counted: true, validatedVersionNumber: 2, validatedAtIso: '2026-10-06T17:00:00.000Z', validatedByUserId: PEOPLE.qa_lead.id, basis: 'qa_lead_decision' },
  });
}

const SCORED_ONE = Object.freeze({ score: 76, scoreClassification: 'medium', effectiveSeverity: 'high' });
const SCORED_TWO = Object.freeze({ score: 88, scoreClassification: 'meets_standard', effectiveSeverity: 'high' });

// ---------------------------------------------------------------------------
// Reading the comparison

async function openVersions(record) {
  await openEvaluationPage({ role: 'qa_lead', records: [record] });
  let section = null;
  await waitFor(() => {
    section = document.getElementById('versions');
    expect(section, 'the versions section').not.toBeNull();
  }, FIND);
  await settle(20);
  return section;
}

/** The innermost element of `root` holding `label`, then `before`, then `after` in text order (whitespace and case ignored). */
function changeRow(root, fieldLabel, before, after) {
  const [l, b, a] = [fieldLabel, before, after].map((s) => squash(s).toLowerCase());
  const fits = (el) => {
    const t = squash(el.textContent).toLowerCase();
    const i = t.indexOf(l);
    if (i < 0) return false;
    const j = t.indexOf(b, i + l.length);
    return j >= 0 && t.indexOf(a, j + b.length) >= 0;
  };
  const hits = [...root.querySelectorAll('*')].filter(fits);
  const row = hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
  // A match only the whole card makes (label in one row, values in others) is not a row.
  if (row && /Version\d+:/.test(squash(row.textContent))) return null;
  return row;
}

/** The innermost element of `root` whose whole text is `text` (whitespace ignored). */
function exactly(root, text) {
  const wanted = squash(text);
  const hits = [...root.querySelectorAll('*')].filter((el) => squash(el.textContent) === wanted);
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

const classification = (key) => label(CLASSIFICATION_LABELS, key);

// ---------------------------------------------------------------------------

describe('the outcome leads', () => {
  // @spec UI-PAGE-DIFF-007, UI-PAGE-DIFF-013, UI-DS-PAGE-016
  it('shows Score, Classification and Severity before and after ahead of every header and rubric row', async () => {
    const section = await openVersions(twoVersions([contentOne(), SCORED_ONE], [contentTwo(), SCORED_TWO]));
    const score = changeRow(section, 'Score', formatScore(76), formatScore(88));
    const klass = changeRow(section, 'Classification', classification('medium'), classification('meets_standard'));
    const severity = changeRow(section, 'Severity', classification('high'), classification('high'));
    for (const [name, row] of [['Score', score], ['Classification', klass], ['Severity', severity]]) expect(row, `${name} row`).not.toBeNull();
    expect(precedes(score, klass), 'Score before Classification').toBe(true);
    expect(precedes(klass, severity), 'Classification before Severity').toBe(true);

    const source = changeRow(section, 'Source reference', 'None', SOURCE_REFERENCE);
    const l2Comment = changeRow(section, 'Comment', TEXT.l2Comment, L2_COMMENT_AFTER);
    expect(source, 'the source reference row').not.toBeNull();
    expect(l2Comment, 'the L2 comment row').not.toBeNull();
    for (const later of [source, l2Comment]) expect(precedes(severity, later), 'the summary group comes first').toBe(true);
  });

  // @spec UI-PAGE-DIFF-007, UI-PAGE-DIFF-013
  it('pins the summary rows even when the outcome did not change, without opening the unchanged fields', async () => {
    const record = twoVersions([contentOne(), SCORED_ONE], [contentOne({ overallComment: 'Navigator booked the follow-up after the transfer.' }), SCORED_ONE]);
    const section = await openVersions(record);
    const disclosure = within(section).queryByRole('button', { name: /^Unchanged fields/ });
    if (disclosure) expect(disclosure.getAttribute('aria-expanded')).not.toBe('true');
    expect(changeRow(section, 'Score', formatScore(76), formatScore(76)), 'Score row').not.toBeNull();
    expect(changeRow(section, 'Classification', classification('medium'), classification('medium')), 'Classification row').not.toBeNull();
    expect(changeRow(section, 'Severity', classification('high'), classification('high')), 'Severity row').not.toBeNull();
    const overall = changeRow(section, 'Overall comment', TEXT.overallComment, 'Navigator booked the follow-up after the transfer.');
    expect(overall).not.toBeNull();
    expect(precedes(changeRow(section, 'Severity', classification('high'), classification('high')), overall)).toBe(true);
  });
});

describe('rows grouped by rubric', () => {
  // @spec UI-PAGE-DIFF-004, UI-PAGE-DIFF-014
  it('groups each rubric\'s rows under "{code} {snapshot name}", in rubric order', async () => {
    const section = await openVersions(twoVersions([contentOne(), SCORED_ONE], [contentTwo(), SCORED_TWO]));
    const l2 = exactly(section, 'L2 Needs assessment');
    const l3 = exactly(section, 'L3 Closing summary');
    expect(l2, 'the L2 group label').not.toBeNull();
    expect(l3, 'the L3 group label').not.toBeNull();
    expect(precedes(l2, l3), 'L2 before L3').toBe(true);

    const l2Comment = changeRow(section, 'Comment', TEXT.l2Comment, L2_COMMENT_AFTER);
    const l3Justification = changeRow(section, 'N/A justification', 'None', L3_JUSTIFICATION);
    expect(l2Comment).not.toBeNull();
    expect(l3Justification).not.toBeNull();
    // Each row sits after its own group label and before the next group.
    expect(precedes(l2, l2Comment) && precedes(l2Comment, l3), 'the L2 comment under L2').toBe(true);
    expect(precedes(l3, l3Justification), 'the L3 justification under L3').toBe(true);
  });

  // @spec UI-PAGE-DIFF-004, UI-PAGE-DIFF-014
  it('never labels a rubric row with its code alone', async () => {
    const section = await openVersions(twoVersions([contentOne(), SCORED_ONE], [contentTwo(), SCORED_TWO]));
    const text = squash(section.textContent);
    for (const bare of ['L2rating', 'L2comment', 'L3N/Ajustification', 'L3rating']) expect(text.toLowerCase(), bare).not.toContain(bare.toLowerCase());
  });
});

describe('unchanged rows when expanded', () => {
  // @spec UI-PAGE-DIFF-004, UI-PAGE-DIFF-015, UI-DS-PAGE-016
  it('lists the unchanged rows in the same table, with their Before and After cells', async () => {
    const section = await openVersions(twoVersions([contentOne(), SCORED_ONE], [contentTwo(), SCORED_TWO]));
    const disclosure = within(section).getByRole('button', { name: /^Unchanged fields/ });
    const count = Number(/\((\d+)\)/.exec(disclosure.textContent)?.[1]);
    expect(count, 'the disclosure counts the unchanged rows').toBeGreaterThan(0);
    await act(async () => {
      fireEvent.click(disclosure);
    });
    await settle(10);

    expect(section.querySelector('dl'), 'no separate definition list').toBeNull();
    const tables = [...section.querySelectorAll('table')];
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) {
      const headers = [...table.querySelectorAll('th')].map((th) => squash(th.textContent));
      expect(headers, 'Before column').toContain('Before');
      expect(headers, 'After column').toContain('After');
    }
    // Every unchanged row: a table row whose before and after cells hold the same value.
    const sameRows = tables
      .flatMap((table) => [...table.querySelectorAll('tbody tr')])
      .map((tr) => [...tr.querySelectorAll('th, td')].map((cell) => squash(cell.textContent)))
      .filter((cells) => cells.length >= 3 && cells.at(-2) !== '' && cells.at(-2) === cells.at(-1));
    expect(sameRows.length).toBeGreaterThanOrEqual(count);

    // The unchanged Care Navigator row reads its value in both columns.
    const navigator = changeRow(section, 'Care Navigator', 'Test Navigator One', 'Test Navigator One');
    expect(navigator?.closest('tr'), 'the Care Navigator row is a table row').not.toBeNull();
  });
});

describe('flag and overall comment rows', () => {
  const OVERALL_AFTER = 'Navigator booked the follow-up after the transfer.';

  /** The rowgroup heading text of the tbody that holds `row`, or null when its run has none. */
  const groupOf = (row) => squash(row?.closest('tbody')?.querySelector('th[scope="rowgroup"]')?.textContent ?? '') || null;

  // @spec UI-PAGE-DIFF-016
  it('heads the flag rows with "Flags" and the overall comment with "Overall comment", after the last rubric group', async () => {
    const record = twoVersions([contentOne(), SCORED_ONE], [{ ...contentTwo(), flags: {}, overallComment: OVERALL_AFTER }, SCORED_TWO]);
    const section = await openVersions(record);
    const flagRow = changeRow(section, 'RF-04', 'Selected', 'Not selected');
    const overallRow = changeRow(section, 'Overall comment', TEXT.overallComment, OVERALL_AFTER);
    expect(flagRow, 'the RF-04 row').not.toBeNull();
    expect(overallRow, 'the overall comment row').not.toBeNull();
    expect(groupOf(flagRow), 'the flag row is under its own heading').toBe('Flags');
    expect(groupOf(overallRow), 'the overall comment row is under its own heading').toBe(squash('Overall comment'));
    const l3 = exactly(section, 'L3 Closing summary');
    expect(precedes(l3, flagRow) && precedes(flagRow, overallRow), 'rubric groups, then Flags, then Overall comment').toBe(true);
  });
});
