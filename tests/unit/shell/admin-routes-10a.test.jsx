// The slice-10a page registrations (build slice 10, sub-slice 10a, area A12;
// decisions G223 and G224): PAGE_COMPONENTS `programs` is ProgramsPage and
// `program` is ProgramPage (src/admin/), so the booted App renders them in
// place of the placeholder with the route titles; and #/programs carries the
// tabs Programs, Rubrics, Flags and Snippets in the `tab` query parameter,
// picking a tab replacing the history entry.
//
// Staged under tests/_pending/slice10/unit/shell/; the 10a pre-flight moves it
// to tests/unit/shell/, so the relative imports below are relative to that
// final place. The same pre-flight updates the PAGE_COMPONENTS key list of
// tests/unit/shell/RoutedPage.test.jsx and adds the G224 route specs; this
// file then cites them beside UI-NAV-ROUTE-023.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-specs.md
//     UI-NAV-ROUTE-023 (`#/programs`, title "Programs"; `#/programs/:code`,
//     title `{code}`; masterdata.manage; the registered page with its params
//     and query) and UI-NAV-URL-005 (the browser title);
//   - decisions G223 (module names) and G224 (tabs Programs, Rubrics, Flags
//     and Snippets in a `tab` query parameter, replace navigation) in
//     docs/research/slice10/decisions-10.md;
//   - src/ui/Tabs.jsx (`queryKey` mirrors the tab into the query through a
//     replacing navigation).
//
// Contract choice where no design fixes the detail yet: the tab values are
// `programs`, `rubrics`, `flags` and `snippets`, and Programs is the default.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProgramPage } from '@/admin/ProgramPage.jsx';
import { ProgramsPage } from '@/admin/ProgramsPage.jsx';
import { PAGE_COMPONENTS } from '@/shell/RoutedPage.jsx';
import { PRODUCT_NAME } from '@/ui/brand.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { FIND, closeAdminScreen, mainRegion, openAdminScreen } from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const PLACEHOLDER_TEXT = /Arrives in slice \d+:/;
const TABS = ['Programs', 'Rubrics', 'Flags', 'Snippets'];

function queryOf(hash) {
  const index = hash.indexOf('?');
  return new URLSearchParams(index < 0 ? '' : hash.slice(index + 1));
}

async function tabList() {
  return within(mainRegion()).findByRole('tablist', {}, FIND);
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe('the slice-10a page registrations', () => {
  // @spec UI-NAV-ROUTE-023
  it('registers ProgramsPage for `programs` and ProgramPage for `program`', () => {
    expect(PAGE_COMPONENTS.programs).toBe(ProgramsPage);
    expect(PAGE_COMPONENTS.program).toBe(ProgramPage);
  });

  // @spec UI-NAV-ROUTE-023, UI-NAV-URL-005
  it.each([
    ['#/programs', 'Programs'],
    ['#/programs/HAVEN', 'HAVEN'],
  ])('renders %s for the Administrator in place of the placeholder, titled "%s · Groundline"', async (hash, title) => {
    await openAdminScreen({ hash });
    await waitFor(() => expect(document.title).toBe(`${title} · ${PRODUCT_NAME}`), FIND);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(within(mainRegion()).queryByText(PLACEHOLDER_TEXT)).toBeNull();
  });
});

describe('the Program Management tabs', () => {
  // @spec UI-NAV-ROUTE-023, UI-ADMIN-TABS-001
  it('shows the tabs Programs, Rubrics, Flags and Snippets, Programs selected by default', async () => {
    await openAdminScreen({ hash: '#/programs' });
    const list = await tabList();
    expect(within(list).getAllByRole('tab').map((tab) => tab.textContent.trim())).toEqual(TABS);
    expect(within(list).getByRole('tab', { name: 'Programs' })).toHaveAttribute('aria-selected', 'true');
  });

  // @spec UI-NAV-ROUTE-023, UI-ADMIN-TABS-001
  it('selects the tab the `tab` query parameter names', async () => {
    await openAdminScreen({ hash: '#/programs?tab=rubrics' });
    const list = await tabList();
    expect(within(list).getByRole('tab', { name: 'Rubrics' })).toHaveAttribute('aria-selected', 'true');
    expect(within(list).getByRole('tab', { name: 'Programs' })).toHaveAttribute('aria-selected', 'false');
  });

  // @spec UI-NAV-ROUTE-023, UI-ADMIN-TABS-002
  it('puts the picked tab in the `tab` query parameter by replacing the history entry', async () => {
    const { user } = await openAdminScreen({ hash: '#/programs' });
    const list = await tabList();
    const historyLength = window.history.length;

    await user.click(within(list).getByRole('tab', { name: 'Flags' }));

    await waitFor(() => expect(queryOf(window.location.hash).get('tab')).toBe('flags'), FIND);
    expect(window.location.hash.startsWith('#/programs')).toBe(true);
    expect(window.history.length).toBe(historyLength);
    expect(within(await tabList()).getByRole('tab', { name: 'Flags' })).toHaveAttribute('aria-selected', 'true');
  });
});
