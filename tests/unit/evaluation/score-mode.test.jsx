// App-level tests for the evaluation page in `score` mode (build slice 4,
// sub-slice 4b, area B1): src/evaluation/EvaluationPage.jsx hosts the
// scoring form (src/scoring/ScoringForm.jsx) in its main column and the
// score panel in its right column for the assigned QAS on a never-submitted
// draft and on #/evaluations/new; a returned record keeps the read layout
// until slice 5 (decision G79); a draft read by anyone else stays in read
// mode; `step=review` is handed to the scoring workspace in score mode and
// removed from the URL outside it; the score-mode focus regions (decision
// G80: `summary` on the score panel aside, `sla` on its SLA row, `timeline`
// on a collapsed History disclosure below the overall comment); one h1 from
// the page header (decision G81) and the breadcrumb; the main-column order;
// the narrow sticky bottom bar and its expansion.
//
// Staged under tests/_pending/unit/evaluation/; the 4b pre-flight moves it
// to tests/unit/evaluation/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: `score` renders the scoring workspace left and the score panel
// right; Deep links: `step=review` in and outside `score` mode; Record
// Column focus map), docs/intent/workspace-ui/scoring-form/scoring-form-design.md
// (Lifecycle in the Form; Layout: main-column order and the narrow bottom
// bar "77.4% · Medium (provisional) · 7/10 · [Review]" that expands on tap;
// Score Panel), the design-system design (one h1 per page; the top bar does
// not repeat the title except as the current crumb), NOTIF-LINK-010 (summary,
// sla and timeline in every evaluation state) and the slice-4 decisions
// G79, G80, G81 and G84 in docs/research/slice4/decisions-4.md.
//
// Partial in slice 4: UI-PAGE-MODE-010 (returned evaluations in slice 5),
// UI-SCORE-LAYOUT-001 (the rework banner in slice 5), UI-DS-PAGE-001 and
// UI-DS-PAGE-003 (the slice-4 pages). The sticky right column and the
// scroll padding of the bottom bar need real layout and are in
// tests/e2e/scoring-form.spec.js.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { computeWeightedScore, NA_RATING } from '../../../src/domain/scoring.js';
import { classifyScore } from '../../../src/domain/classification.js';
import { formatScore } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, label } from '../../../src/ui/labels.js';
import { advance, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { buildVersion, result, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import {
  draftSummary,
  mainRegion,
  pageH1s,
  pageHeader,
  precedes,
  reworkInProgress,
  squash,
  stageStepper,
} from '../../helpers/ui/evaluation-projections.js';
import {
  breadcrumbText,
  closeScoringForm,
  COPY,
  draftConfig,
  fieldControl,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  ratingGroup,
  scoreBar,
  scoringFormRoot,
  scorePanel,
  sectionHeading,
  settle,
  topBar,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: each
// openScoringForm re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const EARLIER_STEP = /This notification is about an earlier step/;
const UNKNOWN_SECTION = /The link pointed to a section that does not exist/;

afterEach(() => {
  closeScoringForm();
});

function hashQuery() {
  const hash = window.location.hash;
  const at = hash.indexOf('?');
  return new URLSearchParams(at === -1 ? '' : hash.slice(at + 1));
}

/** The children of the lowest common ancestor of `a` and `b` that hold each. */
function columnsOf(a, b) {
  let parent = a?.parentElement ?? null;
  while (parent && !parent.contains(b)) parent = parent.parentElement;
  const pick = (node) => [...(parent?.children ?? [])].find((child) => child.contains(node)) ?? null;
  return { parent, first: pick(a), second: pick(b) };
}

/**
 * The form's main column: the child of the scoring form root (which holds the score panel too, scoring-form
 * design Keyboard Model) that holds the Call details heading.
 */
function formColumn() {
  const root = scoringFormRoot();
  const heading = sectionHeading(COPY.callDetails);
  return [...(root?.children ?? [])].find((child) => child.contains(heading)) ?? null;
}

/** The rubric radiogroups in document order. */
function ratingGroups() {
  return within(mainRegion()).queryAllByRole('radiogroup', { name: /^Rating for / });
}

function overallComment() {
  return within(mainRegion()).queryByLabelText(COPY.overallComment, { exact: true });
}

// ---------------------------------------------------------------------------

describe('which records the score host renders', () => {
  // @spec UI-PAGE-MODE-010, UI-SCORE-LIFE-001
  it('renders the scoring form in the main column and the score panel in the right column for the assigned QAS on a draft', async () => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('score');
    const form = formColumn();
    const panel = scorePanel();
    expect(scoringFormRoot(), 'the scoring form root').not.toBeNull();
    expect(form, 'the form column').not.toBeNull();
    expect(panel, 'the score panel aside').not.toBeNull();
    expect(scoringFormRoot().contains(panel), 'the panel is part of the scoring form').toBe(true);
    expect(form.contains(panel), 'the panel sits outside the form column').toBe(false);
    const { first, second } = columnsOf(form, panel);
    expect(first, 'the form column').not.toBeNull();
    expect(second, 'the panel column').not.toBeNull();
    expect(first).not.toBe(second);
    expect(precedes(first, second), 'the form column comes first (left)').toBe(true);

    // The form holds the record's content, not the read layout's record sections.
    expect(fieldControl('MRN')).toHaveValue(draft.content.mrn);
    expect(within(panel).getByRole('button', { name: 'Save draft' })).toBeTruthy();
    expect(mainRegion().querySelector('#decision'), 'no read-layout record section').toBeNull();
  });

  // @spec UI-PAGE-MODE-010, UI-SCORE-LIFE-001
  it('renders the scoring form on #/evaluations/new, where no record exists yet', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(scoringFormRoot()).not.toBeNull();
    expect(scorePanel()).not.toBeNull();
    expect(fieldControl('MRN')).toHaveValue('');
  });

  // @spec UI-SCORE-LIFE-001
  it('keeps the read layout for a QA Lead reading the draft summary of a QAS draft', async () => {
    const summary = draftSummary();
    await openScoringForm({ role: 'qa_lead', hash: `#/evaluations/${summary.id}`, records: [summary] });
    expect(scoringFormRoot()).toBeNull();
    expect(scorePanel()).toBeNull();
    expect(mainRegion().querySelector('#summary')).not.toBeNull();
  });

  // @spec UI-PAGE-MODE-010, UI-SCORE-LIFE-001
  it('hosts the scoring form in rework mode for a returned evaluation the QAS may update', async () => {
    const returned = reworkInProgress({ reworkInProgress: false, allowedActions: ['update', 'submit'] });
    await openScoringForm({ hash: `#/evaluations/${returned.id}`, records: [returned] });
    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('score');
    expect(scoringFormRoot(), 'the scoring form hosts a returned record from slice 5').not.toBeNull();
    expect(scorePanel()).not.toBeNull();
    expect(mainRegion().querySelector('#decision'), 'no read-layout record section').toBeNull();
  });
});

describe('step=review', () => {
  // @spec UI-PAGE-LINK-018
  it('hands step=review to the scoring workspace in score mode: the parameter stays in the URL and the workspace receives it', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}?step=review`, records: [draft] });
    await advance(100);
    await settle(20);

    expect(hashQuery().get('step')).toBe('review');
    expect(window.location.hash.startsWith(`#/evaluations/${draft.id}`)).toBe(true);
    // The workspace acts on the parameter: the review of the saved version is previewed.
    const previews = app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview');
    expect(previews.some((r) => r.body?.evaluationId === draft.id), 'submitPreview for the saved draft').toBe(true);
  });

  // @spec UI-PAGE-LINK-018
  it('hands step=review to the scoring workspace for a returned evaluation the page hosts in rework mode', async () => {
    const returned = reworkInProgress({ reworkInProgress: false, allowedActions: ['update', 'submit'] });
    const app = await openScoringForm({ hash: `#/evaluations/${returned.id}?step=review`, records: [returned] });
    await advance(100);
    await settle(20);

    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('score');
    expect(scoringFormRoot()).not.toBeNull();
    expect(hashQuery().get('step')).toBe('review');
    const previews = app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview');
    expect(previews.some((r) => r.body?.evaluationId === returned.id), 'submitPreview for the returned record').toBe(true);
  });

  // @spec UI-PAGE-LINK-019
  it('removes step from the URL by replace when the page opens outside score mode', async () => {
    const summary = draftSummary();
    const app = await openScoringForm({ role: 'qa_lead', hash: `#/evaluations/${summary.id}?step=review`, records: [summary] });
    await advance(100);
    await settle(20);
    expect(hashQuery().has('step')).toBe(false);
    expect(window.location.hash).toBe(`#/evaluations/${summary.id}`);
    expect(app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview')).toHaveLength(0);
  });
});

describe('no version comparison in score mode', () => {
  // @spec UI-PAGE-DIFF-012, UI-PAGE-HEADER-017
  it('removes compare from the URL by replace with no warning and shows no versions section', async () => {
    const draft = neverSubmittedDraft();
    const replace = vi.spyOn(window.history, 'replaceState');
    const push = vi.spyOn(window.history, 'pushState');
    try {
      await openScoringForm({ hash: `#/evaluations/${draft.id}?compare=1..2`, records: [draft] });
      await advance(100);
      await settle(20);

      expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('score');
      expect(hashQuery().has('compare')).toBe(false);
      expect(window.location.hash).toBe(`#/evaluations/${draft.id}`);
      const urls = (spy) => spy.mock.calls.map((call) => String(call[2] ?? ''));
      expect(urls(replace).some((url) => url.endsWith(`#/evaluations/${draft.id}`)), 'compare dropped by replace').toBe(true);
      expect(urls(push).some((url) => url.endsWith(`#/evaluations/${draft.id}`)), 'no push drops it').toBe(false);
      expect(document.body.textContent).not.toContain('That version comparison is not available');
      expect(document.getElementById('versions')).toBeNull();
    } finally {
      replace.mockRestore();
      push.mockRestore();
    }
  });

  // @spec UI-PAGE-DIFF-012, UI-PAGE-HEADER-017
  it('offers no Compare versions in score mode, even for a record with two versions', async () => {
    const versions = [1, 2].map((n) => buildVersion(n, { reasonKey: n === 1 ? 'submitted' : 'rework_resubmitted', content: validContent() }));
    const draft = neverSubmittedDraft({ versions });
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await settle(20);
    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('score');

    // deleteDraft keeps the menu present, so the missing entry is the comparison's own rule.
    const trigger = within(pageHeader()).queryByRole('button', { name: 'More actions' });
    expect(trigger, 'the header offers More actions for deleteDraft').not.toBeNull();
    trigger.focus();
    await app.user.keyboard('{Enter}');
    await settle(20);
    expect(screen.queryByRole('menu'), 'the menu opened').not.toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Compare versions' })).toBeNull();
  });

  // A returned evaluation is in score mode whether or not the page hosts its form yet: the comparison follows the
  // page mode, not the form host (evaluation-page Decisions row "Comparison keyed on the page mode").
  // @spec UI-PAGE-DIFF-012
  it('offers no comparison for a returned evaluation with two versions, whichever layout shows it', async () => {
    const versions = [1, 2].map((n) => buildVersion(n, { reasonKey: n === 1 ? 'submitted' : 'rework_resubmitted', content: validContent() }));
    const returned = reworkInProgress({ reworkInProgress: false, allowedActions: ['update', 'submit', 'deleteDraft'], versions });
    const app = await openScoringForm({ hash: `#/evaluations/${returned.id}?compare=1..2`, records: [returned] });
    await advance(100);
    await settle(20);

    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('score');
    expect(hashQuery().has('compare'), 'compare dropped by replace').toBe(false);
    expect(document.getElementById('versions'), 'no versions section').toBeNull();
    expect(document.body.textContent).not.toMatch(/Compare with \d/);
    expect(document.body.textContent).not.toMatch(/Compare versions \d+ and \d+/);
    const trigger = within(pageHeader()).queryByRole('button', { name: 'More actions' });
    if (trigger) {
      trigger.focus();
      await app.user.keyboard('{Enter}');
      await settle(20);
      expect(screen.queryByRole('menuitem', { name: 'Compare versions' })).toBeNull();
    }
  });
});

describe('focus regions in score mode (G80)', () => {
  // @spec NOTIF-LINK-010, UI-PAGE-RECORD-033
  it('provides summary on the score panel aside, sla on its SLA row and timeline on a collapsed History disclosure', async () => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    const panel = scorePanel();
    const summary = document.getElementById('summary');
    expect(summary, '#summary').not.toBeNull();
    expect(summary === panel || summary.contains(panel) || panel.contains(summary), '#summary is the score panel aside').toBe(true);

    const sla = document.getElementById('sla');
    expect(sla, '#sla').not.toBeNull();
    expect(panel.contains(sla), '#sla is a row of the score panel').toBe(true);

    const timeline = document.getElementById('timeline');
    expect(timeline, '#timeline').not.toBeNull();
    expect(precedes(overallComment(), timeline), 'the History disclosure sits below the overall comment').toBe(true);
    const disclosure = within(timeline).getByRole('button', { name: /History/ });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('history-timeline'), 'the collapsed disclosure renders no timeline').toBeNull();
  });

  // @spec NOTIF-LINK-010, UI-PAGE-RECORD-033
  it.each(['summary', 'sla', 'timeline'])('opens focus=%s on an own draft at its region, without the earlier-step or unknown-section notice', async (key) => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}?focus=${key}`, records: [draft] });
    await advance(10);
    await settle(10);

    expect(document.getElementById(key)?.hasAttribute('data-highlighted'), `#${key} is highlighted`).toBe(true);
    expect(mainRegion().textContent).not.toMatch(EARLIER_STEP);
    expect(mainRegion().textContent).not.toMatch(UNKNOWN_SECTION);
    if (key === 'timeline') {
      // The timeline focus opens the History disclosure, so the timeline it holds is shown.
      expect(within(document.getElementById('timeline')).getByRole('button', { name: /History/ })).toHaveAttribute('aria-expanded', 'true');
      expect(document.getElementById('history-timeline'), 'the timeline inside the disclosure').not.toBeNull();
    }
  });

  // @spec UI-PAGE-RECORD-033, NOTIF-LINK-010
  it('opens the collapsed History disclosure when a later focus=timeline link reaches the draft already open', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    const button = () => within(document.getElementById('timeline')).getByRole('button', { name: /History/ });
    expect(button()).toHaveAttribute('aria-expanded', 'false');

    await app.navigateTo(`#/evaluations/${draft.id}?focus=timeline`);
    await advance(10);
    await settle(10);

    expect(button()).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('history-timeline'), 'the timeline inside the disclosure').not.toBeNull();
    expect(document.getElementById('timeline')?.hasAttribute('data-highlighted'), '#timeline is highlighted').toBe(true);
  });
});

describe('the record gone while the form is dirty', () => {
  // A background read answers 404 while the scoring form holds typed text: the user stays on the route, the
  // record guard message takes the workspace's place, and the typed text stays in a PreservedText block.
  // @spec UI-NAV-GUARD-008
  it('keeps the user on the route with the record guard message and the typed text until it is dismissed', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    const typed = 'Caller asked twice about the referral before it was explained.';
    await app.user.type(overallComment(), typed);
    await settle(20);

    await app.removeRecord(draft.id);
    await advance(10);
    await settle(20);

    expect(window.location.hash).toBe(`#/evaluations/${draft.id}`);
    expect(mainRegion().textContent).toContain('This record is not available to you');
    expect(scoringFormRoot(), 'the workspace is replaced').toBeNull();
    expect(screen.queryAllByRole('dialog'), 'no forced-navigation dialog').toHaveLength(0);
    const block = within(mainRegion()).getByRole('button', { name: 'Copy text' }).closest('div.flex.flex-col');
    expect(block?.textContent ?? '').toContain(typed);

    await app.user.click(within(mainRegion()).getByRole('button', { name: 'Dismiss' }));
    await settle(20);
    expect(mainRegion().textContent).not.toContain(typed);
    expect(window.location.hash).toBe(`#/evaluations/${draft.id}`);
  });

  // A clean form has nothing to keep: the record guard comes through the forced navigation as before.
  // @spec UI-NAV-GUARD-008
  it('shows no PreservedText block when nothing was typed', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    await app.removeRecord(draft.id);
    await advance(10);
    await settle(20);
    expect(mainRegion().textContent).toContain('This record is not available to you');
    expect(within(mainRegion()).queryByRole('button', { name: 'Copy text' })).toBeNull();
  });
});

describe('the header, h1 and breadcrumb (G81)', () => {
  // @spec UI-DS-PAGE-001
  it('has exactly one h1 on the new form ("New evaluation") and on a draft in score mode (its ID)', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(pageH1s().map((h) => h.textContent.trim())).toEqual([COPY.newHeading]);
    closeScoringForm();

    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    expect(pageH1s()).toHaveLength(1);
    expect(pageH1s()[0].textContent).toContain(draft.id);
  });

  // The parent crumb is the Evaluations item as the QAS's sidebar labels it (shell design, "Breadcrumb parent label").
  // @spec UI-DS-PAGE-003, UI-NAV-MENU-018, UI-NAV-MENU-025
  it('shows the title in the top bar only as the current crumb', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(breadcrumbText()).toBe(squash('My evaluations / New evaluation'));
    // Outside the crumb the top bar names the page nowhere; the "+ New evaluation" action is a control, not the title.
    const bar = topBar().cloneNode(true);
    bar.querySelector('nav[aria-label="Breadcrumb"]')?.remove();
    for (const link of bar.querySelectorAll('a[href$="#/evaluations/new"]')) link.remove();
    expect(bar.textContent).not.toContain(COPY.newHeading);
    closeScoringForm();

    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    expect(breadcrumbText()).toBe(squash(`My evaluations / ${draft.id}`));
    const barTwo = topBar().cloneNode(true);
    barTwo.querySelector('nav[aria-label="Breadcrumb"]')?.remove();
    expect(barTwo.textContent).not.toContain(draft.id);
  });

  // @spec UI-SCORE-LIFE-002
  it('renders the new form header without the stage stepper or page banners, and the score panel reads "SLA not started"', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    expect(stageStepper()).toBeNull();
    // No page banner (UI-PAGE's banners are status or alert regions) between the header and Call details.
    const callHeading = sectionHeading(COPY.callDetails);
    const banners = [...mainRegion().querySelectorAll('[role="status"], [role="alert"]')].filter((el) => precedes(el, callHeading));
    expect(banners, 'page banners above Call details').toEqual([]);
    expect(within(scorePanel()).getByText(COPY.slaNotStarted)).toBeTruthy();
  });
});

describe('main-column order', () => {
  // @spec UI-SCORE-LAYOUT-001, UI-SCORE-LAYOUT-002, UI-SCORE-LAYOUT-003
  it('orders header, Call details, Red Flags and Critical Failures, the rubric rows, then the overall comment', async () => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    const h1 = pageH1s()[0];
    const call = sectionHeading(COPY.callDetails);
    const flags = sectionHeading(COPY.flagsHeading);
    const groups = ratingGroups();
    const comment = overallComment();
    expect(call, 'Call details heading').not.toBeNull();
    expect(flags, 'flags heading').not.toBeNull();
    expect(groups).toHaveLength(draftConfig().rubrics.length);
    expect(comment, 'Overall comment').not.toBeNull();

    expect(precedes(h1, call)).toBe(true);
    // The flags section directly under Call details and above the rubric list.
    expect(precedes(call, flags)).toBe(true);
    for (const field of ['Program', 'Care Navigator', 'MRN', 'Encounter type', 'Encounter date and time', 'Source reference']) {
      const control = fieldControl(field) ?? within(scoringFormRoot()).queryByText(field);
      expect(control, field).not.toBeNull();
      expect(precedes(control, flags), `${field} before the flags`).toBe(true);
    }
    for (const group of groups) expect(precedes(flags, group), 'flags before every rubric').toBe(true);
    // The overall comment beneath the rubric list.
    expect(precedes(groups.at(-1), comment)).toBe(true);
    expect(ratingGroup('L1')).toBe(groups[0]);
  });
});

describe('the narrow sticky bottom bar', () => {
  const PARTLY_RATED = { L1: result(5), L2: result(2, { comment: 'Did not ask about the missed appointment.', evidenceTimestamp: '03:10' }) };

  // @spec UI-SCORE-LAYOUT-005
  it('below 1024 px shows the score, the classification with "(provisional)", "{rated}/{total}" and a Review button', async () => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], width: 800 });

    const bar = scoreBar();
    expect(bar, 'the sticky bottom bar').not.toBeNull();
    const config = draftConfig();
    const { score } = computeWeightedScore(config.rubrics, PARTLY_RATED);
    const classification = classifyScore(config.classificationBands, score);
    const text = bar.textContent ?? '';
    expect(text).toContain(formatScore(score));
    expect(text).toContain(label(CLASSIFICATION_LABELS, classification));
    expect(text).toContain('(provisional)');
    expect(squash(text)).toContain(`2/${config.rubrics.length}`);
    expect(within(bar).getByRole('button', { name: 'Review' })).toBeTruthy();
  });

  // @spec UI-SCORE-LAYOUT-005
  it('reads "Not scored" before any rating and "All rubrics N/A" while every rubric is N/A', async () => {
    const empty = neverSubmittedDraft({ content: { ...neverSubmittedDraft().content, results: {} } });
    await openScoringForm({ hash: `#/evaluations/${empty.id}`, records: [empty], width: 800 });
    expect(scoreBar().textContent).toContain('Not scored');
    expect(squash(scoreBar().textContent)).toContain('0/3');
    closeScoringForm();

    const na = (text) => result(NA_RATING, { naJustification: text });
    const allNa = neverSubmittedDraft({
      content: { ...neverSubmittedDraft().content, results: { L1: na('Caller hung up first.'), L2: na('Transfer, need known.'), L3: na('Caller hung up early.') } },
    });
    await openScoringForm({ hash: `#/evaluations/${allNa.id}`, records: [allNa], width: 800 });
    expect(scoreBar().textContent).toContain('All rubrics N/A');
    expect(squash(scoreBar().textContent)).toContain('3/3');
    expect(scoreBar().textContent).not.toContain('(provisional)');
  });

  // @spec UI-SCORE-LAYOUT-005
  it('Review in the bar triggers Review and submit (the preview of the saved draft)', async () => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], width: 800 });
    await app.user.click(within(scoreBar()).getByRole('button', { name: 'Review' }));
    await settle(20);
    const previews = app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview');
    expect(previews.some((r) => r.body?.evaluationId === draft.id)).toBe(true);
  });

  // @spec UI-SCORE-REVIEW-032
  it('runs the preview while the client validation fails, lists its errors, and stays on the form without ?step=review', async () => {
    const draft = neverSubmittedDraft(); // L3 unrated: the client validation fails
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], width: 800 });
    await app.user.click(within(scoreBar()).getByRole('button', { name: 'Review' }));
    await settle(20);
    const previews = app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview');
    expect(previews.some((r) => r.body?.evaluationId === draft.id)).toBe(true);
    expect(window.location.hash).not.toMatch(/step=review/);
    expect(document.getElementById('rubric-L3-rating')).toHaveAttribute('aria-invalid', 'true');
  });

  // @spec UI-SCORE-REVIEW-032
  it("adds the preview's field errors to the issue list beside the client validation errors, and stays without ?step=review", async () => {
    const draft = neverSubmittedDraft(); // L3 unrated: the client validation fails
    const MRN_MESSAGE = 'This MRN is not on file.';
    const previewResponder = (request) =>
      reply(200, {
        data: {
          evaluationId: request.body?.evaluationId ?? null,
          canSubmit: false,
          fields: { 'content.mrn': MRN_MESSAGE },
          duplicateMatches: [],
          breachRequirement: null,
          rework: null,
          configRevision: draftConfig('HAVEN').configRevision,
        },
        meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
      });
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], width: 1280, previewResponder });
    await app.user.click(within(scorePanel()).getByRole('button', { name: 'Review and submit' }));
    await settle(40);

    expect(app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview').some((r) => r.body?.evaluationId === draft.id)).toBe(true);
    const issues = squash(scorePanel().querySelector('[data-slot="score-panel-issues"]')?.textContent ?? '');
    expect(issues, 'the client validation error').toContain(squash('Rate this rubric from 1 to 5 or N/A.'));
    expect(issues, "the preview's field error").toContain(squash(MRN_MESSAGE));
    expect(fieldControl('MRN')).toHaveAttribute('aria-invalid', 'true');
    expect(window.location.hash).not.toMatch(/step=review/);
  });

  // @spec UI-SCORE-LAYOUT-006
  it.each(['click', 'Enter', 'Space'])('expands to the full score panel when the bar is activated by %s', async (how) => {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], width: 800 });
    const toggle = scoreBar().querySelector('button[aria-expanded]');
    expect(toggle, 'the bar expand control').not.toBeNull();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    if (how === 'click') await app.user.click(toggle);
    else {
      await act(async () => toggle.focus());
      await app.user.keyboard(how === 'Enter' ? '{Enter}' : ' ');
    }
    await settle(10);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = scorePanel();
    expect(panel, 'the full score panel').not.toBeNull();
    expect(panel.closest('[hidden]'), 'the panel is not hidden').toBeNull();
    expect(within(panel).getByRole('button', { name: 'Save draft' })).toBeTruthy();
  });

  // @spec UI-SCORE-LAYOUT-004
  it('at 1024 px and wider shows the score panel in the right column and no bottom bar', async () => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], width: 1280 });
    const panel = scorePanel();
    expect(panel).not.toBeNull();
    const { first, second } = columnsOf(formColumn(), panel);
    expect(second?.contains(panel)).toBe(true);
    expect(precedes(first, second)).toBe(true);
    const bar = scoreBar();
    expect(bar === null || bar.closest('[hidden]') !== null || bar.getAttribute('aria-hidden') === 'true', 'no bottom bar at desktop width').toBe(true);
  });
});
