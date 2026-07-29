// The app shell user menu (UI-NAV App Shell, Shell Preview; UI-DS Theme
// selection, Brand, Accessibility), rendered by the real App on the
// development-only shell preview. The dark-theme gate is read through
// getThemeGate, mocked here to open or to closed per test; the matching
// data-dark-theme-gate attribute is set on <html> as the HTML transform would.
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionProvider } from '@/app/session.jsx';
import { UserMenu } from '@/shell/UserMenu.jsx';
import { APP_VERSION } from '@/ui/brand.js';
import { ROLE_LABELS, label } from '@/ui/labels.js';
import {
  escapeRegExp,
  fixtureUserFor,
  getThemeOption,
  openUserMenu,
  queryThemeOptions,
  renderShell,
  resetBrowserState,
} from '../helpers/shell.jsx';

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

beforeEach(() => {
  resetBrowserState();
  setGate('closed');
});

async function renderAndOpen(role, options = {}) {
  const view = await renderShell({ role, ...options });
  const fixtureUser = await fixtureUserFor(role);
  const { trigger, popup } = await openUserMenu(view.user, fixtureUser);
  return { ...view, fixtureUser, trigger, popup };
}

describe('user menu content', () => {
  // @spec UI-NAV-SHELL-007
  it("shows the user's name, role label and programs", async () => {
    const { popup, fixtureUser } = await renderAndOpen('qa_lead');
    expect(fixtureUser.programCodes).toEqual(['HAVEN']);
    expect(within(popup).getAllByText(new RegExp(escapeRegExp(fixtureUser.name))).length).toBeGreaterThan(0);
    const roleLabel = label(ROLE_LABELS, 'qa_lead');
    expect(roleLabel).toBeTruthy();
    expect(roleLabel).not.toBe('qa_lead');
    expect(within(popup).getAllByText(new RegExp(escapeRegExp(roleLabel))).length).toBeGreaterThan(0);
    expect(within(popup).getAllByText(/HAVEN/).length).toBeGreaterThan(0);
  });

  for (const role of ['qas', 'ops_personnel', 'program_director', 'administrator']) {
    // @spec UI-NAV-SHELL-007
    it(`shows the name and role label for ${role}`, async () => {
      const { popup, fixtureUser } = await renderAndOpen(role);
      expect(within(popup).getAllByText(new RegExp(escapeRegExp(fixtureUser.name))).length).toBeGreaterThan(0);
      expect(within(popup).getAllByText(new RegExp(escapeRegExp(label(ROLE_LABELS, role)))).length).toBeGreaterThan(0);
    });
  }

  // @spec UI-NAV-SHELL-007, UI-DS-BRAND-020
  it('shows the app version', async () => {
    const { popup } = await renderAndOpen('administrator');
    expect(APP_VERSION).toBeTruthy();
    expect(within(popup).getAllByText(new RegExp(escapeRegExp(APP_VERSION))).length).toBeGreaterThan(0);
  });

  // @spec UI-NAV-SHELL-007
  it('offers Sign out', async () => {
    const { popup } = await renderAndOpen('qa_lead');
    const signOut = [
      ...within(popup).queryAllByRole('menuitem', { name: /sign out/i }),
      ...within(popup).queryAllByRole('button', { name: /sign out/i }),
    ];
    expect(signOut).toHaveLength(1);
  });
});

describe('keyboard shortcuts switch', () => {
  // @spec UI-NAV-SHELL-007, UI-DS-A11Y-010
  it('offers a "Keyboard shortcuts" switch', async () => {
    const { popup } = await renderAndOpen('qas');
    const toggle = within(popup).getByRole('switch', { name: /keyboard shortcuts/i });
    expect(['true', 'false']).toContain(toggle.getAttribute('aria-checked'));
  });

  // @spec UI-DS-A11Y-010, UI-NAV-STORE-003
  it('turns shortcuts off and on and stores the choice as "off" or "on"', async () => {
    const { user, popup } = await renderAndOpen('qas');
    let toggle = within(popup).getByRole('switch', { name: /keyboard shortcuts/i });
    const before = toggle.getAttribute('aria-checked') === 'true';
    await user.click(toggle);
    await waitFor(() => expect(window.localStorage.getItem('groundline:shortcuts')).toBe(before ? 'off' : 'on'));

    toggle = screen.queryByRole('switch', { name: /keyboard shortcuts/i });
    if (!toggle) {
      const fixtureUser = await fixtureUserFor('qas');
      const reopened = await openUserMenu(user, fixtureUser);
      toggle = within(reopened.popup).getByRole('switch', { name: /keyboard shortcuts/i });
    }
    expect(toggle).toHaveAttribute('aria-checked', before ? 'false' : 'true');
    await user.click(toggle);
    await waitFor(() => expect(window.localStorage.getItem('groundline:shortcuts')).toBe(before ? 'on' : 'off'));
  });

  // @spec UI-DS-A11Y-010, UI-NAV-STORE-003
  it('shows the stored "off" choice on the next load', async () => {
    window.localStorage.setItem('groundline:shortcuts', 'off');
    const { popup } = await renderAndOpen('qa_lead');
    expect(within(popup).getByRole('switch', { name: /keyboard shortcuts/i })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });
});

describe('theme choice and the dark-theme gate', () => {
  // @spec UI-NAV-SHELL-008, UI-DS-THEME-009
  it('hides the theme choice while the gate is closed', async () => {
    setGate('closed');
    const { popup } = await renderAndOpen('qa_lead');
    expect(queryThemeOptions(popup)).toHaveLength(0);
    expect(within(popup).queryByText(/^theme$/i)).toBeNull();
    expect(within(popup).queryByText(/^(System|Dark)$/)).toBeNull();
  });

  // @spec UI-NAV-SHELL-008, UI-DS-THEME-013
  it('offers the theme choices System, Light and Dark while the gate is open', async () => {
    setGate('open');
    const { popup } = await renderAndOpen('qa_lead');
    const options = queryThemeOptions(popup);
    expect(options.map((o) => o.name)).toEqual(['System', 'Light', 'Dark']);
  });

  // @spec UI-DS-THEME-014
  it('applies and stores Dark when the user picks it while the gate is open', async () => {
    setGate('open');
    const { user, popup } = await renderAndOpen('qa_lead');
    await user.click(getThemeOption(popup, 'Dark'));
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'dark'));
    expect(window.localStorage.getItem('groundline:theme')).toBe('dark');
  });

  // @spec UI-DS-THEME-014
  it('applies and stores Light, then System, as the user picks them', async () => {
    setGate('open');
    window.localStorage.setItem('groundline:theme', 'dark');
    const { user, fixtureUser } = await renderAndOpen('administrator', { theme: 'dark' });

    let popup = screen.queryByRole('menu') ?? screen.queryByRole('dialog');
    await user.click(getThemeOption(popup, 'Light'));
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'light'));
    expect(window.localStorage.getItem('groundline:theme')).toBe('light');

    popup = screen.queryByRole('menu') ?? screen.queryByRole('dialog');
    if (!popup || queryThemeOptions(popup).length === 0) {
      popup = (await openUserMenu(user, fixtureUser)).popup;
    }
    await user.click(getThemeOption(popup, 'System'));
    await waitFor(() => expect(window.localStorage.getItem('groundline:theme')).toBe('system'));
    // matchMedia in these tests reports no dark preference, so System resolves to light.
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  // @spec UI-DS-A11Y-002
  it('renders the theme choice as one radio group labelled "Theme" with exactly one option checked', async () => {
    setGate('open');
    const { user, popup } = await renderAndOpen('qa_lead');
    const radios = within(popup).getAllByRole('menuitemradio');
    expect(radios.map((r) => r.textContent.trim())).toEqual(['System', 'Light', 'Dark']);
    // The options share one group, named by the visible "Theme" label.
    const group = radios[0].closest('[role="group"]');
    expect(group).not.toBeNull();
    for (const radio of radios) expect(radio.closest('[role="group"]')).toBe(group);
    expect(group).toHaveAccessibleName('Theme');
    // No stored choice: System is checked, and only System.
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    // Picking another option moves the single check to it.
    await user.click(within(popup).getByRole('menuitemradio', { name: 'Dark' }));
    const reopened = screen.queryByRole('menu') ?? (await openUserMenu(user, await fixtureUserFor('qa_lead'))).popup;
    const after = within(reopened).getAllByRole('menuitemradio');
    expect(after.filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent.trim())).toEqual(['Dark']);
    // Not toggle buttons or checkboxes: no aria-pressed and no menuitemcheckbox in the menu.
    expect(within(reopened).queryAllByRole('menuitemcheckbox')).toHaveLength(0);
    expect(reopened.querySelectorAll('[aria-pressed]')).toHaveLength(0);
  });

  // @spec UI-DS-THEME-013, UI-DS-THEME-014
  it('marks the stored choice as the checked option', async () => {
    setGate('open');
    window.localStorage.setItem('groundline:theme', 'dark');
    const { popup } = await renderAndOpen('qas');
    const checked = queryThemeOptions(popup).filter((o) => o.checked);
    expect(checked.map((o) => o.name)).toEqual(['Dark']);
  });
});

describe('programs line', () => {
  /** Render the user menu alone for a session user and return the open menu. */
  async function openMenuFor(user) {
    const ue = userEvent.setup();
    render(
      <SessionProvider value={{ user, capabilities: [] }}>
        <UserMenu />
      </SessionProvider>,
    );
    const { popup } = await openUserMenu(ue, user);
    return popup;
  }

  function programsLine(popup) {
    const lead = within(popup).getByText(/^Programs:/);
    return lead.parentElement.textContent.replace(/\s+/g, ' ').trim();
  }

  // @spec UI-NAV-SHELL-027
  it('reads "All programs" for the Administrator', async () => {
    const popup = await openMenuFor({ name: 'Test Administrator', role: 'administrator', programCodes: [] });
    expect(programsLine(popup)).toBe('Programs: All programs');
  });

  // @spec UI-NAV-SHELL-027
  it('lists the program codes, or "No programs", for a program-scoped role', async () => {
    let popup = await openMenuFor({ name: 'Test QA Lead', role: 'qa_lead', programCodes: ['HAVEN', 'HARBOR'] });
    expect(programsLine(popup)).toBe('Programs: HAVEN, HARBOR');
    cleanup();
    popup = await openMenuFor({ name: 'Test QAS', role: 'qas', programCodes: [] });
    expect(programsLine(popup)).toBe('Programs: No programs');
  });

  for (const role of [undefined, null, '', 'mystery_role', 'Administrator']) {
    // @spec UI-NAV-SHELL-027
    it(`never reads "All programs" for a missing or unknown role key (${JSON.stringify(role)})`, async () => {
      // An unknown role key is reported by label() as an unknown key; keep the run quiet.
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      onTestFinished(() => consoleError.mockRestore());
      let popup = await openMenuFor({ name: 'Test Unknown Role', role, programCodes: ['HAVEN'] });
      expect(programsLine(popup)).toBe('Programs: HAVEN');
      expect(within(popup).queryByText(/All programs/)).toBeNull();
      cleanup();
      popup = await openMenuFor({ name: 'Test Unknown Role', role });
      expect(programsLine(popup)).toBe('Programs: No programs');
    });
  }
});
