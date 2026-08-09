// App-level tests for the entry points of the Reassign stage owner dialog on
// the evaluation page (build slice 7, sub-slice 7a, area A3): the More
// actions entry "Reassign stage owner" in every page mode, opening the dialog
// without a mode change; the same entry on EVAL's QA Lead draft summary
// projection; the "Reassign stage owner" button on the open attempt's row in
// the SLA attempts section, opening the same dialog; and the offer following
// the record's `allowedActions` only, including while the attempt's owner is
// invalid. The dialog's own contents are ReassignStageOwnerDialog.test.jsx.
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7a pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice7/`
// segment (G173), so the imports and vi.mock paths below are relative to
// that final place. The same pre-flight turns the slice-4 case in
// tests/unit/evaluation/MoreActions.test.jsx that expects no Reassign entry
// ("does not list a More actions key whose dialog the page does not host
// yet") into the listing case its comment names.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Header:
// the More actions menu lists `reassignSlaOwner` first, by its ACTION_LABELS
// label, when the page hosts its dialog; the QA Lead draft summary offers
// Reassign stage owner; Page Modes: More actions dialogs keep the mode;
// Record Column: SLA attempts), the SLA design (UI: reassignment offered from
// `allowedActions`, built from `canReassign`, including while the owner is
// invalid; `eligibleOwnersFor`) and decisions G155 (`MORE_ACTIONS_HOSTED`
// gains `reassignSlaOwner`; the page opens the dialog from More actions and
// the SLA attempts row), G158 (the open attempt's row offers "Reassign stage
// owner" when `allowedActions` holds `reassignSlaOwner` and the page hosts
// the dialog, opening the same dialog, no new focus key), G161 (the
// invalid-owner offer proven on a unit fixture) and G169 (the summary
// carries `activeAttempt`) in docs/research/slice7/decisions-7.md.
//
// The SLA attempts row button is G158's new UI-PAGE-RECORD spec, which the 7a
// pre-flight adds to evaluation-page-specs.md; until its ID exists those
// tests cite SLA-UI-005, and the pre-flight adds the new ID to their
// annotations. Markers (G174): HEADER-020 closes at the 7a close; SLA-UI-005
// at the 7c close once the pipeline card menu also offers it; MODE-021 and
// SLA-UI-006 at the slice-10 close; all four are [x].
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in `role` and serves the record reads from
// `server.records`; `replaceRecord` stores a new version and sends its change
// ref on the live stream. Fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT). The dialog's directory is the bootstrap's `users`: DIRECTORY, widened
// for a test by `directory.extra` through the bootstrapWithDirectory mock.
//
// DOM contract: the header button "More actions" opens a menu (role menu,
// entries role menuitem); the dialog is a role dialog holding the button
// named exactly "Reassign"; the SLA attempts section is `#sla`, its table
// rows `tr`, the open attempt's row reading "Open" in its Completed cell and
// holding the button "Reassign stage owner"; the page mode is the
// `data-page-mode` attribute in main.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, poolLabel } from '../../../src/ui/labels.js';
import { deferred } from '../../helpers/server/boot-fake-api.js';
import { mainRegion, pageHeader, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  actionEntry,
  DIRECTORY_ONE_PER_ROLE,
  DIRECTORY_TWO_PER_ROLE,
  invalidOwnerReview,
  opsCoachingRecord,
  ownerChoiceLabels,
  PEOPLE,
  poolReview,
  REASSIGN_ENTRY,
  reassignSummary,
  SECOND_USERS,
} from '../../helpers/ui/reassign-projections.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real dialog, wrapped so a test can see which component each entry point renders. The mock module outlives the
// vi.resetModules of each render, so the wrapper calls the real dialog of the App instance the test rendered (set in
// open() through vi.importActual): the one bound to that App's shell contexts, not the first import's.
const DIALOG_PATH = '../../../src/evaluation/dialogs/ReassignStageOwnerDialog.jsx';
const realDialog = vi.hoisted(() => ({ current: null }));
vi.mock('../../../src/evaluation/dialogs/ReassignStageOwnerDialog.jsx', async (importOriginal) => {
  const real = await importOriginal();
  realDialog.current = real.ReassignStageOwnerDialog;
  return { ...real, ReassignStageOwnerDialog: vi.fn((props) => realDialog.current(props)) };
});

// Users a test adds to the bootstrap directory; openScoringForm builds the bootstrap through bootstrapWithDirectory.
const directory = vi.hoisted(() => ({ extra: [] }));
vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    bootstrapWithDirectory: (authMe, users) => real.bootstrapWithDirectory(authMe, [...(users ?? Object.values(real.DIRECTORY_USERS)), ...directory.extra]),
  };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const REASSIGN_PATH = `/api/evaluations/${EVAL_ID}/actions/reassignSlaOwner`;
const ENTRY = ACTION_LABELS.reassignSlaOwner;
const REASON = 'Moving the stuck draft to the QAS covering this program this week.';

/** The three review decisions as the server lists them for the QA Lead on a High-severity submitted evaluation. */
const REVIEW_ACTIONS = Object.freeze([
  actionEntry('closeNotEscalated', { comment: true }, 10),
  actionEntry('returnForRework', { reason: true, returnReasonCodes: true }),
  actionEntry('assignToOperations', { instructions: true }),
]);

afterEach(() => {
  closeScoringForm();
  directory.extra = [];
});

function useTwoPerRole() {
  directory.extra = DIRECTORY_TWO_PER_ROLE.filter((u) => !DIRECTORY_ONE_PER_ROLE.some((d) => d.id === u.id));
}

async function open(role, record, actionResponders = {}) {
  const page = await openScoringForm({ role, hash: HASH, records: [record], actionResponders });
  realDialog.current = (await vi.importActual(DIALOG_PATH)).ReassignStageOwnerDialog;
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

/** The More actions entries, or [] when the header offers no menu. */
async function menuEntries(user) {
  const trigger = moreActionsTrigger();
  if (!trigger) return [];
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  const entries = within(screen.getByRole('menu'))
    .getAllByRole('menuitem')
    .map((item) => squash(item.textContent));
  await user.keyboard('{Escape}');
  await settle(20);
  return entries;
}

async function chooseFromMenu(user) {
  const trigger = moreActionsTrigger();
  expect(trigger, 'the header offers More actions').not.toBeNull();
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: ENTRY }));
  await settle(20);
}

/** The dialog holding the button named "Reassign", else the one titled "Reassign stage owner" (no eligible owner: Close only, UI-PAGE-DIALOG-018). */
function reassignDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name: 'Reassign' })) ?? screen.queryByRole('dialog', { name: ENTRY }) ?? null;
}

function slaSection() {
  return document.getElementById('sla');
}

/** The "Reassign stage owner" buttons inside the SLA attempts section. */
function rowButtons() {
  const section = slaSection();
  return section ? within(section).queryAllByRole('button', { name: ENTRY }) : [];
}

async function dialogSpy() {
  const { ReassignStageOwnerDialog } = await import('../../../src/evaluation/dialogs/ReassignStageOwnerDialog.jsx');
  expect(vi.isMockFunction(ReassignStageOwnerDialog)).toBe(true);
  return ReassignStageOwnerDialog;
}

async function ownerOptions(user, dialog) {
  await user.click(within(dialog).getByRole('combobox'));
  await settle(10);
  return screen.queryAllByRole('option').map((o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim());
}

describe('More actions opens the dialog without changing the page mode', () => {
  // @spec UI-PAGE-MODE-021
  it('lists Reassign stage owner first for the QA Lead in review mode and opens the dialog while the page stays in review mode', async () => {
    const page = await open('qa_lead', poolReview({ allowedActions: [...REVIEW_ACTIONS, REASSIGN_ENTRY] }));
    expect(pageMode()).toBe('review');
    expect((await menuEntries(page.user))[0]).toBe(squash(ENTRY));

    await chooseFromMenu(page.user);
    expect(reassignDialog(), 'the Reassign stage owner dialog').not.toBeNull();
    expect(pageMode()).toBe('review');
    const spy = await dialogSpy();
    expect(spy.mock.calls.at(-1)[0].evaluation.id).toBe(EVAL_ID);
  });

  // @spec UI-PAGE-MODE-021
  it('opens the dialog for the Administrator in read mode, and Cancel closes it with the mode unchanged and nothing sent', async () => {
    const page = await open('administrator', poolReview(), { reassignSlaOwner: [deferred()] });
    expect(pageMode()).toBe('read');
    await chooseFromMenu(page.user);
    const dialog = reassignDialog();
    expect(dialog).not.toBeNull();
    expect(pageMode()).toBe('read');

    await page.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await settle(40);
    expect(reassignDialog()).toBeNull();
    expect(pageMode()).toBe('read');
    expect(page.fake.requestsTo('POST', REASSIGN_PATH)).toHaveLength(0);
  });

  // @spec UI-PAGE-MODE-021
  it('opens the dialog for the Operational Lead on an assigned_ops record with the mode unchanged', async () => {
    const page = await open('ops_lead', opsCoachingRecord());
    const before = pageMode();
    expect(before).not.toBeNull();
    await chooseFromMenu(page.user);
    expect(reassignDialog()).not.toBeNull();
    expect(pageMode()).toBe(before);
  });
});

describe('the QA Lead draft summary', () => {
  // @spec UI-PAGE-HEADER-020, UI-PAGE-DIALOG-018
  it('offers Reassign stage owner in More actions on the summary projection and opens the dialog on its open QAS Submission attempt', async () => {
    const page = await open('qa_lead', reassignSummary());
    expect(await menuEntries(page.user)).toEqual([squash(ENTRY)]);
    await chooseFromMenu(page.user);
    const dialog = reassignDialog();
    expect(dialog, 'the dialog opens on the summary').not.toBeNull();
    // One active QAS, who owns the stage; the inactive former QAS is not eligible.
    expect(squash(within(dialog).getByRole('status').textContent)).toContain(squash('No other eligible owner for QAS Submission in Haven.'));
    expect(squash(dialog.textContent)).toContain(squash('The deadline stays'));
  });

  // @spec UI-PAGE-HEADER-020, SLA-UI-006
  it('offers the other active QAS of the program from the summary and sends on the summary version and its open attemptId', async () => {
    useTwoPerRole();
    const summary = reassignSummary();
    const gate = deferred();
    const page = await open('qa_lead', summary, { reassignSlaOwner: [gate] });
    await chooseFromMenu(page.user);
    const dialog = reassignDialog();
    const options = await ownerOptions(page.user, dialog);
    expect(options).toEqual([SECOND_USERS.qasTwo.name]);
    expect(options).toEqual(ownerChoiceLabels(summary, DIRECTORY_TWO_PER_ROLE));

    // The list is open: choose from it.
    await page.user.click(screen.getByRole('option', { name: SECOND_USERS.qasTwo.name }));
    await settle(20);
    await page.user.click(within(dialog).getByRole('textbox', { name: /reason/i }));
    await page.user.paste(REASON);
    await settle(10);
    await page.user.click(within(dialog).getByRole('button', { name: 'Reassign' }));
    await settle(40);
    const sent = page.fake.requestsTo('POST', REASSIGN_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.baseVersion).toBe(summary.version);
    expect(sent[0].body.attemptId).toBe(summary.activeAttempt.attemptId);
    expect(sent[0].body.newOwner).toEqual({ ownerKind: 'user', ownerUserId: SECOND_USERS.qasTwo.id });
  });

  // @spec UI-PAGE-HEADER-020, SLA-UI-005
  it('offers no Reassign stage owner on the summary when allowedActions does not contain reassignSlaOwner', async () => {
    const page = await open('qa_lead', reassignSummary({ allowedActions: [] }));
    expect(await menuEntries(page.user)).not.toContain(squash(ENTRY));
  });
});

describe('the open attempt row in the SLA attempts section', () => {
  // @spec SLA-UI-005, UI-PAGE-RECORD-039
  it('offers Reassign stage owner on the open attempt row only, and it opens the same dialog without changing the mode', async () => {
    const page = await open('qa_lead', poolReview({ allowedActions: [...REVIEW_ACTIONS, REASSIGN_ENTRY] }));
    expect(pageMode()).toBe('review');
    const buttons = rowButtons();
    expect(buttons, 'one Reassign stage owner button in the SLA attempts section').toHaveLength(1);
    const row = buttons[0].closest('tr');
    expect(row, 'the button sits in a table row').not.toBeNull();
    expect(squash(row.textContent)).toContain(squash('QA Lead Review'));
    expect(squash(row.textContent)).toContain('Open');
    // The closed QAS Submission row offers nothing.
    const closedRow = [...slaSection().querySelectorAll('tr')].find((tr) => squash(tr.textContent).includes(squash('QAS Submission')));
    expect(closedRow).toBeTruthy();
    expect(within(closedRow).queryByRole('button', { name: ENTRY })).toBeNull();

    const spy = await dialogSpy();
    const callsBefore = spy.mock.calls.length;
    await page.user.click(buttons[0]);
    await settle(20);
    expect(reassignDialog(), 'the Reassign stage owner dialog').not.toBeNull();
    expect(spy.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(spy.mock.calls.at(-1)[0].evaluation.id).toBe(EVAL_ID);
    expect(pageMode()).toBe('review');
  });
  // @spec UI-PAGE-RECORD-039
  it('shows the row control as the one word "Reassign" on one line, its accessible name still "Reassign stage owner"', async () => {
    await open('qa_lead', poolReview({ allowedActions: [...REVIEW_ACTIONS, REASSIGN_ENTRY] }));
    const [button] = rowButtons();
    expect(button, 'the row control is found by its accessible name').toBeTruthy();
    expect(squash(button.textContent)).toBe('Reassign');
    expect(button.className).toContain('whitespace-nowrap');
    expect(button.className).not.toContain('whitespace-normal');
  });

});

describe('the offer follows allowedActions only', () => {
  // @spec SLA-UI-005, UI-PAGE-RECORD-039
  it('offers no reassignment, in More actions or on the SLA attempts row, while allowedActions lacks reassignSlaOwner, though an attempt is open', async () => {
    const page = await open('qa_lead', poolReview({ allowedActions: [...REVIEW_ACTIONS] }));
    expect(pageMode()).toBe('review');
    expect(await menuEntries(page.user)).not.toContain(squash(ENTRY));
    expect(rowButtons()).toHaveLength(0);
  });

  // @spec SLA-UI-005, UI-PAGE-RECORD-039
  it('offers reassignment as soon as a new read adds reassignSlaOwner, and withdraws it when a read drops it', async () => {
    const page = await open('administrator', poolReview({ allowedActions: [] }));
    expect(await menuEntries(page.user)).not.toContain(squash(ENTRY));
    expect(rowButtons()).toHaveLength(0);

    await page.replaceRecord(poolReview({ version: 8, allowedActions: [REASSIGN_ENTRY] }));
    expect(await menuEntries(page.user)).toContain(squash(ENTRY));
    expect(rowButtons()).toHaveLength(1);

    await page.replaceRecord(poolReview({ version: 9, allowedActions: [] }));
    expect(await menuEntries(page.user)).not.toContain(squash(ENTRY));
    expect(rowButtons()).toHaveLength(0);
  });

  // @spec SLA-UI-005, SLA-UI-006
  it('offers reassignment while the owner is invalid, with every eligible owner and the pool as choices', async () => {
    const record = invalidOwnerReview();
    const page = await open('administrator', record);
    expect(await menuEntries(page.user)).toContain(squash(ENTRY));
    expect(rowButtons()).toHaveLength(1);

    await chooseFromMenu(page.user);
    const dialog = reassignDialog();
    expect(dialog).not.toBeNull();
    const options = await ownerOptions(page.user, dialog);
    expect([...options].sort()).toEqual([PEOPLE.qa_lead.name, poolLabel('qa_lead')].sort());
    expect([...options].sort()).toEqual([...ownerChoiceLabels(record, DIRECTORY_ONE_PER_ROLE)].sort());
  });
});
