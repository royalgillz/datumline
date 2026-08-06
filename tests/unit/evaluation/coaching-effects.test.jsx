// App-level tests for the effect summaries of the coaching and verification
// panels (build slice 6, sub-slice 6a, area A6):
// src/evaluation/panels/CoachingPanel.jsx on the evaluation page in `coach`
// mode and src/evaluation/panels/VerificationPanel.jsx in `verify` mode,
// both rendered through the shared src/evaluation/ActionPanel.jsx. Each
// action definition's `effect` gives the summary shown above its button; the
// toasts of the same actions are actionResults-coaching.test.js.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// and vi.mock paths below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 6: the hours are SLA's `allowanceFor` of the stage the action
// opens, read from `GET /api/program-sla-configs?programCode=`; the Coaching
// and Verification rows), the SLA design (`submitCoaching` opens
// `qa_lead_verification` with the QA Lead pool owner; `returnCoaching` opens
// `ops_coaching` with the default or chosen owner; SLA Read Access: an
// Operational Personnel reader gets an empty configuration list) and
// decisions G134 (the coaching panel is one form, Submit coaching primary,
// Save coaching draft secondary) and G136 in
// docs/research/slice6/decisions-6.md:
//   saveCoachingDraft  "Saves a coaching draft for {ID}. Nothing is sent to
//                      the QA Lead yet."
//   submitCoaching     "Submits coaching for {ID} and starts QA Lead
//                      Verification ({n} business hours). {owner, or the QA
//                      Lead pool} is notified.", the hours left out when the
//                      reader's configuration read is empty
//   acceptCoaching     "Closes {ID} with coaching accepted. {Ops name} is
//                      notified."
//   returnCoaching     "Returns {ID} to {Ops owner} and starts Ops Coaching
//                      ({n} business hours). {Ops owner} is notified."
//
// DOM contract (with the 6a A2 to A4 tests): the coaching panel is the
// data-shortcut-region element holding the h2 "Coaching for {Care
// Navigator}", with no action cards and the buttons "Submit coaching" and
// "Save coaching draft"; the verification panel is the data-shortcut-region
// element holding the h2 "Verify coaching", its two decisions radios named by
// their ACTION_LABELS label and its primary button named the chosen label.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT);
// the open Ops Coaching and QA Lead Verification attempts are on time, so no
// breach documentation is needed.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { allowanceFor } from '../../../src/domain/sla.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import {
  activeAttemptOf,
  mainRegion,
  PEOPLE,
  squash,
  storedAttempt,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The program's SLA configuration as a QA Lead reads it, with allowances that differ from every default, so a
// summary can only show them by reading the configuration. While slaConfigRead.empty is set the read answers the
// empty list an Operational Personnel reader gets (SLA Read Access).
const slaConfigRead = vi.hoisted(() => ({ empty: false }));
vi.mock('../../helpers/server/boot-fake-api.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { PROGRAM_SLA_CONFIG: config } = await import('../../helpers/server/sla-close-fixtures.js');
  const allowances = { ...config.allowancesBusinessHours, ops_coaching: 12, qa_lead_verification: 7 };
  return {
    ...actual,
    createFakeApi(...args) {
      const fake = actual.createFakeApi(...args);
      fake.on('GET', '/api/program-sla-configs', () =>
        actual.reply(200, {
          data: slaConfigRead.empty ? [] : [{ ...config, programCode: 'HAVEN', allowancesBusinessHours: allowances }],
          meta: { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextCursor: null },
        }),
      );
      return fake;
    },
  };
});

const SLA_CONFIG = Object.freeze({ allowancesBusinessHours: { ops_coaching: 12, qa_lead_verification: 7 } });
const HASH = `#/evaluations/${EVAL_ID}`;
const OPS = PEOPLE.ops_personnel;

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

/** The coaching response as assignToOperations allocates it: a draft with nothing saved yet. */
function blankResponse() {
  return {
    id: ulidId('HIS', 41),
    attemptNumber: 1,
    status: 'draft',
    notes: null,
    correctiveAction: null,
    expectedImprovement: null,
    coachingDeliveredDate: null,
    supportingNotes: null,
    careNavigatorResponse: null,
    savedAtIso: null,
    submittedAtIso: null,
    submittedByUserId: null,
  };
}

/** An assigned_ops record read by its Operational Personnel assignee at version 7: the coach mode actions. */
function coachRecord() {
  return withOperations({ version: 7, coachingResponse: blankResponse(), allowedActions: [entry('saveCoachingDraft'), entry('submitCoaching')] });
}

/** A coaching_delivered record read by the QA Lead at version 7: Ops Coaching closed this morning, verification open on time. */
function verifyRecord() {
  const base = withOperations();
  const coached = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: OPS,
    startedAtIso: '2026-10-07T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T17:30:00.000Z',
    deadlineIso: '2026-10-07T22:00:00.000Z',
    followUpAtIso: '2026-10-08T22:00:00.000Z',
    closedAtIso: '2026-10-07T19:00:00.000Z',
  });
  const verification = storedAttempt({ n: 4, stageType: 'qa_lead_verification', owner: null });
  return withOperations({
    version: 7,
    status: 'coaching_delivered',
    coachingResponse: {
      ...blankResponse(),
      status: 'submitted',
      notes: TEXT.coachingNotes,
      correctiveAction: TEXT.coachingCorrective,
      coachingDeliveredDate: '2026-10-07',
      careNavigatorResponse: { kind: 'acknowledged', comment: TEXT.careNavigatorResponse },
      savedAtIso: '2026-10-07T19:00:00.000Z',
      submittedAtIso: '2026-10-07T19:00:00.000Z',
      submittedByUserId: OPS.id,
    },
    slaAttempts: [...base.slaAttempts.slice(0, -1), coached, verification],
    activeAttempt: activeAttemptOf(verification),
    allowedActions: [entry('acceptCoaching'), entry('returnCoaching', { reason: true })],
  });
}

afterEach(() => {
  slaConfigRead.empty = false;
  closeScoringForm();
});

async function open(role, record) {
  const page = await openScoringForm({ role, hash: HASH, records: [record] });
  await settle(40);
  return page;
}

// A RegExp with spaces is matched against the text with its whitespace collapsed; `squash` drops every space.
const spaced = (value) => String(value ?? '').replace(/[\s  ]+/g, ' ').trim();

/** The data-shortcut-region panel holding the h2 whose text matches `heading`. */
function panelHeaded(heading) {
  const h2 = within(mainRegion())
    .queryAllByRole('heading', { level: 2 })
    .find((h) => heading.test(spaced(h.textContent)));
  const panel = h2?.closest('[data-shortcut-region]') ?? null;
  expect(panel, `the panel headed ${heading}`).not.toBeNull();
  return panel;
}

const coachingPanel = () => panelHeaded(/^Coaching for /);
const verificationPanel = () => panelHeaded(/^Verify coaching$/);

/** The innermost element of `panel` whose text holds `text` (a string or a RegExp over the squashed text). */
function summaryNode(panel, text) {
  const holds = (el) => (typeof text === 'string' ? squash(el.textContent).includes(squash(text)) : text.test(spaced(el.textContent)));
  const found = [...panel.querySelectorAll('*')].filter(holds).at(-1);
  expect(found, `the summary ${text}`).toBeTruthy();
  return found;
}

function above(node, button) {
  return Boolean(node.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------

describe('the coaching panel', () => {
  // @spec UI-PAGE-PANEL-016
  it('summarizes Save coaching draft above its button: "Saves a coaching draft for {ID}. Nothing is sent to the QA Lead yet."', async () => {
    slaConfigRead.empty = true;
    await open('ops_personnel', coachRecord());
    const panel = coachingPanel();
    const node = summaryNode(panel, `Saves a coaching draft for ${EVAL_ID}. Nothing is sent to the QA Lead yet.`);
    expect(above(node, within(panel).getByRole('button', { name: ACTION_LABELS.saveCoachingDraft }))).toBe(true);
  });

  // @spec UI-PAGE-PANEL-016
  it('summarizes Submit coaching above its button without the hours, which an Operational Personnel reader cannot read', async () => {
    slaConfigRead.empty = true;
    await open('ops_personnel', coachRecord());
    const panel = coachingPanel();
    const summary = new RegExp(`Submits coaching for ${escapeRegExp(EVAL_ID)} and starts QA Lead Verification\\. [Tt]he QA Lead pool is notified\\.`);
    const node = summaryNode(panel, summary);
    expect(above(node, within(panel).getByRole('button', { name: ACTION_LABELS.submitCoaching }))).toBe(true);
    expect(spaced(panel.textContent)).not.toMatch(/business hours/);
  });

  // A fixture reader whose configuration read answers (no real Operational Personnel user can read it): the
  // summary's parenthesis is the QA Lead Verification allowance of the program's configuration.
  // @spec UI-PAGE-PANEL-016
  it("names the QA Lead Verification allowance from the program's SLA configuration when the read answers it", async () => {
    const record = coachRecord();
    const hours = allowanceFor('qa_lead_verification', record.effectiveSeverity, SLA_CONFIG);
    expect(hours).toBe(7);

    await open('ops_personnel', record);
    const summary = new RegExp(
      `Submits coaching for ${escapeRegExp(EVAL_ID)} and starts QA Lead Verification \\(${hours} business hours\\)\\. [Tt]he QA Lead pool is notified\\.`,
    );
    expect(spaced(coachingPanel().textContent)).toMatch(summary);
  });
});

describe('the verification panel', () => {
  async function choose(page, action) {
    await page.user.click(within(verificationPanel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(ACTION_LABELS[action])}`) }));
    await settle(20);
  }

  // @spec UI-PAGE-PANEL-016
  it('summarizes Accept and close above its button: "Closes {ID} with coaching accepted. {Ops name} is notified."', async () => {
    const page = await open('qa_lead', verifyRecord());
    await choose(page, 'acceptCoaching');
    const panel = verificationPanel();
    const node = summaryNode(panel, `Closes ${EVAL_ID} with coaching accepted. ${OPS.name} is notified.`);
    expect(above(node, within(panel).getByRole('button', { name: ACTION_LABELS.acceptCoaching }))).toBe(true);
  });

  // @spec UI-PAGE-PANEL-016
  it("summarizes Return to Operations above its button with the Ops owner and the Ops Coaching allowance read from the program's SLA configuration", async () => {
    const record = verifyRecord();
    const hours = allowanceFor('ops_coaching', record.effectiveSeverity, SLA_CONFIG);
    expect(hours).toBe(12);

    const page = await open('qa_lead', record);
    await choose(page, 'returnCoaching');
    const reads = page.fake.requestsTo('GET', '/api/program-sla-configs');
    expect(reads.length).toBeGreaterThan(0);
    expect(new URLSearchParams(reads.at(-1).query).get('programCode')).toBe('HAVEN');

    const panel = verificationPanel();
    const node = summaryNode(panel, `Returns ${EVAL_ID} to ${OPS.name} and starts Ops Coaching (${hours} business hours). ${OPS.name} is notified.`);
    expect(above(node, within(panel).getByRole('button', { name: ACTION_LABELS.returnCoaching }))).toBe(true);
  });
});
