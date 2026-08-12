// App-level tests for the pipeline side panel, src/work/PipelineSidePanel.jsx
// hosted by the pipeline board (src/work/PipelineBoard.jsx) on `#/pipeline`
// (sub-slice 3d, area D3): opening from a card and from a `peek` URL, the
// header and summary, the read-only state of slice 3 (decision G5: no
// decision panel and no More actions until their dialogs ship), `peek`
// independent of the board's filters, the record guard for invalid, deleted,
// not found, forbidden and revoked peeks, the "changed by" notice with a
// summary refresh, the "no longer matches these filters" note on a live
// update, and Escape returning focus to the card.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the work-queues design (Evaluation Pipeline
// Board: Columns, Card, Side panel, Keyboard; URL grammar), the evaluation
// workflow design (GET /api/evaluations/:id with allowedActions,
// activeAttempt and timeline; EvaluationSummary rows of GET /api/evaluations
// with the `ids` parameter; the visibility matrix: a deleted draft is visible
// in full to an Administrator only), the data-platform design (change refs
// `{ collection, id, version, op }`, `revoked` with no version) and the
// shell-and-navigation design (record guard message "This record is no longer
// available to you"; "{actor} changed this evaluation at {time}.").
//
// Contract choices where the designs leave the detail open:
//   - The side panel is the only element with role "dialog" on the pipeline
//     while it is open (the Sheet primitive is a Radix dialog).
//   - A card is the innermost button in main whose text holds the card's
//     evaluation ID.
//   - "The latest return reason" is the `returnReason` text of the latest
//     `returned` entry in `reworkHistory`; the earlier round's text is not
//     shown.
//   - Width (480 px) and full screen below 768 px need real layout and are
//     checked in tests/e2e/pipeline-side-panel.spec.js.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { attemptView } from '../../../src/domain/sla.js';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QA_LEAD,
  QA_LEAD_ID,
  QAS_ID,
  SESSION_INFO,
  STORE_EPOCH,
  createFakeApi,
  reply,
  replyError,
  userId,
} from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_OTHER_ID, buildEvaluation, result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { DIRECTORY, buildOpenAttempt } from '../../helpers/server/sla-close-fixtures.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const GUARD_MESSAGE = 'This record is not available to you';
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';

const PEEKED = 'EV-1034';
const RETURNED = 'EV-1036';
const OTHER_CARD = 'EV-1040';
const NOT_FOUND_ID = 'EV-4040';
const FORBIDDEN_ID = 'EV-4030';
const DELETED_ID = 'EV-4100';
const SCRIPTED_IDS = [PEEKED, RETURNED, OTHER_CARD, NOT_FOUND_ID, FORBIDDEN_ID, DELETED_ID];

const ADMIN_ID = userId(30);
const OPS_ID = userId(31);
const ATTEMPT_NOW = '2026-10-05T15:40:00.000Z';

const OPS_INSTRUCTIONS = 'Coach on booking the follow-up before ending the call.';
const L2_COMMENT = 'Did not ask about the missed appointment.';
const L3_HIGH_COMMENT = 'Clear closing summary with next steps.';
const L3_LOW_COMMENT = 'No closing summary was given.';
const FIRST_RETURN = 'First round: the L1 rating needs evidence from the call.';
const LATEST_RETURN = 'Second round: the closing summary comment does not match 04:35.';

const AUTH_ME_ADMIN = Object.freeze({
  data: {
    user: {
      id: ADMIN_ID,
      name: 'Test Administrator',
      email: 'admin@test.local',
      role: 'administrator',
      programCodes: [],
      capabilities: [...capabilitiesFor('administrator')],
    },
    session: { ...SESSION_INFO },
  },
});

const DIRECTORY_USERS = Object.freeze([
  { id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] },
  { id: QAS_ID, name: 'Test QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] },
  { id: ADMIN_ID, name: 'Test Administrator', role: 'administrator', status: 'active', programCodes: [] },
  { id: OPS_ID, name: 'Test Operations', role: 'ops_personnel', status: 'active', programCodes: ['HAVEN'] },
]);

// ---------------------------------------------------------------------------
// Records

function attemptFor(stageType) {
  return attemptView(buildOpenAttempt({ stageType }), ATTEMPT_NOW, DIRECTORY);
}

/** The GET /api/evaluations/:id projection of an evaluation With Operations, read by the QA Lead. */
function withOperations(overrides = {}) {
  const base = buildEvaluation({ versionCount: 1 });
  return {
    ...base,
    id: PEEKED,
    version: 7,
    updatedByUserId: QA_LEAD_ID,
    programNameSnapshot: 'Haven',
    qasNameSnapshot: 'Test QAS',
    assignedOpsUserId: OPS_ID,
    assignedOpsNameSnapshot: 'Test Operations',
    opsAssigneeUserIds: [OPS_ID],
    status: 'assigned_ops',
    submittedAtIso: '2026-10-02T15:12:00.000Z',
    closedAtIso: null,
    // L1 5, L2 2, L3 4 under weights 40, 30, 30: 76.0, Medium; RF-04 (high) raises the effective severity to High.
    content: validContent({
      results: {
        L1: result(5),
        L2: result(2, { comment: L2_COMMENT }),
        L3: result(4, { comment: L3_HIGH_COMMENT }),
      },
      flags: { 'RF-04': selectedFlag('RF-04') },
    }),
    score: 76,
    scoreClassification: 'medium',
    effectiveSeverity: 'high',
    reviewDecisions: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000001',
        decision: 'assigned_to_operations',
        versionNumber: 1,
        decidedAtIso: '2026-10-03T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: null,
        instructions: OPS_INSTRUCTIONS,
        assignedOpsUserId: OPS_ID,
        completedAttemptId: 'ATT-01JA4M3Z8K0000000000000009',
        returnReasonCodes: [],
      },
    ],
    reworkHistory: [],
    coachingResponse: null,
    allowedActions: ['restoreDraft'],
    activeAttempt: attemptFor('ops_coaching'),
    timeline: [],
    ...overrides,
  };
}

function returnedEntry(round, returnReason) {
  return {
    id: `HIS-01JA4M3Z8K000000000000010${round}`,
    kind: 'returned',
    round,
    source: 'qa_lead_return',
    returnReason,
    reworkTargets: ['content.results.L3'],
    returnedByUserId: QA_LEAD_ID,
    returnedAtIso: `2026-10-0${2 + round}T15:00:00.000Z`,
    returnedVersionNumber: round,
    qasReworkAttemptId: `ATT-01JA4M3Z8K000000000000020${round}`,
  };
}

/** A record returned for rework twice, read by the QA Lead in the latest version view. */
function returnedTwice() {
  return withOperations({
    id: RETURNED,
    status: 'returned',
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    reworkInProgress: true,
    // L1 5, L2 5, L3 1: 76.0, Medium, no flags.
    content: validContent({ results: { L1: result(5), L2: result(5), L3: result(1, { comment: L3_LOW_COMMENT }) } }),
    effectiveSeverity: 'medium',
    reviewDecisions: [],
    reworkHistory: [returnedEntry(1, FIRST_RETURN), returnedEntry(2, LATEST_RETURN)],
    allowedActions: [],
    activeAttempt: attemptFor('qas_rework'),
  });
}

function submittedCard() {
  return withOperations({
    id: OTHER_CARD,
    status: 'submitted',
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    reviewDecisions: [],
    allowedActions: [],
    activeAttempt: attemptFor('qa_lead_review'),
  });
}

/** The EvaluationSummary row of a projection. */
function summaryOf(record) {
  return {
    id: record.id,
    version: record.version,
    status: record.status,
    programCode: record.programCode,
    careNavigatorId: record.content.careNavigatorId,
    careNavigatorNameSnapshot: record.content.careNavigatorNameSnapshot,
    qasUserId: record.qasUserId,
    assignedQasUserId: record.assignedQasUserId,
    assignedOpsUserId: record.assignedOpsUserId,
    score: record.score,
    scoreClassification: record.scoreClassification,
    effectiveSeverity: record.effectiveSeverity,
    flags: Object.entries(record.content.flags).map(([code, flag]) => ({ code, kind: flag.kind })),
    mrnMasked: maskMrn(record.content.mrn),
    encounterTypeId: record.content.encounterTypeId,
    encounterLocal: record.content.encounterLocal,
    encounterAtIso: record.content.encounterAtIso,
    timezone: record.content.timezone,
    updatedAtIso: record.updatedAtIso,
    allowedActions: record.allowedActions,
    activeAttempt: record.activeAttempt,
  };
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

/** GET /api/evaluations: `ids`, `status` and `scoreClassification` filter the live (not deleted) records. */
function listResponder(request) {
  const query = new URLSearchParams(request.query);
  let rows = [...server.records.values()].filter((r) => !r.deleted).map(summaryOf);
  const ids = query.get('ids');
  if (ids !== null) {
    const wanted = ids.split(',');
    const found = rows.filter((r) => wanted.includes(r.id));
    const missing = wanted.filter((id) => !found.some((r) => r.id === id));
    return reply(200, { data: found, meta: meta({ nextCursor: null, ...(missing.length ? { missing } : {}) }) });
  }
  const status = query.get('status');
  if (status) rows = rows.filter((r) => status.split(',').includes(r.status));
  const classification = query.get('scoreClassification');
  if (classification) rows = rows.filter((r) => classification.split(',').includes(r.scoreClassification));
  return reply(200, { data: rows, meta: meta({ nextCursor: null, total: rows.length, excluded: {} }) });
}

/** GET /api/evaluations/:id from the scripted records and errors; anything else is 404 NOT_FOUND. */
function recordResponder(id) {
  return () => {
    const error = server.errors.get(id);
    if (error) return error;
    const record = server.records.get(id);
    if (!record) return replyError(404, 'NOT_FOUND', 'Evaluation not found.');
    return reply(200, { data: record, meta: meta() });
  };
}

function put(record) {
  server.records.set(record.id, record);
}

/** Sign in as `authMe`, render the App at `hash`, confirm the live stream and wait for the pipeline. */
async function openPipeline(hash, { authMe = AUTH_ME_QA_LEAD, users = DIRECTORY_USERS } = {}) {
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.users = users.map((u) => ({ ...u, programCodes: [...u.programCodes] }));
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of SCRIPTED_IDS) fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  // `hidden: true`: with a `peek` in the URL the modal Sheet is already open, which hides the page behind it
  // from assistive technology (UI-DS-OVERLAY-001; work-queues Side panel: closed by Escape, close button or scrim).
  await screen.findByRole('heading', { level: 1, name: /Pipeline/, hidden: true }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return { fake, stream };
}

async function emitChange(stream, changes) {
  server.storeRev += 1;
  const { payload, id } = changeEvent(server.storeRev, changes);
  await act(async () => {
    stream.emit('change', payload, { id });
  });
}

// ---------------------------------------------------------------------------
// DOM helpers

function main() {
  return document.getElementById('main-content');
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

/** The open side panel, once it shows `text`. */
async function panelShowing(text) {
  return waitFor(() => {
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(text);
    return dialog;
  }, FIND);
}

/** The card of `id`: the innermost button in main whose text holds the ID. */
async function cardFor(id) {
  return waitFor(() => {
    const buttons = [...main().querySelectorAll('button, [role="button"]')].filter((b) => (b.textContent ?? '').includes(id));
    const card = buttons.find((b) => !buttons.some((other) => other !== b && b.contains(other)));
    if (!card) throw new Error(`No card for ${id}`);
    return card;
  }, FIND);
}

function text(element) {
  return (element.textContent ?? '').replace(/\s+/g, ' ');
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  server = { records: new Map(), errors: new Map(), storeRev: 42 };
  put(withOperations());
  put(returnedTwice());
  put(submittedCard());
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('opening the side panel', () => {
  // @spec UI-WORK-PANEL-004
  it('opens the side panel on the evaluation named by `peek` when the pipeline route loads', async () => {
    const { fake } = await openPipeline(`#/pipeline?peek=${PEEKED}`);

    const dialog = await panelShowing(PEEKED);
    expect(fake.requestsTo('GET', `${LIST_PATH}/${PEEKED}`).length).toBeGreaterThan(0);
    expect(text(dialog)).toContain('Test Navigator One');
  });

  // @spec UI-WORK-PANEL-003
  it('mirrors the open evaluation in the URL as peek={id} and drops it when the panel closes', async () => {
    const user = userEvent.setup();
    await openPipeline('#/pipeline');
    expect(hashQuery().get('peek')).toBeNull();

    await user.click(await cardFor(OTHER_CARD));
    const dialog = await panelShowing(OTHER_CARD);
    await waitFor(() => expect(hashQuery().get('peek')).toBe(OTHER_CARD), FIND);

    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
    await waitFor(() => expect(hashQuery().get('peek')).toBeNull(), FIND);
  });

  // @spec UI-WORK-PANEL-019
  it('closes on Escape, drops peek and returns focus to the card that opened it', async () => {
    const user = userEvent.setup();
    await openPipeline('#/pipeline');
    const card = await cardFor(OTHER_CARD);

    await user.click(card);
    await panelShowing(OTHER_CARD);
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
    await waitFor(() => expect(document.activeElement).toBe(card), FIND);
    expect(hashQuery().get('peek')).toBeNull();
  });
});

describe('header and summary', () => {
  // @spec UI-WORK-PANEL-005
  it('shows the ID link, the StatusPill, the SlaChip and an "Open full record" link in the header', async () => {
    await openPipeline(`#/pipeline?peek=${PEEKED}`);
    const dialog = await panelShowing(PEEKED);

    const idLink = within(dialog)
      .getAllByRole('link')
      .find((a) => text(a).trim() === PEEKED);
    expect(idLink, 'a link whose text is the evaluation ID').toBeDefined();
    expect(idLink.getAttribute('href')).toBe(`#/evaluations/${PEEKED}`);
    expect(within(dialog).getAllByText(/^(Assigned to Operations|With Operations)$/).length).toBeGreaterThan(0);
    expect(dialog.querySelector('[data-slot="sla-chip"]')).not.toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Open full record' }).getAttribute('href')).toBe(`#/evaluations/${PEEKED}`);
  });

  // A just-closed record used to show the dashed "SLA not started" chip here (walkthrough W3).
  // @spec UI-WORK-PANEL-021
  it('shows "No open stage" in the header, and no SlaChip, for a closed record with no open attempt', async () => {
    put(withOperations({ status: 'closed', closedAtIso: '2026-10-07T15:00:00.000Z', activeAttempt: null, allowedActions: [] }));
    await openPipeline(`#/pipeline?peek=${PEEKED}`);
    const dialog = await panelShowing('No open stage');
    expect(dialog.querySelector('[data-slot="sla-chip"]')).toBeNull();
    expect(text(dialog)).not.toContain('SLA not started');
  });

  // @spec UI-WORK-PANEL-006
  it('summarizes Care Navigator, program, QAS, score, classification, effective severity, flags, low-rated rubrics with comments and the Operations instructions', async () => {
    await openPipeline(`#/pipeline?peek=${PEEKED}`);
    const dialog = await panelShowing(OPS_INSTRUCTIONS);
    const body = text(dialog);

    expect(body).toContain('Test Navigator One');
    expect(body).toMatch(/Haven|HAVEN/);
    expect(body).toContain('Test QAS');
    expect(body).toMatch(/76(\.0)?\s?%/);
    expect(within(dialog).getAllByText('Medium').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('High').length).toBeGreaterThan(0);
    expect(body).toMatch(/RF-04|Missed follow-up booking/);
    // L2 is rated 2: shown with its comment; L3 is rated 4: its comment is not part of the summary.
    expect(body).toContain('Needs assessment');
    expect(body).toContain(L2_COMMENT);
    expect(body).not.toContain(L3_HIGH_COMMENT);
    expect(body).toContain(OPS_INSTRUCTIONS);
  });

  // @spec UI-WORK-PANEL-006
  it('summarizes a rubric rated 1 with its comment and the latest return reason of a returned record', async () => {
    await openPipeline(`#/pipeline?peek=${RETURNED}`);
    const dialog = await panelShowing(LATEST_RETURN);
    const body = text(dialog);

    expect(body).toContain('Closing summary');
    expect(body).toContain(L3_LOW_COMMENT);
    expect(body).toContain(LATEST_RETURN);
    expect(body).not.toContain(FIRST_RETURN);
  });

  // Decision G5: the side panel lists only actions whose hosted panel or dialog has shipped, so slice 3 shows none
  // (UI-WORK-PANEL-008 and the hosted panels follow in later slices; no spec of this area states the absence).
  it('is read-only in slice 3: no decision panel, no More actions and no form controls, although the reader has allowed actions', async () => {
    await openPipeline(`#/pipeline?peek=${PEEKED}`);
    const dialog = await panelShowing(OPS_INSTRUCTIONS);

    expect(within(dialog).queryByRole('button', { name: /More actions/i })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Reassign/i })).toBeNull();
    expect(within(dialog).queryAllByRole('textbox')).toEqual([]);
    expect(within(dialog).queryAllByRole('radio')).toEqual([]);
    expect(within(dialog).queryAllByRole('combobox')).toEqual([]);
  });
});

describe('peek and the board filters', () => {
  // @spec UI-WORK-PANEL-009
  it('opens the peeked record although the board filters exclude it', async () => {
    const { fake } = await openPipeline(`#/pipeline?scoreClassification=critical&peek=${PEEKED}`);

    await waitFor(() => expect(fake.requestsTo('GET', LIST_PATH).some((r) => new URLSearchParams(r.query).get('scoreClassification') === 'critical')).toBe(true), FIND);
    const dialog = await panelShowing(PEEKED);
    expect(text(dialog)).toContain('Test Navigator One');
    expect(hashQuery().get('peek')).toBe(PEEKED);
  });

  // @spec UI-WORK-PANEL-012
  it('keeps the panel open on the same record when the filters change and no form is dirty', async () => {
    const { fake } = await openPipeline(`#/pipeline?peek=${PEEKED}`);
    await panelShowing(OPS_INSTRUCTIONS);

    await act(async () => {
      window.location.hash = `#/pipeline?scoreClassification=high&peek=${PEEKED}`;
    });

    await waitFor(() => expect(fake.requestsTo('GET', LIST_PATH).some((r) => new URLSearchParams(r.query).get('scoreClassification') === 'high')).toBe(true), FIND);
    const dialog = await panelShowing(OPS_INSTRUCTIONS);
    expect(text(dialog)).toContain(PEEKED);
    expect(hashQuery().get('peek')).toBe(PEEKED);
    expect(hashQuery().get('scoreClassification')).toBe('high');
  });

  // @spec UI-WORK-PANEL-010
  it('stays open with "{ID} no longer matches these filters" when a live update moves the peeked record out of the filtered set', async () => {
    put(withOperations({ scoreClassification: 'high' }));
    const { stream } = await openPipeline(`#/pipeline?scoreClassification=high&peek=${PEEKED}`);
    await panelShowing(OPS_INSTRUCTIONS);
    expect(screen.queryByText(`${PEEKED} no longer matches these filters`)).toBeNull();

    put(withOperations({ version: 8, scoreClassification: 'medium', updatedAtIso: new Date().toISOString() }));
    await emitChange(stream, [{ collection: 'evaluations', id: PEEKED, version: 8, op: 'updated' }]);

    const dialog = await panelShowing(`${PEEKED} no longer matches these filters`);
    expect(text(dialog)).toContain(OPS_INSTRUCTIONS);
    expect(hashQuery().get('peek')).toBe(PEEKED);
  });
});

describe('record guard', () => {
  /** The guard message inside the panel, no record content, and a Close control that closes it. */
  async function expectGuard() {
    const dialog = await panelShowing(GUARD_MESSAGE);
    expect(text(dialog)).not.toContain('Test Navigator One');
    await userEvent.setup().click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
  }

  // @spec UI-WORK-PANEL-013
  it('shows the record guard message with Close for an invalid peek ID', async () => {
    await openPipeline('#/pipeline?peek=not-an-evaluation');
    await expectGuard();
  });

  // @spec UI-WORK-PANEL-013
  it('shows the record guard message with Close when the peek ID is not found', async () => {
    await openPipeline(`#/pipeline?peek=${NOT_FOUND_ID}`);
    await expectGuard();
  });

  // @spec UI-WORK-PANEL-013
  it('shows the record guard message with Close when the peek ID is forbidden', async () => {
    server.errors.set(FORBIDDEN_ID, replyError(403, 'FORBIDDEN', 'You do not have access to this evaluation.'));
    await openPipeline(`#/pipeline?peek=${FORBIDDEN_ID}`);
    await expectGuard();
  });

  // @spec UI-WORK-PANEL-013
  it('shows the record guard message with Close when the peeked draft is deleted (an Administrator reads it with `deleted` set)', async () => {
    put(
      withOperations({
        id: DELETED_ID,
        status: 'draft',
        versions: [],
        currentVersionNumber: 0,
        submittedAtIso: null,
        assignedOpsUserId: null,
        assignedOpsNameSnapshot: null,
        opsAssigneeUserIds: [],
        score: null,
        scoreClassification: null,
        effectiveSeverity: null,
        reviewDecisions: [],
        deleted: { atIso: '2026-10-04T15:00:00.000Z', byUserId: QAS_ID, reason: 'Duplicate draft of the same call.' },
        allowedActions: ['restoreDraft'],
        activeAttempt: null,
      }),
    );
    await openPipeline(`#/pipeline?peek=${DELETED_ID}`, { authMe: AUTH_ME_ADMIN });
    await expectGuard();
  });

  // @spec UI-WORK-PANEL-014, DATA-LIVE-024
  it('replaces the panel content with the record guard message and Close when a revoked ref arrives for the open record', async () => {
    const { stream } = await openPipeline(`#/pipeline?peek=${PEEKED}`);
    await panelShowing(OPS_INSTRUCTIONS);

    server.records.delete(PEEKED);
    await emitChange(stream, [{ collection: 'evaluations', id: PEEKED, op: 'revoked' }]);

    const dialog = await panelShowing(GUARD_MESSAGE);
    expect(text(dialog)).not.toContain(OPS_INSTRUCTIONS);
    expect(within(dialog).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
  });

  // @spec DATA-LIVE-024, UI-WORK-PANEL-014
  it('closes the open record into the record guard when the refetch of its full projection after an updated ref finds it missing', async () => {
    const { fake, stream } = await openPipeline(`#/pipeline?peek=${PEEKED}`);
    await panelShowing(OPS_INSTRUCTIONS);

    // The reader lost the record: the refetch the updated ref triggers for the held full projection answers 404.
    server.records.delete(PEEKED);
    const before = fake.requests.length;
    await emitChange(stream, [{ collection: 'evaluations', id: PEEKED, version: 8, op: 'updated' }]);

    const dialog = await panelShowing(GUARD_MESSAGE);
    const refetch = fake.requests.slice(before).find((r) => r.method === 'GET' && r.path === `${LIST_PATH}/${PEEKED}`);
    expect(refetch, 'the updated ref refetched the full projection').toBeDefined();
    expect(text(dialog)).not.toContain(OPS_INSTRUCTIONS);
    expect(within(dialog).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
  });

  // @spec DATA-LIVE-024, UI-WORK-PANEL-014
  it('closes the open record into the record guard when the refetch of its full projection after an updated ref answers 403 FORBIDDEN', async () => {
    const { fake, stream } = await openPipeline(`#/pipeline?peek=${PEEKED}`);
    await panelShowing(OPS_INSTRUCTIONS);

    server.errors.set(PEEKED, replyError(403, 'FORBIDDEN', 'You do not have access to this evaluation.'));
    const before = fake.requests.length;
    await emitChange(stream, [{ collection: 'evaluations', id: PEEKED, version: 8, op: 'updated' }]);

    const dialog = await panelShowing(GUARD_MESSAGE);
    const refetch = fake.requests.slice(before).find((r) => r.method === 'GET' && r.path === `${LIST_PATH}/${PEEKED}`);
    expect(refetch, 'the updated ref refetched the full projection').toBeDefined();
    expect(text(dialog)).not.toContain(OPS_INSTRUCTIONS);
    expect(within(dialog).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
  });
});

// EVAL-COACH-006, the oversight half (work-queues design, Side panel header:
// "Draft in progress" while the record's coachingResponse is a saved draft).
describe('a saved coaching draft', () => {
  const coachingResponse = (savedAtIso) => ({
    id: 'HIS-01JA4M3Z8K0000000000000031',
    attemptNumber: 1,
    status: 'draft',
    notes: savedAtIso ? 'Listened to the call together.' : null,
    correctiveAction: null,
    expectedImprovement: null,
    coachingDeliveredDate: null,
    supportingNotes: null,
    careNavigatorResponse: null,
    savedAtIso,
    submittedAtIso: null,
    submittedByUserId: null,
  });

  // @spec EVAL-COACH-006
  it('shows "Draft in progress" in the header while the coaching draft is saved, never "Returned"', async () => {
    put(withOperations({ coachingResponse: coachingResponse('2026-10-05T15:30:00.000Z') }));
    await openPipeline(`#/pipeline?peek=${PEEKED}`);
    const dialog = await panelShowing('Draft in progress');
    expect(text(dialog)).not.toMatch(/Returned/);
  });

  // @spec EVAL-COACH-006
  it('shows no label while the coaching response has never been saved', async () => {
    put(withOperations({ coachingResponse: coachingResponse(null) }));
    await openPipeline(`#/pipeline?peek=${PEEKED}`);
    const dialog = await panelShowing(OPS_INSTRUCTIONS);
    expect(text(dialog)).not.toContain('Draft in progress');
  });
});

// IAM-DIR-005, 006 (design-system Decisions row "User names by ID"): the
// summary's QAS and the "changed by" actor go through formatUserName.
describe('user names in the side panel', () => {
  const inactive = (id) => DIRECTORY_USERS.map((u) => (u.id === id ? { ...u, status: 'inactive' } : u));

  // @spec IAM-DIR-005, IAM-DIR-006
  it('marks an inactive QAS "(inactive)" in the summary', async () => {
    // The directory knows the QAS by ID; the record's snapshot is the fallback only.
    put(withOperations({ qasUserId: QAS_ID, qasNameSnapshot: 'Old QAS Name' }));
    await openPipeline(`#/pipeline?peek=${PEEKED}`, { users: inactive(QAS_ID) });
    const dialog = await panelShowing(OPS_INSTRUCTIONS);
    expect(text(dialog)).toContain('Test QAS (inactive)');
    expect(text(dialog)).not.toContain('Old QAS Name');
  });

  // @spec IAM-DIR-005, IAM-DIR-006
  it('marks an inactive actor "(inactive)" in the "changed by" notice', async () => {
    const { stream } = await openPipeline(`#/pipeline?peek=${PEEKED}`, { users: inactive(ADMIN_ID) });
    await panelShowing('Test Navigator One');
    put(withOperations({ version: 8, updatedByUserId: ADMIN_ID, updatedAtIso: new Date().toISOString() }));
    await emitChange(stream, [{ collection: 'evaluations', id: PEEKED, version: 8, op: 'updated' }]);
    const dialog = await panelShowing('changed this evaluation at');
    expect(text(dialog)).toMatch(/Test Administrator \(inactive\) changed this evaluation at .+\./);
  });
});

describe('changes by someone else', () => {
  // @spec UI-WORK-PANEL-018
  it('shows the "changed by" notice and refreshes the summary when another user changes the open record', async () => {
    const { stream } = await openPipeline(`#/pipeline?peek=${PEEKED}`);
    await panelShowing('Test Navigator One');
    expect(screen.queryByText(/changed this evaluation at/)).toBeNull();

    const corrected = withOperations({
      version: 8,
      updatedByUserId: ADMIN_ID,
      updatedAtIso: new Date().toISOString(),
    });
    corrected.content = { ...corrected.content, careNavigatorId: CN_OTHER_ID, careNavigatorNameSnapshot: 'Test Navigator Two' };
    put(corrected);
    await emitChange(stream, [{ collection: 'evaluations', id: PEEKED, version: 8, op: 'updated' }]);

    const dialog = await panelShowing('Test Navigator Two');
    expect(text(dialog)).toMatch(/Test Administrator changed this evaluation at .+\./);
    expect(text(dialog)).not.toContain('Test Navigator One');
  });

  // @spec UI-WORK-PANEL-018
  it('refreshes the summary without the "changed by" notice when the reader made the change', async () => {
    const { stream } = await openPipeline(`#/pipeline?peek=${PEEKED}`);
    await panelShowing('Test Navigator One');

    const own = withOperations({
      version: 8,
      updatedByUserId: QA_LEAD_ID,
      updatedAtIso: new Date().toISOString(),
    });
    own.content = { ...own.content, careNavigatorId: CN_OTHER_ID, careNavigatorNameSnapshot: 'Test Navigator Two' };
    put(own);
    await emitChange(stream, [{ collection: 'evaluations', id: PEEKED, version: 8, op: 'updated' }]);

    const dialog = await panelShowing('Test Navigator Two');
    expect(text(dialog)).not.toContain('Test Navigator One');
    expect(screen.queryByText(/changed this evaluation at/)).toBeNull();
  });
});
