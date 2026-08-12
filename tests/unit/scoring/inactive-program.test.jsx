// A new evaluation for an inactive program (build slice 11, sub-slice 11b,
// area B9; slice-10 closure W4, reproduced in the 11b pre-flight probe): a
// form not yet created whose program's draft configuration reads
// `programStatus: "inactive"`, or a QAS who holds no active program, shows a
// warning banner and disables its fields and its save and submit controls.
//
// Spec citation: UI-SCORE-CALL-025 (scoring-form design, "New evaluation for
// an inactive program").
//
// DOM contract: the banner's text is "{program name} is inactive; no new
// evaluation can start." or "You have no active program, so no new evaluation
// can start."; the rating radios and the score panel's "Save draft" and
// "Review and submit" buttons are disabled.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO through
// openScoringForm. Test data only: every name and ID is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { closeScoringForm, draftConfig, NEW_FORM_HASH, openScoringForm, PROGRAMS, ratingGroup, scorePanel, settle } from '../helpers/scoring-fixtures.js';

const FIND = { timeout: 15000 };

afterEach(() => {
  closeScoringForm();
});

function expectLocked() {
  const panel = scorePanel();
  expect(within(panel).getByRole('button', { name: 'Save draft' })).toBeDisabled();
  expect(within(panel).getByRole('button', { name: 'Review and submit' })).toBeDisabled();
}

describe('a new evaluation that cannot start', () => {
  // @spec UI-SCORE-CALL-025
  it('names the inactive program in a warning banner and disables the fields, Save draft and Review and submit', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH, draftConfigs: { HAVEN: draftConfig('HAVEN', { programStatus: 'inactive' }) } });
    const sentence = `${PROGRAMS.HAVEN.name} is inactive; no new evaluation can start.`;
    await waitFor(() => expect(screen.getByText(sentence)).toBeInTheDocument(), FIND);
    await settle(10);
    const radios = within(ratingGroup('L1')).getAllByRole('radio');
    expect(radios.length).toBeGreaterThan(0);
    for (const radio of radios) expect(radio).toBeDisabled();
    expectLocked();
  });

  // @spec UI-SCORE-CALL-025
  it('tells a QAS with no active program that no new evaluation can start, with Save draft and Review and submit disabled', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH, programCodes: [] });
    await waitFor(() => expect(screen.getByText('You have no active program, so no new evaluation can start.')).toBeInTheDocument(), FIND);
    expectLocked();
  });

  // @spec UI-SCORE-CALL-025
  it('shows no banner for an active program', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    await settle(20);
    expect(screen.queryByText(/no new evaluation can start/)).toBeNull();
    expect(within(scorePanel()).getByRole('button', { name: 'Save draft' })).not.toBeDisabled();
  });
});
