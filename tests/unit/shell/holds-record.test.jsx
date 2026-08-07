// A registered form that holds typed input outside its dirty state
// (`holdsRecord: true` with `isDirty: false`, as the scoring form's
// pre-submission review step registers): the unsaved-changes registry counts it
// as dirty for the unsaved-changes dialog, the sign-out warning,
// `beforeunload`, forced moves and `dirtyTexts()`, and never for the
// save-status indicator (`useAnyFormDirty`, which the top bar's "Unsaved
// changes" reads).
//
// Expected behavior comes from the shell-and-navigation design
// (Unsaved-Changes Guard) and its spec UI-NAV-DIRTY-025.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { UnsavedChangesProvider, useAnyFormDirty, useUnsavedChanges, useUnsavedChangesRegistry } from '../../../src/shell/unsavedChanges.jsx';
import { resetBrowserState } from '../helpers/shell.jsx';

const FIND = { timeout: 5000 };
const TEXT = 'Reason for submitting anyway: the caller confirmed the details twice.';

function HoldingForm({ holdsRecord }) {
  useUnsavedChanges({ id: 'review-step', label: 'Evaluation EV-1050', isDirty: false, holdsRecord, text: () => TEXT });
  return null;
}

let probe;
function Probe() {
  probe = { registry: useUnsavedChangesRegistry(), anyDirty: useAnyFormDirty() };
  return null;
}

function renderForm(holdsRecord) {
  return render(
    <UnsavedChangesProvider>
      <HoldingForm holdsRecord={holdsRecord} />
      <Probe />
    </UnsavedChangesProvider>,
  );
}

function beforeUnloadBlocked() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

async function answer(promise, buttonName) {
  const dialog = await screen.findByRole('dialog', {}, FIND);
  const content = dialog.textContent;
  await act(async () => {
    within(dialog).getByRole('button', { name: buttonName }).click();
  });
  return { content, value: await promise };
}

afterEach(() => {
  resetBrowserState();
  probe = undefined;
});

describe('a registered form passing holdsRecord true', () => {
  // @spec UI-NAV-DIRTY-025
  it('counts as dirty for beforeunload, dirtyTexts(), the leave dialog, the sign-out warning and a forced move, and not for the save status', async () => {
    renderForm(true);
    expect(probe.anyDirty, 'the save-status indicator is not told of it').toBe(false);
    expect(beforeUnloadBlocked()).toBe(true);
    expect(probe.registry.dirtyTexts()).toEqual([{ id: 'review-step', label: 'Evaluation EV-1050', text: TEXT }]);

    const leave = await answer(probe.registry.confirm(), 'Stay');
    expect(leave.content).toContain('Leave without saving?');
    expect(leave.content).toContain('Evaluation EV-1050');
    expect(leave.value).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);

    const signOut = await answer(probe.registry.confirmSignOut(), 'Stay signed in');
    expect(signOut.content).toContain('Sign out without saving?');
    expect(signOut.content).toContain('Evaluation EV-1050');
    expect(signOut.value).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);

    const forced = await answer(probe.registry.forcedMove('Your access to this record changed.'), 'Continue');
    expect(forced.content).toContain(TEXT);
    expect(forced.value).toBe(true);
    expect(probe.anyDirty).toBe(false);
  });

  // @spec UI-NAV-DIRTY-025
  it('counts for none of them once it holds no input', () => {
    renderForm(false);
    expect(probe.anyDirty).toBe(false);
    expect(beforeUnloadBlocked()).toBe(false);
    expect(probe.registry.dirtyTexts()).toEqual([]);
    expect(probe.registry.hasDirty()).toBe(false);
  });
});
