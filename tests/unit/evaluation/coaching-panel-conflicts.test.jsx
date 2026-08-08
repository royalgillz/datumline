// App-level tests for the conflicts and refusals of the coaching panel and
// the verification panel (build slice 6, sub-slice 6b, area B3):
// src/evaluation/panels/CoachingPanel.jsx in `coach` mode (the assigned
// Operational Personnel user on an `assigned_ops` record) and
// src/evaluation/panels/VerificationPanel.jsx in `verify` mode (a QA Lead on
// a `coaching_delivered` record), both through src/evaluation/ActionPanel.jsx
// with the results the shared handler src/evaluation/actionResults.js gives
// a panel context. Reused unchanged from slice 5: ConflictDialog.jsx,
// `reviewLatest` in actionResults.js, `UnavailableState` and PreservedText.
//
// Covered here, for each panel: 409 STALE_VERSION through the conflict
// dialog with Review latest (re-bind, keep and re-check the typed inputs, a
// new intent on the latest version, or the preserved-text state when the
// action is gone) and Discard my input, never retried by itself; 409
// INVALID_TRANSITION and 403 NOT_CURRENT_OWNER refetching the record and
// entering the preserved-text state; 403 FORBIDDEN and 404 NOT_FOUND keeping
// a dirty panel on the page under the record guard (Operational Personnel
// can lose visibility through a reassignment); Review changes on the
// changed-remotely banner opening the dirty panel's conflict view without a
// write. The coaching panel's Save coaching draft runs the same cases: its
// conflict choices re-bind, and its refusals preserve, the whole shared form,
// so the next Submit coaching follows them (evaluation-page design,
// Decisions "Secondary send outcomes on the coaching form"). The live-update half of the preserved-text state and the
// unsaved-changes guard are coaching-panel-preserved.test.jsx.
//
// Staged under tests/_pending/slice6/unit/evaluation/ (decision G147,
// docs/research/slice6/decisions-6.md); the 6b pre-flight moves it unchanged
// to tests/unit/evaluation/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts; When an action disappears while the user
// is typing; Banners: the changed-remotely row; Decisions "Review changes
// target" and "Action panels on the dialog machinery") and decisions G134
// (the coaching panel is one form: Submit coaching primary, Save coaching
// draft secondary, both sending the same inputs), G135 (the coaching inputs
// start from the record's `coachingResponse`, so Discard my input re-binds
// them to the latest record's response) and G148 (the coaching and
// verification halves are built and cited here; the More actions dialog
// halves of Reassign and Reopen follow in slices 7 and 10; every marker cited
// here is [x] except UI-PAGE-ERR-048).
//
// Unit only: before slice 7 no second role can change an `assigned_ops` or
// `coaching_delivered` record in the browser, so the other actor of each
// scenario (an Administrator's stage reassignment, the same user's other
// tab, a second QA Lead) lives in the fake server's records.
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in the reader, serves the record reads from
// `server.records` and takes the record actions from `server.actionQueues`
// (a responder may change the stored record first, so a refetch sees the
// server's new state); `replaceRecord` sends a DATA `change` ref on the open
// stream. Records come from tests/helpers/ui/coaching-projections.js. Fake
// timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the other actor
// changes the record at 11:55 AM EDT.
//
// DOM contract (with CoachingPanel.test.jsx and VerificationPanel.test.jsx of
// 6a): the coaching panel is the `data-shortcut-region` element holding the
// h2 starting "Coaching for ", its inputs labelled "Coaching notes",
// "Corrective action", "Coaching delivered on", its buttons named
// ACTION_LABELS.submitCoaching and ACTION_LABELS.saveCoachingDraft; the
// verification panel is the `data-shortcut-region` element holding the h2
// "Verify coaching", its action cards radios named from ACTION_LABELS, the
// Accept and close input labelled "Comment"; the breach category is the
// combobox "Breach category"; the conflict dialog is a dialog holding "{ID}
// changed while you were working" with "Review latest" and "Discard my
// input"; the preserved-text state reads "{action label} is no longer
// available: {reason}." with UI-DS PreservedText ("Copy text", "Dismiss");
// the changed-remotely banner holds "changed this evaluation" and "Review
// changes"; the record guard message is GUARD_MESSAGE.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, label, STATUS_LABELS, TIMELINE_KIND_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bodyText } from '../../helpers/server/signin-app-harness.js';
import { coachEntries, coachingAssigned, coachingDelivered, draftResponse, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import { activeAttemptOf, bannerContaining, GUARD_MESSAGE, mainRegion, PEOPLE, squash, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import { ulidId, userAttemptOwner } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, guardDialog, idempotencyKey, openScoringForm, settle, topBar } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
/** 11:55 AM EDT on Thursday 2026-10-08, five minutes before START_ISO. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
const ADMIN = PEOPLE.administrator;
const OPS = PEOPLE.ops_personnel;
// userId(9) and userId(10): no directory user holds them, so the names come from the record's snapshots.
const QA_LEAD_TWO = Object.freeze({ id: userId(9), name: 'Test QA Lead Two', role: 'qa_lead' });
const OPS_TWO = Object.freeze({ id: userId(10), name: 'Test Ops Personnel Two', role: 'ops_personnel' });

const COACHING = Object.freeze({
  notes: 'Went through the missed appointment question with the navigator.',
  correctiveAction: 'Ask about missed appointments before closing every follow-up call.',
  deliveredOn: '2026-10-07',
});
const ACCEPT_COMMENT = 'Coaching covers the instructions in full.';

// ---------------------------------------------------------------------------
// Timeline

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

// The acknowledgement comes before the base version, so the conflict view never lists it.
const ACKNOWLEDGED = timelineEntry('duplicate_acknowledged', '2026-10-02T16:59:00.000Z', PEOPLE.qas);
const ASSIGNED = timelineEntry('assigned_to_operations', '2026-10-05T17:00:00.000Z', PEOPLE.qa_lead, { statusAfter: 'assigned_ops' });
const SUBMITTED_COACHING = timelineEntry('coaching_submitted', '2026-10-07T17:00:00.000Z', OPS, { statusAfter: 'coaching_delivered' });

// ---------------------------------------------------------------------------
// Records: the coaching panel's (the assigned Operational Personnel user, version 7)

function coachRecord(overrides = {}) {
  return coachingAssigned({ version: 7, allowedActions: coachEntries(), timeline: [ACKNOWLEDGED, ASSIGNED], ...overrides });
}

/** Version 8 after the Administrator's Ops Coaching reassignment back to the same user: coaching stays allowed. */
function coachReassigned(overrides = {}) {
  return coachRecord({
    version: 8,
    updatedByUserId: ADMIN.id,
    updatedAtIso: CHANGED_AT,
    timeline: [ACKNOWLEDGED, ASSIGNED, timelineEntry('sla_reassigned', CHANGED_AT, ADMIN, { reason: 'Owner confirmed after the team change.', stageType: 'ops_coaching' })],
    ...overrides,
  });
}

/** Version 8 whose Ops Coaching attempt passed its deadline on Wednesday: Submit coaching now needs breach documentation. */
function coachOverdue() {
  const base = coachRecord();
  const overdue = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: OPS,
    startedAtIso: '2026-10-05T17:00:00.000Z',
    dueSoonAtIso: '2026-10-07T17:30:00.000Z',
    deadlineIso: '2026-10-07T22:00:00.000Z',
    followUpAtIso: '2026-10-08T22:00:00.000Z',
  });
  return coachReassigned({
    slaAttempts: [...base.slaAttempts.slice(0, -1), overdue],
    activeAttempt: activeAttemptOf(overdue),
    allowedActions: [entryWith('saveCoachingDraft'), entryWith('submitCoaching', { breach: true })],
  });
}

/** Version 8 after the same user submitted coaching from another tab at 11:55 AM EDT: no coaching action is left. */
function coachSubmittedElsewhere() {
  return coachingDelivered({
    version: 8,
    allowedActions: [],
    updatedByUserId: OPS.id,
    updatedAtIso: CHANGED_AT,
    timeline: [ACKNOWLEDGED, ASSIGNED, timelineEntry('coaching_submitted', CHANGED_AT, OPS, { statusAfter: 'coaching_delivered' })],
  });
}

/** Version 8 after the Administrator gave the Ops Coaching stage to another Operational Personnel user. */
function coachOwnedByOpsTwo() {
  const base = coachRecord();
  const attempt = storedAttempt({ n: 3, stageType: 'ops_coaching', owner: OPS_TWO });
  return coachRecord({
    version: 8,
    slaAttempts: [...base.slaAttempts.slice(0, -1), attempt],
    activeAttempt: { ...activeAttemptOf(attempt), currentOwner: userAttemptOwner(OPS_TWO, 3) },
    allowedActions: [],
    updatedByUserId: ADMIN.id,
    updatedAtIso: CHANGED_AT,
    timeline: [ACKNOWLEDGED, ASSIGNED, timelineEntry('sla_reassigned', CHANGED_AT, ADMIN, { reason: 'Test Ops Personnel Two takes this coaching.', stageType: 'ops_coaching' })],
  });
}

// ---------------------------------------------------------------------------
// Records: the verification panel's (the QA Lead, version 7, the verification attempt in the QA Lead pool)

function verifyRecord(overrides = {}) {
  return coachingDelivered({ version: 7, allowedActions: verifyEntries(), timeline: [ACKNOWLEDGED, ASSIGNED, SUBMITTED_COACHING], ...overrides });
}

function verifyReassigned(overrides = {}) {
  return verifyRecord({
    version: 8,
    updatedByUserId: ADMIN.id,
    updatedAtIso: CHANGED_AT,
    timeline: [
      ACKNOWLEDGED,
      ASSIGNED,
      SUBMITTED_COACHING,
      timelineEntry('sla_reassigned', CHANGED_AT, ADMIN, { reason: 'Covering for planned leave.', stageType: 'qa_lead_verification' }),
    ],
    ...overrides,
  });
}

/** Version 8 whose verification attempt passed its deadline: the comment (minLength 10) and breach documentation are required. */
function verifyOverdue() {
  const base = verifyRecord();
  const overdue = storedAttempt({
    n: 4,
    stageType: 'qa_lead_verification',
    owner: null,
    startedAtIso: '2026-10-07T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T17:30:00.000Z',
    deadlineIso: '2026-10-07T22:00:00.000Z',
    followUpAtIso: '2026-10-08T22:00:00.000Z',
  });
  return verifyReassigned({
    slaAttempts: [...base.slaAttempts.slice(0, -1), overdue],
    activeAttempt: activeAttemptOf(overdue),
    allowedActions: [entryWith('acceptCoaching', { comment: true, breach: true }, 10), entryWith('returnCoaching', { reason: true, breach: true })],
  });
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

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

function entryWith(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

// ---------------------------------------------------------------------------
// Responses

function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { details = {}, requestId = `req-${code.toLowerCase().replace(/_/g, '-')}` } = {}) {
  return reply(status, { error: { code, message, fields: {}, details: { requestId, ...details } } });
}

// ---------------------------------------------------------------------------
// The page

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function panelUnder(match) {
  const heading = [...document.querySelectorAll('h2')].find((h) => match(squash(h.textContent)));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

function recordReads() {
  return app.fake.requestsTo('GET', RECORD_PATH).length;
}

/** The innermost dialog whose text holds the conflict title, or null. */
function conflictDialog() {
  const title = squash(`${EVAL_ID} changed while you were working`);
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => squash(el.textContent).includes(title));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The preserved-text block holding `text`: the smallest element with it and Copy text and Dismiss buttons. */
function preservedBlock(text) {
  const hits = [...document.querySelectorAll('div, section')].filter(
    (el) => (el.textContent ?? '').includes(text) && within(el).queryByRole('button', { name: 'Copy text' }) && within(el).queryByRole('button', { name: 'Dismiss' }),
  );
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

function enabledButtonsNamed(name) {
  return screen.queryAllByRole('button', { name }).filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
}

// ---------------------------------------------------------------------------
// The two panels, driven the same way

/**
 * Each driver opens its panel on version 7, makes it dirty with its typed text, sends its action, and
 * knows the records the other actor leaves behind.
 */
const COACHING_PANEL = {
  name: 'the coaching panel',
  role: 'ops_personnel',
  action: 'submitCoaching',
  label: ACTION_LABELS.submitCoaching,
  typed: COACHING.notes,
  statusKey: 'assigned_ops',
  record: coachRecord,
  stillAllowed: coachReassigned,
  overdue: coachOverdue,
  gone: coachSubmittedElsewhere,
  goneActor: OPS,
  ownedByOther: coachOwnedByOpsTwo,
  otherOwner: OPS_TWO,
  panel: () => panelUnder((text) => text.startsWith(squash('Coaching for '))),
  typedField: (root) => within(root).getByRole('textbox', { name: /^Coaching notes/i }),
  async fill(notes = COACHING.notes) {
    const root = this.panel();
    await type(within(root).getByRole('textbox', { name: /^Coaching notes/i }), notes);
    await type(within(root).getByRole('textbox', { name: /^Corrective action/i }), COACHING.correctiveAction);
    await type(within(root).getByLabelText(/^Coaching delivered on/i), COACHING.deliveredOn);
  },
  sentText: (body) => body.notes,
};

const VERIFICATION_PANEL = {
  name: 'the verification panel',
  role: 'qa_lead',
  action: 'acceptCoaching',
  label: ACTION_LABELS.acceptCoaching,
  typed: ACCEPT_COMMENT,
  statusKey: 'coaching_delivered',
  record: verifyRecord,
  stillAllowed: verifyReassigned,
  overdue: verifyOverdue,
  gone: verifyAcceptedByLeadTwo,
  goneActor: QA_LEAD_TWO,
  ownedByOther: verifyOwnedByLeadTwo,
  otherOwner: QA_LEAD_TWO,
  panel: () => panelUnder((text) => text === squash('Verify coaching')),
  typedField: (root) => within(root).getByRole('textbox', { name: /^Comment/i }),
  async fill(comment = ACCEPT_COMMENT) {
    const root = this.panel();
    if (!within(root).queryByRole('textbox', { name: /^Comment/i })) {
      await click(within(root).getByRole('radio', { name: new RegExp(`^${escapeRegExp(this.label)}`) }));
    }
    await type(within(this.panel()).getByRole('textbox', { name: /^Comment/i }), comment);
  },
  sentText: (body) => body.comment,
};

function panelOf(driver) {
  const found = driver.panel();
  expect(found, driver.name).not.toBeNull();
  return found;
}

async function openDirty(driver, queue = []) {
  app = await openScoringForm({ role: driver.role, hash: HASH, records: [driver.record()] });
  app.server.actionQueues[driver.action] = [...queue];
  await settle(40);
  panelOf(driver);
  await driver.fill();
  return app;
}

async function send(driver) {
  await click(within(panelOf(driver)).getByRole('button', { name: driver.label }));
}

function sends(driver) {
  return app.actions(EVAL_ID, driver.action);
}

/** The conflict view shows who, when, the status before and after, and only the timeline entries after the base version. */
function expectConflictContent(view, driver) {
  const text = squash(view.textContent);
  expect(text).toContain(squash(ADMIN.name));
  expect(view.textContent).toMatch(/11:55\s*AM/);
  expect(text).toContain(squash(label(STATUS_LABELS, driver.statusKey)));
  expect(text).toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));
  expect(text, 'the entry from before the base version is not part of the change').not.toContain(squash(TIMELINE_KIND_LABELS.duplicate_acknowledged));
}

// ---------------------------------------------------------------------------

describe.each([
  ['the coaching panel (Submit coaching)', COACHING_PANEL],
  ['the verification panel (Accept and close)', VERIFICATION_PANEL],
])('%s', (_title, driver) => {
  describe('409 STALE_VERSION', () => {
    /** The dirty panel refused as stale, with `latest` stored and sent as details.latest. */
    async function stale(latest) {
      await openDirty(driver, [
        () => {
          app.server.records.set(EVAL_ID, latest);
          return failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { details: { latest } });
        },
      ]);
      await send(driver);
      return conflictDialog();
    }

    // @spec UI-PAGE-ERR-016
    it('opens the conflict dialog "{ID} changed while you were working" with who, when, the status before and after and the timeline since the base version', async () => {
      const view = await stale(driver.stillAllowed());
      expect(view, 'the conflict dialog').not.toBeNull();
      expectConflictContent(view, driver);
    });

    // @spec UI-PAGE-ERR-017
    it('offers Review latest and Discard my input', async () => {
      const view = await stale(driver.stillAllowed());
      expect(within(view).getByRole('button', { name: 'Review latest' })).toBeEnabled();
      expect(within(view).getByRole('button', { name: 'Discard my input' })).toBeEnabled();
    });

    // @spec UI-PAGE-ERR-018, UI-PAGE-ERR-020
    it('on Review latest re-binds the panel to the latest record, keeps the typed text and sends a new intent on its version', async () => {
      const view = await stale(driver.stillAllowed());
      app.server.actionQueues[driver.action] = [actionOk({ ...driver.gone(), version: 9 })];

      await click(within(view).getByRole('button', { name: 'Review latest' }));
      expect(conflictDialog()).toBeNull();
      expect(driver.typedField(panelOf(driver))).toHaveValue(driver.typed);

      await send(driver);
      const sent = sends(driver);
      expect(sent).toHaveLength(2);
      expect(sent[0].body.baseVersion).toBe(7);
      expect(sent[1].body.baseVersion, 'bound to the latest record').toBe(8);
      expect(driver.sentText(sent[1].body)).toBe(driver.typed);
      expect(idempotencyKey(sent[1])).toBeTruthy();
      expect(idempotencyKey(sent[1]), 'a new intent').not.toBe(idempotencyKey(sent[0]));
    });

    // @spec UI-PAGE-ERR-019
    it('on Review latest keeps the typed text and re-checks it against the latest requires (breach documentation now required)', async () => {
      const view = await stale(driver.overdue());
      await click(within(view).getByRole('button', { name: 'Review latest' }));

      const root = panelOf(driver);
      expect(driver.typedField(root)).toHaveValue(driver.typed);
      expect(within(root).getByRole('combobox', { name: /Breach category/i }), 'the breach fields the latest record requires').toBeTruthy();
      expect(within(root).getByRole('button', { name: driver.label }), 'held until the breach fields are filled').toBeDisabled();
      expect(sends(driver)).toHaveLength(1);
    });

    // @spec UI-PAGE-ERR-021
    it('on Review latest with the action no longer allowed enters the preserved-text state with the typed text', async () => {
      const view = await stale(driver.gone());
      await click(within(view).getByRole('button', { name: 'Review latest' }));

      expect(bodyText()).toContain(`${driver.label} is no longer available:`);
      expect(preservedBlock(driver.typed), 'the typed text in PreservedText').not.toBeNull();
      expect(enabledButtonsNamed(driver.label)).toHaveLength(0);
      expect(sends(driver)).toHaveLength(1);
    });

    // @spec UI-PAGE-ERR-022
    it('on Discard my input clears the typed text and re-binds the panel to the latest record', async () => {
      const view = await stale(driver.stillAllowed());
      app.server.actionQueues[driver.action] = [actionOk({ ...driver.gone(), version: 9 })];

      await click(within(view).getByRole('button', { name: 'Discard my input' }));
      expect(conflictDialog()).toBeNull();
      const typed = [...(driver.panel()?.querySelectorAll('textarea, input') ?? [])].filter((el) => el.value === driver.typed);
      expect(typed, 'the typed text is gone').toEqual([]);

      const fresh = 'Written again after the reassignment, against the latest record.';
      await driver.fill(fresh);
      await send(driver);
      const sent = sends(driver);
      expect(sent).toHaveLength(2);
      expect(sent[1].body.baseVersion).toBe(8);
      expect(driver.sentText(sent[1].body)).toBe(fresh);
    });

    // @spec UI-PAGE-ERR-023
    it('never sends the refused action again by itself', async () => {
      await stale(driver.stillAllowed());
      expect(sends(driver)).toHaveLength(1);
      await act(async () => {
        await advance(120_000);
      });
      await settle(20);
      expect(sends(driver)).toHaveLength(1);
    });
  });

  describe('Review changes on the changed-remotely banner', () => {
    // @spec UI-PAGE-BANNER-008
    it('opens the conflict view of the dirty panel without sending any write', async () => {
      await openDirty(driver);
      await app.replaceRecord(driver.stillAllowed());
      const writesBefore = app.writes().length;

      const banner = bannerContaining('changed this evaluation');
      expect(banner, 'the changed-remotely banner').not.toBeNull();
      await click(within(banner).getByRole('button', { name: 'Review changes' }));

      expect(app.writes().length, 'no write sent').toBe(writesBefore);
      expect(sends(driver)).toHaveLength(0);
      const view = conflictDialog();
      expect(view, 'the panel conflict view').not.toBeNull();
      expectConflictContent(view, driver);
      // The conflict view is modal, so the panel behind it is out of the accessibility tree until it closes.
      const field = [...panelOf(driver).querySelectorAll('textarea')].find((el) => el.value === driver.typed);
      expect(field, 'the typed text is kept behind the view').toBeDefined();
    });
  });

  describe('409 INVALID_TRANSITION', () => {
    const MESSAGE = 'This action is not allowed in the current state.';

    /** The other actor moved the record on while the user typed: the server state changes, then refuses. */
    async function refused() {
      const latest = driver.gone();
      await openDirty(driver, [
        () => {
          app.server.records.set(EVAL_ID, latest);
          return failure(409, 'INVALID_TRANSITION', MESSAGE, { details: { status: latest.status, allowedFrom: [driver.statusKey] } });
        },
      ]);
      const reads = recordReads();
      await send(driver);
      return reads;
    }

    // @spec UI-PAGE-ERR-024
    it('refetches the evaluation', async () => {
      const readsBefore = await refused();
      expect(recordReads()).toBeGreaterThan(readsBefore);
    });

    // @spec UI-PAGE-ERR-025, UI-PAGE-KEEP-002, UI-PAGE-KEEP-003
    it('enters the preserved-text state with "{actor} {action} at {time}" from the refetched record\'s latest timeline entry', async () => {
      await refused();
      const text = bodyText();
      const sentence = new RegExp(`${escapeRegExp(driver.label)} is no longer available: ${escapeRegExp(driver.goneActor.name)} [^.]* at 11:55\\s*AM[^.]*\\.`);
      expect(text).toMatch(sentence);
      expect(text.match(sentence)[0], 'not the server message').not.toContain(MESSAGE);
      expect(preservedBlock(driver.typed), 'the typed text in PreservedText').not.toBeNull();
      expect(sends(driver)).toHaveLength(1);
    });
  });

  describe('403 NOT_CURRENT_OWNER', () => {
    async function refused() {
      await openDirty(driver, [
        () => {
          app.server.records.set(EVAL_ID, driver.ownedByOther());
          return failure(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.');
        },
      ]);
      const reads = recordReads();
      await send(driver);
      return reads;
    }

    // @spec UI-PAGE-ERR-026
    it('shows "{owner} now owns this stage." with the owner from the refetched record', async () => {
      await refused();
      expect(bodyText()).toContain(`${driver.otherOwner.name} now owns this stage.`);
    });

    // @spec UI-PAGE-ERR-027
    it('refetches the evaluation and, with the action gone, keeps the typed text in the preserved-text state', async () => {
      const readsBefore = await refused();
      expect(recordReads()).toBeGreaterThan(readsBefore);
      expect(enabledButtonsNamed(driver.label)).toHaveLength(0);
      expect(preservedBlock(driver.typed), 'the typed text in PreservedText').not.toBeNull();
      expect(sends(driver)).toHaveLength(1);
    });
  });

  describe('403 FORBIDDEN and 404 NOT_FOUND', () => {
    // @spec UI-PAGE-ERR-028, UI-PAGE-ERR-029, UI-PAGE-KEEP-001, UI-PAGE-KEEP-004
    it.each([
      ['FORBIDDEN', 403, 'You do not have access to this evaluation.'],
      ['NOT_FOUND', 404, 'Evaluation not found.'],
    ])('on %s keeps the user on the page with the record guard in the record column and the dirty panel in its preserved-text state', async (code, status, message) => {
      await openDirty(driver, [
        () => {
          app.server.records.delete(EVAL_ID);
          return failure(status, code, message);
        },
      ]);
      await send(driver);

      expect(window.location.hash).toBe(HASH);
      expect(bodyText()).toContain(GUARD_MESSAGE);
      expect(mainRegion().querySelector('#summary'), 'the record column is replaced').toBeNull();
      expect(driver.panel(), 'the panel stays mounted').not.toBeNull();
      expect(bodyText()).toContain(`${driver.label} is no longer available: ${message}`);
      expect(preservedBlock(driver.typed), 'the typed text in PreservedText').not.toBeNull();
      expect(guardDialog(), 'no forced navigation dialog').toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// The coaching panel's secondary button sends the same inputs, so its refusals follow the same rules.

describe('the coaching panel (Save coaching draft)', () => {
  const SAVE = ACTION_LABELS.saveCoachingDraft;
  const SUBMIT = ACTION_LABELS.submitCoaching;

  /** The coaching panel on version 7, dirty with the typed coaching, its draft save answered by `responder`. */
  async function saveDirty(responder) {
    app = await openScoringForm({ role: 'ops_personnel', hash: HASH, records: [coachRecord()] });
    app.server.actionQueues.saveCoachingDraft = [responder];
    await settle(40);
    await COACHING_PANEL.fill();
    const reads = recordReads();
    await click(within(panelOf(COACHING_PANEL)).getByRole('button', { name: SAVE }));
    return reads;
  }

  /** A stale draft save with `latest` stored and sent as details.latest; the conflict dialog it opens. */
  async function staleSave(latest) {
    await saveDirty(() => {
      app.server.records.set(EVAL_ID, latest);
      return failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { details: { latest } });
    });
    const view = conflictDialog();
    expect(view, 'the conflict dialog').not.toBeNull();
    return view;
  }

  // @spec UI-PAGE-ERR-016, UI-PAGE-ERR-023
  it('opens the conflict dialog after a stale draft save and never sends the save again by itself', async () => {
    const view = await staleSave(coachReassigned());
    expectConflictContent(view, COACHING_PANEL);
    await act(async () => {
      await advance(120_000);
    });
    await settle(20);
    expect(app.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(1);
    expect(app.actions(EVAL_ID, 'submitCoaching')).toHaveLength(0);
  });

  // @spec UI-PAGE-ERR-018, UI-PAGE-ERR-020
  it('on Review latest re-binds the whole form, so Submit coaching keeps the typed text and is a new intent on the latest version', async () => {
    const view = await staleSave(coachReassigned());
    app.server.actionQueues.submitCoaching = [actionOk({ ...coachSubmittedElsewhere(), version: 9 })];

    await click(within(view).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();
    expect(COACHING_PANEL.typedField(panelOf(COACHING_PANEL))).toHaveValue(COACHING.notes);

    await click(within(panelOf(COACHING_PANEL)).getByRole('button', { name: SUBMIT }));
    const [saved] = app.actions(EVAL_ID, 'saveCoachingDraft');
    const submitted = app.actions(EVAL_ID, 'submitCoaching');
    expect(saved.body.baseVersion).toBe(7);
    expect(submitted).toHaveLength(1);
    expect(submitted[0].body.baseVersion, 'the primary is bound to the latest record').toBe(8);
    expect(submitted[0].body.notes).toBe(COACHING.notes);
    expect(idempotencyKey(submitted[0])).toBeTruthy();
    expect(idempotencyKey(submitted[0]), 'a new intent').not.toBe(idempotencyKey(saved));
  });

  // @spec UI-PAGE-ERR-019
  it('on Review latest re-checks the typed text against the latest requires of Submit coaching (breach documentation now required)', async () => {
    const view = await staleSave(coachOverdue());
    await click(within(view).getByRole('button', { name: 'Review latest' }));

    const root = panelOf(COACHING_PANEL);
    expect(COACHING_PANEL.typedField(root)).toHaveValue(COACHING.notes);
    expect(within(root).getByRole('combobox', { name: /Breach category/i }), 'the breach fields the latest record requires').toBeTruthy();
    expect(within(root).getByRole('button', { name: SUBMIT }), 'held until the breach fields are filled').toBeDisabled();
    expect(app.actions(EVAL_ID, 'submitCoaching')).toHaveLength(0);
  });

  // @spec UI-PAGE-ERR-021
  it('on Review latest with the draft save no longer allowed enters the preserved-text state with the typed coaching', async () => {
    const view = await staleSave(coachSubmittedElsewhere());
    await click(within(view).getByRole('button', { name: 'Review latest' }));

    expect(bodyText()).toContain(`${SAVE} is no longer available:`);
    expect(preservedBlock(COACHING.notes), 'the typed coaching in PreservedText').not.toBeNull();
    expect(enabledButtonsNamed(SAVE)).toHaveLength(0);
    expect(enabledButtonsNamed(SUBMIT)).toHaveLength(0);
    expect(app.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-022
  it.each([
    ['Submit coaching', 'submitCoaching'],
    ['Save coaching draft', 'saveCoachingDraft'],
  ])('on Discard my input clears the typed coaching, and the next %s is sent on the latest version', async (_name, action) => {
    const view = await staleSave(coachReassigned());
    app.server.actionQueues[action] = [actionOk({ ...coachReassigned(), version: 9 })];

    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    expect(conflictDialog()).toBeNull();
    const typed = [...(COACHING_PANEL.panel()?.querySelectorAll('textarea, input') ?? [])].filter((el) => el.value === COACHING.notes);
    expect(typed, 'the typed coaching is gone').toEqual([]);

    const fresh = 'Written again after the reassignment, against the latest record.';
    await COACHING_PANEL.fill(fresh);
    await click(within(panelOf(COACHING_PANEL)).getByRole('button', { name: ACTION_LABELS[action] }));
    const sent = app.actions(EVAL_ID, action);
    const last = sent[sent.length - 1];
    expect(sent).toHaveLength(action === 'saveCoachingDraft' ? 2 : 1);
    expect(last.body.baseVersion).toBe(8);
    expect(last.body.notes).toBe(fresh);
  });

  // @spec UI-PAGE-ERR-022
  it('on Discard my input starts the form again from the latest record, so a draft saved in another tab shows clean and is sent as saved', async () => {
    const SAVED_ELSEWHERE = 'Saved from the other tab before this one sent.';
    const latest = coachReassigned({
      coachingResponse: draftResponse(1, { notes: SAVED_ELSEWHERE, correctiveAction: COACHING.correctiveAction, coachingDeliveredDate: COACHING.deliveredOn }, { savedAtIso: CHANGED_AT }),
    });
    const view = await staleSave(latest);
    app.server.actionQueues.saveCoachingDraft = [actionOk({ ...latest, version: 9 })];

    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    expect(conflictDialog()).toBeNull();
    const root = panelOf(COACHING_PANEL);
    expect(COACHING_PANEL.typedField(root), 'the latest saved draft, not the response the panel opened with').toHaveValue(SAVED_ELSEWHERE);
    expect(within(root).getByRole('textbox', { name: /^Corrective action/i })).toHaveValue(COACHING.correctiveAction);

    await click(within(root).getByRole('button', { name: SAVE }));
    const sent = app.actions(EVAL_ID, 'saveCoachingDraft');
    expect(sent).toHaveLength(2);
    expect(sent[1].body.baseVersion).toBe(8);
    expect(sent[1].body.notes, 'the saved draft is sent back unchanged').toBe(SAVED_ELSEWHERE);
  });

  // @spec UI-PAGE-ERR-022
  it('on Discard my input discards the conflicted intent, so the Save status no longer reads Needs review', async () => {
    const view = await staleSave(coachReassigned());
    // The modal conflict dialog hides the top bar from the accessibility tree, so its text is read.
    expect(topBar().textContent, 'the conflicted draft save').toContain('Needs review');

    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    expect(conflictDialog()).toBeNull();
    expect(topBar().textContent).not.toContain('Needs review');
  });

  // @spec UI-PAGE-ERR-048
  it('builds the conflict from a fresh read when details.latest is the undecorated projection, so Discard keeps the coaching panel', async () => {
    const SAVED_ELSEWHERE = 'Saved from the other tab before this one sent.';
    const latest = coachReassigned({ coachingResponse: draftResponse(1, { notes: SAVED_ELSEWHERE }, { savedAtIso: CHANGED_AT }) });
    // The server's details.latest is IAM's projection only: no allowedActions, activeAttempt or timeline (DATA-API-041).
    const { allowedActions: _actions, activeAttempt: _attempt, timeline: _timeline, ...projected } = latest;
    await saveDirty(() => {
      app.server.records.set(EVAL_ID, latest);
      return failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { details: { latest: projected } });
    });
    const view = conflictDialog();
    expect(view, 'the conflict dialog').not.toBeNull();
    expect(squash(view.textContent), 'the entries come from the fresh read').toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));

    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    const root = panelOf(COACHING_PANEL);
    expect(COACHING_PANEL.typedField(root)).toHaveValue(SAVED_ELSEWHERE);
    expect(within(root).getByRole('button', { name: SAVE }), 'the panel still offers its actions').toBeEnabled();
  });

  // @spec UI-PAGE-ERR-022
  it('after Discard my input against a latest saved draft the form is clean, so leaving raises no unsaved-changes dialog', async () => {
    const latest = coachReassigned({ coachingResponse: draftResponse(1, { notes: 'Saved from the other tab before this one sent.' }, { savedAtIso: CHANGED_AT }) });
    const view = await staleSave(latest);
    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes dialog').toBeNull();
  });

  // @spec UI-PAGE-ERR-024, UI-PAGE-ERR-025
  it('on 409 INVALID_TRANSITION refetches the evaluation and keeps the typed coaching under "{actor} {action} at {time}" from the latest timeline entry', async () => {
    const MESSAGE = 'This action is not allowed in the current state.';
    const latest = coachSubmittedElsewhere();
    const readsBefore = await saveDirty(() => {
      app.server.records.set(EVAL_ID, latest);
      return failure(409, 'INVALID_TRANSITION', MESSAGE, { details: { status: latest.status, allowedFrom: ['assigned_ops'] } });
    });

    expect(recordReads()).toBeGreaterThan(readsBefore);
    const sentence = new RegExp(`${escapeRegExp(SAVE)} is no longer available: ${escapeRegExp(OPS.name)} [^.]* at 11:55\\s*AM[^.]*\\.`);
    const text = bodyText();
    expect(text).toMatch(sentence);
    expect(text.match(sentence)[0], 'not the server message').not.toContain(MESSAGE);
    expect(preservedBlock(COACHING.notes), 'the typed coaching in PreservedText').not.toBeNull();
    expect(app.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-026, UI-PAGE-ERR-027
  it('on 403 NOT_CURRENT_OWNER refetches the evaluation, names the new owner and keeps the typed coaching in the preserved-text state', async () => {
    const readsBefore = await saveDirty(() => {
      app.server.records.set(EVAL_ID, coachOwnedByOpsTwo());
      return failure(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.');
    });

    expect(recordReads()).toBeGreaterThan(readsBefore);
    expect(bodyText()).toContain(`${OPS_TWO.name} now owns this stage.`);
    expect(enabledButtonsNamed(SAVE)).toHaveLength(0);
    expect(preservedBlock(COACHING.notes), 'the typed coaching in PreservedText').not.toBeNull();
    expect(app.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-028, UI-PAGE-ERR-029, UI-PAGE-KEEP-001
  it.each([
    ['FORBIDDEN', 403, 'You do not have access to this evaluation.'],
    ['NOT_FOUND', 404, 'Evaluation not found.'],
  ])('on %s keeps the user on the page under the record guard and the dirty panel in its preserved-text state', async (code, status, message) => {
    await saveDirty(() => {
      app.server.records.delete(EVAL_ID);
      return failure(status, code, message);
    });

    expect(window.location.hash).toBe(HASH);
    expect(bodyText()).toContain(GUARD_MESSAGE);
    expect(mainRegion().querySelector('#summary'), 'the record column is replaced').toBeNull();
    expect(COACHING_PANEL.panel(), 'the panel stays mounted').not.toBeNull();
    expect(bodyText()).toContain(`${SAVE} is no longer available: ${message}`);
    expect(preservedBlock(COACHING.notes), 'the typed coaching in PreservedText').not.toBeNull();
    expect(guardDialog(), 'no forced navigation dialog').toBeNull();
  });
});
