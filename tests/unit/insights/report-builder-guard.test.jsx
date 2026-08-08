// The Report Builder's guards (build slice 11, sub-slice 11b, area B7;
// decisions G277, G278 and G283 in docs/research/slice11/decisions-11.md):
//   - the unsaved-changes registration: src/insights/ReportBuilderPage.jsx
//     registers useUnsavedChanges (src/shell/unsavedChanges.jsx) under the
//     label "Report builder" with recordKey /api/report-definitions/{id}, dirty
//     while its form differs from the last state the server confirmed, for an
//     existing definition and for a new draft;
//   - the route guard: #/reports/builder requires `masterdata.manage`, so the
//     five roles other than the Administrator meet "This page is not available
//     for your role" and the builder reads and runs nothing.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-specs.md
//     UI-NAV-DIRTY-003 (the Report Builder is a registered form; its slice-11
//     half, cited per G256 and closed at the 11b marker pass with the G283
//     registry coverage test), UI-NAV-GUARD-003 and the shell design's
//     Unsaved-Changes Guard ("Leave without saving?" naming each dirty form,
//     Stay keeps the user and the typed text);
//   - docs/intent/identity-access/identity-access-specs.md IAM-ROLE-022 (the
//     report builder requires `masterdata.manage`, not `reports.read`) and the
//     route table (`#/reports/builder` masterdata.manage, query `id`; G278).
//
// Not observed here: the record hold of recordKey /api/report-definitions/{id}
// in the boot cache (UI-NAV-DIRTY-001, DATA-LOAD-009) has no outcome a test of
// the rendered App can see while the form stays open; the G283 registry
// coverage test lists every useUnsavedChanges label and key.
//
// Vitest project 'ui' (jsdom), real timers. Roles: all six. Test data only:
// every name and ID is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { ROLE_KEYS } from '../helpers/routing.jsx';
import {
  closeReportBoot,
  DEFINITIONS_PATH,
  FIND,
  REPORT_DEFINITIONS_FIXTURE as D,
  reportBoot,
  RUN_PATH,
} from '../../helpers/ui/report-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FORM_LABEL = 'Report builder';
const DIALOG_QUESTION = 'Leave without saving?';
const NOT_PERMITTED = 'This page is not available for your role';
const OTHER_ROLES = ROLE_KEYS.filter((role) => role !== 'administrator');

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const mainRegion = () => document.getElementById('main-content') ?? document.querySelector('main');
const nameField = () => within(mainRegion()).getByRole('textbox', { name: /^Name/ });
const builderHash = (id) => `#/reports/builder?id=${id}`;

function leaveDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => squash(d.textContent).includes(DIALOG_QUESTION)) ?? null;
}

async function replaceName(user, text) {
  await user.clear(nameField());
  await user.type(nameField(), text);
}

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeReportBoot();
  page = undefined;
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('unsaved changes in the builder', () => {
  // @spec UI-NAV-DIRTY-003
  it('asks "Leave without saving?" naming "Report builder" when the user leaves an edited definition, and Stay keeps the route and the typed text', async () => {
    page = await reportBoot({ role: 'administrator', hash: builderHash(D.changed.id) });
    await waitFor(() => expect(nameField()).toHaveValue(D.changed.workingDraft.name), FIND);

    const typed = 'Weekly quality by program, not yet saved';
    await replaceName(page.user, typed);
    await page.navigateTo('#/reports');

    const dialog = await waitFor(() => {
      const found = leaveDialog();
      if (!found) throw new Error('no unsaved-changes dialog');
      return found;
    }, FIND);
    expect(squash(dialog.textContent)).toContain(FORM_LABEL);

    await page.user.click(within(dialog).getByRole('button', { name: 'Stay' }));
    await waitFor(() => expect(leaveDialog()).toBeNull(), FIND);
    expect(window.location.hash).toBe(builderHash(D.changed.id));
    expect(nameField()).toHaveValue(typed);
  });

  // @spec UI-NAV-DIRTY-003
  it('registers a new draft too: typing in #/reports/builder and leaving asks first, and "Leave without saving" moves on', async () => {
    page = await reportBoot({ role: 'administrator', hash: '#/reports/builder' });
    await waitFor(() => nameField(), FIND);

    await replaceName(page.user, 'Escalations by encounter type');
    await page.navigateTo('#/reports');

    const dialog = await waitFor(() => {
      const found = leaveDialog();
      if (!found) throw new Error('no unsaved-changes dialog');
      return found;
    }, FIND);
    expect(squash(dialog.textContent)).toContain(FORM_LABEL);

    await page.user.click(within(dialog).getByRole('button', { name: 'Leave without saving' }));
    await waitFor(() => expect(window.location.hash).toBe('#/reports'), FIND);
    expect(page.requests('POST', DEFINITIONS_PATH), 'leaving saves nothing').toHaveLength(0);
  });

  // @spec UI-NAV-DIRTY-003
  it('is clean when opened and again once the server confirms a save: leaving then asks nothing', async () => {
    page = await reportBoot({ role: 'administrator', hash: builderHash(D.changed.id) });
    await waitFor(() => expect(nameField()).toHaveValue(D.changed.workingDraft.name), FIND);

    await page.navigateTo('#/reports');
    await waitFor(() => expect(window.location.hash).toBe('#/reports'), FIND);
    expect(leaveDialog(), 'an unedited builder is clean').toBeNull();

    await page.navigateTo(builderHash(D.changed.id));
    await waitFor(() => expect(nameField()).toHaveValue(D.changed.workingDraft.name), FIND);
    await replaceName(page.user, 'Weekly quality by program, saved');
    await page.user.click(within(mainRegion()).getByRole('button', { name: /^Save draft/ }));
    await waitFor(() => expect(page.actions(D.changed.id, 'update')).toHaveLength(1), FIND);
    await page.settle();

    await page.navigateTo('#/reports');
    await waitFor(() => expect(window.location.hash).toBe('#/reports'), FIND);
    expect(leaveDialog(), 'a confirmed save leaves the form clean').toBeNull();
  });
});

describe('the route guard', () => {
  // @spec UI-NAV-GUARD-003, IAM-ROLE-022
  it.each(OTHER_ROLES)('shows %s "This page is not available for your role" at the builder and reads and runs nothing', async (role) => {
    page = await reportBoot({ role, hash: builderHash(D.changed.id) });

    await waitFor(() => expect(squash(mainRegion()?.textContent)).toContain(NOT_PERMITTED), FIND);
    expect(window.location.hash, 'no silent redirect').toBe(builderHash(D.changed.id));
    expect(screen.queryByRole('textbox', { name: /^Name/ })).toBeNull();
    expect(page.requests('GET', `${DEFINITIONS_PATH}/${D.changed.id}`)).toHaveLength(0);
    expect(page.requests('POST', RUN_PATH)).toHaveLength(0);
  });

  // @spec UI-NAV-GUARD-003, IAM-ROLE-022
  it('opens the builder for the Administrator', async () => {
    page = await reportBoot({ role: 'administrator', hash: builderHash(D.changed.id) });
    await waitFor(() => expect(nameField()).toHaveValue(D.changed.workingDraft.name), FIND);
    expect(squash(mainRegion().textContent)).not.toContain(NOT_PERMITTED);
  });
});
