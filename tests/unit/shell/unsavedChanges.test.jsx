// The unsaved-changes registry and its dialog, src/shell/unsavedChanges.jsx
// (sub-slice 4a, area A7): registering a form, what dirty means, the dialog's
// actions, Save and leave with server confirmation, overlays and side panels
// that ask the guard before closing or switching, the record hold, and the
// App-level rules for sign-out, beforeunload, the new-version Reload, session
// expiry and Revalidating with a dirty form.
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below resolve from there.
//
// Expected behavior comes from the shell-and-navigation design
// (Unsaved-Changes Guard: the registry, the trigger table, "A form becomes
// clean only when the server confirms its save or submit"; Boot and Session
// States: Revalidating), the design-system overlay rule (UI-DS-OVERLAY-006),
// the data-platform design (Re-authentication: "form inputs are kept, every
// record open for editing is re-fetched, and submit stays disabled until the
// re-fetch completes") and decisions G58 and G59 in
// docs/research/slice4/decisions-4.md. The registry contract the tests rely
// on is written at the top of tests/unit/helpers/registered-form.jsx.
//
// Partial in slice 4: UI-NAV-DIRTY-013, 014 and 015 are tested here with the
// registry's close guard; the slice-4 hosts (the Delete draft and Restore
// dialogs, the pipeline side panel) cite them again in 4c. UI-NAV-DIRTY-003
// is cited by the tests of each registered form as its slice ships (the
// scoring form in 4b, the dialogs in 4c), not here.
//
// Not observable in jsdom: the page reload itself (window.location.reload
// cannot be stubbed there). The new-version Reload is checked through the
// guard dialog and the beforeunload exemption the confirmed reload carries.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { useState } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Link, useRouter } from '@/shell/router.jsx';
import { useUnsavedChangesRegistry } from '@/shell/unsavedChanges.jsx';
import { Dialog } from '@/ui/Dialog.jsx';
import { Sheet } from '@/ui/Sheet.jsx';
import { openUserMenu, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  beforeUnloadBlocked,
  controlledSave,
  dialogButton,
  EDITED_HASH,
  EDITED_RECORD_PATH,
  editedRecord,
  FIND,
  findSignOutWarning,
  findUnsavedChangesDialog,
  formField,
  NEW_EVALUATION_HASH,
  openFormWorkspace,
  PASSWORD,
  queryUnsavedChangesDialog,
  quiet,
  RegisteredForm,
  renderWithRegistry,
  resetRegisteredForms,
  setFormSave,
  useCloseGuard,
} from '../helpers/registered-form.jsx';
import { deferred, reply } from '../../helpers/server/boot-fake-api.js';
import { resetAppGlobals } from '../../helpers/server/signin-app-harness.js';
import { changeEvent } from '../../helpers/ui/fake-event-source.js';

const pageMock0 = vi.hoisted(() => async () => {
  const { FakeEvaluationPage } = await import('../helpers/registered-form.jsx');
  return { EvaluationPage: FakeEvaluationPage };
});
vi.mock('@/evaluation/EvaluationPage.jsx', pageMock0);

// The App's page reload seam (src/app/reloadPage.js): each call records whether a beforeunload sent at
// that moment, as the browser sends one when the page unloads, would be held by the browser prompt.
const reloadSeam = vi.hoisted(() => ({ calls: [] }));
const reloadMock = vi.hoisted(() => () => ({
  reloadPage: () => {
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    reloadSeam.calls.push({ beforeunloadPrevented: unload.defaultPrevented });
  },
}));
vi.mock('@/app/reloadPage.js', reloadMock);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the page and the App share one registry and session.
beforeEach(() => {
  vi.doMock('@/evaluation/EvaluationPage.jsx', pageMock0);
  vi.doMock('@/app/reloadPage.js', reloadMock);
  reloadSeam.calls = [];
});

const REWORK = Object.freeze({ id: 'rework:EV-1040', label: 'EV-1040 rework', initialValue: 'Greeting was clear.' });
const DECISION = Object.freeze({ id: 'decision:EV-1041', label: 'EV-1041 decision', initialValue: '' });
const COACHING = Object.freeze({ id: 'coaching:EV-1042', label: 'EV-1042 coaching', initialValue: '' });

let router;

function Capture() {
  router = useRouter();
  return null;
}

/** Links to two routes and the registered forms given. */
function Workspace({ forms }) {
  return (
    <>
      <Capture />
      <Link to="#/pipeline">Pipeline</Link>
      <Link to="#/evaluations">Evaluations</Link>
      {forms.map((form) => (
        <RegisteredForm key={form.id} {...form} />
      ))}
    </>
  );
}

async function type(user, label, text) {
  await user.type(formField(label), text);
}

function dialogText(dialog) {
  return (dialog.textContent ?? '').replace(/\s+/g, ' ');
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  router = undefined;
});

afterEach(() => {
  resetRegisteredForms();
});

describe('registering a form', () => {
  // @spec UI-NAV-DIRTY-001, UI-NAV-DIRTY-004
  it('registers a form by id and label while it is mounted, and forgets it when it unmounts', async () => {
    const user = userEvent.setup();
    const view = renderWithRegistry(<Workspace forms={[REWORK]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    const dialog = await findUnsavedChangesDialog();
    expect(dialogText(dialog)).toContain('EV-1040 rework');
    await user.click(dialogButton(dialog, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());

    view.rerender(<Workspace forms={[]} />);
    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    await waitFor(() => expect(window.location.hash).toBe('#/pipeline'));
    expect(queryUnsavedChangesDialog()).toBeNull();
  });

  // @spec UI-NAV-DIRTY-002
  it('treats a form as dirty only while its input differs from the last state the server confirmed', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace forms={[REWORK]} />, { hash: '#/work' });

    // Typed, then put back to the confirmed text: not dirty.
    await type(user, REWORK.label, 'X');
    await user.type(formField(REWORK.label), '{Backspace}');
    expect(formField(REWORK.label)).toHaveValue(REWORK.initialValue);
    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    await waitFor(() => expect(window.location.hash).toBe('#/pipeline'));
    expect(queryUnsavedChangesDialog()).toBeNull();

    // Differing from the confirmed text: dirty.
    await type(user, REWORK.label, 'Y');
    await user.click(screen.getByRole('link', { name: 'Evaluations' }));
    await findUnsavedChangesDialog();
    expect(window.location.hash).toBe('#/pipeline');
  });
});

describe('the unsaved-changes dialog', () => {
  // @spec UI-NAV-DIRTY-004, UI-NAV-DIRTY-006
  it('asks "Leave without saving?" naming the dirty form, with Stay focused by default and Leave without saving', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace forms={[REWORK]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    const dialog = await findUnsavedChangesDialog();
    expect(dialogText(dialog)).toContain('Leave without saving?');
    expect(dialogText(dialog)).toContain('You have unsaved changes in EV-1040 rework.');
    await waitFor(() => expect(dialogButton(dialog, 'Stay')).toHaveFocus());
    expect(dialogButton(dialog, 'Leave without saving')).toBeEnabled();
  });

  // @spec UI-NAV-DIRTY-004
  it('lists every dirty form by label and leaves out the clean ones', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace forms={[REWORK, DECISION, COACHING]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');
    await type(user, DECISION.label, 'Returned for rework.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    const dialog = await findUnsavedChangesDialog();
    expect(dialogText(dialog)).toContain('EV-1040 rework');
    expect(dialogText(dialog)).toContain('EV-1041 decision');
    expect(dialogText(dialog)).not.toContain('EV-1042 coaching');
  });

  // @spec UI-NAV-DIRTY-007
  it('offers Save and leave while every dirty form has a save function, whatever the clean forms lack', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace forms={[REWORK, { ...COACHING, withSave: false }]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    const dialog = await findUnsavedChangesDialog();
    expect(dialogButton(dialog, 'Save and leave')).toBeEnabled();
  });

  // @spec UI-NAV-DIRTY-008
  it('does not offer Save and leave while any dirty form lacks a save function', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace forms={[REWORK, { ...DECISION, withSave: false }]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');
    await type(user, DECISION.label, 'Returned for rework.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    const dialog = await findUnsavedChangesDialog();
    expect(within(dialog).queryByRole('button', { name: 'Save and leave' })).toBeNull();
    expect(dialogButton(dialog, 'Stay')).toBeInTheDocument();
    expect(dialogButton(dialog, 'Leave without saving')).toBeInTheDocument();
  });
});

describe('Save and leave', () => {
  // @spec UI-NAV-DIRTY-023
  it('calls save for each dirty form and completes the navigation only after the server confirms every save', async () => {
    const user = userEvent.setup();
    const rework = controlledSave();
    const decision = controlledSave();
    setFormSave(REWORK.id, rework.handler);
    setFormSave(DECISION.id, decision.handler);
    renderWithRegistry(<Workspace forms={[REWORK, DECISION, COACHING]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');
    await type(user, DECISION.label, 'Returned for rework.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Save and leave'));

    await waitFor(() => expect(rework.calls).toHaveLength(1));
    await waitFor(() => expect(decision.calls).toHaveLength(1));
    expect(rework.calls[0].value).toBe('Greeting was clear. Hold was long.');
    expect(decision.calls[0].value).toBe('Returned for rework.');

    await act(async () => rework.resolve(0));
    await quiet(100);
    expect(window.location.hash).toBe('#/work');

    await act(async () => decision.resolve(0));
    await waitFor(() => expect(window.location.hash).toBe('#/pipeline'));
  });

  // @spec UI-NAV-DIRTY-021
  it('takes the confirmed state as the new baseline: after a confirmed save the form is clean', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace forms={[REWORK]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Save and leave'));
    await waitFor(() => expect(window.location.hash).toBe('#/pipeline'));

    expect(formField(REWORK.label)).toHaveValue('Greeting was clear. Hold was long.');

    // Edited again (nothing has checked the registry since the save), it is dirty against the saved text:
    // a confirmed save must not leave the form masked as discarded.
    await type(user, REWORK.label, '!');
    await user.click(screen.getByRole('link', { name: 'Evaluations' }));
    expect(dialogText(await findUnsavedChangesDialog())).toContain('EV-1040 rework');
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
    expect(window.location.hash).toBe('#/pipeline');
    expect(beforeUnloadBlocked()).toBe(true);

    // Back to the saved text, it is clean again.
    await user.type(formField(REWORK.label), '{Backspace}');
    expect(formField(REWORK.label)).toHaveValue('Greeting was clear. Hold was long.');
    expect(beforeUnloadBlocked()).toBe(false);
    await user.click(screen.getByRole('link', { name: 'Evaluations' }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations'));
    expect(queryUnsavedChangesDialog()).toBeNull();
  });

  // @spec UI-NAV-DIRTY-022, UI-NAV-DIRTY-023
  it('keeps a form whose save fails dirty and does not complete the navigation', async () => {
    const user = userEvent.setup();
    const rework = controlledSave();
    setFormSave(REWORK.id, rework.handler);
    renderWithRegistry(<Workspace forms={[REWORK]} />, { hash: '#/work' });
    await type(user, REWORK.label, ' Hold was long.');

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Save and leave'));
    await waitFor(() => expect(rework.calls).toHaveLength(1));
    await act(async () => rework.reject(0));
    await quiet();

    expect(window.location.hash).toBe('#/work');
    expect(formField(REWORK.label)).toHaveValue('Greeting was clear. Hold was long.');
    const open = queryUnsavedChangesDialog();
    if (open) await user.click(dialogButton(open, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());

    // Still dirty: the next navigation asks again.
    await user.click(screen.getByRole('link', { name: 'Evaluations' }));
    expect(dialogText(await findUnsavedChangesDialog())).toContain('EV-1040 rework');
    expect(window.location.hash).toBe('#/work');
  });
});

// ---------------------------------------------------------------------------
// Overlays and side panels that host a registered form

const SHEET_FORM = Object.freeze({ id: 'delete-draft:EV-1050', label: 'Delete draft EV-1050', initialValue: '' });

function OverlayHost({ kind }) {
  const [open, setOpen] = useState(true);
  const confirm = useCloseGuard();
  const Overlay = kind === 'Sheet' ? Sheet : Dialog;
  return (
    <>
      <p>{open ? 'Overlay open' : 'Overlay closed'}</p>
      <Overlay open={open} onOpenChange={setOpen} onBeforeClose={() => confirm([SHEET_FORM.id])} title="Delete draft EV-1050">
        <RegisteredForm {...SHEET_FORM} />
      </Overlay>
    </>
  );
}

function scrim() {
  return document.querySelector('[class~="bg-scrim"]');
}

/** Close the overlay the way the user does: Escape, the Close button or a scrim click. */
async function closeOverlay(user, how) {
  if (how === 'Escape') {
    formField(SHEET_FORM.label).focus();
    await user.keyboard('{Escape}');
  } else if (how === 'close button') {
    await user.click(screen.getByRole('button', { name: 'Close' }));
  } else {
    // Radix registers its outside-pointer listener a tick after opening.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // A scrim click is the whole press: Radix Dialog defers a primary-button outside press to its click.
    await act(async () => {
      const target = scrim();
      fireEvent.pointerDown(target);
      fireEvent.mouseDown(target);
      fireEvent.pointerUp(target);
      fireEvent.mouseUp(target);
      fireEvent.click(target);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('closing a Sheet or Dialog that hosts a registered form', () => {
  // @spec UI-DS-OVERLAY-006, UI-NAV-DIRTY-013
  it.each([
    ['Sheet', 'Escape'],
    ['Sheet', 'close button'],
    ['Sheet', 'scrim'],
    ['Dialog', 'Escape'],
    ['Dialog', 'close button'],
    ['Dialog', 'scrim'],
  ])('asks the unsaved-changes guard before a %s closes by %s while its form is dirty', async (kind, how) => {
    const user = userEvent.setup();
    renderWithRegistry(<OverlayHost kind={kind} />, { hash: '#/work' });
    await user.type(formField(SHEET_FORM.label), 'Duplicate of EV-1049.');

    await closeOverlay(user, how);

    const dialog = await findUnsavedChangesDialog();
    expect(dialogText(dialog)).toContain('Delete draft EV-1050');
    expect(screen.getByText('Overlay open')).toBeInTheDocument();
  });

  // @spec UI-NAV-DIRTY-014
  it('keeps the sheet open with focus where it was when the user selects Stay', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<OverlayHost kind="Sheet" />, { hash: '#/work' });
    const field = formField(SHEET_FORM.label);
    await user.type(field, 'Duplicate of EV-1049.');
    expect(field).toHaveFocus();

    await user.keyboard('{Escape}');
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Stay'));

    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
    expect(screen.getByText('Overlay open')).toBeInTheDocument();
    await waitFor(() => expect(formField(SHEET_FORM.label)).toHaveFocus());
    expect(formField(SHEET_FORM.label)).toHaveValue('Duplicate of EV-1049.');
  });

  // @spec UI-DS-OVERLAY-006, UI-NAV-DIRTY-010
  it('closes the sheet when the user selects Leave without saving', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<OverlayHost kind="Sheet" />, { hash: '#/work' });
    await user.type(formField(SHEET_FORM.label), 'Duplicate of EV-1049.');

    await user.keyboard('{Escape}');
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));

    await waitFor(() => expect(screen.getByText('Overlay closed')).toBeInTheDocument());
  });

  // @spec UI-DS-OVERLAY-006, UI-NAV-DIRTY-005
  it('closes at once, with no dialog, while the hosted form is clean', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<OverlayHost kind="Dialog" />, { hash: '#/work' });
    formField(SHEET_FORM.label).focus();

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.getByText('Overlay closed')).toBeInTheDocument());
    expect(queryUnsavedChangesDialog()).toBeNull();
  });
});

function SidePanelHost() {
  const [card, setCard] = useState('EV-1050');
  const confirm = useCloseGuard();
  const show = async (next) => {
    if (await confirm([`panel:${card}`])) setCard(next);
  };
  return (
    <aside aria-label="Side panel">
      <p>{`Showing ${card}`}</p>
      <button type="button" onClick={() => show('EV-1051')}>
        Show EV-1051
      </button>
      <RegisteredForm key={card} id={`panel:${card}`} label={`Restore ${card}`} />
    </aside>
  );
}

describe('changing what a side panel shows', () => {
  // @spec UI-NAV-DIRTY-015, UI-NAV-DIRTY-009, UI-NAV-DIRTY-010
  it('asks before the panel content changes while its form is dirty; Stay keeps the content and input, Leave changes it', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<SidePanelHost />, { hash: '#/pipeline' });
    await user.type(formField('Restore EV-1050'), 'Deleted by mistake.');

    await user.click(screen.getByRole('button', { name: 'Show EV-1051' }));
    const dialog = await findUnsavedChangesDialog();
    expect(dialogText(dialog)).toContain('Restore EV-1050');
    expect(screen.getByText('Showing EV-1050')).toBeInTheDocument();

    await user.click(dialogButton(dialog, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
    expect(screen.getByText('Showing EV-1050')).toBeInTheDocument();
    expect(formField('Restore EV-1050')).toHaveValue('Deleted by mistake.');

    await user.click(screen.getByRole('button', { name: 'Show EV-1051' }));
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));
    await waitFor(() => expect(screen.getByText('Showing EV-1051')).toBeInTheDocument());
  });

  // @spec UI-NAV-DIRTY-015
  it('changes the content at once while the panel form is clean', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<SidePanelHost />, { hash: '#/pipeline' });

    await user.click(screen.getByRole('button', { name: 'Show EV-1051' }));

    await waitFor(() => expect(screen.getByText('Showing EV-1051')).toBeInTheDocument());
    expect(queryUnsavedChangesDialog()).toBeNull();
  });
});

describe('a live update to a record a dirty form is editing', () => {
  // @spec UI-NAV-DIRTY-020
  it('holds the record in the cache while the form is dirty, so no newer copy overwrites the input, and releases it once clean', async () => {
    const user = userEvent.setup();
    const cache = { holdRecord: vi.fn(), releaseRecord: vi.fn() };
    const boot = { cache, subscribe: () => () => {}, getSnapshot: () => ({ state: 'ready' }) };
    renderWithRegistry(
      <RegisteredForm id="evaluation:EV-1050" label="EV-1050 draft" recordKey={EDITED_RECORD_PATH} />,
      { hash: EDITED_HASH, boot },
    );
    expect(cache.holdRecord).not.toHaveBeenCalled();

    await user.type(formField('EV-1050 draft'), 'A');
    await waitFor(() => expect(cache.holdRecord).toHaveBeenCalledWith(EDITED_RECORD_PATH));
    expect(formField('EV-1050 draft')).toHaveValue('A');

    await user.type(formField('EV-1050 draft'), '{Backspace}');
    await waitFor(() => expect(cache.releaseRecord).toHaveBeenCalledWith(EDITED_RECORD_PATH));
  });
});

// ---------------------------------------------------------------------------
// App-level rules with the fake evaluation page (vi.mock above)

describe('in the App with a registered form', () => {
  let workspace;

  async function open(options) {
    workspace = await openFormWorkspace(options);
    return workspace;
  }

  afterEach(() => {
    workspace?.live.restore();
    workspace = undefined;
    resetAppGlobals();
  });

  async function expireAndRefresh(session) {
    session.expired = true;
    const refresh = screen.getByRole('button', { name: 'Refresh record' });
    // Focus moves to the button first, as a real click does: the typed field's blur (and the change event
    // user-event sends with it) then happens before React's commit, not inside the dialog's mount focus.
    act(() => refresh.focus());
    await act(async () => {
      fireEvent.click(refresh);
    });
    return screen.findByRole('dialog', {}, FIND);
  }

  describe('the text a form registers', () => {
    // @spec UI-NAV-DIRTY-001
    it('shows the typed values through `text` and copies them, when a signed_out event forces the move', async () => {
      const { stream, user } = await open({ hash: NEW_EVALUATION_HASH });
      await user.type(formField('New evaluation'), 'Agent skipped the identity check.');

      await act(async () => {
        stream.emit('session', { reason: 'signed_out' });
      });

      const continueButton = await screen.findByRole('button', { name: 'Continue' }, FIND);
      const forced = continueButton.closest('[role="dialog"], [role="alertdialog"]');
      expect(forced.textContent).toContain('Agent skipped the identity check.');
      await user.click(within(forced).getByRole('button', { name: 'Copy text' }));
      await expect(navigator.clipboard.readText()).resolves.toBe('Agent skipped the identity check.');
    });
  });

  describe('signing out', () => {
    async function selectSignOut(user) {
      const { popup } = await openUserMenu(user, { name: 'Test QAS' });
      const item = [
        ...within(popup).queryAllByRole('menuitem', { name: /sign out/i }),
        ...within(popup).queryAllByRole('button', { name: /sign out/i }),
      ][0];
      await user.click(item);
    }

    // @spec UI-NAV-DIRTY-016
    it('shows the sign-out warning listing each dirty form, with Stay signed in focused, before any sign-out request', async () => {
      const { fake, user } = await open({ hash: NEW_EVALUATION_HASH });
      await user.type(formField('New evaluation'), 'Agent skipped the identity check.');

      await selectSignOut(user);

      const warning = await findSignOutWarning();
      expect(dialogText(warning)).toContain('Sign out without saving? These forms have unsaved changes:');
      expect(dialogText(warning)).toContain('New evaluation');
      await waitFor(() => expect(dialogButton(warning, 'Stay signed in')).toHaveFocus());
      expect(dialogButton(warning, 'Sign out and discard')).toBeEnabled();
      await quiet();
      expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(0);
    });

    // @spec UI-NAV-DIRTY-024
    it('cancels the sign-out and keeps every input when the user selects Stay signed in', async () => {
      const { fake, user } = await open({ hash: NEW_EVALUATION_HASH });
      await user.type(formField('New evaluation'), 'Agent skipped the identity check.');
      await selectSignOut(user);

      await user.click(dialogButton(await findSignOutWarning(), 'Stay signed in'));

      await quiet();
      expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(0);
      expect(formField('New evaluation')).toHaveValue('Agent skipped the identity check.');
      expect(window.location.hash).toBe(NEW_EVALUATION_HASH);
      expect(screen.getByRole('heading', { level: 1, name: 'New evaluation' })).toBeVisible();
    });

    // @spec UI-NAV-DIRTY-024
    it('discards the input and continues the sign-out when the user selects Sign out and discard', async () => {
      const { fake, user } = await open({ hash: NEW_EVALUATION_HASH });
      await user.type(formField('New evaluation'), 'Agent skipped the identity check.');
      await selectSignOut(user);

      await user.click(dialogButton(await findSignOutWarning(), 'Sign out and discard'));

      await waitFor(() => expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1), FIND);
      expect(await screen.findByLabelText('Work email', { selector: 'input' }, FIND)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain('Agent skipped the identity check.');
    });
  });

  describe('refresh or tab close', () => {
    // @spec UI-NAV-DIRTY-018
    it('does not block beforeunload while no registered form is dirty', async () => {
      await open({ hash: NEW_EVALUATION_HASH });
      expect(beforeUnloadBlocked()).toBe(false);
    });

    // @spec UI-NAV-DIRTY-017, UI-NAV-DIRTY-018
    it('blocks beforeunload with preventDefault while a form is dirty, and stops once it is clean again', async () => {
      const { user } = await open({ hash: NEW_EVALUATION_HASH });
      await user.type(formField('New evaluation'), 'Q');
      await waitFor(() => expect(beforeUnloadBlocked()).toBe(true));

      await user.type(formField('New evaluation'), '{Backspace}');
      await waitFor(() => expect(beforeUnloadBlocked()).toBe(false));
    });

    // Both Reload paths (the confirmed new-version Reload and the UserSwitched Reload) discard every
    // registered form before reloading; a form still mounted and dirty then no longer holds the
    // reload's beforeunload (shell design Decisions row "Dirty forms at the UserSwitched Reload").
    // @spec UI-NAV-DIRTY-017
    it('stops blocking beforeunload for a mounted dirty form once every registered form is discarded', async () => {
      function DiscardAll() {
        const registry = useUnsavedChangesRegistry();
        return (
          <button type="button" onClick={() => registry.discardAll()}>
            Discard all
          </button>
        );
      }
      renderWithRegistry(
        <>
          <RegisteredForm id="outside-page" label="Outside the page" />
          <DiscardAll />
        </>,
      );
      const user = userEvent.setup();
      await user.type(formField('Outside the page'), 'Agent skipped the identity check.');
      expect(beforeUnloadBlocked()).toBe(true);

      await user.click(screen.getByRole('button', { name: 'Discard all' }));
      expect(formField('Outside the page')).toHaveValue('Agent skipped the identity check.');
      expect(beforeUnloadBlocked()).toBe(false);
    });
  });

  describe('Reload in the new-version banner', () => {
    const NEW_VERSION = 'A new version of Groundline is available';

    async function clickReload(user) {
      await screen.findByText(NEW_VERSION, { exact: false }, FIND);
      await user.click(screen.getByRole('button', { name: 'Reload' }));
    }

    // @spec UI-NAV-SYSTEM-005, UI-NAV-DIRTY-009
    it('runs the unsaved-changes guard first; Stay keeps the page, the input and the beforeunload prompt', async () => {
      const { user } = await open({ hash: NEW_EVALUATION_HASH, appVersion: '0.0.0-next' });
      await user.type(formField('New evaluation'), 'Agent skipped the identity check.');

      await clickReload(user);
      const dialog = await findUnsavedChangesDialog();
      expect(dialogText(dialog)).toContain('New evaluation');

      await user.click(dialogButton(dialog, 'Stay'));
      await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
      expect(formField('New evaluation')).toHaveValue('Agent skipped the identity check.');
      expect(beforeUnloadBlocked()).toBe(true);
      expect(reloadSeam.calls).toEqual([]);
    });

    // @spec UI-NAV-SYSTEM-005, UI-NAV-DIRTY-017
    it('reloads without the browser prompt once the user confirmed Leave without saving', async () => {
      const { user } = await open({ hash: NEW_EVALUATION_HASH, appVersion: '0.0.0-next' });
      await user.type(formField('New evaluation'), 'Agent skipped the identity check.');

      await clickReload(user);
      await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));

      await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
      expect(beforeUnloadBlocked()).toBe(false);
      // The page reloaded once, after the confirmed form was discarded: the reload's own beforeunload is not held.
      expect(reloadSeam.calls).toEqual([{ beforeunloadPrevented: false }]);
    });

    // @spec UI-NAV-SYSTEM-005, UI-NAV-DIRTY-005
    it('shows no dialog when no form is dirty', async () => {
      const { user } = await open({ hash: NEW_EVALUATION_HASH, appVersion: '0.0.0-next' });
      await clickReload(user);
      await quiet();
      expect(queryUnsavedChangesDialog()).toBeNull();
      expect(reloadSeam.calls).toEqual([{ beforeunloadPrevented: false }]);
    });
  });

  describe('a live update to the record a dirty form edits', () => {
    // @spec UI-NAV-DIRTY-020, DATA-LIVE-025
    it('keeps the typed input and the cached copy, and marks the newer version changedRemotely', async () => {
      const { fake, session, stream, user } = await open({ hash: EDITED_HASH });
      await waitFor(() => expect(screen.getByTestId('cached-version')).toHaveTextContent('3'), FIND);
      await user.type(formField('EV-1050 draft'), 'Agent skipped the identity check.');
      const readsBefore = fake.requestsTo('GET', EDITED_RECORD_PATH).length;
      session.recordGate = reply(200, editedRecord(4));

      const change = changeEvent(43, [{ collection: 'evaluations', id: 'EV-1050', version: 4, op: 'updated' }]);
      await act(async () => stream.emit('change', change.payload, { id: change.id }));

      await waitFor(() => expect(fake.requestsTo('GET', EDITED_RECORD_PATH).length).toBeGreaterThan(readsBefore), FIND);
      await waitFor(() => expect(screen.getByTestId('changed-remotely')).toHaveTextContent('4'), FIND);
      expect(screen.getByTestId('cached-version')).toHaveTextContent('3');
      expect(formField('EV-1050 draft')).toHaveValue('Agent skipped the identity check.');
      expect(queryUnsavedChangesDialog()).toBeNull();
    });
  });

  describe('session expiry and re-authentication with a dirty form', () => {
    // @spec UI-NAV-DIRTY-019
    it('shows no unsaved-changes prompt when the session expires and keeps the form state under the re-authentication dialog', async () => {
      const { session, user } = await open({ hash: EDITED_HASH });
      await user.type(formField('EV-1050 draft'), 'Agent skipped the identity check.');

      const dialog = await expireAndRefresh(session);

      expect(within(dialog).getByLabelText('Password', { selector: 'input' })).toBeInTheDocument();
      expect(queryUnsavedChangesDialog()).toBeNull();
      expect(formField('EV-1050 draft')).toHaveValue('Agent skipped the identity check.');
      expect(window.location.hash).toBe(EDITED_HASH);
    });

    // @spec DATA-LOAD-009, DATA-LOAD-010, IAM-CLIENT-019
    it('as the same user keeps the input, re-fetches the record open for editing, and stays out of Ready until that re-fetch completes', async () => {
      const { fake, session, user } = await open({ hash: EDITED_HASH });
      await user.type(formField('EV-1050 draft'), 'Agent skipped the identity check.');
      const dialog = await expireAndRefresh(session);
      const readsBefore = fake.requestsTo('GET', EDITED_RECORD_PATH).length;
      const gate = deferred();
      session.recordGate = gate;

      await user.type(within(dialog).getByLabelText('Password', { selector: 'input' }), `${PASSWORD}{Enter}`);

      await waitFor(() => expect(fake.requestsTo('GET', EDITED_RECORD_PATH).length).toBeGreaterThan(readsBefore), FIND);
      await quiet();
      // Revalidating: submit stays disabled (the session is not Ready) until the record is back.
      expect(screen.getByText('Checking your access', { exact: false })).toBeInTheDocument();
      expect(screen.getByTestId('session-state')).toHaveTextContent('revalidating');
      expect(formField('EV-1050 draft')).toHaveValue('Agent skipped the identity check.');

      gate.release(reply(200, editedRecord(4)));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
      expect(screen.getByTestId('session-state')).toHaveTextContent('ready');
      expect(formField('EV-1050 draft')).toHaveValue('Agent skipped the identity check.');
      expect(window.location.hash).toBe(EDITED_HASH);
    });
  });
});
