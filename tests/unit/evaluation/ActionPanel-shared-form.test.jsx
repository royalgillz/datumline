// App-level tests for the shared evaluation action panel in its slice-6
// shape (build slice 6, sub-slice 6a, area A2): src/evaluation/ActionPanel.jsx
// hosting the coaching panel (src/evaluation/panels/CoachingPanel.jsx) as one
// shared form with Submit coaching as the primary button and Save coaching
// draft as a secondary button sending the same inputs (decision G134), and
// the verification panel (src/evaluation/panels/VerificationPanel.jsx) with
// the action cards Accept and close and Return to Operations. Covered here:
// the one shared component and the slice-6 `DECISION_ACTIONS_HOSTED`; the two
// coaching actions on one form; the named primary button sending with no
// confirmation dialog on both panels; unknown action keys in a coaching or
// verification record's `allowedActions`.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice6/`
// segment (G147), so the imports and vi.doMock paths below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: `verify` and `coach`; Action Panels items 1, 2 and 7, the Coaching
// and Verification rows; Confirmation policy; Module Map rows of decision
// G139), the design-system design (ACTION_LABELS; an unknown action key is
// never an enabled control and reads "An action this version of Groundline
// does not support: {key}. Reload to update.") and decisions G134, G135 and
// G139 in docs/research/slice6/decisions-6.md.
//
// Module contract (G134, G139): ActionPanel's `panel` takes an optional
// `sharedForm: { primary, secondary }`; CoachingPanel passes
// `{ primary: "submitCoaching", secondary: "saveCoachingDraft" }`;
// VerificationPanel passes none; `DECISION_ACTIONS_HOSTED` lists the three
// review actions plus saveCoachingDraft, submitCoaching, acceptCoaching and
// returnCoaching.
//
// DOM contract (design-fixed unless noted): each panel root carries
// `data-shortcut-region` and holds its h2 ("Coaching for {Care Navigator
// name}", "Verify coaching"); the coaching panel shows no action cards (no
// radio group named "Action", no radio named by a coaching action label) and
// its buttons are named "Submit coaching" and "Save coaching draft"; the
// verification panel's cards are radios whose names start with "Accept and
// close" and "Return to Operations", and its primary button is named for
// the chosen action. Contract choice where the designs leave the detail
// open: the coaching notes input is the textbox whose name starts "Coaching
// notes" (the Coaching row's input name).
//
// Partial in 6a: UI-PAGE-PANEL-001 (the pipeline side panel hosts the
// verification panel in 6c, and the review side-panel half closes with 5c);
// UI-DS-LABEL-017 and UI-DS-LABEL-018 stay [ ] for slice 11 (G148).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, which serves the record reads and takes the record
// actions from `actionResponders`), fake timers at START_ISO (Thursday
// 2026-10-08 12:00 EDT); the open Ops coaching and QA Lead Verification
// attempts are on track, so no breach documentation is needed. Records come
// from tests/helpers/ui/coaching-projections.js.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { DECISION_ACTIONS_HOSTED } from '../../../src/evaluation/ActionPanel.jsx';
import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { deferred, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { enabledButtons } from '../../helpers/server/signin-app-harness.js';
import {
  actionEntry,
  COACHING_TEXT,
  coachingAssigned,
  coachingDelivered,
  coachEntries,
  DELIVERED_DATE,
  draftResponse,
  filledFields,
  verifyEntries,
} from '../../helpers/ui/coaching-projections.js';
import { closedRecord, mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real panel components, wrapped so a test can see that the page renders them. Registered with vi.doMock by the
// two tests that read the wrappers, before the harness re-imports the App: a top-level vi.mock keeps the wrapped
// modules from the first import across the harness's vi.resetModules, bound to an earlier session module, so a
// panel under it never sends.
const spies = vi.hoisted(() => ({}));
const WRAPPED = Object.freeze({
  ActionPanel: '../../../src/evaluation/ActionPanel.jsx',
  CoachingPanel: '../../../src/evaluation/panels/CoachingPanel.jsx',
  VerificationPanel: '../../../src/evaluation/panels/VerificationPanel.jsx',
});
function wrapPanels() {
  vi.doMock('../../../src/evaluation/ActionPanel.jsx', async (importOriginal) => {
    const real = await importOriginal();
    spies.ActionPanel = vi.fn(real.ActionPanel);
    return { ...real, ActionPanel: spies.ActionPanel };
  });
  vi.doMock('../../../src/evaluation/panels/CoachingPanel.jsx', async (importOriginal) => {
    const real = await importOriginal();
    spies.CoachingPanel = vi.fn(real.CoachingPanel);
    return { ...real, CoachingPanel: spies.CoachingPanel };
  });
  vi.doMock('../../../src/evaluation/panels/VerificationPanel.jsx', async (importOriginal) => {
    const real = await importOriginal();
    spies.VerificationPanel = vi.fn(real.VerificationPanel);
    return { ...real, VerificationPanel: spies.VerificationPanel };
  });
}

const HASH = `#/evaluations/${EVAL_ID}`;
const SUBMIT = ACTION_LABELS.submitCoaching;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const UNKNOWN_KEY = 'escalateCoaching';
const ADDED_NOTES = ' Covered the checklist question on a second sample call.';
const SLICE_6_HOSTED = Object.freeze([
  'closeNotEscalated',
  'returnForRework',
  'assignToOperations',
  'saveCoachingDraft',
  'submitCoaching',
  'acceptCoaching',
  'returnCoaching',
]);

/** A 2xx action result in DATA's write envelope. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

/** An `assigned_ops` record whose saved draft already holds every field Submit coaching needs (G135). */
function savedDraftRecord(overrides = {}) {
  return coachingAssigned({
    allowedActions: coachEntries(),
    coachingResponse: draftResponse(1, filledFields(), { savedAtIso: '2026-10-07T17:00:00.000Z' }),
    ...overrides,
  });
}

afterEach(() => {
  closeScoringForm();
  for (const [name, path] of Object.entries(WRAPPED)) {
    vi.doUnmock(path);
    delete spies[name];
  }
});

async function open(record, role, actionResponders = {}) {
  const page = await openScoringForm({ role, hash: HASH, records: [record], actionResponders });
  await settle(40);
  return page;
}

/** The panel root: the `data-shortcut-region` element holding the h2 that matches `name`. */
function panelNamed(name) {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name });
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

const coachingPanel = () => panelNamed(/^Coaching for /);
const verificationPanel = () => panelNamed('Verify coaching');

function orFail(panel, what) {
  expect(panel, what).not.toBeNull();
  return panel;
}

function isDisabled(button) {
  return button.disabled || button.getAttribute('aria-disabled') === 'true';
}

function openDialogs() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
}

async function click(page, element) {
  await page.user.click(element);
  await settle(20);
}

/** The panel's text after `node` (whitespace removed). */
function textAfter(panel, node) {
  const range = document.createRange();
  range.setStartAfter(node);
  range.setEnd(panel, panel.childNodes.length);
  return squash(range.toString());
}

// ---------------------------------------------------------------------------

describe('one shared panel component', () => {
  // @spec UI-PAGE-PANEL-001
  it('hosts the review, coaching and verification decisions, and the page renders the coaching panel through the shared ActionPanel', async () => {
    expect([...DECISION_ACTIONS_HOSTED].sort()).toEqual([...SLICE_6_HOSTED].sort());

    const record = coachingAssigned({ allowedActions: coachEntries() });
    expect(pageModeFor(record)).toBe('coach');
    wrapPanels();
    await open(record, 'ops_personnel');
    orFail(coachingPanel(), 'the coaching panel');
    expect(spies.CoachingPanel.mock.calls.some(([props]) => props?.evaluation?.id === EVAL_ID)).toBe(true);
    const calls = spies.ActionPanel.mock.calls.filter(([props]) => props?.evaluation?.id === EVAL_ID);
    expect(calls.length, 'ActionPanel renders the coaching panel').toBeGreaterThan(0);
    expect(calls.at(-1)[0].panel.sharedForm).toEqual({ primary: 'submitCoaching', secondary: 'saveCoachingDraft' });
  });

  // @spec UI-PAGE-PANEL-001
  it('renders the verification panel through the same ActionPanel, as action cards rather than a shared form', async () => {
    const record = coachingDelivered({ allowedActions: verifyEntries() });
    expect(pageModeFor(record)).toBe('verify');
    wrapPanels();
    await open(record, 'qa_lead');
    orFail(verificationPanel(), 'the verification panel');
    expect(spies.VerificationPanel.mock.calls.some(([props]) => props?.evaluation?.id === EVAL_ID)).toBe(true);
    const calls = spies.ActionPanel.mock.calls.filter(([props]) => props?.evaluation?.id === EVAL_ID);
    expect(calls.length, 'ActionPanel renders the verification panel').toBeGreaterThan(0);
    expect(calls.at(-1)[0].panel.sharedForm ?? null).toBeNull();
  });
});

describe('the coaching panel: one form, two actions', () => {
  // @spec UI-PAGE-PANEL-030
  it('offers Save coaching draft and Submit coaching as two buttons of one form, with no action cards and no action to choose', async () => {
    const page = await open(coachingAssigned({ allowedActions: coachEntries() }), 'ops_personnel');
    const panel = orFail(coachingPanel(), 'the coaching panel');

    expect(within(panel).queryByRole('radiogroup', { name: 'Action' }), 'no action cards').toBeNull();
    for (const name of [SUBMIT, SAVE]) expect(within(panel).queryByRole('radio', { name: new RegExp(`^${name}`) }), `no card for ${name}`).toBeNull();
    expect(squash(panel.textContent)).not.toContain(squash('Choose an action.'));
    expect(within(panel).getByRole('textbox', { name: /^Coaching notes/i }), 'the coaching inputs show at once').toBeInTheDocument();

    const submit = within(panel).getByRole('button', { name: SUBMIT });
    expect(within(panel).getByRole('button', { name: SAVE })).toBeInTheDocument();
    expect(submit, 'Submit coaching is the primary button').toHaveAttribute('data-variant', 'primary');
    expect(within(panel).getByRole('button', { name: SAVE }), 'Save coaching draft is the secondary button').toHaveAttribute('data-variant', 'secondary');
    expect(isDisabled(submit), 'Submit coaching waits for the required fields').toBe(true);
    expect(textAfter(panel, submit), 'the unmet requirements are listed').not.toBe('');

    // Notes alone satisfy saveCoachingDraft's schema, not submitCoaching's.
    await page.user.type(within(panel).getByRole('textbox', { name: /^Coaching notes/i }), COACHING_TEXT.notes);
    await settle(20);
    const after = orFail(coachingPanel(), 'the coaching panel');
    expect(isDisabled(within(after).getByRole('button', { name: SAVE }))).toBe(false);
    expect(isDisabled(within(after).getByRole('button', { name: SUBMIT }))).toBe(true);
    expect(page.actions(EVAL_ID, 'saveCoachingDraft'), 'nothing is sent before a button is activated').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-030
  it('sends saveCoachingDraft and then submitCoaching from the same inputs', async () => {
    const record = savedDraftRecord();
    // The draft save stores the sent fields on the response, as the server does.
    const saved = (request) => {
      const { baseVersion, activeSeconds, ...sent } = request.body;
      return actionOk({ ...record, version: baseVersion + 1, coachingResponse: { ...record.coachingResponse, ...sent, savedAtIso: '2026-10-08T16:00:00.000Z' } });
    };
    const page = await open(record, 'ops_personnel', { saveCoachingDraft: [saved], submitCoaching: [deferred()] });

    await page.user.type(within(orFail(coachingPanel(), 'the coaching panel')).getByRole('textbox', { name: /^Coaching notes/i }), ADDED_NOTES);
    await settle(20);
    await click(page, within(orFail(coachingPanel(), 'the coaching panel')).getByRole('button', { name: SAVE }));

    const fields = { notes: `${COACHING_TEXT.notes}${ADDED_NOTES}`, correctiveAction: COACHING_TEXT.correctiveAction, coachingDeliveredDate: DELIVERED_DATE };
    const [draft] = page.actions(EVAL_ID, 'saveCoachingDraft');
    expect(draft, 'Save coaching draft sends saveCoachingDraft').toBeDefined();
    expect(draft.body).toMatchObject({ baseVersion: 7, ...fields });
    expect(page.actions(EVAL_ID, 'submitCoaching'), 'the draft save is not a submission').toHaveLength(0);

    const panel = orFail(coachingPanel(), 'the coaching panel after the draft save');
    await click(page, within(panel).getByRole('button', { name: SUBMIT }));
    const [submitted] = page.actions(EVAL_ID, 'submitCoaching');
    expect(submitted, 'Submit coaching sends submitCoaching').toBeDefined();
    expect(submitted.body).toMatchObject({ baseVersion: 8, ...fields });
    expect(page.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(1);
  });
});

describe('the confirmation policy', () => {
  // @spec UI-PAGE-CONFIRM-001
  it('sends the coaching on the named Submit coaching button without an extra confirmation dialog', async () => {
    const pending = deferred();
    const record = savedDraftRecord();
    const page = await open(record, 'ops_personnel', { submitCoaching: [pending] });
    const submit = within(orFail(coachingPanel(), 'the coaching panel')).getByRole('button', { name: SUBMIT });
    expect(isDisabled(submit)).toBe(false);

    await click(page, submit);
    expect(page.actions(EVAL_ID, 'submitCoaching'), 'sent on the first activation').toHaveLength(1);
    expect(openDialogs(), 'no confirmation dialog').toEqual([]);

    await act(async () => {
      pending.release(actionOk(coachingDelivered({ version: 8, allowedActions: [] })));
    });
    await settle(40);
    expect(openDialogs()).toEqual([]);
  });

  // @spec UI-PAGE-CONFIRM-001
  it('sends the verification decision on the named Accept and close button without an extra confirmation dialog', async () => {
    const pending = deferred();
    const page = await open(coachingDelivered({ allowedActions: verifyEntries() }), 'qa_lead', { acceptCoaching: [pending] });
    await click(page, within(orFail(verificationPanel(), 'the verification panel')).getByRole('radio', { name: new RegExp(`^${ACCEPT}`) }));
    const accept = within(orFail(verificationPanel(), 'the verification panel')).getByRole('button', { name: ACCEPT });
    expect(isDisabled(accept)).toBe(false);

    await click(page, accept);
    expect(page.actions(EVAL_ID, 'acceptCoaching'), 'sent on the first activation').toHaveLength(1);
    expect(openDialogs(), 'no confirmation dialog').toEqual([]);

    await act(async () => {
      pending.release(actionOk(closedRecord({ kind: 'coaching_accepted', version: 8 })));
    });
    await settle(40);
    expect(openDialogs()).toEqual([]);
  });
});

describe('unknown action keys', () => {
  async function expectUnsupported(panel) {
    expect(squash(panel.textContent)).toContain(squash(`An action this version of Groundline does not support: ${UNKNOWN_KEY}. Reload to update.`));
    expect(within(panel).queryByRole('radio', { name: new RegExp(UNKNOWN_KEY) })).toBeNull();
    for (const button of enabledButtons(mainRegion())) expect(button.textContent ?? '', 'no enabled control for the unknown key').not.toContain(UNKNOWN_KEY);
  }

  // @spec UI-DS-LABEL-017, UI-DS-LABEL-018
  it('lists an unlabelled key in a coaching record as an unsupported action, never as an enabled control', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await open(coachingAssigned({ allowedActions: [...coachEntries(), actionEntry(UNKNOWN_KEY)] }), 'ops_personnel');
      const panel = orFail(coachingPanel(), 'the coaching panel');
      await expectUnsupported(panel);
      expect(within(panel).getByRole('button', { name: SUBMIT })).toBeInTheDocument();
      expect(within(panel).getByRole('button', { name: SAVE })).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  // @spec UI-DS-LABEL-017, UI-DS-LABEL-018
  it('lists an unlabelled key in a verification record as an unsupported action, never as a card or an enabled control', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await open(coachingDelivered({ allowedActions: [...verifyEntries(), actionEntry(UNKNOWN_KEY)] }), 'qa_lead');
      const panel = orFail(verificationPanel(), 'the verification panel');
      await expectUnsupported(panel);
      const radios = within(panel).getAllByRole('radio');
      expect(radios).toHaveLength(2);
      expect(within(panel).getByRole('radio', { name: new RegExp(`^${ACCEPT}`) })).toBeInTheDocument();
      expect(within(panel).getByRole('radio', { name: new RegExp(`^${RETURN}`) })).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
