// App-level tests for the evaluation page's post-action notice slot after a
// scoring form submit (build slice 4, sub-slice 4c, area C4):
// src/evaluation/PostActionSlot.jsx mounts UI-WORK's NextInMyWork
// (src/work/NextInMyWork.jsx, 4a A10) with `excludeEntityId` the submitted
// evaluation's ID after a 2xx submit, never after a More actions dialog or a
// send that did not return 2xx; the prompt's loading, suggested, empty and
// failure states inside the slot; focus moved to the filled slot; "Open
// {title}" through the router; the N shortcut and its key hint; the slot
// kept across the pageModeFor switch and a change ref, cleared by Dismiss,
// by leaving the page and by a reload; the page never navigating on its own.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// to tests/unit/evaluation/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: the post-action notice slot; Layout: the slot at the top of the
// main column; Decisions: Next in My Work),
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Pre-submission
// Review: the 2xx row; After Submit: Next in My Work; Keyboard Model: the form
// root's `data-shortcut-region`), the work-queues design (Next in My Work:
// Source, Prompt, Shortcut, Hosts) and decisions G65 and G86 of
// docs/research/slice4/decisions-4.md.
//
// Harness: the real App through tests/unit/helpers/scoring-fixtures.js
// openScoringForm, signed in as the assigned QAS on a fully rated,
// never-submitted draft (EV-1034, QAS Submission attempt on track) opened at
// `step=review`; Submit for QA Lead review answers 200 with the submitted
// record (awaiting QA Lead review, no actions for the QAS), so the page
// switches from `score` to `read`. POST /api/work-items/queries/myWork is
// re-scripted after the boot (the boot's own read answered an empty list),
// so a prompt that answered from the cache would show the empty state.
//
// DOM contract beyond scoring-fixtures.js: the slot is the element
// `[data-slot="post-action-slot"]` inside main; its Dismiss control is the
// button "Dismiss" inside it; the review step's send button is "Submit for
// QA Lead review"; More actions is the header button "More actions" whose
// menu item "Delete draft" opens a dialog confirmed by its "Delete draft"
// button. The prompt's own contract (Button look, `kbd` hint, SlaChip
// `data-slot="sla-chip"` with its meter) is the one
// tests/unit/work/NextInMyWork.test.jsx states.
//
// Not covered here, with the reason:
// - N inside the live scoring form or an action panel while the prompt shows
//   (UI-PAGE-NEXT-010): after a 2xx submit the form leaves `score` mode, so
//   the region rule is asserted on a `data-shortcut-region` element, the
//   marker both regions carry (G65).
// - The unsaved-changes guard itself: no registered form is dirty on a
//   submitted record; "Open {title}" is asserted to land through the
//   router (a routed page read, no location write in the slot module), which
//   is the path the guard sits on (UI-WORK-NEXT-007 covers the guard).
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). Vitest
// project 'ui' (jsdom). Test data only: every name, MRN and ID is fictional.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { repoRoot, stripComments } from '../coverage/source-scan.js';
import { deferred, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { EVAL_ID, mainRegion, MY_WORK_PATH, PEOPLE, recordColumn, squash, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { DIRECTORY_USERS, MINUTE, myWorkBody, openAttempt, poolAttemptOwner, userAttemptOwner, workItem } from '../../helpers/ui/work-item-fixtures.js';
import {
  chooseOption,
  closeScoringForm,
  ENCOUNTER_LOCAL,
  fieldControl,
  NEW_FORM_HASH,
  NEW_ID,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  scorePanel,
  setEncounter,
  settle,
  topBar,
  typeInto,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const SLOT = '[data-slot="post-action-slot"]';
const SUBMIT = 'Submit for QA Lead review';
const RECORD_HASH = `#/evaluations/${EVAL_ID}`;
const REVIEW_HASH = `${RECORD_HASH}?step=review`;
const NEXT_ID = 'EV-1043';
const LATER_ID = 'EV-1046';
const DEBOUNCE_MS = 500;
const LOADING_TEXT = 'Finding your next item';
const EMPTY_TEXT = 'Nothing else needs you right now.';
const FAILED_TEXT = 'Your next item could not be loaded.';
const NEXT_TEXT = `Next in My Work: Continue draft ${NEXT_ID}`;
const LATER_TEXT = `Next in My Work: Continue draft ${LATER_ID}`;
const SERVER_ERROR_MESSAGE = 'Groundline hit an unexpected error. Try again.';

// ---------------------------------------------------------------------------
// Fixtures

const QAS_OWNER = (n) => userAttemptOwner(DIRECTORY_USERS.qas, n);

/** The record just submitted, still listed as overdue rework: first in My Work if it were not excluded. */
const HOST_ITEM = workItem('rework', {
  id: EVAL_ID,
  sla: openAttempt({
    n: 1,
    stageType: 'qas_rework',
    startedAtIso: '2026-10-06T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T13:00:00.000Z',
    deadlineIso: '2026-10-07T14:00:00.000Z',
    followUpAtIso: '2026-10-09T14:00:00.000Z',
    currentOwner: QAS_OWNER(1),
  }),
});
/** Waiting on the QA Lead, overdue: never suggested. */
const WAITING_ITEM = workItem('awaiting_qa_review', {
  id: 'EV-1039',
  sla: openAttempt({
    n: 2,
    stageType: 'qa_lead_review',
    startedAtIso: '2026-10-05T13:00:00.000Z',
    dueSoonAtIso: '2026-10-06T13:00:00.000Z',
    deadlineIso: '2026-10-06T14:00:00.000Z',
    followUpAtIso: '2026-10-07T14:00:00.000Z',
    currentOwner: poolAttemptOwner('qa_lead', 2),
  }),
});
/** Another draft of the QAS, on track (deadline 17:00 EDT today): the suggestion. */
const NEXT_ITEM = workItem('continue_draft', {
  id: NEXT_ID,
  sla: openAttempt({
    n: 3,
    stageType: 'qas_submission',
    dueSoonAtIso: '2026-10-08T19:00:00.000Z',
    deadlineIso: '2026-10-08T21:00:00.000Z',
    followUpAtIso: '2026-10-09T21:00:00.000Z',
    currentOwner: QAS_OWNER(3),
  }),
});
/** A draft without an SLA: the suggestion once NEXT_ITEM leaves the list. */
const LATER_ITEM = workItem('continue_draft', { id: LATER_ID, createdAtIso: '2026-10-06T14:00:00.000Z' });

const draft = () => neverSubmittedDraft({ content: validContent() });
const nextRecord = (version = 7) => neverSubmittedDraft({ id: NEXT_ID, version, content: validContent() });
const submitted = (version = 8) => submittedForReview({ version });

// ---------------------------------------------------------------------------
// Harness

/** A myWork route whose answer the test controls: 'reply' (items), 'hold' (one shared deferred) or 'fail' (500). */
function scriptMyWork(app, items) {
  const control = { items, mode: 'reply', gate: null };
  app.fake.on('POST', MY_WORK_PATH, () => {
    if (control.mode === 'hold') {
      control.gate ??= deferred();
      return control.gate;
    }
    if (control.mode === 'fail') return replyError(500, 'INTERNAL', SERVER_ERROR_MESSAGE);
    return reply(200, myWorkBody(control.items));
  });
  control.release = async () => {
    control.mode = 'reply';
    const gate = control.gate;
    control.gate = null;
    await act(async () => {
      gate?.release(reply(200, myWorkBody(control.items)));
    });
    await settle(40);
  };
  return control;
}

/** The submit responder: store the submitted record and answer 200 (or answer `failure`). */
function submitResponder(ctx, failure) {
  return () => {
    if (failure) return failure;
    const record = submitted();
    ctx.app.server.records.set(record.id, record);
    ctx.app.server.storeRev += 1;
    return reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: ctx.app.server.storeRev } });
  };
}

/**
 * Open EV-1034 at the review step as the assigned QAS with myWork answering
 * `items` from now on; `failure` replaces the submit's 200.
 */
async function openReviewStep({ items = [NEXT_ITEM], failure = null, myWorkMode = 'reply' } = {}) {
  const ctx = {};
  ctx.app = await openScoringForm({
    hash: REVIEW_HASH,
    records: [draft(), nextRecord()],
    actionResponders: { submit: [submitResponder(ctx, failure)] },
  });
  ctx.myWork = scriptMyWork(ctx.app, items);
  ctx.myWork.mode = myWorkMode;
  return ctx;
}

/** Activate Submit for QA Lead review and let the response land. */
async function submit(app) {
  const button = screen.getByRole('button', { name: SUBMIT });
  expect(button).toBeEnabled();
  await act(async () => {
    fireEvent.click(button);
  });
  await settle(40);
  expect(app.actions(EVAL_ID, 'submit')).toHaveLength(1);
}

/** Open the review step and submit: the slot is filled from here. */
async function submitted2xx(options) {
  const ctx = await openReviewStep(options);
  await submit(ctx.app);
  return ctx;
}

const slot = () => mainRegion()?.querySelector(SLOT) ?? null;
const slotText = () => squash(slot()?.textContent ?? '');
const shows = (text) => slotText().includes(squash(text));

/** The control named exactly `name` inside the slot, as a button or a router link, or null. */
function slotControl(name) {
  const root = slot();
  if (!root) return null;
  return within(root).queryByRole('button', { name }) ?? within(root).queryByRole('link', { name });
}

/** Move the fake clock inside act. */
async function wait(ms) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle(20);
}

async function pressN(target) {
  await act(async () => {
    fireEvent.keyDown(target, { key: 'n', code: 'KeyN' });
  });
  await settle(40);
}

/** Turn the user menu's keyboard-shortcuts switch off, as the user does. */
async function turnShortcutsOff(app) {
  const name = app.authMe.data.user.name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const trigger = within(topBar()).getByRole('button', { name: new RegExp(`${escaped}|user menu|account menu`, 'i') });
  await app.user.click(trigger);
  await settle(20);
  const toggle = screen.getByRole('switch', { name: /keyboard shortcuts/i });
  if (toggle.getAttribute('aria-checked') === 'true') await app.user.click(toggle);
  await settle(20);
  expect(screen.getByRole('switch', { name: /keyboard shortcuts/i })).toHaveAttribute('aria-checked', 'false');
  await app.user.keyboard('{Escape}');
  await settle(20);
}

/** Append plain DOM (outside React) to the body for a focus target; returns the host to remove. */
function injectHost(html) {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

const keyHint = () => [...(slot()?.querySelectorAll('kbd') ?? [])].find((kbd) => kbd.textContent.trim() === 'N') ?? null;

afterEach(() => {
  closeScoringForm();
});

// ---------------------------------------------------------------------------

describe('PostActionSlot: the read after a 2xx submit', () => {
  // @spec UI-SCORE-NEXT-001, UI-PAGE-NEXT-004, UI-SCORE-NEXT-003
  it('sends a fresh myWork read after the submit returns 2xx and shows the loading state in the slot until it answers', async () => {
    const { app, myWork } = await openReviewStep({ myWorkMode: 'hold' });
    expect(slot()).toBeNull();
    const before = app.fake.requestsTo('POST', MY_WORK_PATH).length;

    await submit(app);
    const submitIndex = app.fake.requests.indexOf(app.actions(EVAL_ID, 'submit')[0]);
    const reads = app.fake.requests.filter((r, i) => i > submitIndex && r.method === 'POST' && r.path === MY_WORK_PATH);
    expect(reads.length).toBeGreaterThanOrEqual(1);
    expect(app.fake.requestsTo('POST', MY_WORK_PATH).length).toBeGreaterThan(before);

    // The boot's cached read was an empty list: the slot neither offers it nor its empty state.
    expect(slot()).not.toBeNull();
    expect(shows(LOADING_TEXT)).toBe(true);
    expect(shows(EMPTY_TEXT)).toBe(false);
    expect(shows('Next in My Work:')).toBe(false);
    expect(slot().querySelector('[data-slot="skeleton"]')).toBeNull();

    await myWork.release();
    expect(shows(LOADING_TEXT)).toBe(false);
    expect(shows(NEXT_TEXT)).toBe(true);
  });

  // @spec UI-SCORE-NEXT-002, UI-PAGE-NEXT-003, UI-PAGE-NEXT-005, UI-SCORE-NEXT-003
  it('mounts NextInMyWork with the submitted evaluation excluded: waiting items and EV-1034 are skipped', async () => {
    await submitted2xx({ items: [WAITING_ITEM, HOST_ITEM, NEXT_ITEM] });
    expect(shows(NEXT_TEXT)).toBe(true);
    expect(slotText()).not.toContain(EVAL_ID);
    expect(slotText()).not.toContain('EV-1039');

    const open = slotControl(`Open ${NEXT_ID}`);
    expect(open).not.toBeNull();
    expect(open).toHaveAttribute('data-slot', 'button');
    expect(open).toHaveAttribute('data-variant', 'primary');
    const chip = slot().querySelector('[data-slot="sla-chip"]');
    expect(chip).not.toBeNull();
    expect(chip.querySelector('[data-slot="sla-meter"]')).not.toBeNull();
    expect(within(slot()).getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');
  });

  // @spec UI-PAGE-NEXT-006, UI-SCORE-NEXT-003
  it('shows the empty state with "Start a new evaluation" and "Go to My Work" to the QAS when nothing else needs them', async () => {
    await submitted2xx({ items: [WAITING_ITEM, HOST_ITEM] });
    expect(shows(EMPTY_TEXT)).toBe(true);
    expect(shows('Next in My Work:')).toBe(false);
    const start = slotControl('Start a new evaluation');
    expect(start).not.toBeNull();
    expect(start).toHaveAttribute('data-slot', 'button');
    expect(within(slot()).getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');
  });

  // @spec UI-PAGE-NEXT-007, UI-SCORE-NEXT-003
  it('shows the failure state with Retry and "Go to My Work" when the read fails, and the suggestion after Retry', async () => {
    const { myWork } = await submitted2xx({ myWorkMode: 'fail' });
    expect(shows(FAILED_TEXT)).toBe(true);
    expect(shows('Next in My Work:')).toBe(false);
    expect(slotControl(`Open ${NEXT_ID}`)).toBeNull();
    expect(within(slot()).getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');

    myWork.mode = 'reply';
    await act(async () => {
      fireEvent.click(within(slot()).getByRole('button', { name: 'Retry' }));
    });
    await settle(40);
    expect(shows(FAILED_TEXT)).toBe(false);
    expect(shows(NEXT_TEXT)).toBe(true);
  });

  // @spec UI-SCORE-NEXT-003
  it('reads again 500 ms after a change ref for the suggested record and shows the new suggestion', async () => {
    const { app, myWork } = await submitted2xx({ items: [NEXT_ITEM, LATER_ITEM] });
    expect(shows(NEXT_TEXT)).toBe(true);
    const before = app.fake.requestsTo('POST', MY_WORK_PATH).length;

    myWork.items = [LATER_ITEM];
    await app.replaceRecord(nextRecord(8));
    await wait(DEBOUNCE_MS);
    expect(app.fake.requestsTo('POST', MY_WORK_PATH).length).toBeGreaterThan(before);
    expect(shows(LATER_TEXT)).toBe(true);
    expect(shows(NEXT_TEXT)).toBe(false);
  });
});

describe('PostActionSlot: placement and focus', () => {
  // @spec UI-PAGE-NEXT-014
  it('is the one slot at the top of the main column, above the record in its new read layout', async () => {
    await submitted2xx();
    expect(mainRegion().querySelectorAll(SLOT)).toHaveLength(1);
    const summary = mainRegion().querySelector('#summary');
    expect(summary).not.toBeNull();
    const column = recordColumn();
    expect(column).not.toBeNull();
    expect(column.contains(slot())).toBe(true);
    // Nothing of the record comes before the slot in its column.
    const firstRecordContent = [...column.querySelectorAll('section, h2, dl')].find((el) => !el.contains(slot()) && !slot().contains(el));
    expect(firstRecordContent).toBeDefined();
    expect(slot().compareDocumentPosition(firstRecordContent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot().compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-PAGE-NEXT-012, UI-SCORE-NEXT-007
  it('moves focus to the slot when it fills after the submit', async () => {
    await submitted2xx();
    expect(shows(NEXT_TEXT)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    expect(slot().contains(document.activeElement)).toBe(true);
  });

  // @spec UI-PAGE-NEXT-012, UI-SCORE-NEXT-007
  it('moves focus to the slot while the read is still loading', async () => {
    const { myWork } = await submitted2xx({ myWorkMode: 'hold' });
    expect(shows(LOADING_TEXT)).toBe(true);
    expect(slot().contains(document.activeElement)).toBe(true);
    await myWork.release();
  });
});

describe('PostActionSlot: staying on the record and opening the next item', () => {
  // @spec UI-PAGE-NEXT-008, UI-SCORE-NEXT-006
  it.each([
    ['a suggested item', { items: [NEXT_ITEM] }, NEXT_TEXT],
    ['no item', { items: [] }, EMPTY_TEXT],
    ['a failed read', { myWorkMode: 'fail' }, FAILED_TEXT],
  ])('keeps the page on the submitted record after %s, with step removed, until the user acts', async (_name, options, text) => {
    const { app } = await submitted2xx(options);
    expect(shows(text)).toBe(true);
    expect(window.location.hash).toBe(RECORD_HASH);
    await wait(5 * MINUTE);
    expect(window.location.hash).toBe(RECORD_HASH);
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`)).toHaveLength(0);
  });

  // @spec UI-PAGE-NEXT-009, UI-PAGE-NEXT-008, UI-SCORE-NEXT-006
  it('"Open {title}" leaves through the router for routeFor(item.entity) and the routed page reads that record', async () => {
    const { app } = await submitted2xx();
    await act(async () => {
      fireEvent.click(slotControl(`Open ${NEXT_ID}`));
    });
    await settle(40);
    expect(window.location.hash).toBe(routeFor(NEXT_ITEM.entity));
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`).length).toBeGreaterThanOrEqual(1);
    expect(squash(document.querySelector('h1')?.textContent)).toContain(NEXT_ID);
  });

  // @spec UI-PAGE-NEXT-009, UI-PAGE-NEXT-008
  it('the slot module never writes the browser location itself', () => {
    const source = stripComments(readFileSync(path.join(repoRoot, 'src', 'evaluation', 'PostActionSlot.jsx'), 'utf8'));
    expect(source).toMatch(/NextInMyWork/);
    expect(source).not.toMatch(/(window\.)?location\.(hash|href)\s*=|location\.(assign|replace)\(|history\.(push|replace)State\(/);
  });
});

describe('PostActionSlot: the N shortcut and its hint', () => {
  // @spec UI-PAGE-NEXT-010, UI-SCORE-NEXT-008, UI-PAGE-NEXT-009
  it('opens the suggested item when N is pressed with focus in the slot', async () => {
    await submitted2xx();
    expect(slot().contains(document.activeElement)).toBe(true);
    await pressN(document.activeElement);
    expect(window.location.hash).toBe(routeFor(NEXT_ITEM.entity));
  });

  // @spec UI-PAGE-NEXT-010, UI-SCORE-NEXT-008
  it.each([
    ['a text field', '<textarea aria-label="Test notes"></textarea>', 'textarea'],
    ['a shortcut region (the scoring form or an action panel marker)', '<div data-shortcut-region=""><button type="button">Rating 3</button></div>', 'button'],
  ])('opens nothing when N is pressed with focus in %s', async (_name, html, selector) => {
    await submitted2xx();
    const host = injectHost(html);
    try {
      const target = host.querySelector(selector);
      target.focus();
      expect(document.activeElement).toBe(target);
      await pressN(target);
      expect(window.location.hash).toBe(RECORD_HASH);
      expect(shows(NEXT_TEXT)).toBe(true);
    } finally {
      host.remove();
    }
  });

  // @spec UI-PAGE-NEXT-011, UI-SCORE-NEXT-008
  it('shows the key hint N beside "Open {title}" while shortcuts are on', async () => {
    await submitted2xx();
    const open = slotControl(`Open ${NEXT_ID}`);
    const hint = keyHint();
    expect(hint).not.toBeNull();
    expect(open.parentElement.contains(hint)).toBe(true);
    expect(open.contains(hint)).toBe(false);
  });

  // @spec UI-SCORE-NEXT-008
  it('shows no hint and ignores N while the keyboard-shortcuts switch is off', async () => {
    const { app } = await submitted2xx();
    await turnShortcutsOff(app);
    expect(slotControl(`Open ${NEXT_ID}`)).not.toBeNull();
    expect(keyHint()).toBeNull();
    document.body.focus();
    await pressN(document.body);
    expect(window.location.hash).toBe(RECORD_HASH);
  });
});

describe('PostActionSlot: how long the prompt stays', () => {
  // @spec UI-PAGE-NEXT-014, UI-SCORE-NEXT-009
  it('keeps the prompt across the switch from score to read mode and across a change ref for the record', async () => {
    const { app } = await submitted2xx();
    // The page left score mode: the score panel is gone, the slot holds the prompt.
    expect(scorePanel()).toBeNull();
    expect(screen.queryByRole('button', { name: SUBMIT })).toBeNull();
    expect(shows(NEXT_TEXT)).toBe(true);

    await app.replaceRecord(submitted(9));
    await wait(DEBOUNCE_MS);
    expect(shows(NEXT_TEXT)).toBe(true);
  });

  // @spec UI-PAGE-NEXT-015
  it('places Dismiss inside the Next in My Work card, in the action row beside Go to My Work', async () => {
    await submitted2xx();
    const card = within(slot()).getByRole('region', { name: 'Next in My Work' });
    const dismiss = within(slot()).getByRole('button', { name: 'Dismiss' });
    expect(card.contains(dismiss), 'Dismiss inside the card').toBe(true);
    const myWork = within(card).getByRole('link', { name: 'Go to My Work' });
    expect(dismiss.parentElement, 'one action row').toBe(myWork.parentElement);
  });

  // @spec UI-PAGE-NEXT-014, UI-SCORE-NEXT-009
  it('clears the slot when the user activates Dismiss', async () => {
    await submitted2xx();
    await act(async () => {
      fireEvent.click(within(slot()).getByRole('button', { name: 'Dismiss' }));
    });
    await settle(20);
    expect(slotText()).toBe('');
    expect(window.location.hash).toBe(RECORD_HASH);
  });

  // @spec UI-PAGE-NEXT-014, UI-SCORE-NEXT-009
  it('clears the slot when the user leaves the page and comes back', async () => {
    const { app } = await submitted2xx();
    expect(shows(NEXT_TEXT)).toBe(true);
    await app.navigateTo('#/work');
    await app.navigateTo(RECORD_HASH);
    expect(squash(document.querySelector('h1')?.textContent)).toContain(EVAL_ID);
    expect(slotText()).toBe('');
  });

  // @spec UI-SCORE-NEXT-009
  it('does not restore the prompt after a reload of the submitted record', async () => {
    await submitted2xx();
    expect(shows(NEXT_TEXT)).toBe(true);
    closeScoringForm();

    const app = await openScoringForm({ hash: RECORD_HASH, records: [submitted(), nextRecord()] });
    scriptMyWork(app, [NEXT_ITEM]);
    await settle(40);
    expect(squash(document.querySelector('h1')?.textContent)).toContain(EVAL_ID);
    expect(slotText()).toBe('');
    expect(squash(mainRegion().textContent)).not.toContain(squash('Next in My Work:'));
  });
});

describe('PostActionSlot: when it stays empty', () => {
  // @spec UI-PAGE-NEXT-002
  it.each([
    ['500 INTERNAL', () => replyError(500, 'INTERNAL', SERVER_ERROR_MESSAGE)],
    ['403 FORBIDDEN', () => replyError(403, 'FORBIDDEN', 'You cannot submit this evaluation.')],
  ])('mounts nothing after a submit that returned %s', async (_name, failure) => {
    const { app } = await openReviewStep({ failure: failure() });
    const button = screen.getByRole('button', { name: SUBMIT });
    await act(async () => {
      fireEvent.click(button);
    });
    await settle(40);
    expect(app.actions(EVAL_ID, 'submit')).toHaveLength(1);
    expect(slotText()).toBe('');
    expect(squash(mainRegion().textContent)).not.toContain(squash(LOADING_TEXT));
    expect(squash(mainRegion().textContent)).not.toContain(squash('Next in My Work:'));
  });

  // @spec UI-PAGE-NEXT-002
  it('mounts nothing after a 2xx Delete draft from More actions', async () => {
    const ctx = {};
    ctx.app = await openScoringForm({
      hash: RECORD_HASH,
      records: [draft()],
      actionResponders: {
        deleteDraft: [
          () => {
            const record = { ...draft(), version: 8, deleted: { atIso: '2026-10-08T16:00:00.000Z', byUserId: PEOPLE.qas.id, reason: null }, activeAttempt: null, allowedActions: ['restoreDraft'] };
            ctx.app.server.records.set(record.id, record);
            ctx.app.server.storeRev += 1;
            return reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: ctx.app.server.storeRev } });
          },
        ],
      },
    });
    scriptMyWork(ctx.app, [NEXT_ITEM]);

    await ctx.app.user.click(screen.getByRole('button', { name: 'More actions' }));
    await settle(20);
    await ctx.app.user.click(screen.getByRole('menuitem', { name: 'Delete draft' }));
    await settle(20);
    // Delete draft is a confirmation dialog (role alertdialog; evaluation-page design, Confirmation policy).
    const dialog = screen.getByRole('alertdialog');
    await ctx.app.user.click(within(dialog).getByRole('button', { name: 'Delete draft' }));
    await settle(40);

    expect(ctx.app.actions(EVAL_ID, 'deleteDraft')).toHaveLength(1);
    expect(slotText()).toBe('');
    expect(squash(mainRegion().textContent)).not.toContain(squash('Next in My Work:'));
    expect(squash(mainRegion().textContent)).not.toContain(squash(LOADING_TEXT));
  });

  // @spec UI-SCORE-NEXT-001, UI-SCORE-NEXT-002
  it('fills the slot after a 2xx create with submit from #/evaluations/new, with the new evaluation excluded', async () => {
    const ctx = {};
    const created = submittedForReview({ id: NEW_ID, version: 1, allowedActions: [] });
    ctx.app = await openScoringForm({
      hash: NEW_FORM_HASH,
      // The start save fails finally, so Submit sends the create with submit: true.
      createResponders: [
        replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'),
        () => {
          ctx.app.server.records.set(created.id, created);
          ctx.app.server.storeRev += 1;
          return reply(201, { data: created, meta: { storeEpoch: STORE_EPOCH, storeRev: ctx.app.server.storeRev } }, { headers: { Location: `/api/evaluations/${NEW_ID}` } });
        },
      ],
    });
    const newItem = workItem('rework', { id: NEW_ID, sla: HOST_ITEM.sla });
    const myWork = scriptMyWork(ctx.app, [newItem, NEXT_ITEM]);
    myWork.mode = 'hold';

    const { user } = ctx.app;
    await chooseOption(user, fieldControl('Care Navigator'), 'Test Navigator One');
    await typeInto(user, 'MRN', 'TST-0099-4410');
    await chooseOption(user, fieldControl('Encounter type'), 'Outbound follow-up');
    await rate(user, 'L1', 5);
    await rate(user, 'L2', 5);
    await rate(user, 'L3', 4);
    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);
    expect(ctx.app.creates(), 'the start save was sent and failed').toHaveLength(1);
    await user.click(within(scorePanel()).getByRole('button', { name: 'Review and submit' }));
    await settle(60);
    expect(slot()).toBeNull();

    const button = screen.getByRole('button', { name: SUBMIT });
    await act(async () => {
      fireEvent.click(button);
    });
    await settle(40);

    const creates = ctx.app.creates();
    expect(creates).toHaveLength(2);
    expect(creates[1].body.submit).toBe(true);
    const createIndex = ctx.app.fake.requests.indexOf(creates[1]);
    const reads = ctx.app.fake.requests.filter((r, i) => i > createIndex && r.method === 'POST' && r.path === MY_WORK_PATH);
    expect(reads.length, 'a fresh myWork read after the create').toBeGreaterThanOrEqual(1);
    expect(slot()).not.toBeNull();
    expect(shows(LOADING_TEXT)).toBe(true);

    await myWork.release();
    expect(slot()).not.toBeNull();
    expect(shows(NEXT_TEXT)).toBe(true);
    expect(slotText()).not.toContain(NEW_ID);
    expect(window.location.hash).toBe(`#/evaluations/${NEW_ID}`);
  });

  // @spec UI-PAGE-NEXT-014, UI-SCORE-NEXT-009
  it('empties the filled slot when a later More actions result on the page replaces it', async () => {
    const ctx = {};
    const afterSubmit = submittedForReview({ version: 8, allowedActions: ['deleteDraft'] });
    ctx.app = await openScoringForm({
      hash: REVIEW_HASH,
      records: [draft()],
      actionResponders: {
        submit: [
          () => {
            ctx.app.server.records.set(afterSubmit.id, afterSubmit);
            ctx.app.server.storeRev += 1;
            return reply(200, { data: afterSubmit, meta: { storeEpoch: STORE_EPOCH, storeRev: ctx.app.server.storeRev } });
          },
        ],
        deleteDraft: [
          () => {
            const record = { ...afterSubmit, version: 9, deleted: { atIso: '2026-10-08T16:00:00.000Z', byUserId: PEOPLE.qas.id, reason: null }, activeAttempt: null, allowedActions: ['restoreDraft'] };
            ctx.app.server.records.set(record.id, record);
            ctx.app.server.storeRev += 1;
            return reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: ctx.app.server.storeRev } });
          },
        ],
      },
    });
    scriptMyWork(ctx.app, [NEXT_ITEM]);
    await submit(ctx.app);
    expect(shows(NEXT_TEXT), 'the slot is filled by the submit').toBe(true);

    await ctx.app.user.click(screen.getByRole('button', { name: 'More actions' }));
    await settle(20);
    await ctx.app.user.click(screen.getByRole('menuitem', { name: 'Delete draft' }));
    await settle(20);
    const dialog = screen.getByRole('alertdialog');
    await ctx.app.user.click(within(dialog).getByRole('button', { name: 'Delete draft' }));
    await settle(40);

    expect(ctx.app.actions(EVAL_ID, 'deleteDraft')).toHaveLength(1);
    expect(slot(), 'the later result replaced the slot').toBeNull();
    expect(squash(mainRegion().textContent)).not.toContain(squash('Next in My Work:'));
    expect(squash(document.body.textContent)).toContain(squash(`${EVAL_ID} deleted`));
  });

  // @spec UI-PAGE-NEXT-002
  it('the pipeline side panel does not host the post-action slot', () => {
    const source = stripComments(readFileSync(path.join(repoRoot, 'src', 'work', 'PipelineSidePanel.jsx'), 'utf8'));
    expect(source).not.toMatch(/PostActionSlot|NextInMyWork/);
  });
});
