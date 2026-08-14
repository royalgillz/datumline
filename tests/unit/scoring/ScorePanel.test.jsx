// App-level tests for the scoring form's score panel and live score (build
// slice 4, sub-slice 4b, area B6): src/scoring/ScorePanel.jsx in the right
// column of src/scoring/ScoringForm.jsx (decision G78). Covered here: the
// "Score summary" aside and its order, progress ("x of y rated", N/A counts
// as rated), the score from the shared computeWeightedScore under the fetched
// draft configuration (also before a drift is acknowledged), "Not scored",
// "Provisional", the ClassificationBadge from the shared classifyScore with
// the null score passed unchanged, the all-N/A state, the effective severity
// with the Critical Failure override, the threshold band with its marker,
// the flag tags, the SLA row (SlaChip live state and the deadline in the
// attempt's calendar zone, or "SLA not started"), the issues area before and
// after Review and submit, the save state, the two buttons, the polite score
// announcement at most once per second, and the browser result kept as a
// preview only.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it to
// tests/unit/scoring/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Score Panel;
// Write Queue: the save-state indicator; Configuration Drift: the preview
// switches to the fetched configuration at once; Validation and Errors), the
// evaluation workflow design (Scoring form: computeWeightedScore, the null
// score passed to classifyScore unchanged, effective severity beside the
// score), the SLA design (open attempt live state; deadline in
// `calendarSnapshot.timezone` with a zone label) and the data-platform design
// (DATA-DOMAIN-009: the server result is authoritative and stored).
//
// DOM contract the tests rely on (contract choices where the design leaves the
// detail open; scoring-fixtures.js gives the rest):
//   - the panel is the `aside` labelled "Score summary" (scorePanel());
//   - each panel part is an element inside it with
//     `data-slot="score-panel-{part}"`, the parts being progress, score,
//     classification, severity, bands, flags, sla, issues, save-state and
//     actions; a part whose state shows nothing (no classification, no
//     severity) may be left out or rendered empty;
//   - the progress part holds the ring as an `svg` or an element with role
//     progressbar, meter or img;
//   - the bands part holds UI-DS's ThresholdBand; the band names are in its
//     text or its `aria-label`s, one caption per band "{label} {from} to
//     {to}" in bar order; the score marker is the element with
//     `data-slot="threshold-band-marker"` inside it, rendered only while a
//     score exists;
//   - the SLA part holds UI-DS's SlaChip (`data-slot="sla-chip"`), whose
//     deadline is in its text, a `title` or the tooltip it opens on focus;
//   - each issue is a link (role link) inside the issues part;
//   - the score announcement is the text of a polite live region
//     (`aria-live="polite"` or role status) anywhere in the document.
//
// Partial in slice 4: UI-SCORE-PANEL-005 (scoring a returned evaluation with
// its `configSnapshot` lands with rework in slice 5) and DATA-DOMAIN-009
// (later previews). SLA-UI-002 and SLA-UI-003: the read-mode half was built
// in 3d; these tests close the score-panel half.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
// The shared scoring functions are wrapped in spies that call the real ones,
// so the tests can see what the client passes to them.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, render, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { classifyScore } from '../../../src/domain/classification.js';
import { computeWeightedScore } from '../../../src/domain/scoring.js';
import { validateEvaluationForSubmit } from '../../../src/domain/workflow.js';
import { CLASSIFICATION_LABELS } from '../../../src/ui/labels.js';
import { CLASSIFICATION_RAMP } from '../../../src/ui/ClassificationBadge.jsx';
import { formatScore } from '../../../src/ui/format.js';
import { SlaChip } from '../../../src/ui/SlaChip.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { advance, deferred, networkError } from '../../helpers/server/boot-fake-api.js';
import { result } from '../../helpers/server/eval-domain-fixtures.js';
import { activeAttemptOf, mainRegion, PEOPLE, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import {
  bootstrapSnippets,
  closeScoringForm,
  COPY,
  draftConfig,
  EVAL_ID,
  flagCheckbox,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  ratingGroup,
  scorePanel,
  settle,
  START_ISO,
} from '../helpers/scoring-fixtures.js';

vi.mock('../../../src/domain/scoring.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, computeWeightedScore: vi.fn(actual.computeWeightedScore) };
});
vi.mock('../../../src/domain/classification.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, classifyScore: vi.fn(actual.classifyScore) };
});

const { computeWeightedScore: realScore } = await vi.importActual('../../../src/domain/scoring.js');
const { classifyScore: realClassify } = await vi.importActual('../../../src/domain/classification.js');

const DRAFT_HASH = `#/evaluations/${EVAL_ID}`;
const ALL_NA_TEXT = 'All rubrics are N/A; rate at least one to submit';
const CF_OVERRIDE = '(Critical Failure override)';
const MIN_ENCOUNTER_DATE = '2026-01-01';
const DRIFTED_REVISION = 'cfg-8e3f1a0c6d24b957';

/** The fixtures' HAVEN configuration with weights L1 10, L2 60, L3 30 and bands from 95, 85 and 80. */
function reweightedConfig(overrides = {}) {
  const base = draftConfig('HAVEN');
  const weights = { L1: 10, L2: 60, L3: 30 };
  return draftConfig('HAVEN', {
    rubrics: base.rubrics.map((rubric) => ({ ...rubric, weight: weights[rubric.code] })),
    classificationBands: [
      { key: 'meets_standard', minScore: 95 },
      { key: 'medium', minScore: 85 },
      { key: 'high', minScore: 80 },
      { key: 'critical', minScore: 0 },
    ],
    ...overrides,
  });
}

/** The score the shared functions give `results` under `config`, as the panel shows it. */
function expectedScore(config, results) {
  return formatScore(realScore(config.rubrics, results).score);
}

/** The classification label the shared functions give `results` under `config`, or null. */
function expectedClassification(config, results) {
  const key = realClassify(config.classificationBands, realScore(config.rubrics, results).score);
  return key === null ? null : CLASSIFICATION_LABELS[key];
}

afterEach(() => {
  closeScoringForm();
});

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  computeWeightedScore.mockClear();
  classifyScore.mockClear();
});

// ---------------------------------------------------------------------------
// Reading the panel

const PARTS = ['progress', 'score', 'classification', 'severity', 'bands', 'flags', 'sla', 'issues', 'save-state', 'actions'];

function textOf(el) {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The panel part `name`, or null. */
function part(name) {
  return scorePanel()?.querySelector(`[data-slot="score-panel-${name}"]`) ?? null;
}

function partText(name) {
  return textOf(part(name));
}

/** The panel's text without the parts named in `skip` (the band names hold "Critical"). */
function panelTextWithout(...skip) {
  const copy = scorePanel()?.cloneNode(true);
  if (!copy) return '';
  for (const name of skip) copy.querySelector(`[data-slot="score-panel-${name}"]`)?.remove();
  return textOf(copy);
}

/** The bands part's text plus every aria-label inside it. */
function bandsText() {
  const bands = part('bands');
  if (!bands) return '';
  const labels = [bands, ...bands.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label') ?? '');
  return [textOf(bands), ...labels].join(' ');
}

function bandMarker() {
  return part('bands')?.querySelector('[data-slot="threshold-band-marker"]') ?? null;
}

/** The text of every polite live region that carries a score reading. */
function politeScoreText() {
  return [...document.querySelectorAll('[aria-live], [role="status"]')]
    .filter((el) => {
      const live = el.getAttribute('aria-live');
      return live === 'polite' || (live === null && el.getAttribute('role') === 'status');
    })
    .map(textOf)
    .filter((t) => /\d+\.\d%|Not scored|All rubrics are N\/A/.test(t))
    .join(' | ');
}

/** The reference SlaChip's text for `attempt` at `now`. */
function slaChipText(attempt, now) {
  const { container, unmount } = render(
    <TooltipProvider>
      <SlaChip attempt={attempt} now={now} />
    </TooltipProvider>,
  );
  const text = textOf(container.querySelector('[data-slot="sla-chip"]'));
  unmount();
  return text;
}

/** The SLA part's text, its titles and the tooltip its chip opens on focus. */
async function slaPartTimeText() {
  const sla = part('sla');
  const parts = [textOf(sla), ...[...(sla?.querySelectorAll('[title]') ?? [])].map((el) => el.getAttribute('title'))];
  const chip = sla?.querySelector('[data-slot="sla-chip"]');
  if (chip) {
    await act(async () => {
      chip.focus();
    });
    await advance(500);
    for (const tip of document.querySelectorAll('[role="tooltip"]')) parts.push(textOf(tip));
    await act(async () => {
      chip.blur();
    });
  }
  return parts.join(' ');
}

async function clickPanelButton(app, name) {
  await app.user.click(within(scorePanel()).getByRole('button', { name }));
  await settle(40);
}

async function toggleFlag(app, code) {
  const box = flagCheckbox(code);
  if (!box) throw new Error(`No checkbox for flag ${code}`);
  await app.user.click(box);
  await settle(10);
}

/** Every key anywhere in a JSON value. */
function keysDeep(value, out = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => keysDeep(v, out));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      out.add(key);
      keysDeep(v, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

describe('the panel and its parts', () => {
  // @spec UI-SCORE-PANEL-001
  it('renders the score panel as an aside labelled "Score summary"', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const panel = scorePanel();
    expect(panel, 'the Score summary panel').not.toBeNull();
    expect(panel.tagName).toBe('ASIDE');
    expect(within(document.body).getByRole('complementary', { name: COPY.scoreSummary })).toBe(panel);
  });

  // @spec UI-SCORE-PANEL-002
  it('shows progress, score, classification, effective severity, threshold band, flags, SLA, issues, save state and buttons from top to bottom', async () => {
    const app = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });
    // A Critical Failure shows the severity part beside the classification (UI-SCORE-PANEL-011).
    await toggleFlag(app, 'CF-01');

    const nodes = PARTS.map((name) => part(name));
    nodes.forEach((node, i) => expect(node, `the ${PARTS[i]} part`).not.toBeNull());
    for (let i = 1; i < nodes.length; i += 1) {
      const follows = nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING;
      expect(follows, `${PARTS[i]} comes after ${PARTS[i - 1]}`).toBeTruthy();
    }
  });

  // @spec UI-SCORE-PANEL-020
  it('shows a secondary "Save draft" button and a primary "Review and submit" button', async () => {
    await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });
    const actions = part('actions');
    expect(actions, 'the actions part').not.toBeNull();
    const save = within(actions).getByRole('button', { name: 'Save draft' });
    const review = within(actions).getByRole('button', { name: 'Review and submit' });
    // UI-DS Button variants: secondary is the outlined surface button, primary the brand fill.
    expect(save.className).toMatch(/\bbg-surface\b/);
    expect(save.className).not.toMatch(/\bbg-brand\b/);
    expect(review.className).toMatch(/\bbg-brand\b/);
  });
});

describe('progress', () => {
  // @spec UI-SCORE-PANEL-003, EVAL-FORM-010
  it('shows a progress ring and "{rated} of {total} rated"', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const progress = part('progress');
    expect(progress, 'the progress part').not.toBeNull();
    expect(progress.querySelector('svg, [role="progressbar"], [role="meter"], [role="img"]'), 'the progress ring').not.toBeNull();
    expect(partText('progress')).toContain('0 of 3 rated');

    await rate(app.user, 'L1', 4);
    expect(partText('progress')).toContain('1 of 3 rated');
  });

  // @spec UI-SCORE-PANEL-004
  it('counts a rubric rated N/A as rated', async () => {
    const app = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });
    expect(partText('progress')).toContain('2 of 3 rated');

    await rate(app.user, 'L3', 'N/A');
    expect(partText('progress')).toContain('3 of 3 rated');
  });
});

describe('score and classification', () => {
  // @spec UI-SCORE-PANEL-005, EVAL-FORM-001
  it('scores a new form against the draft configuration fetched with { programCode }', async () => {
    const config = reweightedConfig();
    const app = await openScoringForm({ hash: NEW_FORM_HASH, draftConfigs: { HAVEN: config } });
    const requests = app.draftConfigRequests();
    expect(requests.length, 'the draft configuration is fetched').toBeGreaterThan(0);
    expect(requests[0].body).toEqual({ programCode: 'HAVEN' });

    await rate(app.user, 'L1', 5);
    await rate(app.user, 'L2', 2);
    const results = { L1: result(5), L2: result(2) };
    // L1 5 at weight 10 and L2 2 at weight 60 give 48.6%; the fixtures' default weights would give 74.3%.
    expect(expectedScore(config, results)).toBe('48.6%');
    expect(partText('score')).toContain('48.6%');
  });

  // @spec UI-SCORE-PANEL-005, EVAL-FORM-001
  it('scores a never-submitted draft against the fetched draft configuration', async () => {
    const config = reweightedConfig();
    const app = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()], draftConfigs: { HAVEN: config } });
    expect(app.draftConfigRequests().map((r) => r.body)).toContainEqual({ programCode: 'HAVEN' });
    expect(partText('score')).toContain(expectedScore(config, neverSubmittedDraft().content.results));
    expect(partText('score')).toContain('48.6%');
  });

  // @spec UI-SCORE-PANEL-005
  it('scores a drifted draft with the newly fetched configuration even before the drift is acknowledged', async () => {
    const config = reweightedConfig({ configRevision: DRIFTED_REVISION });
    const record = neverSubmittedDraft({
      configDrift: {
        configRevision: DRIFTED_REVISION,
        removedRubricCodes: [],
        addedRubricCodes: [],
        removedFlagCodes: [],
        addedFlagCodes: [],
        changedWeights: [
          { code: 'L1', from: 40, to: 10 },
          { code: 'L2', from: 30, to: 60 },
        ],
        changedBands: [
          { key: 'meets_standard', from: 85, to: 95 },
          { key: 'medium', from: 75, to: 85 },
          { key: 'high', from: 65, to: 80 },
        ],
      },
    });
    await openScoringForm({ hash: DRAFT_HASH, records: [record], draftConfigs: { HAVEN: config } });

    const acknowledge = within(document.body).queryByRole('checkbox', { name: /I have reviewed these changes/ });
    expect(acknowledge, 'the drift acknowledgement').not.toBeNull();
    expect(acknowledge.checked || acknowledge.getAttribute('aria-checked') === 'true').toBe(false);
    expect(partText('score')).toContain('48.6%');
    expect(partText('score')).not.toContain('74.3%');
  });

  // @spec UI-SCORE-PANEL-006
  it('shows "Not scored" while no rubric is rated 1 to 5 and at least one is not N/A', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    expect(partText('score')).toContain('Not scored');

    await rate(app.user, 'L1', 'N/A');
    expect(partText('score')).toContain('Not scored');
    expect(partText('score')).not.toMatch(/\d+\.\d%/);

    await rate(app.user, 'L2', 3);
    expect(partText('score')).not.toContain('Not scored');
  });

  // @spec UI-SCORE-PANEL-007, UI-SCORE-PANEL-009, EVAL-FORM-010
  it('labels the score and the classification "Provisional" while a rubric is unrated, and drops the label once every rubric is rated', async () => {
    const app = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });
    expect(partText('score')).toContain('Provisional');
    expect(partText('classification')).toContain('Provisional');

    await rate(app.user, 'L3', 4);
    expect(partText('score')).not.toContain('Provisional');
    expect(partText('classification')).not.toContain('Provisional');
  });

  // @spec UI-SCORE-PANEL-005, UI-SCORE-PANEL-008
  it('shows formatScore of the shared computeWeightedScore and a ClassificationBadge from the shared classifyScore', async () => {
    const config = draftConfig('HAVEN');
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: DRAFT_HASH, records: [draft] });

    // L1 5 and L2 2 at weights 40 and 30: 74.3%, High.
    const score = expectedScore(config, draft.content.results);
    const label = expectedClassification(config, draft.content.results);
    expect(score).toBe('74.3%');
    expect(label).toBe(CLASSIFICATION_LABELS.high);
    expect(partText('score')).toContain(score);
    expect(partText('classification')).toContain(label);
    const hue = CLASSIFICATION_RAMP.high.hue.split(' ');
    const badge = [...part('classification').querySelectorAll('*')].find((el) => hue.every((c) => el.classList.contains(c)));
    expect(badge, 'the ClassificationBadge in the High hue').toBeTruthy();
  });

  // @spec UI-SCORE-PANEL-010, EVAL-FORM-011
  it('shows no classification while no rubric is rated 1 to 5 (never "0% Critical")', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const noClassification = () => {
      const text = partText('classification');
      for (const word of Object.values(CLASSIFICATION_LABELS)) expect(text, 'no classification label').not.toContain(word);
      const rest = panelTextWithout('bands');
      expect(rest).not.toMatch(/\b0(\.0)?%/);
      expect(rest).not.toContain(CLASSIFICATION_LABELS.critical);
    };
    noClassification();

    await rate(app.user, 'L1', 'N/A');
    noClassification();

    await rate(app.user, 'L2', 1);
    expect(partText('classification')).toContain(expectedClassification(draftConfig('HAVEN'), { L1: result('na'), L2: result(1) }));
  });

  // @spec EVAL-FORM-008
  it('recomputes the live score with the shared functions under the fetched configuration when a rating or N/A changes', async () => {
    const config = reweightedConfig();
    const app = await openScoringForm({ hash: NEW_FORM_HASH, draftConfigs: { HAVEN: config } });
    computeWeightedScore.mockClear();
    classifyScore.mockClear();

    const lastScoreCall = () => computeWeightedScore.mock.calls.at(-1);
    const sameRubrics = (rubrics) => rubrics.map(({ code, weight }) => ({ code, weight }));

    await rate(app.user, 'L1', 4);
    expect(computeWeightedScore, 'recomputed on a rating').toHaveBeenCalled();
    expect(sameRubrics(lastScoreCall()[0])).toEqual(sameRubrics(config.rubrics));
    expect(lastScoreCall()[1]?.L1?.rating).toBe(4);
    expect(classifyScore).toHaveBeenCalledWith(config.classificationBands, 80);
    expect(partText('score')).toContain('80.0%');
    // 80.0 is High under the fetched bands (Medium under the fixtures' default bands).
    expect(partText('classification')).toContain(CLASSIFICATION_LABELS.high);

    await rate(app.user, 'L2', 2);
    expect(partText('score')).toContain(expectedScore(config, { L1: result(4), L2: result(2) }));

    computeWeightedScore.mockClear();
    await rate(app.user, 'L2', 'N/A');
    expect(computeWeightedScore, 'recomputed on N/A').toHaveBeenCalled();
    expect(lastScoreCall()[1]?.L2?.rating).toBe('na');
    expect(partText('score')).toContain('80.0%');
  });

  // @spec EVAL-FORM-008, UI-SCORE-PANEL-011
  it('recomputes the preview when a flag changes', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 5);
    // The severity equals the classification: the classification badge alone says it.
    expect(partText('severity')).toBe('');
    expect(partText('classification')).toContain(CLASSIFICATION_LABELS.meets_standard);

    await toggleFlag(app, 'RF-04');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.high}`);

    await toggleFlag(app, 'RF-04');
    expect(partText('severity')).toBe('');
    expect(partText('classification')).toContain(CLASSIFICATION_LABELS.meets_standard);
  });

  // @spec EVAL-FORM-016
  it('passes the computeWeightedScore score to classifyScore unchanged, never coercing a null score to 0, and shows no classification for it', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    computeWeightedScore.mockClear();
    classifyScore.mockClear();

    await rate(app.user, 'L1', 4);
    await rate(app.user, 'L1', 'N/A');
    await rate(app.user, 'L2', 'N/A');
    await rate(app.user, 'L3', 'N/A');

    const scores = new Set(computeWeightedScore.mock.results.filter((r) => r.type === 'return').map((r) => r.value.score));
    expect(scores.has(null), 'the all-N/A form scores null').toBe(true);
    expect(classifyScore).toHaveBeenCalled();
    for (const [, score] of classifyScore.mock.calls) {
      expect(scores.has(score), `classifyScore got ${score}, a score computeWeightedScore returned`).toBe(true);
      expect(score).not.toBe(0);
    }
    const text = partText('classification');
    for (const word of Object.values(CLASSIFICATION_LABELS)) expect(text).not.toContain(word);
  });

  // @spec UI-SCORE-PANEL-023, EVAL-FORM-015
  it('shows "All rubrics are N/A; rate at least one to submit" in place of the score and no classification when every rubric is N/A', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 'N/A');
    await rate(app.user, 'L2', 'N/A');
    await rate(app.user, 'L3', 'N/A');

    const score = partText('score');
    expect(score).toContain(ALL_NA_TEXT);
    expect(score).not.toContain('Not scored');
    expect(score).not.toMatch(/\d+(\.\d)?%/);
    const classification = partText('classification');
    for (const word of Object.values(CLASSIFICATION_LABELS)) expect(classification).not.toContain(word);
    expect(panelTextWithout('bands')).not.toContain(CLASSIFICATION_LABELS.critical);
  });
});

describe('effective severity, band and flags', () => {
  // Walkthrough S17, critique C20: "High" and "Severity: High" stacked said one fact twice.
  // @spec UI-SCORE-PANEL-011, EVAL-FORM-012
  it('shows the classification badge alone while the effective severity equals it, and the SeverityBadge once a flag raises it', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 2);
    // 40.0% is Critical by classification, and nothing raises the severity above it.
    expect(partText('classification')).toContain(CLASSIFICATION_LABELS.critical);
    expect(part('severity')).toBeNull();

    await rate(app.user, 'L1', 5);
    expect(partText('classification')).toContain(CLASSIFICATION_LABELS.meets_standard);
    expect(part('severity')).toBeNull();

    await toggleFlag(app, 'RF-04');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.high}`);
    expect(partText('severity')).not.toContain(CF_OVERRIDE);
    expect(partText('classification')).toContain(CLASSIFICATION_LABELS.meets_standard);
  });

  // @spec UI-SCORE-PANEL-011, UI-SCORE-PANEL-012
  it('shows the severity for a selected Critical Failure before any rating, with "(Critical Failure override)"', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await toggleFlag(app, 'CF-01');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.critical}`);
    expect(partText('severity')).toContain(CF_OVERRIDE);
  });

  // @spec UI-SCORE-PANEL-024
  it('shows the severity from the selected flags alone while no rubric has a numeric rating, with no classification', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await toggleFlag(app, 'RF-07');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.medium}`);
    expect(partText('classification'), 'no classification without a numeric rating').toBe('');

    await toggleFlag(app, 'RF-04');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.high}`);
    expect(partText('severity')).not.toContain(CF_OVERRIDE);

    // An N/A rating is not numeric: the flags still decide alone.
    await rate(app.user, 'L1', 'N/A');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.high}`);
    expect(partText('classification')).toBe('');
  });

  // @spec UI-SCORE-PANEL-012
  it('shows "(Critical Failure override)" only while a Critical Failure forces the severity', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 5);
    await toggleFlag(app, 'RF-04');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.high}`);
    expect(partText('severity')).not.toContain(CF_OVERRIDE);

    await toggleFlag(app, 'CF-01');
    expect(partText('severity')).toContain(`Severity: ${CLASSIFICATION_LABELS.critical}`);
    expect(partText('severity')).toContain(CF_OVERRIDE);
  });

  // @spec UI-SCORE-PANEL-022
  it('shows no severity badge and the band without a marker while nothing is rated 1 to 5 and no flag is selected', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    expect(partText('severity')).not.toContain('Severity');
    expect(part('bands'), 'the threshold band').not.toBeNull();
    expect(bandMarker(), 'no score marker').toBeNull();

    await rate(app.user, 'L1', 'N/A');
    expect(partText('severity')).not.toContain('Severity');
    expect(bandMarker(), 'no score marker with only N/A').toBeNull();
  });

  // @spec UI-SCORE-PANEL-013
  it("shows the configuration's thresholds as a band diagram labelled with the band names, with a marker at the score while one exists", async () => {
    const config = reweightedConfig();
    const app = await openScoringForm({ hash: NEW_FORM_HASH, draftConfigs: { HAVEN: config } });
    const before = bandsText();
    for (const word of Object.values(CLASSIFICATION_LABELS)) expect(before, `band name ${word}`).toContain(word);
    for (const threshold of ['95', '85', '80']) expect(before, `threshold ${threshold}`).toContain(threshold);
    expect(bandMarker()).toBeNull();

    await rate(app.user, 'L1', 4);
    expect(bandMarker(), 'the score marker').not.toBeNull();
    expect(bandsText()).toContain('80.0%');
    // At the score: 80% along the 0 to 100 scale, where the High band starts.
    expect(bandMarker().style.left).toBe('80%');
  });

  // @spec UI-SCORE-PANEL-028
  it('lists the band captions in the bar order, lowest band first, so each sits in step with its segment', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    // The captions are in the band's accessible name; on screen the band names follow the bar once, left to right (UI-DS-PRIM-025).
    const band = document.querySelector('[data-slot="score-panel-bands"] [data-slot="threshold-band"]');
    const named = band.getAttribute('aria-label').replace(/^.*Bands: /, '').split(', ');
    const captions = named.map((caption) => /^(.*) (\d+) to (\d+)$/.exec(caption.trim()));
    expect(captions.every(Boolean), 'each caption reads "{band label} {from} to {to}"').toBe(true);
    const shownNames = band.querySelector('[data-slot="threshold-band-names"]').textContent.replace(/^Bands, left to right: /, '').split(', ');
    expect(shownNames).toEqual(captions.map((m) => m[1]));
    expect(captions.map((m) => m[1])).toEqual(['critical', 'high', 'medium', 'meets_standard'].map((key) => CLASSIFICATION_LABELS[key]));
    const floors = captions.map((m) => Number(m[2]));
    expect(floors, 'rising thresholds from left to right').toEqual([...floors].sort((a, b) => a - b));
    // Each caption ends where the next begins, the last at 100.
    expect(captions.map((m) => Number(m[3]))).toEqual([...floors.slice(1), 100]);
  });

  // @spec UI-SCORE-PANEL-014
  it('shows a tag for each selected flag', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    expect(partText('flags')).not.toMatch(/RF-04|CF-01|RF-07/);

    await toggleFlag(app, 'RF-04');
    await toggleFlag(app, 'CF-01');
    expect(partText('flags')).toContain('RF-04');
    expect(partText('flags')).toContain('CF-01');
    expect(partText('flags')).not.toContain('RF-07');

    await toggleFlag(app, 'RF-04');
    expect(partText('flags')).not.toContain('RF-04');
    expect(partText('flags')).toContain('CF-01');
  });
});

describe('SLA row', () => {
  // @spec UI-SCORE-PANEL-015, SLA-UI-002
  // The QAS Rework case is a fixture record holding an open qas_rework attempt; the rework page mode arrives in slice 5.
  it.each([
    ['QAS Submission', 'qas_submission'],
    ['QAS Rework', 'qas_rework'],
  ])('shows a live SlaChip for the open %s attempt', async (_name, stageType) => {
    // Due Soon two minutes after the start, so the fake clock crosses it in a few ticks of the form's 1 s timer.
    const stored = storedAttempt({ n: 1, stageType, owner: PEOPLE.qas, dueSoonAtIso: new Date(Date.parse(START_ISO) + 120_000).toISOString() });
    const draft = neverSubmittedDraft({ slaAttempts: [stored], activeAttempt: activeAttemptOf(stored) });
    await openScoringForm({ hash: DRAFT_HASH, records: [draft] });
    const chipText = () => textOf(part('sla')?.querySelector('[data-slot="sla-chip"]'));
    expect(part('sla')?.querySelector('[data-slot="sla-chip"]'), 'the panel SlaChip').not.toBeNull();
    expect(chipText()).toContain(slaChipText(draft.activeAttempt, START_ISO));
    expect(partText('sla')).not.toContain(COPY.slaNotStarted);

    // At the Due Soon point the chip moves on without a reload.
    const dueSoonMs = Date.parse(draft.activeAttempt.dueSoonAtIso) - Date.parse(START_ISO);
    const later = new Date(Date.parse(START_ISO) + dueSoonMs + 60_000).toISOString();
    const atDueSoon = slaChipText(draft.activeAttempt, later);
    expect(atDueSoon).not.toBe(slaChipText(draft.activeAttempt, START_ISO));
    await advance(dueSoonMs + 60_000);
    expect(chipText()).toContain(atDueSoon);
  });

  // @spec SLA-UI-003
  it("shows the deadline in the attempt's calendarSnapshot.timezone with an explicit zone label", async () => {
    const draft = neverSubmittedDraft({ calendarTimeZone: 'America/Los_Angeles' });
    await openScoringForm({ hash: DRAFT_HASH, records: [draft] });
    const text = (await slaPartTimeText()).replace(/\s+/g, '');
    // The deadline 2026-10-08T22:00Z is 3:00 PM in Los Angeles (PDT); the organization zone would read 6:00 PM EDT.
    expect(text).toContain('3:00PMPDT');
    expect(text).not.toContain('6:00PM');
  });

  // @spec UI-SCORE-PANEL-016
  it('shows "SLA not started" while the evaluation has no open QAS-stage attempt', async () => {
    await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft({ sla: false })] });
    expect(partText('sla')).toContain(COPY.slaNotStarted);
    expect(part('sla')?.querySelector('[data-slot="sla-chip"]')).toBeNull();
    closeScoringForm();

    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(partText('sla')).toContain(COPY.slaNotStarted);
    expect(part('sla')?.querySelector('[data-slot="sla-chip"]')).toBeNull();
    closeScoringForm();

    // An open attempt of another stage is not a QAS-stage attempt.
    const other = storedAttempt({ n: 1, stageType: 'qa_lead_review', owner: PEOPLE.qas });
    await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft({ slaAttempts: [other], activeAttempt: activeAttemptOf(other) })] });
    expect(partText('sla')).toContain(COPY.slaNotStarted);
    expect(part('sla')?.querySelector('[data-slot="sla-chip"]')).toBeNull();
  });
});

describe('issues', () => {
  // @spec UI-SCORE-PANEL-017
  it('shows only neutral completion facts before Review and submit', async () => {
    await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });
    const issues = part('issues');
    expect(issues, 'the issues part').not.toBeNull();
    expect(partText('issues')).toContain('1 rubric unrated');
    expect(partText('issues')).not.toMatch(/\bissues?\b/i);
    expect(within(issues).queryAllByRole('link')).toHaveLength(0);
    closeScoringForm();

    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(partText('issues')).toContain('3 rubrics unrated');
  });

  // @spec UI-SCORE-PANEL-018, UI-SCORE-PANEL-017
  it('after Review and submit shows the issue count with each issue as a link to its field, on this form instance only', async () => {
    const draft = neverSubmittedDraft();
    const config = draftConfig('HAVEN');
    const snippets = bootstrapSnippets();
    const fields = validateEvaluationForSubmit(
      draft.content,
      { ...config, minEncounterDate: MIN_ENCOUNTER_DATE },
      START_ISO,
      (id) => snippets.find((s) => s.id === id) ?? null,
    );
    const count = Object.keys(fields).length;
    expect(Object.keys(fields), 'L3 is unrated').toContain('content.results.L3.rating');

    const app = await openScoringForm({ hash: DRAFT_HASH, records: [draft] });
    await clickPanelButton(app, 'Review and submit');

    expect(partText('issues')).toMatch(new RegExp(`\\b${count} issues?\\b`));
    const links = within(part('issues')).getAllByRole('link');
    expect(links).toHaveLength(count);
    const l3 = links.find((link) => /L3/.test(textOf(link))) ?? links[0];
    await app.user.click(l3);
    await settle(10);
    const group = ratingGroup('L3');
    expect(group === document.activeElement || group.contains(document.activeElement), 'focus on the L3 rating').toBe(true);

    // A fresh instance (a reload) starts again with neutral facts.
    closeScoringForm();
    await openScoringForm({ hash: DRAFT_HASH, records: [draft] });
    expect(partText('issues')).toContain('1 rubric unrated');
    expect(within(part('issues')).queryAllByRole('link')).toHaveLength(0);
  });
});

describe('issue labels', () => {
  // @spec UI-SCORE-PANEL-025
  it('labels each issue link with the field words then the message, and reads "No issues" once the list is empty', async () => {
    const draft = neverSubmittedDraft();
    const snippets = bootstrapSnippets();
    const fields = validateEvaluationForSubmit(
      draft.content,
      { ...draftConfig('HAVEN'), minEncounterDate: MIN_ENCOUNTER_DATE },
      START_ISO,
      (id) => snippets.find((s) => s.id === id) ?? null,
    );
    expect(Object.keys(fields).sort(), 'the fixture draft fails on the overall comment and the unrated L3').toEqual(['content.overallComment', 'content.results.L3.rating']);

    const app = await openScoringForm({ hash: DRAFT_HASH, records: [draft] });
    await clickPanelButton(app, 'Review and submit');
    const links = within(part('issues')).getAllByRole('link');
    expect(links.map(textOf).sort()).toEqual([`L3 rating: ${fields['content.results.L3.rating']}`, `Overall comment: ${fields['content.overallComment']}`].sort());

    await rate(app.user, 'L3', 5);
    await app.user.type(within(mainRegion()).getByRole('textbox', { name: /^Overall comment/ }), 'Clear call with a full closing summary.');
    await settle(20);
    expect(partText('issues')).toBe('No issues');
    expect(within(part('issues')).queryAllByRole('link')).toHaveLength(0);
  });
});

describe('save state', () => {
  // @spec UI-SCORE-PANEL-019
  it('shows the save state the write queue reports: Unsaved changes, Saving, Not saved with Retry, Draft saved', async () => {
    const gate = deferred();
    const app = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()], actionResponders: { update: [gate] } });
    expect(partText('save-state')).not.toContain('Unsaved changes');

    await rate(app.user, 'L3', 4);
    expect(partText('save-state')).toContain('Unsaved changes');

    await clickPanelButton(app, 'Save draft');
    expect(partText('save-state')).toContain('Saving');

    await act(async () => {
      gate.release(networkError());
    });
    await settle(40);
    expect(partText('save-state')).toContain('Not saved');
    expect(within(scorePanel()).getByRole('button', { name: 'Retry' })).toBeTruthy();

    await clickPanelButton(app, 'Retry');
    expect(partText('save-state')).toMatch(/Draft saved/);
    expect(partText('save-state')).not.toMatch(/Unsaved changes|Not saved|Saving/);
  });
});

describe('live score announcement', () => {
  // @spec UI-SCORE-PANEL-021
  it('announces score changes through a polite live region at most once per second', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const baseline = politeScoreText();
    const samples = [];

    // Three score changes within the same second: 100.0%, 91.4%, 82.0%.
    await rate(app.user, 'L1', 5);
    samples.push(politeScoreText());
    await rate(app.user, 'L2', 4);
    samples.push(politeScoreText());
    await rate(app.user, 'L3', 3);
    samples.push(politeScoreText());

    const changes = [baseline, ...samples].filter((text, i, all) => i > 0 && text !== all[i - 1]);
    expect(changes.length, 'at most one announcement in the first second').toBeLessThanOrEqual(1);

    await advance(1_100);
    expect(politeScoreText(), 'the latest score is announced').toContain('82.0%');
    expect(partText('score')).toContain('82.0%');
  });
});

describe('the browser result is a preview', () => {
  // @spec DATA-DOMAIN-009
  it('never sends its computed score, classification or severity; the server computes and stores them', async () => {
    const app = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });
    await rate(app.user, 'L3', 4);
    await toggleFlag(app, 'RF-07');
    expect(partText('score')).toMatch(/\d+\.\d%/);

    await clickPanelButton(app, 'Save draft');
    const updates = app.actions(EVAL_ID, 'update');
    expect(updates.length, 'one update sent').toBeGreaterThan(0);
    for (const request of updates) {
      const keys = keysDeep(request.body);
      for (const key of ['score', 'scoreClassification', 'effectiveSeverity']) expect(keys.has(key), `no ${key} in the update`).toBe(false);
    }
  });
});
