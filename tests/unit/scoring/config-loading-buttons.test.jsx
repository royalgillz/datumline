// App-level tests for the scoring form's buttons while the first draft
// configuration read is pending or has failed (scoring-form design,
// Configuration Drift: "Loading and failure"; Score Panel: the Buttons row;
// Decisions row "Buttons while the first configuration loads or fails").
//
// Save draft stays available, because a save sends only the paths the QAS
// typed. Review and submit is drawn disabled with a hint naming why (pending
// or failed), and Ctrl+Enter opens no review step. The failure state names
// the program. Below 1024 px the bottom bar's Review is aria-disabled but
// focusable, and activating it scrolls to the configuration's place.
//
// DOM contract: the configuration's place is the element with id
// `scoring-config` that holds the skeleton blocks or the error empty state.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at its start time. The first read fails
// because the scripted server has no draft configuration for HAVEN (404).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { hang } from '../../helpers/server/boot-fake-api.js';
import { mainRegion } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, draftConfig, openScoringForm, scoreBar, scorePanel, settle } from '../helpers/scoring-fixtures.js';

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

let scrollSpy = null;
afterEach(() => {
  closeScoringForm();
  if (scrollSpy) delete Element.prototype.scrollIntoView;
  scrollSpy = null;
});

const PENDING_HINT = 'Review and submit waits for the scoring configuration.';
const FAILED_HINT = 'The scoring configuration did not load. Retry it above to continue.';
const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';

async function openWithFailedRead(options = {}) {
  const configs = {};
  const app = await openScoringForm({ draftConfigs: configs, ...options });
  return { app, configs };
}

function retryButton() {
  return within(mainRegion()).getByRole('button', { name: 'Retry' });
}

/** After a failed first read, Retry with the read held leaves it pending. */
async function holdRead(app) {
  app.fake.on('POST', '/api/programs/queries/draftConfig', hang());
  await click(retryButton());
}

async function click(element) {
  expect(element).toBeTruthy();
  await act(async () => {
    fireEvent.click(element);
  });
  await settle(20);
}

function panelButton(name) {
  return within(scorePanel()).getByRole('button', { name, hidden: true });
}

function describedText(element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

function expectUnavailable(button, hint) {
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.disabled).toBe(false);
  expect(describedText(button)).toContain(hint);
}

function expectAvailable(button) {
  expect(button.getAttribute('aria-disabled')).not.toBe('true');
  expect(button.disabled).toBe(false);
}

function reviewStepOpen() {
  return window.location.hash.includes('step=review');
}

describe('scoring form buttons while the first draft configuration read is pending or failed', () => {
  // @spec UI-SCORE-DRIFT-024
  it('keeps Save draft available after a failed first read, and a save sends the typed text', async () => {
    const { app } = await openWithFailedRead();
    const save = panelButton('Save draft');
    expectAvailable(save);

    const comment = within(mainRegion()).getByLabelText('Overall comment', { exact: false });
    await act(async () => {
      fireEvent.change(comment, { target: { value: 'Steady call, clear next steps.' } });
      fireEvent.blur(comment);
    });
    await settle(20);
    await click(save);

    const creates = app.creates();
    expect(creates).toHaveLength(1);
    expect(creates[0].body).toMatchObject({ programCode: 'HAVEN', content: { overallComment: 'Steady call, clear next steps.' } });
  });

  // @spec UI-SCORE-DRIFT-024
  it('draws Review and submit disabled with the failed hint, and neither the button nor Ctrl+Enter opens the review step', async () => {
    const { app } = await openWithFailedRead();
    const review = panelButton('Review and submit');
    expectUnavailable(review, FAILED_HINT);
    expect(scorePanel().textContent).toContain(FAILED_HINT);

    await click(review);
    await act(async () => {
      fireEvent.keyDown(within(mainRegion()).getByLabelText('Overall comment', { exact: false }), { key: 'Enter', ctrlKey: true });
    });
    await settle(20);
    expect(app.fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(0);
    expect(app.creates()).toHaveLength(0);
    expect(reviewStepOpen()).toBe(false);
  });

  // @spec UI-SCORE-DRIFT-024
  it('draws Review and submit disabled with the pending hint while the read is pending, with Save draft available', async () => {
    const { app } = await openWithFailedRead();
    await holdRead(app);
    const review = panelButton('Review and submit');
    expectUnavailable(review, PENDING_HINT);
    expect(scorePanel().textContent).toContain(PENDING_HINT);
    expectAvailable(panelButton('Save draft'));
  });

  // @spec UI-SCORE-DRIFT-024
  it('keeps Review and submit available with no configuration hint when the configuration loads on the first read', async () => {
    await openScoringForm();
    expectAvailable(panelButton('Review and submit'));
    expect(scorePanel().textContent).not.toContain(PENDING_HINT);
    expect(scorePanel().textContent).not.toContain(FAILED_HINT);
  });

  // @spec UI-SCORE-DRIFT-024
  it('enables Review and submit and drops the hint once Retry loads the configuration', async () => {
    const { configs } = await openWithFailedRead();
    configs.HAVEN = draftConfig('HAVEN');
    await click(retryButton());
    await settle(40);

    expectAvailable(panelButton('Review and submit'));
    expect(scorePanel().textContent).not.toContain(FAILED_HINT);
  });

  // @spec UI-SCORE-DRIFT-025
  it('titles the failure state with the program name', async () => {
    await openWithFailedRead();
    const main = mainRegion();
    expect(within(main).getByText('The scoring configuration for Haven did not load.')).toBeTruthy();
    expect(within(main).getByText('Program not found.')).toBeTruthy();
  });

  // @spec UI-SCORE-DRIFT-026
  it('below 1024 px draws the bar Review aria-disabled but focusable, and activating it scrolls to the failed configuration with Retry', async () => {
    scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    const { app } = await openWithFailedRead({ width: 390 });

    const review = within(scoreBar()).getByRole('button', { name: 'Review' });
    expectUnavailable(review, FAILED_HINT);
    review.focus();
    expect(document.activeElement).toBe(review);

    await click(review);
    expect(app.fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(0);
    expect(reviewStepOpen()).toBe(false);
    const target = scrollSpy.mock.contexts.at(-1);
    expect(target?.id).toBe('scoring-config');
    expect(within(target).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  // @spec UI-SCORE-DRIFT-026
  it('below 1024 px scrolls to the skeleton blocks while the read is pending', async () => {
    scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    const { app } = await openWithFailedRead({ width: 390 });
    await holdRead(app);

    const review = within(scoreBar()).getByRole('button', { name: 'Review' });
    expectUnavailable(review, PENDING_HINT);
    await click(review);

    const target = scrollSpy.mock.contexts.at(-1);
    expect(target?.id).toBe('scoring-config');
    expect(target.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });
});
