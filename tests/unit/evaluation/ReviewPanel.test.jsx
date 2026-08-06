// App-level tests for the review decision panel's inputs (build slice 5,
// sub-slice 5b, area A1): src/evaluation/panels/ReviewPanel.jsx on the
// evaluation page in `review` mode, rendered through the shared
// ActionPanel. Close, not escalated takes a comment that is required with
// at least the reported `minLength` whenever the client run of
// `actionRequirements` reports `comment` (High, Critical or overdue);
// Return for rework takes a reason, the rework targets multi-select and the
// "Why is it returned?" group; Assign to Operations takes an assignee
// Combobox of SLA's eligible Operational Personnel and instructions,
// required when `requires.instructions` says so. Each action shows its
// effect summary (decision G121: the opened stage's allowance comes from
// `GET /api/program-sla-configs?programCode=` through `allowanceFor`).
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths
// below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: items 3, 4 (the client run of actionRequirements), 6 and 7 and the
// Review row of the panel table; Return reason codes, first item), the
// evaluation-workflow design (`closeNotEscalated` comment rule,
// `assignToOperations` instructions rule, `allowedActions[].requires`), the
// SLA design (`eligibleOwnersFor`, `allowanceFor`, `actionRequirements`), the
// design-system design (Combobox for searchable lists; Textarea for every
// multiline field) and decisions G107 and G121 in
// docs/research/slice5/decisions-5.md.
//
// Contract choices where no design fixes the detail: the inputs are labelled
// "Comment", "Reason", "Rework targets", "Assignee" and "Instructions"; the
// "Why is it returned?" group is a fieldset (role group) named by that
// legend; the Assign to Operations summary names the assignee as the
// directory gives the name.
//
// Partial in 5b: UI-PAGE-PANEL-016 (the coaching and verification summaries,
// slice 6), SLA-UI-006 (the Reassign dialog, slice 7), UI-DS-FORM-007 and
// UI-DS-FORM-023 (the later panels and dialogs).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT);
// the open QA Lead Review attempt is due at 18:00 EDT, so no breach
// documentation is needed. The client directory is the bootstrap's users
// (bootstrapWithDirectory of the QA Lead plus the fixtures' DIRECTORY).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { allowanceFor, eligibleOwnersFor } from '../../../src/domain/sla.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import {
  activeAttemptOf,
  DIRECTORY,
  mainRegion,
  PEOPLE,
  scoredContent,
  squash,
  storedAttempt,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Allowances that differ from every default, so a summary can only show them by reading the configuration.
const SLA_ALLOWANCES = Object.freeze({ ...PROGRAM_SLA_CONFIG.allowancesBusinessHours, qas_rework: 6, ops_coaching: 12 });

// Every fake API of this file also answers the program SLA configuration read (G121); while
// slaConfigRead.fails is set it answers 500 INTERNAL_ERROR instead (a failure of that read alone: a
// STORE_UNAVAILABLE answer to any read moves the whole client to Store unavailable, DATA's Boot rules);
// while slaConfigRead.pending is set it never answers.
const slaConfigRead = vi.hoisted(() => ({ fails: false, pending: false }));
vi.mock('../../helpers/server/boot-fake-api.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { PROGRAM_SLA_CONFIG: config } = await import('../../helpers/server/sla-close-fixtures.js');
  const allowances = { ...config.allowancesBusinessHours, qas_rework: 6, ops_coaching: 12 };
  return {
    ...actual,
    createFakeApi(...args) {
      const fake = actual.createFakeApi(...args);
      fake.on('GET', '/api/program-sla-configs', () =>
        slaConfigRead.pending
          ? actual.hang()
          : slaConfigRead.fails
          ? actual.replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.')
          : actual.reply(200, {
          data: [{ ...config, programCode: 'HAVEN', allowancesBusinessHours: allowances }],
          meta: { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextCursor: null },
        }),
      );
      return fake;
    },
  };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const REVIEW_ACTIONS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);
const CLIENT_DIRECTORY = bootstrapWithDirectory(authMeFor('qa_lead'), DIRECTORY).data.users;
const NINE_CHARS = '  Too short  ';
const TEN_CHARS = 'Minor gaps';
const INSTRUCTIONS = 'Coach on asking about missed appointments before closing the call.';

const RETURN_REASON_OPTIONS = Object.freeze([
  { code: 'rating_too_high', label: 'Rating too high' },
  { code: 'rating_too_low', label: 'Rating too low' },
  { code: 'evidence_missing', label: 'Evidence missing' },
]);

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/** The entries the server builds for a QA Lead on a submitted record of `severity` (EVAL's rules). */
function reviewEntries(severity) {
  const high = severity === 'high' || severity === 'critical';
  return [
    entry('closeNotEscalated', { comment: high }, high ? 10 : null),
    entry('returnForRework', { reason: true, returnReasonCodes: true }),
    entry('assignToOperations', { instructions: high }),
  ];
}

/**
 * A submitted record awaiting QA Lead review, read by the QA Lead at version 7, its open QA Lead Review
 * attempt snapshotting `severity` (High through RF-04 by default; Medium drops the flag).
 */
function reviewRecord({ severity = 'high', allowedActions } = {}) {
  const review = { ...storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null }), effectiveSeveritySnapshot: severity };
  const medium = severity === 'medium';
  return submittedForReview({
    ...(medium ? { content: scoredContent({ flags: {} }), effectiveSeverity: 'medium' } : {}),
    slaAttempts: [
      storedAttempt({
        n: 1,
        stageType: 'qas_submission',
        owner: PEOPLE.qas,
        startedAtIso: '2026-10-02T13:00:00.000Z',
        dueSoonAtIso: '2026-10-02T17:30:00.000Z',
        deadlineIso: '2026-10-02T22:00:00.000Z',
        followUpAtIso: '2026-10-02T23:00:00.000Z',
        closedAtIso: '2026-10-02T17:00:00.000Z',
      }),
      review,
    ],
    activeAttempt: activeAttemptOf(review),
    allowedActions: allowedActions ?? reviewEntries(severity),
    returnReasonOptions: RETURN_REASON_OPTIONS.map((o) => ({ ...o })),
  });
}

afterEach(() => {
  slaConfigRead.fails = false;
  slaConfigRead.pending = false;
  closeScoringForm();
});

async function open(record) {
  const page = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record] });
  await settle(40);
  return page;
}

function reviewPanel() {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name: 'Review decision' });
  const panel = heading?.closest('[data-shortcut-region]') ?? null;
  expect(panel, 'the review decision panel').not.toBeNull();
  return panel;
}

function isDisabled(button) {
  return button.disabled || button.getAttribute('aria-disabled') === 'true';
}

async function choose(user, action) {
  await user.click(within(reviewPanel()).getByRole('radio', { name: ACTION_LABELS[action] }));
  await settle(20);
}

function primaryButton(action) {
  return within(reviewPanel()).getByRole('button', { name: ACTION_LABELS[action] });
}

function textbox(name) {
  return within(reviewPanel()).getByRole('textbox', { name });
}

async function typeText(user, name, text) {
  const control = textbox(name);
  await user.clear(control);
  if (text) await user.type(control, text);
  await settle(20);
}

/** Open a Combobox, read its option names, and close it again. */
async function optionNames(user, combobox) {
  await user.click(combobox);
  await settle(10);
  const names = within(document.body)
    .getAllByRole('option')
    .map((option) => squash(option.textContent));
  await user.keyboard('{Escape}');
  await settle(10);
  return names;
}

async function chooseOption(user, combobox, name) {
  await user.click(combobox);
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name }));
  await settle(20);
}

// ---------------------------------------------------------------------------

describe('Close, not escalated', () => {
  // @spec UI-PAGE-PANEL-021, UI-PAGE-PANEL-018
  it('requires a comment of at least 10 characters after trimming on a High record', async () => {
    const page = await open(reviewRecord({ severity: 'high' }));
    await choose(page.user, 'closeNotEscalated');
    const comment = textbox(/^Comment/i);
    expect(comment.tagName).toBe('TEXTAREA');
    expect(isDisabled(primaryButton('closeNotEscalated')), 'empty comment').toBe(true);

    await typeText(page.user, /^Comment/i, NINE_CHARS);
    expect(isDisabled(primaryButton('closeNotEscalated')), 'nine characters after trimming').toBe(true);

    await typeText(page.user, /^Comment/i, TEN_CHARS);
    expect(isDisabled(primaryButton('closeNotEscalated')), 'ten characters').toBe(false);
  });

  // @spec UI-PAGE-PANEL-021
  it('requires the comment whenever the client run of actionRequirements reports it, even when the read-time requires did not', async () => {
    // A stale read: the entry says no comment, but the open review attempt snapshots High.
    const stale = reviewRecord({
      severity: 'high',
      allowedActions: [entry('closeNotEscalated'), entry('returnForRework', { reason: true, returnReasonCodes: true }), entry('assignToOperations')],
    });
    const page = await open(stale);
    await choose(page.user, 'closeNotEscalated');
    expect(isDisabled(primaryButton('closeNotEscalated'))).toBe(true);
    expect(textbox(/^Comment/i)).toHaveAccessibleDescription(/At least 10 characters/i);
    await typeText(page.user, /^Comment/i, TEN_CHARS);
    expect(isDisabled(primaryButton('closeNotEscalated'))).toBe(false);
  });

  // @spec UI-PAGE-PANEL-021, UI-PAGE-PANEL-018
  it('leaves the comment optional on a Medium record reviewed on time', async () => {
    const page = await open(reviewRecord({ severity: 'medium' }));
    await choose(page.user, 'closeNotEscalated');
    expect(textbox(/^Comment/i)).toHaveValue('');
    expect(textbox(/^Comment/i)).not.toHaveAccessibleDescription(/At least 10 characters/i);
    expect(isDisabled(primaryButton('closeNotEscalated'))).toBe(false);
  });

  // @spec UI-PAGE-PANEL-016, UI-PAGE-PANEL-041
  it('summarizes the close: "Closes {ID} as not escalated. Version {n} counts in quality reporting and recurrence."', async () => {
    const page = await open(reviewRecord({ severity: 'medium' }));
    await choose(page.user, 'closeNotEscalated');
    expect(squash(reviewPanel().textContent)).toContain(squash(`Closes ${EVAL_ID} as not escalated. Version 1 counts in quality reporting and recurrence.`));
  });
});

describe('Return for rework', () => {
  // @spec UI-PAGE-PANEL-022, UI-DS-FORM-007
  it('offers a reason Textarea, a rework targets multi-select of rubric codes and header fields, and the "Why is it returned?" group under the targets', async () => {
    const page = await open(reviewRecord());
    await choose(page.user, 'returnForRework');
    const panel = reviewPanel();

    expect(textbox(/^Reason/i).tagName).toBe('TEXTAREA');

    const targets = within(panel).getByRole('combobox', { name: /^Rework targets/i });
    await page.user.click(targets);
    await settle(10);
    const listbox = within(document.body).getByRole('listbox');
    expect(listbox).toHaveAttribute('aria-multiselectable', 'true');
    const names = within(listbox)
      .getAllByRole('option')
      .map((option) => squash(option.textContent));
    for (const code of ['L1', 'L2', 'L3']) expect(names.some((name) => name.startsWith(code)), `rubric ${code}`).toBe(true);
    expect(names.some((name) => !/^L\d/.test(name)), 'at least one header field').toBe(true);
    await page.user.keyboard('{Escape}');
    await settle(10);

    const group = within(reviewPanel()).getByRole('group', { name: /Why is it returned\?/ });
    expect(Boolean(targets.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING), 'the group comes under the targets').toBe(true);
  });

  // @spec UI-PAGE-PANEL-016, UI-PAGE-PANEL-040
  it("summarizes the return with the assigned QAS, the chosen reason and the QAS Rework allowance read from the program's SLA configuration", async () => {
    const hours = allowanceFor('qas_rework', 'high', { allowancesBusinessHours: SLA_ALLOWANCES });
    expect(hours).toBe(6);

    const page = await open(reviewRecord());
    await choose(page.user, 'returnForRework');
    const group = within(reviewPanel()).getByRole('group', { name: /Why is it returned\?/ });
    await chooseOption(page.user, within(group).getByRole('combobox', { name: /Whole evaluation/ }), 'Evidence missing');

    const name = PEOPLE.qas.name;
    const summary = squash(`Returns ${EVAL_ID} to ${name} for rework (Evidence missing) and starts QAS Rework (${hours} business hours). ${name} is notified.`);
    expect(squash(reviewPanel().textContent)).toContain(summary);
    const button = primaryButton('returnForRework');
    const summaryNode = [...reviewPanel().querySelectorAll('*')].find((el) => squash(el.textContent) === summary);
    expect(summaryNode, 'the summary element').toBeTruthy();
    expect(Boolean(summaryNode.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING), 'the summary sits above the button').toBe(true);
  });
});

describe('Assign to Operations', () => {
  // @spec UI-PAGE-PANEL-023, SLA-UI-006, UI-DS-FORM-023
  it("offers an assignee Combobox of exactly the Operational Personnel that eligibleOwnersFor(evaluation, 'ops_coaching', directory) lists", async () => {
    const record = reviewRecord();
    const expected = eligibleOwnersFor(record, 'ops_coaching', CLIENT_DIRECTORY).map((owner) => squash(owner.ownerNameSnapshot));
    expect(expected).toContain(squash(PEOPLE.ops_personnel.name));

    const page = await open(record);
    await choose(page.user, 'assignToOperations');
    const assignee = within(reviewPanel()).getByRole('combobox', { name: /^Assignee/i });
    expect(assignee).toHaveAttribute('data-slot', 'combobox-trigger');

    await page.user.click(assignee);
    await settle(10);
    expect(document.querySelector('[data-slot="combobox-search"]'), 'the searchable Combobox list').not.toBeNull();
    await page.user.keyboard('{Escape}');
    await settle(10);

    const offered = await optionNames(page.user, assignee);
    expect(offered).toEqual(expected);
    expect(offered).not.toContain(squash(PEOPLE.qas.name));
    expect(offered).not.toContain(squash(PEOPLE.qa_lead.name));
    expect(offered).not.toContain(squash(PEOPLE.ops_lead.name));
  });

  // @spec UI-PAGE-PANEL-024, UI-PAGE-PANEL-007, UI-DS-FORM-007
  it('requires instructions when the entry requires them (High), with a hint, and enables the button once they are given', async () => {
    const page = await open(reviewRecord({ severity: 'high' }));
    await choose(page.user, 'assignToOperations');
    await chooseOption(page.user, within(reviewPanel()).getByRole('combobox', { name: /^Assignee/i }), PEOPLE.ops_personnel.name);

    const instructions = textbox(/^Instructions/i);
    expect(instructions.tagName).toBe('TEXTAREA');
    expect(instructions).toHaveAccessibleDescription(/\S/);
    expect(isDisabled(primaryButton('assignToOperations')), 'no instructions yet').toBe(true);

    await typeText(page.user, /^Instructions/i, INSTRUCTIONS);
    expect(isDisabled(primaryButton('assignToOperations'))).toBe(false);
  });

  // @spec UI-PAGE-PANEL-024
  it('leaves the instructions optional when the entry does not require them (Medium)', async () => {
    const page = await open(reviewRecord({ severity: 'medium' }));
    await choose(page.user, 'assignToOperations');
    expect(isDisabled(primaryButton('assignToOperations')), 'no assignee yet').toBe(true);
    await chooseOption(page.user, within(reviewPanel()).getByRole('combobox', { name: /^Assignee/i }), PEOPLE.ops_personnel.name);
    expect(textbox(/^Instructions/i)).toHaveValue('');
    expect(isDisabled(primaryButton('assignToOperations'))).toBe(false);
  });

  // @spec UI-PAGE-PANEL-016, UI-PAGE-PANEL-040
  it("summarizes the assignment with the assignee and the Ops Coaching allowance read from the program's SLA configuration", async () => {
    const record = reviewRecord({ severity: 'medium' });
    const hours = allowanceFor('ops_coaching', 'medium', { allowancesBusinessHours: SLA_ALLOWANCES });
    expect(hours).toBe(12);

    const page = await open(record);
    await choose(page.user, 'assignToOperations');
    await chooseOption(page.user, within(reviewPanel()).getByRole('combobox', { name: /^Assignee/i }), PEOPLE.ops_personnel.name);

    const reads = page.fake.requestsTo('GET', '/api/program-sla-configs');
    expect(reads.length).toBeGreaterThan(0);
    expect(new URLSearchParams(reads.at(-1).query).get('programCode')).toBe('HAVEN');

    const name = PEOPLE.ops_personnel.name;
    expect(squash(reviewPanel().textContent)).toContain(
      squash(`Assigns ${EVAL_ID} to ${name} and starts Ops Coaching (${hours} business hours). ${name} is notified.`),
    );
  });

  // Decision G121: a failed configuration read never blocks the decision; the summary only loses its hours.
  // @spec UI-PAGE-PANEL-040
  it('leaves the hours out of the summary, and nothing else, when the SLA configuration read fails', async () => {
    slaConfigRead.fails = true;
    const page = await open(reviewRecord({ severity: 'medium' }));
    await choose(page.user, 'assignToOperations');
    await chooseOption(page.user, within(reviewPanel()).getByRole('combobox', { name: /^Assignee/i }), PEOPLE.ops_personnel.name);
    await settle(40);

    expect(page.fake.requestsTo('GET', '/api/program-sla-configs').length).toBeGreaterThan(0);
    const name = PEOPLE.ops_personnel.name;
    const text = squash(reviewPanel().textContent);
    expect(text).toContain(squash(`Assigns ${EVAL_ID} to ${name} and starts Ops Coaching. ${name} is notified.`));
    expect(text).not.toMatch(/business hours/);
    expect(isDisabled(primaryButton('assignToOperations'))).toBe(false);
  });

  // @spec UI-PAGE-PANEL-040
  it('leaves the hours out of the summary, and nothing else, while the SLA configuration read is pending', async () => {
    slaConfigRead.pending = true;
    const page = await open(reviewRecord({ severity: 'medium' }));
    await choose(page.user, 'assignToOperations');
    await chooseOption(page.user, within(reviewPanel()).getByRole('combobox', { name: /^Assignee/i }), PEOPLE.ops_personnel.name);
    await settle(40);

    expect(page.fake.requestsTo('GET', '/api/program-sla-configs').length).toBeGreaterThan(0);
    const name = PEOPLE.ops_personnel.name;
    const text = squash(reviewPanel().textContent);
    expect(text).toContain(squash(`Assigns ${EVAL_ID} to ${name} and starts Ops Coaching. ${name} is notified.`));
    expect(text).not.toMatch(/business hours/);
    expect(isDisabled(primaryButton('assignToOperations'))).toBe(false);
  });
});

describe('every review action', () => {
  // @spec UI-PAGE-PANEL-008, UI-DS-FORM-007
  it('renders every text input of the three review actions as a Textarea', async () => {
    const page = await open(reviewRecord());
    for (const action of REVIEW_ACTIONS) {
      await choose(page.user, action);
      const boxes = within(reviewPanel()).queryAllByRole('textbox');
      expect(boxes.length, action).toBeGreaterThan(0);
      for (const box of boxes) expect(box.tagName, action).toBe('TEXTAREA');
    }
  });
});
