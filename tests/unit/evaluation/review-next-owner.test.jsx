// App-level tests for the review panel's next-owner field (build slice 5,
// sub-slice 5b, area A1): Return for rework on the review decision panel
// (src/evaluation/panels/ReviewPanel.jsx through src/evaluation/ActionPanel.jsx)
// shows a next-owner Combobox of the QAS that SLA's
// `eligibleOwnersFor(evaluation, "qas_rework", directory)` lists, sent as
// `nextStageOwnerUserId`, only while the `returnForRework` entry's
// `requires.nextStageOwner` is true or the client run of
// `actionRequirements` reports `nextStageOwner` (the default QAS Rework
// owner is no longer eligible), and never otherwise.
//
// Decision G125 (docs/research/slice5/decisions-5.md): the seed holds no
// submitted record whose assigned QAS is inactive before the slice-10 user
// lifecycle, so the branch is proven here on fixture records; the Playwright
// scenario joins the slice-10 list. UI-PAGE-PANEL-015, EVAL-ACTIONS-013,
// SLA-UI-006 and SLA-UI-017 are [x] (with the coaching return of slice 6,
// the Reopen dialog of slice 10 and that browser scenario).
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 5; Return reason codes), the evaluation-workflow design (the
// `returnForRework` row: optional `nextStageOwnerUserId`, opens `qas_rework`
// for `assignedQasUserId` or the given eligible owner, which becomes
// `assignedQasUserId`) and the SLA design (`defaultOwnerFor` of `qas_rework`:
// the owner of the latest QAS attempt; `eligibleOwnersFor`: active users of
// the stage's role in the program; `actionRequirements` reporting
// `nextStageOwner`).
//
// Contract choices where no design fixes the detail: the next-owner
// Combobox is labelled "New assigned QAS" (the label of the Restore dialog's
// field with the same effect); the reason Textarea is labelled "Reason"; the
// "Why is it returned?" group is a fieldset (role group) whose first row
// (Whole evaluation) holds the first combobox of the group.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT);
// the open QA Lead Review attempt is due at 18:00 EDT, so no breach
// documentation is needed. The client directory is the bootstrap's users
// (bootstrapWithDirectory of the QA Lead plus the fixtures' DIRECTORY, whose
// inactive former QAS is the ineligible default owner).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { actionRequirements, eligibleOwnersFor } from '../../../src/domain/sla.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { activeAttemptOf, DIRECTORY, mainRegion, PEOPLE, squash, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const RETURN_PATH = `/api/evaluations/${EVAL_ID}/actions/returnForRework`;
const NEXT_OWNER = /^New assigned QAS/i;
const FORMER_QAS = DIRECTORY.find((u) => u.role === 'qas' && u.status === 'inactive');
const CLIENT_DIRECTORY = bootstrapWithDirectory(authMeFor('qa_lead'), DIRECTORY).data.users;
const QA_LEAD_ACTOR = authMeFor('qa_lead').data.user;
const REASON = 'The L2 rating needs the evidence timestamp from the call.';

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

/**
 * A submitted High record awaiting QA Lead review, read by the QA Lead at version 7.
 *   qas             the assigned QAS, who also owned the QAS Submission attempt (the default QAS Rework
 *                   owner); FORMER_QAS makes that owner ineligible.
 *   nextStageOwner  the `returnForRework` entry's read-time `requires.nextStageOwner`.
 */
function reviewRecord({ qas = PEOPLE.qas, nextStageOwner = false } = {}) {
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null });
  return submittedForReview({
    assignedQasUserId: qas.id,
    slaAttempts: [
      storedAttempt({
        n: 1,
        stageType: 'qas_submission',
        owner: qas,
        startedAtIso: '2026-10-02T13:00:00.000Z',
        dueSoonAtIso: '2026-10-02T17:30:00.000Z',
        deadlineIso: '2026-10-02T22:00:00.000Z',
        followUpAtIso: '2026-10-02T23:00:00.000Z',
        closedAtIso: '2026-10-02T17:00:00.000Z',
      }),
      review,
    ],
    activeAttempt: activeAttemptOf(review),
    allowedActions: [
      entry('closeNotEscalated', { comment: true }, 10),
      entry('returnForRework', { reason: true, returnReasonCodes: true, nextStageOwner }),
      entry('assignToOperations', { instructions: true }),
    ],
    returnReasonOptions: RETURN_REASON_OPTIONS.map((o) => ({ ...o })),
  });
}

/** The committed return: the record as the QA Lead reads it afterwards. */
function returned(record) {
  return () => reply(200, { data: { ...record, version: 8, status: 'returned', allowedActions: [], activeAttempt: null }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } });
}

afterEach(() => {
  closeScoringForm();
});

async function open(record) {
  const page = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record], actionResponders: { returnForRework: [returned(record)] } });
  await settle(40);
  return page;
}

function reviewPanel() {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name: 'Review decision' });
  const panel = heading?.closest('[data-shortcut-region]') ?? null;
  expect(panel, 'the review decision panel').not.toBeNull();
  return panel;
}

async function choose(user, action) {
  await user.click(within(reviewPanel()).getByRole('radio', { name: ACTION_LABELS[action] }));
  await settle(20);
}

function nextOwnerField() {
  return within(reviewPanel()).queryByRole('combobox', { name: NEXT_OWNER });
}

async function chooseOption(user, combobox, name) {
  await user.click(combobox);
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name }));
  await settle(20);
  await user.keyboard('{Escape}');
  await settle(10);
}

/** Fill the reason and one whole-evaluation return reason, so the return can be sent. */
async function fillReturn(user) {
  const reason = within(reviewPanel()).getByRole('textbox', { name: /^Reason/i });
  await user.type(reason, REASON);
  await settle(20);
  const group = within(reviewPanel()).getByRole('group', { name: /Why is it returned\?/ });
  await chooseOption(user, within(group).getAllByRole('combobox')[0], 'Evidence missing');
}

async function send(page) {
  await page.user.click(within(reviewPanel()).getByRole('button', { name: ACTION_LABELS.returnForRework }));
  await settle(40);
  return page.fake.requestsTo('POST', RETURN_PATH);
}

// ---------------------------------------------------------------------------

describe('the next-owner field on Return for rework', () => {
  // @spec UI-PAGE-PANEL-015, SLA-UI-006, SLA-UI-017, EVAL-ACTIONS-013, UI-DS-FORM-023
  it('offers the eligible QAS of the program while requires.nextStageOwner is true, and sends the choice as nextStageOwnerUserId', async () => {
    const record = reviewRecord({ qas: FORMER_QAS, nextStageOwner: true });
    const expected = eligibleOwnersFor(record, 'qas_rework', CLIENT_DIRECTORY).map((owner) => squash(owner.ownerNameSnapshot));
    expect(expected).toContain(squash(PEOPLE.qas.name));
    expect(expected).not.toContain(squash(FORMER_QAS.name));

    const page = await open(record);
    await choose(page.user, 'returnForRework');
    const field = nextOwnerField();
    expect(field, 'the next-owner Combobox').not.toBeNull();
    expect(field).toHaveAttribute('data-slot', 'combobox-trigger');

    await page.user.click(field);
    await settle(10);
    const offered = within(document.body)
      .getAllByRole('option')
      .map((option) => squash(option.textContent));
    expect(offered).toEqual(expected);
    expect(offered).not.toContain(squash(PEOPLE.qa_lead.name));
    expect(offered).not.toContain(squash(PEOPLE.ops_personnel.name));
    await page.user.keyboard('{Escape}');
    await settle(10);

    await chooseOption(page.user, nextOwnerField(), PEOPLE.qas.name);
    await fillReturn(page.user);
    const sent = await send(page);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, reason: REASON, nextStageOwnerUserId: PEOPLE.qas.id });
  });

  // @spec UI-PAGE-PANEL-015
  it('shows the field when the client run of actionRequirements reports nextStageOwner, even though the read-time requires did not', async () => {
    const record = reviewRecord({ qas: FORMER_QAS, nextStageOwner: false });
    expect(actionRequirements(record, 'returnForRework', QA_LEAD_ACTOR, START_ISO, CLIENT_DIRECTORY).nextStageOwner).toBe(true);

    const page = await open(record);
    await choose(page.user, 'returnForRework');
    expect(nextOwnerField(), 'the next-owner Combobox').not.toBeNull();
  });

  // @spec EVAL-ACTIONS-013, SLA-UI-017, UI-PAGE-PANEL-015
  it('does not offer the field while the default owner is eligible, and sends no nextStageOwnerUserId', async () => {
    const record = reviewRecord({ qas: PEOPLE.qas, nextStageOwner: false });
    expect(actionRequirements(record, 'returnForRework', QA_LEAD_ACTOR, START_ISO, CLIENT_DIRECTORY).nextStageOwner).toBe(false);

    const page = await open(record);
    await choose(page.user, 'returnForRework');
    expect(nextOwnerField()).toBeNull();

    await fillReturn(page.user);
    const sent = await send(page);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toHaveProperty('nextStageOwnerUserId');
  });

  // @spec SLA-UI-017, UI-PAGE-PANEL-015
  it('never offers the field on Close, not escalated or Assign to Operations, which open no QAS stage', async () => {
    const page = await open(reviewRecord({ qas: FORMER_QAS, nextStageOwner: true }));
    for (const action of ['closeNotEscalated', 'assignToOperations']) {
      await choose(page.user, action);
      expect(nextOwnerField(), action).toBeNull();
    }
  });
});
