// App-level tests for the evaluation page's version comparison in read mode
// (build slice 5, sub-slice 5a, area A6): src/evaluation/VersionComparison.jsx
// (`VersionComparison({ evaluation, compare, onCompareChange })`) rendered by
// src/evaluation/EvaluationPage.jsx as the `versions` record section at the
// end of the left column, after SLA attempts; the `compare` query parameter
// (a valid pair shown, a reversed pair reordered, an unusable value removed
// by replace with a warning and the default comparison shown); the diff card
// built from the shared `diffEvaluationVersions` (src/domain/workflow.js)
// through the UI-DS DiffCard; the version labels from VERSION_REASON_LABELS
// with an Administrator reopening reason beneath; the MRN shown masked; and
// "No submitted versions yet" for a never-submitted draft read by a QA Lead.
//
// Staged under tests/_pending/unit/evaluation/; the 5a pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Version
// Comparison; Deep-Link Parameters: the `compare` row; Record Column), the
// design-system design (Page patterns: the diff card, before and after
// columns per changed field), the evaluation-workflow design (the version
// reason keys; an Administrator reopening's reason shown in the comparison's
// version label) and decisions G99 (placement), G108 (DiffCard) and G109
// (MRN values) in docs/research/slice5/decisions-5.md.
//
// Partial in slice 5: EVAL-REOPEN-013 (the comparison half; the timeline,
// banner, audit history and print view halves belong to their own areas).
//
// DOM contract the tests rely on (contract choices where the designs leave
// the detail open):
//   - The comparison is the `section` with element ID `versions`, its `h2`
//     has the ID `versions-heading`, and it is the last record section of the
//     left column, after `sla`.
//   - Each compared version is labelled "Version {n}: {reason label}" inside
//     the section; the earlier version's label comes first.
//   - Each changed field is one row element holding, in this order, the
//     field label (the UI-DS content-field label maps: "Care Navigator",
//     "L2 rating", "RF-04 evidence timestamp", "Overall comment"; "Score",
//     "Classification" and "Severity" for the computed values), the before
//     value and the after value. A value that was empty is shown empty or as
//     a word, never as the after value.
//   - The MRN appears only masked ("MRN ending 7781"), never in full.
//   - The dropped-compare warning is page text holding "That version
//     comparison is not available".
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO through
// openEvaluationPage. Test data only: every name, MRN and ID is fictional.

import { waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { formatScore } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, VERSION_REASON_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { buildVersion, result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  closedRecord,
  closeEvaluationPage,
  draftSummary,
  EVAL_ID,
  openEvaluationPage,
  PEOPLE,
  precedes,
  recordColumn,
  squash,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Testing Library's waitFor (and its act wrapper) drive the clock only when a `jest` global exposes
// advanceTimersByTime; without it they wait on Vitest's fake setTimeout, which never fires, and hang.
globalThis.jest = { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) };

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real shared diff, wrapped so a test can see that the comparison is built from it.
vi.mock('../../../src/domain/workflow.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, diffEvaluationVersions: vi.fn(real.diffEvaluationVersions) };
});

const FIND = { timeout: 15000 };
const NOT_AVAILABLE = 'That version comparison is not available';
const NO_VERSIONS = 'No submitted versions yet';

const MRN_ONE = 'TST-0042-7781';
const MRN_TWO = 'TST-0099-3105';
const CN_TWO_ID = ulidId('CN', 2);
const ENT_TWO_ID = ulidId('ENT', 2);

const CHANGED = Object.freeze({
  l2Comment: 'Asked about the missed appointment late in the call.',
  l3Justification: 'Not applicable: the call was transferred before the close.',
  l3JustificationEdited: 'Not applicable: the caller was transferred before any closing.',
  rf04Comment: 'The follow-up was named but never booked.',
  overallComment: 'Navigator booked the follow-up after the transfer.',
  sourceReference: 'CALL-REF-2231',
});

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Records

/** Version 1 content: L1 5, L2 2 with a comment, L3 4, RF-04 and RF-07, the first overall comment. */
function contentOne(overrides = {}) {
  return validContent({
    mrn: MRN_ONE,
    results: { L1: result(5), L2: result(2, { comment: TEXT.l2Comment }), L3: result(4) },
    flags: { 'RF-04': selectedFlag('RF-04'), 'RF-07': selectedFlag('RF-07') },
    overallComment: TEXT.overallComment,
    ...overrides,
  });
}

/** Version 2 content: every header field, rubric result field, flag and the overall comment changed. */
function contentTwo() {
  return validContent({
    careNavigatorId: CN_TWO_ID,
    careNavigatorNameSnapshot: 'Test Navigator Two',
    mrn: MRN_TWO,
    encounterTypeId: ENT_TWO_ID,
    encounterTypeNameSnapshot: 'Inbound callback',
    encounterLocal: '2026-10-02T10:30',
    encounterAtIso: '2026-10-02T14:30:00.000Z',
    sourceReference: CHANGED.sourceReference,
    results: {
      L1: result(5),
      L2: result(3, { comment: CHANGED.l2Comment, evidenceTimestamp: '03:10' }),
      L3: result('na', { naJustification: CHANGED.l3Justification }),
    },
    flags: { 'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '04:35' }), 'CF-01': selectedFlag('CF-01', { evidenceTimestamp: '06:12' }) },
    overallComment: CHANGED.overallComment,
  });
}

const SCORED_ONE = Object.freeze({ score: 76, scoreClassification: 'medium', effectiveSeverity: 'high' });
const SCORED_TWO = Object.freeze({ score: 88, scoreClassification: 'meets_standard', effectiveSeverity: 'critical' });

/** The content as the reader's projection carries it: `mrnMasked` beside `mrn`. */
function shown(content) {
  return { ...content, mrnMasked: maskMrn(content.mrn) };
}

/**
 * A closed record whose versions are `specs` in order: `{ content, reasonKey,
 * scored }` each. The record's current content and score are the last
 * version's, which is the counted version.
 */
function versionedRecord(specs, overrides = {}) {
  const versions = specs.map((spec, i) =>
    buildVersion(i + 1, {
      reasonKey: spec.reasonKey ?? (i === 0 ? 'submitted' : 'rework_resubmitted'),
      content: shown(spec.content),
      createdAtIso: `2026-10-0${2 + i}T17:00:00.000Z`,
      createdByUserId: spec.reasonKey === 'admin_reopened' ? PEOPLE.administrator.id : PEOPLE.qas.id,
      createdByRole: spec.reasonKey === 'admin_reopened' ? 'administrator' : 'qas',
      ...(spec.scored ?? SCORED_ONE),
    }),
  );
  const latest = versions.at(-1);
  return closedRecord({
    versionCount: versions.length,
    versions,
    content: specs.at(-1).content,
    score: latest.score,
    scoreClassification: latest.scoreClassification,
    effectiveSeverity: latest.effectiveSeverity,
    validation: { counted: true, validatedVersionNumber: latest.versionNumber, validatedAtIso: '2026-10-06T17:00:00.000Z', validatedByUserId: PEOPLE.qa_lead.id, basis: 'qa_lead_decision' },
    ...overrides,
  });
}

/** Version 1 against a fully changed version 2. */
function twoVersionRecord() {
  return versionedRecord([
    { content: contentOne(), scored: SCORED_ONE },
    { content: contentTwo(), scored: SCORED_TWO },
  ]);
}

/** Three versions, each overall comment its own, so every pair differs. */
function threeVersionRecord() {
  return versionedRecord([
    { content: contentOne({ overallComment: 'Version 1 overall comment.' }) },
    { content: contentOne({ overallComment: 'Version 2 overall comment.' }) },
    { content: contentOne({ overallComment: 'Version 3 overall comment.' }) },
  ]);
}

/**
 * Reopened by an Administrator to QAS Rework after the first closure
 * (creating version 2), resubmitted as version 3 and closed again.
 */
function reopenedToReworkAndClosed() {
  return versionedRecord(
    [
      { content: contentOne() },
      { content: contentOne(), reasonKey: 'admin_reopened' },
      { content: contentOne({ overallComment: CHANGED.overallComment }), reasonKey: 'rework_resubmitted' },
    ],
    {
      administrativeReopenings: [
        {
          id: ulidId('HIS', 60),
          sequence: 1,
          reason: TEXT.reopenReason,
          destination: 'qas_rework',
          actorUserId: PEOPLE.administrator.id,
          reopenedAtIso: '2026-10-07T17:00:00.000Z',
          priorStatus: 'closed',
          priorClosure: { id: ulidId('HIS', 90), kind: 'not_escalated', atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.qa_lead.id, comment: TEXT.notEscalatedComment },
          withdrawnAttemptId: null,
          openedAttemptId: ulidId('ATT', 8),
          createdVersionNumber: 2,
          withdrawnOpsUserId: null,
        },
      ],
      reworkHistory: [
        {
          id: ulidId('HIS', 22),
          kind: 'returned',
          round: 1,
          source: 'administrator_reopening',
          returnReason: TEXT.reopenReason,
          reworkTargets: [],
          returnedByUserId: PEOPLE.administrator.id,
          returnedAtIso: '2026-10-07T17:00:00.000Z',
          returnedVersionNumber: 2,
          qasReworkAttemptId: ulidId('ATT', 8),
        },
        {
          id: ulidId('HIS', 23),
          kind: 'resubmitted',
          round: 1,
          resubmittedAtIso: '2026-10-08T14:00:00.000Z',
          resubmittedByUserId: PEOPLE.qas.id,
          resubmittedVersionNumber: 3,
          scoreBefore: 76,
          scoreAfter: 76,
          classificationBefore: 'medium',
          classificationAfter: 'medium',
          effectiveSeverityBefore: 'high',
          effectiveSeverityAfter: 'high',
          changedPaths: ['content.overallComment'],
        },
      ],
    },
  );
}

// ---------------------------------------------------------------------------
// Page helpers

let page;

async function openRecord(record, query = '', role = 'qa_lead') {
  page = await openEvaluationPage({ role, records: [record], hash: `#/evaluations/${record.id}${query}` });
  await waitFor(() => expect(document.getElementById('summary')).not.toBeNull(), FIND);
  await settle(40);
  return page;
}

function versionsSection() {
  return document.getElementById('versions');
}

async function findVersionsSection() {
  await waitFor(() => expect(versionsSection(), 'the versions section').not.toBeNull(), FIND);
  return versionsSection();
}

function versionsText() {
  return squash(versionsSection()?.textContent);
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

function versionLabel(n, reasonKey) {
  return `Version ${n}: ${label(VERSION_REASON_LABELS, reasonKey)}`;
}

/** The innermost element under `root` whose text holds `text` (whitespace ignored), or null. */
function innermostWith(root, text) {
  const wanted = squash(text);
  const hits = [...(root?.querySelectorAll('*') ?? [])].filter((el) => squash(el.textContent).includes(wanted));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/**
 * The innermost element of the comparison holding the field label, then the
 * before value, then the after value, in that text order (whitespace
 * ignored). Null when no row holds them, or when only the whole card does.
 * A rubric field ("L2 rating") is the row labelled by the field alone
 * ("Rating") under its rubric's "{code} {snapshot name}" group heading
 * (UI-PAGE-DIFF-014).
 */
function changeRow(fieldLabel, before, after) {
  const rubric = /^(L\d+) (rating|comment|evidence timestamp|N\/A justification)$/.exec(fieldLabel);
  let scope = versionsSection();
  let labelText = fieldLabel;
  if (rubric) {
    const heading = (tbody) => tbody.querySelector('th[scope="rowgroup"]')?.textContent ?? '';
    scope = [...(scope?.querySelectorAll('tbody') ?? [])].find((tbody) => new RegExp(`^\\s*${rubric[1]}\\s`).test(heading(tbody))) ?? null;
    labelText = rubric[2].charAt(0).toUpperCase() + rubric[2].slice(1);
  }
  const l = squash(labelText);
  const b = squash(before);
  const a = squash(after);
  const fits = (el) => {
    const t = squash(el.textContent);
    const i = t.indexOf(l);
    if (i < 0) return false;
    const j = t.indexOf(b, i + l.length);
    return j >= 0 && t.indexOf(a, j + b.length) >= 0;
  };
  const hits = [...(scope?.querySelectorAll('*') ?? [])].filter(fits);
  const row = hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
  // A match only the whole card makes (label in one row, values in others) is not a row.
  if (row && /Version\d+:/.test(squash(row.textContent))) return null;
  return row;
}

function expectChange(fieldLabel, before, after) {
  expect(changeRow(fieldLabel, before, after), `a change row "${fieldLabel}": "${before}" then "${after}"`).not.toBeNull();
}

/** The masked MRN's visible characters ("7781"). */
function mrnEnding(mrn) {
  return maskMrn(mrn).replace(/[•\s]/g, '');
}

/** The comparison shows exactly versions `a` and `b` (in that order) and no other version label. */
function expectPair(a, b, versionCount, reasonKeys = {}) {
  const keyOf = (n) => reasonKeys[n] ?? (n === 1 ? 'submitted' : 'rework_resubmitted');
  const section = versionsSection();
  const first = innermostWith(section, versionLabel(a, keyOf(a)));
  const second = innermostWith(section, versionLabel(b, keyOf(b)));
  expect(first, `the label of version ${a}`).not.toBeNull();
  expect(second, `the label of version ${b}`).not.toBeNull();
  expect(precedes(first, second), `version ${a} comes before version ${b}`).toBe(true);
  for (let n = 1; n <= versionCount; n += 1) {
    if (n !== a && n !== b) expect(versionsText(), `no label of version ${n}`).not.toContain(squash(`Version ${n}:`));
  }
}

// ---------------------------------------------------------------------------

describe('the versions section in read mode', () => {
  // @spec UI-PAGE-DIFF-001, UI-PAGE-LINK-001, UI-PAGE-LINK-011, UI-PAGE-DIFF-011
  it('renders ?compare=1..2 as a diff card from the shared diffEvaluationVersions in the versions section after SLA attempts', async () => {
    const record = threeVersionRecord();
    await openRecord(record, '?compare=1..2');
    const section = await findVersionsSection();

    expect(section.tagName).toBe('SECTION');
    const heading = document.getElementById('versions-heading');
    expect(heading?.tagName).toBe('H2');
    expect(section.contains(heading)).toBe(true);

    // The last record section of the left column, after SLA attempts.
    const column = recordColumn();
    expect(column?.contains(section), 'the versions section sits in the record column').toBe(true);
    expect(precedes(document.getElementById('sla'), section), 'versions comes after SLA attempts').toBe(true);
    const topSections = [...column.querySelectorAll('section[id]')].filter((s) => !s.parentElement.closest('section[id]'));
    expect(topSections.at(-1)?.id).toBe('versions');

    await waitFor(() => expectPair(1, 2, 3), FIND);
    expectChange('Overall comment', 'Version 1 overall comment.', 'Version 2 overall comment.');

    // The module instance the App rendered with (renderApp resets modules before importing the App).
    const { diffEvaluationVersions } = await import('../../../src/domain/workflow.js');
    expect(vi.isMockFunction(diffEvaluationVersions)).toBe(true);
    expect(
      diffEvaluationVersions.mock.calls.some(([a, b]) => a?.versionNumber === 1 && b?.versionNumber === 2),
      'diffEvaluationVersions(version 1, version 2)',
    ).toBe(true);
  });

  // @spec UI-PAGE-DIFF-002
  it('compares the latest version against the previous one when no compare parameter is given', async () => {
    await openRecord(threeVersionRecord());
    await findVersionsSection();
    await waitFor(() => expectPair(2, 3, 3), FIND);
    expectChange('Overall comment', 'Version 2 overall comment.', 'Version 3 overall comment.');
  });

  // @spec UI-PAGE-LINK-011
  it('shows the named comparison for compare=1..3, skipping the version between', async () => {
    await openRecord(threeVersionRecord(), '?compare=1..3');
    await findVersionsSection();
    await waitFor(() => expectPair(1, 3, 3), FIND);
    expectChange('Overall comment', 'Version 1 overall comment.', 'Version 3 overall comment.');
    expect(document.body.textContent).not.toContain(NOT_AVAILABLE);
  });

  // @spec UI-PAGE-LINK-012
  it('reorders a reversed pair: compare=3..1 shows version 1 before version 3', async () => {
    await openRecord(threeVersionRecord(), '?compare=3..1');
    await findVersionsSection();
    await waitFor(() => expectPair(1, 3, 3), FIND);
    expectChange('Overall comment', 'Version 1 overall comment.', 'Version 3 overall comment.');
    expect(document.body.textContent).not.toContain(NOT_AVAILABLE);
    expect(hashQuery().get('compare')).not.toBe('3..1');
  });

  // @spec UI-PAGE-LINK-013, UI-PAGE-LINK-014
  it.each([
    ['a version above currentVersionNumber', '1..4'],
    ['version 0', '0..2'],
    ['the same version twice', '2..2'],
    ['words', 'x..y'],
    ['a single dash', '1-2'],
    ['three numbers', '1..2..3'],
    ['a fraction', '1.5..2'],
  ])('drops compare with %s by replace, warns, and shows latest against previous', async (_name, value) => {
    const replace = vi.spyOn(window.history, 'replaceState');
    const push = vi.spyOn(window.history, 'pushState');
    await openRecord(threeVersionRecord(), `?compare=${encodeURIComponent(value)}`);
    await waitFor(() => expect(hashQuery().has('compare')).toBe(false), FIND);
    const dropped = (call) => String(call[2] ?? '').includes(`#/evaluations/${EVAL_ID}`) && !String(call[2] ?? '').includes('compare=');
    expect(replace.mock.calls.some(dropped), 'compare removed by replaceState').toBe(true);
    expect(push.mock.calls.some(dropped), 'never a new history entry').toBe(false);
    await waitFor(() => expect(squash(document.body.textContent)).toContain(squash(NOT_AVAILABLE)), FIND);
    await findVersionsSection();
    await waitFor(() => expectPair(2, 3, 3), FIND);
  });

  // @spec UI-PAGE-LINK-015
  it('shows "No submitted versions yet" in place of a diff card for a never-submitted draft read by a QA Lead', async () => {
    await openRecord(draftSummary());
    const section = await findVersionsSection();
    await waitFor(() => expect(squash(section.textContent)).toContain(squash(NO_VERSIONS)), FIND);
    expect(versionsText()).not.toMatch(/Version\d+:/);
  });

  // @spec UI-PAGE-LINK-013, UI-PAGE-LINK-015
  it('drops compare on a never-submitted draft with the warning and keeps "No submitted versions yet"', async () => {
    await openRecord(draftSummary(), '?compare=1..2');
    await waitFor(() => expect(hashQuery().has('compare')).toBe(false), FIND);
    await waitFor(() => expect(squash(document.body.textContent)).toContain(squash(NOT_AVAILABLE)), FIND);
    const section = await findVersionsSection();
    expect(squash(section.textContent)).toContain(squash(NO_VERSIONS));
  });
});

describe('the diff card', () => {
  // @spec UI-PAGE-DIFF-003
  it('shows the changed header fields: Care Navigator, MRN, encounter type, encounter date and time, and source reference', async () => {
    await openRecord(twoVersionRecord(), '?compare=1..2');
    await findVersionsSection();
    await waitFor(() => expectChange('Care Navigator', 'Test Navigator One', 'Test Navigator Two'), FIND);
    expectChange('MRN', mrnEnding(MRN_ONE), mrnEnding(MRN_TWO));
    expectChange('Encounter type', 'Outbound follow-up', 'Inbound callback');
    expectChange('Encounter date and time', '9:30', '10:30');
    expectChange('Source reference', '', CHANGED.sourceReference);
  });

  // @spec UI-PAGE-DIFF-003
  it('shows an MRN change as "MRN changed" with each version masked, never a full MRN (G109)', async () => {
    const record = twoVersionRecord();
    // The stored change list keeps full MRNs; the comparison must not render them.
    record.reworkHistory = [
      {
        id: ulidId('HIS', 23),
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-03T17:00:00.000Z',
        resubmittedByUserId: PEOPLE.qas.id,
        resubmittedVersionNumber: 2,
        scoreBefore: 76,
        scoreAfter: 88,
        classificationBefore: 'medium',
        classificationAfter: 'meets_standard',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'critical',
        changedPaths: [{ path: 'content.mrn', from: MRN_ONE, to: MRN_TWO }],
      },
    ];
    await openRecord(record, '?compare=1..2');
    await findVersionsSection();
    await waitFor(() => expect(versionsText()).toContain(squash('MRN changed')), FIND);
    expectChange('MRN changed', mrnEnding(MRN_ONE), mrnEnding(MRN_TWO));
    for (const full of [MRN_ONE, MRN_TWO]) {
      expect(versionsSection().textContent).not.toContain(full);
      expect(versionsText()).not.toContain(squash(full).replace(/-/g, ''));
    }
  });

  // @spec UI-PAGE-DIFF-004
  it('shows changed rubric ratings, comments, evidence timestamps and N/A justifications', async () => {
    await openRecord(twoVersionRecord(), '?compare=1..2');
    await findVersionsSection();
    await waitFor(() => expectChange('L2 rating', '2', '3'), FIND);
    expectChange('L2 comment', TEXT.l2Comment, CHANGED.l2Comment);
    expectChange('L2 evidence timestamp', '', '03:10');
    expectChange('L3 rating', '4', 'N/A');
    expectChange('L3 N/A justification', '', CHANGED.l3Justification);
  });

  // @spec UI-PAGE-DIFF-005
  it('shows flags added, removed and with changed evidence', async () => {
    await openRecord(twoVersionRecord(), '?compare=1..2');
    await findVersionsSection();
    await waitFor(() => expectChange('RF-04 evidence timestamp', '', '04:35'), FIND);
    expect(changeRow('CF-01', '', ''), 'the added flag CF-01').not.toBeNull();
    expect(changeRow('RF-07', '', ''), 'the removed flag RF-07').not.toBeNull();
  });

  // @spec UI-PAGE-DIFF-006
  it('shows a changed overall comment', async () => {
    await openRecord(twoVersionRecord(), '?compare=1..2');
    await findVersionsSection();
    await waitFor(() => expectChange('Overall comment', TEXT.overallComment, CHANGED.overallComment), FIND);
  });

  // @spec UI-PAGE-DIFF-007
  it('shows the score, classification and severity before and after', async () => {
    await openRecord(twoVersionRecord(), '?compare=1..2');
    await findVersionsSection();
    await waitFor(() => expectChange('Score', formatScore(SCORED_ONE.score), formatScore(SCORED_TWO.score)), FIND);
    expectChange('Classification', label(CLASSIFICATION_LABELS, SCORED_ONE.scoreClassification), label(CLASSIFICATION_LABELS, SCORED_TWO.scoreClassification));
    expectChange('Severity', label(CLASSIFICATION_LABELS, SCORED_ONE.effectiveSeverity), label(CLASSIFICATION_LABELS, SCORED_TWO.effectiveSeverity));
  });

  // Each field the QAS may change in rework, changed alone between version 1 and version 2.
  const BASE = () =>
    contentOne({
      results: { L1: result(5), L2: result(2, { comment: TEXT.l2Comment }), L3: result('na', { naJustification: CHANGED.l3Justification }) },
      flags: { 'RF-04': selectedFlag('RF-04') },
    });
  const SINGLE_CHANGES = [
    ['Care Navigator', (c) => ({ ...c, careNavigatorId: CN_TWO_ID, careNavigatorNameSnapshot: 'Test Navigator Two' }), 'Test Navigator Two'],
    ['MRN', (c) => ({ ...c, mrn: MRN_TWO }), mrnEnding(MRN_TWO)],
    ['Encounter type', (c) => ({ ...c, encounterTypeId: ENT_TWO_ID, encounterTypeNameSnapshot: 'Inbound callback' }), 'Inbound callback'],
    ['Encounter date and time', (c) => ({ ...c, encounterLocal: '2026-10-02T10:30', encounterAtIso: '2026-10-02T14:30:00.000Z' }), '10:30'],
    ['Source reference', (c) => ({ ...c, sourceReference: CHANGED.sourceReference }), CHANGED.sourceReference],
    ['L1 rating', (c) => ({ ...c, results: { ...c.results, L1: result(3) } }), '3'],
    ['L2 comment', (c) => ({ ...c, results: { ...c.results, L2: { ...c.results.L2, comment: CHANGED.l2Comment } } }), CHANGED.l2Comment],
    ['L2 evidence timestamp', (c) => ({ ...c, results: { ...c.results, L2: { ...c.results.L2, evidenceTimestamp: '03:10' } } }), '03:10'],
    ['L3 N/A justification', (c) => ({ ...c, results: { ...c.results, L3: { ...c.results.L3, naJustification: CHANGED.l3JustificationEdited } } }), CHANGED.l3JustificationEdited],
    ['RF-04 evidence timestamp', (c) => ({ ...c, flags: { 'RF-04': { ...c.flags['RF-04'], evidenceTimestamp: '04:35' } } }), '04:35'],
    ['RF-04 comment', (c) => ({ ...c, flags: { 'RF-04': { ...c.flags['RF-04'], comment: CHANGED.rf04Comment } } }), CHANGED.rf04Comment],
    ['CF-01', (c) => ({ ...c, flags: { ...c.flags, 'CF-01': selectedFlag('CF-01') } }), ''],
    ['RF-04', (c) => ({ ...c, flags: {} }), ''],
    ['Overall comment', (c) => ({ ...c, overallComment: CHANGED.overallComment }), CHANGED.overallComment],
  ];

  // @spec UI-PAGE-DIFF-008
  it.each(SINGLE_CHANGES)('shows "%s" whenever that rework-editable field changed alone', async (fieldLabel, change, after) => {
    const before = BASE();
    await openRecord(versionedRecord([{ content: before }, { content: change(before) }]), '?compare=1..2');
    await findVersionsSection();
    await waitFor(() => expect(changeRow(fieldLabel, '', after), `the change row "${fieldLabel}"`).not.toBeNull(), FIND);
  });
});

describe('version labels', () => {
  // @spec UI-PAGE-DIFF-009
  it.each(Object.keys(VERSION_REASON_LABELS).filter((key) => key !== 'submitted'))(
    'labels each compared version with its VERSION_REASON_LABELS reason (version 2: %s)',
    async (reasonKey) => {
      const record = versionedRecord([
        { content: contentOne() },
        { content: contentOne({ overallComment: CHANGED.overallComment }), reasonKey },
      ]);
      if (reasonKey === 'admin_reopened') {
        record.administrativeReopenings = [
          {
            id: ulidId('HIS', 60),
            sequence: 1,
            reason: TEXT.reopenReason,
            destination: 'qas_rework',
            actorUserId: PEOPLE.administrator.id,
            reopenedAtIso: '2026-10-03T17:00:00.000Z',
            priorStatus: 'closed',
            priorClosure: null,
            withdrawnAttemptId: null,
            openedAttemptId: ulidId('ATT', 8),
            createdVersionNumber: 2,
            withdrawnOpsUserId: null,
          },
        ];
      }
      await openRecord(record, '?compare=1..2');
      await findVersionsSection();
      await waitFor(() => expectPair(1, 2, 2, { 2: reasonKey }), FIND);
    },
  );

  // @spec UI-PAGE-DIFF-009, UI-PAGE-DIFF-010, EVAL-REOPEN-013
  it('labels a version an Administrator reopening created "Version 2: Administrator reopening to QAS Rework" with the reopening reason beneath', async () => {
    await openRecord(reopenedToReworkAndClosed(), '?compare=2..3');
    const section = await findVersionsSection();
    await waitFor(() => expectPair(2, 3, 3, { 2: 'admin_reopened', 3: 'rework_resubmitted' }), FIND);
    expect(versionLabel(2, 'admin_reopened')).toBe('Version 2: Administrator reopening to QAS Rework');

    const reopeningLabel = innermostWith(section, versionLabel(2, 'admin_reopened'));
    const reason = innermostWith(section, TEXT.reopenReason);
    expect(reason, 'the reopening reason').not.toBeNull();
    expect(precedes(reopeningLabel, reason), 'the reason sits beneath the version label').toBe(true);
    // Once, under the reopening version only.
    expect(versionsText().split(squash(TEXT.reopenReason)).length - 1).toBe(1);
  });

  // @spec UI-PAGE-DIFF-010
  it('shows no reopening reason when neither compared version was created by a reopening', async () => {
    await openRecord(reopenedToReworkAndClosed(), '?compare=1..3');
    await findVersionsSection();
    await waitFor(() => expectPair(1, 3, 3, { 3: 'rework_resubmitted' }), FIND);
    expect(versionsText()).not.toContain(squash(TEXT.reopenReason));
  });
});
