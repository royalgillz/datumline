// App-level tests for the Reassign stage owner dialog (build slice 7,
// sub-slice 7a, area A3): src/evaluation/dialogs/ReassignStageOwnerDialog.jsx
// opened from the evaluation page's More actions menu. Covered here: the
// owner choices (SLA's eligibleOwnersFor for the open attempt's stage
// without the current owner, the pool option labelled "QA Lead pool"), the
// empty-choice line with the send held, the reason input held to 10 trimmed
// characters with the server's words, "The deadline stays {deadline}." in
// the attempt's calendar zone beside the open attempt's SlaChip, no breach
// fields, and the send on the "Reassign" button with no further
// confirmation and the request body `{ baseVersion, attemptId, newOwner:
// { ownerKind, ownerUserId }, reason }`. The entry points (More actions in
// every mode and on the QA Lead draft summary, the SLA attempts row, the
// offer following `allowedActions`) are reassign-entry-points.test.jsx; the
// send results are reassign-results.test.jsx (A4); the guard registration is
// tests/unit/shell/reassign-dirty-registry.test.jsx (A5).
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7a pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice7/`
// segment (G173), so the imports and vi.mock paths below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Dialogs
// from More actions: Reassign stage owner; Confirmation policy), the SLA
// design (Reassignment: `eligibleOwnersFor`, the request body, the
// 10-character reason and the server's message "Explain the reassignment in
// at least 10 characters."; reassignment keeps the deadline) and decisions
// G154 (no breach fields, the SlaChip beside the deadline sentence), G155
// (module and props), G156 (current owner left out, "QA Lead pool", the
// empty-choice line "No other eligible owner for {stage label} in
// {program}." with the send disabled, the button "Reassign", the request
// checked by `reassignSlaOwnerRequestSchema`) and G160 (one user per role in
// the seed) in docs/research/slice7/decisions-7.md.
//
// The current-owner exclusion, the empty-choice line and the reason minimum
// are G156's new UI-PAGE-DIALOG specs, which the 7a pre-flight adds to
// evaluation-page-specs.md; until their IDs exist those tests cite
// UI-PAGE-DIALOG-010 and SLA-UI-006, and the pre-flight adds the new IDs to
// their annotations. Markers (G174): DIALOG-010 and DIALOG-011 close at the
// 7a close; SLA-UI-006 and CONFIRM-006 at the slice-10 close (the Restore
// and Reopen next-owner halves, the Reopen and correction dialogs); all four
// are [x].
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in `role`, serves the record reads from
// `server.records` and takes the record actions from `server.actionQueues`.
// Fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the open attempts
// are on track. The user directory the dialog reads is the bootstrap's
// `users` (IAM's directory projection, as the other dialogs read it):
// DIRECTORY (one active user per role plus an inactive former QAS), widened
// for a test by `directory.extra` through the bootstrapWithDirectory mock
// below to DIRECTORY_TWO_PER_ROLE of tests/helpers/ui/reassign-projections.js.
//
// DOM contract: the header button "More actions" opens a menu (role menu)
// whose entry "Reassign stage owner" (ACTION_LABELS.reassignSlaOwner) opens
// the dialog, a role dialog holding the primary button named exactly
// "Reassign" and "Cancel"; the owner choice is the dialog's only combobox
// (UI-DS Combobox, options role option in a popover); the reason is the
// textbox whose name contains "Reason"; the open attempt's chip carries
// data-slot="sla-chip".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { reassignSlaOwnerRequestSchema } from '../../../src/domain/schemas/sla.js';
import { formatDateTime } from '../../../src/ui/format.js';
import { ACTION_LABELS, poolLabel } from '../../../src/ui/labels.js';
import { deferred, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { pageHeader, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CALENDARS,
  DIRECTORY_ONE_PER_ROLE,
  DIRECTORY_TWO_PER_ROLE,
  namedReview,
  OPEN_TIMES,
  OUT_OF_SCOPE_USERS,
  opsCoachingRecord,
  ownerChoiceLabels,
  PEOPLE,
  poolReview,
  SECOND_USERS,
} from '../../helpers/ui/reassign-projections.js';
import { chooseOption, closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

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
const MENU_ENTRY = ACTION_LABELS.reassignSlaOwner;
const REASON = 'The QA Lead pool is short this week; moving the review to a named lead.';
const SHORT_REASON = '   Too short   ';
const REASON_MESSAGE = 'Explain the reassignment in at least 10 characters.';
const QA_LEAD_POOL = poolLabel('qa_lead');

let current = null;

afterEach(() => {
  closeScoringForm();
  directory.extra = [];
  current = null;
});

function useTwoPerRole() {
  directory.extra = DIRECTORY_TWO_PER_ROLE.filter((u) => !DIRECTORY_ONE_PER_ROLE.some((d) => d.id === u.id));
}

/** A responder that stores `record` as the server's current version and answers 200 with it. */
function commit(record) {
  return () => {
    current.server.records.set(record.id, record);
    current.server.storeRev += 1;
    return reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: current.server.storeRev } });
  };
}

async function open(role, record, actionResponders = {}) {
  current = await openScoringForm({ role, hash: HASH, records: [record], actionResponders });
  await settle(40);
  return current;
}

/** Choose Reassign stage owner from the header's More actions menu and return the dialog. */
async function openReassignDialog(user) {
  const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: MENU_ENTRY }));
  await settle(20);
  const dialog = reassignDialog();
  expect(dialog, 'the Reassign stage owner dialog').not.toBeNull();
  return dialog;
}

function reassignDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name: 'Reassign' })) ?? null;
}

function ownerField(dialog) {
  const boxes = within(dialog).getAllByRole('combobox');
  expect(boxes, 'the owner choice is the only combobox in the dialog').toHaveLength(1);
  return boxes[0];
}

/** Open the owner combobox and return the labels of its options, in order. */
async function ownerOptions(user, dialog) {
  await user.click(ownerField(dialog));
  await settle(10);
  return screen.queryAllByRole('option').map((o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim());
}

async function typeReason(user, dialog, text) {
  await user.click(within(dialog).getByRole('textbox', { name: /reason/i }));
  await user.paste(text);
  await settle(10);
}

async function clickReassign(user, dialog) {
  await user.click(within(dialog).getByRole('button', { name: 'Reassign' }));
  await settle(40);
}

function reassigns(page) {
  return page.fake.requestsTo('POST', REASSIGN_PATH);
}

const sorted = (list) => [...list].sort();

describe('the owner choices', () => {
  // @spec UI-PAGE-DIALOG-010, SLA-UI-006, UI-PAGE-DIALOG-017
  it('offers the named QA Lead and not the QA Lead pool that owns the open QA Lead Review attempt, with a reason input', async () => {
    const record = poolReview();
    const page = await open('administrator', record);
    const dialog = await openReassignDialog(page.user);
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toBeTruthy();
    const options = await ownerOptions(page.user, dialog);
    expect(options).toEqual([PEOPLE.qa_lead.name]);
    expect(options).toEqual(ownerChoiceLabels(record, DIRECTORY_ONE_PER_ROLE));
  });

  // @spec UI-PAGE-DIALOG-010, SLA-UI-006, UI-PAGE-DIALOG-017
  it('offers the QA Lead pool, labelled "QA Lead pool" and never by its raw key, when the named QA Lead owns the attempt', async () => {
    const record = namedReview({ owner: PEOPLE.qa_lead });
    const page = await open('administrator', record);
    const dialog = await openReassignDialog(page.user);
    const options = await ownerOptions(page.user, dialog);
    expect(options).toEqual([QA_LEAD_POOL]);
    expect(options).toEqual(ownerChoiceLabels(record, DIRECTORY_ONE_PER_ROLE));
    expect(options.join(' ')).not.toMatch(/\bqa_lead\b/);
    expect(dialog.textContent).not.toMatch(/\bqa_lead\b/);
  });

  // @spec UI-PAGE-DIALOG-010, SLA-UI-006, UI-PAGE-DIALOG-017
  it('offers every active QA Lead of the program but the current owner, plus the pool, with two QA Leads in the directory', async () => {
    useTwoPerRole();
    const pooled = poolReview();
    let page = await open('administrator', pooled);
    let options = await ownerOptions(page.user, await openReassignDialog(page.user));
    expect(sorted(options)).toEqual(sorted([PEOPLE.qa_lead.name, SECOND_USERS.qaLeadTwo.name]));
    expect(sorted(options)).toEqual(sorted(ownerChoiceLabels(pooled, DIRECTORY_TWO_PER_ROLE)));
    closeScoringForm();

    const named = namedReview({ owner: PEOPLE.qa_lead });
    page = await open('administrator', named);
    options = await ownerOptions(page.user, await openReassignDialog(page.user));
    expect(sorted(options)).toEqual(sorted([SECOND_USERS.qaLeadTwo.name, QA_LEAD_POOL]));
    expect(sorted(options)).toEqual(sorted(ownerChoiceLabels(named, DIRECTORY_TWO_PER_ROLE)));
  });

  // @spec UI-PAGE-DIALOG-010, SLA-UI-006, UI-PAGE-DIALOG-017
  it('offers only the active Operational Personnel users of the program other than the owner on an Ops Coaching attempt, and no pool', async () => {
    useTwoPerRole();
    const record = opsCoachingRecord();
    const page = await open('ops_lead', record);
    const options = await ownerOptions(page.user, await openReassignDialog(page.user));
    expect(options).toEqual([SECOND_USERS.opsTwo.name]);
    expect(options).toEqual(ownerChoiceLabels(record, DIRECTORY_TWO_PER_ROLE));
    for (const left of [PEOPLE.ops_personnel.name, OUT_OF_SCOPE_USERS.opsNorth.name, OUT_OF_SCOPE_USERS.opsInactive.name, poolLabel('ops_personnel')]) {
      expect(options, `${left} is not offered`).not.toContain(left);
    }
  });
});

describe('no other eligible owner', () => {
  // @spec UI-PAGE-DIALOG-010, SLA-UI-006, UI-PAGE-DIALOG-018
  it('says "No other eligible owner for Ops Coaching in Haven." in an info Banner, with no owner or reason field and Close as its only button', async () => {
    const page = await open('ops_lead', opsCoachingRecord(), { reassignSlaOwner: [deferred()] });
    const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
    trigger.focus();
    await page.user.keyboard('{Enter}');
    await settle(20);
    await page.user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: MENU_ENTRY }));
    await settle(20);
    const dialog = screen.getByRole('dialog', { name: MENU_ENTRY });
    const banner = within(dialog).getByRole('status');
    expect(squash(banner.textContent)).toContain(squash('No other eligible owner for Ops Coaching in Haven.'));
    expect(squash(banner.textContent)).toContain(squash('The stage stays with its current owner.'));
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Reassign' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull();
    const close = within(dialog).getAllByRole('button', { name: 'Close' });
    // The footer's Close; the Dialog's own close icon carries the same name.
    expect(close.length).toBeGreaterThanOrEqual(1);
    // The deadline sentence stays: the reader learns what holds while the stage cannot move.
    expect(squash(dialog.textContent)).toContain(squash('The deadline stays'));

    // Nothing typed, nothing to guard: Close shuts the dialog with no leave confirmation and no send.
    await page.user.click(close[close.length - 1]);
    await settle(40);
    expect(screen.queryByRole('dialog', { name: MENU_ENTRY })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(reassigns(page)).toHaveLength(0);
  });
});

describe('the held send', () => {
  // @spec UI-PAGE-DIALOG-019
  it('names "Choose the new owner." in the held line, through the button aria-describedby, while no owner is chosen and the reason is long enough', async () => {
    const page = await open('administrator', poolReview());
    const dialog = await openReassignDialog(page.user);
    await typeReason(page.user, dialog, REASON);
    const send = within(dialog).getByRole('button', { name: 'Reassign' });
    expect(send).toBeDisabled();
    const heldId = send.getAttribute('aria-describedby');
    expect(heldId, 'the held button names why it is held').toBeTruthy();
    const held = squash(document.getElementById(heldId).textContent);
    expect(held).toBe(squash('Reassign is held until: Choose the new owner.'));
  });

  // @spec UI-PAGE-DIALOG-019
  it('lists the owner rule before the reason rule while both are unmet, and drops the owner rule once an owner is chosen', async () => {
    const page = await open('administrator', poolReview());
    const dialog = await openReassignDialog(page.user);
    const send = within(dialog).getByRole('button', { name: 'Reassign' });
    const heldText = () => squash(document.getElementById(send.getAttribute('aria-describedby')).textContent);
    expect(heldText()).toBe(squash(`Reassign is held until: Choose the new owner. ${REASON_MESSAGE}`));
    await chooseOption(page.user, ownerField(dialog), PEOPLE.qa_lead.name);
    await settle(10);
    expect(heldText()).toBe(squash(`Reassign is held until: ${REASON_MESSAGE}`));
    await typeReason(page.user, dialog, REASON);
    expect(send).toBeEnabled();
    expect(send.getAttribute('aria-describedby')).toBeNull();
  });
});

describe('the deadline', () => {
  // @spec UI-PAGE-DIALOG-011
  it('states "The deadline stays {deadline}." in the attempt calendar zone with its zone label, beside the open attempt SlaChip', async () => {
    const page = await open('administrator', poolReview());
    const dialog = await openReassignDialog(page.user);
    const deadline = formatDateTime(OPEN_TIMES.deadlineIso, { timeZone: 'America/New_York' });
    expect(deadline).toMatch(/6:00/);
    expect(deadline).toMatch(/EDT/);
    expect(squash(dialog.textContent)).toContain(squash(`The deadline stays ${deadline}.`));
    expect(dialog.querySelector('[data-slot="sla-chip"]'), 'the open attempt SlaChip').not.toBeNull();
  });

  // @spec UI-PAGE-DIALOG-011
  it('writes the deadline in the zone of the attempt calendar snapshot, not the organization zone', async () => {
    const page = await open('administrator', poolReview({ calendar: CALENDARS.CT }));
    const dialog = await openReassignDialog(page.user);
    const deadline = formatDateTime(OPEN_TIMES.deadlineIso, { timeZone: 'America/Chicago' });
    expect(deadline).toMatch(/5:00/);
    expect(deadline).toMatch(/CDT/);
    expect(squash(dialog.textContent)).toContain(squash(`The deadline stays ${deadline}.`));
  });

  // @spec UI-PAGE-DIALOG-010, UI-PAGE-DIALOG-019
  it('shows no breach fields: owner and reason are the only inputs', async () => {
    const page = await open('administrator', poolReview());
    const dialog = await openReassignDialog(page.user);
    ownerField(dialog);
    expect(within(dialog).getAllByRole('textbox')).toHaveLength(1);
    expect(within(dialog).queryByRole('combobox', { name: /breach category/i })).toBeNull();
    expect(dialog.textContent).not.toMatch(/breach/i);
  });
});

describe('the send', () => {
  // @spec UI-PAGE-CONFIRM-006, UI-PAGE-DIALOG-010
  it('sends once on Reassign with no further confirmation: the bound version, the open attemptId, the chosen user and the reason', async () => {
    const record = poolReview();
    const gate = deferred();
    const page = await open('administrator', record, { reassignSlaOwner: [gate] });
    const dialog = await openReassignDialog(page.user);
    await chooseOption(page.user, ownerField(dialog), PEOPLE.qa_lead.name);
    await typeReason(page.user, dialog, REASON);
    expect(reassigns(page)).toHaveLength(0);

    await clickReassign(page.user, dialog);
    expect(reassigns(page)).toHaveLength(1);
    // No ConfirmDialog followed the click: this dialog is the only one open.
    expect([...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')]).toEqual([dialog]);
    const body = reassigns(page)[0].body;
    expect(body).toEqual({
      baseVersion: record.version,
      attemptId: record.activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: PEOPLE.qa_lead.id },
      reason: REASON,
    });
    expect(reassignSlaOwnerRequestSchema.safeParse(body).success).toBe(true);

    gate.release(commit({ ...record, version: record.version + 1 }));
    await settle(40);
    expect(reassigns(page)).toHaveLength(1);
  });

  // @spec UI-PAGE-CONFIRM-006, UI-PAGE-DIALOG-010
  it('sends the QA Lead pool as ownerKind role_pool with a null ownerUserId', async () => {
    const record = namedReview({ owner: PEOPLE.qa_lead });
    const gate = deferred();
    const page = await open('administrator', record, { reassignSlaOwner: [gate] });
    const dialog = await openReassignDialog(page.user);
    await chooseOption(page.user, ownerField(dialog), QA_LEAD_POOL);
    await typeReason(page.user, dialog, REASON);
    await clickReassign(page.user, dialog);
    expect(reassigns(page)).toHaveLength(1);
    const body = reassigns(page)[0].body;
    expect(body.newOwner).toEqual({ ownerKind: 'role_pool', ownerUserId: null });
    expect(body.attemptId).toBe(record.activeAttempt.attemptId);
    expect(reassignSlaOwnerRequestSchema.safeParse(body).success).toBe(true);
    gate.release(commit({ ...record, version: record.version + 1 }));
    await settle(40);
  });

  // @spec UI-PAGE-DIALOG-010, UI-PAGE-DIALOG-019
  it('holds a reason under 10 characters after trimming with the server words, then sends once the reason is long enough', async () => {
    const record = poolReview();
    const gate = deferred();
    const page = await open('administrator', record, { reassignSlaOwner: [gate] });
    const dialog = await openReassignDialog(page.user);
    await chooseOption(page.user, ownerField(dialog), PEOPLE.qa_lead.name);
    await typeReason(page.user, dialog, SHORT_REASON);
    await page.user.click(within(dialog).getByRole('button', { name: 'Reassign' }));
    await settle(40);
    expect(reassigns(page)).toHaveLength(0);
    expect(squash(dialog.textContent)).toContain(squash(REASON_MESSAGE));

    await typeReason(page.user, dialog, ' about the call audio review backlog.');
    await clickReassign(page.user, dialog);
    expect(reassigns(page)).toHaveLength(1);
    expect(reassigns(page)[0].body.reason.trim().length).toBeGreaterThanOrEqual(10);
    gate.release(commit({ ...record, version: record.version + 1 }));
    await settle(40);
  });
});
