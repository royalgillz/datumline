// "Switch theme" in the command palette (UI-DS, Theme selection): while the
// dark-theme gate is open, the palette offers it, and the chosen theme is
// applied and stored exactly as the user-menu choice does (data-theme on
// <html>, datumline:theme in localStorage).
//
// The palette needs the booted app (shell-and-navigation design, Module Map:
// the shell preview shows no palette), so the real App renders signed in
// against the fake API and Ctrl+K opens the palette (UI-NAV-PALETTE-001).
// The gate is opened the way the user-menu tests open it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { createBroadcastHub, createFakeApi, reply, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createLockRegistry, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { resetBrowserState } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const gate = vi.hoisted(() => ({ value: 'closed' }));

vi.mock('@/ui/theme.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getThemeGate: () => gate.value,
    get DARK_THEME_ENABLED() {
      return gate.value === 'open';
    },
  };
});

function setGate(value) {
  gate.value = value;
  document.documentElement.setAttribute('data-dark-theme-gate', value);
}

let globals;

beforeEach(() => {
  resetBrowserState();
  setGate('closed');
});

afterEach(() => {
  globals?.restore();
  globals = undefined;
  resetAppGlobals();
});

/** Render the App signed in as a fictional user of `role` and wait for My Work. */
async function renderSignedIn(role) {
  globals = installLiveGlobals({ locks: createLockRegistry().managerFor('page') });
  const authMe = {
    data: {
      user: {
        id: userId(1),
        name: 'Test User',
        email: `${role}@test.local`,
        role,
        programCodes: role === 'administrator' ? [] : ['HAVEN'],
        capabilities: [...capabilitiesFor(role)],
      },
      session: { ...SESSION_INFO },
    },
  };
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  const fake = createFakeApi();
  scriptSignedInFlow(fake, { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', '/api/work-items/queries/myWork', reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash: '#/work', hub: createBroadcastHub() });
  await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
  return { user: userEvent.setup() };
}

/** Open the palette with Ctrl+K and pick "Switch theme", then the named theme. */
async function switchThemeFromPalette(user, themeName) {
  await user.keyboard('{Control>}k{/Control}');
  const switchTheme = await screen.findByRole('option', { name: /Switch theme/i }, { timeout: 3000 });
  await user.click(switchTheme);
  const choice = await waitFor(
    () => {
      const found = ['option', 'menuitemradio', 'radio']
        .flatMap((role) => screen.queryAllByRole(role, { name: new RegExp(`^${themeName}\\b`) }))
        .at(0);
      if (!found) throw new Error(`No "${themeName}" theme choice after Switch theme`);
      return found;
    },
    { timeout: 3000 },
  );
  await user.click(choice);
}

describe('command palette theme switch', () => {
  // @spec UI-DS-THEME-018
  it('applies and stores Dark while the gate is open, as the user menu does', async () => {
    setGate('open');
    const { user } = await renderSignedIn('qa_lead');
    await switchThemeFromPalette(user, 'Dark');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'dark'));
    expect(window.localStorage.getItem('datumline:theme')).toBe('dark');
  });

  // @spec UI-DS-THEME-018
  it('applies and stores Light, then System, while the gate is open', async () => {
    setGate('open');
    window.localStorage.setItem('datumline:theme', 'dark');
    const { user } = await renderSignedIn('administrator');
    await switchThemeFromPalette(user, 'Light');
    await waitFor(() => expect(window.localStorage.getItem('datumline:theme')).toBe('light'));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');

    await switchThemeFromPalette(user, 'System');
    await waitFor(() => expect(window.localStorage.getItem('datumline:theme')).toBe('system'));
    // matchMedia in these tests reports no dark preference, so System resolves to light.
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });
});
