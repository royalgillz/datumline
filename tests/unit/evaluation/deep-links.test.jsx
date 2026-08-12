// App-level tests for the evaluation page's deep-link parameters on
// `#/evaluations/{id}` in read mode (sub-slice 3d, area D8): `focus` mapped
// to the record regions (scroll target, keyboard focus on the heading, brief
// highlight), the earlier-step and unknown-key fallbacks, `attempt` filtering
// the SLA attempts section or dropped with a warning, `tab` ignored and
// `step` removed in read mode, unusable values that never throw, the
// `summary`, `sla` and `timeline` regions in every state, and opening a
// notification link: from the bell to the focused section, and from the
// notification center to a record that is no longer visible.
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from the evaluation-page design (Deep-Link
// Parameters; Record Column: element IDs and the NOTIF focus key mapping;
// Banners: the earlier-step info banner), the notifications design (Deep
// Links: focus keys, the earlier-step note, a link to a record no longer
// visible), the shell-and-navigation design (Notification Bell and Center:
// opening a notification; the record guard message "This record is no
// longer available to you") and decisions G11 (read layout for every mode in
// slice 3) and G17 (no version comparison in slice 3) in
// docs/research/slice3/decisions-3.md.
//
// Partial in slice 3: UI-PAGE-RECORD-027 and NOTIF-LINK-003 (record
// sections; the action panels arrive in slices 5 and 6), NOTIF-LINK-010
// (read mode), UI-PAGE-LINK-017 (read mode), UI-PAGE-LINK-019 (read mode).
//
// DOM contract the tests rely on (contract choices where the designs leave
// the detail open):
//   - Keyboard focus lands on the region's `h2` (focusable with
//     tabindex="-1").
//   - The brief highlight is the attribute `data-highlighted` on the region
//     element, removed within 5 seconds (the work-queues design highlights a
//     new row the same way for 2 seconds).
//   - Each SLA attempt is one `tbody tr` row naming its stage label.
//   - Scrolling below the sticky header needs real layout and is checked in
//     tests/e2e/evaluation-deep-links.spec.js.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { STAGE_LABELS, STATUS_LABELS, label } from '../../../src/ui/labels.js';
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
import { buildVersion, result, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { CALENDAR_SNAPSHOT, attemptIdOf, buildOpenAttempt, ownershipEntryIdOf } from '../../helpers/server/sla-close-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const NOTIFICATIONS_PATH = '/api/notifications';
const GUARD_MESSAGE = 'This record is not available to you';
const EARLIER_STEP = /This notification is about an earlier step\. EV-1042 is now (.+)\./;
const UNKNOWN_SECTION = 'The link pointed to a section that does not exist.';

const OPS_ID = userId(31);
const ADMIN_ID = userId(30);
const FOREIGN_ATTEMPT = attemptIdOf(99);

const DIRECTORY_USERS = Object.freeze([
  { id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] },
  { id: QAS_ID, name: 'Test QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] },
  { id: ADMIN_ID, name: 'Test Administrator', role: 'administrator', status: 'active', programCodes: [] },
  { id: OPS_ID, name: 'Test Operations', role: 'ops_personnel', status: 'active', programCodes: ['HAVEN'] },
]);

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

// ---------------------------------------------------------------------------
// Records

function plusHours(iso, hours) {
  return new Date(Date.parse(iso) + hours * 3_600_000).toISOString();
}

const OWNER = Object.freeze({
  qas_submission: { ownerKind: 'user', ownerUserId: QAS_ID, ownerRole: 'qas', ownerNameSnapshot: 'Test QAS' },
  qas_rework: { ownerKind: 'user', ownerUserId: QAS_ID, ownerRole: 'qas', ownerNameSnapshot: 'Test QAS' },
  qa_lead_review: { ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'QA Lead pool' },
  ops_coaching: { ownerKind: 'user', ownerUserId: OPS_ID, ownerRole: 'ops_personnel', ownerNameSnapshot: 'Test Operations' },
  qa_lead_verification: { ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'QA Lead pool' },
});

/** An attempt numbered `n` of `stageType` started at `startedAtIso`; closed and compliant when `closedAtIso` is given. */
function slaAttempt(n, stageType, startedAtIso, closedAtIso = null, closureReason = null) {
  const id = attemptIdOf(n);
  return buildOpenAttempt({
    id,
    stageType,
    startedAtIso,
    deadlineIso: plusHours(startedAtIso, 24),
    dueSoonAtIso: plusHours(startedAtIso, 20),
    followUpAtIso: plusHours(startedAtIso, 48),
    calendarSnapshot: CALENDAR_SNAPSHOT,
    ownershipHistory: [
      {
        id: ownershipEntryIdOf(n * 10),
        ...OWNER[stageType],
        assignedAtIso: startedAtIso,
        releasedAtIso: closedAtIso,
        reason: null,
        assignedByUserId: OWNER[stageType].ownerUserId ?? QAS_ID,
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      },
    ],
    closedAtIso,
    closureKind: closedAtIso ? 'completed' : null,
    closureReason,
    closedByUserId: closedAtIso ? QA_LEAD_ID : null,
    outcome: closedAtIso ? 'compliant' : null,
    breachDocumentationStatus: closedAtIso ? 'not_required' : null,
    chainRootAttemptId: id,
  });
}

function attemptViewOf(attempt) {
  return {
    attemptId: attempt.id,
    stageType: attempt.stageType,
    liveState: 'on_track',
    startedAtIso: attempt.startedAtIso,
    deadlineIso: attempt.deadlineIso,
    dueSoonAtIso: attempt.dueSoonAtIso,
    followUpAtIso: attempt.followUpAtIso,
    allowanceBusinessHours: attempt.allowanceBusinessHours,
    calendarSnapshot: attempt.calendarSnapshot,
    currentOwner: {
      ownershipEntryId: attempt.ownershipHistory[0].id,
      ownerKind: attempt.ownershipHistory[0].ownerKind,
      ownerUserId: attempt.ownershipHistory[0].ownerUserId,
      ownerRole: attempt.ownershipHistory[0].ownerRole,
      ownerNameSnapshot: attempt.ownershipHistory[0].ownerNameSnapshot,
    },
    missingOwnerReason: null,
  };
}

const CONTENT = validContent({ results: { L1: result(5), L2: result(2, { comment: 'Missed the needs questions.' }), L3: result(4) } });

/** A record shell: submitted version 1, never validated, no history, read by the QA Lead with no allowed action. */
function recordShell(id, overrides = {}) {
  const attempts = [
    slaAttempt(61, 'qas_submission', '2026-10-02T13:50:00.000Z', '2026-10-02T15:12:00.000Z', 'submitted'),
    slaAttempt(62, 'qa_lead_review', '2026-10-02T15:12:00.000Z'),
  ];
  return {
    id,
    version: 6,
    createdAtIso: '2026-10-02T13:50:00.000Z',
    createdByUserId: QAS_ID,
    updatedAtIso: '2026-10-02T15:12:00.000Z',
    updatedByUserId: QAS_ID,
    deleted: null,
    programCode: 'HAVEN',
    programNameSnapshot: 'Haven',
    qasUserId: QAS_ID,
    qasNameSnapshot: 'Test QAS',
    assignedQasUserId: QAS_ID,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    status: 'submitted',
    currentVersionNumber: 1,
    submittedAtIso: '2026-10-02T15:12:00.000Z',
    closedAtIso: null,
    content: CONTENT,
    score: 76,
    scoreClassification: 'medium',
    effectiveSeverity: 'medium',
    encounterFirstEnteredAtIso: '2026-10-02T13:50:00.000Z',
    validation: { counted: false, validatedVersionNumber: null, validatedAtIso: null, validatedByUserId: null, basis: null },
    versions: [buildVersion(1, { content: CONTENT, score: 76, scoreClassification: 'medium', effectiveSeverity: 'medium' })],
    reviewDecisions: [],
    reworkHistory: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    administrativeReopenings: [],
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
    slaAttempts: attempts,
    allowedActions: [],
    activeAttempt: attemptViewOf(attempts[1]),
    breachRequirement: null,
    timeline: [
      {
        key: `versions:${id}:submitted`,
        atIso: '2026-10-02T15:12:00.000Z',
        kind: 'submitted',
        actorUserId: QAS_ID,
        actorNameSnapshot: 'Test QAS',
        actorRole: 'qas',
        reason: null,
        stageType: null,
        attemptId: null,
        outcome: null,
        breachCategoryLabelSnapshot: null,
        versionNumber: 1,
        statusAfter: 'submitted',
      },
    ],
    ...overrides,
  };
}

/**
 * EV-1034, closed with accepted coaching after a QA Lead return, an
 * assignment, a returned coaching attempt and an encounter correction: every
 * focusable record section exists.
 */
function closedRecord() {
  const attempts = [
    slaAttempt(71, 'qas_submission', '2026-10-01T14:00:00.000Z', '2026-10-02T15:12:00.000Z', 'submitted'),
    slaAttempt(72, 'qa_lead_review', '2026-10-02T15:12:00.000Z', '2026-10-03T14:00:00.000Z', 'returned_for_rework'),
    slaAttempt(73, 'qas_rework', '2026-10-03T14:00:00.000Z', '2026-10-04T15:00:00.000Z', 'resubmitted'),
    slaAttempt(74, 'qa_lead_review', '2026-10-04T15:00:00.000Z', '2026-10-05T14:00:00.000Z', 'assigned_to_operations'),
    slaAttempt(75, 'ops_coaching', '2026-10-05T14:00:00.000Z', '2026-10-06T15:00:00.000Z', 'coaching_submitted'),
    slaAttempt(76, 'qa_lead_verification', '2026-10-06T15:00:00.000Z', '2026-10-07T14:00:00.000Z', 'coaching_accepted'),
  ];
  const coaching = {
    attemptNumber: 2,
    status: 'submitted',
    notes: 'Walked through the booking steps again.',
    correctiveAction: 'Book every follow-up before the call ends.',
    expectedImprovement: 'All needed follow-ups booked on the call.',
    coachingDeliveredDate: '2026-10-06',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: null },
    savedAtIso: null,
    submittedAtIso: '2026-10-06T15:00:00.000Z',
    submittedByUserId: OPS_ID,
  };
  return recordShell('EV-1034', {
    status: 'closed',
    currentVersionNumber: 3,
    closedAtIso: '2026-10-07T14:00:00.000Z',
    validation: { counted: true, validatedVersionNumber: 3, validatedAtIso: '2026-10-08T15:00:00.000Z', validatedByUserId: QA_LEAD_ID, basis: 'correction' },
    versions: [1, 2, 3].map((n) => buildVersion(n, { content: CONTENT, score: 76, scoreClassification: 'medium', effectiveSeverity: 'medium' })),
    opsAssigneeUserIds: [OPS_ID],
    reviewDecisions: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000401',
        decision: 'returned_for_rework',
        versionNumber: 1,
        decidedAtIso: '2026-10-03T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: null,
        instructions: null,
        assignedOpsUserId: null,
        completedAttemptId: attempts[1].id,
        returnReasonCodes: [{ code: 'RRC-01', labelSnapshot: 'Rating too high', target: 'L2' }],
      },
      {
        id: 'HIS-01JA4M3Z8K0000000000000402',
        decision: 'assigned_to_operations',
        versionNumber: 2,
        decidedAtIso: '2026-10-05T14:00:00.000Z',
        decidedByUserId: QA_LEAD_ID,
        comment: null,
        instructions: 'Coach on the needs questions.',
        assignedOpsUserId: OPS_ID,
        completedAttemptId: attempts[3].id,
        returnReasonCodes: [],
      },
    ],
    reworkHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000411',
        kind: 'returned',
        round: 1,
        source: 'qa_lead_return',
        returnReason: 'L2 needs a second look.',
        reworkTargets: ['L2'],
        returnedByUserId: QA_LEAD_ID,
        returnedAtIso: '2026-10-03T14:00:00.000Z',
        returnedVersionNumber: 1,
        qasReworkAttemptId: attempts[2].id,
      },
      {
        id: 'HIS-01JA4M3Z8K0000000000000412',
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-04T15:00:00.000Z',
        resubmittedByUserId: QAS_ID,
        resubmittedVersionNumber: 2,
        scoreBefore: 70,
        scoreAfter: 76,
        classificationBefore: 'high',
        classificationAfter: 'medium',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'medium',
        changedPaths: [{ path: 'content.results.L2.comment', from: null, to: 'Missed the needs questions.' }],
      },
    ],
    coachingResponse: { id: 'HIS-01JA4M3Z8K0000000000000422', ...coaching },
    coachingHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000421',
        ...coaching,
        attemptNumber: 1,
        notes: 'First session.',
        endedKind: 'returned_to_operations',
        endedReason: 'Add the date the corrective action starts.',
        endedByUserId: QA_LEAD_ID,
        endedAtIso: '2026-10-06T12:00:00.000Z',
      },
    ],
    closure: { id: 'HIS-01JA4M3Z8K0000000000000431', kind: 'coaching_accepted', atIso: '2026-10-07T14:00:00.000Z', byUserId: QA_LEAD_ID, comment: 'Coaching covers the gap.' },
    encounterCorrectionHistory: [
      {
        id: 'HIS-01JA4M3Z8K0000000000000441',
        priorLocal: '2026-10-02T09:30',
        correctedLocal: '2026-10-02T09:45',
        reason: 'The recording shows the call started at 09:45.',
        actorUserId: QA_LEAD_ID,
        actorRole: 'qa_lead',
        correctedAtIso: '2026-10-08T15:00:00.000Z',
        workflowContext: 'correction',
        relatedVersionNumber: 3,
        priorTimeToSubmitBusinessHours: 6.75,
        recalculatedTimeToSubmitBusinessHours: 6.5,
      },
    ],
    slaAttempts: attempts,
    activeAttempt: null,
  });
}

/** One record per evaluation state, each read in read mode. */
function recordsByState() {
  const submitted = recordShell('EV-1042');
  const draft = recordShell('EV-1043', {
    status: 'draft',
    currentVersionNumber: 0,
    submittedAtIso: null,
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    versions: [],
    encounterFirstEnteredAtIso: null,
    slaAttempts: [],
    activeAttempt: null,
    timeline: [],
  });
  const deleted = { ...draft, id: 'EV-1044', deleted: { atIso: '2026-10-03T12:00:00.000Z', byUserId: QAS_ID, reason: 'Created by mistake.' } };
  const reworkAttempt = slaAttempt(81, 'qas_rework', '2026-10-03T14:00:00.000Z');
  const returned = recordShell('EV-1045', {
    status: 'returned',
    slaAttempts: [submitted.slaAttempts[0], { ...submitted.slaAttempts[1], closedAtIso: '2026-10-03T14:00:00.000Z', closureKind: 'completed', closureReason: 'returned_for_rework', outcome: 'compliant', breachDocumentationStatus: 'not_required' }, reworkAttempt],
    activeAttempt: attemptViewOf(reworkAttempt),
  });
  const closed = closedRecord();
  const coachingAttempt = slaAttempt(82, 'ops_coaching', '2026-10-05T14:00:00.000Z');
  const assigned = {
    ...closed,
    id: 'EV-1046',
    status: 'assigned_ops',
    closedAtIso: null,
    closure: null,
    assignedOpsUserId: OPS_ID,
    assignedOpsNameSnapshot: 'Test Operations',
    coachingResponse: null,
    coachingHistory: [],
    slaAttempts: [...closed.slaAttempts.slice(0, 4), coachingAttempt],
    activeAttempt: attemptViewOf(coachingAttempt),
  };
  const verificationAttempt = slaAttempt(83, 'qa_lead_verification', '2026-10-06T15:00:00.000Z');
  const delivered = {
    ...closed,
    id: 'EV-1047',
    status: 'coaching_delivered',
    closedAtIso: null,
    closure: null,
    assignedOpsUserId: OPS_ID,
    assignedOpsNameSnapshot: 'Test Operations',
    slaAttempts: [...closed.slaAttempts.slice(0, 5), verificationAttempt],
    activeAttempt: attemptViewOf(verificationAttempt),
  };
  return { draft, deleted, submitted, returned, assigned, delivered, closed };
}

// ---------------------------------------------------------------------------
// The scripted server

let live;

/**
 * Sign in as `authMe`, script the record reads (`records` answer 200,
 * `errors` answer their error) and the notification reads, render the App at
 * `hash`, confirm the live stream and wait for the routed h1.
 */
async function openApp(hash, { authMe = AUTH_ME_QA_LEAD, records = [], errors = {}, notifications = [] } = {}) {
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.users = DIRECTORY_USERS.map((u) => ({ ...u, programCodes: [...u.programCodes] }));
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { ...meta, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: notifications }, meta }),
  );
  fake.on('GET', NOTIFICATIONS_PATH, (request) => {
    const ids = new URLSearchParams(request.query).get('ids');
    const items = ids === null ? notifications : notifications.filter((n) => ids.split(',').includes(n.id));
    return reply(200, { data: items, meta: { ...meta, nextCursor: null } });
  });
  for (const record of records) fake.on('GET', `/api/evaluations/${record.id}`, reply(200, { data: record, meta }));
  for (const [id, error] of Object.entries(errors)) fake.on('GET', `/api/evaluations/${id}`, error);
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1 }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return { fake };
}

/** Open `#/evaluations/{record.id}{query}` and wait for its record column. */
async function openRecord(record, query = '', options = {}) {
  const result = await openApp(`#/evaluations/${record.id}${query}`, { records: [record], ...options });
  await screen.findByRole('heading', { level: 1, name: new RegExp(record.id) }, FIND);
  await waitFor(() => expect(document.getElementById('summary')).not.toBeNull(), FIND);
  return result;
}

// ---------------------------------------------------------------------------
// DOM helpers

function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`No element with ID ${id}`);
  return element;
}

function text(element) {
  return (element.textContent ?? '').replace(/\s+/g, ' ');
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

/** Wait until keyboard focus is on the h2 heading of the region with element ID `id`. */
async function expectFocusOnHeadingOf(id) {
  await waitFor(() => {
    const active = document.activeElement;
    expect(active?.tagName, `focus on the heading of #${id}`).toBe('H2');
    expect(active.closest(`#${id}`)).toBe(byId(id));
  }, FIND);
}

const STAGE_TEXTS = Object.keys(STAGE_LABELS).map((key) => label(STAGE_LABELS, key));

function attemptRows() {
  return [...byId('sla').querySelectorAll('tbody tr')].filter((row) => STAGE_TEXTS.some((stage) => (row.textContent ?? '').includes(stage)));
}

/** A read evaluation notification (no markRead on open) linking `entityId` at `focus`. */
function notification(n, entityId, focus) {
  const createdAtIso = new Date(Date.parse('2026-10-08T15:00:00.000Z') + n * 60_000).toISOString();
  return {
    id: `NOTIF-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    version: 2,
    createdAtIso,
    updatedAtIso: createdAtIso,
    recipientUserId: QA_LEAD_ID,
    type: 'evaluation_submitted',
    category: 'workflow',
    priority: 'action',
    params: { evaluationId: entityId, severity: 'high' },
    link: { entityType: 'evaluation', entityId, focus },
    programCode: 'HAVEN',
    groupKey: `evaluation:${entityId}:${n}`,
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: '2026-10-08T15:30:00.000Z',
    linkAvailable: true,
  };
}

/** The innermost `li` row naming `entityId`. */
function rowFor(container, entityId) {
  const rows = [...container.querySelectorAll('li')].filter((li) => (li.textContent ?? '').includes(entityId));
  const row = rows.find((li) => !rows.some((other) => other !== li && li.contains(other)));
  if (!row) throw new Error(`No notification row names ${entityId}`);
  return row;
}

function main() {
  return document.getElementById('main-content');
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  vi.restoreAllMocks();
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('focus', () => {
  // @spec UI-PAGE-RECORD-027, UI-PAGE-LINK-001, UI-PAGE-LINK-004
  it.each([
    ['summary', 'summary'],
    ['rework_reason', 'rework-reason'],
    ['sla', 'sla'],
    ['reopening', 'reopening'],
    ['timeline', 'timeline'],
    ['decision', 'decision'],
    ['verification', 'verification'],
    ['coaching', 'coaching'],
  ])('maps focus=%s to the region #%s in read mode and moves keyboard focus to its heading', async (key, id) => {
    await openRecord(closedRecord(), `?focus=${key}`);
    await expectFocusOnHeadingOf(id);
  });

  // @spec UI-PAGE-LINK-005
  it('highlights the focused region briefly', async () => {
    await openRecord(closedRecord(), '?focus=sla');
    await waitFor(() => expect(byId('sla').hasAttribute('data-highlighted')).toBe(true), FIND);
    expect(byId('summary').hasAttribute('data-highlighted')).toBe(false);
    await waitFor(() => expect(byId('sla').hasAttribute('data-highlighted')).toBe(false), { timeout: 5000 });
  });

  // @spec UI-PAGE-LINK-006, NOTIF-LINK-011, UI-PAGE-BANNER-009
  it.each(['verification', 'coaching', 'decision'])(
    'opens at summary with the earlier-step banner when focus=%s names a section the record does not have yet',
    async (key) => {
      await openRecord(recordShell('EV-1042'), `?focus=${key}`);
      await expectFocusOnHeadingOf('summary');
      const banner = await screen.findByText(EARLIER_STEP, {}, FIND);
      const status = EARLIER_STEP.exec(text(banner))[1];
      expect([label(STATUS_LABELS, 'submitted'), label(STATUS_LABELS, 'submitted', { short: true })]).toContain(status);
      expect(screen.queryByText(UNKNOWN_SECTION)).toBeNull();
    },
  );

  // @spec UI-PAGE-RECORD-027
  // The verification and coaching panels are hosted from slice 6, so these focus keys land on the panel, as decision does
  // on the review panel (review-mode-layout tests).
  it.each([
    ['verification', 'acceptCoaching', /^Verify coaching$/],
    ['coaching', 'submitCoaching', /^Coaching for /],
  ])('lands focus=%s on the hosted action panel (%s allowed), without the earlier-step banner', async (key, action, heading) => {
    const record = recordShell('EV-1042', { allowedActions: [{ action, requires: {}, minLength: null }] });
    await openRecord(record, `?focus=${key}`);
    await waitFor(() => {
      const active = document.activeElement;
      expect(active?.tagName, 'focus on the panel heading').toBe('H2');
      expect(byId('action-panel')?.contains(active), 'inside the action panel').toBe(true);
      expect(active.textContent.replace(/\s+/g, ' ').trim()).toMatch(heading);
    }, FIND);
    expect(byId('summary').contains(document.activeElement)).toBe(false);
    expect(screen.queryByText(EARLIER_STEP)).toBeNull();
    expect(screen.queryByText(UNKNOWN_SECTION)).toBeNull();
    // The panel focus keeps the URL as linked.
    expect(hashQuery().get('focus')).toBe(key);
  });

  // @spec UI-PAGE-LINK-007
  it('opens at summary with "The link pointed to a section that does not exist." for an unknown focus key', async () => {
    await openRecord(closedRecord(), '?focus=no_such_section');
    await expectFocusOnHeadingOf('summary');
    expect(await screen.findByText(UNKNOWN_SECTION, { exact: false }, FIND)).toBeTruthy();
    expect(screen.queryByText(/This notification is about an earlier step/)).toBeNull();
  });
});

describe('attempt', () => {
  // @spec UI-PAGE-LINK-008, UI-PAGE-LINK-001
  it('opens the SLA attempts section filtered to an attempt of this evaluation', async () => {
    const record = closedRecord();
    const chosen = record.slaAttempts[4];
    await openRecord(record, `?focus=sla&attempt=${chosen.id}`);
    await waitFor(() => expect(attemptRows()).toHaveLength(1), FIND);
    expect(text(attemptRows()[0])).toContain(label(STAGE_LABELS, 'ops_coaching'));
    await expectFocusOnHeadingOf('sla');
  });

  // @spec UI-PAGE-LINK-009, UI-PAGE-LINK-010
  it('drops an attempt of another evaluation from the URL with a replace, warns, and shows every attempt', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    const push = vi.spyOn(window.history, 'pushState');
    const record = closedRecord();
    await openRecord(record, `?focus=sla&attempt=${FOREIGN_ATTEMPT}`);
    await waitFor(() => expect(hashQuery().has('attempt')).toBe(false), FIND);
    expect(hashQuery().get('focus')).toBe('sla');
    const withoutAttempt = (call) => String(call[2] ?? '').includes('#/evaluations/EV-1034') && !String(call[2] ?? '').includes('attempt=');
    expect(replace.mock.calls.some(withoutAttempt)).toBe(true);
    expect(push.mock.calls.some(withoutAttempt)).toBe(false);
    expect(await screen.findByText('The linked SLA attempt is not part of EV-1034', { exact: false }, FIND)).toBeTruthy();
    expect(attemptRows()).toHaveLength(record.slaAttempts.length);
  });
});

describe('tab, step and unusable values', () => {
  // @spec UI-PAGE-LINK-017
  it.each(['timeline', 'versions', 'record', 'nonsense'])('ignores tab=%s in read mode: no tabs, the record shows', async (tab) => {
    await openRecord(closedRecord(), `?tab=${tab}`);
    expect(within(main()).queryAllByRole('tablist')).toEqual([]);
    expect(byId('summary')).toBeTruthy();
    expect(byId('sla')).toBeTruthy();
    expect(byId('timeline')).toBeTruthy();
  });

  // @spec UI-PAGE-LINK-019
  it('removes step=review from the URL in read mode', async () => {
    await openRecord(closedRecord(), '?focus=summary&step=review');
    await waitFor(() => expect(hashQuery().has('step')).toBe(false), FIND);
    expect(hashQuery().get('focus')).toBe('summary');
  });

  // @spec UI-PAGE-LINK-001, UI-PAGE-LINK-002
  it.each([
    ['empty values', '?focus=&attempt=&compare=&tab=&step='],
    ['malformed percent escapes', '?focus=%E0%A4%A&attempt=%ZZ&tab=%&step=%E0'],
    ['repeated and odd values', '?focus=sla&focus=timeline&attempt=ATT-&compare=9..1&compare=x..y&step=REVIEW&tab=TIMELINE'],
  ])('never throws on %s', async (_name, query) => {
    const errors = [];
    const onError = (event) => errors.push(event.error ?? event.message);
    window.addEventListener('error', onError);
    try {
      await openRecord(closedRecord(), query);
      expect(byId('summary')).toBeTruthy();
      expect(byId('sla')).toBeTruthy();
      expect(screen.getByRole('heading', { level: 1, name: /EV-1034/ })).toBeTruthy();
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
    }
  });
});

describe('regions in every state', () => {
  const STATES = ['draft', 'deleted', 'submitted', 'returned', 'assigned', 'delivered', 'closed'];

  // @spec NOTIF-LINK-010
  it.each(STATES)('provides the summary, sla and timeline regions for a %s record', async (state) => {
    const record = recordsByState()[state];
    await openRecord(record, '', { authMe: state === 'deleted' ? AUTH_ME_ADMIN : AUTH_ME_QA_LEAD });
    for (const id of ['summary', 'sla', 'timeline']) expect(byId(id).querySelector('h2'), `${state}: #${id}`).not.toBeNull();
  });

  // @spec NOTIF-LINK-010
  it.each(['sla', 'timeline'])('resolves focus=%s on a draft with no attempt yet', async (key) => {
    await openRecord(recordsByState().draft, `?focus=${key}`);
    await expectFocusOnHeadingOf(key);
    expect(screen.queryByText(/This notification is about an earlier step/)).toBeNull();
  });
});

describe('opening a notification link', () => {
  // @spec NOTIF-LINK-003
  it('opens the evaluation page from the bell at the section the notification names', async () => {
    const user = userEvent.setup();
    const item = notification(1, 'EV-1034', 'coaching');
    await openApp('#/work', { records: [closedRecord()], notifications: [item] });
    await user.click(await screen.findByRole('button', { name: /^Notifications/ }, FIND));
    const popover = await screen.findByRole('dialog', {}, FIND);
    await user.click(within(rowFor(popover, 'EV-1034')).getAllByRole('link')[0]);
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1034?focus=coaching'), FIND);
    await screen.findByRole('heading', { level: 1, name: /EV-1034/ }, FIND);
    await expectFocusOnHeadingOf('coaching');
  });

  // @spec NOTIF-LINK-012, UI-NAV-CENTER-005, UI-NAV-GUARD-012
  it.each([
    ['404 NOT_FOUND', 'EV-4040', replyError(404, 'NOT_FOUND', 'Evaluation not found.')],
    ['403 FORBIDDEN', 'EV-4030', replyError(403, 'FORBIDDEN', 'You do not have access to this evaluation.')],
  ])('shows the record guard message on %s and keeps the notification in the center', async (_name, entityId, error) => {
    const user = userEvent.setup();
    const item = notification(2, entityId, 'decision');
    const { fake } = await openApp('#/notifications', { errors: { [entityId]: error }, notifications: [item] });
    await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND);
    const row = await waitFor(() => rowFor(main(), entityId), FIND);
    await user.click(within(row).getAllByRole('link')[0]);
    expect(await screen.findByText(GUARD_MESSAGE, { exact: false }, FIND)).toBeTruthy();
    // The same 404 answers a record the reader never could see: the guard guesses no reason (UI-NAV-GUARD-012).
    expect(main().textContent).not.toMatch(/reassigned|deleted|moved out/i);

    await act(async () => {
      window.location.hash = '#/notifications';
    });
    await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND);
    await waitFor(() => expect(rowFor(main(), entityId)).toBeTruthy(), FIND);
    // Nothing removed or dismissed the notification. The summary is a query (a POST that reads, DATA's query keys), not a write.
    expect(fake.requests.filter((r) => r.path.startsWith(NOTIFICATIONS_PATH) && r.method !== 'GET' && !r.path.startsWith(`${NOTIFICATIONS_PATH}/queries/`))).toEqual([]);
  });
});
