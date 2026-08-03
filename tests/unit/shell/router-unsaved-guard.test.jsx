// The unsaved-changes guard in the router, src/shell/router.jsx, with the
// guard order of src/shell/guards.js and the form-instance keying of
// src/shell/RoutedPage.jsx (sub-slice 4a, area A7): holding a non-forced
// navigation while a registered form is dirty, Stay and Leave without saving,
// Back and Forward restored with replaceState and replayed after Leave,
// same-form transitions that skip the guard and keep the page mounted
// (navigate(to, { replace: true, sameForm: true }), decision G62), the top
// bar's "+ New evaluation" through the guard (a same-hash no-op on a dirty
// new evaluation, decision G66), and a revoked record while a form is dirty.
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below resolve from there.
//
// Expected behavior comes from the shell-and-navigation design (Guards, in
// order; Same-form transitions; Unsaved-Changes Guard: the trigger table and
// Record no longer visible) and decisions G58, G62 and G66 in
// docs/research/slice4/decisions-4.md. The registry contract is written at the
// top of tests/unit/helpers/registered-form.jsx. guardRoute takes two more
// inputs in slice 4: `dirty` (any registered form is dirty) answering
// 'unsaved_changes' after the other guards pass, and `sameForm` skipping the
// record and unsaved-changes guards.
//
// Partial in slice 4: UI-NAV-GUARD-008. This file checks the shell half (the
// user stays on the route with the typed text on screen and no forced move);
// the message in place of the record column and the panel's PreservedText
// block are the evaluation page's, cited by its 4b tests.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '@/domain/capabilities.js';
import { guardRoute } from '@/shell/guards.js';
import { PAGE_COMPONENTS, RoutedPage } from '@/shell/RoutedPage.jsx';
import { Link, useRouter } from '@/shell/router.jsx';
import { matchRoute } from '@/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  dialogButton,
  EDITED_HASH,
  FakeEvaluationPage,
  FIND,
  findUnsavedChangesDialog,
  formField,
  NEW_EVALUATION_HASH,
  openFormWorkspace,
  pageMounts,
  queryUnsavedChangesDialog,
  quiet,
  RegisteredForm,
  renderWithRegistry,
  resetRegisteredForms,
} from '../helpers/registered-form.jsx';
import { resetAppGlobals } from '../../helpers/server/signin-app-harness.js';
import { changeEvent } from '../../helpers/ui/fake-event-source.js';

const pageMock0 = vi.hoisted(() => async () => {
  const { FakeEvaluationPage: Page } = await import('../helpers/registered-form.jsx');
  return { EvaluationPage: Page };
});
vi.mock('@/evaluation/EvaluationPage.jsx', pageMock0);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the page and the App share one registry and session.
beforeEach(() => {
  vi.doMock('@/evaluation/EvaluationPage.jsx', pageMock0);
});

const FORM = Object.freeze({ id: 'rework:EV-1040', label: 'EV-1040 rework', initialValue: '' });
const TYPED = 'Hold was long.';
const QAS = [...capabilitiesFor('qas')];
const LEAD = [...capabilitiesFor('qa_lead')];

let router;

function Capture() {
  router = useRouter();
  return null;
}

function Workspace() {
  return (
    <>
      <Capture />
      <Link to="#/pipeline">Pipeline</Link>
      <RegisteredForm {...FORM} />
    </>
  );
}

function currentHash() {
  return window.location.hash;
}

async function goBack() {
  await act(async () => {
    window.history.back();
  });
}

async function goForward() {
  await act(async () => {
    window.history.forward();
  });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  router = undefined;
});

afterEach(() => {
  resetRegisteredForms();
  vi.restoreAllMocks();
});

describe('a non-forced in-app navigation', () => {
  // @spec UI-NAV-DIRTY-005
  it('navigates without the dialog while no registered form is dirty', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace />, { hash: '#/work' });

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));

    await waitFor(() => expect(currentHash()).toBe('#/pipeline'));
    expect(router.location.hash).toBe('#/pipeline');
    expect(queryUnsavedChangesDialog()).toBeNull();
  });

  // @spec UI-NAV-DIRTY-004
  it.each([
    ['a link click', async (user) => user.click(screen.getByRole('link', { name: 'Pipeline' }))],
    ['navigate (palette, breadcrumb, notification)', async () => act(async () => router.navigate('#/pipeline'))],
  ])('holds the navigation and shows the dialog while a form is dirty, by %s', async (_how, start) => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace />, { hash: '#/work' });
    await user.type(formField(FORM.label), TYPED);
    const pushState = vi.spyOn(window.history, 'pushState');

    await start(user);

    const dialog = await findUnsavedChangesDialog();
    expect(dialog.textContent).toContain('EV-1040 rework');
    expect(currentHash()).toBe('#/work');
    expect(router.location.hash).toBe('#/work');
    expect(pushState).not.toHaveBeenCalled();
  });

  // @spec UI-NAV-DIRTY-009
  it('cancels the held navigation and keeps the input when the user selects Stay', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace />, { hash: '#/work' });
    await user.type(formField(FORM.label), TYPED);
    const historyBefore = window.history.length;

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Stay'));

    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
    await quiet(100);
    expect(currentHash()).toBe('#/work');
    expect(window.history.length).toBe(historyBefore);
    expect(formField(FORM.label)).toHaveValue(TYPED);
  });

  // @spec UI-NAV-DIRTY-010
  it('completes the held navigation when the user selects Leave without saving', async () => {
    const user = userEvent.setup();
    renderWithRegistry(<Workspace />, { hash: '#/work' });
    await user.type(formField(FORM.label), TYPED);
    const historyBefore = window.history.length;

    await user.click(screen.getByRole('link', { name: 'Pipeline' }));
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));

    await waitFor(() => expect(currentHash()).toBe('#/pipeline'));
    expect(router.location.hash).toBe('#/pipeline');
    expect(window.history.length).toBe(historyBefore + 1);
    expect(queryUnsavedChangesDialog()).toBeNull();
  });
});

describe('Back and Forward while a form is dirty', () => {
  /** #/work, then #/evaluations, then #/pipeline, all clean; the tab stays on `at`. */
  async function threeEntries(at) {
    renderWithRegistry(<Workspace />, { hash: '#/work' });
    await act(async () => router.navigate('#/evaluations'));
    await act(async () => router.navigate('#/pipeline'));
    if (at === '#/evaluations') {
      await goBack();
      await waitFor(() => expect(router.location.hash).toBe('#/evaluations'));
    }
  }

  // @spec UI-NAV-DIRTY-011
  it('restores the previous hash with replaceState and shows the dialog on Back', async () => {
    const user = userEvent.setup();
    await threeEntries('#/pipeline');
    await user.type(formField(FORM.label), TYPED);
    const replaceState = vi.spyOn(window.history, 'replaceState');

    await goBack();

    await findUnsavedChangesDialog();
    await waitFor(() => expect(currentHash()).toBe('#/pipeline'));
    expect(router.location.hash).toBe('#/pipeline');
    expect(replaceState.mock.calls.some(([, , url]) => String(url).endsWith('#/pipeline'))).toBe(true);
    expect(formField(FORM.label)).toHaveValue(TYPED);
  });

  // @spec UI-NAV-DIRTY-011, UI-NAV-DIRTY-012
  it('replays the Back navigation when the user selects Leave without saving', async () => {
    const user = userEvent.setup();
    await threeEntries('#/pipeline');
    await user.type(formField(FORM.label), TYPED);

    await goBack();
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));

    await waitFor(() => expect(currentHash()).toBe('#/evaluations'));
    expect(router.location.hash).toBe('#/evaluations');
  });

  // @spec UI-NAV-DIRTY-011, UI-NAV-DIRTY-012
  it('restores on Forward the same way and replays it after Leave without saving', async () => {
    const user = userEvent.setup();
    await threeEntries('#/evaluations');
    await user.type(formField(FORM.label), TYPED);

    await goForward();
    await findUnsavedChangesDialog();
    await waitFor(() => expect(currentHash()).toBe('#/evaluations'));
    expect(router.location.hash).toBe('#/evaluations');

    await user.click(dialogButton(queryUnsavedChangesDialog(), 'Leave without saving'));
    await waitFor(() => expect(currentHash()).toBe('#/pipeline'));
    expect(router.location.hash).toBe('#/pipeline');
  });

  // @spec UI-NAV-DIRTY-011, UI-NAV-DIRTY-009
  it('stays on the restored hash with the input kept when the user selects Stay', async () => {
    const user = userEvent.setup();
    await threeEntries('#/pipeline');
    await user.type(formField(FORM.label), TYPED);

    await goBack();
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Stay'));

    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
    await quiet(100);
    expect(currentHash()).toBe('#/pipeline');
    expect(router.location.hash).toBe('#/pipeline');
    expect(formField(FORM.label)).toHaveValue(TYPED);
  });
});

function renderEvaluationRoute(hash, role = 'qas') {
  return renderWithRegistry(
    <>
      <Capture />
      <RoutedPage />
    </>,
    { hash, role },
  );
}

const NOT_PERMITTED = 'This page is not available for your role';

describe('same-form transitions', () => {

  // @spec UI-NAV-GUARD-009, UI-NAV-GUARD-011
  it('registers both evaluation routes to the same page component, so a same-form replace keeps the instance', () => {
    expect(PAGE_COMPONENTS['evaluations.new']).toBe(FakeEvaluationPage);
    expect(PAGE_COMPONENTS.evaluation).toBe(FakeEvaluationPage);
  });

  // @spec UI-NAV-GUARD-009
  it('adds and removes step in-app and by Back without the guard and without remounting the page', async () => {
    const user = userEvent.setup();
    renderEvaluationRoute(NEW_EVALUATION_HASH);
    await screen.findByRole('heading', { level: 1, name: 'New evaluation' });
    await user.type(formField('New evaluation'), TYPED);
    const mounts = pageMounts();

    await act(async () => router.navigate(`${NEW_EVALUATION_HASH}?step=review`));
    await quiet(100);
    expect(currentHash()).toBe(`${NEW_EVALUATION_HASH}?step=review`);
    expect(queryUnsavedChangesDialog()).toBeNull();

    await act(async () => router.navigate(NEW_EVALUATION_HASH));
    await quiet(100);
    expect(currentHash()).toBe(NEW_EVALUATION_HASH);
    expect(queryUnsavedChangesDialog()).toBeNull();

    await goBack();
    await waitFor(() => expect(currentHash()).toBe(`${NEW_EVALUATION_HASH}?step=review`));
    await quiet(100);
    expect(router.location.hash).toBe(`${NEW_EVALUATION_HASH}?step=review`);
    expect(queryUnsavedChangesDialog()).toBeNull();

    expect(pageMounts()).toBe(mounts);
    expect(formField('New evaluation')).toHaveValue(TYPED);
  });

  // @spec UI-NAV-GUARD-009, UI-NAV-GUARD-010, UI-NAV-GUARD-011
  it('replaces #/evaluations/new with the created evaluation through navigate(to, { replace: true, sameForm: true }) without the guard, a history entry or a remount', async () => {
    const user = userEvent.setup();
    renderEvaluationRoute(NEW_EVALUATION_HASH);
    await screen.findByRole('heading', { level: 1, name: 'New evaluation' });
    await user.type(formField('New evaluation'), TYPED);
    const mounts = pageMounts();
    const historyBefore = window.history.length;

    await act(async () => router.navigate(EDITED_HASH, { replace: true, sameForm: true }));
    await quiet(100);

    expect(currentHash()).toBe(EDITED_HASH);
    expect(router.location.hash).toBe(EDITED_HASH);
    expect(window.history.length).toBe(historyBefore);
    expect(queryUnsavedChangesDialog()).toBeNull();
    expect(pageMounts()).toBe(mounts);
    expect(formField('New evaluation')).toHaveValue(TYPED);
  });

  // @spec UI-NAV-GUARD-009, UI-NAV-GUARD-011, UI-NAV-DIRTY-004
  it('still runs the guard for a move between different forms on the same page component', async () => {
    const user = userEvent.setup();
    renderEvaluationRoute(NEW_EVALUATION_HASH);
    await screen.findByRole('heading', { level: 1, name: 'New evaluation' });
    await user.type(formField('New evaluation'), TYPED);

    await act(async () => router.navigate(EDITED_HASH));

    const dialog = await findUnsavedChangesDialog();
    expect(dialog.textContent).toContain('New evaluation');
    expect(currentHash()).toBe(NEW_EVALUATION_HASH);
  });

  // @spec UI-NAV-GUARD-011
  it('mounts a fresh page with an empty form on a clean move to another evaluation route path', async () => {
    renderEvaluationRoute(NEW_EVALUATION_HASH);
    await screen.findByRole('heading', { level: 1, name: 'New evaluation' });
    const mounts = pageMounts();

    await act(async () => router.navigate(EDITED_HASH));

    expect(await screen.findByRole('heading', { level: 1, name: 'EV-1050' })).toBeInTheDocument();
    expect(queryUnsavedChangesDialog()).toBeNull();
    expect(pageMounts()).toBe(mounts + 1);
    expect(formField('EV-1050 draft')).toHaveValue('');

    await act(async () => router.navigate('#/evaluations/EV-1051'));
    expect(await screen.findByRole('heading', { level: 1, name: 'EV-1051' })).toBeInTheDocument();
    expect(pageMounts()).toBe(mounts + 2);
    expect(formField('EV-1051 draft')).toHaveValue('');
  });

  // @spec UI-NAV-GUARD-011, UI-NAV-DIRTY-004
  it('mounts a fresh page after Leave without saving on a dirty move between two evaluations', async () => {
    const user = userEvent.setup();
    renderEvaluationRoute(EDITED_HASH);
    await screen.findByRole('heading', { level: 1, name: 'EV-1050' });
    await user.type(formField('EV-1050 draft'), TYPED);
    const mounts = pageMounts();

    await act(async () => router.navigate('#/evaluations/EV-1051'));
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));

    expect(await screen.findByRole('heading', { level: 1, name: 'EV-1051' })).toBeInTheDocument();
    expect(pageMounts()).toBe(mounts + 1);
    expect(formField('EV-1051 draft')).toHaveValue('');
  });

  // @spec UI-NAV-GUARD-010
  it('still runs the capability guard on a sameForm replace, while skipping the unsaved-changes guard', async () => {
    const user = userEvent.setup();
    renderEvaluationRoute(EDITED_HASH, 'qa_lead');
    await screen.findByRole('heading', { level: 1, name: 'EV-1050' });
    await user.type(formField('EV-1050 draft'), TYPED);
    const historyBefore = window.history.length;

    await act(async () => router.navigate(NEW_EVALUATION_HASH, { replace: true, sameForm: true }));
    await quiet(100);

    expect(currentHash()).toBe(NEW_EVALUATION_HASH);
    expect(window.history.length).toBe(historyBefore);
    expect(queryUnsavedChangesDialog()).toBeNull();
    expect(await screen.findByText(NOT_PERMITTED, { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'EV-1050 draft' })).toBeNull();
  });
});

describe('guard order', () => {
  // @spec UI-NAV-GUARD-001
  it('runs the destination guards in order: session, capability, record', () => {
    const EDIT = matchRoute(EDITED_HASH);
    expect(guardRoute({ signedIn: false, match: EDIT, capabilities: QAS, recordUnavailable: true })).toBe('sign_in');
    expect(guardRoute({ signedIn: true, match: matchRoute(NEW_EVALUATION_HASH), capabilities: LEAD, recordUnavailable: true })).toBe('forbidden');
    expect(guardRoute({ signedIn: true, match: EDIT, capabilities: QAS, recordUnavailable: true })).toBe('record_unavailable');
    expect(guardRoute({ signedIn: true, match: EDIT, capabilities: QAS })).toBe('allowed');
  });

  // Leaving is asked first, then the destination's guards run (shell design, Guards, in order; Decisions row "Leaving before the destination").
  // @spec UI-NAV-GUARD-001
  it('asks about leaving a dirty form before the destination capability guard, and shows the not-permitted page only after Leave', async () => {
    const user = userEvent.setup();
    renderEvaluationRoute(EDITED_HASH);
    await screen.findByRole('heading', { level: 1, name: 'EV-1050' });
    await user.type(formField('EV-1050 draft'), TYPED);

    await act(async () => router.navigate('#/audit'));

    const dialog = await findUnsavedChangesDialog();
    expect(dialog.textContent).toContain('EV-1050 draft');
    expect(currentHash()).toBe(EDITED_HASH);
    expect(screen.queryByText(NOT_PERMITTED, { exact: false })).toBeNull();

    await user.click(dialogButton(dialog, 'Leave without saving'));
    await waitFor(() => expect(currentHash()).toBe('#/audit'));
    expect(await screen.findByText(NOT_PERMITTED, { exact: false })).toBeInTheDocument();
  });
});

describe('in the App with the fake evaluation page', () => {
  let workspace;

  afterEach(() => {
    workspace?.live.restore();
    workspace = undefined;
    resetAppGlobals();
  });

  function newEvaluationLink() {
    return screen.getByRole('link', { name: 'New evaluation' });
  }

  // @spec UI-NAV-SHELL-022
  it('"+ New evaluation" navigates to #/evaluations/new through the guard while a form is dirty', async () => {
    workspace = await openFormWorkspace({ hash: EDITED_HASH });
    const { user } = workspace;
    await user.type(formField('EV-1050 draft'), TYPED);

    await user.click(newEvaluationLink());
    const dialog = await findUnsavedChangesDialog();
    expect(dialog.textContent).toContain('EV-1050 draft');
    expect(currentHash()).toBe(EDITED_HASH);

    await user.click(dialogButton(dialog, 'Leave without saving'));
    await waitFor(() => expect(currentHash()).toBe(NEW_EVALUATION_HASH));
    expect(await screen.findByRole('heading', { level: 1, name: 'New evaluation' }, FIND)).toBeInTheDocument();
  });

  // @spec UI-NAV-SHELL-022
  it('"+ New evaluation" navigates at once while no form is dirty', async () => {
    workspace = await openFormWorkspace({ hash: EDITED_HASH });

    await workspace.user.click(newEvaluationLink());

    await waitFor(() => expect(currentHash()).toBe(NEW_EVALUATION_HASH));
    expect(queryUnsavedChangesDialog()).toBeNull();
  });

  // @spec UI-NAV-SHELL-022
  it('"+ New evaluation" on a dirty #/evaluations/new does nothing: no dialog, no new entry, the input kept', async () => {
    workspace = await openFormWorkspace({ hash: NEW_EVALUATION_HASH });
    const { user } = workspace;
    await user.type(formField('New evaluation'), TYPED);
    const mounts = pageMounts();
    const historyBefore = window.history.length;

    await user.click(newEvaluationLink());
    await quiet();

    expect(queryUnsavedChangesDialog()).toBeNull();
    expect(currentHash()).toBe(NEW_EVALUATION_HASH);
    expect(window.history.length).toBe(historyBefore);
    expect(pageMounts()).toBe(mounts);
    expect(formField('New evaluation')).toHaveValue(TYPED);
  });

  // @spec UI-NAV-GUARD-008
  it('keeps the user on the route with the typed text on screen when the open record is revoked while its form is dirty', async () => {
    workspace = await openFormWorkspace({ hash: EDITED_HASH });
    const { stream, user } = workspace;
    await user.type(formField('EV-1050 draft'), TYPED);
    const historyBefore = window.history.length;

    const revoked = changeEvent(43, [{ collection: 'evaluations', id: 'EV-1050', version: 4, op: 'revoked' }]);
    await act(async () => {
      stream.emit('change', revoked.payload, { id: revoked.id });
    });
    await quiet(500);

    expect(currentHash()).toBe(EDITED_HASH);
    expect(window.history.length).toBe(historyBefore);
    expect(formField('EV-1050 draft')).toHaveValue(TYPED);
    expect(formField('EV-1050 draft')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(queryUnsavedChangesDialog()).toBeNull();
  });
});
