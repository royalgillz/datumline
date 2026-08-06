// App-level tests for the verification panel's next-owner field (build slice
// 6, sub-slice 6a, area A4): Return to Operations on the verification panel
// (src/evaluation/panels/VerificationPanel.jsx through
// src/evaluation/ActionPanel.jsx) shows a next-owner Combobox of the
// Operational Personnel that SLA's
// `eligibleOwnersFor(evaluation, "ops_coaching", directory)` lists, sent as
// `nextStageOwnerUserId`, only while the `returnCoaching` entry's
// `requires.nextStageOwner` is true or the client run of
// `actionRequirements` reports `nextStageOwner` (the default Ops Coaching
// owner, the owner of the latest `ops_coaching` attempt, is no longer
// eligible), and never otherwise.
//
// Decision G150 (docs/research/slice6/decisions-6.md): the seed holds no
// coaching_delivered record whose Operational Personnel user is inactive
// before the slice-10 user lifecycle, so the branch is proven here on fixture
// records and in tests/api/evaluations/return-coaching-next-owner.test.js;
// the Playwright scenario joins the slice-10 list. UI-PAGE-PANEL-015,
// EVAL-ACTIONS-013, SLA-UI-006 and SLA-UI-017 are [x] (with the Reopen dialog
// of slice 10 and the reassignment choices of slice 7); UI-DS-FORM-023 stays
// [ ] for slice 11 (G148).
//
// Staged under tests/_pending/slice6/unit/evaluation/ (G147); the 6a
// pre-flight moves it unchanged to tests/unit/evaluation/, so the imports and
// vi.mock paths below are relative to that final place. The pattern is
// tests/unit/evaluation/review-next-owner.test.jsx.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 5; the Verification row), the evaluation-workflow design (the
// `returnCoaching` row: optional `nextStageOwnerUserId`, reopens
// `ops_coaching` for `assignedOpsUserId` or the given eligible owner, who
// becomes `assignedOpsUserId`) and the SLA design (`defaultOwnerFor` of
// `ops_coaching`; `eligibleOwnersFor`: active users of the stage's role in
// the program; `actionRequirements` reporting `nextStageOwner`).
//
// Contract choices where no design fixes the detail: the next-owner Combobox
// is labelled "New assigned Operational Personnel" (the review panel's and
// Restore dialog's "New assigned QAS", with the role of the stage the action
// opens); the reason Textarea is labelled "Reason"; the panel is the
// `data-shortcut-region` element holding the h2 "Verify coaching" (Action
// Panels item 1).
//
// The client directory is the bootstrap's users (the fixtures' DIRECTORY)
// plus FORMER_OPS, an inactive Operational Personnel user of HAVEN added by
// the bootstrapWithDirectory mock below. Fake timers at START_ISO (Thursday
// 2026-10-08 12:00 EDT); the open QA Lead Verification attempt is due at
// 18:00 EDT, so no breach documentation is needed.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { actionRequirements, eligibleOwnersFor } from '../../../src/domain/sla.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closeEvaluationPage,
  DIRECTORY,
  EVAL_ID,
  openEvaluationPage,
  PEOPLE,
  squash,
  storedAttempt,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

// An Operational Personnel user of HAVEN who has been made inactive: the ineligible default Ops Coaching owner.
const FORMER_OPS = vi.hoisted(() =>
  Object.freeze({ id: 'USR-01JA4M3Z8K0000000000000041', name: 'Test Ops Former', role: 'ops_personnel', status: 'inactive', programCodes: ['HAVEN'] }),
);

// Every bootstrap of this file lists FORMER_OPS in its user directory.
vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    bootstrapWithDirectory(authMe, extraUsers, ...rest) {
      return actual.bootstrapWithDirectory(authMe, [...(extraUsers ?? Object.values(actual.DIRECTORY_USERS)), FORMER_OPS], ...rest);
    },
  };
});

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const RETURN = ACTION_LABELS.returnCoaching;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN_PATH = `/api/evaluations/${EVAL_ID}/actions/returnCoaching`;
const NEXT_OWNER = /^New assigned Operational Personnel/i;
const CLIENT_DIRECTORY = bootstrapWithDirectory(authMeFor('qa_lead'), DIRECTORY).data.users;
const QA_LEAD_ACTOR = authMeFor('qa_lead').data.user;
const RETURN_REASON = 'Add the corrective action the instructions asked for.';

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
 * A coaching_delivered record read by the QA Lead at version 7.
 *   ops             the assigned Operational Personnel user, who also owned the latest ops_coaching attempt (the
 *                   default Ops Coaching owner); FORMER_OPS makes that owner ineligible.
 *   nextStageOwner  the `returnCoaching` entry's read-time `requires.nextStageOwner`.
 */
function deliveredRecord({ ops = PEOPLE.ops_personnel, nextStageOwner = false } = {}) {
  const base = withOperations();
  const coaching = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: ops,
    startedAtIso: '2026-10-07T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T17:30:00.000Z',
    deadlineIso: '2026-10-07T22:00:00.000Z',
    followUpAtIso: '2026-10-07T23:00:00.000Z',
    closedAtIso: '2026-10-07T17:00:00.000Z',
  });
  const verification = storedAttempt({ n: 4, stageType: 'qa_lead_verification', owner: null });
  return withOperations({
    status: 'coaching_delivered',
    assignedOpsUserId: ops.id,
    opsAssigneeUserIds: [ops.id],
    slaAttempts: [...base.slaAttempts.slice(0, 2), coaching, verification],
    activeAttempt: activeAttemptOf(verification),
    coachingResponse: {
      id: 'HIS-01JA4M3Z8K0000000000000041',
      attemptNumber: 1,
      status: 'submitted',
      notes: TEXT.coachingNotes,
      correctiveAction: TEXT.coachingCorrective,
      expectedImprovement: null,
      coachingDeliveredDate: '2026-10-07',
      supportingNotes: null,
      careNavigatorResponse: { kind: 'acknowledged', comment: TEXT.careNavigatorResponse },
      savedAtIso: '2026-10-07T17:00:00.000Z',
      submittedAtIso: '2026-10-07T17:00:00.000Z',
      submittedByUserId: ops.id,
    },
    coachingHistory: [],
    allowedActions: [entry('acceptCoaching'), entry('returnCoaching', { reason: true, nextStageOwner })],
  });
}

/** The committed return: the record as the QA Lead reads it afterwards. */
function returned(record) {
  return reply(200, { data: { ...record, version: 8, status: 'assigned_ops', allowedActions: [], activeAttempt: null }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } });
}

// ---------------------------------------------------------------------------
// Harness

let user;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
  cleanup();
  user = undefined;
});

async function open(record) {
  const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
  page.fake.on('POST', RETURN_PATH, returned(record));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

function verificationPanel() {
  const heading = within(document.body).queryByRole('heading', { level: 2, name: 'Verify coaching' });
  const panel = heading?.closest('[data-shortcut-region]') ?? null;
  expect(panel, 'the verification panel').not.toBeNull();
  return panel;
}

async function choose(label) {
  await user.click(within(verificationPanel()).getByRole('radio', { name: new RegExp(`^${label}`) }));
  await settle(20);
}

function nextOwnerField() {
  return within(verificationPanel()).queryByRole('combobox', { name: NEXT_OWNER });
}

async function chooseOption(combobox, name) {
  await user.click(combobox);
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name }));
  await settle(20);
  await user.keyboard('{Escape}');
  await settle(10);
}

async function fillReason() {
  await user.type(within(verificationPanel()).getByRole('textbox', { name: /^Reason/i }), RETURN_REASON);
  await settle(20);
}

async function send(page) {
  await user.click(within(verificationPanel()).getByRole('button', { name: RETURN }));
  await settle(40);
  return page.fake.requestsTo('POST', RETURN_PATH);
}

// ---------------------------------------------------------------------------

describe('the next-owner field on Return to Operations', () => {
  // @spec UI-PAGE-PANEL-015, SLA-UI-006, SLA-UI-017, EVAL-ACTIONS-013, UI-DS-FORM-023
  it('offers the eligible Operational Personnel of the program while requires.nextStageOwner is true, and sends the choice as nextStageOwnerUserId', async () => {
    const record = deliveredRecord({ ops: FORMER_OPS, nextStageOwner: true });
    const expected = eligibleOwnersFor(record, 'ops_coaching', CLIENT_DIRECTORY).map((owner) => squash(owner.ownerNameSnapshot));
    expect(expected).toContain(squash(PEOPLE.ops_personnel.name));
    expect(expected).not.toContain(squash(FORMER_OPS.name));

    const page = await open(record);
    await choose(RETURN);
    const field = nextOwnerField();
    expect(field, 'the next-owner Combobox').not.toBeNull();
    expect(field).toHaveAttribute('data-slot', 'combobox-trigger');

    await user.click(field);
    await settle(10);
    const offered = within(document.body)
      .getAllByRole('option')
      .map((option) => squash(option.textContent));
    expect(offered).toEqual(expected);
    expect(offered).not.toContain(squash(PEOPLE.qa_lead.name));
    expect(offered).not.toContain(squash(PEOPLE.qas.name));
    await user.keyboard('{Escape}');
    await settle(10);

    await chooseOption(nextOwnerField(), PEOPLE.ops_personnel.name);
    await fillReason();
    const sent = await send(page);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, reason: RETURN_REASON, nextStageOwnerUserId: PEOPLE.ops_personnel.id });
  });

  // @spec UI-PAGE-PANEL-015
  it('shows the field when the client run of actionRequirements reports nextStageOwner, even though the read-time requires did not', async () => {
    const record = deliveredRecord({ ops: FORMER_OPS, nextStageOwner: false });
    expect(actionRequirements(record, 'returnCoaching', QA_LEAD_ACTOR, START_ISO, CLIENT_DIRECTORY).nextStageOwner).toBe(true);

    await open(record);
    await choose(RETURN);
    expect(nextOwnerField(), 'the next-owner Combobox').not.toBeNull();
  });

  // @spec EVAL-ACTIONS-013, SLA-UI-017, UI-PAGE-PANEL-015
  it('does not offer the field while the default owner is eligible, and sends no nextStageOwnerUserId', async () => {
    const record = deliveredRecord({ ops: PEOPLE.ops_personnel, nextStageOwner: false });
    expect(actionRequirements(record, 'returnCoaching', QA_LEAD_ACTOR, START_ISO, CLIENT_DIRECTORY).nextStageOwner).toBe(false);

    const page = await open(record);
    await choose(RETURN);
    expect(nextOwnerField()).toBeNull();

    await fillReason();
    const sent = await send(page);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toHaveProperty('nextStageOwnerUserId');
  });

  // @spec SLA-UI-017, UI-PAGE-PANEL-015
  it('never offers the field on Accept and close, which opens no stage', async () => {
    await open(deliveredRecord({ ops: FORMER_OPS, nextStageOwner: true }));
    await choose(ACCEPT);
    expect(nextOwnerField()).toBeNull();
  });
});
