// App-level tests for the evaluation page in `review` mode (build slice 5,
// sub-slice 5b, area A6): the left column's Record, Timeline and Versions
// tabs beside the review decision panel; the `tab` deep-link parameter and
// a `focus` region that lies in another tab; `focus=decision` landing on
// the review panel; the `coaching` focus on an `assigned_ops` record with no
// coaching started landing on the `decision` section (decision G123); the
// one-column order below 1024 px; and the sticky bottom bar
// (src/evaluation/StickyActionBar.jsx) that carries the panel's primary
// button, scrolls to an incomplete panel and sends exactly as the panel
// button does.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths
// below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: an action panel on the right gives the left column the Record,
// Timeline and Versions tabs; Layout: below 1024 px one column with the
// action panel section before the record and a sticky bottom bar; Record
// Column: the NOTIF focus key mapping; Deep-Link Parameters: the `tab` and
// `focus` rows), the evaluation-workflow design (EVAL-REVIEW-001: the review
// page shows the latest version, the diff, every rework round, the SLA
// attempts and the decision panel in one place; EVAL-ACTIONS-014: attempt
// times in the attempt's calendar zone) and decisions G99, G100 and G123 in
// docs/research/slice5/decisions-5.md.
//
// DOM contract the tests rely on:
//   - Design-fixed: the review panel root carries `data-shortcut-region`
//     and holds the h2 "Review decision"; action cards are radios named by
//     their ACTION_LABELS label; the primary button is named by the chosen
//     action's label; the tabs are a tablist in main with the tabs
//     "Record", "Timeline" and "Versions"; record regions keep their element
//     IDs (`summary`, `rework-reason`, `sla`, `decision`, `timeline`).
//   - Contract choices where the designs leave the detail open: the sticky
//     bottom bar is the element `[data-slot="sticky-action-bar"]` and its
//     button is named by the chosen action's label; the bar scrolls to the
//     panel by calling `scrollIntoView` on the panel root or on the section
//     that holds it (the way the focus landings scroll); each compared
//     version in the Versions tab is labelled "Version {n}: {reason label}"
//     (the 5a VersionComparison contract).
//
// Partial in 5b: UI-PAGE-LAYOUT-004 (the Care Navigator context strip slot
// fills in 5c), UI-PAGE-MODE-020 and UI-PAGE-LINK-016, 017 and 020 (the
// `verify` and `coach` tabs, slice 6), UI-PAGE-RECORD-027 and NOTIF-LINK-003
// (the `verification` and `coaching` panels, slice 6; the `rework_reason`
// score-mode landing is 5b A7's), UI-PAGE-LAYOUT-005, 006 and 008 (the
// coaching and verification bars, slice 6). UI-DS-A11Y-016 needs real
// layout and is checked in tests/e2e/review-layout.spec.js.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT); the open QA Lead Review attempt is due at 18:00 EDT, so no breach
// documentation is needed, and the record is Medium, so Close, not
// escalated needs no comment.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, STAGE_LABELS, label } from '../../../src/ui/labels.js';
import { result } from '../../helpers/server/eval-domain-fixtures.js';
import { CALENDAR_SNAPSHOT } from '../../helpers/server/sla-close-fixtures.js';
import {
  activeAttemptOf,
  closedRecord,
  evaluationProjection,
  mainRegion,
  PEOPLE,
  precedes,
  scoredContent,
  squash,
  stageStepper,
  storedAttempt,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { draftResponse } from '../../helpers/ui/coaching-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, neverSubmittedDraft, openScoringForm, scoringFormRoot, settle } from '../helpers/scoring-fixtures.js';
import { stubIntersectionObserver } from '../helpers/intersection.js';
import { setViewportWidth } from '../helpers/shell.jsx';
import { SHORTCUTS_KEY } from '../../../src/shell/preferences.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Every fake API of this file also answers the program SLA configuration read the review panel's effect summary makes (G121).
vi.mock('../../helpers/server/boot-fake-api.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { PROGRAM_SLA_CONFIG: config } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    createFakeApi(...args) {
      const fake = actual.createFakeApi(...args);
      fake.on('GET', '/api/program-sla-configs', () =>
        actual.reply(200, { data: [{ ...config, programCode: 'HAVEN' }], meta: { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextCursor: null } }),
      );
      return fake;
    },
  };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const WIDE = 1280;
const NARROW = 1023;
const BAR = '[data-slot="sticky-action-bar"]';
const EARLIER_STEP = /This notification is about an earlier step/;
const UNKNOWN_SECTION = 'The link pointed to a section that does not exist.';
const REWORKED_L2_COMMENT = 'Asked about the missed appointment, but only after the caller raised it.';
const CHICAGO = Object.freeze({ ...CALENDAR_SNAPSHOT, timezone: 'America/Chicago' });

const RETURN_REASON_OPTIONS = Object.freeze([
  { code: 'rating_too_high', label: 'Rating too high' },
  { code: 'rating_too_low', label: 'Rating too low' },
  { code: 'evidence_missing', label: 'Evidence missing' },
]);

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/**
 * EV-1034 resubmitted after one rework round and awaiting QA Lead review,
 * read by the QA Lead: version 1 returned with "Rating too low" on L2,
 * version 2 changes the L2 comment; the closed QAS Rework attempt ran under
 * a Chicago calendar snapshot, every other attempt under New York. Medium,
 * so Close, not escalated needs no comment.
 */
function resubmittedForReview() {
  const before = scoredContent({ flags: {} });
  const after = scoredContent({ flags: {}, results: { L1: result(5), L2: result(2, { comment: REWORKED_L2_COMMENT }), L3: result(4) } });
  const submission = storedAttempt({
    n: 1,
    stageType: 'qas_submission',
    owner: PEOPLE.qas,
    startedAtIso: '2026-10-02T13:00:00.000Z',
    dueSoonAtIso: '2026-10-02T17:30:00.000Z',
    deadlineIso: '2026-10-02T22:00:00.000Z',
    followUpAtIso: '2026-10-02T23:00:00.000Z',
    closedAtIso: '2026-10-02T17:00:00.000Z',
  });
  const firstReview = storedAttempt({
    n: 2,
    stageType: 'qa_lead_review',
    startedAtIso: '2026-10-02T17:00:00.000Z',
    dueSoonAtIso: '2026-10-05T17:30:00.000Z',
    deadlineIso: '2026-10-05T22:00:00.000Z',
    followUpAtIso: '2026-10-05T23:00:00.000Z',
    closedAtIso: '2026-10-05T14:00:00.000Z',
  });
  // 09:00 CDT Monday Oct 5 to 10:00 CDT Tuesday Oct 6.
  const rework = {
    ...storedAttempt({
      n: 3,
      stageType: 'qas_rework',
      owner: PEOPLE.qas,
      startedAtIso: '2026-10-05T14:00:00.000Z',
      dueSoonAtIso: '2026-10-06T18:30:00.000Z',
      deadlineIso: '2026-10-06T23:00:00.000Z',
      followUpAtIso: '2026-10-07T23:00:00.000Z',
      closedAtIso: '2026-10-06T15:00:00.000Z',
    }),
    calendarSnapshot: CHICAGO,
  };
  const review = { ...storedAttempt({ n: 4, stageType: 'qa_lead_review' }), effectiveSeveritySnapshot: 'medium' };

  const record = evaluationProjection({
    status: 'submitted',
    versionCount: 2,
    content: after,
    effectiveSeverity: 'medium',
    reviewDecisions: [
      {
        id: ulidId('HIS', 10),
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: '2026-10-05T14:00:00.000Z',
        decidedByUserId: PEOPLE.qa_lead.id,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: firstReview.id,
        returnReasonCodes: [{ code: 'rating_too_low', labelSnapshot: 'Rating too low', target: 'L2' }],
      },
    ],
    reworkHistory: [
      {
        id: ulidId('HIS', 20),
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: TEXT.firstReturnReason,
        reworkTargets: ['content.results.L2'],
        returnedByUserId: PEOPLE.qa_lead.id,
        returnedAtIso: '2026-10-05T14:00:00.000Z',
        returnedVersionNumber: 1,
        qasReworkAttemptId: rework.id,
      },
      {
        id: ulidId('HIS', 21),
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-06T15:00:00.000Z',
        resubmittedByUserId: PEOPLE.qas.id,
        resubmittedVersionNumber: 2,
        scoreBefore: 76,
        scoreAfter: 76,
        classificationBefore: 'medium',
        classificationAfter: 'medium',
        effectiveSeverityBefore: 'medium',
        effectiveSeverityAfter: 'medium',
        changedPaths: ['content.results.L2.comment'],
      },
    ],
    slaAttempts: [submission, firstReview, rework, review],
    activeAttempt: activeAttemptOf(review),
    allowedActions: [
      entry('closeNotEscalated'),
      entry('returnForRework', { reason: true, returnReasonCodes: true }),
      entry('assignToOperations'),
    ],
    returnReasonOptions: RETURN_REASON_OPTIONS.map((o) => ({ ...o })),
  });
  // Version 1 holds the L2 comment as first submitted; version 2 is the shown content.
  const [first, second] = record.versions;
  record.versions = [{ ...first, content: { ...record.content, results: { ...record.content.results, L2: before.results.L2 } } }, second];
  return record;
}

afterEach(() => {
  closeScoringForm();
  delete Element.prototype.scrollIntoView;
  vi.unstubAllGlobals();
});

async function open(query = '', { width = WIDE, record = resubmittedForReview(), role = 'qa_lead' } = {}) {
  const page = await openScoringForm({ role, hash: `${HASH}${query}`, records: [record], width });
  await settle(40);
  return page;
}

// ---------------------------------------------------------------------------
// Readers

function reviewPanel() {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name: 'Review decision' });
  const panel = heading?.closest('[data-shortcut-region]') ?? null;
  expect(panel, 'the review decision panel').not.toBeNull();
  return panel;
}

function tablist() {
  const lists = within(mainRegion()).queryAllByRole('tablist');
  expect(lists, 'one tablist in main').toHaveLength(1);
  return lists[0];
}

function tab(name) {
  return within(tablist()).getByRole('tab', { name });
}

function selectedTab() {
  const selected = within(tablist())
    .getAllByRole('tab')
    .filter((t) => t.getAttribute('aria-selected') === 'true');
  expect(selected, 'exactly one selected tab').toHaveLength(1);
  return squash(selected[0].textContent);
}

/** The tabpanel shown for the selected tab. */
function shownTabPanel() {
  const panels = within(mainRegion())
    .queryAllByRole('tabpanel')
    .filter((p) => !p.hidden && p.getAttribute('data-state') !== 'inactive');
  expect(panels, 'one shown tabpanel').toHaveLength(1);
  return panels[0];
}

function byId(id) {
  const element = document.getElementById(id);
  expect(element, `#${id}`).not.toBeNull();
  return element;
}

function stickyBar() {
  return document.querySelector(BAR);
}


async function choose(page, action) {
  await page.user.click(within(reviewPanel()).getByRole('radio', { name: ACTION_LABELS[action] }));
  await settle(20);
}

async function typeComment(page, text) {
  await page.user.type(within(reviewPanel()).getByRole('textbox', { name: /^Comment/i }), text);
  await settle(20);
}

const STAGE_TEXTS = Object.keys(STAGE_LABELS).map((key) => label(STAGE_LABELS, key));

function attemptRows() {
  return [...byId('sla').querySelectorAll('tbody tr')].filter((row) => STAGE_TEXTS.some((stage) => (row.textContent ?? '').includes(stage)));
}

/** Keyboard focus is on the h2 of the element with ID `id`. */
function expectFocusOnHeadingOf(id) {
  const active = document.activeElement;
  expect(active?.tagName, `focus on the heading of #${id}`).toBe('H2');
  expect(active.closest(`#${id}`)).toBe(byId(id));
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

// ---------------------------------------------------------------------------

describe('review mode tabs', () => {
  // @spec UI-PAGE-MODE-020, EVAL-REVIEW-001
  it('shows the latest version, every rework round, the SLA attempts, the timeline and the Versions diff in the tabbed left column beside the review panel', async () => {
    const page = await open();
    const panel = reviewPanel();
    const list = tablist();
    expect(within(list).getAllByRole('tab').map((t) => squash(t.textContent))).toEqual(['Record', 'Timeline', 'Versions']);
    // The tabs are the left column; the panel is the right column, outside every tab.
    expect(precedes(list, panel), 'the tabs come before the panel').toBe(true);
    expect(panel.closest('[role="tabpanel"]'), 'the panel sits in no tab').toBeNull();
    expect(list.contains(panel) || panel.contains(list)).toBe(false);

    // Record (default): the latest version, the rework round with its reason, the SLA attempts.
    expect(selectedTab()).toBe('Record');
    const record = shownTabPanel();
    expect(record.contains(byId('summary'))).toBe(true);
    expect(squash(record.textContent)).toContain(squash(REWORKED_L2_COMMENT));
    expect(squash(byId('rework-reason').textContent)).toContain(squash(TEXT.firstReturnReason));
    expect(record.contains(byId('sla'))).toBe(true);
    expect(attemptRows()).toHaveLength(4);

    await page.user.click(tab('Timeline'));
    await settle(20);
    expect(selectedTab()).toBe('Timeline');
    expect(shownTabPanel().contains(byId('timeline'))).toBe(true);

    // Versions: version 2 against version 1, the earlier first, with the changed L2 comment.
    await page.user.click(tab('Versions'));
    await settle(20);
    expect(selectedTab()).toBe('Versions');
    const versions = squash(shownTabPanel().textContent);
    expect(versions).toContain('Version1:');
    expect(versions).toContain('Version2:');
    expect(versions.indexOf('Version1:')).toBeLessThan(versions.indexOf('Version2:'));
    expect(versions).toContain(squash(REWORKED_L2_COMMENT));
    expect(versions).toContain(squash(TEXT.l2Comment));

    // The decision panel stayed in place through every tab.
    expect(mainRegion().contains(panel)).toBe(true);
    expect(within(panel).getByRole('radio', { name: ACTION_LABELS.closeNotEscalated })).toBeTruthy();
  });

  // @spec EVAL-ACTIONS-014, EVAL-REVIEW-001
  it("shows each SLA attempt's times in that attempt's calendar zone on the review page", async () => {
    await open();
    const rows = attemptRows();
    const chicago = rows.filter((row) => (row.textContent ?? '').includes('CDT'));
    expect(chicago, 'only the rework attempt is in Chicago').toHaveLength(1);
    const text = chicago[0].textContent.replace(/\s+/g, ' ');
    expect(text).toContain(label(STAGE_LABELS, 'qas_rework'));
    expect(text).toMatch(/Oct 5,?\s.*9:00\sAM CDT/);
    expect(text).toMatch(/Oct 6,?\s.*10:00\sAM CDT/);
    for (const other of rows.filter((r) => r !== chicago[0])) expect(other.textContent).toMatch(/\bE[DS]T\b/);
  });
});

describe('the tab parameter', () => {
  // @spec UI-PAGE-LINK-016, UI-PAGE-LINK-001
  it.each([
    ['record', 'Record'],
    ['timeline', 'Timeline'],
    ['versions', 'Versions'],
  ])('opens the %s tab for tab=%s in review mode', async (value, name) => {
    await open(`?tab=${value}`);
    expect(selectedTab()).toBe(name);
    if (value === 'timeline') expect(shownTabPanel().contains(byId('timeline'))).toBe(true);
    if (value === 'record') expect(shownTabPanel().contains(byId('summary'))).toBe(true);
    if (value === 'versions') expect(squash(shownTabPanel().textContent)).toContain('Version2:');
  });

  // @spec UI-PAGE-LINK-017
  it.each(['nonsense', 'TIMELINE', 'decision', ''])('ignores tab=%s in review mode and opens the Record tab', async (value) => {
    await open(`?tab=${value}`);
    expect(selectedTab()).toBe('Record');
    expect(shownTabPanel().contains(byId('summary'))).toBe(true);
    expect(reviewPanel()).toBeTruthy();
  });

  // @spec UI-PAGE-LINK-017
  it('ignores tab in score mode: the scoring form shows and no tabs', async () => {
    const draft = neverSubmittedDraft();
    await openScoringForm({ hash: `#/evaluations/${draft.id}?tab=versions`, records: [draft] });
    await settle(40);
    expect(scoringFormRoot(), 'the scoring form').not.toBeNull();
    expect(within(mainRegion()).queryAllByRole('tablist')).toEqual([]);
  });
});

describe('focus landings in review mode', () => {
  // @spec UI-PAGE-LINK-020
  it('selects the Timeline tab before landing focus=timeline on the timeline heading', async () => {
    await open('?focus=timeline');
    expect(selectedTab()).toBe('Timeline');
    expectFocusOnHeadingOf('timeline');
    expect(byId('timeline').hasAttribute('data-highlighted')).toBe(true);
  });

  // @spec UI-PAGE-LINK-020
  it('selects the Record tab when focus=sla lies there though tab=timeline was asked', async () => {
    await open('?tab=timeline&focus=sla');
    expect(selectedTab()).toBe('Record');
    expectFocusOnHeadingOf('sla');
  });

  // @spec UI-PAGE-LINK-020, UI-PAGE-RECORD-027
  it('selects the Record tab from tab=versions for focus=rework_reason and lands on the rework rounds', async () => {
    await open('?tab=versions&focus=rework_reason');
    expect(selectedTab()).toBe('Record');
    expectFocusOnHeadingOf('rework-reason');
  });

  // @spec UI-PAGE-RECORD-027, NOTIF-LINK-003
  it('lands focus=decision on the review decision panel, not on summary or the Review decisions record section', async () => {
    await open('?focus=decision');
    const panel = reviewPanel();
    const active = document.activeElement;
    expect(active?.tagName).toBe('H2');
    expect(squash(active.textContent)).toBe(squash('Review decision'));
    expect(panel.contains(active)).toBe(true);
    expect(byId('summary').contains(active)).toBe(false);
    expect(document.getElementById('decision')?.contains(active) ?? false).toBe(false);
    expect(mainRegion().textContent).not.toMatch(EARLIER_STEP);
    expect(mainRegion().textContent).not.toContain(UNKNOWN_SECTION);
    // The panel focus keeps the URL as linked.
    expect(hashQuery().get('focus')).toBe('decision');
  });

  // Slice-5 walkthrough W8: at 1024 px and wider the panel sits in the sticky right column, so the landing brings its
  // heading into view with the least scroll and keeps the page header in view; it never scrolls the panel to the top.
  // @spec UI-PAGE-RECORD-027, UI-PAGE-LAYOUT-002, UI-PAGE-LINK-022
  it('lands focus=decision at 1024 px and wider with the least scroll to the panel heading, not a scroll to the top', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await open('?focus=decision');
    const heading = document.activeElement;
    expect(squash(heading?.textContent ?? '')).toBe(squash('Review decision'));
    expect(scrolled).toHaveBeenCalled();
    for (const call of scrolled.mock.contexts) expect(call, 'only the panel heading is scrolled into view').toBe(heading);
    for (const [options] of scrolled.mock.calls) expect(options).toEqual({ block: 'nearest' });
  });

  // Decision G123: the evaluation_assigned_to_operations item (focus coaching) on an assigned_ops record with no coaching
  // started lands on the Review decisions section, which holds the assignment and its instructions, without the earlier-step note.
  // In coach mode the exception wins over the panel rule, which would otherwise open at summary with no note.
  // @spec UI-PAGE-RECORD-027, UI-PAGE-RECORD-034, NOTIF-LINK-003
  it.each([
    ['read', 'qas', []],
    ['coach', 'ops_personnel', ['saveCoachingDraft', 'submitCoaching']],
  ])('lands focus=coaching on the decision section of an assigned_ops record with no coaching started, without the earlier-step note (%s mode)', async (mode, role, allowedActions) => {
    // The server's assignment shape (G138): assignToOperations allocates a draft response with nothing saved or submitted.
    const record = withOperations({ coachingResponse: draftResponse(1), coachingHistory: [], allowedActions });
    expect(pageModeFor(record)).toBe(mode);
    await open('?focus=coaching', { role, record });
    expectFocusOnHeadingOf('decision');
    expect(squash(byId('decision').textContent)).toContain(squash(TEXT.instructions));
    expect(mainRegion().textContent).not.toMatch(EARLIER_STEP);
    expect(mainRegion().textContent).not.toContain(UNKNOWN_SECTION);
  });
});

describe('below 1024 px', () => {
  // @spec UI-PAGE-LAYOUT-004
  it('renders one column: header, banner area, stage stepper, the action panel section, then the record', async () => {
    // An unknown focus key puts its note in the banner area.
    await open('?focus=no_such_section', { width: NARROW });
    const h1 = within(mainRegion()).getByRole('heading', { level: 1 });
    const banner = within(mainRegion()).getByText(UNKNOWN_SECTION, { exact: false });
    const stepper = stageStepper();
    const panel = reviewPanel();
    const summary = byId('summary');
    expect(stepper, 'the stage stepper').not.toBeNull();
    expect(precedes(h1, banner), 'header before the banner area').toBe(true);
    expect(precedes(banner, stepper), 'banner area before the stepper').toBe(true);
    expect(precedes(stepper, panel), 'stepper before the action panel').toBe(true);
    expect(precedes(panel, tablist()), 'action panel before the record tabs').toBe(true);
    expect(precedes(panel, summary), 'action panel before the record').toBe(true);
  });

  // @spec UI-PAGE-LAYOUT-005
  it("shows a sticky bottom bar carrying the panel's primary button, following the chosen action", async () => {
    const page = await open('', { width: NARROW });
    expect(stickyBar(), 'the sticky bottom bar').not.toBeNull();

    await choose(page, 'returnForRework');
    expect(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.returnForRework })).toBeTruthy();
    await choose(page, 'closeNotEscalated');
    expect(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.closeNotEscalated })).toBeTruthy();
    expect(within(stickyBar()).queryByRole('button', { name: ACTION_LABELS.returnForRework })).toBeNull();
    // The bar is outside the panel: it is the panel's button carried to the bottom, not the panel's own.
    expect(reviewPanel().contains(stickyBar())).toBe(false);
  });

  // @spec UI-PAGE-PANEL-046
  it.each([
    ['on', true],
    ['off', false],
  ])('with shortcuts %s, shows the review card letters C, R and A in a Kbd outside the accessible name, or no letter', async (_state, on) => {
    const read = Storage.prototype.getItem;
    const stored = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function getItem(key) {
      return key === SHORTCUTS_KEY ? (on ? 'on' : 'off') : read.call(this, key);
    });
    try {
      await open();
      for (const [action, letter] of [
        ['closeNotEscalated', 'C'],
        ['returnForRework', 'R'],
        ['assignToOperations', 'A'],
      ]) {
        const radio = within(reviewPanel()).getByRole('radio', { name: ACTION_LABELS[action] });
        const kbd = radio.closest('[data-slot="radio-option"]').querySelector('kbd');
        if (on) {
          expect(radio.getAttribute('aria-keyshortcuts')).toBe(letter);
          expect(kbd?.textContent).toBe(letter);
          expect(kbd.closest('[aria-hidden="true"]')).not.toBeNull();
        } else {
          expect(radio.hasAttribute('aria-keyshortcuts')).toBe(false);
          expect(kbd).toBeNull();
        }
      }
    } finally {
      stored.mockRestore();
    }
  });

  // @spec UI-PAGE-LAYOUT-005
  it("hides the bar and clears the html padding while the panel's own primary button is in view, following the chosen action", async () => {
    const viewport = stubIntersectionObserver();
    const page = await open('', { width: NARROW });
    const root = document.documentElement;
    const confirm = within(reviewPanel()).getByRole('button', { name: 'Confirm' });
    await viewport.report(confirm, true);
    expect(stickyBar(), 'no bar while the Confirm button is in view').toBeNull();
    expect(root.style.scrollPaddingBottom).toBe('');
    expect(root.style.paddingBottom).toBe('');

    // A choice renders a new primary button, watched again: out of view until the browser says otherwise.
    await choose(page, 'returnForRework');
    const button = within(reviewPanel()).getByRole('button', { name: ACTION_LABELS.returnForRework });
    await viewport.report(button, false);
    expect(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.returnForRework })).toBeTruthy();
    await viewport.report(button, true);
    expect(stickyBar()).toBeNull();
    expect(root.style.paddingBottom).toBe('');
  });

  // @spec UI-PAGE-LAYOUT-005
  it('shows no sticky bar at 1024 px and wider, nor below 1024 px without an action panel', async () => {
    await open('', { width: 1024 });
    expect(reviewPanel()).toBeTruthy();
    expect(stickyBar()).toBeNull();
    closeScoringForm();

    await open('', { width: NARROW, record: closedRecord() });
    expect(within(mainRegion()).queryByRole('heading', { level: 2, name: 'Review decision' })).toBeNull();
    expect(stickyBar()).toBeNull();
  });

  // @spec UI-PAGE-LAYOUT-006
  it('scrolls to the action panel and sends nothing when the bar button is activated with the inputs incomplete', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const page = await open('', { width: NARROW });
    await choose(page, 'returnForRework'); // no reason, no codes: incomplete
    scrolled.mockClear();

    await page.user.click(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.returnForRework }));
    await settle(20);

    const panel = reviewPanel();
    const h1 = within(mainRegion()).getByRole('heading', { level: 1 });
    const targets = scrolled.mock.contexts;
    expect(
      targets.some((el) => el === panel || (el.contains?.(panel) && !el.contains(h1))),
      'scrollIntoView on the panel or its section',
    ).toBe(true);
    expect(page.actions(EVAL_ID, 'returnForRework')).toHaveLength(0);
    expect(page.writes()).toHaveLength(0);
  });

  // @spec UI-PAGE-LAYOUT-009, UI-PAGE-LAYOUT-006
  it("draws the bar button as unavailable (aria-disabled, focusable) while the panel's own button is disabled, and still scrolls to the panel", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const page = await open('', { width: NARROW });
    await choose(page, 'returnForRework'); // incomplete

    const own = within(reviewPanel()).getByRole('button', { name: ACTION_LABELS.returnForRework });
    expect(own.disabled || own.getAttribute('aria-disabled') === 'true', "the panel's own button is disabled").toBe(true);
    const bar = within(stickyBar()).getByRole('button', { name: ACTION_LABELS.returnForRework });
    expect(bar).toHaveAttribute('aria-disabled', 'true');
    expect(bar.disabled, 'natively disabled buttons cannot be focused or activated').toBe(false);
    bar.focus();
    expect(document.activeElement).toBe(bar);

    scrolled.mockClear();
    await page.user.click(bar);
    await settle(20);
    expect(scrolled.mock.contexts.some((el) => el === reviewPanel() || el.contains?.(reviewPanel())), 'still scrolls to the panel').toBe(true);
    expect(page.writes()).toHaveLength(0);

    // Complete: the bar button looks available again.
    await choose(page, 'closeNotEscalated');
    await typeComment(page, TEXT.notEscalatedComment);
    expect(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.closeNotEscalated })).not.toHaveAttribute('aria-disabled', 'true');
  });

  // A resize that crossed the breakpoint used to remount the panel: the chosen action and the text were lost,
  // and with them the unsaved-changes registration, so leaving asked nothing (walkthrough W1).
  // @spec UI-PAGE-LAYOUT-010
  it('keeps the same review panel, its chosen action, its typed text and its guard when the viewport crosses 1024 px and back', async () => {
    const page = await open('', { width: WIDE });
    await choose(page, 'returnForRework');
    const reason = within(reviewPanel()).getByRole('textbox', { name: /^Reason/i });
    await page.user.type(reason, 'Evidence for L2 is missing.');
    await settle(20);
    const panelBefore = reviewPanel();

    setViewportWidth(NARROW);
    await settle(40);
    expect(reviewPanel(), 'the same panel element below 1024 px').toBe(panelBefore);
    expect(within(reviewPanel()).getByRole('radio', { name: ACTION_LABELS.returnForRework })).toBeChecked();
    expect(stickyBar(), 'the sticky bar below 1024 px').not.toBeNull();

    setViewportWidth(WIDE);
    await settle(40);
    expect(reviewPanel(), 'the same panel element at 1024 px and wider').toBe(panelBefore);
    expect(within(reviewPanel()).getByRole('radio', { name: ACTION_LABELS.returnForRework })).toBeChecked();
    expect(within(reviewPanel()).getByRole('textbox', { name: /^Reason/i })).toHaveValue('Evidence for L2 is missing.');

    // Still a dirty registered form: leaving the page asks first.
    await page.navigateTo('#/work');
    const asked = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((d) => (d.textContent ?? '').includes('Leave without saving?'));
    expect(asked, 'the unsaved-changes guard').toBe(true);
  });

  // @spec UI-PAGE-LAYOUT-008
  it("sends the action exactly as the panel's own primary button does when the inputs are complete", async () => {
    // The panel's own button.
    const first = await open('', { width: NARROW });
    await choose(first, 'closeNotEscalated');
    await typeComment(first, TEXT.notEscalatedComment);
    await first.user.click(within(reviewPanel()).getByRole('button', { name: ACTION_LABELS.closeNotEscalated }));
    await settle(20);
    const fromPanel = first.actions(EVAL_ID, 'closeNotEscalated');
    expect(fromPanel).toHaveLength(1);
    closeScoringForm();

    // The bar's button, on the same record with the same input.
    const second = await open('', { width: NARROW });
    await choose(second, 'closeNotEscalated');
    await typeComment(second, TEXT.notEscalatedComment);
    await second.user.click(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.closeNotEscalated }));
    await settle(20);
    const fromBar = second.actions(EVAL_ID, 'closeNotEscalated');
    expect(fromBar, 'one send from the bar').toHaveLength(1);
    expect(second.writes()).toHaveLength(1);

    expect(fromBar[0].path).toBe(fromPanel[0].path);
    expect(fromBar[0].body).toEqual(fromPanel[0].body);
    expect(fromBar[0].headers['if-match'] ?? null).toEqual(fromPanel[0].headers['if-match'] ?? null);
    expect(typeof fromBar[0].headers['idempotency-key']).toBe('string');
  });
});
