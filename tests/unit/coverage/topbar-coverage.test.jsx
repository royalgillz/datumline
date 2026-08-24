// The app shell top bar's indicators and "+ New evaluation" (UI-NAV, App
// shell). The real AppShell is rendered inside the app's SessionProvider and
// HashRouterProvider, not on the shell preview, because the design keeps the
// save-status and live-status indicators and the bell out of the preview.
//
// The unsaved-changes guard is reached through its documented registry hook,
// useUnsavedChanges({ id, label, isDirty, save?, text }) (UI-NAV design,
// Unsaved-Changes Guard). The design names no module for it, so the test
// looks for the export across the shell, app and primitive modules.
import { beforeEach, describe, expect, it } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppShell } from '@/shell/AppShell.jsx';
import { useRouter } from '@/shell/router.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { renderInApp } from '../helpers/routing.jsx';
import { renderWithRegistry } from '../helpers/registered-form.jsx';

const MODULES = import.meta.glob(
  ['/src/shell/**/*.{js,jsx}', '/src/app/**/*.{js,jsx}', '/src/ui/*.{js,jsx}', '!/src/app/main.jsx'],
  { eager: true },
);

/** The documented registry hook, wherever a slice exports it, or undefined. */
function findUseUnsavedChanges() {
  for (const mod of Object.values(MODULES)) {
    if (typeof mod?.useUnsavedChanges === 'function') return mod.useUnsavedChanges;
  }
  return undefined;
}

let router;

function Capture() {
  router = useRouter();
  return null;
}

function Page({ children }) {
  return (
    <>
      <Capture />
      <h1>My Work</h1>
      {children}
    </>
  );
}

/** The shell at `hash`; `withRegistry` adds the app's unsaved-changes registry outside the router, with `boot` when given. */
function renderShellAt(role, hash, children = null, { withRegistry = false, boot = null } = {}) {
  setViewportWidth(1280);
  const user = userEvent.setup();
  const ui = (
    <AppShell>
      <Page>{children}</Page>
    </AppShell>
  );
  const view = withRegistry || boot ? renderWithRegistry(ui, { role, hash, boot }) : renderInApp(ui, { role, hash });
  return { user, ...view };
}

/** A booted Ready snapshot with DATA's saveStatus and liveStatus, as the top bar reads it through useShellBoot. */
function readyBoot() {
  const snapshot = Object.freeze({
    state: 'ready',
    bootstrap: null,
    saveStatus: Object.freeze({ state: 'idle', lastSavedAtIso: null, intents: Object.freeze({}) }),
    liveStatus: Object.freeze({ state: 'live', lastConfirmedAtIso: null, storeEpoch: null, storeRev: null, serverOffsetMs: 0 }),
  });
  return { subscribe: () => () => {}, getSnapshot: () => snapshot };
}

beforeEach(() => {
  resetBrowserState();
  router = undefined;
});

describe('top bar indicators', () => {
  // @spec UI-NAV-SHELL-006
  it('shows the save-status indicator, the live-status indicator, the notification bell and the user menu', () => {
    renderShellAt('qa_lead', '#/work', null, { boot: readyBoot() });
    const bar = screen.getByRole('banner');
    expect(within(bar).getByRole('button', { name: /Test QA Lead|user menu|account menu/i })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /^Notifications/ })).toBeInTheDocument();
    expect(
      within(bar).getByText(/^(All changes saved|Saving|Saved\b|Not saved|Needs review)/),
      'save-status indicator',
    ).toBeInTheDocument();
    expect(within(bar).getByText(/^(Live|Reconnecting|Checking every minute)$/), 'live-status indicator').toBeInTheDocument();
  });
});

describe('+ New evaluation', () => {
  // @spec UI-NAV-SHELL-022
  it('navigates to #/evaluations/new when no form is dirty', async () => {
    const { user } = renderShellAt('qas', '#/work');
    const bar = screen.getByRole('banner');
    await user.click(within(bar).getByRole('link', { name: /New evaluation/i }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/new'));
    expect(router.location.path).toBe('#/evaluations/new');
    expect(screen.queryByText(/Leave without saving\?/)).toBeNull();
  });

  // @spec UI-NAV-SHELL-022
  it('goes through the unsaved-changes guard: a dirty form holds the move behind the dialog', async () => {
    const useUnsavedChanges = findUseUnsavedChanges();
    expect(
      useUnsavedChanges,
      'no module exports useUnsavedChanges (UI-NAV design, Unsaved-Changes Guard)',
    ).toBeTypeOf('function');

    function DirtyForm() {
      useUnsavedChanges({ id: 'test-rework', label: 'EV-1040 rework', isDirty: true, text: () => 'Typed test text' });
      return null;
    }

    const { user } = renderShellAt('qas', '#/work', <DirtyForm />, { withRegistry: true });
    const bar = screen.getByRole('banner');
    await act(async () => {
      await user.click(within(bar).getByRole('link', { name: /New evaluation/i }));
    });
    const dialog = await screen.findByRole('dialog', { name: /Leave without saving\?/ });
    expect(within(dialog).getByText(/EV-1040 rework/)).toBeInTheDocument();
    expect(window.location.hash).toBe('#/work');

    await user.click(within(dialog).getByRole('button', { name: /Leave without saving/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/new'));
  });
});
