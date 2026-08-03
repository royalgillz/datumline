// App-level tests for the evaluation page's More actions menu (build slice 4,
// sub-slice 4c, area C5): src/evaluation/MoreActions.jsx in the page header,
// listing by its ACTION_LABELS label each More actions key of the record's
// `allowedActions` whose dialog the page hosts (slice 4: `deleteDraft` and
// `restoreDraft`), never an unknown key; choosing an entry opens its dialog
// without changing the page mode; the deleted banner's Restore; and the page
// rendering the shared dialog components of src/evaluation/dialogs/.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Header:
// the More actions menu, "a menu that would list no entry is not shown";
// Banners: Restore on the deleted banner; Action Panels, Dialogs from More
// actions: one component on the page and in the pipeline side panel; Build
// Slices row 4: the Delete draft and Restore dialogs), the design-system
// design (ACTION_LABELS keyed by the endpoint action names; an unlabelled
// action key is never an enabled control), the evaluation-workflow design
// (Computed read fields: `allowedActions: [{ action, requires, minLength }]`)
// and decisions G86 and G87 in docs/research/slice4/decisions-4.md.
//
// Partial in slice 4: UI-PAGE-HEADER-016 and UI-PAGE-MODE-021 (the Reassign,
// Reopen and correction dialogs of slices 7 and 10), UI-PAGE-DIALOG-015 (the
// side-panel half is tests/unit/work/side-panel-dialogs.test.jsx),
// UI-DS-LABEL-001 and UI-DS-LABEL-017 (the later panels). When slice 7 ships
// the Reassign stage owner dialog, the `reassignSlaOwner` case below lists it.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, which serves the record reads and record actions), fake
// timers at START_ISO (Thursday 2026-10-08 12:00 EDT). `allowedActions`
// entries carry the server's object shape `{ action, requires, minLength }`.
//
// DOM contract: the menu trigger is the header button named "More actions";
// the menu is a UI-DS DropdownMenu (role menu, entries role menuitem); the
// Delete draft dialog is a ConfirmDialog (role alertdialog) with the confirm
// button "Delete draft"; the Restore dialog is a dialog with the primary
// button "Restore"; the page mode is the `data-page-mode` attribute in main.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { enabledButtons } from '../../helpers/server/signin-app-harness.js';
import {
  bannerContaining,
  draftSummary,
  mainRegion,
  pageHeader,
  PEOPLE,
  squash,
  START_ISO,
  storedAttempt,
} from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, neverSubmittedDraft, openScoringForm, scoringFormRoot, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real dialog components, wrapped so a test can see that the page renders them.
vi.mock('../../../src/evaluation/dialogs/DeleteDraftDialog.jsx', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, DeleteDraftDialog: vi.fn(real.DeleteDraftDialog) };
});
vi.mock('../../../src/evaluation/dialogs/RestoreDraftDialog.jsx', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, RestoreDraftDialog: vi.fn(real.RestoreDraftDialog) };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const ACTION_PATH = new RegExp(`^/api/evaluations/${EVAL_ID}/actions/`);
const UNKNOWN_KEY = 'archiveDraft';

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** One `allowedActions` entry in the server's shape. */
function entry(action, requires = {}) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength: null };
}

/** The assigned QAS's own draft as the QAS reads it: score mode plus Delete draft. */
function qasDraft(allowedActions = [entry('update'), entry('submit'), entry('deleteDraft')]) {
  return neverSubmittedDraft({ allowedActions });
}

/** The QAS's draft an Administrator deleted, read with `allowedActions`. */
function deletedByAdministrator(allowedActions = [entry('restoreDraft')]) {
  return neverSubmittedDraft({
    version: 8,
    deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.administrator.id, reason: 'Duplicate draft created by mistake for the same call.' },
    slaAttempts: [storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qas, startedAtIso: '2026-10-06T13:00:00.000Z', closedAtIso: '2026-10-06T17:00:00.000Z', closureKind: 'withdrawn' })],
    activeAttempt: null,
    allowedActions,
  });
}

afterEach(() => {
  closeScoringForm();
});

async function open(role, record) {
  const page = await openScoringForm({ role, hash: HASH, records: [record] });
  await settle(40);
  return page;
}

function pageMode() {
  return mainRegion()?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

function moreActionsTrigger() {
  const header = pageHeader();
  return header ? within(header).queryByRole('button', { name: 'More actions' }) : null;
}

/** Open the More actions menu with the keyboard and return it. */
async function openMoreActions(user) {
  const trigger = moreActionsTrigger();
  expect(trigger, 'the header offers More actions').not.toBeNull();
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  const menu = screen.queryByRole('menu');
  expect(menu, 'the More actions menu opened').not.toBeNull();
  return menu;
}

function menuLabels(menu) {
  return within(menu)
    .getAllByRole('menuitem')
    .map((item) => squash(item.textContent));
}

/** The open dialog (dialog or alertdialog) holding a button named `name`, or null. */
function dialogWithButton(name) {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name })) ?? null;
}

function actionWrites(page) {
  return page.fake.requests.filter((r) => r.method === 'POST' && ACTION_PATH.test(r.path));
}

describe('the More actions menu in the header', () => {
  // @spec UI-PAGE-HEADER-016, UI-DS-LABEL-001
  it('lists Delete draft by its ACTION_LABELS label for the QAS on their own draft, and not the score-mode actions', async () => {
    const page = await open('qas', qasDraft());
    expect(pageMode()).toBe('score');
    const menu = await openMoreActions(page.user);
    expect(menuLabels(menu)).toEqual([squash(ACTION_LABELS.deleteDraft)]);
    expect(actionWrites(page)).toHaveLength(0);
  });

  // @spec UI-PAGE-HEADER-016, UI-DS-LABEL-001
  it('lists Restore by its ACTION_LABELS label for the Administrator on a deleted draft', async () => {
    const page = await open('administrator', deletedByAdministrator());
    const menu = await openMoreActions(page.user);
    expect(menuLabels(menu)).toEqual([squash(ACTION_LABELS.restoreDraft)]);
  });

  // @spec UI-PAGE-HEADER-016
  it('lists Delete draft for the Administrator on a QAS draft that allows it', async () => {
    const page = await open('administrator', neverSubmittedDraft({ allowedActions: [entry('deleteDraft', { reason: true })] }));
    const menu = await openMoreActions(page.user);
    expect(menuLabels(menu)).toEqual([squash(ACTION_LABELS.deleteDraft)]);
  });

  // @spec UI-PAGE-HEADER-016
  it('shows no More actions menu when allowedActions holds no More actions key', async () => {
    await open('qas', qasDraft([entry('update'), entry('submit')]));
    expect(pageMode()).toBe('score');
    expect(moreActionsTrigger()).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  // @spec UI-PAGE-HEADER-016, UI-PAGE-HEADER-020
  it('lists Reassign stage owner (hosted from slice 7) and Correct encounter (hosted from slice 10) in the Header order, whatever the allowedActions order', async () => {
    const page = await open('qa_lead', draftSummary({ allowedActions: [entry('correctEncounter'), entry('reassignSlaOwner')] }));
    const menu = await openMoreActions(page.user);
    expect(menuLabels(menu)).toEqual([squash(ACTION_LABELS.reassignSlaOwner), squash(ACTION_LABELS.correctEncounter)]);
  });
});

describe('unknown action keys', () => {
  // @spec UI-DS-LABEL-017, UI-PAGE-HEADER-016
  it('never renders an allowedActions key without a label as an enabled control, beside a known entry', async () => {
    const page = await open('qas', qasDraft([entry('update'), entry('submit'), entry(UNKNOWN_KEY), entry('deleteDraft')]));
    const menu = await openMoreActions(page.user);
    expect(menuLabels(menu)).toEqual([squash(ACTION_LABELS.deleteDraft)]);
    const enabledItems = within(menu)
      .getAllByRole('menuitem')
      .filter((item) => item.getAttribute('aria-disabled') !== 'true' && !item.hasAttribute('data-disabled'));
    expect(enabledItems.some((item) => item.textContent.includes(UNKNOWN_KEY))).toBe(false);
    expect(enabledButtons().some((b) => b.textContent.includes(UNKNOWN_KEY))).toBe(false);
  });

  // @spec UI-DS-LABEL-017
  it('shows no More actions menu and no enabled control when the only extra key is unknown', async () => {
    await open('qas', qasDraft([entry('update'), entry('submit'), entry(UNKNOWN_KEY)]));
    expect(moreActionsTrigger()).toBeNull();
    expect(enabledButtons().some((b) => b.textContent.includes(UNKNOWN_KEY))).toBe(false);
    expect([...document.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent.includes(UNKNOWN_KEY))).toBe(false);
  });
});

describe('choosing an entry opens its dialog in place', () => {
  // @spec UI-PAGE-MODE-021, UI-PAGE-DIALOG-015
  it('opens the Delete draft dialog from the menu in score mode, keeps the mode, the URL and the form, and sends nothing on open', async () => {
    const page = await open('qas', qasDraft());
    expect(pageMode()).toBe('score');
    expect(scoringFormRoot()).not.toBeNull();
    const hashBefore = window.location.hash;

    const menu = await openMoreActions(page.user);
    await page.user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft }));
    await settle(20);

    const dialog = dialogWithButton(ACTION_LABELS.deleteDraft);
    expect(dialog, 'the Delete draft dialog').not.toBeNull();
    expect(pageMode()).toBe('score');
    expect(scoringFormRoot()).not.toBeNull();
    expect(window.location.hash).toBe(hashBefore);
    expect(actionWrites(page)).toHaveLength(0);

    // The page rendered the shared dialog component (the one the pipeline side panel hosts too).
    const { DeleteDraftDialog } = await import('../../../src/evaluation/dialogs/DeleteDraftDialog.jsx');
    expect(vi.isMockFunction(DeleteDraftDialog)).toBe(true);
    expect(DeleteDraftDialog.mock.calls.length).toBeGreaterThan(0);

    // Cancel closes it and still sends nothing.
    await page.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await settle(20);
    expect(dialogWithButton(ACTION_LABELS.deleteDraft)).toBeNull();
    expect(pageMode()).toBe('score');
    expect(actionWrites(page)).toHaveLength(0);
  });

  // @spec UI-PAGE-MODE-021, UI-PAGE-DIALOG-015
  it('opens the Restore dialog from the menu on a deleted draft without changing the read mode or the URL', async () => {
    const page = await open('administrator', deletedByAdministrator());
    const modeBefore = pageMode();
    expect(modeBefore).toBe('read');
    const hashBefore = window.location.hash;

    const menu = await openMoreActions(page.user);
    await page.user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS.restoreDraft }));
    await settle(20);

    expect(dialogWithButton(ACTION_LABELS.restoreDraft), 'the Restore dialog').not.toBeNull();
    expect(pageMode()).toBe(modeBefore);
    expect(window.location.hash).toBe(hashBefore);
    expect(actionWrites(page)).toHaveLength(0);

    const { RestoreDraftDialog } = await import('../../../src/evaluation/dialogs/RestoreDraftDialog.jsx');
    expect(vi.isMockFunction(RestoreDraftDialog)).toBe(true);
    expect(RestoreDraftDialog.mock.calls.length).toBeGreaterThan(0);
  });
});

describe('Restore on the deleted banner', () => {
  // @spec UI-PAGE-BANNER-004, UI-PAGE-MODE-021
  it('offers Restore on the deleted banner when allowedActions contains restoreDraft, and it opens the Restore dialog', async () => {
    const page = await open('administrator', deletedByAdministrator());
    const banner = bannerContaining('Deleted by');
    expect(banner, 'the deleted banner').not.toBeNull();
    const restore = within(banner).getByRole('button', { name: ACTION_LABELS.restoreDraft });
    expect(enabledButtons(banner)).toContain(restore);

    await page.user.click(restore);
    await settle(20);
    const dialog = dialogWithButton(ACTION_LABELS.restoreDraft);
    expect(dialog, 'the Restore dialog').not.toBeNull();
    expect(banner.contains(dialog)).toBe(false);
    expect(pageMode()).toBe('read');
    expect(actionWrites(page)).toHaveLength(0);
  });

  // @spec UI-PAGE-BANNER-004
  it('offers the QAS Restore on the banner of their own deleted draft', async () => {
    await open('qas', neverSubmittedDraft({
      version: 8,
      deleted: { atIso: START_ISO, byUserId: PEOPLE.qas.id, reason: null },
      slaAttempts: [],
      activeAttempt: null,
      allowedActions: [entry('restoreDraft')],
    }));
    const banner = bannerContaining('Deleted by');
    expect(banner).not.toBeNull();
    expect(within(banner).getByRole('button', { name: ACTION_LABELS.restoreDraft })).toBeEnabled();
  });

  // @spec UI-PAGE-BANNER-004, UI-DS-LABEL-017
  it('offers no Restore on the deleted banner when allowedActions lacks restoreDraft', async () => {
    await open('administrator', deletedByAdministrator([]));
    const banner = bannerContaining('Deleted by');
    expect(banner, 'the deleted banner still shows').not.toBeNull();
    expect(within(banner).queryByRole('button', { name: ACTION_LABELS.restoreDraft })).toBeNull();
    expect(moreActionsTrigger()).toBeNull();
  });
});
