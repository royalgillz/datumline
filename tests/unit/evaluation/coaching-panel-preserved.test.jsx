// App-level tests for a dirty coaching panel or verification panel whose
// action disappears while the user is typing, and for both panels'
// registration with the unsaved-changes guard (build slice 6, sub-slice 6b,
// area B3): the panel kept mounted, its read-only "no longer available"
// state with the reason from the server's message or the latest timeline
// entry, the typed values in a PreservedText block (Copy text, Dismiss), and
// the unsaved-changes dialog before a non-forced move away from a dirty
// panel. These are the coaching and verification halves of the rules
// review-panel-preserved.test.jsx covers for the review panel; this file
// follows its harness and DOM contract.
//
// Staged under tests/_pending/slice6/unit/evaluation/ (decision G147,
// docs/research/slice6/decisions-6.md); the 6b pre-flight moves it unchanged
// to tests/unit/evaluation/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (When an
// action disappears while the user is typing; Action Panels: panels are
// registered with the unsaved-changes guard as `action-panel:{action}:{id}`;
// Decisions "Action panels on the dialog machinery"), the
// shell-and-navigation design (Unsaved-Changes Guard: registered forms), the
// design-system design (PreservedText) and decisions G134 (the coaching panel
// is one form with two buttons), G135 (its inputs) and G148 (the coaching
// and verification halves are built here; the More actions dialog halves
// follow in slices 7 and 10; every marker cited here is [x]).
//
// Surfaces:
//   - the coaching panel (src/evaluation/panels/CoachingPanel.jsx through
//     src/evaluation/ActionPanel.jsx) on an `assigned_ops` record read by its
//     assigned Operational Personnel user (`coach` mode): dirty once any
//     coaching input differs from the record's `coachingResponse`;
//   - the verification panel (src/evaluation/panels/VerificationPanel.jsx) on
//     a `coaching_delivered` record read by a QA Lead (`verify` mode): dirty
//     once Return to Operations is chosen and its Reason typed, clean while
//     no action is chosen.
// Both through tests/unit/helpers/scoring-fixtures.js openScoringForm, whose
// `replaceRecord` sends the live change ref and whose `navigateTo` is an
// in-app move.
//
// DOM contract (shared with the sibling 6a and 6b tests): the coaching panel
// is the `data-shortcut-region` root holding the h2 starting "Coaching for ",
// its inputs labelled "Coaching notes", "Corrective action", "Expected
// improvement", "Coaching delivered on", "Supporting notes", the radiogroup
// "Care Navigator response" and its one comment Textarea; the verification
// panel is the root holding the h2 "Verify coaching", action cards radios
// named from ACTION_LABELS, the Return to Operations input labelled "Reason";
// the preserved-text state reads "{action label} is no longer available:
// {reason}." with UI-DS PreservedText ("Copy text", "Dismiss"); the
// unsaved-changes dialog reads "Leave without saving?" with Stay. Contract
// choice where no design fixes the detail: when a live update removes both
// coaching actions, the sentence names either coaching button's label (the
// panel is one form, G134), so the tests accept either.
//
// Not covered here, with the reason:
//   - the INVALID_TRANSITION reason and the 403 and 404 refusals are
//     coaching-panel-conflicts.test.jsx (UI-PAGE-ERR-024 to 029);
//   - a re-authentication that changed access (UI-PAGE-KEEP-001's cause
//     list) is coaching-panel-session.test.jsx (UI-PAGE-ERR-035, area B4);
//   - a reassignment through the More actions Reassign dialog is slice 7;
//     here a reassignment reaches the panel as a live update or a 403
//     NOT_CURRENT_OWNER.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the other
// actor changes the record at 11:55 AM EDT. Vitest project 'ui' (jsdom).
// Test data only: every name and ID is fictional.

import { fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, COACHING_RESPONSE_KIND_LABELS } from '../../../src/ui/labels.js';
import { replyError, userId } from '../../helpers/server/boot-fake-api.js';
import { coachEntries, coachingAssigned, coachingDelivered, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import { activeAttemptOf, PEOPLE, squash, storedAttempt, stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import { ulidId, userAttemptOwner } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const GUARD_TITLE = 'Leave without saving?';
const SUBMIT = ACTION_LABELS.submitCoaching;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const RETURN = ACTION_LABELS.returnCoaching;
const SUBMIT_PATH = `/api/evaluations/${EVAL_ID}/actions/submitCoaching`;
const RETURN_PATH = `/api/evaluations/${EVAL_ID}/actions/returnCoaching`;
/** 11:55 AM EDT on Thursday 2026-10-08. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
const OPS = PEOPLE.ops_personnel;
const ADMIN = PEOPLE.administrator;
// userId(9): no directory user holds it, so the name comes from the record's snapshots.
const QA_LEAD_TWO = Object.freeze({ id: userId(9), name: 'Test QA Lead Two', role: 'qa_lead' });

/** Every coaching input the Operational Personnel user types (the six fields plus the response comment). */
const TYPED = Object.freeze({
  notes: 'Went through the missed appointment question with the navigator.',
  correctiveAction: 'Ask about missed appointments before closing every follow-up call.',
  expectedImprovement: 'No missed follow-up bookings on the next five calls.',
  deliveredOn: '2026-10-07',
  supportingNotes: 'Shared the call checklist page after the session.',
  responseKind: 'disagreed',
  responseComment: 'Navigator felt the call was already long enough.',
});
const RETURN_REASON = 'Add the corrective action the instructions asked for.';

let app = null;
let clipboard;

afterEach(() => {
  clipboard?.restore();
  clipboard = undefined;
  closeScoringForm();
  app = null;
});

// ---------------------------------------------------------------------------
// Records

function timelineEntry(kind, atIso, actor, extra = {}) {
  return {
    key: `${kind}:${atIso}`,
    atIso,
    kind,
    actorUserId: actor.id,
    actorNameSnapshot: actor.name,
    actorRole: actor.role,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: null,
    ...extra,
  };
}

const SUBMITTED = timelineEntry('submitted', '2026-10-02T17:00:00.000Z', PEOPLE.qas, { versionNumber: 1, statusAfter: 'submitted' });
const ASSIGNED = timelineEntry('assigned_to_operations', '2026-10-05T17:00:00.000Z', PEOPLE.qa_lead, { statusAfter: 'assigned_ops' });
const SUBMITTED_COACHING = timelineEntry('coaching_submitted', '2026-10-07T17:00:00.000Z', OPS, { statusAfter: 'coaching_delivered' });

function coachRecord() {
  return coachingAssigned({ version: 7, allowedActions: coachEntries(), timeline: [SUBMITTED, ASSIGNED] });
}

/** Version 8 after the same user submitted coaching from another tab at 11:55 AM EDT: no coaching action is left. */
function coachSubmittedElsewhere() {
  return coachingDelivered({
    version: 8,
    allowedActions: [],
    updatedByUserId: OPS.id,
    updatedAtIso: CHANGED_AT,
    timeline: [SUBMITTED, ASSIGNED, timelineEntry('coaching_submitted', CHANGED_AT, OPS, { statusAfter: 'coaching_delivered' })],
  });
}

function verifyRecord(overrides = {}) {
  return coachingDelivered({ version: 7, allowedActions: verifyEntries(), timeline: [SUBMITTED, ASSIGNED, SUBMITTED_COACHING], ...overrides });
}

/** Version 8 after another QA Lead accepted the coaching and closed the evaluation at 11:55 AM EDT. */
function verifyAcceptedByLeadTwo() {
  const base = verifyRecord();
  return {
    ...base,
    version: 8,
    status: 'closed',
    closedAtIso: CHANGED_AT,
    closure: { id: ulidId('HIS', 91), kind: 'coaching_accepted', atIso: CHANGED_AT, byUserId: QA_LEAD_TWO.id, comment: 'Coaching verified on the next call.' },
    activeAttempt: null,
    allowedActions: [],
    updatedByUserId: QA_LEAD_TWO.id,
    updatedAtIso: CHANGED_AT,
    timeline: [...base.timeline, timelineEntry('coaching_accepted', CHANGED_AT, QA_LEAD_TWO, { statusAfter: 'closed' })],
  };
}

/** Version 8 after the Administrator gave the verification stage to Test QA Lead Two: the reader lost both decisions. */
function verifyOwnedByLeadTwo() {
  const base = verifyRecord();
  const attempt = storedAttempt({ n: 4, stageType: 'qa_lead_verification', owner: QA_LEAD_TWO });
  return verifyRecord({
    version: 8,
    slaAttempts: [...base.slaAttempts.slice(0, -1), attempt],
    activeAttempt: { ...activeAttemptOf(attempt), currentOwner: userAttemptOwner(QA_LEAD_TWO, 4) },
    allowedActions: [],
    updatedByUserId: ADMIN.id,
    updatedAtIso: CHANGED_AT,
    timeline: [...base.timeline, timelineEntry('sla_reassigned', CHANGED_AT, ADMIN, { reason: 'Test QA Lead Two takes this verification.', stageType: 'qa_lead_verification' })],
  });
}

// ---------------------------------------------------------------------------
// Harness

async function openAs(role, record) {
  app = await openScoringForm({ role, hash: HASH, records: [record] });
  await settle(40);
  return app;
}

function panelUnder(match) {
  const heading = [...document.querySelectorAll('h2')].find((h) => match(squash(h.textContent)));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

const coachingPanel = () => panelUnder((text) => text.startsWith(squash('Coaching for ')));
const verificationPanel = () => panelUnder((text) => text === squash('Verify coaching'));

function orFail(panel, name) {
  expect(panel, name).not.toBeNull();
  return panel;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function change(control, value) {
  expect(control).toBeTruthy();
  fireEvent.change(control, { target: { value } });
  await settle(10);
}

/** Fill every coaching input: a dirty coaching panel. */
async function dirtyCoaching() {
  const panel = orFail(coachingPanel(), 'the coaching panel');
  await change(within(panel).getByRole('textbox', { name: /^Coaching notes/i }), TYPED.notes);
  await change(within(panel).getByRole('textbox', { name: /^Corrective action/i }), TYPED.correctiveAction);
  await change(within(panel).getByRole('textbox', { name: /^Expected improvement/i }), TYPED.expectedImprovement);
  await change(within(panel).getByLabelText(/^Coaching delivered on/i), TYPED.deliveredOn);
  await change(within(panel).getByRole('textbox', { name: /^Supporting notes/i }), TYPED.supportingNotes);
  const group = within(panel).getByRole('radiogroup', { name: /^Care Navigator response/i });
  await app.user.click(within(group).getByRole('radio', { name: COACHING_RESPONSE_KIND_LABELS[TYPED.responseKind] }));
  await settle(10);
  const comments = within(panel).getAllByRole('textbox', { name: /comment/i });
  expect(comments, 'one Care Navigator response comment').toHaveLength(1);
  await change(comments[0], TYPED.responseComment);
  return panel;
}

/** Choose Return to Operations and type its reason: a dirty verification panel. */
async function dirtyVerification() {
  const panel = orFail(verificationPanel(), 'the verification panel');
  await app.user.click(within(panel).getByRole('radio', { name: new RegExp(`^${RETURN}`) }));
  await settle(20);
  await change(within(verificationPanel()).getByRole('textbox', { name: /^Reason/i }), RETURN_REASON);
  return verificationPanel();
}

/** The PreservedText blocks on screen (each "Copy text" button's block, which also holds "Dismiss"). */
function preservedBlocks() {
  const holdsDismiss = (node) => [...node.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Dismiss');
  const controlsText = (node) => [...node.querySelectorAll('button, [role="status"]')].map((x) => x.textContent).join('');
  return [...document.querySelectorAll('button')]
    .filter((b) => b.textContent.trim() === 'Copy text')
    .map((b) => {
      let node = b.parentElement;
      while (node && !(holdsDismiss(node) && squash(node.textContent) !== squash(controlsText(node)))) node = node.parentElement;
      return node;
    })
    .filter(Boolean);
}

function preservedBlockWith(text) {
  return preservedBlocks().find((block) => (block.textContent ?? '').includes(text)) ?? null;
}

/** Text with every run of whitespace (including the narrow no-break space Intl puts before AM/PM) as one space. */
function plain(text) {
  return String(text ?? '').replace(/[\s  ]+/g, ' ').trim();
}

/** The "{label} is no longer available: {reason}." sentence inside `root` for any of `labels`, or null. */
function noLongerSentence(labels, root = document.body) {
  const text = plain(root?.textContent);
  for (const name of labels) {
    const lead = `${name} is no longer available:`;
    const at = text.indexOf(lead);
    if (at < 0) continue;
    const end = text.indexOf('.', at + lead.length);
    return { lead, sentence: text.slice(at, end < 0 ? undefined : end + 1) };
  }
  return null;
}

function unsavedChangesDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(GUARD_TITLE)) ?? null;
}

function copyButton(block) {
  return [...block.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Copy text');
}

// ---------------------------------------------------------------------------
// The coaching panel loses its actions while dirty

describe('a dirty coaching panel whose actions leave allowedActions', () => {
  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-002
  it('stays mounted after a live update and switches to the read-only "no longer available" state', async () => {
    await openAs('ops_personnel', coachRecord());
    await dirtyCoaching();

    await app.replaceRecord(coachSubmittedElsewhere());

    const panel = coachingPanel();
    expect(panel, 'the coaching panel is still mounted').not.toBeNull();
    expect(noLongerSentence([SUBMIT, SAVE], panel), 'the no-longer-available state inside the panel').not.toBeNull();
    for (const field of panel.querySelectorAll('textarea, input')) {
      expect(field.readOnly || isDisabled(field), `${field.name || field.id} is no longer editable`).toBe(true);
    }
    for (const name of [SUBMIT, SAVE]) {
      const button = within(panel).queryByRole('button', { name: new RegExp(`^${name}$`), hidden: true });
      expect(button === null || isDisabled(button), `${name} cannot be sent`).toBe(true);
    }
    expect(app.fake.requestsTo('POST', SUBMIT_PATH)).toHaveLength(0);
  });

  // @spec UI-PAGE-KEEP-003, UI-PAGE-KEEP-012
  it('shows every typed coaching input in a PreservedText block whose Copy text copies them and whose Dismiss is offered', async () => {
    await openAs('ops_personnel', coachRecord());
    // After the page opens: the harness's userEvent.setup() replaces navigator.clipboard with its own stub.
    clipboard = stubClipboard();
    await dirtyCoaching();

    await app.replaceRecord(coachSubmittedElsewhere());

    const block = preservedBlockWith(TYPED.notes);
    expect(block, 'the PreservedText block with the typed coaching').not.toBeNull();
    const text = block.textContent;
    for (const typed of [TYPED.notes, TYPED.correctiveAction, TYPED.expectedImprovement, TYPED.supportingNotes, TYPED.responseComment]) {
      expect(text, typed).toContain(typed);
    }
    expect(text, 'the Care Navigator response').toContain(COACHING_RESPONSE_KIND_LABELS[TYPED.responseKind]);
    expect(text, 'the coaching delivered date').toMatch(/2026-10-07|Oct(ober)?\s+7/);
    // UI-PAGE-KEEP-012: one "{field}: {value}" line per filled input, the response choice by its label.
    expect(text).toContain(`Coaching notes: ${TYPED.notes}`);
    expect(text).toContain(`Care Navigator response: ${COACHING_RESPONSE_KIND_LABELS[TYPED.responseKind]}`);
    expect(text).toContain(`Response comment: ${TYPED.responseComment}`);
    const buttons = [...block.querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(buttons).toEqual(expect.arrayContaining(['Copy text', 'Dismiss']));

    fireEvent.click(copyButton(block));
    await settle(10);
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    const copied = clipboard.writeText.mock.calls[0][0];
    for (const typed of [TYPED.notes, TYPED.correctiveAction, TYPED.expectedImprovement, TYPED.supportingNotes, TYPED.responseComment]) {
      expect(copied, typed).toContain(typed);
    }
  });

  // @spec UI-PAGE-KEEP-005
  it('takes the reason from the latest timeline entry when a live update removed the actions', async () => {
    await openAs('ops_personnel', coachRecord());
    await dirtyCoaching();

    await app.replaceRecord(coachSubmittedElsewhere());

    const found = noLongerSentence([SUBMIT, SAVE]);
    expect(found).not.toBeNull();
    const reason = found.sentence.slice(found.lead.length);
    expect(reason, 'the actor of the latest entry').toContain(OPS.name);
    expect(reason, 'the time of the latest entry').toContain('11:55');
    expect(reason, 'not an earlier entry').not.toContain(PEOPLE.qa_lead.name);
  });

  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-004
  it("takes the reason from the response's error.message after 403 NOT_CURRENT_OWNER", async () => {
    const message = 'Test Ops Personnel Two now owns this stage.';
    await openAs('ops_personnel', coachRecord());
    app.server.actionQueues.submitCoaching = [replyError(403, 'NOT_CURRENT_OWNER', message)];
    app.server.records.set(EVAL_ID, { ...coachRecord(), version: 8, allowedActions: [] });
    const panel = await dirtyCoaching();

    await app.user.click(within(panel).getByRole('button', { name: new RegExp(`^${SUBMIT}$`) }));
    await settle(60);

    expect(noLongerSentence([SUBMIT])?.sentence).toBe(`${SUBMIT} is no longer available: ${message}`);
    expect(coachingPanel(), 'the panel stays mounted').not.toBeNull();
    expect(preservedBlockWith(TYPED.notes), 'the panel keeps the typed coaching').not.toBeNull();
    expect(app.fake.requestsTo('POST', SUBMIT_PATH)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// The verification panel loses its action while dirty

describe('a dirty verification panel whose action leaves allowedActions', () => {
  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-002
  it('stays mounted after a live update and switches to the read-only "no longer available" state', async () => {
    await openAs('qa_lead', verifyRecord());
    await dirtyVerification();

    await app.replaceRecord(verifyAcceptedByLeadTwo());

    const panel = verificationPanel();
    expect(panel, 'the verification panel is still mounted').not.toBeNull();
    expect(noLongerSentence([RETURN], panel), 'the no-longer-available state inside the panel').not.toBeNull();
    const field = within(panel).queryByRole('textbox', { name: /^Reason/i });
    expect(field === null || field.readOnly || field.disabled, 'the reason is no longer editable').toBe(true);
    const send = within(panel).queryByRole('button', { name: new RegExp(`^${RETURN}$`), hidden: true });
    expect(send === null || isDisabled(send), 'the action cannot be sent').toBe(true);
    expect(within(panel).queryAllByRole('radio', { hidden: true }).every((r) => isDisabled(r)), 'no action card can be chosen').toBe(true);
    expect(app.fake.requestsTo('POST', RETURN_PATH)).toHaveLength(0);
  });

  // @spec UI-PAGE-KEEP-003
  it('shows the typed reason in a PreservedText block whose Copy text copies it and whose Dismiss is offered', async () => {
    await openAs('qa_lead', verifyRecord());
    clipboard = stubClipboard();
    await dirtyVerification();

    await app.replaceRecord(verifyAcceptedByLeadTwo());

    const block = preservedBlockWith(RETURN_REASON);
    expect(block, 'the PreservedText block with the typed reason').not.toBeNull();
    const buttons = [...block.querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(buttons).toEqual(expect.arrayContaining(['Copy text', 'Dismiss']));

    fireEvent.click(copyButton(block));
    await settle(10);
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(clipboard.writeText.mock.calls[0][0]).toContain(RETURN_REASON);
  });

  // @spec UI-PAGE-KEEP-005
  it('takes the reason from the latest timeline entry when a live update removed the action', async () => {
    await openAs('qa_lead', verifyRecord());
    await dirtyVerification();

    await app.replaceRecord(verifyAcceptedByLeadTwo());

    const found = noLongerSentence([RETURN]);
    expect(found).not.toBeNull();
    const reason = found.sentence.slice(found.lead.length);
    expect(reason, 'the actor of the latest entry').toContain(QA_LEAD_TWO.name);
    expect(reason, 'the time of the latest entry').toContain('11:55');
    expect(reason, 'not an earlier entry').not.toContain(OPS.name);
  });

  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-004
  it("takes the reason from the response's error.message after 403 NOT_CURRENT_OWNER (a verification another QA Lead now owns)", async () => {
    const message = `${QA_LEAD_TWO.name} now owns this stage.`;
    await openAs('qa_lead', verifyRecord());
    app.server.actionQueues.returnCoaching = [replyError(403, 'NOT_CURRENT_OWNER', message)];
    app.server.records.set(EVAL_ID, verifyOwnedByLeadTwo());
    const panel = await dirtyVerification();

    await app.user.click(within(panel).getByRole('button', { name: new RegExp(`^${RETURN}$`) }));
    await settle(60);

    expect(noLongerSentence([RETURN])?.sentence).toBe(`${RETURN} is no longer available: ${message}`);
    expect(preservedBlockWith(RETURN_REASON), 'the panel stays with the typed reason').not.toBeNull();
    expect(app.fake.requestsTo('POST', RETURN_PATH)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Registration with the unsaved-changes guard

describe('the coaching and verification panels and the unsaved-changes guard', () => {
  // @spec UI-PAGE-PANEL-036
  it('holds a move away from a dirty coaching panel with the unsaved-changes dialog, and Stay keeps the typed coaching', async () => {
    await openAs('ops_personnel', coachRecord());
    await dirtyCoaching();

    await app.navigateTo('#/work');

    const dialog = unsavedChangesDialog();
    expect(dialog, 'the unsaved-changes dialog').not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    await settle(20);
    expect(unsavedChangesDialog()).toBeNull();
    expect(window.location.hash).toBe(HASH);
    expect(within(orFail(coachingPanel(), 'the coaching panel')).getByRole('textbox', { name: /^Coaching notes/i })).toHaveValue(TYPED.notes);
    expect(app.writes(), 'nothing sent').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-036
  it('holds a move away from a dirty verification panel with the unsaved-changes dialog, and Stay keeps the typed reason', async () => {
    await openAs('qa_lead', verifyRecord());
    await dirtyVerification();

    await app.navigateTo('#/work');

    const dialog = unsavedChangesDialog();
    expect(dialog, 'the unsaved-changes dialog').not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    await settle(20);
    expect(window.location.hash).toBe(HASH);
    expect(within(orFail(verificationPanel(), 'the verification panel')).getByRole('textbox', { name: /^Reason/i })).toHaveValue(RETURN_REASON);
    expect(app.writes(), 'nothing sent').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-045
  it.each([
    ['coaching panel', 'ops_personnel', coachRecord, dirtyCoaching, coachingPanel, SUBMIT],
    ['verification panel', 'qa_lead', verifyRecord, dirtyVerification, verificationPanel, RETURN],
  ])('names the record, the panel heading and the action in the unsaved-changes dialog of a dirty %s', async (name, role, record, makeDirty, panel, action) => {
    await openAs(role, record());
    await makeDirty();
    const heading = plain(orFail(panel(), `the ${name}`).querySelector('h2').textContent);

    await app.navigateTo('#/work');

    const dialog = unsavedChangesDialog();
    expect(dialog, 'the unsaved-changes dialog').not.toBeNull();
    expect(plain(dialog.textContent)).toContain(`${EVAL_ID} ${heading} (${action})`);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    await settle(20);
  });

  // @spec UI-PAGE-PANEL-036
  it.each([
    ['coaching panel', 'ops_personnel', coachRecord, coachingPanel],
    ['verification panel', 'qa_lead', verifyRecord, verificationPanel],
  ])('lets the user leave a clean %s without the unsaved-changes dialog', async (name, role, record, panel) => {
    await openAs(role, record());
    orFail(panel(), `the ${name}`);

    await app.navigateTo('#/work');

    expect(unsavedChangesDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});
