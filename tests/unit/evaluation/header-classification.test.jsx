// The evaluation page header's classification while scoring, on a draft's
// read layout and under a Critical Failure override, and its closure and
// rework labels (build slice 11, sub-slice 11b, area B9; decisions G290 and
// G294 in docs/research/slice11/decisions-11.md; slice-4 finding C6,
// slice-5 W7, C12 and C22).
//
// G290: in score mode and on a draft's read layout the header shows the
// live preview score with the classification marked "Provisional", so it
// never reads "Not classified" beside a score panel showing a score; under a
// Critical Failure override the SeverityBadge comes first and the
// classification reads as a neutral "Score band: {label}".
// G294: the header's closure line uses the short form of CLOSURE_KIND_LABELS
// (as the stage stepper does), and the rework title's "{n}" is the version
// being revised, the record's `currentVersionNumber`.
//
// Spec citations: UI-PAGE-HEADER-025 with UI-DS-STATUS-015 (the provisional
// score) and UI-PAGE-HEADER-026 with UI-DS-STATUS-016 (the override order and
// the neutral score band). UI-PAGE-HEADER-010, 013, 021 and 024 and
// UI-SCORE-LIFE-016 are reworded by G290 and G294 with their [x] markers kept,
// and are re-verified here.
//
// Pre-flight markers to re-check: the draft read layout case needs the
// program's draft configuration on the read view (slice 10, G252: weights
// from the current draft configuration); if 10b has not closed, that test
// stays staged.
//
// DOM contract these tests read beside the design text (G290):
//   - the preview in the header is formatScore of the shared
//     computeWeightedScore over the configuration's rubrics and the record's
//     current results, with the ClassificationBadge of classifyScore over the
//     configuration's bands and the word "Provisional" in the header while
//     a rubric is unrated (the score panel's rule, UI-SCORE-PANEL-007 and
//     009); with no rubric rated 1 to 5 the header shows no score;
//   - under an override the classification is plain text "Score band:
//     {label}" with no status hue (no `status-*-fg` or `status-*-bg` class
//     on it or its wrappers inside the header), after the SeverityBadge in
//     document order;
//   - the header is tests/helpers/ui/evaluation-projections.js pageHeader().
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO through the page
// harnesses. Test data only: every name, MRN and ID is fictional.

import { waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { classifyScore } from '../../../src/domain/classification.js';
import { computeWeightedScore } from '../../../src/domain/scoring.js';
import { formatScore } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, CLOSURE_KIND_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { closeScoringForm, draftConfig, neverSubmittedDraft, openScoringForm, rate, settle } from '../helpers/scoring-fixtures.js';
import { openReworkForm } from '../helpers/rework-fixtures.js';
import { result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import {
  closedRecord,
  closeEvaluationPage,
  openEvaluationPage,
  pageH1,
  pageHeader,
  PEOPLE,
  scoredContent,
  squash,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Testing Library's waitFor drives the clock only through a `jest` global under Vitest fake timers.
globalThis.jest = { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) };

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const STATUS_HUE = /\bstatus-(success|warning|high|danger)-(fg|bg)\b/;
const SCORE_TEXT = /\d+\.\d%/;

let harness = null;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  if (harness === 'scoring') closeScoringForm();
  if (harness === 'page') closeEvaluationPage();
  harness = null;
});

async function openForm(options) {
  harness = 'scoring';
  return openScoringForm(options);
}

async function openPage(options) {
  harness = 'page';
  return openEvaluationPage(options);
}

function headerText() {
  const header = pageHeader();
  expect(header, 'the evaluation page header').not.toBeNull();
  return squash(header.textContent);
}

/** The preview the score panel shows for `results` under HAVEN's draft configuration. */
function previewOf(results) {
  const config = draftConfig('HAVEN');
  const score = computeWeightedScore(config.rubrics, results).score;
  return { score, classification: classifyScore(config.classificationBands, score) };
}

/** The innermost element of the header whose text holds `text` (whitespace ignored). */
function innermostInHeader(text) {
  const header = pageHeader();
  const wanted = squash(text);
  const hits = [...header.querySelectorAll('*')].filter((el) => squash(el.textContent).includes(wanted));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** True when `el` or a wrapper of it inside the header carries a status hue class. */
function hasStatusHue(el) {
  const header = pageHeader();
  for (let node = el; node && node !== header.parentElement; node = node.parentElement) {
    if (STATUS_HUE.test(node.getAttribute?.('class') ?? '')) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------

describe('score mode: the header follows the live preview', () => {
  // @spec UI-PAGE-HEADER-010, UI-PAGE-HEADER-021, UI-PAGE-HEADER-025, UI-DS-STATUS-015
  it('shows the preview score with its classification marked "Provisional" while a rubric is unrated, never "Not classified"', async () => {
    const draft = neverSubmittedDraft(); // L1 5, L2 2 rated, L3 unrated
    await openForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    const expected = previewOf(draft.content.results);
    expect(expected.score).not.toBeNull();
    await waitFor(() => expect(headerText()).toContain(squash(formatScore(expected.score))), FIND);
    const text = headerText();
    expect(text).toContain(squash(label(CLASSIFICATION_LABELS, expected.classification)));
    expect(text).toContain('Provisional');
    expect(text).not.toContain(squash('Not classified'));
  });

  // @spec UI-PAGE-HEADER-010, UI-PAGE-HEADER-025
  it('updates the header score and classification as the user rates', async () => {
    const draft = neverSubmittedDraft();
    const app = await openForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await rate(app.user, 'L3', 4);
    await settle(20);
    const expected = previewOf({ ...draft.content.results, L3: result(4) });
    await waitFor(() => expect(headerText()).toContain(squash(formatScore(expected.score))), FIND);
    expect(headerText()).toContain(squash(label(CLASSIFICATION_LABELS, expected.classification)));
    expect(headerText()).not.toContain(squash('Not classified'));
  });

  // @spec UI-PAGE-HEADER-021, UI-PAGE-HEADER-025
  it('shows no score in the header while no rubric is rated 1 to 5', async () => {
    const draft = neverSubmittedDraft({ content: validContent({ results: { L1: result('na', { naJustification: 'Caller disconnected before the greeting finished.' }) }, flags: {}, overallComment: null }) });
    await openForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await waitFor(() => expect(pageH1()).not.toBeNull(), FIND);
    await settle(20);
    const text = headerText();
    expect(text).not.toMatch(SCORE_TEXT);
    expect(text).not.toContain('Provisional');
    for (const key of Object.keys(CLASSIFICATION_LABELS)) expect(text, key).not.toContain(squash(label(CLASSIFICATION_LABELS, key)));
  });
});

describe("a draft's read layout", () => {
  // @spec UI-PAGE-HEADER-021, UI-PAGE-HEADER-025, UI-DS-STATUS-015
  it('shows the computed score marked "Provisional" on a deleted draft the Administrator reads, not "Not scored" above rated rubrics', async () => {
    const draft = neverSubmittedDraft({
      deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.administrator.id, reason: TEXT.deleteReason },
      slaAttempts: [],
      activeAttempt: null,
      allowedActions: ['restoreDraft'],
    });
    await openForm({ role: 'administrator', hash: `#/evaluations/${draft.id}`, records: [draft] });
    const expected = previewOf(draft.content.results);
    await waitFor(() => expect(headerText()).toContain(squash(formatScore(expected.score))), FIND);
    const text = headerText();
    expect(text).toContain('Provisional');
    expect(text).toContain(squash(label(CLASSIFICATION_LABELS, expected.classification)));
    expect(text).not.toContain(squash('Not scored'));
    expect(text).not.toContain(squash('Not classified'));
  });
});

describe('a Critical Failure override', () => {
  /** Submitted at 88.0 (Meets Standard) with CF-01 forcing the effective severity to Critical. */
  function overridden() {
    return submittedForReview({
      content: scoredContent({ results: { L1: result(5), L2: result(4), L3: result(4) }, flags: { 'CF-01': selectedFlag('CF-01') } }),
      score: 88,
      scoreClassification: 'meets_standard',
      effectiveSeverity: 'critical',
    });
  }

  // @spec UI-PAGE-HEADER-010, UI-PAGE-HEADER-024, UI-PAGE-HEADER-026, UI-DS-STATUS-016
  it('puts the SeverityBadge first and reads the classification as a neutral "Score band: {label}"', async () => {
    await openPage({ role: 'qa_lead', records: [overridden()] });
    await waitFor(() => expect(headerText()).toContain(squash('Score band:')), FIND);
    const text = headerText();
    const severityAt = text.indexOf(squash('Severity: Critical'));
    const bandAt = text.indexOf(squash(`Score band: ${label(CLASSIFICATION_LABELS, 'meets_standard')}`));
    expect(severityAt, 'the SeverityBadge').toBeGreaterThanOrEqual(0);
    expect(bandAt, 'the score band').toBeGreaterThanOrEqual(0);
    expect(severityAt, 'severity before the score band').toBeLessThan(bandAt);
    expect(text).toContain(squash('(Critical Failure override)'));

    const band = innermostInHeader(`Score band: ${label(CLASSIFICATION_LABELS, 'meets_standard')}`);
    expect(band).not.toBeNull();
    expect(hasStatusHue(band), 'the score band carries no status hue').toBe(false);
    // No green Meets Standard badge anywhere in the header.
    expect(pageHeader().querySelector('[class*="status-success-"]'), 'no success hue in the header').toBeNull();
  });

  // @spec UI-PAGE-HEADER-010, UI-PAGE-HEADER-024, UI-PAGE-HEADER-026
  it('keeps the coloured ClassificationBadge and no "Score band" wording when no Critical Failure overrides', async () => {
    // The default projection: 76.0 Medium, RF-04 raising the severity to High (no override).
    await openPage({ role: 'qa_lead', records: [submittedForReview()] });
    await waitFor(() => expect(headerText()).toContain(squash(label(CLASSIFICATION_LABELS, 'medium'))), FIND);
    expect(headerText()).not.toContain(squash('Score band'));
    const badge = innermostInHeader(label(CLASSIFICATION_LABELS, 'medium'));
    expect(hasStatusHue(badge), 'the Medium badge keeps its hue').toBe(true);
  });
});

describe('closure and rework labels', () => {
  // @spec UI-PAGE-HEADER-013
  it('writes the closure kind in its short form, as the stage stepper does (G294)', async () => {
    await openPage({ role: 'qa_lead', records: [closedRecord({ kind: 'not_escalated' })] });
    const short = label(CLOSURE_KIND_LABELS, 'not_escalated', { short: true });
    const long = label(CLOSURE_KIND_LABELS, 'not_escalated');
    expect(short).not.toBe(long);
    await waitFor(() => expect(headerText()).toContain(squash(`Closed Oct 6, 2026 (${short})`)), FIND);
    expect(headerText()).not.toContain(squash(`(${long})`));
  });

  // @spec UI-PAGE-HEADER-013
  it('writes a kind with one form unchanged (G294)', async () => {
    await openPage({ role: 'qa_lead', records: [closedRecord({ kind: 'coaching_accepted' })] });
    const short = label(CLOSURE_KIND_LABELS, 'coaching_accepted', { short: true });
    await waitFor(() => expect(headerText()).toContain(squash(`Closed Oct 6, 2026 (${short})`)), FIND);
  });

  // @spec UI-SCORE-LIFE-016
  it('numbers the rework title with the version being revised, the record\'s currentVersionNumber (G294)', async () => {
    harness = 'scoring';
    const app = await openReworkForm();
    const n = app.record.currentVersionNumber;
    await waitFor(() => expect(squash(pageH1()?.textContent)).toBe(squash(`Rework of ${app.record.id} (version ${n})`)), FIND);
    expect(squash(pageH1().textContent)).not.toContain(squash(`(version ${n + 1})`));
  });
});
