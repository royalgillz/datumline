// App-level tests for the evaluation page's layout in `coach` and `verify`
// mode (build slice 6, sub-slice 6b, area B5): the left column's Record,
// Timeline and Versions tabs beside the coaching and verification panels;
// the `tab` deep-link parameter and a `focus` region that lies in another
// tab; the `verification` and `coaching` focus keys landing on the panel of
// their own mode and on the record section otherwise; the coaching-not-
// started rule read from the server's assignment shape (decision G138); and
// the sticky bottom bar (src/evaluation/StickyActionBar.jsx) below 1024 px,
// which carries Submit coaching in the coaching panel and the chosen
// action's button in the verification panel, scrolls to an incomplete panel
// and sends exactly as the panel's own primary button does.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice6/`
// segment (G147), so the imports and vi.mock paths below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: an action panel on the right gives the left column the Record,
// Timeline and Versions tabs; Layout: below 1024 px one column and a sticky
// bottom bar; Record Column: the NOTIF focus key mapping and the
// coaching-not-started rule; Deep-Link Parameters: the `tab` and `focus`
// rows) and decisions G134 (Submit coaching is the coaching panel's primary
// button), G138 and G139 in docs/research/slice6/decisions-6.md.
//
// DOM contract shared with tests/unit/evaluation/review-mode-layout.test.jsx
// and coach-verify-modes.test.jsx: each panel root carries
// `data-shortcut-region` and holds its h2 ("Coaching for {Care Navigator
// name}", "Verify coaching"); the verification cards are radios whose names
// start with their action label; a primary button is named by its action's
// label; the Return to Operations reason is the Textarea labelled "Reason";
// the tabs are a tablist in main; record regions keep their element IDs;
// the sticky bottom bar is `[data-slot="sticky-action-bar"]` and its button
// is named by the panel's primary action label; the bar scrolls to the panel
// by calling `scrollIntoView` on the panel root or on the section that holds
// it.
//
// UI-DS-A11Y-016 needs real layout (jsdom has no box heights) and is checked
// in tests/e2e/coaching-landings.spec.js. NOTIF-LINK-003 is [x]; this file
// covers its coaching and verification landings.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT); the open Ops Coaching and QA Lead Verification attempts are on
// track, so no breach documentation is needed. Records come from
// tests/helpers/ui/coaching-projections.js; the Care Navigator of every
// record is "Test Navigator One".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { SHORTCUTS_KEY } from '../../../src/shell/preferences.js';
import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import {
  COACHING_TEXT,
  coachEntries,
  coachingAssigned,
  coachingDelivered,
  coachingRevision,
  draftResponse,
  filledFields,
  verifyEntries,
} from '../../helpers/ui/coaching-projections.js';
import { mainRegion, precedes, squash, TEXT } from '../../helpers/ui/evaluation-projections.js';
import { stubIntersectionObserver } from '../helpers/intersection.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Every fake API of this file also answers the program SLA configuration read the panels' effect summaries make.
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
const COACHING_HEADING = 'Coaching for Test Navigator One';
const VERIFY_HEADING = 'Verify coaching';
const EARLIER_STEP = /This notification is about an earlier step/;
const UNKNOWN_SECTION = 'The link pointed to a section that does not exist.';
const RETURN_REASON = 'The corrective action names no checklist step to add.';

/** The assigned coach on a returned attempt under revision: coach mode, the inputs complete from the copied fields. */
const coachRecord = () => coachingRevision({ allowedActions: coachEntries() });
/** The assigned coach right after assignToOperations: coach mode, nothing saved, the inputs empty (G138). */
const freshCoachRecord = () => coachingAssigned({ allowedActions: coachEntries() });
/** A QA Lead on the second submitted attempt, the first returned: verify mode, with a Verification record section. */
const verifyRecord = () => coachingDelivered({ allowedActions: verifyEntries(), coachingHistory: coachingRevision().coachingHistory });

const MODES = Object.freeze({
  coach: { role: 'ops_personnel', record: coachRecord, heading: COACHING_HEADING },
  verify: { role: 'qa_lead', record: verifyRecord, heading: VERIFY_HEADING },
});

afterEach(() => {
  closeScoringForm();
  delete Element.prototype.scrollIntoView;
  vi.unstubAllGlobals();
});

async function open(mode, query = '', { width = WIDE, record = MODES[mode].record(), role = MODES[mode].role } = {}) {
  const page = await openScoringForm({ role, hash: `${HASH}${query}`, records: [record], width });
  await settle(40);
  return page;
}

// ---------------------------------------------------------------------------
// Readers

function panelNamed(name) {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name });
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

function panelOf(mode) {
  const panel = panelNamed(MODES[mode].heading);
  expect(panel, `the ${mode} panel`).not.toBeNull();
  return panel;
}

function tablist() {
  const lists = within(mainRegion()).queryAllByRole('tablist');
  expect(lists, 'one tablist in main').toHaveLength(1);
  return lists[0];
}

function selectedTab() {
  const selected = within(tablist())
    .getAllByRole('tab')
    .filter((t) => t.getAttribute('aria-selected') === 'true');
  expect(selected, 'exactly one selected tab').toHaveLength(1);
  return squash(selected[0].textContent);
}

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

/** Keyboard focus is on the h2 of the element with ID `id`. */
function expectFocusOnHeadingOf(id) {
  const active = document.activeElement;
  expect(active?.tagName, `focus on the heading of #${id}`).toBe('H2');
  expect(active.closest(`#${id}`)).toBe(byId(id));
}

/** Keyboard focus is on the panel's own h2, outside every record section. */
function expectFocusOnPanel(mode) {
  const panel = panelOf(mode);
  const active = document.activeElement;
  expect(active?.tagName, 'focus on an h2').toBe('H2');
  expect(squash(active.textContent)).toBe(squash(MODES[mode].heading));
  expect(panel.contains(active), 'the h2 is the panel heading').toBe(true);
  for (const id of ['summary', 'coaching', 'verification', 'decision']) expect(document.getElementById(id)?.contains(active) ?? false, `not in #${id}`).toBe(false);
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

function expectNoLinkNotes() {
  expect(mainRegion().textContent).not.toMatch(EARLIER_STEP);
  expect(mainRegion().textContent).not.toContain(UNKNOWN_SECTION);
}

const isDisabled = (button) => button.disabled || button.getAttribute('aria-disabled') === 'true';

async function chooseVerification(page, action) {
  await page.user.click(within(panelOf('verify')).getByRole('radio', { name: new RegExp(`^${ACTION_LABELS[action]}`) }));
  await settle(20);
}

async function typeReason(page, text) {
  await page.user.type(within(panelOf('verify')).getByRole('textbox', { name: /^Reason/i }), text);
  await settle(20);
}

/** scrollIntoView reached the panel root or a section holding it below the page header. */
function scrolledToPanel(scrolled, panel) {
  const h1 = within(mainRegion()).getByRole('heading', { level: 1 });
  return scrolled.mock.contexts.some((el) => el === panel || (el.contains?.(panel) && !el.contains(h1)));
}

// ---------------------------------------------------------------------------

describe('the left-column tabs in coach and verify mode', () => {
  // @spec UI-PAGE-MODE-020
  it.each(['coach', 'verify'])('shows the tabs Record, Timeline and Versions beside the panel in %s mode', async (mode) => {
    const record = MODES[mode].record();
    expect(pageModeFor(record)).toBe(mode);
    const page = await open(mode, '', { record });
    const panel = panelOf(mode);
    const list = tablist();
    expect(within(list).getAllByRole('tab').map((t) => squash(t.textContent))).toEqual(['Record', 'Timeline', 'Versions']);
    expect(precedes(list, panel), 'the tabs come before the panel').toBe(true);
    expect(panel.closest('[role="tabpanel"]'), 'the panel sits in no tab').toBeNull();

    expect(selectedTab()).toBe('Record');
    expect(shownTabPanel().contains(byId('summary'))).toBe(true);
    expect(shownTabPanel().contains(byId('coaching'))).toBe(true);

    await page.user.click(within(list).getByRole('tab', { name: 'Timeline' }));
    await settle(20);
    expect(selectedTab()).toBe('Timeline');
    expect(shownTabPanel().contains(byId('timeline'))).toBe(true);

    await page.user.click(within(tablist()).getByRole('tab', { name: 'Versions' }));
    await settle(20);
    expect(selectedTab()).toBe('Versions');
    // The panel stayed in place through every tab.
    expect(mainRegion().contains(panel)).toBe(true);
  });
});

describe('the tab parameter in coach and verify mode', () => {
  // @spec UI-PAGE-LINK-016
  it.each([
    ['coach', 'record', 'Record'],
    ['coach', 'timeline', 'Timeline'],
    ['coach', 'versions', 'Versions'],
    ['verify', 'record', 'Record'],
    ['verify', 'timeline', 'Timeline'],
    ['verify', 'versions', 'Versions'],
  ])('opens the named tab in %s mode for tab=%s', async (mode, value, name) => {
    await open(mode, `?tab=${value}`);
    expect(selectedTab()).toBe(name);
    if (value === 'timeline') expect(shownTabPanel().contains(byId('timeline'))).toBe(true);
    if (value === 'record') expect(shownTabPanel().contains(byId('summary'))).toBe(true);
    expect(panelOf(mode)).toBeTruthy();
  });

  // @spec UI-PAGE-LINK-017
  it.each([
    ['coach', 'nonsense'],
    ['coach', 'Versions'],
    ['verify', 'coaching'],
    ['verify', ''],
  ])('ignores an unknown tab in %s mode (tab=%s) and opens the Record tab', async (mode, value) => {
    await open(mode, `?tab=${value}`);
    expect(selectedTab()).toBe('Record');
    expect(shownTabPanel().contains(byId('summary'))).toBe(true);
    expect(panelOf(mode)).toBeTruthy();
  });

  // @spec UI-PAGE-LINK-017
  it('ignores tab in read mode on a coaching record: no tabs, the record in the read layout', async () => {
    const record = { ...coachRecord(), allowedActions: [] };
    expect(pageModeFor(record)).toBe('read');
    await open('coach', '?tab=timeline', { record, role: 'program_director' });
    expect(within(mainRegion()).queryAllByRole('tablist')).toEqual([]);
    expect(byId('summary')).toBeTruthy();
    expect(panelNamed(COACHING_HEADING)).toBeNull();
  });
});

describe('focus landings in coach and verify mode', () => {
  // @spec UI-PAGE-RECORD-027, NOTIF-LINK-003
  it('lands focus=verification on the verification panel in verify mode, not on the Verification record section', async () => {
    await open('verify', '?focus=verification');
    expect(byId('verification'), 'the record still has its Verification section').toBeTruthy();
    expectFocusOnPanel('verify');
    expectNoLinkNotes();
    expect(hashQuery().get('focus')).toBe('verification');
  });

  // @spec UI-PAGE-RECORD-027, NOTIF-LINK-003
  it('lands focus=coaching on the coaching panel in coach mode once coaching has started, not on the Coaching record section', async () => {
    await open('coach', '?focus=coaching');
    expect(byId('coaching'), 'the record still has its Coaching section').toBeTruthy();
    expectFocusOnPanel('coach');
    expectNoLinkNotes();
    expect(hashQuery().get('focus')).toBe('coaching');
  });

  // @spec UI-PAGE-RECORD-027, NOTIF-LINK-003
  it('lands focus=coaching on the coaching panel in coach mode on a saved draft (savedAtIso set)', async () => {
    const record = coachingAssigned({
      allowedActions: coachEntries(),
      coachingResponse: draftResponse(1, { notes: COACHING_TEXT.notes }, { savedAtIso: '2026-10-07T17:00:00.000Z' }),
    });
    await open('coach', '?focus=coaching', { record });
    expect(byId('coaching'), 'a saved draft has a Coaching section').toBeTruthy();
    expectFocusOnPanel('coach');
    expectNoLinkNotes();
  });

  // @spec UI-PAGE-RECORD-027, NOTIF-LINK-003
  it('maps focus=coaching to the Coaching record section in verify mode, the coaching panel belonging to coach mode only', async () => {
    await open('verify', '?focus=coaching');
    expect(selectedTab()).toBe('Record');
    expectFocusOnHeadingOf('coaching');
    expect(panelOf('verify').contains(document.activeElement)).toBe(false);
    expectNoLinkNotes();
  });

  // @spec UI-PAGE-RECORD-027, NOTIF-LINK-003
  it('maps focus=verification to the Verification record section in coach mode', async () => {
    await open('coach', '?focus=verification');
    expect(selectedTab()).toBe('Record');
    expectFocusOnHeadingOf('verification');
    expect(squash(byId('verification').textContent)).toContain(squash(COACHING_TEXT.returnReason));
    expect(panelOf('coach').contains(document.activeElement)).toBe(false);
    expectNoLinkNotes();
  });

  // @spec UI-PAGE-RECORD-027, NOTIF-LINK-003
  it.each([
    ['coaching', 'coaching', 'ops_lead'],
    ['verification', 'verification', 'program_director'],
  ])('maps focus=%s to the record section #%s in read mode', async (key, id, role) => {
    const record = { ...verifyRecord(), allowedActions: [] };
    expect(pageModeFor(record)).toBe('read');
    await open('verify', `?focus=${key}`, { record, role });
    expectFocusOnHeadingOf(id);
    expect(panelNamed(VERIFY_HEADING)).toBeNull();
    expectNoLinkNotes();
  });

  // Decision G138: assignToOperations allocates a draft response with savedAtIso and submittedAtIso null, so "coaching not
  // started" reads those two fields, and the record shows no Coaching section until a draft is saved or submitted.
  // @spec UI-PAGE-RECORD-027, UI-PAGE-RECORD-034, NOTIF-LINK-003
  it.each([
    ['coach', 'ops_personnel', coachEntries()],
    ['read', 'program_director', []],
  ])('lands focus=coaching on the decision section of a fresh assignment in the server shape, with no Coaching section (%s mode)', async (mode, role, allowedActions) => {
    const record = coachingAssigned({ allowedActions });
    expect(record.coachingResponse, 'the server allocates the draft response at assignment').not.toBeNull();
    expect(record.coachingResponse.savedAtIso).toBeNull();
    expect(pageModeFor(record)).toBe(mode);
    await open('coach', '?focus=coaching', { record, role });
    expect(document.getElementById('coaching'), 'no Coaching section before any coaching').toBeNull();
    expectFocusOnHeadingOf('decision');
    expect(squash(byId('decision').textContent)).toContain(squash(TEXT.instructions));
    expectNoLinkNotes();
  });

  // Slice-5 walkthrough W8: at 1024 px and wider the panel sits in the sticky right column, so the landing brings its
  // heading into view with the least scroll and keeps the page header in view; below 1024 px the panel section scrolls
  // to the top as every other landing does.
  // @spec UI-PAGE-RECORD-027, UI-PAGE-LAYOUT-002, UI-PAGE-LINK-022
  it.each([
    ['coach', 'coaching'],
    ['verify', 'verification'],
  ])('lands focus on the %s panel at 1024 px and wider with the least scroll to its heading', async (mode, key) => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await open(mode, `?focus=${key}`);
    expectFocusOnPanel(mode);
    expect(scrolled).toHaveBeenCalled();
    for (const element of scrolled.mock.contexts) expect(element, 'only the panel heading is scrolled into view').toBe(document.activeElement);
    for (const [options] of scrolled.mock.calls) expect(options).toEqual({ block: 'nearest' });
  });

  // @spec UI-PAGE-RECORD-027, UI-PAGE-LAYOUT-004
  it('lands focus=coaching below 1024 px by scrolling the action panel section to the top', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await open('coach', '?focus=coaching', { width: NARROW });
    expectFocusOnPanel('coach');
    expect(scrolled.mock.contexts.map((element) => element.id)).toContain('action-panel');
    expect(scrolled.mock.calls.map(([options]) => options)).toContainEqual({ block: 'start' });
  });

  // @spec UI-PAGE-LINK-020
  it.each(['coach', 'verify'])('selects the Timeline tab before landing focus=timeline in %s mode', async (mode) => {
    await open(mode, '?focus=timeline');
    expect(selectedTab()).toBe('Timeline');
    expectFocusOnHeadingOf('timeline');
  });

  // @spec UI-PAGE-LINK-020, UI-PAGE-RECORD-027
  it.each([
    ['coach', 'verification'],
    ['verify', 'coaching'],
  ])('selects the Record tab from tab=versions in %s mode when focus=%s lies in the record', async (mode, key) => {
    await open(mode, `?tab=versions&focus=${key}`);
    expect(selectedTab()).toBe('Record');
    expectFocusOnHeadingOf(key);
  });
});

describe('the action-card letter hints in verify mode', () => {
  const LETTERS = Object.freeze({ acceptCoaching: 'A', returnCoaching: 'R' });

  // @spec UI-PAGE-PANEL-046
  it('shows each card letter in a Kbd outside the accessible name and exposes it as aria-keyshortcuts while shortcuts are on', async () => {
    await open('verify');
    const panel = panelOf('verify');
    for (const [action, letter] of Object.entries(LETTERS)) {
      const radio = within(panel).getByRole('radio', { name: ACTION_LABELS[action] });
      expect(radio.getAttribute('aria-keyshortcuts')).toBe(letter);
      const kbd = radio.closest('[data-slot="radio-option"]').querySelector('kbd');
      expect(kbd, `the ${letter} hint`).not.toBeNull();
      expect(kbd.textContent).toBe(letter);
      expect(kbd.closest('[aria-hidden="true"]'), 'hidden from assistive technology').not.toBeNull();
    }
  });

  // @spec UI-PAGE-PANEL-046
  it('shows no letter and no aria-keyshortcuts while shortcuts are off', async () => {
    const read = Storage.prototype.getItem;
    const stored = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function getItem(key) {
      return key === SHORTCUTS_KEY ? 'off' : read.call(this, key);
    });
    try {
      await open('verify');
      const panel = panelOf('verify');
      expect(panel.querySelector('kbd')).toBeNull();
      for (const action of Object.keys(LETTERS)) expect(within(panel).getByRole('radio', { name: ACTION_LABELS[action] }).hasAttribute('aria-keyshortcuts')).toBe(false);
    } finally {
      stored.mockRestore();
    }
  });
});

describe('the sticky bottom bar below 1024 px', () => {
  // @spec UI-PAGE-LAYOUT-005
  it('carries Submit coaching in coach mode, not Save coaching draft, outside the panel', async () => {
    await open('coach', '', { width: NARROW });
    const bar = stickyBar();
    expect(bar, 'the sticky bottom bar').not.toBeNull();
    expect(within(bar).getAllByRole('button').map((b) => squash(b.textContent))).toEqual([squash(ACTION_LABELS.submitCoaching)]);
    expect(within(bar).queryByRole('button', { name: ACTION_LABELS.saveCoachingDraft })).toBeNull();
    expect(panelOf('coach').contains(bar)).toBe(false);
  });

  // @spec UI-PAGE-LAYOUT-005
  it("carries the verification panel's primary button in verify mode, following the chosen action", async () => {
    const page = await open('verify', '', { width: NARROW });
    expect(stickyBar(), 'the sticky bottom bar').not.toBeNull();
    await chooseVerification(page, 'returnCoaching');
    expect(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.returnCoaching })).toBeTruthy();
    await chooseVerification(page, 'acceptCoaching');
    expect(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.acceptCoaching })).toBeTruthy();
    expect(within(stickyBar()).queryByRole('button', { name: ACTION_LABELS.returnCoaching })).toBeNull();
    expect(panelOf('verify').contains(stickyBar())).toBe(false);
  });

  // @spec UI-PAGE-LAYOUT-005
  it.each([
    ['coach', 'submitCoaching'],
    ['verify', 'acceptCoaching'],
  ])("hides the bar and clears the html padding while the %s panel's own primary button is in view", async (mode, action) => {
    const viewport = stubIntersectionObserver();
    const page = await open(mode, '', { width: NARROW });
    if (mode === 'verify') await chooseVerification(page, action);
    const button = within(panelOf(mode)).getByRole('button', { name: ACTION_LABELS[action] });
    const root = document.documentElement;
    await viewport.report(button, false);
    expect(stickyBar(), 'the bar while the button is out of view').not.toBeNull();

    await viewport.report(button, true);
    expect(stickyBar(), 'no bar while the button is in view').toBeNull();
    expect(root.style.scrollPaddingBottom).toBe('');
    expect(root.style.paddingBottom).toBe('');

    await viewport.report(button, false);
    expect(stickyBar(), 'the bar again once the button leaves the viewport').not.toBeNull();
    expect(within(stickyBar()).getByRole('button', { name: ACTION_LABELS[action] })).toBeTruthy();
  });

  // @spec UI-PAGE-LAYOUT-005
  it.each(['coach', 'verify'])('shows no sticky bar at 1024 px in %s mode, nor below 1024 px in read mode', async (mode) => {
    await open(mode, '', { width: 1024 });
    expect(panelOf(mode)).toBeTruthy();
    expect(stickyBar()).toBeNull();
    closeScoringForm();

    const record = { ...MODES[mode].record(), allowedActions: [] };
    await open(mode, '', { width: NARROW, record, role: 'program_director' });
    expect(panelNamed(MODES[mode].heading)).toBeNull();
    expect(stickyBar()).toBeNull();
  });

  // @spec UI-PAGE-LAYOUT-006
  it('scrolls to the coaching panel and sends nothing when Submit coaching on the bar is activated with the inputs incomplete', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const page = await open('coach', '', { width: NARROW, record: freshCoachRecord() });
    expect(isDisabled(within(panelOf('coach')).getByRole('button', { name: ACTION_LABELS.submitCoaching })), 'empty inputs').toBe(true);
    scrolled.mockClear();

    await page.user.click(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.submitCoaching }));
    await settle(20);

    expect(scrolledToPanel(scrolled, panelOf('coach')), 'scrollIntoView on the panel or its section').toBe(true);
    expect(page.actions(EVAL_ID, 'submitCoaching')).toHaveLength(0);
    expect(page.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(0);
    expect(page.writes()).toHaveLength(0);
  });

  // @spec UI-PAGE-LAYOUT-006
  it('scrolls to the verification panel and sends nothing when Return to Operations on the bar is activated without a reason', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const page = await open('verify', '', { width: NARROW });
    await chooseVerification(page, 'returnCoaching');
    scrolled.mockClear();

    await page.user.click(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.returnCoaching }));
    await settle(20);

    expect(scrolledToPanel(scrolled, panelOf('verify')), 'scrollIntoView on the panel or its section').toBe(true);
    expect(page.actions(EVAL_ID, 'returnCoaching')).toHaveLength(0);
    expect(page.writes()).toHaveLength(0);
  });

  // @spec UI-PAGE-LAYOUT-008
  it('sends submitCoaching from the bar exactly as the coaching panel\'s Submit coaching button does', async () => {
    const record = coachingRevision({ allowedActions: coachEntries(), coachingResponse: draftResponse(2, filledFields()) });

    const first = await open('coach', '', { width: NARROW, record: structuredClone(record) });
    const own = within(panelOf('coach')).getByRole('button', { name: ACTION_LABELS.submitCoaching });
    expect(isDisabled(own), 'the copied fields complete the inputs').toBe(false);
    await first.user.click(own);
    await settle(20);
    const fromPanel = first.actions(EVAL_ID, 'submitCoaching');
    expect(fromPanel).toHaveLength(1);
    closeScoringForm();

    const second = await open('coach', '', { width: NARROW, record: structuredClone(record) });
    await second.user.click(within(stickyBar()).getByRole('button', { name: ACTION_LABELS.submitCoaching }));
    await settle(20);
    const fromBar = second.actions(EVAL_ID, 'submitCoaching');
    expect(fromBar, 'one send from the bar').toHaveLength(1);
    expect(second.actions(EVAL_ID, 'saveCoachingDraft'), 'the bar never saves a draft').toHaveLength(0);
    expect(second.writes()).toHaveLength(1);

    expect(fromBar[0].path).toBe(fromPanel[0].path);
    expect(fromBar[0].body).toEqual(fromPanel[0].body);
    expect(fromBar[0].headers['if-match'] ?? null).toEqual(fromPanel[0].headers['if-match'] ?? null);
    expect(typeof fromBar[0].headers['idempotency-key']).toBe('string');
  });

  // @spec UI-PAGE-LAYOUT-008
  it.each([
    ['acceptCoaching', null],
    ['returnCoaching', RETURN_REASON],
  ])('sends %s from the bar exactly as the verification panel\'s own button does', async (action, reason) => {
    const fill = async (page) => {
      await chooseVerification(page, action);
      if (reason) await typeReason(page, reason);
    };

    const first = await open('verify', '', { width: NARROW });
    await fill(first);
    await first.user.click(within(panelOf('verify')).getByRole('button', { name: ACTION_LABELS[action] }));
    await settle(20);
    const fromPanel = first.actions(EVAL_ID, action);
    expect(fromPanel).toHaveLength(1);
    closeScoringForm();

    const second = await open('verify', '', { width: NARROW });
    await fill(second);
    await second.user.click(within(stickyBar()).getByRole('button', { name: ACTION_LABELS[action] }));
    await settle(20);
    const fromBar = second.actions(EVAL_ID, action);
    expect(fromBar, 'one send from the bar').toHaveLength(1);
    expect(second.writes()).toHaveLength(1);

    expect(fromBar[0].path).toBe(fromPanel[0].path);
    expect(fromBar[0].body).toEqual(fromPanel[0].body);
    expect(fromBar[0].headers['if-match'] ?? null).toEqual(fromPanel[0].headers['if-match'] ?? null);
  });
});
