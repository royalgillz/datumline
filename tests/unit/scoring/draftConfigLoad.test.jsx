// App-level tests for the scoring form's draft configuration read before it
// arrives and when it fails (scoring-form design, Configuration Drift:
// "Loading and failure", and Decisions row "Draft configuration loading and
// failure"). The Flags section and the rubric list depend on the draft
// configuration; until it arrives they show skeleton blocks with a polite
// status, and a failed first read shows the error empty state with Retry in
// their place.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at its start time. The first read fails
// because the scripted server has no draft configuration for HAVEN (404);
// Retry then reads again.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { hang } from '../../helpers/server/boot-fake-api.js';
import { mainRegion } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, draftConfig, openScoringForm, scoreBar, scorePanel, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

afterEach(() => {
  closeScoringForm();
});

const LOADING = 'Loading the scoring configuration';
// The failure state names the program (UI-SCORE-DRIFT-025; scoring-form design, Configuration Drift, "Loading and failure").
const FAILED_TITLE = 'The scoring configuration for Haven did not load.';

function flagsHeading() {
  return within(mainRegion()).queryByRole('heading', { name: 'Red Flags and Critical Failures' });
}

function ratingGroups() {
  return within(mainRegion()).queryAllByRole('radiogroup');
}

function retryButton() {
  return within(mainRegion()).getByRole('button', { name: 'Retry' });
}

async function openWithFailedRead(options = {}) {
  const configs = {};
  const app = await openScoringForm({ draftConfigs: configs, ...options });
  return { app, configs };
}

/** The read held after a failed first read: Retry leaves it pending. */
async function holdRead(app) {
  app.fake.on('POST', '/api/programs/queries/draftConfig', hang());
  await act(async () => {
    fireEvent.click(retryButton());
  });
  await settle(20);
}

function squash(text) {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function panelPart(name) {
  return scorePanel()?.querySelector(`[data-slot="score-panel-${name}"]`) ?? null;
}

describe('scoring form: draft configuration not yet loaded or failed', () => {
  // @spec UI-SCORE-DRIFT-023, UI-SCORE-DRIFT-025
  it('shows the error empty state with the server message and Retry in place of the flags and rubrics when the first read fails, and Retry loads them', async () => {
    const { app, configs } = await openWithFailedRead();
    const main = mainRegion();

    expect(within(main).getByText(FAILED_TITLE)).toBeTruthy();
    expect(within(main).getByText('Program not found.')).toBeTruthy();
    // The request ID of the failed read (errorBody gives a NOT_FOUND reply the ID req-not-found).
    expect(within(main).getByText(/req-not-found/)).toBeTruthy();
    expect(flagsHeading()).toBeNull();
    expect(ratingGroups()).toHaveLength(0);
    // Call details stay usable.
    expect(within(main).getByRole('heading', { name: 'Call details' })).toBeTruthy();

    const before = app.draftConfigRequests().length;
    configs.HAVEN = draftConfig('HAVEN');
    await act(async () => {
      fireEvent.click(retryButton());
    });
    await settle(40);

    expect(app.draftConfigRequests().length).toBe(before + 1);
    expect(within(main).queryByText(FAILED_TITLE)).toBeNull();
    expect(flagsHeading()).not.toBeNull();
    expect(ratingGroups().length).toBe(draftConfig('HAVEN').rubrics.length);
  });

  // @spec UI-SCORE-DRIFT-022
  it('shows skeleton blocks and a polite loading status, never an empty flags heading or rubric list, while the read is pending', async () => {
    const { app } = await openWithFailedRead();
    app.fake.on('POST', '/api/programs/queries/draftConfig', hang());
    await act(async () => {
      fireEvent.click(retryButton());
    });
    await settle(20);

    const main = mainRegion();
    const status = within(main).getByText(LOADING);
    expect(status.closest('[role="status"]')).not.toBeNull();
    expect(main.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(within(main).queryByText(FAILED_TITLE)).toBeNull();
    expect(flagsHeading()).toBeNull();
    expect(ratingGroups()).toHaveLength(0);
  });
});

describe('score panel: draft configuration not yet loaded or failed', () => {
  // @spec UI-SCORE-PANEL-027
  it('shows skeleton blocks for progress and score while the read is pending, never a rubric count or "Not scored"', async () => {
    const { app } = await openWithFailedRead();
    await holdRead(app);

    for (const part of ['progress', 'score']) {
      expect(panelPart(part)?.querySelector('[data-slot="skeleton"]'), `a skeleton in the ${part} row`).not.toBeNull();
    }
    const text = squash(scorePanel().textContent);
    expect(text).not.toMatch(/\d+ of \d+ rated/);
    expect(text).not.toContain('Not scored');
    expect(text).not.toMatch(/rubrics? unrated/);
  });

  // @spec UI-SCORE-PANEL-027
  it('reads "Score unavailable" in the panel when the first read failed, never a rubric count or "Not scored"', async () => {
    await openWithFailedRead();

    expect(squash(panelPart('progress')?.textContent)).toBe('Score unavailable');
    expect(panelPart('progress')?.querySelector('[data-slot="skeleton"]')).toBeNull();
    const text = squash(scorePanel().textContent);
    expect(text).not.toMatch(/\d+ of \d+ rated/);
    expect(text).not.toContain('Not scored');
  });

  // @spec UI-SCORE-PANEL-027
  it('reads "Loading the score" and then "Score unavailable" on the bottom bar below 1024 px', async () => {
    const { app } = await openWithFailedRead({ width: 390 });
    expect(squash(scoreBar()?.textContent)).toContain('Score unavailable');
    expect(squash(scoreBar()?.textContent)).not.toMatch(/Not scored|\d+\/\d+/);

    await holdRead(app);
    expect(squash(scoreBar()?.textContent)).toContain('Loading the score');
    expect(squash(scoreBar()?.textContent)).not.toMatch(/Not scored|\d+\/\d+/);
  });
});
